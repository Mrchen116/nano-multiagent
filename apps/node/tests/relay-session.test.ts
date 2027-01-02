import { afterEach, expect, it, vi } from 'vitest';
import { RelayDeliveryError, type ChannelKey, type RegistrationAck, type WebRelayOptions } from '@nano/channels';
import { createRelaySession } from '../src/relay-session.js';
import { createRelayInbound } from '../src/relay-inbound.js';

// Control the time between registration, durable recovery and a new connection.
// The release and scale tests separately run these callbacks over real sockets.
const transport = vi.hoisted(() => ({
  options: undefined as WebRelayOptions | undefined,
  registration: undefined as RegistrationAck | undefined,
  request: vi.fn(async () => ({})),
}));
vi.mock('@nano/channels', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@nano/channels')>()),
  WebRelayConnection: class {
    constructor(options: WebRelayOptions) {
      transport.options = options;
    }
    get registration() {
      return transport.registration;
    }
    get ready() {
      return Boolean(this.registration);
    }
    request = transport.request;
  },
}));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  transport.registration = undefined;
  transport.options = undefined;
});

function fixture(lan = false) {
  const connected = vi.fn();
  const start = vi.fn(async () => {});
  const revoke = vi.fn(),
    revokeSources = vi.fn(),
    scheduleReceipts = vi.fn();
  const journalRead = vi.fn();
  let healthListener: ((agentId: string, health: { state: 'healthy' | 'degraded' }) => void) | undefined;
  const offline = new Error('fixture reached the HTTP journal');
  const errors: unknown[] = [];
  const channelKey: Pick<ChannelKey, 'secretPolicy'> = {};
  const session = createRelaySession({
    channelKey,
    configuration: {
      value: {
        node: { node_id: 'n' },
        im_service: {
          url: 'http://127.0.0.1:9',
          ...(lan ? { lan_im_id: 'team' } : {}),
        },
      },
    },
    runtime: { partitions: new Map(), start },
    lifecycle: { connected },
    agentLifecycle: { synchronize: async () => {} },
    managed: { revoke, flush: vi.fn(async () => {}) },
    managedEventSources: { revoke: revokeSources, flush: vi.fn(async () => {}) },
    cancelInspections: vi.fn(),
    recoverAfterReady: vi.fn((_k: string, _g: string, _c: () => boolean, restore: () => Promise<void>) => {
      void restore();
    }),
    recoverWakeups: vi.fn(async () => {}),
    scheduleReceipts,
    stopping: () => false,
    inbox: {
      onJournalAppended: vi.fn(),
      onHealthChanged: vi.fn((listener) => {
        healthListener = listener;
        return () => {};
      }),
      // Observe WorkSync's first durable read and stop before any external I/O.
      get throughSeq() {
        journalRead();
        throw offline;
      },
    },
    reportError: (error: unknown) => {
      if (error !== offline) errors.push(error);
    },
  } as unknown as Parameters<typeof createRelaySession>[0]);
  async function state(next: 'ready' | 'reconnecting' | 'revoked') {
    transport.registration = next === 'ready' ? { agent_lifecycles: [] } : undefined;
    await transport.options!.onState!(next);
  }
  return { session, state, start, connected, journalRead, revoke, revokeSources, scheduleReceipts, emitHealth: (id: string, health: { state: 'healthy' | 'degraded' }) => healthListener?.(id, health), errors };
}

