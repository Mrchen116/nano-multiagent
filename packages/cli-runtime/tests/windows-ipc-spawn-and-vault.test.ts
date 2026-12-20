import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { copyFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildControlledCliEnvironment,
  buildDynamicMcpStdioEnv,
  buildWindowsSafeSpawnSpec,
  CliProcess,
  HostCredentialVault,
  isProcessExited,
  resolveControlledCliExecutable,
  resolveWindowsSystemRoot,
  resolveWorkerReportEndpoint,
  terminateRuntimeTree,
  workerReportBridge,
} from '../src/index.js';
import {
  formatCodexModelInstructionsOverride,
  stageCodexSignatureAuth,
} from '../src/drivers/signature.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('CLI-1: workerReportBridge Windows Named Pipe & raw node MCP compatibility', () => {
  it('uses a Windows Named Pipe on win32 and report.sock inside temp dir on POSIX', () => {
    const pipe = resolveWorkerReportEndpoint(undefined, 'win32', '1234-uuid');
    expect(pipe).toBe('\\\\.\\pipe\\nano-worker-1234-uuid');

    const sock = resolveWorkerReportEndpoint('/tmp/nano-w-abc', 'darwin', '1234-uuid');
    expect(sock).toBe(join('/tmp/nano-w-abc', 'report.sock'));

    expect(() => resolveWorkerReportEndpoint(undefined, 'linux')).toThrow(
      /requires a socket directory/,
    );
  });

  it('spawns report-bridge directly under raw node and delivers parent reports end-to-end', async () => {
    const reports: Array<{ id: string; message: string }> = [];
    const bridge = await workerReportBridge(async (id, message) => {
      reports.push({ id, message });
    });
    const endpoint = bridge.mcp.args[2]!;
    if (process.platform === 'win32') {
      expect(endpoint).toMatch(/^\\\\\.\\pipe\\nano-worker-/);
    } else {
      expect(endpoint).toMatch(/report\.sock$/);
    }

    const child = spawn(bridge.mcp.command, bridge.mcp.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...bridge.mcp.env },
      windowsHide: true,
    });

    try {
      const lines = createInterface({ input: child.stdout });
      const nextJsonLine = () =>
        new Promise<Record<string, unknown>>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Timed out waiting for MCP line')), 5_000);
          lines.once('line', line => {
            clearTimeout(timer);
            resolve(JSON.parse(line) as Record<string, unknown>);
          });
        });

      child.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'send_message', arguments: { message: 'hello from worker' } },
        }) + '\n',
      );
      const response = await nextJsonLine();
      expect(response).toMatchObject({
        jsonrpc: '2.0',
        id: 1,
        result: { content: [{ type: 'text', text: 'Delivered to your parent.' }] },
      });
      expect(reports).toHaveLength(1);
      expect(reports[0]?.message).toBe('hello from worker');
    } finally {
      child.kill();
      await bridge.close();
    }

    if (process.platform !== 'win32') {
      expect(existsSync(dirname(endpoint))).toBe(false);
    }
  });
});

