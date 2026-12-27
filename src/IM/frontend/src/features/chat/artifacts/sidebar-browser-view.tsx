import { copyText } from "../../../clipboard";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Globe,
  Lock,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DesktopApiError,
  actOnDesktopSidebarBrowser,
  actOnDesktopSidebarDownload,
  openDesktopExternal,
  openDesktopSidebarBrowser,
  type DesktopSidebarRecentEntry,
  type DesktopSidebarSearchEngine,
} from "../../../desktop/desktop-api";
import { desktopWindowEvents } from "@nano/product-contracts/window-bridge";
import { getDesktopDisplayZoomFactor } from "../../../desktop/desktop-display-zoom";
import { getDesktopBootContext, isDesktopClient } from "../../../desktop/desktop-context";
import {
  getCachedDesktopSidebarPreferences,
  normalizeSidebarAddressInput,
  subscribeDesktopSidebarPreferences,
} from "../../../desktop/desktop-link-router";
import type { DesktopSidebarEventsClient } from "../../../desktop/desktop-sidebar-stream";
import { useTranslation } from "../../../i18n";
import { formatByteSize } from "../attachments/attachment-preview";
import type { ArtifactTab } from "./artifact-types";
import { useOverlayOcclusion } from "./overlay-occlusion";

export interface SidebarBrowserNotice {
  id: string;
  kind: "blocked" | "permission" | "external_scheme";
  message: string;
  url?: string;
  scheme?: string;
}

export interface SidebarBrowserDownloadState {
  downloadId: string;
  fileName: string;
  status: "downloading" | "completed" | "failed" | "cancelled";
  receivedBytes: number;
  totalBytes: number | null;
  error?: string | null;
}

export interface SidebarBrowserFindState {
  active: number;
  total: number;
}

export interface SidebarBrowserViewProps {
  tab: ArtifactTab;
  conversationId: string;
  eventsClient: DesktopSidebarEventsClient | null;
  recentUrls: DesktopSidebarRecentEntry[];
  notice: SidebarBrowserNotice | null;
  download: SidebarBrowserDownloadState | null;
  findState: SidebarBrowserFindState;
  resizeDragging: boolean;
  /** Incrementing nonces dispatched by host/window keyboard shortcuts. */
  focusAddressNonce: number;
  toggleFindNonce: number;
  reloadNonce: number;
  onUpdateTab(updater: (tab: ArtifactTab) => ArtifactTab): void;
  onEvictedTabs(tabIds: string[]): void;
  onDeleteRecent(url: string): void;
  onDismissNotice(): void;
  onDismissDownload(): void;
  onToggleMute(): void;
}

function compactDomainForUrl(rawUrl: string | null): { label: string; isHttps: boolean } {
  if (!rawUrl) return { label: "", isHttps: false };
  try {
    const parsed = new URL(rawUrl);
    const label = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
    return { label: label || rawUrl, isHttps: parsed.protocol === "https:" };
  } catch {
    return { label: rawUrl, isHttps: false };
  }
}

function formatRelativeVisit(tsSeconds: number, zh: boolean): string {
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000) - tsSeconds);
  if (diffSec < 60) return zh ? "刚刚" : "Just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return zh ? `${mins} 分钟前` : `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return zh ? `${hours} 小时前` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return zh ? `${days} 天前` : `${days}d ago`;
}

/**
 * Desktop embedded sidebar browser view: compact single-row toolbar, recent URLs blank canvas,
 * in-page Cmd/Ctrl+F find bar, permission/external-scheme/download banners, crash/error/lazy-restore
 * recovery cards, and native child WebView viewport with overlay occlusion snapshots.
 */
