import { Buffer } from 'node:buffer';
import type { DatabaseSync } from 'node:sqlite';
import { reclaimSqliteSpace } from './sqlite.js';
import {
  decodeWorkEvent,
  resolveMaintenanceRuntime,
  workRedactedType,
  type DecodedWorkEvent,
  type WorkJournalEvent,
} from '@nano/product-contracts';
import type { NodeParams, NodeReply } from '@nano/product-contracts/node-rpc';
import {
  skeletonizeWorkItemPayload,
  utf8Bytes,
  WORK_STORAGE_BOUNDS,
} from '@nano/product-contracts/work-payload-bounds';

import { writeTransaction } from './sqlite.js';

const ACTIVE_TURN_STATUSES = new Set(['running', 'waiting_permission']);
const MAX_RPC_RESPONSE_BYTES = 1024 * 1024; // 1 MiB safety ceiling for node.work.query replies
const PREVIEW_BYTES = WORK_STORAGE_BOUNDS.skeletonItemMaxBytes;

const DURABLE_DEDUP_TYPES = new Set([
  'session_registered',
  'session_linked',
  'self_evolution_review',
]);

function isDurableDedupEvent(event: WorkJournalEvent): boolean {
  if (DURABLE_DEDUP_TYPES.has(event.type)) return true;
  if (
    event.event_id.endsWith(':registered') ||
    event.event_id.startsWith('dreaming:') ||
    event.event_id.startsWith('knowledge-run:')
  ) {
    return true;
  }
  return false;
}

function workTerminalStatus(kind: string, payload: Record<string, unknown>): string {
  if (typeof payload.status === 'string' && payload.status) return payload.status;
  if (kind === 'run_failed' || payload.error) return 'failed';
  if (kind === 'run_cancelled') return 'cancelled';
  if (payload.stop_reason === 'cancelled' || payload.stop_reason === 'interrupted') return String(payload.stop_reason);
  return payload.completed === false ? 'failed' : 'completed';
}

type SessionRow = {
  session_id: string;
  root_agent_id: string;
  scope: string;
  parent_session_id: string | null;
  runtime: string | null;
  runtime_display_name: string | null;
  retired: number;
  supersedes_session_id: string | null;
  payload: string;
  updated_at: string;
};

type TurnRow = {
  session_id: string;
  turn_id: string;
  root_agent_id: string;
  seq: number;
  status: string;
  origin: string | null;
  started_at: string | null;
  finished_at: string | null;
  payload: string;
  bytes: number;
};

type ItemRow = {
  session_id: string;
  turn_id: string;
  item_id: string;
  root_agent_id: string;
  seq: number;
  revision: number;
  kind: string;
  observed_at: string | null;
  payload: string;
  bytes: number;
};

export interface NodeWorkPruneStats {
  prunedTurns: number;
  prunedJournalRows: number;
  journalFloor: number;
}

