import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { createNodeShutdown } from '../src/node-shutdown.js';

describe('createNodeShutdown', () => {
  it('drains runtime before closing stores, waits for live children before releasing lifecycle lock, and is idempotent', async () => {
    const order: string[] = [];
    const errors: unknown[] = [];
    let exitCode: number | undefined;
    let stopping = false;
    const child = Object.assign(new EventEmitter(), {
      pid: 4242,
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
    });

    const stop = createNodeShutdown({
      isStopping: () => stopping,
      markStopping: () => {
        stopping = true;
      },
      cancelStartupAndTimers: () => order.push('cancel'),
      stopRelay: async () => {
        order.push('relay.stop');
      },
      shutdownRuntime: async () => {
        order.push('runtime.shutdown');
      },
      closeLocalBridge: async () => {
        order.push('bridge.close');
      },
      closeSubsystems: [
        () => {
          order.push('sub.ok');
        },
        () => {
          order.push('sub.fail');
          throw new Error('subsystem failure');
        },
      ],
      closeHostTools: [
        () => {
          order.push('hostTool.close');
        },
      ],
      recordStoppedAgents: async () => {
        order.push('agents.stopped');
      },
      closeStores: [
        () => {
          order.push('store.close');
          setTimeout(() => {
            child.exitCode = 0;
            child.emit('exit');
          }, 15);
        },
      ],
      activeChildProcesses: () => [child],
      closeLifecycle: () => {
        order.push('lifecycle.close');
      },
      reportError: (err) => errors.push(err),
      setExitCode: (code) => {
        exitCode = code;
      },
    });

    await Promise.all([stop(), stop()]);
    expect(errors).toHaveLength(1);
    expect(exitCode).toBe(1);
    expect(order[0]).toBe('cancel');
    expect(order.indexOf('runtime.shutdown')).toBeLessThan(order.indexOf('agents.stopped'));
    expect(order.indexOf('agents.stopped')).toBeLessThan(order.indexOf('store.close'));
    expect(order.at(-1)).toBe('lifecycle.close');
  });
});
