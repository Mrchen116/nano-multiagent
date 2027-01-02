import { createInterface } from 'node:readline';

export interface SupervisedChildProcess {
  readonly pid?: number;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  once(event: 'exit', listener: () => void): unknown;
}

export interface NodeShutdownDependencies {
  isStopping(): boolean;
  markStopping(): void;
  cancelStartupAndTimers(): void;
  stopRelay(): unknown;
  shutdownRuntime(): unknown;
  closeLocalBridge(): unknown;
  closeSubsystems: ReadonlyArray<() => unknown>;
  closeHostTools: ReadonlyArray<() => unknown>;
  recordStoppedAgents(): Promise<void>;
  closeStores: ReadonlyArray<() => unknown>;
  activeChildProcesses(): SupervisedChildProcess[];
  closeLifecycle(): unknown;
  reportError(error: unknown): void;
  setExitCode?(code: number): void;
}

/**
 * Create an idempotent graceful-shutdown coordinator for the Node Gateway process.
 *
 * Keeps stores and host tools alive while active runs drain, records stopped agents,
 * waits for remaining child supervisors to exit, and releases the foreground lock last.
 *
 * Args:
 *   deps: Subsystem hooks and lifecycle handles owned by the Node Gateway entrypoint.
 * Returns:
 *   An idempotent `stop()` coroutine safe to invoke from signals or supervised stdin.
 */
export function createNodeShutdown(deps: NodeShutdownDependencies): () => Promise<void> {
  return async function stop(): Promise<void> {
    if (deps.isStopping()) return;
    deps.markStopping();
    deps.cancelStartupAndTimers();
    const finish = async (close: () => unknown) => {
      try {
        await close();
      } catch (error) {
        deps.reportError(error);
        if (deps.setExitCode) deps.setExitCode(1);
        else process.exitCode = 1;
      }
    };
    // Reject new traffic and cancel execution before waiting on maintenance.
    // Keep stores and host tools alive until the runtime finishes flushing.
    const disconnect = finish(() => deps.stopRelay());
    const drain = finish(() => deps.shutdownRuntime());
    await finish(() => deps.closeLocalBridge());
    for (const close of deps.closeSubsystems) await finish(close);
    await drain;
    for (const close of deps.closeHostTools) await finish(close);
    await deps.recordStoppedAgents();
    await disconnect;
    for (const close of deps.closeStores) await finish(close);
    // A failed tree termination can leave an execution owner alive. Releasing the
    // foreground lock before its exit would admit another Gateway for this home.
    await Promise.all(
      deps.activeChildProcesses().map((child) => {
        if (!child.pid || child.exitCode !== null || child.signalCode !== null) return undefined;
        return new Promise<void>((resolve) => {
          child.once('exit', () => resolve());
        });
      }),
    );
    await finish(() => deps.closeLifecycle());
  };
}

/**
 * Bind SIGTERM, SIGINT, and the Windows supervised-host stdin stop command to `stop()`.
 *
 * Args:
 *   stop: Idempotent shutdown handler returned by `createNodeShutdown`.
 */
export function installNodeShutdownHooks(stop: () => Promise<void>): void {
  process.once('SIGTERM', () => {
    void stop();
  });
  process.once('SIGINT', () => {
    void stop();
  });
  // Only the supervising host owns the write end of this inherited anonymous pipe.
  if (process.platform === 'win32' && process.env.CREWDEN_SUPERVISED_GATEWAY === '1') {
    const control = createInterface({ input: process.stdin });
    control.on('line', (line) => {
      if (line === 'stop') {
        control.close();
        process.stdin.pause();
        void stop();
      }
    });
  }
}
