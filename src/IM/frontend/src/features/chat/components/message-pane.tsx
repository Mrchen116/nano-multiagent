import {
  formatStickerPreview,
  localizeInlineEmojiPreview,
  type MessageSticker,
} from "@nano/product-contracts/default-emojis";
import { ContextMenu } from "./context-menu";
import { desktopWindowEvents } from '@nano/product-contracts/window-bridge';
import { randomUuid } from "../../../random-uuid";
import { formatHM } from "../message-time";
import { readingTimeline } from "../reading-timeline";
import { MessageFrame, ReadTextMessage } from "./message-frame";
import { shouldGroupWithPreviousMessage, type GroupableMessage } from "./message-grouping";
import { useDesktopReadingAnchor, restoreDesktopReadingAnchor, useDesktopHistory } from "../desktop-history-view";
import { ThreadColumn } from "./thread-column";
import { AttachmentDropzone } from "../attachments/attachment-dropzone";
import { DesktopMailLink } from "./desktop-mail-link";
import { ChatComposer } from "./chat-composer";
import { CrewdenStickerArt } from "../emoji/emoji-art";
import {
  renderInlineEmojiTextSlice,
  shouldEnlargeInlineEmojis,
  StickerMessageBody,
} from "../emoji/inline-emoji-text";
import { canReplyMessage, canShareMessage, isSystemMessage, MessageActionList, useMessageActionTriggers, type MessageMenuRequestPayload } from "./message-actions";
import {
  ForwardMessageModal,
  formatBatchAnnotationsCopyText,
  summarizeBatchAnnotations,
} from "./forward-message-modal";
import { MessageReferenceCards } from "./message-reference-cards";
import {
  buildCanonicalMessageUrl,
  extractMessageReferences,
  splitFoldedMessageContent,
} from "../message-references";
import { buildReplacedInteractiveIds, MessageDeliveryStatus, MessageUpdateWaitNotice, timelineTimeDividers } from "./message-status-meta";
import { ThreadUnreadJumpPill, type UnreadThreadJumpOutcome } from "./thread-unread-jump-pill";
import { CooperationGuide, type CooperationGuideAgent } from "./cooperation-guide";
import {
  AvatarTriggerButton,
  IdentityCardPopover,
  isExternalUnmappedActor,
  resolveIdentitySubject,
  type IdentityCardAnchor,
} from "./identity-card-popover";
import * as Dialog from "@radix-ui/react-dialog";
import { ArrowDown, Check, CheckCheck, Files, ListTodo, PanelRight } from "lucide-react";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Link } from "react-router-dom";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";

import { getDesktopImOrigin, isDesktopClient } from "../../../desktop/desktop-context";
import { WorkspaceAgentContext } from "../../../desktop/use-desktop-local-agents";
import { DesktopWorkspaceFileLink } from "../../../desktop/workspace-path-actions";
import { useTranslation } from "../../../i18n";
import { copyText } from "../../../clipboard";
import { splitStreamingMarkdownBlocks } from "./streaming-markdown-blocks";
import {
  getPublicImBaseUrl,
  remarkStripBareUrlTrailingPunctuation,
  resolveInAppImRoute,
  splitBareUrls,
} from "../../navigation/in-app-im-link";
import { TaskGraphLink } from "../../tasks/task-graph-link";
import { EventSourceProposalCard } from "./event-source-proposal-card";
import { CredentialRequestCard } from "./credential-request-card";
import { MessageTaskCards } from "./message-task-cards";
import {
  classifyChatLink,
  extractCodeText,
  isLabelJustUrl,
  serializeMessageBody,
} from "./message-content-policy";
import { useOptionalArtifactWorkspace } from "../artifacts/artifact-context";
import { snippetFileName } from "../artifacts/artifact-types";
import { AttachmentLink } from "../attachments/attachment-link";
import { protectedResourceUrl } from "./message-image";
import { useUploadRetryClock } from "../attachments/composer-attachment-card";
import { isVideoAttachment } from "@nano/product-contracts/im-media-http";
import { AttachmentChip, isRasterImageMime } from "../attachments/attachment-chip";
import { AttachmentUploadError, uploadOneAttachment } from "../attachments/use-attachment-upload";
import {
  classifyConversationKind,
  type Actor,
  type Attachment,
  type Conversation,
  type MentionCandidate,
  type Message,
  type ReplyReference,
  type TimelineItem
} from "../chat-types";
import { Avatar, AvatarIdentities, ConversationAvatar, actorAvatarId, actorsEqual, agentAvatarDot, directAvatarId, pairAvatarIds } from "./avatar";
import { AgentProcessingFailedNotice } from "./agent-health-ui";
import { useMentionDirectory } from "./mention-directory";
import { reconstructWireContent, parseMentions, mentionPlainText, plainPreviewText, mentionNameMap, mentionDisplayName, resolveMentionSpans, trimDraftWithEntities } from "./mention-parser";
import { resolveTaskLinkSpans } from "./composer-task-links";
import { DirectConversationMenu } from "./direct-conversation-menu";
import { NodeChip } from "./node-chip";
import { nodeUpdateLabel } from "../../settings/nodes/node-update-panel";
import type { NodeUpdateView } from '../../settings/im-settings-api';
import { PermissionCard } from "./permission-card";
import type {
  SlashCommandCandidate,
  SlashSkillCandidate,
} from "./slash-candidates";
import { TokenChip } from "./token-chip";
import { AvailableMessageIdsContext, type AvailableMessageIdsStore, ToolCallsPanel } from "./tool-calls-panel";
import { remarkMention } from "./remark-mention";
import { formatSystemNotice } from "../system-notice";
import type { Contact } from "../contacts-api";
import { MessageImage, messageImageUrlTransform } from "./message-image";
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

import { lazyWithChunkRecovery } from "../../../app/lazy-chunk-recovery";

const InteractiveCard = lazyWithChunkRecovery(() => import("../interactive/interactive-card").then(module => ({default: module.InteractiveCard})));
import type { InteractionReplyInput } from "../interactive/types";

export type { ComposerSnapshot };
export { timelineTimeDividers };

/** Scan backwards without allocating a reversed copy to find the latest readable message id. */
export function findLastReadableMessageId(messages: readonly Pick<Message, "id">[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const id = messages[i]?.id;
    if (id && !id.includes(":relay:")) return id;
  }
  return undefined;
}

const EMPTY_UPLOADS: ComposerUpload[] = [];

export interface ReadingPosition {
  anchorId: string;
  offset: number;
  latestId: string;
  latestAt: number;
}

export interface MessagePaneProps {
  readingPositions?: Map<string, ReadingPosition>;
  initialHistoryStatus?: React.ReactNode;
  saved?: import("@nano/product-contracts/desktop-http").DesktopReply<"readHistoryRead"> | null;
  cooperationAgent?: CooperationGuideAgent;
  conversation: Conversation;
  historyProcess?: { accountId: string; revision: number; load: (id: string, signal: AbortSignal) => Promise<Message> };
  /** Owner-only collaboration summary, within the existing scrollable chat. */
  collaborationContent?: React.ReactNode;
  lifecycleNotice?: React.ReactNode;
  headerActions?: React.ReactNode;
  focusMessageId?: string | null;
  directReadThroughId?: string;
  initialThreadId?: string | null;
  threadMessageId?: string | null;
  threadVisitKey?: string;
  unreadThreads?: import("../chat-types").UnreadThreadSummary[];
  onJumpToUnreadThread?(rootId: string): Promise<UnreadThreadJumpOutcome>;
  onOpenThread?(id: string): void;
  onCloseLocatedThread?(): void;
  returnNavigation?: React.ReactNode;
  /** Typed timeline keeps durable non-message entries out of MessageBubble. */
  timeline?: TimelineItem[];
  /** Compatibility input for callers not yet upgraded to the typed timeline. */
  messages?: Message[];
  mentionCandidates: MentionCandidate[];
  onComposeMessage?(target: string, text: string): Promise<void>;
  onCredentialConverged?(messageId: string, updated: import("@nano/product-contracts/credential-requests").ChatCredentialRequest): void;
  draftSeed?: { id: string; conversationId?: string; text: string; focusOnly?: boolean } | null;
  contacts?: Contact[];
  teamDiscoveryEnabled?: boolean;
  onStartDirectChat?(contact: Contact): Promise<void> | void;
  /** feat-430: enabled skills for this conversation's agent(s), for the slash picker. */
  slashSkills?: SlashSkillCandidate[];
  /** feat-517: authoritative dynamic commands supplied by the active Agent runtime. */
  slashCommands?: SlashCommandCandidate[];
  nodeName?: string | null;
  nodeStatus?: "online" | "offline" | "degraded";
  headerAgentHealth?: import("../chat-types").AgentHealthSummary | null;
  headerAgentDisplayStatus?: import("../agent-presence").AgentDisplayStatus | null;
  onRetryProcessing?(noticeMessageId: string): Promise<void>;
  nodeId?: string | null;
  nodeUpdate?: NodeUpdateView;
  /** Mobile navigation and touch-sized conversation actions. */
  isMobile?: boolean;
  /** Gate remote child fetches (such as thread history) until auth and detail verification succeed. */
  remoteEnabled?: boolean;
  /** Allow Desktop read-history fallback rows inside the thread column before online replies arrive. */
  allowSavedHistory?: boolean;
  /** Explicit offline signal passed down to child surfaces so online waits do not flash offline copy. */
  isOffline?: boolean;
  onSend(text: string, attachments: Attachment[], interactionReply?: InteractionReplyInput, idempotencyKey?: string, replyToMessageId?: string, replyQuotedText?: string): void | Promise<void | Message>;
  onSendSticker?(sticker: MessageSticker, idempotencyKey?: string, replyToMessageId?: string, replyQuotedText?: string): void | Promise<void | Message>;
  /** When true, ordinary sends go directly through optimistic-send-store -> chat-api.createMessage. */
  useDirectOutbox?: boolean;
  /** Merge a previously committed send through the same message-id projection as HTTP success. */
  onRecovered?(message: Message): void;
  /** Route a local persistence failure through the existing send error owner. */
  onSendFailure?(error: unknown): void;
  onBack?(): void;
  onOpenConfig?(): void;
  onJoin?: () => Promise<void>;
  onOpenTasks?(): void;
  tasksOpen?: boolean;
  onThreadOpenChange?(open: boolean): void;
  onRename?(title: string): Promise<unknown>;
  /** Send mutation error message, shown as an in-app toast. */
  sendError?: string | null;
  /** Current logged-in user id; used to distinguish local send appends from external user messages. */
  selfUserId?: string | null;
  /** Whether this conversation currently has a send in flight. */
  isSending?: boolean;
  /** 蒸馏预填已被当前会话消费后由页面清掉，避免卸挂后再写进别的会话。 */
  onDraftSeedConsumed?: () => void;
  /** feat-445-M1: this is a direct user↔agent chat (fork is only offered here). */
  isDirectChat?: boolean;
  /** feat-445-M1: the agent's node is online (fork requires a live agent). */
  agentOnline?: boolean;
  /** feat-445-M1: fork from one completed agent reply (by message id). */
  onFork?(messageId: string): void;
  /** feat-445-M2 #7: a fork is in flight — disable fork buttons to block double-submit. */
  forkPending?: boolean;
  /** Older history page exists above the currently loaded messages. */
  hasMoreHistory?: boolean | null;
  /** Older history request is in flight. */
  isLoadingHistory?: boolean;
  /** Trigger loading the next older history page. */
  onLoadOlder?(): void;
  /** Test seam: overrides the real upload helper so vitest can stub uploads. */
  uploadAttachment?(file: File): Promise<Attachment>;
  onReadMessage?(messageId: string): void;
  configLabel?: string;
  onPreferenceChange?(patch: { is_pinned?: boolean; is_muted?: boolean }): Promise<unknown>;
  globalAgentIds?: string[];
  manageableWorkAgentIds?: string[];
  agentNodeNames?: Record<string, string>;
  /** Reports each rejected attachment to the page-level error owner. */
  /**
   * 测试 seam：注入会话草稿仓库。生产路径用模块级仓库，撑过 MessagePane
   * 和聊天页卸载；测试默认用组件内仓库，避免并行文件互相污染。
   */
  composerStore?: Map<string, ComposerSnapshot>;
  /** All known conversations available as writable Forward destinations. */
  forwardTargets?: readonly Conversation[];
  /** Optional callback to return from search-jumped historical context to the latest timeline. */
  onExitContext?(): void;
}

type ScrollMode = "following" | "browsing" | "jumping";

