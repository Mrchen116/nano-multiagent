import type { DatabaseSync } from 'node:sqlite';
import type { RelayInput } from '@nano/product-contracts';
import { writeTransaction } from './sqlite.js';

/** Default unanswered human-message fallback delay (2 minutes, matching Raft worker_v1). */
export const THREAD_FALLBACK_TIMEOUT_MS = 120_000;

export type ThreadDelegationEndReason =
  | 'handback'
  | 'rebind_failed'
  | 'undelegate'
  | 'stop_command'
  | 'stop_word'
  | 'worker_failed'
  | 'worker_interrupted'
  | 'delivery_failed'
  | 'node_restart'
  | 'agent_disabled'
  | 'scope_revoked';

export interface ThreadDelegationRecord {
  agentId: string;
  threadTarget: string;
  conversationId: string;
  threadRootMessageId: string;
  workerId: string;
  label: string;
  runtime: string;
  status: 'active' | 'ended';
  progressSummary: string | null;
  progressUpdatedAt: number | null;
  fallbackReplyBudget: number;
  createdAt: number;
  updatedAt: number;
  endedAt: number | null;
  endReason: ThreadDelegationEndReason | null;
}

export interface ClaimedThreadFallback {
  delegation: ThreadDelegationRecord;
  messageId: string;
  seq: number;
  receivedAt: number;
  input: RelayInput;
}

interface DelegationRow {
  agent_id: string;
  thread_target: string;
  conversation_id: string;
  thread_root_message_id: string;
  worker_id: string;
  label: string;
  runtime: string;
  status: 'active' | 'ended';
  progress_summary: string | null;
  progress_updated_at: number | null;
  fallback_reply_budget: number;
  created_at: number;
  updated_at: number;
  ended_at: number | null;
  end_reason: ThreadDelegationEndReason | null;
}

interface PendingMessageRow {
  agent_id: string;
  thread_target: string;
  worker_id: string;
  message_id: string;
  seq: number;
  sender_type: string;
  payload: string;
  received_at: number;
  delivered_at: number | null;
  consumed_at: number | null;
  fallback_sent_at: number | null;
  answered_at: number | null;
}

function decodeDelegation(row: DelegationRow): ThreadDelegationRecord {
  return {
    agentId: row.agent_id,
    threadTarget: row.thread_target,
    conversationId: row.conversation_id,
    threadRootMessageId: row.thread_root_message_id,
    workerId: row.worker_id,
    label: row.label,
    runtime: row.runtime,
    status: row.status,
    progressSummary: row.progress_summary,
    progressUpdatedAt: row.progress_updated_at,
    fallbackReplyBudget: row.fallback_reply_budget,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    endedAt: row.ended_at,
    endReason: row.end_reason,
  };
}

const LEADING_MENTION_RE = /^(?:(?:<mention\b[^>]*\/>|@[^\s@,:;，：；]+)\s*[,:;，：；]?\s*)+/i;
const ENGLISH_STOP_STANDALONE_RE = /^(?:stop|cancel|never\s+mind|nevermind|abort)[.!。！~～]*$/i;
const ENGLISH_STOP_LEAD_RE = /^(?:stop|cancel|never\s+mind|nevermind|abort)[,;:!.\n，；：！。]/i;
const CHINESE_STOP_STANDALONE_RE = /^(?:停|停下|先停|先停一下|别做了|不用了|算了|取消)(?:吧|啦|啊|了)?[。！!.~～]*$/;
const CHINESE_STOP_LEAD_RE = /^(?:停|停下|先停|先停一下|别做了|不用了|算了|取消)(?:吧|啦|啊|了)?[，。！!,.；;：:\n]/;

/**
 * Check whether human message text is an explicit Raft-style stop phrase.
 *
 * Leading @mentions are stripped before matching. Matches standalone stop phrases
 * or stop phrases immediately followed by sentence-breaking punctuation, while
 * excluding ordinary questions or negated sentences (e.g. "stop the build?", "不要停").
 *
 * Args:
 *   rawText: Raw human message content.
 * Returns:
 *   True when the message explicitly commands an immediate stop/handback.
 */
