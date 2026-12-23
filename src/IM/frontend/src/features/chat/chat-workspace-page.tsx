import * as Dialog from "@radix-ui/react-dialog";
import { LanEntry } from "../../desktop/desktop-lan";
import { JoinRequestsEntry } from "./components/join-requests-entry";
import { useDesktopHistoryPage } from "./desktop-history-view";
import { randomUuid } from "../../random-uuid";
import { ArrowLeft } from "lucide-react";
import { WorkspaceWelcome } from "./components/workspace-welcome";
import { AgentLifecycleChatNotice } from "../settings/agents/agent-lifecycle";
import { PersonalAgentDialog } from "../personal-agent/personal-agent-dialog";
import { FirstUseWelcome } from "../onboarding/first-use-welcome";
import { directAgentStatus, PersonalAgentCollaboration } from "../personal-agent/personal-agent-collaboration";
import { renamePersonalAgent } from "../personal-agent/personal-agent-api";
import { ConversationTasksPanel } from "../tasks/conversation-tasks-panel";
import {
  isConversationTasksEligible,
  readConversationTaskPrefs,
  resolveConversationTasksVisible,
  writeConversationTaskPrefs,
  type ConversationTaskFilter
} from "../tasks/conversation-tasks-prefs";
import { listNodes as fetchNodes, type NodeUpdateView } from "../settings/im-settings-api";
import { nodeUpdateActive } from "../settings/nodes/node-update-panel";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { useNavigate, useParams, useLocation, Link, Navigate } from "react-router-dom";
import { actOnDesktopSidebarBrowser, closeDesktopSidebarTerminal } from "../../desktop/desktop-api";
import { isDesktopClient, isDesktopSoloMode } from "../../desktop/desktop-context";
import { useDesktopLocalAgentMap } from "../../desktop/use-desktop-local-agents";
import { retryDesktopSoloStartupNow, useDesktopSoloStartupStore } from "../../desktop/desktop-solo-startup";
import { useSoloWorkspaceState } from "../../desktop/solo-mode";
import { DesktopWorkspaceSwitchDialog } from "../../desktop/desktop-workspace-switch-dialog";
import { ArtifactWorkspaceProvider, useArtifactWorkspace } from "./artifacts/artifact-context";
import type { ArtifactTab, SidebarWorkCandidate } from "./artifacts/artifact-types";
import { extractConversationArtifacts } from "./artifacts/artifact-inventory";
import { DesktopSidebarHostPanel } from "./artifacts/desktop-sidebar-host-panel";
import { useIsMobile } from "../../hooks/use-is-mobile";
import { useTranslation } from "../../i18n";
import { AvatarIdentities, contactPresenceStatus } from "./components/avatar";
import {
  agentStatusLabel,
  avatarDotForStatus,
  isAgentUnavailableForHandling,
  resolveAgentStatus,
  resolveContactStatus,
  type AgentDisplayStatus
} from "./agent-presence";
import {
  getConversation,
  getMessageDetail,
  getMessageContext,
  joinConversation,
  listPublicConversations,
  addParticipants,
  createConversation,
  createDistillPrompt,
  deleteConversation,
  forkConversation, searchMessages,
  markConversationAllRead,
  markConversationRead,
  getConversationCommands,
  removeParticipant,
  retryProcessing,
  updateConversation,
  type AgentRow
} from "./chat-api";
import { toChatWsEvent } from "./chat-stream-reducer";
import {
  listAgentSummaries,
  getAgentCapabilities,
  getAgentConfig,
  normalizeAllowlistOptions
} from "../settings/agents/im-agent-config-api";
import { useAuthStore } from "../auth/auth-store";
import { clearLocalUnreadFeedback } from "../notifications/local-unread-feedback";
import {
  classifyConversationKind,
  type AgentHealthSummary,
  type Actor,
  type Conversation, type TimelineItem
} from "./chat-types";
import { buildSlashCommands, buildSlashSkills, resolveEnabledSkills } from "./components/slash-candidates";
import { ConversationSidebar } from "./components/conversation-sidebar";
import { PersonalAgentEntry } from "./components/personal-agent-entry";
import { DISTILL_ENTRY_ENABLED, isDistillConversationEligible } from "./components/distill-selection";
import { GroupSettings, type GroupSettingsAgentOption, type GroupSettingsMember } from "./components/group-settings";
import {
  IdentityCardPopover,
  formatAgentOwnershipSubtitle,
  resolveIdentitySubject,
  type IdentityCardAnchor
} from "./components/identity-card-popover";
import { PendingConversationPane } from "./components/pending-conversation-pane";
import {
  clearMessageTargetHighlight,
  flashMessageTarget,
  notifyMessageScrollerNavigation
} from "./components/message-navigation";
import { MessagePane } from "./components/message-pane";
import { MentionDirectory } from "./components/mention-directory";
import { listContacts, contactActor, type Contact } from "./contacts-api";
import { PublicGroupsModal } from "./components/public-groups-modal";
import { NewChatModal } from "./components/new-chat-modal";
import {
  clearComposerConversationDraft,
  composerStoreFor,
  writeComposerSnapshot,
  EMPTY_COMPOSER_SNAPSHOT,
  useComposerDraftPreviews,
  type ComposerSnapshot
} from "./components/composer-draft-store";
import { NewGroupModal } from "./components/new-group-modal";
import { retryOfflineSessionNow } from "../auth/auth-session";
import { useChatHistory } from "./use-chat-history";
import { isAccessDenied, useChatVisit } from "./use-chat-visit";
import { useChatList } from "./use-chat-list";
import { type ChatWorkspaceError, useChatStream } from "./use-chat-stream";
import { useChatSend } from "./use-chat-send";

