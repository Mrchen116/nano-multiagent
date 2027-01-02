import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createUserStreamRuntime,
  FOREGROUND_LIVENESS_TIMEOUT_MS,
  HANDSHAKE_TIMEOUT_MS,
  HEALTHY_CONNECTION_UPTIME_MS,
  LEGACY_READY_PROBE_MS,
  PERIODIC_LIVENESS_TIMEOUT_MS,
  REPLACED_VISIBLE_BACKOFF_MS,
  UserStreamRecoveryError,
  UserStreamCooldownError,
  type UserStreamRuntimeDependencies
} from "./user-stream-runtime";

class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static instances: FakeSocket[] = [];

  readonly url: string;
  readyState = FakeSocket.CONNECTING;
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event?: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeSocket.instances.push(this);
  }

  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }

  admit(): void {
    this.open();
    this.message({ op: "event", event_type: "stream.ready", data: {} });
  }

  message(value: unknown): void {
    this.onmessage?.({ data: JSON.stringify(value) });
  }

  disconnect(): void {
    this.readyState = 3;
    this.onclose?.();
  }

  send(value: string): void {
    this.sent.push(value);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }
}

interface MutableSession {
  workspace?: string;
  userId: string | null;
  accessToken: string | null;
}

const activeDisposers: Array<() => void> = [];

function setup(overrides: Partial<UserStreamRuntimeDependencies> = {}) {
  // Isolate the runtime-owned queue from timers the Vitest/jsdom worker already carries.
  vi.clearAllTimers();
  const session: MutableSession = { userId: "user-a", accessToken: "token-a" };
  const listeners = new Set<() => void>();
  const errors: unknown[] = [];
  const sync = vi.fn(async () => ({ maxEventId: 0 }));
  const ensureSession = vi.fn(async () => ({ status: "ready", userId: session.userId!, accessToken: session.accessToken! } as const));
  const dependencies: UserStreamRuntimeDependencies = {
    getSession: () => ({ ...session }),
    subscribeSession: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ensureSession,
    createSocket: (url) => new FakeSocket(url),
    readCursor: (userId) => Number(sessionStorage.getItem(`cursor:${userId}`) ?? "0"),
    writeCursor: (userId, cursor) => sessionStorage.setItem(`cursor:${userId}`, String(cursor)),
    sync,
    reportError: (error) => errors.push(error),
    resolveUrl: (token) => `ws://im.test/im/ws/user?token=${token}`,
    ...overrides
  };
  const rawRuntime = createUserStreamRuntime(dependencies);
  const runtime: typeof rawRuntime = {
    retryNow: () => rawRuntime.retryNow(),
    subscribe: (subscriber) => {
      const dispose = rawRuntime.subscribe(subscriber);
      activeDisposers.push(dispose);
      return dispose;
    },
  };
  return {
    runtime,
    session,
    errors,
    sync,
    ensureSession,
    updateSession(next: MutableSession) {
      session.workspace = next.workspace;
      session.userId = next.userId;
      session.accessToken = next.accessToken;
      for (const listener of listeners) listener();
    }
  };
}

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

