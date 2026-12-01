// Canonical REST client for the Chat surface. All calls share authFetch so
// token refresh and retry semantics stay owned by the auth transport.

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
  Message,
  TimelineItem
} from "./chat-types";

export async function listConversations(): Promise<Conversation[]> {
  const payload = await authFetchJson<{ items: Conversation[] }>(
    "/im/v1/conversations",
    undefined,
    "listConversations"
  );
  return payload.items;
}

export interface MessageSearchResult {
  messages: { message_id: string; conversation_id: string; conversation_name: string; sender_name: string; created_at: string; snippet: string; thread_root_message_id?: string }[];
  next_cursor?: string;
}

export function searchMessages(query: string, kind: string, cursor?: string, signal?: AbortSignal): Promise<MessageSearchResult> {
  const params = new URLSearchParams({ q: query, kind });
  if (cursor) params.set('cursor', cursor);
  return authFetchJson<MessageSearchResult>(`/im/v1/messages/search?${params}`, { signal }, 'searchMessages');
}

export interface ListMessagesOptions {
  limit?: number;
  beforeMessageId?: string;
  view?: "summary";
  signal?: AbortSignal;
}

export interface ListMessagesResult {
  direct_read_through_message_id?: string;
  execution_cleanup_revision?: number;
  items: TimelineItem[];
  unread_threads?: import("./chat-types").UnreadThreadSummary[];
  next_before_message_id: string | null;
}

export function listUnreadThreads(conversationId: string, signal?: AbortSignal) {
  return authFetchJson<{ unread_threads: import("./chat-types").UnreadThreadSummary[] }>(
    `/im/v1/conversations/${encodeURIComponent(conversationId)}/unread-threads`,
    signal ? { signal } : undefined,
    "listUnreadThreads"
  );
}

export async function listMessages(
  conversationId: string,
  opts: ListMessagesOptions = {}
): Promise<ListMessagesResult> {
  const params = new URLSearchParams();
  if (opts.limit) params.set("limit", String(opts.limit));
  if (opts.beforeMessageId) params.set("before_message_id", opts.beforeMessageId);
  if (opts.view) params.set("view", opts.view);
  const qs = params.toString();
  const url = `/im/v1/conversations/${encodeURIComponent(conversationId)}/messages${qs ? `?${qs}` : ""}`;
  const viewer = useAuthStore.getState().user?.id;
  const page = await authFetchJson<ListMessagesResult>(url, opts.signal ? {signal:opts.signal} : undefined, "listMessages");
  if (viewer && useAuthStore.getState().user?.id === viewer && !opts.signal?.aborted) {
    confirmMessageDelivery(page.items.flatMap(item => item.type === "message" ? [item.message] : []));
  }
  return page;
}

export function getMessageDetail(conversationId: string, messageId: string, signal: AbortSignal) {
  return authFetchJson<{message: Message; execution_cleanup_revision: number}>(
    `/im/v1/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}`,
    { signal }, "getMessageDetail"
  );
}

import type { InteractionDraft, InteractionReplyInput } from "./interactive/types";

export interface CreateMessageRequest {
  replyToMessageId?: string;
  threadRootMessageId?: string;
  interactionReply?: InteractionReplyInput;
  idempotencyKey?: string;
  conversationId: string;
  content: string;
  attachments?: Attachment[];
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
    sender: { type: "user", id: self.id } as Actor,
    content: req.content,
    ...(req.replyToMessageId ? {reply_to_message_id:req.replyToMessageId} : {}),
    ...(req.threadRootMessageId ? {thread_root_message_id:req.threadRootMessageId} : {}),
    attachments: req.attachments ?? [],
    timezone: browserTimezone(),
    ...(req.interactionReply ? { interaction_reply: req.interactionReply } : {})
  };
  const request = { method: "POST", body: JSON.stringify(body), ...(req.idempotencyKey ? { headers: { "Idempotency-Key": req.idempotencyKey } } : {}) };
  const send = async (): Promise<Message> => {
    self.assert();
    const response = await authFetch(
      `/im/v1/conversations/${encodeURIComponent(req.conversationId)}/messages`,
      request
    );
    self.assert();
    if (!response.ok) {
      const text = await response.text();
      if (response.status === 422) {
        let detail: {code?: string} = {};
        try { detail = JSON.parse(text).detail ?? {}; } catch { /* Keep unrelated failures in their original form. */ }
        if (detail.code === "interaction_background_too_large") {
          throw Object.assign(new Error(i18n.t("chat.interactive.backgroundTooLarge")), {status:422});
        }
      }
      if (req.interactionReply && response.status === 409) {
        let detail: {code?: string; submission_message_id?: string} = {};
        try { detail = JSON.parse(text).detail ?? {}; } catch { /* Preserve the original response below. */ }
        if (detail.code === "interaction_already_submitted") throw new InteractionSubmissionError("alreadySubmitted", detail.submission_message_id);
        if (detail.code === "interaction_read_only") throw new InteractionSubmissionError("stale");
      }
      throw Object.assign(new Error(`createMessage failed: ${response.status} ${text}`), { status: response.status });
    }
    const message = await response.json() as Message;
    self.assert();
    return message;
  };
  try { return await send(); }
  catch (error) {
    const status = (error as { status?: number }).status;
    if (!req.idempotencyKey || req.interactionReply || status !== undefined && status < 500) throw error;
    self.assert();
    const committed = await lookupMessageAttempt(req.conversationId, req.idempotencyKey);
    self.assert();
    return committed ?? await send();
  } finally { self.release(); }
}