interface PendingProgrammaticScroll {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

interface HistoryScrollAnchor {
  messageId: string;
  scrollTop: number;
  scrollHeight: number;
  epoch: number;
}

const CHAT_NAVIGATE_MESSAGE_EVENT = "nano:chat-navigate-message";

/**
 * Notify the enclosing chat message scroller to enter browsing mode before a
 * programmatic `scrollIntoView` jump so height expansion cannot snap it back to bottom.
 */
export function notifyMessageScrollerNavigation(target: HTMLElement | null) {
  target?.dispatchEvent(new CustomEvent(CHAT_NAVIGATE_MESSAGE_EVENT, { bubbles: true }));
}

const NEAR_BOTTOM_PX = 80;
const SCROLL_TO_BOTTOM_THRESHOLD_PX = 200;
const SMOOTH_SCROLL_MAX_DISTANCE_RATIO = 1.5;
const HISTORY_LOAD_THRESHOLD_MAX_PX = 600;
const SCROLL_TO_BOTTOM_SETTLE_MS = 700;
const TOUCH_UPWARD_SLOP_PX = 2;
const OVERLAY_SCROLLBAR_HIT_PX = 12;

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
  const hasFocusedMessage = Boolean(focusMessageId);
  // A link can target the live timeline. Only a separate history window has an exit action.
  const isHistoryContext = Boolean(onExitContext);
  const renderedTimeline = useMemo(() => (timeline ?? (messagesProp ?? []).map(message => ({ type: "message" as const, message })))
    .filter(item => item.type !== "message" || !item.message.thread_root_message_id), [timeline, messagesProp]);
  const messages = useMemo(() => renderedTimeline.flatMap(item => item.type === "message" ? [item.message] : []), [renderedTimeline]);
  const canStartThread = (message: Message) => !conversation.external_source && conversation.can_write !== false && canReplyMessage(message) &&
    (message.sender.type !== "agent" || message.delivery_status === "completed");
  const rows = useMemo(() => readingTimeline(renderedTimeline, saved?.messages, null), [renderedTimeline, saved]);
  const timeDividers = useMemo(() => timelineTimeDividers(rows, i18n.language), [rows, i18n.language]);
  const rowFormattedHM = useMemo(
    () => rows.map(row => (row.type === "agent_config_changed" ? "" : formatHM(row.message.created_at))),
    [rows],
  );
  const topics = useMemo(() => new Map(saved?.topics.map(topic => [topic.root_id, topic])), [saved?.topics]);
  const missingRoots = useMemo(() => {
    if (!saved?.topics.length) return saved?.topics;
    const presentIds = new Set<string>();
    for (const row of rows) {
      if (row.type !== "agent_config_changed") presentIds.add(row.message.id);
    }
    return saved.topics.filter(topic => !presentIds.has(topic.root_id));
  }, [rows, saved?.topics]);
  const prevAnchoredIdsRef = useRef<ReadonlySet<string>>(new Set());
  const anchoredMessageIds = useMemo(() => {
    const prev = prevAnchoredIdsRef.current;
    if (prev.size === messages.length && messages.every(message => prev.has(message.id))) {
      return prev;
    }
    const next = new Set(messages.map((message) => message.id));
    prevAnchoredIdsRef.current = next;
    return next;
  }, [messages]);
  const anchoredMessageIdsRef = useRef<ReadonlySet<string>>(anchoredMessageIds);
  const anchoredMessageIdsListenersRef = useRef<Set<() => void>>(new Set());
  const anchoredMessageIdsStore = useMemo<AvailableMessageIdsStore>(() => ({
    getSnapshot: () => anchoredMessageIdsRef.current,
    subscribe: (listener) => {
      const listeners = anchoredMessageIdsListenersRef.current;
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  }), []);
  useLayoutEffect(() => {
    if (anchoredMessageIdsRef.current === anchoredMessageIds) return;
    anchoredMessageIdsRef.current = anchoredMessageIds;
    anchoredMessageIdsListenersRef.current.forEach(listener => listener());
  }, [anchoredMessageIds]);
  const {session:desktopHistory} = useDesktopHistory();
  const directory = useMentionDirectory();
  const optimisticOwner = selfUserId ?? "";
  const optimisticItems = useOptimisticSends(optimisticOwner, conversation.id);
  const confirmedMessageKeys = useMemo(() => {
    const set = new Set<string>();
    for (const m of messages) {
      set.add(m.id);
      if (m.client_idempotency_key) set.add(m.client_idempotency_key);
    }
    return set;
  }, [messages]);
  const tailOptimistic = useMemo(
    () => optimisticItems.filter(item => !confirmedMessageKeys.has(item.key)),
    [optimisticItems, confirmedMessageKeys],
  );
  const submittedMessages = useMemo(
    () =>
      new Map(
        messages
          .filter(m => (m.sender.id === selfUserId || m.sender_user_id === selfUserId) && m.interaction_reply)
          .map(m => [m.interaction_reply!.source_message_id, m.id]),
      ),
    [messages, selfUserId],
  );
  const replacedIds = useMemo(() => buildReplacedInteractiveIds(messages), [messages]);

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
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  useDesktopReadingAnchor(messagesContainerRef, conversation.id, null, !messages.length && rows.length > 0);
  const messageListRef = useRef<HTMLDivElement | null>(null);
  const historyWasLoadingRef = useRef(false);
  const scrollStateRef = useRef<{
    mode: ScrollMode;
    lastScrollTop: number;
    lastScrollHeight: number;
    lastClientHeight: number;
    pendingProgrammaticScroll: PendingProgrammaticScroll | null;
    historyAnchor: HistoryScrollAnchor | null;
    anchorEpoch: number;
    skipNextAutoScroll: boolean;
    unseenDuringJump: number;
    jumpTimer: ReturnType<typeof setTimeout> | null;
    cleanupScrollEnd: (() => void) | null;
  }>({
    mode: hasFocusedMessage ? "browsing" : "following",
    lastScrollTop: 0,
    lastScrollHeight: 0,
    lastClientHeight: 0,
    pendingProgrammaticScroll: null,
    historyAnchor: null,
    anchorEpoch: 0,
    skipNextAutoScroll: false,
    unseenDuringJump: 0,
    jumpTimer: null,
    cleanupScrollEnd: null,
  });
  const returnPosition = useRef(readingPositions?.get(conversation.id));
  const oldestRequestedForReturn = useRef<string | undefined>(undefined);
  const lastMessageIdRef = useRef<string | null>(null);
  const lastReadRef = useRef<string | null>(null);
  const forceScrollToBottomRef = useRef(false);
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

  const mainMessagesById = useMemo(() => {
    const map = new Map<string, Message>();
    for (const msg of messages) map.set(msg.id, msg);
    return map;
  }, [messages]);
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

  function messageRows(): HTMLElement[] {
    const el = messagesContainerRef.current;
    if (!el) return [];
    return Array.from(el.querySelectorAll<HTMLElement>("[data-message-id]"));
  }

  const [isScrolledUp, setIsScrolledUp] = useState(false);
  const [unseenWhileScrolledUp, setUnseenWhileScrolledUp] = useState(0);

  function recordScrollGeometry(el: HTMLElement) {
    const state = scrollStateRef.current;
    state.lastScrollTop = el.scrollTop;
    state.lastScrollHeight = el.scrollHeight;
    state.lastClientHeight = el.clientHeight;
  }

  function recordProgrammaticScroll(el: HTMLElement) {
    const state = scrollStateRef.current;
    recordScrollGeometry(el);
    state.pendingProgrammaticScroll =
      el.scrollHeight > 0 || el.clientHeight > 0
        ? {
            scrollTop: el.scrollTop,
            scrollHeight: el.scrollHeight,
            clientHeight: el.clientHeight,
          }
        : null;
  }

  function writeScrollTop(el: HTMLElement, nextTop: number) {
    const beforeTop = el.scrollTop;
    if (beforeTop !== nextTop) {
      el.scrollTop = nextTop;
      // Only arm pendingProgrammaticScroll if the clamped assignment actually moved scrollTop and will emit scroll.
      if (el.scrollTop !== beforeTop) {
        recordProgrammaticScroll(el);
      } else {
        recordScrollGeometry(el);
      }
    } else {
      recordScrollGeometry(el);
    }
  }

  function jumpInstantToBottom(el: HTMLElement) {
    const beforeTop = el.scrollTop;
    if (typeof el.scrollTo === "function") {
      el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
    // Guarantee bottom landing when a stubbed scrollTo ignores writes or content-visibility expands synchronously.
    if (el.scrollHeight - el.clientHeight - el.scrollTop > NEAR_BOTTOM_PX) {
      el.scrollTop = el.scrollHeight;
    }
    if (el.scrollTop !== beforeTop) {
      recordProgrammaticScroll(el);
    } else {
      recordScrollGeometry(el);
    }
  }

  function syncScrollUI(distanceFromBottom: number) {
    setIsScrolledUp(distanceFromBottom > SCROLL_TO_BOTTOM_THRESHOLD_PX);
    if (distanceFromBottom <= NEAR_BOTTOM_PX) {
      setUnseenWhileScrolledUp(0);
    }
  }

  function syncModeFromDom(el: HTMLElement) {
    cancelJumpTracking();
    const distanceFromBottom = el.scrollHeight - el.clientHeight - el.scrollTop;
    scrollStateRef.current.mode = distanceFromBottom <= NEAR_BOTTOM_PX ? "following" : "browsing";
    if (scrollStateRef.current.mode === "following") {
      scrollStateRef.current.unseenDuringJump = 0;
    }
    recordScrollGeometry(el);
    syncScrollUI(distanceFromBottom);
  }

  const cancelJumpTracking = useCallback(() => {
    const state = scrollStateRef.current;
    if (state.jumpTimer !== null) {
      clearTimeout(state.jumpTimer);
      state.jumpTimer = null;
    }
    if (state.cleanupScrollEnd) {
      state.cleanupScrollEnd();
      state.cleanupScrollEnd = null;
    }
  }, []);

  function invalidateHistoryAnchor() {
    const state = scrollStateRef.current;
    state.historyAnchor = null;
    state.skipNextAutoScroll = false;
    state.anchorEpoch += 1;
    returnPosition.current = undefined;
    oldestRequestedForReturn.current = undefined;
  }

  function captureHistoryAnchor() {
    const el = messagesContainerRef.current;
    const state = scrollStateRef.current;
    if (
      !el
      || state.mode === "jumping"
      || (state.mode === "following" && el.scrollHeight <= el.clientHeight)
    ) return;
    const scrollTop = el.scrollTop;
    const scrollHeight = el.scrollHeight;
    const nodes = el.querySelectorAll<HTMLElement>("[data-message-id]");
    let anchor: HTMLElement | null = nodes[0] ?? null;
    for (let i = 0; i < nodes.length; i += 1) {
      const candidate = nodes[i]!;
      if (candidate.offsetTop >= scrollTop) {
        anchor = candidate;
        break;
      }
    }
    state.historyAnchor = anchor
      ? {
        messageId: anchor.dataset.messageId ?? "",
        scrollTop,
        scrollHeight,
        epoch: state.anchorEpoch,
      }
      : null;
  }

  function restoreHistoryAnchor() {
    const el = messagesContainerRef.current;
    const state = scrollStateRef.current;
    const anchor = state.historyAnchor;
    if (!el || !anchor) return;
    state.historyAnchor = null;
    if (anchor.epoch !== state.anchorEpoch || state.mode === "jumping") return;
    const directRow = anchor.messageId ? document.getElementById(`chat-message-${anchor.messageId}`) : null;
    const row = directRow && el.contains(directRow)
      ? directRow
      : messageRows().find((candidate) => candidate.dataset.messageId === anchor.messageId) ?? null;
    const targetScrollTop = row
      ? row.offsetTop
      : anchor.scrollTop + (el.scrollHeight - anchor.scrollHeight);
    writeScrollTop(el, targetScrollTop);
    const distanceFromBottom = el.scrollHeight - el.clientHeight - el.scrollTop;
    if (distanceFromBottom <= NEAR_BOTTOM_PX) {
      state.mode = "following";
      state.unseenDuringJump = 0;
    } else {
      state.mode = "browsing";
    }
    // Always skip auto-scroll on the restore commit itself so the anchor position holds;
    // subsequent arrivals still follow when distanceFromBottom stayed near bottom.
    state.skipNextAutoScroll = true;
    syncScrollUI(distanceFromBottom);
  }

  function maybeLoadOlderFromScroll(isDownwardScroll: boolean) {
    const el = messagesContainerRef.current;
    if (
      !el
      || scrollStateRef.current.mode !== "browsing"
      || isDownwardScroll
      || hasMoreHistory !== true
      || isLoadingHistory
      || !onLoadOlder
    ) return;
    const scrollable = el.scrollHeight - el.clientHeight;
    if (scrollable <= 0) return;
    const threshold = Math.min(HISTORY_LOAD_THRESHOLD_MAX_PX, scrollable / 3);
    if (el.scrollTop <= threshold) onLoadOlder();
  }

  useEffect(() => {
    return () => cancelJumpTracking();
  }, [conversation.id, cancelJumpTracking]);

  const settleJumpToBottomRef = useRef<() => void>(() => {});
  settleJumpToBottomRef.current = () => {
    const state = scrollStateRef.current;
    if (state.mode !== "jumping") return;
    cancelJumpTracking();
    const el = messagesContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.clientHeight - el.scrollTop;
    if (distanceFromBottom > NEAR_BOTTOM_PX) {
      jumpInstantToBottom(el);
    } else {
      recordScrollGeometry(el);
    }
    state.mode = "following";
    state.unseenDuringJump = 0;
    syncScrollUI(0);
    reportReadBoundary();
  };

  function scheduleJumpSettle(el: HTMLDivElement) {
    const state = scrollStateRef.current;
    if (state.jumpTimer !== null) {
      clearTimeout(state.jumpTimer);
      state.jumpTimer = null;
    }
    if (!state.cleanupScrollEnd) {
      const onScrollEnd = () => settleJumpToBottomRef.current();
      el.addEventListener("scrollend", onScrollEnd, { once: true });
      state.cleanupScrollEnd = () => {
        el.removeEventListener("scrollend", onScrollEnd);
      };
    }
    state.jumpTimer = setTimeout(() => settleJumpToBottomRef.current(), SCROLL_TO_BOTTOM_SETTLE_MS);
  }

  const interruptToBrowsingRef = useRef<() => void>(() => {});
  interruptToBrowsingRef.current = () => {
    const el = messagesContainerRef.current;
    const state = scrollStateRef.current;
    if (!el || el.scrollHeight <= el.clientHeight) return;
    cancelJumpTracking();
    state.pendingProgrammaticScroll = null;
    if (state.mode === "browsing") return;
    const pendingUnseen = state.unseenDuringJump;
    state.unseenDuringJump = 0;
    state.mode = "browsing";
    if (pendingUnseen > 0) {
      setUnseenWhileScrolledUp((prev) => prev + pendingUnseen);
    }
    recordScrollGeometry(el);
    syncScrollUI(el.scrollHeight - el.clientHeight - el.scrollTop);
  };

  useEffect(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    let activeTouchId: number | null = null;
    let minTouchY: number | null = null;

    const resetTouch = () => {
      activeTouchId = null;
      minTouchY = null;
    };
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) interruptToBrowsingRef.current();
    };
    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        resetTouch();
        return;
      }
      const touch = event.touches[0]!;
      activeTouchId = touch.identifier;
      minTouchY = touch.clientY;
    };
    const onTouchMove = (event: TouchEvent) => {
      if (activeTouchId === null || event.touches.length !== 1) {
        resetTouch();
        return;
      }
      const touch = event.touches[0]!;
      if (touch.identifier !== activeTouchId) {
        resetTouch();
        return;
      }
      // Track the running minimum Y so slow 120Hz drags accumulating > slop still interrupt.
      minTouchY = Math.min(minTouchY ?? touch.clientY, touch.clientY);
      if (touch.clientY > minTouchY + TOUCH_UPWARD_SLOP_PX) {
        interruptToBrowsingRef.current();
      }
    };
    const onTouchEnd = (event: TouchEvent) => {
      if (
        event.touches.length === 0
        || (activeTouchId !== null && !Array.from(event.touches).some((t) => t.identifier === activeTouchId))
      ) {
        resetTouch();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (el.scrollHeight <= el.clientHeight) return;
      if (event.button === 1) {
        interruptToBrowsingRef.current();
        return;
      }
      if (event.pointerType === "touch" || event.button !== 0) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || event.clientX > rect.right) return;
      const hasClassicScrollbar = el.offsetWidth > el.clientWidth + el.clientLeft;
      const hitClassicScrollbar = hasClassicScrollbar && event.clientX >= rect.left + el.clientLeft + el.clientWidth;
      const hitOverlayScrollbar = !hasClassicScrollbar && event.target === el && event.clientX >= rect.right - OVERLAY_SCROLLBAR_HIT_PX;
      if (hitClassicScrollbar || hitOverlayScrollbar) {
        interruptToBrowsingRef.current();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target
        && (target.tagName === "INPUT"
          || target.tagName === "TEXTAREA"
          || target.tagName === "SELECT"
          || target.isContentEditable
          || target.closest('[role="menu"], [role="listbox"], [role="combobox"], [role="textbox"], [role="tablist"], [role="tree"]'))
      ) {
        return;
      }
      if (
        event.key === "ArrowUp"
        || event.key === "PageUp"
        || event.key === "Home"
        || (event.key === " " && event.shiftKey)
      ) {
        interruptToBrowsingRef.current();
      }
    };

    const onNavigateMessage = () => interruptToBrowsingRef.current();

    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: true });
    el.addEventListener("touchend", onTouchEnd, { passive: true });
    el.addEventListener("touchcancel", resetTouch, { passive: true });
    el.addEventListener("pointerdown", onPointerDown, { passive: true });
    el.addEventListener("keydown", onKeyDown);
    el.addEventListener(CHAT_NAVIGATE_MESSAGE_EVENT, onNavigateMessage);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", resetTouch);
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("keydown", onKeyDown);
      el.removeEventListener(CHAT_NAVIGATE_MESSAGE_EVENT, onNavigateMessage);
    };
  }, [conversation.id]);

  const seenTailRef = useRef<{
    conversationId: string;
    hydrated: boolean;
    tailId: string | null;
    knownIds: Set<string>;
  }>({
    conversationId: conversation.id,
    hydrated: false,
    tailId: null,
    knownIds: new Set(),
  });

  function scrollToLatestBottom() {
    cancelJumpTracking();
    invalidateHistoryAnchor();
    const state = scrollStateRef.current;
    state.pendingProgrammaticScroll = null;
    state.unseenDuringJump = 0;
    setUnseenWhileScrolledUp(0);
    setIsScrolledUp(false);
    if (onExitContext) {
      state.mode = "following";
      onExitContext();
      return;
    }
    const el = messagesContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.clientHeight - el.scrollTop;
    if (distanceFromBottom <= NEAR_BOTTOM_PX) {
      state.mode = "following";
      recordScrollGeometry(el);
      reportReadBoundary();
      return;
    }
    if (distanceFromBottom > SMOOTH_SCROLL_MAX_DISTANCE_RATIO * el.clientHeight) {
      // Long jumps bypass smooth scrolling so content-visibility height expansion cannot strand the viewport.
      state.mode = "following";
      jumpInstantToBottom(el);
      reportReadBoundary();
      return;
    }
    state.mode = "jumping";
    recordScrollGeometry(el);
    if (typeof el.scrollTo === "function") {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
    const distanceAfter = el.scrollHeight - el.clientHeight - el.scrollTop;
    if (distanceAfter <= NEAR_BOTTOM_PX) {
      cancelJumpTracking();
      state.mode = "following";
      recordScrollGeometry(el);
      reportReadBoundary();
      return;
    }
    scheduleJumpSettle(el);
  }

  const scrollReadRafRef = useRef<number | null>(null);

  function reportReadBoundary() {
    if (!onReadMessage || document.visibilityState === "hidden" || scrollStateRef.current.mode !== "following" || (isMobile && openThreadId)) return;
    const id = directReadThroughId ?? findLastReadableMessageId(messages);
    if (!id || id === lastReadRef.current) return;
    lastReadRef.current = id;
    onReadMessage(id);
  }
  const reportReadBoundaryRef = useRef(reportReadBoundary);
  reportReadBoundaryRef.current = reportReadBoundary;

  const cancelScheduledScrollReadBoundary = useCallback(() => {
    if (scrollReadRafRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(scrollReadRafRef.current);
    }
    scrollReadRafRef.current = null;
  }, []);

  useEffect(() => () => cancelScheduledScrollReadBoundary(), [conversation.id, cancelScheduledScrollReadBoundary]);

  function scheduleScrollReadBoundary() {
    if (scrollReadRafRef.current !== null) return;
    if (typeof requestAnimationFrame === "function") {
      scrollReadRafRef.current = requestAnimationFrame(() => {
        scrollReadRafRef.current = null;
        reportReadBoundaryRef.current();
      });
    } else {
      reportReadBoundaryRef.current();
    }
  }

  function handleMessagesScroll() {
    const el = messagesContainerRef.current;
    if (!el) return;
    const state = scrollStateRef.current;
    const prevScrollTop = state.lastScrollTop;
    const prevScrollHeight = state.lastScrollHeight;
    const prevClientHeight = state.lastClientHeight;
    const distanceFromBottom = el.scrollHeight - el.clientHeight - el.scrollTop;

    if (state.mode === "jumping") {
      if (distanceFromBottom <= NEAR_BOTTOM_PX) {
        cancelJumpTracking();
        state.mode = "following";
        state.unseenDuringJump = 0;
        state.pendingProgrammaticScroll = null;
        recordScrollGeometry(el);
        syncScrollUI(distanceFromBottom);
        reportReadBoundary();
      } else {
        // Keep jumping across smooth-scroll frames and DOM height jitter; only real gestures interrupt.
        recordScrollGeometry(el);
        scheduleJumpSettle(el);
      }
      return;
    }

    const pending = state.pendingProgrammaticScroll;
    if (pending !== null && Math.abs(el.scrollTop - pending.scrollTop) <= 2) {
      const geometryMatches =
        el.scrollHeight === pending.scrollHeight && el.clientHeight === pending.clientHeight;
      state.pendingProgrammaticScroll = null;
      // Suppress an immediate reload cascade in browsing if content-visibility changed height right after anchor restore.
      if (geometryMatches || state.mode === "browsing") {
        recordScrollGeometry(el);
        syncScrollUI(distanceFromBottom);
        scheduleScrollReadBoundary();
        return;
      }
    }
    state.pendingProgrammaticScroll = null;

    const isDownwardScroll = prevScrollHeight > 0 && el.scrollTop > prevScrollTop;

    if (state.mode === "following") {
      if (distanceFromBottom <= NEAR_BOTTOM_PX) {
        recordScrollGeometry(el);
        syncScrollUI(distanceFromBottom);
      } else if (
        prevScrollHeight > 0
        && (el.scrollHeight !== prevScrollHeight || el.clientHeight < prevClientHeight)
      ) {
        // Layout, overflow-anchor, or content-visibility shifted heights while following without an upward gesture.
        writeScrollTop(el, el.scrollHeight);
        syncScrollUI(0);
      } else {
        state.mode = "browsing";
        recordScrollGeometry(el);
        syncScrollUI(distanceFromBottom);
        maybeLoadOlderFromScroll(isDownwardScroll);
      }
    } else {
      if (distanceFromBottom <= NEAR_BOTTOM_PX && (isDownwardScroll || prevScrollHeight === 0)) {
        state.mode = "following";
      }
      recordScrollGeometry(el);
      syncScrollUI(distanceFromBottom);
      maybeLoadOlderFromScroll(isDownwardScroll);
    }

    scheduleScrollReadBoundary();
  }

  // The workspace keys the pane by conversation. Capture geometry before React removes its DOM.
  const latest = messages.at(-1);
  const latestAt = Math.max(Date.parse(latest?.created_at ?? "") || 0, Date.parse(conversation.last_message_at ?? "") || 0);
  const latestRef = useRef({ id: latest?.id, at: latestAt });
  useLayoutEffect(() => { latestRef.current = { id: latest?.id, at: latestAt }; }, [latest?.id, latestAt]);
  useLayoutEffect(() => {
    const el = messagesContainerRef.current;
    if (!readingPositions || !el) return;
    return () => {
      const tail = latestRef.current;
      if (!tail.id || returnPosition.current) return;
      const top = el.getBoundingClientRect().top;
      const row = el.scrollHeight - el.clientHeight - el.scrollTop > NEAR_BOTTOM_PX
        ? messageRows().find(item => item.getBoundingClientRect().bottom > top) : undefined;
      if (row?.dataset.messageId) {
        readingPositions.set(conversation.id, {
          anchorId: row.dataset.messageId, offset: row.getBoundingClientRect().top - top,
          latestId: tail.id, latestAt: tail.at
        });
      } else {
        readingPositions.delete(conversation.id);
      }
    };
  }, [conversation.id, readingPositions]);

  useLayoutEffect(() => {
    lastMessageIdRef.current = null;
    lastReadRef.current = null;
    forceScrollToBottomRef.current = false;
    historyWasLoadingRef.current = false;
    cancelJumpTracking();
    const state = scrollStateRef.current;
    state.mode = hasFocusedMessage ? "browsing" : "following";
    state.lastScrollTop = 0;
    state.lastScrollHeight = 0;
    state.lastClientHeight = 0;
    state.pendingProgrammaticScroll = null;
    state.historyAnchor = null;
    state.anchorEpoch += 1;
    state.skipNextAutoScroll = false;
    state.unseenDuringJump = 0;
    setIsScrolledUp(false);
    setUnseenWhileScrolledUp(0);
    seenTailRef.current = {
      conversationId: conversation.id,
      hydrated: false,
      tailId: null,
      knownIds: new Set(),
    };
  }, [conversation.id, hasFocusedMessage, cancelJumpTracking]);

  useEffect(() => {
    const tracker = seenTailRef.current;
    if (tracker.conversationId !== conversation.id) {
      seenTailRef.current = {
        conversationId: conversation.id,
        hydrated: messages.length > 0,
        tailId: messages.at(-1)?.id ?? null,
        knownIds: new Set(messages.map((m) => m.id)),
      };
      return;
    }
    // Historical context view never counts context loads as newly arrived messages.
    if (isHistoryContext) {
      for (const m of messages) tracker.knownIds.add(m.id);
      tracker.tailId = messages.at(-1)?.id ?? tracker.tailId;
      tracker.hydrated = messages.length > 0;
      return;
    }
    if (!tracker.hydrated) {
      if (messages.length > 0) {
        for (const m of messages) tracker.knownIds.add(m.id);
        tracker.tailId = messages.at(-1)?.id ?? null;
        tracker.hydrated = true;
      }
      return;
    }
    // Only messages strictly after the previous tail (or last known message if tail was replaced)
    // count as newly arrived; older-history prepends before the anchor are never counted.
    let anchorIdx = tracker.tailId ? messages.findIndex((m) => m.id === tracker.tailId) : -1;
    if (anchorIdx < 0) {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (tracker.knownIds.has(messages[i].id)) {
          anchorIdx = i;
          break;
        }
      }
    }
    const appendedSlice = anchorIdx >= 0 ? messages.slice(anchorIdx + 1) : [];
    let incomingCount = 0;
    for (const m of appendedSlice) {
      if (tracker.knownIds.has(m.id)) continue;
      if (isSystemMessage(m)) continue;
      const isSelf =
        Boolean(selfUserId) &&
        (m.sender_user_id === selfUserId || (m.sender.type === "user" && m.sender.id === selfUserId));
      if (!isSelf) incomingCount += 1;
    }
    for (const m of messages) tracker.knownIds.add(m.id);
    if (messages.length > 0) {
      tracker.tailId = messages.at(-1)?.id ?? tracker.tailId;
    }
    if (incomingCount > 0) {
      const state = scrollStateRef.current;
      if (state.mode === "browsing") {
        setUnseenWhileScrolledUp((prev) => prev + incomingCount);
      } else if (state.mode === "jumping") {
        state.unseenDuringJump += incomingCount;
      }
    }
  }, [conversation.id, hasFocusedMessage, isHistoryContext, messages, selfUserId]);

  useEffect(() => {
    if (sendError) forceScrollToBottomRef.current = false;
  }, [sendError]);

  useLayoutEffect(() => {
    if (isLoadingHistory && !historyWasLoadingRef.current && !returnPosition.current) {
      captureHistoryAnchor();
    }
    if (!isLoadingHistory && historyWasLoadingRef.current) {
      restoreHistoryAnchor();
    }
    historyWasLoadingRef.current = isLoadingHistory;
  }, [isLoadingHistory, messages]);

  // Auto-scroll only when the user is already following the bottom, or when the
  // local user just sent a message. Prepending history and off-bottom arrivals
  // must not steal the reading position.
  useLayoutEffect(() => {
    const el = messagesContainerRef.current;
    const state = scrollStateRef.current;
    // An empty chat is an introduction to read from the top, not a message stream.
    if (!el || (messages.length === 0 && tailOptimistic.length === 0)) return;
    const lastTailId = tailOptimistic.at(-1)?.key ?? null;
    const lastMessage = messages[messages.length - 1] ?? null;
    const lastMessageId = lastTailId ?? lastMessage?.id ?? null;
    const lastMessageChanged = lastMessageIdRef.current !== lastMessageId;
    const lastMessageIsSelfAuthored =
      Boolean(lastTailId)
      || (lastMessage?.sender.type === "user" &&
      selfUserId !== null &&
      (lastMessage.sender_user_id === selfUserId || lastMessage.sender.id === selfUserId));
    const isInitialHydration = lastMessageIdRef.current === null;
    const forceSendFollow = forceScrollToBottomRef.current && lastMessageChanged && lastMessageIsSelfAuthored;
    if (forceSendFollow) {
      // Sending a message always overrides in-flight history anchors, returnPosition, and skipNextAutoScroll.
      cancelJumpTracking();
      invalidateHistoryAnchor();
      lastMessageIdRef.current = lastMessageId;
      state.mode = "following";
      state.unseenDuringJump = 0;
      writeScrollTop(el, el.scrollHeight);
      syncScrollUI(0);
      reportReadBoundary();
      forceScrollToBottomRef.current = false;
      return;
    }
    if (!hasFocusedMessage && !forceScrollToBottomRef.current && restoreDesktopReadingAnchor(desktopHistory,el,conversation.id,null,true)) {
      lastMessageIdRef.current = latest?.id ?? null;
      syncModeFromDom(el);
      returnPosition.current = undefined;
      return;
    }
    if (returnPosition.current) {
      if (messages.length === 0) {
        if (!forceScrollToBottomRef.current) return;
        returnPosition.current = undefined;
      } else {
        const saved = returnPosition.current;
        if (!hasFocusedMessage && latest?.id === saved.latestId && latestAt <= saved.latestAt) {
          const row = messageRows().find(item => item.dataset.messageId === saved.anchorId);
          if (row) {
            writeScrollTop(el, el.scrollTop + row.getBoundingClientRect().top - el.getBoundingClientRect().top - saved.offset);
            lastMessageIdRef.current = saved.latestId;
            syncModeFromDom(el);
            returnPosition.current = undefined;
            return;
          }
          if (hasMoreHistory !== false) {
            // The anchor can be on an older page. Fetch each cursor once during restoration.
            cancelJumpTracking();
            state.mode = "browsing";
            const oldest = messages[0].id;
            if (hasMoreHistory && !isLoadingHistory && oldestRequestedForReturn.current !== oldest) {
              oldestRequestedForReturn.current = oldest;
              onLoadOlder?.();
            }
            return;
          }
        }
        returnPosition.current = undefined;
      }
    }
    if (isHistoryContext && !forceScrollToBottomRef.current) {
      lastMessageIdRef.current = messages.at(-1)?.id ?? null;
      cancelJumpTracking();
      state.mode = "browsing";
      return;
    }
    if (state.skipNextAutoScroll) {
      state.skipNextAutoScroll = false;
      return;
    }
    if (state.historyAnchor) return;
    const shouldFollowBottom =
      (isInitialHydration && !hasFocusedMessage)
      || state.mode === "following";
    lastMessageIdRef.current = lastMessageId;
    if (shouldFollowBottom) {
      state.mode = "following";
      state.unseenDuringJump = 0;
      writeScrollTop(el, el.scrollHeight);
      syncScrollUI(0);
      reportReadBoundary();
    }
    forceScrollToBottomRef.current = false;
  }, [messages, tailOptimistic, conversation.id, hasFocusedMessage, isHistoryContext, latestAt, hasMoreHistory, isLoadingHistory]);

  useLayoutEffect(() => {
    const scroller = messagesContainerRef.current;
    const list = messageListRef.current;
    if (!scroller || !list || (messages.length === 0 && tailOptimistic.length === 0) || isHistoryContext || typeof ResizeObserver === "undefined") return;

    // Cards, media, and content-visibility bubbles can grow after message data has already rendered.
    const observer = new ResizeObserver(() => {
      const state = scrollStateRef.current;
      if (state.mode === "following" && !state.historyAnchor) {
        writeScrollTop(scroller, scroller.scrollHeight);
      }
    });
    observer.observe(list);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [isHistoryContext, messages.length === 0 && tailOptimistic.length === 0]);

  useEffect(() => {
    reportReadBoundary();
    document.addEventListener("visibilitychange", reportReadBoundary);
    return () => document.removeEventListener("visibilitychange", reportReadBoundary);
  }, [messages, onReadMessage, directReadThroughId, isMobile, openThreadId]);


  useEffect(() => {
    const el = messagesContainerRef.current;
    if (!el || hasMoreHistory !== true || isLoadingHistory || !onLoadOlder) return;
    if (el.scrollHeight > 0 && el.scrollHeight <= el.clientHeight) onLoadOlder();
  }, [hasMoreHistory, isLoadingHistory, messages.length, onLoadOlder]);

  const [identityAnchor, setIdentityAnchor] = useState<IdentityCardAnchor | null>(null);
  const visibleHumansById = useMemo(
    () => new Map((contacts ?? []).filter(c => c.kind === "human" && c.user_id !== selfUserId).map(c => [c.user_id, c])),
    [contacts, selfUserId]
  );
  const closeIdentityCard = useCallback(() => {
    setIdentityAnchor(current => {
      if (current?.element.isConnected) current.element.focus({ preventScroll: true });
      return null;
    });
  }, []);
  useEffect(() => {
    setIdentityAnchor(null);
  }, [conversation.id]);
  useEffect(() => {
    setIdentityAnchor(current => current?.element.isConnected ? current : null);
  }, [openThreadId]);

  const directAgent = conversation.type === "direct"
    && !conversation.is_observer
    && conversation.direct_kind !== "agent-agent"
    ? conversation.participants.find(participant => participant.type === "agent")
    : undefined;

  const peer = kind === "direct-user" && selfUserId && !conversation.external_source
    ? conversation.participants.find(p => p.type === "user" && !p.is_deleted
        && !isExternalUnmappedActor(p) && (p.user_id ?? p.id) !== selfUserId)
    : undefined;
  const directHuman = peer && visibleHumansById.get(peer.user_id ?? peer.id);
  const humanProfile = teamDiscoveryEnabled && directHuman ? `/people/${encodeURIComponent(directHuman.user_id)}` : undefined;

  const openIdentityCard = useCallback(
    (
      actor: Actor,
      element: HTMLElement,
      options?: {
        inDirectWithPeer?: boolean;
        workRecordDeleted?: boolean;
        placement?: "side" | "below" | "below-start";
      },
    ) => {
      setIdentityAnchor(current =>
        current?.element === element
          ? null
          : {
              actor,
              element,
              placement: options?.placement,
              inDirectWithPeer: options?.inDirectWithPeer,
              workRecordDeleted: options?.workRecordDeleted,
            },
      );
    },
    [],
  );

  const isDirectPeerActor = useCallback(
    (actor: Actor, senderUserId?: string): boolean => {
      if (conversation.type !== "direct" || conversation.is_observer) return false;
      if (actor.type === "agent") return Boolean(directAgent && directAgent.id === actor.id);
      if (actor.type === "user") {
        const uid = senderUserId || actor.user_id || actor.id;
        return Boolean(peer && (peer.user_id ?? peer.id) === uid);
      }
      return false;
    },
    [conversation.type, conversation.is_observer, directAgent, peer],
  );

  const handleActorClick = useCallback(
    (actor: Actor, element: HTMLElement) => {
      if (isExternalUnmappedActor(actor)) return;
      openIdentityCard(actor, element, { inDirectWithPeer: isDirectPeerActor(actor) });
    },
    [openIdentityCard, isDirectPeerActor],
  );

  const handleMentionChipClick = useCallback(
    (targetId: string, resolvedDisplayName: string, element: HTMLElement) => {
      const participant = conversation.participants.find(
        p => (p.user_id || p.id) === targetId || p.id === targetId,
      );
      const contact = (contacts ?? []).find(
        c => c.user_id === targetId || (c.kind === "agent" && c.agent_id === targetId),
      );
      const actor: Actor = participant
        ? { ...participant, display_name: participant.display_name ?? resolvedDisplayName }
        : contact
          ? {
              type: contact.kind === "agent" ? "agent" : "user",
              id: contact.agent_id ?? contact.user_id,
              user_id: contact.user_id,
              display_name: contact.display_name,
              ...(contact.role === "personal" ? { role: "personal" as const } : {}),
              ...(contact.avatar_variant !== undefined ? { avatar_variant: contact.avatar_variant } : {}),
              ...(contact.avatar_version !== undefined ? { avatar_version: contact.avatar_version } : {}),
            }
          : resolveMentionActor(targetId, resolvedDisplayName, conversation.participants);
      if (isExternalUnmappedActor(actor)) return;
      openIdentityCard(actor, element, { inDirectWithPeer: isDirectPeerActor(actor) });
    },
    [conversation.participants, contacts, openIdentityCard, isDirectPeerActor],
  );

  const quickMentionTargetFor = useCallback(
    (message: Message, surface: "timeline" | "thread"): { userId: string; displayName: string } | null => {
      if (
        !isGroup ||
        conversation.is_observer ||
        conversation.external_source ||
        conversation.can_write === false ||
        conversation.dissolved_at
      ) {
        return null;
      }
      if (surface === "thread" ? !openThreadId : composerBusy) return null;
      const { sender } = message;
      if (sender.type === "system" || isExternalUnmappedActor(sender)) return null;
      if (
        sender.type === "user" &&
        selfUserId &&
        (sender.id === selfUserId || message.sender_user_id === selfUserId)
      ) {
        return null;
      }
      const participant =
        sender.type === "agent"
          ? conversation.participants.find(p => p.type === "agent" && !p.is_deleted && p.id === sender.id)
          : conversation.participants.find(
              p =>
                p.type === "user" &&
                !p.is_deleted &&
                (p.user_id ?? p.id) === (message.sender_user_id || sender.user_id || sender.id),
            );
      if (!participant) return null;
      return {
        userId: participant.user_id || message.sender_user_id || participant.id,
        displayName: participant.display_name || sender.display_name || participant.id,
      };
    },
    [isGroup, conversation.is_observer, conversation.external_source, conversation.can_write, conversation.dissolved_at, conversation.participants, openThreadId, composerBusy, selfUserId],
  );

  const signatures = useMemo(() => new Map((contacts ?? []).flatMap(contact =>
    contact.kind === "agent" && contact.agent_id && contact.role !== "personal" && contact.signature?.trim()
      ? [[contact.agent_id, contact.signature.trim()] as const] : []
  )), [contacts]);

  const handleQuickMentionTimelineSender = useCallback(
    (message: Message) => {
      const target = quickMentionTargetFor(message, "timeline");
      if (target) insertMention(target);
    },
    [quickMentionTargetFor, insertMention],
  );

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

  const renderAvatarForSurface = useCallback(
    (message: Message, surface: "timeline" | "thread", expanded: boolean) => {
      const { sender } = message;
      const name = sender.display_name ?? sender.id;
      // The same root message can be visible in both panes at once.
      const anchorKey = `${surface}:${message.id}`;
      const avatar = <span className="chat-bubble-avatar" data-testid={`${surface === "thread" ? "thread-" : ""}message-avatar-${message.id}`}>
        <Avatar id={sender.avatar_id ?? message.sender_user_id} size={30} />
      </span>;

      if (sender.type === "system" || isExternalUnmappedActor(sender)) {
        return avatar;
      }

      const actorWithUserId: Actor = sender.user_id ? sender : { ...sender, user_id: message.sender_user_id };
      const mobileQuickTarget = isMobile ? quickMentionTargetFor(message, surface) : null;

      return (
        <AvatarTriggerButton
          ariaLabel={t("chat.identityCard.trigger", { name })}
          ariaExpanded={expanded}
          dataAnchor={anchorKey}
          onClick={element =>
            openIdentityCard(actorWithUserId, element, {
              inDirectWithPeer: isDirectPeerActor(actorWithUserId, message.sender_user_id),
              workRecordDeleted: Boolean(message.work_record_deleted),
            })
          }
          onLongPress={
            mobileQuickTarget
              ? () => insertMention(mobileQuickTarget, surface === "thread" ? openThreadId ?? undefined : undefined)
              : undefined
          }
        >
          {avatar}
        </AvatarTriggerButton>
      );
    },
    [t, isMobile, quickMentionTargetFor, openIdentityCard, isDirectPeerActor, insertMention, openThreadId],
  );

  const renderTimelineAvatar = useCallback(
    (message: Message, expanded: boolean) => renderAvatarForSurface(message, "timeline", expanded),
    [renderAvatarForSurface],
  );

  function renderMessageAvatar(message: Message, surface: "timeline" | "thread") {
    const anchorKey = `${surface}:${message.id}`;
    return renderAvatarForSurface(
      message,
      surface,
      identityAnchor?.element.dataset.identityAnchor === anchorKey,
    );
  }

  const chatActorsCacheRef = useRef<Map<string, Actor>>(new Map());
  const prevChatActorsRef = useRef<Actor[]>([]);
  const chatActors = useMemo(() => {
    const prevCache = chatActorsCacheRef.current;
    const nextCache = new Map<string, Actor>();
    const deduped = new Map<string, Actor>();
    const putActor = (candidate: Actor) => {
      const key = actorAvatarId(candidate);
      const cached = prevCache.get(key);
      const stabilized = cached && actorsEqual(cached, candidate) ? cached : candidate;
      deduped.set(key, stabilized);
      nextCache.set(key, stabilized);
    };
    for (const message of messages) {
      const sender = message.sender.user_id === message.sender_user_id
        ? message.sender
        : { ...message.sender, user_id: message.sender_user_id };
      putActor(sender);
    }
    for (const participant of conversation.participants) {
      putActor(participant);
    }
    chatActorsCacheRef.current = nextCache;
    const next = Array.from(deduped.values());
    const prev = prevChatActorsRef.current;
    if (prev.length === next.length && prev.every((actor, index) => actor === next[index])) {
      return prev;
    }
    prevChatActorsRef.current = next;
    return next;
  }, [messages, conversation.participants]);
  const hasHeaderAvatar = conversation.type === "group"
    || Boolean(pairAvatarIds(conversation, selfUserId))
    || Boolean(directAvatarId(conversation, selfUserId));
  const headerContact = useMemo(() => {
    if (kind !== "direct-agent") return undefined;
    const peer = conversation.participants.find(p => p.type === "agent");
    if (!peer) return undefined;
    return contacts?.find(c => c.kind === "agent" && c.agent_id === peer.id);
  }, [kind, conversation.participants, contacts]);

  const headerHealth = useMemo(() => {
    if (headerAgentHealth !== undefined) return headerAgentHealth;
    return headerContact?.health ?? null;
  }, [headerAgentHealth, headerContact]);

  const headerDotStatus = useMemo(() => {
    if (kind !== "direct-agent") return null;
    if (headerAgentDisplayStatus) {
      return headerAgentDisplayStatus === "online" || headerAgentDisplayStatus === "degraded" || headerAgentDisplayStatus === "offline"
        ? headerAgentDisplayStatus
        : null;
    }
    const peer = conversation.participants.find(p => p.type === "agent");
    if (peer?.is_deleted) return null;
    return agentAvatarDot({
      node_status: nodeStatus,
      health: headerHealth,
      lifecycle_disabled: headerContact?.lifecycle_disabled,
      lifecycle_stopping: headerContact?.lifecycle_stopping,
      runtime_unavailable: headerContact?.runtime_unavailable,
      is_deleted: peer?.is_deleted,
    });
  }, [kind, headerAgentDisplayStatus, conversation.participants, nodeStatus, headerHealth, headerContact]);

  const headerAvatar = hasHeaderAvatar ? (
    <ConversationAvatar
      chat={conversation}
      selfUserId={selfUserId}
      size={34}
      status={headerDotStatus}
      groupLabel={t("chat.list.filters.group")}
    />
  ) : null;

  const directSignature = directAgent && directAgent.role !== "personal" && !directAgent.id.startsWith("pa_")
    ? signatures.get(directAgent.id)
    : undefined;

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

export const MESSAGE_TARGET_HIGHLIGHT_MS = 1800;

let activeMessageTargetTimer: number | null = null;

/**
 * Clears any active jumped-message highlight and cancels its pending auto-clear timer.
 *
 * Args:
 *   root: DOM subtree to clear highlights from; defaults to the full document.
 */
export function clearMessageTargetHighlight(root: ParentNode | null = document): void {
  if (activeMessageTargetTimer !== null) {
    window.clearTimeout(activeMessageTargetTimer);
    activeMessageTargetTimer = null;
  }
  root?.querySelectorAll(".im-work-message-target").forEach((node) => {
    node.classList.remove("im-work-message-target");
  });
}

/**
 * Briefly highlights a located target message and clears the highlight automatically.
 *
 * Args:
 *   element: The message container element to highlight and focus.
 *   root: DOM subtree to clear prior highlights from before applying the new one.
 */
export function flashMessageTarget(element: HTMLElement, root: ParentNode | null = document): void {
  clearMessageTargetHighlight(root);
  // Trigger reflow so re-clicking the same quote restarts the fade-out keyframes.
  void element.offsetWidth;
  element.classList.add("im-work-message-target");
  element.tabIndex = -1;
  element.focus({ preventScroll: true });
  activeMessageTargetTimer = window.setTimeout(() => {
    element.classList.remove("im-work-message-target");
    activeMessageTargetTimer = null;
  }, MESSAGE_TARGET_HIGHLIGHT_MS);
}

function plainQuoteText(content:string,participants:Actor[]|undefined,zh:boolean,directory:ReadonlyMap<string,string>):string {
  return mentionPlainText(content, mentionNameMap(participants), directory)
    .replace(/```[^\n]*\n?([\s\S]*?)```/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, (_, alt: string) => alt.trim() || (zh ? "[图片]" : "[Image]"))
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/(^|\s)__([^_]+)__(?=\s|$|[.,!?;:，。！？；：])/g, "$1$2")
    .replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+)/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

