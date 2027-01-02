import { ArrowUp, Smile } from "lucide-react";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useInRouterContext, useNavigate } from "react-router-dom";
import { EditorContent, useEditor } from "@tiptap/react";
import type { Editor, JSONContent } from "@tiptap/core";
import type { Slice } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

import { getDesktopImOrigin } from "../../../desktop/desktop-context";
import { useTranslation } from "../../../i18n";
import { resolveInAppImRoute } from "../../navigation/in-app-im-link";
import { AttachmentChip } from "../attachments/attachment-chip";
import { ComposerAttachmentCard } from "../attachments/composer-attachment-card";
import { pasteComposerFiles } from "../attachments/use-attachment-upload";
import type { Attachment, MentionCandidate, MessageSticker, ReplyReference } from "../chat-types";
import type { DefaultInlineEmoji } from "@nano/product-contracts/default-emojis";
import { resolveDraftEmojiSpans, type DraftEmoji } from "../emoji/composer-emoji";
import { EmojiPicker } from "../emoji/emoji-picker";
import type { ComposerArtifactQuote, ComposerSnapshot, ComposerUpload } from "./composer-draft-store";
import { ComposerAttachmentButton } from "./composer-controls";
import {
  buildHydratedPastedContent,
  computeComposerDocDigest,
  extractMentionTrigger,
  extractSlashTrigger,
  hydrateSnapshotToDoc,
  insertInlineEmojiAtEditorSelection,
  insertMentionAtTrigger,
  insertSlashAtTrigger,
  parseCrewdenClipboardHtml,
  serializeDocToSnapshot,
  serializeSliceToParagraphs,
  type EditorMentionTrigger,
  type EditorSlashTrigger,
} from "./composer-doc";
import { createChatComposerExtensions } from "./composer-extensions";
import {
  registerComposerHandle,
  type ChatComposerHandle,
} from "./composer-focus-registry";
import {
  filterMentionCandidates,
  type DraftMention,
} from "./composer-mentions";
import {
  getTaskLinkCanonicalTitle,
  resolveTaskLinkSpans,
  type DraftTaskLink,
} from "./composer-task-links";
import { MentionPicker } from "./mention-picker";
import {
  filterSlashCandidates,
  type SlashCandidate,
  type SlashCommandCandidate,
  type SlashSkillCandidate,
} from "./slash-candidates";
import { SlashPicker } from "./slash-picker";

const EMPTY_TASK_LINKS: readonly DraftTaskLink[] = [];
const EMPTY_DRAFT_EMOJIS: readonly DraftEmoji[] = [];
let lastInternalCopy: { plainText: string; paragraphs: JSONContent[] } | null = null;

function rememberInternalCopySlice(view: EditorView): void {
  if (view.state.selection.empty) return;
  const slice = view.state.selection.content();
  const plainText = serializeSliceToPlainText(slice).replace(/\r\n?/g, "\n");
  const paragraphs = serializeSliceToParagraphs(slice);
  if (plainText && paragraphs.length > 0) {
    lastInternalCopy = { plainText, paragraphs };
  }
}

function RoutedTaskLinkBridge({ onBind }: { onBind: (fn: ((url: string) => void) | null) => void }) {
  const navigate = useNavigate();
  useEffect(() => {
    onBind((url: string) => {
      const route = resolveInAppImRoute(url, window.location.href, getDesktopImOrigin());
      if (route) navigate(route.appPath);
    });
    return () => onBind(null);
  }, [navigate, onBind]);
  return null;
}

function serializeSliceToPlainText(slice: Slice): string {
  return slice.content.textBetween(0, slice.content.size, "\n", (node) => {
    if (node.type.name === "mention") {
      return String(node.attrs.label ?? "");
    }
    if (node.type.name === "taskLink") {
      return getTaskLinkCanonicalTitle({
        label: String(node.attrs.label ?? ""),
        title: node.attrs.title ? String(node.attrs.title) : undefined,
      });
    }
    if (node.type.name === "inlineEmoji") {
      return String(node.attrs.token ?? "");
    }
    return "";
  });
}

function hasFilePayload(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer) return false;
  if ((dataTransfer.files?.length ?? 0) > 0) return true;
  if (Array.from(dataTransfer.items ?? []).some((item) => item.kind === "file")) return true;
  return Array.from(dataTransfer.types ?? []).includes("Files");
}

function focusEditorAtEnd(editor: Editor, options?: FocusOptions): void {
  const dom = editor.view?.dom;
  if (dom && typeof dom.focus === "function") {
    dom.focus(options);
  }
  editor.commands.focus("end");
}

