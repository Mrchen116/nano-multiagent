import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RecoveryRetry } from '../src/recovery-retry.js';
import { createRuntimeRecovery } from '../src/runtime-recovery.js';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
});

it('keeps the first deadline and a single unreferenced timer without spending a second backoff step', async () => {
  const retry = new RecoveryRetry();
  const first = vi.fn();
  const duplicate = vi.fn();
  const timer = vi.spyOn(globalThis, 'setTimeout');
  try {
    retry.schedule(first);
    expect(timer.mock.results[0].value.hasRef()).toBe(false);
    await vi.advanceTimersByTimeAsync(250);
    retry.schedule(duplicate);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(750);
    expect(first).toHaveBeenCalledOnce();
    expect(duplicate).not.toHaveBeenCalled();
    retry.schedule(first);
    await vi.advanceTimersByTimeAsync(1999);
    expect(first).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(first).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    timer.mockRestore();
    retry.cancel();
  }
});

function fixture() {
  const flags = { updating: false, stopping: false };
  const reportError = vi.fn();
  const admitted = vi.fn(async (run: () => Promise<void>) => run());
  const recovery = createRuntimeRecovery({
    connection: {},
    paRuntime: {},
    admitted,
    reportError,
    updating: () => flags.updating,
  } as unknown as Parameters<typeof createRuntimeRecovery>[0]);
  return { recovery, flags, admitted, reportError, current: () => !flags.stopping };
}

it('starts in a microtask, keeps one wait per generation and still recovers after repeated capped delays', async () => {
  const { recovery, admitted, reportError, current } = fixture();
  const delays = [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000];
  const restore = vi.fn(async () => {});
  const failure = new Error('dependency unavailable');
  for (const _ of delays) restore.mockRejectedValueOnce(failure);

  const start = () => recovery.recoverAfterReady('partition:ordinary:a', 'p1:r1', current, restore);
  start();
  start();
  expect(admitted).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(0);

  for (const [i, delay] of delays.entries()) {
    start();
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(restore).toHaveBeenCalledTimes(i + 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(restore).toHaveBeenCalledTimes(i + 2);
  }
  start();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(reportError.mock.calls).toEqual(delays.map(() => [failure]));
  expect(admitted).toHaveBeenCalledTimes(9);
  expect(vi.getTimerCount()).toBe(0);
});

it('defers admission during an update, resumes once and retains the next delay', async () => {
  const { recovery, flags, current } = fixture();
  const restore = vi.fn(async () => {}).mockRejectedValueOnce('one').mockRejectedValueOnce('two');
  recovery.recoverAfterReady('relay-registration', '1', current, restore);
  await vi.advanceTimersByTimeAsync(0);
  flags.updating = true;
  await vi.advanceTimersByTimeAsync(120_000);
  expect(restore).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
  flags.updating = false;
  recovery.resume();
  recovery.resume();
  await vi.advanceTimersByTimeAsync(1999);
  expect(restore).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(restore).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
});

it('replaces a single key without disturbing a peer or inheriting the old delay', async () => {
  const { recovery, current } = fixture();
  const old = vi.fn(async () => {}).mockRejectedValue('old');
  const peer = vi.fn(async () => {}).mockRejectedValueOnce('peer');
  const fresh = vi.fn(async () => {}).mockRejectedValueOnce('fresh');
  recovery.recoverAfterReady('a', '1', current, old);
  await vi.advanceTimersByTimeAsync(1000);
  recovery.recoverAfterReady('b', '1', current, peer);
  await vi.advanceTimersByTimeAsync(500);
  recovery.recoverAfterReady('a', '2', current, fresh);
  await vi.advanceTimersByTimeAsync(500);
  expect(vi.getTimerCount()).toBe(1);
  expect(peer).toHaveBeenCalledTimes(2);
  expect(fresh).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(500);
  expect(fresh).toHaveBeenCalledTimes(2);
  expect(old).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it('cancels pending timers at stop but drains admitted recovery before finishing', async () => {
  const { recovery, flags, current, reportError } = fixture();
  const pending = Promise.withResolvers<void>();
  const waiting = vi.fn(async () => {}).mockRejectedValue('waiting');
  const deferred = vi.fn(async () => {});
  recovery.recoverAfterReady('running', '1', current, () => pending.promise);
  recovery.recoverAfterReady('waiting', '1', current, waiting);
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(1);
  flags.updating = true;
  recovery.recoverAfterReady('paused', '1', current, deferred);
  await vi.advanceTimersByTimeAsync(0);
  flags.stopping = true;
  recovery.cancelTimers();
  expect(vi.getTimerCount()).toBe(0);
  flags.updating = false;
  recovery.resume();
  const done = vi.fn();
  const drain = recovery.settle().then(done);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(done).not.toHaveBeenCalled();
  pending.reject('stopped');
  await drain;
  expect(reportError.mock.calls).toEqual([['waiting'], ['stopped']]);
  expect(vi.getTimerCount()).toBe(0);
  expect(waiting).toHaveBeenCalledOnce();
  expect(deferred).not.toHaveBeenCalled();
});
