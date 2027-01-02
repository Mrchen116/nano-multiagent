// Canonical REST client for the Chat surface. All calls share authFetch so
// token refresh and retry semantics stay owned by the auth transport.

import { chatRelayHttp,chatRequest, type ChatBody, type ChatRequest, type ChatQuery, type ChatResult } from '@nano/product-contracts/im-chat-http';
import { InteractionSubmissionError } from "./interactive/submission-error";
import { authFetch, authFetchJson } from "../auth/auth-fetch";
import { useAuthStore } from "../auth/auth-store";
import { browserTimezone } from "../auth/user-timezone";
import { i18n } from "../../i18n";
import { confirmMessageDelivery } from "../../realtime/user-stream/delivery-receipts";
import type {
  Actor,
  Attachment,
  Conversation,
  Message
} from "./chat-types";

async function readChat<T>(request: ChatRequest<T>, label?: string, signal?: AbortSignal): Promise<T> {
  return request.decode(await authFetchJson(request.path, signal ? {...request.init,signal} : request.init, label));
}

export async function listConversations(): Promise<Conversation[]> {
  return (await readChat(chatRequest('listConversations',{query:{}}),'listConversations')).items;
}

export type MessageSearchResult = ChatResult<'searchMessages'>;

export async function searchMessages(query: string, kind: ChatQuery<'searchMessages'>['kind'], cursor?: string, signal?: AbortSignal): Promise<MessageSearchResult> {
  return readChat(chatRequest('searchMessages',{query:{q:query, kind, cursor:cursor || undefined}},{signal}), 'searchMessages');
}

export type MessagePreviewItem = ChatResult<'resolveMessagePreviews'>['items'][number];

export function resolveMessagePreviews(
  references: ChatBody<'resolveMessagePreviews'>['references'],
  signal?: AbortSignal,
): Promise<ChatResult<'resolveMessagePreviews'>> {
  return readChat(chatRequest('resolveMessagePreviews', { body: { references } }), 'resolveMessagePreviews', signal);
}

export interface ListMessagesOptions {
  limit?: number;
  beforeMessageId?: string;
  view?: "summary";
  signal?: AbortSignal;
}

export type ListMessagesResult = ChatResult<'listMessages'>;

export function listUnreadThreads(conversationId: string, signal?: AbortSignal) {
  return readChat(chatRelayHttp.unreadThreads.request({params:{conversation_id:conversationId}}),'listUnreadThreads',signal);
}

/**
 * Mark both main-timeline and unread-thread boundaries read using authoritative server tails
 * (never trusting stale local caches for inactive conversations).
 */
export async function markConversationAllRead(
  conversation: Pick<Conversation, "id" | "unread_count" | "main_unread_count" | "unread_thread_count">,
): Promise<void> {
  const hasMainUnread =
    conversation.main_unread_count !== undefined
      ? conversation.main_unread_count > 0
      : conversation.unread_count > 0;
  if (hasMainUnread) {
    const page = await listMessages(conversation.id, { limit: 5, view: "summary" });
    const latestMain = [...page.items]
      .reverse()
      .find((item) => item.type === "message" && !item.message.id.includes(":relay:"));
    if (latestMain && latestMain.type === "message") {
      await markConversationRead(conversation.id, latestMain.message.id, []);
    }
  }

  if ((conversation.unread_thread_count ?? 0) > 0) {
    const unread = await listUnreadThreads(conversation.id);
    const roots = unread.unread_threads.map((item) => item.root_message_id);
    const concurrency = Math.min(4, roots.length);
    let cursor = 0;
    const workers = Array.from({ length: concurrency }, async () => {
      while (cursor < roots.length) {
        const rootId = roots[cursor++];
        try {
          const threadPage = await readChat(
            chatRelayHttp.thread.request({
              params: { conversation_id: conversation.id, root_id: rootId },
              query: { limit: 1 },
            }),
            "readThreadTailForMarkRead",
          );
          const latestReply = [...threadPage.items]
            .reverse()
            .find((item) => !item.message.id.includes(":relay:"));
          if (latestReply) {
            await markConversationRead(conversation.id, latestReply.message.id, []);
          }
        } catch {
          // Best-effort per-thread tolerance so one unavailable thread does not abort others.
        }
      }
    });
    await Promise.all(workers);
  }
}

