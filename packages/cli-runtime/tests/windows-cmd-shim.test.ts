import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  parseWindowsCmdShim,
  resetWindowsCmdShimCacheForTests,
  resolveWindowsCmdShim,
} from '../src/drivers/windows-cmd-shim.js';
import { formatWindowsCommandLine } from '../src/drivers/windows-job-runner.js';

const MODERN_NPM_SHIM = [
  '@ECHO off',
  'GOTO start',
  ':find_dp0',
  'SET dp0=%~dp0',
  'EXIT /b',
  ':start',
  'SETLOCAL',
  'CALL :find_dp0',
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ') ELSE (',
  '  SET "_prog=node"',
  '  SET PATHEXT=%PATHEXT:;.JS;=;%',
  ')',
  '',
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@acme\\cli\\bin\\cli.js" %*',
].join('\r\n');

const LEGACY_NPM_SHIM = [
  '@IF EXIST "%~dp0\\node.exe" (',
  '  "%~dp0\\node.exe"  "%~dp0\\node_modules\\legacy\\cli.js" %*',
  ') ELSE (',
  '  @SETLOCAL',
  '  @SET PATHEXT=%PATHEXT:;.JS;=;%',
  '  node  "%~dp0\\node_modules\\legacy\\cli.js" %*',
  ')',
].join('\r\n');

const PNPM_NODE_PATH_SHIM = [
  '@SETLOCAL',
  '@IF NOT DEFINED NODE_PATH (',
  '  @SET "NODE_PATH=C:\\Users\\alice\\AppData\\Local\\pnpm\\global\\5\\node_modules"',
  ') ELSE (',
  '  @SET "NODE_PATH=C:\\Users\\alice\\AppData\\Local\\pnpm\\global\\5\\node_modules;%NODE_PATH%"',
  ')',
  '@IF EXIST "%~dp0\\node.exe" (',
  '  "%~dp0\\node.exe"  "%~dp0\\..\\pkg\\cli.js" %*',
  ') ELSE (',
  '  @SETLOCAL',
  '  @SET PATHEXT=%PATHEXT:;.JS;=;%',
  '  node  "%~dp0\\..\\pkg\\cli.js" %*',
  ')',
].join('\r\n');

const NPM_DIRECT_FIND_DP0_SHIM = [
  '@echo off',
  'GOTO start',
  ':find_dp0',
  'SET dp0=%~dp0',
  'EXIT /b',
  ':start',
  'SETLOCAL',
  'CALL :find_dp0',
  '"%dp0%\\vendor\\bin.exe" %*',
].join('\r\n');

const NPM_DIRECT_PLAIN_SHIM = '@echo off\r\n"%~dp0\\vendor\\bin.exe" %*\r\n';
const PNPM_DIRECT_EXE_SHIM = '@"%~dp0\\..\\vendor\\tool.exe" %*\r\n';

