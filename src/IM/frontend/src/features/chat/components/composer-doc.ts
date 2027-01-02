import type { Editor, JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import {
  findInlineEmojiById,
  parseInlineEmojiSegments,
} from "@nano/product-contracts/default-emojis";

import type { MentionCandidate } from "../chat-types";
import {
  COMPOSER_EMOJI_PLACEHOLDER,
  resolveDraftEmojiSpans,
  type DraftEmoji,
} from "../emoji/composer-emoji";
import {
  MENTION_TRIGGER_RE,
  resolveMentionSpans,
  type DraftMention,
} from "./composer-mentions";
import {
  resolveTaskLinkSpans,
  type DraftTaskLink,
} from "./composer-task-links";
import {
  matchSlashTrigger,
  type SlashCandidate,
  type SlashMatch,
} from "./slash-candidates";

export interface ComposerDocSnapshotFields {
  draft: string;
  draftMentions: DraftMention[];
  draftTaskLinks: DraftTaskLink[];
  draftEmojis: DraftEmoji[];
}

export interface EditorMentionTrigger {
  /** ProseMirror document start position of `@` / `＠`. */
  from: number;
  /** ProseMirror document end position (collapsed caret). */
  to: number;
  /** Query characters between `@` / `＠` and caret. */
  query: string;
}

export interface EditorSlashTrigger extends SlashMatch {
  /** ProseMirror document start position of `/`. */
  from: number;
  /** ProseMirror document end position of the full `/` token (including any suffix after caret). */
  to: number;
  /** Whether the caret sits at the trimmed end of a single-paragraph document (for direct control commands). */
  isAtTrimmedDocEnd: boolean;
}

/**
 * Deterministic digest of ONLY the document fields of a composer snapshot.
 * Used as an echo guard so non-document updates (`uploads`, `replyTo`, `slashDismissed`)
 * never trigger `setContent` or disturb active IME composition.
 */
export function computeComposerDocDigest(fields: {
  draft: string;
  draftMentions?: readonly DraftMention[];
  draftTaskLinks?: readonly DraftTaskLink[];
  draftEmojis?: readonly DraftEmoji[];
}): string {
  const draft = fields.draft ?? "";
  const taskLinks = resolveTaskLinkSpans(draft, fields.draftTaskLinks ?? []);
  const emojis = resolveDraftEmojiSpans(draft, fields.draftEmojis ?? [], taskLinks);
  const mentions = resolveMentionSpans(draft, fields.draftMentions ?? []).filter(
    (m) =>
      !taskLinks.some((l) => m.start < l.end && m.end > l.start) &&
      !emojis.some((e) => m.start < e.end && m.end > e.start),
  );
  return JSON.stringify([
    draft,
    mentions.map((m) => [m.start, m.end, m.type, m.target_id, m.label]),
    taskLinks.map((l) => [l.start, l.end, l.url, l.title ?? "", l.label]),
    emojis.map((e) => [e.start, e.end, e.id, e.token]),
  ]);
}

/**
 * Serialize a ProseMirror `paragraph+` document into the backward-compatible `ComposerSnapshot`
 * document fields with exact AST-derived UTF-16 spans (zero diffing or offset guessing).
 */
export function serializeDocToSnapshot(doc: ProseMirrorNode): ComposerDocSnapshotFields {
  let draft = "";
  const draftMentions: DraftMention[] = [];
  const draftTaskLinks: DraftTaskLink[] = [];
  const draftEmojis: DraftEmoji[] = [];

  doc.forEach((block, _offset, blockIndex) => {
    if (blockIndex > 0) {
      draft += "\n";
    }
    block.forEach((child) => {
      if (child.isText) {
        draft += child.text ?? "";
        return;
      }
      if (child.type.name === "mention") {
        const label = String(child.attrs.label ?? "");
        const targetId = String(child.attrs.targetId ?? "");
        const mentionType = child.attrs.mentionType === "agent" ? "agent" : "user";
        if (!label || !targetId) return;
        const start = draft.length;
        draft += label;
        const end = draft.length;
        draftMentions.push({ label, type: mentionType, target_id: targetId, start, end });
        return;
      }
      if (child.type.name === "taskLink") {
        const label = String(child.attrs.label ?? "");
        const url = String(child.attrs.url ?? "");
        const title = child.attrs.title ? String(child.attrs.title) : undefined;
        if (!label || !url) return;
        const start = draft.length;
        draft += label;
        const end = draft.length;
        draftTaskLinks.push({
          label,
          ...(title !== undefined ? { title } : {}),
          url,
          start,
          end,
        });
        return;
      }
      if (child.type.name === "inlineEmoji") {
        const id = String(child.attrs.id ?? "");
        const token = String(child.attrs.token ?? "");
        if (!id || !token || !findInlineEmojiById(id)) return;
        const start = draft.length;
        draft += COMPOSER_EMOJI_PLACEHOLDER;
        const end = draft.length;
        draftEmojis.push({ id, token, start, end });
      }
    });
  });

  return { draft, draftMentions, draftTaskLinks, draftEmojis };
}

/**
 * Hydrate a `ComposerSnapshot` (including legacy persisted drafts from `localStorage` or
 * failed-send re-edit) into a canonical `paragraph+` Tiptap JSON document.
 */
export function hydrateSnapshotToDoc(fields: {
  draft: string;
  draftMentions?: readonly DraftMention[];
  draftTaskLinks?: readonly DraftTaskLink[];
  draftEmojis?: readonly DraftEmoji[];
}): JSONContent {
  const draft = (fields.draft ?? "").replace(/\r\n?/g, "\n");
  if (!draft) {
    return { type: "doc", content: [{ type: "paragraph" }] };
  }

  const taskLinks = resolveTaskLinkSpans(draft, fields.draftTaskLinks ?? []);
  const emojis = resolveDraftEmojiSpans(draft, fields.draftEmojis ?? [], taskLinks);
  const mentions = resolveMentionSpans(draft, fields.draftMentions ?? []).filter(
    (m) =>
      !taskLinks.some((l) => m.start < l.end && m.end > l.start) &&
      !emojis.some((e) => m.start < e.end && m.end > e.start),
  );

  type SpanToken =
    | { kind: "mention"; start: number; end: number; node: JSONContent }
    | { kind: "taskLink"; start: number; end: number; node: JSONContent }
    | { kind: "inlineEmoji"; start: number; end: number; node: JSONContent };

  const tokens: SpanToken[] = [
    ...mentions.map((m) => ({
      kind: "mention" as const,
      start: m.start,
      end: m.end,
      node: {
        type: "mention",
        attrs: { targetId: m.target_id, label: m.label, mentionType: m.type },
      },
    })),
    ...taskLinks.map((l) => ({
      kind: "taskLink" as const,
      start: l.start,
      end: l.end,
      node: {
        type: "taskLink",
        attrs: { url: l.url, title: l.title ?? "", label: l.label },
      },
    })),
    ...emojis.map((e) => ({
      kind: "inlineEmoji" as const,
      start: e.start,
      end: e.end,
      node: {
        type: "inlineEmoji",
        attrs: { id: e.id, token: e.token },
      },
    })),
  ];
  tokens.sort((a, b) => a.start - b.start);

  const paragraphs: JSONContent[][] = [[]];
  const pushText = (text: string) => {
    if (!text) return;
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      if (i > 0) paragraphs.push([]);
      const line = lines[i]!;
      if (line) {
        paragraphs[paragraphs.length - 1]!.push({ type: "text", text: line });
      }
    }
  };

  let cursor = 0;
  for (const token of tokens) {
    if (token.start < cursor) continue;
    if (token.start > cursor) {
      pushText(draft.slice(cursor, token.start));
    }
    paragraphs[paragraphs.length - 1]!.push(token.node);
    cursor = token.end;
  }
  if (cursor < draft.length) {
    pushText(draft.slice(cursor));
  }

  return {
    type: "doc",
    content: paragraphs.map((inlineNodes) =>
      inlineNodes.length > 0 ? { type: "paragraph", content: inlineNodes } : { type: "paragraph" },
    ),
  };
}

