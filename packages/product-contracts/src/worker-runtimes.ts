import {z} from 'zod';
import {
  CLAUDE_MODE_PRESETS,
  CODEX_MODE_PRESETS,
  DSH_MODE_PRESETS,
  MAX_CUSTOM_ACP_MODES,
  MAX_CUSTOM_ACP_MODE_DESCRIPTION_CHARS,
  customAcpModeOptionSchema,
  defaultModeForBuiltinRuntime,
  inferRuntimeModeRiskTier,
  normalizeRuntimeMode,
  resolveRuntimeModeOption,
  runtimeModeOptionSchema,
  runtimeModeRiskTierSchema,
  runtimeModeRiskTiers,
  type CustomAcpModeOption,
  type RuntimeModeOption,
  type RuntimeModeRiskTier,
} from './runtime-modes.js';

export {
  CLAUDE_MODE_PRESETS,
  CODEX_MODE_PRESETS,
  DSH_MODE_PRESETS,
  MAX_CUSTOM_ACP_MODES,
  MAX_CUSTOM_ACP_MODE_DESCRIPTION_CHARS,
  customAcpModeOptionSchema,
  defaultModeForBuiltinRuntime,
  inferRuntimeModeRiskTier,
  normalizeRuntimeMode,
  resolveRuntimeModeOption,
  runtimeModeOptionSchema,
  runtimeModeRiskTierSchema,
  runtimeModeRiskTiers,
  type CustomAcpModeOption,
  type RuntimeModeOption,
  type RuntimeModeRiskTier,
};

/** Built-in local CLI adapters covered by the shared worker conformance tests. */
export const builtinCliWorkerRuntimes = ['codex', 'claude', 'antigravity'] as const;
/** @deprecated Use builtinCliWorkerRuntimes; kept as alias for built-in external CLI runtimes. */
export const cliWorkerRuntimes = builtinCliWorkerRuntimes;
export const builtinWorkerRuntimes = ['dsh', ...builtinCliWorkerRuntimes] as const;
/** Built-in worker runtimes in canonical display order. */
export const workerRuntimes = builtinWorkerRuntimes;

export type BuiltinCliWorkerRuntime = (typeof builtinCliWorkerRuntimes)[number];
export type BuiltinWorkerRuntime = (typeof builtinWorkerRuntimes)[number];

export const CUSTOM_ACP_RUNTIME_PREFIX = 'acp:';
export const CUSTOM_ACP_RUNTIME_PATTERN = '^acp:[a-z0-9][a-z0-9._-]{0,63}$';
export const CUSTOM_ACP_RUNTIME_RE = new RegExp(CUSTOM_ACP_RUNTIME_PATTERN);
export const CUSTOM_ACP_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export type CustomAcpWorkerRuntime = `acp:${string}`;
export type ExternalCliWorkerRuntime = BuiltinCliWorkerRuntime | CustomAcpWorkerRuntime;
export type WorkerRuntime = 'dsh' | ExternalCliWorkerRuntime;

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
export const cliUnreadyReasons = ['not_installed', 'not_logged_in', 'auth_probe_failed', 'no_llm_api', 'acp_handshake_failed'] as const;
export type CliUnreadyReason = (typeof cliUnreadyReasons)[number];
export const cliUnreadyReasonSchema = z.enum(cliUnreadyReasons);

export const workerRuntimeSources = ['builtin', 'custom_acp'] as const;
export type WorkerRuntimeSource = (typeof workerRuntimeSources)[number];

export const customAcpWorkerRuntimeSchema = z.string().regex(CUSTOM_ACP_RUNTIME_RE) as z.ZodType<CustomAcpWorkerRuntime>;
export const workerRuntimeSchema: z.ZodType<WorkerRuntime> = z.union([
  z.enum(builtinWorkerRuntimes),
  customAcpWorkerRuntimeSchema,
]);
export const externalCliWorkerRuntimeSchema: z.ZodType<ExternalCliWorkerRuntime> = z.union([
  z.enum(builtinCliWorkerRuntimes),
  customAcpWorkerRuntimeSchema,
]);

