import {
  desktopSidebarEventsSocketPath,
  prepareDesktopSidebarEvents,
} from "./desktop-api";
import { isDesktopClient } from "./desktop-context";

export type DesktopSidebarShortcutAction =
  | "find"
  | "focus_address"
  | "reload"
  | "close_tab"
  | "open_launcher"
  | "reopen_closed_tab"
  | "toggle_sidebar"
  | "global_search"
  | "toggle_conversation_list"
  | "toggle_thread_focus"
  | "back"
  | "forward"
  | "zoom_in"
  | "zoom_out"
  | "zoom_reset"
  | "next_tab"
  | "prev_tab"
  | "select_tab_index";

export type DesktopSidebarEvent =
  | {
      type: "nav_state";
      tab_id: string;
      conversation_id: string;
      url?: string;
      title?: string;
      favicon_url?: string | null;
      is_loading?: boolean | null;
      can_go_back?: boolean;
      can_go_forward?: boolean;
      http_status?: number | null;
    }
  | {
      type: "audio_state_changed";
      tab_id: string;
      conversation_id: string;
      is_playing: boolean;
      is_muted: boolean;
    }
  | {
      type: "find_result";
      tab_id: string;
      active: number;
      total: number;
    }
  | {
      type: "download_updated";
      download_id: string;
      tab_id: string;
      file_name: string;
      status: "downloading" | "completed" | "failed" | "cancelled";
      received_bytes: number;
      total_bytes?: number | null;
      error?: string | null;
    }
  | {
      type: "permission_denied";
      tab_id: string;
      conversation_id: string;
      permission: string;
      origin?: string;
    }
  | {
      type: "external_scheme_requested";
      tab_id: string;
      conversation_id: string;
      scheme: string;
      url: string;
    }
  | {
      type: "navigation_blocked";
      tab_id: string;
      conversation_id: string;
      url: string;
      reason: string;
      port?: number;
      scheme?: string;
    }
  | {
      type: "navigation_failed";
      tab_id: string;
      conversation_id: string;
      url: string;
      code?: number;
      message?: string;
      is_loopback?: boolean;
    }
  | {
      type: "new_tab_requested";
      parent_tab_id: string;
      conversation_id: string;
      url: string;
    }
  | {
      type: "crashed";
      tab_id: string;
      conversation_id: string;
      url?: string;
    }
  | {
      type: "shortcut";
      action: DesktopSidebarShortcutAction;
      index?: number;
    }
  | {
      type: "pointer_down";
    }
  | {
      type: "revoked";
      reason?: string;
    };

export interface SidebarViewportBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DesktopSidebarEventsClientOptions {
  onEvent(event: DesktopSidebarEvent): void;
  onRevoked?(): void;
}

/** Persistent loopback WebSocket client bridging native sidebar WebView events and bounds sync. */
export class DesktopSidebarEventsClient {
  private ws: WebSocket | null = null;
  private stopped = false;
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;
  private lastBoundsSig = new Map<string, string>();
  private desiredBounds = new Map<string, { sig: string; payload: Record<string, unknown> }>();
  private lastFocus: boolean | null = null;
  private readonly options: DesktopSidebarEventsClientOptions;

  constructor(options: DesktopSidebarEventsClientOptions) {
    this.options = options;
  }

  start(): void {
    if (!isDesktopClient()) return;
    this.stopped = false;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore already-closed sockets.
      }
      this.ws = null;
    }
    this.lastBoundsSig.clear();
    this.desiredBounds.clear();
  }

  sendBounds(tabId: string, bounds: SidebarViewportBounds): void {
    const x = Math.max(0, Math.round(bounds.x));
    const y = Math.max(0, Math.round(bounds.y));
    const width = Math.max(1, Math.round(bounds.width));
    const height = Math.max(1, Math.round(bounds.height));
    const dpr =
      typeof window !== "undefined" &&
      Number.isFinite(window.devicePixelRatio) &&
      window.devicePixelRatio > 0
        ? Math.round(window.devicePixelRatio * 1000) / 1000
        : 1;
    const sig = `${x},${y},${width},${height}@${dpr}`;
    const payload = { type: "bounds", tab_id: tabId, x, y, width, height };
    // Remember the latest desired rect so a connect/reconnect can replay it even when the
    // caller never sends the same rect again (layout unchanged after an earlier drop).
    this.desiredBounds.set(tabId, { sig, payload });
    if (this.lastBoundsSig.get(tabId) === sig) return;
    // Only cache the signature once the frame actually left the socket; a send attempted
    // while the WebSocket is still connecting/reconnecting must stay retryable.
    if (!this.sendJson(payload)) return;
    this.lastBoundsSig.set(tabId, sig);
  }

  clearCachedBounds(tabId?: string): void {
    if (tabId) {
      this.lastBoundsSig.delete(tabId);
      this.desiredBounds.delete(tabId);
    } else {
      this.lastBoundsSig.clear();
      this.desiredBounds.clear();
    }
  }

  sendSidebarFocus(focused: boolean): void {
    if (this.lastFocus === focused) return;
    this.lastFocus = focused;
    this.sendJson({ type: "sidebar_focus", focused });
  }

  private sendJson(payload: Record<string, unknown>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch {
      // Drop transient send errors; reconnect will resync state.
      return false;
    }
  }

  /** Replay cached focus and the latest bounds for every known tab after the socket opens. */
  private resendAfterOpen(): void {
    if (this.lastFocus !== null) {
      this.sendJson({ type: "sidebar_focus", focused: this.lastFocus });
    }
    for (const [tabId, entry] of this.desiredBounds) {
      if (this.sendJson(entry.payload)) {
        this.lastBoundsSig.set(tabId, entry.sig);
      }
    }
  }

  private async connect(): Promise<void> {
    if (this.stopped || !isDesktopClient()) return;
    try {
      const { ticket } = await prepareDesktopSidebarEvents();
      if (this.stopped) return;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const path = desktopSidebarEventsSocketPath(ticket);
      const ws = new WebSocket(`${proto}//${window.location.host}${path}`);
      this.ws = ws;

      ws.onopen = () => {
        this.reconnectAttempt = 0;
        this.resendAfterOpen();
      };

      ws.onmessage = (ev) => {
        if (typeof ev.data !== "string") return;
        try {
          const parsed = JSON.parse(ev.data) as DesktopSidebarEvent;
          if (!parsed || typeof parsed.type !== "string") return;
          if (parsed.type === "revoked") {
            this.stopped = true;
            this.options.onRevoked?.();
            ws.close();
            return;
          }
          this.options.onEvent(parsed);
        } catch {
          // Ignore malformed control frames.
        }
      };

      ws.onclose = () => {
        if (this.ws === ws) {
          this.ws = null;
        }
        this.scheduleReconnect();
      };

      ws.onerror = () => {
        try {
          ws.close();
        } catch {
          // Ignore close errors.
        }
      };
    } catch {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) return;
    const delay = Math.min(5000, 300 * 2 ** Math.min(this.reconnectAttempt, 4));
    this.reconnectAttempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }
}
