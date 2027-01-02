import type {NotificationListener} from '@nano/product-contracts/runtime-rpc';
/** Product-facing lifecycle for one owner node's official DSH process. */
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdir, symlink, writeFile, readlink, unlink, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve, toNamespacedPath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { staleRuntimeMessage } from './input-evidence.js';
import { RpcError, RpcPeer, type RpcFailureSource } from './rpc.js';
import { cliEnvironmentKey, mergeCliEnvironment, nativeCliEnvironment } from './local-workers/cli-environment.js';
import { RuntimeHealth, terminateRuntimeTree } from './runtime-health.js';
import {inspectionTimeouts} from '@nano/product-contracts';
import {setTimeout as delay} from 'node:timers/promises';
import {load as loadYaml} from 'js-yaml';
import {ConfigurationInspector, InspectionError, type ConfigurationInspection, type InvalidateScope} from './configuration-inspector.js';
export {ConfigurationInspector, InspectionError, type ConfigurationInspection, type InvalidateScope} from './configuration-inspector.js';

export { buildProviderPatches, isOfficialDeepSeekEndpoint, markSyncedDeepSeek, officialDeepSeek } from './provider-profiles.js';
export { RpcError, type RpcDiagnosticData } from './rpc.js';
export { terminateRuntimeTree } from './runtime-health.js';
export {
  buildSafeWindowsBatchSpawn,
  findWindowsWorker,
  isWindowsBatch,
  resolveWorkerExecutable,
} from './local-workers/worker-executable.js';
export { SecretRedactionRegistry } from './credentials/redaction.js';
export {
  reconcileDormantDeletionOwners,
  rollbackDormantDeletionOwner,
  type DormantDeletionOwnersReconcileResult,
} from './dormant-deletion-owners.js';

const require = createRequire(import.meta.url);
const integrationRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function linkIntegration(home: string): Promise<string> {
  const profile = join(home, 'profiles', 'nano');
  await mkdir(join(profile, 'node_modules', '@nano'), { recursive: true });
  await link(integrationRoot, join(profile, 'node_modules', '@nano', 'dsh-integration'));
  return profile;
}

