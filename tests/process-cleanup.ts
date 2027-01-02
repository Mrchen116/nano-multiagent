import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { win32 } from 'node:path';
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

export interface ReapTestProcessesDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  selfPid?: number;
  ppid?: number;
  execFile?: (
    file: string,
    args: readonly string[],
    options: { timeout: number; windowsHide?: boolean },
  ) => Promise<{ stdout: string; stderr: string }>;
  kill?: (target: number, signal?: number | NodeJS.Signals) => boolean;
  waitMs?: number;
}

function isValidTargetPid(pid: unknown): pid is number {
  return typeof pid === 'number' && Number.isInteger(pid) && pid > 1;
}

function resolveWindowsSystemRoot(env: NodeJS.ProcessEnv = process.env): string {
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === 'SYSTEMROOT' && typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return 'C:\\Windows';
}

function parsePidsFromFile(filePath: string, platform: NodeJS.Platform): number[] {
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
          if (isValidTargetPid(obj.pid)) found.push(obj.pid);
          // Only Windows wraps fixtures under a job-runner parent PID; on POSIX `parent` can be
          // the test runner or PID 1 (init/launchd) after reparenting.
          if (platform === 'win32' && isValidTargetPid(obj.parent)) found.push(obj.parent);
          continue;
        } catch {
          // Fall through to numeric parse.
        }
      }
      const parsed = Number(trimmed);
      if (isValidTargetPid(parsed)) found.push(parsed);
    }
    return found;
  } catch {
    return [];
  }
}

/**
 * Deterministically terminate surviving child processes and detached process groups
 * spawned by a test (scoped by unique temp-dir markers, PID files, or explicit PIDs).
 *
 * When `markerPaths` are supplied on POSIX, historical PIDs from `pidFiles` and `pids`
 * are verified against `ps` command lines so OS-recycled PIDs are never mis-killed.
 * If `ps` fails (for example under sandbox `EPERM`), negative process-group kills are
 * disabled so the test runner's own process group can never be signalled.
 *
 * Args:
 *   options: Marker paths, PID files, and explicit PIDs scoped to the finished test.
 *   deps: Optional platform/process overrides for deterministic unit testing.
 */