function replyPreview(reply:ReplyReference,participants:Actor[]|undefined,zh:boolean,directory:ReadonlyMap<string,string>):React.ReactNode {
  const lang: "zh" | "en" = zh ? "zh" : "en";
  const excerpt = reply.quoted_text?.trim();
  if (excerpt) {
    return localizeInlineEmojiPreview(excerpt.replace(/\s+/g, " "), lang).slice(0, 180);
  }
  if (reply.sticker) {
    return (
      <span className="chat-quote-sticker-preview">
        <CrewdenStickerArt sticker={reply.sticker} lang={lang} size="mini" decorative />
        <span>{formatStickerPreview(reply.sticker, lang)}</span>
      </span>
    );
  }
  const text=localizeInlineEmojiPreview(plainQuoteText(reply.content,participants,zh,directory), lang);
  return text ? text.slice(0,180)
    : reply.attachments.map(attachment=>attachment.file_name || (
      isRasterImageMime(attachment.content_type)
        ? (zh ? '[图片]' : '[Image]')
        : isVideoAttachment(attachment.file_name ?? '', attachment.content_type)
          ? (zh ? '[视频]' : '[Video]')
          : (zh ? '[文件]' : '[File]')
    )).join(' · ') || (zh?'[消息]':'[Message]');
}

