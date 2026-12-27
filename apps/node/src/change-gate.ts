import type { RuntimePartitions } from './runtime-partitions.js';

/** Coordinate admission for updates and LAN moves across all Node runtimes. */
export function createChangeGate(options: {
  runtime: RuntimePartitions;
  busy(): boolean;
  stopping(): boolean;
  events: { pauseAll(): Promise<void>; resumeAll(): Promise<void> };
  resumeRecovery(): void;
  admitted(action: () => Promise<void>): Promise<void>;
  recover(): Promise<void>;
}) {
  let holding: string | undefined;
  return {
    updating: () => Boolean(holding),
    async prepareChange(operationId: string, opts?: { allowUnavailablePartitions?: boolean }) {
      if (holding && holding !== operationId) return false;
      holding = operationId;
      const allowUnavailable = opts?.allowUnavailablePartitions === true;
      if ((!allowUnavailable && !options.runtime.available) || options.busy()) return false;
      const result = (await options.runtime.request(
        'update.prepare',
        allowUnavailable ? { operationId, allowUnavailablePartitions: true } : { operationId },
      )) as { ready: boolean };
      const ready = result.ready && !options.busy();
      if (ready) await options.events.pauseAll();
      return ready;
    },
    async resumeChange(operationId: string) {
      if (holding && holding !== operationId) return;
      try {
        // Each surviving partition can still hold this operation's barrier.
        await options.runtime.request('update.release', { operationId });
      } finally {
        if (holding === operationId) holding = undefined;
      }
      // A stale release may have been in flight when a new operation started.
      if (holding) return;
      options.resumeRecovery();
      if (options.stopping()) return;
      await options.admitted(async () => {
        if (options.runtime.available) await options.recover();
        await options.events.resumeAll();
      });
    },
  };
}
