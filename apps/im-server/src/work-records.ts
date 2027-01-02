import { failWorkSync } from './work-sync-error.js';
import { createHash } from 'node:crypto';
import { workTerminalStatus } from './work-terminal.js';
import { preloadWorkExecutionLinks, workExecutionLinks, type WorkExecutionLinkCache } from './work-execution-links.js';
import type { DatabaseSync } from 'node:sqlite';
import { decodeWorkEvent, workRedactedType, type DecodedWorkEvent, type WorkAppendBatch, type WorkAppendAck, type WorkSessionFields, type WorkWorkerFields } from '@nano/product-contracts';
import { WORK_STORAGE_BOUNDS, skeletonizeWorkItemPayload } from '@nano/product-contracts/work-payload-bounds';
import { all, one, now, fail, transaction } from './context.js';
import { compactExpiredPaOperations, reclaimSqliteSpace } from './sqlite-maintenance.js';
import { agentAvailable } from './identity.js';
import { updateWorkLifetimeUsage } from './work-lifetime-usage.js';
import { maintenanceTrajectoryFields, standaloneCompaction, standaloneCompactions, WorkSummaries } from './work-summaries.js';
import type { WorkSessionRecord, WorkEventRecord, WorkTurnRecord, WorkItemRecord, WorkItemView, WorkSessionView, WorkTurnData, WorkItemData, WorkItemsPage, WorkTurnsPage, WorkTurnView, WorkFocus, WorkRecordView, WorkCatalogFilter, WorkCatalogPage } from './work-record-types.js';

const sha256Hex = (value: string) => createHash('sha256').update(value).digest('hex');

/** Compute the canonical content fingerprint shared between full and skeleton event deliveries. */
export function workEventIdentityHash(event: { payload: Record<string, unknown>; content_sha256?: string }): string {
  return typeof event.content_sha256 === 'string' && /^[a-f0-9]{64}$/.test(event.content_sha256)
    ? event.content_sha256
    : sha256Hex(JSON.stringify(event.payload));
}

// The planner can otherwise favor a broader root index before fresh statistics exist.
const currentMainSql = `SELECT session_id FROM agent_work_sessions INDEXED BY agent_work_sessions_current_main
  WHERE root_agent_id=? AND scope='global_main' AND COALESCE(json_extract(payload,'$.retired'),0)=0 LIMIT 1`;

const detailedWorker = "scope='worker' AND json_extract(payload,'$.worker_records_revision') IS NOT NULL";
const readableSession = `(scope!='worker' OR (${detailedWorker}))`;
type SessionProjectionMeta = {
  has_turns?: boolean;
  evicted_turns?: boolean;
  latest_turn_id?: string;
  latest_turn_status?: string;
  latest_turn_seq?: number;
  latest_active_at?: string;
};
type SessionMetadata = Partial<WorkSessionFields & Omit<WorkWorkerFields, 'parent_session_id'>> & SessionProjectionMeta & {worker_records_revision?: number; parent_tool_call_id?: string};
const workerDetailEvents = new Set(['turn_started', 'message', 'tool_start', 'tool_end', 'turn_end']);
const skeletonizableEventTypes = new Set(['tool_start', 'tool_end', 'message', 'message_delta', 'text_delta', 'thinking']);
const launchRevisionEventTypes = new Set(['session_linked', 'turn_started', 'turn_start', 'session_registered']);
const permanentEventTypesSql = "'message_sent','session_linked','session_registered'";
const retainedIndexEventTypesSql = "'message_sent','session_linked','session_registered','turn_started','turn_start','turn_end','run_completed','run_failed','run_cancelled','worker_state'";
const activeTurnStatuses = new Set(['running', 'waiting_permission', 'unknown']);
/** Maximum time an `unknown` turn may remain without progress before closing as `interrupted`. */
export const ORPHAN_UNKNOWN_TURN_TTL_MS = 24 * 60 * 60 * 1000;

const workItemPreviewBytes = 4 * 1024;
const previewIdentityFields = ['id', 'call_id', 'tool_call_id', 'message_id', 'source_session_id', 'source_worker_id', 'target_worker_id', 'child_session_id', 'created_agent_id'] as const;
const previewFields = [
  ...previewIdentityFields, 'name', 'tool_name', 'label', 'emoji', 'role', 'status', 'duration_ms',
  'reason', 'source_kind', 'text', 'output',
] as const;
type WorkPreviewRow = Omit<WorkItemRecord, 'payload'> & {payload: string | null; detail_deferred?: number};

/** Select display facts without recursively copying arguments or structured results. */
function previewPayload(payload: WorkItemData, budget = workItemPreviewBytes): WorkItemData {
  const preview: WorkItemData = payload.worker_relation ? {worker_relation:true} : {};
  for (const key of previewFields) {
    const value = key === 'target_worker_id' ? workerToolTarget(payload) : payload[key];
    if (typeof value === 'string') {
      // Link identities stay exact. Large labels and text get a plain fragment.
      const identity = previewIdentityFields.some(field => field === key);
      preview[key] = identity ? value : value.slice(0, key === 'text' || key === 'output' ? 320 : 120);
    } else if (key === 'duration_ms' && typeof value === 'number') preview.duration_ms = value;
    else continue;
    if (Buffer.byteLength(JSON.stringify(preview)) > budget) delete preview[key];
  }
  return preview;
}

// Keep the addressed worker even when a large tool body is deferred.
function workerToolTarget(payload: WorkItemData): string | undefined {
  const input = payload.input as {agent_id?: unknown; worker_id?: unknown} | undefined;
  const target = payload.target_worker_id ?? (payload.name === 'delegate_worker' ? input?.worker_id
    : payload.name === 'send_message' ? input?.agent_id : undefined);
  return typeof target === 'string' && target ? target : undefined;
}

/** Look up a removed Work position and reject incompatible retries.
 * Args:
 *   root: The decoded product Agent when the transport carries an event body.
 * Returns:
 *   The root identity if the position is covered by a deletion receipt.
 */
export function workRedaction(db: DatabaseSync, node: string, journal: string, seq: number, eventId: string, root?: string): string | undefined {
  const row = one(db, 'SELECT * FROM work_sync_redactions WHERE (node_id=? AND journal_id=? AND seq=?) OR event_id=?', node, journal, seq, eventId);
  if (!row) return undefined;
  if (row.node_id !== node || row.journal_id !== journal || row.seq !== seq || row.event_id !== eventId || (root !== undefined && row.root_agent_id !== root))
    failWorkSync(409, 'event_identity_conflict');
  return row.root_agent_id;
}

/** Default per-call upper bound on `work_sync_redactions` rows deleted per maintenance sweep. */
export const WORK_SYNC_REDACTION_PRUNE_BATCH_LIMIT = 1_000;

/** Prune superseded `work_sync_redactions` tombstones below the committed receipt floor
 * once their deletion operation is no longer in-flight.
 */
export function pruneWorkSyncRedactions(
  db: DatabaseSync,
  scope?: { nodeId: string; journalId: string; throughSeq: number },
  limit = WORK_SYNC_REDACTION_PRUNE_BATCH_LIMIT,
): number {
  const keep = WORK_STORAGE_BOUNDS.imWorkSyncReceiptsKeep;
  const batchLimit = Math.max(1, Math.floor(limit));
  if (scope) {
    const pruneFloor = scope.throughSeq - keep;
    if (pruneFloor <= 0) return 0;
    const res = db
      .prepare(
        `DELETE FROM work_sync_redactions
         WHERE rowid IN (
           SELECT work_sync_redactions.rowid FROM work_sync_redactions
           WHERE node_id=? AND journal_id=? AND seq<=?
             AND NOT EXISTS (
               SELECT 1 FROM agent_deletions d
               WHERE d.operation_id=work_sync_redactions.operation_id AND d.state!='deleted'
             )
           LIMIT ?
         )`,
      )
      .run(scope.nodeId, scope.journalId, pruneFloor, batchLimit);
    return Number(res.changes ?? 0);
  }
  let removed = 0;
  const resFloor = db
    .prepare(
      `DELETE FROM work_sync_redactions
       WHERE rowid IN (
         SELECT work_sync_redactions.rowid FROM work_sync_redactions
         WHERE EXISTS (
           SELECT 1 FROM agent_work_journals j
           WHERE j.node_id=work_sync_redactions.node_id
             AND j.journal_id=work_sync_redactions.journal_id
             AND work_sync_redactions.seq <= j.through_seq - ?
         )
         AND NOT EXISTS (
           SELECT 1 FROM agent_deletions d
           WHERE d.operation_id=work_sync_redactions.operation_id AND d.state!='deleted'
         )
         LIMIT ?
       )`,
    )
    .run(keep, batchLimit);
  removed += Number(resFloor.changes ?? 0);
  const remaining = batchLimit - removed;
  if (remaining <= 0) return removed;
  const hasUploadsTable = Boolean(
    one(db, "SELECT 1 FROM sqlite_master WHERE type='table' AND name='work_sync_uploads'"),
  );
  const uploadGuardSql = hasUploadsTable
    ? `AND NOT EXISTS (
         SELECT 1 FROM work_sync_uploads u
         WHERE u.node_id=work_sync_redactions.node_id
           AND u.journal_id=work_sync_redactions.journal_id
           AND u.committed=0
       )`
    : '';
  // Only prune tombstones for journals that already exist in `agent_work_journals` with a rowid
  // strictly earlier than the node's newest synced journal (`through_seq > 0`). Brand-new
  // rolled-over journals that have not completed their first sync are absent from
  // `agent_work_journals` and must keep their redactions intact.
  const resSuperseded = db
    .prepare(
      `DELETE FROM work_sync_redactions
       WHERE rowid IN (
         SELECT work_sync_redactions.rowid FROM work_sync_redactions
         WHERE EXISTS (
           SELECT 1 FROM agent_work_journals old
           WHERE old.node_id=work_sync_redactions.node_id
             AND old.journal_id=work_sync_redactions.journal_id
             AND old.rowid < (
               SELECT MAX(latest.rowid) FROM agent_work_journals latest
               WHERE latest.node_id=work_sync_redactions.node_id AND latest.through_seq > 0
             )
         )
         ${uploadGuardSql}
         AND NOT EXISTS (
           SELECT 1 FROM agent_deletions d
           WHERE d.operation_id=work_sync_redactions.operation_id AND d.state!='deleted'
         )
         AND EXISTS (
           SELECT 1 FROM agent_deletions d
           WHERE d.operation_id=work_sync_redactions.operation_id AND d.state='deleted'
         )
         LIMIT ?
       )`,
    )
    .run(remaining);
  removed += Number(resSuperseded.changes ?? 0);
  return removed;
}

/** Own the atomic Work journal and its persisted public projection. */
export class WorkRecords {
  readonly summaries: WorkSummaries;
  private reclaimPending = false;

  constructor(readonly db: DatabaseSync) {
    this.summaries = new WorkSummaries(db);
    db.exec(`CREATE TABLE IF NOT EXISTS work_sync_redactions (
      node_id TEXT NOT NULL, journal_id TEXT NOT NULL, seq INTEGER NOT NULL,
      event_id TEXT NOT NULL UNIQUE, root_agent_id TEXT NOT NULL, operation_id TEXT NOT NULL,
      PRIMARY KEY(node_id,journal_id,seq));
      CREATE TABLE IF NOT EXISTS agent_work_revisions (
        root_agent_id TEXT PRIMARY KEY,
        max_revision INTEGER NOT NULL DEFAULT 0,
        max_launch_revision INTEGER NOT NULL DEFAULT 0,
        max_worker_revision INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS agent_work_journal_offsets (
        root_agent_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        journal_id TEXT NOT NULL,
        seq_offset INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(root_agent_id,node_id,journal_id)
      );
      CREATE TABLE IF NOT EXISTS work_sync_identities (
        node_id TEXT NOT NULL,
        journal_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        event_id TEXT NOT NULL,
        identity_sha256 TEXT NOT NULL,
        was_skeleton INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(node_id,journal_id,seq)
      );`);
    const idCols = new Set((db.prepare('PRAGMA table_info(work_sync_identities)').all() as { name: string }[]).map(c => c.name));
    if (!idCols.has('was_skeleton')) db.exec('ALTER TABLE work_sync_identities ADD COLUMN was_skeleton INTEGER NOT NULL DEFAULT 0');
    const cols = new Set((db.prepare('PRAGMA table_info(agent_work_events)').all() as { name: string }[]).map(c => c.name));
    if (!cols.has('canonical_seq')) db.exec('ALTER TABLE agent_work_events ADD COLUMN canonical_seq INTEGER');
    if (!cols.has('identity_sha256')) db.exec('ALTER TABLE agent_work_events ADD COLUMN identity_sha256 TEXT');
    db.exec(`CREATE INDEX IF NOT EXISTS agent_work_events_dreaming_canonical
      ON agent_work_events(root_agent_id,COALESCE(canonical_seq,revision) DESC,session_id,turn_id)
      WHERE type IN ('turn_started','turn_start') AND json_extract(payload,'$.origin')='dreaming';
      CREATE INDEX IF NOT EXISTS agent_work_events_root_type_observed
      ON agent_work_events(root_agent_id,type,observed_at);
      CREATE INDEX IF NOT EXISTS agent_work_events_session_turn
      ON agent_work_events(session_id,turn_id) WHERE turn_id IS NOT NULL;`);
    db.exec(`UPDATE agent_work_turns INDEXED BY agent_work_turns_active_status
      SET payload=json_set(payload,'$.status','unknown')
      WHERE json_extract(payload,'$.status') IN ('running','waiting_permission','unknown')
      AND json_extract(payload,'$.status')!='unknown'`);
  }

