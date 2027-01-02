import {
  applyWsEvent,
  latestOperation,
  mergeTimelineItems,
  emptyConversationState,
  type ConversationState
} from "./chat-stream-reducer";
import type { BackgroundReturn, Message, PermissionRequest, TimelineItem, WsEvent } from "./chat-types";

function mergeBackgroundReturns(
  fromServer: BackgroundReturn[] | undefined,
  fromStream: BackgroundReturn[] | undefined,
): BackgroundReturn[] {
  const byTaskId = new Map<string, BackgroundReturn>();
  for (const item of fromServer ?? []) byTaskId.set(item.task_id, item);
  // A history response can lag the already-received live event. Preserve the
  // live terminal projection for duplicate task ids while retaining any other
  // durable history entries.
  for (const item of fromStream ?? []) byTaskId.set(item.task_id, item);
  return [...byTaskId.values()].sort((a, b) => {
    const aSeq = typeof a.seq === "number" ? a.seq : Number.MAX_SAFE_INTEGER;
    const bSeq = typeof b.seq === "number" ? b.seq : Number.MAX_SAFE_INTEGER;
    return aSeq - bSeq;
  });
}

export function mergeMessageWithExisting(message: Message, existing?: Message): Message {
  let out = message;
  if (existing?.pa_operation) {
    out = { ...out, pa_operation: latestOperation(existing.pa_operation, message.pa_operation) };
  }
  if (message.process_summary && existing) {
    out = { ...out, tool_calls: existing.tool_calls, thinking: existing.thinking };
  }
  if (!message.token_usage && existing?.token_usage) {
    out = {
      ...out,
      token_usage: existing.token_usage,
      delivery_status: existing.delivery_status
    };
  }
  const permission_requests = mergePermissionRequests(
    message.permission_requests,
    existing?.permission_requests
  );
  if (
    permission_requests.length > 0
    || (message.permission_requests?.length ?? 0) > 0
    || (existing?.permission_requests?.length ?? 0) > 0
  ) {
    out = { ...out, permission_requests };
  }
  const processById = new Map((message.reply_process ?? []).map(item => [item.item_id, item]));
  for (const item of existing?.reply_process ?? []) {
    const stored = processById.get(item.item_id);
    if (!stored || stored.status === "running" || item.status !== "running") processById.set(item.item_id, item);
  }
  if (processById.size) {
    out = {...out, reply_process: [...processById.values()].sort((a, b) => (a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER))};
    // Process-only terminal replies may have no token usage to preserve their state.
    if (out.delivery_status === "running" && existing && existing.delivery_status !== "running") {
      out = {...out, delivery_status: existing.delivery_status};
    }
  }
  const background_returns = mergeBackgroundReturns(
    message.background_returns,
    existing?.background_returns,
  );
  if (
    background_returns.length > 0
    || (message.background_returns?.length ?? 0) > 0
    || (existing?.background_returns?.length ?? 0) > 0
  ) {
    out = { ...out, background_returns };
  }
  return out;
}

