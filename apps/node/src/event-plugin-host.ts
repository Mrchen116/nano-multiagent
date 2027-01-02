import {
  cliEnvironmentKey,
  mergeCliEnvironment,
  resolveWorkerExecutable,
  spawnWindowsSafe,
  terminateRuntimeTree,
} from '@nano/cli-runtime';
import type { ChildProcess } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { ManagedEventSourceItem } from '@nano/product-contracts';
import { localPluginLineSchema } from '@nano/product-contracts';
import type { EmittedSourceEvent, EventSourceCallbacks, EventSourceRuntime, EventSourceStatusUpdate } from '@nano/personal-assistant';
import { LocalEventPollRuntime } from './event-plugin-poll.js';

const MAX_LINE_BYTES = 64 * 1024;
const BACKOFF_MS = [15_000, 30_000, 60_000, 300_000, 900_000];
const STABLE_UPTIME_MS = 30_000;
const STOP_TIMEOUT_MS = 5_000;
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT_PER_WINDOW = 60;
const RAPID_CRASH_WINDOW_MS = 10 * 60_000;
const RAPID_CRASH_THRESHOLD = 3;

export interface LocalEventPluginRuntimeOptions {
  source: ManagedEventSourceItem;
  secret?: Record<string, string>;
  stateDir: string;
  agentHome?: string;
  baseEnv?: NodeJS.ProcessEnv;
  onEmit: (event: EmittedSourceEvent) => Promise<'inbox' | 'woken' | 'deduped' | 'dropped_disabled' | void>;
  onStatus: (report: EventSourceStatusUpdate) => void;
  onError?: (error: unknown) => void;
  backoffMs?: number[];
  stopTimeoutMs?: number;
  stabilityPromoteMs?: number;
  /** Optional platform override for deterministic unit testing. */
  platform?: NodeJS.Platform;
  /** Optional process-tree terminator override for deterministic unit testing. */
  terminateTree?: (pid: number, timeoutMs?: number) => Promise<void>;
  clockNow?: () => number;
}

/** Factory selecting managed one-shot `poll` runtime when `poll_interval_seconds` or `artifact_digest` is configured, else legacy stream runtime. */
export function createLocalPluginRuntime(options: {
  source: ManagedEventSourceItem;
  secret?: Record<string, string>;
  stateDir: string;
  agentHome?: string;
  baseEnv?: NodeJS.ProcessEnv;
  callbacks: EventSourceCallbacks;
  onError?: (error: unknown) => void;
  platform?: NodeJS.Platform;
  terminateTree?: (pid: number, timeoutMs?: number) => Promise<void>;
  clockNow?: () => number;
}): EventSourceRuntime {
  const cfg = options.source.config ?? {};
  const isPoll = (typeof cfg.poll_interval_seconds === 'number' && cfg.poll_interval_seconds >= 15)
    || (typeof cfg.artifact_digest === 'string' && cfg.artifact_digest.trim().length > 0);
  if (isPoll) {
    return new LocalEventPollRuntime({
      source: options.source,
      secret: options.secret,
      stateDir: options.stateDir,
      agentHome: options.agentHome,
      baseEnv: options.baseEnv,
      callbacks: options.callbacks,
      onError: options.onError,
      platform: options.platform,
      terminateTree: options.terminateTree,
      clockNow: options.clockNow,
    });
  }
  return new LocalEventPluginRuntime({
    source: options.source,
    secret: options.secret,
    stateDir: options.stateDir,
    agentHome: options.agentHome,
    baseEnv: options.baseEnv,
    onEmit: options.callbacks.emit,
    onStatus: options.callbacks.status,
    onError: options.onError,
    platform: options.platform,
    terminateTree: options.terminateTree,
    clockNow: options.clockNow,
  });
}

function expandHome(value: string, platform: NodeJS.Platform = process.platform): string {
  if (value === '~') return homedir();
  if (value.startsWith('~/') || (platform === 'win32' && value.startsWith('~\\'))) return join(homedir(), value.slice(2));
  return value;
}

function signalPosixProcessGroup(child: ChildProcess, force: boolean): void {
  const pid = child.pid;
  if (!pid) return;
  const signal = force ? 'SIGKILL' : 'SIGTERM';
  try {
    process.kill(-pid, signal);
  } catch {
    try { child.kill(signal); } catch { /* ignore */ }
  }
}

