import {
  findAtomicEmojiRangeBeforeCaret,
  findInlineEmojiById,
  parseInlineEmojiSegments,
} from "@nano/product-contracts/default-emojis";
import {
  reconcileDraftMentions,
  type DraftMention,
} from "../components/composer-mentions";
import {
  resolveTaskLinkSpans,
  shiftTaskLinksForEdit,
  type DraftTaskLink,
} from "../components/composer-task-links";

/**
 * Single UTF-16 width-matched placeholder (`IDEOGRAPHIC SPACE`, exact full-width CJK `1em` square)
 * hosting a WYSIWYG inline Crewden emoji graphic inside the composer textarea + highlight-mirror overlay.
 *
 * Unlike `U+2003` (which Helvetica Neue renders narrower at ~0.83em), `U+3000` renders at a true
 * `1.00em` advance width matching CJK characters so adjacent `1em` emoji icons never overlap and
 * caret geometry stays 100% aligned with `.chat-composer-highlight-mirror`.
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

export interface ComposerEmojiEditResult {
  draft: string;
  mentions: DraftMention[];
  taskLinks: DraftTaskLink[];
  emojis: DraftEmoji[];
  cursor: number;
}

/**
 * Resolve valid, sorted, non-overlapping WYSIWYG inline emoji spans against `text`.
 * Spans overlapping any resolved `taskLinks` (which start with `\u2003\u2060`) are skipped.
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
 * Shift tracked `DraftEmoji` spans across a known programmatic replacement
 * (`[editStart, editEnd)` in `prevText` replaced by content whose length delta is `delta`).
 */
export function shiftEmojisForEdit(
  prevText: string,
  prevEmojis: readonly DraftEmoji[],
  editStart: number,
  editEnd: number,
  delta: number,
  nextText: string,
  nextTaskLinks: readonly DraftTaskLink[] = [],
): DraftEmoji[] {
  const spans = resolveDraftEmojiSpans(prevText, prevEmojis);
  if (spans.length === 0) return [];
  const next: DraftEmoji[] = [];
  for (const span of spans) {
    let start: number;
    let end: number;
    if (span.end <= editStart) {
      start = span.start;
      end = span.end;
    } else if (span.start >= editEnd) {
      start = span.start + delta;
      end = span.end + delta;
    } else {
      continue;
    }
    if (start >= 0 && end <= nextText.length && nextText.slice(start, end) === COMPOSER_EMOJI_PLACEHOLDER) {
      next.push({ id: span.id, token: span.token, start, end });
    }
  }
  return resolveDraftEmojiSpans(nextText, next, nextTaskLinks);
}

/**
 * Reconcile tracked `DraftEmoji` spans across an arbitrary textarea edit (`prevText -> nextText`).
 */