describe('CLI-3a: windowsHide: true on CliProcess, spawnWindowsSafe, and browser-connection', () => {
  it('passes windowsHide: true in spawnWindowsSafe, CliProcess, and Windows Chrome PowerShell check', async () => {
    vi.resetModules();
    const spawnSpy = vi.fn();
    const execFileSpy = vi.fn();
    try {
      const actualChildProcess = await vi.importActual<typeof import('node:child_process')>(
        'node:child_process',
      );
      spawnSpy.mockImplementation((cmd: string, args: readonly string[], opts: Record<string, unknown>) =>
        actualChildProcess.spawn(cmd, args, opts),
      );
      execFileSpy.mockImplementation(
        (
          file: string,
          args: readonly string[],
          opts: Record<string, unknown>,
          cb?: (err: Error | null, stdout: string, stderr: string) => void,
        ) => {
          if (file !== 'powershell.exe') {
            return (actualChildProcess.execFile as (...a: unknown[]) => unknown)(file, args, opts, cb);
          }
          if (typeof cb === 'function') {
            cb(new Error('not running'), '', '');
          }
          return {} as ReturnType<typeof actualChildProcess.execFile>;
        },
      );
      (execFileSpy as unknown as Record<symbol, unknown>)[promisify.custom] = (
        file: string,
        args: readonly string[],
        opts: Record<string, unknown>,
      ) =>
        new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
          execFileSpy(file, args, opts, (err: Error | null, stdout: string, stderr: string) => {
            if (err) reject(err);
            else resolve({ stdout, stderr });
          });
        });

      vi.doMock('node:child_process', () => ({
        ...actualChildProcess,
        spawn: spawnSpy,
        execFile: execFileSpy,
      }));

      const cliProcessMod = await import('../src/drivers/cli-process.js');
      const child1 = cliProcessMod.spawnWindowsSafe(process.execPath, ['-e', 'process.exit(0)']);
      await new Promise<void>(resolve => child1.once('close', () => resolve()));
      expect(spawnSpy).toHaveBeenCalledWith(
        process.execPath,
        ['-e', 'process.exit(0)'],
        expect.objectContaining({ windowsHide: true, shell: false }),
      );

      spawnSpy.mockClear();
      const proc = new cliProcessMod.CliProcess(
        process.execPath,
        ['-e', 'setTimeout(() => {}, 50)'],
        tmpdir(),
      );
      await proc.close();
      expect(spawnSpy).toHaveBeenCalledWith(
        process.execPath,
        ['-e', 'setTimeout(() => {}, 50)'],
        expect.objectContaining({ windowsHide: true, shell: false }),
      );

      // Verify browser-connection passes windowsHide: true to powershell.exe on win32
      const fakeProgramFiles = makeTempDir('nano-win-chrome-');
      const chromeDir = join(fakeProgramFiles, 'Google/Chrome/Application');
      rmSync(chromeDir, { recursive: true, force: true });
      const fsMod = await import('node:fs');
      fsMod.mkdirSync(chromeDir, { recursive: true });
      const fakeChrome = join(chromeDir, 'chrome.exe');
      writeFileSync(fakeChrome, 'binary', { mode: 0o755 });

      const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
      vi.stubEnv('PROGRAMFILES', fakeProgramFiles);
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
      try {
        const browserMod = await import('../src/computer/browser-connection.js');
        await expect(browserMod.dailyPrerequisites('Default')).rejects.toThrow(
          /Open daily Chrome on the node/,
        );
        expect(execFileSpy).toHaveBeenCalledWith(
          'powershell.exe',
          expect.any(Array),
          expect.objectContaining({ windowsHide: true }),
          expect.any(Function),
        );
      } finally {
        if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
        vi.unstubAllEnvs();
      }
    } finally {
      vi.doUnmock('node:child_process');
      vi.resetModules();
    }
  });
});

