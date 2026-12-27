import { ConversationTasksPanel } from "../tasks/conversation-tasks-panel";
import {
  isConversationTasksEligible,
  readConversationTaskPrefs,
  resolveConversationTasksVisible,
  writeConversationTaskPrefs,
  type ConversationTaskFilter
} from "../tasks/conversation-tasks-prefs";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { useArtifactWorkspace } from "./artifacts/artifact-context";
import type { Conversation } from "./chat-types";
import {
  getConversationCompanion,
  loadConversationCompanions,
  saveConversationCompanions,
  setConversationCompanion,
  type ConversationCompanionState,
} from "./conversation-companion-state";
import { WorkspaceLayoutProvider, useOptionalWorkspaceLayout } from "./use-workspace-layout";
import { RAIL_WIDTH_PX } from "./workspace-layout";

interface ChatPanelsOptions {
  conversationId: string | undefined;
  threadLocator: string | null;
  chatRootRef: RefObject<HTMLDivElement | null>;
  isMobile: boolean;
  selfUserId: string | null;
  activeConversation: Conversation | null;
  displayConversation: Conversation | null;
  closeThread: () => void;
  openThread: (id: string) => void;
  showList: boolean;
}

export function useChatPanels({
  conversationId, threadLocator, chatRootRef, isMobile, selfUserId, activeConversation,
  displayConversation, closeThread, openThread, showList
}: ChatPanelsOptions) {
  const queryClient = useQueryClient();
  const [companions, setCompanions] = useState<Record<string, ConversationCompanionState>>(() =>
    loadConversationCompanions(selfUserId),
  );
  const companionsRef = useRef(companions);
  companionsRef.current = companions;
  const [tasksFilter, setTasksFilter] = useState<ConversationTaskFilter>(() => readConversationTaskPrefs(selfUserId).filter);
  const [mobileTasksOpen, setMobileTasksOpen] = useState(false);
  const [hasOpenThread, setHasOpenThread] = useState(Boolean(threadLocator));
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1280,
  );
  const [workspaceWidth, setWorkspaceWidth] = useState<number>(0);

  const updateCompanion = useCallback(
    (targetConversationId: string | null | undefined, next: ConversationCompanionState) => {
      if (!targetConversationId) return;
      const updated = setConversationCompanion(companionsRef.current, targetConversationId, next);
      if (updated === companionsRef.current) return;
      companionsRef.current = updated;
      setCompanions(updated);
      saveConversationCompanions(selfUserId, updated, targetConversationId);
    },
    [selfUserId],
  );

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

  const currentCompanion = getConversationCompanion(companions, conversationId);
  const desktopTasksOpen = currentCompanion.kind === "tasks";
  const threadIsOpen = hasOpenThread || Boolean(threadLocator);
  const isGroupKind = displayConversation?.type === "group";
  const supportsConversationTasks = isConversationTasksEligible(activeConversation);
  const isTasksRailVisible = resolveConversationTasksVisible({
    eligible: supportsConversationTasks,
    isMobile,
    mobileOpen: mobileTasksOpen,
    desktopOpen: desktopTasksOpen,
    hasActiveThread: threadIsOpen,
  });

  // Reload account-isolated per-conversation companion state and task filter on account switch/logout.
  useEffect(() => {
    const loaded = loadConversationCompanions(selfUserId);
    companionsRef.current = loaded;
    setCompanions(loaded);
    const prefs = readConversationTaskPrefs(selfUserId);
    setTasksFilter(prefs.filter);
    setMobileTasksOpen(false);
  }, [selfUserId]);

  useEffect(() => {
    setMobileTasksOpen(false);
  }, [conversationId]);

  // Immediately close and purge persisted companion state if a conversation is revoked or invalidated.
  useEffect(() => {
    const onInvalidated = (event: Event) => {
      const revokedId = (event as CustomEvent<string>).detail;
      if (typeof revokedId !== "string" || !revokedId) return;
      updateCompanion(revokedId, { kind: "none" });
      if (revokedId === conversationId) {
        setMobileTasksOpen(false);
      }
    };
    window.addEventListener("im:conversation-invalidated", onInvalidated);
    return () => window.removeEventListener("im:conversation-invalidated", onInvalidated);
  }, [conversationId, updateCompanion]);

  // Remember the active URL thread only after membership for this conversation is verified
  // (prevents leaking previous account URLs on account switch or unauthorized deep links).
  useEffect(() => {
    if (
      !conversationId ||
      !threadLocator ||
      activeConversation?.id !== conversationId ||
      activeConversation.external_source
    ) {
      return;
    }
    updateCompanion(conversationId, { kind: "thread", threadRootId: threadLocator });
  }, [conversationId, threadLocator, activeConversation?.id, activeConversation?.external_source, updateCompanion]);

  const updateDesktopTasksOpen = useCallback(
    (next: boolean) => {
      if (!conversationId) return;
      updateCompanion(conversationId, next ? { kind: "tasks" } : { kind: "none" });
    },
    [conversationId, updateCompanion],
  );

  const handleCloseThread = useCallback(() => {
    if (conversationId) {
      updateCompanion(conversationId, { kind: "none" });
    }
    closeThread();
  }, [conversationId, updateCompanion, closeThread]);

  const getConversationTargetUrl = useCallback(
    (targetConversationId: string): string => {
      const base = `/chat/${encodeURIComponent(targetConversationId)}`;
      if (isMobile) return base;
      const saved = getConversationCompanion(companionsRef.current, targetConversationId);
      if (saved.kind === "thread" && saved.threadRootId) {
        return `${base}?thread=${encodeURIComponent(saved.threadRootId)}`;
      }
      return base;
    },
    [isMobile],
  );

  function updateTasksFilter(next: ConversationTaskFilter) {
    setTasksFilter(next);
    writeConversationTaskPrefs(selfUserId, { desktopOpen: false, filter: next });
  }

  function toggleConversationTasks() {
    if (isMobile) {
      setMobileTasksOpen(prev => !prev);
      return;
    }
    if (threadLocator) {
      updateDesktopTasksOpen(true);
      closeThread();
      return;
    }
    updateDesktopTasksOpen(!desktopTasksOpen);
  }

  // Desktop (>= 1024px) docks the Artifact Panel inline under WorkspaceLayoutProvider's
  // four-pane responsive solver; below 1024px it uses drawer/mobile sheet presentation.
  const artifactAsDrawer = isMobile || viewportWidth < 1024;
  const collapseSidebarForThreadArtifact =
    !artifactAsDrawer && threadIsOpen && viewportWidth >= 1024 && viewportWidth < 1480;
  const sidebarWidthEstimate =
    showList && !collapseSidebarForThreadArtifact
      ? viewportWidth >= 1024 && viewportWidth < 1200
        ? 236
        : 300
      : 0;
  const effectiveWorkspaceWidth = workspaceWidth > 0 ? workspaceWidth : Math.max(0, viewportWidth - (isMobile ? 0 : RAIL_WIDTH_PX));
  const availableArtifactRowWidth = Math.max(0, effectiveWorkspaceWidth - sidebarWidthEstimate);

  const tasksPanel = (
    <>
      {isTasksRailVisible && activeConversation && (
        <ConversationTasksPanel
          key={`tasks:${selfUserId ?? ""}:${activeConversation.id}`}
          conversationId={activeConversation.id}
          conversationTitle={displayConversation?.title ?? activeConversation.title}
          canCreate={Boolean(activeConversation.can_write && !activeConversation.dissolved_at)}
          mobile={isMobile}
          filter={tasksFilter}
          onFilterChange={updateTasksFilter}
          onClose={() => (isMobile ? setMobileTasksOpen(false) : updateDesktopTasksOpen(false))}
          onOpenThread={openThread}
          onRevoked={() => {
            if (isMobile) setMobileTasksOpen(false);
            else updateCompanion(activeConversation.id, { kind: "none" });
            void queryClient.invalidateQueries({ queryKey: ["chat", "conversation-detail", activeConversation.id] });
          }}
        />
      )}
    </>
  );

  return {
    desktopTasksOpen, setHasOpenThread, viewportWidth, workspaceWidth, isGroupKind,
    supportsConversationTasks, isTasksRailVisible, updateDesktopTasksOpen,
    toggleConversationTasks, handleCloseThread, getConversationTargetUrl,
    threadIsOpen, artifactAsDrawer, availableArtifactRowWidth, tasksPanel
  };
}

