import { z } from 'zod';
import type { AgentPublication, ChatAttachment, ChatPermission, ChatProcessItem, ChatStreamFact, ChatToolCall } from './chat.js';
import { isExternalCliWorkerRuntime, isWorkerRuntime } from './worker-runtimes.js';
import { validateTaskCards, type TaskCardRef } from './task-graphs.js';

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('chat field must be an object');
  return value as Record<string, unknown>;
}
function fields(value: Record<string, unknown>, names: string[], type: 'string' | 'number' | 'boolean', nullable = false): void {
  for (const key of names) {
    const v = value[key];
    if (v === undefined || nullable && v === null) continue;
    if (typeof v !== type || type === 'number' && !Number.isFinite(v)) throw new Error(`invalid chat ${key}`);
  }
}
function required(value: Record<string, unknown>, key: string): void {
  if (typeof value[key] !== 'string' || !value[key]) throw new Error(`chat ${key} required`);
}
/** Validate attachment fields at transport entry without copying or normalizing extensions. */
export function chatAttachments(value: unknown): ChatAttachment[] {
  if (!Array.isArray(value)) throw new Error('invalid chat attachments');
  for (const item of value) { const row = object(item); required(row, 'url'); fields(row, ['content_type', 'file_name', 'local_path'], 'string'); }
  return value as ChatAttachment[];
}
/** Validate top-level task_cards references at transport entry. */
export function chatTaskCards(value: TaskCardRef[]): TaskCardRef[];
export function chatTaskCards(value: unknown): TaskCardRef[] | undefined;
export function chatTaskCards(value: unknown): TaskCardRef[] | undefined {
  if (value === undefined) return undefined;
  return validateTaskCards(value);
}
function tool(value: unknown): ChatToolCall {
  const row = object(value); required(row, 'id'); fields(row, ['name', 'status', 'approval', 'reason'], 'string'); fields(row, ['seq'], 'number');
  return row as unknown as ChatToolCall;
}
function permission(value: unknown): ChatPermission {
  const row = object(value); fields(row, ['request_id', 'call_id', 'tool_name', 'status', 'decision', 'decided_by', 'agent_id', 'node_id', 'run_id'], 'string');
  fields(row, ['node_epoch'], 'number'); fields(row, ['lifecycle_revision'], 'number', true);
  if (row.options !== undefined) {
    if (!Array.isArray(row.options)) throw new Error('invalid chat permission options');
    for (const option of row.options) { const entry = object(option); required(entry, 'id'); fields(entry, ['label', 'description'], 'string'); }
  }
  return row as ChatPermission;
}
const processSources=z.array(z.object({message_id:z.string(),sender:z.string(),timestamp:z.string()}));
const processStatus=z.enum(['running','completed','failed','stopped']).nullish();
const processIdentity=z.object({item_id:z.string().min(1),run_id:z.string().min(1),seq:z.number().optional(),status:processStatus});
export const replyProcessItem=z.discriminatedUnion('kind',[
  processIdentity.extend({kind:z.literal('draft'),text:z.string(),source:z.string().nullish(),draft_id:z.string().nullish(),tool_call_id:z.string().nullish()}),
  processIdentity.extend({kind:z.literal('revalidation'),predecessor_message_id:z.string().nullish(),status:processStatus,
    source_messages:processSources}),
  processIdentity.extend({kind:z.literal('segment_handoff'),successor_message_id:z.string().min(1)}),
]);
function process(value:unknown):ChatProcessItem {
  const result=replyProcessItem.safeParse(value);
  if (!result.success) throw new Error('invalid chat reply_process item');
  return value as ChatProcessItem;
}
/** Decode stable fields before persistence/idempotency. Return the original wire object.
 * Args:
 *   value: Untrusted WS payload or persisted external outbox frame.
 * Returns:
 *   A kind-associated fact, preserving omitted fields, extension data and property order.
 * Throws:
 *   Error: The kind or a field consumed by that kind is malformed.
 */
