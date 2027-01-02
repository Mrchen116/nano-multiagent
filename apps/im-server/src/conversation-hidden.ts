import type { DatabaseSync } from 'node:sqlite';
import { all, fail, now, one, type Row } from './context.js';
import { directAgentOwners } from './conversation-access.js';
import { isExternalPeerInboundMessage } from './notification-projector.js';
import { adjustUnread, listUnread } from './threads.js';

/** Return true when the conversation is an active or pending Personal Assistant main DM. */
export function isActiveOrPendingPersonalConversation(db: DatabaseSync, conversationId: string): boolean {
  return Boolean(
    one(
      db,
      "SELECT 1 FROM personal_agent_bindings WHERE conversation_id=? AND status IN ('active','pending')",
      conversationId,
    ),
  );
}

/** Return true when the viewer currently has this conversation hidden from their list. */
export function isConversationHidden(db: DatabaseSync, conversationId: string, userId: string): boolean {
  return Boolean(
    one(
      db,
      'SELECT 1 FROM conversation_user_hidden WHERE conversation_id=? AND user_id=?',
      conversationId,
      userId,
    ),
  );
}

/** Batch-load the subset of conversation IDs hidden for a single viewer. */
export function hiddenConversationSet(
  db: DatabaseSync,
  conversationIds: readonly string[],
  userId: string,
): Set<string> {
  if (!conversationIds.length) return new Set();
  return new Set(
    all(
      db,
      `SELECT conversation_id FROM conversation_user_hidden
       WHERE user_id=? AND conversation_id IN (SELECT value FROM json_each(?))`,
      userId,
      JSON.stringify(conversationIds),
    ).map((row) => String(row.conversation_id)),
  );
}

/**
 * Mark a conversation hidden for one human viewer inside an active transaction.
 *
 * Unpins the conversation, zeroes main and thread unread counts, and advances
 * `last_read_message_id` only through the latest non-running main-timeline message
 * so any in-flight reply can accurately restore unread upon completion. Never
 * modifies `message_receipts` or `conversation_participants` membership.
 */
export function hideConversationInTx(db: DatabaseSync, conversationId: string, userId: string): void {
  const at = now();
  db.prepare(
    `INSERT INTO conversation_user_hidden(conversation_id, user_id, hidden_at) VALUES(?,?,?)
     ON CONFLICT(conversation_id, user_id) DO UPDATE SET hidden_at=excluded.hidden_at`,
  ).run(conversationId, userId, at);

  const member = one(
    db,
    'SELECT last_read_message_id FROM conversation_participants WHERE conversation_id=? AND user_id=?',
    conversationId,
    userId,
  );
  if (!member) return;

  // Advance main-timeline read watermark only to the latest non-running message so an
  // in-flight reply hidden before completion is still counted as unread when it completes.
  const latestSettled = one(
    db,
    `SELECT id, rowid FROM messages
     WHERE conversation_id=? AND thread_root_id IS NULL AND delivery_status!='running'
     ORDER BY rowid DESC LIMIT 1`,
    conversationId,
  );
  const currentWatermarkRowid = member.last_read_message_id
    ? Number(
        one(
          db,
          'SELECT rowid FROM messages WHERE id=? AND conversation_id=?',
          member.last_read_message_id,
          conversationId,
        )?.rowid ?? 0,
      )
    : 0;
  const nextLastRead =
    latestSettled && Number(latestSettled.rowid) >= currentWatermarkRowid
      ? String(latestSettled.id)
      : (member.last_read_message_id ?? null);

  db.prepare(
    `UPDATE conversation_participants
     SET is_pinned=0, unread_count=0, last_read_message_id=?
     WHERE conversation_id=? AND user_id=?`,
  ).run(nextLastRead, conversationId, userId);

  db.prepare(
    `UPDATE thread_follows SET unread_count=0 WHERE conversation_id=? AND user_id=?`,
  ).run(conversationId, userId);
  db.prepare(
    `UPDATE thread_deliveries SET unread=0
     WHERE user_id=? AND unread=1
       AND message_id IN (SELECT id FROM messages WHERE conversation_id=?)`,
  ).run(userId, conversationId);
}

/**
 * Remove hidden rows for the given user IDs inside an active transaction.
 *
 * Returns only the user IDs whose hidden state actually cleared so callers can
 * broadcast `conversation.unhidden` strictly after transaction commit.
 */
export function unhideConversationReadersInTx(
  db: DatabaseSync,
  conversationId: string,
  userIds: readonly string[],
): string[] {
  const unique = [...new Set(userIds.filter(Boolean))];
  if (!unique.length) return [];
  return all(
    db,
    `DELETE FROM conversation_user_hidden
     WHERE conversation_id=? AND user_id IN (SELECT value FROM json_each(?))
     RETURNING user_id`,
    conversationId,
    JSON.stringify(unique),
  ).map((row) => String(row.user_id));
}

function audienceUserIdsForMessage(
  db: DatabaseSync,
  conversationId: string,
  messageId: string,
  convRow: Row,
  senderUserId: string,
  threadRootId: string | null | undefined,
): string[] {
  const isInternalGroupThread = Boolean(
    threadRootId && !convRow.external_source && convRow.type === 'group',
  );
  if (isInternalGroupThread) {
    const delivered = all(
      db,
      'SELECT user_id FROM thread_deliveries WHERE message_id=?',
      messageId,
    ).map((row) => String(row.user_id));
    return [senderUserId, ...delivered];
  }
  const participants = all(
    db,
    'SELECT user_id FROM conversation_participants WHERE conversation_id=?',
    conversationId,
  ).map((row) => String(row.user_id));
  const observers = directAgentOwners(db, convRow);
  return [...participants, ...observers];
}

