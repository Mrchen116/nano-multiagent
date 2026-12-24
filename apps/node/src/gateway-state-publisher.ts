import type { NodeRelease } from "@nano/product-contracts";

export interface GatewayState {
  pid: number;
  config_path: string;
  process_start: string;
  ready: boolean;
  runtime_pid?: number;
  connected?: boolean;
  entry?: string;
  node_exec?: string;
  desktop_managed?: boolean;
  desktop_proxy_generation?: string;
  release?: NodeRelease;
}

/** Publish Gateway transitions in invocation order for one runtime lease.
 *
 * Args:
 *   state: Initial state owned by this lease.
 *   write: Atomically persist one snapshot.
 *   release: Remove owned state and release the process lock.
 *
 * Returns:
 *   Lifecycle callbacks that drain queued writes before releasing ownership.
 */
export function gatewayStatePublisher(
  state: GatewayState,
  write: (snapshot: GatewayState) => Promise<void>,
  release: () => Promise<void>,
) {
  // Relay notifications can overlap runtime transitions. Atomic renames
  // protect individual files but do not order snapshots within a lease.
  let pending = Promise.resolve();
  let closing = false;
  function publish() {
    if (closing) return pending;
    const snapshot = { ...state };
    const result = pending.then(() => write(snapshot));
    // Report this failure to its caller without poisoning later transitions.
    pending = result.catch(() => {});
    return result;
  }
  return {
    async ready(runtimePid: number) {
      state.ready = true;
      state.runtime_pid = runtimePid;
      await publish();
    },
    async connected(connected: boolean) {
      state.connected = connected;
      await publish();
    },
    async unavailable() {
      state.ready = false;
      delete state.runtime_pid;
      await publish();
    },
    async close() {
      closing = true;
      await pending;
      await release();
    },
  };
}
