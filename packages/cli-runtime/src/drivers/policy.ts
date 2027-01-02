/** Runtime worker policy resolution, validation, structured rejection, and dynamic context formatting. */

import {
  defaultWorkerRuntimeFor,
  isCustomAcpWorkerRuntime,
  isWorkerRuntime,
  workerRuntimes,
  type AgentWorkerPolicy,
  type RegisteredDshModelDescriptor,
  type WorkerModelProbeStatus,
  type WorkerRuntime,
  type WorkerRuntimeCatalogItem,
} from '@nano/product-contracts';

export interface WorkerPolicyConfigView {
  mode?: string;
  provider: string;
  model: string;
  reasoningEffort?: string;
  workerRuntime?: WorkerRuntime;
  workerRuntimes?: WorkerRuntime[];
  workerPolicy?: AgentWorkerPolicy | null;
}

export const SHORT_LIST_MODELS_PER_RUNTIME = 6;
/** @deprecated Alias kept for callers referencing the previous per-runtime cap name. */
export const MAX_CONTEXT_MODELS_PER_RUNTIME = SHORT_LIST_MODELS_PER_RUNTIME;

export interface AvailableWorkerSummary {
  runtime: WorkerRuntime;
  display_name?: string;
  is_default: boolean;
  available: boolean;
  default_model: string | null;
  default_reasoning_effort?: string | null;
  model_probe_status: WorkerModelProbeStatus;
  restricted: boolean;
  models: string[];
  omitted_models?: number;
}

export interface WorkerRuntimeCatalogModelDetail {
  id: string;
  display_name?: string;
  is_default?: boolean;
  reasoning_efforts?: string[];
  default_reasoning_effort?: string | null;
}

export interface WorkerRuntimeDiscoveryItem {
  runtime: WorkerRuntime;
  display_name?: string;
  is_default: boolean;
  available: boolean;
  model_probe_status: WorkerModelProbeStatus;
  default_model: string | null;
  default_reasoning_effort?: string | null;
  restricted: boolean;
  models: WorkerRuntimeCatalogModelDetail[];
  omitted_models?: number;
}

export interface WorkerRuntimeDiscoverySuccess {
  ok: true;
  runtimes: WorkerRuntimeDiscoveryItem[];
  hint?: string;
}

export interface WorkerDispatchRejection {
  ok: false;
  code:
    | 'worker_runtime_not_allowed'
    | 'worker_runtime_unavailable'
    | 'worker_model_not_allowed'
    | 'worker_reasoning_effort_not_allowed';
  message: string;
  available_workers: AvailableWorkerSummary[];
}

export interface WorkerDispatchResolution {
  ok: true;
  runtime: WorkerRuntime;
  /** Explicit model to pass to external CLI (undefined means omit so CLI uses its own default). */
  cliModel?: string;
  /** Explicit reasoning effort to pass to external CLI (undefined means omit so CLI uses its default). */
  cliReasoningEffort?: string;
  /** Explicit pinned route for DSH worker when overriding Agent default model or reasoning effort. */
  dshRoute?: { provider: string; model: string; reasoningEffort?: string };
  /** Resolved human/tool-visible model identifier when known. */
  resolvedModel?: string;
  /** Resolved human/tool-visible reasoning effort when explicitly requested or overridden. */
  resolvedReasoningEffort?: string;
}

export type WorkerDispatchDecision = WorkerDispatchResolution | WorkerDispatchRejection;
export type WorkerRuntimeDiscoveryDecision = WorkerRuntimeDiscoverySuccess | WorkerDispatchRejection;

function toPiAiReasoningEffort(effort: string): string {
  return effort === 'none' ? 'off' : effort;
}

function fromPiAiReasoningEffort(effort: string | undefined): string | undefined {
  if (!effort) return undefined;
  return effort === 'off' ? 'none' : effort;
}

function supportsDshReasoningEffort(supported: readonly string[], requested: string): boolean {
  if (supported.includes(requested)) return true;
  if (requested === 'off' && supported.includes('none')) return true;
  if (requested === 'none' && supported.includes('off')) return true;
  return false;
}