/** Authoritative Node-side bounded Work projection tables & O(log N) query engine sharing global.sqlite3. */
export class NodeWorkStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => number,
  ) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS node_work_sessions(
        session_id TEXT PRIMARY KEY,
        root_agent_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        parent_session_id TEXT,
        runtime TEXT,
        runtime_display_name TEXT,
        retired INTEGER NOT NULL DEFAULT 0,
        supersedes_session_id TEXT,
        payload TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS node_work_sessions_root ON node_work_sessions(root_agent_id, scope);
      CREATE TABLE IF NOT EXISTS node_work_turns(
        session_id TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        root_agent_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        status TEXT NOT NULL,
        origin TEXT,
        started_at TEXT,
        finished_at TEXT,
        payload TEXT NOT NULL,
        bytes INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(session_id, turn_id)
      );
      CREATE INDEX IF NOT EXISTS node_work_turns_session_seq ON node_work_turns(session_id, seq DESC);
      CREATE INDEX IF NOT EXISTS node_work_turns_root_seq ON node_work_turns(root_agent_id, seq DESC);
      CREATE TABLE IF NOT EXISTS node_work_items(
        session_id TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        root_agent_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        revision INTEGER NOT NULL,
        kind TEXT NOT NULL,
        observed_at TEXT,
        payload TEXT NOT NULL,
        bytes INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(session_id, turn_id, item_id)
      );
      CREATE INDEX IF NOT EXISTS node_work_items_turn_seq ON node_work_items(session_id, turn_id, seq);
      CREATE INDEX IF NOT EXISTS node_work_items_turn_rev ON node_work_items(session_id, turn_id, revision);
      CREATE INDEX IF NOT EXISTS node_work_items_root ON node_work_items(root_agent_id);
      CREATE INDEX IF NOT EXISTS node_work_items_control_seq ON node_work_items(root_agent_id, session_id, seq DESC) WHERE turn_id='';
      CREATE TABLE IF NOT EXISTS node_work_reply_anchors(
        root_agent_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        PRIMARY KEY(root_agent_id, message_id)
      );
      CREATE TABLE IF NOT EXISTS node_work_event_dedup(
        event_id TEXT PRIMARY KEY,
        root_agent_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        kind TEXT NOT NULL,
        durable INTEGER NOT NULL DEFAULT 0,
        observed_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS node_work_event_dedup_root ON node_work_event_dedup(root_agent_id);
      CREATE INDEX IF NOT EXISTS node_work_event_dedup_ephemeral ON node_work_event_dedup(observed_at) WHERE durable=0;
    `);
    this.backfillFromJournalIfEmpty();
    // Older projections discarded links arriving before child registration.
    // Recover only surviving Dreaming turns whose original parent is still present.
    if (!this.db.prepare("SELECT 1 FROM metadata WHERE key='dreaming_links_v1'").get()) {
      this.db.exec(`INSERT OR IGNORE INTO node_work_sessions(session_id,root_agent_id,scope,parent_session_id,payload,updated_at)
        SELECT t.session_id,t.root_agent_id,'subagent',p.session_id,json_extract(j.event,'$.payload'),p.updated_at
        FROM journal j JOIN node_work_sessions p ON p.session_id=json_extract(j.event,'$.session_id')
          AND p.root_agent_id=json_extract(j.event,'$.root_agent_id') AND p.scope='global_main'
        JOIN node_work_turns t ON t.session_id=json_extract(j.event,'$.payload.child_session_id')
          AND t.root_agent_id=p.root_agent_id AND t.origin='dreaming'
        WHERE json_valid(j.event) AND json_extract(j.event,'$.type')='session_linked'
          AND json_extract(j.event,'$.payload.parent_session_id')=p.session_id;
        INSERT OR IGNORE INTO metadata VALUES('dreaming_links_v1','1')`);
    }
    this.purgeOrphanUnknownTurns();
  }

  /** Reclaim legacy orphan `status='unknown'` turns missing lifecycle timestamps (either session-less or revived Dreaming fragments). */
  private purgeOrphanUnknownTurns(): void {
    const orphans = this.db
      .prepare(`SELECT t.session_id, t.turn_id
        FROM node_work_turns t
        LEFT JOIN node_work_sessions s ON s.session_id=t.session_id
        WHERE t.status='unknown' AND t.started_at IS NULL AND t.finished_at IS NULL
          AND (s.session_id IS NULL OR (json_extract(s.payload,'$.maintenance_kind')='dreaming' AND t.origin IS NULL))`)
      .all() as { session_id: string; turn_id: string }[];
    if (orphans.length === 0) return;
    writeTransaction(this.db, () => {
      const delItems = this.db.prepare('DELETE FROM node_work_items WHERE session_id=? AND turn_id=?');
      const delTurn = this.db.prepare('DELETE FROM node_work_turns WHERE session_id=? AND turn_id=?');
      for (const row of orphans) {
        delItems.run(row.session_id, row.turn_id);
        delTurn.run(row.session_id, row.turn_id);
      }
      // Reclaim orphaned reply anchors in a single pass with PK lookups into node_work_turns.
      this.db
        .prepare(`DELETE FROM node_work_reply_anchors
          WHERE NOT EXISTS (
            SELECT 1 FROM node_work_turns t
            WHERE t.session_id = node_work_reply_anchors.session_id
              AND t.turn_id = node_work_reply_anchors.turn_id
          )`)
        .run();
    });
  }

  /** Monotonic local projection sequence preserved across journal rollovers. */
  nextProjectionSeq(journalSeq: number): number {
    const meta = this.db.prepare('SELECT value FROM metadata WHERE key=?').get('projection_seq') as { value: string } | undefined;
    const prev = meta ? Number(meta.value) : 0;
    const next = Math.max(prev + 1, journalSeq);
    this.db
      .prepare('INSERT INTO metadata VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run('projection_seq', String(next));
    return next;
  }

  hasDedupEvent(eventId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM node_work_event_dedup WHERE event_id=?').get(eventId);
  }

  /** Return whether a projected turn row is currently retained in `node_work_turns`. */
  hasTurn(sessionId: string, turnId: string): boolean {
    return !!this.db
      .prepare('SELECT 1 FROM node_work_turns WHERE session_id=? AND turn_id=?')
      .get(sessionId, turnId);
  }

  /** One-time backfill from existing pre-upgrade journal rows when node_work_sessions/turns are empty. */
  private backfillFromJournalIfEmpty(): void {
    const hasData = this.db.prepare('SELECT 1 FROM node_work_sessions UNION ALL SELECT 1 FROM node_work_turns LIMIT 1').get();
    if (hasData) return;
    const countRow = this.db.prepare('SELECT count(*) AS n FROM journal').get() as { n: number };
    if (!countRow.n) return;
    const rows = this.db.prepare('SELECT seq, event FROM journal ORDER BY seq').all() as { seq: number; event: string }[];
    for (const row of rows) {
      try {
        const decoded = decodeWorkEvent(JSON.parse(row.event));
        if (decoded.event.type === workRedactedType) continue;
        this.project(decoded, row.seq);
      } catch {
        // Ignore malformed legacy rows during best-effort backfill.
      }
    }
    const maxSeq = rows.at(-1)?.seq ?? 0;
    if (maxSeq > 0) {
      this.db
        .prepare('INSERT INTO metadata VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=max(CAST(metadata.value AS INTEGER),CAST(excluded.value AS INTEGER))')
        .run('projection_seq', String(maxSeq));
    }
  }

  /** Project a single bounded journal event into node_work_* tables inside the caller's transaction. */
  project(decoded: DecodedWorkEvent, localSeq: number): void {
    const { event: e, fact } = decoded;
    if (e.type === workRedactedType) return;
    const nowMs = this.now();
    const observedAt = e.observed_at ?? new Date(nowMs).toISOString();
    const p = e.payload;
    const kind = e.type;
    const session = e.session_id;
    const root = e.root_agent_id;

    // Record dedup entry for restart-safe event_id idempotency even after 3-day journal prune.
    this.db
      .prepare('INSERT OR IGNORE INTO node_work_event_dedup(event_id,root_agent_id,seq,kind,durable,observed_at) VALUES(?,?,?,?,?,?)')
      .run(e.event_id, root, localSeq, kind, isDurableDedupEvent(e) ? 1 : 0, nowMs);

    // Maintain permanent node_work_sessions metadata.
    if (fact?.type === 'session_registered') {
      const prior = this.db.prepare('SELECT payload,retired,supersedes_session_id FROM node_work_sessions WHERE session_id=?').get(session) as
        | { payload: string; retired: number; supersedes_session_id: string | null }
        | undefined;
      const merged = { ...(prior ? JSON.parse(prior.payload) : {}), ...fact.payload, session_id: session };
      const retired = fact.payload.retired === true ? 1 : prior?.retired ?? 0;
      const supersedes = fact.payload.supersedes_session_id ?? prior?.supersedes_session_id ?? null;
      this.db
        .prepare(`INSERT INTO node_work_sessions(session_id,root_agent_id,scope,parent_session_id,runtime,runtime_display_name,retired,supersedes_session_id,payload,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(session_id) DO UPDATE SET scope=excluded.scope,parent_session_id=coalesce(excluded.parent_session_id,node_work_sessions.parent_session_id),
          runtime=coalesce(excluded.runtime,node_work_sessions.runtime),runtime_display_name=coalesce(excluded.runtime_display_name,node_work_sessions.runtime_display_name),
          retired=excluded.retired,supersedes_session_id=coalesce(excluded.supersedes_session_id,node_work_sessions.supersedes_session_id),
          payload=excluded.payload,updated_at=excluded.updated_at`)
        .run(
          session,
          root,
          fact.payload.scope,
          fact.payload.parent_session_id ?? null,
          fact.payload.runtime ?? null,
          fact.payload.runtime_display_name ?? null,
          retired,
          supersedes,
          JSON.stringify(merged),
          observedAt,
        );
      return;
    }

    if (fact?.type === 'session_linked') {
      const childId = fact.payload.child_session_id;
      if (fact.payload.maintenance_kind === 'dreaming') {
        if (session !== fact.payload.parent_session_id) return;
        this.db.prepare(`INSERT INTO node_work_sessions(session_id,root_agent_id,scope,parent_session_id,runtime,payload,updated_at)
          VALUES(?,?,'subagent',?,?,?,?)
          ON CONFLICT(session_id) DO UPDATE SET payload=json_patch(payload,excluded.payload),
            runtime=coalesce(runtime,excluded.runtime),updated_at=excluded.updated_at
          WHERE root_agent_id=excluded.root_agent_id AND scope='subagent' AND parent_session_id=excluded.parent_session_id`)
          .run(childId, root, session, fact.payload.runtime ?? null, JSON.stringify(fact.payload), observedAt);
        return;
      }
      const existing = this.db.prepare('SELECT payload FROM node_work_sessions WHERE session_id=?').get(childId) as { payload: string } | undefined;
      if (existing) {
        const merged = { ...JSON.parse(existing.payload), parent_session_id: fact.payload.parent_session_id, ...(fact.payload.parent_tool_call_id ? { parent_tool_call_id: fact.payload.parent_tool_call_id } : {}), ...(fact.payload.title ? { title: fact.payload.title } : {}), ...(fact.payload.maintenance_kind ? { maintenance_kind: fact.payload.maintenance_kind } : {}), ...(fact.payload.maintenance_stage ? { maintenance_stage: fact.payload.maintenance_stage } : {}) };
        this.db.prepare('UPDATE node_work_sessions SET parent_session_id=?,payload=?,updated_at=? WHERE session_id=?').run(fact.payload.parent_session_id, JSON.stringify(merged), observedAt, childId);
      }
      return;
    }

    if (fact?.type === 'worker_state') {
      const prior = this.db.prepare('SELECT payload FROM node_work_sessions WHERE session_id=?').get(session) as { payload: string } | undefined;
      const merged = {
        ...(prior ? JSON.parse(prior.payload) : {}),
        session_id: session,
        scope: 'worker',
        parent_session_id: fact.payload.parent_session_id,
        parent_tool_call_id: fact.payload.call_id,
        runtime: fact.payload.runtime,
        ...(fact.payload.runtime_display_name ? { runtime_display_name: fact.payload.runtime_display_name } : {}),
        title: fact.payload.title,
        status: fact.payload.status,
      };
      this.db
        .prepare(`INSERT INTO node_work_sessions(session_id,root_agent_id,scope,parent_session_id,runtime,runtime_display_name,retired,supersedes_session_id,payload,updated_at)
          VALUES(?,?,'worker',?,?,?,0,NULL,?,?)
          ON CONFLICT(session_id) DO UPDATE SET parent_session_id=excluded.parent_session_id,runtime=excluded.runtime,
          runtime_display_name=coalesce(excluded.runtime_display_name,node_work_sessions.runtime_display_name),
          payload=excluded.payload,updated_at=excluded.updated_at`)
        .run(session, root, fact.payload.parent_session_id, fact.payload.runtime, fact.payload.runtime_display_name ?? null, JSON.stringify(merged), observedAt);
    }

    // Record reply anchor on message_sent.
    if (fact?.type === 'message_sent' && typeof p.message_id === 'string' && p.message_id && e.turn_id) {
      this.db
        .prepare('INSERT OR REPLACE INTO node_work_reply_anchors(root_agent_id,message_id,session_id,turn_id,seq) VALUES(?,?,?,?,?)')
        .run(root, p.message_id, session, e.turn_id, localSeq);
    }

    // Determine turnId (mirrors apps/im-server/src/work-records.ts:436-477).
    const workerUsage = fact?.type === 'worker_state' ? fact.payload.turn_usage : undefined;
    let turnId = workerUsage?.turn_id ?? e.turn_id ?? undefined;
    let terminalWorker: string | undefined;
    if (fact?.type === 'worker_state' && !workerUsage) {
      if (fact.payload.runtime === 'dsh' || !['completed', 'failed', 'interrupted'].includes(fact.payload.status)) return;
      const active = this.db
        .prepare("SELECT turn_id FROM node_work_turns WHERE session_id=? AND status IN ('running','waiting_permission','unknown') ORDER BY seq DESC LIMIT 1")
        .get(session) as { turn_id: string } | undefined;
      if (!active) return;
      turnId = active.turn_id;
      terminalWorker = fact.payload.status;
    }
    if (!turnId && typeof p.run_id === 'string' && !['cron_trigger', 'cron_delivery'].includes(kind)) {
      const byRun = this.db
        .prepare("SELECT turn_id FROM node_work_turns WHERE session_id=? AND json_extract(payload,'$.run_id')=? ORDER BY seq DESC LIMIT 1")
        .get(session, p.run_id) as { turn_id: string } | undefined;
      turnId = byRun?.turn_id;
    }
    if (!turnId) {
      if (['control_result', 'recording_degraded', 'model_fallback', 'cron_trigger', 'cron_delivery'].includes(kind)) {
        const serialized = JSON.stringify(p);
        this.db
          .prepare('INSERT OR REPLACE INTO node_work_items(session_id,turn_id,item_id,root_agent_id,seq,revision,kind,observed_at,payload,bytes) VALUES(?,?,?,?,?,?,?,?,?,?)')
          .run(session, '', e.event_id, root, localSeq, localSeq, kind, e.observed_at ?? null, serialized, utf8Bytes(serialized));
      }
      return;
    }

    const priorTurn = this.db
      .prepare('SELECT seq,payload FROM node_work_turns WHERE session_id=? AND turn_id=?')
      .get(session, turnId) as { seq: number; payload: string } | undefined;
    const turn: Record<string, unknown> = priorTurn
      ? (JSON.parse(priorTurn.payload) as Record<string, unknown>)
      : { session_id: session, turn_id: turnId, status: 'unknown', usage: null, source_refs: [] };

    if (fact?.type === 'inbox_wake_admitted') {
      turn.trigger = { kind: 'inbox', submission_id: fact.payload.submission_id };
    }
    if (fact?.type === 'turn_started' || fact?.type === 'turn_start') {
      const fp = fact.payload;
      Object.assign(turn, {
        status: 'running',
        origin: fp.origin,
        trigger: fp.trigger,
        job_id: fp.trigger?.job_id,
        model_id: fp.model_id ?? fp.model,
        run_id: fp.run_id,
        started_at: fp.started_at ?? e.observed_at,
      });
    }
    const wasEnded = turn.finished_at != null;
    const ended =
      fact?.type === 'turn_end' ||
      fact?.type === 'run_completed' ||
      fact?.type === 'run_failed' ||
      fact?.type === 'run_cancelled';
    if (ended) {
      const fp = fact.payload;
      Object.assign(turn, {
        status: workTerminalStatus(kind, fp),
        finished_at: fp.finished_at ?? observedAt,
        elapsed_ms: fp.elapsed_ms ?? fp.duration_ms,
        error: fp.error,
        model_id: fp.model ?? turn.model_id,
      });
      if (turn.origin === 'dreaming') {
        if (typeof fp.tool_count === 'number' && Number.isSafeInteger(fp.tool_count) && fp.tool_count >= 0) turn.tool_count = fp.tool_count;
        if (fp.model_request_state === 'none' || fp.model_request_state === 'requested') turn.model_request_state = fp.model_request_state;
      }
      if (fp.usage) {
        turn.usage = {
          ...fp.usage,
          context_used: fp.usage.context_used ?? fp.usage.prompt_tokens,
          output: fp.usage.output ?? fp.usage.completion_tokens,
          context_window: fp.context_window ?? fp.usage.context_window,
        };
      }
    }
    if (terminalWorker) {
      turn.status = terminalWorker;
      turn.finished_at = observedAt;
    }
    if (workerUsage) {
      if (!wasEnded) {
        turn.status = 'ended';
        turn.finished_at = observedAt;
      }
      const curUsage = (turn.usage && typeof turn.usage === 'object' ? turn.usage : {}) as Record<string, unknown>;
      if (workerUsage.total_tokens !== null && (turn.status === 'ended' || curUsage.total_tokens === undefined)) {
        turn.usage = { ...curUsage, total_tokens: workerUsage.total_tokens };
      }
    }
    if (fact?.type === 'model_selected') turn.model_id = fact.payload.model;
    if (kind === 'permission_request') turn.status = 'waiting_permission';
    if (fact?.type === 'permission_resolved' && turn.status === 'waiting_permission') {
      const otherPending = this.db
        .prepare("SELECT 1 FROM node_work_items WHERE session_id=? AND turn_id=? AND kind='permission' AND item_id!=? AND json_extract(payload,'$.status')='pending'")
        .get(session, turnId, `permission:${fact.payload.request_id}`);
      turn.status = otherPending ? 'waiting_permission' : 'running';
    }
    if (p.source_refs) turn.source_refs = p.source_refs;

    const turnSeq = priorTurn?.seq ?? localSeq;
    const serializedTurn = JSON.stringify(turn);
    this.db
      .prepare(`INSERT INTO node_work_turns(session_id,turn_id,root_agent_id,seq,status,origin,started_at,finished_at,payload,bytes)
        VALUES(?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(session_id,turn_id) DO UPDATE SET status=excluded.status,origin=coalesce(excluded.origin,node_work_turns.origin),
        started_at=coalesce(excluded.started_at,node_work_turns.started_at),finished_at=coalesce(excluded.finished_at,node_work_turns.finished_at),
        payload=excluded.payload,bytes=excluded.bytes`)
      .run(
        session,
        turnId,
        root,
        turnSeq,
        String(turn.status ?? 'unknown'),
        typeof turn.origin === 'string' ? turn.origin : null,
        typeof turn.started_at === 'string' ? turn.started_at : null,
        typeof turn.finished_at === 'string' ? turn.finished_at : null,
        serializedTurn,
        utf8Bytes(serializedTurn),
      );

    if (workerUsage || terminalWorker) return;
    if (['turn_started', 'turn_start', 'model_selected', 'turn_end', 'tool_result_committed', 'turn_input_committed', 'run_heartbeat', 'inbox_wake_admitted'].includes(kind)) {
      return;
    }

    let itemKind = kind;
    let itemId = e.event_id;
    let call: string | undefined;
    switch (fact?.type) {
      case 'tool_start':
      case 'tool_end':
      case 'draft_withheld':
      case 'message_sent':
      case 'dispatch_confirmed':
      case 'inbox_read_committed':
        call = fact.payload.call_id ?? fact.payload.tool_call_id;
        if (call) {
          itemKind = 'tool';
          itemId = `tool:${call}`;
        }
        break;
      case 'permission_request':
      case 'permission_resolved':
        itemKind = 'permission';
        itemId = `permission:${fact.payload.request_id}`;
        break;
      case 'message':
      case 'message_delta':
      case 'text_delta':
        if (fact.payload.message_id) itemId = `message:${fact.payload.message_id}`;
        break;
    }

    const oldItem = this.db
      .prepare('SELECT seq,payload FROM node_work_items WHERE session_id=? AND turn_id=? AND item_id=?')
      .get(session, turnId, itemId) as { seq: number; payload: string } | undefined;
    const itemPayload: Record<string, unknown> = oldItem ? (JSON.parse(oldItem.payload) as Record<string, unknown>) : {};

    if (itemKind === 'tool') {
      if (fact?.type === 'tool_start' || fact?.type === 'tool_end') {
        const fp = fact.payload;
        Object.assign(itemPayload, fp, {
          input: fp.arguments ?? itemPayload.input ?? {},
          reason: fp.reason_code,
          id: call,
          status: kind === 'tool_start' ? 'running' : fp.error || fp.is_error ? 'failed' : 'completed',
          output: fp.presentation?.summary ?? itemPayload.output,
          name: fp.name ?? fp.tool_name ?? itemPayload.name ?? 'tool',
        });
        for (const key of ['label', 'summary', 'detail', 'emoji'] as const) {
          if (fp.presentation && fp.presentation[key] !== undefined) itemPayload[key] = fp.presentation[key];
        }
      } else {
        const facts = Array.isArray(itemPayload.work_facts) ? (itemPayload.work_facts as unknown[]) : [];
        facts.push({ type: kind, ...p });
        itemPayload.work_facts = facts;
      }
    } else if (fact?.type === 'permission_request' || fact?.type === 'permission_resolved') {
      const fp = fact.payload;
      Object.assign(itemPayload, fp.permission_request ?? fp, {
        lifecycle_revision: fp.lifecycle_revision ?? fp.permission_request?.lifecycle_revision,
        status: kind === 'permission_resolved' ? 'resolved' : 'pending',
      });
    } else if (fact?.type === 'message_delta' || fact?.type === 'text_delta') {
      itemPayload.text = String(itemPayload.text ?? '') + String(fact.payload.text ?? fact.payload.delta ?? '');
    } else {
      Object.assign(itemPayload, p);
    }

    const itemSeq = oldItem?.seq ?? localSeq;
    itemPayload.seq = itemSeq;
    const serializedItem = JSON.stringify(itemPayload);
    this.db
      .prepare(`INSERT INTO node_work_items(session_id,turn_id,item_id,root_agent_id,seq,revision,kind,observed_at,payload,bytes)
        VALUES(?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(session_id,turn_id,item_id) DO UPDATE SET payload=excluded.payload,revision=excluded.revision,bytes=excluded.bytes`)
      .run(session, turnId, itemId, root, itemSeq, localSeq, itemKind, e.observed_at ?? null, serializedItem, utf8Bytes(serializedItem));
  }

  /** Resolve delayed maintenance links from the recorded main, even after a switch. */
  mainRuntime(agentId: string, sessionId: string) {
    return (this.db.prepare("SELECT runtime FROM node_work_sessions WHERE root_agent_id=? AND session_id=? AND scope='global_main'")
      .get(agentId, sessionId) as {runtime: import('@nano/product-contracts').MainAgentRuntime | null} | undefined)?.runtime ?? undefined;
  }

  /** Permanent predecessor lineage unaffected by 3-day journal pruning. */
  runtimePredecessors(sessionId: string): string[] {
    const result: string[] = [];
    const stmt = this.db.prepare('SELECT supersedes_session_id FROM node_work_sessions WHERE session_id=?');
    const seen = new Set<string>([sessionId]);
    for (let id = sessionId; ; ) {
      const row = stmt.get(id) as { supersedes_session_id: string | null } | undefined;
      if (!row?.supersedes_session_id || seen.has(row.supersedes_session_id)) break;
      seen.add(row.supersedes_session_id);
      result.push(row.supersedes_session_id);
      id = row.supersedes_session_id;
    }
    return result;
  }

  /** Permanent DSH-native session IDs for Agent deletion cleanup even after 3-day journal pruning. */
  deletionSessionIds(agentId: string): string[] {
    const rows = this.db
      .prepare(`SELECT session_id FROM node_work_sessions WHERE root_agent_id=? AND NOT (scope='worker' AND runtime IS NOT NULL AND runtime != 'dsh')`)
      .all(agentId) as { session_id: string }[];
    return rows.map(r => r.session_id).filter(Boolean);
  }

  /** Return all permanent sessions registered for this node (used to seed a fresh journal on rollover). */
  allRegisteredSessions(): SessionRow[] {
    return this.db.prepare('SELECT * FROM node_work_sessions ORDER BY updated_at ASC').all() as SessionRow[];
  }

  /** Remove all authoritative Work projection rows for a permanently deleted Agent. */
  purgeAgent(agentId: string, sessionIds: readonly string[]): void {
    this.db.prepare('DELETE FROM node_work_items WHERE root_agent_id=?').run(agentId);
    this.db.prepare('DELETE FROM node_work_turns WHERE root_agent_id=?').run(agentId);
    this.db.prepare('DELETE FROM node_work_sessions WHERE root_agent_id=?').run(agentId);
    this.db.prepare('DELETE FROM node_work_reply_anchors WHERE root_agent_id=?').run(agentId);
    this.db.prepare('DELETE FROM node_work_event_dedup WHERE root_agent_id=?').run(agentId);
    for (const sid of sessionIds) {
      this.db.prepare('DELETE FROM node_work_items WHERE session_id=?').run(sid);
      this.db.prepare('DELETE FROM node_work_turns WHERE session_id=?').run(sid);
      this.db.prepare('DELETE FROM node_work_sessions WHERE session_id=?').run(sid);
    }
  }

  /**
   * Enforce per-agent projection quotas (500 turns / 25 MiB) and 3-day acked raw journal pruning.
   * Never evicts genuinely active turns (`running` / `waiting_permission`) or unacked journal entries;
   * guarantees a floor of newest `global_main` turns so active or child bloat cannot empty main history,
   * evicts orphan/incomplete `unknown` turns first, and preserves monotonic `journal_seq` and `journal_floor`.
   *
   * Args:
   *   throughSeq: Highest journal sequence acknowledged by IM (upper bound for raw journal pruning).
   *   options: Optional overrides for clock (`nowMs`), `maxTurnsPerAgent`, `maxBytesPerAgent`,
   *     `minMainTurnsPerAgent` (default `20` clamped to `maxTurnsPerAgent`; `0` disables the floor),
   *     `journalRetainMs`, and `maxJournalDeleteRows` (optional per-call batch cap for smooth periodic cleanup).
   *
   * Returns:
   *   Counts of pruned turns and raw journal rows along with the updated `journalFloor`.
   */
  prune(
    throughSeq: number,
    options: {
      nowMs?: number;
      maxTurnsPerAgent?: number;
      maxBytesPerAgent?: number;
      minMainTurnsPerAgent?: number;
      journalRetainMs?: number;
      maxJournalDeleteRows?: number;
    } = {},
  ): NodeWorkPruneStats {
    const nowMs = options.nowMs ?? this.now();
    const maxTurns = options.maxTurnsPerAgent ?? WORK_STORAGE_BOUNDS.nodeMaxTurnsPerAgent;
    const maxBytes = options.maxBytesPerAgent ?? WORK_STORAGE_BOUNDS.nodeMaxBytesPerAgent;
    const minMainTurns = Math.max(
      0,
      Math.min(options.minMainTurnsPerAgent ?? WORK_STORAGE_BOUNDS.imSkeletonMainTurns, maxTurns),
    );
    const journalRetainMs = options.journalRetainMs ?? WORK_STORAGE_BOUNDS.nodeJournalRetainMs;

    let prunedTurns = 0;
    const agents = this.db
      .prepare("SELECT DISTINCT root_agent_id FROM node_work_turns UNION SELECT DISTINCT root_agent_id FROM node_work_items WHERE turn_id=''")
      .all() as { root_agent_id: string }[];
    for (const { root_agent_id: agentId } of agents) {
      // Fetch turns newest-first with their session scope, Dreaming metadata, and combined turn + item bytes.
      const turns = this.db
        .prepare(`SELECT t.session_id, t.turn_id, t.seq, t.status, t.origin, t.started_at, t.finished_at,
            s.scope AS session_scope, json_extract(s.payload,'$.maintenance_kind') AS maintenance_kind,
            t.bytes + coalesce((SELECT sum(i.bytes) FROM node_work_items i WHERE i.session_id=t.session_id AND i.turn_id=t.turn_id), 0) AS total_bytes
          FROM node_work_turns t
          LEFT JOIN node_work_sessions s ON s.session_id=t.session_id
          WHERE t.root_agent_id=?
          ORDER BY t.seq DESC`)
        .all(agentId) as {
        session_id: string;
        turn_id: string;
        seq: number;
        status: string;
        origin: string | null;
        started_at: string | null;
        finished_at: string | null;
        session_scope: string | null;
        maintenance_kind: string | null;
        total_bytes: number;
      }[];

      const isOrphanUnknown = (row: (typeof turns)[number]) =>
        row.status === 'unknown'
        && (row.session_scope === null
          || (row.maintenance_kind === 'dreaming'
            && row.origin === null
            && row.started_at === null
            && row.finished_at === null));

      const keyOf = (row: { session_id: string; turn_id: string }) => `${row.session_id}\0${row.turn_id}`;
      const keep = new Set<string>();
      let keptCount = 0;
      let keptBytes = 0;
      let mainKept = 0;
      let mainFloorBytes = 0;

      // 1. Always keep genuinely active turns (`running` / `waiting_permission`).
      for (const row of turns) {
        if (!ACTIVE_TURN_STATUSES.has(row.status)) continue;
        keep.add(keyOf(row));
        keptCount++;
        keptBytes += row.total_bytes;
        if (row.session_scope === 'global_main') mainKept++;
      }

      // 2. Guarantee a floor of newest valid completed `global_main` turns regardless of active/child bloat.
      for (const row of turns) {
        if (mainKept >= minMainTurns) break;
        if (row.session_scope !== 'global_main' || row.status === 'unknown') continue;
        const key = keyOf(row);
        if (keep.has(key)) continue;
        if (mainKept === 0 || mainFloorBytes + row.total_bytes <= maxBytes) {
          keep.add(key);
          keptCount++;
          keptBytes += row.total_bytes;
          mainKept++;
          mainFloorBytes += row.total_bytes;
        }
      }

      // 3. Fill remaining budget newest-first with valid completed turns (both main and child/dreaming).
      for (const row of turns) {
        if (row.status === 'unknown') continue;
        const key = keyOf(row);
        if (keep.has(key)) continue;
        if (keptCount < maxTurns && keptBytes + row.total_bytes <= maxBytes) {
          keep.add(key);
          keptCount++;
          keptBytes += row.total_bytes;
        }
      }

      // 4. Only if budget still remains, keep non-orphan `unknown` turns that still belong to a session.
      //    Session-less orphans and revived Dreaming `unknown` fragments are always evicted.
      for (const row of turns) {
        if (row.status !== 'unknown' || isOrphanUnknown(row)) continue;
        const key = keyOf(row);
        if (keep.has(key)) continue;
        if (keptCount < maxTurns && keptBytes + row.total_bytes <= maxBytes) {
          keep.add(key);
          keptCount++;
          keptBytes += row.total_bytes;
        }
      }

      const toDelete = turns.filter(row => !keep.has(keyOf(row)));
      if (toDelete.length > 0) {
        const delItems = this.db.prepare('DELETE FROM node_work_items WHERE session_id=? AND turn_id=?');
        const delTurn = this.db.prepare('DELETE FROM node_work_turns WHERE session_id=? AND turn_id=?');
        for (const victim of toDelete) {
          delItems.run(victim.session_id, victim.turn_id);
          delTurn.run(victim.session_id, victim.turn_id);
          prunedTurns++;
        }
      }
      // Bound turn-less control/cron records (`turn_id = ''`) per agent to the newest `maxTurns` entries.
      this.db
        .prepare(`DELETE FROM node_work_items
          WHERE root_agent_id=? AND turn_id=''
            AND rowid NOT IN (
              SELECT rowid FROM node_work_items
              WHERE root_agent_id=? AND turn_id=''
              ORDER BY seq DESC LIMIT ?
            )`)
        .run(agentId, agentId, maxTurns);
    }

    // Evict reply anchors whose target turn was pruned or no longer exists.
    this.db
      .prepare(`DELETE FROM node_work_reply_anchors
        WHERE NOT EXISTS (
          SELECT 1 FROM node_work_turns t
          WHERE t.session_id = node_work_reply_anchors.session_id
            AND t.turn_id = node_work_reply_anchors.turn_id
        )`)
      .run();

    // Prune non-durable dedup entries older than 30 days.
    const dedupCutoff = nowMs - 30 * 24 * 60 * 60 * 1000;
    this.db.prepare('DELETE FROM node_work_event_dedup WHERE durable=0 AND observed_at<?').run(dedupCutoff);

    // Prune acknowledged raw journal rows older than journalRetainMs.
    let prunedJournalRows = 0;
    const prevFloor = Number((this.db.prepare('SELECT value FROM metadata WHERE key=?').get('journal_floor') as { value: string } | undefined)?.value ?? 0);
    let journalFloor = prevFloor;
    if (throughSeq > 0) {
      const cutoffIso = new Date(nowMs - journalRetainMs).toISOString();
      // O(1) fast path: if the oldest acked row is missing, non-redacted un-timestamped, or still fresh,
      // no contiguous prefix can be pruned so avoid scanning or parsing any further rows.
      // Legacy `work_redacted` rows with NULL/empty `observed_at` at `seq <= throughSeq` are already
      // acknowledged by IM and must not permanently deadlock journal pruning.
      const firstRow = this.db
        .prepare(
          `SELECT seq, observed_at,
             CASE WHEN (observed_at IS NULL OR observed_at='') AND json_valid(event)=1
               THEN json_extract(event,'$.type')
               ELSE NULL
             END AS null_obs_type
           FROM journal WHERE seq<=? ORDER BY seq ASC LIMIT 1`,
        )
        .get(throughSeq) as { seq: number; observed_at: string | null; null_obs_type: string | null } | undefined;
      let maxPrunable = 0;
      const firstRowPrunable = Boolean(
        firstRow &&
          ((firstRow.observed_at && firstRow.observed_at <= cutoffIso) ||
            ((!firstRow.observed_at || firstRow.observed_at === '') && firstRow.null_obs_type === workRedactedType)),
      );
      if (firstRowPrunable) {
        let scanUpperSeq = throughSeq;
        if (options.maxJournalDeleteRows !== undefined && options.maxJournalDeleteRows > 0) {
          const capped = this.db
            .prepare('SELECT seq FROM journal WHERE seq<=? ORDER BY seq ASC LIMIT 1 OFFSET ?')
            .get(throughSeq, options.maxJournalDeleteRows - 1) as { seq: number } | undefined;
          if (capped && capped.seq < scanUpperSeq) {
            scanUpperSeq = capped.seq;
          }
        }
        // Only prune a contiguous prefix whose timestamps are older than cutoff (or acked legacy work_redacted);
        // non-redacted rows without observed_at and corrupt JSON remain barriers without throwing.
        const barrier = this.db
          .prepare(
            `SELECT seq FROM journal
             WHERE seq<=?
               AND (
                 observed_at>?
                 OR (
                   (observed_at IS NULL OR observed_at='')
                   AND COALESCE(CASE WHEN json_valid(event)=1 THEN json_extract(event,'$.type') END, '')!=?
                 )
               )
             ORDER BY seq ASC LIMIT 1`,
          )
          .get(scanUpperSeq, cutoffIso, workRedactedType) as { seq: number } | undefined;
        maxPrunable = barrier
          ? Number(
              (this.db.prepare('SELECT coalesce(max(seq),0) AS s FROM journal WHERE seq<?').get(barrier.seq) as { s: number }).s,
            )
          : Number(
              (this.db.prepare('SELECT coalesce(max(seq),0) AS s FROM journal WHERE seq<=?').get(scanUpperSeq) as { s: number }).s,
            );
      }
      if (maxPrunable > 0) {
        // Ensure journal_seq watermark is durable before deleting any journal rows.
        const curMax = Number((this.db.prepare('SELECT coalesce(max(seq),0) AS s FROM journal').get() as { s: number }).s);
        this.db
          .prepare('INSERT INTO metadata VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=max(CAST(metadata.value AS INTEGER),CAST(excluded.value AS INTEGER))')
          .run('journal_seq', String(curMax));
        const res = this.db.prepare('DELETE FROM journal WHERE seq<=?').run(maxPrunable);
        prunedJournalRows = Number(res.changes ?? 0);
        journalFloor = Math.max(prevFloor, maxPrunable);
        this.db
          .prepare('INSERT INTO metadata VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=max(CAST(metadata.value AS INTEGER),CAST(excluded.value AS INTEGER))')
          .run('journal_floor', String(journalFloor));
      }
    }

    if (prunedTurns > 0 || prunedJournalRows > 0) {
      reclaimSqliteSpace(this.db);
    }

    return { prunedTurns, prunedJournalRows, journalFloor };
  }

  /** Local projection base offset accumulated across journal rollovers. */
  seqBase(): number {
    return Number((this.db.prepare('SELECT value FROM metadata WHERE key=?').get('projection_seq_base') as { value: string } | undefined)?.value ?? 0);
  }

  /** Serve read-only `node.work.query` RPCs directly from local authoritative tables (<= 1 MiB response). */
  query(request: NodeParams<'node.work.query'>): NodeReply<'node.work.query'> {
    const agentId = request.agent_id;
    if (this.db.prepare('SELECT 1 FROM inbox_deleted_agents WHERE agent_id=?').get(agentId)) {
      return { ok: false, error: 'deleted' };
    }
    // Never shift downward into negative coordinates if IM rolled back or peer agents pushed seqBase higher.
    const delta = Math.max(0, (request.im_seq_offset ?? 0) - this.seqBase());
    const toCanonical = (n: number) => n + delta;
    const toLocal = (n: number) => n - delta;
    const sessionMetaCache = new Map<string, { scope: string; native_trajectory_supported?: boolean; maintenance_title?: string; maintenance_stage?: string }>();
    const sessionMeta = (sessionId: string) => {
      const cached = sessionMetaCache.get(sessionId);
      if (cached) return cached;
      const row = this.db
        .prepare(`SELECT s.scope,s.payload,s.runtime,p.runtime AS parent_runtime,p.session_id AS parent
          FROM node_work_sessions s LEFT JOIN node_work_sessions p ON p.session_id=s.parent_session_id
            AND p.root_agent_id=s.root_agent_id AND p.scope='global_main' WHERE s.session_id=? AND s.root_agent_id=?`)
        .get(sessionId, agentId) as { scope: string; payload: string; runtime: string | null; parent_runtime: string | null; parent: string | null } | undefined;
      const parsed = row ? (JSON.parse(row.payload) as Record<string, unknown>) : {};
      const meta = {
        scope: row?.scope ?? 'global_main',
        native_trajectory_supported: Boolean(row?.parent && resolveMaintenanceRuntime(row.runtime, row.parent_runtime).nativeTrajectorySupported),
        ...(typeof parsed.title === 'string' ? { maintenance_title: parsed.title.slice(0, 240) } : {}),
        ...(typeof parsed.maintenance_stage === 'string' ? { maintenance_stage: parsed.maintenance_stage } : {}),
      };
      sessionMetaCache.set(sessionId, meta);
      return meta;
    };

    const formatItem = (row: ItemRow, previewOnly: boolean) => {
      const parsed = JSON.parse(row.payload) as Record<string, unknown>;
      const canonicalSeq = toCanonical(row.seq);
      const canonicalRev = toCanonical(row.revision);
      const oversized = row.bytes > PREVIEW_BYTES;
      if (previewOnly && oversized) {
        const slim = skeletonizeWorkItemPayload(row.kind, parsed);
        return {
          item_id: row.item_id,
          seq: canonicalSeq,
          revision: canonicalRev,
          kind: row.kind,
          observed_at: row.observed_at,
          payload: { ...slim.payload, seq: canonicalSeq },
          detail_deferred: true as const,
          detail_source: 'node' as const,
        };
      }
      return {
        item_id: row.item_id,
        seq: canonicalSeq,
        revision: canonicalRev,
        kind: row.kind,
        observed_at: row.observed_at,
        payload: { ...parsed, seq: canonicalSeq },
        detail_source: 'node' as const,
      };
    };

    const loadTurnItems = (sessionId: string, turnId: string, limit: number, previewOnly: boolean) => {
      const rows = this.db
        .prepare('SELECT * FROM node_work_items WHERE session_id=? AND turn_id=? ORDER BY seq LIMIT ?')
        .all(sessionId, turnId, limit + 1) as ItemRow[];
      const hasMore = rows.length > limit;
      const slice = rows.slice(0, limit);
      return {
        items: slice.map(r => formatItem(r, previewOnly)),
        next_items_cursor: hasMore && slice.at(-1) ? String(toCanonical(slice.at(-1)!.seq)) : null,
      };
    };

    const standaloneCompactions = (sessionId: string, beforeLocalSeq: number, limit: number) => {
      const rows = this.db
        .prepare(`SELECT * FROM node_work_items
          WHERE root_agent_id=? AND session_id=? AND turn_id='' AND kind='control_result'
            AND json_extract(payload,'$.command')='compact' AND seq<?
          ORDER BY seq DESC LIMIT ?`)
        .all(agentId, sessionId, beforeLocalSeq, limit) as ItemRow[];
      return rows.map(r => {
        const p = JSON.parse(r.payload) as Record<string, unknown>;
        const canonicalSeq = toCanonical(r.seq);
        return {
          session_id: r.session_id,
          turn_id: r.item_id,
          scope: 'global_main',
          seq: canonicalSeq,
          origin: 'context_compaction',
          status: typeof p.status === 'string' ? p.status : 'unknown',
          usage: null,
          source_refs: [],
          started_at: r.observed_at,
          items: [
            {
              item_id: r.item_id,
              seq: canonicalSeq,
              revision: canonicalSeq,
              kind: 'control_result',
              observed_at: r.observed_at,
              detail_source: 'node' as const,
              payload: {
                command: 'compact',
                status: p.status ?? null,
                manual: p.manual === true,
                ...(typeof p.error === 'string' ? { error: p.error.slice(0, 512) } : {}),
                ...(typeof p.duration_ms === 'number' ? { duration_ms: p.duration_ms } : {}),
                ...(typeof p.replaced_tokens === 'number' ? { replaced_tokens: p.replaced_tokens } : {}),
              },
            },
          ],
          next_items_cursor: null,
        };
      });
    };

    const formatTurn = (row: TurnRow, summaryOnly: boolean, separate = false, itemLimit = 40) => {
      const parsed = JSON.parse(row.payload) as Record<string, unknown>;
      const meta = sessionMeta(row.session_id);
      const canonicalSeq = toCanonical(row.seq);
      const base = {
        ...parsed,
        session_id: row.session_id,
        turn_id: row.turn_id,
        scope: meta.scope,
        seq: canonicalSeq,
        status: row.status,
        usage: parsed.usage ?? null,
        source_refs: Array.isArray(parsed.source_refs) ? parsed.source_refs : [],
        ...(row.origin === 'dreaming' ? {native_trajectory_supported: meta.native_trajectory_supported} : {}),
        ...(row.origin === 'dreaming' && meta.maintenance_title ? { maintenance_title: meta.maintenance_title } : {}),
        ...(row.origin === 'dreaming' && meta.maintenance_stage ? { maintenance_stage: meta.maintenance_stage } : {}),
      };
      if (separate) {
        return {
          ...base,
          items: [],
          next_items_cursor: null,
          items_deferred: true,
        };
      }
      if (summaryOnly) {
        const toolCount = (
          this.db
            .prepare("SELECT COUNT(*) AS n FROM node_work_items WHERE session_id=? AND turn_id=? AND kind='tool'")
            .get(row.session_id, row.turn_id) as { n: number }
        ).n;
        return {
          ...base,
          items: [],
          next_items_cursor: null,
          items_deferred: true,
          tool_count: toolCount,
        };
      }
      const loaded = loadTurnItems(row.session_id, row.turn_id, itemLimit, false);
      return {
        ...base,
        items: loaded.items,
        next_items_cursor: loaded.next_items_cursor,
      };
    };

    const fitTurnsWithinBudget = (turnsList: Record<string, unknown>[], nextCursor: string | null, cursorKey: 'turn_id' | 'seq' = 'turn_id') => {
      const fitted: Record<string, unknown>[] = [];
      let total = 256;
      for (let i = 0; i < turnsList.length; i++) {
        const size = utf8Bytes(JSON.stringify(turnsList[i]));
        if (fitted.length > 0 && total + size > MAX_RPC_RESPONSE_BYTES) {
          const prev = fitted.at(-1)!;
          return { turns: fitted, next_cursor: String(prev[cursorKey] ?? nextCursor ?? ''), truncatedByBudget: true };
        }
        fitted.push(turnsList[i]!);
        total += size;
      }
      return { turns: fitted, next_cursor: nextCursor, truncatedByBudget: false };
    };

    const mainSession = (): SessionRow | undefined =>
      this.db
        .prepare("SELECT * FROM node_work_sessions WHERE root_agent_id=? AND scope='global_main' ORDER BY retired ASC, updated_at DESC LIMIT 1")
        .get(agentId) as SessionRow | undefined;

    if (request.action === 'item') {
      const row = this.db
        .prepare('SELECT * FROM node_work_items WHERE root_agent_id=? AND session_id=? AND turn_id=? AND item_id=?')
        .get(agentId, request.session_id, request.turn_id, request.item_id) as ItemRow | undefined;
      if (!row) return { ok: false, error: 'not_found' };
      return { ok: true, data: formatItem(row, false) };
    }

    const hasSession = (sessionId: string) =>
      Boolean(
        this.db
          .prepare('SELECT 1 FROM node_work_sessions WHERE root_agent_id=? AND session_id=?')
          .get(agentId, sessionId),
      );

    if (request.action === 'items') {
      if (!hasSession(request.session_id)) return { ok: false, error: 'not_found' };
      const limit = request.limit ?? 50;
      const previewOnly = request.view_mode === 'preview';
      let rows: ItemRow[];
      if (request.after_revision !== undefined) {
        rows = this.db
          .prepare('SELECT * FROM node_work_items WHERE root_agent_id=? AND session_id=? AND turn_id=? AND revision>? ORDER BY revision, seq LIMIT ?')
          .all(agentId, request.session_id, request.turn_id, toLocal(request.after_revision), limit + 1) as ItemRow[];
      } else if (request.after_seq !== undefined) {
        rows = this.db
          .prepare('SELECT * FROM node_work_items WHERE root_agent_id=? AND session_id=? AND turn_id=? AND seq>? ORDER BY seq LIMIT ?')
          .all(agentId, request.session_id, request.turn_id, toLocal(request.after_seq), limit + 1) as ItemRow[];
      } else {
        rows = this.db
          .prepare('SELECT * FROM node_work_items WHERE root_agent_id=? AND session_id=? AND turn_id=? ORDER BY seq LIMIT ?')
          .all(agentId, request.session_id, request.turn_id, limit + 1) as ItemRow[];
      }
      const hasMore = rows.length > limit;
      const slice = rows.slice(0, limit);
      const formatted = slice.map(r => formatItem(r, previewOnly));
      // Cap total items response to 1 MiB.
      const bounded: typeof formatted = [];
      let bytes = 128;
      for (const item of formatted) {
        const s = utf8Bytes(JSON.stringify(item));
        if (bounded.length > 0 && bytes + s > MAX_RPC_RESPONSE_BYTES) break;
        bounded.push(item);
        bytes += s;
      }
      const truncated = bounded.length < formatted.length;
      const last = bounded.at(-1);
      const maxLocalRev = (
        this.db
          .prepare('SELECT coalesce(max(revision),0) AS r FROM node_work_items WHERE root_agent_id=? AND session_id=? AND turn_id=?')
          .get(agentId, request.session_id, request.turn_id) as { r: number }
      ).r;
      const revision = request.after_revision !== undefined
        ? (last?.revision ?? request.after_revision)
        : (maxLocalRev > 0 ? toCanonical(maxLocalRev) : 0);
      return {
        ok: true,
        data: {
          items: bounded,
          next_cursor: (hasMore || truncated) && last ? String(request.after_revision !== undefined ? last.revision : last.seq) : null,
          revision,
          detail_source: 'node',
        },
      };
    }

    if (request.action === 'controls') {
      if (!hasSession(request.session_id)) return { ok: false, error: 'not_found' };
      const limit = request.limit ?? 50;
      const afterLocalSeq = request.after_seq !== undefined ? toLocal(request.after_seq) : 0;
      const rows = this.db
        .prepare("SELECT * FROM node_work_items WHERE root_agent_id=? AND session_id=? AND turn_id='' AND seq>? ORDER BY seq LIMIT ?")
        .all(agentId, request.session_id, afterLocalSeq, limit + 1) as ItemRow[];
      const hasMore = rows.length > limit;
      const slice = rows.slice(0, limit);
      return {
        ok: true,
        data: {
          items: slice.map(r => formatItem(r, false)),
          next_cursor: hasMore && slice.at(-1) ? String(toCanonical(slice.at(-1)!.seq)) : null,
          detail_source: 'node',
        },
      };
    }

    if (request.action === 'turn') {
      const row = this.db
        .prepare('SELECT * FROM node_work_turns WHERE root_agent_id=? AND session_id=? AND turn_id=?')
        .get(agentId, request.session_id, request.turn_id) as TurnRow | undefined;
      if (!row) return { ok: false, error: 'not_found' };
      const newer = this.db
        .prepare('SELECT turn_id FROM node_work_turns WHERE session_id=? AND seq>? ORDER BY seq ASC LIMIT 1')
        .get(row.session_id, row.seq) as { turn_id: string } | undefined;
      const older = this.db
        .prepare('SELECT turn_id FROM node_work_turns WHERE session_id=? AND seq<? ORDER BY seq DESC LIMIT 1')
        .get(row.session_id, row.seq) as { turn_id: string } | undefined;
      return {
        ok: true,
        data: {
          turn: formatTurn(row, true, true),
          newer_turn_id: newer?.turn_id ?? null,
          older_turn_id: older?.turn_id ?? null,
          detail_source: 'node',
        },
      };
    }

    if (request.action === 'focus') {
      let targetSessionId = request.session_id;
      let targetTurnId = request.turn_id;
      if (request.message_id && (!targetSessionId || !targetTurnId)) {
        const anchor = this.db
          .prepare('SELECT session_id, turn_id FROM node_work_reply_anchors WHERE root_agent_id=? AND message_id=?')
          .get(agentId, request.message_id) as { session_id: string; turn_id: string } | undefined;
        if (anchor) {
          targetSessionId = anchor.session_id;
          targetTurnId = anchor.turn_id;
        }
      }
      if (!targetSessionId || !targetTurnId) return { ok: true, data: { focus: null } };
      const row = this.db
        .prepare('SELECT * FROM node_work_turns WHERE root_agent_id=? AND session_id=? AND turn_id=?')
        .get(agentId, targetSessionId, targetTurnId) as TurnRow | undefined;
      if (!row) return { ok: true, data: { focus: null } };
      const newer = this.db
        .prepare('SELECT turn_id FROM node_work_turns WHERE session_id=? AND seq>? ORDER BY seq ASC LIMIT 1')
        .get(row.session_id, row.seq) as { turn_id: string } | undefined;
      const older = this.db
        .prepare('SELECT turn_id FROM node_work_turns WHERE session_id=? AND seq<? ORDER BY seq DESC LIMIT 1')
        .get(row.session_id, row.seq) as { turn_id: string } | undefined;
      const separate = request.catalog === 'separate';
      return {
        ok: true,
        data: {
          focus: {
            turn: formatTurn(row, true, separate),
            newer_turn_id: newer?.turn_id ?? null,
            older_turn_id: older?.turn_id ?? null,
            detail_source: 'node',
          },
        },
      };
    }

    if (request.action === 'turns') {
      if (!hasSession(request.session_id)) return { ok: false, error: 'not_found' };
      const limit = request.limit ?? 20;
      const summaryOnly = request.view_mode === 'summary';
      const separate = request.catalog === 'separate';
      let beforeLocalSeq = Number.MAX_SAFE_INTEGER;
      if (request.before_turn) {
        const ref = this.db
          .prepare('SELECT seq FROM node_work_turns WHERE root_agent_id=? AND session_id=? AND turn_id=?')
          .get(agentId, request.session_id, request.before_turn) as { seq: number } | undefined;
        const compactRef = !ref && separate
          ? (this.db
              .prepare("SELECT seq FROM node_work_items WHERE root_agent_id=? AND session_id=? AND item_id=? AND turn_id='' AND kind='control_result' AND json_extract(payload,'$.command')='compact'")
              .get(agentId, request.session_id, request.before_turn) as { seq: number } | undefined)
          : undefined;
        const foundSeq = ref?.seq ?? compactRef?.seq;
        if (foundSeq === undefined) return { ok: false, error: 'not_found' };
        beforeLocalSeq = foundSeq;
      }
      const turnRows = this.db
        .prepare('SELECT * FROM node_work_turns WHERE root_agent_id=? AND session_id=? AND seq<? ORDER BY seq DESC LIMIT ?')
        .all(agentId, request.session_id, beforeLocalSeq, limit + 1) as TurnRow[];
      const formattedTurns = turnRows.map(r => formatTurn(r, summaryOnly, separate));
      const merged = separate
        ? [...formattedTurns, ...standaloneCompactions(request.session_id, beforeLocalSeq, limit + 1)].sort(
            (a, b) => Number(b.seq) - Number(a.seq),
          )
        : formattedTurns;
      const hasMore = merged.length > limit;
      const slice = merged.slice(0, limit);
      const nextRow = hasMore ? merged[limit] : undefined;
      const fitted = fitTurnsWithinBudget(slice, hasMore && slice.at(-1) ? String(slice.at(-1)!.turn_id) : null);
      const firstOmitted = fitted.truncatedByBudget ? slice[fitted.turns.length] : nextRow;
      const controlItems = separate
        ? []
        : (
            this.db
              .prepare("SELECT * FROM node_work_items WHERE root_agent_id=? AND session_id=? AND turn_id='' ORDER BY seq DESC LIMIT 100")
              .all(agentId, request.session_id) as ItemRow[]
          )
            .reverse()
            .map(r => formatItem(r, false));
      return {
        ok: true,
        data: {
          turns: fitted.turns,
          control_items: controlItems,
          next_cursor: fitted.next_cursor,
          next_turn_id: firstOmitted ? String(firstOmitted.turn_id) : null,
          next_turn_seq: firstOmitted ? Number(firstOmitted.seq) : null,
          detail_source: 'node',
        },
      };
    }

    // action === 'view'
    const limit = request.limit ?? 20;
    const summaryOnly = request.view_mode === 'summary';
    const separate = request.catalog === 'separate';
    const combined = request.timeline === 'combined';
    const main = request.session_id
      ? (this.db.prepare('SELECT * FROM node_work_sessions WHERE root_agent_id=? AND session_id=?').get(agentId, request.session_id) as SessionRow | undefined)
      : mainSession();
    if (!main) {
      if (request.session_id) return { ok: false, error: 'not_found' };
      return {
        ok: true,
        data: {
          main_session_id: null,
          turns: [],
          control_items: [],
          next_cursor: null,
          next_turn_id: null,
          next_turn_seq: null,
          latest_main_usage: null,
          detail_source: 'node',
        },
      };
    }

    let focusAnchor: { session_id: string; turn_id: string } | null | undefined;
    if (request.message_id) {
      const anchor = this.db
        .prepare('SELECT session_id, turn_id FROM node_work_reply_anchors WHERE root_agent_id=? AND message_id=?')
        .get(agentId, request.message_id) as { session_id: string; turn_id: string } | undefined;
      focusAnchor = anchor ?? null;
    }

    let mergedTurns: Record<string, unknown>[];
    if (combined) {
      const beforeLocalSeq = request.before_seq !== undefined ? toLocal(request.before_seq) : Number.MAX_SAFE_INTEGER;
      const rows = this.db
        .prepare(`WITH RECURSIVE lineage(session_id,supersedes_session_id) AS (
            SELECT session_id,supersedes_session_id FROM node_work_sessions WHERE session_id=? AND scope='global_main' AND retired=0
            UNION
            SELECT p.session_id,p.supersedes_session_id FROM lineage l JOIN node_work_sessions p ON p.session_id=l.supersedes_session_id
            WHERE p.root_agent_id=? AND p.scope='global_main' AND p.retired=1 AND json_extract(p.payload,'$.retired_reason')='runtime_switch'
          )
          SELECT t.* FROM node_work_turns t
          JOIN node_work_sessions s ON s.session_id=t.session_id AND s.root_agent_id=t.root_agent_id
          WHERE t.root_agent_id=? AND (t.session_id=? OR (s.scope='subagent' AND s.parent_session_id IN (SELECT session_id FROM lineage) AND t.origin='dreaming')) AND t.seq<?
          ORDER BY t.seq DESC LIMIT ?`)
        .all(main.session_id, agentId, agentId, main.session_id, beforeLocalSeq, limit + 1) as TurnRow[];
      const compactions = standaloneCompactions(main.session_id, beforeLocalSeq, limit + 1);
      mergedTurns = [...rows.map(r => formatTurn(r, summaryOnly, separate)), ...compactions].sort(
        (a, b) => Number(b.seq) - Number(a.seq),
      );
    } else {
      let beforeLocalSeq = Number.MAX_SAFE_INTEGER;
      if (request.before_turn) {
        const ref = this.db
          .prepare('SELECT seq FROM node_work_turns WHERE root_agent_id=? AND session_id=? AND turn_id=?')
          .get(agentId, main.session_id, request.before_turn) as { seq: number } | undefined;
        const compactRef = !ref && separate
          ? (this.db
              .prepare("SELECT seq FROM node_work_items WHERE root_agent_id=? AND session_id=? AND item_id=? AND turn_id='' AND kind='control_result' AND json_extract(payload,'$.command')='compact'")
              .get(agentId, main.session_id, request.before_turn) as { seq: number } | undefined)
          : undefined;
        const foundSeq = ref?.seq ?? compactRef?.seq;
        if (foundSeq === undefined) return { ok: false, error: 'not_found' };
        beforeLocalSeq = foundSeq;
      } else if (request.before_seq !== undefined) {
        beforeLocalSeq = toLocal(request.before_seq);
      }
      const rows = this.db
        .prepare('SELECT * FROM node_work_turns WHERE root_agent_id=? AND session_id=? AND seq<? ORDER BY seq DESC LIMIT ?')
        .all(agentId, main.session_id, beforeLocalSeq, limit + 1) as TurnRow[];
      const formatted = rows.map(r => formatTurn(r, summaryOnly, separate));
      mergedTurns = separate
        ? [...formatted, ...standaloneCompactions(main.session_id, beforeLocalSeq, limit + 1)].sort(
            (a, b) => Number(b.seq) - Number(a.seq),
          )
        : formatted;
    }

    const latestUsageRow = this.db
      .prepare("SELECT turn_id, payload FROM node_work_turns WHERE session_id=? AND json_type(payload,'$.usage')='object' ORDER BY seq DESC LIMIT 1")
      .get(main.session_id) as { turn_id: string; payload: string } | undefined;
    let latestMainUsage: Record<string, unknown> | null = null;
    if (latestUsageRow) {
      const parsed = JSON.parse(latestUsageRow.payload) as Record<string, unknown>;
      if (parsed.usage && typeof parsed.usage === 'object') {
        latestMainUsage = {
          session_id: main.session_id,
          turn_id: latestUsageRow.turn_id,
          model_id: (parsed.model_id as string | null | undefined) ?? null,
          ...(parsed.usage as Record<string, unknown>),
        };
      }
    }

    const controlItems = separate
      ? []
      : (
          this.db
            .prepare("SELECT * FROM node_work_items WHERE root_agent_id=? AND session_id=? AND turn_id='' ORDER BY seq DESC LIMIT 100")
            .all(agentId, main.session_id) as ItemRow[]
        )
          .reverse()
          .map(r => formatItem(r, false));

    const hasMore = mergedTurns.length > limit;
    const slice = mergedTurns.slice(0, limit);
    const nextRow = hasMore ? mergedTurns[limit] : undefined;
    const cursorValue = hasMore && slice.at(-1)
      ? (combined ? String(slice.at(-1)!.seq) : String(slice.at(-1)!.turn_id))
      : null;
    const fitted = fitTurnsWithinBudget(slice, cursorValue, combined ? 'seq' : 'turn_id');
    const firstOmitted = fitted.truncatedByBudget ? slice[fitted.turns.length] : nextRow;
    return {
      ok: true,
      data: {
        main_session_id: main.session_id,
        turns: fitted.turns,
        control_items: controlItems,
        next_cursor: fitted.next_cursor,
        next_turn_id: firstOmitted ? String(firstOmitted.turn_id) : null,
        next_turn_seq: firstOmitted ? Number(firstOmitted.seq) : null,
        latest_main_usage: latestMainUsage,
        ...(focusAnchor !== undefined ? { focus: focusAnchor } : {}),
        detail_source: 'node',
      },
    };
  }
}
