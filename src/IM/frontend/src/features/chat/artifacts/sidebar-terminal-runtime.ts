import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { closeDesktopSidebarTerminal, createDesktopSidebarTerminal } from "../../../desktop/desktop-api";
import { openDesktopWebLink } from "../../../desktop/desktop-link-router";
import { DesktopTerminalStream } from "../../../desktop/desktop-terminal-stream";

export interface TerminalSearchMatchState {
  active: number;
  total: number;
}

export interface PooledTerminalMetadata {
  sessionId: string | null;
  cwd: string;
  cwdLabel: string;
  shellName: string;
  status: "starting" | "running" | "disconnected" | "exited" | "error";
  exitCode: number | null;
  errorMessage: string | null;
  searchMatch: TerminalSearchMatchState;
}

type MetaListener = (meta: PooledTerminalMetadata) => void;

export interface PooledTerminalInstance {
  tabId: string;
  containerEl: HTMLDivElement;
  terminal: Terminal;
  fitAddon: FitAddon;
  searchAddon: SearchAddon;
  stream: DesktopTerminalStream | null;
  meta: PooledTerminalMetadata;
  listeners: Set<MetaListener>;
  fitAndSync(): void;
  focus(): void;
  find(query: string, direction: "start" | "next" | "prev"): void;
  clearFind(): void;
  reconnect(): void;
}

const MAX_AUTO_RECONNECT_ATTEMPTS = 2;
const AUTO_RECONNECT_DELAYS_MS = [350, 1200];

const pool = new Map<string, PooledTerminalInstance>();
const reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearReconnectTimer(tabId: string): void {
  const timer = reconnectTimers.get(tabId);
  if (timer !== undefined) {
    clearTimeout(timer);
    reconnectTimers.delete(tabId);
  }
}

function emitMeta(entry: PooledTerminalInstance, patch: Partial<PooledTerminalMetadata>): void {
  entry.meta = { ...entry.meta, ...patch };
  for (const listener of entry.listeners) {
    listener(entry.meta);
  }
}