export function streamReducer(
  state: ConversationState,
  action:
    | { type: "reset"; conversationId: string; timeline: TimelineItem[]; readThroughMessageId?: string; preserveMessageIds?: ReadonlySet<string>; discardedMessageIds?: ReadonlySet<string> }
    | { type: "prepend_history"; timeline: TimelineItem[] }
    | { type: "retire_history"; conversationId: string }
    | { type: "event"; event: WsEvent; sendersById?: Record<string, string | undefined> }
    | { type: "events"; events: WsEvent[]; sendersById?: Record<string, string | undefined> }
    | { type: "append_optimistic"; message: Message }
    | { type: "patch_thread_unread"; rootMessageId: string; unreadCount: number }
    | { type: "patch_thread_title"; rootMessageId: string; title: string; titleSource: "manual" | "auto" }
    | { type: "patch_thread_root"; message: Message }
    | { type: "converge_credential_request"; conversationId: string; messageId: string; credentialRequest: import("@nano/product-contracts").ChatCredentialRequest }
): ConversationState {
  if (action.type === "converge_credential_request") {
    if (state.conversation_id !== action.conversationId) return state;
    let changed = false;
    const timeline = (state.timeline ?? []).map((item) => {
      if (item.type !== "message" || item.message.id !== action.messageId || !item.message.credential_requests?.length) {
        return item;
      }
      const nextCreds = item.message.credential_requests.map((c) => {
        if (c.request_id !== action.credentialRequest.request_id) return c;
        if (c.status !== "pending" && action.credentialRequest.status === "pending") return c;
        changed = true;
        return action.credentialRequest;
      });
      return { ...item, message: { ...item.message, credential_requests: nextCreds } };
    });
    if (!changed) return state;
    return {
      ...state,
      timeline,
      messages: timeline.flatMap((item) => (item.type === "message" ? [item.message] : [])),
    };
  }
  if (action.type === "retire_history") return { ...emptyConversationState, conversation_id: action.conversationId };
  if (action.type === "patch_thread_title") {
    let changed = false;
    const timeline = (state.timeline ?? []).map((item) => {
      if (item.type !== "message" || item.message.id !== action.rootMessageId || !item.message.thread) return item;
      if (item.message.thread.title === action.title && item.message.thread.title_source === action.titleSource) return item;
      changed = true;
      return {
        type: "message" as const,
        message: {
          ...item.message,
          thread: {
            ...item.message.thread,
            title: action.title,
            title_source: action.titleSource,
          },
        },
      };
    });
    if (!changed) return state;
    return {
      ...state,
      timeline,
      messages: timeline.flatMap((item) => (item.type === "message" ? [item.message] : [])),
    };
  }
  if (action.type === "patch_thread_unread") {
    let changed = false;
    const timeline = (state.timeline ?? []).map((item) => {
      if (item.type !== "message" || item.message.id !== action.rootMessageId || !item.message.thread) return item;
      if ((item.message.thread.unread_count ?? 0) === action.unreadCount) return item;
      changed = true;
      return {
        type: "message" as const,
        message: { ...item.message, thread: { ...item.message.thread, unread_count: action.unreadCount } },
      };
    });
    return changed
      ? { ...state, timeline, messages: timeline.flatMap((item) => item.type === "message" ? [item.message] : []) }
      : state;
  }
  if (action.type === "patch_thread_root") {
    if (action.message.conversation_id !== state.conversation_id) return state;
    let found = false;
    const timeline = (state.timeline ?? []).map((item) => {
      if (item.type !== "message" || item.message.id !== action.message.id) return item;
      found = true;
      return { type: "message" as const, message: mergeMessageWithExisting(action.message, item.message) };
    });
    return found
      ? { ...state, timeline, messages: timeline.flatMap((item) => item.type === "message" ? [item.message] : []) }
      : state;
  }
  if (action.type === "reset" || action.type === "prepend_history") {
    const targetConversationId = action.type === "reset" ? action.conversationId : state.conversation_id;
    if (targetConversationId === null) return state;
    // REST does not carry live-only token usage. Preserve that projection while
    // merging the typed union so a refetch cannot erase a boundary or token chip.
    const existingById = state.conversation_id === targetConversationId
      ? new Map(state.messages.map((m) => [m.id, m]))
      : new Map<string, Message>();
    const incoming = action.timeline.flatMap((rawItem): TimelineItem[] => {
      // Query cache hydrated by an older client can retain bare messages. Keep
      // that cache usable while normalizing the new REST union at this seam.
      const item: TimelineItem = "type" in rawItem
        ? rawItem
        : { type: "message", message: rawItem as unknown as Message };
      if (item.type !== "message") return [item];
      if (action.type === "reset" && action.discardedMessageIds?.has(item.message.id)) return [];
      const existing = existingById.get(item.message.id);
      const message = action.type === "reset" && existing && action.preserveMessageIds?.has(item.message.id)
        ? existing
        : mergeMessageWithExisting(item.message, existing);
      return [{ type: "message", message }];
    });
    const retained = action.type === "reset"
      ? state.conversation_id === targetConversationId
        ? [
            ...(state.timeline?.filter((item) => item.type === "agent_config_changed") ?? []),
            ...state.messages
              .filter((message) => action.preserveMessageIds?.has(message.id))
              .map((message) => ({ type: "message" as const, message }))
          ]
        : []
      : state.timeline ?? state.messages.map((message) => ({ type: "message" as const, message }));
    const merged = mergeTimelineItems(retained, incoming);
    const messages = merged.flatMap((item) => item.type === "message" ? [item.message] : []);
    const preserveBoundary = state.readThroughMessageId && action.type === "reset" && action.preserveMessageIds?.has(state.readThroughMessageId);
    const readThroughMessageId = action.type === "prepend_history" || preserveBoundary
      ? state.readThroughMessageId : action.readThroughMessageId;
    return { conversation_id: targetConversationId, timeline: merged, messages, readThroughMessageId };
  }
  if (action.type === "append_optimistic") {
    // feat-340-M18 R9-3: insert the user-authored bubble the moment the POST
    // resolves so the main pane no longer waits on the WS echo (which only
    // arrives for the agent reply path in some flows). Dedupe by id so the
    // later WS message.created — if/when it comes — does not double-print.
    if (action.message.conversation_id !== state.conversation_id) return state;
    // The echo can precede POST completion and lacks the final relay wait.
    // Merge the authoritative response by id without adding a second bubble.
    // bugfix-419: sort the new list so a WS echo with a different created_at
    // (e.g. server clock vs. client optimistic timestamp) lands in order.
    const timeline = mergeTimelineItems(state.timeline ?? [], [{ type: "message", message: action.message }]);
    return {
      ...state,
      ...(action.message.thread_root_message_id ? {} : { readThroughMessageId: action.message.id }),
      timeline,
      messages: timeline.flatMap((item) => item.type === "message" ? [item.message] : []),
    };
  }
  if (action.type === "events") {
    let next = state;
    for (const ev of action.events) {
      const updated = applyWsEvent(next, ev, { sendersById: action.sendersById });
      next = updated !== next && ev.type === "message.created" && !ev.thread_root_message_id
        ? { ...updated, readThroughMessageId: ev.message_id }
        : updated;
    }
    return next;
  }
  const next = applyWsEvent(state, action.event, { sendersById: action.sendersById });
  return next !== state && action.event.type === "message.created" && !action.event.thread_root_message_id
    ? {...next, readThroughMessageId: action.event.message_id} : next;
}

