import { readingTimeline } from "../reading-timeline";
import { ChatImageStreamProvider } from "../image-viewer/chat-image-stream-context";
import { MessageFrame, ReadTextMessage } from "./message-frame";
import { shouldGroupWithPreviousMessage, type GroupableMessage } from "./message-grouping";
import { useDesktopHistoryPage, useDesktopHistory } from "../desktop-history-view";
import { chatRelayHttp, deriveRootFallbackTitle, validateManualThreadTitle, type ThreadTitleSource } from "@nano/product-contracts/im-chat-http";
import { randomUuid } from "../../../random-uuid";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Bell, BellRing, Check, FileText, Maximize2, Minimize2, PanelRight, Pencil, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { isImeComposing } from "../ime-guard";
import { mentionNameMap } from "./mention-parser";
import { useOptionalWorkspaceLayout } from "../use-workspace-layout";
import { formatWorkspaceShiftShortcut } from "../workspace-layout";
import { ScrollToBottomPill, UnreadBoundaryDivider } from "./unread-divider";
import { useThreadScroll } from "./use-thread-scroll";
import { MarkdownSurfaceContext } from "./message-markdown";
import { authFetchJson } from "../../auth/auth-fetch";
import { useAuthStore } from "../../auth/auth-store";
import { confirmMessageDelivery } from "../../../realtime/user-stream/delivery-receipts";
import { useVisibleReadReceipts } from "./use-visible-read-receipts";
import { createMessage } from "../chat-api";
import type { Attachment, Conversation, Message, MessageSticker, MentionCandidate, ReplyReference, TimelineItem } from "../chat-types";
import { isDesktopClient } from "../../../desktop/desktop-context";
import { copyText } from "../../../clipboard";
import { useDesktopLocalAgentMap } from "../../../desktop/use-desktop-local-agents";
import { useOptionalArtifactWorkspace } from "../artifacts/artifact-context";
import { extractConversationArtifacts } from "../artifacts/artifact-inventory";
import { anchorQuoteText, formatAnchorBadgeLabel } from "../artifacts/attachment-annotations";
import { AttachmentDropzone } from "../attachments/attachment-dropzone";
import { useUploadRetryClock } from "../attachments/composer-attachment-card";
import {
  patchComposerUpload,
  prepareAttachmentUploadBatch,
  resolveAttachmentUploadError,
  sharedAttachmentUploadScheduler,
  validateAttachmentFileBeforeUpload,
} from "../attachments/attachment-upload-queue";
import { uploadOneAttachment } from "../attachments/use-attachment-upload";
import {
  composerStoreFor,
  editComposerDraft,
  EMPTY_COMPOSER_SNAPSHOT,
  useComposerDraft,
  threadDraftKey,
  writeComposerSnapshot,
  type ComposerSnapshot,
  type ComposerUpload,
} from "./composer-draft-store";
import type { InteractionReplyInput } from "../interactive/types";
import { reconstructWireContent, trimDraftWithEntities } from "./mention-parser";
import {
  deleteOptimisticSend,
  enqueueOptimisticSend,
  reconcileConfirmedMessages,
  registerOptimisticCallbacks,
  retryOptimisticSend,
  useOptimisticSends,
  visualMessageKey,
} from "../optimistic-send-store";
import {
  OptimisticFailedContextMenu,
  OptimisticMessageRow,
  ReeditConflictDialog,
  optimisticItemToMessage,
  useOptimisticReedit,
} from "./optimistic-send-bubble";
import { AvatarIdentities } from "./avatar";
import { ChatComposer } from "./chat-composer";
import type { ChatComposerHandle } from "./composer-focus-registry";
import { formatBatchAnnotationsCopyText, summarizeBatchAnnotations } from "./forward-message-modal";
import {
  isSystemMessage,
  canReplyMessage,
  canShareMessage,
  MessageActionList,
  useMessageActionTriggers,
  type MessageMenuRequestPayload,
} from "./message-actions";
import { MessageSelectionShortcut } from "./message-selection-shortcut";
import { normalizeSelectedQuoteText } from "./message-selection-utils";
import {
  buildReplacedInteractiveIds,
  MessageDeliveryStatus,
  MessageUpdateWaitNotice,
  timelineTimeDividers,
} from "./message-status-meta";
import type { SlashCommandCandidate, SlashSkillCandidate } from "./slash-candidates";

interface ThreadPage {
  root: Message;
  following: boolean;
  next_before?: string | null;
  title?: string;
  title_source?: ThreadTitleSource;
  viewer_last_read_message_id?: string | null;
  first_unread_message_id?: string | null;
  unread_count?: number;
  items: { message: Message }[];
}

const EMPTY_UPLOADS: ComposerUpload[] = [];

export interface ThreadBodyRenderContext {
  bodyRef?: Ref<HTMLDivElement>;
  onCopyCode?: (codeElement: HTMLElement) => void;
  availableMessageIds: ReadonlySet<string>;
  replacedIds: ReadonlySet<string>;
}

interface ThreadColumnProps {
  conversation: Conversation;
  rootId: string;
  /** Already-loaded main-timeline root message for true 0ms header fallback before HTTP returns. */
  initialRootMessage?: Message | null;
  composerStore?: Map<string, ComposerSnapshot>;
  targetId?: string | null;
  visitKey?: string;
  selfUserId?: string | null;
  mentionCandidates: MentionCandidate[];
  slashSkills?: SlashSkillCandidate[];
  slashCommands?: SlashCommandCandidate[];
  singleThreadAgentIds?: ReadonlySet<string>;
  conversationAgentIds?: readonly string[];
  uploadAttachment?(file: File, options?: { signal?: AbortSignal }): Promise<Attachment>;
  isMobile: boolean;
  /** True when transient GroupSettings occupies Slot 3 while ThreadColumn stays mounted hidden. */
  slot3Superseded?: boolean;
  /** Gate remote thread fetches until auth and conversation detail are ready (defaults to true). */
  remoteEnabled?: boolean;
  /** Allow Desktop read-history fallback rows before online replies arrive (defaults to true). */
  allowSavedHistory?: boolean;
  /** Explicit offline signal so pending threads only show offline copy when actually offline. */
  isOffline?: boolean;
  readOnlyNotice?: ReactNode;
  threadInputRef?: RefObject<ChatComposerHandle | null>;
  activeMenuMessageId?: string | null;
  onDismissMenu?(): void;
  onRead?(id: string): void | Promise<boolean | void>;
  /** Register a pre-close read flush callback so parent close triggers (Escape / panel switch) share it. */
  registerFlushReadOnClose?(fn: (() => void) | null): void;
  onSent(message: Message): void;
  onClose(): void;
  onPickerOpenChange?(open: boolean): void;
  workHrefFor?(message: Message): string | undefined;
  onCopyRequest?(payload: {
    conversationId: string;
    messageId: string;
    bodyElement?: HTMLElement;
    codeElement?: HTMLElement;
    plainText?: string;
  }): void;
  onCopyPlainText?(text: string): void;
  onCopyLink?(message: Message): void;
  onForward?(message: Message): void;
  onMenuRequest?(payload: MessageMenuRequestPayload & { message: Message; onReply?: (message: Message, quotedText?: string) => void }): void;
  quickMentionFor?(message: Message): (() => void) | undefined;
  renderAvatar(message: Message): ReactNode;
  renderBody(
    message: Message,
    sendCard: (input: InteractionReplyInput, key: string) => Promise<Message>,
    submissionId: string | undefined,
    locate: (id: string) => void,
    context?: ThreadBodyRenderContext,
  ): ReactNode;
  renderSystemNotice?(message: Message): ReactNode;
  renderReceipt?(message: Message): ReactNode;
  renderQuote(reference: ReplyReference): ReactNode;
}

