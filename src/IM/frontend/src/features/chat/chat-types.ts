// New chat data contracts (M4 rewrite).
//
// These types model the wire shape returned by the IM HTTP API + the WS event
// payloads emitted by `IM.api.ws.event_types`. They are intentionally narrow:
// only fields the chat UI actually consumes are declared, so the compiler
// catches drift if the backend renames a field we depend on.

import type {
  ChatHistoryMessage, ChatProcessSummary as WireProcessSummary, ChatUsage,
  MessageReceipt as WireReceipt,
} from "@nano/product-contracts";

export interface TaskCardRef {
  graph_id: string;
  node_id: string;
}
export interface PersonalDelegation {
  agent_id: string; authorized_by: string; display_name: string; label: string;
}
export interface ChatProcessSummary extends Pick<WireProcessSummary,
  "tool_count" | "thinking_count" | "background_return_count" |
  "has_running_tool" | "approval_allow_count" | "approval_deny_count"
> {
  reply_process_counts: Partial<Record<ReplyProcessItem["kind"], number>>;
}

export type ConversationKind =
  | "direct-agent"
  | "direct-user"
  | "group"
  | "agent-network";

export type DeliveryStatus = "pending" | "sent" | "running" | "completed" | "failed";

interface MessageReceipt extends Pick<WireReceipt, "recipient_id" | "display_name" | "status"> {
  recipient?: Actor;
}

export type ToolCallStatus = "running" | "completed" | "failed";

export interface Actor {
  avatar_id?: string;
  type: "user" | "agent" | "system";
  id: string;
  display_name?: string | null;
  /**
   * feat-438 决策 5: stable IM user UUID. For agent participants `id` is the
   * logical agent_id (used to navigate to the agent config page) while `user_id`
   * is the UUID the remove endpoint (`DELETE /participants/{user_id}`) keys on.
   * Absent for messages persisted before feat-438 / non-participant actors.
   */
  user_id?: string | null;
  is_stale?: boolean | null;
  is_deleted?: boolean;
  role?: "personal";
  avatar_variant?: number | null;
  avatar_version?: string | null;
}

export interface Attachment {
  url: string;
  content_type?: string | null;
  file_name?: string | null;
}


// bugfix-410-M2 (#97): sidecar badge classification of a non-success terminal,
// kept separate from `status`. denied→已拒绝 / tool_timeout→执行超时 / stalled→已中断.
// bugfix-417-M3 R4: tool_timeout = 工具自身 deadline; stalled = watchdog liveness 收尸.
// Legacy timed_out / interrupted retained for rows persisted before the change.
export type ToolCallReason =
  | "denied"
  | "timed_out"
  | "tool_timeout"
  | "interrupted"
  | "stalled";

/**
 * feat-434-M1: whether this call passed through a USER permission decision. Drives
 * the inline gate region (已授权 / 已拒绝), orthogonal to `reason` (which classifies
 * a non-success terminal). Absent for auto-allowed / historical rows → gate hidden.
 */
export type ToolApproval = "user_allow" | "user_deny";

/**
 * Structured tool-call detail produced by the kernel presenter and forwarded
 * verbatim through the Gateway → IM relay (feat-409 决策 1/2). Each built-in tool
 * carries its own schema (bash → command/stdout/…, edit → diff, agent → prompt,
 * …); unknown / DIY / MCP tools may carry any shape. The front-end renders known
 * names with bespoke cards and falls back to a generic key/value card otherwise,
 * so the type is intentionally an open record. Specific field access is guarded at
 * the renderer level. `truncated` (when present) means the kernel's 256KB cap
 * already tail-truncated a large field at the source.
 */
export type ToolDetail = Record<string, unknown> & {
  truncated?: boolean;
  // out-of-band failures (result.error) carry {message}; in-band failures
  // (agent output.error) carry a plain string. Renderers tolerate both.
  error?: { message?: string } | string | null;
};

