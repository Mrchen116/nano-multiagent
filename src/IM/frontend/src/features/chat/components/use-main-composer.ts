import React from "react";
import type { MessageSticker } from "@nano/product-contracts/default-emojis";
import { randomUuid } from "../../../random-uuid";
import { summarizeBatchAnnotations } from "./forward-message-modal";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { useTranslation } from "../../../i18n";
import { useOptionalArtifactWorkspace } from "../artifacts/artifact-context";
import { AttachmentUploadError, uploadOneAttachment } from "../attachments/use-attachment-upload";
import type { Message } from "../chat-types";
import { reconstructWireContent, resolveMentionSpans, trimDraftWithEntities } from "./mention-parser";
import { resolveTaskLinkSpans } from "./composer-task-links";
import { normalizeSelectedQuoteText } from "./message-selection-utils";
import {
  editComposerDraft,
  subscribeComposerStore,
  EMPTY_COMPOSER_SNAPSHOT,
  threadDraftKey,
  writeComposerSnapshot,
  type ComposerUpload,
  type ComposerSnapshot
} from "./composer-draft-store";
import { enqueueOptimisticSend, retryOptimisticSend, type EnqueueOptimisticSendInput } from "../optimistic-send-store";
import { useOptimisticReedit } from "./optimistic-send-bubble";
import type { MessagePaneProps } from "./message-pane-props";

const EMPTY_UPLOADS: ComposerUpload[] = [];

interface MainComposerOptions {
  conversation: MessagePaneProps["conversation"];
  draftSeed: MessagePaneProps["draftSeed"];
  onSendSticker: MessagePaneProps["onSendSticker"];
  useDirectOutbox: boolean;
  selfUserId: string | null;
  uploadAttachment: MessagePaneProps["uploadAttachment"];
  onDraftSeedConsumed: MessagePaneProps["onDraftSeedConsumed"];
  optimisticOwner: string;
  composerSnapshots: Map<string, ComposerSnapshot>;
  onSendRef: React.RefObject<MessagePaneProps["onSend"]>;
  composerRef: React.RefObject<HTMLTextAreaElement | null>;
  threadInputRef: React.RefObject<HTMLTextAreaElement | null>;
  forceScrollToBottomRef: React.RefObject<boolean>;
  composerBusy: boolean;
  mainMessagesById: ReadonlyMap<string, Message>;
}

