import { desktopSidebarTerminalSocketPath } from "./desktop-api";

export interface DesktopTerminalDisconnectInfo {
  code: number;
  reason: string;
  wasClean: boolean;
  hadError: boolean;
}

export interface DesktopTerminalStreamCallbacks {
  onOpen?(): void;
  onOutput(data: string): void;
  onResync?(data: string, skipped?: number): void;
  onExit(exitCode: number | null): void;
  onRevoked(): void;
  onError(message: string): void;
  onDisconnect?(info: DesktopTerminalDisconnectInfo): void;
}

type StreamConnectionState = "idle" | "connecting" | "open" | "closed";

/** Bidirectional loopback WebSocket client for a single Desktop local PTY terminal session. */
export class DesktopTerminalStream {
  private ws: WebSocket | null = null;
  private state: StreamConnectionState = "idle";
  private closed = false;
  private sawTerminalState = false;
  private paused = false;
  private pendingFlowControl: "pause" | "resume" | null = null;
  private readonly sessionId: string;
  private readonly ticket: string;
  private readonly callbacks: DesktopTerminalStreamCallbacks;
  private pendingInput: string[] = [];
  private pendingResize: { cols: number; rows: number } | null = null;

  constructor(sessionId: string, ticket: string, callbacks: DesktopTerminalStreamCallbacks) {
    this.sessionId = sessionId;
    this.ticket = ticket;
    this.callbacks = callbacks;
  }

  connect(): void {
    if (this.closed || this.state === "connecting" || this.state === "open") return;
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const path = desktopSidebarTerminalSocketPath({ ticket: this.ticket, session_id: this.sessionId });
    const ws = new WebSocket(`${proto}//${window.location.host}${path}`);
    this.ws = ws;
    this.state = "connecting";
    let hadError = false;

    ws.onopen = () => {
      if (this.closed || this.ws !== ws) return;
      this.state = "open";
      this.callbacks.onOpen?.();
      if (this.pendingResize) {
        const { cols, rows } = this.pendingResize;
        this.pendingResize = null;
        this.sendResize(cols, rows);
      }
      if (this.pendingInput.length > 0) {
        const queued = this.pendingInput.splice(0, this.pendingInput.length);
        for (const chunk of queued) {
          this.sendInput(chunk);
        }
      }
      if (this.pendingFlowControl) {
        const desired = this.pendingFlowControl;
        this.pendingFlowControl = null;
        this.sendControlFrame(desired);
      }
    };

    ws.onmessage = (event) => {
      if (this.closed || this.ws !== ws || typeof event.data !== "string") return;
      let msg: {
        type: string;
        data?: string;
        skipped?: number;
        exit_code?: number | null;
        message?: string;
      };
      try {
        msg = JSON.parse(event.data) as typeof msg;
      } catch {
        // Ignore malformed JSON control frames only; never swallow business callback exceptions.
        return;
      }
      if (msg.type === "output" && typeof msg.data === "string") {
        this.callbacks.onOutput(msg.data);
      } else if (msg.type === "resync" && typeof msg.data === "string") {
        const skipped = typeof msg.skipped === "number" && Number.isFinite(msg.skipped) ? msg.skipped : undefined;
        if (this.callbacks.onResync) {
          this.callbacks.onResync(msg.data, skipped);
        } else {
          this.callbacks.onOutput(msg.data);
        }
      } else if (msg.type === "exit") {
        this.sawTerminalState = true;
        this.callbacks.onExit(typeof msg.exit_code === "number" ? msg.exit_code : null);
      } else if (msg.type === "revoked") {
        this.closed = true;
        this.sawTerminalState = true;
        this.state = "closed";
        this.paused = false;
        this.pendingFlowControl = null;
        this.pendingInput = [];
        this.pendingResize = null;
        this.callbacks.onRevoked();
        ws.close();
      } else if (msg.type === "error" && typeof msg.message === "string") {
        this.callbacks.onError(msg.message);
      }
    };

    ws.onerror = () => {
      if (this.closed || this.ws !== ws) return;
      hadError = true;
      if (!this.callbacks.onDisconnect) {
        this.callbacks.onError("终端连接中断");
      }
    };

    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.state = "closed";
      this.paused = false;
      this.pendingFlowControl = null;
      // Never retain unconfirmed user input across a disconnected socket.
      this.pendingInput = [];
      this.pendingResize = null;
      if (!this.closed && !this.sawTerminalState) {
        if (this.callbacks.onDisconnect) {
          this.callbacks.onDisconnect({
            code: event.code,
            reason: event.reason,
            wasClean: event.wasClean,
            hadError,
          });
        } else if (!hadError) {
          this.callbacks.onError("终端连接已断开");
        }
      }
    };
  }

  sendInput(data: string): void {
    if (this.closed || this.state === "closed" || this.state === "idle") return;
    if (this.state === "connecting") {
      this.pendingInput.push(data);
      return;
    }
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify({ type: "input", data }));
    } catch {
      // Ignore closed socket writes.
    }
  }

  sendResize(cols: number, rows: number): void {
    if (this.closed || this.state === "closed" || this.state === "idle") return;
    const normalized = { cols: Math.max(10, Math.round(cols)), rows: Math.max(4, Math.round(rows)) };
    if (this.state === "connecting") {
      this.pendingResize = normalized;
      return;
    }
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify({ type: "resize", cols: normalized.cols, rows: normalized.rows }));
    } catch {
      // Ignore closed socket writes.
    }
  }

  /** Request backend PTY reader backpressure while xterm write queue is above high watermark. */
  pause(): void {
    if (this.closed || this.state === "closed" || this.state === "idle" || this.paused) return;
    this.paused = true;
    if (this.state === "connecting") {
      this.pendingFlowControl = "pause";
      return;
    }
    this.sendControlFrame("pause");
  }

  /** Resume backend PTY reader once xterm write queue drains below low watermark. */
  resume(): void {
    if (this.closed || this.state === "closed" || this.state === "idle" || !this.paused) return;
    this.paused = false;
    if (this.state === "connecting") {
      this.pendingFlowControl = "resume";
      return;
    }
    this.sendControlFrame("resume");
  }

  private sendControlFrame(type: "pause" | "resume"): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify({ type }));
    } catch {
      // Ignore closed socket writes.
    }
  }

  close(): void {
    this.closed = true;
    this.state = "closed";
    this.paused = false;
    this.pendingFlowControl = null;
    this.pendingInput = [];
    this.pendingResize = null;
    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      try {
        socket.close();
      } catch {
        // Ignore already-closed sockets.
      }
    }
  }
}
