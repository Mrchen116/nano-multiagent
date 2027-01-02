import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { expect, it } from 'vitest';
import { WorkerInspector } from '../src/local-workers/inspector.js';

it.each([
  ['Direct result', 'Direct result', 'dsh:4'],
  ['Direct result', 'Done.', 'dsh:4'],
  ['Checking logs', 'Disk full at 14:22', 'dsh:5'],
])('separates direct report %s from closing answer %s', async (report, closing, resultId) => {
  const events: unknown[] = [];
  const root = { id: 'r', session: { header: {} } } as unknown as Agent;
  const ctx = { sessions: { get: () => ({ snapshotEvents: () => events, inheritedEventCount: 0 }) } } as unknown as Context;
  const inspector = new WorkerInspector(ctx, {
    getRecord: async (rootId, workerId) => ({ workerId, rootId, state: 'completed', runtime: 'dsh', label: 'test' }),
    listRecords: async () => [], getCliHistory: async () => undefined,
  }, () => true);
  const add = (type: string, data: object) => events.push({ seq: events.length, time: 1, type, data: { turn: 1, ...data } });
  add('turn/start', {});
  add('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'inspect' }] });
  add('tool/call', { name: 'pwsh', arguments: '{}', callId: 'shell' });
  add('tool/result', { message: { toolCallId: 'shell', content: [{ type: 'text', text: '[exit code: 3]' }], isError: false } });
  add('tool/call', { name: 'send_message', arguments: JSON.stringify({ agent_id: 'r', message: report }), callId: 'report' });
  const before = await inspector.summary(root, 'worker');
  expect(before.result_available).toBe(false);
  add('assistant/message', { message: { content: [{ type: 'text', text: closing }] } });
  add('turn/end', { reason: { kind: 'completed' } });
  expect(await inspector.summary(root, 'worker')).toMatchObject({
    work_state: 'result_available', latest_report_item_id: 'dsh:4', result_item_id: resultId,
  });
  const changes = await inspector.read(root, { workerId: 'worker', view: 'activity', sinceCursor: before.activity_cursor });
  expect(changes.items).toMatchObject([{ item_id: closing === report ? 'dsh:4' : 'dsh:5' }]);
  expect((await inspector.read(root, { workerId: 'worker', view: 'activity' })).items).toContainEqual(
    expect.objectContaining({ item_id: 'dsh:2', status: 'error' }));
});

it('returns an earlier native tool once at the position of its settlement, even after another call', async () => {
  const events: unknown[] = [];
  const root = { id: 'r', session: { header: {} } } as unknown as Agent;
  const ctx = { sessions: { get: () => ({ snapshotEvents: () => events, inheritedEventCount: 0 }) } } as unknown as Context;
  const inspector = new WorkerInspector(ctx, {
    getRecord: async (rootId, workerId) => ({ workerId, rootId, state: 'running', runtime: 'dsh', label: 'test' }),
    listRecords: async () => [],
    getCliHistory: async () => undefined,
  }, () => true);
  const add = (type: string, data: unknown) => events.push({ seq: events.length, time: 1, type, data: { turn: 1, ...(data as object) } });
  add('tool/call', { name: 'bash', arguments: '{"command":"check"}', callId: '1' });
  const queried: string[] = [];
  inspector.presentCommand = async (session, event) => {
    queried.push(session + ':' + event.seq);
    return { ...event, data: { ...event.data, nanoToolView: { commandExitCode: 17 } } } as typeof event;
  };
  const checkpoint = await inspector.summary(root, 'worker');
  add('tool/call', { name: 'read', arguments: '{}', callId: '2' });
  add('tool/result', { message: { toolCallId: '1', content: [{ type: 'text', text: 'failed' }], isError: true } });
  const delta = await inspector.read(root, { workerId: 'worker', view: 'activity', sinceCursor: checkpoint.activity_cursor });
  expect(delta.items).toMatchObject([
    { item_id: 'dsh:1', status: 'running' },
    { item_id: 'dsh:0', status: 'error', text: 'failed' },
  ]);

  expect(queried).toEqual([]);
  const selected = await inspector.read(root, { workerId: 'worker', itemId: 'dsh:0' });
  expect(selected).toMatchObject({ evidence: { command_input: 'check' }, exit_code: 17 });
  expect(queried).toEqual(['worker:2']);

  const secret = [{ type: 'text', text: 'NESTED_SENTINEL' }];
  add('user/message', { source: { kind: 'agent-message', senderSessionId: 'grandchild' }, content: secret });
  add('user/message', { source: { kind: 'subagent-settled' }, content: secret });
  add('tool/call', { turn: 2, name: 'wait_agent', arguments: '{"id":"NESTED_SENTINEL"}', callId: '2' });
  add('tool/result', { turn: 2, message: { toolCallId: '2', content: secret } });
  add('tool/call', { name: 'send_message', arguments: '{"agent_id":"r","message":"Direct result"}', callId: '4' });
  const summary = await inspector.summary(root, 'worker');
  expect(summary.latest_report).toBe('Direct result');
  expect(JSON.stringify(summary)).not.toContain('NESTED_SENTINEL');
  for (const view of ['activity', 'messages'] as const) {
    const page = await inspector.read(root, { workerId: 'worker', view });
    expect(JSON.stringify(page)).not.toContain('NESTED_SENTINEL');
  }
  const changes = await inspector.read(root, { workerId: 'worker', view: 'activity', sinceCursor: delta.since_cursor });
  expect(changes.items).toMatchObject([{ via: 'report', text: 'Direct result' }]);
  for (const itemId of ['dsh:3', 'dsh:4', 'dsh:5']) {
    await expect(inspector.read(root, { workerId: 'worker', itemId })).rejects.toThrow(/not found/);
  }
});

it('distinguishes thread input from fallback and does not assign late output to a correction', async () => {
  const events: unknown[] = [];
  const root = { id: 'r', session: { header: {} } } as unknown as Agent;
  const ctx = { sessions: { get: () => ({ snapshotEvents: () => events, inheritedEventCount: 0 }) } } as unknown as Context;
  const inspector = new WorkerInspector(ctx, {
    getRecord: async (rootId, workerId) => ({ workerId, rootId, state: 'completed', runtime: 'dsh', label: 'test' }),
    listRecords: async () => [], getCliHistory: async () => undefined,
  }, () => true);
  const add = (type: string, data: object) => events.push({ seq: events.length, time: 1, type, data });
  const input = (rpcId: string) => add('user/message', { source: { kind: 'user', rpcId }, content: [{ type: 'text', text: rpcId }] });
  add('turn/start', { turn: 4 });
  input('original');
  input('thread:123:user_message');
  input('thread:123:fallback_notice');
  add('assistant/message', { turn: 4, message: { content: [{ type: 'text', text: 'late' }] } });
  const status = await inspector.summary(root, 'worker');
  expect(status.current_assignment).toMatchObject({ item_id: 'dsh:2', source: 'thread' });
  expect(status.latest_report).toBeUndefined();
  expect(status.result_available).toBe(false);
});
