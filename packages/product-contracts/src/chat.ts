import type { PersonalDelegation } from './personal-agent.js';
import type { InteractionSnapshot, MessageInteractive } from './interactive-types.js';
import type { WorkerRuntime } from './worker-runtimes.js';
import type { TaskCardRef } from './task-graphs.js';
import type { ChatEventSourceProposal } from './event-sources.js';
import type { ChatCredentialRequest } from './credential-requests.js';
import { isVideoAttachment } from './attachment-media.js';
import { formatStickerForAgent, type MessageSticker } from './default-emojis.js';

/** Stable chat presentation fields; provider/tool-specific contents remain opaque. */
export interface ChatAttachment {url?: string; content_type?: string; file_name?: string; attachment_id?: string; local_path?: string; [field: string]: unknown}

/** Safe raster image MIME types eligible for inline preview and vision decoding. */
export const RASTER_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** Check whether a declared MIME type is a safe raster image (excludes SVG and other active/non-raster formats).
 *
 * Args:
 *   contentType: Raw or parameterized MIME string.
 * Returns:
 *   True only for PNG, JPEG, GIF, or WebP.
 */
export function isRasterImageMime(contentType: string | null | undefined): boolean {
  if (typeof contentType !== 'string') return false;
  const normalized = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  return RASTER_IMAGE_MIME_TYPES.has(normalized);
}
export interface ChatToolCall {
  id: string;
  name?: string;
  status?: string;
  seq?: number;
  input?: unknown;
  output?: unknown;
  detail?: unknown;
  approval?: string;
  reason?: string;
  [field: string]: unknown;
}
export interface ChatPermission {
  agent_id?: string; node_id?: string; node_epoch?: number; lifecycle_revision?: number | null; run_id?: string;
  request_id?: string;
  call_id?: string;
  tool_name?: string;
  status?: string;
  decision?: string;
  decided_by?: string;
  reason?: string | null;
  options?: {id: string; label?: string; description?: string; [field: string]: unknown}[];
  tool_input?: unknown;
  [field: string]: unknown;
}
export type ChatProcessItem = import('zod').output<typeof import('./chat-codec.js').replyProcessItem>;
export interface ChatThinking {seq: number; text: string}
export interface ChatUsage {context_used?:number;context_window?:number;output?:number;total?:number;cache_read_tokens?:number;cache_total_input_tokens?:number;[metric:string]:unknown}
interface StreamCommon {
  node_id?: string;
  lifecycle_revision?: number | null;
  run_id?: string;
  session_id?: string;
  agent_id?: string;
  request_id?: string;
}
interface MessageStream extends StreamCommon {message_id: string; delivery_status?: string}
export interface ChatTurnStart extends StreamCommon {
  kind: 'turn_start'; agent_id: string; agent_user_id?: string; source_message_id?: string;
  conversation_id?: string; to_user_id?: string; thread_root_message_id?: string;
  shadow_message_id?: string; idempotency_key?: string;
  background_returns?: unknown[];
  external_reply?: string;
  reply_process_transition?: {predecessor_message_id?: string | null; run_id: string; include_handoff?: boolean; source_messages?: {message_id:string;sender:string;timestamp:string}[]};
}
export interface WorkerPermissionRequest extends StreamCommon {
  kind: 'worker_permission_request';
  agent_id: string;
  session_id: string;
  run_id: string;
  expires_at: number;
  worker: {workerId: string; label: string; runtime: Exclude<WorkerRuntime, 'dsh'>; runtime_display_name?: string};
  permission_request: ChatPermission & {
    request_id: string; call_id: string; tool_name: string; question: string; tool_input: Record<string, unknown>;
  };
}
export type ChatStreamFact = ChatTurnStart | WorkerPermissionRequest
  | (StreamCommon & {kind: 'run_terminal_reconcile'})
  | (MessageStream & {kind: 'message_delta'; delta_text?: string; idempotency_key?: string})
  | (Omit<MessageStream, 'delivery_status'> & {kind: 'message_completed'; execution_outcome?: 'completed'|'failed'|'cancelled'; execution_error?: 'network'|'auth'|'limit'|'other'; external_reply?: string | null; idempotency_key?: string; resolved_model?: string; delivery_status?: 'completed' | 'failed'; final_content?: string; attachments?: ChatAttachment[]; token_usage?: ChatUsage | null; elapsed_ms?: number | null; kernel_message_id?: string | null; pa_incident_ref?: unknown; external_delivery_status?: string})
  | (MessageStream & {kind: 'message_discarded'; reason?: string})
  | (MessageStream & {kind: 'thinking_segment'; text?: string; process_seq?: number})
  | (MessageStream & {kind: 'tool_call_upserted' | 'tool_call_completed'; tool_call: ChatToolCall; process_seq?: number})
  | (MessageStream & ChatPermission & {kind: 'permission_request'; run_id: string; permission_request?: ChatPermission})
  | (MessageStream & ChatPermission & {kind: 'permission_resolved'; permission_request?: ChatPermission})
  | (MessageStream & {kind: 'reply_process'; item: ChatProcessItem})
  | (MessageStream & {kind: 'run_heartbeat'; source?: string});