/**
 * Detect an active `@` / `＠` mention trigger at a collapsed ProseMirror selection.
 *
 * Only scans contiguous plain text immediately preceding the caret within the current paragraph,
 * stopping at any inline atom boundary so existing mentions/task links/emojis are never re-parsed.
 */
export function extractMentionTrigger(state: EditorState): EditorMentionTrigger | null {
  if (!state.selection.empty) return null;
  const { $from } = state.selection;
  if ($from.parent.type.name !== "paragraph") return null;

  const parentStart = $from.start();
  const offsetInParent = $from.parentOffset;

  // Walk children up to offsetInParent and keep only the contiguous trailing text run.
  let runStartOffset = 0;
  let runText = "";
  let pos = 0;
  for (let i = 0; i < $from.parent.childCount; i += 1) {
    const child = $from.parent.child(i);
    const childEnd = pos + child.nodeSize;
    if (pos >= offsetInParent) break;

    if (child.isText) {
      const sliceLen = Math.min(offsetInParent, childEnd) - pos;
      runText += (child.text ?? "").slice(0, sliceLen);
    } else {
      // Atom boundary resets the contiguous text run.
      runText = "";
      runStartOffset = Math.min(offsetInParent, childEnd);
    }
    pos = childEnd;
  }

  const match = MENTION_TRIGGER_RE.exec(runText);
  if (!match) return null;

  return {
    from: parentStart + runStartOffset + match.index,
    to: $from.pos,
    query: match[1] ?? "",
  };
}

