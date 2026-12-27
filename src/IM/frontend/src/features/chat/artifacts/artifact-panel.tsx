import { copyText } from "../../../clipboard";
import {
  Activity,
  ArrowLeft,
  ChevronDown,
  Copy,
  ExternalLink,
  Files,
  FolderUp,
  Globe,
  Loader2,
  Maximize2,
  Minimize2,
  Plus,
  RefreshCw,
  Search,
  Terminal,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { openDesktopExternal } from "../../../desktop/desktop-api";
import { isDesktopClient } from "../../../desktop/desktop-context";
import { useTranslation } from "../../../i18n";
import { FileTypeBadge } from "../attachments/attachment-chip";
import { ArtifactContentView } from "./artifact-content-view";
import { ArtifactHoverTooltip } from "./artifact-hover-tooltip";
import { useArtifactWorkspace } from "./artifact-context";
import { useOptionalWorkspaceLayout } from "../use-workspace-layout";
import { isImeComposing } from "../ime-guard";
import type { ArtifactTab } from "./artifact-types";
import { SidebarAgentWorkView } from "./sidebar-agent-work-view";
import { SidebarLauncher } from "./sidebar-launcher";
import "./artifact-panel.css";

const MIN_CHAT_WIDTH = 360;
const MIN_ARTIFACT_WIDTH = 340;
const TAB_WIDTH_BUDGET_PX = 122;
const DRAG_THRESHOLD_PX = 6;
const SPINNER_DELAY_MS = 150;

export interface ArtifactPanelProps {
  /** Render as a right-side overlay drawer (narrow viewports < 1024px). */
  asDrawer: boolean;
  /** Lightweight single-file full-screen sheet on mobile viewports (< 768px). */
  isMobile?: boolean;
  /** Available width of the chat + artifact split row (used to clamp inline width safely). */
  availableRowWidth: number;
  /** Optional Desktop browser tab view renderer slot (wired in M2). */
  renderBrowserView?: (tab: ArtifactTab, opts: { onResizeDragState?: (dragging: boolean) => void }) => ReactNode;
  /** Optional Desktop local terminal tab view renderer slot (wired in M3). */
  renderTerminalView?: (tab: ArtifactTab) => ReactNode;
  /** Optional callback fired when inline width resize drag starts or finishes (for WebView snapshot shielding). */
  onResizeDragChange?: (dragging: boolean) => void;
  /** Optional callback for browser tab toolbar/context-menu actions (reload, mute toggle). */
  onBrowserTabAction?: (tab: ArtifactTab, action: "reload" | "toggle_mute") => void;
}

interface TabMenuState {
  tab: ArtifactTab;
  x: number;
  y: number;
}

/** Compute visible vs overflow tab slices so active tab stays visible and sets are strictly disjoint. */
export function partitionVisibleTabs(
  tabs: readonly ArtifactTab[],
  activeKey: string | null,
  stripWidthPx: number,
): { visibleTabs: ArtifactTab[]; overflowTabs: ArtifactTab[] } {
  if (tabs.length === 0) return { visibleTabs: [], overflowTabs: [] };
  const visibleLimit = Math.max(1, Math.floor(Math.max(TAB_WIDTH_BUDGET_PX, stripWidthPx) / TAB_WIDTH_BUDGET_PX));
  if (tabs.length <= visibleLimit) {
    return { visibleTabs: [...tabs], overflowTabs: [] };
  }
  const ordered = [...tabs];
  if (activeKey) {
    const activeIdx = ordered.findIndex(t => t.key === activeKey);
    if (activeIdx >= visibleLimit) {
      const [picked] = ordered.splice(activeIdx, 1);
      ordered.splice(visibleLimit - 1, 0, picked!);
    }
  }
  return {
    visibleTabs: ordered.slice(0, visibleLimit),
    overflowTabs: ordered.slice(visibleLimit),
  };
}

function TabIcon({ tab, showSpinner }: { tab: ArtifactTab; showSpinner: boolean }) {
  if (tab.source.kind === "agent_work") {
    return (
      <span className="artifact-tab-work-icon" aria-hidden="true">
        <Activity size={11} strokeWidth={2.2} />
      </span>
    );
  }
  if (tab.source.kind === "terminal") {
    return (
      <span className="artifact-tab-type-icon" aria-hidden="true">
        <Terminal size={12} strokeWidth={2} />
      </span>
    );
  }
  if (tab.source.kind === "browser") {
    if (showSpinner) {
      return (
        <span className="artifact-tab-spinner" aria-hidden="true">
          <Loader2 size={12} strokeWidth={2.2} />
        </span>
      );
    }
    const favicon = tab.faviconUrl ?? tab.source.faviconUrl;
    if (favicon && /^https?:|^data:image\//i.test(favicon)) {
      return <img className="artifact-tab-favicon" src={favicon} alt="" aria-hidden="true" />;
    }
    return (
      <span className="artifact-tab-type-icon" aria-hidden="true">
        <Globe size={12} strokeWidth={2} />
      </span>
    );
  }
  return null;
}

/** Resizable side-by-side Artifact Workspace panel (or responsive drawer / mobile sheet). */
export function ArtifactPanel({
  asDrawer,
  isMobile = false,
  availableRowWidth,
  renderBrowserView,
  renderTerminalView,
  onResizeDragChange,
  onBrowserTabAction,
}: ArtifactPanelProps) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const desktop = isDesktopClient();
  const isMac = typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent);
  const workspaceLayout = useOptionalWorkspaceLayout();
  const managedByFourPane = Boolean(!asDrawer && workspaceLayout?.isDesktopFourPane);

  const {
    isOpen,
    isExpanded,
    view,
    panelWidth,
    tabs,
    activeTab,
    inventory,
    workCandidates,
    canWrite,
    composerTarget,
    openArtifact,
    openAgentWork,
    openBrowserTab,
    openTerminalTab,
    openLauncher,
    openLocalFiles,
    closePanel,
    toggleExpanded,
    selectTab,
    reorderTabs,
    closeTab,
    closeOtherTabs,
    closeRightTabs,
    setPanelWidth, setView, quoteToChat, attachFileToChat, activeConversation, onNavigateConversation,
  } = useArtifactWorkspace();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const tabsScrollRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [inventoryQuery, setInventoryQuery] = useState("");
  const [openedFromFiles, setOpenedFromFiles] = useState(false);
  const [measuredStripWidth, setMeasuredStripWidth] = useState<number>(0);
  const [overflowMenuPos, setOverflowMenuPos] = useState<{ x: number; y: number } | null>(null);
  const [tabContextMenu, setTabContextMenu] = useState<TabMenuState | null>(null);
  const [dragTabKey, setDragTabKey] = useState<string | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);
  const [spinnerReadyKeys, setSpinnerReadyKeys] = useState<Record<string, boolean>>({});
  const dragOriginRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const suppressClickKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setOpenedFromFiles(false);
      setOverflowMenuPos(null);
      setTabContextMenu(null);
    }
  }, [isOpen]);

  // Anti-flicker 150ms delay for browser tab loading spinners.
  const loadingTabKeysSig = useMemo(
    () =>
      tabs
        .filter(t => t.source.kind === "browser" && t.isLoading)
        .map(t => t.key)
        .sort()
        .join("|"),
    [tabs],
  );
  useEffect(() => {
    const loadingKeys = new Set(loadingTabKeysSig ? loadingTabKeysSig.split("|") : []);
    setSpinnerReadyKeys(prev => {
      const next: Record<string, boolean> = {};
      for (const key of loadingKeys) {
        if (prev[key]) next[key] = true;
      }
      return next;
    });
    if (loadingKeys.size === 0) return;
    const timer = window.setTimeout(() => {
      setSpinnerReadyKeys(prev => {
        const next = { ...prev };
        for (const key of loadingKeys) next[key] = true;
        return next;
      });
    }, SPINNER_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [loadingTabKeysSig]);

  // Measure tab strip width via ResizeObserver for width-aware dynamic overflow.
  useEffect(() => {
    if (!isOpen || isMobile) return;
    const container = tabsScrollRef.current;
    if (!container) return;
    const updateWidth = () => {
      const width = Math.round(container.getBoundingClientRect().width || container.clientWidth || 0);
      if (width > 0) setMeasuredStripWidth(width);
    };
    updateWidth();
    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(updateWidth);
      observer.observe(container);
      return () => observer.disconnect();
    }
  }, [isOpen, isMobile, asDrawer, isExpanded, availableRowWidth, panelWidth, tabs.length]);

  // Dismiss tab overflow/context menus on outside click or Escape.
  useEffect(() => {
    if (!overflowMenuPos && !tabContextMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest(".artifact-tab-menu") || target?.closest('[data-testid="artifact-overflow-tabs-btn"]')) {
        return;
      }
      setOverflowMenuPos(null);
      setTabContextMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isImeComposing(event)) {
        event.preventDefault();
        event.stopPropagation();
        setOverflowMenuPos(null);
        setTabContextMenu(null);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [overflowMenuPos, tabContextMenu]);

  // Narrow drawer mode supports Escape-to-close; wide split mode keeps the side panel open while chatting.
  useEffect(() => {
    if (!isOpen || !asDrawer) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      closePanel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, asDrawer, closePanel]);

  const maxInlineWidth = useMemo(() => {
    if (availableRowWidth <= 0) return 680;
    return Math.max(MIN_ARTIFACT_WIDTH, availableRowWidth - MIN_CHAT_WIDTH);
  }, [availableRowWidth]);

  const effectiveInlineWidth = managedByFourPane && workspaceLayout
    ? Math.max(MIN_ARTIFACT_WIDTH, workspaceLayout.solved.widths.side || panelWidth)
    : Math.min(Math.max(panelWidth, MIN_ARTIFACT_WIDTH), maxInlineWidth);

  const effectiveStripWidth = useMemo(() => {
    if (measuredStripWidth > 0) return measuredStripWidth;
    if (isExpanded) return Math.max(480, availableRowWidth - 150);
    return Math.max(122, effectiveInlineWidth - 134);
  }, [measuredStripWidth, isExpanded, availableRowWidth, effectiveInlineWidth]);

  const { visibleTabs, overflowTabs } = useMemo(
    () => partitionVisibleTabs(tabs, view === "artifact" ? activeTab?.key ?? null : null, effectiveStripWidth),
    [tabs, view, activeTab?.key, effectiveStripWidth],
  );

  const handleResizePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (asDrawer || isExpanded) return;
      event.preventDefault();
      dragOriginRef.current = { startX: event.clientX, startWidth: effectiveInlineWidth };
      setDragging(true);
      onResizeDragChange?.(true);

      const onMove = (moveEv: PointerEvent) => {
        const origin = dragOriginRef.current;
        if (!origin) return;
        const delta = origin.startX - moveEv.clientX;
        const nextWidth = Math.max(MIN_ARTIFACT_WIDTH, Math.min(maxInlineWidth, origin.startWidth + delta));
        setPanelWidth(nextWidth);
      };
      const onUp = () => {
        dragOriginRef.current = null;
        setDragging(false);
        onResizeDragChange?.(false);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [asDrawer, isExpanded, effectiveInlineWidth, maxInlineWidth, onResizeDragChange, setPanelWidth],
  );

  const handleTabPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>, tabKey: string) => {
      if (event.button !== 0) return;
      if ((event.target as Element | null)?.closest("button.artifact-tab-close, button.artifact-tab-audio")) {
        return;
      }
      const startX = event.clientX;
      let activeDrag = false;
      let latestTarget: string | null = null;

      const onMove = (moveEv: PointerEvent) => {
        if (!activeDrag && Math.abs(moveEv.clientX - startX) >= DRAG_THRESHOLD_PX) {
          activeDrag = true;
          setDragTabKey(tabKey);
        }
        if (!activeDrag) return;
        const hit = document.elementFromPoint(moveEv.clientX, moveEv.clientY)?.closest<HTMLElement>("[data-tab-key]");
        const overKey = hit?.dataset.tabKey ?? null;
        if (overKey && overKey !== tabKey) {
          latestTarget = overKey;
          setDropTargetKey(overKey);
        } else {
          latestTarget = null;
          setDropTargetKey(null);
        }
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        if (activeDrag) {
          suppressClickKeyRef.current = tabKey;
          window.setTimeout(() => {
            if (suppressClickKeyRef.current === tabKey) suppressClickKeyRef.current = null;
          }, 0);
          if (latestTarget && latestTarget !== tabKey) {
            reorderTabs(tabKey, latestTarget);
          }
        }
        setDragTabKey(null);
        setDropTargetKey(null);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [reorderTabs],
  );

  const filteredInventory = useMemo(() => {
    const q = inventoryQuery.trim().toLowerCase();
    if (!q) return inventory;
    return inventory.filter(
      item =>
        item.title.toLowerCase().includes(q) ||
        (item.subtitle && item.subtitle.toLowerCase().includes(q)),
    );
  }, [inventory, inventoryQuery]);

  if (!isOpen) return null;

  const panelClassName = [
    "artifact-panel",
    asDrawer ? "artifact-panel--drawer" : "artifact-panel--inline",
    isMobile ? "artifact-panel--mobile" : "",
    !asDrawer && isExpanded ? "artifact-panel--expanded" : "",
    dragging || workspaceLayout?.isDraggingResize ? "artifact-panel--dragging" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const inlineStyle = !asDrawer && !isExpanded && !managedByFourPane ? { width: `${effectiveInlineWidth}px` } : undefined;
  const showingLauncherView = desktop && !isMobile && (view === "launcher" || (view !== "files" && !activeTab));
  const showingFilesView = !showingLauncherView && (view === "files" || !activeTab);

  const handleMobileBack = () => {
    if (!showingFilesView && openedFromFiles) {
      setOpenedFromFiles(false);
      setView("files");
      return;
    }
    setOpenedFromFiles(false);
    closePanel();
  };

  const openOverflowMenu = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    setTabContextMenu(null);
    if (overflowMenuPos) {
      setOverflowMenuPos(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    setOverflowMenuPos({
      x: Math.max(8, Math.min(rect.right - 208, window.innerWidth - 216)),
      y: rect.bottom + 4,
    });
  };

  const openContextMenuForTab = (event: React.MouseEvent, tab: ArtifactTab) => {
    event.preventDefault();
    event.stopPropagation();
    setOverflowMenuPos(null);
    setTabContextMenu({
      tab,
      x: Math.max(8, Math.min(event.clientX, window.innerWidth - 210)),
      y: Math.max(8, Math.min(event.clientY + 4, window.innerHeight - 220)),
    });
  };

  const panelBody = (
    <aside
      ref={panelRef}
      className={panelClassName}
      style={inlineStyle}
      aria-label={desktop ? (zh ? "右侧工作台" : "Right workspace") : zh ? "文件与产物工作台" : "Artifacts workspace"}
      data-testid="artifact-panel"
      data-mode={isMobile ? "mobile" : asDrawer ? "drawer" : isExpanded ? "expanded" : "inline"}
    >
      {!asDrawer && !isExpanded && !managedByFourPane && (
        <div
          className="artifact-resize-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label={zh ? "拖拽调整面板宽度" : "Resize artifacts panel"}
          data-testid="artifact-resize-handle"
          onPointerDown={handleResizePointerDown}
        />
      )}

      {isMobile ? (
        <header className="artifact-mobile-header" data-testid="artifact-mobile-header">
          <button
            type="button"
            className="artifact-mobile-nav-btn"
            data-testid="artifact-mobile-back-btn"
            onClick={handleMobileBack}
            aria-label={
              !showingFilesView && openedFromFiles
                ? zh
                  ? "返回文件列表"
                  : "Back to files"
                : zh
                  ? "返回聊天"
                  : "Back to chat"
            }
          >
            <ArrowLeft size={18} strokeWidth={2} />
          </button>
          <div className="artifact-mobile-title-wrap">
            <span className="artifact-mobile-title" title={showingFilesView ? undefined : activeTab?.title}>
              {showingFilesView
                ? zh
                  ? "本会话文件"
                  : "Files in this chat"
                : activeTab?.title}
            </span>
          </div>
          {!showingFilesView && activeTab?.source.kind !== "agent_work" && inventory.length > 0 ? (
            <button
              type="button"
              className="artifact-mobile-nav-btn"
              data-testid="artifact-files-view-btn"
              onClick={() => {
                setOpenedFromFiles(false);
                setView("files");
              }}
              aria-label={zh ? "本会话文件清单" : "Files in this conversation"}
              title={zh ? "本会话文件清单" : "Files in this conversation"}
            >
              <Files size={17} strokeWidth={1.9} />
            </button>
          ) : (
            <button
              type="button"
              className="artifact-mobile-nav-btn"
              data-testid="artifact-close-panel-btn"
              onClick={closePanel}
              aria-label={zh ? "关闭" : "Close"}
            >
              <X size={18} strokeWidth={2} />
            </button>
          )}
        </header>
      ) : (
        <div className="artifact-tabstrip">
          {!desktop && (
            <button
              type="button"
              className={`artifact-tabstrip-btn artifact-tabstrip-files-btn${view === "files" ? " is-active" : ""}`}
              data-testid="artifact-files-view-btn"
              onClick={() => setView(view === "files" && activeTab ? "artifact" : "files")}
              data-tooltip={zh ? "本会话文件清单" : "Files in this conversation"}
              data-tooltip-hint={zh ? "浏览或切换当前会话中的所有文件" : "Browse all files shared in this chat"}
              aria-label={zh ? "本会话文件清单" : "Files in this conversation"}
              aria-pressed={view === "files"}
            >
              <Files size={14} strokeWidth={1.9} />
              {inventory.length > 0 && <span className="artifact-tabstrip-count">{inventory.length}</span>}
            </button>
          )}

          <div
            ref={tabsScrollRef}
            className="artifact-tabs-scroll"
            role="tablist"
            aria-label={desktop ? (zh ? "右侧工作台标签" : "Workspace tabs") : zh ? "已打开的文件" : "Open artifacts"}
          >
            {visibleTabs.map(tab => {
              const selected = view === "artifact" && activeTab?.key === tab.key;
              const isDraggingThis = dragTabKey === tab.key;
              const isDropTarget = dropTargetKey === tab.key;
              return (
                <div
                  key={tab.key}
                  data-tab-key={tab.key}
                  className={[
                    "artifact-tab",
                    selected ? "is-active" : "",
                    isDraggingThis ? "is-dragging" : "",
                    isDropTarget ? "is-drop-target" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  data-testid={`artifact-tab-${tab.key}`}
                  onPointerDown={e => handleTabPointerDown(e, tab.key)}
                  onAuxClick={e => {
                    if (e.button === 1) {
                      e.preventDefault();
                      closeTab(tab.key);
                    }
                  }}
                  onContextMenu={e => openContextMenuForTab(e, tab)}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    className="artifact-tab-select"
                    title={
                      tab.source.kind === "agent_work"
                        ? `${zh ? "工作记录" : "Work"} · ${tab.title}`
                        : tab.source.kind === "browser" && tab.source.url
                          ? `${tab.title} — ${tab.source.url}`
                          : tab.title
                    }
                    onClick={() => {
                      if (suppressClickKeyRef.current === tab.key) return;
                      selectTab(tab.key);
                    }}
                  >
                    <TabIcon tab={tab} showSpinner={Boolean(tab.isLoading && spinnerReadyKeys[tab.key])} />
                    <span className="artifact-tab-label">{tab.title}</span>
                  </button>

                  {tab.source.kind === "browser" && tab.isAudible && (
                    <button
                      type="button"
                      className={`artifact-tab-audio${tab.isMuted ? " is-muted" : ""}`}
                      data-testid={`artifact-tab-audio-${tab.source.tabId}`}
                      aria-label={tab.isMuted ? (zh ? "取消静音" : "Unmute tab") : zh ? "静音此标签" : "Mute tab"}
                      title={tab.isMuted ? (zh ? "取消静音" : "Unmute tab") : zh ? "静音此标签" : "Mute tab"}
                      onClick={e => {
                        e.stopPropagation();
                        onBrowserTabAction?.(tab, "toggle_mute");
                      }}
                    >
                      {tab.isMuted ? <VolumeX size={12} strokeWidth={2} /> : <Volume2 size={12} strokeWidth={2} />}
                    </button>
                  )}

                  <button
                    type="button"
                    className="artifact-tab-close"
                    aria-label={zh ? `关闭 ${tab.title}` : `Close ${tab.title}`}
                    onClick={e => {
                      e.stopPropagation();
                      closeTab(tab.key);
                    }}
                  >
                    <X size={12} strokeWidth={2} />
                  </button>
                </div>
              );
            })}
          </div>

          <div className="artifact-tabstrip-controls">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="sr-only"
              data-testid="artifact-local-file-input"
              onChange={e => {
                if (e.target.files && e.target.files.length > 0) {
                  openLocalFiles(e.target.files);
                  e.target.value = "";
                }
              }}
            />

            {overflowTabs.length > 0 && (
              <button
                type="button"
                className="artifact-tabstrip-btn artifact-tabstrip-more"
                data-testid="artifact-overflow-tabs-btn"
                onClick={openOverflowMenu}
                aria-label={zh ? `更多标签 (${overflowTabs.length})` : `More tabs (${overflowTabs.length})`}
                aria-expanded={Boolean(overflowMenuPos)}
                title={zh ? "更多标签" : "More tabs"}
              >
                <ChevronDown size={13} strokeWidth={2.1} />
                <span>{overflowTabs.length}</span>
              </button>
            )}

            {desktop ? (
              <button
                type="button"
                className={`artifact-tabstrip-btn${showingLauncherView ? " is-active" : ""}`}
                data-testid="artifact-open-launcher-btn"
                onClick={openLauncher}
                data-tooltip={zh ? `打开面板 (${isMac ? "⌘T" : "Ctrl+T"})` : `Open panel (${isMac ? "⌘T" : "Ctrl+T"})`}
                aria-label={zh ? "打开面板" : "Open panel"}
              >
                <Plus size={14} strokeWidth={2.1} />
              </button>
            ) : (
              <button
                type="button"
                className="artifact-tabstrip-btn"
                data-testid="artifact-open-local-file-btn"
                onClick={() => fileInputRef.current?.click()}
                data-tooltip={zh ? "打开本机文件预览" : "Open local file"}
                aria-label={zh ? "打开本机文件" : "Open local file"}
              >
                <FolderUp size={14} strokeWidth={1.9} />
              </button>
            )}

            {!asDrawer && (
              <button
                type="button"
                className="artifact-tabstrip-btn"
                data-testid="artifact-expand-btn"
                onClick={toggleExpanded}
                data-tooltip={isExpanded ? (zh ? "恢复左右分栏" : "Restore split view") : zh ? "全宽展开" : "Expand panel"}
                aria-label={isExpanded ? (zh ? "恢复左右分栏" : "Restore split view") : zh ? "全宽展开" : "Expand panel"}
                aria-pressed={isExpanded}
              >
                {isExpanded ? <Minimize2 size={14} strokeWidth={1.9} /> : <Maximize2 size={14} strokeWidth={1.9} />}
              </button>
            )}

            <button
              type="button"
              className="artifact-tabstrip-btn"
              data-testid="artifact-close-panel-btn"
              onClick={closePanel}
              data-tooltip={zh ? `收起面板 (${isMac ? "⌘\\" : "Ctrl+\\"})` : `Close panel (${isMac ? "⌘\\" : "Ctrl+\\"})`}
              aria-label={zh ? "关闭面板" : "Close panel"}
            >
              <X size={15} strokeWidth={2} />
            </button>
          </div>
        </div>
      )}

      {showingLauncherView ? (
        <SidebarLauncher
          workCandidates={workCandidates}
          onOpenBrowser={() => openBrowserTab(null)}
          onOpenTerminal={() => openTerminalTab()}
          onOpenFiles={() => setView("files")}
          onOpenWork={candidate =>
            openAgentWork({
              agentId: candidate.agentId,
              agentName: candidate.agentName,
              canManage: candidate.canManage,
            })
          }
        />
      ) : showingFilesView ? (
        <div className="artifact-inventory" data-testid="artifact-files-inventory">
          <div className="artifact-inventory-head">
            {!isMobile && (
              <div className="artifact-inventory-title-row">
                <h2 className="artifact-inventory-title">{zh ? "本会话文件" : "Files in this chat"}</h2>
                <button
                  type="button"
                  className="artifact-action-btn"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <FolderUp size={14} strokeWidth={1.85} />
                  <span>{zh ? "打开本地文件" : "Open local file"}</span>
                </button>
              </div>
            )}
            {inventory.length > 0 && (
              <div className="artifact-inventory-search">
                <Search size={13} aria-hidden="true" />
                <input
                  type="search"
                  value={inventoryQuery}
                  onChange={e => setInventoryQuery(e.target.value)}
                  placeholder={zh ? "按文件名筛选…" : "Filter files…"}
                  aria-label={zh ? "按文件名筛选" : "Filter files"}
                />
              </div>
            )}
          </div>

          {filteredInventory.length === 0 ? (
            <div className="artifact-inventory-empty">
              <Files size={28} strokeWidth={1.5} className="artifact-inventory-empty-icon" />
              <p className="artifact-inventory-empty-title">
                {inventory.length === 0
                  ? zh
                    ? "当前会话还没有文件"
                    : "No files in this conversation yet"
                  : zh
                    ? "没有匹配的文件"
                    : "No matching files"}
              </p>
              <p className="artifact-inventory-empty-sub">
                {inventory.length === 0
                  ? isMobile
                    ? zh
                      ? "聊天中的附件、图片与文档都会汇总在这里。"
                      : "Attachments, images, and documents shared in this chat appear here."
                    : zh
                      ? "聊天中的附件、图片、代码块或本机工作区文件都会汇总在这里，你也可以直接打开本地文件边看边聊。"
                      : "Attachments, images, code blocks, and local workspace files appear here. You can also open a local file directly."
                  : zh
                    ? "试试更换筛选关键词。"
                    : "Try a different filter term."}
              </p>
              {inventory.length === 0 && !isMobile && (
                <button
                  type="button"
                  className="chat-file-preview-btn chat-file-preview-btn--primary"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <FolderUp size={15} strokeWidth={1.85} />
                  <span>{zh ? "打开本地文件" : "Open local file"}</span>
                </button>
              )}
            </div>
          ) : (
            <ul className="artifact-inventory-list">
              {filteredInventory.map(item => {
                const isActive = !isMobile && activeTab?.key === item.key && view === "artifact";
                return (
                  <li key={item.key}>
                    <button
                      type="button"
                      className={`artifact-inventory-item${isActive ? " is-active" : ""}`}
                      onClick={() => {
                        if (isMobile) setOpenedFromFiles(true);
                        openArtifact(item.source);
                      }}
                    >
                      <FileTypeBadge
                        fileName={item.title}
                        contentType={item.source.kind === "im_attachment" ? item.source.contentType : null}
                      />
                      <span className="artifact-inventory-item-meta">
                        <span className="artifact-inventory-item-title">{item.title}</span>
                        <span className="artifact-inventory-item-sub">
                          {item.source.kind === "desktop_workspace"
                            ? zh
                              ? `本机工作区 · ${item.subtitle ?? item.title}`
                              : `Local workspace · ${item.subtitle ?? item.title}`
                            : item.artifactKind === "unsupported"
                              ? (() => {
                                  const ext = item.title.includes(".") ? item.title.split(".").pop()?.toUpperCase() : "";
                                  return ext && ext.length <= 6 ? ext : zh ? "文件" : "FILE";
                                })()
                              : item.artifactKind.toUpperCase()}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : !activeTab ? null : activeTab.source.kind === "browser" ? (
        renderBrowserView ? (
          renderBrowserView(activeTab, { onResizeDragState: onResizeDragChange })
        ) : (
          <div className="sidebar-slot-placeholder" data-testid="sidebar-browser-slot">
            <Globe size={24} strokeWidth={1.6} />
            <p>{activeTab.source.url ?? (zh ? "浏览器标签已就绪" : "Browser tab ready")}</p>
          </div>
        )
      ) : activeTab.source.kind === "terminal" ? (
        renderTerminalView ? (
          renderTerminalView(activeTab)
        ) : (
          <div className="sidebar-slot-placeholder" data-testid="sidebar-terminal-slot">
            <Terminal size={24} strokeWidth={1.6} />
            <p>{activeTab.title}</p>
          </div>
        )
      ) : activeTab.source.kind === "agent_work" ? (
        <SidebarAgentWorkView
          key={activeTab.key}
          source={activeTab.source}
          isDrawer={asDrawer}
          activeConversation={activeConversation}
          onNavigateConversation={onNavigateConversation}
          onNavigateFullWork={asDrawer ? closePanel : undefined}
        />
      ) : (
        <ArtifactContentView
          key={activeTab.key}
          tab={activeTab}
          isDrawer={asDrawer}
          isMobile={isMobile}
          canWrite={canWrite}
          composerTarget={composerTarget}
          onQuoteToChat={quoteToChat}
          onAttachFileToChat={attachFileToChat}
          onInAppNavigate={asDrawer ? closePanel : undefined}
        />
      )}

      {overflowMenuPos &&
        overflowTabs.length > 0 &&
        createPortal(
          <div
            className="artifact-tab-menu"
            role="menu"
            data-testid="artifact-overflow-tabs-menu"
            style={{ left: `${overflowMenuPos.x}px`, top: `${overflowMenuPos.y}px` }}
          >
            {overflowTabs.map(tab => (
              <button
                key={tab.key}
                type="button"
                role="menuitem"
                className="artifact-tab-menu-item"
                onClick={() => {
                  setOverflowMenuPos(null);
                  selectTab(tab.key);
                }}
              >
                <span className="artifact-tab-menu-label">
                  <TabIcon tab={tab} showSpinner={Boolean(tab.isLoading && spinnerReadyKeys[tab.key])} />
                  <span>{tab.title}</span>
                </span>
                {tab.source.kind === "browser" && tab.isAudible && (
                  <span className="artifact-tab-menu-meta" aria-hidden="true">
                    {tab.isMuted ? <VolumeX size={12} /> : <Volume2 size={12} />}
                  </span>
                )}
              </button>
            ))}
          </div>,
          document.body,
        )}

      {tabContextMenu &&
        createPortal(
          <div
            className="artifact-tab-menu"
            role="menu"
            data-testid="artifact-tab-context-menu"
            style={{ left: `${tabContextMenu.x}px`, top: `${tabContextMenu.y}px` }}
          >
            {tabContextMenu.tab.source.kind === "browser" && tabContextMenu.tab.source.url && (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className="artifact-tab-menu-item"
                  onClick={() => {
                    const t = tabContextMenu.tab;
                    setTabContextMenu(null);
                    onBrowserTabAction?.(t, "reload");
                  }}
                >
                  <span className="artifact-tab-menu-label">
                    <RefreshCw size={12} />
                    <span>{zh ? "刷新" : "Reload"}</span>
                  </span>
                  <span className="artifact-tab-menu-meta">{isMac ? "⌘R" : "Ctrl+R"}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="artifact-tab-menu-item"
                  onClick={() => {
                    const url = tabContextMenu.tab.source.kind === "browser" ? tabContextMenu.tab.source.url : null;
                    setTabContextMenu(null);
                    if (url) void copyText(url);
                  }}
                >
                  <span className="artifact-tab-menu-label">
                    <Copy size={12} />
                    <span>{zh ? "复制链接" : "Copy link"}</span>
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="artifact-tab-menu-item"
                  onClick={() => {
                    const url = tabContextMenu.tab.source.kind === "browser" ? tabContextMenu.tab.source.url : null;
                    setTabContextMenu(null);
                    if (url) void openDesktopExternal(url).catch(() => {});
                  }}
                >
                  <span className="artifact-tab-menu-label">
                    <ExternalLink size={12} />
                    <span>{zh ? "在系统浏览器打开" : "Open in system browser"}</span>
                  </span>
                </button>
                <div className="artifact-tab-menu-sep" role="separator" />
              </>
            )}

            <button
              type="button"
              role="menuitem"
              className="artifact-tab-menu-item"
              data-testid="artifact-tab-menu-close"
              onClick={() => {
                const key = tabContextMenu.tab.key;
                setTabContextMenu(null);
                closeTab(key);
              }}
            >
              <span className="artifact-tab-menu-label">{zh ? "关闭标签" : "Close tab"}</span>
              <span className="artifact-tab-menu-meta">{isMac ? "⌘W" : "Ctrl+W"}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="artifact-tab-menu-item"
              data-testid="artifact-tab-menu-close-others"
              disabled={tabs.length <= 1}
              onClick={() => {
                const key = tabContextMenu.tab.key;
                setTabContextMenu(null);
                closeOtherTabs(key);
              }}
            >
              <span className="artifact-tab-menu-label">{zh ? "关闭其他标签" : "Close other tabs"}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="artifact-tab-menu-item"
              data-testid="artifact-tab-menu-close-right"
              disabled={tabs.findIndex(t => t.key === tabContextMenu.tab.key) === tabs.length - 1}
              onClick={() => {
                const key = tabContextMenu.tab.key;
                setTabContextMenu(null);
                closeRightTabs(key);
              }}
            >
              <span className="artifact-tab-menu-label">{zh ? "关闭右侧标签" : "Close tabs to the right"}</span>
            </button>
          </div>,
          document.body,
        )}

      <ArtifactHoverTooltip containerRef={panelRef} disabled={isMobile} />
    </aside>
  );

  if (asDrawer) {
    return (
      <div className="artifact-drawer-backdrop" data-testid="artifact-drawer-backdrop" onClick={closePanel}>
        <div className="artifact-drawer-shell" onClick={e => e.stopPropagation()}>
          {panelBody}
        </div>
      </div>
    );
  }

  return panelBody;
}
