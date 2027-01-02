import { Extension, Node, mergeAttributes, type Extensions } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { Placeholder } from "@tiptap/extensions/placeholder";
import { UndoRedo } from "@tiptap/extensions/undo-redo";
import { findInlineEmojiById } from "@nano/product-contracts/default-emojis";

import { inlineEmojiDataUri } from "../emoji/emoji-art";
import { getTaskLinkCanonicalTitle, splitTaskLinkMirrorParts } from "./composer-task-links";

/**
 * Canonical `paragraph+` document root.
 *
 * Phase 1 keeps paragraphs + inline atoms for clean chat editing and deterministic `\n`
 * roundtripping while leaving the schema directly extensible to `block+` rich-text blocks
 * (headings, lists, blockquotes, code blocks) without replacing the editor engine.
 */
export const ChatDocument = Document.extend({
  content: "paragraph+",
});

/**
 * Inline atomic `@mention` node rendered as synchronous native DOM (no React Portal)
 * so WebKit / WKWebView CJK IME composition in adjacent text nodes never loses binding.
 */
export const MentionNode = Node.create({
  name: "mention",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      targetId: {
        default: "",
        parseHTML: (el) => el.getAttribute("data-crewden-mention") ?? "",
        renderHTML: (attrs) => ({ "data-crewden-mention": String(attrs.targetId ?? "") }),
      },
      label: {
        default: "",
        parseHTML: (el) => el.getAttribute("data-crewden-mention-label") ?? el.textContent ?? "",
        renderHTML: (attrs) => ({ "data-crewden-mention-label": String(attrs.label ?? "") }),
      },
      mentionType: {
        default: "user",
        parseHTML: (el) => (el.getAttribute("data-crewden-mention-type") === "agent" ? "agent" : "user"),
        renderHTML: (attrs) => ({
          "data-crewden-mention-type": attrs.mentionType === "agent" ? "agent" : "user",
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-crewden-mention]" }];
  },

  renderHTML({ node, HTMLAttributes }) {
    const label = String(node.attrs.label ?? "");
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        class: "chat-composer-mention-node chat-composer-mention-highlight",
        contenteditable: "false",
      }),
      label,
    ];
  },

  renderText({ node }) {
    return String(node.attrs.label ?? "");
  },
});

const TASK_ICON_SVG_PATHS = [
  ["path", { d: "m3 17 2 2 4-4" }],
  ["path", { d: "m3 7 2 2 4-4" }],
  ["path", { d: "M13 6h8" }],
  ["path", { d: "M13 12h8" }],
  ["path", { d: "M13 18h8" }],
] as const;

/**
 * Inline atomic clickable task link tag rendered as synchronous DOM.
 *
 * Uses native DOM chrome without invisible `\u2003\u2060` placeholders in the editor DOM.
 * Plain-text clipboard output yields only the canonical task title (never `任务 · `).
 */
export const TaskLinkNode = Node.create({
  name: "taskLink",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      url: {
        default: "",
        parseHTML: (el) => el.getAttribute("data-crewden-task-link") ?? el.getAttribute("data-task-link-url") ?? "",
        renderHTML: (attrs) => ({
          "data-crewden-task-link": String(attrs.url ?? ""),
          "data-task-link-url": String(attrs.url ?? ""),
        }),
      },
      title: {
        default: "",
        parseHTML: (el) => el.getAttribute("data-crewden-task-title") ?? "",
        renderHTML: (attrs) =>
          attrs.title ? { "data-crewden-task-title": String(attrs.title) } : {},
      },
      label: {
        default: "",
        parseHTML: (el) => el.getAttribute("data-crewden-task-label") ?? el.textContent ?? "",
        renderHTML: (attrs) => ({ "data-crewden-task-label": String(attrs.label ?? "") }),
      },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-crewden-task-link]" }];
  },

  renderHTML({ node, HTMLAttributes }) {
    const label = String(node.attrs.label ?? "");
    const title = node.attrs.title ? String(node.attrs.title) : undefined;
    const parts = splitTaskLinkMirrorParts({ label, title });
    const children: unknown[] = [];

    if (parts.hasIconSlot) {
      children.push([
        "svg",
        {
          class: "chat-composer-task-link-icon-inline",
          viewBox: "0 0 24 24",
          width: "14",
          height: "14",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "2",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          "aria-hidden": "true",
        },
        ...TASK_ICON_SVG_PATHS,
      ]);
    }
    if (parts.prefixText) {
      children.push(["span", { class: "chat-composer-task-link-prefix" }, parts.prefixText]);
    }
    children.push(["span", { class: "chat-composer-task-link-title" }, parts.titleText]);

    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        class: "chat-composer-task-link chat-composer-task-link-node",
        contenteditable: "false",
        role: "link",
      }),
      ...children,
    ] as unknown as [string, Record<string, unknown>, ...unknown[]];
  },

  renderText({ node }) {
    return getTaskLinkCanonicalTitle({
      label: String(node.attrs.label ?? ""),
      title: node.attrs.title ? String(node.attrs.title) : undefined,
    });
  },
});