describe('windows-cmd-shim strict whitelist unwrapping', () => {
  const temps: string[] = [];

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'nano-win-shim-'));
    temps.push(dir);
    return dir;
  }

  afterEach(() => {
    resetWindowsCmdShimCacheForTests();
    vi.restoreAllMocks();
    vi.resetModules();
    for (const dir of temps.splice(0, temps.length)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parses modern npm, legacy npm, pnpm NODE_PATH, and direct native .exe shims', () => {
    expect(parseWindowsCmdShim(`\uFEFF${MODERN_NPM_SHIM}`)).toEqual({
      kind: 'node',
      script: 'node_modules\\@acme\\cli\\bin\\cli.js',
    });
    expect(parseWindowsCmdShim(LEGACY_NPM_SHIM)).toEqual({
      kind: 'node',
      script: 'node_modules\\legacy\\cli.js',
    });
    expect(parseWindowsCmdShim(PNPM_NODE_PATH_SHIM)).toEqual({
      kind: 'node',
      script: '..\\pkg\\cli.js',
      nodePathPrefix: 'C:\\Users\\alice\\AppData\\Local\\pnpm\\global\\5\\node_modules',
    });
    expect(parseWindowsCmdShim(NPM_DIRECT_FIND_DP0_SHIM)).toEqual({
      kind: 'direct',
      target: 'vendor\\bin.exe',
    });
    expect(parseWindowsCmdShim(NPM_DIRECT_PLAIN_SHIM)).toEqual({
      kind: 'direct',
      target: 'vendor\\bin.exe',
    });
    expect(parseWindowsCmdShim(PNPM_DIRECT_EXE_SHIM)).toEqual({
      kind: 'direct',
      target: '..\\vendor\\tool.exe',
    });
  });

  it('rejects non-standard batch files, %dp0% without :find_dp0, divergent branches, ADS, drive-relative, and UNC targets', () => {
    expect(parseWindowsCmdShim('@echo off\r\necho hello\r\nnode "%~dp0\\cli.js" %*')).toBeNull();
    expect(parseWindowsCmdShim('@"%dp0%\\tool.exe" %*')).toBeNull();
    expect(parseWindowsCmdShim('@echo off\r\n"%dp0%\\tool.exe" %*')).toBeNull();
    expect(parseWindowsCmdShim(LEGACY_NPM_SHIM.replaceAll('%~dp0', '%dp0%'))).toBeNull();
    expect(parseWindowsCmdShim('@echo off\r\n"%~dp0\\evil.js:stream" %*')).toBeNull();
    expect(parseWindowsCmdShim('@echo off\r\n"%~dp0\\%USERPROFILE%\\cli.js" %*')).toBeNull();
    expect(parseWindowsCmdShim('@echo off\r\n"%~dp0\\C:\\Windows\\cmd.exe" %*')).toBeNull();
    expect(parseWindowsCmdShim('@echo off\r\n"%~dp0\\D:evil.exe" %*')).toBeNull();
    expect(parseWindowsCmdShim('@echo off\r\n"%~dp0\\\\server\\share\\a.exe" %*')).toBeNull();

    const divergent = PNPM_NODE_PATH_SHIM.replace(
      'node  "%~dp0\\..\\pkg\\cli.js" %*',
      'node  "%~dp0\\..\\pkg\\other.js" %*',
    );
    expect(parseWindowsCmdShim(divergent)).toBeNull();

    const expandedNodePath = PNPM_NODE_PATH_SHIM.replace(
      'C:\\Users\\alice\\AppData\\Local\\pnpm\\global\\5\\node_modules',
      '%APPDATA%\\pnpm',
    );
    expect(parseWindowsCmdShim(expandedNodePath)).toBeNull();
  });

  it('unwraps verified npm shims, rejects NUL args, and passes JSON/quoted/multiline args with windowsVerbatimArguments=false', async () => {
    const { buildWindowsSafeSpawnSpec } = await import('../src/drivers/cli-process.js');
    const dir = makeTempDir();
    const binDir = join(dir, 'npm');
    const scriptDir = join(binDir, 'node_modules', '@acme', 'cli', 'bin');
    mkdirSync(scriptDir, { recursive: true });
    const shimPath = join(binDir, 'acme.cmd');
    const scriptPath = join(scriptDir, 'cli.js');
    const nodePath = join(binDir, 'node.exe');
    writeFileSync(shimPath, MODERN_NPM_SHIM);
    writeFileSync(scriptPath, 'console.log("ok");\n');
    writeFileSync(nodePath, '');

    const jsonArg = '{"mode":"strict","prompt":"line1\nline2"}';
    const spec = buildWindowsSafeSpawnSpec(
      shimPath,
      ['--config', jsonArg],
      { SystemRoot: 'C:\\Windows', PATH: '', NANO_DISABLE_CMD_SHIM_RESOLUTION: '0' },
      'win32',
    );
    expect(spec.command).toBe(nodePath);
    expect(spec.args).toEqual([scriptPath, '--config', jsonArg]);
    expect(spec.windowsVerbatimArguments).toBe(false);
    expect(spec.env.NANO_CLI_COMMAND).toBeUndefined();

    expect(() =>
      buildWindowsSafeSpawnSpec(shimPath, ['bad\0arg'], { SystemRoot: 'C:\\Windows' }, 'win32'),
    ).toThrow(/Invalid Windows worker argument/);
  });

  it('passes windowsVerbatimArguments=false from CliProcess for unwrapped Windows .cmd shims both directly and via WindowsJobRunner', async () => {
    const dir = makeTempDir();
    const binDir = join(dir, 'Alice Smith', 'npm');
    const scriptDir = join(binDir, 'node_modules', '@acme', 'cli', 'bin');
    mkdirSync(scriptDir, { recursive: true });
    const shimPath = join(binDir, 'claude.cmd');
    const scriptPath = join(scriptDir, 'cli.js');
    const nodePath = join(binDir, 'node.exe');
    const fakeRunner = join(dir, 'WindowsJobRunner.exe');
    writeFileSync(shimPath, MODERN_NPM_SHIM);
    writeFileSync(scriptPath, '');
    writeFileSync(nodePath, '');
    writeFileSync(fakeRunner, 'MZ');

    const spawnMock = vi.fn(() => {
      const child = Object.assign(new EventEmitter(), {
        pid: 4242,
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: vi.fn(),
      });
      queueMicrotask(() => child.emit('close', 0, null));
      return child;
    });

    const shimArgs = ['--tools', '', '--json', '{"a":1}'];
    vi.doMock('node:child_process', () => ({ spawn: spawnMock }));
    const platformDesc = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    try {
      const { CliProcess } = await import('../src/drivers/cli-process.js');
      // 1. Direct unwrapped spawn when WindowsJobRunner is disabled.
      const directProc = new CliProcess(shimPath, shimArgs, dir, {
        env: { NANO_DISABLE_WINDOWS_JOB_RUNNER: '1' },
      });
      await directProc.close();

      // 2. Wrapped spawn when WindowsJobRunner is active: runner receives the unwrapped node.exe spec.
      const wrappedProc = new CliProcess(shimPath, shimArgs, dir, {
        env: {
          NANO_DISABLE_WINDOWS_JOB_RUNNER: '0',
          NANO_WINDOWS_JOB_RUNNER_PATH: fakeRunner,
        },
      });
      await wrappedProc.close();
    } finally {
      Object.defineProperty(process, 'platform', platformDesc);
      vi.doUnmock('node:child_process');
    }

    expect(spawnMock).toHaveBeenCalledTimes(2);
    const [directCmd, directArgs, directOpts] = spawnMock.mock.calls[0] as unknown as [
      string,
      string[],
      Record<string, unknown>,
    ];
    expect(directCmd).toBe(nodePath);
    expect(directArgs).toEqual([scriptPath, ...shimArgs]);
    expect(directOpts.windowsVerbatimArguments).toBe(false);
    expect(directOpts.shell).toBe(false);

    const [wrappedCmd, wrappedArgs, wrappedOpts] = spawnMock.mock.calls[1] as unknown as [
      string,
      string[],
      Record<string, unknown>,
    ];
    expect(wrappedCmd).toBe(fakeRunner);
    expect(wrappedArgs).toEqual(['--spec-env', 'NANO_JOB_RUNNER_SPEC']);
    expect(wrappedOpts.windowsVerbatimArguments).toBe(false);
    expect(wrappedOpts.shell).toBe(false);
    const runnerEnv = wrappedOpts.env as Record<string, string>;
    expect(JSON.parse(runnerEnv.NANO_JOB_RUNNER_SPEC!)).toEqual({
      application: nodePath,
      commandLine: formatWindowsCommandLine(nodePath, [scriptPath, ...shimArgs], false),
      parentPid: process.pid,
    });
  });

  it('deduplicates mixed-case NODE_PATH overrides, honors case-insensitive env keys, and invalidates caches cleanly', async () => {
    const { buildWindowsSafeSpawnSpec } = await import('../src/drivers/cli-process.js');
    const dir = makeTempDir();
    const binDir = join(dir, 'bin');
    const pkgDir = join(dir, 'pkg');
    const nodeBinDir = join(dir, 'nodejs');
    mkdirSync(binDir, { recursive: true });
    mkdirSync(pkgDir, { recursive: true });
    mkdirSync(nodeBinDir, { recursive: true });
    const shimPath = join(binDir, 'tool.cmd');
    const scriptPath = join(pkgDir, 'cli.js');
    writeFileSync(shimPath, PNPM_NODE_PATH_SHIM);
    writeFileSync(scriptPath, '');

    // Before node.exe exists, returns null — and MUST NOT permanently cache the negative lookup.
    expect(resolveWindowsCmdShim(shimPath, { Path: nodeBinDir, pathext: '.exe' })).toBeNull();
    const nodeExe = join(nodeBinDir, 'node.exe');
    writeFileSync(nodeExe, '');

    const unwrapped = buildWindowsSafeSpawnSpec(
      shimPath,
      ['--json', '{"ok":true}'],
      { Path: nodeBinDir, pathext: '.EXE', Node_Path: 'D:\\old', NODE_PATH: 'D:\\override' },
      'win32',
    );
    expect(unwrapped.command).toBe(nodeExe);
    expect(unwrapped.env.Node_Path).toBeUndefined();
    expect(unwrapped.env.NODE_PATH).toBe(
      'C:\\Users\\alice\\AppData\\Local\\pnpm\\global\\5\\node_modules;D:\\override',
    );

    // Case-insensitive opt-out flag disables unwrapping.
    expect(() =>
      buildWindowsSafeSpawnSpec(
        shimPath,
        ['--json', '{"ok":true}'],
        { Path: nodeBinDir, nano_disable_cmd_shim_resolution: '1', SystemRoot: 'C:\\Windows' },
        'win32',
      ),
    ).toThrow(/Invalid Windows batch worker argument/);

    // Updating the shim file invalidates parseCache and enforces MAX_SHIM_BYTES.
    writeFileSync(shimPath, '@echo off\r\ncustom-tool %*\r\n');
    utimesSync(shimPath, new Date(Date.now() + 2000), new Date(Date.now() + 2000));
    expect(resolveWindowsCmdShim(shimPath, { Path: nodeBinDir })).toBeNull();

    writeFileSync(shimPath, 'a'.repeat(65 * 1024));
    expect(resolveWindowsCmdShim(shimPath, { Path: nodeBinDir })).toBeNull();
  });

  it('honors PATHEXT precedence (does not skip node.com) and resolves direct .exe shims while rejecting .cmd direct targets', () => {
    const dir = makeTempDir();
    const binDir = join(dir, 'bin');
    const vendorDir = join(dir, 'vendor');
    const firstPathDir = join(dir, 'p1');
    const secondPathDir = join(dir, 'p2');
    mkdirSync(binDir, { recursive: true });
    mkdirSync(vendorDir, { recursive: true });
    mkdirSync(firstPathDir, { recursive: true });
    mkdirSync(secondPathDir, { recursive: true });

    const directShim = join(binDir, 'tool.cmd');
    const targetExe = join(vendorDir, 'tool.exe');
    writeFileSync(directShim, PNPM_DIRECT_EXE_SHIM);
    writeFileSync(targetExe, '');
    expect(resolveWindowsCmdShim(directShim, {})).toEqual({
      program: targetExe,
      prefixArgs: [],
    });

    const nestedCmdShim = join(binDir, 'nested.cmd');
    const targetCmd = join(vendorDir, 'other.cmd');
    writeFileSync(nestedCmdShim, '@"%~dp0\\..\\vendor\\other.cmd" %*\r\n');
    writeFileSync(targetCmd, '@echo off\r\n');
    expect(resolveWindowsCmdShim(nestedCmdShim, {})).toBeNull();

    const npmShim = join(binDir, 'acme.cmd');
    const scriptDir = join(binDir, 'node_modules', '@acme', 'cli', 'bin');
    mkdirSync(scriptDir, { recursive: true });
    writeFileSync(npmShim, MODERN_NPM_SHIM);
    writeFileSync(join(scriptDir, 'cli.js'), '');
    writeFileSync(join(firstPathDir, 'node.com'), '');
    writeFileSync(join(secondPathDir, 'node.exe'), '');
    chmodSync(join(secondPathDir, 'node.exe'), 0o755);

    expect(
      resolveWindowsCmdShim(npmShim, {
        PATH: `${firstPathDir};${secondPathDir}`,
        PATHEXT: '.COM;.EXE;.CMD',
      }),
    ).toBeNull();
  });
});
