import React from "react";
import type { MessageSticker } from "@nano/product-contracts/default-emojis";
import { ContextMenu } from "./context-menu";
import { desktopWindowEvents } from "@nano/product-contracts/window-bridge";
import { randomUuid } from "../../../random-uuid";
import { ReadTextMessage } from "./message-frame";
import { shouldGroupWithPreviousMessage, type GroupableMessage } from "./message-grouping";
import { ThreadColumn } from "./thread-column";
import { AttachmentDropzone } from "../attachments/attachment-dropzone";
import { ChatComposer } from "./chat-composer";
import {
  canReplyMessage,
  canShareMessage,
  MessageActionList,
  type MessageMenuRequestPayload
} from "./message-actions";
import {
  ForwardMessageModal,
  formatBatchAnnotationsCopyText,
  summarizeBatchAnnotations
} from "./forward-message-modal";
import { buildCanonicalMessageUrl } from "../message-references";
import { timelineTimeDividers } from "./message-status-meta";
import { ThreadUnreadJumpPill } from "./thread-unread-jump-pill";
import { CooperationGuide } from "./cooperation-guide";
import { IdentityCardPopover, resolveIdentitySubject } from "./identity-card-popover";
import { ArrowDown, Files, ListTodo, PanelRight } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "react-router-dom";
import { isDesktopClient } from "../../../desktop/desktop-context";
import { useTranslation } from "../../../i18n";
import { copyText } from "../../../clipboard";
import { extractCodeText, serializeMessageBody } from "./message-content-policy";
import { useOptionalArtifactWorkspace } from "../artifacts/artifact-context";
import { useUploadRetryClock } from "../attachments/composer-attachment-card";
import { AttachmentUploadError, uploadOneAttachment } from "../attachments/use-attachment-upload";
import { classifyConversationKind, type Conversation, type MentionCandidate, type Message } from "../chat-types";
import { AvatarIdentities } from "./avatar";
import { useMentionDirectory } from "./mention-directory";
import { reconstructWireContent, resolveMentionSpans, trimDraftWithEntities } from "./mention-parser";
import { resolveTaskLinkSpans } from "./composer-task-links";
import { DirectConversationMenu } from "./direct-conversation-menu";
import { NodeChip } from "./node-chip";
import { nodeUpdateLabel } from "../../settings/nodes/node-update-panel";
import type { SlashCommandCandidate, SlashSkillCandidate } from "./slash-candidates";
import { AvailableMessageIdsContext } from "./tool-calls-panel";
import { MessageSelectionShortcut } from "./message-selection-shortcut";
import { normalizeSelectedQuoteText } from "./message-selection-utils";
import {
  editComposerDraft,
  useComposerDraft,
  persistDesktopComposerDrafts,
  subscribeComposerStore,
  EMPTY_COMPOSER_SNAPSHOT,
  threadDraftKey,
  writeComposerSnapshot,
  composerStoreFor,
  type ComposerUpload,
  type ComposerSnapshot
} from "./composer-draft-store";
import {
  deleteOptimisticSend,
  enqueueOptimisticSend,
  hydrateOptimisticSends,
  reconcileConfirmedMessages,
  registerOptimisticCallbacks,
  retryOptimisticSend,
  syncOptimisticConversationKind,
  visualMessageKey
} from "../optimistic-send-store";
import {
  OptimisticFailedContextMenu,
  OptimisticMessageRow,
  ReeditConflictDialog,
  optimisticItemToMessage,
  useOptimisticReedit
} from "./optimistic-send-bubble";
import type { InteractionReplyInput } from "../interactive/types";
import {
  notifyMessageScrollerNavigation
} from "./message-navigation";
import { MessageContents, SystemNoticeBody } from "./message-contents";
import { MessageBubble, MessageReceipt, ThreadEntry, replyPreview } from "./message-bubble";
import type { MessagePaneProps } from "./message-pane-props";
import { useMessageTimeline } from "./use-message-timeline";
import { useMessageIdentities } from "./use-message-identities";
import { useMessageScroll } from "./use-message-scroll";

export type { ComposerSnapshot };
export {
  clearMessageTargetHighlight,
  flashMessageTarget,
  MESSAGE_TARGET_HIGHLIGHT_MS,
  notifyMessageScrollerNavigation,
} from "./message-navigation";
export { timelineTimeDividers };

export { findLastReadableMessageId } from "./use-message-read-boundary";
const EMPTY_UPLOADS: ComposerUpload[] = [];

export type { ReadingPosition, MessagePaneProps } from "./message-pane-props";


/**
 * Right-hand message pane — header (avatar / title / participants / node chip /
 * conversation actions) + messages list + composer (with @mention picker for groups).
 *
 * The component is fully controlled by the caller for `messages` and the
 * `onSend` callback fires when the user hits Send or desktop Enter. The composer holds
 * draft text + pending attachments locally, keyed by conversation so switching
 * chats restores that chat's unsent content instead of leaking it. On send it
 * returns the trimmed string + attachment snapshot, clearing those values only
 * after async success on the conversation that submitted. A failed send keeps
 * that conversation's draft and attachments available for retry.
 * Mention picker activates only when `classifyConversationKind` resolves to
 * `group` or `agent-network` (matches spec Q5 — mention only meaningful when
 * there are 2+ agents to disambiguate).
 */
