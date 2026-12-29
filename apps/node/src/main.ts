import { randomUUID } from 'node:crypto';
import { createChangeGate } from './change-gate.js';
import { AgentSignatures } from './agent-signatures.js';
import { ThreadTitleHandler } from './thread-titles.js';
import { parseEnv } from 'node:util';
import { createInterface } from 'node:readline';
import { AgentDeletionLedger } from './agent-deletion.js';
import { type NodeAgentLifecycle } from './agent-lifecycle.js';
import { uploadAttachment, uploadScreenshot, downloadAttachment, fetchAuthorizedImageBase64 } from './file-transfer.js';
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
import { protectConnectionDirectory } from './local-connection.js';
import { readMachineBootToken } from './platform-io.js';
import { ChannelKey } from '@nano/channels';
import {
  NodeStore,
  SingleThread,
  WorkerApprovals,
  InboxStore,
  EventInboxStore,
  assemblePersonalAssistantRuntime,
  ConversationHistory,
  type GlobalAgent,
  type PersonalAssistantRuntime,
  type ProactiveCoordinator,
} from '@nano/personal-assistant';
import { type AgentConfiguration } from '@nano/product-contracts';
import { ConfigurationInspector } from '@nano/dsh-integration/client';
import { applyNodeInternals } from '@nano/cli-runtime';
import { type LogicalClockController } from './logical-clock.js';
import { createNodeCommands } from './node-command-handlers.js';
import { prepareWorkerCatalog, installWorkerCatalog } from './worker-catalog-service.js';
import { createRelaySession, type RelaySession } from './relay-session.js';
import { createRelayInbound } from './relay-inbound.js';
import { createRuntimeHosts, type RuntimeHosts, createHostTools } from './runtime-hosts.js';
import { createRuntimeRecovery, type RuntimeRecovery } from './runtime-recovery.js';
import {
  createHostSchedule,
  installProductBridge,
  createNodeClock,
  type HostSchedule,
  type ProductCalls,
} from './runtime-product-bridge.js';
import { createChannelHost } from './channel-host.js';
import { bindStageLocalPlugin } from './event-plugin-artifacts.js';
import { prepareConfiguredAgents, createAgentConfiguration } from './agent-configuration-service.js';
import { createAgentLifecycle } from './agent-lifecycle-host.js';
import { createLocalNodeService } from './local-node-service.js';
import { scheduleDesktopControlBootRecovery } from './desktop-control-recovery.js';

const configIndex = process.argv.indexOf('--config');
if (configIndex < 0 || !process.argv[configIndex + 1])
  throw new Error('Usage: node apps/node/lib/main.js --config <gateway.yaml>');
const configPath = resolve(process.argv[configIndex + 1]!);
try {
  const migration = JSON.parse(await readFile(join(dirname(configPath), 'migration-report.json'), 'utf8')) as {
    blockers: string[];
  };
  if (migration.blockers.length)
    throw new Error(
      `Migration has ${migration.blockers.length} unreconciled operations; inspect migration-report.json before starting`,
    );
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}
const deletionLedger = new AgentDeletionLedger(`${configPath}.deletions.sqlite3`);
const configuration = await NodeConfiguration.read(configPath, deletionLedger.states());
const config = configuration.value;
await protectConnectionDirectory(configPath, config.im_service.url, false, config.im_service.lan_im_id);
const release = await loadNodeRelease();
let stopping = false;
const { updating, prepareChange, resumeChange } = createChangeGate({
  get runtime(): RuntimePartitions { return runtime; },
  get events() { return managedEventSources; },
  busy: changeBusy,
  stopping: () => stopping,
  resumeRecovery: () => recovery.resume(),
  admitted,
  recover: recoverAfterChange,
});

