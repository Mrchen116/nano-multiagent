import type { ChatResult, HttpPermission } from '@nano/product-contracts/im-chat-http';

// New chat data contracts (M4 rewrite).
//
// These types model the wire shape returned by the IM HTTP API + the WS event
// payloads emitted by `IM.api.ws.event_types`. They are intentionally narrow:
// only fields the chat UI actually consumes are declared, so the compiler
// catches drift if the backend renames a field we depend on.

import type {
  AgentFailureCategory,
  AgentHealthSummary,
  AttachmentAnnotationAnchor,
  AttachmentAnnotationBatchItem,
  AttachmentAnnotationBatchItemInput,
  AttachmentAnnotationInput,
  AttachmentAnnotationRef,
  ChatProcessSummary as WireProcessSummary,
  ChatUsage,
  MessageSticker,
} from "@nano/product-contracts";

export type {
  AgentFailureCategory,
  AgentHealthSummary,
  AttachmentAnnotationAnchor,
  AttachmentAnnotationBatchItem,
  AttachmentAnnotationBatchItemInput,
  AttachmentAnnotationInput,
  AttachmentAnnotationRef,
  MessageSticker,
};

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

export type ToolCallStatus = "running" | "completed" | "failed";

/** The actor's user_id is the stable IM participant UUID, distinct from an Agent's id. */
export type Actor = ChatResult<'createMessage'>['sender'];
export type Attachment = ChatResult<'createMessage'>['attachments'][number];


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
export type ToolApproval =
  | "user_allow"
  | "user_deny"
  | "approval_timed_out"
  | "approval_cancelled"
  | "approval_unavailable";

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
  input?: unknown;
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
export type ReplyProcessItem = NonNullable<ChatResult<'createMessage'>['reply_process']>[number];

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

export type SystemNotice = NonNullable<ChatResult<"createMessage">["system_notice"]>;

import type { MessageInteractive, InteractionSnapshot } from "./interactive/types";

export interface ReplyReference {message_id:string;sender:Actor;content:string;quoted_text?:string;attachments:Attachment[];sticker?:MessageSticker|null}

export type MessageThreadSummary = NonNullable<ChatResult<'createMessage'>['thread']>;

export type { UnreadThreadSummary } from '@nano/product-contracts';

