import { win32 } from 'node:path';

/**
 * Resolve Windows `SystemRoot` case-insensitively with a `'C:\\Windows'` fallback.
 *
 * Args:
 *   env: Primary environment dictionary to inspect.
 *   fallbackEnv: Secondary environment dictionary when `env` omits `SystemRoot`.
 * Returns:
 *   Trimmed Windows system root path.
 */
export function resolveWindowsSystemRoot(
  env: NodeJS.ProcessEnv = process.env,
  fallbackEnv: NodeJS.ProcessEnv = process.env,
): string {
  for (const source of [env, fallbackEnv]) {
    for (const [key, value] of Object.entries(source)) {
      if (key.toUpperCase() === 'SYSTEMROOT' && typeof value === 'string' && value.trim()) {
        return value.trim();
      }
    }
  }
  return 'C:\\Windows';
}

/**
 * Check whether an OS process has already exited (`ESRCH`).
 *
 * Args:
 *   pid: Process identifier to probe with signal `0`.
 *   killFn: Optional `process.kill` override for deterministic tests.
 * Returns:
 *   `true` when `kill(pid, 0)` reports `ESRCH`; `false` otherwise.
 */
export function isProcessExited(
  pid: number,
  killFn: (targetPid: number, signal?: number | NodeJS.Signals) => boolean = process.kill,
): boolean {
  try {
    killFn(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

export interface TerminateRuntimeTreeDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  execute?: (
    file: string,
    args: readonly string[],
    options: { timeout: number; windowsHide?: boolean },
  ) => Promise<{ stdout: string; stderr: string }>;
  kill?: (targetPid: number, signal?: number | NodeJS.Signals) => boolean;
}

/** Reap the isolated runtime and its independently grouped tool descendants. */
export async function terminateRuntimeTree(
  pid: number,
  windowsTimeoutMs = 5000,
  deps?: TerminateRuntimeTreeDeps,
): Promise<void> {
  const platform = deps?.platform ?? process.platform;
  const killFn = deps?.kill ?? process.kill;
  const execute =
    deps?.execute ??
    (await (async () => {
      const { execFile } = await import('node:child_process');
      const { promisify } = await import('node:util');
      return promisify(execFile);
    })());
  if (platform === 'win32') {
    const taskkill = win32.join(resolveWindowsSystemRoot(deps?.env ?? process.env), 'System32', 'taskkill.exe');
    try {
      await execute(taskkill, ['/pid', String(pid), '/t', '/f'], { timeout: windowsTimeoutMs, windowsHide: true });
    } catch (error) {
      if (isProcessExited(pid, killFn)) return;
      throw error;
    }
    return;
  }
  const signal=(target:number,kind:NodeJS.Signals)=>{
    try {killFn(target,kind);}catch(error){if((error as NodeJS.ErrnoException).code!=='ESRCH')throw error;}
  };
  // Freeze the failed owner before collecting tools, so it cannot start more.
  signal(pid,'SIGSTOP');
  try {
    const {stdout}=await execute('ps',['-axo','pid=,ppid=,pgid=,stat='],{timeout:2000});
    const rows = stdout.trim().split('\n').map(line => {
      const [child, parent, group, status] = line.trim().split(/\s+/);
      return { child: Number(child), parent: Number(parent), group: Number(group), zombie: status?.startsWith('Z') };
    });
    // Keep exited leaders for ownership: a reparented tool can still be in
    // their group. macOS rejects signals to all-zombie groups with EPERM.
    const owned = new Set([pid]);
    for (let size = -1; size !== owned.size;) {
      size = owned.size;
      for (const { child, parent } of rows) if (owned.has(parent)) owned.add(child);
    }
    const live = rows.filter(row => !row.zombie);
    const groups = new Set(live.map(row => row.group).filter(group => owned.has(group)));
    for (const group of groups) if (group !== pid) signal(-group, 'SIGKILL');
    for (const { child } of live) if (child !== pid && owned.has(child)) signal(child, 'SIGKILL');
  } finally {signal(-pid,'SIGKILL');}
}
