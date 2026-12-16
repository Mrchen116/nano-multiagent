/** Own disposable native inspections independently of conversation runtimes. */
import {inspectionTimeouts} from '@nano/product-contracts';
import {createHash, randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {lstat, mkdir, mkdtemp, readdir, readFile, rm} from 'node:fs/promises';
import {dirname, isAbsolute, join, relative, resolve} from 'node:path';
import {isDeepStrictEqual, promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {load as loadYaml} from 'js-yaml';
import type {ProfilePnpmInvocation} from '@deepseek-ai/dsh-app-boot';
import {resolveAgentHome} from './agent-home.js';
import type {AgentConfiguration} from './index.js';
import {prepareProfile, RuntimeClient, standardProfilePatch, type InspectionWorkerOptions} from './client.js';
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
  maxWorkers?: number;
  spareIdleMs?: number;
  retryMs?: number;
}
interface WorkerSlot {
  id: string;
  home?: string;
  worker?: RuntimeClient;
}
interface Spare {
  slot: WorkerSlot;
  launched: Promise<void>;
  expiry?: NodeJS.Timeout;
  releasing?: Promise<void>;
}
interface Flight {
  id: string;
  generation: number;
  agentId: string;
  cwd: string;
  abort: AbortController;
  waiters: number;
  result: Promise<unknown>;
}
export interface InvalidateScope {
  agentId?: string;
  workspace?: string;
}
const AGENT_CONTEXT_BUNDLE = 'dsh-agent-context';
const STANDARD_PLUGIN_DIR_ENTRIES = new Set([
  'package.json',
  'cordis.patch.yml',
  'pnpm-workspace.yaml',
  'runtime.json',
  'nano-tool-owners.json',
]);
const cancelled = () => new InspectionError('catalog_cancelled', 'Capability inspection was superseded or cancelled');
const cleanupFailed = () => new InspectionError('catalog_cleanup_failed', 'Temporary inspection cleanup could not be confirmed');

function installedProfile(input: ConfigurationInspection): boolean {
  if (input.profilePatch === undefined || (Array.isArray(input.profilePatch) && input.profilePatch.length === 0)) return true;
  // Reverse RPCs carry the active partition's parsed YAML, including its model settings.
  const providerPatch = input.providers ? [{id:'llm-pi-ai',config:{providers:input.providers}}] : [];
  return [false,true].some(agentDeletion => isDeepStrictEqual(input.profilePatch, standardProfilePatch(providerPatch, agentDeletion)));
}

async function hasNoConfiguredExtensions(extensions: AgentConfiguration['extensions']): Promise<boolean> {
  for (const manifest of Object.values(extensions ?? {})) {
    if (!manifest) continue;
    // Only the cold CLI has the native cwd needed to resolve relative owner paths.
    if (!isAbsolute(manifest)) return false;
    try { await lstat(manifest); return false; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false; }
  }
  return true;
}

/** Check that agentHome/plugins has no custom Cordis plugins beyond the shipped agentContextBundle. */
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
    } catch { return false; }
  }
  if (entries.includes('pnpm-workspace.yaml')) {
    try {
      const parsed = loadYaml(await readFile(join(dir, 'pnpm-workspace.yaml'), 'utf8')) as { packages?: unknown } | null | undefined;
      if (parsed && parsed.packages !== undefined) {
        if (!Array.isArray(parsed.packages) || parsed.packages.some(item => item !== '.')) return false;
      }
    } catch { return false; }
  }
  if (entries.includes('runtime.json')) {
    try {
      const parsed = JSON.parse(await readFile(join(dir, 'runtime.json'), 'utf8')) as unknown;
      if (!Array.isArray(parsed) || parsed.length > 0) return false;
    } catch { return false; }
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
    } catch { return false; }
  }
  return true;
}

