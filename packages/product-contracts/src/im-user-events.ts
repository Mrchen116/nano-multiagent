import {paOperationCard} from './pa-operation.js';
import {eventProposal} from './event-sources.js';
import { z } from 'zod';
import {replyProcessItem} from './chat-codec.js';
import {agentHealthSummarySchema} from './agent-health.js';
import { settingsHttp } from './im-settings-http.js';
import { runtimeModeRiskTierSchema } from './worker-runtimes.js';

const id = z.string().min(1);
const conversation = z.object({conversation_id:id});
const count=z.int().nonnegative();
const preference = conversation.extend({unread_count:count,main_unread_count:count.optional(),unread_thread_count:count.optional(),is_muted:z.boolean(),is_pinned:z.boolean()});
const readCounts=preference.extend({thread_root_message_id:id.optional(),thread_unread_count:count.optional()});
const presence = z.object({node_id:id, status:id});
const stateEvents: Readonly<Record<string,z.ZodType>> = {
  'agent.work.updated':z.object({agent_id:id,revision:z.int().nonnegative(),readiness_changed:z.boolean().optional()}),
  'agent.config.updated':z.object({
    agent_id:id,
    display_name:z.string().optional(),
    profile_version:z.int().optional(),
    operation_id:id,
    status:z.enum(['committed','rejected']),
    changed_keys:z.array(z.string()).optional(),
    main_runtime:z.string().optional(),
    runtime_mode:z.string().nullable().optional(),
    effective_runtime_mode:z.string().nullable().optional(),
    effective_runtime_mode_label:z.string().nullable().optional(),
    effective_runtime_mode_risk:runtimeModeRiskTierSchema.nullable().optional(),
    mode_apply_timing:z.enum(['immediate','next_turn']).optional(),
    error_code:z.string().optional(),
    message:z.string().optional(),
  }),
  'agent.lifecycle.changed':settingsHttp.lifecycle.response,
  'agent.event_source.status_changed':z.object({agent_id:id,source_id:id}),
  'agent.channel.status_changed':z.object({agent_id:id,channel_id:id}),
  'agent.status_changed':presence.extend({
    agent_id:id,
    health:agentHealthSummarySchema.nullish(),
    runtime_unavailable:z.boolean().optional(),
    lifecycle_disabled:z.boolean().optional(),
    lifecycle_stopping:z.boolean().optional(),
  }),
  'node.status_changed':presence,
  'node.capabilities.updated':z.object({node_id:id}),
  'node.update_changed':z.object({node_id:id}),
  'node.update_wait_changed':conversation.extend({message_id:id,update_wait:z.enum(['updating','recovery_required']).nullable()}),
  'conversation.membership_changed':conversation,
  'conversation.hidden':conversation,
  'conversation.unhidden':conversation,
  'conversation.updated':conversation.extend({title:id}),
  'thread.title_updated':conversation.extend({root_message_id:id,title:id,title_source:z.enum(['manual','auto'])}),
  'conversation.execution_cleanup':conversation.extend({execution_cleanup_revision:z.int().nonnegative()}),
  'conversation.preference_updated':preference,
  'conversation.read':z.union([
    readCounts.extend({last_read_message_id:id.nullable()}),
    readCounts.extend({thread_root_message_id:id,thread_unread_count:z.literal(0),last_read_message_id:z.undefined().optional()}),
  ]),
  'message.receipts_changed':conversation,
  'relay.delivery_receipt':conversation.extend({message_id:id,relay_task_id:id,delivery_status:id}),
  'relay.failed':conversation.extend({message_id:id,progress_state:z.literal('failed'),semantic:id,detail:z.string(),reason:id}),
  'contacts.changed':z.strictObject({}),
  'team.join_requests_changed':z.strictObject({pending_count:z.number().int().nonnegative()}),
  'team.settings_changed':z.strictObject({
    name:z.string(),
    welcome_note:z.string().nullable().optional(),
    public_application_enabled:z.boolean(),
    open_join_enabled:z.boolean().optional(),
    open_join_max_members:z.number().int().min(1).nullable().optional(),
    open_join_max_members_ceiling:z.number().int().min(1).nullable().optional(),
  }),
  'user.profile_updated':z.object({user_id:id,display_name:z.string(),avatar_version:z.string().nullable()}),
};

