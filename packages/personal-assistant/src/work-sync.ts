import { fetchImHttp } from '@nano/product-contracts/im-http-wire';
import { createHash } from 'node:crypto';
import { type WorkSyncStatus, type WorkSyncErrorCode, workSyncLimits as limits, workSyncHttp, workSyncCursor, workObject, workRedactedType, type WorkJournalEvent, type WorkSyncCursor, type WorkSyncPart, type WorkReadyCut } from '@nano/product-contracts';
import { skeletonizeWorkEventForSync } from '@nano/product-contracts/work-payload-bounds';
import { WorkJournalCorruptError, type InboxStore } from './inbox.js';

interface Options {
  nodeId: string;
  inbox: InboxStore;
  url: string;
  credentials: () => string;
  authorize?: () => Promise<AbortSignal>;
  readyAgents?: () => Record<string, WorkReadyCut>;
  available?: () => boolean;
  edgeRelay?: () => boolean;
  onError: (error: unknown) => void;
}
type SyncAction = 'quarantine' | 'shrink' | 'forbidden' | 'pause' | 'retry';
const serverActions: Partial<Record<number, Record<string, SyncAction>>> = {
  400: {
    invalid_event: 'quarantine', invalid_scope: 'quarantine',
    invalid_sequence: 'shrink', invalid_arguments: 'shrink',
    invalid_work_redactions: 'pause', invalid_journal: 'pause', invalid_work_progress: 'pause',
    invalid_part: 'pause', part_hash_mismatch: 'pause', event_hash_mismatch: 'pause',
  },
  401: { invalid_runtime_token: 'retry' },
  403: { node_not_registered: 'retry', scope_not_allowed: 'forbidden' },
  // A parent session that hasn't registered yet is not a revoked Agent.
  404: { scope_not_allowed: 'retry' },
  409: {
    event_identity_conflict: 'pause', part_identity_conflict: 'pause', invalid_worker_parent: 'pause',
    session_identity_conflict: 'pause', retired_main_session: 'pause', main_session_conflict: 'pause',
    work_redaction_required: 'pause',
  },
  413: { event_too_large: 'pause' },
  429: { work_sync_busy: 'retry', work_sync_quota: 'retry' },
} satisfies { [S in WorkSyncStatus]: Record<WorkSyncErrorCode<S>, SyncAction> };

/** Only matching status/detail pairs can authorize narrowing or isolating an upload. */
export function classifyWorkSyncError(status: number, code: string): SyncAction {
  const actions = serverActions[status];
  if (actions && Object.hasOwn(actions, code)) return actions[code];
  return [400, 409, 413].includes(status) ? 'pause' : 'retry';
}

class SyncError extends Error {
  constructor(
    readonly code: string,
    readonly action: SyncAction = 'retry',
    readonly retryAfterMs = 0,
    readonly status?: number,
    message = code,
    readonly preserveBackoff = false,
  ) {
    super(message);
  }

  // Unrecovered 400 errors must still pause, including failures of the single-event probe.
  get pause() {
    return this.action === 'pause' || this.action === 'shrink' || this.action === 'quarantine';
  }
}
const forbiddenMaxRetries = 3;
const forbiddenRetryBaseMs = 500;
const forbiddenRetryMaxMs = 2_000;
const outageLogThrottleMs = 60_000;
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
function hasJsonContentType(response: Response): boolean {
  const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
  return contentType.includes('application/json') || contentType.includes('+json');
}
function hasExplicitNonJsonContentType(response: Response): boolean {
  const contentType = (response.headers.get('content-type') ?? '').trim().toLowerCase();
  return Boolean(contentType) && !contentType.includes('application/json') && !contentType.includes('+json');
}

/** Own the recoverable Work stream without using or reconnecting the chat socket. */
export class WorkSync {
  private readonly base: URL;
  private started = false;
  private paused = false;
  private failedSince?: number;