/**
 * Detect an active `/` or `/skill:` trigger in the first paragraph (at document start or after
 * leading `@mention` nodes), matching existing `matchSlashTrigger` semantics and word-end bounds.
 */
export function extractSlashTrigger(
  state: EditorState,
  mentionCandidates: readonly MentionCandidate[] = [],
): EditorSlashTrigger | null {
  if (!state.selection.empty) return null;
  const { $from } = state.selection;
  if ($from.parent.type.name !== "paragraph" || $from.index(0) !== 0) return null;

  const paragraph = $from.parent;
  const parentStart = $from.start();
  const caretOffset = $from.parentOffset;

  // Build linear representation of paragraph 0 with exact mapping from linear index -> PM pos.
  let linearText = "";
  const linearToPm: number[] = [];
  const mentions: DraftMention[] = [];
  const taskLinks: DraftTaskLink[] = [];
  let linearCaret = -1;
  let pmOffset = 0;

  for (let i = 0; i < paragraph.childCount; i += 1) {
    const child = paragraph.child(i);
    const childStart = pmOffset;
    const childEnd = pmOffset + child.nodeSize;

    if (child.isText) {
      const text = child.text ?? "";
      for (let j = 0; j < text.length; j += 1) {
        if (childStart + j === caretOffset) linearCaret = linearText.length;
        linearToPm.push(parentStart + childStart + j);
        linearText += text[j];
      }
      if (childEnd === caretOffset) linearCaret = linearText.length;
    } else if (child.type.name === "mention") {
      if (childStart === caretOffset) linearCaret = linearText.length;
      const label = String(child.attrs.label ?? "");
      const start = linearText.length;
      for (let j = 0; j < label.length; j += 1) {
        linearToPm.push(parentStart + childStart);
        linearText += label[j];
      }
      const end = linearText.length;
      mentions.push({
        label,
        type: child.attrs.mentionType === "agent" ? "agent" : "user",
        target_id: String(child.attrs.targetId ?? ""),
        start,
        end,
      });
      if (childEnd === caretOffset) linearCaret = linearText.length;
    } else if (child.type.name === "taskLink") {
      if (childStart === caretOffset) linearCaret = linearText.length;
      const label = String(child.attrs.label ?? "");
      const start = linearText.length;
      for (let j = 0; j < label.length; j += 1) {
        linearToPm.push(parentStart + childStart);
        linearText += label[j];
      }
      const end = linearText.length;
      taskLinks.push({
        label,
        title: child.attrs.title ? String(child.attrs.title) : undefined,
        url: String(child.attrs.url ?? ""),
        start,
        end,
      });
      if (childEnd === caretOffset) linearCaret = linearText.length;
    } else {
      // Inline emoji or other atom: represent with placeholder char so slash cannot match across it.
      if (childStart === caretOffset) linearCaret = linearText.length;
      linearToPm.push(parentStart + childStart);
      linearText += COMPOSER_EMOJI_PLACEHOLDER;
      if (childEnd === caretOffset) linearCaret = linearText.length;
    }
    pmOffset = childEnd;
  }
  if (linearCaret === -1) linearCaret = linearText.length;
  linearToPm.push(parentStart + paragraph.content.size);

  const match = matchSlashTrigger(
    linearText,
    linearCaret,
    linearCaret,
    mentions,
    mentionCandidates,
    taskLinks,
  );
  if (!match) return null;

  const pmFrom = linearToPm[match.start] ?? parentStart;
  const pmTo = linearToPm[match.end] ?? $from.pos;
  const isSingleParagraph = state.doc.childCount === 1;
  const isAtTrimmedDocEnd =
    isSingleParagraph &&
    match.end === linearText.trimEnd().length &&
    linearCaret === linearText.trimEnd().length;

  return {
    ...match,
    from: pmFrom,
    to: pmTo,
    isAtTrimmedDocEnd,
  };
}