/** Raised when a known canonical event cannot safely enter shared fan-out. */
export class UserStreamRecoveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserStreamRecoveryError";
  }
}

const CHAT_STREAM_EVENT_TYPES = new Set([
  "message.created",
  "message.reconciled",
  "message.delta",
  "message.completed",
  "message.discarded",
  "tool_call.upserted",
  "tool_call.completed",
  "thinking.segment",
  "reply_process.updated",
  "reply_process.upserted",
  "permission.request",
  "permission.resolved",
  "permission.submitted",
  "pa.operation.updated",
  "event_source.proposal.resolved",
  "agent.config.changed"
]);

export const userEventNames: ReadonlySet<string> = new Set([...Object.keys(stateEvents), ...CHAT_STREAM_EVENT_TYPES, 'task_graph.changed']);

export function isCanonicalChatStreamEventType(eventType: string): boolean {
  return CHAT_STREAM_EVENT_TYPES.has(eventType);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isNullableRecord(value: unknown): boolean {
  return value === null || isRecord(value);
}

function isToolCall(value: unknown): boolean {
  return isRecord(value)
    && isText(value.id)
    && isText(value.name)
    && isText(value.status)
    && (value.input === undefined || isRecord(value.input));
}

function isThinkingSegment(value: unknown): boolean {
  return isRecord(value)
    && typeof value.seq === "number"
    && Number.isFinite(value.seq)
    && typeof value.text === "string";
}

const BACKGROUND_RETURN_TYPES = new Set(["subagent", "workflow"]);
const BACKGROUND_RETURN_STATUSES = new Set(["completed", "failed", "stopped", "killed"]);

function isOptionalText(value: unknown): boolean {
  return value === undefined || value === null || typeof value === "string";
}

function isTaskCardRef(value: unknown): boolean {
  return isRecord(value) && isText(value.graph_id) && isText(value.node_id);
}

function isOptionalNonNegativeNumber(value: unknown): boolean {
  return value === undefined
    || value === null
    || (typeof value === "number" && Number.isInteger(value) && value >= 0);
}

function isBackgroundReturn(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return isText(value.task_id)
    && typeof value.task_type === "string"
    && BACKGROUND_RETURN_TYPES.has(value.task_type)
    && typeof value.status === "string"
    && BACKGROUND_RETURN_STATUSES.has(value.status)
    && isText(value.description)
    && isOptionalText(value.agent_id)
    && isOptionalText(value.workflow_run_id)
    && isOptionalText(value.result)
    && isOptionalText(value.error)
    && (value.usage === undefined || value.usage === null || isRecord(value.usage))
    && isOptionalNonNegativeNumber(value.tool_use_count)
    && isOptionalNonNegativeNumber(value.duration_ms)
    && isOptionalText(value.output_file)
    && isOptionalText(value.diagnostics)
    && isOptionalText(value.resume_hint)
    && isOptionalNonNegativeNumber(value.seq);
}

function malformed(eventType: string): never {
  throw new UserStreamRecoveryError(`invalid ${eventType} payload`);
}

/** Validate known shared event shapes before cursor advance and subscriber fan-out. */
export function validateCanonicalUserStreamEvent(
  eventType: string,
  payload: Record<string, unknown>
): void {
  if (Object.hasOwn(stateEvents,eventType)) {
    if (!stateEvents[eventType]!.safeParse(payload).success) malformed(eventType);
    return;
  }
  if (eventType === "task_graph.changed") {
    if (!isOptionalText(payload.graph_id) || !isOptionalText(payload.conversation_id)) {
      malformed(eventType);
    }
    return;
  }
  if (!isCanonicalChatStreamEventType(eventType)) return;
  if (!isText(payload.conversation_id)) malformed(eventType);
  if (eventType === "agent.config.changed") {
    if (
      !isText(payload.id)
      || !isText(payload.agent_id)
      || !isText(payload.before_message_id)
      || !isText(payload.applied_at)
    ) malformed(eventType);
    return;
  }
  if (!isText(payload.message_id)) malformed(eventType);
  switch (eventType) {
    case "message.created":
    case "message.reconciled":
      if (
        !isText(payload.sender_user_id)
        || !isText(payload.sender_type)
        || typeof payload.content !== "string"
        || !Array.isArray(payload.tool_calls)
        || !payload.tool_calls.every(isToolCall)
        || !isNullableRecord(payload.token_usage)
        || !isText(payload.delivery_status)
        || !isText(payload.created_at)
        || (payload.attachments !== undefined && !Array.isArray(payload.attachments))
        || (payload.task_cards !== undefined
          && (!Array.isArray(payload.task_cards) || !payload.task_cards.every(isTaskCardRef)))
        || (payload.thinking !== undefined
          && (!Array.isArray(payload.thinking) || !payload.thinking.every(isThinkingSegment)))
        || (payload.background_returns !== undefined
          && (!Array.isArray(payload.background_returns)
            || !payload.background_returns.every(isBackgroundReturn)))
        || (payload.elapsed_ms !== undefined
          && payload.elapsed_ms !== null
          && (typeof payload.elapsed_ms !== "number" || !Number.isFinite(payload.elapsed_ms)))
        || (payload.kernel_message_id !== undefined
          && payload.kernel_message_id !== null
          && typeof payload.kernel_message_id !== "string")
        || (payload.client_idempotency_key !== undefined
          && !isText(payload.client_idempotency_key))
      ) malformed(eventType);
      if (
        eventType === "message.reconciled"
        && payload.delivery_status !== "completed"
        && payload.delivery_status !== "failed"
      ) malformed(eventType);
      return;
    case "message.delta":
      if (
        typeof payload.delta_text !== "string"
        || (payload.offset !== undefined && (typeof payload.offset !== "number" || !Number.isInteger(payload.offset) || payload.offset < 0))
      ) malformed(eventType);
      return;
    case "message.completed":
      if (
        typeof payload.content !== "string"
        || !isNullableRecord(payload.token_usage)
        || (payload.delivery_status !== undefined
          && payload.delivery_status !== "completed"
          && payload.delivery_status !== "failed")
      ) malformed(eventType);
      return;
    case "message.discarded":
      if (!isText(payload.reason)) malformed(eventType);
      return;
    case "tool_call.upserted":
    case "tool_call.completed":
      if (!isToolCall(payload.tool_call)) malformed(eventType);
      return;
    case "reply_process.updated":
      if (!Array.isArray(payload.reply_process) || !payload.reply_process.every(item=>replyProcessItem.safeParse(item).success)) malformed(eventType);
      return;
    case "reply_process.upserted":
      if (!replyProcessItem.safeParse(payload.item).success) malformed(eventType);
      return;
    case "thinking.segment":
      if (!isThinkingSegment(payload.segment)) malformed(eventType);
      return;
    case "permission.request": {
      const request = payload.permission_request;
      if (
        !isRecord(request)
        || !isText(request.request_id)
        || !isText(request.tool_name)
        || !isRecord(request.tool_input)
        || typeof request.question !== "string"
        || !Array.isArray(request.options)
        || (request.status !== "pending" && request.status !== "submitted" && request.status !== "resolved")
      ) malformed(eventType);
      return;
    }
    case "pa.operation.updated":
      if (!paOperationCard.safeParse(payload.pa_operation).success) malformed(eventType);
      return;
    case "event_source.proposal.resolved":
      if (!eventProposal.safeParse(payload.proposal).success) malformed(eventType);
      return;
    case "permission.submitted":
    case "permission.resolved":
      if (!isText(payload.request_id) || !isText(payload.decision)) malformed(eventType);
  }
}
