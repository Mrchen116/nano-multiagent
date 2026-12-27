import { spawn } from 'node:child_process';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildDynamicMcpStdioEnv,
  buildSafeWindowsBatchSpawn,
  closeMcpClientAndTree,
  findWindowsWorker,
  isDirectEntrypoint,
} from '../src/index.js';
import { isHostMcpDirectEntrypoint } from '../src/mcp/host-mcp-stdio.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {});
  }
});

describe('Unit 3: Windows CLI shims, batch escaping, entrypoint matching, and dynamic MCP env', () => {
  it('prefers Windows .cmd/.exe over extensionless POSIX npm wrappers for explicit paths', async () => {
    const dir = await makeTempDir('nano-win-shim-');
    const posixShim = join(dir, 'opencode');
    const cmdShim = join(dir, 'opencode.cmd');
    await writeFile(posixShim, '#!/bin/sh\necho posix\n', 'utf8');
    await writeFile(cmdShim, '@echo off\r\necho cmd\r\n', 'utf8');

    const resolved = await findWindowsWorker(posixShim, '');
    expect(resolved).toBe(cmdShim);
  });

  it('escapes trailing backslashes in buildSafeWindowsBatchSpawn so CommandLineToArgvW does not swallow next args', () => {
    const built = buildSafeWindowsBatchSpawn(
      'C:\\Tools\\claude.cmd',
      ['--add-dir', 'D:\\', '--model', 'sonnet', 'C:\\end\\\\'],
      { Path: 'C:\\Windows\\System32' },
      'C:\\Windows',
    );
    expect(built.env.NANO_CLI_COMMAND).toBe(
      '"C:\\Tools\\claude.cmd" "--add-dir" "D:\\\\" "--model" "sonnet" "C:\\end\\\\\\\\"',
    );
  });

  it('matches real report-bridge and host-mcp-stdio entrypoint guards across symlinks, 8.3 short paths, and \\\\?\\ prefixes', async () => {
    const dir = await makeTempDir('nano-entry-');
    const realFile = join(dir, 'Server.js');
    const linkFile = join(dir, 'alias.js');
    await writeFile(realFile, 'export {};\n', 'utf8');
    await symlink(realFile, linkFile);

    const metaUrl = pathToFileURL(realFile).href;
    for (const check of [isDirectEntrypoint, isHostMcpDirectEntrypoint]) {
      expect(check(linkFile, metaUrl)).toBe(true);
      expect(check(realFile.toUpperCase(), metaUrl, 'win32')).toBe(true);
      expect(check(join(dir, 'other.js'), metaUrl)).toBe(false);
      // Simulate Windows realpathSync.native expanding an 8.3 short path with verbatim \\?\ prefix.
      const nativeMap = (target: string) =>
        target.includes('RUNNER~1') ? '\\\\?\\C:\\Users\\RunnerAdmin\\App\\host-mcp-stdio.js' : 'C:\\Users\\RunnerAdmin\\App\\host-mcp-stdio.js';
      expect(check('C:\\Users\\RUNNER~1\\App\\host-mcp-stdio.js', metaUrl, 'win32', nativeMap)).toBe(true);
    }

    // Spawn the real standalone host-mcp-stdio.ts via a symlinked entrypoint under raw node and verify ping succeeds.
    const hostMcpScript = resolve(fileURLToPath(new URL('../src/mcp/host-mcp-stdio.ts', import.meta.url)));
    const hostMcpLink = join(dir, 'host-mcp-alias.ts');
    await symlink(hostMcpScript, hostMcpLink);
    const child = spawn(process.execPath, [hostMcpLink, '--computer-mcp', join(dir, 'unused.sock')], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    try {
      const rl = createInterface({ input: child.stdout });
      const linePromise = new Promise<string>((res, rej) => {
        const timer = setTimeout(() => rej(new Error('Timed out waiting for host-mcp-stdio ping reply')), 5_000);
        rl.once('line', line => {
          clearTimeout(timer);
          res(line);
        });
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping' }) + '\n');
      const reply = JSON.parse(await linePromise) as { id?: number; result?: Record<string, unknown> };
      expect(reply).toMatchObject({ id: 7, result: {} });
    } finally {
      child.kill();
    }
  });

  it('canonicalizes StdioClientTransport default Windows env keys to UPPERCASE so env_template overrides take precedence', () => {
    const built = buildDynamicMcpStdioEnv(
      {
        Path: 'C:\\Old\\bin',
        Temp: 'C:\\OldTmp',
        ProgramData: 'C:\\ProgramData',
        'ProgramFiles(x86)': 'C:\\Program Files (x86)',
        ProgramW6432: 'C:\\Program Files',
        CustomMixed: 'keep',
      },
      { path: 'C:\\Custom\\bin;C:\\Old\\bin', TEMP: 'D:\\FastTmp', API_TOKEN: '${credential:token}' },
      { token: 'sec-123' },
      'win32',
    );
    expect(built.PATH).toBe('C:\\Custom\\bin;C:\\Old\\bin');
    expect(built.Path).toBeUndefined();
    expect(built.TEMP).toBe('D:\\FastTmp');
    expect(built.Temp).toBeUndefined();
    expect(built.PROGRAMDATA).toBe('C:\\ProgramData');
    expect(built.ProgramData).toBeUndefined();
    expect(built['PROGRAMFILES(X86)']).toBe('C:\\Program Files (x86)');
    expect(built['ProgramFiles(x86)']).toBeUndefined();
    expect(built.PROGRAMW6432).toBe('C:\\Program Files');
    expect(built.ProgramW6432).toBeUndefined();
    expect(built.API_TOKEN).toBe('sec-123');
    expect(built.CustomMixed).toBe('keep');
  });

  it('kills the stdio process tree BEFORE client.close() on win32 so cmd.exe grandchildren are reaped cleanly', async () => {
    const order: string[] = [];
    await closeMcpClientAndTree(
      {
        close: async () => {
          order.push('client.close');
        },
      },
      { pid: 43210 },
      {
        platform: 'win32',
        terminateTree: async pid => {
          order.push(`terminateTree:${pid}`);
        },
      },
    );
    expect(order).toEqual(['terminateTree:43210', 'client.close']);

    const posixOrder: string[] = [];
    await closeMcpClientAndTree(
      {
        close: async () => {
          posixOrder.push('client.close');
        },
      },
      { pid: 43210 },
      {
        platform: 'darwin',
        terminateTree: async pid => {
          posixOrder.push(`terminateTree:${pid}`);
        },
      },
    );
    expect(posixOrder).toEqual(['client.close']);
  });
});
