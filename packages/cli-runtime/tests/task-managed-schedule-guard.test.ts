import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { HostMcpGateway } from '../src/mcp/host-gateway.js';
import { taskGraphArgumentError } from '../src/mcp/task-graph-schema.js';
import { buildCliMainSystemPrompt } from '../src/runtime/prompt-builder.js';
import { SecretRedactionCore } from '../src/credentials/redaction-core.js';

describe('CLI runtime task-managed schedule schema, 5-action schedule_edit guard, and prompt', () => {
  it('validates wait.schedule in taskGraphArgumentError including mutual exclusions', () => {
    expect(taskGraphArgumentError({
      action: 'create',
      target: 'chat-1',
      request_key: 'rk-1',
      title: 'Timed follow-up',
      status: 'waiting',
      wait: { kind: 'scheduled', reason: 'Follow up', schedule: { at: '2026-12-20T12:00:00+08:00' } },
    }, 'global')).toBeUndefined();

    expect(taskGraphArgumentError({
      action: 'apply',
      graph_id: 'tg_1',
      base_revision: 1,
      request_key: 'rk-2',
      change_note: 'Cancel timer',
      operations: [{
        op: 'update_task',
        node_id: 'n1',
        patch: { status: 'waiting', wait: { reason: 'Wait without timer', schedule: null } },
      }],
    }, 'global')).toBeUndefined();

    // Both at and rrule rejected
    expect(taskGraphArgumentError({
      action: 'create',
      target: 'chat-1',
      request_key: 'rk-3',
      title: 'Bad',
      status: 'waiting',
      wait: { reason: 'Bad', schedule: { at: '2026-12-20T12:00:00Z', rrule: 'DTSTART:20261220T120000Z\nRRULE:FREQ=DAILY;COUNT=1' } },
    }, 'global')).toBeTruthy();

    // Both wait.schedule and wait.schedule_id rejected
    expect(taskGraphArgumentError({
      action: 'create',
      target: 'chat-1',
      request_key: 'rk-4',
      title: 'Bad2',
      status: 'waiting',
      wait: { reason: 'Bad', schedule_id: 'sched_1', schedule: { at: '2026-12-20T12:00:00Z' } },
    }, 'global')).toBeTruthy();
  });

  it('blocks all 5 schedule_edit actions on task-managed schedules with isError=true while allowing standalone schedules', async () => {
    const schedulerEdit = vi.fn(async () => ({ id: 'standalone_1', status: 'active' }));
    const onProductCall = vi.fn(async (method: string, args: Record<string, unknown>) => {
      if (method === 'schedule.guard' && args.id === 'managed_1') {
        return {
          allowed: false,
          code: 'task_managed_schedule',
          graph_id: 'tg_123',
          node_id: 'n1',
          message: 'Schedule managed_1 is managed by task tg_123/n1. Use task_graph instead.',
        };
      }
      return { allowed: true };
    });

    const activeTurn = {
      turnId: 'turn-1',
      source: { kind: 'nano-human' as const, actorId: 'u1', channel: 'web', messageId: 'm1' },
      authorizedRequestRefs: new Set(['m1']),
    };
    const gateway = new HostMcpGateway({
      agentId: 'a1',
      sessionId: 's1',
      mode: 'global',
      workspace: '/tmp',
      enabledTools: ['task_graph', 'schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit'],
      isToolAllowed: () => true,
      redaction: new SecretRedactionCore([]),
      getActiveTurn: () => activeTurn,
      onProductCall,
      scheduler: {
        create: vi.fn(),
        list: vi.fn(),
        view: vi.fn(),
        edit: schedulerEdit,
      } as unknown as ConstructorParameters<typeof HostMcpGateway>[0]['scheduler'],
    });

    const controller = new AbortController();
    for (const action of ['update', 'delete', 'pause', 'resume', 'trigger'] as const) {
      const res = await gateway.dispatchToolCall('schedule_edit', { id: 'managed_1', action }, `call-${action}`, controller.signal);
      expect(res.isError).toBe(true);
      const text = String((res.content[0] as { text?: string }).text ?? '');
      expect(text).toContain('task_managed_schedule');
      expect(text).toContain('tg_123');
    }
    expect(schedulerEdit).not.toHaveBeenCalled();

    // Standalone schedule passes through cleanly
    const okRes = await gateway.dispatchToolCall('schedule_edit', { id: 'standalone_1', action: 'pause' }, 'call-ok', controller.signal);
    expect(okRes.isError).toBeUndefined();
    expect(schedulerEdit).toHaveBeenCalledTimes(1);
  });

  it('includes wait.schedule single-entry guidance in CLI system prompt when task_graph is enabled', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-cli-prompt-'));
    try {
      const { prompt } = await buildCliMainSystemPrompt({
        agentHome: dir,
        workspace: dir,
        mode: 'global',
        enabledTools: ['inbox', 'send_message', 'task_graph', 'schedule_create', 'schedule_edit'],
        config: {
          agentId: 'a1',
          mode: 'global',
          workspace: dir,
          revision: '1',
          provider: 'p',
          model: 'm',
        },
        skills: [],
      });
      expect(prompt).toContain('wait.schedule');
      expect(prompt).toContain('never call schedule_edit on a task-managed schedule');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
