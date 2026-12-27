import { ArrowUp, ListChecks, Smile } from "lucide-react";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from "react";
import { useInRouterContext, useNavigate } from "react-router-dom";

import { getDesktopImOrigin } from "../../../desktop/desktop-context";
import { useTranslation } from "../../../i18n";
import { resolveInAppImRoute } from "../../navigation/in-app-im-link";
import { AttachmentChip } from "../attachments/attachment-chip";
import { ComposerAttachmentCard } from "../attachments/composer-attachment-card";
import { pasteComposerFiles } from "../attachments/use-attachment-upload";
import type { Attachment, MentionCandidate, MessageSticker, ReplyReference } from "../chat-types";
import { findInlineEmojiById, type DefaultInlineEmoji } from "@nano/product-contracts/default-emojis";
import {
  COMPOSER_EMOJI_PLACEHOLDER,
  insertHydratedPasteAtSelection,
  insertInlineEmojiAtSelection,
  reconcileDraftEmojis,
  resolveDraftEmojiSpans,
  serializeDraftSelectionForClipboard,
  shiftEmojisForEdit,
  tryAtomicEmojiBackspace,
  type DraftEmoji,
} from "../emoji/composer-emoji";
import { InlineEmojiIcon } from "../emoji/emoji-art";
import { EmojiPicker } from "../emoji/emoji-picker";
import type { ComposerArtifactQuote, ComposerSnapshot, ComposerUpload } from "./composer-draft-store";
import { ComposerAttachmentButton, handleNativeComposerEnter, useComposerHeight } from "./composer-controls";
import {
  applyMentionSelection,
  filterMentionCandidates,
  matchMentionTrigger,
  reconcileDraftMentions,
  resolveMentionSpans,
  tryAtomicMentionBackspace,
  type DraftMention,
} from "./composer-mentions";
import {
  reconcileDraftTaskLinks,
  resolveTaskLinkSpans,
  shiftTaskLinksForEdit,
  splitTaskLinkMirrorParts,
  TASK_LINK_ICON_PLACEHOLDER,
  tryAtomicTaskLinkDeletion,
  type DraftTaskLink,
} from "./composer-task-links";
import { MentionPicker } from "./mention-picker";
import {
  filterSlashCandidates,
  matchSlashTrigger,
  type SlashCandidate,
  type SlashCommandCandidate,
  type SlashSkillCandidate,
} from "./slash-candidates";
import { SlashPicker } from "./slash-picker";

const EMPTY_TASK_LINKS: readonly DraftTaskLink[] = [];
const EMPTY_DRAFT_EMOJIS: readonly DraftEmoji[] = [];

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

/**
 * Build the overlay mirror nodes highlighting bound `@mention` spans (in groups),
 * inline clickable task links, and WYSIWYG inline Crewden emojis so visual styling matches outgoing messages.
 */