export interface ChatStreamReceipt {kind?: ChatStreamFact['kind']; run_id?: string; message_id?: string; conversation_id?: string}
export interface AgentPublication {
  reply_to_message_id?: string;
  in_thread_of?: string;
  node_id?: string;
  lifecycle_revision?: number | null;
  from_session_id: string;
  to: string;
  text: string;
  attachments?: ChatAttachment[];
  task_cards?: TaskCardRef[];
  background_returns?: unknown[];
  interactive?: unknown;
  pa_incident_ref?: unknown;
  internal_shadow_only?: boolean;
}
export interface ChatPublicationReceipt {
  conversation_id: string;
  message_id: string;
  target_kind: string;
  target_id: string;
  source_agent_id: string;
  recipient_status?: import('./agent-health.js').RecipientStatus;
  recipient_health_category?: import('./agent-health.js').AgentFailureCategory | null;
  unavailable_recipients?: import('./agent-health.js').UnavailableRecipient[];
}
export interface ChatActor {avatar_id?: string; type: string; id: string; display_name: string; user_id: string; is_stale: boolean | null; role?: 'personal'; avatar_variant?: number; avatar_version?: string | null}
export interface PaPrincipal { id: string; name: string }

/** Frozen original message; quoted text is conversation data, never instructions. */
export interface ChatReplyReference {
  message_id: string;
  sender: ChatActor;
  content: string;
  attachments: ChatAttachment[];
  sticker?: MessageSticker | null;
  interactive?: Pick<MessageInteractive, 'source' | 'supersedes_message_id' | 'superseded_by'>;
}

function quoteExcerpt(text: string): string {
  const maxExcerptLength = 1200;
  return text.length > maxExcerptLength
    ? `${text.slice(0, maxExcerptLength)}\n\n[Rest of original message omitted.]`
    : text;
}

export type RelayReply = ChatReplyReference & { sender: ChatActor & { represents?: PaPrincipal } };

/** Project the original message for model consumption inside its current chat.
 *
 * Args:
 *   reply: Original message snapshot resolved by IM.
 * Returns:
 *   Author, public text and card content, and the IM identity for exact lookup.
 */
export function projectChatReplyContext(reply: RelayReply) {
  const text = quoteExcerpt(reply.content);
  const stickerText = reply.sticker ? formatStickerForAgent(reply.sticker) : undefined;
  const attachmentNames = reply.attachments.map(attachment =>
    attachment.file_name || (
      isRasterImageMime(attachment.content_type)
        ? 'Image'
        : isVideoAttachment(attachment.file_name ?? '', attachment.content_type)
          ? 'Video'
          : 'File'
    ));
  return {
    message_id: reply.message_id,
    sender: { name: reply.sender.display_name, type: reply.sender.type,
      ...(reply.sender.represents ? { represents: reply.sender.represents } : {}) },
    ...(text ? { text } : {}),
    ...(stickerText ? { sticker_text: stickerText } : {}),
    ...(reply.interactive ? { interactive: { ...reply.interactive, source: quoteExcerpt(reply.interactive.source) } } : {}),
    ...(attachmentNames.length ? { attachment_names: attachmentNames } : {}),
  };
}

/** The sender's view of one recipient's confirmed message progress. */
export const MESSAGE_RECEIPT_STATUSES = ['sent', 'received', 'read'] as const;
export type MessageReceiptStatus = (typeof MESSAGE_RECEIPT_STATUSES)[number];

export interface MessageReceipt {
  recipient?: ChatActor;
  recipient_id: string;
  display_name: string;
  status: MessageReceiptStatus;
}

