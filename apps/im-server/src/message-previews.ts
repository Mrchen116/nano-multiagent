import type { ChatResult } from '@nano/product-contracts/im-chat-http';
import { formatStickerPreview } from '@nano/product-contracts';
import type { ImContext, Row } from './context.js';
import { all } from './context.js';
import { attachHumanAvatars } from './human-avatar-projection.js';
import { summarizeBatchAnnotations } from './annotation-text.js';
import { allowedBrowserOrigins } from './server.js';

export const MESSAGE_LINK_PLACEHOLDER = '[message-link]';
export const MAX_MESSAGE_REFERENCE_CARDS = 3;
const MAX_EXCERPT_CHARS = 240;

const RASTER_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);

const TRAILING_PUNCTUATION = new Set([
  '.', ',', ';', ':', '!', '?', '\'', '"',
  '。', '，', '；', '：', '！', '？', '、', '”', '’', '》', '）', '】', '」', '』',
]);

const MATCHING_BRACKETS: Record<string, string> = {
  ')': '(',
  ']': '[',
  '}': '{',
};

const ATTACHMENT_MEDIA_RE = /^\/im\/v1\/conversations\/([^/]+)\/(?:images|attachments)\/([^/?#]+)$/;

export interface ExtractedMessageReference {
  conversation_id: string;
  message_id: string;
  thread_root_message_id: string | null;
  canonical_url: string;
  standalone: boolean;
}

export interface MessageReferenceExtraction {
  references: ExtractedMessageReference[];
  foldedLines: number[];
}

interface RawLinkMatch {
  start: number;
  end: number;
  raw: string;
  conversation_id: string;
  message_id: string;
  thread_root_message_id: string | null;
  canonical_url: string;
}

function normalizeOrigin(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function buildOriginSet(allowedOrigins: readonly string[]): { primary: string; set: Set<string> } {
  const normalized: string[] = [];
  for (const item of allowedOrigins) {
    const origin = normalizeOrigin(item);
    if (origin && !normalized.includes(origin)) normalized.push(origin);
  }
  return { primary: normalized[0] ?? 'https://im.nanoim.win', set: new Set(normalized) };
}

function stripTrailingUrlPunctuation(raw: string): string {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1]!;
    if (TRAILING_PUNCTUATION.has(ch)) {
      end -= 1;
      continue;
    }
    const open = MATCHING_BRACKETS[ch];
    if (open) {
      let openCount = 0;
      let closeCount = 0;
      for (let i = 0; i < end; i += 1) {
        if (raw[i] === open) openCount += 1;
        else if (raw[i] === ch) closeCount += 1;
      }
      if (closeCount > openCount) {
        end -= 1;
        continue;
      }
    }
    break;
  }
  return raw.slice(0, end);
}

/** Mask inline code spans and named Markdown links with spaces so positions remain aligned. */
function maskNonBareRegions(line: string): string {
  const chars = line.split('');
  let i = 0;
  while (i < chars.length) {
    if (chars[i] === '`') {
      let tickLen = 1;
      while (i + tickLen < chars.length && chars[i + tickLen] === '`') tickLen += 1;
      const closeIdx = line.indexOf('`'.repeat(tickLen), i + tickLen);
      if (closeIdx !== -1) {
        for (let k = i; k < closeIdx + tickLen; k += 1) chars[k] = ' ';
        i = closeIdx + tickLen;
        continue;
      }
      i += tickLen;
      continue;
    }
    if (chars[i] === '[') {
      const closeBracket = line.indexOf(']', i + 1);
      if (closeBracket !== -1 && line[closeBracket + 1] === '(') {
        let depth = 1;
        let j = closeBracket + 2;
        while (j < line.length && depth > 0) {
          if (line[j] === '(') depth += 1;
          else if (line[j] === ')') depth -= 1;
          j += 1;
        }
        if (depth === 0) {
          for (let k = i; k < j; k += 1) chars[k] = ' ';
          i = j;
          continue;
        }
      }
    }
    i += 1;
  }
  return chars.join('');
}

function parseCandidateUrl(
  rawUrl: string,
  origins: { primary: string; set: Set<string> },
): Omit<RawLinkMatch, 'start' | 'end' | 'raw'> | null {
  let parsed: URL;
  try {
    if (rawUrl.startsWith('/chat/')) {
      parsed = new URL(rawUrl, origins.primary);
    } else {
      parsed = new URL(rawUrl);
      if (parsed.username || parsed.password) return null;
      if (!origins.set.has(parsed.origin)) return null;
    }
  } catch {
    return null;
  }
  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length !== 2 || segments[0] !== 'chat') return null;
  let conversationId: string;
  try {
    conversationId = decodeURIComponent(segments[1]!);
  } catch {
    return null;
  }
  if (!conversationId) return null;
  const params = new URLSearchParams(parsed.search);
  const messageId = params.get('message_id')?.trim() ?? '';
  if (!messageId) return null;
  const threadRaw = params.get('thread')?.trim() ?? '';
  const threadRoot = threadRaw || null;
  const query = threadRoot
    ? `thread=${encodeURIComponent(threadRoot)}&message_id=${encodeURIComponent(messageId)}`
    : `message_id=${encodeURIComponent(messageId)}`;
  return {
    conversation_id: conversationId,
    message_id: messageId,
    thread_root_message_id: threadRoot,
    canonical_url: `${origins.primary}/chat/${encodeURIComponent(conversationId)}?${query}`,
  };
}

