import { desktopWindowEvents } from '@nano/product-contracts/window-bridge';
import { randomUuid } from "../../../random-uuid";
import { ComposerAttachmentButton, handleNativeComposerEnter, useComposerHeight } from "./composer-controls";
import { timelineDividerMessageIds } from "@nano/product-contracts/client-parity";
import { formatHM } from "../message-time";
import { DesktopHistoryRows, restoreDesktopReadingAnchor, useDesktopHistory } from "../desktop-history-view";
import { ThreadColumn } from "./thread-column";
import { ThreadUnreadJumpPill, type UnreadThreadJumpOutcome } from "./thread-unread-jump-pill";
import { CooperationGuide, type CooperationGuideAgent } from "./cooperation-guide";
import { AgentActivityPopover, type AgentActivityAnchor } from "./agent-activity-popover";
import { ActorProfilePopover, type ActorProfileAnchor } from "./actor-profile-popover";
import * as Dialog from "@radix-ui/react-dialog";
import { Check, CheckCheck, Copy, GitFork, ListTodo, ListTree, PanelRight, MessagesSquare, Reply } from "lucide-react";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent
} from "react";
import { Link } from "react-router-dom";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";

import { isDesktopClient } from "../../../desktop/desktop-context";
import { WorkspaceAgentContext } from "../../../desktop/use-desktop-local-agents";
import { DesktopWorkspaceFileLink } from "../../../desktop/workspace-path-actions";
import { useTranslation } from "../../../i18n";
import { TaskGraphLink } from "../../tasks/task-graph-link";
import { EventSourceProposalCard } from "./event-source-proposal-card";
import { MessageTaskCards } from "./message-task-cards";
import {
  classifyChatLink,
  extractCodeText,
  isLabelJustUrl,
  isNativeInteractiveTarget,
  resolveContextMenuModality,
  serializeMessageBody,
  shouldKeepNativeContextMenu,
  type ContextMenuContextFacts,
  type RecentPointerRecord
} from "./message-content-policy";
import { AttachmentLink } from "../attachments/attachment-link";
import { protectedResourceUrl } from "./message-image";
import { ComposerAttachmentCard, useUploadRetryClock } from "../attachments/composer-attachment-card";
import { AttachmentChip, isRasterImageMime } from "../attachments/attachment-chip";
import { AttachmentDropzone } from "../attachments/attachment-dropzone";
import { AttachmentUploadError, pasteComposerImages, uploadOneAttachment } from "../attachments/use-attachment-upload";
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
import { Avatar, AvatarIdentities, directAvatarId, GroupAvatar } from "./avatar";
import { MENTION_RE, reconstructWireContent, parseMentions, mentionPlainText, plainPreviewText, mentionNameMap, mentionDisplayName } from "./mention-parser";
import { MentionPicker } from "./mention-picker";
import { DirectConversationMenu } from "./direct-conversation-menu";
import { NodeChip } from "./node-chip";
import { nodeUpdateLabel } from "../../settings/nodes/node-update-panel";
import type { NodeUpdateView } from '../../settings/im-settings-api';
import { PermissionCard } from "./permission-card";
import { SlashPicker } from "./slash-picker";
import {
  matchSlashTrigger,
  type SlashCandidate,
  type SlashCommandCandidate,
  type SlashSkillCandidate,
} from "./slash-candidates";
import { TokenChip } from "./token-chip";
import { formatDuration, ToolCallsPanel } from "./tool-calls-panel";
import { remarkMention } from "./remark-mention";
import { formatSystemNotice } from "../system-notice";
import type { Contact } from "../contacts-api";
import { MessageImage, messageImageUrlTransform } from "./message-image";
import { PersonPopover, type PersonPopoverAnchor } from "./person-popover";
import {
  editComposerDraft,
  useComposerDraft,
  persistDesktopComposerDrafts,
  EMPTY_COMPOSER_SNAPSHOT,
  threadDraftKey,
  writeComposerSnapshot,
  composerStoreFor,
  type ComposerUpload,
  type ComposerSnapshot
} from "./composer-draft-store";

import {
  consumeOptimisticForReedit,
  deleteOptimisticSend,
  enqueueOptimisticSend,
  hydrateOptimisticSends,
  reconcileConfirmedMessages,
  registerOptimisticCallbacks,
  retryOptimisticSend,
  syncOptimisticConversationKind,
  useOptimisticSends,
  visualMessageKey,
  type OptimisticSendItem,
} from "../optimistic-send-store";
import {
  OptimisticFailedContextMenu,
  OptimisticStatusSlot,
  ReeditConflictDialog,
  optimisticItemToMessage,
} from "./optimistic-send-bubble";

import { lazyWithChunkRecovery } from "../../../app/lazy-chunk-recovery";

const InteractiveCard = lazyWithChunkRecovery(() => import("../interactive/interactive-card").then(module => ({default: module.InteractiveCard})));
import type { InteractionReplyInput } from "../interactive/types";

export type { ComposerSnapshot };

export interface ReadingPosition {
  anchorId: string;
  offset: number;
  latestId: string;
  latestAt: number;
}

export interface MessagePaneProps {
  readingPositions?: Map<string, ReadingPosition>;
  initialHistoryStatus?: React.ReactNode;
  savedTopicLinks?: React.ReactNode;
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
  draftSeed?: { id: string; conversationId?: string; text: string; replace?: boolean; focusOnly?: boolean } | null;
  mentionSeed?: { id: string; conversationId: string; userId: string; displayName: string } | null;
  onMentionSeedConsumed?: () => void;
  contacts?: Contact[];
  onStartDirectChat?(contact: Contact): Promise<void> | void;
  /** feat-430: enabled skills for this conversation's agent(s), for the slash picker. */
  slashSkills?: SlashSkillCandidate[];
  /** feat-517: authoritative dynamic commands supplied by the active Agent runtime. */
  slashCommands?: SlashCommandCandidate[];
  nodeName?: string | null;
  nodeStatus?: "online" | "offline";
  nodeId?: string | null;
  nodeUpdate?: NodeUpdateView;
  /** Mobile navigation and touch-sized conversation actions. */
  isMobile?: boolean;
  onSend(text: string, attachments: Attachment[], interactionReply?: InteractionReplyInput, idempotencyKey?: string, replyToMessageId?: string): void | Promise<void | Message>;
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
}

const NEAR_BOTTOM_PX = 80;

/**
 * Build the overlay mirror nodes for the composer textarea.
 *
 * bugfix-358 (composer): textarea 现在装可见形式 `@DisplayName`(不是 wire XML),
 * 字符宽度与视觉一致, IME 输入框光标定位自然对齐。mirror 仅做 `@word` 高亮装饰。
 * wire 转换(可见 → `<mention/>` XML)在 commit() send 前根据 draftMentions 状态完成。
 */
