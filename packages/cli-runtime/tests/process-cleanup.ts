import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { isProcessExited, terminateRuntimeTree } from '../src/drivers/process-tree.js';

const execFileAsync = promisify(execFile);

export interface ReapCliTestProcessesOptions {
  /** Unique temp-directory paths whose matching POSIX command lines should be reaped. */
  markerPaths?: readonly string[];
  /** Optional files containing newline-separated PIDs or JSON `{ pid, parent }` records. */
  pidFiles?: readonly string[];
  /** Explicit PIDs known to have been spawned by the test. */
  pids?: readonly number[];
}

function parsePidsFromFile(filePath: string): number[] {
  if (!existsSync(filePath)) return [];
  try {
    const raw = readFileSync(filePath, 'utf8').trim();
    if (!raw) return [];
    const found: number[] = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith('{')) {
        try {
          const obj = JSON.parse(trimmed) as { pid?: unknown; parent?: unknown };
          if (typeof obj.pid === 'number' && Number.isInteger(obj.pid) && obj.pid > 0) found.push(obj.pid);
          if (typeof obj.parent === 'number' && Number.isInteger(obj.parent) && obj.parent > 0) found.push(obj.parent);
          continue;
        } catch {
          // Fall through to numeric parse.
        }
      }
      const parsed = Number(trimmed);
      if (Number.isInteger(parsed) && parsed > 0) found.push(parsed);
    }
    return found;
  } catch {
    return [];
  }
}

/**
 * Deterministically reap any surviving CLI fixture subprocesses and their detached process groups
 * after a test finishes, fails, or times out.
 *
 * Args:
 *   options: Unique temp-directory markers, PID files, and explicit PIDs scoped to the test.
 */
export async function reapCliTestProcesses(options: ReapCliTestProcessesOptions): Promise<void> {
  const selfPid = process.pid;
  const seedPids = new Set<number>();
  for (const pid of options.pids ?? []) {
    if (Number.isInteger(pid) && pid > 0 && pid !== selfPid) seedPids.add(pid);
  }
  for (const filePath of options.pidFiles ?? []) {
    for (const pid of parsePidsFromFile(filePath)) {
      if (pid !== selfPid) seedPids.add(pid);
    }
  }

  if (process.platform === 'win32') {
    for (const pid of seedPids) {
      if (isProcessExited(pid)) continue;
      await terminateRuntimeTree(pid).catch(() => {});
    }
    return;
  }

  const markers = (options.markerPaths ?? []).filter(p => typeof p === 'string' && p.length > 0);
  type PsRow = { pid: number; ppid: number; pgid: number; command: string };
  let rows: PsRow[] = [];
  let selfPgid: number | undefined;
  try {
    const { stdout } = await execFileAsync('ps', ['-axo', 'pid=,ppid=,pgid=,command='], { timeout: 3_000 });
    for (const line of stdout.split('\n')) {
      const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
      if (!match) continue;
      const pid = Number(match[1]);
      const ppid = Number(match[2]);
      const pgid = Number(match[3]);
      const command = match[4] ?? '';
      if (pid === selfPid) selfPgid = pgid;
      rows.push({ pid, ppid, pgid, command });
    }
  } catch {
    rows = [];
  }

  const owned = new Set<number>(seedPids);
  if (markers.length > 0) {
    for (const row of rows) {
      if (row.pid === selfPid) continue;
      if (markers.some(marker => row.command.includes(marker))) {
        owned.add(row.pid);
      }
    }
  }

  for (let prevSize = -1; prevSize !== owned.size; ) {
    prevSize = owned.size;
    for (const row of rows) {
      if (row.pid !== selfPid && owned.has(row.ppid)) {
        owned.add(row.pid);
      }
    }
  }
  owned.delete(selfPid);
  if (owned.size === 0) return;

  for (const pid of owned) {
    if (!isProcessExited(pid)) {
      await terminateRuntimeTree(pid).catch(() => {});
    }
  }

  const groups = new Set<number>();
  for (const row of rows) {
    if (owned.has(row.pid) && row.pgid > 0 && row.pgid !== selfPgid) {
      groups.add(row.pgid);
    }
  }
  const safeKill = (target: number, sig: NodeJS.Signals) => {
    try {
      process.kill(target, sig);
    } catch {
      // Already exited.
    }
  };
  for (const pgid of groups) safeKill(-pgid, 'SIGKILL');
  for (const pid of owned) safeKill(pid, 'SIGKILL');

  const deadline = Date.now() + 1_000;
  while (Date.now() < deadline) {
    let anyAlive = false;
    for (const pid of owned) {
      if (!isProcessExited(pid)) {
        anyAlive = true;
        break;
      }
    }
    if (!anyAlive) break;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}