export interface ToolCall {
  id: string;
  name: string;
  status: ToolCallStatus;
  input: unknown;
  duration_ms?: number;
  /**
   * presenter-produced人话 summary (折叠态直接渲染这一串). Historical messages
   * persisted before feat-409 may carry a raw status string here; rendering must
   * tolerate that (decision 4 / risk).
   */
  output?: string;
  reason?: ToolCallReason | string;
  /**
   * feat-409: structured detail for per-tool expanded rendering. Absent for
   * messages persisted before feat-409 → renderers degrade to the `output` string.
   */
  detail?: ToolDetail;
  /**
   * feat-425: tool-carried emoji (决策 1). The collapsed row prefers this over the
   * name→emoji table, so custom/MCP/product tools own their icon. Absent for
   * historical rows / tools that declare none → name-table fallback (built-ins keep
   * their icon, DIY/MCP get the generic 🔧).
   */
  emoji?: string;
  /**
   * feat-434-M1: user-decision verdict forwarded from the kernel gate. Present only
   * for calls the user decided on a permission card; absent for auto-allowed /
   * historical rows → the gate region stays hidden. Historical denied rows (which
   * carry `reason==="denied"` but no approval) fall back via the renderer.
   */
  approval?: ToolApproval | string;
  /**
   * feat-439-M2: 与 ThinkingSegment.seq 同一 per-message 单调递增「过程项」序号，由 IM
   * 按真实到达序赋予。渲染端按 seq 把工具与思考 merge 成一条过程时间线。旧持久化行
   * 缺省（无思考时按列表序渲染）。
   */
  seq?: number;
}

/**
 * feat-439-M2: 一段思考（过程时间线的「过程项」之一）。`seq` 是与 ToolCall.seq 共享的
 * per-message 单调递增序号（真实到达序、全局唯一）：渲染端按 seq 把思考与工具 merge
 * 成时间线，唯一性也让 live WS 事件可按 seq 幂等去重。
 */
export interface ThinkingSegment {
  seq: number;
  text: string;
}

export type BackgroundTaskType = "subagent" | "workflow";
export interface ReplyProcessItem {
  item_id: string;
  kind: "draft" | "revalidation" | "segment_handoff";
  run_id: string;
  seq: number;
  text?: string | null;
  source?: string | null;
  draft_id?: string | null;
  tool_call_id?: string | null;
  source_messages?: {message_id: string; sender: string; timestamp: string}[];
  predecessor_message_id?: string | null;
  successor_message_id?: string | null;
  status?: "running" | "completed" | "failed" | "stopped" | null;
}

export type BackgroundReturnStatus = "completed" | "failed" | "stopped" | "killed";

/**
 * feat-517: one terminal subagent/Workflow result attached to the assistant
 * message that consumed its task notification. This is a third process item,
 * not a ToolCall: result/error remain the background task's unmodified values.
 */
export interface BackgroundReturn {
  task_id: string;
  task_type: BackgroundTaskType;
  status: BackgroundReturnStatus;
  description: string;
  agent_id?: string | null;
  workflow_run_id?: string | null;
  result?: string | null;
  error?: string | null;
  usage?: Record<string, unknown> | null;
  tool_use_count?: number | null;
  duration_ms?: number | null;
  output_file?: string | null;
  diagnostics?: string | null;
  resume_hint?: string | null;
  /** Shared per-message process sequence assigned by IM persistence. */
  seq?: number | null;
}

/**
 * Older rows can omit the per-turn prompt + completion total.
 * The cache hit rate divides cache_read_tokens by cache_total_input_tokens.
 * Other provider-specific counters stay outside the client model.
 */
export interface TokenUsage extends Pick<ChatUsage,
  "output" | "context_used" | "context_window" | "total" | "cache_read_tokens" | "cache_total_input_tokens"
> {}

export interface SystemNotice {
  kind: string;
  actor?: { type: "user" | "agent"; id: string };
  agent_id?: string;
  agent_display_name?: string;
  reason?: string;
  source_agent_id?: string;
  source_agent_display_name?: string;
  updated_targets?: string[];
  graph_id?: string;
  node_id?: string;
  scope_id?: string;
}

import type { MessageInteractive, InteractionSnapshot } from "./interactive/types";

export interface ReplyReference {message_id:string;sender:Actor;content:string;attachments:Attachment[]}

export interface MessageThreadSummary extends Pick<NonNullable<ChatHistoryMessage["thread"]>,
  "reply_count" | "recent_replies" | "latest_preview" | "latest_at"
> {
  unread_count?: number;
  participants?: { id: string; display_name: string }[];
}

export interface UnreadThreadSummary {
  root_message_id: string;
  unread_count: number;
  root_created_at: string;
  latest_reply_at: string;
}

export interface Message extends Pick<ChatHistoryMessage,
  "id" | "conversation_id" | "content" | "sender_user_id" | "sender_type" | "created_at" |
  "thread_root_message_id" | "work_record_deleted" | "receipts_requested" | "pa_agent_id" |
  "update_wait" | "interactive"
