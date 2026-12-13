/**
 * Zero-DSH static mirror of DSH's built-in configurable LLM provider catalog.
 *
 * Used by zero-LLM-API nodes to serve `model.setup(action="status")` without spawning a DSH process.
 * Drift against the pinned DSH version is guarded by `packages/dsh-integration/tests/model-setup.test.ts`.
 */

export interface BuiltinModelCatalogModel {
  readonly id: string;
  readonly name?: string;
  readonly contextWindow?: number;
  readonly maxTokens?: number;
  readonly inputModalities?: readonly ('text' | 'image')[];
}

export interface BuiltinModelCatalogEntry {
  readonly provider: string;
  readonly display_name: string;
  readonly models: readonly BuiltinModelCatalogModel[];
}

export const BUILTIN_MODEL_CATALOG: readonly BuiltinModelCatalogEntry[] = [
  {
    "provider": "amazon-bedrock",
    "display_name": "amazon-bedrock",
    "models": [
      {
        "id": "amazon.nova-2-lite-v1:0",
        "name": "Nova 2 Lite",
        "contextWindow": 1000000,
        "maxTokens": 65535,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "amazon.nova-lite-v1:0",
        "name": "Nova Lite",
        "contextWindow": 300000,
        "maxTokens": 10000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "amazon.nova-micro-v1:0",
        "name": "Nova Micro",
        "contextWindow": 128000,
        "maxTokens": 10000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "amazon.nova-pro-v1:0",
        "name": "Nova Pro",
        "contextWindow": 300000,
        "maxTokens": 10000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic.claude-fable-5",
        "name": "Claude Fable 5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic.claude-fable-5-1",
        "name": "Claude Fable 5.1",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic.claude-fable-5-2",
        "name": "Claude Fable 5.2",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic.claude-haiku-4-5-20251001-v1:0",
        "name": "Claude Haiku 4.5",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic.claude-haiku-5-5",
        "name": "Claude Haiku 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic.claude-opus-4-1-20250805-v1:0",
        "name": "Claude Opus 4.1",
        "contextWindow": 200000,
        "maxTokens": 32000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic.claude-opus-4-5-20251101-v1:0",
        "name": "Claude Opus 4.5",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic.claude-opus-4-6-v1",
        "name": "Claude Opus 4.6",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic.claude-opus-4-7",
        "name": "Claude Opus 4.7",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic.claude-opus-4-8",
        "name": "Claude Opus 4.8",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic.claude-opus-5-5",
        "name": "Claude Opus 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic.claude-sonnet-4-5-20250929-v1:0",
        "name": "Claude Sonnet 4.5",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic.claude-sonnet-4-6",
        "name": "Claude Sonnet 4.6",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic.claude-sonnet-5",
        "name": "Claude Sonnet 5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic.claude-sonnet-5-5",
        "name": "Claude Sonnet 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "apac.amazon.nova-lite-v1:0",
        "name": "Nova Lite (APAC)",
        "contextWindow": 300000,
        "maxTokens": 10000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "apac.amazon.nova-micro-v1:0",
        "name": "Nova Micro (APAC)",
        "contextWindow": 128000,
        "maxTokens": 10000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "apac.amazon.nova-pro-v1:0",
        "name": "Nova Pro (APAC)",
        "contextWindow": 300000,
        "maxTokens": 10000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "apac.anthropic.claude-sonnet-4-20250514-v1:0",
        "name": "Claude Sonnet 4 (APAC)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "au.anthropic.claude-haiku-4-5-20251001-v1:0",
        "name": "Claude Haiku 4.5 (AU)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "au.anthropic.claude-haiku-5-5",
        "name": "Claude Haiku 5.5 (AU)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "au.anthropic.claude-opus-4-6-v1",
        "name": "AU Anthropic Claude Opus 4.6",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "au.anthropic.claude-opus-4-7",
        "name": "Claude Opus 4.7 (AU)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "au.anthropic.claude-opus-4-8",
        "name": "Claude Opus 4.8 (AU)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "au.anthropic.claude-opus-5",
        "name": "Claude Opus 5 (AU)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "au.anthropic.claude-opus-5-5",
        "name": "Claude Opus 5.5 (AU)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "au.anthropic.claude-sonnet-4-5-20250929-v1:0",
        "name": "Claude Sonnet 4.5 (AU)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "au.anthropic.claude-sonnet-4-6",
        "name": "AU Anthropic Claude Sonnet 4.6",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "au.anthropic.claude-sonnet-5",
        "name": "Claude Sonnet 5 (AU)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "au.anthropic.claude-sonnet-5-5",
        "name": "Claude Sonnet 5.5 (AU)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "ca.amazon.nova-lite-v1:0",
        "name": "Nova Lite (CA)",
        "contextWindow": 300000,
        "maxTokens": 10000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek.v3-v1:0",
        "name": "DeepSeek-V3.1",
        "contextWindow": 163840,
        "maxTokens": 81920,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek.v3.2",
        "name": "DeepSeek V3.2",
        "contextWindow": 163840,
        "maxTokens": 81920,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "eu.amazon.nova-2-lite-v1:0",
        "name": "Nova 2 Lite (EU)",
        "contextWindow": 1000000,
        "maxTokens": 65535,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "eu.amazon.nova-lite-v1:0",
        "name": "Nova Lite (EU)",
        "contextWindow": 300000,
        "maxTokens": 10000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "eu.amazon.nova-micro-v1:0",
        "name": "Nova Micro (EU)",
        "contextWindow": 128000,
        "maxTokens": 10000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "eu.amazon.nova-pro-v1:0",
        "name": "Nova Pro (EU)",
        "contextWindow": 300000,
        "maxTokens": 10000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "eu.anthropic.claude-fable-5",
        "name": "Claude Fable 5 (EU)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "eu.anthropic.claude-haiku-4-5-20251001-v1:0",
        "name": "Claude Haiku 4.5 (EU)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "eu.anthropic.claude-haiku-5-5",
        "name": "Claude Haiku 5.5 (EU)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "eu.anthropic.claude-opus-4-5-20251101-v1:0",
        "name": "Claude Opus 4.5 (EU)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "eu.anthropic.claude-opus-4-6-v1",
        "name": "Claude Opus 4.6 (EU)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "eu.anthropic.claude-opus-4-7",
        "name": "Claude Opus 4.7 (EU)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "eu.anthropic.claude-opus-4-8",
        "name": "Claude Opus 4.8 (EU)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "eu.anthropic.claude-opus-5",
        "name": "Claude Opus 5 (EU)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "eu.anthropic.claude-opus-5-5",
        "name": "Claude Opus 5.5 (EU)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "eu.anthropic.claude-sonnet-4-20250514-v1:0",
        "name": "Claude Sonnet 4 (EU)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "eu.anthropic.claude-sonnet-4-5-20250929-v1:0",
        "name": "Claude Sonnet 4.5 (EU)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "eu.anthropic.claude-sonnet-4-6",
        "name": "Claude Sonnet 4.6 (EU)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "eu.anthropic.claude-sonnet-5",
        "name": "Claude Sonnet 5 (EU)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "eu.anthropic.claude-sonnet-5-5",
        "name": "Claude Sonnet 5.5 (EU)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "eu.mistral.pixtral-large-2502-v1:0",
        "name": "Pixtral Large (25.02) (EU)",
        "contextWindow": 128000,
        "maxTokens": 8192,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.amazon.nova-2-lite-v1:0",
        "name": "Nova 2 Lite (Global)",
        "contextWindow": 1000000,
        "maxTokens": 65535,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.anthropic.claude-fable-5",
        "name": "Claude Fable 5 (Global)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.anthropic.claude-fable-5-1",
        "name": "Claude Fable 5.1 (Global)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.anthropic.claude-fable-5-2",
        "name": "Claude Fable 5.2 (Global)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.anthropic.claude-haiku-4-5-20251001-v1:0",
        "name": "Claude Haiku 4.5 (Global)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.anthropic.claude-haiku-5-5",
        "name": "Claude Haiku 5.5 (Global)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.anthropic.claude-opus-4-5-20251101-v1:0",
        "name": "Claude Opus 4.5 (Global)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.anthropic.claude-opus-4-6-v1",
        "name": "Claude Opus 4.6 (Global)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.anthropic.claude-opus-4-7",
        "name": "Claude Opus 4.7 (Global)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.anthropic.claude-opus-4-8",
        "name": "Claude Opus 4.8 (Global)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.anthropic.claude-opus-5",
        "name": "Claude Opus 5 (Global)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.anthropic.claude-opus-5-5",
        "name": "Claude Opus 5.5 (Global)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.anthropic.claude-sonnet-4-20250514-v1:0",
        "name": "Claude Sonnet 4 (Global)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.anthropic.claude-sonnet-4-5-20250929-v1:0",
        "name": "Claude Sonnet 4.5 (Global)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.anthropic.claude-sonnet-4-6",
        "name": "Claude Sonnet 4.6 (Global)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.anthropic.claude-sonnet-5",
        "name": "Claude Sonnet 5 (Global)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.anthropic.claude-sonnet-5-5",
        "name": "Claude Sonnet 5.5 (Global)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.moonshotai.kimi-k3",
        "name": "Kimi K3 (Global)",
        "contextWindow": 1048576,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.moonshotai.kimi-k3.1",
        "name": "Kimi K3.1 Pro Highspeed (Global)",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.openai.gpt-5.6-luna",
        "name": "GPT-5.6 Luna (Global)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.openai.gpt-5.6-sol",
        "name": "GPT-5.6 Sol (Global)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.openai.gpt-5.6-terra",
        "name": "GPT-5.6 Terra (Global)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.openai.gpt-6-astra",
        "name": "GPT-6 Astra (Global)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.openai.gpt-6-luna",
        "name": "GPT-6 Luna (Global)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.openai.gpt-6-sol",
        "name": "GPT-6 Sol (Global)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.openai.gpt-6.1-sol",
        "name": "GPT-6.1 Sol (Global)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.openai.gpt-6.1-terra",
        "name": "GPT-6.1 Terra (Global)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.openai.gpt-6.2-astra",
        "name": "GPT-6.2 Astra (Global)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.openai.gpt-6.2-sol",
        "name": "GPT-6.2 Sol (Global)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.xai.grok-4.6",
        "name": "Grok 4.6 (Global)",
        "contextWindow": 500000,
        "maxTokens": 500000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.xai.grok-4.7",
        "name": "Grok 4.7 (Global)",
        "contextWindow": 500000,
        "maxTokens": 500000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "global.zai.glm-5.3",
        "name": "GLM-5.3 (Global)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "google.gemma-4-26b-a4b",
        "name": "Gemma 4 26B A4B IT",
        "contextWindow": 262144,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google.gemma-4-31b",
        "name": "Gemma 4 31B IT",
        "contextWindow": 262144,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google.gemma-4-e2b",
        "name": "Gemma 4 E2B IT",
        "contextWindow": 131072,
        "maxTokens": 8192,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "in.anthropic.claude-haiku-4-5-20251001-v1:0",
        "name": "Claude Haiku 4.5 (India)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "in.anthropic.claude-opus-5",
        "name": "Claude Opus 5 (India)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "in.anthropic.claude-sonnet-5",
        "name": "Claude Sonnet 5 (India)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "in.openai.gpt-5.6-luna",
        "name": "GPT-5.6 Luna (India)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "in.openai.gpt-5.6-terra",
        "name": "GPT-5.6 Terra (India)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "jp.amazon.nova-2-lite-v1:0",
        "name": "Nova 2 Lite (JP)",
        "contextWindow": 1000000,
        "maxTokens": 65535,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "jp.anthropic.claude-haiku-4-5-20251001-v1:0",
        "name": "Claude Haiku 4.5 (JP)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "jp.anthropic.claude-haiku-5-5",
        "name": "Claude Haiku 5.5 (JP)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "jp.anthropic.claude-opus-4-7",
        "name": "Claude Opus 4.7 (JP)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "jp.anthropic.claude-opus-4-8",
        "name": "Claude Opus 4.8 (JP)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "jp.anthropic.claude-opus-5",
        "name": "Claude Opus 5 (JP)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "jp.anthropic.claude-opus-5-5",
        "name": "Claude Opus 5.5 (JP)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "jp.anthropic.claude-sonnet-4-5-20250929-v1:0",
        "name": "Claude Sonnet 4.5 (JP)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "jp.anthropic.claude-sonnet-4-6",
        "name": "Claude Sonnet 4.6 (JP)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "jp.anthropic.claude-sonnet-5",
        "name": "Claude Sonnet 5 (JP)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta.llama3-1-70b-instruct-v1:0",
        "name": "Llama 3.1 70B Instruct",
        "contextWindow": 128000,
        "maxTokens": 4096,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "meta.llama3-1-8b-instruct-v1:0",
        "name": "Llama 3.1 8B Instruct",
        "contextWindow": 128000,
        "maxTokens": 4096,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "meta.llama3-3-70b-instruct-v1:0",
        "name": "Llama 3.3 70B Instruct",
        "contextWindow": 128000,
        "maxTokens": 4096,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "meta.llama4-maverick-17b-instruct-v1:0",
        "name": "Llama 4 Maverick 17B Instruct",
        "contextWindow": 1000000,
        "maxTokens": 8192,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta.llama4-scout-17b-instruct-v1:0",
        "name": "Llama 4 Scout 17B Instruct",
        "contextWindow": 10000000,
        "maxTokens": 8192,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "minimax.minimax-m2",
        "name": "MiniMax-M2",
        "contextWindow": 204608,
        "maxTokens": 128000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "minimax.minimax-m2.1",
        "name": "MiniMax-M2.1",
        "contextWindow": 196608,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "minimax.minimax-m2.5",
        "name": "MiniMax-M2.5",
        "contextWindow": 196608,
        "maxTokens": 98304,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "mistral.devstral-2-123b",
        "name": "Devstral 2 123B",
        "contextWindow": 262144,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "mistral.magistral-small-2509",
        "name": "Magistral Small 1.2",
        "contextWindow": 128000,
        "maxTokens": 40000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral.ministral-3-14b-instruct",
        "name": "Ministral 14B 3.0",
        "contextWindow": 128000,
        "maxTokens": 4096,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral.ministral-3-3b-instruct",
        "name": "Ministral 3 3B",
        "contextWindow": 256000,
        "maxTokens": 8192,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral.ministral-3-8b-instruct",
        "name": "Ministral 3 8B",
        "contextWindow": 128000,
        "maxTokens": 4096,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral.mistral-large-3-675b-instruct",
        "name": "Mistral Large 3",
        "contextWindow": 262144,
        "maxTokens": 8192,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral.pixtral-large-2502-v1:0",
        "name": "Pixtral Large (25.02)",
        "contextWindow": 128000,
        "maxTokens": 8192,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral.voxtral-mini-3b-2507",
        "name": "Voxtral Mini 3B 2507",
        "contextWindow": 32768,
        "maxTokens": 4096,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "mistral.voxtral-small-24b-2507",
        "name": "Voxtral Small 24B 2507",
        "contextWindow": 32768,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "moonshot.kimi-k2-thinking",
        "name": "Kimi K2 Thinking",
        "contextWindow": 262144,
        "maxTokens": 16000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "moonshotai.kimi-k2.5",
        "name": "Kimi K2.5",
        "contextWindow": 262144,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "nvidia.nemotron-nano-12b-v2",
        "name": "NVIDIA Nemotron Nano 12B v2 VL BF16",
        "contextWindow": 131072,
        "maxTokens": 8192,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "nvidia.nemotron-nano-3-30b",
        "name": "NVIDIA Nemotron Nano 3 30B",
        "contextWindow": 262144,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "nvidia.nemotron-nano-9b-v2",
        "name": "NVIDIA Nemotron Nano 9B v2",
        "contextWindow": 131072,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "nvidia.nemotron-super-3-120b",
        "name": "NVIDIA Nemotron 3 Super 120B A12B",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai.gpt-5.4",
        "name": "GPT-5.4",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai.gpt-5.5",
        "name": "GPT-5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai.gpt-5.6-luna",
        "name": "GPT-5.6 Luna",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai.gpt-5.6-sol",
        "name": "GPT-5.6 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai.gpt-5.6-terra",
        "name": "GPT-5.6 Terra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai.gpt-6-astra",
        "name": "GPT-6 Astra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai.gpt-6-luna",
        "name": "GPT-6 Luna",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai.gpt-6-sol",
        "name": "GPT-6 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai.gpt-6.1-sol",
        "name": "GPT-6.1 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai.gpt-6.1-terra",
        "name": "GPT-6.1 Terra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai.gpt-6.2-astra",
        "name": "GPT-6.2 Astra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai.gpt-6.2-sol",
        "name": "GPT-6.2 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai.gpt-oss-120b",
        "name": "gpt-oss-120b",
        "contextWindow": 131072,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai.gpt-oss-120b-1:0",
        "name": "gpt-oss-120b",
        "contextWindow": 131072,
        "maxTokens": 128000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai.gpt-oss-20b",
        "name": "gpt-oss-20b",
        "contextWindow": 131072,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai.gpt-oss-20b-1:0",
        "name": "gpt-oss-20b",
        "contextWindow": 131072,
        "maxTokens": 128000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai.gpt-oss-safeguard-120b",
        "name": "GPT OSS Safeguard 120B",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai.gpt-oss-safeguard-20b",
        "name": "GPT OSS Safeguard 20B",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen.qwen3-235b-a22b-2507-v1:0",
        "name": "Qwen3 235B-A22B Instruct 2507",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen.qwen3-32b-v1:0",
        "name": "Qwen3 32B",
        "contextWindow": 32768,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen.qwen3-coder-30b-a3b-v1:0",
        "name": "Qwen3-Coder 30B-A3B Instruct",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen.qwen3-coder-480b-a35b-v1:0",
        "name": "Qwen3-Coder 480B-A35B Instruct",
        "contextWindow": 131072,
        "maxTokens": 65536,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen.qwen3-coder-next",
        "name": "Qwen3 Coder Next",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen.qwen3-next-80b-a3b",
        "name": "Qwen3-Next 80B-A3B Instruct",
        "contextWindow": 262144,
        "maxTokens": 262000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen.qwen3-vl-235b-a22b",
        "name": "Qwen3 VL 235B A22B Instruct",
        "contextWindow": 262144,
        "maxTokens": 262000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us-gov.openai.gpt-oss-120b-1:0",
        "name": "gpt-oss-120b (GovCloud)",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "us-gov.openai.gpt-oss-20b-1:0",
        "name": "gpt-oss-20b (GovCloud)",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "us.amazon.nova-2-lite-v1:0",
        "name": "Nova 2 Lite (US)",
        "contextWindow": 1000000,
        "maxTokens": 65535,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.amazon.nova-lite-v1:0",
        "name": "Nova Lite (US)",
        "contextWindow": 300000,
        "maxTokens": 10000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.amazon.nova-micro-v1:0",
        "name": "Nova Micro (US)",
        "contextWindow": 128000,
        "maxTokens": 10000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "us.amazon.nova-premier-v1:0",
        "name": "Nova Premier (US)",
        "contextWindow": 1000000,
        "maxTokens": 10000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.amazon.nova-pro-v1:0",
        "name": "Nova Pro (US)",
        "contextWindow": 300000,
        "maxTokens": 10000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.anthropic.claude-fable-5",
        "name": "Claude Fable 5 (US)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.anthropic.claude-fable-5-1",
        "name": "Claude Fable 5.1 (US)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.anthropic.claude-fable-5-2",
        "name": "Claude Fable 5.2 (US)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.anthropic.claude-haiku-4-5-20251001-v1:0",
        "name": "Claude Haiku 4.5 (US)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.anthropic.claude-haiku-5-5",
        "name": "Claude Haiku 5.5 (US)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.anthropic.claude-opus-4-1-20250805-v1:0",
        "name": "Claude Opus 4.1 (US)",
        "contextWindow": 200000,
        "maxTokens": 32000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.anthropic.claude-opus-4-5-20251101-v1:0",
        "name": "Claude Opus 4.5 (US)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.anthropic.claude-opus-4-6-v1",
        "name": "Claude Opus 4.6 (US)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.anthropic.claude-opus-4-7",
        "name": "Claude Opus 4.7 (US)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.anthropic.claude-opus-4-8",
        "name": "Claude Opus 4.8 (US)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.anthropic.claude-opus-5",
        "name": "Claude Opus 5 (US)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.anthropic.claude-opus-5-5",
        "name": "Claude Opus 5.5 (US)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.anthropic.claude-sonnet-4-20250514-v1:0",
        "name": "Claude Sonnet 4 (US)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
        "name": "Claude Sonnet 4.5 (US)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.anthropic.claude-sonnet-4-6",
        "name": "Claude Sonnet 4.6 (US)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.anthropic.claude-sonnet-5",
        "name": "Claude Sonnet 5 (US)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.anthropic.claude-sonnet-5-5",
        "name": "Claude Sonnet 5.5 (US)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.meta.llama3-1-70b-instruct-v1:0",
        "name": "Llama 3.1 70B Instruct (US)",
        "contextWindow": 128000,
        "maxTokens": 4096,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "us.meta.llama3-1-8b-instruct-v1:0",
        "name": "Llama 3.1 8B Instruct (US)",
        "contextWindow": 128000,
        "maxTokens": 4096,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "us.meta.llama3-3-70b-instruct-v1:0",
        "name": "Llama 3.3 70B Instruct (US)",
        "contextWindow": 128000,
        "maxTokens": 4096,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "us.meta.llama4-maverick-17b-instruct-v1:0",
        "name": "Llama 4 Maverick 17B Instruct (US)",
        "contextWindow": 1000000,
        "maxTokens": 8192,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.meta.llama4-scout-17b-instruct-v1:0",
        "name": "Llama 4 Scout 17B Instruct (US)",
        "contextWindow": 10000000,
        "maxTokens": 8192,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.mistral.pixtral-large-2502-v1:0",
        "name": "Pixtral Large (25.02) (US)",
        "contextWindow": 128000,
        "maxTokens": 8192,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.moonshotai.kimi-k3",
        "name": "Kimi K3 (US)",
        "contextWindow": 1048576,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.moonshotai.kimi-k3.1",
        "name": "Kimi K3.1 Pro Highspeed (US)",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.openai.gpt-5.6-luna",
        "name": "GPT-5.6 Luna (US)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.openai.gpt-5.6-sol",
        "name": "GPT-5.6 Sol (US)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.openai.gpt-5.6-terra",
        "name": "GPT-5.6 Terra (US)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.openai.gpt-6-astra",
        "name": "GPT-6 Astra (US)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.openai.gpt-6-luna",
        "name": "GPT-6 Luna (US)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.openai.gpt-6-sol",
        "name": "GPT-6 Sol (US)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.openai.gpt-6.1-sol",
        "name": "GPT-6.1 Sol (US)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.openai.gpt-6.1-terra",
        "name": "GPT-6.1 Terra (US)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.openai.gpt-6.2-astra",
        "name": "GPT-6.2 Astra (US)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.openai.gpt-6.2-sol",
        "name": "GPT-6.2 Sol (US)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.writer.palmyra-x4-v1:0",
        "name": "Palmyra X4 (US)",
        "contextWindow": 122880,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "us.writer.palmyra-x5-v1:0",
        "name": "Palmyra X5 (US)",
        "contextWindow": 1040000,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "us.xai.grok-4.6",
        "name": "Grok 4.6 (US)",
        "contextWindow": 500000,
        "maxTokens": 500000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.xai.grok-4.7",
        "name": "Grok 4.7 (US)",
        "contextWindow": 500000,
        "maxTokens": 500000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "us.zai.glm-5.3",
        "name": "GLM-5.3 (US)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "writer.palmyra-x4-v1:0",
        "name": "Palmyra X4",
        "contextWindow": 122880,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "writer.palmyra-x5-v1:0",
        "name": "Palmyra X5",
        "contextWindow": 1040000,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "xai.grok-4.3",
        "name": "Grok 4.3",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "xai.grok-4.6",
        "name": "Grok 4.6",
        "contextWindow": 500000,
        "maxTokens": 500000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "zai.glm-4.7",
        "name": "GLM-4.7",
        "contextWindow": 202752,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai.glm-4.7-flash",
        "name": "GLM-4.7-Flash",
        "contextWindow": 202752,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai.glm-5",
        "name": "GLM-5",
        "contextWindow": 202752,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      }
    ]
  },
  {
    "provider": "ant-ling",
    "display_name": "ant-ling",
    "models": [
      {
        "id": "Ling-2.6-1T",
        "name": "Ling 2.6 1T",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "Ling-2.6-flash",
        "name": "Ling 2.6 Flash",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "Ring-2.6-1T",
        "name": "Ring 2.6 1T",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text"
        ]
      }
    ]
  },
  {
    "provider": "anthropic",
    "display_name": "anthropic",
    "models": [
      {
        "id": "claude-fable-5",
        "name": "Claude Fable 5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-fable-5-1",
        "name": "Claude Fable 5.1",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-fable-5-2",
        "name": "Claude Fable 5.2",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-haiku-4-5",
        "name": "Claude Haiku 4.5 (latest)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-haiku-4-5-20251001",
        "name": "Claude Haiku 4.5",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-haiku-5-5",
        "name": "Claude Haiku 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-4-5",
        "name": "Claude Opus 4.5 (latest)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-4-5-20251101",
        "name": "Claude Opus 4.5",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-4-6",
        "name": "Claude Opus 4.6",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-4-7",
        "name": "Claude Opus 4.7",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-4-8",
        "name": "Claude Opus 4.8",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-5",
        "name": "Claude Opus 5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-5-5",
        "name": "Claude Opus 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-sonnet-4-5",
        "name": "Claude Sonnet 4.5 (latest)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-sonnet-4-5-20250929",
        "name": "Claude Sonnet 4.5",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-sonnet-4-6",
        "name": "Claude Sonnet 4.6",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-sonnet-5",
        "name": "Claude Sonnet 5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-sonnet-5-5",
        "name": "Claude Sonnet 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "azure",
    "display_name": "azure",
    "models": [
      {
        "id": "chat-latest",
        "name": "Chat Latest",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4",
        "name": "GPT-4",
        "contextWindow": 8192,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "gpt-4-turbo",
        "name": "GPT-4 Turbo",
        "contextWindow": 128000,
        "maxTokens": 4096,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4.1",
        "name": "GPT-4.1",
        "contextWindow": 1047576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4.1-mini",
        "name": "GPT-4.1 mini",
        "contextWindow": 1047576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4.1-nano",
        "name": "GPT-4.1 nano",
        "contextWindow": 1047576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4o",
        "name": "GPT-4o",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4o-2024-05-13",
        "name": "GPT-4o (2024-05-13)",
        "contextWindow": 128000,
        "maxTokens": 4096,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4o-2024-08-06",
        "name": "GPT-4o (2024-08-06)",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4o-2024-11-20",
        "name": "GPT-4o (2024-11-20)",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4o-mini",
        "name": "GPT-4o mini",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5",
        "name": "GPT-5",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5-chat-latest",
        "name": "GPT-5 Chat Latest",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5-mini",
        "name": "GPT-5 Mini",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5-nano",
        "name": "GPT-5 Nano",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5-pro",
        "name": "GPT-5 Pro",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.1",
        "name": "GPT-5.1",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.2",
        "name": "GPT-5.2",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.2-pro",
        "name": "GPT-5.2 Pro",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.3-codex",
        "name": "GPT-5.3 Codex",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.3-codex-spark",
        "name": "GPT-5.3 Codex Spark",
        "contextWindow": 128000,
        "maxTokens": 32000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.4",
        "name": "GPT-5.4",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.4-mini",
        "name": "GPT-5.4 mini",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.4-nano",
        "name": "GPT-5.4 nano",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.4-pro",
        "name": "GPT-5.4 Pro",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.5",
        "name": "GPT-5.5",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.5-pro",
        "name": "GPT-5.5 Pro",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-cyber",
        "name": "GPT-5.6 Cyber",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-luna",
        "name": "GPT-5.6 Luna",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-sol",
        "name": "GPT-5.6 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-terra",
        "name": "GPT-5.6 Terra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-astra",
        "name": "GPT-6 Astra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-cyber",
        "name": "GPT-6 Cyber",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-luna",
        "name": "GPT-6 Luna",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-sol",
        "name": "GPT-6 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.1-sol",
        "name": "GPT-6.1 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.1-terra",
        "name": "GPT-6.1 Terra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.2-astra",
        "name": "GPT-6.2 Astra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.2-sol",
        "name": "GPT-6.2 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-daybreak-blue-latest",
        "name": "Daybreak Blue",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-daybreak-red-latest",
        "name": "Daybreak Red",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "o1",
        "name": "o1",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "o1-pro",
        "name": "o1-pro",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "o3",
        "name": "o3",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "o3-mini",
        "name": "o3-mini",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "o3-pro",
        "name": "o3-pro",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "o4-mini",
        "name": "o4-mini",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek-v4-pro",
        "name": "DeepSeek V4 Pro",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      }
    ]
  },
  {
    "provider": "baseten",
    "display_name": "baseten",
    "models": [
      {
        "id": "deepseek-ai/DeepSeek-V4-Flash-0731",
        "name": "DeepSeek V4 Flash 0731",
        "contextWindow": 1048576,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-ai/DeepSeek-V4-Pro-0813",
        "name": "DeepSeek V4 Pro 0813",
        "contextWindow": 1048576,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-ai/DeepSeek-V4.1-Flash",
        "name": "DeepSeek V4.1 Flash",
        "contextWindow": 1048576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek-ai/DeepSeek-V4.1-Flash-1017",
        "name": "DeepSeek V4.1 Flash 1017",
        "contextWindow": 1048576,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek-ai/DeepSeek-V4.1-Flash-1017-Fast",
        "name": "DeepSeek V4.1 Flash 1017 Fast",
        "contextWindow": 1048576,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek-ai/DeepSeek-V4.1-Flash-Fast",
        "name": "DeepSeek V4.1 Flash Fast",
        "contextWindow": 1048576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "moonshotai/Kimi-K3",
        "name": "Kimi K3",
        "contextWindow": 1048576,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "moonshotai/Kimi-K3.1-Pro",
        "name": "Kimi K3.1 Pro",
        "contextWindow": 1048576,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "nvidia/NVIDIA-Nemotron-3-Ultra-550B-A55B",
        "name": "Nemotron 3 Ultra",
        "contextWindow": 202800,
        "maxTokens": 202800,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai/gpt-oss-120b",
        "name": "OpenAI GPT 120B",
        "contextWindow": 128072,
        "maxTokens": 128072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai-org/GLM-5.2",
        "name": "GLM 5.2",
        "contextWindow": 1048576,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai-org/GLM-5.2-Fast",
        "name": "GLM 5.2 Fast",
        "contextWindow": 1048576,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai-org/GLM-5.3",
        "name": "GLM 5.3",
        "contextWindow": 1048576,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "zai-org/GLM-5.3-Fast",
        "name": "GLM 5.3 Fast",
        "contextWindow": 1048576,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "zai-org/GLM-5.3-Flash",
        "name": "GLM 5.3 Flash",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "cerebras",
    "display_name": "cerebras",
    "models": [
      {
        "id": "gpt-oss-120b",
        "name": "GPT OSS 120B",
        "contextWindow": 131072,
        "maxTokens": 40960,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen-3.8-27b",
        "name": "Qwen3.8 27B",
        "contextWindow": 131072,
        "maxTokens": 40960,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "cloudflare-ai-gateway",
    "display_name": "cloudflare-ai-gateway",
    "models": [
      {
        "id": "claude-fable-5",
        "name": "Claude Fable 5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-fable-5-1",
        "name": "Claude Fable 5.1",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-fable-5-2",
        "name": "Claude Fable 5.2",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-haiku-4-5",
        "name": "Claude Haiku 4.5 (latest)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-haiku-5-5",
        "name": "Claude Haiku 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-4-5",
        "name": "Claude Opus 4.5 (latest)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-4-6",
        "name": "Claude Opus 4.6",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-4-7",
        "name": "Claude Opus 4.7",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-4-8",
        "name": "Claude Opus 4.8",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-5",
        "name": "Claude Opus 5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-5-5",
        "name": "Claude Opus 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-sonnet-4-5",
        "name": "Claude Sonnet 4.5 (latest)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-sonnet-4-6",
        "name": "Claude Sonnet 4.6",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-sonnet-5",
        "name": "Claude Sonnet 5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-sonnet-5-5",
        "name": "Claude Sonnet 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "workers-ai/@cf/deepseek-ai/deepseek-v4-flash-0731",
        "name": "DeepSeek V4 Flash 0731",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "workers-ai/@cf/deepseek-ai/deepseek-v4-pro-0813",
        "name": "DeepSeek V4 Pro 0813",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "workers-ai/@cf/deepseek-ai/deepseek-v4.1-flash-1017",
        "name": "DeepSeek V4.1 Flash 1017",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "workers-ai/@cf/google/gemma-4-26b-a4b-it",
        "name": "Gemma 4 26B A4B IT",
        "contextWindow": 256000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "workers-ai/@cf/ibm-granite/granite-4.0-h-micro",
        "name": "Granite 4.0 H Micro",
        "contextWindow": 131000,
        "maxTokens": 131000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        "name": "Llama 3.3 70B Instruct fp8 Fast",
        "contextWindow": 24000,
        "maxTokens": 24000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "workers-ai/@cf/meta/llama-4-scout-17b-16e-instruct",
        "name": "Llama 4 Scout 17B 16E Instruct",
        "contextWindow": 131000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "workers-ai/@cf/mistralai/mistral-small-3.1-24b-instruct",
        "name": "Mistral Small 3.1 24B Instruct",
        "contextWindow": 128000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "workers-ai/@cf/moonshotai/kimi-k2.6",
        "name": "Kimi K2.6",
        "contextWindow": 262144,
        "maxTokens": 256000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "workers-ai/@cf/moonshotai/kimi-k2.7-code",
        "name": "Kimi K2.7 Code",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "workers-ai/@cf/nvidia/nemotron-3-120b-a12b",
        "name": "Nemotron 3 Super 120B",
        "contextWindow": 256000,
        "maxTokens": 256000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "workers-ai/@cf/openai/gpt-oss-120b",
        "name": "GPT OSS 120B",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "workers-ai/@cf/openai/gpt-oss-20b",
        "name": "GPT OSS 20B",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "workers-ai/@cf/qwen/qwen3-30b-a3b-fp8",
        "name": "Qwen3 30B A3b fp8",
        "contextWindow": 32768,
        "maxTokens": 32768,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "workers-ai/@cf/qwen/qwen3.8-27b",
        "name": "Qwen3.8 27B",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "workers-ai/@cf/thinkingmachines/inkling-2-small",
        "name": "Inkling 2 Small",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "workers-ai/@cf/zai-org/glm-4.7-flash",
        "name": "GLM-4.7-Flash",
        "contextWindow": 131072,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "workers-ai/@cf/zai-org/glm-5.2",
        "name": "Glm 5.2",
        "contextWindow": 262144,
        "maxTokens": 256000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "workers-ai/@cf/zai-org/glm-5.3",
        "name": "Glm 5.3",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "workers-ai/@cf/zai-org/glm-5.3-flash",
        "name": "Glm 5.3 Flash",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4.1",
        "name": "GPT-4.1",
        "contextWindow": 1047576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4.1-mini",
        "name": "GPT-4.1 mini",
        "contextWindow": 1047576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4.1-nano",
        "name": "GPT-4.1 nano",
        "contextWindow": 1000000,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4o",
        "name": "GPT-4o",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4o-mini",
        "name": "GPT-4o mini",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5",
        "name": "GPT-5",
        "contextWindow": 128000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5-mini",
        "name": "GPT-5 Mini",
        "contextWindow": 128000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5-nano",
        "name": "GPT-5 Nano",
        "contextWindow": 128000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.1",
        "name": "GPT-5.1",
        "contextWindow": 128000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.4",
        "name": "GPT-5.4",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.4-mini",
        "name": "GPT-5.4 mini",
        "contextWindow": 128000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.4-nano",
        "name": "GPT-5.4 nano",
        "contextWindow": 128000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.4-pro",
        "name": "GPT-5.4 Pro",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.5",
        "name": "GPT-5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.5-pro",
        "name": "GPT-5.5 Pro",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-luna",
        "name": "GPT-5.6 Luna",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-sol",
        "name": "GPT-5.6 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-terra",
        "name": "GPT-5.6 Terra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-astra",
        "name": "GPT-6 Astra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-luna",
        "name": "GPT-6 Luna",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-sol",
        "name": "GPT-6 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.1-sol",
        "name": "GPT-6.1 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.1-terra",
        "name": "GPT-6.1 Terra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.2-astra",
        "name": "GPT-6.2 Astra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.2-sol",
        "name": "GPT-6.2 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "o3",
        "name": "o3",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "o3-mini",
        "name": "o3-mini",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "o4-mini",
        "name": "o4-mini",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "cloudflare-workers-ai",
    "display_name": "cloudflare-workers-ai",
    "models": [
      {
        "id": "@cf/deepseek-ai/deepseek-v4-flash-0731",
        "name": "DeepSeek V4 Flash 0731",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "@cf/deepseek-ai/deepseek-v4-pro-0813",
        "name": "DeepSeek V4 Pro 0813",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
        "name": "DeepSeek V4.1 Flash 1017",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "@cf/google/gemma-4-26b-a4b-it",
        "name": "Gemma 4 26B A4B IT",
        "contextWindow": 256000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "@cf/ibm-granite/granite-4.0-h-micro",
        "name": "Granite 4.0 H Micro",
        "contextWindow": 131000,
        "maxTokens": 131000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        "name": "Llama 3.3 70B Instruct fp8 Fast",
        "contextWindow": 24000,
        "maxTokens": 24000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "@cf/meta/llama-4-scout-17b-16e-instruct",
        "name": "Llama 4 Scout 17B 16E Instruct",
        "contextWindow": 131000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "@cf/mistralai/mistral-small-3.1-24b-instruct",
        "name": "Mistral Small 3.1 24B Instruct",
        "contextWindow": 128000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "@cf/moonshotai/kimi-k2.6",
        "name": "Kimi K2.6",
        "contextWindow": 262144,
        "maxTokens": 256000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "@cf/moonshotai/kimi-k2.7-code",
        "name": "Kimi K2.7 Code",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "@cf/nvidia/nemotron-3-120b-a12b",
        "name": "Nemotron 3 Super 120B",
        "contextWindow": 256000,
        "maxTokens": 256000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "@cf/openai/gpt-oss-120b",
        "name": "GPT OSS 120B",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "@cf/openai/gpt-oss-20b",
        "name": "GPT OSS 20B",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "@cf/qwen/qwen3-30b-a3b-fp8",
        "name": "Qwen3 30B A3b fp8",
        "contextWindow": 32768,
        "maxTokens": 32768,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "@cf/qwen/qwen3.8-27b",
        "name": "Qwen3.8 27B",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "@cf/thinkingmachines/inkling-2-small",
        "name": "Inkling 2 Small",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "@cf/zai-org/glm-4.7-flash",
        "name": "GLM-4.7-Flash",
        "contextWindow": 131072,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "@cf/zai-org/glm-5.2",
        "name": "Glm 5.2",
        "contextWindow": 262144,
        "maxTokens": 256000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "@cf/zai-org/glm-5.3",
        "name": "Glm 5.3",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "@cf/zai-org/glm-5.3-flash",
        "name": "Glm 5.3 Flash",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "deepseek",
    "display_name": "deepseek",
    "models": [
      {
        "id": "deepseek-flash",
        "name": "DeepSeek V4.1 Flash",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek-v4-pro",
        "name": "DeepSeek V4 Pro",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      }
    ]
  },
  {
    "provider": "fireworks",
    "display_name": "fireworks",
    "models": [
      {
        "id": "accounts/fireworks/models/deepseek-v4p1-flash",
        "name": "DeepSeek V4.1 Flash",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "accounts/fireworks/models/deepseek-v4p1-flash-1017",
        "name": "DeepSeek V4.1 Flash 1017",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "accounts/fireworks/models/ember-1",
        "name": "Ember-1",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "accounts/fireworks/models/minimax-m3",
        "name": "MiniMax-M3",
        "contextWindow": 512000,
        "maxTokens": 512000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "accounts/fireworks/models/minimax-m3p1-flash",
        "name": "MiniMax-M3.1-Flash",
        "contextWindow": 1000000,
        "maxTokens": 512000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "accounts/fireworks/models/muse-spark-open",
        "name": "Muse Spark Open",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "accounts/fireworks/models/qwen3p8-2p4t-a95b",
        "name": "Qwen3.8 2.4T A95B",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "accounts/fireworks/models/qwen3p8-max",
        "name": "Qwen3.8 Max",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "accounts/fireworks/routers/deepseek-flash-latest",
        "name": "DeepSeek Flash Latest",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "accounts/fireworks/routers/deepseek-v4p1-flash-1017-spot",
        "name": "DeepSeek V4.1 Flash 1017 Spot",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "accounts/fireworks/routers/deepseek-v4p1-flash-1017-ultrafast",
        "name": "DeepSeek V4.1 Flash 1017 Ultra-fast",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "accounts/fireworks/routers/deepseek-v4p1-flash-spot",
        "name": "DeepSeek V4.1 Flash Spot",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "accounts/fireworks/routers/kimi-fast-latest",
        "name": "Kimi Fast Latest",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "accounts/fireworks/routers/kimi-latest",
        "name": "Kimi Latest",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "accounts/fireworks/routers/minimax-latest",
        "name": "MiniMax Latest",
        "contextWindow": 512000,
        "maxTokens": 512000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "accounts/fireworks/routers/qwen-max-latest",
        "name": "Qwen Max Latest (Qwen3.8 Max)",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "accounts/fireworks/models/glm-5p3",
        "name": "GLM 5.3",
        "contextWindow": 1048573,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "accounts/fireworks/models/glm-5p3-flash",
        "name": "GLM 5.3 Flash",
        "contextWindow": 1048573,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "accounts/fireworks/models/kimi-k3",
        "name": "Kimi K3",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "accounts/fireworks/models/kimi-k3p1-pro",
        "name": "Kimi K3.1 Pro",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "accounts/fireworks/routers/glm-5p3-fast",
        "name": "GLM 5.3 Fast",
        "contextWindow": 1048572,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "accounts/fireworks/routers/glm-5p3-spot",
        "name": "GLM 5.3 Spot",
        "contextWindow": 1048573,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "accounts/fireworks/routers/glm-fast-latest",
        "name": "GLM 5.3 Fast (Latest)",
        "contextWindow": 1048572,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "accounts/fireworks/routers/glm-flash-latest",
        "name": "GLM Flash Latest (GLM 5.3 Flash)",
        "contextWindow": 1048573,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "accounts/fireworks/routers/glm-latest",
        "name": "GLM Latest",
        "contextWindow": 1048573,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "accounts/fireworks/routers/kimi-k3-fast",
        "name": "Kimi K3 Fast",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "accounts/fireworks/routers/kimi-k3-spot",
        "name": "Kimi K3 Spot",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "github-copilot",
    "display_name": "github-copilot",
    "models": [
      {
        "id": "claude-fable-5",
        "name": "Claude Fable 5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-fable-5.1",
        "name": "Claude Fable 5.1",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-fable-5.2",
        "name": "Claude Fable 5.2",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-haiku-4.5",
        "name": "Claude Haiku 4.5 (latest)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-haiku-5.5",
        "name": "Claude Haiku 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-4.8",
        "name": "Claude Opus 4.8",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-5",
        "name": "Claude Opus 5",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-5.5",
        "name": "Claude Opus 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-sonnet-4.6",
        "name": "Claude Sonnet 4.6",
        "contextWindow": 1000000,
        "maxTokens": 32000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-sonnet-5",
        "name": "Claude Sonnet 5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-sonnet-5.5",
        "name": "Claude Sonnet 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.8-flash",
        "name": "Gemini 3.8 Flash",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-4-argon",
        "name": "Gemini 4 Argon",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-4-carbon",
        "name": "Gemini 4 Carbon",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-4-hydrogen",
        "name": "Gemini 4 Hydrogen",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-4-neon",
        "name": "Gemini 4 Neon",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-k3",
        "name": "Kimi K3",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.3-codex",
        "name": "GPT-5.3 Codex",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.4-nano",
        "name": "GPT-5.4 nano",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-luna",
        "name": "GPT-5.6 Luna",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-sol",
        "name": "GPT-5.6 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-terra",
        "name": "GPT-5.6 Terra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-astra",
        "name": "GPT-6 Astra",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-luna",
        "name": "GPT-6 Luna",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-sol",
        "name": "GPT-6 Sol",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.1-sol",
        "name": "GPT-6.1 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.1-terra",
        "name": "GPT-6.1 Terra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.2-astra",
        "name": "GPT-6.2 Astra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.2-sol",
        "name": "GPT-6.2 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "grok-4.5",
        "name": "Grok 4.5",
        "contextWindow": 500000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "grok-4.6",
        "name": "Grok 4.6",
        "contextWindow": 500000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "grok-4.7",
        "name": "Grok 4.7",
        "contextWindow": 500000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mai-code-1.1-flash",
        "name": "MAI-Code-1.1-Flash",
        "contextWindow": 256000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mai-code-2",
        "name": "MAI Code 2",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mai-code-2-flash",
        "name": "MAI Code 2 Flash",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "google",
    "display_name": "google",
    "models": [
      {
        "id": "deep-research-max-preview-04-2026",
        "name": "Deep Research Max Preview (Apr-21-2026)",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deep-research-preview-04-2026",
        "name": "Deep Research Preview (Apr-21-2026)",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-2.5-computer-use-preview-10-2025",
        "name": "Gemini 2.5 Computer Use Preview 10-2025",
        "contextWindow": 128000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-2.5-flash",
        "name": "Gemini 2.5 Flash",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-2.5-flash-lite",
        "name": "Gemini 2.5 Flash-Lite",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-2.5-pro",
        "name": "Gemini 2.5 Pro",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3-flash-preview",
        "name": "Gemini 3 Flash Preview",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.1-flash-lite",
        "name": "Gemini 3.1 Flash Lite",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.1-flash-lite-preview",
        "name": "Gemini 3.1 Flash Lite Preview",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.1-pro-preview",
        "name": "Gemini 3.1 Pro Preview",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.1-pro-preview-customtools",
        "name": "Gemini 3.1 Pro Preview Custom Tools",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.5-flash",
        "name": "Gemini 3.5 Flash",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.5-flash-lite",
        "name": "Gemini 3.5 Flash Lite",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.6-flash",
        "name": "Gemini 3.6 Flash",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.7-flash",
        "name": "Gemini 3.7 Flash",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.8-flash",
        "name": "Gemini 3.8 Flash",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-4-argon",
        "name": "Gemini 4 Argon",
        "contextWindow": 1048576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-4-carbon",
        "name": "Gemini 4 Carbon",
        "contextWindow": 1048576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-4-hydrogen",
        "name": "Gemini 4 Hydrogen",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-4-neon",
        "name": "Gemini 4 Neon",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-flash-latest",
        "name": "Gemini Flash Latest",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-flash-lite-latest",
        "name": "Gemini Flash-Lite Latest",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-pro-latest",
        "name": "Gemini Pro Latest",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-robotics-er-2-preview",
        "name": "Gemini Robotics-ER 2 Preview",
        "contextWindow": 131072,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemma-4-26b-a4b-it",
        "name": "Gemma 4 26B A4B IT",
        "contextWindow": 262144,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemma-4-31b-it",
        "name": "Gemma 4 31B IT",
        "contextWindow": 262144,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "google-vertex",
    "display_name": "google-vertex",
    "models": [
      {
        "id": "gemini-2.5-flash",
        "name": "Gemini 2.5 Flash",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-2.5-flash-lite",
        "name": "Gemini 2.5 Flash-Lite",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-2.5-pro",
        "name": "Gemini 2.5 Pro",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3-flash-preview",
        "name": "Gemini 3 Flash Preview",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.1-flash-lite",
        "name": "Gemini 3.1 Flash Lite",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.1-pro-preview",
        "name": "Gemini 3.1 Pro Preview",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.1-pro-preview-customtools",
        "name": "Gemini 3.1 Pro Preview Custom Tools",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.5-flash",
        "name": "Gemini 3.5 Flash",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.5-flash-lite",
        "name": "Gemini 3.5 Flash Lite",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.6-flash",
        "name": "Gemini 3.6 Flash",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.7-flash",
        "name": "Gemini 3.7 Flash",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.8-flash",
        "name": "Gemini 3.8 Flash",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-4-argon",
        "name": "Gemini 4 Argon",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-4-carbon",
        "name": "Gemini 4 Carbon",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-4-hydrogen",
        "name": "Gemini 4 Hydrogen",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-4-neon",
        "name": "Gemini 4 Neon",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-robotics-er-2-preview",
        "name": "Gemini Robotics-ER 2 Preview",
        "contextWindow": 131072,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "groq",
    "display_name": "groq",
    "models": [
      {
        "id": "llama-3.1-8b-instant",
        "name": "Llama 3.1 8B",
        "contextWindow": 131072,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "llama-3.3-70b-versatile",
        "name": "Llama 3.3 70B",
        "contextWindow": 131072,
        "maxTokens": 32768,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai/gpt-oss-120b",
        "name": "GPT OSS 120B",
        "contextWindow": 131072,
        "maxTokens": 65536,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai/gpt-oss-20b",
        "name": "GPT OSS 20B",
        "contextWindow": 131072,
        "maxTokens": 65536,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai/gpt-oss-safeguard-20b",
        "name": "Safety GPT OSS 20B",
        "contextWindow": 131072,
        "maxTokens": 65536,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen/qwen3.6-27b",
        "name": "Qwen3.6 27B",
        "contextWindow": 131072,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.8-27b",
        "name": "Qwen3.8 27B",
        "contextWindow": 131072,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "huggingface",
    "display_name": "huggingface",
    "models": [
      {
        "id": "deepseek-ai/DeepSeek-R1",
        "name": "DeepSeek-R1",
        "contextWindow": 64000,
        "maxTokens": 32768,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-ai/DeepSeek-R1-0528",
        "name": "DeepSeek-R1-0528",
        "contextWindow": 163840,
        "maxTokens": 32768,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-ai/DeepSeek-V3",
        "name": "DeepSeek-V3",
        "contextWindow": 64000,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-ai/DeepSeek-V3-0324",
        "name": "DeepSeek V3 0324",
        "contextWindow": 163840,
        "maxTokens": 163840,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-ai/DeepSeek-V3.1",
        "name": "DeepSeek-V3.1",
        "contextWindow": 131072,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-ai/DeepSeek-V3.2",
        "name": "DeepSeek-V3.2",
        "contextWindow": 163840,
        "maxTokens": 65536,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-ai/DeepSeek-V4-Flash",
        "name": "DeepSeek V4 Flash",
        "contextWindow": 1048576,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-ai/DeepSeek-V4-Flash-0731",
        "name": "DeepSeek V4 Flash 0731",
        "contextWindow": 1048576,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-ai/DeepSeek-V4-Flash-Vision-Exp",
        "name": "DeepSeek V4 Flash Vision Exp",
        "contextWindow": 1048576,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek-ai/DeepSeek-V4-Pro",
        "name": "DeepSeek V4 Pro",
        "contextWindow": 1048576,
        "maxTokens": 393216,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-ai/DeepSeek-V4-Pro-0813",
        "name": "DeepSeek V4 Pro 0813",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-ai/DeepSeek-V4.1-Flash",
        "name": "DeepSeek V4.1 Flash",
        "contextWindow": 1048576,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek-ai/DeepSeek-V4.1-Flash-1017",
        "name": "DeepSeek V4.1 Flash 1017",
        "contextWindow": 1048576,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemma-3-12b-it",
        "name": "Gemma 3 12B IT",
        "contextWindow": 131072,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemma-3-27b-it",
        "name": "Gemma 3 27B IT",
        "contextWindow": 131072,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemma-3-4b-it",
        "name": "Gemma 3 4B IT",
        "contextWindow": 131072,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemma-4-26B-A4B-it",
        "name": "Gemma 4 26B A4B IT",
        "contextWindow": 262144,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemma-4-31B-it",
        "name": "Gemma 4 31B IT",
        "contextWindow": 262144,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta-llama/Llama-3.1-70B-Instruct",
        "name": "Llama-3.1-70B-Instruct",
        "contextWindow": 131072,
        "maxTokens": 4096,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "meta-llama/Llama-3.1-8B-Instruct",
        "name": "Llama-3.1-8B-Instruct",
        "contextWindow": 131072,
        "maxTokens": 4096,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "meta-llama/Llama-3.2-1B-Instruct",
        "name": "Llama 3.2 1B Instruct",
        "contextWindow": 60000,
        "maxTokens": 32000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "meta-llama/Llama-3.2-3B-Instruct",
        "name": "Llama 3.2 3B Instruct",
        "contextWindow": 80000,
        "maxTokens": 80000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "meta-llama/Llama-3.3-70B-Instruct",
        "name": "Llama-3.3-70B-Instruct",
        "contextWindow": 131072,
        "maxTokens": 4096,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "MiniMaxAI/MiniMax-M1-80k",
        "name": "MiniMax M1 80K",
        "contextWindow": 1000000,
        "maxTokens": 80000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "MiniMaxAI/MiniMax-M2",
        "name": "MiniMax-M2",
        "contextWindow": 204800,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "MiniMaxAI/MiniMax-M2.1",
        "name": "MiniMax-M2.1",
        "contextWindow": 204800,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "MiniMaxAI/MiniMax-M2.5",
        "name": "MiniMax-M2.5",
        "contextWindow": 204800,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "MiniMaxAI/MiniMax-M2.7",
        "name": "MiniMax-M2.7",
        "contextWindow": 204800,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "MiniMaxAI/MiniMax-M3",
        "name": "MiniMax-M3",
        "contextWindow": 524288,
        "maxTokens": 512000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "MiniMaxAI/MiniMax-M3.1-Flash",
        "name": "MiniMax-M3.1-Flash",
        "contextWindow": 1000000,
        "maxTokens": 512000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "moonshotai/Kimi-K2-Instruct",
        "name": "Kimi-K2-Instruct",
        "contextWindow": 131072,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "moonshotai/Kimi-K2-Instruct-0905",
        "name": "Kimi-K2-Instruct-0905",
        "contextWindow": 262144,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "moonshotai/Kimi-K2-Thinking",
        "name": "Kimi-K2-Thinking",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "moonshotai/Kimi-K2.5",
        "name": "Kimi-K2.5",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "moonshotai/Kimi-K2.6",
        "name": "Kimi-K2.6",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "moonshotai/Kimi-K2.7-Code",
        "name": "Kimi K2.7 Code",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "moonshotai/Kimi-K3",
        "name": "Kimi K3",
        "contextWindow": 1000000,
        "maxTokens": 1000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "moonshotai/Kimi-K3.1-Pro",
        "name": "Kimi K3.1 Pro",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-oss-120b",
        "name": "GPT OSS 120B",
        "contextWindow": 131072,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai/gpt-oss-20b",
        "name": "GPT OSS 20B",
        "contextWindow": 131072,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "Qwen/Qwen2.5-Coder-32B-Instruct",
        "name": "Qwen2.5-Coder-32B-Instruct",
        "contextWindow": 131072,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "Qwen/Qwen3-235B-A22B",
        "name": "Qwen3 235B-A22B",
        "contextWindow": 40960,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "Qwen/Qwen3-235B-A22B-Instruct-2507",
        "name": "Qwen3 235B-A22B Instruct 2507",
        "contextWindow": 262144,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "Qwen/Qwen3-235B-A22B-Thinking-2507",
        "name": "Qwen3-235B-A22B-Thinking-2507",
        "contextWindow": 262144,
        "maxTokens": 81920,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "Qwen/Qwen3-30B-A3B",
        "name": "Qwen3 30B A3B",
        "contextWindow": 40960,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "Qwen/Qwen3-30B-A3B-Instruct-2507",
        "name": "Qwen3 30B-A3B Instruct 2507",
        "contextWindow": 262144,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "Qwen/Qwen3-32B",
        "name": "Qwen3 32B",
        "contextWindow": 131072,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "Qwen/Qwen3-8B",
        "name": "Qwen3 8B",
        "contextWindow": 40960,
        "maxTokens": 32768,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "Qwen/Qwen3-Coder-30B-A3B-Instruct",
        "name": "Qwen3-Coder 30B-A3B Instruct",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "Qwen/Qwen3-Coder-480B-A35B-Instruct",
        "name": "Qwen3-Coder-480B-A35B-Instruct",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "Qwen/Qwen3-Coder-Next",
        "name": "Qwen3-Coder-Next",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "Qwen/Qwen3-Next-80B-A3B-Instruct",
        "name": "Qwen3-Next-80B-A3B-Instruct",
        "contextWindow": 262144,
        "maxTokens": 32768,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "Qwen/Qwen3-VL-235B-A22B-Instruct",
        "name": "Qwen3 VL 235B A22B Instruct",
        "contextWindow": 131072,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "Qwen/Qwen3-VL-235B-A22B-Thinking",
        "name": "Qwen3 VL 235B A22B Thinking",
        "contextWindow": 131072,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "Qwen/Qwen3-VL-30B-A3B-Instruct",
        "name": "Qwen3 VL 30B A3B Instruct",
        "contextWindow": 131072,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "Qwen/Qwen3.5-122B-A10B",
        "name": "Qwen3.5 122B-A10B",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "Qwen/Qwen3.5-27B",
        "name": "Qwen3.5 27B",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "Qwen/Qwen3.5-35B-A3B",
        "name": "Qwen3.5 35B-A3B",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "Qwen/Qwen3.5-397B-A17B",
        "name": "Qwen3.5-397B-A17B",
        "contextWindow": 262144,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "Qwen/Qwen3.5-9B",
        "name": "Qwen3.5 9B",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "Qwen/Qwen3.6-27B",
        "name": "Qwen3.6 27B",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "Qwen/Qwen3.6-35B-A3B",
        "name": "Qwen3.6 35B-A3B",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "Qwen/Qwen3.8-2.4T-A95B",
        "name": "Qwen3.8 2.4T A95B",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "Qwen/Qwen3.8-27B",
        "name": "Qwen3.8 27B",
        "contextWindow": 262144,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "stepfun-ai/Step-3.5-Flash",
        "name": "Step 3.5 Flash",
        "contextWindow": 262144,
        "maxTokens": 256000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "stepfun-ai/Step-3.7-Flash",
        "name": "Step 3.7 Flash",
        "contextWindow": 262144,
        "maxTokens": 256000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "tencent/Hy3",
        "name": "Hy3",
        "contextWindow": 262144,
        "maxTokens": 128000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "tencent/Hy4-flash",
        "name": "Hy4 flash",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "tencent/Hy4-preview",
        "name": "Hy4 preview",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "thinkingmachines/Inkling",
        "name": "Inkling",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "thinkingmachines/Inkling-2-Small",
        "name": "Inkling 2 Small",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "thinkingmachines/Inkling-Small",
        "name": "Inkling Small",
        "contextWindow": 524288,
        "maxTokens": 524288,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "XiaomiMiMo/MiMo-V2.5",
        "name": "MiMo-V2.5",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "XiaomiMiMo/MiMo-V2.5-Pro",
        "name": "MiMo-V2.5-Pro",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai-org/GLM-4.5",
        "name": "GLM-4.5",
        "contextWindow": 131072,
        "maxTokens": 98304,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai-org/GLM-4.5-Air",
        "name": "GLM-4.5-Air",
        "contextWindow": 131072,
        "maxTokens": 98304,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai-org/GLM-4.5V",
        "name": "GLM-4.5V",
        "contextWindow": 65536,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "zai-org/GLM-4.6",
        "name": "GLM-4.6",
        "contextWindow": 204800,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai-org/GLM-4.6V",
        "name": "GLM-4.6V",
        "contextWindow": 131072,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "zai-org/GLM-4.6V-Flash",
        "name": "GLM-4.6V-Flash",
        "contextWindow": 131072,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "zai-org/GLM-4.7",
        "name": "GLM-4.7",
        "contextWindow": 204800,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai-org/GLM-4.7-Flash",
        "name": "GLM-4.7-Flash",
        "contextWindow": 200000,
        "maxTokens": 128000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai-org/GLM-5",
        "name": "GLM-5",
        "contextWindow": 202752,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai-org/GLM-5.1",
        "name": "GLM-5.1",
        "contextWindow": 202752,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai-org/GLM-5.2",
        "name": "GLM-5.2",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai-org/GLM-5.3",
        "name": "GLM-5.3",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai-org/GLM-5.3-Flash",
        "name": "GLM-5.3-Flash",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "kimi-coding",
    "display_name": "kimi-coding",
    "models": [
      {
        "id": "k3",
        "name": "Kimi K3",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "k3-256k",
        "name": "Kimi K3-256K",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "k3.1-pro",
        "name": "Kimi K3.1 Pro",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "k3.1-pro-highspeed",
        "name": "Kimi K3.1 Pro Highspeed",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-for-coding",
        "name": "kimi-for-coding",
        "contextWindow": 1048576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-for-coding-highspeed",
        "name": "Kimi For Coding HighSpeed",
        "contextWindow": 262144,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "meta",
    "display_name": "meta",
    "models": [
      {
        "id": "muse-ember-1.0",
        "name": "Muse Ember",
        "contextWindow": 1048576,
        "maxTokens": 524288,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "muse-spark-1.1",
        "name": "Muse Spark 1.1",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "muse-spark-1.2",
        "name": "Muse Spark 1.2",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "muse-spark-1.2-contributor",
        "name": "Muse Spark 1.2 Contributor",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "muse-spark-1.3",
        "name": "Muse Spark 1.3",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "muse-spark-1.3-contributor",
        "name": "Muse Spark 1.3 Contributor",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "muse-wonder-1.0",
        "name": "Muse Wonder",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "minimax",
    "display_name": "minimax",
    "models": [
      {
        "id": "MiniMax-M2.7",
        "name": "MiniMax-M2.7",
        "contextWindow": 204800,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "MiniMax-M2.7-highspeed",
        "name": "MiniMax-M2.7-highspeed",
        "contextWindow": 204800,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "MiniMax-M3",
        "name": "MiniMax-M3",
        "contextWindow": 1000000,
        "maxTokens": 524288,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "MiniMax-M3.1-Flash",
        "name": "MiniMax-M3.1-Flash",
        "contextWindow": 1000000,
        "maxTokens": 524288,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "minimax-cn",
    "display_name": "minimax-cn",
    "models": [
      {
        "id": "MiniMax-M2.7",
        "name": "MiniMax-M2.7",
        "contextWindow": 204800,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "MiniMax-M2.7-highspeed",
        "name": "MiniMax-M2.7-highspeed",
        "contextWindow": 204800,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "MiniMax-M3",
        "name": "MiniMax-M3",
        "contextWindow": 1000000,
        "maxTokens": 524288,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "MiniMax-M3.1-Flash",
        "name": "MiniMax-M3.1-Flash",
        "contextWindow": 1000000,
        "maxTokens": 524288,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "mistral",
    "display_name": "mistral",
    "models": [
      {
        "id": "codestral-2508",
        "name": "Codestral 25.08",
        "contextWindow": 256000,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "codestral-latest",
        "name": "Codestral (latest)",
        "contextWindow": 256000,
        "maxTokens": 4096,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-v4-1-flash-1017",
        "name": "DeepSeek V4.1 Flash 1017",
        "contextWindow": 1048576,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "devstral-2512",
        "name": "Devstral 2",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "devstral-latest",
        "name": "Devstral 2",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "devstral-medium-latest",
        "name": "Devstral 2 (latest)",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "glm-5-2",
        "name": "GLM-5.2",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "labs-devstral-small-2512",
        "name": "Devstral Small 2",
        "contextWindow": 256000,
        "maxTokens": 256000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "labs-leanstral-1-5-1",
        "name": "Leanstral 1.5",
        "contextWindow": 262144,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "magistral-medium-latest",
        "name": "Magistral Medium (latest)",
        "contextWindow": 262144,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "ministral-14b-2512",
        "name": "Ministral 3 14B",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "ministral-3b-2512",
        "name": "Ministral 3 3B",
        "contextWindow": 131072,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "ministral-3b-latest",
        "name": "Ministral 3B (latest)",
        "contextWindow": 131072,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "ministral-8b-2512",
        "name": "Ministral 3 8B",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "ministral-8b-latest",
        "name": "Ministral 8B (latest)",
        "contextWindow": 262144,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral-large-2512",
        "name": "Mistral Large 3",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral-large-4",
        "name": "Mistral Large 4",
        "contextWindow": 1048576,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral-large-4-0-8",
        "name": "Mistral Large 4.0.8",
        "contextWindow": 1048576,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral-large-latest",
        "name": "Mistral Large (latest)",
        "contextWindow": 1048576,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral-medium-2505",
        "name": "Mistral Medium 3",
        "contextWindow": 131072,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral-medium-2508",
        "name": "Mistral Medium 3.1",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral-medium-2604",
        "name": "Mistral Medium 3.5",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral-medium-3.5",
        "name": "Mistral Medium 3.5",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral-medium-latest",
        "name": "Mistral Medium (latest)",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral-small-2506",
        "name": "Mistral Small 3.2",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral-small-2603",
        "name": "Mistral Small 4",
        "contextWindow": 262144,
        "maxTokens": 256000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral-small-latest",
        "name": "Mistral Small (latest)",
        "contextWindow": 262144,
        "maxTokens": 256000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "open-mistral-nemo",
        "name": "Open Mistral Nemo",
        "contextWindow": 128000,
        "maxTokens": 128000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "pixtral-12b",
        "name": "Pixtral 12B",
        "contextWindow": 128000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "voxtral-small-2507",
        "name": "Voxtral Small",
        "contextWindow": 32768,
        "maxTokens": 32000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "voxtral-small-latest",
        "name": "Voxtral Small (latest)",
        "contextWindow": 32768,
        "maxTokens": 32000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai-glm-5-2",
        "name": "GLM-5.2",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai-glm-5-3",
        "name": "GLM-5.3",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai-glm-5-3-flash",
        "name": "GLM-5.3-Flash",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "moonshotai",
    "display_name": "moonshotai",
    "models": [
      {
        "id": "kimi-k2.6",
        "name": "Kimi K2.6",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-k2.7-code",
        "name": "Kimi K2.7 Code",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-k2.7-code-highspeed",
        "name": "Kimi K2.7 Code HighSpeed",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-k3",
        "name": "Kimi K3",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-k3.1-pro",
        "name": "Kimi K3.1 Pro",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-k3.1-pro-highspeed",
        "name": "Kimi K3.1 Pro Highspeed",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "moonshotai-cn",
    "display_name": "moonshotai-cn",
    "models": [
      {
        "id": "kimi-k2.6",
        "name": "Kimi K2.6",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-k2.7-code",
        "name": "Kimi K2.7 Code",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-k2.7-code-highspeed",
        "name": "Kimi K2.7 Code HighSpeed",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-k3",
        "name": "Kimi K3",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-k3.1-pro",
        "name": "Kimi K3.1 Pro",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-k3.1-pro-highspeed",
        "name": "Kimi K3.1 Pro Highspeed",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "nvidia",
    "display_name": "nvidia",
    "models": [
      {
        "id": "google/gemma-3-12b-it",
        "name": "Gemma 3 12B IT",
        "contextWindow": 131072,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemma-3-4b-it",
        "name": "Gemma 3 4B IT",
        "contextWindow": 131072,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta/muse-glimmer-30b",
        "name": "Muse Glimmer 30B",
        "contextWindow": 131072,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "minimaxai/minimax-m3.1-flash",
        "name": "MiniMax-M3.1-Flash",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "nvidia/cosmos-reason2-8b",
        "name": "Cosmos Reason2 8B",
        "contextWindow": 131072,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
        "name": "Nemotron 3 Nano Omni",
        "contextWindow": 256000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "nvidia/nemotron-3-ultra-550b-a55b",
        "name": "Nemotron 3 Ultra 550B A55B",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "nvidia/nemotron-3.5-lightning-30b-a3b",
        "name": "Nemotron 3.5 Lightning 30B A3B",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "nvidia/nemotron-3.5-super-vl-120b-a12b",
        "name": "Nemotron 3.5 Super VL 120B A12B",
        "contextWindow": 1048576,
        "maxTokens": 8192,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "poolside/laguna-xs-2.1",
        "name": "Laguna XS 2.1",
        "contextWindow": 262144,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "stepfun-ai/step-5-preview",
        "name": "Step 5 Preview",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "z-ai/glm-5.3-flash",
        "name": "GLM-5.3-Flash",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "openai",
    "display_name": "openai",
    "models": [
      {
        "id": "chat-latest",
        "name": "Chat Latest",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4",
        "name": "GPT-4",
        "contextWindow": 8192,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "gpt-4-turbo",
        "name": "GPT-4 Turbo",
        "contextWindow": 128000,
        "maxTokens": 4096,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4.1",
        "name": "GPT-4.1",
        "contextWindow": 1047576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4.1-mini",
        "name": "GPT-4.1 mini",
        "contextWindow": 1047576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4.1-nano",
        "name": "GPT-4.1 nano",
        "contextWindow": 1047576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4o",
        "name": "GPT-4o",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4o-2024-05-13",
        "name": "GPT-4o (2024-05-13)",
        "contextWindow": 128000,
        "maxTokens": 4096,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4o-2024-08-06",
        "name": "GPT-4o (2024-08-06)",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4o-2024-11-20",
        "name": "GPT-4o (2024-11-20)",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-4o-mini",
        "name": "GPT-4o mini",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5",
        "name": "GPT-5",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5-chat-latest",
        "name": "GPT-5 Chat Latest",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5-mini",
        "name": "GPT-5 Mini",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5-nano",
        "name": "GPT-5 Nano",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5-pro",
        "name": "GPT-5 Pro",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.1",
        "name": "GPT-5.1",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.2",
        "name": "GPT-5.2",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.2-pro",
        "name": "GPT-5.2 Pro",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.3-codex",
        "name": "GPT-5.3 Codex",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.3-codex-spark",
        "name": "GPT-5.3 Codex Spark",
        "contextWindow": 128000,
        "maxTokens": 32000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.4",
        "name": "GPT-5.4",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.4-mini",
        "name": "GPT-5.4 mini",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.4-nano",
        "name": "GPT-5.4 nano",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.4-pro",
        "name": "GPT-5.4 Pro",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.5",
        "name": "GPT-5.5",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.5-pro",
        "name": "GPT-5.5 Pro",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-cyber",
        "name": "GPT-5.6 Cyber",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-luna",
        "name": "GPT-5.6 Luna",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-sol",
        "name": "GPT-5.6 Sol",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-terra",
        "name": "GPT-5.6 Terra",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-astra",
        "name": "GPT-6 Astra",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-cyber",
        "name": "GPT-6 Cyber",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-luna",
        "name": "GPT-6 Luna",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-sol",
        "name": "GPT-6 Sol",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.1-sol",
        "name": "GPT-6.1 Sol",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.1-terra",
        "name": "GPT-6.1 Terra",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.2-astra",
        "name": "GPT-6.2 Astra",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.2-sol",
        "name": "GPT-6.2 Sol",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-daybreak-blue-latest",
        "name": "Daybreak Blue",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-daybreak-red-latest",
        "name": "Daybreak Red",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "o1",
        "name": "o1",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "o1-pro",
        "name": "o1-pro",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "o3",
        "name": "o3",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "o3-mini",
        "name": "o3-mini",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "o3-pro",
        "name": "o3-pro",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "o4-mini",
        "name": "o4-mini",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "openai-codex",
    "display_name": "openai-codex",
    "models": [
      {
        "id": "gpt-5.6-luna",
        "name": "GPT-5.6 Luna",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-sol",
        "name": "GPT-5.6 Sol",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-terra",
        "name": "GPT-5.6 Terra",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-astra",
        "name": "GPT-6 Astra",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-luna",
        "name": "GPT-6 Luna",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-sol",
        "name": "GPT-6 Sol",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.1-sol",
        "name": "GPT-6.1 Sol",
        "contextWindow": 500000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.1-terra",
        "name": "GPT-6.1 Terra",
        "contextWindow": 500000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.2-astra",
        "name": "GPT-6.2 Astra",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.2-sol",
        "name": "GPT-6.2 Sol",
        "contextWindow": 500000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "opencode",
    "display_name": "opencode",
    "models": [
      {
        "id": "claude-fable-5",
        "name": "Claude Fable 5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-fable-5-1",
        "name": "Claude Fable 5.1",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-fable-5-2",
        "name": "Claude Fable 5.2",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-haiku-4-5",
        "name": "Claude Haiku 4.5",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-haiku-5-5",
        "name": "Claude Haiku 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-4-5",
        "name": "Claude Opus 4.5",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-4-6",
        "name": "Claude Opus 4.6",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-4-7",
        "name": "Claude Opus 4.7",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-4-8",
        "name": "Claude Opus 4.8",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-5",
        "name": "Claude Opus 5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-5-5",
        "name": "Claude Opus 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-sonnet-4-5",
        "name": "Claude Sonnet 4.5",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-sonnet-4-6",
        "name": "Claude Sonnet 4.6",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-sonnet-5",
        "name": "Claude Sonnet 5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-sonnet-5-5",
        "name": "Claude Sonnet 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.5-plus",
        "name": "Qwen3.5 Plus",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.6-plus",
        "name": "Qwen3.6 Plus",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.8-flash",
        "name": "Qwen3.8 Flash",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.5-flash",
        "name": "Gemini 3.5 Flash",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.5-flash-lite",
        "name": "Gemini 3.5 Flash Lite",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.6-flash",
        "name": "Gemini 3.6 Flash",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.7-flash",
        "name": "Gemini 3.7 Flash",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.8-flash",
        "name": "Gemini 3.8 Flash",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-4-argon",
        "name": "Gemini 4 Argon",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-4-carbon",
        "name": "Gemini 4 Carbon",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-4-hydrogen",
        "name": "Gemini 4 Hydrogen",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-4-neon",
        "name": "Gemini 4 Neon",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "beam-free",
        "name": "Beam Free",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "big-pickle",
        "name": "Big Pickle",
        "contextWindow": 200000,
        "maxTokens": 32000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-v4-pro",
        "name": "DeepSeek V4 Pro",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-v4.1-flash",
        "name": "DeepSeek V4.1 Flash 1017",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek-v4.1-flash-free",
        "name": "DeepSeek V4.1 Flash Free",
        "contextWindow": 200000,
        "maxTokens": 32000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "flint-40b-free",
        "name": "Flint 40B Free",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "glm-5.3",
        "name": "GLM-5.3",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "glm-5.3-flash",
        "name": "GLM-5.3-Flash",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "hy4-flash-free",
        "name": "Hy4 flash Free",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "iceman-free",
        "name": "Iceman Free",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "kimi-k2.5",
        "name": "Kimi K2.5",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-k2.6",
        "name": "Kimi K2.6",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-k2.7-code",
        "name": "Kimi K2.7 Code",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-k3",
        "name": "Kimi K3",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "longcat-2.5-free",
        "name": "LongCat 2.5 Free",
        "contextWindow": 1000000,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mimo-v2.6-flash-free",
        "name": "MiMo-V2.6-Flash Free",
        "contextWindow": 200000,
        "maxTokens": 32000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "minimax-m2.5",
        "name": "MiniMax-M2.5",
        "contextWindow": 204800,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "minimax-m2.7",
        "name": "MiniMax-M2.7",
        "contextWindow": 204800,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "minimax-m3",
        "name": "MiniMax-M3",
        "contextWindow": 512000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral-large-4",
        "name": "Mistral Large 4",
        "contextWindow": 524288,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "nemotron-3.5-lightning-free",
        "name": "Nemotron 3.5 Lightning Free",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "nemotron-3.5-super-vl-free",
        "name": "Nemotron 3.5 Super VL Free",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.8-max",
        "name": "Qwen3.8 Max",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "tidepool-alpha-free",
        "name": "Tidepool Alpha Free",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "gpt-5",
        "name": "GPT-5",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5-codex",
        "name": "GPT-5 Codex",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5-nano",
        "name": "GPT-5 Nano",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.1",
        "name": "GPT-5.1",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.1-codex",
        "name": "GPT-5.1 Codex",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.1-codex-max",
        "name": "GPT-5.1 Codex Max",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.1-codex-mini",
        "name": "GPT-5.1 Codex Mini",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.2",
        "name": "GPT-5.2",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.2-codex",
        "name": "GPT-5.2 Codex",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.3-codex",
        "name": "GPT-5.3 Codex",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.4",
        "name": "GPT-5.4",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.4-mini",
        "name": "GPT-5.4 Mini",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.4-nano",
        "name": "GPT-5.4 Nano",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.4-pro",
        "name": "GPT-5.4 Pro",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.5",
        "name": "GPT-5.5",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.5-pro",
        "name": "GPT-5.5 Pro",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-luna",
        "name": "GPT-5.6 Luna",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-sol",
        "name": "GPT-5.6 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-terra",
        "name": "GPT-5.6 Terra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-astra",
        "name": "GPT-6 Astra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-luna",
        "name": "GPT-6 Luna",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-sol",
        "name": "GPT-6 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.1-sol",
        "name": "GPT-6.1 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.2-astra",
        "name": "GPT-6.2 Astra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.2-sol",
        "name": "GPT-6.2 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "grok-4.5",
        "name": "Grok 4.5",
        "contextWindow": 500000,
        "maxTokens": 500000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "grok-4.6",
        "name": "Grok 4.6",
        "contextWindow": 500000,
        "maxTokens": 500000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "grok-4.7",
        "name": "Grok 4.7",
        "contextWindow": 500000,
        "maxTokens": 500000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "grok-build-0.1",
        "name": "Grok Build 0.1",
        "contextWindow": 256000,
        "maxTokens": 256000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "muse-ember-1.0",
        "name": "Muse Ember 1.0",
        "contextWindow": 1048576,
        "maxTokens": 270000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "muse-spark-1.2",
        "name": "Muse Spark 1.2",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "muse-spark-1.3",
        "name": "Muse Spark 1.3",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "muse-wonder-1.0",
        "name": "Muse Wonder",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "opencode-go",
    "display_name": "opencode-go",
    "models": [
      {
        "id": "claude-haiku-5-5",
        "name": "Claude Haiku 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "minimax-m3",
        "name": "MiniMax-M3",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.7-plus",
        "name": "Qwen3.7 Plus",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.8-flash",
        "name": "Qwen3.8 Flash",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.8-max",
        "name": "Qwen3.8 Max",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen4-max",
        "name": "Qwen4 Max",
        "contextWindow": 1000000,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-4-argon",
        "name": "Gemini 4 Argon",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "beam-free",
        "name": "Beam Free",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-v4-pro",
        "name": "DeepSeek V4 Pro",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-v4.1-flash",
        "name": "DeepSeek V4.1 Flash 1017",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "glm-5.3",
        "name": "GLM-5.3",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "glm-5.3-flash",
        "name": "GLM-5.3-Flash",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "hy3",
        "name": "Hy3",
        "contextWindow": 256000,
        "maxTokens": 128000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "hy4",
        "name": "Hy4",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "hy4-flash-free",
        "name": "Hy4 flash Free",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "hy4-preview",
        "name": "Hy4 preview",
        "contextWindow": 1024000,
        "maxTokens": 64000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "iceman-contributor-free",
        "name": "Iceman Contributor Free",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "kimi-k2.7-code",
        "name": "Kimi K2.7 Code",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-k3",
        "name": "Kimi K3",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-k3.1-pro",
        "name": "Kimi K3.1 Pro",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "longcat-2.0",
        "name": "LongCat-2.0",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "longcat-2.5-free",
        "name": "LongCat 2.5 Free",
        "contextWindow": 1000000,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mimo-v2.5",
        "name": "MiMo V2.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mimo-v2.5-pro",
        "name": "MiMo V2.5 Pro",
        "contextWindow": 1048576,
        "maxTokens": 128000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "mimo-v2.6-flash",
        "name": "MiMo-V2.6-Flash",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mimo-v2.6-pro",
        "name": "MiMo-V2.6-Pro",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "minimax-m3.1-flash",
        "name": "MiniMax M3.1 Flash",
        "contextWindow": 1000000,
        "maxTokens": 512000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "step-5-preview",
        "name": "Step 5 Preview",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-luna",
        "name": "GPT-5.6 Luna",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-luna",
        "name": "GPT-6 Luna",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "grok-4.7",
        "name": "Grok 4.7",
        "contextWindow": 500000,
        "maxTokens": 500000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "muse-spark-1.2-contributor",
        "name": "Muse Spark 1.2 Contributor",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "muse-spark-1.3-contributor",
        "name": "Muse Spark 1.3 Contributor",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "openrouter",
    "display_name": "openrouter",
    "models": [
      {
        "id": "~anthropic/claude-fable-latest",
        "name": "Anthropic: Claude Fable Latest",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "~anthropic/claude-haiku-latest",
        "name": "Anthropic: Claude Haiku Latest",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "~anthropic/claude-opus-latest",
        "name": "Anthropic: Claude Opus Latest",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "~anthropic/claude-sonnet-latest",
        "name": "Anthropic: Claude Sonnet Latest",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-fable-5",
        "name": "Anthropic: Claude Fable 5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-fable-5.1",
        "name": "Anthropic: Claude Fable 5.1",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-fable-5.2",
        "name": "Anthropic: Claude Fable 5.2",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-haiku-4.5",
        "name": "Anthropic: Claude Haiku 4.5",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-haiku-5.5",
        "name": "Anthropic: Claude Haiku 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-4.1",
        "name": "Anthropic: Claude Opus 4.1",
        "contextWindow": 200000,
        "maxTokens": 32000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-4.5",
        "name": "Anthropic: Claude Opus 4.5",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-4.6",
        "name": "Anthropic: Claude Opus 4.6",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-4.7",
        "name": "Anthropic: Claude Opus 4.7",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-4.8",
        "name": "Anthropic: Claude Opus 4.8",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-5",
        "name": "Anthropic: Claude Opus 5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-5.5",
        "name": "Anthropic: Claude Opus 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-sonnet-4.5",
        "name": "Anthropic: Claude Sonnet 4.5",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-sonnet-4.6",
        "name": "Anthropic: Claude Sonnet 4.6",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-sonnet-5",
        "name": "Anthropic: Claude Sonnet 5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-sonnet-5.5",
        "name": "Anthropic: Claude Sonnet 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "~deepseek/deepseek-flash-latest",
        "name": "DeepSeek: DeepSeek Flash Latest",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "~deepseek/deepseek-pro-latest",
        "name": "DeepSeek: DeepSeek Pro Latest",
        "contextWindow": 1048576,
        "maxTokens": 393216,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "~deepseek/deepseek-v4-flash-latest",
        "name": "DeepSeek: DeepSeek V4 Flash Latest",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "~google/gemini-flash-latest",
        "name": "Google: Gemini Flash Latest",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "~google/gemini-pro-latest",
        "name": "Google: Gemini Pro Latest",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "~moonshotai/kimi-latest",
        "name": "MoonshotAI: Kimi Latest",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "~openai/gpt-astra-latest",
        "name": "OpenAI: GPT Astra Latest",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "~openai/gpt-luna-latest",
        "name": "OpenAI: GPT Luna Latest",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "~openai/gpt-mini-latest",
        "name": "OpenAI: GPT Mini Latest",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "~openai/gpt-sol-latest",
        "name": "OpenAI: GPT Sol Latest",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "~openai/gpt-terra-latest",
        "name": "OpenAI: GPT Terra Latest",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "~unbiased/pareto-latest",
        "name": "Pareto Latest",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "~x-ai/grok-latest",
        "name": "xAI: Grok Latest",
        "contextWindow": 500000,
        "maxTokens": 450000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "~z-ai/glm-flash-latest",
        "name": "Z.ai: GLM Flash Latest",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "~z-ai/glm-latest",
        "name": "Z.ai: GLM Latest",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "aion-labs/aion-2.0",
        "name": "AionLabs: Aion-2.0",
        "contextWindow": 131072,
        "maxTokens": 32768,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "aion-labs/aion-3.0",
        "name": "AionLabs: Aion-3.0",
        "contextWindow": 131072,
        "maxTokens": 32768,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "aion-labs/aion-3.0-mini",
        "name": "AionLabs: Aion-3.0-Mini",
        "contextWindow": 131072,
        "maxTokens": 32768,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "aion-labs/aion-3.5",
        "name": "AionLabs: Aion 3.5",
        "contextWindow": 262144,
        "maxTokens": 32768,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "aion-labs/aion-3.5-mini",
        "name": "AionLabs: Aion 3.5 Mini",
        "contextWindow": 262144,
        "maxTokens": 32768,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "amazon/nova-2-lite-v1",
        "name": "Amazon: Nova 2 Lite",
        "contextWindow": 1000000,
        "maxTokens": 65535,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "amazon/nova-lite-v1",
        "name": "Amazon: Nova Lite 1.0",
        "contextWindow": 300000,
        "maxTokens": 5120,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "amazon/nova-micro-v1",
        "name": "Amazon: Nova Micro 1.0",
        "contextWindow": 128000,
        "maxTokens": 5120,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "amazon/nova-premier-v1",
        "name": "Amazon: Nova Premier 1.0",
        "contextWindow": 1000000,
        "maxTokens": 32000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "amazon/nova-pro-v1",
        "name": "Amazon: Nova Pro 1.0",
        "contextWindow": 300000,
        "maxTokens": 5120,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-fable-5:batch",
        "name": "Anthropic: Claude Fable 5 (batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-fable-5.1:batch",
        "name": "Anthropic: Claude Fable 5.1 (batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-fable-5.2:batch",
        "name": "Anthropic: Claude Fable 5.2 (batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-haiku-4.5:batch",
        "name": "Anthropic: Claude Haiku 4.5 (batch)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-haiku-5.5:batch",
        "name": "Anthropic: Claude Haiku 5.5 (batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-4.1:batch",
        "name": "Anthropic: Claude Opus 4.1 (batch)",
        "contextWindow": 200000,
        "maxTokens": 32000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-4.5:batch",
        "name": "Anthropic: Claude Opus 4.5 (batch)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-4.6:batch",
        "name": "Anthropic: Claude Opus 4.6 (batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-4.7:batch",
        "name": "Anthropic: Claude Opus 4.7 (batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-4.8:batch",
        "name": "Anthropic: Claude Opus 4.8 (batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-5:batch",
        "name": "Anthropic: Claude Opus 5 (batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-5.5:batch",
        "name": "Anthropic: Claude Opus 5.5 (batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-sonnet-4.5:batch",
        "name": "Anthropic: Claude Sonnet 4.5 (batch)",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-sonnet-4.6:batch",
        "name": "Anthropic: Claude Sonnet 4.6 (batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-sonnet-5:batch",
        "name": "Anthropic: Claude Sonnet 5 (batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-sonnet-5.5:batch",
        "name": "Anthropic: Claude Sonnet 5.5 (batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "auto",
        "name": "Auto",
        "contextWindow": 2000000,
        "maxTokens": 30000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "baidu/ernie-5.5-flash-preview:free",
        "name": "Baidu: ERNIE-5.5-Flash-Preview (free)",
        "contextWindow": 1024000,
        "maxTokens": 921600,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "baidu/ernie-light-dt-1.0-intl",
        "name": "Baidu: ERNIE-Light-DT-1.0",
        "contextWindow": 1024000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "bytedance-seed/seed-2-1-turbo",
        "name": "ByteDance Seed: Seed 2.1 Turbo",
        "contextWindow": 262144,
        "maxTokens": 235929,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "bytedance-seed/seed-2.0-lite",
        "name": "ByteDance Seed: Seed-2.0-Lite",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "bytedance-seed/seed-2.0-mini",
        "name": "ByteDance Seed: Seed-2.0-Mini",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "cohere/command-a",
        "name": "Cohere: Command A",
        "contextWindow": 256000,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "cohere/command-a-plus",
        "name": "Cohere: Command A+",
        "contextWindow": 192000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "cohere/command-r-08-2024",
        "name": "Cohere: Command R (08-2024)",
        "contextWindow": 128000,
        "maxTokens": 4000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "cohere/command-r-plus-08-2024",
        "name": "Cohere: Command R+ (08-2024)",
        "contextWindow": 128000,
        "maxTokens": 4000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "cohere/command-r7b-12-2024",
        "name": "Cohere: Command R7B (12-2024)",
        "contextWindow": 128000,
        "maxTokens": 4000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek/deepseek-chat",
        "name": "DeepSeek: DeepSeek V3",
        "contextWindow": 128000,
        "maxTokens": 16000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek/deepseek-chat-v3-0324",
        "name": "DeepSeek: DeepSeek V3 0324",
        "contextWindow": 128000,
        "maxTokens": 115200,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek/deepseek-chat-v3.1",
        "name": "DeepSeek: DeepSeek V3.1",
        "contextWindow": 163840,
        "maxTokens": 147456,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek/deepseek-r1-0528",
        "name": "DeepSeek: R1 0528",
        "contextWindow": 128000,
        "maxTokens": 32000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek/deepseek-v3.1-terminus",
        "name": "DeepSeek: DeepSeek V3.1 Terminus",
        "contextWindow": 163840,
        "maxTokens": 147456,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek/deepseek-v3.2",
        "name": "DeepSeek: DeepSeek V3.2",
        "contextWindow": 163840,
        "maxTokens": 147456,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek/deepseek-v3.2-exp",
        "name": "DeepSeek: DeepSeek V3.2 Exp",
        "contextWindow": 163840,
        "maxTokens": 147456,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek/deepseek-v4-flash",
        "name": "DeepSeek: DeepSeek V4 Flash 0423",
        "contextWindow": 1048576,
        "maxTokens": 393216,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek/deepseek-v4-flash-0731",
        "name": "DeepSeek: DeepSeek V4 Flash 0731",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek/deepseek-v4-flash-0731:batch",
        "name": "DeepSeek: DeepSeek V4 Flash 0731 (batch)",
        "contextWindow": 1048576,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek/deepseek-v4-flash-vision-exp",
        "name": "DeepSeek: DeepSeek V4 Flash Vision Exp",
        "contextWindow": 1048575,
        "maxTokens": 943717,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek/deepseek-v4-pro",
        "name": "DeepSeek: DeepSeek V4 Pro 0423",
        "contextWindow": 1048576,
        "maxTokens": 393216,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek/deepseek-v4-pro-0813",
        "name": "DeepSeek: DeepSeek V4 Pro 0813",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek/deepseek-v4.1-flash",
        "name": "DeepSeek: DeepSeek V4.1 Flash",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek/deepseek-v4.1-flash-1017",
        "name": "DeepSeek: DeepSeek V4.1 Flash 1017",
        "contextWindow": 1048576,
        "maxTokens": 393216,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek/deepseek-v4.1-flash-1017:batch",
        "name": "DeepSeek: DeepSeek V4.1 Flash 1017 (batch)",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek/deepseek-v4.1-flash:batch",
        "name": "DeepSeek: DeepSeek V4.1 Flash (batch)",
        "contextWindow": 1048576,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "dots-studio/dots-3-note-preview:free",
        "name": "Dots Studio: Dots3-Note Preview (free)",
        "contextWindow": 512000,
        "maxTokens": 460800,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "elorian/glimpse",
        "name": "Elorian: Glimpse",
        "contextWindow": 262144,
        "maxTokens": 256000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "fireworks/ember-1",
        "name": "Fireworks: Ember-1",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-2.5-flash",
        "name": "Google: Gemini 2.5 Flash",
        "contextWindow": 1048576,
        "maxTokens": 65535,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-2.5-flash-lite",
        "name": "Google: Gemini 2.5 Flash Lite",
        "contextWindow": 1048576,
        "maxTokens": 65535,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-2.5-pro",
        "name": "Google: Gemini 2.5 Pro",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-2.5-pro-preview",
        "name": "Google: Gemini 2.5 Pro Preview 06-05",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3-flash-preview",
        "name": "Google: Gemini 3 Flash Preview",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3-flash-preview:batch",
        "name": "Google: Gemini 3 Flash Preview (batch)",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3-pro-image",
        "name": "Google: Nano Banana Pro (Gemini 3 Pro Image)",
        "contextWindow": 65536,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.1-flash-lite",
        "name": "Google: Gemini 3.1 Flash Lite",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.1-flash-lite-preview",
        "name": "Google: Gemini 3.1 Flash Lite Preview",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.1-flash-lite:batch",
        "name": "Google: Gemini 3.1 Flash Lite (batch)",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.1-pro-preview",
        "name": "Google: Gemini 3.1 Pro Preview",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.1-pro-preview-customtools",
        "name": "Google: Gemini 3.1 Pro Preview Custom Tools",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.1-pro-preview:batch",
        "name": "Google: Gemini 3.1 Pro Preview (batch)",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.5-flash",
        "name": "Google: Gemini 3.5 Flash",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.5-flash-lite",
        "name": "Google: Gemini 3.5 Flash Lite",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.5-flash-lite:batch",
        "name": "Google: Gemini 3.5 Flash Lite (batch)",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.5-flash:batch",
        "name": "Google: Gemini 3.5 Flash (batch)",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.6-flash",
        "name": "Google: Gemini 3.6 Flash",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.6-flash:batch",
        "name": "Google: Gemini 3.6 Flash (batch)",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.7-flash",
        "name": "Google: Gemini 3.7 Flash",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.7-flash:batch",
        "name": "Google: Gemini 3.7 Flash (batch)",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.8-flash",
        "name": "Google: Gemini 3.8 Flash",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.8-flash:batch",
        "name": "Google: Gemini 3.8 Flash (batch)",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-4-argon",
        "name": "Google: Gemini 4 Argon",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-4-argon:batch",
        "name": "Google: Gemini 4 Argon (batch)",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-4-carbon",
        "name": "Google: Gemini 4 Carbon",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-4-carbon:batch",
        "name": "Google: Gemini 4 Carbon (batch)",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-4-hydrogen",
        "name": "Google: Gemini 4 Hydrogen",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-4-hydrogen:batch",
        "name": "Google: Gemini 4 Hydrogen (batch)",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-4-neon",
        "name": "Google: Gemini 4 Neon",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-4-neon:batch",
        "name": "Google: Gemini 4 Neon (batch)",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-nano-banana-2.1",
        "name": "Google: Nano Banana 2.1",
        "contextWindow": 65536,
        "maxTokens": 58982,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemma-3-12b-it",
        "name": "Google: Gemma 3 12B",
        "contextWindow": 131072,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemma-3-27b-it",
        "name": "Google: Gemma 3 27B",
        "contextWindow": 131072,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemma-4-26b-a4b-it",
        "name": "Google: Gemma 4 26B A4B ",
        "contextWindow": 262144,
        "maxTokens": 235929,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemma-4-26b-a4b-it:free",
        "name": "Google: Gemma 4 26B A4B  (free)",
        "contextWindow": 262144,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemma-4-31b-it",
        "name": "Google: Gemma 4 31B",
        "contextWindow": 262144,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemma-4-31b-it:free",
        "name": "Google: Gemma 4 31B (free)",
        "contextWindow": 262144,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "ibm-granite/granite-4.2-8b",
        "name": "IBM: Granite 4.2 8B",
        "contextWindow": 131072,
        "maxTokens": 117964,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "inclusionai/ling-3.0-flash",
        "name": "inclusionAI: Ling 3.0 Flash",
        "contextWindow": 262144,
        "maxTokens": 32768,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "inclusionai/ling-3.0-flash-vl",
        "name": "inclusionAI: Ling 3.0 Flash VL",
        "contextWindow": 131072,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "inclusionai/ling-3.0-tiny",
        "name": "inclusionAI: Ling 3.0 Tiny",
        "contextWindow": 262144,
        "maxTokens": 250000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "inclusionai/ling-3.1-flash",
        "name": "inclusionAI: Ling 3.1 Flash",
        "contextWindow": 1000000,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "inclusionai/ling-3.2-flash:free",
        "name": "inclusionAI: Ling 3.2 Flash (free)",
        "contextWindow": 1048576,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kt/midm-k-3.0-pro",
        "name": "KT: Mi:dm K 3.0 Pro",
        "contextWindow": 261795,
        "maxTokens": 235615,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "liquid/lfm-2.5-24b-a2b",
        "name": "LiquidAI: LFM2.5-24B-A2B",
        "contextWindow": 128000,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "liquid/lfm-3-1.7b",
        "name": "LiquidAI: LFM3-1.7B",
        "contextWindow": 262144,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "liquid/lfm-3-1.7b:free",
        "name": "LiquidAI: LFM3-1.7B (free)",
        "contextWindow": 262144,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "meituan/longcat-2.0",
        "name": "Meituan: LongCat 2.0",
        "contextWindow": 1048756,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "meta-llama/llama-3.1-70b-instruct",
        "name": "Meta: Llama 3.1 70B Instruct",
        "contextWindow": 131072,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "meta-llama/llama-3.1-8b-instruct",
        "name": "Meta: Llama 3.1 8B Instruct",
        "contextWindow": 131072,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "meta-llama/llama-3.3-70b-instruct",
        "name": "Meta: Llama 3.3 70B Instruct",
        "contextWindow": 128000,
        "maxTokens": 115200,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "meta-llama/llama-4-maverick",
        "name": "Meta: Llama 4 Maverick",
        "contextWindow": 524288,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta-llama/llama-4-scout",
        "name": "Meta: Llama 4 Scout",
        "contextWindow": 327680,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta/muse-ember",
        "name": "Meta: Muse Ember",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta/muse-glimmer-30b",
        "name": "Meta: Muse Glimmer 30B",
        "contextWindow": 131072,
        "maxTokens": 117964,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta/muse-glimmer-30b:batch",
        "name": "Meta: Muse Glimmer 30B (batch)",
        "contextWindow": 131072,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta/muse-spark-1.1",
        "name": "Meta: Muse Spark 1.1",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta/muse-spark-1.2",
        "name": "Meta: Muse Spark 1.2",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta/muse-spark-1.2-contributor",
        "name": "Meta: Muse Spark 1.2 Contributor",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta/muse-spark-1.3",
        "name": "Meta: Muse Spark 1.3",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta/muse-spark-1.3-contributor",
        "name": "Meta: Muse Spark 1.3 Contributor",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta/muse-spark-open",
        "name": "Meta: Muse Spark Open",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta/muse-wonder",
        "name": "Meta: Muse Wonder",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "minimax/minimax-m2.5",
        "name": "MiniMax: MiniMax M2.5",
        "contextWindow": 196608,
        "maxTokens": 176947,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "minimax/minimax-m2.7",
        "name": "MiniMax: MiniMax M2.7",
        "contextWindow": 196608,
        "maxTokens": 176947,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "minimax/minimax-m3",
        "name": "MiniMax: MiniMax M3",
        "contextWindow": 524288,
        "maxTokens": 512000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "minimax/minimax-m3:batch",
        "name": "MiniMax: MiniMax M3 (batch)",
        "contextWindow": 524288,
        "maxTokens": 512000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "minimax/minimax-m3.1-flash",
        "name": "MiniMax: MiniMax M3.1 Flash",
        "contextWindow": 1048576,
        "maxTokens": 524288,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistralai/codestral-2508",
        "name": "Mistral: Codestral 2508",
        "contextWindow": 256000,
        "maxTokens": 204800,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "mistralai/devstral-2512",
        "name": "Mistral: Devstral 2 2512",
        "contextWindow": 262144,
        "maxTokens": 209715,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "mistralai/ministral-14b-2512",
        "name": "Mistral: Ministral 3 14B 2512",
        "contextWindow": 262144,
        "maxTokens": 209715,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistralai/ministral-3b-2512",
        "name": "Mistral: Ministral 3 3B 2512",
        "contextWindow": 131072,
        "maxTokens": 104857,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistralai/ministral-8b-2512",
        "name": "Mistral: Ministral 3 8B 2512",
        "contextWindow": 262144,
        "maxTokens": 209715,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistralai/mistral-large",
        "name": "Mistral Large",
        "contextWindow": 128000,
        "maxTokens": 102400,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "mistralai/mistral-large-2407",
        "name": "Mistral Large 2407",
        "contextWindow": 131072,
        "maxTokens": 104857,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "mistralai/mistral-large-2512",
        "name": "Mistral: Mistral Large 3 2512",
        "contextWindow": 262144,
        "maxTokens": 209715,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistralai/mistral-large-4-0",
        "name": "Mistral: Mistral Large 4",
        "contextWindow": 1048576,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistralai/mistral-medium-3",
        "name": "Mistral: Mistral Medium 3",
        "contextWindow": 131072,
        "maxTokens": 104857,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistralai/mistral-medium-3-5",
        "name": "Mistral: Mistral Medium 3.5",
        "contextWindow": 262144,
        "maxTokens": 209715,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistralai/mistral-medium-3-5:batch",
        "name": "Mistral: Mistral Medium 3.5 (batch)",
        "contextWindow": 262144,
        "maxTokens": 209715,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistralai/mistral-medium-3.1",
        "name": "Mistral: Mistral Medium 3.1",
        "contextWindow": 131072,
        "maxTokens": 104857,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistralai/mistral-nemo",
        "name": "Mistral: Mistral Nemo",
        "contextWindow": 131072,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "mistralai/mistral-saba",
        "name": "Mistral: Saba",
        "contextWindow": 32768,
        "maxTokens": 26214,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "mistralai/mistral-small-2603",
        "name": "Mistral: Mistral Small 4",
        "contextWindow": 262144,
        "maxTokens": 209715,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistralai/mistral-small-3.1-24b-instruct",
        "name": "Mistral: Mistral Small 3.1 24B",
        "contextWindow": 128000,
        "maxTokens": 102400,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistralai/mistral-small-3.2-24b-instruct",
        "name": "Mistral: Mistral Small 3.2 24B",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistralai/mixtral-8x22b-instruct",
        "name": "Mistral: Mixtral 8x22B Instruct",
        "contextWindow": 65536,
        "maxTokens": 52428,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "mistralai/voxtral-small-24b-2507",
        "name": "Mistral: Voxtral Small 24B 2507",
        "contextWindow": 32768,
        "maxTokens": 26214,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "moonshotai/kimi-k2",
        "name": "MoonshotAI: Kimi K2 0711",
        "contextWindow": 131072,
        "maxTokens": 98304,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "moonshotai/kimi-k2-0905",
        "name": "MoonshotAI: Kimi K2 0905",
        "contextWindow": 262144,
        "maxTokens": 98304,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "moonshotai/kimi-k2-thinking",
        "name": "MoonshotAI: Kimi K2 Thinking",
        "contextWindow": 262144,
        "maxTokens": 98304,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "moonshotai/kimi-k2.5",
        "name": "MoonshotAI: Kimi K2.5",
        "contextWindow": 262144,
        "maxTokens": 4096,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "moonshotai/kimi-k2.6",
        "name": "MoonshotAI: Kimi K2.6",
        "contextWindow": 262144,
        "maxTokens": 235929,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "moonshotai/kimi-k2.7-code",
        "name": "MoonshotAI: Kimi K2.7 Code",
        "contextWindow": 262144,
        "maxTokens": 235929,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "moonshotai/kimi-k3",
        "name": "MoonshotAI: Kimi K3",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "moonshotai/kimi-k3:batch",
        "name": "MoonshotAI: Kimi K3 (batch)",
        "contextWindow": 1048576,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "moonshotai/kimi-k3.1-pro",
        "name": "MoonshotAI: Kimi K3.1 Pro",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "moonshotai/kimi-k3.1-pro:batch",
        "name": "MoonshotAI: Kimi K3.1 Pro (batch)",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "motif-technologies/motif-3",
        "name": "Motif Technologies: Motif 3",
        "contextWindow": 262144,
        "maxTokens": 235929,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "nex-agi/nex-n2.5-pro",
        "name": "Nex AGI: Nex-N2.5-Pro",
        "contextWindow": 262144,
        "maxTokens": 235929,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "nex-agi/nex-n2.6",
        "name": "Nex AGI: Nex-N2.6",
        "contextWindow": 262144,
        "maxTokens": 235929,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "nvidia/nemotron-3-nano-30b-a3b",
        "name": "NVIDIA: Nemotron 3 Nano 30B A3B",
        "contextWindow": 262144,
        "maxTokens": 235929,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
        "name": "NVIDIA: Nemotron 3 Nano Omni (free)",
        "contextWindow": 256000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "nvidia/nemotron-3-super-120b-a12b",
        "name": "NVIDIA: Nemotron 3 Super",
        "contextWindow": 262144,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "nvidia/nemotron-3-ultra-550b-a55b",
        "name": "NVIDIA: Nemotron 3 Ultra",
        "contextWindow": 262144,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "nvidia/nemotron-3-ultra-550b-a55b:free",
        "name": "NVIDIA: Nemotron 3 Ultra (free)",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "nvidia/nemotron-3.5-lightning",
        "name": "NVIDIA: Nemotron 3.5 Lightning",
        "contextWindow": 262144,
        "maxTokens": 235929,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "nvidia/nemotron-3.5-lightning:free",
        "name": "NVIDIA: Nemotron 3.5 Lightning (free)",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "nvidia/nemotron-3.5-super-vl",
        "name": "NVIDIA: Nemotron 3.5 Super VL",
        "contextWindow": 262144,
        "maxTokens": 235929,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "nvidia/nemotron-3.5-super-vl:free",
        "name": "NVIDIA: Nemotron 3.5 Super VL (free)",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-3.5-turbo-0613",
        "name": "OpenAI: GPT-3.5 Turbo (older v0613)",
        "contextWindow": 4095,
        "maxTokens": 3685,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai/gpt-3.5-turbo-16k",
        "name": "OpenAI: GPT-3.5 Turbo 16k",
        "contextWindow": 16385,
        "maxTokens": 4096,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai/gpt-4",
        "name": "OpenAI: GPT-4",
        "contextWindow": 8191,
        "maxTokens": 4096,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai/gpt-4-turbo:batch",
        "name": "OpenAI: GPT-4 Turbo (batch)",
        "contextWindow": 128000,
        "maxTokens": 4096,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4.1",
        "name": "OpenAI: GPT-4.1",
        "contextWindow": 1047576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4.1-mini",
        "name": "OpenAI: GPT-4.1 Mini",
        "contextWindow": 1047576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4.1-mini:batch",
        "name": "OpenAI: GPT-4.1 Mini (batch)",
        "contextWindow": 1047576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4.1-nano",
        "name": "OpenAI: GPT-4.1 Nano",
        "contextWindow": 1047576,
        "maxTokens": 942818,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4.1-nano:batch",
        "name": "OpenAI: GPT-4.1 Nano (batch)",
        "contextWindow": 1047576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4.1:batch",
        "name": "OpenAI: GPT-4.1 (batch)",
        "contextWindow": 1047576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4o",
        "name": "OpenAI: GPT-4o",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4o-2024-05-13",
        "name": "OpenAI: GPT-4o (2024-05-13)",
        "contextWindow": 128000,
        "maxTokens": 4096,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4o-2024-08-06",
        "name": "OpenAI: GPT-4o (2024-08-06)",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4o-2024-11-20",
        "name": "OpenAI: GPT-4o (2024-11-20)",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4o-mini",
        "name": "OpenAI: GPT-4o-mini",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4o-mini-2024-07-18",
        "name": "OpenAI: GPT-4o-mini (2024-07-18)",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4o-mini:batch",
        "name": "OpenAI: GPT-4o-mini (batch)",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4o:batch",
        "name": "OpenAI: GPT-4o (batch)",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5",
        "name": "OpenAI: GPT-5",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5-mini",
        "name": "OpenAI: GPT-5 Mini",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5-mini:batch",
        "name": "OpenAI: GPT-5 Mini (batch)",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5-nano",
        "name": "OpenAI: GPT-5 Nano",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5-nano:batch",
        "name": "OpenAI: GPT-5 Nano (batch)",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5-pro",
        "name": "OpenAI: GPT-5 Pro",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5-pro:batch",
        "name": "OpenAI: GPT-5 Pro (batch)",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5:batch",
        "name": "OpenAI: GPT-5 (batch)",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.1",
        "name": "OpenAI: GPT-5.1",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.1-codex",
        "name": "OpenAI: GPT-5.1-Codex",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.1-codex-max",
        "name": "OpenAI: GPT-5.1-Codex-Max",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.1-codex-mini",
        "name": "OpenAI: GPT-5.1-Codex-Mini",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.1:batch",
        "name": "OpenAI: GPT-5.1 (batch)",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.2",
        "name": "OpenAI: GPT-5.2",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.2-chat",
        "name": "OpenAI: GPT-5.2 Chat",
        "contextWindow": 128000,
        "maxTokens": 32000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.2-codex",
        "name": "OpenAI: GPT-5.2-Codex",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.2-pro",
        "name": "OpenAI: GPT-5.2 Pro",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.2-pro:batch",
        "name": "OpenAI: GPT-5.2 Pro (batch)",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.2:batch",
        "name": "OpenAI: GPT-5.2 (batch)",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.3-codex",
        "name": "OpenAI: GPT-5.3-Codex",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.4",
        "name": "OpenAI: GPT-5.4",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.4-mini",
        "name": "OpenAI: GPT-5.4 Mini",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.4-mini:batch",
        "name": "OpenAI: GPT-5.4 Mini (batch)",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.4-nano",
        "name": "OpenAI: GPT-5.4 Nano",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.4-nano:batch",
        "name": "OpenAI: GPT-5.4 Nano (batch)",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.4-pro",
        "name": "OpenAI: GPT-5.4 Pro",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.4-pro:batch",
        "name": "OpenAI: GPT-5.4 Pro (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.4:batch",
        "name": "OpenAI: GPT-5.4 (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.5",
        "name": "OpenAI: GPT-5.5",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.5-pro",
        "name": "OpenAI: GPT-5.5 Pro",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.5-pro:batch",
        "name": "OpenAI: GPT-5.5 Pro (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.5:batch",
        "name": "OpenAI: GPT-5.5 (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.6-luna",
        "name": "OpenAI: GPT-5.6 Luna",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.6-luna-pro",
        "name": "OpenAI: GPT-5.6 Luna Pro",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.6-luna-pro:batch",
        "name": "OpenAI: GPT-5.6 Luna Pro (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.6-luna:batch",
        "name": "OpenAI: GPT-5.6 Luna (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.6-sol",
        "name": "OpenAI: GPT-5.6 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.6-sol-pro",
        "name": "OpenAI: GPT-5.6 Sol Pro",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.6-sol-pro:batch",
        "name": "OpenAI: GPT-5.6 Sol Pro (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.6-sol:batch",
        "name": "OpenAI: GPT-5.6 Sol (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.6-terra",
        "name": "OpenAI: GPT-5.6 Terra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.6-terra-pro",
        "name": "OpenAI: GPT-5.6 Terra Pro",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.6-terra-pro:batch",
        "name": "OpenAI: GPT-5.6 Terra Pro (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.6-terra:batch",
        "name": "OpenAI: GPT-5.6 Terra (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6-astra",
        "name": "OpenAI: GPT-6 Astra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6-astra-pro",
        "name": "OpenAI: GPT-6 Astra Pro",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6-astra-pro:batch",
        "name": "OpenAI: GPT-6 Astra Pro (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6-astra:batch",
        "name": "OpenAI: GPT-6 Astra (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6-luna",
        "name": "OpenAI: GPT-6 Luna",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6-luna-pro",
        "name": "OpenAI: GPT-6 Luna Pro",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6-luna-pro:batch",
        "name": "OpenAI: GPT-6 Luna Pro (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6-luna:batch",
        "name": "OpenAI: GPT-6 Luna (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6-sol",
        "name": "OpenAI: GPT-6 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6-sol-pro",
        "name": "OpenAI: GPT-6 Sol Pro",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6-sol-pro:batch",
        "name": "OpenAI: GPT-6 Sol Pro (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6-sol:batch",
        "name": "OpenAI: GPT-6 Sol (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.1-sol",
        "name": "OpenAI: GPT-6.1 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.1-sol-pro",
        "name": "OpenAI: GPT-6.1 Sol Pro",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.1-sol-pro:batch",
        "name": "OpenAI: GPT-6.1 Sol Pro (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.1-sol:batch",
        "name": "OpenAI: GPT-6.1 Sol (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.1-terra",
        "name": "OpenAI: GPT-6.1 Terra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.1-terra-pro",
        "name": "OpenAI: GPT-6.1 Terra Pro",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.1-terra-pro:batch",
        "name": "OpenAI: GPT-6.1 Terra Pro (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.1-terra:batch",
        "name": "OpenAI: GPT-6.1 Terra (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.2-astra",
        "name": "OpenAI: GPT-6.2 Astra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.2-astra-pro",
        "name": "OpenAI: GPT-6.2 Astra Pro",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.2-astra-pro:batch",
        "name": "OpenAI: GPT-6.2 Astra Pro (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.2-astra:batch",
        "name": "OpenAI: GPT-6.2 Astra (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.2-sol",
        "name": "OpenAI: GPT-6.2 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.2-sol-pro",
        "name": "OpenAI: GPT-6.2 Sol Pro",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.2-sol-pro:batch",
        "name": "OpenAI: GPT-6.2 Sol Pro (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.2-sol:batch",
        "name": "OpenAI: GPT-6.2 Sol (batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-audio",
        "name": "OpenAI: GPT Audio",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai/gpt-audio-mini",
        "name": "OpenAI: GPT Audio Mini",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai/gpt-chat-latest",
        "name": "OpenAI: GPT Chat Latest",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-oss-120b",
        "name": "OpenAI: gpt-oss-120b",
        "contextWindow": 131072,
        "maxTokens": 117964,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai/gpt-oss-120b:batch",
        "name": "OpenAI: gpt-oss-120b (batch)",
        "contextWindow": 131072,
        "maxTokens": 117964,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai/gpt-oss-20b",
        "name": "OpenAI: gpt-oss-20b",
        "contextWindow": 131072,
        "maxTokens": 117964,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai/gpt-oss-20b:batch",
        "name": "OpenAI: gpt-oss-20b (batch)",
        "contextWindow": 131072,
        "maxTokens": 117964,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai/gpt-oss-safeguard-20b",
        "name": "OpenAI: gpt-oss-safeguard-20b",
        "contextWindow": 131072,
        "maxTokens": 65536,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai/o3",
        "name": "OpenAI: o3",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/o3-mini:batch",
        "name": "OpenAI: o3 Mini (batch)",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai/o3-pro",
        "name": "OpenAI: o3 Pro",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/o3:batch",
        "name": "OpenAI: o3 (batch)",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/o4-mini:batch",
        "name": "OpenAI: o4 Mini (batch)",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openrouter/auto",
        "name": "Auto Router",
        "contextWindow": 2000000,
        "maxTokens": 4096,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openrouter/auto-beta",
        "name": "Auto Router (Beta)",
        "contextWindow": 2000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openrouter/auto-code",
        "name": "Auto Code",
        "contextWindow": 2000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openrouter/free",
        "name": "Free Models Router",
        "contextWindow": 200000,
        "maxTokens": 4096,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openrouter/fusion",
        "name": "OpenRouter: Fusion",
        "contextWindow": 1000000,
        "maxTokens": 30000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openrouter/pareto-code",
        "name": "Pareto Code Router",
        "contextWindow": 2000000,
        "maxTokens": 4096,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "particle-ai/particle-1",
        "name": "Particle AI: Particle-1",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "particle-ai/particle-1:free",
        "name": "Particle AI: Particle-1 (free)",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "perceptron/perceptron-mk1.5",
        "name": "Perceptron: Perceptron Mk1.5",
        "contextWindow": 36864,
        "maxTokens": 8192,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "prism-ml/ternary-bonsai-2-27b",
        "name": "PrismML: Ternary Bonsai 2 27B",
        "contextWindow": 262144,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "prism-ml/ternary-bonsai-2-9b",
        "name": "PrismML: Ternary Bonsai 2 9B",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen-2.5-72b-instruct",
        "name": "Qwen2.5 72B Instruct",
        "contextWindow": 32768,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen/qwen-plus",
        "name": "Qwen: Qwen-Plus",
        "contextWindow": 1000000,
        "maxTokens": 32768,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen/qwen3-14b",
        "name": "Qwen: Qwen3 14B",
        "contextWindow": 40960,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen/qwen3-235b-a22b-2507",
        "name": "Qwen: Qwen3 235B A22B Instruct 2507",
        "contextWindow": 131072,
        "maxTokens": 117964,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen/qwen3-235b-a22b-thinking-2507",
        "name": "Qwen: Qwen3 235B A22B Thinking 2507",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen/qwen3-30b-a3b",
        "name": "Qwen: Qwen3 30B A3B",
        "contextWindow": 40960,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen/qwen3-30b-a3b-instruct-2507",
        "name": "Qwen: Qwen3 30B A3B Instruct 2507",
        "contextWindow": 262144,
        "maxTokens": 235929,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen/qwen3-32b",
        "name": "Qwen: Qwen3 32B",
        "contextWindow": 40960,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen/qwen3-coder",
        "name": "Qwen: Qwen3 Coder 480B A35B",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen/qwen3-coder-30b-a3b-instruct",
        "name": "Qwen: Qwen3 Coder 30B A3B Instruct",
        "contextWindow": 262144,
        "maxTokens": 235929,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen/qwen3-coder-flash",
        "name": "Qwen: Qwen3 Coder Flash",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen/qwen3-coder-next",
        "name": "Qwen: Qwen3 Coder Next",
        "contextWindow": 262144,
        "maxTokens": 235929,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen/qwen3-next-80b-a3b-instruct",
        "name": "Qwen: Qwen3 Next 80B A3B Instruct",
        "contextWindow": 262144,
        "maxTokens": 235929,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen/qwen3-vl-235b-a22b-instruct",
        "name": "Qwen: Qwen3 VL 235B A22B Instruct",
        "contextWindow": 131072,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3-vl-30b-a3b-instruct",
        "name": "Qwen: Qwen3 VL 30B A3B Instruct",
        "contextWindow": 262144,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3-vl-8b-instruct",
        "name": "Qwen: Qwen3 VL 8B Instruct",
        "contextWindow": 262144,
        "maxTokens": 235929,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.5-122b-a10b",
        "name": "Qwen: Qwen3.5-122B-A10B",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.5-27b",
        "name": "Qwen: Qwen3.5-27B",
        "contextWindow": 262144,
        "maxTokens": 81920,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.5-35b-a3b",
        "name": "Qwen: Qwen3.5-35B-A3B",
        "contextWindow": 262144,
        "maxTokens": 81920,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.5-397b-a17b",
        "name": "Qwen: Qwen3.5 397B A17B",
        "contextWindow": 262144,
        "maxTokens": 81920,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.5-9b",
        "name": "Qwen: Qwen3.5-9B",
        "contextWindow": 262144,
        "maxTokens": 235929,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.5-flash-02-23",
        "name": "Qwen: Qwen3.5-Flash",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.5-plus-02-15",
        "name": "Qwen: Qwen3.5 Plus 2026-02-15",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.5-plus-20260420",
        "name": "Qwen: Qwen3.5 Plus 2026-04-20",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.6-27b",
        "name": "Qwen: Qwen3.6 27B",
        "contextWindow": 262144,
        "maxTokens": 81920,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.6-35b-a3b",
        "name": "Qwen: Qwen3.6 35B A3B",
        "contextWindow": 262144,
        "maxTokens": 235929,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.6-flash",
        "name": "Qwen: Qwen3.6 Flash",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.6-plus",
        "name": "Qwen: Qwen3.6 Plus",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.7-flash",
        "name": "Qwen: Qwen3.7 Flash",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.7-max",
        "name": "Qwen: Qwen3.7 Max",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen/qwen3.7-plus",
        "name": "Qwen: Qwen3.7 Plus",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.7-plus:batch",
        "name": "Qwen: Qwen3.7 Plus (batch)",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.8-2.4t-a95b",
        "name": "Qwen: Qwen3.8 2.4T A95B",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen/qwen3.8-27b",
        "name": "Qwen: Qwen3.8 27B",
        "contextWindow": 262144,
        "maxTokens": 235929,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.8-27b:batch",
        "name": "Qwen: Qwen3.8 27B (batch)",
        "contextWindow": 262144,
        "maxTokens": 235929,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.8-flash",
        "name": "Qwen: Qwen3.8 Flash",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.8-max-0902",
        "name": "Qwen: Qwen3.8 Max (0902)",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.8-max-0902:batch",
        "name": "Qwen: Qwen3.8 Max (0902) (batch)",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.8-max-prime",
        "name": "Qwen: Qwen3.8 Max Prime",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen3.8-omni-flash",
        "name": "Qwen: Qwen3.8 Omni Flash",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen/qwen4-max",
        "name": "Qwen: Qwen4 Max",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "recursive/flint-v1.0:free",
        "name": "Recursive: Flint (free)",
        "contextWindow": 262144,
        "maxTokens": 235929,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "reflection/beam-1.0-501b-a23b",
        "name": "Reflection: Beam 1.0 501B A23B",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "rekaai/reka-edge",
        "name": "Reka Edge",
        "contextWindow": 16384,
        "maxTokens": 14745,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "relace/relace-search",
        "name": "Relace: Relace Search",
        "contextWindow": 256000,
        "maxTokens": 128000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "ricursiveai/ripple-65b-preview",
        "name": "Ricursive: Ripple 65B Preview",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "sakana/fugu-max",
        "name": "Sakana: Fugu Max",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "sakana/fugu-ultra",
        "name": "Sakana: Fugu Ultra",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "sakana/fugu-ultra-v2",
        "name": "Sakana: Fugu Ultra v2",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "sakana/sakana-namazu",
        "name": "Sakana: Sakana Namazu",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "stepfun/step-3.7-flash",
        "name": "StepFun: Step 3.7 Flash",
        "contextWindow": 256000,
        "maxTokens": 230400,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "stepfun/step-5-preview",
        "name": "StepFun: Step 5 Preview",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "tencent/hy3",
        "name": "Tencent: Hy3",
        "contextWindow": 262144,
        "maxTokens": 128000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "tencent/hy3-preview",
        "name": "Tencent: Hy3 preview",
        "contextWindow": 262144,
        "maxTokens": 235929,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "tencent/hy4",
        "name": "Tencent: Hy4",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "tencent/hy4-flash",
        "name": "Tencent: Hy4 flash",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "tencent/hy4-preview",
        "name": "Tencent: Hy4 preview",
        "contextWindow": 1048576,
        "maxTokens": 64000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "thinkingmachines/inkling",
        "name": "Thinking Machines: Inkling",
        "contextWindow": 524288,
        "maxTokens": 471859,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "thinkingmachines/inkling-2-small",
        "name": "Thinking Machines: Inkling 2 Small",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "thinkingmachines/inkling-small",
        "name": "Thinking Machines: Inkling Small",
        "contextWindow": 524288,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "thinkingmachines/inkling-small:batch",
        "name": "Thinking Machines: Inkling Small (batch)",
        "contextWindow": 524288,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "typesafe/jev-router",
        "name": "TypeSafe: Jev Router",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "unbiased/pareto-26.10",
        "name": "Pareto 26.10",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "unbiased/pareto-26.10-preview",
        "name": "Pareto 26.10 Preview",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "unbiased/pareto-26.9",
        "name": "Pareto 26.9",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "upstage/solar-mini4",
        "name": "Upstage: Solar Mini 4",
        "contextWindow": 524288,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "upstage/solar-pro4",
        "name": "Upstage: Solar Pro 4",
        "contextWindow": 524288,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "x-ai/grok-4.20",
        "name": "SpaceXSI: Grok 4.20",
        "contextWindow": 2000000,
        "maxTokens": 1800000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "x-ai/grok-4.3",
        "name": "SpaceXSI: Grok 4.3",
        "contextWindow": 1000000,
        "maxTokens": 900000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "x-ai/grok-4.3:batch",
        "name": "SpaceXSI: Grok 4.3 (batch)",
        "contextWindow": 1000000,
        "maxTokens": 900000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "x-ai/grok-4.5",
        "name": "SpaceXSI: Grok 4.5",
        "contextWindow": 500000,
        "maxTokens": 450000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "x-ai/grok-4.6",
        "name": "SpaceXSI: Grok 4.6",
        "contextWindow": 500000,
        "maxTokens": 450000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "x-ai/grok-4.6:batch",
        "name": "SpaceXSI: Grok 4.6 (batch)",
        "contextWindow": 500000,
        "maxTokens": 450000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "x-ai/grok-4.7",
        "name": "SpaceXSI: Grok 4.7",
        "contextWindow": 500000,
        "maxTokens": 450000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "x-ai/grok-4.7:batch",
        "name": "SpaceXSI: Grok 4.7 (batch)",
        "contextWindow": 500000,
        "maxTokens": 450000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "xiaomi/mimo-v2.5",
        "name": "Xiaomi: MiMo-V2.5",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "xiaomi/mimo-v2.5-pro",
        "name": "Xiaomi: MiMo-V2.5-Pro",
        "contextWindow": 262144,
        "maxTokens": 235929,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "xiaomi/mimo-v2.6-flash",
        "name": "Xiaomi: MiMo-V2.6-Flash",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "xiaomi/mimo-v2.6-pro",
        "name": "Xiaomi: MiMo-V2.6-Pro",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "xiaomi/mimo-v2.6-pro-ultraspeed",
        "name": "Xiaomi: MiMo-V2.6-Pro-UltraSpeed",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "z-ai/glm-4.5",
        "name": "Z.ai: GLM 4.5",
        "contextWindow": 131072,
        "maxTokens": 98304,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "z-ai/glm-4.5-air",
        "name": "Z.ai: GLM 4.5 Air",
        "contextWindow": 131072,
        "maxTokens": 98304,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "z-ai/glm-4.5v",
        "name": "Z.ai: GLM 4.5V",
        "contextWindow": 65536,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "z-ai/glm-4.6",
        "name": "Z.ai: GLM 4.6",
        "contextWindow": 202752,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "z-ai/glm-4.6v",
        "name": "Z.ai: GLM 4.6V",
        "contextWindow": 131072,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "z-ai/glm-4.7",
        "name": "Z.ai: GLM 4.7",
        "contextWindow": 202752,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "z-ai/glm-4.7-flash",
        "name": "Z.ai: GLM 4.7 Flash",
        "contextWindow": 131072,
        "maxTokens": 117964,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "z-ai/glm-5",
        "name": "Z.ai: GLM 5",
        "contextWindow": 202752,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "z-ai/glm-5-turbo",
        "name": "Z.ai: GLM 5 Turbo",
        "contextWindow": 202752,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "z-ai/glm-5.1",
        "name": "Z.ai: GLM 5.1",
        "contextWindow": 204800,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "z-ai/glm-5.2",
        "name": "Z.ai: GLM 5.2",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "z-ai/glm-5.2:batch",
        "name": "Z.ai: GLM 5.2 (batch)",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "z-ai/glm-5.3",
        "name": "Z.ai: GLM 5.3",
        "contextWindow": 1048576,
        "maxTokens": 943718,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "z-ai/glm-5.3-flash",
        "name": "Z.ai: GLM 5.3 Flash",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "z-ai/glm-5.3-flash:batch",
        "name": "Z.ai: GLM 5.3 Flash (batch)",
        "contextWindow": 1048575,
        "maxTokens": 943717,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "z-ai/glm-5.3-flashx",
        "name": "Z.ai: GLM 5.3 FlashX",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "z-ai/glm-5.3-flashx-legal",
        "name": "Z.ai: GLM 5.3 FlashX Legal",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "z-ai/glm-5.3-prime",
        "name": "Z.ai: GLM 5.3 Prime",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "z-ai/glm-5.3:batch",
        "name": "Z.ai: GLM 5.3 (batch)",
        "contextWindow": 1048575,
        "maxTokens": 943717,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "z-ai/glm-5v-turbo",
        "name": "Z.ai: GLM 5V Turbo",
        "contextWindow": 202752,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "qwen-token-plan",
    "display_name": "qwen-token-plan",
    "models": [
      {
        "id": "deepseek-v4-flash-0731",
        "name": "DeepSeek V4 Flash 0731",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-v4-pro",
        "name": "DeepSeek V4 Pro",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-v4-pro-0813",
        "name": "DeepSeek V4 Pro 0813",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-v4.1-flash",
        "name": "DeepSeek V4.1 Flash",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek-v4.1-flash-1017",
        "name": "DeepSeek V4.1 Flash 1017",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "glm-5",
        "name": "GLM-5",
        "contextWindow": 202752,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "glm-5.1",
        "name": "GLM-5.1",
        "contextWindow": 202752,
        "maxTokens": 128000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "glm-5.2",
        "name": "GLM-5.2",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "glm-5.3",
        "name": "GLM-5.3",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "kimi-k2.5",
        "name": "Kimi K2.5",
        "contextWindow": 262144,
        "maxTokens": 98304,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-k2.6",
        "name": "Kimi K2.6",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-k2.7-code",
        "name": "Kimi K2.7 Code",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "MiniMax-M2.5",
        "name": "MiniMax-M2.5",
        "contextWindow": 196608,
        "maxTokens": 32768,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen3.6-flash",
        "name": "Qwen3.6 Flash",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.6-plus",
        "name": "Qwen3.6 Plus",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.7-max",
        "name": "Qwen3.7 Max",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen3.7-plus",
        "name": "Qwen3.7 Plus",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.8-flash",
        "name": "Qwen3.8 Flash",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.8-max",
        "name": "Qwen3.8 Max",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen4-max-preview",
        "name": "Qwen4 Max Preview",
        "contextWindow": 1000000,
        "maxTokens": 393216,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "qwen-token-plan-cn",
    "display_name": "qwen-token-plan-cn",
    "models": [
      {
        "id": "deepseek-v4-flash-0731",
        "name": "DeepSeek V4 Flash 0731",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-v4-pro",
        "name": "DeepSeek V4 Pro",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-v4-pro-0813",
        "name": "DeepSeek V4 Pro 0813",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-v4.1-flash",
        "name": "DeepSeek V4.1 Flash",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek-v4.1-flash-1017",
        "name": "DeepSeek V4.1 Flash 1017",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "glm-5",
        "name": "GLM-5",
        "contextWindow": 202752,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "glm-5.1",
        "name": "GLM-5.1",
        "contextWindow": 202752,
        "maxTokens": 128000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "glm-5.2",
        "name": "GLM-5.2",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "glm-5.3",
        "name": "GLM-5.3",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "kimi-k2.5",
        "name": "Kimi K2.5",
        "contextWindow": 262144,
        "maxTokens": 98304,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-k2.6",
        "name": "Kimi K2.6",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-k2.7-code",
        "name": "Kimi K2.7 Code",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "MiniMax-M2.5",
        "name": "MiniMax-M2.5",
        "contextWindow": 196608,
        "maxTokens": 32768,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen3.6-flash",
        "name": "Qwen3.6 Flash",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.6-plus",
        "name": "Qwen3.6 Plus",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.7-max",
        "name": "Qwen3.7 Max",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen3.7-plus",
        "name": "Qwen3.7 Plus",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.8-flash",
        "name": "Qwen3.8 Flash",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.8-max",
        "name": "Qwen3.8 Max",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen4-max-preview",
        "name": "Qwen4 Max Preview",
        "contextWindow": 1000000,
        "maxTokens": 393216,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "qwen-token-plan-individual",
    "display_name": "qwen-token-plan-individual",
    "models": [
      {
        "id": "deepseek-v4-flash-0731",
        "name": "DeepSeek V4 Flash 0731",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-v4-pro",
        "name": "DeepSeek V4 Pro",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-v4-pro-0813",
        "name": "DeepSeek V4 Pro 0813",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-v4.1-flash",
        "name": "DeepSeek V4.1 Flash",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek-v4.1-flash-1017",
        "name": "DeepSeek V4.1 Flash 1017",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "glm-5.2",
        "name": "GLM-5.2",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "glm-5.3",
        "name": "GLM-5.3",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen3.6-flash",
        "name": "Qwen3.6 Flash",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.7-max",
        "name": "Qwen3.7 Max",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen3.7-plus",
        "name": "Qwen3.7 Plus",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.8-flash",
        "name": "Qwen3.8 Flash",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.8-max",
        "name": "Qwen3.8 Max",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen4-max-preview",
        "name": "Qwen4 Max Preview",
        "contextWindow": 1000000,
        "maxTokens": 393216,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "qwen-token-plan-individual-cn",
    "display_name": "qwen-token-plan-individual-cn",
    "models": [
      {
        "id": "deepseek-v4-flash-0731",
        "name": "DeepSeek V4 Flash 0731",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-v4-pro",
        "name": "DeepSeek V4 Pro",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-v4-pro-0813",
        "name": "DeepSeek V4 Pro 0813",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-v4.1-flash",
        "name": "DeepSeek V4.1 Flash",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek-v4.1-flash-1017",
        "name": "DeepSeek V4.1 Flash 1017",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "glm-5.2",
        "name": "GLM-5.2",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "glm-5.3",
        "name": "GLM-5.3",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen3.6-flash",
        "name": "Qwen3.6 Flash",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.7-max",
        "name": "Qwen3.7 Max",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen3.7-plus",
        "name": "Qwen3.7 Plus",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.8-flash",
        "name": "Qwen3.8 Flash",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.8-max",
        "name": "Qwen3.8 Max",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen4-max-preview",
        "name": "Qwen4 Max Preview",
        "contextWindow": 1000000,
        "maxTokens": 393216,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "radius",
    "display_name": "radius",
    "models": [
      {
        "id": "balanced",
        "name": "Balanced",
        "contextWindow": 1048576,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "cheap",
        "name": "Cheap",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-fable-5",
        "name": "Claude Fable 5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-fable-5-1",
        "name": "Claude Fable 5.1",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-fable-5-2",
        "name": "Claude Fable 5.2",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-haiku-4-5",
        "name": "Claude Haiku 4.5",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-haiku-5-5",
        "name": "Claude Haiku 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-4-5",
        "name": "Claude Opus 4.5",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-4-8",
        "name": "Claude Opus 4.8",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-5",
        "name": "Claude Opus 5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-opus-5-5",
        "name": "Claude Opus 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-sonnet-4-5",
        "name": "Claude Sonnet 4.5",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-sonnet-5",
        "name": "Claude Sonnet 5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "claude-sonnet-5-5",
        "name": "Claude Sonnet 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek-v4.1-flash",
        "name": "DeepSeek V4.1 Flash",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-3.8-flash",
        "name": "Gemini 3.8 Flash",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-4-argon",
        "name": "Gemini 4 Argon",
        "contextWindow": 1048576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-4-hydrogen",
        "name": "Gemini 4 Hydrogen",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gemini-4-neon",
        "name": "Gemini 4 Neon",
        "contextWindow": 1048576,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "glm-5.3",
        "name": "GLM-5.3",
        "contextWindow": 1048576,
        "maxTokens": 128000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "glm-5.3-flash",
        "name": "GLM-5.3 Flash",
        "contextWindow": 1048575,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-luna",
        "name": "GPT 5.6 Luna",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-sol",
        "name": "GPT 5.6 Sol",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-5.6-terra",
        "name": "GPT 5.6 Terra",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-astra",
        "name": "GPT 6 Astra",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-luna",
        "name": "GPT 6 Luna",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6-sol",
        "name": "GPT 6 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.1-sol",
        "name": "GPT 6.1 Sol",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.1-terra",
        "name": "GPT 6.1 Terra",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.2-astra",
        "name": "GPT 6.2 Astra",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "gpt-6.2-sol",
        "name": "GPT 6.2 Sol",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "grok-4.7",
        "name": "Grok 4.7",
        "contextWindow": 500000,
        "maxTokens": 450000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-k3",
        "name": "Kimi K3",
        "contextWindow": 1048576,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "kimi-k3.1-pro",
        "name": "Kimi K3.1 Pro",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "minimax-m3",
        "name": "MiniMax M3",
        "contextWindow": 524288,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "minimax-m3.1-flash",
        "name": "MiniMax M3.1 Flash",
        "contextWindow": 1000000,
        "maxTokens": 524288,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral-large-4",
        "name": "Mistral Large 4",
        "contextWindow": 1048576,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "precise",
        "name": "Precise",
        "contextWindow": 272000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "recursive/flint",
        "name": "Flint (free, trains on data)",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text"
        ]
      }
    ]
  },
  {
    "provider": "together",
    "display_name": "together",
    "models": [
      {
        "id": "deepseek-ai/DeepSeek-V4-Pro-0813",
        "name": "DeepSeek V4 Pro 0813",
        "contextWindow": 1048576,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek-ai/DeepSeek-V4.1-Flash",
        "name": "DeepSeek V4.1 Flash",
        "contextWindow": 1048576,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta-models/Muse-Spark-Open-816B-A42B",
        "name": "Muse Spark Open",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "MiniMaxAI/MiniMax-M3",
        "name": "MiniMax-M3",
        "contextWindow": 524288,
        "maxTokens": 524288,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "moonshotai/Kimi-K3",
        "name": "Kimi K3",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "moonshotai/Kimi-K3.1-Pro",
        "name": "Kimi K3.1 Pro",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "nvidia/NVIDIA-Nemotron-3.5-Super-VL",
        "name": "Nemotron 3.5 Super VL 120B A12B",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-oss-120b",
        "name": "GPT OSS 120B",
        "contextWindow": 131072,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "Qwen/Qwen3.5-9B",
        "name": "Qwen3.5 9B",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "Qwen/Qwen3.6-Plus",
        "name": "Qwen3.6 Plus",
        "contextWindow": 1000000,
        "maxTokens": 65536,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "Qwen/Qwen3.7-Max",
        "name": "Qwen3.7 Max",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "reflection/Beam-1.0-501B-A23B",
        "name": "Beam 1.0 501B A23B",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "thinkingmachines/Inkling",
        "name": "Inkling",
        "contextWindow": 524288,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "zai-org/GLM-5.2",
        "name": "GLM-5.2",
        "contextWindow": 1048575,
        "maxTokens": 164000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai-org/GLM-5.3",
        "name": "GLM-5.3",
        "contextWindow": 1048575,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai-org/GLM-5.3-Flash",
        "name": "GLM-5.3-Flash",
        "contextWindow": 1048575,
        "maxTokens": 400000,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "vercel-ai-gateway",
    "display_name": "vercel-ai-gateway",
    "models": [
      {
        "id": "alibaba/qwen-3-14b",
        "name": "Qwen3-14B",
        "contextWindow": 40960,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "alibaba/qwen-3-30b",
        "name": "Qwen3-30B-A3B",
        "contextWindow": 40960,
        "maxTokens": 16384,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "alibaba/qwen-3-32b",
        "name": "Qwen 3 32B",
        "contextWindow": 128000,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "alibaba/qwen3-coder-30b-a3b",
        "name": "Qwen 3 Coder 30B A3B Instruct",
        "contextWindow": 262144,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "alibaba/qwen3-coder-next",
        "name": "Qwen3 Coder Next",
        "contextWindow": 256000,
        "maxTokens": 256000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "alibaba/qwen3-max-thinking",
        "name": "Qwen 3 Max Thinking",
        "contextWindow": 256000,
        "maxTokens": 65536,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "alibaba/qwen3-next-80b-a3b-instruct",
        "name": "Qwen3 Next 80B A3B Instruct",
        "contextWindow": 262144,
        "maxTokens": 32768,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "alibaba/qwen3-vl-instruct",
        "name": "Qwen3 VL 235B A22B Instruct",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "alibaba/qwen3.5-flash",
        "name": "Qwen 3.5 Flash",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "alibaba/qwen3.5-plus",
        "name": "Qwen 3.5 Plus",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "alibaba/qwen3.6-27b",
        "name": "Qwen 3.6 27B",
        "contextWindow": 256000,
        "maxTokens": 256000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "alibaba/qwen3.6-35b-a3b",
        "name": "Qwen 3.6 35B A3B",
        "contextWindow": 262144,
        "maxTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "alibaba/qwen3.6-plus",
        "name": "Qwen 3.6 Plus",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "alibaba/qwen3.7-flash",
        "name": "Qwen 3.7 Flash",
        "contextWindow": 991000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "alibaba/qwen3.7-max",
        "name": "Qwen 3.7 Max",
        "contextWindow": 991000,
        "maxTokens": 64000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "alibaba/qwen3.7-plus",
        "name": "Qwen 3.7 Plus",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "alibaba/qwen3.8-2.4t-a95b",
        "name": "Qwen3.8 2.4T A95B",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "alibaba/qwen3.8-27b",
        "name": "Qwen3.8 27B",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "alibaba/qwen3.8-flash",
        "name": "Qwen 3.8 Flash",
        "contextWindow": 991000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "alibaba/qwen3.8-max",
        "name": "Qwen 3.8 Max",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "alibaba/qwen3.8-max-0902",
        "name": "Qwen3.8 Max 0902",
        "contextWindow": 991000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "alibaba/qwen3.8-max-prime",
        "name": "Qwen 3.8 Max Prime",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "alibaba/qwen3.8-omni-flash",
        "name": "Qwen 3.8 Omni Flash",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "alibaba/qwen4-max",
        "name": "Qwen 4 Max",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "amazon/nova-2-lite",
        "name": "Nova 2 Lite",
        "contextWindow": 1000000,
        "maxTokens": 1000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "amazon/nova-lite",
        "name": "Nova Lite",
        "contextWindow": 300000,
        "maxTokens": 8192,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "amazon/nova-micro",
        "name": "Nova Micro",
        "contextWindow": 128000,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "amazon/nova-pro",
        "name": "Nova Pro",
        "contextWindow": 300000,
        "maxTokens": 8192,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-fable-5",
        "name": "Claude Fable 5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-fable-5-batch",
        "name": "Claude Fable 5 (Batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-fable-5.1",
        "name": "Claude Fable 5.1",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-fable-5.1-batch",
        "name": "Claude Fable 5.1 (Batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-fable-5.2",
        "name": "Claude Fable 5.2",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-fable-5.2-batch",
        "name": "Claude Fable 5.2 (Batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-fable-5.2-fast",
        "name": "Claude Fable 5.2 (Fast)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-haiku-4.5",
        "name": "Claude Haiku 4.5",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-haiku-4.5-batch",
        "name": "Claude Haiku 4.5 (Batch)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-haiku-5.5",
        "name": "Claude Haiku 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-haiku-5.5-batch",
        "name": "Claude Haiku 5.5 (Batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-4.5",
        "name": "Claude Opus 4.5",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-4.5-batch",
        "name": "Claude Opus 4.5 (Batch)",
        "contextWindow": 200000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-4.6",
        "name": "Claude Opus 4.6",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-4.6-batch",
        "name": "Claude Opus 4.6 (Batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-4.7",
        "name": "Claude Opus 4.7",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-4.7-batch",
        "name": "Claude Opus 4.7 (Batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-4.8",
        "name": "Claude Opus 4.8",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-4.8-batch",
        "name": "Claude Opus 4.8 (Batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-4.8-fast",
        "name": "Claude Opus 4.8 (Fast)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-5",
        "name": "Claude Opus 5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-5-batch",
        "name": "Claude Opus 5 (Batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-5-fast",
        "name": "Claude Opus 5 (Fast)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-5.5",
        "name": "Claude Opus 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-5.5-batch",
        "name": "Claude Opus 5.5 (Batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-opus-5.5-fast",
        "name": "Claude Opus 5.5 (Fast)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-sonnet-4.5",
        "name": "Claude Sonnet 4.5",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-sonnet-4.5-batch",
        "name": "Claude Sonnet 4.5 (Batch)",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-sonnet-4.6",
        "name": "Claude Sonnet 4.6",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-sonnet-4.6-batch",
        "name": "Claude Sonnet 4.6 (Batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-sonnet-5",
        "name": "Claude Sonnet 5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-sonnet-5-batch",
        "name": "Claude Sonnet 5 (Batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-sonnet-5.5",
        "name": "Claude Sonnet 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "anthropic/claude-sonnet-5.5-batch",
        "name": "Claude Sonnet 5.5 (Batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "bytedance/seed-2.1-turbo",
        "name": "Seed 2.1 Turbo",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "callstack/apex",
        "name": "Apex",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "cohere/command-a",
        "name": "Command A",
        "contextWindow": 256000,
        "maxTokens": 8000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek/deepseek-r1",
        "name": "DeepSeek-R1",
        "contextWindow": 128000,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek/deepseek-v3.1",
        "name": "DeepSeek V3.1",
        "contextWindow": 163840,
        "maxTokens": 128000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek/deepseek-v3.2",
        "name": "DeepSeek V3.2",
        "contextWindow": 128000,
        "maxTokens": 8000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek/deepseek-v3.2-thinking",
        "name": "DeepSeek V3.2 Thinking",
        "contextWindow": 128000,
        "maxTokens": 8000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek/deepseek-v4-flash",
        "name": "DeepSeek V4 Flash",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek/deepseek-v4-flash-0731",
        "name": "DeepSeek V4 Flash 0731",
        "contextWindow": 1000000,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek/deepseek-v4-flash-vision-exp",
        "name": "DeepSeek V4 Flash Vision Exp",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek/deepseek-v4-pro",
        "name": "DeepSeek V4 Pro",
        "contextWindow": 1048600,
        "maxTokens": 1048600,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek/deepseek-v4-pro-0813",
        "name": "DeepSeek V4 Pro 0813",
        "contextWindow": 1048600,
        "maxTokens": 384000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "deepseek/deepseek-v4.1-flash",
        "name": "DeepSeek V4.1 Flash",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek/deepseek-v4.1-flash-1017",
        "name": "DeepSeek V4.1 Flash 1017",
        "contextWindow": 1048576,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek/deepseek-v4.1-flash-1017-fast",
        "name": "DeepSeek V4.1 Flash 1017 Fast",
        "contextWindow": 1048576,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek/deepseek-v4.1-flash-1017-ultrafast",
        "name": "DeepSeek V4.1 Flash 1017 Ultrafast",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "deepseek/deepseek-v4.1-flash-fast",
        "name": "DeepSeek V4.1 Flash Fast",
        "contextWindow": 1048576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "fireworks/ember-1",
        "name": "Ember-1",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-2.5-flash",
        "name": "Gemini 2.5 Flash",
        "contextWindow": 1000000,
        "maxTokens": 65535,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-2.5-flash-batch",
        "name": "Gemini 2.5 Flash (Batch)",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-2.5-flash-lite",
        "name": "Gemini 2.5 Flash Lite",
        "contextWindow": 1048576,
        "maxTokens": 65535,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-2.5-flash-lite-batch",
        "name": "Gemini 2.5 Flash Lite (Batch)",
        "contextWindow": 1048576,
        "maxTokens": 65535,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-2.5-pro",
        "name": "Gemini 2.5 Pro",
        "contextWindow": 1048576,
        "maxTokens": 65535,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-2.5-pro-batch",
        "name": "Gemini 2.5 Pro (Batch)",
        "contextWindow": 1048576,
        "maxTokens": 65535,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3-flash",
        "name": "Gemini 3 Flash",
        "contextWindow": 1000000,
        "maxTokens": 65000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3-flash-batch",
        "name": "Gemini 3 Flash (Batch)",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.1-flash-lite",
        "name": "Gemini 3.1 Flash Lite",
        "contextWindow": 1000000,
        "maxTokens": 65000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.1-flash-lite-batch",
        "name": "Gemini 3.1 Flash Lite (Batch)",
        "contextWindow": 1000000,
        "maxTokens": 65000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.1-pro-preview",
        "name": "Gemini 3.1 Pro Preview",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.1-pro-preview-batch",
        "name": "Gemini 3.1 Pro Preview (Batch)",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.5-flash",
        "name": "Gemini 3.5 Flash",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.5-flash-lite",
        "name": "Gemini 3.5 Flash Lite",
        "contextWindow": 1000000,
        "maxTokens": 65000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.5-flash-lite-batch",
        "name": "Gemini 3.5 Flash Lite (Batch)",
        "contextWindow": 1000000,
        "maxTokens": 65000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.6-flash",
        "name": "Gemini 3.6 Flash",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.6-flash-batch",
        "name": "Gemini 3.6 Flash (Batch)",
        "contextWindow": 1000000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.7-flash",
        "name": "Gemini 3.7 Flash",
        "contextWindow": 1000000,
        "maxTokens": 65535,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-3.8-flash",
        "name": "Gemini 3.8 Flash",
        "contextWindow": 1000000,
        "maxTokens": 65535,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-4-argon",
        "name": "Gemini 4 Argon",
        "contextWindow": 1000000,
        "maxTokens": 1000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-4-carbon",
        "name": "Gemini 4 Carbon",
        "contextWindow": 1000000,
        "maxTokens": 1000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-4-hydrogen",
        "name": "Gemini 4 Hydrogen",
        "contextWindow": 1000000,
        "maxTokens": 1000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemini-4-neon",
        "name": "Gemini 4 Neon",
        "contextWindow": 1000000,
        "maxTokens": 1000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemma-4-26b-a4b-it",
        "name": "Google Gemma 4 26B A4B",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "google/gemma-4-31b-it",
        "name": "Gemma 4 31B IT",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "humansand/ampersand-v0.1",
        "name": "Ampersand v0.1",
        "contextWindow": 1000000,
        "maxTokens": 32768,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "inception/mercury-3",
        "name": "Mercury 3",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "inclusionai/ling-3.0-flash",
        "name": "Ling 3.0 Flash",
        "contextWindow": 256000,
        "maxTokens": 32000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "inclusionai/ling-3.0-flash-fin",
        "name": "Ling 3.0 Flash Fin",
        "contextWindow": 256000,
        "maxTokens": 32000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "inclusionai/ling-3.0-flash-sante",
        "name": "Ling 3.0 Flash Sante",
        "contextWindow": 256000,
        "maxTokens": 32000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "inclusionai/ling-3.0-flash-vl",
        "name": "Ling 3.0 Flash VL",
        "contextWindow": 256000,
        "maxTokens": 32000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "inclusionai/ling-3.1-flash",
        "name": "Ling 3.1 Flash",
        "contextWindow": 262144,
        "maxTokens": 32768,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "inclusionai/ling-3.1-flash-1019",
        "name": "Ling 3.1 Flash 1019",
        "contextWindow": 1000000,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "interfaze/interfaze-beta",
        "name": "Interfaze Beta",
        "contextWindow": 1000000,
        "maxTokens": 32000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "liquid/lfm2.5-24b-a2b",
        "name": "LFM2.5-24B-A2B",
        "contextWindow": 128000,
        "maxTokens": 8200,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "meituan/longcat-2.5",
        "name": "LongCat 2.5",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta/llama-3.1-70b",
        "name": "Llama 3.1 70B Instruct",
        "contextWindow": 128000,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "meta/llama-3.1-8b",
        "name": "Llama 3.1 8B Instruct",
        "contextWindow": 128000,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "meta/llama-3.3-70b",
        "name": "Llama 3.3 70B Instruct",
        "contextWindow": 128000,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "meta/llama-4-maverick",
        "name": "Llama 4 Maverick 17B Instruct",
        "contextWindow": 128000,
        "maxTokens": 8192,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta/llama-4-scout",
        "name": "Llama 4 Scout 17B Instruct",
        "contextWindow": 128000,
        "maxTokens": 8192,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta/muse-ember",
        "name": "Muse Ember",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta/muse-glimmer-30b",
        "name": "Muse Glimmer 30B",
        "contextWindow": 131072,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta/muse-spark-1.1",
        "name": "Muse Spark 1.1",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta/muse-spark-1.2",
        "name": "Muse Spark 1.2",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta/muse-spark-1.2-contributor",
        "name": "Muse Spark 1.2 Contributor",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta/muse-spark-1.3",
        "name": "Muse Spark 1.3",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta/muse-spark-1.3-contributor",
        "name": "Muse Spark 1.3 Contributor",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta/muse-spark-open",
        "name": "Muse Spark Open",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "meta/muse-wonder-1.0",
        "name": "Muse Wonder",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "minimax/minimax-m2.1",
        "name": "MiniMax M2.1",
        "contextWindow": 204800,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "minimax/minimax-m2.5",
        "name": "MiniMax M2.5",
        "contextWindow": 1000000,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "minimax/minimax-m2.7",
        "name": "MiniMax M2.7",
        "contextWindow": 196608,
        "maxTokens": 196608,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "minimax/minimax-m3",
        "name": "MiniMax M3",
        "contextWindow": 1000000,
        "maxTokens": 1000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "minimax/minimax-m3.1-flash",
        "name": "MiniMax-M3.1-Flash",
        "contextWindow": 1000000,
        "maxTokens": 524288,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral/codestral",
        "name": "Mistral Codestral",
        "contextWindow": 128000,
        "maxTokens": 4000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "mistral/ministral-14b",
        "name": "Ministral 14B",
        "contextWindow": 262144,
        "maxTokens": 256000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral/ministral-3b",
        "name": "Ministral 3B",
        "contextWindow": 131072,
        "maxTokens": 4000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral/ministral-8b",
        "name": "Ministral 8B",
        "contextWindow": 262144,
        "maxTokens": 4000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral/mistral-large-3",
        "name": "Mistral Large 3",
        "contextWindow": 262144,
        "maxTokens": 256000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral/mistral-large-4",
        "name": "Mistral Large 4",
        "contextWindow": 1048576,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral/mistral-medium-3.5",
        "name": "Mistral Medium Latest",
        "contextWindow": 262144,
        "maxTokens": 256000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mistral/mistral-nemo",
        "name": "Mistral Nemo 12B",
        "contextWindow": 131072,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "mistral/mistral-small",
        "name": "Mistral Small",
        "contextWindow": 262144,
        "maxTokens": 4000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mixedbread/toast-1",
        "name": "Toast 1",
        "contextWindow": 131000,
        "maxTokens": 4000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "moonshotai/kimi-k2",
        "name": "Kimi K2 Instruct",
        "contextWindow": 131072,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "moonshotai/kimi-k2.5",
        "name": "Kimi K2.5",
        "contextWindow": 256000,
        "maxTokens": 256000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "moonshotai/kimi-k2.6",
        "name": "Kimi K2.6",
        "contextWindow": 262000,
        "maxTokens": 262000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "moonshotai/kimi-k2.7-code",
        "name": "Kimi K2.7 Code",
        "contextWindow": 256000,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "moonshotai/kimi-k2.7-code-highspeed",
        "name": "Kimi K2.7 Code High Speed",
        "contextWindow": 262144,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "moonshotai/kimi-k3",
        "name": "Kimi K3",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "moonshotai/kimi-k3-fast",
        "name": "Kimi K3 Fast",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "moonshotai/kimi-k3.1-pro",
        "name": "Kimi K3.1 Pro",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "moonshotai/kimi-k3.1-pro-highspeed",
        "name": "Kimi K3.1 Pro Highspeed",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "nvidia/nemotron-3-super-120b-a12b",
        "name": "NVIDIA Nemotron 3 Super 120B A12B",
        "contextWindow": 256000,
        "maxTokens": 32000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "nvidia/nemotron-3-ultra-550b-a55b",
        "name": "Nemotron 3 Ultra",
        "contextWindow": 1000000,
        "maxTokens": 65000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "nvidia/nemotron-3.5-lightning",
        "name": "Nemotron 3.5 Lightning 30B",
        "contextWindow": 262144,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "nvidia/nemotron-3.5-lightning-free",
        "name": "Nemotron 3.5 Lightning Free",
        "contextWindow": 1000000,
        "maxTokens": 65000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "nvidia/nemotron-3.5-super-vl",
        "name": "NVIDIA Nemotron 3.5 Super VL",
        "contextWindow": 1048576,
        "maxTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "nvidia/nemotron-nano-12b-v2-vl",
        "name": "Nvidia Nemotron Nano 12B V2 VL",
        "contextWindow": 131072,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "nvidia/nemotron-nano-9b-v2",
        "name": "Nvidia Nemotron Nano 9B V2",
        "contextWindow": 131072,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai/gpt-4.1",
        "name": "GPT-4.1",
        "contextWindow": 1047576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4.1-batch",
        "name": "GPT-4.1 (Batch)",
        "contextWindow": 1047576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4.1-fast",
        "name": "GPT-4.1 (Fast)",
        "contextWindow": 1047576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4.1-mini",
        "name": "GPT-4.1 mini",
        "contextWindow": 1047576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4.1-mini-batch",
        "name": "GPT-4.1 mini (Batch)",
        "contextWindow": 1047576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4.1-mini-fast",
        "name": "GPT-4.1 mini (Fast)",
        "contextWindow": 1047576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4.1-nano",
        "name": "GPT-4.1 nano",
        "contextWindow": 1047576,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4o",
        "name": "GPT-4o",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4o-batch",
        "name": "GPT-4o (Batch)",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4o-fast",
        "name": "GPT-4o (Fast)",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4o-mini",
        "name": "GPT-4o mini",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4o-mini-batch",
        "name": "GPT-4o mini (Batch)",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-4o-mini-fast",
        "name": "GPT-4o mini (Fast)",
        "contextWindow": 128000,
        "maxTokens": 16384,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5",
        "name": "GPT-5",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5-batch",
        "name": "GPT-5 (Batch)",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5-codex",
        "name": "GPT-5-Codex",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5-fast",
        "name": "GPT-5 (Fast)",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5-mini",
        "name": "GPT-5 mini",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5-mini-batch",
        "name": "GPT-5 mini (Batch)",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5-mini-fast",
        "name": "GPT-5 mini (Fast)",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5-nano",
        "name": "GPT-5 nano",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5-nano-batch",
        "name": "GPT-5 nano (Batch)",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5-pro",
        "name": "GPT-5 pro",
        "contextWindow": 400000,
        "maxTokens": 272000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5-pro-batch",
        "name": "GPT-5 pro (Batch)",
        "contextWindow": 400000,
        "maxTokens": 272000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.1-codex",
        "name": "GPT-5.1-Codex",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.1-codex-max",
        "name": "GPT 5.1 Codex Max",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.1-codex-mini",
        "name": "GPT 5.1 Codex Mini",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.1-thinking",
        "name": "GPT 5.1 Thinking",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.1-thinking-fast",
        "name": "GPT 5.1 Thinking (Fast)",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.2",
        "name": "GPT 5.2",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.2-batch",
        "name": "GPT 5.2 (Batch)",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.2-codex",
        "name": "GPT 5.2 Codex",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.2-fast",
        "name": "GPT 5.2 (Fast)",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.2-pro",
        "name": "GPT 5.2 ",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.3-codex",
        "name": "GPT 5.3 Codex",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.3-codex-fast",
        "name": "GPT 5.3 Codex (Fast)",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.4",
        "name": "GPT 5.4",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.4-batch",
        "name": "GPT 5.4 (Batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.4-fast",
        "name": "GPT 5.4 (Fast)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.4-mini",
        "name": "GPT 5.4 Mini",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.4-mini-batch",
        "name": "GPT 5.4 Mini (Batch)",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.4-mini-fast",
        "name": "GPT 5.4 Mini (Fast)",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.4-nano",
        "name": "GPT 5.4 Nano",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.4-nano-batch",
        "name": "GPT 5.4 Nano (Batch)",
        "contextWindow": 400000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.4-pro",
        "name": "GPT 5.4 Pro",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.5",
        "name": "GPT 5.5",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.5-batch",
        "name": "GPT 5.5 (Batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.5-fast",
        "name": "GPT 5.5 (Fast)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.5-pro",
        "name": "GPT 5.5 Pro",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.5-pro-batch",
        "name": "GPT 5.5 Pro (Batch)",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.6-luna",
        "name": "GPT 5.6 Luna",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.6-luna-batch",
        "name": "GPT 5.6 Luna (Batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.6-luna-fast",
        "name": "GPT 5.6 Luna (Fast)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.6-sol",
        "name": "GPT 5.6 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.6-sol-batch",
        "name": "GPT 5.6 Sol (Batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.6-sol-fast",
        "name": "GPT 5.6 Sol (Fast)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.6-terra",
        "name": "GPT 5.6 Terra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.6-terra-batch",
        "name": "GPT 5.6 Terra (Batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-5.6-terra-fast",
        "name": "GPT 5.6 Terra (Fast)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6-astra",
        "name": "GPT-6 Astra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6-astra-batch",
        "name": "GPT-6 Astra (Batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6-astra-fast",
        "name": "GPT-6 Astra (Fast)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6-luna",
        "name": "GPT-6 Luna",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6-luna-batch",
        "name": "GPT-6 Luna (Batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6-luna-fast",
        "name": "GPT-6 Luna (Fast)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6-sol",
        "name": "GPT-6 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6-sol-batch",
        "name": "GPT-6 Sol (Batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6-sol-fast",
        "name": "GPT-6 Sol (Fast)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.1-sol",
        "name": "GPT-6.1 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.1-sol-batch",
        "name": "GPT-6.1 Sol (Batch)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.1-sol-fast",
        "name": "GPT-6.1 Sol (Fast)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.1-terra",
        "name": "GPT-6.1 Terra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.1-terra-fast",
        "name": "GPT-6.1 Terra (Fast)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.2-astra",
        "name": "GPT-6.2 Astra",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.2-astra-fast",
        "name": "GPT-6.2 Astra (Fast)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.2-sol",
        "name": "GPT-6.2 Sol",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-6.2-sol-fast",
        "name": "GPT-6.2 Sol (Fast)",
        "contextWindow": 1050000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/gpt-oss-120b",
        "name": "GPT OSS 120B",
        "contextWindow": 131072,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai/gpt-oss-20b",
        "name": "GPT OSS 20B",
        "contextWindow": 131072,
        "maxTokens": 8192,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai/gpt-oss-safeguard-120b",
        "name": "GPT OSS Safeguard 120B",
        "contextWindow": 128000,
        "maxTokens": 16000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai/gpt-oss-safeguard-20b",
        "name": "GPT OSS Safeguard 20B",
        "contextWindow": 128000,
        "maxTokens": 16000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai/o1",
        "name": "o1",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/o3",
        "name": "o3",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/o3-fast",
        "name": "o3 (Fast)",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/o3-mini",
        "name": "o3-mini",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "openai/o3-pro",
        "name": "o3 Pro",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "openai/o4-mini",
        "name": "o4-mini",
        "contextWindow": 200000,
        "maxTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "paperinstruments/ultramarine-1-flash",
        "name": "Ultramarine 1 Flash",
        "contextWindow": 1048576,
        "maxTokens": 131000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "particle/particle-1",
        "name": "Particle-1",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "quiverai/arrow-2",
        "name": "Arrow 2",
        "contextWindow": 131072,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "quiverai/arrow-2-telos",
        "name": "Arrow 2 Telos",
        "contextWindow": 131072,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "recursive/flint-v1.0",
        "name": "Flint",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "reflection/beam",
        "name": "Beam 1.0",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "reflection/beam-free",
        "name": "Beam 1.0 (Free)",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "sakana/fugu-max",
        "name": "Fugu Max",
        "contextWindow": 1000000,
        "maxTokens": 1000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "sakana/fugu-ultra",
        "name": "Fugu Ultra",
        "contextWindow": 1000000,
        "maxTokens": 1000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "sakana/fugu-ultra-v2",
        "name": "Fugu Ultra v2",
        "contextWindow": 1000000,
        "maxTokens": 1000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "sakana/namazu",
        "name": "Sakana Namazu",
        "contextWindow": 256000,
        "maxTokens": 256000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "spacexai/grok-4.20-multi-agent",
        "name": "Grok 4.20 Multi-Agent",
        "contextWindow": 2000000,
        "maxTokens": 2000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "spacexai/grok-4.20-multi-agent-batch",
        "name": "Grok 4.20 Multi-Agent (Batch)",
        "contextWindow": 2000000,
        "maxTokens": 2000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "spacexai/grok-4.20-multi-agent-beta",
        "name": "Grok 4.20 Multi Agent Beta",
        "contextWindow": 2000000,
        "maxTokens": 2000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "spacexai/grok-4.20-non-reasoning",
        "name": "Grok 4.20 Non-Reasoning",
        "contextWindow": 2000000,
        "maxTokens": 2000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "spacexai/grok-4.20-non-reasoning-batch",
        "name": "Grok 4.20 Non-Reasoning (Batch)",
        "contextWindow": 2000000,
        "maxTokens": 2000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "spacexai/grok-4.20-non-reasoning-beta",
        "name": "Grok 4.20 Beta Non-Reasoning",
        "contextWindow": 2000000,
        "maxTokens": 2000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "spacexai/grok-4.20-reasoning",
        "name": "Grok 4.20 Reasoning",
        "contextWindow": 2000000,
        "maxTokens": 2000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "spacexai/grok-4.20-reasoning-batch",
        "name": "Grok 4.20 Reasoning (Batch)",
        "contextWindow": 2000000,
        "maxTokens": 2000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "spacexai/grok-4.20-reasoning-beta",
        "name": "Grok 4.20 Beta Reasoning",
        "contextWindow": 2000000,
        "maxTokens": 2000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "spacexai/grok-4.3",
        "name": "Grok 4.3",
        "contextWindow": 1000000,
        "maxTokens": 1000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "spacexai/grok-4.3-batch",
        "name": "Grok 4.3 (Batch)",
        "contextWindow": 1000000,
        "maxTokens": 1000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "spacexai/grok-4.5",
        "name": "Grok 4.5",
        "contextWindow": 500000,
        "maxTokens": 500000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "spacexai/grok-4.6",
        "name": "Grok 4.6",
        "contextWindow": 500000,
        "maxTokens": 500000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "spacexai/grok-4.7",
        "name": "Grok 4.7",
        "contextWindow": 500000,
        "maxTokens": 500000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "spacexai/grok-voice-3.0",
        "name": "Grok Voice 3.0",
        "contextWindow": 4096,
        "maxTokens": 4096,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "stealth/glyph-cluster",
        "name": "Glyph Cluster",
        "contextWindow": 256000,
        "maxTokens": 256000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "stepfun/step-3.7-flash",
        "name": "Step 3.7 Flash",
        "contextWindow": 256000,
        "maxTokens": 256000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "stepfun/step-5-preview",
        "name": "Step 5 Preview",
        "contextWindow": 1000000,
        "maxTokens": 1000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "tencent/hy3",
        "name": "Tencent Hy3",
        "contextWindow": 262144,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "tencent/hy4",
        "name": "Tencent Hy4",
        "contextWindow": 1024000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "tencent/hy4-flash",
        "name": "Tencent Hy4 Flash",
        "contextWindow": 1024000,
        "maxTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "tencent/hy4-preview",
        "name": "Tencent Hy4 Preview",
        "contextWindow": 1024000,
        "maxTokens": 64000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "thinkingmachines/inkling",
        "name": "Inkling",
        "contextWindow": 256000,
        "maxTokens": 256000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "thinkingmachines/inkling-2-small",
        "name": "Inkling 2 Small",
        "contextWindow": 1048576,
        "maxTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "thinkingmachines/inkling-small",
        "name": "Inkling Small",
        "contextWindow": 1000000,
        "maxTokens": 1000000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "xiaomi/mimo-v2.6-flash",
        "name": "MiMo V2.6 Flash",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "xiaomi/mimo-v2.6-pro",
        "name": "MiMo V2.6 Pro",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "xiaomi/mimo-v2.6-pro-ultraspeed",
        "name": "MiMo V2.6 Pro UltraSpeed",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "zai/glm-4.5",
        "name": "GLM 4.5",
        "contextWindow": 128000,
        "maxTokens": 96000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai/glm-4.5-air",
        "name": "GLM 4.5 Air",
        "contextWindow": 128000,
        "maxTokens": 96000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai/glm-4.5v",
        "name": "GLM 4.5V",
        "contextWindow": 66000,
        "maxTokens": 16000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "zai/glm-4.6",
        "name": "GLM 4.6",
        "contextWindow": 200000,
        "maxTokens": 96000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai/glm-4.7",
        "name": "GLM 4.7",
        "contextWindow": 200000,
        "maxTokens": 120000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai/glm-4.7-flash",
        "name": "GLM 4.7 Flash",
        "contextWindow": 200000,
        "maxTokens": 131000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai/glm-4.7-flashx",
        "name": "GLM 4.7 FlashX",
        "contextWindow": 200000,
        "maxTokens": 128000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai/glm-5",
        "name": "GLM 5",
        "contextWindow": 202800,
        "maxTokens": 131100,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai/glm-5-turbo",
        "name": "GLM 5 Turbo",
        "contextWindow": 202800,
        "maxTokens": 131100,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai/glm-5.1",
        "name": "GLM 5.1",
        "contextWindow": 202800,
        "maxTokens": 64000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai/glm-5.2",
        "name": "GLM 5.2",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai/glm-5.2-fast",
        "name": "GLM 5.2 Fast",
        "contextWindow": 1000000,
        "maxTokens": 128000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai/glm-5.3",
        "name": "GLM 5.3",
        "contextWindow": 1000000,
        "maxTokens": 1000000,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai/glm-5.3-fast",
        "name": "GLM 5.3 Fast",
        "contextWindow": 1048576,
        "maxTokens": 262144,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "zai/glm-5.3-flash",
        "name": "GLM 5.3 Flash",
        "contextWindow": 1000000,
        "maxTokens": 131000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "zai/glm-5.3-flashx",
        "name": "GLM 5.3 FlashX",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "zai/glm-5.3-flashx-legal",
        "name": "GLM 5.3 FlashX Legal",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "zai/glm-5v-turbo",
        "name": "GLM 5V Turbo",
        "contextWindow": 200000,
        "maxTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "xai",
    "display_name": "xai",
    "models": [
      {
        "id": "grok-4.3",
        "name": "Grok 4.3",
        "contextWindow": 1000000,
        "maxTokens": 30000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "grok-4.5",
        "name": "Grok 4.5",
        "contextWindow": 500000,
        "maxTokens": 500000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "grok-4.6",
        "name": "Grok 4.6",
        "contextWindow": 500000,
        "maxTokens": 500000,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "grok-4.7",
        "name": "Grok 4.7",
        "contextWindow": 500000,
        "maxTokens": 500000,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "xiaomi",
    "display_name": "xiaomi",
    "models": [
      {
        "id": "mimo-v2.6-flash",
        "name": "MiMo-V2.6-Flash",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mimo-v2.6-pro",
        "name": "MiMo-V2.6-Pro",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mimo-v2.6-pro-ultraspeed",
        "name": "MiMo-V2.6-Pro-UltraSpeed",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "xiaomi-token-plan-ams",
    "display_name": "xiaomi-token-plan-ams",
    "models": [
      {
        "id": "mimo-v2.6-flash",
        "name": "MiMo-V2.6-Flash",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mimo-v2.6-pro",
        "name": "MiMo-V2.6-Pro",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "xiaomi-token-plan-cn",
    "display_name": "xiaomi-token-plan-cn",
    "models": [
      {
        "id": "mimo-v2.6-flash",
        "name": "MiMo-V2.6-Flash",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mimo-v2.6-pro",
        "name": "MiMo-V2.6-Pro",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "xiaomi-token-plan-sgp",
    "display_name": "xiaomi-token-plan-sgp",
    "models": [
      {
        "id": "mimo-v2.6-flash",
        "name": "MiMo-V2.6-Flash",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "mimo-v2.6-pro",
        "name": "MiMo-V2.6-Pro",
        "contextWindow": 1048576,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      }
    ]
  },
  {
    "provider": "zai",
    "display_name": "zai",
    "models": [
      {
        "id": "glm-4.7",
        "name": "GLM-4.7",
        "contextWindow": 204800,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "glm-5-turbo",
        "name": "GLM-5-Turbo",
        "contextWindow": 200000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "glm-5.2",
        "name": "GLM-5.2",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "glm-5.2-highspeed",
        "name": "GLM-5.2 Highspeed",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "glm-5.3",
        "name": "GLM-5.3",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "glm-5.3-flash",
        "name": "GLM-5.3-Flash",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "glm-5.3-highspeed",
        "name": "GLM-5.3 Highspeed",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      }
    ]
  },
  {
    "provider": "zai-coding-cn",
    "display_name": "zai-coding-cn",
    "models": [
      {
        "id": "glm-4.6v",
        "name": "GLM-4.6V",
        "contextWindow": 128000,
        "maxTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "glm-5.3",
        "name": "GLM-5.3",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "glm-5.3-flash",
        "name": "GLM-5.3-Flash",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "glm-5.3-highspeed",
        "name": "GLM-5.3 Highspeed",
        "contextWindow": 1000000,
        "maxTokens": 131072,
        "inputModalities": [
          "text"
        ]
      }
    ]
  }
];