export function buildMirrorNodes(
  text: string,
  mentions: readonly DraftMention[] = [],
  isGroup = true,
  taskLinks: readonly DraftTaskLink[] = [],
  hoveredTaskLinkIndex: number | null = null,
  emojis: readonly DraftEmoji[] = [],
): ReactNode[] {
  const nodes: ReactNode[] = [];
  const resolvedLinks = resolveTaskLinkSpans(text, taskLinks);
  const resolvedEmojis = resolveDraftEmojiSpans(text, emojis, resolvedLinks);
  const resolvedMentions =
    isGroup && mentions.length > 0
      ? resolveMentionSpans(text, mentions).filter(
          (m) =>
            !resolvedLinks.some((l) => m.start < l.end && m.end > l.start) &&
            !resolvedEmojis.some((e) => m.start < e.end && m.end > e.start),
        )
      : [];

  type MirrorToken =
    | { kind: "mention"; start: number; end: number; key: string }
    | { kind: "task_link"; start: number; end: number; key: string; span: DraftTaskLink; index: number }
    | { kind: "emoji"; start: number; end: number; key: string; emoji: DraftEmoji };

  const tokens: MirrorToken[] = [
    ...resolvedMentions.map((span) => ({
      kind: "mention" as const,
      start: span.start,
      end: span.end,
      key: `mention:${span.start}:${span.target_id}`,
    })),
    ...resolvedLinks.map((span, index) => ({
      kind: "task_link" as const,
      start: span.start,
      end: span.end,
      key: `task:${span.start}:${span.url}`,
      span,
      index,
    })),
    ...resolvedEmojis.map((emoji) => ({
      kind: "emoji" as const,
      start: emoji.start,
      end: emoji.end,
      key: `emoji:${emoji.start}:${emoji.id}`,
      emoji,
    })),
  ];

  if (tokens.length > 0) {
    tokens.sort((a, b) => a.start - b.start);
    let last = 0;
    for (const token of tokens) {
      if (token.start < last) continue;
      if (token.start > last) nodes.push(text.slice(last, token.start));
      if (token.kind === "mention") {
        nodes.push(
          <mark key={token.key} className="chat-composer-mention-highlight">
            {text.slice(token.start, token.end)}
          </mark>,
        );
      } else if (token.kind === "emoji") {
        const def = findInlineEmojiById(token.emoji.id);
        nodes.push(
          <span
            key={token.key}
            className="chat-composer-emoji-slot"
            data-composer-emoji-id={token.emoji.id}
            data-composer-emoji-token={token.emoji.token}
          >
            {COMPOSER_EMOJI_PLACEHOLDER}
            {def && (
              <span className="chat-composer-emoji-art" aria-hidden="true">
                <InlineEmojiIcon
                  emoji={def}
                  token={token.emoji.token}
                  lang={token.emoji.token.startsWith(":") ? "en" : "zh"}
                  size="inline"
                  decorative
                />
              </span>
            )}
          </span>,
        );
      } else {
        const hovered = hoveredTaskLinkIndex === token.index;
        const parts = splitTaskLinkMirrorParts(token.span);
        nodes.push(
          <span
            key={token.key}
            className={
              hovered ? "chat-composer-task-link chat-composer-task-link--hovered" : "chat-composer-task-link"
            }
            data-task-link-index={token.index}
            data-task-link-url={token.span.url}
          >
            {parts.hasIconSlot && (
              <span className="chat-composer-task-link-icon-slot">
                {TASK_LINK_ICON_PLACEHOLDER}
                <ListChecks className="chat-composer-task-link-icon" aria-hidden="true" />
              </span>
            )}
            {parts.prefixText && (
              <span className="chat-composer-task-link-prefix">{parts.prefixText}</span>
            )}
            <span className="chat-composer-task-link-title">{parts.titleText}</span>
          </span>,
        );
      }
      last = token.end;
    }
    if (last < text.length) nodes.push(text.slice(last));
  } else if (text.length > 0) {
    nodes.push(text);
  }
  // Mirror needs a trailing zero-width space so the last line has correct height.
  nodes.push("\u200B");
  return nodes;
}

export interface ChatComposerProps {
  /** Conversation or thread draft identifier used to isolate local caret and dismiss state. */
  draftScopeKey?: string;
  /** Authenticated account id for scoping recently used emojis. */
  userId?: string | null;
  isGroup: boolean;
  isMobile: boolean;
  /** Controls `useComposerHeight` measurement when the composer becomes visible (e.g. closing mobile thread). */
  visible: boolean;
  disabled?: boolean;
  placeholder: string;
  title?: string;
  inputAriaLabel?: string;
  cancelReplyLabel: string;
  sendAriaLabel?: string;
  replyTestId?: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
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

/** Shared controlled chat composer for both the main conversation pane and the thread column. */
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
  const mirrorRef = useRef<HTMLDivElement | null>(null);
  const slashWrapRef = useRef<HTMLDivElement | null>(null);
  const emojiTriggerRef = useRef<HTMLButtonElement | null>(null);
  const pointerDownRef = useRef<{ x: number; y: number; button: number } | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [hoveredTaskLinkIndex, setHoveredTaskLinkIndex] = useState<number | null>(null);
  const [dismissedMentionKey, setDismissedMentionKey] = useState<string | null>(null);
  const [selectionState, setSelectionState] = useState(() => ({
    scopeKey: draftScopeKey,
    draft,
    start: draft.length,
    end: draft.length,
  }));

  // On mount, scope switch, or external draft mutation (insertMention / re-edit / draftSeed / clear),
  // default the caret to the end of `draft` so restored `@mention` drafts reopen cleanly.
  const currentSelection =
    selectionState.scopeKey === draftScopeKey && selectionState.draft === draft
      ? {
          start: Math.max(0, Math.min(selectionState.start, draft.length)),
          end: Math.max(0, Math.min(selectionState.end, draft.length)),
        }
      : { start: draft.length, end: draft.length };

  useEffect(() => {
    setDismissedMentionKey(null);
    setHoveredTaskLinkIndex(null);
  }, [draftScopeKey]);

  const resolvedTaskLinks = useMemo(
    () => resolveTaskLinkSpans(draft, draftTaskLinks),
    [draft, draftTaskLinks],
  );
  const resolvedEmojis = useMemo(
    () => resolveDraftEmojiSpans(draft, draftEmojis, resolvedTaskLinks),
    [draft, draftEmojis, resolvedTaskLinks],
  );
  const hasDraftTextOrEmoji = draft.trim().length > 0 || resolvedEmojis.length > 0;

