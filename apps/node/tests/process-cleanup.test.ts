import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reapTestProcesses } from './process-cleanup.js';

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

describe('OPT-16: apps/node test process-group cleanup', () => {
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
    writeFileSync(pidsFile, `${pid}\n`, 'utf8');
    process.kill(pid, 'SIGSTOP');
    expect(() => process.kill(pid, 0)).not.toThrow();

    await reapTestProcesses({ markerPaths: [home], pidFiles: [pidsFile] });
    expect(() => process.kill(pid, 0)).toThrow();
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
});
