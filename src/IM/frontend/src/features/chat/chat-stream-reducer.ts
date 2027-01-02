// Pure reducer mapping IM WS events to a conversation's in-memory message list.
//
// Why a pure reducer (vs. patching React Query cache directly): the chat
// workspace needs to compose live deltas with the historical paginated load,
// and exposing a side-effect-free function makes it trivial to unit-test each
// of the five WS event types in isolation. The workspace then applies the
// reducer to the active conversation cache slice. A reducer-shaped contract
// also makes it cheap to add `sync` replay later (decision §3) by treating the
// /im/v1/sync response as a sequence of synthetic events.

import type { Message, TimelineItem, ToolCall, WsEvent } from "./chat-types";
import {
  isCanonicalChatStreamEventType,
  validateCanonicalUserStreamEvent
} from "../../realtime/user-stream/canonical-event";

export function toChatWsEvent(
  eventType: string,
  payload: Record<string, unknown>,
  eventId?: number
): WsEvent | null {
  if (!isCanonicalChatStreamEventType(eventType)) return null;
  validateCanonicalUserStreamEvent(eventType, payload);
  return { ...payload, type: eventType, seq: eventId } as WsEvent;
}

export interface ConversationState {
  conversation_id: string | null;
  readThroughMessageId?: string;
  /** Compatibility projection for message-specific consumers. */
  messages: Message[];
  /** Canonical union used to preserve non-message entries across every load path. */
  timeline?: TimelineItem[];
}

export const emptyConversationState: ConversationState = {
  conversation_id: null,
  messages: [],
  timeline: []
};

function itemId(item: TimelineItem): string {
  return item.type === "message" ? `message:${item.message.id}` : `boundary:${item.id}`;
}

/**
 * Merge REST pages and live entries by durable identity.
 *
 * Boundaries deliberately follow their anchor rather than timestamps: the API
 * promises they explain the request represented by `before_message_id`.
 */
export function mergeTimelineItems(
  current: TimelineItem[],
  incoming: TimelineItem[]
): TimelineItem[] {
  const byId = new Map<string, TimelineItem>();
  for (const item of current) byId.set(itemId(item), item);
  for (const item of incoming) byId.set(itemId(item), item);

  const messages = Array.from(byId.values())
    .filter((item): item is Extract<TimelineItem, { type: "message" }> => item.type === "message")
    .sort((a, b) => compareMessages(a.message, b.message));
  const boundariesByAnchor = new Map<string, Extract<TimelineItem, { type: "agent_config_changed" }>[] >();
  const unanchored: Extract<TimelineItem, { type: "agent_config_changed" }>[] = [];
  const messageIds = new Set(messages.map((item) => item.message.id));
  for (const item of byId.values()) {
    if (item.type !== "agent_config_changed") continue;
    if (!messageIds.has(item.before_message_id)) {
      unanchored.push(item);
      continue;
    }
    const entries = boundariesByAnchor.get(item.before_message_id) ?? [];
    entries.push(item);
    boundariesByAnchor.set(item.before_message_id, entries);
  }
  const orderBoundaries = (items: Extract<TimelineItem, { type: "agent_config_changed" }>[]) =>
    items.sort((a, b) => a.id.localeCompare(b.id));
  const result: TimelineItem[] = [];
  for (const item of messages) {
    result.push(...orderBoundaries(boundariesByAnchor.get(item.message.id) ?? []), item);
  }
  // Keep a late live boundary durable in memory. MessagePane hides it until the
  // anchor page arrives, at which point a merge makes the pair adjacent.
  return [...orderBoundaries(unanchored), ...result];
}

function stateTimeline(state: ConversationState): TimelineItem[] {
  return state.timeline && state.timeline.length > 0
    ? state.timeline
    : state.messages.map((message) => ({ type: "message" as const, message }));
}

function withTimeline(state: ConversationState, timeline: TimelineItem[]): ConversationState {
  return {
    ...state,
    timeline,
    messages: timeline.flatMap((item) => item.type === "message" ? [item.message] : [])
  };
}

