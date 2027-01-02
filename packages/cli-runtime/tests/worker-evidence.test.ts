import { expect, it } from 'vitest';
import { WorkerTurnDetails, codexItem } from '../src/drivers/work-details.js';
import { CliWorkerInspection } from '../src/runtime/cli-worker-inspection.js';
import { CliWorkerLedgerStore } from '../src/ledger/worker-ledger.js';
import { CliWorkerPersistenceAdapter } from '../src/runtime/cli-worker-persistence.js';
import type { HostEventLedger } from '../src/ledger/event-ledger.js';
import { DatabaseSync } from 'node:sqlite';

function fixture() {
  const db = new DatabaseSync(':memory:');
  const store = new CliWorkerLedgerStore(db);
  const hot = new Map();
  const adapter = new CliWorkerPersistenceAdapter({
    ledger: { cliWorkers: store } as HostEventLedger, rootSessionId: 'root', nowMs: Date.now,
  });
  const worker = adapter.create(hot, {
    workerId: 'worker', runtime: 'codex', label: 'Audit', activeCallId: 'start',
    agentId: 'agent', cwd: '.', hadThreadOrigin: false,
  });
  const inspect = new CliWorkerInspection('root', hot, adapter, Date.now,
    value => value.replaceAll('private-env', '[REDACTED]'));
  const details = new WorkerTurnDetails((_, detail) => inspect.detail(worker, detail));
  details.begin('turn');
  const read = (args: Record<string, unknown>) => inspect.read({ action: 'read', worker_id: 'worker', ...args });
  return { db, store, details, read };
}

it('keeps a plan in activity only and makes command input distinct from the retained output', async () => {
  const { db, store, details, read } = fixture();
  try {
    codexItem(details, { id: 'p', type: 'plan', text: 'review invoices' }, true);
    codexItem(details, { id: 'c', type: 'commandExecution', command: 'check private-env', exitCode: 3,
      durationMs: 12, aggregatedOutput: 'mismatch' }, true);
    expect(await read({})).toMatchObject({ items: [] });
    const page = await read({ view: 'activity' });
    expect(page).toMatchObject({ items: [
      { tool_name: 'plan', text: 'review invoices' },
      { status: 'error', duration_ms: 12, exit_code: 3 },
    ] });
    const command = await read({ item_id: (page.items as { item_id: string }[])[1]!.item_id });
    expect(command).toMatchObject({ evidence: { command_input: 'check [REDACTED]' },
      exit_code: 3, duration_ms: 12, redacted: true });
    expect(command.text).toContain('mismatch');
    expect(JSON.stringify(store.readHistory('worker'))).not.toContain('private-env');
  } finally { db.close(); }
});

it('only retains selected file changes and todo fields and marks clipped evidence', async () => {
  const { db, store, details, read } = fixture();
  try {
    const changes = [{ path: 'login.ts', kind: { type: 'update' }, diff: '+ok private-env ' + 'x'.repeat(5000),
      reasoning_content: 'must not leak' }];
    codexItem(details, { id: 'f', type: 'fileChange', changes, status: 'completed' }, true);
    details.toolStart('tasks', 'TodoWrite', { todos: [
      { content: 'check', status: 'completed', clipboard: 'must not leak' },
    ] });
    details.toolEnd('tasks', 'TodoWrite', 'updated', false);
    const file = await read({ item_id: 'cli:1' });
    expect(file).toMatchObject({ evidence: { files: [{ path: 'login.ts', operation: 'update',
      diff: expect.stringContaining('+ok [REDACTED]') }], truncated: true } });
    expect(await read({ item_id: 'cli:2' })).toMatchObject({
      evidence: { todos: [{ text: 'check', status: 'completed' }] },
    });
    expect(JSON.stringify([file, store.readHistory('worker')])).not.toMatch(/must not leak|private-env/);
  } finally { db.close(); }
});

it('masks before clipping, distinguishes absent output from an empty result, and does not repeat evidence on continuation', async () => {
  const { db, store, details, read } = fixture();
  try {
    codexItem(details, { id: 'one', type: 'commandExecution', command: 'a'.repeat(1197) + 'private-env', exitCode: 0 }, true);
    codexItem(details, { id: 'two', type: 'commandExecution', command: 'check', aggregatedOutput: '', exitCode: 0 }, true);
    details.toolStart('three', 'apply_patch', { input: '*** Begin Patch\n*** Update File: index.ts\n+ok private-env' });
    details.toolEnd('three', 'apply_patch', 'x'.repeat(20000), false);
    expect(await read({ item_id: 'cli:1' })).toMatchObject({ output_state: 'missing', evidence: { truncated: true } });
    expect(await read({ item_id: 'cli:2' })).toMatchObject({ output_state: 'empty', exit_code: 0 });
    const page = await read({ item_id: 'cli:3' });
    expect(page).toMatchObject({ storage_truncated: true, evidence: { patch: expect.stringContaining('index.ts') } });
    const tail = await read({ item_id: 'cli:3', text_offset: page.next_text_offset });
    expect(tail).not.toHaveProperty('evidence');
    expect(JSON.stringify(store.readHistory('worker'))).not.toContain('private-env');
  } finally { db.close(); }
});

it('drops native nested management details before storage, including external driver tool names', async () => {
  const { db, store, details, read } = fixture();
  try {
    for (const name of ['Task', 'invoke_subagent', 'spawn_subagent', 'dispatch_agent', 'define_subagent']) {
      details.toolStart(name, name, { description: 'private-child' });
      details.toolEnd(name, name, 'private-child', false);
    }
    expect(JSON.stringify(store.readHistory('worker'))).not.toContain('private-child');
    expect(await read({ view: 'activity' })).toMatchObject({ items: [] });
  } finally { db.close(); }
});
