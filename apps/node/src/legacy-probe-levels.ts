// Exact probe output from 0.2.2-rc.5 for changed native models, plus the
// legacy Flash route. Migration evidence only, never a source of new choices.
// See feat-1273 M2 for how the two locked catalogs were compared.
const qwen = {
  "deepseek-v4-flash-0731": "high,max",
  "deepseek-v4-pro": "high,max",
  "deepseek-v4-pro-0813": "high,max",
  "deepseek-v4.1-flash": "low,high,max",
  "deepseek-v4.1-flash-1017": "low,high,max",
  "qwen3.8-flash": "low,medium,xhigh",
  "qwen3.8-max": "low,medium,xhigh",
};

export const legacyProbeLevels: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "baseten": {
    "deepseek-ai/DeepSeek-V4.1-Flash-1017": "off,low,medium,high,max",
    "deepseek-ai/DeepSeek-V4.1-Flash-1017-Fast": "off,low,medium,high,max",
    "moonshotai/Kimi-K3.1-Pro": "off,minimal,low,medium,high",
  },
  "deepseek": {
    "deepseek-v4-pro": "off,high,max",
    "deepseek-flash": "off,low,high,max",
  },
  "google": {
    "gemini-flash-latest": "minimal,low,medium,high",
  },
  "huggingface": {
    "deepseek-ai/DeepSeek-V4-Flash": "off,minimal,low,medium,high",
    "deepseek-ai/DeepSeek-V4-Flash-0731": "high,max",
    "deepseek-ai/DeepSeek-V4-Flash-Vision-Exp": "low,high,max",
    "deepseek-ai/DeepSeek-V4-Pro": "high",
    "deepseek-ai/DeepSeek-V4-Pro-0813": "low,high,max",
    "deepseek-ai/DeepSeek-V4.1-Flash": "off,low,high,xhigh,max",
    "deepseek-ai/DeepSeek-V4.1-Flash-1017": "low,high,max",
    "Qwen/Qwen3.8-27B": "low,medium,xhigh",
    "thinkingmachines/Inkling": "low,medium,high",
    "thinkingmachines/Inkling-2-Small": "off,minimal,low,medium,high,max",
    "zai-org/GLM-5.2": "off,minimal,low,medium,high",
  },
  "openrouter": {
    "~google/gemini-flash-latest": "low,medium,high,xhigh",
  },
  "qwen-token-plan": qwen,
  "qwen-token-plan-cn": qwen,
  "qwen-token-plan-individual": qwen,
  "qwen-token-plan-individual-cn": qwen,
  "radius": {
    "mistral-large-4": "off,high",
    "recursive/flint": "low",
  },
  "vercel-ai-gateway": {
    "anthropic/claude-opus-5.5": "off,minimal,low,medium,high,xhigh,max",
    "anthropic/claude-opus-5.5-batch": "off,minimal,low,medium,high,xhigh,max",
    "anthropic/claude-opus-5.5-fast": "off,minimal,low,medium,high,xhigh,max",
    "anthropic/claude-sonnet-5.5": "off,minimal,low,medium,high,xhigh,max",
    "anthropic/claude-sonnet-5.5-batch": "off,minimal,low,medium,high,xhigh,max",
  },
};