it('tracks a continuous outage through registration and ignores late recovery on a revoked socket', async () => {
  const f = fixture();
  const clock = vi.spyOn(performance, 'now').mockReturnValue(200);
  const blocked = Promise.withResolvers<void>();
  try {
    await f.state('reconnecting');
    clock.mockReturnValue(10_199);
    await f.state('reconnecting');
    expect(f.session.health.relay).toBeUndefined();
    clock.mockReturnValue(10_200);
    expect(f.session.health.relay).toBe('retrying');
    f.start.mockReturnValueOnce(blocked.promise);
    const first = f.state('ready');
    expect(f.session.health.relay).toBe('recovering');
    await f.state('revoked');
    blocked.resolve();
    await first;
    expect(f.session.health.relay).toBe('rejected');
    await f.state('ready');
    expect(f.session.health.relay).toBeUndefined();
    expect(f.scheduleReceipts).toHaveBeenCalled();

    const hubEvents: unknown[] = [];
    f.session.localWorkHub.subscribe('obs-health', 'pa-1', (event) => hubEvents.push(event));
    f.emitHealth('pa-1', { state: 'degraded' });
    f.emitHealth('pa-1', { state: 'healthy' });
    expect(hubEvents).toEqual([
      { kind: 'health', health: { state: 'degraded' } },
      { kind: 'health', health: { state: 'healthy' } },
    ]);
    await transport.options!.onState!('upgrade_required');
    expect(f.session.health.relay).toBe('upgrade_required');
  } finally {
    clock.mockRestore();
    f.session.progressPublisher.stop();
  }
});

it('discards a late runtime start even if the replacement socket is already ready', async () => {
  const f = fixture();
  const blocked = Promise.withResolvers<void>();
  f.start.mockReturnValueOnce(blocked.promise);
  const progress = vi.spyOn(f.session.progressPublisher, 'reconnect');
  const first = f.state('ready');
  await f.state('reconnecting');
  await f.state('ready');
  blocked.resolve();
  await first;
  expect(f.errors).toEqual([]);
  expect(f.connected.mock.calls).toEqual([[false], [true]]);
  expect(progress).toHaveBeenCalledTimes(1);
});

it('leaves the new registration retry intact when the old start fails late', async () => {
  vi.useFakeTimers();
  const f = fixture();
  const old = Promise.withResolvers<void>();
  const upload = vi.spyOn(f.session.workSync, 'signal');
  f.start.mockReturnValueOnce(old.promise).mockRejectedValueOnce('new');
  const first = f.state('ready');
  expect(f.start).toHaveBeenCalledOnce();
  await f.state('reconnecting');
  await f.state('ready');
  await vi.advanceTimersByTimeAsync(500);
  old.reject('old');
  await first;
  expect(f.errors).toEqual(['new', 'old']);
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(499);
  expect(f.start).toHaveBeenCalledTimes(2);
  expect(upload).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(f.start).toHaveBeenCalledTimes(3);
  expect(upload).toHaveBeenCalledOnce();
  expect(f.connected.mock.calls).toEqual([[false], [true]]);
  expect(vi.getTimerCount()).toBe(0);
});

it('retries the connected marker through the cap without reinitializing Work', async () => {
  vi.useFakeTimers();
  const f = fixture();
  const upload = vi.spyOn(f.session.workSync, 'signal');
  const delays = [1000, 2000, 4000, 8000, 16000, 30000, 30000];
  for (const _ of delays) f.connected.mockRejectedValueOnce('failed to publish');
  await f.state('ready');
  for (const [index, delay] of delays.entries()) {
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(f.connected).toHaveBeenCalledTimes(index + 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.connected).toHaveBeenCalledTimes(index + 2);
  }
  expect(f.start).toHaveBeenCalledOnce();
  expect(upload).toHaveBeenCalledOnce();
  expect(f.errors).toEqual(delays.map(() => 'failed to publish'));
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['reconnecting', 'revoked', 'stop'] as const)('cancels registration waiting on %s', async (state) => {
  vi.useFakeTimers();
  const f = fixture();
  f.start.mockRejectedValueOnce('unavailable');
  const upload = vi.spyOn(f.session.workSync, 'signal');
  await f.state('ready');
  expect(vi.getTimerCount()).toBe(1);
  if (state === 'stop') f.session.cancelRecovery();
  else await f.state(state);
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.start).toHaveBeenCalledOnce();
  expect(upload).not.toHaveBeenCalled();
});

