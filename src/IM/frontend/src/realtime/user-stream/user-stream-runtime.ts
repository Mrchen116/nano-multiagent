import type { UserStreamNotificationHint } from "@nano/product-contracts/client-parity";
import type { SessionReadiness } from "../../features/auth/auth-session";
import { USER_STREAM_CLOSE_CODES, type UserStreamCloseCode, UserStreamRecoveryError, userEventFrame, userPing, userPong, userResume, userResync, userStreamReady } from '@nano/product-contracts/im-chat-http';
import type { TabChannel, TabCoordinationProvider, TabStreamMessage } from "./tab-coordinator";

export { UserStreamRecoveryError } from "./canonical-event";
export type { TabChannel, TabCoordinationProvider, TabLockManager } from "./tab-coordinator";

export interface UserStreamEvent {
  eventType: string;
  contactDelta?: import('@nano/product-contracts/im-chat-http').ContactDelta;
  payload: Record<string, unknown>;
  eventId?: number;
  notificationHint?: UserStreamNotificationHint;
}

export type UserStreamConnectionStatus =
  | { kind: "reconnecting"; retryAt: number }
  | { kind: "cooldown"; retryAt: number; policyRejected?: true }
  | { kind: "replaced"; retryAt: number | null }
  | null;

export class UserStreamCooldownError extends Error {
  constructor(readonly retryAfter: number) { super("Real-time updates temporarily rate limited"); }
}

export interface UserStreamSync {
  maxEventId: number;
  contactsRevision?: string;
  executionCleanupRevisions?: Readonly<Record<string, number>>;
}

export interface UserStreamSubscriber {
  onEvent(event: UserStreamEvent): void;
  onRecovery?(snapshot?: UserStreamSync): void | Promise<void>;
  /** A connected account can reuse reads confirmed since the last continuity break. */
  onReadContinuity?(account: string | null): void;
  /** Server admission is independent of reconnect notices and read-cache continuity. */
  onAdmission?(userId: string | null, workspace: string | null): void;
  onConnectionStatus?(status: UserStreamConnectionStatus): void;
}

interface SessionSnapshot {
  workspace?: string | null;
  userId: string | null;
  accessToken: string | null;
}

export interface UserStreamSocket {
  readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
  onclose: ((event?: { code: number; reason?: string }) => void) | null;
  onerror: (() => void) | null;
  send(value: string): void;
  close(): void;
}

export interface UserStreamRuntimeDependencies {
  getSession(): SessionSnapshot;
  subscribeSession(listener: () => void): () => void;
  ensureSession(): Promise<SessionReadiness>;
  createSocket(url: string): UserStreamSocket;
  readCursor(userId: string): number;
  writeCursor(userId: string, cursor: number): void;
  onMessageReceived?(payload: Record<string, unknown>): void;
  sync(): Promise<UserStreamSync>;
  reportError(error: unknown): void;
  resolveUrl(accessToken: string): string | Promise<string>;
  onMembershipChanged?(): void;
  tabCoordination?: TabCoordinationProvider;
  isDocumentHidden?(): boolean;
}

export interface UserStreamRuntime {
  subscribe(subscriber: UserStreamSubscriber): () => void;
  /** Immediately attempt reconnection when waiting on backoff (no-op during server cooldown). */
  retryNow(): void;
}

const SOCKET_CONNECTING = 0;
const SOCKET_OPEN = 1;
const MAX_BACKOFF_EXPONENT = 5;
export const SILENT_RECONNECT_GRACE_MS = 5_000;
export const FOREGROUND_LIVENESS_TIMEOUT_MS = 5_000;
/** Allow more jitter on periodic background heartbeats than on foreground wakeups (matches Desktop Rust 10s). */
export const PERIODIC_LIVENESS_TIMEOUT_MS = 10_000;
/** Bound stalled WebSocket handshakes so black-holed proxies/networks trigger reconnects. */
export const HANDSHAKE_TIMEOUT_MS = 15_000;
/** Probe older IM servers that do not emit `stream.ready` so ready confirmation still completes promptly. */
export const LEGACY_READY_PROBE_MS = 1_500;
/** Require either a valid server frame or sustained socket uptime before resetting reconnect backoff. */
export const HEALTHY_CONNECTION_UPTIME_MS = 10_000;
type CloseAction = "retry" | "policy" | "cooldown" | "replaced";
const closeActions: Partial<Record<number, CloseAction>> = {
  [USER_STREAM_CLOSE_CODES.goingAway]: "retry",
  [USER_STREAM_CLOSE_CODES.unsupportedData]: "retry",
  [USER_STREAM_CLOSE_CODES.policyViolation]: "policy",
  [USER_STREAM_CLOSE_CODES.messageTooBig]: "retry",
  [USER_STREAM_CLOSE_CODES.tryAgainLater]: "cooldown",
  [USER_STREAM_CLOSE_CODES.replaced]: "replaced",
} satisfies Record<UserStreamCloseCode, CloseAction>;

/** Calm backoff before a still-visible window reclaims a slot after `Close(4009)` eviction. */
export const REPLACED_VISIBLE_BACKOFF_MS = 20_000;
/** Escalate repeated unadmitted `Close(1008)` policy rejections into cooldown to prevent reconnect storms. */
export const POLICY_CLOSE_COOLDOWN_THRESHOLD = 4;
export const POLICY_CLOSE_COOLDOWN_BASE_MS = 30_000;
export const MAX_POLICY_CLOSE_COOLDOWN_MS = 300_000;

let nextTabSequence = 0;

function createTabId(): string {
  nextTabSequence += 1;
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `tab-${Date.now()}-${nextTabSequence}`;
}

