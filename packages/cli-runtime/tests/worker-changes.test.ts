import { DatabaseSync } from 'node:sqlite';
import { CliWorkerInspection } from '../src/runtime/cli-worker-inspection.js';
import { CliWorkerPersistenceAdapter } from '../src/runtime/cli-worker-persistence.js';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { CliWorkerLedgerStore } from '../src/ledger/worker-ledger.js';
import { WorkerInspection, type WorkerHistoryEntry } from '../src/worker-inspection.js';

let db: DatabaseSync;
let store: CliWorkerLedgerStore;
const root = { id: 'parent' };
const activity = { action: 'read', worker_id: 'w', view: 'activity' };
const inspector = new WorkerInspection({
  listRecords: async () => [],
  getRecord: async (rootId, workerId) => ({ workerId, rootId, runtime: 'codex', label: 'test', state: 'running' }),
  getCliHistory: async id => store.readHistory(id),
}, () => root);
const read = (args: Record<string, unknown> = {}) =>
  inspector.execute(root, { ...activity, ...args }) as Promise<any>;

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  store = new CliWorkerLedgerStore(db);
  for (const id of ['w', 'other']) store.upsertWorker({
    workerId: id, rootSessionId: root.id, agentId: 'g', runtime: 'codex',
    label: 'test', cwd: '.', hadThreadOrigin: false, lastSummary: '',
    state: 'running', missingTokens: false, updatedAt: 1,
  });
});
afterEach(() => db.close());

function cliTurn() {
  const hot = new Map();
  const persistence = new CliWorkerPersistenceAdapter({
    rootSessionId: root.id, nowMs: Date.now, ledger: { cliWorkers: store } as never,
  });
  const worker = persistence.create(hot, {
    workerId: 'w', agentId: 'g', activeCallId: 'dispatch', runtime: 'codex', label: 'test', cwd: '.', hadThreadOrigin: false,
  });
  const service = new CliWorkerInspection(root.id, hot, persistence, Date.now);
  service.assignment(worker, 'check');
  service.detail(worker, { turnId: 't', fact: { type: 'message', payload: { role: 'user', text: 'check', message_id: 'u' } } });
  return {
    service, worker,
    finish: (text: string) => {
      worker.state = 'completed';
      persistence.persist(worker);
      service.finish(worker, text);
    },
  };
}

it.each(['progress', 'answer'])('retains the settled CLI response following a report of %s', async text => {
  const { service, worker, finish } = cliTurn();
  service.report(worker, 'm', text);
  finish('answer');
  const id = text === 'answer' ? 'cli:2' : 'cli:3';
  expect(await service.read({ action: 'summary', worker_id: 'w' })).toMatchObject({
    result_available: true, latest_report: 'answer', result_item_id: id,
  });
  expect(store.readHistory('w')?.entries.filter(e => e.text === 'answer')).toHaveLength(1);
});

const tool = { dedupeKey: 'turn1:42', callId: '42', toolName: 'shell', kind: 'tool', time: 5, text: '' } as const;
function add(entry: Omit<WorkerHistoryEntry, 'seq'>) {
  store.appendHistory('w', entry);
}
function note(i: number, text = 'note') {
  add({ kind: 'message', role: 'worker', dedupeKey: 'n' + i, time: 5, text });
}

it('preserves pre-clock evictions on the first in-place settlement', async () => {
  note(0);
  const checkpoint = (await read()).since_cursor;
  for (let i = 1; i < 449; i++) note(i);
  add({ ...tool, status: 'running' });
  db.exec("UPDATE cli_worker_history SET entry_json=json_remove(entry_json, '$.changeClock', '$.changeSeq')");
  add({ ...tool, status: 'error' });
  expect(store.readHistory('w')?.changeClock).toEqual({ through: 451, evictedThrough: 50 });
  await expect(read({ since_cursor: checkpoint })).rejects.toThrow(/history gap/);
});

it('keeps the reserved gap when materializing a legacy worker on first append', () => {
  db.exec("UPDATE cli_workers SET history_seq=NULL WHERE worker_id='w'");
  note(1);
  expect(store.readHistory('w')?.changeClock?.evictedThrough).toBe(1);
});

it('resumes in change order across in-place settlement, reused call IDs and replay', async () => {
  add({ ...tool, status: 'running' });
  const checkpoint = (await inspector.summary(root, 'w')).activity_cursor;
  expect(checkpoint).toEqual(expect.any(String));
  note(1);
  add({ ...tool, status: 'error', text: 'failed' });
  store = new CliWorkerLedgerStore(db);
  const first = await read({ since_cursor: checkpoint, limit: 1 });
  expect(first.items).toMatchObject([{ item_id: 'cli:2' }]);
  expect(first.has_more_changes).toBe(true);
  expect(first.next_cursor).toBeUndefined();
  add({ ...tool, dedupeKey: 'turn2:42', status: 'running' });
  const next = await read({ since_cursor: first.since_cursor });
  expect(next.items).toMatchObject([
    { item_id: 'cli:1', status: 'error', text: 'failed' },
    { item_id: 'cli:3', status: 'running' },
  ]);
  add({ ...tool, status: 'running' });
  add({ ...tool, status: 'ok' });
  expect(await read({ since_cursor: next.since_cursor })).toMatchObject({ items: [], has_more_changes: false });
  const latest = await read({ limit: 1 });
  expect(latest.since_cursor).toEqual(next.since_cursor);
  expect((await read({ cursor: latest.next_cursor })).items.map((i: any) => i.item_id)).toEqual(['cli:1', 'cli:2']);
});

it('keeps the cursor behind items omitted by the character budget and binds it to the view and worker', async () => {
  const { since_cursor } = await read({ view: 'messages' });
  expect(since_cursor).toEqual(expect.any(String));
  for (let i = 0; i < 7; i++) note(i, 'a'.repeat(2600));
  add({ ...tool, status: 'running' });
  const first = await read({ view: 'messages', since_cursor });
  expect(first.items).toHaveLength(4);
  const second = await read({ view: 'messages', since_cursor: first.since_cursor });
  expect(second.items.map((i: any) => i.seq)).toEqual([5, 6, 7]);
  for (const other of [{ view: 'activity' }, { worker_id: 'other' }, { cursor: 'older' },
    { item_id: 'cli:2' }, { since_cursor: since_cursor + 'x' }]) {
    await expect(read({ view: 'messages', since_cursor, ...other })).rejects.toThrow(/cursor/);
  }
});

it('detects lost updates when only an old item has been evicted, and allows resuming from the new page', async () => {
  add({ ...tool, status: 'running' });
  for (let i = 1; i < 400; i++) note(i);
  const before = await read();
  add({ ...tool, status: 'ok', text: 'done' });
  const after = await read();
  note(400);
  await expect(read({ since_cursor: before.since_cursor })).rejects.toThrow(/history gap/i);
  expect((await read({ since_cursor: after.since_cursor })).items).toMatchObject([{ item_id: 'cli:401' }]);
  const reset = await read();
  note(401);
  expect((await read({ since_cursor: reset.since_cursor })).items).toMatchObject([{ item_id: 'cli:402' }]);
});

it.each(['Claude turn success', 'Studio turn max_tokens', 'Studio turn max_turn_requests', 'Codex turn completed'])(
  'keeps a prior milestone nonterminal on a driver-only receipt: %s', async receipt => {
    const { service, worker, finish } = cliTurn();
    service.report(worker, 'progress', 'checking');
    finish(receipt);
    expect(await service.read({ action: 'summary', worker_id: 'w' })).toMatchObject({
      result_available: false, work_state: 'unknown', latest_report: 'checking',
    });
  },
);
