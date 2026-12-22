import type { UserStreamNotificationHint } from "@nano/product-contracts/client-parity";
import type { SessionReadiness } from "../../features/auth/auth-session";
import { UserStreamRecoveryError, userEventFrame, userPing, userPong, userResume, userResync, userStreamReady } from '@nano/product-contracts/im-chat-http';

export { UserStreamRecoveryError } from "./canonical-event";

export interface UserStreamEvent {
  eventType: string;
  contactDelta?: import('@nano/product-contracts/im-chat-http').ContactDelta;
  payload: Record<string, unknown>;
  eventId?: number;
  notificationHint?: UserStreamNotificationHint;
}

export type UserStreamConnectionStatus = { kind: "reconnecting" | "cooldown"; retryAt: number } | null;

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
  onConnectionStatus?(status: UserStreamConnectionStatus): void;
}

interface SessionSnapshot {
  userId: string | null;
  accessToken: string | null;
}

export interface UserStreamSocket {
  readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
  onclose: ((event?: { code: number }) => void) | null;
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
}

export interface UserStreamRuntime {
  subscribe(subscriber: UserStreamSubscriber): () => void;
  /** Immediately attempt reconnection when waiting on backoff (no-op during server cooldown). */
  retryNow(): void;
}

const SOCKET_OPEN = 1;
const MAX_BACKOFF_EXPONENT = 5;
export const SILENT_RECONNECT_GRACE_MS = 5_000;
export const FOREGROUND_LIVENESS_TIMEOUT_MS = 5_000;
/** Probe older IM servers that do not emit `stream.ready` so ready confirmation still completes promptly. */
export const LEGACY_READY_PROBE_MS = 1_500;
/** Require either a valid server frame or sustained socket uptime before resetting reconnect backoff. */
export const HEALTHY_CONNECTION_UPTIME_MS = 10_000;

