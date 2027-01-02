import type { DatabaseSync } from 'node:sqlite';
import type { ExternalCliMainRuntime } from '@nano/product-contracts';
import type { WorkerHistoryEntry, WorkerHistoryRecord } from '../worker-inspection.js';
import { appendHistory, preserveLegacyHistory, readHistory } from './worker-history.js';

/** Single projected work event stored for an external CLI worker child. */
export interface PersistedCliWorkerEvent {
  seq: number;
  time: number;
  type: string;
  data: Record<string, unknown>;
}

/** Single parent-visible progress report persisted for an external CLI worker. */
export interface PersistedCliWorkerReport {
  id: string;
  time: number;
  text: string;
}

/** Durable metadata row persisted in `cli_workers`. */
export interface PersistedCliWorkerRecord {
  workerId: string;
  rootSessionId: string;
  agentId: string;
  label: string;
  runtime: ExternalCliMainRuntime;
  runtimeDisplayName?: string;
  cwd: string;
  requestedModel?: string;
  requestedReasoningEffort?: string;
  resolvedModel?: string;
  resolvedReasoningEffort?: string;
  hadThreadOrigin: boolean;
  state: 'starting' | 'running' | 'completed' | 'interrupted' | 'failed';
  cliSessionId?: string;
  lastSummary: string;
  settledTokens?: number;
  missingTokens: boolean;
  launchedTurnsCount: number;
  headSeq: number;
  createdAt: number;
  updatedAt: number;
}

/** Summary view returned for `read_worker` list queries. */
export interface PersistedCliWorkerSummary extends PersistedCliWorkerRecord {
  reportsCount: number;
}

/** Input fields accepted by `CliWorkerLedgerStore.upsertWorker`. */
export interface UpsertCliWorkerInput {
  workerId: string;
  rootSessionId: string;
  agentId: string;
  label: string;
  runtime: ExternalCliMainRuntime;
  runtimeDisplayName?: string;
  cwd: string;
  requestedModel?: string;
  requestedReasoningEffort?: string;
  resolvedModel?: string;
  resolvedReasoningEffort?: string;
  hadThreadOrigin: boolean;
  state: 'starting' | 'running' | 'completed' | 'interrupted' | 'failed';
  cliSessionId?: string;
  lastSummary: string;
  settledTokens?: number;
  missingTokens: boolean;
  createdAt?: number;
  updatedAt?: number;
}

/**
 * Isolate external CLI worker metadata, work events, reports, turn deduplication
 * and inspection history in SQLite.
 *
 * Intentionally separated from `sessions` and `events` so worker activity never
 * pollutes Dreaming scans or foreground session queries.
 */
