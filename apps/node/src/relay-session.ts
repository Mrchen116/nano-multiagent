import { HostHealth } from './host-diagnostics.js';
import { RecoveryRetry } from './recovery-retry.js';
import { nodeRegistrationAck } from '@nano/product-contracts/im-chat-http';
import { type AgentSignatures } from './agent-signatures.js';
import { type NodeAgentDeletions, startWorkWithPendingDeletions } from './agent-deletion.js';
import { type NodeAgentLifecycle } from './agent-lifecycle.js';
import { requestIm, type ImRequestOptions } from './im-http.js';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { type RuntimePartitions, type RuntimePartition } from './runtime-partitions.js';
import { type NodeConfiguration } from './configuration.js';
import { NodeTrajectory } from './trajectory.js';
import { LocalWorkHub } from './local-work-hub.js';
import { LanIdentity } from './lan-identity.js';
import { WebRelayConnection, type ChannelKey, type WebRelayOptions } from '@nano/channels';
import { ProgressPublisher } from './work-progress.js';
import {
  WorkSync,
  type NodeStore,
  type InboxStore,
  type ManagedEventSources,
  type ManagedChannels,
} from '@nano/personal-assistant';
import { type AgentConfiguration, type ConfigurationResult } from '@nano/product-contracts';
import { type NodeRelease } from '@nano/product-contracts/node-update';

interface SessionOptions {
  configPath: string;
  configuration: NodeConfiguration;
  release: NodeRelease;
  agents: AgentConfiguration[];
  channelKey: ChannelKey;
  signatures: AgentSignatures;
  store: NodeStore;
  inbox: InboxStore;
  runtime: RuntimePartitions;
  lifecycle: Pick<typeof import('./foreground-lease.js').lifecycle, 'connected'>;
  reportError(error: unknown): void;
  stopping(): boolean;
  updating?(): boolean;
  onFrame: WebRelayOptions['onFrame'];
  cancelInspections(): void;
  capabilitiesRevision?(): number;
  readonly agentLifecycle: NodeAgentLifecycle;
  readonly deletions: NodeAgentDeletions;
  reconcileOrphanDeletions?(
    knownDeletionAgentIds?: readonly string[],
    pendingIntents?: readonly { agent_id: string }[],
  ): Promise<void>;
  readonly managed: ManagedChannels;
  readonly managedEventSources: ManagedEventSources;
  recoverAfterReady(key: string, generation: string, current: () => boolean, restore: () => Promise<void>): void;
  schedulePartitionRecovery(partition: RuntimePartition, generation: string, current: () => boolean): void;
  reportPersonalAvailability(partition: RuntimePartition, available: boolean): Promise<void>;
  syncRuntimeTimeZone(): Promise<void>;
  recoverWakeups(): Promise<void>;
  scheduleReceipts(): void;
}