/** Validate and normalize node-level per-runtime default mode overrides. */
export function normalizeRuntimeDefaultModes(raw: unknown): Partial<Record<WorkerRuntime, string | null>> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid runtime_default_modes');
  }
  const result: Partial<Record<WorkerRuntime, string | null>> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isWorkerRuntime(key)) {
      throw new Error(`Unsupported runtime in runtime_default_modes: ${key}`);
    }
    result[key] = normalizeRuntimeMode(value);
  }
  return result;
}

export const customAcpWorkerMetadataSchema = z.object({
  command: z.string().min(1),
  args: z.array(z.string()),
  mode: z.string().nullish(),
  env_keys: z.array(z.string()),
  available_modes: z.array(customAcpModeOptionSchema).optional(),
  default_mode: z.string().nullable().optional(),
});
export type CustomAcpWorkerMetadata = z.output<typeof customAcpWorkerMetadataSchema>;

export const customAcpEnvUpdateSchema = z.object({
  key: z.string().min(1),
  value: z.string().nullable(),
});
export type CustomAcpEnvUpdate = z.output<typeof customAcpEnvUpdateSchema>;

export const acpDraftProbeOutcomes = ['not_found', 'auth_required', 'handshake_failed', 'timeout'] as const;
export type AcpDraftProbeOutcome = (typeof acpDraftProbeOutcomes)[number];
export const acpProbeOutcomeKinds = ['ready', 'no_models', ...acpDraftProbeOutcomes] as const;
export type AcpProbeOutcomeKind = (typeof acpProbeOutcomeKinds)[number];

export const customAcpWorkerUpsertInputSchema = z.object({
  display_name: z.string().min(1),
  command: z.string().min(1),
  args: z.array(z.string()),
  mode: z.string().nullish(),
  env_updates: z.array(customAcpEnvUpdateSchema).optional(),
  enable: z.boolean().optional(),
  skip_probe: z.boolean().optional(),
  draft_probe_outcome: z.enum(acpDraftProbeOutcomes).optional(),
  draft_probe_detail: z.string().max(300).optional(),
});
export type CustomAcpWorkerUpsertInput = z.output<typeof customAcpWorkerUpsertInputSchema>;

export const customAcpWorkerProbeInputSchema = z.object({
  runtime_id: customAcpWorkerRuntimeSchema.optional(),
  command: z.string().min(1),
  args: z.array(z.string()),
  mode: z.string().nullish(),
  env_updates: z.array(customAcpEnvUpdateSchema).optional(),
});
export type CustomAcpWorkerProbeInput = z.output<typeof customAcpWorkerProbeInputSchema>;

/** Node-internal launch definition passed over private local stdio RPC to DSH partitions. */
export const resolvedAcpWorkerLaunchConfigSchema = z.object({
  id: customAcpWorkerRuntimeSchema,
  display_name: z.string().min(1),
  command: z.string().min(1),
  args: z.array(z.string()),
  mode: z.string().nullish(),
  env: z.record(z.string(), z.string()),
});
export type ResolvedAcpWorkerLaunchConfig = z.output<typeof resolvedAcpWorkerLaunchConfigSchema>;
export const workerModelOptionSchema = z.object({
  id: z.string(),
  display_name: z.string().optional(),
  is_default: z.boolean().optional(),
  reasoning_efforts: z.array(z.string()).optional(),
  default_reasoning_effort: z.string().nullish(),
});
export type WorkerModelOption = z.output<typeof workerModelOptionSchema>;

export const customAcpWorkerProbeResultSchema = z.object({
  outcome: z.enum(acpProbeOutcomeKinds),
  available: z.boolean(),
  resolved_path: z.string().nullable(),
  detail: z.string(),
  default_model: z.string().nullable(),
  models: z.array(workerModelOptionSchema),
  available_modes: z.array(customAcpModeOptionSchema),
  default_mode: z.string().nullable(),
  checked_at: z.string(),
});
export type CustomAcpWorkerProbeResult = z.output<typeof customAcpWorkerProbeResultSchema>;

