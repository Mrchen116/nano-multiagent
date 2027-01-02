import { paPrincipal } from './pa-principal.js';
import type { DatabaseSync } from 'node:sqlite';
import { formatStickerForAgent, type MessageSticker, type UnreadThreadSummary } from '@nano/product-contracts';
import { all, fail, now, one } from './context.js';
import { isOwnerInternalConversation } from './collaboration.js';
import { isExternalPeerInboundMessage, resolveConversationExternalOwnerSourceId } from './notification-projector.js';
import { resolveThreadTitlesBatch } from './thread-titles.js';

const EXCERPT_LIMIT = 1200;
const EARLIER_REPLY_LIMIT = 10;

/** Only eligible group followers may receive or wake on a topic message. */
export function threadAddressesAgent(db: DatabaseSync, messageId: string, agentId: string): boolean {
  return !!one(db, `SELECT 1 FROM messages m JOIN conversations c ON c.id=m.conversation_id
    WHERE m.id=? AND (m.thread_root_id IS NULL OR c.type!='group' OR EXISTS (
      SELECT 1 FROM thread_follows f JOIN users u ON u.id=f.user_id
      WHERE f.root_message_id=m.thread_root_id AND f.following=1 AND u.username=?))`, messageId, 'agent:'+agentId);
}

