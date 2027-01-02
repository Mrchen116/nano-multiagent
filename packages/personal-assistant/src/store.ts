import { randomUUID } from 'node:crypto';
import { sourceInstant } from './attention.js';
import type { ScheduleDeletionIntent } from './schedule-deletions.js';
import type { NodeParams } from '@nano/product-contracts/node-rpc';
import type { ControlIntent } from './session-controls.js';
import { DatabaseSync } from 'node:sqlite';
import { writeTransaction } from './sqlite.js';
import type { RuntimeSwitch } from './configuration.js';
import { isMainAgentRuntime, type MainAgentRuntime, type AgentConfiguration } from '@nano/product-contracts';
import type { DeliveryState, RelayInput, RuntimeEvent, SessionBinding } from '@nano/product-contracts';
import { ToolReferences } from './tool-references.js';
import { AgentLifecycleAuthority } from './agent-lifecycle.js';
import { ThreadDelegationStore } from './thread-delegations.js';

export type WorkCancelClaim = {
  kind: 'active_turn';
  agent_id: string;
  owner_id: string;
  lifecycle_revision: number;
  operation_id: string;
  node_epoch: number;
  session_id: string;
  target: { kind: 'active_turn'; node_epoch: number; session_id: string | null; turn_id: string | null };
  stoppedAt: string;
  paused?: number;
};
export type WorkStopClaim = (NodeParams<'agent.work.stop'> & { kind?: 'retry'; stoppedAt: string; settled?: boolean; paused?: number }) | WorkCancelClaim;
export interface TaskManagedScheduleRow {
  scheduleId: string;
  agentId: string;
  sessionId: string;
  conversationId: string;
  graphId: string;
  nodeId: string;
  createdAt: string;
  updatedAt: string;
}
export interface TaskManagedScheduleOpEntry {
  nodeKey: string;
  opKind: 'create' | 'update';
  conversationId: string;
  graphId?: string;
  nodeId?: string;
  clientRef?: string;
  scheduleId: string;
  sessionId: string;
  scheduledAt?: string;
  scheduledAtLocal?: string;
  previousSnapshot?: {
    title: string;
    prompt: string;
    rrule: string;
    active: boolean;
  };
}
export interface TaskManagedScheduleOpRow {
  agentId: string;
  requestKey: string;
  state: 'prepared' | 'committed' | 'rolled_back';
  entries: TaskManagedScheduleOpEntry[];
  createdAt: string;
  updatedAt: string;
}
interface RecoveryCandidate { binding: SessionBinding; generation: string | null | undefined }
const receiptIdentity = "coalesce(json_extract(payload,'$.metadata.runtime_input_id'),input_id)";
const inputReceiptIdentity = "coalesce(json_extract(i.payload,'$.metadata.runtime_input_id'),i.input_id)";
const activeDelivery = "state IN ('prepared','sending','completing')";

interface SystemContextInput {message_id:string;conversation_id:string;session_id:string|null;input_id:string;digest:string;state:'prepared'|'consumed'|'revoked';turn:number|null}

type InputRow = {
  input_id: string; payload: string; accepted: number; turn: number | null; terminal: string | null;
};
function decodeInput(row: InputRow) {
  return { id: row.input_id, input: JSON.parse(row.payload) as RelayInput, accepted: !!row.accepted, turn: row.turn, terminal: row.terminal };
}

