import { describe, expect, it, vi } from 'vitest';
import { checkGatewayReply, checkNodeChatOperation, imToNodeFrame } from '@nano/product-contracts/im-chat-http';
import type { TaskWaitInspection } from '@nano/product-contracts';
import { fixture } from './control-fixture.js';
import { taskExecution } from '../src/gateway-task-commands.js';
import { EXPIRED_EVENT_CUE_CHANGE_NOTE, TaskGraphService } from '../src/task-graphs.js';
import { Messaging } from '../src/messaging.js';

const agentActor = { kind: 'agent' as const, id: 'a', node_id: 'n' };
const humanActor = { kind: 'user' as const, id: 'u1' };

function setup() {
  const { db, ctx } = fixture();
  ctx.gateway.broadcast = vi.fn();
  ctx.messaging = new Messaging(ctx);
  const inspect = vi.fn(async (): Promise<TaskWaitInspection> => ({
    valid: true,
    owner_agent_id: 'a',
    session_id: 'session-a',
    next_check_at: new Date(Date.now() + 3600_000).toISOString(),
    checked_at: new Date().toISOString(),
  }));
  const changed = vi.fn();
  const runtime = vi.fn(async () => ({ state: 'idle' as const }));
  const tasks = new TaskGraphService(db, ctx.messaging, undefined, { inspect, changed, runtime });
  const graph = tasks.execute(humanActor, 'create', {
    title: 'Follow up with partner',
    mode: 'none',
    conversation_id: 'chat',
    request_key: 'create-1',
    assignee: { type: 'agent', id: 'a' },
    status: 'doing',
  });
  return { db, ctx, tasks, inspect, changed, graph };
}

async function dueComposite() {
  const setupResult = setup();
  const { tasks, graph, inspect } = setupResult;
  const due = new Date(Date.now() + 60_000).toISOString();
  const proof = { owner_agent_id: 'a', session_id: 'session-a', checked_at: due, next_check_at: due };
  inspect.mockResolvedValueOnce({ ...proof, valid: true });
  await tasks.executeChecked(agentActor, 'apply', {
    graph_id: graph.graph_id, base_revision: 1, request_key: 'bind', change_note: '',
    operations: [{
      op: 'update_task', node_id: 'n1',
      patch: { status: 'waiting', wait: { reason: 'Reply or nudge', kind: 'event_cue', expires_at: due, schedule_id: 'fallback' } },
    }],
  });
  inspect.mockClear();
  const read = () => tasks.execute(humanActor, 'get', { graph_id: graph.graph_id, view: 'all' });
  return { ...setupResult, due, proof, read };
}

