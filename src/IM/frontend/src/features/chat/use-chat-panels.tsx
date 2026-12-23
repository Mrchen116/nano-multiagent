import { ConversationTasksPanel } from "../tasks/conversation-tasks-panel";
import {
  isConversationTasksEligible,
  readConversationTaskPrefs,
  resolveConversationTasksVisible,
  writeConversationTaskPrefs,
  type ConversationTaskFilter
} from "../tasks/conversation-tasks-prefs";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type CSSProperties, type RefObject } from "react";
import { useArtifactWorkspace } from "./artifacts/artifact-context";
import type { Conversation } from "./chat-types";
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
  const [desktopTasksOpen, setDesktopTasksOpen] = useState(() => readConversationTaskPrefs(selfUserId).desktopOpen);
  const [tasksFilter, setTasksFilter] = useState<ConversationTaskFilter>(() => readConversationTaskPrefs(selfUserId).filter);
  const [mobileTasksOpen, setMobileTasksOpen] = useState(false);
  const [hasOpenThread, setHasOpenThread] = useState(Boolean(threadLocator));
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1280,
  );
  const [workspaceWidth, setWorkspaceWidth] = useState<number>(0);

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
  const effectiveWorkspaceWidth = workspaceWidth > 0 ? workspaceWidth : Math.max(0, viewportWidth - (isMobile ? 0 : RAIL_WIDTH_PX));
  const availableArtifactRowWidth = Math.max(0, effectiveWorkspaceWidth - sidebarWidthEstimate);

  const tasksPanel = (
    <>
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
    </>
  );

  return {
    desktopTasksOpen, setHasOpenThread, viewportWidth, workspaceWidth, isGroupKind,
    supportsConversationTasks, isTasksRailVisible, updateDesktopTasksOpen,
    toggleConversationTasks, threadIsOpen, artifactAsDrawer,
    availableArtifactRowWidth, tasksPanel
  };
}

function ChatWorkspaceShellInner({
  chatRootRef,
  artifactAsDrawer,
  tasksRailOpen,
  children,
}: {
  chatRootRef: React.RefObject<HTMLDivElement | null>;
  artifactAsDrawer: boolean;
  tasksRailOpen: boolean;
  children: React.ReactNode;
}) {
  const { isOpen, isExpanded, closePanel } = useArtifactWorkspace();
  const layout = useOptionalWorkspaceLayout();

  // Keep right-hand Tasks rail and inline Artifact Panel mutually exclusive on desktop.
  useEffect(() => {
    if (tasksRailOpen && isOpen && !artifactAsDrawer) {
      closePanel();
    }
  }, [tasksRailOpen, isOpen, artifactAsDrawer, closePanel]);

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
    >
      <ChatWorkspaceShellInner
        chatRootRef={chatRootRef}
        artifactAsDrawer={artifactAsDrawer}
        tasksRailOpen={tasksRailOpen}
      >
        {children}
      </ChatWorkspaceShellInner>
    </WorkspaceLayoutProvider>
  );
}