/** Construct one connection. The owner starts it only after the product handlers are bound. */
export function createRelaySession(options: SessionOptions) {
  const {
    configuration,
    configPath,
    release,
    agents,
    channelKey,
    signatures,
    store,
    inbox,
    runtime,
    lifecycle,
    reportError,
  } = options;
  const config = configuration.value;
  let registrationRetry: RecoveryRetry | undefined;
  let lifecycleSync: Promise<void> = Promise.resolve();
  let registrationGeneration = 0;
  const bootId = randomUUID();
  const lan = config.im_service.lan_im_id === undefined ? undefined : new LanIdentity(config.im_service, configPath);
  const authorizeLan =
    lan &&
    (async () => {
      if (!relay.ready) throw new Error('LAN IM unavailable');
      const signal = await lan.authorize();
      if (!relay.ready || signal.aborted) throw new Error('LAN IM unavailable');
      return signal;
    });
  const health = new HostHealth(configuration);
  const relay = new WebRelayConnection({
    direct: !!lan,
    url: config.im_service.url,
    requiredCapabilities: ['relay_request_ids', 'work_sync_http', 'agent_lifecycle_v1'],
    credentials: async () => {
      if (lan) await lan.reconnect();
      return {
        accessToken: config.im_service.token,
        registration: {
          node_id: config.node.node_id,
          node_name: config.node.node_name ?? config.node.node_id,
          version: release.version,
          release,
          agents: agents.map((agent) => agent.agentId),
          user_id: config.node.user_id,
          model_revision: configuration.modelRevision,
          boot_id: bootId,
          capabilities_revision: options.capabilitiesRevision?.() ?? 0,
          agent_configurations: Object.fromEntries(
            config.agents.map((agent) => [agent.agent_id, configuration.current(agent.agent_id)]),
          ),
          agent_workspaces: Object.fromEntries(agents.map((agent) => [agent.agentId, agent.workspace])),
          agent_work_modes: Object.fromEntries(agents.map((agent) => [agent.agentId, agent.mode])),
          agent_skills: Object.fromEntries(config.agents.map((agent) => [agent.agent_id, agent.skills ?? []])),
          agent_skills_selection_modes: Object.fromEntries(
            config.agents.map((agent) => [agent.agent_id, 'explicit_denylist']),
          ),
          agent_tool_allowlist: Object.fromEntries(
            config.agents.map((agent) => [agent.agent_id, agent.tool_allowlist ?? []]),
          ),
          ...channelKey.registration,
          capabilities: {
            node_secret_v1: true,
            channel_bootstrap: true,
            model_setup: true,
            agent_lifecycle_v1: true,
            agent_deletion_v1: true,
            pa_deletion_v1: true,
            work_interrupt_turn_v1: true,
            work_edge_relay: true,
          },
        },
      };
    },
    heartbeatPayload: () => ({
      node_id: config.node.node_id,
      status: 'online',
      agent_count: agents.length,
      version: release.version,
      signature_roles: signatures.snapshot(),
    }),

    onFrame: options.onFrame,
    onState: async (state) => {
      registrationRetry?.cancel();
      health.connecting(state);
      if (state !== 'ready') {
        if (lan && state !== 'connecting' && state !== 'registering') {
          lan.disconnect();
          workAvailable = false;
        }
        options.cancelInspections();
        await lifecycle.connected(false);
        trajectory?.closeAll();
        if (state === 'revoked') {
          workAvailable = false;
          await options.managed.revoke();
          await options.managedEventSources.revoke();
        }
        return;
      }
      const registration = relay.registration;
      if (!registration) return;
      channelKey.secretPolicy = nodeRegistrationAck.received.parse(registration).node_secret_policy;
      const generation = ++registrationGeneration;
      const warmPartitions = [...runtime.partitions.values()]
        .filter((partition) => partition.runtime.available)
        .map((partition) => ({ partition, runtimeGeneration: partition.generation }));
      const current = () => !options.stopping() && relay.ready && relay.registration === registration;
      let initialized = false;
      let bootDefer = 0;
      const retry = new RecoveryRetry();
      registrationRetry = retry;
      const recover = async () => {
        if (!current()) return;
        try {
          if (!initialized) {
            if (options.updating?.()) {
              options.recoverAfterReady('relay-registration-boot', `${generation}:${++bootDefer}`, current, () => recover());
              return;
            }
            const snapshot = nodeRegistrationAck.runtime.parse(registration);
            // Reconcile local orphan deletion fences BEFORE runtime.start() so unpurged orphans
            // are admitted into partitions cleanly without needing a node restart, while dormant
            // DSH partitions stay unstarted.
            if (options.reconcileOrphanDeletions && snapshot.known_deletion_agent_ids !== undefined) {
              await options.reconcileOrphanDeletions(snapshot.known_deletion_agent_ids, snapshot.agent_deletions);
              if (!current()) return;
            }
            const transitions = options.agentLifecycle.synchronize(snapshot.agent_lifecycles);
            lifecycleSync = transitions;
            // Target-specific Relay dispatch can proceed as soon as its transition
            // completes. Start Work transport before waiting on the rest of the node.
            void transitions.catch(() => {});
            for (const { partition, runtimeGeneration } of warmPartitions) {
              const runtimeCurrent = () =>
                current() && partition.generation === runtimeGeneration && partition.runtime.available;
              options.schedulePartitionRecovery(partition, `${runtimeGeneration}:${generation}`, runtimeCurrent);
            }
            await runtime.start();
            if (!current()) return;
            const pendingDeletions = snapshot.agent_deletions ?? [];
            const readyForInit = await startWorkWithPendingDeletions({
              intents: pendingDeletions,
              transitions,
              waitForAgent: (agentId) => options.agentLifecycle.waitFor(agentId),
              current,
              applyDeletion: (intent) => options.deletions.apply(intent),
              enableWork: () => {
                workAvailable = true;
                workSync.signal();
                progressPublisher.reconnect();
              },
              onError: reportError,
            });
            if (!readyForInit) return;
            if (typeof snapshot.owner_timezone === 'string') {
              store.setOwnerTimezone(snapshot.owner_timezone);
              await options.syncRuntimeTimeZone();
            }
            initialized = true;
          }
          options.recoverAfterReady('relay-registration', String(generation), current, async () => {
            for (const partition of runtime.partitions.values())
              await options.reportPersonalAvailability(partition, partition.runtime.available);
            if (current()) await options.managed.flush();
            if (current()) await options.managedEventSources.flush();
            if (current()) await options.recoverWakeups();
            if (current()) options.scheduleReceipts();
          });
          if (current()) await lifecycle.connected(true);
          if (current()) health.recovered();
        } catch (error) {
          reportError(error);
          // The transport reports callback failures but keeps the connection. Retry
          // the durable cut on this registration before reporting it recovered.
          if (current()) retry.schedule(() => void recover());
        }
      };
      await recover();
    },
    onError: (error) => reportError(error),
    onDiagnostic: (event) => {
      process.stderr.write(`${JSON.stringify({ ...event, node_id: config.node.node_id, component: 'im_relay' })}\n`);
    },
  });
  const trajectory = new NodeTrajectory({
    direct: !!lan,
    imUrl: config.im_service.url,
    runtime,
    valid: (scope) => {
      const binding = store.bindings().find((binding) => binding.sessionId === scope.rootSessionId);
      const agent = agents.find((item) => item.agentId === scope.rootAgentId);
      const validConversation =
        binding?.conversationId === `global:${scope.rootAgentId}` ||
        (binding?.conversationId === `history:${scope.rootSessionId}` && agent?.mode === 'global');
      return (
        relay.ready &&
        scope.nodeId === config.node.node_id &&
        scope.ownerId === config.node.user_id &&
        scope.nodeEpoch === relay.registration?.node_epoch &&
        binding?.ownerId === scope.ownerId &&
        binding?.agentId === scope.rootAgentId &&
        validConversation
      );
    },
  });
  async function im(path: string, options?: ImRequestOptions): Promise<unknown> {
    if (authorizeLan) {
      const signal = await authorizeLan();
      if (new URL(path, config.im_service.url).origin !== new URL(config.im_service.url).origin)
        throw new Error('Invalid LAN IM destination');
      options = {
        ...options,
        redirect: 'error',
        signal: options?.signal ? AbortSignal.any([options.signal, signal]) : signal,
      };
    }
    return requestIm(
      config.im_service.url,
      relay.registration?.gateway_access_token ?? config.im_service.token,
      path,
      options,
    );
  }
  let workAvailable = false;
  const progressPublisher = new ProgressPublisher(
    () => workAvailable && relay.ready,
    (agent_id, progress) => relay.request('node.work.progress', { node_id: config.node.node_id, agent_id, progress }),
  );
  const localWorkHub = new LocalWorkHub();
  inbox.onJournalAppended((event) => localWorkHub.publishJournalEvent(event));
  inbox.onHealthChanged((agentId, health) => localWorkHub.publishHealth(agentId, health));
  const workSync = new WorkSync({
    nodeId: config.node.node_id,
    inbox,
    url: config.im_service.url,
    authorize: authorizeLan,
    credentials: () => config.im_service.token,
    available: () => workAvailable,
    onError: reportError,
    edgeRelay: () => relay.registration?.work_edge_relay === 1,
    readyAgents: () =>
      inbox.readyWorkAgents(
        agents.filter((agent) => agent.mode === 'global').map((agent) => agent.agentId),
        (session) => store.bindingForSession(session)?.agentId,
      ),
  });

  return {
    health,
    relay,
    trajectory,
    im,
    authorizeLan,
    lan,
    workSync,
    progressPublisher,
    localWorkHub,
    get generation() {
      return registrationGeneration;
    },
    get lifecycleSync() {
      return lifecycleSync;
    },
    cancelRecovery() {
      registrationRetry?.cancel();
    },
    /** Report an asynchronously settled configuration result to IM over the active relay. */
    reportConfigApplyResult(result: ConfigurationResult) {
      if (result.status !== 'applied' && result.status !== 'rejected') return;
      if (!relay.ready) return;
      void relay
        .request('agent.config.apply.result', {
          ...result,
          request_id: `settled:${result.operation_id}:${randomUUID()}`,
          node_id: config.node.node_id,
        })
        .catch(() => {});
    },
  };
}
export type RelaySession = ReturnType<typeof createRelaySession>;
