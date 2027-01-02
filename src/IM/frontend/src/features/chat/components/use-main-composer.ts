import React from "react";
import type { MessageSticker } from "@nano/product-contracts/default-emojis";
import { randomUuid } from "../../../random-uuid";
import { summarizeBatchAnnotations } from "./forward-message-modal";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "../../../i18n";
import { useOptionalArtifactWorkspace } from "../artifacts/artifact-context";
import {
  patchComposerUpload,
  prepareAttachmentUploadBatch,
  resolveAttachmentUploadError,
  sharedAttachmentUploadScheduler,
  validateAttachmentFileBeforeUpload,
} from "../attachments/attachment-upload-queue";
import { uploadOneAttachment } from "../attachments/use-attachment-upload";
import type { Message } from "../chat-types";
import { reconstructWireContent, resolveMentionSpans, trimDraftWithEntities } from "./mention-parser";
import { resolveTaskLinkSpans } from "./composer-task-links";
import { resolveDraftEmojiSpans } from "../emoji/composer-emoji";
import type { ChatComposerHandle } from "./composer-focus-registry";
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
  composerRef: React.RefObject<ChatComposerHandle | null>;
  threadInputRef: React.RefObject<ChatComposerHandle | null>;
  forceScrollToBottomRef: React.RefObject<boolean>;
  composerBusy: boolean;
  mainMessagesById: ReadonlyMap<string, Message>;
}

export function useMainComposer({
  conversation, draftSeed, onSendSticker, useDirectOutbox, selfUserId, uploadAttachment,
  onDraftSeedConsumed, optimisticOwner, composerSnapshots, onSendRef, composerRef,
  threadInputRef, forceScrollToBottomRef, composerBusy, mainMessagesById
}: MainComposerOptions) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  useEffect(() => {
    setAttachmentError(null);
  }, [conversation.id]);
  const clearAttachmentError = useCallback(() => setAttachmentError(null), []);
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
    const snapTaskLinks = resolveTaskLinkSpans(snap.draft, snap.draftTaskLinks ?? []);
    const snapEmojis = resolveDraftEmojiSpans(snap.draft, snap.draftEmojis ?? [], snapTaskLinks);
    return (
      Boolean(snap.draft.trim()) ||
      snapEmojis.length > 0 ||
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
      el?.focusEnd();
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
      requestAnimationFrame(() => {
        el.focusEnd();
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
    setAttachmentError(null);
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

  function enqueueUploadItems(items: ComposerUpload[]) {
    // Capture account, store, and chat so late callbacks never cross-leak after navigation.
    const store = composerSnapshots;
    const targetConversationId = conversation.id;
    const ownerUserId = selfUserId ?? "anon";
    const uploadFn = uploadAttachment;
    const patchItem = (uploadId: string, patch: Partial<ComposerUpload>) => {
      const current = store.get(targetConversationId) ?? EMPTY_COMPOSER_SNAPSHOT;
      const next = patchComposerUpload(current, uploadId, patch);
      if (!next) return;
      editComposerDraft(store, targetConversationId, next);
    };
    for (const item of items) {
      sharedAttachmentUploadScheduler.enqueue({
        uploadId: item.id,
        userId: ownerUserId,
        conversationId: targetConversationId,
        scopeKey: targetConversationId,
        run: (signal) =>
          uploadFn
            ? uploadFn(item.file, { signal })
            : uploadOneAttachment(item.file, targetConversationId, { signal }),
        onStart: () => patchItem(item.id, { status: "uploading", code: undefined, retryAt: undefined }),
        onSuccess: (attachment) => patchItem(item.id, { status: "ready", attachment }),
        onError: (error) => {
          const mapped = resolveAttachmentUploadError(error);
          patchItem(item.id, { status: "failed", code: mapped.code, retryAt: mapped.retryAt });
        },
      });
    }
  }

  function handleAdd(files: File[]) {
    if (composerBusy || !files.length) return;
    const current = readDraft();
    const currentUploads = current.uploads ?? EMPTY_UPLOADS;
    const prepared = prepareAttachmentUploadBatch(files, currentUploads, current.pending, randomUuid);
    if (!prepared.ok) {
      setAttachmentError(t("chat.messagePane.threadFileLimit"));
      return;
    }
    setAttachmentError(null);
    editDraft({ uploads: [...currentUploads, ...prepared.items] });
    enqueueUploadItems(prepared.uploadable);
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
          composerRef.current?.focusEnd();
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
    sharedAttachmentUploadScheduler.cancel(item.id);
    setAttachmentError(null);
    const current = readDraftRef.current();
    const currentUploads = current.uploads ?? EMPTY_UPLOADS;
    editDraft({
      uploads: currentUploads.filter(file => file.id !== item.id),
      pending: current.pending.filter(file => file.url !== item.attachment?.url),
    });
  }, [conversation.can_write, conversation.dissolved_at, editDraft]);

  function retryUpload(item: ComposerUpload) {
    const check = validateAttachmentFileBeforeUpload(item.file);
    if (!check.ok) {
      const next = patchComposerUpload(readDraft(), item.id, { status: "failed", code: check.code, retryAt: 0 });
      if (next) editDraft(next);
      return;
    }
    const next = patchComposerUpload(readDraft(), item.id, { status: "queued", code: undefined, retryAt: undefined });
    if (next) editDraft(next);
    enqueueUploadItems([item]);
  }

  return {
    composerBlocksCooperationStart, attachmentError, clearAttachmentError, editDraft, insertMention, commit, sendSticker,
    retrySend, handleReeditOptimistic, pendingReeditKey, confirmReeditOptimistic,
    cancelReeditOptimistic, handleAdd, removeUpload, retryUpload
  };
}
