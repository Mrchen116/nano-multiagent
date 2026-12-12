import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";

import { setDesktopBootContextForTest } from "../../desktop/desktop-context";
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
    setDesktopBootContextForTest(undefined);
    vi.restoreAllMocks();
    resetAuthConfigCache();
    window.location.hash = "";
  });

  it("renders side-by-side Google/GitHub buttons and two-step email+code registration in full hosted mode", async () => {
    const user = userEvent.setup({ delay: null });
    let lastRegisterBody: Record<string, unknown> | null = null;
    let sendCodeCalls = 0;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/invite-preview?")) return jsonRes(200,{valid:true,team_name:"Test Crew"});
      if (url.endsWith("/im/v1/auth/config")) {
        return jsonRes(200, {
          registration_mode: "open", team_name: "Test Crew", public_application_enabled: true,
          email_enabled: true,
          email_verification_required: true,
          password_reset_mode: "email",
          oauth_providers: ["google", "github"],
        });
      }
      if (url.endsWith("/im/v1/auth/email-code/send")) {
        sendCodeCalls += 1;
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
    expect(sendCodeCalls).toBe(1);

    // User can go back to change email and continue with the same email (case-insensitive) without re-sending.
    await user.click(screen.getByRole("button", { name: /^change$/i }));
    const emailInput = await screen.findByLabelText(/^email/i);
    expect(emailInput).toHaveValue("alice@example.com");
    await user.clear(emailInput);
    await user.type(emailInput, "Alice@example.com");
    await user.click(screen.getByRole("button", { name: /^continue$/i }));
    expect(await screen.findByText("Alice@example.com")).toBeInTheDocument();
    expect(sendCodeCalls).toBe(1);

    await user.type(screen.getByLabelText(/verification code/i), "123456");
    await user.type(screen.getByLabelText(/display name/i), "Alice Chen");
    await user.type(screen.getByLabelText(/^password/i), "strongpass123");
    await user.click(screen.getByRole("button", { name: "Submit application" }));

    expect(await screen.findByText("Onboarding Ready")).toBeInTheDocument();
    expect(lastRegisterBody).toMatchObject({
      email: "Alice@example.com",
      email_code: "123456",
      display_name: "Alice Chen",
    });
    expect(fetchMock).toHaveBeenCalled();
  }, 15_000);

  it("handles two-step email correction, Step 1 429 cooldown, and Step 2 server bounce-back", async () => {
    const user = userEvent.setup({ delay: null });
    const sentEmails: string[] = [];
    let registerCalls = 0;
    let trigger429 = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/invite-preview?")) return jsonRes(200,{valid:true,team_name:"Test Crew"});
      if (url.endsWith("/im/v1/auth/config")) {
        return jsonRes(200, {
          registration_mode: "invite", team_name: "Test Crew", public_application_enabled: true,
          email_enabled: true,
          email_verification_required: true,
          password_reset_mode: "email",
          oauth_providers: ["google", "github"],
        });
      }
      if (url.endsWith("/im/v1/auth/email-code/send")) {
        if (trigger429) {
          return new Response(JSON.stringify({ detail: "temporarily rate limited", retry_after: 45 }), {
            status: 429,
            headers: { "content-type": "application/json", "Retry-After": "45" },
          });
        }
        const parsed = JSON.parse(String(init?.body ?? "{}")) as { email?: string };
        sentEmails.push(parsed.email ?? "");
        return jsonRes(200, { ok: true, cooldown_seconds: 60 });
      }
      if (url.endsWith("/im/v1/auth/register")) {
        registerCalls += 1;
        if (registerCalls === 1) {
          return jsonRes(409, { detail: { code: "email_already_exists", message: "email already exists" } });
        }
        return jsonRes(400, { detail: { code: "invite_code_invalid", message: "invite code invalid" } });
      }
      return jsonRes(404, { detail: "not found" });
    });

    render(
      <MemoryRouter initialEntries={["/register?invite=INV-01"]}>
        <Routes>
          <Route path="/register" element={<RegisterPage />} />
        </Routes>
      </MemoryRouter>,
    );

    // Send code to mistyped email, type a code, then click Change and fix typo immediately without false 429.
    expect(await screen.findByRole("heading", {name:"Join Test Crew"})).toBeVisible();
    expect(screen.queryByLabelText(/invite code/i)).toBeNull();
    await user.type(screen.getByLabelText(/^email/i), "alcie@example.com");
    await user.click(screen.getByRole("button", { name: /^continue$/i }));
    await user.type(await screen.findByLabelText(/verification code/i), "999999");

    await user.click(screen.getByRole("button", { name: /^change$/i }));
    const emailInput = await screen.findByLabelText(/^email/i);
    await user.clear(emailInput);
    await user.type(emailInput, "alice@example.com");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^continue$/i }));

    // Fresh code sent for corrected email and stale verification code cleared.
    expect(await screen.findByText("alice@example.com")).toBeInTheDocument();
    expect(sentEmails).toEqual(["alcie@example.com", "alice@example.com"]);
    expect(screen.getByLabelText(/verification code/i)).toHaveValue("");

    // Step 2 submit returning 409 email_already_exists bounces back to Step 1, focuses email, preserves details.
    await user.type(screen.getByLabelText(/verification code/i), "123456");
    await user.type(screen.getByLabelText(/display name/i), "Alice");
    await user.type(screen.getByLabelText(/^password/i), "strongpass123");
    await user.click(screen.getByRole("button", { name: "Join crew" }));

    const bouncedEmail = await screen.findByLabelText(/^email/i);
    expect(bouncedEmail).toHaveAttribute("aria-invalid", "true");
    await waitFor(() => expect(bouncedEmail).toHaveFocus());
    expect(screen.getByText(/already registered/i)).toBeInTheDocument();

    // Edit email and hit 429 on Step 1: shows cooldown alert, disables Continue, stays on Step 1.
    trigger429 = true;
    await user.clear(bouncedEmail);
    await user.type(bouncedEmail, "alice2@example.com");
    await user.click(screen.getByRole("button", { name: /^continue$/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/45/);
    expect(screen.getByRole("button", { name: /^continue$/i })).toBeDisabled();
    expect(screen.queryByLabelText(/verification code/i)).not.toBeInTheDocument();
  }, 15_000);

  it("shows contact-administrator notice without CLI text when mail is disabled, and supports email reset when enabled", async () => {
    const user = userEvent.setup({ delay: null });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonRes(200, {
        registration_mode: "open", team_name: "Test Crew", public_application_enabled: true,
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
      if (url.includes("/invite-preview?")) return jsonRes(200,{valid:true,team_name:"Test Crew"});
      if (url.endsWith("/im/v1/auth/config")) {
        return jsonRes(200, {
          registration_mode: "open", team_name: "Test Crew", public_application_enabled: true,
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
        registration_mode: "closed", team_name: "Test Crew", public_application_enabled: true,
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
      if (url.includes("/invite-preview?")) return jsonRes(200,{valid:true,team_name:"Test Crew"});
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
      if (url.includes("/invite-preview?")) return jsonRes(200,{valid:true,team_name:"Test Crew"});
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

  it.each([false, true])("exchanges OAuth only once across remounts and opens the new user welcome (desktop=%s)", async desktop => {
    if (desktop) setDesktopBootContextForTest({ imOrigin: "https://design.example.com", contextEpoch: 1, platform: "darwin-arm64" });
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
            <Route path="/chat" element={<div>Desktop chat reached</div>} />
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

    expect(await screen.findByText(desktop ? "Desktop chat reached" : "OAuth Onboarding Reached")).toBeInTheDocument();
    expect(exchangeCalls).toBe(1);
    expect(window.location.hash).toBe("");
    resetPendingOAuthExchangeForTest();
  });

  it("keeps an invitation on registration even when public applications are open", async () => {
    const user = userEvent.setup({delay:null});
    let registerBody: Record<string, unknown> | undefined;
    vi.spyOn(globalThis,"fetch").mockImplementation(async (input,init) => {
      if (String(input).includes("/invite-preview?")) return jsonRes(200,{valid:true,team_name:"Test Crew"});
      if (String(input).endsWith("/auth/config")) return jsonRes(200,{registration_mode:"open",team_name:"Design Crew",public_application_enabled:true,email_enabled:false,email_verification_required:false,password_reset_mode:"admin",oauth_providers:[]});
      if (String(input).endsWith("/auth/register")) {
        registerBody = JSON.parse(String(init?.body));
        return jsonRes(201,{access_token:"joined",user:testAuthUser("new","alice","Alice",{team_role:"member"})});
      }
      return jsonRes(404,{});
    });
    render(<MemoryRouter initialEntries={["/register?invite=direct-join"]}><Routes>
      <Route path="/register" element={<RegisterPage/>}/><Route path="/onboarding" element={<p>Joined crew</p>}/>
    </Routes></MemoryRouter>);
    await user.type(await screen.findByLabelText(/username/i),"alice");
    await user.type(screen.getByLabelText(/^password$/i),"valid-password");
    await user.click(screen.getByRole("button",{name:"Join crew"}));
    expect(await screen.findByText("Joined crew")).toBeInTheDocument();
    expect(registerBody?.invite_code).toBe("direct-join");
  });

});