/** Freeze the audience when a reply arrives, including newly named recipients of completed streamed text. */
export function recordThreadDelivery(db: DatabaseSync, messageId: string): void {
  const m = one(db, `SELECT m.*, root.sender_user_id AS root_author,
      c.type, c.external_source, c.config_agent_id, c.owner_id, c.external_chat_id
    FROM messages m
    JOIN messages root ON root.id=m.thread_root_id JOIN conversations c ON c.id=m.conversation_id
    WHERE m.id=? AND c.type IN ('group','direct') AND c.external_source IS NULL`, messageId);
  if (!m) return;
  const notice = m.system_notice_json ? JSON.parse(m.system_notice_json) : null;
  const task = m.sender_type === 'system' && notice?.kind === 'task_graph';
  if ((m.sender_type === 'system' && !task) || notice?.kind === 'thread_unfollowed') return;
  const at = now();
  if (m.type === 'direct') {
    db.prepare(`INSERT OR IGNORE INTO thread_follows(conversation_id,root_message_id,user_id,following,followed_at)
      SELECT ?,?,p.user_id,1,? FROM conversation_participants p WHERE p.conversation_id=?`).run(
      m.conversation_id, m.thread_root_id, at, m.conversation_id,
    );
  } else {
    const named = new Set<string>(task ? notice.mentioned_user_ids : [m.sender_user_id]);
    if (!task) for (const match of m.content.matchAll(/<mention\s+type="user"\s+target_id="([^"]+)"\s*\/>/g)) named.add(match[1]);
    const quoted = JSON.parse(m.reply_to_json ?? 'null')?.sender;
    if (quoted?.user_id) named.add(quoted.user_id);
    else if (quoted?.type==='user') named.add(quoted.id);
    else if (quoted?.type==='agent') {
      const user=one(db,'SELECT id FROM users WHERE username=?','agent:'+quoted.id);
      if(user)named.add(user.id);
    }
    const rawAnnotation = m.attachment_annotation_json ? JSON.parse(m.attachment_annotation_json) : null;
    const annotationList = Array.isArray(rawAnnotation) ? rawAnnotation : rawAnnotation ? [rawAnnotation] : [];
    for (const annotation of annotationList) {
      if (typeof annotation?.attachment_message_id === 'string' && annotation.attachment_message_id) {
        const host = one(db, 'SELECT sender_user_id FROM messages WHERE id=? AND conversation_id=?', annotation.attachment_message_id, m.conversation_id);
        if (host?.sender_user_id) named.add(host.sender_user_id);
      }
    }
    // A root author follows by default only once. Their explicit unfollow survives later replies
    // unless explicitly re-mentioned or quoted, which reactivates follow and records the trigger message.
    const add = db.prepare(`INSERT INTO thread_follows(conversation_id,root_message_id,user_id,following,followed_at)
      SELECT ?,?,u.id,1,? FROM users u LEFT JOIN agent_profiles a ON u.username='agent:'||a.agent_id
      WHERE u.id=? AND (
        EXISTS (SELECT 1 FROM conversation_participants p WHERE p.conversation_id=? AND p.user_id=u.id)
        OR EXISTS (SELECT 1 FROM personal_agent_bindings b JOIN conversation_participants p ON p.user_id=b.owner_user_id
          WHERE b.agent_id=a.agent_id AND b.status='active' AND p.conversation_id=?))
      ON CONFLICT(conversation_id,root_message_id,user_id) DO UPDATE SET
        reactivated_by_message_id=CASE WHEN thread_follows.following=0 AND ? THEN ? ELSE thread_follows.reactivated_by_message_id END,
        followed_at=CASE WHEN thread_follows.following=0 AND ? THEN excluded.followed_at ELSE coalesce(thread_follows.followed_at, excluded.followed_at) END,
        following=CASE WHEN ? THEN 1 ELSE thread_follows.following END`);
    for (const id of new Set([m.root_author, ...named])) {
      const targetUser = one(db, 'SELECT u.id,u.username,a.agent_id,a.owner_id,a.collaboration_scope FROM users u LEFT JOIN agent_profiles a ON u.username=\'agent:\'||a.agent_id WHERE u.id=?', id);
      if (targetUser?.agent_id && (targetUser.collaboration_scope ?? 'team') === 'owner_only') {
        const isPaObserver = !!one(db, 'SELECT 1 FROM personal_agent_bindings b JOIN conversation_participants p ON p.user_id=b.owner_user_id WHERE b.agent_id=? AND b.status=\'active\' AND p.conversation_id=?', targetUser.agent_id, m.conversation_id);
        if (!isOwnerInternalConversation(db, m.conversation_id, targetUser.owner_id) && !isPaObserver) continue;
      }
      if (targetUser?.agent_id && (targetUser.collaboration_scope ?? 'team') === 'project') {
        if (one(db, 'SELECT visibility FROM conversations WHERE id=?', m.conversation_id)?.visibility === 'public') continue;
      }
      const reactivate = named.has(id) ? 1 : 0;
      add.run(m.conversation_id, m.thread_root_id, at, id, m.conversation_id, m.conversation_id, reactivate, messageId, reactivate, reactivate);
    }
  }
  const externalPeer = isExternalPeerInboundMessage(db, m, m.sender_type, m.sender_source_id, false, messageId) ? 1 : 0;
  const added=all(db,`INSERT OR IGNORE INTO thread_deliveries(message_id,user_id)
    SELECT ?,f.user_id FROM thread_follows f JOIN conversation_participants p
      ON p.conversation_id=f.conversation_id AND p.user_id=f.user_id
    WHERE f.root_message_id=? AND f.following=1 AND (f.user_id!=? OR ?=1) RETURNING user_id`, messageId,m.thread_root_id,m.sender_user_id,externalPeer);
  for(const {user_id} of added) adjustUnread(db,m.conversation_id,m.thread_root_id,user_id,1);
}

export function adjustUnread(db:DatabaseSync,cid:string,root:string,userId:string,delta:number):void {
  db.prepare('UPDATE thread_follows SET unread_count=max(0,unread_count+?) WHERE conversation_id=? AND root_message_id=? AND user_id=?').run(delta,cid,root,userId);
  db.prepare('UPDATE conversation_participants SET unread_count=max(0,unread_count+?) WHERE conversation_id=? AND user_id=?').run(delta,cid,userId);
}

