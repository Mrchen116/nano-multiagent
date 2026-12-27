import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as desktopApi from "../../../desktop/desktop-api";

const mockTerminalWrites: string[] = [];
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
    write(data: string) {
      mockTerminalWrites.push(data);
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
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((ev: { code: number; reason: string; wasClean: boolean }) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send() {}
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

    // Server resync frame resets xterm and replays snapshot cleanly.
    FakeWebSocket.instances[0]!.emitMessage({ type: "resync", data: "replayed-buffer", skipped: 4 });
    expect(mockTerminalReset).toHaveBeenCalledTimes(1);
    expect(mockTerminalWrites).toEqual(["replayed-buffer"]);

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
});