/** Collect directories from cwd up to workspace (inclusive) for layered .env* scanning. */
function envScanDirectories(cwd: string, workspace?: string): string[] {
  const dirs = new Set<string>([resolve(cwd)]);
  if (!workspace) return [...dirs];
  const root = resolve(workspace);
  dirs.add(root);
  const rel = relative(root, resolve(cwd));
  if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
    let current = resolve(cwd);
    while (current !== root) {
      dirs.add(current);
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return [...dirs];
}

/** Check whether a workspace can safely reuse a prewarmed macOS spare worker.
 * Owner plugins (all three extension scopes and agentHome/plugins) and .env* files
 * require native CLI startup in the target cwd so profileContext.cwd and layered .env match.
 */
async function canUsePrewarmedSpare(input: ConfigurationInspection): Promise<boolean> {
  if (process.platform !== 'darwin' || input.method !== 'catalog' || !installedProfile(input)) return false;
  try {
    for (const dir of envScanDirectories(input.cwd, input.config.workspace)) {
      const dirEntries = await readdir(dir);
      if (dirEntries.some(name => /^\.env(?:\.|$)/.test(name))) return false;
    }
    if (!await hasNoConfiguredExtensions(input.config.extensions)) return false;
    if (!await hasNoCustomAgentPlugins(input.config, input.cwd)) return false;
    return true;
  } catch { return false; }
}

/** Take one filesystem snapshot for both worker admission and the synthetic catalog.
 * Owner plugins and project .env files need the official CLI launched in that workspace.
 */
async function shippedCreationCatalog(input: ConfigurationInspection): Promise<boolean> {
  try {
    if ((await readdir(input.cwd)).length) return false;
    return await hasNoConfiguredExtensions(input.config.extensions);
  } catch { return false; }
}

/** A bounded native process owner, with one flight per generation and candidate.
 *
 * Node shares this owner across partitions. Each worker owns an entire temporary
 * home, so unknown plugin initialization/teardown can be killed without touching
 * conversation processes or depending on private Session storage formats.
 */
export class ConfigurationInspector {
  private readonly flights = new Map<string, Flight>();
  private readonly failures = new Map<string, {until: number; error: Error; agentId: string; cwd: string}>();
  private generation = 0;
  private closed = false;
  private startup?: Promise<void>;
  private cleanupError?: Error;
  private active = 0;
  private spare?: Spare;
  private prewarmEnabled = false;
  private orphanTotal = 0;
  private readonly totals = {current:0, timeout:0, error:0, cancelled:0};
  private readonly duration = {count:0, sum:0, buckets:[0,0,0,0,0]};
  constructor(private readonly options: Options) {}

  /** Recover only this node's marked inspections while its Gateway lock is held. */
  initialize(): Promise<void> {
    return this.startup ??= this.recover();
  }

  /** Start at most one uninitialized standard-profile worker for the next creation. */
  prewarm(): void {
    // Launch hooks change the profile bootstrap itself and must run with their real environment.
    if (process.platform !== 'darwin' || (this.options.env?.NODE_OPTIONS ?? process.env.NODE_OPTIONS)
      || this.closed || this.cleanupError || this.spare || this.active >= (this.options.maxWorkers ?? 2)) return;
    this.prewarmEnabled = true;
    const slot: WorkerSlot = {id:randomUUID()};
    const spare: Spare = {slot,launched:Promise.resolve()};
    this.spare = spare;
    spare.launched = this.launch(slot, {startupProgress:true}, undefined, [], () => {
      if (spare.releasing) throw cancelled();
    });
    spare.expiry = setTimeout(() => {void this.retireSpare(spare);}, this.options.spareIdleMs ?? 120_000).unref();
    void spare.launched.then(async () => {
      if (this.spare !== spare || spare.releasing) return;
      const worker = slot.worker!;
      void worker.exited.then(() => this.retireSpare(spare), () => this.retireSpare(spare));
      await worker.rpc.request('runtime.health', {});
      if (this.spare === spare && !spare.releasing) this.log('spare.ready', {refresh_id:slot.id,worker_pid:worker.process.pid});
    }).catch(() => this.retireSpare(spare));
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
    if (input.method === 'catalog' && installedProfile(input)) {
      const generation = this.generation;
      const checkFresh = Boolean(input.freshDefaultWorkspace && input.config.workspace === input.cwd);
      return Promise.all([
        checkFresh ? shippedCreationCatalog(input) : Promise.resolve(false),
        canUsePrewarmedSpare(input),
      ]).then(([fresh, spareEligible]) => {
        if (generation !== this.generation) throw cancelled();
        return this.inspectCandidate(input, signal, fresh, spareEligible);
      });
    }
    return this.inspectCandidate(input, signal, false, false);
  }

  private inspectCandidate(input: ConfigurationInspection, signal: AbortSignal | undefined, fresh: boolean, spareEligible: boolean): Promise<unknown> {
    if (this.closed || signal?.aborted) return Promise.reject(cancelled());
    if (this.cleanupError && this.active) return Promise.reject(this.cleanupError);
    const key = createHash('sha256').update(JSON.stringify([this.generation, input.method, input.config, input.cwd,
      input.providers, input.packageManager, input.profilePatch, fresh, !!input.nodeCatalog, !!input.validationOnly])).digest('hex');
    const now = Date.now();
    for (const [id, failure] of this.failures) if (failure.until <= now) this.failures.delete(id);
    const failed = this.failures.get(key);
    if (failed) return Promise.reject(failed.error);
    let flight = this.flights.get(key);
    if (!flight) {
      let released: Promise<void> | undefined;
      if (this.cleanupError) {
        // Recovery scans this root. Return its idle lease first so recovery never races its owner.
        if (this.spare) released = this.retireSpare(this.spare);
        this.startup = undefined;
        this.cleanupError = undefined;
      }
      if (this.active >= (this.options.maxWorkers ?? 2)) return Promise.reject(new InspectionError('catalog_busy', 'Capability inspections are busy; retry shortly'));
      const spare = this.spare;
      const taken = (fresh || spareEligible) && spare && !spare.releasing ? spare : undefined;
      if (taken) {
        clearTimeout(taken.expiry);
        this.spare = undefined;
      } else if (spare && this.active + 1 >= (this.options.maxWorkers ?? 2)) {
        // Reserve this slot for the real request, including the time to remove the spare.
        released = this.retireSpare(spare);
      }
      flight = {id:taken?.slot.id ?? randomUUID(), generation:this.generation, agentId:input.config.agentId, cwd:input.cwd, abort:new AbortController(), waiters:0, result:Promise.resolve()};
      const owned = flight;
      this.active++;
      this.flights.set(key, owned);
      owned.result = this.run(owned, input, fresh, taken, released).catch(error => {
        if (!(error instanceof InspectionError && error.code === 'catalog_cancelled')) {
          this.failures.set(key, {until:Date.now() + (this.options.retryMs ?? 1000), error, agentId:input.config.agentId, cwd:input.cwd});
        }
        throw error;
      }).finally(() => {
        this.active--;
        if (this.flights.get(key) === owned) this.flights.delete(key);
        this.log('inspection.released',{refresh_id:owned.id});
        if ((fresh || (spareEligible && (taken || this.prewarmEnabled))) && owned.generation === this.generation && !owned.abort.signal.aborted) this.prewarm();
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
        if (shared.waiters === 0) shared.abort.abort(cancelled());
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
      if (this.spare) void this.retireSpare(this.spare);
      this.failures.clear();
      for (const flight of this.flights.values()) flight.abort.abort(cancelled());
      return;
    }
    for (const [id, failure] of this.failures) {
      if (matches(failure)) this.failures.delete(id);
    }
    for (const flight of this.flights.values()) {
      if (matches(flight)) flight.abort.abort(cancelled());
    }
  }

  /** Cancel and reclaim all owned workers before releasing the node's lock. */
  async close(): Promise<void> {
    this.closed = true;
    this.invalidate();
    await Promise.allSettled([this.spare?.releasing, ...[...this.flights.values()].map(flight => flight.result)]);
  }

  /** Bounded process metrics suitable for diagnostics without per-request labels. */
  metrics() {
    return {preview_active:this.active, preview_orphan_total:this.orphanTotal,
      catalog_refresh_total:{...this.totals}, catalog_refresh_duration_ms:{...this.duration, buckets:[...this.duration.buckets]}};
  }

  private log(event: string, fields: Record<string, unknown> = {}) {
    this.options.onLog?.(`${JSON.stringify({component:'node.configuration-inspector',event,...fields,...this.metrics()})}\n`);
  }

  private retireSpare(spare: Spare): Promise<void> {
    if (this.spare !== spare) return Promise.resolve(); // Its real request now owns cleanup.
    clearTimeout(spare.expiry);
    return spare.releasing ??= spare.launched.catch(() => {}).then(async () => {
      try {await this.release(spare.slot,{refresh_id:spare.slot.id,operation_result:'spare'});}
      catch { /* release retains the lease for the next recovery. */ }
      finally {this.spare = undefined;}
    });
  }

  private async launch(slot: WorkerSlot, options: Omit<InspectionWorkerOptions,'id'>,
    cwd: string | undefined, patch: unknown[], check: () => void): Promise<void> {
    await this.initialize(); check();
    slot.home = await mkdtemp(join(this.options.root, `inspection-${slot.id}-`));
    await prepareProfile(slot.home, patch); check();
    slot.worker = new RuntimeClient({home:slot.home,cwd:cwd ?? slot.home,env:this.options.env,onLog:this.options.onLog,
      inspectionWorker:{...options,id:slot.id}});
    // Flush identity before sending any operation that can mount user plugins.
    writeFileSync(join(slot.home,'inspection.json'),JSON.stringify({id:slot.id,pid:slot.worker.process.pid}),{mode:0o600});
  }

  private async release(slot: WorkerSlot, trace: Record<string,unknown>): Promise<void> {
    let stage = 'terminate';
    try {
      if (slot.worker) await terminateWorker(slot.worker);
      stage = 'remove-directory';
      if (slot.home) await rm(slot.home,{recursive:true,force:true});
    } catch (error) {
      const cause = error as NodeJS.ErrnoException & {signal?:NodeJS.Signals;killed?:boolean};
      this.log('cleanup.error', {...trace,inspection_home:slot.home,worker_pid:slot.worker?.process.pid,stage,
        code:cause.code,signal:cause.signal,killed:cause.killed});
      throw this.cleanupError = cleanupFailed();
    }
  }

  private async run(flight: Flight, input: ConfigurationInspection, fresh: boolean, taken?: Spare, released?: Promise<void>): Promise<unknown> {
    const started = Date.now();
    const budgets = inspectionTimeouts(process.platform === 'win32',input.nodeCatalog);
    const workerMs = this.options.timeoutMs ?? budgets.workerMs;
    const startupBudget = this.options.startupTimeoutMs ?? budgets.startupMs;
    const startupMs = startupBudget && installedProfile(input) ? startupBudget : 0;
    const executionMs = startupMs ? this.options.managedTimeoutMs ?? budgets.managedWorkerMs : workerMs;
    const startupDeadline = started + startupMs;
    const startupIdleMs = this.options.startupIdleMs ?? budgets.workerMs;
    const deadline = Math.min(input.deadlineAt ?? Infinity, started + startupMs + executionMs);
    let timeoutReason: string | undefined, armedReason: string, expiresAt: number, modules = 0;
    const expire = () => {
      timeoutReason = armedReason;
      flight.abort.abort(new InspectionError('catalog_timeout', 'Capability inspection deadline exceeded'));
    };
    const armDeadline = (at: number, reason: string) => {
      expiresAt = Math.min(deadline,at);
      armedReason = at > deadline ? 'request_deadline' : reason;
      return setTimeout(expire, Math.max(0, expiresAt-Date.now()));
    };
    const armStartup = () => {
      const idleAt = Date.now()+startupIdleMs;
      return idleAt < startupDeadline ? armDeadline(idleAt,'startup_stalled') : armDeadline(startupDeadline,'startup_limit');
    };
    let timer = startupMs ? armStartup() : armDeadline(started+workerMs,'worker_limit');
    const signal = flight.abort.signal;
    const checkDeadline = () => {
      if (!signal.aborted && Date.now() >= expiresAt) expire();
      signal.throwIfAborted();
    };
    const slot: WorkerSlot = taken?.slot ?? {id:flight.id};
    let worker: RuntimeClient | undefined;
    let result: unknown;
    let failure: InspectionError | undefined;
    let stage = 'recovery';
    const trace = {request_id:input.requestId,refresh_id:flight.id,agent_id:input.config.agentId};
    const abort = () => worker?.rpc.notify('configuration.cancel', {});
    signal.addEventListener('abort', abort, {once:true});
    try {
      if (released) {
        await released;
        if (this.cleanupError) throw this.cleanupError;
        checkDeadline();
      }
      if (taken) await taken.launched;
      else await this.launch(slot, {deadlineAt:deadline,requestId:input.requestId,startupProgress:!!startupMs},
        input.cwd,input.profilePatch ?? [],checkDeadline);
      checkDeadline();
      worker = slot.worker!;
      stage = startupMs ? 'startup' : 'initialize';
      this.log('inspection.start', {...trace,worker_pid:worker.process.pid,remaining_ms:deadline-Date.now(),startup_ms:startupMs,prewarmed:!!taken});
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
          timer = armStartup();
        }
        const inspectionCheckout = taken ? {cwd:input.cwd,deadlineAt:deadline,requestId:input.requestId} : undefined;
        await worker!.rpc.request('initialize', {protocol:1, agents:[], bindings:[], providers:input.providers, packageManager:input.packageManager,inspectionCheckout});
        checkDeadline();
        if (startupMs) {
          clearTimeout(timer);
          timer = armDeadline(Date.now()+executionMs,'worker_limit');
          worker!.rpc.handle('configuration.inspection.owner_plugin', () => {
            checkDeadline();
            clearTimeout(timer);
            timer = armDeadline(Math.min(expiresAt,Date.now()+workerMs),'owner_plugin_limit');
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
      try {
        await this.release(slot,{...trace,operation_result:failure?.code ?? 'current'});
        this.log('cleanup.done', {...trace,elapsed_ms:Date.now()-started});
      } catch (error) {failure = error as InspectionError;}
      const elapsed = Date.now()-started;
      const outcome = failure instanceof InspectionError && failure.code === 'catalog_timeout' ? 'timeout'
        : failure instanceof InspectionError && failure.code === 'catalog_cancelled' ? 'cancelled' : failure ? 'error' : 'current';
      this.totals[outcome]++;
      this.duration.count++; this.duration.sum+=elapsed;
      for (const [i, limit] of [500,1000,3000,5000,Infinity].entries()) if (elapsed<=limit) this.duration.buckets[i]!++;
      this.log('inspection.done', {...trace,result:outcome,elapsed_ms:elapsed,preview_active:this.active-1});
    }
    if (failure) throw failure;
    return result;
  }

  private async recover(): Promise<void> {
    await mkdir(this.options.root, {recursive:true,mode:0o700});
    for (const entry of await readdir(this.options.root, {withFileTypes:true})) {
      if (!entry.isDirectory() || !/^inspection-[0-9a-f-]{36}-[A-Za-z0-9]+$/.test(entry.name)) continue;
      const home = join(this.options.root, entry.name);
      try {
        const path = join(home,'inspection.json');
        const lease = JSON.parse(await readFile(path,'utf8')) as {id:string;pid:number};
        if (typeof lease.id !== 'string' || lease.id.length !== 36 || !entry.name.startsWith(`inspection-${lease.id}-`) || !Number.isSafeInteger(lease.pid) || lease.pid<=0) throw cleanupFailed();
        const file = await lstat(path);
        if (!file.isFile()) throw cleanupFailed();
        const info = await processInfo(lease.pid);
        if (info) {
          const marked = info.command.split(/\s+/).includes(`--nano-inspection-id=${lease.id}`);
          // Even legacy leases are written after spawn. A newer Windows PID cannot
          // own this lease. Never signal it, and retain contradictory identities.
          const start = info.startMs;
          if (start !== undefined && Number.isSafeInteger(start) && start > Math.max(file.birthtimeMs,file.mtimeMs)) {
            // A plugin child may outlive its parent and still use the inspection home.
            if (marked || !Array.isArray(info.children) ||
              info.children.some(child => !Number.isSafeInteger(child) || child <= start)) throw cleanupFailed();
          } else {
            if (!marked) throw cleanupFailed();
            await stopInspectionGroup(lease.pid);
            await waitForGroupExit(lease.pid);
          }
        } else if (await groupAlive(lease.pid)) {
          // Without the marked leader we cannot prove a surviving group's identity.
          // Retain its lease/home and refuse inspections instead of deleting live state.
          throw cleanupFailed();
        }
        await rm(home,{recursive:true,force:true});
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
async function terminateWorker(worker: RuntimeClient): Promise<void> {
  if (!worker.process.pid) {await worker.exited;return;}
  if (process.platform === 'win32' && (worker.process.exitCode !== null || worker.process.signalCode !== null)) {
    // A live process at this PID would now be a different owner.
    if (await groupAlive(worker.process.pid)) throw cleanupFailed();
    return;
  }
  await stopInspectionGroup(worker.process.pid);
  if (!await Promise.race([worker.exited.then(()=>true), delay(500).then(()=>false)])) throw cleanupFailed();
  await waitForGroupExit(worker.process.pid);
}

async function stopInspectionGroup(pid: number): Promise<void> {
  if (process.platform === 'win32') {
    // Windows has no POSIX process groups. Terminate descendants while the
    // inspection leader still identifies its tree.
    try { await terminateRuntimeTree(pid, inspectionTimeouts(true).cleanupMs); }
    catch (error) { if (await groupAlive(pid)) throw error; }
    return;
  }
  // Give configuration.cancel a chance to run without killing the POSIX watchdog
  // before children that can ignore SIGTERM have been stopped.
  await delay(150);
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
async function processInfo(pid: number): Promise<{command:string;startMs?:number;children?:number[]} | undefined> {
  if (process.platform === 'win32') {
    // Recovery must verify the inspection ID before acting on a reused PID.
    const {stdout} = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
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
    const info = JSON.parse(stdout);
    if (typeof info.command === 'string' && info.command.trim()) return info;
    if (!Array.isArray(info.children) || info.children.length) throw cleanupFailed();
    if (await groupAlive(pid)) throw cleanupFailed();
    return;
  }
  try {
    const {stdout} = await execute('ps', ['-p',String(pid),'-o','stat=','-o','args='], {timeout:1000});
    const text = stdout.trim();
    return !text || text.startsWith('Z') ? undefined : {command:text};
  } catch (error) {if ((error as {code?:number}).code === 1) return;throw error;}
}
