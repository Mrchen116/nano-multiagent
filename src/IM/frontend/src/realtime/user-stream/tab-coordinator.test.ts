import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createUserStreamRuntime,
  REPLACED_VISIBLE_BACKOFF_MS,
  type TabLockManager,
  type UserStreamEvent,
} from "./user-stream-runtime";
import {
  createCoordinatedTestTab,
  FakeSocket,
  InMemoryBroadcastBus,
  InMemoryLockManager,
  settleTabRuntime as settle,
} from "./tab-coordinator-test-helpers";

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

  const createTab = (
    bus: InMemoryBroadcastBus,
    locks: TabLockManager,
    options?: Parameters<typeof createCoordinatedTestTab>[3],
  ) => createCoordinatedTestTab(bus, locks, disposers, options);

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
    expect(FakeSocket.instances).toHaveLength(1);
    expect(tab2.admissions.at(-1)).toBe("user-a");
    expect(tab2.continuities.at(-1)).toBe("user-a");
    expect(tab2.statuses.at(-1)).toBeNull();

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

    ws1.onclose?.({ code: 1013 });
    expect(tab1.statuses.at(-1)?.kind).toBe("cooldown");
    expect(tab2.statuses.at(-1)?.kind).toBe("cooldown");
    expect(tab2.admissions.at(-1)).toBeNull();
    expect(tab2.continuities.at(-1)).toBeNull();
    tab2.runtime.retryNow();
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(30_000);
    await settle();
    expect(FakeSocket.instances).toHaveLength(2);
    const ws2 = FakeSocket.instances[1]!;
    ws2.admit();
    expect(tab2.admissions.at(-1)).toBe("user-a");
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

    tab1.dispose();
    await settle();
    expect(ws1.closed).toBe(true);
    expect(FakeSocket.instances).toHaveLength(2);
    const ws2 = FakeSocket.instances[1]!;
    ws2.admit();
    expect(ws2.sent).toContain(JSON.stringify({ op: "resume", after_event_id: 77 }));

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

    session.accessToken = "tok-2";
    for (const listener of sessionListeners) listener();
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);

    resolveLockProbe();
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);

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

    ws1.onclose?.({ code: 4009 });
    expect(leader.statuses.at(-1)).toEqual({ kind: "replaced", retryAt: null });
    expect(follower.statuses.at(-1)).toEqual({ kind: "replaced", retryAt: null });

    leader.dispose();
    await settle();
    expect(FakeSocket.instances).toHaveLength(1);
    expect(follower.statuses.at(-1)).toEqual({ kind: "replaced", retryAt: null });

    followerHidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(FakeSocket.instances).toHaveLength(2);
    FakeSocket.instances[1]!.admit();
    expect(follower.statuses.at(-1)).toBeNull();
  });
});
