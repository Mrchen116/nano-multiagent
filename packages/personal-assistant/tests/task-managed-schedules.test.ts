import { describe, expect, it } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import { InboxStore } from '../src/inbox.js';
import { NodeStore } from '../src/store.js';
import { assemblePersonalAssistantRuntime } from '../src/runtime-assembly.js';
import { convertAtToOneShotRRule } from '../src/task-managed-schedules.js';
import { createManagedScheduleHarness, makeProductCall } from './helpers/task-managed-schedule-harness.js';

describe('TaskManagedSchedules core single-entry flow, guard, rollback, and retry idempotency', () => {
  it('converts ISO wait.schedule.at with owner timezone into one-shot RRULE and rejects invalid timestamps', () => {
    const nowMs = Date.parse('2026-12-19T03:00:00Z');
    expect(convertAtToOneShotRRule('2026-12-20T04:00:00Z', 'Asia/Shanghai', nowMs))
      .toBe('DTSTART;TZID=Asia/Shanghai:20261220T120000\nRRULE:FREQ=DAILY;COUNT=1');
    expect(() => convertAtToOneShotRRule('2026-12-20T12:00:00', 'Asia/Shanghai', nowMs)).toThrow(/explicit timezone/);
    expect(() => convertAtToOneShotRRule('2026-12-18T00:00:00Z', 'Asia/Shanghai', nowMs)).toThrow(/strictly in the future/);
    expect(() => convertAtToOneShotRRule('2027-09-01T00:00:00Z', 'Asia/Shanghai', nowMs)).toThrow(/180 days/);
  });

  it('creates, preserves on text edit, reschedules in place, guards schedule_edit, and cleans up on leave/delete', async () => {
    const store = new NodeStore(':memory:', 'owner-1');
    store.setOwnerTimezone('Asia/Shanghai');
    const inbox = new InboxStore(':memory:');
    const agent: AgentConfiguration = {
      agentId: 'agent-1', mode: 'global', workspace: '/tmp', revision: '1', provider: 'p', model: 'm',
      features: { task_graph: true, cron_scheduling: true },
    };
    store.bind({ agentId: 'agent-1', sessionId: 'sess-main', ownerId: 'owner-1', conversationId: 'global:agent-1', cwd: '/tmp', revision: '1' });
    const harness = createManagedScheduleHarness();
    const relayCalls: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const relay = {
      ready: true,
      request: async (type: string, payload: Record<string, unknown>) => {
        relayCalls.push({ type, payload });
        if (type === 'task_graph.command') {
          if (payload.action === 'create') return { type: 'task_graph.result', payload: { ok: true, result: { graph_id: 'tg_001', conversation_id: 'chat-1', revision: 1 } } };
          if (payload.action === 'apply') return { type: 'task_graph.result', payload: { ok: true, result: { graph_id: 'tg_001', conversation_id: 'chat-1', revision: 2 } } };
          if (payload.action === 'delete') return { type: 'task_graph.result', payload: { ok: true, result: { graph_id: 'tg_001', deleted: true, deleted_ids: ['n1'] } } };
        }
        return { type: 'result', payload: { ok: true, result: {} } };
      },
    };
    const pa = assemblePersonalAssistantRuntime({
      nodeId: 'node-1', ownerId: 'owner-1', agents: [agent], store, inbox, runtime: harness.runtime, relay,
      image: async () => '', onError: () => {}, clockNow: () => Date.parse('2026-12-19T03:00:00Z'), proactive: false,
    });

    try {
      const created = await pa.globalAgent.call(makeProductCall({
        method: 'task_graph',
        args: {
          action: 'create', target: 'chat-1', request_key: 'rk-create-1', title: 'Remind weekly report',
          status: 'waiting', assignee: { type: 'agent', id: 'agent-1' },
          wait: { kind: 'scheduled', reason: 'Send weekly report reminder', schedule: { at: '2026-12-20T04:00:00Z' } },
        },
      })) as { ok: boolean; result: { managed_schedules?: Array<Record<string, unknown>> } };
      expect(created.ok).toBe(true);
      expect(created.result.managed_schedules).toEqual([expect.objectContaining({ node_id: 'n1', action: 'created', schedule_id: 'sched_1' })]);
      const imCreateArgs = relayCalls[0]!.payload.args as { wait: Record<string, unknown> };
      expect(imCreateArgs.wait.schedule).toBeUndefined();
      expect(imCreateArgs.wait.schedule_id).toBe('sched_1');
      expect(harness.schedules.get('sched_1')?.prompt).not.toContain('undefined');

      expect(await pa.globalAgent.call(makeProductCall({ method: 'schedule.guard', args: { id: 'sched_1' } }))).toMatchObject({
        allowed: false, code: 'task_managed_schedule', graph_id: 'tg_001', node_id: 'n1',
      });
      expect(await pa.globalAgent.call(makeProductCall({ method: 'schedule.guard', args: { id: 'standalone_99' } }))).toEqual({ allowed: true });

      relayCalls.length = 0;
      await pa.globalAgent.call(makeProductCall({
        method: 'task_graph',
        args: {
          action: 'apply', graph_id: 'tg_001', base_revision: 1, request_key: 'rk-text-1', change_note: 'Refine reason',
          operations: [{ op: 'update_task', node_id: 'n1', patch: { status: 'waiting', wait: { kind: 'scheduled', reason: 'Updated wording' } } }],
        },
      }));
      const imTextWait = (relayCalls[0]!.payload.args as { operations: Array<{ patch: { wait: Record<string, unknown> } }> }).operations[0]!.patch.wait;
      expect(imTextWait.schedule_id).toBe('sched_1');

      relayCalls.length = 0;
      const rescheduled = await pa.globalAgent.call(makeProductCall({
        method: 'task_graph',
        args: {
          action: 'apply', graph_id: 'tg_001', base_revision: 2, request_key: 'rk-resched-1', change_note: 'Move to 13:00',
          operations: [{ op: 'update_task', node_id: 'n1', patch: { status: 'waiting', wait: { kind: 'scheduled', reason: 'Send weekly report reminder', schedule: { at: '2026-12-20T05:00:00Z' } } } }],
        },
      })) as { ok: boolean; result: { managed_schedules?: Array<Record<string, unknown>> } };
      expect(rescheduled.ok).toBe(true);
      expect(rescheduled.result.managed_schedules).toEqual([expect.objectContaining({ node_id: 'n1', action: 'updated', schedule_id: 'sched_1' })]);
      expect(relayCalls[0]!.payload.force_wait_inspect_node_ids).toEqual(['n1']);
      expect(harness.schedules.get('sched_1')?.rrule).toContain('20261220T130000');

      const retired = await pa.globalAgent.call(makeProductCall({
        method: 'task_graph',
        args: {
          action: 'apply', graph_id: 'tg_001', base_revision: 3, request_key: 'rk-done-1', change_note: 'Completed',
          operations: [{ op: 'update_task', node_id: 'n1', patch: { status: 'done' } }],
        },
      })) as { ok: boolean; result: { managed_schedules?: Array<Record<string, unknown>> } };
      expect(retired.ok).toBe(true);
      expect(retired.result.managed_schedules).toEqual([{ node_id: 'n1', action: 'deleted', schedule_id: 'sched_1' }]);
      expect(harness.schedules.size).toBe(0);
    } finally {
      store.close();
      inbox.close();
    }
  });

  it('rolls back failed create/reschedule (including not_future rollback), preserves idempotent retry on unknown, and enforces subagent/capability gates', async () => {
    const store = new NodeStore(':memory:', 'owner-1');
    store.setOwnerTimezone('Asia/Shanghai');
    const inbox = new InboxStore(':memory:');
    const agent: AgentConfiguration = {
      agentId: 'agent-1', mode: 'global', workspace: '/tmp', revision: '1', provider: 'p', model: 'm',
      features: { task_graph: true, cron_scheduling: true },
    };
    store.bind({ agentId: 'agent-1', sessionId: 'sess-main', ownerId: 'owner-1', conversationId: 'global:agent-1', cwd: '/tmp', revision: '1' });
    const harness = createManagedScheduleHarness();
    let mode: 'reject' | 'throw' | 'ok' = 'reject';
    const seenScheduleIds: string[] = [];
    const errors: unknown[] = [];
    const relay = {
      ready: true,
      request: async (_type: string, payload: Record<string, unknown>) => {
        const args = payload.args as { wait?: { schedule_id?: string }; operations?: Array<{ patch?: { wait?: { schedule_id?: string } } }> };
        const sid = args?.wait?.schedule_id ?? args?.operations?.[0]?.patch?.wait?.schedule_id;
        if (sid) seenScheduleIds.push(sid);
        if (mode === 'throw') throw new Error('network timeout');
        if (mode === 'reject') return { type: 'task_graph.result', payload: { ok: false, error: { code: 'version_conflict', message: 'stale' } } };
        return { type: 'task_graph.result', payload: { ok: true, result: { graph_id: 'tg_002', conversation_id: 'chat-1', revision: 1 } } };
      },
    };
    const pa = assemblePersonalAssistantRuntime({
      nodeId: 'node-1', ownerId: 'owner-1', agents: [agent], store, inbox, runtime: harness.runtime, relay,
      image: async () => '', onError: err => errors.push(err), clockNow: () => Date.parse('2026-12-19T03:00:00Z'), proactive: false,
    });

    try {
      expect(await pa.globalAgent.call(makeProductCall({
        sessionId: 'child-1', rootSessionId: 'sess-main', method: 'task_graph',
        args: { action: 'create', target: 'chat-1', request_key: 'rk-sub', title: 'Child', status: 'waiting', wait: { reason: 'W', schedule: { at: '2026-12-20T04:00:00Z' } } },
      }))).toMatchObject({ ok: false, error: { code: 'subagent_session' } });

      agent.features!.cron_scheduling = false;
      agent.toolAllowlist = ['task_graph'];
      expect(await pa.globalAgent.call(makeProductCall({
        method: 'task_graph',
        args: { action: 'create', target: 'chat-1', request_key: 'rk-dis', title: 'Dis', status: 'waiting', wait: { reason: 'W', schedule: { at: '2026-12-20T04:00:00Z' } } },
      }))).toMatchObject({ ok: false, error: { code: 'schedule_disabled' } });
      agent.features!.cron_scheduling = true;
      delete agent.toolAllowlist;

      expect(await pa.globalAgent.call(makeProductCall({
        method: 'task_graph',
        args: { action: 'create', target: 'chat-1', request_key: 'rk-fail', title: 'Fail', status: 'waiting', assignee: { type: 'agent', id: 'agent-1' }, wait: { reason: 'W', schedule: { at: '2026-12-20T04:00:00Z' } } },
      }))).toMatchObject({ ok: false, error: { code: 'version_conflict' } });
      expect(harness.schedules.size).toBe(0);

      seenScheduleIds.length = 0;
      mode = 'throw';
      expect(await pa.globalAgent.call(makeProductCall({
        method: 'task_graph',
        args: { action: 'create', target: 'chat-1', request_key: 'rk-retry', title: 'Retry', status: 'waiting', assignee: { type: 'agent', id: 'agent-1' }, wait: { reason: 'W', schedule: { at: '2026-12-20T04:00:00Z' } } },
      }))).toMatchObject({ ok: false, error: { code: 'write_outcome_unknown' } });

      mode = 'ok';
      expect(await pa.globalAgent.call(makeProductCall({
        method: 'task_graph',
        args: { action: 'create', target: 'chat-1', request_key: 'rk-retry', title: 'Retry', status: 'waiting', assignee: { type: 'agent', id: 'agent-1' }, wait: { reason: 'W', schedule: { at: '2026-12-20T04:00:00Z' } } },
      }))).toMatchObject({ ok: true });
      expect(seenScheduleIds).toHaveLength(2);
      expect(seenScheduleIds[0]).toBe(seenScheduleIds[1]);

      // Post-commit retry with the same request_key must reuse the committed schedule_id without minting duplicates
      // and must NOT delete the already-committed live schedule if IM rejects with request_key_reused.
      mode = 'reject';
      expect(await pa.globalAgent.call(makeProductCall({
        method: 'task_graph',
        args: { action: 'create', target: 'chat-1', request_key: 'rk-retry', title: 'Retry changed', status: 'waiting', assignee: { type: 'agent', id: 'agent-1' }, wait: { reason: 'W', schedule: { at: '2026-12-20T04:00:00Z' } } },
      }))).toMatchObject({ ok: false, error: { code: 'version_conflict' } });
      expect(seenScheduleIds).toHaveLength(3);
      expect(seenScheduleIds[2]).toBe(seenScheduleIds[0]);
      expect(harness.schedules.has(seenScheduleIds[0]!)).toBe(true);
      expect(store.managedScheduleOp('agent-1', 'rk-retry')?.state).toBe('committed');

      mode = 'reject';
      harness.setRollbackEditFailure('not_future');
      expect(await pa.globalAgent.call(makeProductCall({
        method: 'task_graph',
        args: {
          action: 'apply', graph_id: 'tg_002', base_revision: 1, request_key: 'rk-rb', change_note: 'Move',
          operations: [{ op: 'update_task', node_id: 'n1', patch: { status: 'waiting', wait: { reason: 'W', schedule: { at: '2026-12-20T05:00:00Z' } } } }],
        },
      }))).toMatchObject({ ok: false, error: { code: 'version_conflict' } });
      expect(errors.length).toBeGreaterThan(0);

      // Deleting a container node synchronously cleans up managed schedules of descendant nodes listed in deleted_ids.
      store.saveManagedSchedule({
        scheduleId: seenScheduleIds[0]!, agentId: 'agent-1', sessionId: 'sess-main', conversationId: 'chat-1',
        graphId: 'tg_parent', nodeId: 'n3', createdAt: '2026-12-19T00:00:00Z', updatedAt: '2026-12-19T00:00:00Z',
      });
      const prevReq = relay.request;
      relay.request = async (type: string, payload: Record<string, unknown>) => {
        if (type === 'task_graph.command' && payload.action === 'delete') {
          return { type: 'task_graph.result', payload: { ok: true, result: { graph_id: 'tg_parent', deleted_ids: ['n2', 'n3'] } } };
        }
        return prevReq(type, payload);
      };
      const delRes = await pa.globalAgent.call(makeProductCall({
        method: 'task_graph',
        args: { action: 'delete', graph_id: 'tg_parent', node_id: 'n2', base_revision: 1, request_key: 'rk-del-tree', change_note: 'Drop branch' },
      })) as { ok: boolean; result: { managed_schedules?: Array<Record<string, unknown>> } };
      expect(delRes.ok).toBe(true);
      expect(delRes.result.managed_schedules).toEqual([{ node_id: 'n3', action: 'deleted', schedule_id: seenScheduleIds[0] }]);
      expect(harness.schedules.has(seenScheduleIds[0]!)).toBe(false);
    } finally {
      store.close();
      inbox.close();
    }
  });
});
