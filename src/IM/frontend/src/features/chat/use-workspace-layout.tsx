import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useArtifactWorkspace } from "./artifacts/artifact-context";
import { isImeComposing } from "./ime-guard";
import {
  applySplitterResize,
  clampNumber,
  DEFAULT_PANE_WIDTHS,
  DESKTOP_FOUR_PANE_MIN_VIEWPORT_PX,
  loadWorkspaceLayoutPrefs,
  MAX_LIST_WIDTH_PX,
  MIN_PANE_WIDTHS,
  RAIL_WIDTH_PX,
  saveWorkspaceLayoutPrefs,
  SNAP_COLLAPSE_THRESHOLD_PX,
  SNAP_REOPEN_HYSTERESIS_PX,
  solveWorkspaceLayout,
  type SolvedWorkspaceLayout,
  type WorkspaceDiscussionPane,
  type WorkspaceFocusMode,
  type WorkspacePreferredWidths,
  type WorkspaceSplitterKind,
} from "./workspace-layout";

export const CHAT_RAIL_CLICK_EVENT = "crewden:chat-rail-click";

export interface WorkspaceLayoutContextValue {
  /** True when desktop four-pane layout engine is active (!isMobile && viewportWidth >= 1024). */
  isDesktopFourPane: boolean;
  /** Solved visibility, pixel widths, and yielded state for the four panes. */
  solved: SolvedWorkspaceLayout;
  /** Current user-intent focus mode (`normal` | `thread-focus` | `thread-side` | `side-focus`). */
  focusMode: WorkspaceFocusMode;
  /** Current active discussion anchor (`main` | `thread`). */
  activeDiscussion: WorkspaceDiscussionPane;
  /** Whether the user explicitly collapsed the conversation list. */
  userCollapsedList: boolean;
  /** True while dragging any splitter (S1/S2/S3) or the left-edge pull handle. */
  isDraggingResize: boolean;
  /** Whether a conversation is currently selected (welcome screen disallows collapsing List). */
  hasConversation: boolean;
  /** Whether a thread is currently open. */
  threadOpen: boolean;
  /** Whether inline side panel is currently open. */
  sideOpen: boolean;
  /** Whether side panel is collapsed but still holds live tabs in the current conversation. */
  hasHiddenLiveSideTabs: boolean;
  setActiveDiscussion(pane: WorkspaceDiscussionPane): void;
  collapseList(): void;
  revealList(): void;
  toggleList(): void;
  toggleThreadFocus(): void;
  toggleSideFocus(): void;
  exitFocusMode(): void;
  returnFromThreadBreadcrumb(): void;
  startSplitterDrag(kind: WorkspaceSplitterKind, event: React.PointerEvent<HTMLElement>): void;
  resetSplitterWidth(kind: WorkspaceSplitterKind): void;
  nudgeSplitterWidth(kind: WorkspaceSplitterKind, deltaPx: number): void;
  startEdgePullDrag(event: React.PointerEvent<HTMLElement>): void;
  registerAnchorCapture(key: string, fn: (() => void) | null): void;
}

const WorkspaceLayoutContext = createContext<WorkspaceLayoutContextValue | null>(null);

export function useOptionalWorkspaceLayout(): WorkspaceLayoutContextValue | null {
  return useContext(WorkspaceLayoutContext);
}

