import { decodeRelayInput, nodeNotices } from '@nano/product-contracts/im-chat-http';
import { isNodeCommand, nodeCommands } from '@nano/product-contracts/node-rpc';
import { type NodeAgentDeletions } from './agent-deletion.js';
import { type NodeAgentLifecycle } from './agent-lifecycle.js';
import { randomUUID } from 'node:crypto';
import { type RuntimePartitions } from './runtime-partitions.js';
import { type NodeUpdater } from './node-updater.js';
import { type CapabilityRequests } from './capability-requests.js';
import {
  type NodeStore,
  type SingleThread,
  type WorkerApprovals,
  type ManagedEventSources,
  type ManagedChannels,
  type PersonalAssistantRuntime,
  type ProactiveCoordinator,
} from '@nano/personal-assistant';
import { type AgentConfiguration } from '@nano/product-contracts';
import { RelayDeliveryError, type ProtocolFrame } from '@nano/channels';
import { type NodeConfigurationFile } from './configuration.js';
import { createNodeCommands } from './node-command-handlers.js';
import { type RelaySession } from './relay-session.js';

interface InboundOptions {
  connection: RelaySession;
  config: NodeConfigurationFile;
  agents: AgentConfiguration[];
  store: NodeStore;
  runtime: RuntimePartitions;
  product: SingleThread;
  paRuntime: PersonalAssistantRuntime<ProactiveCoordinator>;
  managed: ManagedChannels;
  managedEventSources: ManagedEventSources;
  workerApprovals: WorkerApprovals;
  agentLifecycle: NodeAgentLifecycle;
  deletions: NodeAgentDeletions;
  capabilityRequests: CapabilityRequests;
  updater: NodeUpdater;
  dispatch: ReturnType<typeof createNodeCommands>;
  admitted<T>(action: () => Promise<T>): Promise<T>;
  trackAdmission<T>(action: () => Promise<T>): Promise<T>;
  stopping(): boolean;
  updating(): boolean;
  syncRuntimeTimeZone(): Promise<void>;
  reportError(error: unknown): void;
}

const NODE_CONTROL_COMMANDS = new Set<string>([
  'node.secret.challenge',
  'node.setup.sealed',
  'node.browser.sealed',
  'node.acp_workers.probe.sealed',
  'node.acp_workers.upsert.sealed',
  'node.setup.request',
  'node.models.catalog',
  'node.workers.refresh',
  'node.runtime_settings.update',
  'node.acp_workers.probe',
  'node.acp_workers.upsert',
  'node.acp_workers.delete',
  'node.browser.request',
  'node.desktop_control.ensure',
  'node.approval.resolve',
  'agent.config.get',
]);

