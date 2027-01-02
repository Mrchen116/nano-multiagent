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
  truncatedCount: number;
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
  restart(): void;
}

const MAX_AUTO_RECONNECT_ATTEMPTS = 2;
const AUTO_RECONNECT_DELAYS_MS = [350, 1200];

/** Safe single-write slice size so xterm parses output incrementally without frame freezes. */
export const TERMINAL_WRITE_CHUNK_CHARS = 64 * 1024;
/** Pause backend PTY reads well before xterm 6's 50 MiB WriteBuffer discard threshold. */
export const TERMINAL_HIGH_WATERMARK_CHARS = 2 * 1024 * 1024;
/** Resume backend PTY reads once xterm write callbacks drain below this watermark. */
export const TERMINAL_LOW_WATERMARK_CHARS = 512 * 1024;
/** Upper bound on frontend staging buffer during pause RTT; older chunks are visibly omitted. */
export const TERMINAL_MAX_QUEUE_CHARS = 8 * 1024 * 1024;
/** Dim inline ANSI separator written before replayed output when server resync skipped frames. */
export const TERMINAL_RESYNC_OMITTED_LINE = "\x1b[2m── Earlier output omitted due to high throughput ──\x1b[0m";
/** Dim inline ANSI separator written once per frontend queue overflow discontinuity. */
export const TERMINAL_QUEUE_OMITTED_LINE = "\r\n\x1b[2m── Output omitted due to high throughput ──\x1b[0m\r\n";