/**
 * Replace an active `@` trigger with a `MentionNode` plus an isolating trailing space text node
 * (avoiding double space if a space already follows) so subsequent IME composition runs in pure text.
 */
export function insertMentionAtTrigger(
  editor: Editor,
  trigger: EditorMentionTrigger,
  candidate: Pick<MentionCandidate, "user_id" | "display_name">,
): void {
  const { state } = editor;
  const nextChar = state.doc.textBetween(trigger.to, Math.min(state.doc.content.size, trigger.to + 1), "\n");
  const hasTrailingSpace = nextChar === " ";
  const label = `@${candidate.display_name}`;

  const content: JSONContent[] = [
    {
      type: "mention",
      attrs: { targetId: candidate.user_id, label, mentionType: "user" },
    },
  ];
  if (!hasTrailingSpace) {
    content.push({ type: "text", text: " " });
  }

  const chain = editor.chain().focus().insertContentAt({ from: trigger.from, to: trigger.to }, content);
  if (hasTrailingSpace) {
    // Move caret past the pre-existing space after the inserted atom node (size 1).
    chain.setTextSelection(trigger.from + 2);
  }
  chain.run();
}

/**
 * Replace only the active `/` token while preserving any leading `@mention` nodes untouched.
 * When a group command targets an Agent not already present in leading mentions, prepends
 * that Agent's `MentionNode` + space right at `trigger.from`.
 */
export function insertSlashAtTrigger(
  editor: Editor,
  trigger: EditorSlashTrigger,
  candidate: SlashCandidate,
  isGroup: boolean,
  mentionCandidates: readonly MentionCandidate[],
): void {
  const { state } = editor;
  const baseToken = candidate.kind === "command" ? `/${candidate.name}` : `/skill:${candidate.name}`;
  const nextChar = state.doc.textBetween(trigger.to, Math.min(state.doc.content.size, trigger.to + 1), "\n");
  const hasTrailingSpace = nextChar === " ";

  const target =
    isGroup && candidate.kind === "command" && candidate.targetAgentId
      ? mentionCandidates.find((c) => c.agent_id === candidate.targetAgentId)
      : undefined;

  const reuseLeadingTarget = Boolean(
    target?.agent_id &&
      (trigger.leadingAgentIds.includes(target.agent_id) ||
        (trigger.hasLeadingMention && trigger.leadingAgentId === target.agent_id)),
  );

  const content: JSONContent[] = [];
  if (target && !reuseLeadingTarget) {
    content.push({
      type: "mention",
      attrs: {
        targetId: target.user_id,
        label: `@${target.display_name}`,
        mentionType: "user",
      },
    });
    content.push({ type: "text", text: hasTrailingSpace ? ` ${baseToken}` : ` ${baseToken} ` });
  } else {
    content.push({ type: "text", text: hasTrailingSpace ? baseToken : `${baseToken} ` });
  }

  const chain = editor.chain().focus().insertContentAt({ from: trigger.from, to: trigger.to }, content);
  if (hasTrailingSpace) {
    const insertedSize =
      target && !reuseLeadingTarget ? 1 + 1 + baseToken.length : baseToken.length;
    chain.setTextSelection(trigger.from + insertedSize + 1);
  }
  chain.run();
}

/**
 * Insert a WYSIWYG `InlineEmojiNode` at the current editor selection.
 */
