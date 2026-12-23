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
  clampNumber,
  DEFAULT_PANE_WIDTHS,
  DESKTOP_FOUR_PANE_MIN_VIEWPORT_PX,
  loadWorkspaceLayoutPrefs,
  MAX_LIST_WIDTH_PX,
  MAX_THREAD_OR_SIDE_WIDTH_PX,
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

function hasBlockingOverlayOpen(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]'));
}

export interface WorkspaceLayoutProviderProps {
  conversationId: string | undefined;
  showFirstUseWelcome: boolean;
  isMobile: boolean;
  viewportWidth: number;
  workspaceWidth: number;
  threadOpen: boolean;
  tasksRailOpen: boolean;
  children: ReactNode;
}

/**
 * Single desktop four-pane layout state machine coordinating ConversationSidebar,
 * MessagePane, ThreadColumn, and ArtifactPanel / DesktopSidebarHostPanel.
 */
export function WorkspaceLayoutProvider({
  conversationId,
  showFirstUseWelcome,
  isMobile,
  viewportWidth,
  workspaceWidth,
  threadOpen,
  tasksRailOpen,
  children,
}: WorkspaceLayoutProviderProps) {
  const artifact = useArtifactWorkspace();
  const isDesktopFourPane = !isMobile && viewportWidth >= DESKTOP_FOUR_PANE_MIN_VIEWPORT_PX;
  const hasConversation = Boolean(conversationId) && !showFirstUseWelcome;
  const sideOpen = isDesktopFourPane && artifact.isOpen;

  const [prefWidths, setPrefWidths] = useState<WorkspacePreferredWidths>(() => loadWorkspaceLayoutPrefs());
  const [userCollapsedList, setUserCollapsedList] = useState(false);
  const [focusMode, setFocusMode] = useState<WorkspaceFocusMode>("normal");
  const [activeDiscussion, setActiveDiscussionState] = useState<WorkspaceDiscussionPane>(
    threadOpen ? "thread" : "main",
  );
  const [isDraggingResize, setIsDraggingResize] = useState(false);

  const prevModeBeforeSideFocusRef = useRef<WorkspaceFocusMode>("normal");
  const prevSideOpenRef = useRef(sideOpen);
  const prevThreadOpenRef = useRef(threadOpen);
  const prevConversationIdRef = useRef(conversationId);
  const anchorCapturersRef = useRef<Map<string, () => void>>(new Map());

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
        artifact.toggleExpanded();
      }
      if (!conversationId) {
        setUserCollapsedList(false);
      }
    }
  }, [conversationId, artifact.isExpanded, artifact.toggleExpanded]);

  // Sync tasks rail mutual exclusion: reset focus mode cleanly.
  useEffect(() => {
    if (tasksRailOpen && focusMode !== "normal") {
      setFocusMode("normal");
    }
  }, [tasksRailOpen, focusMode]);

  // Sync threadOpen transitions.
  useEffect(() => {
    const wasOpen = prevThreadOpenRef.current;
    prevThreadOpenRef.current = threadOpen;
    if (!wasOpen && threadOpen) {
      setActiveDiscussionState("thread");
    } else if (wasOpen && !threadOpen) {
      setActiveDiscussionState("main");
      setFocusMode((curr) => (curr === "thread-focus" || curr === "thread-side" ? "normal" : curr));
    }
  }, [threadOpen]);

  // Sync sideOpen transitions (including the killer Thread Focus -> Thread+Side pair workflow!).
  useEffect(() => {
    const wasOpen = prevSideOpenRef.current;
    prevSideOpenRef.current = sideOpen;
    if (!wasOpen && sideOpen) {
      captureAllAnchors();
      setFocusMode((curr) => {
        if (curr === "thread-focus" && threadOpen) return "thread-side";
        return curr;
      });
    } else if (wasOpen && !sideOpen) {
      captureAllAnchors();
      setFocusMode((curr) => {
        if (curr === "thread-side" && threadOpen) return "thread-focus";
        if (curr === "side-focus") {
          return prevModeBeforeSideFocusRef.current === "thread-side" && threadOpen
            ? "thread-focus"
            : "normal";
        }
        return curr;
      });
    }
  }, [sideOpen, threadOpen, captureAllAnchors]);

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
      if (target === "thread-side" && threadOpen && sideOpen) {
        setFocusMode("thread-side");
      } else if (target === "thread-focus" && threadOpen) {
        setFocusMode(sideOpen ? "thread-side" : "thread-focus");
      } else {
        setFocusMode("normal");
      }
    }
  }, [artifact.isExpanded, isDesktopFourPane, sideOpen, threadOpen, focusMode, captureAllAnchors]);

  const solved = useMemo(
    () =>
      solveWorkspaceLayout({
        workspaceWidth: effectiveWorkspaceWidth,
        hasConversation,
        userCollapsedList,
        threadOpen,
        sideOpen,
        tasksRailOpen,
        focusMode,
        activeDiscussion,
        prefWidths,
      }),
    [
      effectiveWorkspaceWidth,
      hasConversation,
      userCollapsedList,
      threadOpen,
      sideOpen,
      tasksRailOpen,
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
      if (artifact.isExpanded) artifact.toggleExpanded();
      setFocusMode("normal");
    } else if (solvedRef.current.yielded.list && sideOpen) {
      // Narrow window where 4 panes can't coexist: collapsing side panel (tabs remain alive) reveals list cleanly.
      artifact.closePanel();
    }
  }, [artifact.isExpanded, artifact.toggleExpanded, artifact.closePanel, sideOpen, captureAllAnchors]);

  const toggleList = useCallback(() => {
    if (!hasConversation) return;
    if (solvedRef.current.visible.list) {
      collapseList();
    } else {
      revealList();
    }
  }, [hasConversation, collapseList, revealList]);

  const toggleThreadFocus = useCallback(() => {
    if (!isDesktopFourPane || !threadOpen) return;
    captureAllAnchors();
    setActiveDiscussionState("thread");
    const curr = focusModeRef.current;
    if (curr === "side-focus") {
      if (artifact.isExpanded) artifact.toggleExpanded();
      setFocusMode("thread-side");
      return;
    }
    if (curr === "thread-focus" || curr === "thread-side") {
      setFocusMode("normal");
    } else {
      setFocusMode(sideOpen ? "thread-side" : "thread-focus");
    }
  }, [isDesktopFourPane, threadOpen, sideOpen, artifact.isExpanded, artifact.toggleExpanded, captureAllAnchors]);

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
      if (artifact.isExpanded) {
        artifact.toggleExpanded();
      } else {
        setFocusMode(prevModeBeforeSideFocusRef.current === "thread-side" && threadOpen && sideOpen ? "thread-side" : "normal");
      }
      return;
    }
    setFocusMode("normal");
  }, [artifact.isExpanded, artifact.toggleExpanded, threadOpen, sideOpen, captureAllAnchors]);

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
      const avail = s.availableWidth;
      captureAllAnchors();

      if (kind === "s1") {
        const maxAllowed = Math.min(
          MAX_LIST_WIDTH_PX,
          avail - (s.visible.thread ? s.widths.thread : 0) - (s.visible.side ? s.widths.side : 0) - MIN_PANE_WIDTHS.main,
        );
        const nextList = clampNumber(Math.round(s.widths.list + deltaPx), MIN_PANE_WIDTHS.list, Math.max(MIN_PANE_WIDTHS.list, maxAllowed));
        commitPrefWidths((prev) => ({ ...prev, list: nextList }));
      } else if (kind === "s2") {
        // Moving divider left (deltaPx < 0) widens Thread.
        const sideFixed = s.visible.side ? s.widths.side : 0;
        const maxWithCascade = avail - sideFixed - (s.visible.list ? MIN_PANE_WIDTHS.list : 0) - MIN_PANE_WIDTHS.main;
        const maxWithoutCascade = avail - sideFixed - (s.visible.list ? s.widths.list : 0) - MIN_PANE_WIDTHS.main;
        const nextThread = clampNumber(
          Math.round(s.widths.thread - deltaPx),
          MIN_PANE_WIDTHS.thread,
          Math.max(MIN_PANE_WIDTHS.thread, maxWithCascade),
        );
        commitPrefWidths((prev) => {
          let nextList = prev.list;
          if (s.visible.list && nextThread > maxWithoutCascade) {
            nextList = Math.max(MIN_PANE_WIDTHS.list, s.widths.list - (nextThread - maxWithoutCascade));
          }
          return { ...prev, list: nextList, thread: nextThread };
        });
      } else if (kind === "s3") {
        // Moving divider left (deltaPx < 0) widens Side.
        const desiredSide = Math.round(s.widths.side - deltaPx);
        if (s.visible.thread && s.visible.side && !s.visible.main && !s.visible.list) {
          const clampedSide = clampNumber(desiredSide, MIN_PANE_WIDTHS.side, avail - MIN_PANE_WIDTHS.thread);
          commitPrefWidths((prev) => ({ ...prev, pairSideRatio: clampedSide / avail }), false);
        } else {
          const leftMin =
            (s.visible.list ? MIN_PANE_WIDTHS.list : 0) +
            (s.visible.main ? MIN_PANE_WIDTHS.main : 0) +
            (s.visible.thread ? MIN_PANE_WIDTHS.thread : 0);
          const maxSide = Math.max(MIN_PANE_WIDTHS.side, avail - leftMin);
          const clampedSide = clampNumber(desiredSide, MIN_PANE_WIDTHS.side, maxSide);
          commitPrefWidths((prev) => ({ ...prev, side: clampedSide }), true);
        }
      }
    },
    [captureAllAnchors, commitPrefWidths],
  );

  const startSplitterDrag = useCallback(
    (kind: WorkspaceSplitterKind, event: React.PointerEvent<HTMLElement>) => {
      if (!isDesktopFourPane || event.button !== 0) return;
      event.preventDefault();

      const startX = event.clientX;
      const startSolved = solvedRef.current;
      const startWidths = { ...startSolved.widths };
      const vis = { ...startSolved.visible };
      const avail = startSolved.availableWidth;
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
            setPrefWidths((prev) => ({ ...prev, list: preCollapseListWidth }));
          } else if (isLiveCollapsed && rawList >= SNAP_COLLAPSE_THRESHOLD_PX + SNAP_REOPEN_HYSTERESIS_PX) {
            isLiveCollapsed = false;
            setUserCollapsedList(false);
            const maxAllowed = Math.min(
              MAX_LIST_WIDTH_PX,
              avail - (vis.thread ? startWidths.thread : 0) - (vis.side ? startWidths.side : 0) - MIN_PANE_WIDTHS.main,
            );
            const nextList = clampNumber(Math.round(rawList), MIN_PANE_WIDTHS.list, Math.max(MIN_PANE_WIDTHS.list, maxAllowed));
            setPrefWidths((prev) => {
              const next = { ...prev, list: nextList };
              prefWidthsRef.current = next;
              return next;
            });
          } else if (!isLiveCollapsed) {
            const maxAllowed = Math.min(
              MAX_LIST_WIDTH_PX,
              avail - (vis.thread ? startWidths.thread : 0) - (vis.side ? startWidths.side : 0) - MIN_PANE_WIDTHS.main,
            );
            const nextList = clampNumber(Math.round(rawList), MIN_PANE_WIDTHS.list, Math.max(MIN_PANE_WIDTHS.list, maxAllowed));
            setPrefWidths((prev) => {
              const next = { ...prev, list: nextList };
              prefWidthsRef.current = next;
              return next;
            });
          }
        } else if (kind === "s2") {
          const desiredThread = Math.round(startWidths.thread - dx);
          const sideFixed = vis.side ? startWidths.side : 0;
          const maxWithoutCascade = avail - sideFixed - (vis.list ? startWidths.list : 0) - MIN_PANE_WIDTHS.main;
          const maxWithCascade = avail - sideFixed - (vis.list ? MIN_PANE_WIDTHS.list : 0) - MIN_PANE_WIDTHS.main;
          const nextThread = clampNumber(desiredThread, MIN_PANE_WIDTHS.thread, Math.max(MIN_PANE_WIDTHS.thread, maxWithCascade));

          setPrefWidths((prev) => {
            let nextList = prev.list;
            if (vis.list) {
              nextList =
                nextThread > maxWithoutCascade
                  ? Math.max(MIN_PANE_WIDTHS.list, startWidths.list - (nextThread - maxWithoutCascade))
                  : startWidths.list;
            }
            const next = { ...prev, list: nextList, thread: nextThread };
            prefWidthsRef.current = next;
            return next;
          });
        } else if (kind === "s3") {
          const desiredSide = Math.round(startWidths.side - dx);
          if (vis.thread && vis.side && !vis.main && !vis.list) {
            // Pair mode: update independent pairSideRatio ONLY (never pollute normal side preferred width!).
            const clampedSide = clampNumber(desiredSide, MIN_PANE_WIDTHS.side, avail - MIN_PANE_WIDTHS.thread);
            setPrefWidths((prev) => {
              const next = { ...prev, pairSideRatio: clampedSide / avail };
              prefWidthsRef.current = next;
              return next;
            });
          } else {
            const leftMin =
              (vis.list ? MIN_PANE_WIDTHS.list : 0) +
              (vis.main ? MIN_PANE_WIDTHS.main : 0) +
              (vis.thread ? MIN_PANE_WIDTHS.thread : 0);
            const maxSide = Math.max(MIN_PANE_WIDTHS.side, avail - leftMin);
            const clampedSide = clampNumber(desiredSide, MIN_PANE_WIDTHS.side, maxSide);
            setPrefWidths((prev) => {
              const next = { ...prev, side: clampedSide };
              prefWidthsRef.current = next;
              return next;
            });
          }
        }
      };

      const onUp = () => {
        setIsDraggingResize(false);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);

        // Persist final manually dragged preferences once on release.
        saveWorkspaceLayoutPrefs(prefWidthsRef.current);
        if (kind === "s3" && !(vis.thread && vis.side && !vis.main && !vis.list)) {
          artifact.setPanelWidth(prefWidthsRef.current.side);
        }
      };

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

      const startX = event.clientX;
      let dragged = false;
      let pulledOpen = false;
      captureAllAnchors();

      const openToWidth = (widthPx: number | null) => {
        setUserCollapsedList(false);
        if (focusModeRef.current !== "normal") {
          if (artifact.isExpanded) artifact.toggleExpanded();
          setFocusMode("normal");
        }
        if (solvedRef.current.yielded.list && sideOpen) {
          artifact.closePanel();
        }
        if (typeof widthPx === "number") {
          const clamped = clampNumber(Math.round(widthPx), MIN_PANE_WIDTHS.list, MAX_LIST_WIDTH_PX);
          setPrefWidths((prev) => {
            const next = { ...prev, list: clamped };
            prefWidthsRef.current = next;
            return next;
          });
        }
      };

      const onMove = (moveEv: PointerEvent) => {
        const dx = moveEv.clientX - startX;
        if (!dragged && dx >= 8) {
          dragged = true;
          setIsDraggingResize(true);
        }
        if (!dragged) return;
        if (dx >= 48) {
          pulledOpen = true;
          openToWidth(dx + 40);
        } else if (pulledOpen && dx < 24) {
          // Live hysteresis: pulling back left below 24px snaps list back shut before release.
          pulledOpen = false;
          setUserCollapsedList(true);
        }
      };

      const onUp = () => {
        setIsDraggingResize(false);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);

        if (!dragged) {
          openToWidth(null);
        } else if (pulledOpen) {
          saveWorkspaceLayoutPrefs(prefWidthsRef.current);
        }
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [isDesktopFourPane, hasConversation, sideOpen, artifact.isExpanded, artifact.toggleExpanded, artifact.closePanel, captureAllAnchors],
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
        if (!threadOpen) return;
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
  }, [isDesktopFourPane, hasConversation, threadOpen, toggleList, toggleThreadFocus, exitFocusMode]);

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
