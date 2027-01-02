import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface ReapTestProcessesOptions {
  /** Unique temp-directory paths whose matching POSIX command lines should be reaped. */
  markerPaths?: readonly string[];
  /** Optional files containing newline-separated or JSON `{ pid, parent }` PIDs. */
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

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/**
 * Deterministically terminate any surviving child processes and detached process groups
 * spawned by a test (by explicit PID, PID file, or unique temp-dir command line).
 *
 * Args:
 *   options: Marker paths, PID files, and explicit PIDs scoped to the finished test.
 */
export async function reapTestProcesses(options: ReapTestProcessesOptions): Promise<void> {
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
      if (!isAlive(pid)) continue;
      await execFileAsync('taskkill.exe', ['/pid', String(pid), '/t', '/f'], {
        timeout: 5_000,
        windowsHide: true,
      }).catch(() => {});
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

  // Expand to all descendant processes so detached subshells/helpers are also reaped.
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

  const groups = new Set<number>();
  for (const row of rows) {
    if (owned.has(row.pid) && row.pgid > 0 && row.pgid !== selfPgid) {
      groups.add(row.pgid);
    }
  }
  for (const pid of seedPids) {
    if (pid !== selfPgid) groups.add(pid);
  }

  const safeKill = (target: number, sig: NodeJS.Signals) => {
    try {
      process.kill(target, sig);
    } catch {
      // Ignore ESRCH/EPERM when process or group already exited.
    }
  };

  for (const pgid of groups) safeKill(-pgid, 'SIGKILL');
  for (const pid of owned) safeKill(pid, 'SIGKILL');

  const deadline = Date.now() + 1_000;
  while (Date.now() < deadline) {
    let anyAlive = false;
    for (const pid of owned) {
      if (isAlive(pid)) {
        anyAlive = true;
        break;
      }
    }
    if (!anyAlive) break;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}
