import React from "react";
import type { MessageSticker } from "@nano/product-contracts/default-emojis";
import type { UnreadThreadJumpOutcome } from "./thread-unread-jump-pill";
import type { CooperationGuideAgent } from "./cooperation-guide";
import type { Attachment, Conversation, MentionCandidate, Message, PermissionRequest, TimelineItem } from "../chat-types";
import type { NodeUpdateView } from "../../settings/im-settings-api";
import type { SlashCommandCandidate, SlashSkillCandidate } from "./slash-candidates";
import type { Contact } from "../contacts-api";
import type { ComposerSnapshot } from "./composer-draft-store";
import type { InteractionReplyInput } from "../interactive/types";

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
  /** Authoritative first unread main message id from initial page (`undefined` = loading/absent, `null` = no unread). */
  firstUnreadMessageId?: string | null;
  /** True while waiting for initial online page metadata on a conversation expected to have main unread. */
  awaitingUnreadAnchor?: boolean;
  directReadThroughId?: string;
  initialThreadId?: string | null;
  threadMessageId?: string | null;
  threadVisitKey?: string;
  unreadThreads?: import("../chat-types").UnreadThreadSummary[];
  /** Thread root ids whose read request is currently in flight (suppress transient pill flash on close). */
  pendingReadThreadIds?: ReadonlySet<string>;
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
  onApprovalConfirmed?(messageId: string, request: PermissionRequest): void;
  onCredentialConverged?(messageId: string, updated: import("@nano/product-contracts/credential-requests").ChatCredentialRequest): void;
  draftSeed?: { id: string; conversationId?: string; text: string; focusOnly?: boolean } | null;
  contacts?: Contact[];
  teamDiscoveryEnabled?: boolean;
  onStartDirectChat?(contact: Contact): Promise<void> | void;
  /** feat-430: enabled skills for this conversation's agent(s), for the slash picker. */
  slashSkills?: SlashSkillCandidate[];
  /** feat-517: authoritative dynamic commands supplied by the active Agent runtime. */
  slashCommands?: SlashCommandCandidate[];
  /** Known `single_thread` agent IDs used to gate `/new` in slash completion. */
  singleThreadAgentIds?: ReadonlySet<string>;
  /** Active non-deleted agent IDs participating in this conversation. */
  conversationAgentIds?: readonly string[];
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
  configOpen?: boolean;
  /** True when a transient desktop Slot 3 panel (e.g. docked GroupSettings) temporarily supersedes Thread. */
  slot3Superseded?: boolean;
  onJoin?: () => Promise<void>;
  onOpenTasks?(): void;
  tasksOpen?: boolean;
  onThreadOpenChange?(open: boolean): void;
  onOpenThreadIdChange?(rootId: string | null): void;
  registerFlushThreadReadOnClose?(fn: (() => void) | null): void;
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
  uploadAttachment?(file: File, options?: { signal?: AbortSignal }): Promise<Attachment>;
  onReadMessage?(messageId: string): void | Promise<boolean | void>;
  onReadThreadMessage?(rootId: string, messageId: string): void | Promise<boolean | void>;
  configLabel?: string;
  onPreferenceChange?(patch: { is_pinned?: boolean; is_muted?: boolean }): Promise<unknown>;
  onHide?(): void;
  hideDisabled?: boolean;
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