export { mergeMessageWithExisting } from "./workspace-timeline";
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
  const chatRootRef = useRef<HTMLDivElement>(null);
  const isMobile = useIsMobile();
  const queryClient = useQueryClient();
  useEffect(() => { queryClient.setQueryDefaults(['chat', 'sidebar-search'], {gcTime:Infinity}); }, [queryClient]);
  const { t, i18n } = useTranslation();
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
  const membershipStatus = useAuthStore((s) => s.user?.membership_status);
  const isSingleMemberOwner = useAuthStore((s) => s.user?.team_role === "owner" && s.user.team?.active_member_count === 1 && !s.user.team.invite_enabled && !s.user.team.public_application_enabled && s.user.team.pending_request_count === 0);
  const {
    personalAgent, showPersonalAgentError, rawPersonalBinding, personalSetupPending,
    personalBinding, isPersonalConversation, listCacheCheckedFor, conversationsQuery,
    localConversations
  } = useChatList({
    conversationId, selfUserId, isOnlineAuth, setDraftSeed
  });
  const publicGroupsQuery = useQuery({ queryKey: ["chat", "public-groups"], queryFn: listPublicConversations, enabled: showPublicGroups && isOnlineAuth });
  const {
    membershipReady, deniedConversation, readingPositions, conversationDetailQuery,
    cleanupRevisions, setObservedCleanup, cleanupRevision, messagesQuery, accessDenied,
    cachedConversation, waitingForFreshAnchor, activeConversation, desktopHistory,
    historyDirectory, savedChat, displayConversation, conversationIdRef, access
  } = useChatVisit({
    conversationId, explicitLocator, threadLocator, stateReturnAnchor, chatRootRef, selfUserId,
    isOnlineAuth, localConversations
  });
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

  const {
    unreadThreads, setUnreadThreads, hasMoreHistory, isLoadingHistory,
    streamState, dispatch, observeExecutionCleanup, handleJumpToUnreadThread,
    loadOlderMessages, appendCreated, isDiscarded, events
  } = useChatHistory({
    conversationId, conversationIdRef, chatRootRef, selfUserId, deniedConversation,
    activeConversation, messagesQuery, conversations: conversationsQuery.data, cleanupRevisions, setObservedCleanup,
    setCleanupAnchor, sendersById
  });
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

  const visibleTimeline = streamState.conversation_id === conversationId &&
    (activeConversation?.execution_cleanup_revision ?? 0) <= cleanupRevision &&
    (messagesQuery.data?.execution_cleanup_revision ?? 0) <= cleanupRevision
    ? streamState.timeline ?? []
    : [];

  // The latest page continues receiving stream events while an older, disjoint
  // interval is displayed. Never splice these intervals across an unread gap.
  const contextTarget = explicitLocator && locatorMessageId === explicitLocator ? explicitLocator : null;
  const contextKey = ["chat", "message-context", conversationId, cleanupRevision, selfUserId, contextTarget, location.key];
  const contextDiscarded = !!contextTarget && isDiscarded(contextTarget);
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
      .filter(item => !isDiscarded(item.type === "message" ? item.message.id : item.before_message_id))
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

  const {
    browserOffline, retireConversationReads, closeDeniedConversation, recheckActiveMembership
  } = useChatStream({
    conversationId, conversationIdRef, access, events, desktopHistory, readingPositions,
    setShowGroupSettings, setWorkspaceError
  });
  const {
    clearSendError, acceptCreatedMessage, failedSendConversationIds, sendMutation
  } = useChatSend({
    conversationId, conversationIdRef, selfUserId, localConversations, messagesQuery,
    setWorkspaceError, appendCreated, retireConversationReads, closeDeniedConversation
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