export function createUserStreamRuntime(dependencies: UserStreamRuntimeDependencies): UserStreamRuntime {
  const tabId = createTabId();
  const subscribers = new Set<UserStreamSubscriber>();
  const memoryCursors = new Map<string, number>();
  const hydratedCursorUsers = new Set<string>();
  const baselinedCursorUsers = new Set<string>();
  const storageWriteDisabledUsers = new Set<string>();
  let continuousAccount: string | null = null;
  let socket: UserStreamSocket | null = null;
  let connectionStatus: UserStreamConnectionStatus = null;
  let sessionUnsubscribe: (() => void) | null = null;
  let retryTimer: number | null = null;
  let pingTimer: number | null = null;
  let handshakeTimer: number | null = null;
  let readyProbeTimer: number | null = null;
  let livenessTimer: number | null = null;
  let graceTimer: number | null = null;
  let disconnectedSince: number | null = null;
  let pendingRetryAt: number | null = null;
  let pendingStatusKind: "reconnecting" | "cooldown" | "replaced" | null = null;
  let pausedReplaced = false;
  let generation = 0;
  let reconnectAttempt = 0;
  let consecutivePolicyCloses = 0;
  let connectedAt: number | null = null;
  let sawHealthyFrame = false;
  let streamAdmitted = false;
  let activeWorkspace: string | null = null;
  let activeUserId: string | null = null;
  let activeToken: string | null = null;
  let recoveryInFlight: Promise<void> | null = null;
  let resyncInFlightGeneration: number | null = null;
  let resyncHandledGeneration: number | null = null;

  // Same-origin multi-tab WebSocket sharing state (`BroadcastChannel` + `navigator.locks`).
  type TabRole = "direct" | "electing" | "leader" | "follower";
  let tabRole: TabRole = "direct";
  let tabScopeKey: string | null = null;
  let tabChannel: TabChannel | null = null;
  let releaseLeaderLock: (() => void) | null = null;
  let followerLockAbort: AbortController | null = null;
  let followerRetryTimer: number | null = null;
  let tabCoordGeneration = 0;
  let followerSynced = false;
  let followerQueuedEvents: UserStreamEvent[] = [];
  let followerCatchUpInFlight = false;
  let latestLeaderStatus: UserStreamConnectionStatus = null;
  let latestLeaderAdmitted = false;
  let latestLeaderContinuousAccount: string | null = null;
  let latestLeaderCursor = 0;
  let sawLeaderState = false;

  function isHidden(): boolean {
    if (dependencies.isDocumentHidden) return dependencies.isDocumentHidden();
    return typeof document !== "undefined" && document.visibilityState === "hidden";
  }

  function broadcastToFollowers(message: TabStreamMessage): void {
    if (tabRole !== "leader" || !tabChannel) return;
    try {
      tabChannel.postMessage(message);
    } catch {
      // Ignore postMessage races during channel teardown.
    }
  }

  function postToLeader(message: TabStreamMessage): void {
    if (tabRole !== "follower" || !tabChannel) return;
    try {
      tabChannel.postMessage(message);
    } catch {
      // Ignore postMessage races during channel teardown.
    }
  }

  function clearFollowerRetryTimer(): void {
    if (followerRetryTimer !== null) {
      window.clearTimeout(followerRetryTimer);
      followerRetryTimer = null;
    }
  }

  function teardownTabCoordination(): void {
    tabCoordGeneration += 1;
    clearFollowerRetryTimer();
    followerLockAbort?.abort();
    followerLockAbort = null;
    const release = releaseLeaderLock;
    releaseLeaderLock = null;
    release?.();
    if (tabChannel) {
      tabChannel.onmessage = null;
      try {
        tabChannel.close();
      } catch {
        // Ignore close errors.
      }
      tabChannel = null;
    }
    tabScopeKey = null;
    tabRole = "direct";
    followerSynced = false;
    followerQueuedEvents = [];
    followerCatchUpInFlight = false;
    latestLeaderStatus = null;
    latestLeaderAdmitted = false;
    latestLeaderContinuousAccount = null;
    latestLeaderCursor = 0;
    sawLeaderState = false;
  }

  function setStreamAdmitted(admitted: boolean): void {
    if (streamAdmitted === admitted) return;
    streamAdmitted = admitted;
    for (const subscriber of subscribers) {
      subscriber.onAdmission?.(admitted ? activeUserId : null, admitted ? activeWorkspace : null);
    }
    if (tabRole === "leader" && tabScopeKey) {
      broadcastToFollowers({ type: "admission", scopeKey: tabScopeKey, leaderId: tabId, admitted });
    }
  }

  function setReadContinuity(account: string | null): void {
    if (continuousAccount === account) return;
    continuousAccount = account;
    for (const subscriber of subscribers) subscriber.onReadContinuity?.(account);
    if (tabRole === "leader" && tabScopeKey) {
      broadcastToFollowers({
        type: "status",
        scopeKey: tabScopeKey,
        leaderId: tabId,
        status: connectionStatus,
        continuousAccount,
        cursor: activeUserId ? readCursor(activeUserId) : undefined,
      });
    }
  }

  function setConnectionStatus(status: UserStreamConnectionStatus): void {
    connectionStatus = status;
    for (const subscriber of subscribers) subscriber.onConnectionStatus?.(status);
    if (tabRole === "leader" && tabScopeKey) {
      broadcastToFollowers({
        type: "status",
        scopeKey: tabScopeKey,
        leaderId: tabId,
        status: connectionStatus,
        continuousAccount,
        cursor: activeUserId ? readCursor(activeUserId) : undefined,
      });
    }
  }

  function clearGraceState(): void {
    if (graceTimer !== null) { window.clearTimeout(graceTimer); graceTimer = null; }
    disconnectedSince = null;
    pendingRetryAt = null;
    pendingStatusKind = null;
  }

  function clearLivenessTimer(): void {
    if (livenessTimer !== null) { window.clearTimeout(livenessTimer); livenessTimer = null; }
  }

  function clearHandshakeTimer(): void {
    if (handshakeTimer !== null) { window.clearTimeout(handshakeTimer); handshakeTimer = null; }
  }

  function clearReadyProbeTimer(): void {
    if (readyProbeTimer !== null) { window.clearTimeout(readyProbeTimer); readyProbeTimer = null; }
  }

  function clearTimers(): void {
    if (retryTimer !== null) { window.clearTimeout(retryTimer); retryTimer = null; }
    if (pingTimer !== null) { window.clearInterval(pingTimer); pingTimer = null; }
    clearHandshakeTimer();
    clearReadyProbeTimer();
    clearLivenessTimer();
  }

  function abortActiveSocket(): void {
    clearTimers();
    const active = socket;
    socket = null;
    connectedAt = null;
    sawHealthyFrame = false;
    setStreamAdmitted(false);
    active?.close();
  }

  function confirmStreamReady(
    currentGeneration: number,
    userId: string,
    options?: { skipReadContinuity?: boolean },
  ): void {
    if (currentGeneration !== generation || socket?.readyState !== SOCKET_OPEN) return;
    clearReadyProbeTimer();
    sawHealthyFrame = true;
    reconnectAttempt = 0;
    consecutivePolicyCloses = 0;
    pausedReplaced = false;
    if (streamAdmitted) return;
    setStreamAdmitted(true);
    clearGraceState();
    setConnectionStatus(null);
    if (!options?.skipReadContinuity && !recoveryInFlight && resyncInFlightGeneration !== currentGeneration) {
      setReadContinuity(userId);
    }
  }

  function invalidateConnection(): void {
    setReadContinuity(null);
    clearGraceState();
    setConnectionStatus(null);
    generation += 1;
    clearTimers();
    const previous = socket;
    socket = null;
    connectedAt = null;
    sawHealthyFrame = false;
    setStreamAdmitted(false);
    pausedReplaced = false;
    previous?.close();
    activeWorkspace = null;
    activeUserId = null;
    activeToken = null;
    reconnectAttempt = 0;
    consecutivePolicyCloses = 0;
    recoveryInFlight = null;
    resyncInFlightGeneration = null;
    resyncHandledGeneration = null;
  }

  function reportSubscriberError(error: unknown): void {
    dependencies.reportError(error);
  }

  function readCursor(userId: string): number {
    if (hydratedCursorUsers.has(userId)) return memoryCursors.get(userId) ?? 0;
    hydratedCursorUsers.add(userId);
    try {
      const storedCursor = dependencies.readCursor(userId);
      const cursor = Number.isFinite(storedCursor) && storedCursor >= 0 ? storedCursor : 0;
      memoryCursors.set(userId, cursor);
      return cursor;
    } catch (error) {
      dependencies.reportError(error);
      memoryCursors.set(userId, 0);
      return 0;
    }
  }

  function persistCursor(userId: string, cursor: number): void {
    if (storageWriteDisabledUsers.has(userId)) return;
    try {
      dependencies.writeCursor(userId, cursor);
    } catch (error) {
      storageWriteDisabledUsers.add(userId);
      dependencies.reportError(error);
    }
  }

  function writeCursor(userId: string, cursor: number): void {
    const current = memoryCursors.get(userId) ?? 0;
    if (!Number.isFinite(cursor) || cursor <= current) return;
    memoryCursors.set(userId, cursor);
    persistCursor(userId, cursor);
  }

  function replaceCursor(userId: string, cursor: number): void {
    if (!Number.isFinite(cursor) || cursor < 0) return;
    const current = memoryCursors.get(userId) ?? 0;
    if (cursor === current) return;
    memoryCursors.set(userId, cursor);
    persistCursor(userId, cursor);
  }

  async function signalRecovery(currentGeneration: number, snapshot?: UserStreamSync): Promise<void> {
    if (currentGeneration !== generation) return;
    if (recoveryInFlight) return recoveryInFlight;
    setReadContinuity(null);
    const task = (async () => {
      await Promise.all(
        [...subscribers].map(async (subscriber) => {
          if (!subscriber.onRecovery) return;
          try {
            await subscriber.onRecovery(snapshot);
          } catch (error) {
            reportSubscriberError(error);
          }
        })
      );
    })();
    recoveryInFlight = task;
    try {
      await task;
    } finally {
      if (recoveryInFlight === task) {
        recoveryInFlight = null;
        if (currentGeneration === generation && (
          (socket?.readyState === SOCKET_OPEN && streamAdmitted)
          || (tabRole === "follower" && latestLeaderContinuousAccount === activeUserId)
        )) {
          setReadContinuity(activeUserId);
        }
      }
    }
  }

  async function handleResync(currentGeneration: number, userId: string, reason?: string): Promise<void> {
    if (
      currentGeneration !== generation
      || resyncHandledGeneration === currentGeneration
      || resyncInFlightGeneration === currentGeneration
    ) return;
    setReadContinuity(null);
    resyncInFlightGeneration = currentGeneration;
    let result: UserStreamSync;
    try {
      result = await dependencies.sync();
      if (currentGeneration !== generation) return;
      const current = readCursor(userId);
      if (reason === "cursor_ahead_of_event_store") {
        replaceCursor(userId, result.maxEventId);
      } else if (Number.isFinite(result.maxEventId) && result.maxEventId > current) {
        writeCursor(userId, result.maxEventId);
      }
      resyncHandledGeneration = currentGeneration;
    } catch (error) {
      if (currentGeneration !== generation) return;
      dependencies.reportError(error);
      invalidateConnection();
      scheduleReconnect();
      return;
    } finally {
      if (resyncInFlightGeneration === currentGeneration) {
        resyncInFlightGeneration = null;
      }
    }
    if (currentGeneration === generation) window.dispatchEvent(new Event("im:task-access-reset"));
    if (tabRole === "leader" && tabScopeKey) {
      broadcastToFollowers({
        type: "resync",
        scopeKey: tabScopeKey,
        leaderId: tabId,
        reason,
        snapshot: result,
      });
    }
    await signalRecovery(currentGeneration, result);
  }

  function deliverEvent(
    event: UserStreamEvent,
    currentGeneration: number,
    userId: string,
    options: { isOriginatingTab: boolean },
  ): boolean {
    if ((event.eventType === "conversation.membership_changed" || event.eventType === "conversation.deleted") && typeof event.payload.conversation_id === "string") {
      window.dispatchEvent(new CustomEvent("im:conversation-invalidated", { detail: event.payload.conversation_id }));
    }
    if (options.isOriginatingTab && event.eventType === "message.created") {
      dependencies.onMessageReceived?.(event.payload);
    }
    if (event.eventId !== undefined) {
      const current = readCursor(userId);
      if (event.eventId <= current) return false;
      writeCursor(userId, event.eventId);
    }
    const notice = event.payload.system_notice as { kind?: string; graph_id?: string } | undefined;
    if (event.eventType === "task_graph.changed" || (event.eventType === "message.created" && notice?.kind === "task_graph")) {
      window.dispatchEvent(new CustomEvent("im:task-graph-changed", { detail: event.eventType === "message.created" ? notice : event.payload }));
    }
    if (event.eventType === "conversation.membership_changed" || event.eventType === "conversation.deleted") {
      window.dispatchEvent(new Event("im:task-access-reset"));
    }
    for (const subscriber of [...subscribers]) {
      try {
        subscriber.onEvent(event);
      } catch (error) {
        reportSubscriberError(error);
        if (error instanceof UserStreamRecoveryError) {
          void signalRecovery(currentGeneration);
        }
      }
    }
    return true;
  }

  function dispatchFrame(raw: string, currentGeneration: number, userId: string): void {
    if (currentGeneration !== generation) return;
    clearLivenessTimer();
    let frame: unknown;
    try {
      frame = JSON.parse(raw);
    } catch (error) {
      dependencies.reportError(error);
      return;
    }
    if (!frame || typeof frame !== "object" || Array.isArray(frame)) return;
    const record = frame as Record<string, unknown>;
    if (record.op === userPong.op) {
      confirmStreamReady(currentGeneration, userId);
      return;
    }
    if (record.op === userStreamReady.op && record.event_type === userStreamReady.event_type) {
      confirmStreamReady(currentGeneration, userId);
      return;
    }
    if (record.op === "membership_changed") {
      if (tabRole === "leader" && tabScopeKey) {
        broadcastToFollowers({
          type: "membership_changed",
          scopeKey: tabScopeKey,
          leaderId: tabId,
        });
      }
      dependencies.onMembershipChanged?.();
      teardownTabCoordination();
      invalidateConnection();
      return;
    }
    if (record.op === userResync.schema.shape.op.value) {
      confirmStreamReady(currentGeneration, userId, { skipReadContinuity: true });
      const frame = userResync.schema.safeParse(record);
      void handleResync(currentGeneration, userId, frame.success ? frame.data.reason : undefined);
      return;
    }
    let event: UserStreamEvent | null;
    try {
      event = userEventFrame(record);
      if (!event) return;
    } catch (error) {
      reportSubscriberError(error);
      if (error instanceof UserStreamRecoveryError) {
        void signalRecovery(currentGeneration);
      }
      return;
    }
    confirmStreamReady(currentGeneration, userId);
    const delivered = deliverEvent(event, currentGeneration, userId, { isOriginatingTab: true });
    if (delivered && tabRole === "leader" && tabScopeKey) {
      broadcastToFollowers({
        type: "event",
        scopeKey: tabScopeKey,
        leaderId: tabId,
        event,
      });
    }
  }

  function scheduleReplacedVisibleBackoff(options?: { requestedByVisibleFollower?: boolean }): void {
    if (subscribers.size === 0 || tabRole === "follower" || tabRole === "electing") return;
    setReadContinuity(null);
    clearGraceState();
    clearTimers();
    pausedReplaced = true;
    const allowHiddenLeaderReconnect = Boolean(options?.requestedByVisibleFollower);
    const retryAt = Date.now() + REPLACED_VISIBLE_BACKOFF_MS;
    pendingRetryAt = retryAt;
    pendingStatusKind = "replaced";
    setConnectionStatus({ kind: "replaced", retryAt });
    retryTimer = window.setTimeout(() => {
      retryTimer = null;
      if (subscribers.size === 0 || tabRole === "follower" || tabRole === "electing") return;
      if (isHidden() && !allowHiddenLeaderReconnect) {
        // Tab moved to background during the calm window; stay dormant until foregrounded.
        pendingRetryAt = null;
        pendingStatusKind = "replaced";
        setConnectionStatus({ kind: "replaced", retryAt: null });
        return;
      }
      pausedReplaced = false;
      void beginConnection();
    }, REPLACED_VISIBLE_BACKOFF_MS);
  }

  function handleReplacedClose(): void {
    if (subscribers.size === 0) return;
    setReadContinuity(null);
    clearGraceState();
    clearTimers();
    reconnectAttempt = 0;
    consecutivePolicyCloses = 0;
    pausedReplaced = true;
    if (isHidden()) {
      pendingRetryAt = null;
      pendingStatusKind = "replaced";
      setConnectionStatus({ kind: "replaced", retryAt: null });
      return;
    }
    scheduleReplacedVisibleBackoff();
  }

  function scheduleReconnect(minimumDelay = 0, kind: "reconnecting" | "cooldown" = "reconnecting", policyRejected = false): void {
    if (subscribers.size === 0) return;
    pausedReplaced = false;
    setReadContinuity(null);
    clearTimers();
    const delay = Math.max(minimumDelay, Math.min(30_000, 1000 * 2 ** Math.min(reconnectAttempt, MAX_BACKOFF_EXPONENT)));
    const retryAt = Date.now() + delay;
    pendingRetryAt = retryAt;
    pendingStatusKind = kind;
    if (kind === "cooldown") {
      if (graceTimer !== null) {
        window.clearTimeout(graceTimer);
        graceTimer = null;
      }
      disconnectedSince = null;
      setConnectionStatus({ kind: "cooldown", retryAt, ...(policyRejected ? { policyRejected: true } : {}) });
    } else {
      const now = Date.now();
      if (disconnectedSince === null) {
        disconnectedSince = now;
      }
      const elapsed = now - disconnectedSince;
      if (elapsed >= SILENT_RECONNECT_GRACE_MS || connectionStatus !== null) {
        if (graceTimer !== null) {
          window.clearTimeout(graceTimer);
          graceTimer = null;
        }
        setConnectionStatus({ kind: "reconnecting", retryAt });
      } else if (graceTimer === null) {
        // Keep the grace timer independent of beginConnection()'s clearTimers() so a hung
        // ensureSession()/sync() still surfaces the banner once 5s have elapsed.
        const remaining = Math.max(0, SILENT_RECONNECT_GRACE_MS - elapsed);
        graceTimer = window.setTimeout(() => {
          graceTimer = null;
          if (subscribers.size === 0 || (socket?.readyState === SOCKET_OPEN && streamAdmitted)) return;
          setConnectionStatus({
            kind: pendingStatusKind === "cooldown" ? "cooldown" : "reconnecting",
            retryAt: pendingRetryAt ?? Date.now(),
          });
        }, remaining);
      }
    }
    reconnectAttempt += 1;
    retryTimer = window.setTimeout(() => {
      retryTimer = null;
      void beginConnection();
    }, delay);
  }

  function retryNow(): void {
    if (subscribers.size === 0 || tabRole === "electing") return;
    if (pendingStatusKind === "cooldown" || connectionStatus?.kind === "cooldown") return;
    if (tabRole === "follower") {
      if (tabScopeKey) {
        postToLeader({ type: "retry_now", scopeKey: tabScopeKey, tabId });
      }
      return;
    }
    if (socket?.readyState === SOCKET_CONNECTING) {
      abortActiveSocket();
      reconnectAttempt = 0;
      pendingRetryAt = Date.now();
      if (connectionStatus !== null) setConnectionStatus({ kind: "reconnecting", retryAt: pendingRetryAt });
      void beginConnection();
      return;
    }
    if (socket?.readyState === SOCKET_OPEN) {
      // Allow manual recovery when an unadmitted post-open socket has stalled past the grace window.
      if (streamAdmitted || connectionStatus?.kind !== "reconnecting") return;
      abortActiveSocket();
      reconnectAttempt = 0;
      pendingRetryAt = Date.now();
      setConnectionStatus({ kind: "reconnecting", retryAt: pendingRetryAt });
      void beginConnection();
      return;
    }
    if (pausedReplaced || connectionStatus?.kind === "replaced") {
      clearTimers();
      pausedReplaced = false;
      reconnectAttempt = 0;
      pendingRetryAt = Date.now();
      pendingStatusKind = "reconnecting";
      setConnectionStatus({ kind: "reconnecting", retryAt: pendingRetryAt });
      void beginConnection();
      return;
    }
    if (retryTimer === null) return;
    clearTimers();
    reconnectAttempt = 0;
    pendingRetryAt = Date.now();
    if (connectionStatus !== null) {
      setConnectionStatus({ kind: "reconnecting", retryAt: pendingRetryAt });
    }
    void beginConnection();
  }

  function probeSocketLiveness(timeoutMs = FOREGROUND_LIVENESS_TIMEOUT_MS): void {
    if (subscribers.size === 0 || socket?.readyState !== SOCKET_OPEN || livenessTimer !== null) return;
    const probedSocket = socket;
    const probedGeneration = generation;
    try {
      probedSocket.send(JSON.stringify(userPing));
    } catch {
      if (probedGeneration === generation && socket === probedSocket) {
        abortActiveSocket();
        scheduleReconnect();
      }
      return;
    }
    livenessTimer = window.setTimeout(() => {
      livenessTimer = null;
      if (probedGeneration !== generation || socket !== probedSocket) return;
      abortActiveSocket();
      scheduleReconnect();
    }, timeoutMs);
  }

  const handleOnline = () => {
    if (tabRole === "electing") return;
    if (tabRole === "follower") {
      if (tabScopeKey) {
        postToLeader({ type: "probe_liveness", scopeKey: tabScopeKey, tabId });
      }
      return;
    }
    if (socket?.readyState === SOCKET_OPEN) {
      probeSocketLiveness();
    } else if (pausedReplaced && isHidden()) {
      return;
    } else {
      retryNow();
    }
  };

  const handleVisibilityChange = () => {
    if (tabRole === "electing") return;
    if (!isHidden()) {
      if (tabRole === "follower") {
        if (!tabScopeKey) return;
        if (connectionStatus?.kind === "replaced" && connectionStatus.retryAt === null) {
          postToLeader({ type: "wake_replaced", scopeKey: tabScopeKey, tabId });
        } else {
          postToLeader({ type: "probe_liveness", scopeKey: tabScopeKey, tabId });
        }
        return;
      }
      if (socket?.readyState === SOCKET_OPEN) {
        probeSocketLiveness();
      } else if (pausedReplaced && retryTimer === null) {
        // Hidden tab that was evicted with Close(4009) smoothly reclaims a live slot on foreground.
        retryNow();
      } else if (!pausedReplaced) {
        retryNow();
      }
    }
  };

  const handleFocus = () => {
    if (tabRole === "electing" || isHidden()) return;
    if (tabRole === "follower") {
      if (tabScopeKey && connectionStatus?.kind === "replaced" && connectionStatus.retryAt === null) {
        postToLeader({ type: "wake_replaced", scopeKey: tabScopeKey, tabId });
      }
      return;
    }
    if (pausedReplaced && retryTimer === null) {
      retryNow();
    }
  };

  const handlePageHide = (event: PageTransitionEvent) => {
    if (event.persisted) return;
    teardownTabCoordination();
    invalidateConnection();
  };

  const handlePageShow = (event: PageTransitionEvent) => {
    if (!event.persisted || subscribers.size === 0) return;
    if (socket?.readyState === SOCKET_OPEN) {
      probeSocketLiveness();
    } else {
      startForCurrentSession();
    }
  };

  async function beginConnection(): Promise<void> {
    if (subscribers.size === 0) return;
    const snapshot = dependencies.getSession();
    if (!snapshot.userId || !snapshot.accessToken) {
      invalidateConnection();
      return;
    }

    setReadContinuity(null);
    generation += 1;
    const currentGeneration = generation;
    clearTimers();
    const previous = socket;
    socket = null;
    connectedAt = null;
    sawHealthyFrame = false;
    setStreamAdmitted(false);
    previous?.close();
    activeWorkspace = snapshot.workspace ?? null;
    activeUserId = snapshot.userId;
    activeToken = snapshot.accessToken;
    recoveryInFlight = null;
    resyncInFlightGeneration = null;
    resyncHandledGeneration = null;

    const readiness = await dependencies.ensureSession();
    if (currentGeneration !== generation || subscribers.size === 0) return;
    if (readiness.status === "retry") {
      scheduleReconnect();
      return;
    }
    if (readiness.status === "signed_out") {
      invalidateConnection();
      return;
    }
    const latest = dependencies.getSession();
    if (latest.userId !== readiness.userId || latest.accessToken !== readiness.accessToken) return;

    const initialCursor = readCursor(readiness.userId);
    let contactsRevision: string | undefined;
    try {
      // Refresh membership on every connection before any event replay can render
      // a conversation that was removed while this device was disconnected.
      const baseline = await dependencies.sync();
      contactsRevision = baseline.contactsRevision;
      if (currentGeneration !== generation || subscribers.size === 0) return;
      if (!baselinedCursorUsers.has(readiness.userId) && initialCursor === 0) replaceCursor(readiness.userId, baseline.maxEventId);
      if (baselinedCursorUsers.has(readiness.userId)) window.dispatchEvent(new Event("im:task-access-reset"));
      baselinedCursorUsers.add(readiness.userId);
      await signalRecovery(currentGeneration, baseline);
      if (currentGeneration !== generation || subscribers.size === 0) return;
    } catch (error) {
      if (currentGeneration !== generation) return;
      dependencies.reportError(error);
      scheduleReconnect();
      return;
    }

    activeUserId = readiness.userId;
    activeToken = readiness.accessToken;
    let url: string;
    try { url = await dependencies.resolveUrl(readiness.accessToken); } catch (error) {
      if (currentGeneration === generation) {
        dependencies.reportError(error);
        scheduleReconnect(error instanceof UserStreamCooldownError ? error.retryAfter * 1000 : 0,
          error instanceof UserStreamCooldownError ? "cooldown" : "reconnecting");
      }
      return;
    }
    if (currentGeneration !== generation || subscribers.size === 0) return;
    const nextSocket = dependencies.createSocket(url);
    socket = nextSocket;
    handshakeTimer = window.setTimeout(() => {
      handshakeTimer = null;
      if (currentGeneration !== generation || socket !== nextSocket || nextSocket.readyState === SOCKET_OPEN) return;
      abortActiveSocket();
      scheduleReconnect();
    }, HANDSHAKE_TIMEOUT_MS);
    nextSocket.onopen = () => {
      if (currentGeneration !== generation || socket !== nextSocket) return;
      clearHandshakeTimer();
      connectedAt = Date.now();
      sawHealthyFrame = false;
      setStreamAdmitted(false);
      // Keep recovering/cooldown status and grace state intact until the server confirms admission
      // with `stream.ready` (or another valid server frame) so an immediate `Close(1013)` never flashes.
      nextSocket.send(
        JSON.stringify(userResume(readCursor(readiness.userId), contactsRevision))
      );
      readyProbeTimer = window.setTimeout(() => {
        readyProbeTimer = null;
        if (currentGeneration === generation && socket === nextSocket && nextSocket.readyState === SOCKET_OPEN && !streamAdmitted) {
          probeSocketLiveness();
        }
      }, LEGACY_READY_PROBE_MS);
      pingTimer = window.setInterval(() => {
        if (currentGeneration === generation && socket === nextSocket && nextSocket.readyState === SOCKET_OPEN) {
          probeSocketLiveness(PERIODIC_LIVENESS_TIMEOUT_MS);
        }
      }, 25_000);
    };
    nextSocket.onmessage = (event) => {
      if (currentGeneration !== generation || socket !== nextSocket) return;
      dispatchFrame(event.data, currentGeneration, readiness.userId);
    };
    nextSocket.onerror = () => {
      if (currentGeneration !== generation || socket !== nextSocket) return;
      dependencies.reportError(new Error("user stream socket error"));
    };
    nextSocket.onclose = (event) => {
      if (currentGeneration !== generation || socket !== nextSocket) return;
      const wasHealthy = sawHealthyFrame || (connectedAt !== null && Date.now() - connectedAt >= HEALTHY_CONNECTION_UPTIME_MS);
      connectedAt = null;
      sawHealthyFrame = false;
      setStreamAdmitted(false);
      if (wasHealthy) reconnectAttempt = 0;
      clearTimers();
      socket = null;
      const action = event && closeActions[event.code];
      if (action === "replaced") {
        handleReplacedClose();
        return;
      }
      if (event && action === "policy") {
        consecutivePolicyCloses = wasHealthy ? 1 : consecutivePolicyCloses + 1;
        const reason = typeof event.reason === "string" && event.reason.trim() ? `: ${event.reason.trim()}` : "";
        dependencies.reportError(
          new Error(`user stream closed by server policy (${event.code}${reason}), attempt ${consecutivePolicyCloses}`),
        );
        if (consecutivePolicyCloses >= POLICY_CLOSE_COOLDOWN_THRESHOLD) {
          const exponent = Math.min(consecutivePolicyCloses - POLICY_CLOSE_COOLDOWN_THRESHOLD, 4);
          const policyDelay = Math.min(MAX_POLICY_CLOSE_COOLDOWN_MS, POLICY_CLOSE_COOLDOWN_BASE_MS * 2 ** exponent);
          scheduleReconnect(policyDelay, "cooldown", true);
          return;
        }
        scheduleReconnect(0, "reconnecting");
        return;
      }
      consecutivePolicyCloses = 0;
      scheduleReconnect(action === "cooldown" ? 30_000 : 0, action === "cooldown" ? "cooldown" : "reconnecting");
    };
  }

  async function runFollowerCatchUpSync(coordGen: number, currentGeneration: number, userId: string): Promise<void> {
    if (followerCatchUpInFlight || coordGen !== tabCoordGeneration || tabRole !== "follower" || subscribers.size === 0) return;
    followerCatchUpInFlight = true;
    try {
      const snapshot = await dependencies.sync();
      if (coordGen !== tabCoordGeneration || currentGeneration !== generation || tabRole !== "follower" || subscribers.size === 0) return;
      if (Number.isFinite(snapshot.maxEventId) && snapshot.maxEventId > readCursor(userId)) {
        writeCursor(userId, snapshot.maxEventId);
      }
      window.dispatchEvent(new Event("im:task-access-reset"));
      await signalRecovery(currentGeneration, snapshot);
    } catch (error) {
      if (coordGen === tabCoordGeneration) dependencies.reportError(error);
    } finally {
      followerCatchUpInFlight = false;
    }
  }

  function applyLeaderStatusInFollower(
    coordGen: number,
    currentGeneration: number,
    userId: string,
    status: UserStreamConnectionStatus,
    leaderContinuousAccount: string | null,
    leaderCursor?: number,
  ): void {
    latestLeaderStatus = status;
    latestLeaderContinuousAccount = leaderContinuousAccount;
    if (typeof leaderCursor === "number" && Number.isFinite(leaderCursor)) {
      latestLeaderCursor = Math.max(latestLeaderCursor, leaderCursor);
    }
    sawLeaderState = true;
    if (!followerSynced || coordGen !== tabCoordGeneration || tabRole !== "follower") return;
    setConnectionStatus(status);
    setReadContinuity(leaderContinuousAccount === userId && !recoveryInFlight ? userId : null);
    if (status?.kind === "replaced" && status.retryAt === null && !isHidden() && tabScopeKey) {
      postToLeader({ type: "visible_replaced", scopeKey: tabScopeKey, tabId });
    }
    if (latestLeaderCursor > readCursor(userId)) {
      void runFollowerCatchUpSync(coordGen, currentGeneration, userId);
    }
  }

  async function startFollowerSession(coordGen: number, userId: string): Promise<void> {
    if (coordGen !== tabCoordGeneration || tabRole !== "follower" || subscribers.size === 0) return;
    clearFollowerRetryTimer();
    clearTimers();
    if (socket) {
      const stray = socket;
      socket = null;
      stray.close();
    }
    generation += 1;
    const currentGeneration = generation;
    const readiness = await dependencies.ensureSession();
    if (coordGen !== tabCoordGeneration || currentGeneration !== generation || tabRole !== "follower" || subscribers.size === 0) return;
    if (readiness.status === "signed_out") {
      teardownTabCoordination();
      invalidateConnection();
      return;
    }
    if (readiness.status === "retry") {
      followerRetryTimer = window.setTimeout(() => {
        followerRetryTimer = null;
        void startFollowerSession(coordGen, userId);
      }, 2_000);
      return;
    }
    const latest = dependencies.getSession();
    if (latest.userId !== readiness.userId || !latest.accessToken) return;
    activeUserId = latest.userId;
    activeToken = latest.accessToken;

    const initialCursor = readCursor(readiness.userId);
    try {
      const baseline = await dependencies.sync();
      if (coordGen !== tabCoordGeneration || currentGeneration !== generation || tabRole !== "follower" || subscribers.size === 0) return;
      if (!baselinedCursorUsers.has(readiness.userId) && initialCursor === 0) {
        replaceCursor(readiness.userId, baseline.maxEventId);
      }
      if (baselinedCursorUsers.has(readiness.userId)) {
        window.dispatchEvent(new Event("im:task-access-reset"));
      }
      baselinedCursorUsers.add(readiness.userId);
      await signalRecovery(currentGeneration, baseline);
      if (coordGen !== tabCoordGeneration || currentGeneration !== generation || tabRole !== "follower" || subscribers.size === 0) return;
    } catch (error) {
      if (coordGen !== tabCoordGeneration || tabRole !== "follower") return;
      dependencies.reportError(error);
      followerRetryTimer = window.setTimeout(() => {
        followerRetryTimer = null;
        void startFollowerSession(coordGen, userId);
      }, 2_000);
      return;
    }

    followerSynced = true;
    setStreamAdmitted(latestLeaderAdmitted);
    const queued = followerQueuedEvents;
    followerQueuedEvents = [];
    for (const event of queued) {
      deliverEvent(event, currentGeneration, readiness.userId, { isOriginatingTab: false });
    }
    if (sawLeaderState) {
      applyLeaderStatusInFollower(
        coordGen,
        currentGeneration,
        readiness.userId,
        latestLeaderStatus,
        latestLeaderContinuousAccount,
        latestLeaderCursor,
      );
    }
    if (tabScopeKey) {
      postToLeader({
        type: "follower_hello",
        scopeKey: tabScopeKey,
        tabId,
        cursor: readCursor(readiness.userId),
      });
    }
  }

  function handleTabMessage(raw: unknown, coordGen: number, userId: string): void {
    if (coordGen !== tabCoordGeneration || subscribers.size === 0) return;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    const msg = raw as TabStreamMessage;
    if (typeof msg.scopeKey !== "string" || msg.scopeKey !== tabScopeKey) return;

    if (tabRole === "leader") {
      switch (msg.type) {
        case "follower_hello":
          broadcastToFollowers({
            type: "leader_state",
            admitted: streamAdmitted,
            scopeKey: tabScopeKey,
            leaderId: tabId,
            targetTabId: msg.tabId,
            status: connectionStatus,
            continuousAccount,
            cursor: readCursor(userId),
          });
          return;
        case "retry_now":
          retryNow();
          return;
        case "probe_liveness":
          if (socket?.readyState === SOCKET_OPEN) {
            probeSocketLiveness();
          } else if (!pausedReplaced) {
            retryNow();
          }
          return;
        case "wake_replaced":
          if (pausedReplaced && retryTimer === null) {
            retryNow();
          }
          return;
        case "visible_replaced":
          if (pausedReplaced && retryTimer === null) {
            scheduleReplacedVisibleBackoff({ requestedByVisibleFollower: true });
          }
          return;
        default:
          return;
      }
    }

    if (tabRole !== "follower") return;
    switch (msg.type) {
      case "admission":
        latestLeaderAdmitted = msg.admitted === true;
        if (followerSynced) setStreamAdmitted(latestLeaderAdmitted);
        return;
      case "leader_hello":
      case "leader_state":
        if (msg.type === "leader_state" && msg.targetTabId && msg.targetTabId !== tabId) return;
        latestLeaderAdmitted = msg.type === "leader_state" && msg.admitted === true;
        if (followerSynced) setStreamAdmitted(latestLeaderAdmitted);
        applyLeaderStatusInFollower(coordGen, generation, userId, msg.status, msg.continuousAccount, msg.cursor);
        return;
      case "status":
        applyLeaderStatusInFollower(coordGen, generation, userId, msg.status, msg.continuousAccount, msg.cursor);
        return;
      case "event":
        if (msg.event.eventId !== undefined) {
          latestLeaderCursor = Math.max(latestLeaderCursor, msg.event.eventId);
        }
        if (!followerSynced) {
          followerQueuedEvents.push(msg.event);
          return;
        }
        deliverEvent(msg.event, generation, userId, { isOriginatingTab: false });
        return;
      case "resync": {
        if (!followerSynced) {
          latestLeaderCursor = Math.max(latestLeaderCursor, msg.snapshot.maxEventId);
          return;
        }
        if (msg.reason === "cursor_ahead_of_event_store") {
          replaceCursor(userId, msg.snapshot.maxEventId);
        } else if (Number.isFinite(msg.snapshot.maxEventId) && msg.snapshot.maxEventId > readCursor(userId)) {
          writeCursor(userId, msg.snapshot.maxEventId);
        }
        window.dispatchEvent(new Event("im:task-access-reset"));
        void signalRecovery(generation, msg.snapshot);
        return;
      }
      case "membership_changed":
        dependencies.onMembershipChanged?.();
        teardownTabCoordination();
        invalidateConnection();
        return;
      default:
        return;
    }
  }

  function startForCurrentSession(): void {
    if (subscribers.size === 0) return;
    const snapshot = dependencies.getSession();
    if (!snapshot.userId || !snapshot.accessToken) {
      teardownTabCoordination();
      invalidateConnection();
      return;
    }
    const provider = dependencies.tabCoordination;
    if (!provider) {
      tabRole = "direct";
      void beginConnection();
      return;
    }

    const userId = snapshot.userId;
    const nextScopeKey = provider.getScopeKey(userId);
    teardownTabCoordination();
    invalidateConnection();
    activeWorkspace = snapshot.workspace ?? null;
    activeUserId = userId;
    activeToken = snapshot.accessToken;
    const coordGen = ++tabCoordGeneration;
    tabScopeKey = nextScopeKey;
    const channelName = `nano:user-stream:${nextScopeKey}`;
    const lockName = `nano:user-stream-lock:${nextScopeKey}`;
    let channel: TabChannel;
    try {
      channel = provider.createChannel(channelName);
    } catch {
      teardownTabCoordination();
      tabRole = "direct";
      void beginConnection();
      return;
    }
    tabChannel = channel;
    tabRole = "electing";
    channel.onmessage = (event) => handleTabMessage(event.data, coordGen, userId);

    let heldAsLeader = false;
    const holdLock = (onPromoted: () => void) =>
      new Promise<void>((resolve) => {
        if (coordGen !== tabCoordGeneration || subscribers.size === 0) {
          resolve();
          return;
        }
        releaseLeaderLock = resolve;
        onPromoted();
      });

    const promoteToLeader = () => {
      if (coordGen !== tabCoordGeneration || subscribers.size === 0) return;
      const wasPausedReplaced =
        tabRole === "follower" && latestLeaderStatus?.kind === "replaced" && latestLeaderStatus.retryAt === null;
      clearFollowerRetryTimer();
      followerLockAbort = null;
      followerSynced = false;
      followerQueuedEvents = [];
      setStreamAdmitted(false);
      tabRole = "leader";
      if (wasPausedReplaced && isHidden()) {
        clearGraceState();
        clearTimers();
        pausedReplaced = true;
        pendingRetryAt = null;
        pendingStatusKind = "replaced";
        setConnectionStatus({ kind: "replaced", retryAt: null });
        broadcastToFollowers({
          type: "leader_hello",
          scopeKey: nextScopeKey,
          leaderId: tabId,
          status: connectionStatus,
          continuousAccount,
          cursor: readCursor(userId),
        });
        return;
      }
      broadcastToFollowers({
        type: "leader_hello",
        scopeKey: nextScopeKey,
        leaderId: tabId,
        status: connectionStatus,
        continuousAccount,
        cursor: readCursor(userId),
      });
      void beginConnection();
    };

    try {
      void provider.locks
        .request(lockName, { ifAvailable: true }, (lock) => {
          if (!lock) return;
          heldAsLeader = true;
          return holdLock(promoteToLeader);
        })
        .then(() => {
          if (heldAsLeader || coordGen !== tabCoordGeneration || subscribers.size === 0) return;
          tabRole = "follower";
          void startFollowerSession(coordGen, userId);
          const abort = new AbortController();
          followerLockAbort = abort;
          void provider.locks
            .request(lockName, { signal: abort.signal }, (lock) => {
              if (!lock) return;
              return holdLock(promoteToLeader);
            })
            .catch((err) => {
              if (coordGen !== tabCoordGeneration || subscribers.size === 0) return;
              if (err && typeof err === "object" && (err as { name?: string }).name === "AbortError") return;
              teardownTabCoordination();
              tabRole = "direct";
              void beginConnection();
            });
        })
        .catch(() => {
          if (coordGen !== tabCoordGeneration || subscribers.size === 0) return;
          teardownTabCoordination();
          tabRole = "direct";
          void beginConnection();
        });
    } catch {
      if (coordGen !== tabCoordGeneration || subscribers.size === 0) return;
      teardownTabCoordination();
      tabRole = "direct";
      void beginConnection();
    }
  }

  function reconcileSession(): void {
    if (subscribers.size === 0) return;
    const current = dependencies.getSession();
    if (!current.userId || !current.accessToken) {
      teardownTabCoordination();
      invalidateConnection();
      return;
    }
    const nextScope = dependencies.tabCoordination ? dependencies.tabCoordination.getScopeKey(current.userId) : null;
    const sameScope = !dependencies.tabCoordination || nextScope === tabScopeKey;
    if (current.userId === activeUserId && (current.workspace ?? null) === activeWorkspace && sameScope) {
      if (current.accessToken === activeToken) return;
      if (tabRole === "follower" || tabRole === "electing") {
        activeToken = current.accessToken;
        return;
      }
      // An already-open user stream is bound to the server session_id, not the short-lived JWT,
      // and a background token refresh must not break an active 1013/429 cooldown or 4009 paused state.
      if (socket?.readyState === SOCKET_OPEN || (pendingStatusKind === "cooldown" && retryTimer !== null) || pausedReplaced) {
        activeToken = current.accessToken;
        return;
      }
      void beginConnection();
      return;
    }
    if (activeUserId !== null) {
      teardownTabCoordination();
      invalidateConnection();
    }
    startForCurrentSession();
  }

  return {
    retryNow,
    subscribe(subscriber) {
      subscribers.add(subscriber);
      subscriber.onAdmission?.(streamAdmitted ? activeUserId : null, streamAdmitted ? activeWorkspace : null);
      subscriber.onReadContinuity?.(continuousAccount);
      subscriber.onConnectionStatus?.(connectionStatus);
      if (subscribers.size === 1) {
        sessionUnsubscribe = dependencies.subscribeSession(reconcileSession);
        if (typeof window !== "undefined") {
          window.addEventListener("online", handleOnline);
          window.addEventListener("focus", handleFocus);
          window.addEventListener("pagehide", handlePageHide);
          window.addEventListener("pageshow", handlePageShow);
        }
        if (typeof document !== "undefined") {
          document.addEventListener("visibilitychange", handleVisibilityChange);
        }
        startForCurrentSession();
      }
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        subscribers.delete(subscriber);
        if (subscribers.size > 0) return;
        sessionUnsubscribe?.();
        sessionUnsubscribe = null;
        if (typeof window !== "undefined") {
          window.removeEventListener("online", handleOnline);
          window.removeEventListener("focus", handleFocus);
          window.removeEventListener("pagehide", handlePageHide);
          window.removeEventListener("pageshow", handlePageShow);
        }
        if (typeof document !== "undefined") {
          document.removeEventListener("visibilitychange", handleVisibilityChange);
        }
        teardownTabCoordination();
        invalidateConnection();
      };
    }
  };
}