export class CliWorkerLedgerStore {
  constructor(private readonly db: DatabaseSync) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cli_workers (
        worker_id TEXT PRIMARY KEY,
        root_session_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        label TEXT NOT NULL,
        runtime TEXT NOT NULL,
        runtime_display_name TEXT,
        cwd TEXT NOT NULL,
        requested_model TEXT,
        requested_reasoning_effort TEXT,
        resolved_model TEXT,
        resolved_reasoning_effort TEXT,
        history_seq INTEGER,
        had_thread_origin INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL,
        cli_session_id TEXT,
        last_summary TEXT NOT NULL DEFAULT '',
        settled_tokens INTEGER,
        missing_tokens INTEGER NOT NULL DEFAULT 0,
        launched_turns_count INTEGER NOT NULL DEFAULT 0,
        head_seq INTEGER NOT NULL DEFAULT -1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cli_workers_root_created
        ON cli_workers (root_session_id, created_at, worker_id);
      CREATE TABLE IF NOT EXISTS cli_worker_events (
        worker_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        time INTEGER NOT NULL,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        PRIMARY KEY (worker_id, seq)
      );
      CREATE TABLE IF NOT EXISTS cli_worker_reports (
        worker_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        report_id TEXT NOT NULL,
        time INTEGER NOT NULL,
        text TEXT NOT NULL,
        PRIMARY KEY (worker_id, seq)
      );
      CREATE TABLE IF NOT EXISTS cli_worker_turns (
        worker_id TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        PRIMARY KEY (worker_id, turn_id)
      );
      CREATE TABLE IF NOT EXISTS cli_worker_history (
        worker_id TEXT NOT NULL REFERENCES cli_workers(worker_id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        dedupe_key TEXT NOT NULL,
        entry_json TEXT NOT NULL,
        PRIMARY KEY (worker_id, seq),
        UNIQUE (worker_id, dedupe_key)
      );
    `);
    const columns = new Set(this.db.prepare('PRAGMA table_info(cli_workers)').all().map(row => row.name));
    if (!columns.has('resolved_model')) this.db.exec('ALTER TABLE cli_workers ADD COLUMN resolved_model TEXT');
    if (!columns.has('resolved_reasoning_effort')) {
      this.db.exec('ALTER TABLE cli_workers ADD COLUMN resolved_reasoning_effort TEXT');
    }
    // NULL distinguishes pre-inspection workers from newly created workers with no activity yet.
    if (!columns.has('history_seq')) this.db.exec('ALTER TABLE cli_workers ADD COLUMN history_seq INTEGER');
  }

  /**
   * Insert or update durable metadata for one CLI worker without clobbering
   * `created_at`, `head_seq`, or `launched_turns_count`.
   */
  upsertWorker(input: UpsertCliWorkerInput): void {
    preserveLegacyHistory(this.db, input.workerId);
    const now = input.updatedAt ?? Date.now();
    const createdAt = input.createdAt ?? now;
    this.db
      .prepare(`
        INSERT INTO cli_workers (
          worker_id, root_session_id, agent_id, label, runtime, runtime_display_name,
          cwd, requested_model, requested_reasoning_effort, had_thread_origin,
          state, cli_session_id, last_summary, settled_tokens, missing_tokens,
          launched_turns_count, head_seq, created_at, updated_at,
          resolved_model, resolved_reasoning_effort, history_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, -1, ?, ?, ?, ?, 0)
        ON CONFLICT(worker_id) DO UPDATE SET
          label = excluded.label,
          runtime = excluded.runtime,
          runtime_display_name = excluded.runtime_display_name,
          cwd = excluded.cwd,
          requested_model = excluded.requested_model,
          requested_reasoning_effort = excluded.requested_reasoning_effort,
          resolved_model = COALESCE(excluded.resolved_model, cli_workers.resolved_model),
          resolved_reasoning_effort = COALESCE(excluded.resolved_reasoning_effort, cli_workers.resolved_reasoning_effort),
          had_thread_origin = excluded.had_thread_origin,
          state = excluded.state,
          cli_session_id = excluded.cli_session_id,
          last_summary = excluded.last_summary,
          settled_tokens = excluded.settled_tokens,
          missing_tokens = excluded.missing_tokens,
          updated_at = excluded.updated_at
      `)
      .run(
        input.workerId,
        input.rootSessionId,
        input.agentId,
        input.label,
        input.runtime,
        input.runtimeDisplayName ?? null,
        input.cwd,
        input.requestedModel ?? null,
        input.requestedReasoningEffort ?? null,
        input.hadThreadOrigin ? 1 : 0,
        input.state,
        input.cliSessionId ?? null,
        input.lastSummary,
        input.settledTokens ?? null,
        input.missingTokens ? 1 : 0,
        createdAt,
        now,
        input.resolvedModel ?? null,
        input.resolvedReasoningEffort ?? null,
      );
  }

  /** Read ordered, retained inspection entries without acknowledging Work or modifying a legacy ledger. */
  readHistory(workerId: string): WorkerHistoryRecord | undefined {
    return readHistory(this.db, workerId);
  }

  /** Persist a sanitized inspection fact, matching tool updates by their turn-scoped deduplication key. */
  appendHistory(workerId: string, entry: Omit<WorkerHistoryEntry, 'seq'>): void {
    appendHistory(this.db, workerId, entry);
  }

  /** Read one persisted CLI worker metadata row by `workerId`. */
  getWorker(workerId: string): PersistedCliWorkerRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM cli_workers WHERE worker_id = ?')
      .get(workerId) as Record<string, unknown> | undefined;
    return row ? mapWorkerRow(row) : undefined;
  }

  /** Return true if at least one persisted worker exists for `rootSessionId`. */
  hasWorkersForRoot(rootSessionId: string): boolean {
    return Boolean(
      this.db.prepare('SELECT 1 FROM cli_workers WHERE root_session_id = ? LIMIT 1').get(rootSessionId),
    );
  }

  /** List all persisted workers for `rootSessionId` with report counts in creation order. */
  listWorkersForRoot(rootSessionId: string): PersistedCliWorkerSummary[] {
    const rows = this.db
      .prepare(`
        SELECT w.*, COALESCE(r.cnt, 0) AS reports_count
        FROM cli_workers w
        LEFT JOIN (
          SELECT worker_id, COUNT(*) AS cnt
          FROM cli_worker_reports
          GROUP BY worker_id
        ) r ON r.worker_id = w.worker_id
        WHERE w.root_session_id = ?
        ORDER BY w.created_at ASC, w.worker_id ASC
      `)
      .all(rootSessionId) as Array<Record<string, unknown>>;
    return rows.map(row => ({
      ...mapWorkerRow(row),
      reportsCount: Number(row.reports_count ?? 0),
    }));
  }

  /**
   * Keyset-paginated listing of persisted workers for `rootSessionId` ordered by
   * `(created_at ASC, worker_id ASC)` for `session.work.children`.
   */
  listWorkersPageForRoot(
    rootSessionId: string,
    afterId?: string,
    limit = 100,
  ): { workers: PersistedCliWorkerRecord[]; next?: string } {
    const pageSize = Math.max(1, Math.trunc(limit));
    let rows: Array<Record<string, unknown>>;
    if (afterId) {
      const cursor = this.db
        .prepare('SELECT created_at, worker_id FROM cli_workers WHERE root_session_id = ? AND worker_id = ?')
        .get(rootSessionId, afterId) as { created_at: number; worker_id: string } | undefined;
      if (!cursor) return { workers: [] };
      rows = this.db
        .prepare(`
          SELECT * FROM cli_workers
          WHERE root_session_id = ?
            AND (created_at > ? OR (created_at = ? AND worker_id > ?))
          ORDER BY created_at ASC, worker_id ASC
          LIMIT ?
        `)
        .all(rootSessionId, Number(cursor.created_at), Number(cursor.created_at), String(cursor.worker_id), pageSize + 1) as Array<Record<string, unknown>>;
    } else {
      rows = this.db
        .prepare(`
          SELECT * FROM cli_workers
          WHERE root_session_id = ?
          ORDER BY created_at ASC, worker_id ASC
          LIMIT ?
        `)
        .all(rootSessionId, pageSize + 1) as Array<Record<string, unknown>>;
    }
    const hasMore = rows.length > pageSize;
    const slice = hasMore ? rows.slice(0, pageSize) : rows;
    const workers = slice.map(mapWorkerRow);
    const next = hasMore ? workers[workers.length - 1]!.workerId : undefined;
    return { workers, ...(next ? { next } : {}) };
  }

  /** Append one 0-based work event for `workerId` and advance `cli_workers.head_seq`. */
  appendEvent(
    workerId: string,
    type: string,
    data: Record<string, unknown>,
    time = Date.now(),
  ): PersistedCliWorkerEvent {
    const row = this.db
      .prepare('SELECT COALESCE(MAX(seq), -1) AS max_seq FROM cli_worker_events WHERE worker_id = ?')
      .get(workerId) as { max_seq: number };
    const seq = Number(row.max_seq) + 1;
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare('INSERT INTO cli_worker_events (worker_id, seq, time, type, payload_json) VALUES (?, ?, ?, ?, ?)')
        .run(workerId, seq, time, type, JSON.stringify(data));
      this.db
        .prepare('UPDATE cli_workers SET head_seq = MAX(head_seq, ?), updated_at = ? WHERE worker_id = ?')
        .run(seq, time, workerId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return { seq, time, type, data };
  }

  /** Read a paginated slice of `cli_worker_events` strictly after `afterSeq`. */
  readEventsPage(
    workerId: string,
    afterSeq = -1,
    limit = 200,
  ): { events: PersistedCliWorkerEvent[]; throughSeq: number; more: boolean } {
    const startSeq = Math.max(-1, afterSeq);
    const pageSize = Math.max(1, Math.trunc(limit));
    const rows = this.db
      .prepare(`
        SELECT seq, time, type, payload_json
        FROM cli_worker_events
        WHERE worker_id = ? AND seq > ?
        ORDER BY seq ASC
        LIMIT ?
      `)
      .all(workerId, startSeq, pageSize + 1) as Array<{
      seq: number;
      time: number;
      type: string;
      payload_json: string;
    }>;
    const more = rows.length > pageSize;
    const slice = more ? rows.slice(0, pageSize) : rows;
    const events: PersistedCliWorkerEvent[] = slice.map(r => ({
      seq: Number(r.seq),
      time: Number(r.time),
      type: String(r.type),
      data: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
    }));
    const throughSeq = events.length > 0 ? events[events.length - 1]!.seq : startSeq;
    return { events, throughSeq, more };
  }

  /** Append one progress report for `workerId` and return its 0-based report sequence. */
  appendReport(workerId: string, report: PersistedCliWorkerReport): number {
    const row = this.db
      .prepare('SELECT COALESCE(MAX(seq), -1) AS max_seq FROM cli_worker_reports WHERE worker_id = ?')
      .get(workerId) as { max_seq: number };
    const seq = Number(row.max_seq) + 1;
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare('INSERT INTO cli_worker_reports (worker_id, seq, report_id, time, text) VALUES (?, ?, ?, ?, ?)')
        .run(workerId, seq, report.id, report.time, report.text);
      this.db
        .prepare('UPDATE cli_workers SET updated_at = ? WHERE worker_id = ?')
        .run(report.time, workerId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return seq;
  }

  /** Read all persisted progress reports for `workerId` in insertion order. */
  listReports(workerId: string): PersistedCliWorkerReport[] {
    const rows = this.db
      .prepare('SELECT report_id, time, text FROM cli_worker_reports WHERE worker_id = ? ORDER BY seq ASC')
      .all(workerId) as Array<{ report_id: string; time: number; text: string }>;
    return rows.map(r => ({
      id: String(r.report_id),
      time: Number(r.time),
      text: String(r.text),
    }));
  }

  /** Count persisted progress reports for `workerId`. */
  countReports(workerId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM cli_worker_reports WHERE worker_id = ?')
      .get(workerId) as { cnt: number };
    return Number(row.cnt ?? 0);
  }

  /**
   * Record a launched turn ID idempotently for `workerId`.
   *
   * Returns whether this turn ID was newly recorded alongside the durable total
   * launched turn count for the worker.
   */
  recordTurn(workerId: string, turnId: string, now = Date.now()): { inserted: boolean; launchedTurnsCount: number } {
    this.db.exec('BEGIN');
    try {
      const res = this.db
        .prepare('INSERT OR IGNORE INTO cli_worker_turns (worker_id, turn_id) VALUES (?, ?)')
        .run(workerId, turnId);
      const inserted = Number(res.changes ?? 0) > 0;
      if (inserted) {
        this.db
          .prepare('UPDATE cli_workers SET launched_turns_count = launched_turns_count + 1, updated_at = ? WHERE worker_id = ?')
          .run(now, workerId);
      }
      const countRow = this.db
        .prepare('SELECT COUNT(*) AS cnt FROM cli_worker_turns WHERE worker_id = ?')
        .get(workerId) as { cnt: number };
      this.db.exec('COMMIT');
      return { inserted, launchedTurnsCount: Number(countRow.cnt ?? 0) };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}

function mapWorkerRow(row: Record<string, unknown>): PersistedCliWorkerRecord {
  return {
    workerId: String(row.worker_id),
    rootSessionId: String(row.root_session_id),
    agentId: String(row.agent_id),
    label: String(row.label),
    runtime: String(row.runtime) as ExternalCliMainRuntime,
    ...(typeof row.runtime_display_name === 'string' && row.runtime_display_name
      ? { runtimeDisplayName: row.runtime_display_name }
      : {}),
    cwd: String(row.cwd ?? ''),
    ...(typeof row.requested_model === 'string' && row.requested_model
      ? { requestedModel: row.requested_model }
      : {}),
    ...(typeof row.requested_reasoning_effort === 'string' && row.requested_reasoning_effort
      ? { requestedReasoningEffort: row.requested_reasoning_effort }
      : {}),
    ...(typeof row.resolved_model === 'string' && row.resolved_model ? { resolvedModel: row.resolved_model } : {}),
    ...(typeof row.resolved_reasoning_effort === 'string' && row.resolved_reasoning_effort
      ? { resolvedReasoningEffort: row.resolved_reasoning_effort }
      : {}),
    hadThreadOrigin: Number(row.had_thread_origin ?? 0) === 1,
    state: String(row.state) as PersistedCliWorkerRecord['state'],
    ...(typeof row.cli_session_id === 'string' && row.cli_session_id
      ? { cliSessionId: row.cli_session_id }
      : {}),
    lastSummary: String(row.last_summary ?? ''),
    ...(row.settled_tokens != null ? { settledTokens: Number(row.settled_tokens) } : {}),
    missingTokens: Number(row.missing_tokens ?? 0) === 1,
    launchedTurnsCount: Number(row.launched_turns_count ?? 0),
    headSeq: Number(row.head_seq ?? -1),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}
