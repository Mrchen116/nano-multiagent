import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { appRoutes } from "../../app/router";
import { i18n } from "../../i18n";
import { useAuthStore } from "./auth-store";
import { resetAuthConfigCache, setAuthConfigCacheForTest } from "./use-auth-config";

function renderApp(initialPath: string) {
  const router = createMemoryRouter(appRoutes, { initialEntries: [initialPath] });
  return { router, ...render(<RouterProvider router={router} />) };
}

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("InitialSetupPage and setup_required routing", () => {
  beforeEach(async () => {
    resetAuthConfigCache();
    useAuthStore.setState({
      user: null,
      accessToken: null,
      hydrated: true,
      hydrationError: false,
      sessionMode: "signed_out",
    });
    await i18n.changeLanguage("en");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetAuthConfigCache();
  });

  it("redirects /, /login, and /register to /setup when setup_required is true", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/im/v1/auth/config")) {
        return jsonResponse({
          registration_mode: "closed", team_name: "Test Crew", public_application_enabled: true,
          email_enabled: false,
          email_verification_required: false,
          password_reset_mode: "admin",
          oauth_providers: [],
          setup_required: true,
        });
      }
      return jsonResponse({ detail: "not found" }, 404);
    });

    for (const startPath of ["/login", "/register"]) {
      resetAuthConfigCache();
      const { router, unmount } = renderApp(startPath);
      await waitFor(() => {
        expect(router.state.location.pathname).toBe("/setup");
      });
      expect(await screen.findByRole("heading", { name: "Set up Crewden" })).toBeInTheDocument();
      unmount();
    }

    // When auth config cache already marks setup_required, client-side "/" also redirects to "/setup" without extra fetches.
    setAuthConfigCacheForTest({
      registration_mode: "closed", team_name: "Test Crew", public_application_enabled: true,
      email_enabled: false,
      email_verification_required: false,
      password_reset_mode: "admin",
      oauth_providers: [],
      setup_required: true,
    });
    const { router: rootRouter, unmount: unmountRoot } = renderApp("/");
    await waitFor(() => {
      expect(rootRouter.state.location.pathname).toBe("/setup");
    });
    unmountRoot();
  });

  it("redirects /setup to /login when setup_required is false", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/im/v1/auth/config")) {
        return jsonResponse({
          registration_mode: "open", team_name: "Test Crew", public_application_enabled: true,
          email_enabled: false,
          email_verification_required: false,
          password_reset_mode: "admin",
          oauth_providers: [],
          setup_required: false,
        });
      }
      return jsonResponse({ detail: "not found" }, 404);
    });

    const { router } = renderApp("/setup");
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/login");
    });
  });

  it("shows retryable error on config failure, validates fields in EN/ZH, and navigates to /onboarding on success", async () => {
    let configAttempts = 0;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/im/v1/auth/config")) {
        configAttempts += 1;
        if (configAttempts === 1) {
          return jsonResponse({ detail: "unavailable" }, 503);
        }
        return jsonResponse({
          registration_mode: "invite", team_name: "Test Crew", public_application_enabled: true,
          email_enabled: false,
          email_verification_required: false,
          password_reset_mode: "admin",
          oauth_providers: [],
          setup_required: true,
        });
      }
      if (url.endsWith("/im/v1/auth/setup")) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        expect(body.username).toBe("root");
        expect(body.display_name).toBe("Root Admin");
        expect(body.team_name).toBe("root的团队");
        return jsonResponse(
          {
            access_token: "acc-admin-1",
            user: {
              id: "u_admin",
              username: "root",
              display_name: "Root Admin",
              owner_id: "u_admin",
              locale: "zh",
              default_entry_node_id: null,
              owned_node_ids: [],
              created_at: "2026-12-09T00:00:00Z",
              membership_status: "active",
              team_role: "admin" as const, is_company_admin: true,
            },
          },
          201,
        );
      }
      return jsonResponse({ detail: "not found" }, 404);
    });

    const { router } = renderApp("/setup");
    expect(await screen.findByText("Could not verify instance setup status. Try again.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    const usernameInput = await screen.findByLabelText(/Admin username/i);
    const displayNameInput = screen.getByLabelText(/Display name/i);
    const passwordInput = screen.getByLabelText(/^Password/i);

    // Invalid input produces inline feedback without firing POST /im/v1/auth/setup.
    fireEvent.change(usernameInput, { target: { value: "system" } });
    fireEvent.change(passwordInput, { target: { value: "short" } });
    fireEvent.click(screen.getByRole("button", { name: "Create administrator" }));
    expect(await screen.findByText("Choose a different username.")).toBeInTheDocument();
    expect(screen.getByText("Password must be at least 8 characters.")).toBeInTheDocument();

    // Language switch updates copy immediately while keeping user values.
    await act(async () => {
      await i18n.changeLanguage("zh");
    });
    expect(screen.getByRole("heading", { name: "初始化 Crewden" })).toBeInTheDocument();

    fireEvent.change(usernameInput, { target: { value: "root" } });
    fireEvent.change(displayNameInput, { target: { value: "Root Admin" } });
    fireEvent.change(passwordInput, { target: { value: "strong-password-123" } });
    fireEvent.click(screen.getByRole("button", { name: "创建管理员" }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/onboarding");
    });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/im/v1/auth/setup"),
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("handles 409 setup_already_completed by clearing setup_required cache and allowing direct navigation to /login", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/im/v1/auth/config")) {
        return jsonResponse({
          registration_mode: "open", team_name: "Test Crew", public_application_enabled: true,
          email_enabled: false,
          email_verification_required: false,
          password_reset_mode: "admin",
          oauth_providers: [],
          setup_required: true,
        });
      }
      if (url.endsWith("/im/v1/auth/setup")) {
        return jsonResponse(
          { detail: { code: "setup_already_completed", message: "initial setup already completed" } },
          409,
        );
      }
      return jsonResponse({ detail: "not found" }, 404);
    });

    const { router } = renderApp("/setup");
    fireEvent.change(await screen.findByLabelText(/Admin username/i), { target: { value: "root" } });
    fireEvent.change(screen.getByLabelText(/^Password/i), { target: { value: "strong-password-123" } });
    fireEvent.click(screen.getByRole("button", { name: "Create administrator" }));

    expect(
      await screen.findByText("This instance already has an administrator. Sign in with your account to continue."),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("link", { name: "Go to sign in" }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/login");
    });
    expect(await screen.findByRole("heading", { name: "Sign in to Test Crew" })).toBeInTheDocument();
  });

  it("renders localized cooldown feedback (not raw i18n keys) when setup returns 429", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/im/v1/auth/config")) {
        return jsonResponse({
          registration_mode: "open", team_name: "Test Crew", public_application_enabled: true,
          email_enabled: false,
          email_verification_required: false,
          password_reset_mode: "admin",
          oauth_providers: [],
          setup_required: true,
        });
      }
      if (url.endsWith("/im/v1/auth/setup")) {
        return new Response(JSON.stringify({ detail: "temporarily rate limited" }), {
          status: 429,
          headers: { "content-type": "application/json", "Retry-After": "12" },
        });
      }
      return jsonResponse({ detail: "not found" }, 404);
    });

    renderApp("/setup");
    fireEvent.change(await screen.findByLabelText(/Admin username/i), { target: { value: "root" } });
    fireEvent.change(screen.getByLabelText(/^Password/i), { target: { value: "strong-password-123" } });
    fireEvent.click(screen.getByRole("button", { name: "Create administrator" }));

    expect(await screen.findByText(/Too many requests\. Try again in 12 seconds\./)).toBeInTheDocument();
    expect(screen.queryByText(/auth\.common\.retryIn|company\.cooldown/)).not.toBeInTheDocument();
  });
});