function ConfigurationBoundaryDivider() {
  return (
    <div className="chat-configuration-boundary" role="separator" aria-label="Agent 配置已更新">
      <span>Agent 配置已更新 · 后续请求将不再命中此前的上下文缓存</span>
    </div>
  );
}

// CR-3: remarkPlugins 和无闭包依赖的 table/th/td components 提到模块级常量，
// 避免每次 render 重建引用导致 react-markdown 重建 unified pipeline。

// CR-2: node prop 不透传 DOM（react-markdown v10 ExtraProps 传 node，不是合法 DOM attr）。
// CR-6: hast-util-to-jsx-runtime 已将 hast align → style.textAlign，直接透传 props
// 即可保留对齐（无需在 components 中二次转换 align 属性）。
// Chat prose keeps ordinary line breaks without changing Markdown block parsing.
const MD_REMARK_PLUGINS = [
  remarkGfm,
  remarkStripBareUrlTrailingPunctuation,
  remarkMention,
  remarkBreaks,
];
const MD_TABLE_COMPONENTS: Pick<Components, "table" | "th" | "td"> = {
  table: ({ node: _node, ...props }) => (
    <table {...props} className="im-md-table" />
  ),
  th: ({ node: _node, ...props }) => <th {...props} />,
  td: ({ node: _node, ...props }) => <td {...props} />,
};

