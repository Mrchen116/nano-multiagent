import { ensureDesktopDriverRunning, isSupportedDesktopPlatform } from '@nano/cli-runtime';
import type { NodeStore } from '@nano/personal-assistant';
import type { AgentConfiguration } from '@nano/product-contracts';

export interface DesktopControlBootRecoveryOptions {
  agents: readonly AgentConfiguration[];
  store: Pick<NodeStore, 'lifecycle'>;
  stopping: () => boolean;
  reportError: (error: unknown) => void;
  ensureDriver?: typeof ensureDesktopDriverRunning;
  retryDelayMs?: number;
}

/** Return true when at least one non-disabled agent on this node has Computer Use enabled. */
export function hasActiveComputerUseAgent(
  agents: readonly AgentConfiguration[],
  store: Pick<NodeStore, 'lifecycle'>,
): boolean {
  return agents.some(
    (agent) =>
      agent.features?.computer_use === true &&
      store.lifecycle.snapshot(agent.agentId)?.desired !== 'disabled',
  );
}

/** Silently recover the macOS or Windows desktop control component on node cold start / reboot. */
export function scheduleDesktopControlBootRecovery(options: DesktopControlBootRecoveryOptions): () => void {
  if (!isSupportedDesktopPlatform()) return () => {};
  if (!hasActiveComputerUseAgent(options.agents, options.store)) return () => {};

  const controller = new AbortController();
  const ensure = options.ensureDriver ?? ensureDesktopDriverRunning;
  const retryDelayMs = options.retryDelayMs ?? 3_000;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  const attempt = async (retryOnFailure: boolean): Promise<void> => {
    if (options.stopping() || controller.signal.aborted) return;
    try {
      const result = await ensure(controller.signal, { timeoutMs: 3_500 });
      if (!result.status.available && retryOnFailure && !options.stopping() && !controller.signal.aborted) {
        retryTimer = setTimeout(() => {
          void attempt(false);
        }, retryDelayMs);
        retryTimer.unref?.();
      }
    } catch (error) {
      if (!controller.signal.aborted && !options.stopping()) {
        options.reportError(error);
      }
    }
  };

  void attempt(true);

  return () => {
    if (retryTimer) clearTimeout(retryTimer);
    controller.abort();
  };
}
