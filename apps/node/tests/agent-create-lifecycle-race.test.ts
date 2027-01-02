import { describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration, AgentLifecycleSnapshot } from '@nano/product-contracts';
import { NodeAgentLifecycle } from '../src/agent-lifecycle.js';
import { RuntimePartitions, type PartitionRuntime } from '../src/runtime-partitions.js';

const baseConfig = (agentId: string): AgentConfiguration => ({
  agentId,
  workspace: '/tmp/ws',
  revision: '1',
  provider: 'stub',
  model: 'win-smoke-model',
  mode: 'global',
});

describe('BUG-E04: newly created agent lifecycle seeding', () => {
  it('allows immediate notifications and first-message delivery without agent_disabled before agent.lifecycle.apply arrives', async () => {
    const states = new Map<string, AgentLifecycleSnapshot>();
    const started: string[] = [];
    const cancelled: string[] = [];
    const lifecycle = new NodeAgentLifecycle({
      nodeId: 'node-1',
      boot: 'boot-1',
      snapshot: (id) => states.get(id),
      save: (state) => { states.set(state.agent_id, state); },
      proof: () => undefined,
      saveProof: () => {},
      host: () => ({ available: true, disable: async () => ({ confirmed: true }) }),
      start: async (id) => { started.push(id); },
      cancel: (id) => { cancelled.push(id); },
      resetHeartbeat: () => {},
      report: async () => {},
    });

    // Before synchronize(): even seeded agents remain gated by boot synchronization.
    lifecycle.seedCreated('pre-sync');
    expect(lifecycle.allowed('pre-sync')).toBe(false);

    await lifecycle.synchronize([]);
    expect(lifecycle.synchronized).toBe(true);

    // Track notifications and errors through RuntimePartitions.
    const errors: unknown[] = [];
    const notices: Array<[string, unknown]> = [];
    let emitNotice!: (method: string, value: unknown) => void;
    const fakePartitionRuntime: PartitionRuntime = {
      available: true,
      request: vi.fn(async (method: string, params: unknown) => {
        if (method === 'configuration.apply') {
          const cfg = params as AgentConfiguration;
          emitNotice('heartbeat.subscription', { agentId: cfg.agentId, enabled: false });
          return { effective: true, revision: cfg.revision };
        }
        if (method === 'session.ensure') {
          const p = params as { sessionId: string; revision: string };
          return { sessionId: p.sessionId, revision: p.revision };
        }
        return {};
      }),
      onNotification: (listener) => {
        emitNotice = listener;
        return () => {};
      },
      handle: () => {},
      start: async () => {},
      resumeAfterDependency: async () => {},
      shutdown: async () => {},
    };

    const partitions = new RuntimePartitions({
      agents: [],
      bindings: () => [],
      create: () => fakePartitionRuntime,
      onError: (err) => errors.push(err),
      allowed: (id) => lifecycle.allowed(id),
    });
    partitions.onNotification((method, value) => notices.push([method, value]));

    // Simulate agent.create: seedCreated before configuration.apply.
    lifecycle.seedCreated('new-agent');
    expect(lifecycle.allowed('new-agent')).toBe(true);

    await partitions.request('configuration.apply', {
      ...baseConfig('new-agent'),
      operationId: 'op-1',
      fingerprint: 'fp-1',
    });
    expect(errors).toEqual([]);
    expect(notices).toEqual([['heartbeat.subscription', { agentId: 'new-agent', enabled: false }]]);

    // Immediate post-creation message delivery before agent.lifecycle.apply arrives.
    await expect(
      partitions.product.request('session.ensure', {
        sessionId: 'sess-1',
        agentId: 'new-agent',
        ownerId: 'owner-1',
        cwd: '/tmp/ws',
        revision: '1',
      }),
    ).resolves.toMatchObject({ sessionId: 'sess-1' });
    expect(errors).toEqual([]);

    // Subsequent authoritative agent.lifecycle.apply(revision=1) completes cleanly without cancelling.
    await lifecycle.apply({
      agent_id: 'new-agent',
      desired: 'enabled',
      revision: 1,
      disabled_through_revision: 0,
      request_id: null,
      actor_user_id: null,
      requested_at: '2026-12-27T00:00:00Z',
      applied_revision: 0,
      observed: 'enabling',
      process_instance_id: null,
      confirmed_at: null,
      error_code: null,
      error_detail: null,
    });
    expect(started).toEqual(['new-agent']);
    expect(cancelled).toEqual([]);

    // Never overrides an existing disabled lifecycle snapshot.
    await lifecycle.apply({
      agent_id: 'new-agent',
      desired: 'disabled',
      revision: 2,
      disabled_through_revision: 2,
      request_id: 'req-disable',
      actor_user_id: 'u-1',
      requested_at: '2026-12-27T00:01:00Z',
      applied_revision: 1,
      observed: 'stopping',
      process_instance_id: null,
      confirmed_at: null,
      error_code: null,
      error_detail: null,
    });
    lifecycle.seedCreated('new-agent');
    expect(lifecycle.allowed('new-agent')).toBe(false);
    expect(states.get('new-agent')?.revision).toBe(2);
  });
});