  /** Observe retries without changing the uploader's progress or timers. */
  get diagnostic(): 'paused' | 'retrying' | 'waiting' | undefined {
    if (this.paused) return 'paused';
    if (this.failedSince !== undefined && performance.now() - this.failedSince >= 10_000) {
      return this.started && (this.options.available?.() ?? true) ? 'retrying' : 'waiting';
    }
  }
  private dirty = false;
  private task?: Promise<void>;
  private lifetime = new AbortController();
  private backoff = 1_000;
  private redactionGeneration = 0;
  private forbiddenRetry?: { key: string; count: number; eventIds: Set<string> };
  private lastLoggedOutage?: { key: string; at: number; suppressed: number };
  private wakeDelay?: () => void;

  constructor(private readonly options: Options) {
    this.base = new URL(options.url);
    if (this.base.protocol === 'ws:') this.base.protocol = 'http:';
    if (this.base.protocol === 'wss:') this.base.protocol = 'https:';
    if (!['http:', 'https:'].includes(this.base.protocol) || this.base.username || this.base.password) throw new Error('Invalid WorkSync URL');
  }

  /** Start background recovery; this method never waits for network delivery. */
  start(): void {
    if (this.started) return;
    this.failedSince = undefined;
    this.lastLoggedOutage = undefined;
    this.started = true; this.paused = false; this.lifetime = new AbortController(); this.signal();
  }

  /** Notify the upload owner of durable local work or newly negotiated capability. */
  signal(): void {
    this.dirty = true;
    if (!this.started || this.paused || this.task || !(this.options.available?.() ?? true)) return;
    this.task = this.run().finally(() => {
      this.task = undefined;
      if (this.dirty && this.started && !this.paused && (this.options.available?.() ?? true)) this.signal();
    });
  }

  /** Wake any pending outage backoff sleep after the relay transitions back to ready. */
  reconnect(): void {
    this.backoff = 1_000;
    this.lastLoggedOutage = undefined;
    this.dirty = true;
    this.wakeDelay?.();
    this.signal();
  }

  /** Re-read the cursor after a deletion replaced local bodies with acknowledged markers. */
  redacted(): void {
    this.redactionGeneration++;
    this.failedSince = undefined;
    this.lastLoggedOutage = undefined;
    this.paused = false;
    this.forbiddenRetry = undefined;
    this.backoff = 1_000;
    this.signal();
  }

  /** Cancel HTTP and backoff, leaving every unconfirmed source event intact. */
  async stop(): Promise<void> {
    this.started = false; this.dirty = false; this.forbiddenRetry = undefined; this.lifetime.abort(); await this.task;
  }

  private reportRunError(error: unknown): void {
    const isThrottledRetry =
      !(error instanceof SyncError && error.pause) &&
      !(error instanceof Error && error.message.startsWith('WARN work_sync_forbidden_'));
    if (!isThrottledRetry) {
      this.lastLoggedOutage = undefined;
      this.options.onError(error);
      return;
    }
    const key =
      error instanceof SyncError
        ? `${error.code}:${error.status ?? ''}`
        : error instanceof Error
          ? `${error.name}:${error.message}`
          : String(error);
    const now = performance.now();
    if (this.lastLoggedOutage?.key === key && now - this.lastLoggedOutage.at < outageLogThrottleMs) {
      this.lastLoggedOutage.suppressed++;
      return;
    }
    const prevSuppressed = this.lastLoggedOutage?.key === key ? this.lastLoggedOutage.suppressed : 0;
    this.lastLoggedOutage = { key, at: now, suppressed: 0 };
    if (prevSuppressed > 0 && error instanceof Error) {
      const annotated = error instanceof SyncError
        ? new SyncError(
          error.code,
          error.action,
          error.retryAfterMs,
          error.status,
          `${error.message} (${prevSuppressed} similar errors suppressed)`,
          error.preserveBackoff,
        )
        : new Error(`${error.message} (${prevSuppressed} similar errors suppressed)`, { cause: error });
      this.options.onError(annotated);
      return;
    }
    this.options.onError(error);
  }

