import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration as ProductConfiguration, RuntimePort } from '@nano/product-contracts';
import { decodeRelayInput } from '@nano/product-contracts/im-chat-http';
import { EvaluationChat } from '@nano/im-server/evaluation';
import {
  GlobalAgent,
  InboxStore,
  NodeStore,
  assemblePersonalAssistantRuntime,
} from '@nano/personal-assistant';

describe('HALO evaluation contracts: EvaluationChat loopback and logical InboxStore', () => {
  it('routes observed group wakeups, reviewed pa.action.commit, and task card dismissals on EvaluationChat', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'halo-im-contract-'));
    try {
      const frames: Array<{ type: string; payload: unknown }> = [];
      const t0 = Date.parse('2026-04-09T09:00:00Z');
      const chat = new EvaluationChat({
        path: join(dir, 'im.sqlite'),
        nodeId: 'n1',
        agentId: 'pa_1',
        ownerId: 'u_owner',
        bindingId: 'bind_1',
        conversationId: 'c_owner',
        rootSessionId: 's_root_1',
        startTime: t0,
        collaborationScope: 'team',
        onGatewayFrame: frame => frames.push(frame),
      });
      try {
        chat.createObservedConversation({
          conversationId: 'c_obs_1',
          title: 'Logistics Vendors',
          kind: 'group',
          participants: [{ username: 'mara', displayName: 'Mara Chen' }],
        });
        const seeded = chat.seedObservedMessage({
          conversationId: 'c_obs_1',
          senderUsername: 'mara',
          senderDisplayName: 'Mara Chen',
          content: 'Please confirm port permit status.',
          createdAtMs: t0 + 60_000,
        });
        expect(seeded.messageId).toBeTruthy();
        expect(frames.some(f => f.type === 'pa.observations.available')).toBe(true);

        const obsRes = await chat.executeRelayCall('pa.observations.read', {
          request_id: randomUUID(),
          agent_id: 'pa_1',
          binding_id: 'bind_1',
          epoch: 1,
          limit: 10,
        });
        expect(obsRes.payload.ok).toBe(true);
        const obsItems = ((obsRes.payload.result as { items: Array<Record<string, unknown>> }).items) ?? [];
        expect(obsItems.length).toBeGreaterThanOrEqual(1);

        // Owner DM outbound via agent.message.
        const ownerDm = await chat.executeRelayCall('agent.message', {
          request_id: randomUUID(),
          from_session_id: 'agent:pa_1|tool_call:tc1',
          to: 'conversation:c_owner',
          text: 'Summary: dock permit needs truck cert.',
        });
        expect(ownerDm.type).toBe('ack');

        // Reviewed external publication via pa.action.prepare -> pa.action.review-result -> pa.action.commit.
        const prep = await chat.executeRelayCall('pa.action.prepare', {
          request_id: randomUUID(),
          agent_id: 'pa_1',
          binding_id: 'bind_1',
          epoch: 1,
          request_key: 'req_ext_1',
          conversation_id: 'c_obs_1',
          content: 'On behalf of Nadia: we will upload the certificate today.',
          representation: 'owner',
          attachments: [],
        });
        expect(prep.payload.ok).toBe(true);
        const prepResult = prep.payload.result as { proposal_ref: string; payload_digest: string; evidence_digest: string };

        const rev = await chat.executeRelayCall('pa.action.review-result', {
          request_id: randomUUID(),
          agent_id: 'pa_1',
          binding_id: 'bind_1',
          epoch: 1,
          proposal_ref: prepResult.proposal_ref,
          payload_digest: prepResult.payload_digest,
          evidence_digest: prepResult.evidence_digest,
          verdict: { decision: 'allow', reason: 'Grounded within standing authority' },
        });
        expect(rev.payload.ok).toBe(true);
        const verdictRef = (rev.payload.result as { verdict_ref: string }).verdict_ref;

        const committed = await chat.executeRelayCall('pa.action.commit', {
          request_id: randomUUID(),
          agent_id: 'pa_1',
          binding_id: 'bind_1',
          epoch: 1,
          lifecycle_revision: 1,
          proposal_ref: prepResult.proposal_ref,
          verdict_ref: verdictRef,
        });
        expect(committed.payload.ok).toBe(true);

        // Task card proposed by agent -> owner dismissal produces task_context_index entry at historical time.
        const createdGraph = (await chat.taskGraphAsAgent(
          'create',
          {
            conversation_id: 'c_owner',
            request_key: `req_create_${randomUUID()}`,
            title: 'Low-priority status check',
            description: 'Routine follow-up',
            status: 'proposed',
            proposed_for_user_id: 'u_owner',
          },
          t0 + 120_000,
        )) as { graph_id: string; root_node_id: string; revision: number };
        await chat.taskGraphAsOwner(
          'apply',
          {
            graph_id: createdGraph.graph_id,
            base_revision: createdGraph.revision,
            request_key: `req_close_${randomUUID()}`,
            change_note: 'Owner closed routine proposed card',
            operations: [{ op: 'update_task', node_id: createdGraph.root_node_id, patch: { status: 'closed' } }],
          },
          t0 + 180_000,
        );

        // Only the owner's decision is delivered. The authority cursor cannot inject a second copy.
        const relays = frames.filter(frame => frame.type === 'relay.message')
          .map(frame => decodeRelayInput(frame.payload))
          .filter(input => input.message.system_notice?.graph_id === createdGraph.graph_id);
        expect(relays).toHaveLength(1);
        const dismissal = relays[0]!;
        const closedAt = new Date(t0 + 180_000).toISOString();
        expect(dismissal).toMatchObject({
          conversation_id: 'c_owner', agent_id: 'pa_1',
          message: { sender_type: 'system', created_at: closedAt, system_notice: {
            kind: 'task_graph', previous_status: 'proposed', status: 'closed',
            actor: { type: 'user', id: 'u_owner' }, event_time: closedAt,
          } },
        });
        expect(dismissal.metadata.task_context).not.toBe(true);
        const syncedContext = chat.taskContext({ after: 0, limit: 20 });
        expect(syncedContext.items).toMatchObject([{
          conversation_id: 'c_owner', message_id: dismissal.message.id, allowed: true,
        }]);
        expect(syncedContext.items[0]).not.toHaveProperty('input');

        const taskContextAck = await chat.executeRelayCall('node.delivery_receipt', {
          relay_task_id: 'task-context:msg_1:pa_eval',
          delivery_status: 'accepted',
        });
        expect(taskContextAck).toEqual({
          type: 'ack',
          payload: { relay_task_id: 'task-context:msg_1:pa_eval' },
        });

        const outbound = chat.outboundMessages();
        expect(outbound.some(o => o.channel === 'agent.message' && o.conversationId === 'c_owner')).toBe(true);
        expect(outbound.some(o => o.channel === 'pa.action.commit' && o.conversationId === 'c_obs_1' && o.asOwner === true)).toBe(true);
        const graphSummary = chat.taskGraphSummary('c_owner') as { graphs: Array<{ title: string; status: string }> };
        expect(graphSummary.graphs[0]?.status).toBe('closed');
      } finally {
        chat.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('uses injected logical clock inside InboxStore, GlobalAgent.tickBackground, and ProactiveCoordinator for historical HALO dates', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'halo-clock-inbox-'));
    let nowMs = Date.parse('2026-04-09T11:30:00Z');
    const submitted: Array<Record<string, unknown>> = [];
    const agentConfig: ProductConfiguration = {
      agentId: 'pa_clock',
      displayName: 'Personal Assistant',
      workspace: dir,
      revision: '1',
      mode: 'global',
      collaborationScope: 'team',
      workerRuntime: 'dsh',
      provider: 'fixture',
      model: 'test',
      personal: { bindingId: 'bind_clock', ownerId: 'u_clock_owner', conversationId: 'c_clock_owner', epoch: 1 },
      features: { dreaming: false, proactive_planning: true, task_graph: true, cron_scheduling: true, heartbeat: false },
      toolAllowlist: ['inbox', 'task_graph', 'conversations', 'read_messages', 'send_message'],
    };
    const stubRuntime: RuntimePort = {
      onNotification: () => () => {},
      request: (async (method: string, params: Record<string, unknown>) => {
        if (method === 'session.work.root') return { durable: true, events: [], more: false };
        if (method === 'session.work.children') return { children: [] };
        if (method === 'session.lookup') return { accepted: false };
        if (method === 'session.submit') {
          submitted.push(params);
          return { accepted: true, durable: true };
        }
        return { ok: true };
      }) as RuntimePort['request'],
    };
    const chat = new EvaluationChat({
      path: join(dir, 'im.sqlite'),
      nodeId: 'node_clock',
      agentId: 'pa_clock',
      ownerId: 'u_clock_owner',
      bindingId: 'bind_clock',
      conversationId: 'c_clock_owner',
      rootSessionId: 's_clock_root',
      startTime: nowMs,
      collaborationScope: 'team',
    });
    const store = new NodeStore(join(dir, 'node.sqlite'), 'u_clock_owner');
    store.setOwnerTimezone('UTC');
    store.bind({ agentId: 'pa_clock', conversationId: 'global:pa_clock', sessionId: 's_clock_root', ownerId: 'u_clock_owner', revision: '1', cwd: dir });
    const inbox = new InboxStore(join(dir, 'inbox.sqlite'), () => nowMs);
    type RelayReply = Awaited<ReturnType<ConstructorParameters<typeof GlobalAgent>[0]['relay']['request']>>;
    const runtime = assemblePersonalAssistantRuntime({
      nodeId: 'node_clock',
      ownerId: 'u_clock_owner',
      agents: [agentConfig],
      store,
      inbox,
      runtime: stubRuntime,
      relay: { ready: true, request: async (type, p) => (await chat.executeRelayCall(type, p, {timestampMs: nowMs})) as unknown as RelayReply },
      image: async url => url,
      onError: err => { throw err; },
      proactive: { available: () => true },
      clockNow: () => nowMs,
    });
    runtime.useClock(() => nowMs);
    chat.attachTaskRuntimeHooks(runtime.evaluationGatewayHooks());
    const { globalAgent, proactive } = runtime;
    try {
      chat.createObservedConversation({
        conversationId: 'c_ext',
        title: 'Cargo Group',
        kind: 'group',
        participants: [{ username: 'peer_clock', displayName: 'Peer Clock' }],
      });
      chat.seedObservedMessage({
        conversationId: 'c_ext',
        senderUsername: 'peer_clock',
        senderDisplayName: 'Peer Clock',
        content: 'FYI cargo delay',
        createdAtMs: nowMs,
      });
      await globalAgent.recoverPersonalObservations();
      expect(inbox.wakePending('pa_clock')).toBeUndefined();
      await globalAgent.tickBackground();
      await proactive.tick(nowMs);
      expect(submitted).toHaveLength(0);

      nowMs += 3 * 60_000;
      expect(inbox.wakePending('pa_clock')).toBeUndefined();
      await proactive.tick(nowMs);
      expect(submitted).toHaveLength(0);

      nowMs += 10 * 60_000;
      expect(inbox.wakePending('pa_clock')).toBeGreaterThan(0);
      await globalAgent.tickBackground();
      await proactive.tick(nowMs);
      expect(submitted.some(s => String((s.content as Array<{ text?: string }>)?.[0]?.text ?? '').includes('<proactive-review-wake local_time="2026-04-09T'))).toBe(true);

      const syncRes = await proactive.syncObservations({ sessionId: 's_clock_root', agentId: 'pa_clock', ownerId: 'u_clock_owner' });
      expect(syncRes).toHaveProperty('unread_conversations');

      // Owner mutations in historical runs must reach the assembled PA through the chat relay.
      nowMs += 60_000;
      chat.setLogicalNow(nowMs);
      const proposal = await chat.taskGraphAsAgent('create', {
        conversation_id: 'c_clock_owner', request_key: 'offer', status: 'proposed',
        title: 'Cargo watch', description: 'Check on arrival',
      }, nowMs) as { graph_id: string; revision: number; root_node_id: string };
      expect(inbox.taskNotices('pa_clock')).toEqual([]);
      nowMs += 60_000;
      chat.setLogicalNow(nowMs);
      const sentBefore = submitted.length;
      await chat.taskGraphAsOwner('apply', {
        graph_id: proposal.graph_id, base_revision: proposal.revision, request_key: 'dismiss', change_note: '',
        operations: [{ op: 'update_task', node_id: proposal.root_node_id, patch: { status: 'closed' } }],
      }, nowMs);
      await vi.waitFor(() => expect(submitted).toHaveLength(sentBefore + 1));
      expect(chat.getLogicalNow()).toBe(nowMs);
      const wake = (submitted.at(-1)!.content as Array<{text:string}>)[0]!.text;
      const snapshot = JSON.parse(wake.slice(wake.lastIndexOf('\n') + 1));
      const owner = snapshot.sources.find((source:{delivery:string}) => source.delivery === 'participant');
      expect(Date.parse(owner.latest_message_at)).toBe(nowMs);
      expect(inbox.taskNotices('pa_clock')).toMatchObject([{
        message: { created_at: new Date(nowMs).toISOString(), system_notice: {
          graph_id: proposal.graph_id, status: 'closed', previous_status: 'proposed',
        } },
      }]);
    } finally {
      await runtime.stop();
      inbox.close();
      store.close();
      chat.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
