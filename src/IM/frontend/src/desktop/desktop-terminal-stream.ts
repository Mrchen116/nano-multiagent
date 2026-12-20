import { desktopSidebarTerminalSocketPath } from "./desktop-api";

export interface DesktopTerminalStreamCallbacks {
  onOutput(data: string): void;
  onExit(exitCode: number | null): void;
  onRevoked(): void;
  onError(message: string): void;
}

/** Bidirectional loopback WebSocket client for a single Desktop local PTY terminal session. */
export class DesktopTerminalStream {
  private ws: WebSocket | null = null;
  private closed = false;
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
    if (this.closed) return;
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const path = desktopSidebarTerminalSocketPath({ ticket: this.ticket, session_id: this.sessionId });
    const ws = new WebSocket(`${proto}//${window.location.host}${path}`);
    this.ws = ws;

    ws.onopen = () => {
      if (this.closed || this.ws !== ws) return;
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
    };

    ws.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      try {
        const msg = JSON.parse(event.data) as {
          type: string;
          data?: string;
          exit_code?: number | null;
          message?: string;
        };
        if (msg.type === "output" && typeof msg.data === "string") {
          this.callbacks.onOutput(msg.data);
        } else if (msg.type === "exit") {
          this.callbacks.onExit(typeof msg.exit_code === "number" ? msg.exit_code : null);
        } else if (msg.type === "revoked") {
          this.closed = true;
          this.callbacks.onRevoked();
          ws.close();
        } else if (msg.type === "error" && typeof msg.message === "string") {
          this.callbacks.onError(msg.message);
        }
      } catch {
        // Ignore malformed control frames.
      }
    };

    ws.onerror = () => {
      if (!this.closed) {
        this.callbacks.onError("终端连接中断");
      }
    };

    ws.onclose = () => {
      if (this.ws === ws) {
        this.ws = null;
      }
    };
  }

  sendInput(data: string): void {
    if (this.closed) return;
    if (!this.ws || this.ws.readyState === WebSocket.CONNECTING) {
      this.pendingInput.push(data);
      return;
    }
    if (this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify({ type: "input", data }));
    } catch {
      // Ignore closed socket writes.
    }
  }

  sendResize(cols: number, rows: number): void {
    if (this.closed) return;
    const normalized = { cols: Math.max(10, Math.round(cols)), rows: Math.max(4, Math.round(rows)) };
    if (!this.ws || this.ws.readyState === WebSocket.CONNECTING) {
      this.pendingResize = normalized;
      return;
    }
    if (this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify({ type: "resize", cols: normalized.cols, rows: normalized.rows }));
    } catch {
      // Ignore closed socket writes.
    }
  }

  close(): void {
    this.closed = true;
    this.pendingInput = [];
    this.pendingResize = null;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore already-closed sockets.
      }
      this.ws = null;
    }
  }
}