function getReactNodeText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(getReactNodeText).join("");
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return getReactNodeText(node.props.children);
  }
  return "";
}

function MessageReceipt({ receipts: cached, load }: {
  receipts: NonNullable<Message["receipts"]>;
  load?: (signal: AbortSignal) => Promise<Message>;
}) {
  const { t } = useTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState<React.CSSProperties>();
  const [fetched, setFetched] = useState<Message["receipts"]>();
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    if (!position) return;
    const request = new AbortController();
    void loadRef.current?.(request.signal).then(message => {
      if (!request.signal.aborted) setFetched(message.receipts);
    }).catch(() => {});
    const timeline = trigger.current?.closest(".chat-pane-messages");
    const close = () => setPosition(undefined);
    timeline?.addEventListener("scroll", close);
    window.addEventListener("resize", close);
    return () => {
      request.abort();
      timeline?.removeEventListener("scroll", close);
      window.removeEventListener("resize", close);
    };
  }, [position]);
  const order = { sent: 0, received: 1, read: 2 };
  const fetchedById = new Map(fetched?.map(receipt => [receipt.recipient_id, receipt]));
  const receipts = cached.map(receipt => {
    const current = fetchedById.get(receipt.recipient_id);
    return current && order[current.status] >= order[receipt.status] ? current : receipt;
  });
  const status = receipts.some(receipt => receipt.status === "sent") ? "sent"
    : receipts.some(receipt => receipt.status === "received") ? "received" : "read";
  const Icon = status === "sent" ? Check : CheckCheck;
  const label = receipts.map(receipt => {
    const state = t(`chat.messagePane.receipt.${receipt.status}`);
    return receipts.length === 1 ? state : `${receipt.display_name} · ${state}`;
  }).join(", ");

  return (
    <Dialog.Root modal={false} open={position !== undefined} onOpenChange={open => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!open || !rect) { setPosition(undefined); return; }
      const width = Math.min(240, window.innerWidth - 16);
      const below = window.innerHeight - rect.bottom;
      const above = below < 270 && rect.top > below;
      setPosition({ width, left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)),
        maxHeight: Math.min(256, (above ? rect.top : below) - 14),
        ...(above ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }) });
    }}>
      <Dialog.Trigger asChild>
        <button ref={trigger} type="button"
          className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded focus-visible:outline-2 focus-visible:outline-offset-1 ${status === "read" ? "text-[var(--im-accent)]" : "text-[var(--im-text-muted)]"}`}
          aria-label={label}>
          <Icon size={14} strokeWidth={1.8} aria-hidden="true" />
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Content style={position} tabIndex={0} aria-describedby={undefined}
          className="fixed z-50 overflow-y-auto overscroll-contain rounded-xl border border-[var(--im-border)] bg-[var(--im-surface)] text-left shadow-[var(--im-shadow-strong)]">
          <Dialog.Title className="sr-only">{t(`chat.messagePane.receipt.${status}`)}</Dialog.Title>
        <AvatarIdentities actors={receipts.flatMap(receipt => receipt.recipient ?? [])}>
        <span className="grid gap-1 px-3 py-2">
          {receipts.map(receipt => {
            const Mark = receipt.status === "sent" ? Check : CheckCheck;
            const tint = receipt.status === "read"
              ? "bg-[var(--im-accent-soft)] text-[var(--im-accent-2)]"
              : "bg-[var(--im-surface-2)] text-[var(--im-text-muted)]";
            return (
              <span key={receipt.recipient_id} className="flex min-h-8 items-center gap-2">
                <Avatar id={receipt.recipient_id} size={24} />
                <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--im-text)]">{receipt.display_name}</span>
                <span className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${tint}`}>
                  <Mark size={12} strokeWidth={1.9} />
                  {t(receipt.status === "sent" ? "chat.messagePane.receipt.pending" : `chat.messagePane.receipt.${receipt.status}`)}
                </span>
              </span>
            );
          })}
        </span>
        </AvatarIdentities>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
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