/** Unhide eligible readers when a non-running visible message is inserted in a transaction. */
export function unhideForMessageInsertInTx(
  db: DatabaseSync,
  conversationId: string,
  messageId: string,
  convRow: Row | undefined,
  senderUserId: string,
  threadRootId: string | null | undefined,
): string[] {
  if (!convRow) return [];
  const targets = audienceUserIdsForMessage(
    db,
    conversationId,
    messageId,
    convRow,
    senderUserId,
    threadRootId,
  );
  return unhideConversationReadersInTx(db, conversationId, targets);
}

/**
 * Unhide eligible readers when a previously running message reaches a terminal state,
 * and restore unread counts for readers who hid the conversation while it was running.
 */
export function unhideAndRestoreUnreadOnTerminalInTx(
  db: DatabaseSync,
  conversationId: string,
  messageId: string,
  senderUserId: string,
  senderType: string,
  senderSourceId: string | null | undefined,
  threadRootId: string | null | undefined,
): string[] {
  const convRow = one(db, 'SELECT * FROM conversations WHERE id=?', conversationId);
  if (!convRow) return [];
  const targets = audienceUserIdsForMessage(
    db,
    conversationId,
    messageId,
    convRow,
    senderUserId,
    threadRootId,
  );
  const unhidden = unhideConversationReadersInTx(db, conversationId, targets);
  if (!unhidden.length) return [];

  const isInternalThread = Boolean(threadRootId && !convRow.external_source);
  const externalPeer = isExternalPeerInboundMessage(
    db,
    convRow,
    senderType,
    senderSourceId,
    false,
    messageId,
  );

  for (const uid of unhidden) {
    if (uid === senderUserId && !externalPeer) continue;
    const participant = one(
      db,
      'SELECT last_read_message_id FROM conversation_participants WHERE conversation_id=? AND user_id=?',
      conversationId,
      uid,
    );
    if (!participant) continue;
    if (isInternalThread && threadRootId) {
      // Restore unread only if hide zeroed an already-recorded delivery; newly inserted
      // deliveries from recordThreadDelivery() already carry unread=1 and incremented unread_count.
      const restored = Number(
        db
          .prepare('UPDATE thread_deliveries SET unread=1 WHERE message_id=? AND user_id=? AND unread=0')
          .run(messageId, uid).changes,
      );
      if (restored > 0) {
        adjustUnread(db, conversationId, threadRootId, uid, restored);
      }
    } else {
      const watermark = participant.last_read_message_id
        ? Number(
            one(
              db,
              'SELECT rowid FROM messages WHERE id=? AND conversation_id=?',
              participant.last_read_message_id,
              conversationId,
            )?.rowid ?? 0,
          )
        : 0;
      const nextUnread = listUnread(db, conversationId, uid, watermark);
      db.prepare(
        'UPDATE conversation_participants SET unread_count=? WHERE conversation_id=? AND user_id=?',
      ).run(nextUnread, conversationId, uid);
    }
  }
  return unhidden;
}

/**
 * Enforce guardrails on legacy hard-delete (`DELETE /im/v1/conversations/:id`) for direct chats.
 *
 * Rejects active/pending Personal Assistant main DMs and any direct chat visible to another
 * human participant, another owner's agent, another historical reader, or another direct observer.
 */
export function assertCanHardDeleteDirectConversation(
  db: DatabaseSync,
  conversation: Row,
  caller: Row,
): void {
  if (isActiveOrPendingPersonalConversation(db, conversation.id)) {
    fail(403, {
      code: 'personal_assistant_chat_protected',
      message: 'Active or pending Personal Assistant chat cannot be deleted.',
    });
  }

  const otherHuman = one(
    db,
    `SELECT 1 FROM conversation_participants cp
     JOIN users u ON u.id=cp.user_id
     WHERE cp.conversation_id=? AND cp.user_id!=?
       AND u.username NOT LIKE 'agent:%'
       AND u.username NOT LIKE 'shadow:%'
       AND u.username!='system'
     LIMIT 1`,
    conversation.id,
    caller.id,
  );
  if (otherHuman) {
    fail(403, {
      code: 'direct_conversation_delete_forbidden',
      message: 'Shared direct conversations cannot be permanently deleted; remove it from your list instead.',
    });
  }

  const otherOwnerAgent = one(
    db,
    `SELECT 1 FROM conversation_participants cp
     JOIN users u ON u.id=cp.user_id
     JOIN agent_profiles ap ON u.username='agent:'||ap.agent_id
     WHERE cp.conversation_id=? AND ap.owner_id!=?
     LIMIT 1`,
    conversation.id,
    caller.owner_id,
  );
  if (otherOwnerAgent) {
    fail(403, {
      code: 'direct_conversation_delete_forbidden',
      message: 'Direct conversations with another user\'s assistant cannot be permanently deleted; remove it from your list instead.',
    });
  }

  const otherHistoricalReader = one(
    db,
    'SELECT 1 FROM conversation_historical_readers WHERE conversation_id=? AND user_id!=? LIMIT 1',
    conversation.id,
    caller.id,
  );
  if (otherHistoricalReader) {
    fail(403, {
      code: 'direct_conversation_delete_forbidden',
      message: 'Shared direct conversations cannot be permanently deleted; remove it from your list instead.',
    });
  }

  const otherObserver = directAgentOwners(db, conversation).some((uid) => uid !== caller.id);
  if (otherObserver) {
    fail(403, {
      code: 'direct_conversation_delete_forbidden',
      message: 'Shared direct conversations cannot be permanently deleted; remove it from your list instead.',
    });
  }
}
