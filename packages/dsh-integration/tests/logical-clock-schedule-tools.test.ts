import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { nativeRuntimeHome } from './helpers/native-runtime-home.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';
import { submitOwnerText } from './helpers/native-session.js';
import type { RuntimeClient } from '../lib/client.js';

const ALL_SCHEDULE_TOOLS = [
  'schedule_create',
  'schedule_edit',
  'schedule_list',
  'schedule_view',
] as const;

interface RecordedLlmCall {
  sessionId: string;
  tools: string[];
  system: string;
  messages: { role: string; source?: { kind?: string }; content?: unknown[] }[];
}

function wireProductScheduleCalls(client: RuntimeClient): void {
  client.rpc.handle('product.call', async (payload: {
    method: string; args: Record<string, unknown>; agentId: string; sessionId: string;
  }) => {
    if (payload.method === 'schedule.guard') {
      return { allowed: true };
    }
    if (payload.method === 'schedule.delete') {
      const args: { id: string; expectedUpdatedAt?: string | null } = { id: String(payload.args.id) };
      if (payload.args.expectedUpdatedAt !== undefined) {
        args.expectedUpdatedAt = payload.args.expectedUpdatedAt as string | null;
      }
      return client.rpc.request('schedule.command', {
        agentId: payload.agentId, sessionId: payload.sessionId, action: 'delete', args,
      });
    }
    throw new Error(`Unexpected product.call method: ${payload.method}`);
  });
}

async function waitTurn(client: RuntimeClient, sessionId: string, inputId: string): Promise<void> {
  await expect.poll(async () => (await client.rpc.request('session.lookup', {
    sessionId, inputId,
  }) as { terminal?: unknown }).terminal, { timeout: 10_000 }).toBeTruthy();
}

function assertNoScheduleToolChurn(calls: RecordedLlmCall[], sessionId: string): void {
  const sessionCalls = calls.filter(call => call.sessionId === sessionId);
  expect(sessionCalls.length).toBeGreaterThanOrEqual(4);
  for (const call of sessionCalls) {
    expect(call.tools.filter(name => name.startsWith('schedule_')).sort()).toEqual([...ALL_SCHEDULE_TOOLS]);
    const promptEnvelope = `${JSON.stringify(call.system ?? '')}\n${JSON.stringify(call.messages[0] ?? '')}`;
    expect(promptEnvelope).toContain('Only create or modify scheduled tasks');
    const serialized = JSON.stringify(call.messages);
    expect(serialized).not.toContain('"type":"tool-removal"');
    expect(serialized).not.toContain('"type":"tool-addition"');
    expect(serialized).not.toContain('unknown tool');
  }
}

