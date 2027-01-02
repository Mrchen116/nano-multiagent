import type { DatabaseSync } from 'node:sqlite';
import {
  deriveRootFallbackTitle,
  presentPermissionRequest,
  type ChatPermission,
  type MessageSticker,
  type UserNotificationKind,
  type UserStreamNotificationHint,
} from '@nano/product-contracts';
import { externalChannelOwnerId, matchesExternalChannel } from './channels.js';
import type { Row } from './context.js';
import { all, one } from './context.js';
import { conversationName } from './conversation-name.js';

const CANDIDATE_EVENT_TYPES = new Set([
  'message.created',
  'message.sent',
  'message.completed',
  'permission.request',
  'message.receipts_changed',
]);

/** Fast O(1) check skipping delta, thinking, tool-call, heartbeat, and presence frames. */
export function isNotificationCandidateEventType(eventType: unknown): eventType is string {
  return typeof eventType === 'string' && CANDIDATE_EVENT_TYPES.has(eventType);
}

function channelMatchesExternalShadow(channel: Row, chat: Row): boolean {
  if (matchesExternalChannel(channel, chat)) return true;
  if (channel.provider !== chat.external_source) return false;
  try {
    const cfg = JSON.parse(String(channel.config_json ?? '{}')) as Record<string, unknown>;
    const extId = String(chat.external_chat_id ?? '');
    if (channel.provider === 'feishu' && typeof cfg.app_id === 'string' && cfg.app_id) {
      return extId.startsWith(`feishu:${cfg.app_id}:`);
    }
    if (channel.provider === 'wechat' && typeof cfg.bot_id === 'string' && cfg.bot_id) {
      return extId.startsWith(`wechat:${cfg.bot_id}:`);
    }
  } catch {
    return false;
  }
  return false;
}

