import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";

import { desktopWindowEvents } from "@nano/product-contracts/window-bridge";
import { setDesktopBootContextForTest } from "../../desktop/desktop-context";
import { setLanguage } from "../../i18n";
import { testAuthUser } from "../../test/auth-user";
import { AccountSecurityCard } from "../settings/account/account-security-card";
import { useAuthStore } from "./auth-store";
import { LoginPage } from "./login-page";
import { OAuthCompletePage, resetPendingOAuthExchangeForTest } from "./oauth-complete-page";
import { RegisterPage } from "./register-page";
import { resetAuthConfigCache } from "./use-auth-config";

function jsonRes(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function setDesktopHost(opts: {
  externalOAuth?: boolean;
  workspaceMode?: "remote" | "solo";
  contextEpoch?: number;
} = {}) {
  setDesktopBootContextForTest({
    imOrigin: "https://team.example.test",
    contextEpoch: opts.contextEpoch ?? 7,
    platform: "win32-x64",
    workspaceMode: opts.workspaceMode ?? "remote",
    storageKey: opts.workspaceMode === "solo" ? "solo://local" : "https://team.example.test",
    capabilities:
      opts.externalOAuth === undefined
        ? { imageViewer: true, directoryPicker: true }
        : { imageViewer: true, directoryPicker: true, externalOAuth: opts.externalOAuth },
  });
}

describe("Desktop external-browser OAuth relay UI flows", () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage("en");
    resetAuthConfigCache();
    resetPendingOAuthExchangeForTest();
    useAuthStore.getState().clear();
    useAuthStore.setState({ hydrated: true, hydrationError: false });
    window.location.hash = "";
  });

  afterEach(() => {
    setDesktopBootContextForTest(undefined);
    vi.restoreAllMocks();
    resetAuthConfigCache();
    resetPendingOAuthExchangeForTest();
    window.location.hash = "";
  });

  it("starts Desktop OAuth login via /desktop/v1/auth/oauth/start, shows waiting bar, reopens, and cancels", async () => {
    setDesktopHost({ externalOAuth: true, contextEpoch: 9 });
    const user = userEvent.setup({ delay: null });
    const startBodies: Record<string, unknown>[] = [];
    const cancelBodies: Record<string, unknown>[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/im/v1/auth/config")) {
        return jsonRes(200, {
          registration_mode: "open",
          team_name: "Crew Alpha",
          public_application_enabled: true,
          email_enabled: false,
          email_verification_required: false,
          password_reset_mode: "admin",
          oauth_providers: ["google", "github"],
          desktop_oauth_supported: true,
        });
      }
      if (url === "/desktop/v1/auth/oauth/start") {
        startBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return jsonRes(200, { ok: true, flow_id: `flow-${startBodies.length}` });
      }
      if (url === "/desktop/v1/auth/oauth/cancel") {
        cancelBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return jsonRes(200, { ok: true });
      }
      return jsonRes(404, { detail: "not found" });
    });

    render(
      <MemoryRouter initialEntries={["/login"]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
        </Routes>
      </MemoryRouter>,
    );

    const googleBtn = await screen.findByRole("button", { name: /continue with google/i });
    await user.click(googleBtn);

    expect(await screen.findByTestId("desktop-oauth-waiting")).toHaveTextContent(/Google authorization opened/i);
    expect(startBodies[0]).toEqual({
      context_epoch: 9,
      provider: "google",
      return_to: "/chat",
      locale: "en",
    });

    await user.click(screen.getByRole("button", { name: /^reopen$/i }));
    await waitFor(() => expect(startBodies).toHaveLength(2));

    await user.click(screen.getByRole("button", { name: /^cancel$/i }));
    await waitFor(() => expect(screen.queryByTestId("desktop-oauth-waiting")).not.toBeInTheDocument());
    expect(cancelBodies[0]).toEqual({ flow_id: "flow-2" });

    // Host server-switch event (`crewden:host-context-updated`) clears any active waiting bar.
    await user.click(screen.getByRole("button", { name: /continue with google/i }));
    expect(await screen.findByTestId("desktop-oauth-waiting")).toBeInTheDocument();
    window.dispatchEvent(new Event(desktopWindowEvents.context));
    await waitFor(() => expect(screen.queryByTestId("desktop-oauth-waiting")).not.toBeInTheDocument());
  });

  it("degrades gracefully on legacy IM server (missing desktop_oauth_supported) and legacy Desktop shell (undefined externalOAuth)", async () => {
    // Case 1: New Desktop shell + legacy IM server (no desktop_oauth_supported)
    setDesktopHost({ externalOAuth: true });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (String(input).endsWith("/im/v1/auth/config")) {
        return jsonRes(200, {
          registration_mode: "open",
          team_name: "Legacy Crew",
          public_application_enabled: true,
          email_enabled: false,
          email_verification_required: false,
          password_reset_mode: "admin",
          oauth_providers: ["google"],
        });
      }
      return jsonRes(404, { detail: "not found" });
    });

    const first = render(
      <MemoryRouter initialEntries={["/login"]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByTestId("desktop-oauth-unsupported")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /continue with google/i })).not.toBeInTheDocument();
    first.unmount();

    // Case 2: Old Desktop shell (capabilities.externalOAuth omitted -> undefined, R1-W3) + new IM server
    resetAuthConfigCache();
    setDesktopHost({ externalOAuth: undefined });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (String(input).endsWith("/im/v1/auth/config")) {
        return jsonRes(200, {
          registration_mode: "open",
          team_name: "Modern Crew",
          public_application_enabled: true,
          email_enabled: false,
          email_verification_required: false,
          password_reset_mode: "admin",
          oauth_providers: ["google"],
          desktop_oauth_supported: true,
        });
      }
      return jsonRes(404, { detail: "not found" });
    });

    render(
      <MemoryRouter initialEntries={["/login"]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByTestId("desktop-oauth-unsupported")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /continue with google/i })).not.toBeInTheDocument();
  });

  it("awaits resolveInviteCodeForSubmission on RegisterPage before launching Desktop OAuth (R1-W4)", async () => {
    setDesktopHost({ externalOAuth: true, contextEpoch: 5 });
    const user = userEvent.setup({ delay: null });
    const startBodies: Record<string, unknown>[] = [];
    let previewCalled = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/im/v1/auth/config")) {
        return jsonRes(200, {
          registration_mode: "open",
          team_name: "Crew Beta",
          public_application_enabled: true,
          email_enabled: false,
          email_verification_required: false,
          password_reset_mode: "admin",
          oauth_providers: ["github"],
          desktop_oauth_supported: true,
        });
      }
      if (url.includes("/im/v1/auth/invite-preview?")) {
        previewCalled += 1;
        return jsonRes(200, {
          valid: true,
          team_name: "Crew Beta",
          agent: { agent_id: "ag-helper", display_name: "Helper" },
        });
      }
      if (url === "/desktop/v1/auth/oauth/start") {
        startBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return jsonRes(200, { ok: true, flow_id: "flow-reg-1" });
      }
      return jsonRes(404, { detail: "not found" });
    });

    render(
      <MemoryRouter initialEntries={["/register"]}>
        <Routes>
          <Route path="/register" element={<RegisterPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await user.click(await screen.findByTestId("register-optional-invite-toggle"));
    await user.type(screen.getByLabelText(/invite/i), "INV-FAST-1");
    await waitFor(() => expect(previewCalled).toBeGreaterThanOrEqual(1));
    await waitFor(() => expect(screen.getByRole("button", { name: /continue with github/i })).toBeEnabled());

    await user.click(screen.getByRole("button", { name: /continue with github/i }));
    await waitFor(() => expect(startBodies).toHaveLength(1));
    expect(startBodies[0]).toEqual({
      context_epoch: 5,
      provider: "github",
      return_to: "/chat?openAgent=ag-helper",
      invite_code: "INV-FAST-1",
      locale: "en",
    });
  });

  it("exchanges desktop short code with client='desktop' without X-IM-Session and never replays on remount (R1-W2)", async () => {
    setDesktopHost({ externalOAuth: true });
    let exchangeCalls = 0;
    let lastExchangeBody: Record<string, unknown> | null = null;
    let lastHasBrowserHeader = false;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/im/v1/auth/oauth/exchange")) {
        exchangeCalls += 1;
        lastExchangeBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        const headers = new Headers(init?.headers);
        lastHasBrowserHeader = headers.has("X-IM-Session");
        return jsonRes(200, {
          access_token: "acc-desktop-1",
          is_new_user: true,
          return_to: "/chat",
          user: testAuthUser("u-desk-1", "deskuser", "Desk User"),
        });
      }
      return jsonRes(404, { detail: "not found" });
    });

    const first = render(
      <MemoryRouter initialEntries={["/auth/oauth/complete#code=once-code-1"]}>
        <Routes>
          <Route path="/auth/oauth/complete" element={<OAuthCompletePage />} />
          <Route path="/chat" element={<div>Desktop Chat Home</div>} />
          <Route path="/login" element={<div>Login Page</div>} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Desktop Chat Home")).toBeInTheDocument();
    expect(exchangeCalls).toBe(1);
    expect(lastExchangeBody).toEqual({ code: "once-code-1", client: "desktop" });
    expect(lastHasBrowserHeader).toBe(false);
    expect(useAuthStore.getState().user?.id).toBe("u-desk-1");
    first.unmount();

    // Even if a remount sees the same stale #code=once-code-1, consumedCodes latch prevents replay or logout!
    render(
      <MemoryRouter initialEntries={["/auth/oauth/complete#code=once-code-1"]}>
        <Routes>
          <Route path="/auth/oauth/complete" element={<OAuthCompletePage />} />
          <Route path="/chat" element={<div>Desktop Chat Home</div>} />
          <Route path="/login" element={<div>Login Page</div>} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Desktop Chat Home")).toBeInTheDocument();
    expect(exchangeCalls).toBe(1);
    expect(useAuthStore.getState().user?.id).toBe("u-desk-1");
  });

  it("handles Desktop AccountSecurityCard linking, waiting state, callback feedback, and legacy downgrade", async () => {
    setDesktopHost({ externalOAuth: true, contextEpoch: 11 });
    useAuthStore.getState().setSession({
      access_token: "acc-sec-1",
      user: testAuthUser("u-sec-1", "secuser", "Sec User"),
    });
    const user = userEvent.setup({ delay: null });
    let linkBody: Record<string, unknown> | null = null;
    let desktopSupported = true;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/im/v1/me/security")) {
        return jsonRes(200, {
          email: "sec@example.com",
          email_verified: true,
          has_password: true,
          oauth_providers: [{ provider: "google", provider_email: "sec@example.com", created_at: "2026-01-01T00:00:00Z" }],
          available_oauth_providers: ["google", "github"],
          email_enabled: false,
          ...(desktopSupported ? { desktop_oauth_supported: true } : {}),
        });
      }
      if (url === "/desktop/v1/auth/oauth/link") {
        linkBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return jsonRes(200, { ok: true, flow_id: "link-flow-1" });
      }
      return jsonRes(404, { detail: "not found" });
    });

    const qc1 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view1 = render(
      <QueryClientProvider client={qc1}>
        <MemoryRouter initialEntries={["/settings/account"]}>
          <AccountSecurityCard />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const connectBtn = await screen.findByRole("button", { name: /^connect$/i });
    await user.click(connectBtn);
    expect(await screen.findByTestId("account-oauth-waiting")).toHaveTextContent(/GitHub authorization opened/i);
    expect(linkBody).toEqual({
      context_epoch: 11,
      provider: "github",
      return_to: "/settings/account",
    });
    view1.unmount();

    // Legacy IM server (desktop_oauth_supported missing): Connect button disabled, Disconnect still enabled
    desktopSupported = false;
    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc2}>
        <MemoryRouter initialEntries={["/settings/account"]}>
          <AccountSecurityCard />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByTestId("account-oauth-desktop-unsupported")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^connect$/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^disconnect$/i })).toBeEnabled();
  });
});
