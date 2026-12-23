import { LanEntry } from "../../desktop/desktop-lan";
import { JoinRequestsEntry } from "./components/join-requests-entry";
import { useDesktopHistoryPage, useCaptureDesktopText, useDesktopHistory, useWarmRecentDesktopChat } from "./desktop-history-view";
import { randomUuid } from "../../random-uuid";
import { ArrowLeft } from "lucide-react";
import { WorkspaceWelcome } from './components/workspace-welcome';
import { AgentLifecycleChatNotice } from '../settings/agents/agent-lifecycle';
import { personalAgentRefetchInterval } from '../settings/agents/personal-agent-entry';
import { PersonalAgentDialog } from '../personal-agent/personal-agent-dialog';
import { FirstUseWelcome } from '../onboarding/first-use-welcome';
import { directAgentStatus, PersonalAgentCollaboration } from '../personal-agent/personal-agent-collaboration';
import { getPersonalAgent, renamePersonalAgent } from '../personal-agent/personal-agent-api';
import { ConversationTasksPanel } from "../tasks/conversation-tasks-panel";
import {
  isConversationTasksEligible,
  readConversationTaskPrefs,
  resolveConversationTasksVisible,
  writeConversationTaskPrefs,
  type ConversationTaskFilter,
} from "../tasks/conversation-tasks-prefs";
import { listNodes as fetchNodes, type NodeUpdateView } from '../settings/im-settings-api';
import { nodeUpdateActive } from '../settings/nodes/node-update-panel';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Dialog from "@radix-ui/react-dialog";
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { useNavigate, useParams, useLocation, Link, Navigate } from "react-router-dom";
import { actOnDesktopSidebarBrowser, closeDesktopSidebarTerminal } from "../../desktop/desktop-api";
import { isDesktopClient, isDesktopSoloMode } from "../../desktop/desktop-context";
import { useDesktopLocalAgentMap } from "../../desktop/use-desktop-local-agents";
import {
  retryDesktopSoloStartupNow,
  useDesktopSoloStartupStore,
} from "../../desktop/desktop-solo-startup";
import { useSoloWorkspaceState } from "../../desktop/solo-mode";
import { DesktopWorkspaceSwitchDialog } from "../../desktop/desktop-workspace-switch-dialog";
import { ArtifactWorkspaceProvider, useArtifactWorkspace } from "./artifacts/artifact-context";
import type { ArtifactTab, SidebarWorkCandidate } from "./artifacts/artifact-types";
import { extractConversationArtifacts } from "./artifacts/artifact-inventory";
import { DesktopSidebarHostPanel } from "./artifacts/desktop-sidebar-host-panel";

import { InAppToast } from "./components/in-app-toast";

import { useIsMobile } from "../../hooks/use-is-mobile";
import { useTranslation } from "../../i18n";
import { AvatarIdentities, contactPresenceStatus } from "./components/avatar";
import {
  agentStatusLabel,
  avatarDotForStatus,
  isAgentUnavailableForHandling,
  resolveAgentStatus,
  resolveContactStatus,
  type AgentDisplayStatus,
} from "./agent-presence";
import { applyRealtimeStatusEvent } from "./agent-status-cache";
import {
  getConversation,
  getMessageDetail,
  getMessageContext,
  joinConversation,
  listPublicConversations,
  addParticipants,
  createConversation,
  createDistillPrompt,
  createMessage,
  deleteConversation,
  forkConversation,
  listConversations,
  listMessages,
  type ListMessagesResult,
  searchMessages,
  markConversationAllRead,
  markConversationRead,
  getConversationCommands,
  removeParticipant,
  retryProcessing,
  updateConversation,
  type AgentRow
} from "./chat-api";
import {
  applyWsEvent,
  mergeTimelineItems,
  emptyConversationState,
  toChatWsEvent,
  type ConversationState
} from "./chat-stream-reducer";
import { createDeltaBatcher, type DeltaBatcher } from "./delta-batcher";
import { createThreadRefresh, patchPendingChatReads, refreshChatQueries, scheduleChatList, updateUnreadThreads } from "./chat-event-refresh";
import { invalidateMessagePreviews } from "./message-preview-cache";
import { pruneContextMessage, pruneDiscardedHistory, retireChatReadCache } from "./chat-read-cache";
import { listAgentSummaries } from "../settings/agents/im-agent-config-api";
import { useAuthStore } from "../auth/auth-store";
import { discardOnLeave, forgetInteractionBackground, loadWatermarks, resumeConversation, retryPendingDiscards, retryPrivateDrafts } from "./interaction-background";
import { subscribeUserStream } from "../../realtime/user-stream";
import { clearLocalUnreadFeedback, useLocalUnreadFeedback } from "../notifications/local-unread-feedback";
import type { UnreadThreadJumpOutcome } from "./components/thread-unread-jump-pill";
import {
  classifyConversationKind,
  type AgentHealthSummary,
  type Attachment,
  type Actor,
  type BackgroundReturn,
  type Conversation,
  type Message,
  type PermissionRequest,
  type TimelineItem,
  type UnreadThreadSummary,
  type WsEvent
} from "./chat-types";
import {
  getAgentCapabilities,
  getAgentConfig,
  normalizeAllowlistOptions,
} from "../settings/agents/im-agent-config-api";
import {
  buildSlashCommands,
  buildSlashSkills,
  resolveEnabledSkills,

} from "./components/slash-candidates";
import { ConversationSidebar } from "./components/conversation-sidebar";
import { PersonalAgentEntry } from "./components/personal-agent-entry";
import {
  hydrateOptimisticSends,
  reconcileConfirmedMessages,
  registerOptimisticCallbacks,
  useFailedSendConversationIds,
} from "./optimistic-send-store";
import { DISTILL_ENTRY_ENABLED, isDistillConversationEligible } from "./components/distill-selection";
import {
  GroupSettings,
  type GroupSettingsAgentOption,
  type GroupSettingsMember
} from "./components/group-settings";
import {
  IdentityCardPopover,
  formatAgentOwnershipSubtitle,
  resolveIdentitySubject,
  type IdentityCardAnchor,
} from "./components/identity-card-popover";
import { PendingConversationPane } from "./components/pending-conversation-pane";
import { MessagePane } from "./components/message-pane";
import { clearMessageTargetHighlight, flashMessageTarget, notifyMessageScrollerNavigation } from "./components/message-navigation";
import { MentionDirectory } from "./components/mention-directory";
import { listContacts, contactActor, type Contact } from "./contacts-api";
import { PublicGroupsModal } from "./components/public-groups-modal";
import { NewChatModal } from "./components/new-chat-modal";
import { clearComposerConversationDraft, composerStoreFor, readingPositionStoreFor, writeComposerSnapshot, EMPTY_COMPOSER_SNAPSHOT, forgetComposerConversation, restoreComposerMembership, useComposerDraftPreviews, type ComposerSnapshot } from "./components/composer-draft-store";
import { NewGroupModal } from "./components/new-group-modal";

import { InteractionSubmissionError } from "./interactive/submission-error";
import { retryOfflineSessionNow } from "../auth/auth-session";
import {
  getChatCacheGeneration,
  loadChatListCache,
  saveConversationsCache,
  savePersonalAgentCache,
} from "./chat-list-cache";

const HISTORY_PAGE_SIZE = 50;

function isAccessDenied(error: unknown): boolean {
  // Only conversation-scoped revocation/deletion (403/404) closes a chat.
  // Session-level 401 is handled by authFetch + RequireAuth so transient refresh failures never evict chats.
  return [403, 404].includes((error as { status?: number } | null)?.status ?? 0);
}

type ChatWorkspaceError = {
  conversationId: string;
  kind: "send" | "access";
  message: string;
  submissionMessageId?: string;
};

function mergeBackgroundReturns(
  fromServer: BackgroundReturn[] | undefined,
  fromStream: BackgroundReturn[] | undefined,
): BackgroundReturn[] {
  const byTaskId = new Map<string, BackgroundReturn>();
  for (const item of fromServer ?? []) byTaskId.set(item.task_id, item);
  // A history response can lag the already-received live event. Preserve the
  // live terminal projection for duplicate task ids while retaining any other
  // durable history entries.
  for (const item of fromStream ?? []) byTaskId.set(item.task_id, item);
  return [...byTaskId.values()].sort((a, b) => {
    const aSeq = typeof a.seq === "number" ? a.seq : Number.MAX_SAFE_INTEGER;
    const bSeq = typeof b.seq === "number" ? b.seq : Number.MAX_SAFE_INTEGER;
    return aSeq - bSeq;
  });
}

export function mergeMessageWithExisting(message: Message, existing?: Message): Message {
  let out = message;
  if (message.process_summary && existing) {
    out = { ...out, tool_calls: existing.tool_calls, thinking: existing.thinking };
  }
  if (!message.token_usage && existing?.token_usage) {
    out = {
      ...out,
      token_usage: existing.token_usage,
      delivery_status: existing.delivery_status
    };
  }
  const permission_requests = mergePermissionRequests(
    message.permission_requests,
    existing?.permission_requests
  );
  if (
    permission_requests.length > 0
    || (message.permission_requests?.length ?? 0) > 0
    || (existing?.permission_requests?.length ?? 0) > 0
  ) {
    out = { ...out, permission_requests };
  }
  const processById = new Map((message.reply_process ?? []).map(item => [item.item_id, item]));
  for (const item of existing?.reply_process ?? []) {
    const stored = processById.get(item.item_id);
    if (!stored || stored.status === "running" || item.status !== "running") processById.set(item.item_id, item);
  }
  if (processById.size) {
    out = {...out, reply_process: [...processById.values()].sort((a, b) => (a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER))};
    // Process-only terminal replies may have no token usage to preserve their state.
    if (out.delivery_status === "running" && existing && existing.delivery_status !== "running") {
      out = {...out, delivery_status: existing.delivery_status};
    }
  }
  const background_returns = mergeBackgroundReturns(
    message.background_returns,
    existing?.background_returns,
  );
  if (
    background_returns.length > 0
    || (message.background_returns?.length ?? 0) > 0
    || (existing?.background_returns?.length ?? 0) > 0
  ) {
    out = { ...out, background_returns };
  }
  return out;
}

function streamReducer(
  state: ConversationState,
  action:
    | { type: "reset"; conversationId: string; timeline: TimelineItem[]; readThroughMessageId?: string; preserveMessageIds?: ReadonlySet<string>; discardedMessageIds?: ReadonlySet<string> }
    | { type: "prepend_history"; timeline: TimelineItem[] }
    | { type: "retire_history"; conversationId: string }
    | { type: "event"; event: WsEvent; sendersById?: Record<string, string | undefined> }
    | { type: "events"; events: WsEvent[]; sendersById?: Record<string, string | undefined> }
    | { type: "append_optimistic"; message: Message }
    | { type: "patch_thread_unread"; rootMessageId: string; unreadCount: number }
    | { type: "patch_thread_root"; message: Message }
    | { type: "converge_credential_request"; conversationId: string; messageId: string; credentialRequest: import("@nano/product-contracts").ChatCredentialRequest }
): ConversationState {
  if (action.type === "converge_credential_request") {
    if (state.conversation_id !== action.conversationId) return state;
    let changed = false;
    const timeline = (state.timeline ?? []).map((item) => {
      if (item.type !== "message" || item.message.id !== action.messageId || !item.message.credential_requests?.length) {
        return item;
      }
      const nextCreds = item.message.credential_requests.map((c) => {
        if (c.request_id !== action.credentialRequest.request_id) return c;
        if (c.status !== "pending" && action.credentialRequest.status === "pending") return c;
        changed = true;
        return action.credentialRequest;
      });
      return { ...item, message: { ...item.message, credential_requests: nextCreds } };
    });
    if (!changed) return state;
    return {
      ...state,
      timeline,
      messages: timeline.flatMap((item) => (item.type === "message" ? [item.message] : [])),
    };
  }
  if (action.type === "retire_history") return { ...emptyConversationState, conversation_id: action.conversationId };
  if (action.type === "patch_thread_unread") {
    let changed = false;
    const timeline = (state.timeline ?? []).map((item) => {
      if (item.type !== "message" || item.message.id !== action.rootMessageId || !item.message.thread) return item;
      if ((item.message.thread.unread_count ?? 0) === action.unreadCount) return item;
      changed = true;
      return {
        type: "message" as const,
        message: { ...item.message, thread: { ...item.message.thread, unread_count: action.unreadCount } },
      };
    });
    return changed
      ? { ...state, timeline, messages: timeline.flatMap((item) => item.type === "message" ? [item.message] : []) }
      : state;
  }
  if (action.type === "patch_thread_root") {
    if (action.message.conversation_id !== state.conversation_id) return state;
    let found = false;
    const timeline = (state.timeline ?? []).map((item) => {
      if (item.type !== "message" || item.message.id !== action.message.id) return item;
      found = true;
      return { type: "message" as const, message: mergeMessageWithExisting(action.message, item.message) };
    });
    return found
      ? { ...state, timeline, messages: timeline.flatMap((item) => item.type === "message" ? [item.message] : []) }
      : state;
  }
  if (action.type === "reset" || action.type === "prepend_history") {
    const targetConversationId = action.type === "reset" ? action.conversationId : state.conversation_id;
    if (targetConversationId === null) return state;
    // REST does not carry live-only token usage. Preserve that projection while
    // merging the typed union so a refetch cannot erase a boundary or token chip.
    const existingById = state.conversation_id === targetConversationId
      ? new Map(state.messages.map((m) => [m.id, m]))
      : new Map<string, Message>();
    const incoming = action.timeline.flatMap((rawItem): TimelineItem[] => {
      // Query cache hydrated by an older client can retain bare messages. Keep
      // that cache usable while normalizing the new REST union at this seam.
      const item: TimelineItem = "type" in rawItem
        ? rawItem
        : { type: "message", message: rawItem as unknown as Message };
      if (item.type !== "message") return [item];
      if (action.type === "reset" && action.discardedMessageIds?.has(item.message.id)) return [];
      const existing = existingById.get(item.message.id);
      const message = action.type === "reset" && existing && action.preserveMessageIds?.has(item.message.id)
        ? existing
        : mergeMessageWithExisting(item.message, existing);
      return [{ type: "message", message }];
    });
    const retained = action.type === "reset"
      ? state.conversation_id === targetConversationId
        ? [
            ...(state.timeline?.filter((item) => item.type === "agent_config_changed") ?? []),
            ...state.messages
              .filter((message) => action.preserveMessageIds?.has(message.id))
              .map((message) => ({ type: "message" as const, message }))
          ]
        : []
      : state.timeline ?? state.messages.map((message) => ({ type: "message" as const, message }));
    const merged = mergeTimelineItems(retained, incoming);
    const messages = merged.flatMap((item) => item.type === "message" ? [item.message] : []);
    const preserveBoundary = state.readThroughMessageId && action.type === "reset" && action.preserveMessageIds?.has(state.readThroughMessageId);
    const readThroughMessageId = action.type === "prepend_history" || preserveBoundary
      ? state.readThroughMessageId : action.readThroughMessageId;
    return { conversation_id: targetConversationId, timeline: merged, messages, readThroughMessageId };
  }
  if (action.type === "append_optimistic") {
    // feat-340-M18 R9-3: insert the user-authored bubble the moment the POST
    // resolves so the main pane no longer waits on the WS echo (which only
    // arrives for the agent reply path in some flows). Dedupe by id so the
    // later WS message.created — if/when it comes — does not double-print.
    if (action.message.conversation_id !== state.conversation_id) return state;
    // The echo can precede POST completion and lacks the final relay wait.
    // Merge the authoritative response by id without adding a second bubble.
    // bugfix-419: sort the new list so a WS echo with a different created_at
    // (e.g. server clock vs. client optimistic timestamp) lands in order.
    const timeline = mergeTimelineItems(state.timeline ?? [], [{ type: "message", message: action.message }]);
    return {
      ...state,
      ...(action.message.thread_root_message_id ? {} : { readThroughMessageId: action.message.id }),
      timeline,
      messages: timeline.flatMap((item) => item.type === "message" ? [item.message] : []),
    };
  }
  if (action.type === "events") {
    let next = state;
    for (const ev of action.events) {
      const updated = applyWsEvent(next, ev, { sendersById: action.sendersById });
      next = updated !== next && ev.type === "message.created" && !ev.thread_root_message_id
        ? { ...updated, readThroughMessageId: ev.message_id }
        : updated;
    }
    return next;
  }
  const next = applyWsEvent(state, action.event, { sendersById: action.sendersById });
  return next !== state && action.event.type === "message.created" && !action.event.thread_root_message_id
    ? {...next, readThroughMessageId: action.event.message_id} : next;
}

async function fetchAgents(signal: AbortSignal): Promise<AgentRow[]> {
  const agents = await listAgentSummaries(signal);
  return agents.map(agent => ({...agent, node_id:agent.node_id ?? undefined}));
}

interface NodeRow {
  node_id: string;
  node_name: string;
  status: string;
  update?: NodeUpdateView;
}

type DistillTargetScope = "agent" | "global";

const DISTILL_SKILL_NAME = "conversation-skill-distiller";

function resolveEnabledTools(
  allowlist: string[],
  capabilityTools: Array<{ name: string; default_on?: boolean }>,
): string[] {
  const allowed = new Set(allowlist);
  return capabilityTools.filter((tool) => allowed.has(tool.name)).map((tool) => tool.name);
}

/**
 * REST 历史与 WS 流式状态合并 permission_requests（对齐 token_usage 保留策略）。
 *
 * bugfix-367: 同泡多次 ask 后若 refetchOnWindowFocus 命中 React Query 缓存,
 * 服务端列表可能短暂落后于 WS reducer；合并时按 request_id 取并集,
 * resolved 优先于 pending, 避免 pending 卡被 reset 抹掉。
 */
function mergePermissionRequests(
  fromServer: PermissionRequest[] | undefined,
  fromStream: PermissionRequest[] | undefined,
): PermissionRequest[] {
  const server = fromServer ?? [];
  const stream = fromStream ?? [];
  if (stream.length === 0) return server;
  if (server.length === 0) return stream;

  const byId = new Map<string, PermissionRequest>();
  for (const req of server) byId.set(req.request_id, req);
  for (const req of stream) {
    const prev = byId.get(req.request_id);
    if (!prev) {
      byId.set(req.request_id, req);
      continue;
    }
    const rank = { pending: 0, submitted: 1, resolved: 2, invalidated: 2 };
    if (rank[req.status] >= rank[prev.status]) byId.set(req.request_id, req);
  }
  const order: string[] = [];
  for (const req of server) {
    if (!order.includes(req.request_id)) order.push(req.request_id);
  }
  for (const req of stream) {
    if (!order.includes(req.request_id)) order.push(req.request_id);
  }
  return order.map((id) => byId.get(id)!);
}

