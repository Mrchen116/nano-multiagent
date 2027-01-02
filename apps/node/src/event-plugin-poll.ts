import { spawnWindowsSafe, terminateRuntimeTree } from '@nano/cli-runtime';
import type { ChildProcess } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import type { ManagedEventSourceItem } from '@nano/product-contracts';
import { localPluginLineSchema } from '@nano/product-contracts';
import type {
  EmittedSourceEvent,
  EventSourceCallbacks,
  EventSourceRuntime,
} from '@nano/personal-assistant';
import { resolveAndVerifyManagedArtifact } from './event-plugin-artifacts.js';
import { prepareEventPluginSpawn } from './event-plugin-host.js';

export const POLL_MAX_LINE_BYTES = 64 * 1024;
export const POLL_MAX_TOTAL_BYTES = 2 * 1024 * 1024;
export const POLL_MAX_FRAMES = 500;
export const POLL_DEFAULT_DEADLINE_MS = 30_000;
const TRANSIENT_BACKOFF_MS = [15_000, 30_000, 60_000, 300_000, 900_000];
const RAPID_CRASH_WINDOW_MS = 10 * 60_000;
const RAPID_CRASH_THRESHOLD = 3;

export interface PollOnceOptions {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  sourceId: string;
  scopeGeneration: number;
  cursor: string | null;
  deadlineMs?: number;
  platform?: NodeJS.Platform;
  terminateTree?: (pid: number, timeoutMs?: number) => Promise<void>;
  signal?: AbortSignal;
}

export interface PollOnceResult {
  ok: boolean;
  events: EmittedSourceEvent[];
  checkpoint?: { cursor: string | null; coverage_complete: boolean };
  errorCode?: string;
  errorMessage?: string;
  transient?: boolean;
  deterministic?: boolean;
}

const DETERMINISTIC_STDERR_RE = /(module_not_found|cannot find module|syntaxerror|referenceerror|typeerror|importerror|modulenotfounderror|enoent|eacces|permission denied)/i;
const TRANSIENT_STDERR_RE = /(etimedout|econnrefused|econnreset|enotfound|eai_again|enetunreach|socket hang up|fetch failed|429|502|503|504|rate.?limit|timeout|proxy)/i;

function classifyPollFailure(code: string, message: string): { transient: boolean; deterministic: boolean } {
  if (
    code === 'missing_checkpoint'
    || code === 'invalid_protocol_frame'
    || code === 'output_limit_exceeded'
    || code === 'frame_limit_exceeded'
    || code === 'artifact_digest_mismatch'
    || code === 'artifact_missing'
    || code === 'artifact_path_escape'
    || code === 'invalid_config'
  ) {
    return { transient: false, deterministic: true };
  }
  if (code === 'poll_timeout') {
    return { transient: true, deterministic: false };
  }
  const combined = `${code} ${message}`;
  if (DETERMINISTIC_STDERR_RE.test(combined)) return { transient: false, deterministic: true };
  if (TRANSIENT_STDERR_RE.test(combined)) return { transient: true, deterministic: false };
  return { transient: false, deterministic: false };
}

async function killChildProcessTree(
  child: ChildProcess,
  platform: NodeJS.Platform,
  terminateTree: (pid: number, timeoutMs?: number) => Promise<void>,
  timeoutMs = 3_000,
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const pid = child.pid;
  if (!pid) return;
  if (platform === 'win32') {
    await terminateTree(pid, timeoutMs).catch(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    });
    return;
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
  }
  await new Promise<void>(resolve => {
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try { process.kill(-pid, 'SIGKILL'); } catch {
          try { child.kill('SIGKILL'); } catch { /* ignore */ }
        }
      }
      resolve();
    }, timeoutMs);
    timer.unref?.();
    child.once('exit', done);
  });
}