let admissions = 0;
async function trackAdmission<T>(action: () => Promise<T>): Promise<T> {
  admissions++;
  try {
    return await action();
  } finally {
    admissions--;
  }
}
async function admitted<T>(action: () => Promise<T>): Promise<T> {
  if (stopping) throw new Error('Node is stopping');
  if (updating()) throw new Error('Computer is preparing to update');
  return trackAdmission(action);
}
applyGatewayEnvironment(config);
applyNodeInternals({
  NANO_BROWSER_PAIRING_FILE: browserPairingFile(configPath, config.node),
  ...(config.gateway?.environment?.NANO_OWNER_CONFIG_ROOT ? { NANO_OWNER_CONFIG_ROOT: configuration.ownerRoot } : {}),
});
const imOverride = process.argv.indexOf('--im-service-url');
if (imOverride >= 0) config.im_service.url = process.argv[imOverride + 1]!;
const { lifecycle } = await import('./foreground-lease.js');
if (!config.node.user_id || !config.im_service.token) throw new Error('Bind this node before starting its runtime');
const home = join(dirname(configPath), '.dsh-runtime', config.node.node_id);
await mkdir(home, { recursive: true });
const { env } = providerProfiles(config.llm);
const workerProbes = new AbortController();
const catalog = await prepareWorkerCatalog(configuration, workerProbes.signal);
const workerModelCatalog = catalog.manager;
const modelEnvironment = await readFile(join(home, '.env'), 'utf8').catch((error) => {
  if (error.code === 'ENOENT') return '';
  throw error;
});
Object.assign(env, parseEnv(modelEnvironment));
const inspector = new ConfigurationInspector({
  root: join(home, '.configuration-inspections'),
  env,
  onLog: (text) => process.stderr.write(text),
});
const hasAnyDshWorkAtStartup =
  config.llm.providers.length > 0 || config.agents.some((a) => (a.main_runtime ?? 'dsh') === 'dsh');
if (hasAnyDshWorkAtStartup) {
  // Failed inspection recovery must not prevent durable conversation runtimes from starting.
  await inspector.initialize().catch((error) => process.stderr.write(`${String(error)}\n`));
}
const machineBoot = await readMachineBootToken().catch((error) => {
  process.stderr.write(`[node] boot token probe failed, falling back to process start epoch: ${String(error)}\n`);
  return `fallback-${Date.now()}`;
});
const agents = await prepareConfiguredAgents(configuration);
const tools = createHostTools(configuration, agents, home);
const { nodeRedaction, hostCredentialVault, hostDynamicMcp, hostComputer, handoffStore } = tools;
catalog.syncAcpLaunches(catalog.launches, nodeRedaction);
const store = new NodeStore(join(home, 'node.sqlite3'), config.node.user_id);
const inbox = new InboxStore(join(home, 'global.sqlite3'));
inbox.attachToolReferences(store.toolReferences);
const eventInbox = new EventInboxStore(join(home, 'event-inbox.sqlite3'));
let agentLifecycle: NodeAgentLifecycle;
let product: SingleThread;
let paRuntime: PersonalAssistantRuntime<ProactiveCoordinator>;
let globalProduct: GlobalAgent;

let logicalClock: LogicalClockController | undefined;
const productCalls: ProductCalls = new Map();
const channelKey = await ChannelKey.load(join(dirname(configPath), 'channel-credentials-v1.pem'));
const reportError = (error: unknown) =>
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
async function settlePartitions(tasks: Promise<unknown>[]): Promise<void> {
  for (const result of await Promise.allSettled(tasks)) if (result.status === 'rejected') reportError(result.reason);
}