function withMessages(state: ConversationState, messages: Message[]): ConversationState {
  return withTimeline(
    state,
    mergeTimelineItems(
      stateTimeline(state).filter((item) => item.type !== "message"),
      messages.map((message) => ({ type: "message" as const, message }))
    )
  );
}

/**
 * Compare two messages by created_at ascending, with message id as a tie-break
 * for deterministic ordering when timestamps are equal (e.g. optimistic insert
 * races a WS echo with the same second). Mirrors the compareMessageRecency
 * semantics used by canonical conversation previews.
 *
 * Exported so streamReducer (chat-workspace-page.tsx) can apply the same
 * ordering to reset and append_optimistic paths — all three insertion paths
 * share one ordering invariant (bugfix-419).
 */
export function compareMessages(a: Message, b: Message): number {
  // Messages lacking created_at sort to the end rather than crashing.
  const ta = Date.parse(a.created_at ?? "");
  const tb = Date.parse(b.created_at ?? "");
  const aHas = Number.isFinite(ta);
  const bHas = Number.isFinite(tb);
  if (aHas && bHas && ta !== tb) return ta - tb;
  if (aHas !== bHas) return aHas ? -1 : 1;
  return a.id.localeCompare(b.id);
}

function patchMessage(
  state: ConversationState,
  messageId: string,
  patch: (m: Message) => Message
): ConversationState {
  const current = state.messages.find((message) => message.id === messageId);
  if (!current) return state;
  const patched = patch(current);
  if (patched === current) return state;
  // Live patches never alter message identity or ordering. Replacing only the
  // matching entry preserves adjacent configuration boundaries without paying a
  // full union merge/sort for every token, thinking segment, or tool update.
  const messages = state.messages.map((message) => message.id === messageId ? patched : message);
  const timeline = stateTimeline(state).map((item) =>
    item.type === "message" && item.message.id === messageId
      ? { type: "message" as const, message: patched }
      : item
  );
  return { ...state, messages, timeline };
}

function isEmptyValue(v: unknown): boolean {
  // Only called on ToolCall.input (a record) and .output (a string), so an empty
  // object is the meaningful "empty" case beyond undefined/null/"".
  if (v === undefined || v === null || v === "") return true;
  if (typeof v === "object") return Object.keys(v as object).length === 0;
  return false;
}

export function mergeToolCall(prev: ToolCall, next: ToolCall): ToolCall {
  // bugfix-416 #111: a later event (e.g. a timed-out tool's reconcile) may carry
  // fewer fields than the upsert. A naive {...prev, ...next} lets an empty
  // input/output clobber the real command/description shown at tool_start. Keep the
  // existing non-empty value whenever the incoming field is empty.
  const merged = { ...prev, ...next };
  if (isEmptyValue(next.input) && !isEmptyValue(prev.input)) merged.input = prev.input;
  if (isEmptyValue(next.output) && !isEmptyValue(prev.output)) merged.output = prev.output;
  return merged;
}

function upsertToolCall(message: Message, next: ToolCall): Message {
  const current = message.tool_calls ?? [];
  const idx = current.findIndex((t) => t.id === next.id);
  const merged = idx >= 0 ? current.map((t, i) => (i === idx ? mergeToolCall(t, next) : t)) : [...current, next];
  return { ...message, tool_calls: merged };
}

type LiveMessageEvent = Extract<WsEvent, { type: "message.created" | "message.reconciled" }>;
type SenderNames = Record<string, string | undefined>;