/** HTTP projections keep historical optional process fields and legacy messages without a fork anchor. */
export type Message = ChatResult<'createMessage'>;
/** Configuration boundaries remain outside messages so they cannot be mistaken for model context. */
export type TimelineItem = ChatResult<'listMessages'>['items'][number];
export type Conversation = ChatResult<'getConversation'>;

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
  | { type: "message.created"; client_idempotency_key?: string; reply_to?: ReplyReference; attachment_annotation?: AttachmentAnnotationRef; attachment_annotations?: AttachmentAnnotationBatchItem[]; thread_root_message_id?: string; interactive?: MessageInteractive; interaction_reply?: InteractionSnapshot; seq?: number; conversation_id: string; message_id: string; sender_user_id: string; sender_type: string; sender?: Actor | null; sender_display_name?: string | null; content: string; sticker?: MessageSticker | null; attachments?: Attachment[]; task_cards?: TaskCardRef[]; tool_calls: ToolCall[]; thinking?: ThinkingSegment[]; background_returns?: BackgroundReturn[]; reply_process?: ReplyProcessItem[]; token_usage: TokenUsage | null; delivery_status: DeliveryStatus; created_at: string; pa_operation?: Message["pa_operation"]; event_source_proposals?: import("@nano/product-contracts").ChatEventSourceProposal[]; event_source_service_card?: import("@nano/product-contracts").ChatEventSourceServiceCard | null; credential_requests?: import("@nano/product-contracts").ChatCredentialRequest[]; system_notice?: SystemNotice | null; pa_agent_id?: string; delegation?: PersonalDelegation | null }
  | { type: "message.reconciled"; client_idempotency_key?: string; thread_root_message_id?: string; reply_to?: ReplyReference; attachment_annotation?: AttachmentAnnotationRef; attachment_annotations?: AttachmentAnnotationBatchItem[]; interactive?: MessageInteractive; interaction_reply?: InteractionSnapshot; seq?: number; conversation_id: string; message_id: string; sender_user_id: string; sender_type: string; sender?: Actor | null; sender_display_name?: string | null; content: string; sticker?: MessageSticker | null; attachments: Attachment[]; task_cards?: TaskCardRef[]; tool_calls: ToolCall[]; thinking: ThinkingSegment[]; background_returns?: BackgroundReturn[]; reply_process?: ReplyProcessItem[]; token_usage: TokenUsage | null; delivery_status: Extract<DeliveryStatus, "completed" | "failed">; created_at: string; elapsed_ms: number | null; kernel_message_id: string | null; permission_requests?: PermissionRequest[]; pa_operation?: Message["pa_operation"]; event_source_proposals?: import("@nano/product-contracts").ChatEventSourceProposal[]; event_source_service_card?: import("@nano/product-contracts").ChatEventSourceServiceCard | null; credential_requests?: import("@nano/product-contracts").ChatCredentialRequest[]; system_notice?: SystemNotice | null; pa_agent_id?: string; delegation?: PersonalDelegation | null }
  | { type: "message.delta"; seq?: number; conversation_id: string; message_id: string; delta_text: string; offset?: number }
  | { type: "message.completed"; seq?: number; conversation_id: string; message_id: string; content: string; task_cards?: TaskCardRef[]; permission_requests?: PermissionRequest[]; pa_operation?: Message["pa_operation"]; event_source_proposals?: import("@nano/product-contracts").ChatEventSourceProposal[]; event_source_service_card?: import("@nano/product-contracts").ChatEventSourceServiceCard | null; credential_requests?: import("@nano/product-contracts").ChatCredentialRequest[]; token_usage: TokenUsage | null; delivery_status?: Extract<DeliveryStatus, "completed" | "failed">; elapsed_ms?: number | null; kernel_message_id?: string | null }
  | { type: "message.discarded"; seq?: number; conversation_id: string; message_id: string; reason: string }
  | { type: "tool_call.upserted"; seq?: number; conversation_id: string; message_id: string; tool_call: ToolCall }
  | { type: "tool_call.completed"; seq?: number; conversation_id: string; message_id: string; tool_call: ToolCall }
  // feat-439-M2: 一段思考过程项到达当前气泡（过程时间线）。
  | { type: "reply_process.updated"; seq?: number; conversation_id: string; message_id: string; reply_process: ReplyProcessItem[] }
  | { type: "reply_process.upserted"; conversation_id: string; message_id: string; item: ReplyProcessItem }
  | { type: "thinking.segment"; seq?: number; conversation_id: string; message_id: string; segment: ThinkingSegment }
  // bugfix-367 (updated from feat-333-M3/R1): permission ask flow. Backend emits
  // these when auto_mode_gate triggers an `ask` decision; the frontend reducer
  // appends `permission_request` to `message.permission_requests`(按 request_id
  // dedup);`permission.resolved` 按 request_id 在 list 中定位、就地改 status。
  // 每次 WS event 仍只承载一条,载荷形状不变。
  | { type: "permission.request"; seq?: number; conversation_id: string; message_id: string; permission_request: PermissionRequest }
  | { type: "permission.submitted"; seq?: number; conversation_id: string; message_id: string; request_id: string; decision: string; decided_by?: string; decision_reason?: string | null }
  | { type: "permission.resolved"; seq?: number; conversation_id: string; message_id: string; request_id: string; decision: string; decision_reason?: string | null; permission_request?: PermissionRequest }
  | { type: "pa.operation.updated"; seq?: number; conversation_id: string; message_id: string; pa_operation: NonNullable<Message["pa_operation"]> }
  | { type: "event_source.proposal.resolved"; seq?: number; conversation_id: string; message_id: string; proposal: import("@nano/product-contracts").ChatEventSourceProposal }
  | { type: "event_source.service_card.updated"; seq?: number; conversation_id: string; message_id: string; service_card: import("@nano/product-contracts").ChatEventSourceServiceCard };

export interface MentionCandidate {
  role?: "personal";
  avatar_variant?: number | null;
  user_id: string;
  agent_id?: string;
  display_name: string;
  username?: string | null;
  subtitle?: string | null;
  initials: string;
  status: "online" | "offline" | "degraded";
  displayStatus?: import("@nano/product-contracts/agent-health").AgentDisplayStatus;
}

// ─── Permission request types (auto_mode_gate ask flow) ──────────────────────
//
// Mirrors the PermissionRequest / PermissionOption structures from
// `agent/platform/permissions/broker.py`. The frontend only needs the subset
// that drives the inline permission card UI.

export type PermissionOption = NonNullable<HttpPermission['options']>[number];

export type PermissionRequest = HttpPermission;

/** The Message type extended with the list of embedded permission requests. */
export interface MessagePermissionData {
  permission_requests: PermissionRequest[];
}
