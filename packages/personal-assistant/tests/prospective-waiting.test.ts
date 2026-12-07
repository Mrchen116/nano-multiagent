import { expect, it } from 'vitest';
import type { AgentConfiguration, TaskResponsibility } from '@nano/product-contracts';
import { NodeStore } from '../src/store.js';
import { TaskExecution } from '../src/task-execution.js';

it('maps wait.source_message_ids and wait_asked_user bidirectionally and projects view=scope recursively without leaking raw UUIDs', () => {
  const store = new NodeStore(':memory:', 'owner');
  try {
    const refs = store.toolReferences;
    const aliceUuid = '00000000-0000-4000-8000-000000000011';
    const msg1Uuid = '11111111-1111-4111-8111-111111111111';
    const msg2Uuid = '22222222-2222-4222-8222-222222222222';
    const convUuid = 'conv-00000000-0000-4000-8000-000000000099';

    const aliceShort = refs.userRef('pa', aliceUuid);
    const msg1Short = refs.messageRef('pa', msg1Uuid);
    const msg2Short = refs.messageRef('pa', msg2Uuid);
    const convShort = refs.conversationRef('pa', convUuid);

    // Prefix-less 8-char hex short refs for messages
    expect(msg1Short).toMatch(/^[a-f0-9]{8}$/);
    expect(msg2Short).toMatch(/^[a-f0-9]{8}$/);

    // Outbound task_graph arguments resolve source_message_ids in top-level wait and patch.wait
    const mappedArgs = refs.arguments('pa', 'task_graph', {
      action: 'apply',
      graph_id: 'tg_1',
      wait: {
        reason: 'Watch cue',
        kind: 'event_cue',
        asked_user_id: aliceShort,
        source_message_ids: [msg1Short, msg2Short],
      },
      operations: [{
        op: 'update_task',
        node_id: 'n1',
        patch: {
          status: 'waiting',
          wait: {
            reason: 'Watch cue',
            kind: 'event_cue',
            asked_user_id: aliceShort,
            source_message_ids: [msg1Short],
          },
        },
      }],
    }) as any;

    expect(mappedArgs.wait.asked_user_id).toBe(aliceUuid);
    expect(mappedArgs.wait.source_message_ids).toEqual([msg1Uuid, msg2Uuid]);
    expect(mappedArgs.operations[0].patch.wait.source_message_ids).toEqual([msg1Uuid]);

    // Inbound task_graph(get, view="scope") projects root, scope, breadcrumbs, children, wait_asked_user, and wait.source_message_ids
    const scopeResult = refs.result('pa', 'task_graph', {
      graph_id: 'tg_1',
      conversation_id: convUuid,
      root: {
        id: 'n1',
        created_by: { type: 'user', id: aliceUuid },
        wait_asked_user: { type: 'user', id: aliceUuid, display_name: 'Alice' },
        wait: { reason: 'Wait', asked_user_id: aliceUuid, source_message_ids: [msg1Uuid] },
      },
      scope: {
        id: 'n1',
        wait_asked_user: { type: 'user', id: aliceUuid, display_name: 'Alice' },
        wait: { reason: 'Wait', source_message_ids: [msg1Uuid, msg2Uuid] },
      },
      breadcrumbs: [{ id: 'n1', created_by: { type: 'user', id: aliceUuid } }],
      children: [{
        id: 'n2',
        assignee: { type: 'user', id: aliceUuid },
        wait_asked_user: { type: 'user', id: aliceUuid, display_name: 'Alice' },
        wait: { reason: 'Child wait', asked_user_id: aliceUuid, source_message_ids: [msg2Uuid] },
      }],
    }) as any;

    expect(scopeResult.conversation_id).toBe(convShort);
    expect(scopeResult.root.wait_asked_user.id).toBe(aliceShort);
    expect(scopeResult.root.wait.source_message_ids).toEqual([msg1Short]);
    expect(scopeResult.scope.wait_asked_user.id).toBe(aliceShort);
    expect(scopeResult.scope.wait.source_message_ids).toEqual([msg1Short, msg2Short]);
    expect(scopeResult.breadcrumbs[0].created_by.id).toBe(aliceShort);
    expect(scopeResult.children[0].wait_asked_user.id).toBe(aliceShort);
    expect(scopeResult.children[0].wait.source_message_ids).toEqual([msg2Short]);
    expect(JSON.stringify(scopeResult)).not.toContain(aliceUuid);
    expect(JSON.stringify(scopeResult)).not.toContain(msg1Uuid);
    expect(JSON.stringify(scopeResult)).not.toContain(msg2Uuid);
  } finally {
    store.close();
  }
});