describe('logical-clock schedule tool stability', () => {
  it('supports rrule CRUD, pause/resume, view with lastDelivery, conflict checks, and zero churn in logical clock mode', async () => {
    const { home, startClient, removeHome, installTestPlugin } = await nativeRuntimeHome('nano-logical-sched-past-');
    let client: RuntimeClient | undefined;
    const agent = {
      agentId: 'pa', workspace: home, revision: '1', provider: 'deepseek-official', model: 'deepseek-flash',
      features: { cron_scheduling: true },
    };
    const binding = { sessionId: 'root-session', agentId: 'pa', revision: '1', ownerId: 'owner', cwd: home };

    try {
      await installTestPlugin('logical-sched-probe', 'probe.mjs', `import { appendFileSync } from 'node:fs';
export const name = 'logical-sched-probe';
export const inject = ['llm'];
const parseTool = (msgs, callId) => {
  const msg = [...msgs].reverse().find(m => m.role === 'tool' && m.source?.callId === callId);
  return JSON.parse((msg?.content || []).filter(b => b.type === 'text' && !b.contextItemId).map(b => b.text).join(''));
};
export function apply(ctx) {
  let step = 0;
  let clinic = null;
  let temp = null;
  let meds = null;
  ctx.on('llm/stream', async function* (o) {
    appendFileSync(process.env.DSH_HOME + '/llm-calls.jsonl', JSON.stringify({
      sessionId: o.sessionId, tools: (o.tools || []).map(t => t.name).sort(), system: o.system, messages: o.messages,
    }) + '\\n');
    if (o.messages.at(-1)?.source?.kind === 'schedule') {
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Handled scheduled reminder.' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }
    step++;
    if (step === 1) {
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'sc-1', name: 'schedule_create',
        arguments: JSON.stringify({ title: 'Clinic portal check', prompt: 'Check clinic portal.', rrule: 'DTSTART;TZID=Asia/Shanghai:20260601T090000\\nRRULE:FREQ=DAILY;COUNT=1' }) } };
      yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'sc-2', name: 'schedule_create',
        arguments: JSON.stringify({ title: 'Daily asthma meds', prompt: 'Take asthma meds.', rrule: 'DTSTART;TZID=Asia/Shanghai:20260601T110000\\nRRULE:FREQ=HOURLY;INTERVAL=10' }) } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    if (step === 2) {
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'sc-3', name: 'schedule_create',
        arguments: JSON.stringify({ title: 'Temp errand reminder', prompt: 'Temporary errand.', rrule: 'DTSTART;TZID=Asia/Shanghai:20260601T093000\\nRRULE:FREQ=DAILY;COUNT=1' }) } };
      yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'sl-1', name: 'schedule_list', arguments: '{}' } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    if (step === 3) {
      const listPage = parseTool(o.messages, 'sl-1');
      clinic = listPage.items.find(r => r.title === 'Clinic portal check');
      meds = listPage.items.find(r => r.title === 'Daily asthma meds');
      temp = parseTool(o.messages, 'sc-3');
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'se-1', name: 'schedule_edit',
        arguments: JSON.stringify({
          id: clinic.id,
          action: 'update',
          expectedUpdatedAt: clinic.updatedAt,
          title: 'Clinic portal check (09:15)',
          rrule: 'DTSTART;TZID=Asia/Shanghai:20260601T091500\\nRRULE:FREQ=DAILY;COUNT=1',
        }) } };
      yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'sc-bad', name: 'schedule_create',
        arguments: JSON.stringify({ title: 'Invalid rule', prompt: 'Bad', rrule: 'NOT_AN_RRULE' }) } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    if (step === 4) {
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'sd-1', name: 'schedule_edit',
        arguments: JSON.stringify({ id: temp.id, action: 'delete', expectedUpdatedAt: temp.updatedAt }) } };
      yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'sv-missing', name: 'schedule_view',
        arguments: JSON.stringify({ id: 'missing-schedule' }) } };
      yield { type: 'block-end', index: 2, block: { type: 'tool-call', id: 'se-conflict', name: 'schedule_edit',
        arguments: JSON.stringify({ id: clinic.id, action: 'update', expectedUpdatedAt: clinic.updatedAt, title: 'Stale title should conflict' }) } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'All schedules managed.' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
}`);

      client = startClient();
      registerNoopTaskHosts(client);
      wireProductScheduleCalls(client);
      await client.rpc.request('initialize', {
        protocol: 1, initialLogicalNowMs: Date.parse('2026-06-01T08:00:00+08:00'), agents: [agent], bindings: [binding],
      });
      await client.rpc.request('session.ensure', binding);
      await submitOwnerText(client, binding.sessionId, 'turn-1', 'Set up my reminders for today.');
      await waitTurn(client, binding.sessionId, 'turn-1');

      // Wait briefly to confirm wall-clock timers never fire past-wall-clock logical schedules prematurely.
      await new Promise(resolve => setTimeout(resolve, 250));
      const activeBeforeAdvance = await client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'list', args: {},
      }) as { items: { id: string; title: string; scheduledAt: string; status: string; updatedAt?: string }[]; total: number };
      expect(activeBeforeAdvance.items).toHaveLength(2);
      const clinic = activeBeforeAdvance.items.find(item => item.title === 'Clinic portal check (09:15)')!;
      const meds = activeBeforeAdvance.items.find(item => item.title === 'Daily asthma meds')!;
      expect(clinic.scheduledAt).toBe(new Date('2026-06-01T09:15:00+08:00').toISOString());
      expect(meds.scheduledAt).toBe(new Date('2026-06-01T11:00:00+08:00').toISOString());

      // Advance past 09:15 -> updated clinic reminder fires; deleted 09:30 does not.
      const at0920 = Date.parse('2026-06-01T09:20:00+08:00');
      await client.rpc.request('runtime.clock.advance', { nowMs: at0920, settle: true });
      const clinicViewed = await client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'view', args: { id: clinic.id },
      }) as { status: string; lastDelivery?: { deliveredAt: string } };
      expect(clinicViewed.status).toBe('ended');
      expect(clinicViewed.lastDelivery).toMatchObject({ deliveredAt: new Date(at0920).toISOString() });

      // Reactivating ended one-shot without a future rrule fails with not_future; with future rrule succeeds.
      expect(await client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'edit',
        args: { id: clinic.id, action: 'update', active: true },
      })).toMatchObject({ code: 'not_future' });
      expect(await client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'edit',
        args: {
          id: clinic.id,
          action: 'update',
          active: true,
          rrule: 'DTSTART;TZID=Asia/Shanghai:20260601T150000\nRRULE:FREQ=DAILY;COUNT=1',
        },
      })).toMatchObject({
        id: clinic.id,
        status: 'active',
        scheduledAt: new Date('2026-06-01T15:00:00+08:00').toISOString(),
      });

      // Pause & resume meds: paused schedule does NOT fire when clock advances past 11:00; resuming computes next future occurrence.
      const pausedMeds = await client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'edit',
        args: { id: meds.id, action: 'update', active: false },
      }) as { status: string };
      expect(pausedMeds.status).toBe('paused');

      const at1105 = Date.parse('2026-06-01T11:05:00+08:00');
      await client.rpc.request('runtime.clock.advance', { nowMs: at1105, settle: true });
      const medsAfterPause = await client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'view', args: { id: meds.id },
      }) as { status: string; lastDelivery?: unknown };
      expect(medsAfterPause.status).toBe('paused');
      expect(medsAfterPause.lastDelivery).toBeUndefined();

      const resumedMeds = await client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'edit',
        args: { id: meds.id, action: 'update', active: true },
      }) as { status: string; scheduledAt: string };
      expect(resumedMeds).toMatchObject({
        status: 'active',
        scheduledAt: new Date('2026-06-01T21:00:00+08:00').toISOString(),
      });

      const rawCalls = (await readFile(join(home, 'llm-calls.jsonl'), 'utf8'))
        .trim().split('\n').map(line => JSON.parse(line) as RecordedLlmCall);
      assertNoScheduleToolChurn(rawCalls, binding.sessionId);

      const sessionCalls = rawCalls.filter(call => call.sessionId === binding.sessionId);
      const toolTexts = (sessionCalls.at(-1)?.messages ?? [])
        .filter(msg => msg.role === 'tool')
        .flatMap(msg => (msg.content ?? []) as { text?: string }[])
        .map(block => block.text ?? '').join('\n');
      expect(toolTexts).toContain('"code":"invalid_rule"');
      expect(toolTexts).toContain('"code":"schedule_not_found"');
      expect(toolTexts).toContain('"code":"schedule_conflict"');

      // Delete both active schedules, disable cron_scheduling -> logical-clock CRUD RPCs reject cleanly, re-enable restores all 4 tools.
      await client.rpc.request('schedule.command', { agentId: 'pa', sessionId: binding.sessionId, action: 'delete', args: { id: clinic.id } });
      await client.rpc.request('schedule.command', { agentId: 'pa', sessionId: binding.sessionId, action: 'delete', args: { id: meds.id } });
      const disabledConfig = {
        ...agent, revision: '2', toolAllowlist: ['read'],
        features: { intelligent_ui: false, task_graph: false, memory_curation: false, skill_creation: false, cron_scheduling: false, heartbeat: false },
      };
      expect(await client.rpc.request('configuration.prepare', {
        operationId: 'disable-cron', fingerprint: '2', config: disabledConfig,
      })).toMatchObject({ ready: true });
      expect(await client.rpc.request('configuration.apply', {
        ...disabledConfig, operationId: 'disable-cron', fingerprint: '2',
      })).toMatchObject({ effective: true });
      const capsDisabled = await client.rpc.request('session.capabilities', { sessionId: binding.sessionId }) as { tools: string[] };
      expect(capsDisabled.tools.filter(name => name.startsWith('schedule_'))).toEqual([]);
      await expect(client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'create',
        args: { title: 'Blocked', prompt: 'Blocked', rrule: 'DTSTART:20260602T090000Z\nRRULE:FREQ=DAILY;COUNT=1' },
      })).rejects.toThrow('Schedule service is unavailable');
      await expect(client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'list', args: {},
      })).rejects.toThrow('Schedule service is unavailable');
      await expect(client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'view', args: { id: meds.id },
      })).rejects.toThrow('Schedule service is unavailable');
      await expect(client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'edit', args: { id: meds.id, action: 'update', title: 'Blocked' },
      })).rejects.toThrow('Schedule service is unavailable');
      await expect(client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'delete', args: { id: meds.id },
      })).rejects.toThrow('Schedule service is unavailable');

      const reenabledConfig = {
        ...disabledConfig, revision: '3',
        features: { ...disabledConfig.features, cron_scheduling: true },
        toolAllowlist: ['read', ...ALL_SCHEDULE_TOOLS],
      };
      expect(await client.rpc.request('configuration.apply', reenabledConfig)).toMatchObject({ effective: true });
      const capsReenabled = await client.rpc.request('session.capabilities', { sessionId: binding.sessionId }) as { tools: string[] };
      expect(capsReenabled.tools.filter(name => name.startsWith('schedule_')).sort()).toEqual([...ALL_SCHEDULE_TOOLS]);
    } finally {
      await removeHome(client, 'shutdown');
    }
  }, 30_000);

  it('produces zero tool-removal/tool-addition churn across future-wall-clock logical schedule operations and clock advance', async () => {
    const { home, startClient, removeHome, installTestPlugin } = await nativeRuntimeHome('nano-logical-sched-future-');
    let client: RuntimeClient | undefined;
    const agent = {
      agentId: 'pa', workspace: home, revision: '1', provider: 'deepseek-official', model: 'deepseek-flash',
      features: { cron_scheduling: true },
    };
    const binding = { sessionId: 'root-session', agentId: 'pa', revision: '1', ownerId: 'owner', cwd: home };

    try {
      await installTestPlugin('logical-sched-future-probe', 'probe.mjs', `import { appendFileSync } from 'node:fs';
export const name = 'logical-sched-future-probe';
export const inject = ['llm'];
export function apply(ctx) {
  let step = 0;
  ctx.on('llm/stream', async function* (o) {
    appendFileSync(process.env.DSH_HOME + '/llm-calls.jsonl', JSON.stringify({
      sessionId: o.sessionId, tools: (o.tools || []).map(t => t.name).sort(), system: o.system, messages: o.messages,
    }) + '\\n');
    if (o.messages.at(-1)?.source?.kind === 'schedule') {
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Future schedule fired.' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }
    step++;
    if (step === 1) {
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'f-1', name: 'schedule_create',
        arguments: JSON.stringify({ title: 'First future', prompt: 'One', rrule: 'DTSTART;TZID=Asia/Shanghai:20270601T090000\\nRRULE:FREQ=DAILY;COUNT=1' }) } };
      yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'f-2', name: 'schedule_create',
        arguments: JSON.stringify({ title: 'Second future', prompt: 'Two', rrule: 'DTSTART;TZID=Asia/Shanghai:20270601T100000\\nRRULE:FREQ=DAILY;COUNT=1' }) } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    if (step === 2) {
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'f-3', name: 'schedule_list', arguments: '{}' } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    if (step === 3) {
      const listMsg = [...o.messages].reverse().find(m => m.role === 'tool' && m.source?.callId === 'f-3');
      const page = JSON.parse((listMsg?.content || []).filter(b => b.type === 'text' && !b.contextItemId).map(b => b.text).join(''));
      const first = page.items.find(i => i.title === 'First future');
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'f-4', name: 'schedule_edit',
        arguments: JSON.stringify({
          id: first.id,
          action: 'update',
          expectedUpdatedAt: first.updatedAt,
          rrule: 'DTSTART;TZID=Asia/Shanghai:20270601T093000\\nRRULE:FREQ=DAILY;COUNT=1',
        }) } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Done.' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
}`);

      client = startClient();
      registerNoopTaskHosts(client);
      wireProductScheduleCalls(client);
      await client.rpc.request('initialize', {
        protocol: 1, initialLogicalNowMs: Date.parse('2027-06-01T08:00:00+08:00'), agents: [agent], bindings: [binding],
      });
      await client.rpc.request('session.ensure', binding);
      await submitOwnerText(client, binding.sessionId, 'future-turn-1', 'Create two future reminders.');
      await waitTurn(client, binding.sessionId, 'future-turn-1');
      await client.rpc.request('runtime.clock.advance', { nowMs: Date.parse('2027-06-01T09:45:00+08:00'), settle: true });

      const rawCalls = (await readFile(join(home, 'llm-calls.jsonl'), 'utf8'))
        .trim().split('\n').map(line => JSON.parse(line) as RecordedLlmCall);
      assertNoScheduleToolChurn(rawCalls, binding.sessionId);
    } finally {
      await removeHome(client, 'shutdown');
    }
  }, 30_000);
});
