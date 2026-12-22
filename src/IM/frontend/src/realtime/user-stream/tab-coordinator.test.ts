import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createUserStreamRuntime,
  REPLACED_VISIBLE_BACKOFF_MS,
  type TabChannel,
  type TabCoordinationProvider,
  type TabLockManager,
  type UserStreamConnectionStatus,
  type UserStreamEvent,
  type UserStreamRuntimeDependencies,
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

  admit(): void {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
    this.message({ op: "event", event_type: "stream.ready", data: {} });
  }

  message(value: unknown): void {
    this.onmessage?.({ data: JSON.stringify(value) });
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  send(value: string): void {
    this.sent.push(value);
  }
}

class InMemoryBroadcastBus {
  private readonly channels = new Map<string, Set<FakeBroadcastChannel>>();

  open(name: string): FakeBroadcastChannel {
    let group = this.channels.get(name);
    if (!group) {
      group = new Set();
      this.channels.set(name, group);
    }
    const ch = new FakeBroadcastChannel(name, this);
    group.add(ch);
    return ch;
  }

  broadcast(name: string, sender: FakeBroadcastChannel, message: unknown): void {
    const group = this.channels.get(name);
    if (!group) return;
    const cloned = structuredClone(message);
    for (const peer of [...group]) {
      if (peer === sender || peer.isClosed) continue;
      peer.onmessage?.({ data: structuredClone(cloned) });
    }
  }

  close(name: string, channel: FakeBroadcastChannel): void {
    this.channels.get(name)?.delete(channel);
  }
}

class FakeBroadcastChannel implements TabChannel {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  isClosed = false;

  constructor(
    private readonly name: string,
    private readonly bus: InMemoryBroadcastBus,
  ) {}

  postMessage(message: unknown): void {
    if (this.isClosed) return;
    this.bus.broadcast(this.name, this, message);
  }

  close(): void {
    this.isClosed = true;
    this.bus.close(this.name, this);
  }
}

interface QueuedLockRequest {
  grant: () => void;
  reject: (err: unknown) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

class InMemoryLockManager implements TabLockManager {
  private readonly held = new Set<string>();
  private readonly queues = new Map<string, QueuedLockRequest[]>();

  request<T>(
    name: string,
    options: { ifAvailable?: boolean; signal?: AbortSignal },
    callback: (lock: unknown | null) => Promise<T> | T,
  ): Promise<T> {
    if (options.signal?.aborted) {
      return Promise.reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
    }
    if (!this.held.has(name)) {
      return this.acquireAndRun(name, callback);
    }
    if (options.ifAvailable) {
      return Promise.resolve(callback(null));
    }
    return new Promise<T>((resolve, reject) => {
      const queue = this.queues.get(name) ?? [];
      const entry: QueuedLockRequest = {
        grant: () => {
          if (entry.onAbort && entry.signal) {
            entry.signal.removeEventListener("abort", entry.onAbort);
          }
          void this.acquireAndRun(name, callback).then(resolve, reject);
        },
        reject,
        signal: options.signal,
      };
      if (options.signal) {
        entry.onAbort = () => {
          const list = this.queues.get(name);
          if (list) {
            const idx = list.indexOf(entry);
            if (idx >= 0) list.splice(idx, 1);
          }
          reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
        };
        options.signal.addEventListener("abort", entry.onAbort, { once: true });
      }
      queue.push(entry);
      this.queues.set(name, queue);
    });
  }

  private async acquireAndRun<T>(
    name: string,
    callback: (lock: unknown | null) => Promise<T> | T,
  ): Promise<T> {
    this.held.add(name);
    try {
      return await callback({ name });
    } finally {
      this.held.delete(name);
      const next = this.queues.get(name)?.shift();
      if (next) {
        queueMicrotask(() => next.grant());
      }
    }
  }
}

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
  await Promise.resolve();
  await Promise.resolve();
}