  /** Return the current main execution without reading the Agent's full catalog. */
  mainSessionId(root: string): string | null {
    return one(this.db, currentMainSql, root)?.session_id ?? null;
  }

  /** Read one registered execution under its product root.
   * Args:
   *   root: Authorized product Agent identity.
   *   id: Execution identity to resolve.
   * Returns:
   *   Public metadata without the stored JSON column.
   */
  session(root: string, id: string): WorkSessionView {
    const session = this.registeredSession(root, id);
    if (session.scope === 'worker' && !session.has_work_records) failWorkSync(404, 'scope_not_allowed');
    return session;
  }

  private registeredSession(root: string, id: string) {
    const row = one(this.db, 'SELECT * FROM agent_work_sessions WHERE root_agent_id=? AND session_id=?', root, id) as WorkSessionRecord | undefined;
    if (!row) failWorkSync(404, 'scope_not_allowed');
    return this.sessionView(row);
  }

  private sessionView({payload, ...identity}: WorkSessionRecord) {
    const {
      has_turns: _ht,
      evicted_turns: _et,
      latest_turn_id: _ltid,
      latest_turn_status: _lts,
      latest_turn_seq: _ltq,
      latest_active_at: _laa,
      ...metadata
    } = JSON.parse(payload) as SessionMetadata;
    const has_work_records = identity.scope === 'worker' && metadata.worker_records_revision ? true : undefined;
    return {...metadata, ...identity, has_work_records};
  }

  /** Return the current journal sequence offset for an Agent on a given node. */
  currentSeqOffset(root: string, node: string, journalId?: string): number {
    if (journalId) {
      const exact = one(this.db, 'SELECT seq_offset FROM agent_work_journal_offsets WHERE root_agent_id=? AND node_id=? AND journal_id=?', root, node, journalId);
      if (exact) return Number(exact.seq_offset);
    }
    const latest = one(this.db, 'SELECT seq_offset FROM agent_work_journal_offsets WHERE root_agent_id=? AND node_id=? ORDER BY seq_offset DESC LIMIT 1', root, node);
    return latest ? Number(latest.seq_offset) : 0;
  }

  private resolveSeqOffset(root: string, node: string, journalId: string, eventSeq: number): number {
    const existing = one(this.db, 'SELECT seq_offset FROM agent_work_journal_offsets WHERE root_agent_id=? AND node_id=? AND journal_id=?', root, node, journalId);
    if (existing) return Number(existing.seq_offset);
    const maxRev = one(this.db, 'SELECT max_revision AS n FROM agent_work_revisions WHERE root_agent_id=?', root)?.n ?? 0;
    const maxEvent = one(this.db, 'SELECT COALESCE(MAX(COALESCE(canonical_seq,revision)),0) AS n FROM agent_work_events WHERE root_agent_id=?', root)?.n ?? 0;
    const maxTurn = one(this.db, `SELECT COALESCE(MAX(t.seq),0) AS n FROM agent_work_turns t
      JOIN agent_work_sessions s ON s.session_id=t.session_id WHERE s.root_agent_id=?`, root)?.n ?? 0;
    const maxItem = one(this.db, `SELECT COALESCE(MAX(CASE WHEN i.revision>i.seq THEN i.revision ELSE i.seq END),0) AS n FROM agent_work_items i
      JOIN agent_work_sessions s ON s.session_id=i.session_id WHERE s.root_agent_id=?`, root)?.n ?? 0;
    const existingMax = Math.max(Number(maxRev), Number(maxEvent), Number(maxTurn), Number(maxItem));
    const seqOffset = Math.max(0, existingMax - (eventSeq - 1));
    this.db
      .prepare('INSERT INTO agent_work_journal_offsets(root_agent_id,node_id,journal_id,seq_offset) VALUES(?,?,?,?)')
      .run(root, node, journalId, seqOffset);
    return seqOffset;
  }

  private bumpRevisionWatermark(root: string, canonicalSeq: number, isLaunch: boolean, isFirstWorker: boolean) {
    this.db
      .prepare(`INSERT INTO agent_work_revisions(root_agent_id,max_revision,max_launch_revision,max_worker_revision)
        VALUES(?,?,?,?)
        ON CONFLICT(root_agent_id) DO UPDATE SET
          max_revision=MAX(max_revision,excluded.max_revision),
          max_launch_revision=MAX(max_launch_revision,excluded.max_launch_revision),
          max_worker_revision=MAX(max_worker_revision,excluded.max_worker_revision)`)
      .run(root, canonicalSeq, isLaunch ? canonicalSeq : 0, isFirstWorker ? canonicalSeq : 0);
  }