export async function listMessages(
  conversationId: string,
  opts: ListMessagesOptions = {}
): Promise<ListMessagesResult> {
  const viewer = useAuthStore.getState().user?.id;
  const request = chatRequest('listMessages',{
    params:{conversation_id:conversationId},
    query:{limit:opts.limit || undefined,before_message_id:opts.beforeMessageId || undefined,view:opts.view},
  });
  const page = request.decode(await authFetchJson(request.path, { ...request.init, signal: opts.signal, priority: 'high' }, 'listMessages'));
  if (viewer && useAuthStore.getState().user?.id === viewer && !opts.signal?.aborted) {
    confirmMessageDelivery(page.items.flatMap(item => item.type === "message" ? [item.message] : []));
  }
  return page;
}

/** Read a bounded interval of main-timeline summaries without advancing the read boundary.
 *
 * Args:
 *   conversationId: Authorized conversation containing the anchor.
 *   messageId: Main message at the center or edge of the interval.
 *   direction: Select the surrounding, preceding, or following messages.
 *   signal: Cancels a read when the reader leaves this context.
 * Returns:
 *   Chronological items, continuation cursors and the execution cleanup revision.
 */
export async function getMessageContext(
  conversationId: string, messageId: string, direction: ChatQuery<'messageContext'>['direction'], signal: AbortSignal
) {
  const viewer = useAuthStore.getState().user?.id;
  const page = await readChat(chatRequest('messageContext', {
    params: {conversation_id: conversationId, message_id: messageId}, query: {direction}
  }), 'messageContext', signal);
  if (viewer && useAuthStore.getState().user?.id === viewer && !signal.aborted) {
    confirmMessageDelivery(page.items.flatMap(item => item.type === "message" ? [item.message] : []));
  }
  return page;
}

export async function getMessageDetail(conversationId: string, messageId: string, signal: AbortSignal) {
  const viewer = useAuthStore.getState().user?.id;
  const detail = await readChat(chatRequest('getMessageDetail',{params:{conversation_id:conversationId,message_id:messageId}},{signal}), 'getMessageDetail');
  if (viewer && useAuthStore.getState().user?.id === viewer && !signal.aborted) {
    confirmMessageDelivery([detail.message]);
  }
  return detail;
}

/** Retry processing for an attributed agent_processing_failed system notice (owner-only). */
export function retryProcessing(conversationId: string, noticeMessageId: string): Promise<Message> {
  return readChat(
    chatRequest('retryProcessing', { params: { conversation_id: conversationId, message_id: noticeMessageId }, body: {} }),
    'retryProcessing',
  );
}

import type { InteractionDraft, InteractionReplyInput } from "./interactive/types";

export const CREATE_MESSAGE_TIMEOUT_MS = 15_000;
export const LOOKUP_MESSAGE_ATTEMPT_TIMEOUT_MS = 8_000;
export const INTERACTION_DRAFT_TIMEOUT_MS = 8_000;

function withTimeoutSignal(timeoutMs: number, externalSignal?: AbortSignal): {
  signal: AbortSignal;
  isTimedOut: () => boolean;
  cleanup: () => void;
} {
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }
  const timer = timeoutMs > 0
    ? setTimeout(() => {
        timedOut = true;
        controller.abort(new DOMException("Request timed out", "TimeoutError"));
      }, timeoutMs)
    : null;
  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    cleanup: () => {
      if (timer !== null) clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener("abort", onExternalAbort);
    },
  };
}

function parseApiErrorDetail(rawText: string): { code?: string; detail: string; submissionMessageId?: string } {
  try {
    const parsed = JSON.parse(rawText) as { detail?: unknown; code?: unknown; message?: unknown };
    const detail = parsed?.detail;
    if (typeof detail === "string") {
      return { code: typeof parsed.code === "string" ? parsed.code : undefined, detail };
    }
    if (detail && typeof detail === "object") {
      const obj = detail as { code?: unknown; message?: unknown; submission_message_id?: unknown };
      return {
        code: typeof obj.code === "string" ? obj.code : undefined,
        detail: typeof obj.message === "string" ? obj.message : rawText,
        submissionMessageId: typeof obj.submission_message_id === "string" ? obj.submission_message_id : undefined,
      };
    }
    if (typeof parsed?.message === "string") {
      return { code: typeof parsed.code === "string" ? parsed.code : undefined, detail: parsed.message };
    }
  } catch {
    // Non-JSON error body; keep raw text.
  }
  return { detail: rawText };
}

export interface CreateMessageRequest {
  replyToMessageId?: string;
  replyQuotedText?: string;
  attachmentAnnotation?: import("./chat-types").AttachmentAnnotationInput;
  attachmentAnnotations?: import("./chat-types").AttachmentAnnotationBatchItemInput[];
  threadRootMessageId?: string;
  interactionReply?: InteractionReplyInput;
  idempotencyKey?: string;
  conversationId: string;
  content: string;
  sticker?: import("./chat-types").MessageSticker;
  attachments?: Attachment[];
  signal?: AbortSignal;
  timeoutMs?: number;
}

