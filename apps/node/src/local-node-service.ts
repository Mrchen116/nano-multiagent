import { type AgentDeletionLedger } from './agent-deletion.js';
import { randomUUID } from 'node:crypto';
import { isPrivateLanHttpOrigin } from './bootstrap.js';
import { type NodeConfiguration } from './configuration.js';
import { type ModelSetup } from './model-setup.js';
import { LocalNodeBridge } from './local-bridge.js';
import { stitchLocalLongTurnItems } from './local-work-projection.js';
import { type WorkItem, type WorkTurnPage, type WorkView } from '@nano/product-contracts/im-work-http';
import { createDaemonModelImporter } from './solo-bridge.js';
import { type WorkerModelCatalogManager } from './worker-models.js';
import { type NodeStore, type InboxStore } from '@nano/personal-assistant';
import { type AgentConfiguration } from '@nano/product-contracts';
import { type WorkerCatalog } from './worker-catalog-service.js';
import { type RelaySession } from './relay-session.js';
import { type RuntimeHosts } from './runtime-hosts.js';

interface LocalOptions {
  configPath: string;
  configuration: NodeConfiguration;
  agents: AgentConfiguration[];
  home: string;
  modelSetup: ModelSetup;
  hosts: RuntimeHosts;
  workers: WorkerCatalog;
  workerModelCatalog: WorkerModelCatalogManager;
  store: NodeStore;
  inbox: InboxStore;
  deletionLedger: AgentDeletionLedger;
  connection: RelaySession;
  updating(): boolean;
  stopping(): boolean;
  trackAdmission<T>(action: () => Promise<T>): Promise<T>;
  prepareChange(operationId: string, opts?: { allowUnavailablePartitions?: boolean }): Promise<boolean>;
  resumeChange(operationId: string): Promise<void>;
  reportError(error: unknown): void;
  activeProductTasks(): number;
}