const MessageBubble = React.memo(function MessageBubble({
  message,
  threadEntry,
  hasTopic = false,
  topicPreview,
  onOpenThreadEntry,
  threadSelected,
  repeatedTime,
  grouped,
  historyProcess,
  selfUserId,
  workHref,
  avatar,
  renderTimelineAvatar,
  avatarIdentityExpanded = false,
  onActorClick,
  onMentionClick,
  onQuickMentionSender,
  onQuickMentionMessage,
  availableMessageIds,
  conversationId,
  participants,
  readOnly = false,
  isDirectChat = false,
  agentOnline = false,
  onFork,
  onReply,
  onOpenThread,
  forkPending = false,
  onCopyRequest,
  onCopyLink,
  onForward,
  onMenuRequest,
  interactiveReadOnly,
  interactiveSubmissionId,
  onInteractionSend,
  onComposeMessage,
  onCredentialConverged,
  onRetryProcessing,
  isGroup = false,
  showSender = true,
}: {
  message: Message;
  threadEntry?: React.ReactNode;
  hasTopic?: boolean;
  topicPreview?: string;
  onOpenThreadEntry?(rootId: string): void;
  threadSelected?: boolean;
  repeatedTime?: boolean;
  grouped?: boolean;
  historyProcess?: MessagePaneProps["historyProcess"];
  onComposeMessage?(target: string, text: string): Promise<void>;
  onCredentialConverged?(messageId: string, updated: import("@nano/product-contracts/credential-requests").ChatCredentialRequest): void;
  onRetryProcessing?(noticeMessageId: string): Promise<void>;
  interactiveReadOnly?: boolean;
  isGroup?: boolean;
  showSender?: boolean;
  interactiveSubmissionId?: string;
  onInteractionSend(input: InteractionReplyInput, key: string): Promise<unknown>;
  selfUserId?: string | null;
  workHref?: string;
  avatar?: React.ReactNode;
  renderTimelineAvatar?(message: Message, expanded: boolean): React.ReactNode;
  avatarIdentityExpanded?: boolean;
  onActorClick?(actor: Actor, element: HTMLElement): void;
  onMentionClick?(targetId: string, displayName: string, element: HTMLElement): void;
  onQuickMentionSender?(): void;
  onQuickMentionMessage?(message: Message): void;
  availableMessageIds?: ReadonlySet<string>;
  conversationId: string;
  participants?: Actor[];
  readOnly?: boolean;
  isDirectChat?: boolean;
  agentOnline?: boolean;
  onFork?(messageId: string): void;
  onReply?(message:Message):void;
  onOpenThread?(messageId:string):void;
  forkPending?: boolean;
  onCopyRequest(payload: {
    conversationId: string;
    messageId: string;
    bodyElement?: HTMLElement;
    codeElement?: HTMLElement;
    surfaceToken?: number;
  }): void;
  onCopyLink?(message: Message): void;
  onForward?(message: Message): void;
  onMenuRequest(payload: MessageMenuRequestPayload & {
    message?: Message;
    source?: "timeline" | "thread";
  }): void;
}) {
  const { t } = useTranslation();
  const directory = useMentionDirectory();
  const isSystem = isSystemMessage(message);
  const isHuman = message.sender.type === "user";
  const isUser = isHuman && (message.sender.id === selfUserId || message.sender_user_id === selfUserId);
  const isAgent = message.sender.type === "agent";
  const deliveryStatus = message.delivery_status;

  const forkEligible =
    !readOnly &&
    isAgent &&
    deliveryStatus === "completed" &&
    isDirectChat &&
    Boolean(message.kernel_message_id);
  const forkAvailable = forkEligible && agentOnline && !forkPending;
  const hasCopyableBody = Boolean(message.content || message.sticker);
  const isStickerBubble = Boolean(message.sticker) && !message.content && !message.attachments?.length && !message.interactive;
  const shareEligible = canShareMessage(message);
  const replyAvailable = !readOnly && Boolean(onReply) && canReplyMessage(message);
  const hasMessageActions = hasCopyableBody || shareEligible || forkEligible || replyAvailable || Boolean(workHref);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const { cardRef, cardProps } = useMessageActionTriggers({
    messageId: message.id,
    bodyRef,
    hasMessageActions,
    onMenuRequest: (payload) => onMenuRequest({ ...payload, message, source: "timeline" }),
  });

  function handleCopy() {
    const body = bodyRef.current;
    if (!body) return;
    onCopyRequest({ conversationId, messageId: message.id, bodyElement: body });
  }

  const handleCopyCode = useCallback((codeElement: HTMLElement) => {
    onCopyRequest({ conversationId, messageId: message.id, codeElement });
  }, [conversationId, message.id, onCopyRequest]);

  function handleFork() {
    if (forkAvailable && onFork) {
      onFork(message.id);
    }
  }

  if (isSystem) {
    return (
      <div className="chat-bubble-system" id={`chat-message-${message.id}`} data-message-id={message.id}>
        <SystemNoticeBody
          message={message}
          isDirectChat={isDirectChat}
          participants={participants}
          onActorClick={onActorClick}
          onMentionClick={onMentionClick}
          onRetryProcessing={onRetryProcessing}
        />
      </div>
    );
  }

  const resolvedAvatar = avatar ?? renderTimelineAvatar?.(message, avatarIdentityExpanded);
  const resolvedQuickMention =
    onQuickMentionSender ?? (onQuickMentionMessage ? () => onQuickMentionMessage(message) : undefined);
  const resolvedThreadEntry =
    threadEntry ??
    ((message.thread || hasTopic) ? (
      <ThreadEntry
        rootId={message.id}
        thread={message.thread}
        preview={topicPreview}
        participants={participants}
        expanded={Boolean(threadSelected)}
        onOpen={() => onOpenThreadEntry?.(message.id)}
      />
    ) : undefined);

  return (
    <MessageFrame message={message} self={isUser} avatar={resolvedAvatar} selected={threadSelected} repeatedTime={repeatedTime} grouped={grouped} streaming={message.delivery_status === "running"}
      receipt={isUser && !!message.receipts?.length && <MessageReceipt receipts={message.receipts}
        load={historyProcess && (signal => historyProcess.load(message.id, signal))} />}
      status={<MessageDeliveryStatus message={message} isUser={isUser} isAgent={isAgent} />}
      sender={(!isUser || message.pa_agent_id) && (showSender || message.pa_agent_id || message.delegation) && (
          <div className="chat-bubble-meta" aria-label={message.pa_agent_id ? t('pa.senderLabel', {name:message.sender.display_name ?? message.sender.id}) : undefined}>
            {!isUser && resolvedQuickMention ? (
              <button
                type="button"
                className="chat-bubble-sender chat-sender-mention-btn"
                aria-label={t("chat.identityCard.mentionSender", { name: message.sender.display_name ?? message.sender.id })}
                title={t("chat.identityCard.mentionSender", { name: message.sender.display_name ?? message.sender.id })}
                onClick={resolvedQuickMention}
              >
                {message.sender.display_name ?? message.sender.id}
              </button>
            ) : (
              <span className="chat-bubble-sender">
                {message.sender.display_name ?? message.sender.id}
              </span>
            )}
            {message.pa_agent_id ? <span className="pa-delegation pa-delegation--represented">{t('pa.sentOnBehalf')}</span> : message.delegation ? <span className="pa-delegation">{message.delegation.label}</span> : null}
          </div>
        )}>
        <div
          ref={cardRef}
          data-testid={`message-bubble-${message.id}`}
          className={isStickerBubble ? "chat-bubble-card chat-bubble-card--sticker" : "chat-bubble-card"}
          {...cardProps}
        >
          {message.reply_to && <Link className="chat-message-quote" data-quote-reply-preview="true" to={`/chat/${encodeURIComponent(conversationId)}?message_id=${encodeURIComponent(message.reply_to.message_id)}`}
            aria-label={t('chat.messagePane.viewOriginal','查看原消息')} onClick={event=>{
              const original=document.getElementById(`chat-message-${message.reply_to!.message_id}`);
              if (!original) return;
              event.preventDefault();
              notifyMessageScrollerNavigation(original);
              original.scrollIntoView?.({block:'center',behavior:'smooth'});
              flashMessageTarget(original);
            }}>
            <strong>{message.reply_to.sender.display_name ?? message.reply_to.sender.id}</strong>
            <span>{replyPreview(message.reply_to,participants,t('chat.messagePane.reply','回复')==='回复',directory)}</span>
          </Link>}
          <MessageContents message={message} bodyRef={bodyRef} onCopyCode={handleCopyCode}
            participants={participants} readOnly={readOnly} isGroup={isGroup} interactiveReadOnly={interactiveReadOnly}
            submittedMessageId={interactiveSubmissionId} onSend={onInteractionSend} onComposeMessage={onComposeMessage}
            onCredentialConverged={onCredentialConverged}
            historyProcess={historyProcess} availableMessageIds={availableMessageIds}
            onMentionClick={onMentionClick}
            onNavigateMessage={id => {
              const target = document.getElementById(`chat-message-${id}`);
              if (!target) return;
              notifyMessageScrollerNavigation(target);
              target.scrollIntoView({block:"center",behavior:"smooth"});
            }} />

          {/* Desktop fine-pointer / keyboard toolbar. */}
          {hasMessageActions && (
            <div
              className="chat-message-toolbar"
              role="toolbar"
              aria-label={t("chat.messagePane.messageActions")}
            >
              <MessageActionList
                message={message}
                copyAvailable={hasCopyableBody}
                readOnly={readOnly}
                isDirectChat={isDirectChat}
                agentOnline={agentOnline}
                forkPending={forkPending}
                surface="toolbar"
                workHref={workHref}
                onReply={replyAvailable ? ()=>onReply?.(message) : undefined}
                onOpenThread={!readOnly && onOpenThread ? () => onOpenThread(message.id) : undefined}
                onCopy={handleCopy}
                onCopyLink={shareEligible && onCopyLink ? () => onCopyLink(message) : undefined}
                onForward={shareEligible && onForward ? () => onForward(message) : undefined}
                onFork={handleFork}
              />
            </div>
          )}
          {resolvedThreadEntry}
        </div>
        <MessageUpdateWaitNotice message={message} alignRight={isUser} />
    </MessageFrame>
  );
});