function requireSelfUser(): { id: string } {
  const user = useAuthStore.getState().user;
  if (!user) throw new Error("createMessage: not authenticated");
  return { id: user.id };
}

function messageOwner() {
  const self = requireSelfUser();
  let current = true;
  // A token refresh keeps the owner; even a brief logout invalidates the old send.
  const release = useAuthStore.subscribe(state => { if (state.user?.id !== self.id) current = false; });
  return { id:self.id, release, assert() {
    if (!current || useAuthStore.getState().user?.id !== self.id) {
      throw Object.assign(new Error("createMessage: session changed"), {status:401});
    }
  } };
}

export async function createMessage(req: CreateMessageRequest): Promise<Message> {
  const self = messageOwner();
  const body = {
    sender: { type: "user" as const, id: self.id },
    content: req.content,
    ...(req.sticker ? { sticker: req.sticker } : {}),
    ...(req.replyToMessageId ? {reply_to_message_id:req.replyToMessageId} : {}),
    ...(req.replyQuotedText ? {reply_quoted_text:req.replyQuotedText} : {}),
    ...(req.attachmentAnnotation ? {attachment_annotation:req.attachmentAnnotation} : {}),
    ...(req.attachmentAnnotations?.length ? {attachment_annotations:req.attachmentAnnotations} : {}),
    ...(req.threadRootMessageId ? {thread_root_message_id:req.threadRootMessageId} : {}),
    attachments: (req.attachments ?? []).map(item => ({...item,content_type:item.content_type ?? undefined,file_name:item.file_name ?? undefined})),
    timezone: browserTimezone(),
    ...(req.interactionReply ? { interaction_reply: req.interactionReply } : {})
  };
  const timeout = withTimeoutSignal(req.timeoutMs ?? CREATE_MESSAGE_TIMEOUT_MS, req.signal);
  const request = chatRequest('createMessage',{params:{conversation_id:req.conversationId},body},
    {
      signal: timeout.signal,
      ...(req.idempotencyKey ? {headers:{'Idempotency-Key':req.idempotencyKey}} : {}),
    });
  try {
    self.assert();
    const response = await authFetch(request.path, request.init);
    self.assert();
    if (!response.ok) {
      const text = await response.text();
      const parsed = parseApiErrorDetail(text);
      if (response.status === 422 && parsed.code === "interaction_background_too_large") {
        throw Object.assign(new Error(i18n.t("chat.interactive.backgroundTooLarge")), {
          status: 422,
          code: "interaction_background_too_large",
          detail: parsed.detail,
        });
      }
      if (req.interactionReply && response.status === 409) {
        if (parsed.code === "interaction_already_submitted") throw new InteractionSubmissionError("alreadySubmitted", parsed.submissionMessageId);
        if (parsed.code === "interaction_read_only") throw new InteractionSubmissionError("stale");
      }
      throw Object.assign(new Error(`createMessage failed: ${response.status} ${text}`), {
        status: response.status,
        ...(parsed.code ? { code: parsed.code } : {}),
        detail: parsed.detail,
      });
    }
    const message = request.decode(await response.json());
    self.assert();
    return message;
  } catch (error) {
    if (timeout.isTimedOut()) {
      throw Object.assign(new Error("createMessage timed out"), { isTimeout: true });
    }
    throw error;
  } finally {
    timeout.cleanup();
    self.release();
  }
}

/** Resolve a submitted snapshot without creating or resending a message.
 *
 * Args:
 *   conversationId: Current user's conversation.
 *   key: Original immutable send identity.
 *   opts: Optional abort signal and timeout override (defaults to 8s).
 * Returns:
 *   The committed message, or null when it cannot currently be found.
 */
export async function lookupMessageAttempt(
  conversationId: string,
  key: string,
  opts?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<Message | null> {
  const self = messageOwner();
  const timeout = withTimeoutSignal(opts?.timeoutMs ?? LOOKUP_MESSAGE_ATTEMPT_TIMEOUT_MS, opts?.signal);
  try {
    const request = chatRequest('lookupMessageAttempt',{params:{conversation_id:conversationId,key}}, { signal: timeout.signal });
    const response = await authFetch(request.path,request.init);
    self.assert();
    if (response.status === 404) return null;
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      const parsed = parseApiErrorDetail(text);
      throw Object.assign(new Error(`message attempt failed: ${response.status}`), {
        status: response.status,
        ...(parsed.code ? { code: parsed.code } : {}),
        detail: parsed.detail,
      });
    }
    const message = request.decode(await response.json());
    self.assert();
    return message;
  } catch (error) {
    if (timeout.isTimedOut()) {
      throw Object.assign(new Error("lookupMessageAttempt timed out"), { isTimeout: true });
    }
    throw error;
  } finally {
    timeout.cleanup();
    self.release();
  }
}

