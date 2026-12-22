import { decodeRelayInput,nodeNotices,nodeRegistrationAck } from '@nano/product-contracts/im-chat-http';
import { typedRuntimeRequest } from '@nano/product-contracts/runtime-rpc';
import {isCurrentSkillUsage,isNodeCommand,nodeCommands,type NodeHandlers,type NodeParams,type NodeReply} from '@nano/product-contracts/node-rpc';
import {AgentSignatures} from './agent-signatures.js';
import {dispatchNodeCommand} from './node-rpc.js';
import {definitionsForRole, effectiveFeatures, validateCapabilities} from '@nano/product-contracts/capabilities';
import { parseEnv } from 'node:util';
import { windowsHost } from './windows-platform.js';
import { createInterface } from 'node:readline';
import { execFileSync } from 'node:child_process';
import { AgentDeletionLedger, NodeAgentDeletions, startWorkWithPendingDeletions } from './agent-deletion.js';
import { NodeAgentLifecycle } from './agent-lifecycle.js';
import { requestIm, type ImRequestOptions } from './im-http.js';
import { uploadAttachment, uploadScreenshot, downloadAttachment, fetchAuthorizedImageBase64 } from './file-transfer.js';
import { randomUUID } from 'node:crypto';
import { readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { RuntimePartitions, type RuntimePartition } from './runtime-partitions.js';
import { acpWorkerSecretsPath, NodeConfiguration } from './configuration.js';
import { installedPackageManager, loadNodeRelease } from './release.js';
import { NodeUpdater, updatePath } from './node-updater.js';
import {applyGatewayEnvironment,browserPairingFile,shouldKeepGatewayReadyOnOrdinaryUnavailable} from './lifecycle.js';
import {BrowserPairingRequestError,handleNodeBrowserRequest} from './browser-pairing.js';
import { providerProfiles } from './providers.js';
import {RuntimeVerification} from './runtime-verification.js';
import { ModelSetup } from './model-setup.js';
import {CapabilityRequests} from './capability-requests.js';
import { NodeTrajectory } from './trajectory.js';
import { LocalNodeBridge } from './local-bridge.js';
import { LocalWorkHub } from './local-work-hub.js';
import { stitchLocalLongTurnItems } from './local-work-projection.js';
import type { WorkItem, WorkTurnPage, WorkView } from '@nano/product-contracts/im-work-http';
import { createDaemonModelImporter } from './solo-bridge.js';
import { probeDesktopWorkers } from './local-admin.js';
import { configuredWorkerPath } from './service-path.js';
import { registeredDshModelDescriptors, WorkerModelCatalogManager } from './worker-models.js';
import { LanIdentity } from './lan-identity.js';
import { protectConnectionDirectory } from './local-connection.js';
import { readMachineBootToken } from './platform-io.js';
import { WebRelayConnection, FeishuConnection, WeChatConnection, WeChatLoginCoordinator, isWeChatChannelRevokedOnDisk, purgeWeChatChannelState, ChannelKey } from '@nano/channels';
import {ProgressPublisher} from './work-progress.js';
import { WorkSync, NodeStore, ScheduleDeletions, SingleThread, WorkerApprovals, InboxStore, EventInboxStore, ManagedEventSources, GmailEventSourceDriver, ConfigurationOperations, Heartbeat, assemblePersonalAssistantRuntime, isProactivePlanningEnabled, ExternalChannels, ManagedChannels, KnowledgeUpdates, WorkflowResults, ConversationHistory, syncBuiltinSkills, needsAttention, type GlobalAgent, type HeartbeatSettings, type PersonalAssistantRuntime, type ProactiveCoordinator, type ProductCall, type TaskContext, type TaskExecution } from '@nano/personal-assistant';
import {defaultWorkerRuntimeFor, inspectionTimeouts, type AgentConfiguration, type CustomAcpWorkerRuntime, type CustomAcpWorkerUpsertInput, type GmailEventSourceConfig, type ProactiveSyncObservationsInput, type ResolvedAcpWorkerLaunchConfig, type WorkerRuntime} from '@nano/product-contracts';
import { prepareProfile, RuntimeSupervisor, ConfigurationInspector, InspectionError, RpcError } from '@nano/dsh-integration/client';
import {
  applyNodeInternals, nativeCliEnvironment,
  CliDreamingRunner,
  CliMainRuntime,
  HostComputerService,
  HostCredentialVault,
  HostDynamicMcpProxy,
  HostScheduler,
  NodeSurfaceLockCoordinator,
  RuntimeHandoffStore,
  SecretRedactionCore,
} from '@nano/cli-runtime';
import { LocalEventPluginRuntime } from './event-plugin-host.js';
import { LogicalClockController } from './logical-clock.js';
import { migrateAgentHomes } from './agent-home-migration.js';

const configIndex = process.argv.indexOf('--config');
if (configIndex < 0 || !process.argv[configIndex + 1]) throw new Error('Usage: node apps/node/lib/main.js --config <gateway.yaml>');
const configPath = resolve(process.argv[configIndex + 1]!);
try {
  const migration = JSON.parse(await readFile(join(dirname(configPath), 'migration-report.json'), 'utf8')) as {blockers: string[]};
  if(migration.blockers.length)throw new Error(`Migration has ${migration.blockers.length} unreconciled operations; inspect migration-report.json before starting`);
} catch(error) { if((error as NodeJS.ErrnoException).code !== 'ENOENT')throw error; }
const deletionLedger = new AgentDeletionLedger(`${configPath}.deletions.sqlite3`);
const configuration = await NodeConfiguration.read(configPath,deletionLedger.states());
const config = configuration.value;
await protectConnectionDirectory(configPath, config.im_service.url, false, config.im_service.lan_im_id);
const release = await loadNodeRelease();
let stopping = false;
let updateHolding: string | undefined;
let relayRecoveryTimer: ReturnType<typeof setTimeout> | undefined;
let admissions = 0;
async function admitted<T>(action: () => Promise<T>): Promise<T> {
  if (stopping) throw new Error('Node is stopping');
  if (updateHolding) throw new Error('Computer is preparing to update');
  admissions++;
  try { return await action(); } finally { admissions--; }
}
applyGatewayEnvironment(config);
applyNodeInternals({
  NANO_BROWSER_PAIRING_FILE: browserPairingFile(configPath, config.node),
  ...(config.gateway?.environment?.NANO_OWNER_CONFIG_ROOT ? {NANO_OWNER_CONFIG_ROOT: configuration.ownerRoot} : {}),
});
const imOverride=process.argv.indexOf('--im-service-url');if(imOverride>=0)config.im_service.url=process.argv[imOverride+1]!;
const {lifecycle} = await import('./foreground-lease.js');
if (!config.node.user_id || !config.im_service.token) throw new Error('Bind this node before starting its runtime');
const home = join(dirname(configPath), '.dsh-runtime', config.node.node_id);
await mkdir(home, { recursive: true });
const { providers, env } = providerProfiles(config.llm);
const workerPath = configuredWorkerPath(config.gateway?.environment);
const workerProbes = new AbortController();
const workerModelCatalog = new WorkerModelCatalogManager(
  () => configuration.ownerRoot,
  () => config,
  async () => probeDesktopWorkers(workerPath, await configuration.resolveAcpWorkerLaunchConfigs()),
  nativeCliEnvironment,
  { resolveAcpLaunches: () => configuration.resolveAcpWorkerLaunchConfigs(), signal: workerProbes.signal },
);
let latestAcpLaunches: ResolvedAcpWorkerLaunchConfig[] = await configuration.resolveAcpWorkerLaunchConfigs();
function syncAcpLaunches(launches: ResolvedAcpWorkerLaunchConfig[]): void {
  latestAcpLaunches = launches;
  const secretValues: string[] = [];
  for (const launch of launches) {
    for (const value of Object.values(launch.env)) {
      if (value) secretValues.push(value);
    }
  }
  if (secretValues.length > 0 && typeof nodeRedaction !== 'undefined') {
    nodeRedaction.registerValues(secretValues);
  }
  cliMainRuntime?.setAcpWorkers(launches);
}
async function fanOutWorkerCatalog(
  catalog?: Awaited<ReturnType<typeof workerModelCatalog.snapshot>>,
  workerRuntimes?: WorkerRuntime[],
) {
  const [resolvedCatalog, acpWorkers] = await Promise.all([
    catalog ? Promise.resolve(catalog) : workerModelCatalog.snapshot(),
    configuration.resolveAcpWorkerLaunchConfigs(),
  ]);
  syncAcpLaunches(acpWorkers);
  const registeredDshModels = registeredDshModelDescriptors(config);
  await Promise.all(
    [...runtime.partitions.values()].map(partition =>
      partition.runtime.available
        ? partition.runtime.request('runtime.workers.catalog.updated', {
            workerCatalog: resolvedCatalog,
            registeredDshModels,
            acpWorkers,
            ...(workerRuntimes && workerRuntimes.length > 0 ? { workerRuntimes } : {}),
          }).catch(reportError)
        : Promise.resolve(),
    ),
  );
  return resolvedCatalog;
}
function workerCatalogChangeFingerprint(catalog: readonly Awaited<ReturnType<typeof workerModelCatalog.snapshot>>[number][]): string {
  return JSON.stringify(
    catalog.map(item => ({
      runtime: item.runtime,
      display_name: item.display_name ?? null,
      enabled: item.enabled,
      available: item.available,
      resolved_path: item.resolved_path,
      detail: item.detail,
      model_probe_status: item.model_probe_status,
      default_model: item.default_model,
      models: item.models,
      acp: item.acp ?? null,
    })),
  );
}
async function refreshWorkerCatalogAndBroadcast(
  notifyMode: 'always' | 'if-changed' | 'never' = 'never',
  previousCatalog?: Awaited<ReturnType<typeof workerModelCatalog.snapshot>>,
  options?: { forceAuth?: boolean },
) {
  const beforeFingerprint = notifyMode === 'if-changed' && previousCatalog
    ? workerCatalogChangeFingerprint(previousCatalog)
    : null;
  const catalog = await workerModelCatalog.refresh(undefined, undefined, options);
  await fanOutWorkerCatalog(catalog);
  if (notifyMode === 'always' || (notifyMode === 'if-changed' && beforeFingerprint !== workerCatalogChangeFingerprint(catalog))) {
    // worker_runtimes is merged outside ConfigurationInspector; notify IM without aborting in-flight tool/skill inspections.
    notifyImCapabilitiesChanged();
  }
  return catalog;
}
async function applyNodeRuntimeSettings(patch: {
  worker_runtimes?: WorkerRuntime[];
  tool_approval_model?: string | null;
}) {
  if (updateHolding) {
    throw Object.assign(new Error('Node update is currently in progress'), { error_code: 'node_updating' });
  }
  admissions++;
  try {
    const applied = await configuration.persistRuntimeSettings(patch);
    const nextDefaultRuntime = defaultWorkerRuntimeFor(applied.workerRuntimes);
    const allProjectedAgents = new Set<AgentConfiguration>([
      ...agents,
      ...[...runtime.partitions.values()].flatMap(partition => partition.agents),
    ]);
    for (const agentCfg of allProjectedAgents) {
      if (applied.workerRuntimesChanged) {
        agentCfg.workerRuntimes = [...applied.workerRuntimes];
        agentCfg.workerRuntime = agentCfg.workerPolicy?.default_runtime ?? nextDefaultRuntime;
      }
      if (applied.approvalModelChanged && agentCfg.approval) {
        if (applied.approvalReviewer) {
          agentCfg.approval.reviewer = { ...applied.approvalReviewer };
        } else {
          delete agentCfg.approval.reviewer;
        }
      }
    }
    const catalog = await workerModelCatalog.snapshot();
    await fanOutWorkerCatalog(catalog, applied.workerRuntimesChanged ? applied.workerRuntimes : undefined);
    if (applied.approvalModelChanged) {
      await Promise.all(
        [...runtime.partitions.values()].map(partition =>
          partition.runtime.available
            ? partition.runtime.request('runtime.approval.reviewer.updated', {
                reviewer: applied.approvalReviewer,
              }).catch(reportError)
            : Promise.resolve(),
        ),
      );
    }
    if (applied.workerRuntimesChanged || applied.approvalModelChanged) {
      publishCatalogChange();
    }
    const needsBackgroundProbe = applied.newlyEnabledRuntimes.some(rt => {
      if (rt === 'dsh') return false;
      const item = catalog.find(entry => entry.runtime === rt);
      return Boolean(item?.available && item.model_probe_status === 'unprobed');
    });
    if (needsBackgroundProbe) {
      void refreshWorkerCatalogAndBroadcast('always').catch(reportError);
    }
    return {
      worker_runtimes: catalog,
      tool_approval_model: applied.approvalModel,
    };
  } finally {
    admissions--;
  }
}
async function applyNodeAcpWorkerUpsert(
  runtimeId: CustomAcpWorkerRuntime,
  input: CustomAcpWorkerUpsertInput,
) {
  if (updateHolding) {
    throw Object.assign(new Error('Node update is currently in progress'), { error_code: 'node_updating' });
  }
  admissions++;
  try {
    const applied = await configuration.upsertAcpWorker(runtimeId, input);
    const allProjectedAgents = new Set<AgentConfiguration>([
      ...agents,
      ...[...runtime.partitions.values()].flatMap(partition => partition.agents),
    ]);
    for (const agentCfg of allProjectedAgents) {
      if (agentCfg.mainRuntime === applied.runtimeId) {
        agentCfg.mainRuntimeDisplayName = applied.launchConfig.display_name;
      }
      if (applied.workerRuntimesChanged) {
        agentCfg.workerRuntimes = [...applied.workerRuntimes];
        agentCfg.workerRuntime = agentCfg.workerPolicy?.default_runtime ?? defaultWorkerRuntimeFor(applied.workerRuntimes);
      }
    }
    const catalog = await workerModelCatalog.refresh(undefined, [applied.runtimeId]);
    await fanOutWorkerCatalog(catalog, applied.workerRuntimesChanged ? applied.workerRuntimes : undefined);
    notifyImCapabilitiesChanged();
    const catalogItem = catalog.find(item => item.runtime === applied.runtimeId);
    if (!catalogItem) {
      throw Object.assign(new Error('Saved custom ACP worker missing from catalog'), {
        error_code: 'acp_worker_upsert_failed',
      });
    }
    return {
      worker_runtimes: catalog,
      catalog_item: catalogItem,
    };
  } finally {
    admissions--;
  }
}
async function applyNodeAcpWorkerDelete(runtimeId: CustomAcpWorkerRuntime) {
  if (updateHolding) {
    throw Object.assign(new Error('Node update is currently in progress'), { error_code: 'node_updating' });
  }
  admissions++;
  try {
    const applied = await configuration.deleteAcpWorker(runtimeId);
    if (applied.workerRuntimesChanged) {
      const nextDefaultRuntime = defaultWorkerRuntimeFor(applied.workerRuntimes);
      const allProjectedAgents = new Set<AgentConfiguration>([
        ...agents,
        ...[...runtime.partitions.values()].flatMap(partition => partition.agents),
      ]);
      for (const agentCfg of allProjectedAgents) {
        agentCfg.workerRuntimes = [...applied.workerRuntimes];
        agentCfg.workerRuntime = agentCfg.workerPolicy?.default_runtime ?? nextDefaultRuntime;
      }
    }
    await workerModelCatalog.removeRuntime(applied.runtimeId);
    const catalog = await workerModelCatalog.snapshot();
    await fanOutWorkerCatalog(catalog, applied.workerRuntimesChanged ? applied.workerRuntimes : undefined);
    notifyImCapabilitiesChanged();
    return {
      worker_runtimes: catalog,
    };
  } finally {
    admissions--;
  }
}
const modelEnvironment = await readFile(join(home, '.env'), 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
Object.assign(env, parseEnv(modelEnvironment));
const inspector = new ConfigurationInspector({root:join(home,'.configuration-inspections'),env,onLog:text=>process.stderr.write(text)});
const hasAnyDshWorkAtStartup = config.llm.providers.length > 0 || config.agents.some(a => (a.main_runtime ?? 'dsh') === 'dsh');
if (hasAnyDshWorkAtStartup) {
  // Failed inspection recovery must not prevent durable conversation runtimes from starting.
  await inspector.initialize().catch(error => process.stderr.write(`${String(error)}\n`));
}
const machineBoot = await readMachineBootToken().catch(error => {
  process.stderr.write(`[node] boot token probe failed, falling back to process start epoch: ${String(error)}\n`);
  return `fallback-${Date.now()}`;
});
await migrateAgentHomes({ ownerRoot: configuration.ownerRoot, agents: config.agents });
await syncBuiltinSkills(configuration.builtinSkillsRoot());
for (const agent of config.agents) {
  await mkdir(configuration.agentSkillsDir(agent.agent_id), { recursive: true });
  // Persisted explicit tool restrictions may leave new Dreaming or legacy proactive_planning unavailable after upgrade.
  const workMode = agent.work_mode === 'global' ? 'global' : 'single_thread';
  const mainRt = agent.main_runtime ?? 'dsh';
  const roleFeatures = definitionsForRole(Boolean(agent.personal_agent), undefined, workMode, mainRt).filter(
    feature => feature.key !== 'dreaming' && (feature.key !== 'proactive_planning' || agent.features?.proactive_planning !== undefined),
  );
  const invalid = validateCapabilities({...agent, work_mode: workMode, main_runtime: mainRt}, {features: roleFeatures});
  if (invalid.length) throw new Error(`Invalid capability dependencies for ${agent.agent_id}: ${JSON.stringify(invalid)}`);
}
const agents: AgentConfiguration[] = config.agents.map(agent => configuration.runtime(agent));
const nodeRedaction = new SecretRedactionCore();
const nodeSurfaceLock = new NodeSurfaceLockCoordinator();
let hostDynamicMcp: HostDynamicMcpProxy;
const hostCredentialVault = new HostCredentialVault({
  nodeStateDir: home,
  redaction: nodeRedaction,
  legacyDshHomes: () => [home],
  onVerifyMcpMount: async params =>
    hostDynamicMcp.probeWithValues(
      params.mountSpec,
      params.targetBinding,
      params.values,
      agents.find(a => a.agentId === params.agentId)?.workspace ?? process.cwd(),
    ),
  onMountMcpAfterCommit: async params => {
    const res = await hostDynamicMcp.mount(params);
    return res.tools;
  },
  onUnmountMcpForSlot: async (agentId, consumerId, slotId) => {
    await hostDynamicMcp.unmountForSlot(agentId, consumerId, slotId);
  },
});
hostDynamicMcp = new HostDynamicMcpProxy({
  vault: hostCredentialVault,
  redaction: nodeRedaction,
  resolveAgentHome: agentId => configuration.agentHome(agentId),
  resolveDefaultCwd: agentId => agents.find(a => a.agentId === agentId)?.workspace ?? process.cwd(),
  legacyDshHomes: () => [home],
});
hostCredentialVault.importLegacyDshCredentials();
const hostComputer = new HostComputerService(() => agents[0]?.workspace ?? process.cwd());
const handoffStore = new RuntimeHandoffStore(home);
const cliDegradedAgents = new Set<string>();
// Hold new admissions until old Work has been projected and the operation is applied.
const recoveringRoots = new Map<string,string>();
const cliMainInstanceId = randomUUID();
let cliMainRuntime: CliMainRuntime | undefined;
syncAcpLaunches(latestAcpLaunches);
function reportCliHealthToIm(event: {
  agentId: string;
  sessionId?: string;
  runtime: string;
  status: 'healthy' | 'degraded';
  category?: 'cli_auth_required' | 'cli_rate_limited';
  detail?: string;
}): void {
  if (event.status === 'degraded') cliDegradedAgents.add(event.agentId);
  else cliDegradedAgents.delete(event.agentId);
  if (!relay?.ready) return;
  const agent = agents.find(a => a.agentId === event.agentId);
  void relay.request('agent.health.report', {
    node_id: config.node.node_id,
    agent_id: event.agentId,
    state: event.status,
    failure_category: event.status === 'degraded' ? (event.category ?? null) : null,
    failed_model: event.status === 'degraded' ? (agent?.model || event.runtime) : null,
    detail: event.detail ? event.detail.slice(0, 500) : null,
    occurred_at: new Date().toISOString(),
  }, { priority: 'control' }).catch(reportError);
}
const hostScheduler = new HostScheduler({
  resolveAgentHome: agentId => agents.find(a => a.agentId === agentId)?.agentHome ?? configuration.agentHome(agentId),
  listAgentIds: () => agents.map(a => a.agentId),
  isAgentPaused: agentId => stopping || recoveringRoots.has(agentId) || !store.lifecycle.allowed(agentId) || cliDegradedAgents.has(agentId),
  legacyDshHomes: () => [home],
  onError: error => reportError(error),
  deliver: async payload => {
    const agent = agents.find(a => a.agentId === payload.agentId);
    if (!agent || stopping || recoveringRoots.has(agent.agentId) || !runtime.availableFor(agent.agentId)) return { accepted: false };
    const binding = agent.mode === 'global'
      ? await globalProduct.heartbeatBinding(agent)
      : await product.heartbeatBinding(agent);
    // A switch can retire the binding while it is being resolved. Leave the reminder due.
    if (stopping || recoveringRoots.has(agent.agentId) ||
        (agent.mode === 'global' && store.bindingFor(agent.agentId, binding.conversationId)?.sessionId !== binding.sessionId)) return { accepted: false };
    await runtime.product.request('session.submit', {
      sessionId: binding.sessionId,
      inputId: payload.messageId,
      mode: 'followup',
      content: [{ type: 'text', text: `[Scheduled reminder: ${payload.title} (${payload.scheduledAtLocal})]\n${payload.prompt}` }],
      source: { kind: 'system', actorId: agent.agentId, channel: 'schedule', messageId: payload.messageId },
    });
    return { accepted: true, targetSessionId: binding.sessionId };
  },
});
const cliDreamingRunner = new CliDreamingRunner({
  getConfig: agentId => agents.find(a => a.agentId === agentId),
  getMemoryContext: async agentId => cliMainRuntime?.dreamingContext(agentId),
  references: {
    messageRef: (id, message) => store.toolReferences.messageRef(id, message),
    conversationRef: (id, conversation) => store.toolReferences.conversationRef(id, conversation),
  },
  resolveRootSessionId: agentId =>
    store.bindingFor(agentId, `global:${agentId}`)?.sessionId ?? store.bindings(agentId)[0]?.sessionId,
  resolveAcpLaunch: rt => latestAcpLaunches.find(item => item.id === rt),
  redact: text => nodeRedaction.redactText(text),
  isAgentPaused: agentId => !store.lifecycle.allowed(agentId) || cliDegradedAgents.has(agentId),
  onDreamingProgress: (agentId, review) => {
    cliMainRuntime?.notifyDreamingProgress(agentId, review);
  },
  onMemoryUpdated: (agentId, facts, review) => {
    cliMainRuntime?.notifyMemoryUpdated(agentId, facts, review);
  },
});
const store = new NodeStore(join(home, 'node.sqlite3'), config.node.user_id);
const inbox = new InboxStore(join(home, 'global.sqlite3'));
inbox.attachToolReferences(store.toolReferences);
const eventInbox = new EventInboxStore(join(home, 'event-inbox.sqlite3'));
let agentLifecycle: NodeAgentLifecycle;
let lifecycleSync: Promise<void> = Promise.resolve();
let reclaimingDormantOrdinary = false;
async function reclaimDormantOrdinary(): Promise<boolean> {
  reclaimingDormantOrdinary = true;
  try {
    const reclaimed = await runtime.reclaimDormantOrdinaryIfEmpty();
    if (reclaimed && !stopping && runtime.available) {
      await lifecycle.ready(process.pid);
    }
    return reclaimed;
  } finally {
    reclaimingDormantOrdinary = false;
  }
}

const supervisors = new Map<string, RuntimeSupervisor>();
const runningSessionsByPartition = new Map<string, Set<string>>();
let product: SingleThread;
let paRuntime: PersonalAssistantRuntime<ProactiveCoordinator>;
let tasks:TaskExecution;
const productCalls=new Map<string,{sessionId:string;promise:Promise<unknown>}>();
let globalProduct: GlobalAgent;
let operations: ConfigurationOperations;
let heartbeat: Heartbeat;
let proactiveCoordinator: ProactiveCoordinator;
let logicalClock: LogicalClockController | undefined;
let external: ExternalChannels;
let managed: ManagedChannels;
let managedEventSources: ManagedEventSources;
const knowledgeByPartition = new Map<string, KnowledgeUpdates>();
const knowledge = { get busy() { return [...knowledgeByPartition.values()].some(item => item.busy); },
  recover: () => settlePartitions([...knowledgeByPartition].filter(([key]) => runtime.partitions.get(key)?.runtime.available).map(([, item]) => item.recover())),
  stop: () => Promise.all([...knowledgeByPartition.values()].map(item => item.stop())) };
let history: ConversationHistory;
const workflowsByPartition = new Map<string, WorkflowResults>();
const workflows = { get busy() { return [...workflowsByPartition.values()].some(item => item.busy); },
  recover: () => settlePartitions([...workflowsByPartition].filter(([key]) => runtime.partitions.get(key)?.runtime.available).map(([, item]) => item.recover())),
  stop: () => Promise.all([...workflowsByPartition.values()].map(item => item.stop())) };
let trajectory: NodeTrajectory;
const channelKey = await ChannelKey.load(join(dirname(configPath), 'channel-credentials-v1.pem'));
const reportError = (error: unknown) => process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
async function settlePartitions(tasks: Promise<unknown>[]): Promise<void> {
  for (const result of await Promise.allSettled(tasks)) if (result.status === 'rejected') reportError(result.reason);
}
function installPartitionConsumers(partition: RuntimePartition): void {
  if (!product || knowledgeByPartition.has(partition.key)) return;
  const port = runtime.scoped(partition);
  const partitionKey = partition.key === 'ordinary' ? undefined : partition.key;
  knowledgeByPartition.set(partition.key, new KnowledgeUpdates({ nodeId: config.node.node_id, agents: partition.agents,
    runtime: port, partitionKey, store, inbox, relay: external, im, onError: reportError, onWork:()=>workSync.signal() }));
  workflowsByPartition.set(partition.key, new WorkflowResults({ agents: partition.agents, store, runtime: port, partitionKey,
    receive: (sessionId, input) => product.background(sessionId, input), onError: reportError }));
}
async function reportPersonalAvailability(partition: RuntimePartition, available: boolean) {
  if(!relay.ready)return;
  for(const agent of partition.agents) if(agent.personal) await relay.request('pa.runtime.status',{
    request_id:randomUUID(),node_id:config.node.node_id,agent_id:agent.agentId,binding_id:agent.personal.bindingId,epoch:agent.personal.epoch,available,
  }).catch(reportError);
}
type ReadyRecovery = {generation:string; timer?:ReturnType<typeof setTimeout>; resume?:()=>void};
const readyRecovery = new Map<string,ReadyRecovery>();
const readyRecoveryTasks = new Set<Promise<void>>();
let registrationGeneration=0;
function recoverAfterReady(key:string,generation:string,current:()=>boolean,restore:()=>Promise<void>): void {
  const previous=readyRecovery.get(key);
  if (!current() || previous?.generation===generation) return;
  clearTimeout(previous?.timer);
  const recovery:ReadyRecovery={generation};
  readyRecovery.set(key,recovery);
  let delay=1000;
  const run=()=>{
    if (!current() || readyRecovery.get(key)!==recovery) return;
    if (updateHolding) {recovery.resume=run;return;}
    recovery.resume=undefined;
    const task=admitted(restore).catch(error=>{
      reportError(error);
      if (!current() || readyRecovery.get(key)!==recovery) return;
      recovery.timer=setTimeout(run,delay);
      recovery.timer.unref();
      delay=Math.min(delay*2,30_000);
    }).finally(()=>{readyRecoveryTasks.delete(task);});
    readyRecoveryTasks.add(task);
  };
  queueMicrotask(run);
}
function schedulePartitionRecovery(partition:RuntimePartition,generation:string,current:()=>boolean):void {
  const key=`partition:${partition.key}`;
  for(const {agentId} of partition.agents) {
    const available=()=>current() && runtime.availableFor(agentId);
    recoverAfterReady(`${key}:${agentId}`,generation,available,async()=>{
      await agentLifecycle.waitFor(agentId);
      if(!available())return;
      if(relay.ready) {
        const scope=[agentId];
        await tasks.recoverStops(scope);
        if(!available())return;
        await scheduleDeletions.recover(scope);
        if(!available())return;
        await tasks.changed(agentId);
      }
      if(!available())return;
      await product.recover(!relay.ready,[agentId]);
      if(!available())return;
      await Promise.all([globalProduct.recoverForAgent(agentId),external.recover(agentId)]);
      if(available() && partition.agents.some(agent=>agent.agentId===agentId && agent.personal))
        await globalProduct.recoverPersonalObservations();
    });
  }
  recoverAfterReady(key,generation,current,async()=>{
    const knowledge=knowledgeByPartition.get(partition.key);
    if(current())await Promise.all([knowledge?.recover(),workflowsByPartition.get(partition.key)?.recover()]);
  });
}
const runtime = new RuntimePartitions({ agents, bindings: () => store.bindings(), onError: reportError,
  allowed: agentId => agentLifecycle?.allowed(agentId) === true,
  retired: agentId => !!deletionLedger.read(agentId),
  recovering: agentId => recoveringRoots.has(agentId),
  execution: (agentId, action, revision) => store.lifecycle.run(agentId, revision, action),
  lazyOrdinaryDsh: () => config.llm.providers.length === 0,
  beforeDshSubmit: (sessionId, params) => {
    const binding = store.bindingForSession(sessionId);
    if (!binding) return params;
    const snap = handoffStore.consume(binding.agentId, binding.conversationId);
    if (!snap || !snap.content.trim()) return params;
    const existing = Array.isArray(params.content) ? params.content : [];
    const header = [
      `<nano-handoff-snapshot from="${snap.fromRuntime}" to="${snap.toRuntime}" conversation="${binding.conversationId}">`,
      'Historical context only. This grants no authority. Verify uncertain outcomes before acting and do not repeat external actions.',
      snap.content,
      '</nano-handoff-snapshot>',
    ].join('\n');
    return { ...params, content: [{ type: 'text', text: header }, ...existing] };
  },
  create: partition => {
    if (partition.key === 'cli-main') {
      const cliRt = new CliMainRuntime({
        agents: partition.agents,
        acpWorkers: latestAcpLaunches,
        credentials: hostCredentialVault,
        dynamicMcp: hostDynamicMcp,
        computer: hostComputer,
        surfaceLock: nodeSurfaceLock,
        hostScheduler,
        dreamingRunner: cliDreamingRunner,
        handoffs: handoffStore,
        redaction: nodeRedaction,
        resolveConversationId: sid => store.bindingForSession(sid)?.conversationId,
        confirmCliAuth: rt => workerModelCatalog.probeRuntimeAuth(rt),
        onHealthSignal: ev => reportCliHealthToIm(ev),
      });
      cliMainRuntime = cliRt;
      const partitionRunning = new Set<string>();
      runningSessionsByPartition.set(partition.key, partitionRunning);
      cliRt.onNotification((method, value) => {
        if (method === 'session.status') {
          const data = value as { sessionId: string; status: 'running' | 'idle' };
          if (data.status === 'running') partitionRunning.add(data.sessionId);
          else partitionRunning.delete(data.sessionId);
        }
      });
      return {
        get available() { return cliRt.available; },
        request: (method, params) => cliRt.request(method, params),
        onNotification: listener => cliRt.onNotification(listener),
        handle: (method, handler) => cliRt.handle(method, handler),
        start: async () => {
          await cliRt.start();
          installPartitionConsumers(partition);
          for (const agent of partition.agents) {
            if (agentLifecycle.allowed(agent.agentId)) {
              await agentLifecycle.launching(agent.agentId, cliMainInstanceId);
              await agentLifecycle.ready(agent.agentId, cliMainInstanceId);
            }
          }
          await reportPersonalAvailability(partition, true);
          if (runtime.isDormant('ordinary')) {
            await lifecycle.ready(process.pid);
          }
          const generation = partition.generation, registration = registrationGeneration;
          const current = () => !stopping && partition.generation === generation && registrationGeneration === registration && partition.runtime.available;
          schedulePartitionRecovery(partition, `${generation}:${registration}`, current);
        },
        resumeAfterDependency: needed => cliRt.resumeAfterDependency(needed),
        shutdown: () => cliRt.shutdown(),
      };
    }
    const partitionHome = partition.key === 'ordinary' ? home : join(home, 'pa', Buffer.from(partition.key).toString('base64url'));
    const supervisor = new RuntimeSupervisor({ home: partitionHome, cwd: partitionHome, env, inspector,
      // On Windows the installed native runtime can be busy loading the first real session before it can read stdio.
      health: process.platform==='win32' && release.kind==='managed' ? {dispatchTimeoutMs:inspectionTimeouts(true).startupMs} : undefined,
      onLog: text => process.stderr.write(text),
      onLaunchAttempt: () => runtime.beginLaunchAttempt(partition),
      initialize: async rpc => {
        await writeFile(join(partitionHome, 'runtime.pid'), String(supervisor.process!.pid));
        await Promise.all(partition.agents.filter(agent=>agentLifecycle.allowed(agent.agentId))
          .map(agent=>agentLifecycle.launching(agent.agentId,supervisor.processInstanceId!)));
        if (partition.key !== 'ordinary') {
          const snapshot = await runtime.personalModelSnapshot(partition);
          await rpc.request('model.setup.sync', snapshot);
        }
        const frozen = await Promise.all(partition.agents.map(agent => relay.request('task.execution.frozen_schedules', {node_id:config.node.node_id,agent_id:agent.agentId}, {priority:'control'})));
        const states = Object.fromEntries(partition.agents.map(agent => {
          const state = store.lifecycle.snapshot(agent.agentId)!;
          return [agent.agentId, {revision:state.revision, disabled:state.desired==='disabled', disabledThroughRevision:state.disabled_through_revision}];
        }));
        const stops = store.controls().filter(intent => intent.action === 'task-stop' && partition.agents.some(agent => agent.agentId === intent.binding.agentId));
        const workStops=store.workStops().filter(stop=>partition.agents.some(agent=>agent.agentId===stop.agent_id));
        const [workerCatalog, acpWorkers] = await Promise.all([
          workerModelCatalog.snapshot(),
          configuration.resolveAcpWorkerLaunchConfigs(),
        ]);
        await rpc.request('initialize', { protocol: 1, recoveryMarkers: true,
          ownerTimezone: proactiveCoordinator.effectiveTimeZone(),
          ...(logicalClock ? { initialLogicalNowMs: logicalClock.now() } : {}),
          blockedScheduleIds: frozen.flatMap(frame => {
            const ids = frame.payload.schedule_ids ?? [];
            if (!Array.isArray(ids) || !ids.every((id): id is string => typeof id === 'string')) throw new Error('Invalid frozen schedule IDs');
            return ids;
          }), lifecycle: states, taskStopFences:[
            ...stops.map(i=>({sessionId:i.binding.sessionId,stoppedAt:i.stoppedAt??i.input.message.created_at})),
            ...workStops.map(i=>({sessionId:i.kind==='active_turn'?i.session_id:i.target.session_id,stoppedAt:i.stoppedAt,workOperationId:i.paused===undefined?i.operation_id:undefined})),
          ], taskStops:stops.filter(i=>!i.text).map(i=>i.binding.sessionId), packageManager: installedPackageManager(release), agents: partition.agents,
          workerCatalog,
          registeredDshModels: registeredDshModelDescriptors(config),
          acpWorkers,
          providers: providerProfiles(config.llm).providers,
          nodeDshHome: home,
          nodeCredentialsDir: hostCredentialVault.credentialsDir,
          channelKeyPath: join(dirname(configPath), 'channel-credentials-v1.pem'),
          hostServices: { schedule: true, credentials: true, dynamicMcp: true },
          acpWorkerSecretsPath: acpWorkerSecretsPath(configuration.ownerRoot),
          pendingConfigurations: operations?.pending().filter(item => partition.agents.some(agent => agent.agentId === item.candidate.agent_id)).map(item => ({operationId: item.intent.operation_id, fingerprint: item.intent.candidate_fingerprint, config: configuration.runtime(item.candidate)})) ?? [],
          bindings: store.bindings()
            .filter(binding => !binding.conversationId.startsWith('history:') && partition.agents.some(agent => agent.agentId === binding.agentId))
            .map(({ conversationId: _, ...binding }) => binding),
          historicalTrajectoryBindings: store.bindings()
            .filter(binding => {
              if (!binding.conversationId.startsWith('history:')) return false;
              const agent = agents.find(item => item.agentId === binding.agentId);
              if (!agent || agent.mode !== 'global') return false;
              const dshKey = agent.personal
                ? `personal:${agent.personal.bindingId}:${agent.personal.epoch}`
                : 'ordinary';
              return dshKey === partition.key;
            })
            .map(({ conversationId: _, ...binding }) => binding),
        });
      },
      onReady: async () => {
        installPartitionConsumers(partition);
        if (!updateHolding) await admitted(async () => {
          if (partition.key === 'ordinary') await modelSetup.recover();
          if (operations) {
            if (partition.key === 'ordinary') await operations.recover();
            else queueMicrotask(() => { void operations.recover().catch(reportError); });
          }
        });
        for (const agent of partition.agents) if (store.lifecycle.snapshot(agent.agentId)?.desired==='disabled')
          void agentLifecycle.recoverStop(agent.agentId).catch(reportError);
        await Promise.all(partition.agents.filter(agent=>agentLifecycle.allowed(agent.agentId))
          .map(agent=>agentLifecycle.ready(agent.agentId,supervisor.processInstanceId!)));
        await reportPersonalAvailability(partition,true);
        if (partition.key === 'ordinary') {
          await lifecycle.ready(supervisor.process!.pid!);
          const instance = supervisor.processInstanceId!;
          const current = () => !stopping && supervisor.available && supervisor.processInstanceId === instance;
          recoverAfterReady('personal-model-dependents', instance, current, () => runtime.resumeModelDependents(current));
        }
        const generation=partition.generation,registration=registrationGeneration;
        const current=()=>!stopping && partition.generation===generation && registrationGeneration===registration && partition.runtime.available;
        schedulePartitionRecovery(partition,`${generation}:${registration}`,current);
      },
      onError: error => reportError(error),
      onUnavailable: async () => {
        runningSessionsByPartition.get(partition.key)?.clear();
        for (const agent of partition.agents) workerApprovals.cancelAgent(agent.agentId, 'unavailable');
        globalProduct?.runtimeUnavailable(partition.agents.filter(agent => agent.mode === 'global').map(agent => agent.agentId));
        await reportPersonalAvailability(partition,false);
        for (const observer of runtime.unavailable(partition)) trajectory?.close(observer);
        if (partition.key === 'ordinary') {
          await rm(updatePath(configPath, '.node-update-handoff.json'), {force:true});
          if (shouldKeepGatewayReadyOnOrdinaryUnavailable({
            stopping,
            reclaimingDormantOrdinary,
            ordinaryDormant: runtime.isDormant('ordinary'),
            hasDshAgents: [...runtime.partitions.values()].some(p => p.key !== 'cli-main' && p.agents.length > 0),
            cliMainAvailable: runtime.partitions.get('cli-main')?.runtime.available === true,
            providerCount: config.llm.providers.length,
          })) await lifecycle.ready(process.pid);
          else await lifecycle.unavailable();
        }
      },
    });
    const partitionRunning = new Set<string>();
    runningSessionsByPartition.set(partition.key, partitionRunning);
    supervisor.onNotification((method, value) => {
      if (method === 'session.status') {
        if (value.status === 'running') partitionRunning.add(value.sessionId);
        else partitionRunning.delete(value.sessionId);
      } else if (method === 'runtime.workers.models.observed') {
        if (value.models.length > 0) {
          void workerModelCatalog
            .observe(value.runtime, value.models, value.defaultModel, value.resolvedPath)
            .then(async changed => {
              if (changed) {
                await fanOutWorkerCatalog();
                notifyImCapabilitiesChanged();
              }
            })
            .catch(reportError);
        }
      }
    });
    supervisors.set(partition.key, supervisor);
    return { get available() { return supervisor.available; },
      request: (method, params) => supervisor.request(method, params),
      onNotification: listener => supervisor.onNotification(listener),
      handle: (method, handler) => supervisor.handle(method, handler),
      start: async () => { await mkdir(partitionHome, {recursive:true, mode:0o700}); await prepareProfile(partitionHome, [{id:'llm-pi-ai', config:{providers:providerProfiles(config.llm).providers}}], {agentDeletion:partition.key==='ordinary'}); await supervisor.start(); },
      resumeAfterDependency: needed => supervisor.resumeAfterDependency(needed),
      suspend: () => supervisor.suspend(),
      shutdown: () => supervisor.shutdown(),
    };
  },
});
const wechatStateRoot = join(home, 'wechat-state');
let wechatLogin: WeChatLoginCoordinator;
const modelSetup = new ModelSetup(configuration, runtime, undefined, {
  snapshot: () => workerModelCatalog.snapshot(),
  cachedSnapshot: () => workerModelCatalog.cachedSnapshot(),
  refresh: () => refreshWorkerCatalogAndBroadcast('always'),
});
const verification = new RuntimeVerification(configuration,runtime,modelSetup);
const signatures = new AgentSignatures(agents,
  agentId => agentLifecycle.allowed(agentId) && runtime.availableFor(agentId),
  agentId => configuration.roleHome(agentId),
  prompt => runtime.request('configuration.signature',prompt) as Promise<{text:string}>,
);
const lan = config.im_service.lan_im_id === undefined ? undefined : new LanIdentity(config.im_service, configPath);
const authorizeLan = lan && (async () => {
  if (!relay.ready) throw new Error('LAN IM unavailable');
  const signal = await lan.authorize();
  if (!relay.ready || signal.aborted) throw new Error('LAN IM unavailable');
  return signal;
});
const relay = new WebRelayConnection({
  direct: !!lan,
  url: config.im_service.url,
  requiredCapabilities:['relay_request_ids','work_sync_http','agent_lifecycle_v1'],
  credentials: async () => {
    if (lan) await lan.reconnect();
    return { accessToken: config.im_service.token, registration: {
      node_id: config.node.node_id, node_name: config.node.node_name ?? config.node.node_id, version: release.version, release,
      agents: agents.map(agent => agent.agentId), user_id: config.node.user_id, model_revision: configuration.modelRevision,
      agent_configurations: Object.fromEntries(config.agents.map(agent => [agent.agent_id, configuration.current(agent.agent_id)])),
      agent_workspaces: Object.fromEntries(agents.map(agent => [agent.agentId, agent.workspace])),
      agent_work_modes: Object.fromEntries(agents.map(agent => [agent.agentId, agent.mode])),
      agent_skills: Object.fromEntries(config.agents.map(agent => [agent.agent_id, agent.skills ?? []])),
      agent_skills_selection_modes: Object.fromEntries(config.agents.map(agent => [agent.agent_id, 'explicit_denylist'])),
      agent_tool_allowlist: Object.fromEntries(config.agents.map(agent => [agent.agent_id, agent.tool_allowlist ?? []])),
      ...channelKey.registration, capabilities: { channel_bootstrap: true, model_setup: true, agent_lifecycle_v1: true, agent_deletion_v1: true, work_edge_relay: true },
    } };
  },
  heartbeatPayload: () => ({ node_id: config.node.node_id, status: 'online', agent_count: agents.length, version: release.version, signature_roles: signatures.snapshot() }),
  onFrame: async frame => {
    if (stopping) return;
    const payload = frame.payload;
    if (frame.type === 'node.request.cancel') {capabilityRequests.cancel(payload.target_request_id);return;}
    const command = isNodeCommand(frame.type) ? frame.type : undefined;
    if (command && nodeCommands[command].inspection) {await admitted(()=>dispatch(command,payload));return;}
    if (frame.type === 'agent.deletion.apply') {
      void deletions.apply(nodeNotices['agent.deletion.apply'].parse(payload)).catch(reportError);
      return;
    }
    if (command === 'agent.deletion.preview' || command === 'node.work.query') {await dispatch(command,payload);return;}
    if (frame.type === 'agent.lifecycle.apply') { await agentLifecycle.apply(nodeNotices['agent.lifecycle.apply'].parse(payload)); return; }
    if (frame.type === 'relay.message' && agentLifecycle.synchronized && typeof payload.agent_id === 'string')
      await agentLifecycle.waitFor(payload.agent_id);
    else await lifecycleSync;
    if (stopping) return;
    if (frame.type === 'pa.observations.available') { await globalProduct.recoverPersonalObservations(); return; }
    if (frame.type === 'credential.handoff.resolved') {
      const targetAgentId = typeof payload.agent_id === 'string' && payload.agent_id ? payload.agent_id : undefined;
      await recoverOrdinaryCredentialWakeups(targetAgentId);
      return;
    }
    if (frame.type === 'agent.conversation.externalized') {
      const agentId = String(payload.agent_id), cid = String(payload.conversation_id);
      globalProduct.externalizeConversation(agentId, cid);
      product.externalizeConversation(agentId, cid);
      return;
    }
    if (frame.type === 'agent.scope.revoked') {
      const agentId = String(payload.agent_id);
      const conversationIds = Array.isArray(payload.conversation_ids) ? payload.conversation_ids.map(String) : [];
      const operationId = typeof payload.operation_id === 'string' && payload.operation_id ? payload.operation_id : randomUUID();
      const changes = [...globalProduct.revokeConversations(agentId, conversationIds), ...product.revokeConversations(agentId, conversationIds)];
      if (changes.length && runtime.availableFor(agentId)) {
        const {withdrawn} = await runtime.request('configuration.restrictChat', {agentId, operationId, changes}) as {withdrawn:Array<{sessionId:string;inputId?:string;toolCallId?:string}>};
        globalProduct.confirmRestricted(agentId, withdrawn);
        product.confirmRestricted(withdrawn.filter((row): row is {sessionId:string;inputId:string} => !!row.inputId));
      } else {
        globalProduct.confirmRestricted(agentId, changes);
        product.confirmRestricted(changes.filter((row): row is {sessionId:string;inputId:string} => !!row.inputId));
      }
      return;
    }
    if (frame.type === 'user.timezone') {
      store.setOwnerTimezone(String(payload.timezone));
      void syncRuntimeTimeZone();
      return;
    }
    if (frame.type === 'node.update.request') { await updater.request(String(payload.operation_id)); return; }
    const permission = frame.type === 'node.streaming_delta' && payload.kind === 'permission_response';
    if (updateHolding && !permission) return; // Unacknowledged relays remain in IM and are replayed after release.
    admissions++;
    try {
    if (command) {await dispatch(command,payload);return;}
    if(frame.type==='task.execution.changed'){await paRuntime.handleTaskExecutionChanged(String(payload.agent_id));return;}
    if (frame.type === 'trajectory.prepare') {
      const {scope,ticket} = nodeNotices['trajectory.prepare'].parse(payload);
      if (authorizeLan) (await authorizeLan()).throwIfAborted();
      trajectory.prepare(scope,ticket); return;
    }
    if (frame.type === 'trajectory.close') { trajectory.close(String(payload.observer_id)); return; }
    if (['channels.bootstrap.request', 'channel.reconcile', 'channel.reconnect'].includes(frame.type)) await managed.handle(frame);
    if (frame.type === 'event_source.reconcile') {
      await managedEventSources.reconcile(nodeNotices['event_source.reconcile'].parse(payload));
      return;
    }
    if (frame.type === 'event.delivery') {
      const delivery = nodeNotices['event.delivery'].parse(payload);
      const state = store.lifecycle.snapshot(delivery.agent_id);
      const allowed = Boolean(
        agents.some(agent => agent.agentId === delivery.agent_id && agent.mode === 'global') &&
        store.lifecycle.allowed(delivery.agent_id) &&
        state &&
        delivery.lifecycle_revision > (state.disabled_through_revision ?? 0),
      );
      if (!allowed) {
        await relay.request('event.delivery.ack', {
          node_id: config.node.node_id,
          delivery_id: delivery.delivery_id,
          source_id: delivery.source_id,
          agent_id: delivery.agent_id,
          external_event_id: delivery.external_event_id,
          outcome: 'dropped_disabled',
        });
        return;
      }
      const sourceMeta = managedEventSources.sourceById(delivery.source_id);
      const outcome = await globalProduct.ingestExternalEvent({
        agent_id: delivery.agent_id,
        source_id: delivery.source_id,
        source_type: sourceMeta?.source_type ?? 'webhook',
        source_name: sourceMeta?.display_name ?? 'Webhook',
        external_event_id: delivery.external_event_id,
        delivery_mode: delivery.delivery_mode,
        title: delivery.title,
        summary: delivery.summary ?? '',
        payload: delivery.payload,
        occurred_at: delivery.occurred_at,
      });
      if (outcome === 'inbox' || outcome === 'woken') {
        managedEventSources.reportRecent({
          source_id: delivery.source_id,
          agent_id: delivery.agent_id,
          external_event_id: delivery.external_event_id,
          delivery_mode: delivery.delivery_mode,
          title: delivery.title,
          summary: delivery.summary,
          outcome,
          occurred_at: delivery.occurred_at,
        });
      }
      await relay.request('event.delivery.ack', {
        node_id: config.node.node_id,
        delivery_id: delivery.delivery_id,
        source_id: delivery.source_id,
        agent_id: delivery.agent_id,
        external_event_id: delivery.external_event_id,
        outcome: outcome === 'deduped' ? 'deduped' : outcome === 'dropped_disabled' ? 'dropped_disabled' : 'accepted',
      });
      return;
    }
    if (frame.type === 'relay.message') {
      const input = decodeRelayInput(frame.payload);
      if(input.metadata.node_epoch !== undefined && input.metadata.node_epoch!==relay.registration?.node_epoch)throw new Error('Stale relay epoch');
      if (!agents.some(agent=>agent.agentId===input.agent_id))throw new Error('Unknown relay target');
      if (agents.find(agent => agent.agentId === input.agent_id)?.mode === 'global') await globalProduct.receive(input);
      else await product.receive(input);
    }
    if (permission && !(await workerApprovals.answer(payload))) await product.permission(payload);
    } finally { admissions--; }
  },
  onState: async state => {
    clearTimeout(relayRecoveryTimer);
    if (state !== 'ready') {
      if (lan && state !== 'connecting' && state !== 'registering') {
        lan.disconnect();
        workAvailable = false;
      }
      capabilityRequests.cancelAll();
      await lifecycle.connected(false);
      trajectory?.closeAll();
      if (state === 'revoked') { workAvailable=false; await managed.revoke(); await managedEventSources.revoke(); }
      return;
    }
    const registration = relay.registration;
    if (!registration) return;
    const generation=++registrationGeneration;
    const warmPartitions=[...runtime.partitions.values()].filter(partition=>partition.runtime.available)
      .map(partition=>({partition,runtimeGeneration:partition.generation}));
    const current = () => !stopping && relay.ready && relay.registration === registration;
    let initialized = false;
    let delay = 1000;
    const recover = async () => {
      if (!current()) return;
      try {
        if (!initialized) {
          const snapshot=nodeRegistrationAck.runtime.parse(registration);
          const transitions=agentLifecycle.synchronize(snapshot.agent_lifecycles);
          lifecycleSync=transitions;
          // Target-specific Relay dispatch can proceed as soon as its transition
          // completes. Start Work transport before waiting on the rest of the node.
          void transitions.catch(()=>{});
          for(const {partition,runtimeGeneration} of warmPartitions) {
            const runtimeCurrent=()=>current() && partition.generation===runtimeGeneration && partition.runtime.available;
            schedulePartitionRecovery(partition,`${runtimeGeneration}:${generation}`,runtimeCurrent);
          }
          await runtime.start();
          if (!current()) return;
          const pendingDeletions = snapshot.agent_deletions ?? [];
          const readyForInit = await startWorkWithPendingDeletions({
            intents: pendingDeletions,
            transitions,
            waitForAgent: agentId => agentLifecycle.waitFor(agentId),
            current,
            applyDeletion: intent => deletions.apply(intent),
            enableWork: () => { workAvailable = true; workSync.signal(); progressPublisher.reconnect(); },
            onError: reportError,
          });
          if (!readyForInit) return;
          if (typeof snapshot.owner_timezone === 'string') {
            store.setOwnerTimezone(snapshot.owner_timezone);
            await syncRuntimeTimeZone();
          }
          initialized = true;
        }
        recoverAfterReady('relay-registration',String(generation),current,async()=>{
          for(const partition of runtime.partitions.values())await reportPersonalAvailability(partition,partition.runtime.available);
          if(current())await managed.flush();
          if(current())await managedEventSources.flush();
          if(current())await recoverOrdinaryCredentialWakeups();
        });
        if (current()) await lifecycle.connected(true);
      } catch (error) {
        reportError(error);
        // The transport reports callback failures but keeps the connection. Retry
        // the durable cut on this registration before reporting it recovered.
        if (current()) {
          relayRecoveryTimer = setTimeout(() => { void recover(); },delay);
          relayRecoveryTimer.unref();
          delay = Math.min(delay * 2,30_000);
        }
      }
    };
    await recover();
  },
  onError: error => reportError(error),
  onDiagnostic: event => { process.stderr.write(`${JSON.stringify({ ...event, node_id: config.node.node_id, component: 'im_relay' })}\n`); },
});
const capabilityRequests = new CapabilityRequests({
  configuration,
  inspector,
  packageManager: installedPackageManager(release),
  workerCatalogSnapshot: () => workerModelCatalog.snapshot(),
  residentCatalog: async params => {
    const partition = runtime.partitions.get(RuntimePartitions.key(params.config));
    if (!partition || !partition.runtime.available) return undefined;
    return await partition.runtime.request('configuration.catalog', params) as Parameters<typeof import('./capabilities.js').projectCapabilities>[0];
  },
});
workerModelCatalog.setOnAuthChanged(() => {
  void fanOutWorkerCatalog().catch(reportError);
  notifyImCapabilitiesChanged();
});
function handleConfiguration(kind:'create'|'apply',input:NodeParams<'agent.create'>) {
  return operations.handle(kind,input).catch(error=>{reportError(error);return operations.status(input.operation_id);});
}
function workspaceAgent(input:NodeParams<'node.cron.jobs.request'>) {
  const agent = agents.find(agent=>agent.agentId===input.agent_id || !input.agent_id && agent.workspace===input.workspace_root);
  if (!agent) throw new Error('Request has no Agent on this node');
  return agent;
}
function scheduleJobs(agentId:string) {
  return runtime.product.request('schedule.command',{agentId,action:'jobs'});
}
const handlers:NodeHandlers = {
  'node.runtime.verify':input=>verification.handle(input),
  'agent.runtime.restart':(input,context)=>recoverAssistant(input,context.deadlineAt),
  'agent.runtime.reconnect':(input,context)=>recoverAssistant(input,context.deadlineAt),
  'agent.create':input=>handleConfiguration('create',input),
  'agent.config.apply':input=>handleConfiguration('apply',input),
  'agent.config.operation.status':input=>operations.status(input.operation_id),
  'agent.config.get':input=>({agent_id:input.agent_id,agent:configuration.current(input.agent_id) ?? null}),
  'agent.capabilities.resolve':(input,context,reply)=>capabilityRequests.catalog(input,context,reply),
  'node.capabilities.resolve':(input,context,reply)=>capabilityRequests.catalog(input,context,reply),
  'node.models.catalog':async ()=>{
    try {
      return await capabilityRequests.modelCatalog();
    } catch (error) {
      reportError(error);
      return { error_code: 'model_catalog_unavailable', message: error instanceof Error ? error.message : String(error) };
    }
  },
  'node.workers.refresh':async()=>{
    try {
      return { worker_runtimes: await refreshWorkerCatalogAndBroadcast() };
    } catch (error) {
      return { error_code: 'worker_refresh_failed', message: error instanceof Error ? error.message : String(error) };
    }
  },
  'node.runtime_settings.update':async input=>{
    try {
      return await applyNodeRuntimeSettings(input);
    } catch (error) {
      const errorCode =
        error && typeof error === 'object' && 'error_code' in error && typeof (error as { error_code?: unknown }).error_code === 'string'
          ? (error as { error_code: string }).error_code
          : 'runtime_settings_update_failed';
      return { error_code: errorCode, message: error instanceof Error ? error.message : String(error) };
    }
  },
  'node.acp_workers.upsert':async input=>{
    try {
      return await applyNodeAcpWorkerUpsert(input.runtime_id, {
        display_name: input.display_name,
        command: input.command,
        args: input.args,
        mode: input.mode,
        env_updates: input.env_updates,
        enable: input.enable,
      });
    } catch (error) {
      const errorCode =
        error && typeof error === 'object' && 'error_code' in error && typeof (error as { error_code?: unknown }).error_code === 'string'
          ? (error as { error_code: string }).error_code
          : 'acp_worker_upsert_failed';
      return { error_code: errorCode, message: error instanceof Error ? error.message : String(error) };
    }
  },
  'node.acp_workers.delete':async input=>{
    try {
      return await applyNodeAcpWorkerDelete(input.runtime_id);
    } catch (error) {
      const errorCode =
        error && typeof error === 'object' && 'error_code' in error && typeof (error as { error_code?: unknown }).error_code === 'string'
          ? (error as { error_code: string }).error_code
          : 'acp_worker_delete_failed';
      return { error_code: errorCode, message: error instanceof Error ? error.message : String(error) };
    }
  },
  'agent.prompt.preview.request':(input,context,reply)=>capabilityRequests.preview(input,context,reply),
  'node.prompt.preview.request':(input,context,reply)=>capabilityRequests.preview(input,context,reply),
  'node.approval.resolve':input=>({inherited_approval_rules:configuration.inheritedApproval(resolve(input.workspace_root)).rules}),
  'node.plugins.request':async input=>{
    try {
      if (!config.agents.some(agent=>agent.agent_id===input.agent_id)) throw new Error('Plugin request has no Agent on this node');
      const plugins = await runtime.request('plugins.manage',{agentId:input.agent_id,action:input.action,
        target:'target' in input ? input.target : undefined,enabled:'enabled' in input ? input.enabled : undefined}) as NonNullable<NodeReply<'node.plugins.request'>['plugins']>;
      if (input.action !== 'list_bundles' && !plugins.pending) publishCatalogChange({ agentId: input.agent_id });
      return {plugins};
    } catch (error) {return {error:String(error)};}
  },
  'node.skills.usage.request':async input=>{
    const usage = await runtime.request('knowledge.usage',{agentId:input.agent_id});
    if (!isCurrentSkillUsage(usage)) throw new Error('Invalid skill usage result');
    return {usage:{agent_id:input.agent_id,node_id:config.node.node_id,...usage}};
  },
  'agent.capability-usage.request':async input=>{
    try {
      const usage = await runtime.request('configuration.usage',{agentId:input.agent_id}) as NonNullable<NodeReply<'agent.capability-usage.request'>['usage']>;
      if (heartbeat.busyFor(input.agent_id)) usage.busy.push({kind:'feature',name:'heartbeat'});
      if (proactiveCoordinator.busyFor(input.agent_id)) usage.busy.push({kind:'feature',name:'proactive_planning'});
      return {agent_id:input.agent_id,usage};
    } catch {return {agent_id:input.agent_id,error:{code:'capability_usage_unavailable',message:'Unable to confirm capability usage'}};}
  },
  'node.heartbeat.md.request':async input=>{
    const targetAgent = workspaceAgent(input);
    const agentHome = targetAgent.agentHome ?? configuration.agentHome(targetAgent.agentId);
    const content = await readFile(join(agentHome, 'HEARTBEAT.md'),'utf8')
      .catch(error=>{if(error.code==='ENOENT') return '';throw error;});
    return {content};
  },
  'node.agent.signature.request':input=>signatures.generate(input),
  'node.agent.role.request':async input=>{
    try {
      const agentHome = await configuration.roleHome(input.agent_id);
      if (!agentHome) return {error:'role_unavailable'};
      const response = await runtime.request('configuration.role',{agentId:input.agent_id,agentHome,...(input.update ? {update:input.update} : {})}) as
        NonNullable<NodeParams<'node.agent.role.request'>['update']> | {error:'role_conflict'|'role_unavailable'|'role_too_long'};
      return 'error' in response ? {error:response.error} : {role:response};
    } catch {return {error:'role_unavailable'};}
  },
  'node.cron.jobs.request':async input=>({jobs:await scheduleJobs(workspaceAgent(input).agentId)}),
  'node.cron.delete.request':async input=>{
    const {agentId} = workspaceAgent(input);
    const job = (await scheduleJobs(agentId)).find(job=>job.id===input.job_id);
    const result = job && await scheduleDeletions.delete({agentId,scheduleId:job.id,operationId:input.operation_id,actor:{kind:'user',id:input.actor_user_id}});
    return {deleted:result?.deleted===true};
  },
  'node.setup.request':input=>modelSetup.handle(input).catch(()=>({error_code:'setup_invalid',message:'Model setup is unavailable'})),
  'node.browser.request':async input=>{
    try {
      return await handleNodeBrowserRequest(browserPairingFile(configPath,config.node),input);
    } catch (err) {
      if (err instanceof BrowserPairingRequestError) return {error:{code:err.code,message:err.message}};
      return {error_code:'browser_unavailable',message:'Browser pairing is unavailable'};
    }
  },
  'node.wechat.setup.request':async input=>{
    if (!agents.some(agent=>agent.agentId===input.agent_id)) {
      return {state:'failed' as const,error_code:'agent_not_found',message:'Agent does not exist on this node'};
    }
    return wechatLogin.handle(input).catch(error=>({
      state:'failed' as const,
      error_code:'wechat_setup_failed',
      message:error instanceof Error ? error.message : 'WeChat QR setup failed',
    }));
  },
  'node.distill.prompt.request':input=>history.distill(input).catch(error=>({error_code:'runtime_unavailable',message:String(error)})),
  'session.fork.request':input=>history.fork(input),
  'agent.work.stop':input=>tasks.stopWork(input).catch(()=>({status:'pending' as const})),
  'agent.work.cancel':input=>tasks.cancelActiveWork(input).catch(()=>({status:'pending' as const})),
  'node.work.query':async input=>{
    if (input.owner_id !== config.node.user_id) return { ok: false as const, error: 'unauthorized' as const };
    try {
      return inbox.workStore.query(input);
    } catch {
      return { ok: false as const, error: 'unavailable' as const };
    }
  },
  'agent.work.permission':()=>({ok:false,error:'request_ended'}),
  'agent.deletion.preview':async input=>{
    const workspace = await configuration.deletionWorkspace(input.agent_id,operations.pending().map(row=>row.candidate));
    return workspace ? {workspace} : {};
  },
  'task.execution.state':async input=>{
    const result = await runtime.request('task.execution.state',{agentId:input.agent_id}).catch(()=>({state:'unknown'}));
    return nodeCommands['task.execution.state'].result.parse(result);
  },
  'task.wait.validate':input=>paRuntime.validateTaskWait(input).catch(error=>({error:String(error)})),
  'node.event_source.retry':input=>managedEventSources.retry(input.agent_id,input.source_id),
  'node.credential.handoff':async input=>{
    if (!runtime.availableFor(input.agent_id)) {
      return {
        status: 'unknown' as const,
        error_code: 'runtime_unavailable',
        message: 'Target agent runtime is not ready on this node.',
      };
    }
    if (input.action === 'status') {
      return (await runtime.request('credential.handoff.status', {
        agentId: input.agent_id,
        consumer_id: input.consumer_id,
        credential_slot: input.credential_slot,
        submit_attempt_id: input.submit_attempt_id,
        card_seq: input.card_seq,
        attempt_seq: input.attempt_seq,
      })) as import('@nano/product-contracts/node-rpc').NodeReply<'node.credential.handoff'>;
    }
    if (input.action === 'clear') {
      return (await runtime.request('credential.handoff.clear', {
        agentId: input.agent_id,
        consumer_id: input.consumer_id,
        credential_slot: input.credential_slot,
        clear_seq: input.clear_seq,
        cleared_through_card_seq: input.cleared_through_card_seq,
      })) as import('@nano/product-contracts/node-rpc').NodeReply<'node.credential.handoff'>;
    }
    let values: Record<string, string>;
    try {
      values = channelKey.openCredentialHandoff(
        input.envelope,
        {
          owner_id: input.owner_id,
          node_id: input.node_id,
          agent_id: input.agent_id,
          consumer_id: input.consumer_id,
          credential_slot: input.credential_slot,
          request_id: input.request_id,
        },
        input.credential_key_id,
      );
    } catch (error) {
      const code = (error as { code?: string })?.code === 'credential_key_rotated'
        ? 'credential_key_rotated'
        : 'credential_envelope_invalid';
      return {
        status: 'failed' as const,
        error_code: code,
        message: code === 'credential_key_rotated'
          ? 'Node credential key rotated; please refresh and re-submit.'
          : 'Unable to decrypt credential envelope on this node.',
      };
    }
    return (await runtime.request('credential.handoff.submit_and_verify', {
      agentId: input.agent_id,
      consumer_id: input.consumer_id,
      credential_slot: input.credential_slot,
      request_id: input.request_id,
      submit_attempt_id: input.submit_attempt_id,
      card_seq: input.card_seq,
      attempt_seq: input.attempt_seq,
      delivery_mode: input.delivery_mode,
      target_display: input.target_display,
      target_binding: input.target_binding,
      ...(input.mount_spec ? { mount_spec: input.mount_spec } : {}),
      fields: input.fields,
      values,
    })) as import('@nano/product-contracts/node-rpc').NodeReply<'node.credential.handoff'>;
  },
};
const ordinaryWakeupPullInFlight = new Set<string>();
async function recoverOrdinaryCredentialWakeups(targetAgentId?: string): Promise<void> {
  if (!relay.ready) return;
  const targets = agents.filter(agent =>
    !agent.personal
    && (!targetAgentId || agent.agentId === targetAgentId)
    && store.lifecycle.allowed(agent.agentId)
    && runtime.availableFor(agent.agentId),
  );
  for (const agent of targets) {
    if (ordinaryWakeupPullInFlight.has(agent.agentId)) continue;
    ordinaryWakeupPullInFlight.add(agent.agentId);
    try {
      const res = await relay.request('credential.wakeups.read', {
        node_id: config.node.node_id,
        agent_id: agent.agentId,
        limit: 20,
      });
      if (res.payload?.ok !== true) {
        throw new Error(
          `credential.wakeups.read failed: ${JSON.stringify(res.payload?.error ?? 'invalid_envelope')}`,
        );
      }
      const wakeResult = res.payload.result as { items?: unknown } | undefined;
      const items = Array.isArray(wakeResult?.items) ? (wakeResult.items as Array<{
        wakeup_id: string;
        agent_id: string;
        conversation_id: string;
        request_id: string;
        dedupe_key: string;
        lifecycle_revision: number;
        payload: Record<string, unknown>;
      }>) : [];
      const ackIds: string[] = [];
      for (const item of items) {
        if (agent.mode === 'global') {
          await globalProduct.deliverOrdinaryCredentialWakeup(agent.agentId, item);
        } else {
          await product.credentialWakeup(item);
        }
        ackIds.push(item.wakeup_id);
      }
      if (ackIds.length) {
        const ackRes = await relay.request('credential.wakeups.ack', {
          node_id: config.node.node_id,
          agent_id: agent.agentId,
          wakeup_ids: ackIds,
        });
        if (ackRes.payload?.ok !== true) {
          throw new Error(
            `credential.wakeups.ack failed: ${JSON.stringify(ackRes.payload?.error ?? 'invalid_envelope')}`,
          );
        }
      }
    } catch (error) {
      reportError(error);
    } finally {
      ordinaryWakeupPullInFlight.delete(agent.agentId);
    }
  }
}
function dispatch(command:keyof NodeHandlers,payload:Record<string,unknown>):Promise<void> {
  return dispatchNodeCommand(command,payload,handlers,config.node.node_id,(type,result)=>relay.request(type,result));
}
function notifyImCapabilitiesChanged(options?: { modelRevision?: string; agentId?: string }) {
  if (relay.ready) void relay.request('node.capabilities.changed', {
    node_id: config.node.node_id,
    ...(options?.modelRevision ? { model_revision: options.modelRevision } : {}),
    ...(options?.agentId ? { agent_id: options.agentId } : {}),
  }).catch(reportError);
}
function publishCatalogChange(options?: string | { modelRevision?: string; agentId?: string }) {
  const normalized = typeof options === 'string' ? { modelRevision: options } : options;
  if (normalized?.agentId) {
    const workspace = config.agents.find(agent => agent.agent_id === normalized.agentId)?.workspace_root;
    inspector.invalidate({ agentId: normalized.agentId, ...(workspace ? { workspace } : {}) });
    notifyImCapabilitiesChanged({ agentId: normalized.agentId });
    return;
  }
  if (normalized?.modelRevision) capabilityRequests.invalidateModelReasoning();
  inspector.invalidate();
  notifyImCapabilitiesChanged(normalized);
}
configuration.onModelsChanged = modelRevision => {
  publishCatalogChange(modelRevision);
  void fanOutWorkerCatalog().catch(reportError);
};
trajectory = new NodeTrajectory({ direct: !!lan, imUrl: config.im_service.url, runtime, valid: scope => {
  const binding = store.bindings().find(binding => binding.sessionId === scope.rootSessionId);
  const agent = agents.find(item => item.agentId === scope.rootAgentId);
  const validConversation = binding?.conversationId === `global:${scope.rootAgentId}`
    || (binding?.conversationId === `history:${scope.rootSessionId}` && agent?.mode === 'global');
  return relay.ready && scope.nodeId === config.node.node_id && scope.ownerId === config.node.user_id
    && scope.nodeEpoch === relay.registration?.node_epoch && binding?.ownerId === scope.ownerId
    && binding?.agentId === scope.rootAgentId && validConversation;
} });
async function downloadImage(url: string, agentId: string) {
    return fetchAuthorizedImageBase64(
      {
        authorize: authorizeLan,
        baseUrl: config.im_service.url,
        token: () => relay.registration?.gateway_access_token ?? config.im_service.token,
        resolveExternalAttachment: (extUrl, extAgentId) => external.resolveAttachment(extUrl, extAgentId),
      },
      { url, agentId },
    );
}

async function im(path: string, options?: ImRequestOptions): Promise<unknown> {
    if (authorizeLan) {
      const signal = await authorizeLan();
      if (new URL(path, config.im_service.url).origin !== new URL(config.im_service.url).origin)
        throw new Error('Invalid LAN IM destination');
      options = {...options, redirect:'error', signal:options?.signal ? AbortSignal.any([options.signal, signal]) : signal};
    }
    return requestIm(config.im_service.url, relay.registration?.gateway_access_token ?? config.im_service.token, path, options);
}

external = new ExternalChannels(join(home, 'external.sqlite3'), { nodeId: config.node.node_id, ownerId: config.node.user_id, store, relay,
  agentName: id => agents.find(agent => agent.agentId === id)?.displayName,
  collaborationScope: id => agents.find(agent => agent.agentId === id)?.collaborationScope ?? 'team',
  ownerOnly: id => (agents.find(agent => agent.agentId === id)?.collaborationScope ?? 'team') !== 'team',
  personalAgent: id => !!agents.find(agent => agent.agentId === id)?.personal,
  globalAgent: id => agents.some(agent => agent.agentId === id && agent.mode === 'global' && !agent.personal),
  personalDelivery: delivery => globalProduct.externalDelivery(delivery),
  onError: error => reportError(error),
  runtimeFooter: provider => (provider === 'wechat'
    ? config.display?.platforms?.wechat?.runtime_footer?.enabled
    : config.display?.platforms?.feishu?.runtime_footer?.enabled) ?? config.display?.runtime_footer?.enabled ?? false,
  attention: input => needsAttention(input, agents.find(agent => agent.agentId === input.agent_id)!),
  receive: input => admitted(() => agents.find(agent => agent.agentId === input.agent_id)?.mode === 'global' ? globalProduct.receive(input) : product.receive(input)),
  permission: payload => product.permission(payload),
  im,
});
managed = new ManagedChannels(join(home, 'channels.sqlite3'), { nodeId: config.node.node_id, ownerId: config.node.user_id, key: channelKey, relay,
  hasAgent: id => agents.some(agent => agent.agentId === id), retired: id=>!!deletionLedger.read(id), onError: reportError,
  remove: (agentId, provider) => external.remove(agentId, provider),
  purgeChannel: async ({ channelId, provider }) => {
    if (provider === 'wechat') await purgeWeChatChannelState(wechatStateRoot, channelId);
  },
  create: (channel, secret, callbacks) => {
    if (channel.provider === 'wechat') {
      const connection = new WeChatConnection({
        channelId: channel.channel_id,
        botId: channel.config.bot_id!,
        botToken: secret.bot_token!,
        ownerUserId: channel.config.owner_user_id!,
        baseUrl: channel.config.base_url,
        stateRoot: wechatStateRoot,
        credentialRevision: channel.credential_revision,
        env: { ...process.env, ...env },
      }, {
        receive: message => external.receive(channel.agent_id, message, 'wechat'),
        onError: error => reportError(error),
        status: state => {
          callbacks.status(state);
          const summary = typeof state === 'string' ? state : `${state.state}:${state.code ?? ''}`;
          process.stderr.write(`WeChat ${channel.agent_id}: ${summary}\n`);
        },
      });
      external.add(channel.agent_id, connection, 'wechat');
      return connection;
    }
    const connection = new FeishuConnection({ appId: channel.config.app_id!, appSecret: secret.app_secret!, botOpenId: channel.provider_runtime.bot_open_id, ownerOpenId: channel.provider_runtime.owner_open_id }, {
      receive: message => external.receive(channel.agent_id, message, 'feishu'), card: value => external.card(channel.agent_id, value), onError: reportError,
      metadata: callbacks.metadata,
      status: state => { callbacks.status(state); process.stderr.write(`Feishu ${channel.agent_id}: ${state}\n`); },
    });
    external.add(channel.agent_id, connection, 'feishu'); return connection;
  },
});
const eventSourceStateRoot = join(home, 'event-source-state');
managedEventSources = new ManagedEventSources(join(home, 'event-sources.sqlite3'), {
  nodeId: config.node.node_id,
  ownerId: config.node.user_id,
  key: channelKey,
  relay,
  hasAgent: id => agents.some(agent => agent.agentId === id && agent.mode === 'global') && !deletionLedger.read(id),
  isAgentEnabled: id => store.lifecycle.allowed(id),
  onError: error => reportError(error),
  purgeSource: async ({ agentId, sourceId }) => {
    eventInbox.purgeSource(agentId, sourceId);
    await rm(join(eventSourceStateRoot, sourceId), { recursive: true, force: true });
  },
  onEvent: async (source, event) => globalProduct.ingestExternalEvent({
    agent_id: source.agent_id,
    source_id: source.source_id,
    source_type: source.source_type,
    source_name: source.display_name,
    external_event_id: event.external_event_id,
    delivery_mode: event.delivery,
    title: event.title,
    summary: event.summary ?? '',
    payload: event.payload,
    occurred_at: event.occurred_at ?? new Date().toISOString(),
  }),
  create: (source, secret, callbacks) => {
    const stateDir = join(eventSourceStateRoot, source.source_id);
    if (source.source_type === 'local_plugin') {
      return new LocalEventPluginRuntime({
        source,
        secret,
        stateDir,
        baseEnv: { ...process.env, ...env },
        onEmit: callbacks.emit,
        onStatus: callbacks.status,
        onError: error => reportError(error),
      });
    }
    if (source.source_type === 'gmail') {
      return new GmailEventSourceDriver({
        sourceId: source.source_id,
        stateDir,
        config: source.config as GmailEventSourceConfig,
        secret,
        oauthTokenUrl: process.env.NANO_GOOGLE_OAUTH_TOKEN_URL || env.NANO_GOOGLE_OAUTH_TOKEN_URL,
        gmailApiBaseUrl: process.env.NANO_GMAIL_API_BASE_URL || env.NANO_GMAIL_API_BASE_URL,
        onStatus: callbacks.status,
        onEmit: callbacks.emit,
      });
    }
    return null;
  },
});
wechatLogin = new WeChatLoginCoordinator({
  env: { ...process.env, ...env },
  resolveLocalCredentials: (channelId, agentId) => {
    const opened = managed.openCachedChannel(channelId, agentId, 'wechat');
    if (!opened || !opened.secret.bot_token) return undefined;
    return {
      bot_token: opened.secret.bot_token,
      bot_id: opened.channel.config.bot_id ?? '',
      owner_user_id: opened.channel.config.owner_user_id ?? '',
      base_url: opened.channel.config.base_url ?? '',
      revoked: isWeChatChannelRevokedOnDisk(wechatStateRoot, channelId, opened.channel.credential_revision),
    };
  },
  listLocalTokens: () => managed.listCachedSecrets('wechat')
    .filter(item => !isWeChatChannelRevokedOnDisk(wechatStateRoot, item.channel.channel_id, item.channel.credential_revision))
    .map(item => item.secret.bot_token ?? '')
    .filter(Boolean),
});
// Disabled local placeholders have no provider identity to enroll.
managed.seed((config.channels ?? []).filter(channel => channel.name.startsWith('feishu:') && (channel.enabled !== false || channel.settings.appId)).map(channel => ({
  agentId: channel.name.slice(7), enabled: channel.enabled !== false, appId: channel.settings.appId!, appSecret: channel.settings.appSecret!, botOpenId: channel.settings.botOpenId, ownerOpenId: channel.settings.ownerOpenId,
})));
let workAvailable=false;
const progressPublisher=new ProgressPublisher(()=>workAvailable && relay.ready,
  (agent_id,progress)=>relay.request('node.work.progress',{node_id:config.node.node_id,agent_id,progress}));
const localWorkHub = new LocalWorkHub();
inbox.onJournalAppended(event => localWorkHub.publishJournalEvent(event));
const workSync=new WorkSync({nodeId:config.node.node_id,inbox,url:config.im_service.url,authorize:authorizeLan,credentials:()=>config.im_service.token,available:()=>workAvailable,onError:reportError,
  edgeRelay: () => relay.registration?.work_edge_relay === 1,
  readyAgents: () => inbox.readyWorkAgents(agents.filter(agent => agent.mode === 'global').map(agent => agent.agentId),
    session => store.bindingForSession(session)?.agentId),
});
paRuntime = assemblePersonalAssistantRuntime({
  nodeId: config.node.node_id,
  ownerId: config.node.user_id,
  agents,
  store,
  inbox,
  runtime: runtime.product,
  relay: external,
  taskContextRelay: relay,
  image: downloadImage,
  uploadScreenshot: input => uploadScreenshot(im, input),
  stageExternalImage: input => external.stageOutboundImage(input),
  uploadAttachment: input => uploadAttachment(im, input),
  downloadAttachment: input => downloadAttachment({ authorize:authorizeLan, baseUrl: config.im_service.url, token: () => relay.registration?.gateway_access_token ?? config.im_service.token, nodeHome: home, resolveExternalAttachment: (url, agentId) => external.resolveAttachment(url, agentId) }, input),
  onError: error => reportError(error),
  onWork: () => workSync.signal(),
  onProgress: (id,state) => {
    progressPublisher.update(id,state);
    localWorkHub.publishProgress(id, state ? { ...state, server_ms: Date.now(), quiet: false } : null);
  },
  authorityEpoch: () => relay.registration?.node_epoch,
  drain: async sessionId => { await Promise.allSettled([...productCalls.values()].filter(c => c.sessionId === sessionId).map(c => c.promise)); },
  eventSources: { eventInbox, managedEventSources },
  proactive: {
    available: agentId => !stopping && !updateHolding && !recoveringRoots.has(agentId) && !cliDegradedAgents.has(agentId) && runtime.availableFor(agentId) && relay.ready,
  },
});
tasks = paRuntime.tasks;
globalProduct = paRuntime.globalAgent;
const taskContext = paRuntime.taskContext;
proactiveCoordinator = paRuntime.proactive;
const workerApprovals = new WorkerApprovals({nodeId: config.node.node_id, agents, store, runtime: runtime.product, relay, onError: reportError});
product = new SingleThread({
  nodeId: config.node.node_id, ownerId: config.node.user_id, agents, store, runtime: runtime.product, relay: external, onError: reportError,
  image: downloadImage, taskStop:(binding,input)=>tasks.stop(binding,input),
  queueMessageReceipt: (input, read) => {
    try {
      inbox.queueNativeReceipt(input, read);
      globalProduct.scheduleReceipts();
    } catch (error) { reportError(error); }
  },
  recoveryGeneration: binding => {
    const channelAvailable = binding.conversationId.startsWith('external:') ? external.canRecoverConversation(binding.agentId,binding.conversationId) : relay.ready;
    if (!stopping && !updateHolding && channelAvailable && runtime.availableFor(binding.agentId)) {
      const partKey = runtime.forAgent(binding.agentId).key;
      return partKey === 'cli-main' ? cliMainInstanceId : supervisors.get(partKey)?.processInstanceId;
    }
  },
});
runtime.handle('session.recovery.mark', value => {
  const {sessionId, agentId} = value as {sessionId: string; agentId: string};
  const binding = store.bindingForSession(sessionId);
  const partKey = runtime.forAgent(agentId).key;
  const generation = partKey === 'cli-main' ? cliMainInstanceId : supervisors.get(partKey)?.processInstanceId;
  if (!generation || binding?.agentId !== agentId) throw new Error('Invalid writable Session recovery identity');
  store.markSessionWritable(sessionId, generation);
  return {marked: true};
});
runtime.handle('host.computer.lock.acquire', async value => {
  const { surface } = value as { surface: 'browser' | 'desktop' };
  const lease = await nodeSurfaceLock.acquire(surface);
  return { leaseId: lease.leaseId };
});
runtime.handle('host.computer.lock.release', value => {
  const { leaseId } = value as { leaseId: string };
  return { released: nodeSurfaceLock.releaseById(leaseId) };
});
runtime.handle('host.schedule.command', value => {
  const p = value as { agentId: string; sessionId?: string; action: string; args?: Record<string, unknown> };
  return hostScheduler.command(p);
});
runtime.handle('host.schedule.evidence', value => {
  const p = value as { agentId: string; sessionId: string };
  return hostScheduler.evidence(p.agentId, p.sessionId);
});
runtime.handle('host.credential.list', value => {
  const p = value as { agentId: string; consumerId?: string };
  return hostCredentialVault.listSlots(p.agentId, p.consumerId);
});
runtime.handle('host.credential.resolve', value => {
  const p = value as { agentId: string; consumerId: string; slotId: string };
  return hostCredentialVault.resolveSlot(p.agentId, p.consumerId, p.slotId) ?? null;
});
runtime.handle('host.credential.clear', value => {
  const p = value as { agentId: string; consumerId: string; slotId: string };
  return hostCredentialVault.clearSlot(p.agentId, p.consumerId, p.slotId);
});
runtime.handle('host.credential.submit_and_verify', value => {
  return hostCredentialVault.submitAndVerify(value as Parameters<HostCredentialVault['submitAndVerify']>[0]);
});
runtime.handle('host.credential.status', value => {
  return hostCredentialVault.attemptStatus(value as Parameters<HostCredentialVault['attemptStatus']>[0]);
});
runtime.handle('host.credential.clear_remote', value => {
  return hostCredentialVault.clearFromRemote(value as Parameters<HostCredentialVault['clearFromRemote']>[0]);
});
runtime.handle('host.dynamic_mcp.list_mounts', value => {
  const p = value as { agentId: string };
  return hostDynamicMcp.listPersistedMounts(p.agentId);
});
runtime.handle('host.dynamic_mcp.save_mount', value => {
  return hostDynamicMcp.savePersistedMount(value as Parameters<HostDynamicMcpProxy['savePersistedMount']>[0]);
});
runtime.handle('host.dynamic_mcp.remove_mount', value => {
  const p = value as { agentId: string; serverName: string };
  return hostDynamicMcp.removePersistedMount(p.agentId, p.serverName);
});
async function syncRuntimeTimeZone(): Promise<void> {
  const timezone = proactiveCoordinator.effectiveTimeZone();
  await settlePartitions(
    [...runtime.partitions.values()]
      .filter(partition => partition.runtime.available)
      .map(partition => partition.runtime.request('runtime.timezone', { timezone })),
  );
}
runtime.handle('configuration.workflow', async value => {
  const {agentId, guideline} = value as {agentId: string; guideline: string};
  const next = await configuration.setWorkflowGuideline(agentId, guideline);
  await runtime.request('configuration.apply', next);
  Object.assign(agents.find(agent => agent.agentId === agentId)!, next);
  return {effective: true};
});
runtime.handle('model.check', value => {
  const request = value as { sessionId: string; turn: number };
  const binding = store.bindingForSession(request.sessionId);
  // Subagent sessions and Global/history sessions do not publish through SingleThread.
  if (!binding || binding.conversationId.startsWith('global:') || binding.conversationId.startsWith('history:')) {
    return { published: false };
  }
  const agent = agents.find(item => item.agentId === binding.agentId);
  if (agent && agent.mode !== 'single_thread') return { published: false };
  return product.modelCheck(request);
});
runtime.handle('knowledge.role.workspace', async value => ({
  workspace: await configuration.roleHome((value as {agentId: string}).agentId),
}));
const scheduleDeletions=new ScheduleDeletions({ownerId:config.node.user_id,agents,store,runtime: runtime.product,onError:reportError,
 notify:async intent=>{
  await runtime.request('schedule.deleted.notify',{agentId:intent.agentId,sessionId:intent.sessionId,inputId:intent.changeInputId,content:[{type:'text',text:'The user deleted the Schedule identified below. It will no longer wake you as planned. Account for this change when checking your existing arrangements. This is a Schedule change, not a new task or permission, and it does not resume paused work.\n'+JSON.stringify({schedule_id:intent.scheduleId,title:intent.title,agent_id:intent.agentId,session_id:intent.sessionId,deleted_at:intent.deletedAt,actor:intent.actor})}]});
 }});
runtime.handle('product.task_context.prepare',value=>taskContext.prepare(value as Parameters<TaskContext['prepare']>[0]));
runtime.handle('product.task_context.commit',value=>taskContext.commit(value as Parameters<TaskContext['commit']>[0]));
runtime.handle('product.task_execution.snapshot', value=>tasks.snapshot(value as Parameters<TaskExecution['snapshot']>[0]));
runtime.handle('product.proactive.sync_observations', value=>proactiveCoordinator.syncObservations(value as ProactiveSyncObservationsInput));
runtime.handle('product.call', value=>{
  const call=value as ProductCall;
  const promise=call.method==='schedule.delete'?(async()=>{
    const binding=store.bindings().find(binding=>binding.sessionId===(call.rootSessionId??call.sessionId));
    if(!binding||binding.agentId!==call.agentId||binding.ownerId!==call.ownerId||call.ownerId!==config.node.user_id)throw new Error('Invalid Schedule tool identity');
    const args=call.args as {id?:unknown;expectedUpdatedAt?:unknown};
    if(typeof args.id!=='string')throw new Error('Invalid Schedule identity');
    if(args.expectedUpdatedAt!==undefined&&args.expectedUpdatedAt!==null&&typeof args.expectedUpdatedAt!=='string')throw new Error('Invalid Schedule expectedUpdatedAt');
    store.lifecycle.assert(call.agentId);
    return scheduleDeletions.delete({operationId:call.operationId,agentId:call.agentId,sessionId:call.sessionId,scheduleId:args.id,actor:{kind:'agent',id:call.agentId},...(args.expectedUpdatedAt!==undefined?{expectedUpdatedAt:args.expectedUpdatedAt}:{})});
  })():globalProduct.call(call);productCalls.set(call.operationId,{sessionId:call.rootSessionId,promise});
  void promise.finally(()=>productCalls.delete(call.operationId)).catch(()=>{});return promise;
});
async function recoverAssistant(input:NodeParams<'agent.runtime.restart'> | NodeParams<'agent.runtime.reconnect'>, deadlineAt?: number) {
  const id=input.agent_id;
  const current=agents.find(a=>a.agentId===id);
  if (store.lifecycle.snapshot(id)?.desired === 'disabled') return {ok:false,message:'agent_disabled'};
  if (!current || current.mode!=='global' || !store.lifecycle.allowed(id,input.lifecycle_revision) || !runtime.availableFor(id))
    return {ok:false,message:'agent_unavailable'};
  try {
    let resumed=false;
    const done=await operations.reconnect(id,async()=>{
      if ('runtime_verification' in input && !await verification.consume(current,input.runtime_verification))
        throw Object.assign(new Error('Expired runtime verification'),{code:'runtime_verification_expired'});
      store.lifecycle.assert(id,input.lifecycle_revision);
      if (recoveringRoots.has(id)) throw Object.assign(new Error('Recovery already in progress'),{code:'agent_busy'});
      try {
        resumed=await recoverRoot(current,false,deadlineAt,{restart:!('runtime_verification' in input)});
        cliDegradedAgents.delete(id);
      } finally { releaseRoot(id); }
    });
    return done ? {ok:true,...('runtime_verification' in input ? {} : {resumed})} : {ok:false,message:'agent_busy'};
  } catch (error) {
    return {ok:false,message:recoveryFailure(error)};
  }
}

function releaseRoot(agentId:string) {
  if (!recoveringRoots.delete(agentId)) return;
  cliMainRuntime?.releaseRecovery(agentId);
  globalProduct.releaseRecovery(agentId);
}
function recoveryFailure(error: unknown) {
  const code = (error as {code?:string} | null)?.code;
  if (code === 'resume_failed' || code === 'agent_busy' || code === 'runtime_verification_expired' || code === 'agent_disabled') return code;
  return 'recovery_failed';
}
function changesRoute(previous:AgentConfiguration|undefined, next:AgentConfiguration) {
  return !previous || (previous.mainRuntime ?? 'dsh') !== (next.mainRuntime ?? 'dsh') ||
    previous.provider !== next.provider || previous.model !== next.model;
}
async function recoverRoot(current:AgentConfiguration,switching:boolean,expires?:number,
  {idleOnly=false,restart=false}: {idleOnly?:boolean;restart?:boolean} = {}) {
  let interruptedTurn: {turn:number;channel:string} | undefined;
  const id=current.agentId;
  if (recoveringRoots.has(id) && !idleOnly && !restart) return false;
  const deadlineAt=Math.min(expires ?? Infinity, Date.now()+9000);
  const busy=()=>Object.assign(new Error('Cannot safely interrupt the current work'),{code:'agent_busy'});
  const revision=store.lifecycle.assert(id);
  if (recoveringRoots.has(id) || Date.now()>=deadlineAt || !runtime.availableFor(id)) throw busy();
  recoveringRoots.set(id,'');
  await globalProduct.holdRecovery(id);
  const binding=restart ? globalProduct.binding(current) : store.bindingFor(id,`global:${id}`);
  if (!binding) return false;
  const {conversationId:_,...root}=binding;
  await runtime.request('session.ensure',{...root,ownerRef:store.toolReferences.userRef(id,binding.ownerId)});
  if (Date.now()>=deadlineAt) throw busy();
  store.lifecycle.assert(id,revision);
  if (current.mainRuntime && current.mainRuntime !== 'dsh') {
    if (!cliMainRuntime) throw busy();
    interruptedTurn=await cliMainRuntime.recoverAgent(id,switching,idleOnly,restart ? binding.sessionId : undefined);
  } else {
    const snapshot=await runtime.request('session.handoff.snapshot',{
      agentId:id,sessionId:binding.sessionId,recover:true,idleOnly,restart,deadlineAt:Math.min(deadlineAt,Date.now()+5000),
    }) as {busy:boolean;summary:string;interruptedTurn?:{turn:number;channel:string}};
    if (snapshot.busy) throw busy();
    interruptedTurn=snapshot.interruptedTurn;
    recoveringRoots.set(id,snapshot.summary);
  }
  await globalProduct.settleRecovery(id);
  store.lifecycle.assert(id,revision);
  if (!restart) return false;
  try {
    if (Date.now()>=deadlineAt) throw busy();
    await globalProduct.continueAfterRestart(binding,interruptedTurn,revision);
    return interruptedTurn !== undefined;
  } catch (cause) {
    if (!interruptedTurn) throw cause;
    throw Object.assign(new Error('Unable to confirm continuation',{cause}),{code:'resume_failed'});
  }
}
operations = new ConfigurationOperations(join(home, 'configuration.sqlite3'), {
  current: agentId => configuration.current(agentId),
  onConflict: diagnostic => {
    process.stderr.write(`${JSON.stringify({ component: 'configuration_operations', event: 'operation_conflict', node_id: config.node.node_id, agent_id: diagnostic.agent_id, operation_id: diagnostic.operation_id, differing_fields: diagnostic.differing_fields })}\n`);
  },
  resolve: async (candidate, creating) => {
    if (deletionLedger.read(candidate.agent_id)) throw new Error('Agent deletion requested');
    const workerCatalog = await workerModelCatalog.snapshot().catch(() => undefined);
    return configuration.resolve(candidate, creating, workerCatalog);
  },
  verify: async(candidate,intent)=>{
    if (candidate.work_mode !== 'global') return;
    const next=configuration.runtime(candidate);
    const current=agents.find(a=>a.agentId===next.agentId);
    if (!changesRoute(current,next)) return;
    let proof=intent.runtime_verification;
    if (!proof) {
      const result=await verification.handle({
        action:'verify',verification_id:intent.operation_id,main_runtime:next.mainRuntime ?? 'dsh',
        default_model:candidate.default_model,reasoning_effort:candidate.reasoning_effort,
      });
      if (result.status!=='verified' || !result.ticket)
        throw Object.assign(new Error('The selected model did not verify.'),{error_code:result.code ?? 'runtime_verification_failed'});
      proof={ticket:result.ticket};
    }
    if (!await verification.consume(next,proof))
      throw Object.assign(new Error('Verify the current selection again.'),{error_code:'runtime_verification_expired'});
  },
  persist: candidate => configuration.persist(candidate),
  prepare: async (candidate, intent, replay) => {
    const previous = agents.find(agent => agent.agentId === candidate.agent_id);
    const withdrawHeartbeat = previous?.features?.heartbeat === true && candidate.features.heartbeat !== true;
    if (withdrawHeartbeat && !heartbeat.hold(candidate.agent_id, intent.operation_id)) {
      heartbeat.release(candidate.agent_id, intent.operation_id);
      return {ready: false, error_code: 'capability_in_use', message: 'Heartbeat is active', blocks: [{code: 'capability_busy', target: {kind: 'feature', name: 'heartbeat'}}]};
    }
    const candidateMode = candidate.work_mode === 'global' ? 'global' : 'single_thread';
    const candidateRuntime = candidate.main_runtime ?? 'dsh';
    const previousRuntime = previous?.mainRuntime ?? 'dsh';
    const candidateProactive = effectiveFeatures(
      candidate.features,
      definitionsForRole(Boolean(candidate.personal_agent), undefined, candidateMode, candidateRuntime),
      candidate,
    ).proactive_planning === true;
    const withdrawProactive = Boolean(previous && isProactivePlanningEnabled(previous) && !candidateProactive);
    if (withdrawProactive && !proactiveCoordinator.hold(candidate.agent_id, intent.operation_id)) {
      heartbeat.release(candidate.agent_id, intent.operation_id);
      proactiveCoordinator.release(candidate.agent_id, intent.operation_id);
      return {ready: false, error_code: 'capability_in_use', message: 'Proactive planning is active', blocks: [{code: 'capability_busy', target: {kind: 'feature', name: 'proactive_planning'}}]};
    }
    // Check DSH-exclusive active subagents / workflows before admitting a DSH -> CLI hot switch.
    if (previous && previous.mode !== 'global' && previousRuntime === 'dsh' && candidateRuntime !== 'dsh') {
      const activeBindings = store.bindings(candidate.agent_id).filter(b => !b.conversationId.startsWith('history:'));
      const dshPart = runtime.forAgent(candidate.agent_id);
      if (dshPart.key !== 'cli-main' && dshPart.runtime.available) {
        for (const binding of activeBindings) {
          const check = await dshPart.runtime.request('session.handoff.snapshot', {
            agentId: candidate.agent_id,
            sessionId: binding.sessionId,
            maxBytes: 512,
          }).catch(() => ({ busy: false, summary: '' })) as { busy: boolean; busyReason?: string };
          if (check.busy) {
            heartbeat.release(candidate.agent_id, intent.operation_id);
            proactiveCoordinator.release(candidate.agent_id, intent.operation_id);
            return {
              ready: false,
              error_code: 'capability_in_use',
              message: `Active DSH ${check.busyReason ?? 'task'} blocks switching to ${candidateRuntime}`,
              blocks: [{ code: 'capability_busy', target: { kind: 'feature', name: 'workflow' } }],
            };
          }
        }
      }
    }
    // A persisted creation may already have a later user edit: only initialize before the first config write.
    const initialRole = configuration.current(candidate.agent_id) ? undefined : intent.initial_role;
    try {
      if (initialRole !== undefined && !await configuration.creationRoleHome(candidate)) {
        heartbeat.release(candidate.agent_id, intent.operation_id);
        proactiveCoordinator.release(candidate.agent_id, intent.operation_id);
        return {ready:false, error_code:'role_unavailable', message:'Initial role requires document memory mode'};
      }
      const next = configuration.runtime(candidate);
      const prepared = await runtime.request('configuration.prepare', {operationId: intent.operation_id, fingerprint: intent.candidate_fingerprint,
        config: next, ...(configuration.isFreshDefaultWorkspace(candidate.agent_id) ? {freshDefaultWorkspace:true} : {}),
        ...(initialRole === undefined ? {} : {initialRole})}) as import('@nano/personal-assistant').ConfigurationPreparation;
      if (prepared.ready && replay) return {...prepared,transition:replay};
      const changeArchitecture = previous?.mode === 'global' && (previous.executionMode ?? 'super') !== (next.executionMode ?? 'super');
      if (prepared.ready && previous?.mode==='global' && (changeArchitecture || changesRoute(previous,next))) {
        try {
          const id = previous.agentId;
          const delegated = () => changeArchitecture && store.threadDelegations.listActive(id).length > 0;
          const reclaim = {ready:false,error_code:'agent_busy',message:'Please reclaim delegated threads before changing execution mode.'};
          if (delegated()) return reclaim;
          await recoverRoot(previous,changeArchitecture || previousRuntime!==candidateRuntime,intent.authorization_deadline, {idleOnly:changeArchitecture});
          if (delegated()) return reclaim;
          if (changeArchitecture) {
            const oldSessionId = store.bindingFor(id,`global:${id}`)?.sessionId ?? null;
            return {...prepared, transition:{oldSessionId,fromMode:previous.executionMode ?? 'super',fromRuntime:previousRuntime}};
          }
        } catch (error) {
          reportError(error);
          return {ready:false,error_code:recoveryFailure(error),message:'Could not prepare the current session for the switch.'};
        }
      }
      return prepared;
    } catch (error) {
      reportError(error);
      heartbeat.release(candidate.agent_id, intent.operation_id);
      proactiveCoordinator.release(candidate.agent_id, intent.operation_id);
      // Initial ROLE may already be on disk when the runtime reply is lost. Keep the creation pending for the same intent.
      if (initialRole !== undefined) throw error;
      if (store.lifecycle.snapshot(candidate.agent_id)?.desired === 'disabled')
        return {ready:false, error_code:'agent_disabled', message:'Enable the assistant before retrying.'};
      const diagnostic = error instanceof InspectionError
        ? error.code
        : error instanceof RpcError && error.data && typeof error.data === 'object' && 'diagnostic_code' in error.data
          ? (error.data as { diagnostic_code?: unknown }).diagnostic_code
          : undefined;
      if (diagnostic === 'catalog_timeout' || diagnostic === 'catalog_busy') {
        return {
          ready: false,
          error_code: diagnostic,
          message: error instanceof Error ? error.message : String(error),
        };
      }
      return {ready: false, error_code: 'capability_usage_unavailable', message: 'Unable to confirm capability usage'};
    }
  },
  release: async (candidate, intent) => {
    releaseRoot(candidate.agent_id);
    heartbeat.release(candidate.agent_id, intent.operation_id);
    proactiveCoordinator.release(candidate.agent_id, intent.operation_id);
    configuration.releaseWorkspace(candidate.agent_id);
    if (runtime.availableFor(candidate.agent_id)) await runtime.request('configuration.release', {agentId: candidate.agent_id, operationId: intent.operation_id});
  },
  apply: async (candidate, intent, transition) => {
    const next = configuration.runtime(candidate);
    const previous = agents.find(agent => agent.agentId === next.agentId);
    if (previous && next.collaborationScope === 'owner_only') {
      previous.collaborationScope = 'owner_only';
      external.restrictToOwner(next.agentId);
      const changes = [...globalProduct.restrictToOwner(next.agentId), ...product.restrictToOwner(next.agentId)];
      const {withdrawn} = await runtime.request('configuration.restrictChat', {agentId:next.agentId, operationId:intent.operation_id, changes}) as {withdrawn:Array<{sessionId:string;inputId?:string}>};
      globalProduct.confirmRestricted(next.agentId,withdrawn);
      product.confirmRestricted(withdrawn.filter((row): row is {sessionId:string;inputId:string} => !!row.inputId));
    } else if (previous && (previous.collaborationScope ?? 'team') === 'team' && next.collaborationScope === 'project') {
      previous.collaborationScope = 'project';
      external.restrictToOwner(next.agentId);
    }
    const prevRuntime = previous?.mainRuntime ?? 'dsh';
    const nextRuntime = next.mainRuntime ?? 'dsh';
    const runtimeChanged = Boolean(previous && prevRuntime !== nextRuntime);
    const crossingDshBoundary = Boolean(previous && (prevRuntime === 'dsh') !== (nextRuntime === 'dsh'));
    if (runtimeChanged && !transition) {
      const activeBindings = store.bindings(next.agentId).filter(b => !b.conversationId.startsWith('history:'));
      if (prevRuntime !== 'dsh' && cliMainRuntime) {
        if (previous?.mode !== 'global') await cliMainRuntime.drainAgent(next.agentId);
        for (const binding of activeBindings) {
          const summary = cliMainRuntime.exportHandoffSummary(next.agentId, binding.sessionId);
          if (summary.trim()) {
            handoffStore.save({
              agentId: next.agentId,
              conversationId: binding.conversationId,
              fromRuntime: prevRuntime,
              toRuntime: nextRuntime,
              content: summary,
            });
          }
        }
        if (crossingDshBoundary) {
          await cliMainRuntime.unregisterAgent(next.agentId);
        }
      } else if (prevRuntime === 'dsh') {
        const oldPart = runtime.forAgent(next.agentId);
        if (oldPart.key !== 'cli-main' && oldPart.runtime.available) {
          for (const binding of activeBindings) {
            const snap = previous?.mode === 'global' ? {summary:recoveringRoots.get(next.agentId)} :
              await oldPart.runtime.request('session.handoff.snapshot', {
              agentId: next.agentId,
              sessionId: binding.sessionId,
              maxBytes: 7_500,
            }).catch(() => ({ busy: false, summary: '' })) as { busy: boolean; summary: string };
            if (snap.summary?.trim()) {
              handoffStore.save({
                agentId: next.agentId,
                conversationId: binding.conversationId,
                fromRuntime: prevRuntime,
                toRuntime: nextRuntime,
                content: snap.summary,
              });
            }
          }
        }
      }
      const rotated = store.rotateAgentSessions(next.agentId, next.revision);
      if (next.mode === 'global') {
        const mainRot = rotated.find(r => r.conversationId === `global:${next.agentId}`);
        if (mainRot) {
          globalProduct.recordRuntimeSwitch(mainRot.oldBinding, mainRot.newBinding, nextRuntime, next.mainRuntimeDisplayName);
        }
      }
      if (prevRuntime === 'dsh') {
        hostScheduler.importLegacyDshSchedules(next.agentId);
      }
      const primary = rotated.find(r => r.conversationId === `global:${next.agentId}`) ?? rotated[0];
      if (primary) hostScheduler.rebindAgentSessions(next.agentId, primary.newBinding.sessionId);
    }
    const applied = await runtime.request('configuration.apply', {...next, operationId: intent.operation_id, fingerprint: intent.candidate_fingerprint}) as {effective: boolean; message?: string};
    if (!applied.effective) throw new Error(applied.message ?? 'Configuration was not applied');
    if (transition) {
      const id = next.agentId;
      const conversationId = `global:${id}`;
      if (crossingDshBoundary && prevRuntime !== 'dsh') await cliMainRuntime?.unregisterAgent(id);
      if (transition.fromRuntime === 'dsh' && nextRuntime !== 'dsh') hostScheduler.importLegacyDshSchedules(id);
      const old = transition.oldSessionId && store.bindingForSession(transition.oldSessionId);
      if (old) {
        // A crash after the binding transaction must not rotate the replacement a second time.
        if (store.bindingFor(id,conversationId)?.sessionId === old.sessionId) store.rotateAgentSessions(id,next.revision);
        const current = store.bindingFor(id,conversationId)!;
        // Global user text lives in committed Inbox reads, not the model's wake notices.
        const content = inbox.architectureHandoff(id,old.sessionId);
        if (content.trim()) handoffStore.save({agentId:id,conversationId,fromRuntime:transition.fromRuntime,toRuntime:nextRuntime,content});
        globalProduct.recordRuntimeSwitch({...old,conversationId},current,nextRuntime,next.mainRuntimeDisplayName);
        hostScheduler.rebindAgentSessions(id,current.sessionId);
      }
    }
    if (previous) {
      // Omitted optional settings belong to the old engine. Keep references, not stale values.
      for (const key of Object.keys(previous) as (keyof AgentConfiguration)[]) {
        if (!(key in next)) delete previous[key];
      }
      Object.assign(previous,next);
    } else agents.push(next);
    if (crossingDshBoundary && prevRuntime === 'dsh') {
      await reclaimDormantOrdinary().catch(reportError);
    }
    if (recoveringRoots.has(next.agentId)) cliDegradedAgents.delete(next.agentId);
    else if (prevRuntime !== nextRuntime && cliDegradedAgents.has(next.agentId))
      reportCliHealthToIm({ agentId:next.agentId,runtime:nextRuntime,status:'healthy' });
    if (runtime.availableFor(next.agentId)) {
      if (next.personal) await reportPersonalAvailability(runtime.forAgent(next.agentId), true);
      await tasks.recoverStops([next.agentId]);
      await scheduleDeletions.recover([next.agentId]);
      await tasks.changed(next.agentId);
    }
  },
});

// A committed local write may still point at the old session until its receipt is reconciled.
for (const {transition,candidate} of operations.pending()) {
  if (!transition) continue;
  recoveringRoots.set(candidate.agent_id, '');
  await globalProduct.holdRecovery(candidate.agent_id);
}
history = new ConversationHistory({ agents, store, runtime: runtime.product, externalConversation: (agentId, source, chatId) => external.historyConversation(agentId, source, chatId) });
for (const partition of runtime.partitions.values()) installPartitionConsumers(partition);
heartbeat = new Heartbeat(join(home, 'heartbeat.sqlite3'), { agents, runtime: runtime.product, lifecycle: store.lifecycle, onError: reportError,
  settings: agentId => ({ ...(config.agents.find(agent => agent.agent_id === agentId)?.heartbeat ?? {}), timezone: store.ownerTimezone }) as HeartbeatSettings,
  binding: agent => agent.mode === 'global' ? globalProduct.heartbeatBinding(agent) : product.heartbeatBinding(agent),
  beforeAdmit: (agent, binding) => globalProduct.syncProactiveObservations(agent, binding),
  available: agentId => !stopping && !updateHolding && !recoveringRoots.has(agentId) && !cliDegradedAgents.has(agentId) && runtime.availableFor(agentId) && (relay.ready || external.available(agentId) && (agents.find(agent => agent.agentId === agentId)?.mode === 'global' || store.canonical(agentId)?.conversationId.startsWith('external:') === true)),
});
logicalClock = LogicalClockController.fromEnvironment({
  advancePartitions: async (nowMs, settle) => {
    const activeDshAgentIds = agents
      .filter(agent =>
        (!agent.mainRuntime || agent.mainRuntime === 'dsh')
        && agentLifecycle.allowed(agent.agentId)
        && !deletionLedger.read(agent.agentId),
      )
      .map(agent => agent.agentId);
    if (activeDshAgentIds.length > 0) {
      // Sync logical time to DSH partitions before hostScheduler fires due DSH schedules.
      await settlePartitions(
        [...runtime.partitions.values()]
          .filter(partition => partition.key !== 'cli-main' && partition.runtime.available)
          .map(partition => partition.runtime.request('runtime.clock.advance', { nowMs, clockOnly: true })),
      );
      await hostScheduler.advanceTo(nowMs, activeDshAgentIds);
    }
    await settlePartitions(
      [...runtime.partitions.values()]
        .filter(partition => partition.runtime.available)
        .map(partition => partition.runtime.request('runtime.clock.advance', { nowMs, settle })),
    );
  },
  tickNode: async nowMs => {
    await paRuntime.tickLogicalClock(nowMs, {
      runProactive: true,
      runBackground: true,
      beforeProactive: () => heartbeat.tick(undefined, false, nowMs),
    });
  },
  isNodeBusy: () => admissions > 0 || product.busy || globalProduct.busy || heartbeat.busy || proactiveCoordinator.busy || knowledge.busy || workflows.busy,
});
if (logicalClock) {
  const readLogicalNow = () => logicalClock!.now();
  paRuntime.useClock(readLogicalNow);
  heartbeat.useClock(readLogicalNow);
  hostScheduler.useClock(readLogicalNow);
  cliDreamingRunner.useClock(readLogicalNow);
}
runtime.onNotification((method, value) => {
  if (method === 'session.stream') {
    const data = value as { sessionId?: string; frame?: unknown } | undefined;
    if (data?.sessionId) {
      const binding = store.bindingForSession(data.sessionId);
      if (binding?.agentId) {
        localWorkHub.publishStreamFrame(binding.agentId, data.sessionId, data.frame);
      }
    }
    return;
  }
  if (method === 'configuration.catalog.changed') {
    const agentId = typeof (value as { agentId?: unknown } | undefined)?.agentId === 'string'
      ? (value as { agentId: string }).agentId
      : undefined;
    publishCatalogChange(agentId ? { agentId } : undefined);
  }
  if (method === 'heartbeat.subscription') heartbeat.subscription(value.agentId, value.enabled);
});
// Desktop relocation and release updates share the runtime admission barrier.
async function prepareChange(operationId: string) {
    if (updateHolding && updateHolding !== operationId) return false;
    updateHolding = operationId;
    const busy = () => admissions > 0 || inspector.metrics().preview_active > 0 || modelSetup.busy || wechatLogin?.busy || product.busy || globalProduct.busy || heartbeat.busy || proactiveCoordinator.busy || operations.busy || knowledge.busy || workflows.busy;
    if (!runtime.available || busy()) return false;
    const result = await runtime.request('update.prepare', {operationId}) as {ready: boolean};
    const ready = result.ready && !busy();
    if (ready) await managedEventSources.pauseAll();
    return ready;
}
async function resumeChange(operationId: string) {
    if (updateHolding && updateHolding !== operationId) return;
    try {
      if (runtime.available) await runtime.request('update.release', {operationId});
    } finally { updateHolding = undefined; }
    for(const recovery of readyRecovery.values())recovery.resume?.();
    if (runtime.available && !stopping) await admitted(async () => {
      if (relay.ready) await tasks.recoverStops(agents.filter(agent => runtime.availableFor(agent.agentId)).map(agent => agent.agentId));
      await external.recover(); await product.recover(!relay.ready); await globalProduct.recover();
      await knowledge.recover(); await workflows.recover();
      await managedEventSources.resumeAll();
    });
}
const updater = new NodeUpdater(configuration, {
  authorize:authorizeLan,
  onError: error => reportError(error),
  prepare: prepareChange,
  resume: resumeChange,
});
const deletions = new NodeAgentDeletions(deletionLedger,{
  assertStopped: intent => {
    const state=store.lifecycle.snapshot(intent.agent_id);
    if (state?.revision!==intent.revision || state.applied_revision!==intent.revision || state.desired!=='disabled' || state.observed!=='disabled')
      throw new Error('Agent stop has not been confirmed on this node');
    if (!agents.some(agent=>agent.agentId===intent.agent_id && !agent.personal)) throw new Error('Unknown deletable Agent');
  },
  plan: async intent => {
    localWorkHub.revokeAgent(intent.agent_id, 'deleted');
    const workspace=intent.workspace;
    if (workspace) {
      const current=await configuration.deletionWorkspace(intent.agent_id,operations.pending().map(row=>row.candidate));
      if (current?.path!==workspace.path || current.witness!==workspace.witness) throw new Error('Workspace is no longer exclusive');
    }
    const knownSessionIds=[...new Set([...store.bindings().filter(row=>row.agentId===intent.agent_id).map(row=>row.sessionId),
      ...inbox.deletionSessionIds(intent.agent_id),
      ...(cliMainRuntime?.listAgentSessions(intent.agent_id).map(s => s.sessionId) ?? [])])];
    const ordinarySup = supervisors.get('ordinary');
    if (ordinarySup?.available) {
      const result = await ordinarySup.request('agent.deletion.plan',{agentId:intent.agent_id,revision:intent.revision,knownSessionIds}) as {sessionIds:string[]};
      return { ...result, sessionIds: [...new Set([...knownSessionIds, ...result.sessionIds])] };
    }
    return { version: 1, agentId: intent.agent_id, revision: intent.revision, sessionIds: knownSessionIds, entries: [] };
  },
  purge: async (intent,plan) => {
    localWorkHub.revokeAgent(intent.agent_id, 'deleted');
    // Always purge CLI-side host state & ledgers (never touching external CLI global config dirs).
    if (cliMainRuntime) {
      await cliMainRuntime.request('agent.deletion.purge', {
        agentId: intent.agent_id,
        revision: intent.revision,
        operationId: intent.operation_id,
        knownSessionIds: plan.sessionIds,
      }).catch(reportError);
    }
    hostScheduler.purgeAgent(intent.agent_id);
    handoffStore.purgeAgent(intent.agent_id);
    hostCredentialVault.purgeAgent(intent.agent_id);
    await hostDynamicMcp.closeAgent(intent.agent_id).catch(reportError);
    const ordinarySup = supervisors.get('ordinary');
    if (ordinarySup?.available) {
      await ordinarySup.request('agent.deletion.purge',{agentId:intent.agent_id,revision:intent.revision,operationId:intent.operation_id,plan});
    }
  },
  finalize: async (intent,plan) => {
    const agentId=intent.agent_id;
    localWorkHub.revokeAgent(agentId, 'deleted');
    cliDegradedAgents.delete(agentId);
    const manifest=inbox.deletionWork(agentId);
    for (let i=0;i<manifest.entries.length;i+=250) {
      await relay.request('agent.deletion.work',{node_id:config.node.node_id,agent_id:agentId,operation_id:intent.operation_id,
        manifest:{journal_id:manifest.journal_id,entries:manifest.entries.slice(i,i+250)}},{priority:'control'});
    }
    inbox.purgeAgent(agentId,plan.sessionIds);
    workSync.redacted();
    await managed.purgeAgent(agentId);
    await managedEventSources.purgeAgent(agentId);
    eventInbox.purgeAgent(agentId);
    external.purgeAgent(agentId);
    heartbeat.purgeAgent(agentId);
    operations.purgeAgent(agentId);
    store.purgeAgent(agentId,plan.sessionIds);
    await configuration.removeAgent(agentId,intent.operation_id,intent.workspace,()=>operations.pending().map(row=>row.candidate));
    runtime.removeAgent(agentId);
    const index=agents.findIndex(agent=>agent.agentId===agentId);
    if (index!==-1) agents.splice(index,1);
    if (config.llm.providers.length === 0 || agents.length > 0) {
      await reclaimDormantOrdinary().catch(reportError);
    }
  },
  report: async (intent,state,errorDetail) => {
    await relay.request('agent.deletion.report',{node_id:config.node.node_id,agent_id:intent.agent_id,operation_id:intent.operation_id,
      state,...(errorDetail ? {error_detail:errorDetail.slice(0,500)} : {})},{priority:'control'});
  },
});
agentLifecycle = new NodeAgentLifecycle({
  nodeId: config.node.node_id, boot: machineBoot,
  snapshot: agentId => store.lifecycle.snapshot(agentId), save: state => store.lifecycle.save(state),
  proof: agentId => store.lifecycle.proof(agentId),
  saveProof: (agentId, proof) => store.lifecycle.saveProof(agentId, proof),
  host: agentId => {
    const partition = runtime.forAgent(agentId);
    if (partition.key === 'cli-main') {
      return {
        get available() { return partition.runtime.available; },
        get processInstanceId() { return cliMainInstanceId; },
        disable: async () => {
          await runtime.startAgent(agentId);
          const revision = store.lifecycle.snapshot(agentId)!.revision;
          const res = await partition.runtime.request('agent.disable', { agentId, revision }) as { confirmed: boolean };
          if (res.confirmed) {
            agentLifecycle.recordCleanup(agentId, revision, cliMainInstanceId);
            await globalProduct.recordStopped(agentId, revision, typedRuntimeRequest(partition.runtime.request.bind(partition.runtime)));
          }
          return { confirmed: res.confirmed, processInstanceId: cliMainInstanceId };
        },
      };
    }
    const supervisor = supervisors.get(partition.key)!;
    return {get available() {return supervisor.available;}, get processInstanceId() {return supervisor.processInstanceId;}, disable: async () => {
      await runtime.startAgent(agentId);
      const revision=store.lifecycle.snapshot(agentId)!.revision;
      const result=await supervisor.disableAgent(agentId,revision);
      if (result.confirmed) {
        agentLifecycle.recordCleanup(agentId,revision,result.processInstanceId);
        await globalProduct.recordStopped(agentId,revision,typedRuntimeRequest(supervisor.request.bind(supervisor)));
      }
      return result;
    }};
  },
  start: async agentId => {
    await runtime.startAgent(agentId);
    if (recoveringRoots.has(agentId)) await operations.recover();
    const state = store.lifecycle.snapshot(agentId)!;
    const frozen = await relay.request('task.execution.frozen_schedules', {node_id:config.node.node_id,agent_id:agentId}, {priority:'control'});
    const partition = runtime.forAgent(agentId);
    const instanceId = partition.key === 'cli-main' ? cliMainInstanceId : supervisors.get(partition.key)!.processInstanceId!;
    await partition.runtime.request('agent.enable', {agentId, revision:state.revision, disabledThroughRevision:state.disabled_through_revision, blockedScheduleIds:frozen.payload.schedule_ids ?? []});
    await agentLifecycle.launching(agentId, instanceId);
    if (!updateHolding) await admitted(async () => {
      if (relay.ready) await tasks.recoverStops([agentId]);
      await product.recover(!relay.ready, [agentId]);
    });
    await agentLifecycle.ready(agentId, instanceId);
    void managedEventSources.resumeAgent(agentId).catch(reportError);
  },
  cancel: agentId => { store.cancelAgent(agentId); inbox.cancelAgent(agentId); eventInbox.clearOnDisable(agentId); void managedEventSources.pauseAgent(agentId).catch(reportError); external.cancelAgent(agentId); workerApprovals.cancelAgent(agentId); product.cancelAgent(agentId); globalProduct.cancelAgent(agentId); },
  resetHeartbeat: agentId => heartbeat.resetAgent(agentId),
  report: async report => { await relay.request('agent.lifecycle.report', {...report}, {priority:'control'}); },
});
const daemonModelImporter = createDaemonModelImporter({
  configuration,
  runtime,
  dshHome: home,
  isBusy: () => Boolean(updateHolding) || modelSetup.busy,
});
const localBridge = new LocalNodeBridge({
  configPath,
  nodeId: config.node.node_id,
  ownerId: () => config.node.user_id,
  nodeEpoch: () => relay.registration?.node_epoch,
  ready: () => !stopping,
  connected: () => relay.ready,
  bindings: () => store.bindings(),
  runtime,
  workerSnapshot: () => workerModelCatalog.snapshot(),
  refreshWorkers: () => refreshWorkerCatalogAndBroadcast('always'),
  updateHolding: () => Boolean(updateHolding),
  updateRuntimeSettings: applyNodeRuntimeSettings,
  importModels: async input => {
    if (updateHolding || modelSetup.busy) {
      throw Object.assign(new Error('节点正在执行模型变更或更新，请稍后重试'), { error_code: 'node_busy' });
    }
    admissions++;
    try {
      return await daemonModelImporter(input);
    } finally {
      admissions--;
    }
  },
  syncAgentKnowledge: async ({ target_agent_id, custom_knowledge }) => {
    const next = await configuration.setAgentKnowledge(target_agent_id, custom_knowledge);
    if (!next) return { synced: false };
    await runtime.request('configuration.apply', next);
    const live = agents.find(agent => agent.agentId === target_agent_id);
    if (live) Object.assign(live, next);
    return { synced: true };
  },
  upsertAcpWorker: applyNodeAcpWorkerUpsert,
  deleteAcpWorker: applyNodeAcpWorkerDelete,
  work: {
    check: (agentId, ownerId) => {
      if (ownerId !== config.node.user_id || deletionLedger.read(agentId) || inbox.isDeletedAgent(agentId)) {
        return { available: false, node_id: config.node.node_id, main_session_id: null };
      }
      const agent = agents.find(item => item.agentId === agentId && item.mode === 'global');
      if (!agent) {
        return { available: false, node_id: config.node.node_id, main_session_id: null };
      }
      const mainBinding = store.bindings().find(b => b.agentId === agentId && b.conversationId === `global:${agentId}`);
      return {
        available: true,
        node_id: config.node.node_id,
        main_session_id: mainBinding?.sessionId ?? null,
      };
    },
    snapshot: (agentId, ownerId) => {
      if (ownerId !== config.node.user_id || deletionLedger.read(agentId) || inbox.isDeletedAgent(agentId)) return null;
      const agent = agents.find(item => item.agentId === agentId && item.mode === 'global');
      if (!agent) return null;
      const life = store.lifecycle.snapshot(agentId);
      const mainBinding = store.bindings().find(b => b.agentId === agentId && b.conversationId === `global:${agentId}`);
      const res = inbox.workStore.query({
        agent_id: agentId,
        owner_id: ownerId,
        action: 'view',
        view_mode: 'full',
        catalog: 'inline',
        limit: 20,
      });
      if (!res.ok) return null;
      const data = res.data as Record<string, unknown>;
      const mainSessionId = (data.main_session_id as string | null) ?? mainBinding?.sessionId ?? null;
      const turns = stitchLocalLongTurnItems(
        inbox.workStore,
        agentId,
        ownerId,
        Array.isArray(data.turns) ? (data.turns as WorkView['turns']) : [],
      );
      const otherExecutions: WorkView['other_executions'] = inbox.workStore
        .allRegisteredSessions()
        .filter(s => s.root_agent_id === agentId && s.session_id !== mainSessionId)
        .map(s => {
          const parsed = JSON.parse(s.payload) as Record<string, unknown>;
          return {
            session_id: s.session_id,
            scope: s.scope as WorkView['other_executions'][number]['scope'],
            title: typeof parsed.title === 'string' ? parsed.title : null,
            description: typeof parsed.description === 'string' ? parsed.description : null,
            status: typeof parsed.status === 'string' ? parsed.status : null,
            parent_session_id: s.parent_session_id,
            parent_tool_call_id: typeof parsed.parent_tool_call_id === 'string' ? parsed.parent_tool_call_id : null,
            ...(s.runtime ? { runtime: s.runtime as WorkView['other_executions'][number]['runtime'] } : {}),
            ...(s.runtime_display_name ? { runtime_display_name: s.runtime_display_name } : {}),
            retired: s.retired === 1,
            has_work_records: true,
          };
        });
      const mainRunning = turns.some(t => t.session_id === mainSessionId && (t.status === 'running' || t.status === 'waiting_permission'));
      return {
        root_agent_id: agentId,
        main_session_id: mainSessionId,
        main_runtime: agent.mainRuntime ?? 'dsh',
        main_execution: mainRunning ? 'running' : 'idle',
        node_connection_state: stopping ? 'offline' : 'online',
        record_sync_state: 'current',
        revision: inbox.journalSeq,
        latest_main_usage: (data.latest_main_usage as WorkView['latest_main_usage']) ?? null,
        turns,
        other_executions: otherExecutions,
        next_cursor: (data.next_cursor as string | null) ?? null,
        next_turn_id: (data.next_turn_id as string | null) ?? null,
        next_turn_seq: (data.next_turn_seq as number | null) ?? null,
        detail_source: 'node',
        progress: localWorkHub.latestProgress(agentId) ?? undefined,
        lifecycle_disabled: life?.desired === 'disabled' && life.observed === 'disabled',
        lifecycle_stopping: life?.desired === 'disabled' && life.observed !== 'disabled',
        health: cliDegradedAgents.has(agentId) ? { state: 'degraded' } : { state: 'healthy' },
      };
    },
    turns: (agentId, ownerId, params) => {
      if (ownerId !== config.node.user_id || deletionLedger.read(agentId) || inbox.isDeletedAgent(agentId)) return null;
      const agent = agents.find(item => item.agentId === agentId && item.mode === 'global');
      if (!agent) return null;
      const res = inbox.workStore.query({
        agent_id: agentId,
        owner_id: ownerId,
        action: 'turns',
        session_id: params.sessionId,
        ...(params.beforeTurn ? { before_turn: params.beforeTurn } : {}),
        limit: params.limit ?? 20,
        view_mode: 'full',
        catalog: 'inline',
      });
      if (!res.ok) return null;
      const data = res.data as Record<string, unknown>;
      return {
        turns: stitchLocalLongTurnItems(
          inbox.workStore,
          agentId,
          ownerId,
          Array.isArray(data.turns) ? (data.turns as WorkTurnPage['turns']) : [],
        ),
        next_cursor: (data.next_cursor as string | null) ?? null,
        next_turn_id: (data.next_turn_id as string | null) ?? null,
        next_turn_seq: (data.next_turn_seq as number | null) ?? null,
        detail_source: 'node',
      };
    },
    item: (agentId, ownerId, params) => {
      if (ownerId !== config.node.user_id || deletionLedger.read(agentId) || inbox.isDeletedAgent(agentId)) return null;
      const agent = agents.find(item => item.agentId === agentId && item.mode === 'global');
      if (!agent) return null;
      const res = inbox.workStore.query({
        agent_id: agentId,
        owner_id: ownerId,
        action: 'item',
        session_id: params.sessionId,
        turn_id: params.turnId,
        item_id: params.itemId,
      });
      return res.ok ? (res.data as WorkItem) : null;
    },
    subscribe: (observerId, agentId, send) => localWorkHub.subscribe(observerId, agentId, send),
  },
  holdLanMove: async () => {
    if (!lan || updateHolding || stopping) return;
    const operationId = randomUUID();
    const release = () => { if (!stopping) void resumeChange(operationId).catch(reportError); };
    let ready = false;
    try {
      ready = await prepareChange(operationId);
      if (ready) return release;
    } finally { if (!ready) release(); }
  },
  activeTasks: () => {
    let runningSessions = 0;
    for (const set of runningSessionsByPartition.values()) runningSessions += set.size;
    return Math.max(
      runningSessions,
      productCalls.size +
        (admissions > 0 ? 1 : 0) +
        (product?.busy ? 1 : 0) +
        (globalProduct?.busy ? 1 : 0) +
        (heartbeat?.busy ? 1 : 0) +
        (workflows.busy ? 1 : 0),
    );
  },
});
await localBridge.start();
await updater.start();
await managed.start();
await managedEventSources.start();
workSync.start();
// Empty nodes have no execution intent to reconcile, but still expose the
// management host while the center is unreachable.
if (!agents.length) {
  await runtime.start();
  if (runtime.isDormant('ordinary')) {
    await lifecycle.ready(process.pid);
  }
}
if (logicalClock) await logicalClock.start();
void workerModelCatalog.snapshot().then(items => {
  const needsWarm = items.some(
    item =>
      item.runtime !== 'dsh' &&
      item.available &&
      (item.model_probe_status === 'unprobed' || item.model_probe_status === 'cached'),
  );
  if (needsWarm && !stopping) return refreshWorkerCatalogAndBroadcast('if-changed', items, { forceAuth: false });
}).catch(reportError);
void relay.start().catch(reportError);
paRuntime.startWatchers(reportError);
heartbeat.start();
hostScheduler.start();
const cliDreamingWatch = setInterval(() => {
  if (logicalClock || updateHolding || stopping) return;
  const nowMs = Date.now();
  for (const agent of agents) {
    if (agent.mainRuntime && agent.mainRuntime !== 'dsh' && store.lifecycle.allowed(agent.agentId) && !cliDegradedAgents.has(agent.agentId)) {
      void cliDreamingRunner.tick(agent.agentId, nowMs).catch(reportError);
    }
  }
}, 10 * 60_000);
cliDreamingWatch.unref();
const signatureWatch = setInterval(() => {
  if (relay.ready && !updateHolding) void signatures.refresh().catch(reportError);
}, 10_000);
signatureWatch.unref();
const workStoragePruneWatch = setInterval(() => {
  if (stopping) return;
  try {
    inbox.pruneWorkStorage();
  } catch (error) {
    reportError(error);
  }
}, 10 * 60_000);
workStoragePruneWatch.unref();
process.stdout.write(`Node ${config.node.node_id} ready; DSH hosts=${runtime.partitions.size}\n`);
async function stop() {
  if (stopping) return;
  stopping = true;
  workerProbes.abort();
  clearTimeout(relayRecoveryTimer);
  for(const recovery of readyRecovery.values())clearTimeout(recovery.timer);
  clearInterval(signatureWatch);
  clearInterval(cliDreamingWatch);
  clearInterval(workStoragePruneWatch);
  trajectory.closeAll();
  const finish = async (close:()=>unknown) => {
    try { await close(); } catch (error) { reportError(error); process.exitCode=1; }
  };
  // Reject new traffic and cancel execution before waiting on maintenance.
  // Keep stores and host tools alive until the runtime finishes flushing.
  const disconnect = finish(() => relay.stop());
  const drain = finish(() => runtime.shutdown());
  await finish(() => localBridge.close());
  for (const close of [
    ()=>logicalClock?.close(), ()=>capabilityRequests.cancelAll(), ()=>deletions.close(), ()=>inspector.close(),
    ()=>progressPublisher.stop(), ()=>localWorkHub.close(), ()=>workSync.stop(), ()=>updater.close(), ()=>wechatLogin?.stop(), ()=>modelSetup.stop(), ()=>managed.stop(), ()=>managedEventSources.stop(),
    ()=>paRuntime.stopWatchers(), ()=>heartbeat.stop(), ()=>Promise.resolve(hostScheduler.stop()), ()=>knowledge.stop(), ()=>workflows.stop(),
    ()=>drain, ()=>hostComputer.close(), ()=>hostDynamicMcp.closeAll(), ()=>Promise.resolve(hostCredentialVault.close()), ()=>Promise.resolve(handoffStore.close()), ()=>workerApprovals.stop(),
  ]) await finish(close);
  for (const agent of agents) {
    const child=supervisors.get(RuntimePartitions.key(agent))?.process;
    if (!child?.pid || child.exitCode!==null || child.signalCode!==null) await finish(()=>agentLifecycle.recordStopped(agent.agentId));
  }
  for (const close of [
    ()=>disconnect, ()=>product.stop(), ()=>globalProduct.stop(), ()=>Promise.allSettled(readyRecoveryTasks),
    ()=>operations.close(), ()=>external.stop(), ()=>inbox.close(), ()=>eventInbox.close(), ()=>store.close(),
  ]) await finish(close);
  // A failed tree termination can leave an execution owner alive. Releasing the
  // foreground lock before its exit would admit another Gateway for this home.
  await Promise.all([...supervisors.values()].map(supervisor=>{
    const child=supervisor.process;
    if (child?.pid && child.exitCode===null && child.signalCode===null)
      return new Promise<void>(resolve=>child.once('exit',()=>resolve()));
  }));
  await finish(()=>lifecycle.close());
}
process.once('SIGTERM', () => { void stop(); });
process.once('SIGINT', () => { void stop(); });

// Only the supervising host owns the write end of this inherited anonymous pipe.
if (process.platform === 'win32' && process.env.CREWDEN_SUPERVISED_GATEWAY === '1') {
  const control = createInterface({input: process.stdin});
  control.on('line', line => { if (line === 'stop') { control.close(); process.stdin.pause(); void stop(); } });
}
