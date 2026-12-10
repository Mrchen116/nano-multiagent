import {z} from 'zod';

/** Local CLI adapters covered by the shared worker conformance tests. */
export const cliWorkerRuntimes = ['codex', 'claude', 'antigravity'] as const;
export const workerRuntimes = ['dsh', ...cliWorkerRuntimes] as const;
export type WorkerRuntime = (typeof workerRuntimes)[number];

/** Main Agent runtimes supported per Agent (`dsh` default, or user-installed local external CLI). */
export const mainAgentRuntimes = workerRuntimes;
export type MainAgentRuntime = WorkerRuntime;
export type ExternalCliMainRuntime = Exclude<MainAgentRuntime, 'dsh'>;

/** Probe freshness state for a worker runtime's discovered model catalog. */
export const workerModelProbeStatuses = ['ready', 'cached', 'unavailable', 'unprobed'] as const;
export type WorkerModelProbeStatus = (typeof workerModelProbeStatuses)[number];

/** Zero-token authentication readiness state for a local external CLI main runtime. */
export const cliAuthStatuses = ['authenticated', 'unauthenticated', 'unknown'] as const;
export type CliAuthStatus = (typeof cliAuthStatuses)[number];
export const cliAuthStatusSchema = z.enum(cliAuthStatuses);

/** Structured reason why a main runtime is currently not ready for selection on a node. */
export const cliUnreadyReasons = ['not_installed', 'not_logged_in', 'auth_probe_failed', 'no_llm_api'] as const;
export type CliUnreadyReason = (typeof cliUnreadyReasons)[number];
export const cliUnreadyReasonSchema = z.enum(cliUnreadyReasons);

const runtime = z.enum(workerRuntimes);
export const workerModelOptionSchema = z.object({
  id:z.string(), display_name:z.string().optional(), is_default:z.boolean().optional(),
  reasoning_efforts:z.array(z.string()).optional(), default_reasoning_effort:z.string().nullish(),
});
export type WorkerModelOption = z.output<typeof workerModelOptionSchema>;
export const workerRuntimeCatalogItemSchema = z.object({
  runtime, enabled:z.boolean(), available:z.boolean(), resolved_path:z.string().nullable(), detail:z.string(),
  model_probe_status:z.enum(workerModelProbeStatuses), default_model:z.string().nullable(),
  models:z.array(workerModelOptionSchema), checked_at:z.string().nullable(),
  auth_status:cliAuthStatusSchema.optional(),
  ready_for_main:z.boolean().optional(),
  unready_reason:cliUnreadyReasonSchema.nullish(),
  auth_checked_at:z.string().nullish(),
});
export type WorkerRuntimeCatalogItem = z.output<typeof workerRuntimeCatalogItemSchema>;
const runtimeModelPolicy = z.object({
  default_model:z.string().nullish(), reasoning_effort:z.string().nullish(), allowed_models:z.array(z.string()).nullish(),
});
export type WorkerRuntimeModelPolicy = z.output<typeof runtimeModelPolicy>;
export const agentWorkerPolicySchema = z.object({
  allowed_runtimes:z.array(runtime).min(1), default_runtime:runtime,
  runtime_models:z.partialRecord(runtime, runtimeModelPolicy).optional(),
});
export type AgentWorkerPolicy = z.output<typeof agentWorkerPolicySchema>;

export const registeredDshModelSchema = z.object({
  name:z.string(), provider:z.string(), model:z.string(), display_name:z.string().optional(),
  reasoningEffort:z.string().optional(), reasoningEfforts:z.array(z.string()).optional(),
});
export type RegisteredDshModelDescriptor = z.output<typeof registeredDshModelSchema>;

const RUNTIME_INDEX = new Map<string, number>(workerRuntimes.map((rt, idx) => [rt, idx]));

/** Check whether an unknown wire value is a supported worker runtime identifier. */
export function isWorkerRuntime(value: unknown): value is WorkerRuntime {
  return typeof value === 'string' && RUNTIME_INDEX.has(value);
}

/** Check whether an unknown wire value is a supported main agent runtime identifier. */
export function isMainAgentRuntime(value: unknown): value is MainAgentRuntime {
  return isWorkerRuntime(value);
}