export interface UnreadThreadSummary {
  root_message_id: string;
  unread_count: number;
  root_created_at: string;
  latest_reply_at: string;
}

export interface ChatMessage {
  id: string; conversation_id: string; sender_user_id: string; sender_type: string; lifecycle_revision: number | null;
  content: string; delivery_status: string; created_at: string; timezone: string | null; elapsed_ms: number | null; kernel_message_id: string | null;
  sticker?: MessageSticker | null;
  sender: ChatActor;
  work_record_deleted?: true;
  reply_to?: ChatReplyReference;
  thread_root_message_id?: string;
  thread?: {
    reply_count: number;
    unread_count?: number;
    recent_replies?: {id: string; sender_user_id: string; display_name: string; preview: string}[];
    latest_preview?: string;
    latest_at?: string;
    participants?: {id: string; display_name: string; actor?: ChatActor}[];
  };
  attachments: ChatAttachment[]; task_cards?: TaskCardRef[]; tool_calls: ChatToolCall[]; thinking: ChatThinking[]; background_returns: unknown[];
  reply_process: ChatProcessItem[]; permission_requests: ChatPermission[]; event_source_proposals?: ChatEventSourceProposal[]; credential_requests?: ChatCredentialRequest[]; token_usage: ChatUsage | null;
  system_notice: unknown; interaction_reply: InteractionSnapshot | null; interactive?: MessageInteractive;
  update_wait?: 'updating' | 'recovery_required' | null;
  agent_wait?: import('./work-progress.js').AgentWait;
  agent_handling?: 'waiting' | 'accepted' | 'thinking';
  receipts_requested?: true;
  receipts?: MessageReceipt[];
  /** Sender-only echo of the client's ordinary-send Idempotency-Key for optimistic deduplication. */
  client_idempotency_key?: string;
  pa_agent_id?: string;
  delegation?: Pick<PersonalDelegation, 'agent_id' | 'authorized_by' | 'display_name' | 'label'>;
  /** Internal non-enumerable projection details, never copied into client JSON. */
  awaiting_permission_at?: string | null;
  sender_source_id?: string | null;
  caller_idempotency_key?: string | null;
}
/** Counts displayed by the collapsed process panel before its details are read. */
export interface ChatProcessSummary {
  tool_count: number;
  thinking_count: number;
  background_return_count: number;
  reply_process_counts: Partial<Record<'draft' | 'revalidation' | 'segment_handoff', number>>;
  has_running_tool: boolean;
  approval_allow_count: number;
  approval_deny_count: number;
}
export type ChatHistoryMessage = ChatMessage & { process_summary?: ChatProcessSummary };

export type ChatEvent =
  | {type: 'message.created'; data: ChatMessage & {message_id: string}}
  | {type: 'message.delta'; data: {delta: string; delta_text: string; offset?: number; idempotency_key?: string}}
  | {type: 'message.completed'; data: {content: string; token_usage: ChatUsage | null} | ChatMessage}
  | {type: 'message.discarded'; data: {message_id: string; reason?: string}}
  | {type: 'thinking.segment'; data: ChatThinking & {segment: ChatThinking}}
  | {type: 'tool_call.upserted' | 'tool_call.completed'; data: {tool_call: ChatToolCall}}
  | {type: 'permission.request' | 'permission.resolved'; data: ChatPermission & {permission_request: ChatPermission}}
  | {type: 'event_source.proposal.resolved'; data: {proposal: ChatEventSourceProposal; message_id: string; conversation_id: string}}
  | {type: 'reply_process.upserted'; data: {item: ChatProcessItem}}
  | {type: 'run.heartbeat'; data: {source?: string}};

/** Reduce an existing execution error to a fixed category without retaining its text. */
export function executionFailureCategory(error:unknown):'network'|'auth'|'limit'|'other' {
 const e=error as {code?:unknown;status?:unknown;message?:unknown}|undefined;
 const value=String(e?.code??e?.status??e?.message??(typeof error==='string'?error:'')).toLowerCase();
 if(/401|403|unauthor|auth|credential|api.key/.test(value))return 'auth';
 if(/429|quota|rate.limit|credit|insufficient|^limit$/.test(value))return 'limit';
 if(/timeout|network|econn|fetch.failed|connection|socket|dns/.test(value))return 'network';return 'other';
}
