import type { UserStreamNotificationHint } from "@nano/product-contracts/client-parity";
import type { SessionReadiness } from "../../features/auth/auth-session";
import {
  UserStreamRecoveryError,
  validateCanonicalUserStreamEvent
} from "./canonical-event";

export { UserStreamRecoveryError } from "./canonical-event";

export interface UserStreamEvent {
  eventType: string;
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
}

const SOCKET_OPEN = 1;
const MAX_BACKOFF_EXPONENT = 5;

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
  let generation = 0;
  let reconnectAttempt = 0;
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

  function clearTimers(): void {
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (pingTimer !== null) {
      window.clearInterval(pingTimer);
      pingTimer = null;
    }
  }

  function invalidateConnection(): void {
    setReadContinuity(null);
    setConnectionStatus(null);
    generation += 1;
    clearTimers();
    const previous = socket;
    socket = null;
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
        if (currentGeneration === generation && socket?.readyState === SOCKET_OPEN) setReadContinuity(activeUserId);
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
    await signalRecovery(currentGeneration, result);
  }

  function parseEvent(frame: Record<string, unknown>): UserStreamEvent | null {
    if (frame.op !== "event" || typeof frame.event_type !== "string" || frame.event_type.length === 0) return null;
    const data = frame.data;
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    const payload = data as Record<string, unknown>;
    const rawEventId = typeof frame.event_id === "number" ? frame.event_id : payload.event_id;
    const eventId =
      typeof rawEventId === "number" && Number.isFinite(rawEventId) && rawEventId > 0 ? rawEventId : undefined;
    const rawHint = frame.notification_hint;
    const notificationHint =
      rawHint && typeof rawHint === "object" && !Array.isArray(rawHint)
        ? (rawHint as UserStreamNotificationHint)
        : undefined;
    return {
      eventType: frame.event_type,
      payload,
      ...(eventId === undefined ? {} : { eventId }),
      ...(notificationHint === undefined ? {} : { notificationHint })
    };
  }

  function dispatchFrame(raw: string, currentGeneration: number, userId: string): void {
    if (currentGeneration !== generation) return;
    let frame: unknown;
    try {
      frame = JSON.parse(raw);
    } catch (error) {
      dependencies.reportError(error);
      return;
    }
    if (!frame || typeof frame !== "object" || Array.isArray(frame)) return;
    const record = frame as Record<string, unknown>;
    if (record.op === "pong") return;
    if (record.op === "membership_changed") {
      dependencies.onMembershipChanged?.();
      invalidateConnection();
      return;
    }
    if (record.op === "resync_required") {
      const reason = typeof record.reason === "string" ? record.reason : undefined;
      void handleResync(currentGeneration, userId, reason);
      return;
    }
    const event = parseEvent(record);
    if (!event) return;
    try {
      validateCanonicalUserStreamEvent(event.eventType, event.payload);
    } catch (error) {
      reportSubscriberError(error);
      if (error instanceof UserStreamRecoveryError) {
        void signalRecovery(currentGeneration);
      }
      return;
    }
    if ((event.eventType === "conversation.membership_changed" || event.eventType === "conversation.deleted") && typeof event.payload.conversation_id === "string") {
      window.dispatchEvent(new CustomEvent("im:conversation-invalidated", { detail: event.payload.conversation_id }));
    }
    if (
      event.eventType === "task_graph.changed"
      || (event.eventType === "message.created"
        && typeof event.payload.system_notice === "object"
        && event.payload.system_notice !== null
        && (event.payload.system_notice as { kind?: unknown }).kind === "task_graph")
    ) {
      window.dispatchEvent(new CustomEvent("im:task-graph-changed", { detail: event.payload }));
    }
    if (event.eventType === "message.created") dependencies.onMessageReceived?.(event.payload);
    if (event.eventId !== undefined) {
      const current = readCursor(userId);
      if (event.eventId <= current) return;
      writeCursor(userId, event.eventId);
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
    setConnectionStatus({ kind, retryAt: Date.now() + delay });
    reconnectAttempt += 1;
    retryTimer = window.setTimeout(() => {
      retryTimer = null;
      void beginConnection();
    }, delay);
  }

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
    try {
      // Refresh membership on every connection before any event replay can render
      // a conversation that was removed while this device was disconnected.
      const baseline = await dependencies.sync();
      if (currentGeneration !== generation || subscribers.size === 0) return;
      if (!baselinedCursorUsers.has(readiness.userId) && initialCursor === 0) replaceCursor(readiness.userId, baseline.maxEventId);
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
      reconnectAttempt = 0;
      setConnectionStatus(null);
      setReadContinuity(readiness.userId);
      nextSocket.send(
        JSON.stringify({ op: "resume", after_event_id: readCursor(readiness.userId) })
      );
      pingTimer = window.setInterval(() => {
        if (currentGeneration === generation && nextSocket.readyState === SOCKET_OPEN) {
          nextSocket.send(JSON.stringify({ op: "ping" }));
        }
      }, 25_000);
    };
    nextSocket.onmessage = (event) => dispatchFrame(event.data, currentGeneration, readiness.userId);
    nextSocket.onerror = () => dependencies.reportError(new Error("user stream socket error"));
    nextSocket.onclose = (event) => {
      if (currentGeneration !== generation || socket !== nextSocket) return;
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
    if (current.userId === activeUserId && current.accessToken === activeToken) return;
    void beginConnection();
  }

  return {
    subscribe(subscriber) {
      subscribers.add(subscriber);
      subscriber.onReadContinuity?.(continuousAccount);
      subscriber.onConnectionStatus?.(connectionStatus);
      if (subscribers.size === 1) {
        sessionUnsubscribe = dependencies.subscribeSession(reconcileSession);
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
        invalidateConnection();
      };
    }
  };
}
