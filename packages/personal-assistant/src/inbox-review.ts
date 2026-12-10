import type { DatabaseSync } from 'node:sqlite';
import { writeTransaction } from './sqlite.js';
import type { RelayInput } from '@nano/product-contracts';

export type InputReviewState = 'pending' | 'reviewing' | 'admitted' | 'rejected' | 'failed';
export type InputReviewRetryStatus = 'retrying' | 'exhausted' | 'not_retryable';

/** Default bounded exponential backoff delays for transient input review failures (30s, 2m, 10m, 30m). */
export const DEFAULT_REVIEW_RETRY_DELAYS_MS = [30_000, 120_000, 600_000, 1_800_000] as const;

const RETRYABLE_ERROR_CODES = new Set(['review_unavailable', 'interrupted']);
const NOT_RETRYABLE_ERROR_CODES = new Set(['context_overflow', 'legacy_unreviewed', 'legacy_settled']);

export interface InputReview {
  message_id: string;
  conversation_id?: string;
  state: InputReviewState;
  generation: number;
  reason?: string;
  error_code?: string;
  incident_id?: string;
  event_id?: string;
  event_delivered: boolean;
  retry_count: number;
  retry_after?: number;
  retry_status?: InputReviewRetryStatus;
}
export interface ClaimedInputReview {
  input: RelayInput;
  generation: number;
  due_at: number | null;
}
interface Row {
  message_id: string;
  conversation_id: string | null;
  review_state: InputReviewState;
  review_generation: number;
  review_reason: string | null;
  review_error_code: string | null;
  review_incident_id: string | null;
  review_event_id: string | null;
  review_event_delivered: number;
  review_due_at?: number | null;
  review_retry_count: number;
  review_retry_after: number | null;
}

const SELECT_REVIEW_COLUMNS = `message_id, json_extract(payload,'$.conversation_id') AS conversation_id,
  review_state, review_generation, review_reason, review_error_code, review_incident_id,
  review_event_id, review_event_delivered, review_due_at, review_retry_count, review_retry_after`;

const retryStatusFor = (r: Row): InputReviewRetryStatus | undefined => {
  if (r.review_state !== 'failed') return undefined;
  if (r.review_retry_after !== null && r.review_retry_after !== undefined) return 'retrying';
  if (r.review_error_code && NOT_RETRYABLE_ERROR_CODES.has(r.review_error_code)) return 'not_retryable';
  return 'exhausted';
};

const project = (r: Row): InputReview => {
  const retryStatus = retryStatusFor(r);
  return {
    message_id: r.message_id,
    ...(typeof r.conversation_id === 'string' && r.conversation_id ? { conversation_id: r.conversation_id } : {}),
    state: r.review_state,
    generation: r.review_generation,
    ...(r.review_reason ? { reason: r.review_reason } : {}),
    ...(r.review_error_code ? { error_code: r.review_error_code } : {}),
    ...(r.review_incident_id ? { incident_id: r.review_incident_id } : {}),
    ...(r.review_event_id ? { event_id: r.review_event_id } : {}),
    event_delivered: !!r.review_event_delivered,
    retry_count: Number(r.review_retry_count ?? 0),
    ...(r.review_retry_after !== null && r.review_retry_after !== undefined ? { retry_after: Number(r.review_retry_after) } : {}),
    ...(retryStatus ? { retry_status: retryStatus } : {}),
  };
};