function extractOwnerSourceIdFromChannel(channel: Row): string | undefined {
  const fromRuntime = externalChannelOwnerId(channel);
  if (fromRuntime) return fromRuntime;
  if (channel.provider === 'feishu') {
    try {
      const cfg = JSON.parse(String(channel.config_json ?? '{}')) as Record<string, unknown>;
      if (typeof cfg.owner_open_id === 'string' && cfg.owner_open_id) return cfg.owner_open_id;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Resolve the bound account owner's external platform user/open ID for a shadow conversation. */
export function resolveConversationExternalOwnerSourceId(
  db: DatabaseSync,
  chat: Row | undefined,
): string | undefined {
  if (!chat?.external_source || !chat.config_agent_id) return undefined;
  const channels = all(
    db,
    'SELECT * FROM agent_channels WHERE agent_id=? AND owner_id=? AND provider=? ORDER BY enabled DESC, rowid DESC',
    chat.config_agent_id,
    chat.owner_id,
    chat.external_source,
  );
  const matched = channels.find(row => channelMatchesExternalShadow(row, chat)) ?? channels[0];
  return matched ? extractOwnerSourceIdFromChannel(matched) : undefined;
}

/** Return true when a `'user'` message in an external shadow chat was sent by the owner themselves. */
export function isExternalOwnerMirrorMessage(
  db: DatabaseSync,
  chat: Row | undefined,
  senderSourceId: string | null | undefined,
  messageId?: string | null,
): boolean {
  if (!chat?.external_source) return false;
  if (!senderSourceId) return true;
  const ownerSourceId = resolveConversationExternalOwnerSourceId(db, chat);
  if (ownerSourceId && senderSourceId === ownerSourceId) return true;
  if (messageId && one(db, 'SELECT 1 FROM owner_direct_agent_messages WHERE message_id=? LIMIT 1', messageId)) {
    return true;
  }
  return false;
}

/** Return true iff an external shadow message is a genuine inbound message from an external peer. */
export function isExternalPeerInboundMessage(
  db: DatabaseSync,
  chat: Row | undefined,
  senderType: string,
  senderSourceId: string | null | undefined,
  contextOnly = false,
  messageId?: string | null,
): boolean {
  if (contextOnly || senderType !== 'user' || !chat?.external_source) return false;
  if (!senderSourceId) return false;
  return !isExternalOwnerMirrorMessage(db, chat, senderSourceId, messageId);
}

interface PrefetchedMessageRow {
  id: string;
  conversation_id: string;
  sender_user_id: string;
  sender_type: string;
  content: string;
  attachments_json: string | null;
  delivery_status: string;
  sender_display_name: string | null;
  sender_source_id: string | null;
  permission_request_json: string | null;
  system_notice_json: string | null;
  thread_root_id: string | null;
  account_display_name: string | null;
  interactive_id: string | null;
  context_only: number;
  mentioned_owner: number;
  in_owner_direct: number;
}

interface BatchSnapshot {
  conversations: Map<string, Row>;
  participants: Map<string, { is_muted: boolean; unread_count: number; dissolved: boolean }>;
  hiddenPairs: Set<string>;
  membersByConv: Map<string, Row[]>;
  externalOwnerByConv: Map<string, string | undefined>;
  messages: Map<string, PrefetchedMessageRow>;
  threadDeliveries: Map<string, Set<string>>;
  storedThreadTitles: Map<string, string>;
  threadRoots: Map<string, Row>;
  viewerLocales: Map<string, 'zh' | 'en'>;
}

const mentionTag = /<mention\s+type="user"\s+target_id="([^"]+)"\s*\/>/g;

function hasViewerMention(content: string, viewerId: string): boolean {
  for (const match of content.matchAll(mentionTag)) {
    if (match[1] === viewerId) return true;
  }
  return false;
}

function formatPreviewText(content: string, members: readonly Row[]): string | undefined {
  if (!content) return undefined;
  if (content.includes('<mention')) {
    const names = new Map<string, string>();
    for (const user of members) names.set(String(user.id), String(user.display_name || user.id));
    content = content.replace(mentionTag, (_tag, id: string) => `@${names.get(id) || 'unknown'}`);
  }
  return content.replace(/\s+/g, ' ').trim().slice(0, 160) || undefined;
}

function buildConversationRoute(conversationId: string, threadRootId?: string): string {
  const base = `/chat/${encodeURIComponent(conversationId)}`;
  return threadRootId ? `${base}?thread=${encodeURIComponent(threadRootId)}` : base;
}

function extractMessageId(frame: Row): string | undefined {
  const fromRoot = typeof frame.message_id === 'string' && frame.message_id ? frame.message_id : undefined;
  if (fromRoot) return fromRoot;
  const data = frame.data as Record<string, unknown> | undefined;
  if (!data) return undefined;
  if (typeof data.message_id === 'string' && data.message_id) return data.message_id;
  if (typeof data.id === 'string' && data.id) return data.id;
  return undefined;
}

function extractConversationId(frame: Row): string | undefined {
  if (typeof frame.conversation_id === 'string' && frame.conversation_id) return frame.conversation_id;
  const data = frame.data as Record<string, unknown> | undefined;
  return typeof data?.conversation_id === 'string' && data.conversation_id ? data.conversation_id : undefined;
}

function prefetchBatchSnapshot(
  db: DatabaseSync,
  userIds: readonly string[],
  frames: readonly Row[],
): BatchSnapshot {
  const snapshot: BatchSnapshot = {
    conversations: new Map(),
    participants: new Map(),
    hiddenPairs: new Set(),
    membersByConv: new Map(),
    externalOwnerByConv: new Map(),
    messages: new Map(),
    threadDeliveries: new Map(),
    storedThreadTitles: new Map(),
    threadRoots: new Map(),
    viewerLocales: new Map(),
  };
  if (!userIds.length || !frames.length) return snapshot;

  const convIds = new Set<string>();
  const msgIds = new Set<string>();
  const threadRootIds = new Set<string>();
  let hasPermissionRequest = false;
  for (const frame of frames) {
    if (!isNotificationCandidateEventType(frame.event_type)) continue;
    if (frame.event_type === 'permission.request') hasPermissionRequest = true;
    const cid = extractConversationId(frame);
    if (cid) convIds.add(cid);
    const mid = extractMessageId(frame);
    if (mid) msgIds.add(mid);
    const frameData = frame.data as Record<string, unknown> | undefined;
    if (typeof frameData?.thread_root_message_id === 'string' && frameData.thread_root_message_id) {
      threadRootIds.add(frameData.thread_root_message_id);
    }
  }

  const userJson = JSON.stringify(userIds);

  if (msgIds.size > 0) {
    const msgRows = all(
      db,
      `SELECT m.id, m.conversation_id, m.sender_user_id, m.sender_type, m.content, m.attachments_json,
              m.delivery_status, m.sender_display_name, m.sender_source_id, m.permission_request_json,
              m.system_notice_json, m.thread_root_id,
              COALESCE(ap.display_name, u.display_name) AS account_display_name,
              i.message_id AS interactive_id,
              coalesce(json_extract(f.facts_json, '$.context_only'), 0) AS context_only,
              coalesce(json_extract(f.facts_json, '$.mentioned_owner'), 0) AS mentioned_owner,
              EXISTS(SELECT 1 FROM owner_direct_agent_messages od WHERE od.message_id=m.id) AS in_owner_direct
       FROM messages m
       LEFT JOIN users u ON u.id=m.sender_user_id
       LEFT JOIN agent_profiles ap ON u.username='agent:'||ap.agent_id
       LEFT JOIN message_interactive i ON i.message_id=m.id
       LEFT JOIN provider_message_facts f ON f.message_id=m.id
       WHERE m.id IN (SELECT value FROM json_each(?))`,
      JSON.stringify([...msgIds]),
    ) as unknown as PrefetchedMessageRow[];
    const needThreadDeliveries: string[] = [];
    for (const row of msgRows) {
      snapshot.messages.set(row.id, row);
      if (row.conversation_id) convIds.add(row.conversation_id);
      if (row.thread_root_id) {
        needThreadDeliveries.push(row.id);
        threadRootIds.add(row.thread_root_id);
      }
    }
    if (needThreadDeliveries.length > 0) {
      for (const td of all(
        db,
        'SELECT message_id, user_id FROM thread_deliveries WHERE message_id IN (SELECT value FROM json_each(?))',
        JSON.stringify(needThreadDeliveries),
      )) {
        let set = snapshot.threadDeliveries.get(td.message_id);
        if (!set) snapshot.threadDeliveries.set(td.message_id, (set = new Set()));
        set.add(td.user_id);
      }
    }
  }

  if (convIds.size > 0) {
    const convJson = JSON.stringify([...convIds]);
    for (const p of all(
      db,
      `SELECT p.conversation_id, p.user_id, p.is_muted, p.unread_count, c.dissolved_at
       FROM conversation_participants p JOIN conversations c ON c.id=p.conversation_id
       WHERE p.conversation_id IN (SELECT value FROM json_each(?))
         AND p.user_id IN (SELECT value FROM json_each(?))`,
      convJson,
      userJson,
    )) {
      snapshot.participants.set(`${p.conversation_id}\0${p.user_id}`, {
        is_muted: Boolean(p.is_muted),
        unread_count: Number(p.unread_count ?? 0),
        dissolved: p.dissolved_at != null,
      });
    }
    for (const h of all(
      db,
      `SELECT conversation_id, user_id FROM conversation_user_hidden
       WHERE conversation_id IN (SELECT value FROM json_each(?))
         AND user_id IN (SELECT value FROM json_each(?))`,
      convJson,
      userJson,
    )) {
      snapshot.hiddenPairs.add(`${h.conversation_id}\0${h.user_id}`);
    }
    // A receipt only reconciles the viewer's badge, even when replayed.
    if (frames.every(f => f.event_type === 'message.receipts_changed')) return snapshot;
    const externalAgents = new Set<string>();
    for (const c of all(db, 'SELECT * FROM conversations WHERE id IN (SELECT value FROM json_each(?))', convJson)) {
      snapshot.conversations.set(c.id, c);
      if (c.external_source && c.config_agent_id) externalAgents.add(c.config_agent_id);
    }
    for (const m of all(
      db,
      `SELECT cp.conversation_id, u.id, u.username, COALESCE(ap.display_name, u.display_name) AS display_name
       FROM conversation_participants cp
       JOIN users u ON u.id=cp.user_id
       LEFT JOIN agent_profiles ap ON u.username='agent:'||ap.agent_id
       WHERE cp.conversation_id IN (SELECT value FROM json_each(?))
       ORDER BY cp.rowid`,
      convJson,
    )) {
      let arr = snapshot.membersByConv.get(m.conversation_id);
      if (!arr) snapshot.membersByConv.set(m.conversation_id, (arr = []));
      arr.push(m);
    }
    if (externalAgents.size > 0) {
      const channels = all(
        db,
        'SELECT * FROM agent_channels WHERE agent_id IN (SELECT value FROM json_each(?)) ORDER BY enabled DESC, rowid DESC',
        JSON.stringify([...externalAgents]),
      );
      for (const c of snapshot.conversations.values()) {
        if (!c.external_source || !c.config_agent_id) continue;
        const candidates = channels.filter(
          ch =>
            ch.agent_id === c.config_agent_id &&
            ch.owner_id === c.owner_id &&
            ch.provider === c.external_source,
        );
        const matched = candidates.find(ch => channelMatchesExternalShadow(ch, c)) ?? candidates[0];
        snapshot.externalOwnerByConv.set(c.id, matched ? extractOwnerSourceIdFromChannel(matched) : undefined);
      }
    }
  }

  if (threadRootIds.size > 0) {
    const rootsJson = JSON.stringify([...threadRootIds]);
    for (const row of all(
      db,
      `SELECT conversation_id, root_message_id, title, source, status
       FROM thread_titles
       WHERE root_message_id IN (SELECT value FROM json_each(?))`,
      rootsJson,
    )) {
      const title = typeof row.title === 'string' ? row.title.trim() : '';
      if (!title) continue;
      if (
        row.source === 'manual' ||
        (row.source === 'auto' && (row.status === 'ready' || row.status === 'provisional' || row.status === 'pending'))
      ) {
        snapshot.storedThreadTitles.set(`${row.conversation_id}\0${row.root_message_id}`, title);
      }
    }
    for (const root of all(
      db,
      `SELECT m.id, m.conversation_id, m.content, m.attachments_json, m.sticker_json, m.attachment_annotation_json,
              i.message_id AS interactive_id
       FROM messages m
       LEFT JOIN message_interactive i ON i.message_id=m.id
       WHERE m.id IN (SELECT value FROM json_each(?))`,
      rootsJson,
    )) {
      snapshot.threadRoots.set(String(root.id), root);
    }
  }

  if (threadRootIds.size > 0 || hasPermissionRequest) {
    for (const u of all(
      db,
      'SELECT id, locale FROM users WHERE id IN (SELECT value FROM json_each(?))',
      userJson,
    )) {
      const loc = typeof u.locale === 'string' && u.locale.trim().toLowerCase().startsWith('en') ? 'en' : 'zh';
      snapshot.viewerLocales.set(String(u.id), loc);
    }
  }

  return snapshot;
}

function projectSingleHint(
  viewerId: string,
  frame: Row,
  snapshot: BatchSnapshot,
  options: { replayed?: boolean; isNodeOnline?: (nodeId: string) => boolean },
): UserStreamNotificationHint | undefined {
  const eventType = frame.event_type;
  if (!isNotificationCandidateEventType(eventType)) return undefined;
  const data = (frame.data ?? {}) as Record<string, unknown>;
  const replayedField = options.replayed ? ({ replayed: true as const }) : {};

  const cid = extractConversationId(frame) ?? '';
  const mid = extractMessageId(frame) ?? '';
  const storedMsg = mid ? snapshot.messages.get(mid) : undefined;
  const conv = cid ? snapshot.conversations.get(cid) : undefined;
  const participant = cid ? snapshot.participants.get(`${cid}\0${viewerId}`) : undefined;
  const isHidden = Boolean(cid && snapshot.hiddenPairs.has(`${cid}\0${viewerId}`));
  const isMuted = participant?.is_muted ?? false;
  const conversationUnread = participant?.unread_count ?? 0;
  if (eventType === 'message.receipts_changed') {
    return {
      eligible: false, dedupe_key: `receipt:${frame.event_id}`, ...replayedField,
      conversation_id: cid, is_muted: isMuted,
      // Frozen historical membership and hidden conversations do not contribute to the joined list.
      ...(isHidden ? {} : { conversation_unread: participant?.dissolved ? 0 : conversationUnread }),
      mentions_viewer: false, target_route: buildConversationRoute(cid),
    };
  }
  const members = (cid ? snapshot.membersByConv.get(cid) : undefined) ?? [];
  const convType: 'direct' | 'group' | undefined =
    conv?.type === 'group' ? 'group' : conv?.type === 'direct' ? 'direct' : undefined;
  const convTitle = conv ? conversationName(conv, members, viewerId) : undefined;

  const threadRoot =
    (typeof data.thread_root_message_id === 'string' && data.thread_root_message_id) ||
    storedMsg?.thread_root_id ||
    undefined;
  const tracksThread = Boolean(threadRoot && conv && !conv.external_source);
  const targetRoute = cid ? buildConversationRoute(cid, tracksThread ? threadRoot : undefined) : '/chat';
  let threadTitle: string | undefined;
  if (tracksThread && threadRoot) {
    threadTitle = snapshot.storedThreadTitles.get(`${cid}\0${threadRoot}`);
    if (!threadTitle) {
      const rootRow = snapshot.threadRoots.get(threadRoot);
      if (rootRow) {
        const mentionNames = new Map<string, string>();
        for (const member of members) {
          mentionNames.set(String(member.id), String(member.display_name || member.id));
        }
        const safeJson = <T,>(raw: unknown): T | undefined => {
          if (typeof raw !== 'string' || !raw) return undefined;
          try { return JSON.parse(raw) as T; } catch { return undefined; }
        };
        const rawAnnotation = safeJson<unknown>(rootRow.attachment_annotation_json);
        const derived = deriveRootFallbackTitle({
          content: typeof rootRow.content === 'string' ? rootRow.content : '',
          attachments: safeJson(rootRow.attachments_json),
          sticker: safeJson<MessageSticker>(rootRow.sticker_json) ?? null,
          interactive: rootRow.interactive_id ? true : undefined,
          attachment_annotation: !Array.isArray(rawAnnotation) && rawAnnotation && typeof rawAnnotation === 'object'
            ? (rawAnnotation as { file_name?: string | null; comment?: string | null })
            : undefined,
          attachment_annotations: Array.isArray(rawAnnotation)
            ? (rawAnnotation as Array<{ file_name?: string | null; comment?: string | null }>)
            : undefined,
          mentionNames,
          locale: snapshot.viewerLocales.get(viewerId) ?? 'zh',
        });
        if (derived) threadTitle = derived;
      }
    }
  }

  const rawContent =
    typeof data.content === 'string' ? data.content : (storedMsg?.content ?? '');
  const mentionsViewer =
    hasViewerMention(rawContent, viewerId) ||
    Boolean(conv?.external_source && storedMsg?.mentioned_owner && conv.owner_id === viewerId);

  let threadAllowed = true;
  if (convType === 'group' && threadRoot) {
    if (Array.isArray(data.thread_notify_user_ids)) {
      threadAllowed = data.thread_notify_user_ids.includes(viewerId) || mentionsViewer;
    } else if (mid && snapshot.threadDeliveries.has(mid)) {
      threadAllowed = snapshot.threadDeliveries.get(mid)!.has(viewerId) || mentionsViewer;
    }
  }

  const senderObj = (data.sender ?? undefined) as Record<string, unknown> | undefined;
  const senderType =
    (typeof data.sender_type === 'string' && data.sender_type) ||
    (typeof senderObj?.type === 'string' && senderObj.type) ||
    storedMsg?.sender_type ||
    '';
  const senderUserId =
    (typeof data.sender_user_id === 'string' && data.sender_user_id) ||
    storedMsg?.sender_user_id ||
    '';
  const senderName =
    (typeof data.sender_display_name === 'string' && data.sender_display_name.trim()) ||
    (typeof senderObj?.display_name === 'string' && senderObj.display_name.trim()) ||
    (typeof data.sender_name === 'string' && data.sender_name.trim()) ||
    storedMsg?.sender_display_name?.trim() ||
    storedMsg?.sender_source_id ||
    storedMsg?.account_display_name?.trim() ||
    undefined;

  const baseFields = {
    ...replayedField,
    is_muted: isMuted,
    mentions_viewer: mentionsViewer,
    ...(cid ? { conversation_id: cid } : {}),
    ...(convType ? { conversation_type: convType } : {}),
    ...(convTitle ? { conversation_title: convTitle } : {}),
    ...(isHidden ? {} : { conversation_unread: conversationUnread }),
    ...(tracksThread ? { thread_root_message_id: threadRoot } : {}),
    ...(tracksThread && threadTitle ? { thread_title: threadTitle } : {}),
    ...(senderName ? { sender_name: senderName } : {}),
    target_route: targetRoute,
  };

  if (isHidden) {
    const dedupeKey =
      eventType === 'permission.request'
        ? `perm:${(typeof data.request_id === 'string' && data.request_id) || mid}`
        : `message:${mid || String(frame.event_id ?? '')}`;
    return { eligible: false, dedupe_key: dedupeKey, ...baseFields };
  }

  if (eventType === 'permission.request') {
    const nested = (data.permission_request ?? undefined) as Record<string, unknown> | undefined;
    const reqId =
      (typeof data.request_id === 'string' && data.request_id) ||
      (typeof nested?.request_id === 'string' && nested.request_id) ||
      mid;
    const status =
      (typeof data.status === 'string' && data.status) ||
      (typeof nested?.status === 'string' && nested.status) ||
      'pending';
    const toolName =
      (typeof data.tool_name === 'string' && data.tool_name) ||
      (typeof nested?.tool_name === 'string' && nested.tool_name) ||
      undefined;
    const question =
      (typeof data.question === 'string' && data.question.trim()) ||
      (typeof nested?.question === 'string' && nested.question.trim()) ||
      undefined;
    const agentId =
      (typeof data.agent_id === 'string' && data.agent_id) ||
      (typeof nested?.agent_id === 'string' && nested.agent_id) ||
      undefined;
    const viewerLocale = snapshot.viewerLocales.get(viewerId) ?? 'zh';
    const permSource = (nested ?? data) as ChatPermission;
    const readablePreview = presentPermissionRequest(
      {
        ...permSource,
        tool_name: toolName ?? permSource.tool_name,
        question: question ?? permSource.question,
        status,
      },
      viewerLocale,
    ).previewText;
    const eligible = Boolean(cid && participant && status === 'pending' && threadAllowed);
    return {
      eligible,
      ...(eligible ? { kind: 'chat_permission' as const } : {}),
      dedupe_key: `perm:${reqId}`,
      ...baseFields,
      ...(agentId ? { agent_id: agentId } : {}),
      ...(toolName ? { tool_name: toolName } : {}),
      ...(readablePreview ? { preview_text: formatPreviewText(readablePreview, members) } : {}),
    };
  }

  const dedupeKey = `message:${mid || String(frame.event_id ?? '')}`;
  const isEventSourceServiceCard =
    data.event_source_service_card != null
    || (typeof storedMsg?.system_notice_json === 'string' && storedMsg.system_notice_json.includes('event_source_service_card'));
  const hasSystemNotice =
    senderType === 'system' ||
    data.system_notice != null ||
    (storedMsg?.system_notice_json != null && storedMsg.system_notice_json !== 'null');
  if (hasSystemNotice || !cid || !participant) {
    return {
      eligible: false,
      dedupe_key: dedupeKey,
      ...baseFields,
      ...(isEventSourceServiceCard ? { is_muted: true } : {}),
    };
  }

  const rawAttachments = Array.isArray(data.attachments)
    ? (data.attachments as Array<Record<string, unknown>>)
    : storedMsg?.attachments_json
      ? (JSON.parse(storedMsg.attachments_json) as Array<Record<string, unknown>>)
      : [];
  const attachmentName =
    typeof rawAttachments[0]?.file_name === 'string' && rawAttachments[0].file_name
      ? rawAttachments[0].file_name
      : undefined;
  const hasInteractiveCard = Boolean(data.interactive != null || storedMsg?.interactive_id);
  const rawPermList = Array.isArray(data.permission_requests)
    ? data.permission_requests
    : storedMsg?.permission_request_json
      ? (JSON.parse(storedMsg.permission_request_json) as unknown[])
      : [];
  const hasPermissionCards = rawPermList.length > 0;
  const deliveryStatus =
    (typeof data.delivery_status === 'string' && data.delivery_status) ||
    (typeof frame.delivery_status === 'string' && frame.delivery_status) ||
    storedMsg?.delivery_status ||
    'completed';
  const previewText = formatPreviewText(rawContent, members);

  let kind: UserNotificationKind | undefined;
  if (eventType === 'message.completed' || senderType === 'agent') {
    // A slim completion frame may omit its sender and final delivery status.
    const complete = eventType === 'message.completed'
      ? senderType !== 'user' && deliveryStatus !== 'failed'
      : deliveryStatus === 'completed';
    if (complete && !hasPermissionCards && threadAllowed) kind = 'message_completed';
  } else if (senderType === 'user') {
    const senderSourceId =
      (typeof data.sender_source_id === 'string' && data.sender_source_id) ||
      storedMsg?.sender_source_id ||
      null;
    const contextOnly = Boolean(data.context_only === true || storedMsg?.context_only);
    let isSelfAuthored = senderUserId === viewerId;
    if (isSelfAuthored && conv?.external_source) {
      const ownerSourceId = snapshot.externalOwnerByConv.get(cid);
      const isOwnerMirror =
        !senderSourceId ||
        (ownerSourceId !== undefined && senderSourceId === ownerSourceId) ||
        Boolean(storedMsg?.in_owner_direct);
      isSelfAuthored = isOwnerMirror;
    }
    if (!isSelfAuthored && !contextOnly && threadAllowed) {
      kind = mentionsViewer ? 'mention' : 'human_message';
    }
  }

  if (!kind) return { eligible: false, dedupe_key: dedupeKey, ...baseFields };
  return {
    eligible: true,
    kind,
    dedupe_key: dedupeKey,
    ...baseFields,
    ...(previewText ? { preview_text: previewText } : {}),
    ...(hasInteractiveCard ? { has_interactive_card: true } : {}),
    ...(attachmentName ? { attachment_name: attachmentName } : {}),
  };
}

/** Batch-project per-recipient `notification_hint` directives for a single broadcast frame. */
export function projectBroadcastNotificationHints(
  db: DatabaseSync,
  recipientIds: readonly string[],
  frame: Row,
  options: { isNodeOnline?: (nodeId: string) => boolean } = {},
): Map<string, UserStreamNotificationHint> {
  const out = new Map<string, UserStreamNotificationHint>();
  if (!recipientIds.length || !isNotificationCandidateEventType(frame.event_type)) return out;
  const snapshot = prefetchBatchSnapshot(db, recipientIds, [frame]);
  for (const userId of recipientIds) {
    const hint = projectSingleHint(userId, frame, snapshot, options);
    if (hint) out.set(userId, hint);
  }
  return out;
}

/** Batch-project `notification_hint` directives (`replayed: true`) for a single user's replay window. */
export function projectReplayNotificationHints(
  db: DatabaseSync,
  viewerId: string,
  frames: readonly Row[],
  options: { isNodeOnline?: (nodeId: string) => boolean } = {},
): Array<UserStreamNotificationHint | undefined> {
  if (!frames.length || !frames.some(f => isNotificationCandidateEventType(f.event_type))) {
    return frames.map(() => undefined);
  }
  const snapshot = prefetchBatchSnapshot(db, [viewerId], frames);
  return frames.map(frame =>
    projectSingleHint(viewerId, frame, snapshot, { ...options, replayed: true }),
  );
}