export function decodeChatStream(value: unknown): ChatStreamFact {
  const row = object(value);
  fields(row, ['node_id', 'run_id', 'session_id', 'agent_id', 'request_id'], 'string'); fields(row, ['lifecycle_revision'], 'number', true);
  if (row.kind === 'turn_start') {
    required(row, 'agent_id'); fields(row, ['source_message_id', 'agent_user_id', 'conversation_id', 'to_user_id', 'shadow_message_id', 'idempotency_key', 'external_reply', 'thread_root_message_id'], 'string');
    if (!row.conversation_id && !row.to_user_id) throw new Error('chat target required');
    if (row.background_returns !== undefined && !Array.isArray(row.background_returns)) throw new Error('invalid chat background_returns');
    if (row.reply_process_transition !== undefined) {
      const transition = object(row.reply_process_transition); fields(transition, ['predecessor_message_id'], 'string', true); required(transition,'run_id'); fields(transition, ['include_handoff'], 'boolean');
      if (transition.source_messages !== undefined && !processSources.safeParse(transition.source_messages).success) throw new Error('invalid chat source_messages');
    }
  } else if (row.kind === 'worker_permission_request') {
    for (const key of ['agent_id', 'session_id', 'run_id']) required(row, key);
    if (!Number.isSafeInteger(row.expires_at)) throw new Error('invalid chat expires_at');
    const worker = object(row.worker);
    for (const key of ['workerId', 'label']) required(worker, key);
    fields(worker, ['runtime_display_name'], 'string');
    fields(worker, ['isMainAgent'], 'boolean');
    const validRuntime = worker.isMainAgent === true
      ? isWorkerRuntime(worker.runtime)
      : isExternalCliWorkerRuntime(worker.runtime);
    if (!validRuntime) throw new Error('invalid chat worker runtime');
    const request = object(row.permission_request);
    for (const key of ['request_id', 'call_id', 'tool_name', 'question']) required(request, key);
    object(request.tool_input);
  } else if (row.kind !== 'run_terminal_reconcile') {
    required(row, 'message_id'); fields(row, ['delivery_status'], 'string');
    switch (row.kind) {
      case 'message_delta': fields(row, ['delta_text', 'idempotency_key'], 'string'); break;
      case 'message_completed':
        if(row.execution_outcome!==undefined&&!['completed','failed','cancelled'].includes(String(row.execution_outcome)))throw new Error('invalid execution outcome');
        if(row.execution_error!==undefined&&!['network','auth','limit','other'].includes(String(row.execution_error)))throw new Error('invalid execution error');
        fields(row, ['final_content', 'idempotency_key', 'resolved_model'], 'string'); fields(row, ['kernel_message_id','external_reply'], 'string', true); fields(row, ['elapsed_ms'], 'number', true);
        if (row.attachments != null) chatAttachments(row.attachments);
        if (row.token_usage != null) fields(object(row.token_usage),['context_used','context_window','output','total','cache_read_tokens','cache_total_input_tokens'],'number');
        if (row.delivery_status !== undefined && !['completed', 'failed'].includes(String(row.delivery_status))) throw new Error('invalid delivery status');
        break;
      case 'message_discarded': fields(row, ['reason'], 'string'); break;
      case 'thinking_segment': fields(row, ['text'], 'string'); fields(row, ['process_seq'], 'number'); break;
      case 'tool_call_upserted': case 'tool_call_completed': tool(row.tool_call); fields(row, ['process_seq'], 'number'); break;
      case 'permission_request': case 'permission_resolved': {
        permission(row); const item = row.permission_request === undefined ? row : permission(row.permission_request);
        if (!item.request_id && !row.request_id) throw new Error('chat request_id required');
        if (row.kind === 'permission_request') required(row, 'run_id');
        break;
      }
      case 'reply_process': process(row.item); break;
      case 'run_heartbeat': fields(row, ['source'], 'string'); break;
      default: throw new Error('unsupported streaming kind');
    }
  }
  return row as unknown as ChatStreamFact;
}
/** Check the Agent publication envelope; interactive schema remains owned by its existing decoder. */
export function decodeAgentPublication(value: unknown): AgentPublication {
  const row = object(value); required(row, 'from_session_id'); required(row, 'to');
  if (typeof row.text !== 'string') throw new Error('invalid_agent_message');
  fields(row, ['node_id','reply_to_message_id','in_thread_of'], 'string'); fields(row, ['lifecycle_revision'], 'number', true);
  fields(row, ['internal_shadow_only'], 'boolean');
  if (row.attachments != null) chatAttachments(row.attachments);
  if (row.task_cards != null) chatTaskCards(row.task_cards);
  if (row.background_returns != null && !Array.isArray(row.background_returns)) throw new Error('invalid chat background_returns');
  if (!row.text.trim() && row.interactive === undefined && !(row.attachments as unknown[] | undefined)?.length && !(row.background_returns as unknown[] | undefined)?.length && !(row.task_cards as unknown[] | undefined)?.length) throw new Error('invalid_agent_message');
  if (row.reply_draft !== undefined) throw new Error('reply_draft is retired; use ComposeMessage');
  return row as unknown as AgentPublication;
}