export function SidebarBrowserView({
  tab,
  conversationId,
  eventsClient,
  recentUrls,
  notice,
  download,
  findState,
  resizeDragging,
  focusAddressNonce,
  toggleFindNonce,
  reloadNonce,
  onUpdateTab,
  onEvictedTabs,
  onDeleteRecent,
  onDismissNotice,
  onDismissDownload,
  onToggleMute,
}: SidebarBrowserViewProps) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const boot = getDesktopBootContext();
  const revealLabel =
    boot?.platform === "win32-x64"
      ? zh
        ? "在资源管理器中显示"
        : "Show in Explorer"
      : zh
        ? "在 Finder 中显示"
        : "Show in Finder";

  const source = tab.source.kind === "browser" ? tab.source : null;
  const tabId = source?.tabId ?? "";
  const currentUrl = source?.url ?? null;
  const runtimeState = source?.runtimeState ?? (currentUrl ? "live" : "empty");
  const isBlank = !currentUrl || runtimeState === "empty";
  const isLive = Boolean(currentUrl && runtimeState === "live");
  const zoomPercent = source?.zoomPercent ?? 100;

  const [searchEngine, setSearchEngine] = useState<DesktopSidebarSearchEngine>(
    () => getCachedDesktopSidebarPreferences().search_engine,
  );
  const [editingAddress, setEditingAddress] = useState(isBlank);
  const [draftUrl, setDraftUrl] = useState(currentUrl ?? "");
  const [localError, setLocalError] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [showFind, setShowFind] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [downloadActionBusy, setDownloadActionBusy] = useState(false);
  const [failedFavicons, setFailedFavicons] = useState<Record<string, true>>({});

  const addressInputRef = useRef<HTMLInputElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const liveInitializedTabRef = useRef<string | null>(null);
  const prevFocusNonceRef = useRef(focusAddressNonce);
  const prevFindNonceRef = useRef(toggleFindNonce);
  const prevReloadNonceRef = useRef(reloadNonce);
  const latestUrlRef = useRef(currentUrl);
  latestUrlRef.current = currentUrl;
  const callbacksRef = useRef({
    onUpdateTab,
    onEvictedTabs,
    onDismissNotice,
    eventsClient,
    zh,
  });
  callbacksRef.current = {
    onUpdateTab,
    onEvictedTabs,
    onDismissNotice,
    eventsClient,
    zh,
  };

  useEffect(() => {
    return subscribeDesktopSidebarPreferences(prefs => {
      setSearchEngine(prefs.search_engine);
    });
  }, []);

  // Reset local error only when switching tabs (never wipe rejection banners when staying on a blank/lazy tab).
  useEffect(() => {
    setLocalError(null);
  }, [tabId]);

  // Sync draft URL when switching tabs or navigating unless user is mid-edit.
  useEffect(() => {
    setDraftUrl(currentUrl ?? "");
    if (isBlank) {
      setEditingAddress(true);
    } else {
      setEditingAddress(false);
    }
  }, [tabId, currentUrl, isBlank]);

  // Auto-focus blank browser address bar immediately on open (T3 Code UX).
  useEffect(() => {
    if (!isBlank) return;
    const raf = window.requestAnimationFrame(() => {
      addressInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isBlank, tabId]);

  const measureViewportBounds = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return { x: 0, y: 0, width: 420, height: 600 };
    const r = el.getBoundingClientRect();
    const zoom = getDesktopDisplayZoomFactor();
    return {
      x: Math.max(0, Math.round(r.left * zoom)),
      y: Math.max(0, Math.round(r.top * zoom)),
      width: Math.max(1, Math.round((r.width || 420) * zoom)),
      height: Math.max(1, Math.round((r.height || 600) * zoom)),
    };
  }, []);

  const syncBoundsNow = useCallback(() => {
    if (!isLive || !tabId || !callbacksRef.current.eventsClient) return;
    const el = viewportRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const zoom = getDesktopDisplayZoomFactor();
    callbacksRef.current.eventsClient.sendBounds(tabId, {
      x: r.left * zoom,
      y: r.top * zoom,
      width: r.width * zoom,
      height: r.height * zoom,
    });
  }, [isLive, tabId]);

  const { occluded, snapshotUrl } = useOverlayOcclusion({
    viewportRef,
    tabId: isLive ? tabId : null,
    live: isLive,
    forceOccluded: resizeDragging,
    onUnoccluded: syncBoundsNow,
  });

  const openOrNavigateUrl = useCallback(
    async (targetUrl: string, forceCreate = false) => {
      if (!tabId) return;
      const cb = callbacksRef.current;
      setLocalError(null);
      setEditingAddress(false);
      cb.onDismissNotice();
      const bounds = measureViewportBounds();
      const shouldOpen = forceCreate || !isLive || liveInitializedTabRef.current !== tabId;

      const applyLiveTabState = (postAwait = false) => {
        cb.onUpdateTab(prev => {
          if (prev.source.kind !== "browser") return prev;
          if (postAwait && prev.source.runtimeState === "error" && prev.source.url === targetUrl) return prev;
          const isDefaultTitle = !prev.title || prev.title === "浏览器" || prev.title === "Browser";
          const urlChanged = prev.source.url !== targetUrl;
          let nextTitle = prev.title;
          if (isDefaultTitle || urlChanged) {
            try { nextTitle = new URL(targetUrl).host || targetUrl; } catch { nextTitle = targetUrl; }
          }
          return {
            ...prev,
            title: nextTitle,
            isLoading: prev.isLoading || urlChanged || prev.source.runtimeState === "error" || prev.source.runtimeState === "crashed" || prev.source.runtimeState === "lazy_restore",
            source: { ...prev.source, url: targetUrl, runtimeState: "live", errorMessage: null, isLoopbackError: false },
          };
        });
      };

      if (!isDesktopClient()) {
        if (shouldOpen) applyLiveTabState();
        return;
      }

      try {
        if (shouldOpen) {
          const optimisticPreOpen = !isBlank && forceCreate;
          liveInitializedTabRef.current = tabId;
          // Retries/restores enter live+loading before awaiting HTTP so fast WS failures are never clobbered.
          if (optimisticPreOpen) applyLiveTabState(false);
          const reply = await openDesktopSidebarBrowser({
            tab_id: tabId,
            conversation_id: conversationId,
            url: targetUrl,
            bounds,
          });
          if (!optimisticPreOpen) applyLiveTabState(true);
          cb.eventsClient?.clearCachedBounds(tabId);
          window.requestAnimationFrame(syncBoundsNow);
          if (reply.evicted_tab_ids.length > 0) {
            cb.onEvictedTabs(reply.evicted_tab_ids);
          }
        } else {
          await actOnDesktopSidebarBrowser({
            tab_id: tabId,
            action: "navigate",
            url: targetUrl,
          });
        }
      } catch (err) {
        const msg =
          err instanceof DesktopApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : cb.zh
                ? "无法加载该网页"
                : "Failed to load URL";
        if (err instanceof DesktopApiError && (err.code === "blocked_internal_port" || err.code === "invalid_scheme")) {
          const localizedMsg =
            err.code === "blocked_internal_port"
              ? cb.zh
                ? "无法在侧边栏浏览应用内部受保护端口"
                : "Internal protected Desktop host ports cannot be browsed in the sidebar."
              : cb.zh
                ? msg
                : "Navigation to this protocol was blocked for security.";
          setLocalError(localizedMsg);
          if (shouldOpen) {
            liveInitializedTabRef.current = null;
          }
        } else {
          if (shouldOpen) {
            liveInitializedTabRef.current = null;
          }
          cb.onUpdateTab(prev => {
            if (prev.source.kind !== "browser") return prev;
            return {
              ...prev,
              isLoading: false,
              source: {
                ...prev.source,
                url: targetUrl,
                runtimeState: "error",
                errorMessage: msg,
                isLoopbackError: /^https?:\/\/(localhost|127\.\d+\.\d+\.\d+|\[::1\])(?::|\/|$)/i.test(targetUrl),
              },
            };
          });
        }
      }
    },
    [conversationId, isBlank, isLive, measureViewportBounds, syncBoundsNow, tabId],
  );

  // Mount/activate live native WebView ONCE per `(tabId, runtimeState)` transition (never re-open on callback re-renders).
  // `lazy_restore` (persisted from a previous app restart) stays parked until user clicks Restore!
  useEffect(() => {
    const initialUrl = latestUrlRef.current;
    if (!isDesktopClient() || !tabId || !initialUrl) return;
    if (runtimeState === "hibernated") {
      void openOrNavigateUrl(initialUrl, true);
      return;
    }
    if (runtimeState !== "live") return;

    let disposed = false;
    const ensureLive = async () => {
      if (liveInitializedTabRef.current === tabId) {
        callbacksRef.current.eventsClient?.clearCachedBounds(tabId);
        window.requestAnimationFrame(syncBoundsNow);
        void actOnDesktopSidebarBrowser({ tab_id: tabId, action: "show" }).catch(() => {});
        return;
      }
      liveInitializedTabRef.current = tabId;
      const bounds = measureViewportBounds();
      try {
        const reply = await openDesktopSidebarBrowser({
          tab_id: tabId,
          conversation_id: conversationId,
          url: initialUrl,
          bounds,
        });
        if (disposed) return;
        callbacksRef.current.eventsClient?.clearCachedBounds(tabId);
        window.requestAnimationFrame(syncBoundsNow);
        if (reply.evicted_tab_ids.length > 0) {
          callbacksRef.current.onEvictedTabs(reply.evicted_tab_ids);
        }
      } catch (err) {
        if (disposed) return;
        liveInitializedTabRef.current = null;
        const msg = err instanceof Error ? err.message : callbacksRef.current.zh ? "无法打开网页" : "Unable to open page";
        callbacksRef.current.onUpdateTab(prev => {
          if (prev.source.kind !== "browser") return prev;
          return {
            ...prev,
            isLoading: false,
            source: {
              ...prev.source,
              runtimeState: "error",
              errorMessage: msg,
              isLoopbackError: /^https?:\/\/(localhost|127\.\d+\.\d+\.\d+|\[::1\])(?::|\/|$)/i.test(initialUrl),
            },
          };
        });
      }
    };
    void ensureLive();

    return () => {
      disposed = true;
      void actOnDesktopSidebarBrowser({ tab_id: tabId, action: "hide" }).catch(() => {});
    };
  }, [conversationId, measureViewportBounds, openOrNavigateUrl, runtimeState, syncBoundsNow, tabId]);

  // Keep native child WebView bounds aligned with `.sidebar-browser-viewport` during layout changes.
  useEffect(() => {
    if (!isDesktopClient() || !isLive || !tabId) return;
    const el = viewportRef.current;
    if (!el) return;

    let rafId: number | null = null;
    const scheduleSync = () => {
      if (occluded) return;
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        syncBoundsNow();
      });
    };

    scheduleSync();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(scheduleSync) : null;
    observer?.observe(el);
    const onDisplayZoomChanged = () => {
      callbacksRef.current.eventsClient?.clearCachedBounds(tabId);
      scheduleSync();
    };
    window.addEventListener("resize", scheduleSync);
    window.addEventListener(desktopWindowEvents.zoom, onDisplayZoomChanged);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", scheduleSync);
      window.removeEventListener(desktopWindowEvents.zoom, onDisplayZoomChanged);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [isLive, occluded, syncBoundsNow, tabId]);

  // Handle imperative shortcut triggers from host/window.
  useEffect(() => {
    if (focusAddressNonce === prevFocusNonceRef.current) return;
    prevFocusNonceRef.current = focusAddressNonce;
    setEditingAddress(true);
    setDraftUrl(currentUrl ?? "");
    window.requestAnimationFrame(() => {
      addressInputRef.current?.focus();
      addressInputRef.current?.select();
    });
  }, [currentUrl, focusAddressNonce]);

  useEffect(() => {
    if (toggleFindNonce === prevFindNonceRef.current) return;
    prevFindNonceRef.current = toggleFindNonce;
    if (!isLive) return;
    setShowFind(true);
    window.requestAnimationFrame(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    });
  }, [isLive, toggleFindNonce]);

  useEffect(() => {
    if (reloadNonce === prevReloadNonceRef.current) return;
    prevReloadNonceRef.current = reloadNonce;
    if (!currentUrl) return;
    if (runtimeState === "lazy_restore" || runtimeState === "crashed" || runtimeState === "error") {
      void openOrNavigateUrl(currentUrl, true);
    } else if (isLive && isDesktopClient()) {
      void actOnDesktopSidebarBrowser({ tab_id: tabId, action: "reload" }).catch(() => {});
    }
  }, [currentUrl, isLive, openOrNavigateUrl, reloadNonce, runtimeState, tabId]);

  const handleSubmitAddress = useCallback(() => {
    const normalized = normalizeSidebarAddressInput(draftUrl, searchEngine, zh);
    if (normalized.kind === "rejected") {
      setLocalError(normalized.reason);
      return;
    }
    void openOrNavigateUrl(normalized.url);
  }, [draftUrl, openOrNavigateUrl, searchEngine, zh]);

  const handleCloseFind = useCallback(() => {
    setShowFind(false);
    setFindQuery("");
    if (isDesktopClient() && tabId && isLive) {
      void actOnDesktopSidebarBrowser({ tab_id: tabId, action: "find_stop" }).catch(() => {});
    }
  }, [isLive, tabId]);

  const handleFindChange = useCallback(
    (next: string) => {
      setFindQuery(next);
      if (!isDesktopClient() || !tabId || !isLive) return;
      if (!next) {
        void actOnDesktopSidebarBrowser({ tab_id: tabId, action: "find_stop" }).catch(() => {});
      } else {
        void actOnDesktopSidebarBrowser({ tab_id: tabId, action: "find_start", query: next }).catch(() => {});
      }
    },
    [isLive, tabId],
  );

  const handleCopyUrl = useCallback(() => {
    if (!currentUrl) return;
    void copyText(currentUrl).then((ok) => {
      if (!ok) return;
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1400);
    });
  }, [currentUrl]);

  const handleDownloadAction = useCallback(
    async (action: "reveal" | "cancel" | "retry") => {
      if (!download || downloadActionBusy) return;
      setDownloadActionBusy(true);
      try {
        await actOnDesktopSidebarDownload(download.downloadId, action);
      } catch (err) {
        setLocalError(err instanceof Error ? err.message : zh ? "下载操作失败" : "Download action failed");
      } finally {
        setDownloadActionBusy(false);
      }
    },
    [download, downloadActionBusy, zh],
  );

  const compactDomain = useMemo(() => compactDomainForUrl(currentUrl), [currentUrl]);

  if (!source) return null;

  return (
    <div className="sidebar-browser-root" data-testid="sidebar-browser-view" data-tab-id={tabId}>
      {/* Single-row compact browser toolbar (never wraps even at 340px width). */}
      <div className="sidebar-browser-toolbar" data-testid="sidebar-browser-toolbar">
        <button
          type="button"
          className="sidebar-browser-icon-btn"
          disabled={!isLive || !source.canGoBack}
          aria-label={zh ? "后退" : "Back"}
          title={zh ? "后退" : "Back"}
          onClick={() => void actOnDesktopSidebarBrowser({ tab_id: tabId, action: "back" }).catch(() => {})}
        >
          <ArrowLeft size={14} />
        </button>
        <button
          type="button"
          className="sidebar-browser-icon-btn"
          disabled={!isLive || !source.canGoForward}
          aria-label={zh ? "前进" : "Forward"}
          title={zh ? "前进" : "Forward"}
          onClick={() => void actOnDesktopSidebarBrowser({ tab_id: tabId, action: "forward" }).catch(() => {})}
        >
          <ArrowRight size={14} />
        </button>
        <button
          type="button"
          className="sidebar-browser-icon-btn"
          disabled={!currentUrl}
          aria-label={tab.isLoading ? (zh ? "停止加载" : "Stop") : zh ? "刷新" : "Reload"}
          title={tab.isLoading ? (zh ? "停止加载" : "Stop") : zh ? "刷新" : "Reload"}
          onClick={() => {
            if (!currentUrl) return;
            if (runtimeState === "lazy_restore" || runtimeState === "crashed" || runtimeState === "error") {
              void openOrNavigateUrl(currentUrl, true);
              return;
            }
            void actOnDesktopSidebarBrowser({
              tab_id: tabId,
              action: tab.isLoading ? "stop" : "reload",
            }).catch(() => {});
          }}
        >
          {tab.isLoading ? <X size={14} /> : <RefreshCw size={13} />}
        </button>

        {/* Compact domain pill (blurred) vs full editable URL/search bar (focused / blank). */}
        <div className={`sidebar-browser-address-wrap${editingAddress ? " is-editing" : ""}`}>
          {editingAddress || isBlank ? (
            <input
              ref={addressInputRef}
              type="text"
              className="sidebar-browser-address-input"
              data-testid="sidebar-browser-address-input"
              value={draftUrl}
              placeholder={zh ? "搜索或输入 URL" : "Search or enter a URL"}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              onChange={e => {
                setDraftUrl(e.target.value);
                if (localError) setLocalError(null);
              }}
              onFocus={e => {
                setEditingAddress(true);
                if (!isBlank) e.currentTarget.select();
              }}
              onBlur={() => {
                if (!isBlank) {
                  setEditingAddress(false);
                  setDraftUrl(currentUrl ?? "");
                }
              }}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleSubmitAddress();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setLocalError(null);
                  if (!isBlank) {
                    setDraftUrl(currentUrl ?? "");
                    setEditingAddress(false);
                    addressInputRef.current?.blur();
                  }
                }
              }}
            />
          ) : (
            <button
              type="button"
              className="sidebar-browser-domain-btn"
              data-testid="sidebar-browser-domain-pill"
              title={currentUrl ?? ""}
              onClick={() => {
                setDraftUrl(currentUrl ?? "");
                setEditingAddress(true);
                window.requestAnimationFrame(() => {
                  addressInputRef.current?.focus();
                  addressInputRef.current?.select();
                });
              }}
            >
              <span className="sidebar-browser-domain-lock" aria-hidden="true">
                {compactDomain.isHttps ? <Lock size={11} /> : <Globe size={11} />}
              </span>
              <span className="sidebar-browser-domain-text">{compactDomain.label}</span>
            </button>
          )}
        </div>

        {zoomPercent !== 100 && isLive && (
          <button
            type="button"
            className="sidebar-browser-zoom-pill"
            title={zh ? "点击还原 100% 缩放" : "Reset zoom to 100%"}
            onClick={() => {
              onUpdateTab(prev =>
                prev.source.kind === "browser" ? { ...prev, source: { ...prev.source, zoomPercent: 100 } } : prev,
              );
              void actOnDesktopSidebarBrowser({ tab_id: tabId, action: "set_zoom", zoom_percent: 100 }).catch(() => {});
            }}
          >
            {zoomPercent}%
          </button>
        )}

        {(tab.isAudible || tab.isMuted) && (
          <button
            type="button"
            className={`sidebar-browser-icon-btn${tab.isMuted ? " is-muted" : " is-audible"}`}
            aria-label={tab.isMuted ? (zh ? "取消静音" : "Unmute") : zh ? "静音" : "Mute"}
            title={tab.isMuted ? (zh ? "取消静音" : "Unmute") : zh ? "静音" : "Mute"}
            onClick={onToggleMute}
          >
            {tab.isMuted ? <VolumeX size={14} /> : <Volume2 size={14} />}
          </button>
        )}

        <button
          type="button"
          className={`sidebar-browser-icon-btn${showFind ? " is-active" : ""}`}
          disabled={!isLive}
          aria-label={zh ? "页内搜索" : "Find in page"}
          title={
            typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent)
              ? zh
                ? "页内搜索 (⌘F)"
                : "Find in page (⌘F)"
              : zh
                ? "页内搜索 (Ctrl+F)"
                : "Find in page (Ctrl+F)"
          }
          data-testid="sidebar-browser-find-toggle"
          onClick={() => {
            if (showFind) {
              handleCloseFind();
            } else {
              setShowFind(true);
              window.requestAnimationFrame(() => findInputRef.current?.focus());
            }
          }}
        >
          <Search size={13} />
        </button>

        <button
          type="button"
          className="sidebar-browser-icon-btn"
          disabled={!currentUrl}
          aria-label={zh ? "复制链接" : "Copy URL"}
          title={copiedUrl ? (zh ? "已复制" : "Copied") : zh ? "复制链接" : "Copy URL"}
          onClick={handleCopyUrl}
        >
          {copiedUrl ? <Check size={13} /> : <Copy size={13} />}
        </button>

        <button
          type="button"
          className="sidebar-browser-icon-btn"
          disabled={!currentUrl}
          aria-label={zh ? "在系统浏览器打开" : "Open in system browser"}
          title={zh ? "在系统浏览器打开" : "Open in system browser"}
          onClick={() => {
            if (currentUrl) void openDesktopExternal(currentUrl).catch(() => {});
          }}
        >
          <ExternalLink size={13} />
        </button>
      </div>

      {/* In-page Cmd/Ctrl+F find bar */}
      {showFind && isLive && (
        <div className="sidebar-browser-find-bar" data-testid="sidebar-browser-find-bar">
          <Search size={13} className="sidebar-browser-find-icon" aria-hidden="true" />
          <input
            ref={findInputRef}
            type="text"
            className="sidebar-browser-find-input"
            data-testid="sidebar-browser-find-input"
            value={findQuery}
            placeholder={zh ? "在页面中查找..." : "Find in page..."}
            onChange={e => handleFindChange(e.target.value)}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Escape") {
                e.preventDefault();
                handleCloseFind();
              } else if (e.key === "Enter" && findQuery) {
                e.preventDefault();
                void actOnDesktopSidebarBrowser({
                  tab_id: tabId,
                  action: e.shiftKey ? "find_prev" : "find_next",
                }).catch(() => {});
              }
            }}
          />
          <span className="sidebar-browser-find-count" data-testid="sidebar-browser-find-count">
            {findQuery ? `${findState.active} / ${findState.total}` : "0 / 0"}
          </span>
          <button
            type="button"
            className="sidebar-browser-icon-btn"
            disabled={!findQuery || findState.total === 0}
            aria-label={zh ? "上一个" : "Previous match"}
            onClick={() => void actOnDesktopSidebarBrowser({ tab_id: tabId, action: "find_prev" }).catch(() => {})}
          >
            <ChevronUp size={14} />
          </button>
          <button
            type="button"
            className="sidebar-browser-icon-btn"
            disabled={!findQuery || findState.total === 0}
            aria-label={zh ? "下一个" : "Next match"}
            onClick={() => void actOnDesktopSidebarBrowser({ tab_id: tabId, action: "find_next" }).catch(() => {})}
          >
            <ChevronDown size={14} />
          </button>
          <button
            type="button"
            className="sidebar-browser-icon-btn"
            aria-label={zh ? "关闭搜索" : "Close find bar"}
            onClick={handleCloseFind}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Local address rejection banner */}
      {localError && (
        <div className="sidebar-browser-banner is-warning" role="alert" data-testid="sidebar-browser-error-banner">
          <ShieldAlert size={14} />
          <span className="sidebar-browser-banner-text">{localError}</span>
          <button type="button" className="sidebar-browser-banner-close" onClick={() => setLocalError(null)}>
            <X size={13} />
          </button>
        </div>
      )}

      {/* Permission denied / external scheme / blocked port top banner */}
      {notice && (
        <div className="sidebar-browser-banner is-info" role="status" data-testid="sidebar-browser-notice-banner">
          <ShieldAlert size={14} />
          <span className="sidebar-browser-banner-text">{notice.message}</span>
          {notice.kind === "permission" && currentUrl && (
            <button
              type="button"
              className="sidebar-browser-banner-action"
              onClick={() => {
                onDismissNotice();
                void openDesktopExternal(currentUrl).catch(() => {});
              }}
            >
              {zh ? "在系统浏览器打开" : "Open in browser"}
            </button>
          )}
          {notice.kind === "external_scheme" && notice.url && (
            <button
              type="button"
              className="sidebar-browser-banner-action"
              onClick={() => {
                const target = notice.url!;
                onDismissNotice();
                void actOnDesktopSidebarBrowser({
                  tab_id: tabId,
                  action: "open_external_scheme",
                  url: target,
                }).catch(() => {});
              }}
            >
              {zh ? "允许打开" : "Allow"}
            </button>
          )}
          <button type="button" className="sidebar-browser-banner-close" onClick={onDismissNotice}>
            <X size={13} />
          </button>
        </div>
      )}

      {/* Native file download banner */}
      {download && (
        <div className="sidebar-browser-banner is-download" role="status" data-testid="sidebar-browser-download-banner">
          <Download size={14} />
          <span className="sidebar-browser-banner-text">
            {download.status === "downloading"
              ? zh
                ? `正在下载 ${download.fileName} (${formatByteSize(download.receivedBytes)}${download.totalBytes ? ` / ${formatByteSize(download.totalBytes)}` : ""})`
                : `Downloading ${download.fileName} (${formatByteSize(download.receivedBytes)}${download.totalBytes ? ` / ${formatByteSize(download.totalBytes)}` : ""})`
              : download.status === "completed"
                ? zh
                  ? `已保存到下载目录：${download.fileName}`
                  : `Saved to Downloads: ${download.fileName}`
                : download.status === "cancelled"
                  ? zh
                    ? `已取消下载：${download.fileName}`
                    : `Cancelled: ${download.fileName}`
                  : zh
                    ? `下载失败：${download.fileName}${download.error ? `（${download.error}）` : ""}`
                    : `Download failed: ${download.fileName}`}
          </span>
          {download.status === "downloading" && (
            <button
              type="button"
              className="sidebar-browser-banner-action"
              disabled={downloadActionBusy}
              onClick={() => void handleDownloadAction("cancel")}
            >
              {zh ? "取消" : "Cancel"}
            </button>
          )}
          {download.status === "completed" && (
            <button
              type="button"
              className="sidebar-browser-banner-action"
              disabled={downloadActionBusy}
              onClick={() => void handleDownloadAction("reveal")}
            >
              <FolderOpen size={12} />
              <span>{revealLabel}</span>
            </button>
          )}
          {(download.status === "failed" || download.status === "cancelled") && (
            <button
              type="button"
              className="sidebar-browser-banner-action"
              disabled={downloadActionBusy}
              onClick={() => void handleDownloadAction("retry")}
            >
              {zh ? "重试" : "Retry"}
            </button>
          )}
          <button type="button" className="sidebar-browser-banner-close" onClick={onDismissDownload}>
            <X size={13} />
          </button>
        </div>
      )}

      {/* Body canvas */}
      {isBlank ? (
        <div className="sidebar-browser-blank" data-testid="sidebar-browser-blank">
          <div className="sidebar-browser-recent-header">
            <Clock size={13} />
            <span>{zh ? "最近使用" : "Recent"}</span>
          </div>
          {recentUrls.length === 0 ? (
            <p className="sidebar-browser-recent-empty">
              {zh ? "在上方输入网址或关键词开始浏览" : "Enter a URL or search query above to start browsing"}
            </p>
          ) : (
            <ul className="sidebar-browser-recent-list" data-testid="sidebar-browser-recent-list">
              {recentUrls.map(entry => (
                <li key={entry.url} className="sidebar-browser-recent-item">
                  <button
                    type="button"
                    className="sidebar-browser-recent-btn"
                    onClick={() => void openOrNavigateUrl(entry.url)}
                  >
                    {entry.favicon_url &&
                    !failedFavicons[entry.favicon_url] &&
                    /^https?:|^data:image\//i.test(entry.favicon_url) ? (
                      <img
                        className="sidebar-browser-recent-favicon"
                        src={entry.favicon_url}
                        alt=""
                        onError={() => {
                          const bad = entry.favicon_url!;
                          setFailedFavicons(prev => (prev[bad] ? prev : { ...prev, [bad]: true }));
                        }}
                      />
                    ) : (
                      <span className="sidebar-browser-recent-favicon-fallback">
                        <Globe size={13} />
                      </span>
                    )}
                    <span className="sidebar-browser-recent-meta">
                      <span className="sidebar-browser-recent-title">{entry.title || entry.host}</span>
                      <span className="sidebar-browser-recent-sub">
                        {entry.host} · {formatRelativeVisit(entry.last_visited_at, zh)}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="sidebar-browser-recent-remove"
                    aria-label={zh ? `移除 ${entry.title || entry.host}` : `Remove ${entry.title || entry.host}`}
                    onClick={() => onDeleteRecent(entry.url)}
                  >
                    <X size={12} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : runtimeState === "lazy_restore" ? (
        <div className="sidebar-browser-state-card" data-testid="sidebar-browser-lazy-restore">
          <Globe size={28} className="sidebar-browser-state-icon" />
          <h4 className="sidebar-browser-state-title">{tab.title || compactDomain.label}</h4>
          <p className="sidebar-browser-state-url">{currentUrl}</p>
          <p className="sidebar-browser-state-desc">
            {zh ? "重启后已保留标签位置，点击即可恢复加载网页。" : "Tab preserved across restart. Click to reload."}
          </p>
          <div className="sidebar-browser-state-actions">
            <button
              type="button"
              className="sidebar-browser-primary-btn"
              onClick={() => currentUrl && void openOrNavigateUrl(currentUrl, true)}
            >
              <RotateCcw size={13} />
              <span>{zh ? "恢复页面" : "Restore page"}</span>
            </button>
            <button
              type="button"
              className="sidebar-browser-secondary-btn"
              onClick={() => currentUrl && void openDesktopExternal(currentUrl).catch(() => {})}
            >
              <ExternalLink size={13} />
              <span>{zh ? "系统浏览器打开" : "Open externally"}</span>
            </button>
          </div>
        </div>
      ) : runtimeState === "crashed" ? (
        <div className="sidebar-browser-state-card" data-testid="sidebar-browser-crashed">
          <AlertTriangle size={28} className="sidebar-browser-state-icon is-danger" />
          <h4 className="sidebar-browser-state-title">{zh ? "页面异常中断" : "Page crashed"}</h4>
          <p className="sidebar-browser-state-desc">
            {zh
              ? "该网页渲染进程意外退出，聊天与其他工作台标签不受影响。"
              : "This page's renderer exited unexpectedly. Your chat and other tabs remain intact."}
          </p>
          <div className="sidebar-browser-state-actions">
            <button
              type="button"
              className="sidebar-browser-primary-btn"
              onClick={() => currentUrl && void openOrNavigateUrl(currentUrl, true)}
            >
              <RefreshCw size={13} />
              <span>{zh ? "重新加载" : "Reload"}</span>
            </button>
          </div>
        </div>
      ) : runtimeState === "error" ? (
        <div className="sidebar-browser-state-card" data-testid="sidebar-browser-error">
          <AlertTriangle size={28} className="sidebar-browser-state-icon is-warning" />
          <h4 className="sidebar-browser-state-title">{zh ? "无法加载此网页" : "Unable to load page"}</h4>
          <p className="sidebar-browser-state-url">{currentUrl}</p>
          <p className="sidebar-browser-state-desc">
            {source.errorMessage || (zh ? "目标服务未响应或网络连接失败。" : "The page could not be reached.")}
          </p>
          {source.isLoopbackError && (
            <p className="sidebar-browser-loopback-hint" data-testid="sidebar-browser-loopback-hint">
              {zh
                ? "提示：localhost / 127.0.0.1 仅指向当前电脑本机服务；如果是同事或远端设备发来的本地地址，请让对方提供可访问的共享链接。"
                : "Note: localhost / 127.0.0.1 only reaches services on this computer. Ask the sender for a shared URL if it runs on another machine."}
            </p>
          )}
          <div className="sidebar-browser-state-actions">
            <button
              type="button"
              className="sidebar-browser-primary-btn"
              onClick={() => currentUrl && void openOrNavigateUrl(currentUrl, true)}
            >
              <RefreshCw size={13} />
              <span>{zh ? "重试" : "Retry"}</span>
            </button>
            <button
              type="button"
              className="sidebar-browser-secondary-btn"
              onClick={() => currentUrl && void openDesktopExternal(currentUrl).catch(() => {})}
            >
              <ExternalLink size={13} />
              <span>{zh ? "在系统浏览器打开" : "Open in browser"}</span>
            </button>
          </div>
        </div>
      ) : (
        <div
          ref={viewportRef}
          className={`sidebar-browser-viewport${occluded ? " is-occluded" : ""}`}
          data-testid="sidebar-browser-viewport"
        >
          {occluded && snapshotUrl ? (
            <img
              className="sidebar-browser-snapshot"
              src={snapshotUrl}
              alt=""
              data-testid="sidebar-browser-snapshot-img"
            />
          ) : occluded ? (
            <div className="sidebar-browser-occluded-placeholder" data-testid="sidebar-browser-occluded-placeholder" />
          ) : null}
        </div>
      )}
    </div>
  );
}
