import { chatHttp, type ChatSystemNotice } from '@nano/product-contracts/im-chat-http';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { formatStickerPreview, type ChatActor, type ChatAttachment, type ChatEvent, type ChatEventSourceProposal, type ChatHistoryMessage, type ChatMessage, type ChatPermission, type ChatProcessItem, type ChatProcessSummary, type ChatStreamFact, type ChatThinking, type ChatToolCall, type InteractionSnapshot, type MessageInteractive, type MessageSticker, type TaskCardRef } from '@nano/product-contracts';
import { externalAvatarId } from './identity.js';
import { MAX_MESSAGE_ATTACHMENTS } from './message-input.js';
import { lifecycle } from './agent-lifecycle.js';
import { projectFailureNoticeForViewer } from './agent-health.js';
import { isAgentDisableRequested } from './agent-status.js';
import { all, fail, now, one, transaction } from './context.js';

import { chatAllowed, type ProviderFacts } from './collaboration.js';
import { isExternalPeerInboundMessage } from './notification-projector.js';
import { discardThreadUnread, listUnread, recordThreadDelivery, threadAddressesAgent } from './threads.js';
import { unhideAndRestoreUnreadOnTerminalInTx, unhideForMessageInsertInTx } from './conversation-hidden.js';
import { readStoredThreadTitle, resolveThreadTitle } from './thread-titles.js';
import { syncMessageFts } from './lexical-search.js';

function publicSnapshot(json: string | null): InteractionSnapshot | null {
  if (!json) return null;
  let value: unknown;
  try { value = JSON.parse(json); } catch { return null; }
  const parsed = chatHttp.getMessageDetail.response.shape.message.shape.interaction_reply.safeParse(value);
  return parsed.success ? parsed.data ?? null : null;
}

/** Fixed SQLite columns are distinct from the public JSON projection. */
export interface MessageRecord {
  id:string; conversation_id:string; sender_user_id:string; sender_type:string; lifecycle_revision:number|null;
  content:string; attachments_json:string; sticker_json:string|null; task_cards_json:string|null; delivery_status:string; created_at:string; caller_idempotency_key:string|null;
  caller_payload_json:string|null; sender_display_name:string|null; sender_source_id:string|null; timezone:string|null;
  tool_calls_json:string|null; thinking_json:string|null; background_returns_json:string|null; reply_process_json:string|null;
  permission_request_json:string|null; token_usage_json:string|null; system_notice_json:string|null; interaction_reply_json:string|null;
  reply_to_json:string|null; attachment_annotation_json:string|null; thread_root_id:string|null;
  elapsed_ms:number|null; kernel_message_id:string|null; awaiting_permission_at:string|null;
}
interface MessageDelegation {agent_id:string;authorized_by:string;display_name:string;representation_operation_id:string|null}
interface MessageAgent {agent_id:string}
interface MessageAuthorName {display_name:string}
export interface PublicationRecord {dispatch_request_key:string;source_agent_id:string;target_kind:string;target_id:string;conversation_id:string;message_id:string;created_at:string}
interface MessageUser {id:string; username:string; display_name:string; is_stale?:number}
type HistoryRow = Omit<MessageRecord,'caller_payload_json'> & {
  tool_facts?: string|null; thinking_count?: number|null; background_return_count?: number|null; reply_process_counts?: string|null;
};
interface HistoryFacts extends MessageUser {
  avatar_variant: number|null; binding_id: string|null;
  has_delegation: number; has_replies: number; has_receipts: number; has_proposals: number; has_operation: number;
  has_credentials: number; has_interactive: number; has_relay: number; deleted_work: number;
}
export interface MessageMetadata {
  reply_to?:ChatMessage['reply_to'];
  attachment_annotation?:ChatMessage['attachment_annotation'];
  attachment_annotations?:ChatMessage['attachment_annotations'];
  sticker?:MessageSticker;
  task_cards?:TaskCardRef[];
  thread_root_id?:string;
  skipThreadDelivery?: boolean;
  trackReceipts?: boolean;
  pendingRelayAgents?: string[];
  provider_facts?: ProviderFacts;
  created_at?:string; sender_display_name?:string; sender_source_id?:string; timezone?:string|null;
  system_notice?:ChatSystemNotice|null; interactive?:unknown; interaction_reply?:InteractionSnapshot; publish?:boolean;
  personal_source?:{binding_id:string; agent_id:string; owner_user_id:string; display_name:string; operation_id?:string|null};
}
export interface MessageEventRecord {event_id:number; conversation_id:string; message_id:string|null; event_type:string; delivery_status:string; payload_json:string; created_at:string}
export interface MessageEventFrame {op:'event'; event_id:number; conversation_id:string; message_id:string|null; event_type:string; delivery_status:string; created_at:string; data:Record<string,unknown>}
export interface MessageRelayRecord {relay_task_id:string; target_node_id:string; conversation_id:string; message_id:string; payload_json:string; idempotency_key:string; status:string}
interface Ports {
  interactions:{message(id:string):MessageInteractive|null|undefined; record(id:string,cid:string,sender:string,input:unknown):unknown};
  agentUserId(agentId:string):string;
  agentWait?(root:string,session:string,turn:string,viewer:string):ChatMessage['agent_wait'];
  messageWait?(id:string, hasRelay?:boolean):ChatMessage['update_wait'];
  sanitizePreview?(text:string):string;
  publish(frame:MessageEventFrame, enabled:boolean):void;
  publishUnhidden?(conversationId:string, userIds:string[]):void;
}
export interface StreamMessageIdentity {id:string; conversation_id:string; sender_user_id:string; sender_type:string; lifecycle_revision:number|null; delivery_status:string; sender:{id:string}}

/** Derive human approval badges from durable decisions, preserving all native tool content. */
export function withHumanApproval(call:ChatToolCall, permissions:ChatPermission[]):ChatToolCall {
  const entry = permissions.findLast(item => item.call_id === call.id && item.status === 'resolved');
  const decision = entry?.decision;
  if (!decision) return call;
  if (decision === 'allow_once' && entry.decided_by) {
    return { ...call, approval: 'user_allow' };
  }
  if (decision === 'deny' && entry.decided_by) {
    return { ...call, approval: 'user_deny', reason: 'denied' };
  }
  if (decision === 'timed_out' || decision === 'timed-out' || decision === 'timeout' || decision === 'expired') {
    return { ...call, approval: 'approval_timed_out' };
  }
  if (decision === 'cancelled' || decision === 'canceled') {
    return { ...call, approval: 'approval_cancelled' };
  }
  if (decision === 'unavailable') {
    return { ...call, approval: 'approval_unavailable' };
  }
  return call;
}

function chatActor(user: MessageUser, profile?: {binding_id?: unknown; avatar_variant?: unknown}): ChatActor {
  const agent = user.username.startsWith('agent:');
  return {
    type: agent ? 'agent' : 'user', id: agent ? user.username.slice(6) : user.id,
    user_id: user.id, display_name: user.display_name, is_stale: user.is_stale ? true : null,
    ...(profile?.binding_id ? {role:'personal'} : {}),
    ...(typeof profile?.avatar_variant === 'number' ? {avatar_variant:profile.avatar_variant} : {}),
  };
}

function ordinaryClientIdempotencyKey(m: {
  sender_type: string;
  sender_source_id?: string | null;
  caller_idempotency_key?: string | null;
}): string | undefined {
  const key = m.caller_idempotency_key;
  if (
    m.sender_type !== 'user'
    || m.sender_source_id
    || !key
    || key.startsWith('shadow:')
    || key.startsWith('interaction:')
  ) return undefined;
  return key;
}