/** Check whether a runtime identifier denotes an external CLI main runtime (non-DSH). */
export function isExternalCliMainRuntime(value: unknown): value is ExternalCliMainRuntime {
  return isMainAgentRuntime(value) && value !== 'dsh';
}

/**
 * Normalize an Agent's worker_policy for a target main_runtime during hot switching.
 *
 * External CLI main agents have no DSH parent session and unconditionally strip `dsh` from
 * `allowed_runtimes` (regardless of whether the node has LLM API providers configured). When
 * `default_runtime` was `dsh`, it re-selects the target `mainRuntime` if allowed or the first
 * remaining runtime; if no allowed runtimes remain, it collapses to `null` (inherit node defaults).
 *
 * Args:
 *   policy: Existing normalized worker_policy (or null when inheriting node defaults).
 *   mainRuntime: Target Agent main_runtime.
 * Returns:
 *   Compatible AgentWorkerPolicy or null.
 */
export function normalizeWorkerPolicyForMainRuntime(
  policy: AgentWorkerPolicy | null,
  mainRuntime: MainAgentRuntime,
): AgentWorkerPolicy | null {
  if (policy === null || mainRuntime === 'dsh') return policy;
  const remaining = policy.allowed_runtimes.filter((rt): rt is ExternalCliMainRuntime => rt !== 'dsh');
  if (remaining.length === 0) return null;
  const defaultRuntime = policy.default_runtime === 'dsh'
    ? (remaining.includes(mainRuntime) ? mainRuntime : remaining[0]!)
    : policy.default_runtime;
  let runtimeModels: Partial<Record<WorkerRuntime, WorkerRuntimeModelPolicy>> | undefined;
  if (policy.runtime_models) {
    const kept = Object.entries(policy.runtime_models).filter(([key]) => key !== 'dsh' && remaining.includes(key as ExternalCliMainRuntime));
    if (kept.length > 0) runtimeModels = Object.fromEntries(kept) as Partial<Record<WorkerRuntime, WorkerRuntimeModelPolicy>>;
  }
  return {
    allowed_runtimes: remaining,
    default_runtime: defaultRuntime,
    ...(runtimeModels ? { runtime_models: runtimeModels } : {}),
  };
}

/** Return the preferred default runtime from a non-empty list (preferring built-in DSH). */
export function defaultWorkerRuntimeFor(runtimes: readonly WorkerRuntime[]): WorkerRuntime {
  if (runtimes.includes('dsh')) return 'dsh';
  if (runtimes.length > 0) return runtimes[0]!;
  return 'dsh';
}

/** Normalize node-level enabled worker runtimes with backward compatibility for legacy single selection. */
export function normalizeNodeWorkerRuntimes(
  workerRuntimesInput: unknown,
  legacyWorkerRuntime?: unknown,
): WorkerRuntime[] {
  if (workerRuntimesInput !== undefined) {
    if (!Array.isArray(workerRuntimesInput) || workerRuntimesInput.length === 0) {
      throw new Error('gateway.worker_runtimes must be a non-empty list of dsh, codex, claude, or antigravity');
    }
    const seen = new Set<WorkerRuntime>();
    for (const item of workerRuntimesInput) {
      if (!isWorkerRuntime(item)) {
        throw new Error('gateway.worker_runtimes must contain only dsh, codex, claude, or antigravity');
      }
      seen.add(item);
    }
    return [...seen].sort((a, b) => RUNTIME_INDEX.get(a)! - RUNTIME_INDEX.get(b)!);
  }
  if (legacyWorkerRuntime !== undefined) {
    if (!isWorkerRuntime(legacyWorkerRuntime)) {
      throw new Error('gateway.worker_runtime must be dsh, codex, claude, or antigravity');
    }
    return [legacyWorkerRuntime];
  }
  return ['dsh'];
}

function cleanText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Normalize and validate an Agent's worker_policy into a canonical deterministic form.
 *
 * Args:
 *   raw: Untrusted wire or stored worker_policy value; null/undefined means inherit node defaults.
 * Returns:
 *   Canonical AgentWorkerPolicy or null when inheriting node defaults.
 */