/** Undo outstanding deliveries and repair dangling read watermarks for a discarded provisional topic bubble. */
export function discardThreadUnread(db:DatabaseSync,cid:string,root:string,id:string):void {
  const row=one(db,'SELECT rowid FROM messages WHERE id=?',id);
  const prevReply=row
    ? one(db,'SELECT id FROM messages WHERE conversation_id=? AND thread_root_id=? AND rowid<? ORDER BY rowid DESC LIMIT 1',cid,root,row.rowid)
    : undefined;
  db.prepare('UPDATE thread_follows SET last_read_message_id=? WHERE conversation_id=? AND root_message_id=? AND last_read_message_id=?')
    .run(prevReply?.id??null,cid,root,id);
  for(const r of all(db,'SELECT user_id FROM thread_deliveries WHERE message_id=? AND unread=1',id))
    adjustUnread(db,cid,root,r.user_id,-1);
}

/** Clear any remaining unread deliveries for a thread when the user explicitly unfollows it. */
export function clearThreadUnread(db: DatabaseSync, cid: string, root: string, userId: string): number {
  const existing = one(db, 'SELECT unread_count FROM thread_follows WHERE conversation_id=? AND root_message_id=? AND user_id=?', cid, root, userId);
  const seen = Number(db.prepare(`UPDATE thread_deliveries SET unread=0 WHERE user_id=? AND unread=1 AND message_id IN
    (SELECT id FROM messages WHERE thread_root_id=? AND conversation_id=?)`).run(userId, root, cid).changes);
  const previous = Number(existing?.unread_count ?? 0);
  const delta = Math.max(seen, previous);
  if (delta > 0) {
    db.prepare('UPDATE thread_follows SET unread_count=0 WHERE conversation_id=? AND root_message_id=? AND user_id=?').run(cid, root, userId);
    db.prepare('UPDATE conversation_participants SET unread_count=max(0,unread_count-?) WHERE conversation_id=? AND user_id=?').run(delta, cid, userId);
  }
  return delta;
}

/** Compute unread after a main-timeline watermark. Both group and direct chats track threads independently. */
export function listUnread(db: DatabaseSync, conversationId: string, userId: string, mainWatermark: number): number {
  const conv = one(db, 'SELECT * FROM conversations WHERE id=?', conversationId);
  const tracksThreads = !conv?.external_source;
  let main: number;
  if (conv?.external_source) {
    const ownerSourceId = resolveConversationExternalOwnerSourceId(db, conv) ?? null;
    main = one(
      db,
      `SELECT count(*) AS n FROM messages
       WHERE conversation_id=? AND rowid>?
         AND (
           sender_user_id!=?
           OR (
             sender_type='user'
             AND COALESCE(sender_source_id,'')!=''
             AND (? IS NULL OR sender_source_id!=?)
             AND NOT EXISTS (SELECT 1 FROM owner_direct_agent_messages od WHERE od.message_id=messages.id)
             AND NOT EXISTS (SELECT 1 FROM provider_message_facts pf WHERE pf.message_id=messages.id AND coalesce(json_extract(pf.facts_json,'$.context_only'),0)=1)
           )
         )`,
      conversationId,
      mainWatermark,
      userId,
      ownerSourceId,
      ownerSourceId,
    )!.n;
  } else {
    main = one(db, `SELECT count(*) AS n FROM messages WHERE conversation_id=? AND rowid>? AND sender_user_id!=? AND thread_root_id IS NULL`, conversationId, mainWatermark, userId)!.n;
  }
  const topics = tracksThreads ? one(db, 'SELECT sum(unread_count) AS n FROM thread_follows WHERE conversation_id=? AND user_id=?', conversationId, userId)?.n : 0;
  return main + (topics ?? 0);
}

