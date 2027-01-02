import type { DatabaseSync } from 'node:sqlite';
import type { SourceEligibility } from '../knowledge/memory-documents.js';
import {
  isCandidateDreamingUserMessage,
  isEligibleDreamingToolCall,
  isEligibleDreamingToolResult,
  selectDreamingBatch,
  selectDreamingBatchFromPending,
  type DreamingReferences,
  type DreamingRequest,
  type PendingDreamingEvent,
  type SourceEvent,
} from './dreaming-sources.js';

type Row = Record<string, unknown>;

function asRecord(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {};
}

function safeParseJson(value: unknown): Row {
  if (typeof value !== 'string') return {};
  try {
    return asRecord(JSON.parse(value));
  } catch {
    return {};
  }
}

/**
 * Incremental SQLite watermark and pending-candidate index for `HostEventLedger.dreamingBatch`.
 *
 * Advances monotonically over `events.rowid > scanned_rowid`, pairs open `tool/call`
 * entries across batches via `dreaming_open_calls`, retains unconsumed or temporarily
 * blocked candidates in `dreaming_pending_events`, and prunes permanently consumed or
 * irreversibly withdrawn rows so idle calls perform 0 `events` scans and 0 `JSON.parse`s.
 */
export class DreamingIncrementalIndex {
  private readonly pendingPruneOnConfirm = new Map<number, string[]>();