/**
 * Top-level chat workspace — composes ConversationSidebar (left) and
 * MessagePane (right) on desktop, and either-or (list vs detail) on mobile.
 *
 * Data flow:
 *  - `listConversations` / `listMessages` via react-query for the historical
 *    backbone.
 *  - owner-scoped user stream for the live WS feed; events are pushed through
 *    `applyWsEvent` (pure reducer from R2) into a local conversation state
 *    keyed by active conversation. When the user switches conversations we
 *    `reset` the reducer with the freshly fetched history.
 *  - Send / create-group go through the canonical chat-api → backend → echoes back as
 *    WS `message.created`; reducer dedupes the echo, so no optimistic insert
 *    is required here.
 */
export function ChatWorkspacePage() {
  const { conversationId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const routeParams = new URLSearchParams(location.search);
  const explicitLocator = routeParams.get("message_id");
  const threadLocator = routeParams.get("thread");
  const stateReturnAnchor = typeof location.state?.returnAnchorMessageId === "string" ? location.state.returnAnchorMessageId : null;
  const [cleanupAnchor, setCleanupAnchor] = useState<{conversationId: string; messageId: string} | null>(null);
  const workReturnUrl = typeof location.state?.workReturnUrl === "string" ? location.state.workReturnUrl : null;
  const [locatorNotice, setLocatorNotice] = useState("");
  const locatedRef = useRef("");
  const [unreadThreads, setUnreadThreads] = useState<UnreadThreadSummary[]>([]);
  const jumpAbortRef = useRef<AbortController | null>(null);
  const chatRootRef = useRef<HTMLDivElement>(null);
  const isMobile = useIsMobile();
  const queryClient = useQueryClient();
  useEffect(() => { queryClient.setQueryDefaults(['chat', 'sidebar-search'], {gcTime:Infinity}); }, [queryClient]);
  const { t, i18n } = useTranslation();
  const [checkingMembership, setCheckingMembership] = useState<string | null>(null);
  const membershipReady = checkingMembership !== conversationId;
  const deniedConversation = useRef<string | undefined>(undefined);
  const membershipCheck = useRef(0);
  const [showNewChat, setShowNewChat] = useState(false);
  const [showPersonalAgentSetup, setShowPersonalAgentSetup] = useState(false);
  const [showPublicGroups, setShowPublicGroups] = useState(false);
  const closePublicGroups = useCallback(() => setShowPublicGroups(false), []);
  const [showNewGroup, setShowNewGroup] = useState(false);
  const [showWorkspaceSwitch, setShowWorkspaceSwitch] = useState(false);
  const [showGroupSettings, setShowGroupSettings] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<ChatWorkspaceError | null>(null);
  const [distillMode, setDistillMode] = useState(false);
  const [selectedDistillConversationIds, setSelectedDistillConversationIds] = useState<Set<string>>(() => new Set());
  const [showDistillDialog, setShowDistillDialog] = useState(false);
  const [distillExecutionAgentId, setDistillExecutionAgentId] = useState("");
  const [distillTargetScope, setDistillTargetScope] = useState<DistillTargetScope>("agent");
  const [distillError, setDistillError] = useState<string | null>(null);
  const [distillNotice, setDistillNotice] = useState<string | null>(null);
  const [distillSubmitting, setDistillSubmitting] = useState(false);
  const [draftSeed, setDraftSeed] = useState<{ id: string; conversationId: string; text: string; focusOnly?: boolean } | null>(null);
  const [groupIdentityAnchor, setGroupIdentityAnchor] = useState<IdentityCardAnchor | null>(null);
  // feat-445-M1: fork success toast (top-left, auto-fade); null = hidden.
  const [forkToast, setForkToast] = useState<boolean>(false);
  const viewer = useAuthStore((s) => s.user);
  const selfUserId = viewer?.id ?? null;
  const accessToken = useAuthStore((s) => s.accessToken);
  const sessionMode = useAuthStore((s) => s.sessionMode);
  const isOnlineAuth = Boolean(selfUserId && accessToken);
  const isOfflineCached = sessionMode === "offline_cached" && !accessToken;
  const soloStartupActive = useDesktopSoloStartupStore((s) => s.active);
  const soloStartupState = useDesktopSoloStartupStore((s) => s.state);
  const soloStartupHandoff = useDesktopSoloStartupStore((s) => s.handoffPending);
  const isSoloLocalStarting =
    soloStartupActive && (soloStartupState === "starting" || (soloStartupHandoff && isOfflineCached));
  const isSoloLocalFailed = soloStartupActive && soloStartupState === "failed";
  const [browserOffline, setBrowserOffline] = useState(
    () => typeof navigator !== "undefined" && navigator.onLine === false
  );
  const mountedVisitKeyRef = useRef<string | null>(null);
  const membershipStatus = useAuthStore((s) => s.user?.membership_status);
  const isSingleMemberOwner = useAuthStore((s) => s.user?.team_role === "owner" && s.user.team?.active_member_count === 1 && !s.user.team.invite_enabled && !s.user.team.public_application_enabled && s.user.team.pending_request_count === 0);
  const readingPositions = readingPositionStoreFor(selfUserId);
  const [isDocumentVisible, setIsDocumentVisible] = useState(
    () => typeof document === "undefined" || document.visibilityState === "visible",
  );
  useEffect(() => {
    if (typeof document === "undefined") return;
    const syncVisibility = () => setIsDocumentVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", syncVisibility);
    return () => document.removeEventListener("visibilitychange", syncVisibility);
  }, []);
  const [paConsecutiveFailures, setPaConsecutiveFailures] = useState(0);
  const personalAgent = useQuery({
    queryKey: ['personal-agent', selfUserId],
    queryFn: async () => {
      try {
        const result = await getPersonalAgent();
        setPaConsecutiveFailures(0);
        return result;
      } catch (error) {
        setPaConsecutiveFailures((count) => count + 1);
        throw error;
      }
    },
    enabled: isOnlineAuth,
    retry: false,
    refetchInterval: (query) =>
      personalAgentRefetchInterval(
        query.state.data,
        query.state.status === 'error',
        isOnlineAuth && isDocumentVisible,
        5000,
      ),
  });
  useEffect(() => {
    setPaConsecutiveFailures(0);
  }, [isOnlineAuth, selfUserId]);
  const showPersonalAgentError = isOnlineAuth && personalAgent.isError && (personalAgent.data === undefined || paConsecutiveFailures >= 2);
  const rawPersonalBinding = personalAgent.data?.binding ?? null;
  const personalSetupPending = Boolean(personalAgent.data?.creation || rawPersonalBinding?.status === 'pending');
  const personalBinding = personalSetupPending ? null : rawPersonalBinding;
  const isPersonalConversation = Boolean(personalBinding && conversationId===personalBinding.conversation_id);
  useEffect(() => {
    const starter = location.state?.onboardingStarter;
    if (!conversationId || typeof starter !== "string") return;
    setDraftSeed({ id: `onboarding:${conversationId}`, conversationId, text: starter });
    const { onboardingStarter: _, ...rest } = location.state;
    navigate(location.pathname + location.search, { replace: true, state: rest });
  }, [conversationId, location.state, location.pathname, location.search, navigate]);

  const [listCacheCheckedFor,setListCacheCheckedFor] = useState<string | null>(null);
  const conversationsQuery = useQuery({
    queryKey: ["chat", "conversations"],
    queryFn: listConversations,
    enabled: isOnlineAuth,
  });

  useEffect(() => {
    if (!selfUserId) return;
    const convKey = ["chat", "conversations"] as const;
    const paKey = ["personal-agent", selfUserId] as const;
    if (queryClient.getQueryData(convKey) !== undefined && queryClient.getQueryData(paKey) !== undefined) {
      return;
    }
    let disposed = false;
    void loadChatListCache(selfUserId).then((snapshot) => {
      // Re-check account ownership and query emptiness after the async IndexedDB read so cached data
      // never overwrites fresher server responses or leaks across an account switch.
      if (disposed || useAuthStore.getState().user?.id !== selfUserId) return;
      setListCacheCheckedFor(selfUserId);
      if (snapshot.conversations !== null && queryClient.getQueryData(convKey) === undefined) {
        queryClient.setQueryData(convKey, snapshot.conversations, { updatedAt: 0 });
      }
      if (snapshot.personalAgent !== null && queryClient.getQueryData(paKey) === undefined) {
        queryClient.setQueryData(paKey, snapshot.personalAgent, { updatedAt: 0 });
      }
    });
    return () => { disposed = true; };
  }, [selfUserId, queryClient]);

  useEffect(() => {
    if (!selfUserId || !isOnlineAuth || !conversationsQuery.data || conversationsQuery.dataUpdatedAt === 0) return;
    const gen = getChatCacheGeneration(selfUserId);
    void saveConversationsCache(selfUserId, conversationsQuery.data, gen);
  }, [selfUserId, isOnlineAuth, conversationsQuery.data, conversationsQuery.dataUpdatedAt]);

  // Hydration uses timestamp zero. After the first online result React Query
  // preserves the data reference across identical polls.
  const hasOnlinePaSnapshot = personalAgent.dataUpdatedAt > 0;
  useEffect(() => {
    if (!selfUserId || !isOnlineAuth || !personalAgent.data || !hasOnlinePaSnapshot) return;
    const gen = getChatCacheGeneration(selfUserId);
    void savePersonalAgentCache(selfUserId, personalAgent.data, gen);
  }, [selfUserId, isOnlineAuth, personalAgent.data, hasOnlinePaSnapshot]);

  const localConversations = useLocalUnreadFeedback(conversationsQuery.data ?? []);

  const publicGroupsQuery = useQuery({ queryKey: ["chat", "public-groups"], queryFn: listPublicConversations, enabled: showPublicGroups && isOnlineAuth });
  const conversationDetailQuery = useQuery({
    queryKey: ["chat", "conversation-detail", conversationId, selfUserId],
    queryFn: ({signal}) => getConversation(conversationId!, signal, "high"),
    enabled: Boolean(isOnlineAuth && conversationId && membershipReady && deniedConversation.current !== conversationId),
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchInterval: query => isOnlineAuth && query.state.data?.is_member === false && document.visibilityState === "visible" ? 3000 : false,
    retry: false
  });

  const cleanupRevisions = useRef(new Map<string, number>());
  const [observedCleanup, setObservedCleanup] = useState<Record<string, number>>({});
  const cleanupRevision = conversationId ? observedCleanup[conversationId] ?? 0 : 0;
  const messagesQuery = useQuery({
    enabled: Boolean(isOnlineAuth && conversationId && membershipReady && deniedConversation.current !== conversationId && !isAccessDenied(conversationDetailQuery.error)),
    queryKey: cleanupRevision ? ["chat", "messages", conversationId, cleanupRevision] : ["chat", "messages", conversationId],
    queryFn: ({signal}) => listMessages(conversationId!, { limit: HISTORY_PAGE_SIZE, view: "summary", signal }),
    refetchInterval: () => isOnlineAuth && conversationDetailQuery.data?.is_member === false && document.visibilityState === "visible" ? 3000 : false,
    staleTime: 0,
    refetchOnWindowFocus: query => query.state.data?.items.some(item =>
      item.type === "message" && item.message.agent_handling === "thinking") ?? false,
    retry: (count, error) => !isAccessDenied(error) && count < 3
  });
  const accessDenied = isAccessDenied(conversationDetailQuery.error) || isAccessDenied(messagesQuery.error);
  // Historical anchors need the current tail to decide whether to restore or jump to new messages,
  // but once a conversation is already cached/mounted in this account session, transient refetch or
  // offline->online transitions must never unmount the pane—only explicit 403/404 revocation or
  // membership invalidation does.
  const visitKey = conversationId ? `${selfUserId ?? ""}:${conversationId}` : null;
  if (mountedVisitKeyRef.current !== null && mountedVisitKeyRef.current !== visitKey) {
    mountedVisitKeyRef.current = null;
  }
  const cachedConversation = conversationDetailQuery.data ?? null;
  const needsFreshAnchor = Boolean(
    conversationId && (readingPositions.has(conversationId) || explicitLocator || threadLocator || stateReturnAnchor)
  );
  const waitingForFreshAnchor = needsFreshAnchor
    && mountedVisitKeyRef.current !== visitKey
    && conversationDetailQuery.isFetching
    && !conversationDetailQuery.isFetchedAfterMount;
  const activeConversation = membershipReady
    && deniedConversation.current !== conversationId
    && !accessDenied
    && !waitingForFreshAnchor
    && cachedConversation
    ? cachedConversation
    : null;
  if (activeConversation && visitKey) {
    mountedVisitKeyRef.current = visitKey;
  }
  const {session:desktopHistory, directory:historyDirectory} = useDesktopHistory();
  const canPreviewConversation = Boolean(
    conversationId
    && membershipReady
    && !accessDenied
    && deniedConversation.current !== conversationId
  );
  const savedChat = canPreviewConversation
    ? desktopHistory?.visible(conversationId!) : null;
  const pendingConversation = useMemo(
    () => (canPreviewConversation ? localConversations.find(chat => chat.id === conversationId) ?? null : null),
    [canPreviewConversation, localConversations, conversationId],
  );
  const provisionalSavedConversation = useMemo<Conversation | null>(() => {
    if (activeConversation || pendingConversation || !canPreviewConversation || !savedChat) return null;
    return {
      id: savedChat.conversation_id,
      title: savedChat.title,
      type: "direct",
      direct_kind: null,
      owner_id: "",
      creator_id: "",
      participants: [],
      participant_ids: [],
      is_pinned: false,
      is_muted: false,
      unread_count: 0,
      last_message_preview: null,
      last_message_at: null,
      created_at: "",
      is_member: savedChat.role === "member",
      is_observer: savedChat.role === "observer",
      can_write: savedChat.role === "member",
    };
  }, [activeConversation, pendingConversation, canPreviewConversation, savedChat]);
  const displayConversation = activeConversation ?? pendingConversation ?? provisionalSavedConversation;
  useWarmRecentDesktopChat(conversationId);
  useCaptureDesktopText(chatRootRef,conversationId,activeConversation?.title);
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [hasMoreHistory, setHasMoreHistory] = useState<boolean | null>(null);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const olderMessageIdsRef = useRef<Set<string> | null>(null);
  const conversationIdRef = useRef(conversationId);
  // Leaving a conversation clears the private background this browser had confirmed, and
  // only that: a device without a watermark sends nothing, so another device's unsent edit
  // survives. Watermarks are reloaded per account because they are per-account state.
  const previousConversationRef = useRef<string | null>(conversationId ?? null);
  useEffect(() => {
    if (!selfUserId) return;
    void loadWatermarks(selfUserId).then(retryPendingDiscards);
    const foreground = () => {
      if (document.visibilityState !== 'visible' || navigator.onLine === false) return;
      void retryPendingDiscards();
      const active = conversationIdRef.current;
      if (active) void retryPrivateDrafts(active);
    };
    document.addEventListener('visibilitychange', foreground);
    window.addEventListener('online', foreground);
    return () => {
      document.removeEventListener('visibilitychange', foreground);
      window.removeEventListener('online', foreground);
    };
  }, [selfUserId]);
  useEffect(() => {
    const previous = previousConversationRef.current;
    // Coming back must cancel the earlier leave, otherwise this device's next edit would be
    // cleared by the late-save rule instead of being carried by the next message.
    if (conversationId) resumeConversation(conversationId);
    if (previous && previous !== conversationId) void discardOnLeave(previous);
    previousConversationRef.current = conversationId ?? null;
  }, [conversationId]);
  const historyRequestRef = useRef<{ conversationId: string; cursor: string; controller: AbortController } | null>(null);
  const messagesQueryFetchingRef = useRef(false);
  // M5: reset should converge to REST history, except for live rows accepted
  // while that same history request is still in flight.
  const pendingLiveMessageIdsRef = useRef(new Set<string>());
  // Keep tombstones from the visible visit until its reducer has relinquished the page.
  const visitDiscards = useRef(new Set<string>());
  const pendingDiscardedMessageIdsRef = useRef(new Set<string>());

  const agentsQuery = useQuery({
    queryKey: ["chat", "agents"],
    queryFn: ({signal}) => fetchAgents(signal),
    enabled: isOnlineAuth,
  });

  const nodesQuery = useQuery({
    queryKey: ["chat", "nodes"],
    queryFn: ({signal}) => fetchNodes(signal),
    enabled: isOnlineAuth,
    refetchInterval: query => isOnlineAuth ? (query.state.data?.some(n=>nodeUpdateActive(n.update)) ? 2000 : 60000) : false
  });

  const contactsQuery = useQuery({
    queryKey: ["contacts", selfUserId],
    queryFn: ({signal}) => listContacts("", undefined, signal),
    refetchInterval: isOnlineAuth ? 30_000 : false,
    enabled: isOnlineAuth,
  });
  const publicAgents = useMemo(() => (contactsQuery.data ?? []).filter(c => c.kind === "agent"),[contactsQuery.data]);
  const visibleHumansById = useMemo(
    () => new Map((contactsQuery.data ?? []).filter(c => c.kind === "human").map(c => [c.user_id, c])),
    [contactsQuery.data]
  );
  const distillAgentIds = useMemo(() => new Set(publicAgents.filter(a => (a.owner_user_id ?? a.owner_id) === selfUserId && a.work_mode === "single_thread").map(a => a.agent_id)), [publicAgents,selfUserId]);
  const workspaceActors = useMemo(() => (conversationsQuery.data ?? []).flatMap(chat => chat.participants),
    [conversationsQuery.data]);
  const sidebarConversations = useMemo(() => localConversations.map(c =>
    (!c.source_agent_id && !c.source_node_id) || distillAgentIds.has(c.source_agent_id ?? "")
      ? c : {...c,source_agent_id:null,source_node_id:null}),[localConversations,distillAgentIds]);
  const ordinaryConversations = useMemo(() => sidebarConversations.filter(c => c.id !== personalBinding?.conversation_id),
    [sidebarConversations,personalBinding?.conversation_id]);
  function canDistillConversation(c: Conversation) { return isDistillConversationEligible(c) && distillAgentIds.has(c.source_agent_id ?? ""); }


  const sendersById = useMemo(() => {
    const map: Record<string, string | undefined> = {};
    for (const contact of contactsQuery.data ?? []) map[contact.user_id] = contact.display_name;
    for (const p of activeConversation?.participants ?? []) map[p.user_id ?? p.id] = p.display_name ?? p.id;
    return map;
  }, [contactsQuery.data, activeConversation]);

  const mentionCandidates = useMemo(() => {
    if (!displayConversation) return [];
    const base = displayConversation.participants
      .filter((p) => {
        if (p.is_deleted || p.type === "system" || !(p.user_id || p.type === "user")) return false;
        const uid = p.user_id || p.id;
        return !selfUserId || uid !== selfUserId;
      })
      .map((p) => {
        const uid = p.user_id || p.id;
        const contact =
          p.type === "agent"
            ? publicAgents.find(a => a.agent_id === p.id)
            : visibleHumansById.get(uid);
        const owned =
          p.type === "agent" && !contact
            ? agentsQuery.data?.find(a => a.agent_id === p.id)
            : undefined;
        const username = p.type === "user" ? contact?.username ?? null : null;
        const agentNodeStatus: "online" | "offline" | "degraded" =
          contact?.status
          ?? (owned?.node_status === "online" || owned?.node_status === "degraded" ? owned.node_status : "offline");
        const subtitle =
          p.type === "agent"
            ? contact
              ? formatAgentOwnershipSubtitle(contact, selfUserId, t)
              : owned
                ? formatAgentOwnershipSubtitle(
                    { role: p.role, owner_user_id: selfUserId ?? undefined },
                    selfUserId,
                    t,
                  )
                : t("chat.identityCard.agentRole")
            : username
              ? `@${username}`
              : t("chat.contacts.person");
        return {
          user_id: uid,
          agent_id: p.type === "agent" ? p.id : undefined,
          role: p.role,
          avatar_variant: p.avatar_variant,
          display_name: p.display_name || p.user_id || p.id,
          username,
          subtitle,
          initials: (p.display_name || p.id).slice(0, 2).toUpperCase(),
          status: p.type === "agent" ? agentNodeStatus : ("online" as const),
          ...(p.type === "agent"
            ? {
                displayStatus: contact
                  ? resolveContactStatus(contact, { is_deleted: p.is_deleted })
                  : resolveAgentStatus({
                      node_status: owned?.node_status ?? null,
                      health: owned?.health ?? null,
                      lifecycle_disabled: owned?.lifecycle_disabled,
                      lifecycle_stopping: owned?.lifecycle_stopping,
                      runtime_unavailable: owned?.runtime_unavailable,
                      is_deleted: p.is_deleted,
                    }),
              }
            : {}),
        };
      });
    const counts = new Map<string, number>();
    for (const item of base) {
      const key = `${item.display_name}\0${item.subtitle ?? ""}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return base.map((item) => {
      const key = `${item.display_name}\0${item.subtitle ?? ""}`;
      if ((counts.get(key) ?? 0) > 1) {
        const shortId = (item.agent_id ?? item.user_id).slice(0, 6);
        return { ...item, subtitle: item.subtitle ? `${item.subtitle} · ${shortId}` : `@${shortId}` };
      }
      return item;
    });
  }, [displayConversation, publicAgents, agentsQuery.data, visibleHumansById, selfUserId, t]);

  const slashCandidatesQuery = useQuery({
    enabled: Boolean(isOnlineAuth && activeConversation),
    queryKey: cleanupRevision ? ["chat", "slash-candidates", selfUserId, conversationId, cleanupRevision] : ["chat", "slash-candidates", selfUserId, conversationId],
    queryFn: async ({signal}) => {
      const agents = await getConversationCommands(conversationId!, signal);
      return {
        skills: buildSlashSkills(agents.map(a => ({ agentId: a.agent_id, agentDisplayName: a.display_name, skills: a.skills }))),
        commands: buildSlashCommands(agents.map(a => ({ agentId: a.agent_id, agentDisplayName: a.display_name, commands: a.commands })))
      };
    }
  });
  const slashSkills = slashCandidatesQuery.data?.skills ?? [];
  const slashCommands = slashCandidatesQuery.data?.commands ?? [];

  const selectedDistillConversations = useMemo(() => {
    const byId = new Set(selectedDistillConversationIds);
    return (conversationsQuery.data ?? []).filter(
      (c) => byId.has(c.id) && canDistillConversation(c)
    );
  }, [conversationsQuery.data, selectedDistillConversationIds, contactsQuery.data]);

  const selectedDistillSourceNodeId = selectedDistillConversations[0]?.source_node_id ?? null;

  const distillExecutionAgentOptions = useMemo(() => {
    if (!selectedDistillSourceNodeId) return [];
    return (agentsQuery.data ?? [])
      .filter((agent) => agent.node_id === selectedDistillSourceNodeId && distillAgentIds.has(agent.agent_id))
      .map((agent) => ({ agentId: agent.agent_id, displayName: agent.display_name }));
  }, [agentsQuery.data, selectedDistillSourceNodeId, contactsQuery.data]);

  // For direct-agent conversations, surface the agent's owning node (name +
  // online status) and the agent_id used by the ⚙ Config navigation.
  const headerAgentContext = useMemo<{
    agentId: string | null;
    nodeName: string | null;
    nodeStatus: "online" | "offline" | "degraded";
    health: AgentHealthSummary | null;
    displayStatus: AgentDisplayStatus | null;
    nodeId?: string | null;
    nodeUpdate?: NodeUpdateView;
  }>(() => {
    if (!displayConversation) {
      return { agentId: null, nodeName: null, nodeStatus: "offline", health: null, displayStatus: null };
    }
    const agentParticipant = displayConversation.participants.find((p) => p.type === "agent");
    if (!agentParticipant) {
      return { agentId: null, nodeName: null, nodeStatus: "offline", health: null, displayStatus: null };
    }
    const agent = publicAgents.find(a => a.agent_id === agentParticipant.id);
    const owned=agentsQuery.data?.find(a=>a.agent_id===agentParticipant.id);
    const node=nodesQuery.data?.find(n=>n.node_id===owned?.node_id);
    const isPersonal = Boolean(personalBinding && personalBinding.agent_id === agentParticipant.id);
    const paUnavailable = isPersonal && personalBinding?.status === "unavailable";
    const nodeStatus: "online" | "offline" | "degraded" =
      agent?.status ?? (owned?.node_status === "online" || owned?.node_status === "degraded" ? owned.node_status : "offline");
    const displayStatus = agent
      ? resolveContactStatus(agent, {
          is_deleted: agentParticipant.is_deleted,
          runtime_unavailable: agent.runtime_unavailable || paUnavailable,
        })
      : resolveAgentStatus({
          node_status: owned?.node_status ?? null,
          health: owned?.health ?? null,
          lifecycle_disabled: owned?.lifecycle_disabled,
          lifecycle_stopping: owned?.lifecycle_stopping,
          runtime_unavailable: owned?.runtime_unavailable || paUnavailable,
          is_deleted: agentParticipant.is_deleted,
        });
    return {
      agentId: agentParticipant.id,
      nodeName: agent?.node_name ?? node?.node_name ?? null,
      nodeStatus,
      health: agent?.health ?? owned?.health ?? null,
      displayStatus,
      nodeId: node?.node_id,
      nodeUpdate: node?.update,
    };
  }, [displayConversation, contactsQuery.data, agentsQuery.data, nodesQuery.data, personalBinding]);

  const ownedDirectAgent = displayConversation?.type === "direct"
    && publicAgents.find(agent => agent.agent_id === headerAgentContext.agentId && (agent.owner_user_id ?? agent.owner_id) === selfUserId && agent.work_mode === "global");
  const cooperationAgent = isPersonalConversation && personalBinding ? {
    id: personalBinding.agent_id, name: personalBinding.display_name, personal: true,
    online: headerAgentContext.nodeStatus === "online",
  } : ownedDirectAgent ? {
    id: ownedDirectAgent.agent_id!, name: ownedDirectAgent.display_name, personal: false,
    online: headerAgentContext.nodeStatus === "online",
  } : undefined;

  // feat-438 决策 2: the ⚙ entry dispatches by conversation kind. Group /
  // agent-network open the in-place GroupSettings surface; direct-agent keeps
  // navigating to the single agent's config page.
  const conversationKind = displayConversation
    ? classifyConversationKind(displayConversation)
    : null;
  const [desktopTasksOpen, setDesktopTasksOpen] = useState(() => readConversationTaskPrefs(selfUserId).desktopOpen);
  const [tasksFilter, setTasksFilter] = useState<ConversationTaskFilter>(() => readConversationTaskPrefs(selfUserId).filter);
  const [mobileTasksOpen, setMobileTasksOpen] = useState(false);
  const [hasOpenThread, setHasOpenThread] = useState(Boolean(threadLocator));
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1280,
  );
  const [workspaceWidth, setWorkspaceWidth] = useState<number>(0);
  const desktopLocalAgents = useDesktopLocalAgentMap();

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    const el = chatRootRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => setWorkspaceWidth(el.getBoundingClientRect().width);
    update();
    const obs = new ResizeObserver(update);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const isGroupKind = displayConversation?.type === "group";
  const supportsConversationTasks = isConversationTasksEligible(activeConversation);
  const isTasksRailVisible = resolveConversationTasksVisible({
    eligible: supportsConversationTasks,
    isMobile,
    mobileOpen: mobileTasksOpen,
    desktopOpen: desktopTasksOpen,
    hasActiveThread: Boolean(threadLocator),
  });

  useEffect(() => {
    const prefs = readConversationTaskPrefs(selfUserId);
    setDesktopTasksOpen(prefs.desktopOpen);
    setTasksFilter(prefs.filter);
    setMobileTasksOpen(false);
  }, [selfUserId]);

  useEffect(() => {
    setMobileTasksOpen(false);
  }, [conversationId]);

  function updateDesktopTasksOpen(next: boolean) {
    setDesktopTasksOpen(next);
    writeConversationTaskPrefs(selfUserId, { desktopOpen: next, filter: tasksFilter });
  }

  function updateTasksFilter(next: ConversationTaskFilter) {
    setTasksFilter(next);
    writeConversationTaskPrefs(selfUserId, { desktopOpen: desktopTasksOpen, filter: next });
  }

  function toggleConversationTasks() {
    if (isMobile) {
      setMobileTasksOpen(prev => !prev);
      return;
    }
    if (threadLocator) {
      closeThread();
      updateDesktopTasksOpen(true);
      return;
    }
    updateDesktopTasksOpen(!desktopTasksOpen);
  }

  // Pre-resolve members + addable agents for GroupSettings so the component stays
  // presentational. Status comes from the nodes cache (same derivation the header
  // and sidebar use); `userId` carries the UUID the remove endpoint keys on.
  const groupMembers = useMemo<GroupSettingsMember[]>(() => {
    if (!activeConversation) return [];
    const zh = i18n.language.startsWith("zh");
    return activeConversation.participants.map((p) => {
      const userId = p.user_id ?? (p.type === "user" ? p.id : null);
      let status: AgentDisplayStatus | null = null;
      let subtitle: string | null = null;
      if (p.type === "agent") {
        const agentContact = publicAgents.find(a => a.agent_id === p.id);
        status = agentContact
          ? resolveContactStatus(agentContact, { is_deleted: p.is_deleted })
          : resolveAgentStatus({ node_status: null, health: null, is_deleted: p.is_deleted });
        const stateLabel = agentStatusLabel(status, zh);
        const ownerLabel = agentContact
          ? formatAgentOwnershipSubtitle(agentContact, selfUserId, t)
          : t("chat.groupSettings.agentRole");
        subtitle = `${stateLabel} · ${ownerLabel}`;
      }
      return {
        id: p.id,
        userId,
        type: p.type,
        displayName: p.display_name ?? p.id,
        username: p.type === "user" && userId ? visibleHumansById.get(userId)?.username ?? null : null,
        subtitle,
        actor: p,
        isSelf: p.type === "user" && userId === selfUserId,
        isCreator: userId != null && userId === activeConversation.creator_id,
        status,
        isStale: p.is_deleted || p.is_stale || null
      };
    });
  }, [activeConversation, publicAgents, visibleHumansById, selfUserId, t, i18n.language]);

  const groupHasOwnedPrivateAgent = useMemo(() => {
    if (!activeConversation || activeConversation.type !== "group") return false;
    return activeConversation.participants.some(p =>
      p.type === "agent" && (contactsQuery.data ?? []).some(c => c.agent_id === p.id && c.collaboration_scope === "owner_only")
    );
  }, [activeConversation, contactsQuery.data]);

  const groupHasProjectAgent = useMemo(() => {
    if (!activeConversation || activeConversation.type !== "group") return false;
    return activeConversation.participants.some(p =>
      p.type === "agent" && (contactsQuery.data ?? []).some(c => c.agent_id === p.id && c.collaboration_scope === "project")
    );
  }, [activeConversation, contactsQuery.data]);

  const groupHasForeignProjectAgent = useMemo(() => {
    if (!activeConversation || activeConversation.type !== "group") return false;
    return activeConversation.participants.some(p =>
      p.type === "agent" && (contactsQuery.data ?? []).some(
        c => c.agent_id === p.id && c.collaboration_scope === "project" && (c.owner_user_id ?? c.owner_id) !== selfUserId
      )
    );
  }, [activeConversation, contactsQuery.data, selfUserId]);

  const addableAgents = useMemo<GroupSettingsAgentOption[]>(() => {
    if (!activeConversation) return [];
    const members = new Set(activeConversation.participants.map(p => p.user_id ?? p.id));
    const groupHasExternalOrPublic = activeConversation.visibility === "public" || activeConversation.participants.some(p => {
      if (p.type === "system") return false;
      if (p.type === "user") return (p.user_id ?? p.id) !== selfUserId;
      return !(contactsQuery.data ?? []).some(c => c.agent_id === p.id && (c.owner_user_id ?? c.owner_id) === selfUserId);
    });
    return (contactsQuery.data ?? []).filter(c => {
      if (members.has(c.user_id)) return false;
      if (c.kind === "human") return !groupHasOwnedPrivateAgent && !groupHasForeignProjectAgent;
      if ((c.owner_user_id ?? c.owner_id) !== selfUserId) return false;
      if (c.collaboration_scope === "owner_only" && groupHasExternalOrPublic) return false;
      if (c.collaboration_scope === "project" && activeConversation.visibility === "public") return false;
      return true;
    }).map(c => ({
      agentId: c.agent_id ?? c.user_id,
      type: c.kind === "human" ? "user" : "agent",
      displayName: c.display_name,
      username: c.username ?? null,
      status: c.kind === "agent" ? resolveContactStatus(c) : null,
    }));
  }, [activeConversation, contactsQuery.data, selfUserId, groupHasOwnedPrivateAgent, groupHasForeignProjectAgent]);

  // Switching conversations closes any open settings surface.
  useEffect(() => {
    setShowGroupSettings(false);
    setGroupIdentityAnchor(null);
  }, [conversationId]);

  const [streamState, dispatch] = useReducer(streamReducer, emptyConversationState);
  const deltaBatcherRef = useRef<DeltaBatcher<WsEvent> | null>(null);
  if (!deltaBatcherRef.current) {
    deltaBatcherRef.current = createDeltaBatcher<WsEvent>((events) => {
      dispatch({ type: "events", events, sendersById: sendersByIdRef.current });
    });
  }
  const [threadRefresh] = useState(() => createThreadRefresh(
    message => dispatch({ type: "patch_thread_root", message }),
    setUnreadThreads,
  ));
  const savedReadingPos = conversationId ? readingPositions.get(conversationId) : undefined;
  const canUseSavedReadingPos = Boolean(
    savedReadingPos &&
      (streamState.messages.length === 0 || streamState.messages.at(-1)?.id === savedReadingPos.latestId),
  );
  // Privacy records and older Work links carry only the message ID. A reply is never in main history,
  // so resolve its location by identity before starting main-timeline pagination.
  const needsSourceLookup = Boolean(explicitLocator && !threadLocator &&
    !(streamState.conversation_id === conversationId && streamState.messages.some(message => message.id === explicitLocator && !message.thread_root_message_id)));
  const sourceLookupEnabled = needsSourceLookup && Boolean(isOnlineAuth && activeConversation && !messagesQuery.isLoading && hasMoreHistory !== null);
  const sourceLookup = useQuery({
    queryKey: ["chat", "work-source", selfUserId, conversationId, explicitLocator, location.key, cleanupRevision],
    enabled: sourceLookupEnabled,
    queryFn: async ({signal}) => {
      try {
        const detail = await getMessageDetail(conversationId!, explicitLocator!, signal);
        signal.throwIfAborted();
        observeExecutionCleanup(conversationId!, detail.execution_cleanup_revision);
        return detail.message.thread_root_message_id ?? null;
      } catch (error) {
        if (!signal.aborted && isAccessDenied(error)) {
          void queryClient.invalidateQueries({queryKey: ["chat", "conversation-detail", conversationId, selfUserId]});
        }
        throw error;
      }
    },
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const sourceThreadRoot = needsSourceLookup && activeConversation && sourceLookup.data;
  useEffect(() => {
    if (!sourceThreadRoot || useAuthStore.getState().user?.id !== selfUserId) return;
    const params = new URLSearchParams(location.search);
    params.set("thread", sourceThreadRoot);
    navigate({pathname: location.pathname, search: params.toString(), hash: location.hash}, {replace: true, state: location.state});
  }, [sourceThreadRoot, selfUserId, location, navigate]);
  let sourceNotice = "";
  let retrySourceLookup = false;
  const sourceMissing = Boolean(
    needsSourceLookup &&
    activeConversation &&
    sourceLookup.isError &&
    (sourceLookup.error as {status?: number}).status === 404,
  );
  if (needsSourceLookup && activeConversation) {
    if (messagesQuery.isError && hasMoreHistory === null) {
      sourceNotice = "无法读取此聊天";
    } else if ((sourceLookupEnabled && (sourceLookup.isFetching || sourceLookup.isPending)) || sourceThreadRoot || (!sourceLookupEnabled && isOnlineAuth && messagesQuery.isLoading)) {
      sourceNotice = "正在定位原消息…";
    } else if (sourceLookup.isError) {
      if (sourceMissing) {
        // The message lookup can return 404 even when the chat is still readable.
        sourceNotice = "聊天已打开，但原消息已不可定位";
      } else if (isAccessDenied(sourceLookup.error)) {
        sourceNotice = "无法读取此聊天";
      } else {
        sourceNotice = "无法定位原消息，请重试";
        retrySourceLookup = true;
      }
    }
  }
  const locatorMessageId = threadLocator || (needsSourceLookup && !(sourceLookup.isSuccess && sourceLookup.data === null))
    ? null
    : explicitLocator ??
      (cleanupAnchor?.conversationId === conversationId
        ? cleanupAnchor?.messageId ?? null
        : !canUseSavedReadingPos
          ? stateReturnAnchor
          : null);

  messagesQueryFetchingRef.current = messagesQuery.isFetching;

  // Persistent cache for token_usage (and delivery_status) so that switching
  // browser tabs — which triggers React Query refetchOnWindowFocus — does not
  // wipe token chips.  REST history never carries token_usage; only WS
  // message.completed provides it.  The cache survives across resets.
  const tokenUsageCache = useRef(new Map<string, { conversationId: string; token_usage: NonNullable<Message["token_usage"]>; delivery_status: Message["delivery_status"] }>());

  function visibleReadingAnchor() {
    const viewport = chatRootRef.current?.querySelector(".chat-pane-messages");
    if (!viewport || viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 80) return null;
    const top = viewport.getBoundingClientRect().top;
    return Array.from(viewport.querySelectorAll<HTMLElement>("[data-message-id]"))
      .find(row => row.getBoundingClientRect().bottom > top)?.dataset.messageId ?? null;
  }

  function observeExecutionCleanup(id: string, revision = 0, priorAnchor?: string | null) {
    if (!Number.isSafeInteger(revision) || revision <= (cleanupRevisions.current.get(id) ?? 0)) return false;
    cleanupRevisions.current.set(id, revision);
    setObservedCleanup(current => ({ ...current, [id]: revision }));
    if (historyRequestRef.current?.conversationId === id) {
      historyRequestRef.current.controller.abort();
      historyRequestRef.current = null;
    }
    for (const [messageId, usage] of tokenUsageCache.current) {
      if (usage.conversationId === id) tokenUsageCache.current.delete(messageId);
    }
    // Old query generations can never seed the active stream again.
    retireChatReadCache(queryClient, id, revision);
    if (conversationIdRef.current === id) {
      threadRefresh.reset();
      const messageId = priorAnchor ?? visibleReadingAnchor();
      setCleanupAnchor(messageId ? { conversationId: id, messageId } : null);
      pendingLiveMessageIdsRef.current.clear();
      pendingDiscardedMessageIdsRef.current.clear();
      olderMessageIdsRef.current = null;
      setHistoryCursor(null);
      setHasMoreHistory(null);
      setIsLoadingHistory(false);
      deltaBatcherRef.current?.clear();
      dispatch({ type: "retire_history", conversationId: id });
    }
    return true;
  }

  // Whenever the stream receives a completed message with token_usage, write
  // it into the persistent cache.
  useEffect(() => {
    for (const m of streamState.messages) {
      if (m.token_usage && m.delivery_status === "completed") {
        tokenUsageCache.current.set(m.id, { conversationId: m.conversation_id, token_usage: m.token_usage, delivery_status: m.delivery_status });
      }
    }
  }, [streamState.messages]);

  useEffect(() => {
    for (const chat of conversationsQuery.data ?? []) observeExecutionCleanup(chat.id, chat.execution_cleanup_revision);
    if (activeConversation) observeExecutionCleanup(activeConversation.id, activeConversation.execution_cleanup_revision);
  }, [conversationsQuery.data, activeConversation]);

  const visibleTimeline = streamState.conversation_id === conversationId &&
    (activeConversation?.execution_cleanup_revision ?? 0) <= cleanupRevision &&
    (messagesQuery.data?.execution_cleanup_revision ?? 0) <= cleanupRevision
    ? streamState.timeline ?? []
    : [];

  // The latest page continues receiving stream events while an older, disjoint
  // interval is displayed. Never splice these intervals across an unread gap.
  const contextTarget = explicitLocator && locatorMessageId === explicitLocator ? explicitLocator : null;
  const contextKey = ["chat", "message-context", conversationId, cleanupRevision, selfUserId, contextTarget, location.key];
  const contextDiscarded = !!contextTarget && visitDiscards.current.has(contextTarget);
  const targetInLiveTimeline = !!contextTarget && visibleTimeline.some(item => item.type === "message" && item.message.id === contextTarget);
  const contextEnabled = !!(contextTarget && activeConversation && !contextDiscarded && hasMoreHistory !== null &&
    streamState.conversation_id === conversationId && (!messagesQuery.isError || visibleTimeline.length > 0) &&
    (queryClient.getQueryData(contextKey) || !targetInLiveTimeline));
  type ContextCursor = {id: string; direction: "around" | "before" | "after"};
  const context = useInfiniteQuery({
    queryKey: contextKey,
    enabled: Boolean(isOnlineAuth && contextEnabled),
    initialPageParam: {id: contextTarget ?? "", direction: "around"} as ContextCursor,
    queryFn: async ({pageParam, signal}) => {
      try {
        const page = await getMessageContext(conversationId!, pageParam.id, pageParam.direction, signal);
        signal.throwIfAborted();
        observeExecutionCleanup(conversationId!, page.execution_cleanup_revision);
        return page;
      } catch (error) {
        if (!signal.aborted && isAccessDenied(error)) {
          void queryClient.invalidateQueries({queryKey: ["chat", "conversation-detail", conversationId, selfUserId]});
        }
        throw error;
      }
    },
    getPreviousPageParam: (page): ContextCursor | undefined => page.previous_cursor ? {id:page.previous_cursor, direction:"before"} : undefined,
    getNextPageParam: (page): ContextCursor | undefined => page.next_cursor ? {id:page.next_cursor, direction:"after"} : undefined,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const contextStatus = (context.error as {status?:number} | null)?.status;
  const contextForbidden = contextEnabled && contextStatus === 403;
  const contextMissing = contextDiscarded || (contextEnabled && contextStatus === 404 && !context.data);
  const contextPageMissing = contextEnabled && contextStatus === 404 && Boolean(context.data);
  const hasContextWindow = Boolean(
    contextEnabled &&
    !contextMissing &&
    context.data &&
    !contextForbidden &&
    !context.data.pages.some(page => page.execution_cleanup_revision !== cleanupRevision),
  );
  const canTrackLiveReading = !explicitLocator || Boolean(threadLocator) || sourceMissing || contextMissing || (targetInLiveTimeline && !hasContextWindow);
  const contextTimeline = useMemo(() => {
    if (!hasContextWindow || !context.data) return [];
    const live = new Map(visibleTimeline.flatMap(item => item.type === "message" ? [[item.message.id, item] as const] : []));
    return context.data.pages.flatMap(page => page.items)
      .filter(item => !visitDiscards.current.has(item.type === "message" ? item.message.id : item.before_message_id))
      .map(item => item.type === "message" ? live.get(item.message.id) ?? item : item);
  }, [hasContextWindow, context.data, visibleTimeline]);
  const displayedTimeline = hasContextWindow ? contextTimeline : visibleTimeline;
  const localAgentIds = useMemo(
    () => new Set(desktopLocalAgents.keys()),
    [desktopLocalAgents],
  );
  const artifactTimelineRef = useRef<TimelineItem[]>([]);
  const artifactExtractionTimeline = useMemo(() => {
    const prev = artifactTimelineRef.current;
    if (prev.length === displayedTimeline.length) {
      let onlyStreamingTextChanged = true;
      for (let i = 0; i < displayedTimeline.length; i += 1) {
        const nextItem = displayedTimeline[i]!;
        const prevItem = prev[i]!;
        if (nextItem === prevItem) continue;
        if (
          nextItem.type === "message" &&
          prevItem.type === "message" &&
          nextItem.message.id === prevItem.message.id &&
          nextItem.message.delivery_status === "running" &&
          prevItem.message.delivery_status === "running" &&
          nextItem.message.attachments === prevItem.message.attachments &&
          nextItem.message.tool_calls === prevItem.message.tool_calls
        ) {
          continue;
        }
        onlyStreamingTextChanged = false;
        break;
      }
      if (onlyStreamingTextChanged) {
        return prev;
      }
    }
    artifactTimelineRef.current = displayedTimeline;
    return displayedTimeline;
  }, [displayedTimeline]);

  const conversationArtifacts = useMemo(() => {
    if (!displayConversation) return [];
    return extractConversationArtifacts(artifactExtractionTimeline, {
      conversationId: displayConversation.id,
      isDesktop: isDesktopClient(),
      localAgentIds,
    });
  }, [displayConversation?.id, artifactExtractionTimeline, localAgentIds]);

  const agentNodeNames = useMemo(
    () => Object.fromEntries(publicAgents.filter(a => a.node_name).map(a => [a.agent_id!, a.node_name!])),
    [publicAgents],
  );
  const globalAgentIds = useMemo(
    () => publicAgents
      .filter(a => a.work_mode === "global" && (a.role !== "personal" || (a.owner_user_id ?? a.owner_id) === selfUserId))
      .map(a => a.agent_id!),
    [publicAgents, selfUserId],
  );
  const manageableWorkAgentIds = useMemo(
    () => publicAgents
      .filter(a => a.work_mode === "global" && (a.owner_user_id ?? a.owner_id) === selfUserId)
      .map(a => a.agent_id!),
    [publicAgents, selfUserId],
  );

  const conversationWorkCandidates = useMemo<SidebarWorkCandidate[]>(() => {
    if (!displayConversation) return [];
    const contactById = new Map((contactsQuery.data ?? []).map(c => [c.agent_id ?? c.user_id, c]));
    const out: SidebarWorkCandidate[] = [];
    const seen = new Set<string>();
    for (const p of displayConversation.participants ?? []) {
      if (p.type !== "agent" || p.is_deleted) continue;
      const agentId = p.id;
      if (!agentId || seen.has(agentId)) continue;
      seen.add(agentId);
      const contact = contactById.get(agentId);
      const canManage = Boolean(
        contact &&
          ((contact.owner_user_id && contact.owner_user_id === selfUserId) ||
            viewer?.team_role === "owner" ||
            viewer?.team_role === "admin"),
      );
      out.push({
        agentId,
        agentName: p.display_name || contact?.display_name || agentId,
        canManage,
      });
    }
    return out;
  }, [displayConversation, contactsQuery.data, selfUserId, viewer?.team_role]);

  const defaultTerminalAgentId = useMemo<string | null>(() => {
    if (!displayConversation || !isDesktopClient()) return null;
    if (classifyConversationKind(displayConversation) !== "direct-agent") return null;
    const agentParticipants = (displayConversation.participants ?? []).filter(
      p => p.type === "agent" && !p.is_deleted,
    );
    if (agentParticipants.length !== 1) return null;
    const targetId = agentParticipants[0]!.id;
    return desktopLocalAgents.has(targetId) ? targetId : null;
  }, [displayConversation, desktopLocalAgents]);
  const handleArtifactPanelOpen = useCallback(() => {
    if (!isMobile && desktopTasksOpen) {
      updateDesktopTasksOpen(false);
    }
    setShowGroupSettings(false);
    setGroupIdentityAnchor(null);
  }, [isMobile, desktopTasksOpen]);
  const visibleLocatorNotice = sourceNotice || (contextMissing || contextPageMissing ? "聊天已打开，但原消息已不可定位"
    : contextEnabled && context.isError ? (contextForbidden ? "无法读取此聊天" : "无法定位原消息，请重试")
    : isOnlineAuth && contextEnabled && context.isPending ? "正在加载原消息所在历史…" : locatorNotice);

  useEffect(() => {
    historyRequestRef.current?.controller.abort();
    jumpAbortRef.current?.abort();
    jumpAbortRef.current = null;
    clearMessageTargetHighlight(chatRootRef.current);
    if (deniedConversation.current !== conversationId) deniedConversation.current = undefined;
    conversationIdRef.current = conversationId;
    olderMessageIdsRef.current = null;
    setHistoryCursor(null);
    setHasMoreHistory(null);
    setIsLoadingHistory(false);
    setUnreadThreads([]);
    historyRequestRef.current = null;
    pendingLiveMessageIdsRef.current.clear();
    pendingDiscardedMessageIdsRef.current.clear();
    deltaBatcherRef.current?.clear();
    if (conversationId) {
      dispatch({ type: "reset", conversationId, timeline: [] });
    }
    return () => {
      deltaBatcherRef.current?.clear();
      jumpAbortRef.current?.abort();
      jumpAbortRef.current = null;
      clearMessageTargetHighlight(chatRootRef.current);
      threadRefresh.reset();
      if (conversationId) pruneDiscardedHistory(queryClient, conversationId, visitDiscards.current);
      visitDiscards.current.clear();
    };
  }, [conversationId, queryClient, selfUserId, threadRefresh]);

  // Seed the reducer with REST history whenever the active conversation or its
  // historical fetch changes.  Prefer the persistent cache, then fallback to
  // the current reducer state.
  useEffect(() => {
    if (!conversationId || !activeConversation || !messagesQuery.data) return;
    const pageRevision = messagesQuery.data.execution_cleanup_revision ?? 0;
    if (observeExecutionCleanup(conversationId, pageRevision) || pageRevision !== (cleanupRevisions.current.get(conversationId) ?? 0)) return;
    if (olderMessageIdsRef.current === null) {
      setHistoryCursor(messagesQuery.data.next_before_message_id);
      setHasMoreHistory(messagesQuery.data.next_before_message_id !== null);
    }
    const restored = messagesQuery.data.items.map((item): TimelineItem => {
      if (item.type !== "message") return item;
      const m = item.message;
      const cached = tokenUsageCache.current.get(m.id);
      if (cached) {
        return { type: "message", message: { ...m, token_usage: cached.token_usage, delivery_status: cached.delivery_status } };
      }
      // Fallback to existing reducer state (legacy merge path)
      if (m.token_usage) return item;
      const existing = streamState.conversation_id === conversationId
        ? streamState.messages.find((sm) => sm.id === m.id)
        : undefined;
      return existing?.token_usage
        ? { type: "message", message: { ...m, token_usage: existing.token_usage, delivery_status: existing.delivery_status } }
        : item;
    });
    const preserveMessageIds = new Set(pendingLiveMessageIdsRef.current);
    const discardedMessageIds = new Set(pendingDiscardedMessageIdsRef.current);
    if (olderMessageIdsRef.current) {
      // A latest-page refresh must leave already paginated history in place.
      const latestIds = new Set(restored.flatMap(item => item.type === "message" ? [item.message.id] : []));
      for (const id of olderMessageIdsRef.current) {
        if (!latestIds.has(id) && !discardedMessageIds.has(id)) preserveMessageIds.add(id);
      }
    }
    deltaBatcherRef.current?.flush();
    dispatch({ type: "reset", conversationId, timeline: restored, readThroughMessageId: messagesQuery.data.direct_read_through_message_id, preserveMessageIds, discardedMessageIds });
    if (messagesQuery.data.unread_threads !== undefined) {
      setUnreadThreads(messagesQuery.data.unread_threads);
    }
    pendingLiveMessageIdsRef.current.clear();
    pendingDiscardedMessageIdsRef.current.clear();
  }, [conversationId, Boolean(activeConversation), messagesQuery.data]);

  const historyCursorRef = useRef<string | null>(null);
  historyCursorRef.current = historyCursor;
  const hasMoreHistoryRef = useRef<boolean | null>(null);
  hasMoreHistoryRef.current = hasMoreHistory;
  const streamMessagesRef = useRef<Message[]>([]);
  streamMessagesRef.current = streamState.messages;

  const flashLocatedRoot = useCallback((rootId: string): boolean => {
    const element = Array.from(chatRootRef.current?.querySelectorAll<HTMLElement>("[id^=chat-message-][data-message-id]") ?? []).find(
      (node) => node.dataset.messageId === rootId
    );
    if (!element) return false;
    notifyMessageScrollerNavigation(element);
    element.scrollIntoView?.({ block: "center", behavior: "smooth" });
    flashMessageTarget(element, chatRootRef.current);
    return true;
  }, []);

  const handleJumpToUnreadThread = useCallback(async (rootId: string): Promise<UnreadThreadJumpOutcome> => {
    if (!conversationId || !activeConversation) return "failed";
    if (streamMessagesRef.current.some((m) => m.id === rootId)) {
      if (flashLocatedRoot(rootId)) return "located";
    }
    jumpAbortRef.current?.abort();
    const controller = new AbortController();
    jumpAbortRef.current = controller;
    let cursor = historyCursorRef.current;
    let hasMore = hasMoreHistoryRef.current === true;
    const maxPages = 20;
    try {
      for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
        if (controller.signal.aborted || conversationIdRef.current !== conversationId) return "located";
        if (!hasMore || !cursor) return "limit_exceeded";
        const page = await listMessages(conversationId, {
          limit: HISTORY_PAGE_SIZE,
          beforeMessageId: cursor,
          view: "summary",
          signal: controller.signal,
        });
        if (controller.signal.aborted || conversationIdRef.current !== conversationId) return "located";
        const olderIds = olderMessageIdsRef.current ?? new Set<string>();
        olderMessageIdsRef.current = olderIds;
        let foundInPage = false;
        for (const item of page.items) {
          const messageId = item.type === "message" ? item.message.id : !("type" in item) ? (item as Message).id : null;
          if (!messageId) continue;
          olderIds.add(messageId);
          if (messageId === rootId) foundInPage = true;
        }
        dispatch({ type: "prepend_history", timeline: page.items });
        cursor = page.next_before_message_id;
        hasMore = page.next_before_message_id !== null;
        setHistoryCursor(cursor);
        setHasMoreHistory(hasMore);
        if (foundInPage) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
          if (!controller.signal.aborted && conversationIdRef.current === conversationId) {
            flashLocatedRoot(rootId);
          }
          return "located";
        }
      }
      return "limit_exceeded";
    } catch {
      if (controller.signal.aborted) return "located";
      return "failed";
    } finally {
      if (jumpAbortRef.current === controller) jumpAbortRef.current = null;
    }
  }, [conversationId, Boolean(activeConversation), flashLocatedRoot]);

  const loadOlderMessages = useCallback(async () => {
    if (!conversationId || !activeConversation || !historyCursor || hasMoreHistory !== true || isLoadingHistory) return;
    const request = historyRequestRef.current;
    if (request?.conversationId === conversationId && request.cursor === historyCursor) return;
    const controller = new AbortController();
    historyRequestRef.current = { conversationId, cursor: historyCursor, controller };
    setIsLoadingHistory(true);
    try {
      const page = await listMessages(conversationId, {
        limit: HISTORY_PAGE_SIZE,
        beforeMessageId: historyCursor,
        view: "summary",
        signal: controller.signal
      });
      if (conversationIdRef.current !== conversationId || controller.signal.aborted) return;
      const pageRevision = page.execution_cleanup_revision ?? 0;
      if (observeExecutionCleanup(conversationId, pageRevision) || pageRevision !== (cleanupRevisions.current.get(conversationId) ?? 0)) return;
      const olderIds = olderMessageIdsRef.current ??= new Set();
      for (const item of page.items) {
        if (item.type === "message") olderIds.add(item.message.id);
        else if (!("type" in item)) olderIds.add((item as Message).id);
      }
      dispatch({ type: "prepend_history", timeline: page.items });
      setHistoryCursor(page.next_before_message_id);
      setHasMoreHistory(page.next_before_message_id !== null);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      if (
        historyRequestRef.current?.conversationId === conversationId
        && historyRequestRef.current.cursor === historyCursor
      ) {
        historyRequestRef.current = null;
      }
      if (conversationIdRef.current === conversationId) {
        setIsLoadingHistory(false);
      }
    }
  }, [conversationId, Boolean(activeConversation), hasMoreHistory, historyCursor, isLoadingHistory, queryClient]);

  useEffect(() => {
    locatedRef.current = "";
    setLocatorNotice("");
    clearMessageTargetHighlight(chatRootRef.current);
  }, [conversationId, locatorMessageId, cleanupRevision, membershipReady, location.key]);

  useEffect(() => {
    if (!locatorMessageId || !conversationId || locatedRef.current === `${conversationId}:${locatorMessageId}`) return;
    if ((messagesQuery.isError && !visibleTimeline.length) || (conversationDetailQuery.isError && !activeConversation)) {
      setLocatorNotice("无法读取此聊天"); return;
    }
    if (!activeConversation || messagesQuery.isLoading || hasMoreHistory === null || isLoadingHistory) return;
    const messageExists = displayedTimeline.some(item => item.type === "message" && item.message.id === locatorMessageId);
    if (!messageExists) {
      if (contextTarget) return;
      if (hasMoreHistory) {
        setLocatorNotice("正在加载原消息所在历史…");
        void loadOlderMessages().catch(() => { setLocatorNotice("历史读取失败，请重新打开链接重试"); locatedRef.current = `${conversationId}:${locatorMessageId}`; });
      } else if (streamState.messages.length || messagesQuery.data?.items.length === 0) {
        setLocatorNotice("聊天已打开，但原消息已不可定位");
      }
      return;
    }
    const frame = requestAnimationFrame(() => {
      const element = Array.from(chatRootRef.current?.querySelectorAll<HTMLElement>("[id^=chat-message-][data-message-id]") ?? []).find(node => node.dataset.messageId === locatorMessageId);
      if (!element) return;
      notifyMessageScrollerNavigation(element);
      element.scrollIntoView?.({ block: "center", behavior: "instant" });
      locatedRef.current = `${conversationId}:${locatorMessageId}`;
      if (explicitLocator) {
        flashMessageTarget(element, chatRootRef.current);
        setLocatorNotice("已定位原消息");
      } else {
        setLocatorNotice("");
        setCleanupAnchor(null);
        if (stateReturnAnchor && location.state) {
          const { returnAnchorMessageId: _, ...rest } = location.state as Record<string, unknown>;
          navigate(location.pathname + location.search, {
            replace: true,
            state: Object.keys(rest).length ? rest : undefined,
          });
        }
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [locatorMessageId, explicitLocator, conversationId, messagesQuery.isError, messagesQuery.isLoading, messagesQuery.data, conversationDetailQuery.isError, activeConversation, hasMoreHistory, isLoadingHistory, displayedTimeline, contextTarget, loadOlderMessages, location.key]);

  // Captures the latest sendersById via a ref so a fresh agents fetch becomes
  // visible to in-flight reducer dispatches without recreating the user stream.
  const sendersByIdRef = useRef(sendersById);
  sendersByIdRef.current = sendersById;

  function retireConversationReads(id: string) {
    if (conversationIdRef.current === id) {
      threadRefresh.reset();
      mountedVisitKeyRef.current = null;
    }
    queryClient.removeQueries({queryKey: ["chat", "thread", id]});
    readingPositions.delete(id);
    retireChatReadCache(queryClient, id);
    if (historyRequestRef.current?.conversationId === id) {
      historyRequestRef.current.controller.abort();
      historyRequestRef.current = null;
    }
    for (const [messageId, usage] of tokenUsageCache.current) {
      if (usage.conversationId === id) tokenUsageCache.current.delete(messageId);
    }
    if (conversationIdRef.current !== id) return;
    pendingLiveMessageIdsRef.current.clear();
    pendingDiscardedMessageIdsRef.current.clear();
    olderMessageIdsRef.current = null;
    setHistoryCursor(null);
    setHasMoreHistory(null);
    setIsLoadingHistory(false);
    deltaBatcherRef.current?.clear();
    dispatch({ type: "retire_history", conversationId: id });
  }

  function closeDeniedConversation(id: string) {
    deniedConversation.current = id;
    void desktopHistory?.invalidate({action:"forget",conversation_id:id}).catch(() => {});
    retireConversationReads(id);
    queryClient.setQueryData<Conversation[]>(["chat", "conversations"], rows => rows?.filter(c => c.id !== id));
    const account = useAuthStore.getState().user?.id;
    forgetComposerConversation(composerStoreFor(account ?? null), id);
    if (account) void forgetInteractionBackground(account, id).catch(() => {});
    setShowGroupSettings(false);
    setWorkspaceError({ conversationId: "", kind: "access", message: i18n.language.startsWith("zh") ? "此聊天已不可访问。" : "This conversation is no longer accessible." });
    navigate("/chat", { replace: true });
  }

  async function refreshSidebarMembership(priorAnchor?: string | null) {
    const key = ["chat", "conversations"];
    const cached = queryClient.getQueryData<Conversation[]>(key) ?? [];
    const account = useAuthStore.getState().user?.id;
    const conversations = await queryClient.fetchQuery({ queryKey: key, queryFn: listConversations, retry: false });
    if (useAuthStore.getState().user?.id !== account) return;
    for (const chat of conversations) observeExecutionCleanup(chat.id, chat.execution_cleanup_revision, priorAnchor);
    const allowed = new Set(conversations.map(c => c.id));
    for (const previous of cached) {
      if (allowed.has(previous.id) || conversationIdRef.current === previous.id) continue;
      retireConversationReads(previous.id);
      forgetComposerConversation(composerStoreFor(account ?? null), previous.id);
      if (account) void forgetInteractionBackground(account, previous.id).catch(() => {});
    }
    restoreComposerMembership(composerStoreFor(account ?? null), allowed);
  }

  async function recheckActiveMembership(options?: { gate?: boolean }) {
    const active = conversationIdRef.current;
    const account = useAuthStore.getState().user?.id;
    const check = ++membershipCheck.current;
    if (!active || !account) {
      setCheckingMembership(null);
      return;
    }
    const current = () => membershipCheck.current === check &&
      conversationIdRef.current === active && useAuthStore.getState().user?.id === account;
    const gate = Boolean(options?.gate);
    // Only explicit membership_changed / deleted events gate the active pane before rechecking.
    // Routine stream recovery and retry recheck in the background so loaded messages never flash away.
    if (gate) setCheckingMembership(active);
    const key = ["chat", "conversation-detail", active, account];
    await queryClient.cancelQueries({ queryKey: key });
    if (!current()) {
      if (membershipCheck.current === check) setCheckingMembership(null);
      return;
    }
    let detailOk = false;
    const priority = gate || !queryClient.getQueryData(key) ? "high" : undefined;
    try {
      await queryClient.fetchQuery({
        queryKey: key,
        queryFn: ({signal}) => getConversation(active, signal, priority),
        staleTime: 0,
        retry: false
      });
      if (current()) {
        detailOk = true;
      }
    } catch (error) {
      if (current() && isAccessDenied(error)) {
        closeDeniedConversation(active);
        return;
      }
      // Transient network/5xx error: keep any already-loaded conversation mounted and avoid
      // wedging membershipReady=false so later online/recovery events can self-heal.
      return;
    } finally {
      if (membershipCheck.current === check) setCheckingMembership(null);
    }
    if (detailOk && current()) await queryClient.invalidateQueries({ queryKey: ["chat", "messages", active] });
  }

  useEffect(() => {
    if (conversationId && membershipReady && accessDenied) closeDeniedConversation(conversationId);
  }, [accessDenied, conversationId, membershipReady]);

  // Subscribe to owner-scoped status events so all node/agent status indicators
  // in the Chat workspace (Node chip, sidebar status dot, mention candidate
  // status) update in real time when a Gateway connects or disconnects.
  // Mirrors the pattern used by nodes-page.tsx and agent-status-ws-consumer.ts.
  useEffect(() => {
    const dispose = subscribeUserStream({
      onRecovery: async snapshot => {
        threadRefresh.reset();
        const priorAnchor = visibleReadingAnchor();
        // Recovery can skip discards, so only an ordinary refresh retains older pages.
        olderMessageIdsRef.current = null;
        for (const [id, revision] of Object.entries(snapshot?.executionCleanupRevisions ?? {})) {
          observeExecutionCleanup(id, revision, priorAnchor);
        }
        // The selected chat is reauthorized independently before stream replay.
        void refreshSidebarMembership(priorAnchor).catch(() => {});
        queryClient.removeQueries({queryKey: ["chat", "message-context", conversationIdRef.current]});
        await recheckActiveMembership();
        void queryClient.invalidateQueries({ queryKey: ["chat", "thread", conversationIdRef.current] });
        // The account-wide membership subscriber restores contacts on this same recovery.
        // A cold node command catalog can take minutes. It is independent of
        // the membership check that must finish before live messages resume.
        invalidateMessagePreviews(queryClient);
        void queryClient.invalidateQueries({ queryKey: ["chat", "slash-candidates"] });
      },
      onEvent: (event) => {
        if (event.eventType === "conversation.execution_cleanup") {
          const { conversation_id: id, execution_cleanup_revision: revision } = event.payload;
          if (typeof id === "string" && typeof revision === "number" && observeExecutionCleanup(id, revision)) {
            void queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
            void queryClient.invalidateQueries({ queryKey: ["chat", "conversation-detail", id] });
          }
          return;
        }
        if (event.eventType === "conversation.membership_changed" || event.eventType === "conversation.deleted") {
          const id = event.payload.conversation_id;
          if (typeof id === "string") {
            if (id === conversationIdRef.current) setCheckingMembership(id);
            // Drop visible private content before the membership refresh, including
            // mounted blob previews. Remaining members reload from the server.
            retireConversationReads(id);
            invalidateMessagePreviews(queryClient, { conversationId: id, remove: true });
            queryClient.removeQueries({ queryKey: ["chat", "slash-candidates"] });
            if (id === conversationIdRef.current) void recheckActiveMembership({ gate: true }).catch(() => {});
            void refreshSidebarMembership().catch(() => {});
          }
          return;
        }
        if (event.eventType === "contacts.changed" || event.eventType === "user.profile_updated") {
          invalidateMessagePreviews(queryClient);
        }
        if ((event.eventType === "message.discarded" || event.eventType === "message.reconciled") && typeof event.payload.conversation_id === "string") {
          const mid = typeof event.payload.message_id === "string" ? event.payload.message_id : undefined;
          invalidateMessagePreviews(queryClient, { conversationId: event.payload.conversation_id, messageId: mid });
        }
        if (event.eventType === "agent.config.changed") void queryClient.invalidateQueries({ queryKey: ["chat", "slash-candidates"] });
        if (event.eventType === 'node.update_changed') void queryClient.invalidateQueries({queryKey:['chat','nodes']});
        if ((['node.update_wait_changed', 'relay.delivery_receipt', 'message.receipts_changed'].includes(event.eventType)) && event.payload.conversation_id === conversationIdRef.current) {
          refreshChatQueries(queryClient, {queryKey:['chat','messages',conversationIdRef.current]});
          refreshChatQueries(queryClient, {queryKey:['chat','thread',conversationIdRef.current]});
        }
        if (event.eventType === "conversation.read" && event.payload.conversation_id === conversationIdRef.current) {
          const readRoot = event.payload.thread_root_message_id;
          if (typeof readRoot === "string" && readRoot) {
            const remaining = typeof event.payload.thread_unread_count === "number"
              ? Math.max(0, Math.trunc(event.payload.thread_unread_count))
              : 0;
            dispatch({ type: "patch_thread_unread", rootMessageId: readRoot, unreadCount: remaining });
            const counts = new Map([[readRoot, remaining]]);
            threadRefresh.read(readRoot, remaining);
            setUnreadThreads(rows => updateUnreadThreads(rows, counts));
            patchPendingChatReads<ListMessagesResult>(queryClient, { queryKey: ["chat", "messages", conversationIdRef.current] }, page => ({
              ...page,
              unread_threads: page.unread_threads && updateUnreadThreads(page.unread_threads, counts),
              items: page.items.map(item => item.type === "message" && item.message.id === readRoot && item.message.thread
                ? { ...item, message: { ...item.message, thread: { ...item.message.thread, unread_count: remaining } } }
                : item),
            }));
          }
        }
        const threadRoot = event.payload.thread_root_message_id;
        if (typeof threadRoot === "string" && event.payload.conversation_id === conversationIdRef.current &&
            ["message.created", "message.sent", "message.completed", "message.reconciled", "message.discarded", "permission.request", "permission.submitted", "permission.resolved"].includes(event.eventType)) {
          const changedId = event.payload.message_id;
          refreshChatQueries(queryClient, {
            queryKey:["chat","thread",conversationIdRef.current,threadRoot],
            predicate:query => query.queryKey.length === 5 || (query.state.data as {items?: {message:Message}[]}|undefined)?.items?.some(item => item.message.id === changedId) === true,
          });
          const activeCid = conversationIdRef.current;
          if (activeCid && ["message.created", "message.sent", "message.completed", "message.reconciled", "message.discarded"].includes(event.eventType)) {
            threadRefresh.schedule(activeCid, threadRoot);
            scheduleChatList(queryClient);
          }
        }
        const chatEvent = toChatWsEvent(event.eventType, event.payload, event.eventId);
        if (chatEvent?.type === "message.created" && chatEvent.client_idempotency_key) {
          const wsMessage: Message = {
            id: chatEvent.message_id,
            conversation_id: chatEvent.conversation_id,
            sender: chatEvent.sender ?? { type: chatEvent.sender_type === "agent" ? "agent" : chatEvent.sender_type === "system" ? "system" : "user", id: chatEvent.sender_user_id, display_name: chatEvent.sender_display_name ?? null },
            sender_user_id: chatEvent.sender_user_id,
            sender_type: chatEvent.sender_type,
            content: chatEvent.content,
            attachments: chatEvent.attachments ?? [],
            delivery_status: chatEvent.delivery_status,
            created_at: chatEvent.created_at,
            permission_requests: [],
            ...(chatEvent.reply_to ? { reply_to: chatEvent.reply_to } : {}),
            ...(chatEvent.attachment_annotation ? { attachment_annotation: chatEvent.attachment_annotation } : {}),
            ...(chatEvent.attachment_annotations?.length ? { attachment_annotations: chatEvent.attachment_annotations } : {}),
            ...(chatEvent.thread_root_message_id ? { thread_root_message_id: chatEvent.thread_root_message_id } : {}),
            client_idempotency_key: chatEvent.client_idempotency_key,
          };
          reconcileConfirmedMessages(useAuthStore.getState().user?.id, [wsMessage]);
        }
        if (chatEvent?.type === "message.discarded") {
          if (chatEvent.conversation_id === conversationIdRef.current) visitDiscards.current.add(chatEvent.message_id);
          else pruneDiscardedHistory(queryClient, chatEvent.conversation_id, new Set([chatEvent.message_id]));
          pruneContextMessage(queryClient, chatEvent.conversation_id, chatEvent.message_id);
        }
        if (chatEvent && chatEvent.conversation_id === conversationIdRef.current) {
          if (messagesQueryFetchingRef.current && chatEvent.type !== "agent.config.changed") {
            if (chatEvent.type === "message.discarded") {
              pendingLiveMessageIdsRef.current.delete(chatEvent.message_id);
              pendingDiscardedMessageIdsRef.current.add(chatEvent.message_id);
            } else {
              pendingDiscardedMessageIdsRef.current.delete(chatEvent.message_id);
              pendingLiveMessageIdsRef.current.add(chatEvent.message_id);
            }
          }
          if (chatEvent.type === "message.delta") {
            deltaBatcherRef.current?.enqueue(chatEvent);
          } else {
            deltaBatcherRef.current?.flush();
            dispatch({ type: "event", event: chatEvent, sendersById: sendersByIdRef.current });
          }
        }
        if (applyRealtimeStatusEvent(queryClient, event)) {
          return;
        }
        if (
          event.eventType === "message.sent" ||
          event.eventType === "message.created" ||
          event.eventType === "message.reconciled" ||
          event.eventType === "relay.completed"
        ) {
          // bugfix-442: 新消息/回复到达——该会话的未读、preview、时间、排序都可能变。
          // 后端在收消息时已维护好这些字段，去抖后重新拉会话列表一次性反映。
          // message.sent = 用户发消息（repositories.py）；message.created = agent
          // 回复占位创建（event_bridge.py）；relay.completed = gateway 旧 relay 路径。
          // 前端不归一化 event_type，必须用点号 canonical 名（event_types.py）。
          // 注：message_created（下划线）是 _helpers.py 内的历史 DB 行识别 alias，
          // 后端不再 emit，不应出现在 onEvent 分支里。
          // 这条用户维流覆盖所有会话，同时驱动当前气泡和侧边栏权威缓存。
          const payload = event.payload as { conversation_id?: unknown };
          if (payload.conversation_id === conversationIdRef.current) {
            const messages = { queryKey: ["chat", "messages", conversationIdRef.current] };
            // A main-timeline message.sent can carry only an ID. It must preempt a slow prior page.
            if (typeof threadRoot === "string") {
              refreshChatQueries(queryClient, messages);
              void queryClient.invalidateQueries({ queryKey: ["chat", "attachment-annotations", conversationIdRef.current] });
            } else {
              void queryClient.invalidateQueries(messages);
            }
          }
          scheduleChatList(queryClient, typeof threadRoot === "string");
        }
      }
    });
    // Track offline state reactively and auto-recheck the active chat on return to online
    // so cold-open failures self-heal without forcing a manual Retry click.
    const handleOffline = () => {
      setBrowserOffline(true);
    };
    const handleOnline = () => {
      setBrowserOffline(false);
      if (useAuthStore.getState().accessToken && conversationIdRef.current) {
        void recheckActiveMembership().catch(() => {});
      }
    };
    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    return () => {
      deltaBatcherRef.current?.clear();
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
      dispose();
    };
  }, [queryClient]);

  function clearSendError(sourceConversationId: string) {
    setWorkspaceError((current) =>
      current?.kind === "send" && current.conversationId === sourceConversationId
        ? null
        : current
    );
  }

  function acceptCreatedMessage(created: Message) {
    clearSendError(created.conversation_id);
    if (created.thread_root_message_id) {
      void queryClient.invalidateQueries({ queryKey: ["chat", "messages", created.conversation_id] });
    }
    // HTTP success and attempt recovery share the message-id merge so either may
    // arrive before or after the WS echo and an in-flight history response.
    if (messagesQueryFetchingRef.current) {
      pendingDiscardedMessageIdsRef.current.delete(created.id);
      pendingLiveMessageIdsRef.current.add(created.id);
    }
    deltaBatcherRef.current?.flush();
    dispatch({ type: "append_optimistic", message: created });
    void queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
  }

  const acceptCreatedMessageRef = useRef(acceptCreatedMessage);
  acceptCreatedMessageRef.current = acceptCreatedMessage;
  const closeDeniedConversationRef = useRef(closeDeniedConversation);
  closeDeniedConversationRef.current = closeDeniedConversation;
  const localConversationsRef = useRef(localConversations);
  localConversationsRef.current = localConversations;
  const failedSendConversationIds = useFailedSendConversationIds(selfUserId);

  useEffect(() => {
    if (!selfUserId) return;
    void hydrateOptimisticSends(selfUserId, {
      isDirectChat: cid => localConversationsRef.current.find(c => c.id === cid)?.type === "direct",
    });
    return registerOptimisticCallbacks(selfUserId, {
      onConfirmed: message => acceptCreatedMessageRef.current(message),
      onRevoked: cid => {
        if (conversationIdRef.current === cid) {
          closeDeniedConversationRef.current(cid);
        } else {
          retireConversationReads(cid);
          queryClient.setQueryData<Conversation[]>(["chat", "conversations"], rows => rows?.filter(c => c.id !== cid));
          forgetComposerConversation(composerStoreFor(selfUserId), cid);
          void forgetInteractionBackground(selfUserId, cid).catch(() => {});
        }
      },
      onReadOnlyOrDissolved: cid => {
        void queryClient.invalidateQueries({ queryKey: ["chat", "conversation-detail", cid, selfUserId] });
        void queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
      },
    });
  }, [selfUserId, queryClient]);

  useEffect(() => {
    if (!selfUserId || !messagesQuery.data?.items.length) return;
    reconcileConfirmedMessages(
      selfUserId,
      messagesQuery.data.items.flatMap(item => item.type === "message" ? [item.message] : []),
    );
  }, [selfUserId, messagesQuery.data]);

  const sendMutation = useMutation({
    mutationFn: (payload: { conversationId: string; text: string; attachments: Attachment[]; replyToMessageId?:string; replyQuotedText?:string; interactionReply?: import("./interactive/types").InteractionReplyInput; idempotencyKey?: string }) =>
      createMessage({
        conversationId: payload.conversationId,
        content: payload.text,
        attachments: payload.attachments,
        interactionReply: payload.interactionReply,
        idempotencyKey: payload.idempotencyKey,
        replyToMessageId: payload.replyToMessageId,
        replyQuotedText: payload.replyQuotedText,
      }),
    onSuccess: acceptCreatedMessage,
    onError: (err, payload) => {
      if (conversationIdRef.current !== payload.conversationId) return;
      setWorkspaceError({
        conversationId: payload.conversationId,
        kind: "send",
        message: err instanceof InteractionSubmissionError ? t(`chat.interactive.${err.reason}Error`) : err instanceof Error ? err.message : t("chat.messagePane.sendError"),
        ...(err instanceof InteractionSubmissionError ? {submissionMessageId: err.submissionMessageId} : {})
      });
    }
  });

  // Auto-scroll is handled inside MessagePane via a ref on the messages container.

  const [pendingProjectContextShare, setPendingProjectContextShare] = useState<
    | { kind: "create"; payload: { agentIds: string[]; userIds: string[]; name?: string; visibility: "public" | "private" } }
    | { kind: "add"; conversationId: string; actors: Actor[] }
    | null
  >(null);

  const createGroupMutation = useMutation({
    mutationFn: (payload: { agentIds: string[]; userIds: string[]; name?: string; visibility: "public" | "private"; confirmProjectContextShare?: boolean }) =>
      createConversation({
        ...(payload.name ? { title: payload.name } : {}),
        type: "group",
        visibility: payload.visibility,
        confirm_project_context_share: payload.confirmProjectContextShare,
        participants: [
          ...payload.userIds.map(id => ({ type: "user" as const, id })),
          ...payload.agentIds.map(id => ({ type: "agent" as const, id })),
        ],
      }),
    onSuccess: (conv) => {
      setPendingProjectContextShare(null);
      setShowNewGroup(false);
      void queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
      navigate(`/chat/${conv.id}`);
    },
    onError: (err, payload) => {
      if ((err as { code?: string })?.code === "project_agent_cross_group_confirmation_required") {
        const { confirmProjectContextShare: _, ...basePayload } = payload;
        setPendingProjectContextShare({ kind: "create", payload: basePayload });
      }
    }
  });

  // feat-445-M1: fork from one completed agent reply → new branch chat with history
  // copied to that point. Refresh the canonical conversation cache, jump into the
  // branch, and surface a brief success toast.
  const forkMutation = useMutation({
    mutationFn: (payload: { conversationId: string; messageId: string }) =>
      forkConversation(payload.conversationId, payload.messageId),
    onSuccess: async (conv, payload) => {
      clearSendError(payload.conversationId);
      await queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
      navigate(`/chat/${conv.id}`);
      setForkToast(true);
    },
    onError: (err, payload) => {
      if (conversationIdRef.current !== payload.conversationId) return;
      setWorkspaceError({
        conversationId: payload.conversationId,
        kind: "send",
        message: err instanceof Error ? err.message : t("chat.messagePane.forkError")
      });
    }
  });

  // Auto-dismiss the fork toast 4s after it appears (matches in-app-toast cadence).
  useEffect(() => {
    if (!forkToast) return;
    const id = setTimeout(() => setForkToast(false), 4000);
    return () => clearTimeout(id);
  }, [forkToast]);

  // feat-438 决策 4: write operations refresh via react-query invalidation
  // (the backend emits no conversation-metadata WS events). Dissolve additionally
  // leaves the now-deleted conversation for the list empty state.
  const invalidateConversations = () =>
    void queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });

  // These four feed GroupSettings via mutateAsync so a rejection propagates to the
  // panel, which renders the error inline (the global workspace error toast sits below
  // the panel's z-index and would be hidden by the scrim / mobile full-screen).
  const syncConversationDetailCache = useCallback(
    (updated: Conversation | undefined) => {
      if (!updated) return;
      queryClient.setQueriesData<Conversation>(
        { queryKey: ["chat", "conversation-detail", updated.id] },
        (previous) => (previous ? { ...previous, ...updated } : previous),
      );
    },
    [queryClient],
  );

  const renameMutation = useMutation({
    mutationFn: (title: string) => updateConversation(conversationId!, { title }),
    onSuccess: (updated) => {
      syncConversationDetailCache(updated);
      invalidateConversations();
      void queryClient.invalidateQueries({ queryKey: ["work-conversation-names"] });
    }
  });

  const addParticipantsMutation = useMutation({
    mutationFn: ({ actors, confirmProjectContextShare }: { actors: Actor[]; confirmProjectContextShare?: boolean }) =>
      addParticipants(conversationId!, actors, { confirmProjectContextShare }),
    onSuccess: () => {
      setPendingProjectContextShare(null);
      invalidateConversations();
    }
  });

  const removeParticipantMutation = useMutation({
    mutationFn: (userId: string) => removeParticipant(conversationId!, userId),
    onSuccess: invalidateConversations
  });

  const dissolveMutation = useMutation({
    mutationFn: () => deleteConversation(conversationId!),
    onSuccess: () => {
      setShowGroupSettings(false);
      invalidateConversations();
      navigate("/chat");
    }
  });

  const groupSettingsBusy =
    renameMutation.isPending
    || addParticipantsMutation.isPending
    || removeParticipantMutation.isPending
    || dissolveMutation.isPending;

  function enterDistillMode(conversationId?: string) {
    setDistillMode(true);
    setDistillError(null);
    setDistillNotice(null);
    if (conversationId) {
      const conversation = (conversationsQuery.data ?? []).find((item) => item.id === conversationId);
      if (!conversation || !canDistillConversation(conversation)) {
        setDistillNotice(t("chat.distill.selectionRequired"));
        return;
      }
      setSelectedDistillConversationIds((prev) => {
        const next = new Set(prev);
        next.add(conversationId);
        return next;
      });
    }
  }

  function cancelDistillMode() {
    setDistillMode(false);
    setSelectedDistillConversationIds(new Set());
    setShowDistillDialog(false);
    setDistillError(null);
    setDistillNotice(null);
  }

  function toggleDistillConversation(conversationId: string) {
    const conversation = (conversationsQuery.data ?? []).find((item) => item.id === conversationId);
    if (!conversation || !canDistillConversation(conversation)) return;
    if (
      selectedDistillSourceNodeId
      && conversation.source_node_id !== selectedDistillSourceNodeId
    ) {
      return;
    }
    setDistillNotice(null);
    setSelectedDistillConversationIds((prev) => {
      const next = new Set(prev);
      if (next.has(conversationId)) next.delete(conversationId);
      else next.add(conversationId);
      return next;
    });
  }

  function openDistillDialog() {
    if (selectedDistillConversations.length === 0) {
      setDistillNotice(t("chat.distill.selectionRequired"));
      return;
    }
    setDistillNotice(null);
    const sourceAgentId = selectedDistillConversations[0]?.source_agent_id;
    const initialExecutionAgent = distillExecutionAgentOptions.find(
      (agent) => agent.agentId === sourceAgentId,
    ) ?? distillExecutionAgentOptions[0];
    setDistillExecutionAgentId(initialExecutionAgent?.agentId ?? "");
    setDistillTargetScope("agent");
    setDistillError(null);
    setShowDistillDialog(true);
  }

  async function getDistillExecutionReadiness(agentId: string): Promise<{
    distillerVisible: boolean;
    skillViewEnabled: boolean;
  }> {
    const [config, capabilities] = await Promise.all([
      getAgentConfig(agentId, "live"),
      getAgentCapabilities(agentId),
    ]);
    const capSkills = normalizeAllowlistOptions(capabilities.skills);
    const capTools = normalizeAllowlistOptions(capabilities.tools);
    return {
      distillerVisible: resolveEnabledSkills(
        config.skills ?? [],
        capSkills,
        config.skills_selection_mode,
      ).some(
        (skill) => skill.name === DISTILL_SKILL_NAME
      ),
      skillViewEnabled: resolveEnabledTools(config.tool_allowlist ?? [], capTools).includes("skill"),
    };
  }

  async function startDistillation() {
    if (!distillExecutionAgentId) return;
    if (selectedDistillConversations.length === 0) {
      setDistillError(t("chat.distill.selectionRequired"));
      setDistillNotice(t("chat.distill.selectionRequired"));
      return;
    }
    setDistillSubmitting(true);
    setDistillError(null);
    try {
      const readiness = await getDistillExecutionReadiness(distillExecutionAgentId);
      if (!readiness.distillerVisible && !readiness.skillViewEnabled) {
        setDistillError(t("chat.distill.requireDistillerAndSkillView"));
        return;
      }
      if (!readiness.distillerVisible) {
        setDistillError(t("chat.distill.requireDistiller"));
        return;
      }
      if (!readiness.skillViewEnabled) {
        setDistillError(t("chat.distill.requireSkillView"));
        return;
      }
      const result = await createDistillPrompt({
        sources: selectedDistillConversations.map((conversation) => ({
          conversationId: conversation.id,
          sourceAgentId: conversation.source_agent_id!,
        })),
        executionAgentId: distillExecutionAgentId,
        targetScope: distillTargetScope,
      });
      const conv = result.conversation;
      queryClient.setQueryData<Conversation[] | undefined>(["chat", "conversations"], (prev) => {
        const rest = (prev ?? []).filter((c) => c.id !== conv.id);
        return [conv, ...rest];
      });
      setDraftSeed({
        id: `distill-${conv.id}-${Date.now()}`,
        conversationId: conv.id,
        text: result.prompt,
      });
      setShowDistillDialog(false);
      setDistillMode(false);
      setSelectedDistillConversationIds(new Set());
      await queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
      navigate(`/chat/${conv.id}`);
    } catch {
      setDistillError(t("chat.distill.startError"));
    } finally {
      setDistillSubmitting(false);
    }
  }

  const waitingCachedAnchor = Boolean(cachedConversation && waitingForFreshAnchor);
  const showSavedHistory = Boolean(savedChat && !explicitLocator && !waitingCachedAnchor);
  const savedPage = useDesktopHistoryPage(conversationId ?? "", null, showSavedHistory && !locatorMessageId);
  const isOffline = isOfflineCached || browserOffline || (typeof navigator !== "undefined" && navigator.onLine === false);
  const detailError = conversationDetailQuery.isError && !isAccessDenied(conversationDetailQuery.error) && !activeConversation;
  const historyError = messagesQuery.isError && !accessDenied && !visibleTimeline.length;
  const historyReady = streamState.conversation_id === conversationId && hasMoreHistory !== null;
  const directCollaborationStatus = useMemo(() => {
    if (
      activeConversation?.type !== "direct" ||
      activeConversation.is_observer ||
      !headerAgentContext.agentId ||
      hasContextWindow ||
      isOffline ||
      !historyReady ||
      !selfUserId
    ) {
      return undefined;
    }
    return directAgentStatus(
      streamState.messages,
      selfUserId,
      headerAgentContext.displayStatus === "offline",
      headerAgentContext.displayStatus ? isAgentUnavailableForHandling(headerAgentContext.displayStatus) : false,
    );
  }, [
    activeConversation?.type,
    activeConversation?.is_observer,
    headerAgentContext.agentId,
    headerAgentContext.displayStatus,
    hasContextWindow,
    isOffline,
    historyReady,
    selfUserId,
    streamState.messages,
  ]);
  const waiting = Boolean(conversationId && (!activeConversation || !historyReady) && !detailError && !historyError && !isOffline);
  const [slowConversation, setSlowConversation] = useState<string | null>(null);
  useEffect(() => {
    setSlowConversation(null);
    if (!waiting || !conversationId) return;
    const timer = setTimeout(() => setSlowConversation(conversationId), 300);
    return () => clearTimeout(timer);
  }, [waiting, conversationId]);
  const historyStatus = isOffline && conversationId && (!activeConversation || !historyReady) ? (
    <div className="chat-history-status" role="status" data-testid="offline-history-status">
      {isSoloLocalStarting
        ? t("chat.messagePane.soloStartingHistory")
        : isSoloLocalFailed
          ? t("chat.messagePane.soloFailedHistory")
          : t("chat.messagePane.offlineHistory")}
      {!isSoloLocalStarting && (
        <button
          type="button"
          className="im-btn"
          onClick={() =>
            isSoloLocalFailed
              ? void retryDesktopSoloStartupNow()
              : isOfflineCached
                ? retryOfflineSessionNow()
                : void recheckActiveMembership().catch(() => {})
          }
        >
          {isSoloLocalFailed ? t("realtime.soloStartup.retryStart") : t("realtime.retryNow")}
        </button>
      )}
    </div>
  ) : detailError || historyError ? (
    <div className="chat-history-status" role="alert">
      {t(detailError ? "chat.messagePane.detailLoadError" : "chat.messagePane.historyError")}
      <button type="button" className="im-btn" onClick={() => detailError
        ? void recheckActiveMembership().catch(() => {})
        : void messagesQuery.refetch()}>{t("common.retry")}</button>
    </div>
  ) : waiting && slowConversation === conversationId ? (
    <div className="chat-history-status" role="status">{t("chat.messagePane.loading")}</div>
  ) : null;

  const showList = !isMobile || !conversationId;
  const showDetail = !isMobile || Boolean(conversationId);
  const showFirstUseWelcome = !isOfflineCached && !conversationId && membershipStatus === "active" && isSingleMemberOwner && personalAgent.data !== undefined && !personalBinding && !personalSetupPending
    && conversationsQuery.data !== undefined && localConversations.length === 0;
  const soloState = useSoloWorkspaceState();
  const shouldAutoRouteSoloOnboarding =
    isDesktopSoloMode() &&
    showFirstUseWelcome &&
    personalAgent.dataUpdatedAt > 0 &&
    conversationsQuery.dataUpdatedAt > 0 &&
    !(location.state as { skipOnboarding?: boolean } | null)?.skipOnboarding;
  const visibleWorkspaceError = workspaceError?.conversationId === (conversationId ?? "")
    ? workspaceError
    : null;

  const openDirectChatWithContact = useCallback(async (contact: Contact) => {
    const chat = await createConversation({
      title: contact.display_name,
      type: "direct",
      participants: [contactActor(contact)]
    });
    await queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
    setShowNewChat(false);
    setShowGroupSettings(false);
    setGroupIdentityAnchor(null);
    navigate(`/chat/${chat.id}`);
  }, [navigate, queryClient]);

  const composeRequest = useRef(0);
  const [replacement, setReplacement] = useState<{ title: string; resolve: (confirmed: boolean) => void } | null>(null);
  // The action belongs to the account and screen where it was requested.
  useLayoutEffect(() => {
    setReplacement(null);
    return () => { ++composeRequest.current; };
  }, [selfUserId, location.key]);
  useEffect(() => () => replacement?.resolve(false), [replacement]);

  async function handleComposeMessage(target: string, text: string) {
    const request = ++composeRequest.current;
    const current = () => request === composeRequest.current && useAuthStore.getState().user?.id === selfUserId
      && composerStoreFor(selfUserId) === composerStore;
    async function writableDestination() {
      const destination = await getConversation(target);
      if (destination.can_write !== true || destination.dissolved_at || destination.external_source) {
        throw new Error(t('pa.composeUnavailable'));
      }
      return destination;
    }
    const destination = await writableDestination();
    if (!current()) return;
    const existing = composerStore.get(target);
    const hasConflict = hasComposeDraftConflict(existing, text);
    if (hasConflict) {
      const confirmed = await new Promise<boolean>(resolve => setReplacement({ title: destination.title || target, resolve }));
      if (!confirmed || !current()) return;
      await writableDestination();
      if (!current()) return;
      if (composerStore.get(target) !== existing) throw new Error(t('pa.draftChanged'));
    }
    if (hasConflict || existing?.draft !== text) {
      writeComposerSnapshot(composerStore, target, { ...EMPTY_COMPOSER_SNAPSHOT, draft: text, revision: randomUuid() });
    }
    // Write once. A delayed pane mount must not replay the replacement over a newer edit.
    setDraftSeed({ id: randomUuid(), conversationId: target, text, focusOnly: true });
    navigate(`/chat/${encodeURIComponent(target)}`);
  }

  function openThread(id: string) {
    if (id === threadLocator) return;
    navigate(`${location.pathname}?thread=${encodeURIComponent(id)}`, {
      replace: Boolean(threadLocator), state:threadLocator ? location.state : {...location.state,fromThreadTimeline:true},
    });
  }
  function closeThread() {
    if (location.state?.fromThreadTimeline) navigate(-1);
    else navigate(location.pathname,{replace:true,state:location.state});
  }
  const composerStore = composerStoreFor(selfUserId);
  const draftPreviews = useComposerDraftPreviews(composerStore, {
    image: i18n.language.startsWith("zh") ? "[图片]" : "[Image]",
    video: i18n.language.startsWith("zh") ? "[视频]" : "[Video]",
    file: i18n.language.startsWith("zh") ? "[文件]" : "[File]",
  });
  useEffect(() => {
    for (const c of localConversations) {
      if (c.can_write === false || Boolean(c.dissolved_at)) {
        clearComposerConversationDraft(composerStore, c.id);
      }
    }
    if (activeConversation && (activeConversation.can_write === false || Boolean(activeConversation.dissolved_at))) {
      clearComposerConversationDraft(composerStore, activeConversation.id);
    }
  }, [composerStore, localConversations, activeConversation]);
  const personalConversationId = personalBinding?.conversation_id ?? null;
  const handleSidebarTogglePin = useCallback(
    (target: Conversation) => {
      if (!isOnlineAuth || target.id === personalConversationId) return;
      void updateConversation(target.id, { is_pinned: !target.is_pinned })
        .then((updated) => {
          syncConversationDetailCache(updated);
          return queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
        })
        .catch(() => undefined);
    },
    [isOnlineAuth, personalConversationId, queryClient, syncConversationDetailCache],
  );
  const handleSidebarToggleMute = useCallback(
    (target: Conversation) => {
      if (!isOnlineAuth) return;
      void updateConversation(target.id, { is_muted: !target.is_muted })
        .then((updated) => {
          syncConversationDetailCache(updated);
          return queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
        })
        .catch(() => undefined);
    },
    [isOnlineAuth, queryClient, syncConversationDetailCache],
  );
  const handleSidebarMarkRead = useCallback(
    (target: Conversation) => {
      if (!isOnlineAuth) return;
      clearLocalUnreadFeedback(target.id);
      void markConversationAllRead(target)
        .then(() => {
          clearLocalUnreadFeedback(target.id);
          if (target.id === conversationIdRef.current) {
            setUnreadThreads([]);
          }
          void queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
          void queryClient.invalidateQueries({ queryKey: ["chat", "conversation-detail", target.id] });
          void queryClient.invalidateQueries({ queryKey: ["chat", "messages", target.id] });
        })
        .catch(() => undefined);
    },
    [isOnlineAuth, queryClient],
  );

  const savedOnlyChats = historyDirectory?.conversations.filter(c => desktopHistory?.visible(c.conversation_id)
    && (conversationsQuery.data !== undefined || listCacheCheckedFor === selfUserId)
    && !localConversations.some(row => row.id === c.conversation_id));

  const handleSidebarTabClosed = useCallback((tab: ArtifactTab) => {
    if (!isDesktopClient()) return;
    if (tab.source.kind === "browser") {
      void actOnDesktopSidebarBrowser({ tab_id: tab.source.tabId, action: "close" }).catch(() => {});
    } else if (tab.source.kind === "terminal") {
      const tabId = tab.source.tabId;
      const fallbackSessionId = tab.source.sessionId;
      void import("./artifacts/sidebar-terminal-runtime")
        .then(runtime => {
          const sid = runtime.disposePooledTerminal(tabId) ?? fallbackSessionId;
          if (sid) {
            void closeDesktopSidebarTerminal(sid).catch(() => {});
          }
        })
        .catch(() => {
          if (fallbackSessionId) {
            void closeDesktopSidebarTerminal(fallbackSessionId).catch(() => {});
          }
        });
    }
  }, []);

  if (shouldAutoRouteSoloOnboarding) {
    return <Navigate to="/onboarding" replace />;
  }
  const threadIsOpen = hasOpenThread || Boolean(threadLocator);
  // Desktop (>= 1024px) always docks the Artifact Panel inline — even when a Thread is open —
  // by temporarily collapsing the conversation sidebar (1180–1479px) or sidebar+main (1024–1179px).
  const artifactAsDrawer = isMobile || viewportWidth < 1024;
  const collapseSidebarForThreadArtifact =
    !artifactAsDrawer && threadIsOpen && viewportWidth >= 1024 && viewportWidth < 1480;
  const sidebarWidthEstimate =
    showList && !collapseSidebarForThreadArtifact
      ? viewportWidth >= 1024 && viewportWidth < 1200
        ? 236
        : 300
      : 0;
  const effectiveWorkspaceWidth = workspaceWidth > 0 ? workspaceWidth : Math.max(0, viewportWidth - (isMobile ? 0 : 64));
  const availableArtifactRowWidth = Math.max(0, effectiveWorkspaceWidth - sidebarWidthEstimate);

  return (
    <MentionDirectory viewer={viewer} contacts={contactsQuery.data}>
    <AvatarIdentities actors={workspaceActors} source="members">
    <ArtifactWorkspaceProvider
      conversationId={displayConversation?.id ?? null}
      conversationSupportsAnnotations={Boolean(displayConversation && !displayConversation.external_source)}
      inventory={conversationArtifacts}
      workCandidates={conversationWorkCandidates}
      defaultTerminalAgentId={defaultTerminalAgentId}
      onPanelOpen={handleArtifactPanelOpen}
      onTabClosed={handleSidebarTabClosed}
    >
    <ChatWorkspaceShell
      chatRootRef={chatRootRef}
      artifactAsDrawer={artifactAsDrawer}
      tasksRailOpen={isTasksRailVisible}
      threadOpen={threadIsOpen}
      viewportWidth={viewportWidth}
    >
      {(workReturnUrl || visibleLocatorNotice || hasContextWindow) && <div className="im-work-chat-navigation" role="status">
        {workReturnUrl && <button type="button" onClick={() => navigate(workReturnUrl)}>{t("agents.work.← 返回工作")}</button>}
        {visibleLocatorNotice && <span>{t(`agents.work.${visibleLocatorNotice}`, {defaultValue:visibleLocatorNotice})}</span>}
        {hasContextWindow && <>
          {context.hasPreviousPage && <button type="button" disabled={context.isFetching} onClick={() => void context.fetchPreviousPage()}>{t("chat.messagePane.earlierContext")}</button>}
          {context.hasNextPage && <button type="button" disabled={context.isFetching} onClick={() => void context.fetchNextPage()}>{t("chat.messagePane.laterContext")}</button>}
        </>}
        {contextEnabled && context.isError && !contextMissing && !contextPageMissing && !contextForbidden && <button type="button" onClick={() => {
          if (context.isFetchPreviousPageError) void context.fetchPreviousPage();
          else if (context.isFetchNextPageError) void context.fetchNextPage();
          else void context.refetch();
        }}>{t("common.retry")}</button>}
        {hasContextWindow && <button type="button" onClick={() => navigate(location.pathname, {replace: true, state: location.state})}>{t("chat.messagePane.latestContext")}</button>}
        {retrySourceLookup && <button type="button" onClick={() => void sourceLookup.refetch()}>{t("common.retry")}</button>}
      </div>}
      {forkToast && (
        <div className="fork-toast show" role="status" aria-live="polite">
          <div className="min-w-0 flex-1">
            <p className="t-title">{t("chat.messagePane.forkToastTitle")}</p>
            <p className="t-sub">{t("chat.messagePane.forkToastSub")}</p>
          </div>
        </div>
      )}
      {visibleWorkspaceError && (
        <div
          className="fixed left-4 top-4 z-50 flex max-w-xs items-start gap-3 rounded-2xl border border-[var(--im-danger)] bg-[oklch(0.98_0.02_25)] px-4 py-3 shadow-lg"
          role="alert"
        >
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-[var(--im-danger)]">
              {t(
                visibleWorkspaceError.kind === "access" ? "chat.messagePane.accessErrorTitle" : "chat.messagePane.sendErrorTitle"
              )}
            </p>
            <p className="mt-0.5 text-xs text-slate-700">{visibleWorkspaceError.message}</p>
            {visibleWorkspaceError.submissionMessageId && <Link className="text-xs underline" to={`/chat/${encodeURIComponent(visibleWorkspaceError.conversationId)}?message_id=${encodeURIComponent(visibleWorkspaceError.submissionMessageId)}`}>{t('chat.interactive.previousSubmission')}</Link>}
          </div>
          <button
            type="button"
            aria-label={t(
              visibleWorkspaceError.kind === "access" ? "chat.messagePane.accessErrorDismiss" : "chat.messagePane.sendErrorDismiss"
            )}
            className="shrink-0 rounded-full p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
            onClick={() => setWorkspaceError(null)}
          >
            ×
          </button>
        </div>
      )}
      {showFirstUseWelcome ? <FirstUseWelcome onNewChat={() => setShowNewChat(true)} /> : showList && (
        <ConversationSidebar
          joinRequestsEntry={<><JoinRequestsEntry /><LanEntry mode="sidebar" /></>}
          conversations={ordinaryConversations}
          searchConversations={sidebarConversations}
          savedChats={savedOnlyChats}
          emptyLabel={
            isOfflineCached && conversationsQuery.data === undefined
              ? isSoloLocalStarting
                ? t("chat.list.soloStartingEmpty")
                : isSoloLocalFailed
                  ? t("chat.list.soloFailedEmpty")
                  : t("chat.list.offlineEmpty")
              : (personalBinding ? t('pa.noOtherChats') : undefined)
          }
          personalAgentEntry={(showPersonalAgentError || personalAgent.data !== undefined) && <>
            {showPersonalAgentError && <div className="pa-entry pa-notice" role="status"><button type="button" onClick={() => void personalAgent.refetch()}>{t('pa.retry','个人助手暂不可用 · 重试')}</button></div>}
            {personalAgent.data !== undefined && (() => {
              const paContact = personalBinding?.agent_id
                ? publicAgents.find(a => a.agent_id === personalBinding.agent_id)
                : undefined;
              const paDisplayStatus = personalBinding?.agent_id
                ? (paContact
                  ? resolveContactStatus(paContact, {
                      runtime_unavailable: paContact.runtime_unavailable || personalBinding.status === "unavailable",
                    })
                  : personalBinding.status === "unavailable"
                    ? "offline"
                    : null)
                : null;
              return <PersonalAgentEntry
                name={personalBinding?.display_name ?? rawPersonalBinding?.display_name} agentId={personalBinding?.agent_id}
                status={paDisplayStatus ? avatarDotForStatus(paDisplayStatus) : null}
                disabled={paDisplayStatus === "disabled"}
                pending={personalSetupPending}
                conversation={personalBinding ? localConversations.find(c => c.id === personalBinding.conversation_id) : undefined}
                active={isPersonalConversation}
                hasFailedSend={Boolean(personalBinding && failedSendConversationIds.has(personalBinding.conversation_id))}
                draftPreview={personalBinding ? draftPreviews.get(personalBinding.conversation_id) : undefined}
                onToggleMute={isOnlineAuth ? handleSidebarToggleMute : undefined}
                onMarkRead={isOnlineAuth ? handleSidebarMarkRead : undefined}
                onSelect={() => personalBinding
                  ? navigate(`/chat/${personalBinding.conversation_id}`)
                  : personalSetupPending
                    ? setShowPersonalAgentSetup(true)
                    : navigate('/onboarding')}
              />;
            })()}
          </>}
          selfUserId={selfUserId}
          activeConversationId={conversationId ?? null}
          onSelect={(id) => navigate(`/chat/${id}`, {flushSync:Boolean(desktopHistory?.visible(id))})}
          searchMessages={searchMessages}
          initialSearch={queryClient.getQueryData(["chat", "sidebar-search", selfUserId])}
          onSearchChange={state => queryClient.setQueryData(["chat", "sidebar-search", selfUserId], state)}
          onSelectMessage={(id, messageId, threadRoot) => navigate(`/chat/${encodeURIComponent(id)}?message_id=${encodeURIComponent(messageId)}${threadRoot ? `&thread=${encodeURIComponent(threadRoot)}` : ""}`)}
          onNewChat={() => setShowNewChat(true)}
          onDiscover={soloState.isSoloPersonalOnly ? undefined : () => setShowPublicGroups(true)}
          onNewGroup={() => setShowNewGroup(true)}
          soloMode={soloState.isSoloPersonalOnly}
          onInviteOrPair={soloState.isSoloOwnerSession ? () => navigate("/settings/remote-access") : undefined}
          onJoinTeam={soloState.isSoloHostDesktop ? () => setShowWorkspaceSwitch(true) : undefined}
          contacts={contactsQuery.data}
          onStartDirectChat={openDirectChatWithContact}
          onOpenPeopleDirectory={soloState.isSoloPersonalOnly ? undefined : () => navigate("/people")}
          distillMode={distillMode}
          selectedDistillConversationIds={selectedDistillConversationIds}
          selectedDistillSourceNodeId={selectedDistillSourceNodeId}
          selectedDistillEligibleCount={selectedDistillConversations.length}
          distillNotice={distillNotice}
          onToggleDistillConversation={toggleDistillConversation}
          onEnterDistillMode={DISTILL_ENTRY_ENABLED ? enterDistillMode : undefined}
          onCancelDistillMode={cancelDistillMode}
          onStartDistill={openDistillDialog}
          draftPreviews={draftPreviews}
          personalConversationId={personalConversationId}
          onTogglePin={isOnlineAuth ? handleSidebarTogglePin : undefined}
          onToggleMute={isOnlineAuth ? handleSidebarToggleMute : undefined}
          onMarkRead={isOnlineAuth ? handleSidebarMarkRead : undefined}
          agents={publicAgents.map(a => ({
            agent_id: a.agent_id!,
            display_name: a.display_name,
            status: contactPresenceStatus(a),
            displayStatus: resolveContactStatus(a),
          }))}
        />
      )}
      {isMobile && conversationId && !threadLocator && <button className="chat-pane-back chat-workspace-back" type="button"
        aria-label={t("common.back")} onClick={() => navigate("/chat")}><ArrowLeft size={20} /></button>}
      {!showFirstUseWelcome && showDetail && (() => {
        const offlineMissing = isOffline ? <p className="chat-history-status">{t("chat.messagePane.savedMiss")}</p> : null;
        const pendingEmpty = historyStatus ?? offlineMissing;
        if (displayConversation) {
          return (
          <MessagePane
            key={`messages:${displayConversation.id}`}
            readingPositions={canTrackLiveReading ? readingPositions : undefined}
            remoteEnabled={Boolean(isOnlineAuth && activeConversation)}
            allowSavedHistory={showSavedHistory}
            saved={savedPage}
            isOffline={isOffline}
            initialHistoryStatus={!activeConversation || hasContextWindow || !historyReady || historyError
              ? <>{showSavedHistory ? pendingEmpty : historyStatus}</> : undefined}
            lifecycleNotice={activeConversation && isOnlineAuth
              ? activeConversation.write_blocked_reason === 'agent_private' || activeConversation.write_blocked_reason === 'agent_project_restricted'
                ? undefined
                : activeConversation.participants.filter(actor => actor.type === 'agent').map(actor => <AgentLifecycleChatNotice key={actor.id} agentId={actor.id} name={actor.display_name || actor.id} deleted={actor.is_deleted} />)
              : undefined}
            onJoin={activeConversation && isOnlineAuth ? async () => { await joinConversation(activeConversation.id); await queryClient.invalidateQueries({ queryKey: ["chat"] }); } : undefined}
            onOpenTasks={supportsConversationTasks ? toggleConversationTasks : undefined}
            tasksOpen={isTasksRailVisible}
            onThreadOpenChange={setHasOpenThread}
            conversation={displayConversation}
            forwardTargets={sidebarConversations}
            historyProcess={activeConversation && selfUserId ? {
              accountId: selfUserId,
              revision: cleanupRevision,
              load: async (messageId, signal) => {
                const id = activeConversation.id;
                try {
                  const detail = await getMessageDetail(id, messageId, signal);
                  signal.throwIfAborted();
                  observeExecutionCleanup(id, detail.execution_cleanup_revision);
                  if (detail.execution_cleanup_revision !== cleanupRevision ||
                      conversationIdRef.current !== id || useAuthStore.getState().user?.id !== selfUserId) {
                    throw new Error("Message detail belongs to an obsolete conversation view");
                  }
                  return detail.message;
                } catch (error) {
                  if (isAccessDenied(error) && !signal.aborted) {
                    void queryClient.invalidateQueries({ queryKey: ["chat", "conversation-detail", id] });
                  }
                  throw error;
                }
              }
            } : undefined}
            timeline={displayedTimeline}
            directReadThroughId={displayConversation.type === "direct" ? streamState.readThroughMessageId : undefined}
            focusMessageId={locatorMessageId}
            initialThreadId={activeConversation || showSavedHistory ? threadLocator : null}
            threadMessageId={explicitLocator}
            threadVisitKey={location.key}
            unreadThreads={hasContextWindow ? undefined : unreadThreads}
            onJumpToUnreadThread={handleJumpToUnreadThread}
            onOpenThread={openThread}
            onCloseLocatedThread={closeThread}
            cooperationAgent={activeConversation && messagesQuery.isSuccess && !messagesQuery.isFetching && hasMoreHistory === false && messagesQuery.data.items.length === 0 ? cooperationAgent : undefined}
            returnNavigation={location.state?.personalAgentReturn && personalBinding && !isPersonalConversation
              ? <button type="button" onClick={()=>navigate(`/chat/${encodeURIComponent(personalBinding.conversation_id)}`)}>{t('pa.return','← 返回个人助手')}</button>
              : typeof location.state?.sourceReturnUrl==='string' && /^\/chat\/[^/?#]+(?:\?[^#]*)?$/.test(location.state.sourceReturnUrl)
                ? <button type="button" onClick={()=>navigate(location.state.sourceReturnUrl)}>{t('pa.returnSource','← 返回刚才的聊天')}</button>
                : undefined}
            collaborationContent={activeConversation?.type === 'direct' && !activeConversation.is_observer && headerAgentContext.agentId ?
              <PersonalAgentCollaboration
                agentId={headerAgentContext.agentId}
                state={isPersonalConversation ? personalAgent.data : undefined}
                status={directCollaborationStatus}
              /> : undefined}
            onReadMessage={!activeConversation || !canTrackLiveReading ? undefined : (messageId) => {
              if (activeConversation.is_member === false) return;
              void markConversationRead(activeConversation.id, messageId).then(() => queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] })).catch(() => undefined);
            }}
            onPreferenceChange={activeConversation && isOnlineAuth ? patch => updateConversation(activeConversation.id, patch).then(updated => {
              queryClient.setQueryData(["chat", "conversation-detail", activeConversation.id, selfUserId], updated);
              return queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
            }) : undefined}
            onCredentialConverged={(messageId, credentialRequest) => {
              const cid = displayConversation.id;
              dispatch({ type: "converge_credential_request", conversationId: cid, messageId, credentialRequest });
            }}
            agentNodeNames={agentNodeNames}
            globalAgentIds={globalAgentIds}
            manageableWorkAgentIds={manageableWorkAgentIds}
            mentionCandidates={mentionCandidates}
            composerStore={composerStore}
            onExitContext={hasContextWindow ? () => navigate(location.pathname, { replace: true, state: location.state }) : undefined}
            draftSeed={draftSeed}
            contacts={contactsQuery.data}
            teamDiscoveryEnabled={!soloState.isSoloPersonalOnly}
            onStartDirectChat={openDirectChatWithContact}
            onComposeMessage={handleComposeMessage}
            slashSkills={slashSkills}
            slashCommands={slashCommands}
            configLabel={isPersonalConversation ? undefined : headerAgentContext.agentId && !publicAgents.some(a => a.agent_id === headerAgentContext.agentId && (a.owner_user_id ?? a.owner_id) === selfUserId) ? t("agents.publicProfile") : undefined}
            nodeName={headerAgentContext.nodeName}
            nodeStatus={headerAgentContext.nodeStatus}
            headerAgentHealth={headerAgentContext.health}
            headerAgentDisplayStatus={headerAgentContext.displayStatus}
            onRetryProcessing={activeConversation && isOnlineAuth ? async (noticeMessageId) => {
              const updated = await retryProcessing(activeConversation.id, noticeMessageId);
              const ev = toChatWsEvent("message.reconciled", { ...updated, message_id: updated.id });
              if (ev) dispatch({ type: "event", event: ev });
              void queryClient.invalidateQueries({ queryKey: ["chat", "messages", activeConversation.id] });
            } : undefined}
            nodeId={headerAgentContext.nodeId}
            nodeUpdate={headerAgentContext.nodeUpdate}
            onSend={(text, attachments, interactionReply, idempotencyKey, replyToMessageId, replyQuotedText) => sendMutation.mutateAsync({
              conversationId: displayConversation.id,
              text,
              attachments, interactionReply, idempotencyKey, replyToMessageId, replyQuotedText
            })}
            useDirectOutbox
            onRecovered={acceptCreatedMessage}
            onSendFailure={() => setWorkspaceError({
              conversationId: displayConversation.id,
              kind: "send",
              message: t("chat.messagePane.sendError")
            })}
            sendError={visibleWorkspaceError?.kind === "send" ? visibleWorkspaceError.message : null}
            selfUserId={selfUserId}
            isSending={
              sendMutation.isPending
              && sendMutation.variables?.conversationId === displayConversation.id
            }
            onDraftSeedConsumed={() => setDraftSeed(null)}
            isDirectChat={conversationKind === "direct-agent"}
            agentOnline={headerAgentContext.nodeStatus === "online"}
            onFork={activeConversation && isOnlineAuth ? (messageId) => forkMutation.mutate({
              conversationId: activeConversation.id,
              messageId
            }) : undefined}
            forkPending={forkMutation.isPending}
            hasMoreHistory={hasContextWindow ? context.hasPreviousPage : hasMoreHistory}
            isLoadingHistory={hasContextWindow ? context.isFetchingPreviousPage : isLoadingHistory}
            onLoadOlder={() => {
              if (hasContextWindow) {
                if (context.hasPreviousPage && !context.isFetching) void context.fetchPreviousPage();
              } else void loadOlderMessages();
            }}
            isMobile={isMobile}
            onRename={!activeConversation || !isOnlineAuth || activeConversation.can_write === false ? undefined : isPersonalConversation ? async title=>{await renamePersonalAgent(title);await Promise.all([queryClient.invalidateQueries({queryKey:['personal-agent']}),queryClient.invalidateQueries({queryKey:['chat']})]);} : title=>renameMutation.mutateAsync(title)}
            onOpenConfig={
              !activeConversation || activeConversation.is_observer ? undefined : isPersonalConversation
                ? () => personalBinding && !personalAgent.data?.creation ? navigate(`/settings/agents/${personalBinding.agent_id}`) : setShowPersonalAgentSetup(true)
                : isGroupKind
                ? () => setShowGroupSettings(true)
                : headerAgentContext.agentId && (publicAgents.some(a => a.agent_id === headerAgentContext.agentId) || agentsQuery.data?.some(a => a.agent_id === headerAgentContext.agentId))
                  ? () => navigate(`/settings/agents/${headerAgentContext.agentId}`)
                  : undefined
            }
          />
          );
        }
        if (conversationId) {
          return (
            <PendingConversationPane>
              {historyStatus}
            </PendingConversationPane>
          );
        }
        return !isMobile ? (
          <WorkspaceWelcome assistant={personalBinding ?? null} setupPending={personalSetupPending}
            conversation={localConversations.find(c => c.id === personalBinding?.conversation_id)}
            onStart={text => personalBinding ? handleComposeMessage(personalBinding.conversation_id, text) : Promise.resolve()}
            onNewChat={() => setShowNewChat(true)} />
        ) : null;
      })()}
      {replacement && (
        <Dialog.Root open onOpenChange={open => { if (!open) setReplacement(null); }}>
          <Dialog.Portal>
            <Dialog.Overlay className="pa-dialog-overlay" />
            <Dialog.Content className="pa-dialog">
              <Dialog.Title>{t('pa.replaceDraft')}</Dialog.Title>
              <Dialog.Description>{t('pa.replaceDraftDetail', { title: replacement.title })}</Dialog.Description>
              <footer>
                <Dialog.Close type="button" className="pa-secondary">{t('common.cancel')}</Dialog.Close>
                <button type="button" className="im-btn im-btn-primary" onClick={() => {
                  replacement.resolve(true);
                  setReplacement(null);
                }}>{t('pa.replaceDraftAction')}</button>
              </footer>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      )}
      {showPersonalAgentSetup && personalAgent.data && <PersonalAgentDialog state={personalAgent.data} nodes={nodesQuery.data??[]} onClose={()=>setShowPersonalAgentSetup(false)} onCreated={id=>{setShowPersonalAgentSetup(false);navigate(`/chat/${id}`);}}/>}
      {!showFirstUseWelcome && showDetail && displayConversation && (
        <DesktopSidebarHostPanel
          asDrawer={artifactAsDrawer}
          isMobile={isMobile}
          availableRowWidth={availableArtifactRowWidth}
        />
      )}
      {isTasksRailVisible && activeConversation && (
        <ConversationTasksPanel
          key={`tasks:${selfUserId ?? ""}:${activeConversation.id}`}
          conversationId={activeConversation.id}
          canCreate={Boolean(activeConversation.can_write && !activeConversation.dissolved_at)}
          mobile={isMobile}
          filter={tasksFilter}
          onFilterChange={updateTasksFilter}
          onClose={() => (isMobile ? setMobileTasksOpen(false) : updateDesktopTasksOpen(false))}
          onOpenThread={openThread}
          onRevoked={() => {
            if (isMobile) setMobileTasksOpen(false);
            void queryClient.invalidateQueries({ queryKey: ["chat", "conversation-detail", activeConversation.id] });
          }}
        />
      )}
      {showPublicGroups && <PublicGroupsModal groups={publicGroupsQuery.data} pending={publicGroupsQuery.isPending} error={publicGroupsQuery.isError} onRetry={() => void publicGroupsQuery.refetch()} onClose={closePublicGroups} onSelect={chat => { setShowPublicGroups(false); navigate(`/chat/${chat.id}`); }} />}
      {showNewChat && <NewChatModal onClose={() => setShowNewChat(false)} onSelect={openDirectChatWithContact} />}
      {showNewGroup && (
        <NewGroupModal
          isBusy={createGroupMutation.isPending}
          error={createGroupMutation.isError && !pendingProjectContextShare}
          agents={(contactsQuery.data ?? []).filter(c => c.user_id !== selfUserId && (c.kind === "human" || (c.owner_user_id ?? c.owner_id) === selfUserId)).map(c => ({
            agent_id: c.agent_id ?? c.user_id, display_name: c.display_name, username: c.username,
            node_name: c.node_name, owner_id: c.owner_id, collaboration_scope: c.collaboration_scope,
            ...(c.kind === "agent" ? { kind: c.kind, status: resolveContactStatus(c) } : { kind: c.kind, status: c.status }),
          }))}
          onClose={() => { setPendingProjectContextShare(null); setShowNewGroup(false); }}
          onCreate={(payload) => createGroupMutation.mutate(payload)}
        />
      )}
      {showDistillDialog && (
        <div className="chat-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="distill-dialog-title">
          <div className="chat-modal">
            <header className="chat-modal-header">
              <h2 id="distill-dialog-title">{t("chat.distill.title")}</h2>
              <p>{t("chat.distill.subtitle")}</p>
            </header>
            <div className="chat-modal-body">
              {distillExecutionAgentOptions.length > 1 && (
                <section className="chat-modal-section">
                  <p className="chat-modal-section-label">Execution agent</p>
                  <ul className="chat-modal-agents">
                    {distillExecutionAgentOptions.map((agent) => (
                      <li key={agent.agentId}>
                        <label className={`chat-modal-agent${distillExecutionAgentId === agent.agentId ? " chat-modal-agent--on" : ""}`}>
                          <input
                            type="radio"
                            name="distill-execution-agent"
                            checked={distillExecutionAgentId === agent.agentId}
                            onChange={() => setDistillExecutionAgentId(agent.agentId)}
                          />
                          <span className="chat-modal-agent-body">
                            <span className="chat-modal-agent-name">{agent.displayName}</span>
                            <span className="chat-modal-agent-desc">{agent.agentId}</span>
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {distillExecutionAgentOptions.length === 1 && (
                <section className="chat-modal-section">
                  <p className="chat-modal-section-label">Execution agent</p>
                  <p className="chat-distill-static-agent">
                    {distillExecutionAgentOptions[0]!.displayName}
                  </p>
                </section>
              )}
              <section className="chat-modal-section">
                <p className="chat-modal-section-label">{t("chat.distill.scope")}</p>
                <div className="chat-distill-scope-options">
                  <label className={`chat-distill-scope${distillTargetScope === "agent" ? " chat-distill-scope--on" : ""}`}>
                    <input
                      type="radio"
                      name="distill-target-scope"
                      checked={distillTargetScope === "agent"}
                      onChange={() => setDistillTargetScope("agent")}
                    />
                    <span>Agent</span>
                  </label>
                  <label className={`chat-distill-scope${distillTargetScope === "global" ? " chat-distill-scope--on" : ""}`}>
                    <input
                      type="radio"
                      name="distill-target-scope"
                      checked={distillTargetScope === "global"}
                      onChange={() => setDistillTargetScope("global")}
                    />
                    <span>Global</span>
                  </label>
                </div>
              </section>
              {distillError && (
                <p className="chat-distill-error" role="alert">{distillError}</p>
              )}
            </div>
            <footer className="chat-modal-footer">
              <button type="button" className="chat-modal-btn-ghost" onClick={() => setShowDistillDialog(false)}>
                {t("chat.newGroup.cancel")}
              </button>
              <button
                type="button"
                className="chat-modal-btn-primary"
                disabled={!distillExecutionAgentId || distillSubmitting}
                onClick={() => void startDistillation()}
              >
                {distillSubmitting ? t("chat.distill.starting") : "Start distillation"}
              </button>
            </footer>
          </div>
        </div>
      )}
      {showGroupSettings && activeConversation && isGroupKind && (
        <GroupSettings
          title={activeConversation.title}
          readOnly={activeConversation.can_write === false || Boolean(activeConversation.dissolved_at)}
          privateAgentLocked={groupHasOwnedPrivateAgent}
          projectAgentLocked={groupHasProjectAgent && !groupHasOwnedPrivateAgent}
          foreignProjectAgentMemberLocked={groupHasForeignProjectAgent}
          visibility={activeConversation.visibility}
          canChangeVisibility={activeConversation.can_change_visibility}
          onVisibilityChange={visibility => updateConversation(activeConversation.id, { visibility }).then(() => queryClient.invalidateQueries({ queryKey: ["chat"] }))}
          isPinned={activeConversation.is_pinned}
          isMuted={activeConversation.is_muted}
          onPreferenceChange={patch => updateConversation(activeConversation.id, patch).then((updated) => { syncConversationDetailCache(updated); return queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] }); })}
          members={groupMembers}
          addableAgents={addableAgents}
          isMobile={isMobile}
          isBusy={groupSettingsBusy}
          onClose={() => { setGroupIdentityAnchor(null); setShowGroupSettings(false); }}
          onRename={isPersonalConversation ? async title=>{await renamePersonalAgent(title);await Promise.all([queryClient.invalidateQueries({queryKey:['personal-agent']}),queryClient.invalidateQueries({queryKey:['chat']})]);} : title=>renameMutation.mutateAsync(title)}
          onAddParticipants={async (agentIds) => {
            const actors = agentIds.map(id => ({ type: addableAgents.find(a => a.agentId === id)?.type ?? "agent", id } as Actor));
            try {
              await addParticipantsMutation.mutateAsync({ actors });
            } catch (err) {
              if ((err as { code?: string })?.code === "project_agent_cross_group_confirmation_required") {
                setPendingProjectContextShare({ kind: "add", conversationId: activeConversation.id, actors });
                return;
              }
              throw err;
            }
          }}
          onRemoveParticipant={(userId) => removeParticipantMutation.mutateAsync(userId)}
          onLeave={async () => { await removeParticipant(activeConversation.id, selfUserId!); await queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] }); navigate("/chat"); }}
          onDissolve={() => dissolveMutation.mutateAsync()}
          onSelectMember={(member, element) => {
            const actor: Actor = member.actor ?? {
              type: member.type === "agent" ? "agent" : "user",
              id: member.id,
              ...(member.userId ? { user_id: member.userId } : {}),
              display_name: member.displayName,
            };
            setGroupIdentityAnchor(cur => cur?.element === element ? null : { actor, element });
          }}
        />
      )}
      {pendingProjectContextShare && (
        <div className="chat-modal-backdrop" style={{ zIndex: 1200 }} role="dialog" aria-modal="true" aria-labelledby="project-context-share-title">
          <div className="chat-modal">
            <header className="chat-modal-header">
              <h2 id="project-context-share-title">{t("chat.newGroup.crossGroupShareTitle")}</h2>
            </header>
            <div className="chat-modal-body">
              <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.55, color: "var(--im-text)" }}>
                {t("chat.newGroup.crossGroupShareBody")}
              </p>
            </div>
            <footer className="chat-modal-footer">
              <button
                type="button"
                className="chat-modal-btn-ghost"
                disabled={createGroupMutation.isPending || addParticipantsMutation.isPending}
                onClick={() => setPendingProjectContextShare(null)}
              >
                {t("chat.newGroup.cancel")}
              </button>
              <button
                type="button"
                className="chat-modal-btn-primary"
                disabled={createGroupMutation.isPending || addParticipantsMutation.isPending}
                onClick={() => {
                  if (pendingProjectContextShare.kind === "create") {
                    createGroupMutation.mutate({ ...pendingProjectContextShare.payload, confirmProjectContextShare: true });
                  } else {
                    void addParticipantsMutation.mutateAsync({ actors: pendingProjectContextShare.actors, confirmProjectContextShare: true }).then(() => {
                      void queryClient.invalidateQueries({ queryKey: ["chat", "conversation-detail", pendingProjectContextShare.conversationId] });
                    });
                  }
                }}
              >
                {t("chat.newGroup.crossGroupShareConfirm")}
              </button>
            </footer>
          </div>
        </div>
      )}
      {showGroupSettings && activeConversation && groupIdentityAnchor && (() => {
        const subject = resolveIdentitySubject({
          actor: groupIdentityAnchor.actor,
          contacts: contactsQuery.data,
          selfUserId,
          teamDiscoveryEnabled: !soloState.isSoloPersonalOnly,
          canStartDirectChat: true,
          globalAgentIds,
          manageableWorkAgentIds,
        });
        return (
          <IdentityCardPopover
            key={`group:${subject.kind}:${subject.id}`}
            anchor={groupIdentityAnchor}
            subject={subject}
            onMessage={openDirectChatWithContact}
            onClose={() => {
              setGroupIdentityAnchor(cur => {
                if (cur?.element.isConnected) cur.element.focus({ preventScroll: true });
                return null;
              });
            }}
          />
        );
      })()}
      <DesktopWorkspaceSwitchDialog
        open={showWorkspaceSwitch}
        onClose={() => setShowWorkspaceSwitch(false)}
      />
    </ChatWorkspaceShell>
    </ArtifactWorkspaceProvider>
    </AvatarIdentities>
    </MentionDirectory>
  );
}

export function hasComposeDraftConflict(
  existing: ComposerSnapshot | undefined,
  incomingText: string,
): boolean {
  if (!existing) return false;
  return Boolean(
    (existing.draft !== "" && existing.draft !== incomingText) ||
      existing.replyTo ||
      existing.artifactQuote ||
      (existing.draftEmojis?.length ?? 0) > 0 ||
      existing.pending.length > 0 ||
      (existing.uploads?.length ?? 0) > 0,
  );
}

function ChatWorkspaceShell({
  chatRootRef,
  artifactAsDrawer,
  tasksRailOpen,
  threadOpen,
  viewportWidth,
  children,
}: {
  chatRootRef: React.RefObject<HTMLDivElement | null>;
  artifactAsDrawer: boolean;
  tasksRailOpen: boolean;
  threadOpen: boolean;
  viewportWidth: number;
  children: React.ReactNode;
}) {
  const { isOpen, isExpanded, closePanel } = useArtifactWorkspace();

  // Keep right-hand Tasks rail and inline Artifact Panel mutually exclusive on desktop.
  useEffect(() => {
    if (tasksRailOpen && isOpen && !artifactAsDrawer) {
      closePanel();
    }
  }, [tasksRailOpen, isOpen, artifactAsDrawer, closePanel]);

  const inlineOpen = isOpen && !artifactAsDrawer;
  const threadCollapseSidebar = inlineOpen && !isExpanded && threadOpen && viewportWidth >= 1180 && viewportWidth < 1480;
  const threadFocusArtifact = inlineOpen && !isExpanded && threadOpen && viewportWidth >= 1024 && viewportWidth < 1180;

  const className = [
    "chat-workspace",
    inlineOpen ? "chat-workspace--with-artifact" : "",
    inlineOpen && isExpanded ? "chat-workspace--artifact-expanded" : "",
    threadCollapseSidebar ? "chat-workspace--thread-collapse-sidebar" : "",
    threadFocusArtifact ? "chat-workspace--thread-focus-artifact" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={className} ref={chatRootRef}>
      {children}
    </div>
  );
}