  private async run(): Promise<void> {
    while (this.started && (this.options.available?.() ?? true)) {
      this.dirty = false;
      const generation = this.redactionGeneration;
      try {
        await this.synchronize();
        if (generation === this.redactionGeneration && (this.options.available?.() ?? true)) {
          this.failedSince = undefined;
          this.lastLoggedOutage = undefined;
        }
        if (!this.dirty) return;
      } catch (error) {
        if (!this.started) return;
        if (generation !== this.redactionGeneration) continue;
        this.failedSince ??= performance.now();
        this.reportRunError(error);
        if (error instanceof SyncError && error.pause) { this.paused = true; return; }
        if (!(this.options.available?.() ?? true)) { this.dirty = true; return; }
        const preserveBackoff = error instanceof SyncError && error.preserveBackoff;
        const wait = preserveBackoff
          ? error.retryAfterMs
          : Math.max(error instanceof SyncError ? error.retryAfterMs : 0, Math.min(30_000, this.backoff * (0.8 + Math.random() * 0.4)));
        if (!preserveBackoff) this.backoff = Math.min(30_000, this.backoff * 2);
        try { await this.delay(wait); } catch { return; }
        this.dirty = true;
      }
    }
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        this.lifetime.signal.removeEventListener('abort', aborted);
        if (this.wakeDelay === wake) this.wakeDelay = undefined;
      };
      const aborted = () => { cleanup(); reject(this.lifetime.signal.reason); };
      const wake = () => { cleanup(); resolve(); };
      const timer = setTimeout(wake, ms);
      this.wakeDelay = wake;
      this.lifetime.signal.addEventListener('abort', aborted, { once: true });
      if (this.lifetime.signal.aborted) aborted();
    });
  }

  private async request({ path, init }: ReturnType<typeof workSyncHttp.cursor.request>): Promise<WorkSyncCursor> {
    if (typeof init.body === 'string' && Buffer.byteLength(init.body) > limits.requestMaxBytes)
      throw new SyncError('work_sync_request_too_large', 'pause');
    const generation = this.options.authorize && await this.options.authorize();
    const produced = this.options.inbox.journalSeq;
    const pending = this.options.inbox.workProcessingPending;
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.options.credentials()}`,
      'x-work-produced-seq': String(produced),
      'x-work-processing-pending': String(pending),
    };
    if (this.options.readyAgents && (pending || this.options.inbox.throughSeq < produced)) {
      const scoped = Buffer.from(JSON.stringify(this.options.readyAgents())).toString('base64url');
      // Keep ordinary Work delivery possible within the HTTP header budget.
      if (scoped.length <= 8192) headers['x-work-ready-agents'] = scoped;
    }
    new Headers(init.headers).forEach((value, key) => { headers[key] = value; });
    const requestSignal = AbortSignal.any([
      this.lifetime.signal,
      AbortSignal.timeout(limits.requestTimeoutMs),
      ...(generation ? [generation] : []),
    ]);
    const response = await fetchImHttp(new URL(path, this.base), {
      ...init, headers, ...(generation ? {redirect:'error'} : {}),
      signal: requestSignal,
    });
    generation?.throwIfAborted();
    if (!response.ok) {
      const retryAfter = Number(response.headers.get('retry-after')) * 1000;
      const retryAfterMs = Number.isFinite(retryAfter) ? Math.max(0, retryAfter) : 0;
      let result: unknown;
      if (!hasExplicitNonJsonContentType(response)) {
        result = await response.json().catch(() => undefined);
      } else {
        await response.body?.cancel().catch(() => {});
      }
      generation?.throwIfAborted();
      const detail = workObject(result) && typeof result.detail === 'string' ? result.detail : `work_sync_http_${response.status}`;
      throw new SyncError(detail, classifyWorkSyncError(response.status, detail), retryAfterMs, response.status);
    }
    if (hasExplicitNonJsonContentType(response)) {
      await response.body?.cancel().catch(() => {});
      generation?.throwIfAborted();
      const code = `work_sync_http_${response.status}`;
      throw new SyncError(code, 'retry', 0, response.status, `${code}_non_json`);
    }
    let result: unknown;
    try {
      result = await response.json();
    } catch (error) {
      generation?.throwIfAborted();
      requestSignal.throwIfAborted();
      if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) throw error;
      if (!this.started) throw new SyncError('work_sync_stopped');
      const code = `work_sync_http_${response.status}`;
      const reason = hasJsonContentType(response) ? 'invalid_json' : 'non_json';
      throw new SyncError(code, 'retry', 0, response.status, `${code}_${reason}: ${error instanceof Error ? error.message : String(error)}`);
    }
    generation?.throwIfAborted();
    if (!this.started) throw new SyncError('work_sync_stopped');
    const cursor = workSyncCursor.safeParse(result);
    if (!cursor.success) throw new SyncError('work_sync_invalid_cursor', 'pause');
    return this.validateCursor(cursor.data);
  }

  private validateCursor(cursor: WorkSyncCursor): WorkSyncCursor {
    const highest = this.options.inbox.journalSeq;
    if (!Number.isSafeInteger(cursor.through_seq) || cursor.through_seq < 0 || cursor.through_seq > highest ||
      (cursor.expected_seq !== undefined && cursor.expected_seq !== cursor.through_seq + 1)) throw new SyncError('work_sync_invalid_cursor', 'pause');
    const pending = cursor.pending_event;
    if (pending && (pending.seq !== cursor.through_seq + 1 || typeof pending.event_id !== 'string' || !/^[a-f0-9]{64}$/.test(pending.sha256) ||
      !Number.isSafeInteger(pending.total_parts) || pending.total_parts < 1 || pending.total_parts > limits.eventMaxBytes / limits.chunkBytes ||
      !Array.isArray(pending.received_parts) || pending.received_parts.length > pending.total_parts || new Set(pending.received_parts).size !== pending.received_parts.length ||
      pending.received_parts.some(part => !Number.isSafeInteger(part) || part < 0 || part >= pending.total_parts))) throw new SyncError('work_sync_invalid_cursor', 'pause');
    return cursor;
  }

  private acknowledge(cursor: WorkSyncCursor): void {
    // A restored center may be behind an earlier ACK. Its gap is replayed from
    // the retained journal without silently lowering the local durable watermark.
    if (cursor.through_seq > this.options.inbox.throughSeq) {
      this.options.inbox.acknowledge(cursor.through_seq);
      this.failedSince = undefined;
      this.forbiddenRetry = undefined;
    }
  }

  private isForbiddenQuarantinable(error: unknown): error is SyncError {
    return error instanceof SyncError && error.action === 'forbidden';
  }

  private consumeForbiddenRetryGrace(
    journalId: string,
    from: number,
    batch: readonly WorkJournalEvent[],
    error: SyncError,
  ): { attempts: number; seenEventIds: Set<string> } {
    const first = batch[0]!;
    const key = `${journalId}:${from}:${first.event_id}`;
    const currentIds = new Set(batch.map(ev => ev.event_id));
    let count = 1;
    let seenEventIds = currentIds;
    if (this.forbiddenRetry?.key === key) {
      count = this.forbiddenRetry.count + 1;
      // Intersect so only events present in every failed 403 attempt count as grace-exhausted.
      seenEventIds = new Set([...this.forbiddenRetry.eventIds].filter(id => currentIds.has(id)));
    }
    this.forbiddenRetry = { key, count, eventIds: seenEventIds };
    if (count <= forbiddenMaxRetries) {
      // Allow transient 403s (e.g. create/redaction races) a bounded short retry window before quarantine.
      const retryDelay = Math.max(error.retryAfterMs, Math.min(forbiddenRetryMaxMs, forbiddenRetryBaseMs * 2 ** (count - 1)));
      const message = `WARN work_sync_forbidden_retry status=403 code=${error.code} journal_id=${journalId} seq=${from} event_id=${first.event_id} root_agent_id=${first.root_agent_id} batch_size=${batch.length} attempt=${count}/${forbiddenMaxRetries} retry_in_ms=${retryDelay}`;
      throw new SyncError(error.code, 'retry', retryDelay, error.status, message, true);
    }
    return { attempts: count, seenEventIds };
  }

  private prepareWireEvent(event: WorkJournalEvent): WorkJournalEvent {
    if (event.type === workRedactedType) return event;
    const contentSha = sha(Buffer.from(JSON.stringify(event.payload)));
    if (this.options.edgeRelay?.()) {
      return skeletonizeWorkEventForSync(event, contentSha);
    }
    return event;
  }

  private async synchronize(): Promise<void> {
    const inbox = this.options.inbox;
    if (!Number.isSafeInteger(inbox.throughSeq) || inbox.throughSeq < 0 || inbox.throughSeq > inbox.journalSeq) throw new SyncError('work_sync_invalid_local_cursor', 'pause');
    let params = { journal_id: inbox.journalId };
    let cursor = await this.request(workSyncHttp.cursor.request({ params }));
    // If IM was restored behind our 3-day pruned journal_floor, roll over cleanly to a fresh journal_id.
    if (cursor.through_seq < inbox.journalFloor) {
      inbox.rolloverJournal();
      params = { journal_id: inbox.journalId };
      cursor = await this.request(workSyncHttp.cursor.request({ params }));
    }
    if (cursor.through_seq > inbox.throughSeq) this.backoff = 1_000;
    this.acknowledge(cursor);
    let quarantineRecoveries = 0;
    const recoverCorruptJournal = async (error: unknown, rejectedReasons?: ReadonlyMap<number, string>): Promise<boolean> => {
      // Bound quarantine rollovers per synchronize() pass so a persistent defect cannot spin.
      if (quarantineRecoveries >= 2) return false;
      const recovered = inbox.quarantineCorruptJournal(cursor.through_seq, rejectedReasons);
      if (!recovered.quarantined.length) return false;
      this.options.onError(error);
      quarantineRecoveries++;
      params = { journal_id: inbox.journalId };
      cursor = await this.request(workSyncHttp.cursor.request({ params }));
      this.acknowledge(cursor);
      this.backoff = 1_000;
      this.forbiddenRetry = undefined;
      return true;
    };
    const isolateForbiddenBatch = async (
      events: WorkJournalEvent[],
      from: number,
      attempts: number,
      seenEventIds: Set<string>,
      initialError: SyncError,
    ): Promise<boolean> => {
      let lo = 0;
      let hi = events.length;
      let confirmedError: SyncError | undefined = events.length === 1 ? initialError : undefined;
      while (hi - lo > 1) {
        const mid = lo + Math.floor((hi - lo) / 2);
        try {
          const next = await this.request(workSyncHttp.append.request({
            params,
            body: { from_seq: from + lo, events: events.slice(lo, mid) },
          }));
          this.acknowledge(next);
          if (next.through_seq < from + mid - 1) throw new SyncError('work_sync_no_progress');
          cursor = next;
          lo = mid;
          confirmedError = undefined;
          this.backoff = 1_000;
        } catch (probeError) {
          if (!this.isForbiddenQuarantinable(probeError)) throw probeError;
          hi = mid;
          confirmedError = mid - lo === 1 ? probeError : undefined;
        }
      }
      const suspect = events[lo]!;
      const suspectSeq = from + lo;
      if (!confirmedError) {
        // Confirm the lone suspect event directly so a healed transient 403 is delivered instead of quarantined.
        try {
          const next = await this.request(workSyncHttp.append.request({
            params,
            body: { from_seq: suspectSeq, events: [suspect] },
          }));
          this.acknowledge(next);
          if (next.through_seq < suspectSeq) throw new SyncError('work_sync_no_progress');
          cursor = next;
          this.backoff = 1_000;
          return false;
        } catch (confirmError) {
          if (!this.isForbiddenQuarantinable(confirmError)) throw confirmError;
          confirmedError = confirmError;
        }
      }
      if (!seenEventIds.has(suspect.event_id)) {
        // A newly appended event was not in every prior 403 batch; give it its own grace retry window.
        this.consumeForbiddenRetryGrace(inbox.journalId, suspectSeq, [suspect], confirmedError);
      }
      const warnError = new SyncError(
        confirmedError.code,
        'retry',
        0,
        confirmedError.status,
        `WARN work_sync_forbidden_quarantined status=403 code=${confirmedError.code} journal_id=${inbox.journalId} seq=${suspectSeq} event_id=${suspect.event_id} root_agent_id=${suspect.root_agent_id} attempts=${attempts}`,
      );
      if (await recoverCorruptJournal(warnError, new Map([[suspectSeq, confirmedError.code]]))) return true;
      throw new SyncError(
        confirmedError.code,
        'retry',
        0,
        confirmedError.status,
        `WARN work_sync_forbidden_deferred status=403 code=${confirmedError.code} journal_id=${inbox.journalId} seq=${suspectSeq} event_id=${suspect.event_id} root_agent_id=${suspect.root_agent_id} attempts=${attempts}`,
      );
    };
    while (this.started && (this.options.available?.() ?? true) && cursor.through_seq < inbox.journalSeq) {
      let firstRaw: WorkJournalEvent | undefined;
      try {
        firstRaw = inbox.journal(cursor.through_seq, 1)[0];
      } catch (error) {
        if (error instanceof WorkJournalCorruptError && await recoverCorruptJournal(error)) continue;
        throw error;
      }
      if (!firstRaw || firstRaw.seq !== cursor.through_seq + 1) throw new SyncError('work_sync_local_journal_gap', 'pause');
      const first = this.prepareWireEvent(firstRaw);
      if (first.type === workRedactedType && cursor.pending_event?.event_id === first.event_id) {
        // A response issued before the redaction may still advertise the old partial.
        const previous = cursor.through_seq;
        cursor = await this.request(workSyncHttp.cursor.request({ params }));
        this.acknowledge(cursor);
        if (cursor.through_seq !== previous) continue;
      }
      const from = Number(first.seq), events = [first];
      const firstBody = JSON.stringify({ from_seq: from, events });
      const previous = cursor.through_seq;
      if (Buffer.byteLength(firstBody) > limits.batchTargetBytes || cursor.pending_event) {
        try {
          cursor = await this.uploadEvent(first, cursor);
        } catch (error) {
          if (error instanceof SyncError && error.action === 'quarantine' &&
            await recoverCorruptJournal(error, new Map([[from, error.code]]))) continue;
          if (this.isForbiddenQuarantinable(error)) {
            const { attempts } = this.consumeForbiddenRetryGrace(inbox.journalId, from, [first], error);
            const warnError = new SyncError(
              error.code,
              'retry',
              0,
              error.status,
              `WARN work_sync_forbidden_quarantined status=403 code=${error.code} journal_id=${inbox.journalId} seq=${from} event_id=${first.event_id} root_agent_id=${first.root_agent_id} attempts=${attempts}`,
            );
            if (await recoverCorruptJournal(warnError, new Map([[from, error.code]]))) continue;
            throw new SyncError(
              error.code,
              'retry',
              0,
              error.status,
              `WARN work_sync_forbidden_deferred status=403 code=${error.code} journal_id=${inbox.journalId} seq=${from} event_id=${first.event_id} root_agent_id=${first.root_agent_id} attempts=${attempts}`,
            );
          }
          throw error;
        }
      } else {
        while (events.length < limits.batchEvents) {
          let nextRaw: WorkJournalEvent | undefined;
          try {
            nextRaw = inbox.journal(Number(events.at(-1)!.seq), 1)[0];
          } catch (error) {
            if (error instanceof WorkJournalCorruptError) {
              // Flush the already-validated prefix first; the next loop iteration will quarantine the corrupt row.
              break;
            }
            throw error;
          }
          if (!nextRaw) break;
          if (nextRaw.seq !== from + events.length) throw new SyncError('work_sync_local_journal_gap', 'pause');
          const next = this.prepareWireEvent(nextRaw);
          if (Buffer.byteLength(JSON.stringify({ from_seq: from, events: [...events, next] })) > limits.batchTargetBytes) break;
          events.push(next);
        }
        try {
          cursor = await this.request(workSyncHttp.append.request({ params, body: { from_seq: from, events } }));
        } catch (error) {
          if (error instanceof SyncError && (error.action === 'quarantine' || error.action === 'shrink')) {
            if (events.length > 1) {
              // Retry the first event alone so good preceding events advance before isolating any bad row.
              try {
                cursor = await this.request(workSyncHttp.append.request({ params, body: { from_seq: from, events: [first] } }));
              } catch (singleError) {
                if (singleError instanceof SyncError && singleError.action === 'quarantine' &&
                  await recoverCorruptJournal(singleError, new Map([[from, singleError.code]]))) continue;
                throw singleError;
              }
            } else if (error.action === 'quarantine' &&
              await recoverCorruptJournal(error, new Map([[from, error.code]]))) {
              continue;
            } else {
              throw error;
            }
          } else if (this.isForbiddenQuarantinable(error)) {
            const { attempts, seenEventIds } = this.consumeForbiddenRetryGrace(inbox.journalId, from, events, error);
            if (await isolateForbiddenBatch(events, from, attempts, seenEventIds, error)) continue;
          } else {
            throw error;
          }
        }
      }
      this.acknowledge(cursor);
      if (cursor.through_seq <= previous) throw new SyncError('work_sync_no_progress');
      this.backoff = 1_000;
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  }

  private async uploadEvent(event: WorkJournalEvent, cursor: WorkSyncCursor): Promise<WorkSyncCursor> {
    const raw = Buffer.from(JSON.stringify(event));
    if (raw.length > limits.eventMaxBytes) throw new SyncError('event_too_large', 'pause');
    const hash = sha(raw), count = Math.ceil(raw.length / limits.chunkBytes), seq = Number(event.seq), eventId = String(event.event_id);
    const pending = cursor.pending_event;
    if (pending && (pending.seq !== seq || pending.event_id !== eventId || pending.sha256 !== hash || pending.total_parts !== count)) throw new SyncError('work_sync_event_identity_conflict', 'pause');
    const received = new Set(pending?.received_parts ?? []);
    // The last part may be durable while projection has not committed yet.
    // Repeating it re-enters the server's atomic finalize path after a crash.
    if (received.size === count) received.delete(count - 1);
    for (let part = 0; part < count && this.started; part++) {
      if (received.has(part)) continue;
      const bytes = raw.subarray(part * limits.chunkBytes, Math.min(raw.length, (part + 1) * limits.chunkBytes));
      const payload: WorkSyncPart = { event_id: eventId, sha256: hash, total_bytes: raw.length, total_parts: count, part_sha256: sha(bytes), data: bytes.toString('base64') };
      cursor = await this.request(workSyncHttp.uploadPart.request({
        params: { journal_id: this.options.inbox.journalId, seq: String(seq), part: String(part) }, body: payload,
      }));
      if (cursor.through_seq >= seq) return cursor;
      const accepted = cursor.pending_event;
      if (!accepted || accepted.seq !== seq || accepted.event_id !== eventId || accepted.sha256 !== hash || accepted.total_parts !== count || !accepted.received_parts.includes(part))
        throw new SyncError('work_sync_unconfirmed_part');
      for (const acceptedPart of accepted.received_parts) received.add(acceptedPart);
      this.backoff = 1_000;
    }
    return cursor;
  }
}