  constructor(private readonly db: DatabaseSync) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS dreaming_scan_state (
        agent_id TEXT PRIMARY KEY,
        scanned_rowid INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS dreaming_open_calls (
        session_id TEXT NOT NULL,
        turn INTEGER NOT NULL,
        call_id TEXT NOT NULL,
        name TEXT NOT NULL,
        args_json TEXT NOT NULL,
        event_rowid INTEGER NOT NULL,
        PRIMARY KEY (session_id, turn, call_id)
      );
      CREATE TABLE IF NOT EXISTS dreaming_pending_events (
        event_rowid INTEGER PRIMARY KEY,
        agent_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        turn INTEGER NOT NULL,
        time INTEGER NOT NULL,
        kind TEXT NOT NULL,
        source_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        call_name TEXT,
        call_args_json TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_dreaming_pending_agent
        ON dreaming_pending_events (agent_id, event_rowid);
      CREATE INDEX IF NOT EXISTS idx_dreaming_pending_source
        ON dreaming_pending_events (session_id, source_id);
    `);
  }

  /**
   * Irreversibly restrict one input or tool call from future consolidation and
   * immediately purge any open call or pending candidate referencing it.
   */
  restrictSource(change: { sessionId: string; inputId?: string; toolCallId?: string }): void {
    const source = change.inputId ? `input:${change.inputId}` : `call:${change.toolCallId}`;
    this.db.exec('BEGIN');
    try {
      this.db.prepare('INSERT OR IGNORE INTO dreaming_withdrawn VALUES (?, ?)').run(change.sessionId, source);
      if (change.toolCallId) {
        this.db
          .prepare('DELETE FROM dreaming_open_calls WHERE session_id = ? AND call_id = ?')
          .run(change.sessionId, change.toolCallId);
      }
      this.db
        .prepare('DELETE FROM dreaming_pending_events WHERE session_id = ? AND source_id = ?')
        .run(change.sessionId, source);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /**
   * Incrementally advance `dreaming_scan_state.scanned_rowid` for `agentId`,
   * pairing `tool/call` -> `tool/result` via `dreaming_open_calls` and inserting
   * eligible candidate rows into `dreaming_pending_events`.
   */
  advance(agentId: string): number {
    const stateRow = this.db
      .prepare('SELECT scanned_rowid FROM dreaming_scan_state WHERE agent_id = ?')
      .get(agentId) as { scanned_rowid: number } | undefined;
    const scannedRowId = Number(stateRow?.scanned_rowid ?? 0);
    const maxRow = this.db
      .prepare('SELECT COALESCE(MAX(rowid), 0) AS max_rowid FROM events')
      .get() as { max_rowid: number };
    const targetMaxRowId = Number(maxRow.max_rowid ?? 0);
    if (targetMaxRowId <= scannedRowId) {
      if (!stateRow) {
        this.db
          .prepare('INSERT OR IGNORE INTO dreaming_scan_state (agent_id, scanned_rowid) VALUES (?, ?)')
          .run(agentId, targetMaxRowId);
      }
      return 0;
    }

    // Force `events` as outer table via CROSS JOIN so SQLite seeks `events.rowid > ?`
    // in O(log N) instead of scanning all historical rows per session via `idx_sessions_agent`.
    const rows = this.db
      .prepare(`
        SELECT e.rowid AS event_rowid, e.session_id, s.conversation_id, e.turn, e.time, e.type, e.payload_json
        FROM events e
        CROSS JOIN sessions s ON s.session_id = e.session_id
        WHERE e.rowid > ? AND e.rowid <= ?
          AND s.agent_id = ?
          AND e.type IN ('user/message', 'tool/call', 'tool/result')
        ORDER BY e.rowid ASC
      `)
      .all(scannedRowId, targetMaxRowId, agentId) as Array<{
      event_rowid: number;
      session_id: string;
      conversation_id: string;
      turn: number;
      time: number;
      type: string;
      payload_json: string;
    }>;

    const isWithdrawnStmt = this.db.prepare(
      'SELECT 1 FROM dreaming_withdrawn WHERE session_id = ? AND source_id = ? LIMIT 1',
    );
    const insertOpenCallStmt = this.db.prepare(`
      INSERT OR REPLACE INTO dreaming_open_calls (session_id, turn, call_id, name, args_json, event_rowid)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const selectOpenCallStmt = this.db.prepare(`
      SELECT name, args_json FROM dreaming_open_calls
      WHERE session_id = ? AND turn = ? AND call_id = ?
    `);
    const deleteOpenCallStmt = this.db.prepare(`
      DELETE FROM dreaming_open_calls
      WHERE session_id = ? AND turn = ? AND call_id = ?
    `);
    const insertPendingStmt = this.db.prepare(`
      INSERT OR IGNORE INTO dreaming_pending_events (
        event_rowid, agent_id, session_id, conversation_id, turn, time,
        kind, source_id, payload_json, call_name, call_args_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.db.exec('BEGIN');
    try {
      for (const row of rows) {
        const data = safeParseJson(row.payload_json);
        if (row.type === 'user/message') {
          if (!isCandidateDreamingUserMessage(data)) continue;
          const sourceId = typeof data.id === 'string' && data.id ? `input:${data.id}` : '';
          if (sourceId && isWithdrawnStmt.get(row.session_id, sourceId)) continue;
          insertPendingStmt.run(
            Number(row.event_rowid),
            agentId,
            row.session_id,
            row.conversation_id,
            Number(row.turn),
            Number(row.time),
            'user/message',
            sourceId,
            row.payload_json,
            null,
            null,
          );
          continue;
        }

        if (row.type === 'tool/call') {
          const parsedCall = isEligibleDreamingToolCall(data);
          if (!parsedCall) continue;
          const sourceId = `call:${parsedCall.callId}`;
          if (isWithdrawnStmt.get(row.session_id, sourceId)) continue;
          insertOpenCallStmt.run(
            row.session_id,
            Number(row.turn),
            parsedCall.callId,
            parsedCall.name,
            parsedCall.argsJson,
            Number(row.event_rowid),
          );
          continue;
        }

        // tool/result
        const result = asRecord(data.message);
        const callId = result.toolCallId;
        if (typeof callId !== 'string' || !callId) continue;
        const openCall = selectOpenCallStmt.get(row.session_id, Number(row.turn), callId) as
          | { name: string; args_json: string }
          | undefined;
        if (!openCall) continue;
        deleteOpenCallStmt.run(row.session_id, Number(row.turn), callId);
        const sourceId = `call:${callId}`;
        if (isWithdrawnStmt.get(row.session_id, sourceId)) continue;
        if (!isEligibleDreamingToolResult(openCall.name, result)) continue;
        insertPendingStmt.run(
          Number(row.event_rowid),
          agentId,
          row.session_id,
          row.conversation_id,
          Number(row.turn),
          Number(row.time),
          'tool/result',
          sourceId,
          row.payload_json,
          openCall.name,
          openCall.args_json,
        );
      }

      this.db
        .prepare(`
          INSERT INTO dreaming_scan_state (agent_id, scanned_rowid) VALUES (?, ?)
          ON CONFLICT(agent_id) DO UPDATE SET scanned_rowid = MAX(scanned_rowid, excluded.scanned_rowid)
        `)
        .run(agentId, targetMaxRowId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return rows.length;
  }

  /**
   * Freeze the next bounded Dreaming batch from incremental pending candidates
   * while preserving all policy, withdrawal, exclusion, truncation, and manual-request semantics.
   */
  dreamingBatch(
    agentId: string,
    refs: DreamingReferences,
    policy?: SourceEligibility,
    request?: DreamingRequest,
    excludeTaskContextIds?: ReadonlySet<string>,
  ) {
    this.advance(agentId);

    const pendingRows = this.db
      .prepare(`
        SELECT
          p.event_rowid,
          p.session_id,
          p.conversation_id,
          p.turn,
          p.time,
          p.kind,
          p.source_id,
          p.payload_json,
          p.call_name,
          p.call_args_json,
          CASE
            WHEN p.kind = 'user/message' AND p.source_id LIKE 'input:%' AND EXISTS (
              SELECT 1 FROM inputs i
              WHERE i.session_id = p.session_id
                AND i.input_id = substr(p.source_id, 7)
                AND i.status = 'withdrawn'
            ) THEN 1 ELSE 0
          END AS input_withdrawn,
          CASE
            WHEN p.source_id != '' AND EXISTS (
              SELECT 1 FROM dreaming_withdrawn w
              WHERE w.session_id = p.session_id AND w.source_id = p.source_id
            ) THEN 1 ELSE 0
          END AS source_withdrawn
        FROM dreaming_pending_events p
        WHERE p.agent_id = ?
        ORDER BY p.event_rowid ASC
      `)
      .all(agentId) as unknown as PendingDreamingEvent[];

    const seenStmt = this.db.prepare('SELECT 1 FROM dreaming_consumed WHERE source_key = ?');
    const consumed = (key: string) => Boolean(seenStmt.get(key));

    const selection = selectDreamingBatchFromPending(
      pendingRows,
      agentId,
      refs,
      consumed,
      policy,
      request,
      excludeTaskContextIds,
    );

    if (selection.prunableNowRowIds.length > 0) {
      this.deletePendingRows(selection.prunableNowRowIds);
    }
    for (const item of selection.prunableOnConfirm) {
      this.pendingPruneOnConfirm.set(item.rowId, item.keys);
    }

    let reason = selection.reason;
    if (request && !selection.matched) {
      // Targeted fallback on the single requested (sessionId, turn) to distinguish
      // already-consumed (pruned) requests from genuinely invalid request references.
      const targetedRows = this.db
        .prepare(`
          SELECT e.session_id, s.conversation_id, e.turn, e.time, e.type, e.payload_json
          FROM events e
          JOIN sessions s ON s.session_id = e.session_id
          WHERE e.session_id = ? AND e.turn = ? AND s.agent_id = ?
            AND e.type IN ('user/message', 'tool/call', 'tool/result')
            AND (e.type != 'user/message' OR NOT EXISTS (
              SELECT 1 FROM inputs i WHERE i.session_id = e.session_id
                AND i.input_id = json_extract(e.payload_json, '$.id') AND i.status = 'withdrawn'))
            AND (e.type = 'tool/result' OR NOT EXISTS (
              SELECT 1 FROM dreaming_withdrawn w WHERE w.session_id = e.session_id
                AND w.source_id = CASE e.type
                  WHEN 'user/message' THEN 'input:' || json_extract(e.payload_json, '$.id')
                  ELSE 'call:' || json_extract(e.payload_json, '$.callId') END))
          ORDER BY e.seq ASC
        `)
        .all(request.sessionId, request.turn, agentId) as unknown as SourceEvent[];
      const targeted = selectDreamingBatch(
        targetedRows,
        agentId,
        refs,
        consumed,
        policy,
        request,
        excludeTaskContextIds,
      );
      if (targeted.reason === 'already_processed') {
        reason = 'already_processed';
      }
    }

    return {
      transcript: selection.transcript,
      keys: selection.keys,
      more: selection.more,
      requestPending: selection.requestPending,
      reason,
      substantiveTokens: selection.substantiveTokens,
      taskReads: selection.taskReads,
      readTaskSignals: selection.readTaskSignals,
    };
  }

  /**
   * Acknowledge frozen source keys in `dreaming_consumed` and immediately prune
   * any fully-covered `dreaming_pending_events` rows so subsequent idle polls stay empty.
   */
  confirmBatch(keys: readonly string[]): void {
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare('INSERT OR IGNORE INTO dreaming_consumed SELECT value FROM json_each(?)')
        .run(JSON.stringify(keys));
      if (this.pendingPruneOnConfirm.size > 0) {
        const confirmedSet = new Set(keys);
        const seenStmt = this.db.prepare('SELECT 1 FROM dreaming_consumed WHERE source_key = ?');
        const deleteStmt = this.db.prepare('DELETE FROM dreaming_pending_events WHERE event_rowid = ?');
        for (const [rowId, requiredKeys] of this.pendingPruneOnConfirm.entries()) {
          if (requiredKeys.every(k => confirmedSet.has(k) || Boolean(seenStmt.get(k)))) {
            deleteStmt.run(rowId);
            this.pendingPruneOnConfirm.delete(rowId);
          }
        }
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private deletePendingRows(rowIds: readonly number[]): void {
    if (!rowIds.length) return;
    this.db.exec('BEGIN');
    try {
      const stmt = this.db.prepare('DELETE FROM dreaming_pending_events WHERE event_rowid = ?');
      for (const id of rowIds) {
        stmt.run(id);
        this.pendingPruneOnConfirm.delete(id);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}