/**
 * REST 历史与 WS 流式状态合并 permission_requests（对齐 token_usage 保留策略）。
 *
 * bugfix-367: 同泡多次 ask 后若 refetchOnWindowFocus 命中 React Query 缓存,
 * 服务端列表可能短暂落后于 WS reducer；合并时按 request_id 取并集,
 * resolved 优先于 pending, 避免 pending 卡被 reset 抹掉。
 */
function mergePermissionRequests(
  fromServer: PermissionRequest[] | undefined,
  fromStream: PermissionRequest[] | undefined,
): PermissionRequest[] {
  const server = fromServer ?? [];
  const stream = fromStream ?? [];
  if (stream.length === 0) return server;
  if (server.length === 0) return stream;

  const byId = new Map<string, PermissionRequest>();
  for (const req of server) byId.set(req.request_id, req);
  for (const req of stream) {
    const prev = byId.get(req.request_id);
    if (!prev) {
      byId.set(req.request_id, req);
      continue;
    }
    const rank = { pending: 0, submitted: 1, resolved: 2, invalidated: 2 };
    if (rank[req.status] >= rank[prev.status]) byId.set(req.request_id, req);
  }
  const order: string[] = [];
  for (const req of server) {
    if (!order.includes(req.request_id)) order.push(req.request_id);
  }
  for (const req of stream) {
    if (!order.includes(req.request_id)) order.push(req.request_id);
  }
  return order.map((id) => byId.get(id)!);
}
