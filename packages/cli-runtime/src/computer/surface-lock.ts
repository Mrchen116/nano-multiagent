import { randomUUID } from 'node:crypto';

export type ComputerSurface = 'browser' | 'desktop';

interface Waiter {
  signal?: AbortSignal;
  resolve: (lease: SurfaceLockLease) => void;
  reject: (error: unknown) => void;
  onAbort?: () => void;
}

interface SurfaceQueue {
  holderLeaseId: string | null;
  waiters: Waiter[];
}

export interface SurfaceLockLease {
  leaseId: string;
  surface: ComputerSurface;
  release: () => void;
}

/**
 * Node-authoritative FIFO surface mutex shared across DSH partitions (via reverse host RPC)
 * and in-process `CliMainRuntime` agents so concurrent `browser` / `desktop` actions never clash.
 */
export class NodeSurfaceLockCoordinator {
  private readonly queues: Record<ComputerSurface, SurfaceQueue> = {
    browser: { holderLeaseId: null, waiters: [] },
    desktop: { holderLeaseId: null, waiters: [] },
  };
  private readonly activeLeases = new Map<string, () => void>();

  /**
   * Acquire exclusive access to a computer surface in strict FIFO order.
   *
   * Args:
   *   surface: Target shared surface (`browser` or `desktop`).
   *   signal: Optional abort signal to cancel waiting before acquisition.
   * Returns:
   *   Lease containing an idempotent `release()` handle and opaque `leaseId`.
   */
  acquire(surface: ComputerSurface, signal?: AbortSignal): Promise<SurfaceLockLease> {
    if (signal?.aborted) {
      return Promise.reject(signal.reason ?? new Error('Computer surface lock acquisition aborted'));
    }
    const queue = this.queues[surface];
    if (queue.holderLeaseId === null) {
      return Promise.resolve(this.issueLease(surface));
    }
    return new Promise<SurfaceLockLease>((resolve, reject) => {
      const waiter: Waiter = { signal, resolve, reject };
      if (signal) {
        waiter.onAbort = () => {
          const idx = queue.waiters.indexOf(waiter);
          if (idx >= 0) queue.waiters.splice(idx, 1);
          reject(signal.reason ?? new Error('Computer surface lock acquisition aborted'));
        };
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }
      queue.waiters.push(waiter);
    });
  }

  /**
   * Release a previously acquired lease by its opaque lease ID (used by reverse host RPC callers).
   *
   * Args:
   *   leaseId: Lease identifier returned from `acquire()`.
   * Returns:
   *   True if an active lease was released, false if already released or unknown.
   */
  releaseById(leaseId: string): boolean {
    const fn = this.activeLeases.get(leaseId);
    if (!fn) return false;
    fn();
    return true;
  }

  /**
   * Check whether a surface is currently locked.
   *
   * Args:
   *   surface: Target surface name.
   * Returns:
   *   True while held by an active lease.
   */
  isLocked(surface: ComputerSurface): boolean {
    return this.queues[surface].holderLeaseId !== null;
  }

  private issueLease(surface: ComputerSurface): SurfaceLockLease {
    const queue = this.queues[surface];
    const leaseId = randomUUID();
    queue.holderLeaseId = leaseId;
    let released = false;

    const release = () => {
      if (released) return;
      released = true;
      this.activeLeases.delete(leaseId);
      if (queue.holderLeaseId !== leaseId) return;

      while (queue.waiters.length > 0) {
        const next = queue.waiters.shift()!;
        if (next.signal && next.onAbort) {
          next.signal.removeEventListener('abort', next.onAbort);
        }
        if (next.signal?.aborted) {
          next.reject(next.signal.reason ?? new Error('Computer surface lock acquisition aborted'));
          continue;
        }
        const nextLease = this.issueLease(surface);
        next.resolve(nextLease);
        return;
      }
      queue.holderLeaseId = null;
    };

    this.activeLeases.set(leaseId, release);
    return { leaseId, surface, release };
  }
}
