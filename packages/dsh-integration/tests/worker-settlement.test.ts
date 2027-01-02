import { afterEach, expect, it, vi } from 'vitest';
import { openCliWorker } from '../src/local-workers/drivers.js';
import { workerReportBridge } from '../src/local-workers/report-bridge.js';
import { createHarness } from './helpers/local-worker-harness.js';

vi.mock('../src/local-workers/drivers.js', () => ({ openCliWorker: vi.fn() }));
vi.mock('../src/local-workers/report-bridge.js', () => ({
  workerReportBridge: vi.fn(async (_report, _computer, _plugins, thread) => ({
    thread: thread ? {} : undefined, close: async () => {},
  })),
}));

let h: ReturnType<typeof createHarness>;
afterEach(async () => {
  await h.dispose();
  vi.clearAllMocks();
});

async function launch(thread = false, assignment = 'inspect', approvePlugin?: () => Promise<{ allow: boolean; reason: string }>) {
  h = createHarness({ approvePlugin });
  if (approvePlugin) h.setExportedTools([{ name: 'check', description: 'check', parameters: { type: 'object' } }]);
  const { workerId, delegatedThreadTarget } = await h.manager.start(
    h.rootA, 'codex', 'review', assignment, h.exec('dispatch'), undefined, thread ? 'c:m' : undefined,
  );
  const opts = h.clis[0]!.options;
  const [report, , plugins] = vi.mocked(workerReportBridge).mock.calls[0]!;
  await opts.onDetail('start', { turnId: 'one', fact: { type: 'turn_started', payload: {
    origin: 'background_task', trigger: { kind: 'background_task' },
  } } });
  return {
    workerId, delegatedThreadTarget, opts, report, plugins,
    entries: async () => (await h.manager.getCliHistory(workerId))!.entries,
    summary: () => h.manager.inspector.summary(h.rootA, workerId),
  };
}

it('upgrades an identical report in place and publishes its settlement once', async () => {
  const { workerId, report, opts, summary, entries } = await launch();
  await report('r', 'result');
  const before = await summary();
  expect(before.result_available).toBe(false);
  await opts.onEnd('id', 'completed', 'result');
  expect(await summary()).toMatchObject({ result_available: true, result_item_id: 'cli:2' });
  expect(await entries()).toHaveLength(2);
  expect(await h.manager.inspector.read(h.rootA, {
    workerId, view: 'activity', sinceCursor: before.activity_cursor,
  })).toMatchObject({ items: [{ item_id: 'cli:2', via: 'report' }] });
});

it('redacts complete input, report, messages and errors before applying the storage budget', async () => {
  const long = 'a'.repeat(15946) + '\n-----BEGIN PRIVATE KEY-----\nSENSITIVE' + 'x'.repeat(80) +
    '\n-----END PRIVATE KEY-----\n' + 'b'.repeat(130);
  const { workerId, report, opts, entries } = await launch(false, long);
  await report('r', long);
  for (const role of ['system', 'assistant'] as const) {
    await opts.onDetail(role, { turnId: 'one', fact: {
      type: 'message', payload: { role, text: long, message_id: role },
    } });
  }
  await opts.onEnd('id', 'failed', long);
  const stored = await entries();
  expect(stored).toHaveLength(5);
  expect(stored.some(e => e.text.includes('SENSITIVE'))).toBe(false);
  for (const e of stored) {
    expect(e.text.length).toBeLessThanOrEqual(16000);
    expect([e.redacted, e.storageTruncated]).toEqual([true, true]);
    expect(await h.manager.inspector.read(h.rootA, { workerId, itemId: 'cli:' + e.seq }))
      .toMatchObject({ storage_truncated: true, redacted: true });
  }
});

it('exposes a pending plugin decision only until denial', async () => {
  const approval = Promise.withResolvers<{ allow: boolean; reason: string }>();
  const { plugins, summary } = await launch(false, 'inspect', () => approval.promise);
  const call = plugins!.callTool('check', {}, new AbortController().signal).catch(e => String(e));
  const waiting = await summary();
  approval.resolve({ allow: false, reason: 'denied' });
  expect(await call).toContain('denied');
  expect(waiting.work_state).toBe('waiting_for_approval');
  expect((await summary()).work_state).toBe('working');
});

it.each(['failed', 'interrupted'] as const)('retains delegated %s without a turn_end detail', async state => {
  const { opts, summary } = await launch(true);
  await opts.onEnd('id', state, 'detached');
  expect(await summary()).toMatchObject({
    work_state: state, latest_error: 'detached', latest_error_item_id: 'cli:2', latest_error_turn_id: 'one',
  });
});

it('records a delegated final result even without an assistant detail', async () => {
  const { opts, summary } = await launch(true);
  await opts.onEnd('id', 'completed', 'full response');
  expect(await summary()).toMatchObject({ result_available: true, latest_report: 'full response' });
});

it('keeps a launch failure available without exposing credentials', async () => {
  h = createHarness();
  vi.mocked(openCliWorker).mockRejectedValueOnce(new Error('launch: Bearer abcdefghijklmnopqrstuvwxyz'));
  await expect(h.manager.start(h.rootA, 'codex', 'review', 'inspect', h.exec('start'))).rejects.toThrow(/launch/);
  const id = [...h.domain.get('workers')!.keys()][0]!;
  expect(await h.manager.inspector.summary(h.rootA, id)).toMatchObject({
    latest_error: 'launch: Bearer [REDACTED]', latest_error_item_id: expect.any(String),
  });
});

it.each([true, false])('associates send failures with the rejected input, thread=%s', async thread => {
  const { workerId, delegatedThreadTarget, summary, entries } = await launch(thread);
  const cli = await vi.mocked(openCliWorker).mock.results[0]!.value;
  vi.spyOn(cli, 'send').mockRejectedValueOnce(new Error('cannot enqueue'));
  if (thread) {
    expect(await h.manager.deliverThreadMessage(h.rootA, workerId, delegatedThreadTarget!, 'm2', 'user_message', 'new task'))
      .toMatchObject({ delivered: false });
  } else {
    await expect(h.manager.control(h.rootA, workerId, 'send', 'new task', h.exec('next').signal, 'next'))
      .rejects.toThrow(/cannot enqueue/);
  }
  expect(await summary()).toMatchObject({
    latest_error: 'cannot enqueue', latest_error_item_id: 'cli:3', current_assignment: { item_id: 'cli:2' },
  });
  expect((await entries()).at(-1)?.turnId).not.toBe('one');
});

it('does not duplicate a detailed turn failure when the thread terminates', async () => {
  const { opts, entries } = await launch(true);
  await opts.onDetail('error', { turnId: 'one', fact: {
    type: 'turn_end', payload: { status: 'failed', error: { message: 'detached' } },
  } });
  await opts.onEnd('id', 'failed', 'detached');
  expect((await entries()).filter(item => item.status === 'error')).toHaveLength(1);
});

it('clears the interrupted process turn before resuming its session', async () => {
  const { workerId, entries } = await launch();
  const send = (action: 'send' | 'stop', id: string) =>
    h.manager.control(h.rootA, workerId, action, 'new assignment', h.exec(id).signal, id);
  await send('stop', 'stop');
  await send('send', 'next');
  expect((await entries()).at(-1)?.previousTurn).toBeUndefined();
});
