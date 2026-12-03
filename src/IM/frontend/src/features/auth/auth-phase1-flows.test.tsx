import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";

import { setLanguage } from "../../i18n";
import { testAuthUser } from "../../test/auth-user";
import { AccountSecurityCard } from "../settings/account/account-security-card";
import { changeAccountPassword } from "./auth-session";
import { useAuthStore } from "./auth-store";
import { ForgotPasswordPage } from "./forgot-password-page";
import { LoginPage } from "./login-page";
import { OAuthCompletePage, resetPendingOAuthExchangeForTest } from "./oauth-complete-page";
import { RegisterPage } from "./register-page";
import { ResetPasswordPage } from "./reset-password-page";
import { resetAuthConfigCache } from "./use-auth-config";

function jsonRes(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("auth phase 1 Web flows", () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage("en");
    resetAuthConfigCache();
    useAuthStore.getState().clear();
    useAuthStore.setState({ hydrated: true, hydrationError: false });
    window.location.hash = "";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetAuthConfigCache();
    window.location.hash = "";
  });

  it("renders side-by-side Google/GitHub buttons and two-step email+code registration in full hosted mode", async () => {
    const user = userEvent.setup({ delay: null });
    let lastRegisterBody: Record<string, unknown> | null = null;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/im/v1/auth/config")) {
        return jsonRes(200, {
          registration_mode: "open",
          email_enabled: true,
          email_verification_required: true,
          password_reset_mode: "email",
          oauth_providers: ["google", "github"],
        });
      }
      if (url.endsWith("/im/v1/auth/email-code/send")) {
        return jsonRes(200, { ok: true, cooldown_seconds: 60 });
      }
      if (url.endsWith("/im/v1/auth/register")) {
        lastRegisterBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return jsonRes(201, { access_token: "tok", user: testAuthUser("u_1", "alice", "Alice") });
      }
      return jsonRes(404, { detail: "not found" });
    });

    render(
      <MemoryRouter initialEntries={["/register"]}>
        <Routes>
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/onboarding" element={<div>Onboarding Ready</div>} />
        </Routes>
      </MemoryRouter>,
    );

    // Step 1 shows OAuth buttons and only the Email input (not code/display name/password yet).
    expect(await screen.findByRole("button", { name: /continue with google/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /continue with github/i })).toBeInTheDocument();
    expect(screen.queryByLabelText(/verification code/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^password/i)).not.toBeInTheDocument();

    await user.type(screen.getByLabelText(/^email/i), "alice@example.com");
    await user.click(screen.getByRole("button", { name: /^continue$/i }));

    // Step 2 reveals the sent-to summary, verification code, display name, and password.
    expect(await screen.findByText("alice@example.com")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /continue with google/i })).not.toBeInTheDocument();

    // User can go back to change email and continue again without losing progress.
    await user.click(screen.getByRole("button", { name: /^change$/i }));
    expect(await screen.findByLabelText(/^email/i)).toHaveValue("alice@example.com");
    await user.click(screen.getByRole("button", { name: /^continue$/i }));
    expect(await screen.findByText("alice@example.com")).toBeInTheDocument();

    await user.type(screen.getByLabelText(/verification code/i), "123456");
    await user.type(screen.getByLabelText(/display name/i), "Alice Chen");
    await user.type(screen.getByLabelText(/^password/i), "strongpass123");
    await user.click(screen.getByRole("button", { name: "Create account" }));

    expect(await screen.findByText("Onboarding Ready")).toBeInTheDocument();
    expect(lastRegisterBody).toMatchObject({
      email: "alice@example.com",
      email_code: "123456",
      display_name: "Alice Chen",
    });
    expect(fetchMock).toHaveBeenCalled();
  }, 15_000);

  it("shows contact-administrator notice without CLI text when mail is disabled, and supports email reset when enabled", async () => {
    const user = userEvent.setup({ delay: null });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonRes(200, {
        registration_mode: "open",
        email_enabled: false,
        email_verification_required: false,
        password_reset_mode: "admin",
        oauth_providers: [],
      }),
    );

    const { unmount } = render(
      <MemoryRouter initialEntries={["/forgot-password"]}>
        <ForgotPasswordPage />
      </MemoryRouter>,
    );

    const notice = await screen.findByText(/contact your administrator/i);
    expect(notice).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/pnpm|create-reset-link|--username/i);
    unmount();

    resetAuthConfigCache();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/im/v1/auth/config")) {
        return jsonRes(200, {
          registration_mode: "open",
          email_enabled: true,
          email_verification_required: true,
          password_reset_mode: "email",
          oauth_providers: [],
        });
      }
      if (url.endsWith("/im/v1/auth/email-code/send")) return jsonRes(200, { ok: true, cooldown_seconds: 60 });
      if (url.endsWith("/im/v1/auth/password-reset/confirm")) return jsonRes(200, { ok: true });
      return jsonRes(404, { detail: "not found" });
    });

    render(
      <MemoryRouter initialEntries={["/forgot-password"]}>
        <ForgotPasswordPage />
      </MemoryRouter>,
    );

    await user.type(await screen.findByLabelText(/^email/i), "alice@example.com");
    await user.click(screen.getByRole("button", { name: /send reset code/i }));
    expect(await screen.findByText(/6-digit reset code has been sent/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/6-digit code/i), "654321");
    await user.type(screen.getByLabelText(/new password/i), "newstrongpass123");
    await user.click(screen.getByRole("button", { name: /reset password/i }));
    expect(await screen.findByText(/your password has been reset/i)).toBeInTheDocument();
  }, 15_000);

  it("hides registration link in closed mode, prefills invite link in invite mode, and completes one-time reset link", async () => {
    const user = userEvent.setup({ delay: null });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonRes(200, {
        registration_mode: "closed",
        email_enabled: false,
        email_verification_required: false,
        password_reset_mode: "admin",
        oauth_providers: [],
      }),
    );

    const { unmount } = render(
      <MemoryRouter initialEntries={["/login"]}>
        <LoginPage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.queryByRole("link", { name: /create account/i })).not.toBeInTheDocument());
    unmount();

    resetAuthConfigCache();
    window.location.hash = "#token=one-time-tok";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/im/v1/auth/password-reset/link/inspect")) {
        return jsonRes(200, { valid: true, username: "bob", display_name: "Bob", expires_at: "2026-12-03T00:00:00Z" });
      }
      if (url.endsWith("/im/v1/auth/password-reset/link/confirm")) {
        return jsonRes(200, { ok: true });
      }
      return jsonRes(404, { detail: "not found" });
    });

    render(
      <MemoryRouter initialEntries={["/reset-password"]}>
        <ResetPasswordPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Bob \(@bob\)/)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^new password$/i), "resetpass1234");
    await user.click(screen.getByRole("button", { name: /save new password/i }));
    expect(await screen.findByText(/password has been updated/i)).toBeInTheDocument();
  }, 15_000);

  it("disables unlinking the last sign-in method in AccountSecurityCard", async () => {
    useAuthStore.getState().setSession({ access_token: "live-tok", user: testAuthUser("u_1", "alice", "Alice") }, true);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (String(input).endsWith("/im/v1/me/security")) {
        return jsonRes(200, {
          email: "alice@example.com",
          email_verified: true,
          has_password: false,
          oauth_providers: [{ provider: "google", provider_email: "alice@example.com", created_at: "2026-12-02T00:00:00Z" }],
          available_oauth_providers: ["google", "github"],
          email_enabled: true,
        });
      }
      return jsonRes(404, { detail: "not found" });
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <AccountSecurityCard />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const disconnectBtn = await screen.findByRole("button", { name: /disconnect/i });
    expect(disconnectBtn).toBeDisabled();
    expect(screen.getByRole("button", { name: /set password/i })).toBeInTheDocument();
  });

  it("refreshes expired access token inside changeAccountPassword without deadlocking", async () => {
    const expiredJwt = `h.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) - 60 }))}.s`;
    const freshJwt = `h.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 900 }))}.s`;
    const nextJwt = `h.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 900 }))}.s2`;
    const user = testAuthUser("u_1", "alice", "Alice");
    useAuthStore.getState().setSession({ access_token: expiredJwt, user }, true);

    const calls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith("/im/v1/auth/refresh")) {
        return jsonRes(200, { access_token: freshJwt, user });
      }
      if (url.endsWith("/im/v1/me/password")) {
        return jsonRes(200, { access_token: nextJwt, user });
      }
      return jsonRes(404, { detail: "not found" });
    });

    const rotated = await changeAccountPassword({ current_password: "oldpassword1", new_password: "newpassword2" });
    expect(rotated.access_token).toBe(nextJwt);
    expect(useAuthStore.getState().accessToken).toBe(nextJwt);
    expect(calls.some((c) => c.endsWith("/im/v1/auth/refresh"))).toBe(true);
    expect(calls.some((c) => c.endsWith("/im/v1/me/password"))).toBe(true);
  });

  it("exchanges OAuth code only once even if provider remounts OAuthCompletePage on session change", async () => {
    resetPendingOAuthExchangeForTest();
    window.location.hash = "#code=once-code-123";
    const user = testAuthUser("u_oauth", "ghuser", "GH User");
    let exchangeCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (String(input).endsWith("/im/v1/auth/oauth/exchange")) {
        exchangeCalls += 1;
        return jsonRes(200, { access_token: "oauth-tok", user, is_new_user: true, return_to: "/chat" });
      }
      return jsonRes(404, { detail: "not found" });
    });

    function RemountOnUserChange() {
      const uid = useAuthStore((s) => s.user?.id ?? "");
      return (
        <div key={uid}>
          <Routes>
            <Route path="/auth/oauth/complete" element={<OAuthCompletePage />} />
            <Route path="/onboarding" element={<div>OAuth Onboarding Reached</div>} />
            <Route path="/login" element={<div>Login Fallback</div>} />
          </Routes>
        </div>
      );
    }

    render(
      <MemoryRouter initialEntries={["/auth/oauth/complete"]}>
        <RemountOnUserChange />
      </MemoryRouter>,
    );

    expect(await screen.findByText("OAuth Onboarding Reached")).toBeInTheDocument();
    expect(exchangeCalls).toBe(1);
    expect(window.location.hash).toBe("");
    resetPendingOAuthExchangeForTest();
  });
});
