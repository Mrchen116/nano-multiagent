import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration, ResolvedAcpWorkerLaunchConfig } from '@nano/product-contracts';
import {
  DEFAULT_ACP_THREAD_WORKER_IDLE_MS,
  DEFAULT_BACKGROUND_WORKER_IDLE_MS,
  DEFAULT_MAX_WARM_IDLE_WORKERS,
  DEFAULT_THREAD_WORKER_IDLE_MS,
  hashAcpLaunchSignature,
  isHeavyColdStartRuntime,
  LocalCliWorkers,
  resolveWorkerIdleTimeoutMs,
  resolveWorkerWarmPoolPolicy,
  WorkerWarmPool,
  type HostEventLedger,
  type WorkerWarmEvictionReason,
} from '../src/index.js';
import * as driversMod from '../src/drivers/drivers.js';
import * as reportBridgeMod from '../src/drivers/report-bridge.js';
import * as cliSkillsMod from '../src/drivers/cli-skills.js';

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('WorkerWarmPool policy and priority LRU behavior', () => {
  it('resolves defaults, env overrides, tiered TTLs, and secret-free ACP hashes', () => {
    const defaults = resolveWorkerWarmPoolPolicy(undefined, {});
    expect(defaults).toEqual({
      maxWarmIdle: DEFAULT_MAX_WARM_IDLE_WORKERS,
      threadIdleMs: DEFAULT_THREAD_WORKER_IDLE_MS,
      acpThreadIdleMs: DEFAULT_ACP_THREAD_WORKER_IDLE_MS,
      backgroundIdleMs: DEFAULT_BACKGROUND_WORKER_IDLE_MS,
    });
    expect(isHeavyColdStartRuntime('antigravity')).toBe(true);
    expect(isHeavyColdStartRuntime('acp:custom')).toBe(true);
    expect(isHeavyColdStartRuntime('codex')).toBe(false);
    expect(resolveWorkerIdleTimeoutMs(defaults, 'codex', 'thread')).toBe(DEFAULT_THREAD_WORKER_IDLE_MS);
    expect(resolveWorkerIdleTimeoutMs(defaults, 'antigravity', 'thread')).toBe(DEFAULT_ACP_THREAD_WORKER_IDLE_MS);
    expect(resolveWorkerIdleTimeoutMs(defaults, 'antigravity', 'background')).toBe(DEFAULT_BACKGROUND_WORKER_IDLE_MS);

    const fromEnv = resolveWorkerWarmPoolPolicy(
      { maxWarmIdle: 5 },
      {
        NANO_WORKER_MAX_WARM_IDLE: '2',
        NANO_WORKER_THREAD_IDLE_MS: '60000',
        NANO_WORKER_ACP_IDLE_MS: 'invalid',
        NANO_WORKER_BACKGROUND_IDLE_MS: '0',
      },
    );
    expect(fromEnv).toEqual({
      maxWarmIdle: 5,
      threadIdleMs: 60_000,
      acpThreadIdleMs: DEFAULT_ACP_THREAD_WORKER_IDLE_MS,
      backgroundIdleMs: 0,
    });

    const secret = 'SUPER_SECRET_ACP_TOKEN_9988';
    const launchA: ResolvedAcpWorkerLaunchConfig = {
      id: 'acp:demo',
      display_name: 'Demo',
      command: 'demo-acp',
      args: ['acp'],
      env: { B: '2', A: secret },
    };
    const launchB: ResolvedAcpWorkerLaunchConfig = {
      ...launchA,
      env: { A: secret, B: '2' },
    };
    const hashA = hashAcpLaunchSignature(launchA);
    const hashB = hashAcpLaunchSignature(launchB);
    const hashChanged = hashAcpLaunchSignature({ ...launchA, args: ['acp', '--v2'] });
    expect(hashA).toBe(hashB);
    expect(hashA).not.toBe(hashChanged);
    expect(hashA).not.toContain(secret);
  });

  it('evicts background before thread, blocks background displacement of full thread pool, and awaits prepareForLaunch', async () => {
    let now = 1000;
    const evicted: Array<{ id: string; reason: WorkerWarmEvictionReason }> = [];
    const pool = new WorkerWarmPool({
      policy: { maxWarmIdle: 2, threadIdleMs: 10_000, acpThreadIdleMs: 20_000, backgroundIdleMs: 5_000 },
      nowMs: () => now,
    });

    await pool.admit({ workerId: 't1', runtime: 'codex', tier: 'thread', onEvict: r => { evicted.push({ id: 't1', reason: r }); } });
    now += 100;
    await pool.admit({ workerId: 'b1', runtime: 'codex', tier: 'background', onEvict: r => { evicted.push({ id: 'b1', reason: r }); } });
    now += 100;
    const third = await pool.admit({
      workerId: 't2',
      runtime: 'antigravity',
      tier: 'thread',
      onEvict: r => { evicted.push({ id: 't2', reason: r }); },
    });
    expect(third).toEqual({ retained: true, evictedIds: ['b1'] });
    expect(evicted).toEqual([{ id: 'b1', reason: 'lru_capacity' }]);
    expect(pool.has('t1')).toBe(true);
    expect(pool.has('t2')).toBe(true);

    // Full thread pool refuses newly idle background worker without evicting any thread worker.
    now += 100;
    const bgRejected = await pool.admit({
      workerId: 'b2',
      runtime: 'codex',
      tier: 'background',
      onEvict: r => { evicted.push({ id: 'b2', reason: r }); },
    });
    expect(bgRejected).toEqual({ retained: false, evictedIds: [] });
    expect(pool.size).toBe(2);

    // Concurrent prepareForLaunch picks distinct victims synchronously before awaiting async teardown.
    const deferred1 = Promise.withResolvers<void>();
    const deferred2 = Promise.withResolvers<void>();
    pool.dispose();
    await pool.admit({ workerId: 'w1', runtime: 'codex', tier: 'thread', onEvict: () => deferred1.promise });
    now += 10;
    await pool.admit({ workerId: 'w2', runtime: 'codex', tier: 'thread', onEvict: () => deferred2.promise });

    const p1 = pool.prepareForLaunch('w3');
    expect(pool.has('w1')).toBe(false);
    expect(pool.has('w2')).toBe(true);
    const p2 = pool.prepareForLaunch('w4');
    // Second launch sees size=1 < maxWarmIdle=2, so it does not evict w2 or re-evict w1.
    expect(await p2).toEqual([]);
    deferred1.resolve();
    expect(await p1).toEqual(['w1']);
    pool.dispose();
  });

  it('evicts on idle timeout and cancels cleanly when resumed before expiry', async () => {
    vi.useFakeTimers();
    const evicted: Array<{ id: string; reason: WorkerWarmEvictionReason }> = [];
    const pool = new WorkerWarmPool({
      policy: { maxWarmIdle: 3, threadIdleMs: 500, acpThreadIdleMs: 1000, backgroundIdleMs: 200 },
    });

    await pool.admit({ workerId: 'bg', runtime: 'codex', tier: 'background', onEvict: r => { evicted.push({ id: 'bg', reason: r }); } });
    await pool.admit({ workerId: 'th', runtime: 'codex', tier: 'thread', onEvict: r => { evicted.push({ id: 'th', reason: r }); } });

    expect(pool.cancel('th')).toBe(true);
    await vi.advanceTimersByTimeAsync(250);
    expect(evicted).toEqual([{ id: 'bg', reason: 'idle_timeout' }]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(evicted).toEqual([{ id: 'bg', reason: 'idle_timeout' }]);
    pool.dispose();
  });
});

describe('LocalCliWorkers warm retention, drift rebuild, graceful idle exit, and shared pool cap', () => {
  function setupMocks() {
    vi.spyOn(cliSkillsMod, 'buildCliSkillContext').mockResolvedValue({ instructionsSuffix: '', addDirs: [] });
    const bridgeCloseSpies: Array<ReturnType<typeof vi.fn>> = [];
    vi.spyOn(reportBridgeMod, 'workerReportBridge').mockImplementation(async (_report, _comp, _plug, thread) => {
      const closeSpy = vi.fn(async () => {});
      bridgeCloseSpies.push(closeSpy);
      return {
        mcp: { command: process.execPath, args: ['--mcp'], env: {} },
        computer: _comp ? { command: process.execPath, args: ['--comp'], env: {} } : undefined,
        tools: undefined,
        thread: thread ? { command: process.execPath, args: ['--thread'], env: {} } : undefined,
        close: closeSpy,
      };
    });

    const drivers: Array<{
      options: driversMod.CliWorkerOptions;
      ended: boolean;
      sendCalls: string[];
      closeCalls: number;
    }> = [];
    vi.spyOn(driversMod, 'openCliWorker').mockImplementation(async options => {
      const state = { options, ended: false, sendCalls: [] as string[], closeCalls: 0 };
      drivers.push(state);
      return {
        get ended() { return state.ended; },
        sessionId: options.sessionId ?? `sess-${drivers.length}`,
        send: async (prompt: string) => {
          state.sendCalls.push(prompt);
          return `turn-${state.sendCalls.length}`;
        },
        stop: async () => {},
        close: async () => {
          state.closeCalls += 1;
          state.ended = true;
        },
      };
    });
    return { drivers, bridgeCloseSpies };
  }

  function makeWorkers(
    overrides: Partial<ConstructorParameters<typeof LocalCliWorkers>[0]> = {},
    configRef: { current: AgentConfiguration } = {
      current: {
        agentId: 'agent-1',
        revision: '1',
        mode: 'global',
        model: 'gpt-5',
        provider: 'codex',
        mainRuntime: 'codex',
        workerRuntimes: ['codex', 'antigravity', 'acp:custom'],
      },
    },
  ) {
    const terminated = vi.fn();
    const callback = vi.fn();
    const workers = new LocalCliWorkers({
      agentId: configRef.current.agentId,
      rootSessionId: 'root-1',
      getConfig: () => configRef.current,
      ledger: { recordWorkerChange: vi.fn() } as unknown as HostEventLedger,
      onWorkChanged: vi.fn(),
      onProductCall: async (method, args) => {
        if (method === 'thread_delegation.bind') {
          return {
            ok: true,
            thread_target: args.thread_target,
            canonical_thread_target: `canon:${String(args.thread_target)}`,
            binding_created_at: 10,
          };
        }
        return { ok: true, released: true };
      },
      onWorkerCallback: callback,
      onThreadTerminated: terminated,
      ...overrides,
    });
    return { workers, terminated, callback, configRef };
  }

  it('reuses warm thread worker across turns, rebuilds on idle config drift, and handles spontaneous idle exit gracefully', async () => {
    const { drivers, bridgeCloseSpies } = setupMocks();
    const acpRef: { current: ResolvedAcpWorkerLaunchConfig } = {
      current: { id: 'acp:custom', display_name: 'Custom', command: 'custom-acp', args: ['acp'], env: { K: 'v1' } },
    };
    const { workers, terminated, configRef } = makeWorkers({
      resolveAcpLaunch: () => acpRef.current,
      warmPoolPolicy: { maxWarmIdle: 3, acpThreadIdleMs: 60_000 },
    });

    const started = await workers.delegate(
      { action: 'start', runtime: 'acp:custom', prompt: 'turn 1', thread_target: 'c_1:m_1' },
      'call-1',
      new AbortController().signal,
    );
    const workerId = String(started.worker_id);
    await drivers[0]!.options.onEnd('turn-1', 'completed', 'done 1', 10);
    await Promise.resolve();
    await Promise.resolve();

    // Warm process stays alive and handles follow-up with zero cold start.
    expect(drivers[0]!.closeCalls).toBe(0);
    const res2 = await workers.deliverThread({
      workerId,
      threadTarget: 'canon:c_1:m_1',
      bindingCreatedAt: 10,
      text: 'turn 2',
    });
    expect(res2).toEqual({ delivered: true, state: 'running' });
    expect(drivers).toHaveLength(1);
    expect(drivers[0]!.sendCalls).toEqual(['turn 1', 'turn 2']);

    // Editing custom ACP while RUNNING does not kill an active steer send.
    acpRef.current = { ...acpRef.current, args: ['acp', '--v2'] };
    await workers.delegate(
      { action: 'send', worker_id: workerId, prompt: 'steer while running' },
      'call-steer',
      new AbortController().signal,
    );
    expect(drivers).toHaveLength(1);
    expect(drivers[0]!.closeCalls).toBe(0);

    // Finish turn 2 -> idle -> next turn sees ACP drift and cleanly rebuilds with same sessionId.
    await drivers[0]!.options.onEnd('turn-2', 'completed', 'done 2', 10);
    await Promise.resolve();
    await Promise.resolve();
    expect(drivers[0]!.closeCalls).toBe(0);

    const res3 = await workers.deliverThread({
      workerId,
      threadTarget: 'canon:c_1:m_1',
      bindingCreatedAt: 10,
      text: 'turn 3 after drift',
    });
    expect(res3).toEqual({ delivered: true, state: 'running' });
    expect(drivers).toHaveLength(2);
    expect(drivers[0]!.closeCalls).toBe(1);
    expect(drivers[1]!.options.sessionId).toBe('sess-1');

    // Finish turn 3 -> spontaneous idle exit between turns does NOT break thread delegation.
    await drivers[1]!.options.onEnd('turn-3', 'completed', 'done 3', 10);
    await Promise.resolve();
    await Promise.resolve();
    drivers[1]!.ended = true;
    drivers[1]!.options.onActivity?.();
    await vi.waitFor(() => {
      expect(drivers[1]!.closeCalls).toBe(1);
      expect(bridgeCloseSpies[1]).toHaveBeenCalledTimes(1);
    });
    expect(terminated).not.toHaveBeenCalled();
    expect(await workers.read({ worker_id: workerId })).toMatchObject({ state: 'completed', thread_target: 'c_1:m_1' });

    // Next thread message transparently cold-resumes the preserved sessionId.
    const res4 = await workers.deliverThread({
      workerId,
      threadTarget: 'canon:c_1:m_1',
      bindingCreatedAt: 10,
      text: 'turn 4 after spontaneous exit',
    });
    expect(res4).toEqual({ delivered: true, state: 'running' });
    expect(drivers).toHaveLength(3);
    expect(drivers[2]!.options.sessionId).toBe('sess-1');

    // Mid-turn undelegate + subsequent completed turn closes immediately (never cached with stale nano-thread).
    await workers.delegate({ action: 'undelegate', worker_id: workerId }, 'call-undel', new AbortController().signal);
    await drivers[2]!.options.onEnd('turn-4', 'completed', 'finished after undelegate', 5);
    await vi.waitFor(() => expect(drivers[2]!.closeCalls).toBe(1));

    // Also verify config drift on model change does not keep dead state.
    configRef.current = { ...configRef.current, toolAllowlist: ['computer_use'] };
    await workers.closeAll();
  });

  it('closes immediately on failed turn and shares maxWarmIdle across multiple LocalCliWorkers instances', async () => {
    const { drivers } = setupMocks();
    const sharedPool = new WorkerWarmPool({
      policy: { maxWarmIdle: 1, threadIdleMs: 60_000, acpThreadIdleMs: 60_000, backgroundIdleMs: 60_000 },
    });
    const slotA = makeWorkers({ warmPool: sharedPool });
    const slotB = makeWorkers({ warmPool: sharedPool });

    const wA = await slotA.workers.delegate(
      { action: 'start', runtime: 'codex', prompt: 'A1', thread_target: 'c_a:m_1' },
      'call-a1',
      new AbortController().signal,
    );
    await drivers[0]!.options.onEnd('t-a1', 'completed', 'ok A1', 5);
    await vi.waitFor(() => expect(sharedPool.has(String(wA.worker_id))).toBe(true));

    // Starting wB in slotB pre-evicts wA from the shared warm pool before spawning.
    const wB = await slotB.workers.delegate(
      { action: 'start', runtime: 'codex', prompt: 'B1', thread_target: 'c_b:m_1' },
      'call-b1',
      new AbortController().signal,
    );
    await vi.waitFor(() => expect(drivers[0]!.closeCalls).toBe(1));
    expect(sharedPool.has(String(wA.worker_id))).toBe(false);

    // Failed turn on wB closes fail-closed immediately.
    await drivers[1]!.options.onEnd('t-b1', 'failed', '401 unauthorized', 0);
    await vi.waitFor(() => expect(drivers[1]!.closeCalls).toBe(1));
    expect(sharedPool.has(String(wB.worker_id))).toBe(false);

    // closeIdle on slotA does not evict slotB's warm worker.
    const wB2 = await slotB.workers.delegate(
      { action: 'start', runtime: 'codex', prompt: 'B2', thread_target: 'c_b:m_2' },
      'call-b2',
      new AbortController().signal,
    );
    await drivers[2]!.options.onEnd('t-b2', 'completed', 'ok B2', 5);
    await vi.waitFor(() => expect(sharedPool.has(String(wB2.worker_id))).toBe(true));
    await slotA.workers.closeIdle();
    expect(sharedPool.has(String(wB2.worker_id))).toBe(true);
    expect(drivers[2]!.closeCalls).toBe(0);

    await slotB.workers.closeAll();
    expect(drivers[2]!.closeCalls).toBe(1);
    sharedPool.dispose();
  });
});
