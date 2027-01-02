import { isCustomAcpWorkerRuntime, type WorkerRuntime } from "@nano/product-contracts/worker-runtimes";
import { serviceMonogram } from "../models/humanize-model-label";
import { OFFICIAL_BRAND_SVGS, type BrandSvgKey } from "./brand-svg-paths";
import "./brand-logo.css";

export type BrandTileTone =
  | "crewden"
  | "openai"
  | "chatgpt"
  | "claude"
  | "antigravity"
  | "deepseek"
  | "gemini"
  | "qwen"
  | "kimi"
  | "neutral";

export interface ResolvedBrandDescriptor {
  svgKey: BrandSvgKey;
  tone: BrandTileTone;
}

function matchAcpToolBrand(token: string): ResolvedBrandDescriptor | null {
  const s = token.toLowerCase();
  if (s.includes("opencode")) return { svgKey: "opencode", tone: "neutral" };
  if (s.includes("cursor")) return { svgKey: "cursor", tone: "neutral" };
  if (s.includes("gemini")) return { svgKey: "google", tone: "gemini" };
  if (s.includes("kiro")) return { svgKey: "kiro", tone: "neutral" };
  if (s.includes("kimi") || s.includes("moonshot")) return { svgKey: "moonshotai", tone: "kimi" };
  if (s.includes("qwen") || s.includes("tongyi")) return { svgKey: "alibaba", tone: "qwen" };
  if (s.includes("copilot")) return { svgKey: "github-copilot", tone: "neutral" };
  if (s.includes("grok") || s.includes("xai")) return { svgKey: "grok", tone: "neutral" };
  if (s.includes("claude")) return { svgKey: "claude", tone: "claude" };
  if (s.includes("codex") || s.includes("openai")) return { svgKey: "openai", tone: "openai" };
  if (s.includes("antigravity") || /\bagy\b/.test(s)) return { svgKey: "antigravity", tone: "antigravity" };
  if (s.includes("minimax")) return { svgKey: "minimax", tone: "neutral" };
  if (s.includes("mistral") || s.includes("vibe")) return { svgKey: "mistral", tone: "neutral" };
  return null;
}

/** Resolve the authentic official vector brand glyph for an execution runtime. */
export function resolveRuntimeBrand(
  runtime: WorkerRuntime | string,
  meta?: { displayName?: string | null; command?: string | null },
): ResolvedBrandDescriptor {
  if (runtime === "dsh") return { svgKey: "crewden", tone: "crewden" };
  if (runtime === "codex") return { svgKey: "openai", tone: "openai" };
  if (runtime === "claude") return { svgKey: "claude", tone: "claude" };
  if (runtime === "antigravity") return { svgKey: "antigravity", tone: "antigravity" };

  const slug = isCustomAcpWorkerRuntime(runtime) ? runtime.slice(4) : runtime;
  const candidates = [slug, meta?.command ?? "", meta?.displayName ?? ""].filter(Boolean);
  for (const candidate of candidates) {
    const matched = matchAcpToolBrand(candidate);
    if (matched) return matched;
  }
  return { svgKey: "acp", tone: "neutral" };
}

