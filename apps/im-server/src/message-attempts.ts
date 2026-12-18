import { chatRoute } from './chat-http.js';
import { sortedJsonAscii } from '@nano/product-contracts/serialization';
import type { FastifyInstance } from 'fastify';

import type { MessageInput } from './message-input.js';
import type { MessageRecord } from './message-records.js';
import { attachHumanAvatars } from './human-avatar-projection.js';
import { fail, one, params, type ImContext, type Row } from './context.js';

/** Freeze the normalized ordinary-send payload independently of transient delivery state.
 *
 * Only fields that decide the message content belong here. Private background is derived
 * by the centre and frozen with the message, so a client edit that cannot change the
 * message must not turn a retry into a conflict.
 *
 * Args:
 *   input: Request after content and attachment references have been normalized.
 * Returns:
 *   Canonical JSON used by the message creation transaction and retry comparison.
 */
export function messageAttemptPayload(input: Pick<MessageInput,'content'|'sticker'|'attachments'|'task_cards'|'reply_to_message_id'|'reply_quoted_text'|'attachment_annotation'|'attachment_annotations'|'thread_root_message_id'|'in_thread_of'>): string {
  const thread = input.thread_root_message_id ?? input.in_thread_of;
  const quoted = typeof input.reply_quoted_text === 'string' && input.reply_quoted_text.trim() ? input.reply_quoted_text.trim() : undefined;
  return sortedJsonAscii({
    ...(input.reply_to_message_id !== undefined ? {reply_to_message_id:input.reply_to_message_id} : {}),
    ...(quoted !== undefined ? {reply_quoted_text:quoted} : {}),
    ...(input.attachment_annotation !== undefined ? {attachment_annotation:input.attachment_annotation} : {}),
    ...(input.attachment_annotations !== undefined ? {attachment_annotations:input.attachment_annotations} : {}),
    ...(thread !== undefined ? {thread_root_message_id:thread} : {}),
    ...(input.sticker ? {sticker:{pack_id:input.sticker.pack_id,sticker_id:input.sticker.sticker_id}} : {}),
    ...(input.task_cards?.length ? {task_cards:input.task_cards} : {}),
    content:input.content ?? '', attachments:input.attachments ?? [],
  });
}

/** Reduce a stored payload to the content-deciding fields, whatever else it froze.
 *
 * Rows written before the background rule contains `interaction_contexts`; comparing the
 * subset keeps retries started across that deploy matching instead of failing with 409.
 */
function contentFields(payload: string): string {
  const parsed = JSON.parse(payload) as Row;
  return messageAttemptPayload({
    ...(parsed.reply_to_message_id !== undefined ? {reply_to_message_id:parsed.reply_to_message_id} : {}),
    ...(parsed.reply_quoted_text !== undefined ? {reply_quoted_text:parsed.reply_quoted_text} : {}),
    ...(parsed.attachment_annotation !== undefined ? {attachment_annotation:parsed.attachment_annotation} : {}),
    ...(parsed.attachment_annotations !== undefined ? {attachment_annotations:parsed.attachment_annotations} : {}),
    ...(parsed.thread_root_message_id !== undefined ? {thread_root_message_id:String(parsed.thread_root_message_id)} : {}),
    ...(parsed.sticker ? {sticker:parsed.sticker} : {}),
    ...(parsed.task_cards?.length ? {task_cards:parsed.task_cards} : {}),
    content:parsed.content ?? '', attachments:parsed.attachments ?? [],
  });
}

/** Reject key reuse by another sender or with different immutable message data.
 *
 * Args:
 *   existing: Full persisted message row, including caller_payload_json.
 *   senderId: Authenticated sender resolved by the ordinary create path.
 *   senderType: Resolved sender kind.
 *   payload: Canonical request returned by messageAttemptPayload.
 * Raises:
 *   Error: HTTP 409 when the key identifies a different sender or payload.
 */
export function assertMessageAttempt(existing: MessageRecord, senderId: string, senderType: string, payload: string): void {
  const saved = existing.caller_payload_json ? contentFields(existing.caller_payload_json)
    : messageAttemptPayload({content:existing.content,attachments:JSON.parse(existing.attachments_json ?? '[]'),...(existing.sticker_json ? {sticker:JSON.parse(existing.sticker_json)} : {}),...(existing.task_cards_json ? {task_cards:JSON.parse(existing.task_cards_json)} : {})});
  if (existing.sender_user_id !== senderId || existing.sender_type !== senderType || saved !== payload) {
    fail(409, {code:'message_attempt_conflict', message:'This request key was already used with different message data'});
  }
}

/** Register the sender-only status lookup.
 *
 * Args:
 *   app: IM server receiving ordinary authenticated browser requests.
 *   ctx: Existing identity, membership and message projection owners.
 */
export function registerMessageAttemptRoutes(app: FastifyInstance, ctx: ImContext): void {
  app.route({ ...chatRoute('lookupMessageAttempt'), handler: async request => {
    const principal = ctx.messaging.principal(request);
    if (principal.kind === 'gateway' || principal.username?.startsWith('agent:')) fail(403, 'Human sender required');
    const {conversation_id:cid, key} = params(request);
    const access = ctx.messaging.access(principal, cid);
    if (!access.is_member) fail(404, 'message attempt not found');
    const message = one(ctx.db, 'SELECT id FROM messages WHERE conversation_id=? AND caller_idempotency_key=? AND sender_user_id=? AND sender_type=\'user\'', cid, key, principal.id);
    if (!message) fail(404, 'message attempt not found');
    return attachHumanAvatars(ctx.db, ctx.messaging.records.senderView(ctx.messaging.message(message.id),principal.id));
  } });
}
