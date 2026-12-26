import {
  isCustomAcpWorkerRuntime,
  isExternalCliMainRuntime,
  type AgentConfiguration,
  type ExternalCliMainRuntime,
  type ResolvedAcpWorkerLaunchConfig,
} from '@nano/product-contracts';
import { hashAcpLaunchSignature, type WorkerRuntimeFingerprint } from './worker-warm-pool.js';

export interface WorkerRuntimeSelectionInput {
  runtime: ExternalCliMainRuntime;
  requestedModel?: string;
  requestedReasoningEffort?: string;
  hasThread: boolean;
}

export interface SyncableAcpWorker {
  runtime: ExternalCliMainRuntime;
  state: 'starting' | 'running' | 'completed' | 'interrupted' | 'failed';
  runtimeFingerprint?: WorkerRuntimeFingerprint;
  configDirty?: boolean;
  driver?: unknown;
  bridge?: unknown;
}

/** Resolve an allowed external CLI worker runtime against the agent's worker policy and node catalog. */
export function resolveAllowedWorkerRuntime(
  config: AgentConfiguration,
  requested?: string,
): ExternalCliMainRuntime {
  const policy = config.workerPolicy;
  const nodeEnabled = (config.workerRuntimes ?? []).filter(
    (rt): rt is ExternalCliMainRuntime => rt !== 'dsh',
  );
  const allowed = policy
    ? policy.allowed_runtimes.filter((rt): rt is ExternalCliMainRuntime => rt !== 'dsh')
    : nodeEnabled;
  if (requested === 'dsh') {
    throw new Error('External CLI main agents cannot delegate to DSH workers.');
  }
  if (requested) {
    if (!isExternalCliMainRuntime(requested)) {
      throw new Error(`Unsupported worker runtime: ${requested}`);
    }
    if (allowed.length > 0 && !allowed.includes(requested)) {
      throw new Error(`Worker runtime "${requested}" is not allowed by worker_policy.`);
    }
    return requested;
  }
  if (policy?.default_runtime && policy.default_runtime !== 'dsh') {
    return policy.default_runtime;
  }
  if (config.mainRuntime && config.mainRuntime !== 'dsh' && (!allowed.length || allowed.includes(config.mainRuntime))) {
    return config.mainRuntime;
  }
  if (allowed.length > 0) return allowed[0]!;
  throw new Error('No external CLI worker runtime is available on this node.');
}

/** Build the launch/capability fingerprint used to decide warm worker reuse vs. rebuild. */
export function computeWorkerRuntimeFingerprint(params: {
  config: AgentConfiguration;
  worker: WorkerRuntimeSelectionInput;
  hasComputerHost: boolean;
  executableOverrides?: Partial<Record<ExternalCliMainRuntime, string>>;
  resolveAcpLaunch?: (runtime: ExternalCliMainRuntime) => ResolvedAcpWorkerLaunchConfig | undefined;
}): WorkerRuntimeFingerprint {
  const { config, worker } = params;
  const acpLaunch = isCustomAcpWorkerRuntime(worker.runtime)
    ? params.resolveAcpLaunch?.(worker.runtime)
    : undefined;
  const model =
    worker.requestedModel ?? config.workerPolicy?.runtime_models?.[worker.runtime]?.default_model ?? undefined;
  const reasoningEffort =
    worker.requestedReasoningEffort ??
    config.workerPolicy?.runtime_models?.[worker.runtime]?.reasoning_effort ??
    undefined;
  const hasComputer = Boolean(params.hasComputerHost && config.toolAllowlist?.includes('computer_use'));
  return {
    hasThread: worker.hasThread,
    hasComputer,
    model,
    reasoningEffort,
    acpSignature: hashAcpLaunchSignature(acpLaunch, params.executableOverrides?.[worker.runtime]),
  };
}

/** Gently invalidate warm or running custom ACP workers whose launch configuration changed. */
export function syncWorkerAcpLaunches<W extends SyncableAcpWorker>(params: {
  workers: Iterable<W>;
  executableOverrides?: Partial<Record<ExternalCliMainRuntime, string>>;
  resolveAcpLaunch?: (runtime: ExternalCliMainRuntime) => ResolvedAcpWorkerLaunchConfig | undefined;
  closeIdleWorker: (worker: W) => void;
}): void {
  for (const worker of params.workers) {
    if (!isCustomAcpWorkerRuntime(worker.runtime)) continue;
    const nextLaunch = params.resolveAcpLaunch?.(worker.runtime);
    // Only invalidate when the engine still exists with a changed launch signature; never interrupt deleted engines.
    if (!nextLaunch) continue;
    const currentSig = worker.runtimeFingerprint?.acpSignature;
    if (!currentSig) continue;
    const nextSig = hashAcpLaunchSignature(nextLaunch, params.executableOverrides?.[worker.runtime]);
    if (currentSig === nextSig) continue;
    if (worker.state === 'running' || worker.state === 'starting') {
      worker.configDirty = true;
    } else if (worker.driver || worker.bridge) {
      params.closeIdleWorker(worker);
    }
  }
}
