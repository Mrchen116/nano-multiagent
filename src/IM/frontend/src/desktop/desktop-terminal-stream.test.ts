import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopTerminalStream } from "./desktop-terminal-stream";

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

  send(payload: string): void {
    this.sent.push(payload);
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason, wasClean: true });
  }

  emitOpen(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  emitMessage(payload: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  emitClose(code = 1000, reason = "", wasClean = true): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason, wasClean });
  }
}

describe("DesktopTerminalStream lifecycle, resync, and disconnect hygiene", () => {
  const originalWebSocket = globalThis.WebSocket;

  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeWebSocket as unknown as typeof WebSocket);
  });

  afterEach(() => {
    vi.stubGlobal("WebSocket", originalWebSocket);
    vi.restoreAllMocks();
  });

  it("flushes connecting-state input on open, dispatches resync, and notifies clean close without buffering post-close input", () => {
    const onOpen = vi.fn();
    const onOutput = vi.fn();
    const onResync = vi.fn();
    const onExit = vi.fn();
    const onRevoked = vi.fn();
    const onError = vi.fn();
    const onDisconnect = vi.fn();

    const stream = new DesktopTerminalStream("term-1", "tkt-1", {
      onOpen,
      onOutput,
      onResync,
      onExit,
      onRevoked,
      onError,
      onDisconnect,
    });
    stream.connect();
    const ws = FakeWebSocket.instances[0]!;

    // Input and resize queued while CONNECTING flush once OPEN.
    stream.sendResize(120, 40);
    stream.sendInput("ls\n");
    expect(ws.sent).toHaveLength(0);

    ws.emitOpen();
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(ws.sent).toEqual([
      JSON.stringify({ type: "resize", cols: 120, rows: 40 }),
      JSON.stringify({ type: "input", data: "ls\n" }),
    ]);

    // Output and resync route to distinct callbacks.
    ws.emitMessage({ type: "output", data: "hello" });
    ws.emitMessage({ type: "resync", data: "full-replay", skipped: 3 });
    expect(onOutput).toHaveBeenCalledWith("hello");
    expect(onResync).toHaveBeenCalledWith("full-replay");

    // Clean close MUST invoke onDisconnect and MUST NOT accept further input buffering.
    ws.emitClose(1000, "normal", true);
    expect(onDisconnect).toHaveBeenCalledWith({
      code: 1000,
      reason: "normal",
      wasClean: true,
      hadError: false,
    });

    stream.sendInput("should-drop");
    stream.sendResize(80, 24);
    expect((stream as unknown as { pendingInput: string[] }).pendingInput).toEqual([]);
    expect((stream as unknown as { pendingResize: unknown }).pendingResize).toBeNull();
  });

  it("does not emit onDisconnect when socket closes after shell exit or session revocation", () => {
    const onExit = vi.fn();
    const onDisconnect = vi.fn();
    const stream = new DesktopTerminalStream("term-2", "tkt-2", {
      onOutput: vi.fn(),
      onExit,
      onRevoked: vi.fn(),
      onError: vi.fn(),
      onDisconnect,
    });
    stream.connect();
    const ws = FakeWebSocket.instances[0]!;
    ws.emitOpen();
    ws.emitMessage({ type: "exit", exit_code: 0 });
    ws.emitClose(1000, "", true);

    expect(onExit).toHaveBeenCalledWith(0);
    expect(onDisconnect).not.toHaveBeenCalled();
  });
});