/** Message admission state shares the Inbox transaction and never consumes another message. */
export class InboxReviews {
  private clockNow: () => number;
  private readonly retryDelaysMs: readonly number[];
  constructor(
    private readonly db: DatabaseSync,
    clockNow: () => number = () => Date.now(),
    retryDelaysMs: readonly number[] = DEFAULT_REVIEW_RETRY_DELAYS_MS,
  ) {
    this.clockNow = clockNow;
    this.retryDelaysMs = retryDelaysMs;
    const columns = new Set(db.prepare('PRAGMA table_info(inbox)').all().map(row => row.name));
    for (const [name, type] of Object.entries({
      review_state: 'TEXT',
      review_generation: 'INTEGER NOT NULL DEFAULT 0',
      review_reason: 'TEXT',
      review_error_code: 'TEXT',
      review_incident_id: 'TEXT',
      review_event_id: 'TEXT',
      review_event_delivered: 'INTEGER NOT NULL DEFAULT 0',
      review_due_at: 'INTEGER',
      review_retry_count: 'INTEGER NOT NULL DEFAULT 0',
      review_retry_after: 'INTEGER',
    })) {
      if (!columns.has(name)) db.exec(`ALTER TABLE inbox ADD COLUMN ${name} ${type}`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS inbox_pending_reviews ON inbox(agent_id,review_due_at)
      WHERE consumed=0 AND review_state IN ('pending','reviewing')`);
    db.exec(`CREATE INDEX IF NOT EXISTS inbox_retry_reviews ON inbox(agent_id,review_retry_after)
      WHERE consumed=0 AND review_state='failed' AND review_retry_after IS NOT NULL`);
    // Unclassified rows interrupted before source admission return to pending for restorePersonalInputs.
    db.prepare(`UPDATE inbox SET review_state='pending',review_reason=NULL,review_error_code=NULL,
      review_event_id=NULL,review_event_delivered=0,review_retry_after=NULL
      WHERE consumed=0 AND review_state='reviewing' AND coalesce(json_extract(payload,'$.metadata.personal_unclassified'),0)=1`).run();
    // Classified rows interrupted mid-review schedule an immediate bounded retry unless retries are exhausted.
    const now = this.clockNow();
    db.prepare(`UPDATE inbox SET review_state='failed',review_error_code='interrupted',
      review_reason='Input review was interrupted before a verdict',
      review_retry_after=CASE WHEN review_retry_count<? THEN ? ELSE NULL END,
      review_event_id=CASE WHEN review_retry_count<? THEN NULL ELSE 'input-review:'||agent_id||':'||message_id||':'||review_generation END,
      review_event_delivered=0,
      review_retry_count=review_retry_count+1
      WHERE consumed=0 AND review_state='reviewing' AND coalesce(json_extract(payload,'$.metadata.personal_unclassified'),0)=0`)
      .run(this.retryDelaysMs.length, now, this.retryDelaysMs.length);
  }

  /** Switch the clock used by retry deadlines and due-review queries (e.g. logical-clock evaluation). */
  useClock(clockNow: () => number): void {
    this.clockNow = clockNow;
  }

  /** Establish the state only on first receipt; a duplicate cannot reset a terminal result. */
  initialize(input: RelayInput): void {
    this.db.prepare('UPDATE inbox SET review_state=? WHERE agent_id=? AND message_id=? AND review_state IS NULL')
      .run(input.metadata.personal_unclassified === true ? 'pending' : 'admitted', input.agent_id, input.message.id);
  }

  get(agent: string, message: string): InputReview | undefined {
    const row = this.db.prepare(`SELECT ${SELECT_REVIEW_COLUMNS} FROM inbox WHERE agent_id=? AND message_id=?`)
      .get(agent, message) as unknown as Row | undefined;
    return row?.review_state ? project(row) : undefined;
  }

  /** Claim one pending generation atomically; retries belong to host-scheduled batch claims. */
  begin(agent: string, message: string): number | undefined {
    const row = this.db.prepare(`UPDATE inbox SET review_state='reviewing',review_generation=review_generation+1,
      review_reason=NULL,review_error_code=NULL,review_event_id=NULL,review_event_delivered=0,review_retry_after=NULL
      WHERE agent_id=? AND message_id=? AND consumed=0 AND review_state='pending' RETURNING review_generation`)
      .get(agent, message) as { review_generation: number } | undefined;
    return row?.review_generation;
  }

  /** Atomically claim up to limit staged pending or due-retry classified inputs in one conversation. */
  beginBatch(agent: string, conversationId: string, limit = 20, now = this.clockNow()): ClaimedInputReview[] {
    return writeTransaction(this.db, () => {
      const candidates = this.db.prepare(`SELECT seq,message_id,payload,review_due_at FROM inbox
        WHERE agent_id=? AND consumed=0
          AND coalesce(json_extract(payload,'$.metadata.personal_unclassified'),0)=0
          AND json_extract(payload,'$.conversation_id')=?
          AND (review_state='pending' OR (review_state='failed' AND review_retry_after IS NOT NULL AND review_retry_after<=?))
        ORDER BY seq ASC LIMIT ?`).all(agent, conversationId, now, limit) as { seq: number; message_id: string; payload: string; review_due_at: number | null }[];
      const claimed: ClaimedInputReview[] = [];
      const claimStmt = this.db.prepare(`UPDATE inbox SET review_state='reviewing',review_generation=review_generation+1,
        review_reason=NULL,review_error_code=NULL,review_event_id=NULL,review_event_delivered=0,review_retry_after=NULL
        WHERE seq=? AND consumed=0
          AND (review_state='pending' OR (review_state='failed' AND review_retry_after IS NOT NULL AND review_retry_after<=?))
        RETURNING review_generation,review_due_at`);
      for (const row of candidates) {
        const updated = claimStmt.get(row.seq, now) as { review_generation: number; review_due_at: number | null } | undefined;
        if (updated) claimed.push({ input: JSON.parse(row.payload) as RelayInput, generation: updated.review_generation, due_at: updated.review_due_at ?? null });
      }
      return claimed;
    });
  }

  /** Settle an active reviewing generation; retryable failures schedule bounded backoff until exhausted. */
  settle(
    agent: string,
    message: string,
    generation: number,
    result: { state: 'admitted' | 'rejected' | 'failed'; reason?: string; error_code?: string; incident_id?: string },
    now = this.clockNow(),
  ): boolean {
    if (result.state !== 'failed') {
      return Number(this.db.prepare(`UPDATE inbox SET review_state=?,review_reason=?,review_error_code=?,review_incident_id=?,
        review_event_id=NULL,review_event_delivered=0,review_retry_after=NULL
        WHERE agent_id=? AND message_id=? AND consumed=0 AND review_state='reviewing' AND review_generation=?`)
        .run(result.state, result.reason ?? null, result.error_code ?? null, result.incident_id ?? null, agent, message, generation).changes) > 0;
    }
    return writeTransaction(this.db, () => {
      const row = this.db.prepare(`SELECT review_retry_count FROM inbox
        WHERE agent_id=? AND message_id=? AND consumed=0 AND review_state='reviewing' AND review_generation=?`)
        .get(agent, message, generation) as { review_retry_count: number } | undefined;
      if (!row) return false;
      const retryable = result.error_code !== undefined && RETRYABLE_ERROR_CODES.has(result.error_code);
      const canRetry = retryable && row.review_retry_count < this.retryDelaysMs.length;
      const retryAfter = canRetry ? now + this.retryDelaysMs[row.review_retry_count]! : null;
      const nextRetryCount = retryable ? row.review_retry_count + 1 : row.review_retry_count;
      const eventId = canRetry ? null : `input-review:${agent}:${message}:${generation}`;
      return Number(this.db.prepare(`UPDATE inbox SET review_state='failed',review_reason=?,review_error_code=?,review_incident_id=?,
        review_event_id=?,review_event_delivered=0,review_retry_count=?,review_retry_after=?
        WHERE agent_id=? AND message_id=? AND consumed=0 AND review_state='reviewing' AND review_generation=?`)
        .run(result.reason ?? null, result.error_code ?? null, result.incident_id ?? null, eventId, nextRetryCount, retryAfter, agent, message, generation).changes) > 0;
    });
  }

  pending(agent: string): RelayInput[] {
    return (this.db.prepare("SELECT payload FROM inbox WHERE agent_id=? AND consumed=0 AND review_state='pending' ORDER BY seq").all(agent) as { payload: string }[])
      .map(row => JSON.parse(row.payload));
  }

  unclassified(agent: string): RelayInput[] {
    return (this.db.prepare("SELECT payload FROM inbox WHERE agent_id=? AND consumed=0 AND review_state='pending' AND coalesce(json_extract(payload,'$.metadata.personal_unclassified'),0)=1 ORDER BY seq").all(agent) as { payload: string }[])
      .map(row => JSON.parse(row.payload));
  }

  pendingConversations(agent: string, now = this.clockNow()): string[] {
    return (this.db.prepare(`SELECT DISTINCT json_extract(payload,'$.conversation_id') cid FROM inbox
      WHERE agent_id=? AND consumed=0
        AND coalesce(json_extract(payload,'$.metadata.personal_unclassified'),0)=0
        AND (review_state IN ('pending','reviewing') OR (review_state='failed' AND review_retry_after IS NOT NULL AND review_retry_after<=?))`)
      .all(agent, now) as { cid: string | null }[])
      .flatMap(row => typeof row.cid === 'string' && row.cid ? [row.cid] : []);
  }

  pendingCount(agent: string, conversationId: string): number {
    return Number((this.db.prepare(`SELECT count(*) n FROM inbox
      WHERE agent_id=? AND consumed=0 AND review_state='pending'
        AND coalesce(json_extract(payload,'$.metadata.personal_unclassified'),0)=0
        AND json_extract(payload,'$.conversation_id')=?`).get(agent, conversationId) as { n: number }).n);
  }

  nextDueAt(agent: string): number | undefined {
    const row = this.db.prepare(`SELECT min(due_at) dueAt FROM (
      SELECT min(review_due_at) AS due_at FROM inbox
        WHERE agent_id=? AND consumed=0 AND review_state='pending'
          AND coalesce(json_extract(payload,'$.metadata.personal_unclassified'),0)=0
          AND review_due_at IS NOT NULL
      UNION ALL
      SELECT min(review_retry_after) AS due_at FROM inbox
        WHERE agent_id=? AND consumed=0 AND review_state='failed'
          AND coalesce(json_extract(payload,'$.metadata.personal_unclassified'),0)=0
          AND review_retry_after IS NOT NULL
    )`).get(agent, agent) as { dueAt: number | null };
    return row.dueAt === null ? undefined : Number(row.dueAt);
  }

  duePending(agent: string, now = this.clockNow()): boolean {
    const due = this.nextDueAt(agent);
    return due !== undefined && due <= now;
  }

  failures(agent: string, undelivered = false): InputReview[] {
    return (this.db.prepare(`SELECT ${SELECT_REVIEW_COLUMNS} FROM inbox
      WHERE agent_id=? AND review_state='failed'
        AND NOT EXISTS(SELECT 1 FROM scope_cancelled c WHERE c.agent_id=inbox.agent_id AND c.message_id=inbox.message_id)
        AND NOT (consumed=1 AND coalesce(review_error_code,'')='legacy_settled')
        AND (?=0 OR (review_retry_after IS NULL AND review_event_id IS NOT NULL AND review_event_delivered=0))
      ORDER BY seq`).all(agent, Number(undelivered)) as unknown as Row[]).map(project);
  }

  delivered(agent: string, message: string, generation: number): void {
    this.db.prepare("UPDATE inbox SET review_event_delivered=1 WHERE agent_id=? AND message_id=? AND review_generation=? AND review_state='failed'").run(agent, message, generation);
  }

  securityPending(agent: string): RelayInput[] {
    return (this.db.prepare("SELECT payload FROM inbox WHERE agent_id=? AND review_state='rejected' AND review_error_code IS NULL AND review_incident_id IS NULL ORDER BY seq").all(agent) as { payload: string }[])
      .map(row => JSON.parse(row.payload));
  }

  incident(agent: string, message: string, id: string): void {
    this.db.prepare("UPDATE inbox SET review_incident_id=? WHERE agent_id=? AND message_id=? AND review_state='rejected'").run(id, agent, message);
  }

  /** One-time historical classification; no legacy unknown input is admitted by absence of evidence. */
  migrate(personalAgents: string[]): void {
    writeTransaction(this.db, () => {
      if (this.db.prepare("SELECT 1 FROM metadata WHERE key='input-review-v1'").get()) return;
      // Synced Task notices are host originals. Their current access is revalidated at consumption.
      this.db.prepare(`UPDATE inbox SET review_state='admitted' WHERE review_state IS NULL AND consumed=0
        AND json_extract(payload,'$.metadata.task_context')=1 AND coalesce(json_extract(payload,'$.metadata.personal_unclassified'),0)=0
        AND json_extract(payload,'$.message.sender_type')='system' AND json_extract(payload,'$.message.system_notice.kind')='task_graph'`).run();
      for (const agent of personalAgents) {
        this.db.prepare(`UPDATE inbox SET review_state=CASE
          WHEN consumed=1 THEN 'failed'
          WHEN json_extract(payload,'$.metadata.personal_delivery') IN ('participant','observer') AND coalesce(json_extract(payload,'$.metadata.personal_unclassified'),0)=0 THEN 'admitted'
          ELSE 'failed' END,review_error_code=CASE WHEN consumed=1 THEN 'legacy_settled' WHEN json_extract(payload,'$.metadata.personal_delivery') IN ('participant','observer') AND coalesce(json_extract(payload,'$.metadata.personal_unclassified'),0)=0 THEN NULL ELSE 'legacy_unreviewed' END,
          review_event_delivered=CASE WHEN consumed=1 THEN 1 ELSE 0 END,review_reason='Historical input retained without replay',review_event_id='input-review:'||agent_id||':'||message_id||':0',review_retry_after=NULL
          WHERE agent_id=? AND review_state IS NULL`).run(agent);
      }
      this.db.prepare("UPDATE inbox SET review_state='admitted' WHERE review_state IS NULL").run();
      this.db.prepare("INSERT INTO metadata(key,value) VALUES('input-review-v1','1')").run();
    });
  }
}