/** Derive split main-timeline unread and unread-thread counts from stored conversation and thread totals. */
export function unreadThreadBreakdown(
  totalUnread: number,
  row?: {unread_thread_count?: number; thread_unread_sum?: number},
): { main_unread_count: number; unread_thread_count: number } {
  const unreadThreadCount = Number(row?.unread_thread_count ?? 0);
  const threadUnreadSum = Number(row?.thread_unread_sum ?? 0);
  return {
    main_unread_count: Math.max(0, Math.trunc(totalUnread) - threadUnreadSum),
    unread_thread_count: unreadThreadCount,
  };
}

/**
 * Resolve the viewer's authoritative main-timeline read watermark and first unread message ID.
 *
 * Uses pure main-timeline unread (`main_unread_count > 0`) decoupled from thread unread.
 * When `last_read_message_id` is NULL (e.g. newly joined member receiving first messages),
 * selects the `main_unread_count`-th newest eligible message so historical messages are not mis-anchored.
 */
export function resolveMainUnreadAnchor(
  db: DatabaseSync,
  conversationId: string,
  userId: string,
): { viewer_last_read_message_id: string | null; first_unread_message_id: string | null } {
  const participant = one(
    db,
    'SELECT last_read_message_id, unread_count FROM conversation_participants WHERE conversation_id=? AND user_id=?',
    conversationId,
    userId,
  );
  if (!participant) {
    return { viewer_last_read_message_id: null, first_unread_message_id: null };
  }
  const viewerLastRead = typeof participant.last_read_message_id === 'string' && participant.last_read_message_id
    ? participant.last_read_message_id
    : null;
  const conv = one(db, 'SELECT * FROM conversations WHERE id=?', conversationId);
  const tracksThreads = !conv?.external_source;
  const threadTotals = tracksThreads
    ? one(
        db,
        'SELECT count(*) AS unread_thread_count, coalesce(sum(unread_count), 0) AS thread_unread_sum FROM thread_follows WHERE conversation_id=? AND user_id=? AND unread_count>0',
        conversationId,
        userId,
      )
    : undefined;
  const { main_unread_count: mainUnreadCount } = unreadThreadBreakdown(
    Number(participant.unread_count ?? 0),
    threadTotals as { unread_thread_count?: number; thread_unread_sum?: number } | undefined,
  );
  if (mainUnreadCount <= 0) {
    return { viewer_last_read_message_id: viewerLastRead, first_unread_message_id: null };
  }

  const watermarkRowid = viewerLastRead
    ? one(db, 'SELECT rowid FROM messages WHERE id=? AND conversation_id=?', viewerLastRead, conversationId)?.rowid
    : undefined;

  let firstRow: { id: string } | undefined;
  if (conv?.external_source) {
    const ownerSourceId = resolveConversationExternalOwnerSourceId(db, conv) ?? null;
    const eligibleWhere = `conversation_id=? AND thread_root_id IS NULL
      AND (
        sender_user_id!=?
        OR (
          sender_type='user'
          AND COALESCE(sender_source_id,'')!=''
          AND (? IS NULL OR sender_source_id!=?)
          AND NOT EXISTS (SELECT 1 FROM owner_direct_agent_messages od WHERE od.message_id=messages.id)
          AND NOT EXISTS (SELECT 1 FROM provider_message_facts pf WHERE pf.message_id=messages.id AND coalesce(json_extract(pf.facts_json,'$.context_only'),0)=1)
        )
      )`;
    if (watermarkRowid !== undefined) {
      firstRow = one(
        db,
        `SELECT id FROM messages WHERE ${eligibleWhere} AND rowid>? ORDER BY rowid ASC LIMIT 1`,
        conversationId,
        userId,
        ownerSourceId,
        ownerSourceId,
        watermarkRowid,
      ) as { id: string } | undefined;
    } else {
      firstRow = (one(
        db,
        `SELECT id FROM messages WHERE ${eligibleWhere} ORDER BY rowid DESC LIMIT 1 OFFSET ?`,
        conversationId,
        userId,
        ownerSourceId,
        ownerSourceId,
        mainUnreadCount - 1,
      ) ?? one(
        db,
        `SELECT id FROM messages WHERE ${eligibleWhere} ORDER BY rowid ASC LIMIT 1`,
        conversationId,
        userId,
        ownerSourceId,
        ownerSourceId,
      )) as { id: string } | undefined;
    }
  } else if (watermarkRowid !== undefined) {
    firstRow = one(
      db,
      'SELECT id FROM messages WHERE conversation_id=? AND thread_root_id IS NULL AND sender_user_id!=? AND rowid>? ORDER BY rowid ASC LIMIT 1',
      conversationId,
      userId,
      watermarkRowid,
    ) as { id: string } | undefined;
  } else {
    firstRow = (one(
      db,
      'SELECT id FROM messages WHERE conversation_id=? AND thread_root_id IS NULL AND sender_user_id!=? ORDER BY rowid DESC LIMIT 1 OFFSET ?',
      conversationId,
      userId,
      mainUnreadCount - 1,
    ) ?? one(
      db,
      'SELECT id FROM messages WHERE conversation_id=? AND thread_root_id IS NULL AND sender_user_id!=? ORDER BY rowid ASC LIMIT 1',
      conversationId,
      userId,
    )) as { id: string } | undefined;
  }

  return {
    viewer_last_read_message_id: viewerLastRead,
    first_unread_message_id: firstRow?.id ?? null,
  };
}