export function useMainComposer({
  conversation, draftSeed, onSendSticker, useDirectOutbox, selfUserId, uploadAttachment,
  onDraftSeedConsumed, optimisticOwner, composerSnapshots, onSendRef, composerRef,
  threadInputRef, forceScrollToBottomRef, composerBusy, mainMessagesById
}: MainComposerOptions) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const artifactWorkspace = useOptionalArtifactWorkspace();
  const readDraft = useCallback(
    () => composerSnapshots.get(conversation.id) ?? EMPTY_COMPOSER_SNAPSHOT,
    [composerSnapshots, conversation.id],
  );
  const subscribeMainComposer = useCallback(
    (notify: () => void) =>
      subscribeComposerStore(composerSnapshots, changed => {
        if (changed === conversation.id) notify();
      }),
    [composerSnapshots, conversation.id],
  );
  const composerBlocksCooperationStart = useSyncExternalStore(subscribeMainComposer, () => {
    const snap = composerSnapshots.get(conversation.id) ?? EMPTY_COMPOSER_SNAPSHOT;
    const snapUploads = snap.uploads ?? EMPTY_UPLOADS;
    return (
      Boolean(snap.draft.trim()) ||
      snap.pending.length > 0 ||
      snapUploads.some(item => item.status === "queued" || item.status === "uploading" || item.status === "failed")
    );
  });
  const editDraft = useCallback((patch: Partial<ComposerSnapshot>) =>
    editComposerDraft(composerSnapshots, conversation.id, patch), [composerSnapshots, conversation.id]);
  const onDraftSeedConsumedRef = useRef(onDraftSeedConsumed);
  onDraftSeedConsumedRef.current = onDraftSeedConsumed;

  const insertMention = useCallback((target: { userId: string; displayName: string }, rootId?: string) => {
    const id = rootId ? threadDraftKey(conversation.id, rootId) : conversation.id;
    const base = composerSnapshots.get(id) ?? EMPTY_COMPOSER_SNAPSHOT;
    const label = `@${target.displayName}`;
    const prefix = base.draft && !/\s$/.test(base.draft) ? `${base.draft} ` : base.draft;
    const start = prefix.length;
    const nextDraft = `${prefix}${label} `;
    const existingMentions = resolveMentionSpans(base.draft, base.draftMentions);
    const existingTaskLinks = resolveTaskLinkSpans(base.draft, base.draftTaskLinks ?? []);
    const existingEmojis = base.draftEmojis ?? [];
    const nextMentions = [
      ...existingMentions,
      { label, type: "user" as const, target_id: target.userId, start, end: start + label.length },
    ];
    if (rootId) writeComposerSnapshot(composerSnapshots, id, { ...base, draft: nextDraft, draftMentions: nextMentions, draftTaskLinks: existingTaskLinks, draftEmojis: existingEmojis, revision: randomUuid() }, conversation.id);
    else editDraft({ draft: nextDraft, draftMentions: nextMentions, draftTaskLinks: existingTaskLinks, draftEmojis: existingEmojis, slashDismissed: false });
    requestAnimationFrame(() => {
      const el = rootId ? threadInputRef.current : composerRef.current;
      el?.focus();
      el?.setSelectionRange(nextDraft.length, nextDraft.length);
    });
  }, [composerSnapshots, conversation.id, editDraft]);

  useEffect(() => {
    if (!draftSeed) return;
    if (draftSeed.conversationId && draftSeed.conversationId !== conversation.id) return;
    if (!draftSeed.focusOnly) {
      editDraft({ draft: draftSeed.text, draftMentions: [], draftTaskLinks: [], draftEmojis: [], slashDismissed: false });
    }
    const el = composerRef.current;
    if (el) {
      el.focus();
      requestAnimationFrame(() => {
        el.setSelectionRange(draftSeed.text.length, draftSeed.text.length);
      });
    }
    onDraftSeedConsumedRef.current?.();
  }, [draftSeed?.id, draftSeed?.conversationId, editDraft]);

  const customSend: EnqueueOptimisticSendInput["customSend"] = useDirectOutbox
    ? undefined
    : async args => {
        const sendArgs: Parameters<MessagePaneProps["onSend"]> = [args.text, args.attachments, undefined, args.idempotencyKey];
        if (args.replyToMessageId || args.replyQuotedText) sendArgs.push(args.replyToMessageId);
        if (args.replyQuotedText) sendArgs.push(args.replyQuotedText);
        const result = await onSendRef.current(...sendArgs);
        return result ?? undefined;
      };

  function retrySend(key: string) {
    return retryOptimisticSend(optimisticOwner, key, customSend);
  }

  function commit(onlyText = false) {
    if (conversation.can_write === false || conversation.dissolved_at) return;
    const sourceConversationId = conversation.id;
    const submittedDraft = readDraft();
    const files = submittedDraft.uploads ?? [];
    if (files.some(file => file.status === "queued" || file.status === "uploading" || (!onlyText && file.status === "failed"))) return;
    const trimmed = trimDraftWithEntities(submittedDraft.draft, submittedDraft.draftMentions, submittedDraft.draftTaskLinks ?? [], submittedDraft.draftEmojis ?? []);
    let wireContent = reconstructWireContent(trimmed.draft, trimmed.mentions, trimmed.taskLinks, trimmed.emojis);
    const submittedAttachments = onlyText ? [] : submittedDraft.pending;
    if (!wireContent && !submittedAttachments.length) return;
    let effectiveReplyTo = submittedDraft.replyTo;
    if (submittedDraft.artifactQuote) {
      const aq = submittedDraft.artifactQuote;
      const canUseReplyTarget =
        !effectiveReplyTo &&
        Boolean(aq.messageId) &&
        (!aq.sourceConversationId || aq.sourceConversationId === sourceConversationId);
      if (canUseReplyTarget && aq.messageId) {
        const hostMsg = mainMessagesById.get(aq.messageId);
        const quotedText = aq.excerpt ? `${aq.label} · ${aq.excerpt}` : aq.label;
        effectiveReplyTo = {
          message_id: aq.messageId,
          sender: hostMsg?.sender ?? { type: "user", id: selfUserId ?? "", display_name: aq.label },
          content: hostMsg?.content || summarizeBatchAnnotations(hostMsg?.attachment_annotations, 240) || aq.label,
          quoted_text: normalizeSelectedQuoteText(quotedText),
          attachments: hostMsg?.attachments ?? [],
        };
      } else {
        const prefix = aq.excerpt
          ? `${zh ? `关于 \`${aq.label}\`：` : `Regarding \`${aq.label}\`:`}\n${aq.excerpt
              .split(/\r?\n/)
              .map(line => `> ${line}`)
              .join("\n")}`
          : zh
            ? `关于 \`${aq.label}\``
            : `Regarding \`${aq.label}\``;
        wireContent = wireContent ? `${prefix}\n\n${wireContent}` : prefix;
      }
    }
    forceScrollToBottomRef.current = true;
    const submittedUrls = new Set(submittedAttachments.map(item => item.url));
    enqueueOptimisticSend({
      userId: optimisticOwner,
      conversationId: sourceConversationId,
      isDirectChat: conversation.type === "direct",
      text: wireContent,
      displayDraft: trimmed.draft,
      draftMentions: trimmed.mentions,
      draftTaskLinks: trimmed.taskLinks,
      draftEmojis: trimmed.emojis,
      attachments: submittedAttachments,
      replyTo: effectiveReplyTo,
      draftSnapshot: submittedDraft,
      customSend,
    });
    // 0ms composer release: keep only unsubmitted failed-upload items when sending text only.
    writeComposerSnapshot(composerSnapshots, sourceConversationId, {
      ...submittedDraft,
      replyTo: undefined,
      artifactQuote: undefined,
      draft: "",
      draftMentions: [],
      draftTaskLinks: [],
      draftEmojis: [],
      slashDismissed: false,
      revision: randomUuid(),
      pending: submittedDraft.pending.filter(item => !submittedUrls.has(item.url)),
      uploads: submittedDraft.uploads?.filter(item => !item.attachment || !submittedUrls.has(item.attachment.url)),
    });
  }

  function sendSticker(sticker: MessageSticker) {
    if (conversation.can_write === false || conversation.dissolved_at) return;
    const sourceConversationId = conversation.id;
    const currentDraft = readDraft();
    forceScrollToBottomRef.current = true;
    enqueueOptimisticSend({
      userId: optimisticOwner,
      conversationId: sourceConversationId,
      isDirectChat: conversation.type === "direct",
      text: "",
      sticker,
      displayDraft: "",
      draftMentions: [],
      draftTaskLinks: [],
      draftEmojis: [],
      attachments: [],
      replyTo: currentDraft.replyTo,
      draftSnapshot: {
        ...currentDraft,
        draft: "",
        draftMentions: [],
        draftTaskLinks: [],
        draftEmojis: [],
        artifactQuote: undefined,
        pending: [],
        uploads: [],
      },
      ...(!useDirectOutbox && onSendSticker
        ? {
            customSend: async args => {
              const result = await onSendSticker(sticker, args.idempotencyKey, args.replyToMessageId, args.replyQuotedText);
              return result ?? undefined;
            },
          }
        : {}),
    });
    // One-click sticker send preserves unsent text/mentions/attachments and consumes only replyTo.
    if (currentDraft.replyTo) {
      editDraft({ replyTo: undefined });
    }
  }

  const writeMainDraftSnapshot = useCallback(
    (next: ComposerSnapshot) => {
      writeComposerSnapshot(composerSnapshots, conversation.id, next);
    },
    [composerSnapshots, conversation.id],
  );
  const focusMainComposer = useCallback(() => {
    composerRef.current?.focus();
  }, []);

  const {
    handleReedit: handleReeditOptimistic,
    pendingReeditKey,
    confirmReedit: confirmReeditOptimistic,
    cancelReedit: cancelReeditOptimistic,
  } = useOptimisticReedit({
    optimisticOwner,
    readDraft,
    writeSnapshot: writeMainDraftSnapshot,
    focusInput: focusMainComposer,
  });

  async function uploadFiles(items: ComposerUpload[]) {
    for (const item of items) {
      // This closure belongs to the original account and chat even after navigation.
      const update = (patch: Partial<ComposerUpload>) => {
        const { uploads = [], pending } = readDraft();
        if (!uploads.some(file => file.id === item.id)) return;
        const next = uploads.map(file => file.id === item.id ? { ...file, ...patch } : file);
        if (!patch.attachment) return editDraft({ uploads: next });
        // Completed batches can race; project ready attachments in visible card order.
        const localUrls = new Set(uploads.map(file => file.attachment?.url));
        editDraft({ uploads: next, pending: [...pending.filter(file => !localUrls.has(file.url)),
          ...next.flatMap(file => file.attachment ? [file.attachment] : [])] });
      };
      if (!readDraft().uploads?.some(file => file.id === item.id)) continue;
      update({ status: "uploading", code: undefined, retryAt: undefined });
      try {
        update({ status: "ready", attachment: await (uploadAttachment ? uploadAttachment(item.file) : uploadOneAttachment(item.file, conversation.id)) });
      } catch (error) {
        update({ status: "failed", code: error instanceof AttachmentUploadError ? error.code : "network",
          retryAt: error instanceof AttachmentUploadError ? error.retryAt : 0 });
      }
    }
  }

  function handleAdd(files: File[]) {
    if (composerBusy || !files.length) return;
    const items: ComposerUpload[] = files.map(file => ({ id: randomUuid(), file, status: "queued" }));
    editDraft({ uploads: [...(readDraft().uploads ?? []), ...items] });
    void uploadFiles(items);
  }
  const handleAddRef = useRef(handleAdd);
  handleAddRef.current = handleAdd;
  const readDraftRef = useRef(readDraft);
  readDraftRef.current = readDraft;
  const editDraftRef = useRef(editDraft);
  editDraftRef.current = editDraft;
  const canWriteConversation = conversation.can_write !== false && !conversation.dissolved_at;
  const registerComposerBridge = artifactWorkspace?.registerComposerBridge;
  useEffect(() => {
    if (!registerComposerBridge) return;
    registerComposerBridge({
      conversationId: conversation.id,
      canWrite: canWriteConversation,
      setArtifactQuote(quote) {
        if (!canWriteConversation) return;
        // Structured banner above the composer; preserves draft, mentions, replyTo, and attachments non-destructively.
        editDraftRef.current({ artifactQuote: quote });
        window.requestAnimationFrame(() => composerRef.current?.focus());
      },
      appendQuote(quoteText: string) {
        if (!canWriteConversation || !quoteText) return;
        const current = readDraftRef.current();
        const existing = current.draft ?? "";
        const separator = existing.length === 0 ? "" : /\s$/.test(existing) ? "" : "\n";
        const nextDraft = `${existing}${separator}${quoteText}`;
        // Preserve draftMentions, draftTaskLinks, replyTo, pending, and uploads non-destructively.
        editDraftRef.current({ draft: nextDraft });
        window.requestAnimationFrame(() => {
          const input = composerRef.current;
          if (!input) return;
          input.focus();
          const end = input.value.length;
          try {
            input.setSelectionRange(end, end);
          } catch {
            // Ignore non-selectable input states.
          }
        });
      },
      attachFiles(files: File[]) {
        if (!canWriteConversation || !files.length) return;
        handleAddRef.current(files);
      },
    });
    return () => registerComposerBridge(null);
  }, [registerComposerBridge, conversation.id, canWriteConversation]);

  const removeUpload = useCallback((item: ComposerUpload) => {
    if (conversation.can_write === false || conversation.dissolved_at) return;
    const current = readDraftRef.current();
    const currentUploads = current.uploads ?? EMPTY_UPLOADS;
    editDraft({
      uploads: currentUploads.filter(file => file.id !== item.id),
      pending: current.pending.filter(file => file.url !== item.attachment?.url),
    });
  }, [conversation.can_write, conversation.dissolved_at, editDraft]);

  function retryUpload(item: ComposerUpload) {
    void uploadFiles([item]);
  }

  return {
    composerBlocksCooperationStart, editDraft, insertMention, commit, sendSticker,
    retrySend, handleReeditOptimistic, pendingReeditKey, confirmReeditOptimistic,
    cancelReeditOptimistic, handleAdd, removeUpload, retryUpload
  };
}