function enabledNodeRuntimes(
  config: WorkerPolicyConfigView,
  catalog: readonly WorkerRuntimeCatalogItem[],
): WorkerRuntime[] {
  const fromCatalog = catalog.filter(item => item.enabled).map(item => item.runtime);
  if (fromCatalog.length > 0) return fromCatalog;
  if (config.workerRuntimes && config.workerRuntimes.length > 0) return [...config.workerRuntimes];
  return [config.workerRuntime ?? 'dsh'];
}

/** Return the Agent's currently effective allowed runtimes (node enabled ∩ agent policy). */
export function effectiveAllowedRuntimes(
  config: WorkerPolicyConfigView,
  catalog: readonly WorkerRuntimeCatalogItem[] = [],
): WorkerRuntime[] {
  const nodeEnabled = enabledNodeRuntimes(config, catalog);
  if (!config.workerPolicy) return nodeEnabled;
  const nodeSet = new Set(nodeEnabled);
  return config.workerPolicy.allowed_runtimes.filter(rt => nodeSet.has(rt));
}

function catalogEntryFor(
  runtime: WorkerRuntime,
  config: WorkerPolicyConfigView,
  catalog: readonly WorkerRuntimeCatalogItem[],
  registeredDshModels: readonly RegisteredDshModelDescriptor[],
): WorkerRuntimeCatalogItem {
  const found = catalog.find(item => item.runtime === runtime);
  if (found) return found;
  const enabled = enabledNodeRuntimes(config, catalog).includes(runtime);
  if (runtime === 'dsh') {
    const models = registeredDshModels.map(m => {
      const defaultEffort = fromPiAiReasoningEffort(m.reasoningEffort);
      return {
        id: m.name,
        ...(m.display_name ? { display_name: m.display_name } : {}),
        ...(m.model === config.model && m.provider === config.provider ? { is_default: true } : {}),
        ...(m.reasoningEfforts && m.reasoningEfforts.length > 0 ? { reasoning_efforts: [...m.reasoningEfforts] } : {}),
        ...(defaultEffort ? { default_reasoning_effort: defaultEffort } : {}),
      };
    });
    return {
      runtime: 'dsh',
      enabled,
      available: true,
      resolved_path: null,
      detail: '内置受管 DSH 运行时已就绪',
      model_probe_status: 'ready',
      default_model: models.find(m => m.is_default)?.id ?? config.model,
      models,
      checked_at: null,
    };
  }
  return {
    runtime,
    enabled,
    available: true,
    resolved_path: null,
    detail: '',
    model_probe_status: 'unprobed',
    default_model: null,
    models: [],
    checked_at: null,
  };
}

function effectiveDshBaseModel(
  config: WorkerPolicyConfigView,
  entry: WorkerRuntimeCatalogItem,
  registeredDshModels: readonly RegisteredDshModelDescriptor[],
): string | null {
  const registeredName = registeredDshModels.find(
    m => m.provider === config.provider && m.model === config.model,
  )?.name;
  return registeredName ?? (config.model || null) ?? entry.default_model ?? null;
}

function buildAvailableWorkersSummary(
  config: WorkerPolicyConfigView,
  catalog: readonly WorkerRuntimeCatalogItem[],
  registeredDshModels: readonly RegisteredDshModelDescriptor[],
): AvailableWorkerSummary[] {
  const allowed = effectiveAllowedRuntimes(config, catalog);
  const effectiveDefault = config.workerPolicy
    ? config.workerPolicy.default_runtime
    : defaultWorkerRuntimeFor(allowed);

  return allowed.map(runtime => {
    const entry = catalogEntryFor(runtime, config, catalog, registeredDshModels);
    const modelPolicy = config.workerPolicy?.runtime_models?.[runtime];
    const restricted = Boolean(modelPolicy?.allowed_models && modelPolicy.allowed_models.length > 0);
    const defaultModel = modelPolicy?.default_model
      ?? (runtime === 'dsh' ? effectiveDshBaseModel(config, entry, registeredDshModels) : entry.default_model)
      ?? null;
    const defaultModelOpt = defaultModel ? entry.models.find(item => item.id === defaultModel) : undefined;
    const defaultReasoningEffort = modelPolicy?.reasoning_effort
      ?? defaultModelOpt?.default_reasoning_effort
      ?? null;
    const rawModels = !entry.available
      ? []
      : restricted
        ? [...modelPolicy!.allowed_models!]
        : entry.models.map(item => item.id);
    const orderedModels = defaultModel && rawModels.includes(defaultModel)
      ? [defaultModel, ...rawModels.filter(m => m !== defaultModel)]
      : rawModels;
    const shown = orderedModels.slice(0, SHORT_LIST_MODELS_PER_RUNTIME);
    const omitted = orderedModels.length - shown.length;
    return {
      runtime,
      ...(entry.display_name ? { display_name: entry.display_name } : {}),
      is_default: runtime === effectiveDefault,
      available: entry.available,
      default_model: defaultModel,
      ...(defaultReasoningEffort ? { default_reasoning_effort: defaultReasoningEffort } : {}),
      model_probe_status: entry.model_probe_status,
      restricted,
      models: shown,
      ...(omitted > 0 ? { omitted_models: omitted } : {}),
    };
  });
}

