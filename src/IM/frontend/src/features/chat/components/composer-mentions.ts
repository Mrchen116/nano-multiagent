import type { MentionCandidate } from "../chat-types";
import type { DraftTaskLink } from "./composer-task-links";

export type DraftMention = {
  /** Visible text inserted into the composer textarea, e.g. `@Personal Assistant`. */
  label: string;
  type: "agent" | "user";
  target_id: string;
  /** UTF-16 inclusive start offset in `draft`. Optional for backward compatibility with legacy drafts. */
  start?: number;
  /** UTF-16 exclusive end offset in `draft` (`end - start === label.length`). */
  end?: number;
};

export type ResolvedDraftMention = DraftMention & {
  start: number;
  end: number;
};

export interface MentionTriggerMatch {
  /** Index of `@` or full-width `＠` in `draft`. */
  start: number;
  /** Current collapsed caret offset (`selectionStart`). */
  end: number;
  /** Query characters typed between `@`/`＠` and caret. */
  query: string;
}

const EMAIL_LOCAL_CHAR_RE = /^[A-Za-z0-9._%+-]$/;
const ASCII_WORD_CHAR_RE = /^[A-Za-z0-9_]$/;
const LEGACY_RIGHT_BOUNDARY_RE = /^[\s\p{P}\p{S}]/u;

/**
 * Matches a half-width `@` or full-width `＠` trigger at the end of the caret prefix,
 * blocking email/ASCII-word prefixes (`alice@`, `first.last@`) while allowing line-start,
 * whitespace, CJK, punctuation, brackets, and emoji directly before `@`.
 */
export const MENTION_TRIGGER_RE = /(?:^|(?<![A-Za-z0-9._%+-]))[@＠]([^@＠\s]*)$/;

function isValidLeftBoundary(text: string, start: number): boolean {
  if (start <= 0) return true;
  return !EMAIL_LOCAL_CHAR_RE.test(text[start - 1]!);
}

function isValidLiveRightBoundary(text: string, end: number): boolean {
  if (end >= text.length) return true;
  return !ASCII_WORD_CHAR_RE.test(text[end]!);
}

function isValidLegacyRightBoundary(text: string, end: number): boolean {
  if (end >= text.length) return true;
  return LEGACY_RIGHT_BOUNDARY_RE.test(text.slice(end));
}

function overlaps(startA: number, endA: number, startB: number, endB: number): boolean {
  return startA < endB && endA > startB;
}

/**
 * Resolve draft mentions into sorted, non-overlapping UTF-16 spans valid for `text`.
 *
 * Explicit `[start, end)` spans take precedence. Legacy entries lacking offsets fall back
 * to longest-label-first lookup with both left (non-email) and right (whitespace/EOF/punctuation)
 * word-boundary validation so shorter labels never consume longer labels (e.g. `@Al` vs `@Alice`).
 */
export function resolveMentionSpans(
  text: string,
  mentions: readonly DraftMention[],
): ResolvedDraftMention[] {
  if (!text || mentions.length === 0) return [];

  const resolved: ResolvedDraftMention[] = [];
  const legacy: { mention: DraftMention; index: number }[] = [];

  for (let i = 0; i < mentions.length; i += 1) {
    const m = mentions[i]!;
    if (!m.label) continue;
    if (
      typeof m.start === "number" &&
      typeof m.end === "number" &&
      Number.isInteger(m.start) &&
      Number.isInteger(m.end) &&
      m.start >= 0 &&
      m.end <= text.length &&
      m.end - m.start === m.label.length &&
      text.slice(m.start, m.end) === m.label
    ) {
      resolved.push({ ...m, start: m.start, end: m.end });
    } else if (m.start === undefined && m.end === undefined) {
      legacy.push({ mention: m, index: i });
    }
  }

  // Keep explicit spans sorted and non-overlapping.
  resolved.sort((a, b) => a.start - b.start || b.end - a.end);
  const occupied: ResolvedDraftMention[] = [];
  for (const span of resolved) {
    if (occupied.some((item) => overlaps(span.start, span.end, item.start, item.end))) {
      continue;
    }
    occupied.push(span);
  }

  // Resolve legacy offset-less mentions longest-label-first to avoid prefix collisions.
  legacy.sort(
    (a, b) => b.mention.label.length - a.mention.label.length || a.index - b.index,
  );
  for (const { mention } of legacy) {
    let searchFrom = 0;
    while (searchFrom <= text.length - mention.label.length) {
      const pos = text.indexOf(mention.label, searchFrom);
      if (pos === -1) break;
      const end = pos + mention.label.length;
      const blocked = occupied.some((item) => overlaps(pos, end, item.start, item.end));
      if (!blocked && isValidLeftBoundary(text, pos) && isValidLegacyRightBoundary(text, end)) {
        occupied.push({ ...mention, start: pos, end });
        break;
      }
      searchFrom = pos + 1;
    }
  }

  occupied.sort((a, b) => a.start - b.start);
  return occupied;
}

