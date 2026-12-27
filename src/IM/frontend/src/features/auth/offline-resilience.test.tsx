import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { desktopScopedKey, setDesktopBootContextForTest } from "../../desktop/desktop-context";
import { testAuthUser } from "../../test/auth-user";
import { loadChatListCache, saveConversationsCache } from "../chat/chat-list-cache";
import type { Conversation } from "../chat/chat-types";
import { PublicHomePage } from "../home/public-home-page";
import { authFetch } from "./auth-fetch";
import { restoreSession, retryOfflineSessionNow, stopOfflineRecovery } from "./auth-session";
import { AUTH_STORAGE_KEY, useAuthStore } from "./auth-store";
import { CACHED_PROFILE_STORAGE_KEY, readBootCachedProfile, saveCachedProfile } from "./cached-profile";
import { LoginPage } from "./login-page";
import { MembershipPage } from "./membership-page";
import { RequireAuth } from "./require-auth";
import { resetAuthConfigCache } from "./use-auth-config";

const ALICE = testAuthUser("user-alice", "alice", "Alice");
const SUSPENDED_ALICE = {
  ...ALICE,
  membership_status: "suspended" as const,
  account_status: "suspended" as const,
  };

function makeConv(id: string, title: string): Conversation {
  return {
    id,
    title,
    type: "direct",
    direct_kind: "human",
    owner_id: "user-alice",
    creator_id: "user-alice",
    participants: [],
    participant_ids: ["user-alice"],
    created_at: "2026-12-01T00:00:00Z",
    last_message_at: "2026-12-02T00:00:00Z",
    last_message_preview: null,
    unread_count: 0,
    is_pinned: false,
    is_muted: false,
    can_write: true,
  };
}

