import { chatRelayHttp } from '@nano/product-contracts/im-chat-http';
import { desktopScopedKey, getDesktopStorageKey } from "../../desktop/desktop-context";
import { confirmMessageDelivery, confirmMessageDeliveryIds } from "./delivery-receipts";
import { authFetch, authFetchJson } from "../../features/auth/auth-fetch";
import { ensureFreshSession } from "../../features/auth/auth-session";
import { accountEnabled, useAuthStore } from "../../features/auth/auth-store";
import {
  createUserStreamRuntime,
  UserStreamCooldownError,
  type UserStreamEvent,
  type UserStreamSocket,
  type UserStreamSubscriber
} from "./user-stream-runtime";
import { createBrowserTabCoordinationProvider } from "./tab-coordinator";

export type { UserStreamEvent, UserStreamSubscriber };
export type { UserStreamConnectionStatus, UserStreamSync } from "./user-stream-runtime";

const CURSOR_PREFIX = "im:user_stream_cursor:";

async function resolveUserStreamUrl(_accessToken: string): Promise<string> {
  const op = chatRelayHttp.wsTicket.request({body:{}});
  const response = await authFetch(op.path,op.init);
  if (response.status === 429) {
    const seconds = Number(response.headers.get("Retry-After"));
    throw new UserStreamCooldownError(Number.isFinite(seconds) && seconds > 0 ? seconds : 30);
  }
  if (response.status === 503) {
    const seconds = Number(response.headers.get("Retry-After"));
    if (Number.isFinite(seconds) && seconds > 0) {
      throw new UserStreamCooldownError(seconds);
    }
  }
  if (!response.ok) throw new Error("Real-time session unavailable");
  const {ticket} = op.decode(await response.json());
  const configuredBase = (import.meta.env.VITE_IM_API_BASE_URL ?? "").replace(/\/$/, "");
  const httpOrigin = configuredBase ? new URL(configuredBase, window.location.origin).origin : window.location.origin;
  const url = new URL(chatRelayHttp.userSocket.request({query:{ticket}}).path,httpOrigin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

const runtime = createUserStreamRuntime({
  getSession: () => {
    const state = useAuthStore.getState();
    return accountEnabled(state.user) ? { userId: state.user!.id, accessToken: state.accessToken, workspace: getDesktopStorageKey() } : { userId: null, accessToken: null };
  },
  subscribeSession: (listener) => useAuthStore.subscribe(listener),
  onMessageReceived: payload => confirmMessageDelivery([{...payload, id:payload.message_id}]),
  ensureSession: ensureFreshSession,
  createSocket: (url) => new WebSocket(url) as UserStreamSocket,
  readCursor: (userId) => {
    const raw = window.sessionStorage.getItem(desktopScopedKey(`${CURSOR_PREFIX}${userId}`));
    if (raw === null) return 0;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  },
  writeCursor: (userId, cursor) => window.sessionStorage.setItem(desktopScopedKey(`${CURSOR_PREFIX}${userId}`), String(cursor)),
  sync: async () => {
    const viewer = useAuthStore.getState().user?.id;
    const op = chatRelayHttp.syncCursor.request({query:{view:"cursor"}});
    const result = op.decode(await authFetchJson(op.path,op.init));
    if (!Number.isFinite(result.max_event_id) || result.max_event_id < 0) {
      throw new Error("GET /im/v1/sync returned an invalid max_event_id");
    }
    if (viewer && useAuthStore.getState().user?.id === viewer) {
      confirmMessageDeliveryIds(result.pending_receipt_message_ids);
    }
    return { maxEventId: result.max_event_id, contactsRevision: result.contacts_revision, executionCleanupRevisions: result.execution_cleanup_revisions };
  },
  reportError: (error) => console.error("user stream runtime error", error),
  onMembershipChanged: () => {
    // Company suspension revokes this session even when the personal account remains usable.
    useAuthStore.getState().clear();
  },
  resolveUrl: resolveUserStreamUrl,
  tabCoordination: createBrowserTabCoordinationProvider((userId) => desktopScopedKey(`im:user_stream:${userId}`)),
});

export function subscribeUserStream(subscriber: UserStreamSubscriber): () => void {
  return runtime.subscribe(subscriber);
}

/** Immediately retry the shared user stream if it is waiting on reconnect backoff. */
export function retryUserStreamNow(): void {
  runtime.retryNow();
}
