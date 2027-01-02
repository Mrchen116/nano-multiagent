import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reapTestProcesses } from '../../../tests/process-cleanup.js';

const tempDirs: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  const dirs = tempDirs.splice(0, tempDirs.length);
  if (dirs.length > 0) {
    await reapTestProcesses({ markerPaths: dirs });
  }
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('OPT-16: shared test process-group cleanup', () => {
  it('reaps detached SIGTERM-ignoring and SIGSTOP-stopped child process groups by marker path and pidFile', async () => {
    if (process.platform === 'win32') return;
    const home = mkdtempSync(join(tmpdir(), 'nano-process-update-reap-'));
    tempDirs.push(home);
    const scriptPath = join(home, 'stubborn-gateway.mjs');
    const pidsFile = join(home, 'spawned-pids.log');
    writeFileSync(scriptPath, "process.on('SIGTERM', () => {}); setInterval(() => {}, 10_000);\n", 'utf8');

    const child = spawn(process.execPath, [scriptPath], { detached: true, stdio: 'ignore' });
    child.unref();
    const pid = child.pid!;
    try {
      writeFileSync(pidsFile, `${pid}\n`, 'utf8');
      process.kill(pid, 'SIGSTOP');
      expect(() => process.kill(pid, 0)).not.toThrow();

      await reapTestProcesses({ markerPaths: [home], pidFiles: [pidsFile] });
      expect(() => process.kill(pid, 0)).toThrow();
    } finally {
      try { process.kill(-pid, 'SIGKILL'); } catch { /* already exited */ }
      try { process.kill(pid, 'SIGKILL'); } catch { /* already exited */ }
    }
  });

  it('never signals PID 0, 1, -1, selfPid, or parent/ancestor PIDs even when present in pids or JSON pidFiles', async () => {
    if (process.platform === 'win32') return;
    const home = mkdtempSync(join(tmpdir(), 'nano-process-guard-'));
    tempDirs.push(home);
    const pidFile = join(home, 'peer.json');
    writeFileSync(pidFile, JSON.stringify({ pid: 1, parent: process.ppid }) + '\n', 'utf8');

    const killSpy = vi.spyOn(process, 'kill');
    await reapTestProcesses({
      pidFiles: [pidFile],
      pids: [0, 1, -1, process.pid, process.ppid],
    });
    expect(killSpy).not.toHaveBeenCalled();
  });

  it('skips recycled historical PIDs in pidFiles whose command line does not match markerPaths', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nano-process-reuse-'));
    tempDirs.push(home);
    const pidsFile = join(home, 'spawned-pids.log');
    writeFileSync(pidsFile, '50010\n50020\n', 'utf8');

    const signals: Array<[number, number | NodeJS.Signals | undefined]> = [];
    const killed = new Set<number>();
    const psOutput = [
      '  1000   900  1000 node vitest',
      ' 50010     1 50010 /usr/bin/unrelated-daemon --keep-running',
      ` 50020     1 50020 node ${home}/cli.js run --config ${home}/config.yaml`,
      ' 50021 50020 50020 node child-helper',
    ].join('\n');

    await reapTestProcesses(
      { markerPaths: [home], pidFiles: [pidsFile], pids: [50010] },
      {
        platform: 'darwin',
        selfPid: 1000,
        ppid: 900,
        execFile: async () => ({ stdout: psOutput, stderr: '' }),
        kill: (target, sig) => {
          if (sig === 0) {
            if (killed.has(target)) {
              throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
            }
            return true;
          }
          signals.push([target, sig]);
          if (target < 0) {
            if (-target === 50020) { killed.add(50020); killed.add(50021); }
          } else {
            killed.add(target);
          }
          return true;
        },
        waitMs: 50,
      },
    );

    expect(signals).not.toContainEqual([50010, 'SIGKILL']);
    expect(signals).not.toContainEqual([-50010, 'SIGKILL']);
    expect(signals).toContainEqual([-50020, 'SIGKILL']);
    expect(signals).toContainEqual([50020, 'SIGKILL']);
    expect(signals).toContainEqual([50021, 'SIGKILL']);
  });

  it('disables negative pgid kills and unverified pidFile kills when ps fails (e.g. sandbox EPERM)', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nano-process-ps-fail-'));
    tempDirs.push(home);
    const pidsFile = join(home, 'spawned-pids.log');
    writeFileSync(pidsFile, '60010\n', 'utf8');

    const signals: Array<[number, number | NodeJS.Signals | undefined]> = [];
    const psError = Object.assign(new Error('spawn EPERM'), { code: 'EPERM' });

    // With markerPaths present, cannot verify pidFile/pids when ps fails -> zero signals.
    await reapTestProcesses(
      { markerPaths: [home], pidFiles: [pidsFile], pids: [60010] },
      {
        platform: 'darwin',
        selfPid: 1000,
        ppid: 900,
        execFile: async () => { throw psError; },
        kill: (target, sig) => {
          if (sig === 0) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
          signals.push([target, sig]);
          return true;
        },
        waitMs: 50,
      },
    );
    expect(signals).toEqual([]);

    // Without markerPaths, explicit pids may still be directly signalled, but NEVER via negative -pgid.
    await reapTestProcesses(
      { pids: [60020] },
      {
        platform: 'darwin',
        selfPid: 1000,
        ppid: 900,
        execFile: async () => { throw psError; },
        kill: (target, sig) => {
          if (sig === 0) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
          signals.push([target, sig]);
          return true;
        },
        waitMs: 50,
      },
    );
    expect(signals).toEqual([[60020, 'SIGKILL']]);
  });

  it('uses resolved SystemRoot System32 taskkill.exe on win32', async () => {
    const calls: Array<{ file: string; args: readonly string[] }> = [];
    await reapTestProcesses(
      { pids: [70010] },
      {
        platform: 'win32',
        env: { SystemRoot: 'D:\\WinDir' },
        selfPid: 1000,
        ppid: 900,
        kill: () => true,
        execFile: async (file, args) => {
          calls.push({ file, args });
          return { stdout: '', stderr: '' };
        },
      },
    );
    expect(calls).toEqual([
      { file: 'D:\\WinDir\\System32\\taskkill.exe', args: ['/pid', '70010', '/t', '/f'] },
    ]);
  });
});
