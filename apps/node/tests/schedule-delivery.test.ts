import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { HostScheduler } from '@nano/cli-runtime';
import { NodeStore, SingleThread } from '@nano/personal-assistant';
import type { AgentConfiguration, RuntimePort } from '@nano/product-contracts';
import { deliverScheduledReminder } from '../src/schedule-delivery.js';

const start = Date.parse('2026-07-01T08:00:00Z');
const due = start + 3_600_000;
const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

function setup(mode: AgentConfiguration['mode'] = 'single_thread') {
  const home = mkdtempSync(join(tmpdir(), 'nano-schedule-'));
  const agent: AgentConfiguration = { agentId: 'a', workspace: home, mode, revision: '1', provider: 'p', model: 'm' };
  const store = new NodeStore(':memory:', 'owner');
  const bind = (sessionId: string, conversationId: string, agentId = 'a') =>
    store.bind({ sessionId, conversationId, agentId, ownerId: 'owner', cwd: home, revision: '1' });
  store.markCanonical(bind('dm', 'owner-chat'));
  const group = bind('group', 'project-chat');
  const submit = vi.fn(async (_input: unknown): Promise<unknown> => ({ accepted: true, pending: true, durable: true }));
  const lookup = vi.fn(async (_input: unknown) => ({ accepted: true, pending: true }));
  const ensure = vi.fn(async () => ({}));
  const runtime: RuntimePort = {
    onNotification: () => () => {},
    request: vi.fn((method, input) => method === 'session.submit' ? submit(input) : method === 'session.lookup' ? lookup(input) : ensure()) as RuntimePort['request'],
  };
  const single = new SingleThread({
    agents: [agent], store, ownerId: 'owner', nodeId: 'node', runtime,
    relay: { request: async () => { throw Error('unexpected relay'); } },
    onError: error => { throw error; }, image: async () => '',
  });
  const global = { heartbeatBinding: async () => store.bindingFor('a', 'global:a') ?? bind('current', 'global:a') };
  const scheduler = new HostScheduler({
    resolveAgentHome: () => home, listAgentIds: () => ['a'],
    deliver: (payload, attempt) => deliverScheduledReminder(payload, { attempt, agent, store, single, global, runtime, available: () => true }),
  });
  scheduler.useClock(() => start);
  cleanup.push(() => { scheduler.stop(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const create = (sessionId = 'group') => scheduler.create('a', sessionId, {
    title: 'Follow up', prompt: 'Check the report', rrule: 'DTSTART:20260701T090000Z\nRRULE:FREQ=DAILY;COUNT=1',
  });
  return { store, group, scheduler, create, submit, lookup, ensure, bind };
}

it.each([false, true])('delivers to the creating group instead of the canonical DM (reset=%s)', async reset => {
  const { create, store, group, scheduler, submit } = setup();
  await create();
  if (reset) store.reset(group, { ...group, sessionId: 'new-session' }, 'new');
  expect(await scheduler.tickDue(due)).toBe(1);
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'group', source: expect.objectContaining({ channel: 'schedule' }) }));
  expect(store.canonical('a')?.sessionId).toBe('dm');
});

it('routes CLI system schedule events to the original chat without treating them as human input', async () => {
  const { create, store, scheduler, submit } = setup();
  await create();
  expect(await scheduler.tickDue(due)).toBe(1);
  const input = submit.mock.calls[0]![0] as { inputId: string; source: object; content: unknown[] };
  store.recordEvents('group', [{ type: 'user/message', seq: 1, time: due,
    data: { id: input.inputId, source: input.source, content: input.content } }]);
  expect(store.inputs('group')).toMatchObject([{ input: {
    conversation_id: 'project-chat', metadata: { origin: 'schedule' }, message: { sender_type: 'system' },
  } }]);
  expect(store.inputs('dm')).toEqual([]);
});

it('retains a rejected occurrence and retries the same input once admitted', async () => {
  const { create, submit, scheduler } = setup();
  const task = await create('dm');
  submit.mockResolvedValueOnce({ accepted: false, busy: true });
  expect(await scheduler.tickDue(due)).toBe(0);
  expect(scheduler.history('a', 'dm', task.id)).toMatchObject({ records: [] });
  expect(await scheduler.tickDue(due + 1)).toBe(1);
  expect(submit.mock.calls[0]).toEqual(submit.mock.calls[1]);
  expect(await scheduler.tickDue(due + 2)).toBe(0);
});

it('does not submit missing, foreign, or concurrently retired sessions', async () => {
  const { create, submit, scheduler, store, ensure, bind } = setup();
  bind('foreign', 'other', 'b');
  await create('missing');
  await create('foreign');
  await create();
  ensure.mockImplementationOnce(async () => { store.rotateAgentSessions('a', '2'); return {}; });
  expect(await scheduler.tickDue(due)).toBe(0);
  expect(submit).not.toHaveBeenCalled();
  expect(ensure).toHaveBeenCalledTimes(1);
});

it('uses the active Global root after a runtime switch', async () => {
  const { create, submit, scheduler } = setup('global');
  await create('old');
  expect(await scheduler.tickDue(due)).toBe(1);
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'current' }));
});

