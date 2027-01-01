import { officialDeepSeek as DEEPSEEK_OFFICIAL, isOfficialDeepSeekEndpoint } from "@nano/dsh-integration/client";
import type { NodeConfigurationFile } from "./configuration.js";
import { legacyProbeLevels } from "./legacy-probe-levels.js";
import { BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_CATALOG_VERSION } from "@nano/product-contracts/builtin-model-catalog";
import {
  REASONING_EFFORT_LEVELS,
  type ModelProvider,
  type ReasoningEffortLevel,
  type ReasoningEffortsMap,
} from "./model-types.js";

type Model =
  NodeConfigurationFile["llm"]["providers"][number]["models"][number];

export interface RuntimeModelReasoningFallback {
  default?: string;
  levels: readonly string[];
}

export type ResolvedModelReasoningDescriptor =
  | { kind: "fixed" }
  | {
      kind: "selectable";
      default: string;
      levels: string[];
    };

const LEVEL_SET = new Set<string>(REASONING_EFFORT_LEVELS);
export { DEEPSEEK_OFFICIAL, isOfficialDeepSeekEndpoint };

/** Translate a saved service reference to a DSH route without reclassifying third-party endpoints. */
export function effectiveDshProvider(provider: ModelProvider): string {
  if (provider.name === DEEPSEEK_OFFICIAL && (!provider.native || !isOfficialDeepSeekEndpoint(provider.base_url))) {
    throw new Error("deepseek-official is reserved for the official DeepSeek endpoint");
  }
  return provider.native && provider.name === "deepseek" && isOfficialDeepSeekEndpoint(provider.base_url)
    ? DEEPSEEK_OFFICIAL : provider.name;
}

/** Recognize an exact legacy probe before changing the source service identity. */
export function isLegacyNativeProbe(model: Model, provider?: ModelProvider): boolean {
  const spec = model.reasoning;
  if (!provider?.native || !spec || typeof spec !== "object" || !spec.levels?.length ||
      spec.default !== undefined || model.reasoning_efforts || model.extra_request_body) return false;
  if (provider.name === "deepseek" && effectiveDshProvider(provider) !== DEEPSEEK_OFFICIAL) return false;
  return legacyProbeLevels[provider.name]?.[model.id ?? model.name] === spec.levels.join(",");
}

function pickDefaultLevel(levels: readonly string[], declared?: string, fallback?: string): string {
  if (declared) {
    if (levels.includes(declared)) return declared;
    if (declared === "none" && levels.includes("off")) return "off";
    throw new Error(`Unsupported default reasoning effort: ${declared}`);
  }
  if (fallback && levels.includes(fallback)) return fallback;
  if (levels.includes("off")) return "off";
  if (levels.includes("none")) return "none";
  if (levels.includes("medium")) return "medium";
  if (levels.includes("high")) return "high";
  return levels[0]!;
}

function orderedLevelsFromEfforts(efforts: ReasoningEffortsMap): ReasoningEffortLevel[] {
  return REASONING_EFFORT_LEVELS.filter((level) => efforts[level] !== undefined);
}