function resolveDshModelDescriptor(
  modelId: string,
  config: WorkerPolicyConfigView,
  registeredDshModels: readonly RegisteredDshModelDescriptor[],
): { provider: string; model: string; reasoningEffort?: string; reasoningEfforts?: string[] } | null {
  const matched = registeredDshModels.find(item => item.name === modelId || item.model === modelId);
  if (matched) {
    return {
      provider: matched.provider,
      model: matched.model,
      ...(matched.reasoningEffort ? { reasoningEffort: matched.reasoningEffort } : {}),
      ...(matched.reasoningEfforts && matched.reasoningEfforts.length > 0 ? { reasoningEfforts: matched.reasoningEfforts } : {}),
    };
  }
  if (registeredDshModels.length === 0 && modelId === config.model) {
    return {
      provider: config.provider,
      model: config.model,
      ...(config.reasoningEffort ? { reasoningEffort: config.reasoningEffort } : {}),
    };
  }
  return null;
}

/** Discover allowed worker runtimes, curated short model lists (or full search matches), and per-model reasoning efforts on demand. */
export function listWorkerRuntimesCatalog(
  config: WorkerPolicyConfigView,
  catalog: readonly WorkerRuntimeCatalogItem[],
  registeredDshModels: readonly RegisteredDshModelDescriptor[],
  options: { runtime?: string; search?: string } = {},
): WorkerRuntimeDiscoveryDecision {
  const allowed = effectiveAllowedRuntimes(config, catalog);
  const availableWorkers = buildAvailableWorkersSummary(config, catalog, registeredDshModels);
  const requestedRuntime = options.runtime?.trim();
  if (requestedRuntime) {
    if (!isWorkerRuntime(requestedRuntime)) {
      return {
        ok: false,
        code: 'worker_runtime_not_allowed',
        message: `Unknown worker runtime "${requestedRuntime}". Supported runtimes: ${workerRuntimes.join(', ')}, or acp:<slug>.`,
        available_workers: availableWorkers,
      };
    }
    if (!allowed.includes(requestedRuntime)) {
      return {
        ok: false,
        code: 'worker_runtime_not_allowed',
        message: `Worker runtime "${requestedRuntime}" is not allowed for this Agent or is disabled on this node.`,
        available_workers: availableWorkers,
      };
    }
  }

  const effectiveDefault = config.workerPolicy
    ? config.workerPolicy.default_runtime
    : defaultWorkerRuntimeFor(allowed);
  const targetRuntimes = requestedRuntime ? [requestedRuntime as WorkerRuntime] : allowed;
  const needle = options.search?.trim().toLowerCase() ?? '';
  let anyOmitted = false;

  const runtimes: WorkerRuntimeDiscoveryItem[] = targetRuntimes.map(runtime => {
    const entry = catalogEntryFor(runtime, config, catalog, registeredDshModels);
    const modelPolicy = config.workerPolicy?.runtime_models?.[runtime];
    const whitelist = modelPolicy?.allowed_models && modelPolicy.allowed_models.length > 0 ? modelPolicy.allowed_models : null;
    const defaultModel = modelPolicy?.default_model
      ?? (runtime === 'dsh' ? effectiveDshBaseModel(config, entry, registeredDshModels) : entry.default_model)
      ?? null;

    const catalogById = new Map(entry.models.map(item => [item.id, item]));
    const baseModels: WorkerRuntimeCatalogModelDetail[] = !entry.available
      ? []
      : whitelist
        ? whitelist.map(id => {
            const known = catalogById.get(id);
            return {
              id,
              ...(known?.display_name && known.display_name !== id ? { display_name: known.display_name } : {}),
              ...(id === defaultModel ? { is_default: true } : {}),
              ...(known?.reasoning_efforts && known.reasoning_efforts.length > 0
                ? { reasoning_efforts: [...known.reasoning_efforts] }
                : {}),
              ...(known?.default_reasoning_effort ? { default_reasoning_effort: known.default_reasoning_effort } : {}),
            };
          })
        : entry.models.map(item => ({
            id: item.id,
            ...(item.display_name && item.display_name !== item.id ? { display_name: item.display_name } : {}),
            ...(item.id === defaultModel ? { is_default: true } : {}),
            ...(item.reasoning_efforts && item.reasoning_efforts.length > 0
              ? { reasoning_efforts: [...item.reasoning_efforts] }
              : {}),
            ...(item.default_reasoning_effort ? { default_reasoning_effort: item.default_reasoning_effort } : {}),
          }));

    const ordered = defaultModel
      ? [
          ...baseModels.filter(m => m.id === defaultModel),
          ...baseModels.filter(m => m.id !== defaultModel),
        ]
      : baseModels;

    const filtered = needle
      ? ordered.filter(
          m => m.id.toLowerCase().includes(needle) || (m.display_name?.toLowerCase().includes(needle) ?? false),
        )
      : ordered;

    const shown = needle ? filtered : filtered.slice(0, SHORT_LIST_MODELS_PER_RUNTIME);
    const omitted = needle ? 0 : Math.max(0, filtered.length - shown.length);
    if (omitted > 0) anyOmitted = true;

    const defaultOpt = defaultModel ? catalogById.get(defaultModel) : undefined;
    const defaultReasoningEffort = modelPolicy?.reasoning_effort
      ?? defaultOpt?.default_reasoning_effort
      ?? null;

    return {
      runtime,
      ...(entry.display_name ? { display_name: entry.display_name } : {}),
      is_default: runtime === effectiveDefault,
      available: entry.available,
      model_probe_status: entry.model_probe_status,
      default_model: defaultModel,
      ...(defaultReasoningEffort ? { default_reasoning_effort: defaultReasoningEffort } : {}),
      restricted: Boolean(whitelist),
      models: shown,
      ...(omitted > 0 ? { omitted_models: omitted } : {}),
    };
  });

  return {
    ok: true,
    runtimes,
    ...(anyOmitted
      ? { hint: 'Some models were omitted from the short list. Pass search="<substring>" to list_runtimes to search all models.' }
      : {}),
  };
}

