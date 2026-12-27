import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_DREAMING_TIMEOUT_MS } from '../src/knowledge/dreaming.js';
import { UpdateBarrier } from '../src/update-barrier.js';
import { makeDreamingWatchdogFixture, makeFakeAgentHandle } from './dreaming-timeout-watchdog-fixture.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

describe('Dreaming 1h timeout watchdog', () => {
  it('defaults to 1 hour (3,600,000 ms)', () => {
    expect(DEFAULT_DREAMING_TIMEOUT_MS).toBe(60 * 60 * 1000);
  });

  it('aborts a hung whenIdle() run on timeout, records terminal state & receipt, releases locks/UpdateBarrier/nightly gate, and allows subsequent runs', async () => {
    let attempt = 0;
    const idle = Promise.withResolvers<void>();
    let firstHandle: ReturnType<typeof makeFakeAgentHandle> | undefined;
    let secondHandle: ReturnType<typeof makeFakeAgentHandle> | undefined;
    const f = await makeDreamingWatchdogFixture(cleanups, {
      timeoutMs: 500,
      abortGraceMs: 60,
      agentCreate: async sessionId => {
        attempt++;
        if (attempt === 1) {
          firstHandle = makeFakeAgentHandle({ sessionId, cwd: f.workspace, hangIdle: true });
          const whenIdle = firstHandle.handle.agent.whenIdle;
          firstHandle.handle.agent.whenIdle = () => { idle.resolve(); return whenIdle(); };
          return firstHandle.handle;
        }
        secondHandle = makeFakeAgentHandle({ sessionId, cwd: f.workspace, completeImmediately: true });
        return secondHandle.handle;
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

    const barrier = new UpdateBarrier({
      agents: () => [],
      busy: () => f.dreaming.busy,
      pause: async () => {},
      resume: async () => {},
    });

    const firstRun = f.dreaming.start(f.parent, false);
    await idle.promise;
    expect(attempt).toBe(1);
    expect(f.dreaming.busy).toBe(true);
    expect(await barrier.prepare('update-while-stuck')).toEqual({ ready: false });
    expect((await f.dreaming.nightlyStatus('a')).completed).toBe(false);

    await vi.advanceTimersByTimeAsync(500 + 60);
    const firstResult = await firstRun as { accepted: boolean; runId: string; state: string; reason?: string; summary?: string };
    expect(firstResult).toMatchObject({
      accepted: true,
      state: 'failed',
      reason: 'dreaming_timeout',
    });
    expect(firstResult.summary).toContain('dreaming_timeout');
    expect(firstHandle!.cancelReasons.some(r => r.includes('dreaming_timeout'))).toBe(true);
    expect(f.warnings.some(w => w.includes('timeout'))).toBe(true);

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

    const secondResult = await f.dreaming.start(f.parent, false) as { accepted: boolean; state: string };
    expect(secondResult.state).toBe('completed');
    expect(attempt).toBe(2);
    expect(secondHandle!.wasDisposed()).toBe(true);
    expect(f.dreaming.busy).toBe(false);
  });

  it('force-settles when outer execution ignores AbortSignal and does not evict a newer run on late resolution', async () => {
    let callCount = 0;
    let releaseFirstCall!: () => void;
    const f = await makeDreamingWatchdogFixture(cleanups, {
      timeoutMs: 400,
      abortGraceMs: 40,
      productCall: async (_method, _payload, opts) => {
        callCount++;
        if (callCount === 1) {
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
    const f = await makeDreamingWatchdogFixture(cleanups, {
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
});