function ThreadEntry({rootId, thread, preview, participants, expanded, onOpen}: {
  rootId: string; thread?: Message["thread"]; preview?: string; participants?: Conversation["participants"]; expanded: boolean; onOpen(): void;
}) {
  const {t, i18n} = useTranslation();
  const pressAt = useRef<{x:number; y:number} | null>(null);
  const directory = useMentionDirectory();
  const names = mentionNameMap(participants);
  const unreadCount = Math.max(0, thread?.unread_count ?? 0);
  const hasUnread = unreadCount > 0;
  // If a thumbnail resizes during a stationary mouse press, WebKit may
  // otherwise deliver the click to the message bubble underneath the button.
  return (
    <button type="button" className={`chat-thread-entry${hasUnread ? " chat-thread-entry--unread" : ""}`}
      aria-expanded={expanded} data-testid={`thread-entry-${rootId}`} data-unread-count={hasUnread ? unreadCount : undefined}
      onPointerDown={event => {
        pressAt.current = null;
        if (event.pointerType !== "mouse" || event.button !== 0 || !event.currentTarget.setPointerCapture) return;
        pressAt.current = {x: event.clientX, y: event.clientY};
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerCancel={() => { pressAt.current = null; }}
      onClick={event => {
        const start = pressAt.current;
        pressAt.current = null;
        if (event.detail > 0 && start && (event.clientX !== start.x || event.clientY !== start.y) &&
          !event.currentTarget.contains(document.elementFromPoint(event.clientX, event.clientY))) return;
        onOpen();
      }}>
      {!thread && preview && <span className="chat-thread-preview"><span>{preview}</span></span>}
      {thread?.recent_replies?.map(reply => <span className="chat-thread-preview" key={reply.id}>
        <strong>{reply.display_name}</strong>
        <span>{localizeInlineEmojiPreview(plainPreviewText(reply.preview, names, directory), i18n.language.startsWith("zh") ? "zh" : "en") || t("chat.messagePane.threadMessage")}</span>
      </span>)}
      <span className="chat-thread-entry-label">
        {expanded && <PanelRight size={13} aria-hidden="true" />}
        {hasUnread && <span className="chat-thread-entry-dot" aria-hidden="true" />}
        {!thread ? t("chat.messagePane.threadTitle") : hasUnread
          ? t("chat.messagePane.threadUnreadNew", {n: thread.reply_count, count: thread.reply_count, unread: unreadCount})
          : t(expanded ? "chat.messagePane.threadCount" : "chat.messagePane.threadViewAll", {n: thread.reply_count, count: thread.reply_count})}
      </span>
    </button>
  );
}

function SystemNoticeBody({
  message,
  isDirectChat,
  participants,
  onActorClick,
  onMentionClick,
  onRetryProcessing,
}: {
  message: Message;
  isDirectChat?: boolean;
  participants?: Actor[];
  onActorClick?: (actor: Actor, anchor: HTMLElement) => void;
  onMentionClick?: (targetId: string, displayName: string, element: HTMLElement) => void;
  onRetryProcessing?: (noticeMessageId: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  if (message.system_notice?.kind === "agent_processing_failed") {
    return (
      <AgentProcessingFailedNotice
        message={message}
        isDirectChat={isDirectChat}
        onRetryProcessing={onRetryProcessing}
      />
    );
  }
  const noticeText = formatSystemNotice(t, message.system_notice, Boolean(isDirectChat));
  const parsedOperator =
    !noticeText && message.system_notice?.kind === "task_graph"
      ? parseTaskNoticeOperator(message.content, message.system_notice, participants)
      : null;
  return (
    <>
      {message.system_notice?.kind === "task_graph" && (
        <time dateTime={message.created_at}>
          {new Date(message.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} ·{" "}
        </time>
      )}
      {noticeText ? (
        noticeText
      ) : parsedOperator ? (
        <>
          {onActorClick ? (
            <button
              type="button"
              className="chat-system-actor-chip"
              aria-haspopup="dialog"
              aria-label={t("chat.actorCard.trigger", { name: parsedOperator.displayName })}
              onClick={event => onActorClick(parsedOperator.actor, event.currentTarget)}
            >
              {parsedOperator.displayName}
            </button>
          ) : (
            <span>{parsedOperator.displayName}</span>
          )}
          {parsedOperator.separator}
          <MarkdownContent
            content={parsedOperator.restMarkdown}
            participants={participants}
            onMentionClick={onMentionClick}
            inlineTaskTag={false}
          />
        </>
      ) : (
        <MarkdownContent
          content={message.content}
          participants={participants}
          onMentionClick={onMentionClick}
          inlineTaskTag={false}
        />
      )}
    </>
  );
}

function parseTaskNoticeOperator(
  content: string,
  notice: NonNullable<Message["system_notice"]>,
  participants: Actor[] | undefined,
) {
  const ref = notice.actor;
  if (!ref) return null;
  const actor = participants?.find(p => p.type === ref.type && (p.id === ref.id || p.user_id === ref.id));
  if (!actor || actor.is_deleted) return null;

  const displayName = notice.actor_display_name;
  if (displayName) {
    // The server escapes Markdown in the snapshot. Never derive identity from the text.
    const prefix = displayName.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
      .replace(/[\[\]()*_`]/g, "\\$&") + " ";
    if (!content.startsWith(prefix)) return null;
    return { actor, displayName, separator: " ", restMarkdown: content.slice(prefix.length) };
  }

  const match = /^((?:\\.|[^：\n\[])+?)\s*(?:：|:\s+)\s*([\s\S]+)$/.exec(content);
  if (!match) return null;
  const name = match[1]!.replace(/\\([\[\]()*_`])/g, "$1").trim();
  const suffix = ` (${ref.id})`;
  return { actor, displayName: name.endsWith(suffix) ? name.slice(0, -suffix.length) : name, separator: "：", restMarkdown: match[2]! };
}

function resolveMentionActor(
  targetId: string,
  displayName: string,
  participants?: Actor[],
): Actor {
  const matched = participants?.find(p => (p.user_id || p.id) === targetId || p.id === targetId);
  return (
    matched ?? {
      type: targetId.startsWith("pa_") || targetId.startsWith("agent:") ? "agent" : "user",
      id: targetId.startsWith("agent:") ? targetId.slice(6) : targetId,
      user_id: targetId,
      display_name: displayName,
    }
  );
}

function MentionChip({ targetId, displayName, participants, onMentionClick }: {
  targetId: string;
  displayName: string;
  participants?: Actor[];
  onMentionClick?(targetId: string, resolvedDisplayName: string, element: HTMLElement): void;
}) {
  const directory = useMentionDirectory();
  if (displayName === "unknown") {
    const name = directory.get(targetId);
    if (name) return <span className="chat-mention-chip">@{name}</span>;
    return <span className="chat-mention-chip chat-mention-chip--unknown">@unknown</span>;
  }
  const matched = participants?.find(p => (p.user_id || p.id) === targetId || p.id === targetId);
  if (!onMentionClick || (matched && isExternalUnmappedActor(matched))) {
    return <span className="chat-mention-chip" data-target-id={targetId}>@{displayName}</span>;
  }
  return (
    <button type="button" className="chat-mention-chip chat-mention-chip--interactive"
      data-target-id={targetId} aria-haspopup="dialog"
      onClick={event => {
        event.stopPropagation();
        onMentionClick(targetId, displayName, event.currentTarget);
      }}>
      @{displayName}
    </button>
  );
}

type CodeBlockResizeRegistry = {
  ctor: typeof ResizeObserver;
  observer: ResizeObserver;
  wrappers: WeakMap<Element, HTMLElement>;
};

let codeBlockResizeRegistry: CodeBlockResizeRegistry | null = null;

function getCodeBlockResizeRegistry(): CodeBlockResizeRegistry | null {
  if (typeof ResizeObserver === "undefined") return null;
  if (!codeBlockResizeRegistry || codeBlockResizeRegistry.ctor !== ResizeObserver) {
    const wrappers = new WeakMap<Element, HTMLElement>();
    const observer = new ResizeObserver((entries) => {
      // Phase 1 (read-only): measure all resized scrollports before any style writes
      // so mounting multiple code blocks never interleaves layout reads and writes.
      // WebKit can omit a nested horizontal scrollbar from a Grid row's height.
      // Reserve the scrollport's actual outer height without forcing a scrollbar.
      const updates: Array<{ wrapper: HTMLElement; height: string }> = [];
      for (const entry of entries) {
        const wrapper = wrappers.get(entry.target);
        if (!wrapper) continue;
        const borderBox = Array.isArray(entry.borderBoxSize)
          ? entry.borderBoxSize[0]
          : entry.borderBoxSize;
        const rawHeight =
          typeof borderBox?.blockSize === "number"
            ? borderBox.blockSize
            : entry.target.getBoundingClientRect().height;
        updates.push({ wrapper, height: `${rawHeight}px` });
      }
      // Phase 2 (write-only): apply changed minBlockSize values in one batch.
      for (const { wrapper, height } of updates) {
        if (wrapper.style.minBlockSize !== height) wrapper.style.minBlockSize = height;
      }
    });
    codeBlockResizeRegistry = { ctor: ResizeObserver, observer, wrappers };
  }
  return codeBlockResizeRegistry;
}

function MarkdownCodeBlock({ copyLabel, onCopyCode, children, ...preProps }: React.ComponentPropsWithoutRef<"pre"> & {
  copyLabel: string;
  onCopyCode?(codeElement: HTMLElement): void;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const artifactWorkspace = useOptionalArtifactWorkspace();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const preRef = useRef<HTMLPreElement>(null);

  useLayoutEffect(() => {
    const wrapper = wrapperRef.current;
    const pre = preRef.current;
    if (!wrapper || !pre) return;
    const registry = getCodeBlockResizeRegistry();
    if (!registry) return;
    registry.wrappers.set(pre, wrapper);
    registry.observer.observe(pre, { box: "border-box" });
    return () => {
      registry.wrappers.delete(pre);
      registry.observer.unobserve?.(pre);
    };
  }, []);

  const handleOpenInArtifactPanel = () => {
    if (!artifactWorkspace) return;
    const code = preRef.current?.querySelector("code");
    const raw = code?.textContent ?? preRef.current?.textContent ?? "";
    if (!raw.trim()) return;
    const langMatch = /language-([a-zA-Z0-9_-]+)/.exec(code?.className ?? "");
    const language = langMatch?.[1]?.toLowerCase() ?? "";
    // Deterministic hash so clicking the same code block re-activates its existing tab.
    let hash = 2166136261;
    for (let i = 0; i < raw.length; i += 1) {
      hash ^= raw.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const id = `${language || "code"}-${(hash >>> 0).toString(36)}-${raw.length}`;
    artifactWorkspace.openArtifact({
      kind: "inline_snippet",
      id,
      title: snippetFileName(language),
      language: language || undefined,
      content: raw,
      conversationId: artifactWorkspace.conversationId ?? undefined,
    });
  };

  return (
    <div className="im-code-block" ref={wrapperRef}>
      <div className="im-code-actions" data-clipboard-exclude>
        {artifactWorkspace && (
          <button
            type="button"
            className="im-code-open"
            data-clipboard-exclude
            data-testid="code-block-open-artifact"
            onClick={handleOpenInArtifactPanel}
            aria-label={zh ? "在右侧打开" : "Open in side panel"}
            title={zh ? "在右侧打开" : "Open in side panel"}
          >
            <PanelRight size={14} strokeWidth={1.85} aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          className="im-code-copy"
          data-clipboard-exclude
          onClick={() => {
            const code = preRef.current?.querySelector("code");
            if (code) onCopyCode?.(code);
          }}
          aria-label={copyLabel}
          title={copyLabel}
        >
          ⎘
        </button>
      </div>
      <pre {...preProps} ref={preRef}>{children}</pre>
    </div>
  );
}

const MarkdownBlock = React.memo(function MarkdownBlock({
  content,
  components,
}: {
  content: string;
  components: Components;
}) {
  return (
    <ReactMarkdown
      urlTransform={messageImageUrlTransform}
      remarkPlugins={MD_REMARK_PLUGINS}
      components={components}
    >
      {content}
    </ReactMarkdown>
  );
});

const MarkdownContent = React.memo(function MarkdownContent({
  content,
  participants,
  onCopyCode,
  onMentionClick,
  inlineTaskTag = true,
  streaming = false,
}: {
  content: string;
  participants?: Actor[];
  onCopyCode?(codeElement: HTMLElement): void;
  onMentionClick?(targetId: string, displayName: string, element: HTMLElement): void;
  inlineTaskTag?: boolean;
  streaming?: boolean;
}) {
  const { t } = useTranslation();
  // CR-3: participantMap 和 components 用 useMemo，仅 participants 变化时重建，
  // 保证 react-markdown 的 components 引用稳定，不触发不必要的 pipeline 重建。
  const participantMap = useMemo(() => mentionNameMap(participants), [participants]);

  const components: Components = useMemo(() => ({
    ...MD_TABLE_COMPONENTS,
    img: ({ src, alt, title }) => <MessageImage src={src} alt={alt} title={title} />,
    // CR-2: node prop 不透传 DOM。
    // remarkMention sets data-mention-target-id on the injected <span>.
    span: (props: any) => {
      const { node: _node, children, ...rest } = props;
      const targetId = rest["data-mention-target-id"] as string | undefined;

      if (!targetId) {
        // Plain span — pass through untouched.
        return <span {...rest}>{children}</span>;
      }

      return <MentionChip targetId={targetId} displayName={mentionDisplayName(targetId, participantMap)}
        participants={participants} onMentionClick={onMentionClick} />;
    },
    a: (props: any) => {
      const { node: _node, children, href, ...rest } = props;
      const label = getReactNodeText(children);
      if (protectedResourceUrl(href ?? "")) return <AttachmentLink href={href}>{children}</AttachmentLink>;
      if (isDesktopClient() && /^file:\/\//i.test(href ?? "")) {
        return <DesktopWorkspaceFileLink href={href}>{children}</DesktopWorkspaceFileLink>;
      }
      const desktopImOrigin = getDesktopImOrigin();
      const disposition = classifyChatLink(href ?? "", window.location.href, desktopImOrigin);
      if (disposition === "unsupported") {
        return <span className="im-md-link-unsupported">{children}</span>;
      }
      if (disposition === "system") {
        if (isDesktopClient()) {
          return <DesktopMailLink key={href} {...rest} href={href} className="im-md-link-system">{children}</DesktopMailLink>;
        }
        return <a {...rest} href={href} className="im-md-link-system">{children}</a>;
      }
      const isExternal = disposition === "external";
      const publicBase = getPublicImBaseUrl(window.location.href, desktopImOrigin);
      const isNamedExternal =
        isExternal &&
        !isLabelJustUrl(label, href ?? "", window.location.href) &&
        !isLabelJustUrl(label, href ?? "", publicBase);
      return (
        <TaskGraphLink
          {...rest}
          href={href}
          inlineTaskTag={inlineTaskTag}
          target={isExternal ? "_blank" : undefined}
          rel={isExternal ? "noopener noreferrer" : undefined}
          className={`im-md-link ${isExternal ? "im-md-link--external" : ""}`}
          aria-label={
            isExternal
              ? t("chat.messagePane.linkOpensInNewTab", { label: label || href })
              : undefined
          }
        >
          {children}
          {isNamedExternal && <span className="im-md-link-indicator" aria-hidden="true" />}
        </TaskGraphLink>
      );
    },
    pre: ({ node: _node, ...props }) => (
      <MarkdownCodeBlock {...props} copyLabel={t("chat.messagePane.copyCode")} onCopyCode={onCopyCode} />
    ),
  }), [participantMap, participants, onCopyCode, onMentionClick, inlineTaskTag, t]);

  const streamingBlocks = useMemo(
    () => (streaming ? splitStreamingMarkdownBlocks(content) : null),
    [streaming, content],
  );

  if (streamingBlocks) {
    return (
      <div className="im-md">
        {streamingBlocks.completedBlocks.map((block, index) => (
          <MarkdownBlock key={index} content={block} components={components} />
        ))}
        {streamingBlocks.activeBlock ? (
          <MarkdownBlock key={streamingBlocks.completedBlocks.length} content={streamingBlocks.activeBlock} components={components} />
        ) : null}
      </div>
    );
  }

  return (
    <div className="im-md">
      <MarkdownBlock content={content} components={components} />
    </div>
  );
});

/**
 * Render a text segment that may contain inline mention tags and markdown emphasis.
 * bugfix-358: <mention type="agent"|"user" target_id="X"/> tags are rendered as
 * chip elements showing the current display_name from the participants dictionary.
 */
function renderInlineContent(
  text: string,
  participants: Actor[] | undefined,
  onMentionClick: ((targetId: string, displayName: string, element: HTMLElement) => void) | undefined,
  linkOpensInNewTab: (url: string) => string,
  lang: "zh" | "en",
  enlargeEmoji = false,
): React.ReactNode {
  const participantMap = mentionNameMap(participants);

  const segments = parseMentions(text);
  // Fast path: no mention segments — fall back to markdown-only rendering.
  if (segments.every((s) => s.kind === "text")) {
    return renderInlineMarkdown(text, linkOpensInNewTab, lang, enlargeEmoji);
  }

  return segments.map((seg, idx) => {
    if (seg.kind === "mention") {
      return <MentionChip key={idx} targetId={seg.target_id} displayName={mentionDisplayName(seg.target_id, participantMap)}
        participants={participants} onMentionClick={onMentionClick} />;
    }
    // Text segment: apply inline markdown within it
    return <React.Fragment key={idx}>{renderInlineMarkdown(seg.text, linkOpensInNewTab, lang, false)}</React.Fragment>;
  });
}

function tryParseInlineMarkdownLinkAt(
  text: string,
  start: number,
): { label: string; href: string; nextIndex: number } | null {
  if (text[start] !== "[") return null;
  if (start > 0 && text[start - 1] === "!") return null;

  let label = "";
  let i = start + 1;
  let closedLabel = false;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "[" || ch === "\n" || ch === "\r") return null;
    if (ch === "\\" && i + 1 < text.length) {
      const next = text[i + 1]!;
      if (next === "\\" || next === "[" || next === "]") {
        label += next;
        i += 2;
        continue;
      }
    }
    if (ch === "]") {
      closedLabel = true;
      i += 1;
      break;
    }
    label += ch;
    i += 1;
  }
  if (!closedLabel || !label.trim() || text[i] !== "(") return null;

  i += 1;
  const hrefStart = i;
  let parenDepth = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (/\s/.test(ch)) return null;
    if (ch === "(") {
      parenDepth += 1;
      i += 1;
      continue;
    }
    if (ch === ")") {
      if (parenDepth === 0) {
        const href = text.slice(hrefStart, i);
        if (!href) return null;
        return { label, href, nextIndex: i + 1 };
      }
      parenDepth -= 1;
      i += 1;
      continue;
    }
    i += 1;
  }
  return null;
}

function isRenderableHumanMarkdownHref(href: string, desktopImOrigin: string | null): boolean {
  if (protectedResourceUrl(href)) return true;
  if (resolveInAppImRoute(href, window.location.href, desktopImOrigin) !== null) return true;
  if (/^https?:\/\/[^/\s]+/i.test(href)) {
    return classifyChatLink(href, window.location.href, desktopImOrigin) !== "unsupported";
  }
  return false;
}

function renderInlineLinkElement(
  label: string,
  href: string,
  key: string,
  linkOpensInNewTab: (url: string) => string,
  desktopImOrigin: string | null,
) {
  if (protectedResourceUrl(href)) {
    return <AttachmentLink key={key} href={href}>{label}</AttachmentLink>;
  }
  const disposition = classifyChatLink(href, window.location.href, desktopImOrigin);
  if (disposition === "unsupported") {
    return <span key={key} className="im-md-link-unsupported">{label}</span>;
  }
  const isExternal = disposition === "external";
  const publicBase = getPublicImBaseUrl(window.location.href, desktopImOrigin);
  const isNamedExternal =
    isExternal &&
    !isLabelJustUrl(label, href, window.location.href) &&
    !isLabelJustUrl(label, href, publicBase);
  return (
    <TaskGraphLink
      key={key}
      href={href}
      target={isExternal ? "_blank" : undefined}
      rel={isExternal ? "noopener noreferrer" : undefined}
      className={`im-md-link ${isExternal ? "im-md-link--external" : ""}`}
      aria-label={isExternal ? linkOpensInNewTab(label || href) : undefined}
    >
      {label}
      {isNamedExternal && <span className="im-md-link-indicator" aria-hidden="true" />}
    </TaskGraphLink>
  );
}

function renderInlineBareUrls(
  text: string,
  keyPrefix: string,
  linkOpensInNewTab: (url: string) => string,
  desktopImOrigin: string | null,
  lang: "zh" | "en",
  enlargeEmoji = false,
) {
  if (!text.includes("://")) {
    return <span key={keyPrefix}>{renderInlineEmojiTextSlice(text, keyPrefix, lang, enlargeEmoji)}</span>;
  }
  const segments = splitBareUrls(text);
  if (segments.length === 1 && segments[0]?.kind === "text") {
    return <span key={keyPrefix}>{renderInlineEmojiTextSlice(text, keyPrefix, lang, enlargeEmoji)}</span>;
  }
  return segments.map((seg, i) => {
    const key = `${keyPrefix}-${i}`;
    if (seg.kind === "text") {
      return <React.Fragment key={key}>{renderInlineEmojiTextSlice(seg.text, key, lang, false)}</React.Fragment>;
    }
    return renderInlineLinkElement(seg.url, seg.url, key, linkOpensInNewTab, desktopImOrigin);
  });
}

function renderInlineTextWithLinks(
  text: string,
  keyPrefix: string,
  linkOpensInNewTab: (url: string) => string,
  lang: "zh" | "en",
) {
  const desktopImOrigin = getDesktopImOrigin();
  if (!text.includes("](")) {
    return renderInlineBareUrls(text, keyPrefix, linkOpensInNewTab, desktopImOrigin, lang, false);
  }
  const nodes: React.ReactNode[] = [];
  let plainStart = 0;
  let i = 0;
  let partIdx = 0;

  const flushPlain = (end: number) => {
    if (end <= plainStart) return;
    const chunk = text.slice(plainStart, end);
    nodes.push(
      <React.Fragment key={`${keyPrefix}-p-${partIdx++}`}>
        {renderInlineBareUrls(chunk, `${keyPrefix}-u-${partIdx}`, linkOpensInNewTab, desktopImOrigin, lang, false)}
      </React.Fragment>,
    );
  };

  while (i < text.length) {
    if (text[i] === "[") {
      const parsed = tryParseInlineMarkdownLinkAt(text, i);
      if (parsed && isRenderableHumanMarkdownHref(parsed.href, desktopImOrigin)) {
        flushPlain(i);
        nodes.push(
          renderInlineLinkElement(
            parsed.label,
            parsed.href,
            `${keyPrefix}-l-${partIdx++}`,
            linkOpensInNewTab,
            desktopImOrigin,
          ),
        );
        i = parsed.nextIndex;
        plainStart = i;
        continue;
      }
    }
    i += 1;
  }
  flushPlain(text.length);
  return nodes;
}

function renderInlineMarkdown(
  text: string,
  linkOpensInNewTab: (url: string) => string,
  lang: "zh" | "en",
  enlargeEmoji = false,
) {
  const desktopImOrigin = getDesktopImOrigin();
  const nodes: React.ReactNode[] = [];
  let plainStart = 0;
  let i = 0;
  let partIdx = 0;

  const flushPlain = (end: number) => {
    if (end <= plainStart) return;
    const chunk = text.slice(plainStart, end);
    const useLarge = enlargeEmoji && plainStart === 0 && end === text.length;
    nodes.push(
      <React.Fragment key={`t-${partIdx++}`}>
        {renderInlineBareUrls(chunk, `u-${partIdx}`, linkOpensInNewTab, desktopImOrigin, lang, useLarge)}
      </React.Fragment>,
    );
  };

  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "`") {
      const close = text.indexOf("`", i + 1);
      if (close > i + 1) {
        flushPlain(i);
        nodes.push(<code key={`c-${partIdx++}`}>{text.slice(i + 1, close)}</code>);
        i = close + 1;
        plainStart = i;
        continue;
      }
    } else if (ch === "*" && text[i + 1] === "*") {
      const close = text.indexOf("**", i + 2);
      if (close > i + 2 && !text.slice(i + 2, close).includes("*")) {
        flushPlain(i);
        nodes.push(
          <strong key={`b-${partIdx++}`}>
            {renderInlineTextWithLinks(text.slice(i + 2, close), `bi-${partIdx}`, linkOpensInNewTab, lang)}
          </strong>,
        );
        i = close + 2;
        plainStart = i;
        continue;
      }
    } else if (ch === "[") {
      const parsed = tryParseInlineMarkdownLinkAt(text, i);
      if (parsed && isRenderableHumanMarkdownHref(parsed.href, desktopImOrigin)) {
        flushPlain(i);
        nodes.push(
          renderInlineLinkElement(
            parsed.label,
            parsed.href,
            `l-${partIdx++}`,
            linkOpensInNewTab,
            desktopImOrigin,
          ),
        );
        i = parsed.nextIndex;
        plainStart = i;
        continue;
      }
    }
    i += 1;
  }
  flushPlain(text.length);
  return nodes;
}

/** Both reading surfaces preserve card actions, attachments, process history and approvals. */
function MessageContents({message, participants, bodyRef, onCopyCode, readOnly, isGroup, interactiveReadOnly,
  submittedMessageId, onSend, onComposeMessage, onCredentialConverged, historyProcess, availableMessageIds, onNavigateMessage,
  onMentionClick}: {
  message: Message;
  participants?: Actor[];
  bodyRef?: React.Ref<HTMLDivElement>;
  onCopyCode?(element:HTMLElement):void;
  readOnly?:boolean;
  isGroup:boolean;
  interactiveReadOnly?:boolean;
  submittedMessageId?:string;
  onSend(input:InteractionReplyInput,key:string):Promise<unknown>;
  onComposeMessage?:MessagePaneProps["onComposeMessage"];
  onCredentialConverged?:MessagePaneProps["onCredentialConverged"];
  historyProcess?: MessagePaneProps["historyProcess"];
  availableMessageIds?:ReadonlySet<string>;
  onNavigateMessage(id:string):void;
  onMentionClick?(targetId:string,displayName:string,element:HTMLElement):void;
}) {
  const {t, i18n} = useTranslation();
  const lang: "zh" | "en" = i18n.language.startsWith("zh") ? "zh" : "en";
  const isHuman = message.sender.type === "user";
  const isAgent = message.sender.type === "agent";
  const [shownAttachments, setShownAttachments] = useState<ReadonlyMap<string, number>>(() => new Map());
  const onAttachmentVisibility = useCallback((url: string, visible: boolean) => {
    setShownAttachments(current => {
      const next = new Map(current);
      const count = (next.get(url) ?? 0) + (visible ? 1 : -1);
      if (count > 0) next.set(url, count);
      else next.delete(url);
      return next;
    });
  }, []);
  const fallbackAttachments = message.attachments?.map((attachment, index) => ({attachment, index}))
    .filter(({attachment}) => !shownAttachments.has(attachment.url));

  const workspaceOwnerAgentId = message.pa_agent_id ?? (isAgent ? message.sender.id : null);
  const extractedRefs = useMemo(
    () => (message.content ? extractMessageReferences(message.content) : { references: [], foldedLines: [] }),
    [message.content],
  );
  const { visibleText, foldedUrls } = useMemo(
    () => splitFoldedMessageContent(message.content ?? "", extractedRefs.foldedLines),
    [message.content, extractedRefs.foldedLines],
  );
  const foldedOnly = Boolean(message.content) && !visibleText && foldedUrls.length > 0;

  const historyMessageId = !message.system_notice && (message.delivery_status === "completed" || message.delivery_status === "sent" ||
    (isHuman && message.delivery_status === "pending")) ? message.id : undefined;
  const enlargeHumanInlineEmoji = Boolean(visibleText) && isHuman && !message.pa_agent_id && !message.attachments?.length && shouldEnlargeInlineEmojis(visibleText);

  return <WorkspaceAgentContext.Provider value={workspaceOwnerAgentId}>
    {message.sticker && !message.content && (
      <StickerMessageBody
        sticker={message.sticker}
        lang={lang}
        bodyRef={bodyRef}
        conversationId={message.conversation_id}
        historyMessageId={historyMessageId}
      />
    )}
    {message.content && (
      <div
        ref={bodyRef}
        data-history-chat={message.conversation_id}
        data-history-message={historyMessageId}
        data-message-selectable={canReplyMessage(message) ? "true" : undefined}
        data-selectable-message-id={message.id}
        className={`chat-message-body${isHuman && !message.pa_agent_id ? " chat-bubble-content" : ""}${enlargeHumanInlineEmoji ? " chat-message-body--emoji-large" : ""}${foldedOnly ? " chat-message-body--folded-only" : ""}`}
      >
        {visibleText && (
          isHuman && !message.pa_agent_id
            ? renderInlineContent(
                visibleText,
                participants,
                onMentionClick,
                (url) => t("chat.messagePane.linkOpensInNewTab", { label: url }),
                lang,
                enlargeHumanInlineEmoji,
              )
            : <MarkdownContent content={visibleText} participants={participants} onCopyCode={onCopyCode} onMentionClick={onMentionClick} streaming={message.delivery_status === "running"} />
        )}
        {foldedUrls.length > 0 && (
          <span className="sr-only">
            {foldedUrls.map((url, idx) => (
              <React.Fragment key={`${url}-${idx}`}>
                {(visibleText || idx > 0) ? <br /> : null}
                <a data-im-bare-url={url} href={url}>{url}</a>
              </React.Fragment>
            ))}
          </span>
        )}
      </div>
    )}
    {extractedRefs.references.length > 0 && (
      <MessageReferenceCards references={extractedRefs.references} />
    )}
    {!!message.task_cards?.length && (
      <MessageTaskCards
        refs={message.task_cards}
        conversationId={message.conversation_id}
        messageId={message.id}
        canWrite={!readOnly}
      />
    )}
    {message.interactive && <React.Suspense fallback={null}><InteractiveCard message={message} readOnly={interactiveReadOnly} isGroup={isGroup} submittedMessageId={submittedMessageId}
      onSend={onSend} onComposeMessage={onComposeMessage} onAttachmentVisibility={onAttachmentVisibility} /></React.Suspense>}
    {message.interaction_reply && <details className="interactive-snapshot" open>
      <summary>{t("chat.interactive.choices")}</summary>
      <dl>{message.interaction_reply.fields.map(field => <React.Fragment key={field.name}>
        <dt>{field.label}</dt><dd>{field.display_value ?? (typeof field.value === 'string' ? field.value : JSON.stringify(field.value))}</dd>
      </React.Fragment>)}</dl>
    </details>}
    {!!fallbackAttachments?.length && (() => {
      const imageItems = fallbackAttachments.filter(({ attachment }) => isRasterImageMime(attachment.content_type));
      const videoItems = fallbackAttachments.filter(({ attachment }) =>
        !isRasterImageMime(attachment.content_type) && isVideoAttachment(attachment.file_name ?? attachment.url, attachment.content_type));
      const fileItems = fallbackAttachments.filter(({ attachment }) =>
        !isRasterImageMime(attachment.content_type) && !isVideoAttachment(attachment.file_name ?? attachment.url, attachment.content_type));
      return (
        <div className="chat-bubble-attachments">
          {imageItems.length > 0 && (
            <div className="chat-bubble-attachment-images">
              {imageItems.map(({ attachment, index }) => (
                <AttachmentChip key={`${attachment.url}:${index}`} attachment={attachment} messageId={message.id} threadRootMessageId={message.thread_root_message_id ?? undefined} />
              ))}
            </div>
          )}
          {videoItems.length > 0 && (
            <div className="chat-bubble-attachment-videos">
              {videoItems.map(({ attachment, index }) => (
                <AttachmentChip key={`${attachment.url}:${index}`} attachment={attachment} messageId={message.id} threadRootMessageId={message.thread_root_message_id ?? undefined} />
              ))}
            </div>
          )}
          {fileItems.length > 0 && (
            <div className={`chat-bubble-attachment-files${fileItems.length === 1 ? " chat-bubble-attachment-files--single" : ""}`}>
              {fileItems.map(({ attachment, index }) => (
                <AttachmentChip key={`${attachment.url}:${index}`} attachment={attachment} messageId={message.id} threadRootMessageId={message.thread_root_message_id ?? undefined} />
              ))}
            </div>
          )}
        </div>
      );
    })()}
    {isAgent &&
      (message.process_summary ||
        (message.tool_calls && message.tool_calls.length > 0) ||
        (message.thinking && message.thinking.length > 0) ||
        (message.background_returns && message.background_returns.length > 0) ||
        (message.reply_process && message.reply_process.length > 0)) && (
        <ToolCallsPanel
          toolCalls={message.tool_calls ?? []}
          thinking={message.thinking}
          backgroundReturns={message.background_returns}
          replyProcess={message.reply_process}
          summary={message.process_summary}
          historyDetail={historyProcess && {
            key: ["chat", "message-process", message.conversation_id, historyProcess.revision, historyProcess.accountId, message.id],
            load: signal => historyProcess.load(message.id, signal)
          }}
          availableMessageIds={availableMessageIds}
          onNavigateMessage={onNavigateMessage}
        />
      )}
    {isAgent && message.delivery_status === "completed" && message.token_usage && (
      <TokenChip usage={message.token_usage} dataTestId={`message-token-chip-${message.id}`} />
    )}
    {isAgent && (message.permission_requests ?? [])
      .filter((req) => req.status !== "resolved")
      .map((req) => (
        <PermissionCard
          key={req.request_id}
          request={req}
          readOnly={readOnly}
          disabled={!!req.agent_id && !(participants ?? []).some(p => p.type === "agent" && p.id === req.agent_id)}
          conversationId={message.conversation_id}
          messageId={message.id}
          onResolved={() => {/* WS event will update the message status */}}
        />
      ))}
    {isAgent && (message.event_source_proposals ?? []).map((proposal) => (
      <EventSourceProposalCard
        key={proposal.proposal_id}
        proposal={proposal}
        readOnly={readOnly}
      />
    ))}
    {isAgent && (message.credential_requests ?? []).map((credReq) => (
      <CredentialRequestCard
        key={credReq.request_id}
        request={credReq}
        readOnly={readOnly}
        onConverged={onCredentialConverged ? (updated) => onCredentialConverged(message.id, updated) : undefined}
      />
    ))}
  </WorkspaceAgentContext.Provider>;
}
