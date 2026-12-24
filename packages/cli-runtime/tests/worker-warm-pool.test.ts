import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedAcpWorkerLaunchConfig } from '@nano/product-contracts';
import {
  DEFAULT_ACP_THREAD_WORKER_IDLE_MS,
  DEFAULT_BACKGROUND_WORKER_IDLE_MS,
  DEFAULT_MAX_WARM_IDLE_WORKERS,
  DEFAULT_THREAD_WORKER_IDLE_MS,
  hashAcpLaunchSignature,
  isHeavyColdStartRuntime,
  resolveWorkerIdleTimeoutMs,
  resolveWorkerWarmPoolPolicy,
  WorkerWarmPool,
  type HostEventLedger,
  type WorkerWarmEvictionReason,
} from '../src/index.js';
import { CliWorkerWorkRecorder, type CliWorkerWorkHandle } from '../src/runtime/cli-worker-work.js';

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

describe('CliWorkerWorkRecorder sanitization, deduplicated launch recording, and work projection', () => {
  it('redacts detail payloads, deduplicates turn launches, and projects catalog/pages', () => {
    const changes: Array<Record<string, unknown>> = [];
    const onWorkChanged = vi.fn();
    const recorder = new CliWorkerWorkRecorder({
      rootSessionId: 'root-1',
      ledger: {
        recordWorkerChange: (_sid: string, entry: Record<string, unknown>) => changes.push(entry),
      } as unknown as HostEventLedger,
      onWorkChanged,
      redact: text => text.replaceAll('SECRET_VAL', '[redacted]'),
    });
    const handle: CliWorkerWorkHandle = {
      workerId: 'w-1',
      rootSessionId: 'root-1',
      label: 'Test Worker',
      runtime: 'codex',
      state: 'running',
      launchedTurns: new Set(),
      events: [],
    };

    recorder.recordDetail(handle, { turnId: 't-1', fact: { type: 'turn_started', payload: {} } }, 'call-1');
    recorder.recordDetail(handle, { turnId: 't-1', fact: { type: 'turn_started', payload: {} } }, 'call-1');
    recorder.recordDetail(
      handle,
      { turnId: 't-1', fact: { type: 'message', payload: { role: 'assistant', text: 'token=SECRET_VAL' } } },
      'call-1',
    );

    expect(changes.filter(c => c.launch !== undefined)).toHaveLength(1);
    expect(recorder.listWorkChildren([handle]).children).toEqual([
      expect.objectContaining({ id: 'w-1', throughSeq: 1, activity: 'running' }),
    ]);
    const page = recorder.workChildPage(handle, -1);
    expect(page.events).toHaveLength(1);
    expect(JSON.stringify(page.events[0])).not.toContain('SECRET_VAL');
    expect(JSON.stringify(page.events[0])).toContain('[redacted]');
    expect(recorder.workChildPage(handle, 0).events).toEqual([]);
    expect(onWorkChanged).toHaveBeenCalled();
  });
});