export const workerRuntimeCatalogItemSchema = z.object({
  runtime: workerRuntimeSchema,
  display_name: z.string().optional(),
  source: z.enum(workerRuntimeSources).optional(),
  acp: customAcpWorkerMetadataSchema.optional(),
  enabled: z.boolean(),
  available: z.boolean(),
  resolved_path: z.string().nullable(),
  detail: z.string(),
  model_probe_status: z.enum(workerModelProbeStatuses),
  default_model: z.string().nullable(),
  models: z.array(workerModelOptionSchema),
  available_modes: z.array(runtimeModeOptionSchema).optional(),
  default_mode: z.string().nullable().optional(),
  checked_at: z.string().nullable(),
  auth_status: cliAuthStatusSchema.optional(),
  ready_for_main: z.boolean().optional(),
  unready_reason: cliUnreadyReasonSchema.nullish(),
  auth_checked_at: z.string().nullish(),
});
export type WorkerRuntimeCatalogItem = z.output<typeof workerRuntimeCatalogItemSchema>;

const runtimeModelPolicy = z.object({
  default_model: z.string().nullish(),
  reasoning_effort: z.string().nullish(),
  allowed_models: z.array(z.string()).nullish(),
});
export type WorkerRuntimeModelPolicy = z.output<typeof runtimeModelPolicy>;

export const agentWorkerPolicySchema = z.object({
  allowed_runtimes: z.array(workerRuntimeSchema).min(1),
  default_runtime: workerRuntimeSchema,
  runtime_models: (z.record(z.string(), runtimeModelPolicy).refine(
    rec => Object.keys(rec).every(key => isWorkerRuntime(key)),
    'runtime_models keys must be valid worker runtimes',
  ) as z.ZodType<Partial<Record<WorkerRuntime, WorkerRuntimeModelPolicy>>>).optional(),
});
export type AgentWorkerPolicy = z.output<typeof agentWorkerPolicySchema>;

export const registeredDshModelSchema = z.object({
  name: z.string(),
  provider: z.string(),
  model: z.string(),
  display_name: z.string().optional(),
  reasoningEffort: z.string().optional(),
  reasoningEfforts: z.array(z.string()).optional(),
});
export type RegisteredDshModelDescriptor = z.output<typeof registeredDshModelSchema>;

const RUNTIME_INDEX = new Map<string, number>(builtinWorkerRuntimes.map((rt, idx) => [rt, idx]));

/** Check whether an unknown value is a built-in worker runtime identifier. */
export function isBuiltinWorkerRuntime(value: unknown): value is BuiltinWorkerRuntime {
  return typeof value === 'string' && RUNTIME_INDEX.has(value);
}

/** Check whether an unknown value is a valid local custom ACP runtime identifier (`acp:<slug>`). */
export function isCustomAcpWorkerRuntime(value: unknown): value is CustomAcpWorkerRuntime {
  return typeof value === 'string' && CUSTOM_ACP_RUNTIME_RE.test(value);
}

/** Check whether an unknown value is a supported external CLI worker runtime (built-in or `acp:<slug>`). */
export function isExternalCliWorkerRuntime(value: unknown): value is ExternalCliWorkerRuntime {
  return isWorkerRuntime(value) && value !== 'dsh';
}

/** Check whether an unknown wire value is a supported worker runtime identifier. */
export function isWorkerRuntime(value: unknown): value is WorkerRuntime {
  return isBuiltinWorkerRuntime(value) || isCustomAcpWorkerRuntime(value);
}

