import { afterEach, describe, expect, it, vi } from 'vitest';
import { CliProcess } from '../src/drivers/cli-process.js';

const spawnedPids: number[] = [];

function spawnLongLivedProcess(options: {
  closeTimeoutMs?: number;
  terminateTree: (pid: number) => Promise<void>;
}) {
  const proc = new CliProcess(
    process.execPath,
    ['-e', 'process.stdin.resume(); setInterval(() => {}, 10_000);'],
    process.cwd(),
    {
      closeTimeoutMs: options.closeTimeoutMs,
      terminateTree: options.terminateTree,
      onSpawn: spawned => {
        const pid = (spawned as unknown as { child?: { pid?: number } }).child?.pid;
        if (pid) spawnedPids.push(pid);
      },
    },
  );
  return proc;
}

afterEach(() => {
  while (spawnedPids.length) {
    const pid = spawnedPids.pop()!;
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already exited.
    }
  }
});

describe('CliProcess.close() retry semantics', () => {
  it('clears in-flight closing after a close timeout while keeping ended=true, allowing a real retry to reap the process', async () => {
    let attempts = 0;
    const proc = spawnLongLivedProcess({
      closeTimeoutMs: 80,
      terminateTree: async pid => {
        attempts += 1;
        if (attempts === 1) {
          // Simulate a hung teardown attempt that exceeds closeTimeoutMs.
          await new Promise<void>(() => {});
        }
        process.kill(pid, 'SIGKILL');
      },
    });

    await expect(proc.close()).rejects.toThrow(/Timed out waiting for CLI process to close/);
    expect(attempts).toBe(1);
    expect(proc.ended).toBe(true);
    await expect(proc.write({ ping: 1 })).rejects.toThrow(/closing/i);

    await expect(proc.close()).resolves.toBeUndefined();
    expect(attempts).toBe(2);
    expect(proc.ended).toBe(true);
    expect(proc.exited).toBe(true);

    // Subsequent close() calls after confirmed teardown stay idempotent and do not re-invoke terminateTree.
    await expect(proc.close()).resolves.toBeUndefined();
    expect(attempts).toBe(2);
  });

  it('retries terminateTree after a synchronous/async termination error instead of permanently caching the rejection', async () => {
    let attempts = 0;
    const proc = spawnLongLivedProcess({
      closeTimeoutMs: 1_000,
      terminateTree: async pid => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('transient taskkill access denied');
        }
        process.kill(pid, 'SIGKILL');
      },
    });

    await expect(proc.close()).rejects.toThrow('transient taskkill access denied');
    expect(attempts).toBe(1);
    expect(proc.ended).toBe(true);
    await expect(proc.write({ ping: 2 })).rejects.toThrow(/closing/i);

    await expect(proc.close()).resolves.toBeUndefined();
    expect(attempts).toBe(2);
    expect(proc.exited).toBe(true);
  });

  it('resolves cleanly on retry when the child exits between a failed close() and the retry without firing onExit', async () => {
    let attempts = 0;
    let capturedPid: number | undefined;
    const onExit = vi.fn();

    const proc = spawnLongLivedProcess({
      closeTimeoutMs: 1_000,
      terminateTree: async pid => {
        attempts += 1;
        capturedPid = pid;
        if (attempts === 1) {
          throw new Error('initial kill failed');
        }
      },
    });
    proc.onExit = onExit;

    await expect(proc.close()).rejects.toThrow('initial kill failed');
    expect(attempts).toBe(1);
    expect(proc.ended).toBe(true);
    expect(capturedPid).toBeDefined();

    // Child exits on its own before the caller retries close().
    process.kill(capturedPid!, 'SIGKILL');
    await vi.waitFor(() => expect(proc.exited).toBe(true), { timeout: 3_000 });

    await expect(proc.close()).resolves.toBeUndefined();
    expect(attempts).toBe(1);
    expect(onExit).not.toHaveBeenCalled();
  });
});