  /** Page a catalog or the matching executions for one legacy link.
   * Args:
   *   root: Authorized product Agent identity.
   *   after: Exclusive execution ID from the same filter.
   *   limit: Maximum number of returned executions.
   *   filter: Parent/call or parent/agent evidence from a Work item.
   * Returns:
   *   Matching executions and a stable continuation cursor.
   */
  catalog(root: string, after: string, limit: number, filter: WorkCatalogFilter): WorkCatalogPage {
    const {parent, call, agent} = filter;
    // Continuations keep the match class chosen for their first page. A late
    // exact link cannot reinterpret a weak cursor as a position in another set.
    let mode: WorkCatalogPage['match_mode'];
    if (parent || call || agent) {
      if (after.startsWith('exact:') && call) { mode='exact'; after=after.slice(6); }
      else if (after.startsWith('weak:') && agent) { mode='weak'; after=after.slice(5); }
      else if (after) fail(400,'invalid_cursor');
      else if (call && this.exactChild(root,parent!,call)) mode='exact';
      else if (agent) mode='weak';
      else return {sessions:[],next_cursor:null,match_mode:'exact'};
    }
    const bindings: string[] = [root, after];
    let sql = `SELECT * FROM agent_work_sessions WHERE root_agent_id=? AND session_id>?
      AND ${readableSession} AND (scope!='global_main' OR COALESCE(json_extract(payload,'$.retired'),0)!=0)`;
    if (filter.historical) sql += " AND scope IN ('cron','global_main')";
    if (parent) { sql += ' AND parent_session_id=?'; bindings.push(parent); }
    if (mode === "exact") { sql += " AND json_extract(payload,'$.parent_tool_call_id')=?"; bindings.push(call!); }
    else if (mode === "weak") { sql += " AND json_extract(payload,'$.child_agent_id')=?"; bindings.push(agent!); }
    const rows = all(this.db, sql + ' ORDER BY session_id LIMIT ?', ...bindings, limit + 1) as WorkSessionRecord[];
    const sessions = rows.slice(0, limit).map(row => this.sessionView(row));
    const end=sessions.at(-1)?.session_id;
    return {sessions,next_cursor:rows.length > limit ? (mode ? mode+':'+end : end!) : null,
      ...(mode ? {match_mode:mode} : {})};
  }
  private exactChild(root:string,parent:string,call:string):boolean {
    return !!one(this.db, `SELECT 1 FROM agent_work_sessions
      WHERE root_agent_id=? AND parent_session_id=? AND json_extract(payload,'$.parent_tool_call_id')=? AND ${readableSession} LIMIT 1`,root,parent,call);
  }
  /** Retain execution identity while applying the existing main-session replacement rules.
   * Args:
   *   root: Product Agent owning the execution.
   *   session: Durable execution identity.
   *   node: Authenticated producer node.
   *   p: Decoded registration metadata.
   *   metadataOnly: Retain identity alone when content authority has been revoked.
   */
  register(root: string, session: string, node: string, p: SessionMetadata, metadataOnly = false) {
    if (!["global_main", "subagent", "workflow", "cron", "worker"].includes(p.scope ?? ""))
      failWorkSync(400, 'invalid_scope');
    if (["subagent", "workflow", "worker"].includes(p.scope ?? "")) {
      const parent = this.session(root, p.parent_session_id ?? "");
      if (parent.scope === "worker" || (p.scope === "worker" && (parent.scope !== "global_main" || parent.node_id !== node)))
        failWorkSync(409, 'invalid_worker_parent');
    }
    const old = one(this.db, "SELECT * FROM agent_work_sessions WHERE session_id=?", session) as WorkSessionRecord | undefined;
    if (
      old &&
      (old.root_agent_id !== root ||
        old.node_id !== node ||
        old.scope !== p.scope ||
        old.parent_session_id !== (p.parent_session_id ?? null))
    )
      failWorkSync(409, 'session_identity_conflict');
    if (p.scope === 'worker' && old) {
      const previous = this.sessionView(old);
      if ((previous.runtime !== undefined && previous.runtime !== p.runtime) ||
          (previous.call_id !== undefined && previous.call_id !== p.call_id) ||
          (previous.title !== undefined && previous.title !== p.title))
        failWorkSync(409, 'session_identity_conflict');
      if (previous.worker_records_revision) p.worker_records_revision = previous.worker_records_revision;
    }
    if (p.scope === "global_main") {
      const oldPayload = old ? (JSON.parse(old.payload) as SessionMetadata) : undefined;
      if (oldPayload?.retired && !oldPayload.historical_only) {
        if (!(p.retired === true && p.retired_reason === 'runtime_switch')) {
          failWorkSync(409, 'retired_main_session');
        }
      }
      const other = one(
        this.db,
        currentMainSql,
        root,
      );
      if (other && other.session_id !== session && p.retired !== true) {
        const isPaRestore = Boolean(
          one(this.db, "SELECT 1 FROM personal_agent_bindings WHERE agent_id=? AND node_id=? AND status='active'", root, node),
        );
        // Runtime metadata can arrive ahead of the profile commit. A difference
        // in runtime alone never authorizes replacement of another live root.
        const isAuthorizedRuntimeSwitch = p.supersedes_session_id === other.session_id || p.retired_reason === 'runtime_switch';
        if (!isPaRestore && !isAuthorizedRuntimeSwitch) {
          failWorkSync(409, 'main_session_conflict');
        }
        const reason = isAuthorizedRuntimeSwitch ? 'runtime_switch' : 'pa_restore';
        this.db
          .prepare("UPDATE agent_work_sessions SET payload=json_set(payload,'$.retired',json('true'),'$.retired_reason',?) WHERE session_id=?")
          .run(reason, other.session_id);
      }
    }
    let mergedPayload = p;
    if (!metadataOnly && old) {
      const oldPayload = JSON.parse(old.payload) as SessionMetadata;
      const preservedProjection: SessionProjectionMeta = {
        ...(oldPayload.has_turns ? { has_turns: true } : {}),
        ...(oldPayload.evicted_turns ? { evicted_turns: true } : {}),
        ...(oldPayload.latest_turn_id !== undefined ? { latest_turn_id: oldPayload.latest_turn_id } : {}),
        ...(oldPayload.latest_turn_status !== undefined ? { latest_turn_status: oldPayload.latest_turn_status } : {}),
        ...(oldPayload.latest_turn_seq !== undefined ? { latest_turn_seq: oldPayload.latest_turn_seq } : {}),
        ...(oldPayload.latest_active_at !== undefined ? { latest_active_at: oldPayload.latest_active_at } : {}),
      };
      if (p.scope === "global_main") {
        const preservedSupersedes =
          typeof oldPayload.supersedes_session_id === "string" && !p.supersedes_session_id
            ? { supersedes_session_id: oldPayload.supersedes_session_id }
            : {};
        const sameRuntime = !p.runtime || !oldPayload.runtime || p.runtime === oldPayload.runtime;
        const preservedDisplayName =
          typeof oldPayload.runtime_display_name === "string" && !p.runtime_display_name && sameRuntime
            ? { runtime_display_name: oldPayload.runtime_display_name }
            : {};
        mergedPayload = { ...(oldPayload.runtime ? {runtime:oldPayload.runtime} : {}), ...preservedProjection, ...preservedSupersedes, ...preservedDisplayName, ...p };
      } else {
        mergedPayload = { ...preservedProjection, ...p };
      }
    }
    this.db
      .prepare(
        "INSERT INTO agent_work_sessions VALUES(?,?,?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET payload=excluded.payload",
      )
      .run(session, root, node, p.scope!, p.parent_session_id ?? null, metadataOnly
        ? old?.payload ?? JSON.stringify({ scope: p.scope, parent_session_id: p.parent_session_id ?? null, ...(p.scope === 'worker' && {runtime:p.runtime, call_id:p.call_id}) })
        : JSON.stringify(mergedPayload));
  }
  /** Commit journal, projections and watermark in one transaction.
   * Args:
   *   node: Authenticated producer node, supplied by the transport adapter.
   *   p: Decoded batch retaining original payload objects.
   *   historical: HTTP recovery may register an old main execution as history.
   *   liveSince: HTTP events observed before this registration stay history-only.
   * Returns:
   *   Committed acknowledgement and roots to notify after the transaction.
   */
  append(node: string, p: WorkAppendBatch, historical = false, liveSince = Infinity, edgeRelay = false): {
    ack: WorkAppendAck;
    appliedRoots: Set<string>;
    appliedCountsByRoot: Map<string, number>;
    terminalRoots: Set<string>;
    changedChats: Set<string>;
    appliedEvents: WorkAppendBatch["events"];
  } {
    let through =
      one(
        this.db,
        "SELECT through_seq FROM agent_work_journals WHERE node_id=? AND journal_id=?",
        node,
        p.journal_id,
      )?.through_seq ?? 0;
    if (p.from_seq > through + 1)
      return { ack: {
        journal_id: p.journal_id,
        through_seq: through,
        expected_seq: through + 1,
      }, appliedRoots: new Set(), appliedCountsByRoot: new Map(), terminalRoots: new Set(), changedChats: new Set(), appliedEvents: [] };
    const appliedRoots = new Set<string>();
    const appliedCountsByRoot = new Map<string, number>();
    const terminalRoots = new Set<string>();
    const changedChats = new Set<string>();
    const appliedEvents: WorkAppendBatch["events"][number][] = [];
    const bindingEpochRow = one(this.db, 'SELECT node_epoch FROM node_binding_state WHERE node_id=?', node);
    const nodeEpoch = typeof bindingEpochRow?.node_epoch === 'number' && Number.isSafeInteger(bindingEpochRow.node_epoch)
      ? bindingEpochRow.node_epoch
      : undefined;
    transaction(this.db, () => {
      for (const [i, e] of p.events.entries()) {
        if (e.seq !== p.from_seq + i) failWorkSync(400, 'invalid_sequence');
        if (workRedaction(this.db, node, p.journal_id, e.seq, e.event_id, e.root_agent_id)) {
          if (e.seq > through + 1) failWorkSync(400, 'invalid_sequence');
          through = Math.max(through, e.seq);
          continue;
        }
        if (e.type === workRedactedType) failWorkSync(409, 'work_redaction_required');
        const profile = one(
          this.db,
          "SELECT * FROM agent_profiles WHERE agent_id=? AND node_id=? AND work_mode='global' AND is_stale=0",
          e.root_agent_id,
          node,
        );
        if (!profile) failWorkSync(403, 'scope_not_allowed');
        const identityHash = workEventIdentityHash(e);
        const old = one(
          this.db,
          "SELECT * FROM agent_work_events WHERE node_id=? AND journal_id=? AND seq=?",
          node,
          p.journal_id,
          e.seq,
        ) as WorkEventRecord | undefined;
        if (old) {
          const payloadMatches = old.identity_sha256
            ? old.identity_sha256 === identityHash
            : old.payload === JSON.stringify(e.payload) || sha256Hex(old.payload) === identityHash;
          if (
            old.event_id !== e.event_id ||
            old.root_agent_id !== e.root_agent_id ||
            old.session_id !== e.session_id ||
            old.type !== e.type || old.turn_id !== (e.turn_id ?? null) ||
            (e.observed_at !== undefined && old.observed_at !== e.observed_at) || !payloadMatches
          )
            failWorkSync(409, 'event_identity_conflict');
          continue;
        }
        // Revoked or pruned content is never replayed. Verify identity if a receipt remains.
        if (e.seq <= through) {
          const idReceipt = one(
            this.db,
            'SELECT event_id,identity_sha256 FROM work_sync_identities WHERE node_id=? AND journal_id=? AND seq=?',
            node,
            p.journal_id,
            e.seq,
          );
          if (idReceipt && (idReceipt.event_id !== e.event_id || idReceipt.identity_sha256 !== identityHash))
            failWorkSync(409, 'event_identity_conflict');
          continue;
        }
        if (e.seq !== through + 1) failWorkSync(400, 'invalid_sequence');
        const available = agentAvailable(this.db, profile);
        const fact = decodeWorkEvent(e).fact;
        const observedAt = e.observed_at ?? now();
        let live = !historical || (typeof e.observed_at === 'string' && Date.parse(e.observed_at) >= liveSince);
        let firstWorkerRecord = false;
        if (fact?.type === 'worker_state') {
          const {runtime, runtime_display_name, call_id, parent_session_id, title, status} = fact.payload;
          const relation = {runtime, ...(runtime_display_name ? {runtime_display_name} : {}), call_id, parent_session_id, title, status, parent_tool_call_id:call_id,
            scope:'worker' as const, last_active_at:observedAt};
          this.register(e.root_agent_id, e.session_id, node, relation, !available);
        } else if (fact?.type === "session_registered") {
          if (historical && fact.payload.scope === 'global_main') {
            const existing = one(this.db,'SELECT * FROM agent_work_sessions WHERE session_id=?',e.session_id);
            if (existing) {
              if (existing.root_agent_id!==e.root_agent_id || existing.node_id!==node || existing.scope!=='global_main') failWorkSync(409, 'session_identity_conflict');
              // Preserve runtime_display_name / supersedes_session_id delivered by WorkSync when
              // agent.session.ensure pre-created the session row without those fields.
              if (available) {
                const oldPayload = JSON.parse(String(existing.payload)) as SessionMetadata;
                const runtimeChanged = fact.payload.runtime && fact.payload.runtime !== oldPayload.runtime;
                const nextDisplayName = runtimeChanged ? fact.payload.runtime_display_name
                  : oldPayload.runtime_display_name ?? fact.payload.runtime_display_name;
                const nextSupersedes = !oldPayload.supersedes_session_id && fact.payload.supersedes_session_id
                  ? fact.payload.supersedes_session_id
                  : undefined;
                // A historical registration cannot claim the live root. An explicit retirement
                // still closes its own identity, including intermediate sessions never ensured.
                const retire = fact.payload.retired && fact.payload.retired_reason === 'runtime_switch';
                if (runtimeChanged || nextDisplayName !== oldPayload.runtime_display_name || nextSupersedes || retire) {
                  const merged = {
                    ...oldPayload,
                    ...(retire ? { retired: true, retired_reason: 'runtime_switch', historical_only: undefined } : {}),
                    runtime: fact.payload.runtime ?? oldPayload.runtime,
                    runtime_display_name: nextDisplayName,
                    ...(nextSupersedes ? { supersedes_session_id: nextSupersedes } : {}),
                  };
                  this.db
                    .prepare('UPDATE agent_work_sessions SET payload=? WHERE session_id=?')
                    .run(JSON.stringify(merged), e.session_id);
                }
              }
            } else this.db.prepare('INSERT INTO agent_work_sessions VALUES(?,?,?,?,?,?)').run(e.session_id,e.root_agent_id,node,'global_main',null,JSON.stringify({...e.payload,retired:true,historical_only:!fact.payload.retired}));
          } else this.register(e.root_agent_id, e.session_id, node, fact.payload, !available);
        }
        else if (available || e.type === "session_linked") {
          const session = this.registeredSession(e.root_agent_id, e.session_id);
          if (session.retired || session.historical_only) live = false;
          if (session.scope === 'worker') {
            const nativeControl = session.runtime === 'dsh' && e.type === 'control_result';
            const nativeDetail = session.runtime === 'dsh' && (e.type === 'model_selected' || e.type === 'injection_consumed');
            if (session.node_id !== node || !(nativeControl || (e.turn_id && (workerDetailEvents.has(e.type) || nativeDetail))))
              failWorkSync(403, 'scope_not_allowed');
            firstWorkerRecord = !session.has_work_records;
          }
        }
        if (fact?.type === "session_linked") {
          if (fact.payload.parent_session_id !== e.session_id) failWorkSync(403, 'scope_not_allowed');
          if (e.payload.child_turn_id && e.payload.parent_tool_call_id) {
            // A per-wake edge is independent of session registration. Repeated
            // wakes must preserve the worker's original dispatch and runtime.
            const child = one(this.db, 'SELECT root_agent_id,node_id,parent_session_id FROM agent_work_sessions WHERE session_id=?', fact.payload.child_session_id);
            if (child && (child.root_agent_id !== e.root_agent_id || child.node_id !== node || child.parent_session_id !== e.session_id))
              failWorkSync(409, 'session_identity_conflict');
          } else {
            this.register(e.root_agent_id, fact.payload.child_session_id, node, {
              ...fact.payload,
              scope: fact.payload.workflow_run_id ? "workflow" : "subagent",
              parent_session_id: e.session_id,
            }, !available);
          }
        }
        if (!available) { through = e.seq; continue; }
        const seqOffset = this.resolveSeqOffset(e.root_agent_id, node, p.journal_id, e.seq);
        const canonicalSeq = seqOffset + e.seq;
        const useSkeleton = edgeRelay || e.skeleton === true;
        const storedEventPayload = useSkeleton && e.skeleton !== true && skeletonizableEventTypes.has(e.type)
          ? skeletonizeWorkItemPayload(e.type.startsWith('tool_') ? 'tool' : e.type, e.payload).payload
          : e.payload;
        this.db
          .prepare(
            "INSERT INTO agent_work_events(node_id,journal_id,seq,event_id,root_agent_id,session_id,turn_id,type,observed_at,payload,canonical_seq,identity_sha256) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
          )
          .run(
            node,
            p.journal_id,
            e.seq,
            e.event_id,
            e.root_agent_id,
            e.session_id,
            e.turn_id ?? null,
            e.type,
            observedAt,
            JSON.stringify(storedEventPayload),
            canonicalSeq,
            identityHash,
          );
        const revision = canonicalSeq;
        this.bumpRevisionWatermark(e.root_agent_id, revision, launchRevisionEventTypes.has(e.type), firstWorkerRecord);
        if (firstWorkerRecord)
          this.db.prepare("UPDATE agent_work_sessions SET payload=json_set(payload,'$.worker_records_revision',?) WHERE session_id=?").run(revision, e.session_id);
        this.project({event: e, fact}, revision, observedAt, useSkeleton, nodeEpoch);
        const linkDirectMessageTurn = (messageId: string, conversationId?: string) => {
          const linked = this.db.prepare(`
            INSERT OR IGNORE INTO direct_message_turns(message_id,session_id,turn_id,replied)
            SELECT r.message_id,?,?,
              CASE WHEN EXISTS (
                SELECT 1 FROM messages reply JOIN users agent_u ON agent_u.id=reply.sender_user_id
                WHERE reply.conversation_id=m.conversation_id
                  AND reply.thread_root_id IS NULL
                  AND reply.sender_type='agent'
                  AND reply.delivery_status='completed'
                  AND agent_u.username='agent:'||?
                  AND reply.rowid > m.rowid
              ) THEN 1 ELSE 0 END
            FROM relay_tasks r
            JOIN messages m ON m.id=r.message_id
            JOIN conversations c ON c.id=r.conversation_id
            WHERE r.message_id=? AND (? IS NULL OR r.conversation_id=?)
              AND m.thread_root_id IS NULL
              AND c.type='direct' AND c.external_source IS NULL
              AND r.status IN ('queued','sent','accepted') AND r.idempotency_key NOT LIKE 'retry:%'
              AND json_extract(r.payload_json,'$.agent_id')=? AND json_extract(r.payload_json,'$.metadata.agent_receipt')=1
          `).run(
            e.session_id,
            e.turn_id!,
            e.root_agent_id,
            messageId,
            conversationId ?? null,
            conversationId ?? null,
            e.root_agent_id,
          );
          if (linked.changes) {
            const chatId = conversationId ?? one(this.db, 'SELECT conversation_id FROM messages WHERE id=?', messageId)?.conversation_id;
            if (typeof chatId === 'string' && chatId) changedChats.add(chatId);
          }
        };
        if (e.turn_id && fact?.type === 'inbox_read_committed') {
          // Work sources may include other chats, partial reads and PA observations.
          // Match only the actual recipient of a still-open human DM.
          for (const ref of fact.payload.source_refs ?? []) {
            if (!ref || typeof ref !== 'object' || !('complete_message' in ref) || ref.complete_message !== true ||
                !('message_id' in ref) || typeof ref.message_id !== 'string' ||
                !('conversation_id' in ref) || typeof ref.conversation_id !== 'string') continue;
            linkDirectMessageTurn(ref.message_id, ref.conversation_id);
          }
        } else if (e.turn_id && (fact?.type === 'turn_started' || fact?.type === 'turn_start')) {
          // External CLI turns report the triggering human message directly on turn_started
          // without emitting DSH's inbox_read_committed event.
          const trigger = fact.payload.trigger as { kind?: unknown; source?: { messageId?: unknown } } | null | undefined;
          if (trigger?.kind === 'human' && typeof trigger.source?.messageId === 'string' && trigger.source.messageId) {
            linkDirectMessageTurn(trigger.source.messageId);
          }
        } else if (e.turn_id && e.type === 'message_sent' && typeof e.payload.message_id === 'string') {
          // Any main-timeline DM reply from this turn settles all prior messages in the
          // same conversation regardless of reply_to, without dismissing newer input.
          const reply = one(this.db, `SELECT rowid, conversation_id
            FROM messages WHERE id=? AND sender_type='agent' AND thread_root_id IS NULL`, e.payload.message_id);
          if (reply && this.db.prepare(`
            UPDATE direct_message_turns SET replied=1 WHERE session_id=? AND turn_id=? AND replied=0
              AND EXISTS (
                SELECT 1 FROM messages m
                WHERE m.id=direct_message_turns.message_id
                  AND m.conversation_id=?
                  AND m.thread_root_id IS NULL
                  AND m.rowid < ?
              )
          `).run(e.session_id, e.turn_id, reply.conversation_id, reply.rowid).changes) changedChats.add(reply.conversation_id);
        } else if (e.turn_id && ['turn_end','run_completed','run_failed','run_cancelled','permission_request','permission_resolved'].includes(e.type)) {
          for (const row of all(this.db, `SELECT m.conversation_id FROM direct_message_turns d
            JOIN messages m ON m.id=d.message_id WHERE d.session_id=? AND d.turn_id=?`, e.session_id, e.turn_id))
            changedChats.add(row.conversation_id);
        }
        appliedRoots.add(e.root_agent_id);
        appliedCountsByRoot.set(e.root_agent_id, (appliedCountsByRoot.get(e.root_agent_id) ?? 0) + 1);
        if (
          e.type === 'turn_end'
          || e.type === 'run_completed'
          || e.type === 'run_failed'
          || e.type === 'run_cancelled'
          || (fact?.type === 'worker_state' && ['completed', 'failed', 'interrupted'].includes(fact.payload.status))
        ) {
          terminalRoots.add(e.root_agent_id);
        }
        if (live) appliedEvents.push(e);
        through = e.seq;
      }
      this.db
        .prepare(
          "INSERT INTO agent_work_journals VALUES(?,?,?) ON CONFLICT(node_id,journal_id) DO UPDATE SET through_seq=excluded.through_seq",
        )
        .run(node, p.journal_id, through);
    });
    return { ack: { journal_id: p.journal_id, through_seq: through }, appliedRoots, appliedCountsByRoot, terminalRoots, changedChats, appliedEvents };
  }
  private project({event: e, fact}: DecodedWorkEvent, revision: number, observedAt: string, useSkeleton = false, nodeEpoch?: number) {
    const p = e.payload,
      kind = e.type,
      session = e.session_id;
    const workerUsage = fact?.type === 'worker_state' ? fact.payload.turn_usage : undefined;
    let turnId = workerUsage?.turn_id ?? e.turn_id;
    let terminalWorker: WorkWorkerFields['status'] | undefined;
    if (fact?.type === 'worker_state' && !workerUsage) {
      if (fact.payload.runtime === 'dsh' || !['completed','failed','interrupted'].includes(fact.payload.status)) return;
      // Cold recovery can report the process exit without a final CLI turn event.
      const active = one(this.db, 'SELECT turn_id FROM agent_work_active_turns WHERE session_id=? ORDER BY seq DESC LIMIT 1', session);
      if (!active) return;
      turnId = active.turn_id;
      terminalWorker = fact.payload.status;
    }
    if (!turnId && p.run_id && !["cron_trigger", "cron_delivery"].includes(kind))
      turnId = one(
        this.db,
        "SELECT turn_id FROM agent_work_turns WHERE session_id=? AND json_extract(payload,'$.run_id')=? ORDER BY seq DESC LIMIT 1",
        session,
        p.run_id,
      )?.turn_id;
    if (!turnId) {
      if (
        [
          "control_result",
          "recording_degraded",
          "model_fallback",
          "cron_trigger",
          "cron_delivery",
        ].includes(kind)
      )
        this.db
          .prepare("INSERT INTO agent_work_items VALUES(?,?,?,?,?,?,?,?)")
          .run(
            session,
            "",
            e.event_id,
            revision,
            kind,
            e.observed_at ?? null,
            JSON.stringify(p),
            revision,
          );
      return;
    }
    const prior = one(
      this.db,
      "SELECT * FROM agent_work_turns WHERE session_id=? AND turn_id=?",
      session,
      turnId,
    ) as WorkTurnRecord | undefined;
    const turn: WorkTurnData = prior
      ? JSON.parse(prior.payload)
      : {
          session_id: session,
          turn_id: turnId,
          status: "unknown",
          usage: null,
          source_refs: [],
        };
    if (nodeEpoch !== undefined && (!prior || fact?.type === "turn_started" || fact?.type === "turn_start")) {
      // Preserve the original epoch on non-start backlog events so an older epoch's
      // turn_end-less orphan still closes once the new epoch finishes catching up.
      turn.node_epoch = nodeEpoch;
    }
    const prevProgressMs = typeof turn.last_progress_at === 'string' ? Date.parse(turn.last_progress_at) : NaN;
    const obsProgressMs = Date.parse(observedAt);
    if (Number.isFinite(obsProgressMs) && (!Number.isFinite(prevProgressMs) || obsProgressMs > prevProgressMs)) {
      turn.last_progress_at = observedAt;
    }
    if (fact?.type === "inbox_wake_admitted")
      turn.trigger = { kind: "inbox", submission_id: fact.payload.submission_id };
    if (fact?.type === "turn_started" || fact?.type === "turn_start") {
      const p = fact.payload;
      Object.assign(turn, {
        status: "running",
        origin: p.origin,
        trigger: p.trigger,
        job_id: p.trigger?.job_id,
        model_id: p.model_id ?? p.model,
        run_id: p.run_id,
        started_at: p.started_at ?? e.observed_at,
      });
    }
    const wasEnded = turn.finished_at != null;
    const previousTokens = turn.usage?.total_tokens;
    const ended = fact?.type === "turn_end" || fact?.type === "run_completed" || fact?.type === "run_failed" || fact?.type === "run_cancelled";
    if (ended) {
      const p = fact.payload;
      Object.assign(turn, {
        status: workTerminalStatus(kind, p),
        finished_at: p.finished_at ?? observedAt,
        elapsed_ms: p.elapsed_ms ?? p.duration_ms,
        error: p.error,
        model_id: p.model ?? turn.model_id,
      });
      if (turn.origin === 'dreaming') {
        const {tool_count, model_request_state} = p;
        if (typeof tool_count === 'number' && Number.isSafeInteger(tool_count) && tool_count >= 0) turn.tool_count = tool_count;
        if (model_request_state === 'none' || model_request_state === 'requested') turn.model_request_state = model_request_state;
      }
      if (p.usage)
        turn.usage = {
          ...p.usage,
          context_used: p.usage.context_used ?? p.usage.prompt_tokens,
          output: p.usage.output ?? p.usage.completion_tokens,
          context_window: p.context_window ?? p.usage.context_window,
        };
    }
    if (terminalWorker) {
      turn.status = terminalWorker;
      turn.finished_at = observedAt;
    }
    if (workerUsage) {
      // A retried legacy usage report can share the native turn ID with a detailed end.
      if (!wasEnded) {
        turn.status = 'ended';
        turn.finished_at = observedAt;
      }
      if (workerUsage.total_tokens !== null && (turn.status === 'ended' || turn.usage?.total_tokens === undefined))
        turn.usage = {...turn.usage, total_tokens:workerUsage.total_tokens};
    }
    if (fact?.type === "model_selected") turn.model_id = fact.payload.model;
    if (kind === "permission_request") turn.status = "waiting_permission";
    if (fact?.type === "permission_resolved" && turn.status === "waiting_permission") {
      const p = fact.payload;
      turn.status = one(
        this.db,
        "SELECT 1 FROM agent_work_items WHERE session_id=? AND turn_id=? AND kind='permission' AND item_id!=? AND json_extract(payload,'$.status')='pending'",
        session,
        turnId,
        `permission:${p.request_id}`,
      )
        ? "waiting_permission"
        : "running";
    }
    if (p.source_refs) turn.source_refs = p.source_refs;
    const turnSeq = prior?.seq ?? revision;
    this.db
      .prepare(
        "INSERT INTO agent_work_turns VALUES(?,?,?,?) ON CONFLICT(session_id,turn_id) DO UPDATE SET payload=excluded.payload",
      )
      .run(session, turnId, turnSeq, JSON.stringify(turn));
    const activeAt = turn.finished_at ?? turn.started_at ?? observedAt;
    this.db
      .prepare(`UPDATE agent_work_sessions
        SET payload=CASE
          WHEN json_extract(payload,'$.latest_turn_seq') IS NULL OR ? >= json_extract(payload,'$.latest_turn_seq')
          THEN json_set(payload,'$.has_turns',json('true'),'$.latest_turn_id',?,'$.latest_turn_status',?,'$.latest_turn_seq',?,'$.latest_active_at',?)
          ELSE json_set(payload,'$.has_turns',json('true'))
        END
        WHERE session_id=?`)
      .run(turnSeq, turnId, turn.status, turnSeq, activeAt, session);
    if (ended || workerUsage || terminalWorker) updateWorkLifetimeUsage(this.db, session, wasEnded, previousTokens, turn.usage?.total_tokens);
    if (workerUsage || terminalWorker) return;
    if (
      [
        "turn_started",
        "turn_start",
        "model_selected",
        "turn_end",
        "tool_result_committed",
        "turn_input_committed",
        "run_heartbeat",
        "inbox_wake_admitted",
      ].includes(kind)
    )
      return;
    let itemKind = kind, id = e.event_id, call: string | undefined;
    switch (fact?.type) {
      case 'tool_start': case 'tool_end': case 'draft_withheld':
      case 'message_sent': case 'dispatch_confirmed': case 'inbox_read_committed':
        call = fact.payload.call_id ?? fact.payload.tool_call_id;
        if (call) { itemKind = 'tool'; id = `tool:${call}`; }
        break;
      case 'permission_request': case 'permission_resolved':
        itemKind = 'permission'; id = `permission:${fact.payload.request_id}`; break;
      case 'message': case 'message_delta': case 'text_delta':
        if (fact.payload.message_id) id = `message:${fact.payload.message_id}`;
        break;
    }
    const old = one(
      this.db,
      "SELECT * FROM agent_work_items WHERE session_id=? AND turn_id=? AND item_id=?",
      session,
      turnId,
      id,
    ) as WorkItemRecord | undefined;
    const payload: WorkItemData = old ? JSON.parse(old.payload) : {};
    if (itemKind === "tool") {
      if (fact?.type === "tool_start" || fact?.type === "tool_end") {
        const p = fact.payload;
        Object.assign(payload, p, {
          input: p.arguments ?? payload.input ?? {},
          reason: p.reason_code,
          id: call,
          status:
            kind === "tool_start" ? "running" : p.error || p.is_error ? "failed" : "completed",
          output: p.presentation?.summary ?? payload.output,
          name: p.name ?? p.tool_name ?? payload.name ?? "tool",
        });
        for (const key of ["label", "summary", "detail", "emoji"])
          if (p.presentation?.[key] !== undefined) payload[key] = p.presentation[key];
      } else (payload.work_facts ??= []).push({ type: kind, ...p });
    } else if (fact?.type === "permission_request" || fact?.type === "permission_resolved") {
      const p = fact.payload;
      Object.assign(payload, p.permission_request ?? p, {
        lifecycle_revision:p.lifecycle_revision??p.permission_request?.lifecycle_revision,
        node_epoch:
          one(
            this.db,
            "SELECT b.node_epoch FROM node_binding_state b JOIN agent_work_sessions s ON s.node_id=b.node_id WHERE s.session_id=?",
            session,
          )?.node_epoch ?? 0,
        status: kind === "permission_resolved" ? "resolved" : "pending",
      });
    } else if (fact?.type === "message_delta" || fact?.type === "text_delta")
      payload.text = (payload.text ?? "") + (fact.payload.text ?? fact.payload.delta ?? "");
    else Object.assign(payload, p);
    payload.seq = old?.seq ?? revision;
    const finalPayload = useSkeleton
      ? { ...skeletonizeWorkItemPayload(itemKind, payload).payload, seq: payload.seq }
      : payload;
    const serialized = JSON.stringify(finalPayload);
    this.db
      .prepare(
        "INSERT INTO agent_work_items VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(session_id,turn_id,item_id) DO UPDATE SET payload=excluded.payload,revision=excluded.revision",
      )
      .run(
        session,
        turnId,
        id,
        payload.seq,
        itemKind,
        e.observed_at ?? null,
        serialized,
        revision,
      );
    if (Buffer.byteLength(serialized) > workItemPreviewBytes) {
      this.db.prepare(`INSERT INTO agent_work_item_previews VALUES(?,?,?,?,?)
        ON CONFLICT(session_id,turn_id,item_id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload`)
        .run(session, turnId, id, revision, JSON.stringify(previewPayload(finalPayload)));
    } else if (old && Buffer.byteLength(old.payload) > workItemPreviewBytes) {
      this.db.prepare('DELETE FROM agent_work_item_previews WHERE session_id=? AND turn_id=? AND item_id=?')
        .run(session, turnId, id);
    }
  }
  /** Page decoded items for a registered execution.
   * Args:
   *   root: Authorized product Agent identity.
   *   session: Registered execution identity.
   *   turn: Logical turn, or an empty string for control records.
   *   after: Exclusive item sequence cursor.
   *   limit: Maximum number of returned items.
   *   afterRevision: Exclusive change cursor when following an active turn.
   *   watermarked: Include the revision and exact child-link state with the page.
   *   preview: Defer large bodies while preserving the full-item cursor.
   * Returns:
   *   Public items and the next page cursor.
   */
  items(root: string, session: string, turn: string, after = 0, limit = 100, afterRevision?: number, watermarked = false, preview = false): WorkItemsPage {
    const registered = this.session(root, session);
    const order = afterRevision === undefined ? 'seq' : 'revision';
    // Older tools can predate stored previews. Project only the visible page's
    // compact headers in SQLite without transferring raw results or reindexing history.
    const sql = preview ? `SELECT i.session_id,i.turn_id,i.item_id,i.seq,i.kind,i.observed_at,i.revision,
        CASE WHEN octet_length(i.payload) <= ${workItemPreviewBytes} THEN i.payload
          WHEN p.payload IS NOT NULL THEN p.payload
          WHEN i.kind='tool' THEN json_object(
            'id', substr(i.item_id,6),
            'name', substr(json_extract(i.payload,'$.name'),1,120),
            'status', json_extract(i.payload,'$.status'),
            'reason', json_extract(i.payload,'$.reason'),
            'duration_ms', json_extract(i.payload,'$.duration_ms'),
            'output', substr(json_extract(i.payload,'$.output'),1,320),
            'child_session_id', coalesce(json_extract(i.payload,'$.child_session_id'),json_extract(i.payload,'$.detail.child_session_id')),
            'detail', json_object('delegation_kind',json_extract(i.payload,'$.detail.delegation_kind'))
          )
        END AS payload,
        octet_length(i.payload) > ${workItemPreviewBytes} AS detail_deferred
      FROM agent_work_items i LEFT JOIN agent_work_item_previews p
        ON p.session_id=i.session_id AND p.turn_id=i.turn_id AND p.item_id=i.item_id AND p.revision=i.revision`
      : 'SELECT i.* FROM agent_work_items i';
    const rows = all(this.db,
      `${sql} WHERE i.session_id=? AND i.turn_id=? AND i.${order}>? ORDER BY i.${order} LIMIT ?`,
      session, turn, afterRevision ?? after, limit + 1,
    ) as WorkPreviewRow[];
    const last = rows[Math.min(rows.length, limit) - 1];
    // Synchronous reads take the item page and its initial watermark together.
    const revision = afterRevision !== undefined ? last?.revision ?? afterRevision :
      watermarked ? one(this.db, 'SELECT MAX(revision) AS n FROM agent_work_items WHERE session_id=? AND turn_id=?', session, turn)?.n ?? 0 : undefined;
    const pageRows = rows.slice(0, limit);
    const parsedEntries = pageRows.map(row => {
      const payload: WorkItemData = row.payload === null ? {} : JSON.parse(row.payload);
      const call = payload.id ?? payload.call_id ?? payload.tool_call_id ??
        (preview && row.item_id.startsWith('tool:') ? row.item_id.slice('tool:'.length) : undefined);
      const stripped = payload.detail_stripped === true;
      const workerTarget = row.kind === 'tool' && (payload.name === 'delegate_worker' || payload.name === 'send_message')
        ? workerToolTarget(payload) : undefined;
      const sourceWorker = row.kind === 'message'
        ? (typeof (payload.source_worker_id ?? payload.source_session_id) === 'string'
            ? String(payload.source_worker_id ?? payload.source_session_id) : undefined)
        : undefined;
      return {
        row,
        payload,
        call: typeof call === 'string' ? call : undefined,
        deferred: !!row.detail_deferred && !stripped,
        workerTarget,
        sourceWorker,
      };
    });
    const preloaded = parsedEntries.length > 0
      ? preloadWorkExecutionLinks(
          this.db,
          root,
          session,
          registered.scope,
          parsedEntries.map(e => ({
            row: e.row,
            kind: e.row.kind,
            payload: e.payload,
            deferred: e.deferred,
            call: e.call,
            workerTarget: e.workerTarget,
            sourceWorker: e.sourceWorker,
          })),
        )
      : undefined;
    return {
      ...(revision === undefined ? {} : {revision}),
      items: parsedEntries.map(entry =>
        this.itemView(root, entry.row, registered.scope, watermarked || afterRevision !== undefined, preview, entry.payload, preloaded),
      ),
      next_cursor: rows.length > limit ? String(last![order]) : null,
    };
  }