/** Deterministic comparator placing built-in runtimes first, then custom `acp:<slug>` lexicographically. */
export function compareWorkerRuntimes(a: WorkerRuntime, b: WorkerRuntime): number {
  const ai = RUNTIME_INDEX.get(a);
  const bi = RUNTIME_INDEX.get(b);
  if (ai !== undefined && bi !== undefined) return ai - bi;
  if (ai !== undefined) return -1;
  if (bi !== undefined) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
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
 * Restrict node grants to workers supported by the main engine, in node order.
 *
 * Args:
 *   enabled: Backends opened for background work on this node.
 *   main: The main engine, which never grants background access itself.
 */
export function compatibleWorkerRuntimes(enabled: readonly WorkerRuntime[], main: WorkerRuntime): WorkerRuntime[] {
  return enabled.filter(runtime => main === 'dsh' || runtime !== 'dsh');
}

/**
 * Pick the inherited preference without promoting a disabled main engine.
 *
 * Args:
 *   enabled: Ordered node grants.
 *   main: Main engine to prefer when eligible.
 */
export function inheritedWorkerRuntime(enabled: readonly WorkerRuntime[], main: WorkerRuntime): WorkerRuntime | undefined {
  const compatible = compatibleWorkerRuntimes(enabled, main);
  return compatible.includes(main) ? main : compatible[0];
}

/** Return the preferred default runtime from a non-empty list (preferring built-in DSH). */
export function defaultWorkerRuntimeFor(runtimes: readonly WorkerRuntime[]): WorkerRuntime {
  if (runtimes.includes('dsh')) return 'dsh';
  if (runtimes.length > 0) return runtimes[0]!;
  return 'dsh';
}

/** Validate and normalize a local custom ACP worker upsert payload.
 *
 * Args:
 *   runtimeId: Target custom ACP runtime ID (`acp:<slug>`).
 *   raw: Untrusted upsert input from HTTP/RPC or local-admin.
 * Returns:
 *   Canonical validated upsert payload.
 */
export function normalizeCustomAcpWorkerUpsert(
  runtimeId: unknown,
  raw: unknown,
): { runtimeId: CustomAcpWorkerRuntime; input: CustomAcpWorkerUpsertInput } {
  if (!isCustomAcpWorkerRuntime(runtimeId)) {
    throw new Error('Custom ACP runtime id must match acp:<slug> (lowercase letters, digits, ., _, -)');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Custom ACP worker payload must be an object');
  }
  const obj = raw as Record<string, unknown>;
  const display_name = typeof obj.display_name === 'string' ? obj.display_name.trim() : '';
  if (!display_name || display_name.length > 80 || /[\r\n\0]/.test(display_name)) {
    throw new Error('display_name must be a non-empty single-line string (<= 80 chars)');
  }
  const command = typeof obj.command === 'string' ? obj.command.trim() : '';
  if (!command || command.length > 512 || /[\r\n\0]/.test(command)) {
    throw new Error('command must be a non-empty single-line executable name or path');
  }
  if (!Array.isArray(obj.args) || obj.args.length > 64) {
    throw new Error('args must be an array of at most 64 literal strings');
  }
  const args: string[] = [];
  for (const arg of obj.args) {
    if (typeof arg !== 'string' || /[\r\n\0]/.test(arg) || arg.length > 1024) {
      throw new Error('Each arg must be a single-line string without NUL or newline characters');
    }
    args.push(arg);
  }
  let mode: string | null | undefined;
  if (obj.mode !== undefined) {
    if (obj.mode === null || (typeof obj.mode === 'string' && obj.mode.trim() === '')) {
      mode = null;
    } else if (typeof obj.mode === 'string') {
      const cleaned = obj.mode.trim();
      if (cleaned.length > 80 || /[\r\n\0]/.test(cleaned)) {
        throw new Error('mode must be a single-line string (<= 80 chars) or null');
      }
      mode = cleaned;
    } else {
      throw new Error('mode must be a string or null');
    }
  }
  let env_updates: CustomAcpEnvUpdate[] | undefined;
  if (obj.env_updates !== undefined) {
    if (!Array.isArray(obj.env_updates) || obj.env_updates.length > 64) {
      throw new Error('env_updates must be an array of at most 64 entries');
    }
    const seenKeys = new Set<string>();
    env_updates = [];
    for (const item of obj.env_updates) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error('Each env_updates entry must be an object with key and string|null value');
      }
      const entry = item as Record<string, unknown>;
      const key = typeof entry.key === 'string' ? entry.key.trim() : '';
      if (!key || key.length > 128 || !CUSTOM_ACP_ENV_KEY_RE.test(key)) {
        throw new Error(`Invalid environment variable name: ${key || '<empty>'}`);
      }
      if (seenKeys.has(key)) {
        throw new Error(`Duplicate environment variable name in env_updates: ${key}`);
      }
      seenKeys.add(key);
      if (entry.value !== null && typeof entry.value !== 'string') {
        throw new Error(`Invalid environment variable value for ${key}: must be string or null`);
      }
      if (typeof entry.value === 'string' && (entry.value.includes('\0') || entry.value.length > 8192)) {
        throw new Error(`Invalid environment variable value for ${key}`);
      }
      env_updates.push({ key, value: entry.value });
    }
  }
  let enable: boolean | undefined;
  if (obj.enable !== undefined) {
    if (typeof obj.enable !== 'boolean') throw new Error('enable must be a boolean');
    enable = obj.enable;
  }
  let skip_probe: boolean | undefined;
  if (obj.skip_probe !== undefined) {
    if (typeof obj.skip_probe !== 'boolean') throw new Error('skip_probe must be a boolean');
    skip_probe = obj.skip_probe;
  }
  let draft_probe_outcome: AcpDraftProbeOutcome | undefined;
  if (obj.draft_probe_outcome !== undefined) {
    if (
      typeof obj.draft_probe_outcome !== 'string' ||
      !(acpDraftProbeOutcomes as readonly string[]).includes(obj.draft_probe_outcome)
    ) {
      throw new Error('draft_probe_outcome must be one of not_found, auth_required, handshake_failed, timeout');
    }
    draft_probe_outcome = obj.draft_probe_outcome as AcpDraftProbeOutcome;
  }
  let draft_probe_detail: string | undefined;
  if (obj.draft_probe_detail !== undefined) {
    if (typeof obj.draft_probe_detail !== 'string' || obj.draft_probe_detail.includes('\0')) {
      throw new Error('draft_probe_detail must be a string without NUL characters');
    }
    const trimmedDetail = obj.draft_probe_detail.replace(/\s+/g, ' ').trim();
    if (trimmedDetail.length > 300) {
      throw new Error('draft_probe_detail must be at most 300 chars');
    }
    if (trimmedDetail) draft_probe_detail = trimmedDetail;
  }
  if (skip_probe === true) {
    if (enable === true) {
      throw new Error('Cannot enable an unverified custom ACP draft when skip_probe is true');
    }
    enable = false;
  }
  return {
    runtimeId,
    input: {
      display_name,
      command,
      args,
      ...(mode !== undefined ? { mode } : {}),
      ...(env_updates !== undefined ? { env_updates } : {}),
      ...(enable !== undefined ? { enable } : {}),
      ...(skip_probe !== undefined ? { skip_probe } : {}),
      ...(draft_probe_outcome !== undefined ? { draft_probe_outcome } : {}),
      ...(draft_probe_detail !== undefined ? { draft_probe_detail } : {}),
    },
  };
}

