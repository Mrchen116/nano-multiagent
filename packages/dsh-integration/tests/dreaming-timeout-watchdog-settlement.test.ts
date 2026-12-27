import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeDreamingWatchdogFixture, makeFakeAgentHandle } from './dreaming-timeout-watchdog-fixture.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

describe('Dreaming 1h timeout watchdog settlement invariants', () => {
  it('keeps forceSettle result ownership when handle.dispose() hangs and preserves partial state when receipts are saved', async () => {
    const idle = Promise.withResolvers<void>();
    let firstHandle: ReturnType<typeof makeFakeAgentHandle> | undefined;
    let releaseSlowSaveOwner!: () => void;
    let saveOwnerCalls = 0;
    const f = await makeDreamingWatchdogFixture(cleanups, {
      timeoutMs: 200,
      abortGraceMs: 40,
      agentCreate: async sessionId => {
        firstHandle = makeFakeAgentHandle({ sessionId, cwd: f.workspace, hangIdle: true, disposeHang: true });
        const whenIdle = firstHandle.handle.agent.whenIdle;
        firstHandle.handle.agent.whenIdle = () => { idle.resolve(); return whenIdle(); };
        return firstHandle.handle;
      },
    });
    const origSaveOwner = (f.dreaming as any).saveOwner.bind(f.dreaming);
    vi.spyOn(f.dreaming as any, 'saveOwner').mockImplementation(async (...args: any[]) => {
      saveOwnerCalls++;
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
    // Start the deadline clock at the intended hang, independent of real Git startup.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const runPromise = f.dreaming.start(f.parent, false);
    await idle.promise;
    const activeWork = (f.dreaming as any).active.get('a');
    activeWork.run.receipts = [{ path: 'MEMORY.md', saved: true, versionRecorded: true }];
    await vi.advanceTimersByTimeAsync(200 + 40);
    expect(releaseSlowSaveOwner).toBeDefined();
    releaseSlowSaveOwner();
    await vi.advanceTimersByTimeAsync(80);
    expect(firstHandle!.wasDisposed()).toBe(true);
    expect(f.warnings.some(w => w.includes('force-settled'))).toBe(true);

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
    const creating = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const f = await makeDreamingWatchdogFixture(cleanups, {
      timeoutMs: 80,
      abortGraceMs: 40,
      agentCreate: async () => {
        creating.resolve();
        await release.promise;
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
    // Start the deadline clock at the intended hang, independent of real Git startup.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const execute = vi.spyOn(f.dreaming as any, 'execute');
    const run = f.dreaming.start(f.parent, false);
    await creating.promise;
    await vi.advanceTimersByTimeAsync(80 + 3 * 40);
    const result = await run as { state: string; reason?: string; runId: string };
    expect(result).toMatchObject({ state: 'failed', reason: 'dreaming_timeout' });
    expect(f.dreaming.busy).toBe(false);
    expect((f.dreaming as any).maintenance.size).toBe(0);
    expect(f.warnings.some(w => w.includes('force-settled'))).toBe(true);
    release.resolve();
    await execute.mock.results[0]!.value;
    expect(f.finishedMaintenance).toEqual([]); // create failed before startMaintenance.
    expect((f.dreaming as any).maintenance.size).toBe(0);
    expect(f.runs.get(result.runId)?.state).toBe('failed');
  });

  it('finalizes a timed-out extract() child run once without overwriting it as completed', async () => {
    const f = await makeDreamingWatchdogFixture(cleanups, { timeoutMs: 80, abortGraceMs: 40 });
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
    childWork.runPublished = true;
    childWork.finalized = true;
    childRun.state = 'failed';
    childWork.controller.abort(new Error('dreaming_timeout: Dreaming exceeded 80ms total timeout'));
    releaseModel();
    await expect(activeExtract).rejects.toThrow('dreaming_timeout');
    expect(childRun.state).toBe('failed');
    expect(saveRunSpy).toHaveBeenCalledTimes(1);
    expect(modelSpy).toHaveBeenCalledTimes(1);
  });
});