it.each([false, true])('pauses WorkSync on WS disconnect, resumes on ready, and keeps revocation distinct (LAN=%s)', async (lan) => {
  const f = fixture(lan);
  await f.state('ready');
  await f.state('reconnecting');
  try {
    f.session.progressPublisher.update('a', {
      session_id: 's',
      turn_id: '1',
      native_turn: 1,
      since_ms: 1,
      phase: 'retrying',
      retry: { segment_id: 'r', started_ms: 1, last_retry_ms: 2, retry_count: 1, reason: 'timeout' },
    });
    expect(transport.request).not.toHaveBeenCalled();
    f.session.workSync.start();
    expect(f.journalRead).toHaveBeenCalledTimes(0);
    expect(f.revoke).not.toHaveBeenCalled();
    // Resuming WS to ready re-enables WorkSync immediately.
    await f.state('ready');
    expect(f.journalRead).toHaveBeenCalledTimes(1);
    await f.session.workSync.stop();
    await f.state('revoked');
    f.journalRead.mockClear();
    f.session.workSync.start();
    expect(f.journalRead).not.toHaveBeenCalled();
    expect(f.revoke).toHaveBeenCalledOnce();
    expect(f.revokeSources).toHaveBeenCalledOnce();
    expect(f.errors).toEqual([]);
  } finally {
    await f.session.workSync.stop();
    f.session.progressPublisher.stop();
  }
});

it('keeps permission answers and read-only Work available while holding ordinary dispatch for an update', async () => {
  const dispatch = vi.fn(),
    answer = vi.fn(async () => true);
  const trackAdmission = vi.fn((task: () => Promise<void>) => task());
  const inbound = createRelayInbound({
    connection: { lifecycleSync: Promise.resolve() },
    paRuntime: {},
    workerApprovals: { answer },
    dispatch,
    trackAdmission,
    updating: () => true,
    stopping: () => false,
  } as unknown as Parameters<typeof createRelayInbound>[0]);
  await inbound.onFrame({ type: 'node.cron.delete.request', payload: {} });
  await inbound.onFrame({ type: 'node.work.query', payload: { request_id: 'query' } });
  const payload = { kind: 'permission_response', request_id: 'answer' };
  await inbound.onFrame({ type: 'node.streaming_delta', payload });
  expect(dispatch.mock.calls).toEqual([['node.work.query', { request_id: 'query' }]]);
  expect(answer).toHaveBeenCalledWith(payload);
  expect(trackAdmission).toHaveBeenCalledOnce();
});

it('defers initial runtime.start while updating() is held and resumes once recovery runs after release', async () => {
  let held = true;
  const deferred: Array<() => Promise<void>> = [];
  const connected = vi.fn();
  const start = vi.fn(async () => {});
  const channelKey: Pick<ChannelKey, 'secretPolicy'> = {};
  const session = createRelaySession({
    channelKey,
    configuration: {
      value: { node: { node_id: 'n' }, im_service: { url: 'http://192.168.1.9:8020', lan_im_id: 'team' } },
    },
    runtime: { partitions: new Map(), start },
    lifecycle: { connected },
    agentLifecycle: { synchronize: async () => {} },
    managed: { revoke: vi.fn(), flush: vi.fn(async () => {}) },
    managedEventSources: { revoke: vi.fn(), flush: vi.fn(async () => {}) },
    cancelInspections: vi.fn(),
    recoverAfterReady: vi.fn((_k: string, _g: string, _c: () => boolean, restore: () => Promise<void>) => {
      deferred.push(restore);
    }),
    recoverWakeups: vi.fn(async () => {}),
    scheduleReceipts: vi.fn(),
    updating: () => held,
    stopping: () => false,
    inbox: {
      onJournalAppended: vi.fn(),
      onHealthChanged: vi.fn(() => () => {}),
      get throughSeq() { return 0; },
    },
    reportError: () => {},
  } as unknown as Parameters<typeof createRelaySession>[0]);
  try {
    transport.registration = { agent_lifecycles: [], node_secret_policy: 'sealed-only' };
    await transport.options!.onState!('ready');
    expect(channelKey.secretPolicy).toBe('sealed-only');
    expect(start).not.toHaveBeenCalled();
    expect(connected).not.toHaveBeenCalledWith(true);
    expect(deferred).toHaveLength(1);

    // Cancel hold and invoke queued recovery (mirrors resumeChange() -> recovery.resume()).
    held = false;
    await deferred.shift()!();
    expect(start).toHaveBeenCalledOnce();
    expect(connected).toHaveBeenCalledWith(true);
  } finally {
    await session.workSync.stop();
    session.progressPublisher.stop();
  }
});

