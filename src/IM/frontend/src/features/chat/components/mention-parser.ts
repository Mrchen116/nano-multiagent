/** Shared parsing and name resolution for user_id mention tags. */

import {
  MENTION_TRIGGER_RE,
  resolveMentionSpans,
  trimDraftWithMentions,
  type DraftMention,
} from "./composer-mentions";
import {
  resolveDraftEmojiSpans,
  type DraftEmoji,
} from "../emoji/composer-emoji";
import {
  formatTaskLinkMarkdown,
  getTaskLinkCanonicalTitle,
  resolveTaskLinkSpans,
  trimDraftWithEntities,
  type DraftTaskLink,
} from "./composer-task-links";

export {
  resolveMentionSpans,
  resolveTaskLinkSpans,
  trimDraftWithEntities,
  trimDraftWithMentions,
  type DraftMention,
  type DraftTaskLink,
};

export type TextSegment = { kind: "text"; text: string };
export type MentionSegment = { kind: "mention"; type: "user"; target_id: string };
export type Segment = TextSegment | MentionSegment;

// Shared regex source for mention tags — exported so remark-mention.ts can
// build its own variants (global / non-global) from the same authoritative
// pattern and avoid format-drift between the two parsers.
export const MENTION_TAG_RE_SOURCE =
  /<mention\s+type="(user)"\s+target_id="([^"]+)"\s*\/>/;

// Matches the single user mention format used by every chat participant.
// Attribute order (type before target_id) matches what both the frontend picker
// and the agent prompt example produce.
const MENTION_TAG_RE = new RegExp(MENTION_TAG_RE_SOURCE.source, "g");

/**
 * Split message content into text and mention segments.
 *
 * Args:
 *   content: Raw message content string, may contain inline mention tags.
 *
 * Returns:
 *   Array of Segment objects in order. TextSegments have non-empty text.
 *   MentionSegments carry the type and target_id from the tag.
 *   Old-style @display_name text is not parsed — returned as plain text.
 */
export function parseMentions(content: string): Segment[] {
  if (!content) return [];

  const segments: Segment[] = [];
  let last = 0;
  let match: RegExpExecArray | null;

  // Reset lastIndex for global re-use safety.
  MENTION_TAG_RE.lastIndex = 0;

  while ((match = MENTION_TAG_RE.exec(content)) !== null) {
    if (match.index > last) {
      segments.push({ kind: "text", text: content.slice(last, match.index) });
    }
    const mentionType = match[1] as "user";
    const targetId = match[2];
    segments.push({ kind: "mention", type: mentionType, target_id: targetId });
    last = match.index + match[0].length;
  }

  if (last < content.length) {
    segments.push({ kind: "text", text: content.slice(last) });
  }

  return segments;
}

/** Resolve mention names consistently across rich text and plain previews. */
export function mentionDisplayName(targetId: string, names: ReadonlyMap<string, string>, directory?: ReadonlyMap<string, string>): string {
  return names.get(targetId) || directory?.get(targetId) || "unknown";
}

/** Build the same current participant dictionary used by message bubbles. */
export function mentionNameMap(participants: readonly { id: string; user_id?: string | null; display_name?: string | null }[] = []): Map<string, string> {
  return new Map(participants.map((person) => [person.user_id || person.id, person.display_name || person.user_id || person.id]));
}

/** Plain-text surfaces cannot render chips, but must never show wire tags. */
export function mentionPlainText(content: string, names: ReadonlyMap<string, string>, directory?: ReadonlyMap<string, string>): string {
  return parseMentions(content).map((segment) => segment.kind === "text"
    ? segment.text
    : `@${mentionDisplayName(segment.target_id, names, directory)}`).join("");
}

/** Format plain-text message previews by resolving mentions and unwrapping task/web markdown links (including truncated tails). */
export function plainPreviewText(content: string, names: ReadonlyMap<string, string>, directory?: ReadonlyMap<string, string>): string {
  return mentionPlainText(content, names, directory)
    .replace(/\[([^\]]+)\]\((?:\/tasks\/|https?:\/\/)[^)\s]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\((?:\/tasks\/|https?:\/\/)[^\n]*$/g, "$1")
    .replace(/<mention\b[^>]*$/g, "")
    .trimEnd();
}

export const MENTION_RE = MENTION_TRIGGER_RE;

/**
 * Reconstruct wire content from visible draft + tracked mention and task link spans.
 *
 * Merges resolved non-overlapping UTF-16 spans in ascending order in a single pass so
 * prefix-overlapping mention labels (`@Al` vs `@Alice`), duplicate display names, deleted
 * spans, and `@` characters inside task titles never corrupt the outgoing message.
 */
export function reconstructWireContent(
  draftText: string,
  mentions: readonly DraftMention[],
  taskLinks: readonly DraftTaskLink[] = [],
  emojis: readonly DraftEmoji[] = [],
): string {
  const linkSpans = resolveTaskLinkSpans(draftText, taskLinks);
  const emojiSpans = resolveDraftEmojiSpans(draftText, emojis, linkSpans);
  const mentionSpans = resolveMentionSpans(draftText, mentions).filter(
    (m) =>
      !linkSpans.some((l) => m.start < l.end && m.end > l.start) &&
      !emojiSpans.some((e) => m.start < e.end && m.end > e.start),
  );
  if (mentionSpans.length === 0 && linkSpans.length === 0 && emojiSpans.length === 0) return draftText;

  type WireToken =
    | { kind: "mention"; start: number; end: number; wire: string }
    | { kind: "task_link"; start: number; end: number; wire: string }
    | { kind: "emoji"; start: number; end: number; wire: string };

  const tokens: WireToken[] = [
    ...mentionSpans.map((m) => ({
      kind: "mention" as const,
      start: m.start,
      end: m.end,
      wire: `<mention type="${m.type}" target_id="${m.target_id}"/>`,
    })),
    ...linkSpans.map((l) => ({
      kind: "task_link" as const,
      start: l.start,
      end: l.end,
      wire: formatTaskLinkMarkdown(getTaskLinkCanonicalTitle(l), l.url),
    })),
    ...emojiSpans.map((e) => ({
      kind: "emoji" as const,
      start: e.start,
      end: e.end,
      wire: e.token,
    })),
  ];
  tokens.sort((a, b) => a.start - b.start);

  let wire = "";
  let last = 0;
  for (const token of tokens) {
    if (token.start < last) continue;
    if (token.start > last) {
      wire += draftText.slice(last, token.start);
    }
    wire += token.wire;
    last = token.end;
  }
  if (last < draftText.length) {
    wire += draftText.slice(last);
  }
  return wire;
}