/** Resolve the environment and executable path for a local event-source plugin spawn.
 *
 * Args:
 *   input: Raw command, base environment, secrets, and event-source metadata.
 *
 * Returns:
 *   Case-insensitively merged environment and resolved executable path (supporting Windows `.cmd`/`.bat` shims).
 */
export async function prepareEventPluginSpawn(input: {
  rawCommand: string;
  baseEnv?: NodeJS.ProcessEnv;
  secret?: Record<string, string>;
  sourceId: string;
  agentId: string;
  stateDir: string;
  platform?: NodeJS.Platform;
}): Promise<{ command: string; env: NodeJS.ProcessEnv }> {
  const platform = input.platform ?? process.platform;
  const command = expandHome(input.rawCommand, platform);
  const env = mergeCliEnvironment(
    input.baseEnv ?? process.env,
    {
      ...(input.secret ?? {}),
      NANO_EVENT_SOURCE_ID: input.sourceId,
      NANO_AGENT_ID: input.agentId,
      NANO_EVENT_STATE_DIR: input.stateDir,
    },
    platform,
  );
  if (platform === 'win32') {
    const rawSearchPath = env[cliEnvironmentKey(env, 'PATH', 'win32')] ?? '';
    const searchPath = rawSearchPath.split(';').join(delimiter);
    const resolved = await resolveWorkerExecutable(command, searchPath, 'win32');
    return { command: resolved ?? command, env };
  }
  return { command, env };
}

/**
 * Supervises a local external event source plugin subprocess on the Node host.
 *
 * Uses structured command/args/cwd execution with `shell: false` and `windowsHide: true`,
 * resolves Windows `.cmd`/`.bat` shims safely without shell injection, parses bounded
 * NDJSON events from stdout, restarts crashed plugins with exponential backoff, and
 * tears down the full process tree on stop.
 */
export class LocalEventPluginRuntime implements EventSourceRuntime {
  private child: ChildProcess | undefined;
  private restartTimer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private circuitPaused = false;
  private spawnGeneration = 0;
  private attempt = 0;
  private startedAt = 0;
  private stderrTail = '';
  private recentFrameTimestamps: number[] = [];
  private rapidCrashTimestamps: number[] = [];
  private exitPromise: Promise<void> | undefined;
  private queue: Promise<void> = Promise.resolve();
  private readonly backoffMs: number[];
  private readonly stopTimeoutMs: number;
  private readonly platform: NodeJS.Platform;
  private readonly terminateTree: (pid: number, timeoutMs?: number) => Promise<void>;
  private readonly clockNow: () => number;

  constructor(private readonly options: LocalEventPluginRuntimeOptions) {
    this.backoffMs = options.backoffMs ?? BACKOFF_MS;
    this.stopTimeoutMs = options.stopTimeoutMs ?? STOP_TIMEOUT_MS;
    this.platform = options.platform ?? process.platform;
    this.terminateTree = options.terminateTree ?? terminateRuntimeTree;
    this.clockNow = options.clockNow ?? (() => Date.now());
  }

  async start(): Promise<void> {
    this.stopped = false;
    this.circuitPaused = false;
    await mkdir(this.options.stateDir, { recursive: true, mode: 0o700 });
    await this.spawnChild();
  }

  async retry(): Promise<void> {
    await this.stopChildOnly();
    this.stopped = false;
    this.circuitPaused = false;
    this.attempt = 0;
    await mkdir(this.options.stateDir, { recursive: true, mode: 0o700 });
    await this.spawnChild();
  }

  async pauseCircuit(): Promise<void> {
    this.circuitPaused = true;
    clearTimeout(this.restartTimer);
    this.restartTimer = undefined;
    await this.stopChildOnly();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.spawnGeneration++;
    clearTimeout(this.restartTimer);
    this.restartTimer = undefined;
    await this.stopChildOnly();
    await this.queue.catch(() => undefined);
  }

