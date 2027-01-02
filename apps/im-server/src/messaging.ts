import { agentMessageSources } from './pa-principal.js';
import {captureContactChanges, contactsRevision} from './contact-changes.js';
import { chatHttp, chatRelayHttp, type ChatSystemNotice } from '@nano/product-contracts/im-chat-http';
import { chatRoute } from './chat-http.js';
import {
  isViewerAgentOwner,
  projectFailureNoticeForPeerAgent,
  projectFailureNoticeForViewer,
  resolveRecipientDeliveryStatus,
} from './agent-health.js';
import { readHistoryItems } from './read-history.js';
import {
  chatAllowed,
  canAgentAccessConversation,
  canDeliverRelayToNode,
  groupHasPrivateAgent,
  groupHasProjectAgent,
  isFeishuBoundOwnerShadow,
  isOwnerInternalConversation,
  ownerDirect,
  providerFacts,
  publishCollaborationScopeTransitionEffects,
  reconcileMessageDeliveryStatus,
  changeGroupMembership,
  projectGroupDirects,
  storedProviderFacts,
} from './collaboration.js';
import { matchesExternalChannel } from './channels.js';
import { captureDynamicGroupTitles, conversationName } from './conversation-name.js';
import { resolveThreadTitle, setManualThreadTitle } from './thread-titles.js';
import { sortedJsonAscii } from '@nano/product-contracts/serialization';
import {
  MAX_ANNOTATION_COMMENT_LENGTH,
  MAX_ANNOTATION_CONTEXT_LENGTH,
  MAX_ANNOTATION_JSON_BYTES,
  MAX_ANNOTATION_LABEL_LENGTH,
  MAX_ANNOTATION_QUOTE_LENGTH,
  MAX_ANNOTATION_SELECTOR_LENGTH,
  MAX_ANNOTATION_TEXT_OFFSET,
  MAX_ATTACHMENT_ANNOTATIONS_PER_MESSAGE,
  MAX_REPLY_QUOTED_TEXT_LENGTH,
  chatTaskCards,
  findSticker,
  formatStickerPreview,
  interactiveResponse,
  isLegacyPermissionFallbackContent,
  modelInteractiveContent,
  normalizeAttachmentUrlPath,
  presentPermissionRequest,
  type AgentPublication,
  type ChatPermission,
  type AttachmentAnnotationAnchor,
  type AttachmentAnnotationBatchItem,
  type AttachmentAnnotationBatchItemInput,
  type AttachmentAnnotationInput,
  type AttachmentAnnotationRef,
  type ChatPublicationReceipt,
  type MessageSticker,
  type TaskCardRef,
} from '@nano/product-contracts';
import { MAX_MESSAGE_ATTACHMENTS, messageInput, messageMetadata, sendPrincipal, type MessageInput, type SendPrincipal, type SendMessageCommand } from './message-input.js';
import { MessageRecords, isHiddenOwnerOnlySystemNotice, type MessageMetadata, type MessageEventFrame, type MessageRelayRecord } from './message-records.js';
import type { ChatAttachment, ChatMessage } from '@nano/product-contracts';
import { contactDetail, contactPage, mentionContactNames, peoplePage, personProfile } from './contacts.js';
import { resolveMessagePreviews, sanitizeMessagePreviewLinks } from './message-previews.js';
import { allowedBrowserOrigins } from './server.js';
import { lifecycle, lifecycleAllows, requireLifecycle } from './agent-lifecycle.js';
import { ownTaskNotice, taskNotice, captureTaskContextAccess, revokeLostTaskContextAccess, taskContextEligible, taskContextEntryAllowed, taskContextRevocation } from './task-context-access.js';
import {RelayDelivery} from './relay-delivery.js';
import { assertMessageAttempt, messageAttemptPayload } from './message-attempts.js';
import { executionCleanupRevision } from './agent-deletion.js';
import {
  defaultSpace,
  isHumanAccount,
  canAccessSpace,
  canActorAccess,
  agentAvailable,
  canAgentUseCompanySpace,
  canCollaborateWithAgent,
  canContactPersonalAgent,
  canTeamContactAgent,
  ownerAccount,
  sharesActivePrivateGroupWithAgent,
} from "./identity.js";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { removeCachedThumbnail } from "./media.js";
import {
  all,
  one,
  now,
  chatId,
  fail,
  body,
  params,
  query,
  transaction,
  type Row,
  type ImContext,
} from "./context.js";
import { conversationAccess, conversationRowAccess, qualifiedUser, readableConversationIds } from "./conversation-access.js";
import {
  assertCanHardDeleteDirectConversation,
  hiddenConversationSet,
  hideConversationInTx,
  isActiveOrPendingPersonalConversation,
  isConversationHidden,
  unhideConversationReadersInTx,
} from "./conversation-hidden.js";
import { searchMessages } from './message-search.js';
import { extractAnnotationSearchText, summarizeBatchAnnotations } from './annotation-text.js';
import { analyzeLexicalQuery } from './lexical-search.js';
import { assertThreadQuote, clearThreadUnread, listUnread, listUnreadThreads, markThreadRead, resolveMainUnreadAnchor, resolveThreadUnreadAnchor, threadAddressesAgent, threadRelayMetadata, threadRootOrFail, unreadThreadBreakdown } from './threads.js';
import { validateTimeZone, type InteractionContext } from "@nano/product-contracts";
import { Interactions } from './interactions.js';
import { WorkerPermissionCards } from './worker-permission-cards.js';
import { InteractionBackground } from './interaction-background.js';
import { attachHumanAvatars } from './human-avatar-projection.js';

const mentionTag = /<mention\s+type="user"\s+target_id="([^"]+)"\s*\/>/g;

function readableMentions(content: string, members: Row[], directory?: ReadonlyMap<string, string>): string {
  const names = new Map(members.map(user => [user.user_id ?? user.id, user.display_name || user.id]));
  return content.replace(mentionTag,
    (_tag, id: string) => `@${names.get(id) || directory?.get(id) || 'unknown'}`);
}

// Resolve only missing references, once per response. Never persist reader-specific names.
function mentionDirectory(db: ImContext['db'], viewerId: string, items: {content: string; chat: Row}[]) {
  const ids = new Set<string>();
  for (const {content, chat} of items) {
    if (!content.includes('<mention')) continue;
    const members = new Set(chat.participant_ids);
    for (const match of content.matchAll(mentionTag)) if (!members.has(match[1]!)) ids.add(match[1]!);
  }
  if (!ids.size) return;
  const viewer = qualifiedUser(db, viewerId);
  if (isHumanAccount(db, viewer)) return mentionContactNames(db, viewer, ids);
}

function readableConversation(db: ImContext['db'], id: string, userId: string) {
  const c = one(db, "SELECT * FROM conversations WHERE id=?", id);
  const access = c && conversationRowAccess(db, c, userId);
  if (!c || !access) fail(404, "conversation_id not found");
  return {c, access};
}

function findSnippetMatch(text: string, terms: readonly string[]): { index: number; length: number } | null {
  const lower = text.toLowerCase();
  for (const candidate of terms) {
    if (!candidate) continue;
    const index = lower.indexOf(candidate);
    if (index >= 0) return { index, length: candidate.length };
  }
  return null;
}

function assertProjectAgentCrossGroupShare(
  db: ImContext['db'],
  callerOwnerId: string,
  targetGroupId: string | null,
  finalMemberRows: Row[],
  confirmed: boolean,
): void {
  const globalProjectAgents = finalMemberRows.filter(
    m => m.agent_id && !m.is_stale && (m.collaboration_scope ?? 'team') === 'project' && m.work_mode === 'global',
  );
  if (!globalProjectAgents.length) return;
  const conflictingAgentIds: string[] = [];
  for (const projAgent of globalProjectAgents) {
    if (confirmed && projAgent.agent_owner_id === callerOwnerId) continue;
    const targetExt = new Set(
      finalMemberRows
        .filter(
          m =>
            !m.agent_id &&
            !String(m.username).startsWith('agent:') &&
            !String(m.username).startsWith('shadow:') &&
            m.username !== 'system' &&
            m.user_owner_id !== projAgent.agent_owner_id,
        )
        .map(m => String(m.id)),
    );
    if (!targetExt.size) continue;
    const otherGroups = all(
      db,
      `SELECT c.id FROM conversations c
       JOIN conversation_participants cp ON cp.conversation_id=c.id
       JOIN users ua ON ua.id=cp.user_id
       WHERE ua.username=? AND c.id!=? AND c.type='group' AND c.visibility='private'
         AND c.external_source IS NULL AND c.dissolved_at IS NULL`,
      `agent:${projAgent.agent_id}`,
      targetGroupId ?? '',
    );
    const hasDifferentExternalGroup = otherGroups.some(og => {
      const otherExt = new Set(
        all(
          db,
          `SELECT u.id FROM conversation_participants cp
           JOIN users u ON u.id=cp.user_id
           WHERE cp.conversation_id=? AND u.username NOT LIKE 'agent:%' AND u.username NOT LIKE 'shadow:%'
             AND u.username!='system' AND u.owner_id!=?`,
          og.id,
          projAgent.agent_owner_id,
        ).map(r => String(r.id)),
      );
      if (!otherExt.size) return false;
      return otherExt.size !== targetExt.size || [...targetExt].some(uid => !otherExt.has(uid));
    });
    if (hasDifferentExternalGroup) conflictingAgentIds.push(String(projAgent.agent_id));
  }
  if (conflictingAgentIds.length) {
    fail(409, {
      code: 'project_agent_cross_group_confirmation_required',
      agent_ids: [...new Set(conflictingAgentIds)],
      message:
        'This global project assistant already participates in another private group with different external members. Confirm sharing its global memory and workspace context across groups.',
    });
  }
}

function projectContactChanges(ctx: ImContext, groupId: string) {
  const ids = all(ctx.db, `SELECT ap.agent_id FROM conversation_participants p JOIN users u ON p.user_id=u.id
    JOIN agent_profiles ap ON u.username='agent:'||ap.agent_id
    WHERE p.conversation_id=? AND ap.collaboration_scope='project'`, groupId);
  if (ids.length) return captureContactChanges(ctx, {agentIds:ids.map(a => a.agent_id)});
}