describe("offline resilience, zero-token profile cache, and AuthRecoveryScreen", () => {
  beforeEach(() => {
    stopOfflineRecovery();
    setDesktopBootContextForTest(undefined);
    localStorage.clear();
    resetAuthConfigCache();
    useAuthStore.getState().clear();
  });

  afterEach(() => {
    stopOfflineRecovery();
    setDesktopBootContextForTest(undefined);
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetAuthConfigCache();
    localStorage.clear();
  });

  it("persists only schema-projected zero-token profile fields and refuses disabled accounts", () => {
    const poisoned = {
      ...ALICE,
      access_token: "secret-at",
      refresh_token: "secret-rt",
    };
    saveCachedProfile(poisoned);
    const raw = localStorage.getItem(desktopScopedKey(CACHED_PROFILE_STORAGE_KEY));
    expect(raw).not.toBeNull();
    expect(raw).not.toContain("secret-at");
    expect(raw).not.toContain("secret-rt");
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();

    saveCachedProfile(SUSPENDED_ALICE);
    expect(localStorage.getItem(desktopScopedKey(CACHED_PROFILE_STORAGE_KEY))).toBeNull();
  });

  it("purges both cached profile and origin chat_snapshots when Desktop boot reports hasStoredSession: false", async () => {
    setDesktopBootContextForTest({
      imOrigin: "https://im-a.example.test",
      contextEpoch: 1,
      platform: "darwin-arm64",
      hasStoredSession: true,
      cachedUser: ALICE,
    });
    saveCachedProfile(ALICE);
    await saveConversationsCache(ALICE.id, [makeConv("c-1", "Alpha")]);
    expect((await loadChatListCache(ALICE.id)).conversations).toHaveLength(1);

    // Background daemon revoked session -> next boot has hasStoredSession: false.
    setDesktopBootContextForTest({
      imOrigin: "https://im-a.example.test",
      contextEpoch: 2,
      platform: "darwin-arm64",
      hasStoredSession: false,
      cachedUser: null,
    });
    expect(readBootCachedProfile()).toBeNull();
    expect(localStorage.getItem(desktopScopedKey(CACHED_PROFILE_STORAGE_KEY))).toBeNull();
    await waitFor(async () => {
      expect((await loadChatListCache(ALICE.id)).conversations).toBeNull();
    });
  });

  it("falls back to localStorage cached profile on legacy Desktop hosts without hasStoredSession", () => {
    setDesktopBootContextForTest({
      imOrigin: "https://im-legacy.example.test",
      contextEpoch: 1,
      platform: "darwin-arm64",
    });
    saveCachedProfile(ALICE);
    expect(readBootCachedProfile()?.id).toBe(ALICE.id);
  });

  it("preserves persistence on Desktop server switch clear({ preservePersistence: true }) and purges on default clear()", async () => {
    setDesktopBootContextForTest({
      imOrigin: "https://im-s1.example.test",
      contextEpoch: 1,
      platform: "darwin-arm64",
    });
    useAuthStore.getState().setSession({ access_token: "at-1", user: ALICE }, true);
    await saveConversationsCache(ALICE.id, [makeConv("c-s1", "Server 1 Chat")]);

    // Switching server preserves S1 cache.
    useAuthStore.getState().clear({ preservePersistence: true });
    expect(localStorage.getItem(desktopScopedKey(CACHED_PROFILE_STORAGE_KEY))).not.toBeNull();
    expect((await loadChatListCache(ALICE.id)).conversations).toHaveLength(1);

    // Default clear even when user is already null (e.g. unhydrated /login tab) purges both.
    useAuthStore.getState().clear();
    expect(localStorage.getItem(desktopScopedKey(CACHED_PROFILE_STORAGE_KEY))).toBeNull();
    await waitFor(async () => {
      expect((await loadChatListCache(ALICE.id)).conversations).toBeNull();
    });
  });

  it("returns synthetic 503 JSON from authFetch while offline_cached without touching global fetch", async () => {
    useAuthStore.setState({
      user: ALICE,
      accessToken: null,
      hydrated: true,
      sessionMode: "offline_cached",
      offlineRecovering: true,
      offlineRetryAt: Date.now() + 2_000,
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const res = await authFetch("/im/v1/conversations");
    expect(res.status).toBe(503);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await res.json()).toEqual({ detail: "Offline session awaiting reconnection" });
  });

  it("enters offline_cached immediately on offline reload, backs off, retries on online/visibility, and tears down cleanly", async () => {
    vi.useFakeTimers();
    saveCachedProfile(ALICE);
    useAuthStore.setState({ hydrated: false, sessionMode: "unknown", user: null, accessToken: null });

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new TypeError("offline-1"))
      .mockRejectedValueOnce(new TypeError("offline-2"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: "fresh-at", user: ALICE }), { status: 200 }));

    await restoreSession();
    expect(useAuthStore.getState().hydrated).toBe(true);
    expect(useAuthStore.getState().sessionMode).toBe("offline_cached");
    expect(useAuthStore.getState().user?.id).toBe(ALICE.id);
    expect(useAuthStore.getState().accessToken).toBeNull();

    // First background refresh fails -> enters offlineRecovering with 2s backoff.
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().offlineRecovering).toBe(true);
    expect(useAuthStore.getState().offlineRetryAt).not.toBeNull();

    // 2s backoff triggers second refresh -> fails -> schedules 4s backoff.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Online event cuts the 4s wait immediately and upgrades seamlessly to online.
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(useAuthStore.getState().sessionMode).toBe("online");
    expect(useAuthStore.getState().accessToken).toBe("fresh-at");
    expect(useAuthStore.getState().offlineRecovering).toBe(false);

    // After upgrading to online, timers and online listeners are torn down.
    await vi.advanceTimersByTimeAsync(60_000);
    window.dispatchEvent(new Event("online"));
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("clears cached profile and chat snapshots immediately when offline recovery gets 401", async () => {
    saveCachedProfile(ALICE);
    await saveConversationsCache(ALICE.id, [makeConv("c-1", "Secret")]);
    useAuthStore.setState({ hydrated: false, sessionMode: "unknown", user: null, accessToken: null });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: "revoked" }), { status: 401 }),
    );

    await restoreSession();
    await waitFor(() => {
      expect(useAuthStore.getState().sessionMode).toBe("signed_out");
    });
    expect(useAuthStore.getState().user).toBeNull();
    expect(localStorage.getItem(desktopScopedKey(CACHED_PROFILE_STORAGE_KEY))).toBeNull();
    expect((await loadChatListCache(ALICE.id)).conversations).toBeNull();
  });

  it("preserves cached profile and chat snapshots when offline recovery gets an intermediary 403 and recovers on retry", async () => {
    saveCachedProfile(ALICE);
    await saveConversationsCache(ALICE.id, [makeConv("c-1", "Keep Me")]);
    useAuthStore.setState({ hydrated: false, sessionMode: "unknown", user: null, accessToken: null });
    vi.useFakeTimers();

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: "proxy 403" }), { status: 403 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: "fresh-after-403", user: ALICE }), { status: 200 }),
      );

    await restoreSession();
    await vi.advanceTimersByTimeAsync(0);
    expect(useAuthStore.getState().sessionMode).toBe("offline_cached");
    expect(useAuthStore.getState().user?.id).toBe(ALICE.id);
    expect(localStorage.getItem(desktopScopedKey(CACHED_PROFILE_STORAGE_KEY))).not.toBeNull();

    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(useAuthStore.getState().sessionMode).toBe("online");
    expect(useAuthStore.getState().accessToken).toBe("fresh-after-403");
    vi.useRealTimers();
    expect((await loadChatListCache(ALICE.id)).conversations).toHaveLength(1);
  });

  it("purges cached profile and chat snapshots if background refresh returns 200 for a suspended account", async () => {
    saveCachedProfile(ALICE);
    await saveConversationsCache(ALICE.id, [makeConv("c-1", "Company Chat")]);
    useAuthStore.setState({ hydrated: false, sessionMode: "unknown", user: null, accessToken: null });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ access_token: "at-susp", user: SUSPENDED_ALICE }), { status: 200 }),
    );

    await restoreSession();
    await waitFor(() => {
      expect(useAuthStore.getState().sessionMode).toBe("online");
    });
    expect(useAuthStore.getState().user?.membership_status).toBe("suspended");
    expect(localStorage.getItem(desktopScopedKey(CACHED_PROFILE_STORAGE_KEY))).toBeNull();
    expect((await loadChatListCache(ALICE.id)).conversations).toBeNull();
  });

  it("preserves already-verified mounted shell in RequireAuth when background /me re-check fails", async () => {
    useAuthStore.getState().setSession({ access_token: "at-ok", user: ALICE }, true);
    // Age verifiedAt past the 5s skip window so RequireAuth fires a background /me check.
    useAuthStore.setState({ verifiedAt: Date.now() - 10_000 });
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("transient network error"));

    const router = createMemoryRouter(
      [{ path: "/chat", element: <RequireAuth><div data-testid="shell-alive">Shell Alive</div></RequireAuth> }],
      { initialEntries: ["/chat"] },
    );
    render(<RouterProvider router={router} />);

    expect(await screen.findByTestId("shell-alive")).toBeInTheDocument();
    // Wait a tick to ensure the rejected /me never unmounts the shell.
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.getByTestId("shell-alive")).toBeInTheDocument();
    expect(screen.queryByTestId("auth-recovery-screen")).not.toBeInTheDocument();
  });

  it("renders styled AuthRecoveryScreen with DesktopServerBar and online auto-retry on RequireAuth, MembershipPage, and LoginPage", async () => {
    setDesktopBootContextForTest({
      imOrigin: "https://im.crewden.work",
      contextEpoch: 1,
      platform: "darwin-arm64",
      hasStoredSession: false,
      cachedUser: null,
    });
    useAuthStore.setState({ hydrated: false, hydrationError: false, sessionMode: "unknown", user: null, accessToken: null });

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: "at-back", user: ALICE }), { status: 200 }));

    const router = createMemoryRouter(
      [
        { path: "/chat", element: <RequireAuth><div data-testid="shell-recovered">Recovered</div></RequireAuth> },
        { path: "/membership", element: <MembershipPage /> },
        { path: "/login", element: <LoginPage /> },
      ],
      { initialEntries: ["/chat"] },
    );
    render(<RouterProvider router={router} />);

    expect(await screen.findByTestId("auth-recovery-screen")).toBeInTheDocument();
    expect(screen.getByTestId("desktop-server-bar")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();

    // Online event auto-retries hydration and mounts the protected route.
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(await screen.findByTestId("shell-recovered")).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/auth/refresh"))).toHaveLength(2);
  });

  it("renders AuthRecoveryScreen on MembershipPage and LoginPage, and redirects Desktop PublicHomePage offline", async () => {
    setDesktopBootContextForTest({
      imOrigin: "https://im.crewden.work",
      contextEpoch: 1,
      platform: "darwin-arm64",
      hasStoredSession: false,
      cachedUser: null,
    });
    useAuthStore.setState({ hydrated: false, hydrationError: true, sessionMode: "unknown", user: null, accessToken: null });
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("offline"));

    const membershipRouter = createMemoryRouter(
      [{ path: "/membership", element: <MembershipPage /> }],
      { initialEntries: ["/membership"] },
    );
    const { unmount } = render(<RouterProvider router={membershipRouter} />);
    expect(await screen.findByTestId("auth-recovery-screen")).toBeInTheDocument();
    expect(screen.getByTestId("desktop-server-bar")).toBeInTheDocument();
    unmount();

    // Desktop "/" with hydrationError redirects to "/login" which renders AuthRecoveryScreen + DesktopServerBar.
    const homeRouter = createMemoryRouter(
      [
        { path: "/", element: <PublicHomePage /> },
        { path: "/login", element: <LoginPage /> },
      ],
      { initialEntries: ["/"] },
    );
    render(<RouterProvider router={homeRouter} />);
    expect(await screen.findByTestId("auth-recovery-screen")).toBeInTheDocument();
    expect(screen.getByTestId("desktop-server-bar")).toBeInTheDocument();
    expect(homeRouter.state.location.pathname).toBe("/login");
  });

  it("auto-retries /im/v1/auth/config on LoginPage when connectivity returns", async () => {
    useAuthStore.setState({ hydrated: true, hydrationError: false, sessionMode: "signed_out", user: null, accessToken: null });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            registration_mode: "open", team_name: "Test Crew", public_application_enabled: true,
            email_enabled: false,
            email_verification_required: false,
            password_reset_mode: "admin",
            oauth_providers: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    const router = createMemoryRouter([{ path: "/login", element: <LoginPage /> }], { initialEntries: ["/login"] });
    render(<RouterProvider router={router} />);

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() => {
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes("/auth/config"))).toHaveLength(2);
  });

  it("supports manual retryOfflineSessionNow while in offline_cached", async () => {
    saveCachedProfile(ALICE);
    useAuthStore.setState({
      user: ALICE,
      accessToken: null,
      hydrated: true,
      sessionMode: "offline_cached",
      offlineRecovering: true,
      offlineRetryAt: Date.now() + 20_000,
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ access_token: "manual-at", user: ALICE }), { status: 200 }),
    );
    retryOfflineSessionNow();
    await waitFor(() => {
      expect(useAuthStore.getState().sessionMode).toBe("online");
      expect(useAuthStore.getState().accessToken).toBe("manual-at");
    });
  });
});
