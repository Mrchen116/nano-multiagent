import { z } from 'zod';

/** Canonical failure categories shared across Node/PA, IM, Web, Desktop, and iOS. */
export const AGENT_FAILURE_CATEGORIES = [
  'model_unavailable',
  'auth_failed',
  'rate_limited',
  'cli_auth_required',
  'cli_rate_limited',
  'context_overflow',
  'network_error',
  'execution_failed',
] as const;

export type AgentFailureCategory = (typeof AGENT_FAILURE_CATEGORIES)[number];
export const agentFailureCategorySchema = z.enum(AGENT_FAILURE_CATEGORIES);

export const AGENT_HEALTH_STATES = ['healthy', 'degraded'] as const;
export type AgentHealthState = (typeof AGENT_HEALTH_STATES)[number];
export const agentHealthStateSchema = z.enum(AGENT_HEALTH_STATES);

export const AGENT_RETRY_STATES = ['failed', 'retrying', 'recovered'] as const;
export type AgentRetryState = (typeof AGENT_RETRY_STATES)[number];
export const agentRetryStateSchema = z.enum(AGENT_RETRY_STATES);

/** Structured health summary attached to Agent profiles, contacts, WS events, and activity views. */
export const agentHealthSummarySchema = z.object({
  state: agentHealthStateSchema,
  failure_category: agentFailureCategorySchema.nullish(),
  failed_model: z.string().nullish(),
  consecutive_failures: z.number().int().nonnegative().optional(),
  last_failure_at: z.string().nullish(),
  last_failure_turn_id: z.string().nullish(),
  detail: z.string().nullish(),
});
export type AgentHealthSummary = z.output<typeof agentHealthSummarySchema>;

export const unavailableRecipientSchema = z.object({
  agent_id: z.string().min(1),
  display_name: z.string(),
  status: z.enum(['offline_queued', 'degraded']),
  failure_category: agentFailureCategorySchema.nullish(),
});
export type UnavailableRecipient = z.output<typeof unavailableRecipientSchema>;

export const recipientStatusSchema = z.enum(['online', 'offline_queued', 'degraded']);
export type RecipientStatus = z.output<typeof recipientStatusSchema>;

/** Structured system_notice payload persisted when a global Agent fails to process an inbound message. */
export const agentProcessingFailedNoticeSchema = z.object({
  kind: z.literal('agent_processing_failed'),
  agent_id: z.string().min(1),
  agent_display_name: z.string(),
  source_message_id: z.string().min(1),
  relay_task_id: z.string().min(1).optional(),
  failure_category: agentFailureCategorySchema,
  failed_model: z.string().nullish(),
  turn_id: z.string().nullish(),
  failed_at: z.string(),
  retry_interrupted: z.boolean().optional(),
  retry_state: agentRetryStateSchema.optional(),
  retry_count: z.number().int().nonnegative().optional(),
  detail: z.string().nullish(),
  can_retry: z.boolean().optional(),
  notify_agent_id: z.string().nullish(),
});
export type AgentProcessingFailedNotice = z.output<typeof agentProcessingFailedNoticeSchema>;

const AUTH_STATUS_RE = /(?:^|[^\d])(?:401|403)(?:$|[^\d])/;
const AUTH_TEXT_RE =
  /invalid[_\s-]?api[_\s-]?key|unauthorized|unauthenticated|authentication[_\s-]?error|invalid[_\s-]?credential|not[_\s-]+(?:logged|signed)[_\s-]+in|login[_\s-]+required|please run \/login|oauth token expired|token expired|credentials? expired|auth[_\s-]?failed|permission[_\s-]?denied|access[_\s-]?denied|forbidden|密钥|鉴权|认证失败|未登录|登录已失效/i;