describe('CLI-4: Windows controlled CLI .cmd resolution & case-insensitive env merging', () => {
  it('merges env overrides case-insensitively on win32 without duplicate Path/PATH keys', () => {
    const cliEnv = buildControlledCliEnvironment(
      { Path: 'C:\\Windows\\System32', PATH: 'C:\\Windows\\System32;C:\\Tools', SystemRoot: 'C:\\Windows' },
      { path: 'D:\\Custom\\bin;C:\\Windows\\System32', API_TOKEN: 'secret' },
      'win32',
    );
    const pathKeys = Object.keys(cliEnv).filter(k => k.toUpperCase() === 'PATH');
    expect(pathKeys).toHaveLength(1);
    expect(cliEnv[pathKeys[0]!]).toBe('D:\\Custom\\bin;C:\\Windows\\System32');
    expect(cliEnv.API_TOKEN).toBe('secret');

    const mcpEnv = buildDynamicMcpStdioEnv(
      { Path: 'C:\\Windows\\System32', HTTP_PROXY: 'http://old:8080' },
      { PATH: 'C:\\Custom\\mcp;C:\\Windows\\System32', http_proxy: 'http://127.0.0.1:${credential:port}' },
      { port: '7890' },
      'win32',
    );
    const mcpPathKeys = Object.keys(mcpEnv).filter(k => k.toUpperCase() === 'PATH');
    const mcpProxyKeys = Object.keys(mcpEnv).filter(k => k.toUpperCase() === 'HTTP_PROXY');
    expect(mcpPathKeys).toHaveLength(1);
    expect(mcpEnv[mcpPathKeys[0]!]).toBe('C:\\Custom\\mcp;C:\\Windows\\System32');
    expect(mcpProxyKeys).toHaveLength(1);
    expect(mcpEnv[mcpProxyKeys[0]!]).toBe('http://127.0.0.1:7890');
  });

  it('resolves bare controlled CLI names to .cmd/.bat shims on win32 so buildWindowsSafeSpawnSpec wraps them safely', async () => {
    const binDir = makeTempDir('nano-win-shim-');
    const cmdShim = join(binDir, 'lark-cli.cmd');
    writeFileSync(cmdShim, '@echo off\r\necho ok\r\n', 'utf8');

    const env = buildControlledCliEnvironment({ Path: binDir, systemroot: 'D:\\Windows' }, {}, 'win32');
    const resolved = await resolveControlledCliExecutable('lark-cli', env, 'win32');
    expect(resolved).toBe(cmdShim);

    const spec = buildWindowsSafeSpawnSpec(resolved, ['im', 'send'], env, 'win32');
    expect(spec.command).toBe('D:\\Windows\\System32\\cmd.exe');
    expect(spec.windowsVerbatimArguments).toBe(true);

    // Non-win32 leaves bare command untouched
    expect(await resolveControlledCliExecutable('lark-cli', { PATH: binDir }, 'darwin')).toBe('lark-cli');
  });

  it('enforces targetBinding validation against raw input.command before resolving executable', async () => {
    const stateDir = makeTempDir('nano-vault-cli4-');
    const vault = new HostCredentialVault({ nodeStateDir: stateDir });
    try {
      const script = join(stateDir, 'echo-env.mjs');
      writeFileSync(script, 'console.log("ok:" + process.env.MY_KEY);\n', 'utf8');
      await vault.submitAndVerify({
        agent_id: 'agent-w',
        consumer_id: 'cli.bound',
        credential_slot: 'token',
        delivery_mode: 'cli',
        target_binding: {
          kind: 'cli',
          command: process.execPath,
          args_prefix: [script],
          delivery: 'env',
          env_names: ['MY_KEY'],
        },
        request_id: 'r1',
        submit_attempt_id: 'a1',
        card_seq: 1,
        attempt_seq: 1,
        values: { MY_KEY: 'top-secret-val-123' },
      });

      await expect(
        vault.runControlledCli({
          agentId: 'agent-w',
          consumerId: 'cli.bound',
          slotId: 'token',
          command: 'unauthorized-binary',
          args: [script],
        }),
      ).rejects.toThrow();

      const res = await vault.runControlledCli({
        agentId: 'agent-w',
        consumerId: 'cli.bound',
        slotId: 'token',
        command: process.execPath,
        args: [script],
      });
      expect(res.exit_code).toBe(0);
      expect(res.stdout).toContain('ok:[redacted]');
    } finally {
      vault.close();
    }
  });
});

describe('CLI-5: case-insensitive SystemRoot fallback & exited-PID tolerance in process-tree', () => {
  it('resolves SystemRoot case-insensitively and falls back to C:\\Windows', () => {
    expect(resolveWindowsSystemRoot({ systemroot: 'D:\\WinNT' }, {})).toBe('D:\\WinNT');
    expect(resolveWindowsSystemRoot({ SYSTEMROOT: 'E:\\Windows' }, {})).toBe('E:\\Windows');
    expect(resolveWindowsSystemRoot({}, { SystemRoot: 'F:\\Windows' })).toBe('F:\\Windows');
    expect(resolveWindowsSystemRoot({}, {})).toBe('C:\\Windows');

    const spec = buildWindowsSafeSpawnSpec(
      'C:\\Tools\\codex.cmd',
      ['--version'],
      { systemroot: 'D:\\WinNT' },
      'win32',
    );
    expect(spec.command).toBe('D:\\WinNT\\System32\\cmd.exe');
  });

  it('ignores taskkill errors when target PID has already exited (ESRCH) and rethrows when still alive', async () => {
    expect(
      isProcessExited(99999, () => {
        throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
      }),
    ).toBe(true);
    expect(isProcessExited(12345, () => true)).toBe(false);
    expect(
      isProcessExited(12345, () => {
        throw Object.assign(new Error('access denied'), { code: 'EPERM' });
      }),
    ).toBe(false);

    const executeCalls: Array<{ file: string; args: readonly string[]; options: unknown }> = [];
    await expect(
      terminateRuntimeTree(4242, 3000, {
        platform: 'win32',
        env: { systemroot: 'D:\\Windows' },
        execute: async (file, args, options) => {
          executeCalls.push({ file, args, options });
          throw Object.assign(new Error('ERROR: The process "4242" not found.'), { code: 128 });
        },
        kill: () => {
          throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
        },
      }),
    ).resolves.toBeUndefined();

    expect(executeCalls).toEqual([
      {
        file: 'D:\\Windows\\System32\\taskkill.exe',
        args: ['/pid', '4242', '/t', '/f'],
        options: { timeout: 3000, windowsHide: true },
      },
    ]);

    await expect(
      terminateRuntimeTree(4242, 3000, {
        platform: 'win32',
        env: {},
        execute: async () => {
          throw Object.assign(new Error('Access is denied.'), { code: 1 });
        },
        kill: () => true,
      }),
    ).rejects.toThrow('Access is denied.');
  });

  it('closes CliProcess cleanly when subprocess exits concurrently with close()', async () => {
    const proc = new CliProcess(process.execPath, ['-e', 'process.exit(0)'], tmpdir());
    await expect(proc.close()).resolves.toBeUndefined();
  });
});

