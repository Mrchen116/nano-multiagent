import { rmSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local';
import { Session, SessionId } from '@deepseek-ai/dsh-session';
import { DEFAULT_DREAMING_TIMEOUT_MS, Dreaming } from '../src/knowledge/dreaming.js';
import { MemoryDocuments } from '../src/knowledge/memory-documents.js';
import { UpdateBarrier } from '../src/update-barrier.js';
import type { AgentConfiguration } from '../src/index.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function makeFixture(options: {
  timeoutMs?: number;
  abortGraceMs?: number;
  agentCreate?: (sessionId: string) => Promise<any>;
  productCall?: (method: string, payload: unknown, opts: { signal: AbortSignal }) => Promise<unknown>;
  nowMs?: () => number;
} = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'dreaming-watchdog-'));
  const library = await MemoryDocuments.open(
    workspace,
    'expert',
    new LocalFileSystem(new Context(), { cwd: workspace, diffBasisMaxBytes: 10 * 1024 * 1024 }),
  );
  const owners = new Map<string, any>();
  const runs = new Map<string, any>();
  const summaries = new Map<string, any>();
  const finishedMaintenance: Array<{ runId: string; state: string }> = [];
  const warnings: string[] = [];
  const notifications: number[] = [];
  const disposals: Array<() => void> = [];

  const config: AgentConfiguration = {
    agentId: 'a',
    revision: '1',
    workspace,
    provider: 'fixture',
    model: 'test',
    features: { dreaming: true },
    knowledge: { dreaming: { maxInputTokens: 24_000, intervalMs: 100, quietMs: 0 } },
  };
  const rootSession = Session.create(SessionId('root-a'), [], {
    ...Session.create(SessionId('root-a')).header,
    cwd: workspace,
  });
  const parent: any = {
    id: SessionId('root-a'),
    status: 'idle',
    session: rootSession,
    model: { current: () => undefined },
    options: {},
    ctx: {
      tools: { get: () => undefined },
    },
  };
  const ctx: any = {
    llm: { resolveModelInfo: async () => ({ context: { contextWindow: 256_000 } }) },
    logger: () => ({ warn: (msg: string) => warnings.push(msg) }),
    storageDomain: {
      open: async () => ({
        table: (name: string) => {
          const rows = name === 'owners' ? owners : name === 'runs' ? runs : summaries;
          return {
            get: (id: string) => rows.get(id),
            put: async (id: string, value: any) => { rows.set(id, structuredClone(value)); },
            entries: () => rows.entries(),
          };
        },
        close: async () => {},
      }),
    },
    on: () => {},
    effect: (factory: () => () => void) => disposals.push(factory()),
    tools: { schemas: () => [] },
    agents: {
      get: () => parent,
      withInitiator: async (_parent: unknown, fn: () => Promise<unknown>) => fn(),
      create: async (args: { sessionId: string }) => {
        if (!options.agentCreate) throw new Error('unexpected agents.create');
        return options.agentCreate(args.sessionId);
      },
    },
    nanoProduct: {
      call: async (method: string, payload: unknown, opts: { signal: AbortSignal }) => {
        if (options.productCall) return options.productCall(method, payload, opts);
        return {};
      },
    },
    nanoTrajectoryRuns: {
      startMaintenance: async () => {},
      finishMaintenance: async (runId: string, state: string) => {
        finishedMaintenance.push({ runId, state });
      },
    },
    sessions: {
      get: (id: string) => (id === 'root-a' ? rootSession : undefined),
      flush: async () => true,
    },
    sessionQuery: {
      observeSession: async () => ({
        header: rootSession.header,
        events: rootSession.snapshotEvents(),
        inheritedEventCount: 0,
        source: 'live',
        cursor: rootSession.seq - 1,
        revision: 1,
        [Symbol.dispose]: () => {},
      }),
    },
    sessionPersistence: { stat: async () => undefined },
    systemPrompt: { assemble: async () => ({ sections: [], contexts: [], tools: [] }) },
  };
  const configs = new Map([['a', config]]);
  const bindings = new Map([['root-a', { sessionId: 'root-a', agentId: 'a', ownerId: 'owner', cwd: workspace, revision: '1' }]]);
  const dreaming = new Dreaming(
    ctx,
    {
      forConfig: async () => library,
      sourcesPending: async () => {},
    } as never,
    {
      childConfiguration: async () => undefined,
      configOf: () => configs.get('a'),
      configs,
      bindings,
      notify: () => notifications.push(Date.now()),
      timeoutMs: options.timeoutMs,
      abortGraceMs: options.abortGraceMs,
    },
  );
  if (options.nowMs) dreaming.useClock(options.nowMs);
  cleanups.push(async () => {
    for (const fn of disposals) fn();
    await library.close();
    await rm(workspace, { recursive: true, force: true });
  });
  return {
    workspace,
    library,
    owners,
    runs,
    finishedMaintenance,
    warnings,
    notifications,
    config,
    parent,
    rootSession,
    dreaming,
  };
}