/**
 * Resolve the viewer's authoritative thread read watermark, first unread reply ID, and thread unread count.
 *
 * Returns `first_unread_message_id: null` and `unread_count: 0` for non-members, unfollowed threads,
 * or threads with zero unread deliveries.
 */
export function resolveThreadUnreadAnchor(
  db: DatabaseSync,
  conversationId: string,
  rootMessageId: string,
  userId: string,
): { viewer_last_read_message_id: string | null; first_unread_message_id: string | null; unread_count: number } {
  const isMember = Boolean(
    one(db, 'SELECT 1 FROM conversation_participants WHERE conversation_id=? AND user_id=?', conversationId, userId),
  );
  const follow = one(
    db,
    'SELECT following, last_read_message_id, unread_count FROM thread_follows WHERE conversation_id=? AND root_message_id=? AND user_id=?',
    conversationId,
    rootMessageId,
    userId,
  );
  const viewerLastRead = typeof follow?.last_read_message_id === 'string' && follow.last_read_message_id
    ? follow.last_read_message_id
    : null;
  if (!isMember || follow?.following !== 1) {
    return { viewer_last_read_message_id: viewerLastRead, first_unread_message_id: null, unread_count: 0 };
  }
  const unreadCount = Math.max(0, Number(follow.unread_count ?? 0));
  if (unreadCount <= 0) {
    return { viewer_last_read_message_id: viewerLastRead, first_unread_message_id: null, unread_count: 0 };
  }
  const firstRow = one(
    db,
    `SELECT m.id FROM thread_deliveries d
     JOIN messages m ON m.id=d.message_id
     WHERE d.user_id=? AND d.unread=1 AND m.conversation_id=? AND m.thread_root_id=?
     ORDER BY m.rowid ASC LIMIT 1`,
    userId,
    conversationId,
    rootMessageId,
  ) as { id: string } | undefined;
  return {
    viewer_last_read_message_id: viewerLastRead,
    first_unread_message_id: firstRow?.id ?? null,
    unread_count: unreadCount,
  };
}

