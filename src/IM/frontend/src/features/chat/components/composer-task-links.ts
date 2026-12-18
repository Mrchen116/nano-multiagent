import {
  reconcileDraftMentions,
  resolveMentionSpans,
  type DraftMention,
} from "./composer-mentions";
import type { DraftEmoji } from "../emoji/composer-emoji";

/**
 * Width-matched icon slot (`EM SPACE` + `WORD JOINER`) stored at the start of an inline composer task tag.
 *
 * Keeps textarea caret geometry 100% aligned with the overlaid mirror `<div>` without inserting a
 * second layout width, and prevents browsers from wrapping between the icon slot and the label text.
 */
export const TASK_LINK_ICON_PLACEHOLDER = "\u2003\u2060";

export type DraftTaskLink = {
  /** Exact UTF-16 token stored in `draft` covering `[start, end)` (e.g. `\u2003\u2060任务 · 标题`). */
  label: string;
  /** Canonical task title serialized to wire Markdown `[escapedTitle](url)` without visual tag chrome. */
  title?: string;
  /** Target task route/URL serialized to Markdown on send, e.g. `/tasks/tg_1?scope=root&node=n1`. */
  url: string;
  /** UTF-16 inclusive start offset in `draft`. */
  start: number;
  /** UTF-16 exclusive end offset in `draft` (`end - start === label.length`). */
  end: number;
};

/** Remove the internal composer icon-slot characters for plain-text previews and fallbacks. */
export function stripTaskLinkIconPlaceholder(text: string): string {
  return text.replace(/\u2003\u2060?/g, "").replace(/\u2060/g, "");
}

/** Return the canonical task title serialized to wire Markdown (never includes icon or `任务 · `). */
export function getTaskLinkCanonicalTitle(link: Pick<DraftTaskLink, "label" | "title">): string {
  const explicit = link.title?.trim();
  if (explicit) return explicit;
  return stripTaskLinkIconPlaceholder(link.label).trim();
}

/** Format the visible inline task tag token inside the composer textarea (`[icon-slot] 任务 · Title`). */
export function formatComposerTaskLinkLabel(title: string, tagLabel?: string): string {
  const cleanTitle = title.trim();
  const cleanTag = tagLabel?.trim();
  if (!cleanTitle) return "";
  if (!cleanTag) return cleanTitle;
  return `${TASK_LINK_ICON_PLACEHOLDER}${cleanTag} · ${cleanTitle}`;
}

/** Split a resolved composer task link into its mirror parts whose text concatenation equals `link.label`. */
export function splitTaskLinkMirrorParts(link: Pick<DraftTaskLink, "label" | "title">): {
  hasIconSlot: boolean;
  prefixText: string;
  titleText: string;
} {
  if (link.label.startsWith(TASK_LINK_ICON_PLACEHOLDER)) {
    const rest = link.label.slice(TASK_LINK_ICON_PLACEHOLDER.length);
    const canonical = link.title?.trim();
    if (canonical && rest.endsWith(canonical)) {
      const prefixText = rest.slice(0, rest.length - canonical.length);
      return { hasIconSlot: true, prefixText, titleText: canonical };
    }
    return { hasIconSlot: true, prefixText: "", titleText: rest };
  }
  return { hasIconSlot: false, prefixText: "", titleText: link.label };
}

function spansOverlap(startA: number, endA: number, startB: number, endB: number): boolean {
  return startA < endB && endA > startB;
}

/**
 * Format a task link as standard Markdown `[escapedTitle](url)`.
 *
 * Escapes `\`, `[`, and `]` in the title so bracket characters never break Markdown parsing.
 */
export function formatTaskLinkMarkdown(label: string, url: string): string {
  const escaped = label.replace(/([\\[\]])/g, "\\$1");
  return `[${escaped}](${url})`;
}

/**
 * Resolve valid, sorted, non-overlapping UTF-16 task link spans against `text`.
 */