  private async stopChildOnly(): Promise<void> {
    this.spawnGeneration++;
    clearTimeout(this.restartTimer);
    this.restartTimer = undefined;
    const child = this.child;
    const pendingExit = this.exitPromise;
    if (!child || !pendingExit) return;
    if (child.exitCode !== null || child.signalCode !== null) {
      this.child = undefined;
      this.exitPromise = undefined;
      return;
    }

    if (this.platform === 'win32') {
      if (child.pid) {
        await this.terminateTree(child.pid, this.stopTimeoutMs).catch(() => {
          try { child.kill('SIGKILL'); } catch { /* ignore */ }
        });
      }
      if (child.exitCode === null && child.signalCode === null) {
        await Promise.race([
          pendingExit,
          new Promise<void>(resolve => {
            const t = setTimeout(resolve, 1_000);
            t.unref();
          }),
        ]);
      }
      this.child = undefined;
      this.exitPromise = undefined;
      return;
    }

    signalPosixProcessGroup(child, false);
    let escalated: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      pendingExit,
      new Promise<void>(resolve => {
        escalated = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) {
            signalPosixProcessGroup(child, true);
          }
          resolve();
        }, this.stopTimeoutMs);
        escalated.unref();
      }),
    ]);
    clearTimeout(escalated);
    if (child.exitCode === null && child.signalCode === null) {
      await Promise.race([
        pendingExit,
        new Promise<void>(resolve => {
          const t = setTimeout(resolve, 1_000);
          t.unref();
        }),
      ]);
    }
    this.child = undefined;
    this.exitPromise = undefined;
  }

  private async spawnChild(): Promise<void> {
    if (this.stopped) return;
    const generation = ++this.spawnGeneration;
    const { source } = this.options;
    const rawCommand = typeof source.config.command === 'string' ? source.config.command.trim() : '';
    if (!rawCommand) {
      this.options.onStatus({ state: 'error', code: 'invalid_config', message: 'Missing local_plugin command' });
      return;
    }
    const args = Array.isArray(source.config.args) ? source.config.args.map(String) : [];
    const cwd = typeof source.config.cwd === 'string' && source.config.cwd.trim()
      ? expandHome(source.config.cwd.trim(), this.platform)
      : this.options.stateDir;

    this.stderrTail = '';
    this.startedAt = Date.now();
    const prepared = await prepareEventPluginSpawn({
      rawCommand,
      baseEnv: this.options.baseEnv,
      secret: this.options.secret,
      sourceId: source.source_id,
      agentId: source.agent_id,
      stateDir: this.options.stateDir,
      platform: this.platform,
    });
    if (this.stopped || generation !== this.spawnGeneration) return;

    let child: ChildProcess;
    try {
      child = spawnWindowsSafe(prepared.command, args, {
        cwd,
        env: prepared.env,
        detached: this.platform !== 'win32',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      this.handleUnexpectedExit('spawn_failed', `spawn failed: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }

    this.child = child;
    // Never auto-promote 'running' after 3s uptime; only real event emission confirms healthy check.
    this.options.onStatus({ state: 'starting', code: null, message: null });

    let resolveExit!: () => void;
    this.exitPromise = new Promise<void>(resolve => { resolveExit = resolve; });

    let lineBuffer = Buffer.alloc(0);
    let droppingOversized = false;

    child.stdout?.on('data', (chunk: Buffer) => {
      let start = 0;
      for (let i = 0; i < chunk.length; i++) {
        if (chunk[i] === 0x0a) {
          const piece = chunk.subarray(start, i);
          start = i + 1;
          if (droppingOversized) {
            droppingOversized = false;
            lineBuffer = Buffer.alloc(0);
            continue;
          }
          const full = lineBuffer.length ? Buffer.concat([lineBuffer, piece]) : piece;
          lineBuffer = Buffer.alloc(0);
          if (full.length > MAX_LINE_BYTES) {
            this.options.onError?.(new Error(`local_plugin ${source.source_id}: dropped stdout line > 64 KiB`));
            continue;
          }
          const text = full.toString('utf8').trim();
          if (text) this.handleLine(text);
        }
      }
      if (start < chunk.length) {
        const rest = chunk.subarray(start);
        if (droppingOversized) return;
        if (lineBuffer.length + rest.length > MAX_LINE_BYTES) {
          droppingOversized = true;
          lineBuffer = Buffer.alloc(0);
          this.options.onError?.(new Error(`local_plugin ${source.source_id}: dropped stdout line > 64 KiB`));
        } else {
          lineBuffer = lineBuffer.length ? Buffer.concat([lineBuffer, rest]) : Buffer.from(rest);
        }
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      this.stderrTail = (this.stderrTail + text).slice(-512);
    });

    let settled = false;
    const finish = (code: string, detail: string) => {
      if (settled) return;
      settled = true;
      if (this.child === child) {
        this.child = undefined;
        this.exitPromise = undefined;
      }
      resolveExit();
      if (!this.stopped && !this.circuitPaused) {
        this.handleUnexpectedExit(code, detail);
      }
    };

    child.once('error', error => {
      finish('spawn_error', `spawn error: ${error.message}`);
    });

    child.once('exit', (exitCode, signal) => {
      const detail = signal
        ? `Exited by signal ${signal}${this.stderrTail ? `: ${this.stderrTail.trim()}` : ''}`
        : `Exited with code ${exitCode ?? 'unknown'}${this.stderrTail ? `: ${this.stderrTail.trim()}` : ''}`;
      finish('process_exited', detail);
    });
  }

  private checkFrameRateLimit(): boolean {
    const now = this.clockNow();
    this.recentFrameTimestamps = this.recentFrameTimestamps.filter(ts => now - ts < RATE_WINDOW_MS);
    if (this.recentFrameTimestamps.length >= RATE_LIMIT_PER_WINDOW) {
      this.options.onError?.(new Error(`local_plugin ${this.options.source.source_id}: stdout frame rate limit exceeded`));
      return false;
    }
    this.recentFrameTimestamps.push(now);
    return true;
  }

  private handleLine(raw: string): void {
    if (!this.checkFrameRateLimit()) return;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      this.options.onError?.(new Error(`local_plugin ${this.options.source.source_id}: invalid JSON stdout line`));
      return;
    }
    const parsed = localPluginLineSchema.safeParse(parsedJson);
    if (!parsed.success) {
      this.options.onError?.(new Error(`local_plugin ${this.options.source.source_id}: invalid protocol frame`));
      return;
    }
    const frame = parsed.data;
    if (frame.type === 'heartbeat') {
      // Heartbeat reports liveness timestamp only; never clears an active fault or promotes healthy.
      this.options.onStatus({
        state: 'running',
        checkSucceeded: false,
        code: null,
        message: null,
        lastActivityAt: frame.at ?? new Date(this.clockNow()).toISOString(),
      });
      return;
    }
    if (frame.type === 'checkpoint') {
      const nowIso = new Date(this.clockNow()).toISOString();
      this.options.onStatus({
        state: 'running',
        checkSucceeded: true,
        coverageComplete: frame.coverage_complete,
        coveredThrough: nowIso,
        code: null,
        message: null,
        lastActivityAt: nowIso,
      });
      return;
    }
    if (frame.type === 'error') {
      this.options.onStatus({
        state: 'error',
        code: frame.code,
        message: frame.message.slice(0, 500),
      });
      return;
    }
    const event: EmittedSourceEvent = {
      external_event_id: frame.external_event_id,
      delivery: frame.delivery,
      title: frame.title,
      summary: frame.summary,
      payload: frame.payload,
      occurred_at: frame.occurred_at,
    };
    this.queue = this.queue
      .then(async () => {
        const outcome = await this.options.onEmit(event);
        if (outcome !== 'dropped_disabled') {
          const nowIso = new Date(this.clockNow()).toISOString();
          this.options.onStatus({
            state: 'running',
            checkSucceeded: true,
            coveredThrough: nowIso,
            code: null,
            message: null,
            lastActivityAt: nowIso,
          });
        }
      })
      .catch(error => this.options.onError?.(error));
  }

  private handleUnexpectedExit(code: string, detail: string): void {
    if (this.stopped || this.circuitPaused) return;
    const now = this.clockNow();
    if (now - this.startedAt >= STABLE_UPTIME_MS) {
      this.attempt = 0;
      this.rapidCrashTimestamps = [];
    } else {
      this.rapidCrashTimestamps = this.rapidCrashTimestamps.filter(ts => now - ts < RAPID_CRASH_WINDOW_MS);
      this.rapidCrashTimestamps.push(now);
    }
    const isRapidCrashLoop = this.rapidCrashTimestamps.length >= RAPID_CRASH_THRESHOLD;
    const delay = this.backoffMs[Math.min(this.attempt, this.backoffMs.length - 1)]!;
    this.attempt++;
    this.options.onStatus({
      state: 'error',
      code: isRapidCrashLoop ? 'rapid_crash_loop' : code,
      message: detail.slice(0, 500),
      deterministic: isRapidCrashLoop ? true : undefined,
      nextProbeAt: isRapidCrashLoop ? null : new Date(now + delay).toISOString(),
    });
    if (isRapidCrashLoop || this.circuitPaused) return;
    clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined;
      void this.spawnChild();
    }, delay);
    this.restartTimer.unref();
  }
}
