/** Stable product references are independent from each provider's upstream model ID. */
export const REASONING_EFFORT_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export const GEMINI_REASONING_EFFORT_LEVELS = ['minimal', 'low', 'medium', 'high'] as const;
export type ReasoningEffortLevel = (typeof REASONING_EFFORT_LEVELS)[number];
export type ReasoningEffortsMap = Partial<Record<ReasoningEffortLevel, string | null>>;

export interface ModelDefinition {
  name: string;
  id?: string;
  display_name?: string;
  context_window?: number;
  max_tokens?: number;
  input?: ('text' | 'image')[];
  extra_request_body?: Record<string, unknown>;
  reasoning?: { default?: string; levels?: string[] } | string;
  reasoning_efforts?: ReasoningEffortsMap;
  /** The verifier's result is valid only with the adapter that produced it. */
  observed_reasoning?: { version: string; default?: string; levels: string[] };
}
export type ModelProtocol = 'openai-completions' | 'anthropic-messages' | 'openai-responses' | 'google-generative-ai';
export interface ModelProvider {
  name: string;
  display_name?: string;
  native?: boolean;
  protocol?: ModelProtocol;
  base_url?: string;
  api_key?: string;
  credential_stored?: boolean;
  models: ModelDefinition[];
}
export interface ModelConfiguration {
  revision?: string;
  default_model: string;
  tool_approval_model?: string;
  providers: ModelProvider[];
}

export type ModelSetupErrorCode =
  | 'invalid'
  | 'conflict'
  | 'in_use'
  | 'reasoning_effort_in_use'
  | 'busy'
  | 'verifier_unavailable'
  | 'verifier_prepare_timeout'
  | 'verification_timeout'
  | 'anthropic_base_url_v1'
  | 'access_denied'
  | 'auth_failed'
  | 'endpoint_not_found'
  | 'model_not_found'
  | 'quota_or_rate_limited'
  | 'invalid_request'
  | 'upstream_server_error'
  | 'network_unreachable'
  | 'empty_response'
  | 'discovery_unsupported'
  | 'connection_failed';

/** Only errors constructed by the product layer may be shown across the setup relay. */
export class ModelSetupError extends Error {
  readonly http_status?: number;
  readonly failed_model?: string;
  constructor(
    readonly code: ModelSetupErrorCode,
    message: string,
    readonly dependencies?: {agent_id: string; display_name: string}[],
    meta?: { http_status?: number; failed_model?: string },
  ) {
    super(message);
    this.http_status = meta?.http_status;
    this.failed_model = meta?.failed_model;
  }
}
