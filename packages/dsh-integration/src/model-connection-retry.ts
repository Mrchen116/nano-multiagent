import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { LlmFailure } from '@deepseek-ai/dsh-llm';
import { RetryId } from '@deepseek-ai/dsh-llm-retry';

const defaultInitialDelayMs = 5000;
const defaultMaxDelayMs = 60000;
const defaultMaxRetries = 8;
const defaultMaxDurationMs = 5 * 60_000;
const policyKey = 'nano:model-connection';

/** Bounded retry budget for live model connection recovery within a single DSH step. */
export interface ModelConnectionRetryOptions {
  initialDelayMs?: number;
  maxDelayMs?: number;
  maxRetries?: number;
  maxDurationMs?: number;
  now?: () => number;
}

function positiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function upstreamConnectionFailed(failure: LlmFailure): boolean {
  // The adapter preserves the bridge's typed 502 in different envelopes across wire APIs.
  if (failure.code !== 'SERVER') return false;
  const body = /^(?:502:? |[^\n]+ API error \(502\): )(\{.*\})$/s.exec(failure.message)?.[1];
  if (!body) return false;
  try {
    const value = JSON.parse(body);
    const report = (value?.error ?? value) as { type?: unknown; message?: unknown } | undefined;
    return report?.type === 'upstream_connection_error' &&
      typeof report.message === 'string' && /^Connect(?:Error|Timeout):/.test(report.message);
  } catch {
    return false;
  }
}

/** Recognize the locked adapter's local idle watchdog, excluding provider-reported timeouts. */
export function isModelStreamIdleTimeout(failure: { code: string; message: string; status?: number } | undefined): boolean {
  return failure?.code === 'TIMEOUT' && failure.status === undefined &&
    /^pi-ai stream idle timeout after \d+ms$/.test(failure.message);
}

/** Keep network recovery waits within the live DSH step, with a bounded retry budget. */
export function attachModelConnectionRetry(agent: Agent, takeConnectionFailure: (signal: AbortSignal) => boolean,
  canSwitchAfterFailure: (turn: number, signal: AbortSignal) => Promise<boolean> = async () => false,
  options: ModelConnectionRetryOptions = {}): void {
  const initialDelayMs = options.initialDelayMs ?? positiveIntEnv('NANO_MODEL_CONNECTION_INITIAL_DELAY_MS', defaultInitialDelayMs);
  const maxDelayMs = options.maxDelayMs ?? positiveIntEnv('NANO_MODEL_CONNECTION_MAX_DELAY_MS', defaultMaxDelayMs);
  const maxRetries = options.maxRetries ?? positiveIntEnv('NANO_MODEL_CONNECTION_MAX_RETRIES', defaultMaxRetries);
  const maxDurationMs = options.maxDurationMs ?? positiveIntEnv('NANO_MODEL_CONNECTION_MAX_DURATION_MS', defaultMaxDurationMs);
  const now = options.now ?? (() => Date.now());
  let state: { signal: AbortSignal; step: number; retryId: RetryId; retry: number; delayMs: number; startedAt: number } | undefined;
  agent.ctx.on('agent/request-finish', async ({ turn, step, config: { provider }, signal, reason }, next) => {
    if (reason.kind !== 'error') return next();
    const { failure } = reason;
    const connectionFailed = takeConnectionFailure(signal);
    // Sleep can leave a request silent until its watchdog expires without a socket error.
    const timedOut = isModelStreamIdleTimeout(failure);
    if (!connectionFailed && !timedOut && !upstreamConnectionFailed(failure)) return next();
    if (!connectionFailed && timedOut && await canSwitchAfterFailure(turn, signal)) return next();
    signal.throwIfAborted();
    if (state?.signal !== signal || state.step !== step) {
      state = { signal, step, retryId: RetryId(randomUUID()), retry: 0, delayMs: initialDelayMs, startedAt: now() };
    }
    const elapsedMs = now() - state.startedAt;
    if (state.retry >= maxRetries || elapsedMs + state.delayMs > maxDurationMs) {
      // Exhausting the connection recovery budget terminates the turn with the real failure
      // instead of leaving it permanently running when model fallback is unavailable.
      return;
    }
    const { retryId, delayMs } = state;
    const retry = ++state.retry;
    agent.session.append('llm/retry', { retryId, turn, step, provider, mode: 'always', policyKey, retry, delayMs, failure });
    await delay(delayMs, undefined, { signal });
    agent.session.append('llm/retry-started', { retryId, turn, step, retry });
    state.delayMs = Math.min(delayMs * 2, maxDelayMs);
    return { kind: 'retry' };
  }, { prepend: true });
}
