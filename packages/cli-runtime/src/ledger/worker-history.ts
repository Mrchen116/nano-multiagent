import type { DatabaseSync } from 'node:sqlite';
import {
  MAX_HISTORY_ENTRIES, sameWorkerReply, workerHistoryText,
  type WorkerHistoryEntry, type WorkerHistoryRecord,
} from '../worker-inspection.js';

type Fact = Omit<WorkerHistoryEntry, 'seq'>;
type StoredEntry = WorkerHistoryEntry & Pick<WorkerHistoryRecord, 'changeClock'>;
type HistoryHead = {
  root_session_id: string;
  history_seq: number | null;
  state: string;
  last_summary: string | null;
  updated_at: number;
};

function readHead(db: DatabaseSync, workerId: string): HistoryHead | undefined {
  return db.prepare(`
    SELECT root_session_id, history_seq, state, updated_at,
           CASE WHEN history_seq IS NULL THEN last_summary END AS last_summary
    FROM cli_workers WHERE worker_id = ?
  `).get(workerId) as HistoryHead | undefined;
}

function legacyHistory(db: DatabaseSync, workerId: string, head: HistoryHead): WorkerHistoryRecord {
  const entries: Fact[] = [];
  const reportIds = new Set<string>();
  const reports = db.prepare(`
    SELECT seq, report_id, time, text FROM cli_worker_reports WHERE worker_id = ? ORDER BY seq DESC LIMIT ?
  `).all(workerId, MAX_HISTORY_ENTRIES);
  for (const report of reports.reverse()) {
    reportIds.add(String(report.report_id));
    entries.push({
      kind: 'message', role: 'worker', via: 'report', time: Number(report.time),
      dedupeKey: `legacy:report:${report.seq}`, ...workerHistoryText(String(report.text)),
    });
  }
  const messages = db.prepare(`
    SELECT seq, time, type, payload_json FROM cli_worker_events
    WHERE worker_id = ? AND type IN ('user/message', 'assistant/message') AND json_valid(payload_json)
    ORDER BY seq DESC LIMIT ?
  `).all(workerId, MAX_HISTORY_ENTRIES);
  for (const event of messages.reverse()) {
    const input = event.type === 'user/message';
    const data = JSON.parse(String(event.payload_json));
    const message = input ? data : data?.message;
    // The report bridge also emitted an assistant message with the same ID.
    if (!Array.isArray(message?.content) || (!input && reportIds.has(message.id))) continue;
    const parts: string[] = [];
    for (const block of message.content) {
      if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text);
    }
    let text = parts.join('\n');
    if (input) {
      // Old driver inputs mix parent prompts with system guidance and thread deliveries.
      // Preserve the activity without claiming the remaining text was spoken by the parent.
      text = text.replace(/^Background work only\. Thread tools are inactive\. Return the result to the parent\.\n/, '')
        .replace(/^Your direct assignment to thread [^\n]+ has resumed\. Use thread_reply for user-visible replies\.\n/, '');
    }
    if (text) entries.push({
      ...(input ? { kind: 'system' as const } : { kind: 'message' as const, role: 'worker' as const }),
      time: Number(event.time), dedupeKey: `legacy:event:${event.seq}`, ...workerHistoryText(text),
    });
  }
  if (head.last_summary && ['completed', 'failed', 'interrupted'].includes(head.state)) {
    entries.push({
      kind: 'system', status: head.state === 'completed' ? 'ok' : 'error',
      time: head.updated_at, dedupeKey: 'legacy:settlement', ...workerHistoryText(head.last_summary),
    });
  }
  // Reserve sequence 1 for unknown earlier activity, including when no old messages survived.
  const kept = entries.sort((a, b) => a.time - b.time).slice(-MAX_HISTORY_ENTRIES);
  return {
    rootId: head.root_session_id, nextSeq: kept.length + 2, truncatedBefore: 1,
    entries: kept.map((entry, i) => ({ ...entry, seq: i + 2 })),
  };
}

/** Return the retained history or an explicitly partial projection for pre-inspection workers. */
export function readHistory(db: DatabaseSync, workerId: string): WorkerHistoryRecord | undefined {
  const head = readHead(db, workerId);
  if (!head) return undefined;
  if (head.history_seq === null) return legacyHistory(db, workerId, head);
  const rows = db.prepare('SELECT entry_json FROM cli_worker_history WHERE worker_id = ? ORDER BY seq')
    .all(workerId);
  const entries = rows.map(row => JSON.parse(String(row.entry_json)) as StoredEntry);
  const truncatedBefore = head.history_seq - entries.length;
  return {
    rootId: head.root_session_id, nextSeq: head.history_seq + 1, entries,
    changeClock: entries.at(-1)?.changeClock ?? { through: head.history_seq, evictedThrough: truncatedBefore || -1 },
    ...(truncatedBefore > 0 ? { truncatedBefore } : {}),
  };
}

function insertEntries(db: DatabaseSync, workerId: string, entries: WorkerHistoryEntry[], through: number) {
  const insert = db.prepare('INSERT INTO cli_worker_history (worker_id, seq, dedupe_key, entry_json) VALUES (?, ?, ?, ?)');
  for (const entry of entries) insert.run(workerId, entry.seq, entry.dedupeKey, JSON.stringify(entry));
  db.prepare('UPDATE cli_workers SET history_seq = ? WHERE worker_id = ?').run(through, workerId);
  if (through > MAX_HISTORY_ENTRIES) {
    db.prepare('DELETE FROM cli_worker_history WHERE worker_id = ? AND seq <= ?')
      .run(workerId, through - MAX_HISTORY_ENTRIES);
  }
}

