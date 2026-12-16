import { ArrowUp } from "lucide-react";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from "react";

import { useTranslation } from "../../../i18n";
import { AttachmentChip } from "../attachments/attachment-chip";
import { ComposerAttachmentCard } from "../attachments/composer-attachment-card";
import { pasteComposerFiles } from "../attachments/use-attachment-upload";
import type { Attachment, MentionCandidate, ReplyReference } from "../chat-types";
import type { ComposerSnapshot, ComposerUpload } from "./composer-draft-store";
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
import { MentionPicker } from "./mention-picker";
import {
  filterSlashCandidates,
  matchSlashTrigger,
  type SlashCandidate,
  type SlashCommandCandidate,
  type SlashSkillCandidate,
} from "./slash-candidates";
import { SlashPicker } from "./slash-picker";

/**
 * Build the overlay mirror nodes highlighting only resolved, bound `@mention` spans
 * inside a group composer textarea so visual highlighting matches outgoing wire mentions.
 */
export function buildMirrorNodes(
  text: string,
  mentions: readonly DraftMention[] = [],
  isGroup = true,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  if (isGroup && mentions.length > 0) {
    const spans = resolveMentionSpans(text, mentions);
    let last = 0;
    for (const span of spans) {
      if (span.start > last) nodes.push(text.slice(last, span.start));
      nodes.push(
        <mark key={`${span.start}:${span.target_id}`} className="chat-composer-mention-highlight">
          {text.slice(span.start, span.end)}
        </mark>,
      );
      last = span.end;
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
  replyTo?: ReplyReference;
  pending: Attachment[];
  uploads: ComposerUpload[];
  retryClock: number;
  slashDismissed: boolean;
  mentionCandidates: MentionCandidate[];
  slashSkills?: SlashSkillCandidate[];
  slashCommands?: SlashCommandCandidate[];
  renderReplyPreview(reply: ReplyReference): ReactNode;
  onDraftPatch(patch: Partial<ComposerSnapshot>): void;
  onAddFiles(files: File[]): void;
  onRemovePending(url: string): void;
  onRemoveUpload(item: ComposerUpload): void;
  onRetryUpload(item: ComposerUpload): void;
  onSubmit(onlyText?: boolean): void;
  onPickerOpenChange?(open: boolean): void;
}

/** Shared controlled chat composer for both the main conversation pane and the thread column. */
export function ChatComposer({
  draftScopeKey,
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
  replyTo,
  pending,
  uploads,
  retryClock,
  slashDismissed,
  mentionCandidates,
  slashSkills = [],
  slashCommands = [],
  renderReplyPreview,
  onDraftPatch,
  onAddFiles,
  onRemovePending,
  onRemoveUpload,
  onRetryUpload,
  onSubmit,
  onPickerOpenChange,
}: ChatComposerProps) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const mirrorRef = useRef<HTMLDivElement | null>(null);
  const slashWrapRef = useRef<HTMLDivElement | null>(null);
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
  }, [draftScopeKey]);

  const mentionMatch = useMemo(
    () =>
      isGroup
        ? matchMentionTrigger(draft, currentSelection.start, currentSelection.end, draftMentions)
        : null,
    [isGroup, draft, currentSelection.start, currentSelection.end, draftMentions],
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
    ],
  );
  const directControlCommand = Boolean(
    rawSlashMatch &&
      !rawSlashMatch.skillMode &&
      rawSlashMatch.end === draft.trimEnd().length &&
      currentSelection.start === draft.trimEnd().length &&
      (rawSlashMatch.prefix === "stop" ||
        rawSlashMatch.prefix === "new" ||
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
          })
        : [],
    [slashMatch, slashSkills, slashCommands, isGroup, t],
  );
  const hasSelectableSlash = slashMatch !== null && filteredSlashCandidates.length > 0;

  const pickerOpen = mentionVisible || slashMatch !== null;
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

    setDismissedMentionKey(null);
    setSelectionState({
      scopeKey: draftScopeKey,
      draft: nextDraft,
      start: nextCursor,
      end: nextCursor,
    });
    onDraftPatch({ draft: nextDraft, draftMentions: nextMentions, slashDismissed: false });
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
    const nextDraft = e.target.value;
    const selStart = e.target.selectionStart ?? nextDraft.length;
    const selEnd = e.target.selectionEnd ?? selStart;
    const nextMentions = reconcileDraftMentions(draft, nextDraft, draftMentions, selStart);
    setDismissedMentionKey(null);
    setSelectionState({
      scopeKey: draftScopeKey,
      draft: nextDraft,
      start: selStart,
      end: selEnd,
    });
    onDraftPatch({ draft: nextDraft, draftMentions: nextMentions, slashDismissed: false });
  }

  function handleSelectionSync(e: SyntheticEvent<HTMLTextAreaElement>) {
    syncSelectionFromElement(e.currentTarget);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (handleNativeComposerEnter(e, isMobile)) return;
    if (
      e.key === "Backspace" &&
      !e.shiftKey &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.nativeEvent.isComposing &&
      e.nativeEvent.keyCode !== 229
    ) {
      const selStart = e.currentTarget.selectionStart ?? currentSelection.start;
      const selEnd = e.currentTarget.selectionEnd ?? currentSelection.end;
      const removed = tryAtomicMentionBackspace(draft, draftMentions, selStart, selEnd);
      if (removed) {
        e.preventDefault();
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

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    onSubmit(false);
  }

  return (
    <form className="chat-pane-composer" onSubmit={handleFormSubmit}>
      {replyTo && (
        <div className="chat-composer-reply" data-testid={replyTestId}>
          <div>
            <strong>
              {zh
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
                disabled={disabled || uploadingCount > 0 || !draft.trim()}
                onClick={() => onSubmit(true)}
              >
                {zh ? "仅发送文字" : "Send text only"}
              </button>
            </div>
          )}
          <div className="chat-pane-composer-row">
            <ComposerAttachmentButton onAdd={onAddFiles} disabled={disabled} />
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
                ownerInputRef={inputRef}
                onSelect={handleSlashSelect}
                onClose={() => onDraftPatch({ slashDismissed: true })}
              />
            )}
            <div className="chat-composer-highlight-wrapper">
              <div ref={mirrorRef} className="chat-composer-highlight-mirror" aria-hidden="true">
                {buildMirrorNodes(draft, draftMentions, isGroup)}
              </div>
              <textarea
                ref={inputRef}
                value={draft}
                onChange={handleChange}
                onSelect={handleSelectionSync}
                onClick={handleSelectionSync}
                onKeyUp={handleSelectionSync}
                onKeyDown={handleKeyDown}
                enterKeyHint={isMobile ? "enter" : undefined}
                onPaste={(event) => {
                  if (!disabled) pasteComposerFiles(event, onAddFiles);
                }}
                disabled={disabled}
                onScroll={syncMirrorScroll}
                placeholder={placeholder}
                aria-label={inputAriaLabel}
                title={title}
                rows={composerRows}
                className="chat-pane-composer-input chat-composer-highlight-input"
              />
            </div>
            <button
              type="submit"
              className="chat-pane-composer-send"
              disabled={
                disabled ||
                uploadingCount > 0 ||
                failedUploads.length > 0 ||
                (!draft.trim() && pending.length === 0)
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