function ChatWorkspaceShellInner({
  chatRootRef,
  artifactAsDrawer,
  children,
}: {
  chatRootRef: React.RefObject<HTMLDivElement | null>;
  artifactAsDrawer: boolean;
  children: React.ReactNode;
}) {
  const { isOpen, isExpanded } = useArtifactWorkspace();
  const layout = useOptionalWorkspaceLayout();

  const inlineOpen = isOpen && !artifactAsDrawer;
  const desktopFourPane = Boolean(layout?.isDesktopFourPane);
  const visible = layout?.solved.visible;
  const widths = layout?.solved.widths;
  const focusMode = layout?.focusMode ?? "normal";

  const className = [
    "chat-workspace",
    inlineOpen ? "chat-workspace--with-artifact" : "",
    inlineOpen && (isExpanded || focusMode === "side-focus") ? "chat-workspace--artifact-expanded" : "",
    desktopFourPane ? "chat-workspace--four-pane" : "",
    desktopFourPane && visible && !visible.list ? "chat-workspace--list-hidden" : "",
    desktopFourPane && visible && !visible.main ? "chat-workspace--main-hidden" : "",
    desktopFourPane && visible && !visible.thread ? "chat-workspace--thread-hidden" : "",
    desktopFourPane && visible && visible.thread && !visible.main && !visible.side ? "chat-workspace--thread-solo" : "",
    desktopFourPane && visible && visible.thread && visible.side && !visible.main ? "chat-workspace--thread-side-pair" : "",
    desktopFourPane && layout?.isDraggingResize ? "chat-workspace--resizing" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const style: CSSProperties | undefined =
    desktopFourPane && widths
      ? ({
          "--ws-list-width": `${widths.list}px`,
          "--ws-thread-width": `${widths.thread}px`,
          "--ws-side-width": `${widths.side}px`,
        } as CSSProperties)
      : undefined;

  return (
    <div
      className={className}
      style={style}
      ref={chatRootRef}
      data-focus-mode={desktopFourPane ? focusMode : undefined}
    >
      {children}
    </div>
  );
}

export function ChatWorkspaceShell({
  chatRootRef,
  conversationId,
  showFirstUseWelcome = false,
  isMobile = false,
  artifactAsDrawer,
  tasksRailOpen,
  groupSettingsOpen = false,
  threadOpen,
  viewportWidth,
  workspaceWidth = 0,
  children,
}: {
  chatRootRef: React.RefObject<HTMLDivElement | null>;
  conversationId?: string;
  showFirstUseWelcome?: boolean;
  isMobile?: boolean;
  artifactAsDrawer: boolean;
  tasksRailOpen: boolean;
  groupSettingsOpen?: boolean;
  threadOpen: boolean;
  viewportWidth: number;
  workspaceWidth?: number;
  children: React.ReactNode;
}) {
  return (
    <WorkspaceLayoutProvider
      conversationId={conversationId}
      showFirstUseWelcome={showFirstUseWelcome}
      isMobile={isMobile}
      viewportWidth={viewportWidth}
      workspaceWidth={workspaceWidth}
      threadOpen={threadOpen}
      tasksRailOpen={tasksRailOpen}
      groupSettingsOpen={groupSettingsOpen}
    >
      <ChatWorkspaceShellInner
        chatRootRef={chatRootRef}
        artifactAsDrawer={artifactAsDrawer}
      >
        {children}
      </ChatWorkspaceShellInner>
    </WorkspaceLayoutProvider>
  );
}
