import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { CliWorkerLedgerStore, type UpsertCliWorkerInput } from '../src/ledger/worker-ledger.js';

const worker: UpsertCliWorkerInput = {
  workerId: 'worker', rootSessionId: 'root', agentId: 'agent', runtime: 'codex',
  label: 'investigation', cwd: '.', hadThreadOrigin: false, lastSummary: '',
  state: 'running', missingTokens: false, updatedAt: 10,
};
const message = (i: number) => ({
  kind: 'message' as const, role: 'worker' as const, time: i, dedupeKey: `message:${i}`, text: String(i),
});
let dir: string;
let db: DatabaseSync;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'nano-worker-history-'));
  db = new DatabaseSync(join(dir, 'ledger.sqlite'));
  db.exec('PRAGMA journal_mode = WAL');
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
function reopen() {
  db.close();
  db = new DatabaseSync(join(dir, 'ledger.sqlite'));
  return new CliWorkerLedgerStore(db);
}

it('preserves inspection IDs and model snapshots across restart without consuming Work sequence numbers', () => {
  const store = new CliWorkerLedgerStore(db);
  const snapshot = { resolvedModel: 'model-b', resolvedReasoningEffort: 'high' };
  store.upsertWorker({ ...worker, ...snapshot });
  const tool = { kind: 'tool' as const, callId: 'call', dedupeKey: 'turn1:call', toolName: 'shell' };
  store.appendHistory('worker', { ...tool, time: 1, status: 'running', summary: 'ls', text: '', redacted: true });
  store.appendHistory('worker', message(2));
  store.appendHistory('worker', message(2));
  store.upsertWorker(worker);
  const cold = reopen();
  expect(cold.getWorker('worker')).toMatchObject({ ...snapshot, headSeq: -1 });
  expect(cold.listWorkersForRoot('root')).toMatchObject([snapshot]);
  cold.appendHistory('worker', { ...tool, time: 30, status: 'ok', text: 'file' });
  expect(cold.getWorker('worker')?.updatedAt).toBe(30);
  cold.appendHistory('worker', { ...tool, time: 50, status: 'ok', text: 'replay' });
  expect(cold.getWorker('worker')?.updatedAt).toBe(30);
  cold.appendHistory('worker', { ...tool, dedupeKey: 'turn2:call', time: 4, status: 'error', text: 'failed' });
  const history = cold.readHistory('worker')!;
  expect(history.truncatedBefore).toBeUndefined();
  expect(history).toMatchObject({
    rootId: 'root', nextSeq: 4, entries: [
      { seq: 1, time: 1, status: 'ok', summary: 'ls', text: 'file', redacted: true },
      { seq: 2, text: '2' },
      { seq: 3, status: 'error' },
    ],
  });
  expect(cold.appendEvent('worker', 'assistant/message', {}).seq).toBe(0);
  expect(cold.readHistory('missing')).toBeUndefined();
});

it('retains only the newest 400 entries without reusing IDs and removes history with its worker', () => {
  const store = new CliWorkerLedgerStore(db);
  store.upsertWorker(worker);
  for (let i = 1; i <= 405; i++) store.appendHistory('worker', message(i));
  const cold = reopen();
  cold.appendHistory('worker', message(406));
  const history = cold.readHistory('worker')!;
  expect(history.entries).toHaveLength(400);
  expect(history.entries[0]).toMatchObject({ seq: 7, text: '7' });
  expect(history.entries.at(-1)).toMatchObject({ seq: 406, text: '406' });
  expect(history.truncatedBefore).toBe(6);
  db.exec("DELETE FROM cli_workers WHERE worker_id = 'worker'");
  cold.upsertWorker(worker);
  expect(cold.readHistory('worker')?.entries).toEqual([]);
});