it('projects wait refs in TaskExecution.snapshot and drives expireDueEventCues across global (even without proactive_planning) and single_thread agents', async () => {
  const store = new NodeStore(':memory:', 'owner');
  const aliceUuid = '00000000-0000-4000-8000-000000000011';
  const msgUuid = '33333333-3333-4333-8333-333333333333';
  const t0 = Date.parse('2026-12-07T10:00:00Z');
  const tExpire = Date.parse('2026-12-07T12:00:00Z');

  const agents: AgentConfiguration[] = [
    { agentId: 'g1', mode: 'global', workspace: '/tmp', revision: '1', provider: 'p', model: 'm', features: { task_graph: true, proactive_planning: false } },
    { agentId: 's1', mode: 'single_thread', workspace: '/tmp', revision: '1', provider: 'p', model: 'm', features: { task_graph: true } },
  ];

  let expired = false;
  const expireCalls: Array<{ agent_id: string; now_iso: string }> = [];
  const task: TaskResponsibility = {
    graph_id: 'tg_cue',
    node_id: 'n1',
    title: 'Watch cue',
    status: 'waiting',
    revision: 2,
    conversation: { id: 'chat-1' },
    relative_url: '/tasks/tg_cue',
    wait: {
      reason: 'Wait for cue',
      kind: 'event_cue',
      condition: 'XX contacts',
      expires_at: new Date(tExpire).toISOString(),
      asked_user_id: aliceUuid,
      source_message_ids: [msgUuid],
    },
  };

  const service = new TaskExecution({
    nodeId: 'node-1',
    ownerId: 'owner',
    store,
    agents,
    drain: async () => {},
    context: async () => ({ messages: [], revoked: [] }),
    runtime: { onNotification: () => () => {}, request: async () => ({}) },
    relay: {
      request: async (type, payload) => {
        if (type === 'task.execution.scopes') {
          return { type: 'result', payload: { ok: true, result: { conversation_ids: ['chat-1'] } } };
        }
        if (type === 'task.execution.expire_waiting') {
          expireCalls.push({ agent_id: String(payload.agent_id), now_iso: String(payload.now_iso) });
          const nowMs = Date.parse(String(payload.now_iso));
          if (!expired && nowMs >= tExpire && payload.agent_id === 'g1') {
            expired = true;
            return { type: 'result', payload: { ok: true, result: { expired_count: 1, expired_nodes: [{ graph_id: 'tg_cue', node_id: 'n1', conversation_id: 'chat-1' }], next_expiry_at: null } } };
          }
          return { type: 'result', payload: { ok: true, result: { expired_count: 0, expired_nodes: [], next_expiry_at: payload.agent_id === 'g1' && !expired ? new Date(tExpire).toISOString() : null } } };
        }
        return { type: 'result', payload: { ok: true, result: { items: expired ? [] : [task] } } };
      },
    },
  });

  try {
    await service.recover(['g1', 's1']);
    const gBinding = store.bindingFor('g1', 'global:g1')!;
    expect(gBinding).toBeTruthy();

    // Snapshot projects asked_user_id and source_message_ids to short refs
    const snap = await service.snapshot({ sessionId: gBinding.sessionId, agentId: 'g1', ownerId: 'owner' });
    expect(snap.tasks).toHaveLength(1);
    expect(snap.tasks[0]!.wait?.asked_user_id).toMatch(/^u_[a-f0-9]{6}$/);
    expect(snap.tasks[0]!.wait?.source_message_ids?.[0]).toMatch(/^[a-f0-9]{8}$/);
    expect(snap.tasks[0]!.wait?.kind).toBe('event_cue');
    expect(snap.tasks[0]!.wait?.condition).toBe('XX contacts');

    // Initial tick checks s1 (uninitialized) and skips g1 (known nextExpiry = tExpire > t0)
    await service.expireDueEventCues(t0);
    expect(expireCalls.map(c => c.agent_id)).toEqual(['s1']);

    // Second tick before tExpire triggers zero RPCs for both agents
    expireCalls.length = 0;
    await service.expireDueEventCues(t0 + 60_000);
    expect(expireCalls).toHaveLength(0);

    // Tick at tExpire triggers g1 expiry RPC and closes the card
    await service.expireDueEventCues(tExpire);
    expect(expireCalls.map(c => c.agent_id)).toEqual(['g1']);
    expect(expired).toBe(true);
  } finally {
    service.stopExpiryWatcher();
    store.close();
  }
});
