import { createHash } from 'node:crypto';
import {
  isCustomAcpWorkerRuntime,
  type ResolvedAcpWorkerLaunchConfig,
} from '@nano/product-contracts';

/** Warm retention priority tier for idle external CLI workers. */
export type WorkerWarmTier = 'thread' | 'background';

/** Reason an idle warm worker was evicted from the warm pool. */
export type WorkerWarmEvictionReason =
  | 'idle_timeout'
  | 'lru_capacity'
  | 'pre_launch_capacity'
  | 'manual_close'
  | 'dispose';

/** Policy controlling tiered idle retention and bounded LRU capacity for external CLI workers. */
export interface WorkerWarmPoolPolicy {
  /** Maximum number of idle warm CLI worker processes retained simultaneously (`0` disables warm retention). */
  maxWarmIdle: number;
  /** Idle TTL in ms for fast-resume thread-delegated CLI workers (`codex`, `claude`). */
  threadIdleMs: number;
  /** Idle TTL in ms for heavy cold-start ACP thread-delegated CLI workers (`antigravity`, `acp:*`). */
  acpThreadIdleMs: number;
  /** Idle TTL in ms for ordinary background (non-thread-delegated) CLI workers. */
  backgroundIdleMs: number;
}

/** Input descriptor for admitting an idle external CLI worker into the warm pool. */
export interface WorkerWarmAdmitEntry {
  workerId: string;
  runtime: string;
  tier: WorkerWarmTier;
  onEvict: (reason: WorkerWarmEvictionReason) => Promise<void> | void;
}

/** Read-only snapshot of a warm pool entry for observability and testing. */
export interface WorkerWarmEntrySnapshot {
  workerId: string;
  runtime: string;
  tier: WorkerWarmTier;
  idleSinceMs: number;
  lastUsedMs: number;
  timeoutMs: number;
}

/** Options for constructing a `WorkerWarmPool`. */
export interface WorkerWarmPoolOptions {
  policy?: Partial<WorkerWarmPoolPolicy>;
  env?: NodeJS.ProcessEnv;
  nowMs?: () => number;
}

/** Default bounded warm-idle worker cap per runtime partition (protects 16–24 GB hosts under 7–8 concurrent threads). */
export const DEFAULT_MAX_WARM_IDLE_WORKERS = 3;
/** Default idle TTL (10 minutes) for fast-resume thread-delegated CLI workers (`codex`, `claude`). */
export const DEFAULT_THREAD_WORKER_IDLE_MS = 10 * 60 * 1000;
/** Default idle TTL (15 minutes) for heavy cold-start ACP thread-delegated CLI workers (`antigravity`, `acp:*`). */
export const DEFAULT_ACP_THREAD_WORKER_IDLE_MS = 15 * 60 * 1000;
/** Default idle TTL (2 minutes) for ordinary background CLI workers to support immediate follow-up revisions. */
export const DEFAULT_BACKGROUND_WORKER_IDLE_MS = 2 * 60 * 1000;