// Constructors capture callbacks here. The first start happens only after all consumers are installed.
const schedule: HostSchedule = createHostSchedule({
  configuration,
  agents,
  store,
  inbox,
  home,
  catalog,
  nodeRedaction,
  reportError,
  stopping: () => stopping,
  recovering: (id) => isRecovering(id),
  get hosts() {
    return hosts;
  },
  get product() {
    return product;
  },
  get globalProduct() {
    return globalProduct;
  },
});
const { hostScheduler } = schedule;
const hosts: RuntimeHosts = createRuntimeHosts({
  configuration,
  configPath,
  agents,
  home,
  env,
  inspector,
  release,
  deletionLedger,
  tools,
  schedule,
  catalog,
  store,
  inbox,
  lifecycle,
  admitted,
  reportError,
  stopping: () => stopping,
  updating,
  recovering: (id) => isRecovering(id),
  get agentLifecycle() {
    return agentLifecycle;
  },
  get connection() {
    return connection;
  },
  get recovery() {
    return recovery;
  },
  get operations() {
    return operations;
  },
  get globalProduct() {
    return globalProduct;
  },
  get workerApprovals() {
    return workerApprovals;
  },
  get modelSetup() {
    return modelSetup;
  },
  get workers() {
    return workers;
  },
  get logicalClock() {
    return logicalClock;
  },
  get proactiveCoordinator() {
    return paRuntime.proactive;
  },
});
const { runtime, supervisors } = hosts;
const modelSetup = new ModelSetup(configuration, runtime, undefined, {
  snapshot: () => workerModelCatalog.snapshot(),
  cachedSnapshot: () => workerModelCatalog.cachedSnapshot(),
  refresh: () => workers.refreshWorkerCatalogAndBroadcast('always'),
});
const verification = new RuntimeVerification(configuration, runtime, modelSetup);
const signatures = new AgentSignatures(
  agents,
  (agentId) => agentLifecycle.allowed(agentId) && runtime.availableFor(agentId),
  (agentId) => configuration.roleHome(agentId),
  (prompt) => runtime.request('configuration.signature', prompt) as Promise<{ text: string }>,
);
const threadTitles = new ThreadTitleHandler(
  agents,
  (agentId) => agentLifecycle.allowed(agentId) && runtime.availableFor(agentId),
  (prompt) => runtime.request('runtime.oneshot_text', prompt) as Promise<{ text: string }>,
);
const connection: RelaySession = createRelaySession({
  configPath,
  configuration,
  release,
  agents,
  channelKey,
  signatures,
  store,
  inbox,
  runtime,
  lifecycle,
  reportError,
  stopping: () => stopping,
  updating,
  onFrame: (frame) => inbound.onFrame(frame),
  cancelInspections: () => capabilityRequests.cancelAll(),
  get agentLifecycle() {
    return agentLifecycle;
  },
  get deletions() {
    return deletions;
  },
  reconcileOrphanDeletions: (knownIds, pendingIntents) =>
    lifecycleHost.reconcileOrphanDeletions(knownIds, pendingIntents),
  get managed() {
    return managed;
  },
  get managedEventSources() {
    return managedEventSources;
  },
  recoverAfterReady: (...args) => recovery.recoverAfterReady(...args),
  schedulePartitionRecovery: (...args) => recovery.schedulePartitionRecovery(...args),
  reportPersonalAvailability: (...args) => recovery.reportPersonalAvailability(...args),
  syncRuntimeTimeZone: () => syncRuntimeTimeZone(),
  recoverWakeups: () => inbound.recoverOrdinaryCredentialWakeups(),
  scheduleReceipts: () => globalProduct?.scheduleReceipts(),
});
const { relay, trajectory, authorizeLan, im, workSync, progressPublisher, localWorkHub } = connection;
const workers = installWorkerCatalog({
  health: connection.health,
  catalog,
  configuration,
  agents,
  runtime,
  relay,
  inspector,
  release,
  nodeRedaction,
  cli: () => hosts.cliMainRuntime,
  reclaimDormantOrdinary: () => hosts.reclaimDormantOrdinary(),
  updating,
  trackAdmission,
  isAgentDisabled: (agentId) => store.lifecycle.snapshot(agentId)?.desired === 'disabled',
  reportError,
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

const { external, managed, managedEventSources, wechatLogin } = createChannelHost({
  home,
  env,
  config,
  agents,
  channelKey,
  connection,
  store,
  eventInbox,
  deletionLedger,
  admitted,
  reportError,
  get product() {
    return product;
  },
  get globalProduct() {
    return globalProduct;
  },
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
  uploadScreenshot: (input) => uploadScreenshot(im, input),
  stageExternalImage: (input) => external.stageOutboundImage(input),
  uploadAttachment: (input) => uploadAttachment(im, input),
  downloadAttachment: (input) =>
    downloadAttachment(
      {
        authorize: authorizeLan,
        baseUrl: config.im_service.url,
        token: () => relay.registration?.gateway_access_token ?? config.im_service.token,
        nodeHome: home,
        resolveExternalAttachment: (url, agentId) => external.resolveAttachment(url, agentId),
      },
      input,
    ),
  onError: (error) => reportError(error),
  onWork: () => workSync.signal(),
  onProgress: (id, state) => {
    progressPublisher.update(id, state);
    localWorkHub.publishProgress(id, state ? { ...state, server_ms: Date.now(), quiet: false } : null);
  },
  authorityEpoch: () => relay.registration?.node_epoch,
  drain: async (sessionId) => {
    await Promise.allSettled([...productCalls.values()].filter((c) => c.sessionId === sessionId).map((c) => c.promise));
  },
  eventSources: {
    eventInbox,
    managedEventSources,
    stageLocalPlugin: bindStageLocalPlugin(
      (agentId) => agents.find((a) => a.agentId === agentId)?.agentHome ?? join(home, 'agents', agentId),
      { ...process.env, ...env },
    ),
  },
  proactive: {
    available: (agentId) =>
      !stopping &&
      !updating() &&
      !isRecovering(agentId) &&
      !inbox.isCliPausedDegraded(agentId) &&
      runtime.availableFor(agentId) &&
      relay.ready,
  },
});
const { tasks, proactive: proactiveCoordinator } = paRuntime;
globalProduct = paRuntime.globalAgent;
const workerApprovals = new WorkerApprovals({
  nodeId: config.node.node_id,
  agents,
  store,
  runtime: runtime.product,
  relay,
  onError: reportError,
});
product = new SingleThread({
  nodeId: config.node.node_id,
  ownerId: config.node.user_id,
  agents,
  store,
  runtime: runtime.product,
  relay: external,
  onError: reportError,
  image: downloadImage,
  taskStop: (binding, input) => tasks.stop(binding, input),
  queueMessageReceipt: (input, read) => {
    try {
      inbox.queueNativeReceipt(input, read);
      globalProduct.scheduleReceipts();
    } catch (error) {
      reportError(error);
    }
  },
  recoveryGeneration: (binding) => {
    const channelAvailable = binding.conversationId.startsWith('external:')
      ? external.canRecoverConversation(binding.agentId, binding.conversationId)
      : relay.ready;
    if (!stopping && !updating() && channelAvailable && runtime.availableFor(binding.agentId)) {
      return hosts.instanceFor(binding.agentId);
    }
  },
});
schedule.setTimeZoneProvider(() => paRuntime.proactive.effectiveTimeZone());
const { scheduleDeletions, syncRuntimeTimeZone } = installProductBridge({
  agents,
  config,
  configuration,
  hosts,
  tools,
  hostScheduler,
  store,
  product,
  paRuntime,
  productCalls,
  reportError,
  settlePartitions,
});
const recovery: RuntimeRecovery = createRuntimeRecovery({
  config,
  store,
  inbox,
  connection,
  external,
  product,
  paRuntime,
  scheduleDeletions,
  runtime,
  admitted,
  reportError,
  settlePartitions,
  updating,
  get agentLifecycle() {
    return agentLifecycle;
  },
});
const { knowledge, workflows } = recovery;
const { operations, recoverAssistant, isRecovering, restorePending } = createAgentConfiguration({
  health: connection.health,
  home,
  configuration,
  store,
  inbox,
  agents,
  verification,
  hosts,
  workerModelCatalog,
  deletionLedger,
  paRuntime,
  product,
  external,
  hostScheduler,
  handoffStore,
  scheduleDeletions,
  recovery,
  get heartbeat() {
    return heartbeat;
  },
  get agentLifecycle() {
    return agentLifecycle;
  },
  reportError,
  pendingGraceMs: 2_500,
  onConfigSettled: (result) => connection.reportConfigApplyResult(result),
});
await restorePending();
const history = new ConversationHistory({
  agents,
  store,
  runtime: runtime.product,
  externalConversation: (agentId, source, chatId) => external.historyConversation(agentId, source, chatId),
});
for (const partition of runtime.partitions.values()) recovery.installPartitionConsumers(partition);
const clock = createNodeClock({
  home,
  config,
  agents,
  store,
  inbox,
  hosts,
  product,
  external,
  connection,
  paRuntime,
  deletionLedger,
  schedule,
  settlePartitions,
  get agentLifecycle() {
    return agentLifecycle;
  },
  stopping: () => stopping,
  updating,
  recovering: (id) => isRecovering(id),
  reportError,
  publishCatalogChange,
  isBusy: () =>
    admissions > 0 ||
    product.busy ||
    globalProduct.busy ||
    proactiveCoordinator.busy ||
    knowledge.busy ||
    workflows.busy,
});
const { heartbeat } = clock;
logicalClock = clock.logicalClock;
// Desktop relocation and release updates share the runtime admission barrier.
function changeBusy(): boolean {
  return (
    admissions > 0 ||
    inspector.metrics().preview_active > 0 ||
    modelSetup.busy ||
    wechatLogin?.busy ||
    product.busy ||
    globalProduct.busy ||
    heartbeat.busy ||
    proactiveCoordinator.busy ||
    operations.busy ||
    knowledge.busy ||
    workflows.busy
  );
}
async function recoverAfterChange() {
  if (relay.ready)
    await tasks.recoverStops(
      agents.filter((agent) => runtime.availableFor(agent.agentId)).map((agent) => agent.agentId),
    );
  await external.recover();
  await product.recover(!relay.ready);
  await globalProduct.recover();
  await knowledge.recover();
  await workflows.recover();
}
const updater = new NodeUpdater(configuration, {
  authorize: authorizeLan,
  onError: (error) => reportError(error),
  prepare: prepareChange,
  resume: resumeChange,
});
const lifecycleHost = createAgentLifecycle({
  configuration,
  home,
  agents,
  store,
  inbox,
  eventInbox,
  machineBoot,
  hosts,
  recovery,
  tools,
  hostScheduler,
  connection,
  operations,
  managed,
  managedEventSources,
  external,
  heartbeat,
  workerApprovals,
  product,
  paRuntime,
  deletionLedger,
  admitted,
  reportError,
  isRecovering,
  updating,
});
agentLifecycle = lifecycleHost.agentLifecycle;
const { deletions } = lifecycleHost;
const localBridge = createLocalNodeService({
  configPath,
  configuration,
  agents,
  home,
  modelSetup,
  hosts,
  workers,
  workerModelCatalog,
  store,
  inbox,
  deletionLedger,
  connection,
  updating,
  stopping: () => stopping,
  trackAdmission,
  prepareChange,
  resumeChange,
  reportError,
  activeProductTasks: () =>
    productCalls.size +
    Number(admissions > 0) +
    Number(product.busy) +
    Number(globalProduct.busy) +
    Number(heartbeat.busy) +
    Number(workflows.busy),
});
const dispatch = createNodeCommands({
  configPath,
  configuration,
  agents,
  runtime,
  relay,
  signatures,
  threadTitles,
  verification,
  operations,
  workers,
  recoverAssistant,
  heartbeat,
  paRuntime,
  scheduleDeletions,
  modelSetup,
  wechatLogin,
  history,
  inbox,
  managedEventSources,
  channelKey,
  reportError,
});
const inbound = createRelayInbound({
  connection,
  config,
  agents,
  store,
  runtime,
  product,
  paRuntime,
  managed,
  managedEventSources,
  workerApprovals,
  agentLifecycle,
  deletions,
  capabilityRequests,
  updater,
  dispatch,
  admitted,
  trackAdmission,
  stopping: () => stopping,
  updating,
  syncRuntimeTimeZone,
  reportError,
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
workers.warmOnStartup(() => stopping);
const cancelDesktopControlRecovery = scheduleDesktopControlBootRecovery({
  agents,
  store,
  stopping: () => stopping,
  reportError,
});
void relay.start().catch(reportError);
paRuntime.startWatchers(reportError);
heartbeat.start();
hostScheduler.start();
const cliDreamingWatch = clock.startDreamingWatch();
const signatureWatch = setInterval(() => {
  if (relay.ready && !updating()) void signatures.refresh().catch(reportError);
}, 10_000);
signatureWatch.unref();
const workStoragePruneWatch = setInterval(() => {
  if (stopping) return;
  try {
    // Cap per-tick raw journal deletes so post-offline catch-up drains smoothly across ticks.
    inbox.pruneWorkStorage({ maxJournalDeleteRows: 5_000 });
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
  cancelDesktopControlRecovery();
  connection.cancelRecovery();
  recovery.cancelTimers();
  clearInterval(signatureWatch);
  clearInterval(cliDreamingWatch);
  clearInterval(workStoragePruneWatch);
  trajectory.closeAll();
  const finish = async (close: () => unknown) => {
    try {
      await close();
    } catch (error) {
      reportError(error);
      process.exitCode = 1;
    }
  };
  // Reject new traffic and cancel execution before waiting on maintenance.
  // Keep stores and host tools alive until the runtime finishes flushing.
  const disconnect = finish(() => relay.stop());
  const drain = finish(() => runtime.shutdown());
  await finish(() => localBridge.close());
  for (const close of [
    () => logicalClock?.close(),
    () => capabilityRequests.cancelAll(),
    () => deletions.close(),
    () => inspector.close(),
    () => progressPublisher.stop(),
    () => localWorkHub.close(),
    () => workSync.stop(),
    () => updater.close(),
    () => wechatLogin?.stop(),
    () => modelSetup.stop(),
    () => managed.stop(),
    () => managedEventSources.stop(),
    () => paRuntime.stopWatchers(),
    () => heartbeat.stop(),
    () => Promise.resolve(hostScheduler.stop()),
    () => knowledge.stop(),
    () => workflows.stop(),
    () => drain,
    () => hostComputer.close(),
    () => hostDynamicMcp.closeAll(),
    () => Promise.resolve(hostCredentialVault.close()),
    () => Promise.resolve(handoffStore.close()),
    () => workerApprovals.stop(),
  ])
    await finish(close);
  for (const agent of agents) {
    const child = supervisors.get(RuntimePartitions.key(agent))?.process;
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null)
      await finish(() => agentLifecycle.recordStopped(agent.agentId));
  }
  for (const close of [
    () => disconnect,
    () => product.stop(),
    () => globalProduct.stop(),
    () => recovery.settle(),
    () => operations.close(),
    () => external.stop(),
    () => inbox.close(),
    () => eventInbox.close(),
    () => store.close(),
  ])
    await finish(close);
  // A failed tree termination can leave an execution owner alive. Releasing the
  // foreground lock before its exit would admit another Gateway for this home.
  await Promise.all(
    [...supervisors.values()].map((supervisor) => {
      const child = supervisor.process;
      if (child?.pid && child.exitCode === null && child.signalCode === null)
        return new Promise<void>((resolve) => child.once('exit', () => resolve()));
    }),
  );
  await finish(() => lifecycle.close());
}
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