describe('composite event cue expiry', () => {
  it('does not inspect or expire a due schedule outside the PA direct chat', async () => {
    const { tasks, inspect, due, read } = await dueComposite();
    expect(await tasks.expireDueEventCues(agentActor, due, 'personal-only-chat'))
      .toMatchObject({ expired_count: 0, next_expiry_at: null });
    expect(inspect).not.toHaveBeenCalled();
    expect(read().nodes[0].status).toBe('waiting');
  });

  it.each(['pending', 'stale_valid', 'offline', 'unavailable', 'owner_or_session_mismatch', 'different_session', 'unknown'] as const)(
    'retries %s observations without mutating the graph', async reason => {
      const { tasks, inspect, due, proof, read } = await dueComposite();
      if (reason === 'offline') inspect.mockRejectedValueOnce(new Error('offline'));
      else if (reason === 'stale_valid') inspect.mockResolvedValueOnce({ ...proof, valid: true });
      else if (reason === 'pending') inspect.mockResolvedValueOnce({ ...proof, valid: true, pending_occurrence_id: 'input' });
      else if (reason === 'different_session') inspect.mockResolvedValueOnce({ ...proof, valid: false, session_id: 'other', reason_code: 'expired' });
      else inspect.mockResolvedValueOnce({ ...proof, valid: false, reason_code: reason === 'unknown' ? undefined : reason });
      const result = await tasks.expireDueEventCues(agentActor, due);
      expect(result.expired_count).toBe(0);
      expect(Date.parse(result.next_expiry_at!)).toBeGreaterThan(Date.parse(due));
      expect(Date.parse(result.next_expiry_at!)).toBeLessThanOrEqual(Date.parse(due) + 60_000);
      expect(read()).toMatchObject({ revision: 2, nodes: [{ status: 'waiting' }] });
    },
  );

  it.each(['missing', 'inactive', 'expired'] as const)('closes a confirmed %s schedule once', async reason_code => {
    const { tasks, inspect, due, proof, read } = await dueComposite();
    inspect.mockResolvedValueOnce({ ...proof, valid: false, reason_code });
    expect(await tasks.expireDueEventCues(agentActor, due)).toMatchObject({ expired_count: 1, next_expiry_at: null });
    expect((await tasks.expireDueEventCues(agentActor, due)).expired_count).toBe(0);
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(read().nodes[0].status).toBe('closed');
  });

  it('accepts an engine rotation attested for the stored wait only', async () => {
    const { tasks, inspect, due, proof } = await dueComposite();
    const rotated = { ...proof, valid: false, session_id: 'new', reason_code: 'missing' as const };
    inspect.mockResolvedValueOnce({ ...rotated, rebound_from_session_id: 'unrelated' });
    expect((await tasks.expireDueEventCues(agentActor, due)).expired_count).toBe(0);
    expect(inspect).toHaveBeenCalledWith(expect.objectContaining({ bound_session_id: 'session-a' }));
    inspect.mockResolvedValueOnce({ ...rotated, rebound_from_session_id: 'session-a' });
    expect((await tasks.expireDueEventCues(agentActor, due)).expired_count).toBe(1);
  });

  it('rechecks an expired schedule moved while another due card was being inspected', async () => {
    const { tasks, inspect, due, proof, read } = await dueComposite();
    const second = tasks.execute(humanActor, 'create', {
      title: 'Second', mode: 'none', conversation_id: 'chat', request_key: 'create-2',
      assignee: { type: 'agent', id: 'a' }, status: 'doing',
    });
    inspect.mockResolvedValueOnce({ ...proof, valid: true });
    await tasks.executeChecked(agentActor, 'apply', {
      graph_id: second.graph_id, base_revision: 1, request_key: 'bind-2', change_note: '',
      operations: [{ op: 'update_task', node_id: 'n1', patch: {
        status: 'waiting', wait: { reason: 'Second', kind: 'event_cue', expires_at: due, schedule_id: 'second' },
      } }],
    });
    const future = new Date(Date.parse(due) + 3_600_000).toISOString();
    let moved = false;
    inspect.mockImplementation(async ({ schedule_id }) => {
      if (schedule_id === 'second') {
        await Promise.resolve();
        moved = true;
      }
      return moved ? { ...proof, valid: true, next_check_at: future }
        : { ...proof, valid: false, reason_code: 'expired' };
    });
    expect(await tasks.expireDueEventCues(agentActor, due)).toMatchObject({ expired_count: 0, next_expiry_at: future });
    expect(read().nodes[0].status).toBe('waiting');
  });

  it('discards evidence if the graph was edited during inspection and checks the new revision later', async () => {
    const { tasks, inspect, due, proof, graph, read } = await dueComposite();
    inspect.mockImplementationOnce(async () => {
      tasks.execute(humanActor, 'apply', {
        graph_id: graph.graph_id, base_revision: 2, request_key: 'edit', change_note: '',
        operations: [{ op: 'update_task', node_id: 'n1', patch: { title: 'Updated title' } }],
      });
      return { ...proof, valid: false, reason_code: 'expired' };
    });
    const result = await tasks.expireDueEventCues(agentActor, due);
    expect(result.expired_count).toBe(0);
    expect(Date.parse(result.next_expiry_at!)).toBeGreaterThan(Date.parse(due));
    expect(read()).toMatchObject({ revision: 3, nodes: [{ status: 'waiting', title: 'Updated title' }] });
    inspect.mockResolvedValueOnce({ ...proof, valid: false, reason_code: 'expired' });
    expect((await tasks.expireDueEventCues(agentActor, result.next_expiry_at!)).expired_count).toBe(1);
  });

  it('rechecks write access after inspecting a due schedule', async () => {
    const { tasks, inspect, db, due, proof, read } = await dueComposite();
    inspect.mockImplementationOnce(async () => {
      db.prepare("DELETE FROM conversation_participants WHERE user_id='a1'").run();
      return { ...proof, valid: false, reason_code: 'expired' };
    });
    expect((await tasks.expireDueEventCues(agentActor, due)).expired_count).toBe(0);
    expect(read().nodes[0].status).toBe('waiting');
  });

  it('keeps a deferred sibling future next_expiry_at when another node in the same graph closes', async () => {
    const { tasks, inspect } = setup();
    const due = new Date(Date.now() + 60_000).toISOString();
    const proof = { owner_agent_id: 'a', session_id: 'session-a', checked_at: due, next_check_at: due };
    const dag = tasks.execute(humanActor, 'create', {
      title: 'Container', mode: 'dag', conversation_id: 'chat', request_key: 'dag-root',
    });
    inspect.mockResolvedValue({ ...proof, valid: true });
    await tasks.executeChecked(agentActor, 'apply', {
      graph_id: dag.graph_id, base_revision: 1, request_key: 'add-pair', change_note: '',
      operations: [
        { op: 'add_task', client_ref: 's1', container_id: 'n1', title: 'Deferred', status: 'waiting',
          assignee: { type: 'agent', id: 'a' },
          wait: { reason: 'First', kind: 'event_cue', expires_at: due, schedule_id: 'sched-deferred' } },
        { op: 'add_task', client_ref: 's2', container_id: 'n1', title: 'Expired', status: 'waiting',
          assignee: { type: 'agent', id: 'a' },
          wait: { reason: 'Second', kind: 'event_cue', expires_at: due, schedule_id: 'sched-expired' } },
      ],
    });
    const future = new Date(Date.parse(due) + 3_600_000).toISOString();
    inspect.mockImplementation(async ({ schedule_id }) => (
      schedule_id === 'sched-deferred'
        ? { ...proof, valid: true, next_check_at: future }
        : { ...proof, valid: false, reason_code: 'expired' }
    ));
    const result = await tasks.expireDueEventCues(agentActor, due);
    expect(result).toMatchObject({ expired_count: 1, next_expiry_at: future });
    const after = tasks.execute(humanActor, 'get', { graph_id: dag.graph_id, view: 'all' });
    expect(after.nodes.filter((n: { id: string }) => n.id !== 'n1').map((n: { status: string }) => n.status)).toEqual(['waiting', 'closed']);
  });
});