/** Validate and normalize a read-only custom ACP worker dry-run probe payload.
 *
 * Args:
 *   raw: Untrusted probe input from HTTP/RPC or local-admin.
 * Returns:
 *   Canonical validated probe input.
 */
export function normalizeCustomAcpWorkerProbe(raw: unknown): CustomAcpWorkerProbeInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Custom ACP probe payload must be an object');
  }
  const obj = raw as Record<string, unknown>;
  let runtime_id: CustomAcpWorkerRuntime | undefined;
  if (obj.runtime_id !== undefined && obj.runtime_id !== null && obj.runtime_id !== '') {
    if (!isCustomAcpWorkerRuntime(obj.runtime_id)) {
      throw new Error('runtime_id must match acp:<slug> (lowercase letters, digits, ., _, -)');
    }
    runtime_id = obj.runtime_id;
  }
  const command = typeof obj.command === 'string' ? obj.command.trim() : '';
  if (!command || command.length > 512 || /[\r\n\0]/.test(command)) {
    throw new Error('command must be a non-empty single-line executable name or path');
  }
  if (!Array.isArray(obj.args) || obj.args.length > 64) {
    throw new Error('args must be an array of at most 64 literal strings');
  }
  const args: string[] = [];
  for (const arg of obj.args) {
    if (typeof arg !== 'string' || /[\r\n\0]/.test(arg) || arg.length > 1024) {
      throw new Error('Each arg must be a single-line string without NUL or newline characters');
    }
    args.push(arg);
  }
  let mode: string | null | undefined;
  if (obj.mode !== undefined) {
    if (obj.mode === null || (typeof obj.mode === 'string' && obj.mode.trim() === '')) {
      mode = null;
    } else if (typeof obj.mode === 'string') {
      const cleaned = obj.mode.trim();
      if (cleaned.length > 80 || /[\r\n\0]/.test(cleaned)) {
        throw new Error('mode must be a single-line string (<= 80 chars) or null');
      }
      mode = cleaned;
    } else {
      throw new Error('mode must be a string or null');
    }
  }
  let env_updates: CustomAcpEnvUpdate[] | undefined;
  if (obj.env_updates !== undefined) {
    if (!Array.isArray(obj.env_updates) || obj.env_updates.length > 64) {
      throw new Error('env_updates must be an array of at most 64 entries');
    }
    const seenKeys = new Set<string>();
    env_updates = [];
    for (const item of obj.env_updates) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error('Each env_updates entry must be an object with key and string|null value');
      }
      const entry = item as Record<string, unknown>;
      const key = typeof entry.key === 'string' ? entry.key.trim() : '';
      if (!key || key.length > 128 || !CUSTOM_ACP_ENV_KEY_RE.test(key)) {
        throw new Error(`Invalid environment variable name: ${key || '<empty>'}`);
      }
      if (seenKeys.has(key)) {
        throw new Error(`Duplicate environment variable name in env_updates: ${key}`);
      }
      seenKeys.add(key);
      if (entry.value !== null && typeof entry.value !== 'string') {
        throw new Error(`Invalid environment variable value for ${key}: must be string or null`);
      }
      if (typeof entry.value === 'string' && (entry.value.includes('\0') || entry.value.length > 8192)) {
        throw new Error(`Invalid environment variable value for ${key}`);
      }
      env_updates.push({ key, value: entry.value });
    }
  }
  return {
    ...(runtime_id !== undefined ? { runtime_id } : {}),
    command,
    args,
    ...(mode !== undefined ? { mode } : {}),
    ...(env_updates !== undefined ? { env_updates } : {}),
  };
}