function broadcastRestoredProjectDirects(db: ImContext['db'], groupId: string, s: Messaging): void {
  for (const [, directs] of projectGroupDirects(db, groupId)) {
    for (const id of directs) s.membership(id, s.members(id).map(u => u.id));
  }
}
export class Messaging {
  readonly records: MessageRecords;
  readonly workerPermissions: WorkerPermissionCards;
  readonly interactions: Interactions;
  readonly background: InteractionBackground;
  readonly delivery:RelayDelivery;
  constructor(readonly ctx: ImContext) {
    this.workerPermissions=new WorkerPermissionCards(ctx);
    this.interactions=new Interactions(ctx);this.delivery=new RelayDelivery(ctx);
    this.background=new InteractionBackground(ctx.db, this.interactions);
    this.records=new MessageRecords(ctx.db,{interactions:this.interactions,agentUserId:id=>this.agentUser(id).id,
      agentWait:(root,session,turn,viewer)=>ctx.gateway.work?.agentWait(root,session,turn,viewer),
      messageWait:(id,hasRelay)=>hasRelay === false && this.ctx.updates ? null : this.ctx.updates?.messageWait(id),
      sanitizePreview:(text)=>this.ctx.publicUrl?.trim() ? sanitizeMessagePreviewLinks(text, allowedBrowserOrigins(this.ctx.publicUrl)) : text,
      publish:(frame,enabled)=>this.publishEvent(frame,enabled),
      publishUnhidden:(conversationId,userIds)=>this.publishUnhidden(conversationId,userIds)});
  }
  private publishEvent(frame:MessageEventFrame,publish:boolean):void {
    if(!publish)return;
    this.publishCommitted(frame);
    // The PA source-event trigger does not observe streaming text or owner-only permission notices.
    if(frame.event_type==='message.delta')return;
    const notice = (frame.data?.system_notice ?? null) as { kind?: unknown } | null;
    if (notice?.kind === 'agent_permission_mode_changed') return;
    this.wakePersonalEvent(frame.event_id);
  }
  /** Wake active PA bindings with newly persisted observation events for a committed event ID. */
  wakePersonalEvent(eventId:number):void {
    for(const binding of all(this.db,"SELECT DISTINCT b.* FROM personal_agent_bindings b JOIN pa_source_events e ON e.binding_id=b.binding_id JOIN pa_policies p ON p.binding_id=b.binding_id WHERE b.status='active' AND e.source_event_id=?",eventId))this.ctx.personal?.wake(binding);
  }
  /** Wake active PA bindings that have pending observation or revocation events for a conversation. */
  wakePersonalForConversation(conversationId:string):void {
    for(const binding of all(this.db,"SELECT DISTINCT b.* FROM personal_agent_bindings b JOIN pa_source_events e ON e.binding_id=b.binding_id WHERE b.status='active' AND e.state='pending' AND (e.conversation_id=? OR json_extract(e.payload_json,'$.conversation_id')=?)",conversationId,conversationId))this.ctx.personal?.wake(binding);
  }
  /** Broadcast a frame whose durable event already committed, without repeating the wake policy.
   * Notes:
   *   Transaction owners that must not announce a rolled-back write call this after commit.
   */
  publishCommitted(frame:MessageEventFrame):void {
    this.ctx.usageFacts?.message(frame);
    const notice = (frame.data?.system_notice ?? null) as { kind?: unknown; owner_user_id?: unknown } | null;
    if (notice?.kind === 'agent_permission_mode_changed' && typeof notice.owner_user_id === 'string' && notice.owner_user_id) {
      this.ctx.gateway.broadcast([notice.owner_user_id], frame);
    } else {
      this.ctx.gateway.broadcast('conversation-readers',frame);
    }
    if (frame.message_id) {
      const unhidden = this.records.takeDeferredUnhidden(frame.message_id);
      if (unhidden) this.publishUnhidden(unhidden.conversationId, unhidden.userIds);
    }
  }
  /** Broadcast a post-commit `conversation.unhidden` notice only to awakened human viewers. */
  publishUnhidden(conversationId: string, userIds: readonly string[]): void {
    const unique = [...new Set(userIds.filter(Boolean))];
    if (!unique.length) return;
    this.ctx.gateway.broadcast(unique, {
      op: "event",
      event_type: "conversation.unhidden",
      conversation_id: conversationId,
      data: { conversation_id: conversationId },
    });
  }
  /** Hide a conversation from the caller's personal list without altering membership or history. */
  hideConversation(principal: Row, id: string): void {
    this.prepareHideConversation(principal, id)();
  }
  prepareHideConversation(principal: Row, id: string) {
    if (principal.kind === "gateway" || !isHumanAccount(this.db, principal)) {
      fail(403, { code: "human_viewer_required", message: "Human viewer required" });
    }
    this.access(principal, id, undefined, "read");
    if (isActiveOrPendingPersonalConversation(this.db, id)) {
      fail(403, {
        code: "personal_assistant_chat_protected",
        message: "Active or pending Personal Assistant chat cannot be removed from list.",
      });
    }
    return () => {
      transaction(this.db, () => {
        hideConversationInTx(this.db, id, principal.id);
      });
      this.ctx.gateway.broadcast([principal.id], {
        op: "event",
        event_type: "conversation.hidden",
        conversation_id: id,
        data: { conversation_id: id },
      });
    };
  }
  get db() {
    return this.ctx.db;
  }
  principal(req: FastifyRequest): Row {
    const token = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    const gateway = this.ctx.gateway.authenticate(token);
    return gateway ? { ...gateway, kind: "gateway" } : this.ctx.identity.authenticateRequest(req);
  }
  agentUser(agentId: string | undefined): Row {
    if (!agentId) fail(404, "agent not found");
    const a = one(this.db, "SELECT * FROM agent_profiles WHERE agent_id=? AND is_stale=0", agentId);
    if (!a) fail(404, "agent not found");
    let u = one(this.db, "SELECT * FROM users WHERE username=?", `agent:${agentId}`);
    if (!u) {
      const id = chatId("u_");
      this.db
        .prepare(
          `INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES(?,?,?,?,?,'active')`,
        )
        .run(id, `agent:${agentId}`, a.display_name, a.owner_id, now());
      u = one(this.db, "SELECT * FROM users WHERE id=?", id);
    }
    return { ...u!, owner_id: a.owner_id, space_id: a.space_id };
  }
  actor(u:Row, profile?:Row) {return {...this.records.actor({id:u.id,username:u.username,display_name:u.display_name,is_stale:u.is_stale}, profile), ...(u.is_deleted ? {is_deleted:true} : {})};}
  members(id: string): Row[] {
    return all(
      this.db,
      `SELECT u.*,COALESCE(NULLIF(u.display_name,''),ap.display_name,u.display_name) AS resolved_display_name,ap.is_stale,d.state='deleted' AS is_deleted FROM conversation_participants cp JOIN users u ON u.id=cp.user_id LEFT JOIN agent_profiles ap ON u.username GLOB 'agent:*' AND ap.agent_id=substr(u.username,7) LEFT JOIN agent_deletions d ON d.agent_id=ap.agent_id WHERE cp.conversation_id=? ORDER BY cp.rowid`,
      id,
    ).map(({ resolved_display_name, ...row }) => ({ ...row, display_name: resolved_display_name }));
  }
  mentionedUsers(conversationId:string,content:string):Row[] {
    if (!content || !content.includes('<mention')) return [];
    const targets = new Set([...content.matchAll(/<mention\s+type="user"\s+target_id="([^"]+)"\s*\/>/g)].map(match => match[1]));
    if (!targets.size) return [];
    return this.members(conversationId).filter(user=>targets.has(user.id));
  }
  /** Read system Task recipients from the frozen member IDs rather than member-editable text. */
  messageMentions(message:Row):Row[] {
    const task = taskNotice(message);
    if (!task) return this.mentionedUsers(message.conversation_id,message.content);
    const targets = new Set(task.mentioned_user_ids);
    return this.members(message.conversation_id).filter(user=>targets.has(user.id));
  }
  messageMentionedAgents(message:Row):string[] {
    return this.messageMentions(message).filter(user=>user.username.startsWith('agent:')).map(user=>user.username.slice(6));
  }
  /** Resolve the same XML mention format used by Web and native clients. */
  mentionedAgents(conversationId: string, content: string): string[] {
    return this.mentionedUsers(conversationId,content).filter(user=>user.username.startsWith("agent:")).map(user=>user.username.slice(6));
  }
  access(principal: Row, id: string, agentId?: string, mode: "read" | "write" = "read"): Row {
    const c = one(this.db, "SELECT * FROM conversations WHERE id=?", id);
    if (!c) fail(404, "conversation_id not found");
    let uid = principal.id;
    if (principal.kind === "gateway") {
      const agent = agentId
        ? one(
            this.db,
            "SELECT * FROM agent_profiles WHERE agent_id=? AND node_id=? AND owner_id=? AND is_stale=0",
            agentId,
            principal.node_id,
            principal.owner_id,
          )
        : undefined;
      const personal=agentId?one(this.db,"SELECT * FROM personal_agent_bindings WHERE agent_id=?",agentId):undefined;
      if(personal) {
        this.ctx.personal!.authority(principal,{agent_id:agentId});
        if(mode==="write" && !this.ctx.personal!.ownerConversation(personal,id))fail(403,"personal_reviewed_delivery_required");
        if(!this.ctx.personal!.sourceAllowed(personal,id,mode))fail(404,"conversation_id not found");
        return this.ctx.personal!.sourceAccess(personal,id,mode)!;
      }
      if (!agent || !agentAvailable(this.db, agent)) fail(404, "conversation_id not found");
      if ((agent.collaboration_scope ?? "team") === "owner_only" && !isOwnerInternalConversation(this.db, c.id, agent.owner_id) && !isFeishuBoundOwnerShadow(this.db, c, agent)) {
        if (mode === "write") fail(403, { code: "collaboration_scope_restricted", message: "This assistant is set to Private and can only communicate with its owner and the owner's own assistants." });
        fail(404, "conversation_id not found");
      }
      if (!canAgentAccessConversation(this.db, agent, c)) {
        if (mode === "write" && (agent.collaboration_scope ?? "team") === "project") {
          fail(403, { code: "collaboration_scope_restricted", message: "This assistant is set to Project scope and can only communicate within shared private groups and active project members." });
        }
        fail(404, "conversation_id not found");
      }
      uid = this.agentUser(agentId!).id;
    }
    if (principal.kind !== "gateway") this.ctx.identity.requireSpace(principal, c.space_id);
    const access = conversationRowAccess(this.db,c,uid);
    if (!access || (mode === "write" && !access.is_member)) fail(404,"conversation_id not found");
    if (mode === "write" && access.dissolved_at) fail(409,{code:"conversation_dissolved",message:"This conversation is read-only after dissolution"});
    if (mode === "write" && !access.can_write) {
      if (access.write_blocked_reason === "agent_private") {
        fail(403, { code: "agent_private", message: "This assistant is currently private and unavailable for external messages." });
      }
      if (access.write_blocked_reason === "agent_project_restricted") {
        fail(403, { code: "agent_project_restricted", message: "This assistant is only available to members sharing an active private group with it." });
      }
      fail(404, "conversation_id not found");
    }
    return access;
  }

  /** Project an authorized conversation for a reader.
   *
   * Args:
   *   id: Stable conversation ID.
   *   userId: Identity whose access and preferences are checked.
   *   readerId: Identity used only for the display name; PA reads may use owner access.
   * Returns:
   *   Conversation metadata with a reader-relative title and unchanged access flags.
   */
  conversation(id: string, userId: string, readerId = userId): Row {
    const {c, access} = readableConversation(this.db, id, userId);
    return this.conversationRows([{c, access}], userId, readerId)[0]!;
  }

  /** Batch-project conversation titles and participant rosters for already-authorized search hits. */
  searchConversationSummaries(ids: string[], readerId: string, readableSet: ReadonlySet<string>): Map<string, Row> {
    const summaries = new Map<string, Row>();
    if (!ids.length) return summaries;
    for (const id of ids) {
      if (!readableSet.has(id)) fail(404, "conversation_id not found");
    }
    const convRows = all(
      this.db,
      "SELECT * FROM conversations WHERE id IN (SELECT value FROM json_each(?))",
      JSON.stringify(ids),
    );
    const membersByChat = this.listMembers(ids);
    for (const c of convRows) {
      const members = membersByChat.get(c.id) ?? [];
      summaries.set(c.id, {
        title: conversationName(c, members, readerId),
        participants: members,
        participant_ids: members.map(m => m.id),
      });
    }
    for (const id of ids) {
      if (!summaries.has(id)) fail(404, "conversation_id not found");
    }
    return summaries;
  }

  private listMembers(ids: string[]) {
    const members = new Map<string, Row[]>();
    // The policy uses the Agent profile owner, which can differ from the backing user's owner.
    for (const row of all(this.db, `SELECT cp.conversation_id, cp.is_pinned, cp.is_muted, cp.unread_count,
        u.id,u.username,COALESCE(NULLIF(u.display_name,''),ap.display_name,u.display_name) AS display_name,ap.agent_id,ap.owner_id,ap.space_id,ap.is_stale,ap.collaboration_scope,
        ap.avatar_variant,ap.node_id,b.binding_id,d.state='deleted' AS is_deleted
      FROM conversation_participants cp JOIN users u ON u.id=cp.user_id
      LEFT JOIN agent_profiles ap ON u.username GLOB 'agent:*' AND ap.agent_id=substr(u.username,7)
      LEFT JOIN personal_agent_bindings b ON b.agent_id=ap.agent_id
      LEFT JOIN agent_deletions d ON d.agent_id=ap.agent_id
      WHERE cp.conversation_id IN (SELECT value FROM json_each(?)) ORDER BY cp.rowid`, JSON.stringify(ids))) {
      const group = members.get(row.conversation_id);
      if (group) group.push(row);
      else members.set(row.conversation_id, [row]);
    }
    return members;
  }

  private conversationRows(visible: {c: Row; access: Row}[], userId: string, readerId = userId,
    membersByChat = this.listMembers(visible.map(({c}) => c.id))) {
    if (!visible.length) return [];
    const ids = JSON.stringify(visible.map(({c}) => c.id));
    const previews = new Map(all(this.db, `
      SELECT c.id, m.content, m.permission_request_json, m.sticker_json, m.system_notice_json, m.sender_type, m.sender_display_name, m.sender_source_id,
        u.display_name AS account_display_name, i.message_id AS card_id, i.preview_title,
        CASE WHEN i.message_id IS NOT NULL THEN json_extract(m.attachments_json, '$[0].file_name') END AS card_attachment_name,
        r.revision, ap.node_id,
        EXISTS(SELECT 1 FROM messages WHERE conversation_id=c.id AND delivery_status='running') AS running
      FROM conversations c
      LEFT JOIN messages m ON m.rowid=(SELECT x.rowid FROM messages x
        WHERE x.conversation_id=c.id AND x.thread_root_id IS NULL AND x.created_at=c.last_message_at ORDER BY x.rowid DESC LIMIT 1)
      LEFT JOIN message_interactive i ON i.message_id=m.id
      LEFT JOIN users u ON u.id=m.sender_user_id
      LEFT JOIN conversation_execution_cleanup r ON r.conversation_id=c.id
      LEFT JOIN agent_profiles ap ON ap.agent_id=c.config_agent_id
      WHERE c.id IN (SELECT value FROM json_each(?))`, ids).map(row => [row.id, row]));
    const unread = new Map(all(this.db, `SELECT conversation_id, count(*) AS unread_thread_count,
        sum(unread_count) AS thread_unread_sum FROM thread_follows
      WHERE conversation_id IN (SELECT value FROM json_each(?)) AND user_id=? AND unread_count>0
      GROUP BY conversation_id`, ids, readerId).map(row => [row.conversation_id, row]));
    const hidden = hiddenConversationSet(this.db, visible.map(({c}) => c.id), userId);
    const viewerLocaleRaw = String(one(this.db, 'SELECT locale FROM users WHERE id=?', readerId)?.locale ?? '').toLowerCase();
    const viewerLocale: 'zh' | 'en' = viewerLocaleRaw.startsWith('en') ? 'en' : 'zh';
    const rows = visible.map(({c,access}) => this.conversationRow(c, access, membersByChat.get(c.id) ?? [],
      previews.get(c.id)!, unread.get(c.id), userId, readerId, hidden.has(c.id), viewerLocale));
    const directory = readerId === userId ? mentionDirectory(this.db, userId, rows) : undefined;
    const origins = allowedBrowserOrigins(this.ctx.publicUrl);
    return rows.map(({chat, content}) => {
      if (content) chat.last_message_preview = sanitizeMessagePreviewLinks(readableMentions(content, chat.participants, directory), origins).slice(0, 120);
      return chat;
    });
  }

  private conversationRow(c: Row, access: Row, members: Row[], lastMessage: Row,
    unread: Row | undefined, userId: string, readerId: string, isHidden = false, viewerLocale: 'zh' | 'en' = 'zh') {
    // Stored previews can end inside a mention tag. Resolve from the full message
    // before truncating so existing conversations also recover on refresh.
    const storedPreview = c.last_message_preview || lastMessage?.card_attachment_name || c.last_message_preview;
    const rawContent = lastMessage?.content?.trim() ?? "";
    const permissionPreview = (() => {
      if (!lastMessage?.permission_request_json) return null;
      try {
        const perms = JSON.parse(String(lastMessage.permission_request_json)) as ChatPermission[];
        if (!Array.isArray(perms) || perms.length === 0) return null;
        if (perms.some(p => Boolean(p.worker)) || isLegacyPermissionFallbackContent(rawContent, perms)) {
          return presentPermissionRequest(perms[0]!, viewerLocale).previewText;
        }
      } catch {
        // Ignore malformed permission_request_json.
      }
      return null;
    })();
    const content = permissionPreview ?? rawContent;
    const lastSticker = lastMessage?.sticker_json
      ? (() => { try { return JSON.parse(lastMessage.sticker_json) as MessageSticker; } catch { return null; } })()
      : null;
    const preview = content || (lastSticker ? formatStickerPreview(lastSticker, 'zh') : storedPreview);
    const senderName = c.type === "group" && !lastMessage?.system_notice_json
      && (lastMessage?.sender_type === "user" || lastMessage?.sender_type === "agent")
      ? lastMessage.sender_display_name?.trim() || lastMessage.sender_source_id || lastMessage.account_display_name?.trim() || null
      : null;
    const prefs = members.find(u => u.id === userId) ?? {};
    const agents = members.filter((u) => u.username.startsWith("agent:"));
    const chat: Row = {
      ...Object.fromEntries(
        [
          "id",
          "title",
          "type",
          "owner_id",
          "space_id",
          "creator_id",
          "last_message_preview",
          "last_message_at",
          "config_agent_id",
          "config_profile_version",
          "external_source",
          "external_chat_id",
          "created_at",
        ].map((key) => [key, c[key]]),
      ),
      title: conversationName(c, members, readerId),
      visibility:c.visibility, dissolved_at:c.dissolved_at,
      is_member:access.is_member,is_observer:access.is_observer,is_hidden:isHidden,can_write:access.can_write,write_blocked_reason:access.write_blocked_reason ?? null,can_join:access.can_join,can_change_visibility:access.can_change_visibility,
      execution_cleanup_revision: lastMessage.revision ?? 0,
      participants: members.map((u) => this.actor(u,u)),
      participant_ids: members.map((u) => u.id),
      direct_kind:
        c.type === "direct"
          ? agents.length === 2
            ? "agent-agent"
            : agents.length
              ? "user-agent"
              : "user-user"
          : null,
      is_pinned: !!prefs.is_pinned,
      is_muted: !!prefs.is_muted,
      unread_count: prefs.unread_count ?? 0,
      ...(readerId
        ? unreadThreadBreakdown(prefs.unread_count ?? 0, unread)
        : { main_unread_count: prefs.unread_count ?? 0, unread_thread_count: 0 }),
      last_message_preview: preview,
      last_message_sender_name: senderName,
      last_message_card: !preview && lastMessage?.card_id ? {title: lastMessage.preview_title} : null,
      last_message_sticker: !content && lastSticker ? lastSticker : null,
      // Conversation previews, including Personal Agent sources, only need the public summary.
      last_message_system_notice: projectFailureNoticeForViewer(this.db, JSON.parse(lastMessage?.system_notice_json ?? "null")),
      run_state: lastMessage.running ? "running" : "idle",
      source_agent_id: c.config_agent_id ?? (agents.length === 1 ? agents[0]!.username.slice(6) : null),
      source_node_id: c.config_agent_id ? lastMessage.node_id : agents.length === 1 ? agents[0]!.node_id : null,
    };
    return {chat, content};
  }
  conversations(userId: string, scope = "joined", options?: { includeHidden?: boolean }): Row[] {
    if (!["joined","public"].includes(scope)) fail(400,"invalid scope");
    const user = qualifiedUser(this.db,userId);
    if (!user) fail(403,"account access required");
    const filterHidden = scope === "joined" && !options?.includeHidden && !user.username.startsWith("agent:");
    const rows = scope === "public" ? all(this.db,"SELECT * FROM conversations WHERE space_id='company:default' AND type='group' AND visibility='public' AND dissolved_at IS NULL ORDER BY COALESCE(last_message_at,created_at) DESC")
      : all(this.db, `SELECT c.* FROM conversations c
      LEFT JOIN conversation_participants p ON p.conversation_id=c.id AND p.user_id=?
      WHERE c.dissolved_at IS NULL
        ${filterHidden ? "AND NOT EXISTS (SELECT 1 FROM conversation_user_hidden h WHERE h.conversation_id=c.id AND h.user_id=?)" : ""}
        AND (p.user_id IS NOT NULL OR EXISTS(SELECT 1 FROM conversation_historical_readers h WHERE h.conversation_id=c.id AND h.user_id=?) OR (c.type='direct' AND EXISTS (
        SELECT 1 FROM conversation_participants cp JOIN users u ON u.id=cp.user_id
        JOIN agent_profiles a ON u.username GLOB 'agent:*' AND a.agent_id=substr(u.username,7) WHERE cp.conversation_id=c.id AND (a.owner_id=? OR EXISTS(SELECT 1 FROM personal_agent_bindings b WHERE b.agent_id=a.agent_id AND b.owner_user_id=?)))))
      ORDER BY COALESCE(p.is_pinned,0) DESC,COALESCE(c.last_message_at,c.created_at) DESC`,
        ...(filterHidden ? [userId, userId, userId, userId, userId] : [userId, userId, userId, userId]));
    if (!rows.length) return [];
    const ids = rows.map(c => c.id);
    const members = this.listMembers(ids);
    const history = new Map(all(this.db, `SELECT conversation_id, max(user_id=?) AS mine
      FROM conversation_historical_readers WHERE conversation_id IN (SELECT value FROM json_each(?))
      GROUP BY conversation_id`, userId, JSON.stringify(ids)).map(row => [row.conversation_id, !!row.mine]));
    const visible = rows.flatMap(c => {
      const access = conversationRowAccess(this.db, c, userId, {
        user, members: members.get(c.id) ?? [], archived: history.has(c.id), historical: history.get(c.id) ?? false,
      });
      return access ? [{c, access}] : [];
    });
    return this.conversationRows(visible, userId, userId, members);
  }

  resolveParticipants(principal: Row, actors: Row[], ids: string[] = [], group = true, space?: string): string[] {
    let result = ids.map((id) =>
      id.startsWith("agent:") ? this.agentUser(id.slice(6)).id : id.replace(/^user:/, ""),
    );
    const actorAccount = principal.kind === "agent" ? ownerAccount(this.db, principal.owner_id) : principal;
    for (const a of actors) {
      if (a.type === "agent") {
        const profile = one(
          this.db,
          "SELECT * FROM agent_profiles WHERE agent_id=? AND is_stale=0",
          a.id,
        );
        if (!profile) fail(404, "agent not accessible");
        if (group && profile.owner_id !== principal.owner_id) {
          if (canCollaborateWithAgent(this.db, actorAccount, profile)) {
            fail(403, { code: "agent_owner_required", message: "Only the assistant owner can add this assistant to a group (agent not accessible)." });
          }
          fail(404, "agent not accessible");
        }
        result.push(this.agentUser(a.id).id);
      } else if (a.type === "user") result.push(a.id);
      else fail(400, "invalid actor type");
    }
    result = [...new Set(result)];
    const callerAgentProfile = principal.kind === "agent" && principal.username?.startsWith("agent:")
      ? one(this.db, "SELECT * FROM agent_profiles WHERE agent_id=?", principal.username.slice(6))
      : undefined;
    for (const id of result) {
      const u = one(this.db, "SELECT * FROM users WHERE id=?", id);
      if (!u) fail(404, "participant not found");
      const profile = u.username.startsWith("agent:")
        ? one(this.db, "SELECT * FROM agent_profiles WHERE agent_id=?", u.username.slice(6)) : undefined;
      const callerScope = callerAgentProfile?.collaboration_scope ?? "team";
      if (callerAgentProfile && (profile ? profile.owner_id : u.owner_id) !== principal.owner_id) {
        if (callerScope === "owner_only") {
          const ownerCouldSee = profile
            ? canCollaborateWithAgent(this.db, actorAccount, profile)
            : canAccessSpace(actorAccount, "company:default") && u.membership_status === "active";
          if (ownerCouldSee) {
            fail(403, { code: "collaboration_scope_restricted", message: "This assistant is set to Private and can only communicate with its owner and the owner's own assistants." });
          }
        } else if (callerScope === "project" && !sharesActivePrivateGroupWithAgent(this.db, id, callerAgentProfile.agent_id)) {
          const ownerCouldSee = profile
            ? canCollaborateWithAgent(this.db, actorAccount, profile)
            : canAccessSpace(actorAccount, "company:default") && u.membership_status === "active";
          if (ownerCouldSee) {
            fail(403, { code: "collaboration_scope_restricted", message: "This assistant is set to Project scope and can only communicate with members sharing an active private group with it." });
          }
        }
      }
      const sameOwnerAgent = !!profile && profile.owner_id === principal.owner_id && agentAvailable(this.db, profile);
      const visible = profile
        ? (sameOwnerAgent && (canAccessSpace(actorAccount, profile.space_id) || principal.kind === "agent")) || canCollaborateWithAgent(this.db, actorAccount, profile)
        : u.id === principal.id || u.owner_id === principal.owner_id || (canActorAccess(this.db, principal.id, "company:default") && u.membership_status === "active");
      if (!visible || (space && !canActorAccess(this.db, id, space))) fail(404, "participant not found");
      if (group && u.username.startsWith("agent:") && !one(this.db,
        "SELECT 1 FROM agent_profiles WHERE agent_id=? AND owner_id=? AND is_stale=0", u.username.slice(6), principal.owner_id)) {
        fail(403, { code: "agent_owner_required", message: "Only the assistant owner can add this assistant to a group (agent not accessible)." });
      }
    }
    return result;
  }
  createConversation(p: Row, b: Row, force = false, inheritedSpace?: string): Row {
    return this.prepareCreateConversation(p, b, force).execute();
  }
  /** Authorize against live profiles before creating a chat or unhiding an existing direct. */
  prepareCreateConversation(p: Row, b: Row, force = false, onCreateInTx?: (id:string)=>void): {existingId?: string; execute: () => Row} {
    if (!chatHttp.createConversation.body.shape.title.safeParse(b.title).success
        || !chatHttp.createConversation.body.shape.type.safeParse(b.type).success) fail(422, "title and valid type required");
    const trimmedTitle = typeof b.title === "string" ? b.title.trim() : "";
    if (b.type !== "group" && !trimmedTitle) fail(422, "title and valid type required");
    const titleIsCustom = b.type === "group" && trimmedTitle.length > 0 ? 1 : 0;
    const ids = this.resolveParticipants(
      p,
      b.participants ?? [],
      b.participant_ids ?? [],
      b.type === "group",
    );
    if (!ids.length && b.type !== "group") fail(422, "participants required");
    if (b.visibility !== undefined && !["public","private"].includes(b.visibility)) fail(422,"invalid visibility");
    if (p.kind === "agent" && ids.some(id=>id !== p.id && one(this.db,"SELECT username FROM users WHERE id=?",id)?.username.startsWith("agent:")))
      fail(403,"An Agent can add only itself, not other Agents");
    if(b.type==='direct' && ids.filter(id=>id!==p.id).length===1) {
      const canonical=one(this.db,"SELECT b.* FROM personal_agent_bindings b JOIN users u ON u.username='agent:'||b.agent_id WHERE b.owner_user_id=? AND u.id=? AND b.status='active'",p.id,ids.find(id=>id!==p.id)!);
      if (canonical) return {existingId: canonical.conversation_id, execute: () => this.conversation(canonical.conversation_id, p.id)};
    }
    const fullIds = ids.includes(p.id) ? [...ids] : [p.id, ...ids];
    const memberRows = fullIds.map(id => one(this.db, `SELECT u.id,u.username,u.owner_id AS user_owner_id,ap.agent_id,ap.owner_id,ap.owner_id AS agent_owner_id,ap.space_id,ap.collaboration_scope,ap.work_mode,ap.profile_version,ap.is_stale
      FROM users u LEFT JOIN agent_profiles ap ON u.username='agent:'||ap.agent_id WHERE u.id=?`, id)).filter(Boolean) as Row[];
    const profiles = memberRows.filter(row => !!row.agent_id);
    const callerProfile = p.kind === "agent" ? profiles.find(row => row.id === p.id) : undefined;
    const hasPrivateAgent = profiles.some(row => (row.collaboration_scope ?? "team") === "owner_only");
    const hasProjectAgent = profiles.some(row => (row.collaboration_scope ?? "team") === "project");
    const allSameOwner = memberRows.every(row => (row.agent_id ? row.agent_owner_id : row.user_owner_id) === p.owner_id);
    if (callerProfile && (callerProfile.collaboration_scope ?? "team") === "owner_only" && (!allSameOwner || b.visibility === "public")) {
      fail(403, { code: "collaboration_scope_restricted", message: "This assistant is set to Private and can only communicate with its owner and the owner's own assistants." });
    }
    if (callerProfile && (callerProfile.collaboration_scope ?? "team") === "project" && b.visibility === "public") {
      fail(403, { code: "collaboration_scope_restricted", message: "This assistant is set to Project scope and cannot create public groups." });
    }
    if (b.type === "group" && hasPrivateAgent) {
      if (!allSameOwner) {
        fail(409, { code: "private_agent_in_group", message: "Private assistants can only share groups with their owner and same-owner assistants." });
      }
      if (b.visibility === "public") {
        fail(409, { code: "private_agent_in_group", message: "Groups containing a private assistant must be private." });
      }
    }
    if (b.type === "group" && hasProjectAgent && b.visibility === "public") {
      fail(409, { code: "project_agent_requires_private_group", message: "Groups containing a project assistant must be private." });
    }
    if (b.type === "group" && hasProjectAgent) {
      assertProjectAgentCrossGroupShare(this.db, p.owner_id, null, memberRows, b.confirm_project_context_share === true && p.kind !== "agent");
    }
    const space = "company:default";
    // Runtime users carry no human membership; their live profile and owner confer scope.
    if (p.kind === "agent") {
      if (!canActorAccess(this.db, p.id, space)) fail(404, "resource not accessible");
    } else this.ctx.identity.requireSpace(p, space);
    if (ids.some(id => !canActorAccess(this.db, id, space))) fail(404, "participant not found");
    const orderedIds = [p.id, ...ids.filter(id => id !== p.id)];
    if (b.type === "direct" && orderedIds.length !== 2)
      fail(400, "direct conversation requires two participants");
    const pairKey = [...orderedIds].sort().join("|");
    const key = b.type === "direct" && !force ? `${space}|${pairKey}` : null;
    if (key) {
      const existing = one(this.db,"SELECT id FROM conversations WHERE direct_key=?",key);
      if (existing && conversationAccess(this.db,existing.id,p.id)) {
        return {existingId: existing.id, execute: () => {
          const unhidden = unhideConversationReadersInTx(this.db, existing.id, [p.id]);
          if (unhidden.length) this.publishUnhidden(existing.id, unhidden);
          return this.conversation(existing.id,p.id);
        }};
      }
    }
    return {execute: () => {
      const id = chatId("c_");
      const publishContacts = b.type === 'group' && hasProjectAgent
        ? captureContactChanges(this.ctx, {agentIds:profiles.filter(row => row.collaboration_scope === 'project').map(row => row.agent_id)}) : undefined;
      const effectiveVisibility = b.type === "group" && !hasPrivateAgent && !hasProjectAgent ? b.visibility ?? (allSameOwner ? "private" : "public") : "private";
      transaction(this.db, () => {
        this.db
          .prepare(
            "INSERT INTO conversations(id,title,title_is_custom,type,owner_id,creator_id,direct_key,created_at,space_id,visibility) VALUES(?,?,?,?,?,?,?,?,?,?)",
          )
          .run(id, trimmedTitle, titleIsCustom, b.type, p.owner_id, p.id, key, now(), space, effectiveVisibility);
        for (const uid of orderedIds)
          this.db
            .prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,?)")
            .run(id, uid);
        const profiles = orderedIds
          .map((uid) =>
            one(
              this.db,
              "SELECT ap.agent_id,ap.profile_version FROM agent_profiles ap JOIN users u ON u.username='agent:'||ap.agent_id WHERE u.id=?",
              uid,
            ),
          )
          .filter(Boolean);
        if (profiles.length === 1)
          this.db
            .prepare("UPDATE conversations SET config_agent_id=?,config_profile_version=? WHERE id=?")
            .run(profiles[0]!.agent_id, profiles[0]!.profile_version, id);
        onCreateInTx?.(id);
      });
      publishContacts?.();
      this.membership(id, orderedIds);
      if (b.type === "group" && effectiveVisibility === "private" && hasProjectAgent) {
        broadcastRestoredProjectDirects(this.db, id, this);
      }
      return this.conversation(id, p.id);
    }};
  }
  membership(id: string, recipients: string[]) {
    this.ctx.gateway.broadcast(recipients, {
      op: "event",
      event_type: "conversation.membership_changed",
      data: { conversation_id: id },
    });
  }
  /** Read the public projection through its persistence owner. */
  message(id:string):ChatMessage {return this.records.message(id);}
  /** Persist and publish an event using the established recipient/wake policy. */
  event(id:string,messageId:string|null,type:string,data:object,status='completed',publish=true):MessageEventFrame {return this.records.event(id,messageId,type,data,status,publish);}
  /** Insert controlled message metadata after the caller has authorized the sender. */
  insertMessage(cId:string,sender:string,type:string,content:string,attachments:ChatAttachment[]=[],key:string|null=null,status='completed',extra:MessageMetadata={}):ChatMessage {
    return this.records.insert(cId,sender,type,content,attachments,key,status,extra);
  }
  copyReferences(source: string, target: string, value: string): string {
    return value.replace(
      /\/im\/v1\/conversations\/([^/\s]+)\/(images|attachments)\/([\w-]+)/g,
      (match, cId, kind, imageId) => {
        if (cId !== source || source === target) return match;
        const old = one(
          this.db,
          "SELECT * FROM message_images WHERE conversation_id=? AND image_id=?",
          source,
          imageId,
        );
        if (!old) fail(404, "resource not found");
        const key = `fork:${source}:${imageId}`;
        let resource = one(
          this.db,
          "SELECT * FROM message_images WHERE conversation_id=? AND source_key=?",
          target,
          key,
        );
        if (!resource) {
          const id = randomUUID().replaceAll("-", "");
          this.db
            .prepare("INSERT INTO message_images VALUES(?,?,?,?,?,?,?,?)")
            .run(
              id,
              target,
              key,
              old.sha256,
              old.content_type,
              old.file_name,
              old.byte_size,
              old.storage_name,
            );
          resource = { image_id: id };
        }
        return `/im/v1/conversations/${target}/${kind}/${resource.image_id}`;
      },
    );
  }
  /** Resolve already-copied cross-conversation URLs without mutating storage, for idempotent retry comparison. */
  normalizeExistingReferences(target: string, value: string): string {
    return value.replace(
      /(?:(https?:\/\/[^\s/]+))?(\/im\/v1\/conversations\/([^/\s]+)\/(images|attachments)\/([\w-]+))/g,
      (match, origin, path, source, kind, image) => {
        if (origin && new URL(origin).origin !== new URL(this.ctx.publicUrl).origin) return match;
        if (source === target) return path;
        const resource = one(
          this.db,
          "SELECT image_id FROM message_images WHERE conversation_id=? AND source_key=?",
          target,
          `fork:${source}:${image}`,
        );
        return resource ? `/im/v1/conversations/${target}/${kind}/${resource.image_id}` : match;
      },
    );
  }
  validateReferences(p: Row, cId: string, value: string, agentId?: string): string {
    return value.replace(
      /(?:(https?:\/\/[^\s/]+))?(\/im\/v1\/conversations\/([^/\s]+)\/(?:images|attachments)\/([\w-]+))/g,
      (match, origin, path, source, image) => {
        if (origin && new URL(origin).origin !== new URL(this.ctx.publicUrl).origin) return match;
        this.access(p, source, agentId);
        if (
          !one(
            this.db,
            "SELECT 1 FROM message_images WHERE conversation_id=? AND image_id=?",
            source,
            image,
          )
        )
          fail(404, "resource not found");
        return source === cId ? path : this.copyReferences(source, cId, path);
      },
    );
  }
  /** Authenticate private provider ingestion separately from outward message delivery. */
  incomingExternalSource(principal:Row,id:string,agentId:string):Row {
    if(principal.kind!=='gateway')fail(403,'gateway_credential_required');
    const binding=this.ctx.personal!.authority(principal,{agent_id:agentId});
    const c=one(this.db,'SELECT * FROM conversations WHERE id=? AND config_agent_id=? AND owner_id=?',id,agentId,binding.owner_id);
    const channel=c?all(this.db,'SELECT * FROM agent_channels WHERE agent_id=? AND node_id=? AND owner_id=? AND provider=? AND enabled=1',agentId,binding.node_id,binding.owner_id,c.external_source)
      .find(row=>matchesExternalChannel(row,c)):undefined;
    if(!c||!channel||!this.ctx.personal!.sourceAllowed(binding,id))fail(403,'incoming_source_not_verified');
    return {...c,owner_user_id:binding.owner_user_id};
  }
  /** Mirror authenticated provider input only into its private owner/Agent shadow. */
  incomingExternal(req:FastifyRequest):ChatMessage {
    const p=this.principal(req),id=params(req).conversation_id,b=messageInput(req.body),agentId=query(req, chatRelayHttp.externalIncoming.route).agent_id;
    const c=this.incomingExternalSource(p,id,agentId ?? fail(400, 'agent_id required'));
    if(typeof b.sender_source_id!=='string'||!b.sender_source_id||typeof b.content!=='string')fail(422,'incoming_source_required');
    if(c.type==='direct'&&!c.external_chat_id.endsWith(`:dm:${b.sender_source_id}`))fail(403,'incoming_actor_mismatch');
    const attachments=b.attachments??[];
    if(!Array.isArray(attachments)||attachments.length>MAX_MESSAGE_ATTACHMENTS)fail(422,'invalid_attachments');
    const key=req.headers['idempotency-key'];if(typeof key!=='string'||!key.startsWith('shadow:'))fail(422,'incoming_receipt_required');
    const old=one(this.db,'SELECT id FROM messages WHERE conversation_id=? AND caller_idempotency_key=?',id,key);if(old)return this.message(old.id);
    const content=this.validateReferences(p,id,b.content,agentId);
    const safeAttachments=attachments.map(a=>({url:this.validateReferences(p,id,a.url!,agentId),content_type:a.content_type,file_name:a.file_name}));
    return this.insertMessage(id,c.owner_user_id,'user',content,safeAttachments,key,'completed',{
      sender_source_id:b.sender_source_id,sender_display_name:b.sender_display_name,created_at:b.created_at,timezone:b.timezone,provider_facts:providerFacts(b.provider_facts),trackReceipts:true,
    });
  }
  /** Resolve an original message only inside the caller's authorized destination.
   *
   * Args:
   *   conversationId: Destination whose access was already checked by the caller.
   *   messageId: Optional original IM message identity.
   * Returns:
   *   Server-owned original content and sender, or undefined for an ordinary message.
   * Raises:
   *   Error: The target is absent, belongs to another chat, or cannot be replied to.
   */
  replyReference(conversationId:string,messageId?:string,quotedText?:string):ChatMessage['reply_to'] {
    const trimmedQuote = typeof quotedText === 'string' ? quotedText.trim() : '';
    if(messageId===undefined) {
      if (trimmedQuote) fail(422, 'reply_quoted_text requires reply_to_message_id');
      return;
    }
    if(typeof messageId!=='string'||!messageId)fail(422,'invalid reply target');
    if (trimmedQuote.length > MAX_REPLY_QUOTED_TEXT_LENGTH) fail(422, 'reply_quoted_text is too long');
    const original=this.records.find(messageId);
    if(!original||original.conversation_id!==conversationId)fail(404,'reply target not found');
    if(!['user','agent'].includes(original.sender_type)||!['completed','sent','pending'].includes(original.delivery_status))fail(422,'reply target is not available');
    const source=this.message(original.id);
    const replyContent = !source.content.trim() && source.attachment_annotations?.length
      ? summarizeBatchAnnotations(source.attachment_annotations)
      : source.content;
    return {message_id:source.id,sender:source.sender,content:replyContent,
      ...(trimmedQuote ? {quoted_text:trimmedQuote} : {}),
      attachments:source.attachments,
      ...(source.sticker ? {sticker:source.sticker} : {}),
      ...(source.interactive ? {interactive:modelInteractiveContent(source.interactive)} : {})};
  }

