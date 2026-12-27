import type { DatabaseSync } from 'node:sqlite';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import type { ChatResult } from '@nano/product-contracts/im-chat-http';
import { formatStickerPreview, type MessageSticker } from '@nano/product-contracts';
import { summarizeBatchAnnotations } from './annotation-text.js';

type Item = ChatResult<'reconcileReadHistory'>['items'][number];
type MarkdownNode = {
  type: string; value?: string; children?: MarkdownNode[];
  position?: {start: {offset?: number}; end: {offset?: number}};
};
type StoredText = {
  id: string; root_id: string | null; author: string; content: string; sticker_json: string | null;
  attachment_annotation_json: string | null;
  sender_user_id: string | null; sender_type: 'user' | 'agent'; created_at: string; position: number;
};
const mentionTag = /<mention\s+type="user"\s+target_id="([^"]+)"\s*\/>/g;
const markdownOptions = {extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()]};

function withoutMedia(text: string): string {
  // Bare media URLs can also occur in literal Markdown text and code blocks.
  return text.replace(/(?:data:[\w.+/-]*(?:;[^,\s]+)*,[^\s<>"'`]*|(?:file:\/\/|blob:)[^\s<>"'`]+|(?:https?:\/\/[^/\s<>"'`]+)?\/im\/v1\/conversations\/[^/\s]+\/(?:images|attachments)\/[^\s<>"'`]+)/gi, '');
}

function markdownText(node: MarkdownNode, names: ReadonlyMap<string, string>): string {
  switch (node.type) {
    case 'text':
    case 'code':
    case 'inlineCode':
      return withoutMedia(node.value ?? '');
    case 'html': {
      const tag = /^<mention\s+type="user"\s+target_id="([^"]+)"\s*\/>$/.exec(node.value ?? '');
      if (tag) return '@' + (names.get(tag[1]!) ?? 'unknown');
      // React Markdown renders ordinary HTML as literal text in chat. Drop media tags
      // and protected sources while preserving technical text such as <section>.
      return withoutMedia((node.value ?? '').replace(/<\/?(?:img|picture|audio|video|source|iframe)\b[^>]*>/gi, ''));
    }
    case 'break': return '\n';
    case 'image':
    case 'imageReference':
    case 'definition': return '';
  }
  const children = node.children?.map(child => markdownText(child, names)) ?? [];
  if (node.type === 'root' || node.type === 'blockquote' || node.type === 'listItem')
    return children.filter(value => value.trim()).join('\n\n');
  if (node.type === 'tableRow') return children.join('\t');
  if (node.type === 'list' || node.type === 'table') return children.join('\n');
  return children.join('');
}

function humanText(content: string, names: ReadonlyMap<string, string>): string {
  // Human bubbles only style code and bold. Use source offsets to remove media and link destinations
  // without applying Agent-only Markdown semantics to ordinary human text such as "#123" and "1. text".
  if (content.includes('[') || content.includes('<')) {
    let end = 0;
    const parts: string[] = [];
    function collect(node: MarkdownNode) {
      const mediaTag = node.type === 'html' && /^<\/?(?:img|video|audio|source|picture|iframe)\b/i.test(node.value ?? '');
      if ((mediaTag || ['image','imageReference','link','linkReference','definition'].includes(node.type)) && node.position) {
        parts.push(content.slice(end, node.position.start.offset), markdownText(node, names));
        end = node.position.end.offset!;
      } else {
        node.children?.forEach(collect);
      }
    }
    collect(fromMarkdown(content, markdownOptions));
    content = parts.join('') + content.slice(end);
  }
  return withoutMedia(content.replace(mentionTag, (_, id: string) => '@' + (names.get(id) ?? 'unknown'))
    .replace(/`([^`]+)`|\*\*([^*]+)\*\*/g, (_, code: string | undefined, bold: string) => code ?? bold)).trim();
}

function visibleText(row: StoredText, names: ReadonlyMap<string, string>): string {
  const content = row.content;
  if (row.sender_type === 'user') return humanText(content, names);
  // Avoid building a syntax tree for the common case of an ordinary text reply.
  if (/^[\p{L}\p{N} ,，。！？!?]+$/u.test(content)) return content.trim();
  return markdownText(fromMarkdown(content, markdownOptions), names)
    .replace(/[^\S\n]+\n/g, '\n').trim();
}

/** Project only stable, readable text; destinations and non-text message fields stay on the server.
 *
 * Args:
 *   db: Connection inside the same read transaction that checked conversation access.
 *   conversationId: Authorized conversation.
 *   ids: At most 50 client-selected IDs, in the response order.
 *   includeAuthor: The client and host support the optional IM author fields.
 *
 * Returns:
 *   One item per requested ID. Inaccessible, missing and non-text records have the same null result.
 */
export function readHistoryItems(db: DatabaseSync, conversationId: string, ids: string[], includeAuthor: boolean): Item[] {
  if (!ids.length) return [];
  const rows = db.prepare(`
    SELECT m.id, m.thread_root_id AS root_id, m.content, m.sticker_json, m.attachment_annotation_json, m.sender_type, m.created_at, m.rowid AS position,
      CASE WHEN m.sender_source_id IS NULL THEN m.sender_user_id END AS sender_user_id,
      coalesce(m.sender_display_name, CASE WHEN m.sender_source_id IS NOT NULL THEN '?' ELSE u.display_name END) AS author
    FROM messages m JOIN users u ON u.id=m.sender_user_id
    WHERE m.system_notice_json IS NULL AND m.conversation_id=? AND m.id IN (SELECT value FROM json_each(?))
      AND ((m.sender_type='agent' AND m.delivery_status='completed')
        OR (m.sender_type='user' AND m.delivery_status IN ('completed','sent','pending')))
      AND (m.thread_root_id IS NULL OR EXISTS (
        SELECT 1 FROM messages root JOIN conversations c ON c.id=root.conversation_id
        WHERE root.id=m.thread_root_id AND root.conversation_id=m.conversation_id AND c.external_source IS NULL
          AND root.thread_root_id IS NULL AND root.sender_type IN ('user','agent')
          AND root.delivery_status IN ('completed','sent','pending')))
  `).all(conversationId, JSON.stringify(ids)) as unknown as StoredText[];
  const names = new Map<string, string>();
  if (rows.some(row => row.content.includes('<mention'))) {
    const people = db.prepare(`SELECT u.id,u.display_name FROM conversation_participants cp
      JOIN users u ON u.id=cp.user_id WHERE cp.conversation_id=?`).all(conversationId);
    for (const person of people) names.set(String(person.id), String(person.display_name));
  }
  const messages = new Map<string, NonNullable<Item['message']>>();
  for (const row of rows) {
    let text = visibleText(row, names);
    if (!text && row.sticker_json) {
      try { text = formatStickerPreview(JSON.parse(row.sticker_json) as MessageSticker, 'zh'); } catch { text = '[贴纸]'; }
    }
    if (!text && row.attachment_annotation_json) {
      text = summarizeBatchAnnotations(row.attachment_annotation_json);
    }
    if (!text) continue;
    messages.set(row.id, {
      id:row.id, root_id:row.root_id, author:row.author, created_at:row.created_at, position:row.position, text,
      // An external sender can share the receiving IM account's ID. Keep only its visible name.
      ...(includeAuthor && row.sender_user_id ? {sender_user_id:row.sender_user_id, sender_type:row.sender_type} : {}),
    });
  }
  return ids.map(id => ({id, message: messages.get(id) ?? null}));
}
