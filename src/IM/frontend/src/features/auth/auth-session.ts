import {sessionChanges, sessionChannelName, receiveSessionChanges, sendSessionChange} from '@nano/product-contracts/window-bridge';
import { desktopScopedKey, isDesktopClient } from "../../desktop/desktop-context";
import { AuthApiError, changePasswordWithToken, refreshTokens, login as loginApi, register as registerApi, setupInitialAdmin as setupInitialAdminApi, logoutApi, oauthExchange } from "./auth-api";
import { useAuthStore, type BrowserSession } from "./auth-store";
import { readBootCachedProfile } from "./cached-profile";

const FRESHNESS_WINDOW_SECONDS = 30;
export const SESSION_LOCK_TIMEOUT_MS = 8_000;
const OFFLINE_BACKOFF_MS = [2_000, 4_000, 8_000, 16_000, 30_000] as const;
const OFFLINE_INITIAL_NOTICE_GRACE_MS = 5_000;
export type SessionReadiness =
  | { status: "ready"; userId: string; accessToken: string }
  | { status: "retry" }
  | { status: "signed_out" };
const refreshFlights = new Map<number, Promise<SessionReadiness>>();
let inTabLockTail: Promise<unknown> = Promise.resolve();
let channel: BroadcastChannel | undefined;
let channelName: string | undefined;
const SESSION_CHANGE_KEY = 'im_session_changed_at_v1';

interface OfflineRecoveryController {
  revision: number;
  attemptIndex: number;
  inFlight: boolean;
  pendingRetry: boolean;
  retryTimer: ReturnType<typeof setTimeout> | null;
  initialGraceTimer: ReturnType<typeof setTimeout> | null;
  unsubscribeStore: () => void;
  onOnline: () => void;
  onVisibility: () => void;
}

let offlineRecovery: OfflineRecoveryController | null = null;

/** Cancel any active offline session recovery timers and global browser listeners. */
export function stopOfflineRecovery(): void {
  const active = offlineRecovery;
  if (!active) return;
  offlineRecovery = null;
  if (active.retryTimer !== null) clearTimeout(active.retryTimer);
  if (active.initialGraceTimer !== null) clearTimeout(active.initialGraceTimer);
  active.unsubscribeStore();
  if (typeof window !== "undefined") {
    window.removeEventListener("online", active.onOnline);
  }
  if (typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", active.onVisibility);
  }
}

function sessionChangeStorageKey() {
  return desktopScopedKey(SESSION_CHANGE_KEY);
}

function readSessionChangeTimestamp(): number {
  try {
    return Number(localStorage.getItem(sessionChangeStorageKey())) || 0;
  } catch {
    return 0;
  }
}

function recordSessionChangeTimestamp(): void {
  try {
    localStorage.setItem(sessionChangeStorageKey(), String(Date.now()));
  } catch {
    // Storage restrictions do not prevent current-tab cookie authentication.
  }
}

function sessionChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel !== "function") return null;
  const expectedName = desktopScopedKey(sessionChannelName);
  if (!channel || channelName !== expectedName) {
    try {
      channel?.close();
    } catch {
      // Ignore close errors from disposed browser contexts.
    }
    channel = undefined;
    channelName = undefined;
    try {
      const next = new BroadcastChannel(expectedName);
      receiveSessionChanges(next, event => {
        stopOfflineRecovery();
        useAuthStore.getState().clear();
        if (event === "login") {
          useAuthStore.setState({ hydrated: false, sessionMode: "unknown" });
          void useAuthStore.getState().hydrate();
        }
      });
      channel = next;
      channelName = expectedName;
    } catch {
      return null;
    }
  }
  return channel;
}

function broadcastSessionChange(event: typeof sessionChanges._output): void {
  recordSessionChangeTimestamp();
  try {
    const active = sessionChannel();
    if (active) sendSessionChange(active,event);
  } catch {
    channel = undefined;
    channelName = undefined;
  }
}

/** Adopt a server-verified document while retaining cross-tab account invalidation. */
export function adoptPageSession(session: BrowserSession): boolean {
  sessionChannel();
  // Another tab can change the Cookie while this document downloads its JS,
  // before our BroadcastChannel listener exists. Persist only this fence.
  if (readSessionChangeTimestamp() > performance.timeOrigin) return false;
  useAuthStore.getState().setSession(session, true);
  return true;
}