function liveMessageSender(ev: LiveMessageEvent, names?: SenderNames): Message["sender"] {
  const type = ev.sender_type === "agent" ? "agent" : ev.sender_type === "system" ? "system" : "user";
  if (ev.type === "message.reconciled" && ev.sender != null) return ev.sender;
  const id = ev.sender?.id ?? ev.sender_user_id.replace(/^(agent|user):/, "");
  if (ev.type === "message.reconciled") return { type, id, display_name: ev.sender_display_name ?? null };
  // The live bubble can resolve its display name before history is refetched.
  return {
    type,
    id,
    display_name: ev.sender?.display_name ?? ev.sender_display_name ?? names?.[ev.sender_user_id] ?? null,
    role: ev.sender?.role,
    avatar_id: ev.sender?.avatar_id,
    avatar_variant: ev.sender?.avatar_variant,
  };
}

/** An older page or response must never reactivate an already decided operation. */
export function latestOperation(current: Message["pa_operation"], incoming: Message["pa_operation"]) {
  if (!current) return incoming;
  return incoming && incoming.operation_ref === current.operation_ref && incoming.revision > current.revision
    ? incoming : current;
}

function liveMessage(ev: LiveMessageEvent, current?: Message, names?: SenderNames): Message {
  const cards = ev.task_cards === undefined ? current?.task_cards : ev.task_cards;
  const proposals = ev.event_source_proposals === undefined ? current?.event_source_proposals : ev.event_source_proposals;
  const serviceCard = ev.event_source_service_card === undefined ? current?.event_source_service_card : ev.event_source_service_card;
  const credentialRequests = ev.credential_requests === undefined ? current?.credential_requests : ev.credential_requests;
  const common = {
    id: ev.message_id,
    conversation_id: ev.conversation_id,
    sender: liveMessageSender(ev, names),
    sender_user_id: ev.sender_user_id,
    sender_type: ev.sender_type,
    content: ev.content,
    ...(ev.sticker !== undefined ? { sticker: ev.sticker } : current?.sticker ? { sticker: current.sticker } : {}),
    interactive: ev.interactive,
    interaction_reply: ev.interaction_reply,
    reply_to: ev.reply_to,
    ...(ev.attachment_annotation !== undefined
      ? { attachment_annotation: ev.attachment_annotation }
      : current?.attachment_annotation !== undefined
        ? { attachment_annotation: current.attachment_annotation }
        : {}),
    ...(ev.attachment_annotations !== undefined
      ? { attachment_annotations: ev.attachment_annotations }
      : current?.attachment_annotations !== undefined
        ? { attachment_annotations: current.attachment_annotations }
        : {}),
    thread_root_message_id: ev.type === "message.created" ? ev.thread_root_message_id : ev.thread_root_message_id ?? current?.thread_root_message_id,
    pa_agent_id: ev.pa_agent_id,
    ...(ev.client_idempotency_key ? { client_idempotency_key: ev.client_idempotency_key } : current?.client_idempotency_key ? { client_idempotency_key: current.client_idempotency_key } : {}),
    attachments: ev.type === "message.created" ? ev.attachments ?? [] : ev.attachments,
    ...(cards || (ev.type === "message.reconciled" && ev.task_cards !== undefined) ? { task_cards: cards } : {}),
    pa_operation: latestOperation(current?.pa_operation, ev.pa_operation),
    ...(proposals || (ev.type === "message.reconciled" && ev.event_source_proposals !== undefined) ? { event_source_proposals: proposals } : {}),
    ...(serviceCard !== undefined ? { event_source_service_card: serviceCard } : {}),
    ...(credentialRequests || (ev.type === "message.reconciled" && ev.credential_requests !== undefined) ? { credential_requests: credentialRequests } : {}),
    // A delayed WS echo or reconciled snapshot omits sender-only projections.
    ...(current?.agent_handling ? { agent_handling: current.agent_handling, agent_wait: current.agent_wait } : {}),
    ...(current?.receipts ? { receipts: current.receipts } : {}),
    delivery_status: ev.delivery_status,
    created_at: ev.created_at,
    tool_calls: ev.tool_calls,
    thinking: ev.thinking,
    background_returns: ev.background_returns,
    reply_process: ev.reply_process,
    token_usage: ev.token_usage,
  };
  if (ev.type === "message.created") {
    return { ...common, permission_requests: [], system_notice: ev.system_notice, delegation: ev.delegation };
  }
  return {
    ...common,
    elapsed_ms: ev.elapsed_ms,
    kernel_message_id: ev.kernel_message_id,
    system_notice: ev.system_notice,
    delegation: ev.delegation,
    permission_requests: ev.permission_requests ?? current?.permission_requests ?? [],
  };
}

