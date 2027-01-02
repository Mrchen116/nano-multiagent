import {taskNoticeFields,taskSignal} from './system-notice.js';
import {computerOwnerText} from './computer-source.js';
import { sourceInstant } from './attention.js';
import { InboxReviews } from './inbox-review.js';
import { sortedJsonAscii } from '@nano/product-contracts/serialization';
import { DatabaseSync } from 'node:sqlite';
import { configureSqliteWalPragmas, reclaimSqliteSpace, writeTransaction } from './sqlite.js';
import type { WorkCheckpoint } from './work-projection.js';
import { createHash, randomUUID } from 'node:crypto';
import { CHAT_BACKGROUND_DELAY_MS, decodeWorkEvent, workRedactedType } from '@nano/product-contracts';
import type { AgentFailureCategory, AgentHealthSummary, WorkReadyCut, WorkDraft, WorkJournalEvent, RelayInput, WorkRedactionManifest, RuntimeEvent } from '@nano/product-contracts';
import { boundWorkEventForStorage } from '@nano/product-contracts/work-payload-bounds';
import { NodeWorkStore, type NodeWorkPruneStats } from './node-work-store.js';
import { formatAttachmentAnnotationForAgent, formatAttachmentAnnotationsBatchForAgent, formatLocalTime, formatStickerForAgent, isRasterImageMime, projectAttachmentAnnotationForAgent, projectChatReplyContext, projectInlineEmojisForAgent, projectStickerForAgent, withInteractionContext, type MessageSticker } from '@nano/product-contracts';
import { joinThreadTarget, splitThreadTarget, type ToolReferences } from './tool-references.js';

interface Entry { seq: number; agent_id: string; target: string; payload: string; attention: number; consumed: number }
interface Source { target: string; parent_target?: string; name: string; unread: number; mentions: number; conversation_type: string;
  latest_message_at: string | null; requires_attention?: boolean; delivery?: string; addressed_to?: 'owner'|'agent'|'both' }
export interface InboxRestriction {sessionId:string; inputId?:string; toolCallId?:string; content?:{type:'text';text:string}[]; retainImageIndices?:number[]}

function inputTarget(input: RelayInput): string {
  const root = typeof input.metadata.thread_root_message_id === 'string' && input.metadata.thread_root_message_id
    ? input.metadata.thread_root_message_id : undefined;
  return joinThreadTarget(input.conversation_id, root);
}

interface Fragment { seq: number; part: number; joined?: true }
interface Snapshot { agent: string; target: string; fragments: Fragment[] }
export const MAX_INBOX_READ_ENTRIES = 20;
export const MAX_INBOX_READ_CHARS = 8_000;
export const MAX_INBOX_READ_IMAGES = 4;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

/** Raised when a persisted journal row cannot be decoded as a valid WorkJournalEvent. */
export class WorkJournalCorruptError extends Error {
  constructor(
    readonly seq: number,
    readonly eventId: string,
    readonly reason: string,
    options?: { cause?: unknown },
  ) {
    super(`work_sync_invalid_journal_event seq=${seq} event_id=${eventId}: ${reason}`, options);
    this.name = 'WorkJournalCorruptError';
  }
}

/** Diagnostic record preserved when a corrupt journal row is quarantined during WorkSync recovery. */
export interface QuarantinedWorkJournalEntry {
  journal_id: string;
  seq: number;
  event_id: string;
  raw_event: string;
  reason: string;
  quarantined_at: string;
}

