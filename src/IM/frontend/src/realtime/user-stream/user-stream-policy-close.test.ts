// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_POLICY_CLOSE_COOLDOWN_MS,
  POLICY_CLOSE_COOLDOWN_BASE_MS,
  POLICY_CLOSE_COOLDOWN_THRESHOLD,
  createUserStreamRuntime,
  type UserStreamConnectionStatus,
  type UserStreamSocket,
} from "./user-stream-runtime";

class PolicyFakeSocket implements UserStreamSocket {
  static instances: PolicyFakeSocket[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event?: { code: number; reason?: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;

  constructor(readonly url: string) {
    PolicyFakeSocket.instances.push(this);
  }

  send(): void {}

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  admit(): void {
    this.open();
    this.onmessage?.({ data: JSON.stringify({ op: "event", event_type: "stream.ready", data: {} }) });
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
}

function setup() {
  const errors: unknown[] = [];
  const statuses: UserStreamConnectionStatus[] = [];
  let session = { userId: "user-a", accessToken: "token-a" };
  const listeners = new Set<() => void>();
  const runtime = createUserStreamRuntime({
    getSession: () => session,
    subscribeSession: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ensureSession: vi.fn().mockImplementation(async () => ({
      status: "ready",
      userId: session.userId,
      accessToken: session.accessToken,
    })),
    createSocket: (url) => new PolicyFakeSocket(url),
    readCursor: () => 0,
    writeCursor: () => undefined,
    sync: vi.fn().mockResolvedValue({ maxEventId: 0 }),
    reportError: (error) => errors.push(error),
    resolveUrl: vi.fn().mockResolvedValue("ws://im.test/im/ws/user?ticket=t"),
  });
  const dispose = runtime.subscribe({
    onEvent: vi.fn(),
    onConnectionStatus: (status) => statuses.push(status),
  });
  return {
    runtime,
    errors,
    statuses,
    dispose,
    switchAccount(userId: string, accessToken: string) {
      session = { userId, accessToken };
      for (const listener of listeners) listener();
    },
  };
}

describe("user-stream Close(1008) policy rejection backoff and diagnostics", () => {
  const originalVisibility = Object.getOwnPropertyDescriptor(document, "visibilityState");

  beforeEach(() => {
    vi.useFakeTimers();
    PolicyFakeSocket.instances = [];
  });

  afterEach(() => {
    if (originalVisibility) Object.defineProperty(document, "visibilityState", originalVisibility);
    else delete (document as { visibilityState?: DocumentVisibilityState }).visibilityState;
    vi.useRealTimers();
  });

  it.each([1001, 1003, 1009, 4999, undefined])("keeps ordinary retry for close %s", async (code) => {
    const { errors, statuses, dispose } = setup();
    await settle();
    PolicyFakeSocket.instances[0]!.open();
    PolicyFakeSocket.instances[0]!.onclose?.(code === undefined ? undefined : { code });
    expect(errors).toEqual([]);
    expect(statuses.filter(Boolean)).toEqual([]);
    await vi.advanceTimersByTimeAsync(999);
    expect(PolicyFakeSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(PolicyFakeSocket.instances).toHaveLength(2);
    dispose();
  });

  it("reports diagnostic errors, escalates repeated Close(1008) into cooldown, and blocks manual retry storms", async () => {
    const { runtime, errors, statuses, dispose } = setup();
    await settle();
    expect(PolicyFakeSocket.instances).toHaveLength(1);

    const retryDelays = [1_000, 2_000, 4_000];
    for (let i = 0; i < POLICY_CLOSE_COOLDOWN_THRESHOLD - 1; i += 1) {
      const sock = PolicyFakeSocket.instances[i]!;
      sock.open();
      sock.onclose?.({ code: 1008, reason: "origin rejected" });
      expect(String(errors.at(-1))).toContain("1008");
      expect(String(errors.at(-1))).toContain("origin rejected");
      expect(String(errors.at(-1))).toContain(`attempt ${i + 1}`);
      await vi.advanceTimersByTimeAsync(retryDelays[i]! - 1);
      expect(PolicyFakeSocket.instances).toHaveLength(i + 1);
      await vi.advanceTimersByTimeAsync(1);
      await settle();
      expect(PolicyFakeSocket.instances).toHaveLength(i + 2);
    }

    // 4th consecutive Close(1008) enters exponential cooldown (30s -> 60s).
    const fourth = PolicyFakeSocket.instances[3]!;
    fourth.open();
    fourth.onclose?.({ code: 1008 });
    expect(statuses.at(-1)?.kind).toBe("cooldown");
    expect(statuses.at(-1)).toMatchObject({policyRejected:true});
    expect(String(errors.at(-1))).toContain("attempt 4");

    // Manual retryNow / online / visibilitychange cannot bypass policy cooldown.
    runtime.retryNow();
    window.dispatchEvent(new Event("online"));
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(PolicyFakeSocket.instances).toHaveLength(4);

    await vi.advanceTimersByTimeAsync(POLICY_CLOSE_COOLDOWN_BASE_MS - 1);
    expect(PolicyFakeSocket.instances).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(PolicyFakeSocket.instances).toHaveLength(5);

    // 5th consecutive Close(1008) doubles cooldown to 60s.
    const fifth = PolicyFakeSocket.instances[4]!;
    fifth.open();
    const fifthClosedAt = Date.now();
    fifth.onclose?.({ code: 1008 });
    const nextCooldown = statuses.at(-1);
    expect(nextCooldown).toEqual({
      kind: "cooldown",
      policyRejected: true,
      retryAt: fifthClosedAt + Math.min(MAX_POLICY_CLOSE_COOLDOWN_MS, POLICY_CLOSE_COOLDOWN_BASE_MS * 2),
    });
    await vi.advanceTimersByTimeAsync(59_999);
    expect(PolicyFakeSocket.instances).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(PolicyFakeSocket.instances).toHaveLength(6);

    // Recovery via stream.ready resets the policy-close counter back to normal backoff.
    PolicyFakeSocket.instances[5]!.admit();
    PolicyFakeSocket.instances[5]!.onclose?.({ code: 1008 });
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(PolicyFakeSocket.instances).toHaveLength(7);

    dispose();
  });

  it("resets policy-close cooldown state on account switch", async () => {
    const { switchAccount, dispose } = setup();
    await settle();

    for (let i = 0; i < POLICY_CLOSE_COOLDOWN_THRESHOLD; i += 1) {
      const sock = PolicyFakeSocket.instances[i]!;
      sock.open();
      sock.onclose?.({ code: 1008 });
      if (i < POLICY_CLOSE_COOLDOWN_THRESHOLD - 1) {
        await vi.advanceTimersByTimeAsync(1_000 * 2 ** i);
        await settle();
      }
    }
    expect(PolicyFakeSocket.instances).toHaveLength(POLICY_CLOSE_COOLDOWN_THRESHOLD);

    switchAccount("user-b", "token-b");
    await settle();
    expect(PolicyFakeSocket.instances).toHaveLength(POLICY_CLOSE_COOLDOWN_THRESHOLD + 1);
    PolicyFakeSocket.instances.at(-1)!.open();
    PolicyFakeSocket.instances.at(-1)!.onclose?.({ code: 1008 });
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(PolicyFakeSocket.instances).toHaveLength(POLICY_CLOSE_COOLDOWN_THRESHOLD + 2);

    dispose();
  });
});