describe("multi-tab shared user stream coordination", () => {
  const disposers: Array<() => void> = [];

  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.instances = [];
  });

  afterEach(() => {
    while (disposers.length > 0) disposers.pop()?.();
    vi.useRealTimers();
  });

  function createTab(
    bus: InMemoryBroadcastBus,
    locks: TabLockManager,
    options: {
      userId?: string;
      workspaceScope?: string;
      hidden?: () => boolean;
      onMessageReceived?: (payload: Record<string, unknown>) => void;
    } = {},
  ) {
    const userId = options.userId ?? "user-a";
    const workspaceScope = options.workspaceScope ?? "ws-default";
    const cursors = new Map<string, number>();
    const sync = vi.fn(async () => ({ maxEventId: 0 }));
    const provider: TabCoordinationProvider = {
      getScopeKey: (uid) => `${workspaceScope}:${uid}`,
      createChannel: (name) => bus.open(name),
      locks,
    };
    const deps: UserStreamRuntimeDependencies = {
      getSession: () => ({ userId, accessToken: `tok-${userId}` }),
      subscribeSession: () => () => undefined,
      ensureSession: async () => ({ status: "ready", userId, accessToken: `tok-${userId}` }),
      createSocket: (url) => new FakeSocket(url),
      readCursor: (uid) => cursors.get(uid) ?? 0,
      writeCursor: (uid, value) => { cursors.set(uid, value); },
      onMessageReceived: options.onMessageReceived,
      sync,
      reportError: vi.fn(),
      resolveUrl: (token) => `ws://im.test/im/ws/user?token=${token}`,
      tabCoordination: provider,
      isDocumentHidden: options.hidden ?? (() => false),
    };
    const runtime = createUserStreamRuntime(deps);
    const events: UserStreamEvent[] = [];
    const statuses: UserStreamConnectionStatus[] = [];
    const continuities: Array<string | null> = [];
    const dispose = runtime.subscribe({
      onEvent: (ev) => events.push(ev),
      onConnectionStatus: (st) => statuses.push(st),
      onReadContinuity: (acc) => continuities.push(acc),
    });
    disposers.push(dispose);
    return { runtime, events, statuses, continuities, cursors, sync, dispose };
  }

  it("shares 1 WebSocket across tabs, broadcasts events and status, and handles follower retryNow", async () => {
    const bus = new InMemoryBroadcastBus();
    const locks = new InMemoryLockManager();
    const leaderReceipt = vi.fn();
    const followerReceipt = vi.fn();

    const tab1 = createTab(bus, locks, { onMessageReceived: leaderReceipt });
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);
    const ws1 = FakeSocket.instances[0]!;
    ws1.admit();

    const tab2 = createTab(bus, locks, { onMessageReceived: followerReceipt });
    await settle();
    // Tab 2 reuses Tab 1's single WebSocket and mirrors live read continuity.
    expect(FakeSocket.instances).toHaveLength(1);
    expect(tab2.continuities.at(-1)).toBe("user-a");
    expect(tab2.statuses.at(-1)).toBeNull();

    // Server event delivered once on WS fans out to both tabs; delivery receipt runs only on leader.
    ws1.message({
      op: "event",
      event_type: "message.created",
      event_id: 42,
      data: {
        message_id: "m1",
        conversation_id: "c1",
        sender_user_id: "user-b",
        sender_type: "user",
        content: "hello",
        tool_calls: [],
        token_usage: null,
        delivery_status: "sent",
        created_at: "2026-12-22T00:00:00.000Z",
      },
    });
    expect(tab1.events).toHaveLength(1);
    expect(tab2.events).toHaveLength(1);
    expect(tab2.events[0]!.eventId).toBe(42);
    expect(tab2.cursors.get("user-a")).toBe(42);
    expect(leaderReceipt).toHaveBeenCalledTimes(1);
    expect(followerReceipt).toHaveBeenCalledTimes(0);

    // Server closes with 1013 -> both tabs see cooldown status; follower retryNow does not bypass cooldown.
    ws1.onclose?.({ code: 1013 });
    expect(tab1.statuses.at(-1)?.kind).toBe("cooldown");
    expect(tab2.statuses.at(-1)?.kind).toBe("cooldown");
    expect(tab2.continuities.at(-1)).toBeNull();
    tab2.runtime.retryNow();
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);

    // After cooldown expires and reconnects cleanly, then experiences Close(4009), follower retryNow wakes leader.
    await vi.advanceTimersByTimeAsync(30_000);
    await settle();
    expect(FakeSocket.instances).toHaveLength(2);
    const ws2 = FakeSocket.instances[1]!;
    ws2.admit();
    expect(tab2.statuses.at(-1)).toBeNull();

    ws2.onclose?.({ code: 4009 });
    expect(tab1.statuses.at(-1)?.kind).toBe("replaced");
    expect(tab2.statuses.at(-1)?.kind).toBe("replaced");
    tab2.runtime.retryNow();
    await settle();
    expect(FakeSocket.instances).toHaveLength(3);
    FakeSocket.instances[2]!.admit();
    expect(tab1.statuses.at(-1)).toBeNull();
    expect(tab2.statuses.at(-1)).toBeNull();
  });

  it("promotes a follower seamlessly on leader close and resumes from lastEventId", async () => {
    const bus = new InMemoryBroadcastBus();
    const locks = new InMemoryLockManager();

    const tab1 = createTab(bus, locks);
    await settle();
    const ws1 = FakeSocket.instances[0]!;
    ws1.admit();

    const tab2 = createTab(bus, locks);
    const tab3 = createTab(bus, locks);
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);

    ws1.message({
      op: "event",
      event_type: "future.persisted",
      event_id: 77,
      data: { payload: "before-failover" },
    });
    expect(tab2.cursors.get("user-a")).toBe(77);
    expect(tab3.cursors.get("user-a")).toBe(77);

    // Leader closes -> lock releases immediately -> Tab 2 promotes and resumes from cursor 77.
    tab1.dispose();
    await settle();
    expect(ws1.closed).toBe(true);
    expect(FakeSocket.instances).toHaveLength(2);
    const ws2 = FakeSocket.instances[1]!;
    ws2.admit();
    expect(ws2.sent).toContain(JSON.stringify({ op: "resume", after_event_id: 77 }));

    // New events on Tab 2's socket fan out to remaining follower Tab 3.
    ws2.message({
      op: "event",
      event_type: "future.persisted",
      event_id: 78,
      data: { payload: "after-failover" },
    });
    expect(tab2.events.map((e) => e.eventId)).toEqual([77, 78]);
    expect(tab3.events.map((e) => e.eventId)).toEqual([77, 78]);
  });

  it("isolates different users and workspace scopes without cross-talk and falls back if locks fail", async () => {
    const bus = new InMemoryBroadcastBus();
    const locks = new InMemoryLockManager();

    const aliceWorkspace1 = createTab(bus, locks, { userId: "alice", workspaceScope: "solo://local" });
    const aliceWorkspace2 = createTab(bus, locks, { userId: "alice", workspaceScope: "https://team.example" });
    const bobWorkspace1 = createTab(bus, locks, { userId: "bob", workspaceScope: "solo://local" });
    await settle();

    // Each distinct (workspaceScope, userId) pair has its own dedicated socket and channel.
    expect(FakeSocket.instances).toHaveLength(3);
    FakeSocket.instances[0]!.admit();
    FakeSocket.instances[1]!.admit();
    FakeSocket.instances[2]!.admit();

    FakeSocket.instances[0]!.message({
      op: "event",
      event_type: "future.persisted",
      event_id: 10,
      data: { scope: "alice-ws1" },
    });
    expect(aliceWorkspace1.events).toHaveLength(1);
    expect(aliceWorkspace2.events).toHaveLength(0);
    expect(bobWorkspace1.events).toHaveLength(0);

    // Runtime fallback when navigator.locks rejects unexpectedly (e.g. restricted iframe).
    const brokenLocks: TabLockManager = {
      request: () => Promise.reject(new DOMException("SecurityError", "SecurityError")),
    };
    const fallbackTab = createTab(bus, brokenLocks, { userId: "carol", workspaceScope: "ws-fallback" });
    await settle();
    expect(FakeSocket.instances).toHaveLength(4);
    FakeSocket.instances[3]!.admit();
    expect(fallbackTab.continuities.at(-1)).toBe("carol");
  });

  it("reconnects after calm 20s backoff when leader is hidden but a follower is visible on Close(4009)", async () => {
    const bus = new InMemoryBroadcastBus();
    const locks = new InMemoryLockManager();

    const hiddenLeader = createTab(bus, locks, { hidden: () => true });
    await settle();
    const ws1 = FakeSocket.instances[0]!;
    ws1.admit();

    const visibleFollower = createTab(bus, locks, { hidden: () => false });
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);

    // Server evicts hidden leader with Close(4009); visible follower requests calm backoff and leader reconnects at 20s.
    ws1.onclose?.({ code: 4009 });
    expect(hiddenLeader.statuses.at(-1)?.kind).toBe("replaced");
    expect(hiddenLeader.statuses.at(-1)?.retryAt).not.toBeNull();
    expect(visibleFollower.statuses.at(-1)?.kind).toBe("replaced");

    await vi.advanceTimersByTimeAsync(REPLACED_VISIBLE_BACKOFF_MS - 1);
    expect(FakeSocket.instances).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(FakeSocket.instances).toHaveLength(2);
    FakeSocket.instances[1]!.admit();
    expect(hiddenLeader.statuses.at(-1)).toBeNull();
    expect(visibleFollower.statuses.at(-1)).toBeNull();
  });

  it("does not spawn a duplicate socket on token refresh during async election or wedge follower during ensureSession", async () => {
    const bus = new InMemoryBroadcastBus();
    const realLocks = new InMemoryLockManager();

    const leader = createTab(bus, realLocks);
    await settle();
    const ws1 = FakeSocket.instances[0]!;
    ws1.admit();

    // Deferred lock manager + deferred ensureSession to reproduce both async races deterministically.
    let resolveLockProbe!: () => void;
    const delayedLocks: TabLockManager = {
      request: async (name, options, callback) => {
        if (options.ifAvailable) {
          await new Promise<void>((resolve) => { resolveLockProbe = resolve; });
        }
        return realLocks.request(name, options, callback);
      },
    };
    let resolveEnsure!: (value: { status: "ready"; userId: string; accessToken: string }) => void;
    const session = { userId: "user-a", accessToken: "tok-1" };
    const sessionListeners = new Set<() => void>();
    const cursors = new Map<string, number>();
    const followerEvents: UserStreamEvent[] = [];
    const followerContinuities: Array<string | null> = [];
    const followerRuntime = createUserStreamRuntime({
      getSession: () => ({ ...session }),
      subscribeSession: (listener) => {
        sessionListeners.add(listener);
        return () => sessionListeners.delete(listener);
      },
      ensureSession: () => new Promise((resolve) => { resolveEnsure = resolve; }),
      createSocket: (url) => new FakeSocket(url),
      readCursor: (uid) => cursors.get(uid) ?? 0,
      writeCursor: (uid, value) => { cursors.set(uid, value); },
      sync: async () => ({ maxEventId: 0 }),
      reportError: vi.fn(),
      resolveUrl: (token) => `ws://im.test/im/ws/user?token=${token}`,
      tabCoordination: {
        getScopeKey: (uid) => `ws-default:${uid}`,
        createChannel: (name) => bus.open(name),
        locks: delayedLocks,
      },
      isDocumentHidden: () => false,
    });
    const disposeFollower = followerRuntime.subscribe({
      onEvent: (ev) => followerEvents.push(ev),
      onReadContinuity: (acc) => followerContinuities.push(acc),
    });
    disposers.push(disposeFollower);

    // 1. Token refresh arrives while follower is still electing -> must NOT call beginConnection() or open a 2nd socket.
    session.accessToken = "tok-2";
    for (const listener of sessionListeners) listener();
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);

    // Release election -> enters startFollowerSession() awaiting ensureSession().
    resolveLockProbe();
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);

    // 2. Token rotates again while ensureSession() is in flight -> follower must NOT wedge unsynced.
    session.accessToken = "tok-3";
    for (const listener of sessionListeners) listener();
    resolveEnsure({ status: "ready", userId: "user-a", accessToken: "tok-2" });
    await settle();

    expect(FakeSocket.instances).toHaveLength(1);
    expect(followerContinuities.at(-1)).toBe("user-a");
    ws1.message({
      op: "event",
      event_type: "future.persisted",
      event_id: 99,
      data: { ok: true },
    });
    expect(followerEvents).toHaveLength(1);
    expect(followerEvents[0]!.eventId).toBe(99);
    expect(leader.events).toHaveLength(1);
  });

  it("keeps a promoted hidden follower paused after Close(4009) until foregrounded", async () => {
    const bus = new InMemoryBroadcastBus();
    const locks = new InMemoryLockManager();
    let followerHidden = true;

    const leader = createTab(bus, locks, { hidden: () => true });
    await settle();
    const ws1 = FakeSocket.instances[0]!;
    ws1.admit();

    const follower = createTab(bus, locks, { hidden: () => followerHidden });
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);

    // Both tabs are hidden and receive Close(4009) -> paused dormant.
    ws1.onclose?.({ code: 4009 });
    expect(leader.statuses.at(-1)).toEqual({ kind: "replaced", retryAt: null });
    expect(follower.statuses.at(-1)).toEqual({ kind: "replaced", retryAt: null });

    // Leader closes -> hidden follower promotes to leader but stays dormant without opening a background WS!
    leader.dispose();
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);
    expect(follower.statuses.at(-1)).toEqual({ kind: "replaced", retryAt: null });

    // Once user foregrounds the promoted tab, it smoothly reclaims a live socket.
    followerHidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(FakeSocket.instances).toHaveLength(2);
    FakeSocket.instances[1]!.admit();
    expect(follower.statuses.at(-1)).toBeNull();
  });
});