/** Node-owned durable handoff and delivery facts, independent of DSH storage. */
export class NodeStore {
  /** Read durable ingestion progress, independent of model consumption. */
  taskContextCursor(agentId:string):number { return (this.db.prepare('SELECT seq FROM task_context_cursors WHERE agent_id=?').get(agentId) as {seq:number}|undefined)?.seq??0; }
  /** Advance only after every original input or terminal reference was persisted. */
  advanceTaskContext(agentId:string,seq:number):void { this.db.prepare('INSERT INTO task_context_cursors VALUES(?,?) ON CONFLICT(agent_id) DO UPDATE SET seq=max(seq,excluded.seq)').run(agentId,seq); }
  /** Persist a stable native identity without treating admission as consumption. */
  prepareSystemContext(agentId:string,messageId:string,conversationId:string,sessionId:string,digest:string):void {
    this.db.prepare("INSERT INTO system_context_inputs VALUES(?,?,?,?,?,?,'prepared',NULL) ON CONFLICT(agent_id,message_id) DO UPDATE SET session_id=excluded.session_id,digest=excluded.digest,turn=NULL WHERE state='prepared' AND (session_id=excluded.session_id OR EXISTS (SELECT 1 FROM sessions WHERE sessions.session_id=system_context_inputs.session_id AND sessions.conversation_id='history:'||sessions.session_id))").run(agentId,messageId,conversationId,sessionId,messageId,digest);
  }
  /** Select product mappings by Agent and optional state. */
  systemContextInputs(agentId:string,state?:SystemContextInput['state']):SystemContextInput[] {
    return (state === undefined
      ? this.db.prepare('SELECT * FROM system_context_inputs WHERE agent_id=?').all(agentId)
      : this.db.prepare('SELECT * FROM system_context_inputs WHERE agent_id=? AND state=?').all(agentId,state)) as unknown as SystemContextInput[];
  }
  /** Locate one original by its durable product identity. */
  systemContextInput(agentId:string,inputId:string):SystemContextInput|undefined {
    return this.db.prepare('SELECT * FROM system_context_inputs WHERE agent_id=? AND message_id=?').get(agentId,inputId) as unknown as SystemContextInput|undefined;
  }
  /** A reset preserves historical delivery while retiring admission to its old Session. */
  taskContextRetired(sessionId:string):boolean {
    return !!this.db.prepare("SELECT 1 FROM sessions WHERE session_id=? AND conversation_id='history:'||session_id").get(sessionId);
  }
  /** Revocation is terminal and wins over delayed admission or evidence ACKs. */
  revokeSystemContext(agentId:string,messageId:string,conversationId:string):void {
    this.db.prepare("INSERT INTO system_context_inputs VALUES(?,?,?,NULL,?,'','revoked',NULL) ON CONFLICT(agent_id,message_id) DO UPDATE SET state=CASE WHEN state='consumed' THEN state ELSE 'revoked' END").run(agentId,messageId,conversationId,messageId);
  }
  /** Commit only the exact prepared content evidenced in an actual native step. */
  commitSystemContext(sessionId:string,inputId:string,digest:string,turn:number):boolean {
    return Number(this.db.prepare("UPDATE system_context_inputs SET state='consumed',turn=? WHERE session_id=? AND input_id=? AND digest=? AND state='prepared'").run(turn,sessionId,inputId,digest).changes)>0;
  }
  private readonly db: DatabaseSync;
  /** Share the product database with the host-owned handoff projection. */
  get handoffDb(): DatabaseSync { return this.db; }
  readonly toolReferences: ToolReferences;
  readonly lifecycle: AgentLifecycleAuthority;
  readonly threadDelegations: ThreadDelegationStore;
  constructor(path: string, readonly ownerId: string) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout=5000;');
    const migrateInputs=!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='input_lifecycles'").get();
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS migration_relay_keys(idempotency_key TEXT PRIMARY KEY,expires_at REAL,seen_at REAL);
      CREATE TABLE IF NOT EXISTS node_owner (owner_id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS owner_timezone (owner_id TEXT PRIMARY KEY, timezone TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL, binding TEXT NOT NULL,
        UNIQUE(agent_id, conversation_id)
      );
      CREATE TABLE IF NOT EXISTS handoff_links (
        new_session TEXT PRIMARY KEY REFERENCES sessions(session_id) ON DELETE CASCADE,
        old_session TEXT NOT NULL UNIQUE REFERENCES sessions(session_id) ON DELETE CASCADE,
        agent TEXT NOT NULL, conversation TEXT NOT NULL, from_runtime TEXT NOT NULL, to_runtime TEXT NOT NULL,
        operation_id TEXT NOT NULL, owner TEXT NOT NULL, pa_binding_id TEXT, pa_binding_epoch INTEGER
      );
      CREATE INDEX IF NOT EXISTS handoff_chat ON handoff_links(agent,conversation);
      CREATE TABLE IF NOT EXISTS conversation_aliases(agent_id TEXT NOT NULL,alias TEXT NOT NULL,canonical TEXT NOT NULL,PRIMARY KEY(agent_id,alias));
      CREATE TABLE IF NOT EXISTS input_lifecycles(agent_id TEXT,message_id TEXT,revision INTEGER NOT NULL,PRIMARY KEY(agent_id,message_id));
      CREATE TABLE IF NOT EXISTS group_background (input_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, conversation_id TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS canonical_sessions (agent_id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(session_id));
      CREATE TABLE IF NOT EXISTS inputs (
        input_id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(session_id),
        relay_id TEXT NOT NULL UNIQUE, payload TEXT NOT NULL,
        accepted INTEGER NOT NULL DEFAULT 0, turn INTEGER, terminal TEXT,
        evidence_final INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS runtime_events (
        session_id TEXT NOT NULL REFERENCES sessions(session_id), seq INTEGER NOT NULL,
        event TEXT NOT NULL, PRIMARY KEY(session_id,seq)
      );
      CREATE TABLE IF NOT EXISTS deliveries (
        operation_id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(session_id),
        turn INTEGER NOT NULL, state TEXT NOT NULL, message_id TEXT, content TEXT NOT NULL DEFAULT '',
        UNIQUE(session_id,turn)
      );
      CREATE TABLE IF NOT EXISTS delivery_events (
        operation_id TEXT NOT NULL REFERENCES deliveries(operation_id), seq INTEGER NOT NULL,
        PRIMARY KEY(operation_id,seq)
      );
      CREATE TABLE IF NOT EXISTS schedule_deletions(operation_id TEXT PRIMARY KEY,intent TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS task_managed_schedules(
        schedule_id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        graph_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(agent_id, graph_id, node_id)
      );
      CREATE INDEX IF NOT EXISTS task_managed_schedules_agent ON task_managed_schedules(agent_id);
      CREATE TABLE IF NOT EXISTS task_managed_schedule_ops(
        agent_id TEXT NOT NULL,
        request_key TEXT NOT NULL,
        state TEXT NOT NULL,
        entries_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(agent_id, request_key)
      );
      CREATE INDEX IF NOT EXISTS task_managed_schedule_ops_state ON task_managed_schedule_ops(agent_id, state);
      CREATE TABLE IF NOT EXISTS task_context_cursors(agent_id TEXT PRIMARY KEY,seq INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS system_context_inputs(agent_id TEXT,message_id TEXT,conversation_id TEXT,session_id TEXT,input_id TEXT,digest TEXT,state TEXT NOT NULL,turn INTEGER,PRIMARY KEY(agent_id,message_id),UNIQUE(session_id,input_id));
      CREATE INDEX IF NOT EXISTS system_context_state ON system_context_inputs(agent_id,state);
      CREATE TABLE IF NOT EXISTS work_stop_claims (
        operation_id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
        claim TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS pending_work_stop ON work_stop_claims(session_id) WHERE json_extract(claim,'$.paused') IS NULL;
      CREATE TABLE IF NOT EXISTS control_intents(id TEXT PRIMARY KEY, intent TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS pending_controls ON control_intents(json_extract(intent,'$.binding.agentId')) WHERE coalesce(json_extract(intent,'$.delivered'),0)=0;
      CREATE TABLE IF NOT EXISTS command_results (id TEXT PRIMARY KEY, result TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS input_receipts (input_id TEXT PRIMARY KEY REFERENCES inputs(input_id), status TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS proactive_state (
        agent_id TEXT PRIMARY KEY,
        last_activity_seq INTEGER NOT NULL DEFAULT 0,
        last_activity_at INTEGER NOT NULL DEFAULT 0,
        last_reviewed_seq INTEGER NOT NULL DEFAULT 0,
        last_nightly_seq INTEGER NOT NULL DEFAULT 0,
        last_nightly_cycle TEXT
      );
    `);
    this.db.prepare('INSERT INTO node_owner(owner_id) SELECT ? WHERE NOT EXISTS(SELECT 1 FROM node_owner)').run(ownerId);
    const owner = this.db.prepare('SELECT owner_id FROM node_owner').get() as { owner_id: string };
    if (owner.owner_id !== ownerId) { this.db.close(); throw new Error('Node state belongs to a different owner'); }
    // A manual reset may have removed only the redundant JSON identity.
    // Restore it before any recovery query can pass undefined into SQLite.
    this.db.exec(`UPDATE sessions SET binding=json_set(binding,'$.sessionId',session_id)
      WHERE length(session_id)>0 AND json_extract(binding,'$.sessionId') IS NULL
        AND json_extract(binding,'$.agentId')=agent_id AND json_extract(binding,'$.ownerId')=(SELECT owner_id FROM node_owner)`);
    // Historical terminal values include physical attempt ends, so upgrades must
    // leave every old input eligible for an authoritative lookup.
    if (!(this.db.prepare('PRAGMA table_info(inputs)').all() as { name: string }[]).some(column => column.name === 'evidence_final')) {
      this.db.exec('ALTER TABLE inputs ADD COLUMN evidence_final INTEGER NOT NULL DEFAULT 0');
    }
    // Existing ledgers get the same point lookup without rewriting or duplicating history.
    this.db.exec(`CREATE INDEX IF NOT EXISTS runtime_tool_call_lookup
      ON runtime_events(session_id,json_extract(event,'$.data.callId'),seq)
      WHERE json_extract(event,'$.type')='tool/call'`);
    this.db.exec('CREATE INDEX IF NOT EXISTS inputs_evidence_pending ON inputs(session_id,evidence_final)');
    this.db.exec(`CREATE INDEX IF NOT EXISTS sessions_by_agent ON sessions(agent_id);
      CREATE INDEX IF NOT EXISTS inputs_group_session ON inputs(session_id)
      WHERE json_extract(payload,'$.metadata.conversation_type')='group';
      CREATE INDEX IF NOT EXISTS inputs_session_turn ON inputs(session_id,turn);
      CREATE INDEX IF NOT EXISTS inputs_non_terminal ON inputs(session_id) WHERE terminal IS NULL OR terminal='';
      CREATE INDEX IF NOT EXISTS inputs_unsubmitted ON inputs(session_id) WHERE accepted=0 AND (terminal IS NULL OR terminal='');`);
    this.toolReferences = new ToolReferences(this.db);
    this.lifecycle = new AgentLifecycleAuthority(this.db);
    this.threadDelegations = new ThreadDelegationStore(this.db);
    this.installRecoveryHeads();
    if(!(this.db.prepare('PRAGMA table_info(group_background)').all() as {name:string}[]).some(c=>c.name==='cancelled'))this.db.exec('ALTER TABLE group_background ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0');
    if (!(this.db.prepare('PRAGMA table_info(group_background)').all() as {name:string}[]).some(c => c.name === 'due_at'))
      this.db.exec('ALTER TABLE group_background ADD COLUMN due_at INTEGER');
    if (!(this.db.prepare('PRAGMA table_info(inputs)').all() as {name:string}[]).some(c => c.name === 'native_input_id'))
      this.db.exec('ALTER TABLE inputs ADD COLUMN native_input_id TEXT; ALTER TABLE inputs ADD COLUMN scope_blocked INTEGER NOT NULL DEFAULT 0');
    this.db.exec(`CREATE INDEX IF NOT EXISTS chat_deadlines ON group_background(agent_id,conversation_id,due_at) WHERE cancelled=0;
      CREATE INDEX IF NOT EXISTS chat_batch_members ON inputs(native_input_id) WHERE native_input_id IS NOT NULL`);
    if (!(this.db.prepare('PRAGMA table_info(input_lifecycles)').all() as {name:string}[]).some(c => c.name === 'scope_cancelled'))
      this.db.exec('ALTER TABLE input_lifecycles ADD COLUMN scope_cancelled INTEGER NOT NULL DEFAULT 0');
    if(migrateInputs)this.db.exec("INSERT OR IGNORE INTO input_lifecycles(agent_id,message_id,revision) SELECT s.agent_id,json_extract(i.payload,'$.message.id'),coalesce(json_extract(i.payload,'$.lifecycle_revision'),1) FROM inputs i JOIN sessions s USING(session_id)");
    if(migrateInputs)this.db.exec("INSERT OR IGNORE INTO input_lifecycles(agent_id,message_id,revision) SELECT agent_id,json_extract(payload,'$.message.id'),coalesce(json_extract(payload,'$.lifecycle_revision'),1) FROM group_background");
  }

  private installRecoveryHeads(): void {
    if (this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_recovery'").get()) return;
    // Maintain missing receipts in the same transaction as their source facts.
    // The one-time backfill is the only global walk over terminal deliveries.
    this.db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE session_recovery(session_id TEXT PRIMARY KEY REFERENCES sessions(session_id) ON DELETE CASCADE,generation TEXT);
      CREATE TABLE recovery_delivery_inputs(input_id TEXT PRIMARY KEY REFERENCES inputs(input_id) ON DELETE CASCADE, session_id TEXT NOT NULL, turn INTEGER NOT NULL);
      CREATE INDEX recovery_delivery_session ON recovery_delivery_inputs(session_id,turn);
      CREATE INDEX recovery_active_deliveries ON deliveries(session_id) WHERE ${activeDelivery};
      CREATE INDEX recovery_receipt_identity ON inputs(${receiptIdentity}) WHERE turn IS NOT NULL;
      CREATE INDEX recovery_stop ON control_intents(json_extract(intent,'$.binding.sessionId'))
        WHERE json_extract(intent,'$.action')='task-stop' AND coalesce(json_extract(intent,'$.text'),'')='';
      CREATE VIEW unresolved_delivery_inputs AS
        SELECT i.input_id,i.session_id,i.turn,${inputReceiptIdentity} AS receipt_id FROM inputs i
        WHERE i.turn IS NOT NULL AND i.terminal IS NOT '{"kind":"cancelled_by_disable"}'
        AND NOT EXISTS(
          SELECT 1 FROM sessions s JOIN agent_lifecycle l USING(agent_id) WHERE s.session_id=i.session_id
          AND coalesce(json_extract(i.payload,'$.lifecycle_revision'),1) <= coalesce(json_extract(l.state,'$.disabled_through_revision'),0)
        )
        AND NOT EXISTS(
          SELECT 1 FROM deliveries d LEFT JOIN input_receipts r ON r.input_id=${inputReceiptIdentity}
          WHERE d.session_id=i.session_id AND d.turn=i.turn AND (d.state='cancelled_by_disable' OR
            r.status=CASE WHEN d.state IN ('confirmed','withheld') THEN 'completed' WHEN d.state IN ('failed','unknown') THEN 'failed' END)
        );
      INSERT INTO recovery_delivery_inputs SELECT input_id,session_id,turn FROM unresolved_delivery_inputs;
      CREATE TRIGGER recovery_input_insert AFTER INSERT ON inputs WHEN NEW.turn IS NOT NULL BEGIN
        INSERT INTO recovery_delivery_inputs SELECT input_id,session_id,turn FROM unresolved_delivery_inputs WHERE input_id=NEW.input_id;
      END;
      CREATE TRIGGER recovery_input_update AFTER UPDATE OF turn,terminal ON inputs
        WHEN NEW.turn IS NOT OLD.turn OR NEW.terminal IS NOT OLD.terminal BEGIN
        DELETE FROM recovery_delivery_inputs WHERE input_id=NEW.input_id;
        INSERT INTO recovery_delivery_inputs SELECT input_id,session_id,turn FROM unresolved_delivery_inputs WHERE input_id=NEW.input_id;
      END;
      CREATE TRIGGER recovery_delivery_update AFTER UPDATE OF state ON deliveries WHEN NEW.state IS NOT OLD.state BEGIN
        DELETE FROM recovery_delivery_inputs WHERE session_id=NEW.session_id AND turn=NEW.turn;
        INSERT INTO recovery_delivery_inputs SELECT input_id,session_id,turn FROM unresolved_delivery_inputs WHERE session_id=NEW.session_id AND turn=NEW.turn;
      END;
      CREATE TRIGGER recovery_receipt_insert AFTER INSERT ON input_receipts BEGIN
        DELETE FROM recovery_delivery_inputs WHERE input_id IN (SELECT input_id FROM inputs WHERE turn IS NOT NULL AND ${receiptIdentity}=NEW.input_id);
        INSERT INTO recovery_delivery_inputs SELECT input_id,session_id,turn FROM unresolved_delivery_inputs WHERE receipt_id=NEW.input_id;
      END;
      CREATE TRIGGER recovery_receipt_update AFTER UPDATE OF status ON input_receipts WHEN NEW.status IS NOT OLD.status BEGIN
        DELETE FROM recovery_delivery_inputs WHERE input_id IN (SELECT input_id FROM inputs WHERE turn IS NOT NULL AND ${receiptIdentity}=NEW.input_id);
        INSERT INTO recovery_delivery_inputs SELECT input_id,session_id,turn FROM unresolved_delivery_inputs WHERE receipt_id=NEW.input_id;
      END;
      COMMIT;
    `);
  }

  /** Record the current runtime instance before a bound root can become writable. */
  markSessionWritable(sessionId: string, generation: string): void {
    this.db.prepare('INSERT INTO session_recovery VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET generation=excluded.generation')
      .run(sessionId,generation);
  }

  /** Close an absent or retired marker only if admission has not replaced it. */
  confirmColdSession(sessionId: string, generation: string | null | undefined): void {
    if (generation === undefined) this.db.prepare('INSERT OR IGNORE INTO session_recovery VALUES(?,NULL)').run(sessionId);
    else if (generation !== null) this.db.prepare('UPDATE session_recovery SET generation=NULL WHERE session_id=? AND generation=?').run(sessionId,generation);
  }

  /** Engine rotations retire the binding as well as the row. A /new reset
   * retains the original delivery address in binding JSON for its old turn.
   */
  recoveryCandidates(agentIds: string[]): RecoveryCandidate[] {
    return (this.db.prepare(`
      SELECT s.binding,r.generation,r.session_id AS marked FROM sessions s LEFT JOIN session_recovery r USING(session_id)
      WHERE s.agent_id IN (SELECT value FROM json_each(?))
      AND (((r.session_id IS NULL OR r.generation IS NOT NULL)
            AND json_extract(s.binding,'$.conversationId') NOT LIKE 'history:%')
        OR ${this.localRecoveryWork('s.session_id')})
      ORDER BY s.rowid
    `).all(JSON.stringify(agentIds)) as {binding:string;generation:string|null;marked:string|null}[])
      .map(row => ({binding: JSON.parse(row.binding) as SessionBinding,generation: row.marked === null ? undefined : row.generation}));
  }

  private localRecoveryWork(session: string): string {
    return `EXISTS(SELECT 1 FROM inputs WHERE session_id=${session} AND evidence_final=0)
      OR EXISTS(SELECT 1 FROM deliveries WHERE session_id=${session} AND ${activeDelivery})
      OR EXISTS(SELECT 1 FROM recovery_delivery_inputs WHERE session_id=${session})`;
  }

  /** Check current durable obligations again after an asynchronous native probe. */
  hasRecoveryWork(sessionId: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM sessions s WHERE s.session_id=? AND (${this.localRecoveryWork('s.session_id')})`).get(sessionId);
  }

  /** Only a successful synchronous runtime claim can create a recoverable Work stop. */
  saveWorkStop(claim: WorkStopClaim):void {
    const sessionId = claim.kind === 'active_turn' ? claim.session_id : claim.target.session_id;
    this.db.prepare('INSERT INTO work_stop_claims VALUES(?,?,?) ON CONFLICT(operation_id) DO UPDATE SET claim=excluded.claim')
      .run(claim.operation_id,sessionId,JSON.stringify(claim));
  }
  /** Recover only the exact operation, never a cancellation by session alone. */
  workStop(operationId:string):WorkStopClaim|undefined {
    const row=this.db.prepare('SELECT claim FROM work_stop_claims WHERE operation_id=?').get(operationId) as {claim:string}|undefined;
    return row&&JSON.parse(row.claim);
  }
  /** Restore fences before native recovery and replay only unfinished pauses. */
  workStops(pendingOnly=false):WorkStopClaim[] {
    return (this.db.prepare("SELECT claim FROM work_stop_claims"+(pendingOnly?" WHERE json_extract(claim,'$.paused') IS NULL":"")+" ORDER BY rowid")
      .all() as {claim:string}[]).map(row=>JSON.parse(row.claim));
  }
  /** A pending human stop remains authoritative until the host confirms it. */
  recoveryStopped(sessionId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM work_stop_claims WHERE session_id=? AND json_extract(claim,'$.paused') IS NULL").get(sessionId)
      || !!this.db.prepare(`SELECT 1 FROM control_intents WHERE json_extract(intent,'$.binding.sessionId')=?
      AND json_extract(intent,'$.action')='task-stop' AND coalesce(json_extract(intent,'$.text'),'')='' LIMIT 1`).get(sessionId);
  }

  /** Preserve the original epoch even when transport retries omit their admission metadata. */
  admitInput(input: RelayInput): RelayInput {
    const previous=this.db.prepare('SELECT revision FROM input_lifecycles WHERE agent_id=? AND message_id=?').get(input.agent_id,input.message.id) as {revision:number}|undefined;
    const revision=previous?.revision ?? input.lifecycle_revision ?? this.lifecycle.assert(input.agent_id);
    this.lifecycle.assert(input.agent_id,revision);
    this.db.prepare('INSERT OR IGNORE INTO input_lifecycles(agent_id,message_id,revision) VALUES(?,?,?)').run(input.agent_id,input.message.id,revision);
    return {...input,lifecycle_revision:revision};
  }
  /** Stamp outgoing requests at their actual dispatch boundary using the admitted epoch. */
  executionPayload<T extends Record<string,unknown>>(payload: T): T {
    const context=this.lifecycle.current();
    if(!context)return payload;
    const revision=this.lifecycle.assert(context.agentId,typeof payload.lifecycle_revision==='number'?payload.lifecycle_revision:context.revision);
    return {...payload,agent_id:payload.agent_id??context.agentId,lifecycle_revision:revision};
  }
  /** Cancel execution obligations while retaining raw input and delivery evidence. */
  cancelAgent(agentId: string): void {
    writeTransaction(this.db, () => {
      this.db.prepare("UPDATE inputs SET terminal=?,evidence_final=1 WHERE session_id IN (SELECT session_id FROM sessions WHERE agent_id=?) AND evidence_final=0")
        .run(JSON.stringify({kind:'cancelled_by_disable'}),agentId);
      this.db.prepare("UPDATE deliveries SET state=CASE WHEN state IN ('sending','completing') THEN 'unknown' ELSE 'cancelled_by_disable' END WHERE session_id IN (SELECT session_id FROM sessions WHERE agent_id=?) AND state IN ('prepared','sending','completing')").run(agentId);
      this.db.prepare('DELETE FROM recovery_delivery_inputs WHERE session_id IN (SELECT session_id FROM sessions WHERE agent_id=?)').run(agentId);
      this.db.prepare('UPDATE group_background SET cancelled=1 WHERE agent_id=?').run(agentId);
      this.db.prepare("DELETE FROM work_stop_claims WHERE session_id IN (SELECT session_id FROM sessions WHERE agent_id=?) AND json_extract(claim,'$.paused') IS NULL").run(agentId);
      this.db.prepare("UPDATE control_intents SET intent=json_set(intent,'$.delivered',json('true'),'$.text','cancelled_by_disable') WHERE json_extract(intent,'$.binding.agentId')=? AND coalesce(json_extract(intent,'$.delivered'),0)=0").run(agentId);
      this.db.prepare('UPDATE proactive_state SET last_reviewed_seq=last_activity_seq,last_nightly_seq=last_activity_seq WHERE agent_id=?').run(agentId);
    });
  }

  /** Drop target-owned execution rows after native purge and Work receipt. */
  purgeAgent(agentId: string, sessionIds: readonly string[]): void {
    writeTransaction(this.db, () => {
      for (const table of ['conversation_aliases','input_lifecycles','group_background','canonical_sessions','task_context_cursors','system_context_inputs','proactive_state','task_managed_schedules','task_managed_schedule_ops'])
        this.db.prepare(`DELETE FROM ${table} WHERE agent_id=?`).run(agentId);
      if (this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schedule_runs'").get())
        this.db.prepare('DELETE FROM schedule_runs WHERE agent_id=?').run(agentId);
      this.db.prepare("DELETE FROM control_intents WHERE json_extract(intent,'$.binding.agentId')=?").run(agentId);
      this.db.prepare("DELETE FROM schedule_deletions WHERE json_extract(intent,'$.agentId')=?").run(agentId);
      this.db.prepare('DELETE FROM input_receipts WHERE input_id IN (SELECT input_id FROM inputs WHERE session_id IN (SELECT session_id FROM sessions WHERE agent_id=?))').run(agentId);
      this.db.prepare('DELETE FROM delivery_events WHERE operation_id IN (SELECT operation_id FROM deliveries WHERE session_id IN (SELECT session_id FROM sessions WHERE agent_id=?))').run(agentId);
      for (const table of ['inputs','runtime_events','deliveries']) this.db.prepare(
        `DELETE FROM ${table} WHERE session_id IN (SELECT session_id FROM sessions WHERE agent_id=?)`).run(agentId);
      this.db.prepare('DELETE FROM tool_references WHERE agent_id=?').run(agentId);
      this.threadDelegations.purgeAgent(agentId);
      // Older /new and /stop receipts contain plain text. Ownership is in the key.
      this.db.prepare("DELETE FROM command_results WHERE (id GLOB ? AND instr(substr(id,?),':')=0) OR id GLOB ?")
        .run(`${agentId}:*`,agentId.length+2,`${agentId}:external:${agentId}:*`);
      const sessionCommands=this.db.prepare(`DELETE FROM command_results
        WHERE id GLOB ? OR id GLOB ? OR id GLOB ? OR id GLOB ? OR id GLOB ? OR id GLOB ? OR id GLOB ?`);
      for (const id of sessionIds) sessionCommands.run(`published:${id}:*`,`interactive-delivered:${id}:*`,
        `task-approval-visible:${id}:*`,`model-placeholder:${id}:*`,`image-failed:${id}:*`,`${id}:*:failure:*`,`${id}:*:switched`);
      this.db.prepare('DELETE FROM sessions WHERE agent_id=?').run(agentId);
    });
  }

  /** Read the account timezone cached for offline external input and Heartbeat. */
  get ownerTimezone(): string | undefined {
    return (this.db.prepare('SELECT timezone FROM owner_timezone WHERE owner_id=?').get(this.ownerId) as { timezone: string } | undefined)?.timezone;
  }
  /** Cache an IM-confirmed owner timezone without changing message snapshots. */
  setOwnerTimezone(timezone: string): void {
    this.db.prepare('INSERT INTO owner_timezone VALUES(?,?) ON CONFLICT(owner_id) DO UPDATE SET timezone=excluded.timezone WHERE timezone!=excluded.timezone').run(this.ownerId, timezone);
  }
  /** Read durable three-watermark proactive coordination state for one PA. */
  proactiveState(agentId: string): ProactiveStateRecord {
    const row = this.db.prepare(`SELECT last_activity_seq AS lastActivitySeq, last_activity_at AS lastActivityAt,
      last_reviewed_seq AS lastReviewedSeq, last_nightly_seq AS lastNightlySeq, last_nightly_cycle AS lastNightlyCycle
      FROM proactive_state WHERE agent_id=?`).get(agentId) as ProactiveStateRecord | undefined;
    return row ?? { lastActivitySeq: 0, lastActivityAt: 0, lastReviewedSeq: 0, lastNightlySeq: 0, lastNightlyCycle: null };
  }
  /** Advance proactive activity watermark when a human owner DM or admitted owner-relevant observation arrives. */
  recordProactiveActivity(agentId: string, atMs: number): number {
    const stamp = Math.max(0, Math.trunc(atMs));
    this.db.prepare(`INSERT INTO proactive_state(agent_id,last_activity_seq,last_activity_at,last_reviewed_seq,last_nightly_seq,last_nightly_cycle)
      VALUES(?,1,?,0,0,NULL)
      ON CONFLICT(agent_id) DO UPDATE SET
        last_activity_seq=proactive_state.last_activity_seq+1,
        last_activity_at=max(proactive_state.last_activity_at,excluded.last_activity_at)`).run(agentId, stamp);
    return this.proactiveState(agentId).lastActivitySeq;
  }
  /** Advance lightweight review watermark once the root session admits proactive_review. */
  advanceProactiveReviewed(agentId: string, seq: number): void {
    this.db.prepare(`INSERT INTO proactive_state(agent_id,last_activity_seq,last_activity_at,last_reviewed_seq,last_nightly_seq,last_nightly_cycle)
      VALUES(?,?,0,?,0,NULL)
      ON CONFLICT(agent_id) DO UPDATE SET last_reviewed_seq=max(proactive_state.last_reviewed_seq,excluded.last_reviewed_seq)`).run(agentId, seq, seq);
  }
  /** Record completed admission of nightly deep planning for the current 03:00 cycle slot. */
  advanceProactiveNightly(agentId: string, seq: number, cycleKey: string): void {
    this.db.prepare(`INSERT INTO proactive_state(agent_id,last_activity_seq,last_activity_at,last_reviewed_seq,last_nightly_seq,last_nightly_cycle)
      VALUES(?,?,0,?,?,?)
      ON CONFLICT(agent_id) DO UPDATE SET
        last_reviewed_seq=max(proactive_state.last_reviewed_seq,excluded.last_reviewed_seq),
        last_nightly_seq=max(proactive_state.last_nightly_seq,excluded.last_nightly_seq),
        last_nightly_cycle=excluded.last_nightly_cycle`).run(agentId, seq, seq, seq, cycleKey);
  }
  /** Preserve the old relay deduplication window without replaying retired execution. */
  priorRelay(key: string): boolean { return !!this.db.prepare('SELECT 1 FROM migration_relay_keys WHERE idempotency_key=? AND expires_at>?').get(key, Date.now()/1000); }
  private readonly switching = new Set<string>();
  /** Prevent new bindings and SingleThread admissions while the validated root set is frozen. */
  holdRuntimeSwitch(agentId: string, hold: boolean): void {
    if (hold) this.switching.add(agentId);
    else this.switching.delete(agentId);
  }
  private assertNotSwitching(agentId: string): void {
    if (this.switching.has(agentId)) throw new Error('Agent is reconnecting');
  }

  /** Bind a product conversation once; runtime identity never comes from a model. */
  bind(binding: SessionBinding): SessionBinding {
    this.assertNotSwitching(binding.agentId);
    if (!binding.sessionId) throw new Error("Missing session identity");
    binding = { ...binding, conversationId: this.canonicalConversation(binding.agentId, binding.conversationId) };
    if (binding.ownerId !== this.ownerId) throw new Error('Session owner does not match node');
    this.db.prepare('INSERT OR IGNORE INTO sessions VALUES(?,?,?,?)').run(binding.sessionId, binding.agentId, binding.conversationId, JSON.stringify(binding));
    const actual = this.bindingFor(binding.agentId, binding.conversationId);
    if (!actual) throw new Error('Session identity already belongs to another conversation');
    return actual;
  }
  aliasConversation(agentId: string, alias: string, canonical: string): void {
    this.db.prepare('INSERT INTO conversation_aliases VALUES(?,?,?) ON CONFLICT(agent_id,alias) DO UPDATE SET canonical=excluded.canonical').run(agentId, alias, canonical);
    this.db.prepare('UPDATE group_background SET conversation_id=? WHERE agent_id=? AND conversation_id=?').run(canonical, agentId, alias);
  }
  /** Resolve a real IM conversation without inventing an external shadow.
   *
   * Args:
   *   agentId: Registered PA Agent identity.
   *   conversationId: Bound or explicitly selected conversation.
   *
   * Returns:
   *   IM ID, or undefined when the external conversation has not been mirrored.
   */
  imConversation(agentId: string, conversationId: string): string | undefined {
    if (conversationId.startsWith('global:') || conversationId.startsWith('owner:')) return;
    if (!conversationId.startsWith('external:')) return conversationId;
    return (this.db.prepare('SELECT alias FROM conversation_aliases WHERE agent_id=? AND canonical=?').get(agentId, conversationId) as { alias: string } | undefined)?.alias;
  }
  /** Resolve a persisted conversation alias before selecting its delivery transport.
   *
   * Args:
   *   agentId: Registered Agent identity.
   *   conversationId: Original or mirrored conversation target.
   * Returns:
   *   The persisted canonical target, or the unchanged target when unaliased.
   */
  canonicalConversation(agentId: string, conversationId: string): string {
    return (this.db.prepare('SELECT canonical FROM conversation_aliases WHERE agent_id=? AND alias=?').get(agentId, conversationId) as { canonical: string } | undefined)?.canonical ?? conversationId;
  }
  bindingFor(agentId: string, conversationId: string): SessionBinding | undefined {
    conversationId = this.canonicalConversation(agentId, conversationId);
    const row = this.db.prepare('SELECT binding FROM sessions WHERE agent_id=? AND conversation_id=?').get(agentId, conversationId) as { binding: string } | undefined;
    return row ? JSON.parse(row.binding) as SessionBinding : undefined;
  }
  /** Resolve a runtime notification using its durable session identity.
   *
   * Returns:
   *   The stored binding, or undefined for a session outside this node.
   */
  bindingForSession(sessionId: string): SessionBinding | undefined {
    const row = this.db.prepare('SELECT binding FROM sessions WHERE session_id=?').get(sessionId) as { binding: string } | undefined;
    return row ? JSON.parse(row.binding) as SessionBinding : undefined;
  }
  bindings(agentId?: string): SessionBinding[] {
    const rows = (agentId === undefined
      ? this.db.prepare('SELECT conversation_id, binding FROM sessions').all()
      : this.db.prepare('SELECT conversation_id, binding FROM sessions WHERE agent_id=?').all(agentId)) as {
      conversation_id: string;
      binding: string;
    }[];
    return rows.map(row => {
      const parsed = JSON.parse(row.binding) as SessionBinding;
      // Repair legacy global sessions retired before rotateAgentSessions synced binding JSON;
      // SingleThread `/new` resets intentionally preserve their delivery conversationId.
      if (row.conversation_id.startsWith('history:') && parsed.conversationId.startsWith('global:')) {
        return { ...parsed, conversationId: row.conversation_id };
      }
      return parsed;
    });
  }

  canonical(agentId: string): SessionBinding | undefined {
    const row = this.db.prepare('SELECT s.binding FROM canonical_sessions c JOIN sessions s USING(session_id) WHERE c.agent_id=?').get(agentId) as { binding: string } | undefined;
    if (row) return JSON.parse(row.binding) as SessionBinding;
    const prior = this.db.prepare(`SELECT s.binding FROM inputs i JOIN sessions s USING(session_id)
      WHERE s.agent_id=? AND json_extract(i.payload,'$.metadata.conversation_type')='direct'
      AND json_extract(i.payload,'$.message.sender_type')='user' AND json_extract(i.payload,'$.message.sender_user_id')=? ORDER BY i.rowid LIMIT 1`).get(agentId, this.ownerId) as { binding: string } | undefined;
    if (!prior) return undefined;
    const binding = JSON.parse(prior.binding) as SessionBinding; this.markCanonical(binding); return binding;
  }
  markCanonical(binding: SessionBinding): void {
    this.db.prepare('INSERT OR IGNORE INTO canonical_sessions VALUES(?,?)').run(binding.agentId, binding.sessionId);
  }
  adoptConversation(binding: SessionBinding, conversationId: string): SessionBinding {
    this.assertNotSwitching(binding.agentId);
    if (conversationId !== binding.conversationId) this.unlinkHandoffs(binding.agentId, binding.conversationId);
    const updated = { ...binding, conversationId };
    this.db.prepare('UPDATE sessions SET conversation_id=?,binding=? WHERE session_id=?').run(conversationId, JSON.stringify(updated), binding.sessionId);
    return updated;
  }

  /** Read only deletion-operation facts, never a substitute Schedule catalog. */
  scheduleDeletions():ScheduleDeletionIntent[]{return (this.db.prepare('SELECT intent FROM schedule_deletions ORDER BY rowid').all() as {intent:string}[]).map(row=>JSON.parse(row.intent));}
  scheduleDeletion(operationId:string):ScheduleDeletionIntent|undefined {
    const row=this.db.prepare('SELECT intent FROM schedule_deletions WHERE operation_id=?').get(operationId) as {intent:string}|undefined;
    return row && JSON.parse(row.intent);
  }
  /** Reserve an operation before allowing separate Agent recovery queues to advance. */
  createScheduleDeletion(intent:ScheduleDeletionIntent):boolean {
    return this.db.prepare('INSERT OR IGNORE INTO schedule_deletions VALUES(?,?)').run(intent.operationId,JSON.stringify(intent)).changes!==0;
  }
  /** Persist an intent or independent notification receipt before proceeding. */
  saveScheduleDeletion(intent:ScheduleDeletionIntent):void{this.db.prepare('INSERT INTO schedule_deletions VALUES(?,?) ON CONFLICT(operation_id) DO UPDATE SET intent=excluded.intent').run(intent.operationId,JSON.stringify(intent));}
  /** Remove an uncommitted deletion intent after an optimistic-concurrency conflict. */
  deleteScheduleDeletion(operationId:string):void{this.db.prepare('DELETE FROM schedule_deletions WHERE operation_id=?').run(operationId);}
  control(id: string): ControlIntent | undefined {
    const row = this.db.prepare('SELECT intent FROM control_intents WHERE id=?').get(id) as { intent: string } | undefined; return row ? JSON.parse(row.intent) : undefined;
  }
  controls(): ControlIntent[] { return (this.db.prepare('SELECT intent FROM control_intents ORDER BY rowid').all() as { intent: string }[]).map(row => JSON.parse(row.intent)); }
  /** Select unfinished controls in durable order, optionally for one Agent. */
  pendingControls(agentId?: string): ControlIntent[] {
    const where=agentId===undefined?'':" AND json_extract(intent,'$.binding.agentId')=?";
    return (this.db.prepare("SELECT intent FROM control_intents WHERE coalesce(json_extract(intent,'$.delivered'),0)=0"+where+' ORDER BY rowid').all(...(agentId===undefined?[]:[agentId])) as {intent:string}[]).map(row=>JSON.parse(row.intent));
  }
  saveControl(intent: ControlIntent) { this.db.prepare('INSERT INTO control_intents VALUES(?,?) ON CONFLICT(id) DO UPDATE SET intent=excluded.intent').run(intent.id, JSON.stringify(intent)); }
  command(id: string): string | undefined {
    return (this.db.prepare('SELECT result FROM command_results WHERE id=?').get(id) as { result: string } | undefined)?.result;
  }
  saveCommand(id: string, text: string): void { this.db.prepare('INSERT OR IGNORE INTO command_results VALUES(?,?)').run(id, text); }
  forgetCommand(id:string):void { this.db.prepare('DELETE FROM command_results WHERE id=?').run(id); }
  /** Replace only the active lookup; historical sessions retain their delivery target. */
  reset(binding: SessionBinding, next: SessionBinding, commandId: string): void {
    this.assertNotSwitching(binding.agentId);
    writeTransaction(this.db, () => {
      this.unlinkHandoffs(binding.agentId, binding.conversationId);
      this.db.prepare('UPDATE sessions SET conversation_id=? WHERE session_id=?').run(`history:${binding.sessionId}`, binding.sessionId);
      this.db.prepare('UPDATE group_background SET cancelled=1 WHERE agent_id=? AND conversation_id=?').run(binding.agentId, binding.conversationId);
      this.bind(next);
      this.db.prepare('UPDATE canonical_sessions SET session_id=? WHERE agent_id=? AND session_id=?').run(next.sessionId, binding.agentId, binding.sessionId);
      this.saveCommand(commandId, '已开始新会话。');
    });
  }

  /** Project only active bindings. A SingleThread reset intentionally preserves its old JSON delivery address. */
  activeBindings(agentId: string): SessionBinding[] {
    const rows = this.db.prepare("SELECT session_id,conversation_id,binding FROM sessions WHERE agent_id=? AND conversation_id NOT LIKE 'history:%' ORDER BY rowid")
      .all(agentId) as { session_id: string; conversation_id: string; binding: string }[];
    return rows.map(row => {
      const binding = JSON.parse(row.binding) as SessionBinding;
      if (binding.sessionId !== row.session_id || binding.conversationId !== row.conversation_id ||
          binding.agentId !== agentId || binding.ownerId !== this.ownerId) throw new Error('Invalid active session binding');
      return binding;
    });
  }

  private retainedResetSessionIds(agentId: string, conversationId: string): string[] {
    return (
      this.db
        .prepare("SELECT session_id FROM sessions WHERE agent_id=? AND conversation_id LIKE 'history:%' AND json_extract(binding,'$.conversationId')=?")
        .all(agentId, conversationId) as { session_id: string }[]
    ).map(row => row.session_id);
  }

  /** Allocate the destination roots once while the original runtime and identity are authoritative. */
  freezeRuntimeSwitch(previous: AgentConfiguration, toRuntime: MainAgentRuntime, operationId: string, prior?: RuntimeSwitch): RuntimeSwitch {
    const { agentId, personal } = previous;
    if (personal && personal.ownerId !== this.ownerId) throw new Error('Personal identity belongs to another owner');
    const plan = prior ?? {
      operationId, agentId, fromRuntime: previous.mainRuntime ?? 'dsh', toRuntime,
      personal: personal ? { bindingId: personal.bindingId, epoch: personal.epoch } : null,
      bindings: [],
    };
    // A failed persist releases admissions. Only after a fresh safety check may we include additional chats.
    const existing = plan.bindings.map(binding => {
      const merged = Array.from(new Set([...(binding.retiredResetSessionIds ?? []), ...this.retainedResetSessionIds(agentId, binding.conversationId)]));
      return merged.length > 0 ? { ...binding, retiredResetSessionIds: merged } : binding;
    });
    const known = new Set(existing.map(binding => binding.conversationId));
    const added = this.activeBindings(agentId).filter(binding => !known.has(binding.conversationId));
    return {
      ...plan,
      bindings: [
        ...existing,
        ...added.map(({ sessionId, conversationId, ownerId }) => {
          const resetIds = this.retainedResetSessionIds(agentId, conversationId);
          return {
            oldSessionId: sessionId, newSessionId: randomUUID(), conversationId, ownerId,
            ...(resetIds.length > 0 ? { retiredResetSessionIds: resetIds } : {}),
          };
        }),
      ],
    };
  }

  /** Refuse to reuse a prepared switch for another generation or a different set of chats. */
  checkRuntimeSwitch(plan: RuntimeSwitch, current: AgentConfiguration, operationId: string): 'prepared'|'rotated' {
    if (plan.agentId !== current.agentId || plan.operationId !== operationId || !operationId ||
        plan.toRuntime !== (current.mainRuntime ?? 'dsh') || plan.fromRuntime === plan.toRuntime ||
        !isMainAgentRuntime(plan.fromRuntime)) throw new Error('Invalid runtime switch receipt');
    const active = new Map(this.activeBindings(plan.agentId).map(binding => [binding.conversationId, binding]));
    const rotated = plan.bindings.length > 0 && active.get(plan.bindings[0].conversationId)?.sessionId === plan.bindings[0].newSessionId;
    for (const entry of plan.bindings) {
      const binding = active.get(entry.conversationId);
      if (!binding || binding.ownerId !== entry.ownerId ||
          binding.sessionId !== (rotated ? entry.newSessionId : entry.oldSessionId))
        throw new Error('Runtime switch binding changed');
      active.delete(entry.conversationId);
    }
    if (active.size) throw new Error('Runtime switch requires preparation for new bindings');
    return rotated ? 'rotated' : 'prepared';
  }

  /** An omitted identity in an older receipt is never evidence of an ordinary Agent. */
  matchesSwitchIdentity(plan: RuntimeSwitch, current: AgentConfiguration): boolean {
    const identity = plan.personal;
    return identity === null ? !current.personal : !!identity && !!current.personal &&
      current.personal.ownerId === this.ownerId && identity.bindingId === current.personal.bindingId && identity.epoch === current.personal.epoch;
  }

  /** Drop links from an earlier personal binding, including ordinary-to-personal role changes. */
  pruneHandoffs(current: AgentConfiguration): void {
    this.db.prepare('DELETE FROM handoff_links WHERE agent=? AND (pa_binding_id IS NOT ? OR pa_binding_epoch IS NOT ?)')
      .run(current.agentId, current.personal?.bindingId ?? null, current.personal?.epoch ?? null);
  }

  /** Cut the chain when a chat is revoked, reset or assigned a different identity. */
  unlinkHandoffs(agentId: string, conversationId: string): void {
    this.db.prepare('DELETE FROM handoff_links WHERE agent=? AND conversation=?')
      .run(agentId, this.canonicalConversation(agentId, conversationId));
  }

  /** Return one authenticated predecessor, preserving the original chat even for an intermediate retired root. */
  handoffSource(sessionId: string, expectedRuntime?: MainAgentRuntime): {
    sessionId: string; agentId: string; ownerId: string; conversationId: string; runtime: MainAgentRuntime;
    personal?: { bindingId: string; epoch: number };
  } | undefined {
    const row = this.db.prepare(`SELECT h.* FROM handoff_links h
      JOIN sessions old ON old.session_id=h.old_session AND old.agent_id=h.agent
      JOIN sessions dest ON dest.session_id=h.new_session AND dest.agent_id=h.agent
      WHERE h.new_session=? AND h.owner=? AND h.operation_id<>'' AND h.from_runtime<>h.to_runtime
        AND old.conversation_id='history:'||h.old_session
        AND dest.conversation_id IN (h.conversation,'history:'||h.new_session)
        AND json_extract(old.binding,'$.sessionId')=old.session_id AND json_extract(dest.binding,'$.sessionId')=dest.session_id
        AND json_extract(old.binding,'$.conversationId')=old.conversation_id AND json_extract(dest.binding,'$.conversationId')=dest.conversation_id
        AND json_extract(old.binding,'$.agentId')=h.agent AND json_extract(dest.binding,'$.agentId')=h.agent
        AND json_extract(old.binding,'$.ownerId')=h.owner AND json_extract(dest.binding,'$.ownerId')=h.owner`)
      .get(sessionId, this.ownerId) as {
        agent: string; old_session: string; conversation: string; owner: string; from_runtime: string; to_runtime: string;
        pa_binding_id: string|null; pa_binding_epoch: number|null;
      } | undefined;
    if (!row || !isMainAgentRuntime(row.from_runtime) || !isMainAgentRuntime(row.to_runtime) ||
        (expectedRuntime && row.to_runtime !== expectedRuntime)) return;
    const { pa_binding_id: bindingId, pa_binding_epoch: epoch } = row;
    if (bindingId === null ? epoch !== null : !bindingId || !epoch || !Number.isSafeInteger(epoch) || epoch < 1) return;
    return {
      sessionId: row.old_session, agentId: row.agent, ownerId: row.owner, conversationId: row.conversation, runtime: row.from_runtime,
      ...(bindingId && epoch ? { personal: { bindingId, epoch } } : {}),
    };
  }

  /** Retire and replace the complete frozen set atomically. Only an explicit engine switch creates ancestry. */
  rotateAgentSessions(
    agentId: string,
    revision: string,
    rotation: (() => string) | { switch: RuntimeSwitch; current: AgentConfiguration } = randomUUID,
  ): Array<{ conversationId: string; oldBinding: SessionBinding; newBinding: SessionBinding; retiredResetSessionIds: string[] }> {
    return writeTransaction(this.db, () => {
      const plan = typeof rotation === 'function' ? undefined : rotation.switch;
      const current = typeof rotation === 'function' ? undefined : rotation.current;
      const replay = plan && current && this.checkRuntimeSwitch(plan, current, plan.operationId) === 'rotated';
      if (plan && plan.agentId !== agentId) throw new Error('Runtime switch belongs to another Agent');
      const identity = plan?.personal;
      const trusted = plan && current && this.matchesSwitchIdentity(plan, current);
      const entries = typeof rotation === 'function'
        ? this.activeBindings(agentId).map(({sessionId, conversationId}) => ({ oldSessionId: sessionId, newSessionId: rotation(), conversationId, retiredResetSessionIds: undefined as string[] | undefined }))
        : rotation.switch.bindings;
      return entries.map(({oldSessionId, newSessionId, conversationId, retiredResetSessionIds: frozenResetIds}) => {
        const stored = this.bindingForSession(oldSessionId);
        const retired = `history:${oldSessionId}`;
        if (!stored || stored.agentId !== agentId || stored.ownerId !== this.ownerId || stored.sessionId !== oldSessionId ||
            stored.conversationId !== (replay ? retired : conversationId)) throw new Error('Runtime switch source changed');
        const oldBinding = { ...stored, conversationId };
        const newBinding = { ...oldBinding, sessionId: newSessionId, revision };
        const retiredResetSessionIds: string[] = [];
        if (replay) {
          const actual = this.bindingForSession(newSessionId)!;
          const link = this.db.prepare('SELECT * FROM handoff_links WHERE new_session=?').get(newSessionId);
          if ((actual.revision !== revision && actual.revision !== plan.toRevision) || actual.cwd !== oldBinding.cwd || (trusted && !link) ||
              (link && (link.old_session !== oldSessionId || link.agent !== agentId || link.owner !== oldBinding.ownerId ||
                link.conversation !== conversationId || link.operation_id !== plan.operationId ||
                link.from_runtime !== plan.fromRuntime || link.to_runtime !== plan.toRuntime ||
                link.pa_binding_id !== (identity?.bindingId ?? null) || link.pa_binding_epoch !== (identity?.epoch ?? null))))
            throw new Error('Runtime switch destination changed');
          newBinding.revision = actual.revision;
          if (frozenResetIds?.length) retiredResetSessionIds.push(...frozenResetIds);
        } else {
          this.db.prepare('UPDATE sessions SET conversation_id=?,binding=? WHERE session_id=?')
            .run(retired, JSON.stringify({ ...oldBinding, conversationId: retired }), oldSessionId);
          // Also retire `/new`-reset sessions that still retained this conversationId for old-engine schedules.
          const resetIds = Array.from(new Set([...(frozenResetIds ?? []), ...this.retainedResetSessionIds(agentId, conversationId)]));
          for (const resetSessionId of resetIds) {
            const resetBinding = this.bindingForSession(resetSessionId);
            if (!resetBinding || resetBinding.agentId !== agentId) continue;
            const retiredReset: SessionBinding = {
              ...resetBinding,
              conversationId: `history:${resetBinding.sessionId}`,
            };
            this.db.prepare('UPDATE sessions SET binding=? WHERE session_id=?').run(
              JSON.stringify(retiredReset),
              resetBinding.sessionId,
            );
            retiredResetSessionIds.push(resetBinding.sessionId);
          }
          this.db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(newSessionId, agentId, conversationId, JSON.stringify(newBinding));
          // This ID has no native history. A hot DSH host learns it only on
          // first ensure, which marks it writable before accepting any work.
          this.confirmColdSession(newSessionId, undefined);
          this.db.prepare('UPDATE canonical_sessions SET session_id=? WHERE agent_id=? AND session_id=?')
            .run(newSessionId, agentId, oldSessionId);
          const rotatedAt = new Date().toISOString();
          this.db.prepare('UPDATE task_managed_schedules SET session_id=?,updated_at=? WHERE agent_id=? AND session_id=?')
            .run(newSessionId, rotatedAt, agentId, oldSessionId);
          for (const resetSessionId of retiredResetSessionIds) {
            this.db.prepare('UPDATE task_managed_schedules SET session_id=?,updated_at=? WHERE agent_id=? AND session_id=?')
              .run(newSessionId, rotatedAt, agentId, resetSessionId);
          }
          if (plan && trusted) {
            this.db.prepare('INSERT INTO handoff_links VALUES(?,?,?,?,?,?,?,?,?,?)').run(
              newSessionId, oldSessionId, agentId, conversationId, plan.fromRuntime, plan.toRuntime, plan.operationId,
              oldBinding.ownerId, identity?.bindingId ?? null, identity?.epoch ?? null);
          }
        }
        if (!trusted) this.unlinkHandoffs(agentId, conversationId);
        return { conversationId, oldBinding, newBinding, retiredResetSessionIds };
      });
    });
  }


  /** Park the original without starting its session. Only live messages carry a deadline. */
  /** Look up a task-managed schedule registration by its native schedule ID. */
  managedScheduleById(agentId: string, scheduleId: string): TaskManagedScheduleRow | undefined {
    const row = this.db.prepare(
      `SELECT schedule_id AS scheduleId, agent_id AS agentId, session_id AS sessionId,
              conversation_id AS conversationId, graph_id AS graphId, node_id AS nodeId,
              created_at AS createdAt, updated_at AS updatedAt
       FROM task_managed_schedules WHERE agent_id=? AND schedule_id=?`,
    ).get(agentId, scheduleId) as TaskManagedScheduleRow | undefined;
    return row;
  }

  /** Look up a task-managed schedule registration by its owning task graph node. */
  managedScheduleForTask(agentId: string, graphId: string, nodeId: string): TaskManagedScheduleRow | undefined {
    const row = this.db.prepare(
      `SELECT schedule_id AS scheduleId, agent_id AS agentId, session_id AS sessionId,
              conversation_id AS conversationId, graph_id AS graphId, node_id AS nodeId,
              created_at AS createdAt, updated_at AS updatedAt
       FROM task_managed_schedules WHERE agent_id=? AND graph_id=? AND node_id=?`,
    ).get(agentId, graphId, nodeId) as TaskManagedScheduleRow | undefined;
    return row;
  }

  /** List all task-managed schedules owned by one Agent on this node. */
  listManagedSchedules(agentId: string): TaskManagedScheduleRow[] {
    return this.db.prepare(
      `SELECT schedule_id AS scheduleId, agent_id AS agentId, session_id AS sessionId,
              conversation_id AS conversationId, graph_id AS graphId, node_id AS nodeId,
              created_at AS createdAt, updated_at AS updatedAt
       FROM task_managed_schedules WHERE agent_id=? ORDER BY created_at ASC`,
    ).all(agentId) as unknown as TaskManagedScheduleRow[];
  }

  /** Persist or update the authoritative ownership row for one task-managed schedule. */
  saveManagedSchedule(row: TaskManagedScheduleRow): void {
    writeTransaction(this.db, () => {
      this.db.prepare('DELETE FROM task_managed_schedules WHERE agent_id=? AND graph_id=? AND node_id=? AND schedule_id!=?')
        .run(row.agentId, row.graphId, row.nodeId, row.scheduleId);
      this.db.prepare(
        `INSERT INTO task_managed_schedules(schedule_id, agent_id, session_id, conversation_id, graph_id, node_id, created_at, updated_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(schedule_id) DO UPDATE SET
           session_id=excluded.session_id,
           conversation_id=excluded.conversation_id,
           graph_id=excluded.graph_id,
           node_id=excluded.node_id,
           updated_at=excluded.updated_at`,
      ).run(row.scheduleId, row.agentId, row.sessionId, row.conversationId, row.graphId, row.nodeId, row.createdAt, row.updatedAt);
    });
  }

  /** Remove one task-managed schedule registration by schedule ID. */
  deleteManagedSchedule(agentId: string, scheduleId: string): boolean {
    return Number(
      this.db.prepare('DELETE FROM task_managed_schedules WHERE agent_id=? AND schedule_id=?').run(agentId, scheduleId).changes,
    ) > 0;
  }

  /** Remove one task-managed schedule registration by graph/node identity. */
  deleteManagedScheduleForTask(agentId: string, graphId: string, nodeId: string): TaskManagedScheduleRow | undefined {
    const existing = this.managedScheduleForTask(agentId, graphId, nodeId);
    if (!existing) return undefined;
    this.db.prepare('DELETE FROM task_managed_schedules WHERE agent_id=? AND graph_id=? AND node_id=?')
      .run(agentId, graphId, nodeId);
    return existing;
  }

  /** Rebind persisted task-managed schedule rows when runtime sessions are remapped. */
  rebindManagedSchedules(agentId: string, fromSessionIds: readonly string[], toSessionId: string): number {
    if (!fromSessionIds.length) return 0;
    const nowIso = new Date().toISOString();
    let updated = 0;
    writeTransaction(this.db, () => {
      for (const fromId of fromSessionIds) {
        if (!fromId || fromId === toSessionId) continue;
        updated += Number(
          this.db.prepare('UPDATE task_managed_schedules SET session_id=?,updated_at=? WHERE agent_id=? AND session_id=?')
            .run(toSessionId, nowIso, agentId, fromId).changes,
        );
      }
    });
    return updated;
  }

  /** Rebind all persisted task-managed schedule rows of an agent to match host scheduler rebinding. */
  rebindAgentManagedSchedules(agentId: string, toSessionId: string): number {
    if (!toSessionId) return 0;
    const nowIso = new Date().toISOString();
    return Number(
      this.db.prepare('UPDATE task_managed_schedules SET session_id=?,updated_at=? WHERE agent_id=? AND session_id!=?')
        .run(toSessionId, nowIso, agentId, toSessionId).changes,
    );
  }

  /** Read an idempotent managed-schedule orchestration ledger entry by request_key. */
  managedScheduleOp(agentId: string, requestKey: string): TaskManagedScheduleOpRow | undefined {
    const row = this.db.prepare(
      `SELECT agent_id AS agentId, request_key AS requestKey, state, entries_json AS entriesJson,
              created_at AS createdAt, updated_at AS updatedAt
       FROM task_managed_schedule_ops WHERE agent_id=? AND request_key=?`,
    ).get(agentId, requestKey) as {
      agentId: string;
      requestKey: string;
      state: 'prepared' | 'committed' | 'rolled_back';
      entriesJson: string;
      createdAt: string;
      updatedAt: string;
    } | undefined;
    if (!row) return undefined;
    return {
      agentId: row.agentId,
      requestKey: row.requestKey,
      state: row.state,
      entries: JSON.parse(row.entriesJson) as TaskManagedScheduleOpEntry[],
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  /** Persist or update an idempotent managed-schedule orchestration ledger entry. */
  saveManagedScheduleOp(op: TaskManagedScheduleOpRow): void {
    this.db.prepare(
      `INSERT INTO task_managed_schedule_ops(agent_id, request_key, state, entries_json, created_at, updated_at)
       VALUES(?, ?, ?, ?, ?, ?)
       ON CONFLICT(agent_id, request_key) DO UPDATE SET
         state=excluded.state,
         entries_json=excluded.entries_json,
         updated_at=excluded.updated_at`,
    ).run(op.agentId, op.requestKey, op.state, JSON.stringify(op.entries), op.createdAt, op.updatedAt);
  }

  /** List all unresolved prepared managed-schedule ledger entries for crash recovery. */
  listPreparedManagedScheduleOps(agentId: string): TaskManagedScheduleOpRow[] {
    const rows = this.db.prepare(
      `SELECT agent_id AS agentId, request_key AS requestKey, state, entries_json AS entriesJson,
              created_at AS createdAt, updated_at AS updatedAt
       FROM task_managed_schedule_ops WHERE agent_id=? AND state='prepared' ORDER BY created_at ASC`,
    ).all(agentId) as unknown as Array<{
      agentId: string;
      requestKey: string;
      state: 'prepared';
      entriesJson: string;
      createdAt: string;
      updatedAt: string;
    }>;
    return rows.map(row => ({
      agentId: row.agentId,
      requestKey: row.requestKey,
      state: row.state,
      entries: JSON.parse(row.entriesJson) as TaskManagedScheduleOpEntry[],
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }));
  }

  bufferGroup(input: RelayInput, dueAt: number | null = null): void {
    input = this.admitInput(input);
    const id = `${input.agent_id}:${input.message.id}`;
    const conversationId = this.canonicalConversation(input.agent_id, input.conversation_id);
    this.db.prepare(`INSERT INTO group_background(input_id,agent_id,conversation_id,payload,due_at)
      SELECT ?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM inputs WHERE input_id=?)
      ON CONFLICT(input_id) DO UPDATE SET due_at=excluded.due_at,payload=excluded.payload
      WHERE group_background.cancelled=0 AND group_background.due_at IS NULL AND excluded.due_at IS NOT NULL`)
      .run(id, input.agent_id, conversationId, JSON.stringify(input), dueAt, id);
  }
  /** Earliest live deadlines, including chats with no session yet. */
  groupDeadlines(agentId: string, conversationId?: string) {
    return this.db.prepare(`SELECT conversation_id AS conversationId,min(due_at) AS dueAt FROM group_background
      WHERE cancelled=0 AND agent_id=? AND due_at IS NOT NULL ${conversationId === undefined ? '' : 'AND conversation_id=?'} GROUP BY conversation_id`).all(agentId,...(conversationId === undefined ? [] : [conversationId])) as {conversationId:string;dueAt:number}[];
  }
  /** Freeze the trigger and its parked originals to one recoverable native input. */
  takeGroup(binding: SessionBinding, trigger?: RelayInput): void {
    this.assertNotSwitching(binding.agentId);
    writeTransaction(this.db, () => {
      const idOf = (input: RelayInput) => `${input.agent_id}:${input.message.id}`;
      const duplicate = trigger && (this.db.prepare('SELECT 1 FROM inputs WHERE input_id=?').get(idOf(trigger)) ||
        this.db.prepare('SELECT 1 FROM group_background WHERE input_id=? AND cancelled=1').get(idOf(trigger)));
      if (!duplicate) {
        const rows = this.db.prepare(`SELECT payload,due_at FROM group_background WHERE agent_id=? AND conversation_id=? AND cancelled=0 ORDER BY rowid`)
          .all(binding.agentId, binding.conversationId) as {payload:string;due_at:number|null}[];
        const members = rows.map(row => ({input:JSON.parse(row.payload) as RelayInput, live:row.due_at !== null, dueAt:row.due_at}));
        let carrier = trigger;
        if (!carrier) {
          let latest = -Infinity;
          for (const {input,live} of members) {
            const sent = sourceInstant(input) ?? -Infinity;
            if (live && sent >= latest) { latest = sent; carrier = input; }
          }
        }
        if (carrier) {
          const nativeId = idOf(carrier);
          for (const {input,dueAt} of members) {
            if (idOf(input) === nativeId) continue;
            this.receive(binding.sessionId, {...input, metadata:{...input.metadata, context_only:true, parked_due_at:dueAt}}, nativeId);
          }
          this.receive(binding.sessionId, {...carrier, metadata:{...carrier.metadata, chat_batch:trigger ? 'high' : 'deadline'}}, nativeId);
          this.db.prepare('DELETE FROM group_background WHERE agent_id=? AND conversation_id=? AND cancelled=0').run(binding.agentId, binding.conversationId);
        }
      }
    });
  }

  /** Retain the transport identity of a skipped message across retries and scope widening. */
  skipChat(input:RelayInput):void {
    this.db.prepare('UPDATE input_lifecycles SET scope_cancelled=1 WHERE agent_id=? AND message_id=?').run(input.agent_id,input.message.id);
  }
  skippedChat(input:RelayInput):boolean {
    return !!this.db.prepare('SELECT 1 FROM input_lifecycles WHERE agent_id=? AND message_id=? AND scope_cancelled=1').get(input.agent_id,input.message.id);
  }
  /** Clear stale `owner_internal` metadata on parked/unresolved inputs when an external member joins a group. */
  markConversationExternal(agentId:string, conversationId:string):void {
    const canonical = this.canonicalConversation(agentId, conversationId);
    const parked = this.db.prepare('SELECT input_id,payload FROM group_background WHERE agent_id=? AND conversation_id=? AND cancelled=0')
      .all(agentId, canonical) as {input_id:string;payload:string}[];
    for (const row of parked) {
      const parsed = JSON.parse(row.payload) as RelayInput;
      if (parsed.metadata?.owner_internal === true) {
        parsed.metadata.owner_internal = false;
        this.db.prepare('UPDATE group_background SET payload=? WHERE input_id=?').run(JSON.stringify(parsed), row.input_id);
      }
    }
    const inputs = this.db.prepare(`SELECT i.input_id,i.payload FROM inputs i JOIN sessions s USING(session_id)
      WHERE s.agent_id=? AND i.evidence_final=0 AND json_extract(i.payload,'$.conversation_id') IN (?,?)`)
      .all(agentId, conversationId, canonical) as {input_id:string;payload:string}[];
    for (const row of inputs) {
      const parsed = JSON.parse(row.payload) as RelayInput;
      if (parsed.metadata?.owner_internal === true) {
        parsed.metadata.owner_internal = false;
        this.db.prepare('UPDATE inputs SET payload=? WHERE input_id=?').run(JSON.stringify(parsed), row.input_id);
      }
    }
  }

  /** Block local submission while the runtime determines which requests have reached a provider. */
  restrictChat(agentId: string, blocked: (input: RelayInput) => boolean) {
    const parked = this.db.prepare('SELECT input_id,payload FROM group_background WHERE agent_id=? AND cancelled=0')
      .all(agentId) as {input_id:string;payload:string}[];
    for (const row of parked) {
      const input = JSON.parse(row.payload) as RelayInput;
      if (!blocked(input)) continue;
      this.skipChat(input);
      this.db.prepare('UPDATE group_background SET cancelled=1 WHERE input_id=?').run(row.input_id);
    }
    const rows = this.db.prepare(`SELECT i.input_id,i.session_id,coalesce(i.native_input_id,i.input_id) AS native_id,i.payload FROM inputs i
      JOIN sessions s USING(session_id) WHERE s.agent_id=? AND i.evidence_final=0`).all(agentId) as {input_id:string;session_id:string;native_id:string;payload:string}[];
    const keys = new Map<string,{sessionId:string;inputId:string}>();
    for (const row of rows) {
      const original = JSON.parse(row.payload) as RelayInput;
      if (!blocked(original)) continue;
      this.skipChat(original);
      this.db.prepare('UPDATE inputs SET scope_blocked=1 WHERE input_id=?').run(row.input_id);
      keys.set(row.native_id,{sessionId:row.session_id,inputId:row.native_id});
    }
    return [...keys.values()];
  }
  restrictControls(agentId:string, blocked:(input:RelayInput)=>boolean):void {
    for (const control of this.pendingControls(agentId)) {
      if (control.action !== 'task-stop' && blocked(control.input)) {
        this.skipChat(control.input);
        this.saveControl({...control,delivered:true,text:'cancelled_by_scope'});
      }
    }
  }
  /** Close only carriers the runtime actually withdrew (including never-submitted inputs). */
  closeRestricted(sessionId:string, inputId:string):void {
    this.db.prepare(`UPDATE inputs SET turn=NULL,terminal='{"kind":"cancelled_by_scope"}',evidence_final=1
      WHERE session_id=? AND scope_blocked=1 AND (native_input_id=? OR input_id=?)`).run(sessionId,inputId,inputId);
  }
  chatBlocked(inputId:string):boolean {
    return !!this.db.prepare('SELECT 1 FROM inputs WHERE input_id=? AND scope_blocked=1').get(inputId);
  }
  /** Split an unsubmitted batch without losing its authorized siblings on restart. */
  withholdTaskInputs(binding:SessionBinding, nativeId:string, items:RelayInput[], retry:boolean, parked:RelayInput[]):void {
    writeTransaction(this.db,()=>{
      for(const item of items) {
        const id=item.agent_id+':'+item.message.id;
        if (retry) {
          this.db.prepare('DELETE FROM inputs WHERE input_id=? AND accepted=0').run(id);
          const due=item.metadata.parked_due_at;
          const passive=item.metadata.context_only && typeof due!=='number';
          this.bufferGroup(item,passive?null:Math.max(Number(due??0),Date.now()+30_000));
        } else {
          this.skipChat(item);
          this.db.prepare("UPDATE inputs SET scope_blocked=1,evidence_final=1,terminal=? WHERE input_id=?").run(JSON.stringify({kind:'cancelled_by_scope'}),id);
        }
      }
      // The failed trigger never earned an immediate wake for its background siblings.
      for(const item of parked) {
        const due=item.metadata.parked_due_at;
        this.db.prepare('DELETE FROM inputs WHERE session_id=? AND native_input_id=? AND input_id=? AND accepted=0')
          .run(binding.sessionId,nativeId,item.agent_id+':'+item.message.id);
        this.bufferGroup(item,typeof due==='number'?due:null);
      }
    });
  }
  /** Terminally settle an unsubmitted trigger input after a pre-submit attachment failure while preserving its parked group siblings. */
  failUnsubmittedInput(binding: SessionBinding, nativeId: string, parked: RelayInput[], reason: string): void {
    writeTransaction(this.db, () => {
      for (const item of parked) {
        const due = item.metadata.parked_due_at;
        const { parked_due_at: _parkedDueAt, ...restMeta } = item.metadata;
        const restored: RelayInput = {
          ...item,
          metadata: typeof due === 'number' ? { ...restMeta, context_only: false } : restMeta,
        };
        this.db
          .prepare('DELETE FROM inputs WHERE session_id=? AND native_input_id=? AND input_id=? AND accepted=0')
          .run(binding.sessionId, nativeId, `${item.agent_id}:${item.message.id}`);
        this.bufferGroup(restored, typeof due === 'number' ? due : null);
      }
      this.db
        .prepare('UPDATE inputs SET terminal=?, evidence_final=1 WHERE session_id=? AND input_id=? AND accepted=0')
        .run(JSON.stringify({ kind: 'failed', reason }), binding.sessionId, nativeId);
    });
  }
  batchInputs(sessionId:string, nativeId:string):RelayInput[] {
    return (this.db.prepare('SELECT payload FROM inputs WHERE session_id=? AND native_input_id=? AND scope_blocked=0 ORDER BY rowid')
      .all(sessionId,nativeId) as {payload:string}[]).map(row=>JSON.parse(row.payload));
  }

  /** Persist before runtime submission; duplicate transport messages share one input. */
  receive(sessionId: string, input: RelayInput, nativeInputId: string | null = null): string {
    input=this.admitInput(input);
    const id = `${input.agent_id}:${input.message.id}`;
    this.db.prepare('INSERT OR IGNORE INTO inputs(input_id,session_id,relay_id,payload,native_input_id) VALUES(?,?,?,?,?)').run(id, sessionId, input.relay_task_id, JSON.stringify(input), nativeInputId);
    return id;
  }
  accepted(inputId: string): void { this.db.prepare('UPDATE inputs SET accepted=1 WHERE input_id=? OR native_input_id=?').run(inputId,inputId); }
  /** Persist lookup evidence atomically with its logical finality.
   *
   * Args:
   *   inputId: Durable runtime input identity.
   *   evidence: Authoritative session.lookup result.
   *   final: Whether logical completion was established; defaults to unresolved.
   */
  inputEvidence(inputId: string, evidence: { accepted: boolean; turn?: number; terminal?: unknown }, final = false): void {
    this.db.prepare('UPDATE inputs SET accepted=?,turn=coalesce(?,turn),terminal=?,evidence_final=? WHERE (input_id=? OR native_input_id=?) AND terminal IS NOT ? AND terminal IS NOT ?').run(
      Number(evidence.accepted), evidence.turn ?? null, evidence.terminal === undefined ? null : JSON.stringify(evidence.terminal), Number(final), inputId, inputId, JSON.stringify({kind:'cancelled_by_disable'}), JSON.stringify({kind:'cancelled_by_scope'}),
    );
  }
  /** Select unresolved input identities without loading completed history payloads.
   *
   * Args:
   *   sessionId: Session whose durable evidence needs reconciliation.
   * Returns:
   *   Input IDs in admission order, including legacy rows not yet verified.
   */
  lookupInputIds(sessionId: string): string[] {
    return (this.db.prepare('SELECT input_id FROM inputs WHERE session_id=? AND evidence_final=0 AND (native_input_id IS NULL OR native_input_id=input_id) ORDER BY rowid').all(sessionId) as { input_id: string }[]).map(row => row.input_id);
  }
  /** Check for group inputs across turns, including those preceding a system wake. */
  hasGroupInput(sessionId: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM inputs WHERE session_id=?
      AND json_extract(payload,'$.metadata.conversation_type')='group' LIMIT 1`).get(sessionId);
  }
  /** Read inputs in admission order.
   *
   * Args:
   *   sessionId: Durable session identity.
   *   turn: Limit to this logical turn, or omit for session-wide recovery.
   */
  inputs(sessionId: string, turn?: number) {
    const query = 'SELECT input_id,payload,accepted,turn,terminal FROM inputs WHERE session_id=?';
    const rows = turn === undefined ? this.db.prepare(query + ' ORDER BY rowid').all(sessionId)
      : this.db.prepare(query + ' AND turn=? ORDER BY rowid').all(sessionId, turn);
    return (rows as InputRow[]).map(decodeInput);
  }

  /** Read the earliest admitted matching source within its original session. */
  inputForIds(sessionId: string, inputIds: string[]) {
    const row=this.db.prepare("SELECT i.input_id,i.payload,i.accepted,i.turn,i.terminal FROM json_each(?) ids CROSS JOIN inputs i ON i.input_id=ids.value WHERE i.session_id=? ORDER BY i.rowid LIMIT 1")
      .get(JSON.stringify(inputIds),sessionId) as InputRow|undefined;
    return row&&decodeInput(row);
  }

  /** Read only unsubmitted inputs in durable admission order. */
  pendingInputs(sessionId: string) {
    return (this.db.prepare("SELECT input_id,payload,accepted,turn,terminal FROM inputs WHERE session_id=? AND accepted=0 AND scope_blocked=0 AND (native_input_id IS NULL OR native_input_id=input_id) AND (terminal IS NULL OR terminal='') ORDER BY rowid")
      .all(sessionId) as InputRow[]).map(decodeInput);
  }
  /** Check one input receipt without decoding unrelated input bodies. */
  inputTerminal(sessionId: string, inputId: string): string | null | undefined {
    return (this.db.prepare('SELECT terminal FROM inputs WHERE session_id=? AND input_id=?').get(sessionId, inputId) as {terminal:string|null}|undefined)?.terminal;
  }
  /** Check whether any single-thread session for `agentIds` has non-terminal inputs or active streaming deliveries without decoding payloads. */
  hasActiveSingleThreadWork(agentIds: readonly string[]): boolean {
    if (agentIds.length === 0) return false;
    return !!this.db
      .prepare(`SELECT 1 FROM sessions s
        WHERE s.agent_id IN (SELECT value FROM json_each(?))
          AND (
            EXISTS(SELECT 1 FROM inputs i WHERE i.session_id = s.session_id AND (i.terminal IS NULL OR i.terminal = ''))
            OR EXISTS(SELECT 1 FROM deliveries d WHERE d.session_id = s.session_id AND d.state = 'sending' AND d.message_id IS NOT NULL)
          )
        LIMIT 1`)
      .get(JSON.stringify(agentIds));
  }
  /** Return the earliest active non-terminal logical turn for `sessionId` without loading historical payloads. */
  activeInputTurn(sessionId: string): number | undefined {
    const row = this.db
      .prepare('SELECT turn FROM inputs WHERE session_id=? AND turn IS NOT NULL AND terminal IS NULL ORDER BY rowid LIMIT 1')
      .get(sessionId) as { turn: number } | undefined;
    return row?.turn;
  }
  /** Read the `metadata.trigger_source` of the most recent input in `sessionId` without loading prior history. */
  latestInputTriggerSource(sessionId: string): string | undefined {
    const row = this.db
      .prepare("SELECT json_extract(payload,'$.metadata.trigger_source') AS src FROM inputs WHERE session_id=? ORDER BY rowid DESC LIMIT 1")
      .get(sessionId) as { src: string | null } | undefined;
    return typeof row?.src === 'string' ? row.src : undefined;
  }
  /** Check whether any non-context-only, non-scope-cancelled input in the same thread arrived after `turn`. */
  hasLaterSubstantiveInput(sessionId: string, turn: number | undefined, threadRoot: string | undefined): boolean {
    const last = turn === undefined
      ? undefined
      : (this.db.prepare('SELECT max(rowid) AS r FROM inputs WHERE session_id=? AND turn=?').get(sessionId, turn) as { r: number | null } | undefined);
    const afterRowid = last?.r ?? 0;
    const rows = this.db
      .prepare('SELECT payload, terminal FROM inputs WHERE session_id=? AND rowid>? ORDER BY rowid')
      .all(sessionId, afterRowid) as { payload: string; terminal: string | null }[];
    return rows.some(row => {
      if (row.terminal?.includes('cancelled_by_scope')) return false;
      const parsed = JSON.parse(row.payload) as RelayInput;
      if (parsed.metadata.context_only) return false;
      const itemRoot = typeof parsed.metadata.thread_root_message_id === 'string' ? parsed.metadata.thread_root_message_id : undefined;
      return itemRoot === threadRoot;
    });
  }

  /** Select admitted turns that can still publish a notice, output, or missing receipt.
   *
   * Args:
   *   sessionId: Session being reconciled after durable observation.
   *   noticeTurns: Logical turns with fallback notices that may need replay.
   */
  deliveryInputs(sessionId: string, noticeTurns: number[]) {
    const rows = this.db.prepare(`
      SELECT i.input_id,i.payload,i.accepted,i.turn,i.terminal FROM inputs i WHERE i.input_id IN (
        SELECT input_id FROM recovery_delivery_inputs WHERE session_id=?
        UNION
        SELECT input_id FROM inputs WHERE session_id=? AND turn IN (SELECT value FROM json_each(?))
      ) ORDER BY i.rowid
    `).all(sessionId, sessionId, JSON.stringify(noticeTurns)) as InputRow[];
    return rows.map(decodeInput);
  }
  inputForTurn(sessionId: string, turn: number) { return this.inputs(sessionId, turn)[0]; }

  /** Checkpoint only events returned by the runtime's persistence-barrier read. */
  recordEvents(sessionId: string, events: RuntimeEvent[]): void {
    writeTransaction(this.db, () => {
      for (const event of events) {
        this.db.prepare('INSERT OR IGNORE INTO runtime_events VALUES(?,?,?)').run(sessionId, event.seq, JSON.stringify(event));
        const messages = event.type === 'agent/inbox/spliced' ? event.data.inserted as RuntimeInput[]
          : event.type === 'user/message' ? [event.data as unknown as RuntimeInput] : [];
        for (const message of messages) this.runtimeInput(sessionId, message, event.type === 'agent/inbox/spliced');
        // A delayed physical attempt end cannot replace a final logical lookup.
        if (event.type === 'turn/end') this.db.prepare('UPDATE inputs SET terminal=? WHERE session_id=? AND turn=? AND evidence_final=0').run(JSON.stringify(event.data.reason), sessionId, Number(event.data.turn));
      }
    });
  }
  /** Native scheduled messages already exist in DSH; never submit them a second time. */
  private runtimeInput(sessionId: string, message: RuntimeInput, inserted: boolean): void {
    const source = message.source;
    // HostScheduler wakes arrive over session.submit; CLI echoes system/schedule while DSH publishes native schedule events.
    const origin =
      source?.kind === 'schedule' || (source?.kind === 'system' && source.channel === 'schedule')
        ? 'schedule'
        : source?.kind === 'nano-system'
          ? source.channel
          : undefined;
    if (!source || (origin !== 'schedule' && origin !== 'heartbeat' && origin !== 'external_event')) return;
    const binding = this.bindingForSession(sessionId)!;
    // Schedule publishes its native insertion before the integration can stamp
    // the same message through public Inbox.replace. Do not bind that transient
    // unversioned representation to epoch 1 after a stop/enable transition.
    if (inserted && origin === 'schedule' && source.lifecycle_revision === undefined && (this.lifecycle.snapshot(binding.agentId)?.revision ?? 1) > 1) return;
    const input: RelayInput = {
      relay_task_id: `runtime:${sessionId}:${message.id}`, idempotency_key: message.id,
      agent_id: binding.agentId, conversation_id: binding.conversationId,lifecycle_revision:source.lifecycle_revision??1,
      metadata: { runtime_input_id: message.id, origin,
        ...(binding.conversationId.startsWith('external:')
          ? {
            external_reply: `runtime:${message.id}`,
            channel: binding.conversationId.startsWith(`external:${binding.agentId}:wechat:`) ? 'wechat' : 'feishu',
          }
          : {}),
      },
      message: { id: message.id, content: message.content.filter(part => part.type === 'text').map(part => part.text ?? '').join(''),
        sender_user_id: binding.agentId, sender_type: 'system', attachments: [] },
    };
    this.db.prepare('INSERT OR IGNORE INTO inputs(input_id,session_id,relay_id,payload,accepted) VALUES(?,?,?,?,1)').run(message.id, sessionId, input.relay_task_id, JSON.stringify(input));
  }
  events(sessionId: string, afterSeq = -1, throughSeq = Number.MAX_SAFE_INTEGER): RuntimeEvent[] {
    return (this.db.prepare('SELECT event FROM runtime_events WHERE session_id=? AND seq>? AND seq<=? ORDER BY seq').all(sessionId,afterSeq,throughSeq) as { event: string }[]).map(row => JSON.parse(row.event) as RuntimeEvent);
  }
  /** Read the durable tool call by its Session and call identity. */
  toolCall(sessionId: string, callId: string): RuntimeEvent | undefined {
    const row = this.db.prepare(`SELECT event FROM runtime_events
      WHERE session_id=? AND json_extract(event,'$.type')='tool/call'
        AND json_extract(event,'$.data.callId')=? ORDER BY seq LIMIT 1`).get(sessionId,callId) as {event:string}|undefined;
    return row ? JSON.parse(row.event) as RuntimeEvent : undefined;
  }
  cursor(sessionId: string): number {
    return (this.db.prepare('SELECT coalesce(max(seq),-1) AS seq FROM runtime_events WHERE session_id=?').get(sessionId) as { seq: number }).seq;
  }

  /**
   * Safely prune old runtime_events for global sessions past checkpoint.replayFrom & tail window,
   * never deleting sessionMaxSeq (preserving cursor()), never touching single_thread sessions,
   * and skipping sessions with unsourced pendingPublications.
   */
  pruneGlobalRuntimeEvents(
    sessionId: string,
    checkpointReplayFrom: number,
    checkpointThroughSeq: number,
    tail = 200,
    hasUnsourcedPendingPublications = false,
  ): number {
    if (hasUnsourcedPendingPublications) return 0;
    const binding = this.db.prepare('SELECT conversation_id FROM sessions WHERE session_id=?').get(sessionId) as { conversation_id: string } | undefined;
    if (!binding || !binding.conversation_id.startsWith('global:')) return 0;
    const maxSeq = this.cursor(sessionId);
    if (maxSeq <= 0) return 0;
    const ceiling = Math.min(checkpointReplayFrom, Math.max(0, checkpointThroughSeq - tail), maxSeq);
    if (ceiling <= 0) return 0;
    const res = this.db.prepare('DELETE FROM runtime_events WHERE session_id=? AND seq<?').run(sessionId, ceiling);
    return Number(res.changes ?? 0);
  }

  prepareDelivery(sessionId: string, turn: number): Delivery {
    const operationId = `nano:${sessionId}:${turn}`;
    this.db.prepare("INSERT OR IGNORE INTO deliveries(operation_id,session_id,turn,state) VALUES(?,?,?,'prepared')").run(operationId, sessionId, turn);
    return this.delivery(sessionId, turn)!;
  }
  delivery(sessionId: string, turn: number): Delivery | undefined {
    return this.db.prepare('SELECT operation_id AS operationId,state,message_id AS messageId,content FROM deliveries WHERE session_id=? AND turn=?').get(sessionId, turn) as Delivery | undefined;
  }
  activeDeliveries(sessionId: string): Delivery[] {
    return this.db.prepare("SELECT operation_id AS operationId,state,message_id AS messageId,content FROM deliveries WHERE session_id=? AND state='sending' AND message_id IS NOT NULL").all(sessionId) as unknown as Delivery[];
  }
  updateDelivery(operationId: string, state: DeliveryState, messageId: string | null, content: string): void {
    this.db.prepare('UPDATE deliveries SET state=?,message_id=?,content=? WHERE operation_id=?').run(state, messageId, content, operationId);
  }
  /** Reproject the turn's process history into its confirmed topic successor after discarding the old row. */
  advanceTopicDelivery(operationId: string, marker: string): void {
    writeTransaction(this.db, () => {
      this.saveCommand(marker,'replaced');
      this.db.prepare('DELETE FROM delivery_events WHERE operation_id=?').run(operationId);
      this.updateDelivery(operationId,'prepared',null,'');
    });
  }
  /** Retire the failed placeholder and reserve a distinct backup bubble atomically. */
  advanceFallbackDelivery(operationId: string, noticeId: string, marker: string): void {
    writeTransaction(this.db, () => {
      this.saveCommand(noticeId, 'delivered'); this.saveCommand(marker, 'converted-to-failure');
      this.updateDelivery(operationId, 'prepared', null, '');
    });
  }
  eventDelivered(operationId: string, seq: number): boolean {
    return !!this.db.prepare('SELECT 1 FROM delivery_events WHERE operation_id=? AND seq=?').get(operationId, seq);
  }
  confirmEvent(operationId: string, seq: number): void {
    this.db.prepare('INSERT OR IGNORE INTO delivery_events VALUES(?,?)').run(operationId, seq);
  }
  receipt(inputId: string): string | undefined {
    return (this.db.prepare('SELECT status FROM input_receipts WHERE input_id=?').get(inputId) as { status: string } | undefined)?.status;
  }
  confirmReceipt(inputId: string, status: string): void {
    this.db.prepare('INSERT INTO input_receipts VALUES(?,?) ON CONFLICT(input_id) DO UPDATE SET status=excluded.status').run(inputId, status);
  }
  close(): void { this.db.close(); }
}
export interface Delivery { operationId: string; state: DeliveryState; messageId: string | null; content: string }
export interface ProactiveStateRecord {
  lastActivitySeq: number;
  lastActivityAt: number;
  lastReviewedSeq: number;
  lastNightlySeq: number;
  lastNightlyCycle: string | null;
}

interface RuntimeInput { id: string; content: { type: string; text?: string }[]; source?: { kind: string; channel?: string; lifecycle_revision?:number } }