function findLineMessageLinks(
  line: string,
  origins: { primary: string; set: Set<string> },
): RawLinkMatch[] {
  const masked = maskNonBareRegions(line);
  const matches: RawLinkMatch[] = [];
  const tokenRe = /https?:\/\/[^\s<>]+|(?:^|(?<=[\s(\[{（【「『]))\/chat\/[^\s<>]+/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(masked)) !== null) {
    const start = m.index;
    const rawSlice = line.slice(start, start + m[0].length);
    const cleaned = stripTrailingUrlPunctuation(rawSlice);
    if (!cleaned) continue;
    const parsed = parseCandidateUrl(cleaned, origins);
    if (!parsed) continue;
    matches.push({
      start,
      end: start + cleaned.length,
      raw: cleaned,
      ...parsed,
    });
  }
  return matches;
}

function isFenceToggle(line: string, activeFence: string | null): string | null | undefined {
  const trimmed = line.replace(/^\s{0,3}/, '');
  const m = /^(`{3,}|~{3,})/.exec(trimmed);
  if (!m) return undefined;
  const marker = m[1]!;
  if (!activeFence) return marker;
  if (marker[0] === activeFence[0] && marker.length >= activeFence.length && trimmed.slice(marker.length).trim() === '') {
    return null;
  }
  return undefined;
}

/** Extract bounded unique current-IM bare message references and foldable standalone line indices.
 *
 * Args:
 *   text: Raw message text.
 *   allowedOrigins: Allowed current-IM origin strings; index 0 is the canonical origin.
 *   maxCards: Maximum unique reference cards to extract (default 3).
 * Returns:
 *   Deduplicated message references and 0-based line indices that can collapse visually.
 */
export function extractMessageReferences(
  text: string,
  allowedOrigins: readonly string[],
  maxCards = MAX_MESSAGE_REFERENCE_CARDS,
): MessageReferenceExtraction {
  const origins = buildOriginSet(allowedOrigins);
  const lines = text.split(/\r?\n/);
  const references: ExtractedMessageReference[] = [];
  const seenKeys = new Set<string>();
  const lineStandaloneKeys: Array<{ lineIndex: number; key: string }> = [];
  let activeFence: string | null = null;

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex]!;
    const fenceNext = isFenceToggle(line, activeFence);
    if (fenceNext !== undefined) {
      activeFence = fenceNext;
      continue;
    }
    if (activeFence !== null) continue;
    const lineMatches = findLineMessageLinks(line, origins);
    if (!lineMatches.length) continue;
    const trimmed = line.trim();
    const isStandaloneLine = lineMatches.length === 1 && trimmed === lineMatches[0]!.raw;
    for (const hit of lineMatches) {
      const key = `${hit.conversation_id}\0${hit.message_id}`;
      if (isStandaloneLine) {
        lineStandaloneKeys.push({ lineIndex, key });
      }
      if (seenKeys.has(key)) continue;
      if (references.length >= maxCards) continue;
      seenKeys.add(key);
      references.push({
        conversation_id: hit.conversation_id,
        message_id: hit.message_id,
        thread_root_message_id: hit.thread_root_message_id,
        canonical_url: hit.canonical_url,
        standalone: isStandaloneLine,
      });
    }
  }

  const foldedLines = lineStandaloneKeys
    .filter(item => seenKeys.has(item.key))
    .map(item => item.lineIndex);

  return { references, foldedLines };
}

/** Replace bare current-IM message links with a neutral placeholder before preview truncation.
 *
 * Args:
 *   text: Full message text before 120-char slicing.
 *   allowedOrigins: Allowed current-IM origin strings.
 * Returns:
 *   Single-line sanitized preview text safe for server truncation and client localization.
 */
export function sanitizeMessagePreviewLinks(
  text: string,
  allowedOrigins: readonly string[],
): string {
  const origins = buildOriginSet(allowedOrigins);
  const lines = text.split(/\r?\n/);
  const outLines: string[] = [];
  let activeFence: string | null = null;

  for (const line of lines) {
    const fenceNext = isFenceToggle(line, activeFence);
    if (fenceNext !== undefined) {
      activeFence = fenceNext;
      outLines.push(line);
      continue;
    }
    if (activeFence !== null) {
      outLines.push(line);
      continue;
    }
    const hits = findLineMessageLinks(line, origins);
    if (!hits.length) {
      outLines.push(line);
      continue;
    }
    let cursor = 0;
    let replaced = '';
    for (const hit of hits) {
      replaced += line.slice(cursor, hit.start) + MESSAGE_LINK_PLACEHOLDER;
      cursor = hit.end;
    }
    replaced += line.slice(cursor);
    outLines.push(replaced);
  }

  return outLines.join(' ').replace(/\s+/g, ' ').trim();
}

type PreviewItem = ChatResult<'resolveMessagePreviews'>['items'][number];

function isAccessDeniedError(err: unknown): boolean {
  const code = (err as { statusCode?: unknown } | null)?.statusCode;
  return code === 403 || code === 404;
}

function clampExcerpt(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= MAX_EXCERPT_CHARS) return normalized;
  return `${normalized.slice(0, MAX_EXCERPT_CHARS - 1)}…`;
}

/** Resolve batched message reference previews strictly scoped by viewer read access.
 *
 * Args:
 *   ctx: Center IM service context.
 *   principal: Authenticated human user.
 *   references: Requested `{ conversation_id, message_id }` items (1..20).
 *   formatMentions: Mention-tag resolver matching conversation list projection.
 * Returns:
 *   Ordered deduplicated preview results with `avatar_version` attached on authorized actors.
 */
export function resolveMessagePreviews(
  ctx: ImContext,
  principal: Row,
  references: ReadonlyArray<{ conversation_id: string; message_id: string }>,
  formatMentions: (content: string, members: Row[]) => string,
): ChatResult<'resolveMessagePreviews'> {
  const deduped: Array<{ conversation_id: string; message_id: string; key: string }> = [];
  const seen = new Set<string>();
  for (const ref of references) {
    const key = `${ref.conversation_id}\0${ref.message_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push({ conversation_id: ref.conversation_id, message_id: ref.message_id, key });
  }

  const byConversation = new Map<string, string[]>();
  for (const item of deduped) {
    const list = byConversation.get(item.conversation_id);
    if (list) list.push(item.message_id);
    else byConversation.set(item.conversation_id, [item.message_id]);
  }

  const origins = allowedBrowserOrigins(ctx.publicUrl);
  const resultsByKey = new Map<string, PreviewItem>();

  for (const [conversationId, messageIds] of byConversation) {
    try {
      ctx.messaging.access(principal, conversationId, undefined, 'read');
    } catch (err) {
      if (isAccessDeniedError(err)) {
        for (const messageId of messageIds) {
          resultsByKey.set(`${conversationId}\0${messageId}`, {
            conversation_id: conversationId,
            message_id: messageId,
            status: 'restricted',
          });
        }
        continue;
      }
      throw err;
    }

    const conversation = ctx.messaging.conversation(conversationId, principal.id);
    const participants: Row[] = Array.isArray(conversation.participants) ? conversation.participants : [];
    const conversationTitle = typeof conversation.title === 'string' ? conversation.title : '';
    const conversationType: 'direct' | 'group' = conversation.type === 'direct' ? 'direct' : 'group';

    const metaRows = new Map(
      all(
        ctx.db,
        `SELECT m.id, m.sender_type, m.delivery_status, m.system_notice_json,
           mi.preview_title AS interactive_title, mi.search_text AS interactive_search_text,
           mi.message_id IS NOT NULL AS has_interactive,
           EXISTS(SELECT 1 FROM credential_requests cr WHERE cr.message_id = m.id) AS has_credential_request
         FROM json_each(?) req
         JOIN messages m ON m.id = req.value
         LEFT JOIN message_interactive mi ON mi.message_id = m.id
         WHERE m.conversation_id = ?`,
        JSON.stringify(messageIds),
        conversationId,
      ).map(row => [String(row.id), row]),
    );

    const eligibleIds: string[] = [];
    for (const messageId of messageIds) {
      const meta = metaRows.get(messageId);
      if (
        !meta
        || meta.sender_type === 'system'
        || meta.system_notice_json != null
        || Number(meta.has_credential_request) === 1
        || !['completed', 'sent', 'pending'].includes(String(meta.delivery_status))
      ) {
        resultsByKey.set(`${conversationId}\0${messageId}`, {
          conversation_id: conversationId,
          message_id: messageId,
          status: 'unavailable',
        });
        continue;
      }
      eligibleIds.push(messageId);
    }

    if (!eligibleIds.length) continue;

    const projected = ctx.messaging.records.historyPage(conversationId, eligibleIds, true, principal.id);
    const projectedById = new Map(projected.map(m => [m.id, m]));

    // Hydrate byte sizes for IM-hosted attachments/images in one query per conversation.
    const mediaIds = new Set<string>();
    for (const msg of projected) {
      for (const att of msg.attachments ?? []) {
        const url = att.url ?? '';
        const match = ATTACHMENT_MEDIA_RE.exec(url);
        if (match && match[1] === conversationId) mediaIds.add(match[2]!);
      }
    }
    const mediaSizes = new Map<string, number>();
    if (mediaIds.size > 0) {
      for (const row of all(
        ctx.db,
        `SELECT image_id, byte_size FROM message_images WHERE conversation_id = ? AND image_id IN (SELECT value FROM json_each(?))`,
        conversationId,
        JSON.stringify([...mediaIds]),
      )) {
        if (typeof row.byte_size === 'number') mediaSizes.set(String(row.image_id), row.byte_size);
      }
    }

    for (const messageId of eligibleIds) {
      const msg = projectedById.get(messageId);
      const meta = metaRows.get(messageId);
      if (!msg || !meta || (msg.sender.type !== 'user' && msg.sender.type !== 'agent')) {
        resultsByKey.set(`${conversationId}\0${messageId}`, {
          conversation_id: conversationId,
          message_id: messageId,
          status: 'unavailable',
        });
        continue;
      }
      const isInteractive = Boolean(meta.has_interactive);
      const readable = formatMentions(msg.content ?? '', participants);
      const sanitized = sanitizeMessagePreviewLinks(readable, origins);
      const interactiveFallback = isInteractive
        ? (String(meta.interactive_title ?? '').trim() || String(meta.interactive_search_text ?? '').trim())
        : '';
      const stickerFallback = msg.sticker ? formatStickerPreview(msg.sticker, 'zh') : '';
      const annotationFallback = !sanitized && msg.attachment_annotations?.length
        ? summarizeBatchAnnotations(msg.attachment_annotations, MAX_EXCERPT_CHARS)
        : '';
      const excerpt = clampExcerpt(sanitized || stickerFallback || annotationFallback || interactiveFallback);

      const attachments = (msg.attachments ?? [])
        .filter((att): att is typeof att & { url: string } => typeof att.url === 'string' && att.url.length > 0)
        .map(att => {
        const contentType = att.content_type ?? null;
        const match = ATTACHMENT_MEDIA_RE.exec(att.url);
        const size = match && match[1] === conversationId ? mediaSizes.get(match[2]!) ?? null : null;
        return {
          url: att.url,
          content_type: contentType,
          file_name: att.file_name ?? null,
          ...(size !== null ? { size } : {}),
          is_image: Boolean(contentType && RASTER_IMAGE_TYPES.has(contentType.toLowerCase())),
        };
      });

      resultsByKey.set(`${conversationId}\0${messageId}`, {
        conversation_id: conversationId,
        message_id: messageId,
        status: 'available',
        conversation_title: conversationTitle,
        conversation_type: conversationType,
        thread_root_message_id: msg.thread_root_message_id ?? null,
        sender: {
          type: msg.sender.type,
          id: msg.sender.id,
          ...(msg.sender.user_id !== undefined ? { user_id: msg.sender.user_id } : {}),
          display_name: (msg.sender.display_name ?? '').trim() || msg.sender.id,
          ...(msg.sender.avatar_id !== undefined ? { avatar_id: msg.sender.avatar_id } : {}),
          ...(msg.sender.role !== undefined ? { role: msg.sender.role } : {}),
          ...(msg.sender.avatar_variant !== undefined ? { avatar_variant: msg.sender.avatar_variant } : {}),
        },
        content_excerpt: excerpt,
        ...(msg.sticker ? { sticker: msg.sticker } : {}),
        created_at: msg.created_at,
        attachments,
        is_interactive: isInteractive,
      });
    }
  }

  const items = deduped.map(item => resultsByKey.get(item.key)!);
  return attachHumanAvatars(ctx.db, { items });
}
