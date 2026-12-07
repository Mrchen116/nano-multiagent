import { expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import { ComputerHost } from '../src/computer/host.js';
import { LocalWorkers } from '../src/local-workers/manager.js';
import { openCliWorker } from '../src/local-workers/drivers.js';

vi.mock('../src/local-workers/drivers.js', () => ({ openCliWorker: vi.fn() }));

type MockEvent = Record<string, unknown>;

function makeHostFixture(options?: {
  enabled?: boolean;
  events?: MockEvent[];
  productCall?: (method: string, args: Record<string, unknown>) => Promise<unknown>;
}) {
  let enabled = options?.enabled ?? true;
  let events: MockEvent[] = options?.events ?? [];
  const listeners = new Map<string, Array<(...args: any[]) => void>>();
  const refreshTools = vi.fn();
  const root = {
    id: 'root-1',
    session: {
      header: { cwd: '/tmp' },
      snapshotEvents: () => events,
    },
  } as unknown as Agent;
  const ctx = {
    provide() {},
    on(event: string, fn: (...args: any[]) => void) {
      const list = listeners.get(event) ?? [];
      list.push(fn);
      listeners.set(event, list);
    },
    effect() {},
    get(name: string) {
      if (name === 'agents') return { get: (id: string) => (id === 'root-1' ? root : undefined) };
      if (name === 'nanoApproval') return { sources: { isLiveInbox: () => true } };
      if (name === 'nanoConfiguration') return { refreshTools };
      if (name === 'nanoProduct') {
        return {
          call: async (method: string, args: Record<string, unknown>) =>
            options?.productCall ? options.productCall(method, args) : null,
        };
      }
      return undefined;
    },
  };
  const bindings = new Map([
    ['root-1', { sessionId: 'root-1', agentId: 'alpha', ownerId: 'owner-1', revision: '1', cwd: '/tmp' }],
  ]);
  const host = new ComputerHost(
    ctx as unknown as Context,
    bindings,
    () => (enabled ? ({ toolAllowlist: ['read', 'computer_use'] } as any) : ({ toolAllowlist: ['read'] } as any)),
  );
  const emit = (event: string, ...args: unknown[]) => {
    for (const fn of listeners.get(event) ?? []) fn(...args);
  };
  return {
    host,
    root,
    refreshTools,
    setEnabled: (v: boolean) => { enabled = v; },
    setEvents: (next: MockEvent[]) => { events = next; },
    emit,
  };
}

it('auto-binds Global Inbox owner requests, enforces cross-target fail-closed isolation, and refreshes active seats in place', async () => {
  const computerCalls: Array<{ ref: string; read: string }> = [];
  const f = makeHostFixture({
    productCall: async (method, args) => {
      if (method !== 'computer.request') return null;
      computerCalls.push({ ref: String(args.ref), read: String(args.read) });
      if (args.ref === 'm_owner_chatA') {
        return { id: 'orig-A', text: '截图「草稿 A」', ownerContext: '先看 TextEdit 「草稿 A」\n截图「草稿 A」' };
      }
      if (args.ref === 'm_owner_chatB') {
        return { id: 'orig-B', text: '打开 example.org', ownerContext: '打开 example.org' };
      }
      return null;
    },
  });
  const signal = new AbortController().signal;

  // Turn 1: owner message in Chat A read via Inbox -> auto-bound without any ref param
  f.setEvents([
    { type: 'turn/start', seq: 1 },
    {
      type: 'tool/result',
      seq: 2,
      data: {
        message: {
          toolCallId: 'read-1',
          isError: false,
          content: [{ type: 'text', text: JSON.stringify({ messages: [{ id: 'm_owner_chatA', sender: { type: 'user' } }] }) }],
        },
      },
    },
  ]);

  const release1 = await f.host.bindWorker(f.root, 'w1', signal, { preserveExisting: false });
  expect(release1).toBeDefined();
  expect(f.host.hasWorkerSeat('w1')).toBe(true);
  expect(f.host.workerSeat('w1')?.request).toMatchObject({
    id: 'orig-A',
    text: '截图「草稿 A」',
    ownerContext: '先看 TextEdit 「草稿 A」\n截图「草稿 A」',
  });

  // Same owner turn can start a second coexisting worker without throwing "already assigned"
  const release2 = await f.host.bindWorker(f.root, 'w2', signal, { preserveExisting: false });
  expect(release2).toBeDefined();
  expect(f.host.hasWorkerSeat('w2')).toBe(true);

  // Turn 2: owner follow-up in Chat B -> refreshes w1 seat IN PLACE without cross-target ownerContext bleed
  // Attach a fake live browser handle on seat to verify it is NOT closed on in-place refresh
  const closeSpy = vi.fn(async () => {});
  const internalSeat = (f.host as any).workers.get('w1');
  internalSeat.browser = { close: closeSpy };

  f.setEvents([
    { type: 'turn/start', seq: 10 },
    {
      type: 'tool/result',
      seq: 11,
      data: {
        message: {
          toolCallId: 'read-2',
          isError: false,
          content: [{ type: 'text', text: JSON.stringify({ messages: [{ id: 'm_owner_chatB', sender: { type: 'user' } }] }) }],
        },
      },
    },
  ]);
  const release1Refreshed = await f.host.bindWorker(f.root, 'w1', signal, { preserveExisting: true });
  expect(release1Refreshed).toBeDefined();
  expect(closeSpy).not.toHaveBeenCalled();
  expect((f.host as any).workers.get('w1')).toBe(internalSeat);
  expect(f.host.workerSeat('w1')?.request?.id).toBe('orig-B');
  expect(f.host.workerSeat('w1')?.request?.ownerContext).not.toContain('草稿 A');

  // Turn 3: first inbox read has owner msg, LAST inbox read has only non-owner msg -> fail closed & revokes w1 seat
  f.setEvents([
    { type: 'turn/start', seq: 20 },
    {
      type: 'tool/result',
      seq: 21,
      data: {
        message: {
          toolCallId: 'read-3a',
          isError: false,
          content: [{ type: 'text', text: JSON.stringify({ messages: [{ id: 'm_owner_chatA', sender: { type: 'user' } }] }) }],
        },
      },
    },
    {
      type: 'tool/result',
      seq: 22,
      data: {
        message: {
          toolCallId: 'read-3b',
          isError: false,
          content: [{ type: 'text', text: JSON.stringify({ messages: [{ id: 'm_bob_group', sender: { type: 'user' } }] }) }],
        },
      },
    },
  ]);
  const denied = await f.host.bindWorker(f.root, 'w1', signal, { preserveExisting: true });
  expect(denied).toBeUndefined();
  expect(f.host.hasWorkerSeat('w1')).toBe(false);
  expect(closeSpy).toHaveBeenCalledTimes(1);
});

it('preserves workerAuth across DSH child agent/disposed and CLI idle release, but clears on revoke, withdrawal, root disposal, and untrusted turns', async () => {
  let withdrawn = false;
  const f = makeHostFixture({
    productCall: async (method, args) => {
      if (method !== 'computer.request' || withdrawn) return null;
      if (args.ref === 'm_owner_1') return { id: 'orig-1', text: 'Check browser status' };
      return null;
    },
  });
  const signal = new AbortController().signal;

  // Owner turn binds w1
  f.setEvents([
    { type: 'turn/start', seq: 1 },
    {
      type: 'tool/result',
      seq: 2,
      data: {
        message: {
          toolCallId: 'read-1',
          isError: false,
          content: [{ type: 'text', text: JSON.stringify({ messages: [{ id: 'm_owner_1' }] }) }],
        },
      },
    },
  ]);
  const release = await f.host.bindWorker(f.root, 'w1', signal, { preserveExisting: false });
  expect(release).toBeDefined();

  // Simulate DSH subagent turn end: seat released + child agent disposed (NOT root disposed!)
  release!();
  f.emit('agent/disposed', { agent: { id: 'w1' } });
  expect(f.host.hasWorkerSeat('w1')).toBe(false);

  // Pure internal worker-report wake turn: send rebinds seat via preserved workerAuth (same epoch, not withdrawn)
  f.setEvents([
    { type: 'turn/start', seq: 10 },
    { type: 'user/message', seq: 11, data: { id: 'wake-1', source: { kind: 'subagent', channel: 'worker-report' } } },
  ]);
  // Cannot mint new authority for brand-new worker w-new on internal wake
  expect(await f.host.bindWorker(f.root, 'w-new', signal, { preserveExisting: false })).toBeUndefined();
  // Existing worker w1 retains authority across internal wake
  const rebound = await f.host.bindWorker(f.root, 'w1', signal, { preserveExisting: true });
  expect(rebound).toBeDefined();
  expect(f.host.hasWorkerSeat('w1')).toBe(true);

  // If original owner instruction is withdrawn, internal wake follow-up revokes seat
  withdrawn = true;
  expect(await f.host.bindWorker(f.root, 'w1', signal, { preserveExisting: true })).toBeUndefined();
  expect(f.host.hasWorkerSeat('w1')).toBe(false);

  // Re-establish and test unattended schedule & non-owner human turns fail closed
  withdrawn = false;
  f.setEvents([
    { type: 'turn/start', seq: 20 },
    {
      type: 'tool/result',
      seq: 21,
      data: {
        message: {
          toolCallId: 'read-2',
          isError: false,
          content: [{ type: 'text', text: JSON.stringify({ messages: [{ id: 'm_owner_1' }] }) }],
        },
      },
    },
  ]);
  expect(await f.host.bindWorker(f.root, 'w1', signal, { preserveExisting: false })).toBeDefined();

  // Unattended schedule turn fails closed and clears workerAuth
  f.setEvents([
    { type: 'turn/start', seq: 30 },
    { type: 'user/message', seq: 31, data: { id: 'sched-1', source: { kind: 'schedule', channel: 'cron' } } },
  ]);
  expect(await f.host.bindWorker(f.root, 'w1', signal, { preserveExisting: true })).toBeUndefined();
  expect(f.host.hasWorkerSeat('w1')).toBe(false);

  // Re-establish then dispose root session -> clears workerAuth
  f.setEvents([
    { type: 'turn/start', seq: 40 },
    {
      type: 'tool/result',
      seq: 41,
      data: {
        message: {
          toolCallId: 'read-3',
          isError: false,
          content: [{ type: 'text', text: JSON.stringify({ messages: [{ id: 'm_owner_1' }] }) }],
        },
      },
    },
  ]);
  const r3 = await f.host.bindWorker(f.root, 'w1', signal, { preserveExisting: false });
  expect(r3).toBeDefined();
  f.emit('agent/disposed', { agent: { id: 'root-1' } });
  expect(f.host.hasWorkerSeat('w1')).toBe(false);
  f.setEvents([
    { type: 'turn/start', seq: 50 },
    { type: 'user/message', seq: 51, data: { id: 'wake-2', source: { kind: 'subagent', channel: 'worker-report' } } },
  ]);
  expect(await f.host.bindWorker(f.root, 'w1', signal, { preserveExisting: true })).toBeUndefined();
});

it('delivers owner follow-up to a running external CLI worker without nano-computer MCP without throwing or leaking a seat', async () => {
  vi.mocked(openCliWorker).mockClear();
  const domain = new Map<string, Map<string, unknown>>();
  const storage = {
    table: (name: string) => {
      let rows = domain.get(name);
      if (!rows) domain.set(name, (rows = new Map()));
      return {
        get: rows.get.bind(rows),
        put: rows.set.bind(rows),
        delete: rows.delete.bind(rows),
        entries: () => rows.entries(),
      };
    },
    close: vi.fn(),
  };
  const session = { header: { cwd: process.cwd() }, append: vi.fn() };
  const bindWorker = vi.fn<(...args: unknown[]) => Promise<(() => void) | undefined>>().mockResolvedValueOnce(undefined);
  const syncWorkerAuthOnly = vi.fn(async () => true);
  const releaseWorkerSeat = vi.fn();
  const clearRootWorkers = vi.fn();
  const ctx = {
    nanoComputer: { bindWorker, callWorker: vi.fn(), syncWorkerAuthOnly, releaseWorkerSeat, clearRootWorkers },
    provide: vi.fn(),
    on: vi.fn(),
    effect: vi.fn(),
    logger: { error: vi.fn() },
    storageDomain: { open: async () => storage },
    sessions: { get: () => session, flush: async () => true },
  };
  const root = { id: 'router', session } as unknown as Agent;
  const manager = new LocalWorkers(ctx as unknown as Context, vi.fn(async () => {}), () => true, vi.fn());
  const send = vi.fn(async () => 'turn-x');
  vi.mocked(openCliWorker).mockResolvedValue({
    sessionId: 'cli-sess-1',
    send,
    close: async () => {},
    stop: async () => {},
  });

  const exec = { callId: 'c-start', signal: new AbortController().signal } as ToolRunContext;
  // Started without computer_use (e.g., started while computer_use was off or during unattended turn)
  const row = await manager.start(root, 'codex', 'long task', 'do analysis', exec);
  expect(vi.mocked(openCliWorker).mock.calls[0]![0].computer).toBeUndefined();

  // While still running, owner enables computer_use and sends a normal follow-up -> MUST NOT THROW
  const res = await manager.control(root, row.workerId, 'send', 'also check README', exec.signal, 'c-send');
  expect(res).toEqual({ workerId: row.workerId, accepted: true, computerDeferred: true });
  expect(syncWorkerAuthOnly).toHaveBeenCalledWith(root, row.workerId, exec.signal);
  // bindWorker was NOT called a second time, so no dangling seat was created
  expect(bindWorker).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenLastCalledWith('also check README');
  await manager.stopRoot(root.id);
});
