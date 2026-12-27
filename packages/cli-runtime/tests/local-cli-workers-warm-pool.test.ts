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
    const bg = await bgWithComputer.workers.delegate(
      { action: 'start', runtime: 'codex', prompt: 'bg 1' },
      'call-bg-1',
      new AbortController().signal,
    );
    const bgId = String(bg.worker_id);
    const firstBgIdx = drivers.length - 1;
    await drivers[firstBgIdx]!.options.onEnd('t-bg-1', 'completed', 'bg done 1', 5);
    await Promise.resolve();
    await Promise.resolve();
    expect(drivers[firstBgIdx]!.closeCalls).toBe(0);

    configRef.current = {
      ...configRef.current,
      toolAllowlist: ['computer_use'],
      workerPolicy: {
        allowed_runtimes: ['codex', 'antigravity', 'acp:custom'],
        runtime_models: { codex: { default_model: 'gpt-5-turbo', reasoning_effort: 'high' } },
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