> {
  task_cards?: TaskCardRef[];
  process_summary?: ChatProcessSummary;
  reply_to?: ReplyReference;
  thread?: MessageThreadSummary;
  interaction_reply?: InteractionSnapshot;
  sender: Actor;
  attachments: Attachment[];
  delivery_status: DeliveryStatus;
  receipts?: MessageReceipt[];
  tool_calls?: ToolCall[];
  /** feat-439-M2: 整轮多段思考（过程时间线）。undefined = 无思考 / 旧行（不留空壳）。 */
  thinking?: ThinkingSegment[];
  /** feat-517: terminal background task returns displayed as process items. */
  background_returns?: BackgroundReturn[]; reply_process?: ReplyProcessItem[];
  token_usage?: TokenUsage | null;
  /** feat-414: 本轮 agent 处理墙钟（毫秒）。用户消息及旧行为 undefined / null。 */
  elapsed_ms?: number | null;
  /**
   * feat-445-M1: 产出该气泡的 kernel assistant 消息 id（fork 锚点）。仅 relay 落库的 agent
   * 气泡有值；用户/系统消息及本特性上线前的旧气泡为 undefined/null → fork 入口对其禁用。
   */
  kernel_message_id?: string | null;
  /**
   * bugfix-367: 同一 message 上所有 ask 按时间顺序保留 (允许 / 拒绝 / 当前 pending)。
   * 渲染时按 `request_id` 做 React key,新请求自然 mount 成新卡,旧 resolved 卡
   * 保留在原位 —— 用户能回看"按了多少次同意"。
   */
  permission_requests: PermissionRequest[];
  event_source_proposals?: import("@nano/product-contracts").ChatEventSourceProposal[];
  system_notice?: SystemNotice | null;
  delegation?: PersonalDelegation | null;
}

/** One durable entry in a conversation timeline. Configuration boundaries remain
 * outside the message domain so they cannot be mistaken for model context. */
export type TimelineItem =
  | { type: "message"; message: Message }
  | {
      type: "agent_config_changed";
      id: string;
      conversation_id: string;
      agent_id: string;
      before_message_id: string;
      applied_at: string;
    };

export interface Conversation {
  execution_cleanup_revision?: number;
  visibility?: "public" | "private";
  dissolved_at?: string | null;
  is_member?: boolean;
  can_write?: boolean;
  write_blocked_reason?: string | null;
  is_observer?: boolean;
  can_change_visibility?: boolean;
  id: string;
  title: string;
  participants: Actor[];
  participant_ids: string[];
  type: string;
  direct_kind: string | null;
  owner_id: string;
  creator_id: string;
  is_pinned: boolean;
  is_muted: boolean;
  unread_count: number;
  main_unread_count?: number;
  unread_thread_count?: number;
  last_message_preview: string | null;
  last_message_sender_name?: string | null;
  last_message_card?: { title: string | null } | null;
  last_message_system_notice?: SystemNotice | null;
  last_message_at: string | null;
  created_at: string;
  /** feat-446-M3: derived from active agent delivery rows; hidden unless distill selection mode is active. */
  run_state?: "idle" | "running";
  /** Canonical source Agent that owns the Gateway-local session binding. */
  source_agent_id?: string | null;
  /** Gateway that owns the source Agent's local session binding. */
  source_node_id?: string | null;
  /** Existing REST identity for a conversation mirrored from an external channel. */
  external_source?: string | null;
  external_chat_id?: string | null;
}

/** Classify stored conversation types for the chat list filters. */
export function classifyConversationKind(
  c: Pick<Conversation, "type" | "direct_kind" | "participants"> & { is_observer?: boolean }
): ConversationKind {
  if (c.is_observer) return "agent-network";
  if (c.type === "direct") {
    if (c.direct_kind === "agent-agent") return "agent-network";
    if (c.direct_kind === "user-user" || c.direct_kind === "user") return "direct-user";
    return "direct-agent";
  }
  if (c.type === "group") {
    // Agent-network = group of only agents (no human user). Used for visualizing
    // agent ↔ agent collaborations (spec scenario A's "Deploy: agent network").
    const onlyAgents = c.participants.length > 0 && c.participants.every((p) => p.type === "agent");
    return onlyAgents ? "agent-network" : "group";
  }
  return "group";
}

// ─── WebSocket event envelopes ───────────────────────────────────────────────
//
// Mirror the wire-level constants from `IM/api/ws/event_types.py`. The producer
// already serializes `seq` (per design §4) at the dispatch layer, so we accept
// it as optional here — useful when reducing but never required to parse.