describe('CLI-6: Codex signature TOML path escaping & EXDEV cross-drive auth fallback', () => {
  it('formats TOML model_instructions_file safely for both native binaries and Windows .cmd shims', () => {
    const winPath = 'C:\\Users\\alice\\AppData\\Local\\Temp\\nano-signature-abc\\instructions.md';

    const nativeOverride = formatCodexModelInstructionsOverride(winPath, false);
    expect(nativeOverride).toBe(`model_instructions_file=${JSON.stringify(winPath)}`);

    const batchOverride = formatCodexModelInstructionsOverride(winPath, true);
    expect(batchOverride).toBe(`model_instructions_file='${winPath}'`);
    expect(batchOverride).not.toContain('"');

    // Must pass buildWindowsSafeSpawnSpec for codex.cmd without throwing on double quotes
    const batchSpec = buildWindowsSafeSpawnSpec(
      'C:\\Users\\alice\\AppData\\Roaming\\npm\\codex.cmd',
      ['exec', '-c', batchOverride],
      { SystemRoot: 'C:\\Windows' },
      'win32',
    );
    expect(batchSpec.windowsVerbatimArguments).toBe(true);

    // Paths containing an apostrophe under .cmd use multiline TOML literal quotes '''...'''
    const apostrophePath = "C:\\Users\\O'Brien\\Temp\\nano-signature-1\\instructions.md";
    const apostropheBatch = formatCodexModelInstructionsOverride(apostrophePath, true);
    expect(apostropheBatch).toBe(`model_instructions_file='''${apostrophePath}'''`);
    expect(apostropheBatch).not.toContain('"');
  });

  it('falls back to copyFile when hardlink throws EXDEV on win32, ignores ENOENT, and rethrows EACCES', async () => {
    const dir = makeTempDir('nano-codex-auth-');
    const sourceAuth = join(dir, 'source-auth.json');
    const targetAuth = join(dir, 'target-auth.json');
    writeFileSync(sourceAuth, '{"token":"win32-cross-drive"}', 'utf8');

    const linkExdev = vi.fn(async () => {
      throw Object.assign(new Error('cross-device link not permitted'), { code: 'EXDEV' });
    });

    await stageCodexSignatureAuth(sourceAuth, targetAuth, 'win32', {
      link: linkExdev,
      copyFile,
      symlink,
    });
    expect(linkExdev).toHaveBeenCalledOnce();
    expect(readFileSync(targetAuth, 'utf8')).toBe('{"token":"win32-cross-drive"}');

    // ENOENT is ignored cleanly when user has no auth.json file
    await expect(
      stageCodexSignatureAuth(join(dir, 'missing.json'), join(dir, 'out.json'), 'win32', {
        link: async () => {
          throw Object.assign(new Error('not found'), { code: 'ENOENT' });
        },
        copyFile,
        symlink,
      }),
    ).resolves.toBeUndefined();

    // Non-EXDEV/ENOENT errors still surface
    await expect(
      stageCodexSignatureAuth(sourceAuth, join(dir, 'denied.json'), 'win32', {
        link: async () => {
          throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
        },
        copyFile,
        symlink,
      }),
    ).rejects.toThrow('permission denied');
  });
});
