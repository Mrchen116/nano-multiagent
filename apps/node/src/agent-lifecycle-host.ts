import { typedRuntimeRequest } from '@nano/product-contracts/runtime-rpc';
import { type AgentDeletionLedger, NodeAgentDeletions } from './agent-deletion.js';
import { NodeAgentLifecycle } from './agent-lifecycle.js';
import { type NodeConfiguration } from './configuration.js';
import {
  type NodeStore,
  type SingleThread,
  type WorkerApprovals,
  type InboxStore,
  type EventInboxStore,
  type ManagedEventSources,
  type ConfigurationOperations,
  type Heartbeat,
  type ExternalChannels,
  type ManagedChannels,
  type PersonalAssistantRuntime,
  type ProactiveCoordinator,
} from '@nano/personal-assistant';
import { type AgentConfiguration } from '@nano/product-contracts';
import { type HostScheduler } from '@nano/cli-runtime';
import { type RelaySession } from './relay-session.js';
import { type RuntimeHosts, type HostTools } from './runtime-hosts.js';

interface LifecycleOptions {
  configuration: NodeConfiguration;
  agents: AgentConfiguration[];
  store: NodeStore;
  inbox: InboxStore;
  eventInbox: EventInboxStore;
  machineBoot: string;
  hosts: RuntimeHosts;
  tools: HostTools;
  hostScheduler: HostScheduler;
  connection: RelaySession;
  operations: ConfigurationOperations;
  managed: ManagedChannels;
  managedEventSources: ManagedEventSources;
  external: ExternalChannels;
  heartbeat: Heartbeat;
  workerApprovals: WorkerApprovals;
  product: SingleThread;
  paRuntime: PersonalAssistantRuntime<ProactiveCoordinator>;
  deletionLedger: AgentDeletionLedger;
  admitted<T>(action: () => Promise<T>): Promise<T>;
  reportError(error: unknown): void;
  isRecovering(agentId: string): boolean;
  updating(): boolean;
}