  private normalizeAnnotationAnchor(raw: AttachmentAnnotationAnchor): AttachmentAnnotationAnchor {
    const stripInvisible = (value: string): string =>
      value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '');
    const cleanQuote = (value: unknown): string | undefined => {
      if (typeof value !== 'string') return undefined;
      const trimmed = stripInvisible(value).trim();
      if (!trimmed) return undefined;
      return trimmed.length > MAX_ANNOTATION_QUOTE_LENGTH ? trimmed.slice(0, MAX_ANNOTATION_QUOTE_LENGTH) : trimmed;
    };
    const cleanContext = (value: unknown): string | undefined => {
      if (typeof value !== 'string') return undefined;
      // Preserve boundary whitespace so W3C prefix/suffix retain word-boundary disambiguation.
      const cleaned = stripInvisible(value);
      if (!cleaned) return undefined;
      return cleaned.length > MAX_ANNOTATION_CONTEXT_LENGTH ? cleaned.slice(0, MAX_ANNOTATION_CONTEXT_LENGTH) : cleaned;
    };
    const cleanTextRange = (
      start: unknown,
      end: unknown,
      kind: string,
    ): { text_start?: number; text_end?: number } => {
      if (start === undefined && end === undefined) return {};
      if (
        typeof start !== 'number' ||
        typeof end !== 'number' ||
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < 0 ||
        end < start ||
        end > MAX_ANNOTATION_TEXT_OFFSET
      ) {
        fail(422, `invalid ${kind} text range`);
      }
      return { text_start: start, text_end: end };
    };
    switch (raw.kind) {
      case 'lines':
      case 'csv-rows': {
        if (
          !Number.isInteger(raw.start) ||
          !Number.isInteger(raw.end) ||
          raw.start < 1 ||
          raw.end < raw.start ||
          raw.end > 1_000_000 ||
          raw.end - raw.start > 10_000
        ) {
          fail(422, `invalid ${raw.kind} anchor range`);
        }
        const quote = cleanQuote(raw.quote);
        return { kind: raw.kind, start: raw.start, end: raw.end, ...(quote ? { quote } : {}) };
      }
      case 'md-section': {
        const heading_id = raw.heading_id.trim();
        const heading_title = raw.heading_title.trim();
        if (!heading_id || !heading_title || heading_id.length > 200 || heading_title.length > 200) {
          fail(422, 'invalid md-section anchor');
        }
        const quote = cleanQuote(raw.quote);
        const prefix = cleanContext(raw.prefix);
        const suffix = cleanContext(raw.suffix);
        const textRange = cleanTextRange(raw.text_start, raw.text_end, 'md-section');
        return {
          kind: 'md-section',
          heading_id,
          heading_title,
          ...(quote ? { quote } : {}),
          ...(prefix ? { prefix } : {}),
          ...(suffix ? { suffix } : {}),
          ...textRange,
        };
      }
      case 'html-region': {
        const nums = [raw.x, raw.y, raw.w, raw.h, raw.viewport_width, raw.viewport_height];
        if (!nums.every(n => typeof n === 'number' && Number.isFinite(n)) || raw.x < 0 || raw.y < 0 || raw.w <= 0 || raw.h <= 0 || raw.viewport_width <= 0 || raw.viewport_height <= 0) {
          fail(422, 'invalid html-region anchor');
        }
        const clamp = (n: number) => Math.min(100_000, Math.round(n));
        const quote = cleanQuote(raw.quote);
        return {
          kind: 'html-region',
          x: clamp(raw.x),
          y: clamp(raw.y),
          w: Math.max(1, clamp(raw.w)),
          h: Math.max(1, clamp(raw.h)),
          viewport_width: Math.max(1, clamp(raw.viewport_width)),
          viewport_height: Math.max(1, clamp(raw.viewport_height)),
          ...(quote ? { quote } : {}),
        };
      }
      case 'html-dom': {
        if (raw.target_kind !== 'element' && raw.target_kind !== 'text') {
          fail(422, 'invalid html-dom target_kind');
        }
        const rawSelector = typeof raw.css_selector === 'string' ? stripInvisible(raw.css_selector).trim() : '';
        if (rawSelector.length > MAX_ANNOTATION_SELECTOR_LENGTH) {
          fail(422, 'invalid html-dom css_selector length');
        }
        const css_selector = rawSelector || undefined;
        const quote = cleanQuote(raw.quote);
        if (!css_selector && !quote) {
          fail(422, 'invalid html-dom anchor');
        }
        const prefix = cleanContext(raw.prefix);
        const suffix = cleanContext(raw.suffix);
        const textRange = cleanTextRange(raw.text_start, raw.text_end, 'html-dom');
        const rawLabel = typeof raw.label === 'string' ? stripInvisible(raw.label).replace(/\s+/g, ' ').trim() : '';
        const label = rawLabel
          ? rawLabel.length > MAX_ANNOTATION_LABEL_LENGTH
            ? rawLabel.slice(0, MAX_ANNOTATION_LABEL_LENGTH)
            : rawLabel
          : undefined;
        let headings: string[] | undefined;
        if (raw.headings !== undefined) {
          if (!Array.isArray(raw.headings) || raw.headings.length > 3) {
            fail(422, 'invalid html-dom headings');
          }
          const cleanedHeadings: string[] = [];
          for (const h of raw.headings) {
            if (typeof h !== 'string') fail(422, 'invalid html-dom headings');
            const cleanH = stripInvisible(h).replace(/\s+/g, ' ').trim();
            if (cleanH.length > 80) fail(422, 'invalid html-dom heading length');
            if (cleanH) cleanedHeadings.push(cleanH);
          }
          if (cleanedHeadings.length > 0) headings = cleanedHeadings;
        }
        let region: string | undefined;
        if (raw.region !== undefined) {
          if (typeof raw.region !== 'string') fail(422, 'invalid html-dom region');
          const cleanR = stripInvisible(raw.region).replace(/\s+/g, ' ').trim();
          if (cleanR.length > 80) fail(422, 'invalid html-dom region length');
          if (cleanR) region = cleanR;
        }
        return {
          kind: 'html-dom',
          target_kind: raw.target_kind,
          ...(css_selector ? { css_selector } : {}),
          ...(quote ? { quote } : {}),
          ...(prefix ? { prefix } : {}),
          ...(suffix ? { suffix } : {}),
          ...textRange,
          ...(label ? { label } : {}),
          ...(headings ? { headings } : {}),
          ...(region ? { region } : {}),
        };
      }
      case 'image-region': {
        const nums = [raw.x, raw.y, raw.w, raw.h];
        if (!nums.every(n => typeof n === 'number' && Number.isFinite(n)) || raw.x < 0 || raw.x > 1 || raw.y < 0 || raw.y > 1 || raw.w < 0 || raw.w > 1 || raw.h < 0 || raw.h > 1) {
          fail(422, 'invalid image-region anchor');
        }
        const round4 = (n: number) => Math.max(0, Math.min(1, Math.round(n * 10_000) / 10_000));
        const x = round4(raw.x);
        const y = round4(raw.y);
        const w = round4(Math.min(raw.w, 1 - x));
        const h = round4(Math.min(raw.h, 1 - y));
        const quote = cleanQuote(raw.quote);
        return { kind: 'image-region', x, y, w, h, ...(quote ? { quote } : {}) };
      }
      case 'pdf-page': {
        if (!Number.isInteger(raw.page) || raw.page < 1 || raw.page > 100_000) {
          fail(422, 'invalid pdf-page anchor');
        }
        const quote = cleanQuote(raw.quote);
        const prefix = cleanContext(raw.prefix);
        const suffix = cleanContext(raw.suffix);
        const textRange = cleanTextRange(raw.text_start, raw.text_end, 'pdf-page');
        return {
          kind: 'pdf-page',
          page: raw.page,
          ...(quote ? { quote } : {}),
          ...(prefix ? { prefix } : {}),
          ...(suffix ? { suffix } : {}),
          ...textRange,
        };
      }
      case 'media-timestamp': {
        if (typeof raw.time_sec !== 'number' || !Number.isFinite(raw.time_sec) || raw.time_sec < 0 || raw.time_sec > 864_000) {
          fail(422, 'invalid media-timestamp anchor');
        }
        return { kind: 'media-timestamp', time_sec: Math.round(raw.time_sec * 1000) / 1000 };
      }
    }
  }

  /** Validate and freeze an attachment annotation against its authoritative host message attachment. */
  attachmentAnnotationReference(
    conversationId: string,
    input: AttachmentAnnotationInput | undefined,
    threadRoot: string | undefined,
  ): AttachmentAnnotationRef | undefined {
    if (input === undefined) return undefined;
    const chat = one(this.db, 'SELECT external_source FROM conversations WHERE id=?', conversationId);
    if (chat?.external_source) fail(422, 'attachment annotations are not available in external chats');
    const host = this.records.find(input.attachment_message_id);
    if (!host || host.conversation_id !== conversationId) fail(404, 'attachment message not found');
    if (!['user', 'agent'].includes(host.sender_type) || !['completed', 'sent', 'pending'].includes(host.delivery_status)) {
      fail(422, 'attachment message is not available');
    }
    const hostRoot = host.thread_root_id ?? host.id;
    if (!threadRoot || threadRoot !== hostRoot) {
      fail(422, 'attachment annotation must target the attachment message thread');
    }
    const hostAttachments = JSON.parse(host.attachments_json ?? '[]') as ChatAttachment[];
    const targetPath = normalizeAttachmentUrlPath(input.attachment_url);
    const matched = hostAttachments.find(att => typeof att.url === 'string' && normalizeAttachmentUrlPath(att.url) === targetPath);
    if (!matched || typeof matched.url !== 'string') fail(422, 'attachment not found on target message');
    const anchor = input.anchor ? this.normalizeAnnotationAnchor(input.anchor) : undefined;
    const frozen: AttachmentAnnotationRef = {
      attachment_message_id: host.id,
      attachment_url: matched.url,
      file_name: (matched.file_name ?? '').trim() || targetPath.split('/').pop() || 'file',
      ...(matched.content_type ? { content_type: matched.content_type } : {}),
      ...(anchor ? { anchor } : {}),
    };
    if (Buffer.byteLength(JSON.stringify(frozen), 'utf8') > MAX_ANNOTATION_JSON_BYTES) {
      fail(422, 'attachment annotation payload exceeds maximum size');
    }
    return frozen;
  }

  /** Validate and freeze a batched multi-annotation review array on one thread reply. */
  attachmentAnnotationBatchReferences(
    conversationId: string,
    inputs: readonly AttachmentAnnotationBatchItemInput[] | undefined,
    threadRoot: string | undefined,
  ): AttachmentAnnotationBatchItem[] | undefined {
    if (inputs === undefined) return undefined;
    if (!Array.isArray(inputs) || inputs.length === 0 || inputs.length > MAX_ATTACHMENT_ANNOTATIONS_PER_MESSAGE) {
      fail(422, 'invalid attachment_annotations count');
    }
    const items: AttachmentAnnotationBatchItem[] = [];
    for (const entry of inputs) {
      const comment = typeof entry.comment === 'string' ? entry.comment.trim() : '';
      if (!comment || comment.length > MAX_ANNOTATION_COMMENT_LENGTH) {
        fail(422, 'invalid attachment annotation comment');
      }
      const ref = this.attachmentAnnotationReference(conversationId, entry, threadRoot)!;
      items.push({ ...ref, comment });
    }
    return items;
  }

  private attachmentAnnotationHostAgentIds(message: Row): string[] {
    const raw =
      message.attachment_annotations ??
      message.attachment_annotation ??
      (message.attachment_annotation_json ? JSON.parse(message.attachment_annotation_json) : null);
    const items = Array.isArray(raw) ? raw : raw ? [raw] : [];
    const agentIds = new Set<string>();
    for (const ann of items) {
      if (!ann || typeof ann.attachment_message_id !== 'string') continue;
      const host = one(
        this.db,
        "SELECT u.username FROM messages m JOIN users u ON u.id=m.sender_user_id WHERE m.id=? AND m.conversation_id=?",
        ann.attachment_message_id,
        message.conversation_id,
      );
      if (host?.username?.startsWith('agent:')) agentIds.add(host.username.slice(6));
    }
    return [...agentIds];
  }

  private publicationAttachments(principal: Row, id: string, attachments: AgentPublication['attachments'], agentId: string) {
    const submitted = attachments ?? [];
    if (submitted.length > MAX_MESSAGE_ATTACHMENTS) fail(422, 'too many attachments');
    return submitted.map(({url}) => {
      const match = typeof url === 'string' ? url.match(/^\/im\/v1\/conversations\/([^/]+)\/(?:images|attachments)\/([\w-]+)$/) : null;
      if (!url || !match) fail(422, 'attachment must belong to the destination conversation');
      const normalizedUrl = match[1] === id ? url : this.validateReferences(principal, id, url, agentId);
      const normalizedMatch = normalizedUrl.match(/^\/im\/v1\/conversations\/([^/]+)\/(?:images|attachments)\/([\w-]+)$/);
      if (!normalizedMatch || normalizedMatch[1] !== id) fail(422, 'attachment must belong to the destination conversation');
      const row = one(this.db, 'SELECT file_name,content_type FROM message_images WHERE conversation_id=? AND image_id=?', id, normalizedMatch[2]);
      if (!row) fail(404, 'attachment not found');
      return {url: normalizedUrl, file_name:row.file_name, content_type:row.content_type};
    });
  }

  private validateTaskCardRefs(principal: Row, agentId: string | undefined, refs: TaskCardRef[] | null | undefined): TaskCardRef[] | undefined {
    if (!refs?.length) return undefined;
    let validated: TaskCardRef[];
    try { validated = chatTaskCards(refs); } catch (error) { fail(422, (error as Error).message); }
    for (const ref of validated!) {
      const row = one(this.db, 'SELECT conversation_id, document_json FROM task_graphs WHERE graph_id=?', ref.graph_id);
      if (!row) fail(404, 'task card target not found');
      this.access(principal, row.conversation_id, agentId, 'read');
      const doc = JSON.parse(row.document_json);
      if (!Array.isArray(doc.nodes) || !doc.nodes.some((n: Row) => n.id === ref.node_id)) {
        fail(404, 'task card node not found');
      }
    }
    return validated!;
  }

  /** Commit a validated explicit publication under its existing dispatch identity. */
  publishAgent(principal:Extract<SendPrincipal,{kind:'gateway'}>,agentId:string,operationId:string|undefined,p:AgentPublication):ChatPublicationReceipt {
    const db=this.db;
    const key = operationId ? `${agentId}:${operationId}` : null;
    let interactive;
    try { interactive = interactiveResponse(p.interactive); } catch (error) { fail(422, (error as Error).message); }
    const previous = key
      ? this.records.publication(key)
      : undefined;
    if (previous) {
      this.access(principal, previous.conversation_id, agentId);
      const saved = this.message(previous.message_id);
      // A display-only fallback for a damaged card is not part of the original publication.
      const storedText = this.records.find(previous.message_id)?.content;
      const savedInteractive = this.interactions.publication(previous.message_id);
      const normalizedText = this.normalizeExistingReferences(previous.conversation_id, p.text.trim());
      const normalizedAttachments = (p.attachments ?? []).map(item =>
        typeof item.url === 'string' ? this.normalizeExistingReferences(previous.conversation_id, item.url) : item.url,
      );
      if (saved.reply_to?.message_id !== p.reply_to_message_id || saved.thread_root_message_id !== p.in_thread_of || storedText !== normalizedText || sortedJsonAscii(saved.attachments.map(item => item.url)) !== sortedJsonAscii(normalizedAttachments)
        || sortedJsonAscii(saved.task_cards ?? []) !== sortedJsonAscii(p.task_cards ?? [])
        || sortedJsonAscii(savedInteractive ?? null) !== sortedJsonAscii(interactive ?? null)
        || this.resolveTarget(agentId, p.to) !== previous.conversation_id) fail(409, 'Agent publication identity conflict');
      return {
        conversation_id: previous.conversation_id,
        message_id: previous.message_id,
        target_kind: previous.target_kind,
        target_id: previous.target_id,
        source_agent_id: agentId,
      };
    }
    const id = this.resolveTarget(agentId, p.to);
    const personal=one(db,"SELECT * FROM personal_agent_bindings WHERE agent_id=?",agentId);
    if(personal && id!==personal.conversation_id) fail(403,"personal_reviewed_delivery_required");
    this.access(principal, id, agentId, "write");
    const text = this.validateReferences(principal, id, p.text.trim(), agentId);
    const attachments = this.publicationAttachments(principal, id, p.attachments, agentId);
    const taskCards = this.validateTaskCardRefs(principal, agentId, p.task_cards);
    const threadRoot=threadRootOrFail(db,id,p.in_thread_of);
    const replyTo=this.replyReference(id,p.reply_to_message_id);
    assertThreadQuote(db,id,threadRoot,replyTo?.message_id);
    const rawTarget = p.to.replace(/^(?:conversation|agent|user):/, "");
    const targetUser = one(
      db,
      "SELECT * FROM users WHERE id=? OR username=?",
      rawTarget,
      `agent:${rawTarget}`,
    );
    const targetKind =
      p.to.startsWith("conversation:") || rawTarget === id
        ? "conversation_id"
        : targetUser?.username.startsWith("agent:")
        ? "agent_id"
        : "user_id";
    const targetId = targetKind === "agent_id" ? targetUser!.username.slice(6) : rawTarget;
    const { m, completedFrame } = transaction(db, () => {
      const created = this.insertMessage(
        id,
        this.agentUser(agentId).id,
        "agent",
        text,
        attachments,
        key,
        'completed',
        { interactive, ...(taskCards ? { task_cards: taskCards } : {}), reply_to:replyTo, thread_root_id:threadRoot, publish: false },
      );
      if (p.background_returns)
        this.records.background(created.id,p.background_returns);
      if(key)this.records.savePublication({dispatch_request_key:key,source_agent_id:agentId,target_kind:targetKind,target_id:targetId,conversation_id:id,message_id:created.id,created_at:now()});
      this.dispatchAgentMessageRelays(created.id, { deferDelivery: true });
      const frame = this.records.chatEvent(
        id,
        created.id,
        { type: 'message.completed', data: { content: created.content, token_usage: null } },
        'completed',
        false,
      );
      return { m: created, completedFrame: frame };
    });
    this.publishMessages([m], { deferDelivery: true });
    this.publishCommitted(completedFrame);
    if (threadRoot) this.ctx.threadTitles?.onThreadReply(m.id);
    this.deliverRelays(this.records.queuedRelays(m.id));
    const recipientHint = resolveRecipientDeliveryStatus(this.db, id, agentId, {
      mentionedAgentIds: this.mentionedAgents(id, m.content),
      replyToAgentId: replyTo?.sender.type === 'agent' ? replyTo.sender.id : null,
    });
    return {
      conversation_id: id,
      message_id: m.id,
      target_kind: targetKind,
      target_id: targetId,
      source_agent_id: agentId,
      ...recipientHint,
    };
  }
  /** Decode an authenticated HTTP send and run its transactional business command. */
  async sendMessage(req:FastifyRequest, actor=this.principal(req)):Promise<ChatMessage> {
    const q=query(req, chatHttp.createMessage.route),id=params(req).conversation_id;
    const principal=sendPrincipal(actor);
    const key=req.headers['idempotency-key'];
    if(typeof id!=='string'||q.agent_id!==undefined&&typeof q.agent_id!=='string'||key!==undefined&&typeof key!=='string')fail(422,'invalid message route');
    const rawLogicalNow = req.headers['x-nano-e2e-logical-now'];
    const e2eLogicalNow = process.env.IM_PUBLIC_MODE !== '1' && process.env.NANO_E2E_LOGICAL_CLOCK === '1'
      && typeof rawLogicalNow === 'string' && Number.isFinite(Date.parse(rawLogicalNow))
      ? new Date(Date.parse(rawLogicalNow)).toISOString()
      : undefined;
    return this.send({principal,conversationId:id,agentId:q.agent_id,key:key??null,input:messageInput(req.body)}, e2eLogicalNow);
  }
  private send(command:SendMessageCommand, e2eLogicalNow?:string):ChatMessage {
    const {principal:p,conversationId:id,agentId,key,input:b}=command,c=this.access(p,id,agentId,'write');
    let sender = p.kind!=='gateway'?p.id:p.owner_id,
      type = "user";
    if (p.kind === "gateway") {
      requireLifecycle(this.db,agentId!,b.lifecycle_revision);
      if(one(this.db,"SELECT 1 FROM personal_agent_bindings WHERE agent_id=?",agentId) && (b.sender?.type??b.sender_type)!=="agent")fail(403,"owner_identity_cannot_be_delegated");
      sender =
        b.sender?.type === "agent" || b.sender_type === "agent"
          ? this.agentUser(agentId!).id
          : p.owner_id;
      type = b.sender?.type ?? b.sender_type ?? "user";
    } else if (
      (b.sender?.id ?? b.sender_user_id) !== p.id ||
      (b.sender?.type ?? b.sender_type ?? "user") !== "user"
    )
      fail(403, "sender does not match authenticated user");
    if (typeof b.content !== "string" && b.content !== undefined) fail(422, "invalid content");
    if (b.interaction_contexts !== undefined && c.type !== 'direct') fail(422, 'Private interaction background is only supported in direct chats');
    if (c.type === 'group' && b.interaction_reply && !b.interaction_reply.action_id && !b.interaction_reply.event)
      fail(422, 'Group interaction state requires an explicit card action');
    if (b.interaction_reply !== undefined && (b.reply_to_message_id !== undefined || Boolean(b.reply_quoted_text?.trim()))) fail(422, 'Send quoted replies separately from card actions');
    if (b.interaction_reply !== undefined && (b.attachment_annotation !== undefined || b.attachment_annotations !== undefined)) fail(422, 'Send attachment annotations separately from card actions');
    if (b.attachment_annotation !== undefined && b.attachment_annotations !== undefined) fail(422, 'Provide either attachment_annotation or attachment_annotations, not both');
    if (b.interaction_reply !== undefined) return this.sendInteraction(p, id, b, key);
    if (b.interactive !== undefined && (p.kind !== 'gateway' || type !== 'agent')) fail(403, 'Only Agent messages may contain interactive replies');
    const attachments = b.attachments ?? [];
    if (attachments.length > MAX_MESSAGE_ATTACHMENTS) fail(400, "too many attachments");
    const sticker = b.sticker ?? undefined;
    if (sticker !== undefined) {
      if (p.kind === 'gateway' || type !== 'user') fail(403, 'Only human messages may send stickers');
      if (!findSticker(sticker.pack_id, sticker.sticker_id)) fail(422, 'invalid sticker');
      if (
        b.content?.trim() ||
        attachments.length ||
        b.interactive ||
        b.task_cards?.length ||
        b.attachment_annotation ||
        b.attachment_annotations?.length
      ) {
        fail(422, 'sticker messages must not include text, attachments, or cards');
      }
    }
    if (!b.content?.trim() && !attachments.length && !b.interactive && !b.task_cards?.length && !sticker && !b.attachment_annotations?.length)
      fail(400, "message content, attachments or interactive reply required");
    const taskCards = this.validateTaskCardRefs(p, agentId, b.task_cards);
    b.content = this.validateReferences(p, id, b.content ?? "", agentId);
    for (const a of attachments) a.url = this.validateReferences(p, id, a.url!, agentId);
    const old=key?this.records.attempt(id,key):undefined;
    if (old) {assertMessageAttempt(old,sender,type,messageAttemptPayload(b));return this.message(old.id);}
    const threadRoot=threadRootOrFail(this.db,id,b.thread_root_message_id ?? b.in_thread_of);
    const replyTo=this.replyReference(id,b.reply_to_message_id,b.reply_quoted_text);
    const attachmentAnnotation=this.attachmentAnnotationReference(id,b.attachment_annotation,threadRoot);
    const attachmentAnnotations=this.attachmentAnnotationBatchReferences(id,b.attachment_annotations,threadRoot);
    assertThreadQuote(this.db,id,threadRoot,replyTo?.message_id);
    // Must stay after the attempt hit: a retry returns the original message, so a carried
    // background can never reappear as a second injection or vanish from a retried send.
    // Client-supplied `interaction_contexts` are accepted but ignored; the centre decides.
    const contexts = this.background.pending(p, id);
    // Retries and history retain the timezone captured by the original send.
    const timezone = p.kind === "gateway" ? b.timezone ?? null
      : b.timezone === undefined ? one(this.db, "SELECT timezone FROM users WHERE id=?", p.id)?.timezone ?? null
      : this.updateUserTimezone(p.id, b.timezone);
    const agents = b.suppress_relay ? [] : this.relayAgents(id).filter(a=>type!=='agent' || a.agent_id!==agentId);
    const origin = p.kind==='gateway' && (c.external_source==='feishu' || c.external_source==='wechat') && c.config_agent_id===agentId && type==='user' && b.sender_source_id
      ? providerFacts(b.provider_facts) : undefined;
    // Freeze private background with its message; publish only after both are durable.
    const {m, relays} = transaction(this.db, () => {
      const m = this.insertMessage(id,sender,type,b.content ?? "",attachments,key,
        agents.length ? "pending" : "completed",{ ...(p.kind === "gateway" ? messageMetadata(b) : {}), ...(sticker ? { sticker } : {}), ...(taskCards ? { task_cards: taskCards } : {}), ...(e2eLogicalNow ? { created_at: e2eLogicalNow } : {}), provider_facts:origin,pendingRelayAgents:agents.map(a=>a.agent_id), timezone, reply_to:replyTo, attachment_annotation:attachmentAnnotation, attachment_annotations:attachmentAnnotations, thread_root_id:threadRoot, publish:false, trackReceipts:type==='user' && (p.kind!=='gateway' || Boolean(origin)) });
      this.records.saveAttempt(m.id,messageAttemptPayload(b));
      const relays = this.enqueueRelays(m,key,agents,contexts);
      if (agents.length && !relays.length) reconcileMessageDeliveryStatus(this.db, m.id);
      return {m,relays};
    });
    this.publishMessages([m]);
    if (threadRoot) {
      const relayedAgentIds = relays
        .map((relay) => { try { return String(JSON.parse(relay.payload_json).agent_id ?? ''); } catch { return ''; } })
        .filter(Boolean);
      this.ctx.threadTitles?.onThreadReply(m.id, { relayedAgentIds });
    }
    if (!b.suppress_relay) {
      const wait = this.ctx.updates?.messageWait(m.id);
      if (wait) this.event(m.conversation_id, m.id, 'node.update_wait_changed', {update_wait: wait}, 'pending');
    }
    return this.message(m.id);
  }
  private sendInteraction(p:SendPrincipal,id:string,b:MessageInput,rawKey:string|null):ChatMessage {
    if(p.kind==='gateway')fail(403,'Human viewer required');
    if (b.sticker) fail(422, 'Sticker messages must not include text, attachments, or cards');
    if (b.attachments?.length) fail(422, 'Send attachments in a separate message');
    const key = rawKey ? `interaction:${p.id}:${String(rawKey)}` : null;
    const prepared = this.interactions.prepare(p, id, b, key);
    const source=this.records.find(prepared.snapshot.source_message_id!)!;
    const root=threadRootOrFail(this.db,id,b.thread_root_message_id ?? b.in_thread_of ?? source.thread_root_id ?? undefined);
    assertThreadQuote(this.db,id,root,source.id);
    if (prepared.existing) {
      const existing=this.message(prepared.existing);
      if(existing.thread_root_message_id!==root) fail(409,'interaction destination changed');
      return existing;
    }
    // Preserve handwritten text exactly, including reference syntax and whitespace.
    const content = this.validateReferences(p, id, prepared.content);
    const timezone = b.timezone === undefined ? one(this.db, 'SELECT timezone FROM users WHERE id=?', p.id)?.timezone ?? null : this.updateUserTimezone(p.id, b.timezone);
    const { message, relays } = transaction(this.db, () => {
      const agents=this.relayAgents(id);
      const m = this.insertMessage(id, p.id, 'user', content, [], key, 'pending', { pendingRelayAgents:agents.map(a=>a.agent_id), timezone, thread_root_id:root, interaction_reply: prepared.snapshot, publish: false, trackReceipts: true });
      this.interactions.submit(p.id, m.id, prepared);
      const relays = this.enqueueRelays(m, key,agents);
      return { message: m, relays };
    });
    this.publishMessages([message]);
    if (root) {
      const relayedAgentIds = relays
        .map((relay) => { try { return String(JSON.parse(relay.payload_json).agent_id ?? ''); } catch { return ''; } })
        .filter(Boolean);
      this.ctx.threadTitles?.onThreadReply(message.id, { relayedAgentIds });
    }
    return this.message(message.id);
  }
  /** Save a foreground client's timezone and notify this user's connected Gateways.
   *
   * Args:
   *   userId: Authenticated human account, never a client-selected target.
   *   value: System timezone reported by the browser or native app.
   * Returns:
   *   The saved timezone; unchanged values do not write or broadcast.
   */
  updateUserTimezone(userId: string, value: unknown): string {
    let timezone: string;
    try { timezone = validateTimeZone(value); } catch { fail(422, "invalid timezone"); }
    const previous = one(this.db, "SELECT timezone FROM users WHERE id=?", userId)?.timezone;
    if (previous !== timezone) {
      this.db.prepare("UPDATE users SET timezone=? WHERE id=?").run(timezone, userId);
      for (const node of all(this.db, "SELECT node_id FROM nodes WHERE owner_id=?", userId))
        this.ctx.gateway.send(node.node_id, { type: "user.timezone", payload: { timezone } });
    }
    return timezone;
  }
  /** Persist a task event inside the caller's graph transaction; never publish early. */
  persistTaskNotice(id: string, sender: string, content: string, metadata: ChatSystemNotice, contextOnlyAgentId?: string, threadRootId?: string): ChatMessage {
    const m = this.insertMessage(id,sender,"system",content,[],null,"completed",{system_notice:metadata,publish:false,
      ...(this.ctx.now ? {created_at:new Date(this.ctx.now()).toISOString()} : {}),...(threadRootId?{thread_root_id:threadRootId}:{})});
    this.queueTaskNotice(m,contextOnlyAgentId);
    return m;
  }
  /** Index actual relay and observation recipients within the message transaction. */
  queueTaskNotice(m:ChatMessage,contextOnlyAgentId?:string):void {
    const relays=this.enqueueRelays(m,null,this.relayAgents(m.conversation_id),[],contextOnlyAgentId);
    const recipients=new Set<string>(relays.map(row=>JSON.parse(row.payload_json).agent_id));
    for(const binding of all(this.db,`SELECT b.* FROM pa_source_events e JOIN personal_agent_bindings b USING(binding_id)
      WHERE e.message_id=? AND e.state='pending'`,m.id)) {
      if(this.ctx.personal?.messageAllowed(binding,m))recipients.add(binding.agent_id);
    }
    for(const agentId of recipients)if(taskContextEligible(this.db,agentId,m.conversation_id))
      this.db.prepare('INSERT OR IGNORE INTO task_context_index(agent_id,message_id,conversation_id,projection_kind) VALUES(?,?,?,?)').run(agentId,m.id,m.conversation_id,'full');
  }
  /** Read one fixed authority range; the index contains references, never a second message body. */
  syncTaskContext(agentId:string, after:number, through:number|undefined, limit:number, allowedSource?:((id:string)=>boolean), pending:string[]=[]):Row {
    if(!Number.isSafeInteger(after)||after<0||through!==undefined&&(!Number.isSafeInteger(through)||through<after))fail(422,'Invalid task context cursor');
    if(!Array.isArray(pending)||pending.length>64||pending.some(id=>typeof id!=='string'))fail(422,'Invalid task context revalidation batch');
    return transaction(this.db,()=>{
      const bound=through??one(this.db,'SELECT coalesce(max(seq),0) AS seq FROM task_context_index WHERE agent_id=?',agentId)!.seq;
      const rows=all(this.db,'SELECT * FROM task_context_index WHERE agent_id=? AND seq>? AND seq<=? ORDER BY seq LIMIT ?',agentId,after,bound,Math.max(1,Math.min(64,limit||32)));
      const items=rows.map(row=>{
        const allowed=row.projection_kind==='revoked'||row.projection_kind==='full'&&taskContextEntryAllowed(this.db,row)&&(!allowedSource||allowedSource(row.conversation_id));
        const ref={seq:row.seq,message_id:row.message_id,conversation_id:row.conversation_id,projection_kind:row.projection_kind,allowed};
        if(!allowed)return ref;
        // Normal originals are available through chat only. The control channel carries no display text.
        const control=row.projection_kind==='full' && one(this.db,`SELECT json_extract(system_notice_json,'$.human_control') AS proof FROM messages
          WHERE id=? AND (json_extract(system_notice_json,'$.human_control.scope.agent_id')=?
          OR EXISTS (SELECT 1 FROM json_each(system_notice_json,'$.mentioned_user_ids') m JOIN users u ON u.id=m.value WHERE u.username='agent:'||?))`,row.message_id,agentId,agentId)?.proof;
        if(row.projection_kind==='full'&&!control)return ref;
        const m=row.projection_kind==='revoked'?taskContextRevocation(this.db,row.message_id):{
          ...this.message(row.message_id),content:'',system_notice:{kind:'task_graph',human_control:JSON.parse(control)},
        };
        if(!m)return {...ref,allowed:false};
        const c=one(this.db,'SELECT type FROM conversations WHERE id=?',row.conversation_id);
        return {...ref,input:{agent_id:agentId,conversation_id:row.conversation_id,relay_task_id:'task-context:'+row.message_id+':'+agentId,idempotency_key:row.message_id+':'+agentId,
          lifecycle_revision:lifecycle(this.db,agentId).revision,message:m,sender:m.sender,participants:[],metadata:{conversation_type:c?.type??'direct',mentioned_agent_ids:[agentId],participant_agent_ids:[agentId],task_context:true,context_only:true,...(m.thread_root_message_id?{thread_root_message_id:m.thread_root_message_id}:{})}}};
      });
      const revoked_message_ids=pending.filter(messageId=>{
        const entry=one(this.db,'SELECT * FROM task_context_index WHERE agent_id=? AND message_id=?',agentId,messageId);
        return !entry||entry.projection_kind!=='revoked'&&(!taskContextEntryAllowed(this.db,entry)||!!allowedSource&&!allowedSource(entry.conversation_id));
      });
      return {through:bound,next:rows.length<Math.max(1,Math.min(64,limit||32))?bound:rows.at(-1)!.seq,items,revoked_message_ids};
    });
  }
  private relayAgents(id: string): Row[] {
    return this.members(id).filter(u=>u.username.startsWith("agent:") && conversationAccess(this.db,id,u.id)?.can_write)
      .map(u=>one(this.db,"SELECT * FROM agent_profiles WHERE agent_id=? AND is_stale=0",u.username.slice(6))).filter(Boolean).filter(a=>lifecycle(this.db,a!.agent_id).desired==='enabled') as Row[];
  }
  /** Unified transactional relay enqueue facade for all message delivery paths. */
  dispatchMessageRelays(
    m: ChatMessage,
    options: {
      key?: string | null;
      keyPrefix?: string;
      agents?: Row[];
      excludeAgentIds?: readonly string[];
      contexts?: InteractionContext[];
      contextOnlyAgentId?: string;
      extra?: (agent: Row) => Row;
      deferDelivery?: boolean;
      requireAgentContent?: boolean;
      failureBounceTargetAgentId?: string;
      bounceSourceMessageId?: string;
    } = {},
  ): Pick<MessageRelayRecord,'relay_task_id'|'target_node_id'|'payload_json'|'conversation_id'>[] {
    const c = one(this.db,"SELECT * FROM conversations WHERE id=?",m.conversation_id);
    if (!c) return [];
    if (options.requireAgentContent) {
      if (
        m.sender_type !== "agent" ||
        m.delivery_status !== "completed" ||
        (!m.content.trim() && !m.attachments.length && !m.interactive && !m.task_cards?.length) ||
        m.content.trim() === "NO_REPLY"
      ) {
        return [];
      }
    }
    const agents = options.agents ?? this.relayAgents(m.conversation_id);
    const excluded = new Set(options.excludeAgentIds ?? []);
    const contexts = options.contexts ?? [];
    const relays: Pick<MessageRelayRecord,'relay_task_id'|'target_node_id'|'payload_json'|'conversation_id'>[] = [];
    const isTaskNotice = m.sender_type === 'system' && (m.system_notice as { kind?: unknown } | undefined)?.kind === 'task_graph';
    const isFailureBounce = m.sender_type === 'system' && (m.system_notice as { kind?: unknown } | undefined)?.kind === 'agent_processing_failed';
    const failureBounceTarget = isFailureBounce
      ? (options.failureBounceTargetAgentId
        ?? (typeof (m.system_notice as { notify_agent_id?: unknown }).notify_agent_id === 'string'
          ? String((m.system_notice as { notify_agent_id: string }).notify_agent_id)
          : null))
      : null;
    const failureBounceFailedAgent = isFailureBounce && typeof (m.system_notice as { agent_id?: unknown }).agent_id === 'string'
      ? String((m.system_notice as { agent_id: string }).agent_id)
      : null;
    const bounceSourceId = isFailureBounce && options.bounceSourceMessageId ? options.bounceSourceMessageId : null;
    const bounceSourceRow = bounceSourceId
      ? one(this.db, 'SELECT id, thread_root_id FROM messages WHERE id=?', bounceSourceId)
      : undefined;
    const members = this.members(c.id);
    const participants = members.map(u => this.actor(u));
    const participantAgentIds = members.filter(u => u.username.startsWith("agent:")).map(u => u.username.slice(6));
    const nodeMessage = agentMessageSources(this.db, m);
    for (const a of agents) {
      if (excluded.has(a.agent_id)) continue;
      if (isTaskNotice && (ownTaskNotice(m,a.agent_id) || !taskContextEligible(this.db,a.agent_id,c.id))) continue;
      if (isFailureBounce) {
        if (!failureBounceTarget || a.agent_id !== failureBounceTarget || a.agent_id === failureBounceFailedAgent) continue;
      }
      if (m.sender.type==='agent' && m.sender.id===a.agent_id) continue;
      if (lifecycle(this.db,a.agent_id).desired!=='enabled' || !agentAvailable(this.db,a)) continue;
      if (!canActorAccess(this.db, this.agentUser(a.agent_id).id, c.space_id)) continue;
      if (!chatAllowed(this.db,a.agent_id,m.id)) continue;
      const personal = one(this.db,'SELECT * FROM personal_agent_bindings WHERE agent_id=?',a.agent_id);
      if (personal && this.ctx.personal && !this.ctx.personal.messageAllowed(personal, m)) continue;
      if (!isFailureBounce && !threadAddressesAgent(this.db,m.id,a.agent_id)) continue;
      const relayKey = options.keyPrefix
        ? `${options.keyPrefix}:${m.id}:${a.agent_id}`
        : `${options.key ?? m.id}:${a.agent_id}`;
      if (one(this.db, "SELECT 1 FROM relay_tasks WHERE idempotency_key=?", relayKey)) continue;
      const background = contexts.filter(context => context.agent_id === a.agent_id);
      const id = randomUUID().replaceAll("-","");
      const annotationHostAgents = this.attachmentAnnotationHostAgentIds(m);
      const mentioned = [...new Set([...this.messageMentionedAgents(m), ...(m.interaction_reply ? [m.interaction_reply.agent_id] : []), ...(m.reply_to?.sender.type==='agent' ? [m.reply_to.sender.id] : []), ...annotationHostAgents])];
      const agentReceipt = m.receipts_requested && this.db.prepare(`
        SELECT 1 FROM message_receipts r JOIN users u ON u.id=r.recipient_id
        WHERE r.message_id=? AND u.username=?
      `).get(m.id,'agent:'+a.agent_id);
      let relayMessagePayload = nodeMessage;
      if (isFailureBounce && m.system_notice && typeof m.system_notice === 'object') {
        const projectedNotice = projectFailureNoticeForPeerAgent(m.system_notice as Record<string, unknown>);
        if (bounceSourceId) {
          projectedNotice.source_message_id = bounceSourceId;
          const { thread_root_message_id: _dropThreadRoot, ...baseNodeMessage } = nodeMessage;
          relayMessagePayload = {
            ...baseNodeMessage,
            ...(bounceSourceRow?.thread_root_id ? { thread_root_message_id: String(bounceSourceRow.thread_root_id) } : {}),
            system_notice: projectedNotice,
          };
        } else {
          relayMessagePayload = { ...nodeMessage, system_notice: projectedNotice };
        }
      }
      const threadMetadataSourceId = bounceSourceId ?? m.id;
      const payload = {lifecycle_revision:lifecycle(this.db,a.agent_id).revision,relay_task_id:id,idempotency_key:relayKey,conversation_id:c.id,agent_id:a.agent_id,
        message:relayMessagePayload,sender:m.sender,participants,metadata:{
          conversation_type:c.type,mentioned_agent_ids:mentioned,participant_agent_ids:participantAgentIds,
          ...(agentReceipt ? {agent_receipt:true} : {}),
          ...(m.sender.type==='agent' ? {source_agent_id:m.sender.id,sender_display_name:m.sender.display_name} : {}),
          ...(m.reply_to?.sender.type==='agent' ? {reply_to_agent_id:m.reply_to.sender.id} : {}),
          ...this.deliveryFacts(a.agent_id,m),
          ...threadRelayMetadata(this.db, threadMetadataSourceId, a.agent_id),
          ...(isFailureBounce ? { addressed_to_agent: true, failure_bounce: true } : {}),
          ...(m.thread_root_message_id && c.type==='group' && !isTaskNotice && !isFailureBounce ? {addressed_to_agent:true} : {}),
          config_profile_version:a.profile_version,node_epoch:one(this.db,"SELECT node_epoch FROM node_binding_state WHERE node_id=?",a.node_id)?.node_epoch ?? 0,
          ...(background.length ? {interaction_contexts:background} : {}),
          ...(a.agent_id===options.contextOnlyAgentId ? {context_only:true} : {}),
          ...(c.external_source ? {external_source:c.external_source,external_chat_id:c.external_chat_id,trigger_source:"im"} : {}),
          ...(options.extra ? options.extra(a) : {})}};
      this.db.prepare("INSERT INTO relay_tasks VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(id,m.id,c.id,a.node_id,JSON.stringify(payload),relayKey,"queued",null,null,now(),now());
      relays.push({relay_task_id:id,target_node_id:a.node_id,payload_json:JSON.stringify(payload),conversation_id:c.id});
    }
    if (!options.deferDelivery && relays.length) this.deliverRelays(relays);
    return relays;
  }
  /** Dispatch relays for a completed Agent-authored direct or group message. */
  dispatchAgentMessageRelays(messageId: string, options: { deferDelivery?: boolean } = {}): Pick<MessageRelayRecord,'relay_task_id'|'target_node_id'|'payload_json'|'conversation_id'>[] {
    const m = this.message(messageId);
    const c = one(this.db, "SELECT type FROM conversations WHERE id=?", m.conversation_id);
    if (!c || (c.type !== "direct" && c.type !== "group")) return [];
    const members = this.members(m.conversation_id);
    const agents = members
      .filter(u => u.username.startsWith("agent:") && u.id !== m.sender_user_id)
      .map(u => one(this.db, "SELECT * FROM agent_profiles WHERE agent_id=? AND is_stale=0", u.username.slice(6)))
      .filter(Boolean) as Row[];
    return this.dispatchMessageRelays(m, {
      agents,
      requireAgentContent: true,
      keyPrefix: c.type === "direct" ? "agent-dm" : "agent-reply",
      deferDelivery: options.deferDelivery,
    });
  }
  private enqueueRelays(m: ChatMessage, key: string | null = null, agents = this.relayAgents(m.conversation_id), contexts: InteractionContext[] = [], contextOnlyAgentId?: string): Pick<MessageRelayRecord,'relay_task_id'|'target_node_id'|'payload_json'|'conversation_id'>[] {
    return this.dispatchMessageRelays(m, { key, agents, contexts, contextOnlyAgentId, deferDelivery: true });
  }
  /** Queue represented user input for current participants without echoing to its PA. */
  queueRepresentedRelays(message:ChatMessage,agentId:string):void {
    this.dispatchMessageRelays(message, { excludeAgentIds: [agentId], deferDelivery: true });
  }
  /** Queue other direct-chat Agents in the same transaction as a reviewed PA message. */
  queueDirectAgentRelays(message:ChatMessage):void {
    if(one(this.db,'SELECT type FROM conversations WHERE id=?',message.conversation_id)?.type!=='direct')return;
    const senderUsername = one(this.db,'SELECT username FROM users WHERE id=?',message.sender_user_id)?.username;
    const excludeAgentIds = senderUsername?.startsWith('agent:') ? [senderUsername.slice(6)] : [];
    this.dispatchMessageRelays(message, { excludeAgentIds, deferDelivery: true });
  }
  /** Resolve authenticated provider targets or actual Web message recipients. */
  deliveryFacts(agentId:string, message:Row) {
    const b=one(this.db,'SELECT * FROM personal_agent_bindings WHERE agent_id=?',agentId);
    if(b && this.ctx.personal)return this.ctx.personal.sourceFacts(b,message);
    const provider=storedProviderFacts(this.db,message.id);
    const chat=one(this.db,'SELECT * FROM conversations WHERE id=?',message.conversation_id)!;
    const profile=one(this.db,'SELECT * FROM agent_profiles WHERE agent_id=?',agentId);
    const explicit=provider ? (provider.mentioned_bot?[agentId]:[]) : this.messageMentionedAgents(message);
    const annotationHostAgents = this.attachmentAnnotationHostAgentIds(message);
    return {owner_direct:ownerDirect(this.db,agentId,message.id),
      owner_internal:!!profile && isOwnerInternalConversation(this.db,message.conversation_id,profile.owner_id),
      ...(profile && !chat.external_source
        ? {project_allowed:canAgentAccessConversation(this.db,{...profile,collaboration_scope:'project'},chat)}
        : {}),
      addressed_to_agent:chat.type==='direct'||explicit.includes(agentId)||provider?.replied_to_bot===true||message.reply_to?.sender.id===agentId||message.interaction_reply?.agent_id===agentId||annotationHostAgents.includes(agentId),
      addressed_to_owner:false,explicit_mentioned_agent_ids:explicit,
      ...(provider||message.sender_source_id?{provider_source_time:provider?.source_time??null,context_only:provider?.context_only===true}:{})};
  }
  /** Recheck membership, scope and lifecycle before either immediate or reconnect delivery. */
  relayEligible(task: Row, payload: Row = JSON.parse(task.payload_json)): boolean {
    if (!canDeliverRelayToNode(this.db, task.target_node_id, payload, { conversationId: task.conversation_id, messageId: task.message_id })) return false;
    const epoch = one(this.db, 'SELECT node_epoch FROM node_binding_state WHERE node_id=?', task.target_node_id)?.node_epoch ?? 0;
    if (payload.metadata?.node_epoch !== undefined && payload.metadata.node_epoch !== epoch) return false;
    const agent = one(this.db,"SELECT a.*,u.id AS user_id FROM agent_profiles a JOIN users u ON u.username='agent:'||a.agent_id WHERE a.agent_id=? AND a.is_stale=0",payload.agent_id);
    if(!agent)return false;
    const entry=one(this.db,'SELECT * FROM task_context_index WHERE agent_id=? AND message_id=?',payload.agent_id,task.message_id);
    if(entry?.projection_kind==='revoked')return !!taskContextRevocation(this.db,task.message_id);
    if(entry && !taskContextEntryAllowed(this.db,entry))return false;
    if(payload.message && taskNotice(payload.message) && (!entry || !threadAddressesAgent(this.db,task.message_id,agent.agent_id)))return false;
    const personal = one(this.db,'SELECT * FROM personal_agent_bindings WHERE agent_id=?',payload.agent_id);
    const messageRow = personal ? one(this.db,'SELECT * FROM messages WHERE id=?',task.message_id) : undefined;
    if(personal && messageRow && this.ctx.personal && !this.ctx.personal.messageAllowed(personal, messageRow)) return false;
    return chatAllowed(this.db,payload.agent_id,task.message_id) && !!conversationAccess(this.db,task.conversation_id,agent.user_id)?.can_write;
  }
  deliverRelays(relays: Row[]): boolean {
    let sent=false;
    for (const node of new Set(relays.map(task=>String(task.target_node_id)))) sent=this.delivery.drain(node)||sent;
    return sent;
  }
  /** End current retry cards inside the lifecycle transaction. Publish only after commit. */
  interruptRetries(agentId: string): MessageEventFrame[] {
    const retries = all(this.db, `SELECT notice_message_id,active_retry_relay_id FROM agent_failure_notices
      WHERE failed_agent_id=? AND active_retry_relay_id IS NOT NULL`, agentId);
    return retries.map(({notice_message_id: id, active_retry_relay_id: relay}) => {
      this.db.prepare("UPDATE relay_tasks SET status='cancelled',receipt_detail='agent_disabled',updated_at=? WHERE relay_task_id=?").run(now(), relay);
      this.db.prepare("UPDATE agent_failure_notices SET active_retry_relay_id=NULL,updated_at=? WHERE notice_message_id=?").run(now(), id);
      this.db.prepare(`UPDATE messages SET system_notice_json=json_set(system_notice_json,
        '$.retry_state','failed','$.retry_interrupted',json('true')) WHERE id=?`).run(id);
      const message = this.message(id);
      return this.records.event(message.conversation_id, id, 'message.reconciled', {...message,message_id:id}, 'completed', false);
    });
  }
  /** Owner-only idempotent retry for an agent_processing_failed system notice without duplicating source bubbles. */
  retryFailedProcessing(viewer: Row, conversationId: string, noticeMessageId: string): ChatMessage {
    this.access(viewer, conversationId, undefined, 'read');
    const noticeRow = one(
      this.db,
      'SELECT * FROM agent_failure_notices WHERE notice_message_id=? AND conversation_id=?',
      noticeMessageId,
      conversationId,
    );
    if (!noticeRow) fail(404, 'failure_notice_not_found');
    if (!isViewerAgentOwner(this.db, String(viewer.id), String(noticeRow.failed_agent_id))) {
      fail(403, 'agent_owner_required');
    }
    const existingMsg = this.records.conversationMessage(conversationId, noticeMessageId);
    const existingNotice = (existingMsg.system_notice ?? {}) as Record<string, unknown>;
    if (existingNotice.kind !== 'agent_processing_failed') fail(404, 'failure_notice_not_found');
    if (existingNotice.retry_state === 'retrying' || existingNotice.retry_state === 'recovered') {
      return this.records.senderView(existingMsg, String(viewer.id));
    }

    const originalRelay = one(this.db, 'SELECT * FROM relay_tasks WHERE relay_task_id=?', noticeRow.relay_task_id);
    if (!originalRelay) fail(404, 'original_relay_not_found');
    const agent = one(
      this.db,
      'SELECT * FROM agent_profiles WHERE agent_id=? AND is_stale=0',
      noticeRow.failed_agent_id,
    );
    if (!agent || !agentAvailable(this.db, agent)) fail(409, 'agent_unavailable');
    if (lifecycle(this.db, agent.agent_id).desired !== 'enabled') fail(409, 'agent_disabled');

    let retryRelay: Pick<MessageRelayRecord, 'relay_task_id' | 'target_node_id' | 'payload_json' | 'conversation_id'> | null = null;
    let updatedMessage: ChatMessage | null = null;
    let reconciledFrame: MessageEventFrame | null = null;

    transaction(this.db, () => {
      const freshNoticeRow = one(
        this.db,
        'SELECT * FROM agent_failure_notices WHERE notice_message_id=? AND conversation_id=?',
        noticeMessageId,
        conversationId,
      );
      const freshMsg = this.records.conversationMessage(conversationId, noticeMessageId);
      const freshNotice = (freshMsg.system_notice ?? {}) as Record<string, unknown>;
      if (!freshNoticeRow || freshNotice.retry_state === 'retrying' || freshNotice.retry_state === 'recovered') {
        updatedMessage = freshMsg;
        return;
      }
      const nextRetryCount = Number(freshNoticeRow.retry_count ?? 0) + 1;
      const newRelayId = randomUUID().replaceAll('-', '');
      const retryKey = `retry:${noticeMessageId}:${nextRetryCount}`;
      const originalPayload = JSON.parse(originalRelay.payload_json) as Record<string, unknown>;
      const originalMeta = (originalPayload.metadata ?? {}) as Record<string, unknown>;
      const sourceMsg = this.message(String(freshNoticeRow.source_message_id));
      const retryPayload = {
        ...originalPayload,
        lifecycle_revision: lifecycle(this.db, agent.agent_id).revision,
        relay_task_id: newRelayId,
        idempotency_key: retryKey,
        message: sourceMsg,
        metadata: {
          ...originalMeta,
          node_epoch: one(this.db, 'SELECT node_epoch FROM node_binding_state WHERE node_id=?', agent.node_id)?.node_epoch ?? 0,
          config_profile_version: agent.profile_version,
          retry_notice_message_id: noticeMessageId,
          retry_attempt: nextRetryCount,
        },
      };
      const ts = now();
      this.db
        .prepare('INSERT INTO relay_tasks VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .run(
          newRelayId,
          freshNoticeRow.source_message_id,
          conversationId,
          agent.node_id,
          JSON.stringify(retryPayload),
          retryKey,
          'queued',
          null,
          null,
          ts,
          ts,
        );
      const nextNotice = {
        ...freshNotice,
        retry_interrupted: undefined,
        retry_state: 'retrying',
        retry_count: nextRetryCount,
      };
      this.db
        .prepare('UPDATE messages SET system_notice_json=? WHERE id=?')
        .run(JSON.stringify(nextNotice), noticeMessageId);
      this.db
        .prepare('UPDATE agent_failure_notices SET retry_count=?,active_retry_relay_id=?,updated_at=? WHERE notice_message_id=?')
        .run(nextRetryCount, newRelayId, ts, noticeMessageId);
      updatedMessage = this.message(noticeMessageId);
      reconciledFrame = this.records.event(
        conversationId,
        noticeMessageId,
        'message.reconciled',
        { ...updatedMessage, message_id: noticeMessageId },
        'completed',
        false,
      );
      retryRelay = {
        relay_task_id: newRelayId,
        target_node_id: String(agent.node_id),
        payload_json: JSON.stringify(retryPayload),
        conversation_id: conversationId,
      };
    });

    if (reconciledFrame) {
      this.publishCommitted(reconciledFrame);
    }
    if (retryRelay) {
      this.deliverRelays([retryRelay]);
    }
    return this.records.senderView(updatedMessage ?? existingMsg, String(viewer.id));
  }
  /** Publish committed system messages and attempt their already durable relay rows. */
  publishMessages(messages: ChatMessage[], options: {deferDelivery?: boolean} = {}) {
    let delivered = false;
    for (const m of messages) {
      const e = this.records.createdEvent(m.id);
      this.ctx.usageFacts?.message({event_type:e.event_type,message_id:m.id,data:m,created_at:e.created_at});
      const data = JSON.parse(e.payload_json);
      this.ctx.gateway.broadcast('conversation-readers',{op:"event",event_id:e.event_id,conversation_id:m.conversation_id,message_id:m.id,event_type:e.event_type,delivery_status:e.delivery_status,created_at:e.created_at,data:{...data,...this.message(m.id),message_id:m.id,event_id:e.event_id}});
      const unhidden = this.records.takeDeferredUnhidden(m.id);
      if (unhidden) this.publishUnhidden(unhidden.conversationId, unhidden.userIds);
      this.wakePersonalEvent(e.event_id);
      if (!options.deferDelivery) delivered = this.deliverRelays(this.records.queuedRelays(m.id)) || delivered;
    }
    return delivered;
  }
  /** Join only the caller, without changing invitation authority for other Agents. */
  prepareUpdateConversation(p: Row, id: string, b: Row) {
    const ctx = this.ctx, db = this.db;
    const prefsOnly = b.title === undefined && b.visibility === undefined;
    const c = this.access(p, id, undefined, prefsOnly ? "read" : "write");
    if (prefsOnly && (!c.is_member || c.dissolved_at)) fail(404, "conversation_id not found");
    if (b.visibility !== undefined) {
      if (!chatHttp.updateConversation.body.shape.visibility.safeParse(b.visibility).success) fail(400,"invalid visibility");
      if (b.visibility === "public" && groupHasPrivateAgent(db, id)) {
        fail(409, { code: "private_agent_in_group", message: "Groups containing a private assistant cannot be made public." });
      }
      if (b.visibility === "public" && groupHasProjectAgent(db, id)) {
        fail(409, { code: "project_agent_requires_private_group", message: "Groups containing a project assistant cannot be made public." });
      }
      if (!c.can_change_visibility) fail(403,"Only a joined company administrator can change visibility");
    }
    if (b.title !== undefined && !b.title.trim()) fail(400, "title must be non-empty");
    return () => {
      if (b.title !== undefined) {
        db.prepare("UPDATE conversations SET title=?,title_is_custom=1 WHERE id=?").run(
          b.title.trim(),
          id,
        );
      }
      if (b.visibility !== undefined) {
        const withdrawals=transaction(db,()=>{
          const before=captureTaskContextAccess(db,{conversationIds:[id]});
          db.prepare("UPDATE conversations SET visibility=? WHERE id=?").run(b.visibility,id);
          return revokeLostTaskContextAccess(db,before,p.id,m=>this.queueTaskNotice(m));
        });
        this.publishMessages(withdrawals);
        this.wakePersonalForConversation(id);
      }
      const prefChanged = b.is_pinned !== undefined || b.is_muted !== undefined;
      for (const key of ["is_pinned", "is_muted"])
        if (b[key] !== undefined)
          db.prepare(
            `UPDATE conversation_participants SET ${key}=? WHERE conversation_id=? AND user_id=?`,
          ).run(b[key] ? 1 : 0, id, p.id);
      if (b.visibility !== undefined) this.membership(id, this.members(id).map(u => u.id));
      const updated = this.conversation(id, p.id);
      if (b.title !== undefined && b.visibility === undefined) {
        ctx.gateway.broadcast('conversation-readers', {
          op: 'event',
          event_type: 'conversation.updated',
          conversation_id: id,
          data: { conversation_id: id, title: updated.title },
        });
      }
      if (prefChanged) {
        ctx.gateway.broadcast([p.id], {
          op: "event",
          event_type: "conversation.preference_updated",
          conversation_id: id,
          data: {
            conversation_id: id,
            unread_count: updated.unread_count,
            main_unread_count: updated.main_unread_count,
            unread_thread_count: updated.unread_thread_count,
            is_muted: updated.is_muted,
            is_pinned: updated.is_pinned,
          },
        });
      }
      return updated;
    };
  }

  updateConversation(p: Row, id: string, b: Row): Row {
    return this.prepareUpdateConversation(p, id, b)();
  }

  prepareDeleteConversation(p: Row, id: string) {
    const db = this.db;
    const readable = this.access(p, id, undefined, "read");
    if (readable.type === "direct" && readable.is_member) {
      assertCanHardDeleteDirectConversation(db, readable, p);
    }
    const c = readable.type === "direct" && readable.is_member && ["agent_private", "agent_project_restricted"].includes(String(readable.write_blocked_reason))
      ? readable
      : this.access(p, id, undefined, "write");
    if (c.type === "group" && c.creator_id !== p.id) fail(403, "only creator can delete group");
    return () => {
      const recipients = this.members(id).map((u) => u.id);
      if (c.type === "group") this.dissolveConversation(p.id,id);
      else {
        this.deleteDirectConversation(p.id,id);
        this.membership(id, recipients);
      }
    };
  }

  prepareAddParticipants(p: Row, id: string, reqBody: Row) {
    const ctx = this.ctx, db = this.db;
    const c = this.access(p, id, undefined, "write");
    if (c.type !== "group") fail(400, "group required");
    const ids = this.resolveParticipants(p, reqBody.participants ?? [], [], true);
    if (!ids.length) fail(400, "participants required");
    const currentMembers = all(db, `SELECT u.id,u.username,u.owner_id AS user_owner_id,ap.agent_id,ap.owner_id AS agent_owner_id,ap.node_id,ap.collaboration_scope,ap.work_mode,ap.is_stale
      FROM conversation_participants cp JOIN users u ON u.id=cp.user_id
      LEFT JOIN agent_profiles ap ON u.username='agent:'||ap.agent_id AND ap.is_stale=0
      WHERE cp.conversation_id=?`, id);
    const currentMemberIds = new Set(currentMembers.map(m => String(m.id)));
    const incomingMembers = ids.map(uid => one(db, `SELECT u.id,u.username,u.owner_id AS user_owner_id,ap.agent_id,ap.owner_id AS agent_owner_id,ap.collaboration_scope,ap.work_mode,ap.is_stale
      FROM users u LEFT JOIN agent_profiles ap ON u.username='agent:'||ap.agent_id AND ap.is_stale=0
      WHERE u.id=?`, uid)).filter(Boolean) as Row[];
    const newlyAddedMembers = incomingMembers.filter(m => !currentMemberIds.has(String(m.id)));
    const existingPrivateOwners = [...new Set(currentMembers.filter(m => m.agent_id && (m.collaboration_scope ?? "team") === "owner_only").map(m => m.agent_owner_id))];
    if (existingPrivateOwners.length > 0) {
      const allowedOwner = existingPrivateOwners[0]!;
      if (incomingMembers.some(m => (m.agent_id ? m.agent_owner_id : m.user_owner_id) !== allowedOwner)) {
        fail(409, { code: "private_agent_in_group", message: "Cannot add external members to a group containing a private assistant." });
      }
    }
    const incomingPrivateAgents = incomingMembers.filter(m => m.agent_id && (m.collaboration_scope ?? "team") === "owner_only");
    if (incomingPrivateAgents.length > 0) {
      const privateOwner = incomingPrivateAgents[0]!.agent_owner_id;
      const hasExternal = c.visibility === "public"
        || [...currentMembers, ...incomingMembers].some(m => (m.agent_id ? m.agent_owner_id : m.user_owner_id) !== privateOwner);
      if (hasExternal) {
        fail(409, { code: "private_agent_group_external_members", message: "Private assistants cannot be added to public groups or groups with external members." });
      }
    }
    const incomingProjectAgents = incomingMembers.filter(m => m.agent_id && (m.collaboration_scope ?? "team") === "project");
    if (incomingProjectAgents.length > 0 && c.visibility === "public") {
      fail(409, { code: "project_agent_requires_private_group", message: "Project assistants can only be added to private groups." });
    }
    const existingProjectAgents = currentMembers.filter(m => m.agent_id && (m.collaboration_scope ?? "team") === "project");
    for (const projAgent of existingProjectAgents) {
      const addsExternalHuman = newlyAddedMembers.some(
        m => !m.agent_id && !String(m.username).startsWith("agent:") && m.user_owner_id !== projAgent.agent_owner_id,
      );
      if (addsExternalHuman && p.owner_id !== projAgent.agent_owner_id) {
        fail(403, {
          code: "project_agent_owner_required",
          message: "Only the project assistant owner can add external members to a private group containing it.",
        });
      }
    }
    if (c.visibility === "private" && newlyAddedMembers.length > 0) {
      const finalMembers = [...currentMembers, ...newlyAddedMembers];
      assertProjectAgentCrossGroupShare(db, p.owner_id, id, finalMembers, reqBody.confirm_project_context_share === true);
    }
    const allOwnerExclusive = c.visibility !== "public"
      && [...currentMembers, ...incomingMembers].every(m => (m.agent_id ? m.agent_owner_id : m.user_owner_id) === p.owner_id);
    for (const m of incomingMembers) {
      const allowedInSpace = m.agent_id
        ? (allOwnerExclusive || canActorAccess(db, m.id, c.space_id))
        : canActorAccess(db, m.id, c.space_id);
      if (!allowedInSpace) fail(404, "participant not found");
    }
    const projects = [...existingProjectAgents, ...incomingProjectAgents];
    return () => {
      const publishContacts = projects.length && newlyAddedMembers.length
        ? captureContactChanges(ctx, {agentIds: projects.map(m => m.agent_id)}) : undefined;
      const internalAgentsBefore = currentMembers.filter(m => m.agent_id && isOwnerInternalConversation(db, id, m.agent_owner_id));
      const publishDynamicTitles = captureDynamicGroupTitles(ctx, { conversationIds: [id] });
      for (const uid of ids)
        db.prepare(
          "INSERT OR IGNORE INTO conversation_participants(conversation_id,user_id) VALUES(?,?)",
        ).run(id, uid);
      publishContacts?.();
      for (const agentMember of internalAgentsBefore) {
        if (!isOwnerInternalConversation(db, id, agentMember.agent_owner_id) && agentMember.node_id) {
          ctx.gateway.send(agentMember.node_id, {
            type: "agent.conversation.externalized",
            payload: { agent_id: agentMember.agent_id, conversation_id: id },
          });
        }
      }
      this.membership(
        id,
        this.members(id).map((u) => u.id),
      );
      publishDynamicTitles();
      if (c.visibility === "private" && newlyAddedMembers.length > 0 && (existingProjectAgents.length > 0 || incomingProjectAgents.length > 0)) {
        broadcastRestoredProjectDirects(db, id, this);
      }
      return this.conversation(id, p.id);
    };
  }

  prepareRemoveParticipant(p: Row, id: string, uid: string) {
    const ctx = this.ctx, db = this.db;
    const c = this.access(p, id, undefined, "write");
    if (c.type !== "group" || uid === c.creator_id) fail(403, "creator cannot be removed");
    return () => {
      const recipients = this.members(id).map((u) => u.id);
      const removedUser = one(db, "SELECT username FROM users WHERE id=?", uid);
      const removedAgentId = removedUser?.username?.startsWith("agent:") ? String(removedUser.username).slice(6) : undefined;
      const publishContacts = projectContactChanges(ctx, id);
      const publishDynamicTitles = captureDynamicGroupTitles(ctx, { conversationIds: [id] });
      let removedPendingReceipts = 0;
      const {effects: projectEffects, notices} = changeGroupMembership(db, c, p.id, removedAgentId, () => {
        db.prepare("DELETE FROM conversation_participants WHERE conversation_id=? AND user_id=?").run(id, uid);
        db.prepare("DELETE FROM thread_follows WHERE conversation_id=? AND user_id=?").run(id, uid);
        removedPendingReceipts = Number(db.prepare(`
          DELETE FROM message_receipts
          WHERE recipient_id=? AND status=0
            AND message_id IN (SELECT id FROM messages WHERE conversation_id=?)
        `).run(uid, id).changes);
      }, notice => this.queueTaskNotice(notice));
      if (removedPendingReceipts > 0) this.event(id, null, 'message.receipts_changed', {});
      publishContacts?.();
      this.publishMessages(notices);
      for (const [agentId, effects] of projectEffects) {
        publishCollaborationScopeTransitionEffects(ctx, agentId, `participant-removed:${id}:${uid}:${agentId}`, effects);
      }
      this.wakePersonalForConversation(id);
      ctx.gateway?.trajectory?.check();
      this.membership(id, recipients);
      publishDynamicTitles();
    };
  }

  prepareThreadTitle(p: Row, id: string, root: string, input: unknown) {
    const ctx = this.ctx, db = this.db;
    if (p.kind === 'gateway') fail(403, 'Human viewer required');
    this.access(p, id, undefined, 'write');
    const payload = chatRelayHttp.updateThreadTitle.bodySchema.safeParse(input);
    if (!payload.success) fail(400, 'invalid thread title');
    threadRootOrFail(db, id, root);
    return () => {
      return chatRelayHttp.updateThreadTitle.response.parse(
        setManualThreadTitle(ctx, id, root, payload.data.title),
      );
    };
  }

  prepareThreadFollow(p: Row, id: string, root: string, input: unknown) {
    const ctx = this.ctx, db = this.db;
    if (p.kind==='gateway') fail(403, 'Human viewer required');
    this.access(p, id, undefined, 'write');
    threadRootOrFail(db, id, root);
    const chat = one(db, 'SELECT type FROM conversations WHERE id=?', id);
    const payload = chatRelayHttp.follow.bodySchema.safeParse(input);
    if (!payload.success) fail(400, 'following must be a boolean');
    const follow = payload.data.following;
    if (!follow && chat?.type === 'direct') fail(422, 'direct_chat_thread_unfollow_not_supported');
    return () => {
      const cleared = transaction(db, () => {
        db.prepare(`INSERT INTO thread_follows(conversation_id,root_message_id,user_id,following,unread_count) VALUES(?,?,?,?,0)
          ON CONFLICT(conversation_id,root_message_id,user_id) DO UPDATE SET following=excluded.following`).run(id, root, p.id, follow ? 1 : 0);
        return follow ? 0 : clearThreadUnread(db, id, root, p.id);
      });
      if (!follow && cleared > 0) {
        const updated = this.conversation(id, p.id);
        ctx.gateway.broadcast([p.id], {
          op: "event",
          event_type: "conversation.read",
          conversation_id: id,
          data: {
            conversation_id: id,
            unread_count: updated.unread_count,
            main_unread_count: updated.main_unread_count,
            unread_thread_count: updated.unread_thread_count,
            is_muted: updated.is_muted,
            is_pinned: updated.is_pinned,
            thread_root_message_id: root,
            thread_unread_count: 0,
          },
        });
      }
      return chatRelayHttp.follow.response.parse({following:follow});
    };
  }

  joinConversation(userId: string, id: string): Row {
    return this.prepareJoinConversation(userId, id)();
  }
  prepareJoinConversation(userId: string, id: string) {
    const actor = one(this.db, "SELECT username FROM users WHERE id=?", userId);
    if (actor?.username.startsWith("agent:")) {
      const profile = one(this.db, "SELECT collaboration_scope FROM agent_profiles WHERE agent_id=?", actor.username.slice(6));
      if (["owner_only", "project"].includes(profile?.collaboration_scope ?? "team")) {
        fail(403, { code: "collaboration_scope_restricted", message: "This assistant cannot join public groups under its current collaboration scope." });
      }
    }
    const c = conversationAccess(this.db,id,userId);
    if (!c || c.type !== "group" || c.visibility !== "public") fail(404,"conversation_id not found");
    if (c.dissolved_at) fail(409,{code:"conversation_dissolved",message:"This conversation has been dissolved"});
    return () => {
      const publishDynamicTitles = captureDynamicGroupTitles(this.ctx, { conversationIds: [id] });
      this.db.prepare("INSERT OR IGNORE INTO conversation_participants(conversation_id,user_id) VALUES(?,?)").run(id,userId);
      this.membership(id,this.members(id).map(u=>u.id));
      publishDynamicTitles();
      return this.conversation(id,userId);
    };
  }
  /** Delete Direct history while retaining the new minimal withdrawal originals. */
  deleteDirectConversation(userId:string,id:string):void {
    const c=conversationAccess(this.db,id,userId);
    if(!c || (!c.can_write && !(c.is_member && ['agent_private','agent_project_restricted'].includes(String(c.write_blocked_reason)))) || c.type!=='direct')fail(404,'conversation_id not found');
    const caller = one(this.db, 'SELECT * FROM users WHERE id=?', userId);
    if (!caller) fail(404, 'conversation_id not found');
    assertCanHardDeleteDirectConversation(this.db, c, caller);
    let orphanedThumbnails: string[] = [];
    transaction(this.db,()=>{
      const candidateStorages = all(this.db, 'SELECT DISTINCT storage_name FROM message_images WHERE conversation_id=?', id).map(r => String(r.storage_name));
      const before=captureTaskContextAccess(this.db,{conversationIds:[id]});
      this.db.prepare('DELETE FROM conversations WHERE id=?').run(id);
      revokeLostTaskContextAccess(this.db,before,userId);
      orphanedThumbnails = candidateStorages.filter(storage => !one(this.db, 'SELECT 1 FROM message_images WHERE storage_name=?', storage));
    });
    if (orphanedThumbnails.length && this.ctx.dbPath && this.ctx.dbPath !== ':memory:') {
      const mediaDir = join(dirname(this.ctx.dbPath), 'message-images');
      for (const storage of orphanedThumbnails) removeCachedThumbnail(mediaDir, storage);
    }
    this.wakePersonalForConversation(id);
  }
  /** Freeze group history and close unfinished records without erasing consumed history. */
  dissolveConversation(userId: string, id: string) {
    const c = conversationAccess(this.db,id,userId);
    if (!c?.can_write) fail(404,"conversation_id not found");
    if (c.creator_id !== userId) fail(403,"only creator can delete group");
    const publishContacts = projectContactChanges(this.ctx, id);
    const {value: graphIds, effects: projectEffects, notices} = changeGroupMembership(this.db, c, userId, undefined, () => {
      const at = now();
      this.db.prepare("UPDATE conversations SET dissolved_at=? WHERE id=?").run(at,id);
      const graphIds = this.ctx.gateway.tasks.closeForConversationDissolution(id,userId,at);
      this.db.prepare("UPDATE relay_tasks SET status='cancelled',updated_at=? WHERE conversation_id=? AND status IN ('queued','sent','accepted')").run(at,id);
      return graphIds;
    }, notice => this.queueTaskNotice(notice));
    publishContacts?.();
    for (const graphId of graphIds) this.ctx.gateway.tasks.notifyChange(undefined,graphId);
    if (notices.length) this.publishMessages(notices);
    for (const [agentId, effects] of projectEffects) {
      publishCollaborationScopeTransitionEffects(this.ctx, agentId, `dissolve:${id}:${agentId}`, effects);
    }
    this.wakePersonalForConversation(id);
    this.ctx.gateway?.trajectory?.check();
    this.membership(id,this.members(id).map(u=>u.id));
  }
  /** Resolve an authorized send target.
   *
   * Args:
   *   agentId: Sending Agent identity used for membership and space checks.
   *   target: Conversation, user or Agent address accepted by message delivery.
   *   create: False for lookup without creating an empty direct conversation.
   *
   * Returns:
   *   Authorized conversation ID, or undefined for a new direct target in lookup mode.
   *
   * Side Effects:
   *   Creates a direct conversation only in the default delivery mode.
   */
  resolveTarget(agentId: string, target: string): string;
  resolveTarget(agentId: string, target: string, create: true): string;
  resolveTarget(agentId: string, target: string, create: false): string | undefined;
  resolveTarget(agentId: string, target: string, create: boolean): string | undefined;
  resolveTarget(agentId: string, target: string, create = true): string | undefined {
    const a = this.agentUser(agentId);
    const agentProfile = one(this.db, "SELECT * FROM agent_profiles WHERE agent_id=? AND is_stale=0", agentId);
    if (!agentProfile || !agentAvailable(this.db, agentProfile)) fail(404, "target not accessible");
    const callerScope = agentProfile.collaboration_scope ?? "team";
    const isPrivateAgent = callerScope === "owner_only";
    const isProjectAgent = callerScope === "project";
    const personal=one(this.db,'SELECT * FROM personal_agent_bindings WHERE agent_id=?',agentId);
    if(personal && [personal.owner_id,personal.owner_user_id,`user:${personal.owner_user_id}`,`user:${personal.owner_id}`,personal.conversation_id,`conversation:${personal.conversation_id}`].includes(target))return personal.conversation_id;
    const explicitUser = target.startsWith("user:");
    const c = explicitUser ? undefined : one(
      this.db,
      "SELECT * FROM conversations WHERE id=?",
      target.replace(/^conversation:/, ""),
    );
    if (c) {
      const isParticipant = !!one(
        this.db,
        "SELECT 1 FROM conversation_participants WHERE conversation_id=? AND user_id=?",
        c.id,
        a.id,
      );
      if (isPrivateAgent && !isOwnerInternalConversation(this.db, c.id, agentProfile.owner_id) && !isFeishuBoundOwnerShadow(this.db, c, agentProfile)) {
        fail(403, { code: "collaboration_scope_restricted", message: "This assistant is set to Private and can only communicate with its owner and the owner's own assistants." });
      }
      if (isProjectAgent && !canAgentAccessConversation(this.db, agentProfile, c)) {
        if (isParticipant || c.visibility === "public") {
          fail(403, { code: "collaboration_scope_restricted", message: "This assistant is set to Project scope and can only communicate within shared private groups and active project members." });
        }
        fail(404, "target not accessible");
      }
      if (!isParticipant || !canAgentAccessConversation(this.db, agentProfile, c)) fail(404, "target not accessible");
      return c.id;
    }
    const uid = target.replace(/^(?:user|agent):/, "");
    const u = explicitUser
      ? one(this.db, "SELECT * FROM users WHERE id=?", uid)
      : one(this.db, "SELECT * FROM users WHERE id=? OR username=?", uid, `agent:${uid}`);
    if (!u || u.username.startsWith("shadow:") || u.username === "system") fail(404, "target not accessible");
    if (u.id === a.id) fail(422, "cannot create direct conversation with self");
    const targetProfile = u.username.startsWith("agent:")
      ? one(this.db, "SELECT * FROM agent_profiles WHERE agent_id=? AND is_stale=0", u.username.slice(6))
      : undefined;
    const targetOwnerId = targetProfile ? targetProfile.owner_id : u.owner_id;
    const sameOwner = targetOwnerId === agentProfile.owner_id;
    if (!sameOwner) {
      if (isPrivateAgent) {
        fail(403, { code: "collaboration_scope_restricted", message: "This assistant is set to Private and can only communicate with its owner and the owner's own assistants." });
      }
      if (isProjectAgent && !sharesActivePrivateGroupWithAgent(this.db, u.id, agentProfile.agent_id)) {
        fail(403, { code: "collaboration_scope_restricted", message: "This assistant is set to Project scope and can only communicate with members sharing an active private group with it." });
      }
      if (targetProfile && !canCollaborateWithAgent(this.db, a, targetProfile)) {
        fail(404, "target not accessible");
      }
      const space = "company:default";
      if (!canActorAccess(this.db, a.id, space) || !canActorAccess(this.db, u.id, space)) {
        fail(404, "target not accessible");
      }
      const pairKey = [a.id, u.id].sort().join("|");
      const key = `${space}|${pairKey}`;
      const old = one(this.db, "SELECT id FROM conversations WHERE space_id=? AND (direct_key=? OR direct_key=?)", space, key, pairKey);
      if (old) return old.id;
      if (!create) return;
      const id = chatId("c_");
      const createDirect = () => {
        this.db
          .prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,direct_key,created_at,space_id) VALUES(?,?,?,?,?,?,?,?)")
          .run(id, u.display_name, "direct", a.owner_id, a.id, key, now(), space);
        for (const member of [a.id, u.id])
          this.db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,?)").run(id, member);
        if (!targetProfile) {
          this.db
            .prepare("UPDATE conversations SET config_agent_id=?,config_profile_version=? WHERE id=?")
            .run(agentProfile.agent_id, agentProfile.profile_version, id);
        }
      };
      if (this.db.isTransaction) createDirect();
      else {
        transaction(this.db, createDirect);
        this.membership(id, [a.id, u.id]);
      }
      return id;
    }
    const owner = ownerAccount(this.db, agentProfile.owner_id);
    if (targetProfile ? !agentAvailable(this.db, targetProfile) : !owner || u.membership_status !== "active") {
      fail(404, "target not accessible");
    }
    const pairKey = [a.id, u.id].sort().join("|");
    const old = one(this.db,"SELECT id FROM conversations WHERE direct_key=?",`company:default|${pairKey}`);
    if (old) return old.id;
    if (!create) return;
    const space = targetProfile && targetProfile.space_id !== agentProfile.space_id
      ? defaultSpace(owner!)
      : agentProfile.space_id;
    if (!canActorAccess(this.db, a.id, space) || !canActorAccess(this.db, u.id, space)) {
      fail(404, "target not accessible");
    }
    const key = `${space}|${pairKey}`;
    const id = chatId("c_");
    const createSameOwnerDirect = () => {
      this.db
        .prepare(
          "INSERT INTO conversations(id,title,type,owner_id,creator_id,direct_key,created_at,space_id) VALUES(?,?,?,?,?,?,?,?)",
        )
        .run(id, u.display_name, "direct", a.owner_id, a.id, key, now(), space);
      for (const member of [a.id, u.id])
        this.db
          .prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,?)")
          .run(id, member);
      if (!targetProfile) {
        this.db
          .prepare("UPDATE conversations SET config_agent_id=?,config_profile_version=? WHERE id=?")
          .run(agentProfile.agent_id, agentProfile.profile_version, id);
      }
    };
    if (this.db.isTransaction) createSameOwnerDirect();
    else {
      transaction(this.db, createSameOwnerDirect);
      this.membership(id, [a.id, u.id]);
    }
    return id;
  }
}
export function registerMessagingRoutes(app: FastifyInstance, ctx: ImContext) {
  const s = ctx.messaging,
    db = ctx.db;
  app.route({ ...chatRoute('searchMessages'), handler: req => {
    const user = ctx.identity.authenticateRequest(req), q = query(req, chatHttp.searchMessages.route);
    if (typeof q.q !== 'string' || !q.q.trim()) fail(400, 'search_query_required');
    const kind = q.kind ?? 'all', limit = q.limit === undefined ? 20 : Number(q.limit);
    if (!chatHttp.searchMessages.query.shape.kind.safeParse(kind).success || !Number.isInteger(limit) || limit < 1 || limit > 50) fail(400, 'invalid_arguments');
    let cursor: {created_at:string; id:string} | undefined;
    if (q.cursor) {
      try {
        cursor = JSON.parse(Buffer.from(q.cursor, 'base64url').toString());
        if (!cursor || typeof cursor.id !== 'string' || typeof cursor.created_at !== 'string' || !Number.isFinite(Date.parse(cursor.created_at))) throw Error();
      } catch { fail(400, 'invalid_cursor'); }
    }
    const readableSet = readableConversationIds(db, user);
    const targets = [...readableSet];
    const term = q.q.trim();
    const { highlightTerms } = analyzeLexicalQuery(term);
    const matches = searchMessages(db, {targets, kind, viewerId: user.id, terms:[term], action:'search', sort:'recent', cursor, limit:limit+1});
    const pageMatches = matches.slice(0, limit);
    const hydratedMessages = s.records.messagesByIds(pageMatches.map(row => String(row.id)));
    const conversations = s.searchConversationSummaries(
      [...new Set(hydratedMessages.map(m => m.conversation_id))],
      user.id,
      readableSet,
    );
    const hits = pageMatches.map((row, index) => {
      const message = hydratedMessages[index]!, chat = conversations.get(message.conversation_id)!;
      return {row, message, chat, content: message.content};
    });
    const directory = mentionDirectory(db, user.id, hits);
    const searchLocaleRaw = String(one(db, 'SELECT locale FROM users WHERE id=?', user.id)?.locale ?? '').toLowerCase();
    const searchLocale: 'zh' | 'en' = searchLocaleRaw.startsWith('en') ? 'en' : 'zh';
    const messages = hits.map(({row, message, chat}) => {
      const perms = message.permission_requests ?? [];
      const permissionReadable =
        perms.length > 0 &&
        (perms.some(p => Boolean(p.worker)) || isLegacyPermissionFallbackContent(message.content, perms))
          ? presentPermissionRequest(perms[0]!, searchLocale).previewText
          : null;
      const readable = permissionReadable ?? readableMentions(message.content, chat.participants, directory);
      const stickerLabel = !readable && message.sticker ? formatStickerPreview(message.sticker, 'zh') : '';
      const annotationText = extractAnnotationSearchText(message.attachment_annotations ?? message.attachment_annotation);
      const content = !findSnippetMatch(readable, highlightTerms) && annotationText && findSnippetMatch(annotationText, highlightTerms)
        ? (readable ? `${readable} · ${annotationText}` : annotationText)
        : !findSnippetMatch(readable, highlightTerms) && row.interactive_search_text
          ? String(row.interactive_search_text)
          : (readable || stickerLabel || annotationText);
      const hit = findSnippetMatch(content, highlightTerms);
      const position = hit ? hit.index : 0;
      const hitLength = hit ? hit.length : term.length;
      const start = Math.max(0, position - 40), end = Math.min(content.length, position + hitLength + 80);
      return {message_id:message.id, conversation_id:message.conversation_id, conversation_name:chat.title,
        ...(message.thread_root_message_id ? {thread_root_message_id:message.thread_root_message_id} : {}),
        sender_name:row.sender_source_id ? row.sender_display_name || row.sender_source_id : message.sender.display_name, created_at:message.created_at,
        snippet:`${start ? '…' : ''}${content.slice(start,end)}${end < content.length ? '…' : ''}`};
    });
    const last = matches[limit-1];
    return {messages, ...(matches.length > limit && last ? {next_cursor:Buffer.from(JSON.stringify({created_at:last.created_at,id:last.id})).toString('base64url')} : {})};
  } });
  app.route({ ...chatRoute('listPeople'), handler: req => {
    const viewer = ctx.identity.authenticateRequest(req);
    return peoplePage(db, viewer, query(req, chatHttp.listPeople.route));
  } });
  app.route({ ...chatRoute('getPerson'), handler: req =>
    personProfile(db, ctx.identity.authenticateRequest(req), params(req).user_id)
  });
  app.route({ ...chatRoute('listContacts'), handler: (req) => {
    const viewer = ctx.identity.authenticateRequest(req), q = query(req, chatHttp.listContacts.route);
    if (q.kind && !chatHttp.listContacts.query.shape.kind.safeParse(q.kind).success) fail(400, "invalid kind");
    return contactPage(db, viewer, q);
  } });
  app.route({ ...chatRoute('getContact'), handler: (req) => {
    const viewer = ctx.identity.authenticateRequest(req);
    const contact = contactDetail(db, viewer, params(req).user_id);
    if (!contact) fail(404, "contact not found");
    return contact;
  } });
  app.route({ ...chatRoute('createConversation'), handler: (req, reply) => {
    const p = ctx.identity.authenticateRequest(req);
    reply.code(201);
    return attachHumanAvatars(db, s.createConversation(p, body(req)));
  } });
  app.route({ ...chatRoute('listConversations'), handler: (req) => {
    const p = s.principal(req);
    const uid = p.kind === "gateway" ? s.agentUser(query(req, chatHttp.listConversations.route).agent_id).id : p.id;
    if (p.kind === "gateway") {
      const a = one(db, "SELECT node_id FROM agent_profiles WHERE agent_id=?", query(req, chatHttp.listConversations.route).agent_id);
      if (a?.node_id !== p.node_id) fail(404, "agent not found");
    }
    const res = { items: s.conversations(uid,query(req, chatHttp.listConversations.route).scope ?? "joined") };
    return p.kind === "gateway" ? res : attachHumanAvatars(db, res);
  } });
  app.route({ ...chatRelayHttp.sync.route, handler: (req) => {
    const p = ctx.identity.authenticateRequest(req);
    const cursorOnly = query(req, chatRelayHttp.sync.route).view === "cursor";
    if (cursorOnly && !qualifiedUser(db, p.id)) fail(403, "account access required");
    const max_event_id = one(db, "SELECT COALESCE(MAX(event_id),0) AS n FROM conversation_events")!.n;
    const cleanup = all(db,'SELECT * FROM conversation_execution_cleanup').filter(row=>conversationAccess(db,row.conversation_id,p.id));
    const pendingReceipts = all(db, `
      SELECT r.message_id FROM message_receipts r
      JOIN messages m ON m.id=r.message_id
      JOIN conversation_participants cp ON cp.conversation_id=m.conversation_id AND cp.user_id=r.recipient_id
      WHERE r.recipient_id=? AND r.status=0
      ORDER BY m.rowid DESC LIMIT 500
    `, p.id).map(row => String(row.message_id));
    const snapshot = {
      max_event_id,
      contacts_revision:contactsRevision(db),
      ...(cleanup.length ? {execution_cleanup_revisions:Object.fromEntries(cleanup.map(row=>[row.conversation_id,row.revision]))} : {}),
      ...(pendingReceipts.length ? {pending_receipt_message_ids:pendingReceipts} : {}),
    };
    return cursorOnly ? chatRelayHttp.syncCursor.response.parse(snapshot) : chatRelayHttp.sync.response.parse(attachHumanAvatars(db,{items:s.conversations(p.id),...snapshot}));
  } });
  app.route({ ...chatRoute('getConversation'), handler: (req) => {
    const p = s.principal(req),
      id = params(req).conversation_id;
    s.access(p, id, query(req, chatHttp.getConversation.route).agent_id);
    const conv = s.conversation(id, p.id ?? s.agentUser(query(req, chatHttp.getConversation.route).agent_id).id);
    return p.kind === "gateway" ? conv : attachHumanAvatars(db, conv);
  } });
  app.route({ ...chatRoute('joinConversation'), handler: req=>{
    const p=ctx.identity.authenticateRequest(req);
    return attachHumanAvatars(db, s.joinConversation(p.id,params(req).conversation_id));
  } });
  app.route({ ...chatRoute('updateConversation'), handler: req =>
    attachHumanAvatars(db, s.updateConversation(ctx.identity.authenticateRequest(req), params(req).conversation_id, body(req)))
  });
  app.route({ ...chatRoute('hideConversation'), handler: (req, reply) => {
    const p = s.principal(req);
    s.hideConversation(p, params(req).conversation_id);
    reply.code(204).send();
  } });
  app.route({ ...chatRoute('deleteConversation'), handler: (req, reply) => {
    s.prepareDeleteConversation(ctx.identity.authenticateRequest(req), params(req).conversation_id)();
    reply.code(204).send();
  } });
  app.route({ ...chatRoute('addParticipants'), handler: req => {
    const add = s.prepareAddParticipants(ctx.identity.authenticateRequest(req), params(req).conversation_id, body(req));
    return attachHumanAvatars(db, add());
  } });
  app.route({ ...chatRoute('removeParticipant'), handler: (req, reply) => {
    const p = ctx.identity.authenticateRequest(req), {conversation_id, user_id} = params(req);
    s.prepareRemoveParticipant(p, conversation_id, user_id)();
    reply.code(204).send();
  } });
  app.route({ ...chatRoute('markConversationRead'), handler: (req) => {
    const p = ctx.identity.authenticateRequest(req),
      id = params(req).conversation_id;
    s.access(p, id);
    const boundary = chatHttp.markConversationRead.body.safeParse(body(req));
    if (!boundary.success) fail(400, "message not found");
    const lastRead = boundary.data.last_read_message_id;
    const m = one(
      db,
      "SELECT rowid,thread_root_id FROM messages WHERE id=? AND conversation_id=?",
      lastRead, id,
    );
    if (!m) fail(400, "message not found");
    const conv = one(db, 'SELECT type, external_source FROM conversations WHERE id=?', id);
    const tracksThreads = !conv?.external_source;
    const topic = tracksThreads ? (m.thread_root_id ?? null) : null;
    const receiptMessageIds = boundary.data.receipt_message_ids;
    const isMember = Boolean(one(db, 'SELECT 1 FROM conversation_participants WHERE conversation_id=? AND user_id=?', id, p.id));
    let remainingThreadUnread: number | undefined;
    const changed = transaction(db, () => {
      if (topic) remainingThreadUnread = markThreadRead(db, id, topic, p.id, lastRead, m.rowid);
      else db.prepare(`UPDATE conversation_participants SET last_read_message_id=?,unread_count=?
        WHERE conversation_id=? AND user_id=? AND coalesce((SELECT rowid FROM messages WHERE id=last_read_message_id),0)<=?`)
        .run(lastRead, listUnread(db, id, p.id, m.rowid), id, p.id, m.rowid);
      if (!isMember) return 0;
      if (receiptMessageIds !== undefined) {
        if (!receiptMessageIds.length) return 0;
        return db.prepare(`UPDATE message_receipts SET status=2 WHERE recipient_id=? AND status<2 AND message_id IN
          (SELECT id FROM messages WHERE conversation_id=? AND id IN (SELECT value FROM json_each(?))${tracksThreads ? ' AND thread_root_id IS ?' : ''})`)
          .run(p.id, id, JSON.stringify(receiptMessageIds), ...(tracksThreads ? [topic] : [])).changes;
      }
      return db.prepare(`UPDATE message_receipts SET status=2 WHERE recipient_id=? AND status<2 AND message_id IN
        (SELECT id FROM messages WHERE conversation_id=? AND rowid<=?${tracksThreads ? ' AND thread_root_id IS ?' : ''})`)
        .run(p.id, id, m.rowid, ...(tracksThreads ? [topic] : [])).changes;
    });
    if(changed) s.event(id,null,'message.receipts_changed',{});
    const updated = s.conversation(id, p.id);
    ctx.gateway.broadcast([p.id], {
      op: "event",
      event_type: "conversation.read",
      conversation_id: id,
      data: {
        conversation_id: id,
        unread_count: updated.unread_count,
        main_unread_count: updated.main_unread_count,
        unread_thread_count: updated.unread_thread_count,
        is_muted: updated.is_muted,
        is_pinned: updated.is_pinned,
        last_read_message_id: lastRead,
        ...(topic ? { thread_root_message_id: topic, thread_unread_count: remainingThreadUnread ?? 0 } : {}),
      },
    });
    return attachHumanAvatars(db, updated);
  } });
  app.route({ ...chatRelayHttp.receipts.route, handler: req => {
    const p = ctx.identity.authenticateRequest(req);
    const input = chatRelayHttp.receipts.body.safeParse(body(req));
    if (!input.success) fail(400,'invalid message IDs');
    const ids = input.data.message_ids;
    const readIds = input.data.read_message_ids ?? [];
    const changed = transaction(db, () => {
      const delivered = ids.length ? all(db, `
        UPDATE message_receipts SET status=1 WHERE recipient_id=? AND status=0
          AND message_id IN (SELECT value FROM json_each(?))
          AND EXISTS (SELECT 1 FROM messages m JOIN conversation_participants cp
            ON cp.conversation_id=m.conversation_id AND cp.user_id=? WHERE m.id=message_id)
        RETURNING message_id
      `, p.id, JSON.stringify(ids), p.id) : [];
      const read = readIds.length ? all(db, `
        UPDATE message_receipts SET status=2 WHERE recipient_id=? AND status<2
          AND message_id IN (SELECT value FROM json_each(?))
          AND EXISTS (SELECT 1 FROM messages m JOIN conversation_participants cp
            ON cp.conversation_id=m.conversation_id AND cp.user_id=? WHERE m.id=message_id)
        RETURNING message_id
      `, p.id, JSON.stringify(readIds), p.id) : [];
      return [...delivered, ...read];
    });
    const conversations = new Set(changed.map(row=>s.records.find(row.message_id)?.conversation_id));
    for (const id of conversations) if (id) s.event(id,null,'message.receipts_changed',{});
    return chatRelayHttp.receipts.response.parse({ok:true});
  } });
  app.route({ ...chatRoute('createMessage'), handler: async (req, reply) => {
    reply.code(201);
    const principal = s.principal(req);
    const message = await s.sendMessage(req,principal);
    return principal.kind==='gateway' ? message : attachHumanAvatars(db, s.records.senderView(message,principal.id));
  } });
  app.route({ ...chatRoute('retryProcessing'), handler: req => {
    const principal = s.principal(req);
    if (principal.kind === 'gateway' || !isHumanAccount(db, principal)) fail(403, 'Human viewer required');
    const { conversation_id, message_id } = params(req);
    return attachHumanAvatars(db, s.retryFailedProcessing(principal, conversation_id, message_id));
  } });
  app.route({ ...chatRoute('readInteractionDraft'), handler: req => s.interactions.readDraft(req) });
  app.route({ ...chatRoute('saveInteractionDraft'), handler: req => s.interactions.writeDraft(req) });
  app.route({ ...chatRoute('discardInteractionBackground'), handler: (req, reply) => {
    const p = s.principal(req), cid = params(req).conversation_id;
    if (p.kind === 'gateway' || p.username?.startsWith('agent:')) fail(403, 'Human viewer required');
    s.access(p, cid, undefined, 'write');
    // Group and shadow conversations never hold a pending background.
    if (one(db, 'SELECT type FROM conversations WHERE id=?', cid)?.type !== 'direct') { reply.code(204).send(); return; }
    const result = s.background.discard(p, cid, body(req).through);
    if (!result.applied) { reply.code(204).send(); return; }
    return {discarded_through: result.discarded_through};
  } });
  app.route({ ...chatRoute('reconcileReadHistory'), handler: (req, reply) => {
    const principal = s.principal(req);
    if (principal.kind === 'gateway' || !isHumanAccount(db, principal)) fail(403, 'Human viewer required');
    const input = chatHttp.reconcileReadHistory.body.safeParse(req.body);
    if (!input.success) fail(400, 'invalid read history message IDs');
    const id = params(req).conversation_id;
    reply.header('Cache-Control', 'no-store');
    return transaction(db, () => {
      let conversation: Row;
      try { conversation = s.access(principal, id); }
      catch (error) {
        // Older IM versions return an unstructured 404 for the entire capability.
        if ((error as {statusCode?:number}).statusCode === 404) fail(404, {code:'read_history_conversation_unavailable'});
        throw error;
      }
      return {
        access: conversation.is_member ? 'member' : conversation.is_observer ? 'observer' : 'visitor',
        dissolved_at: conversation.dissolved_at ?? null,
        execution_cleanup_revision: executionCleanupRevision(ctx, id),
        is_hidden: isConversationHidden(db, id, principal.id),
        items: readHistoryItems(db, id, input.data.message_ids, req.headers['x-crewden-history-author'] === '1'),
      };
    }, 'read');
  } });
  app.route({ ...chatRoute('resolveMessagePreviews'), handler: (req, reply) => {
    const principal = ctx.identity.authenticateRequest(req);
    if (!isHumanAccount(db, principal)) fail(403, 'Human viewer required');
    const input = chatHttp.resolveMessagePreviews.body.safeParse(req.body);
    if (!input.success) fail(400, 'invalid message preview references');
    reply.header('Cache-Control', 'no-store');
    return transaction(db, () => resolveMessagePreviews(ctx, principal, input.data.references, readableMentions), 'read');
  } });
  app.route({ ...chatRoute('listAttachmentAnnotations'), handler: req => {
    const {conversation_id, message_id} = params(req);
    const principal = s.principal(req);
    s.access(principal, conversation_id);
    const q = query(req, chatHttp.listAttachmentAnnotations.route);
    const targetPath = normalizeAttachmentUrlPath(q.attachment_url);
    if (!targetPath) fail(400, 'invalid attachment_url');
    const host = s.records.find(message_id);
    if (!host || host.conversation_id !== conversation_id) fail(404, 'message not found');
    const hostRoot = host.thread_root_id ?? host.id;
    const reader = principal.kind === 'gateway' ? principal.owner_id : principal.id;
    const rows = all(
      db,
      'SELECT id, attachment_annotation_json FROM messages WHERE conversation_id=? AND thread_root_id=? AND attachment_annotation_json IS NOT NULL ORDER BY rowid ASC',
      conversation_id,
      hostRoot,
    );
    const matchingIds: string[] = [];
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.attachment_annotation_json) as AttachmentAnnotationRef | AttachmentAnnotationBatchItem[];
        const entries = Array.isArray(parsed) ? parsed : [parsed];
        if (entries.some(ann => ann.attachment_message_id === host.id && normalizeAttachmentUrlPath(ann.attachment_url) === targetPath)) {
          matchingIds.push(row.id);
        }
      } catch {
        // Ignore malformed legacy rows if any.
      }
    }
    const items = matchingIds.map(id => s.records.senderView(s.message(id), reader));
    const res = { thread_root_message_id: hostRoot, items };
    return principal.kind === 'gateway' ? res : attachHumanAvatars(db, res);
  } });
  app.route({ ...chatRoute('getMessageDetail'), handler: req => {
    const {conversation_id, message_id}=params(req);
    const principal = s.principal(req);
    s.access(principal,conversation_id,query(req, chatHttp.getMessageDetail.route).agent_id);
    const rawMsg = s.records.conversationMessage(conversation_id,message_id);
    const viewerId = principal.kind === 'gateway' ? s.agentUser(query(req, chatHttp.getMessageDetail.route).agent_id).id : principal.id;
    if (isHiddenOwnerOnlySystemNotice(rawMsg, viewerId)) fail(404, 'message not found');
    const res = {message:s.records.senderView(rawMsg,viewerId),execution_cleanup_revision:executionCleanupRevision(ctx,conversation_id)};
    return principal.kind === 'gateway' ? res : attachHumanAvatars(db, res);
  } });
  app.route({ ...chatRelayHttp.thread.route, handler: (req) => {
    const p = s.principal(req), id = params(req).conversation_id, root = params(req).root_id;
    const q = query(req, chatRelayHttp.thread.route);
    s.access(p, id, q.agent_id);
    threadRootOrFail(db, id, root);
    const reader = p.kind==='gateway' ? s.agentUser(q.agent_id).id : p.id;
    // Older native clients consume the unpaged response. Web opts into cursor pages.
    const limit = q.limit === undefined ? undefined : Number(q.limit);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 50)) fail(400, "invalid thread page size");
    function rowAt(cursor: string | undefined, fallback: number) {
      if (cursor === undefined) return fallback;
      const prefix = root + ":";
      const rowid = Number(cursor.slice(prefix.length));
      if (limit === undefined || !cursor.startsWith(prefix) || !Number.isSafeInteger(rowid) || rowid < 1) {
        fail(400, "invalid thread cursor");
      }
      return rowid;
    }
    const before = rowAt(q.before, Number.MAX_SAFE_INTEGER);
    const lower = rowAt(q.from_cursor, 0);
    const rows = limit === undefined
      ? all(db, "SELECT id FROM messages WHERE conversation_id=? AND thread_root_id=? ORDER BY rowid", id, root)
      : all(db, "SELECT id,rowid FROM messages INDEXED BY messages_thread_page WHERE conversation_id=? AND thread_root_id=? AND rowid>=? AND rowid<? ORDER BY rowid DESC LIMIT ?", id, root, lower, before, limit + 1);
    const hasOlder = limit !== undefined && rows.length > limit;
    if (hasOlder) rows.pop();
    if (limit !== undefined) rows.reverse();
    const follow = one(db, 'SELECT following FROM thread_follows WHERE conversation_id=? AND root_message_id=? AND user_id=?', id, root, reader);
    // Preserve the memory profile of legacy unbounded reads.
    const rootMsg = s.message(root);
    if (isHiddenOwnerOnlySystemNotice(rootMsg, reader)) fail(404, 'message not found');
    const replies = limit === undefined
      ? rows.map(row => s.message(row.id)).filter(m => !isHiddenOwnerOnlySystemNotice(m, reader)).map(m => s.records.senderView(m, reader))
      : s.records.historyPage(id,rows.map(row => row.id),false,reader);
    const threadUnreadAnchor = !q.before && !q.from_cursor && p.kind !== 'gateway'
      ? resolveThreadUnreadAnchor(db, id, root, reader)
      : undefined;
    const resolvedTitle = resolveThreadTitle(db, id, root, reader);
    const res = {
      ...(limit !== undefined && {next_before:hasOlder ? root + ":" + rows[0]!.rowid : null}),
      ...(resolvedTitle.title ? { title: resolvedTitle.title } : {}),
      title_source: resolvedTitle.title_source,
      ...(threadUnreadAnchor ?? {}),
      root:s.records.senderView(rootMsg,reader), following:follow?.following===1,
      items:replies.map(message => ({type:'message',message})),
    };
    return chatRelayHttp.thread.response.parse(p.kind === 'gateway' ? res : attachHumanAvatars(db,res));
  } });
  app.route({ ...chatRelayHttp.updateThreadTitle.route, handler: req => {
    return s.prepareThreadTitle(s.principal(req), params(req).conversation_id, params(req).root_id, req.body)();
  } });
  app.route({ ...chatRelayHttp.follow.route, handler: req => {
    return s.prepareThreadFollow(s.principal(req), params(req).conversation_id, params(req).root_id, req.body)();
  } });
  app.route({ ...chatRelayHttp.unreadThreads.route, handler: req => {
    const p = s.principal(req), id = params(req).conversation_id;
    s.access(p, id, query(req, chatRelayHttp.unreadThreads.route).agent_id);
    const reader = p.kind === 'gateway' ? s.agentUser(query(req, chatRelayHttp.unreadThreads.route).agent_id).id : p.id;
    return chatRelayHttp.unreadThreads.response.parse({unread_threads:listUnreadThreads(db,id,reader)});
  } });
  function historyItems(id: string, rows: Row[], viewerId: string, summary: boolean): Row[] {
    const items: Row[] = [];
    if (!rows.length) return items;
    const ids = rows.map(row => row.id);
    const boundaries = new Map<string, Row[]>();
    for (const b of all(db, `SELECT * FROM agent_config_boundaries WHERE conversation_id=?
        AND before_message_id IN (SELECT value FROM json_each(?))`, id, JSON.stringify(ids))) {
      const group = boundaries.get(b.before_message_id);
      if (group) group.push(b);
      else boundaries.set(b.before_message_id, [b]);
    }
    for (const message of s.records.historyPage(id, ids, summary, viewerId)) {
      for (const b of boundaries.get(message.id) ?? [])
        items.push({
          type: "agent_config_changed",
          id: b.boundary_id,
          conversation_id: id,
          agent_id: b.agent_id,
          before_message_id: message.id,
          applied_at: b.applied_at,
        });
      items.push({ type: "message", message });
    }
    return items;
  }

  app.route({ ...chatRoute('messageContext'), handler: req => {
    const viewer = ctx.identity.authenticateRequest(req);
    const {conversation_id: id, message_id: messageId} = params(req);
    s.access(viewer, id);
    const {direction} = query(req, chatHttp.messageContext.route);
    if (!chatHttp.messageContext.query.shape.direction.safeParse(direction).success) fail(400, "invalid direction");
    const anchor = one(db, "SELECT id,rowid FROM messages WHERE conversation_id=? AND id=? AND thread_root_id IS NULL", id, messageId);
    if (!anchor) fail(404, "message not found");
    if (isHiddenOwnerOnlySystemNotice(s.records.conversationMessage(id, messageId), viewer.id)) {
      fail(404, "message not found");
    }

    const radius = 25;
    const beforeLimit = direction === "before" ? radius * 2 : radius;
    const afterLimit = direction === "after" ? radius * 2 : radius;
    const before = direction === "after" ? [] : all(db,
      "SELECT id FROM messages WHERE conversation_id=? AND thread_root_id IS NULL AND rowid<? ORDER BY rowid DESC LIMIT ?",
      id, anchor.rowid, beforeLimit + 1);
    const after = direction === "before" ? [] : all(db,
      "SELECT id FROM messages WHERE conversation_id=? AND thread_root_id IS NULL AND rowid>? ORDER BY rowid LIMIT ?",
      id, anchor.rowid, afterLimit + 1);
    const page = [...before.slice(0, beforeLimit).reverse(), ...(direction === "around" ? [anchor] : []), ...after.slice(0, afterLimit)];
    return attachHumanAvatars(db, {
      items: historyItems(id, page, viewer.id, true),
      previous_cursor: (direction === "after" || before.length > beforeLimit) ? page[0]?.id ?? null : null,
      next_cursor: (direction === "before" || after.length > afterLimit) ? page.at(-1)?.id ?? null : null,
      execution_cleanup_revision: executionCleanupRevision(ctx, id),
    });
  } });
  app.route({ ...chatRoute('listMessages'), handler: (req) => {
    const p = s.principal(req),
      id = params(req).conversation_id,
      q = query(req, chatHttp.listMessages.route);
    s.access(p, id, q.agent_id);
    const directReadThrough = !q.before_message_id && one(db,
      "SELECT m.id FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.id=? AND c.type='direct' AND m.thread_root_id IS NULL ORDER BY m.rowid DESC LIMIT 1",id)?.id;
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 50)));
    const before = q.before_message_id
      ? one(
          db,
          "SELECT rowid FROM messages WHERE id=? AND conversation_id=?",
          q.before_message_id,
          id,
        )?.rowid
      : undefined;
    const rows = all(
      db,
      "SELECT id,rowid FROM messages WHERE conversation_id=? AND thread_root_id IS NULL AND rowid<? ORDER BY rowid DESC LIMIT ?",
      id,
      before ?? Number.MAX_SAFE_INTEGER,
      limit + 1,
    );
    const more = rows.length > limit;
    const page = rows.slice(0, limit).reverse();
    const items = historyItems(id, page, p.id, q.view === "summary");
    const unreadThreads = !q.before_message_id && p.kind !== "gateway" ? listUnreadThreads(db, id, p.id) : undefined;
    const mainUnreadAnchor = !q.before_message_id && p.kind !== "gateway" ? resolveMainUnreadAnchor(db, id, p.id) : undefined;
    const res = {
      items,
      ...(directReadThrough ? {direct_read_through_message_id:directReadThrough} : {}),
      ...(unreadThreads !== undefined ? { unread_threads: unreadThreads } : {}),
      ...(mainUnreadAnchor ?? {}),
      next_before_message_id: more ? page[0]!.id : null,
      execution_cleanup_revision:executionCleanupRevision(ctx,id),
    };
    return p.kind === "gateway" ? res : attachHumanAvatars(db, res);
  } });
}
