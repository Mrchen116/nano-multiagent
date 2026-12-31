import { OperationOwner } from "./components/pa-operation-card";
import { LanEntry } from "../../desktop/desktop-lan";
import { JoinRequestsEntry } from "./components/join-requests-entry";
import { useDesktopHistoryPage } from "./desktop-history-view";
import { ArrowLeft } from "lucide-react";
import { WorkspaceWelcome } from "./components/workspace-welcome";
import { AgentLifecycleChatNotice } from "../settings/agents/agent-lifecycle";
import { PersonalAgentDialog } from "../personal-agent/personal-agent-dialog";
import { FirstUseWelcome } from "../onboarding/first-use-welcome";
import { directAgentStatus, PersonalAgentCollaboration } from "../personal-agent/personal-agent-collaboration";
import { renamePersonalAgent } from "../personal-agent/personal-agent-api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useLocation, Link, Navigate } from "react-router-dom";
import { isDesktopSoloMode } from "../../desktop/desktop-context";
import { retryDesktopSoloStartupNow, useDesktopSoloStartupStore } from "../../desktop/desktop-solo-startup";
import { useSoloWorkspaceState } from "../../desktop/solo-mode";
import { DesktopWorkspaceSwitchDialog } from "../../desktop/desktop-workspace-switch-dialog";
import { ArtifactWorkspaceProvider } from "./artifacts/artifact-context";
import { DesktopSidebarHostPanel } from "./artifacts/desktop-sidebar-host-panel";
import { useIsMobile } from "../../hooks/use-is-mobile";
import { useTranslation } from "../../i18n";
import { AvatarIdentities, contactPresenceStatus } from "./components/avatar";
import { avatarDotForStatus, isAgentUnavailableForHandling, resolveContactStatus } from "./agent-presence";
import {
  getMessageDetail,
  joinConversation,
  listPublicConversations,
  forkConversation, searchMessages,
  markConversationRead,
  retryProcessing,
  updateConversation
} from "./chat-api";
import { toChatWsEvent } from "./chat-stream-reducer";
import { useAuthStore } from "../auth/auth-store";
import { ConversationSidebar } from "./components/conversation-sidebar";
import { PersonalAgentEntry } from "./components/personal-agent-entry";
import { DISTILL_ENTRY_ENABLED } from "./components/distill-selection";
import { PendingConversationPane } from "./components/pending-conversation-pane";
import { MessagePane } from "./components/message-pane";
import { MentionDirectory } from "./components/mention-directory";
import { PublicGroupsModal } from "./components/public-groups-modal";
import { NewChatModal } from "./components/new-chat-modal";
import { retryOfflineSessionNow } from "../auth/auth-session";
import { useChatHistory } from "./use-chat-history";
import { projectSidebarConversationForOpenThread, useOpenThreadUnreadCoordination } from "./open-thread-unread-projection";
import { isAccessDenied, useChatVisit } from "./use-chat-visit";
import { useChatList } from "./use-chat-list";
import { type ChatWorkspaceError, useChatStream } from "./use-chat-stream";
import { useChatSend } from "./use-chat-send";
import { useChatLocation, useChatRoute } from "./use-chat-location";
import { useChatDirectory } from "./use-chat-directory";
import { useChatDistillation } from "./use-chat-distillation";
import { useChatPanels, ChatWorkspaceShell } from "./use-chat-panels";
import { LeftEdgePullHandle, WorkspaceSplitter } from "./components/workspace-splitter";
import { useChatArtifacts } from "./use-chat-artifacts";
import { useChatGroups } from "./use-chat-groups";
import { useChatDrafts } from "./use-chat-drafts";
import { useChatSidebar } from "./use-chat-sidebar";
import { useOpenAgentHandoff } from "./use-open-agent-handoff";
import { openSoloTeamInviteDialog } from "../team-invite/solo-team-invite-store";

