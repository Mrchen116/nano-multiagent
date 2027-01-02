import { vi } from "vitest";

import {
  createUserStreamRuntime,
  type TabChannel,
  type TabCoordinationProvider,
  type TabLockManager,
  type UserStreamConnectionStatus,
  type UserStreamEvent,
  type UserStreamRuntimeDependencies,
} from "./user-stream-runtime";

export class FakeSocket {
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

export class InMemoryBroadcastBus {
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

export class InMemoryLockManager implements TabLockManager {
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

export async function settleTabRuntime(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
  await Promise.resolve();
  await Promise.resolve();
}

export function createCoordinatedTestTab(
  bus: InMemoryBroadcastBus,
  locks: TabLockManager,
  disposers: Array<() => void>,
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
  const admissions: Array<string | null> = [];
  const continuities: Array<string | null> = [];
  const dispose = runtime.subscribe({
    onEvent: (ev) => events.push(ev),
    onConnectionStatus: (st) => statuses.push(st),
    onAdmission: (acc) => admissions.push(acc),
    onReadContinuity: (acc) => continuities.push(acc),
  });
  disposers.push(dispose);
  return { runtime, events, statuses, admissions, continuities, cursors, sync, dispose };
}
