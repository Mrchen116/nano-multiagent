import type { NodeConfigurationFile } from "./configuration.js";
type Model =
  NodeConfigurationFile["llm"]["providers"][number]["models"][number];

/** Return supported reasoning effort levels for a node-configured model when declared. */
export function supportedReasoningLevels(model: Model): string[] | undefined {
  const levels =
    typeof model.reasoning === "object"
      ? model.reasoning.levels
      : model.extra_request_body?.thinking
        ? ["high"]
        : undefined;
  return levels?.length ? [...levels] : undefined;
}

/** Select an explicit native effort for the existing static adaptive request. */
export function defaultReasoning(model: Model): string | undefined {
  return typeof model.reasoning === "object"
    ? model.reasoning.default
    : model.extra_request_body?.thinking &&
        (model.extra_request_body.thinking as { type?: string }).type ===
          "adaptive"
      ? "high"
      : undefined;
}

function nativeModel(model: Model, anthropic: boolean) {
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
  const levels =
    typeof model.reasoning === "object"
      ? model.reasoning.levels
      : extra?.thinking
        ? ["high"]
        : undefined;
  return {
    id: model.id ?? model.name,
    ...(model.display_name ? {name: model.display_name} : {}),
    ...(model.max_tokens ? {maxTokens: model.max_tokens} : {}),
    ...(model.input ? {input: model.input} : {}),
    contextWindow: model.context_window,
    ...(levels?.length
      ? {
          reasoningEfforts: Object.fromEntries(
            levels.map((level) => [
              level === "none" ? "off" : level,
              level === "none" ? null : level,
            ]),
          ),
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
        ...(provider.name === "openai-codex" ? {headers: {version: "0.169.1"}} : {}),
        ...(provider.base_url ? {baseURL: provider.base_url} : {}),
        ...(provider.protocol ? {api: provider.protocol} : {}),
        models: provider.models.map(model => nativeModel(model, provider.protocol === "anthropic-messages")),
      };
      continue;
    }
    // The child environment survives live edits, so removing another service must not rebind this key.
    const credential = `NANO_PROVIDER_${Buffer.from(provider.name).toString("hex").toUpperCase()}_KEY`;
    if (provider.api_key) env[credential] = provider.api_key;
    else if (!provider.credential_stored &&
      ["127.0.0.1", "localhost", "[::1]"].includes(
        new URL(provider.base_url!).hostname,
      )
    )
      env[credential] = "nano-local-proxy";
    providers[provider.name] = {
      ...(provider.display_name ? {displayName: provider.display_name} : {}),
      api: provider.protocol ?? (
        provider.name === "anthropic"
          ? "anthropic-messages"
          : "openai-completions"),
      baseURL: provider.base_url,
      defaultInput: ["text", "image"],
      ...(env[credential] ? { apiKeyEnv: credential } : {}),
      models: provider.models.map((model) =>
        nativeModel(model, provider.protocol === 'anthropic-messages' || provider.name === "anthropic"),
      ),
    };
  }
  return { providers, env };
}