function openLegacyLedger() {
  db.exec(`
    CREATE TABLE cli_workers (
      worker_id TEXT PRIMARY KEY, root_session_id TEXT, agent_id TEXT, label TEXT, runtime TEXT,
      runtime_display_name TEXT, cwd TEXT, requested_model TEXT, requested_reasoning_effort TEXT,
      had_thread_origin INTEGER, state TEXT, cli_session_id TEXT, last_summary TEXT,
      settled_tokens INTEGER, missing_tokens INTEGER, launched_turns_count INTEGER, head_seq INTEGER,
      created_at INTEGER, updated_at INTEGER
    );
    INSERT INTO cli_workers VALUES ('worker', 'root', 'agent', 'old', 'codex', NULL, '.', NULL,
      NULL, 0, 'failed', 'sid', 'failed: password=confidential', NULL, 1, 1, -1, 1, 1);
  `);
  return new CliWorkerLedgerStore(db);
}

it('reads a pre-inspection ledger without writes and retains its partial, filtered view on resume', () => {
  const store = openLegacyLedger();
  store.appendEvent('worker', 'user/message', {
    content: [{ type: 'text', text: 'Background work only. Thread tools are inactive. Return the result to the parent.\ncheck' }],
  }, 2);
  store.appendEvent('worker', 'assistant/message', {
    message: { id: 'reply', content: [{ type: 'text', text: 'attempt' }, { type: 'reasoning', text: 'private' }] },
  }, 3);
  store.appendReport('worker', { id: 'report', time: 4, text: 'progress data:image/png;base64,abcd' });
  store.appendEvent('worker', 'assistant/message', {
    message: { id: 'report', content: [{ type: 'text', text: 'progress data:image/png;base64,abcd' }] },
  }, 5);
  const cold = reopen();
  db.exec('PRAGMA query_only = ON');
  const partial = cold.readHistory('worker')!;
  expect(partial.truncatedBefore).toBeGreaterThan(0);
  expect(partial.entries).toMatchObject([
    { kind: 'system', text: 'check' },
    { kind: 'message', role: 'worker', text: 'attempt' },
    { via: 'report', text: expect.stringContaining('progress') },
    { kind: 'system', status: 'error', redacted: true },
  ]);
  expect(JSON.stringify(partial)).not.toMatch(/confidential|private|abcd|Thread tools/);
  db.exec('PRAGMA query_only = OFF');
  cold.upsertWorker({ ...worker, resolvedModel: 'new' });
  cold.appendHistory('worker', message(20));
  const resumed = reopen();
  const history = resumed.readHistory('worker')!;
  expect(history.entries.slice(0, -1)).toEqual(partial.entries);
  expect(history.entries.at(-1)?.seq).toBe(partial.nextSeq);
  expect(history.truncatedBefore).toBe(partial.truncatedBefore);
  expect(resumed.getWorker('worker')?.resolvedModel).toBe('new');
});

it('retains bounded evidence around a damaged old event even when the first new operation appends history', () => {
  const store = openLegacyLedger();
  const insert = db.prepare("INSERT INTO cli_worker_events VALUES ('worker', ?, ?, 'assistant/message', ?)");
  db.exec('BEGIN');
  for (let i = 1; i <= 405; i++) {
    const text = i === 405 ? 'a'.repeat(16_010) : String(i);
    insert.run(i, i, JSON.stringify({ message: { content: [{ type: 'text', text }] } }));
  }
  insert.run(406, 406, '{');
  db.exec('COMMIT');
  const before = store.readHistory('worker')!;
  expect(before.entries).toHaveLength(400);
  expect(before.entries.at(-1)?.text).toHaveLength(16_000);
  expect(before.entries.at(-1)).toMatchObject({
    storageTruncated: true, text: expect.stringContaining('storage limit'),
  });
  store.appendHistory('worker', message(407));
  const after = reopen().readHistory('worker')!;
  expect(after.entries.slice(0, -1)).toEqual(before.entries.slice(1));
  expect(after.entries.at(-1)).toMatchObject({ seq: before.nextSeq, text: '407' });
  expect(after.truncatedBefore).toBeGreaterThan(0);
});