export function createUserStreamRuntime(dependencies: UserStreamRuntimeDependencies): UserStreamRuntime {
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
  let readyProbeTimer: number | null = null;
  let livenessTimer: number | null = null;
  let graceTimer: number | null = null;
  let disconnectedSince: number | null = null;
  let pendingRetryAt: number | null = null;
  let pendingStatusKind: "reconnecting" | "cooldown" | null = null;
  let generation = 0;
  let reconnectAttempt = 0;
  let connectedAt: number | null = null;
  let sawHealthyFrame = false;
  let streamAdmitted = false;
  let activeUserId: string | null = null;
  let activeToken: string | null = null;
  let recoveryInFlight: Promise<void> | null = null;
  let resyncInFlightGeneration: number | null = null;
  let resyncHandledGeneration: number | null = null;

  function setReadContinuity(account: string | null): void {
    if (continuousAccount === account) return;
    continuousAccount = account;
    for (const subscriber of subscribers) subscriber.onReadContinuity?.(account);
  }

  function setConnectionStatus(status: UserStreamConnectionStatus): void {
    connectionStatus = status;
    for (const subscriber of subscribers) subscriber.onConnectionStatus?.(status);
  }

  function clearGraceState(): void {
    if (graceTimer !== null) {
      window.clearTimeout(graceTimer);
      graceTimer = null;
    }
    disconnectedSince = null;
    pendingRetryAt = null;
    pendingStatusKind = null;
  }

  function clearLivenessTimer(): void {
    if (livenessTimer !== null) {
      window.clearTimeout(livenessTimer);
      livenessTimer = null;
    }
  }

  function clearReadyProbeTimer(): void {
    if (readyProbeTimer !== null) {
      window.clearTimeout(readyProbeTimer);
      readyProbeTimer = null;
    }
  }

  function clearTimers(): void {
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (pingTimer !== null) {
      window.clearInterval(pingTimer);
      pingTimer = null;
    }
    clearReadyProbeTimer();
    clearLivenessTimer();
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
    if (streamAdmitted) return;
    streamAdmitted = true;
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
    streamAdmitted = false;
    previous?.close();
    activeUserId = null;
    activeToken = null;
    reconnectAttempt = 0;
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
        if (currentGeneration === generation && socket?.readyState === SOCKET_OPEN && streamAdmitted) {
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
    await signalRecovery(currentGeneration, result);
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
      dependencies.onMembershipChanged?.();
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
    if ((event.eventType === "conversation.membership_changed" || event.eventType === "conversation.deleted") && typeof event.payload.conversation_id === "string") {
      window.dispatchEvent(new CustomEvent("im:conversation-invalidated", { detail: event.payload.conversation_id }));
    }
    if (event.eventType === "message.created") dependencies.onMessageReceived?.(event.payload);
    if (event.eventId !== undefined) {
      const current = readCursor(userId);
      if (event.eventId <= current) return;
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
  }

  function scheduleReconnect(minimumDelay = 0, kind: "reconnecting" | "cooldown" = "reconnecting"): void {
    if (subscribers.size === 0) return;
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
      setConnectionStatus({ kind: "cooldown", retryAt });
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
            kind: pendingStatusKind ?? "reconnecting",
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
    if (subscribers.size === 0) return;
    if (pendingStatusKind === "cooldown" || connectionStatus?.kind === "cooldown") return;
    if (socket?.readyState === SOCKET_OPEN) {
      // Allow manual recovery when an unadmitted post-open socket has stalled past the grace window.
      if (streamAdmitted || connectionStatus?.kind !== "reconnecting") return;
      clearTimers();
      const stalled = socket;
      socket = null;
      connectedAt = null;
      sawHealthyFrame = false;
      streamAdmitted = false;
      stalled.close();
      reconnectAttempt = 0;
      pendingRetryAt = Date.now();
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

  function probeSocketLiveness(): void {
    if (subscribers.size === 0 || socket?.readyState !== SOCKET_OPEN || livenessTimer !== null) return;
    const probedSocket = socket;
    const probedGeneration = generation;
    try {
      probedSocket.send(JSON.stringify(userPing));
    } catch {
      if (probedGeneration === generation && socket === probedSocket) {
        clearTimers();
        socket = null;
        connectedAt = null;
        sawHealthyFrame = false;
        streamAdmitted = false;
        probedSocket.close();
        scheduleReconnect();
      }
      return;
    }
    livenessTimer = window.setTimeout(() => {
      livenessTimer = null;
      if (probedGeneration !== generation || socket !== probedSocket) return;
      clearTimers();
      socket = null;
      connectedAt = null;
      sawHealthyFrame = false;
      streamAdmitted = false;
      probedSocket.close();
      scheduleReconnect();
    }, FOREGROUND_LIVENESS_TIMEOUT_MS);
  }

  const handleOnline = () => {
    if (socket?.readyState === SOCKET_OPEN) {
      probeSocketLiveness();
    } else {
      retryNow();
    }
  };

  const handleVisibilityChange = () => {
    if (typeof document !== "undefined" && document.visibilityState === "visible") {
      if (socket?.readyState === SOCKET_OPEN) {
        probeSocketLiveness();
      } else {
        retryNow();
      }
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
    streamAdmitted = false;
    previous?.close();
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
    nextSocket.onopen = () => {
      if (currentGeneration !== generation || socket !== nextSocket) return;
      connectedAt = Date.now();
      sawHealthyFrame = false;
      streamAdmitted = false;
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
        if (currentGeneration === generation && nextSocket.readyState === SOCKET_OPEN) {
          nextSocket.send(JSON.stringify(userPing));
        }
      }, 25_000);
    };
    nextSocket.onmessage = (event) => {
      if (currentGeneration !== generation || socket !== nextSocket) return;
      dispatchFrame(event.data, currentGeneration, readiness.userId);
    };
    nextSocket.onerror = () => dependencies.reportError(new Error("user stream socket error"));
    nextSocket.onclose = (event) => {
      if (currentGeneration !== generation || socket !== nextSocket) return;
      const wasHealthy = sawHealthyFrame || (connectedAt !== null && Date.now() - connectedAt >= HEALTHY_CONNECTION_UPTIME_MS);
      connectedAt = null;
      sawHealthyFrame = false;
      streamAdmitted = false;
      if (wasHealthy) reconnectAttempt = 0;
      clearTimers();
      socket = null;
      scheduleReconnect(event?.code === 1013 ? 30_000 : 0, event?.code === 1013 ? "cooldown" : "reconnecting");
    };
  }

  function reconcileSession(): void {
    if (subscribers.size === 0) return;
    const current = dependencies.getSession();
    if (!current.userId || !current.accessToken) {
      invalidateConnection();
      return;
    }
    if (current.userId === activeUserId) {
      if (current.accessToken === activeToken) return;
      // An already-open user stream is bound to the server session_id, not the short-lived JWT,
      // and a background token refresh must not break an active 1013/429 server cooldown either.
      if (socket?.readyState === SOCKET_OPEN || (pendingStatusKind === "cooldown" && retryTimer !== null)) {
        activeToken = current.accessToken;
        return;
      }
      void beginConnection();
      return;
    }
    if (activeUserId !== null) {
      invalidateConnection();
    }
    void beginConnection();
  }

  return {
    retryNow,
    subscribe(subscriber) {
      subscribers.add(subscriber);
      subscriber.onReadContinuity?.(continuousAccount);
      subscriber.onConnectionStatus?.(connectionStatus);
      if (subscribers.size === 1) {
        sessionUnsubscribe = dependencies.subscribeSession(reconcileSession);
        if (typeof window !== "undefined") {
          window.addEventListener("online", handleOnline);
        }
        if (typeof document !== "undefined") {
          document.addEventListener("visibilitychange", handleVisibilityChange);
        }
        void beginConnection();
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
        }
        if (typeof document !== "undefined") {
          document.removeEventListener("visibilitychange", handleVisibilityChange);
        }
        invalidateConnection();
      };
    }
  };
}
