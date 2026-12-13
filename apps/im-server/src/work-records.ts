import { workTerminalStatus } from './work-terminal.js';
import { workExecutionLinks } from './work-execution-links.js';
import type { DatabaseSync } from 'node:sqlite';
import { decodeWorkEvent, workRedactedType, type DecodedWorkEvent, type WorkAppendBatch, type WorkAppendAck, type WorkSessionFields, type WorkWorkerFields } from '@nano/product-contracts';
import { all, one, now, fail, transaction } from './context.js';
import { agentAvailable } from './identity.js';
import { updateWorkLifetimeUsage } from './work-lifetime-usage.js';
import { standaloneCompaction, standaloneCompactions, WorkSummaries } from './work-summaries.js';
import type { WorkSessionRecord, WorkEventRecord, WorkTurnRecord, WorkItemRecord, WorkItemView, WorkSessionView, WorkTurnData, WorkItemData, WorkItemsPage, WorkTurnsPage, WorkTurnView, WorkFocus, WorkRecordView, WorkCatalogFilter, WorkCatalogPage } from './work-record-types.js';

// The planner can otherwise favor a broader root index before fresh statistics exist.
const currentMainSql = `SELECT session_id FROM agent_work_sessions INDEXED BY agent_work_sessions_current_main
  WHERE root_agent_id=? AND scope='global_main' AND COALESCE(json_extract(payload,'$.retired'),0)=0 LIMIT 1`;

const detailedWorker = "scope='worker' AND json_extract(payload,'$.worker_records_revision') IS NOT NULL";
const readableSession = `(scope!='worker' OR (${detailedWorker}))`;
type SessionMetadata = Partial<WorkSessionFields & Omit<WorkWorkerFields, 'parent_session_id'>> & {worker_records_revision?: number; parent_tool_call_id?: string};
const workerDetailEvents = new Set(['turn_started', 'message', 'tool_start', 'tool_end', 'turn_end']);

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
    fail(409, 'event_identity_conflict');
  return row.root_agent_id;
}

/** Own the atomic Work journal and its persisted public projection. */
export class WorkRecords {
  readonly summaries: WorkSummaries;

  constructor(readonly db: DatabaseSync) {
    this.summaries = new WorkSummaries(db);
    db.exec(`CREATE TABLE IF NOT EXISTS work_sync_redactions (
      node_id TEXT NOT NULL, journal_id TEXT NOT NULL, seq INTEGER NOT NULL,
      event_id TEXT NOT NULL UNIQUE, root_agent_id TEXT NOT NULL, operation_id TEXT NOT NULL,
      PRIMARY KEY(node_id,journal_id,seq));`);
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
    if (session.scope === 'worker' && !session.has_work_records) fail(404, 'scope_not_allowed');
    return session;
  }

  private registeredSession(root: string, id: string) {
    const row = one(this.db, 'SELECT * FROM agent_work_sessions WHERE root_agent_id=? AND session_id=?', root, id) as WorkSessionRecord | undefined;
    if (!row) fail(404, 'scope_not_allowed');
    return this.sessionView(row);
  }

