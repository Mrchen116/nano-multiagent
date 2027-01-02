import {
  isCustomAcpWorkerRuntime,
  isExternalCliMainRuntime,
  inheritedWorkerRuntime,
  type AgentConfiguration,
  type WorkerRuntimeCatalogItem,
  type ExternalCliMainRuntime,
  type ResolvedAcpWorkerLaunchConfig,
} from '@nano/product-contracts';
import { resolveWorkerDispatch, resolveWorkerModelForRuntime } from '../drivers/policy.js';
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

/**
 * Resolve current grants and defaults for a new CLI worker.
 * Store only the caller's choices so policy changes invalidate warm drivers.
 */
export function resolveCliWorkerSelection(
  config: AgentConfiguration,
  catalog: readonly WorkerRuntimeCatalogItem[] | undefined,
  requested: { runtime?: string; model?: string; reasoningEffort?: string },
) {
  // A received empty catalog revokes every grant. Only an absent catalog uses the legacy config.
  const external = catalog?.filter(row => row.runtime !== 'dsh');
  const enabled = (external
    ? external.filter(row => row.enabled).map(row => row.runtime)
    : config.workerRuntimes ?? (config.workerRuntime ? [config.workerRuntime] : [])
  ).filter(isExternalCliMainRuntime);
  const preferred = inheritedWorkerRuntime(enabled, config.mainRuntime ?? 'dsh');
  if (!preferred) {
    return { ok: false as const, code: 'worker_runtime_not_allowed' as const,
      message: 'No external CLI worker runtime is available on this node.', available_workers: [] };
  }
  const current = {
    ...config,
    workerRuntimes: enabled,
    workerPolicy: config.workerPolicy ?? { default_runtime: preferred, allowed_runtimes: enabled },
  };
  const decision = resolveWorkerDispatch(current, external ?? [], [], requested);
  if (!decision.ok) return decision;
  if (!isExternalCliMainRuntime(decision.runtime)) throw new Error('Expected an external CLI worker.');
  return { ...decision, runtime: decision.runtime };
}

/** Build the launch/capability fingerprint used to decide warm worker reuse vs. rebuild. */
export function computeWorkerRuntimeFingerprint(params: {
  config: AgentConfiguration;
  worker: WorkerRuntimeSelectionInput;
  catalog?: readonly WorkerRuntimeCatalogItem[];
  isResume: boolean;
  hasComputerHost: boolean;
  executableOverrides?: Partial<Record<ExternalCliMainRuntime, string>>;
  resolveAcpLaunch?: (runtime: ExternalCliMainRuntime) => ResolvedAcpWorkerLaunchConfig | undefined;
}): WorkerRuntimeFingerprint {
  const { config, worker } = params;
  const acpLaunch = isCustomAcpWorkerRuntime(worker.runtime)
    ? params.resolveAcpLaunch?.(worker.runtime)
    : undefined;
  // A continuation retains the assigned runtime, while model restrictions still apply.
  const request = { runtime: worker.runtime, model: worker.requestedModel, reasoningEffort: worker.requestedReasoningEffort };
  const selection = params.isResume
    ? resolveWorkerModelForRuntime(config, params.catalog ?? [], [], worker.runtime, request)
    : resolveCliWorkerSelection(config, params.catalog, request);
  if (!selection.ok) throw new Error(JSON.stringify(selection));
  const { cliModel: model, cliReasoningEffort: reasoningEffort } = selection;
  const hasComputer = Boolean(params.hasComputerHost && config.toolAllowlist?.includes('computer_use'));
  return {
    hasThread: worker.hasThread,
    hasComputer,
    model,
    resolvedModel: selection.resolvedModel,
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
