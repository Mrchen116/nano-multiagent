import { describe, expect, it, vi } from 'vitest';
import { fixture } from './control-fixture.js';
import { Messaging } from '../src/messaging.js';
import { TaskGraphService } from '../src/task-graphs.js';
import { createMatrixFixture } from './pa-pure-owner-private-fixture.js';

const agentActor = { kind: 'agent' as const, id: 'a', node_id: 'n' };

describe('task-managed schedules integration with #805 (/new bound_session_id) and bugfix-1179 (owner_external_dm)', () => {
  it('passes bound_session_id on forced in-place reschedule after /new and omits it when binding a brand new schedule', async () => {
    const { db, ctx } = fixture();
    ctx.gateway.broadcast = vi.fn();
    ctx.messaging = new Messaging(ctx);
    const initialNext = new Date(Date.now() + 2 * 3600_000).toISOString();
    const rescheduledNext = new Date(Date.now() + 5 * 3600_000).toISOString();
    const newSchedNext = new Date(Date.now() + 6 * 3600_000).toISOString();
    const inspect = vi.fn(async (input: { schedule_id: string; bound_session_id?: string }) => {
      if (input.schedule_id === 'sched-1') {
        // Simulate SingleThread after /new: active session is s2, but sched-1 remains on retained s1.
        if (input.bound_session_id && input.bound_session_id !== 's1') {
          return { valid: false, checked_at: new Date().toISOString(), reason_code: 'owner_or_session_mismatch' };
        }
        return {
          valid: true,
          owner_agent_id: 'a',
          session_id: 's1',
          next_check_at: input.bound_session_id === 's1' ? rescheduledNext : initialNext,
          checked_at: new Date().toISOString(),
        };
      }
      return {
        valid: true,
        owner_agent_id: 'a',
        session_id: 's2',
        next_check_at: newSchedNext,
        checked_at: new Date().toISOString(),
      };
    });
    const tasks = new TaskGraphService(db, ctx.messaging, undefined, {
      inspect,
      changed: vi.fn(),
      runtime: vi.fn(async () => ({ state: 'idle' as const })),
    });
    ctx.gateway.tasks = tasks;

    const created = await tasks.executeChecked(agentActor, 'create', {
      title: 'Follow up after /new',
      mode: 'none',
      conversation_id: 'chat',
      request_key: 'st-create-1',
      assignee: { type: 'agent', id: 'a' },
      status: 'waiting',
      wait: { kind: 'scheduled', reason: 'Wait for quote', schedule_id: 'sched-1' },
    });
    expect(created.wait.session_id).toBe('s1');
    expect(created.wait.next_check_at).toBe(initialNext);

    inspect.mockClear();
    await tasks.executeChecked(
      agentActor,
      'apply',
      {
        graph_id: created.graph_id,
        base_revision: 1,
        request_key: 'st-resched-1',
        change_note: 'Reschedule in place after /new',
        operations: [{
          op: 'update_task',
          node_id: 'n1',
          patch: { status: 'waiting', wait: { kind: 'scheduled', reason: 'Wait for quote', schedule_id: 'sched-1' } },
        }],
      },
      ['n1'],
    );
    expect(inspect).toHaveBeenCalledWith(expect.objectContaining({
      schedule_id: 'sched-1',
      bound_session_id: 's1',
    }));
    const afterResched = tasks.execute(agentActor, 'get', { graph_id: created.graph_id, view: 'all' });
    expect(afterResched.nodes[0].wait.next_check_at).toBe(rescheduledNext);
    expect(afterResched.nodes[0].wait.session_id).toBe('s1');

    // Binding a brand-new schedule_id must NOT carry old bound_session_id.
    inspect.mockClear();
    await tasks.executeChecked(
      agentActor,
      'apply',
      {
        graph_id: created.graph_id,
        base_revision: 2,
        request_key: 'st-new-sched-1',
        change_note: 'Switch to new schedule',
        operations: [{
          op: 'update_task',
          node_id: 'n1',
          patch: { status: 'waiting', wait: { kind: 'scheduled', reason: 'New reminder', schedule_id: 'sched-2' } },
        }],
      },
      ['n1'],
    );
    expect(inspect).toHaveBeenCalledWith(expect.not.objectContaining({ bound_session_id: expect.anything() }));
    const afterNew = tasks.execute(agentActor, 'get', { graph_id: created.graph_id, view: 'all' });
    expect(afterNew.nodes[0].wait.schedule_id).toBe('sched-2');
    expect(afterNew.nodes[0].wait.session_id).toBe('s2');
  });

  it('allows PA wait.schedule tasks directly via pure_owner_private_allowed in bound Feishu and WeChat owner DMs', async () => {
    const { ctx, service, principal, args, destinations } = createMatrixFixture();
    const futureNext = new Date(Date.now() + 3 * 3600_000).toISOString();
    ctx.gateway.tasks = new TaskGraphService(ctx.db, ctx.messaging, undefined, {
      inspect: vi.fn(async () => ({
        valid: true,
        owner_agent_id: 'a',
        session_id: 'session-pa',
        next_check_at: futureNext,
        checked_at: new Date().toISOString(),
      })),
      changed: vi.fn(),
      runtime: vi.fn(async () => ({ state: 'idle' as const })),
    });

    for (const [label, conversationId] of [
      ['feishu', destinations.ownerFeishuDm],
      ['wechat', destinations.ownerWechatDm],
    ] as const) {
      const prep = await service.actions.prepareChecked(principal, {
        ...args,
        request_key: `pa-${label}-wait-create`,
        task: {
          action: 'create',
          arguments: {
            conversation_id: conversationId,
            title: `${label} managed wait`,
            mode: 'none',
            request_key: `tg-${label}-wait-1`,
            assignee: { type: 'agent', id: 'a' },
            status: 'waiting',
            wait: { kind: 'scheduled', reason: 'Follow up', schedule: { at: futureNext } },
          },
        },
      });
      expect(prep, `${label} should bypass LLM disclosure review`).toMatchObject({
        state: 'pure_owner_private_allowed',
        conversation_id: conversationId,
      });

      const committed = await service.actions.commitChecked(principal, {
        ...args,
        proposal_ref: prep.proposal_ref,
        verdict_ref: prep.verdict_ref,
        resolved_managed_schedules: { root: `sched-${label}-1` },
      });
      expect(committed).toMatchObject({
        state: 'confirmed',
        conversation_id: conversationId,
        result: {
          wait: {
            schedule_id: `sched-${label}-1`,
            next_check_at: futureNext,
          },
        },
      });
    }
  });
});
