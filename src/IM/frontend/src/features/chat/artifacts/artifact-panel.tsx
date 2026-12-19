import {
  Activity,
  ArrowLeft,
  Files,
  FolderUp,
  Maximize2,
  Minimize2,
  Search,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "../../../i18n";
import { FileTypeBadge } from "../attachments/attachment-chip";
import { ArtifactContentView } from "./artifact-content-view";
import { ArtifactHoverTooltip } from "./artifact-hover-tooltip";
import { useArtifactWorkspace } from "./artifact-context";
import { SidebarAgentWorkView } from "./sidebar-agent-work-view";
import "./artifact-panel.css";

const MIN_CHAT_WIDTH = 360;
const MIN_ARTIFACT_WIDTH = 340;

export interface ArtifactPanelProps {
  /** Render as a right-side overlay drawer (narrow viewports < 1024px). */
  asDrawer: boolean;
  /** Lightweight single-file full-screen sheet on mobile viewports (< 768px). */
  isMobile?: boolean;
  /** Available width of the chat + artifact split row (used to clamp inline width safely). */
  availableRowWidth: number;
}

/** Resizable side-by-side Artifact Workspace panel (or responsive drawer / mobile sheet). */
export function ArtifactPanel({ asDrawer, isMobile = false, availableRowWidth }: ArtifactPanelProps) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const {
    isOpen,
    isExpanded,
    view,
    panelWidth,
    tabs,
    activeTab,
    inventory,
    canWrite,
    composerTarget,
    openArtifact,
    openLocalFiles,
    closePanel,
    toggleExpanded,
    selectTab,
    closeTab,
    setPanelWidth,
    setView,
    quoteToChat,
    attachFileToChat,
  } = useArtifactWorkspace();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const tabsScrollRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [inventoryQuery, setInventoryQuery] = useState("");
  const [openedFromFiles, setOpenedFromFiles] = useState(false);
  const dragOriginRef = useRef<{ startX: number; startWidth: number } | null>(null);

  // Reset mobile back-to-inventory state when the sheet closes or switches directly to a new message artifact.
  useEffect(() => {
    if (!isOpen) setOpenedFromFiles(false);
  }, [isOpen]);

  // Keep the active tab scrolled into view when opening, switching, or resizing the panel/viewport.
  useEffect(() => {
    if (!isOpen || view !== "artifact" || !activeTab) return;
    const container = tabsScrollRef.current;
    if (!container) return;
    const scrollActiveIntoView = () => {
      const activeEl = container.querySelector<HTMLElement>(".artifact-tab.is-active");
      if (activeEl && typeof activeEl.scrollIntoView === "function") {
        activeEl.scrollIntoView({ inline: "nearest", block: "nearest" });
      }
    };
    scrollActiveIntoView();
    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(scrollActiveIntoView);
      observer.observe(container);
      return () => observer.disconnect();
    }
  }, [isOpen, view, activeTab?.key, asDrawer, isExpanded, availableRowWidth, panelWidth]);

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

  const effectiveInlineWidth = Math.min(Math.max(panelWidth, MIN_ARTIFACT_WIDTH), maxInlineWidth);

  const handleResizePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (asDrawer || isExpanded) return;
      event.preventDefault();
      dragOriginRef.current = { startX: event.clientX, startWidth: effectiveInlineWidth };
      setDragging(true);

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
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [asDrawer, isExpanded, effectiveInlineWidth, maxInlineWidth, setPanelWidth],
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
    dragging ? "artifact-panel--dragging" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const inlineStyle = !asDrawer && !isExpanded ? { width: `${effectiveInlineWidth}px` } : undefined;
  const showingFilesView = view === "files" || !activeTab;

  const handleMobileBack = () => {
    if (!showingFilesView && openedFromFiles) {
      setOpenedFromFiles(false);
      setView("files");
      return;
    }
    setOpenedFromFiles(false);
    closePanel();
  };

  const panelBody = (
    <aside
      ref={panelRef}
      className={panelClassName}
      style={inlineStyle}
      aria-label={zh ? "文件与产物工作台" : "Artifacts workspace"}
      data-testid="artifact-panel"
      data-mode={isMobile ? "mobile" : asDrawer ? "drawer" : isExpanded ? "expanded" : "inline"}
    >
      {!asDrawer && !isExpanded && (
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

          <div ref={tabsScrollRef} className="artifact-tabs-scroll" role="tablist" aria-label={zh ? "已打开的文件" : "Open artifacts"}>
            {tabs.map(tab => {
              const selected = view === "artifact" && activeTab?.key === tab.key;
              return (
                <div
                  key={tab.key}
                  className={`artifact-tab${selected ? " is-active" : ""}`}
                  data-testid={`artifact-tab-${tab.key}`}
                  onAuxClick={e => {
                    if (e.button === 1) {
                      e.preventDefault();
                      closeTab(tab.key);
                    }
                  }}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    className="artifact-tab-select"
                    title={tab.source.kind === "agent_work" ? `${zh ? "工作记录" : "Work"} · ${tab.title}` : tab.title}
                    onClick={() => selectTab(tab.key)}
                  >
                    {tab.source.kind === "agent_work" && (
                      <span className="artifact-tab-work-icon" aria-hidden="true">
                        <Activity size={11} strokeWidth={2.2} />
                      </span>
                    )}
                    <span className="artifact-tab-label">{tab.title}</span>
                  </button>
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
              data-tooltip={zh ? "关闭预览面板" : "Close panel"}
              aria-label={zh ? "关闭面板" : "Close panel"}
            >
              <X size={15} strokeWidth={2} />
            </button>
          </div>
        </div>
      )}

      {showingFilesView ? (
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
      ) : activeTab.source.kind === "agent_work" ? (
        <SidebarAgentWorkView
          key={activeTab.key}
          source={activeTab.source}
          isDrawer={asDrawer}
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