/** Compute a deterministic browser-safe launch signature for custom ACP runtime hot-reload comparison.
 *
 * Args:
 *   launch: Resolved custom ACP launch definition (or undefined).
 * Returns:
 *   Canonical signature string, or undefined when launch is absent.
 */
export function acpLaunchSignature(launch: ResolvedAcpWorkerLaunchConfig | undefined): string | undefined {
  if (!launch) return undefined;
  const sortedEnv = Object.entries(launch.env).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify({
    id: launch.id,
    command: launch.command,
    args: launch.args,
    mode: launch.mode ?? null,
    env: sortedEnv,
  });
}

/** Normalize node-level enabled worker runtimes with backward compatibility for legacy single selection.
 *
 * Args:
 *   workerRuntimesInput: Preferred multi-select array of enabled runtimes.
 *   legacyWorkerRuntime: Legacy single runtime fallback.
 *   allowedCustomIds: Optional set of defined `acp:<slug>` IDs on this node; when provided, unknown custom IDs are rejected.
 * Returns:
 *   Deduplicated, deterministically sorted non-empty list of enabled runtimes.
 */
export function normalizeNodeWorkerRuntimes(
  workerRuntimesInput: unknown,
  legacyWorkerRuntime?: unknown,
  allowedCustomIds?: ReadonlySet<string>,
): WorkerRuntime[] {
  if (workerRuntimesInput !== undefined) {
    if (!Array.isArray(workerRuntimesInput) || workerRuntimesInput.length === 0) {
      throw new Error('gateway.worker_runtimes must be a non-empty list of supported worker runtimes');
    }
    const seen = new Set<WorkerRuntime>();
    for (const item of workerRuntimesInput) {
      if (!isWorkerRuntime(item)) {
        throw new Error(`Unsupported worker runtime: ${String(item)}`);
      }
      if (isCustomAcpWorkerRuntime(item) && allowedCustomIds && !allowedCustomIds.has(item)) {
        throw new Error(`Custom ACP worker runtime "${item}" is not configured on this node`);
      }
      seen.add(item);
    }
    return [...seen].sort(compareWorkerRuntimes);
  }
  if (legacyWorkerRuntime !== undefined) {
    if (!isWorkerRuntime(legacyWorkerRuntime)) {
      throw new Error(`Unsupported gateway.worker_runtime: ${String(legacyWorkerRuntime)}`);
    }
    if (isCustomAcpWorkerRuntime(legacyWorkerRuntime) && allowedCustomIds && !allowedCustomIds.has(legacyWorkerRuntime)) {
      throw new Error(`Custom ACP worker runtime "${legacyWorkerRuntime}" is not configured on this node`);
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
  const allowed_runtimes = [...allowedSet].sort(compareWorkerRuntimes);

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
      entries.sort((a, b) => compareWorkerRuntimes(a[0], b[0]));
      runtime_models = Object.fromEntries(entries);
    }
  }

  return {
    allowed_runtimes,
    default_runtime: obj.default_runtime,
    ...(runtime_models ? { runtime_models } : {}),
  };
}