  /** Read a single exact item after the user asks for its complete body.
   * Args:
   *   root: Authorized product Agent identity.
   *   session: Registered execution identity.
   *   turn: Logical turn that owns the item.
   *   id: Persisted item identity returned by the preview.
   * Returns:
   *   The same complete item shape as the existing full page.
   */
  item(root: string, session: string, turn: string, id: string): WorkItemView {
    const registered = this.session(root, session);
    const row = one(this.db, 'SELECT * FROM agent_work_items WHERE session_id=? AND turn_id=? AND item_id=?', session, turn, id) as WorkItemRecord | undefined;
    if (!row) fail(404, 'work_item_not_found');
    return this.itemView(root, row, registered.scope, true);
  }

  private itemView(
    root: string,
    row: WorkPreviewRow,
    scope: string,
    includeLink: boolean,
    preview = false,
    parsedPayload?: WorkItemData,
    preloaded?: WorkExecutionLinkCache,
  ): WorkItemView {
    const payload: WorkItemData = parsedPayload ?? (row.payload === null ? {} : JSON.parse(row.payload));
    const call = payload.id ?? payload.call_id ?? payload.tool_call_id ??
      (preview && row.item_id.startsWith('tool:') ? row.item_id.slice('tool:'.length) : undefined);
    // Resolve from the registered relation at read time. A dispatch or report can
    // already be on disk when the first detailed worker event arrives.
    if (row.kind === 'tool' && (payload.name === 'delegate_worker' || payload.name === 'send_message')) {
      const target = workerToolTarget(payload);
      let worker;
      if (target) worker = preloaded ? preloaded.childWorkerById(target) : this.childWorker(root, row.session_id, target);
      else if (payload.name === 'delegate_worker' && typeof call === 'string')
        worker = preloaded
          ? preloaded.childWorkerByCall(call)
          : one(this.db, `SELECT session_id,json_extract(payload,'$.worker_records_revision') AS detailed
              FROM agent_work_sessions WHERE root_agent_id=? AND parent_session_id=? AND scope='worker'
              AND json_extract(payload,'$.parent_tool_call_id')=? LIMIT 1`, root, row.session_id, call);
      delete payload.target_worker_id;
      if (worker || payload.name === 'delegate_worker') {
        if (worker?.detailed) {
          payload.child_session_id = worker.session_id;
          delete payload.worker_relation;
        } else {
          delete payload.child_session_id;
          payload.worker_relation = true;
        }
      }
    }
    if (row.kind === 'message') {
      const source = payload.source_worker_id ?? payload.source_session_id;
      if (typeof source === 'string') {
        const worker = preloaded ? preloaded.childWorkerById(source) : this.childWorker(root, row.session_id, source);
        if (worker) {
          payload.source_worker_id = source;
          if (worker.detailed) payload.source_session_id = source;
          else delete payload.source_session_id;
        }
      }
    }
    const stripped = payload.detail_stripped === true;
    const execution = scope !== 'worker' && row.kind === 'tool' && row.item_id.startsWith('tool:')
      ? workExecutionLinks(this.db, root, row, payload, !!row.detail_deferred && !stripped, preloaded) : {};
    const linked = includeLink && row.kind === 'tool' && typeof call === 'string' && (preloaded ? preloaded.hasExactChild(call) : this.exactChild(root, row.session_id, call));
    const item: WorkItemView = {
      item_id: row.item_id, seq: row.seq, kind: row.kind, observed_at: row.observed_at, revision: row.revision, payload,
      ...execution,
      ...(linked ? {has_exact_child: true} : {}),
      ...(stripped ? {offline_detail_omitted: true as const, detail_source: 'im_skeleton' as const}
        : row.detail_deferred ? {detail_deferred: true as const} : {}),
    };
    if (preview && Buffer.byteLength(JSON.stringify(item)) > workItemPreviewBytes) {
      if (!stripped) item.detail_deferred = true;
      item.payload = {};
      // Leave room for the tool header. Large parallel launches keep all links
      // on the exact item and only complete, usable targets in its preview.
      if (item.execution_links) {
        let remaining = workItemPreviewBytes - 1024 - Buffer.byteLength(JSON.stringify({...item, execution_links:[]}));
        item.execution_links = item.execution_links.filter(link => {
          remaining -= Buffer.byteLength(JSON.stringify(link)) + 1;
          return remaining >= 0;
        });
        if (!item.execution_links.length) delete item.execution_links;
      }
      const budget = workItemPreviewBytes - Buffer.byteLength(JSON.stringify(item)) + 2;
      item.payload = previewPayload(payload, budget);
      if (stripped) item.payload.detail_stripped = true;
    }
    return item;
  }
  /** Batch-enrich authoritative items fetched from an online Node with IM-indexed execution links and worker relations. */
  enrichNodeItems(root: string, sessionId: string, turnId: string, scope: string, items: readonly WorkItemView[], includeLink = true): WorkItemView[] {
    if (!items.length) return [];
    const prepared = items.map(raw => {
      const payload: WorkItemData = raw.payload && typeof raw.payload === 'object' ? { ...raw.payload } : {};
      const call = payload.id ?? payload.call_id ?? payload.tool_call_id ??
        (raw.item_id.startsWith('tool:') ? raw.item_id.slice('tool:'.length) : undefined);
      const workerTarget = raw.kind === 'tool' && (payload.name === 'delegate_worker' || payload.name === 'send_message')
        ? workerToolTarget(payload) : undefined;
      const sourceWorker = raw.kind === 'message'
        ? (typeof (payload.source_worker_id ?? payload.source_session_id) === 'string'
            ? String(payload.source_worker_id ?? payload.source_session_id) : undefined)
        : undefined;
      return { raw, payload, call: typeof call === 'string' ? call : undefined, workerTarget, sourceWorker };
    });
    const preloaded = preloadWorkExecutionLinks(
      this.db,
      root,
      sessionId,
      scope,
      prepared.map(e => ({
        row: { session_id: sessionId, turn_id: turnId, item_id: e.raw.item_id },
        kind: e.raw.kind,
        payload: e.payload,
        deferred: false,
        call: e.call,
        workerTarget: e.workerTarget,
        sourceWorker: e.sourceWorker,
      })),
    );
    return prepared.map(entry =>
      this.enrichNodeItem(root, sessionId, turnId, scope, entry.raw, includeLink, entry.payload, preloaded),
    );
  }
  /** Enrich an authoritative item fetched from an online Node with IM-indexed execution links and worker relations. */
  enrichNodeItem(
    root: string,
    sessionId: string,
    turnId: string,
    scope: string,
    raw: WorkItemView,
    includeLink = true,
    preparedPayload?: WorkItemData,
    preloaded?: WorkExecutionLinkCache,
  ): WorkItemView {
    const payload: WorkItemData = preparedPayload ?? (raw.payload && typeof raw.payload === 'object' ? { ...raw.payload } : {});
    const call = payload.id ?? payload.call_id ?? payload.tool_call_id ??
      (raw.item_id.startsWith('tool:') ? raw.item_id.slice('tool:'.length) : undefined);
    if (raw.kind === 'tool' && (payload.name === 'delegate_worker' || payload.name === 'send_message')) {
      const target = workerToolTarget(payload);
      let worker;
      if (target) worker = preloaded ? preloaded.childWorkerById(target) : this.childWorker(root, sessionId, target);
      else if (payload.name === 'delegate_worker' && typeof call === 'string')
        worker = preloaded
          ? preloaded.childWorkerByCall(call)
          : one(this.db, `SELECT session_id,json_extract(payload,'$.worker_records_revision') AS detailed
              FROM agent_work_sessions WHERE root_agent_id=? AND parent_session_id=? AND scope='worker'
              AND json_extract(payload,'$.parent_tool_call_id')=? LIMIT 1`, root, sessionId, call);
      delete payload.target_worker_id;
      if (worker || payload.name === 'delegate_worker') {
        if (worker?.detailed) {
          payload.child_session_id = worker.session_id;
          delete payload.worker_relation;
        } else {
          delete payload.child_session_id;
          payload.worker_relation = true;
        }
      }
    }
    if (raw.kind === 'message') {
      const source = payload.source_worker_id ?? payload.source_session_id;
      if (typeof source === 'string') {
        const worker = preloaded ? preloaded.childWorkerById(source) : this.childWorker(root, sessionId, source);
        if (worker) {
          payload.source_worker_id = source;
          if (worker.detailed) payload.source_session_id = source;
          else delete payload.source_session_id;
        }
      }
    }
    const execution = scope !== 'worker' && raw.kind === 'tool' && raw.item_id.startsWith('tool:')
      ? workExecutionLinks(this.db, root, { session_id: sessionId, turn_id: turnId, item_id: raw.item_id }, payload, false, preloaded)
      : {};
    const linked = includeLink && raw.kind === 'tool' && typeof call === 'string' && (preloaded ? preloaded.hasExactChild(call) : this.exactChild(root, sessionId, call));
    return {
      ...raw,
      payload,
      detail_source: 'node',
      ...execution,
      ...(linked ? { has_exact_child: true } : {}),
    };
  }