function enqueueInTab<T>(operation: () => Promise<T>): Promise<T> {
  const run = inTabLockTail.then(operation, operation);
  inTabLockTail = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

/** Coordinate cookie-bearing auth operations across tabs with bounded fallback.
 *
 * Non-SecureContext origins (such as private-LAN cleartext HTTP) omit `navigator.locks`,
 * and frozen or hibernated sibling tabs can hold a Web Lock indefinitely. When lock
 * acquisition is unavailable, rejected, or exceeds `SESSION_LOCK_TIMEOUT_MS`, execution
 * degrades to the in-tab queue while `revision` guards prevent stale state writes.
 * Once the lock is granted, errors thrown by `operation` propagate directly without replay.
 */
async function withSessionLock<T>(operation: () => Promise<T>): Promise<T> {
  sessionChannel();
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (typeof locks?.request !== "function") {
    return enqueueInTab(operation);
  }

  type LockAcquireState = "waiting" | "granted" | "fallback";
  const acquisition: { state: LockAcquireState } = { state: "waiting" };
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const lockTimeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      if (acquisition.state !== "waiting") return;
      acquisition.state = "fallback";
      const reason = new DOMException("Session lock timed out", "TimeoutError");
      controller.abort(reason);
      reject(reason);
    }, SESSION_LOCK_TIMEOUT_MS);
  });

  try {
    const lockRequest = locks.request(
      desktopScopedKey(sessionChannelName),
      { signal: controller.signal },
      async () => {
        if (acquisition.state !== "waiting") return undefined as T;
        acquisition.state = "granted";
        if (timer !== undefined) clearTimeout(timer);
        return enqueueInTab(operation);
      }
    );
    Promise.resolve(lockRequest).catch(() => undefined);
    const result = await Promise.race([lockRequest, lockTimeout]);
    if (timer !== undefined) clearTimeout(timer);
    if (acquisition.state === "granted") {
      return result;
    }
    acquisition.state = "fallback";
  } catch (error) {
    if (timer !== undefined) clearTimeout(timer);
    if (acquisition.state === "granted") {
      throw error;
    }
    acquisition.state = "fallback";
  }

  return enqueueInTab(operation);
}

function decodeJwtExpiry(token: string): number | null {
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    const decoded = JSON.parse(atob(padded)) as { exp?: unknown };
    return typeof decoded.exp === "number" && Number.isFinite(decoded.exp) ? decoded.exp : null;
  } catch {
    return null;
  }
}

function isFresh(token: string): boolean {
  const expiry = decodeJwtExpiry(token);
  return expiry !== null && expiry - Date.now() / 1000 > FRESHNESS_WINDOW_SECONDS;
}

function startRefresh(revision: number): Promise<SessionReadiness> {
  const existing = refreshFlights.get(revision);
  if (existing) return existing;
  const flight = withSessionLock(async (): Promise<SessionReadiness> => {
    if (useAuthStore.getState().revision !== revision) return { status: "retry" };
    try {
      const session = await refreshTokens();
      if (useAuthStore.getState().revision !== revision) return { status: "retry" };
      useAuthStore.getState().setSession(session, true);
      return { status: "ready", userId: session.user.id, accessToken: session.access_token };
    } catch (error) {
      if (useAuthStore.getState().revision !== revision) return { status: "retry" };
      if (error instanceof AuthApiError && error.status === 401) {
        stopOfflineRecovery();
        useAuthStore.getState().clear();
        return { status: "signed_out" };
      }
      return { status: "retry" };
    }
  }).finally(() => refreshFlights.delete(revision));
  refreshFlights.set(revision, flight);
  return flight;
}

async function runOfflineRecoveryAttempt(revision: number): Promise<void> {
  const controller = offlineRecovery;
  if (!controller || controller.revision !== revision || controller.inFlight) return;
  if (controller.retryTimer !== null) {
    clearTimeout(controller.retryTimer);
    controller.retryTimer = null;
  }
  controller.inFlight = true;
  controller.pendingRetry = false;
  let result: SessionReadiness;
  try {
    result = await startRefresh(revision);
  } finally {
    if (offlineRecovery === controller) {
      controller.inFlight = false;
    }
  }
  if (offlineRecovery !== controller) return;
  const latest = useAuthStore.getState();
  if (latest.revision !== revision || latest.sessionMode !== "offline_cached") {
    stopOfflineRecovery();
    return;
  }
  if (result.status === "ready" || result.status === "signed_out") {
    stopOfflineRecovery();
    return;
  }
  if (controller.pendingRetry) {
    controller.pendingRetry = false;
    controller.attemptIndex = 0;
    void runOfflineRecoveryAttempt(revision);
    return;
  }
  if (controller.initialGraceTimer !== null) {
    clearTimeout(controller.initialGraceTimer);
    controller.initialGraceTimer = null;
  }
  if (controller.retryTimer !== null) {
    clearTimeout(controller.retryTimer);
    controller.retryTimer = null;
  }
  const delay = OFFLINE_BACKOFF_MS[Math.min(controller.attemptIndex, OFFLINE_BACKOFF_MS.length - 1)]!;
  controller.attemptIndex += 1;
  useAuthStore.setState({ offlineRecovering: true, offlineRetryAt: Date.now() + delay });
  controller.retryTimer = setTimeout(() => {
    if (offlineRecovery !== controller) return;
    controller.retryTimer = null;
    void runOfflineRecoveryAttempt(revision);
  }, delay);
}