function makeFakeAgentHandle(opts: {
  sessionId: string;
  cwd: string;
  hangIdle?: boolean;
  completeImmediately?: boolean;
  disposeHang?: boolean;
}) {
  const session = Session.create(SessionId(opts.sessionId), [], {
    ...Session.create(SessionId(opts.sessionId)).header,
    cwd: opts.cwd,
    origin: 'subagent',
    parentSession: SessionId('root-a'),
  });
  const cancelReasons: string[] = [];
  let disposed = false;
  let idleResolver: (() => void) | undefined;
  const idlePromise = opts.hangIdle
    ? new Promise<void>(() => {})
    : new Promise<void>(resolve => {
        idleResolver = resolve;
        if (opts.completeImmediately) resolve();
      });
  const handle = {
    agent: {
      id: SessionId(opts.sessionId),
      session,
      model: { current: () => undefined },
      options: {},
      ctx: {
        tools: { restrict: () => {} },
        systemPrompt: { section: () => {} },
        on: () => {},
      },
      cancel: (reason: { kind: string; reason: string }) => {
        cancelReasons.push(reason.reason);
        if (!opts.hangIdle) idleResolver?.();
      },
      followup: () => {
        if (opts.completeImmediately) {
          rmSync(join(opts.cwd, 'memory', 'scratch.tmp'), { force: true });
          session.append('turn/start', { turn: 1 } as never);
          session.append('turn/end', { turn: 1, reason: { kind: 'completed' } } as never);
        }
      },
      whenIdle: () => idlePromise,
    },
    dispose: () => {
      disposed = true;
      if (opts.disposeHang) return new Promise<void>(() => {});
      return Promise.resolve();
    },
  };
  return { handle, session, cancelReasons, wasDisposed: () => disposed };
}