export function MessagePane({
  conversation,
  forwardTargets,
  onExitContext,
  readingPositions,
  initialHistoryStatus,
  saved,
  historyProcess,
  collaborationContent,
  lifecycleNotice,
  headerActions,
  focusMessageId,
  initialThreadId,
  directReadThroughId,
  threadMessageId,
  threadVisitKey,
  unreadThreads,
  onJumpToUnreadThread,
  onOpenThread,
  onCloseLocatedThread,
  cooperationAgent,
  returnNavigation,
  timeline,
  messages: messagesProp,
  mentionCandidates,
  draftSeed = null,
  contacts,
  teamDiscoveryEnabled = true,
  onStartDirectChat,
  onComposeMessage,
  onCredentialConverged,
  slashSkills = [],
  slashCommands = [],
  nodeName,
  nodeStatus = "offline",
  headerAgentHealth,
  headerAgentDisplayStatus,
  onRetryProcessing,
  nodeId,
  nodeUpdate,
  isMobile = false,
  remoteEnabled = true,
  allowSavedHistory = true,
  isOffline = false,
  onSend,
  onSendSticker,
  useDirectOutbox = false,
  onRecovered,
  onSendFailure,
  onBack,
  onOpenConfig,
  onJoin,
  onOpenTasks,
  tasksOpen,
  onThreadOpenChange,
  onRename,
  sendError,
  selfUserId = null,
  isSending,
  isDirectChat = false,
  agentOnline = false,
  onFork,
  forkPending = false,
  hasMoreHistory = null,
  isLoadingHistory = false,
  onLoadOlder,
  uploadAttachment,
  onReadMessage,
  configLabel,
  onPreferenceChange,
  globalAgentIds = [],
  manageableWorkAgentIds = [],
  agentNodeNames = {},
  onDraftSeedConsumed,
  composerStore
}: MessagePaneProps) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const {
    messages, canStartThread, rows, timeDividers, rowFormattedHM, topics, missingRoots,
    anchoredMessageIds, anchoredMessageIdsStore, optimisticOwner, tailOptimistic,
    submittedMessages, replacedIds, mainMessagesById
  } = useMessageTimeline({
    conversation, saved, timeline, messagesProp, selfUserId
  });
  const directory = useMentionDirectory();

  const composerSnapshots = composerStore ?? composerStoreFor(selfUserId);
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
  const [openThreadId, setOpenThreadId] = useState<string | null>(initialThreadId ?? null);
  useEffect(() => { setOpenThreadId(initialThreadId ?? null); }, [initialThreadId]);
  useEffect(() => {
    onThreadOpenChange?.(Boolean(openThreadId));
    return () => onThreadOpenChange?.(false);
  }, [openThreadId, onThreadOpenChange]);
  const artifactWorkspace = useOptionalArtifactWorkspace();
  const openThread = useCallback((id: string) => {
    setOpenThreadId(id);
    onOpenThread?.(id);
  }, [onOpenThread]);
  useEffect(() => {
    if (!artifactWorkspace) return;
    artifactWorkspace.registerThreadOpener(openThread);
    return () => artifactWorkspace.registerThreadOpener(null);
  }, [artifactWorkspace, openThread]);
  const currentOwnerRef = useRef(selfUserId);
  currentOwnerRef.current = selfUserId;
  const onRecoveredRef = useRef(onRecovered);
  onRecoveredRef.current = onRecovered;
  const onSendRef = useRef(onSend);
  onSendRef.current = onSend;
  const onSendFailureRef = useRef(onSendFailure);
  onSendFailureRef.current = onSendFailure;
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const threadInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [mainPickerOpen, setMainPickerOpen] = useState(false);
  const [threadPickerOpen, setThreadPickerOpen] = useState(false);
  const {
    messagesContainerRef, messageListRef, forceScrollToBottomRef, isScrolledUp,
    unseenWhileScrolledUp, scrollToLatestBottom, handleMessagesScroll
  } = useMessageScroll({
    conversation, focusMessageId, onExitContext, readingPositions, directReadThroughId,
    isMobile, sendError, selfUserId, hasMoreHistory, isLoadingHistory, onLoadOlder,
    onReadMessage, messages, hasSavedRows: rows.length > 0, tailOptimistic, openThreadId
  });
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [optimisticMenu, setOptimisticMenu] = useState<{ key: string; anchor: { x: number; y: number } } | null>(null);
  // Sending never locks the composer; only read-only or dissolved states disable input.
  const composerBusy = Boolean(
    conversation.can_write === false
    || Boolean(conversation.dissolved_at)
  );

  // feat-484-M1: pane-level copy coordination.
  const conversationGenerationRef = useRef(0);
  const surfaceTokenRef = useRef(0);
  const attemptTokenRef = useRef(0);
  const noticeTokenRef = useRef(0);
  const noticeTimerRef = useRef<number | null>(null);
  const latestCopyAttemptRef = useRef<{
    attemptToken: number;
    conversationGeneration: number;
    surfaceToken: number | null;
  } | null>(null);

  type ActiveMessageAction = {
    surfaceToken: number;
    conversationId: string;
    messageId: string;
    message: Message;
    source: "timeline" | "thread";
    bodyElement: HTMLElement | null;
    anchor: { x: number; y: number };
    trigger: HTMLElement | null;
    onReply?: (message: Message, quotedText?: string) => void;
  };

  const [activeMessageAction, setActiveMessageAction] = useState<ActiveMessageAction | null>(null);
  // Mirror the latest active surface so async callbacks read current state, not a closure snapshot.
  const activeMessageActionRef = useRef<ActiveMessageAction | null>(null);
  const mountedRef = useRef(true);

  type CopyNotice = {
    noticeToken: number;
    attemptToken: number;
    conversationGeneration: number;
    kind: "success" | "error";
    message: string;
  } | null;

  const [copyNotice, setCopyNotice] = useState<CopyNotice>(null);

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

  useLayoutEffect(() => {
    // Bump generation before new conversation paint so any in-flight copy from the
    // previous conversation becomes a no-op.
    conversationGenerationRef.current += 1;
    setActiveMessageAction(null);
    activeMessageActionRef.current = null;
    setCopyNotice(null);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
  }, [conversation.id, composerSnapshots]);

  useEffect(() => {
    if (!isDesktopClient()) return;
    const flush = () => persistDesktopComposerDrafts(composerSnapshots);
    window.addEventListener(desktopWindowEvents.reload, flush);
    return () => window.removeEventListener(desktopWindowEvents.reload, flush);
  }, [composerSnapshots]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!selfUserId || conversation.can_write === false) return;
    syncOptimisticConversationKind(selfUserId, conversation.id, conversation.type === "direct");
    void hydrateOptimisticSends(selfUserId, {
      isDirectChat: cid => cid === conversation.id && conversation.type === "direct",
    });
  }, [selfUserId, conversation.id, conversation.type, conversation.can_write]);

  useEffect(() => {
    if (!optimisticOwner || !messages.length) return;
    reconcileConfirmedMessages(optimisticOwner, messages);
  }, [optimisticOwner, messages]);

  useEffect(() => {
    if (useDirectOutbox || !optimisticOwner) return;
    return registerOptimisticCallbacks(optimisticOwner, {
      onConfirmed: message => {
        if (message.conversation_id === conversation.id) onRecoveredRef.current?.(message);
      },
    });
  }, [useDirectOutbox, optimisticOwner, conversation.id]);

  // useCallback 稳定引用:ContextMenu 的 effect 依赖 onClose,不稳定会让
  // 每次 render 重挂监听并把键盘导航中的焦点抢回首项。
  const closeActionSurface = useCallback((reason: "copy-success" | "branch" | "dismiss") => {
    setActiveMessageAction((current) => {
      if (!current) return null;
      const trigger = current.trigger;
      const shouldRestoreFocus =
        reason !== "branch" && (reason !== "copy-success" || trigger?.isConnected === true);
      if (shouldRestoreFocus && trigger?.isConnected) {
        requestAnimationFrame(() => trigger.focus({ preventScroll: true }));
      }
      return null;
    });
    activeMessageActionRef.current = null;
  }, []);

  const dismissActionSurface = useCallback(
    () => closeActionSurface("dismiss"),
    [closeActionSurface]
  );

  useEffect(() => {
    if (!activeMessageAction || activeMessageAction.source !== "timeline") return;
    if (!messages.find((m) => m.id === activeMessageAction.messageId)) {
      closeActionSurface("dismiss");
    }
  }, [activeMessageAction, messages, closeActionSurface]);

  useEffect(() => {
    if (!activeMessageAction || activeMessageAction.source !== "thread") return;
    closeActionSurface("dismiss");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openThreadId]);

  const showCopyNotice = useCallback((kind: "success" | "error", customMessage?: string) => {
    noticeTokenRef.current += 1;
    const token = noticeTokenRef.current;
    const generation = conversationGenerationRef.current;
    const message = customMessage ?? (kind === "success"
      ? t("chat.messagePane.copySuccess")
      : t("chat.messagePane.copyError"));
    setCopyNotice({ noticeToken: token, attemptToken: latestCopyAttemptRef.current?.attemptToken ?? token, conversationGeneration: generation, kind, message });
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      if (!mountedRef.current) return;
      setCopyNotice((current) => {
        if (!current) return null;
        if (current.noticeToken !== token || current.conversationGeneration !== generation) return current;
        return null;
      });
    }, kind === "success" ? 1600 : 4000);
  }, [t]);

  const [forwardingMessage, setForwardingMessage] = useState<Message | null>(null);
  const [forwardBanner, setForwardBanner] = useState<{ targetId: string; targetTitle: string } | null>(null);
  const forwardBannerTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (forwardBannerTimerRef.current !== null) window.clearTimeout(forwardBannerTimerRef.current);
    };
  }, []);

  const requestCopyLink = useCallback((message: Message, surfaceToken?: number) => {
    if (!canShareMessage(message)) return;
    const url = buildCanonicalMessageUrl(
      conversation.id,
      message.id,
      message.thread_root_message_id ?? null,
    );
    void copyText(url).then((ok) => {
      if (!mountedRef.current) return;
      if (ok) {
        if (surfaceToken !== undefined && activeMessageActionRef.current?.surfaceToken === surfaceToken) {
          closeActionSurface("copy-success");
        }
        showCopyNotice("success", t("chat.messagePane.copyLinkSuccess"));
      } else {
        showCopyNotice("error");
      }
    });
  }, [closeActionSurface, conversation.id, showCopyNotice, t]);

  const openForwardModal = useCallback((message: Message) => {
    if (!canShareMessage(message)) return;
    closeActionSurface("branch");
    setForwardingMessage(message);
  }, [closeActionSurface]);

  const handleForwarded = useCallback((result: { targetConversation: Conversation; messageId: string }) => {
    setForwardBanner({
      targetId: result.targetConversation.id,
      targetTitle: result.targetConversation.title,
    });
    if (forwardBannerTimerRef.current !== null) window.clearTimeout(forwardBannerTimerRef.current);
    forwardBannerTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setForwardBanner(null);
    }, 4500);
  }, []);

  const publishCopyResult = useCallback((
    attemptToken: number,
    kind: "success" | "error",
    surfaceToken: number | null
  ) => {
    if (!mountedRef.current) return;
    const latest = latestCopyAttemptRef.current;
    if (!latest) return;
    if (latest.attemptToken !== attemptToken) return;
    if (latest.conversationGeneration !== conversationGenerationRef.current) return;

    if (surfaceToken !== null) {
      const surface = activeMessageActionRef.current;
      if (!surface || surface.surfaceToken !== surfaceToken) return;
    }

    if (kind === "success") {
      closeActionSurface("copy-success");
    }
    showCopyNotice(kind);
  }, [closeActionSurface, showCopyNotice]);

  const requestCopy = useCallback((payload: {
    conversationId: string;
    messageId: string;
    bodyElement?: HTMLElement;
    codeElement?: HTMLElement;
    plainText?: string;
    surfaceToken?: number;
  }) => {
    if (payload.conversationId !== conversation.id) return;
    const currentGeneration = conversationGenerationRef.current;

    let text: string;
    if (payload.codeElement) {
      if (!payload.codeElement.isConnected) return;
      text = extractCodeText(payload.codeElement);
    } else if (payload.bodyElement) {
      if (!payload.bodyElement.isConnected) return;
      text = serializeMessageBody(payload.bodyElement);
    } else if (typeof payload.plainText === "string" && payload.plainText.trim().length > 0) {
      text = payload.plainText;
    } else {
      return;
    }

    attemptTokenRef.current += 1;
    const attemptToken = attemptTokenRef.current;
    latestCopyAttemptRef.current = { attemptToken, conversationGeneration: currentGeneration, surfaceToken: payload.surfaceToken ?? null };

    void copyText(text).then((ok) =>
      publishCopyResult(attemptToken, ok ? "success" : "error", payload.surfaceToken ?? null),
    );
  }, [conversation.id, publishCopyResult]);

  const requestCopyPlainText = useCallback((text: string) => {
    if (!text.trim()) return;
    const currentGeneration = conversationGenerationRef.current;
    attemptTokenRef.current += 1;
    const attemptToken = attemptTokenRef.current;
    latestCopyAttemptRef.current = { attemptToken, conversationGeneration: currentGeneration, surfaceToken: null };
    void copyText(text).then((ok) => publishCopyResult(attemptToken, ok ? "success" : "error", null));
  }, [publishCopyResult]);

  const mainMessagesByIdRef = useRef(mainMessagesById);
  mainMessagesByIdRef.current = mainMessagesById;

  const requestMessageMenu = useCallback((payload: MessageMenuRequestPayload & {
    message?: Message;
    source?: "timeline" | "thread";
    onReply?: (message: Message, quotedText?: string) => void;
  }) => {
    if (payload.trigger?.isConnected !== true) return;
    if (payload.bodyElement !== null && !payload.bodyElement.isConnected) return;
    const resolvedMessage = payload.message ?? mainMessagesByIdRef.current.get(payload.messageId);
    if (!resolvedMessage) return;
    surfaceTokenRef.current += 1;
    const next: ActiveMessageAction = {
      surfaceToken: surfaceTokenRef.current,
      conversationId: conversation.id,
      messageId: payload.messageId,
      message: resolvedMessage,
      source: payload.source ?? "timeline",
      bodyElement: payload.bodyElement,
      anchor: { x: payload.x, y: payload.y },
      trigger: payload.trigger,
      onReply: payload.onReply,
    };
    activeMessageActionRef.current = next;
    setActiveMessageAction(next);
  }, [conversation.id]);

  const replyToMessage = useCallback((message: Message, quotedText?: string) => {
    if (composerBusy || conversation.can_write === false) return;
    closeActionSurface("branch");
    const trimmedQuote = quotedText ? normalizeSelectedQuoteText(quotedText) : undefined;
    const fallbackContent = message.content || summarizeBatchAnnotations(message.attachment_annotations, 240);
    editDraft({
      artifactQuote: undefined,
      replyTo: {
        message_id: message.id,
        sender: message.sender,
        content: fallbackContent,
        ...(trimmedQuote ? { quoted_text: trimmedQuote } : {}),
        attachments: message.attachments,
        ...(message.sticker ? { sticker: message.sticker } : {}),
      },
    });
    requestAnimationFrame(() => composerRef.current?.focus());
  }, [closeActionSurface, composerBusy, conversation.can_write, editDraft]);

  const kind = classifyConversationKind(conversation);
  const isGroup = conversation.type === "group";

  const placeholder = isGroup
    ? t("chat.messagePane.placeholderGroup", { title: conversation.title })
    : t("chat.messagePane.placeholderDirect", { title: conversation.title });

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
      ...(useDirectOutbox
        ? {}
        : {
            customSend: async args => {
              const sendArgs: Parameters<typeof onSend> = [args.text, args.attachments, undefined, args.idempotencyKey];
              if (args.replyToMessageId || args.replyQuotedText) sendArgs.push(args.replyToMessageId);
              if (args.replyQuotedText) sendArgs.push(args.replyQuotedText);
              const result = await onSendRef.current(...sendArgs);
              return result ?? undefined;
            },
          }),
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

  const {
    identityAnchor, closeIdentityCard, directAgent, directHuman, humanProfile, openIdentityCard,
    handleActorClick, handleMentionChipClick, quickMentionTargetFor,
    handleQuickMentionTimelineSender, renderTimelineAvatar, renderMessageAvatar, chatActors,
    headerDotStatus, headerAvatar, directSignature
  } = useMessageIdentities({
    conversation, contacts, teamDiscoveryEnabled, nodeStatus, headerAgentHealth,
    headerAgentDisplayStatus, isMobile, selfUserId, messages, openThreadId, composerBusy,
    insertMention
  });
  const historyProcessLoadRef = useRef(historyProcess?.load);
  historyProcessLoadRef.current = historyProcess?.load;
  const hasHistoryProcess = Boolean(historyProcess);
  const stableHistoryProcess = useMemo(
    () =>
      hasHistoryProcess && historyProcess
        ? {
            accountId: historyProcess.accountId,
            revision: historyProcess.revision,
            load: (id: string, signal: AbortSignal) => historyProcessLoadRef.current!(id, signal),
          }
        : undefined,
    [hasHistoryProcess, historyProcess?.accountId, historyProcess?.revision],
  );
  const onForkRef = useRef(onFork);
  onForkRef.current = onFork;
  const handleForkMessage = useCallback((messageId: string) => {
    onForkRef.current?.(messageId);
  }, []);
  const onComposeMessageRef = useRef(onComposeMessage);
  onComposeMessageRef.current = onComposeMessage;
  const handleComposeFromBubble = useCallback(
    (target: string, text: string) =>
      onComposeMessageRef.current ? onComposeMessageRef.current(target, text) : Promise.resolve(),
    [],
  );
  const onCredentialConvergedRef = useRef(onCredentialConverged);
  onCredentialConvergedRef.current = onCredentialConverged;
  const handleCredentialConverged = useCallback(
    (messageId: string, updated: import("@nano/product-contracts/credential-requests").ChatCredentialRequest) => {
      onCredentialConvergedRef.current?.(messageId, updated);
    },
    [],
  );
  const onRetryProcessingRef = useRef(onRetryProcessing);
  onRetryProcessingRef.current = onRetryProcessing;
  const handleRetryProcessing = useCallback(
    (noticeMessageId: string) =>
      onRetryProcessingRef.current ? onRetryProcessingRef.current(noticeMessageId) : Promise.resolve(),
    [],
  );
  const handleInteractionSend = useCallback(
    (input: InteractionReplyInput, key: string) => Promise.resolve(onSendRef.current("", [], input, key)),
    [],
  );

  function workHrefFor(message: Message) {
    const { sender } = message;
    if (
      sender.type !== "agent" ||
      !(message.work_record_deleted || globalAgentIds.includes(sender.id)) ||
      (message.delegation && message.delegation.authorized_by !== selfUserId)
    ) return undefined;
    return `/settings/agents/${encodeURIComponent(sender.id)}?view=work&message_id=${encodeURIComponent(message.id)}`;
  }

  const activeSurface = activeMessageAction;
  const activeMessage = activeSurface
    ? (activeSurface.source === "timeline"
      ? messages.find((m) => m.id === activeSurface.messageId) ?? activeSurface.message
      : activeSurface.message)
    : null;

  function closeThread() {
    if (!openThreadId) return;
    const origin = document.getElementById(`chat-message-${openThreadId}`);
    setOpenThreadId(null);
    if (initialThreadId) onCloseLocatedThread?.();
    requestAnimationFrame(() => {
      const target = origin?.querySelector<HTMLElement>(".chat-thread-entry")
        ?? origin?.querySelector<HTMLElement>(".chat-bubble-card");
      target?.focus({ preventScroll: true });
      if (isMobile && target) {
        const scroller = messagesContainerRef.current;
        if (scroller && target.getBoundingClientRect().top < scroller.getBoundingClientRect().top) {
          notifyMessageScrollerNavigation(target);
        }
        target.scrollIntoView?.({ block: "nearest" });
      }
    });
  }

  const writeBlockedNotice = conversation.can_write === false && !conversation.is_observer ? (
    <div className="tasks-notice" role="status">
      <span>{t(conversation.dissolved_at ? "tasks.history" : conversation.write_blocked_reason === "agent_private" ? "chat.messagePane.agentPrivateNotice" : conversation.write_blocked_reason === "agent_project_restricted" ? "chat.messagePane.agentProjectRestrictedNotice" : "tasks.readOnly")}</span>
      {conversation.visibility === "public" && !conversation.is_member && !conversation.dissolved_at && onJoin && (
        <button className="tasks-button" disabled={joining} onClick={() => { setJoining(true); setJoinError(null); void onJoin().catch(err => setJoinError(err instanceof Error ? err.message : t("tasks.writeFailed"))).finally(() => setJoining(false)); }}>{t("tasks.join")}</button>
      )}
    </div>
  ) : null;

  const readOnlyBanner = (
    <>
      {lifecycleNotice}
      {conversation.is_observer && (
        <div className="chat-observer-notice" role="status">
          <strong>{t("chat.messagePane.observerTitle")}</strong>
          <span>{t("chat.messagePane.observerDescription")}</span>
        </div>
      )}
    </>
  );

  const threadReadOnlyNotice = (writeBlockedNotice || lifecycleNotice || conversation.is_observer) ? (
    <>
      {writeBlockedNotice}
      {readOnlyBanner}
    </>
  ) : undefined;

  return (
    <AvatarIdentities actors={chatActors}>
    <section className={["chat-pane", activeSurface ? "chat-pane--message-actions-open" : "", openThreadId ? "chat-pane--with-thread" : ""].filter(Boolean).join(" ")} aria-label={conversation.title}
      onKeyDown={event => {
        if (!openThreadId || conversation.external_source || event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
        // Never close ThreadColumn when Escape targets a composer with an open mention/slash picker.
        if ((mainPickerOpen && event.target === composerRef.current) || (threadPickerOpen && event.target === threadInputRef.current)) return;
        event.preventDefault();
        closeThread();
      }}>
      <AttachmentDropzone
        className="chat-pane-main"
        scopeKey={conversation.id}
        onAdd={handleAdd}
        disabled={conversation.can_write === false || composerBusy}
        overlayLabel={zh ? "松开以上传文件到当前会话" : "Drop files to upload to this chat"}
      >
      <header className="chat-pane-header">
        {onBack && (
          <button type="button" className="chat-pane-back" onClick={onBack} aria-label="Back">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
              <path d="m12 5-7 7 7 7M5 12h14" />
            </svg>
          </button>
        )}
        {!isMobile && (
          directAgent ? (
            <button
              type="button"
              className="chat-identity-trigger"
              aria-label={t("chat.identityCard.trigger", { name: directAgent.display_name ?? directAgent.id })}
              aria-haspopup="dialog"
              aria-expanded={identityAnchor?.element.dataset.identityAnchor === "header-avatar"}
              data-identity-anchor="header-avatar"
              onClick={event => openIdentityCard(directAgent, event.currentTarget, { inDirectWithPeer: true, placement: "below-start" })}
            >
              {headerAvatar}
            </button>
          ) : humanProfile ? (
            <Link to={humanProfile} className="chat-identity-trigger" tabIndex={-1} aria-hidden="true">
              {headerAvatar}
            </Link>
          ) : (
            headerAvatar
          )
        )}
        <div className="chat-pane-header-body">
          <h2 className="chat-pane-title">
            {humanProfile ? (
              <Link to={humanProfile}>{conversation.title}</Link>
            ) : directAgent ? (
              <button
                type="button"
                className="chat-pane-title-trigger"
                aria-haspopup="dialog"
                aria-expanded={identityAnchor?.element.dataset.identityAnchor === "header-title"}
                data-identity-anchor="header-title"
                onClick={event => openIdentityCard(directAgent, event.currentTarget, { inDirectWithPeer: true, placement: "below-start" })}
              >
                {isMobile && headerDotStatus && (
                  <span
                    className={`chat-avatar-status chat-avatar-status--${headerDotStatus}`}
                    style={{ position: "static", display: "inline-block", marginRight: 6, verticalAlign: "middle", border: "none", width: 8, height: 8 }}
                    aria-hidden="true"
                  />
                )}
                {conversation.title}
                {headerAgentDisplayStatus === "disabled" && (
                  <span className="im-agent-lifecycle-badge" style={{ marginLeft: 6, verticalAlign: "middle" }}>
                    {t("chat.identityCard.disabledBadge")}
                  </span>
                )}
              </button>
            ) : (
              conversation.title
            )}
          </h2>
          {humanProfile && directHuman?.signature && (
            <Link to={humanProfile} className="chat-pane-signature" title={directHuman.signature}>{directHuman.signature}</Link>
          )}
          {directAgent && directSignature && (
            <button type="button" className="chat-pane-signature" title={directSignature} aria-haspopup="dialog"
              onClick={event => openIdentityCard(directAgent, event.currentTarget, { inDirectWithPeer: true, placement: "below-start" })}>{directSignature}</button>
          )}
          {isGroup && <div className="chat-pane-header-meta">
            {!conversation.is_observer && onOpenConfig
              ? <button type="button" className="chat-pane-member-count" onClick={onOpenConfig}>{t('chat.groupSettings.memberCount', { count: conversation.participants.length })}<span aria-hidden> ›</span></button>
              : <span className="chat-pane-participants">{t('chat.groupSettings.memberCount', { count: conversation.participants.length })}</span>}
          </div>}
          {kind === "direct-agent" && nodeUpdateLabel(nodeUpdate) && <NodeChip nodeName={nodeName} status={nodeStatus} nodeId={nodeId} update={nodeUpdate} />}
        </div>
        {conversation.type === "direct" && !conversation.is_observer && ((conversation.can_write !== false && Boolean(onRename)) || (conversation.can_write === false && Boolean(onPreferenceChange))) ? (
          <DirectConversationMenu key={conversation.id} title={conversation.title}
            onRename={conversation.can_write === false ? undefined : onRename} onOpenConfig={onOpenConfig} configLabel={configLabel}
            isPinned={conversation.is_pinned} isMuted={conversation.is_muted} onPreferenceChange={onPreferenceChange} />
        ) : !conversation.is_observer && onOpenConfig && (
          <button
            type="button"
            className="chat-pane-config chat-pane-config-icon"
            onClick={onOpenConfig}
            aria-label={t("chat.messagePane.config")}
            title={t("chat.messagePane.config")}
          >
            {/* Lucide settings v0.468.0; ISC notice in ./avatar.tsx. */}
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
              <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </button>
        )}
        {headerActions}
        {artifactWorkspace && (
          <button
            type="button"
            className="chat-pane-config chat-pane-config-icon chat-pane-artifacts-toggle"
            onClick={() => artifactWorkspace.togglePanel()}
            aria-pressed={artifactWorkspace.isOpen}
            aria-label={
              isDesktopClient()
                ? zh
                  ? artifactWorkspace.isOpen
                    ? "收起右侧工作台"
                    : "展开右侧工作台"
                  : artifactWorkspace.isOpen
                    ? "Close right workspace"
                    : "Open right workspace"
                : zh
                  ? artifactWorkspace.isOpen
                    ? "关闭文件工作台"
                    : "打开文件工作台"
                  : artifactWorkspace.isOpen
                    ? "Close files panel"
                    : "Open files panel"
            }
            title={
              isDesktopClient()
                ? zh
                  ? `${artifactWorkspace.isOpen ? "收起右侧工作台" : "展开右侧工作台"} (${/mac/i.test(navigator.platform || navigator.userAgent) ? "⌘\\" : "Ctrl+\\"})`
                  : `${artifactWorkspace.isOpen ? "Close right workspace" : "Open right workspace"} (${/mac/i.test(navigator.platform || navigator.userAgent) ? "⌘\\" : "Ctrl+\\"})`
                : zh
                  ? artifactWorkspace.isOpen
                    ? "关闭文件工作台"
                    : "本会话文件与产物"
                  : artifactWorkspace.isOpen
                    ? "Close files panel"
                    : "Conversation files & artifacts"
            }
            data-testid="chat-header-artifacts-toggle"
          >
            {isDesktopClient() ? (
              <PanelRight size={19} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Files size={19} strokeWidth={1.7} aria-hidden="true" />
            )}
          </button>
        )}
        {onOpenTasks && (
          <button
            type="button"
            className="chat-pane-config chat-pane-config-icon chat-pane-tasks-toggle"
            onClick={onOpenTasks}
            aria-pressed={Boolean(tasksOpen)}
            aria-label={t(tasksOpen ? "tasks.conversationPanel.closeAria" : "tasks.conversationPanel.openAria")}
            title={t(tasksOpen ? "tasks.conversationPanel.closeAria" : "tasks.conversationPanel.openAria")}
            data-testid="chat-header-tasks-toggle"
          >
            <ListTodo size={20} strokeWidth={1.7} aria-hidden="true" />
          </button>
        )}
      </header>
      {returnNavigation && <div className="pa-source-return">{returnNavigation}</div>}

      {writeBlockedNotice}
      {joinError && <p role="alert" className="tasks-notice">{joinError}</p>}
      {(() => {
        const showScrollBottomPill = isScrolledUp || unseenWhileScrolledUp > 0 || Boolean(onExitContext);
        return (
      <div
        className={`chat-pane-messages-stage${
          showScrollBottomPill ? " chat-pane-messages-stage--has-scroll-bottom" : ""
        }`}
      >
      {unreadThreads && unreadThreads.length > 0 && onJumpToUnreadThread && (
        <ThreadUnreadJumpPill
          conversationId={conversation.id}
          unreadThreads={unreadThreads}
          loadedRootIds={messages.map(m => m.id)}
          scrollContainerRef={messagesContainerRef}
          onJumpToRoot={onJumpToUnreadThread}
          onOpenThreadFallback={openThread}
        />
      )}
      <div ref={messagesContainerRef} className="chat-pane-messages" onScroll={handleMessagesScroll}>
        <AvailableMessageIdsContext.Provider value={anchoredMessageIdsStore}>
        <div ref={messageListRef} className="chat-pane-message-list">
          {!!missingRoots?.length && (
            <nav className="desktop-history-topics" aria-label={t("chat.messagePane.savedTopics")}>
              <strong>{t("chat.messagePane.savedTopics")}</strong>
              {missingRoots.map(topic => (
                <button key={topic.root_id} type="button" data-thread-root-id={topic.root_id}
                  className="chat-thread-entry" onClick={() => openThread(topic.root_id)}>
                  <span>{topic.preview || t("chat.messagePane.threadMessage")}</span>
                  <time dateTime={topic.created_at}>{new Date(topic.created_at).toLocaleDateString()}</time>
                </button>
              ))}
            </nav>
          )}
          {!rows.length && initialHistoryStatus}
          {rows.length === 0 && tailOptimistic.length === 0 && !initialHistoryStatus && cooperationAgent && <CooperationGuide key={conversation.id} agent={cooperationAgent}
            canStart={!composerBusy && !composerBlocksCooperationStart}
            onStart={text => { editDraft({ draft: text }); composerRef.current?.focus(); }} />}
          {rows.length === 0 && tailOptimistic.length === 0 ? (initialHistoryStatus !== undefined ? null : (cooperationAgent ? null : (
            <div className="chat-pane-empty">
              <div className="chat-pane-empty-icon" aria-hidden="true">✨</div>
              <p className="chat-pane-empty-title">{t('chat.messagePane.emptyTitle')}</p>
              {conversation.can_write !== false && <p className="chat-pane-empty-sub">{t('chat.messagePane.emptySubtitle')}</p>}
            </div>
          ))) : (
            <>
              {(isLoadingHistory || hasMoreHistory === false) && (
                <div className="chat-history-status" role="status">
                  {isLoadingHistory && <span className="chat-history-spinner" aria-hidden="true" />}
                  {isLoadingHistory
                    ? t("chat.messagePane.historyLoading")
                    : t("chat.messagePane.historyEnd")}
                </div>
              )}
              {rows.map((item, index) => {
                if (item.type === "agent_config_changed") {
                  return anchoredMessageIds.has(item.before_message_id)
                    ? <ConfigurationBoundaryDivider key={item.id} />
                    : null;
                }
                const m = item.message;
                const renderKey = visualMessageKey(optimisticOwner, m);
                const previous = rows[index - 1];
                const repeatedTime = timeDividers.has(m.id) || Boolean(previous && previous.type !== "agent_config_changed"
                  && rowFormattedHM[index - 1] === rowFormattedHM[index]);
                const prevGroupable: GroupableMessage | null =
                  previous && previous.type !== "agent_config_changed"
                    ? previous.type === "text"
                      ? { kind: "history", message: previous.message }
                      : { kind: "live", message: previous.message }
                    : null;
                const currGroupable: GroupableMessage =
                  item.type === "text"
                    ? { kind: "history", message: item.message }
                    : { kind: "live", message: item.message };
                const grouped = shouldGroupWithPreviousMessage(prevGroupable, currGroupable, timeDividers.has(m.id));
                const thread = item.type === "message" ? item.message.thread : undefined;
                const topic = topics.get(m.id);

                return (
                  <React.Fragment key={renderKey}>
                    {timeDividers.has(m.id) && (
                      <time dateTime={m.created_at} data-testid="chat-time-divider"
                        className="block my-3 text-center text-xs text-[var(--im-text-muted)]">
                        {timeDividers.get(m.id)}
                      </time>
                    )}
                    {item.type === "text" ? (
                      <ReadTextMessage message={item.message}
                        conversationId={conversation.id} selfUserId={selfUserId} repeatedTime={repeatedTime} grouped={grouped}
                        selected={openThreadId === m.id} showSender={isGroup || !!conversation.is_observer || !conversation.participants.length}>
                        {(thread || topic) && (
                          <ThreadEntry
                            rootId={m.id}
                            thread={thread}
                            preview={topic?.preview}
                            participants={conversation.participants}
                            expanded={openThreadId === m.id}
                            onOpen={() => openThread(m.id)}
                          />
                        )}
                      </ReadTextMessage>
                    ) : (
                      <MessageBubble
                        hasTopic={Boolean(topic)}
                        topicPreview={topic?.preview}
                        onOpenThreadEntry={openThread}
                        key={renderKey}
                        message={item.message}
                        repeatedTime={repeatedTime}
                        grouped={grouped}
                        threadSelected={openThreadId === item.message.id}
                        historyProcess={stableHistoryProcess}
                        selfUserId={selfUserId}
                        workHref={workHrefFor(item.message)}
                        renderTimelineAvatar={renderTimelineAvatar}
                        avatarIdentityExpanded={identityAnchor?.element.dataset.identityAnchor === `timeline:${item.message.id}`}
                        onActorClick={handleActorClick}
                        onMentionClick={handleMentionChipClick}
                        onQuickMentionMessage={!isMobile && Boolean(quickMentionTargetFor(item.message, "timeline")) ? handleQuickMentionTimelineSender : undefined}
                        conversationId={conversation.id}
                        readOnly={conversation.can_write === false}
                        participants={conversation.participants}
                        isDirectChat={isDirectChat}
                        isGroup={isGroup}
                        showSender={isGroup || Boolean(conversation.is_observer)}
                        agentOnline={agentOnline}
                        onReply={composerBusy ? undefined : replyToMessage}
                        onOpenThread={canStartThread(item.message) || Boolean(item.message.thread) ? openThread : undefined}
                        onFork={onFork ? handleForkMessage : undefined}
                        forkPending={forkPending}
                        onCopyRequest={requestCopy}
                        onCopyLink={requestCopyLink}
                        onForward={openForwardModal}
                        onMenuRequest={requestMessageMenu}
                        interactiveReadOnly={conversation.can_write === false || Boolean(item.message.interactive?.read_only || item.message.interactive?.superseded_by || replacedIds.has(item.message.id))}
                        interactiveSubmissionId={submittedMessages.get(item.message.id)}
                        onComposeMessage={onComposeMessage ? handleComposeFromBubble : undefined}
                        onCredentialConverged={onCredentialConverged ? handleCredentialConverged : undefined}
                        onRetryProcessing={onRetryProcessing ? handleRetryProcessing : undefined}
                        onInteractionSend={handleInteractionSend}
                      />
                    )}
                  </React.Fragment>
                );
              })}
              {tailOptimistic.map(item => {
                const selfParticipant = conversation.participants.find(p => p.type === "user" && (p.user_id === selfUserId || p.id === selfUserId));
                const projected = optimisticItemToMessage(item, selfParticipant);
                const retryItem = () => retryOptimisticSend(
                  optimisticOwner,
                  item.key,
                  useDirectOutbox
                    ? undefined
                    : async args => {
                      const sendArgs: Parameters<typeof onSend> = [args.text, args.attachments, undefined, args.idempotencyKey];
                      if (args.replyToMessageId || args.replyQuotedText) sendArgs.push(args.replyToMessageId);
                      if (args.replyQuotedText) sendArgs.push(args.replyQuotedText);
                      const result = await onSendRef.current(...sendArgs);
                      return result ?? undefined;
                    },
                );
                return (
                  <OptimisticMessageRow
                    key={item.key}
                    variant="timeline"
                    item={item}
                    projected={projected}
                    avatar={renderMessageAvatar(projected, "timeline")}
                    quote={projected.reply_to ? (
                      <div className="chat-message-quote" data-quote-reply-preview="true">
                        <strong>{projected.reply_to.sender.display_name ?? projected.reply_to.sender.id}</strong>
                        <span>{replyPreview(projected.reply_to, conversation.participants, zh, directory)}</span>
                      </div>
                    ) : undefined}
                    body={
                      <MessageContents
                        message={projected}
                        onSend={async () => undefined}
                        onNavigateMessage={id => {
                          const target = document.getElementById(`chat-message-${id}`);
                          if (!target) return;
                          notifyMessageScrollerNavigation(target);
                          target.scrollIntoView?.({ block: "center" });
                        }}
                        onCopyCode={codeEl => requestCopy({ conversationId: conversation.id, messageId: item.key, codeElement: codeEl })}
                        participants={conversation.participants}
                        readOnly
                        isGroup={isGroup}
                        interactiveReadOnly
                        availableMessageIds={anchoredMessageIds}
                      />
                    }
                    onRetry={retryItem}
                    onReedit={() => handleReeditOptimistic(item.key)}
                    onOpenFailedMenu={anchor => setOptimisticMenu({ key: item.key, anchor })}
                  />
                );
              })}
            </>
          )}
          {collaborationContent}
        </div>
        </AvailableMessageIdsContext.Provider>
      </div>
      {showScrollBottomPill && (
        <button
          type="button"
          className="chat-scroll-to-bottom-pill"
          data-testid="chat-scroll-to-bottom-pill"
          onClick={scrollToLatestBottom}
          aria-label={
            unseenWhileScrolledUp > 0
              ? zh
                ? `${unseenWhileScrolledUp} 条新消息，回到底部`
                : `${unseenWhileScrolledUp} new messages, jump to bottom`
              : zh
                ? "回到底部"
                : "Back to bottom"
          }
        >
          <ArrowDown size={14} aria-hidden="true" />
          <span>
            {unseenWhileScrolledUp > 0
              ? zh
                ? `${unseenWhileScrolledUp} 条新消息`
                : `${unseenWhileScrolledUp} new`
              : zh
                ? "回到底部"
                : "Back to bottom"}
          </span>
        </button>
      )}
      </div>
        );
      })()}

      {readOnlyBanner}
      <MessageSelectionShortcut
        surface="chat"
        containerRef={messagesContainerRef}
        messagesById={mainMessagesById}
        canQuote={conversation.can_write !== false && !composerBusy}
        onQuote={replyToMessage}
        onCopy={requestCopyPlainText}
      />
      {conversation.can_write !== false && (
        <MessagePaneComposerHost
          composerSnapshots={composerSnapshots}
          conversationId={conversation.id}
          conversationParticipants={conversation.participants}
          selfUserId={selfUserId}
          isGroup={isGroup}
          isMobile={isMobile}
          visible={!(isMobile && openThreadId)}
          disabled={composerBusy}
          placeholder={placeholder}
          title={isMobile ? undefined : t(isGroup ? "chat.messagePane.helpDesktopGroup" : "chat.messagePane.helpDesktop")}
          cancelReplyLabel={zh ? "取消回复" : "Cancel reply"}
          zh={zh}
          directory={directory}
          inputRef={composerRef}
          mentionCandidates={mentionCandidates}
          slashSkills={slashSkills}
          slashCommands={slashCommands}
          onDraftPatch={editDraft}
          onAddFiles={handleAdd}
          onRemoveUpload={removeUpload}
          onRetryUpload={retryUpload}
          onSubmit={onlyText => void commit(onlyText)}
          onSendSticker={sendSticker}
          onPickerOpenChange={setMainPickerOpen}
        />
      )}

      {identityAnchor && (() => {
        const subject = resolveIdentitySubject({
          actor: identityAnchor.actor,
          contacts,
          selfUserId,
          teamDiscoveryEnabled,
          inDirectWithPeer: identityAnchor.inDirectWithPeer,
          workRecordDeleted: identityAnchor.workRecordDeleted,
          canStartDirectChat: Boolean(onStartDirectChat),
          nodeNameOverride:
            identityAnchor.actor.type === "agent"
              ? agentNodeNames[identityAnchor.actor.id] ?? (identityAnchor.actor.id === directAgent?.id ? nodeName : null)
              : null,
          globalAgentIds,
          manageableWorkAgentIds,
        });
        return (
          <IdentityCardPopover
            key={`${subject.kind}:${subject.id}`}
            anchor={identityAnchor}
            subject={subject}
            onMessage={onStartDirectChat}
            onClose={closeIdentityCard}
          />
        );
      })()}
      </AttachmentDropzone>
      {openThreadId && !conversation.external_source && (
        <ThreadColumn key={openThreadId} composerStore={composerSnapshots} conversation={conversation} rootId={openThreadId}
          visitKey={threadVisitKey}
          targetId={openThreadId === initialThreadId ? threadMessageId : null} selfUserId={selfUserId}
          mentionCandidates={mentionCandidates} slashSkills={slashSkills} slashCommands={slashCommands}
          uploadAttachment={uploadAttachment}
          isMobile={isMobile} remoteEnabled={remoteEnabled} allowSavedHistory={allowSavedHistory} isOffline={isOffline}
          readOnlyNotice={threadReadOnlyNotice} threadInputRef={threadInputRef}
          activeMenuMessageId={activeMessageAction?.source === "thread" ? activeMessageAction.messageId : null}
          onDismissMenu={dismissActionSurface}
          onRead={onReadMessage} onPickerOpenChange={setThreadPickerOpen}
          workHrefFor={workHrefFor}
          onCopyRequest={requestCopy}
          onCopyPlainText={requestCopyPlainText}
          onCopyLink={requestCopyLink}
          onForward={openForwardModal}
          onMenuRequest={payload => requestMessageMenu({ ...payload, source: "thread" })}
          quickMentionFor={!isMobile ? (message => {
            const target = quickMentionTargetFor(message, "thread");
            return target && openThreadId ? () => insertMention(target, openThreadId) : undefined;
          }) : undefined}
          renderAvatar={message => renderMessageAvatar(message, "thread")}
          renderQuote={quote => replyPreview(quote, conversation.participants, zh, directory)}
          renderBody={(message, sendCard, submittedMessageId, locate, context) => <MessageContents message={message}
            bodyRef={context?.bodyRef} onCopyCode={context?.onCopyCode}
            availableMessageIds={context?.availableMessageIds}
            participants={conversation.participants} readOnly={conversation.can_write===false} isGroup={isGroup}
            interactiveReadOnly={conversation.can_write===false || Boolean(message.interactive?.read_only || message.interactive?.superseded_by || context?.replacedIds.has(message.id))}
            submittedMessageId={submittedMessageId} onSend={sendCard} historyProcess={historyProcess}
            onComposeMessage={onComposeMessage} onCredentialConverged={onCredentialConverged} onNavigateMessage={locate}
            onMentionClick={handleMentionChipClick} />}
          renderSystemNotice={message => (
            <SystemNoticeBody
              message={message}
              isDirectChat={kind === "direct-agent"}
              participants={conversation.participants}
              onActorClick={handleActorClick}
              onMentionClick={handleMentionChipClick}
              onRetryProcessing={onRetryProcessing}
            />
          )}
          renderReceipt={message => message.sender_user_id === selfUserId && Boolean(message.receipts?.length) &&
              <MessageReceipt receipts={message.receipts ?? []} load={historyProcess && (signal => historyProcess.load(message.id,signal))} />}
          onClose={closeThread}
          onSent={message => onRecoveredRef.current?.(message)} />
      )}
      {optimisticMenu && (() => {
        const menuItem = tailOptimistic.find(candidate => candidate.key === optimisticMenu.key);
        if (!menuItem) return null;
        return (
          <OptimisticFailedContextMenu
            item={menuItem}
            anchor={optimisticMenu.anchor}
            onRetry={() => retryOptimisticSend(
              optimisticOwner,
              menuItem.key,
              useDirectOutbox
                ? undefined
                : async args => {
                  const sendArgs: Parameters<typeof onSend> = [args.text, args.attachments, undefined, args.idempotencyKey];
                  if (args.replyToMessageId || args.replyQuotedText) sendArgs.push(args.replyToMessageId);
                  if (args.replyQuotedText) sendArgs.push(args.replyQuotedText);
                  const result = await onSendRef.current(...sendArgs);
                  return result ?? undefined;
                },
            )}
            onReedit={() => handleReeditOptimistic(menuItem.key)}
            onCancelSend={() => deleteOptimisticSend(optimisticOwner, menuItem.key)}
            onClose={() => setOptimisticMenu(null)}
          />
        );
      })()}
      <ReeditConflictDialog
        open={pendingReeditKey !== null}
        onCancel={cancelReeditOptimistic}
        onConfirm={confirmReeditOptimistic}
      />
      {/* Pane-level notices, forward modal and context menu live outside `.chat-pane-main` so mobile thread view keeps them visible. */}
      {copyNotice && (
        <div
          className={`chat-copy-notice chat-copy-notice--${copyNotice.kind}`}
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {copyNotice.message}
        </div>
      )}
      {forwardBanner && (
        <div
          className="chat-forward-toast"
          role="status"
          aria-live="polite"
          data-testid="forward-success-toast"
        >
          <span>{t("chat.forward.sentToast", { title: forwardBanner.targetTitle })}</span>
          <Link
            to={`/chat/${encodeURIComponent(forwardBanner.targetId)}`}
            className="chat-forward-toast-link"
            onClick={() => setForwardBanner(null)}
          >
            {t("chat.forward.openTarget")}
          </Link>
        </div>
      )}
      <ForwardMessageModal
        open={Boolean(forwardingMessage)}
        sourceConversation={conversation}
        sourceMessage={forwardingMessage}
        conversations={forwardTargets ?? [conversation]}
        selfUserId={selfUserId ?? ""}
        onClose={() => setForwardingMessage(null)}
        onForwarded={handleForwarded}
      />
      {activeSurface && activeMessage && (() => {
        const activeBatchCopyText =
          activeSurface.bodyElement === null &&
          !activeMessage.content &&
          !activeMessage.sticker &&
          activeMessage.attachment_annotations?.length
            ? formatBatchAnnotationsCopyText(activeMessage.attachment_annotations, zh)
            : "";
        return (
          <ContextMenu
            anchor={activeSurface.anchor}
            onClose={dismissActionSurface}
          >
            <MessageActionList
              message={activeMessage}
              workHref={workHrefFor(activeMessage)}
              onOpenWork={dismissActionSurface}
              onReply={
                activeSurface.source === "thread"
                  ? activeSurface.onReply && canReplyMessage(activeMessage)
                    ? () => {
                        const handler = activeSurface.onReply!;
                        closeActionSurface("branch");
                        handler(activeMessage);
                      }
                    : undefined
                  : conversation.can_write !== false && !composerBusy && canReplyMessage(activeMessage)
                    ? () => replyToMessage(activeMessage)
                    : undefined
              }
              onOpenThread={
                activeSurface.source === "timeline" && canStartThread(activeMessage)
                  ? () => { openThread(activeMessage.id); closeActionSurface("branch"); }
                  : undefined
              }
              copyAvailable={activeSurface.bodyElement !== null || Boolean(activeBatchCopyText)}
              readOnly={conversation.can_write === false}
              isDirectChat={isDirectChat}
              allowFork={activeSurface.source !== "thread"}
              agentOnline={agentOnline}
              forkPending={forkPending}
              surface="context-menu"
              testIdPrefix={activeSurface.source === "thread" ? "thread-" : ""}
              onCopy={() =>
                requestCopy({
                  conversationId: activeSurface.conversationId,
                  messageId: activeSurface.messageId,
                  bodyElement: activeSurface.bodyElement ?? undefined,
                  ...(activeBatchCopyText ? { plainText: activeBatchCopyText } : {}),
                  surfaceToken: activeSurface.surfaceToken,
                })
              }
              onCopyLink={
                canShareMessage(activeMessage)
                  ? () => requestCopyLink(activeMessage, activeSurface.surfaceToken)
                  : undefined
              }
              onForward={
                canShareMessage(activeMessage)
                  ? () => openForwardModal(activeMessage)
                  : undefined
              }
              onFork={() => {
                closeActionSurface("branch");
                onFork?.(activeSurface.messageId);
              }}
            />
          </ContextMenu>
        );
      })()}
    </section>
    </AvatarIdentities>
  );
}

