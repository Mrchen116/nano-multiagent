import { isCustomAcpWorkerRuntime, type ExternalCliMainRuntime } from '@nano/product-contracts';

export type CliFailureSignalCategory = 'cli_auth_required' | 'cli_rate_limited' | null;

export interface CliErrorClassification {
  category: CliFailureSignalCategory;
  /** Whether callers should re-run zero-token auth probe to confirm logout before reporting `cli_auth_required`. */
  confirmAuthWithProbe: boolean;
  /** Optional non-degrading diagnostic code for specialized runtime recovery/observability. */
  diagnosticCode?: 'cli_writer_lock';
}

const CODEX_AUTH_RE =
  /unauthorized|not logged in|login required|token expired|auth_failed|authentication failed|\b401\b/i;
const CODEX_RATE_RE =
  /rate_limit|rate limit|usage_limit|usage limit|quota_exceeded|quota exceeded|too many requests|limit reached|\b429\b/i;
const CODEX_ACTIVE_WRITER_RE = /already has an active writer/i;

const CLAUDE_VERIFICATION_RE =
  /account can'?t receive replies|verification portal|portal\.anthropic\.com\/verify|verify your account/i;
const CLAUDE_AUTH_RE =
  /not logged in|authentication_error|oauth token expired|please run \/login|invalid api key|auth(?:entication)? failed|\b401\b/i;
const CLAUDE_RATE_RE =
  /rate_limit_error|rate limit|usage limit|5-hour limit|weekly limit|overloaded_error|too many requests|\b429\b/i;

const AGY_AUTH_RE =
  /unauthenticated|not signed in|not logged in|login required|credentials expired|no browser is available here|run agy login|-32000|\b401\b/i;
const AGY_RATE_RE =
  /resource_exhausted|quota|rate limit|too many requests|\b429\b/i;

const CUSTOM_ACP_AUTH_RE =
  /unauthenticated|unauthorized|not signed in|not logged in|login required|credentials expired|invalid\s+api\s*key|missing\s+api\s*key|auth(?:entication|orization)?\s*(?:required|failed|expired)|-32000|\b401\b/i;

/**
 * Classify a raw external CLI or custom ACP runtime failure string/code into
 * `cli_auth_required`, `cli_rate_limited`, or `null`.
 *
 * Args:
 *   runtime: External CLI or custom ACP runtime (`codex`, `claude`, `antigravity`, or `acp:<slug>`).
 *   detail: Error message, JSON-RPC error text, or stderr snippet.
 *   rpcCode: Optional numeric JSON-RPC / HTTP status code.
 * Returns:
 *   Structured classification and whether a zero-token auth probe recheck is advised.
 */
export function classifyCliError(
  runtime: ExternalCliMainRuntime,
  detail: string,
  rpcCode?: number,
): CliErrorClassification {
  const text = `${rpcCode !== undefined ? `${rpcCode} ` : ''}${detail ?? ''}`;
  if (runtime === 'codex') {
    if (rpcCode === 401 || CODEX_AUTH_RE.test(text)) {
      return { category: 'cli_auth_required', confirmAuthWithProbe: true };
    }
    if (rpcCode === 429 || CODEX_RATE_RE.test(text)) {
      return { category: 'cli_rate_limited', confirmAuthWithProbe: false };
    }
    if (CODEX_ACTIVE_WRITER_RE.test(text)) {
      return { category: null, confirmAuthWithProbe: false, diagnosticCode: 'cli_writer_lock' };
    }
    return { category: null, confirmAuthWithProbe: false };
  }
  if (runtime === 'claude') {
    // Verification Portal blocks replies even while local OAuth cache still reports loggedIn=true.
    if (CLAUDE_VERIFICATION_RE.test(text)) {
      return { category: 'cli_auth_required', confirmAuthWithProbe: false };
    }
    if (rpcCode === 401 || CLAUDE_AUTH_RE.test(text)) {
      return { category: 'cli_auth_required', confirmAuthWithProbe: true };
    }
    if (rpcCode === 429 || CLAUDE_RATE_RE.test(text)) {
      return { category: 'cli_rate_limited', confirmAuthWithProbe: false };
    }
    return { category: null, confirmAuthWithProbe: false };
  }
  if (isCustomAcpWorkerRuntime(runtime)) {
    if (rpcCode === 401 || rpcCode === -32000 || CUSTOM_ACP_AUTH_RE.test(text)) {
      return { category: 'cli_auth_required', confirmAuthWithProbe: false };
    }
    if (rpcCode === 429 || AGY_RATE_RE.test(text) || CODEX_RATE_RE.test(text)) {
      return { category: 'cli_rate_limited', confirmAuthWithProbe: false };
    }
    return { category: null, confirmAuthWithProbe: false };
  }
  // antigravity
  if (rpcCode === 401 || rpcCode === -32000 || AGY_AUTH_RE.test(text)) {
    return { category: 'cli_auth_required', confirmAuthWithProbe: true };
  }
  if (rpcCode === 429 || AGY_RATE_RE.test(text)) {
    return { category: 'cli_rate_limited', confirmAuthWithProbe: false };
  }
  return { category: null, confirmAuthWithProbe: false };
}

/**
 * Detect whether a CLI resume failure indicates that the underlying CLI session
 * no longer exists on disk and should trigger `SessionRehydration`.
 *
 * Args:
 *   detail: Raw error message from resume handshake.
 * Returns:
 *   True when the underlying CLI session appears missing, corrupted, or expired.
 */
export function isCliSessionLostError(detail: string): boolean {
  return /(?:session|thread)\b(?!\/)[^\n]*\b(?:not found|expired|missing)\b|no conversation found|unknown session|unknown thread|invalid session|corrupt.*session|does not support session\/resume/i.test(
    detail,
  );
}

/**
 * Detect whether a Codex resume failure indicates an active writer lock held by
 * a still-exiting or orphaned `codex app-server` process for the same thread.
 *
 * Args:
 *   detail: Raw error message from Codex `thread/resume` handshake.
 * Returns:
 *   True when the error matches Codex's active writer lock rejection.
 */
export function isCodexActiveWriterError(detail: string): boolean {
  return CODEX_ACTIVE_WRITER_RE.test(detail);
}
