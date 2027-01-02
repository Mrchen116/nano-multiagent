import { ChevronDown, ChevronUp, RotateCcw, Search, Terminal as TerminalIcon, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "../../../i18n";
import type { ArtifactTab } from "./artifact-types";
import type { PooledTerminalInstance, PooledTerminalMetadata } from "./sidebar-terminal-runtime";

export interface SidebarTerminalViewProps {
  tab: ArtifactTab;
  conversationId: string;
  findNonce: number;
  onUpdateTab(updater: (tab: ArtifactTab) => ArtifactTab): void;
  onCloseTab(): void;
}

/**
 * Lazy-loaded Desktop local interactive terminal view backed by `@xterm/xterm` + `portable-pty`.
 * Dynamic-imports `sidebar-terminal-runtime.ts` so Web initial chunks contain zero xterm code.
 */
export function SidebarTerminalView({
  tab,
  conversationId,
  findNonce,
  onUpdateTab,
  onCloseTab,
}: SidebarTerminalViewProps) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const source = tab.source.kind === "terminal" ? tab.source : null;
  const tabId = source?.tabId ?? "";
  const agentId = source?.agentId ?? null;

  const mountRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<PooledTerminalInstance | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const restartingRef = useRef(false);
  const mountedRef = useRef(true);
  const activeTabIdRef = useRef(tabId);
  activeTabIdRef.current = tabId;
  const nextForceNewRef = useRef(false);
  const prevFindNonceRef = useRef(findNonce);
  const onUpdateTabRef = useRef(onUpdateTab);
  onUpdateTabRef.current = onUpdateTab;
  const zhRef = useRef(zh);
  zhRef.current = zh;

  const [restartSeq, setRestartSeq] = useState(0);
  const [meta, setMeta] = useState<PooledTerminalMetadata>({
    sessionId: source?.sessionId ?? null,
    cwd: source?.cwd ?? "",
    cwdLabel: source?.cwdLabel ?? "~",
    shellName: source?.shellName ?? "shell",
    status: "starting",
    exitCode: source?.exitCode ?? null,
    errorMessage: null,
    truncatedCount: 0,
    searchMatch: { active: 0, total: 0 },
  });
  const [showFind, setShowFind] = useState(false);
  const [findQuery, setFindQuery] = useState("");

  // Ref-stabilized & idempotent tab metadata sync: avoids detaching xterm DOM on parent re-renders.
  const syncTabFromMeta = useCallback((next: PooledTerminalMetadata) => {
    onUpdateTabRef.current(prev => {
      if (prev.source.kind !== "terminal") return prev;
      const nextTitle = next.cwdLabel ? `${zhRef.current ? "终端" : "Terminal"} · ${next.cwdLabel}` : prev.title;
      if (
        prev.title === nextTitle &&
        prev.source.sessionId === next.sessionId &&
        prev.source.cwd === next.cwd &&
        prev.source.cwdLabel === next.cwdLabel &&
        prev.source.shellName === next.shellName &&
        prev.source.exitCode === next.exitCode
      ) {
        return prev;
      }
      return {
        ...prev,
        title: nextTitle,
        source: {
          ...prev.source,
          sessionId: next.sessionId,
          cwd: next.cwd,
          cwdLabel: next.cwdLabel,
          shellName: next.shellName,
          exitCode: next.exitCode,
        },
      };
    });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Dynamically load xterm runtime only when mounted on Desktop.
  useEffect(() => {
    if (!tabId) return;
    let disposed = false;
    let resizeObserver: ResizeObserver | null = null;
    let activeEntry: PooledTerminalInstance | null = null;
    let onMeta: ((m: PooledTerminalMetadata) => void) | null = null;

    void import("./sidebar-terminal-runtime").then(runtime => {
      if (disposed) return;
      const forceNew = nextForceNewRef.current;
      nextForceNewRef.current = false;
      const entry = runtime.ensurePooledTerminal({
        tabId,
        conversationId,
        agentId,
        forceNew,
        onSessionMetadata: syncTabFromMeta,
      });
      activeEntry = entry;
      instanceRef.current = entry;
      setMeta(entry.meta);
      syncTabFromMeta(entry.meta);

      onMeta = (nextMeta: PooledTerminalMetadata) => {
        setMeta(nextMeta);
        syncTabFromMeta(nextMeta);
      };
      entry.listeners.add(onMeta);

      const host = mountRef.current;
      if (host) {
        if (entry.containerEl.parentElement !== host) {
          host.innerHTML = "";
          host.appendChild(entry.containerEl);
        }
        window.requestAnimationFrame(() => {
          if (disposed) return;
          entry.fitAndSync();
          entry.focus();
        });
        if (typeof ResizeObserver === "function") {
          resizeObserver = new ResizeObserver(() => {
            entry.fitAndSync();
          });
          resizeObserver.observe(host);
        }
      }
    });

    return () => {
      disposed = true;
      resizeObserver?.disconnect();
      if (activeEntry && onMeta) {
        activeEntry.listeners.delete(onMeta);
      }
      if (activeEntry && activeEntry.containerEl.parentElement === mountRef.current) {
        activeEntry.containerEl.remove();
      }
      if (instanceRef.current === activeEntry) {
        instanceRef.current = null;
      }
    };
  }, [agentId, conversationId, restartSeq, syncTabFromMeta, tabId]);

  // Open find bar when Cmd/Ctrl+F shortcut fires.
  useEffect(() => {
    if (findNonce === prevFindNonceRef.current) return;
    prevFindNonceRef.current = findNonce;
    setShowFind(true);
    window.requestAnimationFrame(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    });
  }, [findNonce]);

  const handleCloseFind = useCallback(() => {
    setShowFind(false);
    setFindQuery("");
    instanceRef.current?.clearFind();
    instanceRef.current?.focus();
  }, []);

  const handleRestart = useCallback(() => {
    const targetTabId = activeTabIdRef.current;
    if (!targetTabId || restartingRef.current) return;
    const currentEntry = instanceRef.current;
    if (currentEntry && currentEntry.tabId === targetTabId && typeof currentEntry.restart === "function") {
      currentEntry.restart();
      return;
    }
    restartingRef.current = true;
    void import("./sidebar-terminal-runtime")
      .then(runtime => {
        if (!mountedRef.current || activeTabIdRef.current !== targetTabId) return;
        if (runtime.restartPooledTerminal(targetTabId)) {
          return;
        }
        nextForceNewRef.current = true;
        setRestartSeq(n => n + 1);
      })
      .finally(() => {
        restartingRef.current = false;
      });
  }, []);

  const handleReconnect = useCallback(() => {
    instanceRef.current?.reconnect();
  }, []);

  if (!source) return null;

  return (
    <div className="sidebar-terminal-root" data-testid="sidebar-terminal-view" data-tab-id={tabId}>
      {/* Single-line compact 360px-safe subheader */}
      <div className="sidebar-terminal-header" data-testid="sidebar-terminal-header">
        <span className={`sidebar-terminal-status-dot is-${meta.status}`} aria-hidden="true" />
        <span className="sidebar-terminal-shell-pill">
          <TerminalIcon size={11} />
          <span>{meta.shellName}</span>
        </span>
        <span className="sidebar-terminal-cwd" title={meta.cwd || meta.cwdLabel} data-testid="sidebar-terminal-cwd">
          {meta.cwdLabel || "~"}
        </span>

        <button
          type="button"
          className={`sidebar-browser-icon-btn${showFind ? " is-active" : ""}`}
          aria-label={zh ? "搜索终端输出" : "Find in terminal"}
          title={
            typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent)
              ? zh
                ? "搜索终端输出 (⌘F)"
                : "Find in terminal (⌘F)"
              : zh
                ? "搜索终端输出 (Ctrl+F)"
                : "Find in terminal (Ctrl+F)"
          }
          data-testid="sidebar-terminal-find-toggle"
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
          aria-label={zh ? "重新启动终端" : "Restart terminal"}
          title={zh ? "重新启动终端" : "Restart terminal"}
          data-testid="sidebar-terminal-restart-btn"
          onClick={handleRestart}
        >
          <RotateCcw size={13} />
        </button>
      </div>

      {/* Terminal Cmd/Ctrl+F output search bar */}
      {showFind && (
        <div className="sidebar-browser-find-bar" data-testid="sidebar-terminal-find-bar">
          <Search size={13} className="sidebar-browser-find-icon" aria-hidden="true" />
          <input
            ref={findInputRef}
            type="text"
            className="sidebar-browser-find-input"
            data-testid="sidebar-terminal-find-input"
            value={findQuery}
            placeholder={zh ? "搜索终端输出..." : "Search terminal output..."}
            onChange={e => {
              const next = e.target.value;
              setFindQuery(next);
              instanceRef.current?.find(next, "start");
            }}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Escape") {
                e.preventDefault();
                handleCloseFind();
              } else if (e.key === "Enter" && findQuery) {
                e.preventDefault();
                instanceRef.current?.find(findQuery, e.shiftKey ? "prev" : "next");
              }
            }}
          />
          <span className="sidebar-browser-find-count" data-testid="sidebar-terminal-find-count">
            {findQuery ? `${meta.searchMatch.active} / ${meta.searchMatch.total}` : "0 / 0"}
          </span>
          <button
            type="button"
            className="sidebar-browser-icon-btn"
            disabled={!findQuery}
            aria-label={zh ? "上一个" : "Previous match"}
            onClick={() => instanceRef.current?.find(findQuery, "prev")}
          >
            <ChevronUp size={14} />
          </button>
          <button
            type="button"
            className="sidebar-browser-icon-btn"
            disabled={!findQuery}
            aria-label={zh ? "下一个" : "Next match"}
            onClick={() => instanceRef.current?.find(findQuery, "next")}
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

      {/* Exited / Disconnected / Error status bar preserving full scrollback */}
      {(meta.status === "exited" || meta.status === "disconnected" || meta.status === "error") && (
        <div
          className={`sidebar-browser-banner ${meta.status === "exited" ? "is-info" : "is-warning"}`}
          role="status"
          data-testid="sidebar-terminal-exit-banner"
        >
          <span className="sidebar-browser-banner-text">
            {meta.status === "disconnected"
              ? meta.errorMessage || (zh ? "终端连接已断开" : "Terminal connection lost")
              : meta.status === "error"
                ? meta.errorMessage || (zh ? "本机终端启动失败" : "Terminal failed to start")
                : zh
                  ? `终端进程已退出${meta.exitCode !== null ? `（退出码 ${meta.exitCode}）` : ""}`
                  : `Terminal exited${meta.exitCode !== null ? ` (exit code ${meta.exitCode})` : ""}`}
          </span>
          {meta.status === "disconnected" && (
            <button
              type="button"
              className="sidebar-browser-banner-action"
              data-testid="sidebar-terminal-banner-reconnect"
              onClick={handleReconnect}
            >
              <RotateCcw size={12} />
              <span>{zh ? "重新连接" : "Reconnect"}</span>
            </button>
          )}
          <button
            type="button"
            className="sidebar-browser-banner-action"
            data-testid="sidebar-terminal-banner-restart"
            onClick={handleRestart}
          >
            <RotateCcw size={12} />
            <span>{zh ? "重新启动" : "Restart"}</span>
          </button>
          <button
            type="button"
            className="sidebar-browser-banner-action"
            data-testid="sidebar-terminal-banner-close"
            onClick={onCloseTab}
          >
            <span>{zh ? "关闭" : "Close"}</span>
          </button>
        </div>
      )}

      {/* Interactive xterm.js canvas container */}
      <div
        ref={mountRef}
        className="sidebar-terminal-canvas"
        data-testid="sidebar-terminal-canvas"
        onClick={() => instanceRef.current?.focus()}
      />
    </div>
  );
}
