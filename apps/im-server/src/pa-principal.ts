import type { DatabaseSync } from 'node:sqlite';
import type { ChatMessage, PaPrincipal } from '@nano/product-contracts';

/** Resolve the principal of an already visible PA-authored message from IM records.
 *
 * Args:
 *   db: IM store.
 *   conversationId: Scope of the visible message or quote.
 *   messageId: Original message, never the person quoting it.
 * Returns:
 *   The bound user, only when the sender and recorded attribution agree.
 */
export function paPrincipal(db: DatabaseSync, conversationId: string, messageId: string): PaPrincipal | undefined {
  // Only the PA's dedicated owner chat can lack a per-message provenance row.
  const row = db.prepare(`
    SELECT owner.id, owner.display_name AS name FROM messages m
    JOIN users author ON author.id=m.sender_user_id
    JOIN personal_agent_bindings b ON b.agent_id=substr(author.username,7)
    JOIN users owner ON owner.id=b.owner_user_id
    LEFT JOIN pa_delegated_messages d ON d.message_id=m.id
    WHERE m.id=? AND m.conversation_id=? AND m.sender_type='agent'
      AND author.username='agent:'||b.agent_id AND m.sender_source_id IS NULL
      AND d.representation_operation_id IS NULL
      AND ((d.binding_id=b.binding_id AND d.agent_id=b.agent_id AND d.authorized_by=b.owner_user_id)
        OR (d.message_id IS NULL AND m.conversation_id=b.conversation_id))`).get(messageId, conversationId);
  if (row) return {id: String(row.id), name: String(row.name)};
}

/** Enrich a node-bound copy without changing the public IM message or quote snapshot. */
export function agentMessageSources(db: DatabaseSync, message: ChatMessage) {
  const {sender, reply_to: quote, conversation_id: chat} = message;
  const represents = message.sender_type === 'agent' && paPrincipal(db, chat, message.id);
  const quoted = quote?.sender.type === 'agent' && paPrincipal(db, chat, quote.message_id);
  if (!represents && !quoted) return message;
  // IM uses non-enumerable sender_source_id for external identity without exposing it in client JSON.
  const copy: ChatMessage = Object.create(Object.getPrototypeOf(message), Object.getOwnPropertyDescriptors(message));
  return Object.assign(copy, {
    ...(represents ? {sender: {...sender, represents}} : {}),
    ...(quoted ? {reply_to: {...quote, sender: {...quote.sender, represents: quoted}}} : {}),
  });
}
