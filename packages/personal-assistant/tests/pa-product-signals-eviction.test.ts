import { describe, expect, it } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import { assemblePersonalAssistantRuntime, InboxStore, NodeStore } from '../src/index.js';

function makePaConfig(overrides: Partial<AgentConfiguration> = {}): AgentConfiguration {
  return {
    agentId: 'pa',
    mode: 'global',
    workspace: '/tmp/pa',
    revision: '1',
    provider: 'fixture',
    model: 'fixture',
    personal: { bindingId: 'b1', ownerId: 'owner', conversationId: 'dm-owner', epoch: 1 },
    features: { task_graph: true, proactive_planning: true, cron_scheduling: true, dreaming: false, memory_curation: false },
    ...overrides,
  };
}

describe('PA product signal eviction, nightly shielding, and multi-computer crash recovery', () => {
  it('evicts stale cached offline clues when live IM read goes silent or enters a new grace period, shields urgent offline from proactive_nightly, and scopes multi-computer crash recovery to primary', async () => {
    const store = new NodeStore(':memory:', 'owner');
    const nowMs = Date.parse('2026-12-30T10:06:00.000Z');

    // B3: Cache due v1 while PA is busy, then IM read returns empty (tasks completed OR re-entered grace period).
    store.productSignals.applyReadResult('pa', {
      signals: [{
        object_key: 'node:n_1', signal_type: 'node.offline', signal_version: 1, wake_policy: 'urgent',
        episode_id: 'ep-1', offline_since: '2026-12-30T10:00:00.000Z', eligible_at: '2026-12-30T10:05:00.000Z',
        computer_node_id: 'n_1', computer_name: 'Office Mac', coalesced_changes: 1, latest_event_at: '2026-12-30T10:00:00.000Z',
        impacted_tasks: [{ ref: 'g1:t1', graph_id: 'g1', node_id: 't1', title: 'Done task', status: 'doing', assignee_agent_id: 'a1' }],
      }],
      resolved_object_keys: [],
      revoked_object_keys: [],
      next_eligible_at: null,
    }, nowMs);
    expect(store.productSignals.pendingUrgent('pa', nowMs)).toHaveLength(1);

    // B4: proactive_nightly must NOT swallow an unwoken urgent node.offline clue.
    expect(store.productSignals.pendingPiggyback('pa', nowMs, { excludeUrgentOffline: true })).toHaveLength(0);
    expect(store.productSignals.pendingPiggyback('pa', nowMs)).toHaveLength(1);

    // Live read returns empty signals (silent or new grace period ep-2) without resolved_object_keys -> clears stale cache!
    store.productSignals.applyReadResult('pa', {
      signals: [],
      resolved_object_keys: [],
      revoked_object_keys: [],
      next_eligible_at: '2026-12-30T10:15:00.000Z',
    }, nowMs + 1000);
    expect(store.productSignals.pendingUrgent('pa', nowMs + 1000)).toHaveLength(0);
    expect(store.productSignals.pendingPiggyback('pa', nowMs + 1000)).toHaveLength(0);
    expect(store.productSignals.nextEligibleAt('pa')).toBe(Date.parse('2026-12-30T10:15:00.000Z'));

    // S1: Multi-computer crash recovery on primary (n_1) must NOT ack unsubmitted n_2.
    const inbox = new InboxStore(':memory:', () => nowMs);
    const pa = makePaConfig();
    const ackedKeys: string[] = [];
    const submittedIds: string[] = [];
    const assembled = assemblePersonalAssistantRuntime({
      nodeId: 'n_pa',
      ownerId: 'owner',
      agents: [pa],
      store,
      inbox,
      clockNow: () => nowMs,
      runtime: {
        async request(method, params) {
          const p = params as Record<string, unknown>;
          if (method === 'session.ensure') return {};
          if (method === 'session.lookup') {
            // Only n_1 was submitted before crash; n_2 was never submitted.
            return { accepted: String(p.inputId).includes('node:n_1'), pending: false };
          }
          if (method === 'session.submit') {
            submittedIds.push(String(p.inputId));
            return { accepted: true, durable: true };
          }
          return {};
        },
        onNotification: () => () => {},
      },
      relay: {
        ready: true,
        async request(type, params) {
          if (type === 'pa.product_signals.read') {
            return {
              type: `${type}.result`,
              payload: {
                ok: true,
                result: {
                  signals: [
                    {
                      object_key: 'node:n_1', signal_type: 'node.offline', signal_version: 2, wake_policy: 'urgent',
                      episode_id: 'ep-1', offline_since: '2026-12-30T10:00:00.000Z', eligible_at: '2026-12-30T10:05:00.000Z',
                      computer_node_id: 'n_1', computer_name: 'Mac 1', coalesced_changes: 1, latest_event_at: '2026-12-30T10:00:00.000Z',
                      impacted_tasks: [{ ref: 'g1:t1', graph_id: 'g1', node_id: 't1', title: 'T1', status: 'doing', assignee_agent_id: 'a1' }],
                    },
                    {
                      object_key: 'node:n_2', signal_type: 'node.offline', signal_version: 2, wake_policy: 'urgent',
                      episode_id: 'ep-2', offline_since: '2026-12-30T10:00:00.000Z', eligible_at: '2026-12-30T10:05:00.000Z',
                      computer_node_id: 'n_2', computer_name: 'Mac 2', coalesced_changes: 1, latest_event_at: '2026-12-30T10:00:00.000Z',
                      impacted_tasks: [{ ref: 'g2:t2', graph_id: 'g2', node_id: 't2', title: 'T2', status: 'doing', assignee_agent_id: 'a2' }],
                    },
                  ],
                  resolved_object_keys: [],
                  revoked_object_keys: [],
                  next_eligible_at: null,
                },
              },
            };
          }
          if (type === 'pa.product_signals.ack') {
            for (const r of (params as { receipts: Array<{ object_key: string }> }).receipts) ackedKeys.push(r.object_key);
            return { type: `${type}.result`, payload: { ok: true, result: { acknowledged: [] } } };
          }
          return { type: `${type}.result`, payload: { ok: true, result: {} } };
        },
      },
      proactive: false,
    });
    try {
      await assembled.globalAgent.wakeProductSignals(pa);
      // Only n_1 was recovered and acked; n_2 remains pending for its own urgent wake!
      expect(ackedKeys).toEqual(['node:n_1']);
      expect(submittedIds).toEqual([]);
      expect(store.productSignals.pendingUrgent('pa', nowMs).map(s => s.object_key)).toEqual(['node:n_2']);

      // Second wake submits n_2 cleanly.
      await assembled.globalAgent.wakeProductSignals(pa, { skipSync: true });
      expect(submittedIds).toHaveLength(1);
      expect(submittedIds[0]).toContain('node:n_2');
      expect(ackedKeys).toEqual(['node:n_1', 'node:n_2']);
    } finally {
      await assembled.stop();
      store.close();
    }
  });
});