export function matchDelegatedStopPhrase(rawText: string): boolean {
  if (!rawText) return false;
  const cleaned = rawText.trim().replace(LEADING_MENTION_RE, '').trim();
  if (!cleaned) return false;
  // Pure questions such as "stop?" or "停一下可以吗？" are not imperative stops unless
  // preceded by an explicit break like "停！你在做什么？".
  if (/[?？]$/.test(cleaned) && !/^(?:stop|cancel|never\s+mind|nevermind|abort|停|停下|先停|先停一下|别做了|不用了|算了|取消)(?:吧|啦|啊|了)?[！!.。]/i.test(cleaned)) {
    return false;
  }
  return (
    ENGLISH_STOP_STANDALONE_RE.test(cleaned) ||
    ENGLISH_STOP_LEAD_RE.test(cleaned) ||
    CHINESE_STOP_STANDALONE_RE.test(cleaned) ||
    CHINESE_STOP_LEAD_RE.test(cleaned)
  );
}

/**
 * Durable Node-side authority for Thread-to-Worker direct delegations and pending human messages.
 *
 * Shares the NodeStore SQLite database so routing state, pending message queues,
 * fallback reply budgets, and recovery stay atomic across restarts.
 */
export class ThreadDelegationStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS thread_delegations (
        agent_id TEXT NOT NULL,
        thread_target TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        thread_root_message_id TEXT NOT NULL,
        worker_id TEXT NOT NULL,
        label TEXT NOT NULL,
        runtime TEXT NOT NULL,
        status TEXT NOT NULL,
        progress_summary TEXT,
        progress_updated_at INTEGER,
        fallback_reply_budget INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        ended_at INTEGER,
        end_reason TEXT,
        PRIMARY KEY (agent_id, thread_target, created_at)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS thread_delegations_active_target
        ON thread_delegations(agent_id, thread_target) WHERE status = 'active';
      CREATE UNIQUE INDEX IF NOT EXISTS thread_delegations_active_worker
        ON thread_delegations(agent_id, worker_id) WHERE status = 'active';

      CREATE TABLE IF NOT EXISTS thread_delegation_pending_messages (
        agent_id TEXT NOT NULL,
        thread_target TEXT NOT NULL,
        worker_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        sender_type TEXT NOT NULL,
        payload TEXT NOT NULL,
        received_at INTEGER NOT NULL,
        delivered_at INTEGER,
        consumed_at INTEGER,
        fallback_sent_at INTEGER,
        answered_at INTEGER,
        PRIMARY KEY (agent_id, message_id)
      );
      CREATE INDEX IF NOT EXISTS thread_delegation_pending_due
        ON thread_delegation_pending_messages(agent_id, worker_id, received_at)
        WHERE answered_at IS NULL AND fallback_sent_at IS NULL AND sender_type = 'user';
    `);
    const pendingCols = (db.prepare('PRAGMA table_info(thread_delegation_pending_messages)').all() as { name: string }[]).map(c => c.name);
    if (!pendingCols.includes('consumed_at')) {
      db.exec('ALTER TABLE thread_delegation_pending_messages ADD COLUMN consumed_at INTEGER');
    }
  }

  /** Persist a new active 1:1 thread delegation binding. */
  bind(input: {
    agentId: string;
    threadTarget: string;
    conversationId: string;
    threadRootMessageId: string;
    workerId: string;
    label: string;
    runtime: string;
    now: number;
  }): ThreadDelegationRecord {
    return writeTransaction(this.db, () => {
      const existingTarget = this.activeByTarget(input.agentId, input.threadTarget);
      if (existingTarget) {
        if (existingTarget.workerId === input.workerId) return existingTarget;
        throw new Error(`Thread is already delegated to worker ${existingTarget.workerId} (${existingTarget.label})`);
      }
      const existingWorker = this.activeByWorker(input.agentId, input.workerId);
      if (existingWorker) {
        throw new Error(`Worker ${input.workerId} already holds an active thread delegation`);
      }
      // Guarantee monotonic created_at if the same thread is re-delegated within the same millisecond.
      const latest = this.db
        .prepare('SELECT max(created_at) AS max_ts FROM thread_delegations WHERE agent_id=? AND thread_target=?')
        .get(input.agentId, input.threadTarget) as { max_ts: number | null } | undefined;
      const createdAt = latest?.max_ts != null && latest.max_ts >= input.now ? latest.max_ts + 1 : input.now;
      this.db
        .prepare(`
          INSERT INTO thread_delegations (
            agent_id, thread_target, conversation_id, thread_root_message_id,
            worker_id, label, runtime, status, fallback_reply_budget, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 0, ?, ?)
        `)
        .run(
          input.agentId,
          input.threadTarget,
          input.conversationId,
          input.threadRootMessageId,
          input.workerId,
          input.label,
          input.runtime,
          createdAt,
          createdAt,
        );
      return this.activeByTarget(input.agentId, input.threadTarget)!;
    });
  }

  /** Look up the active delegation for one canonical thread target. */
  activeByTarget(agentId: string, threadTarget: string): ThreadDelegationRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM thread_delegations WHERE agent_id=? AND thread_target=? AND status='active'")
      .get(agentId, threadTarget) as DelegationRow | undefined;
    return row ? decodeDelegation(row) : undefined;
  }

  /** Look up the active delegation held by one Worker ID. */
  activeByWorker(agentId: string, workerId: string): ThreadDelegationRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM thread_delegations WHERE agent_id=? AND worker_id=? AND status='active'")
      .get(agentId, workerId) as DelegationRow | undefined;
    return row ? decodeDelegation(row) : undefined;
  }

  /** Async work from a released binding must not reach a later binding of the same pair. */
  isCurrent(binding: ThreadDelegationRecord): boolean {
    const active = this.activeByTarget(binding.agentId, binding.threadTarget);
    return active?.workerId === binding.workerId && active.createdAt === binding.createdAt;
  }

  /** A failed delivery attempt must not erase the preceding voluntary handback. */
  canRebind(agentId: string, workerId: string, target: string): boolean {
    const last = this.db.prepare(`
      SELECT thread_target, end_reason FROM thread_delegations
      WHERE agent_id=? AND worker_id=? AND (status='active' OR end_reason!='rebind_failed')
      ORDER BY rowid DESC LIMIT 1
    `).get(agentId, workerId);
    return last?.thread_target === target && last.end_reason === 'handback';
  }

  /** List all active delegations owned by one Agent, newest updated first. */
  listActive(agentId: string): ThreadDelegationRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM thread_delegations WHERE agent_id=? AND status='active' ORDER BY updated_at DESC")
      .all(agentId) as unknown as DelegationRow[];
    return rows.map(decodeDelegation);
  }

  /** Check whether a message ID has already been recorded in the delegated pending queue. */
  hasPendingMessage(agentId: string, messageId: string): boolean {
    return !!this.db
      .prepare('SELECT 1 FROM thread_delegation_pending_messages WHERE agent_id=? AND message_id=?')
      .get(agentId, messageId);
  }

  /** Idempotently enqueue an inbound message destined for an active delegated Worker. */
  enqueuePendingMessage(input: {
    agentId: string;
    threadTarget: string;
    workerId: string;
    messageId: string;
    senderType: string;
    payload: RelayInput;
    receivedAt: number;
  }): { inserted: boolean; seq: number } {
    return writeTransaction(this.db, () => {
      const existing = this.db
        .prepare('SELECT seq FROM thread_delegation_pending_messages WHERE agent_id=? AND message_id=?')
        .get(input.agentId, input.messageId) as { seq: number } | undefined;
      if (existing) return { inserted: false, seq: existing.seq };
      const maxRow = this.db
        .prepare('SELECT coalesce(max(seq), 0) AS max_seq FROM thread_delegation_pending_messages WHERE agent_id=?')
        .get(input.agentId) as { max_seq: number };
      const seq = maxRow.max_seq + 1;
      this.db
        .prepare(`
          INSERT INTO thread_delegation_pending_messages (
            agent_id, thread_target, worker_id, message_id, seq, sender_type, payload, received_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          input.agentId,
          input.threadTarget,
          input.workerId,
          input.messageId,
          seq,
          input.senderType,
          JSON.stringify(input.payload),
          input.receivedAt,
        );
      return { inserted: true, seq };
    });
  }

  /** Record that a queued delegated message was delivered to the Worker runtime. */
  markDelivered(agentId: string, messageId: string, deliveredAt: number): void {
    this.db
      .prepare('UPDATE thread_delegation_pending_messages SET delivered_at=coalesce(delivered_at,?) WHERE agent_id=? AND message_id=?')
      .run(deliveredAt, agentId, messageId);
  }

  /**
   * Record that delegated messages were actually consumed by the Worker's model context.
   *
   * Args:
   *   agentId: Owner Agent ID.
   *   workerId: Active delegated Worker ID.
   *   threadTarget: Canonical delegated thread target.
   *   messageIds: Candidate IM message IDs reported by `worker.thread.consumed`.
   *   consumedAt: UTC timestamp in milliseconds.
   * Returns:
   *   Matched message IDs belonging to this `(agentId, workerId, threadTarget)` queue.
   */
  markConsumed(
    agentId: string,
    workerId: string,
    threadTarget: string,
    messageIds: readonly string[],
    consumedAt: number,
  ): string[] {
    const unique = [...new Set(messageIds.filter(id => typeof id === 'string' && id.length > 0))];
    if (!unique.length) return [];
    const encoded = JSON.stringify(unique);
    return writeTransaction(this.db, () => {
      const rows = this.db
        .prepare(`
          SELECT message_id FROM thread_delegation_pending_messages
          WHERE agent_id=? AND worker_id=? AND thread_target=? AND message_id IN (SELECT value FROM json_each(?))
        `)
        .all(agentId, workerId, threadTarget, encoded) as { message_id: string }[];
      if (!rows.length) return [];
      this.db
        .prepare(`
          UPDATE thread_delegation_pending_messages
          SET consumed_at=coalesce(consumed_at,?)
          WHERE agent_id=? AND worker_id=? AND thread_target=? AND message_id IN (SELECT value FROM json_each(?))
        `)
        .run(consumedAt, agentId, workerId, threadTarget, encoded);
      return rows.map(row => row.message_id);
    });
  }

  /**
   * Select delegated message IDs eligible for receipt advancement after a successful `thread_reply`.
   *
   * Strictly includes ONLY messages proven consumed by the worker model (`consumed_at IS NOT NULL`)
   * or explicitly quoted by `reply_to_message_id` — never unconsumed messages merely transported
   * (`delivered_at`) while the worker was formulating an earlier reply.
   */
  collectReplyReadReceiptIds(
    agentId: string,
    workerId: string,
    threadTarget: string,
    replyToMessageId?: string,
  ): string[] {
    const replyTo = replyToMessageId ?? null;
    const rows = this.db
      .prepare(`
        SELECT message_id FROM thread_delegation_pending_messages
        WHERE agent_id=? AND worker_id=? AND thread_target=?
          AND (
            consumed_at IS NOT NULL
            OR (? IS NOT NULL AND message_id=?)
          )
      `)
      .all(agentId, workerId, threadTarget, replyTo, replyTo) as { message_id: string }[];
    return rows.map(row => row.message_id);
  }

  /** Silently overwrite the single-line progress summary on an active delegation. */
  updateProgress(agentId: string, workerId: string, summary: string, now: number): ThreadDelegationRecord | undefined {
    return writeTransaction(this.db, () => {
      const active = this.activeByWorker(agentId, workerId);
      if (!active) return undefined;
      this.db
        .prepare("UPDATE thread_delegations SET progress_summary=?, progress_updated_at=?, updated_at=? WHERE agent_id=? AND worker_id=? AND status='active'")
        .run(summary, now, now, agentId, workerId);
      return this.activeByWorker(agentId, workerId);
    });
  }

  /**
   * Atomically settle pending messages answered by a Worker `thread_reply` call.
   *
   * When consumption tracking or an explicit `replyToMessageId` identifies the answered message(s),
   * unconsumed concurrent messages (`consumed_at IS NULL`) remain unsettled so a subsequent crash or
   * handback still replays them to the main Agent's Inbox instead of silently dropping them.
   */
  settlePendingOnReply(
    agentId: string,
    workerId: string,
    replyAt: number,
    replyToMessageId?: string,
  ): string[] {
    return writeTransaction(this.db, () => {
      const active = this.activeByWorker(agentId, workerId);
      if (!active) return [];
      const replyTo = replyToMessageId ?? null;
      const candidates = this.db
        .prepare(`
          SELECT message_id, consumed_at FROM thread_delegation_pending_messages
          WHERE agent_id=? AND worker_id=? AND thread_target=? AND answered_at IS NULL AND received_at <= ?
        `)
        .all(agentId, workerId, active.threadTarget, replyAt) as { message_id: string; consumed_at: number | null }[];
      const hasKnownConsumedOrTarget = candidates.some(
        row => row.consumed_at !== null || (replyTo !== null && row.message_id === replyTo),
      );
      const settled = hasKnownConsumedOrTarget
        ? candidates.filter(row => row.consumed_at !== null || (replyTo !== null && row.message_id === replyTo))
        : candidates;
      const ids = settled.map(row => row.message_id);
      if (ids.length > 0) {
        this.db
          .prepare(`
            UPDATE thread_delegation_pending_messages SET answered_at=?
            WHERE agent_id=? AND worker_id=? AND thread_target=?
              AND answered_at IS NULL
              AND message_id IN (SELECT value FROM json_each(?))
          `)
          .run(replyAt, agentId, workerId, active.threadTarget, JSON.stringify(ids));
      }
      this.db
        .prepare("UPDATE thread_delegations SET updated_at=? WHERE agent_id=? AND worker_id=? AND status='active'")
        .run(replyAt, agentId, workerId);
      return ids;
    });
  }

  /** Consume one fallback reply slot after Main Agent confirms status==='sent'. */
  consumeFallbackReplySlot(agentId: string, threadTarget: string, now: number): boolean {
    return writeTransaction(this.db, () => {
      const result = this.db
        .prepare(`
          UPDATE thread_delegations
          SET fallback_reply_budget = fallback_reply_budget - 1, updated_at = ?
          WHERE agent_id=? AND thread_target=? AND status='active' AND fallback_reply_budget > 0
        `)
        .run(now, agentId, threadTarget);
      return Number(result.changes) > 0;
    });
  }

  /** Return the earliest 2-minute fallback deadline (UTC ms) for one Agent, or undefined if none pending. */
  nextFallbackDeadline(agentId: string, timeoutMs = THREAD_FALLBACK_TIMEOUT_MS): number | undefined {
    const row = this.db
      .prepare(`
        SELECT min(p.received_at) AS min_received
        FROM thread_delegation_pending_messages p
        JOIN thread_delegations d
          ON d.agent_id = p.agent_id AND d.thread_target = p.thread_target AND d.worker_id = p.worker_id AND d.status = 'active'
        WHERE p.agent_id=? AND p.sender_type='user' AND p.answered_at IS NULL AND p.fallback_sent_at IS NULL
      `)
      .get(agentId) as { min_received: number | null } | undefined;
    return row?.min_received != null ? row.min_received + timeoutMs : undefined;
  }

  /** Check whether any active delegated thread has an overdue unanswered human message. */
  hasDueFallback(agentId: string, now: number, timeoutMs = THREAD_FALLBACK_TIMEOUT_MS): boolean {
    const deadline = this.nextFallbackDeadline(agentId, timeoutMs);
    return deadline !== undefined && deadline <= now;
  }

  /** Atomically claim due unanswered human messages (at-most-once) and open 1 fallback reply slot each. */
  claimDueFallbacks(agentId: string, now: number, timeoutMs = THREAD_FALLBACK_TIMEOUT_MS): ClaimedThreadFallback[] {
    const cutoff = now - timeoutMs;
    return writeTransaction(this.db, () => {
      const rows = this.db
        .prepare(`
          SELECT p.* FROM thread_delegation_pending_messages p
          JOIN thread_delegations d
            ON d.agent_id = p.agent_id AND d.thread_target = p.thread_target AND d.worker_id = p.worker_id AND d.status = 'active'
          WHERE p.agent_id=? AND p.sender_type='user' AND p.answered_at IS NULL AND p.fallback_sent_at IS NULL AND p.received_at <= ?
          ORDER BY p.seq ASC
        `)
        .all(agentId, cutoff) as unknown as PendingMessageRow[];
      const claimed: ClaimedThreadFallback[] = [];
      for (const row of rows) {
        const updated = this.db
          .prepare(`
            UPDATE thread_delegation_pending_messages
            SET fallback_sent_at = ?
            WHERE agent_id=? AND message_id=? AND answered_at IS NULL AND fallback_sent_at IS NULL
          `)
          .run(now, agentId, row.message_id);
        if (Number(updated.changes) === 0) continue;
        this.db
          .prepare(`
            UPDATE thread_delegations
            SET fallback_reply_budget = fallback_reply_budget + 1, updated_at = ?
            WHERE agent_id=? AND thread_target=? AND worker_id=? AND status='active'
          `)
          .run(now, agentId, row.thread_target, row.worker_id);
        const delegation = this.activeByTarget(agentId, row.thread_target);
        if (!delegation) continue;
        claimed.push({
          delegation,
          messageId: row.message_id,
          seq: row.seq,
          receivedAt: row.received_at,
          input: JSON.parse(row.payload) as RelayInput,
        });
      }
      return claimed;
    });
  }

  /** Return recent persisted delegated messages for bounded audit/approval evidence. */
  recentMessages(agentId: string, workerId: string, limit = 15): RelayInput[] {
    const active = this.activeByWorker(agentId, workerId);
    if (!active) return [];
    const rows = this.db
      .prepare(`
        SELECT payload FROM thread_delegation_pending_messages
        WHERE agent_id=? AND thread_target=? AND worker_id=?
        ORDER BY seq DESC LIMIT ?
      `)
      .all(agentId, active.threadTarget, workerId, limit) as { payload: string }[];
    return rows.reverse().map(row => JSON.parse(row.payload) as RelayInput);
  }

  /**
   * Atomically end one active delegation and collect unanswered human messages in arrival order.
   *
   * Args:
   *   agentId: Owner Agent ID.
   *   selector: Active workerId or canonical threadTarget to release.
   *   endReason: Terminal reason recorded for auditing.
   *   now: Current UTC timestamp in milliseconds.
   * Returns:
   *   The ended delegation record, unanswered human RelayInputs to replay in order,
   *   and all unsettled message IDs for receipt reconciliation; undefined if no active match.
   */
  releaseAndCollectUnanswered(
    agentId: string,
    selector: { workerId: string } | { threadTarget: string },
    endReason: ThreadDelegationEndReason,
    now: number,
  ): { record: ThreadDelegationRecord; unanswered: RelayInput[]; settledMessageIds: string[]; consumedMessageIds: string[] } | undefined {
    return writeTransaction(this.db, () => {
      const active = 'workerId' in selector
        ? this.activeByWorker(agentId, selector.workerId)
        : this.activeByTarget(agentId, selector.threadTarget);
      if (!active) return undefined;
      const pending = this.db
        .prepare(`
          SELECT * FROM thread_delegation_pending_messages
          WHERE agent_id=? AND thread_target=? AND worker_id=? AND answered_at IS NULL
          ORDER BY seq ASC
        `)
        .all(agentId, active.threadTarget, active.workerId) as unknown as PendingMessageRow[];
      const consumedRows = this.db
        .prepare(`
          SELECT message_id FROM thread_delegation_pending_messages
          WHERE agent_id=? AND thread_target=? AND worker_id=? AND consumed_at IS NOT NULL
          ORDER BY seq ASC
        `)
        .all(agentId, active.threadTarget, active.workerId) as { message_id: string }[];
      const unanswered: RelayInput[] = [];
      const settledMessageIds: string[] = [];
      for (const row of pending) {
        settledMessageIds.push(row.message_id);
        // Only replay human messages that have not already been bounced by the 2-minute fallback.
        if (row.sender_type === 'user' && row.fallback_sent_at === null) {
          unanswered.push(JSON.parse(row.payload) as RelayInput);
        }
      }
      this.db
        .prepare(`
          UPDATE thread_delegation_pending_messages
          SET answered_at = ?
          WHERE agent_id=? AND thread_target=? AND worker_id=? AND answered_at IS NULL
        `)
        .run(now, agentId, active.threadTarget, active.workerId);
      this.db
        .prepare(`
          UPDATE thread_delegations
          SET status='ended', fallback_reply_budget=0, updated_at=?, ended_at=?, end_reason=?
          WHERE agent_id=? AND thread_target=? AND worker_id=? AND status='active'
        `)
        .run(now, now, endReason, agentId, active.threadTarget, active.workerId);
      return {
        record: { ...active, status: 'ended', fallbackReplyBudget: 0, updatedAt: now, endedAt: now, endReason },
        unanswered,
        settledMessageIds,
        consumedMessageIds: consumedRows.map(row => row.message_id),
      };
    });
  }

  /**
   * Atomically end all active delegations for an Agent (optionally filtered by conversations).
   */
  releaseAllForAgent(
    agentId: string,
    endReason: ThreadDelegationEndReason,
    now: number,
    filter?: (record: ThreadDelegationRecord) => boolean,
  ): Array<{ record: ThreadDelegationRecord; unanswered: RelayInput[]; settledMessageIds: string[]; consumedMessageIds: string[] }> {
    const active = this.listActive(agentId).filter(record => !filter || filter(record));
    const released: Array<{ record: ThreadDelegationRecord; unanswered: RelayInput[]; settledMessageIds: string[]; consumedMessageIds: string[] }> = [];
    for (const record of active) {
      const item = this.releaseAndCollectUnanswered(agentId, { workerId: record.workerId }, endReason, now);
      if (item) released.push(item);
    }
    return released;
  }

  /** Delete all thread delegation state owned by a permanently deleted Agent. */
  purgeAgent(agentId: string): void {
    this.db.prepare('DELETE FROM thread_delegation_pending_messages WHERE agent_id=?').run(agentId);
    this.db.prepare('DELETE FROM thread_delegations WHERE agent_id=?').run(agentId);
  }
}
