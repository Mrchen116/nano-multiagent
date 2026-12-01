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

export function applyWsEvent(
  state: ConversationState,
  ev: WsEvent,
  opts?: { sendersById?: Record<string, string | undefined> }
): ConversationState {
  // Reducer is scoped to one conversation at a time; events for a different
  // conversation_id bypass entirely so the active view never gets contaminated.
  if (state.conversation_id !== null && ev.conversation_id !== state.conversation_id) {
    return state;
  }

  switch (ev.type) {
    case "message.reconciled": {
      const current = state.messages.find((message) => message.id === ev.message_id);
      const reconciled: Message = {
        id: ev.message_id,
        conversation_id: ev.conversation_id,
        sender: ev.sender ?? {
          type: ev.sender_type === "agent" ? "agent" : ev.sender_type === "system" ? "system" : "user",
          id: ev.sender_user_id.replace(/^(agent|user):/, ""),
          display_name: ev.sender_display_name ?? null
        },
        sender_user_id: ev.sender_user_id,
        sender_type: ev.sender_type,
        content: ev.content,
        interactive: ev.interactive,
        interaction_reply: ev.interaction_reply,
        reply_to: ev.reply_to,
        thread_root_message_id: ev.thread_root_message_id ?? current?.thread_root_message_id,
        pa_agent_id: ev.pa_agent_id,
        attachments: ev.attachments,
        ...(ev.task_cards !== undefined ? { task_cards: ev.task_cards } : current?.task_cards ? { task_cards: current.task_cards } : {}),
        delivery_status: ev.delivery_status,
        created_at: ev.created_at,
        tool_calls: ev.tool_calls,
        thinking: ev.thinking,
        background_returns: ev.background_returns,
        reply_process: ev.reply_process,
        token_usage: ev.token_usage,
        elapsed_ms: ev.elapsed_ms,
        kernel_message_id: ev.kernel_message_id,
        system_notice: ev.system_notice,
        delegation: ev.delegation,
        permission_requests: ev.permission_requests ?? current?.permission_requests ?? [],
        ...(ev.event_source_proposals !== undefined
          ? { event_source_proposals: ev.event_source_proposals }
          : current?.event_source_proposals
            ? { event_source_proposals: current.event_source_proposals }
            : {}),
      };
      if (current) {
        return patchMessage(state, ev.message_id, () => reconciled);
      }
      return withTimeline(
        state,
        mergeTimelineItems(stateTimeline(state), [{ type: "message", message: reconciled }])
      );
    }
    case "message.created": {
      // M17/R8-1 defensive: synthetic relay-mirror ids must never enter the
      // workspace cache as standalone bubbles (backend dedup is the primary
      // defence, this is the belt-and-braces frontend filter).
      if (ev.message_id.includes(":relay:")) return state;
      // Backend echoes the user's own POST through the WS feed; dedupe so the
      // optimistic insert (from createMessage) doesn't get doubled.
      if (state.messages.some((m) => m.id === ev.message_id)) return state;
      // M17/R8-2: WS payload only carries sender_user_id (UUID). The workspace
      // passes the agents-by-user-id map so the bubble can show the right
      // display_name immediately, instead of rendering the raw UUID until the
      // next history refetch.
      const resolvedDisplayName =
        ev.sender?.display_name ??
        ev.sender_display_name ??
        opts?.sendersById?.[ev.sender_user_id] ??
        null;
      const senderId = ev.sender?.id ?? ev.sender_user_id.replace(/^(agent|user):/, "");
      const created: Message = {
        id: ev.message_id,
        conversation_id: ev.conversation_id,
        sender: {
          type: ev.sender_type === "agent" ? "agent" : ev.sender_type === "system" ? "system" : "user",
          id: senderId,
          display_name: resolvedDisplayName,
          role: ev.sender?.role,
          avatar_id: ev.sender?.avatar_id,
          avatar_variant: ev.sender?.avatar_variant
        },
        sender_user_id: ev.sender_user_id,
        sender_type: ev.sender_type,
        content: ev.content,
        interactive: ev.interactive,
        interaction_reply: ev.interaction_reply,
        reply_to: ev.reply_to,
        thread_root_message_id: ev.thread_root_message_id,
        pa_agent_id: ev.pa_agent_id,
        attachments: ev.attachments ?? [],
        ...(ev.task_cards ? { task_cards: ev.task_cards } : {}),
        delivery_status: ev.delivery_status,
        created_at: ev.created_at,
        tool_calls: ev.tool_calls,
        // feat-439-M2: 历史回放 / 建泡时还原已持久化的思考过程项。
        thinking: ev.thinking,
        background_returns: ev.background_returns,
        reply_process: ev.reply_process,
        token_usage: ev.token_usage,
        permission_requests: [],
        ...(ev.event_source_proposals ? { event_source_proposals: ev.event_source_proposals } : {}),
        system_notice: ev.system_notice,
        delegation: ev.delegation,
      };
      // bugfix-419: sort by created_at so WS arrival order does not dictate
      // render order. The tie-break on id makes ordering deterministic when two
      // messages share the same timestamp (e.g. optimistic insert + WS echo).
      return withTimeline(
        state,
        mergeTimelineItems(stateTimeline(state), [{ type: "message", message: created }])
      );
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
      return patchMessage(state, ev.message_id, (m) => ({ ...m, content: m.content + ev.delta_text }));
    }
    case "message.completed": {
      return patchMessage(state, ev.message_id, (m) => ({
        ...m,
        content: ev.content,
        ...(ev.task_cards ? { task_cards: ev.task_cards } : {}),
        ...(ev.event_source_proposals !== undefined ? { event_source_proposals: ev.event_source_proposals } : {}),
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
    case "reply_process.updated": {
      return patchMessage(state, ev.message_id, (m) => ({...m, reply_process: ev.reply_process}));
    }
    case "thinking.segment": {
      return patchMessage(state, ev.message_id, (m) => {
        const current = m.thinking ?? [];
        if (current.some((s) => s.seq === ev.thinking_segment.seq)) return m;
        return { ...m, thinking: [...current, ev.thinking_segment] };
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
        const updated = {
          ...current[idx]!,
          status: ev.type === "permission.resolved" ? "resolved" as const : "submitted" as const,
          decision: ev.decision,
          ...(ev.type === "permission.submitted" ? { decided_by: ev.decided_by } : {})
        };
        const next = current.map((r, i) => (i === idx ? updated : r));
        return { ...m, permission_requests: next };
      });
    }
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
    default:
      return state;
  }
}
