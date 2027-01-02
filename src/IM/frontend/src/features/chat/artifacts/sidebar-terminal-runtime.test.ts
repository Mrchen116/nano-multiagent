import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as desktopApi from "../../../desktop/desktop-api";

const mockTerminalWrites: string[] = [];
const pendingWriteCallbacks: Array<() => void> = [];
let holdWriteCallbacks = false;
let throwOnNextWrite = false;
const mockTerminalReset = vi.fn();
const mockTerminalDispose = vi.fn();

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    loadAddon() {}
    attachCustomKeyEventHandler() {}
    open() {}
    onData() {}
    onResize() {}
    focus() {}
    write(data: string, callback?: () => void) {
      if (throwOnNextWrite) {
        throwOnNextWrite = false;
        throw new Error("write data discarded, use flow control to avoid losing data");
      }
      mockTerminalWrites.push(data);
      if (callback) {
        if (holdWriteCallbacks) {
          pendingWriteCallbacks.push(callback);
        } else {
          callback();
        }
      }
    }
    reset() {
      mockTerminalReset();
    }
    dispose() {
      mockTerminalDispose();
    }
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));

vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class {
    onDidChangeResults() {}
    findNext() {}
    findPrevious() {}
    clearDecorations() {}
  },
}));

vi.mock("@xterm/addon-web-links", () => ({
  WebLinksAddon: class {},
}));

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readonly url: string;
  readyState = FakeWebSocket.CONNECTING;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((ev: { code: number; reason: string; wasClean: boolean }) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(payload: string) {
    this.sent.push(payload);
  }
  close() {
    this.readyState = FakeWebSocket.CLOSED;
  }

  emitOpen() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  emitMessage(payload: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  emitClose(code = 1000, wasClean = true) {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason: "", wasClean });
  }
}