/**
 * Detect an active `@` / `＠` mention trigger at a collapsed caret position.
 *
 * Returns `null` when text is selected, when `@` follows an email/ASCII-word character,
 * or when the caret sits inside/at the end of an already-bound mention span.
 */
export function matchMentionTrigger(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  mentions: readonly DraftMention[] = [],
  taskLinks: readonly DraftTaskLink[] = [],
): MentionTriggerMatch | null {
  if (selectionStart !== selectionEnd) return null;
  const cursor = Math.max(0, Math.min(selectionStart, text.length));
  const prefix = text.slice(0, cursor);
  const match = MENTION_TRIGGER_RE.exec(prefix);
  if (!match) return null;

  const start = match.index;
  const resolved = resolveMentionSpans(text, mentions);
  if (resolved.some((span) => cursor > span.start && cursor <= span.end)) {
    return null;
  }
  if (
    taskLinks.some(
      (span) =>
        Boolean(span.label) &&
        Boolean(span.url) &&
        Number.isInteger(span.start) &&
        Number.isInteger(span.end) &&
        span.start >= 0 &&
        span.end <= text.length &&
        span.end - span.start === span.label.length &&
        text.slice(span.start, span.end) === span.label &&
        ((cursor > span.start && cursor <= span.end) || overlaps(start, cursor, span.start, span.end)),
    )
  ) {
    return null;
  }

  return {
    start,
    end: cursor,
    query: match[1] ?? "",
  };
}

/**
 * Reconcile tracked mention spans across a single textarea edit (`prevText -> nextText`).
 *
 * Preserves untouched spans before the edit, shifts spans after the edit, drops spans whose
 * interior was mutated, and also invalidates spans whose adjacent boundaries became an email
 * prefix (`foo@Alice`) or joined ASCII word (`@Alices`).
 */
export function reconcileDraftMentions(
  prevText: string,
  nextText: string,
  prevMentions: readonly DraftMention[],
  nextCursor?: number,
): DraftMention[] {
  const spans = resolveMentionSpans(prevText, prevMentions);
  if (spans.length === 0) return [];
  if (prevText === nextText) return spans;

  const minLen = Math.min(prevText.length, nextText.length);
  const delta = nextText.length - prevText.length;
  // On insertions (delta > 0), `nextCursor` sits at the END of the inserted slice,
  // so the edit began at `nextCursor - delta`; capping `prefixLen` there prevents
  // typing `@` directly before an existing `@Al` from eating the existing `@`.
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

  const nextSpans: ResolvedDraftMention[] = [];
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
      nextText.slice(nextStart, nextEnd) === span.label &&
      isValidLeftBoundary(nextText, nextStart) &&
      isValidLiveRightBoundary(nextText, nextEnd)
    ) {
      nextSpans.push({
        label: span.label,
        type: span.type,
        target_id: span.target_id,
        start: nextStart,
        end: nextEnd,
      });
    }
  }

  nextSpans.sort((a, b) => a.start - b.start);
  return nextSpans;
}

/**
 * Insert a selected mention at `[match.start, match.end)` while preserving trailing draft text
 * and shifting all subsequent mention spans.
 */
export function applyMentionSelection(
  draft: string,
  mentions: readonly DraftMention[],
  match: MentionTriggerMatch,
  candidate: Pick<MentionCandidate, "user_id" | "display_name">,
): { draft: string; mentions: DraftMention[]; cursor: number } {
  const label = `@${candidate.display_name}`;
  const resolved = resolveMentionSpans(draft, mentions);
  const hasTrailingSpace = draft[match.end] === " ";
  const replacement = hasTrailingSpace ? label : `${label} `;
  const nextDraft = draft.slice(0, match.start) + replacement + draft.slice(match.end);
  const delta = replacement.length - (match.end - match.start);

  const nextMentions: ResolvedDraftMention[] = [];
  for (const span of resolved) {
    if (span.end <= match.start) {
      nextMentions.push(span);
    } else if (span.start >= match.end) {
      nextMentions.push({
        ...span,
        start: span.start + delta,
        end: span.end + delta,
      });
    }
  }

  nextMentions.push({
    label,
    type: "user",
    target_id: candidate.user_id,
    start: match.start,
    end: match.start + label.length,
  });
  nextMentions.sort((a, b) => a.start - b.start);

  return {
    draft: nextDraft,
    mentions: nextMentions,
    cursor: match.start + label.length + 1,
  };
}