export function insertInlineEmojiAtEditorSelection(
  editor: Editor,
  id: string,
  token: string,
  focusEditor: boolean,
): void {
  const chain = editor.chain();
  if (focusEditor) chain.focus();
  chain
    .insertContent({
      type: "inlineEmoji",
      attrs: { id, token },
    })
    .run();
}

/**
 * Convert external plain text (with `\r\n` normalized to `\n`) into clean `paragraph+` JSON
 * content, hydrating built-in emoji tokens via `parseInlineEmojiSegments` while leaving code
 * spans (`` `...` `` / ```` ```...``` ````) untouched as literal text.
 */
export function buildHydratedPastedContent(rawText: string): JSONContent[] {
  const normalized = rawText.replace(/\r\n?/g, "\n");
  const segments = parseInlineEmojiSegments(normalized);
  const paragraphs: JSONContent[][] = [[]];

  const pushLiteral = (text: string) => {
    if (!text) return;
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      if (i > 0) paragraphs.push([]);
      const line = lines[i]!;
      if (line) {
        paragraphs[paragraphs.length - 1]!.push({ type: "text", text: line });
      }
    }
  };

  for (const segment of segments) {
    if (segment.kind === "emoji") {
      paragraphs[paragraphs.length - 1]!.push({
        type: "inlineEmoji",
        attrs: { id: segment.emoji.id, token: segment.raw },
      });
    } else {
      pushLiteral(segment.text);
    }
  }

  return paragraphs.map((inlineNodes) =>
    inlineNodes.length > 0 ? { type: "paragraph", content: inlineNodes } : { type: "paragraph" },
  );
}

/**
 * Parse whitelisted Crewden internal clipboard HTML (`data-crewden-mention`,
 * `data-crewden-task-link`, `data-crewden-emoji-id`, `<p>`, `<br>`, plain text) into clean
 * `paragraph+` JSON content so copy/paste inside Crewden preserves bound entities while
 * rejecting arbitrary external HTML styling or unknown tags.
 */
export function parseCrewdenClipboardHtml(html: string): JSONContent[] | null {
  if (
    !html.includes("data-crewden-mention") &&
    !html.includes("data-crewden-task-link") &&
    !html.includes("data-crewden-emoji-id")
  ) {
    return null;
  }
  if (typeof DOMParser === "undefined") return null;

  // Strip Windows CF_HTML outer wrapper (`<html>\r\n<body>\r\n<!--StartFragment-->...<!--EndFragment-->`)
  // so wrapper newlines never turn into phantom leading/trailing blank paragraphs.
  const startMarker = "<!--StartFragment-->";
  const endMarker = "<!--EndFragment-->";
  const startIdx = html.indexOf(startMarker);
  const endIdx = startIdx >= 0 ? html.indexOf(endMarker, startIdx + startMarker.length) : -1;
  const fragmentHtml =
    startIdx >= 0 && endIdx >= 0
      ? html.slice(startIdx + startMarker.length, endIdx)
      : html;

  const doc = new DOMParser().parseFromString(fragmentHtml, "text/html");
  const paragraphs: JSONContent[][] = [[]];
  let sawBlock = false;
  const hasTopLevelBlock = Array.from(doc.body.childNodes).some(
    (n) =>
      n.nodeType === Node.ELEMENT_NODE &&
      ((n as Element).tagName.toLowerCase() === "p" ||
        (n as Element).tagName.toLowerCase() === "div"),
  );

  const pushText = (text: string) => {
    if (!text) return;
    const normalized = text.replace(/\r\n?/g, "\n");
    const lines = normalized.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      if (i > 0) paragraphs.push([]);
      const line = lines[i]!;
      if (line) {
        paragraphs[paragraphs.length - 1]!.push({ type: "text", text: line });
      }
    }
  };

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      pushText(node.textContent ?? "");
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();

    if (el.hasAttribute("data-crewden-mention")) {
      const targetId = el.getAttribute("data-crewden-mention") ?? "";
      const label = el.getAttribute("data-crewden-mention-label") ?? el.textContent ?? "";
      const mentionType = el.getAttribute("data-crewden-mention-type") === "agent" ? "agent" : "user";
      if (targetId && label) {
        paragraphs[paragraphs.length - 1]!.push({
          type: "mention",
          attrs: { targetId, label, mentionType },
        });
      }
      return;
    }
    if (el.hasAttribute("data-crewden-task-link")) {
      const url = el.getAttribute("data-crewden-task-link") ?? "";
      const label = el.getAttribute("data-crewden-task-label") ?? el.textContent ?? "";
      const title = el.getAttribute("data-crewden-task-title") ?? "";
      if (url && label) {
        paragraphs[paragraphs.length - 1]!.push({
          type: "taskLink",
          attrs: { url, label, title },
        });
      }
      return;
    }
    if (el.hasAttribute("data-crewden-emoji-id")) {
      const id = el.getAttribute("data-crewden-emoji-id") ?? "";
      const token = el.getAttribute("data-crewden-emoji-token") ?? "";
      if (id && token && findInlineEmojiById(id)) {
        paragraphs[paragraphs.length - 1]!.push({
          type: "inlineEmoji",
          attrs: { id, token },
        });
      }
      return;
    }
    if (tag === "br") {
      paragraphs.push([]);
      return;
    }
    if (tag === "p" || tag === "div") {
      if (sawBlock) {
        paragraphs.push([]);
      }
      sawBlock = true;
      for (const child of Array.from(el.childNodes)) {
        walk(child);
      }
      return;
    }
    for (const child of Array.from(el.childNodes)) {
      walk(child);
    }
  };

  for (const child of Array.from(doc.body.childNodes)) {
    // Ignore formatting-only whitespace text nodes (e.g. `\r\n`) between top-level `<p>` blocks.
    if (
      hasTopLevelBlock &&
      child.nodeType === Node.TEXT_NODE &&
      /^[\r\n\t ]*$/.test(child.textContent ?? "")
    ) {
      continue;
    }
    walk(child);
  }

  return paragraphs.map((inlineNodes) =>
    inlineNodes.length > 0 ? { type: "paragraph", content: inlineNodes } : { type: "paragraph" },
  );
}