/** Route only after the relevant registration barrier, except for control and recovery frames. */
export function createRelayInbound(options: InboundOptions) {
  const {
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
    syncRuntimeTimeZone,
    reportError,
  } = options;
  const { relay, trajectory, authorizeLan } = connection;
  const globalProduct = paRuntime.globalAgent;
  async function onFrame(frame: ProtocolFrame): Promise<void> {
    if (options.stopping()) return;
    const payload = frame.payload;
    if (frame.type === 'node.request.cancel') {
      capabilityRequests.cancel(payload.target_request_id);
      return;
    }
    const command = isNodeCommand(frame.type) ? frame.type : undefined;
    if (command && nodeCommands[command].inspection) {
      await admitted(() => dispatch(command, payload));
      return;
    }
    if (frame.type === 'agent.deletion.apply') {
      void deletions.apply(nodeNotices['agent.deletion.apply'].parse(payload)).catch(reportError);
      return;
    }
    if (command === 'agent.deletion.preview' || command === 'node.work.query') {
      await dispatch(command, payload);
      return;
    }
    if (command && NODE_CONTROL_COMMANDS.has(command)) {
      if (options.updating()) return;
      return options.trackAdmission(() => dispatch(command, payload));
    }
    if (frame.type === 'agent.lifecycle.apply') {
      await agentLifecycle.apply(nodeNotices['agent.lifecycle.apply'].parse(payload));
      return;
    }
    if (
      (frame.type === 'relay.message' || Boolean(command)) &&
      agentLifecycle?.synchronized &&
      typeof payload.agent_id === 'string'
    )
      await agentLifecycle.waitFor(payload.agent_id);
    else await connection.lifecycleSync;
    if (options.stopping()) return;
    if (frame.type === 'pa.observations.available') {
      await globalProduct.recoverPersonalObservations();
      return;
    }
    if (frame.type === 'credential.handoff.resolved') {
      const targetAgentId = typeof payload.agent_id === 'string' && payload.agent_id ? payload.agent_id : undefined;
      await recoverOrdinaryCredentialWakeups(targetAgentId);
      return;
    }
    if (frame.type === 'agent.conversation.externalized') {
      const agentId = String(payload.agent_id),
        cid = String(payload.conversation_id);
      globalProduct.externalizeConversation(agentId, cid);
      product.externalizeConversation(agentId, cid);
      return;
    }
    if (frame.type === 'agent.scope.revoked') {
      const agentId = String(payload.agent_id);
      const conversationIds = Array.isArray(payload.conversation_ids) ? payload.conversation_ids.map(String) : [];
      const operationId =
        typeof payload.operation_id === 'string' && payload.operation_id ? payload.operation_id : randomUUID();
      for (const conversationId of conversationIds) store.unlinkHandoffs(agentId, conversationId);
      const changes = [
        ...globalProduct.revokeConversations(agentId, conversationIds),
        ...product.revokeConversations(agentId, conversationIds),
      ];
      if (changes.length && runtime.availableFor(agentId)) {
        const { withdrawn } = (await runtime.request('configuration.restrictChat', {
          agentId,
          operationId,
          changes,
        })) as { withdrawn: Array<{ sessionId: string; inputId?: string; toolCallId?: string }> };
        globalProduct.confirmRestricted(agentId, withdrawn);
        product.confirmRestricted(
          withdrawn.filter((row): row is { sessionId: string; inputId: string } => !!row.inputId),
        );
      } else {
        globalProduct.confirmRestricted(agentId, changes);
        product.confirmRestricted(
          changes.filter((row): row is { sessionId: string; inputId: string } => !!row.inputId),
        );
      }
      return;
    }
    if (frame.type === 'user.timezone') {
      store.setOwnerTimezone(String(payload.timezone));
      void syncRuntimeTimeZone();
      return;
    }
    if (frame.type === 'node.update.request') {
      await updater.request(String(payload.operation_id));
      return;
    }
    const permission = frame.type === 'node.streaming_delta' && payload.kind === 'permission_response';
    if (options.updating() && !permission) return; // Unacknowledged relays remain in IM and are replayed after release.

    return options.trackAdmission(async () => {
      if (command) {
        await dispatch(command, payload);
        return;
      }
      if (frame.type === 'task.execution.changed') {
        await paRuntime.handleTaskExecutionChanged(String(payload.agent_id));
        return;
      }
      if (frame.type === 'trajectory.prepare') {
        const { scope, ticket } = nodeNotices['trajectory.prepare'].parse(payload);
        if (authorizeLan) (await authorizeLan()).throwIfAborted();
        trajectory.prepare(scope, ticket);
        return;
      }
      if (frame.type === 'trajectory.close') {
        trajectory.close(String(payload.observer_id));
        return;
      }
      if (['channels.bootstrap.request', 'channel.reconcile', 'channel.reconnect'].includes(frame.type))
        await managed.handle(frame);
      if (frame.type === 'event_source.reconcile') {
        await managedEventSources.reconcile(nodeNotices['event_source.reconcile'].parse(payload));
        return;
      }
      if (frame.type === 'event.delivery') {
        const delivery = nodeNotices['event.delivery'].parse(payload);
        const state = store.lifecycle.snapshot(delivery.agent_id);
        const allowed = Boolean(
          agents.some((agent) => agent.agentId === delivery.agent_id && agent.mode === 'global') &&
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
        if (input.metadata.node_epoch !== undefined && input.metadata.node_epoch !== relay.registration?.node_epoch)
          throw new Error('Stale relay epoch');
        if (!agents.some((agent) => agent.agentId === input.agent_id)) throw new Error('Unknown relay target');
        if (agents.find((agent) => agent.agentId === input.agent_id)?.mode === 'global')
          await globalProduct.receive(input);
        else await product.receive(input);
      }
      if (permission && !(await workerApprovals.answer(payload))) await product.permission(payload);
    });
  }
  const ordinaryWakeupPullInFlight = new Set<string>();
  async function recoverOrdinaryCredentialWakeups(targetAgentId?: string): Promise<void> {
    if (!relay.ready) return;
    const targets = agents.filter(
      (agent) =>
        !agent.personal &&
        (!targetAgentId || agent.agentId === targetAgentId) &&
        store.lifecycle.allowed(agent.agentId) &&
        runtime.availableFor(agent.agentId),
    );
    for (const agent of targets) {
      if (!relay.ready) break;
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
        const items = Array.isArray(wakeResult?.items)
          ? (wakeResult.items as Array<{
              wakeup_id: string;
              agent_id: string;
              conversation_id: string;
              request_id: string;
              dedupe_key: string;
              lifecycle_revision: number;
              payload: Record<string, unknown>;
            }>)
          : [];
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
          if (!relay.ready) break;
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
        if (error instanceof RelayDeliveryError && error.delivery === 'not-sent' && !relay.ready) {
          break;
        }
        reportError(error);
      } finally {
        ordinaryWakeupPullInFlight.delete(agent.agentId);
      }
    }
  }

  return { onFrame, recoverOrdinaryCredentialWakeups };
}