/** Project a model's declared reasoning configuration into the editable `reasoning_efforts` map. */
export function projectReasoningEfforts(model: Model): ReasoningEffortsMap | undefined {
  if (model.reasoning_efforts && Object.keys(model.reasoning_efforts).length > 0) {
    const out: ReasoningEffortsMap = {};
    for (const level of orderedLevelsFromEfforts(model.reasoning_efforts)) {
      out[level] = model.reasoning_efforts[level]!;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  if (typeof model.reasoning === "object" && model.reasoning.levels?.length) {
    const out: ReasoningEffortsMap = {};
    for (const rawLevel of model.reasoning.levels) {
      const mapped = rawLevel === "none" ? "off" : rawLevel;
      if (!LEVEL_SET.has(mapped)) continue;
      const level = mapped as ReasoningEffortLevel;
      out[level] = level === "off" ? null : level;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  return undefined;
}

/** Resolve unified reasoning metadata from explicit node config or DSH runtime fallback. */
export function resolveModelReasoning(
  model: Model,
  provider?: ModelProvider,
  runtimeFallback?: RuntimeModelReasoningFallback,
): ResolvedModelReasoningDescriptor | undefined {
  if (model.reasoning_efforts && Object.keys(model.reasoning_efforts).length > 0) {
    const levels = orderedLevelsFromEfforts(model.reasoning_efforts);
    if (levels.length > 0) {
      const explicitDefault =
        typeof model.reasoning === "object" ? model.reasoning.default : undefined;
      return {
        kind: "selectable",
        default: pickDefaultLevel(levels, explicitDefault),
        levels,
      };
    }
  }
  if (model.reasoning === "fixed") {
    return { kind: "fixed" };
  }
  const route = provider?.native ? effectiveDshProvider(provider) : undefined;
  const declared = typeof model.reasoning === "object" && !isLegacyNativeProbe(model, provider)
    ? model.reasoning : undefined;
  if (!declared?.levels?.length && model.extra_request_body?.thinking) {
    return { kind: "selectable", default: "high", levels: ["high"] };
  }
  const entry = route && route !== "deepseek" ? BUILTIN_MODEL_CATALOG.find(item => item.provider === route) : undefined;
  const listed = entry?.models.find(item => item.id === (model.id ?? model.name));
  const observed = provider?.native && model.observed_reasoning?.version === BUILTIN_MODEL_CATALOG_VERSION
    ? model.observed_reasoning : undefined;
  const fallback = runtimeFallback ?? observed ?? (listed ? listed.reasoning : entry?.unlistedReasoning);
  let levels = declared?.levels?.length ? declared.levels : fallback?.levels;
  if (!levels?.length) return undefined;
  if (entry && declared?.levels?.length && fallback) {
    // A hand-written range can narrow the adapter, but cannot add unsupported levels.
    levels = levels.filter(level => fallback.levels.includes(level === "none" ? "off" : level));
    if (!levels.length) throw new Error(`No supported reasoning effort for ${model.name}`);
  }
  return { kind: "selectable", default: pickDefaultLevel(levels, declared?.default, fallback?.default), levels: [...levels] };
}

/** Return undefined for undeclared abilities and an empty list for explicitly fixed reasoning. */
export function supportedReasoningLevels(
  model: Model,
  provider?: ModelProvider,
  runtimeFallback?: RuntimeModelReasoningFallback,
): string[] | undefined {
  const resolved = resolveModelReasoning(model, provider, runtimeFallback);
  return resolved?.kind === "selectable" ? resolved.levels : resolved ? [] : undefined;
}

/** Send the exact default advertised in the model selector. */
export function defaultReasoning(
  model: Model,
  provider?: ModelProvider,
  runtimeFallback?: RuntimeModelReasoningFallback,
): string | undefined {
  const resolved = resolveModelReasoning(model, provider, runtimeFallback);
  return resolved?.kind === "selectable" ? resolved.default : undefined;
}

function nativeModel(
  model: Model,
  anthropic: boolean,
  isNative: boolean,
) {
  const extra = model.extra_request_body;
  if (
    extra &&
    Object.keys(extra).length &&
    (!anthropic ||
      Object.keys(extra).length !== 1 ||
      JSON.stringify(extra.thinking) !== JSON.stringify({ type: "adaptive" }))
  ) {
    throw new Error(
      `Model ${model.name} has unsupported extra_request_body; map it to native pi-ai configuration before migration`,
    );
  }
  let reasoningEfforts: ReasoningEffortsMap | undefined;
  if (model.reasoning_efforts && Object.keys(model.reasoning_efforts).length > 0) {
    reasoningEfforts = {};
    for (const level of orderedLevelsFromEfforts(model.reasoning_efforts)) {
      reasoningEfforts[level] = model.reasoning_efforts[level]!;
    }
  } else if (!isNative || extra?.thinking) {
    const levels =
      typeof model.reasoning === "object"
        ? model.reasoning.levels
        : extra?.thinking
          ? ["high"]
          : undefined;
    if (levels?.length) {
      reasoningEfforts = Object.fromEntries(
        levels.map((level) => [
          level === "none" ? "off" : level,
          level === "none" || level === "off" ? null : level,
        ]),
      ) as ReasoningEffortsMap;
    }
  }
  return {
    id: model.id ?? model.name,
    ...(model.display_name ? { name: model.display_name } : {}),
    ...(model.max_tokens ? { maxTokens: model.max_tokens } : {}),
    ...(model.input ? { input: model.input } : {}),
    contextWindow: model.context_window,
    ...(reasoningEfforts && Object.keys(reasoningEfforts).length > 0
      ? {
          reasoningEfforts,
          ...(anthropic ? { compat: { forceAdaptiveThinking: true } } : {}),
        }
      : {}),
  };
}

function nativeRestrictions(provider: ModelProvider, official: boolean) {
  // Native discovery owns the catalog. Carry local restrictions separately
  // so a fixed or deliberately narrower model has the same /effort choices.
  const effortOverrides: Record<string, Record<string, string>> = {};
  for (const model of provider.models) {
    const id = model.id ?? model.name;
    // pi-ai already handles explicit parameter mappings in nativeModel.
    if (!official && (model.reasoning_efforts || model.extra_request_body?.thinking)) continue;
    const manual = model.reasoning_efforts || model.extra_request_body?.thinking ||
      model.reasoning === "fixed" ||
      (typeof model.reasoning === "object" && model.reasoning.levels?.length && !isLegacyNativeProbe(model, provider));
    if (!manual) continue;
    const resolved = resolveModelReasoning(model, provider);
    if (!resolved) continue;
    const levels = resolved.kind === 'fixed' ? [] : resolved.levels;
    effortOverrides[id] = Object.fromEntries(levels.map(level => {
      const choice = level === 'none' ? 'off' : level;
      const mapped = model.reasoning_efforts?.[choice as ReasoningEffortLevel];
      return [choice, mapped === null ? 'off' : mapped ?? choice];
    }));
  }
  return Object.keys(effortOverrides).length ? { effortOverrides } : {};
}

/** Keep selected DSH routes distinct from user-facing provider and model references. */
export function providerProfiles(config: NodeConfigurationFile["llm"]) {
  const providers: Record<string, unknown> = {};
  const env: NodeJS.ProcessEnv = {};
  for (const provider of config.providers) {
    const route = effectiveDshProvider(provider);
    if (route === DEEPSEEK_OFFICIAL) {
      providers[route] = {
        models: provider.models.map(model => ({
          id: model.id ?? model.name,
          ...(model.max_tokens && { maxTokens: model.max_tokens }),
        })),
        ...nativeRestrictions(provider, true),
        ...(provider.name === "deepseek" && { legacyDeepSeek: true }),
      };
      continue;
    }
    if (provider.native) {
      const protocol = provider.protocol ?? (provider.name === "deepseek" ? "openai-completions" : undefined);
      providers[provider.name] = {
        ...nativeRestrictions(provider, false),
        // Product labels belong to this service; the built-in catalog retains its provider identity.
        ...(provider.name === "openai-codex" ? { headers: { version: "0.169.1" } } : {}),
        ...(provider.base_url ? { baseURL: provider.base_url } : {}),
        ...(protocol ? { api: protocol } : {}),
        models: provider.models.map((model) =>
          nativeModel(model, protocol === "anthropic-messages", true),
        ),
      };
      continue;
    }
    // The child environment survives live edits, so removing another service must not rebind this key.
    const credential = `NANO_PROVIDER_${Buffer.from(provider.name).toString("hex").toUpperCase()}_KEY`;
    const protocol =
      provider.protocol ??
      (provider.name === "anthropic" ? "anthropic-messages" : "openai-completions");
    if (provider.api_key) env[credential] = provider.api_key;
    else if (
      // Only unmarked, file-configured loopback routes need a startup placeholder.
      // Interactive setup writes a native record even for a keyless service (false).
      provider.credential_stored === undefined &&
      ["127.0.0.1", "localhost", "[::1]"].includes(
        new URL(provider.base_url!).hostname,
      )
    )
      env[credential] = "nano-local-proxy";
    providers[provider.name] = {
      ...(provider.display_name ? { displayName: provider.display_name } : {}),
      api: protocol,
      baseURL: provider.base_url,
      defaultInput: ["text", "image"],
      ...(env[credential] ? { apiKeyEnv: credential } : {}),
      models: provider.models.map((model) =>
        nativeModel(model, protocol === "anthropic-messages", false),
      ),
    };
  }
  return { providers, env };
}