/** Own message SQL/JSON and projection; authorization and relay policy belong to callers. */
export class MessageRecords {
  private readonly deferredUnhidden = new Map<string, { conversationId: string; userIds: string[] }>();
  /** Bind persistence to the existing interaction owner and event delivery hooks. */
  constructor(private readonly db:DatabaseSync,private readonly ports:Ports) {}
  /** Take and clear any post-commit unhide recipients recorded during a deferred-publish insert. */
  takeDeferredUnhidden(messageId: string): { conversationId: string; userIds: string[] } | undefined {
    const entry = this.deferredUnhidden.get(messageId);
    if (entry) this.deferredUnhidden.delete(messageId);
    return entry;
  }
  /** Read the fixed storage row; return undefined when the identity is absent. */
  find(id:string):MessageRecord|undefined {return this.db.prepare('SELECT * FROM messages WHERE id=?').get(id) as unknown as MessageRecord|undefined;}
  /** Read a scoped send attempt without comparing or normalizing its immutable payload. */
  attempt(cid:string,key:string):MessageRecord|undefined {return this.db.prepare('SELECT * FROM messages WHERE conversation_id=? AND caller_idempotency_key=?').get(cid,key) as unknown as MessageRecord|undefined;}
  /** Project the stored author while preserving personal-Agent attribution. */
  actor(u:MessageUser, loadedProfile?: {avatar_variant?: unknown; binding_id?: unknown}):ChatActor {
    const profile = loadedProfile ?? (u.username.startsWith('agent:')
      ? this.db.prepare('SELECT a.avatar_variant,b.binding_id FROM agent_profiles a LEFT JOIN personal_agent_bindings b ON b.agent_id=a.agent_id WHERE a.agent_id=?').get(u.username.slice(6))
      : undefined);
    return chatActor(u, profile);
  }
  /** Persist original event data, then invoke the existing publish/wake policy.
   * Args:
   *   publish: False suppresses immediate broadcast; the durable event remains replayable.
   */
  event(id:string,messageId:string|null,type:string,data:object,status='completed',publish=true):MessageEventFrame {
    const topic = (data as {thread_root_message_id?:string}).thread_root_message_id
      ?? (messageId ? this.find(messageId)?.thread_root_id : undefined);
    const notify = topic && messageId && this.db.prepare("SELECT 1 FROM conversations WHERE id=? AND type='group'").get(id)
      ? this.db.prepare('SELECT user_id FROM thread_deliveries WHERE message_id=?').all(messageId).map(row=>row.user_id) : undefined;
    const at=now(),payload={...(topic ? {thread_root_message_id:topic} : {}),...(notify ? {thread_notify_user_ids:notify} : {}),created_at:at,delivery_status:status,conversation_id:id,...(messageId?{message_id:messageId}:{}),...data};
    const result=this.db.prepare('INSERT INTO conversation_events(conversation_id,message_id,event_type,delivery_status,payload_json,created_at) VALUES(?,?,?,?,?,?)').run(id,messageId,type,status,JSON.stringify(payload),at);
    const frame:MessageEventFrame={op:'event',event_id:Number(result.lastInsertRowid),conversation_id:id,message_id:messageId,event_type:type,delivery_status:status,created_at:at,data:{...payload,event_id:Number(result.lastInsertRowid)}};
    this.ports.publish(frame,publish);return frame;
  }
  /** Persist a selected chat event with its type-associated data. */
  chatEvent(cid:string,mid:string|null,event:ChatEvent,status='completed',publish=true):MessageEventFrame {return this.event(cid,mid,event.type,event.data,status,publish);}
  /** Read the event committed with an existing message for post-commit publication. */
  createdEvent(id:string):MessageEventRecord {return this.db.prepare("SELECT * FROM conversation_events WHERE message_id=? AND event_type='message.created'").get(id) as unknown as MessageEventRecord;}
  /** Read already queued deliveries; recipient eligibility is checked by RelayDelivery. */
  queuedRelays(id:string):MessageRelayRecord[] {return this.db.prepare("SELECT * FROM relay_tasks WHERE message_id=? AND status='queued'").all(id) as unknown as MessageRelayRecord[];}
  /** Read the immutable receipt used by explicit Agent publication retries. */
  publication(key:string):PublicationRecord|undefined {return this.db.prepare('SELECT * FROM agent_message_dispatch_log WHERE dispatch_request_key=?').get(key) as unknown as PublicationRecord|undefined;}
  /** Persist an explicit publication receipt inside the caller's message transaction. */
  savePublication(record:PublicationRecord):void {this.db.prepare('INSERT INTO agent_message_dispatch_log VALUES(?,?,?,?,?,?,?)').run(record.dispatch_request_key,record.source_agent_id,record.target_kind,record.target_id,record.conversation_id,record.message_id,record.created_at);}
  /** Freeze the ordinary-send fingerprint within the message transaction. */
  saveAttempt(id:string,payload:string):void {this.db.prepare('UPDATE messages SET caller_payload_json=? WHERE id=?').run(payload,id);}
  /** Preserve native background results without normalizing provider contents. */
  background(id:string,items:unknown[]):void {this.db.prepare('UPDATE messages SET background_returns_json=? WHERE id=?').run(JSON.stringify(items),id);}
  /** Keep deltas independent of the growing process history. */
  streamIdentity(id:string):StreamMessageIdentity {
    const row=this.db.prepare(`SELECT m.id,m.conversation_id,m.sender_user_id,m.sender_type,m.lifecycle_revision,m.delivery_status,u.username FROM messages m JOIN users u ON u.id=m.sender_user_id WHERE m.id=?`).get(id) as unknown as Omit<StreamMessageIdentity,'sender'> & {username:string}|undefined;
    if(!row)fail(404,'message not found');
    return {...row,sender:{id:row.username.startsWith('agent:')?row.username.slice(6):row.sender_user_id}};
  }
  /** Append to a running message inside the caller's delta event transaction.
   * Returns:
   *   The UTF-16 character offset before appending `text`, or null if this key already contributed.
   */
  appendDelta(messageId:string,text:string,key?:string):number|null {
    if(key&&!this.db.prepare('INSERT OR IGNORE INTO message_delta_idempotency VALUES(?,?)').run(messageId,key).changes)return null;
    const existing=this.db.prepare('SELECT content FROM messages WHERE id=?').get(messageId) as {content:string}|undefined;
    const offset=existing?String(existing.content??'').length:0;
    this.db.prepare('UPDATE messages SET content=content||? WHERE id=?').run(text,messageId);
    // Avoid O(L^2) per-delta FTS rebuilds; terminal paths (complete/fail/watchdog) sync FTS once.
    return offset;
  }
  /** Store the producer's final text/statistics, release permission wait, and unhide eligible readers. */
  complete(m:ChatMessage,p:Extract<ChatStreamFact,{kind:'message_completed'}>):string[] {
    let attachmentsJson: string | undefined;
    if (p.attachments?.length) {
      if (p.attachments.length > MAX_MESSAGE_ATTACHMENTS) fail(422, 'too many attachments');
      const verified = p.attachments.map(({ url }) => {
        const match = url?.match(/^\/im\/v1\/conversations\/([^/]+)\/(?:images|attachments)\/([\w-]+)$/);
        if (!match || match[1] !== m.conversation_id) fail(422, 'attachment must belong to the destination conversation');
        const row = this.db.prepare('SELECT file_name,content_type FROM message_images WHERE conversation_id=? AND image_id=?').get(m.conversation_id, match[2]!) as { file_name: string; content_type: string } | undefined;
        if (!row) fail(404, 'attachment not found');
        return { url, file_name: row.file_name, content_type: row.content_type };
      });
      attachmentsJson = JSON.stringify(verified);
    }
    this.db.prepare('UPDATE messages SET content=?,attachments_json=coalesce(?,attachments_json),delivery_status=?,token_usage_json=?,elapsed_ms=?,kernel_message_id=?,awaiting_permission_at=NULL WHERE id=?').run(p.final_content??m.content,attachmentsJson??null,p.delivery_status??'completed',p.token_usage?JSON.stringify(p.token_usage):null,p.elapsed_ms??null,p.kernel_message_id??null,m.id);
    if (m.sender_type === 'agent' && !m.thread_root_message_id && (p.delivery_status ?? 'completed') === 'completed') {
      const row = this.db.prepare(`
        SELECT m.rowid AS row_id FROM messages m
        JOIN conversations c ON c.id=m.conversation_id
        WHERE m.id=? AND c.type='direct' AND c.external_source IS NULL
      `).get(m.id) as { row_id: number } | undefined;
      if (row) this.markDirectMessagesReplied(m.conversation_id, m.sender.id, Number(row.row_id));
    }
    syncMessageFts(this.db, m.id);
    if(m.thread_root_message_id) recordThreadDelivery(this.db,m.id);
    return unhideAndRestoreUnreadOnTerminalInTx(
      this.db,
      m.conversation_id,
      m.id,
      m.sender_user_id,
      m.sender_type,
      null,
      m.thread_root_message_id,
    );
  }
  private markDirectMessagesReplied(conversationId: string, agentId: string, replyRowId: number): void {
    // Any completed main-timeline DM reply settles prior pending turns in that DM regardless of reply_to.
    this.db.prepare(`
      UPDATE direct_message_turns SET replied=1
      WHERE replied=0
        AND EXISTS (
          SELECT 1 FROM messages prev
          JOIN relay_tasks r ON r.message_id=prev.id
          WHERE prev.id=direct_message_turns.message_id
            AND prev.conversation_id=?
            AND prev.thread_root_id IS NULL
            AND prev.rowid < ?
            AND r.idempotency_key NOT LIKE 'retry:%'
            AND json_extract(r.payload_json,'$.agent_id')=?
        )
    `).run(conversationId, replyRowId, agentId);
  }
  /** Apply the existing provisional-message deletion semantics and roll back the projection it wrote on insert.
   * Notes:
   *   The caller owns the transaction that also stores the discard tombstone; an absent
   *   row was already discarded together with its rollback, so a replay never rolls back twice.
   */
  discard(id:string):void {
    discardMessageProjectionInTx(this.db, id, this.ports.sanitizePreview);
  }
  /** Persist the caller's sequence-deduplicated thinking projection. */
  thinking(id:string,items:ChatThinking[]):void {this.db.prepare('UPDATE messages SET thinking_json=? WHERE id=?').run(JSON.stringify(items),id);}
  /** Persist merged native tool data and derived approval badges. */
  tools(id:string,items:ChatToolCall[]):void {this.db.prepare('UPDATE messages SET tool_calls_json=? WHERE id=?').run(JSON.stringify(items),id);}
  /** Save permission identity and its associated liveness wait together. */
  permissions(id:string,items:ChatPermission[],pending:boolean):void {this.db.prepare('UPDATE messages SET permission_request_json=?,awaiting_permission_at=? WHERE id=?').run(JSON.stringify(items),pending?now():null,id);}
  /** Save process items after the caller has reconciled stable item identities. */
  process(id:string,items:ChatProcessItem[]):void {this.db.prepare('UPDATE messages SET reply_process_json=? WHERE id=?').run(JSON.stringify(items),id);}
  /** Refresh an already active permission wait after an authorized native heartbeat. */
  heartbeat(id:string):void {this.db.prepare('UPDATE messages SET awaiting_permission_at=? WHERE id=?').run(now(),id);}
  private receiptsByMessage(ids: string[]) {
    const byMessage = new Map<string, NonNullable<ChatMessage['receipts']>>();
    if (!ids.length) return byMessage;
    for (const row of all(this.db,`
      SELECT r.message_id, r.recipient_id, u.username, a.avatar_variant, b.binding_id, coalesce(a.display_name,u.display_name) AS display_name,
        CASE r.status WHEN 2 THEN 'read' WHEN 1 THEN 'received' ELSE 'sent' END AS status
      FROM message_receipts r JOIN users u ON u.id=r.recipient_id
      LEFT JOIN agent_profiles a ON u.username GLOB 'agent:*' AND a.agent_id=substr(u.username,7)
      LEFT JOIN personal_agent_bindings b ON b.agent_id=a.agent_id
      WHERE r.message_id IN (SELECT value FROM json_each(?)) ORDER BY r.message_id,display_name,r.recipient_id
    `, JSON.stringify(ids))) {
      const recipient = chatActor({
        id:String(row.recipient_id), username:String(row.username), display_name:String(row.display_name),
      }, row);
      const receipts = byMessage.get(row.message_id) ?? [];
      receipts.push({recipient_id:recipient.user_id, display_name:recipient.display_name, recipient, status:row.status as 'sent'|'received'|'read'});
      byMessage.set(row.message_id,receipts);
    }
    return byMessage;
  }