/** Resolve a submitted snapshot without creating or resending a message.
 *
 * Args:
 *   conversationId: Current user's conversation.
 *   key: Original immutable send identity.
 * Returns:
 *   The committed message, or null when it cannot currently be found.
 */
export async function lookupMessageAttempt(conversationId: string, key: string): Promise<Message | null> {
  const self = messageOwner();
  try {
    const response = await authFetch(`/im/v1/conversations/${encodeURIComponent(conversationId)}/message-attempts/${encodeURIComponent(key)}`);
    self.assert();
    if (response.status === 404) return null;
    if (!response.ok) throw Object.assign(new Error(`message attempt failed: ${response.status}`), { status: response.status });
    const message = await response.json() as Message;
    self.assert();
    return message;
  } finally { self.release(); }
}

export interface CreateConversationRequest {
  title: string;
  type: "direct" | "group";
  participants: Actor[];
  visibility?: "public" | "private";
  confirm_project_context_share?: boolean;
}

export async function createConversation(req: CreateConversationRequest): Promise<Conversation> {
  const self = requireSelfUser();
  const participants: Actor[] = [
    { type: "user", id: self.id },
    ...req.participants.filter((actor) => !(actor.type === "user" && actor.id === self.id))
  ];
  return authFetchJson<Conversation>(
    "/im/v1/conversations",
    {
      method: "POST",
      body: JSON.stringify({
        title: req.title,
        type: req.type,
        participants,
        ...(req.type === "group" ? { visibility: req.visibility ?? "public" } : {}),
        ...(req.confirm_project_context_share ? { confirm_project_context_share: true } : {}),
      }),
    },
    "createConversation"
  );
}

export interface CreateDistillPromptRequest {
  sources: Array<{ conversationId: string; sourceAgentId: string }>;
  executionAgentId: string;
  targetScope: "agent" | "global";
}

export interface CreateDistillPromptResult {
  conversation: Conversation;
  prompt: string;
}

/** Request a Gateway-produced draft and its same-Gateway execution chat. */
export async function createDistillPrompt(
  req: CreateDistillPromptRequest,
): Promise<CreateDistillPromptResult> {
  return authFetchJson<CreateDistillPromptResult>(
    "/im/v1/conversations/distill-prompt",
    {
      method: "POST",
      body: JSON.stringify({
        sources: req.sources.map((source) => ({
          conversation_id: source.conversationId,
          source_agent_id: source.sourceAgentId,
        })),
        execution_agent_id: req.executionAgentId,
        target_scope: req.targetScope,
      }),
    },
    "createDistillPrompt",
  );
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
  return authFetchJson<Conversation>(
    `/im/v1/conversations/${encodeURIComponent(conversationId)}/fork`,
    { method: "POST", body: JSON.stringify({ fork_message_id: forkMessageId }) },
    "forkConversation"
  );
}

// ─── Group settings (feat-438): rename / add / remove / dissolve ─────────────

/** Update mutable conversation metadata (currently just the group title). */
export async function updateConversation(
  conversationId: string,
  patch: { visibility?: "public" | "private"; title?: string; is_pinned?: boolean; is_muted?: boolean }
): Promise<Conversation> {
  return authFetchJson<Conversation>(
    `/im/v1/conversations/${encodeURIComponent(conversationId)}`,
    { method: "PATCH", body: JSON.stringify(patch) },
    "updateConversation"
  );
}