it('reconciles a lost ACK against the previous session after restart and rebinding', async () => {
  const { create, bind, scheduler, submit, lookup } = setup();
  const task = await create();
  submit.mockRejectedValueOnce(Error('ACK lost'));
  expect(await scheduler.tickDue(due)).toBe(0);
  scheduler.stop();
  bind('replacement', 'replacement-chat');
  scheduler.rebindAgentSessions('a', 'replacement', 'group');
  lookup.mockRejectedValueOnce(Error('old runtime offline')).mockResolvedValueOnce({ accepted: false, pending: false });
  expect(await scheduler.tickDue(due + 1)).toBe(0);
  expect(await scheduler.tickDue(due + 2)).toBe(0);
  expect(await scheduler.tickDue(due + 3)).toBe(1);
  expect(submit).toHaveBeenCalledTimes(1);
  expect(lookup).toHaveBeenCalledWith({ sessionId: 'group', inputId: `schedule:${task.id}:${due}` });
  expect(scheduler.evidence('a', 'replacement')).toMatchObject([{ scheduleId: task.id }]);
  expect(await scheduler.tickDue(due + 4)).toBe(0);
});

it('allows a new target after an explicit refusal', async () => {
  const { create, bind, scheduler, submit, lookup } = setup();
  await create();
  submit.mockResolvedValueOnce({ accepted: false, busy: true });
  expect(await scheduler.tickDue(due)).toBe(0);
  bind('replacement', 'replacement-chat');
  scheduler.rebindAgentSessions('a', 'replacement', 'group');
  expect(await scheduler.tickDue(due + 1)).toBe(1);
  expect(submit.mock.calls[1]?.[0]).toMatchObject({ sessionId: 'replacement' });
  expect(lookup).not.toHaveBeenCalled();
});

it('keeps an earlier unknown admission pinned across a busy retry and a Global root change', async () => {
  const { create, scheduler, submit, lookup, store } = setup('global');
  await create('old');
  submit.mockRejectedValueOnce(Error('lost')).mockResolvedValueOnce({ accepted: false, busy: true });
  expect(await scheduler.tickDue(due)).toBe(0);
  expect(await scheduler.tickDue(due + 1)).toBe(0);
  const root = store.bindingFor('a', 'global:a')!;
  store.reset(root, { ...root, sessionId: 'new-root' }, 'new');
  scheduler.rebindAgentSessions('a', 'new-root');
  expect(await scheduler.tickDue(due + 2)).toBe(1);
  expect(submit).toHaveBeenCalledTimes(2);
  expect(lookup).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'current' }));
});

it('advances a recurring schedule to the next recurrence when an unverified prior session never confirms', async () => {
  const { bind, scheduler, submit, lookup } = setup();
  const task = await scheduler.create('a', 'group', {
    title: 'Hourly', prompt: 'Ping', rrule: 'DTSTART:20260701T090000Z\nRRULE:FREQ=HOURLY',
  });
  submit.mockRejectedValueOnce(Error('ACK lost before admission'));
  expect(await scheduler.tickDue(due)).toBe(0);
  bind('replacement', 'replacement-chat');
  scheduler.rebindAgentSessions('a', 'replacement', 'group');
  lookup.mockResolvedValue({ accepted: false, pending: false });
  // Before the next recurrence, never replay the unverified 09:00 occurrence on replacement.
  expect(await scheduler.tickDue(due + 60_000)).toBe(0);
  expect(submit).toHaveBeenCalledTimes(1);
  // Once 10:00 arrives, abandon the unverified 09:00 attempt and deliver 10:00 on replacement.
  const nextDue = due + 3_600_000;
  expect(await scheduler.tickDue(nextDue)).toBe(1);
  expect(submit).toHaveBeenCalledTimes(2);
  expect(submit.mock.calls[1]?.[0]).toMatchObject({
    sessionId: 'replacement',
    inputId: `schedule:${task.id}:${nextDue}`,
  });
});

it('suppresses repeated -32004 missing-binding lookup errors across ticks while preserving recurrence recovery', async () => {
  const { bind, scheduler, submit, lookup } = setup();
  const task = await scheduler.create('a', 'group', {
    title: 'Hourly', prompt: 'Ping', rrule: 'DTSTART:20260701T090000Z\nRRULE:FREQ=HOURLY',
  });
  submit.mockRejectedValueOnce(Error('ACK lost before admission'));
  expect(await scheduler.tickDue(due)).toBe(0);
  bind('replacement', 'replacement-chat');
  scheduler.rebindAgentSessions('a', 'replacement', 'group');
  lookup.mockRejectedValue(Object.assign(new Error('Session has no trusted product binding'), { code: -32004 }));

  // Repeated ticks before next recurrence must not throw error storms or replay unconfirmed 09:00.
  await expect(scheduler.tickDue(due + 2_000)).resolves.toBe(0);
  await expect(scheduler.tickDue(due + 4_000)).resolves.toBe(0);
  expect(submit).toHaveBeenCalledTimes(1);

  // Next recurrence abandons unconfirmed 09:00 and delivers 10:00 cleanly.
  const nextDue = due + 3_600_000;
  await expect(scheduler.tickDue(nextDue)).resolves.toBe(1);
  expect(submit).toHaveBeenCalledTimes(2);
  expect(submit.mock.calls[1]?.[0]).toMatchObject({
    sessionId: 'replacement',
    inputId: `schedule:${task.id}:${nextDue}`,
  });
});