/** Resolve the authentic official vector brand glyph for an LLM model service provider, or null for unknown private endpoints. */
export function resolveProviderBrand(
  providerIdOrSource: string | null | undefined,
  meta?: { displayName?: string | null; baseUrl?: string | null },
): ResolvedBrandDescriptor | null {
  const hay = [
    providerIdOrSource ?? "",
    meta?.displayName ?? "",
    meta?.baseUrl ?? "",
  ]
    .join(" ")
    .toLowerCase();

  if (!hay.trim()) return null;
  if (hay.includes("openai-codex") || hay.includes("codex_oauth") || hay.includes("codexoauth") || hay.includes("chatgpt")) {
    return { svgKey: "openai", tone: "chatgpt" };
  }
  if (hay.includes("openrouter")) return { svgKey: "openrouter", tone: "neutral" };
  if (hay.includes("opencode")) return { svgKey: "opencode", tone: "neutral" };
  if (hay.includes("deepseek")) return { svgKey: "deepseek", tone: "deepseek" };
  if (hay.includes("anthropic") || hay.includes("claude")) return { svgKey: "claude", tone: "claude" };
  if (hay.includes("gemini") || hay.includes("generativelanguage.googleapis") || /\bgoogle\b/.test(hay) || hay.includes("vertex")) {
    return { svgKey: "google", tone: "gemini" };
  }
  if (hay.includes("xai") || hay.includes("x.ai") || hay.includes("grok")) return { svgKey: "xai", tone: "neutral" };
  if (hay.includes("qwen") || hay.includes("dashscope") || hay.includes("alibaba") || hay.includes("aliyun")) {
    return { svgKey: "alibaba", tone: "qwen" };
  }
  if (hay.includes("moonshot") || hay.includes("kimi")) return { svgKey: "moonshotai", tone: "kimi" };
  if (hay.includes("minimax")) return { svgKey: "minimax", tone: "neutral" };
  if (hay.includes("zhipu") || hay.includes("bigmodel") || /\bglm\b/.test(hay) || /\bzai\b/.test(hay) || hay.includes("z.ai")) {
    return { svgKey: "zhipuai", tone: "neutral" };
  }
  if (hay.includes("mistral")) return { svgKey: "mistral", tone: "neutral" };
  if (hay.includes("groq")) return { svgKey: "groq", tone: "neutral" };
  if (hay.includes("perplexity")) return { svgKey: "perplexity", tone: "neutral" };
  if (hay.includes("together")) return { svgKey: "togetherai", tone: "neutral" };
  if (hay.includes("siliconflow")) return { svgKey: "siliconflow", tone: "neutral" };
  if (hay.includes("ollama")) return { svgKey: "ollama-cloud", tone: "neutral" };
  if (hay.includes("lmstudio") || hay.includes("lm-studio")) return { svgKey: "lmstudio", tone: "neutral" };
  if (hay.includes("cohere")) return { svgKey: "cohere", tone: "neutral" };
  if (hay.includes("copilot") || hay.includes("models.inference.ai.azure") || hay.includes("github")) {
    return { svgKey: "github-copilot", tone: "neutral" };
  }
  if (hay.includes("azure")) return { svgKey: "azure", tone: "gemini" };
  if (hay.includes("ant-ling") || hay.includes("bailing")) return { svgKey: "bailing", tone: "neutral" };
  if (hay.includes("bedrock") || hay.includes("amazonaws")) return { svgKey: "amazon-bedrock", tone: "neutral" };
  if (hay.includes("nvidia")) return { svgKey: "nvidia", tone: "neutral" };
  if (/\bmeta\b/.test(hay) || hay.includes("llama")) return { svgKey: "llama", tone: "neutral" };
  if (hay.includes("baseten")) return { svgKey: "baseten", tone: "neutral" };
  if (hay.includes("cerebras")) return { svgKey: "cerebras", tone: "neutral" };
  if (hay.includes("cloudflare")) return { svgKey: "cloudflare-workers-ai", tone: "neutral" };
  if (hay.includes("fireworks")) return { svgKey: "fireworks-ai", tone: "neutral" };
  if (hay.includes("huggingface") || hay.includes("hugging face")) return { svgKey: "huggingface", tone: "neutral" };
  if (hay.includes("vercel")) return { svgKey: "vercel", tone: "neutral" };
  if (hay.includes("xiaomi") || /\bmimo\b/.test(hay)) return { svgKey: "xiaomi", tone: "neutral" };
  if (hay.includes("api.openai.com") || /\bopenai\b/.test(hay)) return { svgKey: "openai", tone: "openai" };
  // Providers without an authentic official SVG in local upstream packs (e.g. `radius`) intentionally fall back to monogram tiles rather than fabricated icons.
  return null;
}

export interface RuntimeBrandTileProps {
  runtime: WorkerRuntime | string;
  displayName?: string | null;
  command?: string | null;
  size?: "xs" | "sm" | "md";
  muted?: boolean;
  className?: string;
}

/** Rounded brand logo tile for built-in and external ACP execution engines. */
export function RuntimeBrandTile({
  runtime,
  displayName,
  command,
  size = "md",
  muted = false,
  className = "",
}: RuntimeBrandTileProps) {
  const { svgKey, tone } = resolveRuntimeBrand(runtime, { displayName, command });
  const Svg = OFFICIAL_BRAND_SVGS[svgKey];
  return (
    <span
      className={`im-brand-tile im-brand-tile--${size} im-brand-tile--${tone}${muted ? " is-muted" : ""}${className ? ` ${className}` : ""}`}
      data-brand-key={svgKey}
      aria-hidden="true"
    >
      <Svg className="im-brand-tile-svg" />
    </span>
  );
}

export interface ProviderBrandTileProps {
  provider: string | null | undefined;
  displayName?: string | null;
  baseUrl?: string | null;
  size?: "xs" | "sm" | "md";
  className?: string;
}

/** Rounded brand logo tile for LLM model providers, with monogram fallback for unknown custom endpoints. */
export function ProviderBrandTile({
  provider,
  displayName,
  baseUrl,
  size = "md",
  className = "",
}: ProviderBrandTileProps) {
  const resolved =
    provider === "custom" && !baseUrl?.trim() && (!displayName || displayName === "自定义 API" || displayName === "Custom API")
      ? null
      : resolveProviderBrand(provider === "custom" ? "" : provider, { displayName, baseUrl });

  if (!resolved) {
    return (
      <span
        className={`im-brand-tile im-brand-tile--${size} im-brand-tile--monogram${className ? ` ${className}` : ""}`}
        data-brand-key="monogram"
        aria-hidden="true"
      >
        {serviceMonogram(displayName || "", provider || "")}
      </span>
    );
  }

  const Svg = OFFICIAL_BRAND_SVGS[resolved.svgKey];
  return (
    <span
      className={`im-brand-tile im-brand-tile--${size} im-brand-tile--${resolved.tone}${className ? ` ${className}` : ""}`}
      data-brand-key={resolved.svgKey}
      aria-hidden="true"
    >
      <Svg className="im-brand-tile-svg" />
    </span>
  );
}
