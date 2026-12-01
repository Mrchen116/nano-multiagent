/** Runtime worker policy resolution, validation, structured rejection, and dynamic context formatting. */

import {
  defaultWorkerRuntimeFor,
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

export const MAX_CONTEXT_MODELS_PER_RUNTIME = 12;

export interface AvailableWorkerSummary {
  runtime: WorkerRuntime;
  is_default: boolean;
  available: boolean;
  default_model: string | null;
  model_probe_status: WorkerModelProbeStatus;
  restricted: boolean;
  models: string[];
}

export interface WorkerDispatchRejection {
  ok: false;
  code:
    | 'worker_runtime_not_allowed'
    | 'worker_runtime_unavailable'
    | 'worker_model_not_allowed'
    | 'computer_use_requires_cli_worker';
  message: string;
  available_workers: AvailableWorkerSummary[];
}

export interface WorkerDispatchResolution {
  ok: true;
  runtime: WorkerRuntime;
  /** Explicit model to pass to external CLI (undefined means omit so CLI uses its own default). */
  cliModel?: string;
  /** Explicit pinned route for DSH worker when overriding Agent default model. */
  dshRoute?: { provider: string; model: string; reasoningEffort?: string };
  /** Resolved human/tool-visible model identifier when known. */
  resolvedModel?: string;
}

export type WorkerDispatchDecision = WorkerDispatchResolution | WorkerDispatchRejection;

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
    const models = registeredDshModels.map(m => ({
      id: m.name,
      ...(m.display_name ? { display_name: m.display_name } : {}),
      ...(m.model === config.model && m.provider === config.provider ? { is_default: true } : {}),
    }));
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
    const rawModels = !entry.available
      ? []
      : restricted
        ? [...modelPolicy!.allowed_models!]
        : entry.models.map(item => item.id);
    const orderedModels = defaultModel && rawModels.includes(defaultModel)
      ? [defaultModel, ...rawModels.filter(m => m !== defaultModel)]
      : rawModels;
    return {
      runtime,
      is_default: runtime === effectiveDefault,
      available: entry.available,
      default_model: defaultModel,
      model_probe_status: entry.model_probe_status,
      restricted,
      models: orderedModels.slice(0, MAX_CONTEXT_MODELS_PER_RUNTIME),
    };
  });
}