/** Return the viewer's unread threads in main-timeline root order (earliest root first). */
export function listUnreadThreads(
  db: DatabaseSync,
  conversationId: string,
  userId: string,
): UnreadThreadSummary[] {
  const rows = all(
    db,
    `SELECT f.root_message_id, f.unread_count, root.created_at AS root_created_at,
        coalesce((SELECT max(r.created_at) FROM messages r WHERE r.thread_root_id=f.root_message_id
          AND (r.sender_type!='system' OR json_extract(r.system_notice_json,'$.kind')='task_graph')
          AND coalesce(json_extract(r.system_notice_json,'$.kind'),'')!='thread_unfollowed'), root.created_at) AS latest_reply_at
     FROM thread_follows f
     JOIN messages root ON root.id=f.root_message_id AND root.conversation_id=f.conversation_id
     WHERE f.conversation_id=? AND f.user_id=? AND f.unread_count>0
     ORDER BY root.rowid ASC`,
    conversationId,
    userId,
  );
  const titles = resolveThreadTitlesBatch(
    db,
    conversationId,
    rows.map((row) => String(row.root_message_id)),
    userId,
  );
  return rows.map((row) => {
    const rootId = String(row.root_message_id);
    const resolvedTitle = titles.get(rootId)?.title;
    return {
      root_message_id: rootId,
      unread_count: Number(row.unread_count ?? 0),
      root_created_at: String(row.root_created_at),
      latest_reply_at: String(row.latest_reply_at ?? row.root_created_at),
      ...(resolvedTitle ? { thread_title: resolvedTitle } : {}),
    };
  });
}

/** Acknowledge rendered replies through the supplied message, leaving newer arrivals untouched. */
export function markThreadRead(db: DatabaseSync, cid:string, root:string, userId:string, id:string, rowid:number):number {
  const seen=db.prepare(`UPDATE thread_deliveries SET unread=0 WHERE user_id=? AND unread=1 AND message_id IN
    (SELECT id FROM messages WHERE thread_root_id=? AND rowid<=?)`).run(userId,root,rowid).changes;
  if(seen) adjustUnread(db,cid,root,userId,-Number(seen));
  db.prepare(`UPDATE thread_follows SET last_read_message_id=? WHERE root_message_id=? AND user_id=?
    AND coalesce((SELECT rowid FROM messages WHERE id=last_read_message_id),0)<?`).run(id,root,userId,rowid);
  return Number(one(db, 'SELECT unread_count FROM thread_follows WHERE conversation_id=? AND root_message_id=? AND user_id=?', cid, root, userId)?.unread_count ?? 0);
}

function excerpt(value: unknown, limit = EXCERPT_LIMIT): { text: string; truncated: boolean } {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > limit ? { text: `${text.slice(0, limit - 1)}…`, truncated: true } : { text, truncated: false };
}

function threadTextOrSticker(content: unknown, stickerJson: unknown): string {
  const raw = String(content ?? '').trim();
  if (raw) return raw;
  if (typeof stickerJson === 'string' && stickerJson) {
    try { return formatStickerForAgent(JSON.parse(stickerJson) as MessageSticker); } catch { return ''; }
  }
  return '';
}