function ConfigurationBoundaryDivider() {
  return (
    <div className="chat-configuration-boundary" role="separator" aria-label="Agent 配置已更新">
      <span>Agent 配置已更新 · 后续请求将不再命中此前的上下文缓存</span>
    </div>
  );
}

function MessagePaneComposerHost({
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
  onDraftPatch,
  onAddFiles,
  onRemoveUpload,
  onRetryUpload,
  onSubmit,
  onSendSticker,
  onPickerOpenChange,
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
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  mentionCandidates: MentionCandidate[];
  slashSkills: SlashSkillCandidate[];
  slashCommands: SlashCommandCandidate[];
  onDraftPatch: (patch: Partial<ComposerSnapshot>) => void;
  onAddFiles: (files: File[]) => void;
  onRemoveUpload: (item: ComposerUpload) => void;
  onRetryUpload: (item: ComposerUpload) => void;
  onSubmit: (onlyText?: boolean) => void;
  onSendSticker: (sticker: MessageSticker) => void;
  onPickerOpenChange: (open: boolean) => void;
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
      renderReplyPreview={reply => replyPreview(reply, conversationParticipants, zh, directory)}
      onDraftPatch={onDraftPatch}
      onAddFiles={onAddFiles}
      onRemovePending={url => onDraftPatch({ pending: pending.filter(value => value.url !== url) })}
      onRemoveUpload={onRemoveUpload}
      onRetryUpload={onRetryUpload}
      onSubmit={onSubmit}
      onSendSticker={onSendSticker}
      onPickerOpenChange={onPickerOpenChange}
    />
  );
}