/** Attach per-engine stop proofs and idempotent purge steps to the durable lifecycle owners. */
export function createAgentLifecycle(options: LifecycleOptions) {
  const {
    configuration,
    agents,
    store,
    inbox,
    eventInbox,
    machineBoot,
    hosts,
    hostScheduler,
    operations,
    managed,
    managedEventSources,
    external,
    heartbeat,
    workerApprovals,
    product,
    deletionLedger,
    admitted,
    reportError,
  } = options;
  const { tasks, globalAgent: globalProduct } = options.paRuntime;
  const { runtime, supervisors, cliDegradedAgents, cliMainInstanceId, reclaimDormantOrdinary } = hosts;
  const { relay, localWorkHub, workSync } = options.connection;
  const { handoffStore, hostCredentialVault, hostDynamicMcp } = options.tools;
  const config = configuration.value;
  const deletions = new NodeAgentDeletions(deletionLedger, {
    assertStopped: (intent) => {
      const state = store.lifecycle.snapshot(intent.agent_id);
      if (
        state?.revision !== intent.revision ||
        state.applied_revision !== intent.revision ||
        state.desired !== 'disabled' ||
        state.observed !== 'disabled'
      )
        throw new Error('Agent stop has not been confirmed on this node');
      if (!agents.some((agent) => agent.agentId === intent.agent_id && !agent.personal))
        throw new Error('Unknown deletable Agent');
    },
    plan: async (intent) => {
      localWorkHub.revokeAgent(intent.agent_id, 'deleted');
      const workspace = intent.workspace;
      if (workspace) {
        const current = await configuration.deletionWorkspace(
          intent.agent_id,
          operations.pending().map((row) => row.candidate),
        );
        if (current?.path !== workspace.path || current.witness !== workspace.witness)
          throw new Error('Workspace is no longer exclusive');
      }
      const knownSessionIds = [
        ...new Set([
          ...store
            .bindings()
            .filter((row) => row.agentId === intent.agent_id)
            .map((row) => row.sessionId),
          ...inbox.deletionSessionIds(intent.agent_id),
          ...(hosts.cliMainRuntime?.listAgentSessions(intent.agent_id).map((s) => s.sessionId) ?? []),
        ]),
      ];
      const ordinarySup = supervisors.get('ordinary');
      if (ordinarySup?.available) {
        const result = (await ordinarySup.request('agent.deletion.plan', {
          agentId: intent.agent_id,
          revision: intent.revision,
          knownSessionIds,
        })) as { sessionIds: string[] };
        return { ...result, sessionIds: [...new Set([...knownSessionIds, ...result.sessionIds])] };
      }
      return {
        version: 1,
        agentId: intent.agent_id,
        revision: intent.revision,
        sessionIds: knownSessionIds,
        entries: [],
      };
    },
    purge: async (intent, plan) => {
      localWorkHub.revokeAgent(intent.agent_id, 'deleted');
      // Always purge CLI-side host state & ledgers (never touching external CLI global config dirs).
      if (hosts.cliMainRuntime) {
        await hosts.cliMainRuntime
          .request('agent.deletion.purge', {
            agentId: intent.agent_id,
            revision: intent.revision,
            operationId: intent.operation_id,
            knownSessionIds: plan.sessionIds,
          })
          .catch(reportError);
      }
      hostScheduler.purgeAgent(intent.agent_id);
      handoffStore.purgeAgent(intent.agent_id);
      hostCredentialVault.purgeAgent(intent.agent_id);
      await hostDynamicMcp.closeAgent(intent.agent_id).catch(reportError);
      const ordinarySup = supervisors.get('ordinary');
      if (ordinarySup?.available) {
        await ordinarySup.request('agent.deletion.purge', {
          agentId: intent.agent_id,
          revision: intent.revision,
          operationId: intent.operation_id,
          plan,
        });
      }
    },
    finalize: async (intent, plan) => {
      const agentId = intent.agent_id;
      localWorkHub.revokeAgent(agentId, 'deleted');
      cliDegradedAgents.delete(agentId);
      const manifest = inbox.deletionWork(agentId);
      for (let i = 0; i < manifest.entries.length; i += 250) {
        await relay.request(
          'agent.deletion.work',
          {
            node_id: config.node.node_id,
            agent_id: agentId,
            operation_id: intent.operation_id,
            manifest: { journal_id: manifest.journal_id, entries: manifest.entries.slice(i, i + 250) },
          },
          { priority: 'control' },
        );
      }
      inbox.purgeAgent(agentId, plan.sessionIds);
      workSync.redacted();
      await managed.purgeAgent(agentId);
      await managedEventSources.purgeAgent(agentId);
      eventInbox.purgeAgent(agentId);
      external.purgeAgent(agentId);
      heartbeat.purgeAgent(agentId);
      operations.purgeAgent(agentId);
      store.purgeAgent(agentId, plan.sessionIds);
      await configuration.removeAgent(agentId, intent.operation_id, intent.workspace, () =>
        operations.pending().map((row) => row.candidate),
      );
      runtime.removeAgent(agentId);
      const index = agents.findIndex((agent) => agent.agentId === agentId);
      if (index !== -1) agents.splice(index, 1);
      if (config.llm.providers.length === 0 || agents.length > 0) {
        await reclaimDormantOrdinary().catch(reportError);
      }
    },
    report: async (intent, state, errorDetail) => {
      await relay.request(
        'agent.deletion.report',
        {
          node_id: config.node.node_id,
          agent_id: intent.agent_id,
          operation_id: intent.operation_id,
          state,
          ...(errorDetail ? { error_detail: errorDetail.slice(0, 500) } : {}),
        },
        { priority: 'control' },
      );
    },
  });
  const agentLifecycle = new NodeAgentLifecycle({
    nodeId: config.node.node_id,
    boot: machineBoot,
    snapshot: (agentId) => store.lifecycle.snapshot(agentId),
    save: (state) => store.lifecycle.save(state),
    proof: (agentId) => store.lifecycle.proof(agentId),
    saveProof: (agentId, proof) => store.lifecycle.saveProof(agentId, proof),
    host: (agentId) => {
      const partition = runtime.forAgent(agentId);
      if (partition.key === 'cli-main') {
        return {
          get available() {
            return partition.runtime.available;
          },
          get processInstanceId() {
            return cliMainInstanceId;
          },
          disable: async () => {
            await runtime.startAgent(agentId);
            const revision = store.lifecycle.snapshot(agentId)!.revision;
            const res = (await partition.runtime.request('agent.disable', { agentId, revision })) as {
              confirmed: boolean;
            };
            if (res.confirmed) {
              agentLifecycle.recordCleanup(agentId, revision, cliMainInstanceId);
              await globalProduct.recordStopped(
                agentId,
                revision,
                typedRuntimeRequest(partition.runtime.request.bind(partition.runtime)),
              );
            }
            return { confirmed: res.confirmed, processInstanceId: cliMainInstanceId };
          },
        };
      }
      const supervisor = supervisors.get(partition.key)!;
      return {
        get available() {
          return supervisor.available;
        },
        get processInstanceId() {
          return supervisor.processInstanceId;
        },
        disable: async () => {
          await runtime.startAgent(agentId);
          const revision = store.lifecycle.snapshot(agentId)!.revision;
          const result = await supervisor.disableAgent(agentId, revision);
          if (result.confirmed) {
            agentLifecycle.recordCleanup(agentId, revision, result.processInstanceId);
            await globalProduct.recordStopped(
              agentId,
              revision,
              typedRuntimeRequest(supervisor.request.bind(supervisor)),
            );
          }
          return result;
        },
      };
    },
    start: async (agentId) => {
      await runtime.startAgent(agentId);
      if (options.isRecovering(agentId)) await operations.recover();
      const state = store.lifecycle.snapshot(agentId)!;
      const frozen = await relay.request(
        'task.execution.frozen_schedules',
        { node_id: config.node.node_id, agent_id: agentId },
        { priority: 'control' },
      );
      const partition = runtime.forAgent(agentId);
      const instanceId =
        partition.key === 'cli-main' ? cliMainInstanceId : supervisors.get(partition.key)!.processInstanceId!;
      await partition.runtime.request('agent.enable', {
        agentId,
        revision: state.revision,
        disabledThroughRevision: state.disabled_through_revision,
        blockedScheduleIds: frozen.payload.schedule_ids ?? [],
      });
      await agentLifecycle.launching(agentId, instanceId);
      if (!options.updating())
        await admitted(async () => {
          if (relay.ready) await tasks.recoverStops([agentId]);
          await product.recover(!relay.ready, [agentId]);
        });
      await agentLifecycle.ready(agentId, instanceId);
      void managedEventSources.resumeAgent(agentId).catch(reportError);
    },
    cancel: (agentId) => {
      store.cancelAgent(agentId);
      inbox.cancelAgent(agentId);
      eventInbox.clearOnDisable(agentId);
      void managedEventSources.pauseAgent(agentId).catch(reportError);
      external.cancelAgent(agentId);
      workerApprovals.cancelAgent(agentId);
      product.cancelAgent(agentId);
      globalProduct.cancelAgent(agentId);
    },
    resetHeartbeat: (agentId) => heartbeat.resetAgent(agentId),
    report: async (report) => {
      await relay.request('agent.lifecycle.report', { ...report }, { priority: 'control' });
    },
  });

  return { agentLifecycle, deletions };
}