/** Durable cross-chat inbox; a read does not itself advance consumption. */
export class InboxStore {
  /** Share the local evidence connection only with the PA handoff reader. */
  get handoffDb(): DatabaseSync { return this.db; }
  journalId: string;
  readonly reviews: InboxReviews;
  readonly workStore: NodeWorkStore;
  // A restart must re-confirm the main execution before exposing partial readiness.
  private readonly childOnlyRecovery = new Set<string>();
  private readonly db: DatabaseSync;
  private toolReferences?: ToolReferences;
  private clockNow: () => number;
  private readonly boundPayloads: boolean;
  constructor(path: string, clockNow: () => number = () => Date.now(), options?: { boundPayloads?: boolean }) {
    this.clockNow = clockNow;
    this.boundPayloads = options?.boundPayloads ?? true;
    this.db = new DatabaseSync(path);
    configureSqliteWalPragmas(this.db, { synchronous: 'FULL' });
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS inbox(seq INTEGER PRIMARY KEY,agent_id TEXT,target TEXT,message_id TEXT,payload TEXT,attention INTEGER,consumed INTEGER DEFAULT 0,UNIQUE(agent_id,message_id));
      CREATE INDEX IF NOT EXISTS inbox_topics ON inbox(agent_id,target) WHERE json_extract(payload,'$.metadata.thread_root_message_id') IS NOT NULL;
      CREATE INDEX IF NOT EXISTS inbox_blocking_target ON inbox(agent_id,target) WHERE consumed=0 AND attention=1;
      CREATE TABLE IF NOT EXISTS imported_parts(seq INTEGER,part INTEGER,body TEXT,PRIMARY KEY(seq,part));
      CREATE TABLE IF NOT EXISTS fragments(seq INTEGER,part INTEGER,PRIMARY KEY(seq,part));
      CREATE TABLE IF NOT EXISTS snapshots(id TEXT PRIMARY KEY,data TEXT);
      CREATE TABLE IF NOT EXISTS reads(session_id TEXT,call_id TEXT,fragments TEXT,body TEXT,digest TEXT,PRIMARY KEY(session_id,call_id));
      CREATE TABLE IF NOT EXISTS computer_clipboard_claims(owner TEXT,message TEXT,PRIMARY KEY(owner,message));
      CREATE TABLE IF NOT EXISTS query_reads(session_id TEXT,call_id TEXT,fragments TEXT,digest TEXT,body TEXT,PRIMARY KEY(session_id,call_id));
      CREATE TABLE IF NOT EXISTS wakes(agent_id TEXT PRIMARY KEY,watermark INTEGER);
      CREATE TABLE IF NOT EXISTS inbox_notifications(session_id TEXT,input_id TEXT,agent_id TEXT,seqs TEXT,summary TEXT,delivered INTEGER DEFAULT 0,PRIMARY KEY(session_id,input_id));
      CREATE TABLE IF NOT EXISTS inbox_schedule(ord INTEGER PRIMARY KEY,seq INTEGER UNIQUE NOT NULL,agent_id TEXT NOT NULL,due_at INTEGER NOT NULL,notified INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS inbox_schedule_pending ON inbox_schedule(agent_id,due_at) WHERE notified=0;
      CREATE TABLE IF NOT EXISTS inbox_batch(agent_id TEXT PRIMARY KEY,watermark INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS inbox_checks(session_id TEXT,call_id TEXT,agent_id TEXT,seqs TEXT,body TEXT,PRIMARY KEY(session_id,call_id));
      CREATE TABLE IF NOT EXISTS scope_revisions(agent_id TEXT,session_id TEXT,key TEXT,edit TEXT,coverage TEXT,settled INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(agent_id,session_id,key));
      CREATE TABLE IF NOT EXISTS scope_cancelled(agent_id TEXT,message_id TEXT,PRIMARY KEY(agent_id,message_id));
      CREATE TABLE IF NOT EXISTS journal(seq INTEGER PRIMARY KEY,event_id TEXT UNIQUE,event TEXT,observed_at TEXT);
      CREATE INDEX IF NOT EXISTS journal_root_agent ON journal(json_extract(event,'$.root_agent_id'));
      CREATE TABLE IF NOT EXISTS work_journal_quarantine(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        journal_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        event_id TEXT NOT NULL,
        raw_event TEXT NOT NULL,
        reason TEXT NOT NULL,
        quarantined_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS inbox_deleted_agents(agent_id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS inbox_deleted_sessions(session_id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS work_checkpoints(session_id TEXT PRIMARY KEY,root_session_id TEXT NOT NULL,checkpoint TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS work_checkpoint_roots ON work_checkpoints(root_session_id);
      CREATE TABLE IF NOT EXISTS work_open_events(session_id TEXT NOT NULL,seq INTEGER NOT NULL,event TEXT NOT NULL,PRIMARY KEY(session_id,seq));
      CREATE TABLE IF NOT EXISTS work_waiting_facts(session_id TEXT NOT NULL,seq INTEGER NOT NULL,event_id TEXT NOT NULL,event TEXT NOT NULL,PRIMARY KEY(session_id,seq,event_id));
      CREATE TABLE IF NOT EXISTS work_recovery(root_session_id TEXT PRIMARY KEY,pending INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT);
      CREATE TABLE IF NOT EXISTS read_content(session_id TEXT,call_id TEXT,digest TEXT,PRIMARY KEY(session_id,call_id));
      CREATE TABLE IF NOT EXISTS targets(agent_id TEXT,target TEXT,name TEXT,PRIMARY KEY(agent_id,target));
      CREATE TABLE IF NOT EXISTS ingestions(seq INTEGER PRIMARY KEY,session_id TEXT,turn INTEGER);
      CREATE TABLE IF NOT EXISTS receipts(seq INTEGER PRIMARY KEY,status TEXT);
      CREATE TABLE IF NOT EXISTS relay_receipts(id TEXT PRIMARY KEY,agent_id TEXT,message_id TEXT,input TEXT,status TEXT,confirmed INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS relay_controls(agent_id TEXT,message_id TEXT,input TEXT,done INTEGER DEFAULT 0,PRIMARY KEY(agent_id,message_id));
      CREATE TABLE IF NOT EXISTS publications(id TEXT PRIMARY KEY,target TEXT,body TEXT,state TEXT,result TEXT,agent_id TEXT,source TEXT,updated_at INTEGER);
      CREATE TABLE IF NOT EXISTS inbox_seen_threads(session_id TEXT NOT NULL,target TEXT NOT NULL,PRIMARY KEY(session_id,target));
      CREATE TABLE IF NOT EXISTS agent_health_outbox(agent_id TEXT PRIMARY KEY,payload TEXT NOT NULL,updated_at INTEGER NOT NULL,confirmed INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS inbox_dispatches(seq INTEGER PRIMARY KEY,session_id TEXT NOT NULL,input_id TEXT NOT NULL,relay_id TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS inbox_dispatches_session ON inbox_dispatches(session_id,input_id);
    `);
    const queryReadColumns = (this.db.prepare('PRAGMA table_info(query_reads)').all() as {name:string}[]).map(c => c.name);
    if (!queryReadColumns.includes('body'))
      this.db.exec('ALTER TABLE query_reads ADD COLUMN body TEXT');
    const relayReceiptColumns = (this.db.prepare('PRAGMA table_info(relay_receipts)').all() as {name:string}[]).map(c => c.name);
    if (!relayReceiptColumns.includes('read_pending'))
      this.db.exec('ALTER TABLE relay_receipts ADD COLUMN read_pending INTEGER NOT NULL DEFAULT 0');
    if (!relayReceiptColumns.includes('meta'))
      this.db.exec('ALTER TABLE relay_receipts ADD COLUMN meta TEXT');
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS relay_receipts_message ON relay_receipts(agent_id,message_id);
      CREATE INDEX IF NOT EXISTS relay_receipts_pending ON relay_receipts(confirmed)
        WHERE confirmed>=0 AND (confirmed=0 OR read_pending=1);
    `);
    this.reviews = new InboxReviews(this.db, () => this.clockNow());
    const publicationColumns = (this.db.prepare('PRAGMA table_info(publications)').all() as {name:string}[]).map(column => column.name);
    if (!publicationColumns.includes('agent_id')) this.db.exec('ALTER TABLE publications ADD COLUMN agent_id TEXT');
    if (!publicationColumns.includes('source')) this.db.exec('ALTER TABLE publications ADD COLUMN source TEXT');
    if (!publicationColumns.includes('updated_at')) this.db.exec('ALTER TABLE publications ADD COLUMN updated_at INTEGER');
    const journalColumns = (this.db.prepare('PRAGMA table_info(journal)').all() as {name:string}[]).map(column => column.name);
    if (!journalColumns.includes('observed_at')) {
      this.db.exec('ALTER TABLE journal ADD COLUMN observed_at TEXT');
    }
    const BACKFILL_DONE_KEY = 'journal_observed_at_backfill_v1';
    const BACKFILL_CURSOR_KEY = 'journal_observed_at_backfill_cursor';
    const backfillDone = (this.db.prepare('SELECT value FROM metadata WHERE key=?').get(BACKFILL_DONE_KEY) as { value: string } | undefined)?.value === 'done';
    if (!backfillDone) {
      // Resumable chunked backfill for legacy or previously interrupted databases;
      // skip invalid JSON without throwing and persist progress atomically per chunk
      // so a crash mid-migration never leaves trailing NULL rows deadlocking pruning.
      const BACKFILL_CHUNK_SIZE = 5_000;
      const savedCursor = Number(
        (this.db.prepare('SELECT value FROM metadata WHERE key=?').get(BACKFILL_CURSOR_KEY) as { value: string } | undefined)?.value ?? 0,
      );
      let lastSeq = Number.isSafeInteger(savedCursor) && savedCursor > 0 ? savedCursor : 0;
      const hasPendingNull = Boolean(
        this.db.prepare('SELECT 1 FROM journal WHERE seq>? AND observed_at IS NULL LIMIT 1').get(lastSeq),
      );
      let updatedRows = 0;
      if (hasPendingNull) {
        const nextChunkMax = this.db.prepare(
          'SELECT seq FROM journal WHERE seq>? ORDER BY seq ASC LIMIT 1 OFFSET ?',
        );
        const maxSeqStmt = this.db.prepare('SELECT coalesce(max(seq),0) AS s FROM journal WHERE seq>?');
        const updateRange = this.db.prepare(`UPDATE journal
          SET observed_at = CASE
            WHEN json_valid(event) AND json_type(event, '$.observed_at') = 'text' THEN json_extract(event, '$.observed_at')
            ELSE NULL
          END
          WHERE seq>? AND seq<=? AND observed_at IS NULL`);
        const saveCursor = this.db.prepare(
          'INSERT INTO metadata(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
        );
        for (;;) {
          const boundary = nextChunkMax.get(lastSeq, BACKFILL_CHUNK_SIZE - 1) as { seq: number } | undefined;
          const upperSeq = boundary
            ? boundary.seq
            : Number((maxSeqStmt.get(lastSeq) as { s: number }).s);
          if (upperSeq <= lastSeq) break;
          writeTransaction(this.db, () => {
            const res = updateRange.run(lastSeq, upperSeq);
            updatedRows += Number(res.changes ?? 0);
            saveCursor.run(BACKFILL_CURSOR_KEY, String(upperSeq));
          });
          lastSeq = upperSeq;
          if (!boundary) break;
        }
      }
      writeTransaction(this.db, () => {
        this.db
          .prepare('INSERT INTO metadata(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
          .run(BACKFILL_DONE_KEY, 'done');
        this.db.prepare('DELETE FROM metadata WHERE key=?').run(BACKFILL_CURSOR_KEY);
      });
      if (updatedRows > 0) reclaimSqliteSpace(this.db, { force: true });
    }
    this.db.prepare('INSERT OR IGNORE INTO metadata VALUES(?,?)').run('journal', randomUUID());
    this.journalId = (this.db.prepare('SELECT value FROM metadata WHERE key=?').get('journal') as { value: string }).value;
    this.workStore = new NodeWorkStore(this.db, () => this.clockNow());
  }
  /** Switch the clock used by Inbox scheduling and review backoff queries. */
  useClock(clockNow: () => number): void {
    this.clockNow = clockNow;
    this.reviews.useClock(clockNow);
  }
  /** Current wall-clock timestamp in UTC milliseconds from the configured Inbox clock. */
  now(): number {
    return this.clockNow();
  }
  /** Read immutable admission data before deciding whether a transport duplicate is current. */
  input(agentId:string,messageId:string):RelayInput|undefined {
    const row=this.db.prepare('SELECT payload FROM inbox WHERE agent_id=? AND message_id=?').get(agentId,messageId) as {payload:string}|undefined;
    return row?JSON.parse(row.payload) as RelayInput:undefined;
  }
  skipped(input:RelayInput):boolean {
    return !!this.db.prepare('SELECT 1 FROM scope_cancelled WHERE agent_id=? AND message_id=?').get(input.agent_id,input.message.id);
  }
  /** Clear stale `owner_internal` snapshot metadata on unconsumed entries when an external member joins a group. */
  markConversationExternal(agent:string,conversationId:string):void {
    const base=splitThreadTarget(conversationId).base;
    const rows=this.db.prepare('SELECT seq,payload FROM inbox WHERE agent_id=? AND consumed=0 AND (target=? OR target LIKE ?)').all(agent,base,`${base}:%`) as {seq:number;payload:string}[];
    const update=this.db.prepare('UPDATE inbox SET payload=? WHERE seq=?');
    for(const row of rows) {
      const parsed=JSON.parse(row.payload) as RelayInput;
      if(parsed.metadata?.owner_internal===true) {
        parsed.metadata.owner_internal=false;
        update.run(JSON.stringify(parsed),row.seq);
      }
    }
  }
  /** Complete a scope-filtered relay without creating an Inbox item or a delivery badge. */
  skip(input:RelayInput):void {
    this.db.prepare('INSERT OR IGNORE INTO scope_cancelled VALUES(?,?)').run(input.agent_id,input.message.id);
    this.db.prepare('UPDATE inbox SET consumed=1,review_event_delivered=1,review_retry_after=NULL WHERE agent_id=? AND message_id=?').run(input.agent_id,input.message.id);
    this.finishControl(input);
    if(!input.metadata.pa_observation) {
      const prior=this.db.prepare('SELECT status FROM relay_receipts WHERE agent_id=? AND message_id=? LIMIT 1').get(input.agent_id,input.message.id);
      this.settleRelay(input,String(prior?.status??'skipped'));
    }
  }
  releaseBatch(agent:string,watermark:number):void {
    this.db.prepare('DELETE FROM inbox_batch WHERE agent_id=? AND watermark=?').run(agent,watermark);
  }
  /** Keep the exact source membership of an Inbox check until native request admission. */
  saveCheck(agent:string,session:string,call:string,body:Record<string,unknown>):void {
    this.db.prepare('INSERT OR REPLACE INTO inbox_checks VALUES(?,?,?,?,?)')
      .run(session,call,agent,JSON.stringify(this.entries(agent).map(row=>row.seq)),JSON.stringify(body));
  }

  /** Retire excluded rows and prepare durable native edits for unsent notices and tool results.
   *
   * Args:
   *   allowed: Current owner-only routing decision for an original message.
   *   render: Model-facing rendering using this Agent's stable conversation references.
   * Returns:
   *   Idempotent edits. The native runtime owns the final already-sent boundary.
   */
  restrict(agent:string,allowed:(input:RelayInput)=>boolean,personal:boolean,timezone:string|undefined,
    render:(snapshot:ReturnType<InboxStore['check']>,notice:boolean)=>string):InboxRestriction[] {
    writeTransaction(this.db, () => {
      const rows=this.db.prepare('SELECT * FROM inbox WHERE agent_id=?').all(agent) as unknown as Entry[];
      const keep=new Map<number,Entry>();
      for(const row of rows) {
        const input=JSON.parse(row.payload) as RelayInput;
        // The minimal access-loss control must survive removal of the chat it revokes.
        const notice=input.message.system_notice;
        const withdrawal=input.metadata.task_context && input.message.sender_type==='system'
          && notice?.kind==='task_graph' && Array.isArray(notice.change_kinds) && notice.change_kinds.includes('access_revoked');
        if(withdrawal || allowed(input)){keep.set(row.seq,row);continue;}
        this.db.prepare('INSERT OR IGNORE INTO scope_cancelled VALUES(?,?)').run(agent,input.message.id);
        this.db.prepare(`UPDATE inbox SET consumed=1,review_event_delivered=1,review_retry_after=NULL,
          review_state=CASE WHEN review_state IN ('pending','reviewing') THEN 'rejected' ELSE review_state END,
          review_error_code=CASE WHEN review_state IN ('pending','reviewing') THEN 'collaboration_scope_restricted' ELSE review_error_code END,
          review_reason=CASE WHEN review_state IN ('pending','reviewing') THEN 'Retired by collaboration scope' ELSE review_reason END
          WHERE seq=?`).run(row.seq);
        this.finishControl(input);
      }
      const save=(key:string,edit:InboxRestriction,coverage:unknown)=>this.db.prepare(
        'INSERT OR IGNORE INTO scope_revisions(agent_id,session_id,key,edit,coverage) VALUES(?,?,?,?,?)')
        .run(agent,edit.sessionId,key,JSON.stringify(edit),JSON.stringify(coverage));
      for(const notice of [true,false]) {
        const table=notice?'inbox_notifications':'inbox_checks', id=notice?'input_id':'call_id';
        const snapshots=this.db.prepare(`SELECT session_id,${id} id,seqs FROM ${table} WHERE agent_id=?`).all(agent) as {session_id:string;id:string;seqs:string}[];
        for(const item of snapshots) {
          const seqs=JSON.parse(item.seqs) as number[];
          const visible=seqs.flatMap(seq=>keep.has(seq)?[keep.get(seq)!]:[]);
          if(visible.length===seqs.length)continue;
          const text=render(this.check(agent,personal,timezone,visible),notice);
          const edit:InboxRestriction={sessionId:item.session_id,...(notice?{inputId:item.id}:{toolCallId:item.id}),
            ...(visible.length?{content:[{type:'text',text}]}:{})};
          save((notice?'input:':'tool:')+item.id,edit,visible.map(row=>row.seq));
        }
      }
      const pages=this.db.prepare(`SELECT * FROM reads WHERE EXISTS(SELECT 1 FROM json_each(reads.fragments) part
        JOIN inbox i ON i.seq=json_extract(part.value,'$.seq') WHERE i.agent_id=?)`).all(agent) as unknown as {session_id:string;call_id:string;fragments:string;body:string}[];
      for(const page of pages) {
        const original=JSON.parse(page.fragments) as Fragment[];
        const fragments=original.filter(fragment=>keep.has(fragment.seq));
        if(fragments.length===original.length)continue;
        const body=JSON.parse(page.body) as {messages:{content:{content_type?:string}[]}[];next_cursor?:string};
        // Reads keep all delivery fragments. Scope edits address one projected message at a time.
        const messageSources=original.filter(fragment=>!fragment.joined);
        let imageIndex=0;
        const retainImageIndices:number[]=[];
        for(const [index,message] of body.messages.entries())for(const part of message.content) {
          if(!isRasterImageMime(part.content_type))continue;
          if(keep.has(messageSources[index]!.seq))retainImageIndices.push(imageIndex);
          imageIndex++;
        }
        const visible=fragments.length?{...body,messages:body.messages.filter((_,index)=>keep.has(messageSources[index]!.seq))}:{messages:[]};
        const text=JSON.stringify(visible);
        save('tool:'+page.call_id,{sessionId:page.session_id,toolCallId:page.call_id,...(fragments.length?{content:[{type:'text',text}]}:{}),
          ...(retainImageIndices.length?{retainImageIndices}:{})},fragments);
      }
      this.db.prepare(`DELETE FROM query_reads WHERE EXISTS(SELECT 1 FROM json_each(query_reads.fragments) part
        JOIN inbox i ON i.seq=json_extract(part.value,'$.seq')
        JOIN scope_cancelled c ON c.agent_id=i.agent_id AND c.message_id=i.message_id
        WHERE i.agent_id=?)`).run(agent);
    });
    return this.db.prepare('SELECT edit FROM scope_revisions WHERE agent_id=?').all(agent).map(row=>JSON.parse(String(row.edit)) as InboxRestriction);
  }
  /** Reconcile native scope edits with receipt coverage after the provider handoff is known. */
  confirmRestricted(agent:string,withdrawn:readonly {sessionId:string;inputId?:string;toolCallId?:string}[]):void {
    writeTransaction(this.db, () => {
      for(const {sessionId,inputId,toolCallId} of withdrawn) {
        const key=inputId?'input:'+inputId:'tool:'+toolCallId;
        const row=this.db.prepare('SELECT edit,coverage FROM scope_revisions WHERE agent_id=? AND session_id=? AND key=? AND settled=0')
          .get(agent,sessionId,key) as {edit:string;coverage:string}|undefined;
        if(!row)continue;
        const edit=JSON.parse(row.edit) as InboxRestriction;
        const text=edit.content?.[0]?.text;
        if(inputId)this.db.prepare('UPDATE inbox_notifications SET seqs=?,summary=? WHERE session_id=? AND input_id=?')
          .run(row.coverage,text??'',sessionId,inputId);
        else if(toolCallId){
          const body=text??'{"messages":[]}';
          this.db.prepare('UPDATE reads SET fragments=?,body=?,digest=? WHERE session_id=? AND call_id=?')
            .run(row.coverage,body,hash(body),sessionId,toolCallId);
          const prior=this.db.prepare('SELECT digest FROM read_content WHERE session_id=? AND call_id=?').get(sessionId,toolCallId);
          if(prior && String(prior.digest).startsWith('[') && edit.retainImageIndices?.length){
            const blocks=JSON.parse(String(prior.digest)) as string[];
            const retained=[hash(JSON.stringify({type:'text',text:body})),...edit.retainImageIndices.map(index=>blocks[index+1])];
            this.db.prepare('UPDATE read_content SET digest=? WHERE session_id=? AND call_id=?').run(JSON.stringify(retained),sessionId,toolCallId);
          }else this.db.prepare('DELETE FROM read_content WHERE session_id=? AND call_id=?').run(sessionId,toolCallId);
        }
      }
      this.db.prepare('UPDATE scope_revisions SET settled=1 WHERE agent_id=?').run(agent);
      // An already handed-off notice or read can acquire its delivery evidence after the setting was saved.
      this.db.prepare(`UPDATE relay_receipts SET status='skipped',confirmed=0
        WHERE agent_id=? AND status='accepted' AND message_id IN
        (SELECT i.message_id FROM inbox i JOIN scope_cancelled c USING(agent_id,message_id) WHERE i.agent_id=?
         AND NOT EXISTS(SELECT 1 FROM inbox_notifications n,json_each(n.seqs) s WHERE n.agent_id=i.agent_id AND s.value=i.seq)
         AND NOT EXISTS(SELECT 1 FROM reads r,json_each(r.fragments) f WHERE json_extract(f.value,'$.seq')=i.seq))`).run(agent,agent);
    });
  }
  private restrictedRead(session:string,call:string):string|undefined {
    const row=this.db.prepare('SELECT edit FROM scope_revisions WHERE session_id=? AND key=?').get(session,'tool:'+call);
    if(row)return (JSON.parse(String(row.edit)) as InboxRestriction).content?.[0]?.text??'{"messages":[]}';
  }
  /** Retire pending execution without deleting raw inbox, journal, receipts or ACK cursors. */
  cancelAgent(agentId: string, sessionIds: string[] = []): void {
    writeTransaction(this.db, () => {
      this.db.prepare('UPDATE inbox SET consumed=1,review_event_delivered=1,review_retry_after=NULL WHERE agent_id=?').run(agentId);
      this.db.prepare('DELETE FROM inbox_dispatches WHERE seq IN (SELECT seq FROM inbox WHERE agent_id=?)').run(agentId);
      this.admitWake(agentId,this.watermark(agentId));
      this.db.prepare('DELETE FROM inbox_batch WHERE agent_id=?').run(agentId);
      this.db.prepare('UPDATE relay_controls SET done=1 WHERE agent_id=?').run(agentId);
      const nowMs = this.clockNow();
      this.db.prepare("UPDATE publications SET state=CASE WHEN state='sending' THEN 'unknown' ELSE 'cancelled_by_disable' END, updated_at=? WHERE agent_id=? AND state IN ('prepared','sending')").run(nowMs, agentId);
      for(const session of sessionIds)this.db.prepare("UPDATE publications SET state=CASE WHEN state='sending' THEN 'unknown' ELSE 'cancelled_by_disable' END, updated_at=? WHERE agent_id IS NULL AND substr(id,1,?)=? AND state IN ('prepared','sending')").run(nowMs, session.length+1,`${session}:`);
    });
  }
  /** Freeze the stopped Agent's journal contribution and return its exact positions. */
  deletionWork(agentId: string): WorkRedactionManifest {
    this.db.prepare('INSERT OR IGNORE INTO inbox_deleted_agents VALUES(?)').run(agentId);
    const entries = this.db.prepare("SELECT seq,event_id FROM journal WHERE json_extract(event,'$.root_agent_id')=? ORDER BY seq").all(agentId) as WorkRedactionManifest['entries'];
    return { journal_id: this.journalId, entries };
  }

  /** Return native Work identities observed before the target journal is redacted. */
  deletionSessionIds(agentId: string): string[] {
    const rows = this.db.prepare(`SELECT json_extract(event,'$.session_id') id FROM journal
      WHERE json_extract(event,'$.root_agent_id')=? AND json_extract(event,'$.type')!=?
      UNION SELECT json_extract(event,'$.payload.child_session_id') id FROM journal
      WHERE json_extract(event,'$.root_agent_id')=? AND json_extract(event,'$.type')='session_linked'
      EXCEPT SELECT json_extract(event,'$.session_id') id FROM journal
      WHERE json_extract(event,'$.root_agent_id')=? AND json_extract(event,'$.type')='worker_state'
        AND json_extract(event,'$.payload.runtime') IS NOT NULL
        AND json_extract(event,'$.payload.runtime') != 'dsh'`)
      .all(agentId, workRedactedType, agentId, agentId);
    const ids = new Set<string>(rows.flatMap(({ id }) => (typeof id === 'string' && id ? [id] : [])));
    for (const id of this.workStore.deletionSessionIds(agentId)) ids.add(id);
    return [...ids];
  }

  /** Remove private Inbox data after the center has recorded every redaction receipt.
   * Args:
   *   agentId: Permanently retired Agent whose journal contribution was frozen.
   *   sessionIds: Proven execution identities owned by this Agent.
   */
  purgeAgent(agentId: string, sessionIds: readonly string[]): void {
    if (!this.deletedAgent(agentId)) throw new Error('Agent journal was not frozen for deletion');
    writeTransaction(this.db, () => {
      // Preserve sequence high water even when the removed rows were the newest input.
      this.db.prepare(`INSERT INTO metadata(key,value) VALUES('inbox_sequence',max(
        coalesce((SELECT max(seq) FROM inbox),0),coalesce((SELECT max(watermark) FROM wakes),0),
        coalesce((SELECT max(ord) FROM inbox_schedule),0),coalesce((SELECT max(watermark) FROM inbox_batch),0)))
        ON CONFLICT(key) DO UPDATE SET value=max(CAST(metadata.value AS INTEGER),CAST(excluded.value AS INTEGER))`).run();
      const ownedRead = `EXISTS(SELECT 1 FROM json_each(reads.fragments) part JOIN inbox i ON i.seq=json_extract(part.value,'$.seq') WHERE i.agent_id=?)`;
      const ownedQueryRead = `EXISTS(SELECT 1 FROM json_each(query_reads.fragments) part JOIN inbox i ON i.seq=json_extract(part.value,'$.seq') WHERE i.agent_id=?)`;
      this.db.prepare(`DELETE FROM read_content WHERE (session_id,call_id) IN (SELECT session_id,call_id FROM reads WHERE ${ownedRead})`).run(agentId);
      this.db.prepare(`DELETE FROM reads WHERE ${ownedRead}`).run(agentId);
      this.db.prepare(`DELETE FROM query_reads WHERE ${ownedQueryRead}`).run(agentId);
      for (const table of ['imported_parts', 'fragments', 'ingestions', 'receipts', 'inbox_dispatches']) {
        this.db.prepare(`DELETE FROM ${table} WHERE seq IN (SELECT seq FROM inbox WHERE agent_id=?)`).run(agentId);
      }
      this.db.prepare("DELETE FROM snapshots WHERE json_extract(data,'$.agent')=?").run(agentId);
      for (const table of ['inbox', 'targets', 'wakes', 'inbox_schedule', 'inbox_batch', 'inbox_checks', 'scope_revisions', 'scope_cancelled', 'inbox_notifications', 'relay_receipts', 'relay_controls', 'publications', 'agent_health_outbox']) {
        this.db.prepare(`DELETE FROM ${table} WHERE agent_id=?`).run(agentId);
      }
      for (const sessionId of sessionIds) {
        this.db.prepare('INSERT OR IGNORE INTO inbox_deleted_sessions VALUES(?)').run(sessionId);
        for (const table of ['reads', 'query_reads', 'read_content', 'ingestions', 'work_waiting_facts', 'inbox_seen_threads']) this.db.prepare(`DELETE FROM ${table} WHERE session_id=?`).run(sessionId);
        this.db.prepare('DELETE FROM work_open_events WHERE session_id IN (SELECT session_id FROM work_checkpoints WHERE session_id=? OR root_session_id=?)').run(sessionId, sessionId);
        this.db.prepare('DELETE FROM work_checkpoints WHERE session_id=? OR root_session_id=?').run(sessionId, sessionId);
        this.db.prepare('DELETE FROM work_recovery WHERE root_session_id=?').run(sessionId);
        this.db.prepare('DELETE FROM publications WHERE agent_id IS NULL AND substr(id,1,?)=?').run(sessionId.length + 1, `${sessionId}:`);
      }
      const redactedObservedAt = new Date(this.clockNow()).toISOString();
      // Preserve observed_at (or stamp current time when missing) so work_redacted rows never deadlock journal pruning.
      this.db.prepare(`UPDATE journal SET event=json_object('seq',seq,'event_id',event_id,'root_agent_id',?,
        'session_id','redacted','type',?,'payload',json('{}')), observed_at=COALESCE(NULLIF(observed_at,''), ?) WHERE json_extract(event,'$.root_agent_id')=?
        AND json_extract(event,'$.type')!=?`).run(agentId, workRedactedType, redactedObservedAt, agentId, workRedactedType);
      this.db.prepare(`DELETE FROM work_journal_quarantine
        WHERE json_valid(raw_event)=1 AND json_extract(raw_event,'$.root_agent_id')=?`).run(agentId);
      this.workStore.purgeAgent(agentId, sessionIds);
    });
  }

  private readonly journalListeners = new Set<(event: WorkJournalEvent) => void>();
  private readonly healthListeners = new Set<(agentId: string, health: AgentHealthSummary) => void>();

  /** Read-only check whether an Agent has been marked permanently deleted in local Inbox state. */
  isDeletedAgent(agentId: string): boolean {
    return this.deletedAgent(agentId);
  }

  /** Subscribe to newly appended WorkJournalEvent rows (notified on next microtask after commit). */
  onJournalAppended(listener: (event: WorkJournalEvent) => void): () => void {
    this.journalListeners.add(listener);
    return () => { this.journalListeners.delete(listener); };
  }

  /** Subscribe to substantive persisted Agent runtime health transitions. */
  onHealthChanged(listener: (agentId: string, health: AgentHealthSummary) => void): () => void {
    this.healthListeners.add(listener);
    return () => { this.healthListeners.delete(listener); };
  }

  private deletedAgent(agentId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM inbox_deleted_agents WHERE agent_id=?').get(agentId);
  }

  private deletedSession(sessionId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM inbox_deleted_sessions WHERE session_id=?').get(sessionId);
  }
  /** Persist an input and its first background deadline together.
   * Args:
   *   now: Node reception time in UTC milliseconds, independent of message time.
   */
  receive(input: RelayInput, attention: boolean, now = this.clockNow(), high = attention): void {
    if (this.deletedAgent(input.agent_id) || this.skipped(input)) return;
    writeTransaction(this.db, () => {
      // Source removal must not reuse an accepted or in-flight notification identity.
      this.db.prepare(`INSERT OR IGNORE INTO inbox(seq,agent_id,target,message_id,payload,attention) VALUES((SELECT max(
        coalesce((SELECT max(seq) FROM inbox),0),coalesce((SELECT max(watermark) FROM wakes),0),
        coalesce((SELECT max(ord) FROM inbox_schedule),0),coalesce((SELECT max(watermark) FROM inbox_batch),0),
        coalesce((SELECT CAST(value AS INTEGER) FROM metadata WHERE key='inbox_sequence'),0))+1),?,?,?,?,?)`)
        .run(input.agent_id, inputTarget(input), input.message.id, JSON.stringify(input), Number(attention));
      this.reviews.initialize(input);
      this.schedule(input, high, now);
    });
  }
  /** Atomically accept an input, its receipt obligation, and any control intent.
   * Args:
   *   input: Authenticated relay envelope from the current node connection.
   *   attention: Whether this already classified input needs a model notification.
   *   control: Keep commands out of the model Inbox and recover them separately.
   */
  acceptRelay(input: RelayInput, attention: boolean, control = false, high = attention): void {
    if (this.deletedAgent(input.agent_id) || this.skipped(input)) return;
    const identity = (value: RelayInput) => sortedJsonAscii({agent:value.agent_id,target:value.conversation_id,message:value.message});
    const coreIdentity = (value: RelayInput) => sortedJsonAscii({
      agent: value.agent_id, target: value.conversation_id, id: value.message.id,
      sender_type: value.message.sender_type, content: value.message.content,
    });
    writeTransaction(this.db, () => {
      const previous = this.db.prepare('SELECT payload FROM inbox WHERE agent_id=? AND message_id=?').get(input.agent_id,input.message.id) as {payload:string}|undefined;
      if (previous) {
        const prevInput = JSON.parse(previous.payload) as RelayInput;
        if (prevInput.metadata.pa_observation === true && !input.metadata.pa_observation) {
          if (coreIdentity(prevInput) !== coreIdentity(input)) throw new Error('Relay input identity conflict');
          const mergedMetadata = prevInput.metadata.personal_unclassified === true
            ? { ...prevInput.metadata, ...input.metadata }
            : { ...input.metadata, ...prevInput.metadata };
          const merged: RelayInput = { ...input, metadata: mergedMetadata };
          delete merged.metadata.pa_observation;
          if (prevInput.metadata.personal_unclassified !== true) delete merged.metadata.personal_unclassified;
          const keepConsumed = prevInput.metadata.personal_unclassified !== true && prevInput.metadata.personal_is_owner !== true;
          this.db.prepare('UPDATE inbox SET target=?,payload=?,consumed=CASE WHEN ? THEN 1 ELSE consumed END WHERE agent_id=? AND message_id=?')
            .run(inputTarget(merged), JSON.stringify(merged), Number(control && !keepConsumed), input.agent_id, input.message.id);
        } else if (!prevInput.metadata.pa_observation && input.metadata.pa_observation === true) {
          if (coreIdentity(prevInput) !== coreIdentity(input)) throw new Error('Relay input identity conflict');
        } else if (identity(prevInput) !== identity(input)) {
          throw new Error('Relay input identity conflict');
        }
      }
      const receipt = this.db.prepare('SELECT input FROM relay_receipts WHERE id=?').get(input.relay_task_id) as {input:string}|undefined;
      if (receipt && identity(JSON.parse(receipt.input)) !== identity(input)) throw new Error('Relay receipt identity conflict');
      if (!previous) {
        this.db.prepare(`INSERT INTO inbox(seq,agent_id,target,message_id,payload,attention,consumed) VALUES((SELECT max(
          coalesce((SELECT max(seq) FROM inbox),0),coalesce((SELECT max(watermark) FROM wakes),0),
          coalesce((SELECT max(ord) FROM inbox_schedule),0),coalesce((SELECT max(watermark) FROM inbox_batch),0),
          coalesce((SELECT CAST(value AS INTEGER) FROM metadata WHERE key='inbox_sequence'),0))+1),?,?,?,?,?,?)`)
          .run(input.agent_id,inputTarget(input),input.message.id,JSON.stringify(input),Number(attention),Number(control));

      }
      this.reviews.initialize(input);
      if(!control)this.schedule(input,high,this.clockNow());
      this.db.prepare(`INSERT OR IGNORE INTO relay_receipts(id,agent_id,message_id,input,status,read_pending) VALUES(?,?,?,?,
        coalesce((SELECT status FROM relay_receipts WHERE agent_id=? AND message_id=? LIMIT 1),'accepted'),
        coalesce((SELECT min(read_pending,1) FROM relay_receipts WHERE agent_id=? AND message_id=? LIMIT 1),0))`)
        .run(input.relay_task_id,input.agent_id,input.message.id,JSON.stringify(input),input.agent_id,input.message.id,input.agent_id,input.message.id);
      // An identical redelivery requests the last durable receipt again.
      this.db.prepare('UPDATE relay_receipts SET confirmed=0 WHERE id=?').run(input.relay_task_id);
      if (control) this.db.prepare('INSERT OR IGNORE INTO relay_controls(agent_id,message_id,input) VALUES(?,?,?)').run(input.agent_id,input.message.id,JSON.stringify(input));
    });
  }
  /**
   * Atomically reset one previously failed Inbox entry for an owner-triggered retry relay.
   *
   * Returns whether a previously classified Inbox row existed (so Personal Agents can preserve
   * their `personal_*` boundary/owner metadata without re-waking unclassified rows).
   */
  admitRetry(
    input: RelayInput,
    attention = true,
    options?: { personal?: boolean },
  ): { hadClassifiedPrior: boolean; duplicate?: boolean } {
    if (this.deletedAgent(input.agent_id) || this.skipped(input)) return { hadClassifiedPrior: false };
    const coreIdentity = (value: RelayInput) => sortedJsonAscii({
      agent: value.agent_id, target: value.conversation_id, id: value.message.id,
      sender_type: value.message.sender_type, content: value.message.content,
    });
    // Re-delivery requests the durable outcome; it cannot reset a newer attempt.
    if (this.db.prepare('UPDATE relay_receipts SET confirmed=0 WHERE id=? AND agent_id=? AND message_id=?')
      .run(input.relay_task_id,input.agent_id,input.message.id).changes) return {hadClassifiedPrior:false, duplicate:true};
    let hadClassifiedPrior = false;
    writeTransaction(this.db, () => {
      const previous = this.db.prepare('SELECT seq, payload FROM inbox WHERE agent_id=? AND message_id=?').get(input.agent_id, input.message.id) as { seq: number; payload: string } | undefined;
      const preservedPersonal: Record<string, unknown> = {};
      if (previous) {
        const prevInput = JSON.parse(previous.payload) as RelayInput;
        if (coreIdentity(prevInput) !== coreIdentity(input)) throw new Error('Relay retry identity conflict');
        const prevMeta = (prevInput.metadata ?? {}) as Record<string, unknown>;
        if (prevMeta.personal_unclassified !== true) {
          for (const [k, v] of Object.entries(prevMeta)) {
            if (k.startsWith('personal_') && v !== undefined) {
              preservedPersonal[k] = v;
            }
          }
          if (Object.keys(preservedPersonal).length > 0) hadClassifiedPrior = true;
        }
      }
      const needsPersonalClassification = Boolean(options?.personal && !hadClassifiedPrior);
      const mergedInput: RelayInput = {
        ...input,
        metadata: {
          ...preservedPersonal,
          ...input.metadata,
          ...(needsPersonalClassification ? { personal_unclassified: true } : {}),
        },
      };
      const effectiveAttention = needsPersonalClassification ? 0 : Number(attention);
      // A fresh seq also prevents a previous read, notice or delayed delivery from
      // referring to a new relay through the same mutable Inbox row.
      const seq = this.nextScheduleId();
      if (previous) {
        const old = previous.seq;
        this.db.prepare('UPDATE inbox SET seq=?,target=?,payload=?,attention=?,consumed=0 WHERE seq=?')
          .run(seq,inputTarget(mergedInput),JSON.stringify(mergedInput),effectiveAttention,old);
        this.db.prepare('UPDATE imported_parts SET seq=? WHERE seq=?').run(seq,old);
        for (const table of ['fragments','ingestions','receipts','inbox_dispatches','inbox_schedule'])
          this.db.prepare(`DELETE FROM ${table} WHERE seq=?`).run(old);
        this.db.prepare("DELETE FROM reads WHERE EXISTS(SELECT 1 FROM json_each(reads.fragments) f WHERE json_extract(f.value,'$.seq')=?)").run(old);
        this.db.prepare("DELETE FROM query_reads WHERE EXISTS(SELECT 1 FROM json_each(query_reads.fragments) f WHERE json_extract(f.value,'$.seq')=?)").run(old);
        this.db.prepare("DELETE FROM snapshots WHERE json_extract(data,'$.agent')=? AND EXISTS(SELECT 1 FROM json_each(json_extract(data,'$.fragments')) f WHERE json_extract(f.value,'$.seq')=?)")
          .run(input.agent_id,old);
      } else {
        this.db.prepare('INSERT INTO inbox(seq,agent_id,target,message_id,payload,attention,consumed) VALUES(?,?,?,?,?,?,0)')
          .run(seq, input.agent_id, inputTarget(mergedInput), input.message.id, JSON.stringify(mergedInput), effectiveAttention);
      }
      // Always initialize/restore review_state so InboxStore.entries() and PA review admission see a valid state.
      this.reviews.initialize(mergedInput);
      if (needsPersonalClassification) {
        this.db.prepare("UPDATE inbox SET review_state='pending' WHERE seq=?").run(seq);
      } else {
        this.db.prepare("UPDATE inbox SET review_state='admitted' WHERE seq=? AND review_state IS NULL").run(seq);
        this.db.prepare('INSERT INTO inbox_schedule(seq,agent_id,ord,due_at,notified) VALUES(?,?,?,?,0)')
          .run(seq, input.agent_id, seq, 0);
      }
      // Insert an isolated relay_receipts row for the retry relay without inheriting prior 'failed' status.
      this.db.prepare('INSERT OR IGNORE INTO relay_receipts(id,agent_id,message_id,input,status,confirmed,read_pending,meta) VALUES(?,?,?,?,?,0,0,NULL)')
        .run(mergedInput.relay_task_id, mergedInput.agent_id, mergedInput.message.id, JSON.stringify(mergedInput), 'accepted');
      this.db.prepare('UPDATE relay_receipts SET confirmed=0 WHERE id=?').run(mergedInput.relay_task_id);
    });
    return { hadClassifiedPrior };
  }
  /** Record only the relay receipt (status='accepted') for a message routed straight to a delegated Worker without creating an unread Inbox row. */
  acceptDelegatedRelay(input: RelayInput): void {
    if (this.deletedAgent(input.agent_id) || this.skipped(input)) return;
    writeTransaction(this.db, () => {
      this.db.prepare(`INSERT OR IGNORE INTO relay_receipts(id,agent_id,message_id,input,status,read_pending) VALUES(?,?,?,?,
        coalesce((SELECT status FROM relay_receipts WHERE agent_id=? AND message_id=? LIMIT 1),'accepted'),
        coalesce((SELECT min(read_pending,1) FROM relay_receipts WHERE agent_id=? AND message_id=? LIMIT 1),0))`)
        .run(input.relay_task_id, input.agent_id, input.message.id, JSON.stringify(input), input.agent_id, input.message.id, input.agent_id, input.message.id);
      this.db.prepare('UPDATE relay_receipts SET confirmed=0 WHERE id=?').run(input.relay_task_id);
    });
  }
  /**
   * Advance delegated-thread relay receipts after the Worker's model genuinely consumed the messages.
   *
   * Advances `accepted -> sent` (`confirmed=0`) and `read_pending: 0 -> 1` (strictly guarding
   * `read_pending = 0` so already-confirmed `read_pending = 2` never regresses).
   *
   * Args:
   *   agentId: Owner Agent ID.
   *   messageIds: Canonical IM message IDs proven consumed by the Worker model.
   */
  markDelegatedDeliveredAndRead(agentId: string, messageIds: readonly string[]): void {
    if (this.deletedAgent(agentId) || !messageIds.length) return;
    const unique = [...new Set(messageIds.filter(id => typeof id === 'string' && id.length > 0))];
    if (!unique.length) return;
    const encoded = JSON.stringify(unique);
    writeTransaction(this.db, () => {
      this.db.prepare(`
        UPDATE relay_receipts
        SET status='sent', confirmed=0
        WHERE agent_id=? AND message_id IN (SELECT value FROM json_each(?))
          AND confirmed>=0 AND status='accepted'
      `).run(agentId, encoded);
      this.db.prepare(`
        UPDATE relay_receipts
        SET read_pending=1
        WHERE agent_id=? AND message_id IN (SELECT value FROM json_each(?))
          AND confirmed>=0 AND status!='skipped'
          AND read_pending=0 AND json_extract(input,'$.metadata.agent_receipt')=1
      `).run(agentId, encoded);
    });
  }
  /** Check whether an Agent currently has any unconsumed Inbox messages for one exact canonical target. */
  hasUnreadTarget(agentId: string, target: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM inbox WHERE agent_id=? AND target=? AND consumed=0 LIMIT 1').get(agentId, target);
  }
  /** Return bounded receipt obligations without depending on runtime availability. */
  pendingRelays(channel?: 'im' | 'feishu', deferred: readonly string[] = []): {input:RelayInput;status:string;meta?:Record<string,unknown>}[] {
    return (this.db.prepare(`
      SELECT input, CASE WHEN confirmed=0 THEN status ELSE 'read' END AS status, meta
      FROM relay_receipts WHERE confirmed>=0 AND (confirmed=0 OR read_pending=1)
        AND (? IS NULL OR (id LIKE 'external:%')=?)
        AND id NOT IN (SELECT value FROM json_each(?))
      ORDER BY confirmed, rowid LIMIT 100
    `).all(channel ?? null, Number(channel === 'feishu'), JSON.stringify(deferred)) as {input:string;status:string;meta:string|null}[])
      .map(row=>({
        input: JSON.parse(row.input) as RelayInput,
        status: row.status,
        ...(row.meta ? { meta: JSON.parse(row.meta) as Record<string, unknown> } : {}),
      }));
  }
  /** Project a raw persisted health outbox payload into the canonical AgentHealthSummary shape. */
  private projectStoredHealth(payload: Record<string, unknown>): AgentHealthSummary {
    if (payload.state !== 'degraded') return { state: 'healthy' };
    const category = typeof payload.failure_category === 'string'
      ? (payload.failure_category as AgentFailureCategory)
      : 'execution_failed';
    return {
      state: 'degraded',
      failure_category: category,
      failed_model: typeof payload.failed_model === 'string' && payload.failed_model.trim() ? payload.failed_model.trim() : null,
      last_failure_at: typeof payload.occurred_at === 'string' && payload.occurred_at.trim() ? payload.occurred_at.trim() : null,
      last_failure_turn_id: typeof payload.turn_id === 'string' && payload.turn_id.trim() ? payload.turn_id.trim() : null,
      detail: typeof payload.detail === 'string' && payload.detail.trim() ? payload.detail.trim() : null,
    };
  }

  /** Read persisted runtime health for one Agent from the single node SSOT, or null if never recorded. */
  readAgentHealth(agentId: string): AgentHealthSummary | null {
    const row = this.db.prepare('SELECT payload FROM agent_health_outbox WHERE agent_id=?').get(agentId) as
      | { payload: string }
      | undefined;
    if (!row) return null;
    try {
      return this.projectStoredHealth(JSON.parse(row.payload) as Record<string, unknown>);
    } catch {
      return null;
    }
  }

  /** Derived predicate: true iff this Agent is persisted as CLI auth/rate-limit degraded and should pause background wakes. */
  isCliPausedDegraded(agentId: string): boolean {
    const health = this.readAgentHealth(agentId);
    return health?.state === 'degraded'
      && (health.failure_category === 'cli_auth_required' || health.failure_category === 'cli_rate_limited');
  }

  /** Persist latest Agent runtime health report for reliable delivery across reconnects.
   *
   * Deduplicates unchanged already-confirmed `healthy -> healthy` writes while preserving
   * one cold-start `null -> healthy` flush and notifying `onHealthChanged` only on substantive transitions.
   */
  saveHealthReport(agentId: string, payload: Record<string, unknown>): { changed: boolean; queued: boolean } {
    if (this.deletedAgent(agentId)) return { changed: false, queued: false };
    const rawOccurredAt = payload.occurred_at;
    const occurredAt = typeof rawOccurredAt === 'string' && !Number.isNaN(Date.parse(rawOccurredAt))
      ? rawOccurredAt
      : typeof rawOccurredAt === 'number' && Number.isFinite(rawOccurredAt)
        ? new Date(rawOccurredAt).toISOString()
        : new Date(this.clockNow()).toISOString();
    const normalizedPayload: Record<string, unknown> = { ...payload, occurred_at: occurredAt };
    const nextSummary = this.projectStoredHealth(normalizedPayload);

    const existingRow = this.db
      .prepare('SELECT payload, confirmed FROM agent_health_outbox WHERE agent_id=?')
      .get(agentId) as { payload: string; confirmed: number } | undefined;
    const previousSummary = existingRow
      ? (() => {
          try {
            return this.projectStoredHealth(JSON.parse(existingRow.payload) as Record<string, unknown>);
          } catch {
            return null;
          }
        })()
      : null;

    if (previousSummary?.state === 'healthy' && existingRow?.confirmed === 1 && nextSummary.state === 'healthy') {
      return { changed: false, queued: false };
    }

    const write = this.db.prepare(`
      INSERT INTO agent_health_outbox(agent_id,payload,updated_at,confirmed) VALUES(?,?,?,0)
      ON CONFLICT(agent_id) DO UPDATE SET payload=excluded.payload,updated_at=max(updated_at+1,excluded.updated_at),confirmed=0
        WHERE coalesce(json_extract(excluded.payload,'$.occurred_at')>=json_extract(agent_health_outbox.payload,'$.occurred_at'),1)
    `).run(agentId, JSON.stringify(normalizedPayload), this.clockNow());

    if (Number(write.changes ?? 0) === 0) {
      return { changed: false, queued: false };
    }

    const substantiveChange = !previousSummary
      ? nextSummary.state === 'degraded'
      : previousSummary.state !== nextSummary.state
        || previousSummary.failure_category !== nextSummary.failure_category
        || previousSummary.failed_model !== nextSummary.failed_model
        || previousSummary.last_failure_turn_id !== nextSummary.last_failure_turn_id
        || previousSummary.detail !== nextSummary.detail;

    if (substantiveChange) {
      for (const listener of this.healthListeners) {
        try {
          listener(agentId, nextSummary);
        } catch {
          // Observer errors must never abort durable health persistence.
        }
      }
    }

    return { changed: substantiveChange, queued: true };
  }
  /** Read unconfirmed Agent health reports queued for IM delivery. */
  pendingHealthReports(): { agent_id: string; payload: Record<string, unknown>; updated_at: number }[] {
    return (this.db.prepare('SELECT agent_id,payload,updated_at FROM agent_health_outbox WHERE confirmed=0 ORDER BY updated_at ASC').all() as {
      agent_id: string; payload: string; updated_at: number;
    }[]).map(row => ({
      agent_id: row.agent_id,
      payload: JSON.parse(row.payload) as Record<string, unknown>,
      updated_at: row.updated_at,
    }));
  }
  /** Confirm a delivered health report only if no newer report overwrote it in flight. */
  confirmHealthReport(agentId: string, updatedAt: number): void {
    this.db.prepare('UPDATE agent_health_outbox SET confirmed=1 WHERE agent_id=? AND updated_at=?').run(agentId, updatedAt);
  }
  private nextScheduleId(): number {
    return Number(this.db.prepare(`SELECT max(
      coalesce((SELECT max(seq) FROM inbox),0),coalesce((SELECT max(watermark) FROM wakes),0),
      coalesce((SELECT max(ord) FROM inbox_schedule),0),coalesce((SELECT max(watermark) FROM inbox_batch),0),
      coalesce((SELECT CAST(value AS INTEGER) FROM metadata WHERE key='inbox_sequence'),0))+1 AS next_id`).get()!.next_id);
  }
  /** Read only the dispatch batch, independent of the full unread snapshot shown to the model. */
  unconsumedInputsForWake(session: string, inputId: string): RelayInput[] {
    return this.db.prepare(`SELECT i.payload FROM inbox_dispatches d JOIN inbox i USING(seq)
      WHERE d.session_id=? AND d.input_id=? AND i.consumed=0 AND d.relay_id=json_extract(i.payload,'$.relay_task_id')
      ORDER BY i.seq ASC`)
      .all(session,inputId).map(row => JSON.parse(String(row.payload)) as RelayInput);
  }
  /** Commit a wake outcome together with the outbox intent so a crash cannot lose an unread retry. */
  settleWake(session: string, inputId: string, failure?: Record<string,unknown>): void {
    writeTransaction(this.db, () => {
      for (const input of this.unconsumedInputsForWake(session,inputId)) {
        if (!failure && !input.metadata.retry_notice_message_id) continue;
        this.settleRelay(input, 'failed', failure ?? {error_code:'retry_not_read',failure_category:'execution_failed',detail:'本次重试未读取原消息。'});
        // Retire the attempt without creating read evidence. The original remains in chat
        // and a new human retry will receive its own unread row.
        if (input.metadata.retry_notice_message_id) {
          this.db.prepare('UPDATE inbox SET consumed=1 WHERE agent_id=? AND message_id=?').run(input.agent_id,input.message.id);
        }
      }
      this.db.prepare('DELETE FROM inbox_dispatches WHERE session_id=? AND input_id=?').run(session,inputId);
    });
  }
  /** Requeue only outstanding batches after the runtime has released its queue and projected all turns. */
  requeueUndispatched(agentId: string, session: string): void {
    writeTransaction(this.db, () => {
      // Before per-attempt dispatches existed a retry could already be in flight at
      // upgrade. With the root stopped, do not guess success or replay unknown work.
      const lost = this.db.prepare(`SELECT i.seq,i.payload FROM inbox_schedule s JOIN inbox i USING(seq)
        JOIN relay_receipts r ON r.id=json_extract(i.payload,'$.relay_task_id')
        WHERE s.agent_id=? AND s.notified=1 AND i.consumed=0 AND r.status IN ('accepted','sent')
          AND json_extract(i.payload,'$.metadata.retry_notice_message_id') IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM inbox_dispatches d WHERE d.seq=s.seq)`).all(agentId);
      for (const row of lost) {
        this.settleRelay(JSON.parse(String(row.payload)), 'failed', {error_code:'interrupted'});
        this.db.prepare('UPDATE inbox SET consumed=1 WHERE seq=?').run(row.seq);
      }
      const rows = this.db.prepare(`SELECT s.seq FROM inbox_dispatches d JOIN inbox_schedule s USING(seq) JOIN inbox i USING(seq)
        WHERE d.session_id=? AND s.agent_id=? AND i.consumed=0 AND d.relay_id=json_extract(i.payload,'$.relay_task_id')
        ORDER BY s.ord`).all(session,agentId);
      let next = this.nextScheduleId();
      for (const {seq} of rows) {
        this.db.prepare('UPDATE inbox_schedule SET ord=?,notified=0,due_at=0 WHERE seq=?').run(next++,seq);
      }
      this.db.prepare('DELETE FROM inbox_dispatches WHERE session_id=?').run(session);
      this.db.prepare('DELETE FROM inbox_batch WHERE agent_id=?').run(agentId);
    });
  }
  /** Derive read badges from durable ingestions, outside the Inbox read transaction.
   * Args:
   *   calls: Committed Inbox tool calls to project, or undefined for restart catch-up.
   */
  projectReadReceipts(calls?: { sessionId: string; callId: string }[]): void {
    const scope = calls ? `
      FROM json_each(?) call
      JOIN (SELECT session_id, call_id, fragments FROM reads UNION ALL SELECT session_id, call_id, fragments FROM query_reads) r
        ON r.session_id=json_extract(call.value,'$.sessionId') AND r.call_id=json_extract(call.value,'$.callId')
      JOIN json_each(r.fragments) part
      JOIN ingestions g ON g.seq=json_extract(part.value,'$.seq')
    ` : 'FROM ingestions g';
    this.db.prepare(`
      UPDATE relay_receipts SET read_pending=1
      WHERE read_pending=0 AND confirmed>=0 AND status!='skipped' AND json_extract(input,'$.metadata.agent_receipt')=1
        AND (agent_id,message_id) IN (SELECT i.agent_id,i.message_id ${scope} JOIN inbox i ON i.seq=g.seq)
    `).run(...(calls ? [JSON.stringify(calls)] : []));
  }
  /** Identify pre-upgrade unread messages requiring a new, attributable model notification. */
  legacyReceiptWake(agentId: string): number | undefined {
    const row = this.db.prepare('SELECT value FROM metadata WHERE key=?').get(`receipt-recovery:${agentId}`) as {value:string}|undefined;
    return row ? Number(row.value) : undefined;
  }
  private confirmLegacyReceiptWake(agentId: string): void {
    this.db.prepare('DELETE FROM metadata WHERE key=?').run(`receipt-recovery:${agentId}`);
  }
  /** Freeze exactly the unread inputs represented by one native Inbox notification. */
  notification(agentId: string, sessionId: string, inputId: string, render: (snapshot: ReturnType<InboxStore['check']>) => string, personal = false, timezone?:string, watermark?:number): string {
    const prior = this.db.prepare('SELECT summary FROM inbox_notifications WHERE session_id=? AND input_id=?').get(sessionId,inputId) as {summary:string}|undefined;
    if (prior) return prior.summary;
    const seqs = this.entries(agentId).map(row => row.seq);
    const summary = render(this.check(agentId, personal, timezone));
    writeTransaction(this.db, () => {
      this.db.prepare('INSERT INTO inbox_notifications(session_id,input_id,agent_id,seqs,summary) VALUES(?,?,?,?,?)')
        .run(sessionId,inputId,agentId,JSON.stringify(seqs),summary);
      if (watermark !== undefined) {
        this.db.prepare(`INSERT INTO inbox_dispatches(seq,session_id,input_id,relay_id)
          SELECT i.seq,?,?,json_extract(i.payload,'$.relay_task_id') FROM inbox i JOIN inbox_schedule s USING(seq)
          WHERE s.agent_id=? AND s.notified=0 AND s.ord<=? AND i.seq IN (SELECT value FROM json_each(?))`)
          .run(sessionId,inputId,agentId,watermark,JSON.stringify(seqs));
        this.db.prepare('INSERT OR REPLACE INTO inbox_batch VALUES(?,?)').run(agentId,watermark);
      }
    });
    return summary;
  }
  /** Discard a snapshot only after the runtime proves it was not admitted. */
  discardNotification(sessionId: string, inputId: string): void {
    if (this.db.prepare('DELETE FROM inbox_notifications WHERE session_id=? AND input_id=? AND delivered=0').run(sessionId,inputId).changes)
      this.db.prepare('DELETE FROM inbox_dispatches WHERE session_id=? AND input_id=?').run(sessionId,inputId);
  }
  /** Project durable model-response evidence onto the notification's frozen inputs. */
  deliverNotifications(agentId: string, sessionId: string, inputIds: string[]): void {
    writeTransaction(this.db, () => {
      for (const inputId of inputIds) {
        if(this.db.prepare("SELECT 1 FROM scope_revisions WHERE agent_id=? AND session_id=? AND key=? AND settled=0")
          .get(agentId,sessionId,'input:'+inputId))throw new Error('Inbox receipt is awaiting native scope reconciliation');
        const notice = this.db.prepare('SELECT seqs FROM inbox_notifications WHERE agent_id=? AND session_id=? AND input_id=? AND delivered=0')
          .get(agentId,sessionId,inputId) as {seqs:string}|undefined;
        if (!notice) continue;
        this.db.prepare(`UPDATE relay_receipts SET status='sent',confirmed=0 WHERE agent_id=? AND status='accepted'
          AND message_id IN (SELECT message_id FROM inbox WHERE agent_id=? AND seq IN (SELECT value FROM json_each(?)))`)
          .run(agentId,agentId,notice.seqs);
        this.db.prepare('UPDATE inbox_notifications SET delivered=1 WHERE session_id=? AND input_id=?').run(sessionId,inputId);

      }
      const legacy = this.legacyReceiptWake(agentId);
      if (legacy !== undefined && !this.db.prepare(`SELECT 1 FROM inbox i JOIN relay_receipts r ON r.agent_id=i.agent_id AND r.message_id=i.message_id
        WHERE i.agent_id=? AND i.seq<=? AND i.consumed=0 AND r.status='accepted' LIMIT 1`).get(agentId,legacy)) this.confirmLegacyReceiptWake(agentId);
    });
  }
  /** Enqueue a native session's receipt without adding the message to the Global Inbox. */
  queueNativeReceipt(input: RelayInput, read: boolean): void {
    this.db.prepare('INSERT OR IGNORE INTO relay_receipts(id,agent_id,message_id,input,status,read_pending) VALUES(?,?,?,?,?,?)')
      .run(input.relay_task_id,input.agent_id,input.message.id,JSON.stringify(input),'sent',Number(read));
    if (read) this.db.prepare('UPDATE relay_receipts SET read_pending=1 WHERE id=? AND read_pending=0').run(input.relay_task_id);
  }
  /** Advance relay identities for a message without regressing a terminal receipt; retry relays settle strictly by relay_task_id. */
  settleRelay(input: RelayInput, status: string, meta?: Record<string, unknown>): void {
    if (this.deletedAgent(input.agent_id)) return;
    const metaJson = meta ? JSON.stringify(meta) : null;
    this.db.prepare('INSERT OR IGNORE INTO relay_receipts(id,agent_id,message_id,input,status,meta) VALUES(?,?,?,?,?,?)')
      .run(input.relay_task_id,input.agent_id,input.message.id,JSON.stringify(input),status,metaJson);
    if (typeof input.metadata.retry_notice_message_id === 'string' && input.metadata.retry_notice_message_id) {
      this.db.prepare("UPDATE relay_receipts SET status=?,confirmed=0,meta=COALESCE(?,meta) WHERE id=? AND status NOT IN ('completed','failed','skipped') AND (? != 'accepted' OR status='accepted')")
        .run(status, metaJson, input.relay_task_id, status);
      return;
    }
    this.db.prepare("UPDATE relay_receipts SET status=?,confirmed=0,meta=COALESCE(?,meta) WHERE agent_id=? AND message_id=? AND json_extract(input,'$.metadata.retry_notice_message_id') IS NULL AND status NOT IN ('completed','failed','skipped') AND (? != 'accepted' OR status='accepted')")
      .run(status, metaJson, input.agent_id, input.message.id, status);
  }
  /** Settle any recorded Web relay receipts for a message settled asynchronously in batch review. */
  settleMessageRelays(agentId: string, messageId: string, status: string): void {
    if (this.deletedAgent(agentId)) return;
    this.db.prepare("UPDATE relay_receipts SET status=?,confirmed=0 WHERE agent_id=? AND message_id=? AND status NOT IN ('completed','failed','skipped')")
      .run(status, agentId, messageId);
  }
  /** Close a revoked obligation without recording a remote acceptance. */
  rejectRelay(id:string):void {this.db.prepare('UPDATE relay_receipts SET confirmed=-1 WHERE id=?').run(id);}
  confirmRelay(id: string, status: string): void {
    if (status === 'read') this.db.prepare('UPDATE relay_receipts SET read_pending=2 WHERE id=?').run(id);
    else this.db.prepare('UPDATE relay_receipts SET confirmed=1 WHERE id=? AND status=?').run(id,status);
  }
  pendingControls(): RelayInput[] {return (this.db.prepare('SELECT input FROM relay_controls WHERE done=0 ORDER BY rowid').all() as {input:string}[]).map(row=>JSON.parse(row.input) as RelayInput);}
  /** Return a source-authorized ordinary PA message to the Inbox after command classification. */
  demoteControl(input:RelayInput):void {
    writeTransaction(this.db, () => {
      this.db.prepare('UPDATE inbox SET consumed=0 WHERE agent_id=? AND message_id=?').run(input.agent_id,input.message.id);
      this.finishControl(input);
    });
  }
  finishControl(input:RelayInput):void {this.db.prepare('UPDATE relay_controls SET done=1 WHERE agent_id=? AND message_id=?').run(input.agent_id,input.message.id);}
  /** Record that an authenticated owner command was executed so dual delivery neither repeats it nor leaves an unread wake. */
  markControlHandled(input: RelayInput): void {
    delete input.metadata.personal_unclassified;
    input.metadata.personal_control_handled = true;
    writeTransaction(this.db, () => {
      const row = this.db.prepare('SELECT seq,payload FROM inbox WHERE agent_id=? AND message_id=?').get(input.agent_id, input.message.id) as { seq: number; payload: string } | undefined;
      if (row) {
        const existing = JSON.parse(row.payload) as RelayInput;
        const merged: RelayInput = !existing.metadata.pa_observation && input.metadata.pa_observation === true
          ? { ...existing, metadata: { ...existing.metadata, ...input.metadata } }
          : input;
        delete merged.metadata.personal_unclassified;
        if (!existing.metadata.pa_observation) delete merged.metadata.pa_observation;
        merged.metadata.personal_control_handled = true;
        this.db.prepare('UPDATE inbox SET target=?,payload=?,consumed=1 WHERE seq=?').run(inputTarget(merged), JSON.stringify(merged), row.seq);
        this.db.prepare('DELETE FROM inbox_schedule WHERE seq=?').run(row.seq);
      }
      this.db.prepare('UPDATE relay_controls SET done=1 WHERE agent_id=? AND message_id=?').run(input.agent_id, input.message.id);
    });
  }
  private schedule(input:RelayInput, high:boolean, now:number):void {
    this.scheduleAt(input, high ? 0 : now + CHAT_BACKGROUND_DELAY_MS);
  }
  private scheduleAt(input:RelayInput, dueAt:number):void {
    if(input.metadata.personal_unclassified || input.metadata.task_context || input.metadata.context_only)return;
    // Admission can finish out of arrival order (particularly after a review retry).
    this.db.prepare(`INSERT OR IGNORE INTO inbox_schedule(ord,seq,agent_id,due_at)
      SELECT max(seq,coalesce((SELECT max(ord) FROM inbox_schedule),0)+1,coalesce((SELECT max(watermark) FROM wakes),0)+1),seq,agent_id,?
      FROM inbox WHERE agent_id=? AND message_id=? AND consumed=0 AND review_state='admitted'`)
      .run(dueAt,input.agent_id,input.message.id);
  }
  /** Persist authenticated PA facts on a pending input while preserving any non-observation relay envelope. */
  stagePersonal(input: RelayInput, attention: boolean, dueAt: number | null): RelayInput {
    delete input.metadata.personal_unclassified;
    return writeTransaction(this.db, () => {
      const existingRow = this.db.prepare('SELECT payload FROM inbox WHERE agent_id=? AND message_id=?').get(input.agent_id, input.message.id) as {payload:string}|undefined;
      let merged = input;
      if (existingRow) {
        const existing = JSON.parse(existingRow.payload) as RelayInput;
        if (!existing.metadata.pa_observation && input.metadata.pa_observation === true) {
          merged = { ...existing, metadata: { ...existing.metadata, ...input.metadata } };
          delete merged.metadata.pa_observation;
          delete merged.metadata.personal_unclassified;
        }
      } else {
        this.db.prepare(`INSERT INTO inbox(seq,agent_id,target,message_id,payload,attention) VALUES((SELECT max(
          coalesce((SELECT max(seq) FROM inbox),0),coalesce((SELECT max(watermark) FROM wakes),0),
          coalesce((SELECT max(ord) FROM inbox_schedule),0),coalesce((SELECT max(watermark) FROM inbox_batch),0),
          coalesce((SELECT CAST(value AS INTEGER) FROM metadata WHERE key='inbox_sequence'),0))+1),?,?,?,?,?)`)
          .run(input.agent_id, inputTarget(input), input.message.id, JSON.stringify(input), Number(attention));
        this.reviews.initialize({ ...input, metadata: { ...input.metadata, personal_unclassified: true } });
      }
      this.db.prepare('UPDATE inbox SET target=?,payload=?,attention=?,review_due_at=coalesce(review_due_at,?) WHERE agent_id=? AND message_id=?')
        .run(inputTarget(merged), JSON.stringify(merged), Number(attention), dueAt, merged.agent_id, merged.message.id);
      return merged;
    });
  }
  /** Save authoritative PA provenance and arm its deadline after the review admits the input. */
  classify(input: RelayInput, attention: boolean, high=attention, dueAt?: number | null): void {
    delete input.metadata.personal_unclassified;
    writeTransaction(this.db, () => {
      const existingRow = this.db.prepare('SELECT payload FROM inbox WHERE agent_id=? AND message_id=?').get(input.agent_id, input.message.id) as {payload:string}|undefined;
      let merged = input;
      if (existingRow) {
        const existing = JSON.parse(existingRow.payload) as RelayInput;
        if (!existing.metadata.pa_observation && input.metadata.pa_observation === true) {
          merged = { ...existing, metadata: { ...existing.metadata, ...input.metadata } };
          delete merged.metadata.pa_observation;
          delete merged.metadata.personal_unclassified;
        }
      }
      this.db.prepare('UPDATE inbox SET target=?,payload=?,attention=? WHERE agent_id=? AND message_id=?').run(inputTarget(merged),JSON.stringify(merged),Number(attention),merged.agent_id,merged.message.id);
      this.scheduleAt(merged, high ? 0 : (dueAt ?? this.clockNow() + CHAT_BACKGROUND_DELAY_MS));
    });
  }
  /** Find the oldest fixed deadline and the current batch boundary for this Agent. */
  background(agent:string):{dueAt:number;watermark:number;pending:boolean;unread:boolean}|undefined {
    const pending=this.db.prepare('SELECT watermark FROM inbox_batch WHERE agent_id=?').get(agent) as {watermark:number}|undefined;
    const row=this.db.prepare(`SELECT min(s.due_at) dueAt,max(s.ord) watermark FROM inbox_schedule s
      JOIN inbox i ON s.seq=i.seq WHERE s.agent_id=? AND s.notified=0 AND i.consumed=0`).get(agent) as {dueAt:number|null;watermark:number};
    if(pending)return {dueAt:0,watermark:pending.watermark,pending:true,unread:row.dueAt!==null};
    if(row.dueAt!==null)return {dueAt:row.dueAt,watermark:row.watermark,pending:false,unread:true};
  }
  /** Reconcile every unread source, including messages still pending or failed in review. */
  revokeUnavailableSources(agent: string, allowed: ReadonlySet<string>): void {
    const targets = this.db.prepare('SELECT DISTINCT target FROM inbox WHERE agent_id=? AND consumed=0').all(agent);
    const revoked = new Set<string>();
    for (const {target} of targets) {
      const base = splitThreadTarget(String(target)).base;
      if (!allowed.has(base) && !revoked.has(base)) { revoked.add(base); this.revokeSource(agent, base); }
    }
  }
  /** Remove a revoked source (main timeline and all its threads) from future reads and frozen page caches. */
  revokeSource(agent: string, target: string): void {
    const base = splitThreadTarget(target).base;
    const prefix = `${base}:%`;
    // Saved model projections changed shape; fragment ownership is stable across versions.
    this.db.prepare(`DELETE FROM reads WHERE EXISTS (
      SELECT 1 FROM json_each(reads.fragments) part JOIN inbox i ON i.seq=json_extract(part.value,'$.seq')
      WHERE i.agent_id=? AND (i.target=? OR i.target LIKE ?))`).run(agent,base,prefix);
    this.db.prepare(`DELETE FROM query_reads WHERE EXISTS (
      SELECT 1 FROM json_each(query_reads.fragments) part JOIN inbox i ON i.seq=json_extract(part.value,'$.seq')
      WHERE i.agent_id=? AND (i.target=? OR i.target LIKE ?))`).run(agent,base,prefix);
    const rows = this.db.prepare('SELECT seq FROM inbox WHERE agent_id=? AND (target=? OR target LIKE ?)').all(agent,base,prefix) as {seq:number}[];
    for(const {seq} of rows) {
      this.db.prepare('DELETE FROM imported_parts WHERE seq=?').run(seq);
      this.db.prepare('DELETE FROM fragments WHERE seq=?').run(seq);
    }
    this.db.prepare(`INSERT INTO metadata(key,value) SELECT 'inbox_sequence',max(seq) FROM inbox WHERE agent_id=? AND (target=? OR target LIKE ?) HAVING count(*)>0
      ON CONFLICT(key) DO UPDATE SET value=max(CAST(metadata.value AS INTEGER),CAST(excluded.value AS INTEGER))`).run(agent,base,prefix);
    this.db.prepare('DELETE FROM inbox_dispatches WHERE seq IN (SELECT seq FROM inbox WHERE agent_id=? AND (target=? OR target LIKE ?))').run(agent,base,prefix);
    this.db.prepare('DELETE FROM inbox_schedule WHERE seq IN (SELECT seq FROM inbox WHERE agent_id=? AND (target=? OR target LIKE ?))').run(agent,base,prefix);
    this.db.prepare('DELETE FROM inbox WHERE agent_id=? AND (target=? OR target LIKE ?)').run(agent,base,prefix);
    this.db.prepare("DELETE FROM snapshots WHERE json_extract(data,'$.agent')=? AND (json_extract(data,'$.target')=? OR json_extract(data,'$.target') LIKE ?)").run(agent,base,prefix);
    this.db.prepare('DELETE FROM targets WHERE agent_id=? AND (target=? OR target LIKE ?)').run(agent,base,prefix);
  }
  /** Reset per-session thread context memory (e.g., after compaction) so the next read re-attaches thread_context. */
  clearSeenThreads(sessionId: string): void {
    this.db.prepare('DELETE FROM inbox_seen_threads WHERE session_id=?').run(sessionId);
  }
  private entries(agent: string, target?: string): Entry[] {
    return this.db.prepare("SELECT * FROM inbox WHERE agent_id=? AND consumed=0 AND review_state='admitted' AND coalesce(json_extract(payload,'$.metadata.personal_unclassified'),0)=0 AND (? IS NULL OR target=?) ORDER BY seq").all(agent, target ?? null, target ?? null) as unknown as Entry[];
  }
  /** Count unread admitted conversational Inbox entries (excluding private control records) for sync deltas. */
  unreadEntryCount(agent: string): number {
    return Number((this.db.prepare("SELECT count(*) AS n FROM inbox WHERE agent_id=? AND consumed=0 AND review_state='admitted' AND coalesce(json_extract(payload,'$.metadata.personal_unclassified'),0)=0 AND coalesce(json_extract(payload,'$.metadata.task_context'),0)=0").get(agent) as { n: number } | undefined)?.n ?? 0);
  }
  /** Attach durable short-ID projection so task-context renders u_xxxxxx / c_xxxxxx while retaining canonical metadata. */
  attachToolReferences(refs: ToolReferences): void {
    this.toolReferences = refs;
  }
  /** Resolve only fully ingested, host-owned chat items for a selected Dreaming batch. */
  taskReadSignals(agent:string, calls:{sessionId:string;callId:string}[]) {
    if (!calls.length) return [];
    const rows=this.db.prepare(`WITH calls AS (
        SELECT json_extract(value,'$.sessionId') session_id,json_extract(value,'$.callId') call_id FROM json_each(?)
      ), pages AS (
        SELECT session_id,call_id,fragments FROM calls JOIN reads USING(session_id,call_id)
        UNION ALL SELECT session_id,call_id,fragments FROM calls JOIN query_reads USING(session_id,call_id)
      )
      SELECT DISTINCT i.payload FROM pages p JOIN json_each(p.fragments) f
      JOIN ingestions g ON g.seq=json_extract(f.value,'$.seq') AND g.session_id=p.session_id
      JOIN inbox i ON i.seq=g.seq AND i.agent_id=? WHERE i.consumed=1 AND i.review_state='admitted'
      AND json_extract(i.payload,'$.message.system_notice.kind')='task_graph'`).all(JSON.stringify(calls),agent);
    return rows.flatMap(row=>taskSignal(JSON.parse(String(row.payload)) as RelayInput)).map(item=>({
      ...item,ref:this.toolReferences?.messageRef(agent,item.messageId)??item.messageId,
    }));
  }
  /** Enumerate current admitted chat dynamics without consuming Inbox or its controls. */
  taskNotices(agentId:string,target?:string): RelayInput[] {
    return this.entries(agentId,target).flatMap(row=>{
      const input=JSON.parse(row.payload) as RelayInput;
      return !input.metadata.task_context && input.message.sender_type==='system'
        && input.message.system_notice?.kind==='task_graph' ? [input] : [];
    });
  }
  /** Only security controls have a pre-step path. Ordinary changes belong to chat. */
  prepareSystemContext(agentId:string,sessionId:string):{inputId:string;conversationId:string;conversationRef:string;humanControl?:Record<string,unknown>;content:{type:'text';text:string}[]}[] {
    return this.entries(agentId).flatMap(row=>this.systemContextEntry(agentId,row,true));
  }
  private systemContextEntry(agentId:string,row:Entry,project=true) {
      const input=JSON.parse(row.payload) as RelayInput;
      const notice=input.message.system_notice as {kind?:string;attention_actor_ids?:string[]}|undefined;
      if(notice?.kind!=='task_graph'||!input.metadata.task_context)return [];
      const refs=project?this.toolReferences:undefined;
      const conversationRef=refs?refs.conversationRef(agentId,input.conversation_id):input.conversation_id;
      const messageRef=refs?refs.messageRef(agentId,input.message.id):input.message.id;
      const {human_control,change_kinds}=input.message.system_notice!;
      const revoked=Array.isArray(change_kinds) && change_kinds.includes('access_revoked');
      if (!revoked && !human_control) return [];
      const projectedHumanControl=!revoked&&human_control&&typeof human_control==='object'&&!Array.isArray(human_control)?(()=>{
        if(!refs)return human_control as Record<string,unknown>;
        const hc={...(human_control as Record<string,unknown>)};
        if(hc.actor&&typeof hc.actor==='object'&&!Array.isArray(hc.actor)){
          const hcActor={...(hc.actor as Record<string,unknown>)};
          if(hcActor.type==='user'&&typeof hcActor.id==='string')hcActor.id=refs.userRef(agentId,hcActor.id);
          hc.actor=hcActor;
        }
        if(hc.scope&&typeof hc.scope==='object'&&!Array.isArray(hc.scope)){
          const sc={...(hc.scope as Record<string,unknown>)};
          if(typeof sc.conversation_id==='string')sc.conversation_id=refs.conversationRef(agentId,sc.conversation_id);
          hc.scope=sc;
        }
        if(typeof hc.original_user_message_id==='string')hc.original_user_message_id=refs.messageRef(agentId,hc.original_user_message_id);
        return hc;
      })():undefined;
      const text=revoked
        ? 'Task access revoked. Stop work requiring this access. Recheck current permissions before acting on later requests.\n'
          +JSON.stringify({message_id:messageRef,conversation_id:conversationRef,event_time:input.message.created_at})
        : 'Application-attested human Task control follows. Apply only to this scope. Older inputs cannot resume paused work. No new tool permissions.\n'
          +JSON.stringify(projectedHumanControl);
      return [{inputId:input.message.id,conversationId:input.conversation_id,conversationRef,...(projectedHumanControl?{humanControl:projectedHumanControl}:{}),content:[{type:'text' as const,text}]}];
  }
  /** Look up an exact durable ingestion, which revocation alone cannot create. */
  systemContextIngested(agentId:string,sessionId:string,inputId:string,turn:number):boolean {
    return !!this.db.prepare(`SELECT 1 FROM inbox i JOIN ingestions d ON d.seq=i.seq
      WHERE i.agent_id=? AND i.message_id=? AND d.session_id=? AND d.turn=?`).get(agentId,inputId,sessionId,turn);
  }

  /** Mark direct reading only after matching native durable execution evidence. */
  commitSystemContext(agentId:string,sessionId:string,inputId:string,content:{type:string;text?:string}[],turn:number):boolean {
    const row=this.db.prepare("SELECT * FROM inbox WHERE agent_id=? AND message_id=? AND consumed=0 AND review_state='admitted' AND coalesce(json_extract(payload,'$.metadata.personal_unclassified'),0)=0").get(agentId,inputId) as unknown as Entry|undefined;
    const prepared=row&&this.systemContextEntry(agentId,row,true)[0];
    const legacyPrepared=row&&this.toolReferences?this.systemContextEntry(agentId,row,false)[0]:undefined;
    const serialized=JSON.stringify(content);
    const matches=!!prepared&&(JSON.stringify(prepared.content)===serialized||(!!legacyPrepared&&JSON.stringify(legacyPrepared.content)===serialized));
    if(!row||!matches||!Number.isSafeInteger(turn))return false;
    return writeTransaction(this.db, () => {
      this.db.prepare('UPDATE inbox SET consumed=1 WHERE seq=?').run(row.seq);
      this.db.prepare(`DELETE FROM reads WHERE EXISTS(SELECT 1 FROM json_each(reads.fragments) part WHERE json_extract(part.value,'$.seq')=?)`).run(row.seq);
      this.db.prepare(`DELETE FROM query_reads WHERE EXISTS(SELECT 1 FROM json_each(query_reads.fragments) part WHERE json_extract(part.value,'$.seq')=?)`).run(row.seq);
      this.db.prepare('INSERT OR IGNORE INTO ingestions VALUES(?,?,?)').run(row.seq,sessionId,turn);
      return true;
    });
  }
  /** Retire unread context while preserving its raw journal/history and consumed history. */
  revokeSystemContext(agentId:string,messageId:string):void {
    this.db.prepare(`DELETE FROM reads WHERE EXISTS(SELECT 1 FROM json_each(reads.fragments) part JOIN inbox i ON i.seq=json_extract(part.value,'$.seq') WHERE i.agent_id=? AND i.message_id=?)`).run(agentId,messageId);
    this.db.prepare(`DELETE FROM query_reads WHERE EXISTS(SELECT 1 FROM json_each(query_reads.fragments) part JOIN inbox i ON i.seq=json_extract(part.value,'$.seq') WHERE i.agent_id=? AND i.message_id=?)`).run(agentId,messageId);
    this.db.prepare('UPDATE inbox SET consumed=1,review_retry_after=NULL WHERE agent_id=? AND message_id=?').run(agentId,messageId);
  }
  /** List unread sources; personal projection omits host scheduling state. */
  check(agent: string, personal = false, timezone?:string, entries=this.entries(agent)) {
    const sources = new Map<string,Source>();
    const instants = new Map<string,number>();
    for (const row of entries) {
      const input = JSON.parse(row.payload) as RelayInput;
      if (input.metadata.task_context) continue;
      const meta=input.metadata;
      const { base, root } = splitThreadTarget(row.target);
      const source:Source = sources.get(row.target) ?? { target: row.target, ...(root ? { parent_target: base } : {}), name: this.targetName(agent,row.target,input), unread: 0, mentions: 0,
        latest_message_at:null, conversation_type:String(meta.conversation_type),
        ...(personal ? {delivery:String(meta.personal_delivery)} : {requires_attention:false}) };
      source.unread++;
      const mentions = meta.explicit_mentioned_agent_ids
        ?? (input.message.interaction_reply || input.message.sender_type === 'system' ? [] : meta.mentioned_agent_ids);
      if (Array.isArray(mentions) && mentions.includes(agent)) source.mentions++;
      const instant=sourceInstant(input);
      if(instant!==undefined && instant>(instants.get(row.target)??-Infinity)) {
        source.latest_message_at=formatLocalTime(instant,timezone);instants.set(row.target,instant);
      }
      if (personal) {
        const owner=meta.addressed_to_owner===true || source.addressed_to==='owner' || source.addressed_to==='both';
        const addressed=meta.addressed_to_agent===true || (meta.addressed_to_agent===undefined && !!row.attention) || source.addressed_to==='agent' || source.addressed_to==='both';
        if(owner||addressed)source.addressed_to=owner&&addressed?'both':owner?'owner':'agent';
        source.delivery=String(meta.personal_delivery);
      } else source.requires_attention ||= !!row.attention;
      sources.set(row.target, source);
    }
    const sorted=[...sources.values()].sort((a,b)=>(instants.get(b.target)??-Infinity)-(instants.get(a.target)??-Infinity) || (a.target<b.target?-1:a.target>b.target?1:0));
    return { sources: sorted, ...(personal?{review_failures:this.reviews.failures(agent).map(({event_id:_e,event_delivered:_d,retry_after:_a,retry_count:_c,generation:_g,...failure})=>failure)}:{}) };
  }
  private targetName(agent: string, target: string, input: RelayInput): string {
    const base = splitThreadTarget(target).base;
    return (this.db.prepare('SELECT name FROM targets WHERE agent_id=? AND target=?').get(agent,base) as {name:string}|undefined)?.name ?? String(input.metadata.conversation_title ?? base);
  }
  blocking(agent: string, target: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM inbox WHERE agent_id=? AND target=? AND consumed=0 AND attention=1
      AND review_state IN ('pending','reviewing','admitted') AND coalesce(json_extract(payload,'$.metadata.personal_unclassified'),0)=0 LIMIT 1`).get(agent, target);
  }
  watermark(agent:string):number {
    return Number(this.db.prepare('SELECT coalesce(max(ord),0) value FROM inbox_schedule WHERE agent_id=?').get(agent)!.value);
  }
  unreadAttention(agent:string):number|undefined {
    return this.db.prepare('SELECT max(ord) value FROM inbox_schedule s JOIN inbox i ON s.seq=i.seq WHERE s.agent_id=? AND i.consumed=0 AND (s.notified=1 OR s.due_at=0)').get(agent)!.value as number || undefined;
  }
  admittedWake(agent:string):number {return Number(this.db.prepare('SELECT watermark FROM wakes WHERE agent_id=?').get(agent)?.watermark??0);}
  wakePending(agent:string):number|undefined {
    const batch=this.background(agent);
    if(batch && batch.dueAt<=this.clockNow())return batch.watermark;
  }
  admitWake(agent:string,watermark:number,session?:string,inputId?:string):void {
    const notice=session && inputId ? this.db.prepare('SELECT seqs FROM inbox_notifications WHERE session_id=? AND input_id=?').get(session,inputId) : undefined;
    if(notice)this.db.prepare('UPDATE inbox_schedule SET notified=1 WHERE agent_id=? AND ord<=? AND seq IN (SELECT value FROM json_each(?))').run(agent,watermark,notice.seqs);
    else this.db.prepare('UPDATE inbox_schedule SET notified=1 WHERE agent_id=? AND ord<=?').run(agent,watermark);
    this.db.prepare('INSERT INTO wakes VALUES(?,?) ON CONFLICT(agent_id) DO UPDATE SET watermark=max(watermark,excluded.watermark)').run(agent,watermark);
    this.db.prepare('DELETE FROM inbox_batch WHERE agent_id=? AND watermark=?').run(agent,watermark);
  }

  /** Freeze fragments and persist the exact page admitted to the model.
   *
   * Args:
   *   agent: Trusted product Agent identity.
   *   session: Execution session receiving this page.
   *   call: Durable tool call identity; retries replay its saved body.
   *   args: Canonical target and cursor; later messages remain a later read.
   *   present: Optional model projection, applied before saving the consumption evidence.
   * Returns:
   *   Saved page; only this exact content can commit its fragments as consumed.
   */
  read(
    agent: string,
    session: string,
    call: string,
    args: { target: string; cursor?: string; limit?: number },
    present: (body: Record<string, unknown>) => Record<string, unknown> = body => body,
    ownerAccess?: { ownerCanRead: boolean; conversationUrl?: string },
    tasksAvailable=true,
  ): Record<string, unknown> {
    const prior = this.db.prepare('SELECT body,fragments FROM reads WHERE session_id=? AND call_id=?').get(session, call) as {body:string;fragments:string}|undefined;
    const page = prior && JSON.parse(this.restrictedRead(session,call)??prior.body);
    if (page && (tasksAvailable || !page.messages.some((m:{event?:string})=>m.event==='task_graph'))) return page;

    // Retrying a prepared page must not broaden the original selection. The saved
    // continuation can be a short model reference, unlike incoming tool arguments.
    const continuation = page?.next_cursor;
    const cursorText = prior
      ? (continuation && (this.toolReferences?.arguments(agent,'inbox',{cursor:continuation}).cursor ?? continuation))
      : args.cursor;
    let snapshot: Snapshot;
    let snapshotId: string;
    let offset = 0;
    if (cursorText) {
      const cursor = JSON.parse(Buffer.from(cursorText, 'base64url').toString()) as { id: string; offset: number };
      const saved = this.db.prepare('SELECT data FROM snapshots WHERE id=?').get(cursor.id) as { data: string } | undefined;
      if (!saved || !Number.isSafeInteger(cursor.offset) || cursor.offset < 0) throw new Error('Invalid inbox cursor');
      snapshot = JSON.parse(saved.data) as Snapshot;
      if (snapshot.agent !== agent || snapshot.target !== args.target) throw new Error('Inbox cursor scope mismatch');
      snapshotId = cursor.id; offset = cursor.offset;
    } else {
      snapshotId = randomUUID();
      snapshot = { agent, target: args.target, fragments: prior ? [] : this.entries(agent, args.target).flatMap(row => {
        const message = JSON.parse(row.payload) as RelayInput;
        if (message.metadata.task_context) return [];
        const count = this.parts(message, row.seq).length;
        return Array.from({ length: count }, (_, part) => ({ seq: row.seq, part }))
          .filter(fragment => !this.db.prepare('SELECT 1 FROM fragments WHERE seq=? AND part=?').get(fragment.seq, fragment.part));
      }) };
      if (!prior) this.db.prepare('INSERT INTO snapshots VALUES(?,?)').run(snapshotId, JSON.stringify(snapshot));
    }
    // Keep cursor offsets fixed, but revalidate eligibility at every unread page.
    // A saved cut is not permission to replay withdrawn or directly consumed content.
    const unread = (fragment: Snapshot['fragments'][number]) => !!this.db.prepare('SELECT 1 FROM inbox WHERE seq=? AND consumed=0 AND NOT EXISTS(SELECT 1 FROM fragments WHERE seq=? AND part=?)').get(fragment.seq,fragment.seq,fragment.part);
    const maxEntries = Math.min(MAX_INBOX_READ_ENTRIES, Math.max(1, args.limit ?? MAX_INBOX_READ_ENTRIES));

    const inputCache = new Map<number, RelayInput>();
    const sourceInput = (seq: number) => {
      let cached = inputCache.get(seq);
      if (!cached) {
        cached = JSON.parse((this.db.prepare('SELECT payload FROM inbox WHERE seq=?').get(seq) as {payload:string}).payload) as RelayInput;
        inputCache.set(seq, cached);
      }
      return cached;
    };
    const pending:Fragment[] = prior ? JSON.parse(prior.fragments) : snapshot.fragments.slice(offset);
    const candidates = pending.filter(unread).filter(fragment=>{
      if(tasksAvailable)return true;
      const input=sourceInput(fragment.seq);
      return input.message.sender_type!=='system'||input.message.system_notice?.kind!=='task_graph';
    }).slice(0,maxEntries);
    const first = candidates.length ? sourceInput(candidates[0]!.seq) : undefined;
    const personal = first?.metadata.personal_delivery !== undefined;
    const firstContext = personal ? JSON.stringify([first!.metadata.personal_delivery, first!.metadata.conversation_type, first!.metadata.channel]) : undefined;
    const selected: Fragment[] = [];
    let totalChars = 0;
    let totalImages = 0;
    for (const fragment of candidates) {
      const input = sourceInput(fragment.seq);
      if (personal && JSON.stringify([input.metadata.personal_delivery, input.metadata.conversation_type, input.metadata.channel]) !== firstContext) {
        // A page shares source context; stop at a historical relationship boundary.
        break;
      }
      const partBlocks = this.parts(input, fragment.seq)[fragment.part] ?? [];
      let chars = 0;
      let images = 0;
      if (fragment.part === 0 && input.message.attachment_annotations?.length) {
        chars += formatAttachmentAnnotationsBatchForAgent(input.message.attachment_annotations, {
          attachmentIdForUrl: url => this.toolReferences?.attachmentRef(agent, url),
          includeQuote: false,
        }).length;
      } else if (fragment.part === 0 && input.message.attachment_annotation) {
        const attachmentId = this.toolReferences?.attachmentRef(agent, input.message.attachment_annotation.attachment_url);
        chars += formatAttachmentAnnotationForAgent(input.message.attachment_annotation, {
          ...(attachmentId ? { attachmentId } : {}),
          includeQuote: false,
        }).length;
      }
      for (const block of partBlocks) {
        if (typeof block.text === 'string') chars += block.text.length;
        if (typeof block.content_type === 'string' && isRasterImageMime(block.content_type)) images++;
      }
      if (selected.length > 0 && (totalChars + chars > MAX_INBOX_READ_CHARS || totalImages + images > MAX_INBOX_READ_IMAGES)) {
        break;
      }
      selected.push(fragment);
      totalChars += chars;
      totalImages += images;
    }
    const { base: baseTarget, root: threadRoot } = splitThreadTarget(args.target);
    const alreadySeen = threadRoot
      ? !!this.db.prepare('SELECT 1 FROM inbox_seen_threads WHERE session_id=? AND target=?').get(session, args.target)
      : false;
    const selectedInputs = selected.map(fragment => sourceInput(fragment.seq));
    const reactivatedInput = threadRoot ? selectedInputs.find(input => input.metadata.thread_follow_reactivated === true) : undefined;
    const reactivated = Boolean(reactivatedInput);
    const contextInput = reactivatedInput ?? first;
    const includeThreadContext = !!threadRoot && selected.length > 0 && ((!alreadySeen && !args.cursor) || reactivated)
      && typeof contextInput?.metadata.thread_root_excerpt === 'string';
    const truncated = contextInput?.metadata.thread_history_truncated === true;
    const threadContext = includeThreadContext ? {
      root_message_id: threadRoot,
      root_represents: contextInput!.metadata.thread_root_represents,
      root_sender: contextInput!.metadata.thread_root_sender ?? '',
      root_excerpt: contextInput!.metadata.thread_root_excerpt,
      earlier_replies: Array.isArray(contextInput!.metadata.thread_earlier) ? contextInput!.metadata.thread_earlier : [],
      truncated,
      ...(truncated ? { hint: 'Call read_messages with this target for full thread history.' } : {}),
    } : undefined;
    const fragments = selected.map(fragment => {
      const row = this.db.prepare('SELECT * FROM inbox WHERE seq=?').get(fragment.seq) as unknown as Entry;
      const input = JSON.parse(row.payload) as RelayInput;
      const parts = this.parts(input, row.seq);
      const instant = input.message.created_at ?? input.metadata.created_at ?? input.metadata.source_time
        ?? (input.metadata.source_timestamp ? Number(input.metadata.source_timestamp) : undefined);
      const sysNotice = input.message.system_notice as Record<string, unknown> | null | undefined;
      const time = instant === undefined ? null : formatLocalTime(instant as string | number, input.message.timezone);
      if (input.message.sender_type === 'system' && sysNotice?.kind === 'task_graph') {
        // The shared wire and image renderer require content even for a data-only event.
        return {id: input.message.id, conversation_id:input.conversation_id, time, ...taskNoticeFields(sysNotice), content:[]};
      }
      const failureNotice = sysNotice?.kind === 'agent_processing_failed'
        ? {
            kind: 'agent_processing_failed',
            agent_display_name: sysNotice.agent_display_name,
            source_message_id: sysNotice.source_message_id,
            failure_category: sysNotice.failure_category,
            failed_at: sysNotice.failed_at,
          }
        : undefined;
      const baseContent = failureNotice
        ? [
            ...(parts[fragment.part] ?? []),
            {
              type: 'text',
              text: '[Host delivery notice: The recipient Agent failed to process your earlier message. Do NOT automatically resend in a loop; inform the user or wait until the recipient recovers.]',
            },
          ]
        : parts[fragment.part];
      const content =
        fragment.part === 0 && input.message.attachment_annotations?.length
          ? [
              {
                type: 'text',
                text: formatAttachmentAnnotationsBatchForAgent(input.message.attachment_annotations, {
                  attachmentIdForUrl: url => this.toolReferences?.attachmentRef(agent, url),
                  includeQuote: false,
                }),
              },
              ...(baseContent ?? []),
            ]
          : fragment.part === 0 && input.message.attachment_annotation
          ? [
              {
                type: 'text',
                text: formatAttachmentAnnotationForAgent(input.message.attachment_annotation, {
                  ...(this.toolReferences
                    ? { attachmentId: this.toolReferences.attachmentRef(agent, input.message.attachment_annotation.attachment_url) }
                    : {}),
                  includeQuote: false,
                }),
              },
              ...(baseContent ?? []),
            ]
          : baseContent;
      if (input.message.sender_type === 'system') {
        return { id:input.message.id, type:'system', event:sysNotice?.kind, time, content,
          ...(failureNotice ? {system_notice:failureNotice} : {}) };
      }
      const inlineEmojis = input.message.sender_type === 'user' && !input.message.pa_agent_id && !input.message.sticker && fragment.part === 0
        ? projectInlineEmojisForAgent(input.message.content)
        : [];
      return { id: input.message.id, ...(input.message.pa_agent_id?{pa_agent_id:input.message.pa_agent_id}:{}), sender: { id: input.message.sender_user_id, type: input.message.sender_type,
        name: input.message.sender?.display_name ?? input.metadata.sender_display_name ?? input.metadata.sender_name ?? input.message.sender_user_id,
        ...(input.message.sender?.represents ? {represents:input.message.sender.represents} : {}),
        ...(personal ? {is_owner:input.metadata.personal_is_owner === true} : {}) }, time,
        ...(!personal && input.metadata.channel ? {channel:input.metadata.channel} : {}),
        ...(input.metadata.personal_actor_risk ? {actor_risk:personal ? this.actorRisk(input) : input.metadata.personal_actor_risk} : {}),
        ...(input.message.reply_to ? { reply_to: projectChatReplyContext(input.message.reply_to) } : {}),
        ...(input.message.attachment_annotation ? { attachment_annotation: projectAttachmentAnnotationForAgent(input.message.attachment_annotation) } : {}),
        ...(input.message.attachment_annotations?.length ? { attachment_annotations: input.message.attachment_annotations.map(item => projectAttachmentAnnotationForAgent(item)) } : {}),
        ...(failureNotice ? { system_notice: failureNotice } : {}),
        ...(inlineEmojis.length ? { emojis: inlineEmojis } : {}),
        content, ...(parts.length > 1 ? { partial: true, part: fragment.part + 1, parts: parts.length } : {}) };
    });
    // Keep delivery acknowledgements per fragment. Only a complete, contiguous owner
    // message on this live page can count as one participant instruction.
    const messages = [];
    const coverage:Fragment[]=selected.map(({seq,part})=>({seq,part}));
    for (let i=0;i<fragments.length;i++) {
      const firstPart=fragments[i]!;
      if (personal && first?.metadata.personal_delivery==='participant' && 'sender' in firstPart && firstPart.sender.is_owner &&
          firstPart.part===1 && firstPart.parts && i+firstPart.parts<=fragments.length) {
        const count=firstPart.parts;
        const group=selected.slice(i,i+count);
        if (group.every((f,index)=>f.seq===group[0]!.seq && f.part===index)) {
          const {partial,part,parts,...whole}=firstPart;
          messages.push({...whole,content:fragments.slice(i,i+count).flatMap(m=>m.content??[])});
          for(let part=1;part<count;part++)coverage[i+part]={...group[part]!,joined:true};
          i+=count-1;
          continue;
        }
      }
      messages.push(firstPart);
    }
    let next = selected.length ? offset + pending.indexOf(selected.at(-1)!)+1 : snapshot.fragments.length;
    if (!tasksAvailable && (selected.length || continuation)) {
      // Branch the frozen cursor: skipped tasks stay ahead of later messages,
      // without repeating already visible text or pulling in newer arrivals.
      const rest = pending.filter(fragment => !selected.includes(fragment) && unread(fragment));
      if (prior) rest.push(...snapshot.fragments.slice(offset));
      snapshot = {agent,target:args.target,fragments:rest};
      snapshotId = randomUUID();
      next = 0;
      this.db.prepare('INSERT INTO snapshots VALUES(?,?)').run(snapshotId, JSON.stringify(snapshot));
    }
    const latestInput = selectedInputs.at(-1) ?? first;
    const resolvedOwnerCanRead = ownerAccess !== undefined
      ? ownerAccess.ownerCanRead
      : (typeof latestInput?.metadata.personal_owner_can_read === 'boolean' ? latestInput.metadata.personal_owner_can_read : undefined);
    const resolvedConversationUrl = ownerAccess !== undefined
      ? (ownerAccess.ownerCanRead ? ownerAccess.conversationUrl : undefined)
      : (resolvedOwnerCanRead === true && typeof latestInput?.metadata.personal_conversation_url === 'string' && latestInput.metadata.personal_conversation_url
          ? latestInput.metadata.personal_conversation_url
          : undefined);
    const body = present({ target: args.target,
      ...(!tasksAvailable?{task_context_unavailable:true}:{}),
      ...(threadRoot ? { parent_target: baseTarget } : {}),
      ...(personal ? {
        name: this.targetName(agent, args.target, first!),
        conversation_type: first!.metadata.conversation_type,
        delivery: first!.metadata.personal_delivery,
        channel: first!.metadata.channel,
        ...(typeof resolvedOwnerCanRead === 'boolean' ? { owner_can_read: resolvedOwnerCanRead } : {}),
        ...(resolvedConversationUrl ? { conversation_url: resolvedConversationUrl } : {}),
      } : {}),
      ...(threadContext ? { thread_context: threadContext } : {}),
      ...(reactivated ? { follow_reactivated: true, follow_reactivated_notice: 'You had unfollowed this thread; a mention or quote reactivated your follow.' } : {}),
      messages, ...(snapshot.fragments.slice(next).some(unread) ? { next_cursor: Buffer.from(JSON.stringify({ id: snapshotId, offset: next })).toString('base64url') } : {}) });
    const text = JSON.stringify(body);
    if (prior) {
      writeTransaction(this.db,()=>{
        this.db.prepare('DELETE FROM read_content WHERE session_id=? AND call_id=?').run(session,call);
        this.db.prepare('UPDATE reads SET fragments=?,body=?,digest=? WHERE session_id=? AND call_id=?')
          .run(JSON.stringify(coverage),text,hash(text),session,call);
      });
    } else this.db.prepare('INSERT INTO reads VALUES(?,?,?,?,?)').run(session, call, JSON.stringify(coverage), text, hash(text));
    return body;
  }
  private actorRisk(input: RelayInput): Record<string, unknown> {
    const risk=input.metadata.personal_actor_risk as Record<string,unknown>;
    return {status:risk.status,reason:risk.reason};
  }
  private parts(input: RelayInput, seq?: number): Record<string, unknown>[][] {
    if (seq !== undefined) {
      const imported = this.db.prepare('SELECT body FROM imported_parts WHERE seq=? ORDER BY part').all(seq) as {body: string}[];
      if (imported.length) return imported.map(row => JSON.parse(row.body) as Record<string, unknown>[]);
    }
    if (input.message.sender_type==='system' && input.message.system_notice?.kind==='task_graph') {
      return [[{type:'text',text:JSON.stringify(taskNoticeFields(input.message.system_notice))}]];
    }
    const text = withInteractionContext(input.message.content, input.message.interaction_reply, input.metadata.interaction_contexts, input.message.interactive);
    if (input.message.sticker && !input.message.content.trim()) {
      const stickerPart = projectStickerForAgent(input.message.sticker);
      if (!text.trim() && input.message.attachments.length === 0) {
        return [[stickerPart]];
      }
      const result: Record<string, unknown>[][] = [[stickerPart]];
      if (text.trim()) {
        for (let start = 0; start < text.length; start += 6000) {
          result.push([{ type: 'text', text: text.slice(start, start + 6000) }]);
        }
      }
      for (const attachment of input.message.attachments) {
        result.push([{ type: 'attachment', ...attachment }]);
      }
      return result;
    }
    const result: Record<string, unknown>[][] = [];
    for (let start = 0; start < text.length || start === 0; start += 6000) result.push([{ type: 'text', text: text.slice(start, start + 6000) }]);
    for (const attachment of input.message.attachments) {
      const isTranscribedVoiceRaw = input.metadata.channel === 'wechat'
        && typeof attachment.file_name === 'string'
        && /^voice-raw\.(wav|mp3)$/i.test(attachment.file_name);
      result.push([{
        type: 'attachment',
        ...attachment,
        ...(isTranscribedVoiceRaw
          ? { note: 'Raw audio of the transcribed voice message above; call download_attachment only if raw audio file is needed' }
          : {}),
      }]);
    }
    return result;
  }
  updateTarget(agent: string, target: string, name: string): void { this.db.prepare('INSERT INTO targets VALUES(?,?,?) ON CONFLICT(agent_id,target) DO UPDATE SET name=excluded.name').run(agent, target, name); }
  /** Return whether the latest non-context human message across an external chat and its IM shadow originated from internal Web IM. */
  latestHumanTriggerIsInternalIm(agent: string, shadowId: string, externalId?: string): boolean {
    const targets = externalId && externalId !== shadowId ? [shadowId, externalId] : [shadowId];
    const row = this.db.prepare(
      `SELECT target, payload FROM inbox
       WHERE agent_id = ? AND target IN (SELECT value FROM json_each(?))
         AND json_extract(payload, '$.message.sender_type') = 'user'
         AND coalesce(json_extract(payload, '$.metadata.context_only'), 0) = 0
         AND coalesce(json_extract(payload, '$.metadata.scope_skipped'), 0) = 0
       ORDER BY seq DESC LIMIT 1`,
    ).get(agent, JSON.stringify(targets)) as { target: string; payload: string } | undefined;
    if (!row) return false;
    const input = JSON.parse(row.payload) as RelayInput;
    if (input.metadata.trigger_source === 'im') return true;
    if (input.metadata.channel === 'web') return true;
    if (!input.metadata.channel && row.target === shadowId && !shadowId.startsWith('external:')) return true;
    return false;
  }
  imageReferences(session: string, call: string): string[] {
    return this.imageSources(session, call).map(source => source.url);
  }
  /** Read image provenance from the saved tool page, including legacy per-message targets.
   *
   * Args:
   *   session: Execution session owning the read.
   *   call: Durable Inbox read call.
   * Returns:
   *   Image sources; compact conversation references still need host resolution.
   * Raises:
   *   Error: There is no matching saved Inbox read.
   */
  imageSources(session: string, call: string): { kind: 'chat'; conversationId: string; messageId: string; url: string }[] {
    const row = this.db.prepare('SELECT body FROM reads WHERE session_id=? AND call_id=?').get(session, call) as { body: string } | undefined;
    if (!row) throw new Error('No matching inbox read');
    const body = JSON.parse(this.restrictedRead(session,call)??row.body) as { target: string; messages: { id: string; target?: string; content: { type: string; content_type?: string; url?: string }[] }[] };
    return body.messages.flatMap(message => message.content.filter(part => isRasterImageMime(part.content_type)).map(part => ({
      kind: 'chat' as const, conversationId: message.target ?? body.target, messageId: message.id, url: part.url!,
    })));
  }
  /** Resolve the original owner instruction behind a committed, host-observed read. */
  computerRequest(
    agent: string,
    owner: string,
    session: string,
    call: string,
    id: string,
    personal: boolean,
    afterReads?: string[],
  ) {
    const row = this.db
      .prepare(`SELECT i.payload, i.target FROM inbox i JOIN ingestions g ON g.seq=i.seq
      JOIN reads r ON r.session_id=g.session_id AND r.call_id=?
      WHERE g.session_id=? AND i.agent_id=? AND i.message_id=? AND i.consumed=1
      AND EXISTS (SELECT 1 FROM json_each(r.fragments) WHERE json_extract(value,'$.seq')=i.seq)
      AND NOT EXISTS (SELECT 1 FROM scope_cancelled WHERE agent_id=i.agent_id AND message_id=i.message_id)`)
      .get(call, session, agent, id) as { payload: string; target: string } | undefined;
    if (!row) return;
    const text = computerOwnerText(JSON.parse(row.payload) as RelayInput, owner, personal);
    if (!text) return;
    const allowedCalls = afterReads ? new Set(afterReads) : undefined;
    if (allowedCalls && !allowedCalls.has(call)) return;
    const priorRows = this.db
      .prepare(`SELECT i.seq, i.payload FROM inbox i JOIN ingestions g ON g.seq=i.seq
      WHERE g.session_id=? AND i.agent_id=? AND i.target=? AND i.consumed=1
      AND NOT EXISTS (SELECT 1 FROM scope_cancelled WHERE agent_id=i.agent_id AND message_id=i.message_id)
      ORDER BY i.seq ASC`)
      .all(session, agent, row.target) as { seq: number; payload: string }[];
    let allowedSeqs: Set<number> | undefined;
    if (allowedCalls) {
      allowedSeqs = new Set<number>();
      for (const readCall of allowedCalls) {
        const readRow = this.db
          .prepare('SELECT fragments FROM reads WHERE session_id=? AND call_id=?')
          .get(session, readCall) as { fragments: string } | undefined;
        if (!readRow) continue;
        for (const frag of JSON.parse(readRow.fragments) as { seq?: unknown }[]) {
          if (typeof frag.seq === 'number') allowedSeqs.add(frag.seq);
        }
      }
    }
    const ownerHistory = priorRows
      .filter(r => !allowedSeqs || allowedSeqs.has(r.seq))
      .map(r => computerOwnerText(JSON.parse(r.payload) as RelayInput, owner, personal))
      .filter((t): t is string => Boolean(t));
    return { id, text, ...(ownerHistory.length > 1 ? { ownerContext: ownerHistory.join('\n') } : {}) };
  }

  /** Reserve a single OS read across active seats and restarts before contacting the driver. */
  claimComputerClipboard(owner: string, id: string): boolean {
    return this.db.prepare('INSERT OR IGNORE INTO computer_clipboard_claims VALUES(?,?)').run(owner,id).changes === 1;
  }

  prepareRead(session: string, call: string, content: { type: string; text?: string }[], redacted = false): void {
    const row = this.db.prepare('SELECT body FROM reads WHERE session_id=? AND call_id=?').get(session, call) as { body: string } | undefined;
    if (row) {
      const text = content[0]?.type === 'text' ? content[0].text : undefined;
      const textValid = redacted
        ? typeof text === 'string' && text.length > 0 && matchesRedactedMessageIds(row.body, text, 'id')
        : text === row.body;
      if (!textValid || content.filter(part => part.type === 'image').length !== this.imageReferences(session, call).length) {
        throw new Error('Incomplete prepared inbox content');
      }
      // A mixed page may retain only some of its images when the scope narrows.
      const digest = content.length > 1 ? JSON.stringify(content.map(block => hash(JSON.stringify(block)))) : hash(JSON.stringify(content));
      this.db.prepare('INSERT INTO read_content VALUES(?,?,?) ON CONFLICT(session_id,call_id) DO UPDATE SET digest=excluded.digest').run(session, call, digest);
      return;
    }
    if (redacted) {
      const queryRow = this.db.prepare('SELECT body FROM query_reads WHERE session_id=? AND call_id=?').get(session, call) as { body: string | null } | undefined;
      const text = content.length === 1 && content[0]?.type === 'text' ? content[0].text : undefined;
      if (queryRow?.body && typeof text === 'string' && text.length > 0 && matchesRedactedMessageIds(queryRow.body, text, 'message_id')) {
        this.db.prepare('UPDATE query_reads SET digest=? WHERE session_id=? AND call_id=?').run(hash(text), session, call);
        return;
      }
    }
    throw new Error('Incomplete prepared inbox content');
  }
  /** Carry recent, already consumed chat text and confirmed public replies across a root change. */
  architectureHandoff(agent: string, session: string): string {
    const rawMessages = this.db.prepare(`SELECT i.target, json_extract(i.payload,'$.message.sender_user_id') AS sender,
      substr(json_extract(i.payload,'$.message.content'),1,320) AS text,
      json_extract(i.payload,'$.message.sticker') AS sticker_json
      FROM ingestions g JOIN inbox i ON i.seq=g.seq
      WHERE g.session_id=? AND i.agent_id=? AND i.consumed=1
      AND json_extract(i.payload,'$.message.sender_type')='user'
      AND NOT coalesce(json_extract(i.payload,'$.metadata.pa_observation'),0)
      AND NOT EXISTS (SELECT 1 FROM scope_cancelled c WHERE c.agent_id=i.agent_id AND c.message_id=i.message_id)
      ORDER BY i.seq DESC LIMIT 3`).all(session,agent) as { target: string; sender: string; text: string | null; sticker_json: string | null }[];
    if (!rawMessages.length) return '';
    const messages = rawMessages.map(row => {
      let text = row.text ?? '';
      if (!text.trim() && row.sticker_json) {
        try { text = formatStickerForAgent(JSON.parse(row.sticker_json) as MessageSticker); } catch { /* ignore */ }
      }
      return { target: row.target, sender: row.sender, text };
    });
    // Global stores the visible text in source. PA persists a structured send envelope in body.
    const replies = this.db.prepare(`SELECT target,substr(CASE
        WHEN source IS NOT NULL THEN json_extract(source,'$.text')
        WHEN json_valid(body) THEN json_extract(body,'$.text')
        ELSE body END,1,320) AS text FROM publications
      WHERE agent_id=? AND state='confirmed' AND substr(id,1,?)=?
        AND target IN (SELECT value FROM json_each(?))
      ORDER BY rowid DESC LIMIT 3`).all(agent,session.length+1,session+':',JSON.stringify(messages.map(m => m.target)));
    return JSON.stringify({recent_messages:messages.reverse(),confirmed_replies:replies.reverse()});
  }

  /** Locate the interrupted turn's committed messages without replaying text or granting fresh authority. */
  restartSources(agentId: string, session: string, turn: number): {target: string; message_id: string}[] {
    return this.db.prepare(`SELECT i.target,i.message_id FROM ingestions g JOIN inbox i ON i.seq=g.seq
      WHERE g.session_id=? AND g.turn=? AND i.agent_id=? AND i.consumed=1
        AND NOT coalesce(json_extract(i.payload,'$.metadata.pa_observation'),0)
        AND NOT EXISTS (SELECT 1 FROM scope_cancelled c WHERE c.agent_id=i.agent_id AND c.message_id=i.message_id)
      ORDER BY i.seq`).all(session,turn,agentId) as {target:string;message_id:string}[];
  }

  reviewTargets(session: string, turn: number): string[] {
    return (this.db.prepare('SELECT DISTINCT i.target FROM inbox i JOIN ingestions g ON g.seq=i.seq WHERE g.session_id=? AND g.turn=? AND i.consumed=1').all(session, turn) as { target: string }[]).map(row => row.target);
  }

  /** Record eligible plain-text unread inbox rows shown in a read_messages result for durable commit.
   *
   * Args:
   *   agent: Trusted product Agent identity.
   *   session: Execution session receiving the read_messages result.
   *   call: Durable tool call identity.
   *   rawResult: Unprojected query result containing canonical message_ids and completeness flags.
   *   projectedResult: Exact model-visible JSON object whose serialized text DSH commits.
   */
  recordQueryRead(agent: string, session: string, call: string, rawResult: unknown, projectedResult: unknown): void {
    if (!rawResult || typeof rawResult !== 'object' || Array.isArray(rawResult)) return;
    const rawMessages = (rawResult as { messages?: unknown }).messages;
    if (!Array.isArray(rawMessages) || !rawMessages.length) return;
    const seenSeq = new Set<number>();
    const selected: Fragment[] = [];
    for (const item of rawMessages) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const msg = item as { message_id?: unknown; complete_message?: unknown };
      if (typeof msg.message_id !== 'string' || !msg.message_id || msg.complete_message === false) continue;
      const row = this.db.prepare(`SELECT seq, target, payload FROM inbox
        WHERE agent_id=? AND message_id=? AND consumed=0 AND review_state='admitted'
          AND coalesce(json_extract(payload,'$.metadata.personal_unclassified'),0)=0`).get(agent, msg.message_id) as { seq: number; target: string; payload: string } | undefined;
      if (!row || seenSeq.has(row.seq)) continue;
      const input = JSON.parse(row.payload) as RelayInput;
      // High-risk, private-interaction, multi-part, or attachment/image items must still be read via inbox(read).
      if (input.metadata.personal_actor_risk) continue;
      if (Array.isArray(input.metadata.interaction_contexts) && input.metadata.interaction_contexts.length > 0) continue;
      const parts = this.parts(input, row.seq);
      if (parts.length !== 1) continue;
      if (parts[0]!.some(block => typeof block.content_type === 'string' && isRasterImageMime(block.content_type))) continue;
      if (this.db.prepare('SELECT 1 FROM fragments WHERE seq=? AND part=0').get(row.seq)) continue;
      seenSeq.add(row.seq);
      selected.push({ seq: row.seq, part: 0 });
    }
    if (!selected.length) return;
    const body = JSON.stringify(projectedResult);
    const digest = hash(body);
    this.db.prepare('INSERT OR REPLACE INTO query_reads(session_id,call_id,fragments,digest,body) VALUES(?,?,?,?,?)').run(session, call, JSON.stringify(selected), digest, body);
  }

  /** Return canonical source refs committed by a read_messages call, if any. */
  committedQuerySources(session: string, call: string): { conversation_id: string; message_id: string; complete_message: boolean }[] | undefined {
    const row = this.db.prepare('SELECT fragments FROM query_reads WHERE session_id=? AND call_id=?').get(session, call) as { fragments: string } | undefined;
    if (!row) return undefined;
    const fragments = JSON.parse(row.fragments) as Fragment[];
    const refs: { conversation_id: string; message_id: string; complete_message: boolean }[] = [];
    for (const fragment of fragments) {
      const entry = this.db.prepare('SELECT target, message_id FROM inbox WHERE seq=?').get(fragment.seq) as { target: string; message_id: string } | undefined;
      if (!entry) continue;
      refs.push({ conversation_id: splitThreadTarget(entry.target).base, message_id: entry.message_id, complete_message: true });
    }
    return refs;
  }

  /** Find saved reads (inbox or read_messages) that could still consume an unread fragment in the destination. */
  pendingReadCalls(session: string, targets: string[]): string[] {
    return (this.db.prepare(`SELECT call_id FROM (
      SELECT session_id, call_id, fragments FROM reads
      UNION ALL
      SELECT session_id, call_id, fragments FROM query_reads
    ) r WHERE session_id=? AND EXISTS (
      SELECT 1 FROM json_each(r.fragments) fragment JOIN inbox i ON i.seq=json_extract(fragment.value,'$.seq')
      LEFT JOIN fragments f ON f.seq=i.seq AND f.part=json_extract(fragment.value,'$.part')
      WHERE i.attention=1 AND i.consumed=0 AND f.seq IS NULL AND i.target IN (SELECT value FROM json_each(?))
    )`).all(session, JSON.stringify(targets)) as {call_id: string}[]).map(row => row.call_id);
  }
  completedInputs(session: string, turn: number): { seq: number; input: RelayInput }[] {
    return (this.db.prepare('SELECT i.seq,i.payload FROM inbox i JOIN ingestions g ON g.seq=i.seq LEFT JOIN receipts r ON r.seq=i.seq WHERE g.session_id=? AND g.turn=? AND r.seq IS NULL').all(session, turn) as { seq: number; payload: string }[]).map(row => ({ seq: row.seq, input: JSON.parse(row.payload) as RelayInput }));
  }
  confirmReceipt(seq: number, status: string): void { this.db.prepare('INSERT OR REPLACE INTO receipts VALUES(?,?)').run(seq, status); }
  /** Match the exact committed tool body, never a summary, truncation, or failed call. */
  commitRead(session: string, call: string, content: { type: string; text?: string; contextItemId?: string }[], isError: boolean, turn?: number): boolean {
    if (isError) return false;
    const read = this.db.prepare('SELECT fragments,digest FROM reads WHERE session_id=? AND call_id=?').get(session, call) as { fragments: string; digest: string } | undefined;
    if (read) {
      const prepared = this.db.prepare('SELECT digest FROM read_content WHERE session_id=? AND call_id=?').get(session, call) as { digest: string } | undefined;
      if(prepared){
        const digest=prepared.digest.startsWith('[')?JSON.stringify(content.map(block=>hash(JSON.stringify(block)))):hash(JSON.stringify(content));
        if(prepared.digest!==digest)return false;
      } else if(this.imageReferences(session,call).length || read.digest!==hash(content.filter(block=>block.type==='text').map(block=>block.text??'').join('')))return false;
      return this.commitFragments(session, JSON.parse(read.fragments) as Fragment[], turn);
    }
    const queryRead = this.db.prepare('SELECT fragments,digest FROM query_reads WHERE session_id=? AND call_id=?').get(session, call) as { fragments: string; digest: string } | undefined;
    if (!queryRead) return false;
    const allText = content.filter(block => block.type === 'text').map(block => block.text ?? '').join('');
    const coreText = content.filter(block => block.type === 'text' && !block.contextItemId).map(block => block.text ?? '').join('');
    if (queryRead.digest !== hash(allText) && queryRead.digest !== hash(coreText)) return false;
    return this.commitFragments(session, JSON.parse(queryRead.fragments) as Fragment[], turn, true);
  }
  private commitFragments(session: string, fragments: Fragment[], turn?: number, requireAdmitted = false): boolean {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      let committedAny = false;
      for (const fragment of fragments) {
        const row = this.db.prepare('SELECT seq,target,payload,review_state,consumed FROM inbox WHERE seq=?').get(fragment.seq) as { seq: number; target: string; payload: string; review_state: string; consumed: number } | undefined;
        // Older revocations can leave saved reads behind; reject their entire consumption.
        if (!row) { this.db.exec('ROLLBACK'); return false; }
        if (requireAdmitted && row.review_state !== 'admitted') continue;
        this.db.prepare('INSERT OR IGNORE INTO fragments VALUES(?,?)').run(fragment.seq, fragment.part);
        if (splitThreadTarget(row.target).root) {
          this.db.prepare('INSERT OR IGNORE INTO inbox_seen_threads VALUES(?,?)').run(session, row.target);
        }
        const count = (this.db.prepare('SELECT count(*) AS n FROM fragments WHERE seq=?').get(fragment.seq) as { n: number }).n;
        if (count === this.parts(JSON.parse(row.payload) as RelayInput, row.seq).length) {
          if (row.consumed === 0) committedAny = true;
          this.db.prepare('UPDATE inbox SET consumed=1 WHERE seq=?').run(fragment.seq);
          if (turn !== undefined) this.db.prepare('INSERT OR IGNORE INTO ingestions VALUES(?,?,?)').run(fragment.seq, session, turn);
        }
      }
      this.db.exec('COMMIT');
      return requireAdmitted ? committedAny : true;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  /** Read durable product processing positions for one root and its children. */
  workCheckpoints(rootSessionId:string):Record<string,WorkCheckpoint> {
    return Object.fromEntries((this.db.prepare('SELECT session_id,checkpoint FROM work_checkpoints WHERE root_session_id=?').all(rootSessionId) as {session_id:string;checkpoint:string}[])
      .map(row=>[row.session_id,JSON.parse(row.checkpoint) as WorkCheckpoint]));
  }
  /** Look up one durable execution position without loading its siblings. */
  workCut(sessionId:string):WorkCheckpoint|undefined {
    const row=this.db.prepare('SELECT checkpoint FROM work_checkpoints WHERE session_id=?').get(sessionId) as {checkpoint:string}|undefined;
    return row ? JSON.parse(row.checkpoint) as WorkCheckpoint : undefined;
  }

  /** Read the child events still needed to pair its open logical turn. */
  workOpenEvents(sessionId: string): RuntimeEvent[] {
    return (this.db.prepare('SELECT event FROM work_open_events WHERE session_id=? ORDER BY seq').all(sessionId) as {event:string}[])
      .map(row=>JSON.parse(row.event) as RuntimeEvent);
  }

  /** Commit display facts and their processing cut in one local transaction.
   *
   * Args:
   *   sessionId: Execution whose own events were processed.
   *   checkpoint: Position covered by the supplied projection facts.
   *   events: Product facts carrying their stable source identities.
   *   native: Newly received child events, kept only while their logical turn is open.
   *   positioned: Root facts with their native position, for merging pending delivery facts.
   */
  commitWork(sessionId:string,checkpoint:WorkCheckpoint,events:WorkDraft[],native?: RuntimeEvent[],positioned: {seq: number; event: WorkDraft}[] = []):void {
    if (this.deletedSession(checkpoint.rootSessionId)) return;
    writeTransaction(this.db, () => {
      for(const event of events)this.append(event);
      const waiting = sessionId === checkpoint.rootSessionId ? this.db.prepare('SELECT seq,event FROM work_waiting_facts WHERE session_id=? AND seq<=? ORDER BY seq,rowid')
        .all(sessionId, checkpoint.throughSeq) as {seq: number; event: string}[] : [];
      let next = 0;
      for (const fact of positioned) {
        while (waiting[next] && waiting[next]!.seq < fact.seq) this.append(JSON.parse(waiting[next++]!.event) as WorkDraft);
        this.append(fact.event);
      }
      while (waiting[next]) this.append(JSON.parse(waiting[next++]!.event) as WorkDraft);
      if (waiting.length) this.db.prepare('DELETE FROM work_waiting_facts WHERE session_id=? AND seq<=?').run(sessionId, checkpoint.throughSeq);
      if (native) {
        this.db.prepare('DELETE FROM work_open_events WHERE session_id=? AND seq<?').run(sessionId,checkpoint.replayFrom);
        const put=this.db.prepare('INSERT OR REPLACE INTO work_open_events VALUES(?,?,?)');
        for (const event of native) if (event.seq>=checkpoint.replayFrom) put.run(sessionId,event.seq,JSON.stringify(event));
      }
      this.db.prepare('INSERT INTO work_checkpoints VALUES(?,?,?) ON CONFLICT(session_id) DO UPDATE SET root_session_id=excluded.root_session_id,checkpoint=excluded.checkpoint WHERE checkpoint!=excluded.checkpoint')
        .run(sessionId,checkpoint.rootSessionId,JSON.stringify(checkpoint));
    });
  }
  /** Keep incomplete reconciliation visible across a Node crash. */
  workPending(rootSessionId:string,pending:boolean,childrenOnly = false):void {
    if (this.deletedSession(rootSessionId)) return;
    if (pending && childrenOnly) this.childOnlyRecovery.add(rootSessionId);
    else this.childOnlyRecovery.delete(rootSessionId);
    this.db.prepare('INSERT INTO work_recovery VALUES(?,?) ON CONFLICT(root_session_id) DO UPDATE SET pending=excluded.pending WHERE pending!=excluded.pending').run(rootSessionId,Number(pending));
  }
  /** Report each settled Agent's last journal event while its peers catch up.
   *
   * Args:
   *   agents: Configured Work producers on this node.
   *   ownerOf: Resolve a durable recovery root to its Agent.
   * Returns:
   *   Agent IDs whose processing has settled and the ACK each one requires.
   */
  readyWorkAgents(agents: string[], ownerOf: (session: string) => string | undefined): Record<string, WorkReadyCut> {
    const pending = new Set<string>();
    const childOnly = new Set<string>();
    for (const {root_session_id} of this.db.prepare('SELECT root_session_id FROM work_recovery WHERE pending=1').all()) {
      const agent = ownerOf(String(root_session_id));
      if (!agent) return {};
      if (this.childOnlyRecovery.has(String(root_session_id))) childOnly.add(agent);
      else pending.add(agent);
    }
    for (const row of this.db.prepare("SELECT DISTINCT json_extract(event,'$.root_agent_id') AS agent FROM work_waiting_facts").all())
      pending.add(String(row.agent));
    const last = this.db.prepare("SELECT seq FROM journal WHERE json_extract(event,'$.root_agent_id')=? ORDER BY seq DESC LIMIT 1");
    return Object.fromEntries(agents.filter(agent => !pending.has(agent)).map(agent => {
      const through = Number(last.get(agent)?.seq ?? 0);
      return [agent, childOnly.has(agent) ? {main: through} : through];
    }));
  }
  get workProcessingPending():boolean {
    return !!this.db.prepare('SELECT 1 FROM work_recovery WHERE pending=1 UNION ALL SELECT 1 FROM work_waiting_facts LIMIT 1').get();
  }
  /** Keep delivery facts behind their native Work position so they cannot create a newer turn first. */
  appendAfterWork(event: WorkDraft, seq?: number): void {
    if (typeof event.root_agent_id === 'string' && event.root_agent_id && this.deletedAgent(event.root_agent_id)) return;
    const bounded = this.boundPayloads ? boundWorkEventForStorage(event) : event;
    // Validate the exact serialized envelope before any SQLite query or deferred insert so malformed drafts fail fast.
    decodeWorkEvent(JSON.parse(JSON.stringify({ ...bounded, seq: 1 })));
    if (seq === undefined || (this.workCut(event.session_id)?.throughSeq ?? -1) >= seq) this.append(event);
    else this.db.prepare('INSERT OR IGNORE INTO work_waiting_facts VALUES(?,?,?,?)').run(event.session_id, seq, event.event_id, JSON.stringify(event));
  }
  /** Return whether an event_id has already been persisted in journal or durable work dedup. */
  hasWorkEvent(eventId: string): boolean {
    return Boolean(
      this.db.prepare('SELECT 1 FROM journal WHERE event_id=?').get(eventId)
        || this.workStore.hasDedupEvent(eventId),
    );
  }
  append(event: WorkDraft): void {
    let appendedEvent: WorkJournalEvent | null = null;
    writeTransaction(this.db, () => {
      if (typeof event.root_agent_id === 'string' && event.root_agent_id && this.deletedAgent(event.root_agent_id)) return;
      if (typeof event.event_id === 'string' && event.event_id && this.hasWorkEvent(event.event_id)) return;
      const bounded = this.boundPayloads ? boundWorkEventForStorage(event) : event;
      const seq = this.journalSeq + 1;
      const body = JSON.stringify({ ...bounded, seq });
      const decoded = decodeWorkEvent(JSON.parse(body));
      this.db.prepare('INSERT INTO journal(seq,event_id,event,observed_at) VALUES(?,?,?,?)').run(
        seq,
        event.event_id,
        body,
        decoded.event.observed_at ?? null,
      );
      this.db
        .prepare('INSERT INTO metadata VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=max(CAST(metadata.value AS INTEGER),CAST(excluded.value AS INTEGER))')
        .run('journal_seq', String(seq));
      this.workStore.project(decoded, this.workStore.nextProjectionSeq(seq));
      appendedEvent = decoded.event;
    });
    if (appendedEvent && this.journalListeners.size > 0) {
      const emitted = appendedEvent;
      queueMicrotask(() => {
        for (const listener of this.journalListeners) {
          try { listener(emitted); } catch { /* Observer errors must never disrupt journal writes. */ }
        }
      });
    }
  }
  /** Follow explicit main-session switches. Backed by permanent node_work_sessions + journal. */
  runtimePredecessors(sessionId: string): string[] {
    const fromStore = this.workStore.runtimePredecessors(sessionId);
    if (fromStore.length > 0) return fromStore;
    const result: string[] = [];
    const registration = this.db.prepare("SELECT json_extract(event,'$.payload.supersedes_session_id') predecessor FROM journal WHERE event_id=?");
    for (let id = sessionId; ; ) {
      const row = registration.get(id + ':registered');
      if (typeof row?.predecessor !== 'string') break;
      result.push(row.predecessor);
      id = row.predecessor;
    }
    return result;
  }
  journal(after: number, limit = 100): WorkJournalEvent[] {
    const rows = this.db.prepare('SELECT seq,event_id,event FROM journal WHERE seq>? ORDER BY seq LIMIT ?').all(after, limit);
    return rows.map(row => {
      const seq = Number(row.seq);
      const eventId = String(row.event_id ?? '');
      try {
        const decoded = decodeWorkEvent(JSON.parse(String(row.event))).event;
        if (decoded.seq !== seq) throw new Error(`seq mismatch: expected ${seq}, got ${decoded.seq}`);
        return decoded;
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : String(cause);
        throw new WorkJournalCorruptError(seq, eventId, reason, { cause });
      }
    });
  }
  /** Read durable WorkJournalEvents for a single root Agent using the `journal_root_agent` index. */
  agentJournal(rootAgentId: string, options: { afterSeq?: number; limit?: number; tail?: boolean } = {}): WorkJournalEvent[] {
    if (this.deletedAgent(rootAgentId)) return [];
    const limit = Math.max(1, Math.min(options.limit ?? 2000, 10_000));
    const rows = options.tail
      ? this.db.prepare(
          `SELECT seq,event FROM journal
           WHERE json_extract(event,'$.root_agent_id')=? AND json_extract(event,'$.type')!=?
           ORDER BY seq DESC LIMIT ?`,
        ).all(rootAgentId, workRedactedType, limit).reverse()
      : this.db.prepare(
          `SELECT seq,event FROM journal
           WHERE json_extract(event,'$.root_agent_id')=? AND json_extract(event,'$.type')!=? AND seq>?
           ORDER BY seq ASC LIMIT ?`,
        ).all(rootAgentId, workRedactedType, options.afterSeq ?? 0, limit);
    const events: WorkJournalEvent[] = [];
    for (const row of rows) {
      try {
        events.push(decodeWorkEvent(JSON.parse(String(row.event))).event);
      } catch {
        // Skip malformed legacy records in read-only local projection.
      }
    }
    return events;
  }
  /** Read durable session metadata events (`session_registered` / `session_linked` / `worker_state`) for one root Agent regardless of tail window depth. */
  agentSessionMetaJournal(rootAgentId: string): WorkJournalEvent[] {
    if (this.deletedAgent(rootAgentId)) return [];
    const rows = this.db.prepare(
      `SELECT seq,event FROM journal
       WHERE json_extract(event,'$.root_agent_id')=?
         AND json_extract(event,'$.type') IN ('session_registered','session_linked','worker_state')
       ORDER BY seq ASC`,
    ).all(rootAgentId);
    const events: WorkJournalEvent[] = [];
    for (const row of rows) {
      try {
        events.push(decodeWorkEvent(JSON.parse(String(row.event))).event);
      } catch {
        // Skip malformed legacy records in read-only local projection.
      }
    }
    return events;
  }
  /** Read durable WorkJournalEvents scoped to a single session of a root Agent (supports pagination & item lookup beyond global tail windows). */
  sessionJournal(rootAgentId: string, sessionId: string, options: { limit?: number; beforeSeq?: number } = {}): WorkJournalEvent[] {
    if (this.deletedAgent(rootAgentId)) return [];
    const limit = Math.max(1, Math.min(options.limit ?? 10_000, 50_000));
    const rows = options.beforeSeq !== undefined
      ? this.db.prepare(
          `SELECT seq,event FROM journal
           WHERE json_extract(event,'$.root_agent_id')=?
             AND json_extract(event,'$.session_id')=?
             AND json_extract(event,'$.type')!=?
             AND seq<?
           ORDER BY seq DESC LIMIT ?`,
        ).all(rootAgentId, sessionId, workRedactedType, options.beforeSeq, limit).reverse()
      : this.db.prepare(
          `SELECT seq,event FROM journal
           WHERE json_extract(event,'$.root_agent_id')=?
             AND json_extract(event,'$.session_id')=?
             AND json_extract(event,'$.type')!=?
           ORDER BY seq DESC LIMIT ?`,
        ).all(rootAgentId, sessionId, workRedactedType, limit).reverse();
    const events: WorkJournalEvent[] = [];
    for (const row of rows) {
      try {
        events.push(decodeWorkEvent(JSON.parse(String(row.event))).event);
      } catch {
        // Skip malformed legacy records in read-only local projection.
      }
    }
    return events;
  }
  get journalSeq(): number {
    const rawMax = Number((this.db.prepare('SELECT coalesce(max(seq),0) seq FROM journal').get() as { seq: number }).seq);
    const metaMax = Number((this.db.prepare('SELECT value FROM metadata WHERE key=?').get('journal_seq') as { value: string } | undefined)?.value ?? 0);
    return Math.max(rawMax, metaMax);
  }
  get journalFloor(): number {
    return Number((this.db.prepare('SELECT value FROM metadata WHERE key=?').get('journal_floor') as { value: string } | undefined)?.value ?? 0);
  }
  get throughSeq(): number { return Number((this.db.prepare('SELECT value FROM metadata WHERE key=?').get('through') as { value: string } | undefined)?.value ?? 0); }
  acknowledge(seq: number): void { this.db.prepare('INSERT INTO metadata VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('through', String(seq)); }
  /** Enforce per-agent projection quotas (500 turns / 25 MiB) and 3-day acked raw journal pruning. */
  pruneWorkStorage(options?: Parameters<NodeWorkStore['prune']>[1]): NodeWorkPruneStats {
    const stats = writeTransaction(this.db, () => this.workStore.prune(this.throughSeq, options));
    if (stats.prunedTurns > 0 || stats.prunedJournalRows > 0) {
      reclaimSqliteSpace(this.db, { force: true });
    }
    return stats;
  }
  /**
   * Recover cleanly when a restored IM center's cursor falls behind our pruned journal_floor:
   * mints a fresh journal_id & transport seq starting at 1 while preserving monotonic node_work_* local_seq.
   */
  rolloverJournal(): string {
    return writeTransaction(this.db, () => this.rolloverJournalLocked([]));
  }
  /**
   * Quarantine corrupt or server-rejected unacknowledged journal rows into `work_journal_quarantine`
   * and roll over to a fresh journal_id carrying over all remaining valid unacknowledged events.
   *
   * Args:
   *   throughSeq: Highest sequence already confirmed by IM on the current journal.
   *   rejectedReasons: Optional map of seq -> rejection reason for rows rejected by IM.
   * Returns:
   *   Quarantined entries, active journal ID after recovery, and count of retained unacknowledged events.
   */
  quarantineCorruptJournal(
    throughSeq: number,
    rejectedReasons?: ReadonlyMap<number, string>,
  ): { quarantined: QuarantinedWorkJournalEntry[]; journalId: string; retainedCount: number } {
    return writeTransaction(this.db, () => {
      const rows = this.db
        .prepare('SELECT seq,event_id,event FROM journal WHERE seq>? ORDER BY seq ASC')
        .all(throughSeq) as { seq: number; event_id: string | null; event: string }[];
      const quarantined: QuarantinedWorkJournalEntry[] = [];
      const valid: WorkJournalEvent[] = [];
      const quarantinedAt = new Date(this.clockNow()).toISOString();
      const insertQuarantine = this.db.prepare(
        'INSERT INTO work_journal_quarantine(journal_id,seq,event_id,raw_event,reason,quarantined_at) VALUES(?,?,?,?,?,?)',
      );
      for (const row of rows) {
        const seq = Number(row.seq);
        const eventId = String(row.event_id ?? '');
        const rawEvent = String(row.event ?? '');
        const explicitReason = rejectedReasons?.get(seq);
        if (explicitReason) {
          const entry: QuarantinedWorkJournalEntry = {
            journal_id: this.journalId, seq, event_id: eventId, raw_event: rawEvent, reason: explicitReason, quarantined_at: quarantinedAt,
          };
          insertQuarantine.run(entry.journal_id, entry.seq, entry.event_id, entry.raw_event, entry.reason, entry.quarantined_at);
          quarantined.push(entry);
          continue;
        }
        try {
          const decoded = decodeWorkEvent(JSON.parse(rawEvent)).event;
          if (decoded.seq !== seq) throw new Error(`seq mismatch: expected ${seq}, got ${decoded.seq}`);
          if (decoded.type === workRedactedType || this.deletedAgent(decoded.root_agent_id)) continue;
          valid.push(decoded);
        } catch (cause) {
          const reason = cause instanceof Error ? cause.message : String(cause);
          const entry: QuarantinedWorkJournalEntry = {
            journal_id: this.journalId, seq, event_id: eventId, raw_event: rawEvent, reason, quarantined_at: quarantinedAt,
          };
          insertQuarantine.run(entry.journal_id, entry.seq, entry.event_id, entry.raw_event, entry.reason, entry.quarantined_at);
          quarantined.push(entry);
        }
      }
      if (!quarantined.length) return { quarantined: [], journalId: this.journalId, retainedCount: valid.length };
      const journalId = this.rolloverJournalLocked(valid);
      return { quarantined, journalId, retainedCount: valid.length };
    });
  }
  /** Count retained quarantines without reading private event bodies. */
  get quarantinedCount(): number {
    return Number(this.db.prepare('SELECT COUNT(*) AS n FROM work_journal_quarantine').get()!.n);
  }

  /** Read quarantined journal rows for diagnostics and audit tests. */
  quarantinedJournalEvents(): QuarantinedWorkJournalEntry[] {
    return this.db
      .prepare('SELECT journal_id,seq,event_id,raw_event,reason,quarantined_at FROM work_journal_quarantine ORDER BY id ASC')
      .all() as unknown as QuarantinedWorkJournalEntry[];
  }
  private rolloverJournalLocked(carryOver: readonly WorkJournalEvent[]): string {
    const nextJournalId = randomUUID();
    this.db.prepare('DELETE FROM journal').run();
    this.db.prepare('INSERT INTO metadata VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('journal', nextJournalId);
    this.db.prepare('INSERT INTO metadata VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('through', '0');
    this.db.prepare('INSERT INTO metadata VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('journal_seq', '0');
    this.db.prepare('INSERT INTO metadata VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('journal_floor', '0');
    // Re-seed durable session registrations so IM knows all active/retired sessions on the new journal.
    const forbiddenSessions = new Set(
      (this.db.prepare(
        `SELECT json_extract(raw_event,'$.root_agent_id') root_agent_id, json_extract(raw_event,'$.session_id') session_id
         FROM work_journal_quarantine
         WHERE reason='scope_not_allowed' AND json_valid(raw_event)=1 AND json_extract(raw_event,'$.type')='session_registered'`,
      ).all() as { root_agent_id: string | null; session_id: string | null }[])
        .filter(row => typeof row.root_agent_id === 'string' && typeof row.session_id === 'string')
        .map(row => JSON.stringify([row.root_agent_id, row.session_id])),
    );
    const sessions = this.workStore.allRegisteredSessions();
    let seq = 0;
    const insertJournal = this.db.prepare('INSERT INTO journal(seq,event_id,event,observed_at) VALUES(?,?,?,?)');
    for (const s of sessions) {
      if (this.deletedAgent(s.root_agent_id)) continue;
      // Avoid re-seeding a registration that IM already rejected permanently with 403 scope_not_allowed.
      if (forbiddenSessions.has(JSON.stringify([s.root_agent_id, s.session_id]))) continue;
      if (!['global_main', 'subagent', 'workflow', 'cron'].includes(s.scope)) continue;
      let payload: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(s.payload);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
        payload = parsed as Record<string, unknown>;
      } catch {
        continue;
      }
      const nextSeq = seq + 1;
      const ev: WorkJournalEvent = {
        seq: nextSeq,
        event_id: `${s.session_id}:registered:${nextJournalId.slice(0, 8)}`,
        root_agent_id: s.root_agent_id,
        session_id: s.session_id,
        type: 'session_registered',
        observed_at: s.updated_at,
        payload: { ...payload, scope: s.scope },
      };
      try {
        const body = JSON.stringify(ev);
        decodeWorkEvent(JSON.parse(body));
        insertJournal.run(nextSeq, ev.event_id, body, ev.observed_at ?? null);
        seq = nextSeq;
      } catch {
        // Never poison a fresh journal with corrupted historical session metadata.
      }
    }
    for (const ev of carryOver) {
      if (ev.type === workRedactedType || this.deletedAgent(ev.root_agent_id)) continue;
      const nextSeq = seq + 1;
      const renumbered: WorkJournalEvent = { ...ev, seq: nextSeq };
      const body = JSON.stringify(renumbered);
      decodeWorkEvent(JSON.parse(body));
      insertJournal.run(nextSeq, renumbered.event_id, body, renumbered.observed_at ?? null);
      seq = nextSeq;
    }
    if (seq > 0) {
      this.db.prepare('INSERT INTO metadata VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('journal_seq', String(seq));
    }
    const projSeq = Number((this.db.prepare('SELECT value FROM metadata WHERE key=?').get('projection_seq') as { value: string } | undefined)?.value ?? 0);
    this.db.prepare('INSERT INTO metadata VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('projection_seq_base', String(Math.max(0, projSeq - seq)));
    this.journalId = nextJournalId;
    return nextJournalId;
  }
  publication(id: string): { target: string; body: string; state: string; result: string | null; source: string | null } | undefined { return this.db.prepare('SELECT target,body,state,result,source FROM publications WHERE id=?').get(id) as { target: string; body: string; state: string; result: string | null; source: string | null } | undefined; }
  /** Read uncertain sends owned by this execution session without replaying them. */
  /** Find the current incident attempt, preserving uncertain delivery across wording changes. */
  incidentPublication(prefix: string): ({id:string} & NonNullable<ReturnType<InboxStore['publication']>>) | undefined {
    return this.db.prepare('SELECT id,target,body,state,result,source FROM publications WHERE id=? OR substr(id,1,?)=? ORDER BY rowid DESC LIMIT 1').get(prefix,prefix.length+1,prefix+':') as ReturnType<InboxStore['incidentPublication']>;
  }
  pendingPublications(session: string): {id:string;target:string;body:string;state:string;source:string|null;updated_at:number|null}[] {
    return this.db.prepare("SELECT id,target,body,state,source,updated_at FROM publications WHERE state IN ('sending','unknown') AND substr(id,1,?)=?").all(session.length+1,`${session}:`) as {id:string;target:string;body:string;state:string;source:string|null;updated_at:number|null}[];
  }
  preparePublication(id: string, target: string, body: string, agentId?: string, source?: {turn?: number; seq?: number; threadRoot?:string; text: string; destination?:string}): void {
    const updatedAt = this.clockNow();
    this.db.prepare(`INSERT INTO publications(id,target,body,state,result,agent_id,source,updated_at) VALUES(?,?,?,'prepared',NULL,?,?,?)
      ON CONFLICT(id) DO UPDATE SET
        source=CASE WHEN publications.source IS NULL AND excluded.source IS NOT NULL THEN excluded.source ELSE publications.source END,
        updated_at=COALESCE(publications.updated_at, excluded.updated_at)`)
      .run(id, target, body, agentId ?? null, source ? JSON.stringify(source) : null, updatedAt);
  }
  settlePublication(id: string, state: string, result?: unknown): void {
    this.db.prepare('UPDATE publications SET state=?,result=?,updated_at=? WHERE id=?').run(state, result === undefined ? null : JSON.stringify(result), this.clockNow(), id);
  }
  /** Persist the send outcome and its future Work fact together, even when Work is still behind. */
  settlePublicationWithWork(id: string, state: string, result: unknown, event: WorkDraft, seq?: number): void {
    writeTransaction(this.db, () => {
      this.settlePublication(id, state, result);
      this.appendAfterWork(event, seq);
    });
  }
  close(): void { this.db.close(); }
}

function matchesRedactedMessageIds(expectedJson: string, actualJson: string, idField: 'id' | 'message_id'): boolean {
  try {
    const expected = JSON.parse(expectedJson) as { target?: unknown; messages?: unknown };
    const actual = JSON.parse(actualJson) as { target?: unknown; messages?: unknown };
    if (!expected || typeof expected !== 'object' || !actual || typeof actual !== 'object') return false;
    if (expected.target !== undefined && actual.target !== expected.target) return false;
    if (!Array.isArray(expected.messages) || !Array.isArray(actual.messages)) return false;
    if (expected.messages.length !== actual.messages.length) return false;
    for (let i = 0; i < expected.messages.length; i++) {
      const expItem = expected.messages[i] as Record<string, unknown> | null | undefined;
      const actItem = actual.messages[i] as Record<string, unknown> | null | undefined;
      if (!expItem || !actItem || typeof expItem[idField] !== 'string' || expItem[idField] !== actItem[idField]) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}