// The last row carries the change clock independently of its own visible position.
// A settlement can update an older row, even the one about to be evicted.
function advanceClock(db: DatabaseSync, workerId: string, through: number, inserting: boolean) {
  const bySeq = db.prepare('SELECT entry_json FROM cli_worker_history WHERE worker_id = ? AND seq = ?');
  const lookup = (seq: number): StoredEntry | undefined => {
    const row = bySeq.get(workerId, seq);
    return row && JSON.parse(String(row.entry_json));
  };
  const prior = lookup(through)?.changeClock;
  const dropped = inserting && through >= MAX_HISTORY_ENTRIES ? lookup(through + 1 - MAX_HISTORY_ENTRIES) : undefined;
  return {
    through: (prior?.through ?? through) + 1,
    evictedThrough: Math.max(prior?.evictedThrough ?? legacyBoundary(db, workerId, through), dropped?.changeSeq ?? dropped?.seq ?? -1),
  };
}

function legacyBoundary(db: DatabaseSync, workerId: string, through: number) {
  if (!through) return -1;
  const row = db.prepare('SELECT COUNT(*) AS kept FROM cli_worker_history WHERE worker_id = ?').get(workerId);
  return (through - Number(row!.kept)) || -1;
}

function appendFact(db: DatabaseSync, workerId: string, entry: Fact, nextSeq: number) {
  let existing = db.prepare('SELECT entry_json FROM cli_worker_history WHERE worker_id = ? AND dedupe_key = ?')
    .get(workerId, entry.dedupeKey);
  if (!existing && entry.final) {
    const row = db.prepare('SELECT entry_json FROM cli_worker_history WHERE worker_id = ? AND seq = ?')
      .get(workerId, nextSeq - 1);
    if (row && sameWorkerReply(JSON.parse(String(row.entry_json)), entry)) existing = row;
  }
  if (!existing) {
    const changeClock = advanceClock(db, workerId, nextSeq - 1, true);
    const stored: StoredEntry = { ...entry, seq: nextSeq, changeSeq: changeClock.through, changeClock };
    insertEntries(db, workerId, [stored], nextSeq);
    return true;
  }
  // A replay must neither duplicate a message nor reopen an already settled tool.
  const prior = JSON.parse(String(existing.entry_json)) as WorkerHistoryEntry;
  if (sameWorkerReply(prior, entry) && !prior.final) {
    entry = { ...prior, final: true };
  } else if (entry.kind !== 'tool' || entry.status === 'running' || prior.kind !== 'tool' || prior.status !== 'running') {
    return false;
  }
  const tail = nextSeq - 1;
  const changeClock = advanceClock(db, workerId, tail, false);
  const updated: StoredEntry = {
    ...prior, ...entry, seq: prior.seq, time: prior.time, summary: prior.summary ?? entry.summary,
    toolName: entry.toolName ?? prior.toolName, callId: entry.callId ?? prior.callId,
    text: entry.text || prior.text, redacted: prior.redacted || entry.redacted,
    storageTruncated: prior.storageTruncated || entry.storageTruncated,
    changeSeq: changeClock.through, ...(prior.seq === tail ? { changeClock } : {}),
  };
  db.prepare('UPDATE cli_worker_history SET entry_json = ? WHERE worker_id = ? AND seq = ?')
    .run(JSON.stringify(updated), workerId, prior.seq);
  if (prior.seq !== tail) {
    db.prepare(`UPDATE cli_worker_history SET entry_json = json_set(entry_json, '$.changeClock', json(?))
      WHERE worker_id = ? AND seq = ?`).run(JSON.stringify(changeClock), workerId, tail);
  }
  return true;
}

function writeHistory(db: DatabaseSync, workerId: string, entry?: Fact) {
  // Serialize sequence allocation, any legacy snapshot and eviction with the corresponding insert.
  db.exec('BEGIN IMMEDIATE');
  try {
    const head = readHead(db, workerId);
    if (!head) throw new Error('Worker not found');
    let through = head.history_seq;
    if (through === null) {
      const history = legacyHistory(db, workerId, head);
      through = history.nextSeq - 1;
      insertEntries(db, workerId, history.entries, through);
    }
    if (entry && appendFact(db, workerId, entry, through + 1)) {
      // Tools update the inspection order even though they emit no child Work message.
      db.prepare('UPDATE cli_workers SET updated_at = MAX(updated_at, ?) WHERE worker_id = ?')
        .run(entry.time, workerId);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Freeze the legacy settlement before a resumed worker overwrites its state and last summary. */
export function preserveLegacyHistory(db: DatabaseSync, workerId: string): void {
  if (db.prepare('SELECT 1 FROM cli_workers WHERE worker_id = ? AND history_seq IS NULL').get(workerId)) {
    writeHistory(db, workerId);
  }
}

/** Append one sanitized fact without advancing the child's independent Work stream. */
export function appendHistory(db: DatabaseSync, workerId: string, entry: Fact): void {
  writeHistory(db, workerId, { ...entry, ...workerHistoryText(entry.text) });
}
