import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  actOnDesktopSidebarBrowser,
  deleteDesktopSidebarRecent,
  getDesktopSidebarState,
  getDesktopSidebarTerminalStatus,
  type DesktopSidebarRecentEntry,
} from "../../../desktop/desktop-api";
import { isDesktopClient } from "../../../desktop/desktop-context";
import { setCachedDesktopSidebarPreferences } from "../../../desktop/desktop-link-router";
import {
  DesktopSidebarEventsClient,
  type DesktopSidebarEvent,
  type DesktopSidebarShortcutAction,
} from "../../../desktop/desktop-sidebar-stream";
import { useTranslation } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import { useArtifactWorkspace } from "./artifact-context";
import { hasBlockingOverlayOpen, useOptionalWorkspaceLayout } from "../use-workspace-layout";
import { GLOBAL_CHAT_SEARCH_EVENT } from "../components/conversation-sidebar";
import { ArtifactPanel, type ArtifactPanelProps } from "./artifact-panel";
import type { ArtifactTab } from "./artifact-types";
import {
  SidebarBrowserView,
  type SidebarBrowserDownloadState,
  type SidebarBrowserFindState,
  type SidebarBrowserNotice,
} from "./sidebar-browser-view";
import { SidebarTerminalView } from "./sidebar-terminal-view";

const ZOOM_STEPS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];

function stepZoom(current: number, direction: "in" | "out" | "reset"): number {
  if (direction === "reset") return 100;
  if (direction === "in") {
    return ZOOM_STEPS.find(v => v > current) ?? 200;
  }
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i -= 1) {
    if (ZOOM_STEPS[i]! < current) return ZOOM_STEPS[i]!;
  }
  return 50;
}

function describePermission(permission: string, zh: boolean): string {
  switch (permission) {
    case "camera":
      return zh ? "摄像头" : "camera";
    case "microphone":
      return zh ? "麦克风" : "microphone";
    case "camera_and_microphone":
      return zh ? "摄像头与麦克风" : "camera and microphone";
    case "geolocation":
      return zh ? "位置信息" : "location";
    case "notifications":
      return zh ? "桌面通知" : "notifications";
    case "display_capture":
      return zh ? "屏幕共享" : "screen sharing";
    default:
      return zh ? "敏感设备" : "device";
  }
}

function isEditableDomTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function focusGlobalChatSearch(): void {
  const input = document.querySelector<HTMLInputElement>(
    'input.chat-sidebar-search, .chat-sidebar-search input, input[data-testid="chat-sidebar-search-input"]',
  );
  if (input) {
    input.focus();
    input.select();
  }
}

export type DesktopSidebarHostPanelProps = Omit<
  ArtifactPanelProps,
  "renderBrowserView" | "renderTerminalView" | "onResizeDragChange" | "onBrowserTabAction"
>;

interface PendingTerminalClosePrompt {
  tabTitle: string;
  processName: string | null;
  resolve(confirmed: boolean): void;
}

/**
 * Desktop-aware wrapper around `ArtifactPanel` that connects the loopback sidebar events WebSocket,
 * hydrates persisted lazy-restore tabs & recent URLs, handles keyboard shortcuts across main-ui and
 * child WebViews, and mounts `SidebarBrowserView` + `SidebarTerminalView`. On Web/Mobile it transparently delegates to `ArtifactPanel`.
 */