const editorByDomElement = new WeakMap<HTMLElement, Editor>();

/** Look up the mounted Tiptap `Editor` backing a `.ProseMirror` DOM element (used by tests and diagnostics). */
export function getComposerEditorForElement(el: HTMLElement | null | undefined): Editor | null {
  if (!el) return null;
  return editorByDomElement.get(el) ?? null;
}

function moveSelectionToEndSilently(editor: Editor): void {
  const { state, view } = editor;
  const endSelection = TextSelection.atEnd(state.doc);
  if (state.selection.from === endSelection.from && state.selection.to === endSelection.to) {
    return;
  }
  view.dispatch(state.tr.setSelection(endSelection));
}

function focusEditorKeepSelection(editor: Editor, options?: FocusOptions): void {
  const dom = editor.view?.dom;
  if (dom && typeof dom.focus === "function") {
    dom.focus(options);
  } else {
    editor.commands.focus();
  }
}

export interface ChatComposerProps {
  /** Conversation or thread draft identifier used to isolate local caret and dismiss state. */
  draftScopeKey?: string;
  /** Authenticated account id for scoping recently used emojis. */
  userId?: string | null;
  isGroup: boolean;
  isMobile: boolean;
  /** Controls visibility lifecycle when switching surfaces (e.g. closing mobile thread). */
  visible: boolean;
  disabled?: boolean;
  placeholder: string;
  title?: string;
  inputAriaLabel?: string;
  cancelReplyLabel: string;
  sendAriaLabel?: string;
  replyTestId?: string;
  inputRef: RefObject<ChatComposerHandle | null>;
  draft: string;
  draftMentions: DraftMention[];
  draftTaskLinks?: readonly DraftTaskLink[];
  draftEmojis?: readonly DraftEmoji[];
  replyTo?: ReplyReference;
  artifactQuote?: ComposerArtifactQuote;
  pending: Attachment[];
  uploads: ComposerUpload[];
  retryClock: number;
  slashDismissed: boolean;
  mentionCandidates: MentionCandidate[];
  slashSkills?: SlashSkillCandidate[];
  slashCommands?: SlashCommandCandidate[];
  /** Known `single_thread` agent IDs; when omitted, `/new` remains enabled for standalone callers. */
  singleThreadAgentIds?: ReadonlySet<string>;
  /** Active non-deleted agent IDs participating in this conversation. */
  conversationAgentIds?: readonly string[];
  renderReplyPreview(reply: ReplyReference): ReactNode;
  onDraftPatch(patch: Partial<ComposerSnapshot>): void;
  onAddFiles(files: File[]): void;
  onRemovePending(url: string): void;
  onRemoveUpload(item: ComposerUpload): void;
  onRetryUpload(item: ComposerUpload): void;
  onSubmit(onlyText?: boolean): void;
  onSendSticker?(sticker: MessageSticker): void;
  onOpenTaskLink?(url: string): void;
  onPickerOpenChange?(open: boolean): void;
}

/**
 * Shared Tiptap (ProseMirror) chat composer for both the main conversation pane and thread column.
 *
 * Uses a canonical `paragraph+` document with synchronous DOM `inline + atom` nodes for
 * `@mention`, clickable `TaskLink`, and WYSIWYG `InlineEmoji`, eliminating textarea mirror
 * overlays and fragile UTF-16 offset diffing during CJK IME composition.
 */