/**
 * Serialize a ProseMirror selection `Slice` into canonical `paragraph[]` JSONContent preserving
 * inline atom nodes (`mention`, `taskLink`, `inlineEmoji`) for same-app paste fallback when
 * macOS WKWebView omits `text/html` from NSPasteboard.
 */
export function serializeSliceToParagraphs(slice: Slice): JSONContent[] {
  const paragraphs: JSONContent[][] = [];

  const collectInline = (parent: { forEach: (f: (node: ProseMirrorNode) => void) => void }, target: JSONContent[]) => {
    parent.forEach((child) => {
      if (child.isText) {
        if (child.text) {
          target.push({ type: "text", text: child.text });
        }
        return;
      }
      if (child.type.name === "mention") {
        target.push({
          type: "mention",
          attrs: {
            targetId: String(child.attrs.targetId ?? ""),
            label: String(child.attrs.label ?? ""),
            mentionType: child.attrs.mentionType === "agent" ? "agent" : "user",
          },
        });
        return;
      }
      if (child.type.name === "taskLink") {
        target.push({
          type: "taskLink",
          attrs: {
            url: String(child.attrs.url ?? ""),
            label: String(child.attrs.label ?? ""),
            title: String(child.attrs.title ?? ""),
          },
        });
        return;
      }
      if (child.type.name === "inlineEmoji") {
        target.push({
          type: "inlineEmoji",
          attrs: {
            id: String(child.attrs.id ?? ""),
            token: String(child.attrs.token ?? ""),
          },
        });
      }
    });
  };

  let looseInline: JSONContent[] | null = null;
  slice.content.forEach((node) => {
    if (node.type.name === "paragraph") {
      if (looseInline) {
        paragraphs.push(looseInline);
        looseInline = null;
      }
      const line: JSONContent[] = [];
      collectInline(node, line);
      paragraphs.push(line);
    } else {
      if (!looseInline) looseInline = [];
      collectInline({ forEach: (fn) => fn(node) }, looseInline);
    }
  });
  if (looseInline) {
    paragraphs.push(looseInline);
  }

  return paragraphs.map((inlineNodes) =>
    inlineNodes.length > 0 ? { type: "paragraph", content: inlineNodes } : { type: "paragraph" },
  );
}
