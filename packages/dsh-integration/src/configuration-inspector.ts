/** Own disposable native inspections independently of conversation runtimes. */
import {inspectionTimeouts} from '@nano/product-contracts';
import {createHash, randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {existsSync, writeFileSync} from 'node:fs';
import {lstat, mkdir, mkdtemp, readdir, readFile, rm} from 'node:fs/promises';
import {isAbsolute, join} from 'node:path';
import {isDeepStrictEqual, promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {load as loadYaml} from 'js-yaml';
import type {ProfilePnpmInvocation} from '@deepseek-ai/dsh-app-boot';
import {resolveAgentHome} from './agent-home.js';
import type {AgentConfiguration} from './index.js';
import {buildProviderPatches, prepareProfile, RpcError, RuntimeClient, standardProfilePatch, type InspectionWorkerOptions} from './client.js';
import {WINDOWS_RM_RETRY_OPTIONS} from './fs-retry.js';
import {terminateRuntimeTree} from './runtime-health.js';

const execute = promisify(execFile);
export type InspectionErrorCode = 'catalog_timeout' | 'catalog_cancelled' | 'catalog_busy' | 'catalog_failed' | 'catalog_cleanup_failed';
/** Stable transient failures; none describe a configuration mutation outcome. */
export class InspectionError extends Error {
  constructor(readonly code: InspectionErrorCode, message: string) {super(message); this.name = 'InspectionError';}
}
export interface ConfigurationInspection {
  method: 'catalog' | 'preview';
  config: AgentConfiguration;
  cwd: string;
  providers?: Record<string, unknown>;
  packageManager?: ProfilePnpmInvocation;
  /** Explicit trusted profile additions, used by native integration fixtures. */
  profilePatch?: unknown[];
  /** The node just created this default workspace for a new catalog candidate. */
  freshDefaultWorkspace?: true;
  /** Read-only node creation catalog, distinct from validating a concrete save. */
  nodeCatalog?: boolean;
  /** Narrow save-validation catalog skipping model_reasoning and workflow enumeration. */
  validationOnly?: boolean;
  requestId?: string;
  deadlineAt?: number;
}
interface Options {
  root: string;
  env?: NodeJS.ProcessEnv;
  onLog?: (text: string) => void;
  timeoutMs?: number;
  startupTimeoutMs?: number;
  startupIdleMs?: number;
  managedTimeoutMs?: number;
  residentTimeoutMs?: number;
  residentIdleMs?: number;
  maxWorkers?: number;
  retryMs?: number;
}
interface WorkerSlot {
  id: string;
  home?: string;
  worker?: RuntimeClient;
}
interface ResidentWorker {
  slot: WorkerSlot;
  key: string;
  busy: boolean;
  idleTimer?: ReturnType<typeof setTimeout>;
}
interface Flight {
  id: string;
  generation: number;
  agentId: string;
  cwd: string;
  abort: AbortController;
  waiters: number;
  completed: boolean;
  result: Promise<unknown>;
}
export interface InvalidateScope {
  agentId?: string;
  workspace?: string;
}
const cancelled = () => new InspectionError('catalog_cancelled', 'Capability inspection was superseded or cancelled');
const cleanupFailed = () => new InspectionError('catalog_cleanup_failed', 'Temporary inspection cleanup could not be confirmed');

function installedProfile(input: ConfigurationInspection): boolean {
  if (input.profilePatch === undefined || (Array.isArray(input.profilePatch) && input.profilePatch.length === 0)) return true;
  // Reverse RPCs carry the active partition's parsed YAML, including its model settings.
  const providerPatch = input.providers ? buildProviderPatches(input.providers) : [];
  return [false,true].some(agentDeletion => isDeepStrictEqual(input.profilePatch, standardProfilePatch(providerPatch, agentDeletion)));
}

async function hasNoConfiguredExtensions(extensions: AgentConfiguration['extensions']): Promise<boolean> {
  for (const manifest of Object.values(extensions ?? {})) {
    if (!manifest) continue;
    if (!isAbsolute(manifest)) return false;
    try { await lstat(manifest); return false; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false; }
  }
  return true;
}

const STANDARD_PLUGIN_DIR_ENTRIES = new Set([
  'package.json',
  'cordis.patch.yml',
  'pnpm-workspace.yaml',
  'runtime.json',
  'nano-tool-owners.json',
]);
const AGENT_CONTEXT_BUNDLE = 'dsh-agent-context';
const DEFAULT_RESIDENT_IDLE_MS = 5 * 60_000;

// Only startup emits progress. Once health succeeds, silence during initialize is expected.
type InspectionPhase =
  | { kind: 'startup'; startupDeadline: number; idleAt: number }
  | { kind: 'initialize'; startupDeadline: number }
  | { kind: 'worker'; workerDeadline: number }
  | { kind: 'owner_plugin'; workerDeadline: number; pluginDeadline: number }
  | { kind: 'resident'; residentDeadline: number };

type PhaseBudget = { expiresAt: number } & (
  | { kind: 'startup'; reason: 'startup_stalled' | 'startup_limit' }
  | { kind: 'initialize'; reason: 'startup_limit' }
  | { kind: 'worker'; reason: 'worker_limit' }
  | { kind: 'owner_plugin'; reason: 'owner_plugin_limit' }
  | { kind: 'resident'; reason: 'resident_limit' }
);

function phaseBudget(phase: InspectionPhase): PhaseBudget {
  const {kind} = phase;
  switch (kind) {
    case 'startup':
      return phase.idleAt < phase.startupDeadline
        ? {kind, expiresAt: phase.idleAt, reason: 'startup_stalled'}
        : {kind, expiresAt: phase.startupDeadline, reason: 'startup_limit'};
    case 'initialize':
      return {kind, expiresAt: phase.startupDeadline, reason: 'startup_limit'};
    case 'worker':
      return {kind, expiresAt: phase.workerDeadline, reason: 'worker_limit'};
    case 'owner_plugin':
      return {kind, expiresAt: Math.min(phase.workerDeadline, phase.pluginDeadline), reason: 'owner_plugin_limit'};
    case 'resident':
      return {kind, expiresAt: phase.residentDeadline, reason: 'resident_limit'};
  }
}

/** Return the default startup-progress silence budget before declaring `startup_stalled`.
 *
 * Windows Defender scans and slow VM CPU contention can stall a single synchronous
 * native or bundle load past 30s without emitting a completed-module notification,
 * so Windows uses 60s (40% of its 150s startupMs), while POSIX uses workerMs (12s).
 */
export function defaultStartupIdleMs(windows: boolean, workerMs: number): number {
  return windows ? Math.max(workerMs, 60_000) : workerMs;
}

async function hasNoCustomAgentPlugins(config: AgentConfiguration, cwd: string): Promise<boolean> {
  const agentHome = resolveAgentHome(config, cwd);
  if (!agentHome) return true;
  const dir = join(agentHome, 'plugins');
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
  if (entries.length === 0) return true;
  if (entries.some(name => !STANDARD_PLUGIN_DIR_ENTRIES.has(name))) return false;
  if (entries.includes('cordis.patch.yml')) {
    try {
      const parsed = loadYaml(await readFile(join(dir, 'cordis.patch.yml'), 'utf8'));
      if (parsed !== undefined && parsed !== null && (!Array.isArray(parsed) || parsed.length > 0)) return false;
    } catch {
      return false;
    }
  }
  if (entries.includes('pnpm-workspace.yaml')) {
    try {
      const parsed = loadYaml(await readFile(join(dir, 'pnpm-workspace.yaml'), 'utf8')) as { packages?: unknown } | null | undefined;
      if (parsed && parsed.packages !== undefined && (!Array.isArray(parsed.packages) || parsed.packages.some(item => item !== '.'))) {
        return false;
      }
    } catch {
      return false;
    }
  }
  if (entries.includes('runtime.json')) {
    try {
      const parsed = JSON.parse(await readFile(join(dir, 'runtime.json'), 'utf8')) as unknown;
      if (!Array.isArray(parsed) || parsed.length > 0) return false;
    } catch {
      return false;
    }
  }
  if (entries.includes('package.json')) {
    try {
      const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as {
        dependencies?: Record<string, unknown>;
        devDependencies?: Record<string, unknown>;
        optionalDependencies?: Record<string, unknown>;
        dsh?: { profile?: { bundles?: unknown; localPackages?: unknown; linkedRoots?: unknown; overlays?: unknown } };
      };
      for (const depMap of [pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies]) {
        if (depMap && Object.keys(depMap).some(name => name !== AGENT_CONTEXT_BUNDLE)) return false;
      }
      const profile = pkg.dsh?.profile;
      if (profile !== undefined) {
        if (typeof profile !== 'object' || profile === null || Array.isArray(profile)) return false;
        if (profile.bundles !== undefined && (!Array.isArray(profile.bundles) || profile.bundles.some(b => b !== AGENT_CONTEXT_BUNDLE))) return false;
        if (profile.localPackages !== undefined && (!Array.isArray(profile.localPackages) || profile.localPackages.length > 0)) return false;
        if (profile.linkedRoots !== undefined && (!Array.isArray(profile.linkedRoots) || profile.linkedRoots.length > 0)) return false;
        if (profile.overlays !== undefined && (!Array.isArray(profile.overlays) || profile.overlays.length > 0)) return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

async function isResidentPreviewEligible(input: ConfigurationInspection): Promise<boolean> {
  if (input.method !== 'preview' || !installedProfile(input)) return false;
  if (!await hasNoConfiguredExtensions(input.config.extensions)) return false;
  return hasNoCustomAgentPlugins(input.config, input.cwd);
}

function isResidentWorkerAlive(worker: RuntimeClient | undefined): worker is RuntimeClient {
  return Boolean(worker && worker.process.exitCode === null && worker.process.signalCode === null && !worker.rpcDisconnect);
}

function isDeterministicRpcRejection(error: unknown): boolean {
  return error instanceof RpcError && error.code === -32602;
}

async function isFreshEmptyWorkspace(input: ConfigurationInspection): Promise<boolean> {
  if (input.method !== 'catalog' || !input.freshDefaultWorkspace || input.config.workspace !== input.cwd || !installedProfile(input)) return false;
  try {
    if ((await readdir(input.cwd)).length > 0) return false;
    return await hasNoConfiguredExtensions(input.config.extensions);
  } catch { return false; }
}

/** A bounded native process owner for on-demand isolated inspections (prompt previews and unmounted custom plugins).
 *
 * Node shares this owner across partitions. Each worker owns an entire temporary
 * home, so unknown plugin initialization/teardown can be killed without touching
 * conversation processes or depending on private Session storage formats.
 */
export class ConfigurationInspector {
  private readonly flights = new Map<string, Flight>();
  private readonly failures = new Map<string, {until: number; error: Error; agentId: string; cwd: string}>();
  private readonly pendingReleases = new Set<Promise<void>>();
  private resident?: ResidentWorker;
  private readonly activeHomes = new Set<string>();
  private generation = 0;
  private closed = false;
  private startup?: Promise<void>;
  private cleanupError?: Error;
  private active = 0;
  private orphanTotal = 0;
  private readonly totals = {current:0, timeout:0, error:0, cancelled:0};
  private readonly duration = {count:0, sum:0, buckets:[0,0,0,0,0]};
  constructor(private readonly options: Options) {}

  /** Recover only this node's marked inspections while its Gateway lock is held. */
  initialize(): Promise<void> {
    return this.startup ??= this.recover();
  }

  /** Build a catalog or prompt with an independently cancellable waiter.
   *
   * Args:
   *   input: Trusted configuration and native composition inputs.
   *   signal: Cancels this waiter; the last waiter cancels the actual worker.
   * Returns:
   *   The unchanged native catalog or prompt projection.
   */
  inspect(input: ConfigurationInspection, signal?: AbortSignal): Promise<unknown> {
    if (input.method === 'catalog' && input.freshDefaultWorkspace && input.config.workspace === input.cwd && installedProfile(input)) {
      const generation = this.generation;
      return isFreshEmptyWorkspace(input).then(fresh => {
        if (generation !== this.generation) throw cancelled();
        return this.inspectCandidate(input, signal, fresh);
      });
    }
    return this.inspectCandidate(input, signal, false);
  }

  private async awaitPendingWithAbort(pending: Promise<unknown>, signal: AbortSignal | undefined): Promise<void> {
    if (this.closed || signal?.aborted) throw cancelled();
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(cancelled());
      signal?.addEventListener('abort', onAbort, {once:true});
    });
    try {
      await Promise.race([pending, aborted]);
    } finally {
      if (onAbort) signal?.removeEventListener('abort', onAbort);
    }
  }

  private async waitForReleaseSlot(signal: AbortSignal | undefined, maxWorkers: number, generation: number): Promise<void> {
    while (this.active < maxWorkers && this.active + this.pendingReleases.size >= maxWorkers && this.pendingReleases.size > 0) {
      if (this.closed || signal?.aborted || generation !== this.generation) throw cancelled();
      await this.awaitPendingWithAbort(Promise.race(this.pendingReleases), signal);
    }
  }

  private async inspectCandidate(input: ConfigurationInspection, signal: AbortSignal | undefined, fresh: boolean): Promise<unknown> {
    if (this.closed || signal?.aborted) throw cancelled();
    const generation = this.generation;
    const maxWorkers = this.options.maxWorkers ?? 2;
    const key = createHash('sha256').update(JSON.stringify([generation, input.method, input.config, input.cwd,
      input.providers, input.packageManager, input.profilePatch, fresh, !!input.nodeCatalog, !!input.validationOnly])).digest('hex');
    const now = Date.now();
    for (const [id, failure] of this.failures) if (failure.until <= now) this.failures.delete(id);
    const failed = this.failures.get(key);
    if (failed) throw failed.error;

    while (!this.flights.has(key)) {
      if (this.closed || signal?.aborted || generation !== this.generation) throw cancelled();
      if (this.cleanupError && (this.active || this.pendingReleases.size)) {
        if (this.pendingReleases.size && !this.active) {
          await this.awaitPendingWithAbort(Promise.allSettled([...this.pendingReleases]), signal);
          continue;
        }
        throw this.cleanupError;
      }
      if (this.active >= maxWorkers) throw new InspectionError('catalog_busy', 'Capability inspections are busy; retry shortly');
      if (this.active + this.pendingReleases.size >= maxWorkers) {
        await this.waitForReleaseSlot(signal, maxWorkers, generation);
        continue;
      }
      break;
    }
    if (this.closed || signal?.aborted || generation !== this.generation) throw cancelled();

    let flight = this.flights.get(key);
    if (!flight) {
      if (this.cleanupError) {
        this.startup = undefined;
        this.cleanupError = undefined;
      }
      if (this.active >= maxWorkers) throw new InspectionError('catalog_busy', 'Capability inspections are busy; retry shortly');
      flight = {
        id: randomUUID(),
        generation,
        agentId: input.config.agentId,
        cwd: input.cwd,
        abort: new AbortController(),
        waiters: 0,
        completed: false,
        result: Promise.resolve(),
      };
      const owned = flight;
      this.active++;
      this.flights.set(key, owned);
      owned.result = this.run(owned, key, input, fresh).catch(error => {
        if (!(error instanceof InspectionError && error.code === 'catalog_cancelled')) {
          this.failures.set(key, {until:Date.now() + (this.options.retryMs ?? 1000), error, agentId:input.config.agentId, cwd:input.cwd});
        }
        throw error;
      }).finally(() => {
        if (!owned.completed) {
          this.active--;
          if (this.flights.get(key) === owned) this.flights.delete(key);
          this.log('inspection.released',{refresh_id:owned.id});
        }
      });
    }
    const shared = flight;
    const waitForRelease = shared.abort.signal.aborted;
    this.log(waitForRelease ? 'inspection.await_release' : 'inspection.join',
      {request_id:input.requestId,refresh_id:shared.id,agent_id:input.config.agentId});
    return new Promise((resolve, reject) => {
      shared.waiters++;
      let done = false;
      const finish = (error?: unknown, value?: unknown) => {
        if (done) return;
        done = true;
        signal?.removeEventListener('abort', abort);
        shared.waiters--;
        if (!shared.completed && shared.waiters === 0) shared.abort.abort(cancelled());
        if (error) reject(error); else resolve(value);
      };
      const abort = () => finish(cancelled());
      signal?.addEventListener('abort', abort, {once:true});
      if (waitForRelease) {
        // The cancelled worker still owns its process slot until cleanup settles.
        const retry = () => {
          if (done) return;
          if (shared.generation !== this.generation) finish(cancelled());
          else finish(undefined, this.inspect(input, signal));
        };
        shared.result.then(retry, retry);
      } else {
        shared.result.then(value => finish(shared.generation === this.generation ? undefined : cancelled(), value), error => finish(error));
      }
      if (signal?.aborted) abort();
    });
  }

  /** Fence new joins and all old completions after a real model/plugin/skill change. */
  invalidate(scope?: InvalidateScope): void {
    const matches = (entry: { agentId: string; cwd: string }) => {
      if (!scope?.agentId && !scope?.workspace) return true;
      if (scope.agentId && entry.agentId === scope.agentId) return true;
      if (scope.workspace && entry.cwd === scope.workspace) return true;
      return false;
    };
    if (!scope?.agentId && !scope?.workspace) {
      this.generation++;
      this.failures.clear();
      for (const flight of this.flights.values()) flight.abort.abort(cancelled());
      this.evictIdleResident('invalidate');
      return;
    }
    for (const [id, failure] of this.failures) {
      if (matches(failure)) this.failures.delete(id);
    }
    for (const flight of this.flights.values()) {
      if (matches(flight)) flight.abort.abort(cancelled());
    }
  }

  private scheduleSlotRelease(slot: WorkerSlot, trace: Record<string, unknown>, immediate: boolean) {
    const bgRelease = this.release(slot, trace, immediate)
      .then(() => {
        this.log('cleanup.done', trace);
      })
      .catch(() => {
        // cleanupError is recorded by release() and recovered before the next inspection.
      })
      .finally(() => {
        this.pendingReleases.delete(bgRelease);
        this.log('inspection.released', {refresh_id: slot.id});
      });
    this.pendingReleases.add(bgRelease);
  }

  private evictIdleResident(reason: string): void {
    const current = this.resident;
    if (!current || current.busy) return;
    if (current.idleTimer) clearTimeout(current.idleTimer);
    current.idleTimer = undefined;
    this.resident = undefined;
    this.scheduleSlotRelease(current.slot, {refresh_id: current.slot.id, resident_evict: reason}, true);
  }

  private armResidentIdleTimer(entry: ResidentWorker): void {
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    const idleMs = this.options.residentIdleMs ?? DEFAULT_RESIDENT_IDLE_MS;
    if (!Number.isFinite(idleMs) || idleMs <= 0) return;
    entry.idleTimer = setTimeout(() => {
      if (this.resident === entry && !entry.busy) this.evictIdleResident('idle');
    }, idleMs);
    entry.idleTimer.unref();
  }

  private promoteResidentWorker(slot: WorkerSlot, envKey: string): void {
    const entry: ResidentWorker = {slot, key: envKey, busy: false};
    this.resident = entry;
    this.armResidentIdleTimer(entry);
    const worker = slot.worker;
    if (worker) {
      void worker.exited.then(
        () => { if (this.resident === entry && !entry.busy) this.evictIdleResident('exited'); },
        () => { if (this.resident === entry && !entry.busy) this.evictIdleResident('exited'); },
      );
    }
  }

  /** Cancel and reclaim all owned workers before releasing the node's lock. */
  async close(): Promise<void> {
    this.closed = true;
    this.invalidate();
    await Promise.allSettled([...this.pendingReleases, ...[...this.flights.values()].map(flight => flight.result)]);
    if (this.pendingReleases.size) {
      await Promise.allSettled([...this.pendingReleases]);
    }
  }

  /** Bounded process metrics suitable for diagnostics without per-request labels. */
  metrics() {
    return {preview_active:this.active, preview_orphan_total:this.orphanTotal,
      catalog_refresh_total:{...this.totals}, catalog_refresh_duration_ms:{...this.duration, buckets:[...this.duration.buckets]}};
  }

  private log(event: string, fields: Record<string, unknown> = {}) {
    this.options.onLog?.(`${JSON.stringify({component:'node.configuration-inspector',event,...fields,...this.metrics()})}\n`);
  }

  private async launch(slot: WorkerSlot, options: Omit<InspectionWorkerOptions,'id'>,
    cwd: string | undefined, patch: unknown[], check: () => void): Promise<void> {
    await this.initialize(); check();
    slot.home = await mkdtemp(join(this.options.root, `inspection-${slot.id}-`));
    this.activeHomes.add(slot.home);
    await prepareProfile(slot.home, patch); check();
    slot.worker = new RuntimeClient({home:slot.home,cwd:cwd ?? slot.home,env:this.options.env,onLog:this.options.onLog,
      inspectionWorker:{...options,id:slot.id}});
    // If spawn failed asynchronously before assigning a PID, surface the spawn error without
    // writing an unrecoverable PID-less inspection.json lease file.
    if (typeof slot.worker.process.pid !== 'number') {
      await slot.worker.exited;
      throw new Error('Configuration inspection worker exited without a process ID');
    }
    // Flush identity before sending any operation that can mount user plugins.
    writeFileSync(join(slot.home,'inspection.json'),JSON.stringify({id:slot.id,pid:slot.worker.process.pid}),{mode:0o600});
  }

  private async release(slot: WorkerSlot, trace: Record<string,unknown>, immediate = false): Promise<void> {
    let stage = 'terminate';
    try {
      if (slot.worker) await terminateWorker(slot.worker, immediate);
      stage = 'remove-directory';
      if (slot.home) await rm(slot.home, WINDOWS_RM_RETRY_OPTIONS);
    } catch (error) {
      const cause = error as NodeJS.ErrnoException & {signal?:NodeJS.Signals;killed?:boolean};
      this.log('cleanup.error', {...trace,inspection_home:slot.home,worker_pid:slot.worker?.process.pid,stage,
        code:cause.code,signal:cause.signal,killed:cause.killed});
      throw this.cleanupError = cleanupFailed();
    } finally {
      if (slot.home) this.activeHomes.delete(slot.home);
    }
  }

  private recordOutcome(outcome: 'current' | 'timeout' | 'cancelled' | 'error', elapsed: number, trace: Record<string, unknown>, activeOverride?: number) {
    this.totals[outcome]++;
    this.duration.count++; this.duration.sum += elapsed;
    for (const [i, limit] of [500,1000,3000,5000,Infinity].entries()) if (elapsed <= limit) this.duration.buckets[i]!++;
    this.log('inspection.done', {...trace, result: outcome, elapsed_ms: elapsed, ...(activeOverride !== undefined ? {preview_active: activeOverride} : {})});
  }

  private async runResidentPreview(
    resident: ResidentWorker,
    flight: Flight,
    key: string,
    input: ConfigurationInspection,
    budgets: ReturnType<typeof inspectionTimeouts>,
    started: number,
    trace: Record<string, unknown>,
  ): Promise<{ fallback: true } | { fallback: false; value: unknown }> {
    const worker = resident.slot.worker;
    if (!isResidentWorkerAlive(worker)) {
      if (this.resident === resident) this.resident = undefined;
      if (resident.idleTimer) clearTimeout(resident.idleTimer);
      resident.idleTimer = undefined;
      try {
        await this.release(resident.slot, {...trace, resident_evict: 'unhealthy'}, true);
      } catch (releaseErr) {
        this.recordOutcome('error', Date.now() - started, trace, this.active - 1);
        throw releaseErr;
      }
      return {fallback: true};
    }
    resident.busy = true;
    if (resident.idleTimer) clearTimeout(resident.idleTimer);
    resident.idleTimer = undefined;

    const residentMs = this.options.residentTimeoutMs ?? budgets.residentMs;
    const budget = phaseBudget({kind:'resident', residentDeadline:Date.now() + residentMs});
    const deadline = Math.min(input.deadlineAt ?? Infinity, budget.expiresAt);
    let timeoutReason: PhaseBudget['reason'] | 'request_deadline' | undefined;
    const expire = () => {
      timeoutReason = input.deadlineAt !== undefined && input.deadlineAt < started + residentMs ? 'request_deadline' : budget.reason;
      flight.abort.abort(new InspectionError('catalog_timeout', 'Resident capability inspection deadline exceeded'));
    };
    const signal = flight.abort.signal;
    if (!signal.aborted && Date.now() >= deadline) expire();
    if (signal.aborted) {
      resident.busy = false;
      if (this.resident === resident && isResidentWorkerAlive(worker)) this.armResidentIdleTimer(resident);
      const failure = signal.reason instanceof InspectionError ? signal.reason : cancelled();
      const outcome = failure.code === 'catalog_timeout' ? 'timeout' : failure.code === 'catalog_cancelled' ? 'cancelled' : 'error';
      this.recordOutcome(outcome, Date.now() - started, trace, this.active - 1);
      throw failure;
    }
    const timer = setTimeout(expire, Math.max(0, deadline - Date.now()));
    const abort = () => worker.rpc.notify('configuration.cancel', {});
    signal.addEventListener('abort', abort, {once: true});
    this.log('inspection.start', {...trace, worker_pid: worker.process.pid, remaining_ms: deadline - Date.now(), startup_ms: 0, prewarmed: true, resident: true});
    try {
      const operation = worker.rpc.request('configuration.preview', {
        config: input.config,
        cwd: input.cwd,
      });
      let rejectAbort: () => void;
      const aborted = new Promise<never>((_resolve, reject) => {
        rejectAbort = () => reject(signal.reason);
        signal.addEventListener('abort', rejectAbort, {once: true});
        if (signal.aborted) rejectAbort();
      });
      let result: unknown;
      try {
        result = await Promise.race([operation, aborted]);
      } finally {
        signal.removeEventListener('abort', rejectAbort!);
      }
      if (!signal.aborted && Date.now() >= deadline) expire();
      signal.throwIfAborted();
      if (flight.generation !== this.generation || this.closed) throw cancelled();
      resident.busy = false;
      if (this.resident === resident && isResidentWorkerAlive(worker)) {
        this.armResidentIdleTimer(resident);
      } else {
        if (this.resident === resident) this.resident = undefined;
        this.scheduleSlotRelease(resident.slot, {...trace, operation_result: 'current'}, true);
      }
      flight.completed = true;
      this.active--;
      if (this.flights.get(key) === flight) this.flights.delete(key);
      this.recordOutcome('current', Date.now() - started, trace, this.active);
      return {fallback: false, value: result};
    } catch (error) {
      resident.busy = false;
      // Deterministic capability validation rejections leave the resident worker clean and reusable.
      if (!signal.aborted && !this.closed && flight.generation === this.generation && isDeterministicRpcRejection(error) && isResidentWorkerAlive(worker)) {
        if (this.resident === resident) this.armResidentIdleTimer(resident);
        const failure = new InspectionError('catalog_failed', 'Capability inspection failed');
        this.log('inspection.operation_failed', {...trace, stage: 'preview', code: failure.code, resident: true, elapsed_ms: Date.now() - started});
        this.recordOutcome('error', Date.now() - started, trace, this.active - 1);
        throw failure;
      }
      if (this.resident === resident) this.resident = undefined;
      const failure = error instanceof InspectionError ? error : new InspectionError('catalog_failed', 'Capability inspection failed');
      const disconnected = !signal.aborted && !this.closed && flight.generation === this.generation && !isResidentWorkerAlive(worker);
      this.log('inspection.operation_failed', {
        ...trace,
        stage: 'preview',
        code: failure.code,
        resident: true,
        cause_code: (error as NodeJS.ErrnoException | undefined)?.code,
        rpc_disconnect: worker.rpcDisconnect,
        timeout_reason: timeoutReason,
        elapsed_ms: Date.now() - started,
      });
      let finalFailure = failure;
      try {
        await this.release(resident.slot, {...trace, operation_result: failure.code, resident_evict: disconnected ? 'unhealthy' : failure.code}, false);
        this.log('cleanup.done', {...trace, elapsed_ms: Date.now() - started});
      } catch (releaseErr) {
        finalFailure = releaseErr as InspectionError;
      }
      if (finalFailure === failure && disconnected && (input.deadlineAt === undefined || Date.now() < input.deadlineAt)) {
        this.log('inspection.resident_fallback', {...trace, reason: 'resident_unhealthy'});
        return {fallback: true};
      }
      const outcome = finalFailure.code === 'catalog_timeout' ? 'timeout' : finalFailure.code === 'catalog_cancelled' ? 'cancelled' : 'error';
      this.recordOutcome(outcome, Date.now() - started, trace, this.active - 1);
      throw finalFailure;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }
  }

  private async run(flight: Flight, key: string, input: ConfigurationInspection, fresh: boolean): Promise<unknown> {
    const started = Date.now();
    const budgets = inspectionTimeouts(process.platform === 'win32',input.nodeCatalog);
    const trace = {request_id:input.requestId,refresh_id:flight.id,agent_id:input.config.agentId};
    const residentEligible = await isResidentPreviewEligible(input);
    const residentEnvKey = residentEligible
      ? createHash('sha256').update(JSON.stringify([flight.generation, input.providers, input.packageManager])).digest('hex')
      : undefined;
    if (residentEligible && residentEnvKey && this.resident && !this.resident.busy) {
      if (this.resident.key === residentEnvKey) {
        const hit = await this.runResidentPreview(this.resident, flight, key, input, budgets, started, trace);
        if (!hit.fallback) return hit.value;
      } else {
        const stale = this.resident;
        if (stale.idleTimer) clearTimeout(stale.idleTimer);
        stale.idleTimer = undefined;
        this.resident = undefined;
        try {
          await this.release(stale.slot, {...trace, resident_evict: 'config_changed'}, true);
        } catch (releaseErr) {
          this.recordOutcome('error', Date.now() - started, trace, this.active - 1);
          throw releaseErr;
        }
      }
    }

    const workerMs = this.options.timeoutMs ?? budgets.workerMs;
    const startupBudget = this.options.startupTimeoutMs ?? budgets.startupMs;
    const startupMs = startupBudget && installedProfile(input) ? startupBudget : 0;
    const executionMs = startupMs ? this.options.managedTimeoutMs ?? budgets.managedWorkerMs : workerMs;
    const startupDeadline = started + startupMs;
    const startupIdleMs = this.options.startupIdleMs ?? defaultStartupIdleMs(process.platform === 'win32', budgets.workerMs);
    const deadline = Math.min(input.deadlineAt ?? Infinity, started + startupMs + executionMs);
    let timeoutReason: PhaseBudget['reason'] | 'request_deadline' | undefined;
    let budget: PhaseBudget, expiresAt: number, modules = 0;
    const expire = () => {
      timeoutReason = budget.expiresAt > deadline ? 'request_deadline' : budget.reason;
      flight.abort.abort(new InspectionError('catalog_timeout', 'Capability inspection deadline exceeded'));
    };
    const armDeadline = (phase: InspectionPhase) => {
      budget = phaseBudget(phase);
      expiresAt = Math.min(deadline, budget.expiresAt);
      return setTimeout(expire, Math.max(0, expiresAt-Date.now()));
    };
    const armStartup = () => armDeadline({kind:'startup', startupDeadline, idleAt:Date.now()+startupIdleMs});
    let timer = startupMs ? armStartup() : armDeadline({kind:'worker', workerDeadline:started+workerMs});
    const signal = flight.abort.signal;
    const checkDeadline = () => {
      if (!signal.aborted && Date.now() >= expiresAt) expire();
      signal.throwIfAborted();
    };
    const slot: WorkerSlot = {id:flight.id};
    const canPromoteResident = Boolean(residentEligible && residentEnvKey && !this.resident);
    let worker: RuntimeClient | undefined;
    let result: unknown;
    let failure: InspectionError | undefined;
    let stage: 'recovery' | 'startup' | 'initialize' | ConfigurationInspection['method'] = 'recovery';
    const abort = () => worker?.rpc.notify('configuration.cancel', {});
    signal.addEventListener('abort', abort, {once:true});
    try {
      await this.launch(slot, {deadlineAt:canPromoteResident ? undefined : deadline,requestId:input.requestId,startupProgress:!!startupMs},
        canPromoteResident ? undefined : input.cwd,input.profilePatch ?? [],checkDeadline);
      checkDeadline();
      worker = slot.worker!;
      stage = startupMs ? 'startup' : 'initialize';
      this.log('inspection.start', {...trace,worker_pid:worker.process.pid,remaining_ms:deadline-Date.now(),startup_ms:startupMs,...(startupMs ? {startup_idle_ms:startupIdleMs} : {}),prewarmed:false,resident:false});
      const operation = (async () => {
        if (startupMs) {
          const unsubscribe = worker!.rpc.onNotification((method,value) => {
            if (method !== 'configuration.startup.progress' || value.modules <= modules || signal.aborted || Date.now() >= expiresAt) return;
            modules = value.modules;
            clearTimeout(timer);
            timer = armStartup();
          });
          let health: {modules?:number};
          try { health = await worker!.rpc.request('runtime.health', {}) as typeof health; }
          finally { unsubscribe(); }
          checkDeadline();
          if (typeof health.modules === 'number' && Number.isSafeInteger(health.modules)) modules = Math.max(modules,health.modules);
          this.log('inspection.loaded', {...trace,modules,elapsed_ms:Date.now()-started});
          stage = 'initialize';
          clearTimeout(timer);
          timer = armDeadline({kind:'initialize', startupDeadline});
        }
        await worker!.rpc.request('initialize', {protocol:1, agents:[], bindings:[], providers:input.providers, packageManager:input.packageManager});
        checkDeadline();
        if (startupMs) {
          clearTimeout(timer);
          timer = armDeadline({kind:'worker', workerDeadline:Date.now()+executionMs});
          worker!.rpc.handle('configuration.inspection.owner_plugin', () => {
            checkDeadline();
            clearTimeout(timer);
            timer = armDeadline({kind:'owner_plugin', workerDeadline:expiresAt, pluginDeadline:Date.now()+workerMs});
            this.log('inspection.owner_plugin', {...trace,remaining_ms:expiresAt-Date.now()});
            return {};
          });
          this.log('inspection.ready', {...trace,modules,elapsed_ms:Date.now()-started});
        }
        stage = input.method;
        return worker!.rpc.request(`configuration.${input.method}`, {
          config:input.config,cwd:input.cwd,freshDefaultWorkspace:fresh || undefined,
          ...(input.method === 'catalog' && input.validationOnly ? {validationOnly:true} : {}),
        });
      })();
      let rejectAbort: () => void;
      const aborted = new Promise<never>((_resolve, reject) => {
        rejectAbort = () => reject(signal.reason);
        signal.addEventListener('abort', rejectAbort, {once:true});
        if (signal.aborted) rejectAbort();
      });
      try {result = await Promise.race([operation, aborted]);}
      finally {signal.removeEventListener('abort', rejectAbort!);}
      checkDeadline();
      if (flight.generation !== this.generation) throw cancelled();
    } catch (error) {
      failure = error instanceof InspectionError ? error : new InspectionError('catalog_failed', 'Capability inspection failed');
      this.log('inspection.operation_failed', {...trace,stage,code:failure.code,
        cause_code:(error as NodeJS.ErrnoException | undefined)?.code,rpc_disconnect:worker?.rpcDisconnect,
        ...(startupMs ? {modules} : {}),timeout_reason:timeoutReason,elapsed_ms:Date.now()-started});
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
    }

    if (!failure) {
      flight.completed = true;
      this.active--;
      if (this.flights.get(key) === flight) this.flights.delete(key);
      const elapsed = Date.now() - started;
      this.recordOutcome('current', elapsed, trace, this.active);
      if (canPromoteResident && residentEnvKey && !this.closed && !this.resident && flight.generation === this.generation && isResidentWorkerAlive(worker)) {
        this.promoteResidentWorker(slot, residentEnvKey);
      } else {
        this.scheduleSlotRelease(slot, {...trace, operation_result: 'current'}, true);
      }
      return result;
    }

    try {
      await this.release(slot, {...trace, operation_result: failure.code}, false);
      this.log('cleanup.done', {...trace, elapsed_ms: Date.now() - started});
    } catch (error) {
      failure = error as InspectionError;
    }
    const elapsed = Date.now() - started;
    const outcome = failure instanceof InspectionError && failure.code === 'catalog_timeout' ? 'timeout'
      : failure instanceof InspectionError && failure.code === 'catalog_cancelled' ? 'cancelled' : 'error';
    this.recordOutcome(outcome, elapsed, trace, this.active - 1);
    throw failure;
  }

  private async recover(): Promise<void> {
    await mkdir(this.options.root, {recursive:true,mode:0o700});
    for (const entry of await readdir(this.options.root, {withFileTypes:true})) {
      if (!entry.isDirectory() || !/^inspection-[0-9a-f-]{36}-[A-Za-z0-9]+$/.test(entry.name)) continue;
      const home = join(this.options.root, entry.name);
      if (this.activeHomes.has(home)) continue;
      try {
        const path = join(home,'inspection.json');
        let rawLease: string;
        try {
          rawLease = await readFile(path, 'utf8');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            // Node crashed during prepareProfile before spawning a worker and writing its lease.
            await rm(home, WINDOWS_RM_RETRY_OPTIONS);
            this.orphanTotal++;
            this.log('orphan.reclaimed', {
              refresh_id: entry.name.slice('inspection-'.length, 'inspection-'.length + 36),
              reason: 'missing_lease',
            });
            continue;
          }
          throw error;
        }
        const lease = JSON.parse(rawLease) as {id:string;pid:number};
        if (typeof lease.id !== 'string' || lease.id.length !== 36 || !entry.name.startsWith(`inspection-${lease.id}-`) || !Number.isSafeInteger(lease.pid) || lease.pid<=0) throw cleanupFailed();
        const file = await lstat(path);
        if (!file.isFile()) throw cleanupFailed();
        const info = await processInfo(lease.pid);
        if (info) {
          const marked = info.command.split(/\s+/).includes(`--nano-inspection-id=${lease.id}`);
          // Even legacy leases are written after spawn. A newer reused PID cannot
          // own this lease. Never signal it, and retain contradictory identities.
          const start = info.startMs;
          if (start !== undefined && Number.isSafeInteger(start) && start > Math.max(file.birthtimeMs,file.mtimeMs)) {
            // A plugin child may outlive its parent and still use the inspection home.
            if (marked || !Array.isArray(info.children) ||
              info.children.some(child => !Number.isSafeInteger(child) || child <= start)) throw cleanupFailed();
          } else {
            if (!marked) throw cleanupFailed();
            await stopInspectionGroup(lease.pid, false);
            await waitForGroupExit(lease.pid);
          }
        } else if (await groupAlive(lease.pid)) {
          // Without the marked leader we cannot prove a surviving group's identity.
          // Retain its lease/home and refuse inspections instead of deleting live state.
          throw cleanupFailed();
        }
        await rm(home, WINDOWS_RM_RETRY_OPTIONS);
        this.orphanTotal++;
        this.log('orphan.reclaimed', {refresh_id:lease.id});
      } catch {
        this.log('cleanup.error', {inspection_home:home});
        throw this.cleanupError = cleanupFailed();
      }
    }
  }
}

function killGroup(pid: number, signal: NodeJS.Signals) {
  try {process.kill(-pid, signal);}
  catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;}
}
async function terminateWorker(worker: RuntimeClient, immediate = false): Promise<void> {
  if (!worker.process.pid) {await worker.exited.catch(() => {});return;}
  if (process.platform === 'win32' && (worker.process.exitCode !== null || worker.process.signalCode !== null)) {
    // A live process at this PID would now be a different owner.
    if (await groupAlive(worker.process.pid)) throw cleanupFailed();
    return;
  }
  await stopInspectionGroup(worker.process.pid, immediate);
  if (!await Promise.race([worker.exited.then(()=>true), delay(500).then(()=>false)])) throw cleanupFailed();
  await waitForGroupExit(worker.process.pid);
}

async function stopInspectionGroup(pid: number, immediate = false): Promise<void> {
  if (process.platform === 'win32') {
    // Windows has no POSIX process groups. Terminate descendants while the
    // inspection leader still identifies its tree.
    try { await terminateRuntimeTree(pid, inspectionTimeouts(true).cleanupMs); }
    catch (error) { if (await groupAlive(pid)) throw error; }
    return;
  }
  // On cancel/timeout paths, give configuration.cancel a chance to run before
  // SIGKILL. On already-completed success paths no cancel was sent, so stop immediately.
  if (!immediate) await delay(150);
  killGroup(pid, 'SIGKILL');
}
async function groupAlive(pid: number): Promise<boolean> {
  if (process.platform === 'win32') {
    try { process.kill(pid, 0); return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false; throw error; }
  }
  const {stdout} = await execute('ps', ['-eo','pgid=,stat='], {timeout:1000});
  return stdout.split('\n').some(line => {
    const [group,state] = line.trim().split(/\s+/);
    return Number(group) === pid && !!state && !state.startsWith('Z');
  });
}
async function waitForGroupExit(pid: number): Promise<void> {
  for (let attempt=0;attempt<10;attempt++) {
    if (!await groupAlive(pid)) return;
    await delay(50);
  }
  throw cleanupFailed();
}
async function otherGroupMemberAlive(pgid: number): Promise<boolean> {
  const { stdout } = await execute('ps', ['-eo', 'pgid=,pid=,stat='], { timeout: 1000 });
  return stdout.split('\n').some(line => {
    const [group, procPid, state] = line.trim().split(/\s+/);
    return Number(group) === pgid && Number(procPid) !== pgid && !!state && !state.startsWith('Z');
  });
}

async function processInfo(pid: number): Promise<{command:string;startMs?:number;children?:number[]} | undefined> {
  if (process.platform === 'win32') {
    // Recovery must verify the inspection ID before acting on a reused PID.
    const candidate = join(
      process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    );
    const powershell = existsSync(candidate) ? candidate : 'powershell.exe';
    const {stdout} = await execute(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      `$ErrorActionPreference='Stop'
       $p = $null
       $children = @()
       foreach ($item in (Get-CimInstance Win32_Process -Filter 'ProcessId=${pid} OR ParentProcessId=${pid}')) {
         $start = if ($item.CreationDate) { ([DateTimeOffset]$item.CreationDate).ToUnixTimeMilliseconds() } else { 0 }
         if ($item.ProcessId -eq ${pid}) { $p = $item; $birth = $start }
         else { $children += $start }
       }
       @{command=$p.CommandLine; startMs=$birth; children=$children} | ConvertTo-Json -Compress`],
      {timeout:10000, windowsHide:true});
    const info = JSON.parse(stdout) as { command?: unknown; startMs?: unknown; children?: unknown };
    const command = typeof info.command === 'string' ? info.command.trim() : '';
    const startMs = typeof info.startMs === 'number' && Number.isSafeInteger(info.startMs) && info.startMs > 0 ? info.startMs : undefined;
    const children = Array.isArray(info.children) ? (info.children as number[]) : undefined;
    if (command) return { command, startMs, children };
    // Privileged/system processes reusing a PID expose CreationDate even when CommandLine is $null.
    if (startMs !== undefined) return { command: '', startMs, children };
    if (!Array.isArray(info.children) || info.children.length) throw cleanupFailed();
    if (await groupAlive(pid)) throw cleanupFailed();
    return;
  }
  try {
    const {stdout} = await execute('ps', ['-p',String(pid),'-o','stat=,lstart=,args='], {
      timeout:1000, env: { ...process.env, LC_ALL: 'C' },
    });
    const text = stdout.trim();
    if (!text || text.startsWith('Z')) return undefined;
    const match = /^(\S+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s*(.*)$/.exec(text);
    if (!match) return { command: text };
    const [, state, lstart, args] = match;
    if (!state || state.startsWith('Z')) return undefined;
    const parsedStart = Date.parse(lstart!);
    if (!Number.isSafeInteger(parsedStart) || parsedStart <= 0) return { command: args || text };
    const survivingChild = await otherGroupMemberAlive(pid);
    return { command: args || '', startMs: parsedStart, children: survivingChild ? [0] : [] };
  } catch (error) {if ((error as {code?:number}).code === 1) return;throw error;}
}
