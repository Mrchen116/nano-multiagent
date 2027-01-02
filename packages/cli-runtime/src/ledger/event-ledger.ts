import { lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { handoffEventPage, type HandoffPage, type HandoffPageRequest } from '@nano/product-contracts';
import type { SourceEligibility } from '../knowledge/memory-documents.js';
import type { DreamingScheduleState } from '../knowledge/dreaming-schedule.js';
import type { DreamingReferences, DreamingRequest } from './dreaming-sources.js';
import { DreamingIncrementalIndex } from './dreaming-index.js';
import { CliWorkerLedgerStore } from './worker-ledger.js';
import type {
  MainAgentRuntime,
  ModelRunProjection,
  RuntimeEvent,
  RuntimePublicationEvidence,
  RuntimeWorkPage,
} from '@nano/product-contracts';

export interface LedgerSessionRecord {
  sessionId: string;
  agentId: string;
  conversationId: string;
  mainRuntime: MainAgentRuntime;
  cliSessionId: string | null;
  model: string | null;
  reasoningEffort: string | null;
  revision: string;
  cwd: string;
  ownerId: string;
  ownerRef: string | null;
  configDirty: boolean;
  updatedAt: number;
}

export interface LedgerInputReceipt {
  inputId: string;
  sessionId: string;
  seq: number;
  turn: number;
  status: 'accepted' | 'withdrawn';
  contentJson: string;
  acceptedAt: number;
}

export interface PendingContextItem {
  inputId: string;
  sessionId: string;
  kind: 'manual_restart' | 'passive_task_context' | 'queued_message' | 'memory_notice' | 'schedule_notice' | 'schedule_deleted' | 'worker_return';
  conversationId: string | null;
  payload: Record<string, unknown>;
  createdAt: number;
}

export interface LedgerWorkerChange {
  id: string;
  time: number;
  workerId: string;
  rootId: string;
  callId: string;
  label: string;
  runtime: MainAgentRuntime;
  runtimeDisplayName?: string;
  state: 'starting' | 'running' | 'completed' | 'interrupted' | 'failed';
  detail?: Record<string, unknown>;
  launch?: { callId: string; turnId: string };
  turnUsage?: { id: string; totalTokens: number | null };
}

export interface LedgerDreamingStateRecord extends DreamingScheduleState {
  agentId: string;
  integratedTaskContextIds: string[];
  proactivitySignalsMd: string | null;
  lastError: string | null;
  updatedAt: number;
}

export interface LedgerWakeMemoryState {
  memoryHash: string | null;
  policyHash: string | null;
  cliSessionId: string | null;
}

export interface LedgerDreamingRunRecord {
  runId: string;
  agentId: string;
  rootSessionId: string;
  childSessionId: string;
  status: string;
  review: Record<string, unknown>;
  updatedAt: number;
}

/**
 * Durable per-Agent SQLite event ledger (`<agentHome>/cli-ledger.sqlite3`) backing
 * `session.observe`, `session.lookup`, `session.work.root`, `session.publication`,
 * `session.export`, `PendingContextBuffer`, and `SessionRehydration`.
 */
export class HostEventLedger {
  readonly dbPath: string;
  readonly cliWorkers: CliWorkerLedgerStore;
  private readonly db: DatabaseSync;
  private readonly dreamingIndex: DreamingIncrementalIndex;
  private readonly pendingWorkerChanges = new Map<string, LedgerWorkerChange[]>();

  private static openRetiredLedger(agentHome: string): DatabaseSync | undefined {
    const path = join(agentHome, 'cli-ledger.sqlite3');
    for (const entry of [agentHome, path, path + '-wal', path + '-shm']) {
      if (lstatSync(entry, {throwIfNoEntry:false})?.isSymbolicLink()) throw new Error('Unexpected Agent Home link');
    }
    if (!lstatSync(path, {throwIfNoEntry:false})) return;
    return new DatabaseSync(path, { readOnly: true });
  }

  /** Read one bounded page of a retired main session without launching the old runtime. */
  static readHandoff(agentHome: string, params: HandoffPageRequest & { agentId: string; sessionId: string; actionsOnly?: boolean }): HandoffPage {
    const db = this.openRetiredLedger(agentHome);
    if (!db) return { events: [] };
    try {
      const { sessionId, agentId, detailSeq, beforeSeq } = params;
      // Preserve actual operations even when a long tail of file reads fills the normal pages.
      const actions = params.actionsOnly ? `AND (e.type='assistant/message' OR
        (e.type IN ('tool/call','tool/result') AND
        coalesce(json_extract(e.payload_json,'$.callId'),json_extract(e.payload_json,'$.message.toolCallId'))
        IN (SELECT call_id FROM (
          SELECT json_extract(payload_json,'$.callId') call_id FROM events WHERE session_id=? AND type='tool/call'
          AND lower(json_extract(payload_json,'$.name')) IN ('bash','run_command','commandexecution','exec_command','shell','terminal',
            'filechange','save_file','edit','write','write_file','apply_patch','replace') ORDER BY seq DESC LIMIT 24)
          UNION ALL SELECT call_id FROM (
          SELECT json_extract(payload_json,'$.callId') call_id FROM events WHERE session_id=? AND type='tool/call'
          AND lower(json_extract(payload_json,'$.name'))='inspect' ORDER BY seq LIMIT 4))))` : '';
      const rows = db.prepare(`
        SELECT e.seq, e.time, e.turn, e.type, e.payload_json
        FROM events e JOIN sessions s ON s.session_id = e.session_id
        WHERE s.agent_id = ? AND e.session_id = ? AND e.seq ${detailSeq === undefined ? '<' : '='} ?
        ${params.resultFor ? "AND e.type='tool/result' AND json_extract(e.payload_json,'$.message.toolCallId')=?" : ''}
        ${actions} ORDER BY e.seq DESC LIMIT ?
      `).all(agentId, sessionId, detailSeq ?? beforeSeq ?? Number.MAX_SAFE_INTEGER,
        ...(params.resultFor ? [params.resultFor] : []),
        ...(params.actionsOnly ? [sessionId,sessionId] : []),
        detailSeq === undefined ? Math.min(64, Math.max(1, params.limit)) + 1 : 1);
      const events = rows.reverse().map(row => ({
        seq: Number(row.seq), time: Number(row.time), type: String(row.type),
        data: { ...JSON.parse(String(row.payload_json)), turn: Number(row.turn) },
      }));
      // A later page may not contain the read that made this entire turn multi-source.
      const unsafe = new Set(db.prepare(`SELECT DISTINCT turn FROM events WHERE session_id=?
        AND turn IN (SELECT value FROM json_each(?)) AND type='tool/call'
        AND json_extract(payload_json,'$.name') IN ('read_messages','search_messages','conversations','read_handoff')`)
        .all(sessionId,JSON.stringify(events.map(e=>e.data.turn))).map(r=>Number(r.turn)));
      for(const event of events)if(unsafe.has(event.data.turn))event.data={turn:event.data.turn,handoffMixed:true};
      return handoffEventPage(events, params);
    } finally { db.close(); }
  }

  /** Read retired CLI sessions without registering the Agent or initializing a new ledger. */
  static deletionSessionIds(agentHome: string, agentId: string): string[] {
    const db = this.openRetiredLedger(agentHome);
    if (!db) return [];
    try {
      db.exec('PRAGMA busy_timeout = 5000;');
      const rows = db.prepare('SELECT session_id FROM sessions WHERE agent_id=? UNION SELECT child_session_id FROM dreaming_runs WHERE agent_id=?').all(agentId, agentId);
      return rows.map(row => String(row.session_id));
    } finally { db.close(); }
  }

  constructor(readonly agentHome: string) {
    mkdirSync(agentHome, { recursive: true });
    this.dbPath = join(agentHome, 'cli-ledger.sqlite3');
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL DEFAULT '',
        main_runtime TEXT NOT NULL,
        cli_session_id TEXT,
        model TEXT,
        reasoning_effort TEXT,
        revision TEXT NOT NULL DEFAULT '',
        cwd TEXT NOT NULL DEFAULT '',
        owner_id TEXT NOT NULL DEFAULT '',
        owner_ref TEXT,
        config_dirty INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        last_business_event_time INTEGER
      );
      CREATE TABLE IF NOT EXISTS events (
        session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        turn INTEGER NOT NULL,
        time INTEGER NOT NULL,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        PRIMARY KEY (session_id, seq)
      );
      CREATE TABLE IF NOT EXISTS inputs (
        input_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        turn INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'accepted',
        content_json TEXT NOT NULL DEFAULT '[]',
        accepted_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pending_context (
        input_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        conversation_id TEXT,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS dreaming_consumed (source_key TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS dreaming_withdrawn (
        session_id TEXT NOT NULL, source_id TEXT NOT NULL, PRIMARY KEY (session_id, source_id)
      );
      CREATE TABLE IF NOT EXISTS model_runs (
        session_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        turn INTEGER NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (session_id, run_id)
      );
      CREATE TABLE IF NOT EXISTS dreaming_runs (
        run_id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        root_session_id TEXT NOT NULL,
        child_session_id TEXT NOT NULL,
        status TEXT NOT NULL,
        review_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_dreaming_runs_child ON dreaming_runs (child_session_id);
      CREATE TABLE IF NOT EXISTS knowledge_facts (
        fact_id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pending_handoff_commit (
        session_id TEXT PRIMARY KEY,
        token TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pending_inbox_delivered (
        session_id TEXT NOT NULL,
        input_id TEXT NOT NULL,
        PRIMARY KEY (session_id, input_id)
      );
      CREATE TABLE IF NOT EXISTS turn_model_output (
        session_id TEXT NOT NULL,
        turn INTEGER NOT NULL,
        last_output_seq INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (session_id, turn)
      );
      CREATE TABLE IF NOT EXISTS dreaming_state (
        agent_id TEXT PRIMARY KEY,
        activation_at INTEGER NOT NULL,
        last_attempt INTEGER,
        last_success_automatic INTEGER,
        last_completed_cycle TEXT,
        last_consolidated_cycle TEXT,
        retry_at INTEGER,
        failures INTEGER NOT NULL DEFAULT 0,
        integrated_task_context_ids_json TEXT NOT NULL DEFAULT '[]',
        proactivity_signals_md TEXT,
        last_error TEXT,
        updated_at INTEGER NOT NULL
      );
    `);
    const sessionColumns = this.db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name?: unknown }>;
    if (!sessionColumns.some(col => col.name === 'owner_ref')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN owner_ref TEXT');
    }
    if (!sessionColumns.some(col => col.name === 'last_wake_memory_hash')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN last_wake_memory_hash TEXT');
    }
    if (!sessionColumns.some(col => col.name === 'last_wake_policy_hash')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN last_wake_policy_hash TEXT');
    }
    if (!sessionColumns.some(col => col.name === 'last_wake_cli_session_id')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN last_wake_cli_session_id TEXT');
    }
    if (!sessionColumns.some(col => col.name === 'last_business_event_time')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN last_business_event_time INTEGER');
      this.db.exec(`
        UPDATE sessions
        SET last_business_event_time = (
          SELECT MAX(e.time)
          FROM events e
          WHERE e.session_id = sessions.session_id
            AND (
              e.type = 'tool/result'
              OR (
                e.type = 'user/message'
                AND COALESCE(json_extract(e.payload_json, '$.source.channel'), '') NOT IN (
                  'proactive_review', 'proactive_nightly', 'heartbeat', 'dreaming-receipt'
                )
              )
            )
        )
      `);
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_agent ON sessions (agent_id, last_business_event_time)');
    const outputColumns = this.db.prepare('PRAGMA table_info(turn_model_output)').all() as Array<{ name?: unknown }>;
    if (!outputColumns.some(col => col.name === 'last_output_seq')) {
      this.db.exec('ALTER TABLE turn_model_output ADD COLUMN last_output_seq INTEGER NOT NULL DEFAULT 0');
    }
    this.cliWorkers = new CliWorkerLedgerStore(this.db);
    this.dreamingIndex = new DreamingIncrementalIndex(this.db);
  }

  /** Record driver acceptance before acknowledging the prepared delivery to Node. */
  setPendingHandoff(sessionId: string, token: string | null): void {
    if (token === null) this.db.prepare('DELETE FROM pending_handoff_commit WHERE session_id = ?').run(sessionId);
    else this.db.prepare('INSERT OR REPLACE INTO pending_handoff_commit VALUES (?, ?)').run(sessionId, token);
  }

  /** Find a sent prompt whose delivery acknowledgement is still pending. */
  pendingHandoff(sessionId: string): string | undefined {
    return this.db.prepare('SELECT token FROM pending_handoff_commit WHERE session_id = ?').get(sessionId)?.token as string | undefined;
  }

  /** Create or update a durable session header record. */
  ensureSession(params: {
    sessionId: string;
    agentId: string;
    conversationId?: string;
    mainRuntime: MainAgentRuntime;
    model?: string | null;
    reasoningEffort?: string | null;
    revision: string;
    cwd: string;
    ownerId: string;
    ownerRef?: string | null;
  }): LedgerSessionRecord {
    const existing = this.getSession(params.sessionId);
    const now = Date.now();
    const normalizedOwnerRef =
      params.ownerRef !== undefined
        ? (params.ownerRef && params.ownerRef.trim() ? params.ownerRef.trim() : null)
        : (existing?.ownerRef ?? null);
    const record: LedgerSessionRecord = {
      sessionId: params.sessionId,
      agentId: params.agentId,
      conversationId: params.conversationId ?? existing?.conversationId ?? '',
      mainRuntime: params.mainRuntime,
      cliSessionId: existing?.cliSessionId ?? null,
      model: params.model !== undefined ? params.model : (existing?.model ?? null),
      reasoningEffort: params.reasoningEffort !== undefined ? params.reasoningEffort : (existing?.reasoningEffort ?? null),
      revision: params.revision ?? existing?.revision ?? '',
      cwd: params.cwd ?? existing?.cwd ?? '',
      ownerId: params.ownerId ?? existing?.ownerId ?? '',
      ownerRef: normalizedOwnerRef,
      configDirty: existing?.configDirty ?? false,
      updatedAt: now,
    };
    this.db
      .prepare(`
        INSERT INTO sessions (
          session_id, agent_id, conversation_id, main_runtime, cli_session_id,
          model, reasoning_effort, revision, cwd, owner_id, owner_ref, config_dirty, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET
          agent_id = excluded.agent_id,
          conversation_id = excluded.conversation_id,
          main_runtime = excluded.main_runtime,
          cli_session_id = excluded.cli_session_id,
          model = excluded.model,
          reasoning_effort = excluded.reasoning_effort,
          revision = excluded.revision,
          cwd = excluded.cwd,
          owner_id = excluded.owner_id,
          owner_ref = excluded.owner_ref,
          config_dirty = excluded.config_dirty,
          updated_at = excluded.updated_at
      `)
      .run(
        record.sessionId,
        record.agentId,
        record.conversationId,
        record.mainRuntime,
        record.cliSessionId,
        record.model,
        record.reasoningEffort,
        record.revision,
        record.cwd,
        record.ownerId,
        record.ownerRef,
        record.configDirty ? 1 : 0,
        record.updatedAt,
      );
    return record;
  }

  /** Read persisted proactive-wake memory/policy deduplication hashes for one session. */
  getWakeMemoryState(sessionId: string): LedgerWakeMemoryState {
    const row = this.db
      .prepare('SELECT last_wake_memory_hash, last_wake_policy_hash, last_wake_cli_session_id FROM sessions WHERE session_id = ?')
      .get(sessionId) as Record<string, unknown> | undefined;
    if (!row) return { memoryHash: null, policyHash: null, cliSessionId: null };
    return {
      memoryHash: typeof row.last_wake_memory_hash === 'string' ? row.last_wake_memory_hash : null,
      policyHash: typeof row.last_wake_policy_hash === 'string' ? row.last_wake_policy_hash : null,
      cliSessionId: typeof row.last_wake_cli_session_id === 'string' ? row.last_wake_cli_session_id : null,
    };
  }

  /** Persist proactive-wake memory/policy deduplication hashes for one session. */
  setWakeMemoryState(sessionId: string, state: LedgerWakeMemoryState): void {
    this.db
      .prepare(`
        UPDATE sessions
        SET last_wake_memory_hash = ?, last_wake_policy_hash = ?, last_wake_cli_session_id = ?
        WHERE session_id = ?
      `)
      .run(state.memoryHash, state.policyHash, state.cliSessionId, sessionId);
  }

  /** Read or initialize durable Dreaming scheduling, task-dedup, and private signal-pool state. */
  getDreamingState(agentId: string): LedgerDreamingStateRecord | undefined {
    const row = this.db.prepare('SELECT * FROM dreaming_state WHERE agent_id = ?').get(agentId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    let integratedTaskContextIds: string[] = [];
    try {
      const parsed = JSON.parse(String(row.integrated_task_context_ids_json ?? '[]'));
      if (Array.isArray(parsed)) integratedTaskContextIds = parsed.filter((id): id is string => typeof id === 'string');
    } catch {
      integratedTaskContextIds = [];
    }
    return {
      agentId: String(row.agent_id),
      activationAt: Number(row.activation_at),
      ...(row.last_attempt != null ? { lastAttempt: Number(row.last_attempt) } : {}),
      ...(row.last_success_automatic != null ? { lastSuccessAutomatic: Number(row.last_success_automatic) } : {}),
      ...(typeof row.last_completed_cycle === 'string' && row.last_completed_cycle ? { lastCompletedCycle: row.last_completed_cycle } : {}),
      ...(typeof row.last_consolidated_cycle === 'string' && row.last_consolidated_cycle ? { lastConsolidatedCycle: row.last_consolidated_cycle } : {}),
      ...(row.retry_at != null ? { retryAt: Number(row.retry_at) } : {}),
      failures: Number(row.failures ?? 0),
      integratedTaskContextIds,
      proactivitySignalsMd: typeof row.proactivity_signals_md === 'string' ? row.proactivity_signals_md : null,
      lastError: typeof row.last_error === 'string' ? row.last_error : null,
      updatedAt: Number(row.updated_at ?? 0),
    };
  }

  /** Upsert durable Dreaming scheduling, task-dedup, and private signal-pool state. */
  saveDreamingState(state: LedgerDreamingStateRecord): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO dreaming_state (
          agent_id, activation_at, last_attempt, last_success_automatic,
          last_completed_cycle, last_consolidated_cycle, retry_at, failures,
          integrated_task_context_ids_json, proactivity_signals_md, last_error, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        state.agentId,
        state.activationAt,
        state.lastAttempt ?? null,
        state.lastSuccessAutomatic ?? null,
        state.lastCompletedCycle ?? null,
        state.lastConsolidatedCycle ?? null,
        state.retryAt ?? null,
        state.failures,
        JSON.stringify(state.integratedTaskContextIds.slice(-512)),
        state.proactivitySignalsMd,
        state.lastError,
        state.updatedAt,
      );
  }

  /** Read the private background proactivity observation pool stored in SQLite (never exposed in memory/). */
  getProactivitySignals(agentId: string): string | null {
    return this.getDreamingState(agentId)?.proactivitySignalsMd ?? null;
  }

  /** Persist or explicitly clear (`null`) the private proactivity observation pool in SQLite. */
  setProactivitySignals(agentId: string, content: string | null, nowMs = Date.now()): void {
    const existing = this.getDreamingState(agentId);
    const normalized = content && content.trim().length > 0 ? content : null;
    this.saveDreamingState({
      agentId,
      activationAt: existing?.activationAt ?? nowMs,
      ...(existing?.lastAttempt !== undefined ? { lastAttempt: existing.lastAttempt } : {}),
      ...(existing?.lastSuccessAutomatic !== undefined ? { lastSuccessAutomatic: existing.lastSuccessAutomatic } : {}),
      ...(existing?.lastCompletedCycle !== undefined ? { lastCompletedCycle: existing.lastCompletedCycle } : {}),
      ...(existing?.lastConsolidatedCycle !== undefined ? { lastConsolidatedCycle: existing.lastConsolidatedCycle } : {}),
      ...(existing?.retryAt !== undefined ? { retryAt: existing.retryAt } : {}),
      failures: existing?.failures ?? 0,
      integratedTaskContextIds: existing?.integratedTaskContextIds ?? [],
      proactivitySignalsMd: normalized,
      lastError: existing?.lastError ?? null,
      updatedAt: nowMs,
    });
  }

  /** Recover latest substantive business event timestamp across restarts in O(1) via indexed session watermark. */
  latestBusinessEventTime(agentId: string): number | undefined {
    const row = this.db
      .prepare('SELECT MAX(last_business_event_time) AS max_time FROM sessions WHERE agent_id = ?')
      .get(agentId) as { max_time?: number | null } | undefined;
    return typeof row?.max_time === 'number' && Number.isFinite(row.max_time) && row.max_time > 0
      ? row.max_time
      : undefined;
  }

  getSession(sessionId: string): LedgerSessionRecord | undefined {
    const row = this.db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(sessionId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return this.mapSessionRow(row);
  }

  listSessionsForAgent(agentId: string): LedgerSessionRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM sessions WHERE agent_id = ? ORDER BY updated_at DESC')
      .all(agentId) as Record<string, unknown>[];
    return rows.map(r => this.mapSessionRow(r));
  }

  private mapSessionRow(row: Record<string, unknown>): LedgerSessionRecord {
    return {
      sessionId: String(row.session_id),
      agentId: String(row.agent_id),
      conversationId: String(row.conversation_id ?? ''),
      mainRuntime: String(row.main_runtime) as MainAgentRuntime,
      cliSessionId: row.cli_session_id ? String(row.cli_session_id) : null,
      model: row.model ? String(row.model) : null,
      reasoningEffort: row.reasoning_effort ? String(row.reasoning_effort) : null,
      revision: String(row.revision ?? ''),
      cwd: String(row.cwd ?? ''),
      ownerId: String(row.owner_id ?? ''),
      ownerRef: typeof row.owner_ref === 'string' && row.owner_ref.trim() ? row.owner_ref.trim() : null,
      configDirty: Number(row.config_dirty) === 1,
      updatedAt: Number(row.updated_at ?? 0),
    };
  }

  updateCliSessionId(sessionId: string, cliSessionId: string | null): void {
    this.db
      .prepare('UPDATE sessions SET cli_session_id = ?, updated_at = ? WHERE session_id = ?')
      .run(cliSessionId, Date.now(), sessionId);
  }

  setConfigDirty(sessionId: string, dirty: boolean): void {
    this.db
      .prepare('UPDATE sessions SET config_dirty = ?, updated_at = ? WHERE session_id = ?')
      .run(dirty ? 1 : 0, Date.now(), sessionId);
  }

  updateModelAndEffort(sessionId: string, model: string | null | undefined, reasoningEffort: string | null | undefined): void {
    const current = this.getSession(sessionId);
    if (!current) return;
    this.db
      .prepare('UPDATE sessions SET model = ?, reasoning_effort = ?, updated_at = ? WHERE session_id = ?')
      .run(
        model !== undefined ? model : current.model,
        reasoningEffort !== undefined ? reasoningEffort : current.reasoningEffort,
        Date.now(),
        sessionId,
      );
  }

  /** Allocate the next strictly sequential per-session sequence number (0-based, matching DSH/RuntimeWorkPage) and append an event. */
  appendEvent(sessionId: string, turn: number, type: string, data: Record<string, unknown>, time = Date.now()): RuntimeEvent {
    const row = this.db.prepare('SELECT COALESCE(MAX(seq), -1) AS max_seq FROM events WHERE session_id = ?').get(sessionId) as {
      max_seq: number;
    };
    const seq = Number(row.max_seq) + 1;
    const trackBusinessTime = isBusinessActivityEvent(type, data) && Number.isFinite(time) && time > 0;
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare('INSERT INTO events (session_id, seq, turn, time, type, payload_json) VALUES (?, ?, ?, ?, ?, ?)')
        .run(sessionId, seq, turn, time, type, JSON.stringify(data));
      if (trackBusinessTime) {
        this.db
          .prepare(`
            UPDATE sessions
            SET last_business_event_time = MAX(COALESCE(last_business_event_time, 0), ?)
            WHERE session_id = ?
          `)
          .run(time, sessionId);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return { seq, time, type, data };
  }

  /** Return the highest 0-based sequence number for a session (-1 if empty). */
  headSeq(sessionId: string): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(seq), -1) AS max_seq FROM events WHERE session_id = ?').get(sessionId) as {
      max_seq: number;
    };
    return Number(row.max_seq);
  }

  /** Protect mixed external or worker callbacks even when another input in the turn was interactive. */
  restartChannel(sessionId: string, turn: number): string | undefined {
    const inputs = this.db.prepare(`SELECT json_extract(payload_json,'$.source.channel') AS channel
      FROM events WHERE session_id=? AND turn=? AND type='user/message' ORDER BY seq`).all(sessionId, turn);
    const channels = ['inbox', 'proactive_review', 'proactive_nightly', 'schedule', 'cron', 'heartbeat', 'runtime-recovery'];
    return inputs.length && inputs.every(input => channels.includes(String(input.channel)))
      ? String(inputs[0].channel) : undefined;
  }

  /** Only restart the turn whose driver we actually interrupted. */
  turnCancelled(sessionId: string, turn: number): boolean {
    const row = this.db.prepare(`SELECT json_extract(payload_json,'$.reason.kind') AS kind FROM events
      WHERE session_id=? AND turn=? AND type='turn/end' ORDER BY seq DESC LIMIT 1`).get(sessionId, turn);
    return row?.kind === 'cancelled';
  }

  /** Return the highest turn number for a session (0 if empty). */
  latestTurn(sessionId: string): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(turn), 0) AS max_turn FROM events WHERE session_id = ?').get(sessionId) as {
      max_turn: number;
    };
    return Number(row.max_turn);
  }

  /** Withdraw only unstarted Inbox notifications so a later turn cannot confer a false success. */
  withdrawQueuedInbox(sessionId: string): void {
    this.db.prepare(`
      UPDATE inputs SET status = 'withdrawn'
      WHERE session_id = ? AND status = 'accepted' AND seq IN (
        SELECT seq FROM events WHERE session_id = ? AND type = 'agent/inbox/spliced'
          AND json_extract(payload_json, '$.inserted[0].source.channel') = 'inbox'
      )
    `).run(sessionId, sessionId);
  }

  /** End started, unfinished turns once when rebuilding a cold session. Queued inputs have no turn/start. */
  settleInterruptedTurns(sessionId: string): void {
    this.withdrawQueuedInbox(sessionId);
    const rows = this.db.prepare(`
      SELECT turn FROM events WHERE session_id = ? AND type IN ('turn/start', 'turn/end')
      GROUP BY turn HAVING SUM(type = 'turn/end') = 0
    `).all(sessionId);
    if (!rows.length) return;
    const runs = this.listModelRuns(sessionId);
    for (const { turn } of rows) {
      const reason = { kind: 'interrupted' };
      this.appendEvent(sessionId, Number(turn), 'turn/end', { turn, reason });
      const run = runs.find(item => item.turn === turn);
      if (run) this.upsertModelRun(sessionId, { ...run, state: 'completed', terminal: reason });
    }
  }

  /** Record durable input acceptance for idempotency (`session.lookup` / `session.submit`). */
  recordInput(params: {
    inputId: string;
    sessionId: string;
    seq: number;
    turn: number;
    content: unknown;
    status?: 'accepted' | 'withdrawn';
    acceptedAt?: number;
  }): LedgerInputReceipt {
    const acceptedAt = params.acceptedAt ?? Date.now();
    const status = params.status ?? 'accepted';
    const contentJson = JSON.stringify(params.content ?? []);
    this.db
      .prepare(`
        INSERT OR REPLACE INTO inputs (input_id, session_id, seq, turn, status, content_json, accepted_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(params.inputId, params.sessionId, params.seq, params.turn, status, contentJson, acceptedAt);
    return {
      inputId: params.inputId,
      sessionId: params.sessionId,
      seq: params.seq,
      turn: params.turn,
      status,
      contentJson,
      acceptedAt,
    };
  }

  /** Persist durable proof that the model produced valid output at or after the latest session event seq. */
  recordTurnModelOutput(sessionId: string, turn: number): void {
    this.db
      .prepare(`
        INSERT INTO turn_model_output (session_id, turn, last_output_seq)
        VALUES (?, ?, COALESCE((SELECT MAX(seq) FROM events WHERE session_id = ?), 0))
        ON CONFLICT(session_id, turn) DO UPDATE SET last_output_seq = MAX(last_output_seq, excluded.last_output_seq)
      `)
      .run(sessionId, turn, sessionId);
  }

  /** Check whether `(sessionId, turn)` observed valid model output at or after `minSeq`. */
  hasTurnModelOutput(sessionId: string, turn: number, minSeq = 0): boolean {
    const flagged = this.db
      .prepare('SELECT 1 FROM turn_model_output WHERE session_id = ? AND turn = ? AND last_output_seq >= ? LIMIT 1')
      .get(sessionId, turn, minSeq);
    if (flagged) return true;
    const eventRow = this.db
      .prepare("SELECT 1 FROM events WHERE session_id = ? AND turn = ? AND seq > ? AND type IN ('assistant/message', 'tool/call') LIMIT 1")
      .get(sessionId, turn, minSeq);
    return Boolean(eventRow);
  }

  lookupInput(sessionId: string, inputId: string): {
    accepted: boolean;
    pending: boolean;
    acceptedSeq?: number;
    consumedSeq?: number;
    turn?: number;
    turns?: number[];
    terminal?: { kind: string };
    providerDelivered?: boolean;
    hostInterrupted?: boolean;
  } {
    const row = this.db
      .prepare('SELECT seq, turn, status FROM inputs WHERE session_id = ? AND input_id = ?')
      .get(sessionId, inputId) as { seq: number; turn: number; status: string } | undefined;
    if (!row || row.status !== 'accepted') return { accepted: false, pending: false };
    const seq = Number(row.seq);
    const turn = Number(row.turn);
    const hasModelOutput = this.hasTurnModelOutput(sessionId, turn, seq);
    const endRow = this.db
      .prepare("SELECT payload_json FROM events WHERE session_id = ? AND turn = ? AND type = 'turn/end' ORDER BY seq DESC LIMIT 1")
      .get(sessionId, turn) as { payload_json: string } | undefined;
    if (!endRow) {
      return {
        accepted: true,
        pending: true,
        acceptedSeq: seq,
        consumedSeq: seq,
        turn,
        turns: [turn],
        providerDelivered: hasModelOutput,
      };
    }
    const parsed = JSON.parse(endRow.payload_json) as { reason?: { kind?: string } };
    const kind = typeof parsed.reason?.kind === 'string' && parsed.reason.kind ? parsed.reason.kind : 'completed';
    return {
      accepted: true,
      pending: false,
      acceptedSeq: seq,
      consumedSeq: seq,
      turn,
      turns: [turn],
      terminal: { kind },
      providerDelivered: kind === 'completed' || hasModelOutput,
      ...(kind === 'interrupted' ? { hostInterrupted: true } : {}),
    };
  }

  upsertModelRun(sessionId: string, run: ModelRunProjection): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO model_runs (session_id, run_id, turn, payload_json, updated_at)
        VALUES (?, ?, ?, ?, ?)
      `)
      .run(sessionId, run.id, run.turn, JSON.stringify(run), Date.now());
  }

  listModelRuns(sessionId: string): ModelRunProjection[] {
    const rows = this.db
      .prepare('SELECT payload_json FROM model_runs WHERE session_id = ? ORDER BY turn ASC, updated_at ASC')
      .all(sessionId) as { payload_json: string }[];
    return rows.map(r => JSON.parse(r.payload_json) as ModelRunProjection);
  }

  modelVersion(sessionId: string): string {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt, COALESCE(MAX(updated_at), 0) AS max_u FROM model_runs WHERE session_id = ?')
      .get(sessionId) as { cnt: number; max_u: number };
    return `${row.cnt}:${row.max_u}`;
  }

  /** Record a worker change event for WorkSync projection. */
  recordWorkerChange(sessionId: string, change: LedgerWorkerChange): void {
    const list = this.pendingWorkerChanges.get(sessionId) ?? [];
    list.push(change);
    this.pendingWorkerChanges.set(sessionId, list);
  }

  confirmWorkerChanges(sessionId: string, confirmed: readonly { workerId: string; id: string }[]): void {
    const list = this.pendingWorkerChanges.get(sessionId);
    if (!list?.length) return;
    const keys = new Set(confirmed.map(c => `${c.workerId}:${c.id}`));
    const remaining = list.filter(item => !keys.has(`${item.workerId}:${item.id}`));
    if (remaining.length) this.pendingWorkerChanges.set(sessionId, remaining);
    else this.pendingWorkerChanges.delete(sessionId);
  }

  recordInboxDelivered(sessionId: string, inputIds: readonly string[]): void {
    if (!inputIds.length) return;
    const stmt = this.db.prepare('INSERT OR IGNORE INTO pending_inbox_delivered (session_id, input_id) VALUES (?, ?)');
    for (const id of inputIds) {
      if (id) stmt.run(sessionId, id);
    }
  }

  confirmInboxDelivered(sessionId: string, inputIds: readonly string[]): void {
    if (!inputIds.length) return;
    const stmt = this.db.prepare('DELETE FROM pending_inbox_delivered WHERE session_id = ? AND input_id = ?');
    for (const id of inputIds) {
      if (id) stmt.run(sessionId, id);
    }
  }

  /** List durable unconfirmed `inboxDelivered` input IDs for one session (bounded page). */
  listPendingInboxDelivered(sessionId: string, limit = 256): string[] {
    const rows = this.db
      .prepare('SELECT input_id FROM pending_inbox_delivered WHERE session_id = ? ORDER BY rowid ASC LIMIT ?')
      .all(sessionId, limit) as Array<{ input_id: string }>;
    return rows.map(row => String(row.input_id));
  }

  /** Check whether a session still has unconfirmed `inboxDelivered` acknowledgements. */
  hasPendingInboxDelivered(sessionId: string): boolean {
    return Boolean(
      this.db.prepare('SELECT 1 FROM pending_inbox_delivered WHERE session_id = ? LIMIT 1').get(sessionId),
    );
  }

  /** Read events strictly after `afterSeq` (default -1 so 0-based seq=0 is returned on initial sync). */
  readEvents(sessionId: string, afterSeq = -1, limit = 500): { events: RuntimeEvent[]; throughSeq: number; more: boolean } {
    const startSeq = Math.max(-1, afterSeq);
    const rows = this.db
      .prepare('SELECT seq, time, type, payload_json FROM events WHERE session_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?')
      .all(sessionId, startSeq, limit + 1) as Array<{ seq: number; time: number; type: string; payload_json: string }>;
    const more = rows.length > limit;
    const slice = more ? rows.slice(0, limit) : rows;
    const events: RuntimeEvent[] = slice.map(r => ({
      seq: Number(r.seq),
      time: Number(r.time),
      type: String(r.type),
      data: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
    }));
    const throughSeq = events.length > 0 ? events.at(-1)!.seq : startSeq;
    return { events, throughSeq, more };
  }

  /** Build a contract-valid `RuntimeWorkPage` for `session.work.root`. */
  workRootPage(sessionId: string, afterSeq = -1, stoppedRevision?: number): RuntimeWorkPage {
    const normalizedAfter = Math.max(-1, afterSeq);
    const { events, throughSeq, more } = this.readEvents(sessionId, normalizedAfter);
    const workerChanges = this.pendingWorkerChanges.get(sessionId);
    const inboxDelivered = stoppedRevision === undefined ? this.listPendingInboxDelivered(sessionId) : [];
    return {
      durable: true,
      events,
      modelRuns: this.listModelRuns(sessionId),
      modelVersion: this.modelVersion(sessionId),
      throughSeq: events.length > 0 ? throughSeq : normalizedAfter,
      more,
      ...(workerChanges?.length ? { workerChanges: workerChanges as unknown as RuntimeWorkPage['workerChanges'] } : {}),
      ...(inboxDelivered.length ? { inboxDelivered } : {}),
    };
  }

  /** Build a contract-valid `RuntimeWorkPage` for `session.work.child` (e.g. Dreaming maintenance child sessions). */
  workChildPage(childSessionId: string, afterSeq = -1): RuntimeWorkPage {
    const normalizedAfter = Math.max(-1, afterSeq);
    const { events, throughSeq, more } = this.readEvents(childSessionId, normalizedAfter);
    return {
      durable: true,
      events,
      modelRuns: this.listModelRuns(childSessionId),
      modelVersion: this.modelVersion(childSessionId),
      throughSeq: events.length > 0 ? throughSeq : normalizedAfter,
      more,
    };
  }

  /** Persist or update a durable Dreaming run header and review without adding it to foreground `sessions`. */
  upsertDreamingRun(params: {
    runId: string;
    agentId: string;
    rootSessionId: string;
    childSessionId: string;
    status: string;
    review: Record<string, unknown>;
    updatedAt?: number;
  }): void {
    const updatedAt = params.updatedAt ?? Date.now();
    this.db
      .prepare(`
        INSERT OR REPLACE INTO dreaming_runs (
          run_id, agent_id, root_session_id, child_session_id, status, review_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        params.runId,
        params.agentId,
        params.rootSessionId,
        params.childSessionId,
        params.status,
        JSON.stringify(params.review),
        updatedAt,
      );
  }

  /** Look up a persisted Dreaming run by its maintenance `childSessionId`. */
  getDreamingRunByChild(childSessionId: string): LedgerDreamingRunRecord | undefined {
    const row = this.db
      .prepare('SELECT * FROM dreaming_runs WHERE child_session_id = ?')
      .get(childSessionId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return this.mapDreamingRunRow(row);
  }

  /** List persisted Dreaming runs for `agentId`, optionally narrowed to one `rootSessionId`. */
  listDreamingRuns(agentId: string, rootSessionId?: string): LedgerDreamingRunRecord[] {
    const rows = (rootSessionId
      ? this.db
          .prepare('SELECT * FROM dreaming_runs WHERE agent_id = ? AND root_session_id = ? ORDER BY updated_at ASC')
          .all(agentId, rootSessionId)
      : this.db
          .prepare('SELECT * FROM dreaming_runs WHERE agent_id = ? ORDER BY updated_at ASC')
          .all(agentId)) as Record<string, unknown>[];
    return rows.map(row => this.mapDreamingRunRow(row));
  }

  private mapDreamingRunRow(row: Record<string, unknown>): LedgerDreamingRunRecord {
    return {
      runId: String(row.run_id),
      agentId: String(row.agent_id),
      rootSessionId: String(row.root_session_id),
      childSessionId: String(row.child_session_id),
      status: String(row.status),
      review: JSON.parse(String(row.review_json)) as Record<string, unknown>,
      updatedAt: Number(row.updated_at ?? 0),
    };
  }

  /** Persist an unacknowledged knowledge fact for `knowledge.facts` recovery across restarts. */
  putKnowledgeFact(fact: Record<string, unknown>, createdAt = Date.now()): void {
    const factId = typeof fact.id === 'string' ? fact.id : '';
    const agentId = typeof fact.agentId === 'string' ? fact.agentId : '';
    if (!factId || !agentId) return;
    this.db
      .prepare(`
        INSERT OR REPLACE INTO knowledge_facts (fact_id, agent_id, payload_json, created_at)
        VALUES (?, ?, ?, ?)
      `)
      .run(factId, agentId, JSON.stringify(fact), createdAt);
  }

  /** List unacknowledged persisted knowledge facts for `agentId`. */
  listKnowledgeFacts(agentId: string): Record<string, unknown>[] {
    const rows = this.db
      .prepare('SELECT payload_json FROM knowledge_facts WHERE agent_id = ? ORDER BY created_at ASC')
      .all(agentId) as Array<{ payload_json: string }>;
    return rows.map(row => JSON.parse(String(row.payload_json)) as Record<string, unknown>);
  }

  /** Remove an acknowledged knowledge fact (retaining Dreaming review history for Work idempotency). */
  acknowledgeKnowledgeFact(factId: string): boolean {
    const res = this.db.prepare('DELETE FROM knowledge_facts WHERE fact_id = ?').run(factId);
    return Number(res.changes ?? 0) > 0;
  }

  /** Build `RuntimePublicationEvidence` for `session.publication`. */
  publicationEvidence(sessionId: string, afterSeq: number, callId?: string, readIds: readonly string[] = []): RuntimePublicationEvidence {
    const head = this.headSeq(sessionId);
    const rows = this.db
      .prepare('SELECT seq, turn, time, type, payload_json FROM events WHERE session_id = ? AND seq > ? ORDER BY seq ASC')
      .all(sessionId, Math.max(-1, afterSeq)) as Array<{
      seq: number;
      turn: number;
      time: number;
      type: string;
      payload_json: string;
    }>;
    const readSet = new Set(readIds);
    let call: { turn: number; seq: number } | undefined;
    const reads: RuntimeEvent[] = [];
    for (const r of rows) {
      const data = JSON.parse(r.payload_json) as Record<string, unknown>;
      if (callId && r.type === 'tool/call' && data.callId === callId) {
        call = { turn: Number(r.turn), seq: Number(r.seq) };
      }
      if (r.type === 'tool/result') {
        const msg = data.message as { toolCallId?: string } | undefined;
        if (readSet.size === 0 || (msg?.toolCallId && readSet.has(msg.toolCallId))) {
          reads.push({ seq: Number(r.seq), time: Number(r.time), type: r.type, data });
        }
      }
    }
    return {
      durable: true,
      ...(call ? { call } : {}),
      reads,
      throughSeq: head,
      head,
    };
  }

  /** Enqueue a passive/queued context item into `pending_context` for injection on the next turn. */
  enqueuePendingContext(item: PendingContextItem): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO pending_context (input_id, session_id, kind, conversation_id, payload_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(
        item.inputId,
        item.sessionId,
        item.kind,
        item.conversationId,
        JSON.stringify(item.payload),
        item.createdAt,
      );
  }

  listPendingContext(sessionId: string): PendingContextItem[] {
    const rows = this.db
      .prepare('SELECT * FROM pending_context WHERE session_id = ? ORDER BY created_at ASC')
      .all(sessionId) as Array<Record<string, unknown>>;
    return rows.map(r => ({
      inputId: String(r.input_id),
      sessionId: String(r.session_id),
      kind: String(r.kind) as PendingContextItem['kind'],
      conversationId: r.conversation_id ? String(r.conversation_id) : null,
      payload: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
      createdAt: Number(r.created_at),
    }));
  }

  removePendingContext(inputIds: readonly string[]): void {
    if (!inputIds.length) return;
    const stmt = this.db.prepare('DELETE FROM pending_context WHERE input_id = ?');
    for (const id of inputIds) stmt.run(id);
  }

  removePendingContextForConversation(sessionId: string, conversationId: string): string[] {
    const rows = this.db
      .prepare('SELECT input_id FROM pending_context WHERE session_id = ? AND conversation_id = ?')
      .all(sessionId, conversationId) as Array<{ input_id: string }>;
    const ids = rows.map(r => String(r.input_id));
    this.removePendingContext(ids);
    return ids;
  }

  /** Exclude withdrawn inputs and Inbox calls from future consolidation without rewriting Work history. */
  restrictDreamingSource(change: { sessionId: string; inputId?: string; toolCallId?: string }): void {
    this.dreamingIndex.restrictSource(change);
  }

  /** Freeze eligible facts in ledger insertion order, including paired host results from open turns. */
  dreamingBatch(
    agentId: string,
    refs: DreamingReferences,
    policy?: SourceEligibility,
    request?: DreamingRequest,
    excludeTaskContextIds?: ReadonlySet<string>,
  ) {
    return this.dreamingIndex.dreamingBatch(agentId, refs, policy, request, excludeTaskContextIds);
  }

  /** Acknowledge only the frozen source keys, in a single durable SQLite operation. */
  confirmDreamingBatch(keys: readonly string[]): void {
    this.dreamingIndex.confirmBatch(keys);
  }

  /** Build a bounded summary (<= maxBytes) of recent user/assistant/tool exchanges for handoff or rehydration. */
  recentConversationSummary(sessionId: string, maxBytes = 6_000, beforeTurn = Number.MAX_SAFE_INTEGER): string {
    const rows = this.db
      .prepare(`
        SELECT seq, turn, time, type, payload_json FROM events
        WHERE session_id = ? AND turn < ? AND type IN ('user/message', 'assistant/message', 'tool/call')
        ORDER BY seq DESC LIMIT 60
      `)
      .all(sessionId, beforeTurn) as Array<{ seq: number; turn: number; time: number; type: string; payload_json: string }>;
    rows.reverse();
    const lines: string[] = [];
    for (const r of rows) {
      const data = JSON.parse(r.payload_json) as Record<string, unknown>;
      if (r.type === 'user/message') {
        const source = data.source as { channel?: string; kind?: string; represents?: { name?: string } } | undefined;
        if (source?.channel === 'inbox') continue;
        const text = extractTextFromBlocks(data.content);
        const role = source?.kind === 'system'
          ? `system:${source.channel}`
          : source?.kind === 'represented'
            ? `user (represented${source.represents?.name ? `=${source.represents.name}` : ''})`
            : 'user';
        if (text) lines.push(`[${role}] ${text.slice(0, 400)}`);
      } else if (r.type === 'assistant/message') {
        const msg = data.message as { content?: unknown } | undefined;
        const text = extractTextFromBlocks(msg?.content);
        if (text) lines.push(`[assistant] ${text.slice(0, 500)}`);
      } else if (r.type === 'tool/call') {
        lines.push(`[tool] ${String(data.name ?? 'unknown')}`);
      }
    }
    const joined = lines.join('\n');
    const buf = Buffer.from(joined, 'utf8');
    if (buf.byteLength <= maxBytes) return joined;
    return buf.subarray(buf.byteLength - maxBytes).toString('utf8');
  }

  /** Export a human-readable session transcript to `<agentHome>/exports/<safeSessionId>.txt`. */
  exportTranscript(sessionId: string): string {
    const safeStem = sessionId.replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '_').replace(/[. ]+$/, '') || 'session';
    const fileStem = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(safeStem.split('.')[0] ?? safeStem) ? `_${safeStem}` : safeStem;
    const outPath = join(this.agentHome, 'exports', `${fileStem}.txt`);
    mkdirSync(dirname(outPath), { recursive: true });
    const rows = this.db
      .prepare('SELECT seq, turn, time, type, payload_json FROM events WHERE session_id = ? ORDER BY seq ASC')
      .all(sessionId) as Array<{ seq: number; turn: number; time: number; type: string; payload_json: string }>;
    const lines: string[] = [`# Session ${sessionId}`, ''];
    for (const r of rows) {
      const ts = new Date(Number(r.time)).toISOString();
      const data = JSON.parse(r.payload_json) as Record<string, unknown>;
      if (r.type === 'user/message') {
        lines.push(`[${ts}] USER (turn ${r.turn}): ${extractTextFromBlocks(data.content)}`);
      } else if (r.type === 'assistant/message') {
        const msg = data.message as { content?: unknown } | undefined;
        lines.push(`[${ts}] ASSISTANT (turn ${r.turn}): ${extractTextFromBlocks(msg?.content)}`);
      } else if (r.type === 'tool/call') {
        lines.push(`[${ts}] TOOL CALL (turn ${r.turn}): ${String(data.name ?? '')}`);
      } else if (r.type === 'tool/result') {
        const msg = data.message as { toolCallId?: string; isError?: boolean; content?: unknown } | undefined;
        lines.push(
          `[${ts}] TOOL RESULT (turn ${r.turn}, ${msg?.isError ? 'error' : 'ok'}): ${extractTextFromBlocks(msg?.content).slice(0, 400)}`,
        );
      }
    }
    writeFileSync(outPath, lines.join('\n') + '\n', 'utf8');
    return outPath;
  }

  /** Collect all local attachment paths currently referenced in `pending_context` (used by media LRU GC). */
  referencedPendingPaths(): Set<string> {
    const rows = this.db.prepare('SELECT payload_json FROM pending_context').all() as Array<{ payload_json: string }>;
    const out = new Set<string>();
    const scan = (val: unknown) => {
      if (typeof val === 'string') {
        if (val.includes('downloads/inbox') || val.includes('downloads\\inbox')) out.add(val);
        return;
      }
      if (Array.isArray(val)) {
        for (const item of val) scan(item);
        return;
      }
      if (val && typeof val === 'object') {
        for (const v of Object.values(val as Record<string, unknown>)) scan(v);
      }
    };
    for (const r of rows) {
      try {
        scan(JSON.parse(r.payload_json));
      } catch {
        // Ignore malformed payload.
      }
    }
    return out;
  }

  close(): void {
    this.db.close();
  }
}

const NON_BUSINESS_ACTIVITY_CHANNELS = new Set([
  'proactive_review',
  'proactive_nightly',
  'heartbeat',
  'dreaming-receipt',
]);

function isBusinessActivityEvent(type: string, data: Record<string, unknown>): boolean {
  if (type === 'tool/result') return true;
  if (type !== 'user/message') return false;
  const source = data.source;
  const channel =
    source && typeof source === 'object' && !Array.isArray(source) && typeof (source as Record<string, unknown>).channel === 'string'
      ? ((source as Record<string, unknown>).channel as string)
      : '';
  return !NON_BUSINESS_ACTIVITY_CHANNELS.has(channel);
}

function extractTextFromBlocks(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map(block => {
      if (!block || typeof block !== 'object') return '';
      const rec = block as Record<string, unknown>;
      return typeof rec.text === 'string' ? rec.text : '';
    })
    .filter(Boolean)
    .join('\n');
}