/** Validate and resolve a delegate_worker(start) request against node and Agent policies. */
export function resolveWorkerDispatch(
  config: WorkerPolicyConfigView,
  catalog: readonly WorkerRuntimeCatalogItem[],
  registeredDshModels: readonly RegisteredDshModelDescriptor[],
  request: { runtime?: string; model?: string; reasoningEffort?: string },
): WorkerDispatchDecision {
  const allowed = effectiveAllowedRuntimes(config, catalog);
  const availableWorkers = buildAvailableWorkersSummary(config, catalog, registeredDshModels);
  const reject = (code: WorkerDispatchRejection['code'], message: string): WorkerDispatchRejection => ({
    ok: false,
    code,
    message,
    available_workers: availableWorkers,
  });

  const requestedRuntime = request.runtime?.trim();
  const configuredDefault = config.workerPolicy
    ? config.workerPolicy.default_runtime
    : defaultWorkerRuntimeFor(allowed);

  let targetRuntime: WorkerRuntime;
  if (requestedRuntime) {
    if (!isWorkerRuntime(requestedRuntime)) {
      return reject(
        'worker_runtime_not_allowed',
        `Unknown worker runtime "${requestedRuntime}". Supported runtimes: ${workerRuntimes.join(', ')}, or acp:<slug>.`,
      );
    }
    if (!allowed.includes(requestedRuntime)) {
      return reject(
        'worker_runtime_not_allowed',
        `Worker runtime "${requestedRuntime}" is not allowed for this Agent or is disabled on this node.`,
      );
    }
    targetRuntime = requestedRuntime;
  } else {
    if (!allowed.includes(configuredDefault)) {
      return reject(
        'worker_runtime_not_allowed',
        `Default worker runtime "${configuredDefault}" is currently disabled on this node. Select an allowed runtime explicitly or ask the owner to update settings.`,
      );
    }
    targetRuntime = configuredDefault;
  }

  const entry = catalogEntryFor(targetRuntime, config, catalog, registeredDshModels);
  if (!entry.available) {
    return reject(
      'worker_runtime_unavailable',
      `Worker runtime "${targetRuntime}" is currently unavailable on this node (${entry.detail || 'CLI executable not found'}).`,
    );
  }

  return resolveWorkerModelForRuntime(config, catalog, registeredDshModels, targetRuntime, request, entry);
}

