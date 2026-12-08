import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration, RuntimePort } from '@nano/product-contracts';
import {
  assemblePersonalAssistantRuntime,
  EventInboxStore,
  InboxStore,
  NodeStore,
} from '../src/index.js';

function createAgentConfig(agentId = 'pa_main'): AgentConfiguration {
  return {
    agentId,
    revision: '1',
    mode: 'global',
    provider: 'fixture',
    model: 'fixture-model',
    workspace: '/tmp/pa-assembly-test',
    toolAllowlist: ['task_graph'],
    features: { task_graph: true, proactive_planning: true },
    personal: {
      ownerId: 'owner_1',
      bindingId: 'bind_1',
      conversationId: 'conv_owner',
    },
  };
}

function createStubRuntime(): {
  runtime: RuntimePort;
  calls: Array<{ method: string; params: Record<string, unknown> }>;
} {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const runtime: RuntimePort = {
    onNotification: () => () => {},
    request: async (method, params) => {
      calls.push({ method, params: params as Record<string, unknown> });
      if (method === 'schedule.wait.inspect') {
        return {
          valid: true,
          checked_at: '2026-07-10T12:00:00.000Z',
          owner_agent_id: 'pa_main',
        } as never;
      }
      return { ok: true } as never;
    },
  };
  return { runtime, calls };
}

describe('assemblePersonalAssistantRuntime', () => {
  it('cross-wires core PA services, supports explicit proactive opt-out, and handles gateway/wait hooks', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pa-assembly-optout-'));
    const store = new NodeStore(join(dir, 'node.sqlite'), 'owner_1');
    const inbox = new InboxStore(join(dir, 'inbox.sqlite'));
    const { runtime, calls } = createStubRuntime();
    const agent = createAgentConfig();
    store.bind({
      agentId: agent.agentId,
      conversationId: `global:${agent.agentId}`,
      sessionId: 'sess_1',
      ownerId: 'owner_1',
      revision: '1',
      cwd: dir,
    });

    const relayRequests: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const pa = assemblePersonalAssistantRuntime({
      nodeId: 'node_1',
      ownerId: 'owner_1',
      agents: [agent],
      store,
      inbox,
      runtime,
      relay: {
        ready: true,
        request: async (type, payload) => {
          relayRequests.push({ type, payload });
          if (type === 'task.execution.scopes') {
            return { type: `${type}.result`, payload: { ok: true, result: { conversation_ids: [] } } };
          }
          return { type: `${type}.result`, payload: { ok: true, result: {} } };
        },
      },
      image: async url => url,
      onError: () => {},
      proactive: false,
    });

    try {
      expect(pa.proactive).toBeUndefined();

      // Default handleTaskExecutionChanged uses non-recover changed(agentId, false).
      await pa.handleTaskExecutionChanged(agent.agentId);
      expect(calls.at(-1)).toEqual({
        method: 'task.execution.changed',
        params: expect.objectContaining({ agentId: agent.agentId, reset: false }),
      });

      // Explicit reset: true forwards reset=true.
      await pa.handleTaskExecutionChanged(agent.agentId, { reset: true });
      expect(calls.at(-1)).toEqual({
        method: 'task.execution.changed',
        params: expect.objectContaining({ agentId: agent.agentId, reset: true }),
      });

      // Production recover: true invokes task.execution.scopes + changed(agentId, true).
      await pa.handleTaskExecutionChanged(agent.agentId, { recover: true });
      expect(relayRequests.some(req => req.type === 'task.execution.scopes')).toBe(true);
      expect(calls.at(-1)).toEqual({
        method: 'task.execution.changed',
        params: expect.objectContaining({ agentId: agent.agentId, reset: true }),
      });

      // evaluationGatewayHooks wires both task.execution.changed (reset=false) and task.wait.validate.
      const hooks = pa.evaluationGatewayHooks({ defaultAgentId: agent.agentId });
      hooks.onGatewayFrame({ type: 'task.execution.changed', payload: {} });
      await new Promise(resolve => setImmediate(resolve));
      expect(calls.at(-1)).toEqual({
        method: 'task.execution.changed',
        params: expect.objectContaining({ agentId: agent.agentId, reset: false }),
      });

      const waitProof = await hooks.taskRuntimeHooks.validateWait({
        agent_id: agent.agentId,
        conversation_id: 'conv_owner',
        schedule_id: 'sched_1',
      });
      expect(waitProof.valid).toBe(true);
      expect(calls.some(call => call.method === 'schedule.wait.inspect')).toBe(true);
    } finally {
      await pa.stop();
      inbox.close();
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('propagates logical clock atomically, runs tickLogicalClock in canonical order, and supports split/idempotent stop', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pa-assembly-proactive-'));
    const store = new NodeStore(join(dir, 'node.sqlite'), 'owner_1');
    const inbox = new InboxStore(join(dir, 'inbox.sqlite'));
    const eventInbox = new EventInboxStore(join(dir, 'events.sqlite'));
    const { runtime } = createStubRuntime();
    const agent = createAgentConfig();

    let logicalNow = Date.UTC(2026, 6, 10, 9, 0, 0);
    const pa = assemblePersonalAssistantRuntime({
      nodeId: 'node_1',
      ownerId: 'owner_1',
      agents: [agent],
      store,
      inbox,
      runtime,
      relay: {
        ready: true,
        request: async type => ({
          type: `${type}.result`,
          payload: { ok: true, result: { expired_count: 2, next_expiry_at: null } },
        }),
      },
      image: async url => url,
      onError: () => {},
      eventSources: { eventInbox },
      proactive: {
        available: () => true,
      },
    });

    try {
      pa.useClock(() => logicalNow);
      expect(pa.proactive.clockNow()).toBe(logicalNow);

      logicalNow = Date.UTC(2026, 6, 10, 10, 30, 0);
      expect(pa.proactive.clockNow()).toBe(logicalNow);

      const order: string[] = [];
      const expireSpy = vi.spyOn(pa.tasks, 'expireDueEventCues').mockImplementation(async nowMs => {
        order.push(`expire:${nowMs}`);
        return 1;
      });
      const bgSpy = vi.spyOn(pa.globalAgent, 'tickBackground').mockImplementation(async () => {
        order.push('background');
      });
      const proactiveSpy = vi.spyOn(pa.proactive, 'tick').mockImplementation(async nowMs => {
        order.push(`proactive:${nowMs}`);
      });

      // Default runProactive=true, runBackground=false.
      const res1 = await pa.tickLogicalClock(logicalNow, {
        beforeProactive: () => {
          order.push('heartbeat');
        },
      });
      expect(res1.expiredEventCues).toBe(1);
      expect(order).toEqual([`expire:${logicalNow}`, 'heartbeat', `proactive:${logicalNow}`]);

      // Offline eval mode: runBackground=true, runProactive=true.
      order.length = 0;
      await pa.tickLogicalClock(logicalNow + 1000, { runBackground: true });
      expect(order).toEqual([
        `expire:${logicalNow + 1000}`,
        'background',
        `proactive:${logicalNow + 1000}`,
        'background',
      ]);

      // Explicit runProactive=false skips proactive tick.
      order.length = 0;
      await pa.tickLogicalClock(logicalNow + 2000, { runProactive: false, runBackground: true });
      expect(order).toEqual([`expire:${logicalNow + 2000}`, 'background']);

      expireSpy.mockRestore();
      bgSpy.mockRestore();
      proactiveSpy.mockRestore();

      // Split stopWatchers followed by stop() is idempotent.
      await pa.stopWatchers();
      await pa.stop();
    } finally {
      eventInbox.close();
      inbox.close();
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