function startOfflineRecovery(revision: number): void {
  stopOfflineRecovery();
  const triggerNow = () => {
    const active = offlineRecovery;
    if (!active || active.revision !== revision) return;
    if (useAuthStore.getState().sessionMode !== "offline_cached") {
      stopOfflineRecovery();
      return;
    }
    if (active.retryTimer !== null) {
      clearTimeout(active.retryTimer);
      active.retryTimer = null;
    }
    active.attemptIndex = 0;
    useAuthStore.setState({ offlineRecovering: true, offlineRetryAt: null });
    void runOfflineRecoveryAttempt(revision);
  };
  const onVisibility = () => {
    if (typeof document !== "undefined" && document.visibilityState === "visible") {
      triggerNow();
    }
  };
  const unsubscribeStore = useAuthStore.subscribe((state) => {
    if (state.revision !== revision || state.sessionMode !== "offline_cached") {
      stopOfflineRecovery();
    }
  });
  const controller: OfflineRecoveryController = {
    revision,
    attemptIndex: 0,
    inFlight: false,
    pendingRetry: false,
    retryTimer: null,
    initialGraceTimer: setTimeout(() => {
      if (offlineRecovery !== controller) return;
      controller.initialGraceTimer = null;
      const current = useAuthStore.getState();
      if (current.revision === revision && current.sessionMode === "offline_cached" && !current.offlineRecovering) {
        useAuthStore.setState({ offlineRecovering: true, offlineRetryAt: null });
      }
    }, OFFLINE_INITIAL_NOTICE_GRACE_MS),
    unsubscribeStore,
    onOnline: triggerNow,
    onVisibility,
  };
  offlineRecovery = controller;
  if (typeof window !== "undefined") {
    window.addEventListener("online", triggerNow);
  }
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibility);
  }
  void runOfflineRecoveryAttempt(revision);
}

/** Immediately trigger an offline-cached session refresh attempt (e.g., from a Retry button). */
export function retryOfflineSessionNow(options?: { queueIfInFlight?: boolean }): void {
  const current = useAuthStore.getState();
  if (current.sessionMode !== "offline_cached") return;
  if (offlineRecovery && offlineRecovery.revision === current.revision) {
    if (offlineRecovery.inFlight) {
      if (options?.queueIfInFlight) {
        offlineRecovery.attemptIndex = 0;
        offlineRecovery.pendingRetry = true;
        useAuthStore.setState({ offlineRecovering: true, offlineRetryAt: null });
      }
      return;
    }
    if (offlineRecovery.retryTimer !== null) {
      clearTimeout(offlineRecovery.retryTimer);
      offlineRecovery.retryTimer = null;
    }
    offlineRecovery.attemptIndex = 0;
    useAuthStore.setState({ offlineRecovering: true, offlineRetryAt: null });
    void runOfflineRecoveryAttempt(current.revision);
    return;
  }
  useAuthStore.setState({ offlineRecovering: true, offlineRetryAt: null });
  startOfflineRecovery(current.revision);
}

/** Restore the browser session from the HttpOnly refresh cookie with offline-cached shell boot.
 *
 * Side Effects:
 *   When a non-sensitive cached profile exists, immediately enters `offline_cached` (`hydrated: true`)
 *   and reconciles in the background with exponential backoff + `online`/`visibilitychange` triggers.
 *   Without a cached profile, transitions to authenticated (`200`), signed-out (`401`), or
 *   retryable `hydrationError` on transient/unexpected failures (including intermediary `403`) unless
 *   superseded by a newer `revision`.
 */