function ThreadMessageRow({
  conversationId,
  message,
  selfUserId,
  canWrite,
  highlighted,
  grouped,
  workHref,
  avatar,
  receipt,
  quote,
  annotationBadge,
  availableMessageIds,
  replacedIds,
  onReply,
  onCopyRequest,
  onCopyPlainText,
  onCopyLink,
  onForward,
  onMenuRequest,
  onQuickMention,
  renderBody,
}: {
  conversationId: string;
  message: Message;
  selfUserId?: string | null;
  canWrite: boolean;
  highlighted: boolean;
  grouped?: boolean;
  workHref?: string;
  avatar: ReactNode;
  receipt: ReactNode;
  quote: ReactNode;
  annotationBadge?: ReactNode;
  availableMessageIds: ReadonlySet<string>;
  replacedIds: ReadonlySet<string>;
  onReply?: () => void;
  onCopyRequest?: ThreadColumnProps["onCopyRequest"];
  onCopyPlainText?: ThreadColumnProps["onCopyPlainText"];
  onCopyLink?: (message: Message) => void;
  onForward?: (message: Message) => void;
  onMenuRequest?: (payload: MessageMenuRequestPayload) => void;
  onQuickMention?: () => void;
  renderBody: (context: ThreadBodyRenderContext) => ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const sender = message.sender;
  const name = sender.display_name || sender.id;
  const isHuman = sender.type === "user";
  const isUser = isHuman && Boolean(selfUserId) && (sender.id === selfUserId || message.sender_user_id === selfUserId);
  const isAgent = sender.type === "agent";
  const batchCopyText =
    !message.content && !message.sticker && message.attachment_annotations?.length
      ? formatBatchAnnotationsCopyText(message.attachment_annotations, i18n.language.startsWith("zh"))
      : "";
  const hasCopyableBody =
    (Boolean(message.content || message.sticker) && Boolean(onCopyRequest)) ||
    (Boolean(batchCopyText) && Boolean(onCopyRequest || onCopyPlainText));
  const isStickerBubble = Boolean(message.sticker) && !message.content && !message.attachments?.length && !message.interactive;
  const shareEligible = canShareMessage(message) && Boolean(onCopyLink || onForward);
  const replyAvailable = canWrite && Boolean(onReply) && canReplyMessage(message);
  const hasMessageActions = hasCopyableBody || shareEligible || replyAvailable || Boolean(workHref);

  const { cardRef, cardProps } = useMessageActionTriggers({
    messageId: message.id,
    bodyRef,
    hasMessageActions,
    onMenuRequest,
  });

  const handleCopy = useCallback(() => {
    if (bodyRef.current && onCopyRequest) {
      onCopyRequest({ conversationId, messageId: message.id, bodyElement: bodyRef.current });
      return;
    }
    if (batchCopyText) {
      if (onCopyRequest) {
        onCopyRequest({ conversationId, messageId: message.id, plainText: batchCopyText });
      } else if (onCopyPlainText) {
        onCopyPlainText(batchCopyText);
      }
    }
  }, [batchCopyText, conversationId, message.id, onCopyPlainText, onCopyRequest]);

  const handleCopyCode = useCallback(
    (codeElement: HTMLElement) => {
      onCopyRequest?.({ conversationId, messageId: message.id, codeElement });
    },
    [conversationId, message.id, onCopyRequest],
  );

  return (
    <MessageFrame thread message={message} avatar={avatar} selected={highlighted} grouped={grouped} receipt={receipt}
      sender={<>
          {onQuickMention ? (
            <button
              type="button"
              className="chat-sender-mention-btn"
              aria-label={t("chat.identityCard.mentionSender", { name })}
              title={t("chat.identityCard.mentionSender", { name })}
              onClick={onQuickMention}
            >
              {name}
            </button>
          ) : (
            <strong>{name}</strong>
          )}
          {message.pa_agent_id && <span>{t("pa.sentOnBehalf")}</span>}
          {message.delegation && <span>{message.delegation.label}</span>}
      </>}>
        <div ref={cardRef} className={isStickerBubble ? "chat-bubble-card chat-bubble-card--sticker" : "chat-bubble-card"} {...cardProps}>
          {annotationBadge}
          {quote}
          {(Boolean(message.content.trim()) ||
            message.attachments.length > 0 ||
            Boolean(message.interactive) ||
            Boolean(message.interaction_reply) ||
            Boolean(message.task_cards?.length) ||
            !message.attachment_annotations?.length) &&
            renderBody({
              bodyRef,
              onCopyCode: onCopyRequest ? handleCopyCode : undefined,
              availableMessageIds,
              replacedIds,
            })}
          {hasMessageActions && (
            <div
              className="chat-message-toolbar"
              role="toolbar"
              aria-label={t("chat.messagePane.messageActions")}
            >
              <MessageActionList
                message={message}
                copyAvailable={hasCopyableBody}
                readOnly={!canWrite}
                allowFork={false}
                surface="toolbar"
                testIdPrefix="thread-"
                workHref={workHref}
                onReply={replyAvailable ? onReply : undefined}
                onCopy={handleCopy}
                onCopyLink={canShareMessage(message) && onCopyLink ? () => onCopyLink(message) : undefined}
                onForward={canShareMessage(message) && onForward ? () => onForward(message) : undefined}
              />
            </div>
          )}
        </div>
        <MessageUpdateWaitNotice message={message} />
        <div className="chat-thread-status">
          <MessageDeliveryStatus
            message={message}
            isUser={isUser}
            isAgent={isAgent}
            testIdPrefix="thread-"
          />
        </div>
    </MessageFrame>
  );
}

/** A reader and composer scoped to one root, including its own scroll and draft state. */
export function ThreadColumn({
  conversation,
  rootId,
  initialRootMessage = null,
  targetId,
  visitKey,
  selfUserId,
  composerStore,
  mentionCandidates,
  slashSkills = [],
  slashCommands = [],
  singleThreadAgentIds,
  conversationAgentIds,
  uploadAttachment,
  isMobile,
  slot3Superseded = false,
  remoteEnabled = true,
  allowSavedHistory = true,
  isOffline = false,
  readOnlyNotice,
  threadInputRef,
  activeMenuMessageId,
  onDismissMenu,
  onRead,
  registerFlushReadOnClose,
  onSent,
  onClose,
  onPickerOpenChange,
  workHrefFor,
  onCopyRequest,
  onCopyPlainText,
  onCopyLink,
  onForward,
  onMenuRequest,
  quickMentionFor,
  renderAvatar,
  renderBody,
  renderSystemNotice,
  renderQuote,
  renderReceipt,
}: ThreadColumnProps) {
  const { t, i18n } = useTranslation();
  const { session: desktopHistory } = useDesktopHistory();
  const workspaceLayout = useOptionalWorkspaceLayout();
  const queryClient = useQueryClient();
  const key = ["chat", "thread", conversation.id, rootId, selfUserId];
  const params = { conversation_id: conversation.id, root_id: rootId };
  const [cursors, setCursors] = useState<string[]>([]);
  async function readPage(signal: AbortSignal, before?: string, lower?: string): Promise<ThreadPage> {
    const viewer = useAuthStore.getState().user?.id;
    const op = chatRelayHttp.thread.request({ params, query: { limit: lower ? 50 : 15, before, from_cursor: lower } });
    const page = op.decode(await authFetchJson(op.path, { ...op.init, signal, priority: "high" }, "readThread"));
    if (viewer && useAuthStore.getState().user?.id === viewer && !signal.aborted) {
      confirmMessageDelivery([page.root, ...page.items.map((item) => item.message)]);
    }
    return page;
  }
  const retry = (count: number, error: Error) => ![403, 404, 422].includes((error as { status?: number }).status ?? 0) && count < 3;
  const latest = useQuery({
    queryKey: key,
    enabled: remoteEnabled,
    gcTime: 0,
    retry,
    queryFn: async ({ signal }) => {
      const lower = cursors[0];
      const page = await readPage(signal, undefined, lower);
      if (!lower) return page;
      let before = page.next_before;
      const batches = [page.items];
      while (before) {
        const chunk = await readPage(signal, before, lower);
        if (!chunk.items.length || chunk.next_before === before) break;
        batches.push(chunk.items);
        before = chunk.next_before;
      }
      return { ...page, items: batches.reverse().flat(), next_before: lower };
    },
  });
  const older = useQueries({
    queries: cursors.map((before) => ({
      queryKey: [...key, before],
      enabled: remoteEnabled,
      gcTime: 0,
      retry,
      queryFn: ({ signal }: { signal: AbortSignal }) => readPage(signal, before),
    })),
  });
  const pageCount = older.filter((q) => q.data).length;
  const prevOlderPagesRef = useRef<ThreadPage[]>([]);
  const pages = useMemo(() => {
    const next = older.flatMap((query) => (query.data ? [query.data] : []));
    const prev = prevOlderPagesRef.current;
    if (prev.length === next.length && prev.every((page, index) => page === next[index])) {
      return prev;
    }
    prevOlderPagesRef.current = next;
    return next;
  }, [older]);
  const oldest = pages.at(-1) ?? latest.data;
  const nextCursor = oldest?.next_before;
  const olderError = older.find((query) => query.isError);
  const pausedOlder = older.some((query) => query.isPending && query.fetchStatus === "paused");
  const fetchingOlder = pausedOlder || older.some((query) => query.isPending && query.isFetching);
  const needsConnection = desktopHistory && (!remoteEnabled ? isOffline : (latest.fetchStatus === "paused" || !navigator.onLine || latest.isError));
  const rejectedPage = [latest, ...older].find((query) => {
    const status = (query.error as { status?: number } | null)?.status;
    return status === 403 || status === 404 || (status === 422 && query.error?.message.endsWith("thread root is not available"));
  });
  const accessError = rejectedPage?.error;
  const status = (accessError as { status?: number } | null)?.status;
  const goneRoot =
    (status === 404 && accessError?.message.endsWith("thread root not found")) ||
    (status === 422 && accessError?.message.endsWith("thread root is not available"));
  const denied = goneRoot || status === 403 || status === 404;
  const data = useMemo(() => {
    if (denied || !latest.data) return undefined;
    const byId = new Map<string, ThreadPage["items"][number]>();
    for (const page of [...pages].reverse().concat(latest.data)) {
      for (const item of page.items) byId.set(item.message.id, item);
    }
    return { ...latest.data, items: [...byId.values()] };
  }, [denied, latest.data, pages]);
  function updateLatest(update: (page: ThreadPage) => ThreadPage) {
    queryClient.setQueryData<ThreadPage>(key, (page) => page && update(page));
  }
  useEffect(() => {
    if (!denied || !desktopHistory) return;
    void desktopHistory
      .invalidate({ action: "forget", conversation_id: conversation.id, ...(goneRoot ? { message_id: rootId } : {}) })
      .catch(() => {});
  }, [denied, goneRoot, desktopHistory, conversation.id, rootId]);

  const store = composerStore ?? composerStoreFor(selfUserId ?? null);
  const draftKey = threadDraftKey(conversation.id, rootId);
  const { snapshot, readDraft } = useComposerDraft(store, draftKey, conversation.id);
  const { draft, draftMentions: mentions, draftTaskLinks = [], draftEmojis = [], replyTo, artifactQuote, slashDismissed = false } = snapshot;
  const pending = snapshot.pending ?? EMPTY_COMPOSER_SNAPSHOT.pending;
  const uploads = snapshot.uploads ?? EMPTY_COMPOSER_SNAPSHOT.uploads ?? EMPTY_UPLOADS;
  const optimisticOwner = selfUserId ?? "";
  const optimisticItems = useOptimisticSends(optimisticOwner, conversation.id, rootId);
  const confirmedThreadKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const item of data?.items ?? []) {
      keys.add(item.message.id);
      if (item.message.client_idempotency_key) keys.add(item.message.client_idempotency_key);
    }
    return keys;
  }, [data?.items]);
  const tailOptimistic = useMemo(
    () => optimisticItems.filter((item) => !confirmedThreadKeys.has(item.key)),
    [optimisticItems, confirmedThreadKeys],
  );
  const retryClock = useUploadRetryClock(uploads);

  const save = useCallback(
    (patch: Partial<ComposerSnapshot>) => {
      editComposerDraft(store, draftKey, patch, conversation.id);
    },
    [conversation.id, draftKey, store],
  );

  const [updatingFollow, setUpdatingFollow] = useState(false);
  const [error, setError] = useState("");
  const [highlight, setHighlight] = useState<string>();
  const highlightTimerRef = useRef<number | null>(null);
  const fallbackInputRef = useRef<ChatComposerHandle>(null);
  const inputRef = threadInputRef ?? fallbackInputRef;
  const scrollerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [quoteTarget, setQuoteTarget] = useState<{ id: string; route?: string | null } | null>(null);
  const pendingTarget = quoteTarget && quoteTarget.route === targetId ? quoteTarget.id : targetId;
  const onSentRef = useRef(onSent);
  onSentRef.current = onSent;
  const refetchLatestRef = useRef(() => {
    void latest.refetch();
  });
  refetchLatestRef.current = () => {
    void latest.refetch();
  };

  useEffect(() => {
    if (!activeMenuMessageId) return;
    const present =
      Boolean(data) &&
      !denied &&
      (data!.root.id === activeMenuMessageId ||
        data!.items.some((item) => item.message.id === activeMenuMessageId));
    if (!present) onDismissMenu?.();
  }, [activeMenuMessageId, data, denied, onDismissMenu]);

  const canWrite = conversation.can_write !== false && !conversation.dissolved_at;
  const isGroup = conversation.type === "group";

  useEffect(() => {
    if (!data?.items.length) return;
    reconcileConfirmedMessages(optimisticOwner, data.items.map((item) => item.message));
  }, [optimisticOwner, data?.items]);

  const forceFollowTailRef = useRef<() => void>(() => {});
  useEffect(() => {
    return registerOptimisticCallbacks(optimisticOwner, {
      onConfirmed: (created) => {
        if (created.conversation_id !== conversation.id || created.thread_root_message_id !== rootId) return;
        forceFollowTailRef.current();
        queryClient.setQueryData<ThreadPage>(key, (page) =>
          page && {
            ...page,
            following: true,
            items: page.items.some((item) => item.message.id === created.id)
              ? page.items
              : [...page.items, { message: created }],
          },
        );
        onSentRef.current(created);
      },
      onThreadUnavailable: (cid, unavailableRootId) => {
        if (cid === conversation.id && unavailableRootId === rootId) {
          refetchLatestRef.current();
        }
      },
    });
  }, [optimisticOwner, conversation.id, rootId, queryClient]);

  const composerVisible = Boolean(canWrite && !denied);
  useLayoutEffect(() => {
    if (composerVisible && !isMobile && !targetId) inputRef.current?.focus({ preventScroll: true });
  }, [composerVisible, isMobile, targetId, inputRef]);

  useEffect(
    () => () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
    },
    [],
  );

  const handleThreadScrollRef = useRef<() => void>(() => {});
  const capturePrependAnchorRef = useRef<() => void>(() => {});
  const locate = useCallback((id: string) => {
    const element = document.getElementById(`thread-message-${id}`);
    if (!element) return false;
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    setHighlight(id);
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlight((current) => (current === id ? undefined : current));
      highlightTimerRef.current = null;
    }, 1800);
    element.scrollIntoView?.({ block: "center" });
    element.focus({ preventScroll: true });
    handleThreadScrollRef.current();
    return true;
  }, []);

  const loadOlder = useCallback(() => {
    if (!nextCursor || fetchingOlder || cursors.includes(nextCursor)) return;
    if (
      !cursors.length &&
      (queryClient.getQueryState(key)?.fetchStatus === "fetching" ||
        queryClient.getQueryData<ThreadPage>(key)?.next_before !== nextCursor)
    )
      return;
    capturePrependAnchorRef.current();
    setCursors((current) => (current.includes(nextCursor) ? current : [...current, nextCursor]));
  }, [nextCursor, fetchingOlder, cursors, queryClient, key]);

  const replyMessages = useMemo(
    () => (data?.items ?? []).map((item) => item.message),
    [data?.items],
  );
  const threadAnchorScope = `${conversation.id}:${rootId}`;
  const initialThreadUnreadRef = useRef<{ scope: string; captured: boolean; firstUnreadId: string | null }>({
    scope: threadAnchorScope,
    captured: false,
    firstUnreadId: null,
  });
  if (initialThreadUnreadRef.current.scope !== threadAnchorScope) {
    initialThreadUnreadRef.current = { scope: threadAnchorScope, captured: false, firstUnreadId: null };
  }
  if (!initialThreadUnreadRef.current.captured && data) {
    initialThreadUnreadRef.current.captured = true;
    initialThreadUnreadRef.current.firstUnreadId = data.first_unread_message_id ?? null;
  }
  const initialFirstUnreadMessageId = initialThreadUnreadRef.current.captured
    ? initialThreadUnreadRef.current.firstUnreadId
    : undefined;
  const unreadRetryToken =
    data && (data.unread_count ?? 0) > 0
      ? `${latest.dataUpdatedAt}:${data.unread_count}`
      : null;

  const showHistory = allowSavedHistory && !denied && !targetId;
  const savedMain = useDesktopHistoryPage(conversation.id, null, showHistory && !data);
  const savedRoot = savedMain?.messages.find(row => row.id === rootId && row.root_id === null);
  const savedReplies = useDesktopHistoryPage(conversation.id, rootId, showHistory);
  const replies = readingTimeline((data?.items ?? []).map(({message}) => ({type:"message", message})), savedReplies?.messages, rootId);
  const replyTimeDividers = timelineTimeDividers(replies, i18n.language || "zh-CN");

  const {
    entryFirstUnreadId,
    pillCount,
    showScrollBottomPill,
    handleScroll: trackScroll,
    scrollToLatestBottom,
    capturePrependAnchor,
    forceFollowTail,
    flushReadOnClose,
    resetLocatedTarget,
  } = useThreadScroll({
    conversationId: conversation.id,
    rootId,
    visitKey,
    selfUserId,
    replyMessages,
    hasOnlineData: Boolean(data),
    hasSavedReplies: replies.length > 0,
    firstUnreadMessageId: initialFirstUnreadMessageId,
    awaitingUnreadAnchor: !data && !denied && !pendingTarget && remoteEnabled && !isOffline,
    unreadRetryToken,
    slot3Superseded,
    pendingTarget,
    hasRouteTarget: Boolean(targetId),
    nextCursor,
    fetchingOlder,
    olderError: olderError?.error,
    pageCount,
    tailOptimisticCount: tailOptimistic.length,
    onLoadOlder: loadOlder,
    onRead,
    locateMessage: locate,
    onLocatedTarget: () => { if (quoteTarget) setQuoteTarget(null); },
    scrollerRef,
    listRef,
  });
  handleThreadScrollRef.current = trackScroll;
  capturePrependAnchorRef.current = capturePrependAnchor;
  forceFollowTailRef.current = forceFollowTail;
  const flushReadOnCloseRef = useRef(flushReadOnClose);
  flushReadOnCloseRef.current = flushReadOnClose;
  useEffect(() => {
    if (!registerFlushReadOnClose) return;
    registerFlushReadOnClose(() => flushReadOnCloseRef.current());
    return () => registerFlushReadOnClose(null);
  }, [registerFlushReadOnClose]);
  const handleCloseThread = useCallback(() => {
    flushReadOnCloseRef.current();
    onClose();
  }, [onClose]);

  function enqueueUploadItems(items: ComposerUpload[]) {
    const targetStore = store;
    const targetDraftKey = draftKey;
    const targetConversationId = conversation.id;
    const ownerUserId = selfUserId ?? "anon";
    const uploadFn = uploadAttachment;
    const patchItem = (uploadId: string, patch: Partial<ComposerUpload>) => {
      const current = targetStore.get(targetDraftKey) ?? EMPTY_COMPOSER_SNAPSHOT;
      const next = patchComposerUpload(current, uploadId, patch);
      if (!next) return;
      editComposerDraft(targetStore, targetDraftKey, next, targetConversationId);
    };
    for (const item of items) {
      sharedAttachmentUploadScheduler.enqueue({
        uploadId: item.id,
        userId: ownerUserId,
        conversationId: targetConversationId,
        scopeKey: targetDraftKey,
        run: (signal) =>
          uploadFn
            ? uploadFn(item.file, { signal })
            : uploadOneAttachment(item.file, targetConversationId, { signal }),
        onStart: () => patchItem(item.id, { status: "uploading", code: undefined, retryAt: undefined }),
        onSuccess: (attachment) => patchItem(item.id, { status: "ready", attachment }),
        onError: (cause) => {
          const mapped = resolveAttachmentUploadError(cause);
          patchItem(item.id, { status: "failed", code: mapped.code, retryAt: mapped.retryAt });
        },
      });
    }
  }

  function addFiles(files: File[]) {
    if (!files.length) return;
    const current = readDraft();
    const currentUploads = current.uploads ?? EMPTY_UPLOADS;
    const prepared = prepareAttachmentUploadBatch(files, currentUploads, current.pending, randomUuid);
    if (!prepared.ok) {
      setError(t("chat.messagePane.threadFileLimit"));
      return;
    }
    setError("");
    save({ uploads: [...currentUploads, ...prepared.items] });
    enqueueUploadItems(prepared.uploadable);
  }

  function retryUpload(item: ComposerUpload) {
    const check = validateAttachmentFileBeforeUpload(item.file);
    if (!check.ok) {
      const next = patchComposerUpload(readDraft(), item.id, { status: "failed", code: check.code, retryAt: 0 });
      if (next) save(next);
      return;
    }
    const next = patchComposerUpload(readDraft(), item.id, { status: "queued", code: undefined, retryAt: undefined });
    if (next) save(next);
    enqueueUploadItems([item]);
  }

  // Register this open Thread's composer & loaded files with the Artifact Workspace so Quote/Attach
  // target the Thread composer and the conversation Files inventory includes Thread attachments.
  const artifactWorkspace = useOptionalArtifactWorkspace();
  const desktopLocalAgents = useDesktopLocalAgentMap();
  const addFilesRef = useRef(addFiles);
  addFilesRef.current = addFiles;
  const readDraftRef = useRef(readDraft);
  readDraftRef.current = readDraft;
  const saveRef = useRef(save);
  saveRef.current = save;
  const registerThreadComposerBridge = artifactWorkspace?.registerThreadComposerBridge;
  const registerSupplementalArtifacts = artifactWorkspace?.registerSupplementalArtifacts;

  useEffect(() => {
    if (!registerThreadComposerBridge) return;
    registerThreadComposerBridge({
      conversationId: conversation.id,
      canWrite,
      setArtifactQuote(quote) {
        if (!canWrite) return;
        // Structured banner above the thread composer; preserves draft, mentions, replyTo, and attachments non-destructively.
        saveRef.current({ artifactQuote: quote });
        window.requestAnimationFrame(() => inputRef.current?.focus());
      },
      appendQuote(quoteText: string) {
        if (!canWrite || !quoteText) return;
        const current = readDraftRef.current();
        const existing = current.draft ?? "";
        const separator = existing.length === 0 ? "" : /\s$/.test(existing) ? "" : "\n";
        const nextDraft = `${existing}${separator}${quoteText}`;
        saveRef.current({ draft: nextDraft });
        window.requestAnimationFrame(() => {
          inputRef.current?.focusEnd();
        });
      },
      attachFiles(files: File[]) {
        if (!canWrite || !files.length) return;
        addFilesRef.current(files);
      },
    });
    return () => registerThreadComposerBridge(null);
  }, [registerThreadComposerBridge, conversation.id, canWrite, inputRef]);

  const threadArtifacts = useMemo(() => {
    if (!registerSupplementalArtifacts || !data) return [];
    const timeline: TimelineItem[] = [
      { type: "message", message: data.root },
      ...data.items.map((item) => ({ type: "message" as const, message: item.message })),
    ];
    return extractConversationArtifacts(timeline, {
      conversationId: conversation.id,
      isDesktop: isDesktopClient(),
      localAgentIds: new Set(desktopLocalAgents.keys()),
    });
  }, [registerSupplementalArtifacts, data, conversation.id, desktopLocalAgents]);

  useEffect(() => {
    if (!registerSupplementalArtifacts) return;
    registerSupplementalArtifacts(threadArtifacts);
    return () => registerSupplementalArtifacts([]);
  }, [registerSupplementalArtifacts, threadArtifacts]);

  function removePending(url: string) {
    setError("");
    const current = readDraft();
    save({ pending: current.pending.filter((att) => att.url !== url) });
  }

  function removeUpload(item: ComposerUpload) {
    sharedAttachmentUploadScheduler.cancel(item.id);
    setError("");
    const current = readDraft();
    const nextUploads = (current.uploads ?? []).filter((file) => file.id !== item.id);
    const nextPending = item.attachment
      ? current.pending.filter((att) => att.url !== item.attachment!.url)
      : current.pending;
    save({ uploads: nextUploads, pending: nextPending });
  }

  function appendReply(created: Message) {
    forceFollowTail();
    updateLatest((page) => ({
      ...page,
      following: true,
      items: page.items.some((item) => item.message.id === created.id) ? page.items : [...page.items, { message: created }],
    }));
    onSent(created);
  }
  async function sendCard(input: InteractionReplyInput, idempotencyKey: string) {
    const created = await createMessage({
      conversationId: conversation.id,
      threadRootMessageId: rootId,
      content: "",
      interactionReply: input,
      idempotencyKey,
    });
    appendReply(created);
    return created;
  }
  const submissions = new Map(
    data?.items
      .map((item) => item.message)
      .filter((m) => m.sender_user_id === selfUserId && m.interaction_reply)
      .map((m) => [m.interaction_reply!.source_message_id, m.id]),
  );

  function send(onlyText = false) {
    if (!canWrite) return;
    const submitted = readDraft();
    const files = submitted.uploads ?? [];
    if (files.some((file) => file.status === "queued" || file.status === "uploading" || (!onlyText && file.status === "failed"))) {
      return;
    }
    const trimmed = trimDraftWithEntities(submitted.draft, submitted.draftMentions, submitted.draftTaskLinks ?? [], submitted.draftEmojis ?? []);
    let text = reconstructWireContent(trimmed.draft, trimmed.mentions, trimmed.taskLinks, trimmed.emojis);
    const submittedAttachments = onlyText ? [] : submitted.pending;
    if (!text && !submittedAttachments.length) return;
    let effectiveReplyTo = submitted.replyTo;
    if (submitted.artifactQuote) {
      const aq = submitted.artifactQuote;
      const zh = i18n.language.startsWith("zh");
      const sameConversation = !aq.sourceConversationId || aq.sourceConversationId === conversation.id;
      const inCurrentThread = Boolean(aq.messageId && (aq.messageId === rootId || threadMessagesById.has(aq.messageId)));
      if (!effectiveReplyTo && sameConversation && inCurrentThread && aq.messageId) {
        const hostMsg = threadMessagesById.get(aq.messageId);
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
              .map((line) => `> ${line}`)
              .join("\n")}`
          : zh
            ? `关于 \`${aq.label}\``
            : `Regarding \`${aq.label}\``;
        text = text ? `${prefix}\n\n${text}` : prefix;
      }
    }
    setError("");
    forceFollowTail();
    const submittedUrls = new Set(submittedAttachments.map((item) => item.url));
    enqueueOptimisticSend({
      userId: optimisticOwner,
      conversationId: conversation.id,
      threadRootMessageId: rootId,
      isDirectChat: conversation.type === "direct",
      text,
      displayDraft: trimmed.draft,
      draftMentions: trimmed.mentions,
      draftTaskLinks: trimmed.taskLinks,
      draftEmojis: trimmed.emojis,
      attachments: submittedAttachments,
      replyTo: effectiveReplyTo,
      draftSnapshot: submitted,
    });
    // Preserve unsubmitted failed uploads when explicitly sending text only (web-chat-ux.md).
    writeComposerSnapshot(
      store,
      draftKey,
      {
        ...submitted,
        replyTo: undefined,
        artifactQuote: undefined,
        draft: "",
        draftMentions: [],
        draftTaskLinks: [],
        draftEmojis: [],
        slashDismissed: false,
        revision: randomUuid(),
        pending: submitted.pending.filter((item) => !submittedUrls.has(item.url)),
        uploads: submitted.uploads?.filter((item) => !item.attachment || !submittedUrls.has(item.attachment.url)),
      },
      conversation.id,
    );
  }

  function sendSticker(sticker: MessageSticker) {
    if (!canWrite) return;
    const current = readDraft();
    setError("");
    forceFollowTail();
    enqueueOptimisticSend({
      userId: optimisticOwner,
      conversationId: conversation.id,
      threadRootMessageId: rootId,
      isDirectChat: conversation.type === "direct",
      text: "",
      sticker,
      displayDraft: "",
      draftMentions: [],
      draftTaskLinks: [],
      draftEmojis: [],
      attachments: [],
      replyTo: current.replyTo,
      draftSnapshot: {
        ...current,
        draft: "",
        draftMentions: [],
        draftTaskLinks: [],
        draftEmojis: [],
        artifactQuote: undefined,
        pending: [],
        uploads: [],
      },
    });
    if (current.replyTo) {
      save({ replyTo: undefined });
    }
  }

  const writeSnapshotFull = useCallback(
    (next: ComposerSnapshot) => {
      writeComposerSnapshot(store, draftKey, next, conversation.id);
    },
    [conversation.id, draftKey, store],
  );
  const focusThreadInput = useCallback(() => {
    inputRef.current?.focus();
  }, [inputRef]);

  const { handleReedit, pendingReeditKey, confirmReedit, cancelReedit } = useOptimisticReedit({
    optimisticOwner,
    readDraft,
    writeSnapshot: writeSnapshotFull,
    focusInput: focusThreadInput,
  });

  const [optimisticMenu, setOptimisticMenu] = useState<{ key: string; anchor: { x: number; y: number } } | null>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [savingTitle, setSavingTitle] = useState(false);
  const [titleError, setTitleError] = useState("");
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setEditingTitle(false);
    setTitleDraft("");
    setSavingTitle(false);
    setTitleError("");
  }, [conversation.id, rootId]);

  const headerMentionNames = useMemo(
    () => mentionNameMap(conversation.participants),
    [conversation.participants],
  );
  const resolvedHeaderTitle = useMemo(() => {
    if (data?.title && (data.title_source === "manual" || data.title_source === "auto")) {
      return { text: data.title, isDefault: false };
    }
    if (data?.root?.thread?.title && (data.root.thread.title_source === "manual" || data.root.thread.title_source === "auto")) {
      return { text: data.root.thread.title, isDefault: false };
    }
    if (
      !data &&
      initialRootMessage?.thread?.title &&
      (initialRootMessage.thread.title_source === "manual" || initialRootMessage.thread.title_source === "auto")
    ) {
      return { text: initialRootMessage.thread.title, isDefault: false };
    }
    const uiLocale: "zh" | "en" = i18n.language.startsWith("en") ? "en" : "zh";
    const rootSource = data?.root ?? initialRootMessage ?? savedRoot;
    if (rootSource) {
      const localFallback = deriveRootFallbackTitle({
        content: "content" in rootSource ? rootSource.content : rootSource.text,
        attachments: "attachments" in rootSource ? rootSource.attachments : undefined,
        sticker: "sticker" in rootSource ? rootSource.sticker : undefined,
        interactive: "interactive" in rootSource ? rootSource.interactive : undefined,
        attachment_annotation: "attachment_annotation" in rootSource ? rootSource.attachment_annotation : undefined,
        attachment_annotations: "attachment_annotations" in rootSource ? rootSource.attachment_annotations : undefined,
        mentionNames: headerMentionNames,
        locale: uiLocale,
      });
      if (localFallback) return { text: localFallback, isDefault: false };
    }
    if (data?.title) return { text: data.title, isDefault: false };
    return { text: t("chat.messagePane.threadTitle"), isDefault: true };
  }, [data, headerMentionNames, i18n.language, initialRootMessage, savedRoot, t]);

  const scrollToThreadStart = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    if (typeof el.scrollTo === "function") {
      el.scrollTo({ top: 0, behavior: "smooth" });
    } else {
      el.scrollTop = 0;
    }
  }, [scrollerRef]);

  const startEditTitle = useCallback(() => {
    setTitleError("");
    setTitleDraft(resolvedHeaderTitle.isDefault ? "" : resolvedHeaderTitle.text);
    setEditingTitle(true);
    requestAnimationFrame(() => {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    });
  }, [resolvedHeaderTitle]);

  const cancelEditTitle = useCallback(() => {
    setEditingTitle(false);
    setTitleError("");
  }, []);

  const saveEditedTitle = useCallback(async () => {
    if (savingTitle) return;
    const valid = validateManualThreadTitle(titleDraft);
    if (!valid) {
      setTitleError(t("chat.messagePane.threadRenameInvalid"));
      return;
    }
    setSavingTitle(true);
    setTitleError("");
    try {
      const op = chatRelayHttp.updateThreadTitle.request({ params, body: { title: valid } });
      const result = op.decode(await authFetchJson(op.path, op.init, "updateThreadTitle"));
      updateLatest((page) => ({
        ...page,
        title: result.title,
        title_source: result.title_source,
        ...(page.root.thread
          ? { root: { ...page.root, thread: { ...page.root.thread, title: result.title, title_source: result.title_source } } }
          : {}),
      }));
      setEditingTitle(false);
    } catch {
      setTitleError(t("chat.messagePane.threadRenameError"));
    } finally {
      setSavingTitle(false);
    }
  }, [params, savingTitle, t, titleDraft, updateLatest]);

  async function toggleFollow() {
    if (!data || updatingFollow) return;
    setUpdatingFollow(true);
    setError("");
    try {
      const following = !data.following;
      const op = chatRelayHttp.follow.request({ params, body: { following } });
      const result = op.decode(await authFetchJson(op.path, op.init, "followThread"));
      updateLatest((page) => ({ ...page, following: result.following }));
      void queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
    } catch {
      setError(t("chat.messagePane.threadFollowError"));
    } finally {
      setUpdatingFollow(false);
    }
  }

  const threadMessages = useMemo(
    () => (data ? [data.root, ...data.items.map((item) => item.message)] : []),
    [data],
  );
  useVisibleReadReceipts({
    containerRef: scrollerRef,
    messages: threadMessages,
    enabled: !isOffline && !denied && conversation.is_member !== false && conversation.is_observer !== true,
    occluded: Boolean(slot3Superseded)
      || Boolean(artifactWorkspace?.isExpanded)
      || Boolean(isMobile && artifactWorkspace?.isOpen)
      || Boolean(!isMobile && workspaceLayout?.isDesktopFourPane && !workspaceLayout.solved.visible.thread),
  });
  const availableMessageIds = useMemo(
    () => new Set(threadMessages.map((m) => m.id)),
    [threadMessages],
  );
  const replacedIds = useMemo(
    () => buildReplacedInteractiveIds(threadMessages),
    [threadMessages],
  );

  const replyToThreadMessage = useCallback(
    (message: Message, quotedText?: string) => {
      if (!canWrite || !canReplyMessage(message)) return;
      const trimmedQuote = quotedText ? normalizeSelectedQuoteText(quotedText) : undefined;
      const fallbackContent = message.content || summarizeBatchAnnotations(message.attachment_annotations, 240);
      save({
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
      requestAnimationFrame(() => inputRef.current?.focus());
    },
    [canWrite, inputRef, save],
  );

  const threadMessagesById = useMemo(() => {
    const map = new Map<string, Message>();
    if (data?.root) map.set(data.root.id, data.root);
    for (const item of data?.items ?? []) {
      map.set(item.message.id, item.message);
    }
    return map;
  }, [data]);

  function bubble(message: Message, grouped = false) {
    const renderKey = visualMessageKey(optimisticOwner, message);
    if (isSystemMessage(message)) {
      return (
        <div
          key={renderKey}
          id={`thread-message-${message.id}`}
          data-message-id={message.id}
          tabIndex={-1}
          className={`chat-bubble-system${highlight === message.id ? " im-work-message-target" : ""}`}
        >
          {renderSystemNotice ? renderSystemNotice(message) : message.content}
        </div>
      );
    }
    const zh = i18n.language.startsWith("zh");
    const ann = message.attachment_annotation;
    const annAnchor = ann?.anchor;
    const annQuote = annAnchor ? anchorQuoteText(annAnchor) : undefined;
    const annBatch = message.attachment_annotations;

    const openAnnotationRef = (ref: {
      attachment_message_id: string;
      attachment_url: string;
      file_name: string;
      content_type?: string | null;
      anchor: NonNullable<typeof annAnchor>;
    }) => {
      artifactWorkspace?.openAttachmentAtAnchor(
        {
          kind: "im_attachment",
          href: ref.attachment_url,
          fileName: ref.file_name,
          contentType: ref.content_type ?? null,
          conversationId: conversation.id,
          messageId: ref.attachment_message_id,
        },
        ref.anchor,
      );
    };

    const annotationBadge = annBatch && annBatch.length > 0 ? (
      <div
        className="chat-thread-annotation-batch"
        data-testid={`thread-annotation-batch-${message.id}`}
        data-quote-reply-preview="true"
      >
        {annBatch.map((entry, idx) => {
          const entryAnchor = entry.anchor;
          const entryQuote = entryAnchor ? anchorQuoteText(entryAnchor) : undefined;
          return (
            <div key={`${message.id}-${idx}`} className="chat-thread-annotation-batch-item">
              {entryAnchor && (
                <button
                  type="button"
                  className="chat-thread-annotation-chip"
                  data-testid={`thread-annotation-badge-${message.id}-${idx}`}
                  onClick={() => openAnnotationRef({ ...entry, anchor: entryAnchor })}
                >
                  <FileText size={11} strokeWidth={2} aria-hidden="true" />
                  <span>
                    re: {entry.file_name} · {formatAnchorBadgeLabel(entryAnchor, zh)}
                  </span>
                </button>
              )}
              {entryQuote && (
                <div className="chat-thread-annotation-quote">“{entryQuote.slice(0, 120)}”</div>
              )}
              <div className="chat-thread-annotation-batch-comment">{entry.comment}</div>
            </div>
          );
        })}
      </div>
    ) : ann && annAnchor ? (
      <div className="chat-thread-annotation-single" data-quote-reply-preview="true">
        <button
          type="button"
          className="chat-thread-annotation-chip"
          data-testid={`thread-annotation-badge-${message.id}`}
          onClick={() => openAnnotationRef({ ...ann, anchor: annAnchor })}
        >
          <FileText size={11} strokeWidth={2} aria-hidden="true" />
          <span>
            re: {ann.file_name} · {formatAnchorBadgeLabel(annAnchor, zh)}
          </span>
        </button>
        {annQuote && (
          <div className="chat-thread-annotation-quote">“{annQuote.slice(0, 120)}”</div>
        )}
      </div>
    ) : null;

    const quote = message.reply_to ? (
      <button
        type="button"
        className="chat-message-quote"
        data-quote-reply-preview="true"
        onClick={() => {
          const id = message.reply_to!.message_id;
          if (!locate(id)) {
            resetLocatedTarget();
            setQuoteTarget({ id, route: targetId });
          }
        }}
      >
        <strong>{message.reply_to.sender.display_name ?? message.reply_to.sender.id}</strong>
        <span>{renderQuote(message.reply_to)}</span>
      </button>
    ) : null;

    return (
      <ThreadMessageRow
        key={renderKey}
        conversationId={conversation.id}
        message={message}
        selfUserId={selfUserId}
        canWrite={canWrite}
        highlighted={highlight === message.id}
        grouped={grouped}
        workHref={workHrefFor?.(message)}
        avatar={renderAvatar(message)}
        receipt={renderReceipt?.(message)}
        quote={quote}
        annotationBadge={annotationBadge}
        availableMessageIds={availableMessageIds}
        replacedIds={replacedIds}
        onReply={canWrite ? () => replyToThreadMessage(message) : undefined}
        onCopyRequest={onCopyRequest}
        onCopyPlainText={onCopyPlainText}
        onCopyLink={onCopyLink}
        onForward={onForward}
        onQuickMention={quickMentionFor?.(message)}
        onMenuRequest={
          onMenuRequest
            ? (payload) =>
                onMenuRequest({
                  ...payload,
                  message,
                  onReply: canWrite && canReplyMessage(message) ? replyToThreadMessage : undefined,
                })
            : undefined
        }
        renderBody={(context) => renderBody(message, sendCard, submissions.get(message.id), locate, context)}
      />
    );
  }

  const selfParticipant = conversation.participants.find(
    (p) => p.type === "user" && (p.user_id === selfUserId || p.id === selfUserId),
  );
  const renderOptimisticRow = (item: (typeof tailOptimistic)[number]) => {
    const projected = optimisticItemToMessage(item, selfParticipant);
    return (
      <OptimisticMessageRow
        key={item.key}
        variant="thread"
        item={item}
        projected={projected}
        avatar={renderAvatar(projected)}
        quote={
          projected.reply_to ? (
            <button
              type="button"
              className="chat-message-quote"
              data-quote-reply-preview="true"
              onClick={() => {
                const id = projected.reply_to!.message_id;
                if (!locate(id)) {
                  resetLocatedTarget();
                  setQuoteTarget({ id, route: targetId });
                }
              }}
            >
              <strong>{projected.reply_to.sender.display_name ?? projected.reply_to.sender.id}</strong>
              <span>{renderQuote(projected.reply_to)}</span>
            </button>
          ) : undefined
        }
        body={renderBody(projected, sendCard, undefined, locate, {
          availableMessageIds,
          replacedIds,
          onCopyCode: onCopyRequest
            ? (codeEl) => onCopyRequest({ conversationId: conversation.id, messageId: item.key, codeElement: codeEl })
            : undefined,
        })}
        onRetry={() => retryOptimisticSend(optimisticOwner, item.key)}
        onReedit={() => handleReedit(item.key)}
        onOpenFailedMenu={(anchorPos) => setOptimisticMenu({ key: item.key, anchor: anchorPos })}
      />
    );
  };
  const actors = data
    ? [data.root, ...data.items.map((item) => item.message)].map((message) => ({
        ...message.sender,
        user_id: message.sender_user_id,
      }))
    : [];

  const desktopFourPane = Boolean(workspaceLayout?.isDesktopFourPane && !isMobile);
  const isThreadFocused = Boolean(
    desktopFourPane &&
    (workspaceLayout?.focusMode === "thread-focus" || workspaceLayout?.focusMode === "thread-side"),
  );
  const mainHidden = Boolean(desktopFourPane && workspaceLayout && !workspaceLayout.solved.visible.main);

  return (
    <AvatarIdentities actors={actors}>
      <MarkdownSurfaceContext.Provider value="thread">
      <AttachmentDropzone
        as="aside"
        className="chat-thread-column"
        ariaLabel={t("chat.messagePane.threadTitle")}
        scopeKey={draftKey}
        onAdd={addFiles}
        disabled={!canWrite || !composerVisible}
        overlayLabel={i18n.language.startsWith("zh") ? "松开以上传文件到当前话题" : "Drop files to upload to this thread"}
      >
        <div
          className="chat-thread-focus-scope"
          style={{ display: "contents" }}
          onPointerDownCapture={() => workspaceLayout?.setActiveDiscussion("thread")}
          onFocusCapture={() => workspaceLayout?.setActiveDiscussion("thread")}
        >
        <header className="chat-pane-header">
          {isMobile && (
            <button type="button" className="chat-pane-back" onClick={handleCloseThread} aria-label={t("common.back", "Back")}>
              <ArrowLeft size={20} />
            </button>
          )}
          <div className="chat-pane-header-body">
            {editingTitle ? (
              <div className="chat-thread-title-editor" data-testid="thread-title-editor">
                <input
                  ref={titleInputRef}
                  type="text"
                  className="chat-thread-title-input"
                  data-testid="thread-title-input"
                  value={titleDraft}
                  maxLength={60}
                  disabled={savingTitle}
                  placeholder={t("chat.messagePane.threadRenamePlaceholder")}
                  aria-label={t("chat.messagePane.threadRename")}
                  onChange={(event) => {
                    setTitleDraft(event.target.value);
                    if (titleError) setTitleError("");
                  }}
                  onKeyDown={(event) => {
                    if (isImeComposing(event)) return;
                    if (event.key === "Escape") {
                      event.preventDefault();
                      event.stopPropagation();
                      cancelEditTitle();
                    } else if (event.key === "Enter") {
                      event.preventDefault();
                      event.stopPropagation();
                      void saveEditedTitle();
                    }
                  }}
                />
                <button
                  type="button"
                  className="chat-thread-title-editor-btn is-save"
                  data-testid="thread-title-save-btn"
                  aria-label={t("chat.messagePane.threadRenameSave")}
                  title={t("chat.messagePane.threadRenameSave")}
                  disabled={savingTitle}
                  onClick={() => void saveEditedTitle()}
                >
                  <Check size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="chat-thread-title-editor-btn"
                  data-testid="thread-title-cancel-btn"
                  aria-label={t("chat.messagePane.threadRenameCancel")}
                  title={t("chat.messagePane.threadRenameCancel")}
                  disabled={savingTitle}
                  onClick={cancelEditTitle}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            ) : (
              <div className={mainHidden ? "chat-thread-breadcrumb" : "chat-thread-title-row"}>
                {mainHidden && (
                  <>
                    <button
                      type="button"
                      className="chat-thread-breadcrumb-parent"
                      data-testid="thread-breadcrumb-parent"
                      onClick={() => workspaceLayout?.returnFromThreadBreadcrumb()}
                      title={
                        isThreadFocused
                          ? t("chat.workspaceLayout.restoreSplitShortcut")
                          : t("chat.workspaceLayout.backToMainChat")
                      }
                    >
                      {conversation.title}
                    </button>
                    <span className="chat-thread-breadcrumb-sep" aria-hidden="true">›</span>
                  </>
                )}
                <button
                  type="button"
                  className="chat-pane-title chat-thread-title-btn"
                  data-testid="thread-header-title"
                  onClick={scrollToThreadStart}
                  title={`${resolvedHeaderTitle.text} — ${t("chat.messagePane.threadScrollToStart")}`}
                >
                  <PanelRight size={14} className="shrink-0" aria-hidden="true" />
                  <span className="chat-thread-title-text">{resolvedHeaderTitle.text}</span>
                </button>
                {canWrite && !isOffline && Boolean(data) && (
                  <button
                    type="button"
                    className="chat-thread-title-edit-btn"
                    data-testid="thread-title-edit-btn"
                    aria-label={t("chat.messagePane.threadRename")}
                    title={t("chat.messagePane.threadRename")}
                    onClick={startEditTitle}
                  >
                    <Pencil size={13} aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
            {isMobile && <span className="chat-thread-source">{conversation.title}</span>}
          </div>
          {isGroup && canWrite && data && (
            <button
              type="button"
              className="chat-thread-follow"
              aria-label={t("chat.messagePane.follow")}
              title={t(data.following ? "chat.messagePane.unfollowThread" : "chat.messagePane.follow")}
              disabled={updatingFollow}
              aria-pressed={data.following}
              onClick={() => void toggleFollow()}
            >
              {data.following ? <BellRing size={17} /> : <Bell size={17} />}
            </button>
          )}
          {mainHidden && artifactWorkspace && (
            <button
              type="button"
              className={`chat-thread-action-btn${artifactWorkspace.isOpen ? " is-active" : ""}`}
              data-testid="thread-header-artifacts-toggle"
              aria-pressed={artifactWorkspace.isOpen}
              aria-label={t(artifactWorkspace.isOpen ? "chat.workspaceLayout.closeSidebar" : "chat.workspaceLayout.openSidebar")}
              title={t(artifactWorkspace.isOpen ? "chat.workspaceLayout.closeSidebar" : "chat.workspaceLayout.openSidebar")}
              onClick={() => artifactWorkspace.togglePanel()}
            >
              <PanelRight size={16} strokeWidth={1.85} aria-hidden="true" />
              {workspaceLayout?.hasHiddenLiveSideTabs && (
                <span className="chat-header-alive-dot" data-testid="thread-header-artifacts-alive-dot" aria-hidden="true" />
              )}
            </button>
          )}
          {desktopFourPane && (
            <button
              type="button"
              className={`chat-thread-action-btn${isThreadFocused ? " is-active" : ""}`}
              data-testid="thread-expand-btn"
              aria-pressed={isThreadFocused}
              aria-label={t(isThreadFocused ? "chat.workspaceLayout.restoreSplit" : "chat.workspaceLayout.expandThread")}
              title={
                isThreadFocused
                  ? t("chat.workspaceLayout.restoreSplitShortcut")
                  : t("chat.workspaceLayout.expandThreadShortcut", {
                      shortcut: formatWorkspaceShiftShortcut("E"),
                    })
              }
              onClick={() => workspaceLayout?.toggleThreadFocus()}
            >
              {isThreadFocused ? <Minimize2 size={15} strokeWidth={1.9} aria-hidden="true" /> : <Maximize2 size={15} strokeWidth={1.9} aria-hidden="true" />}
            </button>
          )}
          {!isMobile && (
            <button type="button" className="chat-pane-back" onClick={handleCloseThread} aria-label={t("common.close", "Close")}>
              <X size={18} />
            </button>
          )}
        </header>
        {titleError && (
          <p className="chat-thread-title-error" role="alert" data-testid="thread-title-error">
            {titleError}
          </p>
        )}
        <div className="chat-pane-messages-stage">
        <div ref={scrollerRef} className="chat-pane-messages" onScroll={trackScroll}>
          <ChatImageStreamProvider
            conversationId={conversation.id}
            sourceKind="thread"
            threadRootMessageId={rootId}
            messages={threadMessages}
          >
          <div ref={listRef} className="chat-pane-message-list">
            {data && (
              <>
                {bubble(data.root)}
                {(() => {
                  const replyCount =
                    data.root.thread?.reply_count ?? data.items.filter((item) => !item.message.system_notice).length;
                  return (
                    <div className="chat-thread-replies" role="separator">
                      {t("chat.messagePane.threadCount", { n: replyCount, count: replyCount })}
                    </div>
                  );
                })()}
                {nextCursor && !olderError && (
                  <button
                    type="button"
                    className="tasks-button"
                    disabled={fetchingOlder || (!cursors.length && latest.isFetching)}
                    onClick={loadOlder}
                  >
                    {t(pausedOlder ? "chat.messagePane.savedMiss" : fetchingOlder ? "common.loading" : "chat.messagePane.olderReplies")}
                  </button>
                )}
              </>
            )}
            {savedRoot && <ReadTextMessage thread conversationId={conversation.id} message={savedRoot} selfUserId={selfUserId} />}
            {!data && showHistory && !replies.length && (needsConnection ? (
              <p role="status">{t("chat.messagePane.savedMiss")}</p>
            ) : (
              remoteEnabled && !latest.isError && <p role="status">{t("common.loading")}</p>
            ))}
            {replies.map((item, index) => {
              if (item.type === "agent_config_changed") return null;
              const divider = replyTimeDividers.get(item.message.id);
              const prevItem = index > 0 ? replies[index - 1] : undefined;
              const prevGroupable: GroupableMessage | null =
                prevItem && prevItem.type !== "agent_config_changed"
                  ? prevItem.type === "text"
                    ? { kind: "history", message: prevItem.message }
                    : { kind: "live", message: prevItem.message }
                  : null;
              const currGroupable: GroupableMessage =
                item.type === "text"
                  ? { kind: "history", message: item.message }
                  : { kind: "live", message: item.message };
              const grouped = shouldGroupWithPreviousMessage(
                prevGroupable,
                currGroupable,
                Boolean(divider) || entryFirstUnreadId === item.message.id,
              );
              return (
                <React.Fragment key={visualMessageKey(optimisticOwner, item.message)}>
                  {divider && (
                    <time dateTime={item.message.created_at} data-testid="thread-time-divider"
                      className="block my-3 text-center text-xs text-[var(--im-text-muted)]">
                      {divider}
                    </time>
                  )}
                  {entryFirstUnreadId === item.message.id && (
                    <UnreadBoundaryDivider
                      id="thread-unread-divider"
                      testId="thread-unread-divider"
                      label={t("chat.messagePane.unreadDivider")}
                    />
                  )}
                  {item.type === "text"
                    ? <ReadTextMessage thread grouped={grouped} conversationId={conversation.id} message={item.message} selfUserId={selfUserId} />
                    : bubble(item.message, grouped)}
                </React.Fragment>
              );
            })}
            {!denied && tailOptimistic.map(renderOptimisticRow)}
            {(denied || (pendingTarget && data && !nextCursor && !olderError && !latest.isFetching &&
                data.root.id !== pendingTarget && !data.items.some(item => item.message.id === pendingTarget))) && (
              <p role="status">{t("agents.work.聊天已打开，但原消息已不可定位")}</p>
            )}
            {!denied && (latest.isError || olderError) && (
              <button className="tasks-button" onClick={() => void (rejectedPage ?? olderError ?? latest).refetch()}>
                {t("chat.messagePane.threadRetry")}
              </button>
            )}
          </div>
          </ChatImageStreamProvider>
        </div>
        {showScrollBottomPill && (
          <ScrollToBottomPill
            count={pillCount}
            zh={i18n.language.startsWith("zh")}
            testId="thread-scroll-to-bottom-pill"
            onClick={scrollToLatestBottom}
          />
        )}
        </div>
        {error && (
          <p role="alert" className="tasks-notice">
            {error}
          </p>
        )}
        {!canWrite && Boolean(data) && !denied && readOnlyNotice}
        <MessageSelectionShortcut
          surface="thread"
          containerRef={scrollerRef}
          messagesById={threadMessagesById}
          canQuote={canWrite}
          onQuote={replyToThreadMessage}
          onCopy={(text) => {
            if (onCopyPlainText) {
              onCopyPlainText(text);
            } else {
              void copyText(text);
            }
          }}
        />
        {composerVisible && (
          <ChatComposer
            draftScopeKey={draftKey}
            userId={selfUserId}
            isGroup={isGroup}
            isMobile={isMobile}
            visible={composerVisible}
            placeholder={t("chat.messagePane.threadPlaceholder")}
            title={isMobile ? undefined : t(isGroup ? "chat.messagePane.helpDesktopGroup" : "chat.messagePane.helpDesktop")}
            inputAriaLabel={t("chat.messagePane.threadTitle")}
            cancelReplyLabel={t("common.cancel")}
            sendAriaLabel={t("chat.messagePane.send", "Send")}
            inputRef={inputRef}
            draft={draft}
            draftMentions={mentions}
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
            renderReplyPreview={renderQuote}
            onDraftPatch={save}
            onAddFiles={addFiles}
            onRemovePending={removePending}
            onRemoveUpload={removeUpload}
            onRetryUpload={retryUpload}
            onSubmit={send}
            onSendSticker={sendSticker}
            onPickerOpenChange={onPickerOpenChange}
          />
        )}
        {optimisticMenu &&
          (() => {
            const menuItem = tailOptimistic.find((candidate) => candidate.key === optimisticMenu.key);
            if (!menuItem) return null;
            return (
              <OptimisticFailedContextMenu
                item={menuItem}
                anchor={optimisticMenu.anchor}
                onRetry={() => retryOptimisticSend(optimisticOwner, menuItem.key)}
                onReedit={() => handleReedit(menuItem.key)}
                onCancelSend={() => deleteOptimisticSend(optimisticOwner, menuItem.key)}
                onClose={() => setOptimisticMenu(null)}
              />
            );
          })()}
        <ReeditConflictDialog open={pendingReeditKey !== null} onCancel={cancelReedit} onConfirm={confirmReedit} />
        </div>
      </AttachmentDropzone>
      </MarkdownSurfaceContext.Provider>
    </AvatarIdentities>
  );
}