/** Resolve overrides for an assigned runtime. New assignments must go through resolveWorkerDispatch. */
export function resolveWorkerModelForRuntime(
  config: WorkerPolicyConfigView,
  catalog: readonly WorkerRuntimeCatalogItem[],
  registeredDshModels: readonly RegisteredDshModelDescriptor[],
  targetRuntime: WorkerRuntime,
  request: { model?: string; reasoningEffort?: string },
  entry = catalogEntryFor(targetRuntime, config, catalog, registeredDshModels),
): WorkerDispatchDecision {
  const reject = (code: WorkerDispatchRejection['code'], message: string): WorkerDispatchRejection => ({
    ok: false, code, message,
    available_workers: buildAvailableWorkersSummary(config, catalog, registeredDshModels),
  });
  const modelPolicy = config.workerPolicy?.runtime_models?.[targetRuntime];
  const whitelist = modelPolicy?.allowed_models && modelPolicy.allowed_models.length > 0 ? modelPolicy.allowed_models : null;
  const overrideDefault = modelPolicy?.default_model ?? null;
  const requestedModel = request.model?.trim() || undefined;
  const requestedEffort = request.reasoningEffort?.trim() || undefined;
  const overrideEffort = modelPolicy?.reasoning_effort ?? undefined;
  const effectiveDefaultModel = overrideDefault
    ?? (targetRuntime === 'dsh' ? (effectiveDshBaseModel(config, entry, registeredDshModels) ?? config.model) : entry.default_model)
    ?? null;
  // Runtime-level default reasoning_effort applies only to the runtime's default model; explicit switches to another model use that model's own default unless reasoning_effort is also specified.
  const inheritsOverrideEffort = !requestedModel || (effectiveDefaultModel !== null && requestedModel === effectiveDefaultModel);
  const targetEffort = requestedEffort ?? (inheritsOverrideEffort ? overrideEffort : undefined);

  if (targetRuntime === 'dsh') {
    const targetModelId = requestedModel ?? overrideDefault;
    let resolvedModelId: string;
    let descriptor: { provider: string; model: string; reasoningEffort?: string; reasoningEfforts?: string[] } | null = null;
    let needsPin = false;

    if (requestedModel) {
      if (whitelist && !whitelist.includes(requestedModel)) {
        return reject(
          'worker_model_not_allowed',
          `Model "${requestedModel}" is outside the allowed model list for dsh.`,
        );
      }
      descriptor = resolveDshModelDescriptor(requestedModel, config, registeredDshModels);
      if (!descriptor) {
        return reject(
          'worker_model_not_allowed',
          `Model "${requestedModel}" is not registered on this node for dsh.`,
        );
      }
      resolvedModelId = requestedModel;
      needsPin = true;
    } else if (targetModelId) {
      if (whitelist && !whitelist.includes(targetModelId)) {
        return reject(
          'worker_model_not_allowed',
          `Configured default model "${targetModelId}" is outside the allowed model list for dsh.`,
        );
      }
      descriptor = resolveDshModelDescriptor(targetModelId, config, registeredDshModels);
      if (!descriptor) {
        return reject(
          'worker_model_not_allowed',
          `Configured default model "${targetModelId}" is no longer registered on this node for dsh.`,
        );
      }
      resolvedModelId = targetModelId;
      needsPin = true;
    } else {
      const currentDshName = effectiveDshBaseModel(config, entry, registeredDshModels) ?? config.model;
      if (whitelist) {
        if (!whitelist.includes(currentDshName) && !whitelist.includes(config.model)) {
          return reject(
            'worker_model_not_allowed',
            `Default dsh model "${currentDshName}" is outside the allowed model list; specify a model from allowed_models.`,
          );
        }
      }
      resolvedModelId = currentDshName;
      if (targetEffort) {
        descriptor = resolveDshModelDescriptor(currentDshName, config, registeredDshModels) ?? {
          provider: config.provider,
          model: config.model,
          ...(config.reasoningEffort ? { reasoningEffort: config.reasoningEffort } : {}),
        };
        needsPin = true;
      }
    }

    if (targetEffort) {
      const catalogModel = entry.models.find(item => item.id === resolvedModelId);
      const supportedEfforts = descriptor?.reasoningEfforts ?? catalogModel?.reasoning_efforts;
      if (supportedEfforts && supportedEfforts.length > 0 && !supportsDshReasoningEffort(supportedEfforts, targetEffort)) {
        return reject(
          'worker_reasoning_effort_not_allowed',
          `Reasoning effort "${targetEffort}" is not supported by model "${resolvedModelId}" on dsh. Supported: ${supportedEfforts.join(', ')}.`,
        );
      }
    }

    if (needsPin && descriptor) {
      const pinnedEffort = targetEffort ? toPiAiReasoningEffort(targetEffort) : descriptor.reasoningEffort;
      return {
        ok: true,
        runtime: 'dsh',
        dshRoute: {
          provider: descriptor.provider,
          model: descriptor.model,
          ...(pinnedEffort ? { reasoningEffort: pinnedEffort } : {}),
        },
        resolvedModel: resolvedModelId,
        ...(targetEffort ? { resolvedReasoningEffort: targetEffort } : {}),
      };
    }
    return { ok: true, runtime: 'dsh', resolvedModel: resolvedModelId };
  }

  // External CLI runtime (codex / claude / antigravity)
  let cliModel: string | undefined;
  let resolvedModel: string | undefined;

  if (requestedModel) {
    if (whitelist) {
      if (!whitelist.includes(requestedModel)) {
        return reject(
          'worker_model_not_allowed',
          `Model "${requestedModel}" is outside the allowed model list for ${targetRuntime}.`,
        );
      }
      cliModel = requestedModel;
      resolvedModel = requestedModel;
    } else if (entry.model_probe_status === 'ready') {
      const known = new Set(entry.models.map(item => item.id));
      if (overrideDefault) known.add(overrideDefault);
      if (!known.has(requestedModel)) {
        return reject(
          'worker_model_not_allowed',
          `Model "${requestedModel}" is not in the currently available model list for ${targetRuntime}.`,
        );
      }
      cliModel = requestedModel;
      resolvedModel = requestedModel;
    } else if (entry.model_probe_status === 'cached') {
      const known = new Set(entry.models.map(item => item.id));
      if (overrideDefault) known.add(overrideDefault);
      if (!known.has(requestedModel)) {
        return reject(
          'worker_model_not_allowed',
          `Model "${requestedModel}" is not in the cached model list for ${targetRuntime}. Refresh node worker models or add it explicitly in settings.`,
        );
      }
      cliModel = requestedModel;
      resolvedModel = requestedModel;
    } else {
      // unavailable or unprobed with no whitelist: pass through to CLI itself so CLI validates authoritatively.
      cliModel = requestedModel;
      resolvedModel = requestedModel;
    }
  } else if (overrideDefault) {
    if (whitelist && !whitelist.includes(overrideDefault)) {
      return reject(
        'worker_model_not_allowed',
        `Configured default model "${overrideDefault}" is outside the allowed model list for ${targetRuntime}.`,
      );
    }
    cliModel = overrideDefault;
    resolvedModel = overrideDefault;
  } else if (whitelist) {
    const cliDefault = entry.default_model;
    if (!cliDefault || !whitelist.includes(cliDefault)) {
      return reject(
        'worker_model_not_allowed',
        `${targetRuntime} restricts allowed_models and its default model is not in the whitelist; specify an allowed model or update settings.`,
      );
    }
    // Always pass the validated model explicitly when a whitelist is active so the CLI cannot drift outside it.
    cliModel = cliDefault;
    resolvedModel = cliDefault;
  } else {
    resolvedModel = entry.default_model ?? undefined;
  }

  if (targetEffort && (entry.model_probe_status === 'ready' || entry.model_probe_status === 'cached')) {
    const targetModelId = cliModel ?? entry.default_model;
    const modelOpt = targetModelId ? entry.models.find(item => item.id === targetModelId) : undefined;
    if (modelOpt?.reasoning_efforts && modelOpt.reasoning_efforts.length > 0 && !modelOpt.reasoning_efforts.includes(targetEffort)) {
      return reject(
        'worker_reasoning_effort_not_allowed',
        `Reasoning effort "${targetEffort}" is not supported by model "${targetModelId}" on ${targetRuntime}. Supported: ${modelOpt.reasoning_efforts.join(', ')}.`,
      );
    }
  }

  return {
    ok: true,
    runtime: targetRuntime,
    ...(cliModel ? { cliModel } : {}),
    ...(targetEffort ? { cliReasoningEffort: targetEffort, resolvedReasoningEffort: targetEffort } : {}),
    ...(resolvedModel ? { resolvedModel } : {}),
  };
}

