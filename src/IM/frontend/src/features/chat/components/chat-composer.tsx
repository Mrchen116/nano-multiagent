import { ArrowUp } from "lucide-react";
import React, { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react";

import { useTranslation } from "../../../i18n";
import { AttachmentChip } from "../attachments/attachment-chip";
import { AttachmentDropzone } from "../attachments/attachment-dropzone";
import { ComposerAttachmentCard } from "../attachments/composer-attachment-card";
import { pasteComposerImages } from "../attachments/use-attachment-upload";
import type { Attachment, MentionCandidate, ReplyReference } from "../chat-types";
import type { ComposerSnapshot, ComposerUpload } from "./composer-draft-store";
import { ComposerAttachmentButton, handleNativeComposerEnter, useComposerHeight } from "./composer-controls";
import { MENTION_RE, type DraftMention } from "./mention-parser";
import { MentionPicker } from "./mention-picker";
import {
  matchSlashTrigger,
  type SlashCandidate,
  type SlashCommandCandidate,
  type SlashSkillCandidate,
} from "./slash-candidates";
import { SlashPicker } from "./slash-picker";

/** Build the overlay mirror nodes highlighting visible `@mention` tokens in the composer textarea. */
export function buildMirrorNodes(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const MENTION_HIGHLIGHT_RE = /@[\w一-龥][^\s@]*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = MENTION_HIGHLIGHT_RE.exec(text)) !== null) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    nodes.push(
      <mark key={m.index} className="chat-composer-mention-highlight">
        {m[0]}
      </mark>,
    );
    last = m.index + m[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  // Mirror needs a trailing zero-width space so the last line has correct height.
  nodes.push("\u200B");
  return nodes;
}

export interface ChatComposerProps {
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
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const mirrorRef = useRef<HTMLDivElement | null>(null);
  const slashWrapRef = useRef<HTMLDivElement | null>(null);
  const [dismissedMentionDraft, setDismissedMentionDraft] = useState<string | null>(null);

  const mentionMatch = isGroup ? MENTION_RE.exec(draft) : null;
  const mentionQuery = mentionMatch?.[1] ?? null;
  const mentionDismissed = dismissedMentionDraft === draft;
  const mentionVisible =
    isGroup &&
    mentionQuery !== null &&
    !mentionDismissed &&
    (mentionCandidates.length === 0 ||
      mentionCandidates.some((c) => c.display_name.toLowerCase().startsWith(mentionQuery.toLowerCase())));
  const directControlCommand = /^\/(?:stop|new|compact)$/.test(draft.trim());
  const slashMatch =
    !mentionVisible && !slashDismissed && !directControlCommand
      ? matchSlashTrigger(draft)
      : null;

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

  const uploadingCount = uploads.filter((item) => item.status === "queued" || item.status === "uploading").length;
  const failedUploads = uploads.filter((item) => item.status === "failed");
  const standalonePending = pending.filter((att) => !uploads.some((item) => item.attachment?.url === att.url));
  const maxRows = isMobile ? 4 : 5;
  const composerRows = Math.min(maxRows, draft.split("\n").length);

  function handleSlashSelect(c: SlashCandidate) {
    let insert = c.kind === "command" ? `/${c.name} ` : `/skill:${c.name} `;
    const target =
      isGroup && c.kind === "command" && c.targetAgentId
        ? mentionCandidates.find((candidate) => candidate.agent_id === c.targetAgentId)
        : undefined;
    const nextMentions = target
      ? [{ label: `@${target.display_name}`, type: "user" as const, target_id: target.user_id }]
      : [];
    if (target) insert = `@${target.display_name} ${insert}`;
    onDraftPatch({ draft: insert, draftMentions: nextMentions, slashDismissed: false });
    const el = inputRef.current;
    if (el) {
      el.focus();
      requestAnimationFrame(() => {
        el.setSelectionRange(insert.length, insert.length);
      });
    }
  }

  function handleMentionSelect(c: MentionCandidate) {
    if (!mentionMatch) return;
    const label = `@${c.display_name}`;
    const before = draft.slice(0, mentionMatch.index);
    const nextDraft = `${before}${label} `;
    onDraftPatch({
      draft: nextDraft,
      draftMentions: [...draftMentions, { label, type: "user", target_id: c.user_id }],
      slashDismissed: false,
    });
    const el = inputRef.current;
    if (el) {
      el.focus();
      requestAnimationFrame(() => {
        el.setSelectionRange(nextDraft.length, nextDraft.length);
      });
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (handleNativeComposerEnter(e, isMobile)) return;
    if (mentionVisible && e.key === "Escape") {
      e.preventDefault();
      setDismissedMentionDraft(draft);
      return;
    }
    if (slashMatch !== null) {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
      }
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      if (mentionVisible) return;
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
      <AttachmentDropzone className="chat-pane-composer-dropzone" onAdd={onAddFiles} disabled={disabled}>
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
                ownerInputRef={inputRef}
                onSelect={handleMentionSelect}
                onClose={() => setDismissedMentionDraft(draft)}
              />
            )}
            {slashMatch !== null && (
              <div ref={slashWrapRef}>
                <SlashPicker
                  skills={slashSkills}
                  commands={slashCommands}
                  query={slashMatch.prefix}
                  skillMode={slashMatch.skillMode}
                  isGroup={isGroup}
                  ownerInputRef={inputRef}
                  onSelect={handleSlashSelect}
                  onClose={() => onDraftPatch({ slashDismissed: true })}
                />
              </div>
            )}
            <div className="chat-composer-highlight-wrapper">
              <div ref={mirrorRef} className="chat-composer-highlight-mirror" aria-hidden="true">
                {buildMirrorNodes(draft)}
              </div>
              <textarea
                ref={inputRef}
                value={draft}
                onChange={(e) => onDraftPatch({ draft: e.target.value, slashDismissed: false })}
                onKeyDown={handleKeyDown}
                enterKeyHint={isMobile ? "enter" : undefined}
                onPaste={(event) => {
                  if (!disabled) pasteComposerImages(event, onAddFiles);
                }}
                disabled={disabled}
                onScroll={() => {
                  if (mirrorRef.current && inputRef.current) {
                    mirrorRef.current.scrollTop = inputRef.current.scrollTop;
                  }
                }}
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
      </AttachmentDropzone>
    </form>
  );
}