it('dispatches node-level control RPCs immediately without blocking on pending or rejected lifecycleSync', async () => {
  const dispatch = vi.fn(async () => {});
  const trackAdmission = vi.fn((task: () => Promise<void>) => task());
  const pendingLifecycle = new Promise<void>(() => {});
  const inboundPending = createRelayInbound({
    connection: { lifecycleSync: pendingLifecycle },
    paRuntime: {},
    agentLifecycle: { synchronized: false, waitFor: vi.fn() },
    dispatch,
    trackAdmission,
    updating: () => false,
    stopping: () => false,
  } as unknown as Parameters<typeof createRelayInbound>[0]);

  await inboundPending.onFrame({ type: 'node.setup.request', payload: { request_id: 'setup-1', action: 'status' } });
  await inboundPending.onFrame({ type: 'node.models.catalog', payload: { request_id: 'models-1' } });
  expect(dispatch.mock.calls).toEqual([
    ['node.setup.request', { request_id: 'setup-1', action: 'status' }],
    ['node.models.catalog', { request_id: 'models-1' }],
  ]);

  dispatch.mockClear();
  const rejectedLifecycle = Promise.reject(new Error('agent boot failed'));
  void rejectedLifecycle.catch(() => {});
  const inboundRejected = createRelayInbound({
    connection: { lifecycleSync: rejectedLifecycle },
    paRuntime: {},
    agentLifecycle: { synchronized: true, waitFor: vi.fn(async () => {}) },
    dispatch,
    trackAdmission,
    updating: () => false,
    stopping: () => false,
  } as unknown as Parameters<typeof createRelayInbound>[0]);

  await inboundRejected.onFrame({ type: 'node.setup.request', payload: { request_id: 'setup-2', action: 'status' } });
  await inboundRejected.onFrame({ type: 'agent.config.get', payload: { request_id: 'cfg-1', agent_id: 'a1' } });
  expect(dispatch.mock.calls).toEqual([
    ['node.setup.request', { request_id: 'setup-2', action: 'status' }],
    ['agent.config.get', { request_id: 'cfg-1', agent_id: 'a1' }],
  ]);
});

it('stops recoverOrdinaryCredentialWakeups cleanly when relay disconnects mid-loop without spamming reportError', async () => {
  let ready = true;
  const requested: string[] = [];
  const reportError = vi.fn();
  const relay = {
    get ready() {
      return ready;
    },
    request: vi.fn(async (_type: string, payload: Record<string, unknown>) => {
      requested.push(String(payload.agent_id));
      ready = false;
      throw new RelayDeliveryError('Relay is not ready for this business request', 'not-sent');
    }),
  };
  const inbound = createRelayInbound({
    connection: { relay, lifecycleSync: Promise.resolve() },
    config: { node: { node_id: 'n' } },
    agents: [
      { agentId: 'a1', mode: 'global' },
      { agentId: 'a2', mode: 'global' },
    ],
    store: { lifecycle: { allowed: () => true } },
    runtime: { availableFor: () => true },
    paRuntime: {},
    reportError,
  } as unknown as Parameters<typeof createRelayInbound>[0]);

  await inbound.recoverOrdinaryCredentialWakeups();
  expect(requested).toEqual(['a1']);
  expect(reportError).not.toHaveBeenCalled();
});
