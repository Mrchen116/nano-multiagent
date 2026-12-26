import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { ResolvedAcpWorkerLaunchConfig } from '@nano/product-contracts';
import { LocalWorkers } from '../src/local-workers/manager.js';
import * as driversMod from '../src/local-workers/drivers.js';

vi.mock('../src/local-workers/drivers.js', async () => {
  const actual = await vi.importActual<typeof import('../src/local-workers/drivers.js')>('../src/local-workers/drivers.js');
  return {
    ...actual,
    openCliWorker: vi.fn(),
  };
});

interface MockCliInstance {
  options: driversMod.CliWorkerOptions;
  ended: boolean;
  sendCalls: string[];
  closeCalls: number;
  stopCalls: number;
}

function createHarness(options: {
  maxWarmIdle?: number;
  threadIdleMs?: number;
  acpThreadIdleMs?: number;
  backgroundIdleMs?: number;
} = {}) {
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

  let exportedTools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [];
  const productCalls: Array<{ method: string; args: Record<string, unknown> }> = [];
  const seatReleases: Array<ReturnType<typeof vi.fn>> = [];
  let computerAllowed = false;
  let reportImpl: (...args: unknown[]) => Promise<void> = async () => {};
  let bindWorkerOverride: (() => Promise<(() => void) | undefined>) | undefined;

  const bindWorker = vi.fn(async () => {
    if (bindWorkerOverride) return bindWorkerOverride();
    if (!computerAllowed) return undefined;
    const rel = vi.fn();
    seatReleases.push(rel);
    return rel;
  });
  const syncWorkerAuthOnly = vi.fn(async () => computerAllowed);
  const releaseWorkerSeat = vi.fn();

  const productService = {
    call: vi.fn(async (method: string, args: Record<string, unknown>) => {
      productCalls.push({ method, args });
      if (method === 'thread_delegation.bind') {
        return {
          ok: true,
          worker_id: args.worker_id,
          thread_target: args.thread_target,
          canonical_thread_target: `canon:${String(args.thread_target)}`,
          binding_created_at: 100,
        };
      }
      return { ok: true, released: true };
    }),
  };

  const session = { header: { cwd: process.cwd() }, append: vi.fn(), snapshotEvents: () => [] };
  const effectCleanups: Array<() => Promise<void> | void> = [];
  const ctx = {
    nanoComputer: {
      bindWorker,
      callWorker: vi.fn(async () => []),
      releaseWorkerSeat,
      clearRootWorkers: vi.fn(),
      syncWorkerAuthOnly,
    },
    get: (name: string) => {
      if (name === 'nanoProduct') return productService;
      if (name === 'nanoConfiguration') {
        return {
          forAgent: () => ({ agentId: 'a-1', mode: 'global', personal: false, features: { intelligent_ui: true } }),
          exportedPluginTools: () => exportedTools.map(t => t.name),
        };
      }
      return undefined;
    },
    tools: {
      schemas: () => exportedTools,
      get: () => undefined,
    },
    provide: vi.fn(),
    on: vi.fn(),
    effect: (fn: () => () => Promise<void> | void) => { effectCleanups.push(fn()); },
    logger: { error: vi.fn() },
    storageDomain: { open: async () => storage },
    sessions: { get: () => session, flush: async () => true },
  };

  const makeRoot = (id: string) => ({ id, session, ctx } as unknown as Agent);
  const rootA = makeRoot('root-A');
  const rootB = makeRoot('root-B');

  const clis: MockCliInstance[] = [];
  vi.mocked(driversMod.openCliWorker).mockImplementation(async (cliOptions) => {
    const inst: MockCliInstance = {
      options: cliOptions,
      ended: false,
      sendCalls: [],
      closeCalls: 0,
      stopCalls: 0,
    };
    clis.push(inst);
    return {
      get ended() { return inst.ended; },
      sessionId: cliOptions.sessionId ?? `cli-sess-${clis.length}`,
      send: async (text: string) => {
        inst.sendCalls.push(text);
        return `turn-${inst.sendCalls.length}`;
      },
      stop: async () => { inst.stopCalls += 1; },
      close: async () => {
        inst.closeCalls += 1;
        inst.ended = true;
      },
    };
  });

  const manager = new LocalWorkers(
    ctx as unknown as Context,
    vi.fn((...args: unknown[]) => reportImpl(...args)),
    () => true,
    vi.fn(),
    async () => async () => ({ allow: true, reason: 'ok' }),
    async () => async () => ({ allow: true, reason: 'ok' }),
    {
      policy: {
        maxWarmIdle: options.maxWarmIdle ?? 2,
        threadIdleMs: options.threadIdleMs ?? 60_000,
        acpThreadIdleMs: options.acpThreadIdleMs ?? 60_000,
        backgroundIdleMs: options.backgroundIdleMs ?? 60_000,
      },
    },
  );
  const terminated = vi.fn();
  manager.onThreadTerminated = terminated;

  const exec = (callId: string) => ({ callId, signal: new AbortController().signal } as ToolRunContext);

  return {
    manager,
    rootA,
    rootB,
    clis,
    terminated,
    seatReleases,
    setComputerAllowed: (value: boolean) => { computerAllowed = value; },
    setExportedTools: (tools: typeof exportedTools) => { exportedTools = tools; },
    setReportImpl: (fn: (...args: unknown[]) => Promise<void>) => { reportImpl = fn; },
    setBindWorkerOverride: (fn: (() => Promise<(() => void) | undefined>) | undefined) => { bindWorkerOverride = fn; },
    exec,
    dispose: async () => {
      for (const cleanup of effectCleanups) await cleanup();
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('LocalWorkers warm pool, seat hygiene, drift rebuild, and concurrency safety', () => {
  it('reuses warm worker, releases computer seat on idle, rebuilds on computer/plugin/ACP drift, and keeps running ACP steer alive', async () => {
    const h = createHarness();
    const acpV1: ResolvedAcpWorkerLaunchConfig = {
      id: 'acp:dev',
      display_name: 'Dev ACP',
      command: 'dev-acp',
      args: ['acp'],
      env: { TOKEN: 's1' },
    };
    h.manager.setWorkerCatalog([], undefined, [acpV1]);
    h.setComputerAllowed(true);
    h.setExportedTools([{ name: 'tool_a', description: 'A', parameters: { type: 'object' } }]);

    try {
      const row = await h.manager.start(h.rootA, 'acp:dev', 'dev', 'initial', h.exec('c1'), undefined, 'c_1:m_1');
      expect(h.clis).toHaveLength(1);
      expect(h.seatReleases).toHaveLength(1);

      // Clean completion keeps CLI warm while releasing computer seat immediately.
      await h.clis[0]!.options.onEnd('t1', 'completed', 'turn 1 done');
      await vi.waitFor(() => expect(h.seatReleases[0]).toHaveBeenCalledTimes(1));
      expect(h.clis[0]!.closeCalls).toBe(0);

      // Follow-up within idle window reuses warm CLI without cold start and rebinds seat.
      const delivered = await h.manager.deliverThreadMessage(
        h.rootA,
        row.workerId,
        'canon:c_1:m_1',
        'm2',
        'user_message',
        'follow up',
        undefined,
        100,
      );
      expect(delivered).toEqual({ delivered: true, state: 'running' });
      expect(h.clis).toHaveLength(1);
      expect(h.clis[0]!.sendCalls).toEqual(['initial', 'follow up']);

      // Editing/removing custom ACP while worker is RUNNING must NOT kill an active steer send.
      h.manager.setWorkerCatalog([], undefined, []);
      await h.manager.control(h.rootA, row.workerId, 'send', 'steer while running', new AbortController().signal, 'c-steer');
      expect(h.clis).toHaveLength(1);
      expect(h.clis[0]!.closeCalls).toBe(0);

      // Finish turn 2 -> restore ACP v2 -> idle drift triggers clean rebuild with preserved sessionId.
      h.manager.setWorkerCatalog([], undefined, [{ ...acpV1, args: ['acp', '--v2'] }]);
      await h.clis[0]!.options.onEnd('t2', 'completed', 'turn 2 done');
      await vi.waitFor(() => expect(h.seatReleases.at(-1)).toHaveBeenCalledTimes(1));
      await h.manager.deliverThreadMessage(h.rootA, row.workerId, 'canon:c_1:m_1', 'm3', 'user_message', 'after acp change', undefined, 100);
      expect(h.clis).toHaveLength(2);
      expect(h.clis[0]!.closeCalls).toBe(1);
      expect(h.clis[1]!.options.sessionId).toBe('cli-sess-1');

      // Plugin addition (N -> N+1) and full removal (N -> 0) on idle reuse both trigger clean rebuild.
      await h.clis[1]!.options.onEnd('t3', 'completed', 'turn 3 done');
      await vi.waitFor(() => expect(h.seatReleases.at(-1)).toHaveBeenCalledTimes(1));
      h.setExportedTools([
        { name: 'tool_a', description: 'A', parameters: { type: 'object' } },
        { name: 'tool_b', description: 'B', parameters: { type: 'object' } },
      ]);
      await h.manager.deliverThreadMessage(h.rootA, row.workerId, 'canon:c_1:m_1', 'm4', 'user_message', 'after plugin add', undefined, 100);
      expect(h.clis).toHaveLength(3);
      expect(h.clis[1]!.closeCalls).toBe(1);
      expect(h.clis[2]!.options.plugins?.tools).toEqual(['tool_a', 'tool_b']);

      await h.clis[2]!.options.onEnd('t4', 'completed', 'turn 4 done');
      await vi.waitFor(() => expect(h.seatReleases.at(-1)).toHaveBeenCalledTimes(1));
      h.setExportedTools([]);
      await h.manager.deliverThreadMessage(h.rootA, row.workerId, 'canon:c_1:m_1', 'm4b', 'user_message', 'after plugin remove', undefined, 100);
      expect(h.clis).toHaveLength(4);
      expect(h.clis[2]!.closeCalls).toBe(1);
      expect(h.clis[3]!.options.plugins).toBeUndefined();

      // Computer revocation while idle triggers rebuild without nano-computer MCP.
      await h.clis[3]!.options.onEnd('t4b', 'completed', 'turn 4b done');
      await vi.waitFor(() => expect(h.seatReleases.at(-1)).toHaveBeenCalledTimes(1));
      h.setComputerAllowed(false);
      await h.manager.deliverThreadMessage(h.rootA, row.workerId, 'canon:c_1:m_1', 'm5', 'user_message', 'after computer revoke', undefined, 100);
      expect(h.clis).toHaveLength(5);
      expect(h.clis[3]!.closeCalls).toBe(1);
      expect(h.clis[4]!.options.computer).toBeUndefined();

      // Spontaneous idle exit between turns cleans up silently without terminating thread delegation.
      await h.clis[4]!.options.onEnd('t5', 'completed', 'turn 5 done');
      await Promise.resolve();
      await Promise.resolve();
      h.clis[4]!.ended = true;
      h.clis[4]!.options.onActivity?.();
      await vi.waitFor(() => expect(h.clis[4]!.closeCalls).toBe(1));
      expect(h.terminated).not.toHaveBeenCalled();

      // Next message transparently cold-resumes sessionId.
      const resumed = await h.manager.deliverThreadMessage(h.rootA, row.workerId, 'canon:c_1:m_1', 'm6', 'user_message', 'after exit', undefined, 100);
      expect(resumed).toEqual({ delivered: true, state: 'running' });
      expect(h.clis).toHaveLength(6);
      expect(h.clis[5]!.options.sessionId).toBe('cli-sess-1');
    } finally {
      await h.dispose();
    }
  });

  it('closes idle warm worker on control(stop), mid-turn undelegate, idle_timeout, cross-root LRU, and preserves thread on main stopRoot', async () => {
    const h = createHarness({ maxWarmIdle: 2, threadIdleMs: 60_000, backgroundIdleMs: 60_000 });
    try {
      // 1. Background worker + thread worker both warm; main stopRoot(keepThreadDelegated:true) only closes background.
      const bg = await h.manager.start(h.rootA, 'codex', 'bg', 'bg task', h.exec('c-bg'));
      await h.clis[0]!.options.onEnd('t-bg', 'completed', 'bg done');
      const th = await h.manager.start(h.rootA, 'antigravity', 'th', 'th task', h.exec('c-th'), undefined, 'c_t:m_1');
      await h.clis[1]!.options.onEnd('t-th', 'completed', 'th done');
      await Promise.resolve();
      await Promise.resolve();
      expect(h.clis[0]!.closeCalls).toBe(0);
      expect(h.clis[1]!.closeCalls).toBe(0);

      await h.manager.stopRoot(h.rootA.id, { keepThreadDelegated: true });
      expect(h.clis[0]!.closeCalls).toBe(1);
      expect(h.clis[1]!.closeCalls).toBe(0);

      // 2. control(stop) on an idle warm worker immediately closes it (no zombie aborted Active).
      await h.manager.control(h.rootA, th.workerId, 'stop', '', new AbortController().signal, 'c-stop');
      expect(h.clis[1]!.closeCalls).toBe(1);

      // 3. Mid-turn undelegate closes nano-thread worker immediately on completed turn end.
      const th2 = await h.manager.start(h.rootA, 'codex', 'th2', 'th2 task', h.exec('c-th2'), undefined, 'c_t:m_2');
      await h.manager.undelegate(h.rootA, th2.workerId, h.exec('c-undel'));
      await h.clis[2]!.options.onEnd('t-th2', 'completed', 'th2 done');
      await vi.waitFor(() => expect(h.clis[2]!.closeCalls).toBe(1));

      // 4. Cross-root LRU eviction completes without ABBA deadlock.
      const a1 = await h.manager.start(h.rootA, 'codex', 'a1', 'a1', h.exec('c-a1'), undefined, 'c_a:m_1');
      await h.clis[3]!.options.onEnd('t-a1', 'completed', 'a1 done');
      const b1 = await h.manager.start(h.rootB, 'codex', 'b1', 'b1', h.exec('c-b1'), undefined, 'c_b:m_1');
      await h.clis[4]!.options.onEnd('t-b1', 'completed', 'b1 done');
      await vi.waitFor(() => expect(h.clis[3]!.closeCalls).toBe(0));

      // Launching a third worker under rootB evicts rootA's oldest warm worker asynchronously without deadlocking.
      await h.manager.start(h.rootB, 'codex', 'b2', 'b2', h.exec('c-b2'), undefined, 'c_b:m_2');
      await vi.waitFor(() => expect(h.clis[3]!.closeCalls).toBe(1));
      expect(a1.workerId).toBeTruthy();
      expect(b1.workerId).toBeTruthy();
      expect(bg.workerId).toBeTruthy();
    } finally {
      await h.dispose();
    }
  });

  it('serializes idle_timeout behind an in-flight rootA command (F9)', async () => {
    vi.useFakeTimers();
    const h = createHarness({ maxWarmIdle: 3, threadIdleMs: 100, backgroundIdleMs: 100 });
    try {
      await h.manager.start(h.rootA, 'codex', 'timer-test', 'hello', h.exec('c-t1'), undefined, 'c_1:m_9');
      await h.clis[0]!.options.onEnd('t1', 'completed', 'done');
      await vi.advanceTimersByTimeAsync(10);
      expect(h.clis[0]!.closeCalls).toBe(0);

      const gate = Promise.withResolvers<undefined>();
      h.setBindWorkerOverride(() => gate.promise);
      const inFlightStart = h.manager.start(h.rootA, 'codex', 'blocker', 'hold lock', h.exec('c-hold'));
      await vi.advanceTimersByTimeAsync(150);
      // idle_timeout fired, but MUST wait behind rootA's in-flight command lock instead of bypassing mutex!
      expect(h.clis[0]!.closeCalls).toBe(0);
      gate.resolve(undefined);
      await inFlightStart;
      await vi.advanceTimersByTimeAsync(10);
      expect(h.clis[0]!.closeCalls).toBe(1);
    } finally {
      vi.useRealTimers();
      await h.dispose();
    }
  });

  it('closes fail-closed on reportDeliveryFailed (F5.2) and on activate error after warm cancel (F5.3)', async () => {
    const h = createHarness({ maxWarmIdle: 3, threadIdleMs: 60_000, backgroundIdleMs: 60_000 });
    try {
      // 1. F5.2: reportDeliveryFailed forces immediate fail-closed close instead of retaining warm worker.
      h.setReportImpl(async () => { throw new Error('report bus unavailable'); });
      await h.manager.start(h.rootA, 'codex', 'bg-fail', 'run', h.exec('c-f52'));
      await expect(h.clis[0]!.options.onEnd('t-fail-rep', 'completed', 'bg result')).rejects.toThrow('report bus unavailable');
      await vi.waitFor(() => expect(h.clis[0]!.closeCalls).toBe(1));

      // 2. F5.3: activate() throwing after warmPool.cancel() closes idle warm worker fail-closed.
      h.setReportImpl(async () => {});
      h.setComputerAllowed(true);
      const w2 = await h.manager.start(h.rootA, 'codex', 'w2', 'turn 1', h.exec('c-w2'), undefined, 'c_3:m_1');
      await h.clis[1]!.options.onEnd('t-w2', 'completed', 'done');
      await vi.waitFor(() => expect(h.seatReleases.at(-1)).toHaveBeenCalledTimes(1));
      expect(h.clis[1]!.closeCalls).toBe(0);

      h.setBindWorkerOverride(async () => { throw new Error('computer bind failed'); });
      await expect(
        h.manager.control(h.rootA, w2.workerId, 'send', 'turn 2', new AbortController().signal, 'c-w2-2'),
      ).rejects.toThrow('computer bind failed');
      expect(h.clis[1]!.closeCalls).toBe(1);
    } finally {
      await h.dispose();
    }
  });

  it('gently hot-reloads idle and busy custom ACP workers on setWorkerCatalog edit without interrupting deleted engines', async () => {
    const h = createHarness({ maxWarmIdle: 3, threadIdleMs: 60_000, backgroundIdleMs: 60_000 });
    const launchV1: ResolvedAcpWorkerLaunchConfig = {
      id: 'acp:custom',
      display_name: 'Custom ACP',
      command: '/bin/custom-v1',
      args: ['acp'],
      mode: 'plan',
      env: {},
    };
    const launchV2: ResolvedAcpWorkerLaunchConfig = {
      id: 'acp:custom',
      display_name: 'Custom ACP',
      command: '/bin/custom-v2',
      args: ['acp'],
      mode: 'code',
      env: {},
    };
    const launchV3: ResolvedAcpWorkerLaunchConfig = {
      id: 'acp:custom',
      display_name: 'Custom ACP',
      command: '/bin/custom-v3',
      args: ['acp'],
      mode: 'auto',
      env: {},
    };
    try {
      h.manager.setWorkerCatalog([], [], [launchV1]);
      const w = await h.manager.start(h.rootA, 'acp:custom', 'custom-w', 'turn 1', h.exec('c-acp-1'));
      await h.clis[0]!.options.onEnd('t-1', 'completed', 'done 1');
      await vi.waitFor(() => expect(h.clis[0]!.closeCalls).toBe(0));

      // Deleting acp:custom from catalog MUST NOT close/kill the warm worker (R2-R1)
      h.manager.setWorkerCatalog([], [], []);
      await new Promise(r => setTimeout(r, 20));
      expect(h.clis[0]!.closeCalls).toBe(0);

      // Editing launchV1 -> launchV2 closes the idle warm worker proactively
      h.manager.setWorkerCatalog([], [], [launchV2]);
      await vi.waitFor(() => expect(h.clis[0]!.closeCalls).toBe(1));

      // Turn 2 launches a fresh worker with launchV2
      await h.manager.control(h.rootA, w.workerId, 'send', 'turn 2', new AbortController().signal, 'c-acp-2');
      expect(h.clis).toHaveLength(2);
      expect(h.clis[1]!.options.acpLaunch?.command).toBe('/bin/custom-v2');

      // Editing launchV2 -> launchV3 WHILE BUSY must NOT close immediately; closes right after turn 2 completes!
      h.manager.setWorkerCatalog([], [], [launchV3]);
      await new Promise(r => setTimeout(r, 20));
      expect(h.clis[1]!.closeCalls).toBe(0);

      await h.clis[1]!.options.onEnd('t-2', 'completed', 'done 2');
      await vi.waitFor(() => expect(h.clis[1]!.closeCalls).toBe(1));

      // Turn 3 opens with launchV3
      await h.manager.control(h.rootA, w.workerId, 'send', 'turn 3', new AbortController().signal, 'c-acp-3');
      expect(h.clis).toHaveLength(3);
      expect(h.clis[2]!.options.acpLaunch?.command).toBe('/bin/custom-v3');
    } finally {
      await h.dispose();
    }
  });
});