  private sessionView({payload, ...identity}: WorkSessionRecord) {
    const metadata = JSON.parse(payload) as SessionMetadata;
    const has_work_records = identity.scope === 'worker' && metadata.worker_records_revision ? true : undefined;
    return {...metadata, ...identity, has_work_records};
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
      fail(400, "invalid_scope");
    if (["subagent", "workflow", "worker"].includes(p.scope ?? "")) {
      const parent = this.session(root, p.parent_session_id ?? "");
      if (parent.scope === "worker" || (p.scope === "worker" && (parent.scope !== "global_main" || parent.node_id !== node)))
        fail(409, "invalid_worker_parent");
    }
    const old = one(this.db, "SELECT * FROM agent_work_sessions WHERE session_id=?", session) as WorkSessionRecord | undefined;
    if (
      old &&
      (old.root_agent_id !== root ||
        old.node_id !== node ||
        old.scope !== p.scope ||
        old.parent_session_id !== (p.parent_session_id ?? null))
    )
      fail(409, "session_identity_conflict");
    if (p.scope === 'worker' && old) {
      const previous = this.sessionView(old);
      if ((previous.runtime !== undefined && previous.runtime !== p.runtime) ||
          (previous.call_id !== undefined && previous.call_id !== p.call_id) ||
          (previous.title !== undefined && previous.title !== p.title))
        fail(409, 'session_identity_conflict');
      if (previous.worker_records_revision) p.worker_records_revision = previous.worker_records_revision;
    }
    if (p.scope === "global_main") {
      const oldPayload = old ? (JSON.parse(old.payload) as SessionMetadata) : undefined;
      if (oldPayload?.retired && !oldPayload.historical_only) {
        if (!(p.retired === true && p.retired_reason === 'runtime_switch')) {
          fail(409, "retired_main_session");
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
        const otherRow = one(this.db, "SELECT payload FROM agent_work_sessions WHERE session_id=?", other.session_id);
        const otherPayload = otherRow?.payload ? (JSON.parse(otherRow.payload) as SessionMetadata) : undefined;
        const otherRuntime = otherPayload?.runtime ?? 'dsh';
        const profileRow = one(this.db, "SELECT main_runtime FROM agent_profiles WHERE agent_id=? AND node_id=? AND is_stale=0", root, node);
        const profileRuntime = profileRow?.main_runtime ?? 'dsh';
        const runtimeChangedOnProfile = Boolean(profileRow) && (
          (p.runtime !== undefined && p.runtime !== otherRuntime)
          || profileRuntime !== otherRuntime
        );
        const isAuthorizedRuntimeSwitch =
          Boolean(profileRow) && (
            p.supersedes_session_id === other.session_id
            || p.retired_reason === 'runtime_switch'
            || runtimeChangedOnProfile
          );
        if (!isPaRestore && !isAuthorizedRuntimeSwitch) {
          fail(409, "main_session_conflict");
        }
        const reason = isAuthorizedRuntimeSwitch ? 'runtime_switch' : 'pa_restore';
        this.db
          .prepare("UPDATE agent_work_sessions SET payload=json_set(payload,'$.retired',json('true'),'$.retired_reason',?) WHERE session_id=?")
          .run(reason, other.session_id);
      }
    }
    let mergedPayload = p;
    if (!metadataOnly && old && p.scope === "global_main") {
      const oldPayload = JSON.parse(old.payload) as SessionMetadata;
      const preservedSupersedes =
        typeof oldPayload.supersedes_session_id === "string" && !p.supersedes_session_id
          ? { supersedes_session_id: oldPayload.supersedes_session_id }
          : {};
      const sameRuntime = !p.runtime || !oldPayload.runtime || p.runtime === oldPayload.runtime;
      const preservedDisplayName =
        typeof oldPayload.runtime_display_name === "string" && !p.runtime_display_name && sameRuntime
          ? { runtime_display_name: oldPayload.runtime_display_name }
          : {};
      mergedPayload = { ...preservedSupersedes, ...preservedDisplayName, ...p };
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
  append(node: string, p: WorkAppendBatch, historical = false, liveSince = Infinity): {ack: WorkAppendAck; appliedRoots: Set<string>; changedChats: Set<string>; appliedEvents: WorkAppendBatch["events"]} {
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
      }, appliedRoots: new Set(), changedChats: new Set(), appliedEvents: [] };
    const appliedRoots = new Set<string>();
    const changedChats = new Set<string>();
    const appliedEvents: WorkAppendBatch["events"][number][] = [];
    transaction(this.db, () => {
      for (const [i, e] of p.events.entries()) {
        if (e.seq !== p.from_seq + i) fail(400, "invalid_sequence");
        if (workRedaction(this.db, node, p.journal_id, e.seq, e.event_id, e.root_agent_id)) {
          if (e.seq > through + 1) fail(400, 'invalid_sequence');
          through = Math.max(through, e.seq);
          continue;
        }
        if (e.type === workRedactedType) fail(409, 'work_redaction_required');
        const profile = one(
          this.db,
          "SELECT * FROM agent_profiles WHERE agent_id=? AND node_id=? AND work_mode='global' AND is_stale=0",
          e.root_agent_id,
          node,
        );
        if (!profile) fail(403, "scope_not_allowed");
        const old = one(
          this.db,
          "SELECT * FROM agent_work_events WHERE node_id=? AND journal_id=? AND seq=?",
          node,
          p.journal_id,
          e.seq,
        ) as WorkEventRecord | undefined;
        if (old) {
          if (
            old.event_id !== e.event_id ||
            old.root_agent_id !== e.root_agent_id ||
            old.session_id !== e.session_id ||
            old.type !== e.type || old.turn_id !== (e.turn_id ?? null) ||
            (e.observed_at !== undefined && old.observed_at !== e.observed_at) || old.payload !== JSON.stringify(e.payload)
          )
            fail(409, "event_identity_conflict");
          continue;
        }
        // Revoked content is never replayed. Keep only session identities so a
        // later authorized owner can continue the same shared journal.
        if (e.seq <= through) continue;
        if (e.seq !== through + 1) fail(400, "invalid_sequence");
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
              if (existing.root_agent_id!==e.root_agent_id || existing.node_id!==node || existing.scope!=='global_main') fail(409,'session_identity_conflict');
              // Preserve runtime_display_name / supersedes_session_id delivered by WorkSync when
              // agent.session.ensure pre-created the session row without those fields.
              if (available) {
                const oldPayload = JSON.parse(String(existing.payload)) as SessionMetadata;
                const sameRuntime = !oldPayload.runtime || !fact.payload.runtime || oldPayload.runtime === fact.payload.runtime;
                const nextDisplayName = !oldPayload.runtime_display_name && fact.payload.runtime_display_name && sameRuntime
                  ? fact.payload.runtime_display_name
                  : undefined;
                const nextSupersedes = !oldPayload.supersedes_session_id && fact.payload.supersedes_session_id
                  ? fact.payload.supersedes_session_id
                  : undefined;
                if (nextDisplayName || nextSupersedes) {
                  const merged = {
                    ...oldPayload,
                    ...(nextDisplayName ? { runtime_display_name: nextDisplayName } : {}),
                    ...(nextSupersedes ? { supersedes_session_id: nextSupersedes } : {}),
                  };
                  this.db
                    .prepare('UPDATE agent_work_sessions SET payload=? WHERE session_id=?')
                    .run(JSON.stringify(merged), e.session_id);
                }
              }
            } else this.db.prepare('INSERT INTO agent_work_sessions VALUES(?,?,?,?,?,?)').run(e.session_id,e.root_agent_id,node,'global_main',null,JSON.stringify({...e.payload,retired:true,historical_only:true}));
          } else this.register(e.root_agent_id, e.session_id, node, fact.payload, !available);
        }
        else if (available || e.type === "session_linked") {
          const session = this.registeredSession(e.root_agent_id, e.session_id);
          if (session.retired || session.historical_only) live = false;
          if (session.scope === 'worker') {
            const nativeControl = session.runtime === 'dsh' && e.type === 'control_result';
            const nativeDetail = session.runtime === 'dsh' && (e.type === 'model_selected' || e.type === 'injection_consumed');
            if (session.node_id !== node || !(nativeControl || (e.turn_id && (workerDetailEvents.has(e.type) || nativeDetail))))
              fail(403, 'scope_not_allowed');
            firstWorkerRecord = !session.has_work_records;
          }
        }
        if (fact?.type === "session_linked") {
          if (fact.payload.parent_session_id !== e.session_id) fail(403, "scope_not_allowed");
          if (e.payload.child_turn_id && e.payload.parent_tool_call_id) {
            // A per-wake edge is independent of session registration. Repeated
            // wakes must preserve the worker's original dispatch and runtime.
            const child = one(this.db, 'SELECT root_agent_id,node_id,parent_session_id FROM agent_work_sessions WHERE session_id=?', fact.payload.child_session_id);
            if (child && (child.root_agent_id !== e.root_agent_id || child.node_id !== node || child.parent_session_id !== e.session_id))
              fail(409, 'session_identity_conflict');
          } else {
            this.register(e.root_agent_id, fact.payload.child_session_id, node, {
              ...fact.payload,
              scope: fact.payload.workflow_run_id ? "workflow" : "subagent",
              parent_session_id: e.session_id,
            }, !available);
          }
        }
        if (!available) { through = e.seq; continue; }
        const result = this.db
          .prepare(
            "INSERT INTO agent_work_events(node_id,journal_id,seq,event_id,root_agent_id,session_id,turn_id,type,observed_at,payload) VALUES(?,?,?,?,?,?,?,?,?,?)",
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
            JSON.stringify(e.payload),
          );
        const revision = Number(result.lastInsertRowid);
        if (firstWorkerRecord)
          this.db.prepare("UPDATE agent_work_sessions SET payload=json_set(payload,'$.worker_records_revision',?) WHERE session_id=?").run(revision, e.session_id);
        this.project({event: e, fact}, revision, observedAt);
        if (e.turn_id && fact?.type === 'inbox_read_committed') {
          // Work sources may include other chats, partial reads and PA observations.
          // Match only the actual recipient of a still-open human DM.
          for (const ref of fact.payload.source_refs ?? []) {
            if (!ref || typeof ref !== 'object' || !('complete_message' in ref) || ref.complete_message !== true ||
                !('message_id' in ref) || typeof ref.message_id !== 'string' ||
                !('conversation_id' in ref) || typeof ref.conversation_id !== 'string') continue;
            const linked = this.db.prepare(`
              INSERT OR IGNORE INTO direct_message_turns(message_id,session_id,turn_id)
              SELECT r.message_id,?,? FROM relay_tasks r JOIN conversations c ON c.id=r.conversation_id
              WHERE r.message_id=? AND r.conversation_id=? AND c.type='direct' AND c.external_source IS NULL
                AND r.status IN ('queued','sent','accepted') AND r.idempotency_key NOT LIKE 'retry:%'
                AND json_extract(r.payload_json,'$.agent_id')=? AND json_extract(r.payload_json,'$.metadata.agent_receipt')=1
            `).run(e.session_id,e.turn_id,ref.message_id,ref.conversation_id,e.root_agent_id);
            if (linked.changes) changedChats.add(ref.conversation_id);
          }
        } else if (e.turn_id && e.type === 'message_sent' && typeof e.payload.message_id === 'string') {
          // A late, unquoted reply to an earlier turn must not dismiss newer input.
          const reply = one(this.db, `SELECT conversation_id, json_extract(reply_to_json,'$.message_id') AS quoted
            FROM messages WHERE id=? AND sender_type='agent' AND thread_root_id IS NULL`, e.payload.message_id);
          if (reply && this.db.prepare(`
            UPDATE direct_message_turns SET replied=1 WHERE session_id=? AND turn_id=? AND replied=0
              AND message_id=COALESCE(?,message_id)
              AND EXISTS (SELECT 1 FROM messages m WHERE m.id=direct_message_turns.message_id AND m.conversation_id=?)
          `).run(e.session_id,e.turn_id,reply.quoted,reply.conversation_id).changes) changedChats.add(reply.conversation_id);
        } else if (e.turn_id && ['turn_end','run_completed','run_failed','run_cancelled','permission_request','permission_resolved'].includes(e.type)) {
          for (const row of all(this.db, `SELECT m.conversation_id FROM direct_message_turns d
            JOIN messages m ON m.id=d.message_id WHERE d.session_id=? AND d.turn_id=?`, e.session_id, e.turn_id))
            changedChats.add(row.conversation_id);
        }
        appliedRoots.add(e.root_agent_id);
        if (live) appliedEvents.push(e);
        through = e.seq;
      }
      this.db
        .prepare(
          "INSERT INTO agent_work_journals VALUES(?,?,?) ON CONFLICT(node_id,journal_id) DO UPDATE SET through_seq=excluded.through_seq",
        )
        .run(node, p.journal_id, through);
    });
    return { ack: { journal_id: p.journal_id, through_seq: through }, appliedRoots, changedChats, appliedEvents };
  }
  private project({event: e, fact}: DecodedWorkEvent, revision: number, observedAt: string) {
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
    this.db
      .prepare(
        "INSERT INTO agent_work_turns VALUES(?,?,?,?) ON CONFLICT(session_id,turn_id) DO UPDATE SET payload=excluded.payload",
      )
      .run(session, turnId, prior?.seq ?? revision, JSON.stringify(turn));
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
    const serialized = JSON.stringify(payload);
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
        .run(session, turnId, id, revision, JSON.stringify(previewPayload(payload)));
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
    return {
      ...(revision === undefined ? {} : {revision}),
      items: rows.slice(0, limit).map(row => this.itemView(root, row, registered.scope, watermarked || afterRevision !== undefined, preview)),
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

  private itemView(root: string, row: WorkPreviewRow, scope: string, includeLink: boolean, preview = false): WorkItemView {
    const payload: WorkItemData = row.payload === null ? {} : JSON.parse(row.payload);
    const call = payload.id ?? payload.call_id ?? payload.tool_call_id ??
      (preview && row.item_id.startsWith('tool:') ? row.item_id.slice('tool:'.length) : undefined);
    // Resolve from the registered relation at read time. A dispatch or report can
    // already be on disk when the first detailed worker event arrives.
    if (row.kind === 'tool' && (payload.name === 'delegate_worker' || payload.name === 'send_message')) {
      const target = workerToolTarget(payload);
      let worker;
      if (target) worker = this.childWorker(root, row.session_id, target);
      else if (payload.name === 'delegate_worker' && typeof call === 'string')
        worker = one(this.db, `SELECT session_id,json_extract(payload,'$.worker_records_revision') AS detailed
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
        const worker = this.childWorker(root, row.session_id, source);
        if (worker) {
          payload.source_worker_id = source;
          if (worker.detailed) payload.source_session_id = source;
          else delete payload.source_session_id;
        }
      }
    }
    const execution = scope !== 'worker' && row.kind === 'tool' && row.item_id.startsWith('tool:')
      ? workExecutionLinks(this.db, root, row, payload, !!row.detail_deferred) : {};
    const linked = includeLink && row.kind === 'tool' && typeof call === 'string' && this.exactChild(root, row.session_id, call);
    const item: WorkItemView = {
      item_id: row.item_id, seq: row.seq, kind: row.kind, observed_at: row.observed_at, revision: row.revision, payload,
      ...execution,
      ...(linked ? {has_exact_child: true} : {}),
      ...(row.detail_deferred ? {detail_deferred: true} : {}),
    };
    if (preview && Buffer.byteLength(JSON.stringify(item)) > workItemPreviewBytes) {
      item.detail_deferred = true;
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
    }
    return item;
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
    const turn = {...JSON.parse(row.payload) as WorkTurnData, scope, seq: row.seq};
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

  private replyTurn(root: string, messageId: string): (WorkTurnRecord & {scope: string}) | undefined {
    // Only a committed delivery fact can identify a reply's actual wake.
    return one(this.db,
      `SELECT t.*,s.scope FROM agent_work_events e
       JOIN agent_work_sessions s ON s.session_id=e.session_id
       JOIN agent_work_turns t ON t.session_id=e.session_id AND t.turn_id=e.turn_id
       WHERE e.root_agent_id=? AND s.root_agent_id=? AND s.scope='global_main'
       AND e.type='message_sent' AND json_extract(e.payload,'$.message_id')=?
       ORDER BY e.revision LIMIT 1`, root, root, messageId) as (WorkTurnRecord & {scope: string}) | undefined;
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
    const row = one(
      this.db,
      "SELECT COALESCE(MAX(revision),0) n FROM agent_work_events WHERE root_agent_id=?",
      root,
    ) as {n: number};
    return row.n;
  }
  /** Return indexed watermarks for new native launches, child turns and first worker detail. */
  linkRevisions(root: string) {
    const worker = one(this.db, `SELECT json_extract(payload,'$.worker_records_revision') AS revision
      FROM agent_work_sessions WHERE root_agent_id=? AND ${detailedWorker}
      ORDER BY json_extract(payload,'$.worker_records_revision') DESC LIMIT 1`, root)?.revision ?? 0;
    const launch = one(this.db, `SELECT revision FROM agent_work_events WHERE root_agent_id=?
      AND type IN ('session_linked','turn_started','turn_start','session_registered') ORDER BY revision DESC LIMIT 1`, root)?.revision ?? 0;
    return {worker_records_revision:worker, execution_links_revision:Math.max(worker, launch)};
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