/** Format an ultra-lean dynamic runtime-context notice describing available workers without flat model lists or counts. */
export function formatWorkerRuntimesContext(
  config: WorkerPolicyConfigView,
  catalog: readonly WorkerRuntimeCatalogItem[],
  registeredDshModels: readonly RegisteredDshModelDescriptor[],
): string | null {
  const allowed = effectiveAllowedRuntimes(config, catalog);
  const effectiveDefault = config.workerPolicy
    ? config.workerPolicy.default_runtime
    : defaultWorkerRuntimeFor(allowed);
  const configuredDefaultDisabled = Boolean(config.workerPolicy && !allowed.includes(effectiveDefault));
  const hasModelCustomization = Boolean(
    config.workerPolicy?.runtime_models && Object.keys(config.workerPolicy.runtime_models).length > 0,
  );
  const anyCatalogModels = allowed.some(rt => {
    const entry = catalogEntryFor(rt, config, catalog, registeredDshModels);
    return entry.available && entry.models.length > 0;
  });
  const hasCustomAcp = allowed.some(isCustomAcpWorkerRuntime);
  const anyUnavailable = allowed.some(rt => !catalogEntryFor(rt, config, catalog, registeredDshModels).available);
  if (
    !configuredDefaultDisabled &&
    allowed.length <= 1 &&
    !hasModelCustomization &&
    !anyCatalogModels &&
    !hasCustomAcp &&
    !anyUnavailable
  ) {
    return null;
  }

  const lines: string[] = [
    configuredDefaultDisabled
      ? `Available background worker runtimes (configured default "${effectiveDefault}" is currently disabled on this node; pass an explicit runtime from the list below and omit model & reasoning_effort by default):`
      : 'Available background worker runtimes (omit runtime, model & reasoning_effort by default):',
  ];
  if (allowed.length === 0) {
    lines.push('- (none enabled on this node)');
  }
  for (const runtime of allowed) {
    const entry = catalogEntryFor(runtime, config, catalog, registeredDshModels);
    const label = isCustomAcpWorkerRuntime(runtime) && entry.display_name
      ? `${runtime} (${entry.display_name})`
      : runtime;
    const tag = runtime === effectiveDefault ? `${label} [default]` : label;
    if (!entry.available) {
      const reason = entry.detail?.trim() || 'CLI not found on node';
      lines.push(`- ${tag}: unavailable (${reason})`);
      continue;
    }
    const modelPolicy = config.workerPolicy?.runtime_models?.[runtime];
    const whitelist = modelPolicy?.allowed_models && modelPolicy.allowed_models.length > 0 ? modelPolicy.allowed_models : null;
    const defaultModel = modelPolicy?.default_model
      ?? (runtime === 'dsh' ? effectiveDshBaseModel(config, entry, registeredDshModels) : entry.default_model)
      ?? null;
    const defaultPart = defaultModel
      ? `default=${defaultModel}${modelPolicy?.default_model ? ' (override)' : ''}`
      : 'default=cli-default';
    const parts = [entry.model_probe_status, defaultPart];
    if (modelPolicy?.reasoning_effort) {
      parts.push(`effort=${modelPolicy.reasoning_effort} (override)`);
    }
    if (whitelist) {
      parts.push('models=restricted');
    }
    lines.push(`- ${tag}: ${parts.join(' | ')}`);
  }
  if (allowed.length > 0) {
    lines.push('Use delegate_worker(action="list_runtimes") only when you need to choose a non-default model or reasoning_effort.');
  }
  return lines.join('\n');
}