/** Select a usable main engine. A requested runtime is a constraint, never a fallback hint. */
export function selectMainRuntime(
  apiModels: readonly string[],
  platformDefault: string | null | undefined,
  runtimes: readonly Pick<WorkerRuntimeCatalogItem, 'runtime' | 'ready_for_main'>[] | undefined,
  requested?: MainAgentRuntime,
  model?: string | null,
): {main_runtime: MainAgentRuntime; default_model: string | null} | null {
  if (!requested || requested === 'dsh') {
    if (apiModels.length && (!model || apiModels.includes(model))) {
      const preferred = platformDefault && apiModels.includes(platformDefault) ? platformDefault : apiModels[0]!;
      return {main_runtime:'dsh', default_model:model || preferred};
    }
    if (requested || model) return null;
  }
  const ready = runtimes?.find(item => isExternalCliMainRuntime(item.runtime) && item.ready_for_main === true
    && (!requested || item.runtime === requested));
  return ready ? {main_runtime:ready.runtime, default_model:model || null} : null;
}

/** Resolve a maintenance execution only after verifying its historical parent.
 *
 * Args:
 *   childRuntime: Persisted maintenance session tag.
 *   parentRuntime: Persisted parent tag. Untagged pairs predate CLI support.
 *
 * Returns:
 *   The historical runtime and whether it supports native trajectory access.
 */
export function resolveMaintenanceRuntime(
  childRuntime: string | null | undefined,
  parentRuntime: string | null | undefined,
) {
  const runtime = childRuntime ?? parentRuntime ?? 'dsh';
  return {runtime, nativeTrajectorySupported: runtime === 'dsh'};
}
