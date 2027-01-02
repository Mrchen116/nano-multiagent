import { describe, expect, it } from 'vitest';
import type { AgentConfiguration, RuntimePort } from '@nano/product-contracts';
import { InboxStore } from '../src/inbox.js';
import { NodeStore } from '../src/store.js';
import { assemblePersonalAssistantRuntime } from '../src/runtime-assembly.js';
import { TaskManagedSchedules } from '../src/task-managed-schedules.js';
import { createManagedScheduleHarness, makeProductCall } from './helpers/task-managed-schedule-harness.js';

describe('TaskManagedSchedules PA review ordering, single_thread reconciliation, rotation, and purge', () => {
  it('reconciles single_thread per conversation, guards disabled lifecycle, promotes prepared crash ops, rotates sessions, and purges agent', async () => {
    const store = new NodeStore(':memory:', 'owner-1');
    const agent: AgentConfiguration = {
      agentId: 'st-agent', mode: 'single_thread', workspace: '/tmp', revision: '1', provider: 'p', model: 'm',
    };
    store.bind({ agentId: 'st-agent', sessionId: 's-chat-a', ownerId: 'owner-1', conversationId: 'chat-a', cwd: '/tmp', revision: '1' });
    store.bind({ agentId: 'st-agent', sessionId: 's-chat-b', ownerId: 'owner-1', conversationId: 'chat-b', cwd: '/tmp', revision: '1' });
    const harness = createManagedScheduleHarness();
    await harness.runtime.request('schedule.command', { agentId: 'st-agent', sessionId: 's-chat-a', action: 'create', args: { title: 'A', prompt: 'A', rrule: 'DTSTART:20261220T040000Z\nRRULE:FREQ=DAILY;COUNT=1' } });
    await harness.runtime.request('schedule.command', { agentId: 'st-agent', sessionId: 's-chat-b', action: 'create', args: { title: 'B', prompt: 'B', rrule: 'DTSTART:20261220T040000Z\nRRULE:FREQ=DAILY;COUNT=1' } });
    await harness.runtime.request('schedule.command', { agentId: 'st-agent', sessionId: 's-chat-a', action: 'create', args: { title: 'C', prompt: 'C', rrule: 'DTSTART:20261220T040000Z\nRRULE:FREQ=DAILY;COUNT=1' } });

    store.saveManagedSchedule({
      scheduleId: 'sched_1', agentId: 'st-agent', sessionId: 's-chat-a', conversationId: 'chat-a',
      graphId: 'tg_a', nodeId: 'n1', createdAt: '2026-12-19T00:00:00Z', updatedAt: '2026-12-19T00:00:00Z',
    });
    store.saveManagedSchedule({
      scheduleId: 'sched_2', agentId: 'st-agent', sessionId: 's-chat-b', conversationId: 'chat-b',
      graphId: 'tg_b', nodeId: 'n1', createdAt: '2026-12-19T00:00:00Z', updatedAt: '2026-12-19T00:00:00Z',
    });
    store.saveManagedScheduleOp({
      agentId: 'st-agent', requestKey: 'rk-crash', state: 'prepared',
      createdAt: '2026-12-19T00:00:00Z', updatedAt: '2026-12-19T00:00:00Z',
      entries: [{ nodeKey: 'root', opKind: 'create', conversationId: 'chat-a', scheduleId: 'sched_3', sessionId: 's-chat-a' }],
    });

    const requestedConversations: unknown[] = [];
    const manager = new TaskManagedSchedules({
      nodeId: 'node-1', agents: [agent], store, runtime: harness.runtime,
      clockNow: () => Date.parse('2026-12-19T03:00:00Z'),
      relay: {
        request: async (_type, payload) => {
          requestedConversations.push(payload.conversation_id);
          if (payload.conversation_id === 'chat-a') {
            return {
              type: 'result',
              payload: {
                ok: true,
                result: {
                  items: [{
                    graph_id: 'tg_c', node_id: 'n1', title: 'Committed before crash', status: 'waiting',
                    revision: 1, updated_at: '2026-12-19T00:00:00Z', conversation: { id: 'chat-a' },
                    relative_url: '/tasks/tg_c', wait: { reason: 'Wait', schedule_id: 'sched_3' },
                  }],
                },
              },
            };
          }
          return { type: 'result', payload: { ok: false, error: { code: 'source_unavailable' } } };
        },
      },
    });

    try {
      store.lifecycle.save({ agent_id: 'st-agent', revision: 2, desired: 'disabled', applied_revision: 2, observed: 'disabled' });
      expect(await manager.reconcileAgent('st-agent')).toEqual({ promoted: 0, deleted: 0 });
      expect(requestedConversations).toHaveLength(0);

      store.lifecycle.save({ agent_id: 'st-agent', revision: 3, desired: 'enabled', applied_revision: 3, observed: 'enabled' });
      expect(await manager.reconcileAgent('st-agent')).toEqual({ promoted: 1, deleted: 1 });
      expect(requestedConversations.sort()).toEqual(['chat-a', 'chat-b']);
      expect(harness.schedules.has('sched_1')).toBe(false);
      expect(harness.schedules.has('sched_2')).toBe(true);
      expect(harness.schedules.has('sched_3')).toBe(true);
      expect(store.managedScheduleById('st-agent', 'sched_3')).toMatchObject({ graphId: 'tg_c', nodeId: 'n1' });
      expect(store.managedScheduleOp('st-agent', 'rk-crash')?.state).toBe('committed');

      const rotated = store.rotateAgentSessions('st-agent', '2');
      const newSessionA = rotated.find(r => r.conversationId === 'chat-a')!.newBinding.sessionId;
      expect(store.managedScheduleById('st-agent', 'sched_3')?.sessionId).toBe(newSessionA);

      store.purgeAgent('st-agent', []);
      expect(store.listManagedSchedules('st-agent')).toHaveLength(0);
      expect(store.managedScheduleOp('st-agent', 'rk-crash')).toBeUndefined();
    } finally {
      store.close();
    }
  });

  it('enforces PA shared-group review ordering (zero schedule mutation on deny) and supports pure_owner_private_allowed commit', async () => {
    const store = new NodeStore(':memory:', 'owner-1');
    store.setOwnerTimezone('Asia/Shanghai');
    const inbox = new InboxStore(':memory:');
    const paAgent: AgentConfiguration = {
      agentId: 'pa-1', mode: 'global', workspace: '/tmp', revision: '1', provider: 'p', model: 'm',
      personal: { ownerId: 'owner-1', conversationId: 'pa-dm' },
      features: { task_graph: true, cron_scheduling: true },
    };
    store.bind({ agentId: 'pa-1', sessionId: 'sess-pa', ownerId: 'owner-1', conversationId: 'global:pa-1', cwd: '/tmp', revision: '1' });
    const harness = createManagedScheduleHarness();
    let reviewDecision: 'deny' | 'allow' = 'deny';
    let prepareMode: 'shared' | 'pure_private' = 'shared';
    const committedPayloads: Array<Record<string, unknown>> = [];

    const runtime: RuntimePort = {
      onNotification: () => () => {},
      request: async (method: string, params: unknown) => {
        if (method === 'pa.review') return { decision: reviewDecision, reason: `review-${reviewDecision}` };
        return harness.runtime.request(method, params);
      },
    };
    const relay = {
      ready: true,
      request: async (type: string, payload: Record<string, unknown>) => {
        if (type === 'pa.action.prepare') {
          if (prepareMode === 'pure_private') {
            return {
              type: 'pa.action.prepare.result',
              payload: {
                ok: true,
                result: { state: 'pure_owner_private_allowed', proposal_ref: 'prop-private', verdict_ref: 'verdict-private', conversation_id: 'private-group' },
              },
            };
          }
          return {
            type: 'pa.action.prepare.result',
            payload: {
              ok: true,
              result: {
                state: 'prepared', proposal_ref: 'prop-shared', payload_digest: 'pd-1', evidence_digest: 'ed-1',
                evidence: { recipient: { conversation_id: 'shared-group' }, payload: { task: payload.task } },
              },
            },
          };
        }
        if (type === 'pa.action.review-result') {
          return {
            type: 'pa.action.review-result.result',
            payload: {
              ok: true,
              result: { state: reviewDecision === 'allow' ? 'allowed' : 'deny', verdict_ref: reviewDecision === 'allow' ? 'verdict-shared' : null },
            },
          };
        }
        if (type === 'pa.action.commit') {
          committedPayloads.push(payload);
          return {
            type: 'pa.action.commit.result',
            payload: {
              ok: true,
              result: {
                state: 'confirmed',
                conversation_id: prepareMode === 'pure_private' ? 'private-group' : 'shared-group',
                result: { graph_id: 'tg_pa', conversation_id: prepareMode === 'pure_private' ? 'private-group' : 'shared-group', revision: 1 },
              },
            },
          };
        }
        return { type: 'result', payload: { ok: true, result: {} } };
      },
    };

    const pa = assemblePersonalAssistantRuntime({
      nodeId: 'node-1', ownerId: 'owner-1', agents: [paAgent], store, inbox, runtime, relay,
      image: async () => '', onError: () => {}, clockNow: () => Date.parse('2026-12-19T03:00:00Z'), proactive: false,
    });

    try {
      const denied = await pa.globalAgent.call(makeProductCall({
        agentId: 'pa-1', sessionId: 'sess-pa', rootSessionId: 'sess-pa', method: 'task_graph',
        args: {
          action: 'create', target: 'shared-group', request_key: 'rk-pa-deny', title: 'Shared reminder',
          status: 'waiting', assignee: { type: 'agent', id: 'pa-1' },
          wait: { reason: 'Follow up', schedule: { at: '2026-12-20T04:00:00Z' } },
        },
      })) as { ok: boolean; error: { state: string } };
      expect(denied).toMatchObject({ ok: false, error: { state: 'deny' } });
      expect(harness.schedules.size).toBe(0);
      expect(committedPayloads).toHaveLength(0);

      reviewDecision = 'allow';
      const allowed = await pa.globalAgent.call(makeProductCall({
        agentId: 'pa-1', sessionId: 'sess-pa', rootSessionId: 'sess-pa', method: 'task_graph',
        args: {
          action: 'create', target: 'shared-group', request_key: 'rk-pa-allow', title: 'Shared reminder',
          status: 'waiting', assignee: { type: 'agent', id: 'pa-1' },
          wait: { reason: 'Follow up', schedule: { at: '2026-12-20T04:00:00Z' } },
        },
      })) as { ok: boolean; result: { managed_schedules?: Array<Record<string, unknown>> } };
      expect(allowed.ok).toBe(true);
      expect(harness.schedules.size).toBe(1);
      expect(committedPayloads[0]!.resolved_managed_schedules).toEqual({ root: 'sched_1' });
      expect(allowed.result.managed_schedules).toEqual([expect.objectContaining({ node_id: 'n1', action: 'created', schedule_id: 'sched_1' })]);

      prepareMode = 'pure_private';
      reviewDecision = 'deny';
      const priv = await pa.globalAgent.call(makeProductCall({
        agentId: 'pa-1', sessionId: 'sess-pa', rootSessionId: 'sess-pa', method: 'task_graph',
        args: {
          action: 'create', target: 'private-group', request_key: 'rk-pa-priv', title: 'Owner private reminder',
          status: 'waiting', assignee: { type: 'agent', id: 'pa-1' },
          wait: { reason: 'Private follow up', schedule: { at: '2026-12-20T04:00:00Z' } },
        },
      })) as { ok: boolean; result: { managed_schedules?: Array<Record<string, unknown>> } };
      expect(priv.ok).toBe(true);
      expect(committedPayloads[1]!.resolved_managed_schedules).toEqual({ root: 'sched_2' });
      expect(priv.result.managed_schedules).toEqual([expect.objectContaining({ node_id: 'n1', action: 'created', schedule_id: 'sched_2' })]);

      // CR-C2: PA proposal.state === 'confirmed' replay must never mint duplicate schedules or corrupt ownership.
      const prevRelayReq = relay.request;
      relay.request = async (type: string, payload: Record<string, unknown>) => {
        if (type === 'pa.action.prepare') {
          return {
            type: 'result',
            payload: {
              ok: true,
              result: {
                state: 'confirmed',
                proposal_ref: 'prop-replay',
                conversation_id: 'shared-group',
                result: { graph_id: 'tg_pa', root_node_id: 'n1', revision: 1 },
              },
            },
          };
        }
        return prevRelayReq(type, payload);
      };
      const replayed = await pa.globalAgent.call(makeProductCall({
        agentId: 'pa-1', sessionId: 'sess-pa', rootSessionId: 'sess-pa', method: 'task_graph',
        args: {
          action: 'create', target: 'shared-group', request_key: 'rk-pa-allow', title: 'Shared reminder',
          status: 'waiting', assignee: { type: 'agent', id: 'pa-1' },
          wait: { reason: 'Follow up', schedule: { at: '2026-12-20T04:00:00Z' } },
        },
      })) as { ok: boolean; result: { managed_schedules?: Array<Record<string, unknown>> } };
      expect(replayed.ok).toBe(true);
      expect(harness.schedules.size).toBe(2);
      expect(store.managedScheduleById('pa-1', 'sched_1')).toBeDefined();
      expect(replayed.result.managed_schedules).toEqual([expect.objectContaining({ node_id: 'n1', schedule_id: 'sched_1' })]);

      // CR-C1: PA commitChecked definitive rejection ({ state: 'not_sent' } or { ok: false }) rolls back create & restores reschedule.
      relay.request = async (type: string, payload: Record<string, unknown>) => {
        if (type === 'pa.action.prepare') {
          return { type: 'result', payload: { ok: true, result: { state: 'pure_owner_private_allowed', proposal_ref: 'prop-fail', verdict_ref: 'v-fail', conversation_id: 'private-group' } } };
        }
        if (type === 'pa.action.commit') {
          return { type: 'result', payload: { ok: false, error: { code: 'personal_operation_failed', message: 'version_conflict' } } };
        }
        return prevRelayReq(type, payload);
      };
      const origRRule = harness.schedules.get('sched_1')!.rrule;
      const failedCreate = await pa.globalAgent.call(makeProductCall({
        agentId: 'pa-1', sessionId: 'sess-pa', rootSessionId: 'sess-pa', method: 'task_graph',
        args: {
          action: 'create', target: 'private-group', request_key: 'rk-pa-create-fail', title: 'Fail create',
          status: 'waiting', assignee: { type: 'agent', id: 'pa-1' },
          wait: { reason: 'Fail', schedule: { at: '2026-12-20T04:00:00Z' } },
        },
      })) as { ok: boolean };
      expect(failedCreate.ok).toBe(false);
      expect(harness.schedules.size).toBe(2);

      const failedReschedule = await pa.globalAgent.call(makeProductCall({
        agentId: 'pa-1', sessionId: 'sess-pa', rootSessionId: 'sess-pa', method: 'task_graph',
        args: {
          action: 'apply', graph_id: 'tg_pa', base_revision: 1, request_key: 'rk-pa-move-fail', change_note: 'Move',
          operations: [{ op: 'update_task', node_id: 'n1', patch: { status: 'waiting', wait: { reason: 'Move', schedule: { at: '2026-12-20T06:00:00Z' } } } }],
        },
      })) as { ok: boolean };
      expect(failedReschedule.ok).toBe(false);
      expect(harness.schedules.get('sched_1')!.rrule).toBe(origRRule);

      // CR-W1: rebindAgentManagedSchedules aligns multi-conversation and retired history sessions to hostScheduler target.
      store.saveManagedSchedule({
        scheduleId: 'sched_retired', agentId: 'pa-1', sessionId: 'history:old-sess', conversationId: 'chat-x',
        graphId: 'tg_x', nodeId: 'n1', createdAt: '2026-12-19T00:00:00Z', updatedAt: '2026-12-19T00:00:00Z',
      });
      expect(store.rebindAgentManagedSchedules('pa-1', 'sess-pa-new')).toBeGreaterThanOrEqual(2);
      expect(store.managedScheduleById('pa-1', 'sched_1')?.sessionId).toBe('sess-pa-new');
      expect(store.managedScheduleById('pa-1', 'sched_retired')?.sessionId).toBe('sess-pa-new');
    } finally {
      store.close();
      inbox.close();
    }
  });
});
