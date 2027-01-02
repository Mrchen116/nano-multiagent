import { describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import { RuntimePartitions, type PartitionRuntime } from '../src/runtime-partitions.js';
import { createRuntimeRecovery } from '../src/runtime-recovery.js';

function makeAgent(agentId: string): AgentConfiguration {
  return {
    agentId,
    workspace: `/tmp/${agentId}`,
    mode: 'global',
    model: 'deepseek/deepseek-chat',
    provider: 'deepseek',
  } as unknown as AgentConfiguration;
}

function makePartitionRuntime(): PartitionRuntime {
  return {
    available: true,
    request: vi.fn(async () => ({})),
    onNotification: () => () => {},
    handle: () => {},
    start: async () => {},
    resumeAfterDependency: async () => {},
    shutdown: async () => {},
  };
}

describe('bugfix-1217 retired agent availability and recovery exclusion', () => {
  it('excludes retired agents from availableFor and skips them in schedulePartitionRecovery without retry loops', async () => {
    const retired = new Set<string>(['xuxiaoxu']);
    const runtime = new RuntimePartitions({
      agents: [makeAgent('xuxiaoxu'), makeAgent('active-agent')],
      bindings: () => [],
      create: () => makePartitionRuntime(),
      onError: () => {},
      allowed: () => true,
      retired: (id) => retired.has(id),
    });

    expect(runtime.isRetired('xuxiaoxu')).toBe(true);
    expect(runtime.availableFor('xuxiaoxu')).toBe(false);
    expect(runtime.isRetired('active-agent')).toBe(false);
    expect(runtime.availableFor('active-agent')).toBe(true);

    const changed = vi.fn(async (agentId: string) => {
      if (retired.has(agentId)) throw new Error('agent_deletion_requested');
    });
    const reportError = vi.fn();
    const recovery = createRuntimeRecovery({
      config: { node: { node_id: 'n1' } } as never,
      store: {} as never,
      inbox: {} as never,
      connection: { relay: { ready: true, request: vi.fn(async () => ({})) }, im: vi.fn(), workSync: { signal: vi.fn() } } as never,
      external: { recover: vi.fn(async () => {}) } as never,
      product: { recover: vi.fn(async () => {}), background: vi.fn() } as never,
      paRuntime: {
        tasks: { recoverStops: vi.fn(async () => {}), changed },
        globalAgent: { recoverForAgent: vi.fn(async () => {}), recoverPersonalObservations: vi.fn(async () => {}) },
      } as never,
      scheduleDeletions: { recover: vi.fn(async () => {}) } as never,
      runtime,
      agentLifecycle: { waitFor: vi.fn(async () => {}) } as never,
      admitted: (action) => action(),
      updating: () => false,
      reportError,
      settlePartitions: async () => {},
    });

    const partition = runtime.partitions.get('ordinary')!;
    recovery.schedulePartitionRecovery(partition, 'gen-1', () => true);
    await new Promise(resolve => setTimeout(resolve, 20));
    await recovery.settle();

    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledWith('active-agent');
    expect(reportError).not.toHaveBeenCalled();

    // Even if an agent becomes retired mid-flight and throws agent_deletion_requested, recovery stops without scheduling retries or reporting noise.
    vi.useFakeTimers();
    try {
      const racingRecovery = vi.fn(async () => { throw new Error('agent_deletion_requested'); });
      recovery.recoverAfterReady('race-key', 'gen-2', () => true, racingRecovery);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(racingRecovery).toHaveBeenCalledTimes(1);
      expect(reportError).not.toHaveBeenCalled();
    } finally {
      recovery.cancelTimers();
      vi.useRealTimers();
    }
  });
});