export function resolveTaskLinkSpans(
  text: string,
  links: readonly DraftTaskLink[] = [],
): DraftTaskLink[] {
  if (!text || links.length === 0) return [];
  const valid: DraftTaskLink[] = [];
  for (const link of links) {
    if (!link.label || !link.url) continue;
    if (
      Number.isInteger(link.start) &&
      Number.isInteger(link.end) &&
      link.start >= 0 &&
      link.end <= text.length &&
      link.end - link.start === link.label.length &&
      text.slice(link.start, link.end) === link.label
    ) {
      valid.push({
        label: link.label,
        ...(link.title !== undefined ? { title: link.title } : {}),
        url: link.url,
        start: link.start,
        end: link.end,
      });
    }
  }
  valid.sort((a, b) => a.start - b.start || b.end - a.end);
  const occupied: DraftTaskLink[] = [];
  for (const span of valid) {
    if (occupied.some((item) => spansOverlap(span.start, span.end, item.start, item.end))) {
      continue;
    }
    occupied.push(span);
  }
  return occupied;
}

/**
 * Return true when a collapsed cursor sits inside/at the end of a task link or a trigger span overlaps one.
 */
export function isOffsetBlockedByTaskLinks(
  text: string,
  cursor: number,
  matchStart: number,
  matchEnd: number,
  taskLinks: readonly DraftTaskLink[] = [],
): boolean {
  if (taskLinks.length === 0) return false;
  const spans = resolveTaskLinkSpans(text, taskLinks);
  return spans.some(
    (span) =>
      (cursor > span.start && cursor <= span.end) ||
      spansOverlap(matchStart, matchEnd, span.start, span.end),
  );
}

/**
 * Append a clickable task title link to an existing composer draft without exposing raw Markdown.
 *
 * Places the cursor immediately at `span.end` (no trailing newline) so one Backspace removes the link.
 */
export function appendTaskLinkToDraft(
  draft: string,
  mentions: readonly DraftMention[],
  taskLinks: readonly DraftTaskLink[],
  link: { label: string; url: string; tagLabel?: string },
): {
  draft: string;
  mentions: DraftMention[];
  taskLinks: DraftTaskLink[];
  cursor: number;
} {
  const cleanTitle = link.label.trim();
  const resolvedMentions = resolveMentionSpans(draft, mentions);
  const resolvedLinks = resolveTaskLinkSpans(draft, taskLinks);
  if (!cleanTitle || !link.url) {
    return {
      draft,
      mentions: resolvedMentions,
      taskLinks: resolvedLinks,
      cursor: draft.length,
    };
  }
  const tokenLabel = formatComposerTaskLinkLabel(cleanTitle, link.tagLabel);
  const separator = draft ? "\n\n" : "";
  const start = draft.length + separator.length;
  const nextDraft = `${draft}${separator}${tokenLabel}`;
  const end = start + tokenLabel.length;
  const nextLinks: DraftTaskLink[] = [
    ...resolvedLinks,
    { label: tokenLabel, title: cleanTitle, url: link.url, start, end },
  ];
  return {
    draft: nextDraft,
    mentions: resolvedMentions,
    taskLinks: nextLinks,
    cursor: end,
  };
}

/**
 * Shift task link spans across a known slice replacement `[replaceStart, replaceEnd)` of delta length.
 */
export function shiftTaskLinksForEdit(
  text: string,
  links: readonly DraftTaskLink[],
  replaceStart: number,
  replaceEnd: number,
  delta: number,
  nextText: string,
): DraftTaskLink[] {
  const resolved = resolveTaskLinkSpans(text, links);
  if (resolved.length === 0) return [];
  const next: DraftTaskLink[] = [];
  for (const span of resolved) {
    if (span.end <= replaceStart) {
      if (nextText.slice(span.start, span.end) === span.label) {
        next.push(span);
      }
    } else if (span.start >= replaceEnd) {
      const start = span.start + delta;
      const end = span.end + delta;
      if (start >= 0 && end <= nextText.length && nextText.slice(start, end) === span.label) {
        next.push({ ...span, start, end });
      }
    }
  }
  return next;
}

