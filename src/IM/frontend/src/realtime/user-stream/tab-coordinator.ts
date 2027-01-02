import type { UserStreamConnectionStatus, UserStreamEvent, UserStreamSync } from "./user-stream-runtime";

/** Minimal BroadcastChannel contract used by multi-tab user stream sharing. */
export interface TabChannel {
  postMessage(message: unknown): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  close(): void;
}

/** Minimal Web Locks contract used for deterministic leader election and instant failover. */
export interface TabLockManager {
  request<T>(
    name: string,
    options: { ifAvailable?: boolean; signal?: AbortSignal },
    callback: (lock: unknown | null) => Promise<T> | T,
  ): Promise<T>;
}

/** Pluggable multi-tab coordination primitives scoped per origin, workspace storageKey, and userId. */
export interface TabCoordinationProvider {
  createChannel(name: string): TabChannel;
  locks: TabLockManager;
  getScopeKey(userId: string): string;
}

export type TabStreamMessage =
  | {
      type: "leader_hello";
      scopeKey: string;
      leaderId: string;
      status: UserStreamConnectionStatus;
      continuousAccount: string | null;
      cursor: number;
    }
  | {
      type: "admission";
      scopeKey: string;
      leaderId: string;
      admitted: boolean;
    }
  | {
      type: "leader_state";
      admitted?: boolean;
      scopeKey: string;
      leaderId: string;
      targetTabId?: string;
      status: UserStreamConnectionStatus;
      continuousAccount: string | null;
      cursor: number;
    }
  | {
      type: "status";
      scopeKey: string;
      leaderId: string;
      status: UserStreamConnectionStatus;
      continuousAccount: string | null;
      cursor?: number;
    }
  | {
      type: "event";
      scopeKey: string;
      leaderId: string;
      event: UserStreamEvent;
    }
  | {
      type: "resync";
      scopeKey: string;
      leaderId: string;
      reason?: string;
      snapshot: UserStreamSync;
    }
  | {
      type: "membership_changed";
      scopeKey: string;
      leaderId: string;
    }
  | {
      type: "follower_hello";
      scopeKey: string;
      tabId: string;
      cursor: number;
    }
  | {
      type: "retry_now";
      scopeKey: string;
      tabId: string;
    }
  | {
      type: "probe_liveness";
      scopeKey: string;
      tabId: string;
    }
  | {
      type: "wake_replaced";
      scopeKey: string;
      tabId: string;
    }
  | {
      type: "visible_replaced";
      scopeKey: string;
      tabId: string;
    };

/** Build a browser BroadcastChannel + Web Locks coordination provider, or undefined on insecure/unsupported hosts.
 *
 * Args:
 *   getScopeKey: Returns a workspace- and user-scoped isolation key so different accounts or Desktop workspaces never cross-talk.
 * Returns:
 *   A live `TabCoordinationProvider` when both `BroadcastChannel` and `navigator.locks` are available, else `undefined`.
 */
export function createBrowserTabCoordinationProvider(
  getScopeKey: (userId: string) => string,
): TabCoordinationProvider | undefined {
  if (typeof BroadcastChannel !== "function") return undefined;
  if (typeof navigator === "undefined" || typeof navigator.locks?.request !== "function") return undefined;
  const locks = navigator.locks;
  return {
    getScopeKey,
    createChannel: (name) => {
      const channel = new BroadcastChannel(name);
      let listener: ((event: { data: unknown }) => void) | null = null;
      return {
        postMessage: (message) => channel.postMessage(message),
        get onmessage() {
          return listener;
        },
        set onmessage(handler) {
          listener = handler;
          channel.onmessage = handler ? (ev) => handler({ data: ev.data }) : null;
        },
        close: () => channel.close(),
      };
    },
    locks: {
      request: async (name, options, callback) => {
        let invoked = false;
        const result = await locks.request(name, options, (lock) => {
          invoked = true;
          return callback(lock);
        });
        if (!invoked) {
          throw new Error("Unsupported Web Locks implementation");
        }
        return result;
      },
    },
  };
}
