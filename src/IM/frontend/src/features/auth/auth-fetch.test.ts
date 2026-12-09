import { testAuthUser } from "../../test/auth-user";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { authFetch, authFetchJson } from "./auth-fetch";
import { i18n } from "../../i18n";
import { useAuthStore } from "./auth-store";

const SAMPLE_USER = testAuthUser("user-1", "alex", "Alex");

function makeResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function accessToken(expiresInSeconds: number): string {
  const header = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + expiresInSeconds }));
  return `${header}.${payload}.signature`;
}

describe("authFetch", () => {
  beforeEach(() => {
    localStorage.clear();
    useAuthStore.getState().clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("injects Authorization header from the auth store", async () => {
    useAuthStore.getState().setSession({
      access_token: "tok-1",
      user: SAMPLE_USER
    });

    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(makeResponse(200, { ok: true }));

    await authFetch("/im/v1/agents");

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get("Authorization")).toBe("Bearer tok-1");
  });

  it("dispatches foreground conversation and thread history while shell requests fill the background budget", async () => {
    useAuthStore.getState().setSession({access_token: "test", user: SAMPLE_USER});
    const finish: Array<() => void> = [];
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      new Promise<Response>(resolve => finish.push(() => resolve(makeResponse(200, {})))));
    const pending = ["/im/v1/contacts", "/im/v1/conversations", "/im/v1/conversations/c/commands"].map(path => authFetch(path));
    const receipt = authFetch("/im/v1/conversations/c/read", {method: "POST", body: "{}"});
    const cancelled = new AbortController();
    const reconcile = authFetch("/im/v1/conversations/c/read-history/reconcile", {method: "POST", body: "{}", signal: cancelled.signal});
    const detail = authFetch("/im/v1/conversations/c", {priority: "high"});
    const main = authFetch("/im/v1/conversations/c/messages?limit=30", {priority: "high"});
    const thread = authFetch("/im/v1/conversations/c/threads/m?limit=15", {priority: "high"});
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
      "/im/v1/contacts", "/im/v1/conversations", "/im/v1/conversations/c/commands",
      "/im/v1/conversations/c", "/im/v1/conversations/c/messages?limit=30", "/im/v1/conversations/c/threads/m?limit=15"
    ]);
    cancelled.abort();
    await expect(reconcile).rejects.toHaveProperty("name", "AbortError");
    finish.splice(0).forEach(done => done());
    await Promise.all([...pending, detail, main, thread]);
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe("/im/v1/conversations/c/read");
    finish[0]();
    await receipt;
  });

  it("on 401 calls /im/v1/auth/refresh once and retries the original request with the new token", async () => {
    useAuthStore.getState().setSession({
      access_token: "expired",
      user: SAMPLE_USER
    });

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(makeResponse(401, { detail: "expired" }))
      .mockResolvedValueOnce(
        makeResponse(200, {
          access_token: "fresh",
          user: SAMPLE_USER
        })
      )
      .mockResolvedValueOnce(makeResponse(200, { ok: true }));

    const res = await authFetch("/im/v1/agents");
    expect(res.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    const refreshCall = fetchMock.mock.calls[1];
    expect(String(refreshCall[0])).toContain("/im/v1/auth/refresh");
    expect((refreshCall[1] as RequestInit).method).toBe("POST");

    const retryHeaders = new Headers((fetchMock.mock.calls[2][1] as RequestInit).headers);
    expect(retryHeaders.get("Authorization")).toBe("Bearer fresh");
    expect(useAuthStore.getState().accessToken).toBe("fresh");
    expect(refreshCall[1]).toMatchObject({ credentials: "include", body: "{}" });
  });

  it("force-refreshes a locally fresh access token after the server rejects it", async () => {
    const rejected = accessToken(300);
    const fresh = accessToken(600);
    useAuthStore.getState().setSession({
      access_token: rejected,
      user: SAMPLE_USER
    });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(makeResponse(401, { detail: "revoked" }))
      .mockResolvedValueOnce(
        makeResponse(200, {
          access_token: fresh,
          user: SAMPLE_USER
        })
      )
      .mockResolvedValueOnce(makeResponse(200, { ok: true }));

    const res = await authFetch("/im/v1/agents");

    expect(res.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const retryHeaders = new Headers((fetchMock.mock.calls[2]![1] as RequestInit).headers);
    expect(retryHeaders.get("Authorization")).toBe(`Bearer ${fresh}`);
    expect(retryHeaders.get("Authorization")).not.toBe(`Bearer ${rejected}`);
  });

  it("clears the session if refresh fails", async () => {
    useAuthStore.getState().setSession({
      access_token: "expired",
      user: SAMPLE_USER
    });

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(makeResponse(401, { detail: "expired" }))
      .mockResolvedValueOnce(makeResponse(401, { detail: "refresh failed" }));

    const res = await authFetch("/im/v1/agents");
    expect(res.status).toBe(401);
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().accessToken).toBeNull();
  });

  it("does not attempt refresh when there is no active session", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(makeResponse(401, { detail: "unauth" }));

    const res = await authFetch("/im/v1/agents");
    expect(res.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("shows a short localized error for a proxy page and never retries a mutation", async () => {
    await i18n.changeLanguage("zh");
    try {
      const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(
        '<!DOCTYPE html><html>Cloudflare diagnostics</html>', { status: 502, headers: { "Content-Type": "text/html" } },
      ));
      const error = await authFetchJson("/im/v1/personal-agent/policy", { method: "PATCH", body: "{}" }).catch(error => error);
      if (!(error instanceof Error)) throw new Error("Expected a failed HTTP response");
      expect(error.message).toContain("502");
      expect(error.message).toMatch(/服务器|服务/);
      expect(error.message).not.toMatch(/html|Cloudflare/i);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      await i18n.changeLanguage("en");
    }
  });

  it("attaches structured HTTP status and error code on authFetchJson failures", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      makeResponse(504, { code: "node_capabilities_timeout", message: "Reading capabilities timed out." }),
    );
    const err = await authFetchJson("/im/v1/personal-agent", { method: "POST", body: "{}" }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as { status?: number; code?: string }).status).toBe(504);
    expect((err as { status?: number; code?: string }).code).toBe("node_capabilities_timeout");
  });

  it("awaits the initial single-flight refresh during offline_cached reload before sending, while short-circuiting when offlineRecovering", async () => {
    const fresh = accessToken(300);
    useAuthStore.setState({
      user: SAMPLE_USER,
      accessToken: null,
      hydrated: true,
      sessionMode: "offline_cached",
      offlineRecovering: false,
      offlineRetryAt: null,
    });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(makeResponse(200, { access_token: fresh, user: SAMPLE_USER }))
      .mockResolvedValueOnce(makeResponse(200, { items: [] }));

    const res = await authFetch("/im/v1/company/members");
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/im/v1/auth/refresh");
    expect(new Headers((fetchMock.mock.calls[1]?.[1] as RequestInit).headers).get("Authorization")).toBe(`Bearer ${fresh}`);
  });

  it("returns a retryable 503 instead of leaking 401 when refresh fails transiently on network error", async () => {
    useAuthStore.getState().setSession({
      access_token: "expired",
      user: SAMPLE_USER,
    });
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(makeResponse(401, { detail: "expired" }))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));

    const res = await authFetch("/im/v1/conversations/c1");
    expect(res.status).toBe(503);
    expect(useAuthStore.getState().user?.id).toBe(SAMPLE_USER.id);
    expect(useAuthStore.getState().accessToken).toBe("expired");
  });

  it("aborts immediately when the caller signal fires during offline_cached single-flight refresh", async () => {
    useAuthStore.setState({
      user: SAMPLE_USER,
      accessToken: null,
      hydrated: true,
      sessionMode: "offline_cached",
      offlineRecovering: false,
      offlineRetryAt: null,
    });
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(() => new Promise<Response>(() => {}));
    const controller = new AbortController();
    const pending = authFetch("/im/v1/conversations/c1/messages", { method: "POST", signal: controller.signal });
    controller.abort(new DOMException("Timed out", "TimeoutError"));
    await expect(pending).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("aborts immediately when the caller signal fires during a 401 refresh retry", async () => {
    useAuthStore.getState().setSession({
      access_token: "expired",
      user: SAMPLE_USER,
    });
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(makeResponse(401, { detail: "expired" }))
      .mockImplementationOnce(() => new Promise<Response>(() => {}));
    const controller = new AbortController();
    const pending = authFetch("/im/v1/agents", { signal: controller.signal });
    await Promise.resolve();
    await Promise.resolve();
    controller.abort(new DOMException("Timed out", "TimeoutError"));
    await expect(pending).rejects.toMatchObject({ name: "TimeoutError" });
  });
});