export function normalizeAgentWorkerPolicy(raw: unknown): AgentWorkerPolicy | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid worker_policy: must be an object or null');
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.allowed_runtimes) || obj.allowed_runtimes.length === 0) {
    throw new Error('Invalid worker_policy: allowed_runtimes must be a non-empty array');
  }
  const allowedSet = new Set<WorkerRuntime>();
  for (const item of obj.allowed_runtimes) {
    if (!isWorkerRuntime(item)) {
      throw new Error(`Invalid worker_policy runtime: ${String(item)}`);
    }
    allowedSet.add(item);
  }
  const allowed_runtimes = [...allowedSet].sort((a, b) => RUNTIME_INDEX.get(a)! - RUNTIME_INDEX.get(b)!);

  if (!isWorkerRuntime(obj.default_runtime)) {
    throw new Error('Invalid worker_policy: default_runtime must be a supported runtime');
  }
  if (!allowedSet.has(obj.default_runtime)) {
    throw new Error('Invalid worker_policy: default_runtime must belong to allowed_runtimes');
  }

  let runtime_models: Partial<Record<WorkerRuntime, WorkerRuntimeModelPolicy>> | undefined;
  if (obj.runtime_models !== undefined && obj.runtime_models !== null) {
    if (typeof obj.runtime_models !== 'object' || Array.isArray(obj.runtime_models)) {
      throw new Error('Invalid worker_policy: runtime_models must be an object');
    }
    const entries: [WorkerRuntime, WorkerRuntimeModelPolicy][] = [];
    for (const [key, value] of Object.entries(obj.runtime_models as Record<string, unknown>)) {
      if (!isWorkerRuntime(key)) {
        throw new Error(`Invalid worker_policy runtime_models key: ${key}`);
      }
      if (!allowedSet.has(key)) {
        throw new Error(`Invalid worker_policy runtime_models key not in allowed_runtimes: ${key}`);
      }
      if (value === undefined || value === null) continue;
      if (typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`Invalid worker_policy runtime_models.${key}: must be an object`);
      }
      const policy = value as Record<string, unknown>;
      let default_model: string | null = null;
      if (policy.default_model !== undefined && policy.default_model !== null) {
        if (typeof policy.default_model !== 'string') {
          throw new Error(`Invalid worker_policy runtime_models.${key}.default_model`);
        }
        default_model = cleanText(policy.default_model);
      }
      let reasoning_effort: string | null = null;
      if (policy.reasoning_effort !== undefined && policy.reasoning_effort !== null) {
        if (typeof policy.reasoning_effort !== 'string') {
          throw new Error(`Invalid worker_policy runtime_models.${key}.reasoning_effort`);
        }
        reasoning_effort = cleanText(policy.reasoning_effort);
      }
      let allowed_models: string[] | null = null;
      if (policy.allowed_models !== undefined && policy.allowed_models !== null) {
        if (!Array.isArray(policy.allowed_models)) {
          throw new Error(`Invalid worker_policy runtime_models.${key}.allowed_models`);
        }
        const modelSet = new Set<string>();
        for (const item of policy.allowed_models) {
          const cleaned = cleanText(item);
          if (!cleaned) {
            throw new Error(`Invalid worker_policy runtime_models.${key}.allowed_models item`);
          }
          modelSet.add(cleaned);
        }
        if (modelSet.size === 0) {
          throw new Error(`Invalid worker_policy runtime_models.${key}.allowed_models: must not be empty`);
        }
        allowed_models = [...modelSet].sort();
      }
      if (default_model && allowed_models && !allowed_models.includes(default_model)) {
        throw new Error(`Invalid worker_policy runtime_models.${key}: default_model must belong to allowed_models`);
      }
      if (default_model === null && reasoning_effort === null && allowed_models === null) continue;
      const normalizedPolicy: WorkerRuntimeModelPolicy = {
        ...(default_model !== null ? { default_model } : {}),
        ...(reasoning_effort !== null ? { reasoning_effort } : {}),
        ...(allowed_models !== null ? { allowed_models } : {}),
      };
      entries.push([key, normalizedPolicy]);
    }
    if (entries.length > 0) {
      entries.sort((a, b) => RUNTIME_INDEX.get(a[0])! - RUNTIME_INDEX.get(b[0])!);
      runtime_models = Object.fromEntries(entries);
    }
  }

  return {
    allowed_runtimes,
    default_runtime: obj.default_runtime,
    ...(runtime_models ? { runtime_models } : {}),
  };
}