/** Add agent participants to an existing group; returns the refreshed snapshot. */
export async function addParticipants(
  conversationId: string,
  participants: Actor[],
  options?: { confirmProjectContextShare?: boolean }
): Promise<Conversation> {
  return authFetchJson<Conversation>(
    `/im/v1/conversations/${encodeURIComponent(conversationId)}/participants`,
    {
      method: "POST",
      body: JSON.stringify({
        participants,
        ...(options?.confirmProjectContextShare ? { confirm_project_context_share: true } : {}),
      }),
    },
    "addParticipants"
  );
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
  const res = await authFetch(
    `/im/v1/conversations/${encodeURIComponent(conversationId)}/participants/${encodeURIComponent(userId)}`,
    { method: "DELETE" }
  );
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`removeParticipant failed: ${res.status} ${body}`);
  }
}

/** Dissolve a group conversation (creator only; backend enforces 403 otherwise). */
export async function deleteConversation(conversationId: string): Promise<void> {
  const res = await authFetch(`/im/v1/conversations/${encodeURIComponent(conversationId)}`, {
    method: "DELETE"
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`deleteConversation failed: ${res.status} ${body}`);
  }
}

/** Agent list row shared by the Chat workspace's authoritative agent snapshot. */
export interface AgentRow {
  agent_id: string;
  display_name: string;
  node_id?: string;
  description?: string;
  /** IM user UUID for ``agent:<agent_id>`` — used to map WS sender_user_id → display_name. */
  user_id?: string | null;
}

/** Advance this person's read boundary only through a message actually displayed. */
export async function markConversationRead(conversationId: string, messageId: string): Promise<Conversation> {
  return authFetchJson<Conversation>(`/im/v1/conversations/${encodeURIComponent(conversationId)}/read`, {
    method: "POST", body: JSON.stringify({ last_read_message_id: messageId })
  }, "markConversationRead");
}

export interface ConversationCommands {
  agent_id: string;
  display_name: string;
  status: string;
  skills: { skill_key: string; name: string; description: string }[];
  commands: { name: string; description: string }[];
}
export async function getConversationCommands(conversationId: string): Promise<ConversationCommands[]> {
  return (await authFetchJson<{items: ConversationCommands[]}>(`/im/v1/conversations/${encodeURIComponent(conversationId)}/commands`)).items;
}

export function getConversation(id: string, signal?: AbortSignal): Promise<Conversation> {
  return authFetchJson(`/im/v1/conversations/${encodeURIComponent(id)}`, { signal }, "getConversation");
}
export function joinConversation(id: string): Promise<Conversation> {
  return authFetchJson(`/im/v1/conversations/${encodeURIComponent(id)}/join`, { method: "POST", body: "{}" });
}
export async function listPublicConversations(): Promise<Conversation[]> {
  const result = await authFetchJson<{items: Conversation[]}>("/im/v1/conversations?scope=public");
  return result.items;
}

function interactionPath(cid: string, mid: string): string {
  return `/im/v1/conversations/${encodeURIComponent(cid)}/messages/${encodeURIComponent(mid)}/interaction-state`;
}
export function readInteractionDraft(cid: string, mid: string): Promise<InteractionDraft> {
  return authFetchJson(interactionPath(cid, mid));
}
export function saveInteractionDraft(cid: string, mid: string, revision: number, state: Record<string, unknown>): Promise<InteractionDraft> {
  return authFetchJson(interactionPath(cid, mid), { method: "PUT", body: JSON.stringify({expected_draft_revision: revision, state}) }, "saveInteractionDraft");
}
/** Report the highest draft save this browser confirmed before leaving a conversation.
 *
 * The server clears only drafts saved at or before `through`, so a late request cannot
 * erase an edit from another device. Older servers answer 404/501; callers ignore those.
 */
export async function discardInteractionBackground(cid: string, through: string): Promise<{ discarded_through: string | null } | null> {
  const response = await authFetch(`/im/v1/conversations/${encodeURIComponent(cid)}/interaction-background/discard`,
    { method: "POST", body: JSON.stringify({ through }) });
  if (response.status === 404 || response.status === 501 || response.status === 204) return null;
  if (!response.ok) throw Object.assign(new Error("discardInteractionBackground failed"), { status: response.status });
  return response.json() as Promise<{ discarded_through: string | null }>;
}