export async function reapTestProcesses(
  options: ReapTestProcessesOptions,
  deps: ReapTestProcessesDeps = {},
): Promise<void> {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const selfPid = deps.selfPid ?? process.pid;
  const ppid = deps.ppid ?? process.ppid;
  const killFn = deps.kill ?? process.kill;
  const runExecFile =
    deps.execFile
    ?? ((file, args, opts) => execFileAsync(file, [...args], opts));

  const isAlive = (pid: number): boolean => {
    if (!isValidTargetPid(pid)) return false;
    try {
      killFn(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== 'ESRCH';
    }
  };

  const explicitPids = new Set<number>();
  for (const pid of options.pids ?? []) {
    if (isValidTargetPid(pid) && pid !== selfPid) explicitPids.add(pid);
  }
  const filePids = new Set<number>();
  for (const filePath of options.pidFiles ?? []) {
    for (const pid of parsePidsFromFile(filePath, platform)) {
      if (pid !== selfPid) filePids.add(pid);
    }
  }

  if (platform === 'win32') {
    const taskkill = win32.join(resolveWindowsSystemRoot(env), 'System32', 'taskkill.exe');
    const protectedWin = new Set<number>([0, 1, selfPid, ...(isValidTargetPid(ppid) ? [ppid] : [])]);
    for (const pid of new Set([...explicitPids, ...filePids])) {
      if (protectedWin.has(pid) || !isAlive(pid)) continue;
      await runExecFile(taskkill, ['/pid', String(pid), '/t', '/f'], {
        timeout: 5_000,
        windowsHide: true,
      }).catch(() => {});
    }
    return;
  }

  const markers = (options.markerPaths ?? []).filter(p => typeof p === 'string' && p.length > 0);
  const matchesMarker = (command: string) => markers.some(marker => command.includes(marker));

  type PsRow = { pid: number; ppid: number; pgid: number; command: string };
  let rows: PsRow[] = [];
  const rowByPid = new Map<number, PsRow>();
  let psOk = false;
  try {
    const { stdout } = await runExecFile('ps', ['-axo', 'pid=,ppid=,pgid=,command='], { timeout: 3_000 });
    psOk = true;
    for (const line of stdout.split('\n')) {
      const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
      if (!match) continue;
      const pid = Number(match[1]);
      const parentPid = Number(match[2]);
      const pgid = Number(match[3]);
      const command = match[4] ?? '';
      const row = { pid, ppid: parentPid, pgid, command };
      rows.push(row);
      rowByPid.set(pid, row);
    }
  } catch {
    rows = [];
    rowByPid.clear();
    psOk = false;
  }

  // Protect the test runner itself, its full ancestor chain, PID 1, and all of their process groups.
  const protectedPids = new Set<number>([0, 1, selfPid]);
  const protectedPgids = new Set<number>([0, 1]);
  if (psOk) {
    let cursor: number | undefined = selfPid;
    for (let depth = 0; cursor !== undefined && depth < 64; depth += 1) {
      protectedPids.add(cursor);
      const row = rowByPid.get(cursor);
      if (!row) break;
      if (row.pgid > 0) protectedPgids.add(row.pgid);
      if (row.ppid <= 1 || protectedPids.has(row.ppid)) {
        if (row.ppid > 0) protectedPids.add(row.ppid);
        break;
      }
      cursor = row.ppid;
    }
  }
  if (isValidTargetPid(ppid)) {
    protectedPids.add(ppid);
    const parentRow = rowByPid.get(ppid);
    if (parentRow && parentRow.pgid > 0) protectedPgids.add(parentRow.pgid);
  }

  const owned = new Set<number>();
  if (psOk) {
    if (markers.length > 0) {
      for (const row of rows) {
        if (!isValidTargetPid(row.pid) || protectedPids.has(row.pid)) continue;
        if (matchesMarker(row.command)) owned.add(row.pid);
      }
    }
    for (const pid of new Set([...explicitPids, ...filePids])) {
      if (!isValidTargetPid(pid) || protectedPids.has(pid)) continue;
      const row = rowByPid.get(pid);
      if (!row) continue;
      // Verify historical/recorded PIDs against markerPaths when present to avoid killing OS-recycled PIDs.
      if (markers.length > 0 && !matchesMarker(row.command)) continue;
      owned.add(pid);
    }
    // Expand to all descendant processes so detached subshells/helpers are also reaped.
    for (let prevSize = -1; prevSize !== owned.size; ) {
      prevSize = owned.size;
      for (const row of rows) {
        if (isValidTargetPid(row.pid) && !protectedPids.has(row.pid) && owned.has(row.ppid)) {
          owned.add(row.pid);
        }
      }
    }
  } else if (markers.length === 0) {
    // Without `ps`, protectedPgids and command lines are unavailable; only kill direct explicit PIDs.
    for (const pid of explicitPids) {
      if (isValidTargetPid(pid) && !protectedPids.has(pid)) owned.add(pid);
    }
  }

  for (const protectedPid of protectedPids) owned.delete(protectedPid);
  if (owned.size === 0) return;

  const groups = new Set<number>();
  if (psOk) {
    for (const row of rows) {
      if (owned.has(row.pid) && row.pgid > 1 && !protectedPgids.has(row.pgid)) {
        groups.add(row.pgid);
      }
    }
  }

  const safeKill = (target: number, sig: NodeJS.Signals) => {
    if (!Number.isInteger(target) || target === 0 || target === 1 || target === -1) return;
    if (target < 0 && (!psOk || protectedPgids.has(-target))) return;
    if (target > 0 && protectedPids.has(target)) return;
    try {
      killFn(target, sig);
    } catch {
      // Ignore ESRCH/EPERM when process or group already exited.
    }
  };

  for (const pgid of groups) safeKill(-pgid, 'SIGKILL');
  for (const pid of owned) safeKill(pid, 'SIGKILL');

  const deadline = Date.now() + (deps.waitMs ?? 1_000);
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
