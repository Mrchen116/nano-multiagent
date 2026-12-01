import { z } from 'zod';
import {decodeChatStream,decodeAgentPublication} from './chat-codec.js';
import { USER_NOTIFICATION_KINDS, type UserStreamNotificationHint } from './client-parity.js';
import { UserStreamRecoveryError,validateCanonicalUserStreamEvent } from './im-user-events.js';

const text = z.string();
export interface ImGatewayFrame {type:string;payload:Record<string,unknown>}

export const receiptStatus = z.enum(['sent','accepted','completed','failed','read']);
export const nodeChatReceipt = z.union([
  z.looseObject({external_source_message_id:text.min(1),delivery_status:receiptStatus}),
  z.looseObject({relay_task_id:text.min(1),delivery_status:receiptStatus.or(z.literal('skipped'))}),
]);

/** Validate product chat publications using the same business codecs as the IM request handlers. */
export function checkNodeChatOperation(type:string,payload:Record<string,unknown>) {
  if (type === 'agent.message') decodeAgentPublication(payload);
  else if (type === 'node.streaming_delta') decodeChatStream(payload);
  else if (type === 'node.delivery_receipt') nodeChatReceipt.parse(payload);
  else if (type === 'node.register') nodeRegistration.parse(payload);
}

/** The handshake carries additional negotiated capabilities in both directions. */
export const nodeRegistration = z.looseObject({node_id:text, agents:z.array(text)});
const registerAck = z.looseObject({
  message_type:z.literal('node.register'),node_id:text.min(1),gateway_access_token:text.min(1),node_epoch:z.int().nonnegative(),
  relay_request_ids:z.literal(1),work_sync_http:z.literal(1),agent_lifecycle_v1:z.literal(1),
});
export const nodeRegistrationAck = {
  // A legacy IM can omit negotiated fields. The client still reports its dedicated upgrade-required state.
  received:registerAck.partial(), provided:registerAck,
};

/** The gateway listener historically accepts an omitted payload as an empty object. */
export function nodeToImFrame(value:unknown):ImGatewayFrame {
  if (!value || typeof value !== 'object' || !('type' in value)) throw new TypeError('invalid_message');
  const payload = ('payload' in value ? value.payload : undefined) ?? {};
  return imToNodeFrame({type:value.type,payload});
}

/** Validate the outer frame without copying its open command-specific payload. */
export function imToNodeFrame(value:unknown):ImGatewayFrame {
  if (!value || typeof value !== 'object' || !('type' in value) || typeof value.type !== 'string'
      || !('payload' in value) || !value.payload || typeof value.payload !== 'object' || Array.isArray(value.payload)) throw new TypeError('invalid_message');
  return {type:value.type,payload:value.payload as Record<string,unknown>};
}

const hint = z.looseObject({
  eligible:z.boolean(),dedupe_key:text,is_muted:z.boolean(),mentions_viewer:z.boolean(),target_route:text,
  replayed:z.literal(true).optional(),kind:z.enum(USER_NOTIFICATION_KINDS).optional(),
  conversation_id:text.optional(),conversation_type:z.enum(['direct','group']).optional(),conversation_title:text.optional(),
  conversation_unread:z.number().optional(),thread_root_message_id:text.optional(),agent_id:text.optional(),sender_name:text.optional(),
  preview_text:text.optional(),has_interactive_card:z.boolean().optional(),attachment_name:text.optional(),tool_name:text.optional(),
}) satisfies z.ZodType<UserStreamNotificationHint>;

export function userResume(after_event_id:number) { return {op:'resume' as const,after_event_id}; }
export const userPing = {op:'ping'} as const;
export const userPong = {op:'pong'} as const;
export const userResync = {
  schema:z.object({op:z.literal('resync_required'),reason:text.optional()}),
  frame(reason:'gap_too_large'|'replay_window_expired'|'invalid_event') { return {op:'resync_required' as const,reason}; },
};

/** Apply the existing zero-cursor fallback and leave unrelated control ops unhandled. */
export function userControl(value:unknown) {
  if (!value || typeof value !== 'object') throw new TypeError('invalid user stream control');
  if (!('op' in value)) return;
  if (value.op === userPing.op) return userPing;
  if (value.op === 'resume') {
    const cursor = 'after_event_id' in value ? value.after_event_id : undefined;
    return userResume(typeof cursor === 'number' && Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : 0);
  }
}

/** Read the IM event projection used by browser fan-out, preserving unknown product events. */
export function userEventFrame(frame:Record<string,unknown>) {
  if (frame.op !== 'event' || typeof frame.event_type !== 'string' || !frame.event_type ||
      !frame.data || typeof frame.data !== 'object' || Array.isArray(frame.data)) return null;
  const payload = frame.data as Record<string,unknown>;
  validateCanonicalUserStreamEvent(frame.event_type,payload);
  const rawId = typeof frame.event_id === 'number' ? frame.event_id : payload.event_id;
  const eventId = typeof rawId === 'number' && Number.isFinite(rawId) && rawId > 0 ? rawId : undefined;
  const parsed = frame.notification_hint == null ? undefined : hint.safeParse(frame.notification_hint);
  if (parsed && !parsed.success) throw new UserStreamRecoveryError('Invalid notification hint for '+frame.event_type);
  const notificationHint = parsed?.data;
  return {eventType:frame.event_type,payload,...(eventId===undefined?{}:{eventId}),...(notificationHint?{notificationHint}:{})};
}