/** Prepare an isolated official CLI profile with only the services used for API verification. */
export async function prepareModelProbeProfile(home: string): Promise<void> {
  const profile = await linkIntegration(home);
  await writeFile(join(profile, 'package.json'), JSON.stringify({
    name: 'nano-model-probe-profile', private: true, type: 'module',
    dependencies: {'@nano/dsh-integration': '*'},
    dsh: {profile: {bundles: []}},
  }));
  // The official CLI installation owns these plugins. A verifier needs no Agent
  // services, session restoration, tool catalog, or second conversation runtime.
  const plugins = [
    {id: 'llm', name: '@deepseek-ai/dsh-llm'},
    {id: 'deepseek-llm-api-extensions', name: '@deepseek-ai/dsh-deepseek-llm-api-extensions'},
    {id: 'deepseek-auth', name: '@deepseek-ai/dsh-deepseek-auth'},
    {id: 'llm-deepseek', name: '@deepseek-ai/dsh-llm-deepseek-api-key'},
    {id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai'},
    {id: 'credentials', name: '@deepseek-ai/dsh-credentials-local'},
    {id: 'config-editor', name: '@deepseek-ai/dsh-config-editor'},
    {id: 'settings', name: '@deepseek-ai/dsh-settings'},
    {id: 'nano-model-probe', name: '@nano/dsh-integration/model-probe'},
  ];
  await writeFile(join(profile, 'cordis.patch.yml'), JSON.stringify([{insert: plugins}]));
}

/** Prepare a standard profile whose bundle resolution uses this locked install. */
export async function prepareProfile(home: string, providerPatch: unknown[] = [], options: { agentDeletion?: boolean } = {}): Promise<void> {
  const profile = await linkIntegration(home);
  await mkdir(join(profile, 'node_modules', '@deepseek-ai'), { recursive: true });
  await link(dirname(require.resolve('@deepseek-ai/dsh-base/package.json')), join(profile, 'node_modules', '@deepseek-ai', 'dsh-base'));
  await writeFile(join(profile, 'package.json'), JSON.stringify({
    name: 'nano-dsh-profile', private: true, type: 'module',
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@nano/dsh-integration'] } },
  }, null, 2));
  // JSON is a YAML subset, so runtime configuration needs no custom serializer.
  await writeFile(join(profile, 'cordis.patch.yml'), JSON.stringify(standardProfilePatch(providerPatch, options.agentDeletion === true), null, 2));
}

/** Compose the shipped profile settings and caller-supplied patches in launch order.
 *
 * Args:
 *   providerPatch: Additional profile rows, including configured model routes.
 *   agentDeletion: Enables the ordinary runtime's deletion handler.
 * Returns:
 *   The rows written to the official CLI profile.
 */
export function standardProfilePatch(providerPatch: unknown[], agentDeletion: boolean): unknown[] {
  const explicitSearch = process.env.DSH_WEB_SEARCH_PROVIDER ?? (process.env.SEARXNG_URL ? 'searxng' : process.env.BRAVE_API_KEY ? 'brave' : undefined);
  const webPatch = explicitSearch ? [{id: 'web', config: {searchProvider: explicitSearch}}] : [];
  return [{id: 'subagent', config: {maxDepth: 2}}, ...webPatch, ...providerPatch, {id: 'nano-runtime', config: {agentDeletion}}];
}

async function link(target: string, path: string) {
  const windows = process.platform === 'win32';
  const type = windows ? 'junction' : 'dir';
  const marker = path + '.crewden-target';
  const canonical = (value: string) => windows ? toNamespacedPath(value).toLowerCase() : value;
  try {
    await symlink(resolve(target), path, type);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    // readlink rejects ordinary paths. A retained Windows junction additionally
    // needs the recorded target from our own earlier profile preparation.
    const existing = canonical(resolve(dirname(path), await readlink(path)));
    if (existing === canonical(resolve(target))) {
      if (windows) await writeFile(marker, existing);
      return;
    }
    if (windows && existing !== await readFile(marker, 'utf8'))
      throw new Error(`Unrecognized DSH profile junction: ${path}`);
    await unlink(path);
    await symlink(resolve(target), path, type);
  }
  if (windows) await writeFile(marker, canonical(resolve(target)));

}

export interface InspectionWorkerOptions {
  id: string;
  deadlineAt?: number;
  requestId?: string;
  startupProgress?: boolean;
}

/** Process exit is requested only after the runtime has drained durable owners. */
export class RuntimeClient {
  readonly processInstanceId = randomUUID();
  readonly process: ChildProcessWithoutNullStreams;
  readonly rpc: RpcPeer;
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  rpcDisconnect?: {source: RpcFailureSource; errno?: string; terminationRequested: boolean};

  private readonly inspector?: ConfigurationInspector;
  private readonly ownsInspector: boolean;
  constructor(options: { home: string; cwd: string; env?: NodeJS.ProcessEnv; onLog?: (text: string) => void;
    inspector?: ConfigurationInspector; inspectionWorker?: InspectionWorkerOptions }) {
    this.ownsInspector = !options.inspector && !options.inspectionWorker;
    this.inspector = options.inspectionWorker ? undefined : options.inspector ?? new ConfigurationInspector({root:join(options.home,'.configuration-inspections'),env:options.env,onLog:options.onLog});
    const cli = require.resolve('@deepseek-ai/dsh/package.json');
    const watchOwner = options.inspectionWorker && process.platform !== 'win32';
    const preload = watchOwner ? ['--import', new URL('./inspection-owner-watch.js', import.meta.url).href] : [];
    if (options.inspectionWorker?.startupProgress) preload.push('--import', new URL('./inspection-startup-progress.js', import.meta.url).href);
    const bootEnv = mergeCliEnvironment(process.env, {
      ...options.env, DSH_HOME: options.home, DSH_TELEMETRY_DISABLED: '1',
      ...(options.inspectionWorker ? {NANO_CONFIGURATION_INSPECTION_ID:options.inspectionWorker.id, NANO_CONFIGURATION_INSPECTION_DEADLINE:options.inspectionWorker.deadlineAt?.toString(), NANO_CONFIGURATION_INSPECTION_REQUEST:options.inspectionWorker.requestId} : {}),
      ...(watchOwner ? {NANO_CONFIGURATION_INSPECTION_OWNER_PID:String(process.pid)} : {}),
      ...(options.inspectionWorker?.startupProgress ? {NANO_INSPECTION_STARTUP_PROGRESS:'1'} : {}),
    });
    // Keep indexed Git overrides in the native CLI environment only. Partial
    // groups left by subprocess key filtering make even ordinary git commands fail.
    for (const key of Object.keys(bootEnv)) {
      if (/^GIT_CONFIG_(?:COUNT|(?:KEY|VALUE)_\d+)$/.test(process.platform === 'win32' ? key.toUpperCase() : key)) delete bootEnv[key];
    }
    // A disposable inspector never delegates work. Loading the CLI runtime before
    // its startup observer would hide real module progress from the idle watchdog.
    if (!options.inspectionWorker) {
      // DSH also writes its profile suffix after launch. Carry only differences, never
      // the full node environment, and restore a user's own value of the carrier too.
      const native = nativeCliEnvironment();
      const keys = new Set([...Object.keys(native), ...Object.keys(bootEnv)]);
      const originals = Object.fromEntries([...keys]
        .filter(key => native[key] !== bootEnv[key])
        .map(key => [key, native[key] ?? null]));
      for (const name of ['DSH_USER_AGENT_SUFFIX', 'DSH_NANO_WORKER_ENV_ORIGINALS']) {
        const key = cliEnvironmentKey(native, name);
        originals[key] = native[key] ?? null;
      }
      bootEnv[cliEnvironmentKey(bootEnv, 'DSH_NANO_WORKER_ENV_ORIGINALS')] = JSON.stringify(originals);
      preload.push('--import', new URL('../lib/cli-environment-preload.js', import.meta.url).href);
    }
    this.process = spawn(process.execPath, [...preload, join(dirname(cli), 'lib/bin.js'), '--profile', 'nano', ...(options.inspectionWorker ? [`--nano-inspection-id=${options.inspectionWorker.id}`] : [])], {
      cwd: options.cwd, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true, env: bootEnv,
    });
    // Inspection RPC failures reject the request, so its owner can stop the whole group.
    this.rpc = RpcPeer.open('stdio', this.process.stdout, this.process.stdin, (error, source) => {
      let terminationRequested = false;
      if (!options.inspectionWorker && this.process.exitCode === null && this.process.signalCode === null) {
        if (process.platform === 'win32' && this.process.pid) {
          terminationRequested = true;
          void terminateRuntimeTree(this.process.pid).catch(() => { this.process.kill('SIGTERM'); });
        } else {
          terminationRequested = this.process.kill('SIGTERM');
        }
      }
      this.rpcDisconnect = {source, errno: (error as NodeJS.ErrnoException).code, terminationRequested};
    });
    if (this.inspector) {
      this.rpc.handle('configuration.inspect', async value => {
        const input = value as ConfigurationInspection;
        // DSH settings can rewrite this trusted profile as YAML after initialization.
        const profilePatch = loadYaml(await readFile(join(options.home,'profiles','nano','cordis.patch.yml'),'utf8')) as unknown[];
        try {
          return await this.inspector!.inspect({...input,profilePatch});
        } catch (error) {
          if (error instanceof InspectionError) {
            throw new RpcError(-32000, error.message, { diagnostic_code: error.code });
          }
          throw error;
        }
      });
      this.rpc.onNotification((method, params) => {
        if (this.ownsInspector && method === 'configuration.catalog.changed') {
          const agentId = typeof (params as { agentId?: unknown } | undefined)?.agentId === 'string'
            ? (params as { agentId: string }).agentId
            : undefined;
          this.inspector!.invalidate(agentId ? { agentId } : undefined);
        }
      });
    }
    this.process.stderr.setEncoding('utf8');
    this.process.stderr.on('data', chunk => options.onLog?.(String(chunk)));
    this.exited = new Promise((resolveExit, reject) => {
      this.process.once('error', reject);
      this.process.once('exit', (code, signal) => { this.rpc.close(); if (this.ownsInspector) void this.inspector?.close(); resolveExit({ code, signal }); });
    });
  }

  /** Drain the runtime before asking the official launcher to dispose its root. */
  async shutdown(): Promise<void> {
    if (this.ownsInspector) await this.inspector?.close();
    if (this.process.exitCode === null && this.process.signalCode === null) {
      await this.rpc.request('shutdown', {}).catch(() => {});
      if (this.process.exitCode === null && this.process.signalCode === null) {
        if (process.platform === 'win32' && this.process.pid) {
          await terminateRuntimeTree(this.process.pid).catch(() => { this.process.kill('SIGTERM'); });
        } else {
          this.process.kill('SIGTERM');
        }
      }
    }
    await this.exited;
  }
}

interface SupervisorOptions {
  home: string;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  onLog?: (text: string) => void;
  onLaunchAttempt?: () => void;
  initialize: (rpc: RpcPeer) => Promise<void>;
  onReady: () => Promise<void>;
  onUnavailable?: () => Promise<void>;
  onError: (error: unknown) => void;
  stopTimeoutMs?: number;
  inspector?: ConfigurationInspector;
  health?: {intervalMs?: number; timeoutMs?: number; tickMs?: number; dispatchTimeoutMs?:number};
  terminateTree?: typeof terminateRuntimeTree;
}

/** Restarts the execution process while the node retains inbound and delivery facts. */
export class RuntimeSupervisor {
  private client?: RuntimeClient;
  private ready = false;
  private stopping = false;
  private terminated = false;
  private restarts = 0;
  private starting?: Promise<void>;
  private recovery?: Promise<void>;
  private retiring?: {client:RuntimeClient; done:Promise<void>; unavailable:Promise<void>};
  private suspending?: Promise<void>;
  private shutdownTask?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private wakeTimer?: () => void;
  private health?: RuntimeHealth;
  private readonly handlers = new Map<string, (params: unknown) => unknown | Promise<unknown>>();
  private readonly listeners = new Set<NotificationListener>();
  constructor(private readonly options: SupervisorOptions) {}
  get process() { return this.client?.process; }
  get available() { return this.ready; }
  get processInstanceId() { return this.client?.processInstanceId; }

  /** Calls are never replayed: product owners reconcile stable operation identities. */
  request(method: string, params: unknown): Promise<unknown> {
    if (!this.ready || !this.client) return Promise.reject(new Error('DSH runtime unavailable'));
    return this.client.rpc.request(method, params);
  }
  onNotification(listener: NotificationListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  handle(method: string, handler: (params: unknown) => unknown | Promise<unknown>): void {
    this.handlers.set(method, handler);
    if (this.client) this.installHandler(this.client, method, handler);
  }
  private installHandler(client: RuntimeClient, method: string, handler: (params: unknown) => unknown | Promise<unknown>): void {
    client.rpc.handle(method, params => {
      if (this.stopping || this.client !== client) throw new Error(staleRuntimeMessage);
      return handler(params);
    });
  }
  async start(): Promise<void> {
    while (this.suspending) await this.suspending.catch(() => {});
    if (this.terminated || this.stopping) throw new Error('Agent is disabled');
    if (this.ready) return;
    if (this.retiring && this.retiring.client === this.client) throw new Error('DSH runtime is recycling');
    if (this.recovery) {
      await this.recovery;
      if (!this.ready) throw new Error('DSH runtime unavailable after recovery');
      return;
    }
    if (!this.starting) {
      const starting = this.launch().finally(() => { if (this.starting === starting) this.starting = undefined; });
      this.starting = starting;
    }
    await this.starting;
  }
  /** Offer one start after a dependency recovers, preserving the crash budget.
   *
   * Args:
   *   needed: Rechecks the dependency generation and owner intent after outstanding attempts settle.
   */
  async resumeAfterDependency(needed: () => boolean): Promise<void> {
    // start() joins an outstanding recovery. If it exhausts its final attempt,
    // the dependency's ready event must still reach the now-idle supervisor.
    const inFlight = this.recovery ?? this.starting;
    if (inFlight) await inFlight.catch(() => {});
    if (!this.stopping && !this.ready && needed()) await this.start();
  }

  private async launch(): Promise<void> {
    if (this.stopping) throw new Error('Agent is disabled');
    this.options.onLaunchAttempt?.();
    const client = new RuntimeClient(this.options);
    this.client = client;
    this.retiring = undefined;
    for (const [method, handler] of this.handlers) this.installHandler(client, method, handler);
    let dispatch: {id:string;started:()=>void} | undefined;
    client.rpc.onNotification((...notice) => {
      const [method, params] = notice;
      if (this.client !== client || this.stopping) return;
      if (method === 'runtime.health.started') {
        if (dispatch && params.probe_id === dispatch.id) dispatch.started();
        return;
      }
      for (const listener of this.listeners) listener(...notice);
    });
    let failed = false, unhealthy = false;
    let settleLaunch!: () => void;
    const launched = new Promise<void>(resolve => { settleLaunch = resolve; });
    let health: RuntimeHealth | undefined;
    let startupComplete = false;
    let unavailable: Promise<void> | undefined;
    const markUnavailable = () => unavailable ??= Promise.resolve().then(()=>this.options.onUnavailable?.());
    void client.exited.then(async ({code, signal}) => {
      if (!this.stopping && this.client === client) {
        // EOF may reject initialize before the OS reports whether the child crashed.
        // Log the OS result separately from any termination requested during cleanup.
        this.options.onLog?.(JSON.stringify({
          event: 'dsh.process_exit', phase: startupComplete ? 'running' : 'startup', pid: client.process.pid,
          code, signal, windows_status: process.platform === 'win32' && code !== null ? '0x' + (code >>> 0).toString(16).padStart(8, '0') : undefined,
          termination_requested: client.process.killed, rpc_disconnect: client.rpcDisconnect,
        }) + '\n');
      }
      health?.close();
      await launched;
      if (failed || this.stopping || this.client !== client) return;
      this.ready = false;
      await markUnavailable();
      if (this.stopping || this.client !== client) return;
      this.options.onError(new Error('DSH runtime exited; recovering persisted sessions'));
      const recovery = this.recover().finally(()=>{if(this.recovery===recovery)this.recovery=undefined;});
      this.recovery = recovery;
    }).catch(this.options.onError);
    try {
      await this.options.initialize(client.rpc);
      if (this.stopping || this.client !== client) return;
      this.ready = true;
      const dispatchTimeoutMs = this.options.health?.dispatchTimeoutMs;
      health = this.health = new RuntimeHealth(
        async started => {
          dispatch = dispatchTimeoutMs === undefined ? undefined : {id:randomUUID(),started};
          try {
            const result = await client.rpc.request('runtime.health', dispatch ? {probe_id:dispatch.id} : {});
            if (this.client === client && !this.stopping) this.restarts = 0;
            return result;
          } finally { dispatch=undefined; }
        },
        (reason, cause) => {
          if (this.stopping || this.client !== client) return;
          unhealthy = true;
          this.ready = false;
          const diagnosis = reason==='dispatch_timeout' ? 'DSH health probe dispatch deadline exceeded'
            : reason==='probe_failed' ? 'DSH filesystem health probe failed' : 'DSH filesystem health deadline exceeded';
          const detail = cause instanceof Error
            ? ` — ${cause.name}${cause instanceof RpcError ? ` (${cause.code})` : ''}: ${cause.message.split(/[\r\n]/, 1)[0]!.slice(0, 240)}`
            : '';
          this.options.onError(new Error(`${diagnosis}; recycling runtime (pid ${client.process.pid})${detail}`));
          const pid = client.process.pid;
          if (!pid) return;
          if (dispatchTimeoutMs === undefined) { void terminateRuntimeTree(pid).catch(this.options.onError); return; }
          const unavailable=markUnavailable();
          void unavailable.catch(this.options.onError);
          const done=this.reapUnhealthy(client,pid);
          this.retiring={client,done,unavailable};
          void done.catch(this.options.onError);
        }, {...this.options.health,dispatchTimeoutMs});
      await this.options.onReady();
      startupComplete = true;
    } catch (error) {
      // A health-triggered exit is handled by the single exit recovery owner.
      if (unhealthy || this.stopping || this.client !== client) return;
      failed = true;
      health?.close();
      this.ready = false;
      await markUnavailable();
      if (process.platform === 'win32' && client.process.pid && client.process.exitCode === null && client.process.signalCode === null) {
        await (this.options.terminateTree ?? terminateRuntimeTree)(client.process.pid).catch(() => { client.process.kill('SIGTERM'); });
      } else {
        client.process.kill('SIGTERM');
      }
      await client.exited;
      throw error;
    } finally { settleLaunch(); }
  }

  private async reapUnhealthy(client:RuntimeClient,pid:number):Promise<void> {
    const ended=new AbortController();
    void client.exited.then(()=>ended.abort(),()=>ended.abort());
    const owned=()=>this.client===client && client.process.exitCode===null && client.process.signalCode===null && !ended.signal.aborted;
    let backoff=1000;
    while(owned()) {
      const finalAttempt = this.stopping;
      try { await (this.options.terminateTree ?? terminateRuntimeTree)(pid,inspectionTimeouts(true).cleanupMs); }
      catch(error) {
        if(!owned())return;
        if(finalAttempt)throw error;
        this.options.onError(error);
      }
      if(!owned())return;
      // Only the existing exit observer can start the next instance. A timed-out
      // taskkill does not establish that this child or its descendants exited.
      await delay(backoff,undefined,{signal:ended.signal}).catch(error=>{if(!ended.signal.aborted)throw error;});
      if (finalAttempt && owned()) throw new Error(`DSH runtime ${pid} did not exit after tree termination`);
      backoff=Math.min(backoff*2,30_000);
    }
  }

  private async recover(): Promise<void> {
    // Bound consecutive failures; successful filesystem probes reset the budget.
    while (!this.stopping && this.restarts < 3) {
      const delay = [250, 1000, 4000][this.restarts++]!;
      await new Promise<void>(resolve => { this.wakeTimer = resolve; this.timer = setTimeout(resolve, delay); });
      this.timer = undefined;
      this.wakeTimer = undefined;
      if (this.stopping) return;
      try { await this.launch(); return; } catch (error) { this.options.onError(error); }
    }
    if (!this.stopping) this.options.onError(new Error('DSH restart limit reached; automatic crash retries stopped'));
  }
  /** Stop one Agent through DSH without changing the shared host lifecycle. */
  async disableAgent(agentId: string, revision: number): Promise<{confirmed: boolean; processInstanceId?: string; errorDetail?: string}> {
    const processInstanceId = this.processInstanceId;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.request('agent.disable', {agentId, revision}).then(result => ({...result as {confirmed: boolean}, processInstanceId})),
        new Promise<{confirmed: false; processInstanceId?: string; errorDetail: string}>(resolve => {
          timer = setTimeout(() => resolve({confirmed: false, processInstanceId, errorDetail: 'Managed cleanup did not finish within the stop deadline.'}), this.options.stopTimeoutMs ?? 5000);
        }),
      ]);
    } catch (error) {
      this.options.onError(error);
      return {confirmed: false, processInstanceId, errorDetail: `Managed cleanup failed: ${String(error instanceof Error ? error.message : error).split('\n')[0]!.slice(0,500)}`};
    } finally { if (timer) clearTimeout(timer); }
  }
  /** Stop the current child cleanly while allowing a future start() on the same supervisor. */
  async suspend(): Promise<void> {
    if (this.terminated) return this.shutdown();
    if (this.suspending) return this.suspending;
    let task!: Promise<void>;
    task = (async () => {
      try {
        await this.stopOwned();
        if (!this.terminated) {
          this.stopping = false;
          this.restarts = 0;
          this.client = undefined;
          this.retiring = undefined;
        }
      } finally {
        if (this.suspending === task) this.suspending = undefined;
      }
    })();
    this.suspending = task;
    return task;
  }
  shutdown(): Promise<void> {
    this.terminated = true;
    return this.shutdownTask ??= (async () => {
      if (this.suspending) await this.suspending.catch(() => {});
      await this.stopOwned();
    })();
  }
  private async stopOwned(): Promise<void> {
    this.stopping = true;
    this.health?.close();
    this.ready = false;
    const retiring=this.retiring?.client===this.client ? this.retiring : undefined;
    if (this.timer) clearTimeout(this.timer);
    this.wakeTimer?.();
    if (retiring) {
      try { await retiring.done; }
      catch (error) {
        if (this.client===retiring.client && retiring.client.process.exitCode===null && retiring.client.process.signalCode===null) {
          // The final tree command failed. Ask the same child to drain normally;
          // the Gateway retains its foreground lease until this child actually exits.
          void retiring.client.shutdown().catch(this.options.onError);
        }
        throw error;
      } finally { await retiring.unavailable; }
    } else await this.options.onUnavailable?.();
    await this.recovery;
    if (this.client && this.client.process.exitCode === null && this.client.process.signalCode === null) await this.client.shutdown();
    if (this.starting) await this.starting.catch(() => {});
  }
}
