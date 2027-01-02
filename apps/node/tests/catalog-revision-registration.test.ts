import { afterEach, expect, it, vi } from 'vitest';
import type { ChannelKey, RegistrationAck, WebRelayConnection, WebRelayOptions } from '@nano/channels';
import { createRelaySession } from '../src/relay-session.js';
import { installWorkerCatalog } from '../src/worker-catalog-service.js';

const transport = vi.hoisted(() => ({
  optionsList: [] as WebRelayOptions[],
  ready: false,
  request: vi.fn(async () => ({})),
}));

vi.mock('@nano/channels', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@nano/channels')>()),
  WebRelayConnection: class {
    constructor(options: WebRelayOptions) {
      transport.optionsList.push(options);
    }
    get registration(): RegistrationAck | undefined {
      return transport.ready ? ({ agent_lifecycles: [] } as unknown as RegistrationAck) : undefined;
    }
    get ready() {
      return transport.ready;
    }
    request = transport.request;
  },
}));

afterEach(() => {
  vi.clearAllMocks();
  transport.optionsList.length = 0;
  transport.ready = false;
});

function createSession(capabilitiesRevision: () => number) {
  const channelKey: Pick<ChannelKey, 'secretPolicy' | 'registration'> = { registration: {} };
  createRelaySession({
    configPath: '/tmp/config.yaml',
    configuration: {
      modelRevision: 'model-rev-1',
      value: {
        node: { node_id: 'n1', node_name: 'Mac', user_id: 'u1' },
        im_service: { url: 'http://127.0.0.1:9', token: 'tok' },
        agents: [],
      },
      current: () => ({}),
    },
    release: { version: '1.2.3', kind: 'source', platform: 'darwin-arm64' },
    agents: [],
    channelKey,
    signatures: { snapshot: () => ({}) },
    store: {},
    inbox: { onJournalAppended: vi.fn(), onHealthChanged: vi.fn() },
    runtime: { partitions: new Map(), start: vi.fn(async () => {}) },
    lifecycle: { connected: vi.fn() },
    agentLifecycle: { synchronize: async () => {} },
    deletions: {},
    managed: { revoke: vi.fn(), flush: vi.fn() },
    managedEventSources: { revoke: vi.fn(), flush: vi.fn() },
    onFrame: vi.fn(),
    cancelInspections: vi.fn(),
    capabilitiesRevision,
    recoverAfterReady: vi.fn(),
    schedulePartitionRecovery: vi.fn(),
    reportPersonalAvailability: vi.fn(),
    syncRuntimeTimeZone: vi.fn(),
    recoverWakeups: vi.fn(),
    scheduleReceipts: vi.fn(),
    stopping: () => false,
    reportError: vi.fn(),
  } as unknown as Parameters<typeof createRelaySession>[0]);
  return transport.optionsList.at(-1)!;
}

it('emits a stable per-boot boot_id across reconnects, changes boot_id on restart, and tracks monotonic capabilities_revision even offline', async () => {
  const relayStub = {
    get ready() {
      return transport.ready;
    },
    request: transport.request,
  } as unknown as WebRelayConnection;

  const workers = installWorkerCatalog({
    health: {} as any,
    catalog: {
      manager: {
        snapshot: vi.fn(async () => []),
        setOnAuthChanged: vi.fn(),
      },
      launches: [],
      syncAcpLaunches: vi.fn(),
    } as any,
    configuration: {
      value: { node: { node_id: 'n1' }, agents: [] },
      onModelsChanged: undefined,
    } as any,
    agents: [],
    runtime: { partitions: new Map() } as any,
    relay: relayStub,
    inspector: { invalidate: vi.fn() } as any,
    release: { version: '1.2.3', kind: 'source', platform: 'darwin-arm64' } as any,
    nodeRedaction: {} as any,
    cli: () => undefined,
    updating: () => false,
    trackAdmission: async (fn) => fn(),
    reportError: vi.fn(),
  });

  const firstSession = createSession(() => workers.capabilitiesRevision());
  const reg1 = (await firstSession.credentials()).registration as Record<string, unknown>;
  expect(typeof reg1.boot_id).toBe('string');
  expect((reg1.boot_id as string).length).toBeGreaterThan(0);
  expect(reg1.capabilities_revision).toBe(0);

  // Offline capability change still bumps capabilities_revision even though WS frame is not sent.
  transport.ready = false;
  workers.notifyImCapabilitiesChanged();
  expect(transport.request).not.toHaveBeenCalled();
  expect(workers.capabilitiesRevision()).toBe(1);

  // Reconnect within the same process keeps boot_id and reports capabilities_revision=1.
  const reg2 = (await firstSession.credentials()).registration as Record<string, unknown>;
  expect(reg2.boot_id).toBe(reg1.boot_id);
  expect(reg2.capabilities_revision).toBe(1);

  // Online capability change bumps capabilities_revision to 2 and sends it in node.capabilities.changed.
  transport.ready = true;
  workers.notifyImCapabilitiesChanged({ agentId: 'a1' });
  expect(workers.capabilitiesRevision()).toBe(2);
  expect(transport.request).toHaveBeenCalledWith('node.capabilities.changed', {
    node_id: 'n1',
    capabilities_revision: 2,
    agent_id: 'a1',
  });

  // A new relay session (process restart) generates a fresh boot_id.
  const restartedSession = createSession(() => 0);
  const regRestarted = (await restartedSession.credentials()).registration as Record<string, unknown>;
  expect(regRestarted.boot_id).not.toBe(reg1.boot_id);
  expect(regRestarted.capabilities_revision).toBe(0);
});
