import { backgroundRead } from "./background-read";
import { matchImHttpRoute, type ImHttpRouteTemplate } from "@nano/product-contracts/im-http-routes";
import { fetchImHttp } from "@nano/product-contracts/im-http-wire";
import { accountEnabled, useAuthStore } from "./auth-store";
import { withBase } from "./auth-api";
import { forceRefreshSession } from "./auth-session";
import { readHttpError } from "./http-error";
import {takePageRead} from './page-bootstrap';

function abortError(reason?: unknown): Error {
  if (reason instanceof Error || (typeof DOMException !== "undefined" && reason instanceof DOMException)) {
    return reason as Error;
  }
  return new DOMException(typeof reason === "string" && reason ? reason : "The operation was aborted.", "AbortError");
}

function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError(signal.reason));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(abortError(signal.reason));
    };
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      value => { cleanup(); resolve(value); },
      error => { cleanup(); reject(error); },
    );
  });
}

function buildHeaders(init: RequestInit | undefined, token: string | null): Headers {
  const headers = new Headers(init?.headers ?? {});
  if (!headers.has("Content-Type") && init?.body && !(init.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return headers;
}

// All producers of these chat reads share one budget, including shell polling
// and Desktop reconciliation. Interactive writes and history pages bypass it.
const chatBackgroundGets = new Set<ImHttpRouteTemplate>([
  "/im/v1/agents", "/im/v1/agents/:agent_id/lifecycle", "/im/v1/nodes", "/im/v1/contacts",
  "/im/v1/sync", "/im/v1/personal-agent", "/im/v1/conversations",
  "/im/v1/conversations/:conversation_id", "/im/v1/conversations/:conversation_id/commands"
]);
function isChatBackgroundRequest(path: string, method: string) {
  const route = matchImHttpRoute(method, path);
  if (method === "GET") return route !== undefined && chatBackgroundGets.has(route);
  return method === "POST" && (route === "/im/v1/conversations/:conversation_id/read" ||
    route === "/im/v1/conversations/:conversation_id/read-history/reconcile");
}

const OFFLINE_LOCAL_DESKTOP_PATHS = new Set([
  "/desktop/v1/local-node/inspect",
  "/desktop/v1/workspace/open",
  "/desktop/v1/workspace/file-meta",
  "/desktop/v1/workspace/file-read",
]);

function isOfflineLocalDesktopRequest(apiPath: string): boolean {
  const pathname = apiPath.split("?", 1)[0] ?? "";
  return OFFLINE_LOCAL_DESKTOP_PATHS.has(pathname);
}

/**
 * authFetch — global wrapper that adds Bearer access token and transparently
 * recovers from expired access tokens via the refresh endpoint exactly once.
 *
 * On a 401 it attempts one refresh; if refresh succeeds the original request is
 * replayed with the new access token. If refresh fails transiently while the
 * same account remains signed in, a synthetic 503 is returned so callers treat
 * it as retryable instead of revoked access. If refresh confirms sign-out or
 * the account changes, the original 401 response is surfaced to the caller.
 */
export async function authFetch(path: string, init?: RequestInit): Promise<Response> {
  const url = path.startsWith("http") ? path : withBase(path);
  const base = withBase("");
  const apiPath = base && url.startsWith(base + "/") ? url.slice(base.length) : path;
  const send = (token: string | null) => {
    const request = { ...init, headers: buildHeaders(init, token) };
    if (apiPath.startsWith("/desktop/")) return fetch(url, request);
    const resource = new URL(apiPath, "http://im.invalid");
    if (request.priority !== "high" && isChatBackgroundRequest(resource.pathname, (request.method ?? "GET").toUpperCase())) {
      return backgroundRead(request.signal, () => {
        if (initialUserId !== useAuthStore.getState().user?.id) throw new DOMException("Account changed", "AbortError");
        return fetchImHttp(url, request, apiPath);
      });
    }
    return fetchImHttp(url, request, apiPath);
  };
  const initialSession = useAuthStore.getState();
  const initialToken = initialSession.accessToken;
  const initialUserId = initialSession.user?.id;
  if (initialSession.sessionMode === "offline_cached" && !initialToken) {
    if (accountEnabled(initialSession.user) && isOfflineLocalDesktopRequest(apiPath)) {
      return send(null);
    }
    const syntheticOffline = () =>
      new Response(JSON.stringify({ detail: "Offline session awaiting reconnection" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      });
    // When already in the offline backoff loop, short-circuit immediately without network calls.
    if (initialSession.offlineRecovering) {
      return syntheticOffline();
    }
    // During the initial single-flight refresh on a normal reload, wait for that shared refresh
    // so secondary pages do not flash 503 errors before the fresh access token arrives.
    const readiness = await raceWithSignal(forceRefreshSession(), init?.signal);
    if (readiness.status !== "ready" || readiness.userId !== initialUserId) {
      return syntheticOffline();
    }
    return send(readiness.accessToken);
  }
  if ((!init?.method || init.method === 'GET') && !init?.signal?.aborted) {
    const saved = takePageRead(path,initialToken);
    if (saved) return saved;
  }
  const first = await send(initialToken);
  if (first.status !== 401) return first;
  const readiness = await raceWithSignal(forceRefreshSession(), init?.signal);
  if (
    readiness.status === "retry" &&
    initialUserId &&
    useAuthStore.getState().user?.id === initialUserId
  ) {
    // Refresh failed due to a transient network/server error while the same user is still signed in.
    // Surface a retryable 503 instead of the stale 401 so callers never misread it as revoked access.
    return new Response(JSON.stringify({ detail: "Session refresh temporarily unavailable" }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (readiness.status !== "ready" || readiness.userId !== initialUserId) return first;
  return send(readiness.accessToken);
}

export async function authFetchJson(
  path: string,
  init?: RequestInit,
  operationLabel?: string
): Promise<unknown> {
  const res = await authFetch(path, init);
  if (!res.ok) {
    const { detail, code } = await readHttpError(res);
    const meta = { status: res.status, ...(code ? { code } : {}) };
    if (operationLabel) {
      throw Object.assign(new Error(`${operationLabel} failed: ${res.status} ${detail}`), meta);
    }
    throw Object.assign(new Error(`${init?.method ?? "GET"} ${path} failed: ${res.status} (${detail})`), meta);
  }
  return res.json() as Promise<unknown>;
}

/** Execute a domain operation through the browser's authenticated session and decode its actual reply. */
export async function sendImJson<T>(request: {path: string; init: RequestInit; decode(value: unknown): T}, signal?: AbortSignal, operationLabel?: string): Promise<T> {
  return request.decode(await authFetchJson(request.path, signal ? {...request.init, signal} : request.init, operationLabel));
}
