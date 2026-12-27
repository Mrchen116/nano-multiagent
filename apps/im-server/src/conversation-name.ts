import type { DatabaseSync } from 'node:sqlite';
import { formatUnnamedGroupTitle } from '@nano/product-contracts/client-parity';
import { all, one, type ImContext, type Row } from './context.js';

export type DynamicGroupTitleScope =
  | { conversationIds: readonly string[] }
  | { userId: string }
  | { agentIds: readonly string[] };

/** Identify newly created internal unnamed groups whose title follows active members.
 *
 * Pre-existing historical groups retain non-empty stored titles and remain static;
 * only internal groups created with an empty stored title and `title_is_custom = 0`
 * participate in dynamic member-derived naming.
 *
 * Args:
 *   conversation: Stored conversation metadata row.
 * Returns:
 *   True when the conversation uses dynamic member-derived group naming.
 */
export function isDynamicUnnamedGroup(conversation: Row): boolean {
  return (
    conversation.type === 'group'
    && !conversation.external_source
    && !conversation.title_is_custom
    && typeof conversation.title === 'string'
    && conversation.title.trim() === ''
  );
}

/** Load ordered participant names for title projection using live agent display names.
 *
 * Args:
 *   db: Center business database.
 *   conversationId: Target conversation ID.
 * Returns:
 *   Ordered participant rows (`cp.rowid` order) with `id`, `username`, and resolved `display_name`.
 */
export function listConversationTitleMembers(db: DatabaseSync, conversationId: string): Row[] {
  return all(
    db,
    `SELECT u.id, u.username, COALESCE(NULLIF(u.display_name, ''), ap.display_name, u.display_name) AS display_name
     FROM conversation_participants cp
     JOIN users u ON u.id = cp.user_id
     LEFT JOIN agent_profiles ap ON u.username GLOB 'agent:*' AND ap.agent_id = substr(u.username, 7)
     WHERE cp.conversation_id = ?
     ORDER BY cp.rowid`,
    conversationId,
  );
}

/** Project a chat name for its reader without changing identity or access.
 *
 * Args:
 *   conversation: Stored title and its provenance.
 *   members: Current participants in stable display order.
 *   readerId: Actual reader, which may differ from a PA's access-granting owner.
 * Returns:
 *   The peer's name for a participant, both names for an observer, the dynamic
 *   member-derived name for an unnamed internal group, or the original custom,
 *   historical group, or external-channel title.
 */
export function conversationName(conversation: Row, members: Row[], readerId: string): string {
  if (conversation.title_is_custom) return conversation.title;
  if (conversation.external_source) {
    const agentId = typeof conversation.config_agent_id === 'string' ? conversation.config_agent_id : '';
    const agentMember = agentId ? members.find(member => member.username === `agent:${agentId}`) : undefined;
    const displayName = typeof agentMember?.display_name === 'string' ? agentMember.display_name.trim() : '';
    if (agentId && displayName && displayName !== agentId && typeof conversation.title === 'string') {
      const idPrefix = `${agentId} · `;
      if (conversation.title.startsWith(idPrefix)) {
        return `${displayName} · ${conversation.title.slice(idPrefix.length)}`;
      }
    }
    return conversation.title;
  }
  if (isDynamicUnnamedGroup(conversation)) {
    return formatUnnamedGroupTitle(members, {
      creatorId: typeof conversation.creator_id === 'string' ? conversation.creator_id : null,
    });
  }
  if (conversation.type !== 'direct') return conversation.title;
  return members.filter(member => member.id !== readerId).map(member => member.display_name).join(' ↔ ') || conversation.title;
}

/** Capture active dynamic unnamed group titles before a mutation and broadcast diffs after commit.
 *
 * Mirrors `captureContactChanges`: reads pre-transaction projected titles for active
 * (`dissolved_at IS NULL`) unnamed groups in `scope`, then after commit recomputes each
 * captured group and emits `conversation.updated` only when the projected title actually changed.
 *
 * Args:
 *   ctx: Current IM instance.
 *   scope: Target conversations, human user, or agent IDs affected by the upcoming write.
 * Returns:
 *   Callback to invoke immediately after transaction commit.
 */
export function captureDynamicGroupTitles(ctx: ImContext, scope: DynamicGroupTitleScope): () => void {
  const db = ctx.db;
  let candidates: Row[] = [];
  if ('conversationIds' in scope) {
    const ids = [...new Set(scope.conversationIds.filter(Boolean))];
    if (ids.length) {
      candidates = all(
        db,
        `SELECT id, title, type, title_is_custom, external_source, config_agent_id, creator_id, dissolved_at
         FROM conversations
         WHERE id IN (SELECT value FROM json_each(?))
           AND type = 'group' AND external_source IS NULL AND title_is_custom = 0 AND title = '' AND dissolved_at IS NULL`,
        JSON.stringify(ids),
      );
    }
  } else if ('userId' in scope) {
    if (scope.userId) {
      candidates = all(
        db,
        `SELECT DISTINCT c.id, c.title, c.type, c.title_is_custom, c.external_source, c.config_agent_id, c.creator_id, c.dissolved_at
         FROM conversations c
         JOIN conversation_participants cp ON cp.conversation_id = c.id
         WHERE cp.user_id = ?
           AND c.type = 'group' AND c.external_source IS NULL AND c.title_is_custom = 0 AND c.title = '' AND c.dissolved_at IS NULL`,
        scope.userId,
      );
    }
  } else {
    const agentIds = [...new Set(scope.agentIds.filter(Boolean))];
    if (agentIds.length) {
      candidates = all(
        db,
        `SELECT DISTINCT c.id, c.title, c.type, c.title_is_custom, c.external_source, c.config_agent_id, c.creator_id, c.dissolved_at
         FROM conversations c
         JOIN conversation_participants cp ON cp.conversation_id = c.id
         JOIN users u ON u.id = cp.user_id
         WHERE u.username IN (SELECT 'agent:' || value FROM json_each(?))
           AND c.type = 'group' AND c.external_source IS NULL AND c.title_is_custom = 0 AND c.title = '' AND c.dissolved_at IS NULL`,
        JSON.stringify(agentIds),
      );
    }
  }

  if (!candidates.length) return () => {};
  const before = new Map<string, string>();
  for (const chat of candidates) {
    before.set(String(chat.id), conversationName(chat, listConversationTitleMembers(db, String(chat.id)), ''));
  }

  return () => {
    if (!ctx.gateway) return;
    for (const [conversationId, beforeTitle] of before) {
      const current = one(
        db,
        `SELECT id, title, type, title_is_custom, external_source, config_agent_id, creator_id, dissolved_at
         FROM conversations WHERE id = ?`,
        conversationId,
      );
      if (!current || current.dissolved_at || !isDynamicUnnamedGroup(current)) continue;
      const afterTitle = conversationName(current, listConversationTitleMembers(db, conversationId), '');
      if (!afterTitle || afterTitle === beforeTitle) continue;
      ctx.gateway.broadcast('conversation-readers', {
        op: 'event',
        event_type: 'conversation.updated',
        conversation_id: conversationId,
        data: { conversation_id: conversationId, title: afterTitle },
      });
    }
  };
}