/**
 * Atomically delete a task link when Backspace is pressed at `span.end` or Delete at `span.start`.
 *
 * Preserves all adjacent plain text and shifts subsequent mentions and task links accurately.
 */
export function tryAtomicTaskLinkDeletion(
  draft: string,
  mentions: readonly DraftMention[],
  taskLinks: readonly DraftTaskLink[],
  selectionStart: number,
  selectionEnd: number,
  direction: "backward" | "forward",
): {
  draft: string;
  mentions: DraftMention[];
  taskLinks: DraftTaskLink[];
  cursor: number;
} | null {
  if (selectionStart !== selectionEnd) return null;
  const resolvedLinks = resolveTaskLinkSpans(draft, taskLinks);
  const target =
    direction === "backward"
      ? resolvedLinks.find((span) => span.end === selectionStart)
      : resolvedLinks.find((span) => span.start === selectionStart);
  if (!target) return null;

  const nextDraft = draft.slice(0, target.start) + draft.slice(target.end);
  const removedLen = target.end - target.start;
  const nextLinks = resolvedLinks
    .filter((span) => span !== target)
    .map((span) =>
      span.start >= target.end
        ? { ...span, start: span.start - removedLen, end: span.end - removedLen }
        : span,
    );
  const nextMentions = reconcileDraftMentions(draft, nextDraft, mentions, target.start);
  return {
    draft: nextDraft,
    mentions: nextMentions,
    taskLinks: nextLinks,
    cursor: target.start,
  };
}

/**
 * Reconcile tracked task link spans across a textarea edit (`prevText -> nextText`).
 *
 * Includes a strict pure-deletion fallback for mobile soft keyboards that bypass cancelable
 * `keydown`/`beforeinput` events: when a pure deletion removes only a prefix or suffix proper
 * subset of a task link, the remainder of that task link is atomically removed without touching
 * surrounding prose.
 */
export function reconcileDraftTaskLinks(
  prevText: string,
  nextText: string,
  prevLinks: readonly DraftTaskLink[],
  nextCursor?: number,
): {
  draft: string;
  taskLinks: DraftTaskLink[];
  cursor?: number;
  expandedAtomic: boolean;
} {
  const spans = resolveTaskLinkSpans(prevText, prevLinks);
  if (spans.length === 0) {
    return { draft: nextText, taskLinks: [], cursor: nextCursor, expandedAtomic: false };
  }
  if (prevText === nextText) {
    return { draft: nextText, taskLinks: spans, cursor: nextCursor, expandedAtomic: false };
  }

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

  // Strict pure-deletion fallback: only trigger when 0 chars were inserted and the deleted range
  // is a proper subset of a single task link touching its start or end boundary.
  if (delta < 0 && prefixLen + suffixLen === nextText.length) {
    const delStart = prefixLen;
    const delEnd = prevEditEnd;
    const partialTarget = spans.find(
      (span) =>
        delStart >= span.start &&
        delEnd <= span.end &&
        (delStart === span.start || delEnd === span.end) &&
        delEnd - delStart < span.end - span.start,
    );
    if (partialTarget) {
      const adjustedDraft = prevText.slice(0, partialTarget.start) + prevText.slice(partialTarget.end);
      const removedLen = partialTarget.end - partialTarget.start;
      const adjustedLinks = spans
        .filter((span) => span !== partialTarget)
        .map((span) =>
          span.start >= partialTarget.end
            ? { ...span, start: span.start - removedLen, end: span.end - removedLen }
            : span,
        );
      return {
        draft: adjustedDraft,
        taskLinks: adjustedLinks,
        cursor: partialTarget.start,
        expandedAtomic: true,
      };
    }
  }

  const nextLinks: DraftTaskLink[] = [];
  for (const span of spans) {
    let nextStart: number;
    let nextEnd: number;
    if (span.end <= prefixLen) {
      nextStart = span.start;
      nextEnd = span.end;
    } else if (span.start >= prevEditEnd) {
      nextStart = span.start + delta;
      nextEnd = span.end + delta;
    } else {
      continue;
    }
    if (
      nextStart >= 0 &&
      nextEnd <= nextText.length &&
      nextText.slice(nextStart, nextEnd) === span.label
    ) {
      nextLinks.push({
        label: span.label,
        ...(span.title !== undefined ? { title: span.title } : {}),
        url: span.url,
        start: nextStart,
        end: nextEnd,
      });
    }
  }

  nextLinks.sort((a, b) => a.start - b.start);
  return {
    draft: nextText,
    taskLinks: nextLinks,
    cursor: nextCursor,
    expandedAtomic: false,
  };
}

