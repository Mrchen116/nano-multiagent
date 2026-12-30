import { prepared } from './context.js';
import type { DatabaseSync } from 'node:sqlite';
import { stickerSearchText, type MessageSticker } from '@nano/product-contracts';
import { extractAnnotationSearchText } from './annotation-text.js';

function messageSearchSource(
  content: string,
  stickerJson: string | null | undefined,
  annotationJson?: string | null | undefined,
): string {
  const parts: string[] = [];
  if (content) parts.push(content);
  if (stickerJson) {
    try {
      const sticker = JSON.parse(stickerJson) as MessageSticker;
      const text = stickerSearchText(sticker);
      if (text) parts.push(text);
    } catch {
      // Ignore malformed sticker payload.
    }
  }
  const annotationText = extractAnnotationSearchText(annotationJson);
  if (annotationText) parts.push(annotationText);
  return parts.join(' ');
}

/** Current tokenizer version stored in `messages_fts_meta` for automatic rebuilds. */
export const MESSAGE_FTS_TOKENIZER_VERSION = 'v3';

/** Default maximum character length for Agent `search_messages` hit snippets. */
export const SEARCH_SNIPPET_LIMIT = 1200;

const HAN_CHAR_RE = /\p{Script=Han}/u;
const HAN_ONLY_RE = /^\p{Script=Han}+$/u;
const HAN_TO_OTHER_RE = /(\p{Script=Han})([^\p{Script=Han}\s])/gu;
const OTHER_TO_HAN_RE = /([^\p{Script=Han}\s])(\p{Script=Han})/gu;
const NON_WORD_SPLIT_RE = /[^\p{L}\p{N}]+/u;
const EXACT_SPECIAL_SYMBOL_RE = /[@#$%+=:<>\\/]|(?:\S\.\S)/;

/** Tokenize bilingual (Han + Latin/digits) text into pure-TS FTS5 tokens.
 *
 * Splits on punctuation/underscores, inserts boundaries between Han and non-Han
 * runs, and emits adjacent 2-grams for Han runs of length >= 2 so multi-character
 * Chinese queries match substrings inside continuous Han phrases without native
 * SQLite extensions.
 *
 * Args:
 *   text: Raw message or interactive card text.
 *
 * Returns:
 *   Ordered token list preserving term frequency for BM25 scoring.
 */
export function tokenizeSearchTokens(text: string): string[] {
  if (!text) return [];
  const normalized = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(HAN_TO_OTHER_RE, '$1 $2')
    .replace(OTHER_TO_HAN_RE, '$1 $2');
  const rawParts = normalized.split(NON_WORD_SPLIT_RE).filter(Boolean);
  const tokens: string[] = [];
  for (const part of rawParts) {
    if (HAN_ONLY_RE.test(part)) {
      const chars = Array.from(part);
      if (chars.length === 1) {
        tokens.push(chars[0]!);
      } else {
        for (let i = 0; i < chars.length - 1; i++) {
          tokens.push(chars[i]! + chars[i + 1]!);
        }
      }
    } else {
      tokens.push(part);
    }
  }
  return tokens;
}

/** Serialize bilingual search tokens into space-delimited text for `messages_fts`.
 *
 * Args:
 *   text: Raw message or interactive card text.
 *
 * Returns:
 *   Space-separated normalized token string.
 */
export function tokenizeSearchText(text: string): string {
  return tokenizeSearchTokens(text).join(' ');
}

export interface LexicalQueryPlan {
  ftsQuery: string | null;
  exactOnly: boolean;
  fallbackLiteral: boolean;
  highlightTerms: string[];
}

function hasIsolatedSingleHan(text: string): boolean {
  const normalized = text
    .normalize('NFKC')
    .replace(HAN_TO_OTHER_RE, '$1 $2')
    .replace(OTHER_TO_HAN_RE, '$1 $2');
  for (const part of normalized.split(NON_WORD_SPLIT_RE)) {
    if (part && HAN_ONLY_RE.test(part) && Array.from(part).length === 1) return true;
  }
  return false;
}

/** Analyze one query string into its FTS5 `AND` expression and literal fallback plan.
 *
 * Args:
 *   rawQuery: Single user/Agent query expression (not an array).
 *
 * Returns:
 *   Parsed FTS5 query, fallback flags, and terms for snippet centering.
 */
export function analyzeLexicalQuery(rawQuery: string): LexicalQueryPlan {
  const trimmed = rawQuery.trim();
  const tokens = tokenizeSearchTokens(trimmed);
  const uniqueTokens = [...new Set(tokens)];
  const escaped = uniqueTokens
    .map(token => token.replace(/["\u0000-\u001f]/g, '').trim())
    .filter(Boolean);
  const ftsQuery = escaped.length ? escaped.map(token => `"${token}"`).join(' AND ') : null;
  const hasWhitespace = /\s/.test(trimmed);
  const exactOnly = !hasWhitespace && (trimmed.includes('@') || trimmed.includes('://'));
  const fallbackLiteral =
    exactOnly ||
    !ftsQuery ||
    EXACT_SPECIAL_SYMBOL_RE.test(trimmed) ||
    hasIsolatedSingleHan(trimmed);
  const highlightTerms: string[] = [];
  if (trimmed) highlightTerms.push(trimmed.toLowerCase());
  for (const token of escaped) {
    if (token.length >= 2 || HAN_CHAR_RE.test(token)) highlightTerms.push(token);
  }
  return {
    ftsQuery: exactOnly ? null : ftsQuery,
    exactOnly,
    fallbackLiteral,
    highlightTerms: [...new Set(highlightTerms)],
  };
}

/** Synchronize one message row and its optional interactive card text into `messages_fts`.
 *
 * Args:
 *   db: Active IM SQLite database handle.
 *   messageId: Target message identifier in `messages`.
 */
export function syncMessageFts(db: DatabaseSync, messageId: string): void {
  const row = prepared(db,
      `SELECT m.rowid AS row_id, m.id, m.content, m.sticker_json, m.attachment_annotation_json, COALESCE(i.search_text, '') AS search_text
       FROM messages m
       LEFT JOIN message_interactive i ON i.message_id = m.id
       WHERE m.id = ?`,
    )
    .get(messageId) as
    | {
        row_id: number;
        id: string;
        content: string;
        sticker_json: string | null;
        attachment_annotation_json: string | null;
        search_text: string;
      }
    | undefined;
  if (!row) {
    prepared(db, 'DELETE FROM messages_fts WHERE message_id = ?').run(messageId);
    return;
  }
  prepared(db, 'DELETE FROM messages_fts WHERE rowid = ?').run(row.row_id);
  prepared(db,
    'INSERT INTO messages_fts(rowid, message_id, content_tokens, interactive_tokens) VALUES(?, ?, ?, ?)',
  ).run(
    row.row_id,
    row.id,
    tokenizeSearchText(messageSearchSource(row.content, row.sticker_json, row.attachment_annotation_json)),
    tokenizeSearchText(row.search_text),
  );
}

/** Synchronize a batch of message identifiers into `messages_fts`.
 *
 * Args:
 *   db: Active IM SQLite database handle.
 *   messageIds: Message identifiers created or updated in bulk.
 */
export function syncMessagesFts(db: DatabaseSync, messageIds: Iterable<string>): void {
  const select = db.prepare(
    `SELECT m.rowid AS row_id, m.id, m.content, m.sticker_json, m.attachment_annotation_json, COALESCE(i.search_text, '') AS search_text
     FROM messages m
     LEFT JOIN message_interactive i ON i.message_id = m.id
     WHERE m.id = ?`,
  );
  const delByRowid = db.prepare('DELETE FROM messages_fts WHERE rowid = ?');
  const delByMessageId = db.prepare('DELETE FROM messages_fts WHERE message_id = ?');
  const ins = db.prepare(
    'INSERT INTO messages_fts(rowid, message_id, content_tokens, interactive_tokens) VALUES(?, ?, ?, ?)',
  );
  for (const messageId of messageIds) {
    const row = select.get(messageId) as
      | {
          row_id: number;
          id: string;
          content: string;
          sticker_json: string | null;
          attachment_annotation_json: string | null;
          search_text: string;
        }
      | undefined;
    if (!row) {
      delByMessageId.run(messageId);
      continue;
    }
    delByRowid.run(row.row_id);
    ins.run(
      row.row_id,
      row.id,
      tokenizeSearchText(messageSearchSource(row.content, row.sticker_json, row.attachment_annotation_json)),
      tokenizeSearchText(row.search_text),
    );
  }
}

/** Ensure `messages_fts` matches the current tokenizer version and has no missing rows.
 *
 * Safe to invoke on every database open: rebuilds only on tokenizer version mismatch
 * and otherwise backfills only messages absent from `messages_fts`.
 *
 * Args:
 *   db: Active IM SQLite database handle with schema already applied.
 */
export function ensureMessageFtsIndex(db: DatabaseSync): void {
  const versionRow = db
    .prepare("SELECT value FROM messages_fts_meta WHERE key = 'tokenizer_version'")
    .get() as { value: string } | undefined;
  const ins = db.prepare(
    'INSERT INTO messages_fts(rowid, message_id, content_tokens, interactive_tokens) VALUES(?, ?, ?, ?)',
  );
  const runInTx = (fn: () => void) => {
    if (db.isTransaction) {
      fn();
      return;
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      fn();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  if (versionRow?.value !== MESSAGE_FTS_TOKENIZER_VERSION) {
    const rows = db
      .prepare(
        `SELECT m.rowid AS row_id, m.id, m.content, m.sticker_json, m.attachment_annotation_json, COALESCE(i.search_text, '') AS search_text
         FROM messages m
         LEFT JOIN message_interactive i ON i.message_id = m.id`,
      )
      .all() as {
      row_id: number;
      id: string;
      content: string;
      sticker_json: string | null;
      attachment_annotation_json: string | null;
      search_text: string;
    }[];
    runInTx(() => {
      db.exec('DELETE FROM messages_fts');
      for (const row of rows) {
        ins.run(
          row.row_id,
          row.id,
          tokenizeSearchText(messageSearchSource(row.content, row.sticker_json, row.attachment_annotation_json)),
          tokenizeSearchText(row.search_text),
        );
      }
      db.prepare("INSERT OR REPLACE INTO messages_fts_meta(key, value) VALUES('tokenizer_version', ?)").run(
        MESSAGE_FTS_TOKENIZER_VERSION,
      );
    });
    return;
  }
  const missing = db
    .prepare(
      `SELECT m.rowid AS row_id, m.id, m.content, m.sticker_json, m.attachment_annotation_json, COALESCE(i.search_text, '') AS search_text
       FROM messages m
       LEFT JOIN message_interactive i ON i.message_id = m.id
       WHERE NOT EXISTS (SELECT 1 FROM messages_fts f WHERE f.rowid = m.rowid)`,
    )
    .all() as {
    row_id: number;
    id: string;
    content: string;
    sticker_json: string | null;
    attachment_annotation_json: string | null;
    search_text: string;
  }[];
  if (!missing.length) return;
  runInTx(() => {
    // message_id is UNINDEXED in FTS5. Remove stale copies in one scan before
    // inserting any missing rowids, or an import scans its growing index per row.
    db.prepare('DELETE FROM messages_fts WHERE message_id IN (SELECT value FROM json_each(?))')
      .run(JSON.stringify(missing.map(row => row.id)));
    for (const row of missing) {
      ins.run(
        row.row_id,
        row.id,
        tokenizeSearchText(messageSearchSource(row.content, row.sticker_json, row.attachment_annotation_json)),
        tokenizeSearchText(row.search_text),
      );
    }
  });
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function clampStartSurrogate(text: string, index: number): number {
  if (index > 0 && index < text.length && isLowSurrogate(text.charCodeAt(index))) return index + 1;
  return index;
}

function clampEndSurrogate(text: string, index: number): number {
  if (index > 0 && index < text.length && isHighSurrogate(text.charCodeAt(index - 1))) return index - 1;
  return index;
}

/** Extract a bounded snippet window centered around the best query hit.
 *
 * Preserves the full text untouched when `content.length <= maxLength`. When truncated,
 * adds ellipsis markers (`…`) at clipped edges while strictly guaranteeing
 * `result.text.length <= maxLength`.
 *
 * Args:
 *   content: Full message body.
 *   queryTerms: Query expressions or highlight tokens to center on.
 *   maxLength: Maximum UTF-16 length of the returned snippet (default 1200).
 *
 * Returns:
 *   Snippet text and whether the message body was truncated.
 */
export function extractSnippetWindow(
  content: string,
  queryTerms: readonly string[],
  maxLength = SEARCH_SNIPPET_LIMIT,
): { text: string; truncated: boolean } {
  if (content.length <= maxLength) return { text: content, truncated: false };
  const lower = content.toLowerCase();
  let matchIndex = -1;
  for (const term of queryTerms) {
    const trimmed = term.trim().toLowerCase();
    if (!trimmed) continue;
    const pos = lower.indexOf(trimmed);
    if (pos >= 0) {
      matchIndex = pos;
      break;
    }
  }
  if (matchIndex < 0) {
    for (const term of queryTerms) {
      const tokens = tokenizeSearchTokens(term).filter(t => t.length >= 2 || HAN_CHAR_RE.test(t));
      for (const token of tokens) {
        const pos = lower.indexOf(token);
        if (pos >= 0 && (matchIndex < 0 || pos < matchIndex)) matchIndex = pos;
      }
      if (matchIndex >= 0) break;
    }
  }

  let start = 0;
  if (matchIndex >= Math.floor(maxLength * 0.25)) {
    start = Math.max(0, matchIndex - Math.floor(maxLength / 3));
    const snapWindow = content.slice(start, Math.min(content.length, start + 40));
    const boundary = snapWindow.search(/[\s\n]/);
    if (boundary > 0 && start + boundary + 1 <= matchIndex) {
      start = start + boundary + 1;
    }
  }
  start = clampStartSurrogate(content, start);
  const leading = start > 0 ? '…' : '';
  const availableWithTrailing = Math.max(1, maxLength - leading.length - 1);
  let end = Math.min(content.length, start + (maxLength - leading.length));
  let trailing = '';
  if (end < content.length) {
    trailing = '…';
    end = Math.min(content.length, start + availableWithTrailing);
    const tailSlice = content.slice(Math.max(start, end - 40), end);
    const lastSpace = Math.max(tailSlice.lastIndexOf(' '), tailSlice.lastIndexOf('\n'));
    if (lastSpace > 0 && Math.max(start, end - 40) + lastSpace > matchIndex + 10) {
      end = Math.max(start, end - 40) + lastSpace;
    }
  }
  end = clampEndSurrogate(content, end);
  if (end < start) end = start;
  const snippet = `${leading}${content.slice(start, end)}${trailing}`;
  return { text: snippet, truncated: true };
}