function resolveDshModelDescriptor(
  modelId: string,
  config: WorkerPolicyConfigView,
  registeredDshModels: readonly RegisteredDshModelDescriptor[],
): { provider: string; model: string; reasoningEffort?: string } | null {
  const matched = registeredDshModels.find(item => item.name === modelId || item.model === modelId);
  if (matched) {
    return {
      provider: matched.provider,
      model: matched.model,
      ...(matched.reasoningEffort ? { reasoningEffort: matched.reasoningEffort } : {}),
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

/** Validate and resolve a delegate_worker(start) request against node and Agent policies. */
export function resolveWorkerDispatch(
  config: WorkerPolicyConfigView,
  catalog: readonly WorkerRuntimeCatalogItem[],
  registeredDshModels: readonly RegisteredDshModelDescriptor[],
  request: { runtime?: string; model?: string; computerRequestRef?: string },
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
        `Unknown worker runtime "${requestedRuntime}". Supported runtimes: ${workerRuntimes.join(', ')}.`,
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

  if (request.computerRequestRef && targetRuntime === 'dsh') {
    return reject(
      'computer_use_requires_cli_worker',
      'Computer assignment requires an external CLI worker (codex, claude, or antigravity). Pass runtime explicitly using an available CLI worker.',
    );
  }

  const modelPolicy = config.workerPolicy?.runtime_models?.[targetRuntime];
  const whitelist = modelPolicy?.allowed_models && modelPolicy.allowed_models.length > 0 ? modelPolicy.allowed_models : null;
  const overrideDefault = modelPolicy?.default_model ?? null;
  const requestedModel = request.model?.trim() || undefined;

  if (targetRuntime === 'dsh') {
    const targetModelId = requestedModel ?? overrideDefault;
    if (requestedModel) {
      if (whitelist && !whitelist.includes(requestedModel)) {
        return reject(
          'worker_model_not_allowed',
          `Model "${requestedModel}" is outside the allowed model list for dsh.`,
        );
      }
      const descriptor = resolveDshModelDescriptor(requestedModel, config, registeredDshModels);
      if (!descriptor) {
        return reject(
          'worker_model_not_allowed',
          `Model "${requestedModel}" is not registered on this node for dsh.`,
        );
      }
      return { ok: true, runtime: 'dsh', dshRoute: descriptor, resolvedModel: requestedModel };
    }
    if (targetModelId) {
      if (whitelist && !whitelist.includes(targetModelId)) {
        return reject(
          'worker_model_not_allowed',
          `Configured default model "${targetModelId}" is outside the allowed model list for dsh.`,
        );
      }
      const descriptor = resolveDshModelDescriptor(targetModelId, config, registeredDshModels);
      if (!descriptor) {
        return reject(
          'worker_model_not_allowed',
          `Configured default model "${targetModelId}" is no longer registered on this node for dsh.`,
        );
      }
      return { ok: true, runtime: 'dsh', dshRoute: descriptor, resolvedModel: targetModelId };
    }
    const currentDshName = effectiveDshBaseModel(config, entry, registeredDshModels) ?? config.model;
    if (whitelist) {
      if (!whitelist.includes(currentDshName) && !whitelist.includes(config.model)) {
        return reject(
          'worker_model_not_allowed',
          `Default dsh model "${currentDshName}" is outside the allowed model list; specify a model from allowed_models.`,
        );
      }
    }
    return { ok: true, runtime: 'dsh', resolvedModel: currentDshName };
  }

  // External CLI runtime (codex / claude / antigravity)
  if (requestedModel) {
    if (whitelist) {
      if (!whitelist.includes(requestedModel)) {
        return reject(
          'worker_model_not_allowed',
          `Model "${requestedModel}" is outside the allowed model list for ${targetRuntime}.`,
        );
      }
      return { ok: true, runtime: targetRuntime, cliModel: requestedModel, resolvedModel: requestedModel };
    }
    if (entry.model_probe_status === 'ready') {
      const known = new Set(entry.models.map(item => item.id));
      if (overrideDefault) known.add(overrideDefault);
      if (!known.has(requestedModel)) {
        return reject(
          'worker_model_not_allowed',
          `Model "${requestedModel}" is not in the currently available model list for ${targetRuntime}.`,
        );
      }
      return { ok: true, runtime: targetRuntime, cliModel: requestedModel, resolvedModel: requestedModel };
    }
    if (entry.model_probe_status === 'cached') {
      const known = new Set(entry.models.map(item => item.id));
      if (overrideDefault) known.add(overrideDefault);
      if (!known.has(requestedModel)) {
        return reject(
          'worker_model_not_allowed',
          `Model "${requestedModel}" is not in the cached model list for ${targetRuntime}. Refresh node worker models or add it explicitly in settings.`,
        );
      }
      return { ok: true, runtime: targetRuntime, cliModel: requestedModel, resolvedModel: requestedModel };
    }
    // unavailable or unprobed with no whitelist: pass through to CLI itself so CLI validates authoritatively.
    return { ok: true, runtime: targetRuntime, cliModel: requestedModel, resolvedModel: requestedModel };
  }

  // No explicit model requested (default path)
  if (overrideDefault) {
    if (whitelist && !whitelist.includes(overrideDefault)) {
      return reject(
        'worker_model_not_allowed',
        `Configured default model "${overrideDefault}" is outside the allowed model list for ${targetRuntime}.`,
      );
    }
    return { ok: true, runtime: targetRuntime, cliModel: overrideDefault, resolvedModel: overrideDefault };
  }
  if (whitelist) {
    const cliDefault = entry.default_model;
    if (!cliDefault || !whitelist.includes(cliDefault)) {
      return reject(
        'worker_model_not_allowed',
        `${targetRuntime} restricts allowed_models and its default model is not in the whitelist; specify an allowed model or update settings.`,
      );
    }
    // Always pass the validated model explicitly when a whitelist is active so the CLI cannot drift outside it.
    return { ok: true, runtime: targetRuntime, cliModel: cliDefault, resolvedModel: cliDefault };
  }
  return { ok: true, runtime: targetRuntime, resolvedModel: entry.default_model ?? undefined };
}

/** Format a compact dynamic runtime-context notice describing available workers without mutating static prompt prefix. */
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
  if (!configuredDefaultDisabled && allowed.length <= 1 && !hasModelCustomization && !anyCatalogModels) return null;

  const lines: string[] = [
    configuredDefaultDisabled
      ? `Available background worker runtimes (configured default "${effectiveDefault}" is currently disabled on this node; pass an explicit runtime from the list below and omit model by default):`
      : 'Available background worker runtimes (omit runtime & model by default):',
  ];
  if (allowed.length === 0) {
    lines.push('- (none enabled on this node)');
  }
  for (const runtime of allowed) {
    const entry = catalogEntryFor(runtime, config, catalog, registeredDshModels);
    const tag = runtime === effectiveDefault ? `${runtime} [default]` : runtime;
    if (!entry.available) {
      lines.push(`- ${tag}: unavailable (CLI not found on node)`);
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

    const fullModels = whitelist ? [...whitelist] : entry.models.map(item => item.id);
    // Prioritize default model first when truncating long lists.
    const orderedModels = defaultModel && fullModels.includes(defaultModel)
      ? [defaultModel, ...fullModels.filter(m => m !== defaultModel)]
      : fullModels;
    const shown = orderedModels.slice(0, MAX_CONTEXT_MODELS_PER_RUNTIME);
    const extraCount = orderedModels.length - shown.length;
    const listLabel = whitelist ? 'allowed_models' : 'models';
    const modelsPart = shown.length > 0
      ? `${listLabel}=[${shown.join(', ')}${extraCount > 0 ? `, ... (+${extraCount} more)` : ''}]${whitelist ? ' (restricted)' : ''}`
      : `models=unavailable (${entry.model_probe_status})`;
    lines.push(`- ${tag}: ${entry.model_probe_status} | ${defaultPart} | ${modelsPart}`);
  }
  return lines.join('\n');
}