/**
 * Trim leading and trailing whitespace while shifting mention, task link, and WYSIWYG emoji offsets.
 */
export function trimDraftWithEntities(
  draft: string,
  mentions: readonly DraftMention[],
  taskLinks: readonly DraftTaskLink[] = [],
  emojis: readonly DraftEmoji[] = [],
): {
  draft: string;
  mentions: DraftMention[];
  taskLinks: DraftTaskLink[];
  emojis: DraftEmoji[];
} {
  const resolvedMentions = resolveMentionSpans(draft, mentions);
  const resolvedLinks = resolveTaskLinkSpans(draft, taskLinks);
  const resolvedEmojis = emojis.filter(
    (span) =>
      span.start >= 0 &&
      span.end === span.start + 1 &&
      span.end <= draft.length &&
      draft[span.start] === "\u3000" &&
      !resolvedLinks.some((link) => span.start < link.end && span.end > link.start),
  );
  const allSpans = [...resolvedMentions, ...resolvedLinks, ...resolvedEmojis];

  let leadingTrim = draft.length - draft.trimStart().length;
  let trailingEnd = draft.trimEnd().length;
  if (allSpans.length > 0) {
    const minStart = Math.min(...allSpans.map((span) => span.start));
    const maxEnd = Math.max(...allSpans.map((span) => span.end));
    leadingTrim = Math.min(leadingTrim, minStart);
    trailingEnd = Math.max(trailingEnd, maxEnd);
  }
  const trimmed = trailingEnd <= leadingTrim ? "" : draft.slice(leadingTrim, trailingEnd);

  const nextMentions: DraftMention[] = [];
  for (const span of resolvedMentions) {
    const start = span.start - leadingTrim;
    const end = span.end - leadingTrim;
    if (start >= 0 && end <= trimmed.length && trimmed.slice(start, end) === span.label) {
      nextMentions.push({
        label: span.label,
        type: span.type,
        target_id: span.target_id,
        start,
        end,
      });
    }
  }

  const nextLinks: DraftTaskLink[] = [];
  for (const span of resolvedLinks) {
    const start = span.start - leadingTrim;
    const end = span.end - leadingTrim;
    if (start >= 0 && end <= trimmed.length && trimmed.slice(start, end) === span.label) {
      nextLinks.push({
        label: span.label,
        ...(span.title !== undefined ? { title: span.title } : {}),
        url: span.url,
        start,
        end,
      });
    }
  }

  const nextEmojis: DraftEmoji[] = [];
  for (const span of resolvedEmojis) {
    const start = span.start - leadingTrim;
    const end = span.end - leadingTrim;
    if (start >= 0 && end <= trimmed.length && trimmed[start] === "\u3000") {
      nextEmojis.push({
        id: span.id,
        token: span.token,
        start,
        end,
      });
    }
  }

  return { draft: trimmed, mentions: nextMentions, taskLinks: nextLinks, emojis: nextEmojis };
}