export { projectSidebarConversationForOpenThread };
export { mergeMessageWithExisting } from "./workspace-timeline";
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
  const navigate = useNavigate();
  const location = useLocation();
  const route = useChatRoute();
  const { conversationId, explicitLocator, threadLocator, openThread, closeThread } = route;
  const chatRootRef = useRef<HTMLDivElement>(null);
  const isMobile = useIsMobile();
  const queryClient = useQueryClient();
  useEffect(() => { queryClient.setQueryDefaults(['chat', 'sidebar-search'], {gcTime:Infinity}); }, [queryClient]);
  const { t, i18n } = useTranslation();
  const [showNewChat, setShowNewChat] = useState(false);
  const [showPersonalAgentSetup, setShowPersonalAgentSetup] = useState(false);
  const [showPublicGroups, setShowPublicGroups] = useState(false);
  const closePublicGroups = useCallback(() => setShowPublicGroups(false), []);
  const [showWorkspaceSwitch, setShowWorkspaceSwitch] = useState(false);
  const [showGroupSettings, setShowGroupSettings] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<ChatWorkspaceError | null>(null);
  const [draftSeed, setDraftSeed] = useState<{ id: string; conversationId: string; text: string; focusOnly?: boolean } | null>(null);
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

  useOpenAgentHandoff(isOnlineAuth, membershipStatus, location.search);
  const {
    personalAgent, showPersonalAgentError, rawPersonalBinding, personalSetupPending,
    personalBinding, isPersonalConversation, listCacheCheckedFor, conversationsQuery,
    localConversations
  } = useChatList({
    conversationId, selfUserId, isOnlineAuth, setDraftSeed
  });
  const publicGroupsQuery = useQuery({ queryKey: ["chat", "public-groups"], queryFn: listPublicConversations, enabled: showPublicGroups && isOnlineAuth });
  const {
    deniedConversation, readingPositions, conversationDetailQuery, source,
    cleanupRevisions, setObservedCleanup, cleanupRevision, messagesQuery, accessDenied,
    cachedConversation, waitingForFreshAnchor, activeConversation, desktopHistory,
    historyDirectory, savedChat, displayConversation, conversationIdRef, access
  } = useChatVisit({
    conversationId, explicitLocator, threadLocator, stateReturnAnchor: route.stateReturnAnchor, chatRootRef, selfUserId,
    isOnlineAuth, localConversations
  });
  const {
    agentsQuery, nodesQuery, contactsQuery, publicAgents, visibleHumansById, distillAgentIds,
    workspaceActors, sidebarConversations, ordinaryConversations, sendersById,
    mentionCandidates, slashSkills, slashCommands, headerAgentContext, cooperationAgent,
    conversationKind
  } = useChatDirectory({
    conversationId, selfUserId, isOnlineAuth, personalBinding, isPersonalConversation,
    conversationsQuery, localConversations, cleanupRevision, activeConversation,
    displayConversation
  });
  const showList = !isMobile || !conversationId;
  const {
    setHasOpenThread, viewportWidth, workspaceWidth, isGroupKind, supportsConversationTasks,
    isTasksRailVisible, toggleConversationTasks, handleCloseThread, getConversationTargetUrl,
    threadIsOpen, artifactAsDrawer, availableArtifactRowWidth, tasksPanel
  } = useChatPanels({
    conversationId, threadLocator, chatRootRef, isMobile, selfUserId, activeConversation,
    displayConversation, closeThread, openThread, showList
  });
  const {
    unreadThreads, setUnreadThreads, paging, initialFirstUnreadMessageId,
    streamState, dispatch, observeExecutionCleanup, handleJumpToUnreadThread,
    appendCreated, confirmApproval, events
  } = useChatHistory({
    conversationId, conversationIdRef, chatRootRef, selfUserId, deniedConversation,
    activeConversation, messagesQuery, conversations: conversationsQuery.data, cleanupRevisions, setObservedCleanup,
    setCleanupAnchor: route.setCleanupAnchor, sendersById
  });
  const {
    locatorMessageId, visibleTimeline, hasContextWindow, canTrackLiveReading,
    displayedTimeline, navigationNotice, displayedHistory
  } = useChatLocation({ route, source, paging, chatRootRef });
  const {
    conversationArtifacts, agentNodeNames, globalAgentIds, manageableWorkAgentIds,
    conversationWorkCandidates, defaultTerminalAgentId
  } = useChatArtifacts({
    conversationId, viewer, selfUserId, displayConversation, contactsQuery, publicAgents,
    ownedAgents: agentsQuery.data, personalAgentId: personalBinding?.agent_id ?? null,
    displayedTimeline
  });
  const singleThreadAgentIds = useMemo<ReadonlySet<string>>(() => {
    const ids = new Set<string>();
    for (const agent of publicAgents) {
      if (agent.agent_id && agent.work_mode === "single_thread" && agent.role !== "personal") ids.add(agent.agent_id);
    }
    for (const agent of agentsQuery.data ?? []) {
      if (agent.agent_id && agent.work_mode === "single_thread") ids.add(agent.agent_id);
    }
    if (personalBinding?.agent_id) ids.delete(personalBinding.agent_id);
    return ids;
  }, [publicAgents, agentsQuery.data, personalBinding?.agent_id]);
  const conversationAgentIds = useMemo<string[]>(() => {
    if (!displayConversation) return [];
    const ids: string[] = [];
    for (const participant of displayConversation.participants ?? []) {
      if (participant.type === "agent" && !participant.is_deleted && participant.id && !ids.includes(participant.id)) {
        ids.push(participant.id);
      }
    }
    return ids;
  }, [displayConversation]);
  const [activeOpenThreadId, setActiveOpenThreadId] = useState<string | null>(threadLocator);
  const effectiveOpenThreadId = activeOpenThreadId ?? threadLocator ?? null;
  const openThreadIdRef = useRef<string | null>(effectiveOpenThreadId);
  openThreadIdRef.current = effectiveOpenThreadId;
  const flushThreadReadOnCloseRef = useRef<(() => void) | null>(null);
  const registerFlushThreadReadOnClose = useCallback((fn: (() => void) | null) => {
    flushThreadReadOnCloseRef.current = fn;
  }, []);
  const {
    browserOffline, retireConversationReads, closeDeniedConversation, recheckActiveMembership
  } = useChatStream({
    conversationId, conversationIdRef, openThreadIdRef, access, events, desktopHistory, readingPositions,
    setShowGroupSettings, setWorkspaceError
  });
  const {
    clearSendError, acceptCreatedMessage, failedSendConversationIds, sendMutation
  } = useChatSend({
    conversationId, conversationIdRef, selfUserId, localConversations, messagesQuery,
    setWorkspaceError, appendCreated, retireConversationReads, closeDeniedConversation
  });
  // Auto-scroll is handled inside MessagePane via a ref on the messages container.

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

  const {
    distillMode, selectedDistillConversationIds, distillNotice, selectedDistillConversations,
    selectedDistillSourceNodeId, enterDistillMode, cancelDistillMode, toggleDistillConversation,
    openDistillDialog, distillDialog
  } = useChatDistillation({
    conversationId, setDraftSeed, conversationsQuery, agentsQuery, contactsQuery,
    distillAgentIds
  });
  const waitingCachedAnchor = Boolean(cachedConversation && waitingForFreshAnchor);
  const showSavedHistory = Boolean(savedChat && !explicitLocator && !waitingCachedAnchor);
  const savedPage = useDesktopHistoryPage(conversationId ?? "", null, showSavedHistory && !locatorMessageId);
  const isOffline = isOfflineCached || browserOffline || (typeof navigator !== "undefined" && navigator.onLine === false);
  const detailError = conversationDetailQuery.isError && !isAccessDenied(conversationDetailQuery.error) && !activeConversation;
  const historyError = messagesQuery.isError && !accessDenied && !visibleTimeline.length;
  const historyReady = streamState.conversation_id === conversationId && paging.hasMoreHistory !== null;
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

  const desktopGroupSettingsDocked = Boolean(
    !isMobile &&
    viewportWidth >= 1024 &&
    showGroupSettings &&
    activeConversation &&
    isGroupKind,
  );

  const {
    syncConversationDetailCache, renameMutation, setShowNewGroup, setGroupIdentityAnchor,
    openDirectChatWithContact, newGroupDialog, groupSettingsPanel, groupSettingsOverlays,
  } = useChatGroups({
    conversationId, isMobile, showGroupSettings, setShowGroupSettings, selfUserId,
    isPersonalConversation, activeConversation, contactsQuery, publicAgents, visibleHumansById,
    isGroupKind, globalAgentIds, manageableWorkAgentIds, soloState, setShowNewChat,
    getConversationTargetUrl, dockGroupSettings: desktopGroupSettingsDocked,
  });
  const handleArtifactPanelOpen = useCallback(() => {
    // On desktop four-pane, docked GroupSettings lives in Slot 3 and coexists beside Slot 4 Side Workspace.
    // On tablet/mobile overlay mode, close the floating GroupSettings drawer so it doesn't cover the Artifact drawer.
    if (!desktopGroupSettingsDocked) {
      setShowGroupSettings(false);
    }
    setGroupIdentityAnchor(null);
  }, [desktopGroupSettingsDocked, setGroupIdentityAnchor]);
  const handleOpenThreadFromWorkspace = useCallback(
    (id: string) => {
      setShowGroupSettings(false);
      openThread(id);
    },
    [openThread],
  );
  const handleToggleTasksFromWorkspace = useCallback(() => {
    if (showGroupSettings) {
      setShowGroupSettings(false);
      if (isTasksRailVisible) return;
    }
    if (threadLocator) {
      flushThreadReadOnCloseRef.current?.();
    }
    toggleConversationTasks();
  }, [showGroupSettings, isTasksRailVisible, threadLocator, toggleConversationTasks]);
  const {
    pendingReadThreadIds,
    handleReadThreadMessage,
    projectedOrdinaryConversations,
    projectedPersonalConversation,
  } = useOpenThreadUnreadCoordination({
    conversationId,
    conversationIdRef,
    activeConversation,
    localConversations,
    ordinaryConversations,
    personalConversationId: personalBinding?.conversation_id,
    historyReady,
    unreadThreads,
    effectiveOpenThreadId,
    canTrackLiveReading,
    queryClient,
  });
  const {
    handleComposeMessage, composerStore, draftPreviews, replacementDialog
  } = useChatDrafts({
    conversationId, setDraftSeed, selfUserId, localConversations, activeConversation
  });
  const {
    personalConversationId, handleSidebarTogglePin, handleSidebarToggleMute,
    handleSidebarMarkRead, handleHideConversation, hideToast, savedOnlyChats, handleSidebarTabClosed
  } = useChatSidebar({
    setUnreadThreads, setShowGroupSettings, selfUserId, isOnlineAuth, personalBinding, listCacheCheckedFor,
    conversationsQuery, localConversations, desktopHistory, historyDirectory,
    conversationIdRef, syncConversationDetailCache
  });

  if (shouldAutoRouteSoloOnboarding) {
    return <Navigate to="/onboarding" replace />;
  }
  return (
    <MentionDirectory viewer={viewer} contacts={contactsQuery.data}>
    <AvatarIdentities actors={workspaceActors} source="members">
    <ArtifactWorkspaceProvider
      conversationId={displayConversation?.id ?? null}
      activeConversation={displayConversation}
      conversationSupportsAnnotations={Boolean(displayConversation && !displayConversation.external_source)}
      inventory={conversationArtifacts}
      workCandidates={conversationWorkCandidates}
      defaultTerminalAgentId={defaultTerminalAgentId}
      onNavigateConversation={id => navigate(getConversationTargetUrl(id))}
      onPanelOpen={handleArtifactPanelOpen}
      onTabClosed={handleSidebarTabClosed}
    >
    <ChatWorkspaceShell
      chatRootRef={chatRootRef}
      conversationId={conversationId ?? displayConversation?.id}
      showFirstUseWelcome={showFirstUseWelcome}
      isMobile={isMobile}
      artifactAsDrawer={artifactAsDrawer}
      tasksRailOpen={!isMobile && isTasksRailVisible}
      groupSettingsOpen={desktopGroupSettingsDocked}
      threadOpen={threadIsOpen}
      viewportWidth={viewportWidth}
      workspaceWidth={workspaceWidth}
    >
      <LeftEdgePullHandle />
      {navigationNotice}
      {forkToast && (
        <div className="fork-toast show" role="status" aria-live="polite">
          <div className="min-w-0 flex-1">
            <p className="t-title">{t("chat.messagePane.forkToastTitle")}</p>
            <p className="t-sub">{t("chat.messagePane.forkToastSub")}</p>
          </div>
        </div>
      )}
      {hideToast && (
        <div className={`chat-hide-toast${hideToast.kind === "error" ? " chat-hide-toast--error" : ""}`} role={hideToast.kind === "error" ? "alert" : "status"} aria-live="polite" data-testid="chat-hide-toast">
          {hideToast.text}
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
        <>
        <ConversationSidebar
          joinRequestsEntry={<><JoinRequestsEntry /><LanEntry mode="sidebar" /></>}
          conversations={projectedOrdinaryConversations}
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
                conversation={projectedPersonalConversation}
                active={isPersonalConversation}
                hasFailedSend={Boolean(personalBinding && failedSendConversationIds.has(personalBinding.conversation_id))}
                draftPreview={personalBinding ? draftPreviews.get(personalBinding.conversation_id) : undefined}
                onToggleMute={isOnlineAuth ? handleSidebarToggleMute : undefined}
                onMarkRead={isOnlineAuth ? handleSidebarMarkRead : undefined}
                onSelect={() => personalBinding
                  ? navigate(getConversationTargetUrl(personalBinding.conversation_id))
                  : personalSetupPending
                    ? setShowPersonalAgentSetup(true)
                    : navigate('/onboarding')}
              />;
            })()}
          </>}
          selfUserId={selfUserId}
          activeConversationId={conversationId ?? null}
          onSelect={(id) => navigate(getConversationTargetUrl(id), {flushSync:Boolean(desktopHistory?.visible(id))})}
          searchMessages={searchMessages}
          initialSearch={queryClient.getQueryData(["chat", "sidebar-search", selfUserId])}
          onSearchChange={state => queryClient.setQueryData(["chat", "sidebar-search", selfUserId], state)}
          onSelectMessage={(id, messageId, threadRoot) => navigate(`/chat/${encodeURIComponent(id)}?message_id=${encodeURIComponent(messageId)}${threadRoot ? `&thread=${encodeURIComponent(threadRoot)}` : ""}`)}
          onNewChat={() => setShowNewChat(true)}
          onDiscover={soloState.isSoloPersonalOnly ? undefined : () => setShowPublicGroups(true)}
          onNewGroup={() => setShowNewGroup(true)}
          soloMode={soloState.isSoloPersonalOnly}
          onInviteOrPair={soloState.isSoloOwnerSession ? () => openSoloTeamInviteDialog() : undefined}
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
          onHide={handleHideConversation}
          hideDisabled={!isOnlineAuth || isOffline}
          agents={publicAgents.map(a => ({
            agent_id: a.agent_id!,
            display_name: a.display_name,
            status: contactPresenceStatus(a),
            displayStatus: resolveContactStatus(a),
          }))}
        />
        <WorkspaceSplitter kind="s1" />
        </>
      )}
      {isMobile && conversationId && !threadLocator && <button className="chat-pane-back chat-workspace-back" type="button"
        aria-label={t("common.back")} onClick={() => navigate("/chat")}><ArrowLeft size={20} /></button>}
      {!showFirstUseWelcome && showDetail && (() => {
        const offlineMissing = isOffline ? <p className="chat-history-status">{t("chat.messagePane.savedMiss")}</p> : null;
        const pendingEmpty = historyStatus ?? offlineMissing;
        if (displayConversation) {
          return (
          <OperationOwner.Provider value={isPersonalConversation && personalBinding && isOnlineAuth && !isOffline
            && activeConversation?.type === "direct" && !activeConversation.is_observer && activeConversation.can_write !== false
            && !hasContextWindow ? {
              agentId: personalBinding.agent_id,
              conversationId: personalBinding.conversation_id,
              updated: (message_id, pa_operation) => dispatch({ type: "event", event: {
                type: "pa.operation.updated", conversation_id: personalBinding.conversation_id, message_id, pa_operation,
              } }),
            } : null}>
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
            onOpenTasks={supportsConversationTasks ? handleToggleTasksFromWorkspace : undefined}
            tasksOpen={isTasksRailVisible && !desktopGroupSettingsDocked}
            configOpen={isGroupKind ? desktopGroupSettingsDocked : undefined}
            slot3Superseded={desktopGroupSettingsDocked}
            onThreadOpenChange={setHasOpenThread}
            onOpenThreadIdChange={setActiveOpenThreadId}
            registerFlushThreadReadOnClose={registerFlushThreadReadOnClose}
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
            firstUnreadMessageId={hasContextWindow ? null : initialFirstUnreadMessageId}
            awaitingUnreadAnchor={
              !hasContextWindow
              && !locatorMessageId
              && initialFirstUnreadMessageId === undefined
              && (displayConversation.main_unread_count ?? (displayConversation.unread_thread_count ? 0 : displayConversation.unread_count) ?? 0) > 0
            }
            directReadThroughId={displayConversation.type === "direct" && streamState.conversation_id === displayConversation.id ? streamState.readThroughMessageId : undefined}
            focusMessageId={locatorMessageId}
            initialThreadId={activeConversation || showSavedHistory ? threadLocator : null}
            threadMessageId={explicitLocator}
            threadVisitKey={location.key}
            unreadThreads={hasContextWindow ? undefined : unreadThreads}
            pendingReadThreadIds={pendingReadThreadIds}
            onJumpToUnreadThread={handleJumpToUnreadThread}
            onOpenThread={handleOpenThreadFromWorkspace}
            onCloseLocatedThread={handleCloseThread}
            cooperationAgent={activeConversation && messagesQuery.isSuccess && !messagesQuery.isFetching && paging.hasMoreHistory === false && messagesQuery.data.items.length === 0 ? cooperationAgent : undefined}
            returnNavigation={location.state?.personalAgentReturn && personalBinding && !isPersonalConversation
              ? <button type="button" onClick={()=>navigate(getConversationTargetUrl(personalBinding.conversation_id))}>{t('pa.return','← 返回个人助手')}</button>
              : typeof location.state?.sourceReturnUrl==='string' && /^\/chat\/[^/?#]+(?:\?[^#]*)?$/.test(location.state.sourceReturnUrl)
                ? <button type="button" onClick={()=>navigate(location.state.sourceReturnUrl)}>{t('pa.returnSource','← 返回刚才的聊天')}</button>
                : undefined}
            collaborationContent={activeConversation?.type === 'direct' && !activeConversation.is_observer && headerAgentContext.agentId ?
              <PersonalAgentCollaboration
                agentId={headerAgentContext.agentId}
                state={isPersonalConversation ? personalAgent.data : undefined}
                status={directCollaborationStatus}
              /> : undefined}
            onReadMessage={!activeConversation || !canTrackLiveReading ? undefined : async (messageId) => {
              if (activeConversation.is_member === false || activeConversation.is_observer === true) return false;
              try {
                await markConversationRead(activeConversation.id, messageId, []);
                void queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
                return true;
              } catch {
                return false;
              }
            }}
            onReadThreadMessage={!activeConversation || !canTrackLiveReading ? undefined : handleReadThreadMessage}
            onPreferenceChange={activeConversation && isOnlineAuth && !activeConversation.is_observer && activeConversation.is_member !== false ? patch => updateConversation(activeConversation.id, patch).then(updated => {
              queryClient.setQueryData(["chat", "conversation-detail", activeConversation.id, selfUserId], updated);
              return queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
            }) : undefined}
            onHide={displayConversation.type === "direct" && displayConversation.id !== personalConversationId && !displayConversation.is_hidden ? () => handleHideConversation(displayConversation) : undefined}
            hideDisabled={!isOnlineAuth || isOffline}
            onApprovalConfirmed={(messageId, request) =>
              confirmApproval(displayConversation.id, messageId, request, hasContextWindow)}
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
            singleThreadAgentIds={singleThreadAgentIds}
            conversationAgentIds={conversationAgentIds}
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
            hasMoreHistory={displayedHistory.hasMore}
            isLoadingHistory={displayedHistory.isLoading}
            onLoadOlder={displayedHistory.loadOlder}
            isMobile={isMobile}
            onRename={!activeConversation || !isOnlineAuth || activeConversation.can_write === false ? undefined : isPersonalConversation ? async title=>{await renamePersonalAgent(title);await Promise.all([queryClient.invalidateQueries({queryKey:['personal-agent']}),queryClient.invalidateQueries({queryKey:['chat']})]);} : title=>renameMutation.mutateAsync(title)}
            onOpenConfig={
              !activeConversation || activeConversation.is_observer ? undefined : isPersonalConversation
                ? () => personalBinding && !personalAgent.data?.creation ? navigate(`/settings/agents/${personalBinding.agent_id}`) : setShowPersonalAgentSetup(true)
                : isGroupKind
                ? () => setShowGroupSettings((prev) => !prev)
                : headerAgentContext.agentId && (publicAgents.some(a => a.agent_id === headerAgentContext.agentId) || agentsQuery.data?.some(a => a.agent_id === headerAgentContext.agentId))
                  ? () => navigate(`/settings/agents/${headerAgentContext.agentId}`)
                  : undefined
            }
          />
          </OperationOwner.Provider>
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
      {replacementDialog}
      {showPersonalAgentSetup && personalAgent.data && <PersonalAgentDialog state={personalAgent.data} nodes={nodesQuery.data??[]} onClose={()=>setShowPersonalAgentSetup(false)} onCreated={id=>{setShowPersonalAgentSetup(false);navigate(`/chat/${id}`);}}/>}
      {!showFirstUseWelcome && showDetail && displayConversation && (
        <>
          {!isMobile && (desktopGroupSettingsDocked || isTasksRailVisible) && <WorkspaceSplitter kind="s2" />}
          {desktopGroupSettingsDocked ? groupSettingsPanel : tasksPanel}
          <WorkspaceSplitter kind="s3" testId="artifact-resize-handle" />
          <DesktopSidebarHostPanel
            asDrawer={artifactAsDrawer}
            isMobile={isMobile}
            availableRowWidth={availableArtifactRowWidth}
          />
        </>
      )}
      {!desktopGroupSettingsDocked && groupSettingsPanel}
      {groupSettingsOverlays}
      {showPublicGroups && <PublicGroupsModal groups={publicGroupsQuery.data} pending={publicGroupsQuery.isPending} error={publicGroupsQuery.isError} onRetry={() => void publicGroupsQuery.refetch()} onClose={closePublicGroups} onSelect={chat => { setShowPublicGroups(false); navigate(getConversationTargetUrl(chat.id)); }} />}
      {showNewChat && <NewChatModal onClose={() => setShowNewChat(false)} onSelect={openDirectChatWithContact} />}
      {newGroupDialog}
      {distillDialog}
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

export { hasComposeDraftConflict } from "./use-chat-drafts";
