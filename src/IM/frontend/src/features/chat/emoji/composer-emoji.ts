import {
  findInlineEmojiById,
  parseInlineEmojiSegments,
} from "@nano/product-contracts/default-emojis";
import {
  resolveTaskLinkSpans,
  type DraftTaskLink,
} from "../components/composer-task-links";

/**
 * Snapshot-only UTF-16 slot (`IDEOGRAPHIC SPACE`) retained for backward compatibility with
 * stored `ComposerSnapshot` drafts. The Tiptap editor renders native `InlineEmojiNode` atoms
 * without placing `\u3000` in the editor DOM.
 */
export const COMPOSER_EMOJI_PLACEHOLDER = "\u3000";

export type DraftEmoji = {
  /** Canonical built-in inline emoji id, e.g. `"smile"`. */
  id: string;
  /** Canonical token serialized on send / copy, e.g. `"[微笑]"` or `":smile:"`. */
  token: string;
  /** Inclusive UTF-16 start offset in `draft`. */
  start: number;
  /** Exclusive UTF-16 end offset in `draft` (`end === start + 1`). */
  end: number;
};

/**
 * Resolve valid, sorted, non-overlapping WYSIWYG inline emoji spans against `text`.
 * Spans overlapping any resolved `taskLinks` are skipped.
 */
export function resolveDraftEmojiSpans(
  text: string,
  emojis: readonly DraftEmoji[] = [],
  taskLinks: readonly DraftTaskLink[] = [],
): DraftEmoji[] {
  if (!text || emojis.length === 0) return [];
  const resolvedLinks = taskLinks.length > 0 ? resolveTaskLinkSpans(text, taskLinks) : [];
  const valid: DraftEmoji[] = [];
  for (const item of emojis) {
    if (!item || typeof item.id !== "string" || typeof item.token !== "string") continue;
    if (!findInlineEmojiById(item.id)) continue;
    const start = item.start;
    const end = item.end;
    if (
      typeof start !== "number" ||
      typeof end !== "number" ||
      start < 0 ||
      end !== start + COMPOSER_EMOJI_PLACEHOLDER.length ||
      end > text.length
    ) {
      continue;
    }
    if (text.slice(start, end) !== COMPOSER_EMOJI_PLACEHOLDER) continue;
    if (resolvedLinks.some((link) => start < link.end && end > link.start)) continue;
    valid.push({ id: item.id, token: item.token, start, end });
  }
  valid.sort((a, b) => a.start - b.start);
  const occupied: DraftEmoji[] = [];
  for (const span of valid) {
    if (occupied.some((item) => span.start < item.end && span.end > item.start)) continue;
    occupied.push(span);
  }
  return occupied;
}

/**
 * Serialize WYSIWYG `DraftEmoji` placeholder slots in `text` back into canonical readable tokens
 * (e.g. `[微笑]` / `:smile:`). Used for sidebar `[草稿]` previews.
 */
export function serializeDraftEmojisToText(
  text: string,
  emojis: readonly DraftEmoji[] = [],
  taskLinks: readonly DraftTaskLink[] = [],
): string {
  const spans = resolveDraftEmojiSpans(text, emojis, taskLinks);
  if (spans.length === 0) return text;
  let out = "";
  let last = 0;
  for (const span of spans) {
    if (span.start > last) out += text.slice(last, span.start);
    out += span.token;
    last = span.end;
  }
  if (last < text.length) out += text.slice(last);
  return out;
}

/**
 * Hydrate plain text (e.g. pasted text containing `[微笑]` / `:smile:`) into snapshot
 * `COMPOSER_EMOJI_PLACEHOLDER` slots + `DraftEmoji` spans while skipping code spans and URLs.
 */
export function hydrateTextWithInlineEmojis(rawText: string): {
  text: string;
  emojis: DraftEmoji[];
} {
  if (!rawText || (!rawText.includes("[") && !rawText.includes(":"))) {
    return { text: rawText, emojis: [] };
  }
  const segments = parseInlineEmojiSegments(rawText);
  let hasEmoji = false;
  for (const seg of segments) {
    if (seg.kind === "emoji") {
      hasEmoji = true;
      break;
    }
  }
  if (!hasEmoji) return { text: rawText, emojis: [] };

  let text = "";
  const emojis: DraftEmoji[] = [];
  for (const seg of segments) {
    if (seg.kind === "emoji") {
      const start = text.length;
      text += COMPOSER_EMOJI_PLACEHOLDER;
      emojis.push({
        id: seg.emoji.id,
        token: seg.raw,
        start,
        end: start + COMPOSER_EMOJI_PLACEHOLDER.length,
      });
    } else {
      text += seg.text;
    }
  }
  return { text, emojis };
}
