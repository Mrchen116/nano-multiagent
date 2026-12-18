import type { RuntimePort } from '@nano/product-contracts';
import type { ProductCall } from '../../src/global-agent.js';

export function createManagedScheduleHarness() {
  let seq = 0;
  const schedules = new Map<string, {
    id: string;
    sessionId: string;
    title: string;
    prompt: string;
    rrule: string;
    active: boolean;
    scheduledAt: string;
    scheduledAtLocal: string;
  }>();
  let failEditRollbackCode: string | undefined;

  const runtime: RuntimePort = {
    onNotification: () => () => {},
    request: async (method: string, params: unknown) => {
      if (method === 'session.observe' || method === 'session.work.root') return { durable: true, events: [], more: false };
      if (method === 'task.execution.changed') return { ok: true };
      if (method !== 'schedule.command') return {};
      const input = params as { agentId: string; sessionId: string; action: string; args?: Record<string, unknown> };
      const args = input.args ?? {};
      if (input.action === 'create') {
        seq += 1;
        const id = `sched_${seq}`;
        const record = {
          id,
          sessionId: input.sessionId,
          title: String(args.title ?? ''),
          prompt: String(args.prompt ?? ''),
          rrule: String(args.rrule ?? ''),
          active: true,
          scheduledAt: '2026-12-20T04:30:00.000Z',
          scheduledAtLocal: '2026-12-20 12:30 Asia/Shanghai',
        };
        schedules.set(id, record);
        return { ...record, status: 'active' };
      }
      if (input.action === 'view') {
        const rec = schedules.get(String(args.id ?? ''));
        if (!rec) return { id: String(args.id ?? ''), code: 'schedule_not_found' };
        return { ...rec, status: rec.active ? 'active' : 'paused' };
      }
      if (input.action === 'edit') {
        const rec = schedules.get(String(args.id ?? ''));
        if (!rec) return { id: String(args.id ?? ''), code: 'schedule_not_found' };
        if (failEditRollbackCode && String(args.rrule ?? '').includes('20261220T120000')) {
          return { id: rec.id, code: failEditRollbackCode, message: 'Original one-shot expired' };
        }
        if (typeof args.title === 'string') rec.title = args.title;
        if (typeof args.prompt === 'string') rec.prompt = args.prompt;
        if (typeof args.rrule === 'string') rec.rrule = args.rrule;
        if (typeof args.active === 'boolean') rec.active = args.active;
        rec.scheduledAt = '2026-12-20T05:00:00.000Z';
        rec.scheduledAtLocal = '2026-12-20 13:00 Asia/Shanghai';
        return { ...rec, status: rec.active ? 'active' : 'paused' };
      }
      if (input.action === 'delete') {
        const existed = schedules.delete(String(args.id ?? ''));
        return existed ? { id: String(args.id ?? ''), deleted: true } : { id: String(args.id ?? ''), deleted: false, code: 'schedule_not_found' };
      }
      return {};
    },
  };
  return {
    runtime,
    schedules,
    setRollbackEditFailure(code?: string) {
      failEditRollbackCode = code;
    },
  };
}

export function makeProductCall(overrides: Partial<ProductCall> & { method: ProductCall['method']; args: Record<string, unknown> }): ProductCall {
  return {
    operationId: `op-${Math.random().toString(16).slice(2, 8)}`,
    callId: `call-${Math.random().toString(16).slice(2, 8)}`,
    sessionId: 'sess-main',
    rootSessionId: 'sess-main',
    agentId: 'agent-1',
    ownerId: 'owner-1',
    ...overrides,
  };
}