/**
 * Atomically delete a bound mention when Backspace is pressed with a collapsed caret
 * immediately at `span.end`. Trailing whitespace is deleted as normal text first so
 * backspacing prose does not accidentally nuke a mention chip.
 */
export function tryAtomicMentionBackspace(
  draft: string,
  mentions: readonly DraftMention[],
  selectionStart: number,
  selectionEnd: number,
): { draft: string; mentions: DraftMention[]; cursor: number } | null {
  if (selectionStart !== selectionEnd) return null;
  const resolved = resolveMentionSpans(draft, mentions);
  const target = resolved.find((span) => span.end === selectionStart);
  if (!target) return null;

  const nextDraft = draft.slice(0, target.start) + draft.slice(target.end);
  const removedLen = target.end - target.start;
  const nextMentions: ResolvedDraftMention[] = [];

  for (const span of resolved) {
    if (span === target) continue;
    const nextStart = span.start >= target.end ? span.start - removedLen : span.start;
    const nextEnd = span.end >= target.end ? span.end - removedLen : span.end;
    if (
      nextStart >= 0 &&
      nextEnd <= nextDraft.length &&
      nextDraft.slice(nextStart, nextEnd) === span.label &&
      isValidLeftBoundary(nextDraft, nextStart) &&
      isValidLiveRightBoundary(nextDraft, nextEnd)
    ) {
      nextMentions.push({
        ...span,
        start: nextStart,
        end: nextEnd,
      });
    }
  }

  nextMentions.sort((a, b) => a.start - b.start);
  return {
    draft: nextDraft,
    mentions: nextMentions,
    cursor: target.start,
  };
}

/**
 * Trim leading and trailing whitespace from a draft while shifting tracked mention offsets
 * so both wire reconstruction and failed-send re-edit stay offset-accurate.
 */
export function trimDraftWithMentions(
  draft: string,
  mentions: readonly DraftMention[],
): { draft: string; mentions: DraftMention[] } {
  const resolved = resolveMentionSpans(draft, mentions);
  const leadingTrim = draft.length - draft.trimStart().length;
  const trimmed = draft.trim();
  const nextMentions: ResolvedDraftMention[] = [];

  for (const span of resolved) {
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

  return { draft: trimmed, mentions: nextMentions };
}

/**
 * Filter and rank mention candidates by display name (prefix > substring),
 * human username (prefix > substring), and Agent ID (prefix > substring).
 * Falls back to `user_id` only for minimal fixtures that omit username, agent_id, and subtitle.
 */
export function filterMentionCandidates(
  candidates: readonly MentionCandidate[],
  query: string,
): MentionCandidate[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...candidates];

  const ranked: { candidate: MentionCandidate; rank: number; index: number }[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i]!;
    const name = candidate.display_name.toLowerCase();
    const username = (candidate.username ?? "").replace(/^@/, "").toLowerCase();
    const agentId = (candidate.agent_id ?? "").toLowerCase();
    const fallbackUid =
      !candidate.username && !candidate.agent_id && !candidate.subtitle
        ? candidate.user_id.toLowerCase()
        : "";

    let rank: number | null = null;
    if (name.startsWith(q)) rank = 0;
    else if (name.includes(q)) rank = 1;
    else if (username && username.startsWith(q)) rank = 2;
    else if (username && username.includes(q)) rank = 3;
    else if (agentId && agentId.startsWith(q)) rank = 4;
    else if (agentId && agentId.includes(q)) rank = 5;
    else if (fallbackUid && fallbackUid.startsWith(q)) rank = 6;
    else if (fallbackUid && fallbackUid.includes(q)) rank = 7;

    if (rank !== null) {
      ranked.push({ candidate, rank, index: i });
    }
  }

  ranked.sort((a, b) => a.rank - b.rank || a.index - b.index);
  return ranked.map((item) => item.candidate);
}