function buildMirrorNodes(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const MENTION_HIGHLIGHT_RE = /@[\w一-龥][^\s@]*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = MENTION_HIGHLIGHT_RE.exec(text)) !== null) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    nodes.push(<mark key={m.index} className="chat-composer-mention-highlight">{m[0]}</mark>);
    last = m.index + m[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  // Mirror needs a trailing zero-width space so the last line has correct height.
  nodes.push("​");
  return nodes;
}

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
  readingPositions,
  initialHistoryStatus,
  savedTopicLinks,
  historyProcess,
  collaborationContent,
  lifecycleNotice,
  headerActions,
  focusMessageId,
  initialThreadId,
  directReadThroughId,
  threadMessageId,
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
  mentionSeed = null,
  onMentionSeedConsumed,
  contacts,
  onStartDirectChat,
  onComposeMessage,
  slashSkills = [],
  slashCommands = [],
  nodeName,
  nodeStatus = "offline",
  nodeId,
  nodeUpdate,
  isMobile = false,
  onSend,
  useDirectOutbox = false,
  onRecovered,
  onSendFailure,
  onBack,
  onOpenConfig,
  onJoin,
  onOpenTasks,
  tasksOpen,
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
  const renderedTimeline = useMemo(() => (timeline ?? (messagesProp ?? []).map(message => ({ type: "message" as const, message })))
    .filter(item => item.type !== "message" || !item.message.thread_root_message_id), [timeline, messagesProp]);
  const messages = useMemo(() => renderedTimeline.flatMap(item => item.type === "message" ? [item.message] : []), [renderedTimeline]);
  const canStartThread = (message: Message) => !conversation.external_source && conversation.can_write !== false && canReply(message) &&
    (message.sender.type !== "agent" || message.delivery_status === "completed");
  const timeDividers = timelineTimeDividers(renderedTimeline, i18n.language);
  const anchoredMessageIds = new Set(messages.map((message) => message.id));
  const {session:desktopHistory} = useDesktopHistory();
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
  const submittedMessages = new Map(messages.filter(m => (m.sender.id === selfUserId || m.sender_user_id === selfUserId) && m.interaction_reply).map(m => [m.interaction_reply!.source_message_id, m.id]));
  const replacedIds = new Set(messages.flatMap(m => m.interactive?.supersedes_message_id ? [m.interactive.supersedes_message_id] : []));

  const composerSnapshots = composerStore ?? composerStoreFor(selfUserId);
  const { snapshot, readDraft } = useComposerDraft(composerSnapshots, conversation.id);
  const { draft, draftMentions, replyTo, pending, uploads = [], slashDismissed } = snapshot;
  const editDraft = useCallback((patch: Partial<ComposerSnapshot>) =>
    editComposerDraft(composerSnapshots, conversation.id, patch), [composerSnapshots, conversation.id]);
  const [openThreadId, setOpenThreadId] = useState<string | null>(initialThreadId ?? null);
  useEffect(() => { setOpenThreadId(initialThreadId ?? null); }, [initialThreadId]);
  function openThread(id: string) {
    setOpenThreadId(id);
    onOpenThread?.(id);
  }
  const failed = uploads.filter(item => item.status === "failed");
  const uploading = uploads.filter(item => item.status === "queued" || item.status === "uploading").length;
  const retryClock = useUploadRetryClock(uploads);
  const currentOwnerRef = useRef(selfUserId);
  currentOwnerRef.current = selfUserId;
  const onRecoveredRef = useRef(onRecovered);
  onRecoveredRef.current = onRecovered;
  const onSendRef = useRef(onSend);
  onSendRef.current = onSend;
  const onSendFailureRef = useRef(onSendFailure);
  onSendFailureRef.current = onSendFailure;
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const mirrorRef = useRef<HTMLDivElement | null>(null);
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const messageListRef = useRef<HTMLDivElement | null>(null);
  const slashWrapRef = useRef<HTMLDivElement | null>(null);
  const historyWasLoadingRef = useRef(false);
  const historyAnchorRef = useRef<{
    messageId: string;
    scrollTop: number;
    scrollHeight: number;
  } | null>(null);
  const skipNextMessageAutoScrollRef = useRef(false);
  const returnPosition = useRef(readingPositions?.get(conversation.id));
  const oldestRequestedForReturn = useRef<string | undefined>(undefined);
  const lastMessageIdRef = useRef<string | null>(null);
  const nearBottomRef = useRef(true);
  const lastReadRef = useRef<string | null>(null);
  const forceScrollToBottomRef = useRef(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [pendingReeditKey, setPendingReeditKey] = useState<string | null>(null);
  const [optimisticMenu, setOptimisticMenu] = useState<{ key: string; anchor: { x: number; y: number } } | null>(null);
  const optimisticLongPressRef = useRef<number | null>(null);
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
    bodyElement: HTMLElement | null;
    anchor: { x: number; y: number };
    trigger: HTMLElement | null;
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
  const onMentionSeedConsumedRef = useRef(onMentionSeedConsumed);
  onMentionSeedConsumedRef.current = onMentionSeedConsumed;

  const insertPersonMention = useCallback((userId: string, displayName: string, rootId?: string) => {
    const id = rootId ? threadDraftKey(conversation.id, rootId) : conversation.id;
    const base = composerSnapshots.get(id) ?? EMPTY_COMPOSER_SNAPSHOT;
    const label = `@${displayName}`;
    const prefix = base.draft && !/\s$/.test(base.draft) ? `${base.draft} ` : base.draft;
    const draft = `${prefix}${label} `;
    const draftMentions = [...base.draftMentions, { label, type: "user" as const, target_id: userId }];
    if (rootId) writeComposerSnapshot(composerSnapshots, id, { ...base, draft, draftMentions, revision: randomUuid() }, conversation.id);
    else editDraft({ draft, draftMentions, slashDismissed: false });
    requestAnimationFrame(() => {
      const el = rootId ? document.querySelector<HTMLTextAreaElement>(".chat-thread-column textarea") : composerRef.current;
      el?.focus();
      el?.setSelectionRange(draft.length, draft.length);
    });
  }, [composerSnapshots, conversation.id, editDraft]);

  useEffect(() => {
    if (!mentionSeed || mentionSeed.conversationId !== conversation.id) return;
    insertPersonMention(mentionSeed.userId, mentionSeed.displayName);
    onMentionSeedConsumedRef.current?.();
  }, [mentionSeed?.id, mentionSeed?.conversationId, conversation.id, insertPersonMention]);

  useEffect(() => {
    if (!draftSeed) return;
    if (draftSeed.conversationId && draftSeed.conversationId !== conversation.id) return;
    if (!draftSeed.focusOnly) {
      editDraft({ draft: draftSeed.text, draftMentions: [], slashDismissed: false, ...(draftSeed.replace ? { pending: [], uploads: [] } : {}) });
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
      const shouldRestoreFocus = reason !== "copy-success" || trigger?.isConnected === true;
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
    if (!activeMessageAction) return;
    if (!messages.find((m) => m.id === activeMessageAction.messageId)) {
      closeActionSurface("dismiss");
    }
  }, [activeMessageAction, messages, closeActionSurface]);

  const showCopyNotice = useCallback((kind: "success" | "error") => {
    noticeTokenRef.current += 1;
    const token = noticeTokenRef.current;
    const generation = conversationGenerationRef.current;
    const message = kind === "success"
      ? t("chat.messagePane.copySuccess")
      : t("chat.messagePane.copyError");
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
    surfaceToken?: number;
  }) => {
    if (payload.conversationId !== conversation.id) return;
    const currentGeneration = conversationGenerationRef.current;

    const target = payload.codeElement ?? payload.bodyElement;
    if (!target) return;
    if (!target.isConnected) return;

    const text = payload.codeElement
      ? extractCodeText(payload.codeElement)
      : serializeMessageBody(payload.bodyElement!);

    const writeText = navigator.clipboard?.writeText;
    if (!writeText) {
      attemptTokenRef.current += 1;
      const attemptToken = attemptTokenRef.current;
      latestCopyAttemptRef.current = { attemptToken, conversationGeneration: currentGeneration, surfaceToken: payload.surfaceToken ?? null };
      publishCopyResult(attemptToken, "error", payload.surfaceToken ?? null);
      return;
    }

    attemptTokenRef.current += 1;
    const attemptToken = attemptTokenRef.current;
    latestCopyAttemptRef.current = { attemptToken, conversationGeneration: currentGeneration, surfaceToken: payload.surfaceToken ?? null };

    writeText
      .call(navigator.clipboard, text)
      .then(() => publishCopyResult(attemptToken, "success", payload.surfaceToken ?? null))
      .catch(() => publishCopyResult(attemptToken, "error", payload.surfaceToken ?? null));
  }, [conversation.id, publishCopyResult]);

  function requestMessageMenu(payload: {
    messageId: string;
    bodyElement: HTMLElement | null;
    x: number;
    y: number;
    trigger: HTMLElement | null;
  }) {
    if (payload.trigger?.isConnected !== true) return;
    if (payload.bodyElement !== null && !payload.bodyElement.isConnected) return;
    surfaceTokenRef.current += 1;
    const next: ActiveMessageAction = {
      surfaceToken: surfaceTokenRef.current,
      conversationId: conversation.id,
      messageId: payload.messageId,
      bodyElement: payload.bodyElement,
      anchor: { x: payload.x, y: payload.y },
      trigger: payload.trigger,
    };
    activeMessageActionRef.current = next;
    setActiveMessageAction(next);
  }

  function replyToMessage(message:Message) {
    if (composerBusy || conversation.can_write === false) return;
    closeActionSurface("branch");
    editDraft({ replyTo: {message_id:message.id,sender:message.sender,content:message.content,attachments:message.attachments} });
    requestAnimationFrame(()=>composerRef.current?.focus());
  }

  const kind = classifyConversationKind(conversation);
  const isGroup = conversation.type === "group";
  const mentionMatch = isGroup ? MENTION_RE.exec(draft) : null;
  const mentionQuery = mentionMatch?.[1] ?? null;
  const directControlCommand = /^\/(?:stop|new|compact)$/.test(draft.trim());

  // feat-430: slash picker triggers only at the START of the composer (决策 6) and
  // never simultaneously with the @ mention picker. Available in single and group chats.
  const slashMatch =
    mentionQuery === null && !slashDismissed && !directControlCommand
      ? matchSlashTrigger(draft)
      : null;
  const maxComposerRows = isMobile ? 4 : 5;
  const composerRows = Math.min(
    maxComposerRows,
    draft.split("\n").length
  );

  useComposerHeight(composerRef, draft, conversation.can_write !== false && !(isMobile && openThreadId));

  function changeDraft(next: string) {
    editDraft({ draft: next, slashDismissed: false });
  }

  const placeholder = isGroup
    ? t("chat.messagePane.placeholderGroup", { title: conversation.title })
    : t("chat.messagePane.placeholderDirect", { title: conversation.title });

  function commit(onlyText = false) {
    if (conversation.can_write === false || conversation.dissolved_at) return;
    const sourceConversationId = conversation.id;
    const submittedDraft = readDraft();
    const files = submittedDraft.uploads ?? [];
    if (files.some(file => file.status === "queued" || file.status === "uploading" || (!onlyText && file.status === "failed"))) return;
    const wireContent = reconstructWireContent(submittedDraft.draft.trim(), submittedDraft.draftMentions);
    const submittedAttachments = onlyText ? [] : submittedDraft.pending;
    if (!wireContent && !submittedAttachments.length) return;
    forceScrollToBottomRef.current = true;
    const submittedUrls = new Set(submittedAttachments.map(item => item.url));
    enqueueOptimisticSend({
      userId: optimisticOwner,
      conversationId: sourceConversationId,
      isDirectChat: conversation.type === "direct",
      text: wireContent,
      displayDraft: submittedDraft.draft.trim(),
      draftMentions: submittedDraft.draftMentions,
      attachments: submittedAttachments,
      replyTo: submittedDraft.replyTo,
      draftSnapshot: submittedDraft,
      ...(useDirectOutbox
        ? {}
        : {
            customSend: async args => {
              const sendArgs: Parameters<typeof onSend> = [args.text, args.attachments, undefined, args.idempotencyKey];
              if (args.replyToMessageId) sendArgs.push(args.replyToMessageId);
              const result = await onSendRef.current(...sendArgs);
              return result ?? undefined;
            },
          }),
    });
    // 0ms composer release: keep only unsubmitted failed-upload items when sending text only.
    writeComposerSnapshot(composerSnapshots, sourceConversationId, {
      ...submittedDraft,
      replyTo: undefined,
      draft: "",
      draftMentions: [],
      slashDismissed: false,
      revision: randomUuid(),
      pending: submittedDraft.pending.filter(item => !submittedUrls.has(item.url)),
      uploads: submittedDraft.uploads?.filter(item => !item.attachment || !submittedUrls.has(item.attachment.url)),
    });
  }

  function applyReeditOptimistic(itemKey: string) {
    const payload = consumeOptimisticForReedit(optimisticOwner, itemKey);
    if (!payload) return;
    writeComposerSnapshot(composerSnapshots, conversation.id, {
      draft: payload.displayDraft,
      draftMentions: payload.draftMentions,
      pending: payload.attachments,
      uploads: [],
      replyTo: payload.replyTo,
      slashDismissed: false,
      revision: randomUuid(),
    });
    requestAnimationFrame(() => composerRef.current?.focus());
  }

  function handleReeditOptimistic(itemKey: string) {
    const current = readDraft();
    const hasConflict = Boolean(
      current.draft.trim()
      || current.pending.length > 0
      || (current.uploads?.length ?? 0) > 0,
    );
    if (hasConflict) {
      setPendingReeditKey(itemKey);
      return;
    }
    applyReeditOptimistic(itemKey);
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void commit();
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (handleNativeComposerEnter(e, isMobile)) return;
    if (mentionQuery !== null && e.key === "Escape") {
      e.preventDefault();
      editDraft({ draft: draft.replace(MENTION_RE, "") });
      return;
    }
    // feat-430: while the slash picker is open it owns Arrow/Enter/Tab/Esc (its own
    // window keydown handler). Here we only stop Enter from sending the raw `/...` text.
    if (slashMatch !== null) {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
      }
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      if (mentionQuery !== null) return;
      e.preventDefault();
      void commit();
    }
  }

  function handleSlashSelect(c: SlashCandidate) {
    // 命令补 `/name `、skill 补 `/skill:name `（尾随空格），光标置末尾、保持焦点（决策 6）。
    let insert = c.kind === "command" ? `/${c.name} ` : `/skill:${c.name} `;
    const target =
      isGroup && c.kind === "command" && c.targetAgentId
        ? mentionCandidates.find((candidate) => candidate.agent_id === c.targetAgentId)
        : undefined;
    const draftMentions = target ? [{ label: `@${target.display_name}`, type: "user" as const, target_id: target.user_id }] : [];
    if (target) insert = `@${target.display_name} ${insert}`;
    editDraft({ draft: insert, draftMentions, slashDismissed: false });
    const el = composerRef.current;
    if (el) {
      el.focus();
      // Defer cursor placement until the controlled value re-renders.
      requestAnimationFrame(() => {
        el.setSelectionRange(insert.length, insert.length);
      });
    }
  }

  function handleMentionSelect(c: MentionCandidate) {
    if (!mentionMatch) return;
    // bugfix-358 (composer): 插入可见形式 `@DisplayName` 而非 XML, 同时旁路记录
    // mention 元数据 (label + target_id + type), commit 时统一替换为 wire XML。
    // 这样 textarea 字符宽度 = 视觉宽度, IME / 光标 / 撤销栈全部自然对齐。
    const label = `@${c.display_name}`;
    const before = draft.slice(0, draft.length - mentionMatch[0].length);
    editDraft({ draft: `${before}${label} `, draftMentions: [...draftMentions, { label, type: "user", target_id: c.user_id }] });
    composerRef.current?.focus();
  }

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

  function removeUpload(item: ComposerUpload) {
    if (conversation.can_write === false || conversation.dissolved_at) return;
    editDraft({ uploads: uploads.filter(file => file.id !== item.id), pending: pending.filter(file => file.url !== item.attachment?.url) });
  }

  function retryUpload(item: ComposerUpload) {
    void uploadFiles([item]);
  }

  function messageRows(): HTMLElement[] {
    const el = messagesContainerRef.current;
    if (!el) return [];
    return Array.from(el.querySelectorAll<HTMLElement>("[data-message-id]"));
  }

  function captureHistoryAnchor() {
    const el = messagesContainerRef.current;
    if (!el) return;
    const rows = messageRows();
    const anchor = rows.find((row) => row.offsetTop >= el.scrollTop) ?? rows[0] ?? null;
    historyAnchorRef.current = anchor
      ? {
        messageId: anchor.dataset.messageId ?? "",
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight
      }
      : null;
  }

  function restoreHistoryAnchor() {
    const el = messagesContainerRef.current;
    const anchor = historyAnchorRef.current;
    if (!el || !anchor) return;
    const row = messageRows().find((candidate) => candidate.dataset.messageId === anchor.messageId);
    if (row) {
      el.scrollTop = row.offsetTop;
    } else {
      el.scrollTop = anchor.scrollTop + (el.scrollHeight - anchor.scrollHeight);
    }
    updateNearBottom();
    skipNextMessageAutoScrollRef.current = true;
    historyAnchorRef.current = null;
  }

  function maybeLoadOlderFromScroll() {
    const el = messagesContainerRef.current;
    if (!el || hasMoreHistory !== true || isLoadingHistory || !onLoadOlder) return;
    const scrollable = el.scrollHeight - el.clientHeight;
    if (scrollable <= 0) return;
    if (el.scrollTop <= scrollable / 3) onLoadOlder();
  }

  function updateNearBottom() {
    const el = messagesContainerRef.current;
    if (!el) return;
    nearBottomRef.current = el.scrollHeight - el.clientHeight - el.scrollTop <= NEAR_BOTTOM_PX;
  }

  function reportReadBoundary() {
    if (!onReadMessage || document.visibilityState === "hidden" || !nearBottomRef.current || (isMobile && openThreadId)) return;
    const id = directReadThroughId ?? [...messages].reverse().find(message => !message.id.includes(":relay:"))?.id;
    if (!id || id === lastReadRef.current) return;
    lastReadRef.current = id;
    onReadMessage(id);
  }

  function handleMessagesScroll() {
    updateNearBottom();
    maybeLoadOlderFromScroll();
    reportReadBoundary();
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
    nearBottomRef.current = !hasFocusedMessage;
    forceScrollToBottomRef.current = false;
    historyWasLoadingRef.current = false;
    historyAnchorRef.current = null;
    skipNextMessageAutoScrollRef.current = false;
  }, [conversation.id, hasFocusedMessage]);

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
    // An empty chat is an introduction to read from the top, not a message stream.
    if (!el || (messages.length === 0 && tailOptimistic.length === 0)) return;
    if (!hasFocusedMessage && restoreDesktopReadingAnchor(desktopHistory,el,conversation.id,null,true)) {
      lastMessageIdRef.current = latest?.id ?? null;
      updateNearBottom();
      returnPosition.current = undefined;
      return;
    }
    if (returnPosition.current) {
      const saved = returnPosition.current;
      if (!hasFocusedMessage && latest?.id === saved.latestId && latestAt <= saved.latestAt) {
        const row = messageRows().find(item => item.dataset.messageId === saved.anchorId);
        if (row) {
          el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - saved.offset;
          lastMessageIdRef.current = saved.latestId;
          updateNearBottom();
          returnPosition.current = undefined;
          return;
        }
        if (hasMoreHistory !== false) {
          // The anchor can be on an older page. Fetch each cursor once during restoration.
          nearBottomRef.current = false;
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
    if (hasFocusedMessage && !forceScrollToBottomRef.current) {
      lastMessageIdRef.current = messages.at(-1)?.id ?? null;
      nearBottomRef.current = false;
      return;
    }
    if (skipNextMessageAutoScrollRef.current) {
      skipNextMessageAutoScrollRef.current = false;
      return;
    }
    if (historyAnchorRef.current) return;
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
    const shouldFollowBottom =
      (isInitialHydration && !hasFocusedMessage)
      || (forceScrollToBottomRef.current && lastMessageChanged && lastMessageIsSelfAuthored)
      || nearBottomRef.current;
    lastMessageIdRef.current = lastMessageId;
    if (shouldFollowBottom) {
      el.scrollTop = el.scrollHeight;
      updateNearBottom();
      reportReadBoundary();
    }
    forceScrollToBottomRef.current = false;
  }, [messages, tailOptimistic, conversation.id, hasFocusedMessage, latestAt, hasMoreHistory, isLoadingHistory]);

  useLayoutEffect(() => {
    const scroller = messagesContainerRef.current;
    const list = messageListRef.current;
    if (!scroller || !list || (messages.length === 0 && tailOptimistic.length === 0) || hasFocusedMessage || typeof ResizeObserver === "undefined") return;

    // Cards and media can grow after the message data has already rendered.
    const observer = new ResizeObserver(() => {
      if (nearBottomRef.current && !historyAnchorRef.current) {
        scroller.scrollTop = scroller.scrollHeight;
      }
    });
    observer.observe(list);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [hasFocusedMessage, messages.length === 0 && tailOptimistic.length === 0]);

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

  // feat-430: clicking outside the slash picker and composer dismisses it while
  // preserving the typed `/` text (spec: Esc / 点面板外关闭).
  const slashOpen = slashMatch !== null;
  useEffect(() => {
    if (!slashOpen) return;
    function onDocMouseDown(e: MouseEvent) {
      const target = e.target as Node;
      if (slashWrapRef.current?.contains(target)) return;
      if (composerRef.current?.contains(target)) return;
      editDraft({ slashDismissed: true });
    }
    document.addEventListener("mousedown", onDocMouseDown);
    return () => document.removeEventListener("mousedown", onDocMouseDown);
  }, [slashOpen, editDraft]);

  const [activityAnchor, setActivityAnchor] = useState<AgentActivityAnchor | null>(null);
  const [actorCardAnchor, setActorCardAnchor] = useState<ActorProfileAnchor | null>(null);
  const [personAnchor, setPersonAnchor] = useState<PersonPopoverAnchor | null>(null);
  const visibleHumansById = useMemo(
    () => new Map((contacts ?? []).filter(c => c.kind === "human" && c.user_id !== selfUserId).map(c => [c.user_id, c])),
    [contacts, selfUserId]
  );
  const interactiveMentionIds = useMemo(
    () => (conversation.external_source || !onStartDirectChat ? undefined : new Set(visibleHumansById.keys())),
    [conversation.external_source, onStartDirectChat, visibleHumansById]
  );
  const closeActivity = useCallback(() => {
    setActivityAnchor(current => {
      current?.element.focus({preventScroll: true});
      return null;
    });
  }, []);
  const closeActorCard = useCallback(() => {
    setActorCardAnchor(null);
  }, []);
  const closePersonPopover = useCallback(() => {
    setPersonAnchor(current => {
      if (current?.element.isConnected) current.element.focus({preventScroll: true});
      return null;
    });
  }, []);
  useEffect(() => {
    setActivityAnchor(null);
    setActorCardAnchor(null);
    setPersonAnchor(null);
  }, [conversation.id]);
  useEffect(() => {
    setActivityAnchor(current => current?.element.isConnected ? current : null);
    setPersonAnchor(current => current?.element.isConnected ? current : null);
  }, [openThreadId]);
  const openActivity = useCallback((next: AgentActivityAnchor) => {
    setActorCardAnchor(null);
    setPersonAnchor(null);
    setActivityAnchor(current => current?.element === next.element ? null : next);
  }, []);
  const openPersonPopover = useCallback((next: PersonPopoverAnchor) => {
    setActivityAnchor(null);
    setActorCardAnchor(null);
    setPersonAnchor(current => current?.element === next.element ? null : next);
  }, []);
  const handleMentionChipClick = useCallback((targetId: string, element: HTMLElement) => {
    if (!visibleHumansById.has(targetId)) return;
    openPersonPopover({ userId: targetId, element });
  }, [visibleHumansById, openPersonPopover]);
  const actorContextRef = useRef({
    globalAgentIds,
    manageableWorkAgentIds,
    selfUserId,
    visibleHumansById,
    externalSource: conversation.external_source,
    hasDirectChat: Boolean(onStartDirectChat),
  });
  actorContextRef.current = {
    globalAgentIds,
    manageableWorkAgentIds,
    selfUserId,
    visibleHumansById,
    externalSource: conversation.external_source,
    hasDirectChat: Boolean(onStartDirectChat),
  };
  const openActorCard = useCallback((actor: Actor, element: HTMLElement) => {
    const {
      globalAgentIds: globals,
      manageableWorkAgentIds: manageable,
      selfUserId: selfId,
      visibleHumansById: visibleHumans,
      externalSource,
      hasDirectChat,
    } = actorContextRef.current;
    if (actor.type === "agent" && !actor.is_deleted && globals.includes(actor.id)) {
      setActorCardAnchor(null);
      setPersonAnchor(null);
      setActivityAnchor(current =>
        current?.element === element
          ? null
          : { agentId: actor.id, name: actor.display_name ?? actor.id, element },
      );
      return;
    }
    const humanId = actor.user_id ?? actor.id;
    if (actor.type !== "agent" && !externalSource && hasDirectChat && humanId && visibleHumans.has(humanId)) {
      setActivityAnchor(null);
      setActorCardAnchor(null);
      setPersonAnchor(current => (current?.element === element ? null : { userId: humanId, element }));
      return;
    }
    setActivityAnchor(null);
    setPersonAnchor(null);
    setActorCardAnchor(current =>
      current?.element === element
        ? null
        : {
            type: actor.type === "agent" ? "agent" : "user",
            id: actor.id,
            userId: actor.user_id,
            name: actor.display_name ?? actor.id,
            role: actor.role,
            avatarVariant: actor.avatar_variant,
            isSelf: Boolean(
              selfId &&
                actor.type !== "agent" &&
                (actor.id === selfId || actor.user_id === selfId),
            ),
            canConfigure: actor.type === "agent" && manageable.includes(actor.id),
            element,
          },
    );
  }, []);

  function eligibleHumanSenderId(m: Message): string | null {
    if (conversation.external_source || !onStartDirectChat) return null;
    if (!(isGroup || conversation.is_observer)) return null;
    if (m.sender.type !== "user") return null;
    if (m.sender.avatar_id?.startsWith("external:")) return null;
    const uid = m.sender_user_id || m.sender.user_id || m.sender.id;
    if (!uid || uid === selfUserId || !visibleHumansById.has(uid)) return null;
    return uid;
  }

  function renderMessageAvatar(message: Message, surface: "timeline" | "thread") {
    const { sender } = message;
    const name = sender.display_name ?? sender.id;
    // The same root message can be visible in both panes at once.
    const anchorKey = `${surface}:${message.id}`;
    const avatar = <span className="chat-bubble-avatar" data-testid={`${surface === "thread" ? "thread-" : ""}message-avatar-${message.id}`}>
      <Avatar id={sender.avatar_id ?? message.sender_user_id} size={30} />
    </span>;

    if (sender.type === "agent" && !message.work_record_deleted && globalAgentIds.includes(sender.id)) {
      return <button type="button" className="chat-agent-activity-trigger"
        aria-label={t("chat.agentActivity.trigger", {name})}
        aria-haspopup="dialog" aria-expanded={activityAnchor?.element.dataset.activityAnchor === anchorKey}
        data-activity-anchor={anchorKey}
        onClick={event => openActivity({agentId: sender.id, name, element: event.currentTarget})}
      >{avatar}</button>;
    }

    const userId = eligibleHumanSenderId(message);
    if (userId) {
      return <button type="button" className="chat-person-popover-trigger"
        aria-label={t("chat.personPopover.trigger", {name})}
        aria-haspopup="dialog" aria-expanded={personAnchor?.element.dataset.personAnchor === anchorKey}
        data-person-anchor={anchorKey}
        onClick={event => openPersonPopover({userId, element: event.currentTarget})}
      >{avatar}</button>;
    }

    return avatar;
  }

  const directAgent = conversation.type === "direct" ? conversation.participants.find(participant =>
    participant.type === "agent" && !participant.is_deleted && globalAgentIds.includes(participant.id)) : undefined;
  const chatActors = useMemo(() => [
    ...messages.map(message => ({ ...message.sender, user_id: message.sender_user_id })),
    ...conversation.participants,
  ], [messages, conversation.participants]);
  const headerAvatar = <Avatar id={directAvatarId(conversation, selfUserId)} size={34}
    status={kind === "direct-agent" ? nodeStatus : null}
  />;

  const agentActivityTrigger = directAgent && (
    <button type="button" className={isMobile ? "chat-pane-title-trigger" : "chat-agent-activity-trigger"}
      aria-label={t("chat.agentActivity.trigger", {name: directAgent.display_name ?? directAgent.id})}
      aria-haspopup="dialog"
      aria-expanded={activityAnchor?.agentId === directAgent.id && activityAnchor.element.dataset.activityAnchor === "header"}
      data-activity-anchor="header"
      onClick={event => openActivity({agentId: directAgent.id, name: directAgent.display_name ?? directAgent.id, element: event.currentTarget})}
    >{isMobile ? conversation.title : headerAvatar}</button>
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
    ? messages.find((m) => m.id === activeSurface.messageId)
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
      if (isMobile) target?.scrollIntoView?.({block: "nearest"});
    });
  }

  return (
    <AvatarIdentities actors={chatActors}>
    <section className={["chat-pane", activeSurface ? "chat-pane--message-actions-open" : "", openThreadId ? "chat-pane--with-thread" : ""].filter(Boolean).join(" ")} aria-label={conversation.title}
      onKeyDown={event => {
        if (!openThreadId || conversation.external_source || event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
        // The window-level slash picker handles Escape in the main composer.
        if (slashOpen && event.target === composerRef.current) return;
        event.preventDefault();
        closeThread();
      }}>
      <div className="chat-pane-main">
      <header className="chat-pane-header">
        {onBack && (
          <button type="button" className="chat-pane-back" onClick={onBack} aria-label="Back">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
              <path d="m12 5-7 7 7 7M5 12h14" />
            </svg>
          </button>
        )}
        {!isMobile && (conversation.type === "group"
          ? <GroupAvatar groupId={conversation.id} size={34} label={t("chat.list.filters.group")} />
          : agentActivityTrigger ?? headerAvatar)}
        <div className="chat-pane-header-body">
          <h2 className="chat-pane-title">{isMobile && agentActivityTrigger ? agentActivityTrigger : conversation.title}</h2>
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

      {conversation.can_write === false && !conversation.is_observer && <div className="tasks-notice"><span>{t(conversation.dissolved_at ? "tasks.history" : conversation.write_blocked_reason === "agent_private" ? "chat.messagePane.agentPrivateNotice" : conversation.write_blocked_reason === "agent_project_restricted" ? "chat.messagePane.agentProjectRestrictedNotice" : "tasks.readOnly")}</span>{conversation.visibility === "public" && !conversation.is_member && !conversation.dissolved_at && <button className="tasks-button" disabled={joining} onClick={() => { setJoining(true); setJoinError(null); void onJoin?.().catch(err => setJoinError(err instanceof Error ? err.message : t("tasks.writeFailed"))).finally(() => setJoining(false)); }}>{t("tasks.join")}</button>}</div>}
      {joinError && <p role="alert" className="tasks-notice">{joinError}</p>}
      <div className="chat-pane-messages-stage">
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
        <div ref={messageListRef} className="chat-pane-message-list">
          {messages.length > 0 && !hasFocusedMessage && <DesktopHistoryRows id={conversation.id} onlineIds={anchoredMessageIds}/>}
          {savedTopicLinks}
          {messages.length === 0 && tailOptimistic.length === 0 && !initialHistoryStatus && cooperationAgent && <CooperationGuide key={conversation.id} agent={cooperationAgent}
            canStart={!composerBusy && !draft.trim() && pending.length === 0 && uploading === 0 && failed.length === 0}
            onStart={text => { editDraft({ draft: text }); composerRef.current?.focus(); }} />}
          {messages.length === 0 && tailOptimistic.length === 0 ? (initialHistoryStatus ?? (cooperationAgent ? null : (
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
              {renderedTimeline.map((item, index) => {
                if (item.type === "agent_config_changed") {
                  return anchoredMessageIds.has(item.before_message_id)
                    ? <ConfigurationBoundaryDivider key={item.id} />
                    : null;
                }
                const m = item.message;
                const renderKey = visualMessageKey(optimisticOwner, m);
                const previous = renderedTimeline[index - 1];
                const repeatedTime = timeDividers.has(m.id) || (previous?.type === "message"
                  && formatHM(previous.message.created_at) === formatHM(m.created_at));
                return (
                  <React.Fragment key={renderKey}>
                    {timeDividers.has(m.id) && (
                      <time dateTime={m.created_at} data-testid="chat-time-divider"
                        className="block my-3 text-center text-xs text-[var(--im-text-muted)]">
                        {timeDividers.get(m.id)}
                      </time>
                    )}
                  <MessageBubble
                      availableMessageIds={anchoredMessageIds}
                    key={renderKey}
                    message={m}
                    repeatedTime={repeatedTime}
                    threadSelected={openThreadId === m.id}
                    historyProcess={historyProcess}
                    selfUserId={selfUserId}
                    workHref={workHrefFor(m)}
                    avatar={renderMessageAvatar(m, "timeline")}
                    onActorClick={openActorCard}
                    interactiveMentionIds={interactiveMentionIds}
                    onMentionClick={conversation.external_source || !onStartDirectChat ? undefined : handleMentionChipClick}
                    conversationId={conversation.id}
                    readOnly={conversation.can_write === false}
                    participants={conversation.participants}
                    isDirectChat={isDirectChat}
                    isGroup={isGroup}
                    showSender={isGroup || Boolean(conversation.is_observer)}
                    agentOnline={agentOnline}
                    onReply={composerBusy ? undefined : replyToMessage}
                    onOpenThread={canStartThread(m) || Boolean(m.thread) ? openThread : undefined}
                    onFork={onFork}
                    forkPending={forkPending}
                    onCopyRequest={requestCopy}
                    onMenuRequest={requestMessageMenu}
                    interactiveReadOnly={conversation.can_write === false || Boolean(m.interactive?.read_only || m.interactive?.superseded_by || replacedIds.has(m.id))}
                    interactiveSubmissionId={submittedMessages.get(m.id)}
                    onComposeMessage={onComposeMessage}
                    onInteractionSend={(input, key) => Promise.resolve(onSend("", [], input, key))}
                  />
                  </React.Fragment>
                );
              })}
              {tailOptimistic.map(item => {
                const selfParticipant = conversation.participants.find(p => p.type === "user" && (p.user_id === selfUserId || p.id === selfUserId));
                const projected = optimisticItemToMessage(item, selfParticipant);
                const isFailed = item.state === "failed_retryable" || item.state === "failed_non_retryable";
                const retryItem = () => retryOptimisticSend(
                  optimisticOwner,
                  item.key,
                  useDirectOutbox
                    ? undefined
                    : async args => {
                      const sendArgs: Parameters<typeof onSend> = [args.text, args.attachments, undefined, args.idempotencyKey];
                      if (args.replyToMessageId) sendArgs.push(args.replyToMessageId);
                      const result = await onSendRef.current(...sendArgs);
                      return result ?? undefined;
                    },
                );
                return (
                  <div
                    key={item.key}
                    id={`chat-message-${item.key}`}
                    data-message-id={item.key}
                    data-optimistic-state={item.state}
                    className="chat-bubble chat-bubble--user chat-bubble--optimistic flex flex-row-reverse gap-2 items-end"
                  >
                    {renderMessageAvatar(projected, "timeline")}
                    <div className="chat-bubble-column flex flex-col min-w-0">
                      <div className="chat-optimistic-bubble-row">
                        <OptimisticStatusSlot
                          item={item}
                          onRetry={retryItem}
                          onReedit={() => handleReeditOptimistic(item.key)}
                        />
                        <div
                          className="chat-bubble-card"
                          data-testid={`message-bubble-${item.key}`}
                          onContextMenu={isFailed ? event => {
                            event.preventDefault();
                            setOptimisticMenu({ key: item.key, anchor: { x: event.clientX, y: event.clientY } });
                          } : undefined}
                          onTouchStart={isFailed ? event => {
                            const touch = event.touches[0];
                            if (!touch) return;
                            const anchor = { x: touch.clientX, y: touch.clientY };
                            if (optimisticLongPressRef.current !== null) window.clearTimeout(optimisticLongPressRef.current);
                            optimisticLongPressRef.current = window.setTimeout(() => {
                              optimisticLongPressRef.current = null;
                              setOptimisticMenu({ key: item.key, anchor });
                            }, 450);
                          } : undefined}
                          onTouchEnd={() => {
                            if (optimisticLongPressRef.current !== null) {
                              window.clearTimeout(optimisticLongPressRef.current);
                              optimisticLongPressRef.current = null;
                            }
                          }}
                          onTouchMove={() => {
                            if (optimisticLongPressRef.current !== null) {
                              window.clearTimeout(optimisticLongPressRef.current);
                              optimisticLongPressRef.current = null;
                            }
                          }}
                        >
                          {projected.reply_to && (
                            <div className="chat-message-quote">
                              <strong>{projected.reply_to.sender.display_name ?? projected.reply_to.sender.id}</strong>
                              <span>{replyPreview(projected.reply_to, conversation.participants, zh)}</span>
                            </div>
                          )}
                          <MessageContents
                            message={projected}
                            onSend={async () => undefined}
                            onNavigateMessage={id => {
                              document.getElementById(`chat-message-${id}`)?.scrollIntoView?.({ block: "center" });
                            }}
                            onCopyCode={codeEl => requestCopy({ conversationId: conversation.id, messageId: item.key, codeElement: codeEl })}
                            participants={conversation.participants}
                            readOnly
                            isGroup={isGroup}
                            interactiveReadOnly
                            availableMessageIds={anchoredMessageIds}
                            interactiveMentionIds={interactiveMentionIds}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </>
          )}
          {collaborationContent}
        </div>
      </div>
      </div>

      {lifecycleNotice}
      {conversation.is_observer && <div className="chat-observer-notice" role="status">
        <strong>{t("chat.messagePane.observerTitle")}</strong>
        <span>{t("chat.messagePane.observerDescription")}</span>
      </div>}
      {conversation.can_write !== false && <form className="chat-pane-composer" onSubmit={handleSubmit}>
        {replyTo && <div className="chat-composer-reply" data-testid="composer-reply">
          <div><strong>{zh ? `回复 ${replyTo.sender.display_name ?? replyTo.sender.id}` : `Reply to ${replyTo.sender.display_name ?? replyTo.sender.id}`}</strong>
          <span>{replyPreview(replyTo,conversation.participants,zh)}</span></div>
          <button type="button" disabled={composerBusy} aria-label={zh?"取消回复":"Cancel reply"} onClick={()=>{editDraft({ replyTo: undefined });composerRef.current?.focus();}}>×</button>
        </div>}
        <AttachmentDropzone className="chat-pane-composer-dropzone" onAdd={handleAdd} disabled={composerBusy}>
          <div className="chat-composer-input">
          {(pending.length > 0 || uploads.length > 0) && <div className="chat-pane-composer-chips">
            {pending.filter(att => !uploads.some(item => item.attachment?.url === att.url)).map(att => (
              <AttachmentChip key={att.url} attachment={att}
                onRemove={() => editDraft({ pending: pending.filter(value => value.url !== att.url) })}
                removeDisabled={composerBusy} />
            ))}
            {uploads.map(item => <ComposerAttachmentCard key={item.id} item={item} busy={composerBusy}
              retryClock={retryClock} onRemove={() => removeUpload(item)} onRetry={() => retryUpload(item)} />)}
          </div>}
          {failed.length > 0 && <div className="chat-composer-attachment-hint">
            <button type="button" disabled={composerBusy || uploading > 0 || !draft.trim()}
              onClick={() => void commit(true)}>{zh ? "仅发送文字" : "Send text only"}</button>
          </div>}
          <div className="chat-pane-composer-row">
            <ComposerAttachmentButton onAdd={handleAdd} disabled={composerBusy} />
            {isGroup && mentionQuery !== null && (
              <MentionPicker
                candidates={mentionCandidates}
                query={mentionQuery}
                onSelect={handleMentionSelect}
                onClose={() => editDraft({ draft: draft.replace(MENTION_RE, "") })}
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
                  onSelect={handleSlashSelect}
                  onClose={() => editDraft({ slashDismissed: true })}
                />
              </div>
            )}
            <div className="chat-composer-highlight-wrapper">
              <div
                ref={mirrorRef}
                className="chat-composer-highlight-mirror"
                aria-hidden="true"
              >
                {buildMirrorNodes(draft)}
              </div>
              <textarea
                ref={composerRef}
                value={draft}
                onChange={(e) => changeDraft(e.target.value)}
                onKeyDown={handleKeyDown}
                enterKeyHint={isMobile ? "enter" : undefined}
                onPaste={event => { if (!composerBusy) pasteComposerImages(event, handleAdd); }}
                disabled={composerBusy}
                onScroll={() => {
                  if (mirrorRef.current && composerRef.current) {
                    mirrorRef.current.scrollTop = composerRef.current.scrollTop;
                  }
                }}
                placeholder={placeholder}
                title={isMobile ? undefined : t(isGroup ? "chat.messagePane.helpDesktopGroup" : "chat.messagePane.helpDesktop")}
                rows={composerRows}
                className="chat-pane-composer-input chat-composer-highlight-input"
              />
            </div>
            <button
              type="submit"
              className="chat-pane-composer-send"
              disabled={composerBusy || uploading > 0 || failed.length > 0 || (!draft.trim() && pending.length === 0)}
              aria-label="Send"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 19V5m-6 6 6-6 6 6" />
              </svg>
            </button>
          </div>
          </div>
        </AttachmentDropzone>
      </form>}

      {activityAnchor && globalAgentIds.includes(activityAnchor.agentId) && <AgentActivityPopover
        key={activityAnchor.agentId} anchor={activityAnchor} nodeName={agentNodeNames[activityAnchor.agentId] ?? (activityAnchor.agentId === directAgent?.id ? nodeName : null)} canConfigure={manageableWorkAgentIds.includes(activityAnchor.agentId)} onClose={closeActivity} />}
      {actorCardAnchor && <ActorProfilePopover
        key={`${actorCardAnchor.type}:${actorCardAnchor.id}`} anchor={actorCardAnchor} onClose={closeActorCard} />}
      {personAnchor && visibleHumansById.has(personAnchor.userId) && onStartDirectChat && (() => {
        const fromThread = Boolean(personAnchor.element.closest(".chat-thread-column"));
        return (
          <PersonPopover
            key={personAnchor.userId}
            anchor={personAnchor}
            contact={visibleHumansById.get(personAnchor.userId)!}
            contacts={contacts ?? []}
            canMention={
              isGroup
              && !conversation.external_source
              && conversation.can_write !== false
              && !conversation.dissolved_at
              && (fromThread ? Boolean(openThreadId) : !composerBusy)
              && conversation.participants.some(p => !p.is_deleted && p.type === "user" && (p.user_id ?? p.id) === personAnchor.userId)
            }
            onMessage={onStartDirectChat}
            onMention={contact =>
              fromThread && openThreadId
                ? insertPersonMention(contact.user_id, contact.display_name, openThreadId)
                : insertPersonMention(contact.user_id, contact.display_name)
            }
            onClose={closePersonPopover}
          />
        );
      })()}
      {/* feat-484-M1: single pane-level copy snackbar / live region. */}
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

      {/* Message actions are shared by mouse, keyboard and touch. */}
      {activeSurface && activeMessage && (
        <ContextMenu
          anchor={activeSurface.anchor}
          onClose={dismissActionSurface}
        >
          <MessageActionList
            message={activeMessage}
            workHref={workHrefFor(activeMessage)}
            onOpenWork={dismissActionSurface}
            onReply={conversation.can_write !== false && !composerBusy && canReply(activeMessage) ? ()=>replyToMessage(activeMessage) : undefined}
            onOpenThread={canStartThread(activeMessage) ? () => { openThread(activeMessage.id); dismissActionSurface(); } : undefined}
            copyAvailable={activeSurface.bodyElement !== null}
            readOnly={conversation.can_write === false}
            isDirectChat={isDirectChat}
            agentOnline={agentOnline}
            forkPending={forkPending}
            surface="context-menu"
            onCopy={() =>
              requestCopy({
                conversationId: activeSurface.conversationId,
                messageId: activeSurface.messageId,
                bodyElement: activeSurface.bodyElement ?? undefined,
                surfaceToken: activeSurface.surfaceToken,
              })
            }
            onFork={() => {
              closeActionSurface("branch");
              onFork?.(activeSurface.messageId);
            }}
          />
        </ContextMenu>
      )}

      </div>
      {openThreadId && !conversation.external_source && (
        <ThreadColumn key={openThreadId} composerStore={composerSnapshots} conversation={conversation} rootId={openThreadId}
          targetId={openThreadId === initialThreadId ? threadMessageId : null} selfUserId={selfUserId}
          mentionCandidates={mentionCandidates} isMobile={isMobile} onRead={onReadMessage}
          renderAvatar={message => renderMessageAvatar(message, "thread")}
          renderQuote={quote => replyPreview(quote, conversation.participants, zh)}
          renderBody={(message, sendCard, submittedMessageId, locate) => <MessageContents message={message}
            participants={conversation.participants} onActorClick={openActorCard} readOnly={conversation.can_write===false} isGroup={isGroup}
            interactiveReadOnly={conversation.can_write===false || Boolean(message.interactive?.read_only || message.interactive?.superseded_by)}
            submittedMessageId={submittedMessageId} onSend={sendCard} historyProcess={historyProcess}
            onComposeMessage={onComposeMessage} onNavigateMessage={locate}
            interactiveMentionIds={interactiveMentionIds}
            onMentionClick={conversation.external_source || !onStartDirectChat ? undefined : handleMentionChipClick} />}
          renderSystemNotice={message => (
            <SystemNoticeBody
              message={message}
              isDirectChat={!isGroup}
              participants={conversation.participants}
              onActorClick={openActorCard}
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
                  if (args.replyToMessageId) sendArgs.push(args.replyToMessageId);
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
        onCancel={() => setPendingReeditKey(null)}
        onConfirm={() => {
          const key = pendingReeditKey;
          setPendingReeditKey(null);
          if (key) applyReeditOptimistic(key);
        }}
      />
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

function canReply(message:Message):boolean {
  return message.sender.type !== 'system' && ['completed','sent','pending'].includes(message.delivery_status);
}

function plainQuoteText(content:string,participants:Actor[]|undefined,zh:boolean):string {
  return mentionPlainText(content, mentionNameMap(participants))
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

function replyPreview(reply:ReplyReference,participants:Actor[]|undefined,zh:boolean):React.ReactNode {
  const text=plainQuoteText(reply.content,participants,zh);
  return text ? text.slice(0,180)
    : reply.attachments.map(attachment=>attachment.file_name || (isRasterImageMime(attachment.content_type) ? (zh?'[图片]':'[Image]') : (zh?'[文件]':'[File]'))).join(' · ') || (zh?'[消息]':'[Message]');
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
const MD_REMARK_PLUGINS = [remarkGfm, remarkMention, remarkBreaks];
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

function MessageActionList({
  message,
  copyAvailable = true,
  readOnly = false,
  isDirectChat = false,
  agentOnline = false,
  forkPending = false,
  surface = "context-menu",
  workHref,
  onOpenWork,
  onCopy,
  onFork,
  onReply,
  onOpenThread,
}: {
  message: Message;
  copyAvailable?: boolean;
  readOnly?: boolean;
  isDirectChat?: boolean;
  agentOnline?: boolean;
  forkPending?: boolean;
  surface?: "toolbar" | "context-menu";
  workHref?: string;
  onOpenWork?: () => void;
  onReply?: () => void;
  onOpenThread?: () => void;
  onCopy: () => void;
  onFork: () => void;
}) {
  const { t } = useTranslation();
  const isAgent = message.sender.type === "agent";
  const forkEligible =
    !readOnly &&
    isAgent &&
    message.delivery_status === "completed" &&
    isDirectChat &&
    Boolean(message.kernel_message_id);

  const forkAvailable = forkEligible && agentOnline && !forkPending;
  const forkReason = forkEligible
    ? forkPending
      ? t("chat.messagePane.branchPending")
      : agentOnline
        ? null
        : t("chat.messagePane.branchOffline")
    : null;

  function handleFork() {
    if (forkAvailable) {
      onFork();
    }
  }

  const layout = surface === "toolbar" ? "horizontal" : "vertical";
  const itemRole = surface === "context-menu" ? "menuitem" : undefined;
  const isCompact = surface !== "toolbar";
  const workLabel = t("chat.messagePane.viewReplyWork");

  return (
    <div className={`chat-message-actions chat-message-actions--${layout}`} role="group" aria-label={t("chat.messagePane.messageActions")} data-testid={`message-actions-${message.id}`}>
      {onReply && <button type="button" role={itemRole} className="chat-message-action" data-testid={`message-reply-${message.id}`}
        onClick={onReply} aria-label={t('chat.messagePane.reply','回复')} title={t('chat.messagePane.reply','回复')}>
        {surface === 'toolbar' ? <Reply size={16} strokeWidth={1.8} aria-hidden="true" /> : t('chat.messagePane.reply','回复')}
      </button>}
      {onOpenThread && !message.thread_root_message_id && <button type="button" role={itemRole} className="chat-message-action" data-testid={`message-thread-${message.id}`}
        onClick={onOpenThread} aria-label={t('chat.messagePane.thread')} title={t('chat.messagePane.thread')}>
        {surface === 'toolbar' ? <MessagesSquare size={16} strokeWidth={1.8} aria-hidden="true" /> : t('chat.messagePane.thread')}
      </button>}
      {copyAvailable && (
        <button
          type="button"
          role={itemRole}
          className="chat-message-action chat-message-action--copy"
          data-testid={`message-copy-${message.id}`}
          onClick={onCopy}
          aria-label={t("chat.messagePane.copyMessage")}
          title={t("chat.messagePane.copyMessage")}
        >
          {surface === "toolbar" ? <Copy size={16} strokeWidth={1.8} aria-hidden="true" /> : t("chat.messagePane.copyMessage")}
        </button>
      )}
      {forkEligible && (
        <button
          type="button"
          role={itemRole}
          className="chat-message-action chat-message-action--branch"
          data-testid={`message-branch-${message.id}`}
          onClick={handleFork}
          aria-disabled={!forkAvailable}
          aria-label={t("chat.messagePane.branchFromHere")}
          title={forkReason ?? t("chat.messagePane.branchFromHere")}
        >
          {surface === "toolbar" ? <GitFork size={16} strokeWidth={1.8} aria-hidden="true" /> : t("chat.messagePane.branchFromHere")}
          {isCompact && forkReason && (
            <span className="chat-message-action-reason">{forkReason}</span>
          )}
        </button>
      )}
      {workHref && (
        <Link
          to={workHref}
          role={itemRole}
          className="chat-message-action"
          onClick={onOpenWork}
          aria-label={workLabel}
          title={isCompact ? undefined : workLabel}
        >
          {isCompact ? workLabel : <ListTree size={16} strokeWidth={1.8} aria-hidden="true" />}
        </Link>
      )}
    </div>
  );
}

/**
 * feat-484-M2: pane-level mouse context menu with focus management.
 *
 * - Positions itself from the right-click anchor and clamps to viewport.
 * - Closes on outside mousedown or window resize.
 * - Auto-focuses the first enabled menuitem and supports ArrowUp/ArrowDown/Home/End roving.
 */
function ContextMenu({
  anchor,
  onClose,
  children,
}: {
  anchor: { x: number; y: number };
  onClose: () => void;
  children: React.ReactNode;
}) {
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;

    function handleMouseDown(e: globalThis.MouseEvent) {
      if (!menu!.contains(e.target as Node)) {
        // Prevent the default action of the outside click (e.g. text selection)
        // from interfering with the dismiss intent.
        e.preventDefault();
        onClose();
      }
    }

    function handleResize() {
      onClose();
    }

    function handleKeyDown(e: globalThis.KeyboardEvent) {
      const items = Array.from(
        menu!.querySelectorAll<HTMLElement>('[role="menuitem"]')
      );
      if (items.length === 0) return;
      const active = document.activeElement as HTMLElement | null;
      const idx = active ? items.indexOf(active) : -1;
      let nextIdx = idx;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        nextIdx = (idx + 1) % items.length;
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        nextIdx = idx <= 0 ? items.length - 1 : idx - 1;
      } else if (e.key === "Home") {
        e.preventDefault();
        nextIdx = 0;
      } else if (e.key === "End") {
        e.preventDefault();
        nextIdx = items.length - 1;
      }
      if (nextIdx !== idx && items[nextIdx]) {
        items[nextIdx].focus();
      }
    }

    const items = Array.from(
      menu.querySelectorAll<HTMLElement>('[role="menuitem"]')
    );
    items[0]?.focus();

    document.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("resize", handleResize);
    menu.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("resize", handleResize);
      menu.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  return (
    <div
      ref={(el) => {
        menuRef.current = el;
        if (el) {
          const { x, y } = anchor;
          const menuWidth = el.offsetWidth || 160;
          const menuHeight = el.offsetHeight || 80;
          el.style.left = `${Math.min(Math.max(8, x), Math.max(8, window.innerWidth - menuWidth))}px`;
          el.style.top = `${Math.min(Math.max(8, y), Math.max(8, window.innerHeight - menuHeight))}px`;
        }
      }}
      role="menu"
      tabIndex={-1}
      className="chat-message-menu"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        }
      }}
    >
      {children}
    </div>
  );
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

function MessageBubble({
  message, threadSelected, repeatedTime,
  historyProcess,
  selfUserId,
  workHref,
  avatar,
  onActorClick,
  interactiveMentionIds,
  onMentionClick,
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
  onMenuRequest,
  interactiveReadOnly, interactiveSubmissionId, onInteractionSend, onComposeMessage, isGroup = false, showSender = true,
}: {
  message: Message;
  threadSelected?: boolean;
  repeatedTime?: boolean;
  historyProcess?: MessagePaneProps["historyProcess"];
  onComposeMessage?(target: string, text: string): Promise<void>;
  interactiveReadOnly?: boolean;
  isGroup?: boolean;
  showSender?: boolean;
  interactiveSubmissionId?: string;
  onInteractionSend(input: InteractionReplyInput, key: string): Promise<unknown>;
  selfUserId?: string | null;
  workHref?: string;
  avatar: React.ReactNode;
  onActorClick?(actor: Actor, element: HTMLElement): void;
  interactiveMentionIds?: ReadonlySet<string>;
  onMentionClick?(targetId: string, element: HTMLElement): void;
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
  onMenuRequest(payload: {
    messageId: string;
    bodyElement: HTMLElement | null;
    x: number;
    y: number;
    trigger: HTMLElement | null;
  }): void;
}) {
  const { t } = useTranslation();
  const isSystem = message.sender.type === "system";
  const isHuman = message.sender.type === "user";
  const isUser = isHuman && (message.sender.id === selfUserId || message.sender_user_id === selfUserId);
  const isAgent = message.sender.type === "agent";
  const ts = formatHM(message.created_at);
  const rowFlex = isUser ? "flex-row-reverse" : "flex-row";
  const statusAlign = isUser ? "justify-end" : "justify-start";
  const deliveryStatus = message.delivery_status;

  const forkEligible =
    !readOnly &&
    isAgent &&
    deliveryStatus === "completed" &&
    isDirectChat &&
    Boolean(message.kernel_message_id);
  const forkAvailable = forkEligible && agentOnline && !forkPending;
  const hasCopyableBody = Boolean(message.content);
  const replyAvailable=!readOnly && Boolean(onReply) && canReply(message);
  const hasMessageActions = hasCopyableBody || forkEligible || replyAvailable || Boolean(workHref);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const recentPointerRef = useRef<RecentPointerRecord | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdOpenedMenu = useRef(false);
  const holdOrigin = useRef<{ x: number; y: number } | null>(null);

  function cancelHold() {
    if (holdTimer.current !== null) clearTimeout(holdTimer.current);
    holdTimer.current = null;
    holdOrigin.current = null;
  }

  useEffect(() => cancelHold, []);

  function startHold(e: React.TouchEvent<HTMLDivElement>) {
    cancelHold();
    holdOpenedMenu.current = false;
    if (!hasMessageActions || e.touches.length !== 1 || recentPointerRef.current?.pointerType === "pen") return;
    if (isNativeInteractiveTarget(e.target)) return;
    const touch = e.touches[0];
    holdOrigin.current = { x: touch.clientX, y: touch.clientY };
    const target = e.target;
    holdTimer.current = setTimeout(() => {
      cancelHold();
      holdOpenedMenu.current = openMessageMenu("mouse", target, touch.clientX, touch.clientY);
    }, 500);
  }

  function moveHold(e: React.TouchEvent<HTMLDivElement>) {
    const origin = holdOrigin.current;
    const touch = e.touches[0];
    if (origin && (!touch || Math.hypot(touch.clientX - origin.x, touch.clientY - origin.y) > 10)) cancelHold();
  }


  function recordPointer(e: ReactPointerEvent<HTMLElement>) {
    holdOpenedMenu.current = false;
    const native = e.nativeEvent;
    const secondaryKind =
      native.button === 2 ? "button-2" :
      native.button === 0 && native.ctrlKey ? "control-primary" :
      null;
    if (native.pointerType === "mouse" && secondaryKind === null) return;
    recentPointerRef.current = {
      messageId: message.id,
      pointerType: native.pointerType,
      button: native.button,
      ctrlKey: native.ctrlKey,
      clientX: native.clientX,
      clientY: native.clientY,
      timeStamp: native.timeStamp,
    };
  }

  function handleContextMenu(e: React.MouseEvent<HTMLDivElement>) {
    const native = e.nativeEvent as MouseEvent & { pointerType?: string };
    const contextFacts: ContextMenuContextFacts = {
      messageId: message.id,
      pointerType: native.pointerType,
      button: native.button,
      buttons: native.buttons,
      ctrlKey: native.ctrlKey,
      clientX: native.clientX,
      clientY: native.clientY,
      timeStamp: native.timeStamp,
    };
    const modality = resolveContextMenuModality(contextFacts, recentPointerRef.current);
    // Browsers may emit their native touch contextmenu before or after the hold timer.
    if (modality === "touch" || (!native.pointerType && (holdOrigin.current || holdOpenedMenu.current))) {
      if (holdOrigin.current) {
        cancelHold();
        holdOpenedMenu.current = openMessageMenu("mouse", native.target, native.clientX, native.clientY);
      }
      if (holdOpenedMenu.current) e.preventDefault();
      return;
    }
    if (openMessageMenu(modality, native.target, native.clientX, native.clientY)) e.preventDefault();
  }

  function openMessageMenu(
    modality: Parameters<typeof shouldKeepNativeContextMenu>[0],
    target: EventTarget | null,
    x: number,
    y: number
  ): boolean {
    const body = bodyRef.current;
    const interactionRoot = hasMessageActions ? cardRef.current : null;
    if (!interactionRoot) return false;
    // Hold and right-click share native selection/link handling and the same menu.
    if (shouldKeepNativeContextMenu(modality, interactionRoot, target, x, y, window.getSelection(), document)) {
      recentPointerRef.current = null;
      return false;
    }
    onMenuRequest({ messageId: message.id, bodyElement: body, x, y, trigger: cardRef.current });
    return true;
  }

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

  // feat-414: running tick state.
  const [tickMs, setTickMs] = useState<number>(() => {
    if (deliveryStatus !== "running") return 0;
    return Math.max(0, Date.now() - new Date(message.created_at).getTime());
  });
  useEffect(() => {
    if (deliveryStatus !== "running") return;
    const origin = new Date(message.created_at).getTime();
    const id = setInterval(() => setTickMs(Date.now() - origin), 1000);
    return () => clearInterval(id);
  }, [deliveryStatus, message.created_at]);

  const elapsedDisplay: string | null = isAgent
    ? deliveryStatus === "completed" && message.elapsed_ms != null
      ? formatDuration(message.elapsed_ms)
      : deliveryStatus === "running"
        ? formatDuration(tickMs)
        : null
    : null;

  if (isSystem) {
    return (
      <div className="chat-bubble-system">
        <SystemNoticeBody
          message={message}
          isDirectChat={isDirectChat}
          participants={participants}
          onActorClick={onActorClick}
        />
      </div>
    );
  }

  return (
    <div
      id={`chat-message-${message.id}`}
      data-message-id={message.id}
      data-thread-selected={threadSelected || undefined}
      className={`chat-bubble chat-bubble--${isUser ? "user" : "agent"} flex ${rowFlex} gap-2 items-end`}
    >
      {avatar}
      <div className="chat-bubble-column flex flex-col min-w-0">
        {(!isUser || message.pa_agent_id) && (showSender || message.pa_agent_id || message.delegation) && (
          <div className="chat-bubble-meta" aria-label={message.pa_agent_id ? t('pa.senderLabel', {name:message.sender.display_name ?? message.sender.id}) : undefined}>
            <span className="chat-bubble-sender">
              {message.sender.display_name ?? message.sender.id}
            </span>
            {message.pa_agent_id ? <span className="pa-delegation pa-delegation--represented">{t('pa.sentOnBehalf')}</span> : message.delegation ? <span className="pa-delegation">{message.delegation.label}</span> : null}
          </div>
        )}
        <div
          ref={cardRef}
          data-testid={`message-bubble-${message.id}`}
          className="chat-bubble-card"
          onTouchStart={startHold}
          onTouchMove={moveHold}
          onTouchEnd={event => {
            // Suppress the compatibility mouse click that would immediately dismiss the menu.
            if (holdOpenedMenu.current) event.preventDefault();
            cancelHold();
          }}
          onTouchCancel={cancelHold}
          onPointerDownCapture={recordPointer}
          onContextMenu={handleContextMenu}
          onKeyDown={event => {
            if (!hasMessageActions || event.target !== event.currentTarget ||
                !(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) return;
            event.preventDefault();
            const rect = event.currentTarget.getBoundingClientRect();
            onMenuRequest({messageId: message.id, bodyElement: bodyRef.current, x: rect.left, y: rect.bottom, trigger: event.currentTarget});
          }}
          tabIndex={hasMessageActions ? 0 : undefined}
          aria-haspopup={hasMessageActions ? "menu" : undefined}
        >
          {message.reply_to && <Link className="chat-message-quote" to={`/chat/${encodeURIComponent(conversationId)}?message_id=${encodeURIComponent(message.reply_to.message_id)}`}
            aria-label={t('chat.messagePane.viewOriginal','查看原消息')} onClick={event=>{
              const original=document.getElementById(`chat-message-${message.reply_to!.message_id}`);
              if (!original) return;
              event.preventDefault();
              original.scrollIntoView?.({block:'center',behavior:'smooth'});
              flashMessageTarget(original);
            }}>
            <strong>{message.reply_to.sender.display_name ?? message.reply_to.sender.id}</strong>
            <span>{replyPreview(message.reply_to,participants,t('chat.messagePane.reply','回复')==='回复')}</span>
          </Link>}
          <MessageContents message={message} bodyRef={bodyRef} onCopyCode={handleCopyCode}
            participants={participants} onActorClick={onActorClick} readOnly={readOnly} isGroup={isGroup} interactiveReadOnly={interactiveReadOnly}
            submittedMessageId={interactiveSubmissionId} onSend={onInteractionSend} onComposeMessage={onComposeMessage}
            historyProcess={historyProcess} availableMessageIds={availableMessageIds}
            interactiveMentionIds={interactiveMentionIds} onMentionClick={onMentionClick}
            onNavigateMessage={id => document.getElementById(`chat-message-${id}`)?.scrollIntoView({block:"center",behavior:"smooth"})} />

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
                onFork={handleFork}
              />
            </div>
          )}
          {message.thread && <ThreadEntry message={message} participants={participants} expanded={!!threadSelected} onOpen={() => onOpenThread?.(message.id)} />}
        </div>

        {message.update_wait && <p className={`mb-0 mt-1 text-[11px] leading-4 text-[var(--im-text-muted)] ${isUser?'text-right':''}`} role="status">{t(message.update_wait==='recovery_required'?'nodeUpdate.waitRecovery':'nodeUpdate.waitMessage')}</p>}
        <div className={`chat-bubble-status mt-[2px] flex items-center gap-2 text-[11px] text-[oklch(0.55 0.01 240)] ${statusAlign}`}>
          <span className="relative inline-flex items-center gap-1">
            <time className={repeatedTime ? "chat-time-repeated" : undefined} dateTime={message.created_at} data-testid={`message-timestamp-${message.id}`}>{ts}</time>
            {isUser && !!message.receipts?.length && <MessageReceipt receipts={message.receipts}
              load={historyProcess && (signal => historyProcess.load(message.id, signal))} />}
          </span>
          {message.interaction_reply && deliveryStatus === "pending" && <span role="status">{t("chat.interactive.queued")}</span>}
          {deliveryStatus === "running" && (
            <span className="flex items-center gap-1" style={{ color: "oklch(0.65 0.15 60)" }}>
              <span
                className="inline-block w-[6px] h-[6px] rounded-full animate-pulse"
                style={{ backgroundColor: "oklch(0.70 0.18 60)" }}
              />
              {elapsedDisplay != null ? `⏱ ${elapsedDisplay}` : t("chat.messagePane.running")}
            </span>
          )}
          {deliveryStatus === "completed" && elapsedDisplay && (
            <span
              data-testid={`message-elapsed-${message.id}`}
              className="text-[oklch(0.55 0.01 240)]"
            >
              ⏱ {elapsedDisplay}
            </span>
          )}
          {deliveryStatus === "failed" && (!isUser || !message.receipts?.length) && (
            <span className="text-[oklch(0.55 0.15 25)]">{t("chat.messagePane.failed")}</span>
          )}

        </div>
      </div>
    </div>
  );
}

function ThreadEntry({message, participants, expanded, onOpen}: {
  message: Message; participants?: Conversation["participants"]; expanded: boolean; onOpen(): void;
}) {
  const {t} = useTranslation();
  const pressAt = useRef<{x:number; y:number} | null>(null);
  const thread = message.thread!;
  const names = mentionNameMap(participants);
  const unreadCount = Math.max(0, thread.unread_count ?? 0);
  const hasUnread = unreadCount > 0;
  // If a thumbnail resizes during a stationary mouse press, WebKit may
  // otherwise deliver the click to the message bubble underneath the button.
  return (
    <button type="button" className={`chat-thread-entry${hasUnread ? " chat-thread-entry--unread" : ""}`}
      aria-expanded={expanded} data-testid={`thread-entry-${message.id}`} data-unread-count={hasUnread ? unreadCount : undefined}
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
      {thread.recent_replies?.map(reply => <span className="chat-thread-preview" key={reply.id}>
        <strong>{reply.display_name}</strong>
        <span>{plainPreviewText(reply.preview, names) || t("chat.messagePane.threadMessage")}</span>
      </span>)}
      <span className="chat-thread-entry-label">
        {expanded && <PanelRight size={13} aria-hidden="true" />}
        {hasUnread && <span className="chat-thread-entry-dot" aria-hidden="true" />}
        {hasUnread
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
}: {
  message: Message;
  isDirectChat?: boolean;
  participants?: Actor[];
  onActorClick?: (actor: Actor, anchor: HTMLElement) => void;
}) {
  const { t } = useTranslation();
  const noticeText = formatSystemNotice(t, message.system_notice, Boolean(isDirectChat));
  const parsedOperator =
    !noticeText && message.system_notice?.kind === "task_graph"
      ? parseTaskNoticeOperator(message.content, message.system_notice.actor, participants)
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
          <span>：</span>
          <MarkdownContent
            content={parsedOperator.restMarkdown}
            participants={participants}
            onActorClick={onActorClick}
          />
        </>
      ) : (
        <MarkdownContent content={message.content} participants={participants} onActorClick={onActorClick} />
      )}
    </>
  );
}

function parseTaskNoticeOperator(
  content: string,
  noticeActor: { type: "user" | "agent"; id: string } | undefined,
  participants: Actor[] | undefined,
): { actor: Actor; displayName: string; restMarkdown: string } | null {
  const match = /^((?:\\.|[^：\n\[])+?)\s*(?:：|:\s+)\s*([\s\S]+)$/.exec(content);
  if (!match) return null;
  const unescapedPrefix = match[1]!.replace(/\\([\[\]()*_`])/g, "$1").trim();
  const idMatch = /^(.+?)\s*(?:\(([a-zA-Z0-9_:-]{2,})\))?$/.exec(unescapedPrefix);
  const rawName = (idMatch?.[1] ?? unescapedPrefix).trim();
  const legacyId = idMatch?.[2];
  if (!rawName) return null;

  const byNotice = noticeActor
    ? participants?.find(
        p => p.type === noticeActor.type && (p.id === noticeActor.id || p.user_id === noticeActor.id),
      )
    : undefined;
  const byLegacy =
    !byNotice && legacyId
      ? participants?.find(p => p.id === legacyId || p.user_id === legacyId)
      : undefined;
  const byName =
    !byNotice && !byLegacy
      ? participants?.find(p => p.display_name === rawName || p.id === rawName)
      : undefined;
  const matched = byNotice ?? byLegacy ?? byName;
  const inferredType: "user" | "agent" =
    matched?.type === "agent" ||
    noticeActor?.type === "agent" ||
    Boolean(legacyId && (legacyId.startsWith("pa_") || legacyId.startsWith("agent_")))
      ? "agent"
      : "user";
  const inferredId = matched?.id ?? noticeActor?.id ?? legacyId ?? rawName;
  const displayName = matched?.display_name || rawName;
  return {
    actor: matched ?? {
      type: inferredType,
      id: inferredId,
      display_name: displayName,
      role: inferredId.startsWith("pa_") ? "personal" : undefined,
    },
    displayName,
    restMarkdown: match[2]!,
  };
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

function MentionChip({ targetId, displayName, participants, onMentionClick, onActorClick }: {
  targetId: string;
  displayName: string;
  participants?: Actor[];
  onMentionClick?(targetId: string, element: HTMLElement): void;
  onActorClick?(actor: Actor, element: HTMLElement): void;
}) {
  if (displayName === "unknown") {
    return <span className="chat-mention-chip chat-mention-chip--unknown">@unknown</span>;
  }
  const actor = !onMentionClick && onActorClick ? resolveMentionActor(targetId, displayName, participants) : null;
  if (!onMentionClick && actor?.type !== "agent") {
    return <span className="chat-mention-chip" data-target-id={targetId}>@{displayName}</span>;
  }
  return (
    <button type="button" className="chat-mention-chip chat-mention-chip--interactive"
      data-target-id={targetId} aria-haspopup={onMentionClick ? undefined : "dialog"}
      onClick={event => {
        event.stopPropagation();
        if (onMentionClick) onMentionClick(targetId, event.currentTarget);
        else if (actor) onActorClick?.(actor, event.currentTarget);
      }}>
      @{displayName}
    </button>
  );
}

function MarkdownCodeBlock({ copyLabel, onCopyCode, children, ...preProps }: React.ComponentPropsWithoutRef<"pre"> & {
  copyLabel: string;
  onCopyCode?(codeElement: HTMLElement): void;
}) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const preRef = useRef<HTMLPreElement>(null);

  useLayoutEffect(() => {
    const wrapper = wrapperRef.current;
    const pre = preRef.current;
    if (!wrapper || !pre || typeof ResizeObserver === "undefined") return;
    // WebKit can omit a nested horizontal scrollbar from a Grid row's height.
    // Reserve the scrollport's actual outer height without forcing a scrollbar.
    const reserveSpace = () => {
      const height = `${pre.getBoundingClientRect().height}px`;
      if (wrapper.style.minBlockSize !== height) wrapper.style.minBlockSize = height;
    };
    reserveSpace();
    const observer = new ResizeObserver(reserveSpace);
    observer.observe(pre, { box: "border-box" });
    return () => observer.disconnect();
  }, []);

  return (
    <div className="im-code-block" ref={wrapperRef}>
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
      <pre {...preProps} ref={preRef}>{children}</pre>
    </div>
  );
}

const MarkdownContent = React.memo(function MarkdownContent({
  content,
  participants,
  onCopyCode,
  onActorClick,
  interactiveMentionIds,
  onMentionClick,
}: {
  content: string;
  participants?: Actor[];
  onCopyCode?(codeElement: HTMLElement): void;
  onActorClick?(actor: Actor, element: HTMLElement): void;
  interactiveMentionIds?: ReadonlySet<string>;
  onMentionClick?(targetId: string, element: HTMLElement): void;
}) {
  const { t } = useTranslation();
  const actorClickRef = useRef(onActorClick);
  actorClickRef.current = onActorClick;
  const participantsRef = useRef(participants);
  participantsRef.current = participants;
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
        participants={participantsRef.current}
        onMentionClick={interactiveMentionIds?.has(targetId) ? onMentionClick : undefined}
        onActorClick={actorClickRef.current && ((actor, element) => actorClickRef.current?.(actor, element))} />;
    },
    a: (props: any) => {
      const { node: _node, children, href, ...rest } = props;
      const label = getReactNodeText(children);
      if (protectedResourceUrl(href ?? "")) return <AttachmentLink href={href}>{children}</AttachmentLink>;
      if (isDesktopClient() && /^file:\/\//i.test(href ?? "")) {
        return <DesktopWorkspaceFileLink href={href}>{children}</DesktopWorkspaceFileLink>;
      }
      const disposition = classifyChatLink(href ?? "", window.location.href);
      if (disposition === "unsupported") {
        return <span className="im-md-link-unsupported">{children}</span>;
      }
      if (disposition === "system") {
        return <a {...rest} href={href} className="im-md-link-system">{children}</a>;
      }
      const isExternal = disposition === "external";
      const isNamedExternal = isExternal && !isLabelJustUrl(label, href ?? "", window.location.href);
      return (
        <TaskGraphLink
          {...rest}
          href={href}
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
  }), [participantMap, onCopyCode, interactiveMentionIds, onMentionClick, t]);

  return (
    <div className="im-md">
      <ReactMarkdown
        urlTransform={messageImageUrlTransform}
        remarkPlugins={MD_REMARK_PLUGINS}
        components={components}
      >
        {content}
      </ReactMarkdown>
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
  participants?: Actor[],
  interactiveMentionIds?: ReadonlySet<string>,
  onMentionClick?: (targetId: string, element: HTMLElement) => void,
  onActorClick?: (actor: Actor, element: HTMLElement) => void,
): React.ReactNode {
  const participantMap = mentionNameMap(participants);

  const segments = parseMentions(text);
  // Fast path: no mention segments — fall back to markdown-only rendering.
  if (segments.every((s) => s.kind === "text")) {
    return renderInlineMarkdown(text);
  }

  return segments.map((seg, idx) => {
    if (seg.kind === "mention") {
      return <MentionChip key={idx} targetId={seg.target_id} displayName={mentionDisplayName(seg.target_id, participantMap)}
        participants={participants} onActorClick={onActorClick}
        onMentionClick={interactiveMentionIds?.has(seg.target_id) ? onMentionClick : undefined} />;
    }
    // Text segment: apply inline markdown within it
    return <React.Fragment key={idx}>{renderInlineMarkdown(seg.text)}</React.Fragment>;
  });
}

function renderInlineMarkdown(text: string) {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("`") && part.endsWith("`")) {
      return <code key={idx}>{part.slice(1, -1)}</code>;
    }
    if (part.startsWith("**") && part.endsWith("**")) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    return <span key={idx}>{part}</span>;
  });
}

export function timelineTimeDividers(
  items: TimelineItem[],
  locale: string,
  timeZone?: string
): Map<string, string> {
  const labels = new Map<string, string>();
  const dividerIds = new Set(
    timelineDividerMessageIds(
      items.map((item) =>
        item.type === "message"
          ? {
              type: "message",
              id: item.message.id,
              created_at: item.message.created_at,
              has_system_notice: Boolean(item.message.system_notice)
            }
          : { type: item.type, id: item.id }
      ),
      timeZone
    )
  );
  if (dividerIds.size === 0) return labels;

  const dayKeyFormat = new Intl.DateTimeFormat("en-CA", {
    ...(timeZone ? { timeZone } : {}),
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });
  const todayKey = dayKeyFormat.format(new Date());
  const timeOptions: Intl.DateTimeFormatOptions = {
    ...(timeZone ? { timeZone } : {}),
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  };
  const timeFormat = new Intl.DateTimeFormat(locale, timeOptions);
  const dateFormat = new Intl.DateTimeFormat(locale, {
    ...timeOptions,
    year: "numeric",
    month: "numeric",
    day: "numeric"
  });
  for (const item of items) {
    if (item.type !== "message" || !dividerIds.has(item.message.id)) continue;
    const date = new Date(item.message.created_at);
    if (Number.isNaN(date.getTime())) continue;
    labels.set(
      item.message.id,
      (dayKeyFormat.format(date) === todayKey ? timeFormat : dateFormat).format(date)
    );
  }
  return labels;
}

/** Both reading surfaces preserve card actions, attachments, process history and approvals. */
function MessageContents({message, participants, onActorClick, bodyRef, onCopyCode, readOnly, isGroup, interactiveReadOnly,
  submittedMessageId, onSend, onComposeMessage, historyProcess, availableMessageIds, onNavigateMessage,
  interactiveMentionIds, onMentionClick}: {
  message: Message;
  participants?: Actor[];
  onActorClick?(actor: Actor, element: HTMLElement): void;
  bodyRef?: React.Ref<HTMLDivElement>;
  onCopyCode?(element:HTMLElement):void;
  readOnly?:boolean;
  isGroup:boolean;
  interactiveReadOnly?:boolean;
  submittedMessageId?:string;
  onSend(input:InteractionReplyInput,key:string):Promise<unknown>;
  onComposeMessage?:MessagePaneProps["onComposeMessage"];
  historyProcess?: MessagePaneProps["historyProcess"];
  availableMessageIds?:ReadonlySet<string>;
  onNavigateMessage(id:string):void;
  interactiveMentionIds?:ReadonlySet<string>;
  onMentionClick?(targetId:string,element:HTMLElement):void;
}) {
  const {t} = useTranslation();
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

  return <WorkspaceAgentContext.Provider value={workspaceOwnerAgentId}>
    {message.content && (
      <div
        ref={bodyRef}
        data-history-chat={message.conversation_id}
        data-history-message={!message.system_notice && (message.delivery_status === "completed" || message.delivery_status === "sent" ||
          (isHuman && message.delivery_status === "pending")) ? message.id : undefined}
        className={`chat-message-body${isHuman && !message.pa_agent_id ? " chat-bubble-content" : ""}`}
      >
        {isHuman && !message.pa_agent_id
          ? renderInlineContent(message.content, participants, interactiveMentionIds, onMentionClick, onActorClick)
          : <MarkdownContent content={message.content} participants={participants} onCopyCode={onCopyCode} onActorClick={onActorClick} interactiveMentionIds={interactiveMentionIds} onMentionClick={onMentionClick} />}
      </div>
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
      const fileItems = fallbackAttachments.filter(({ attachment }) => !isRasterImageMime(attachment.content_type));
      return (
        <div className="chat-bubble-attachments">
          {imageItems.length > 0 && (
            <div className="chat-bubble-attachment-images">
              {imageItems.map(({ attachment, index }) => (
                <AttachmentChip key={`${attachment.url}:${index}`} attachment={attachment} />
              ))}
            </div>
          )}
          {fileItems.length > 0 && (
            <div className={`chat-bubble-attachment-files${fileItems.length === 1 ? " chat-bubble-attachment-files--single" : ""}`}>
              {fileItems.map(({ attachment, index }) => (
                <AttachmentChip key={`${attachment.url}:${index}`} attachment={attachment} />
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
  </WorkspaceAgentContext.Provider>;
}