function parseNonNegativeIntEnv(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function normalizeNonNegativeInt(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return fallback;
  return Math.trunc(value);
}

/**
 * Determine whether a worker runtime incurs heavy cold-start overhead (`antigravity` or custom `acp:*`).
 *
 * Args:
 *   runtime: External CLI runtime identifier.
 * Returns:
 *   `true` when `runtime` is `'antigravity'` or a custom ACP runtime (`acp:<slug>`).
 */
export function isHeavyColdStartRuntime(runtime: string): boolean {
  return runtime === 'antigravity' || isCustomAcpWorkerRuntime(runtime);
}

/**
 * Resolve the effective warm pool policy from defaults, environment variables, and explicit overrides.
 *
 * Explicit `overrides` take precedence over environment variables (`NANO_WORKER_MAX_WARM_IDLE`,
 * `NANO_WORKER_THREAD_IDLE_MS`, `NANO_WORKER_ACP_IDLE_MS`, `NANO_WORKER_BACKGROUND_IDLE_MS`),
 * which in turn override defaults. Invalid or negative values fall back to defaults.
 *
 * Args:
 *   overrides: Optional explicit policy overrides.
 *   env: Optional environment dictionary (defaults to `process.env`).
 * Returns:
 *   Normalized `WorkerWarmPoolPolicy`.
 */
export function resolveWorkerWarmPoolPolicy(
  overrides?: Partial<WorkerWarmPoolPolicy>,
  env: NodeJS.ProcessEnv = process.env,
): WorkerWarmPoolPolicy {
  const maxWarmIdle = normalizeNonNegativeInt(
    overrides?.maxWarmIdle ?? parseNonNegativeIntEnv(env.NANO_WORKER_MAX_WARM_IDLE),
    DEFAULT_MAX_WARM_IDLE_WORKERS,
  );
  const threadIdleMs = normalizeNonNegativeInt(
    overrides?.threadIdleMs ?? parseNonNegativeIntEnv(env.NANO_WORKER_THREAD_IDLE_MS),
    DEFAULT_THREAD_WORKER_IDLE_MS,
  );
  const acpThreadIdleMs = normalizeNonNegativeInt(
    overrides?.acpThreadIdleMs ?? parseNonNegativeIntEnv(env.NANO_WORKER_ACP_IDLE_MS),
    DEFAULT_ACP_THREAD_WORKER_IDLE_MS,
  );
  const backgroundIdleMs = normalizeNonNegativeInt(
    overrides?.backgroundIdleMs ?? parseNonNegativeIntEnv(env.NANO_WORKER_BACKGROUND_IDLE_MS),
    DEFAULT_BACKGROUND_WORKER_IDLE_MS,
  );
  return { maxWarmIdle, threadIdleMs, acpThreadIdleMs, backgroundIdleMs };
}

/**
 * Resolve the idle timeout in milliseconds for one worker runtime and priority tier.
 *
 * Args:
 *   policy: Resolved warm pool policy.
 *   runtime: External CLI runtime identifier.
 *   tier: Priority tier (`'thread'` or `'background'`).
 * Returns:
 *   Idle retention timeout in milliseconds (`0` disables warm retention for this entry).
 */
export function resolveWorkerIdleTimeoutMs(
  policy: WorkerWarmPoolPolicy,
  runtime: string,
  tier: WorkerWarmTier,
): number {
  if (tier === 'background') return policy.backgroundIdleMs;
  return isHeavyColdStartRuntime(runtime) ? policy.acpThreadIdleMs : policy.threadIdleMs;
}

/**
 * Compute an irreversible SHA-256 fingerprint for an ACP launch configuration without retaining raw env secrets.
 *
 * Args:
 *   acpLaunch: Optional resolved custom ACP worker launch config.
 *   executableOverride: Optional executable path override.
 * Returns:
 *   Hex-encoded SHA-256 digest representing the effective launch configuration.
 */
export function hashAcpLaunchSignature(
  acpLaunch?: ResolvedAcpWorkerLaunchConfig,
  executableOverride?: string,
): string {
  const sortedEnv = acpLaunch?.env
    ? Object.keys(acpLaunch.env)
        .sort()
        .map(key => [key, acpLaunch.env[key]])
    : [];
  const canonical = JSON.stringify({
    id: acpLaunch?.id ?? null,
    displayName: acpLaunch?.display_name ?? null,
    command: acpLaunch?.command ?? null,
    args: acpLaunch?.args ?? [],
    mode: acpLaunch?.mode ?? null,
    env: sortedEnv,
    executableOverride: executableOverride ?? null,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

interface InternalWarmEntry {
  workerId: string;
  runtime: string;
  tier: WorkerWarmTier;
  idleSinceMs: number;
  lastUsedMs: number;
  timeoutMs: number;
  seq: number;
  timer?: ReturnType<typeof setTimeout>;
  onEvict: (reason: WorkerWarmEvictionReason) => Promise<void> | void;
}

/**
 * Shared bounded two-tier priority LRU warm pool for idle external CLI worker processes.
 *
 * Retains recently completed CLI workers across turns within a configurable idle TTL and
 * global idle-process cap, evicting ordinary `background` workers before interactive
 * `thread` workers and refusing to let a newly idle `background` worker displace a full
 * pool of `thread` workers. All timers are `.unref()`'d so they never hold Node alive.
 */
export class WorkerWarmPool {
  readonly policy: WorkerWarmPoolPolicy;
  private readonly nowMs: () => number;
  private readonly entries = new Map<string, InternalWarmEntry>();
  private nextSeq = 0;

  constructor(options: WorkerWarmPoolOptions = {}) {
    this.policy = resolveWorkerWarmPoolPolicy(options.policy, options.env);
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  /** Number of idle warm workers currently held in the pool. */
  get size(): number {
    return this.entries.size;
  }

  /** Check whether `workerId` is currently tracked as warm-idle in the pool. */
  has(workerId: string): boolean {
    return this.entries.has(workerId);
  }

  /** Return a read-only snapshot of all currently warm-idle entries. */
  snapshot(): WorkerWarmEntrySnapshot[] {
    return [...this.entries.values()].map(entry => ({
      workerId: entry.workerId,
      runtime: entry.runtime,
      tier: entry.tier,
      idleSinceMs: entry.idleSinceMs,
      lastUsedMs: entry.lastUsedMs,
      timeoutMs: entry.timeoutMs,
    }));
  }

  /**
   * Cancel any pending idle eviction for `workerId` and remove it from the warm pool.
   *
   * Args:
   *   workerId: Worker identifier leaving idle state (resuming, stopping, or closing).
   * Returns:
   *   `true` if the worker was present in the pool and removed; `false` otherwise.
   */
  cancel(workerId: string): boolean {
    const entry = this.entries.get(workerId);
    if (!entry) return false;
    if (entry.timer) clearTimeout(entry.timer);
    this.entries.delete(workerId);
    return true;
  }

  /**
   * Admit a freshly idle worker into the warm pool and evict excess low-priority LRU entries.
   *
   * Never allows a `background` worker to displace an already full pool of `thread` workers.
   * When returning `{ retained: false }`, the caller is responsible for closing the worker immediately.
   *
   * Args:
   *   input: Worker metadata, priority tier, and per-entry eviction callback.
   * Returns:
   *   Whether the entry was retained plus the IDs of any entries evicted to make room.
   */
  async admit(input: WorkerWarmAdmitEntry): Promise<{ retained: boolean; evictedIds: string[] }> {
    const timeoutMs = resolveWorkerIdleTimeoutMs(this.policy, input.runtime, input.tier);
    if (this.policy.maxWarmIdle <= 0 || timeoutMs <= 0) {
      this.cancel(input.workerId);
      return { retained: false, evictedIds: [] };
    }

    this.cancel(input.workerId);

    // Protect interactive thread workers: a background completion never evicts a full thread pool.
    if (
      input.tier === 'background' &&
      this.entries.size >= this.policy.maxWarmIdle &&
      ![...this.entries.values()].some(item => item.tier === 'background')
    ) {
      return { retained: false, evictedIds: [] };
    }

    const now = this.nowMs();
    const entry: InternalWarmEntry = {
      workerId: input.workerId,
      runtime: input.runtime,
      tier: input.tier,
      idleSinceMs: now,
      lastUsedMs: now,
      timeoutMs,
      seq: ++this.nextSeq,
      onEvict: input.onEvict,
    };
    entry.timer = setTimeout(() => {
      void this.evict(input.workerId, 'idle_timeout');
    }, timeoutMs);
    entry.timer.unref();
    this.entries.set(input.workerId, entry);

    const victims: InternalWarmEntry[] = [];
    while (this.entries.size > this.policy.maxWarmIdle) {
      const victim = this.selectVictim(input.workerId);
      if (!victim) break;
      this.detachEntry(victim);
      victims.push(victim);
    }

    if (victims.length > 0) {
      await Promise.allSettled(victims.map(victim => Promise.resolve().then(() => victim.onEvict('lru_capacity'))));
    }

    return {
      retained: true,
      evictedIds: victims.map(victim => victim.workerId),
    };
  }

  /**
   * Proactively evict one lowest-priority idle worker before spawning a new CLI process when the pool is full.
   *
   * Synchronously detaches the selected victim before awaiting its `onEvict` callback so
   * concurrent launches never pick the same victim twice.
   *
   * Args:
   *   launchingWorkerId: Optional worker ID about to spawn (cancelled first if still pooled).
   * Returns:
   *   Array of evicted worker IDs (empty when capacity is available or warm pooling is disabled).
   */
  async prepareForLaunch(launchingWorkerId?: string): Promise<string[]> {
    if (launchingWorkerId) {
      this.cancel(launchingWorkerId);
    }
    if (this.policy.maxWarmIdle <= 0 || this.entries.size < this.policy.maxWarmIdle) {
      return [];
    }
    const victim = this.selectVictim(launchingWorkerId);
    if (!victim) return [];
    this.detachEntry(victim);
    try {
      await victim.onEvict('pre_launch_capacity');
    } catch {
      // Isolate victim teardown failures from the launching caller.
    }
    return [victim.workerId];
  }

  /**
   * Evict one specific worker from the warm pool and await its eviction callback.
   *
   * Args:
   *   workerId: Worker identifier to evict.
   *   reason: Eviction reason forwarded to the entry's callback.
   * Returns:
   *   `true` if the worker was present and evicted; `false` otherwise.
   */
  async evict(workerId: string, reason: WorkerWarmEvictionReason): Promise<boolean> {
    const entry = this.entries.get(workerId);
    if (!entry) return false;
    this.detachEntry(entry);
    try {
      await entry.onEvict(reason);
    } catch {
      // Isolate individual eviction errors.
    }
    return true;
  }

  /**
   * Evict all warm entries matching an optional predicate.
   *
   * Args:
   *   reason: Eviction reason forwarded to each removed entry.
   *   predicate: Optional filter; defaults to draining all entries.
   * Returns:
   *   IDs of all drained entries.
   */
  async drain(
    reason: WorkerWarmEvictionReason = 'manual_close',
    predicate?: (entry: WorkerWarmEntrySnapshot) => boolean,
  ): Promise<string[]> {
    const targets: InternalWarmEntry[] = [];
    for (const entry of [...this.entries.values()]) {
      const snap: WorkerWarmEntrySnapshot = {
        workerId: entry.workerId,
        runtime: entry.runtime,
        tier: entry.tier,
        idleSinceMs: entry.idleSinceMs,
        lastUsedMs: entry.lastUsedMs,
        timeoutMs: entry.timeoutMs,
      };
      if (!predicate || predicate(snap)) {
        this.detachEntry(entry);
        targets.push(entry);
      }
    }
    if (targets.length > 0) {
      await Promise.allSettled(targets.map(target => Promise.resolve().then(() => target.onEvict(reason))));
    }
    return targets.map(target => target.workerId);
  }

  /** Synchronously cancel all idle timers and clear the pool without invoking `onEvict` callbacks. */
  dispose(): void {
    for (const entry of this.entries.values()) {
      if (entry.timer) clearTimeout(entry.timer);
    }
    this.entries.clear();
  }

  private detachEntry(entry: InternalWarmEntry): void {
    if (entry.timer) clearTimeout(entry.timer);
    this.entries.delete(entry.workerId);
  }

  private selectVictim(excludeWorkerId?: string): InternalWarmEntry | undefined {
    let best: InternalWarmEntry | undefined;
    for (const entry of this.entries.values()) {
      if (excludeWorkerId && entry.workerId === excludeWorkerId) continue;
      if (!best) {
        best = entry;
        continue;
      }
      const entryRank = entry.tier === 'background' ? 0 : 1;
      const bestRank = best.tier === 'background' ? 0 : 1;
      if (entryRank < bestRank) {
        best = entry;
      } else if (entryRank === bestRank) {
        if (entry.lastUsedMs < best.lastUsedMs || (entry.lastUsedMs === best.lastUsedMs && entry.seq < best.seq)) {
          best = entry;
        }
      }
    }
    return best;
  }
}

/** Snapshot of external CLI worker runtime settings used to detect idle configuration drift. */
export interface WorkerRuntimeFingerprint {
  hasThread: boolean;
  hasComputer: boolean;
  model?: string;
  /** Catalog default may be known even when the CLI receives no override. */
  resolvedModel?: string;
  reasoningEffort?: string;
  acpSignature: string;
}

/** Compare two external CLI worker runtime fingerprints for warm-pool reuse eligibility. */
export function workerRuntimeFingerprintsEqual(
  a?: WorkerRuntimeFingerprint,
  b?: WorkerRuntimeFingerprint,
): boolean {
  if (!a || !b) return false;
  return (
    a.hasThread === b.hasThread &&
    a.hasComputer === b.hasComputer &&
    a.model === b.model &&
    a.resolvedModel === b.resolvedModel &&
    a.reasoningEffort === b.reasoningEffort &&
    a.acpSignature === b.acpSignature
  );
}
