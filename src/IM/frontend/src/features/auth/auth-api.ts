import { identityRequests, type IdentityRequest, type LoginInput, type RegisterInput } from '@nano/product-contracts/im-identity-http';
import { fetchImHttp } from '@nano/product-contracts/im-http-wire';

export const AUTH_REQUEST_TIMEOUT_MS = 10_000;

function apiBase() {
  return (import.meta.env.VITE_IM_API_BASE_URL ?? "").replace(/\/$/, "");
}

export function withBase(path: string) {
  return `${apiBase()}${path}`;
}

export class AuthApiError extends Error {
  status: number;
  detail: string;
  retryAfter: number;
  constructor(status: number, detail: string, retryAfter = 0) {
    super(`auth request failed: ${status} (${detail})`);
    this.name = "AuthApiError";
    this.status = status;
    this.detail = detail;
    this.retryAfter = retryAfter;
  }
}

/** Bound an authentication network operation so half-open connections cannot stall hydration or session locks.
 *
 * Args:
 *   operation: Async request callback receiving an `AbortSignal` that aborts when the deadline expires.
 *   timeoutMs: Deadline in milliseconds before aborting (defaults to `AUTH_REQUEST_TIMEOUT_MS`).
 *
 * Returns:
 *   Resolved value of `operation`.
 *
 * Raises:
 *   DOMException: `TimeoutError` when `operation` does not settle within `timeoutMs`.
 */
export async function withAuthRequestTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs = AUTH_REQUEST_TIMEOUT_MS
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const reason = new DOMException("Authentication request timed out", "TimeoutError");
      controller.abort(reason);
      reject(reason);
    }, timeoutMs);
  });
  try {
    const pending = operation(controller.signal);
    pending.catch(() => undefined);
    return await Promise.race([pending, timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function sendSession<T>(request: IdentityRequest<T>): Promise<T> {
  return withAuthRequestTimeout(async (signal) => {
    const res = await fetchImHttp(withBase(request.path), {...request.init, signal}, request.path);
    if (!res.ok) {
      const text = await res.text();
      let detail = text || res.statusText;
      try {
        const parsed = JSON.parse(text) as { detail?: string };
        if (typeof parsed.detail === "string" && parsed.detail.length > 0) detail = parsed.detail;
      } catch {
        // ignore json parse failure; raw text is the detail
      }
      throw new AuthApiError(res.status, detail, Number(res.headers.get("Retry-After")) || 0);
    }
    return request.decode(await res.json());
  });
}

export function login(input: LoginInput) {
  return sendSession(identityRequests.login(input));
}

export function register(input: RegisterInput) {
  return sendSession(identityRequests.register(input));
}

export function refreshTokens() {
  return sendSession(identityRequests.refresh());
}

export function logoutApi() {
  return sendSession(identityRequests.logout());
}
