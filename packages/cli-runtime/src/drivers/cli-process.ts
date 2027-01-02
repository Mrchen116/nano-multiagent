/// <reference lib="es2024.promise" />
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mergeCliEnvironment, nativeCliEnvironment } from './cli-environment.js';
import { buildSafeWindowsBatchSpawn } from './worker-executable.js';
import { resolveWindowsCmdShim } from './windows-cmd-shim.js';
import { wrapWithWindowsJobRunner } from './windows-job-runner.js';
import { isProcessExited, resolveWindowsSystemRoot, terminateRuntimeTree } from './process-tree.js';

export interface WindowsSafeSpawnSpec {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  windowsVerbatimArguments: boolean;
}

/**
 * Build a spawn specification that executes Windows `.cmd`/`.bat` shims via
 * cmd.exe without a persistent command variable or shell: true.
 *
 * Args:
 *   executable: Executable path or binary name.
 *   args: Literal argv array (must not contain `"` or CR/LF on Windows batch paths).
 *   baseEnv: Environment dictionary to copy and augment.
 *   platform: Platform override for cross-platform testing.
 * Returns:
 *   Safe `{ command, args, env, windowsVerbatimArguments }` tuple.
 */
export function buildWindowsSafeSpawnSpec(
  executable: string,
  args: readonly string[],
  baseEnv: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): WindowsSafeSpawnSpec {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  const batch = platform === 'win32' && /\.(cmd|bat)$/i.test(executable);
  if (!batch) {
    return { command: executable, args: [...args], env, windowsVerbatimArguments: false };
  }
  // Unwrap verified standard npm/pnpm `.cmd` shims directly to node.exe / native .exe so
  // JSON, quoted, and multiline arguments bypass cmd.exe completely; unknown batch files keep
  // the strict cmd.exe quote guard.
  const unwrapped = resolveWindowsCmdShim(executable, env);
  if (unwrapped) {
    for (const value of args) {
      if (value.includes('\0')) {
        throw new Error('Invalid Windows worker argument');
      }
    }
    return {
      command: unwrapped.program,
      args: [...unwrapped.prefixArgs, ...args],
      env: unwrapped.env ?? env,
      windowsVerbatimArguments: false,
    };
  }
  return buildSafeWindowsBatchSpawn(executable, args, env, resolveWindowsSystemRoot(env));
}

/**
 * Spawn a local CLI process safely across POSIX and Windows without `shell: true`.
 *
 * Args:
 *   executable: Executable path or binary name.
 *   args: Literal argv array.
 *   options: Standard `child_process.spawn` options (`shell` is always forced false).
 * Returns:
 *   Spawned `ChildProcess`.
 */
export function spawnWindowsSafe(
  executable: string,
  args: readonly string[],
  options: Omit<SpawnOptions, 'shell' | 'windowsVerbatimArguments'> = {},
): ChildProcess {
  const spec = buildWindowsSafeSpawnSpec(executable, args, options.env ?? process.env);
  return spawn(spec.command, spec.args, {
    windowsHide: true,
    ...options,
    env: spec.env,
    shell: false,
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
  });
}

/** Typed error raised when a CLI protocol request exceeds its acknowledgment deadline. */
export class CliAckTimeoutError extends Error {
  constructor(readonly action: string, message = `Timed out waiting for ${action}`) {
    super(message);
    this.name = 'CliAckTimeoutError';
  }
}

/** A request deadline bounds protocol acknowledgments, never the worker's model turn. */
export async function acknowledged<T>(promise: Promise<T>, action: string, timeout = 60_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CliAckTimeoutError(action)), timeout);
    timer.unref();
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export interface CliProcessOptions {
  signal?: AbortSignal;
  onActivity?: () => void;
  onSpawn?: (process: CliProcess) => void;
  env?: Record<string, string | undefined>;
  onStdoutLine?: (line: string) => Error | undefined;
  onCleanup?: () => Promise<void>;
  /** Ignore non-JSON stdout lines (e.g. startup banners) instead of terminating the worker. */
  ignoreNonJsonStdout?: boolean;
  /** Redact diagnostic stderr/non-JSON output before surfacing errors. */
  redact?: (text: string) => string;
  /** Optional timeout override in milliseconds for `close()` teardown (defaults to 5_500ms). */
  closeTimeoutMs?: number;
  /** Optional process-tree terminator override for deterministic teardown tests. */
  terminateTree?: (pid: number) => Promise<void>;
}