/** Root and bounded recent replies for first-sight or reactivated thread delivery. */
export function threadRelayMetadata(db: DatabaseSync, messageId: string, agentId?: string): Record<string, unknown> {
  const message = one(db, 'SELECT thread_root_id, conversation_id, rowid FROM messages WHERE id=?', messageId);
  if (!message?.thread_root_id) return {};
  const root = one(db, "SELECT coalesce(nullif(m.sender_display_name,''),u.display_name,m.sender_user_id) AS name,m.content,m.sticker_json FROM messages m JOIN users u ON u.id=m.sender_user_id WHERE m.id=?", message.thread_root_id);
  const rawEarlier = all(db, `SELECT m.id,CASE WHEN m.sender_type='system' THEN '系统' ELSE coalesce(nullif(m.sender_display_name,''),u.display_name,m.sender_user_id) END AS name,m.content,m.sticker_json,m.attachment_annotation_json FROM messages m
    JOIN users u ON u.id=m.sender_user_id WHERE m.conversation_id=? AND m.thread_root_id=? AND m.rowid<?
      AND coalesce(json_extract(m.system_notice_json,'$.kind'),'')!='thread_unfollowed'
    ORDER BY m.rowid DESC LIMIT ?`,
    message.conversation_id, message.thread_root_id, message.rowid, EARLIER_REPLY_LIMIT + 1);
  const hasOlderReplies = rawEarlier.length > EARLIER_REPLY_LIMIT;
  const earlierRows = (hasOlderReplies ? rawEarlier.slice(0, EARLIER_REPLY_LIMIT) : rawEarlier).reverse();
  const rootExcerpt = excerpt(threadTextOrSticker(root?.content, root?.sticker_json));
  let truncated = hasOlderReplies || rootExcerpt.truncated;
  const earlier = earlierRows.map(row => {
    let rawText = threadTextOrSticker(row.content, row.sticker_json).trim();
    if (!rawText && typeof row.attachment_annotation_json === 'string') {
      try {
        const parsed = JSON.parse(row.attachment_annotation_json) as unknown;
        if (Array.isArray(parsed) && parsed.length > 0) {
          const items = parsed as Array<{ file_name?: string; comment?: string }>;
          const first = items[0]!;
          const summary = items
            .map(item => (item.file_name ? `[${item.file_name}] ${item.comment ?? ''}` : String(item.comment ?? '')))
            .filter(Boolean)
            .join('; ');
          rawText = summary || String(first.comment ?? '');
        }
      } catch {
        // Ignore malformed legacy annotation JSON.
      }
    }
    const item = excerpt(rawText);
    if (item.truncated) truncated = true;
    return { id: row.id, sender: row.name, represents: paPrincipal(db, message.conversation_id, row.id), excerpt: item.text };
  });
  const reactivated = agentId ? !!one(db, `SELECT 1 FROM thread_follows f JOIN users u ON u.id=f.user_id
    WHERE f.conversation_id=? AND f.root_message_id=? AND u.username=? AND f.reactivated_by_message_id=?`,
    message.conversation_id, message.thread_root_id, 'agent:' + agentId, messageId) : false;
  return {
    thread_root_message_id: message.thread_root_id,
    thread_root_represents: paPrincipal(db, message.conversation_id, message.thread_root_id),
    thread_root_sender: root?.name ?? '',
    thread_root_excerpt: rootExcerpt.text,
    thread_earlier: earlier,
    thread_history_truncated: truncated,
    ...(reactivated ? { thread_follow_reactivated: true } : {}),
  };
}

/** List threads currently followed by an Agent across accessible conversations. */
export function listAgentFollowedThreads(db: DatabaseSync, agentUserId: string, conversationIds: readonly string[]) {
  if (!conversationIds.length) return [];
  const rows = all(db, `SELECT f.conversation_id, f.root_message_id, f.followed_at,
      root.content AS root_content, root.sticker_json AS root_sticker_json, root.created_at AS root_created_at,
      coalesce(nullif(root.sender_display_name,''), ru.display_name, root.sender_user_id) AS root_sender,
      (SELECT count(*) FROM messages r WHERE r.thread_root_id=f.root_message_id
        AND coalesce(json_extract(r.system_notice_json,'$.kind'),'')!='thread_unfollowed') AS reply_count,
      (SELECT max(r.created_at) FROM messages r WHERE r.thread_root_id=f.root_message_id
        AND coalesce(json_extract(r.system_notice_json,'$.kind'),'')!='thread_unfollowed') AS latest_reply_at
    FROM thread_follows f
    JOIN conversations c ON c.id=f.conversation_id AND c.type='group'
    JOIN messages root ON root.id=f.root_message_id AND root.conversation_id=f.conversation_id
    LEFT JOIN users ru ON ru.id=root.sender_user_id
    WHERE f.user_id=? AND f.following=1 AND f.conversation_id IN (SELECT value FROM json_each(?))
    ORDER BY coalesce(latest_reply_at, root.created_at) DESC, f.root_message_id DESC`,
    agentUserId, JSON.stringify(conversationIds));
  return rows.map(row => ({
    target: `${row.conversation_id}:${row.root_message_id}`,
    parent_target: String(row.conversation_id),
    root_message_id: String(row.root_message_id),
    root_sender: String(row.root_sender ?? ''),
    root_excerpt: excerpt(threadTextOrSticker(row.root_content, row.root_sticker_json), 200).text,
    reply_count: Number(row.reply_count ?? 0),
    latest_at: String(row.latest_reply_at ?? row.root_created_at),
    followed_at: String(row.followed_at ?? row.root_created_at),
  }));
}