export function reconcileDraftEmojis(
  prevText: string,
  nextText: string,
  prevEmojis: readonly DraftEmoji[],
  nextCursor?: number,
  nextTaskLinks: readonly DraftTaskLink[] = [],
): DraftEmoji[] {
  const spans = resolveDraftEmojiSpans(prevText, prevEmojis);
  if (spans.length === 0) return [];
  if (prevText === nextText) return resolveDraftEmojiSpans(nextText, spans, nextTaskLinks);

  const minLen = Math.min(prevText.length, nextText.length);
  const delta = nextText.length - prevText.length;
  const prefixCap =
    typeof nextCursor === "number"
      ? Math.min(minLen, Math.max(0, Math.min(nextCursor, nextText.length) - Math.max(0, delta)))
      : minLen;

  let prefixLen = 0;
  while (prefixLen < prefixCap && prevText[prefixLen] === nextText[prefixLen]) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  const maxSuffix = minLen - prefixLen;
  while (
    suffixLen < maxSuffix &&
    prevText[prevText.length - 1 - suffixLen] === nextText[nextText.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  const prevEditEnd = prevText.length - suffixLen;
  const next: DraftEmoji[] = [];
  for (const span of spans) {
    let start: number;
    let end: number;
    if (span.end <= prefixLen) {
      start = span.start;
      end = span.end;
    } else if (span.start >= prevEditEnd) {
      start = span.start + delta;
      end = span.end + delta;
    } else {
      continue;
    }
    if (start >= 0 && end <= nextText.length && nextText.slice(start, end) === COMPOSER_EMOJI_PLACEHOLDER) {
      next.push({ id: span.id, token: span.token, start, end });
    }
  }
  return resolveDraftEmojiSpans(nextText, next, nextTaskLinks);
}

/**
 * Serialize WYSIWYG `DraftEmoji` placeholder slots in `text` back into canonical readable tokens
 * (e.g. `[微笑]` / `:smile:`). Used for clipboard copy/cut and sidebar `[草稿]` previews.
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
 * Serialize a `[selStart, selEnd)` slice of `draft` for clipboard copy/cut so copied inline emoji
 * atoms always land on the clipboard as canonical `[微笑]` / `:smile:` text.
 */
export function serializeDraftSelectionForClipboard(
  draft: string,
  emojis: readonly DraftEmoji[],
  taskLinks: readonly DraftTaskLink[],
  selStart: number,
  selEnd: number,
): string | null {
  const start = Math.max(0, Math.min(selStart, draft.length));
  const end = Math.max(start, Math.min(selEnd, draft.length));
  if (end <= start) return null;
  const spans = resolveDraftEmojiSpans(draft, emojis, taskLinks);
  const overlapping = spans.filter((span) => span.start >= start && span.end <= end);
  if (overlapping.length === 0) return null;
  const slice = draft.slice(start, end);
  const relative = overlapping.map((span) => ({
    ...span,
    start: span.start - start,
    end: span.end - start,
  }));
  return serializeDraftEmojisToText(slice, relative);
}

/**
 * Hydrate plain text (e.g. pasted clipboard text containing `[微笑]` / `:smile:`) into WYSIWYG
 * `COMPOSER_EMOJI_PLACEHOLDER` slots + `DraftEmoji` spans while skipping code spans, links, and URLs.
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

/**
 * Insert a WYSIWYG inline emoji atom (`COMPOSER_EMOJI_PLACEHOLDER` + tracked `DraftEmoji`) at the
 * current caret/selection while preserving all bound `@mention`, `taskLink`, and `emoji` offsets.
 */
export function insertInlineEmojiAtSelection(params: {
  draft: string;
  draftMentions: readonly DraftMention[];
  draftTaskLinks: readonly DraftTaskLink[];
  draftEmojis?: readonly DraftEmoji[];
  selectionStart: number;
  selectionEnd: number;
  emojiId: string;
  token: string;
}): ComposerEmojiEditResult {
  const { draft, draftMentions, draftTaskLinks, draftEmojis = [], emojiId, token } = params;
  const start = Math.max(0, Math.min(params.selectionStart, draft.length));
  const end = Math.max(start, Math.min(params.selectionEnd, draft.length));
  const slot = COMPOSER_EMOJI_PLACEHOLDER;
  const nextDraft = `${draft.slice(0, start)}${slot}${draft.slice(end)}`;
  const cursor = start + slot.length;
  const delta = slot.length - (end - start);

  const nextMentions = reconcileDraftMentions(draft, nextDraft, [...draftMentions]);
  const resolvedTaskLinks = resolveTaskLinkSpans(draft, draftTaskLinks);
  const nextTaskLinks = shiftTaskLinksForEdit(
    draft,
    resolvedTaskLinks,
    start,
    end,
    delta,
    nextDraft,
  );
  const shiftedEmojis = shiftEmojisForEdit(
    draft,
    draftEmojis,
    start,
    end,
    delta,
    nextDraft,
    nextTaskLinks,
  );
  const nextEmojis = resolveDraftEmojiSpans(
    nextDraft,
    [...shiftedEmojis, { id: emojiId, token, start, end: cursor }],
    nextTaskLinks,
  );

  return {
    draft: nextDraft,
    mentions: nextMentions,
    taskLinks: nextTaskLinks,
    emojis: nextEmojis,
    cursor,
  };
}

/**
 * Insert plain text (hydrating any non-code inline emoji tokens into WYSIWYG atoms) at the current
 * selection while preserving surrounding `@mention`, `taskLink`, and `emoji` spans.
 */
export function insertHydratedPasteAtSelection(params: {
  draft: string;
  draftMentions: readonly DraftMention[];
  draftTaskLinks: readonly DraftTaskLink[];
  draftEmojis: readonly DraftEmoji[];
  selectionStart: number;
  selectionEnd: number;
  pastedText: string;
}): ComposerEmojiEditResult | null {
  // HTML <textarea> DOM normalizes CR/CRLF to LF; align React draft & span offsets before hydrating.
  const normalizedPaste = params.pastedText.replace(/\r\n?/g, "\n");
  const hydrated = hydrateTextWithInlineEmojis(normalizedPaste);
  if (hydrated.emojis.length === 0) return null;

  const { draft, draftMentions, draftTaskLinks, draftEmojis } = params;
  const start = Math.max(0, Math.min(params.selectionStart, draft.length));
  const end = Math.max(start, Math.min(params.selectionEnd, draft.length));
  const nextDraft = `${draft.slice(0, start)}${hydrated.text}${draft.slice(end)}`;
  const cursor = start + hydrated.text.length;
  const delta = hydrated.text.length - (end - start);

  const nextMentions = reconcileDraftMentions(draft, nextDraft, [...draftMentions]);
  const resolvedTaskLinks = resolveTaskLinkSpans(draft, draftTaskLinks);
  const nextTaskLinks = shiftTaskLinksForEdit(
    draft,
    resolvedTaskLinks,
    start,
    end,
    delta,
    nextDraft,
  );
  const shiftedEmojis = shiftEmojisForEdit(
    draft,
    draftEmojis,
    start,
    end,
    delta,
    nextDraft,
    nextTaskLinks,
  );
  const insertedEmojis = hydrated.emojis.map((item) => ({
    ...item,
    start: item.start + start,
    end: item.end + start,
  }));
  const nextEmojis = resolveDraftEmojiSpans(
    nextDraft,
    [...shiftedEmojis, ...insertedEmojis],
    nextTaskLinks,
  );

  return {
    draft: nextDraft,
    mentions: nextMentions,
    taskLinks: nextTaskLinks,
    emojis: nextEmojis,
    cursor,
  };
}

/**
 * Atomically delete a single built-in inline emoji token (either a manually typed `[微笑]`/`:smile:`
 * token or a WYSIWYG placeholder) immediately before a collapsed caret, shifting surrounding spans.
 */
export function tryAtomicEmojiBackspace(params: {
  draft: string;
  draftMentions: readonly DraftMention[];
  draftTaskLinks: readonly DraftTaskLink[];
  draftEmojis?: readonly DraftEmoji[];
  selectionStart: number;
  selectionEnd: number;
}): ComposerEmojiEditResult | null {
  const { draft, draftMentions, draftTaskLinks, draftEmojis = [], selectionStart, selectionEnd } = params;
  if (selectionStart !== selectionEnd) return null;

  const resolvedTaskLinks = resolveTaskLinkSpans(draft, draftTaskLinks);
  const resolvedEmojis = resolveDraftEmojiSpans(draft, draftEmojis, resolvedTaskLinks);
  const atomBefore = resolvedEmojis.find((item) => item.end === selectionStart);
  const range = atomBefore
    ? { start: atomBefore.start, end: atomBefore.end }
    : findAtomicEmojiRangeBeforeCaret(draft, selectionStart);
  if (!range) return null;

  const nextDraft = `${draft.slice(0, range.start)}${draft.slice(range.end)}`;
  const delta = -(range.end - range.start);
  const nextMentions = reconcileDraftMentions(draft, nextDraft, [...draftMentions]);
  const nextTaskLinks = shiftTaskLinksForEdit(
    draft,
    resolvedTaskLinks,
    range.start,
    range.end,
    delta,
    nextDraft,
  );
  const nextEmojis = shiftEmojisForEdit(
    draft,
    resolvedEmojis,
    range.start,
    range.end,
    delta,
    nextDraft,
    nextTaskLinks,
  );

  return {
    draft: nextDraft,
    mentions: nextMentions,
    taskLinks: nextTaskLinks,
    emojis: nextEmojis,
    cursor: range.start,
  };
}