/** Serve local IPC from the live Node configuration, journal and admission barrier. */
export function createLocalNodeService(options: LocalOptions) {
  const {
    configPath,
    configuration,
    agents,
    home,
    modelSetup,
    workerModelCatalog,
    store,
    inbox,
    deletionLedger,
    prepareChange,
    resumeChange,
    reportError,
  } = options;
  const { runtime, runningSessionsByPartition } = options.hosts;
  const { relay, localWorkHub, lan } = options.connection;
  const {
    applyNodeRuntimeSettings,
    probeNodeAcpWorker,
    applyNodeAcpWorkerUpsert,
    applyNodeAcpWorkerDelete,
    refreshWorkerCatalogAndBroadcast,
  } = options.workers;
  const config = configuration.value;
  function readableAgent(agentId: string, ownerId: string) {
    if (ownerId !== config.node.user_id || deletionLedger.read(agentId) || inbox.isDeletedAgent(agentId)) return;
    return agents.find((item) => item.agentId === agentId && item.mode === 'global');
  }
  const daemonModelImporter = createDaemonModelImporter({
    configuration,
    runtime,
    dshHome: home,
    isBusy: () => options.updating() || modelSetup.busy,
  });
  const localBridge = new LocalNodeBridge({
    configPath,
    nodeId: config.node.node_id,
    ownerId: () => config.node.user_id,
    nodeEpoch: () => relay.registration?.node_epoch,
    ready: () => !options.stopping(),
    connected: () => relay.ready,
    bindings: () => store.bindings(),
    runtime,
    diagnostics: () => ({
      pid: process.pid,
      relay: options.connection.health.relay,
      work: options.connection.workSync.diagnostic,
      quarantined: inbox.quarantinedCount,
      inspections: options.connection.health.inspections,
    }),
    workerSnapshot: () => workerModelCatalog.snapshot(),
    refreshWorkers: () => refreshWorkerCatalogAndBroadcast('always'),
    updateHolding: () => options.updating(),
    updateRuntimeSettings: applyNodeRuntimeSettings,
    importModels: async (input) => {
      if (options.updating() || modelSetup.busy) {
        throw Object.assign(new Error('节点正在执行模型变更或更新，请稍后重试'), { error_code: 'node_busy' });
      }
      return options.trackAdmission(() => daemonModelImporter(input));
    },
    syncAgentKnowledge: async ({ target_agent_id, custom_knowledge }) => {
      const next = await configuration.setAgentKnowledge(target_agent_id, custom_knowledge);
      if (!next) return { synced: false };
      await runtime.request('configuration.apply', next);
      const live = agents.find((agent) => agent.agentId === target_agent_id);
      if (live) Object.assign(live, next);
      return { synced: true };
    },
    probeAcpWorker: probeNodeAcpWorker,
    upsertAcpWorker: applyNodeAcpWorkerUpsert,
    deleteAcpWorker: applyNodeAcpWorkerDelete,
    work: {
      check: (agentId, ownerId) => {
        const agent = readableAgent(agentId, ownerId);
        if (!agent) return { available: false, node_id: config.node.node_id, main_session_id: null };
        const mainBinding = store
          .bindings()
          .find((b) => b.agentId === agentId && b.conversationId === `global:${agentId}`);
        return {
          available: true,
          node_id: config.node.node_id,
          main_session_id: mainBinding?.sessionId ?? null,
        };
      },
      snapshot: (agentId, ownerId) => {
        const agent = readableAgent(agentId, ownerId);
        if (!agent) return null;
        const life = store.lifecycle.snapshot(agentId);
        const mainBinding = store
          .bindings()
          .find((b) => b.agentId === agentId && b.conversationId === `global:${agentId}`);
        const res = inbox.workStore.query({
          agent_id: agentId,
          owner_id: ownerId,
          action: 'view',
          timeline: 'combined',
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
          .filter((s) => s.root_agent_id === agentId && s.session_id !== mainSessionId && JSON.parse(s.payload).maintenance_kind !== 'dreaming')
          .map((s) => {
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
        const mainRunning = turns.some(
          (t) => t.session_id === mainSessionId && (t.status === 'running' || t.status === 'waiting_permission'),
        );
        return {
          root_agent_id: agentId,
          main_session_id: mainSessionId,
          timeline: 'combined',
          main_runtime: agent.mainRuntime ?? 'dsh',
          main_execution: mainRunning ? 'running' : 'idle',
          node_connection_state: options.stopping() ? 'offline' : 'online',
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
          health: inbox.readAgentHealth(agentId) ?? { state: 'healthy' },
        };
      },
      turns: (agentId, ownerId, params) => {
        const agent = readableAgent(agentId, ownerId);
        if (!agent) return null;
        const res = inbox.workStore.query({
          agent_id: agentId,
          owner_id: ownerId,
          ...(params.beforeSeq !== undefined
            ? { action: 'view' as const, timeline: 'combined' as const, before_seq: params.beforeSeq }
            : { action: 'turns' as const, session_id: params.sessionId }),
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
        const agent = readableAgent(agentId, ownerId);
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
      const lanEligible = Boolean(lan || isPrivateLanHttpOrigin(config.im_service.url));
      if (!lanEligible || options.updating() || options.stopping()) return;
      const operationId = randomUUID();
      const release = () => {
        if (!options.stopping()) void resumeChange(operationId).catch(reportError);
      };
      let ready = false;
      try {
        ready = await prepareChange(operationId, { allowUnavailablePartitions: true });
        if (ready) return release;
      } finally {
        if (!ready && !options.stopping()) {
          await resumeChange(operationId).catch(reportError);
        }
      }
    },
    activeTasks: () => {
      let runningSessions = 0;
      for (const set of runningSessionsByPartition.values()) runningSessions += set.size;

      return Math.max(runningSessions, options.activeProductTasks());
    },
  });
  return localBridge;
}
