import { describe, expect, it } from 'vitest';
import { inspectionTimeouts } from '../src/configuration-rpc.js';

describe('inspectionTimeouts', () => {
  it('bounds Windows cold-start fallback to 3 minutes and resident hits to 30 seconds', () => {
    const win = inspectionTimeouts(true);
    expect(win.residentMs).toBe(30_000);
    expect(win.startupMs + win.managedWorkerMs).toBe(180_000);
    expect(win.workerMs).toBe(30_000);
    expect(win.cleanupMs).toBe(10_000);
    expect(win.nodeMs).toBe(205_000);
    expect(win.rpcMs).toBe(210_000);
    expect(win.rpcMs).toBeGreaterThan(win.nodeMs);
  });

  it('keeps POSIX cold startup and resident budgets bounded', () => {
    const posix = inspectionTimeouts(false);
    expect(posix.startupMs).toBe(20_000);
    expect(posix.workerMs).toBe(12_000);
    expect(posix.managedWorkerMs).toBe(12_000);
    expect(posix.residentMs).toBe(15_000);
    expect(posix.cleanupMs).toBe(500);
    expect(posix.nodeMs).toBe(33_000);
    expect(posix.rpcMs).toBe(34_000);
    expect(posix.rpcMs).toBeGreaterThan(posix.nodeMs);
  });
});