/**
 * Execute one bounded one-shot `poll` plugin run.
 *
 * Writes cursor/deadline JSON to stdin, parses bounded NDJSON stdout (64 KiB/line, 2 MiB total,
 * 500 frames max), enforces deadline timeout with full process-tree teardown, and requires
 * exit code 0 plus a trailing `checkpoint` frame.
 */
export async function runPollOnce(options: PollOnceOptions): Promise<PollOnceResult> {
  const platform = options.platform ?? process.platform;
  const terminateTree = options.terminateTree ?? terminateRuntimeTree;
  const deadlineMs = Math.max(1_000, options.deadlineMs ?? POLL_DEFAULT_DEADLINE_MS);

  let child: ChildProcess;
  try {
    child = spawnWindowsSafe(options.command, options.args, {
      cwd: options.cwd,
      env: options.env,
      detached: platform !== 'win32',
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      events: [],
      errorCode: 'spawn_failed',
      errorMessage: msg.slice(0, 500),
      deterministic: true,
    };
  }

  return new Promise<PollOnceResult>(resolvePromise => {
    const events: EmittedSourceEvent[] = [];
    let checkpoint: { cursor: string | null; coverage_complete: boolean } | undefined;
    let protocolError: { code: string; message: string } | undefined;
    let stderrTail = '';
    let totalBytes = 0;
    let frameCount = 0;
    let lineBuffer = Buffer.alloc(0);
    let settled = false;
    let timedOut = false;
    let aborted = false;

    const failAndKill = (code: string, message: string) => {
      if (!protocolError) protocolError = { code, message };
      void killChildProcessTree(child, platform, terminateTree, 1_500);
    };

    const parseLine = (raw: string) => {
      if (protocolError) return;
      frameCount += 1;
      if (frameCount > POLL_MAX_FRAMES) {
        failAndKill('frame_limit_exceeded', `Poll exceeded max ${POLL_MAX_FRAMES} frames`);
        return;
      }
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        failAndKill('invalid_protocol_frame', 'Invalid JSON stdout line from poll script');
        return;
      }
      const parsed = localPluginLineSchema.safeParse(json);
      if (!parsed.success) {
        failAndKill('invalid_protocol_frame', 'Invalid NDJSON protocol frame from poll script');
        return;
      }
      const frame = parsed.data;
      if (frame.type === 'event') {
        events.push({
          external_event_id: frame.external_event_id,
          delivery: frame.delivery,
          title: frame.title,
          summary: frame.summary,
          payload: frame.payload,
          occurred_at: frame.occurred_at,
        });
      } else if (frame.type === 'checkpoint') {
        checkpoint = { cursor: frame.cursor, coverage_complete: frame.coverage_complete };
      } else if (frame.type === 'error') {
        protocolError = { code: frame.code, message: frame.message.slice(0, 500) };
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      if (protocolError) return;
      totalBytes += chunk.length;
      if (totalBytes > POLL_MAX_TOTAL_BYTES) {
        failAndKill('output_limit_exceeded', `Poll stdout exceeded ${POLL_MAX_TOTAL_BYTES} bytes`);
        return;
      }
      let start = 0;
      for (let i = 0; i < chunk.length; i++) {
        if (chunk[i] === 0x0a) {
          const piece = chunk.subarray(start, i);
          start = i + 1;
          const full = lineBuffer.length ? Buffer.concat([lineBuffer, piece]) : piece;
          lineBuffer = Buffer.alloc(0);
          if (full.length > POLL_MAX_LINE_BYTES) {
            failAndKill('output_limit_exceeded', `Poll stdout line exceeded ${POLL_MAX_LINE_BYTES} bytes`);
            return;
          }
          const text = full.toString('utf8').trim();
          if (text) parseLine(text);
        }
      }
      if (start < chunk.length) {
        const rest = chunk.subarray(start);
        if (lineBuffer.length + rest.length > POLL_MAX_LINE_BYTES) {
          failAndKill('output_limit_exceeded', `Poll stdout line exceeded ${POLL_MAX_LINE_BYTES} bytes`);
          return;
        }
        lineBuffer = lineBuffer.length ? Buffer.concat([lineBuffer, rest]) : Buffer.from(rest);
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-512);
    });

    const onAbort = () => {
      aborted = true;
      void killChildProcessTree(child, platform, terminateTree, 1_500);
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const deadlineTimer = setTimeout(() => {
      timedOut = true;
      void killChildProcessTree(child, platform, terminateTree, 2_000);
    }, deadlineMs);
    deadlineTimer.unref?.();

    const finish = (exitCode: number | null, signalCode: NodeJS.Signals | null, spawnErr?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      options.signal?.removeEventListener('abort', onAbort);

      if (!protocolError && lineBuffer.length > 0) {
        const trailing = lineBuffer.toString('utf8').trim();
        if (trailing) parseLine(trailing);
      }

      if (aborted) {
        resolvePromise({ ok: false, events: [], errorCode: 'aborted', errorMessage: 'Poll aborted', transient: true });
        return;
      }
      if (spawnErr) {
        const cls = classifyPollFailure('spawn_error', spawnErr.message);
        resolvePromise({ ok: false, events: [], errorCode: 'spawn_error', errorMessage: spawnErr.message.slice(0, 500), ...cls });
        return;
      }
      if (timedOut) {
        resolvePromise({ ok: false, events: [], errorCode: 'poll_timeout', errorMessage: `Poll timed out after ${deadlineMs}ms`, transient: true });
        return;
      }
      if (protocolError) {
        const cls = classifyPollFailure(protocolError.code, protocolError.message);
        resolvePromise({ ok: false, events: [], errorCode: protocolError.code, errorMessage: protocolError.message, ...cls });
        return;
      }
      if (exitCode !== 0) {
        const detail = signalCode
          ? `Poll terminated by signal ${signalCode}${stderrTail ? `: ${stderrTail.trim()}` : ''}`
          : `Poll exited with code ${exitCode ?? 'unknown'}${stderrTail ? `: ${stderrTail.trim()}` : ''}`;
        const cls = classifyPollFailure('poll_exit_nonzero', detail);
        resolvePromise({ ok: false, events: [], errorCode: 'poll_exit_nonzero', errorMessage: detail.slice(0, 500), ...cls });
        return;
      }
      if (!checkpoint) {
        resolvePromise({
          ok: false,
          events: [],
          errorCode: 'missing_checkpoint',
          errorMessage: 'Poll exited 0 without emitting a trailing checkpoint frame',
          deterministic: true,
        });
        return;
      }
      resolvePromise({ ok: true, events, checkpoint });
    };

    child.once('error', err => finish(null, null, err));
    child.once('exit', (code, sig) => finish(code, sig));

    try {
      const payload = JSON.stringify({
        cursor: options.cursor,
        deadline_ms: deadlineMs,
        source_id: options.sourceId,
        scope_generation: options.scopeGeneration,
      });
      child.stdin?.end(`${payload}\n`);
    } catch {
      /* ignore EPIPE if child exited early */
    }
  });
}

export interface LocalEventPollRuntimeOptions {
  source: ManagedEventSourceItem;
  secret?: Record<string, string>;
  stateDir: string;
  agentHome?: string;
  baseEnv?: NodeJS.ProcessEnv;
  callbacks: EventSourceCallbacks;
  onError?: (error: unknown) => void;
  deadlineMs?: number;
  platform?: NodeJS.Platform;
  terminateTree?: (pid: number, timeoutMs?: number) => Promise<void>;
  clockNow?: () => number;
}

/** Host-managed one-shot `poll` runtime with atomic inbox+cursor commit and crash circuit-breaking. */
export class LocalEventPollRuntime implements EventSourceRuntime {
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private abortController = new AbortController();
  private stopped = false;
  private circuitPaused = false;
  private generation = 0;
  private consecutiveTransient = 0;
  private rapidCrashTimestamps: number[] = [];
  private readonly platform: NodeJS.Platform;
  private readonly clockNow: () => number;

  constructor(private readonly options: LocalEventPollRuntimeOptions) {
    this.platform = options.platform ?? process.platform;
    this.clockNow = options.clockNow ?? (() => Date.now());
  }

  async start(): Promise<void> {
    this.stopped = false;
    this.circuitPaused = false;
    if (this.abortController.signal.aborted) {
      this.abortController = new AbortController();
    }
    await mkdir(this.options.stateDir, { recursive: true, mode: 0o700 });
    await this.triggerPollNow();
    this.scheduleNext();
  }

  async retry(): Promise<void> {
    if (this.stopped) return;
    this.circuitPaused = false;
    this.consecutiveTransient = 0;
    clearTimeout(this.timer);
    this.timer = undefined;
    await this.triggerPollNow();
    if (!this.circuitPaused) this.scheduleNext();
  }

  async pauseCircuit(): Promise<void> {
    this.circuitPaused = true;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.generation += 1;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.abortController.abort();
    await this.running?.catch(() => {});
  }

  private scheduleNext(): void {
    if (this.stopped || this.circuitPaused) return;
    clearTimeout(this.timer);
    const intervalSec = typeof this.options.source.config.poll_interval_seconds === 'number'
      ? Math.max(15, Math.min(3600, Math.floor(this.options.source.config.poll_interval_seconds)))
      : 60;
    const baseMs = intervalSec * 1000;
    const delayMs = this.consecutiveTransient > 0
      ? Math.max(baseMs, TRANSIENT_BACKOFF_MS[Math.min(this.consecutiveTransient - 1, TRANSIENT_BACKOFF_MS.length - 1)]!)
      : baseMs;
    this.timer = setTimeout(() => {
      void this.triggerPollNow().finally(() => this.scheduleNext());
    }, delayMs);
    this.timer.unref?.();
  }

  async triggerPollNow(): Promise<void> {
    if (this.stopped) return;
    if (this.running) return this.running;
    const gen = ++this.generation;
    this.running = this.pollOnce(gen).finally(() => { this.running = undefined; });
    return this.running;
  }

  private async pollOnce(gen: number): Promise<void> {
    const { source } = this.options;
    const cfg = source.config ?? {};
    const scopeGeneration = typeof cfg.scope_generation === 'number' && Number.isInteger(cfg.scope_generation) && cfg.scope_generation >= 1
      ? cfg.scope_generation
      : 1;

    let rawCommand = typeof cfg.command === 'string' ? cfg.command.trim() : '';
    let args = Array.isArray(cfg.args) ? cfg.args.map(String) : [];
    const cwd = this.options.stateDir;

    if (typeof cfg.artifact_digest === 'string' && cfg.artifact_digest.trim()) {
      if (!this.options.agentHome) {
        this.options.callbacks.status({
          state: 'error',
          code: 'artifact_missing',
          message: 'Agent Home unavailable for managed event plugin',
          deterministic: true,
        });
        return;
      }
      const runtime = cfg.runtime === 'python3' ? 'python3' : 'node';
      const entryFilename = typeof cfg.entry_filename === 'string' && cfg.entry_filename.trim()
        ? cfg.entry_filename.trim()
        : (runtime === 'python3' ? 'poll.py' : 'poll.mjs');
      try {
        const verified = await resolveAndVerifyManagedArtifact({
          agentHome: this.options.agentHome,
          artifactDigest: cfg.artifact_digest,
          entryFilename,
          artifactRef: typeof cfg.artifact_ref === 'string' ? cfg.artifact_ref : undefined,
        });
        rawCommand = runtime === 'node' ? process.execPath : 'python3';
        args = [verified.entryPath];
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        const code = msg.startsWith('artifact_digest_mismatch')
          ? 'artifact_digest_mismatch'
          : msg.startsWith('artifact_path_escape')
            ? 'artifact_path_escape'
            : 'artifact_missing';
        this.options.callbacks.status({ state: 'error', code, message: msg.slice(0, 500), deterministic: true });
        return;
      }
    }

    if (!rawCommand) {
      this.options.callbacks.status({ state: 'error', code: 'invalid_config', message: 'Missing local_plugin command', deterministic: true });
      return;
    }

    const prepared = await prepareEventPluginSpawn({
      rawCommand,
      baseEnv: this.options.baseEnv,
      secret: this.options.secret,
      sourceId: source.source_id,
      agentId: source.agent_id,
      stateDir: this.options.stateDir,
      platform: this.platform,
    });
    if (this.stopped || gen !== this.generation) return;

    const currentCursor = this.options.callbacks.getPollCursor?.(scopeGeneration)?.cursor ?? null;
    const run = await runPollOnce({
      command: prepared.command,
      args,
      cwd,
      env: prepared.env,
      sourceId: source.source_id,
      scopeGeneration,
      cursor: currentCursor,
      deadlineMs: this.options.deadlineMs,
      platform: this.platform,
      terminateTree: this.options.terminateTree,
      signal: this.abortController.signal,
    });

    if (this.stopped || gen !== this.generation) return;

    if (!run.ok || !run.checkpoint) {
      const nowMs = this.clockNow();
      let deterministic = Boolean(run.deterministic);
      if (!run.transient && !deterministic) {
        this.rapidCrashTimestamps = this.rapidCrashTimestamps.filter(ts => nowMs - ts < RAPID_CRASH_WINDOW_MS);
        this.rapidCrashTimestamps.push(nowMs);
        if (this.rapidCrashTimestamps.length >= RAPID_CRASH_THRESHOLD) {
          deterministic = true;
        }
      }
      if (run.transient && !deterministic) {
        this.consecutiveTransient += 1;
        const backoff = TRANSIENT_BACKOFF_MS[Math.min(this.consecutiveTransient - 1, TRANSIENT_BACKOFF_MS.length - 1)]!;
        this.options.callbacks.status({
          state: 'error',
          code: run.errorCode ?? 'poll_transient_error',
          message: run.errorMessage ?? 'Transient poll error',
          transient: true,
          nextProbeAt: new Date(nowMs + backoff).toISOString(),
        });
      } else {
        this.options.callbacks.status({
          state: 'error',
          code: run.errorCode ?? 'poll_error',
          message: run.errorMessage ?? 'Poll script failed',
          deterministic: true,
        });
      }
      return;
    }

    // Atomic single-DB commit: events + cursor checkpoint.
    const nowIso = new Date(this.clockNow()).toISOString();
    try {
      if (this.options.callbacks.commitPollBatch) {
        await this.options.callbacks.commitPollBatch({
          scope_generation: scopeGeneration,
          events: run.events.map(ev => ({
            external_event_id: ev.external_event_id,
            delivery_mode: ev.delivery,
            title: ev.title,
            summary: ev.summary,
            payload: ev.payload,
            occurred_at: ev.occurred_at,
          })),
          cursor: run.checkpoint.cursor,
          coverage_complete: run.checkpoint.coverage_complete,
          covered_through: nowIso,
          now_ms: this.clockNow(),
        });
      } else {
        for (const ev of run.events) {
          await this.options.callbacks.emit(ev);
        }
      }
    } catch (error) {
      this.options.onError?.(error);
      this.options.callbacks.status({
        state: 'error',
        code: 'commit_failed',
        message: error instanceof Error ? error.message.slice(0, 500) : String(error),
        transient: true,
      });
      return;
    }

    if (this.stopped || gen !== this.generation) return;
    this.consecutiveTransient = 0;
    this.rapidCrashTimestamps = [];
    this.options.callbacks.status({
      state: 'running',
      checkSucceeded: true,
      coverageComplete: run.checkpoint.coverage_complete,
      coveredThrough: nowIso,
      lastActivityAt: nowIso,
      code: null,
      message: null,
    });
  }
}
