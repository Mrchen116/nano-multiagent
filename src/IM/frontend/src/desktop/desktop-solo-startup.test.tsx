import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@nano/product-contracts/im-identity-http";

import * as authSession from "../features/auth/auth-session";
import { useAuthStore } from "../features/auth/auth-store";
import { RequireAuth } from "../features/auth/require-auth";
import * as userStream from "../realtime/user-stream";
import { UserStreamConnectionNotice } from "../realtime/user-stream/connection-notice";
import * as desktopApi from "./desktop-api";
import {
  getDesktopBootContext,
  setDesktopBootContextForTest,
} from "./desktop-context";
import {
  resetDesktopSoloStartupForTest,
  SOLO_STARTUP_POLL_INTERVAL_MS,
  useDesktopSoloStartupStore,
} from "./desktop-solo-startup";

const SOLO_OWNER: AuthUser = {
  id: "u-solo-1",
  username: "local-owner",
  display_name: "Local Owner",
  owner_id: "owner-solo-1",
  locale: "zh",
  default_entry_node_id: null,
  owned_node_ids: [],
  created_at: "2026-12-01T00:00:00Z",
  membership_status: "active",
  team_role: "owner",
  team: {
    name: "本机团队",
    active_member_count: 1,
    invite_enabled: false,
    public_application_enabled: false,
    pending_request_count: 0,
  },
  is_company_admin: true,
  is_solo_owner: true,
};

function makeContext(
  overrides: Partial<desktopApi.DesktopHostContextResponse> = {},
): desktopApi.DesktopHostContextResponse {
  return {
    im_origin: "http://127.0.0.1:18011",
    context_epoch: 1,
    platform: "win32-x64",
    seed_ready: true,
    seed_error: null,
    seed_error_guidance: null,
    host_log_path: "C:\\Crewden\\desktop-host.log",
    host_log_tail: null,
    solo_log_path: "C:\\Crewden\\solo-im\\im-server.log",
    solo_log_tail: null,
    pending_server_switch: null,
    deep_link_error: null,
    workspace_mode: "solo",
    storage_key: "solo://local",
    solo_available: true,
    solo_startup_state: "starting",
    solo_startup_error: null,
    solo_startup_phase: "launching_im",
    solo_startup_elapsed_ms: 4_000,
    solo_startup_timeout_secs: 180,
    last_remote_im_origin: null,
    ...overrides,
  };
}

