import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration, ResolvedAcpWorkerLaunchConfig } from '@nano/product-contracts';
import { LocalCliWorkers, WorkerWarmPool, type HostEventLedger } from '../src/index.js';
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

function setupMocks() {
  vi.spyOn(cliSkillsMod, 'buildCliSkillContext').mockResolvedValue({ instructionsSuffix: '', addDirs: [] });
  const bridgeCloseSpies: Array<ReturnType<typeof vi.fn>> = [];
  vi.spyOn(reportBridgeMod, 'workerReportBridge').mockImplementation(async (_report, comp, _plug, thread) => {
    const closeSpy = vi.fn(async () => {});
    bridgeCloseSpies.push(closeSpy);
    return {
      mcp: { command: process.execPath, args: ['--mcp'], env: {} },
      computer: comp ? { command: process.execPath, args: ['--comp'], env: {} } : undefined,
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

describe('LocalCliWorkers warm retention, drift rebuild, graceful idle exit, and shared pool cap', () => {
  it.each([true, false])('orders follow-ups arriving during binding and rechecks ownership (accepted=%s)', async accepted => {
    const { drivers } = setupMocks();
    const deliveries: Promise<{ delivered: boolean }>[] = [];
    const { workers } = makeWorkers({
      onProductCall: async (method, args) => {
        if (method !== 'thread_delegation.bind') return { ok: true };
        // The host can route messages as soon as its transaction commits, before the RPC returns.
        for (const bindingCreatedAt of [9, 10]) {
          deliveries.push(workers.deliverThread({
            workerId: String(args.worker_id), threadTarget: 'canon:c_1:m_1', bindingCreatedAt, text: 'changed',
          }));
        }
        return { ok: accepted, thread_target: args.thread_target, canonical_thread_target: 'canon:c_1:m_1', binding_created_at: 10 };
      },
    });
    const start = workers.delegate(
      { action: 'start', runtime: 'codex', prompt: 'original', thread_target: 'c_1:m_1' },
      'call-1', new AbortController().signal,
    );
    if (accepted) await start;
    else await expect(start).rejects.toThrow('refused');
    expect((await Promise.all(deliveries)).map(d => d.delivered)).toEqual([false, accepted]);
    expect(drivers.flatMap(driver => driver.sendCalls)).toEqual(accepted ? ['original', 'changed'] : []);
  });

  it.each(['stop', 'release', 'late driver', 'send failure'])('does not revive a revoked assignment on %s', async scenario => {
    const { drivers } = setupMocks();
    const releases = vi.fn();
    let id = '';
    let delivery: Promise<{ delivered: boolean }> | undefined;
    const { workers } = makeWorkers({
      onProductCall: async (method, args) => {
        if (method !== 'thread_delegation.bind') {
          releases();
          return { ok: true };
        }
        id = String(args.worker_id);
        delivery = workers.deliverThread({ workerId: id, threadTarget: 'canon:c_1:m_1', text: 'changed' });
        if (scenario === 'stop') await workers.stopThread(id);
        if (scenario === 'release') await workers.releaseThread(id);
        return { ok: true, thread_target: args.thread_target, canonical_thread_target: 'canon:c_1:m_1' };
      },
    });
    const open = vi.mocked(driversMod.openCliWorker);
    const original = open.getMockImplementation()!;
    open.mockImplementationOnce(async options => {
      const driver = await original(options);
      if (scenario === 'late driver') await workers.stopThread(id);
      if (scenario === 'send failure') driver.send = async () => { throw new Error('not accepted'); };
      return driver;
    });
    const start = workers.delegate(
      { action: 'start', runtime: 'codex', prompt: 'original', thread_target: 'c_1:m_1' },
      'call-1', new AbortController().signal,
    );
    await expect(start).rejects.toThrow(scenario === 'send failure' ? 'not accepted' : 'cancelled');
    expect(await delivery).toMatchObject({ delivered: false });
    expect(drivers.flatMap(driver => driver.sendCalls)).toEqual([]);
    expect(drivers.every(driver => driver.ended)).toBe(true);
    expect(workers.hasActiveWorkers()).toBe(false);
    expect(releases).toHaveBeenCalledTimes(scenario === 'send failure' ? 1 : 0);
  });

  it('pins an inherited allowlisted model and respects live grants independently of the main runtime', async () => {
    const { drivers } = setupMocks();
    const row = { runtime: 'codex' as const, available: true, enabled: true, detail: '', resolved_path: null,
      model_probe_status: 'ready' as const, models: [{ id: 'allowed' }], default_model: 'allowed', checked_at: null };
    let catalog = [row];
    const { workers, configRef } = makeWorkers({ getWorkerCatalog: () => catalog });
    configRef.current.mainRuntime = 'claude';
    configRef.current.workerPolicy = { default_runtime: 'codex', allowed_runtimes: ['codex'],
      runtime_models: { codex: { allowed_models: ['allowed'] } } };
    const dispatch = (options = {}) => workers.delegate({ action: 'start', prompt: 'work', ...options }, 'call', new AbortController().signal);
    try {
      const started = await dispatch();
      expect(drivers[0]!.options).toMatchObject({ runtime: 'codex', model: 'allowed' });
      expect(started).toMatchObject({ runtime: 'codex', model: 'allowed' });
      expect(await dispatch({model: 'other'})).toMatchObject({
        ok: false, code: 'worker_model_not_allowed', message: expect.stringMatching(/allowed/),
        available_workers: [{ runtime: 'codex', is_default: true, models: ['allowed'] }],
      });
      expect(await dispatch({runtime: 'dsh'})).toMatchObject({
        ok: false, code: 'worker_runtime_not_allowed', available_workers: [{ runtime: 'codex' }],
      });
      row.enabled = false;
      expect(await dispatch()).toMatchObject({ ok: false, code: 'worker_runtime_not_allowed', available_workers: [] });
      await drivers[0]!.options.onEnd('turn', 'completed', 'done', 1);
      await workers.delegate({ action: 'send', worker_id: started.worker_id, prompt: 'continue' }, 'follow', new AbortController().signal);
      expect(drivers[0]!.sendCalls.at(-1)).toContain('continue');
      catalog = [];
      configRef.current.workerPolicy = null;
      expect(await dispatch({ runtime: 'codex' })).toMatchObject({ ok: false, code: 'worker_runtime_not_allowed', available_workers: [] });
      expect(await dispatch({runtime: 'claude'})).toMatchObject({ ok: false, code: 'worker_runtime_not_allowed', available_workers: [] });
      expect(await dispatch()).toMatchObject({ ok: false, code: 'worker_runtime_not_allowed', available_workers: [] });
      expect(drivers).toHaveLength(1);
      await drivers[0]!.options.onEnd('turn', 'completed', 'done', 1);
    } finally {
      await workers.closeAll();
    }
  });

  it('reuses warm thread worker across turns, rebuilds on idle ACP/computer/model drift, and handles spontaneous idle exit', async () => {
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
    expect(drivers[0]!.options.instructions).toContain('Before starting or delegating substantial work');
    expect(drivers[0]!.options.instructions).toContain('check thread_read for prior replies');
    expect(drivers[0]!.options.instructions).not.toContain('Direct thread delegation');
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

    // Background worker rebuilds cleanly on idle computer_use & default_model drift.
    const bgWithComputer = makeWorkers(
      {
        computer: { execute: vi.fn(async () => []) },
        warmPoolPolicy: { maxWarmIdle: 3, backgroundIdleMs: 60_000 },
      },
      configRef,
    );
    configRef.current = { ...configRef.current, workerPolicy: {
      default_runtime: 'codex', allowed_runtimes: ['codex'],
      runtime_models: { codex: { default_model: 'gpt-5', allowed_models: ['gpt-5'], reasoning_effort: 'low' } },
    } };
    const bg = await bgWithComputer.workers.delegate(
      { action: 'start', runtime: 'codex', prompt: 'bg 1' },
      'call-bg-1',
      new AbortController().signal,
    );
    const bgId = String(bg.worker_id);
    const firstBgIdx = drivers.length - 1;
    expect(drivers[firstBgIdx]!.options.instructions).toContain('leave requested files in that workspace');
    expect(drivers[firstBgIdx]!.options.instructions).toContain('only through provided conversation tools');
    expect(drivers[firstBgIdx]!.options.instructions).not.toContain('Before starting or delegating substantial work');
    await drivers[firstBgIdx]!.options.onEnd('t-bg-1', 'completed', 'bg done 1', 5);
    await Promise.resolve();
    await Promise.resolve();
    expect(drivers[firstBgIdx]!.closeCalls).toBe(0);

    configRef.current = {
      ...configRef.current,
      toolAllowlist: ['computer_use'],
      workerPolicy: {
        allowed_runtimes: ['codex', 'antigravity', 'acp:custom'],
        default_runtime: 'codex',
        runtime_models: { codex: { default_model: 'gpt-5-turbo', allowed_models: ['gpt-5-turbo'], reasoning_effort: 'high' } },
      },
    };
    await bgWithComputer.workers.delegate(
      { action: 'send', worker_id: bgId, prompt: 'bg 2 after drift' },
      'call-bg-2',
      new AbortController().signal,
    );
    expect(drivers[firstBgIdx]!.closeCalls).toBe(1);
    expect(drivers.at(-1)!.options.computer).toBeDefined();
    expect(drivers.at(-1)!.options.model).toBe('gpt-5-turbo');
    expect(drivers.at(-1)!.options.reasoningEffort).toBe('high');
    await bgWithComputer.workers.closeAll();
    await workers.closeAll();
  });

  it('triggers onThreadTerminated when a thread worker without cliSessionId exits between turns (S5)', async () => {
    const { drivers } = setupMocks();
    const { workers, terminated } = makeWorkers({ warmPoolPolicy: { maxWarmIdle: 3, threadIdleMs: 60_000 } });
    const started = await workers.delegate(
      { action: 'start', runtime: 'codex', prompt: 'turn 1', thread_target: 'c_no:m_1' },
      'call-no-sess',
      new AbortController().signal,
    );
    await drivers[0]!.options.onEnd('t1', 'completed', 'done', 1);
    await Promise.resolve();
    await Promise.resolve();
    // Simulate a warm thread worker whose cliSessionId became unavailable before an unexpected idle exit.
    const handle = (workers as unknown as { workers: Map<string, { cliSessionId?: string }> }).workers.get(String(started.worker_id))!;
    handle.cliSessionId = undefined;
    drivers[0]!.ended = true;
    drivers[0]!.options.onActivity?.();
    expect(terminated).toHaveBeenCalledTimes(1);
    expect(terminated).toHaveBeenCalledWith(expect.objectContaining({
      workerId: started.worker_id,
      threadTarget: 'canon:c_no:m_1',
      state: 'failed',
    }));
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