describe('prospective waiting structured fields, edit preservation, and silent expiry', () => {
  it('validates all four wait kinds, normalizes optional fields, enforces change-only expires_at bounds, and projects wait_asked_user', async () => {
    const { tasks, graph } = setup();
    const futureExpiry = new Date(Date.now() + 48 * 3600_000).toISOString();

    // 1. Valid event_cue with condition, expires_at, deduplicated source_message_ids
    await tasks.executeChecked(agentActor, 'apply', {
      graph_id: graph.graph_id,
      base_revision: 1,
      request_key: 'wait-cue-1',
      change_note: 'Record conditional watch',
      operations: [{
        op: 'update_task',
        node_id: 'n1',
        patch: {
          status: 'waiting',
          wait: {
            reason: 'If XX reaches out tomorrow, check flights',
            kind: 'event_cue',
            condition: '  XX contacts owner on 2026-12-08  ',
            expires_at: futureExpiry,
            source_message_ids: ['msg-1', 'msg-2', 'msg-1'],
          },
        },
      }],
    });
    const loaded = tasks.execute(humanActor, 'get', { graph_id: graph.graph_id, view: 'all' });
    expect(loaded.nodes[0].wait).toEqual({
      reason: 'If XX reaches out tomorrow, check flights',
      kind: 'event_cue',
      condition: 'XX contacts owner on 2026-12-08',
      expires_at: futureExpiry,
      source_message_ids: ['msg-1', 'msg-2'],
    });

    // 2. Rejects invalid wait.kind, condition > 300 chars, > 10 source_message_ids, and past new expires_at
    await expect(tasks.executeChecked(agentActor, 'apply', {
      graph_id: graph.graph_id,
      base_revision: 2,
      request_key: 'bad-kind',
      change_note: '',
      operations: [{
        op: 'update_task',
        node_id: 'n1',
        patch: { status: 'waiting', wait: { reason: 'x', kind: 'bogus' } },
      }],
    })).rejects.toMatchObject({ code: 'invalid_arguments' });

    await expect(tasks.executeChecked(agentActor, 'apply', {
      graph_id: graph.graph_id,
      base_revision: 2,
      request_key: 'bad-cond',
      change_note: '',
      operations: [{
        op: 'update_task',
        node_id: 'n1',
        patch: { status: 'waiting', wait: { reason: 'x', kind: 'event_cue', condition: 'a'.repeat(301) } },
      }],
    })).rejects.toMatchObject({ code: 'invalid_arguments' });

    await expect(tasks.executeChecked(agentActor, 'apply', {
      graph_id: graph.graph_id,
      base_revision: 2,
      request_key: 'bad-sources',
      change_note: '',
      operations: [{
        op: 'update_task',
        node_id: 'n1',
        patch: {
          status: 'waiting',
          wait: { reason: 'x', source_message_ids: Array.from({ length: 11 }, (_, i) => `m${i}`) },
        },
      }],
    })).rejects.toMatchObject({ code: 'invalid_arguments' });

    await expect(tasks.executeChecked(agentActor, 'apply', {
      graph_id: graph.graph_id,
      base_revision: 2,
      request_key: 'past-expiry',
      change_note: '',
      operations: [{
        op: 'update_task',
        node_id: 'n1',
        patch: {
          status: 'waiting',
          wait: { reason: 'x', kind: 'event_cue', expires_at: new Date(Date.now() - 60_000).toISOString() },
        },
      }],
    })).rejects.toMatchObject({ code: 'task_wait_expiry_invalid' });

    // 3. human_reply projects wait_asked_user consistently across get(), list(), and nodeCards()
    await tasks.executeChecked(agentActor, 'apply', {
      graph_id: graph.graph_id,
      base_revision: 2,
      request_key: 'wait-human',
      change_note: 'Asked owner',
      operations: [{
        op: 'update_task',
        node_id: 'n1',
        patch: {
          status: 'waiting',
          wait: { reason: 'Confirm hotel preference?', kind: 'human_reply', asked_user_id: 'u1' },
        },
      }],
    });
    const getResult = tasks.execute(humanActor, 'get', { graph_id: graph.graph_id, view: 'all' });
    expect(getResult.nodes[0].wait_asked_user).toMatchObject({ type: 'user', id: 'u1' });
    const listResult = tasks.execute(humanActor, 'list', {});
    expect(listResult.items[0].wait_asked_user).toMatchObject({ type: 'user', id: 'u1' });
    const cardResult = tasks.execute(humanActor, 'nodes', { refs: `${graph.graph_id}:n1` });
    expect(cardResult.items[0].wait_asked_user).toMatchObject({ type: 'user', id: 'u1' });
  });

  it('refreshes next_check_at when online during unchanged schedule_id edits and preserves verified metadata when offline', async () => {
    const { tasks, inspect, graph } = setup();
    const initialNextCheck = new Date(Date.now() + 7200_000).toISOString();
    const rescheduledNextCheck = new Date(Date.now() + 3600_000).toISOString();
    inspect.mockResolvedValueOnce({
      valid: true,
      owner_agent_id: 'a',
      session_id: 'session-a',
      next_check_at: initialNextCheck,
      checked_at: new Date().toISOString(),
    });
    await tasks.executeChecked(agentActor, 'apply', {
      graph_id: graph.graph_id,
      base_revision: 1,
      request_key: 'bind-sched',
      change_note: 'Composite wait',
      operations: [{
        op: 'update_task',
        node_id: 'n1',
        patch: {
          status: 'waiting',
          wait: {
            reason: 'Wait for reply or nudge Wed 15:00',
            kind: 'event_cue',
            condition: 'Partner replies',
            schedule_id: 'sched-1',
          },
        },
      }],
    });

    // Online in-place reschedule (schedule_update moved next_check_at earlier while keeping sched-1)
    inspect.mockResolvedValueOnce({
      valid: true,
      owner_agent_id: 'a',
      session_id: 'session-a',
      next_check_at: rescheduledNextCheck,
      checked_at: new Date().toISOString(),
    });
    await tasks.executeChecked(agentActor, 'apply', {
      graph_id: graph.graph_id,
      base_revision: 2,
      request_key: 'reschedule-inplace-online',
      change_note: 'Moved earlier',
      operations: [{
        op: 'update_task',
        node_id: 'n1',
        patch: {
          status: 'waiting',
          wait: {
            reason: 'Wait for reply or nudge Tue 16:00',
            kind: 'event_cue',
            condition: 'Partner replies',
            schedule_id: 'sched-1',
          },
        },
      }],
    });
    const afterReschedule = tasks.execute(humanActor, 'get', { graph_id: graph.graph_id, view: 'all' });
    expect(afterReschedule.nodes[0].wait.next_check_at).toBe(rescheduledNextCheck);

    // Simulate node offline (inspect rejects) AND client omits owner_agent_id/session_id/next_check_at
    inspect.mockRejectedValue(new Error('node_offline'));
    await tasks.executeChecked(humanActor, 'apply', {
      graph_id: graph.graph_id,
      base_revision: 3,
      request_key: 'edit-cond-offline',
      change_note: 'Refine condition',
      operations: [{
        op: 'update_task',
        node_id: 'n1',
        patch: {
          status: 'waiting',
          wait: {
            reason: 'Wait for reply or nudge Tue 16:00',
            kind: 'event_cue',
            condition: 'Partner replies with signed quote',
            schedule_id: 'sched-1',
          },
        },
      }],
    });
    const after = tasks.execute(humanActor, 'get', { graph_id: graph.graph_id, view: 'all' });
    expect(after.nodes[0].wait).toMatchObject({
      condition: 'Partner replies with signed quote',
      schedule_id: 'sched-1',
      owner_agent_id: 'a',
      session_id: 'session-a',
      next_check_at: rescheduledNextCheck,
    });

    // Reject non-string wait.condition instead of silently dropping it
    await expect(tasks.executeChecked(humanActor, 'apply', {
      graph_id: graph.graph_id,
      base_revision: 4,
      request_key: 'bad-cond-type',
      change_note: '',
      operations: [{
        op: 'update_task',
        node_id: 'n1',
        patch: {
          status: 'waiting',
          wait: { reason: 'Bad condition', kind: 'event_cue', condition: 123 as unknown as string },
        },
      }],
    })).rejects.toThrow('wait.condition must be a string');

    // Changing schedule_id still strictly requires live inspect
    await expect(tasks.executeChecked(agentActor, 'apply', {
      graph_id: graph.graph_id,
      base_revision: 4,
      request_key: 'change-sched-offline',
      change_note: '',
      operations: [{
        op: 'update_task',
        node_id: 'n1',
        patch: {
          status: 'waiting',
          wait: { reason: 'New timer', kind: 'scheduled', schedule_id: 'sched-2' },
        },
      }],
    })).rejects.toThrow('Native schedule verification is unavailable');
  });

  it('silently expires due pure event_cue nodes, skips external_state and active composite schedules, respects scope restriction, and emits clean notices', async () => {
    const { ctx, tasks, inspect, graph } = setup();
    const published = vi.spyOn(ctx.messaging, 'publishMessages');
    const now = Date.now();
    const soonIso = new Date(now + 60_000).toISOString();
    const laterIso = new Date(now + 3600_000).toISOString();

    // Node 1: pure event_cue expiring in 1 minute
    await tasks.executeChecked(agentActor, 'apply', {
      graph_id: graph.graph_id,
      base_revision: 1,
      request_key: 'pure-cue',
      change_note: '',
      operations: [{
        op: 'update_task',
        node_id: 'n1',
        patch: {
          status: 'waiting',
          wait: { reason: 'Watch today', kind: 'event_cue', condition: 'XX pings today', expires_at: soonIso },
        },
      }],
    });

    // Graph 2: external_state expiring in 1 minute (must NOT auto-close)
    const g2 = tasks.execute(humanActor, 'create', {
      title: 'Check approval state',
      mode: 'none',
      conversation_id: 'chat',
      request_key: 'create-2',
      assignee: { type: 'agent', id: 'a' },
      status: 'doing',
    });
    await tasks.executeChecked(agentActor, 'apply', {
      graph_id: g2.graph_id,
      base_revision: 1,
      request_key: 'ext-state',
      change_note: '',
      operations: [{
        op: 'update_task',
        node_id: 'n1',
        patch: {
          status: 'waiting',
          wait: { reason: 'Approval API', kind: 'external_state', condition: 'Status approved', expires_at: soonIso },
        },
      }],
    });

    // Graph 3: composite event_cue + schedule_id whose next_check_at is LATER than soonIso (must NOT auto-close before schedule)
    const g3 = tasks.execute(humanActor, 'create', {
      title: 'Composite cue + fallback',
      mode: 'none',
      conversation_id: 'chat',
      request_key: 'create-3',
      assignee: { type: 'agent', id: 'a' },
      status: 'doing',
    });
    inspect.mockResolvedValueOnce({
      valid: true,
      owner_agent_id: 'a',
      session_id: 'session-a',
      next_check_at: laterIso,
      checked_at: new Date(now).toISOString(),
    });
    await tasks.executeChecked(agentActor, 'apply', {
      graph_id: g3.graph_id,
      base_revision: 1,
      request_key: 'composite-cue',
      change_note: '',
      operations: [{
        op: 'update_task',
        node_id: 'n1',
        patch: {
          status: 'waiting',
          wait: {
            reason: 'Wait or nudge',
            kind: 'event_cue',
            condition: 'Reply received',
            expires_at: soonIso,
            schedule_id: 'sched-comp',
          },
        },
      }],
    });

    const pastSoon = new Date(now + 120_000).toISOString();

    // Restricted conversation ID (PA personal-only boundary) skips 'chat'
    inspect.mockClear();
    const restricted = await tasks.expireDueEventCues(agentActor, pastSoon, 'personal-only-chat');
    expect(restricted.expired_count).toBe(0);

    // Unrestricted run expires ONLY g1 (pure event_cue)
    published.mockClear();
    const res1 = await tasks.expireDueEventCues(agentActor, pastSoon);
    expect(res1.expired_count).toBe(1);
    expect(res1.expired_nodes).toEqual([{ graph_id: graph.graph_id, node_id: 'n1' }]);
    // next_expiry_at should reflect g3's composite schedule time (laterIso)
    expect(res1.next_expiry_at).toBe(laterIso);
    expect(inspect).not.toHaveBeenCalled();

    const g1After = tasks.execute(humanActor, 'get', { graph_id: graph.graph_id, view: 'all' });
    expect(g1After.nodes[0].status).toBe('closed');
    expect(g1After.nodes[0].wait).toBeUndefined();
    expect(g1After.nodes[0].change_note).toBe(EXPIRED_EVENT_CUE_CHANGE_NOTE);

    // g2 (external_state) and g3 (composite schedule still pending) remain waiting
    expect(tasks.execute(humanActor, 'get', { graph_id: g2.graph_id, view: 'all' }).nodes[0].status).toBe('waiting');
    expect(tasks.execute(humanActor, 'get', { graph_id: g3.graph_id, view: 'all' }).nodes[0].status).toBe('waiting');

    // Notice hygiene: uses '等待时间已到', does NOT emit self-contradictory wait-updated clause, does NOT wake agent attention
    const notices = published.mock.calls.flatMap(call => call[0]);
    expect(notices).toHaveLength(1);
    expect(notices[0].content).toContain('等待时间已到');
    expect(notices[0].content).not.toContain('等待条件或下次检查时间已更新');

    // Idempotent second call at same timestamp
    const res2 = await tasks.expireDueEventCues(agentActor, pastSoon);
    expect(res2.expired_count).toBe(0);

    // Gateway relay wire frame contract accepts task.execution.expire_waiting request & reply
    const reqPayload = { node_id: 'n', agent_id: 'a', now_iso: pastSoon, request_id: 'req-exp-1' };
    expect(() => checkNodeChatOperation('task.execution.expire_waiting', reqPayload)).not.toThrow();
    const reply = {
      type: 'task.execution.expire_waiting.result',
      payload: { request_id: 'req-exp-1', ok: true, result: res1 },
    };
    expect(() => checkGatewayReply('task.execution.expire_waiting', imToNodeFrame(reply), reqPayload)).not.toThrow();
  });

  it('re-checks PA authority (including suspended owner membership) inside expire_waiting reauthorize callback', async () => {
    const { db, ctx, tasks, inspect, graph } = setup();
    const now = Date.now();
    const dueIso = new Date(now + 60_000).toISOString();
    const pastDue = new Date(now + 120_000).toISOString();

    db.prepare(
      `INSERT INTO personal_agent_bindings (
        binding_id, owner_id, owner_user_id, agent_id, node_id, node_epoch, conversation_id, display_name, request_key, status, created_at
      ) VALUES ('bind-pa-1', 'u1', 'u1', 'a', 'n', 1, 'chat', 'PA', 'rk-pa-1', 'active', ?)`,
    ).run(new Date(now).toISOString());

    inspect.mockResolvedValueOnce({
      valid: true,
      owner_agent_id: 'a',
      session_id: 'session-a',
      next_check_at: dueIso,
      checked_at: new Date(now).toISOString(),
    });
    await tasks.executeChecked(agentActor, 'apply', {
      graph_id: graph.graph_id,
      base_revision: 1,
      request_key: 'pa-composite-wait',
      change_note: '',
      operations: [{
        op: 'update_task',
        node_id: 'n1',
        patch: {
          status: 'waiting',
          wait: {
            reason: 'Wait or expire',
            kind: 'event_cue',
            condition: 'Partner replies',
            schedule_id: 'sched-pa-1',
          },
        },
      }],
    });

    // While `inspect()` is in flight during expire_waiting, suspend the PA owner (`u1`).
    let suspendOnInspect = true;
    inspect.mockImplementationOnce(async () => {
      if (suspendOnInspect) {
        suspendOnInspect = false;
        db.prepare(`UPDATE users SET membership_status='suspended' WHERE id='u1'`).run();
      }
      return {
        valid: false,
        reason_code: 'missing',
        checked_at: pastDue,
      };
    });

    const conn = { node_id: 'n', owner_id: 'u1', node_epoch: 1 } as never;
    const gateway = {
      ctx,
      tasks,
      connectionActive: () => true,
      requireAgent: () => ({ id: 'a', owner_id: 'u1', node_id: 'n' }),
    } as never;

    const reply = await taskExecution(gateway, conn, 'task.execution.expire_waiting', {
      request_id: 'req-exp-suspend',
      agent_id: 'a',
      now_iso: pastDue,
    });
    expect(reply.payload.ok).toBe(false);
    // Task must remain waiting because reauthorize rejected the suspended owner before commit.
    const after = tasks.execute(humanActor, 'get', { graph_id: graph.graph_id, view: 'all' });
    expect(after.nodes[0].status).toBe('waiting');
  });
});
