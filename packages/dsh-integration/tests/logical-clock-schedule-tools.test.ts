import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { nativeRuntimeHome } from './helpers/native-runtime-home.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';
import { submitOwnerText } from './helpers/native-session.js';
import type { RuntimeClient } from '../lib/client.js';

const ALL_SCHEDULE_TOOLS = [
  'schedule_create',
  'schedule_delete',
  'schedule_history',
  'schedule_list',
  'schedule_run',
  'schedule_update',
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
    if (payload.method === 'schedule.delete') {
      return client.rpc.request('schedule.command', {
        agentId: payload.agentId, sessionId: payload.sessionId, action: 'delete', args: { id: String(payload.args.id) },
      });
    }
    if (payload.method === 'schedule.history') {
      return client.rpc.request('schedule.command', {
        agentId: payload.agentId, sessionId: payload.sessionId, action: 'history', args: { id: String(payload.args.id) },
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
  it('keeps all 6 schedule_* tools registered without tool-removal across past-wall-clock create, update, delete, and clock advance', async () => {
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
  let listRecords = [];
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
        arguments: JSON.stringify({ title: 'Clinic portal check', prompt: 'Check clinic portal.', at: '2026-06-01T09:00:00+08:00' }) } };
      yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'sc-2', name: 'schedule_create',
        arguments: JSON.stringify({ title: 'Daily asthma meds', prompt: 'Take asthma meds.', cron: { expression: '0 11,21 * * *', time_zone: 'Asia/Shanghai' } }) } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    if (step === 2) {
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'sc-3', name: 'schedule_create',
        arguments: JSON.stringify({ title: 'Temp errand reminder', prompt: 'Temporary errand.', after_seconds: 5400 }) } };
      yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'sl-1', name: 'schedule_list', arguments: '{}' } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    if (step === 3) {
      listRecords = parseTool(o.messages, 'sl-1');
      const clinic = listRecords.find(r => r.title === 'Clinic portal check');
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'su-1', name: 'schedule_update',
        arguments: JSON.stringify({ id: clinic.id, expected: clinic, title: 'Clinic portal check (09:15)', change: { kind: 'at', at: '2026-06-01T09:15:00+08:00' } }) } };
      yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'sc-rrule', name: 'schedule_create',
        arguments: JSON.stringify({ title: 'Unsupported rrule', prompt: 'Test rrule', rrule: 'DTSTART:20260602T090000Z\\nRRULE:FREQ=DAILY;COUNT=2' }) } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    if (step === 4) {
      const temp = parseTool(o.messages, 'sc-3');
      const clinic = listRecords.find(r => r.title === 'Clinic portal check');
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'sd-1', name: 'schedule_delete', arguments: JSON.stringify({ id: temp.id }) } };
      yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'sh-missing', name: 'schedule_history', arguments: JSON.stringify({ id: 'missing-schedule' }) } };
      yield { type: 'block-end', index: 2, block: { type: 'tool-call', id: 'su-conflict', name: 'schedule_update',
        arguments: JSON.stringify({ id: clinic.id, expected: clinic, title: 'Stale title should conflict' }) } };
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
        agentId: 'pa', sessionId: binding.sessionId, action: 'list',
      }) as { id: string; title: string; scheduledAt: string; kind: string }[];
      expect(activeBeforeAdvance).toHaveLength(2);
      const clinic = activeBeforeAdvance.find(item => item.title === 'Clinic portal check (09:15)')!;
      const meds = activeBeforeAdvance.find(item => item.title === 'Daily asthma meds')!;
      expect(clinic.scheduledAt).toBe(new Date('2026-06-01T09:15:00+08:00').toISOString());
      expect(meds.scheduledAt).toBe(new Date('2026-06-01T11:00:00+08:00').toISOString());

      expect(await client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'history', args: { id: 'missing-schedule' },
      })).toEqual({ id: 'missing-schedule', code: 'schedule_not_found' });

      // Advance past 09:15 -> updated clinic reminder fires; deleted 09:30 does not.
      const at0920 = Date.parse('2026-06-01T09:20:00+08:00');
      await client.rpc.request('runtime.clock.advance', { nowMs: at0920, settle: true });
      const clinicHistory = await client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'history', args: { id: clinic.id },
      }) as { records: { deliveredAt: string }[] };
      expect(clinicHistory.records).toHaveLength(1);
      expect(clinicHistory.records[0]?.deliveredAt).toBe(new Date(at0920).toISOString());

      // Advance past 11:00 -> recurring cron fires and rolls forward to 21:00.
      const at1105 = Date.parse('2026-06-01T11:05:00+08:00');
      await client.rpc.request('runtime.clock.advance', { nowMs: at1105, settle: true });
      expect(await client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'list',
      })).toEqual([expect.objectContaining({ id: meds.id, scheduledAt: new Date('2026-06-01T21:00:00+08:00').toISOString() })]);

      const rawCalls = (await readFile(join(home, 'llm-calls.jsonl'), 'utf8'))
        .trim().split('\n').map(line => JSON.parse(line) as RecordedLlmCall);
      assertNoScheduleToolChurn(rawCalls, binding.sessionId);

      const toolTexts = (rawCalls.at(-1)?.messages ?? [])
        .filter(msg => msg.role === 'tool')
        .flatMap(msg => (msg.content ?? []) as { text?: string }[])
        .map(block => block.text ?? '').join('\n');
      expect(toolTexts).toContain('"code":"invalid_rule"');
      expect(toolTexts).toContain('"code":"schedule_not_found"');
      expect(toolTexts).toContain('"code":"schedule_conflict"');

      // Ended schedule rejects metadata-only update and reactivates when given a replacement timing.
      expect(await client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'update',
        args: { id: clinic.id, expected: clinic, title: 'Should fail on ended' },
      })).toEqual({ id: clinic.id, updated: false, code: 'schedule_ended' });
      expect(await client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'update',
        args: { id: clinic.id, expected: clinic, change: { kind: 'at', at: '2026-06-01T15:00:00+08:00' } },
      })).toMatchObject({
        id: clinic.id, updated: true, record: { scheduledAt: new Date('2026-06-01T15:00:00+08:00').toISOString() },
      });
      expect(await client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'delete', args: { id: clinic.id },
      })).toEqual({ id: clinic.id, deleted: true });

      // Disabling cron_scheduling unmounts schedule_* tools; re-enabling restores all 6.
      await client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'delete', args: { id: meds.id },
      });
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
      // While schedule owner is unmounted, logical-clock CRUD RPCs must reject symmetrically with wall-clock withSchedule.
      await expect(client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'create',
        args: { title: 'Blocked while disabled', prompt: 'Should fail', after_seconds: 60 },
      })).rejects.toThrow('Schedule service is unavailable');
      await expect(client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'list',
      })).rejects.toThrow('Schedule service is unavailable');
      await expect(client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'update',
        args: { id: meds.id, expected: meds, title: 'Blocked update' },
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

      // Updating an active recurring schedule with the exact same timing rule must preserve its committed scheduledAt.
      const recurring = await client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'create',
        args: { title: 'Hourly check', prompt: 'Check status', every_seconds: 3600 },
      }) as { id: string; scheduledAt: string };
      await client.rpc.request('runtime.clock.advance', { nowMs: at1105 + 15 * 60_000, settle: true });
      const renamed = await client.rpc.request('schedule.command', {
        agentId: 'pa', sessionId: binding.sessionId, action: 'update',
        args: { id: recurring.id, expected: recurring, title: 'Hourly check renamed', change: { kind: 'every', every_seconds: 3600 } },
      }) as { updated: boolean; record: { scheduledAt: string } };
      expect(renamed).toMatchObject({ updated: true, record: { scheduledAt: recurring.scheduledAt } });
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
        arguments: JSON.stringify({ title: 'First future', prompt: 'One', at: '2027-06-01T09:00:00+08:00' }) } };
      yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'f-2', name: 'schedule_create',
        arguments: JSON.stringify({ title: 'Second future', prompt: 'Two', at: '2027-06-01T10:00:00+08:00' }) } };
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
      const items = JSON.parse((listMsg?.content || []).filter(b => b.type === 'text' && !b.contextItemId).map(b => b.text).join(''));
      const first = items.find(i => i.title === 'First future');
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'f-4', name: 'schedule_update',
        arguments: JSON.stringify({ id: first.id, expected: first, change: { kind: 'at', at: '2027-06-01T09:30:00+08:00' } }) } };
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