  private childWorker(root: string, parent: string, target: string) {
    return one(this.db, `SELECT session_id,json_extract(payload,'$.worker_records_revision') AS detailed
      FROM agent_work_sessions WHERE root_agent_id=? AND parent_session_id=? AND session_id=? AND scope='worker'`, root, parent, target);
  }
  /** Page logical turns with their initial item pages.
   * Args:
   *   root: Authorized product Agent identity.
   *   session: Registered execution identity.
   *   before: Exclusive turn identity cursor.
   *   limit: Maximum number of returned turns.
   *   summary: Defer full item bodies until the turn is opened.
   * Returns:
   *   Turns, control items and the next turn cursor.
   */
  turns(root: string, session: string, before?: string, limit = 20, summary = false, separate = false): WorkTurnsPage {
    const registered = this.session(root, session);
    const anchor = before
      ? one(
          this.db,
          "SELECT seq FROM agent_work_turns WHERE session_id=? AND turn_id=?",
          session,
          before,
        )?.seq ?? (separate ? one(this.db, `SELECT seq FROM agent_work_items
          WHERE session_id=? AND item_id=? AND ${standaloneCompaction}`, session, before)?.seq : undefined)
      : Number.MAX_SAFE_INTEGER;
    if (anchor === undefined) fail(400, "invalid_cursor");
    const turnRows = all(
      this.db,
      "SELECT * FROM agent_work_turns WHERE session_id=? AND seq<? ORDER BY seq DESC LIMIT ?",
      session,
      anchor,
      limit + 1,
    ) as WorkTurnRecord[];
    const rows = separate
      ? [...turnRows, ...standaloneCompactions(this.db, session, anchor, limit + 1)].sort((a, b) => b.seq - a.seq)
      : turnRows;
    return {
      turns: rows.slice(0, limit).map(row => this.turnView(root, registered.scope, row, summary, separate)),
      control_items: separate ? [] : this.items(root, session, "").items,
      next_cursor: rows.length > limit ? rows[limit - 1]!.turn_id : null,
      next_turn_id: rows[limit]?.turn_id ?? null,
    };
  }
  private turnView(root: string, scope: string, row: WorkTurnRecord, summary: boolean, separate: boolean): WorkTurnView {
    const {node_epoch: _ne, last_progress_at: _lp, ...parsed} = JSON.parse(row.payload) as WorkTurnData;
    const turn = {...parsed, scope, seq: row.seq};
    if ('control_payload' in row) {
      return {...turn, items: [{
        item_id: row.turn_id, seq: row.seq, revision: row.seq, kind: 'control_result',
        observed_at: turn.started_at ?? null, payload: JSON.parse(String(row.control_payload)),
      }], next_items_cursor: null};
    }
    if (separate) return {...turn, items: [], next_items_cursor: null, items_deferred: true};
    if (!summary) {
      const page = this.items(root, row.session_id, row.turn_id);
      return {...turn, items: page.items, next_items_cursor: page.next_cursor};
    }
    const toolCount = one(this.db, "SELECT COUNT(*) AS n FROM agent_work_items WHERE session_id=? AND turn_id=? AND kind='tool'", row.session_id, row.turn_id)?.n ?? 0;
    const background = one(this.db, "SELECT COALESCE(json_extract(payload,'$.task_type'), json_extract(payload,'$.background_returns[0].task_type')) AS task_type FROM agent_work_items WHERE session_id=? AND turn_id=? AND (kind='background_return' OR json_array_length(payload,'$.background_returns') > 0) ORDER BY seq LIMIT 1", row.session_id, row.turn_id);
    return {...turn, items: [], next_items_cursor: null, items_deferred: true, tool_count: toolCount,
      has_background_returns: Boolean(background), background_task_type: background?.task_type ?? null};
  }