describe("Desktop Solo returning-user instant offline-cache launch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useAuthStore.getState().clear();
    setDesktopBootContextForTest({
      imOrigin: "http://127.0.0.1:18011",
      contextEpoch: 1,
      platform: "win32-x64",
      seedReady: true,
      seedError: null,
      hostLogPath: "C:\\Crewden\\desktop-host.log",
      pendingServerSwitch: null,
      deepLinkError: null,
      hasStoredSession: true,
      cachedUser: SOLO_OWNER,
      workspaceMode: "solo",
      storageKey: "solo://local",
      soloAvailable: true,
      soloStartupState: "starting",
      soloStartupError: null,
      lastRemoteImOrigin: null,
    });
    resetDesktopSoloStartupForTest();
    vi.spyOn(userStream, "subscribeUserStream").mockImplementation(() => () => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    setDesktopBootContextForTest(undefined);
    resetDesktopSoloStartupForTest();
    useAuthStore.getState().clear();
  });

  it("mounts returning Solo workspace immediately while starting, shows phased & 30s reassurance banner without duplicate offline notice, and upgrades seamlessly to online without losing drafts", async () => {
    let mountCount = 0;
    function DraftWorkspaceShell() {
      const [draft, setDraft] = useState("");
      const [mountedOnce] = useState(() => {
        mountCount += 1;
        return true;
      });
      return (
        <div data-mounted={String(mountedOnce)}>
          <UserStreamConnectionNotice />
          <textarea
            aria-label="draft-composer"
            value={draft}
            onChange={(ev) => setDraft(ev.target.value)}
          />
        </div>
      );
    }

    let currentCtx = makeContext({
      solo_startup_state: "starting",
      solo_startup_phase: "launching_im",
      solo_startup_elapsed_ms: 5_000,
    });
    const getContextSpy = vi
      .spyOn(desktopApi, "getDesktopContext")
      .mockImplementation(async () => currentCtx);
    const retryOfflineSpy = vi
      .spyOn(authSession, "retryOfflineSessionNow")
      .mockImplementation(() => {
        useAuthStore.getState().setSession(
          { access_token: "solo-online-token", user: SOLO_OWNER },
          true,
        );
      });

    useAuthStore.setState({
      user: SOLO_OWNER,
      accessToken: null,
      hydrated: true,
      hydrationError: false,
      sessionMode: "offline_cached",
      offlineRecovering: true,
      offlineRetryAt: Date.now() + 2_000,
      verifiedAt: null,
    });

    render(
      <MemoryRouter initialEntries={["/chat"]}>
        <RequireAuth>
          <DraftWorkspaceShell />
        </RequireAuth>
      </MemoryRouter>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    // Protected workspace mounts immediately and user can type a draft while Solo boots.
    expect(mountCount).toBe(1);
    const composer = screen.getByLabelText("draft-composer") as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: "unsent draft during boot" } });
    expect(composer.value).toBe("unsent draft during boot");

    // Calm Solo startup notice replaces generic offline/network-proxy notice (zero duplicates).
    const notice = screen.getByTestId("solo-startup-notice");
    expect(notice).toBeInTheDocument();
    expect(notice.textContent).toMatch(/正在启动本机服务|Starting local service/i);
    expect(screen.queryByTestId("connection-notice")).not.toBeInTheDocument();
    expect(screen.queryByTestId("connection-notice-proxy-btn")).not.toBeInTheDocument();
    expect(screen.queryByTestId("solo-startup-view-logs-btn")).not.toBeInTheDocument();

    // After 30s elapsed, calm reassurance + secondary log viewer & retry buttons appear.
    currentCtx = makeContext({
      solo_startup_state: "starting",
      solo_startup_phase: "waiting_im_ready",
      solo_startup_elapsed_ms: 34_000,
      solo_log_tail: "[im-server] running migrations...",
      host_log_tail: "[host] probing local solo health",
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SOLO_STARTUP_POLL_INTERVAL_MS);
    });
    expect(screen.getByTestId("solo-startup-notice").textContent).toMatch(/34/);
    expect(screen.getByTestId("solo-startup-view-logs-btn")).toBeInTheDocument();
    expect(screen.getByTestId("solo-startup-retry-btn")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("solo-startup-view-logs-btn"));
    expect(screen.getByTestId("solo-startup-log-panel").textContent).toContain(
      "running migrations...",
    );

    // Transition starting -> ready (even if Solo IM bound a fallback port like 18012)
    // triggers retryOfflineSessionNow(), syncs boot.imOrigin, upgrades to online,
    // removes the startup banner, stops polling, and preserves the mounted component + draft!
    currentCtx = makeContext({
      im_origin: "http://127.0.0.1:18012",
      solo_startup_state: "ready",
      solo_startup_phase: null,
      solo_startup_elapsed_ms: null,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SOLO_STARTUP_POLL_INTERVAL_MS);
    });

    expect(retryOfflineSpy).toHaveBeenCalledTimes(1);
    expect(getDesktopBootContext()?.imOrigin).toBe("http://127.0.0.1:18012");
    expect(useAuthStore.getState().sessionMode).toBe("online");
    expect(useDesktopSoloStartupStore.getState().state).toBe("ready");
    expect(screen.queryByTestId("solo-startup-notice")).not.toBeInTheDocument();
    expect(mountCount).toBe(1);
    expect((screen.getByLabelText("draft-composer") as HTMLTextAreaElement).value).toBe(
      "unsent draft during boot",
    );

    // Polling stops once ready.
    const pollCountAtReady = getContextSpy.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SOLO_STARTUP_POLL_INTERVAL_MS * 3);
    });
    expect(getContextSpy.mock.calls.length).toBe(pollCountAtReady);
  });

  it("exposes failure details, local log panel, and retry button calling POST /desktop/v1/solo/retry on startup failure", async () => {
    let currentCtx = makeContext({
      solo_startup_state: "starting",
      solo_startup_phase: "launching_im",
      solo_startup_elapsed_ms: 2_000,
    });
    const getContextSpy = vi
      .spyOn(desktopApi, "getDesktopContext")
      .mockImplementation(async () => currentCtx);
    const retrySoloSpy = vi
      .spyOn(desktopApi, "retryDesktopSoloStartup")
      .mockImplementation(async () => {
        currentCtx = makeContext({
          solo_startup_state: "starting",
          solo_startup_phase: "preparing_runtime",
          solo_startup_elapsed_ms: 0,
        });
        return currentCtx;
      });
    const retryOfflineSpy = vi
      .spyOn(authSession, "retryOfflineSessionNow")
      .mockImplementation(() => {
        useAuthStore.getState().setSession(
          { access_token: "solo-recovered-token", user: SOLO_OWNER },
          true,
        );
      });

    useAuthStore.setState({
      user: SOLO_OWNER,
      accessToken: null,
      hydrated: true,
      hydrationError: false,
      sessionMode: "offline_cached",
      offlineRecovering: true,
      offlineRetryAt: null,
      verifiedAt: null,
    });

    render(
      <MemoryRouter initialEntries={["/chat"]}>
        <UserStreamConnectionNotice />
      </MemoryRouter>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    // Transition starting -> failed.
    currentCtx = makeContext({
      solo_startup_state: "failed",
      solo_startup_phase: null,
      solo_startup_elapsed_ms: null,
      solo_startup_error: "EACCES: solo database locked",
      solo_log_tail: "Error: SQLITE_BUSY",
      host_log_tail: "Solo startup exited with code 1",
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SOLO_STARTUP_POLL_INTERVAL_MS);
    });

    const notice = screen.getByTestId("solo-startup-notice");
    expect(notice).toHaveAttribute("role", "alert");
    expect(notice.textContent).toContain("EACCES: solo database locked");

    // Polling stops while failed.
    const pollsAtFailure = getContextSpy.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SOLO_STARTUP_POLL_INTERVAL_MS * 2);
    });
    expect(getContextSpy.mock.calls.length).toBe(pollsAtFailure);

    // Clicking "查看本机日志" displays both solo and host log tails.
    fireEvent.click(screen.getByTestId("solo-startup-view-logs-btn"));
    const logPanel = screen.getByTestId("solo-startup-log-panel");
    expect(logPanel.textContent).toContain("Error: SQLITE_BUSY");
    expect(logPanel.textContent).toContain("Solo startup exited with code 1");

    // Clicking "重试启动" calls retryDesktopSoloStartup() (POST /desktop/v1/solo/retry),
    // collapses & clears stale log tails, and resumes polling to ready.
    await act(async () => {
      fireEvent.click(screen.getByTestId("solo-startup-retry-btn"));
      await Promise.resolve();
    });
    expect(retrySoloSpy).toHaveBeenCalledTimes(1);
    expect(useDesktopSoloStartupStore.getState().state).toBe("starting");
    expect(useDesktopSoloStartupStore.getState().soloLogTail).toBeNull();
    expect(useDesktopSoloStartupStore.getState().hostLogTail).toBeNull();
    expect(screen.queryByTestId("solo-startup-log-panel")).not.toBeInTheDocument();

    currentCtx = makeContext({
      solo_startup_state: "ready",
      solo_startup_phase: null,
      solo_startup_elapsed_ms: null,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SOLO_STARTUP_POLL_INTERVAL_MS);
    });

    expect(retryOfflineSpy).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().sessionMode).toBe("online");
    expect(screen.queryByTestId("solo-startup-notice")).not.toBeInTheDocument();
  });

  it("immediately retries offline refresh when retryOfflineSessionNow runs during an in-flight 503 attempt", async () => {
    let resolveFirst!: (val: Response) => void;
    let calls = 0;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      calls += 1;
      if (calls === 1) {
        return new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({ access_token: "solo-live-token", user: SOLO_OWNER }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    });

    await authSession.restoreSession();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(useAuthStore.getState().sessionMode).toBe("offline_cached");
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Solo becomes ready while the initial 503 refresh attempt is still in-flight.
    authSession.retryOfflineSessionNow({ queueIfInFlight: true });
    resolveFirst(
      new Response(JSON.stringify({ detail: "Local Solo workspace is starting" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      }),
    );

    // Must immediately issue the follow-up refresh without waiting for the 2s backoff timer.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(useAuthStore.getState().sessionMode).toBe("online");
    expect(useAuthStore.getState().accessToken).toBe("solo-live-token");
  });
});
