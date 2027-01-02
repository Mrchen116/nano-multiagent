import React from "react";
import type { MessageSticker } from "@nano/product-contracts/default-emojis";
import { ChatComposer } from "./chat-composer";
import type { ChatComposerHandle } from "./composer-focus-registry";
import { useUploadRetryClock } from "../attachments/composer-attachment-card";
import type { Conversation, MentionCandidate } from "../chat-types";
import type { SlashCommandCandidate, SlashSkillCandidate } from "./slash-candidates";
import {
  useComposerDraft,
  EMPTY_COMPOSER_SNAPSHOT,
  type ComposerUpload,
  type ComposerSnapshot
} from "./composer-draft-store";
import { replyPreview } from "./message-bubble";

const EMPTY_UPLOADS: ComposerUpload[] = [];

export function MessagePaneComposerHost({
  composerSnapshots,
  conversationId,
  conversationParticipants,
  selfUserId,
  isGroup,
  isMobile,
  visible,
  disabled,
  placeholder,
  title,
  cancelReplyLabel,
  zh,
  directory,
  inputRef,
  mentionCandidates,
  slashSkills,
  slashCommands,
  singleThreadAgentIds,
  conversationAgentIds,
  onDraftPatch,
  onAddFiles,
  onRemoveUpload,
  onRetryUpload,
  onSubmit,
  onSendSticker,
  onPickerOpenChange,
  attachmentError,
  onClearAttachmentError,
}: {
  composerSnapshots: Map<string, ComposerSnapshot>;
  conversationId: string;
  conversationParticipants: Conversation["participants"];
  selfUserId: string | null;
  isGroup: boolean;
  isMobile: boolean;
  visible: boolean;
  disabled: boolean;
  placeholder: string;
  title?: string;
  cancelReplyLabel: string;
  zh: boolean;
  directory: ReadonlyMap<string, string>;
  inputRef: React.RefObject<ChatComposerHandle | null>;
  mentionCandidates: MentionCandidate[];
  slashSkills: SlashSkillCandidate[];
  slashCommands: SlashCommandCandidate[];
  singleThreadAgentIds?: ReadonlySet<string>;
  conversationAgentIds?: readonly string[];
  onDraftPatch: (patch: Partial<ComposerSnapshot>) => void;
  onAddFiles: (files: File[]) => void;
  onRemoveUpload: (item: ComposerUpload) => void;
  onRetryUpload: (item: ComposerUpload) => void;
  onSubmit: (onlyText?: boolean) => void;
  onSendSticker: (sticker: MessageSticker) => void;
  onPickerOpenChange: (open: boolean) => void;
  attachmentError?: string | null;
  onClearAttachmentError?: () => void;
}) {
  const { snapshot } = useComposerDraft(composerSnapshots, conversationId);
  const {
    draft,
    draftMentions,
    draftTaskLinks = [],
    draftEmojis = [],
    replyTo,
    artifactQuote,
    pending,
    slashDismissed,
  } = snapshot;
  const uploads = snapshot.uploads ?? EMPTY_COMPOSER_SNAPSHOT.uploads ?? EMPTY_UPLOADS;
  const retryClock = useUploadRetryClock(uploads);

  return (
    <>
      {attachmentError && (
        <p role="alert" className="tasks-notice">
          {attachmentError}
        </p>
      )}
      <ChatComposer
      draftScopeKey={conversationId}
      userId={selfUserId}
      isGroup={isGroup}
      isMobile={isMobile}
      visible={visible}
      disabled={disabled}
      placeholder={placeholder}
      title={title}
      cancelReplyLabel={cancelReplyLabel}
      sendAriaLabel="Send"
      replyTestId="composer-reply"
      inputRef={inputRef}
      draft={draft}
      draftMentions={draftMentions}
      draftTaskLinks={draftTaskLinks}
      draftEmojis={draftEmojis}
      replyTo={replyTo}
      artifactQuote={artifactQuote}
      pending={pending}
      uploads={uploads}
      retryClock={retryClock}
      slashDismissed={slashDismissed}
      mentionCandidates={mentionCandidates}
      slashSkills={slashSkills}
      slashCommands={slashCommands}
      singleThreadAgentIds={singleThreadAgentIds}
      conversationAgentIds={conversationAgentIds}
      renderReplyPreview={reply => replyPreview(reply, conversationParticipants, zh, directory)}
      onDraftPatch={onDraftPatch}
      onAddFiles={onAddFiles}
      onRemovePending={url => {
        onClearAttachmentError?.();
        onDraftPatch({ pending: pending.filter(value => value.url !== url) });
      }}
      onRemoveUpload={onRemoveUpload}
      onRetryUpload={onRetryUpload}
      onSubmit={onSubmit}
      onSendSticker={onSendSticker}
      onPickerOpenChange={onPickerOpenChange}
    />
    </>
  );
}