export function DesktopSidebarHostPanel(panelProps: DesktopSidebarHostPanelProps) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const desktop = isDesktopClient();
  const userId = useAuthStore(s => (s.accessToken ? s.user?.id : undefined));

  const {
    conversationId,
    isOpen,
    view,
    tabs,
    activeTab,
    openBrowserTab,
    openLauncher,
    togglePanel,
    selectAdjacentTab,
    selectTabByIndex,
    closeTab,
    reopenLastClosedTab,
    updateTab,
    updateBrowserTabById,
    setTabAudioState,
    hydratePersistedBrowserTabs,
    registerTabCloseInterceptor,
  } = useArtifactWorkspace();

  const [recentUrls, setRecentUrls] = useState<DesktopSidebarRecentEntry[]>([]);
  const [noticesByTab, setNoticesByTab] = useState<Record<string, SidebarBrowserNotice>>({});
  const [downloadsByTab, setDownloadsByTab] = useState<Record<string, SidebarBrowserDownloadState>>({});
  const [findByTab, setFindByTab] = useState<Record<string, SidebarBrowserFindState>>({});
  const [resizeDragging, setResizeDragging] = useState(false);
  const workspaceLayout = useOptionalWorkspaceLayout();
  const workspaceLayoutRef = useRef(workspaceLayout);
  workspaceLayoutRef.current = workspaceLayout;
  const effectiveResizeDragging = resizeDragging || Boolean(workspaceLayout?.isDraggingResize);
  const [focusAddressNonce, setFocusAddressNonce] = useState(0);
  const [toggleFindNonce, setToggleFindNonce] = useState(0);
  const [reloadNonceByTab, setReloadNonceByTab] = useState<Record<string, number>>({});
  const [terminalFindNonce, setTerminalFindNonce] = useState(0);
  const [pendingTerminalClose, setPendingTerminalClose] = useState<PendingTerminalClosePrompt | null>(null);

  const [eventsClient, setEventsClient] = useState<DesktopSidebarEventsClient | null>(null);
  const sidebarHasDomFocusRef = useRef(false);
  const stateRef = useRef({
    conversationId,
    isOpen,
    view,
    tabs,
    activeTab,
    zh,
  });
  stateRef.current = { conversationId, isOpen, view, tabs, activeTab, zh };

  // Refresh recent list from host whenever a page finishes loading (respects backend privacy filter).
  const refreshRecentUrls = useCallback(() => {
    if (!desktop) return;
    void getDesktopSidebarState()
      .then(data => {
        setCachedDesktopSidebarPreferences(data.preferences);
        setRecentUrls(data.recent_urls);
      })
      .catch(() => {});
  }, [desktop]);

  // Active-child close guard for local terminal tabs (idle/exited tabs close immediately).
  useEffect(() => {
    if (!desktop) return;
    return registerTabCloseInterceptor(async tab => {
      if (tab.source.kind === "browser") { eventsClient?.clearCachedBounds(tab.source.tabId); return true; }
      if (tab.source.kind !== "terminal") return true;
      let sessionId = tab.source.sessionId;
      if (!sessionId) {
        try {
          const runtime = await import("./sidebar-terminal-runtime");
          sessionId = runtime.getPooledTerminalMeta(tab.source.tabId)?.sessionId ?? null;
        } catch {
          sessionId = null;
        }
      }
      if (!sessionId) return true;
      try {
        const status = await getDesktopSidebarTerminalStatus(sessionId);
        if (!status.running || !status.has_active_child) {
          return true;
        }
        return await new Promise<boolean>(resolve => {
          setPendingTerminalClose({
            tabTitle: tab.title,
            processName: status.active_process_name,
            resolve,
          });
        });
      } catch {
        return true;
      }
    });
  }, [desktop, eventsClient, registerTabCloseInterceptor]);

  // Initial Desktop sidebar bootstrap per signed-in user session.
  useEffect(() => {
    if (!desktop || !userId) {
      setRecentUrls([]);
      setNoticesByTab({});
      setDownloadsByTab({});
      setFindByTab({});
      void import("./sidebar-terminal-runtime").then(m => m.disposeAllPooledTerminals()).catch(() => {});
      return;
    }
    let cancelled = false;
    void getDesktopSidebarState()
      .then(data => {
        if (cancelled) return;
        setCachedDesktopSidebarPreferences(data.preferences);
        setRecentUrls(data.recent_urls);
        hydratePersistedBrowserTabs(data.conversations);
        for (const item of data.active_audio) {
          setTabAudioState(item.tab_id, { isAudible: item.is_playing, isMuted: item.is_muted });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [desktop, hydratePersistedBrowserTabs, setTabAudioState, userId]);

  const dispatchShortcutAction = useCallback(
    (action: DesktopSidebarShortcutAction, index?: number) => {
      const cur = stateRef.current;
      const curActive = cur.view === "artifact" ? cur.activeTab : null;
      const browserTab = curActive?.source.kind === "browser" ? curActive : null;
      const terminalTab = curActive?.source.kind === "terminal" ? curActive : null;

      switch (action) {
        case "toggle_sidebar":
          togglePanel();
          return;
        case "global_search": {
          const handled = !window.dispatchEvent(new CustomEvent(GLOBAL_CHAT_SEARCH_EVENT, { cancelable: true }));
          if (!handled && !hasBlockingOverlayOpen()) focusGlobalChatSearch();
          return;
        }
        case "toggle_conversation_list":
          if (!hasBlockingOverlayOpen() && workspaceLayoutRef.current?.isDesktopFourPane) workspaceLayoutRef.current.toggleList();
          return;
        case "toggle_thread_focus":
          if (!hasBlockingOverlayOpen()) workspaceLayoutRef.current?.toggleThreadFocus();
          return;
        case "open_launcher":
          openLauncher();
          return;
        case "reopen_closed_tab":
          reopenLastClosedTab();
          return;
        case "next_tab":
          selectAdjacentTab(1);
          return;
        case "prev_tab":
          selectAdjacentTab(-1);
          return;
        case "select_tab_index":
          if (typeof index === "number") selectTabByIndex(index);
          return;
        case "close_tab":
          if (curActive) closeTab(curActive.key);
          return;
        case "focus_address":
          if (browserTab) setFocusAddressNonce(n => n + 1);
          return;
        case "find":
          if (browserTab) setToggleFindNonce(n => n + 1);
          else if (terminalTab) setTerminalFindNonce(n => n + 1);
          return;
        case "reload":
          if (browserTab && browserTab.source.kind === "browser") {
            const bid = browserTab.source.tabId;
            setReloadNonceByTab(prev => ({ ...prev, [bid]: (prev[bid] ?? 0) + 1 }));
          }
          return;
        case "back":
          if (browserTab && browserTab.source.kind === "browser") {
            void actOnDesktopSidebarBrowser({ tab_id: browserTab.source.tabId, action: "back" }).catch(() => {});
          }
          return;
        case "forward":
          if (browserTab && browserTab.source.kind === "browser") {
            void actOnDesktopSidebarBrowser({ tab_id: browserTab.source.tabId, action: "forward" }).catch(() => {});
          }
          return;
        case "zoom_in":
        case "zoom_out":
        case "zoom_reset":
          if (browserTab && browserTab.source.kind === "browser") {
            const tabId = browserTab.source.tabId;
            const dir = action === "zoom_in" ? "in" : action === "zoom_out" ? "out" : "reset";
            const nextZoom = stepZoom(browserTab.source.zoomPercent ?? 100, dir);
            updateBrowserTabById(tabId, prev =>
              prev.source.kind === "browser" ? { ...prev, source: { ...prev.source, zoomPercent: nextZoom } } : prev,
            );
            void actOnDesktopSidebarBrowser({ tab_id: tabId, action: "set_zoom", zoom_percent: nextZoom }).catch(
              () => {},
            );
          }
          return;
      }
    },
    [
      closeTab,
      openLauncher,
      reopenLastClosedTab,
      selectAdjacentTab,
      selectTabByIndex,
      togglePanel,
      updateBrowserTabById,
    ],
  );

  // Connect loopback `/desktop/ws/sidebar-events` stream for live native WebView events.
  useEffect(() => {
    if (!desktop || !userId) return;

    const handleEvent = (event: DesktopSidebarEvent) => {
      const zhNow = stateRef.current.zh;
      switch (event.type) {
        case "nav_state":
          updateBrowserTabById(event.tab_id, prev => {
            if (prev.source.kind !== "browser") return prev;
            // Ignore passive metadata updates (title/history/favicon with no is_loading lifecycle change)
            // while the tab is displaying an error card, so WebView2 error pages cannot clobber the error UI.
            if (prev.source.runtimeState === "error" && (event.is_loading === undefined || event.is_loading === null)) {
              return prev;
            }
            const nextUrl = event.url ?? prev.source.url;
            const nextTitle = event.title?.trim() || prev.title;
            return {
              ...prev,
              title: nextTitle,
              faviconUrl: event.favicon_url !== undefined ? event.favicon_url : prev.faviconUrl,
              isLoading: event.is_loading !== undefined && event.is_loading !== null ? event.is_loading : prev.isLoading,
              source: {
                ...prev.source,
                url: nextUrl,
                title: nextTitle,
                faviconUrl: event.favicon_url !== undefined ? event.favicon_url : prev.source.faviconUrl,
                canGoBack: event.can_go_back ?? prev.source.canGoBack,
                canGoForward: event.can_go_forward ?? prev.source.canGoForward,
                runtimeState: "live",
              },
            };
          });
          if (event.is_loading === false) {
            refreshRecentUrls();
          }
          return;

        case "audio_state_changed":
          setTabAudioState(event.tab_id, {
            isAudible: event.is_playing,
            isMuted: event.is_muted,
          });
          return;

        case "find_result":
          setFindByTab(prev => ({
            ...prev,
            [event.tab_id]: { active: event.active, total: event.total },
          }));
          return;

        case "download_updated":
          setDownloadsByTab(prev => ({
            ...prev,
            [event.tab_id]: {
              downloadId: event.download_id,
              fileName: event.file_name,
              status: event.status,
              receivedBytes: event.received_bytes,
              totalBytes: event.total_bytes ?? null,
              error: event.error,
            },
          }));
          return;

        case "permission_denied":
          setNoticesByTab(prev => ({
            ...prev,
            [event.tab_id]: {
              id: `perm-${Date.now()}`,
              kind: "permission",
              message: zhNow
                ? `已默认拒绝网页访问${describePermission(event.permission, true)}权限；如需使用请改在系统浏览器打开。`
                : `Denied ${describePermission(event.permission, false)} permission by default. Open in your system browser if needed.`,
            },
          }));
          return;

        case "external_scheme_requested":
          setNoticesByTab(prev => ({
            ...prev,
            [event.tab_id]: {
              id: `scheme-${Date.now()}`,
              kind: "external_scheme",
              scheme: event.scheme,
              url: event.url,
              message: zhNow
                ? `此网页请求打开外部应用（${event.scheme}:）`
                : `This page requested to open an external application (${event.scheme}:)`,
            },
          }));
          return;

        case "navigation_blocked":
          setNoticesByTab(prev => ({
            ...prev,
            [event.tab_id]: {
              id: `blocked-${Date.now()}`,
              kind: "blocked",
              url: event.url,
              message:
                event.reason === "internal_host_port"
                  ? zhNow
                    ? "无法在侧边栏浏览客户端受保护的内部本地端口。"
                    : "Internal protected Desktop host ports cannot be browsed in the sidebar."
                  : zhNow
                    ? "出于安全限制，已阻止打开该协议地址。"
                    : "Navigation to this protocol was blocked for security.",
            },
          }));
          return;

        case "navigation_failed":
          updateBrowserTabById(event.tab_id, prev => {
            if (prev.source.kind !== "browser") return prev;
            const resolvedUrl = event.url || prev.source.url || "";
            const isLoopback =
              Boolean(event.is_loopback) ||
              /^https?:\/\/(localhost|127\.\d+\.\d+\.\d+|\[::1\])(?::|\/|$)/i.test(resolvedUrl);
            return {
              ...prev,
              isLoading: false,
              source: {
                ...prev.source,
                url: event.url || prev.source.url,
                runtimeState: "error",
                errorMessage: event.message || (zhNow ? "页面加载失败" : "Failed to load page"),
                isLoopbackError: isLoopback,
              },
            };
          });
          return;

        case "new_tab_requested":
          openBrowserTab(event.url);
          return;

        case "crashed":
          updateBrowserTabById(event.tab_id, prev => {
            if (prev.source.kind !== "browser") return prev;
            return {
              ...prev,
              isLoading: false,
              isAudible: false,
              source: {
                ...prev.source,
                runtimeState: "crashed",
              },
            };
          });
          return;

        case "shortcut":
          dispatchShortcutAction(event.action, event.index);
          return;

        case "pointer_down":
          // Dismiss any open main-ui popovers / context menus when user clicks inside a native child WebView.
          document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
          return;
      }
    };

    const client = new DesktopSidebarEventsClient({
      onEvent: handleEvent,
      onRevoked: () => {
        setNoticesByTab({});
        setDownloadsByTab({});
        setFindByTab({});
        void import("./sidebar-terminal-runtime").then(m => m.disposeAllPooledTerminals()).catch(() => {});
      },
    });
    setEventsClient(client);
    client.start();
    return () => {
      client.stop();
      setEventsClient(null);
    };
  }, [desktop, dispatchShortcutAction, openBrowserTab, refreshRecentUrls, setTabAudioState, updateBrowserTabById, userId]);

  // Global & sidebar-focused DOM keyboard shortcuts inside main-ui.
  useEffect(() => {
    if (!desktop) return;
    const isMac = /mac/i.test(navigator.platform || navigator.userAgent);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      const lower = event.key.toLowerCase();

      // 1. Toggle right sidebar: Cmd+\ (macOS) / Ctrl+\ (Windows) — works anywhere.
      if (mod && !event.altKey && !event.shiftKey && event.key === "\\") {
        event.preventDefault();
        togglePanel();
        return;
      }

      // 2. Undo close tab: Cmd+Shift+T / Ctrl+Shift+T — works anywhere when not editing input.
      if (mod && event.shiftKey && !event.altKey && lower === "t" && !isEditableDomTarget(event.target)) {
        if (reopenLastClosedTab()) {
          event.preventDefault();
        }
        return;
      }

      // 3. Cycle sidebar tabs: Ctrl+Tab / Ctrl+Shift+Tab when panel is open with 2+ tabs.
      if (event.ctrlKey && !event.metaKey && !event.altKey && event.key === "Tab") {
        if (stateRef.current.isOpen && stateRef.current.tabs.length > 1) {
          event.preventDefault();
          selectAdjacentTab(event.shiftKey ? -1 : 1);
        }
        return;
      }

      // Remaining shortcuts apply ONLY when the sidebar panel is open and holds focus.
      if (!stateRef.current.isOpen || !sidebarHasDomFocusRef.current) return;

      if (mod && !event.altKey && !event.shiftKey && /^[1-9]$/.test(event.key)) {
        event.preventDefault();
        selectTabByIndex(Number.parseInt(event.key, 10) - 1);
        return;
      }
      if (mod && !event.altKey && !event.shiftKey && lower === "t") {
        event.preventDefault();
        openLauncher();
        return;
      }
      if (mod && !event.altKey && !event.shiftKey && lower === "f") {
        const curActive = stateRef.current.view === "artifact" ? stateRef.current.activeTab : null;
        if (curActive?.source.kind === "browser" || curActive?.source.kind === "terminal") {
          event.preventDefault();
          dispatchShortcutAction("find");
        }
        return;
      }
      if (mod && !event.altKey && !event.shiftKey && lower === "l") {
        const curActive = stateRef.current.view === "artifact" ? stateRef.current.activeTab : null;
        if (curActive?.source.kind === "browser") {
          event.preventDefault();
          dispatchShortcutAction("focus_address");
        }
        return;
      }
      if (mod && !event.altKey && !event.shiftKey && lower === "r") {
        const curActive = stateRef.current.view === "artifact" ? stateRef.current.activeTab : null;
        if (curActive?.source.kind === "browser") {
          event.preventDefault();
          dispatchShortcutAction("reload");
        }
        return;
      }
      if (mod && !event.altKey && !event.shiftKey && lower === "w") {
        const curActive = stateRef.current.view === "artifact" ? stateRef.current.activeTab : null;
        if (curActive) {
          event.preventDefault();
          closeTab(curActive.key);
        }
        return;
      }
      if (isMac && event.metaKey && !event.ctrlKey && !event.altKey && (event.key === "[" || event.key === "]")) {
        const curActive = stateRef.current.view === "artifact" ? stateRef.current.activeTab : null;
        if (curActive?.source.kind === "browser") {
          event.preventDefault();
          dispatchShortcutAction(event.key === "[" ? "back" : "forward");
        }
        return;
      }
      if (!isMac && event.altKey && !event.ctrlKey && !event.metaKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        const curActive = stateRef.current.view === "artifact" ? stateRef.current.activeTab : null;
        if (curActive?.source.kind === "browser") {
          event.preventDefault();
          dispatchShortcutAction(event.key === "ArrowLeft" ? "back" : "forward");
        }
        return;
      }
      if (mod && !event.altKey && (event.key === "=" || event.key === "+" || event.key === "-" || event.key === "0")) {
        const curActive = stateRef.current.view === "artifact" ? stateRef.current.activeTab : null;
        if (curActive?.source.kind === "browser") {
          event.preventDefault();
          dispatchShortcutAction(
            event.key === "0" ? "zoom_reset" : event.key === "-" ? "zoom_out" : "zoom_in",
          );
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeTab, desktop, dispatchShortcutAction, openLauncher, reopenLastClosedTab, selectAdjacentTab, selectTabByIndex, togglePanel]);

  const handleBrowserTabAction = useCallback(
    (tab: ArtifactTab, action: "reload" | "toggle_mute") => {
      if (tab.source.kind !== "browser") return;
      const tabId = tab.source.tabId;
      if (action === "reload") {
        if (tab.source.runtimeState === "lazy_restore" || tab.source.runtimeState === "crashed" || tab.source.runtimeState === "error") {
          setReloadNonceByTab(prev => ({ ...prev, [tabId]: (prev[tabId] ?? 0) + 1 }));
        } else {
          void actOnDesktopSidebarBrowser({ tab_id: tabId, action: "reload" }).catch(() => {});
        }
      } else if (action === "toggle_mute") {
        const nextMuted = !tab.isMuted;
        setTabAudioState(tabId, { isAudible: Boolean(tab.isAudible), isMuted: nextMuted });
        void actOnDesktopSidebarBrowser({ tab_id: tabId, action: "set_muted", muted: nextMuted }).catch(() => {});
      }
    },
    [setTabAudioState],
  );

  const handleEvictedTabs = useCallback(
    (tabIds: string[]) => {
      for (const evictedId of tabIds) {
        updateBrowserTabById(evictedId, prev => {
          if (prev.source.kind !== "browser") return prev;
          return {
            ...prev,
            isLoading: false,
            isAudible: false,
            source: {
              ...prev.source,
              runtimeState: "hibernated",
            },
          };
        });
      }
    },
    [updateBrowserTabById],
  );

  const handleDeleteRecent = useCallback((url: string) => {
    setRecentUrls(prev => prev.filter(r => r.url !== url));
    void deleteDesktopSidebarRecent(url).catch(() => {});
  }, []);

  const renderBrowserView = useCallback(
    (tab: ArtifactTab) => {
      if (tab.source.kind !== "browser") return null;
      const tabId = tab.source.tabId;
      return (
        <SidebarBrowserView
          key={tab.key}
          tab={tab}
          conversationId={conversationId ?? ""}
          eventsClient={eventsClient}
          recentUrls={recentUrls}
          notice={noticesByTab[tabId] ?? null}
          download={downloadsByTab[tabId] ?? null}
          findState={findByTab[tabId] ?? { active: 0, total: 0 }}
          resizeDragging={effectiveResizeDragging}
          focusAddressNonce={focusAddressNonce}
          toggleFindNonce={toggleFindNonce}
          reloadNonce={reloadNonceByTab[tabId] ?? 0}
          onUpdateTab={updater => updateBrowserTabById(tabId, updater)}
          onEvictedTabs={handleEvictedTabs}
          onDeleteRecent={handleDeleteRecent}
          onDismissNotice={() =>
            setNoticesByTab(prev => {
              const next = { ...prev };
              delete next[tabId];
              return next;
            })
          }
          onDismissDownload={() =>
            setDownloadsByTab(prev => {
              const next = { ...prev };
              delete next[tabId];
              return next;
            })
          }
          onToggleMute={() => handleBrowserTabAction(tab, "toggle_mute")}
        />
      );
    },
    [
      conversationId,
      downloadsByTab,
      eventsClient,
      findByTab,
      focusAddressNonce,
      handleBrowserTabAction,
      handleDeleteRecent,
      handleEvictedTabs,
      noticesByTab,
      recentUrls,
      reloadNonceByTab,
      effectiveResizeDragging,
      toggleFindNonce,
      updateBrowserTabById,
    ],
  );

  const renderTerminalSlot = useCallback(
    (tab: ArtifactTab) => {
      if (tab.source.kind !== "terminal") return null;
      return (
        <SidebarTerminalView
          key={tab.key}
          tab={tab}
          conversationId={conversationId ?? ""}
          findNonce={terminalFindNonce}
          onUpdateTab={updater => updateTab(tab.key, updater)}
          onCloseTab={() => closeTab(tab.key, { force: true })}
        />
      );
    },
    [closeTab, conversationId, terminalFindNonce, updateTab],
  );

  if (!desktop) {
    return <ArtifactPanel {...panelProps} />;
  }

  return (
    <div
      className="desktop-sidebar-focus-scope"
      style={{ display: "contents" }}
      onFocusCapture={() => {
        sidebarHasDomFocusRef.current = true;
        eventsClient?.sendSidebarFocus(true);
      }}
      onBlurCapture={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          sidebarHasDomFocusRef.current = false;
          eventsClient?.sendSidebarFocus(false);
        }
      }}
    >
      <ArtifactPanel
        {...panelProps}
        renderBrowserView={renderBrowserView}
        renderTerminalView={renderTerminalSlot}
        onResizeDragChange={setResizeDragging}
        onBrowserTabAction={handleBrowserTabAction}
      />
      {pendingTerminalClose &&
        createPortal(
          <div
            className="sidebar-terminal-confirm-backdrop"
            role="alertdialog"
            aria-modal="true"
            data-testid="sidebar-terminal-close-confirm-modal"
            data-sidebar-occluder="true"
            onClick={() => {
              pendingTerminalClose.resolve(false);
              setPendingTerminalClose(null);
            }}
          >
            <div className="sidebar-terminal-confirm-dialog" onClick={e => e.stopPropagation()}>
              <h4 className="sidebar-terminal-confirm-title">
                {zh ? "关闭运行中的终端？" : "Close running terminal?"}
              </h4>
              <p className="sidebar-terminal-confirm-desc">
                {zh
                  ? `终端「${pendingTerminalClose.tabTitle}」仍有活跃进程${pendingTerminalClose.processName ? `（${pendingTerminalClose.processName}）` : ""}正在运行，关闭标签将终止该进程。`
                  : `Terminal "${pendingTerminalClose.tabTitle}" still has a running process${pendingTerminalClose.processName ? ` (${pendingTerminalClose.processName})` : ""}. Closing will terminate it.`}
              </p>
              <div className="sidebar-terminal-confirm-actions">
                <button
                  type="button"
                  className="sidebar-browser-secondary-btn"
                  data-testid="sidebar-terminal-confirm-cancel"
                  onClick={() => {
                    pendingTerminalClose.resolve(false);
                    setPendingTerminalClose(null);
                  }}
                >
                  {zh ? "取消" : "Cancel"}
                </button>
                <button
                  type="button"
                  className="sidebar-browser-primary-btn is-danger"
                  data-testid="sidebar-terminal-confirm-kill"
                  onClick={() => {
                    pendingTerminalClose.resolve(true);
                    setPendingTerminalClose(null);
                  }}
                >
                  {zh ? "终止并关闭" : "Terminate & close"}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