/** Return an existing live/exited pooled terminal for `tabId`, or spawn a new PTY-backed instance. */
export function ensurePooledTerminal(options: {
  tabId: string;
  conversationId: string;
  agentId?: string | null;
  onSessionMetadata?(meta: PooledTerminalMetadata): void;
}): PooledTerminalInstance {
  const existing = pool.get(options.tabId);
  if (existing) {
    return existing;
  }

  const isMac = typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent);
  const containerEl = document.createElement("div");
  containerEl.className = "sidebar-terminal-xterm-host";

  const terminal = new Terminal({
    cursorBlink: true,
    cursorStyle: "bar",
    fontFamily: '"SF Mono", Menlo, Monaco, "Cascadia Mono", Consolas, ui-monospace, monospace',
    fontSize: 12.5,
    lineHeight: 1.38,
    scrollback: 5000,
    allowProposedApi: true,
    theme: {
      background: "#16171a",
      foreground: "#e4e4e7",
      cursor: "#a1a1aa",
      selectionBackground: "rgba(99, 102, 241, 0.35)",
      black: "#27272a",
      red: "#f87171",
      green: "#4ade80",
      yellow: "#facc15",
      blue: "#60a5fa",
      magenta: "#c084fc",
      cyan: "#22d3ee",
      white: "#f4f4f5",
      brightBlack: "#71717a",
      brightRed: "#fca5a5",
      brightGreen: "#86efac",
      brightYellow: "#fde047",
      brightBlue: "#93c5fd",
      brightMagenta: "#d8b4fe",
      brightCyan: "#67e8f9",
      brightWhite: "#ffffff",
    },
  });

  const fitAddon = new FitAddon();
  const searchAddon = new SearchAddon();
  const webLinksAddon = new WebLinksAddon((event, uri) => {
    // Open links in the adjacent sidebar browser on Cmd/Ctrl+Click (matching T3 Code & spec).
    if (!event.metaKey && !event.ctrlKey) return;
    event.preventDefault();
    void openDesktopWebLink(uri, { fromTerminal: true }).catch(() => {});
  });

  terminal.loadAddon(fitAddon);
  terminal.loadAddon(searchAddon);
  terminal.loadAddon(webLinksAddon);

  // Preserve Crewden global shortcuts (especially Cmd/Ctrl+K chat search, Cmd/Ctrl+F terminal find, Cmd/Ctrl+\ sidebar toggle).
  terminal.attachCustomKeyEventHandler(event => {
    if (event.type !== "keydown") return true;
    const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    const lower = event.key.toLowerCase();

    // Global chat search Cmd/Ctrl+K MUST pass through to Crewden (terminal clear uses Ctrl+L / `clear`).
    if (mod && !event.altKey && !event.shiftKey && lower === "k") {
      return false;
    }
    // Terminal find bar Cmd/Ctrl+F, sidebar toggle Cmd/Ctrl+\, launcher Cmd/Ctrl+T, close Cmd/Ctrl+W, tab numbers Cmd/Ctrl+1~9.
    if (mod && !event.altKey && !event.shiftKey && (lower === "f" || event.key === "\\" || lower === "t" || lower === "w" || /^[1-9]$/.test(event.key))) {
      return false;
    }
    // Undo close non-terminal tab Cmd/Ctrl+Shift+T.
    if (mod && event.shiftKey && !event.altKey && lower === "t") {
      return false;
    }
    // Cycle tabs Ctrl+Tab / Ctrl+Shift+Tab.
    if (event.ctrlKey && !event.metaKey && !event.altKey && event.key === "Tab") {
      return false;
    }
    return true;
  });

  let autoReconnectAttempts = 0;
  let connectSeq = 0;

  const entry: PooledTerminalInstance = {
    tabId: options.tabId,
    containerEl,
    terminal,
    fitAddon,
    searchAddon,
    stream: null,
    meta: {
      sessionId: null,
      cwd: "",
      cwdLabel: "~",
      shellName: isMac ? "zsh" : "pwsh",
      status: "starting",
      exitCode: null,
      errorMessage: null,
      searchMatch: { active: 0, total: 0 },
    },
    listeners: new Set(),
    fitAndSync() {
      try {
        fitAddon.fit();
        if (entry.stream && terminal.cols > 0 && terminal.rows > 0) {
          entry.stream.sendResize(terminal.cols, terminal.rows);
        }
      } catch {
        // Ignore fit attempts while detached or zero-sized.
      }
    },
    focus() {
      terminal.focus();
    },
    find(query: string, direction: "start" | "next" | "prev") {
      if (!query) {
        searchAddon.clearDecorations();
        emitMeta(entry, { searchMatch: { active: 0, total: 0 } });
        return;
      }
      const opts = { decorations: { matchBackground: "#713f12", activeMatchBackground: "#ca8a04", matchOverviewRuler: "#facc15", activeMatchColorOverviewRuler: "#fde047" } };
      if (direction === "prev") {
        searchAddon.findPrevious(query, opts);
      } else {
        searchAddon.findNext(query, opts);
      }
    },
    clearFind() {
      searchAddon.clearDecorations();
      emitMeta(entry, { searchMatch: { active: 0, total: 0 } });
    },
    reconnect() {
      autoReconnectAttempts = 0;
      connectSession(true);
    },
  };

  const connectSession = (isReconnect: boolean) => {
    clearReconnectTimer(options.tabId);
    const attemptSeq = ++connectSeq;
    const prevStream = entry.stream;
    entry.stream = null;
    prevStream?.close();

    emitMeta(entry, {
      status: "starting",
      errorMessage: null,
    });

    // Spawn or re-attach to an existing running PTY for this tab via Desktop host.
    void createDesktopSidebarTerminal({
      tab_id: options.tabId,
      conversation_id: options.conversationId,
      agent_id: options.agentId ?? undefined,
      cols: terminal.cols || 80,
      rows: terminal.rows || 24,
    })
      .then(created => {
        const current = pool.get(options.tabId);
        if (current !== entry || attemptSeq !== connectSeq) {
          // If the tab was closed while create/reconnect was in flight, always tear down the orphaned PTY.
          const replacedBySameSession = current && current.meta.sessionId === created.session_id;
          if (!current || (!isReconnect && !replacedBySameSession)) {
            void closeDesktopSidebarTerminal(created.session_id).catch(() => {});
          }
          return;
        }
        emitMeta(entry, {
          sessionId: created.session_id,
          cwd: created.cwd,
          cwdLabel: created.cwd_label,
          shellName: created.shell_name,
          status: "starting",
          exitCode: null,
          errorMessage: null,
        });
        options.onSessionMetadata?.(entry.meta);

        const stream = new DesktopTerminalStream(created.session_id, created.ticket, {
          onOpen: () => {
            if (pool.get(options.tabId) !== entry || entry.stream !== stream) return;
            autoReconnectAttempts = 0;
            emitMeta(entry, { status: "running", errorMessage: null });
            options.onSessionMetadata?.(entry.meta);
            window.requestAnimationFrame(() => entry.fitAndSync());
          },
          onOutput: data => terminal.write(data),
          onResync: data => {
            terminal.reset();
            if (data) {
              terminal.write(data);
            }
          },
          onExit: exitCode => {
            clearReconnectTimer(options.tabId);
            emitMeta(entry, { status: "exited", exitCode, errorMessage: null });
            options.onSessionMetadata?.(entry.meta);
          },
          onRevoked: () => {
            clearReconnectTimer(options.tabId);
            emitMeta(entry, { status: "exited", exitCode: null, errorMessage: null });
          },
          onError: message => {
            emitMeta(entry, { status: "error", errorMessage: message });
          },
          onDisconnect: () => {
            if (pool.get(options.tabId) !== entry || entry.stream !== stream) return;
            entry.stream = null;
            emitMeta(entry, {
              status: "disconnected",
              errorMessage: null,
            });
            if (autoReconnectAttempts < MAX_AUTO_RECONNECT_ATTEMPTS) {
              const delayMs = AUTO_RECONNECT_DELAYS_MS[autoReconnectAttempts] ?? 1200;
              autoReconnectAttempts += 1;
              const timer = setTimeout(() => {
                reconnectTimers.delete(options.tabId);
                if (pool.get(options.tabId) === entry && entry.meta.status === "disconnected") {
                  connectSession(true);
                }
              }, delayMs);
              reconnectTimers.set(options.tabId, timer);
            }
          },
        });
        entry.stream = stream;
        stream.connect();
      })
      .catch(err => {
        if (pool.get(options.tabId) !== entry || attemptSeq !== connectSeq) return;
        const msg = err instanceof Error ? err.message : isReconnect ? "无法重新连接终端" : "无法启动本机终端";
        emitMeta(entry, {
          status: isReconnect ? "disconnected" : "error",
          errorMessage: msg,
        });
      });
  };

  searchAddon.onDidChangeResults(res => {
    if (!res) {
      emitMeta(entry, { searchMatch: { active: 0, total: 0 } });
      return;
    }
    emitMeta(entry, {
      searchMatch: {
        active: res.resultCount > 0 ? res.resultIndex + 1 : 0,
        total: res.resultCount,
      },
    });
  });

  terminal.open(containerEl);
  terminal.onData(data => {
    entry.stream?.sendInput(data);
  });
  terminal.onResize(({ cols, rows }) => {
    entry.stream?.sendResize(cols, rows);
  });

  pool.set(options.tabId, entry);
  connectSession(false);

  return entry;
}

/** Dispose a single pooled terminal (called on tab close or restart). */
export function disposePooledTerminal(tabId: string): string | null {
  clearReconnectTimer(tabId);
  const entry = pool.get(tabId);
  if (!entry) return null;
  pool.delete(tabId);
  const sessionId = entry.meta.sessionId;
  entry.stream?.close();
  entry.stream = null;
  entry.listeners.clear();
  try {
    entry.terminal.dispose();
  } catch {
    // Ignore disposal errors.
  }
  entry.containerEl.remove();
  return sessionId;
}

/** Dispose all pooled terminals (called on logout / account switch / team switch). */
export function disposeAllPooledTerminals(): void {
  for (const tabId of Array.from(pool.keys())) {
    disposePooledTerminal(tabId);
  }
}

export function getPooledTerminalMeta(tabId: string): PooledTerminalMetadata | null {
  return pool.get(tabId)?.meta ?? null;
}