  /** Resolve a reply's permanent message_sent anchor without requiring its turn to remain in IM. */
  replyAnchor(root: string, messageId: string): { session_id: string; turn_id: string; node_id: string; scope: string; seq: number } | null {
    const row = one(this.db,
      `SELECT e.session_id, e.turn_id, s.node_id, s.scope, COALESCE(e.canonical_seq,e.revision) AS seq
       FROM agent_work_events e
       JOIN agent_work_sessions s ON s.session_id=e.session_id
       WHERE e.root_agent_id=? AND s.root_agent_id=? AND s.scope='global_main'
       AND e.type='message_sent' AND json_extract(e.payload,'$.message_id')=?
       AND e.turn_id IS NOT NULL
       ORDER BY COALESCE(e.canonical_seq,e.revision) LIMIT 1`, root, root, messageId);
    if (!row) return null;
    return { session_id: String(row.session_id), turn_id: String(row.turn_id), node_id: String(row.node_id), scope: String(row.scope), seq: Number(row.seq) };
  }

  private replyTurn(root: string, messageId: string): (WorkTurnRecord & {scope: string}) | undefined {
    // Always resolve the earliest committed delivery anchor first so a later duplicate
    // message_sent can never hijack focus if the original turn was evicted.
    const anchor = this.replyAnchor(root, messageId);
    if (!anchor) return undefined;
    const turn = one(
      this.db,
      'SELECT * FROM agent_work_turns WHERE session_id=? AND turn_id=?',
      anchor.session_id,
      anchor.turn_id,
    ) as WorkTurnRecord | undefined;
    return turn ? { ...turn, scope: anchor.scope } : undefined;
  }

  /** Read one reply's durable turn summary and its nearest neighbors.
   * Args:
   *   root: Authorized product Agent identity.
   *   messageId: Published chat reply identity.
   * Returns:
   *   The exact turn and its neighbors, or null while the delivery is unavailable.
   */
  focus(root: string, messageId: string, separate = false): WorkFocus | null {
    const row = this.replyTurn(root, messageId);
    if (!row) return null;
    return this.focusedTurn(root, row.scope, row, separate);
  }

  /** Read the exact recorded wake of an authorized session, with deferred item bodies. */
  executionFocus(root: string, session: string, turn: string): WorkFocus {
    const {scope} = this.session(root, session);
    const row = one(this.db, 'SELECT * FROM agent_work_turns WHERE session_id=? AND turn_id=?', session, turn) as WorkTurnRecord | undefined;
    if (!row) fail(404, 'work_turn_not_found');
    return this.focusedTurn(root, scope, row, true);
  }

  private focusedTurn(root: string, scope: string, row: WorkTurnRecord, separate: boolean): WorkFocus {
    const newer = one(this.db, "SELECT turn_id FROM agent_work_turns WHERE session_id=? AND seq>? ORDER BY seq ASC LIMIT 1", row.session_id, row.seq);
    const older = one(this.db, "SELECT turn_id FROM agent_work_turns WHERE session_id=? AND seq<? ORDER BY seq DESC LIMIT 1", row.session_id, row.seq);
    return {turn: this.turnView(root, scope, row, true, separate), newer_turn_id: newer?.turn_id ?? null, older_turn_id: older?.turn_id ?? null};
  }

  /** Read the committed revision used for client invalidation.
   * Args:
   *   root: Product Agent identity.
   * Returns:
   *   The latest stored event revision, or zero.
   */
  revision(root: string): number {
    const watermark = one(
      this.db,
      'SELECT max_revision AS n FROM agent_work_revisions WHERE root_agent_id=?',
      root,
    );
    if (watermark !== undefined) return Number(watermark.n);
    const row = one(
      this.db,
      'SELECT COALESCE(MAX(COALESCE(canonical_seq,revision)),0) n FROM agent_work_events WHERE root_agent_id=?',
      root,
    ) as {n: number};
    const n = Number(row.n);
    if (n > 0) this.bumpRevisionWatermark(root, n, false, false);
    return n;
  }
  /** Return indexed watermarks for new native launches, child turns and first worker detail. */
  linkRevisions(root: string) {
    const watermark = one(
      this.db,
      'SELECT max_launch_revision,max_worker_revision FROM agent_work_revisions WHERE root_agent_id=?',
      root,
    );
    const workerSession = one(this.db, `SELECT json_extract(payload,'$.worker_records_revision') AS revision
      FROM agent_work_sessions WHERE root_agent_id=? AND ${detailedWorker}
      ORDER BY json_extract(payload,'$.worker_records_revision') DESC LIMIT 1`, root)?.revision ?? 0;
    const launchEvent = one(this.db, `SELECT COALESCE(canonical_seq,revision) AS revision FROM agent_work_events WHERE root_agent_id=?
      AND type IN ('session_linked','turn_started','turn_start','session_registered') ORDER BY revision DESC LIMIT 1`, root)?.revision ?? 0;
    const worker = Math.max(Number(watermark?.max_worker_revision ?? 0), Number(workerSession));
    const launch = Math.max(Number(watermark?.max_launch_revision ?? 0), Number(launchEvent));
    return {worker_records_revision:worker, execution_links_revision:Math.max(worker, launch)};
  }

  /** Return product roots with at least one persisted `unknown` turn owned by `node`. */
  unknownTurnRootsForNode(node: string): string[] {
    return all(
      this.db,
      `SELECT DISTINCT a.root_agent_id
       FROM agent_work_active_turns a
       JOIN agent_work_sessions s ON s.session_id=a.session_id
       WHERE a.status='unknown' AND s.node_id=?`,
      node,
    ).map(row => String(row.root_agent_id));
  }

