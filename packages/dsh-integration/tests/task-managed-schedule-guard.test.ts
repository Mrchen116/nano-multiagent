import { describe, expect, it, vi } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import * as cronFeature from '../src/features/cron.js';
import { taskGraphParameters } from '../src/features/task-graph-schema.js';

describe('DSH integration task-managed schedule schema and schedule_edit guard', () => {
  it('documents wait.schedule in taskGraphParameters', () => {
    const props = (taskGraphParameters as { properties?: Record<string, { description?: string }> }).properties ?? {};
    expect(props.wait?.description).toContain('wait.schedule');
    expect(props.wait?.description).toContain('never call schedule_edit on a task-managed schedule');
  });

  it('guards schedule_edit update and delete via schedule.guard while allowing standalone schedules', async () => {
    const registered = new Map<string, { description: string; execute: (args: unknown, exec: unknown) => Promise<unknown> }>();
    const nanoProductCalls: Array<{ method: string; args: unknown }> = [];
    const clockEdit = vi.fn(async () => ({ id: 'standalone_1', status: 'active' }));

    const ctx = new Context();
    ctx.provide('tools', {
      register(def: { name: string; description: string; execute: (args: unknown, exec: unknown) => Promise<unknown> }) {
        registered.set(def.name, def);
      },
      get: (name: string) => registered.get(name),
    });
    ctx.provide('systemPrompt', {
      section: () => {},
      getSectionOrder: () => 0,
    });
    ctx.provide('nanoProduct', {
      call: async (method: string, args: unknown) => {
        nanoProductCalls.push({ method, args });
        if (method === 'schedule.guard' && (args as { id?: string }).id === 'managed_1') {
          return {
            allowed: false,
            code: 'task_managed_schedule',
            graph_id: 'tg_99',
            node_id: 'n1',
            message: 'Schedule managed_1 is managed by task tg_99/n1. Use task_graph instead.',
          };
        }
        if (method === 'schedule.delete') {
          return { id: (args as { id: string }).id, deleted: true };
        }
        return { allowed: true };
      },
    });
    ctx.provide('nanoCronClock', {
      enabled: true,
      now: () => Date.now(),
      createSchedule: vi.fn(),
      listSchedules: vi.fn(),
      viewSchedule: vi.fn(),
      editSchedule: clockEdit,
    });

    const ownerCtx = ctx.isolate('nanoScheduleOwner', cronFeature.scheduleOwnerRealm('a1'));
    ownerCtx.provide('nanoScheduleOwner', { mode: 'logical' });
    const fiber = ctx.plugin(cronFeature, { agentId: 'a1' });
    await new Promise(resolve => setImmediate(resolve));

    try {
      const editTool = registered.get('schedule_edit');
      expect(editTool).toBeDefined();
      expect(editTool!.description).toContain('task_graph');

      const fakeExec = { agent: { options: {}, session: { id: 'root-s1', header: { origin: 'user' } } }, signal: new AbortController().signal };

      // Managed schedule update rejected without calling clockEdit
      const updateRes = await editTool!.execute({ id: 'managed_1', action: 'update', title: 'New' }, fakeExec);
      expect(updateRes).toMatchObject({
        id: 'managed_1',
        code: 'task_managed_schedule',
        graph_id: 'tg_99',
        node_id: 'n1',
      });
      expect(clockEdit).not.toHaveBeenCalled();

      // Managed schedule delete rejected without calling schedule.delete
      const deleteRes = await editTool!.execute({ id: 'managed_1', action: 'delete' }, fakeExec);
      expect(deleteRes).toMatchObject({
        id: 'managed_1',
        code: 'task_managed_schedule',
        graph_id: 'tg_99',
        node_id: 'n1',
      });
      expect(nanoProductCalls.some(c => c.method === 'schedule.delete')).toBe(false);

      // Standalone schedule update & delete pass through cleanly
      const okUpdate = await editTool!.execute({ id: 'standalone_1', action: 'update', title: 'OK' }, fakeExec);
      expect(okUpdate).toMatchObject({ id: 'standalone_1', status: 'active' });
      expect(clockEdit).toHaveBeenCalledTimes(1);

      const okDelete = await editTool!.execute({ id: 'standalone_1', action: 'delete' }, fakeExec);
      expect(okDelete).toEqual({ id: 'standalone_1', deleted: true });
    } finally {
      await fiber.dispose();
    }
  });
});
