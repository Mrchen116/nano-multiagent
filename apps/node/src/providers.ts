import type { NodeConfigurationFile } from "./configuration.js";
import {
  REASONING_EFFORT_LEVELS,
  type ReasoningEffortLevel,
  type ReasoningEffortsMap,
} from "./model-types.js";

type Model =
  NodeConfigurationFile["llm"]["providers"][number]["models"][number];

export interface RuntimeModelReasoningFallback {
  default?: string;
  levels: string[];
}

export type ResolvedModelReasoningDescriptor =
  | { kind: "fixed" }
  | {
      kind: "selectable";
      default: string;
      levels: string[];
      wireEfforts?: ReasoningEffortsMap;
    };

const LEVEL_SET = new Set<string>(REASONING_EFFORT_LEVELS);

function pickDefaultLevel(levels: readonly string[], preferred?: string): string {
  if (preferred && levels.includes(preferred)) return preferred;
  if (levels.includes("medium")) return "medium";
  if (levels.includes("high")) return "high";
  return levels.find((level) => level !== "off" && level !== "none") ?? levels[0]!;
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
        wireEfforts: model.reasoning_efforts,
      };
    }
  }
  if (model.reasoning === "fixed") {
    return { kind: "fixed" };
  }
  if (typeof model.reasoning === "object" && model.reasoning.levels?.length) {
    const levels = [...model.reasoning.levels];
    return {
      kind: "selectable",
      default: pickDefaultLevel(levels, model.reasoning.default),
      levels,
    };
  }
  if (model.extra_request_body?.thinking) {
    return { kind: "selectable", default: "high", levels: ["high"] };
  }
  if (runtimeFallback?.levels.length) {
    const levels = [...runtimeFallback.levels];
    return {
      kind: "selectable",
      default: pickDefaultLevel(levels, runtimeFallback.default),
      levels,
    };
  }
  return undefined;
}

/** Return supported reasoning effort levels for a node-configured model when declared. */
export function supportedReasoningLevels(
  model: Model,
  runtimeFallback?: RuntimeModelReasoningFallback,
): string[] | undefined {
  const resolved = resolveModelReasoning(model, runtimeFallback);
  return resolved?.kind === "selectable" && resolved.levels.length > 0
    ? [...resolved.levels]
    : undefined;
}

/** Select an explicit native effort when declared as default on the model config. */
export function defaultReasoning(
  model: Model,
  runtimeFallback?: RuntimeModelReasoningFallback,
): string | undefined {
  if (typeof model.reasoning === "object" && model.reasoning.default) {
    return model.reasoning.default;
  }
  if (
    model.extra_request_body?.thinking &&
    (model.extra_request_body.thinking as { type?: string }).type === "adaptive"
  ) {
    return "high";
  }
  return runtimeFallback?.default;
}

function nativeModel(
  model: Model,
  anthropic: boolean,
  isNative: boolean,
  providerName: string,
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
  } else if (!isNative || providerName === "openai-codex" || extra?.thinking) {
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
          level === "none" ? null : level,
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

/** Map the node's existing proxy routes into the native pi-ai provider catalog. */
export function providerProfiles(config: NodeConfigurationFile["llm"]) {
  const providers: Record<string, unknown> = {};
  const env: NodeJS.ProcessEnv = {};
  for (const provider of config.providers) {
    if (provider.native) {
      providers[provider.name] = {
        // Product labels belong to this service; the built-in catalog retains its provider identity.
        ...(provider.name === "openai-codex" ? { headers: { version: "0.169.1" } } : {}),
        ...(provider.base_url ? { baseURL: provider.base_url } : {}),
        ...(provider.protocol ? { api: provider.protocol } : {}),
        models: provider.models.map((model) =>
          nativeModel(model, provider.protocol === "anthropic-messages", true, provider.name),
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
      protocol !== "google-generative-ai" &&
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
        nativeModel(model, protocol === "anthropic-messages", false, provider.name),
      ),
    };
  }
  return { providers, env };
}