  private selectUnknownTurnCandidates(root?: string) {
    const bindings: string[] = [];
    let sql = `SELECT a.root_agent_id, a.session_id, a.turn_id, s.node_id, t.seq, t.payload,
        COALESCE(
          json_extract(t.payload,'$.last_progress_at'),
          json_extract(t.payload,'$.started_at'),
          (SELECT MAX(e.observed_at) FROM agent_work_events e WHERE e.session_id=a.session_id AND e.turn_id=a.turn_id)
        ) AS progress_at
      FROM agent_work_active_turns a
      JOIN agent_work_sessions s ON s.session_id=a.session_id
      JOIN agent_work_turns t ON t.session_id=a.session_id AND t.turn_id=a.turn_id
      WHERE a.status='unknown'`;
    if (root !== undefined) {
      sql += ' AND a.root_agent_id=?';
      bindings.push(root);
    }
    return all(this.db, sql, ...bindings) as Array<{
      root_agent_id: string;
      session_id: string;
      turn_id: string;
      node_id: string;
      seq: number;
      payload: string;
      progress_at: string | null;
    }>;
  }

  private classifyUnknownTurnCandidate(
    row: { node_id: string; payload: string; progress_at: string | null },
    options: { node?: string; currentEpoch?: number },
    nowMs: number,
    ttlMs: number,
  ): { turn: WorkTurnData; action: 'close' | 'anchor' | 'skip' } {
    const turn = JSON.parse(row.payload) as WorkTurnData;
    if (turn.status !== 'unknown') return { turn, action: 'skip' };
    const turnEpoch = typeof turn.node_epoch === 'number' && Number.isSafeInteger(turn.node_epoch)
      ? turn.node_epoch
      : undefined;
    // Only a strictly newer, fully caught-up epoch for the same node may close without waiting for TTL;
    // legacy rows missing node_epoch fall through to the TTL safeguard.
    const expiredByEpoch =
      options.currentEpoch !== undefined
      && options.node !== undefined
      && row.node_id === options.node
      && turnEpoch !== undefined
      && turnEpoch < options.currentEpoch;
    const progressMs = typeof row.progress_at === 'string' ? Date.parse(row.progress_at) : NaN;
    const expiredByTtl = Number.isFinite(progressMs) && nowMs - progressMs >= ttlMs;
    if (expiredByEpoch || expiredByTtl) return { turn, action: 'close' };
    // Anchor bare legacy rows lacking any valid timestamp so they expire cleanly after one TTL window.
    return { turn, action: Number.isFinite(progressMs) ? 'skip' : 'anchor' };
  }

  /** Close orphaned `unknown` turns as `interrupted` when either a newer node epoch has caught up or TTL expires. */
  closeOrphanUnknownTurns(options: {
    root?: string;
    node?: string;
    currentEpoch?: number;
    nowMs?: number;
    ttlMs?: number;
    limit?: number;
  } = {}): { closedTurns: number; changedRoots: Set<string> } {
    const hasCandidates = options.root !== undefined
      ? one(this.db, "SELECT 1 FROM agent_work_active_turns WHERE root_agent_id=? AND status='unknown' LIMIT 1", options.root)
      : one(this.db, "SELECT 1 FROM agent_work_active_turns WHERE status='unknown' LIMIT 1");
    if (!hasCandidates) return { closedTurns: 0, changedRoots: new Set() };
    const nowMs = options.nowMs ?? Date.now();
    const ttlMs = options.ttlMs ?? ORPHAN_UNKNOWN_TURN_TTL_MS;
    const hasActionable = this.selectUnknownTurnCandidates(options.root).some(
      row => this.classifyUnknownTurnCandidate(row, options, nowMs, ttlMs).action !== 'skip',
    );
    if (!hasActionable) return { closedTurns: 0, changedRoots: new Set() };
    return transaction(this.db, () => this.closeOrphanUnknownTurnsInTx({ ...options, nowMs, ttlMs }));
  }

  private closeOrphanUnknownTurnsInTx(options: {
    root?: string;
    node?: string;
    currentEpoch?: number;
    nowMs?: number;
    ttlMs?: number;
    limit?: number;
  } = {}): { closedTurns: number; changedRoots: Set<string> } {
    const nowMs = options.nowMs ?? Date.now();
    const ttlMs = options.ttlMs ?? ORPHAN_UNKNOWN_TURN_TTL_MS;
    const closedAt = new Date(nowMs).toISOString();
    // Do not apply an unfiltered SQL LIMIT before eligibility checks, or unexpired rows can starve older expired rows.
    const candidates = this.selectUnknownTurnCandidates(options.root);
    let closedTurns = 0;
    const changedRoots = new Set<string>();
    const updateTurn = this.db.prepare(
      "UPDATE agent_work_turns SET payload=? WHERE session_id=? AND turn_id=? AND json_extract(payload,'$.status')='unknown'",
    );
    const updateSession = this.db.prepare(
      `UPDATE agent_work_sessions
       SET payload=json_set(payload,'$.latest_turn_status','interrupted','$.latest_active_at',?)
       WHERE session_id=?
         AND (
           json_extract(payload,'$.latest_turn_id')=?
           OR (json_extract(payload,'$.latest_turn_id') IS NULL AND json_extract(payload,'$.latest_turn_seq')=?)
         )`,
    );
    for (const row of candidates) {
      const { turn, action } = this.classifyUnknownTurnCandidate(row, options, nowMs, ttlMs);
      if (action === 'skip') continue;
      if (action === 'anchor') {
        turn.last_progress_at = closedAt;
        updateTurn.run(JSON.stringify(turn), row.session_id, row.turn_id);
        continue;
      }
      if (options.limit !== undefined && closedTurns >= options.limit) continue;
      const wasEnded = turn.finished_at != null;
      const previousTokens = turn.usage?.total_tokens;
      turn.status = 'interrupted';
      if (!wasEnded) turn.finished_at = closedAt;
      const res = updateTurn.run(JSON.stringify(turn), row.session_id, row.turn_id);
      if (Number(res.changes ?? 0) === 0) continue;
      updateSession.run(turn.finished_at ?? closedAt, row.session_id, row.turn_id, row.seq);
      updateWorkLifetimeUsage(this.db, row.session_id, wasEnded, previousTokens, turn.usage?.total_tokens);
      changedRoots.add(row.root_agent_id);
      closedTurns++;
    }
    return { closedTurns, changedRoots };
  }

  /** Enforce IM Tier 2 offline skeleton ring buffer and non-index event pruning for one Agent.
   *
   * Must be called AFTER usageFacts.work() so token/cost accounting always observes raw events.
   */
  pruneAgentRingBuffer(
    root: string,
    options?: {
      mainTurns?: number;
      childTurns?: number;
      maxTurns?: number;
      eventWindowMs?: number;
      nowMs?: number;
      pruneCompletedNonIndexEvents?: boolean;
      skipReclaim?: boolean;
      forceReclaim?: boolean;
    },
  ): { evictedTurns: number; prunedEvents: number } {
    const maxTurnsCap = options?.maxTurns ?? WORK_STORAGE_BOUNDS.imSkeletonMaxTurnsPerAgent;
    const mainTurnsCap = Math.max(0, Math.min(options?.mainTurns ?? WORK_STORAGE_BOUNDS.imSkeletonMainTurns, maxTurnsCap));
    const childTurnsCap = options?.childTurns ?? WORK_STORAGE_BOUNDS.imSkeletonChildTurns;
    const eventWindowMs = options?.eventWindowMs ?? WORK_STORAGE_BOUNDS.imWorkEventsWindowMs;
    const nowMs = options?.nowMs ?? Date.now();
    const pruneCompletedNonIndexEvents = options?.pruneCompletedNonIndexEvents ?? true;
    const cutoffIso = new Date(nowMs - eventWindowMs).toISOString();

    let evictedTurns = 0;
    let prunedEvents = 0;

    transaction(this.db, () => {
      // Close TTL-expired orphan `unknown` turns before collecting protected/active keys so they cannot leak forever.
      this.closeOrphanUnknownTurnsInTx({ root, nowMs });

      // Preserve monotonic watermarks before deleting any rows.
      const currentRev = this.revision(root);
      const { worker_records_revision, execution_links_revision } = this.linkRevisions(root);
      if (currentRev > 0 || worker_records_revision > 0 || execution_links_revision > 0) {
        this.db
          .prepare(`INSERT INTO agent_work_revisions(root_agent_id,max_revision,max_launch_revision,max_worker_revision)
            VALUES(?,?,?,?)
            ON CONFLICT(root_agent_id) DO UPDATE SET
              max_revision=MAX(max_revision,excluded.max_revision),
              max_launch_revision=MAX(max_launch_revision,excluded.max_launch_revision),
              max_worker_revision=MAX(max_worker_revision,excluded.max_worker_revision)`)
          .run(root, currentRev, execution_links_revision, worker_records_revision);
      }

      // Collect protected turns: active turns, unreplied direct-message turns, and latest main usage turn.
      const protectedKeys = new Set<string>();
      const turnKey = (sessionId: string, turnId: string) => `${sessionId}\0${turnId}`;

      for (const row of all(
        this.db,
        `SELECT d.session_id, d.turn_id FROM direct_message_turns d
         JOIN agent_work_sessions s ON s.session_id=d.session_id
         WHERE s.root_agent_id=? AND d.replied=0`,
        root,
      )) {
        protectedKeys.add(turnKey(String(row.session_id), String(row.turn_id)));
      }

      const mainSession = this.mainSessionId(root);
      if (mainSession) {
        const latestUsageTurn = one(
          this.db,
          "SELECT turn_id FROM agent_work_turns WHERE session_id=? AND json_type(payload,'$.usage')='object' ORDER BY seq DESC LIMIT 1",
          mainSession,
        );
        if (latestUsageTurn) protectedKeys.add(turnKey(mainSession, String(latestUsageTurn.turn_id)));
      }

      const turns = all(
        this.db,
        `SELECT t.session_id, t.turn_id, t.seq, s.scope,
          json_extract(t.payload,'$.status') AS status,
          COALESCE(json_extract(t.payload,'$.finished_at'),json_extract(t.payload,'$.started_at')) AS active_at
         FROM agent_work_turns t
         JOIN agent_work_sessions s ON s.session_id=t.session_id
         WHERE s.root_agent_id=?
         ORDER BY t.seq DESC`,
        root,
      ) as Array<{ session_id: string; turn_id: string; seq: number; scope: string; status: string | null; active_at: string | null }>;

      const keepKeys = new Set<string>();
      for (const t of turns) {
        const key = turnKey(t.session_id, t.turn_id);
        if (protectedKeys.has(key) || (t.status !== null && activeTurnStatuses.has(t.status))) {
          keepKeys.add(key);
        }
      }

      let remainingBudget = Math.max(0, maxTurnsCap - keepKeys.size);
      let mainKept = 0;
      for (const t of turns) {
        if (t.scope === 'global_main' && keepKeys.has(turnKey(t.session_id, t.turn_id))) mainKept++;
      }

      // First guarantee newest global_main turns up to mainTurnsCap so non-main active/unknown bursts cannot starve main history.
      for (const t of turns) {
        if (t.scope !== 'global_main') continue;
        const key = turnKey(t.session_id, t.turn_id);
        if (keepKeys.has(key)) continue;
        if (mainKept < mainTurnsCap) {
          keepKeys.add(key);
          mainKept++;
          if (remainingBudget > 0) remainingBudget--;
        }
      }

      // Next allocate remaining budget to newest child session turns (up to childTurnsCap per child).
      const childKeptBySession = new Map<string, number>();
      for (const t of turns) {
        if (t.scope !== 'global_main' && keepKeys.has(turnKey(t.session_id, t.turn_id))) {
          childKeptBySession.set(t.session_id, (childKeptBySession.get(t.session_id) ?? 0) + 1);
        }
      }
      for (const t of turns) {
        if (t.scope === 'global_main') continue;
        const key = turnKey(t.session_id, t.turn_id);
        if (keepKeys.has(key)) continue;
        const keptForSession = childKeptBySession.get(t.session_id) ?? 0;
        if (keptForSession < childTurnsCap && remainingBudget > 0) {
          keepKeys.add(key);
          childKeptBySession.set(t.session_id, keptForSession + 1);
          remainingBudget--;
        }
      }

      const evictedSessions = new Set<string>();
      const latestTurnBySession = new Map<string, { turn_id: string; status: string; seq: number; active_at: string | null }>();
      for (const t of turns) {
        if (!latestTurnBySession.has(t.session_id)) {
          latestTurnBySession.set(t.session_id, {
            turn_id: t.turn_id,
            status: t.status ?? 'unknown',
            seq: t.seq,
            active_at: typeof t.active_at === 'string' ? t.active_at : null,
          });
        }
      }
      const deleteItems = this.db.prepare('DELETE FROM agent_work_items WHERE session_id=? AND turn_id=?');
      const deleteTurn = this.db.prepare('DELETE FROM agent_work_turns WHERE session_id=? AND turn_id=?');
      for (const t of turns) {
        if (keepKeys.has(turnKey(t.session_id, t.turn_id))) continue;
        deleteItems.run(t.session_id, t.turn_id);
        deleteTurn.run(t.session_id, t.turn_id);
        evictedSessions.add(t.session_id);
        evictedTurns++;
      }

      // Backfill has_turns/latest_turn_* for upgraded legacy sessions before marking evicted_turns.
      const markEvicted = this.db.prepare(
        `UPDATE agent_work_sessions SET payload=json_set(
          payload,
          '$.evicted_turns', json('true'),
          '$.has_turns', json('true'),
          '$.latest_turn_id', COALESCE(json_extract(payload,'$.latest_turn_id'), ?),
          '$.latest_turn_status', COALESCE(json_extract(payload,'$.latest_turn_status'), ?),
          '$.latest_turn_seq', COALESCE(json_extract(payload,'$.latest_turn_seq'), ?),
          '$.latest_active_at', COALESCE(json_extract(payload,'$.latest_active_at'), ?)
        ) WHERE session_id=?`,
      );
      for (const sessionId of evictedSessions) {
        const latest = latestTurnBySession.get(sessionId);
        markEvicted.run(
          latest?.turn_id ?? null,
          latest?.status ?? 'unknown',
          latest?.seq ?? null,
          latest?.active_at ?? null,
          sessionId,
        );
      }

      // Prune non-index process events for completed turns (edge-relay/skeleton mode)
      // or evicted turns (legacy compatibility mode).
      const nonIndexRes = pruneCompletedNonIndexEvents
        ? this.db
            .prepare(`DELETE FROM agent_work_events
              WHERE root_agent_id=?
                AND turn_id IS NOT NULL
                AND type NOT IN (${retainedIndexEventTypesSql})
                AND event_id NOT LIKE '%:retry:%'
                AND NOT EXISTS (
                  SELECT 1 FROM agent_work_active_turns a
                  WHERE a.session_id=agent_work_events.session_id AND a.turn_id=agent_work_events.turn_id
                )`)
            .run(root)
        : this.db
            .prepare(`DELETE FROM agent_work_events
              WHERE root_agent_id=?
                AND turn_id IS NOT NULL
                AND type NOT IN (${retainedIndexEventTypesSql})
                AND event_id NOT LIKE '%:retry:%'
                AND NOT EXISTS (
                  SELECT 1 FROM agent_work_turns t
                  WHERE t.session_id=agent_work_events.session_id AND t.turn_id=agent_work_events.turn_id
                )`)
            .run(root);
      prunedEvents += Number(nonIndexRes.changes ?? 0);

      // Prune window-expired non-permanent events older than 3 days (skip active turns).
      const expiredRes = this.db
        .prepare(`DELETE FROM agent_work_events
          WHERE root_agent_id=?
            AND type NOT IN (${permanentEventTypesSql})
            AND observed_at IS NOT NULL AND observed_at < ?
            AND (turn_id IS NULL OR NOT EXISTS (
              SELECT 1 FROM agent_work_active_turns a
              WHERE a.session_id=agent_work_events.session_id AND a.turn_id=agent_work_events.turn_id
            ))`)
        .run(root, cutoffIso);
      prunedEvents += Number(expiredRes.changes ?? 0);
    });

    if (evictedTurns > 0 || prunedEvents > 0) {
      if (options?.forceReclaim) {
        this.reclaimPending = false;
        reclaimSqliteSpace(this.db, { force: true });
      } else if (!options?.skipReclaim) {
        // Defer incremental vacuum + WAL truncation off the live work-sync HTTP hot path;
        // periodic maintenance and slimLegacyBatch drain `reclaimPending`.
        this.reclaimPending = true;
      }
    }

    return { evictedTurns, prunedEvents };
  }