describe("user stream runtime", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    FakeSocket.instances = [];
  });

  afterEach(() => {
    while (activeDisposers.length > 0) {
      activeDisposers.pop()?.();
    }
    vi.useRealTimers();
    sessionStorage.clear();
  });

  it("dispatches task changes only after cursor deduplication and resets on recovery", async () => {
    const { runtime } = setup();
    const changed = vi.fn(), reset = vi.fn();
    window.addEventListener("im:task-graph-changed", changed);
    window.addEventListener("im:task-access-reset", reset);
    try {
      runtime.subscribe({ onEvent: vi.fn() });
      await settle();
      const socket = FakeSocket.instances[0]!;
      socket.open();
      const frame = { op: "event", event_type: "task_graph.changed", event_id: 1, data: { graph_id: "g1" } };
      socket.message(frame);
      socket.message(frame);
      expect(changed).toHaveBeenCalledTimes(1);
      socket.message({op: "resync_required"});
      await settle();
      expect(reset).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("im:task-graph-changed", changed);
      window.removeEventListener("im:task-access-reset", reset);
    }
  });

  it("announces ticket cooldown and honors Retry-After before reconnecting", async () => {
    const resolveUrl = vi.fn().mockRejectedValueOnce(new UserStreamCooldownError(12)).mockResolvedValue("ws://im.test/stream");
    const onConnectionStatus = vi.fn();
    const { runtime } = setup({ resolveUrl });
    runtime.subscribe({ onEvent: vi.fn(), onConnectionStatus });
    await settle();
    expect(onConnectionStatus).toHaveBeenLastCalledWith({ kind: "cooldown", retryAt: Date.now() + 12_000 });
    await vi.advanceTimersByTimeAsync(11_999);
    expect(resolveUrl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeSocket.instances).toHaveLength(1);
    FakeSocket.instances[0]!.open();
    // Raw open alone must not clear cooldown until server confirms admission.
    expect(onConnectionStatus).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "cooldown" }));
    FakeSocket.instances[0]!.message({ op: "event", event_type: "stream.ready", data: {} });
    expect(onConnectionStatus).toHaveBeenLastCalledWith(null);
  });

  it("reports admission across silent reconnects, workspace changes and late frames", async () => {
    const { runtime, session, updateSession } = setup();
    session.workspace = "team-a";
    const onAdmission = vi.fn();
    const onConnectionStatus = vi.fn();
    runtime.subscribe({ onEvent: vi.fn(), onAdmission, onConnectionStatus });
    await settle();
    const socket = FakeSocket.instances[0]!;
    socket.open();
    expect(onAdmission).toHaveBeenLastCalledWith(null, null);
    socket.message({ op: "event", event_type: "stream.ready", data: {} });
    expect(onAdmission).toHaveBeenLastCalledWith("user-a", "team-a");
    socket.message({ op: "resync_required" });
    expect(onAdmission).toHaveBeenLastCalledWith("user-a", "team-a");
    socket.disconnect();
    expect(onAdmission).toHaveBeenLastCalledWith(null, null);
    expect(onConnectionStatus).toHaveBeenLastCalledWith(null);
    runtime.retryNow();
    await settle();
    const restored = FakeSocket.instances[1]!;
    restored.admit();
    expect(onAdmission).toHaveBeenLastCalledWith("user-a", "team-a");
    updateSession({ ...session, workspace: "team-b" });
    await settle();
    restored.admit();
    expect(onAdmission).toHaveBeenLastCalledWith(null, null);
    FakeSocket.instances[2]!.admit();
    expect(onAdmission).toHaveBeenLastCalledWith("user-a", "team-b");
    updateSession({ userId: null, accessToken: null });
    expect(onAdmission).toHaveBeenLastCalledWith(null, null);
  });

  it("breaks cached-read continuity while resyncing and on socket loss", async () => {
    const onReadContinuity = vi.fn();
    const { runtime, sync } = setup();
    runtime.subscribe({onEvent: vi.fn(), onReadContinuity});
    await settle();
    const socket = FakeSocket.instances[0]!;
    expect(onReadContinuity).toHaveBeenLastCalledWith(null);
    socket.open();
    expect(onReadContinuity).toHaveBeenLastCalledWith(null);
    socket.message({ op: "event", event_type: "stream.ready", data: {} });
    expect(onReadContinuity).toHaveBeenLastCalledWith("user-a");
    let finish!: (snapshot: {maxEventId: number}) => void;
    sync.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    socket.message({op: "resync_required"});
    expect(onReadContinuity).toHaveBeenLastCalledWith(null);
    finish({maxEventId: 10});
    await settle();
    expect(onReadContinuity).toHaveBeenLastCalledWith("user-a");
    socket.disconnect();
    expect(onReadContinuity).toHaveBeenLastCalledWith(null);
  });

  it("announces a bounded wait when a slow consumer is disconnected", async () => {
    const onConnectionStatus = vi.fn();
    const { runtime } = setup();
    runtime.subscribe({ onEvent: vi.fn(), onConnectionStatus });
    await settle();
    FakeSocket.instances[0]!.open();
    FakeSocket.instances[0]!.onclose?.({ code: 1013 });
    expect(onConnectionStatus).toHaveBeenLastCalledWith({ kind: "cooldown", retryAt: Date.now() + 30_000 });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(FakeSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it("shares one socket across subscribers, resumes from the user cursor, and stops after the last idempotent dispose", async () => {
    sessionStorage.setItem("cursor:user-a", "41");
    const { runtime } = setup();
    const disposeA = runtime.subscribe({ onEvent: vi.fn() });
    const disposeB = runtime.subscribe({ onEvent: vi.fn() });
    await settle();

    expect(FakeSocket.instances).toHaveLength(1);
    const socket = FakeSocket.instances[0]!;
    socket.open();
    expect(socket.sent).toContain(JSON.stringify({ op: "resume", after_event_id: 41 }));

    disposeA();
    expect(socket.closed).toBe(false);
    disposeA();
    disposeB();
    expect(socket.closed).toBe(true);
    await vi.runOnlyPendingTimersAsync();
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("pings while live, then reconnects and signals recovery after the socket closes", async () => {
    sessionStorage.setItem("cursor:user-a", "1");
    const recovered = vi.fn(async () => undefined);
    const { runtime, ensureSession } = setup();
    runtime.subscribe({ onEvent: vi.fn(), onRecovery: recovered });
    await settle();
    const first = FakeSocket.instances[0]!;
    first.open();

    await vi.advanceTimersToNextTimerAsync();
    expect(first.sent).toContain(JSON.stringify({ op: "ping" }));
    first.disconnect();
    await vi.advanceTimersToNextTimerAsync();
    await settle();
    expect(ensureSession).toHaveBeenCalledTimes(2);
    const second = FakeSocket.instances[1]!;
    second.open();
    await settle();
    expect(recovered).toHaveBeenCalledTimes(2);
  });

  it.each(["retry", "signed_out"] as const)("honors %s readiness without opening a socket", async (status) => {
    const ensureSession = vi.fn(async () => ({ status } as const));
    const { runtime } = setup({ ensureSession });
    runtime.subscribe({ onEvent: vi.fn() });
    await settle();
    expect(FakeSocket.instances).toHaveLength(0);
    if (status === "retry") {
      await vi.advanceTimersToNextTimerAsync();
      await settle();
      expect(ensureSession).toHaveBeenCalledTimes(2);
    } else {
      await vi.runOnlyPendingTimersAsync();
      expect(ensureSession).toHaveBeenCalledTimes(1);
    }
  });

  it("replaces the generation on token/user change and ignores stale socket callbacks", async () => {
    const events = vi.fn();
    const { runtime, updateSession } = setup();
    runtime.subscribe({ onEvent: events });
    await settle();
    const oldSocket = FakeSocket.instances[0]!;
    oldSocket.open();

    updateSession({ userId: "user-b", accessToken: "token-b" });
    await settle();
    expect(oldSocket.closed).toBe(true);
    const nextSocket = FakeSocket.instances[1]!;
    expect(nextSocket.url).toContain("token-b");
    oldSocket.message({ op: "event", event_type: "message.created", data: { event_id: 99 } });
    oldSocket.disconnect();
    await vi.runOnlyPendingTimersAsync();
    expect(events).not.toHaveBeenCalled();
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it("advances persistent cursors monotonically before isolating subscriber failures", async () => {
    const healthy = vi.fn();
    const broken = vi.fn(() => {
      throw new Error("subscriber failed");
    });
    const { runtime, errors } = setup();
    runtime.subscribe({ onEvent: broken });
    runtime.subscribe({ onEvent: healthy });
    await settle();
    const socket = FakeSocket.instances[0]!;
    socket.open();

    socket.message({ op: "event", event_type: "future.persisted", data: { event_id: 7, content: "hello" } });
    socket.message({ op: "event", event_type: "future.persisted", data: { event_id: 5 } });
    socket.message({ op: "event", event_type: "node.status_changed", data: { node_id: "n-1",status:"online" } });
    socket.message({ op: "event", event_type: 42, data: { event_id: 100 } });

    expect(sessionStorage.getItem("cursor:user-a")).toBe("7");
    // event_id=5 is older than the persisted cursor=7 and must not reach any
    // subscriber. The unsequenced status event remains deliverable.
    expect(healthy).toHaveBeenCalledTimes(2);
    expect(errors).toHaveLength(2);
  });

  it("keeps resume, event dispatch, ping, and in-tab cursor continuity when storage throws", async () => {
    const received = vi.fn();
    const storageError = new DOMException("blocked", "SecurityError");
    const { runtime, errors } = setup({
      readCursor: () => {
        throw storageError;
      },
      writeCursor: () => {
        throw storageError;
      }
    });
    runtime.subscribe({ onEvent: received });
    await settle();

    const first = FakeSocket.instances[0]!;
    expect(() => first.open()).not.toThrow();
    expect(first.sent).toContain(JSON.stringify({ op: "resume", after_event_id: 0 }));
    expect(() =>
      first.message({ op: "event", event_type: "future.persisted", data: { event_id: 7, content: "visible" } })
    ).not.toThrow();
    expect(received).toHaveBeenCalledTimes(1);

    await vi.advanceTimersToNextTimerAsync();
    expect(first.sent).toContain(JSON.stringify({ op: "ping" }));
    first.disconnect();
    await vi.advanceTimersToNextTimerAsync();
    await settle();
    const second = FakeSocket.instances[1]!;
    expect(() => second.open()).not.toThrow();
    expect(second.sent).toContain(JSON.stringify({ op: "resume", after_event_id: 7 }));
    expect(errors.length).toBeGreaterThan(0);
  });

  it("aligns resync with max cursor and settles isolated recovery callbacks once per generation", async () => {
    sessionStorage.setItem("cursor:user-a", "12");
    let releaseSync!: (value: { maxEventId: number }) => void;
    const sync = vi.fn<() => Promise<{ maxEventId: number }>>().mockResolvedValueOnce({ maxEventId: 12 }).mockImplementation(() => new Promise<{ maxEventId: number }>((resolve) => { releaseSync = resolve; }));
    const recovered = vi.fn(async () => undefined);
    const brokenRecovery = vi.fn(async () => {
      throw new Error("recovery failed");
    });
    const { runtime, errors } = setup({ sync });
    runtime.subscribe({ onEvent: vi.fn(), onRecovery: recovered });
    runtime.subscribe({ onEvent: vi.fn(), onRecovery: brokenRecovery });
    await settle();
    const socket = FakeSocket.instances[0]!;
    socket.open();

    socket.message({ op: "resync_required" });
    socket.message({ op: "resync_required" });
    expect(sync).toHaveBeenCalledTimes(2);
    releaseSync({ maxEventId: 20 });
    await settle();

    expect(sessionStorage.getItem("cursor:user-a")).toBe("20");
    expect(recovered).toHaveBeenCalledTimes(2);
    expect(brokenRecovery).toHaveBeenCalledTimes(2);
    expect(errors).toHaveLength(2);
    socket.message({ op: "resync_required" });
    await settle();
    expect(sync).toHaveBeenCalledTimes(2);
  });

  it("does not let stale resync completion mutate a new user's cursor", async () => {
    sessionStorage.setItem("cursor:user-a", "1");
    let releaseSync!: (value: { maxEventId: number }) => void;
    const sync = vi
      .fn<() => Promise<{ maxEventId: number }>>()
      .mockResolvedValueOnce({ maxEventId: 1 })
      .mockImplementationOnce(() => new Promise<{ maxEventId: number }>((resolve) => {
        releaseSync = resolve;
      }))
      // The new user's own cold-start baseline is a separate, legitimate sync.
      .mockResolvedValueOnce({ maxEventId: 0 });
    const { runtime, updateSession } = setup({ sync });
    runtime.subscribe({ onEvent: vi.fn(), onRecovery: vi.fn() });
    await settle();
    const socket = FakeSocket.instances[0]!;
    socket.open();
    socket.message({ op: "resync_required" });

    updateSession({ userId: "user-b", accessToken: "token-b" });
    await settle();
    releaseSync({ maxEventId: 50 });
    await settle();

    expect(sessionStorage.getItem("cursor:user-a")).toBe("1");
    expect(sessionStorage.getItem("cursor:user-b")).toBeNull();
  });

  it("establishes a cold cursor baseline from sync before opening the first socket", async () => {
    const sync = vi.fn(async () => ({ maxEventId: 42 }));
    const received = vi.fn();
    const recovered = vi.fn();
    const { runtime } = setup({ sync });
    runtime.subscribe({ onEvent: received, onRecovery: recovered });
    await settle();

    expect(sync).toHaveBeenCalledTimes(1);
    const socket = FakeSocket.instances[0]!;
    socket.open();
    await settle();
    expect(socket.sent).toContain(JSON.stringify({ op: "resume", after_event_id: 42 }));
    expect(received).not.toHaveBeenCalled();
    expect(recovered).toHaveBeenCalledTimes(1);
  });

  it("reconnects and retries when epoch resync cannot establish the replacement cursor", async () => {
    sessionStorage.setItem("cursor:user-a", "50");
    const syncError = new Error("sync unavailable");
    const sync = vi.fn().mockResolvedValueOnce({ maxEventId: 50 }).mockRejectedValueOnce(syncError).mockResolvedValue({ maxEventId: 3 });
    const recovered = vi.fn();
    const received = vi.fn();
    const { runtime, errors } = setup({ sync });
    runtime.subscribe({ onEvent: received, onRecovery: recovered });
    await settle();
    const first = FakeSocket.instances[0]!;
    first.open();

    first.message({ op: "resync_required", reason: "cursor_ahead_of_event_store" });
    await settle();

    expect(errors).toContain(syncError);
    expect(first.closed).toBe(true);
    expect(recovered).toHaveBeenCalledTimes(1);
    await vi.advanceTimersToNextTimerAsync();
    await settle();
    const second = FakeSocket.instances[1]!;
    second.open();
    expect(second.sent).toContain(JSON.stringify({ op: "resume", after_event_id: 50 }));
    second.message({ op: "resync_required", reason: "cursor_ahead_of_event_store" });
    await settle();
    expect(sync).toHaveBeenCalledTimes(4);
    expect(sessionStorage.getItem("cursor:user-a")).toBe("3");
    expect(recovered).toHaveBeenCalledTimes(3);
    second.message({ op: "event", event_type: "future.persisted", event_id: 4, data: { content: "new epoch" } });
    expect(received).toHaveBeenCalledWith(expect.objectContaining({ eventId: 4 }));
  });

  it("drops persisted duplicate or stale event ids before any subscriber sees them", async () => {
    sessionStorage.setItem("cursor:user-a", "7");
    const received = vi.fn();
    const { runtime } = setup();
    runtime.subscribe({ onEvent: received });
    await settle();
    const socket = FakeSocket.instances[0]!;
    socket.open();

    socket.message({ op: "event", event_type: "future.persisted", event_id: 7, data: { content: "duplicate" } });
    socket.message({ op: "event", event_type: "future.persisted", event_id: 6, data: { content: "stale" } });
    socket.message({ op: "event", event_type: "future.persisted", event_id: 8, data: { content: "fresh" } });

    expect(received).toHaveBeenCalledTimes(1);
    expect(received.mock.calls[0]![0]).toMatchObject({ eventType: "future.persisted", eventId: 8 });
  });

  it("coalesces authoritative recovery when a domain rejects a malformed canonical event", async () => {
    sessionStorage.setItem("cursor:user-a", "1");
    const recovered = vi.fn();
    const { runtime, errors } = setup();
    runtime.subscribe({
      onEvent: () => { throw new UserStreamRecoveryError("invalid message.created payload"); },
      onRecovery: recovered
    });
    await settle();
    const socket = FakeSocket.instances[0]!;
    socket.open();

    socket.message({ op: "event", event_type: "message.created", event_id: 1, data: { message_id: null } });
    socket.message({ op: "event", event_type: "message.created", event_id: 2, data: { message_id: null } });
    await settle();

    expect(errors).toHaveLength(2);
    expect(recovered).toHaveBeenCalledTimes(2);
    expect(sessionStorage.getItem("cursor:user-a")).toBe("1");
  });

  it("allows a later corruption to trigger recovery after reconnect recovery settled", async () => {
    sessionStorage.setItem("cursor:user-a", "1");
    let releaseRecovery!: () => void;
    const recovered = vi
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(() => new Promise<void>((resolve) => {
        releaseRecovery = resolve;
      }))
      .mockResolvedValue(undefined);
    const { runtime } = setup();
    runtime.subscribe({
      onEvent: () => { throw new UserStreamRecoveryError("invalid message.created payload"); },
      onRecovery: recovered
    });
    await settle();
    const first = FakeSocket.instances[0]!;
    first.open();
    first.disconnect();
    await vi.advanceTimersToNextTimerAsync();
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);
    expect(recovered).toHaveBeenCalledTimes(2);
    releaseRecovery();
    await settle();
    const second = FakeSocket.instances[1]!;
    second.open();

    second.message({ op: "event", event_type: "message.created", event_id: 1, data: { message_id: null } });
    await settle();
    expect(recovered).toHaveBeenCalledTimes(3);
  });

  it("rejects malformed canonical events before cursor advance or subscriber fan-out", async () => {
    sessionStorage.setItem("cursor:user-a", "5");
    const received = vi.fn();
    const recovered = vi.fn();
    const { runtime, errors } = setup();
    runtime.subscribe({ onEvent: received, onRecovery: recovered });
    await settle();
    const socket = FakeSocket.instances[0]!;
    socket.open();

    socket.message({ op: "event", event_type: "message.created", event_id: 7, data: { message_id: null } });
    await settle();

    expect(received).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("cursor:user-a")).toBe("5");
    expect(recovered).toHaveBeenCalledTimes(2);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(UserStreamRecoveryError);
  });

  it("keeps disconnects silent within the 5s grace window when reconnect succeeds quickly", async () => {
    const onConnectionStatus = vi.fn();
    const { runtime } = setup();
    const dispose = runtime.subscribe({ onEvent: vi.fn(), onConnectionStatus });
    await settle();
    FakeSocket.instances[0]!.open();
    onConnectionStatus.mockClear();

    FakeSocket.instances[0]!.disconnect();
    expect(onConnectionStatus).not.toHaveBeenCalled();

    // Reconnect attempt fires at 1s and opens cleanly well within the 5s grace period.
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(FakeSocket.instances).toHaveLength(2);
    FakeSocket.instances[1]!.admit();

    // Advance well past 5s to confirm the grace timer was cleared on stream.ready.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onConnectionStatus.mock.calls.every(([status]) => status === null)).toBe(true);
    dispose();
  });

  it("surfaces reconnecting status at 5s even when beginConnection hangs in ensureSession/sync", async () => {
    const onConnectionStatus = vi.fn();
    let releaseSync!: () => void;
    const sync = vi
      .fn()
      .mockResolvedValueOnce({ maxEventId: 0 })
      .mockImplementationOnce(
        () =>
          new Promise<{ maxEventId: number }>((resolve) => {
            releaseSync = () => resolve({ maxEventId: 1 });
          }),
      );
    const { runtime } = setup({ sync });
    const dispose = runtime.subscribe({ onEvent: vi.fn(), onConnectionStatus });
    await settle();
    FakeSocket.instances[0]!.admit();
    onConnectionStatus.mockClear();

    // Disconnect starts 1s retryTimer + 5s graceTimer.
    FakeSocket.instances[0]!.disconnect();
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    // Now beginConnection() is hung inside sync() with retryTimer === null.
    expect(onConnectionStatus).not.toHaveBeenCalled();

    // 4s later (5s total since disconnect), graceTimer must survive beginConnection() and fire.
    await vi.advanceTimersByTimeAsync(4_000);
    expect(onConnectionStatus).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "reconnecting", retryAt: expect.any(Number) }),
    );

    releaseSync();
    await settle();
    FakeSocket.instances[1]!.open();
    expect(onConnectionStatus).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "reconnecting", retryAt: expect.any(Number) }),
    );
    FakeSocket.instances[1]!.message({ op: "event", event_type: "stream.ready", data: {} });
    expect(onConnectionStatus).toHaveBeenLastCalledWith(null);
    dispose();
  });

  it("retries immediately on retryNow, window online, and foreground visibilitychange, and cleans up listeners", async () => {
    const sync = vi
      .fn()
      .mockResolvedValueOnce({ maxEventId: 0 })
      .mockRejectedValueOnce(new Error("offline-1"))
      .mockRejectedValueOnce(new Error("offline-2"))
      .mockRejectedValueOnce(new Error("offline-3"))
      .mockResolvedValue({ maxEventId: 2 });
    const { runtime } = setup({ sync });
    const dispose = runtime.subscribe({ onEvent: vi.fn() });
    await settle();
    FakeSocket.instances[0]!.open();

    // Disconnect -> 1s backoff -> fails sync (schedules 2s backoff) -> online triggers immediately.
    FakeSocket.instances[0]!.disconnect();
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(sync).toHaveBeenCalledTimes(2);

    // Waiting on 2s timer: window online cuts the wait immediately.
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(sync).toHaveBeenCalledTimes(3);

    // Waiting on next timer: visibilitychange -> visible cuts the wait immediately.
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(sync).toHaveBeenCalledTimes(4);

    // Waiting on next timer: manual retryNow succeeds.
    runtime.retryNow();
    await settle();
    expect(sync).toHaveBeenCalledTimes(5);
    expect(FakeSocket.instances).toHaveLength(2);

    // Dispose unbinds window/document listeners so subsequent online events do nothing.
    dispose();
    const callsAfterDispose = sync.mock.calls.length;
    window.dispatchEvent(new Event("online"));
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(sync).toHaveBeenCalledTimes(callsAfterDispose);
  });

  it("does not allow retryNow or online events to bypass an active server cooldown", async () => {
    const resolveUrl = vi.fn().mockRejectedValueOnce(new UserStreamCooldownError(20)).mockResolvedValue("ws://im.test/s");
    const { runtime } = setup({ resolveUrl });
    const dispose = runtime.subscribe({ onEvent: vi.fn() });
    await settle();
    expect(resolveUrl).toHaveBeenCalledTimes(1);

    runtime.retryNow();
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(resolveUrl).toHaveBeenCalledTimes(1);
    dispose();
  });

  it("probes open socket liveness on foreground return and reconnects if no pong arrives", async () => {
    const { runtime } = setup();
    const dispose = runtime.subscribe({ onEvent: vi.fn() });
    await settle();
    const first = FakeSocket.instances[0]!;
    first.admit();

    // Returning to foreground while open sends a ping; receiving pong keeps the socket alive.
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(first.sent).toContain(JSON.stringify({ op: "ping" }));
    first.message({ op: "pong" });
    await vi.advanceTimersByTimeAsync(FOREGROUND_LIVENESS_TIMEOUT_MS + 100);
    expect(first.closed).toBe(false);
    expect(FakeSocket.instances).toHaveLength(1);

    // If a subsequent wake-up ping gets no response, tear down the half-open socket and reconnect.
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(FOREGROUND_LIVENESS_TIMEOUT_MS);
    expect(first.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(FakeSocket.instances).toHaveLength(2);
    dispose();
  });

  it("backs off exponentially when sockets close immediately after open, and resets backoff after a healthy frame or sustained uptime", async () => {
    const resolveUrl = vi.fn().mockResolvedValue("ws://im.test/stream");
    const { runtime } = setup({ resolveUrl });
    const dispose = runtime.subscribe({ onEvent: vi.fn() });
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);

    // Attempt 0: immediate close after open (e.g., server closes with 1008 after WS upgrade) -> 1s backoff.
    FakeSocket.instances[0]!.open();
    FakeSocket.instances[0]!.onclose?.({ code: 1008 });
    await vi.advanceTimersByTimeAsync(999);
    expect(FakeSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(FakeSocket.instances).toHaveLength(2);

    // Attempt 1: immediate close after open -> 2s backoff (not reset to 1s by onopen).
    FakeSocket.instances[1]!.open();
    FakeSocket.instances[1]!.onclose?.({ code: 1008 });
    await vi.advanceTimersByTimeAsync(1_999);
    expect(FakeSocket.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(FakeSocket.instances).toHaveLength(3);

    // Attempt 2: immediate close after open -> 4s backoff.
    FakeSocket.instances[2]!.open();
    FakeSocket.instances[2]!.onclose?.({ code: 1008 });
    await vi.advanceTimersByTimeAsync(3_999);
    expect(FakeSocket.instances).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(FakeSocket.instances).toHaveLength(4);

    // Receiving a valid server frame marks the connection healthy and resets backoff to 1s.
    FakeSocket.instances[3]!.open();
    FakeSocket.instances[3]!.message({ op: "pong" });
    FakeSocket.instances[3]!.onclose?.({ code: 1006 });
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(FakeSocket.instances).toHaveLength(5);

    // Staying open and admitted for >= HEALTHY_CONNECTION_UPTIME_MS resets backoff to 1s.
    FakeSocket.instances[4]!.open();
    await vi.advanceTimersByTimeAsync(LEGACY_READY_PROBE_MS);
    FakeSocket.instances[4]!.message({ op: "pong" });
    await vi.advanceTimersByTimeAsync(HEALTHY_CONNECTION_UPTIME_MS);
    FakeSocket.instances[4]!.onclose?.({ code: 1006 });
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(FakeSocket.instances).toHaveLength(6);

    dispose();
  });

  it("keeps open sockets and active cooldowns intact on same-user access token refresh, and resets state on account switch", async () => {
    const statuses: Array<string | null> = [];
    const { runtime, updateSession } = setup();
    const dispose = runtime.subscribe({
      onEvent: vi.fn(),
      onConnectionStatus: (status) => statuses.push(status?.kind ?? null),
    });
    await settle();
    const first = FakeSocket.instances[0]!;
    first.open();

    // Same-user access token refresh while socket is OPEN must not tear down or reopen the WS.
    updateSession({ userId: "user-a", accessToken: "token-a-refreshed" });
    await settle();
    expect(first.closed).toBe(false);
    expect(FakeSocket.instances).toHaveLength(1);

    // Server closes with 1013 -> enters 30s cooldown.
    first.onclose?.({ code: 1013 });
    await vi.advanceTimersByTimeAsync(8_000);
    expect(statuses.at(-1)).toBe("cooldown");

    // Another access token refresh for the same user during cooldown must NOT break cooldown early.
    updateSession({ userId: "user-a", accessToken: "token-a-refreshed-2" });
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);

    // Switching to a different account clears the previous user's cooldown status and opens a fresh socket.
    updateSession({ userId: "user-b", accessToken: "token-b" });
    await settle();
    expect(statuses.at(-1)).toBeNull();
    expect(FakeSocket.instances).toHaveLength(2);
    expect(FakeSocket.instances[1]!.url).toContain("token-b");

    dispose();
  });

  it("keeps cooldown steady across raw open + immediate Close(1013), clears on stream.ready without fan-out, and probes legacy servers", async () => {
    const events = vi.fn();
    const statuses: Array<string | null> = [];
    const continuities: Array<string | null> = [];
    const { runtime } = setup();
    const dispose = runtime.subscribe({
      onEvent: events,
      onConnectionStatus: (status) => statuses.push(status?.kind ?? null),
      onReadContinuity: (account) => continuities.push(account),
    });
    await settle();

    // Initial connection rejected immediately after open with Close(1013) -> enters cooldown without ever claiming ready.
    const first = FakeSocket.instances[0]!;
    first.open();
    first.onclose?.({ code: 1013 });
    expect(statuses).toEqual([null, "cooldown"]);
    expect(continuities).toEqual([null]);

    // After 30s cooldown, reconnect opens raw socket and is kicked again with Close(1013) -> banner NEVER flashes null.
    await vi.advanceTimersByTimeAsync(30_000);
    await settle();
    const second = FakeSocket.instances[1]!;
    second.open();
    second.onclose?.({ code: 1013 });
    expect(statuses).toEqual([null, "cooldown", "cooldown"]);
    expect(continuities).toEqual([null]);

    // Next attempt receives `stream.ready` -> clears cooldown cleanly, establishes read continuity, and does not fan out stream.ready.
    await vi.advanceTimersByTimeAsync(30_000);
    await settle();
    const third = FakeSocket.instances[2]!;
    third.open();
    expect(statuses.at(-1)).toBe("cooldown");
    third.message({ op: "event", event_type: "stream.ready", data: {} });
    expect(statuses.at(-1)).toBeNull();
    expect(continuities.at(-1)).toBe("user-a");
    expect(events).not.toHaveBeenCalled();

    // Disconnect and reconnect against a legacy server (no stream.ready): after LEGACY_READY_PROBE_MS, client probes with ping and confirms on pong.
    third.onclose?.({ code: 1013 });
    expect(statuses.at(-1)).toBe("cooldown");
    await vi.advanceTimersByTimeAsync(30_000);
    await settle();
    const fourth = FakeSocket.instances[3]!;
    fourth.open();
    expect(fourth.sent).toEqual([JSON.stringify({ op: "resume", after_event_id: 0 })]);
    expect(statuses.at(-1)).toBe("cooldown");
    await vi.advanceTimersByTimeAsync(LEGACY_READY_PROBE_MS);
    expect(fourth.sent).toContain(JSON.stringify({ op: "ping" }));
    fourth.message({ op: "pong" });
    expect(statuses.at(-1)).toBeNull();
    expect(continuities.at(-1)).toBe("user-a");

    dispose();
  });

  it("self-heals a stalled unadmitted socket via ready-probe liveness timeout and allows manual retryNow escape", async () => {
    const statuses: Array<string | null> = [];
    const { runtime } = setup();
    const dispose = runtime.subscribe({
      onEvent: vi.fn(),
      onConnectionStatus: (status) => statuses.push(status?.kind ?? null),
    });
    await settle();

    // 1. Socket opens but stalls before sending stream.ready or pong: 1.5s ready probe arms 5s liveness timeout -> closes & reconnects.
    const stalled = FakeSocket.instances[0]!;
    stalled.open();
    await vi.advanceTimersByTimeAsync(LEGACY_READY_PROBE_MS);
    expect(stalled.sent).toContain(JSON.stringify({ op: "ping" }));
    await vi.advanceTimersByTimeAsync(FOREGROUND_LIVENESS_TIMEOUT_MS);
    expect(stalled.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(FakeSocket.instances).toHaveLength(2);

    // 2. While reconnecting banner is visible (after 5s grace), a second stalled post-open socket can be escaped via retryNow().
    const secondStalled = FakeSocket.instances[1]!;
    secondStalled.open();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(statuses.at(-1)).toBe("reconnecting");
    // Open a fresh stalled socket on attempt 3 and escape immediately with manual retryNow().
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    const thirdStalled = FakeSocket.instances.at(-1)!;
    thirdStalled.open();
    const countBeforeRetry = FakeSocket.instances.length;
    runtime.retryNow();
    await settle();
    expect(thirdStalled.closed).toBe(true);
    expect(FakeSocket.instances.length).toBe(countBeforeRetry + 1);
    FakeSocket.instances.at(-1)!.admit();
    expect(statuses.at(-1)).toBeNull();

    dispose();
  });

  it("pauses silently without reconnecting when hidden on Close(4009) and resumes cleanly on foreground", async () => {
    let hidden = true;
    const onConnectionStatus = vi.fn();
    const { runtime, updateSession } = setup({ isDocumentHidden: () => hidden });
    const dispose = runtime.subscribe({ onEvent: vi.fn(), onConnectionStatus });
    await settle();

    const first = FakeSocket.instances[0]!;
    first.admit();
    first.onclose?.({ code: 4009 });

    expect(onConnectionStatus).toHaveBeenLastCalledWith({ kind: "replaced", retryAt: null });
    // Even after 5 minutes in background + token refresh, hidden tab never reconnects or ping-pongs.
    await vi.advanceTimersByTimeAsync(300_000);
    updateSession({ userId: "user-a", accessToken: "token-refreshed" });
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);

    // Bringing the tab back to foreground reclaims a live slot immediately.
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(FakeSocket.instances).toHaveLength(2);
    FakeSocket.instances[1]!.admit();
    expect(onConnectionStatus).toHaveBeenLastCalledWith(null);

    dispose();
  });

  it("applies calm backoff on Close(4009) while visible, allows manual retry, and stays dormant if hidden before timer fires", async () => {
    let hidden = false;
    const onConnectionStatus = vi.fn();
    const { runtime } = setup({ isDocumentHidden: () => hidden });
    const dispose = runtime.subscribe({ onEvent: vi.fn(), onConnectionStatus });
    await settle();

    const first = FakeSocket.instances[0]!;
    first.admit();
    const evictedAt = Date.now();
    first.onclose?.({ code: 4009 });
    expect(onConnectionStatus).toHaveBeenLastCalledWith({
      kind: "replaced",
      retryAt: evictedAt + REPLACED_VISIBLE_BACKOFF_MS,
    });

    // Does not reconnect in a tight loop before the calm backoff elapses.
    await vi.advanceTimersByTimeAsync(REPLACED_VISIBLE_BACKOFF_MS - 1);
    expect(FakeSocket.instances).toHaveLength(1);

    // If user switches away before calm timer fires, tab transitions to dormant instead of reconnecting in background.
    hidden = true;
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);
    expect(onConnectionStatus).toHaveBeenLastCalledWith({ kind: "replaced", retryAt: null });

    // Manual retryNow() from replaced state reconnects immediately.
    hidden = false;
    runtime.retryNow();
    await settle();
    expect(FakeSocket.instances).toHaveLength(2);
    FakeSocket.instances[1]!.admit();
    expect(onConnectionStatus).toHaveBeenLastCalledWith(null);

    dispose();
  });

  it("times out stalled CONNECTING handshakes and allows retryNow, online, and visibilitychange to abort them", async () => {
    const { runtime, errors } = setup();
    const dispose = runtime.subscribe({ onEvent: vi.fn() });
    await settle();

    // 1. Stalled CONNECTING socket closes automatically after HANDSHAKE_TIMEOUT_MS and schedules reconnect.
    const first = FakeSocket.instances[0]!;
    expect(first.readyState).toBe(FakeSocket.CONNECTING);
    await vi.advanceTimersByTimeAsync(HANDSHAKE_TIMEOUT_MS - 1);
    expect(first.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(first.closed).toBe(true);
    // Spurious browser error event fired on an intentionally aborted socket must be ignored.
    first.onerror?.();
    expect(errors).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(FakeSocket.instances).toHaveLength(2);

    // 2. Manual retryNow() aborts a stalled CONNECTING socket immediately without waiting for handshake timeout.
    const second = FakeSocket.instances[1]!;
    expect(second.readyState).toBe(FakeSocket.CONNECTING);
    runtime.retryNow();
    await settle();
    expect(second.closed).toBe(true);
    expect(FakeSocket.instances).toHaveLength(3);

    // 3. `online` and foreground `visibilitychange` also abort a stalled CONNECTING socket immediately.
    const third = FakeSocket.instances[2]!;
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(third.closed).toBe(true);
    expect(FakeSocket.instances).toHaveLength(4);

    const fourth = FakeSocket.instances[3]!;
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(fourth.closed).toBe(true);
    expect(FakeSocket.instances).toHaveLength(5);

    dispose();
  });

  it("closes half-open admitted sockets when periodic 25s ping gets no pong", async () => {
    const { runtime } = setup();
    const dispose = runtime.subscribe({ onEvent: vi.fn() });
    await settle();

    const first = FakeSocket.instances[0]!;
    first.admit();

    // First 25s ping answered with pong keeps socket alive.
    await vi.advanceTimersByTimeAsync(25_000);
    expect(first.sent.filter((m) => m === JSON.stringify({ op: "ping" }))).toHaveLength(1);
    first.message({ op: "pong" });
    await vi.advanceTimersByTimeAsync(PERIODIC_LIVENESS_TIMEOUT_MS + 100);
    expect(first.closed).toBe(false);

    // Next 25s ping goes unanswered -> tolerates brief 5s jitter and closes only after PERIODIC_LIVENESS_TIMEOUT_MS.
    await vi.advanceTimersByTimeAsync(25_000 - (PERIODIC_LIVENESS_TIMEOUT_MS + 100));
    expect(first.sent.filter((m) => m === JSON.stringify({ op: "ping" }))).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(FOREGROUND_LIVENESS_TIMEOUT_MS);
    expect(first.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(PERIODIC_LIVENESS_TIMEOUT_MS - FOREGROUND_LIVENESS_TIMEOUT_MS);
    expect(first.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(FakeSocket.instances).toHaveLength(2);

    dispose();
  });
});