export function ChatComposer({
  draftScopeKey,
  userId,
  isGroup,
  isMobile,
  visible,
  disabled = false,
  placeholder,
  title,
  inputAriaLabel,
  cancelReplyLabel,
  sendAriaLabel = "Send",
  replyTestId,
  inputRef,
  draft,
  draftMentions,
  draftTaskLinks = EMPTY_TASK_LINKS,
  draftEmojis = EMPTY_DRAFT_EMOJIS,
  replyTo,
  artifactQuote,
  pending,
  uploads,
  retryClock,
  slashDismissed,
  mentionCandidates,
  slashSkills = [],
  slashCommands = [],
  singleThreadAgentIds,
  conversationAgentIds = [],
  renderReplyPreview,
  onDraftPatch,
  onAddFiles,
  onRemovePending,
  onRemoveUpload,
  onRetryUpload,
  onSubmit,
  onSendSticker,
  onOpenTaskLink,
  onPickerOpenChange,
}: ChatComposerProps) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const inRouter = useInRouterContext();
  const routerOpenRef = useRef<((url: string) => void) | null>(null);
  const bindRouterOpen = useCallback((fn: ((url: string) => void) | null) => {
    routerOpenRef.current = fn;
  }, []);
  const slashWrapRef = useRef<HTMLDivElement | null>(null);
  const emojiTriggerRef = useRef<HTMLButtonElement | null>(null);
  const placeholderRef = useRef(placeholder);
  placeholderRef.current = placeholder;

  const [emojiOpen, setEmojiOpen] = useState(false);
  const [dismissedMentionKey, setDismissedMentionKey] = useState<string | null>(null);
  const [mentionTrigger, setMentionTrigger] = useState<EditorMentionTrigger | null>(null);
  const [rawSlashTrigger, setRawSlashTrigger] = useState<EditorSlashTrigger | null>(null);

  const effectiveMentions = isGroup ? draftMentions : [];
  const resolvedTaskLinks = useMemo(
    () => resolveTaskLinkSpans(draft, draftTaskLinks),
    [draft, draftTaskLinks],
  );
  const resolvedEmojis = useMemo(
    () => resolveDraftEmojiSpans(draft, draftEmojis, resolvedTaskLinks),
    [draft, draftEmojis, resolvedTaskLinks],
  );
  const hasDraftTextOrEmoji = draft.trim().length > 0 || resolvedEmojis.length > 0;

  const incomingDocDigest = useMemo(
    () =>
      computeComposerDocDigest({
        draft,
        draftMentions: effectiveMentions,
        draftTaskLinks: resolvedTaskLinks,
        draftEmojis: resolvedEmojis,
      }),
    [draft, effectiveMentions, resolvedTaskLinks, resolvedEmojis],
  );
  const lastEmittedDocDigestRef = useRef<string>(incomingDocDigest);
  const lastScopeKeyRef = useRef<string | undefined>(draftScopeKey);
  const isHydratingRef = useRef(false);

  const openTaskLink = useCallback(
    (url: string) => {
      if (onOpenTaskLink) {
        onOpenTaskLink(url);
      } else {
        routerOpenRef.current?.(url);
      }
    },
    [onOpenTaskLink],
  );

  // Refs for latest callbacks/state accessed inside ProseMirror editorProps handlers.
  const latestRef = useRef({
    isGroup,
    isMobile,
    disabled,
    slashDismissed,
    mentionCandidates,
    onDraftPatch,
    onAddFiles,
    onSubmit,
    openTaskLink,
    mentionVisible: false,
    hasSelectableMention: false,
    slashMatch: null as EditorSlashTrigger | null,
    hasSelectableSlash: false,
  });

  const refreshTriggers = useCallback((editorInstance: Editor) => {
    const { isGroup: groupMode, mentionCandidates: candidates, slashDismissed: isSlashDismissed } =
      latestRef.current;
    const nextMention = groupMode ? extractMentionTrigger(editorInstance.state) : null;
    setMentionTrigger((prev) =>
      prev?.from === nextMention?.from &&
      prev?.to === nextMention?.to &&
      prev?.query === nextMention?.query
        ? prev
        : nextMention,
    );
    const nextSlash =
      !isSlashDismissed ? extractSlashTrigger(editorInstance.state, candidates) : null;
    setRawSlashTrigger((prev) =>
      prev?.from === nextSlash?.from &&
      prev?.to === nextSlash?.to &&
      prev?.prefix === nextSlash?.prefix &&
      prev?.skillMode === nextSlash?.skillMode &&
      prev?.isAtTrimmedDocEnd === nextSlash?.isAtTrimmedDocEnd &&
      prev?.leadingAgentId === nextSlash?.leadingAgentId
        ? prev
        : nextSlash,
    );
  }, []);

  const extensions = useMemo(
    () =>
      createChatComposerExtensions({
        getPlaceholder: () => placeholderRef.current,
      }),
    [],
  );

  const initialContent = useMemo(
    () =>
      hydrateSnapshotToDoc({
        draft,
        draftMentions: effectiveMentions,
        draftTaskLinks: resolvedTaskLinks,
        draftEmojis: resolvedEmojis,
      }),
    // Only evaluated on initial editor mount; external sync uses useEffect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const editor = useEditor({
    extensions,
    content: initialContent,
    editable: !disabled,
    immediatelyRender: true,
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        class: "chat-pane-composer-input chat-composer-editor",
        ...(placeholder ? { "aria-placeholder": placeholder } : {}),
        ...(inputAriaLabel ? { "aria-label": inputAriaLabel } : {}),
        ...(title ? { title } : {}),
        ...(isMobile ? { enterkeyhint: "enter" } : {}),
        ...(disabled ? { "aria-disabled": "true" } : {}),
      },
      clipboardTextSerializer: serializeSliceToPlainText,
      handleKeyDown: (view: EditorView, event: KeyboardEvent) => {
        const cur = latestRef.current;
        // IME events are already intercepted in handleDOMEvents.keydown so ProseMirror never
        // runs baseKeymap (splitBlock) and never calls preventDefault().
        if (view.composing || event.isComposing || event.keyCode === 229) {
          return false;
        }
        const noModifiers = !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey;

        // 2. Escape when picker is open: leave defaultPrevented=false so window MentionPicker/SlashPicker closes it.
        if (
          event.key === "Escape" &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey &&
          (cur.mentionVisible || cur.slashMatch !== null)
        ) {
          return false;
        }

        // 2b. Held Enter repeat (without Shift): suppress before picker/submit and stop
        //     bubbling so a held IME confirmation Enter never selects a candidate or submits.
        if (event.key === "Enter" && event.repeat && !event.shiftKey) {
          event.preventDefault();
          event.stopPropagation();
          return true;
        }

        // 3. Selectable Mention/Slash picker navigation & confirmation: suppress ProseMirror defaults
        //    without stopPropagation so window bubble listeners in MentionPicker / SlashPicker execute.
        if (cur.hasSelectableMention || cur.hasSelectableSlash) {
          if ((event.key === "ArrowUp" || event.key === "ArrowDown") && noModifiers) {
            return true;
          }
          if (event.key === "Tab" && noModifiers) {
            return true;
          }
          if (event.key === "Enter" && !cur.isMobile && noModifiers) {
            return true;
          }
        }

        // 4. Enter / Shift+Enter / mobile contract.
        if (event.key === "Enter") {
          if (cur.isMobile || event.shiftKey) {
            // Replace any active selection before splitting into a new canonical paragraph (`paragraph+`).
            event.preventDefault();
            const tr = view.state.tr.deleteSelection();
            view.dispatch(tr.split(tr.selection.from).scrollIntoView());
            return true;
          }
          if (noModifiers) {
            event.preventDefault();
            cur.onSubmit(false);
            return true;
          }
        }

        return false;
      },
      handleDrop: (_view: EditorView, event: DragEvent, _slice: Slice, moved: unknown) => {
        if (!moved && hasFilePayload(event.dataTransfer)) {
          // Block ProseMirror's default file/URL text insertion while letting the native
          // drop event bubble up to ancestor AttachmentDropzone for single upload.
          event.preventDefault();
          return true;
        }
        return false;
      },
      handleDOMEvents: {
        keydown: (view: EditorView, event: KeyboardEvent) => {
          if (view.composing || event.isComposing || event.keyCode === 229) {
            // Let the browser / IME own this keystroke natively without ProseMirror's
            // baseKeymap splitting blocks and without calling event.preventDefault().
            return true;
          }
          return false;
        },
        copy: (view: EditorView) => {
          rememberInternalCopySlice(view);
          return false;
        },
        cut: (view: EditorView) => {
          rememberInternalCopySlice(view);
          return false;
        },
        paste: (view: EditorView, event: ClipboardEvent) => {
          const cur = latestRef.current;
          if (cur.disabled) {
            event.preventDefault();
            return true;
          }
          const clipboardData = event.clipboardData;
          if (hasFilePayload(clipboardData)) {
            pasteComposerFiles(event, cur.onAddFiles);
            return true;
          }
          if (typeof clipboardData?.getData !== "function") {
            return false;
          }

          const rawHtml = clipboardData.getData("text/html") ?? "";
          const internalParagraphs = rawHtml ? parseCrewdenClipboardHtml(rawHtml) : null;
          const rawPlain = clipboardData.getData("text/plain") ?? "";
          const normalizedPlain = rawPlain.replace(/\r\n?/g, "\n");
          // macOS WKWebView may expose only `text/plain` on NSPasteboard after Cmd+C; restore
          // internal atoms only when there is no external HTML and the plain text matches exactly.
          const wkWebViewInternalFallback =
            !rawHtml && lastInternalCopy && normalizedPlain === lastInternalCopy.plainText
              ? lastInternalCopy.paragraphs
              : null;

          const paragraphs =
            internalParagraphs ??
            wkWebViewInternalFallback ??
            (rawPlain ? buildHydratedPastedContent(rawPlain) : null);
          if (!paragraphs || paragraphs.length === 0) {
            return false;
          }

          event.preventDefault();
          const payload =
            paragraphs.length === 1 ? (paragraphs[0]?.content ?? []) : paragraphs;
          const activeEditor = editorRef.current;
          if (activeEditor) {
            activeEditor.chain().focus().insertContent(payload).run();
          } else {
            const textFallback = rawPlain.replace(/\r\n?/g, "\n");
            view.dispatch(view.state.tr.insertText(textFallback).scrollIntoView());
          }
          return true;
        },
        click: (view: EditorView, event: MouseEvent) => {
          const cur = latestRef.current;
          if (cur.disabled) return false;
          if (
            event.button !== 0 ||
            event.detail > 1 ||
            event.shiftKey ||
            event.metaKey ||
            event.ctrlKey ||
            event.altKey
          ) {
            return false;
          }
          const target = event.target instanceof Element ? event.target : null;
          const taskLinkEl = target?.closest<HTMLElement>("[data-crewden-task-link]");
          if (!taskLinkEl) return false;
          const url = taskLinkEl.getAttribute("data-crewden-task-link") ?? "";
          if (!url) return false;
          event.preventDefault();
          view.dom.blur();
          cur.openTaskLink(url);
          return true;
        },
      },
    },
    onUpdate: ({ editor: activeEditor }) => {
      if (isHydratingRef.current) return;
      const serialized = serializeDocToSnapshot(activeEditor.state.doc);
      const nextDigest = computeComposerDocDigest(serialized);
      lastEmittedDocDigestRef.current = nextDigest;
      setDismissedMentionKey(null);
      refreshTriggers(activeEditor);
      latestRef.current.onDraftPatch({
        draft: serialized.draft,
        draftMentions: serialized.draftMentions,
        draftTaskLinks: serialized.draftTaskLinks,
        draftEmojis: serialized.draftEmojis,
        slashDismissed: false,
      });
    },
    onSelectionUpdate: ({ editor: activeEditor }) => {
      if (isHydratingRef.current) return;
      refreshTriggers(activeEditor);
    },
  });

  const editorRef = useRef<Editor | null>(null);
  editorRef.current = editor;

  // Bind DOM -> Editor map and initialize end-of-doc caret + triggers once EditorContent mounts.
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (editor.view?.dom) {
      editorByDomElement.set(editor.view.dom, editor);
    }
    isHydratingRef.current = true;
    try {
      moveSelectionToEndSilently(editor);
      refreshTriggers(editor);
    } finally {
      isHydratingRef.current = false;
    }
  }, [editor, refreshTriggers]);

  // Keep dynamic DOM attributes and editable state synced with props.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const nextEditable = !disabled;
    if (editor.isEditable !== nextEditable) {
      editor.setEditable(nextEditable, false);
    }
    const dom = editor.view?.dom;
    if (!dom) return;
    if (inputAriaLabel) dom.setAttribute("aria-label", inputAriaLabel);
    else dom.removeAttribute("aria-label");
    if (placeholder) dom.setAttribute("aria-placeholder", placeholder);
    else dom.removeAttribute("aria-placeholder");
    if (title) dom.setAttribute("title", title);
    else dom.removeAttribute("title");
    if (isMobile) dom.setAttribute("enterkeyhint", "enter");
    else dom.removeAttribute("enterkeyhint");
    if (disabled) dom.setAttribute("aria-disabled", "true");
    else dom.removeAttribute("aria-disabled");
  }, [editor, disabled, inputAriaLabel, placeholder, title, isMobile]);

  // Re-evaluate placeholder decoration when placeholder copy changes.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta("addToHistory", false));
  }, [editor, placeholder]);

  // Hydrate external draft changes (scope switch, quick @, task link append, draftSeed,
  // failed-send re-edit, clear after send, cross-tab sync) while skipping self-echo updates.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const scopeChanged = lastScopeKeyRef.current !== draftScopeKey;
    if (scopeChanged) {
      lastScopeKeyRef.current = draftScopeKey;
      setDismissedMentionKey(null);
      setEmojiOpen(false);
    }
    if (!scopeChanged && incomingDocDigest === lastEmittedDocDigestRef.current) {
      return;
    }
    lastEmittedDocDigestRef.current = incomingDocDigest;
    isHydratingRef.current = true;
    try {
      const nextDoc = hydrateSnapshotToDoc({
        draft,
        draftMentions: effectiveMentions,
        draftTaskLinks: resolvedTaskLinks,
        draftEmojis: resolvedEmojis,
      });
      editor.commands.setContent(nextDoc, { emitUpdate: false });
      moveSelectionToEndSilently(editor);
      refreshTriggers(editor);
    } finally {
      isHydratingRef.current = false;
    }
  }, [
    editor,
    draftScopeKey,
    incomingDocDigest,
    draft,
    effectiveMentions,
    resolvedTaskLinks,
    resolvedEmojis,
    refreshTriggers,
  ]);

  // Expose unified ChatComposerHandle on inputRef and scope focus registry.
  const handle = useMemo<ChatComposerHandle>(
    () => ({
      focus(options?: FocusOptions) {
        const active = editorRef.current;
        if (!active || active.isDestroyed) return;
        focusEditorKeepSelection(active, options);
      },
      focusEnd(options?: FocusOptions) {
        const active = editorRef.current;
        if (!active || active.isDestroyed) return;
        focusEditorAtEnd(active, options);
      },
      contains(node: EventTarget | Node | null) {
        const dom = editorRef.current?.view?.dom;
        if (!dom || !(node instanceof Node)) return false;
        return dom === node || dom.contains(node);
      },
      get domElement() {
        return editorRef.current?.view?.dom ?? null;
      },
    }),
    [],
  );

  useLayoutEffect(() => {
    (inputRef as React.MutableRefObject<ChatComposerHandle | null>).current = handle;
    const unregister = registerComposerHandle(draftScopeKey, handle);
    return () => {
      unregister();
      if (inputRef.current === handle) {
        (inputRef as React.MutableRefObject<ChatComposerHandle | null>).current = null;
      }
    };
  }, [inputRef, handle, draftScopeKey]);

  const mentionQuery = isGroup ? (mentionTrigger?.query ?? null) : null;
  const filteredMentionCandidates = useMemo(
    () => (mentionQuery !== null ? filterMentionCandidates(mentionCandidates, mentionQuery) : []),
    [mentionCandidates, mentionQuery],
  );
  const currentDismissKey =
    mentionTrigger !== null ? `${draftScopeKey ?? ""}::${draft}::${mentionTrigger.from}` : null;
  const mentionDismissed =
    currentDismissKey !== null && dismissedMentionKey === currentDismissKey;
  const mentionVisible =
    isGroup &&
    mentionTrigger !== null &&
    !mentionDismissed &&
    (mentionCandidates.length === 0 || filteredMentionCandidates.length > 0);
  const hasSelectableMention = mentionVisible && filteredMentionCandidates.length > 0;

  const allowNewCommand = useMemo(() => {
    if (!singleThreadAgentIds) return true;
    if (rawSlashTrigger && rawSlashTrigger.leadingAgentIds.length > 0) {
      return rawSlashTrigger.leadingAgentIds.some((id) => singleThreadAgentIds.has(id));
    }
    if (rawSlashTrigger?.hasLeadingMention) return false;
    return conversationAgentIds.some((id) => singleThreadAgentIds.has(id));
  }, [singleThreadAgentIds, rawSlashTrigger, conversationAgentIds]);

  const directControlCommand = Boolean(
    !mentionVisible &&
      !slashDismissed &&
      rawSlashTrigger &&
      !rawSlashTrigger.skillMode &&
      rawSlashTrigger.isAtTrimmedDocEnd &&
      (rawSlashTrigger.prefix === "stop" ||
        (rawSlashTrigger.prefix === "new" && allowNewCommand) ||
        rawSlashTrigger.prefix === "compact"),
  );
  const slashMatch =
    !mentionVisible && !slashDismissed && !directControlCommand ? rawSlashTrigger : null;

  const filteredSlashCandidates = useMemo(
    () =>
      slashMatch !== null
        ? filterSlashCandidates({
            skills: slashSkills,
            commands: slashCommands,
            query: slashMatch.prefix,
            skillMode: slashMatch.skillMode,
            isGroup,
            builtInDescriptions: {
              stop: t("chat.slash.stopDesc"),
              new: t(isGroup ? "chat.slash.newGroupDesc" : "chat.slash.newDesc"),
              compact: t("chat.slash.compactDesc"),
            },
            leadingAgentId: slashMatch.leadingAgentId,
            allowNewCommand,
          })
        : [],
    [slashMatch, slashSkills, slashCommands, isGroup, allowNewCommand, t],
  );
  const hasSelectableSlash = slashMatch !== null && filteredSlashCandidates.length > 0;

  // Sync latest ref for ProseMirror handlers every render.
  latestRef.current = {
    isGroup,
    isMobile,
    disabled,
    slashDismissed,
    mentionCandidates,
    onDraftPatch,
    onAddFiles,
    onSubmit,
    openTaskLink,
    mentionVisible,
    hasSelectableMention,
    slashMatch,
    hasSelectableSlash,
  };

  useEffect(() => {
    setEmojiOpen(false);
  }, [draftScopeKey, disabled]);

  const pickerOpen = mentionVisible || slashMatch !== null || emojiOpen;
  useEffect(() => {
    onPickerOpenChange?.(pickerOpen);
    return () => {
      if (pickerOpen) onPickerOpenChange?.(false);
    };
  }, [onPickerOpenChange, pickerOpen]);

  // Dismiss slash picker on outside mousedown without swallowing composer clicks.
  const slashOpen = slashMatch !== null;
  useEffect(() => {
    if (!slashOpen) return;
    function onOutsideMouseDown(e: MouseEvent) {
      const target = e.target as Node | null;
      if (!target) return;
      if (slashWrapRef.current?.contains(target)) return;
      if (handle.contains(target)) return;
      onDraftPatch({ slashDismissed: true });
    }
    document.addEventListener("mousedown", onOutsideMouseDown);
    return () => document.removeEventListener("mousedown", onOutsideMouseDown);
  }, [slashOpen, handle, onDraftPatch]);

  // Re-evaluate slash trigger when slashDismissed flips back to false or mention candidates update.
  useEffect(() => {
    if (editor && !editor.isDestroyed) {
      refreshTriggers(editor);
    }
  }, [editor, slashDismissed, mentionCandidates, isGroup, refreshTriggers]);

  const uploadingCount = uploads.filter(
    (item) => item.status === "queued" || item.status === "uploading",
  ).length;
  const failedUploads = uploads.filter((item) => item.status === "failed");
  const standalonePending = pending.filter(
    (att) => !uploads.some((item) => item.attachment?.url === att.url),
  );

  function handleMentionSelect(c: MentionCandidate) {
    if (!editor || !mentionTrigger) return;
    setDismissedMentionKey(null);
    insertMentionAtTrigger(editor, mentionTrigger, c);
  }

  function handleSlashSelect(c: SlashCandidate) {
    if (!editor) return;
    const trigger: EditorSlashTrigger = slashMatch ?? {
      from: 1,
      to: Math.max(1, editor.state.doc.content.size - 1),
      start: 0,
      end: draft.length,
      skillMode: false,
      prefix: "",
      hasLeadingMention: false,
      leadingAgentId: null,
      leadingAgentIds: [],
      isAtTrimmedDocEnd: false,
    };
    setDismissedMentionKey(null);
    const prevDigest = lastEmittedDocDigestRef.current;
    insertSlashAtTrigger(editor, trigger, c, isGroup, mentionCandidates);
    // If replacing a mid-token slash produced identical text (e.g. `/ef|fort` -> `/effort`),
    // onUpdate may not fire; emit the current snapshot so slash confirmation always settles.
    const serialized = serializeDocToSnapshot(editor.state.doc);
    const nextDigest = computeComposerDocDigest(serialized);
    if (nextDigest === prevDigest) {
      latestRef.current.onDraftPatch({
        draft: serialized.draft,
        draftMentions: serialized.draftMentions,
        draftTaskLinks: serialized.draftTaskLinks,
        draftEmojis: serialized.draftEmojis,
        slashDismissed: false,
      });
    }
    refreshTriggers(editor);
  }

  function handleInlineEmojiSelect(emoji: DefaultInlineEmoji, token: string) {
    if (!editor) return;
    insertInlineEmojiAtEditorSelection(editor, emoji.id, token, !isMobile);
  }

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    onSubmit(false);
  }

  return (
    <form className="chat-pane-composer" onSubmit={handleFormSubmit} data-composer-visible={visible ? "true" : "false"}>
      {inRouter && <RoutedTaskLinkBridge onBind={bindRouterOpen} />}
      {replyTo && (
        <div
          className="chat-composer-reply"
          data-testid={replyTestId}
          data-quoted-excerpt={replyTo.quoted_text ? "true" : undefined}
        >
          <div>
            <strong>
              {replyTo.quoted_text
                ? zh
                  ? `引用 ${replyTo.sender.display_name ?? replyTo.sender.id}`
                  : `Quoting ${replyTo.sender.display_name ?? replyTo.sender.id}`
                : zh
                  ? `回复 ${replyTo.sender.display_name ?? replyTo.sender.id}`
                  : `Reply to ${replyTo.sender.display_name ?? replyTo.sender.id}`}
            </strong>
            <span>{renderReplyPreview(replyTo)}</span>
          </div>
          <button
            type="button"
            disabled={disabled}
            aria-label={cancelReplyLabel}
            onClick={() => {
              onDraftPatch({ replyTo: undefined });
              handle.focus();
            }}
          >
            ×
          </button>
        </div>
      )}
      {artifactQuote && (
        <div
          className="chat-composer-reply"
          data-testid="composer-artifact-quote"
          data-quoted-excerpt={artifactQuote.excerpt ? "true" : undefined}
        >
          <div>
            <strong>{zh ? "引用" : "Quoting"}</strong>
            <span>
              {artifactQuote.excerpt
                ? `${artifactQuote.label} · ${artifactQuote.excerpt}`
                : artifactQuote.label}
            </span>
          </div>
          <button
            type="button"
            disabled={disabled}
            aria-label={cancelReplyLabel}
            onClick={() => {
              onDraftPatch({ artifactQuote: undefined });
              handle.focus();
            }}
          >
            ×
          </button>
        </div>
      )}
      <div className="chat-pane-composer-dropzone">
        <div className="chat-composer-input">
          {(standalonePending.length > 0 || uploads.length > 0) && (
            <div className="chat-pane-composer-chips">
              {standalonePending.map((att) => (
                <AttachmentChip
                  key={att.url}
                  attachment={att}
                  onRemove={() => onRemovePending(att.url)}
                  removeDisabled={disabled}
                />
              ))}
              {uploads.map((item) => (
                <ComposerAttachmentCard
                  key={item.id}
                  item={item}
                  busy={disabled}
                  retryClock={retryClock}
                  onRemove={() => onRemoveUpload(item)}
                  onRetry={() => onRetryUpload(item)}
                />
              ))}
            </div>
          )}
          {failedUploads.length > 0 && (
            <div className="chat-composer-attachment-hint">
              <button
                type="button"
                disabled={disabled || uploadingCount > 0 || !hasDraftTextOrEmoji}
                onClick={() => onSubmit(true)}
              >
                {zh ? "仅发送文字" : "Send text only"}
              </button>
            </div>
          )}
          <div className="chat-pane-composer-row">
            <div className="chat-composer-leading-actions">
              <ComposerAttachmentButton onAdd={onAddFiles} disabled={disabled} />
              <button
                ref={emojiTriggerRef}
                type="button"
                className={`chat-composer-emoji-btn${emojiOpen ? " chat-composer-emoji-btn--active" : ""}`}
                title={t("chat.emoji.buttonLabel")}
                aria-label={t("chat.emoji.buttonLabel")}
                aria-expanded={emojiOpen}
                aria-haspopup="dialog"
                data-testid="composer-emoji-trigger"
                disabled={disabled}
                onClick={() => setEmojiOpen((prev) => !prev)}
              >
                <Smile size={18} aria-hidden="true" />
              </button>
            </div>
            <EmojiPicker
              open={emojiOpen && !disabled}
              isMobile={isMobile}
              userId={userId}
              triggerRef={emojiTriggerRef}
              onSelectInlineEmoji={handleInlineEmojiSelect}
              onSelectSticker={(sticker) => {
                onSendSticker?.(sticker);
              }}
              onClose={() => setEmojiOpen(false)}
            />
            {mentionVisible && mentionQuery !== null && (
              <MentionPicker
                candidates={mentionCandidates}
                query={mentionQuery}
                isMobile={isMobile}
                ownerInputRef={inputRef}
                onSelect={handleMentionSelect}
                onClose={() => setDismissedMentionKey(currentDismissKey)}
              />
            )}
            {slashMatch !== null && (
              <SlashPicker
                containerRef={slashWrapRef}
                skills={slashSkills}
                commands={slashCommands}
                query={slashMatch.prefix}
                skillMode={slashMatch.skillMode}
                isGroup={isGroup}
                isMobile={isMobile}
                leadingAgentId={slashMatch.leadingAgentId}
                allowNewCommand={allowNewCommand}
                ownerInputRef={inputRef}
                onSelect={handleSlashSelect}
                onClose={() => onDraftPatch({ slashDismissed: true })}
              />
            )}
            <div className="chat-composer-editor-wrapper">
              <EditorContent editor={editor} className="chat-composer-editor-host" />
            </div>
            <button
              type="submit"
              className="chat-pane-composer-send"
              disabled={
                disabled ||
                uploadingCount > 0 ||
                failedUploads.length > 0 ||
                (!hasDraftTextOrEmoji && pending.length === 0)
              }
              aria-label={sendAriaLabel}
            >
              <ArrowUp size={18} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </form>
  );
}