  const mentionMatch = useMemo(
    () =>
      isGroup
        ? matchMentionTrigger(
            draft,
            currentSelection.start,
            currentSelection.end,
            draftMentions,
            resolvedTaskLinks,
          )
        : null,
    [isGroup, draft, currentSelection.start, currentSelection.end, draftMentions, resolvedTaskLinks],
  );
  const mentionQuery = mentionMatch?.query ?? null;
  const filteredMentionCandidates = useMemo(
    () => (mentionQuery !== null ? filterMentionCandidates(mentionCandidates, mentionQuery) : []),
    [mentionCandidates, mentionQuery],
  );
  const currentDismissKey =
    mentionMatch !== null ? `${draftScopeKey ?? ""}::${draft}::${mentionMatch.start}` : null;
  const mentionDismissed =
    currentDismissKey !== null && dismissedMentionKey === currentDismissKey;
  const mentionVisible =
    isGroup &&
    mentionMatch !== null &&
    !mentionDismissed &&
    (mentionCandidates.length === 0 || filteredMentionCandidates.length > 0);
  const hasSelectableMention = mentionVisible && filteredMentionCandidates.length > 0;
  const rawSlashMatch = useMemo(
    () =>
      !mentionVisible && !slashDismissed
        ? matchSlashTrigger(
            draft,
            currentSelection.start,
            currentSelection.end,
            draftMentions,
            mentionCandidates,
            resolvedTaskLinks,
          )
        : null,
    [
      mentionVisible,
      slashDismissed,
      draft,
      currentSelection.start,
      currentSelection.end,
      draftMentions,
      mentionCandidates,
      resolvedTaskLinks,
    ],
  );
  const allowNewCommand = useMemo(() => {
    if (!singleThreadAgentIds) return true;
    if (rawSlashMatch && rawSlashMatch.leadingAgentIds.length > 0) {
      return rawSlashMatch.leadingAgentIds.some((id) => singleThreadAgentIds.has(id));
    }
    if (rawSlashMatch?.hasLeadingMention) return false;
    return conversationAgentIds.some((id) => singleThreadAgentIds.has(id));
  }, [singleThreadAgentIds, rawSlashMatch, conversationAgentIds]);
  const directControlCommand = Boolean(
    rawSlashMatch &&
      !rawSlashMatch.skillMode &&
      rawSlashMatch.end === draft.trimEnd().length &&
      currentSelection.start === draft.trimEnd().length &&
      (rawSlashMatch.prefix === "stop" ||
        (rawSlashMatch.prefix === "new" && allowNewCommand) ||
        rawSlashMatch.prefix === "compact"),
  );
  const slashMatch = directControlCommand ? null : rawSlashMatch;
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
      if (inputRef.current?.contains(target)) return;
      onDraftPatch({ slashDismissed: true });
    }
    document.addEventListener("mousedown", onOutsideMouseDown);
    return () => document.removeEventListener("mousedown", onOutsideMouseDown);
  }, [slashOpen, inputRef, onDraftPatch]);

  useComposerHeight(inputRef, draft, visible);

  const syncMirrorScroll = useCallback(() => {
    if (mirrorRef.current && inputRef.current) {
      mirrorRef.current.scrollTop = inputRef.current.scrollTop;
    }
  }, [inputRef]);

  const handleTextareaScroll = useCallback(() => {
    syncMirrorScroll();
    setHoveredTaskLinkIndex(null);
  }, [syncMirrorScroll]);

  const findTaskLinkAtPoint = useCallback(
    (clientX: number, clientY: number): { index: number; url: string } | null => {
      const mirror = mirrorRef.current;
      if (!mirror || resolvedTaskLinks.length === 0) return null;
      const clip = mirror.getBoundingClientRect();
      if (
        clip.width <= 0 ||
        clip.height <= 0 ||
        clientX < clip.left ||
        clientX > clip.right ||
        clientY < clip.top ||
        clientY > clip.bottom
      ) {
        return null;
      }
      const spans = mirror.querySelectorAll<HTMLElement>("[data-task-link-index]");
      for (const el of spans) {
        const rects = el.getClientRects();
        for (let i = 0; i < rects.length; i += 1) {
          const rect = rects[i]!;
          if (rect.width <= 0 || rect.height <= 0) continue;
          const left = Math.max(rect.left, clip.left);
          const right = Math.min(rect.right, clip.right);
          const top = Math.max(rect.top, clip.top);
          const bottom = Math.min(rect.bottom, clip.bottom);
          if (clientX >= left && clientX <= right && clientY >= top && clientY <= bottom) {
            const idx = Number(el.dataset.taskLinkIndex);
            const url = el.dataset.taskLinkUrl ?? "";
            if (Number.isInteger(idx) && url) {
              return { index: idx, url };
            }
          }
        }
      }
      return null;
    },
    [resolvedTaskLinks.length],
  );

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

  const applyAtomicTaskLinkDeletion = useCallback(
    (selStart: number, selEnd: number, direction: "backward" | "forward"): boolean => {
      const removed = tryAtomicTaskLinkDeletion(
        draft,
        draftMentions,
        resolvedTaskLinks,
        selStart,
        selEnd,
        direction,
      );
      if (!removed) return false;
      const removedLen = draft.length - removed.draft.length;
      const nextEmojis = shiftEmojisForEdit(
        draft,
        resolvedEmojis,
        removed.cursor,
        removed.cursor + removedLen,
        -removedLen,
        removed.draft,
        removed.taskLinks,
      );
      setDismissedMentionKey(null);
      setHoveredTaskLinkIndex(null);
      setSelectionState({
        scopeKey: draftScopeKey,
        draft: removed.draft,
        start: removed.cursor,
        end: removed.cursor,
      });
      onDraftPatch({
        draft: removed.draft,
        draftMentions: removed.mentions,
        draftTaskLinks: removed.taskLinks,
        draftEmojis: nextEmojis,
        slashDismissed: false,
      });
      const el = inputRef.current;
      if (el) {
        requestAnimationFrame(() => {
          el.setSelectionRange(removed.cursor, removed.cursor);
          syncMirrorScroll();
        });
      }
      return true;
    },
    [draft, draftMentions, draftScopeKey, inputRef, onDraftPatch, resolvedEmojis, resolvedTaskLinks, syncMirrorScroll],
  );

  const applyAtomicEmojiDeletion = useCallback(
    (selStart: number, selEnd: number): boolean => {
      const removed = tryAtomicEmojiBackspace({
        draft,
        draftMentions,
        draftTaskLinks: resolvedTaskLinks,
        draftEmojis: resolvedEmojis,
        selectionStart: selStart,
        selectionEnd: selEnd,
      });
      if (!removed) return false;
      setDismissedMentionKey(null);
      setHoveredTaskLinkIndex(null);
      setSelectionState({
        scopeKey: draftScopeKey,
        draft: removed.draft,
        start: removed.cursor,
        end: removed.cursor,
      });
      onDraftPatch({
        draft: removed.draft,
        draftMentions: removed.mentions,
        draftTaskLinks: removed.taskLinks,
        draftEmojis: removed.emojis,
        slashDismissed: false,
      });
      const el = inputRef.current;
      if (el) {
        requestAnimationFrame(() => {
          el.setSelectionRange(removed.cursor, removed.cursor);
          syncMirrorScroll();
        });
      }
      return true;
    },
    [draft, draftMentions, draftScopeKey, inputRef, onDraftPatch, resolvedEmojis, resolvedTaskLinks, syncMirrorScroll],
  );

  // React 19 JSX `onBeforeInput` does not dispatch `deleteContentBackward`/`deleteContentForward`;
  // bind a native `beforeinput` listener so soft keyboards and compliant browsers delete links and inline emojis atomically.
  useEffect(() => {
    const el = inputRef.current;
    if (!el || (resolvedTaskLinks.length === 0 && !draft.includes("]") && !draft.includes(":"))) return;
    const onNativeBeforeInput = (event: InputEvent) => {
      if (event.isComposing) return;
      if (event.inputType !== "deleteContentBackward" && event.inputType !== "deleteContentForward") {
        return;
      }
      const selStart = el.selectionStart ?? currentSelection.start;
      const selEnd = el.selectionEnd ?? currentSelection.end;
      const direction = event.inputType === "deleteContentBackward" ? "backward" : "forward";
      if (resolvedTaskLinks.length > 0 && applyAtomicTaskLinkDeletion(selStart, selEnd, direction)) {
        event.preventDefault();
        return;
      }
      if (direction === "backward" && applyAtomicEmojiDeletion(selStart, selEnd)) {
        event.preventDefault();
      }
    };
    el.addEventListener("beforeinput", onNativeBeforeInput as EventListener);
    return () => {
      el.removeEventListener("beforeinput", onNativeBeforeInput as EventListener);
    };
  }, [
    applyAtomicEmojiDeletion,
    applyAtomicTaskLinkDeletion,
    currentSelection.end,
    currentSelection.start,
    draft,
    inputRef,
    resolvedTaskLinks.length,
  ]);

  useLayoutEffect(() => {
    if (!visible) return;
    syncMirrorScroll();
  }, [draft, visible, draftScopeKey, syncMirrorScroll]);

  const syncSelectionFromElement = useCallback(
    (el: HTMLTextAreaElement) => {
      const start = el.selectionStart ?? el.value.length;
      const end = el.selectionEnd ?? start;
      setSelectionState((prev) =>
        prev.scopeKey === draftScopeKey &&
        prev.draft === draft &&
        prev.start === start &&
        prev.end === end
          ? prev
          : { scopeKey: draftScopeKey, draft, start, end },
      );
    },
    [draftScopeKey, draft],
  );

  const uploadingCount = uploads.filter((item) => item.status === "queued" || item.status === "uploading").length;
  const failedUploads = uploads.filter((item) => item.status === "failed");
  const standalonePending = pending.filter((att) => !uploads.some((item) => item.attachment?.url === att.url));
  const maxRows = isMobile ? 4 : 5;
  const composerRows = Math.min(maxRows, draft.split("\n").length);

  function handleSlashSelect(c: SlashCandidate) {
    const match = slashMatch ?? {
      start: 0,
      end: draft.length,
      skillMode: false,
      prefix: "",
      hasLeadingMention: false,
      leadingAgentId: null,
      leadingAgentIds: [],
    };
    const baseToken = c.kind === "command" ? `/${c.name}` : `/skill:${c.name}`;
    const after = draft.slice(match.end);
    const hasTrailingSpace = after.startsWith(" ");
    const target =
      isGroup && c.kind === "command" && c.targetAgentId
        ? mentionCandidates.find((candidate) => candidate.agent_id === c.targetAgentId)
        : undefined;

    // Always replace only the `/...` token (`match.start`) so prior `@mentions` (e.g. `@张小明 `) are
    // never wiped. If the selected Agent-scoped command's target is not already in leading `@` mentions,
    // prepend `@Target ` right at `match.start`.
    const reuseLeadingTarget = Boolean(
      target?.agent_id &&
        (match.leadingAgentIds.includes(target.agent_id) ||
          (match.hasLeadingMention && match.leadingAgentId === target.agent_id)),
    );
    const replaceStart = match.start;
    const prefixBefore = draft.slice(0, replaceStart);
    const label = target && !reuseLeadingTarget ? `@${target.display_name}` : "";
    const insertionCore = label ? `${label} ${baseToken}` : baseToken;
    const insertion = hasTrailingSpace ? insertionCore : `${insertionCore} `;
    const nextDraft = `${prefixBefore}${insertion}${after}`;
    const nextCursor = prefixBefore.length + insertionCore.length + 1;
    const delta = insertion.length - (match.end - replaceStart);

    const resolvedMentions = resolveMentionSpans(draft, draftMentions);
    const preservedBefore = resolvedMentions.filter((span) => span.end <= replaceStart);
    const shiftedAfter = resolvedMentions
      .filter((span) => span.start >= match.end)
      .map((span) => ({
        ...span,
        start: span.start + delta,
        end: span.end + delta,
      }));
    const injectedMention: DraftMention[] =
      target && !reuseLeadingTarget
        ? [
            {
              label,
              type: "user",
              target_id: target.user_id,
              start: replaceStart,
              end: replaceStart + label.length,
            },
          ]
        : [];
    const nextMentions: DraftMention[] = [...preservedBefore, ...injectedMention, ...shiftedAfter];
    const nextTaskLinks = shiftTaskLinksForEdit(
      draft,
      resolvedTaskLinks,
      replaceStart,
      match.end,
      delta,
      nextDraft,
    );
    const nextEmojis = shiftEmojisForEdit(
      draft,
      resolvedEmojis,
      replaceStart,
      match.end,
      delta,
      nextDraft,
      nextTaskLinks,
    );

    setDismissedMentionKey(null);
    setSelectionState({
      scopeKey: draftScopeKey,
      draft: nextDraft,
      start: nextCursor,
      end: nextCursor,
    });
    onDraftPatch({
      draft: nextDraft,
      draftMentions: nextMentions,
      draftTaskLinks: nextTaskLinks,
      draftEmojis: nextEmojis,
      slashDismissed: false,
    });
    const el = inputRef.current;
    if (el) {
      el.focus();
      requestAnimationFrame(() => {
        el.setSelectionRange(nextCursor, nextCursor);
        syncMirrorScroll();
      });
    }
  }

  function handleMentionSelect(c: MentionCandidate) {
    if (!mentionMatch) return;
    const next = applyMentionSelection(draft, draftMentions, mentionMatch, c);
    const delta = next.draft.length - draft.length;
    const nextTaskLinks = shiftTaskLinksForEdit(
      draft,
      resolvedTaskLinks,
      mentionMatch.start,
      mentionMatch.end,
      delta,
      next.draft,
    );
    const nextEmojis = shiftEmojisForEdit(
      draft,
      resolvedEmojis,
      mentionMatch.start,
      mentionMatch.end,
      delta,
      next.draft,
      nextTaskLinks,
    );
    setDismissedMentionKey(null);
    setSelectionState({
      scopeKey: draftScopeKey,
      draft: next.draft,
      start: next.cursor,
      end: next.cursor,
    });
    onDraftPatch({
      draft: next.draft,
      draftMentions: next.mentions,
      draftTaskLinks: nextTaskLinks,
      draftEmojis: nextEmojis,
      slashDismissed: false,
    });
    const el = inputRef.current;
    if (el) {
      el.focus();
      requestAnimationFrame(() => {
        el.setSelectionRange(next.cursor, next.cursor);
        syncMirrorScroll();
      });
    }
  }

  function handleChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    const rawNextDraft = e.target.value;
    const rawSelStart = e.target.selectionStart ?? rawNextDraft.length;
    const rawSelEnd = e.target.selectionEnd ?? rawSelStart;
    const reconciledLinks = reconcileDraftTaskLinks(
      draft,
      rawNextDraft,
      resolvedTaskLinks,
      rawSelStart,
    );
    const nextDraft = reconciledLinks.draft;
    const selStart = reconciledLinks.expandedAtomic
      ? (reconciledLinks.cursor ?? rawSelStart)
      : rawSelStart;
    const selEnd = reconciledLinks.expandedAtomic ? selStart : rawSelEnd;
    const nextMentions = reconcileDraftMentions(draft, nextDraft, draftMentions, selStart);
    const nextEmojis = reconcileDraftEmojis(
      draft,
      nextDraft,
      resolvedEmojis,
      selStart,
      reconciledLinks.taskLinks,
    );
    setDismissedMentionKey(null);
    if (reconciledLinks.expandedAtomic) {
      setHoveredTaskLinkIndex(null);
    }
    setSelectionState({
      scopeKey: draftScopeKey,
      draft: nextDraft,
      start: selStart,
      end: selEnd,
    });
    onDraftPatch({
      draft: nextDraft,
      draftMentions: nextMentions,
      draftTaskLinks: reconciledLinks.taskLinks,
      draftEmojis: nextEmojis,
      slashDismissed: false,
    });
    if (reconciledLinks.expandedAtomic) {
      const el = inputRef.current;
      if (el) {
        requestAnimationFrame(() => {
          el.setSelectionRange(selStart, selStart);
          syncMirrorScroll();
        });
      }
    }
  }

  function handleSelectionSync(e: SyntheticEvent<HTMLTextAreaElement>) {
    syncSelectionFromElement(e.currentTarget);
  }

  function handlePointerDown(e: ReactPointerEvent<HTMLTextAreaElement>) {
    pointerDownRef.current = { x: e.clientX, y: e.clientY, button: e.button };
  }

  function handleMouseMove(e: ReactMouseEvent<HTMLTextAreaElement>) {
    if (disabled || resolvedTaskLinks.length === 0) {
      if (hoveredTaskLinkIndex !== null) setHoveredTaskLinkIndex(null);
      return;
    }
    const hit = findTaskLinkAtPoint(e.clientX, e.clientY);
    const nextIdx = hit ? hit.index : null;
    if (nextIdx !== hoveredTaskLinkIndex) {
      setHoveredTaskLinkIndex(nextIdx);
    }
  }

  function handleMouseLeave() {
    if (hoveredTaskLinkIndex !== null) {
      setHoveredTaskLinkIndex(null);
    }
  }

  function handleTextareaClick(e: ReactMouseEvent<HTMLTextAreaElement>) {
    handleSelectionSync(e);
    if (disabled || resolvedTaskLinks.length === 0) return;
    if (e.button !== 0 || e.detail > 1 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) {
      return;
    }
    const down = pointerDownRef.current;
    pointerDownRef.current = null;
    if (down && (down.button !== 0 || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4)) {
      return;
    }
    const el = e.currentTarget;
    if (el.selectionStart !== el.selectionEnd) return;
    const hit = findTaskLinkAtPoint(e.clientX, e.clientY);
    if (!hit) return;
    el.blur();
    setHoveredTaskLinkIndex(null);
    openTaskLink(hit.url);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (handleNativeComposerEnter(e, isMobile)) return;
    const plainNavKey =
      !e.shiftKey &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.nativeEvent.isComposing &&
      e.nativeEvent.keyCode !== 229;

    if (plainNavKey && (e.key === "Backspace" || e.key === "Delete")) {
      const selStart = e.currentTarget.selectionStart ?? currentSelection.start;
      const selEnd = e.currentTarget.selectionEnd ?? currentSelection.end;
      const direction = e.key === "Backspace" ? "backward" : "forward";
      if (applyAtomicTaskLinkDeletion(selStart, selEnd, direction)) {
        e.preventDefault();
        return;
      }
      if (e.key === "Backspace") {
        if (applyAtomicEmojiDeletion(selStart, selEnd)) {
          e.preventDefault();
          return;
        }
        const removed = tryAtomicMentionBackspace(draft, draftMentions, selStart, selEnd);
        if (removed) {
          e.preventDefault();
          const removedLen = draft.length - removed.draft.length;
          const nextTaskLinks = shiftTaskLinksForEdit(
            draft,
            resolvedTaskLinks,
            removed.cursor,
            removed.cursor + removedLen,
            -removedLen,
            removed.draft,
          );
          const nextEmojis = shiftEmojisForEdit(
            draft,
            resolvedEmojis,
            removed.cursor,
            removed.cursor + removedLen,
            -removedLen,
            removed.draft,
            nextTaskLinks,
          );
          setDismissedMentionKey(null);
          setSelectionState({
            scopeKey: draftScopeKey,
            draft: removed.draft,
            start: removed.cursor,
            end: removed.cursor,
          });
          onDraftPatch({
            draft: removed.draft,
            draftMentions: removed.mentions,
            draftTaskLinks: nextTaskLinks,
            draftEmojis: nextEmojis,
            slashDismissed: false,
          });
          const el = inputRef.current;
          if (el) {
            requestAnimationFrame(() => {
              el.setSelectionRange(removed.cursor, removed.cursor);
              syncMirrorScroll();
            });
          }
          return;
        }
      }
    }

    if (plainNavKey && (e.key === "ArrowLeft" || e.key === "ArrowRight") && resolvedTaskLinks.length > 0) {
      const selStart = e.currentTarget.selectionStart ?? currentSelection.start;
      const selEnd = e.currentTarget.selectionEnd ?? currentSelection.end;
      if (selStart === selEnd) {
        const jumpTarget =
          e.key === "ArrowLeft"
            ? resolvedTaskLinks.find((span) => span.end === selStart)?.start
            : resolvedTaskLinks.find((span) => span.start === selStart)?.end;
        if (typeof jumpTarget === "number") {
          e.preventDefault();
          e.currentTarget.setSelectionRange(jumpTarget, jumpTarget);
          setSelectionState({
            scopeKey: draftScopeKey,
            draft,
            start: jumpTarget,
            end: jumpTarget,
          });
          return;
        }
      }
    }
    if (mentionVisible && e.key === "Escape") {
      e.preventDefault();
      setDismissedMentionKey(currentDismissKey);
      return;
    }
    if (hasSelectableSlash && e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (hasSelectableMention) return;
      e.preventDefault();
      onSubmit(false);
    }
  }

  function handleInlineEmojiSelect(emoji: DefaultInlineEmoji, token: string) {
    const el = inputRef.current;
    const selStart = el?.selectionStart ?? currentSelection.start;
    const selEnd = el?.selectionEnd ?? currentSelection.end;
    const inserted = insertInlineEmojiAtSelection({
      draft,
      draftMentions,
      draftTaskLinks: resolvedTaskLinks,
      draftEmojis: resolvedEmojis,
      selectionStart: selStart,
      selectionEnd: selEnd,
      emojiId: emoji.id,
      token,
    });
    setSelectionState({
      scopeKey: draftScopeKey,
      draft: inserted.draft,
      start: inserted.cursor,
      end: inserted.cursor,
    });
    onDraftPatch({
      draft: inserted.draft,
      draftMentions: inserted.mentions,
      draftTaskLinks: inserted.taskLinks,
      draftEmojis: inserted.emojis,
      slashDismissed: false,
    });
    if (el) {
      requestAnimationFrame(() => {
        if (!isMobile) el.focus();
        el.setSelectionRange(inserted.cursor, inserted.cursor);
        syncMirrorScroll();
      });
    }
  }

  function handleCopyOrCut(event: React.ClipboardEvent<HTMLTextAreaElement>, isCut: boolean) {
    const el = event.currentTarget;
    const selStart = el.selectionStart ?? 0;
    const selEnd = el.selectionEnd ?? selStart;
    if (selEnd <= selStart) return;
    const serialized = serializeDraftSelectionForClipboard(
      draft,
      resolvedEmojis,
      resolvedTaskLinks,
      selStart,
      selEnd,
    );
    if (serialized === null) return;
    if (typeof event.clipboardData?.setData !== "function") return;
    event.preventDefault();
    event.clipboardData.setData("text/plain", serialized);
    if (isCut && !disabled) {
      const nextDraft = `${draft.slice(0, selStart)}${draft.slice(selEnd)}`;
      const delta = -(selEnd - selStart);
      const nextMentions = reconcileDraftMentions(draft, nextDraft, draftMentions, selStart);
      const nextTaskLinks = shiftTaskLinksForEdit(
        draft,
        resolvedTaskLinks,
        selStart,
        selEnd,
        delta,
        nextDraft,
      );
      const nextEmojis = shiftEmojisForEdit(
        draft,
        resolvedEmojis,
        selStart,
        selEnd,
        delta,
        nextDraft,
        nextTaskLinks,
      );
      setSelectionState({
        scopeKey: draftScopeKey,
        draft: nextDraft,
        start: selStart,
        end: selStart,
      });
      onDraftPatch({
        draft: nextDraft,
        draftMentions: nextMentions,
        draftTaskLinks: nextTaskLinks,
        draftEmojis: nextEmojis,
        slashDismissed: false,
      });
      requestAnimationFrame(() => {
        el.setSelectionRange(selStart, selStart);
        syncMirrorScroll();
      });
    }
  }

  function handleTextareaPaste(event: React.ClipboardEvent<HTMLTextAreaElement>) {
    if (disabled) return;
    const hadFiles =
      (event.clipboardData?.files?.length ?? 0) > 0 ||
      Array.from(event.clipboardData?.items ?? []).some((item) => item.kind === "file");
    if (hadFiles) {
      pasteComposerFiles(event, onAddFiles);
      return;
    }
    const rawPastedText =
      typeof event.clipboardData?.getData === "function"
        ? (event.clipboardData.getData("text/plain") ?? "")
        : "";
    if (!rawPastedText) return;
    const pastedText = rawPastedText.replace(/\r\n?/g, "\n");
    const el = event.currentTarget;
    const selStart = el.selectionStart ?? currentSelection.start;
    const selEnd = el.selectionEnd ?? currentSelection.end;
    const inserted = insertHydratedPasteAtSelection({
      draft,
      draftMentions,
      draftTaskLinks: resolvedTaskLinks,
      draftEmojis: resolvedEmojis,
      selectionStart: selStart,
      selectionEnd: selEnd,
      pastedText,
    });
    if (!inserted) return;
    event.preventDefault();
    setDismissedMentionKey(null);
    setSelectionState({
      scopeKey: draftScopeKey,
      draft: inserted.draft,
      start: inserted.cursor,
      end: inserted.cursor,
    });
    onDraftPatch({
      draft: inserted.draft,
      draftMentions: inserted.mentions,
      draftTaskLinks: inserted.taskLinks,
      draftEmojis: inserted.emojis,
      slashDismissed: false,
    });
    requestAnimationFrame(() => {
      el.setSelectionRange(inserted.cursor, inserted.cursor);
      syncMirrorScroll();
    });
  }

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    onSubmit(false);
  }

  return (
    <form className="chat-pane-composer" onSubmit={handleFormSubmit}>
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
              inputRef.current?.focus();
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
              inputRef.current?.focus();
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
            <div className="chat-composer-highlight-wrapper">
              <div ref={mirrorRef} className="chat-composer-highlight-mirror" aria-hidden="true">
                {buildMirrorNodes(
                  draft,
                  draftMentions,
                  isGroup,
                  resolvedTaskLinks,
                  hoveredTaskLinkIndex,
                  resolvedEmojis,
                )}
              </div>
              <textarea
                ref={inputRef}
                value={draft}
                onChange={handleChange}
                onSelect={handleSelectionSync}
                onPointerDown={handlePointerDown}
                onMouseMove={handleMouseMove}
                onMouseLeave={handleMouseLeave}
                onClick={handleTextareaClick}
                onKeyUp={handleSelectionSync}
                onKeyDown={handleKeyDown}
                enterKeyHint={isMobile ? "enter" : undefined}
                onCopy={(event) => handleCopyOrCut(event, false)}
                onCut={(event) => handleCopyOrCut(event, true)}
                onPaste={handleTextareaPaste}
                disabled={disabled}
                onScroll={handleTextareaScroll}
                placeholder={placeholder}
                aria-label={inputAriaLabel}
                title={title}
                rows={composerRows}
                className={
                  hoveredTaskLinkIndex !== null
                    ? "chat-pane-composer-input chat-composer-highlight-input chat-composer-highlight-input--link-hover"
                    : "chat-pane-composer-input chat-composer-highlight-input"
                }
              />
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