export function applyWsEvent(
  state: ConversationState,
  ev: WsEvent,
  opts?: { sendersById?: SenderNames }
): ConversationState {
  // Reducer is scoped to one conversation at a time; events for a different
  // conversation_id bypass entirely so the active view never gets contaminated.
  if (state.conversation_id !== null && ev.conversation_id !== state.conversation_id) {
    return state;
  }

  switch (ev.type) {
    case "message.created":
    case "message.reconciled": {
      // A relay mirror and an optimistic echo must not become extra bubbles.
      if (ev.type === "message.created" && ev.message_id.includes(":relay:")) return state;
      const current = state.messages.find((message) => message.id === ev.message_id);
      if (ev.type === "message.created" && current) return state;
      const message = liveMessage(ev, current, opts?.sendersById);
      if (current) return patchMessage(state, ev.message_id, () => message);
      return withTimeline(state, mergeTimelineItems(stateTimeline(state), [{ type: "message", message }]));
    }
    case "agent.config.changed": {
      return withTimeline(
        state,
        mergeTimelineItems(stateTimeline(state), [{
          type: "agent_config_changed",
          id: ev.id,
          conversation_id: ev.conversation_id,
          agent_id: ev.agent_id,
          before_message_id: ev.before_message_id,
          applied_at: ev.applied_at
        }])
      );
    }
    case "message.delta": {
      return patchMessage(state, ev.message_id, (m) => {
        if (m.delivery_status !== "running") return m;
        if (typeof ev.offset === "number") {
          const currentLen = m.content.length;
          if (currentLen >= ev.offset + ev.delta_text.length) return m;
          if (currentLen >= ev.offset) {
            return { ...m, content: m.content + ev.delta_text.slice(currentLen - ev.offset) };
          }
        }
        return { ...m, content: m.content + ev.delta_text };
      });
    }
    case "message.completed": {
      return patchMessage(state, ev.message_id, (m) => ({
        ...m,
        content: ev.content,
        ...(ev.task_cards ? { task_cards: ev.task_cards } : {}),
        ...(ev.permission_requests !== undefined ? { permission_requests: ev.permission_requests } : {}),
        pa_operation: latestOperation(m.pa_operation, ev.pa_operation),
        ...(ev.event_source_proposals !== undefined ? { event_source_proposals: ev.event_source_proposals } : {}),
        ...(ev.event_source_service_card !== undefined ? { event_source_service_card: ev.event_source_service_card } : {}),
        ...(ev.credential_requests !== undefined ? { credential_requests: ev.credential_requests } : {}),
        reply_process: m.reply_process?.map(item => item.kind === "revalidation" && item.status === "running" ? {...item, status: ev.delivery_status === "failed" ? "failed" : "completed"} : item),
        delivery_status: ev.delivery_status === "failed" ? "failed" : "completed",
        token_usage: ev.token_usage,
        // feat-414: 权威耗时来自后端，覆盖前端本地 tick。
        elapsed_ms: ev.elapsed_ms,
        // feat-445-M1: a live-completed agent bubble becomes forkable immediately
        // (no refetch) once its kernel message id arrives on the completed event.
        kernel_message_id: ev.kernel_message_id ?? m.kernel_message_id,
      }));
    }
    case "message.discarded": {
      const messages = state.messages.filter((message) => message.id !== ev.message_id);
      return messages.length === state.messages.length ? state : withMessages(state, messages);
    }
    case "tool_call.upserted":
    case "tool_call.completed": {
      return patchMessage(state, ev.message_id, (m) => upsertToolCall(m, ev.tool_call));
    }
    // feat-439-M2: 追加一段思考过程项。seq 是后端赋予的 per-message 单调唯一序号；
    // 按 seq 去重(幂等)——reducer 契约会重放/双投递事件，正如 tool_calls 按 id 幂等。
    // 渲染端按 seq 把思考与工具 merge 成一条过程时间线。
    case "reply_process.upserted":
      return patchMessage(state, ev.message_id, m => {
        const prior=m.reply_process ?? [];
        const index=prior.findIndex(item=>item.item_id===ev.item.item_id);
        return {...m,reply_process:index<0?[...prior,ev.item]:prior.map((item,i)=>i===index?ev.item:item)};
      });
    case "reply_process.updated": {
      return patchMessage(state, ev.message_id, (m) => ({...m, reply_process: ev.reply_process}));
    }
    case "thinking.segment": {
      return patchMessage(state, ev.message_id, (m) => {
        const current = m.thinking ?? [];
        if (current.some((s) => s.seq === ev.segment.seq)) return m;
        return { ...m, thinking: [...current, ev.segment] };
      });
    }
    // bugfix-367: 同一 message 上多次 ask 现按 list 累积。同 request_id 二次
    // 写入视为 idempotent 替换;新 request_id 追加。resolved 按 request_id 在
    // list 中定位、就地改 status/decision —— 不再覆盖整列(覆盖会丢失同泡其他
    // 历史 ask)。
    case "permission.request": {
      return patchMessage(state, ev.message_id, (m) => {
        const current = m.permission_requests ?? [];
        const idx = current.findIndex((r) => r.request_id === ev.permission_request.request_id);
        const next = idx >= 0
          ? current.map((r, i) => (i === idx ? ev.permission_request : r))
          : [...current, ev.permission_request];
        return { ...m, permission_requests: next };
      });
    }
    case "permission.submitted":
    case "permission.resolved": {
      return patchMessage(state, ev.message_id, (m) => {
        const current = m.permission_requests ?? [];
        const idx = current.findIndex((r) => r.request_id === ev.request_id);
        if (idx < 0) return m;
        const prior = current[idx]!;
        // A stale submission cannot reopen a resolved or invalidated terminal card.
        const resolvedDecisionReason =
          ev.type === "permission.resolved"
            ? (ev.permission_request?.decision_reason ?? ev.decision_reason ?? prior.decision_reason)
            : (ev.decision_reason ?? prior.decision_reason);
        const updated = ev.type === "permission.resolved"
          ? {
              ...prior,
              ...(ev.permission_request ?? {}),
              status: "resolved" as const,
              decision: ev.decision,
              ...(resolvedDecisionReason !== undefined ? { decision_reason: resolvedDecisionReason } : {}),
            }
          : prior.status === "resolved" || prior.status === "invalidated"
            ? prior
            : {
                ...prior,
                status: "submitted" as const,
                decision: ev.decision,
                decided_by: ev.decided_by,
                ...(resolvedDecisionReason !== undefined ? { decision_reason: resolvedDecisionReason } : {}),
              };
        const next = current.map((r, i) => (i === idx ? updated : r));
        return { ...m, permission_requests: next };
      });
    }
    case "pa.operation.updated":
      return patchMessage(state, ev.message_id, m => ({
        ...m, pa_operation: latestOperation(m.pa_operation, ev.pa_operation),
      }));
    case "event_source.proposal.resolved": {
      return patchMessage(state, ev.message_id, (m) => {
        const current = m.event_source_proposals ?? [];
        const idx = current.findIndex((p) => p.proposal_id === ev.proposal.proposal_id);
        const next = idx >= 0
          ? current.map((p, i) => (i === idx ? ev.proposal : p))
          : [...current, ev.proposal];
        return { ...m, event_source_proposals: next };
      });
    }
    case "event_source.service_card.updated": {
      return patchMessage(state, ev.message_id, (m) => ({
        ...m,
        event_source_service_card: ev.service_card,
      }));
    }
    default:
      return state;
  }
}
