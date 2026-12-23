import { typedRuntimeRequest } from '@nano/product-contracts/runtime-rpc';
import { type NodeParams } from '@nano/product-contracts/node-rpc';
import { AgentSignatures } from './agent-signatures.js';
import { definitionsForRole, effectiveFeatures, validateCapabilities } from '@nano/product-contracts/capabilities';
import { parseEnv } from 'node:util';
import { createInterface } from 'node:readline';
import { AgentDeletionLedger, NodeAgentDeletions } from './agent-deletion.js';
import { NodeAgentLifecycle } from './agent-lifecycle.js';
import { uploadAttachment, uploadScreenshot, downloadAttachment, fetchAuthorizedImageBase64 } from './file-transfer.js';
import { randomUUID } from 'node:crypto';
import { readFile, mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { RuntimePartitions } from './runtime-partitions.js';
import { NodeConfiguration } from './configuration.js';
import { loadNodeRelease } from './release.js';
import { NodeUpdater } from './node-updater.js';
import { applyGatewayEnvironment, browserPairingFile } from './lifecycle.js';
import { providerProfiles } from './providers.js';
import { RuntimeVerification } from './runtime-verification.js';
import { ModelSetup } from './model-setup.js';
import { LocalNodeBridge } from './local-bridge.js';
import { stitchLocalLongTurnItems } from './local-work-projection.js';
import { type WorkItem, type WorkTurnPage, type WorkView } from '@nano/product-contracts/im-work-http';
import { createDaemonModelImporter } from './solo-bridge.js';
import { protectConnectionDirectory } from './local-connection.js';
import { readMachineBootToken } from './platform-io.js';
import { ChannelKey } from '@nano/channels';
import { NodeStore, SingleThread, WorkerApprovals, InboxStore, EventInboxStore, ConfigurationOperations, type Heartbeat, assemblePersonalAssistantRuntime, isProactivePlanningEnabled, ConversationHistory, syncBuiltinSkills, type GlobalAgent, type PersonalAssistantRuntime, type ProactiveCoordinator } from '@nano/personal-assistant';
import { type AgentConfiguration } from '@nano/product-contracts';
import { ConfigurationInspector, InspectionError, RpcError } from '@nano/dsh-integration/client';
import { applyNodeInternals } from '@nano/cli-runtime';
import { type LogicalClockController } from './logical-clock.js';
import { migrateAgentHomes } from './agent-home-migration.js';
import { createNodeCommands } from './node-command-handlers.js';
import { prepareWorkerCatalog, installWorkerCatalog } from './worker-catalog-service.js';
import { createRelaySession, type RelaySession } from './relay-session.js';
import { createRelayInbound } from './relay-inbound.js';
import { createRuntimeHosts, type RuntimeHosts, createHostTools } from './runtime-hosts.js';
import { createRuntimeRecovery, type RuntimeRecovery } from './runtime-recovery.js';
import { createHostSchedule, installProductBridge, createNodeClock, type HostSchedule, type ProductCalls } from './runtime-product-bridge.js';
import { createChannelHost } from './channel-host.js';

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

let admissions = 0;
async function trackAdmission<T>(action: () => Promise<T>): Promise<T> {
  admissions++;
  try { return await action(); } finally { admissions--; }
}
async function admitted<T>(action: () => Promise<T>): Promise<T> {
  if (stopping) throw new Error('Node is stopping');
  if (updateHolding) throw new Error('Computer is preparing to update');
  return trackAdmission(action);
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
const workerProbes = new AbortController();
const catalog = await prepareWorkerCatalog(configuration,workerProbes.signal);
const workerModelCatalog = catalog.manager;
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
const tools = createHostTools(configuration,agents,home);
const {nodeRedaction,hostCredentialVault,hostDynamicMcp,hostComputer,handoffStore}=tools;
catalog.syncAcpLaunches(catalog.launches,nodeRedaction);
// Hold new admissions until old Work has been projected and the operation is applied.
const recoveringRoots = new Map<string,string>();
const store = new NodeStore(join(home, 'node.sqlite3'), config.node.user_id);
const inbox = new InboxStore(join(home, 'global.sqlite3'));
inbox.attachToolReferences(store.toolReferences);
const eventInbox = new EventInboxStore(join(home, 'event-inbox.sqlite3'));
let agentLifecycle: NodeAgentLifecycle;
let product: SingleThread;
let paRuntime: PersonalAssistantRuntime<ProactiveCoordinator>;
let globalProduct: GlobalAgent;
let operations: ConfigurationOperations;
let logicalClock: LogicalClockController | undefined;
const productCalls: ProductCalls = new Map();
const channelKey = await ChannelKey.load(join(dirname(configPath), 'channel-credentials-v1.pem'));
const reportError = (error: unknown) => process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
async function settlePartitions(tasks: Promise<unknown>[]): Promise<void> {
  for (const result of await Promise.allSettled(tasks)) if (result.status === 'rejected') reportError(result.reason);
}

// Constructors capture callbacks here. The first start happens only after all consumers are installed.
const schedule:HostSchedule=createHostSchedule({
 configuration, agents, store, home, catalog, nodeRedaction, reportError,
 stopping:()=>stopping, recovering:id=>recoveringRoots.has(id),
 get hosts(){return hosts}, get product(){return product}, get globalProduct(){return globalProduct},
});
const {hostScheduler,cliDreamingRunner}=schedule;
const hosts:RuntimeHosts=createRuntimeHosts({
 configuration, configPath, agents, home, env, inspector, release, deletionLedger, tools, schedule,
 catalog, store, lifecycle, admitted, reportError, stopping:()=>stopping, updating:()=>Boolean(updateHolding),
 recovering:id=>recoveringRoots.has(id),
 get agentLifecycle(){return agentLifecycle}, get connection(){return connection},
 get recovery(){return recovery}, get operations(){return operations},
 get globalProduct(){return globalProduct}, get workerApprovals(){return workerApprovals},
 get modelSetup(){return modelSetup},get workers(){return workers},
 get logicalClock(){return logicalClock}, get proactiveCoordinator(){return paRuntime.proactive},
});
const {runtime,cliDegradedAgents,supervisors,cliMainInstanceId,runningSessionsByPartition,
reclaimDormantOrdinary,reportCliHealthToIm}=hosts;
const modelSetup = new ModelSetup(configuration, runtime, undefined, {
  snapshot: () => workerModelCatalog.snapshot(),
  cachedSnapshot: () => workerModelCatalog.cachedSnapshot(),
  refresh: () => workers.refreshWorkerCatalogAndBroadcast('always'),
});
const verification = new RuntimeVerification(configuration,runtime,modelSetup);
const signatures = new AgentSignatures(agents,
  agentId => agentLifecycle.allowed(agentId) && runtime.availableFor(agentId),
  agentId => configuration.roleHome(agentId),
  prompt => runtime.request('configuration.signature',prompt) as Promise<{text:string}>,
);
const connection:RelaySession = createRelaySession({
 configPath,configuration,release,agents,channelKey,signatures,store,inbox,runtime,lifecycle,reportError,
 stopping:()=>stopping, onFrame:frame=>inbound.onFrame(frame),
 cancelInspections:()=>capabilityRequests.cancelAll(),
 get agentLifecycle(){return agentLifecycle}, get deletions(){return deletions},
 get managed(){return managed},get managedEventSources(){return managedEventSources},
 recoverAfterReady:(...args)=>recovery.recoverAfterReady(...args),
 schedulePartitionRecovery:(...args)=>recovery.schedulePartitionRecovery(...args),
 reportPersonalAvailability:(...args)=>recovery.reportPersonalAvailability(...args),
 syncRuntimeTimeZone:()=>syncRuntimeTimeZone(),
 recoverWakeups:()=>inbound.recoverOrdinaryCredentialWakeups(),
});
const { relay, trajectory, authorizeLan, im, workSync, progressPublisher, localWorkHub }=connection;
const workers = installWorkerCatalog({
  catalog, configuration, agents, runtime, relay, inspector, release, nodeRedaction,
  cli: () => hosts.cliMainRuntime, updating: () => Boolean(updateHolding), trackAdmission, reportError,
});
const { capabilityRequests, publishCatalogChange } = workers;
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


const {external,managed,managedEventSources,wechatLogin}=createChannelHost({
 home,env,config,agents,channelKey,connection,store,eventInbox,deletionLedger,admitted,reportError,
 get product(){return product},get globalProduct(){return globalProduct},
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
const {tasks,proactive:proactiveCoordinator}=paRuntime;
globalProduct=paRuntime.globalAgent;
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
      return hosts.instanceFor(binding.agentId);
    }
  },
});
const {scheduleDeletions,syncRuntimeTimeZone}=installProductBridge({
 agents,config,configuration,hosts,tools,hostScheduler,store,product,paRuntime,productCalls,reportError,settlePartitions,
});
const recovery:RuntimeRecovery=createRuntimeRecovery({
 config,store,inbox,connection,external,product,paRuntime,scheduleDeletions,runtime,admitted,reportError,settlePartitions,
 updating:()=>Boolean(updateHolding),get agentLifecycle(){return agentLifecycle},
});
const {knowledge,workflows,reportPersonalAvailability}=recovery;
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
  hosts.cliMainRuntime?.releaseRecovery(agentId);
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
    if (!hosts.cliMainRuntime) throw busy();
    interruptedTurn=await hosts.cliMainRuntime.recoverAgent(id,switching,idleOnly,restart ? binding.sessionId : undefined);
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
      if (prevRuntime !== 'dsh' && hosts.cliMainRuntime) {
        if (previous?.mode !== 'global') await hosts.cliMainRuntime.drainAgent(next.agentId);
        for (const binding of activeBindings) {
          const summary = hosts.cliMainRuntime.exportHandoffSummary(next.agentId, binding.sessionId);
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
          await hosts.cliMainRuntime.unregisterAgent(next.agentId);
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
      if (crossingDshBoundary && prevRuntime !== 'dsh') await hosts.cliMainRuntime?.unregisterAgent(id);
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
const history=new ConversationHistory({ agents,store,runtime:runtime.product,externalConversation:(agentId,source,chatId)=>external.historyConversation(agentId,source,chatId)});
for(const partition of runtime.partitions.values()) recovery.installPartitionConsumers(partition);
const clock = createNodeClock({
 home,config,agents,store,hosts,product,external,connection,paRuntime,deletionLedger,schedule,settlePartitions,
 get agentLifecycle(){return agentLifecycle},stopping:()=>stopping,updating:()=>Boolean(updateHolding),
 recovering:id=>recoveringRoots.has(id),reportError,publishCatalogChange,
 isBusy:()=>admissions>0 || product.busy || globalProduct.busy || proactiveCoordinator.busy || knowledge.busy || workflows.busy,
});
const { heartbeat }=clock;
logicalClock=clock.logicalClock;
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
    recovery.resume();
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
      ...(hosts.cliMainRuntime?.listAgentSessions(intent.agent_id).map(s => s.sessionId) ?? [])])];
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
    if (hosts.cliMainRuntime) {
      await hosts.cliMainRuntime.request('agent.deletion.purge', {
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
  refreshWorkers: () => workers.refreshWorkerCatalogAndBroadcast('always'),
  updateHolding: () => Boolean(updateHolding),
  updateRuntimeSettings: workers.applyNodeRuntimeSettings,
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
  upsertAcpWorker: workers.applyNodeAcpWorkerUpsert,
  deleteAcpWorker: workers.applyNodeAcpWorkerDelete,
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
    if (!connection.lan || updateHolding || stopping) return;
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
const dispatch = createNodeCommands({
  configPath, configuration, agents, runtime, relay, signatures, verification, operations, workers,
  recoverAssistant, heartbeat, paRuntime, scheduleDeletions, modelSetup, wechatLogin, history,
  inbox, managedEventSources, channelKey, reportError,
});
const inbound = createRelayInbound({
 connection, config, agents, store, runtime, product, paRuntime, managed, managedEventSources, workerApprovals,
 agentLifecycle, deletions, capabilityRequests, updater, dispatch, admitted, trackAdmission,
 stopping:()=>stopping, updating:()=>Boolean(updateHolding), syncRuntimeTimeZone, reportError,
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
  if (needsWarm && !stopping) return workers.refreshWorkerCatalogAndBroadcast('if-changed', items, { forceAuth: false });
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
  connection.cancelRecovery();
  recovery.cancelTimers();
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
    ()=>disconnect, ()=>product.stop(), ()=>globalProduct.stop(), ()=>recovery.settle(),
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