/**
 * Inline atomic WYSIWYG Crewden emoji node reusing cached SVG data URIs from `emoji-art.tsx`.
 *
 * Plain-text clipboard output always emits the canonical token (e.g. `[微笑]` / `:smile:`).
 */
export const InlineEmojiNode = Node.create({
  name: "inlineEmoji",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      id: {
        default: "",
        parseHTML: (el) => el.getAttribute("data-crewden-emoji-id") ?? el.getAttribute("data-composer-emoji-id") ?? "",
        renderHTML: (attrs) => ({
          "data-crewden-emoji-id": String(attrs.id ?? ""),
          "data-composer-emoji-id": String(attrs.id ?? ""),
        }),
      },
      token: {
        default: "",
        parseHTML: (el) => el.getAttribute("data-crewden-emoji-token") ?? el.getAttribute("data-composer-emoji-token") ?? "",
        renderHTML: (attrs) => ({
          "data-crewden-emoji-token": String(attrs.token ?? ""),
          "data-composer-emoji-token": String(attrs.token ?? ""),
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-crewden-emoji-id]" }];
  },

  renderHTML({ node, HTMLAttributes }) {
    const id = String(node.attrs.id ?? "");
    const token = String(node.attrs.token ?? "");
    const def = findInlineEmojiById(id);
    const src = inlineEmojiDataUri(id);
    const label = def ? (token.startsWith(":") ? def.label_en : def.label_zh) : token;

    if (!src) {
      return [
        "span",
        mergeAttributes(HTMLAttributes, {
          class: "chat-composer-emoji-node chat-inline-emoji chat-inline-emoji--inline",
          contenteditable: "false",
          title: label,
        }),
        token,
      ];
    }

    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        class: "chat-composer-emoji-node chat-inline-emoji chat-inline-emoji--inline",
        contenteditable: "false",
        title: label,
      }),
      [
        "img",
        {
          class: "chat-composer-emoji-img",
          src,
          alt: token,
          draggable: "false",
          decoding: "async",
        },
      ],
    ];
  },

  renderText({ node }) {
    return String(node.attrs.token ?? "");
  },
});

const ATOMIC_INLINE_NODE_NAMES = new Set(["mention", "taskLink", "inlineEmoji"]);

/**
 * Ensure Backspace and Delete remove an immediately adjacent inline atom node
 * (`mention`, `taskLink`, `inlineEmoji`) in a single keypress instead of requiring
 * a two-step NodeSelection + delete cycle.
 */
const AtomicInlineDeletion = Extension.create({
  name: "atomicInlineDeletion",
  priority: 1000,

  addKeyboardShortcuts() {
    return {
      Backspace: ({ editor }) => {
        const { state } = editor;
        if (!state.selection.empty) return false;
        const { $from } = state.selection;
        const before = $from.nodeBefore;
        if (!before || !ATOMIC_INLINE_NODE_NAMES.has(before.type.name)) {
          return false;
        }
        const from = $from.pos - before.nodeSize;
        const to = $from.pos;
        editor.view.dispatch(state.tr.delete(from, to).scrollIntoView());
        return true;
      },
      Delete: ({ editor }) => {
        const { state } = editor;
        if (!state.selection.empty) return false;
        const { $from } = state.selection;
        const after = $from.nodeAfter;
        if (!after || !ATOMIC_INLINE_NODE_NAMES.has(after.type.name)) {
          return false;
        }
        const from = $from.pos;
        const to = $from.pos + after.nodeSize;
        editor.view.dispatch(state.tr.delete(from, to).scrollIntoView());
        return true;
      },
    };
  },
});

export interface ChatComposerExtensionsOptions {
  /** Dynamic placeholder getter evaluated when the document is empty. */
  getPlaceholder: () => string;
}

/**
 * Create the minimal MIT Tiptap v3 extension bundle for the chat composer.
 * Future rich-text / Markdown extensions can be appended here without changing core node plumbing.
 */
export function createChatComposerExtensions({
  getPlaceholder,
}: ChatComposerExtensionsOptions): Extensions {
  return [
    ChatDocument,
    Paragraph,
    Text,
    MentionNode,
    TaskLinkNode,
    InlineEmojiNode,
    AtomicInlineDeletion,
    UndoRedo,
    Placeholder.configure({
      placeholder: () => getPlaceholder(),
      showOnlyCurrent: true,
      showOnlyWhenEditable: false,
      includeChildren: false,
    }),
  ];
}
