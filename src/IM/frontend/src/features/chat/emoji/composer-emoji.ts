import { findAtomicEmojiRangeBeforeCaret } from "@nano/product-contracts/default-emojis";
import {
  reconcileDraftMentions,
  type DraftMention,
} from "../components/composer-mentions";
import {
  resolveTaskLinkSpans,
  shiftTaskLinksForEdit,
  type DraftTaskLink,
} from "../components/composer-task-links";

export interface ComposerEmojiEditResult {
  draft: string;
  mentions: DraftMention[];
  taskLinks: DraftTaskLink[];
  cursor: number;
}

/**
 * Insert an inline emoji token at the current caret/selection while preserving
 * all bound `@mention` and `taskLink` offsets in the composer draft.
 */
export function insertInlineEmojiAtSelection(params: {
  draft: string;
  draftMentions: readonly DraftMention[];
  draftTaskLinks: readonly DraftTaskLink[];
  selectionStart: number;
  selectionEnd: number;
  token: string;
}): ComposerEmojiEditResult {
  const { draft, draftMentions, draftTaskLinks, token } = params;
  const start = Math.max(0, Math.min(params.selectionStart, draft.length));
  const end = Math.max(start, Math.min(params.selectionEnd, draft.length));
  const nextDraft = `${draft.slice(0, start)}${token}${draft.slice(end)}`;
  const cursor = start + token.length;
  const delta = token.length - (end - start);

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

  return {
    draft: nextDraft,
    mentions: nextMentions,
    taskLinks: nextTaskLinks,
    cursor,
  };
}

/**
 * Atomically delete a single built-in inline emoji token immediately before a
 * collapsed caret, shifting any surrounding `@mention` and `taskLink` spans.
 */
export function tryAtomicEmojiBackspace(params: {
  draft: string;
  draftMentions: readonly DraftMention[];
  draftTaskLinks: readonly DraftTaskLink[];
  selectionStart: number;
  selectionEnd: number;
}): ComposerEmojiEditResult | null {
  const { draft, draftMentions, draftTaskLinks, selectionStart, selectionEnd } = params;
  if (selectionStart !== selectionEnd) return null;
  const range = findAtomicEmojiRangeBeforeCaret(draft, selectionStart);
  if (!range) return null;

  const nextDraft = `${draft.slice(0, range.start)}${draft.slice(range.end)}`;
  const delta = -(range.end - range.start);
  const nextMentions = reconcileDraftMentions(draft, nextDraft, [...draftMentions]);
  const resolvedTaskLinks = resolveTaskLinkSpans(draft, draftTaskLinks);
  const nextTaskLinks = shiftTaskLinksForEdit(
    draft,
    resolvedTaskLinks,
    range.start,
    range.end,
    delta,
    nextDraft,
  );

  return {
    draft: nextDraft,
    mentions: nextMentions,
    taskLinks: nextTaskLinks,
    cursor: range.start,
  };
}
