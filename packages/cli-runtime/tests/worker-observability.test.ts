import { WorkerWaits } from '../src/worker-progress.js';
import { expect, it } from 'vitest';
import { WorkerInspection, type WorkerHistoryEntry, type InspectionWorker } from '../src/worker-inspection.js';

function fixture() {
  const root = { id: 'self' };
  const row: InspectionWorker = { rootId: root.id, workerId: 'w', label: 'audit', runtime: 'codex', state: 'running' };
  const entries: WorkerHistoryEntry[] = [];
  function add(item: Partial<WorkerHistoryEntry>) {
    const seq = entries.length + 1;
    entries.push({ seq, kind: 'message', time: seq, dedupeKey: String(seq), text: 'placeholder', ...item });
  }
  const reader = new WorkerInspection({
    listRecords: async () => [row],
    getRecord: async () => row,
    getCliHistory: async () => ({ rootId: root.id, entries, nextSeq: entries.length + 1 }),
  }, () => root);
  const summary = () => reader.summary(root, 'w');
  const read = (itemId?: string, textOffset?: number) => reader.read(root, { workerId: 'w', view: 'activity', itemId, textOffset });
  return { add, read, summary, row };
}

it('keeps a late reply with the earlier request, even after a correction and a cold read', async () => {
  const { add, read, summary, row } = fixture();
  add({ role: 'parent', text: 'first' });
  add({ role: 'worker', turnId: 'old', via: 'report', text: 'first progress' });
  add({ kind: 'system', status: 'error', text: 'old failure' });
  add({ role: 'parent', text: 'revised' });
  add({ role: 'worker', turnId: 'old', text: 'late' });
  row.latestReport = 'old';
  row.latestError = 'old failure';
  const next = await summary();
  expect(next.latest_report).toBeUndefined();
  expect(next.latest_error).toBeUndefined();
  expect(next.recent_activity).toEqual([]);
  expect(next).toMatchObject({ work_state: 'working', current_assignment: { item_id: 'cli:4' } });
  expect(await read('cli:5')).toMatchObject({ assignment_id: 'cli:1', turn_id: 'old' });
  add({ role: 'worker', turnId: 'new', via: 'report', text: 'still checking' });
  row.state = 'completed';
  expect(await summary()).toMatchObject({ result_available: false, latest_report_item_id: 'cli:6' });
  add({ role: 'worker', turnId: 'new', text: 'new result', final: true });
  expect(await summary()).toMatchObject({ work_state: 'result_available', latest_report: 'new result', latest_report_item_id: 'cli:7' });
});

it('reports live waiting signals separately from terminal output and exposes short evidence IDs', async () => {
  const { add, read, row, summary } = fixture();
  add({ role: 'parent' });
  add({ kind: 'tool', status: 'error', toolName: 'shell', text: 'bad' });
  row.waitingFor = 'approval';
  expect(await summary()).toMatchObject({ work_state: 'waiting_for_approval', recent_activity: [{ item_id: 'cli:2' }] });
  expect(await read('cli:2')).toMatchObject({ text: 'bad' });
  row.waitingFor = 'parent';
  expect(await summary()).toMatchObject({ work_state: 'waiting_for_parent' });
  row.state = 'completed';
  row.waitingFor = 'dependencies';
  add({ role: 'worker', text: 'done', final: true });
  expect(await summary()).toMatchObject({ work_state: 'waiting_for_dependencies', result_available: false });
  delete row.waitingFor;
  expect(await summary()).toMatchObject({ work_state: 'result_available', result_available: true });
});

it('blocks nested management tools in retained history including direct item lookup', async () => {
  const { add, summary, read } = fixture();
  add({ role: 'parent' });
  for (const toolName of ['list_agents', 'wait_agent', 'subagent_fork', 'send_input', 'mcp__codex__spawn_agent', 'Task', 'invoke_subagent', 'spawn_subagent', 'dispatch_agent', 'define_subagent']) {
    add({ kind: 'tool', toolName, text: 'grandchild-marker', summary: 'grandchild-marker' });
  }
  add({ role: 'worker', text: 'direct business result' });
  expect(JSON.stringify([await summary(), await read()])).not.toContain('grandchild-marker');
  expect(JSON.stringify(await read())).toContain('direct business result');
  await expect(read('cli:2')).rejects.toThrow();
});

it('tracks concurrent permission callbacks, thread assistance and internal dependencies until release', async () => {
  const waits = new WorkerWaits();
  let resolve!: () => void;
  waits.dependency('sub-run', 'w');
  waits.report('w', 'needs_parent');
  const first = waits.permission('w', () => new Promise<void>(done => { resolve = done; }));
  await expect(waits.permission('w', async () => { throw new Error('closed'); })).rejects.toThrow('closed');
  expect(waits.reason('w')).toBe('approval');
  expect(waits.reason('another')).toBeUndefined();
  resolve();
  await first;
  expect(waits.reason('w')).toBe('parent');
  waits.report('w', 'progress');
  expect(waits.reason('w')).toBe('dependencies');
  waits.dependency('sub-run');
  expect(waits.reason('w')).toBeUndefined();
});

it('does not promote plan-only completion or a transport receipt to a result', async () => {
  const { add, row, summary } = fixture();
  add({ role: 'parent' });
  add({ kind: 'tool', toolName: 'plan', status: 'ok', text: 'check tomorrow' });
  add({ role: 'worker', text: 'Codex turn completed', final: true });
  row.state = 'completed';
  expect(await summary()).toMatchObject({ result_available: false, work_state: 'unknown' });
  expect((await summary()).latest_report).toBeUndefined();
});

it('does not declare the newer assignment failed on late settlement of a previously active turn', async () => {
  const { add, row, summary, read } = fixture();
  add({ role: 'parent', text: 'first' });
  add({ role: 'parent', text: 'follow-up', previousTurn: 'old-turn' });
  add({ kind: 'system', status: 'error', turnId: 'old-turn', text: 'old failure' });
  row.state = 'failed';
  expect(await summary()).toMatchObject({ work_state: 'unknown', result_available: false, recent_activity: [] });
  expect((await summary()).latest_error).toBeUndefined();
  expect(await read('cli:3')).toMatchObject({ assignment_id: 'cli:1', turn_id: 'old-turn' });
});

it.each(['-----BEGIN PRIVATE KEY-----\nSENTINEL\npart', 'Bearer SENTINEL', 'api_key=SENTINEL'])(
  'hides incomplete credential fragments in old capped records (%s)', async tail => {
    const { add, read, summary } = fixture();
    add({ role: 'parent' });
    add({ role: 'worker', text: 'safe\n' + 'x'.repeat(15994 - tail.length) + '\n' + tail + '…' });
    const page = await read();
    const item = await read('cli:2');
    expect(page.items).toContainEqual(expect.objectContaining({ item_id: 'cli:2', storage_truncated: true, redacted: true }));
    expect(item).toMatchObject({ storage_truncated: true, redacted: true, text: expect.stringContaining('safe') });
    const last = await read('cli:2', 15940);
    expect(JSON.stringify([await summary(), page, item, last]).includes('SENTINEL')).toBe(false);
  },
);