export type WsEvent =
  | { type: "agent.config.changed"; seq?: number; id: string; conversation_id: string; agent_id: string; before_message_id: string; applied_at: string }
  | { type: "message.created"; reply_to?: ReplyReference; thread_root_message_id?: string; interactive?: MessageInteractive; interaction_reply?: InteractionSnapshot; seq?: number; conversation_id: string; message_id: string; sender_user_id: string; sender_type: string; sender?: Actor | null; sender_display_name?: string | null; content: string; attachments?: Attachment[]; task_cards?: TaskCardRef[]; tool_calls: ToolCall[]; thinking?: ThinkingSegment[]; background_returns?: BackgroundReturn[]; reply_process?: ReplyProcessItem[]; token_usage: TokenUsage | null; delivery_status: DeliveryStatus; created_at: string; event_source_proposals?: import("@nano/product-contracts").ChatEventSourceProposal[]; system_notice?: SystemNotice | null; pa_agent_id?: string; delegation?: PersonalDelegation | null }
  | { type: "message.reconciled"; thread_root_message_id?: string; reply_to?: ReplyReference; interactive?: MessageInteractive; interaction_reply?: InteractionSnapshot; seq?: number; conversation_id: string; message_id: string; sender_user_id: string; sender_type: string; sender?: Actor | null; sender_display_name?: string | null; content: string; attachments: Attachment[]; task_cards?: TaskCardRef[]; tool_calls: ToolCall[]; thinking: ThinkingSegment[]; background_returns?: BackgroundReturn[]; reply_process?: ReplyProcessItem[]; token_usage: TokenUsage | null; delivery_status: Extract<DeliveryStatus, "completed" | "failed">; created_at: string; elapsed_ms: number | null; kernel_message_id: string | null; permission_requests?: PermissionRequest[]; event_source_proposals?: import("@nano/product-contracts").ChatEventSourceProposal[]; system_notice?: SystemNotice | null; pa_agent_id?: string; delegation?: PersonalDelegation | null }
  | { type: "message.delta"; seq?: number; conversation_id: string; message_id: string; delta_text: string }
  | { type: "message.completed"; seq?: number; conversation_id: string; message_id: string; content: string; task_cards?: TaskCardRef[]; event_source_proposals?: import("@nano/product-contracts").ChatEventSourceProposal[]; token_usage: TokenUsage | null; delivery_status?: Extract<DeliveryStatus, "completed" | "failed">; elapsed_ms?: number | null; kernel_message_id?: string | null }
  | { type: "message.discarded"; seq?: number; conversation_id: string; message_id: string; reason: string }
  | { type: "tool_call.upserted"; seq?: number; conversation_id: string; message_id: string; tool_call: ToolCall }
  | { type: "tool_call.completed"; seq?: number; conversation_id: string; message_id: string; tool_call: ToolCall }
  // feat-439-M2: 一段思考过程项到达当前气泡（过程时间线）。
  | { type: "reply_process.updated"; seq?: number; conversation_id: string; message_id: string; reply_process: ReplyProcessItem[] }
  | { type: "thinking.segment"; seq?: number; conversation_id: string; message_id: string; thinking_segment: ThinkingSegment }
  // bugfix-367 (updated from feat-333-M3/R1): permission ask flow. Backend emits
  // these when auto_mode_gate triggers an `ask` decision; the frontend reducer
  // appends `permission_request` to `message.permission_requests`(按 request_id
  // dedup);`permission.resolved` 按 request_id 在 list 中定位、就地改 status。
  // 每次 WS event 仍只承载一条,载荷形状不变。
  | { type: "permission.request"; seq?: number; conversation_id: string; message_id: string; permission_request: PermissionRequest }
  | { type: "permission.submitted"; seq?: number; conversation_id: string; message_id: string; request_id: string; decision: string; decided_by?: string }
  | { type: "permission.resolved"; seq?: number; conversation_id: string; message_id: string; request_id: string; decision: string }
  | { type: "event_source.proposal.resolved"; seq?: number; conversation_id: string; message_id: string; proposal: import("@nano/product-contracts").ChatEventSourceProposal };

export interface MentionCandidate {
  role?: "personal";
  avatar_variant?: number | null;
  user_id: string;
  agent_id?: string;
  display_name: string;
  initials: string;
  status: "online" | "offline";
}

// ─── Permission request types (auto_mode_gate ask flow) ──────────────────────
//
// Mirrors the PermissionRequest / PermissionOption structures from
// `agent/platform/permissions/broker.py`. The frontend only needs the subset
// that drives the inline permission card UI.

export interface PermissionOption {
  id: string;
  label: string;
  description: string;
}

export interface PermissionRequest {
  request_id: string;
  tool_name: string;
  tool_input: Record<string, unknown>;
  question: string;
  options: PermissionOption[];
  /** "pending" until the user has responded; "resolved" once a decision is recorded. */
  status: "pending" | "submitted" | "resolved";
  decided_by?: string;
  agent_id?: string;
  /** Populated when status === "resolved" (from permission_resolved WS event). */
  decision?: string;
}

/** The Message type extended with the list of embedded permission requests. */
export interface MessagePermissionData {
  permission_requests: PermissionRequest[];
}