describe('Dreaming 1h timeout watchdog', () => {
  it('defaults to 1 hour (3,600,000 ms)', () => {
    expect(DEFAULT_DREAMING_TIMEOUT_MS).toBe(60 * 60 * 1000);
  });

  it('aborts a hung whenIdle() run on timeout, records terminal state & receipt, releases locks/UpdateBarrier/nightly gate, and allows subsequent runs', async () => {
    let attempt = 0;
    let firstHandle: ReturnType<typeof makeFakeAgentHandle> | undefined;
    let secondHandle: ReturnType<typeof makeFakeAgentHandle> | undefined;
    const f = await makeFixture({
      timeoutMs: 500,
      abortGraceMs: 60,
      agentCreate: async sessionId => {
        attempt++;
        if (attempt === 1) {
          firstHandle = makeFakeAgentHandle({ sessionId, cwd: f.workspace, hangIdle: true });
          return firstHandle.handle;
        }
        secondHandle = makeFakeAgentHandle({ sessionId, cwd: f.workspace, completeImmediately: true });
        return secondHandle.handle;
      },
    });
    // Ensure there is eligible content by writing an untracked scratch file (triggers consolidation).
    f.owners.set(Buffer.from('a').toString('base64url'), {
      protocol: 2,
      activationAt: 0,
      streams: { 'root-a': { baseline: -1, cursor: -1 } },
      integrated: {},
      rotation: 0,
      failures: 0,
    });
    await writeFile(join(f.library.root, 'scratch.tmp'), 'dirty');

    const barrier = new UpdateBarrier({
      agents: () => [],
      busy: () => f.dreaming.busy,
      pause: async () => {},
      resume: async () => {},
    });

    const firstRun = f.dreaming.start(f.parent, false);
    // While hanging, busy is true and UpdateBarrier cannot acquire.
    await expect.poll(() => attempt).toBe(1);
    expect(f.dreaming.busy).toBe(true);
    expect(await barrier.prepare('update-while-stuck')).toEqual({ ready: false });
    expect((await f.dreaming.nightlyStatus('a')).completed).toBe(false);

    const firstResult = await firstRun as { accepted: boolean; runId: string; state: string; reason?: string; summary?: string };
    expect(firstResult).toMatchObject({
      accepted: true,
      state: 'failed',
      reason: 'dreaming_timeout',
    });
    expect(firstResult.summary).toContain('dreaming_timeout');
    expect(firstHandle!.cancelReasons.some(r => r.includes('dreaming_timeout'))).toBe(true);
    expect(f.warnings.some(w => w.includes('timeout'))).toBe(true);

    // Locks, maintenance set, finishMaintenance, UpdateBarrier, and receipt are all released/recorded.
    expect(f.dreaming.busy).toBe(false);
    expect((f.dreaming as any).active.size).toBe(0);
    expect((f.dreaming as any).maintenance.size).toBe(0);
    expect(f.finishedMaintenance).toEqual([{ runId: firstResult.runId, state: 'failed' }]);
    const savedRun = f.runs.get(firstResult.runId);
    expect(savedRun).toMatchObject({ state: 'failed', error: expect.stringContaining('dreaming_timeout') });
    expect(firstHandle!.session.snapshotEvents().some(e =>
      e.type === 'user/message'
      && (e.data as any).source?.channel === 'dreaming-receipt'
      && JSON.stringify(e.data).includes('dreaming_timeout'),
    )).toBe(true);
    const owner = f.owners.get(Buffer.from('a').toString('base64url'));
    expect(owner.failures).toBe(1);
    expect(typeof owner.retryAt).toBe('number');
    expect((await f.dreaming.nightlyStatus('a')).failures).toBe(1);

    const preparedAfter = await barrier.prepare('update-after-timeout');
    expect(preparedAfter).toEqual({ ready: true });
    await barrier.release('update-after-timeout');

    // Second run executes cleanly on the same Dreaming instance (followup clears scratch.tmp).
    const secondResult = await f.dreaming.start(f.parent, false) as { accepted: boolean; state: string };
    expect(secondResult.state).toBe('completed');
    expect(attempt).toBe(2);
    expect(secondHandle!.wasDisposed()).toBe(true);
    expect(f.dreaming.busy).toBe(false);
  });

  it('force-settles when outer execution ignores AbortSignal and does not evict a newer run on late resolution', async () => {
    let callCount = 0;
    let releaseFirstCall!: () => void;
    const f = await makeFixture({
      timeoutMs: 400,
      abortGraceMs: 40,
      productCall: async (_method, _payload, opts) => {
        callCount++;
        if (callCount === 1) {
          // Ignore opts.signal completely!
          await new Promise<void>(resolve => { releaseFirstCall = resolve; });
          return {};
        }
        return {};
      },
    });
    f.config.personal = { bindingId: 'b1', ownerId: 'owner', conversationId: 'own', epoch: 1 };
    f.owners.set(Buffer.from('a').toString('base64url'), {
      protocol: 2,
      activationAt: 0,
      streams: { 'root-a': { baseline: -1, cursor: -1 } },
      integrated: {},
      rotation: 0,
      failures: 0,
    });

    const first = await f.dreaming.start(f.parent, false) as { accepted: boolean; state: string; reason?: string };
    expect(first).toMatchObject({
      accepted: false,
      state: 'failed',
      reason: expect.stringContaining('dreaming_timeout'),
    });
    expect(f.dreaming.busy).toBe(false);
    expect((f.dreaming as any).active.size).toBe(0);
    expect((f.dreaming as any).maintenance.size).toBe(0);
    expect(f.owners.get(Buffer.from('a').toString('base64url')).failures).toBe(1);
    expect(f.warnings.some(w => w.includes('force-settled'))).toBe(true);

    // Start a newer run and resolve the stalled first call while the newer run is active.
    const secondPromise = f.dreaming.start(f.parent, false);
    releaseFirstCall();
    const second = await secondPromise as { reason?: string };
    expect(second.reason).toBe('no_eligible_increment');
    expect(f.dreaming.busy).toBe(false);
    expect(f.owners.get(Buffer.from('a').toString('base64url')).failures).toBe(0);
  });

  it('does not trigger false timeout or leak timers on normal completion or manual abort', async () => {
    vi.useFakeTimers();
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    let now = 1_000;
    let releaseCall!: () => void;
    let callCount = 0;
    const f = await makeFixture({
      timeoutMs: 60_000,
      nowMs: () => now,
      productCall: async (_method, _payload, opts) => {
        callCount++;
        if (callCount === 1) return {};
        return new Promise((_resolve, reject) => {
          const onAbort = () => reject(new Error('manual abort'));
          opts.signal.addEventListener('abort', onAbort, { once: true });
          releaseCall = () => {
            opts.signal.removeEventListener('abort', onAbort);
            reject(new Error('late'));
          };
        });
      },
    });
    f.config.personal = { bindingId: 'b1', ownerId: 'owner', conversationId: 'own', epoch: 1 };
    f.owners.set(Buffer.from('a').toString('base64url'), {
      protocol: 2,
      activationAt: 0,
      streams: { 'root-a': { baseline: -1, cursor: -1 } },
      integrated: {},
      rotation: 0,
      failures: 0,
    });

    const normal = await f.dreaming.start(f.parent, false);
    expect(normal).toMatchObject({ reason: 'no_eligible_increment' });
    expect(clearTimeoutSpy).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(f.warnings).toHaveLength(0);

    // Manual abort via stopAgent must not trigger dreaming_timeout or leave dangling timers.
    const manualPromise = f.dreaming.start(f.parent, false);
    await vi.waitFor(() => expect(callCount).toBe(2));
    await f.dreaming.stopAgent('a');
    const manualResult = await manualPromise as { state: string; reason?: string };
    expect(manualResult.state).toBe('failed');
    expect(manualResult.reason).not.toContain('dreaming_timeout');
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(f.warnings).toHaveLength(0);
    releaseCall?.();
  });

  it('keeps forceSettle result ownership when handle.dispose() hangs and preserves partial state when receipts are saved', async () => {
    let firstHandle: ReturnType<typeof makeFakeAgentHandle> | undefined;
    let releaseSlowSaveOwner!: () => void;
    let saveOwnerCalls = 0;
    const f = await makeFixture({
      timeoutMs: 200,
      abortGraceMs: 40,
      agentCreate: async sessionId => {
        firstHandle = makeFakeAgentHandle({ sessionId, cwd: f.workspace, hangIdle: true, disposeHang: true });
        return firstHandle.handle;
      },
    });
    const origSaveOwner = (f.dreaming as any).saveOwner.bind(f.dreaming);
    vi.spyOn(f.dreaming as any, 'saveOwner').mockImplementation(async (...args: any[]) => {
      saveOwnerCalls++;
      // Slow down forceSettle's saveOwner so execute() hits `if (work.finalized) return` while forceSettle awaits!
      if (saveOwnerCalls === 3) {
        await new Promise<void>(resolve => { releaseSlowSaveOwner = resolve; });
      }
      return origSaveOwner(...args);
    });
    f.owners.set(Buffer.from('a').toString('base64url'), {
      protocol: 2,
      activationAt: 0,
      streams: { 'root-a': { baseline: -1, cursor: -1 } },
      integrated: {},
      rotation: 0,
      failures: 0,
    });
    await writeFile(join(f.library.root, 'scratch.tmp'), 'dirty');

    const runPromise = f.dreaming.start(f.parent, false);
    await expect.poll(() => Boolean(firstHandle)).toBe(true);
    // Simulate a saved receipt recorded before timeout to confirm partial state is preserved.
    const activeWork = (f.dreaming as any).active.get('a');
    activeWork.run.receipts = [{ path: 'MEMORY.md', saved: true, versionRecorded: true }];
    await expect.poll(() => Boolean(releaseSlowSaveOwner), { timeout: 5_000 }).toBe(true);
    releaseSlowSaveOwner();

    const result = await runPromise as { accepted: boolean; runId: string; state: string; reason?: string; summary?: string };
    expect(result).toMatchObject({
      accepted: true,
      state: 'partial',
      reason: 'dreaming_timeout',
    });
    expect(result.summary).toContain('dreaming_timeout');
    expect(f.dreaming.busy).toBe(false);
    expect((f.dreaming as any).active.size).toBe(0);
    expect((f.dreaming as any).maintenance.size).toBe(0);
    expect(f.finishedMaintenance).toEqual([{ runId: result.runId, state: 'failed' }]);
  });

  it('prevents double-finalization when extract() completes after forceSettle and prevents maintenance leaks when create() throws late', async () => {
    const f = await makeFixture({
      timeoutMs: 80,
      abortGraceMs: 40,
      agentCreate: async () => {
        await new Promise(resolve => setTimeout(resolve, 260));
        throw new Error('late create failure');
      },
    });
    f.owners.set(Buffer.from('a').toString('base64url'), {
      protocol: 2,
      activationAt: 0,
      streams: { 'root-a': { baseline: -1, cursor: -1 } },
      integrated: {},
      rotation: 0,
      failures: 0,
    });
    await writeFile(join(f.library.root, 'scratch.tmp'), 'dirty');

    const result = await f.dreaming.start(f.parent, false) as { state: string; reason?: string; runId: string };
    expect(result).toMatchObject({ state: 'failed', reason: 'dreaming_timeout' });
    expect(f.dreaming.busy).toBe(false);
    expect((f.dreaming as any).maintenance.size).toBe(0);
    // Wait past the late agentCreate rejection to verify no maintenance leak or unhandled rejection occurs.
    await new Promise(resolve => setTimeout(resolve, 220));
    expect((f.dreaming as any).maintenance.size).toBe(0);
    expect(f.runs.get(result.runId)?.state).toBe('failed');
  });

  it('finalizes a timed-out extract() child run once without overwriting it as completed', async () => {
    const f = await makeFixture({ timeoutMs: 80, abortGraceMs: 40 });
    const childWork: any = {
      automatic: false,
      controller: new AbortController(),
      promise: Promise.resolve(),
      maintenanceIds: new Set<string>(),
      runPublished: false,
      finalized: false,
    };
    const childRun: any = {
      id: 'extract-child-1',
      agentId: 'a',
      rootSessionId: 'root-a',
      mode: 'manual',
      stage: 'extract',
      cycleId: 'c1',
      state: 'running',
      at: Date.now(),
      generation: 0,
      directory: join(f.workspace, 'extract-dir'),
      target: { roots: {}, children: {}, blocked: [], generation: 0, activationAt: 0 },
      batch: { id: 'extract-child-1', units: [], ranges: [], blocked: [], filtered: 0, inputTokens: 0 },
      summaries: [],
      receipts: [],
    };
    const owner = {
      protocol: 2,
      activationAt: 0,
      streams: { 'root-a': { baseline: -1, cursor: -1 } },
      integrated: {},
      rotation: 0,
      failures: 0,
    };
    f.owners.set(Buffer.from('a').toString('base64url'), owner);
    let releaseModel!: () => void;
    const saveRunSpy = vi.spyOn(f.dreaming as any, 'saveRun');
    const modelSpy = vi.spyOn(f.dreaming as any, 'model').mockImplementation(async () => {
      await new Promise<void>(resolve => { releaseModel = resolve; });
      return { rollout_summary: 'late summary', rollout_slug: 'late' };
    });
    const activeExtract = (f.dreaming as any).extract(
      f.parent,
      f.config,
      childWork,
      childRun,
      f.library,
      owner,
      { sessionId: 'child-s', rootSessionId: 'root-a', baseline: -1, through: 0, sourceVersion: 'v1', text: 'x', events: [], inheritedEvents: [], omitted: 0 },
    );
    await expect.poll(() => Boolean(releaseModel)).toBe(true);
    // Simulate forceSettle marking childWork finalized while extract is still awaiting model().
    childWork.runPublished = true;
    childWork.finalized = true;
    childRun.state = 'failed';
    childWork.controller.abort(new Error('dreaming_timeout: Dreaming exceeded 80ms total timeout'));
    releaseModel();
    await expect(activeExtract).rejects.toThrow('dreaming_timeout');
    expect(childRun.state).toBe('failed');
    expect(saveRunSpy).toHaveBeenCalledTimes(1); // Only initial save before model(), never overwritten as completed.
    expect(modelSpy).toHaveBeenCalledTimes(1);
  });
});
