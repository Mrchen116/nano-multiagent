import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatWindowsCommandLine,
  quoteWin32Argument,
  resolveWindowsJobRunnerPath,
  wrapWithWindowsJobRunner,
} from '../src/drivers/windows-job-runner.js';

describe('windows-job-runner command formatting, path resolution, and CliProcess wrapping', () => {
  const temps: string[] = [];

  function makeFakeRunner(): string {
    const dir = mkdtempSync(join(tmpdir(), 'nano-job-runner-'));
    temps.push(dir);
    const runner = join(dir, 'WindowsJobRunner.exe');
    writeFileSync(runner, 'MZ');
    return runner;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
    for (const dir of temps.splice(0, temps.length)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('quotes Win32 argv tokens with Microsoft CommandLineToArgvW backslash and quote rules', () => {
    expect(quoteWin32Argument('')).toBe('""');
    expect(quoteWin32Argument('simple')).toBe('simple');
    expect(quoteWin32Argument('C:\\Program Files\\Node\\node.exe')).toBe('"C:\\Program Files\\Node\\node.exe"');
    expect(quoteWin32Argument('C:\\path with space\\')).toBe('"C:\\path with space\\\\"');
    expect(quoteWin32Argument('{"key":"val\\"ue"}')).toBe('"{\\"key\\":\\"val\\\\\\"ue\\"}"');
    expect(() => quoteWin32Argument('bad\0arg')).toThrow(/Invalid Windows worker argument/);
  });

  it('formats standard and verbatim (cmd.exe) command lines cleanly and rejects NUL bytes', () => {
    expect(
      formatWindowsCommandLine(
        'C:\\Program Files\\nodejs\\node.exe',
        ['C:\\Users\\Alice Smith\\cli.js', '--tools', '', '--json', '{"a":1}'],
        false,
      ),
    ).toBe('"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Alice Smith\\cli.js" --tools "" --json "{\\"a\\":1}"');

    expect(
      formatWindowsCommandLine(
        'C:\\Windows\\System32\\cmd.exe',
        ['/d', '/v:off', '/s', '/c', '"set "NANO_CLI_COMMAND="&%NANO_CLI_COMMAND%"'],
        true,
      ),
    ).toBe('C:\\Windows\\System32\\cmd.exe /d /v:off /s /c "set "NANO_CLI_COMMAND="&%NANO_CLI_COMMAND%"');

    expect(() => formatWindowsCommandLine('node\0.exe', [], false)).toThrow(/Invalid Windows worker argument/);
    expect(() => formatWindowsCommandLine('node.exe', ['ok', 'bad\0'], true)).toThrow(
      /Invalid Windows worker argument/,
    );
  });

  it('resolves runner path via override, honors case-insensitive disable flags, and avoids env key collisions', () => {
    const runner = makeFakeRunner();
    expect(resolveWindowsJobRunnerPath({ NANO_WINDOWS_JOB_RUNNER_PATH: runner })).toBe(runner);
    expect(
      resolveWindowsJobRunnerPath({
        NANO_WINDOWS_JOB_RUNNER_PATH: runner,
        nano_disable_windows_job_runner: '1',
      }),
    ).toBeNull();
    expect(
      resolveWindowsJobRunnerPath({
        NANO_WINDOWS_JOB_RUNNER_PATH: runner,
        NANO_DISABLE_WINDOWS_JOB_RUNNER: '0',
      }),
    ).toBe(runner);

    const baseSpec = {
      command: 'C:\\Tools\\codex.exe',
      args: ['--flag', 'hello world'],
      env: { nano_job_runner_spec: 'user-value', PATH: 'C:\\Tools' },
      windowsVerbatimArguments: false,
    };

    // POSIX platforms are never wrapped.
    const darwin = wrapWithWindowsJobRunner(baseSpec, { platform: 'darwin', runnerPath: runner, parentPid: 999 });
    expect(darwin.wrapped).toBe(false);
    expect(darwin.command).toBe(baseSpec.command);

    // Windows wraps with a collision-free case-insensitive env key and sets windowsVerbatimArguments=false.
    const win = wrapWithWindowsJobRunner(baseSpec, { platform: 'win32', runnerPath: runner, parentPid: 999 });
    expect(win.wrapped).toBe(true);
    expect(win.command).toBe(runner);
    expect(win.specEnvKey).toBe('NANO_JOB_RUNNER_SPEC_');
    expect(win.args).toEqual(['--spec-env', 'NANO_JOB_RUNNER_SPEC_']);
    expect(win.windowsVerbatimArguments).toBe(false);
    expect(win.env.nano_job_runner_spec).toBe('user-value');
    expect(JSON.parse(win.env.NANO_JOB_RUNNER_SPEC_!)).toEqual({
      application: 'C:\\Tools\\codex.exe',
      commandLine: 'C:\\Tools\\codex.exe --flag "hello world"',
      parentPid: 999,
    });
  });

  it('wraps Windows .cmd CLI spawns in CliProcess with windowsVerbatimArguments=false on the runner', async () => {
    const runner = makeFakeRunner();
    const spawnMock = vi.fn(() => {
      const child = Object.assign(new EventEmitter(), {
        pid: 7777,
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: vi.fn(),
      });
      queueMicrotask(() => child.emit('close', 0, null));
      return child;
    });

    vi.doMock('node:child_process', () => ({ spawn: spawnMock }));
    const platformDesc = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    try {
      const { CliProcess } = await import('../src/drivers/cli-process.js');
      const proc = new CliProcess('C:\\Tools\\agent.cmd', ['--acp', 'hello world'], tmpdir(), {
        env: { NANO_WINDOWS_JOB_RUNNER_PATH: runner, SystemRoot: 'C:\\Windows' },
      });
      await proc.close();
    } finally {
      Object.defineProperty(process, 'platform', platformDesc);
      vi.doUnmock('node:child_process');
    }

    expect(spawnMock).toHaveBeenCalledTimes(1);
    const [cmd, args, opts] = spawnMock.mock.calls[0] as unknown as [string, string[], Record<string, unknown>];
    expect(cmd).toBe(runner);
    expect(args).toEqual(['--spec-env', 'NANO_JOB_RUNNER_SPEC']);
    expect(opts.windowsVerbatimArguments).toBe(false);
    expect(opts.windowsHide).toBe(true);
    expect(opts.shell).toBe(false);
    const runnerEnv = opts.env as Record<string, string>;
    const payload = JSON.parse(runnerEnv.NANO_JOB_RUNNER_SPEC!);
    expect(payload.application).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(payload.commandLine).toContain('NANO_CLI_COMMAND');
    expect(payload.parentPid).toBe(process.pid);
  });
});