/** List annotations anchored to a single attachment inside its host message's Thread. */
export async function listAttachmentAnnotations(
  conversationId: string,
  messageId: string,
  attachmentUrl: string,
): Promise<ChatResult<'listAttachmentAnnotations'>> {
  return readChat(
    chatRequest('listAttachmentAnnotations', {
      params: { conversation_id: conversationId, message_id: messageId },
      query: { attachment_url: attachmentUrl },
    }),
    'listAttachmentAnnotations',
  );
}

export type CreateConversationRequest = ChatBody<'createConversation'>;

export async function createConversation(req: CreateConversationRequest): Promise<Conversation> {
  const self = requireSelfUser();
  const participants: Actor[] = [
    { type: "user", id: self.id },
    ...req.participants.filter((actor) => !(actor.type === "user" && actor.id === self.id))
  ];
  return readChat(chatRequest('createConversation',{body:{
    ...(req.title !== undefined ? { title: req.title } : {}),
    type:req.type, participants,
    ...(req.type === "group" && req.visibility ? { visibility: req.visibility } : {}),
    ...(req.confirm_project_context_share ? { confirm_project_context_share: true } : {}),
  }}), 'createConversation');
}

export interface CreateDistillPromptRequest {
  sources: Array<{ conversationId: string; sourceAgentId: string }>;
  executionAgentId: string;
  targetScope: "agent" | "global";
}

export type CreateDistillPromptResult = ChatResult<'createDistillPrompt'>;

/** Request a Gateway-produced draft and its same-Gateway execution chat. */
export async function createDistillPrompt(
  req: CreateDistillPromptRequest,
): Promise<CreateDistillPromptResult> {
  return readChat(chatRequest('createDistillPrompt',{body:{
    sources:req.sources.map(source => ({conversation_id:source.conversationId,source_agent_id:source.sourceAgentId})),
    execution_agent_id:req.executionAgentId,target_scope:req.targetScope,
  }}), 'createDistillPrompt');
}

/**
 * feat-445-M1: fork a direct agent chat at one completed agent reply. Returns the new
 * branch conversation (same agent, history copied through the fork point). Throws on
 * non-ok (e.g. 409 agent offline, 502 fork delegation failure) so callers surface it.
 */
export async function forkConversation(
  conversationId: string,
  forkMessageId: string
): Promise<Conversation> {
  return readChat(chatRequest('forkConversation',{params:{conversation_id:conversationId},body:{fork_message_id:forkMessageId}}), 'forkConversation');
}

// ─── Group settings (feat-438): rename / add / remove / dissolve ─────────────

/** Update mutable conversation metadata (currently just the group title). */
export async function updateConversation(
  conversationId: string,
  patch: { visibility?: "public" | "private"; title?: string; is_pinned?: boolean; is_muted?: boolean }
): Promise<Conversation> {
  return readChat(chatRequest('updateConversation',{params:{conversation_id:conversationId},body:patch}), 'updateConversation');
}

/** Add agent participants to an existing group; returns the refreshed snapshot. */
export async function addParticipants(
  conversationId: string,
  participants: Actor[],
  options?: { confirmProjectContextShare?: boolean }
): Promise<Conversation> {
  return readChat(chatRequest('addParticipants',{params:{conversation_id:conversationId},body:{
    participants,...(options?.confirmProjectContextShare ? {confirm_project_context_share:true} : {}),
  }}), 'addParticipants');
}

/**
 * Remove one participant from a group. ``userId`` MUST be the participant's
 * ``user_id`` (UUID) — for agents that is distinct from ``id`` (agent_id); the
 * backend keys the delete on conversation_participants.user_id (决策 5).
 */
export async function removeParticipant(
  conversationId: string,
  userId: string
): Promise<void> {
  const request = chatRequest('removeParticipant',{params:{conversation_id:conversationId,user_id:userId}});
  const res = await authFetch(request.path,request.init);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`removeParticipant failed: ${res.status} ${body}`);
  }
  if (res.status !== 204) throw new Error('removeParticipant expected HTTP 204');
}