/** Local CLIs use independent protocols over newline-delimited JSON. */
export class CliProcess {
  private readonly child;
  private readonly pending = new Map<string | number, PromiseWithResolvers<unknown>>();
  private readonly closed = Promise.withResolvers<void>();
  private cleanupPromise?: Promise<void>;
  private stderr = '';
  private nonJsonStdout = '';
  private failure?: Error;
  private closeRequested = false;
  private closing?: Promise<void>;
  onMessage: (value: any) => void = () => {};
  onExit: (error: Error) => void = () => {};

  constructor(runtime: string, args: string[], cwd: string, private readonly options?: CliProcessOptions) {
    options?.signal?.throwIfAborted();
    const env = mergeCliEnvironment(nativeCliEnvironment(), options?.env);
    const spec = wrapWithWindowsJobRunner(buildWindowsSafeSpawnSpec(runtime, args, env), {
      platform: process.platform,
      parentPid: process.pid,
    });
    this.child = spawn(spec.command, spec.args, {
      cwd,
      env: spec.env,
      stdio: 'pipe',
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
      detached: process.platform !== 'win32',
    });
    const redact = (text: string) => (options?.redact ? options.redact(text) : text);
    this.child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-4096);
    });
    const lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    lines.on('line', (line) => {
      if (this.ended) return;
      const lineError = options?.onStdoutLine?.(line);
      if (lineError) {
        this.fail(new Error(redact(lineError.message)));
        void this.close().catch(console.error);
        return;
      }
      if (!line.trim()) return;
      try {
        const message = JSON.parse(line);
        options?.onActivity?.();
        this.onMessage(message);
      } catch (error) {
        if (options?.ignoreNonJsonStdout) {
          this.nonJsonStdout = `${this.nonJsonStdout}${this.nonJsonStdout ? '\n' : ''}${line}`.slice(-1024);
          return;
        }
        this.fail(new Error(redact(`${runtime} protocol error: ${String(error)}`)));
        void this.close().catch(console.error);
      }
    });
    this.child.once('error', (error) => {
      this.fail(new Error(redact(error.message)));
      this.closed.resolve();
      void this.runCleanup();
    });
    // A transport can disappear while its process (or a descendant holding the pipe) stays alive.
    const disconnect = (error?: Error) => {
      if (this.ended) return;
      const detail = error?.message || this.stderr.trim() || this.nonJsonStdout.trim();
      this.fail(new Error(redact(`${runtime} disconnected${detail ? `: ${detail}` : ''}`)));
      void this.close().catch(() => {});
    };
    this.child.stdin.on('error', disconnect);
    this.child.stdout.on('error', disconnect);
    // Preserve the normal exit code when stdout ends just before the OS exit event.
    this.child.stdout.once('end', () => setTimeout(disconnect, 100).unref());
    this.child.once('exit', (code, signal) => {
      setImmediate(() => {
        if (this.ended) return;
        const detail = this.stderr.trim() || this.nonJsonStdout.trim();
        this.fail(new Error(redact(`${runtime} exited (${signal ?? code})${detail ? `: ${detail}` : ''}`)));
      });
    });
    const abort = () => {
      this.fail(new Error('CLI operation aborted'));
      void this.close().catch(() => {});
    };
    options?.signal?.addEventListener('abort', abort, { once: true });
    options?.onSpawn?.(this);
    this.child.once('close', (code, signal) => {
      options?.signal?.removeEventListener('abort', abort);
      const diag = this.stderr.trim() || this.nonJsonStdout.trim();
      const message = `${runtime} exited (${signal ?? code})${diag ? `: ${diag}` : ''}`;
      this.fail(new Error(redact(message)));
      this.closed.resolve();
      void this.runCleanup();
    });
  }

  get ended() {
    return this.closeRequested || !!this.closing || !!this.failure;
  }

  /** Check OS exit before reuse without suppressing buffered final protocol frames. */
  get exited(): boolean {
    const { pid, exitCode, signalCode } = this.child;
    return exitCode !== null || signalCode !== null ||
      (process.platform === 'win32' && pid !== undefined && isProcessExited(pid));
  }

  get recentStderr(): string {
    return this.stderr;
  }

  private runCleanup() {
    this.cleanupPromise ??= Promise.resolve()
      .then(() => this.options?.onCleanup?.())
      .catch(() => {});
    return this.cleanupPromise;
  }

  private fail(error: Error) {
    if (this.failure) return;
    this.failure = error;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    if (!this.closeRequested && !this.closing) {
      this.options?.onActivity?.();
      this.onExit(error);
    }
  }

  /** Send one plain-text prompt to a print-mode CLI and signal EOF. */
  endInput(text: string) {
    this.child.stdin.end(text);
  }

  async write(value: unknown) {
    if (this.ended) throw this.failure ?? new Error('Worker process is closing');
    await new Promise<void>((resolve, reject) =>
      this.child.stdin.write(JSON.stringify(value) + '\n', (error) => (error ? reject(error) : resolve())),
    );
  }

  async request<T>(id: string | number, frame: unknown, action: string, timeout?: number) {
    const response = Promise.withResolvers<unknown>();
    this.pending.set(id, response);
    try {
      const [, result] = await acknowledged(Promise.all([this.write(frame), response.promise]), action, timeout);
      return result as T;
    } finally {
      this.pending.delete(id);
    }
  }

  /** Send a JSON-RPC request whose completion is bounded by the turn lifecycle rather than handshake ack. */
  async sendRequest<T>(id: string | number, frame: unknown): Promise<{ sent: void; response: Promise<T> }> {
    const response = Promise.withResolvers<unknown>();
    this.pending.set(id, response);
    const cleaned = response.promise.finally(() => {
      this.pending.delete(id);
    }) as Promise<T>;
    // Prevent unhandled rejection if the caller attaches its handler after write settles.
    void cleaned.catch(() => {});
    try {
      const sent = await this.write(frame);
      return { sent, response: cleaned };
    } catch (error) {
      this.pending.delete(id);
      throw error;
    }
  }

  resolve(id: string | number, result: unknown, error?: string | { code?: number; message?: string }) {
    const pending = this.pending.get(id);
    if (error != null) {
      const redact = (text: string) => (this.options?.redact ? this.options.redact(text) : text);
      const err =
        typeof error === 'string'
          ? new Error(redact(error))
          : Object.assign(
              new Error(redact(error.message ?? 'RPC error')),
              error.code !== undefined ? { code: error.code } : {},
            );
      pending?.reject(err);
    } else pending?.resolve(result);
  }

  /** Share in-flight teardown between callers while allowing safe retries if a close attempt fails or times out. */
  close(): Promise<void> {
    this.closeRequested = true;
    if (this.closing) return this.closing;
    const termination = this.terminate();
    // Avoid unhandled rejection if the deadline fires before the underlying termination settles.
    void termination.catch(() => {});
    const tracked = acknowledged(
      termination,
      'CLI process to close',
      this.options?.closeTimeoutMs ?? 5_500,
    ).catch(error => {
      if (this.closing === tracked) {
        this.closing = undefined;
      }
      throw error;
    });
    this.closing = tracked;
    return tracked;
  }

  private async terminate() {
    const pid = this.child.pid;
    if (pid && !this.exited) {
      try {
        await (this.options?.terminateTree ?? terminateRuntimeTree)(pid);
      } catch (error) {
        if (process.platform === 'win32' && this.exited) {
          // Concurrent process exit on Windows causes taskkill.exe to return non-zero (128).
        } else if (process.platform === 'darwin' && (error as NodeJS.ErrnoException).code === 'EPERM') {
          // Darwin can return EPERM when a group includes an already exited helper.
          // Require both the child's close event and confirmation that the group is gone.
          await this.closed.promise;
          try {
            process.kill(-pid, 0);
            throw error;
          } catch (check) {
            if ((check as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
          }
        } else {
          throw error;
        }
      }
    }
    await this.closed.promise;
    await this.runCleanup();
  }
}