describe("sidebar-terminal-runtime reconnect, resync, and orphan teardown", () => {
  const originalWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    vi.useFakeTimers();
    FakeWebSocket.instances = [];
    mockTerminalWrites.length = 0;
    pendingWriteCallbacks.length = 0;
    holdWriteCallbacks = false;
    throwOnNextWrite = false;
    mockTerminalReset.mockClear();
    mockTerminalDispose.mockClear();
    vi.stubGlobal("WebSocket", FakeWebSocket as unknown as typeof WebSocket);
  });

  afterEach(async () => {
    const runtime = await import("./sidebar-terminal-runtime");
    runtime.disposeAllPooledTerminals();
    vi.useRealTimers();
    vi.stubGlobal("WebSocket", originalWebSocket);
    vi.restoreAllMocks();
  });

  it("handles resync, bounded auto-reconnect backoff, and manual reconnect without killing the session", async () => {
    const runtime = await import("./sidebar-terminal-runtime");
    let ticketSeq = 0;
    const createSpy = vi.spyOn(desktopApi, "createDesktopSidebarTerminal").mockImplementation(async () => ({
      session_id: "term-live-1",
      ticket: `tkt-${++ticketSeq}`,
      cwd: "/tmp",
      cwd_label: "/tmp",
      shell_name: "zsh",
    }));
    const closeSpy = vi.spyOn(desktopApi, "closeDesktopSidebarTerminal").mockResolvedValue({ ok: true });

    const entry = runtime.ensurePooledTerminal({
      tabId: "tab-rt-1",
      conversationId: "conv-1",
    });

    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    FakeWebSocket.instances[0]!.emitOpen();
    expect(entry.meta.status).toBe("running");

    // Server resync frame resets xterm, writes inline dim omission line before replayed snapshot.
    FakeWebSocket.instances[0]!.emitMessage({ type: "resync", data: "replayed-buffer", skipped: 4 });
    expect(mockTerminalReset).toHaveBeenCalledTimes(1);
    expect(mockTerminalWrites).toEqual([
      `${runtime.TERMINAL_RESYNC_OMITTED_LINE}\r\n`,
      "replayed-buffer",
    ]);

    // Clean disconnect enters disconnected state and schedules auto-reconnect #1 at 350ms.
    FakeWebSocket.instances[0]!.emitClose(1000, true);
    expect(entry.meta.status).toBe("disconnected");
    expect(createSpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(350);
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    // Auto-reconnect #1 fails -> schedules auto-reconnect #2 at 1200ms.
    FakeWebSocket.instances[1]!.emitClose(1006, false);
    expect(entry.meta.status).toBe("disconnected");

    await vi.advanceTimersByTimeAsync(1200);
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(3));
    // Auto-reconnect #2 fails -> stays disconnected with no unbounded loop.
    FakeWebSocket.instances[2]!.emitClose(1006, false);
    expect(entry.meta.status).toBe("disconnected");
    await vi.advanceTimersByTimeAsync(5000);
    expect(createSpy).toHaveBeenCalledTimes(3);

    // Manual reconnect re-attaches cleanly and restores running state.
    entry.reconnect();
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(4));
    FakeWebSocket.instances[3]!.emitOpen();
    expect(entry.meta.status).toBe("running");
    expect(closeSpy).not.toHaveBeenCalled();
  });

  it("closes an orphaned PTY session if the tab is disposed while a reconnect request is in flight", async () => {
    const runtime = await import("./sidebar-terminal-runtime");
    let resolveReconnect!: (v: Awaited<ReturnType<typeof desktopApi.createDesktopSidebarTerminal>>) => void;
    vi.spyOn(desktopApi, "createDesktopSidebarTerminal")
      .mockResolvedValueOnce({
        session_id: "term-old",
        ticket: "tkt-1",
        cwd: "/tmp",
        cwd_label: "/tmp",
        shell_name: "zsh",
      })
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveReconnect = resolve;
          }),
      );
    const closeSpy = vi.spyOn(desktopApi, "closeDesktopSidebarTerminal").mockResolvedValue({ ok: true });

    const entry = runtime.ensurePooledTerminal({
      tabId: "tab-rt-orphan",
      conversationId: "conv-1",
    });
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    FakeWebSocket.instances[0]!.emitOpen();
    FakeWebSocket.instances[0]!.emitClose(1000, true);

    // Trigger manual reconnect and dispose tab before the HTTP response resolves.
    entry.reconnect();
    runtime.disposePooledTerminal("tab-rt-orphan");

    resolveReconnect({
      session_id: "term-orphaned-new",
      ticket: "tkt-2",
      cwd: "/tmp",
      cwd_label: "/tmp",
      shell_name: "zsh",
    });
    await vi.waitFor(() => expect(closeSpy).toHaveBeenCalledWith("term-orphaned-new"));
  });

  it("applies xterm write-callback high/low watermarks and writes inline dim omission markers without banners", async () => {
    const runtime = await import("./sidebar-terminal-runtime");
    holdWriteCallbacks = true;
    vi.spyOn(desktopApi, "createDesktopSidebarTerminal").mockResolvedValue({
      session_id: "term-flow-1",
      ticket: "tkt-flow-1",
      cwd: "/tmp",
      cwd_label: "/tmp",
      shell_name: "zsh",
      reattached: false,
    });

    const entry = runtime.ensurePooledTerminal({
      tabId: "tab-flow-1",
      conversationId: "conv-1",
    });
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const ws = FakeWebSocket.instances[0]!;
    ws.emitOpen();

    // Burst output above high watermark triggers pause, slices chunks, and writes no omission line under normal backpressure.
    const burst = "A".repeat(runtime.TERMINAL_HIGH_WATERMARK_CHARS + 128 * 1024);
    ws.emitMessage({ type: "output", data: burst });
    expect(ws.sent).toContain(JSON.stringify({ type: "pause" }));
    expect(mockTerminalWrites.every(chunk => chunk.length <= runtime.TERMINAL_WRITE_CHUNK_CHARS)).toBe(true);
    expect(mockTerminalWrites).not.toContain(runtime.TERMINAL_QUEUE_OMITTED_LINE);

    // Overflowing frontend staging queue beyond TERMINAL_MAX_QUEUE_CHARS coalesces into one dim inline separator.
    const overflowChunk = "B".repeat(runtime.TERMINAL_MAX_QUEUE_CHARS);
    ws.emitMessage({ type: "output", data: overflowChunk });
    ws.emitMessage({ type: "output", data: "tail-after-overflow" });
    while (pendingWriteCallbacks.length > 0) {
      pendingWriteCallbacks.shift()!();
    }
    expect(ws.sent).toContain(JSON.stringify({ type: "resume" }));
    expect(entry.meta.truncatedCount).toBeGreaterThan(0);
    expect(mockTerminalWrites.filter(w => w === runtime.TERMINAL_QUEUE_OMITTED_LINE)).toHaveLength(1);

    // Server resync with skipped > 0 writes dim inline separator before replayed data (and no extra blank line if empty).
    mockTerminalWrites.length = 0;
    ws.emitMessage({ type: "resync", data: "replayed", skipped: 6 });
    while (pendingWriteCallbacks.length > 0) {
      pendingWriteCallbacks.shift()!();
    }
    expect(mockTerminalWrites).toEqual([
      `${runtime.TERMINAL_RESYNC_OMITTED_LINE}\r\n`,
      "replayed",
    ]);

    mockTerminalWrites.length = 0;
    ws.emitMessage({ type: "resync", data: "", skipped: 2 });
    while (pendingWriteCallbacks.length > 0) {
      pendingWriteCallbacks.shift()!();
    }
    expect(mockTerminalWrites).toEqual([runtime.TERMINAL_RESYNC_OMITTED_LINE]);

    // Defensive guard: if xterm ever throws on write, record truncation and emit inline notice on next write.
    const prevCount = entry.meta.truncatedCount;
    throwOnNextWrite = true;
    ws.emitMessage({ type: "output", data: "overflow-chunk" });
    expect(entry.meta.truncatedCount).toBe(prevCount + 1);
  });

  it("protects shared sessions on stale reattached responses while closing leaked stale new sessions", async () => {
    const runtime = await import("./sidebar-terminal-runtime");
    type CreateReply = Awaited<ReturnType<typeof desktopApi.createDesktopSidebarTerminal>>;
    const pending: Array<(reply: CreateReply) => void> = [];
    const createSpy = vi.spyOn(desktopApi, "createDesktopSidebarTerminal").mockImplementation(
      () =>
        new Promise(resolve => {
          pending.push(resolve);
        }),
    );
    const closeSpy = vi.spyOn(desktopApi, "closeDesktopSidebarTerminal").mockResolvedValue({ ok: true });

    // 1. Initial connect in flight; user triggers restart() -> sends force_new: true.
    const entry = runtime.ensurePooledTerminal({
      tabId: "tab-own-1",
      conversationId: "conv-1",
    });
    expect(createSpy).toHaveBeenCalledTimes(1);
    entry.restart();
    expect(createSpy).toHaveBeenCalledTimes(2);
    expect(createSpy.mock.calls[1]?.[0]).toMatchObject({ tab_id: "tab-own-1", force_new: true });

    // Restart finishes first with session S2.
    pending[1]!({
      session_id: "term-s2",
      ticket: "tkt-s2",
      cwd: "/tmp",
      cwd_label: "/tmp",
      shell_name: "zsh",
      reattached: false,
    });
    await vi.waitFor(() => expect(entry.meta.sessionId).toBe("term-s2"));

    // Late initial create resolves as reattached to S2 -> MUST NOT close S2!
    pending[0]!({
      session_id: "term-s2",
      ticket: "tkt-stale",
      cwd: "/tmp",
      cwd_label: "/tmp",
      shell_name: "zsh",
      reattached: true,
    });
    await Promise.resolve();
    expect(closeSpy).not.toHaveBeenCalled();

    // 2. Two overlapping reconnects: stale reconnect spawned a distinct new session S3 -> MUST close S3!
    entry.reconnect();
    entry.reconnect();
    expect(pending).toHaveLength(4);
    pending[3]!({
      session_id: "term-s4",
      ticket: "tkt-s4",
      cwd: "/tmp",
      cwd_label: "/tmp",
      shell_name: "zsh",
      reattached: false,
    });
    await vi.waitFor(() => expect(entry.meta.sessionId).toBe("term-s4"));

    pending[2]!({
      session_id: "term-s3-leaked",
      ticket: "tkt-s3",
      cwd: "/tmp",
      cwd_label: "/tmp",
      shell_name: "zsh",
      reattached: false,
    });
    await vi.waitFor(() => expect(closeSpy).toHaveBeenCalledWith("term-s3-leaked"));
    expect(closeSpy).not.toHaveBeenCalledWith("term-s4");
  });
});