function sliceTerminalChunks(data: string, chunkChars: number): string[] {
  if (data.length <= chunkChars) return [data];
  const chunks: string[] = [];
  let offset = 0;
  while (offset < data.length) {
    let end = Math.min(offset + chunkChars, data.length);
    // Avoid splitting a UTF-16 surrogate pair across chunk boundaries.
    if (end < data.length && end > offset + 1) {
      const lastCode = data.charCodeAt(end - 1);
      if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
        end -= 1;
      }
    }
    chunks.push(data.slice(offset, end));
    offset = end;
  }
  return chunks;
}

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
  forceNew?: boolean;
  onSessionMetadata?(meta: PooledTerminalMetadata): void;
}): PooledTerminalInstance {
  const existing = pool.get(options.tabId);
  if (existing) {
    if (options.forceNew) {
      existing.restart();
    }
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
  let writeGeneration = 0;
  let pendingXtermChars = 0;
  let queuedChars = 0;
  let flowPaused = false;
  let overflowNoticeQueued = false;
  const queuedChunks: string[] = [];

  const resetWritePipeline = () => {
    writeGeneration += 1;
    queuedChunks.length = 0;
    queuedChars = 0;
    pendingXtermChars = 0;
    overflowNoticeQueued = false;
    if (flowPaused) {
      flowPaused = false;
      entry.stream?.resume();
    }
  };

  const recordTruncation = (count: number) => {
    if (count <= 0) return;
    emitMeta(entry, { truncatedCount: entry.meta.truncatedCount + count });
  };

  const updateFlowControl = () => {
    const totalPending = pendingXtermChars + queuedChars;
    if (!flowPaused && totalPending >= TERMINAL_HIGH_WATERMARK_CHARS) {
      flowPaused = true;
      entry.stream?.pause();
    } else if (flowPaused && totalPending <= TERMINAL_LOW_WATERMARK_CHARS) {
      flowPaused = false;
      entry.stream?.resume();
    }
  };

  const writeChunkToXterm = (chunk: string, isSystemNotice = false): boolean => {
    pendingXtermChars += chunk.length;
    const gen = writeGeneration;
    const chunkLen = chunk.length;
    try {
      terminal.write(chunk, () => {
        if (gen !== writeGeneration || pool.get(options.tabId) !== entry) return;
        pendingXtermChars = Math.max(0, pendingXtermChars - chunkLen);
        pumpWriteQueue();
        updateFlowControl();
      });
      return true;
    } catch {
      // Guard against xterm WriteBuffer overflow: surface inline omission notice instead of silent loss.
      pendingXtermChars = Math.max(0, pendingXtermChars - chunkLen);
      if (!isSystemNotice) {
        recordTruncation(1);
        overflowNoticeQueued = true;
      }
      return false;
    }
  };

  const pumpWriteQueue = () => {
    while (
      (overflowNoticeQueued || queuedChunks.length > 0) &&
      pendingXtermChars < TERMINAL_HIGH_WATERMARK_CHARS
    ) {
      if (overflowNoticeQueued) {
        overflowNoticeQueued = false;
        if (!writeChunkToXterm(TERMINAL_QUEUE_OMITTED_LINE, true)) {
          break;
        }
        continue;
      }
      const chunk = queuedChunks.shift()!;
      queuedChars = Math.max(0, queuedChars - chunk.length);
      writeChunkToXterm(chunk, false);
    }
    updateFlowControl();
  };

  const enqueueOutput = (data: string) => {
    if (!data) return;
    const pieces = sliceTerminalChunks(data, TERMINAL_WRITE_CHUNK_CHARS);
    for (const piece of pieces) {
      queuedChunks.push(piece);
      queuedChars += piece.length;
    }
    let dropped = 0;
    while (queuedChars > TERMINAL_MAX_QUEUE_CHARS && queuedChunks.length > 1) {
      const evicted = queuedChunks.shift()!;
      queuedChars = Math.max(0, queuedChars - evicted.length);
      dropped += 1;
    }
    if (dropped > 0) {
      recordTruncation(dropped);
      overflowNoticeQueued = true;
    }
    pumpWriteQueue();
  };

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
      truncatedCount: 0,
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
      connectSession({ isReconnect: true, forceNew: false });
    },
    restart() {
      autoReconnectAttempts = 0;
      resetWritePipeline();
      terminal.reset();
      emitMeta(entry, {
        sessionId: null,
        exitCode: null,
        errorMessage: null,
        truncatedCount: 0,
        status: "starting",
      });
      connectSession({ isReconnect: false, forceNew: true });
    },
  };

  const connectSession = ({ isReconnect, forceNew }: { isReconnect: boolean; forceNew: boolean }) => {
    clearReconnectTimer(options.tabId);
    const attemptSeq = ++connectSeq;
    const prevStream = entry.stream;
    entry.stream = null;
    flowPaused = false;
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
      ...(forceNew ? { force_new: true } : {}),
    })
      .then(created => {
        const current = pool.get(options.tabId);
        if (current !== entry || attemptSeq !== connectSeq) {
          // Tear down stale responses ONLY when they actually spawned a fresh backend PTY
          // (`!created.reattached`) or the tab itself has been disposed (`!current`), and never
          // kill a session already adopted by the active pooled entry.
          const adoptedByCurrent = current != null && current.meta.sessionId === created.session_id;
          if (!adoptedByCurrent && (!created.reattached || !current)) {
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
          onOutput: data => {
            if (pool.get(options.tabId) !== entry || entry.stream !== stream) return;
            enqueueOutput(data);
          },
          onResync: (data, skipped) => {
            if (pool.get(options.tabId) !== entry || entry.stream !== stream) return;
            resetWritePipeline();
            terminal.reset();
            const hasSkipped = typeof skipped === "number" && skipped > 0;
            if (hasSkipped) {
              recordTruncation(skipped);
              enqueueOutput(data ? `${TERMINAL_RESYNC_OMITTED_LINE}\r\n` : TERMINAL_RESYNC_OMITTED_LINE);
            }
            if (data) {
              enqueueOutput(data);
            } else if (!hasSkipped) {
              updateFlowControl();
            }
          },
          onExit: exitCode => {
            if (pool.get(options.tabId) !== entry || entry.stream !== stream) return;
            clearReconnectTimer(options.tabId);
            emitMeta(entry, { status: "exited", exitCode, errorMessage: null });
            options.onSessionMetadata?.(entry.meta);
          },
          onRevoked: () => {
            if (pool.get(options.tabId) !== entry || entry.stream !== stream) return;
            clearReconnectTimer(options.tabId);
            emitMeta(entry, { status: "exited", exitCode: null, errorMessage: null });
          },
          onError: message => {
            if (pool.get(options.tabId) !== entry || entry.stream !== stream) return;
            emitMeta(entry, { status: "error", errorMessage: message });
          },
          onDisconnect: () => {
            if (pool.get(options.tabId) !== entry || entry.stream !== stream) return;
            entry.stream = null;
            flowPaused = false;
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
                  connectSession({ isReconnect: true, forceNew: false });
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
  connectSession({ isReconnect: false, forceNew: Boolean(options.forceNew) });

  return entry;
}

/** Atomically restart a pooled terminal with `force_new: true` without leaking or reusing an in-flight shell. */
export function restartPooledTerminal(tabId: string): boolean {
  const entry = pool.get(tabId);
  if (!entry) return false;
  entry.restart();
  return true;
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