const RATE_STATUS_RE = /(?:^|[^\d])(?:429|402)(?:$|[^\d])/;
const RATE_TEXT_RE =
  /rate[_\s-]?limit|too many requests|usage[_\s-]?limit|5-hour limit|weekly limit|limit reached|resource[_\s-]?exhausted|insufficient[_\s-]?(?:quota|balance|credit)|quota[_\s-]?exceeded|billing|payment required|欠费|余额不足|额度|限流/i;
const CONTEXT_TEXT_RE =
  /context[_\s-]?(?:length|window|overflow)|maximum context|prompt is too long|too many tokens|input is too long|上下文.*(?:超限|过长|溢出)/i;
const UNAVAILABLE_STATUS_RE = /(?:^|[^\d])(?:500|502|503|504|529)(?:$|[^\d])/;
const UNAVAILABLE_TEXT_RE =
  /no available accounts|overloaded|service unavailable|bad gateway|gateway timeout|internal server error|server[_\s-]?error|upstream.*unavailable|上游.*不可用|无可用账号/i;
const NETWORK_TEXT_RE =
  /econnrefused|etimedout|enotfound|econnreset|ehostunreach|fetch failed|socket hang up|timed?\s*out|network error|connection refused|连接超时|网络错误|无法连接/i;

const SECRET_URL_CREDENTIALS_RE = /((?:https?|socks5?):\/\/[^\s/'"`<>:]*:)[^\s/'"`<>]*@/gi;
const SECRET_BEARER_RE = /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/-]+=*/gi;
const SECRET_KEY_RE = /\b(?:sk-[A-Za-z0-9_-]{8,}|api[_-]?key\s*[:=]\s*[^\s,"'}{]+)/gi;
const MAX_FAILURE_DETAIL_LENGTH = 240;

/**
 * Redact password segments inside `http://`, `https://`, or `socks5://` URL userinfo without altering non-credential `@` paths.
 *
 * Args:
 *   text: Raw log line, error message, or diagnostic excerpt.
 * Returns:
 *   String with every HTTP(S)/SOCKS URL password replaced by `[redacted]`.
 */
export function redactUrlCredentials(text: string): string {
  return text.replace(SECRET_URL_CREDENTIALS_RE, '$1[redacted]@');
}

/**
 * Strip credential-like tokens and bound length before persisting or returning owner diagnostic text.
 *
 * Args:
 *   raw: Raw error message string from runtime or provider.
 * Returns:
 *   Sanitized single-line diagnostic excerpt, or undefined when input is empty.
 */
export function sanitizeFailureDetail(raw?: string | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = redactUrlCredentials(raw)
    .replace(SECRET_BEARER_RE, '[redacted-auth]')
    .replace(SECRET_KEY_RE, '[redacted-key]')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return undefined;
  return cleaned.length > MAX_FAILURE_DETAIL_LENGTH
    ? `${cleaned.slice(0, MAX_FAILURE_DETAIL_LENGTH - 1)}…`
    : cleaned;
}

/**
 * Classify a terminal model or runtime failure into a stable product failure category.
 *
 * Args:
 *   input: Optional error code, raw error message, and attempted model name.
 * Returns:
 *   Deterministic failure category with sanitized owner-only diagnostic detail.
 */
export function classifyAgentFailure(input: {
  code?: string | null;
  message?: string | null;
  model?: string | null;
  mainRuntime?: string | null;
}): {
  category: AgentFailureCategory;
  model?: string;
  detail?: string;
} {
  const code = typeof input.code === 'string' ? input.code.trim() : '';
  const message = typeof input.message === 'string' ? input.message.trim() : '';
  const combined = `${code} ${message}`.trim();
  const rawDetail = sanitizeFailureDetail(message || code);
  const model = typeof input.model === 'string' && input.model.trim() ? input.model.trim() : undefined;
  const isExternalCli = typeof input.mainRuntime === 'string' && input.mainRuntime !== '' && input.mainRuntime !== 'dsh';

  let category: AgentFailureCategory = 'execution_failed';
  let detail = rawDetail;
  if (code === 'cli_auth_required') {
    category = 'cli_auth_required';
  } else if (code === 'cli_rate_limited') {
    category = 'cli_rate_limited';
  } else if (code === 'cli_writer_lock') {
    category = 'execution_failed';
    detail = sanitizeFailureDetail(
      rawDetail && rawDetail !== 'cli_writer_lock'
        ? `Codex 会话写锁被旧进程占用，请稍后重试（${rawDetail}）`
        : 'Codex 会话写锁被旧进程占用，请稍后重试',
    );
  } else if (AUTH_TEXT_RE.test(combined) || AUTH_STATUS_RE.test(combined)) {
    category = isExternalCli ? 'cli_auth_required' : 'auth_failed';
  } else if (RATE_TEXT_RE.test(combined) || RATE_STATUS_RE.test(combined)) {
    category = isExternalCli ? 'cli_rate_limited' : 'rate_limited';
  } else if (CONTEXT_TEXT_RE.test(combined)) {
    category = 'context_overflow';
  } else if (UNAVAILABLE_TEXT_RE.test(combined) || UNAVAILABLE_STATUS_RE.test(combined)) {
    category = 'model_unavailable';
  } else if (NETWORK_TEXT_RE.test(combined)) {
    category = 'network_error';
  }

  return {
    category,
    ...(model ? { model } : {}),
    ...(detail ? { detail } : {}),
  };
}

/**
 * Map a failure category to a strictly desensitized localized label safe for FTS, previews, and non-owners.
 *
 * Args:
 *   category: Canonical agent failure category.
 *   locale: Language prefix ('zh' or 'en').
 * Returns:
 *   Short human-readable reason without model names, provider URLs, or raw errors.
 */
export function desensitizedFailureReason(category: AgentFailureCategory, locale: 'zh' | 'en' = 'zh'): string {
  if (locale === 'en') {
    switch (category) {
      case 'model_unavailable':
        return 'model service temporarily unavailable';
      case 'auth_failed':
        return 'model credentials invalid or unauthorized';
      case 'rate_limited':
        return 'model rate-limited or quota exhausted';
      case 'cli_auth_required':
        return 'local CLI sign-in required';
      case 'cli_rate_limited':
        return 'local CLI subscription limit reached';
      case 'context_overflow':
        return 'conversation context exceeded model limit';
      case 'network_error':
        return 'unable to reach model service';
      default:
        return 'processing error';
    }
  }
  switch (category) {
    case 'model_unavailable':
      return '模型服务暂时不可用';
    case 'auth_failed':
      return '模型凭据失效或无权限';
    case 'rate_limited':
      return '模型触发限流或额度不足';
    case 'cli_auth_required':
      return '本机外部 CLI 未登录或登录已失效';
    case 'cli_rate_limited':
      return '本机外部 CLI 触发订阅限流或额度上限';
    case 'context_overflow':
      return '上下文超出模型上限';
    case 'network_error':
      return '无法连接模型服务';
    default:
      return '处理过程中发生异常';
  }
}

export const AGENT_DISPLAY_STATUSES = [
  'deleted',
  'disabled',
  'stopping',
  'offline',
  'degraded',
  'online',
] as const;
export type AgentDisplayStatus = (typeof AGENT_DISPLAY_STATUSES)[number];
export const agentDisplayStatusSchema = z.enum(AGENT_DISPLAY_STATUSES);

export type AgentAvatarDotStatus = 'online' | 'degraded' | 'offline';
export type DeviceConnectivityStatus = 'online' | 'degraded' | 'offline' | 'unknown';

export interface AgentStatusInput {
  node_status: string | null | undefined;
  health?: Pick<AgentHealthSummary, 'state'> | null;
  lifecycle_disabled?: boolean | null;
  lifecycle_stopping?: boolean | null;
  is_deleted?: boolean | null;
  runtime_unavailable?: boolean | null;
}

/**
 * Derive canonical confirmed-disabled and in-progress stopping booleans from a lifecycle snapshot.
 *
 * Args:
 *   state: Lifecycle snapshot or event payload carrying desired/observed/revision fields.
 * Returns:
 *   Mutually exclusive `{ lifecycle_disabled, lifecycle_stopping }` flags.
 */
export function deriveAgentLifecycleFlags(state: {
  desired?: unknown;
  observed?: unknown;
  revision?: unknown;
  applied_revision?: unknown;
} | null | undefined): { lifecycle_disabled: boolean; lifecycle_stopping: boolean } {
  if (!state || state.desired !== 'disabled') {
    return { lifecycle_disabled: false, lifecycle_stopping: false };
  }
  const confirmed =
    state.observed === 'disabled' &&
    typeof state.revision === 'number' &&
    state.applied_revision === state.revision;
  return {
    lifecycle_disabled: confirmed,
    lifecycle_stopping: !confirmed,
  };
}

/**
 * Resolve the canonical 6-state Agent display availability across Web, Desktop, and iOS.
 *
 * Precedence: deleted > disabled > stopping > offline (node offline/degraded/unbound or PA unavailable) > degraded > online.
 *
 * Args:
 *   input: Orthogonal Agent status signals (node connectivity, health, lifecycle, deletion, PA availability).
 * Returns:
 *   Mutually exclusive canonical `AgentDisplayStatus`.
 */
export function resolveAgentDisplayStatus(input: AgentStatusInput): AgentDisplayStatus {
  if (input.is_deleted) return 'deleted';
  if (input.lifecycle_disabled) return 'disabled';
  if (input.lifecycle_stopping) return 'stopping';
  if (!input.node_status || input.node_status !== 'online' || input.runtime_unavailable) return 'offline';
  if (input.health?.state === 'degraded') return 'degraded';
  return 'online';
}

/**
 * Resolve the avatar presence dot from canonical `AgentDisplayStatus`.
 *
 * Disabled, stopping, and deleted Agents never show an avatar dot (especially never a green dot).
 *
 * Args:
 *   status: Canonical Agent display status.
 * Returns:
 *   'online' | 'degraded' | 'offline', or null when no dot should be rendered.
 */
export function resolveAgentAvatarDot(status: AgentDisplayStatus): AgentAvatarDotStatus | null {
  switch (status) {
    case 'online':
      return 'online';
    case 'degraded':
      return 'degraded';
    case 'offline':
      return 'offline';
    case 'disabled':
    case 'stopping':
    case 'deleted':
      return null;
  }
}

/**
 * Resolve host device/node connectivity separately from Agent availability.
 *
 * Args:
 *   nodeStatus: Underlying node status string.
 * Returns:
 *   Canonical device connectivity state for management/device attribution views.
 */
export function resolveDeviceConnectivity(nodeStatus: string | null | undefined): DeviceConnectivityStatus {
  if (nodeStatus === 'online' || nodeStatus === 'degraded' || nodeStatus === 'offline') {
    return nodeStatus;
  }
  return 'unknown';
}

/**
 * Resolve effective 3-state avatar presence for a single Agent from node status and runtime health.
 *
 * @deprecated Prefer `resolveAgentDisplayStatus` + `resolveAgentAvatarDot` in UI consumers so lifecycle and PA availability are never bypassed. Retained only for `pa.agent.management` compatibility.
 *
 * Args:
 *   nodeStatus: Underlying node connection state ('online' | 'offline' | null | undefined).
 *   health: Optional Agent runtime health summary.
 * Returns:
 *   'offline', 'degraded', 'online', or null when nodeStatus is absent.
 */
export function resolveAgentPresenceStatus(
  nodeStatus: string | null | undefined,
  health?: Pick<AgentHealthSummary, 'state'> | null,
): 'online' | 'degraded' | 'offline' | null {
  if (!nodeStatus) return null;
  if (nodeStatus !== 'online') return 'offline';
  if (health?.state === 'degraded') return 'degraded';
  return 'online';
}