export function useWorkspaceLayout(): WorkspaceLayoutContextValue {
  const ctx = useContext(WorkspaceLayoutContext);
  if (!ctx) {
    throw new Error("useWorkspaceLayout must be used inside WorkspaceLayoutProvider");
  }
  return ctx;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * Returns true when an interactive modal dialog or popup menu is currently mounted
 * (excluding permanent Desktop `SidebarLauncher` and docked Slot 3 `GroupSettings`).
 */
export function hasBlockingOverlayOpen(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(
    document.querySelector(
      '[role="dialog"]:not(.group-settings-drawer--docked), [role="alertdialog"], [role="menu"]:not(.sidebar-launcher-list)',
    ),
  );
}

export interface WorkspaceLayoutProviderProps {
  conversationId: string | undefined;
  showFirstUseWelcome: boolean;
  isMobile: boolean;
  viewportWidth: number;
  workspaceWidth: number;
  threadOpen: boolean;
  tasksRailOpen: boolean;
  groupSettingsOpen?: boolean;
  children: ReactNode;
}

/**
 * Single desktop four-pane layout state machine coordinating ConversationSidebar,
 * MessagePane, Slot 3 (Thread / ConversationTasks / docked GroupSettings), and
 * Slot 4 (ArtifactPanel / DesktopSidebarHostPanel).
 */
export function WorkspaceLayoutProvider({
  conversationId,
  showFirstUseWelcome,
  isMobile,
  viewportWidth,
  workspaceWidth,
  threadOpen,
  tasksRailOpen,
  groupSettingsOpen = false,
  children,
}: WorkspaceLayoutProviderProps) {
  const artifact = useArtifactWorkspace();
  const isDesktopFourPane = !isMobile && viewportWidth >= DESKTOP_FOUR_PANE_MIN_VIEWPORT_PX;
  const hasConversation = Boolean(conversationId) && !showFirstUseWelcome;
  const sideOpen = isDesktopFourPane && artifact.isOpen;
  const activeThreadOpen = threadOpen && !groupSettingsOpen;
  const slot3AuxOpen = tasksRailOpen || groupSettingsOpen;

  const [prefWidths, setPrefWidths] = useState<WorkspacePreferredWidths>(() => loadWorkspaceLayoutPrefs());
  const [userCollapsedList, setUserCollapsedList] = useState(false);
  const [focusMode, setFocusMode] = useState<WorkspaceFocusMode>("normal");
  const [activeDiscussion, setActiveDiscussionState] = useState<WorkspaceDiscussionPane>(
    activeThreadOpen || slot3AuxOpen ? "thread" : "main",
  );
  const [isDraggingResize, setIsDraggingResize] = useState(false);

  const prevModeBeforeSideFocusRef = useRef<WorkspaceFocusMode>("normal");
  const prevSideOpenRef = useRef(sideOpen);
  const prevThreadOpenRef = useRef(activeThreadOpen);
  const prevTasksRailOpenRef = useRef(tasksRailOpen);
  const prevGroupSettingsOpenRef = useRef(groupSettingsOpen);
  const prevConversationIdRef = useRef(conversationId);
  const anchorCapturersRef = useRef<Map<string, () => void>>(new Map());
  const activeDragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.();
      activeDragCleanupRef.current = null;
    };
  }, []);

  const captureAllAnchors = useCallback(() => {
    for (const fn of anchorCapturersRef.current.values()) {
      fn();
    }
  }, []);

  const registerAnchorCapture = useCallback((key: string, fn: (() => void) | null) => {
    if (fn) {
      anchorCapturersRef.current.set(key, fn);
    } else {
      anchorCapturersRef.current.delete(key);
    }
  }, []);

  const effectiveWorkspaceWidth =
    workspaceWidth > 0
      ? workspaceWidth
      : Math.max(0, viewportWidth - (isMobile ? 0 : RAIL_WIDTH_PX));

  // Sync conversation switches: exit thread/side focus modes cleanly (old thread closes via route).
  useEffect(() => {
    if (prevConversationIdRef.current !== conversationId) {
      prevConversationIdRef.current = conversationId;
      setFocusMode("normal");
      if (artifact.isExpanded) {
        artifact.setExpanded(false);
      }
      if (!conversationId) {
        setUserCollapsedList(false);
      }
    }
  }, [conversationId, artifact.isExpanded, artifact.setExpanded]);

  // Track Slot 3 panel transitions independently so switching Tasks <-> GroupSettings at 1040px
  // always promotes activeDiscussion to "thread" even when Slot 3 was previously auto-yielded.
  useEffect(() => {
    const wasTasks = prevTasksRailOpenRef.current;
    const wasSettings = prevGroupSettingsOpenRef.current;
    prevTasksRailOpenRef.current = tasksRailOpen;
    prevGroupSettingsOpenRef.current = groupSettingsOpen;

    const openedSettings = !wasSettings && groupSettingsOpen;
    const openedTasks = !wasTasks && tasksRailOpen && !groupSettingsOpen;
    const switchedBackToTasks = wasSettings && !groupSettingsOpen && tasksRailOpen;
    if (openedSettings || openedTasks || switchedBackToTasks) {
      setActiveDiscussionState("thread");
      if (focusMode === "thread-focus" || focusMode === "thread-side") {
        setFocusMode("normal");
      }
    } else if ((wasTasks || wasSettings) && !tasksRailOpen && !groupSettingsOpen && !activeThreadOpen) {
      setActiveDiscussionState("main");
    }
  }, [tasksRailOpen, groupSettingsOpen, activeThreadOpen, focusMode]);

  // Sync activeThreadOpen transitions (respects GroupSettings temporarily superseding Thread).
  useEffect(() => {
    const wasOpen = prevThreadOpenRef.current;
    prevThreadOpenRef.current = activeThreadOpen;
    if (!wasOpen && activeThreadOpen) {
      setActiveDiscussionState("thread");
    } else if (wasOpen && !activeThreadOpen) {
      if (!slot3AuxOpen) {
        setActiveDiscussionState("main");
      }
      setFocusMode((curr) => (curr === "thread-focus" || curr === "thread-side" ? "normal" : curr));
    }
  }, [activeThreadOpen, slot3AuxOpen]);

  // Sync sideOpen transitions (including the killer Thread Focus -> Thread+Side pair workflow!).
  useEffect(() => {
    const wasOpen = prevSideOpenRef.current;
    prevSideOpenRef.current = sideOpen;
    if (!wasOpen && sideOpen) {
      captureAllAnchors();
      setFocusMode((curr) => {
        if (curr === "thread-focus" && activeThreadOpen) return "thread-side";
        return curr;
      });
    } else if (wasOpen && !sideOpen) {
      captureAllAnchors();
      setFocusMode((curr) => {
        if (curr === "thread-side" && activeThreadOpen) return "thread-focus";
        if (curr === "side-focus") {
          return prevModeBeforeSideFocusRef.current === "thread-side" && activeThreadOpen
            ? "thread-focus"
            : "normal";
        }
        return curr;
      });
    }
  }, [sideOpen, activeThreadOpen, captureAllAnchors]);

  // Bidirectional sync with ArtifactWorkspaceContext.isExpanded.
  useEffect(() => {
    if (!isDesktopFourPane) return;
    if (artifact.isExpanded && focusMode !== "side-focus" && sideOpen) {
      captureAllAnchors();
      prevModeBeforeSideFocusRef.current = focusMode;
      setFocusMode("side-focus");
    } else if (!artifact.isExpanded && focusMode === "side-focus") {
      captureAllAnchors();
      const target = prevModeBeforeSideFocusRef.current;
      if (target === "thread-side" && activeThreadOpen) {
        setFocusMode(sideOpen ? "thread-side" : "thread-focus");
      } else if (target === "thread-focus" && activeThreadOpen) {
        setFocusMode(sideOpen ? "thread-side" : "thread-focus");
      } else {
        setFocusMode("normal");
      }
    }
  }, [artifact.isExpanded, isDesktopFourPane, sideOpen, activeThreadOpen, focusMode, captureAllAnchors]);

  const solved = useMemo(
    () =>
      solveWorkspaceLayout({
        workspaceWidth: effectiveWorkspaceWidth,
        hasConversation,
        userCollapsedList,
        // When transient GroupSettings supersedes Thread in Slot 3, treat Slot 3 as auxiliary
        // (normal split) so thread-focus/thread-side doesn't hide Main while editing group settings.
        threadOpen: threadOpen && !groupSettingsOpen,
        sideOpen,
        tasksRailOpen: slot3AuxOpen,
        focusMode,
        activeDiscussion,
        prefWidths,
      }),
    [
      effectiveWorkspaceWidth,
      hasConversation,
      userCollapsedList,
      threadOpen,
      groupSettingsOpen,
      sideOpen,
      slot3AuxOpen,
      focusMode,
      activeDiscussion,
      prefWidths,
    ],
  );

  const solvedRef = useRef(solved);
  solvedRef.current = solved;
  const prefWidthsRef = useRef(prefWidths);
  prefWidthsRef.current = prefWidths;
  const focusModeRef = useRef(focusMode);
  focusModeRef.current = focusMode;

  const commitPrefWidths = useCallback(
    (updater: (prev: WorkspacePreferredWidths) => WorkspacePreferredWidths, syncArtifactPanelWidth = false) => {
      setPrefWidths((prev) => {
        const next = updater(prev);
        prefWidthsRef.current = next;
        saveWorkspaceLayoutPrefs(next);
        if (syncArtifactPanelWidth) {
          artifact.setPanelWidth(next.side);
        }
        return next;
      });
    },
    [artifact.setPanelWidth],
  );

  const setActiveDiscussion = useCallback((pane: WorkspaceDiscussionPane) => {
    setActiveDiscussionState(pane);
  }, []);

  const collapseList = useCallback(() => {
    if (!hasConversation) return;
    captureAllAnchors();
    setUserCollapsedList(true);
  }, [hasConversation, captureAllAnchors]);

  const revealList = useCallback(() => {
    captureAllAnchors();
    setUserCollapsedList(false);
    if (focusModeRef.current !== "normal") {
      artifact.setExpanded(false);
      setFocusMode("normal");
    } else if (solvedRef.current.yielded.list && sideOpen) {
      // Narrow window where 4 panes can't coexist: collapsing side panel (tabs remain alive) reveals list cleanly.
      artifact.closePanel();
    }
  }, [artifact.setExpanded, artifact.closePanel, sideOpen, captureAllAnchors]);

  const toggleList = useCallback(() => {
    if (!isDesktopFourPane || !hasConversation) return;
    if (solvedRef.current.visible.list) {
      collapseList();
    } else {
      revealList();
    }
  }, [isDesktopFourPane, hasConversation, collapseList, revealList]);

  const toggleThreadFocus = useCallback(() => {
    if (!isDesktopFourPane || !activeThreadOpen) return;
    captureAllAnchors();
    setActiveDiscussionState("thread");
    const curr = focusModeRef.current;
    if (curr === "side-focus") {
      artifact.setExpanded(false);
      setFocusMode("thread-side");
      return;
    }
    if (curr === "thread-focus" || curr === "thread-side") {
      setFocusMode("normal");
    } else {
      setFocusMode(sideOpen ? "thread-side" : "thread-focus");
    }
  }, [isDesktopFourPane, activeThreadOpen, sideOpen, artifact.setExpanded, captureAllAnchors]);

  const toggleSideFocus = useCallback(() => {
    if (!isDesktopFourPane || !sideOpen) return;
    captureAllAnchors();
    artifact.toggleExpanded();
  }, [isDesktopFourPane, sideOpen, artifact.toggleExpanded, captureAllAnchors]);

  const exitFocusMode = useCallback(() => {
    const curr = focusModeRef.current;
    if (curr === "normal") return;
    captureAllAnchors();
    if (curr === "side-focus") {
      artifact.setExpanded(false);
      if (!artifact.isExpanded) {
        setFocusMode(prevModeBeforeSideFocusRef.current === "thread-side" && activeThreadOpen && sideOpen ? "thread-side" : "normal");
      }
      return;
    }
    setFocusMode("normal");
  }, [artifact.isExpanded, artifact.setExpanded, activeThreadOpen, sideOpen, captureAllAnchors]);

  const returnFromThreadBreadcrumb = useCallback(() => {
    captureAllAnchors();
    if (focusModeRef.current !== "normal") {
      exitFocusMode();
      return;
    }
    if (solvedRef.current.yielded.main) {
      setActiveDiscussionState("main");
    }
  }, [exitFocusMode, captureAllAnchors]);

  const resetSplitterWidth = useCallback(
    (kind: WorkspaceSplitterKind) => {
      captureAllAnchors();
      if (kind === "s1") {
        commitPrefWidths((prev) => ({ ...prev, list: DEFAULT_PANE_WIDTHS.list }));
      } else if (kind === "s2") {
        commitPrefWidths((prev) => ({ ...prev, thread: DEFAULT_PANE_WIDTHS.thread }));
      } else if (kind === "s3") {
        const s = solvedRef.current;
        if (s.visible.thread && s.visible.side && !s.visible.main && !s.visible.list) {
          commitPrefWidths((prev) => ({ ...prev, pairSideRatio: DEFAULT_PANE_WIDTHS.pairSideRatio }), false);
        } else {
          commitPrefWidths((prev) => ({ ...prev, side: DEFAULT_PANE_WIDTHS.side }), true);
        }
      }
    },
    [captureAllAnchors, commitPrefWidths],
  );

  const nudgeSplitterWidth = useCallback(
    (kind: WorkspaceSplitterKind, deltaPx: number) => {
      const s = solvedRef.current;
      const isPairMode = s.visible.thread && s.visible.side && !s.visible.main && !s.visible.list;
      captureAllAnchors();
      commitPrefWidths(
        (prev) =>
          applySplitterResize({
            kind,
            deltaPx,
            startWidths: s.widths,
            visible: s.visible,
            availableWidth: s.availableWidth,
            prevPrefs: prev,
          }),
        kind === "s3" && !isPairMode,
      );
    },
    [captureAllAnchors, commitPrefWidths],
  );

  const startSplitterDrag = useCallback(
    (kind: WorkspaceSplitterKind, event: React.PointerEvent<HTMLElement>) => {
      if (!isDesktopFourPane || event.button !== 0) return;
      event.preventDefault();
      activeDragCleanupRef.current?.();

      const startX = event.clientX;
      const startSolved = solvedRef.current;
      const startWidths = { ...startSolved.widths };
      const vis = { ...startSolved.visible };
      const avail = startSolved.availableWidth;
      const isPairMode = vis.thread && vis.side && !vis.main && !vis.list;
      const preCollapseListWidth = clampNumber(startWidths.list, MIN_PANE_WIDTHS.list, MAX_LIST_WIDTH_PX);
      let isLiveCollapsed = false;

      captureAllAnchors();
      setIsDraggingResize(true);

      const onMove = (moveEv: PointerEvent) => {
        const dx = moveEv.clientX - startX;

        if (kind === "s1") {
          const rawList = startWidths.list + dx;
          // Live direct-manipulation snap collapse with hysteresis before mouseup!
          if (hasConversation && !isLiveCollapsed && rawList < SNAP_COLLAPSE_THRESHOLD_PX) {
            isLiveCollapsed = true;
            setUserCollapsedList(true);
            setPrefWidths((prev) => {
              const next = { ...prev, list: preCollapseListWidth };
              prefWidthsRef.current = next;
              return next;
            });
            return;
          }
          if (isLiveCollapsed) {
            if (rawList < SNAP_COLLAPSE_THRESHOLD_PX + SNAP_REOPEN_HYSTERESIS_PX) {
              return;
            }
            isLiveCollapsed = false;
            setUserCollapsedList(false);
          }
        }

        setPrefWidths((prev) => {
          const next = applySplitterResize({
            kind,
            deltaPx: dx,
            startWidths,
            visible: vis,
            availableWidth: avail,
            prevPrefs: prev,
          });
          prefWidthsRef.current = next;
          return next;
        });
      };

      const cleanup = () => {
        setIsDraggingResize(false);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        if (activeDragCleanupRef.current === cleanup) {
          activeDragCleanupRef.current = null;
        }
      };

      const onUp = () => {
        cleanup();
        // Persist final manually dragged preferences once on release.
        saveWorkspaceLayoutPrefs(prefWidthsRef.current);
        if (kind === "s3" && !isPairMode) {
          artifact.setPanelWidth(prefWidthsRef.current.side);
        }
      };

      activeDragCleanupRef.current = cleanup;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [isDesktopFourPane, hasConversation, captureAllAnchors, artifact.setPanelWidth],
  );

  const startEdgePullDrag = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (!isDesktopFourPane || !hasConversation || event.button !== 0) return;
      event.preventDefault();
      activeDragCleanupRef.current?.();

      const startX = event.clientX;
      let dragged = false;
      let pulledOpen = false;
      captureAllAnchors();

      const revealWorkspaceForList = () => {
        setUserCollapsedList(false);
        if (focusModeRef.current !== "normal") {
          artifact.setExpanded(false);
          setFocusMode("normal");
        }
        if (solvedRef.current.yielded.list && sideOpen) {
          artifact.closePanel();
        }
      };

      const updatePulledListWidth = (widthPx: number) => {
        const clamped = clampNumber(Math.round(widthPx), MIN_PANE_WIDTHS.list, MAX_LIST_WIDTH_PX);
        setPrefWidths((prev) => {
          const next = { ...prev, list: clamped };
          prefWidthsRef.current = next;
          return next;
        });
      };

      const onMove = (moveEv: PointerEvent) => {
        const dx = moveEv.clientX - startX;
        if (!dragged && dx >= 8) {
          dragged = true;
          setIsDraggingResize(true);
        }
        if (!dragged) return;
        if (dx >= 48) {
          if (!pulledOpen) {
            pulledOpen = true;
            revealWorkspaceForList();
          }
          updatePulledListWidth(dx + 40);
        } else if (pulledOpen && dx < 24) {
          // Live hysteresis: pulling back left below 24px snaps list back shut before release.
          pulledOpen = false;
          setUserCollapsedList(true);
        }
      };

      const cleanup = () => {
        setIsDraggingResize(false);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        if (activeDragCleanupRef.current === cleanup) {
          activeDragCleanupRef.current = null;
        }
      };

      const onUp = () => {
        cleanup();
        if (!dragged) {
          revealWorkspaceForList();
        } else if (pulledOpen) {
          saveWorkspaceLayoutPrefs(prefWidthsRef.current);
        }
      };

      activeDragCleanupRef.current = cleanup;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [isDesktopFourPane, hasConversation, sideOpen, artifact.setExpanded, artifact.closePanel, captureAllAnchors],
  );

  // Listen for left nav rail active `/chat` clicks.
  useEffect(() => {
    if (!isDesktopFourPane) return;
    const onRailClick = () => {
      toggleList();
    };
    window.addEventListener(CHAT_RAIL_CLICK_EVENT, onRailClick);
    return () => window.removeEventListener(CHAT_RAIL_CLICK_EVENT, onRailClick);
  }, [isDesktopFourPane, toggleList]);

  // Global keyboard shortcuts: Cmd/Ctrl+Shift+S (toggle list), Cmd/Ctrl+Shift+E (toggle thread focus),
  // and bubble-phase Escape fallback for any active focus mode (e.g. side-focus or thread-side with focus in ArtifactPanel).
  useEffect(() => {
    if (!isDesktopFourPane) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeComposing(event) || event.defaultPrevented) return;
      const meta = event.metaKey || event.ctrlKey;
      const lower = event.key.toLowerCase();

      if (meta && event.shiftKey && !event.altKey && lower === "s") {
        if (!hasConversation) return;
        event.preventDefault();
        toggleList();
        return;
      }

      if (meta && event.shiftKey && !event.altKey && lower === "e") {
        if (!activeThreadOpen) return;
        event.preventDefault();
        toggleThreadFocus();
        return;
      }

      if (event.key === "Escape" && focusModeRef.current !== "normal") {
        if (hasBlockingOverlayOpen()) return;
        if (isEditableElement(event.target)) {
          // Allow inputs with active text/find-bars to handle their own Escape first;
          // if not defaultPrevented and inside composer with no picker, exiting focus mode is safe.
          const target = event.target as HTMLElement;
          if (target.closest(".sidebar-browser-findbar, .sidebar-terminal-findbar, .sidebar-browser-address")) {
            return;
          }
        }
        event.preventDefault();
        exitFocusMode();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isDesktopFourPane, hasConversation, activeThreadOpen, toggleList, toggleThreadFocus, exitFocusMode]);

  const hasHiddenLiveSideTabs = !artifact.isOpen && artifact.tabs.length > 0;

  const value = useMemo<WorkspaceLayoutContextValue>(
    () => ({
      isDesktopFourPane,
      solved,
      focusMode: solved.effectiveFocusMode,
      activeDiscussion,
      userCollapsedList,
      isDraggingResize,
      hasConversation,
      threadOpen,
      sideOpen,
      hasHiddenLiveSideTabs,
      setActiveDiscussion,
      collapseList,
      revealList,
      toggleList,
      toggleThreadFocus,
      toggleSideFocus,
      exitFocusMode,
      returnFromThreadBreadcrumb,
      startSplitterDrag,
      resetSplitterWidth,
      nudgeSplitterWidth,
      startEdgePullDrag,
      registerAnchorCapture,
    }),
    [
      isDesktopFourPane,
      solved,
      activeDiscussion,
      userCollapsedList,
      isDraggingResize,
      hasConversation,
      threadOpen,
      sideOpen,
      hasHiddenLiveSideTabs,
      setActiveDiscussion,
      collapseList,
      revealList,
      toggleList,
      toggleThreadFocus,
      toggleSideFocus,
      exitFocusMode,
      returnFromThreadBreadcrumb,
      startSplitterDrag,
      resetSplitterWidth,
      nudgeSplitterWidth,
      startEdgePullDrag,
      registerAnchorCapture,
    ],
  );

  return <WorkspaceLayoutContext.Provider value={value}>{children}</WorkspaceLayoutContext.Provider>;
}