/** Dissolve a group conversation (creator only; backend enforces 403 otherwise). */
export async function deleteConversation(conversationId: string): Promise<void> {
  const request = chatRequest('deleteConversation',{params:{conversation_id:conversationId}});
  const res = await authFetch(request.path,request.init);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`deleteConversation failed: ${res.status} ${body}`);
  }
  if (res.status !== 204) throw new Error('deleteConversation expected HTTP 204');
}

/** Remove a conversation from the current human user's list without affecting history or other participants. */
export async function hideConversation(conversationId: string): Promise<void> {
  const request = chatRequest('hideConversation', { params: { conversation_id: conversationId }, body: {} });
  const res = await authFetch(request.path, request.init);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw Object.assign(new Error(`hideConversation failed: ${res.status} ${body}`), { status: res.status });
  }
  if (res.status !== 204) throw new Error('hideConversation expected HTTP 204');
}

/** Agent list row shared by the Chat workspace's authoritative agent snapshot. */
export interface AgentRow {
  agent_id: string;
  display_name: string;
  node_id?: string;
  description?: string;
  /** IM user UUID for ``agent:<agent_id>`` — used to map WS sender_user_id → display_name. */
  user_id?: string | null;
  node_status?: string | null;
  health?: import("@nano/product-contracts/agent-health").AgentHealthSummary | null;
  lifecycle_disabled?: boolean;
  lifecycle_stopping?: boolean;
  runtime_unavailable?: boolean;
  work_mode?: "single_thread" | "global";
  owner_id?: string;
  owner_user_id?: string;
  role?: string;
}

/** Advance this person's read boundary only through a message actually displayed. */
export async function markConversationRead(
  conversationId: string,
  messageId: string,
  receiptMessageIds?: string[],
): Promise<Conversation> {
  return readChat(
    chatRequest('markConversationRead', {
      params: { conversation_id: conversationId },
      body: {
        last_read_message_id: messageId,
        ...(receiptMessageIds !== undefined ? { receipt_message_ids: receiptMessageIds } : {}),
      },
    }),
    'markConversationRead',
  );
}

export type ConversationCommands = ChatResult<'getConversationCommands'>['items'][number];
export async function getConversationCommands(conversationId: string, signal?: AbortSignal): Promise<ConversationCommands[]> {
  return (await readChat(chatRequest('getConversationCommands',{params:{conversation_id:conversationId}},{signal}))).items;
}

export function getConversation(id: string, signal?: AbortSignal, priority?: RequestPriority): Promise<Conversation> {
  const request = chatRequest('getConversation',{params:{conversation_id:id}});
  return readChat({...request, init: {...request.init, signal, priority}}, 'getConversation');
}
export function joinConversation(id: string): Promise<Conversation> {
  return readChat(chatRequest('joinConversation',{params:{conversation_id:id},body:{}}));
}
export async function listPublicConversations(): Promise<Conversation[]> {
  return (await readChat(chatRequest('listConversations',{query:{scope:'public'}}))).items;
}

export async function readInteractionDraft(cid: string, mid: string, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<InteractionDraft> {
  const timeout = withTimeoutSignal(opts?.timeoutMs ?? INTERACTION_DRAFT_TIMEOUT_MS, opts?.signal);
  try {
    return await readChat(chatRequest('readInteractionDraft',{params:{conversation_id:cid,message_id:mid}}), undefined, timeout.signal);
  } finally {
    timeout.cleanup();
  }
}
export async function saveInteractionDraft(cid: string, mid: string, revision: number, state: Record<string, unknown>, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<InteractionDraft> {
  const timeout = withTimeoutSignal(opts?.timeoutMs ?? INTERACTION_DRAFT_TIMEOUT_MS, opts?.signal);
  try {
    return await readChat(chatRequest('saveInteractionDraft',{params:{conversation_id:cid,message_id:mid},body:{expected_draft_revision:revision,state}}),'saveInteractionDraft', timeout.signal);
  } finally {
    timeout.cleanup();
  }
}
/** Report the highest draft save this browser confirmed before leaving a conversation.
 *
 * The server clears only drafts saved at or before `through`, so a late request cannot
 * erase an edit from another device. Older servers answer 404/501; callers ignore those.
 */
export async function discardInteractionBackground(cid: string, through: string): Promise<{ discarded_through: string | null } | null> {
  const request = chatRequest('discardInteractionBackground',{params:{conversation_id:cid},body:{through}});
  const response = await authFetch(request.path,request.init);
  if (response.status === 404 || response.status === 501 || response.status === 204) return null;
  if (!response.ok) throw Object.assign(new Error("discardInteractionBackground failed"), { status: response.status });
  return request.decode(await response.json());
}