/** Update an Agent's follow state for one thread; unfollowing a direct-chat thread is rejected. */
export function setAgentThreadFollow(
  db: DatabaseSync,
  conversationId: string,
  rootMessageId: string,
  agentUserId: string,
  following: boolean,
): { target: string; following: boolean; changed: boolean } {
  const rootId = threadRootOrFail(db, conversationId, rootMessageId)!;
  const chat = one(db, 'SELECT type FROM conversations WHERE id=?', conversationId);
  if (!chat) fail(404, 'target_not_accessible');
  if (!following && chat.type === 'direct') fail(422, 'direct_chat_thread_unfollow_not_supported');
  const target = `${conversationId}:${rootId}`;
  if (chat.type === 'direct') return { target, following: true, changed: false };
  const existing = one(db, 'SELECT following FROM thread_follows WHERE conversation_id=? AND root_message_id=? AND user_id=?', conversationId, rootId, agentUserId);
  const wasFollowing = existing?.following === 1;
  const at = now();
  if (following) {
    db.prepare(`INSERT INTO thread_follows(conversation_id,root_message_id,user_id,following,followed_at,reactivated_by_message_id)
      VALUES(?,?,?,1,?,NULL)
      ON CONFLICT(conversation_id,root_message_id,user_id) DO UPDATE SET
        following=1, followed_at=CASE WHEN thread_follows.following=0 THEN excluded.followed_at ELSE coalesce(thread_follows.followed_at, excluded.followed_at) END,
        reactivated_by_message_id=NULL`).run(conversationId, rootId, agentUserId, at);
    return { target, following: true, changed: !wasFollowing };
  }
  db.prepare(`INSERT INTO thread_follows(conversation_id,root_message_id,user_id,following,followed_at,reactivated_by_message_id)
    VALUES(?,?,?,0,NULL,NULL)
    ON CONFLICT(conversation_id,root_message_id,user_id) DO UPDATE SET following=0, reactivated_by_message_id=NULL`).run(conversationId, rootId, agentUserId);
  return { target, following: false, changed: wasFollowing };
}

/** A quote inside a topic may name the root or one reply in that same topic. */
export function assertThreadQuote(db: DatabaseSync, conversationId: string, threadRoot: string | undefined, replyToId: string | undefined): void {
  if (!threadRoot || !replyToId || replyToId === threadRoot) return;
  const quoted = one(db, 'SELECT conversation_id, thread_root_id FROM messages WHERE id=?', replyToId);
  if (!quoted || quoted.conversation_id !== conversationId || quoted.thread_root_id !== threadRoot)
    fail(422, 'reply target is outside this thread');
}

export function threadRootOrFail(db: DatabaseSync, conversationId: string, rootId: string | undefined): string | undefined {
  if (rootId === undefined) return;
  if (!rootId) fail(422, 'invalid thread root');
  const chat = one(db, 'SELECT external_source FROM conversations WHERE id=?', conversationId);
  if (chat?.external_source) fail(422, 'threads are not available in external chats');
  const root = one(db, 'SELECT * FROM messages WHERE id=? AND conversation_id=?', rootId, conversationId);
  if (!root) fail(404, 'thread root not found');
  if (root.thread_root_id || !['user','agent'].includes(root.sender_type) || !['completed','sent','pending'].includes(root.delivery_status))
    fail(422, 'thread root is not available');
  return rootId;
}
