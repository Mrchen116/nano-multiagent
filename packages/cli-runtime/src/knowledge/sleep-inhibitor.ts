import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { existsSync } from 'node:fs';

/** Default wall-clock gap between periodic scheduler ticks treated as a host sleep jump. */
export const DEFAULT_SLEEP_JUMP_THRESHOLD_MS = 60_000;

/** Reference-counted idle-sleep prevention handle for long-running maintenance work. */
export interface SleepInhibitor {
  /** Acquire an idle-sleep prevention assertion; returns an idempotent release callback. */
  acquire(): () => void;
  /** Force-release any held assertion immediately (for example on service shutdown). */
  dispose(): void;
  /** Current number of live holders. */
  readonly activeCount: number;
}

/** Injectable dependencies for deterministic cross-platform testing of `createMacOsSleepInhibitor`. */
export interface MacOsSleepInhibitorOptions {
  platform?: NodeJS.Platform;
  pid?: number;
  executable?: string;
  exists?: (path: string) => boolean;
  spawnFn?: (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
}

/**
 * Detect a gross wall-clock jump between consecutive periodic ticks, typically caused by host sleep/wake.
 *
 * Args:
 *   prevWallMs: Wall-clock timestamp (`Date.now()`) recorded on the previous tick.
 *   nowWallMs: Current wall-clock timestamp (`Date.now()`).
 *   thresholdMs: Minimum forward delta in milliseconds considered a sleep jump.
 * Returns:
 *   The elapsed jump duration in milliseconds when it exceeds `thresholdMs`, or `undefined`.
 */
export function detectSleepJump(
  prevWallMs: number,
  nowWallMs: number,
  thresholdMs = DEFAULT_SLEEP_JUMP_THRESHOLD_MS,
): number | undefined {
  const delta = nowWallMs - prevWallMs;
  return delta > thresholdMs ? delta : undefined;
}

/**
 * Create a ref-counted macOS idle-sleep inhibitor backed by `/usr/bin/caffeinate -i -w <pid>`.
 *
 * On non-macOS platforms or when `caffeinate` is absent, returns a safe ref-counted no-op.
 * The child process is unref'd, bound to `pid` via `-w` so macOS automatically reaps it on
 * abrupt exit, and explicitly terminated with `SIGTERM` when the last holder releases or on `dispose()`.
 *
 * Args:
 *   options: Optional platform, pid, binary path, and spawn overrides for unit tests.
 * Returns:
 *   A `SleepInhibitor` instance.
 */
export function createMacOsSleepInhibitor(options: MacOsSleepInhibitorOptions = {}): SleepInhibitor {
  const platform = options.platform ?? process.platform;
  const pid = options.pid ?? process.pid;
  const executable = options.executable ?? '/usr/bin/caffeinate';
  const exists = options.exists ?? existsSync;
  const spawnFn = options.spawnFn ?? spawn;

  let refCount = 0;
  let generation = 0;
  let activeChild: ChildProcess | undefined;

  const onProcessExit = () => {
    stopChild();
  };

  function stopChild(): void {
    const child = activeChild;
    activeChild = undefined;
    process.off('exit', onProcessExit);
    if (!child) return;
    try {
      if (!child.killed && child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
      }
    } catch {
      // Child already exited or cannot be signalled; ignore during cleanup.
    }
  }

  function startChild(): void {
    if (activeChild || platform !== 'darwin') return;
    try {
      if (!exists(executable)) return;
      const child = spawnFn(executable, ['-i', '-w', String(pid)], {
        stdio: 'ignore',
        detached: false,
      });
      activeChild = child;
      child.unref?.();
      process.once('exit', onProcessExit);
      const clearIfCurrent = () => {
        if (activeChild === child) {
          activeChild = undefined;
          process.off('exit', onProcessExit);
        }
      };
      child.once('error', clearIfCurrent);
      child.once('exit', clearIfCurrent);
    } catch {
      activeChild = undefined;
      process.off('exit', onProcessExit);
    }
  }

  return {
    get activeCount(): number {
      return refCount;
    },
    acquire(): () => void {
      let released = false;
      const tokenGeneration = generation;
      refCount++;
      if (refCount === 1) {
        startChild();
      }
      return () => {
        if (released || tokenGeneration !== generation) return;
        released = true;
        refCount = Math.max(0, refCount - 1);
        if (refCount === 0) {
          stopChild();
        }
      };
    },
    dispose(): void {
      generation++;
      refCount = 0;
      stopChild();
    },
  };
}