export async function restoreSession(): Promise<void> {
  const revision = useAuthStore.getState().revision;
  const cachedProfile = readBootCachedProfile();
  if (cachedProfile && useAuthStore.getState().revision === revision) {
    useAuthStore.setState({
      user: cachedProfile,
      accessToken: null,
      hydrated: true,
      hydrationError: false,
      sessionMode: "offline_cached",
      offlineRecovering: false,
      offlineRetryAt: null,
      verifiedAt: null,
    });
    startOfflineRecovery(revision);
    return;
  }
  try {
    const result = await startRefresh(revision);
    if (useAuthStore.getState().revision !== revision) return;
    if (result.status === "retry" || !useAuthStore.getState().hydrated) {
      useAuthStore.setState({ hydrationError: true });
    }
  } catch {
    if (useAuthStore.getState().revision === revision && !useAuthStore.getState().hydrated) {
      useAuthStore.setState({ hydrationError: true });
    }
  }
}

/** HTTP and WebSocket transports share a single refresh within this tab. */
export async function ensureFreshSession(): Promise<SessionReadiness> {
  const current = useAuthStore.getState();
  if (!current.user || !current.accessToken) return { status: "signed_out" };
  if (isFresh(current.accessToken)) return { status: "ready", userId: current.user.id, accessToken: current.accessToken };
  return forceRefreshSession();
}

export function forceRefreshSession(): Promise<SessionReadiness> {
  const current = useAuthStore.getState();
  if (!current.user || (!current.accessToken && current.sessionMode !== "offline_cached")) {
    return Promise.resolve({ status: "signed_out" });
  }
  return startRefresh(current.revision);
}

async function establishSession(operation: () => Promise<BrowserSession>): Promise<BrowserSession> {
  useAuthStore.getState().clear();
  const revision = useAuthStore.getState().revision;
  return withSessionLock(async () => {
    if (useAuthStore.getState().revision !== revision) throw new Error("Session changed");
    const session = await operation();
    if (useAuthStore.getState().revision !== revision) throw new Error("Session changed");
    useAuthStore.getState().setSession(session, true);
    broadcastSessionChange("login");
    return session;
  });
}

export function login(input: Parameters<typeof loginApi>[0]) {
  return establishSession(() => loginApi(input));
}
export function register(input: Parameters<typeof registerApi>[0]) {
  return establishSession(() => registerApi(input));
}
export function setupInitialAdmin(input: Parameters<typeof setupInitialAdminApi>[0]) {
  return establishSession(() => setupInitialAdminApi(input));
}
export async function completeOAuthExchange(code: string) {
  useAuthStore.getState().clear();
  const revision = useAuthStore.getState().revision;
  return withSessionLock(async () => {
    if (useAuthStore.getState().revision !== revision) throw new Error("Session changed");
    const exchanged = await oauthExchange(code, isDesktopClient() ? "desktop" : "web");
    if (useAuthStore.getState().revision !== revision) throw new Error("Session changed");
    useAuthStore.getState().setSession({ access_token: exchanged.access_token, user: exchanged.user }, true);
    broadcastSessionChange("login");
    return exchanged;
  });
}
/** Rotate password in place, updating the active browser cookie and in-memory session without signing out this tab. */
export async function changeAccountPassword(input: {
  current_password?: string;
  new_password: string;
}): Promise<BrowserSession> {
  return withSessionLock(async () => {
    const refreshDirectly = async (): Promise<string> => {
      const refreshed = await refreshTokens();
      useAuthStore.getState().setSession(refreshed, true);
      return refreshed.access_token;
    };

    let token = useAuthStore.getState().accessToken;
    if (!token || !isFresh(token)) {
      token = await refreshDirectly();
    }
    let session: BrowserSession;
    try {
      session = await changePasswordWithToken(input, token);
    } catch (error) {
      if (error instanceof AuthApiError && error.status === 401) {
        token = await refreshDirectly();
        session = await changePasswordWithToken(input, token);
      } else {
        throw error;
      }
    }
    useAuthStore.getState().setSession(session, true);
    broadcastSessionChange("login");
    return session;
  });
}

/** Clear in-memory auth state immediately and revoke the server cookie session if still current. */
export function logout(): Promise<void> {
  useAuthStore.getState().clear();
  const revision = useAuthStore.getState().revision;
  return withSessionLock(async () => {
    if (useAuthStore.getState().revision !== revision) return;
    await logoutApi();
    if (useAuthStore.getState().revision !== revision) return;
    broadcastSessionChange("logout");
  });
}