  /** Return whether hot-path ring-buffer pruning generated freelist/WAL work awaiting periodic reclamation. */
  consumeReclaimPending(): boolean {
    if (!this.reclaimPending) return false;
    this.reclaimPending = false;
    return true;
  }

  /** Incrementally slim legacy databases in small batches without blocking or touching deleting Agents. */
  slimLegacyBatch(maxAgents = 10, itemBatchLimit = 200): number {
    let processed = this.closeOrphanUnknownTurns({ limit: Math.max(1, maxAgents * 5) }).closedTurns;
    const candidates = all(
      this.db,
      `SELECT DISTINCT s.root_agent_id FROM agent_work_sessions s
       WHERE NOT EXISTS (SELECT 1 FROM agent_deletions d WHERE d.agent_id=s.root_agent_id AND (d.state!='failed' OR d.purged=1))
         AND (
           (SELECT COUNT(*) FROM agent_work_turns t JOIN agent_work_sessions s2 ON s2.session_id=t.session_id WHERE s2.root_agent_id=s.root_agent_id) > ?
           OR EXISTS (
             SELECT 1 FROM agent_work_events e
             WHERE e.root_agent_id=s.root_agent_id
               AND e.turn_id IS NOT NULL
               AND e.type NOT IN (${retainedIndexEventTypesSql})
               AND e.event_id NOT LIKE '%:retry:%'
               AND NOT EXISTS (SELECT 1 FROM agent_work_active_turns a WHERE a.session_id=e.session_id AND a.turn_id=e.turn_id)
           )
         )
       LIMIT ?`,
      WORK_STORAGE_BOUNDS.imSkeletonMaxTurnsPerAgent,
      maxAgents,
    );
    for (const row of candidates) {
      this.pruneAgentRingBuffer(String(row.root_agent_id), { skipReclaim: true });
      processed++;
    }
    // Also skeletonize legacy oversized (>4 KiB) non-exempt agent_work_items rows in bounded 200-row batches.
    const oversized = all(
      this.db,
      `SELECT i.session_id, i.turn_id, i.item_id, i.kind, i.seq, i.payload
       FROM agent_work_items i
       JOIN agent_work_sessions s ON s.session_id=i.session_id
       WHERE octet_length(i.payload) > ?
         AND i.kind NOT IN ('permission','control_result','retry_summary','cron_trigger','cron_delivery','recording_degraded','model_fallback')
         AND NOT EXISTS (SELECT 1 FROM agent_deletions d WHERE d.agent_id=s.root_agent_id AND (d.state!='failed' OR d.purged=1))
         AND NOT EXISTS (SELECT 1 FROM agent_work_active_turns a WHERE a.session_id=i.session_id AND a.turn_id=i.turn_id)
       LIMIT ?`,
      workItemPreviewBytes,
      itemBatchLimit,
    ) as Array<{ session_id: string; turn_id: string; item_id: string; kind: string; seq: number; payload: string }>;
    if (oversized.length > 0) {
      transaction(this.db, () => {
        const updateItem = this.db.prepare('UPDATE agent_work_items SET payload=? WHERE session_id=? AND turn_id=? AND item_id=?');
        const deletePreview = this.db.prepare('DELETE FROM agent_work_item_previews WHERE session_id=? AND turn_id=? AND item_id=?');
        for (const row of oversized) {
          const parsed = JSON.parse(row.payload) as Record<string, unknown>;
          const slimmed = { ...skeletonizeWorkItemPayload(row.kind, parsed).payload, seq: row.seq };
          updateItem.run(JSON.stringify(slimmed), row.session_id, row.turn_id, row.item_id);
          deletePreview.run(row.session_id, row.turn_id, row.item_id);
          processed++;
        }
      });
    }
    processed += pruneWorkSyncRedactions(this.db);
    processed += compactExpiredPaOperations(this.db, { limit: itemBatchLimit });
    if (processed > 0 || this.reclaimPending) {
      this.reclaimPending = false;
      reclaimSqliteSpace(this.db, { force: true });
    }
    return processed;
  }
  /** Assemble stored Work without inferring live connection or synchronization state.
   * Args:
   *   root: Authorized product Agent identity.
   *   before: Exclusive main-turn identity cursor.
   *   limit: Maximum number of main turns.
   *   summary: Defer full item bodies until the turn is opened.
   *   messageId: Identify the reply's recorded wake without filtering the Work list.
   * Returns:
   *   Persisted main/child records and the node identity for the outer live-state adapter.
   */
  view(root: string, before?: string, limit = 20, summary = false, messageId?: string, separate = false, combinedBefore?: number): WorkRecordView {
    const sessions = separate ? [] : all(this.db, `SELECT * FROM agent_work_sessions WHERE root_agent_id=? AND ${readableSession}`, root) as WorkSessionRecord[];
    const main = separate ? this.mainSessionId(root)
      : sessions.find(s => s.scope === "global_main" && !JSON.parse(s.payload).retired)?.session_id ?? null;
    const reply = messageId ? this.replyTurn(root, messageId) : undefined;
    // A message selects where to expand, not which records exist in Work.
    const combined = main && combinedBefore !== undefined ? this.summaries.timeline(root, main, combinedBefore, limit) : undefined;
    const page = combined ? {
      turns: combined.rows.map(row => ({
        ...this.turnView(root, row.scope, row, true, true),
        ...maintenanceTrajectoryFields(row),
        maintenance_title: row.maintenance_title ?? undefined,
        maintenance_stage: row.maintenance_stage ?? undefined,
      })),
      next_cursor: combined.next_cursor,
      next_turn_id: combined.next_turn_id,
      next_turn_seq: combined.next_turn_seq,
    } : main ? this.turns(root, main, before, limit, summary, separate) : {turns: [], next_cursor: null, next_turn_id: null, ...(combinedBefore !== undefined ? {next_turn_seq: null} : {})};
    let latest = null;
    for (const r of main
      ? this.db.prepare(separate
        ? "SELECT payload FROM agent_work_turns WHERE session_id=? AND json_type(payload,'$.usage')='object' ORDER BY seq DESC LIMIT 1"
        : "SELECT payload FROM agent_work_turns WHERE session_id=? ORDER BY seq DESC").iterate(main)
      : []) {
      const t: WorkTurnData = JSON.parse(String(r.payload));
      if (t.usage) {
        latest = {
          session_id: main!,
          turn_id: t.turn_id,
          model_id: t.model_id,
          ...t.usage,
        };
        break;
      }
    }
    const agent = one(this.db, "SELECT node_id, main_runtime FROM agent_profiles WHERE agent_id=?", root) as {node_id: string; main_runtime?: string};
    const mainRow = main ? (one(this.db, "SELECT payload FROM agent_work_sessions WHERE session_id=?", main) as { payload: string } | undefined) : undefined;
    const mainSessionMeta = mainRow ? (JSON.parse(mainRow.payload) as SessionMetadata) : undefined;
    const mainSessionRuntime = mainSessionMeta?.runtime ?? undefined;
    const mainSessionDisplayName = mainSessionMeta?.runtime_display_name ?? undefined;
    const resolvedMainRuntime = (mainSessionRuntime ?? agent.main_runtime ?? 'dsh') as import('@nano/product-contracts').MainAgentRuntime;

    const currentTurn = main ? one(this.db, "SELECT payload FROM agent_work_turns WHERE session_id=? ORDER BY seq DESC LIMIT 1", main) : undefined;
    let state = currentTurn ? (JSON.parse(currentTurn.payload) as WorkTurnData).status : "idle";
    if (["completed", "failed", "interrupted"].includes(state)) state = "idle";
    return {
      ...(separate ? {catalog: 'separate' as const} : {}),
      ...(combinedBefore !== undefined ? {timeline: 'combined' as const} : {}),
      root_agent_id: root,
      main_session_id: main,
      main_runtime: resolvedMainRuntime,
      ...(mainSessionDisplayName ? { main_runtime_display_name: mainSessionDisplayName } : {}),
      native_trajectory_supported: resolvedMainRuntime === 'dsh',
      ...this.linkRevisions(root),
      ...(messageId ? {focus: reply ? {session_id: reply.session_id, turn_id: reply.turn_id} : null} : {}),
      revision: this.revision(root),
      latest_main_usage: latest,
      main_execution: state,
      node_id: agent.node_id,
      control_items: [],
      other_executions: sessions
        .filter((s) => s.scope !== "global_main" || JSON.parse(s.payload).retired)
        .map(s => this.sessionView(s)),
      ...page,
    };
  }
}
