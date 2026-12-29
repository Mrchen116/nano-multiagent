import type { MentionCandidate } from "../chat-types";

export type DraftMention = {
  /** Visible text representing the mention in snapshots, e.g. `@Personal Assistant`. */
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

const EMAIL_LOCAL_CHAR_RE = /^[A-Za-z0-9._%+-]$/;
const LEGACY_RIGHT_BOUNDARY_RE = /^[\s\p{P}\p{S}]/u;

/**
 * Matches a half-width `@` or full-width `＠` trigger at the end of a contiguous text prefix,
 * blocking email/ASCII-word prefixes (`alice@`, `first.last@`) while allowing line-start,
 * whitespace, CJK, punctuation, brackets, and emoji directly before `@`.
 */
export const MENTION_TRIGGER_RE = /(?:^|(?<![A-Za-z0-9._%+-]))[@＠]([^@＠\s]*)$/;

function isValidLeftBoundary(text: string, start: number): boolean {
  if (start <= 0) return true;
  return !EMAIL_LOCAL_CHAR_RE.test(text[start - 1]!);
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