  /** Attach viewer-scoped thread unread count, sender-only idempotency echo, and receipt details. */
  senderView<T extends ChatMessage>(message: T, viewerId: string, pageReceipts?: ChatMessage['receipts']): T {
    let next: T = message;
    // A replacement PA may read the old chat as a source, but cannot inherit its owner's receipts.
    if (viewerId && message.work_record_deleted) {
      const archived = one(this.db, 'SELECT card_json FROM pa_operation_history WHERE message_id=? AND owner_user_id=?', message.id, viewerId);
      if (archived) next = { ...next, pa_operation: JSON.parse(archived.card_json) };
    }
    if (next.system_notice) {
      const projected = projectFailureNoticeForViewer(this.db, next.system_notice, viewerId);
      if (projected !== next.system_notice) next = { ...next, system_notice: projected };
    }
    if (viewerId && message.sender_user_id === viewerId) {
      const clientKey = ordinaryClientIdempotencyKey(message);
      if (clientKey) next = { ...next, client_idempotency_key: clientKey };
    }
    if (message.thread && viewerId) {
      const row = this.db.prepare(
        'SELECT unread_count FROM thread_follows WHERE conversation_id=? AND root_message_id=? AND user_id=?',
      ).get(message.conversation_id, message.id, viewerId) as { unread_count?: number } | undefined;
      const resolvedTitle = resolveThreadTitle(this.db, message.conversation_id, message.id, viewerId);
      next = {
        ...next,
        thread: {
          ...message.thread,
          unread_count: Number(row?.unread_count ?? 0),
          ...(resolvedTitle.title ? { title: resolvedTitle.title } : {}),
          title_source: resolvedTitle.title_source,
        },
      };
    }
    if (!next.receipts_requested || next.sender_user_id !== viewerId) return next;
    const receipts = pageReceipts ?? this.receiptsByMessage([next.id]).get(next.id) ?? [];
    // The relay's transport "sent" does not mean the node acknowledged this message.
    // Only a committed read in a running turn can advance the line past acceptance.
    const recipient = receipts.length === 1 ? receipts[0]?.recipient : undefined;
    if (recipient?.type === 'agent' && !next.pa_agent_id && !next.thread_root_message_id && !isAgentDisableRequested(this.db, recipient.id)) {
      const relay = this.db.prepare(`
        SELECT r.receipt_status,d.session_id,d.turn_id, json_extract(t.payload,'$.status') AS turn_status
        FROM relay_tasks r
        JOIN messages m ON m.id=r.message_id
        JOIN conversations c ON c.id=r.conversation_id
        LEFT JOIN direct_message_turns d ON d.message_id=r.message_id
        LEFT JOIN agent_work_turns t USING(session_id,turn_id)
        WHERE r.message_id=? AND c.type='direct' AND c.external_source IS NULL
          AND r.status IN ('queued','sent','accepted') AND r.idempotency_key NOT LIKE 'retry:%'
          AND COALESCE(d.replied,0)=0
          AND json_extract(r.payload_json,'$.agent_id')=?
          AND NOT EXISTS (
            SELECT 1 FROM messages reply
            WHERE reply.conversation_id=m.conversation_id
              AND reply.thread_root_id IS NULL
              AND reply.rowid > m.rowid
              AND (
                (reply.sender_type='agent' AND reply.sender_user_id=?)
                OR (
                  reply.sender_type='system'
                  AND json_extract(reply.system_notice_json,'$.kind')='agent_processing_failed'
                  AND json_extract(reply.system_notice_json,'$.agent_id')=?
                )
              )
          )
      `).get(next.id, recipient.id, recipient.user_id, recipient.id);
      if (relay && (!relay.turn_status || relay.turn_status === 'running' || relay.turn_status === 'waiting_permission')) {
        const wait=relay.turn_status==='running' ? this.ports.agentWait?.(recipient.id,String(relay.session_id),String(relay.turn_id),viewerId) : undefined;
        next = {...next, ...(wait && {agent_wait:wait}), agent_handling: relay.turn_status === 'running' ? 'thinking'
          : relay.receipt_status || relay.turn_status ? 'accepted' : 'waiting'};
      }
    }
    return {...next, receipts};
  }
  /** Project public message data and non-enumerable internal details from stored columns.
   * Raises:
   *   Error: HTTP 404 if the message does not exist.
   */
  message(id:string):ChatMessage {
    const m=this.find(id);if(!m)fail(404,'message not found');
    return this.projectMessage(m);
  }
  /** Batch-hydrate full public messages across one or more conversations while preserving caller order.
   *
   * Args:
   *   ids: Target message identifiers in the order expected by the caller.
   *
   * Returns:
   *   Hydrated `ChatMessage` projections matching `message(id)` byte-for-byte.
   *
   * Raises:
   *   Error: HTTP 404 if any requested message ID does not exist.
   */
  messagesByIds(ids: readonly string[]): ChatMessage[] {
    if (!ids.length) return [];
    const uniqueIds = [...new Set(ids)];
    const page = JSON.stringify(uniqueIds);
    const pageSource = 'FROM json_each(?) page CROSS JOIN messages m ON m.id=page.value';
    const facts = new Map(
      all(
        this.db,
        `SELECT m.id AS message_id, u.id,u.username,u.display_name,
          a.avatar_variant,b.binding_id,
          EXISTS(SELECT 1 FROM pa_delegated_messages WHERE message_id=m.id) AS has_delegation,
          EXISTS(SELECT 1 FROM messages WHERE thread_root_id=m.id) AS has_replies,
          EXISTS(SELECT 1 FROM message_receipts WHERE message_id=m.id) AS has_receipts,
          EXISTS(SELECT 1 FROM event_source_proposals WHERE message_id=m.id) AS has_proposals,
        EXISTS(SELECT 1 FROM pa_delegated_operations WHERE message_id=m.id) AS has_operation,
          EXISTS(SELECT 1 FROM credential_requests WHERE message_id=m.id) AS has_credentials,
          EXISTS(SELECT 1 FROM message_interactive WHERE message_id=m.id) AS has_interactive,
          EXISTS(SELECT 1 FROM relay_tasks WHERE message_id=m.id) AS has_relay,
          a.work_mode='global' AND EXISTS(SELECT 1 FROM deleted_agent_work_links
            WHERE agent_id=a.agent_id AND kind='message' AND target_id=m.id) AS deleted_work
        ${pageSource} JOIN users u ON u.id=m.sender_user_id
        LEFT JOIN agent_profiles a ON u.username GLOB 'agent:*' AND a.agent_id=substr(u.username,7)
        LEFT JOIN personal_agent_bindings b ON b.agent_id=a.agent_id`,
        page,
      ).map(row => [String(row.message_id), row as HistoryFacts]),
    );
    const rows = all(this.db, `SELECT m.* ${pageSource}`, page) as MessageRecord[];
    const byId = new Map(rows.map(row => [row.id, row]));
    const projected = new Map<string, ChatMessage>();
    for (const id of uniqueIds) {
      const m = byId.get(id),
        loaded = facts.get(id);
      if (!m || !loaded) fail(404, 'message not found');
      projected.set(id, this.projectMessage(m, loaded));
    }
    return ids.map(id => projected.get(id)!);
  }
  /** Read one full message within its already-authorized conversation. */
  conversationMessage(conversationId:string,id:string):ChatMessage {
    const m=this.db.prepare('SELECT * FROM messages WHERE conversation_id=? AND id=?').get(conversationId,id) as unknown as MessageRecord|undefined;
    if(!m)fail(404,'message not found');
    return this.projectMessage(m);
  }
  /** Project collapsed process facts in SQLite so terminal bodies never cross into JS. */
  historySummary(conversationId:string,id:string):ChatHistoryMessage {
    return this.loadHistory(conversationId,[id],true)[0]!;
  }
  /** Load only the authorized page. Keep caller order independent of SQLite's index order.
   *
   * Args:
   *   conversationId: Conversation already checked by the caller.
   *   ids: Message IDs in timeline order.
   *   summary: Collapse terminal process details inside SQLite.
   *   viewerId: Apply viewer-only details when projecting a client page.
   * Returns:
   *   Messages in request order.
   */
  historyPage(conversationId:string, ids:string[], summary:boolean, viewerId:string):ChatHistoryMessage[] {
    const messages = this.loadHistory(conversationId,ids,summary);
    const receipts = this.receiptsByMessage(messages
      .filter(m => m.sender_user_id === viewerId && m.receipts_requested)
      .map(m => m.id));
    return messages.map(m => this.senderView(m,viewerId,receipts.get(m.id) ?? []));
  }
  private loadHistory(conversationId:string, ids:string[], summary:boolean):ChatHistoryMessage[] {
    if (!ids.length) return [];
    const page = JSON.stringify(ids);
    // Keep page IDs on the outer side of the join. With IN plus a conversation
    // filter SQLite otherwise walks every message in the chat for a single page.
    const pageSource = 'FROM json_each(?) page CROSS JOIN messages m ON m.id=page.value';
    const facts = new Map(all(this.db, `
      SELECT m.id AS message_id, u.id,u.username,u.display_name,
        a.avatar_variant,b.binding_id,
        EXISTS(SELECT 1 FROM pa_delegated_messages WHERE message_id=m.id) AS has_delegation,
        EXISTS(SELECT 1 FROM messages WHERE thread_root_id=m.id) AS has_replies,
        EXISTS(SELECT 1 FROM message_receipts WHERE message_id=m.id) AS has_receipts,
        EXISTS(SELECT 1 FROM event_source_proposals WHERE message_id=m.id) AS has_proposals,
        EXISTS(SELECT 1 FROM pa_delegated_operations WHERE message_id=m.id) AS has_operation,
        EXISTS(SELECT 1 FROM credential_requests WHERE message_id=m.id) AS has_credentials,
        EXISTS(SELECT 1 FROM message_interactive WHERE message_id=m.id) AS has_interactive,
        EXISTS(SELECT 1 FROM relay_tasks WHERE message_id=m.id) AS has_relay,
        a.work_mode='global' AND EXISTS(SELECT 1 FROM deleted_agent_work_links
          WHERE agent_id=a.agent_id AND kind='message' AND target_id=m.id) AS deleted_work
      ${pageSource} JOIN users u ON u.id=m.sender_user_id
      LEFT JOIN agent_profiles a ON u.username GLOB 'agent:*' AND a.agent_id=substr(u.username,7)
      LEFT JOIN personal_agent_bindings b ON b.agent_id=a.agent_id
      WHERE m.conversation_id=?`, page,conversationId)
      .map(row => [row.message_id, row as HistoryFacts]));
    const rows = all(this.db, summary ? `
      WITH scoped AS (
        SELECT m.*,m.sender_type='agent' AND m.delivery_status IN ('completed','failed') AS summarized
        ${pageSource} WHERE m.conversation_id=?
      )
      SELECT id,conversation_id,sender_user_id,sender_type,lifecycle_revision,content,attachments_json,sticker_json,task_cards_json,
        delivery_status,created_at,caller_idempotency_key,sender_display_name,sender_source_id,timezone,
        token_usage_json,system_notice_json,interaction_reply_json,reply_to_json,attachment_annotation_json,thread_root_id,elapsed_ms,kernel_message_id,
        awaiting_permission_at,
        CASE WHEN summarized THEN (
          SELECT json_group_array(json(CASE
            WHEN permission.value->>'status'='resolved'
              AND permission.value->>'worker' IS NULL
              AND NOT EXISTS(SELECT 1 FROM worker_permission_cards wpc WHERE wpc.message_id=scoped.id)
            THEN json_object('request_id',permission.value->>'request_id','call_id',permission.value->>'call_id',
              'status','resolved','decision',permission.value->>'decision','decided_by',permission.value->>'decided_by')
            ELSE permission.value END) ORDER BY permission.key)
          FROM json_each(scoped.permission_request_json) permission
        ) ELSE permission_request_json END AS permission_request_json,
        CASE WHEN NOT summarized THEN tool_calls_json END AS tool_calls_json,
        CASE WHEN NOT summarized THEN thinking_json END AS thinking_json,
        CASE WHEN NOT summarized THEN background_returns_json END AS background_returns_json,
        CASE WHEN NOT summarized THEN reply_process_json END AS reply_process_json,
        CASE WHEN summarized THEN (
          SELECT json_group_array(json_object('id', tool.value->>'id','status',tool.value->>'status',
            'approval',tool.value->>'approval','reason',CASE WHEN tool.value->>'reason'='denied' THEN 'denied' END))
          FROM json_each(scoped.tool_calls_json) tool
        ) END AS tool_facts,
        CASE WHEN summarized THEN coalesce(json_array_length(thinking_json),0) END AS thinking_count,
        CASE WHEN summarized THEN coalesce(json_array_length(background_returns_json),0) END AS background_return_count,
        CASE WHEN summarized THEN (
          SELECT json_group_object(kind, item_count) FROM (
            SELECT item.value->>'kind' AS kind, count(*) AS item_count
            FROM json_each(scoped.reply_process_json) item
            WHERE item.value->>'kind' IN ('draft','revalidation','segment_handoff')
            GROUP BY kind
          )
        ) END AS reply_process_counts
      FROM scoped
    ` : `SELECT m.* ${pageSource} WHERE m.conversation_id=?`,
      page,conversationId) as HistoryRow[];
    const byId = new Map(rows.map(row => [row.id,row]));
    return ids.map(id => {
      const m = byId.get(id), loaded = facts.get(id);
      if (!m || !loaded) fail(404,'message not found');
      const message = this.projectMessage(m,loaded);
      return m.tool_facts == null ? message : this.withSummary(m,message);
    });
  }
  private withSummary(m:HistoryRow,message:ChatMessage):ChatHistoryMessage {
    const tools=(JSON.parse(m.tool_facts!) as ChatToolCall[])
      .map(call=>withHumanApproval(call,message.permission_requests));
    const summary:ChatProcessSummary={
      tool_count:tools.length,
      thinking_count:m.thinking_count!,
      background_return_count:m.background_return_count!,
      reply_process_counts:JSON.parse(m.reply_process_counts??'{}'),
      has_running_tool:tools.some(call=>call.status==='running'),
      approval_allow_count:tools.filter(call=>call.approval==='user_allow').length,
      approval_deny_count:tools.filter(call=>call.approval!=='user_allow'&&(call.approval==='user_deny'||call.reason==='denied')).length,
    };
    return {...message,process_summary:summary};
  }
  private threadSummary(conversationId:string, id:string):Pick<ChatMessage,'thread'> {
    const count=this.db.prepare("SELECT count(*) AS count FROM messages WHERE thread_root_id=? AND coalesce(json_extract(system_notice_json,'$.kind'),'')!='thread_unfollowed'").get(id) as {count:number};
    if(!count.count)return {};
    const newest = this.db.prepare(`SELECT m.id, m.sender_user_id, coalesce(nullif(m.sender_display_name,''),u.display_name,m.sender_user_id) AS display_name,
      m.content, m.sticker_json, m.created_at, json_extract(m.attachments_json, '$[0].file_name') AS file_name,
      CASE WHEN json_type(m.attachment_annotation_json)='array' THEN json_extract(m.attachment_annotation_json, '$[0].comment') ELSE NULL END AS batch_comment
      FROM messages m LEFT JOIN users u ON u.id=m.sender_user_id
      WHERE m.thread_root_id=? AND coalesce(json_extract(m.system_notice_json,'$.kind'),'')!='thread_unfollowed' ORDER BY m.rowid DESC LIMIT 2`).all(id) as {
      id:string; sender_user_id:string; display_name:string; content:string; sticker_json:string|null; created_at:string; file_name:string|null; batch_comment:string|null;
    }[];
    const rowPreview = (row: { content: string; sticker_json: string | null; file_name: string | null; batch_comment: string | null }) => {
      const trimmed = row.content.trim();
      if (trimmed) return trimmed;
      const batch = row.batch_comment?.trim();
      if (batch) return batch;
      if (row.sticker_json) {
        try { return formatStickerPreview(JSON.parse(row.sticker_json) as MessageSticker, 'zh'); } catch { return '[贴纸]'; }
      }
      return row.file_name || '';
    };
    const latest = newest[0]!;
    const recent_replies = newest.reverse().map(row => ({
      id:row.id, sender_user_id:row.sender_user_id, display_name:row.display_name,
      preview:rowPreview(row).replace(/\s+/g, ' ').slice(0, 160),
    }));
    const participants = this.db.prepare(`
      SELECT m.sender_user_id, m.sender_source_id, m.conversation_id, u.username, a.avatar_variant, b.binding_id,
        COALESCE(m.sender_display_name, u.display_name, m.sender_user_id) AS display_name
      FROM messages m JOIN users u ON u.id=m.sender_user_id
      LEFT JOIN agent_profiles a ON u.username='agent:'||a.agent_id
      LEFT JOIN personal_agent_bindings b ON b.agent_id=a.agent_id
      WHERE m.thread_root_id=? AND coalesce(json_extract(m.system_notice_json,'$.kind'),'')!='thread_unfollowed'
      GROUP BY m.sender_user_id, m.sender_source_id ORDER BY max(m.rowid) DESC LIMIT 3
    `).all(id).map(row => {
      const actor = chatActor({id:String(row.sender_user_id), username:String(row.username), display_name:String(row.display_name)}, row);
      if (row.sender_source_id) actor.avatar_id = externalAvatarId(`external:${row.conversation_id}:${row.sender_source_id}`);
      return {id:actor.avatar_id ?? actor.user_id, display_name:actor.display_name, actor};
    });
    const storedTitle = readStoredThreadTitle(this.db, conversationId, id);
    return {
      thread: {
        reply_count: count.count,
        ...(storedTitle ? { title: storedTitle.title, title_source: storedTitle.title_source } : {}),
        latest_preview: rowPreview(latest).slice(0, 80),
        latest_at: latest.created_at,
        recent_replies,
        participants,
      },
    };
  }
  private projectMessage(m:Omit<MessageRecord,'caller_payload_json'>, loaded?:HistoryFacts):ChatMessage {
    const {id}=m;
    const u=loaded ?? this.db.prepare('SELECT * FROM users WHERE id=?').get(m.sender_user_id) as unknown as MessageUser;
    const delegation=loaded && !loaded.has_delegation ? undefined : this.db.prepare('SELECT * FROM pa_delegated_messages WHERE message_id=?').get(id) as unknown as MessageDelegation|undefined;
    const deletedWork=m.sender_type==='agent' && (loaded ? loaded.deleted_work : this.db.prepare(`SELECT 1 FROM deleted_agent_work_links w
      JOIN agent_profiles a ON a.agent_id=w.agent_id AND a.work_mode='global'
      WHERE w.agent_id=? AND w.kind='message' AND w.target_id=?`).get(u.username.slice(6),id));
    const updateWait=this.ports.messageWait?.(id, loaded && !!loaded.has_relay),permissions:ChatPermission[]=JSON.parse(m.permission_request_json??'[]');
    // Retain the established wire property order as well as the original stored JSON values.
    const result:ChatMessage={
      id:m.id,conversation_id:m.conversation_id,sender_user_id:m.sender_user_id,sender_type:m.sender_type,
      lifecycle_revision:m.lifecycle_revision,content:m.content,delivery_status:m.delivery_status,created_at:m.created_at,
      timezone:m.timezone,elapsed_ms:m.elapsed_ms,kernel_message_id:m.kernel_message_id,
      sender:{...this.actor(u,loaded),type:m.sender_type,display_name:m.sender_display_name ?? (m.sender_source_id ? '?' : u.display_name),
        ...(m.sender_source_id ? {avatar_id:externalAvatarId(`external:${m.conversation_id}:${m.sender_source_id}`)} : {})},
      ...(deletedWork ? {work_record_deleted:true} : {}),
      ...(updateWait!==undefined?{update_wait:updateWait}:{}),
      ...(delegation?.representation_operation_id?{pa_agent_id:delegation.agent_id}:delegation?{delegation:{agent_id:delegation.agent_id,authorized_by:delegation.authorized_by,display_name:delegation.display_name,label:`${(this.db.prepare('SELECT display_name FROM users WHERE id=?').get(delegation.authorized_by) as MessageAuthorName|undefined)?.display_name??delegation.display_name}的 PA`}}:{}),
      ...(m.reply_to_json?{reply_to:JSON.parse(m.reply_to_json)}:{}),
      ...(m.attachment_annotation_json
        ? (() => {
            const parsed = JSON.parse(m.attachment_annotation_json);
            return Array.isArray(parsed) ? { attachment_annotations: parsed } : { attachment_annotation: parsed };
          })()
        : {}),
      ...(m.thread_root_id?{thread_root_message_id:m.thread_root_id}:{}),
      ...(!m.thread_root_id && (!loaded || loaded.has_replies) ? this.threadSummary(m.conversation_id, m.id) : {}),
      attachments:JSON.parse(m.attachments_json??'[]'),
      ...(m.sticker_json ? {sticker:JSON.parse(m.sticker_json) as MessageSticker} : {}),
      ...(m.task_cards_json ? {task_cards:JSON.parse(m.task_cards_json)} : {}),
      tool_calls:(JSON.parse(m.tool_calls_json??'[]') as ChatToolCall[]).map(call=>withHumanApproval(call,permissions)),
      thinking:JSON.parse(m.thinking_json??'[]'),background_returns:JSON.parse(m.background_returns_json??'[]'),
      reply_process:JSON.parse(m.reply_process_json??'[]'),permission_requests:permissions,
      token_usage:JSON.parse(m.token_usage_json??'null'),system_notice:JSON.parse(m.system_notice_json??'null'),interaction_reply:publicSnapshot(m.interaction_reply_json),
    };
    if (m.sender_type === 'user' && (loaded ? loaded.has_receipts : this.db.prepare('SELECT 1 FROM message_receipts WHERE message_id=?').get(id)))
      result.receipts_requested = true;
    if (m.sender_type === 'agent' && (!loaded || loaded.has_operation)) {
      const entry = this.db.prepare('SELECT card_json FROM pa_delegated_operations WHERE message_id=?').get(id);
      if(entry) result.pa_operation = JSON.parse(String(entry.card_json));
    }
    const proposals = loaded && !loaded.has_proposals ? [] : this.db.prepare(
      `SELECT proposal_id,agent_id,action,target_source_id,source_type,display_name,summary_items_json,status,expires_at,resolved_at,created_source_id,
              origin,fault_incident_id,diagnosis_summary,change_summary,diff_preview,artifact_digest
       FROM event_source_proposals WHERE message_id=? ORDER BY rowid ASC`,
    ).all(id) as unknown as Array<{
      proposal_id: string; agent_id: string; action: ChatEventSourceProposal['action'];
      target_source_id: string | null; source_type: ChatEventSourceProposal['source_type'];
      display_name: string; summary_items_json: string; status: ChatEventSourceProposal['status'];
      expires_at: string; resolved_at: string | null; created_source_id: string | null;
      origin: string | null; fault_incident_id: string | null; diagnosis_summary: string | null;
      change_summary: string | null; diff_preview: string | null; artifact_digest: string | null;
    }>;
    if (proposals.length) {
      result.event_source_proposals = proposals.map(row => ({
        proposal_id: row.proposal_id,
        agent_id: row.agent_id,
        action: row.action,
        target_source_id: row.target_source_id,
        source_type: row.source_type,
        display_name: row.display_name,
        summary_items: JSON.parse(row.summary_items_json || '[]'),
        status: row.status,
        expires_at: row.expires_at,
        resolved_at: row.resolved_at,
        created_source_id: row.created_source_id,
        origin: row.origin === 'fault_repair' ? 'fault_repair' : 'owner_request',
        fault_incident_id: row.fault_incident_id ?? null,
        diagnosis_summary: row.diagnosis_summary ?? null,
        change_summary: row.change_summary ?? null,
        diff_preview: row.diff_preview ?? null,
        artifact_digest: row.artifact_digest ?? null,
      }));
    }
    const serviceCardRow = m.sender_type === 'system'
      ? this.db.prepare(
          `SELECT card_id,card_key,agent_id,source_id,incident_id,display_name,source_type,health_phase,reason_code,
                  last_success_at,gap_from,gap_to,settings_path,updated_at
           FROM event_source_service_cards WHERE message_id=? LIMIT 1`,
        ).get(id) as Record<string, unknown> | undefined
      : undefined;
    if (serviceCardRow) {
      result.event_source_service_card = {
        card_id: String(serviceCardRow.card_id),
        card_key: String(serviceCardRow.card_key),
        agent_id: String(serviceCardRow.agent_id),
        source_id: String(serviceCardRow.source_id),
        incident_id: String(serviceCardRow.incident_id),
        display_name: String(serviceCardRow.display_name),
        source_type: serviceCardRow.source_type as import('@nano/product-contracts').EventSourceType,
        health_phase: serviceCardRow.health_phase as 'auth_expired' | 'paused_error' | 'healthy',
        reason_code: serviceCardRow.reason_code as import('@nano/product-contracts').EventSourceServiceCardReasonCode,
        last_success_at: (serviceCardRow.last_success_at as string | null) ?? null,
        gap_from: (serviceCardRow.gap_from as string | null) ?? null,
        gap_to: (serviceCardRow.gap_to as string | null) ?? null,
        settings_path: String(serviceCardRow.settings_path),
        updated_at: String(serviceCardRow.updated_at),
      };
    }
    const credRows = loaded && !loaded.has_credentials ? [] : this.db.prepare(
      `SELECT r.*, k.key_id AS live_key_id, k.public_key AS live_public_key
       FROM credential_requests r
       LEFT JOIN node_credential_keys k ON k.node_id=r.node_id AND k.owner_id=r.owner_id
       WHERE r.message_id=? ORDER BY r.rowid ASC`,
    ).all(id) as unknown as Array<Record<string, unknown>>;
    if (credRows.length) {
      result.credential_requests = credRows.map(row => ({
        request_id: String(row.request_id),
        owner_id: String(row.owner_id),
        agent_id: String(row.agent_id),
        node_id: String(row.node_id),
        consumer_id: String(row.consumer_id),
        credential_slot: String(row.credential_slot),
        delivery_mode: String(row.delivery_mode || 'mcp') as import('@nano/product-contracts').CredentialDeliveryMode,
        ...(row.requester_display_name ? { requester_display_name: String(row.requester_display_name) } : {}),
        ...(row.target_display ? { target_display: String(row.target_display) } : {}),
        privacy_notice_kind: String(row.privacy_notice_kind || 'host_only') as import('@nano/product-contracts').CredentialPrivacyNoticeKind,
        title: String(row.title),
        description: String(row.description),
        ...(row.official_url ? { official_url: String(row.official_url) } : {}),
        fields: JSON.parse(String(row.fields_json || '[]')),
        status: row.status as import('@nano/product-contracts').ChatCredentialRequestStatus,
        expires_at: String(row.expires_at),
        resolved_at: row.resolved_at ? String(row.resolved_at) : null,
        credential_key_id: String(row.live_key_id ?? row.credential_key_id ?? ''),
        credential_public_key: String(row.live_public_key ?? row.credential_public_key ?? ''),
      }));
    }
    const interactive=loaded && !loaded.has_interactive ? undefined : this.ports.interactions.message(id);
    if (interactive) result.interactive=interactive;
    else if (interactive === null && !result.content.trim()) result.content='互动卡片不可用';
    Object.defineProperties(result,{
      awaiting_permission_at:{value:m.awaiting_permission_at},
      sender_source_id:{value:m.sender_source_id},
      caller_idempotency_key:{value:m.caller_idempotency_key ?? null},
    });
    return result;
  }
  /** Create or reuse a scoped message, retaining interaction/provenance transaction ordering.
   * Args:
   *   extra: Controlled metadata; publish=false defers broadcast until caller commit.
   * Returns:
   *   The existing message for a matching key, otherwise the newly stored projection.
   * Notes:
   *   The caller owns authorization and ordinary-send payload conflict checks.
   */
  insert(
    cId: string,
    sender: string,
    type: string,
    content: string,
    attachments: ChatAttachment[] = [],
    key: string | null = null,
    status = "completed",
    extra: MessageMetadata = {},
  ): ChatMessage {
    if ((extra.interactive || extra.personal_source || extra.thread_root_id) && !this.db.isTransaction)
      return transaction(this.db, () => this.insert(cId, sender, type, content, attachments, key, status, extra));
    const old=key?this.attempt(cId,key):undefined;
    if (old) return this.message(old.id);
    const id = randomUUID().replaceAll("-", "");
    const at = extra.created_at ?? now();
    const sourceAgent=type==='agent'?(this.db.prepare("SELECT agent_id FROM agent_profiles a JOIN users u ON u.username='agent:'||a.agent_id WHERE u.id=?").get(sender) as MessageAgent|undefined):undefined;
    const insertResult = this.db
      .prepare(
        `INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,attachments_json,delivery_status,created_at,caller_idempotency_key,sender_display_name,sender_source_id,timezone,lifecycle_revision) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        cId,
        sender,
        type,
        content,
        JSON.stringify(attachments),
        status,
        at,
        key,
        extra.sender_display_name ?? null,
        extra.sender_source_id ?? null,
        extra.timezone ?? null,
        sourceAgent?lifecycle(this.db,sourceAgent.agent_id).revision:null,
      );
    const convRow = this.db.prepare('SELECT * FROM conversations WHERE id=?').get(cId) as Record<string, unknown> | undefined;
    if (
      type === 'agent' &&
      !extra.thread_root_id &&
      status === 'completed' &&
      sourceAgent?.agent_id &&
      convRow?.type === 'direct' &&
      !convRow?.external_source
    ) {
      this.markDirectMessagesReplied(cId, sourceAgent.agent_id, Number(insertResult.lastInsertRowid));
    }
    const isInternalThread = Boolean(extra.thread_root_id && !convRow?.external_source);
    const groupedThread = Boolean(extra.thread_root_id && convRow?.type === 'group');
    if (!extra.thread_root_id) {
      const sanitizedPreview = this.ports.sanitizePreview ? this.ports.sanitizePreview(content) : content.trim();
      const stickerPreview = extra.sticker ? formatStickerPreview(extra.sticker, 'zh') : '';
      this.db
        .prepare("UPDATE conversations SET last_message_preview=?,last_message_at=? WHERE id=?")
        .run(sanitizedPreview.slice(0, 120) || stickerPreview || attachments[0]?.file_name || (extra.task_cards?.length ? "[任务卡片]" : ""), at, cId);
    }
    if (extra.sticker) {
      this.db.prepare("UPDATE messages SET sticker_json=? WHERE id=?").run(JSON.stringify(extra.sticker), id);
    }
    if (extra.task_cards?.length) {
      this.db.prepare("UPDATE messages SET task_cards_json=? WHERE id=?").run(JSON.stringify(extra.task_cards), id);
    }
    if (!isInternalThread && !extra.skipThreadDelivery) {
      const externalPeer = isExternalPeerInboundMessage(
        this.db,
        convRow,
        type,
        extra.sender_source_id,
        extra.provider_facts?.context_only === true,
        id,
      ) ? 1 : 0;
      this.db
        .prepare(
          "UPDATE conversation_participants SET unread_count=unread_count+1 WHERE conversation_id=? AND (user_id!=? OR ?=1)",
        )
        .run(cId, sender, externalPeer);
    }
    if (extra.system_notice) this.db.prepare("UPDATE messages SET system_notice_json=? WHERE id=?").run(JSON.stringify(extra.system_notice),id);
    // Controlled provenance must exist before card validation and message.created.
    if (extra.personal_source) {
      const source=extra.personal_source;
      this.db.prepare('INSERT INTO pa_delegated_messages(message_id,binding_id,agent_id,authorized_by,display_name,representation_operation_id) VALUES(?,?,?,?,?,?)')
        .run(id,source.binding_id,source.agent_id,source.owner_user_id,source.display_name,source.operation_id ?? null);
    }
    if (extra.interactive) {
      if (type !== 'agent' && !extra.personal_source?.operation_id) fail(403, 'Only Agent messages may contain interactive replies');
      this.ports.interactions.record(id, cId, extra.personal_source?.operation_id ? this.ports.agentUserId(extra.personal_source.agent_id) : sender, extra.interactive);
    }
    if (extra.interaction_reply) this.db.prepare('UPDATE messages SET interaction_reply_json=? WHERE id=?').run(JSON.stringify(extra.interaction_reply), id);
    if (extra.reply_to) this.db.prepare('UPDATE messages SET reply_to_json=? WHERE id=?').run(JSON.stringify(extra.reply_to),id);
    if (extra.attachment_annotations?.length) {
      this.db.prepare('UPDATE messages SET attachment_annotation_json=? WHERE id=?').run(JSON.stringify(extra.attachment_annotations),id);
    } else if (extra.attachment_annotation) {
      this.db.prepare('UPDATE messages SET attachment_annotation_json=? WHERE id=?').run(JSON.stringify(extra.attachment_annotation),id);
    }
    if (!extra.interactive) {
      syncMessageFts(this.db, id);
    }
    if (extra.thread_root_id) {
      this.db.prepare('UPDATE messages SET thread_root_id=? WHERE id=?').run(extra.thread_root_id,id);
      if (isInternalThread && !extra.skipThreadDelivery) recordThreadDelivery(this.db,id);
    }
    if (extra.provider_facts) this.db.prepare('INSERT INTO provider_message_facts VALUES(?,?)').run(id,JSON.stringify(extra.provider_facts));
    if (status==='pending' && extra.pendingRelayAgents && !extra.pendingRelayAgents.some(agentId=>chatAllowed(this.db,agentId,id) && (!groupedThread || threadAddressesAgent(this.db,id,agentId)))) {
      status='completed';
      this.db.prepare("UPDATE messages SET delivery_status='completed' WHERE id=?").run(id);
    }
    if (extra.trackReceipts) this.db.prepare(`
      INSERT INTO message_receipts(message_id,recipient_id)
      SELECT ?,p.user_id FROM conversation_participants p
      JOIN conversations c ON c.id=p.conversation_id
      JOIN users u ON u.id=p.user_id
      LEFT JOIN agent_profiles a ON u.username='agent:'||a.agent_id
      WHERE c.id=? AND p.user_id<>?
        AND (u.username NOT LIKE 'agent:%' OR (a.agent_id IS NOT NULL AND a.is_stale=0))
        AND (a.agent_id IS NULL OR NOT EXISTS (
          SELECT 1 FROM personal_agent_bindings pb JOIN pa_policies pp ON pp.binding_id=pb.binding_id
          WHERE pb.agent_id=a.agent_id AND EXISTS (SELECT 1 FROM json_each(pp.excluded_json) ex WHERE ex.value=c.id)))
        AND (c.external_source IS NULL OR (
          c.type='direct' AND a.agent_id IS NOT NULL AND a.agent_id=c.config_agent_id
          AND EXISTS (SELECT 1 FROM owner_direct_agent_messages d WHERE d.message_id=? AND d.agent_id=a.agent_id)
          AND NOT EXISTS (SELECT 1 FROM provider_message_facts f WHERE f.message_id=? AND (
            coalesce(json_extract(f.facts_json,'$.scope_skipped'),0)=1 OR
            coalesce(json_extract(f.facts_json,'$.context_only'),0)=1))))
        AND (a.agent_id IS NULL OR a.collaboration_scope='team'
          OR (a.collaboration_scope='project' AND c.external_source IS NULL AND c.visibility!='public')
          OR EXISTS (SELECT 1 FROM owner_direct_agent_messages d WHERE d.message_id=? AND d.agent_id=a.agent_id)
          OR (c.external_source IS NULL AND c.visibility!='public' AND NOT EXISTS (
            SELECT 1 FROM conversation_participants cp2 JOIN users u2 ON u2.id=cp2.user_id
            LEFT JOIN agent_profiles a2 ON u2.username='agent:'||a2.agent_id
            WHERE cp2.conversation_id=c.id AND COALESCE(a2.owner_id, u2.owner_id)!=a.owner_id)))
        AND (? IS NULL OR c.type<>'group' OR EXISTS (
          SELECT 1 FROM thread_follows f WHERE f.conversation_id=c.id AND f.root_message_id=? AND f.user_id=p.user_id AND f.following=1))
        AND
        (c.type='group' OR (c.type='direct' AND (a.agent_id IS NULL OR a.work_mode='global')))
    `).run(id,cId,sender,id,id,id,extra.thread_root_id ?? null,extra.thread_root_id ?? null);
    const unhiddenUserIds =
      status !== 'running' && type !== 'system' && extra.provider_facts?.context_only !== true
        ? unhideForMessageInsertInTx(this.db, cId, id, convRow, sender, extra.thread_root_id)
        : [];
    const m = this.message(id);
    const clientKey = ordinaryClientIdempotencyKey(m);
    // Shadow messages store under the local owner even when the provider has no display name.
    const data = {...m,message_id:id,
      ...(clientKey ? {client_idempotency_key:clientKey} : {}),
      ...(extra.sender_source_id
        ? {sender_display_name:extra.sender_display_name?.trim() || extra.sender_source_id}
        : {})};
    this.chatEvent(cId, id, {type:"message.created", data}, status, extra.publish !== false);
    if (unhiddenUserIds.length) {
      if (extra.publish !== false) {
        this.ports.publishUnhidden?.(cId, unhiddenUserIds);
      } else {
        if (this.deferredUnhidden.size >= 1024) {
          const oldest = this.deferredUnhidden.keys().next().value;
          if (oldest) this.deferredUnhidden.delete(oldest);
        }
        this.deferredUnhidden.set(id, { conversationId: cId, userIds: unhiddenUserIds });
      }
    }
    return m;
  }
}

/**
 * Delete a provisional message row inside an active transaction, rolling back conversation
 * previews, unread counts, and any dangling `last_read_message_id` watermarks.
 */
export function discardMessageProjectionInTx(
  db: DatabaseSync,
  id: string,
  sanitizePreview?: (content: string) => string,
): void {
  const row = db
    .prepare(
      'SELECT m.rowid AS row_id,m.conversation_id,m.sender_user_id,m.sender_type,m.sender_source_id,m.thread_root_id,c.type,c.external_source,c.config_agent_id,c.owner_id,c.external_chat_id FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=?',
    )
    .get(id) as unknown as
    | {
        row_id: number;
        conversation_id: string;
        sender_user_id: string;
        sender_type: string;
        sender_source_id: string | null;
        thread_root_id: string | null;
        type: string;
        external_source: string | null;
        config_agent_id: string | null;
        owner_id: string | null;
        external_chat_id: string | null;
      }
    | undefined;
  if (!row) return;
  const externalPeer = isExternalPeerInboundMessage(
    db,
    row as unknown as Record<string, unknown>,
    row.sender_type,
    row.sender_source_id,
    false,
    id,
  )
    ? 1
    : 0;
  if (row.thread_root_id && !row.external_source) {
    discardThreadUnread(db, row.conversation_id, row.thread_root_id, id);
    db.prepare('DELETE FROM messages WHERE id=?').run(id);
    return;
  }
  // Locate the surviving main-timeline message immediately preceding the discarded row so
  // participants whose `last_read_message_id` points here never keep a dangling reference.
  const prevMain = db
    .prepare(
      'SELECT id,rowid AS row_id FROM messages WHERE conversation_id=? AND thread_root_id IS NULL AND rowid<? ORDER BY rowid DESC LIMIT 1',
    )
    .get(row.conversation_id, row.row_id) as unknown as { id: string; row_id: number } | undefined;
  db.prepare('DELETE FROM messages WHERE id=?').run(id);
  const latest = db
    .prepare(
      'SELECT content,sticker_json,attachments_json,created_at FROM messages WHERE conversation_id=? AND thread_root_id IS NULL ORDER BY rowid DESC LIMIT 1',
    )
    .get(row.conversation_id) as unknown as
    | { content: string; sticker_json: string | null; attachments_json: string; created_at: string }
    | undefined;
  const latestText = latest
    ? sanitizePreview
      ? sanitizePreview(latest.content)
      : latest.content.trim()
    : '';
  const latestStickerPreview = latest?.sticker_json
    ? (() => { try { return formatStickerPreview(JSON.parse(latest.sticker_json) as MessageSticker, 'zh'); } catch { return '[贴纸]'; } })()
    : '';
  const preview = latest
    ? latestText.slice(0, 120) || latestStickerPreview || (JSON.parse(latest.attachments_json) as ChatAttachment[])[0]?.file_name || ''
    : null;
  db.prepare('UPDATE conversations SET last_message_preview=?,last_message_at=? WHERE id=?').run(
    preview,
    latest?.created_at ?? null,
    row.conversation_id,
  );
  // Repair dangling `last_read_message_id` for all participants; only recompute/decrement
  // `unread_count` for participants who actually received unread from this message.
  for (const p of db
    .prepare(
      'SELECT p.user_id,p.unread_count,p.last_read_message_id,(SELECT m.rowid FROM messages m WHERE m.id=p.last_read_message_id AND m.conversation_id=p.conversation_id) AS read_row_id FROM conversation_participants p WHERE p.conversation_id=?',
    )
    .all(row.conversation_id) as unknown as {
    user_id: string;
    unread_count: number;
    last_read_message_id: string | null;
    read_row_id: number | null;
  }[]) {
    const nextLastRead = p.last_read_message_id === id ? (prevMain?.id ?? null) : p.last_read_message_id;
    const affectsUnread = p.user_id !== row.sender_user_id || externalPeer === 1;
    let nextUnread = p.unread_count;
    if (affectsUnread) {
      const watermark =
        p.last_read_message_id === null
          ? null
          : p.last_read_message_id === id
            ? prevMain
              ? Number(prevMain.row_id)
              : Number(row.row_id)
            : p.read_row_id;
      nextUnread =
        watermark === null ? Math.max(p.unread_count - 1, 0) : listUnread(db, row.conversation_id, p.user_id, watermark);
    }
    if (nextLastRead !== p.last_read_message_id || nextUnread !== p.unread_count) {
      db.prepare('UPDATE conversation_participants SET last_read_message_id=?,unread_count=? WHERE conversation_id=? AND user_id=?').run(
        nextLastRead,
        nextUnread,
        row.conversation_id,
        p.user_id,
      );
    }
  }
}
