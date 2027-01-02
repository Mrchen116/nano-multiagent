import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import {
  consolidationPrompt,
  createMacOsSleepInhibitor,
  DEFAULT_SLEEP_JUMP_THRESHOLD_MS,
  detectSleepJump,
} from '../src/index.js';

class FakeChildProcess extends EventEmitter {
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  unrefCalls = 0;
  killSignals: Array<NodeJS.Signals | number | undefined> = [];

  unref() {
    this.unrefCalls++;
    return this;
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killed = true;
    this.killSignals.push(signal);
    this.signalCode = typeof signal === 'string' ? signal : 'SIGTERM';
    this.emit('exit', null, this.signalCode);
    return true;
  }
}

describe('macOS Dreaming sleep inhibitor', () => {
  it('ref-counts overlapping assertions on darwin, unrefs caffeinate, and terminates cleanly without leaking', () => {
    const children: FakeChildProcess[] = [];
    const spawnFn = vi.fn((_cmd: string, _args: readonly string[], _opts: unknown) => {
      const child = new FakeChildProcess();
      children.push(child);
      return child as unknown as ChildProcess;
    });

    const inhibitor = createMacOsSleepInhibitor({
      platform: 'darwin',
      pid: 4242,
      executable: '/usr/bin/caffeinate',
      exists: () => true,
      spawnFn,
    });

    const releaseFirst = inhibitor.acquire();
    expect(inhibitor.activeCount).toBe(1);
    expect(spawnFn).toHaveBeenCalledTimes(1);
    expect(spawnFn).toHaveBeenCalledWith('/usr/bin/caffeinate', ['-i', '-w', '4242'], {
      stdio: 'ignore',
      detached: false,
    });
    expect(children[0]!.unrefCalls).toBe(1);

    const releaseSecond = inhibitor.acquire();
    expect(inhibitor.activeCount).toBe(2);
    expect(spawnFn).toHaveBeenCalledTimes(1);

    // Releasing the first handle (even twice) must not kill caffeinate while the second is active.
    releaseFirst();
    releaseFirst();
    expect(inhibitor.activeCount).toBe(1);
    expect(children[0]!.killed).toBe(false);

    // Releasing the final handle kills caffeinate cleanly.
    releaseSecond();
    expect(inhibitor.activeCount).toBe(0);
    expect(children[0]!.killed).toBe(true);
    expect(children[0]!.killSignals).toEqual(['SIGTERM']);

    // Subsequent acquire spawns a fresh caffeinate child and dispose() terminates it immediately.
    const staleRelease = inhibitor.acquire();
    expect(spawnFn).toHaveBeenCalledTimes(2);
    expect(inhibitor.activeCount).toBe(1);
    inhibitor.dispose();
    expect(inhibitor.activeCount).toBe(0);
    expect(children[1]!.killed).toBe(true);

    // Late release from a pre-dispose holder must not decrement the new generation's refCount or kill its child.
    const releaseFresh = inhibitor.acquire();
    expect(spawnFn).toHaveBeenCalledTimes(3);
    expect(inhibitor.activeCount).toBe(1);
    expect(children[2]!.killed).toBe(false);
    staleRelease();
    expect(inhibitor.activeCount).toBe(1);
    expect(children[2]!.killed).toBe(false);
    releaseFresh();
    expect(inhibitor.activeCount).toBe(0);
    expect(children[2]!.killed).toBe(true);
  });

  it('acts as a safe no-op on non-darwin platforms, missing binary, or spawn errors', () => {
    const spawnFn = vi.fn();
    const linux = createMacOsSleepInhibitor({
      platform: 'linux',
      exists: () => true,
      spawnFn,
    });
    const relLinux = linux.acquire();
    expect(linux.activeCount).toBe(1);
    expect(spawnFn).not.toHaveBeenCalled();
    relLinux();
    expect(linux.activeCount).toBe(0);

    const missing = createMacOsSleepInhibitor({
      platform: 'darwin',
      exists: () => false,
      spawnFn,
    });
    const relMissing = missing.acquire();
    expect(spawnFn).not.toHaveBeenCalled();
    relMissing();

    const throwing = createMacOsSleepInhibitor({
      platform: 'darwin',
      exists: () => true,
      spawnFn: () => {
        throw new Error('ENOENT');
      },
    });
    const relThrow = throwing.acquire();
    expect(throwing.activeCount).toBe(1);
    relThrow();
    expect(throwing.activeCount).toBe(0);

    const errorChild = new FakeChildProcess();
    const asyncError = createMacOsSleepInhibitor({
      platform: 'darwin',
      exists: () => true,
      spawnFn: () => errorChild as unknown as ChildProcess,
    });
    const relErr = asyncError.acquire();
    expect(() => errorChild.emit('error', new Error('EACCES'))).not.toThrow();
    relErr();
    expect(errorChild.killed).toBe(false);
  });

  it('detects gross wall-clock sleep jumps above threshold', () => {
    expect(detectSleepJump(1_000, 1_000 + DEFAULT_SLEEP_JUMP_THRESHOLD_MS)).toBeUndefined();
    expect(detectSleepJump(1_000, 1_000 + DEFAULT_SLEEP_JUMP_THRESHOLD_MS + 1)).toBe(DEFAULT_SLEEP_JUMP_THRESHOLD_MS + 1);
    expect(detectSleepJump(10_000, 5_000)).toBeUndefined();
  });

  it('reminds Dreaming consolidation prompts to read pages in the current session before edit', () => {
    for (const role of ['personal', 'global_expert', 'single_thread_expert'] as const) {
      const prompt = consolidationPrompt(role);
      expect(prompt).toContain('call the `read` tool on an existing page in the current session before calling `edit`');
      expect(prompt).toContain('MEMORY.md');
    }
  });
});
