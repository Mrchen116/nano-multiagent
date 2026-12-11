import { testAuthUser } from "../../test/auth-user";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryRouter, MemoryRouter, Navigate, RouterProvider } from "react-router-dom";

import { setLanguage } from "../../i18n";
import { LoginPage } from "./login-page";
import { RegisterPage } from "./register-page";
import * as authApi from "./auth-api";
import { AUTH_STORAGE_KEY, useAuthStore } from "./auth-store";
import { DEFAULT_AUTH_CONFIG, setAuthConfigCacheForTest } from "./use-auth-config";

const SAMPLE_USER = testAuthUser("user-9", "poppy", "Poppy");

function renderPage(page: "login" | "register") {
  return render(
    <MemoryRouter>{page === "login" ? <LoginPage /> : <RegisterPage />}</MemoryRouter>
  );
}

function authResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

describe("auth form experience", () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage("en");
    setAuthConfigCacheForTest({...DEFAULT_AUTH_CONFIG,team_name:"Test Crew",public_application_enabled:true});
    vi.spyOn(authApi, "getAuthConfig").mockResolvedValue({...DEFAULT_AUTH_CONFIG,team_name:"Test Crew",public_application_enabled:true});
    useAuthStore.getState().clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setAuthConfigCacheForTest(null);
    localStorage.clear();
  });

  it("keeps locally invalid registration input off the network and focuses the first error", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    renderPage("register");

    await userEvent.click(screen.getByRole("button", { name: "Submit application" }));

    const username = screen.getByRole("textbox", { name: /username/i });
    const password = screen.getByLabelText(/^password/i);
    expect(fetchMock).not.toHaveBeenCalled();
    await waitFor(() => expect(username).toHaveFocus());
    expect(username).toHaveAttribute("aria-invalid", "true");
    expect(password).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Enter your username.")).toBeInTheDocument();
    expect(screen.getByText("Enter your password.")).toBeInTheDocument();

    await userEvent.type(username, "poppy");
    expect(username).toHaveAttribute("aria-invalid", "false");
    expect(screen.queryByText("Enter your username.")).not.toBeInTheDocument();
    expect(screen.getByText("Enter your password.")).toBeInTheDocument();

    await userEvent.type(password, "1234");
    await userEvent.click(screen.getByRole("button", { name: "Submit application" }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(password).toHaveFocus();
    expect(screen.getByText("Password must be at least 8 characters.")).toBeInTheDocument();
  });

  it("uses the server's Unicode character limits without truncating valid input", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    renderPage("register");
    const username = screen.getByRole("textbox", { name: /username/i });
    const password = screen.getByLabelText(/^password/i);
    const emojiUsername = "😀".repeat(33);

    await userEvent.type(username, emojiUsername);
    await userEvent.type(password, "😀".repeat(4));
    expect(username).toHaveValue(emojiUsername);
    await userEvent.click(screen.getByRole("button", { name: "Submit application" }));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(password).toHaveFocus();
    expect(screen.getByText("Password must be at least 8 characters.")).toBeInTheDocument();
  });

  it.each(["x".repeat(73), "中".repeat(25)])("rejects oversized UTF-8 registration passwords locally: %s", async (value) => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    renderPage("register");
    await userEvent.type(screen.getByRole("textbox", { name: /username/i }), "poppy");
    const password = screen.getByLabelText(/^password/i);
    await userEvent.type(password, value);
    await userEvent.click(screen.getByRole("button", { name: "Submit application" }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(password).toHaveFocus();
    expect(password).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText(/Shorten it to at most 72 bytes/)).toBeInTheDocument();
  });

  it.each(["x".repeat(72), "中".repeat(24)])("allows registration at the UTF-8 limit: %s", async (value) => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(authResponse(201, { access_token: "new", user: SAMPLE_USER }));
    renderPage("register");
    await userEvent.type(screen.getByRole("textbox", { name: /username/i }), "poppy");
    await userEvent.type(screen.getByLabelText(/^password/i), value);
    await userEvent.click(screen.getByRole("button", { name: "Submit application" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  });

  it("keeps an empty login off the network and explains both required fields", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    renderPage("login");

    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Username" })).toHaveFocus();
    expect(screen.getByText("Enter your username.")).toBeInTheDocument();
    expect(screen.getByText("Enter your password.")).toBeInTheDocument();
  });

  it("explains the password rule and can reveal the value without changing it", async () => {
    renderPage("register");
    const password = screen.getByLabelText(/^password/i);

    expect(screen.getByText("At least 8 characters.")).toBeInTheDocument();
    await userEvent.type(password, "secret12");
    await userEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(password).toHaveAttribute("type", "text");
    expect(password).toHaveValue("secret12");

    await userEvent.click(screen.getByRole("button", { name: "Hide password" }));
    expect(password).toHaveAttribute("type", "password");
    expect(password).toHaveValue("secret12");
  });

  it("projects a duplicate username onto the field and preserves the other input", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      authResponse(409, { detail: "username already exists" })
    );
    renderPage("register");

    await userEvent.type(screen.getByRole("textbox", { name: /username/i }), "poppy");
    await userEvent.type(screen.getByRole("textbox", { name: /display name/i }), "Poppy");
    await userEvent.type(screen.getByLabelText(/^password/i), "secret12");
    await userEvent.click(screen.getByRole("button", { name: "Submit application" }));

    const username = await screen.findByRole("textbox", { name: /username/i });
    expect(username).toHaveAttribute("aria-invalid", "true");
    await waitFor(() => expect(username).toHaveFocus());
    expect(screen.getByText("That username is already taken.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /display name/i })).toHaveValue("Poppy");
  });

  it.each([
    ["password must be at least 8 characters", "Password must be at least 8 characters."],
    ["password must be at most 72 UTF-8 bytes", "Password is too long. Shorten it to at most 72 bytes; non-English characters can use several bytes."]
  ])("projects a correctable server rejection onto its field: %s", async (detail, feedback) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      authResponse(422, { detail })
    );
    renderPage("register");

    await userEvent.type(screen.getByRole("textbox", { name: /username/i }), "poppy");
    await userEvent.type(screen.getByLabelText(/^password/i), "secret12");
    await userEvent.click(screen.getByRole("button", { name: "Submit application" }));

    const password = screen.getByLabelText(/^password/i);
    expect(await screen.findByText(feedback)).toBeInTheDocument();
    expect(password).toHaveAttribute("aria-invalid", "true");
    await waitFor(() => expect(password).toHaveFocus());
    expect(screen.queryByText(detail)).not.toBeInTheDocument();
  });

  it("stores registration and opens personal onboarding", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      authResponse(201, {
        access_token: "tok-new",
        user: { ...SAMPLE_USER, membership_status: "active", account_status: "active", team_role: "member" as const, is_company_admin: false }
      })
    );
    const router = createMemoryRouter(
      [
        { path: "/register", element: <RegisterPage /> },
        { path: "/onboarding", element: <h1>Personal onboarding</h1> },
        { path: "/", element: <Navigate to="/chat" replace /> },
        { path: "/chat", element: <div>Product home</div> }
      ],
      { initialEntries: ["/register"] }
    );
    render(<RouterProvider router={router} />);

    await userEvent.type(screen.getByRole("textbox", { name: /username/i }), "poppy");
    await userEvent.type(screen.getByRole("textbox", { name: /display name/i }), "Poppy");
    await userEvent.type(screen.getByLabelText(/^password/i), "secret12");
    await userEvent.click(screen.getByRole("button", { name: "Submit application" }));

    expect(await screen.findByRole("heading", { name: "Personal onboarding" })).toBeInTheDocument();
    expect(screen.queryByText("Product home")).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/onboarding");
    expect(useAuthStore.getState().accessToken).toBe("tok-new");
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/im/v1/auth/register"),
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          username: "poppy",
          password: "secret12",
          display_name: "Poppy",
          locale: "en"
        })
      })
    );
  });

  it("translates an existing field error without clearing the form", async () => {
    renderPage("register");
    const username = screen.getByRole("textbox", { name: /username/i });
    const password = screen.getByLabelText(/^password/i);
    await userEvent.type(username, "poppy");
    await userEvent.type(password, "1234");
    await userEvent.click(screen.getByRole("button", { name: "Submit application" }));
    expect(screen.getByText("Password must be at least 8 characters.")).toBeInTheDocument();

    const language = screen.getByRole("combobox", { name: "Language" });
    language.focus();
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.click(screen.getByRole("option", { name: "简体中文" }));

    expect(screen.getByText("密码至少需要 8 位。")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "用户名" })).toHaveValue("poppy");
    expect(screen.getByLabelText(/^密码/)).toHaveValue("1234");
    expect(screen.getByRole("button", { name: "显示密码" })).toBeInTheDocument();
  });

  it("keeps language available while one request is pending and prevents a duplicate submit", async () => {
    let resolveRequest!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      resolveRequest = resolve;
    });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockReturnValue(pending);
    renderPage("register");

    await userEvent.type(screen.getByRole("textbox", { name: /username/i }), "poppy");
    await userEvent.type(screen.getByLabelText(/^password/i), "secret12");
    const submit = screen.getByRole("button", { name: "Submit application" });
    await userEvent.dblClick(submit);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Creating…" })).toBeDisabled();
    const language = screen.getByRole("combobox", { name: "Language" });
    expect(language).toBeEnabled();

    language.focus();
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.click(screen.getByRole("option", { name: "简体中文" }));
    expect(screen.getByRole("button", { name: "创建中…" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "用户名" })).toHaveValue("poppy");

    resolveRequest(authResponse(503, { detail: "unavailable" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("认证服务暂时不可用");
  });

  it("keeps invalid credentials distinct from a retryable service failure", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(authResponse(401, { detail: "invalid credentials" }))
      .mockResolvedValueOnce(authResponse(500, { detail: "database path /secret" }));
    renderPage("login");

    const username = screen.getByRole("textbox", { name: /username/i });
    const password = screen.getByLabelText(/^password/i);
    await userEvent.type(username, "alex");
    await userEvent.type(password, "wrongpass");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const invalid = await screen.findByRole("alert");
    expect(invalid).toHaveTextContent("username or password is incorrect");
    expect(username.closest("form")).toHaveAttribute("aria-describedby", invalid.id);
    expect(invalid.id).toBe("auth-feedback");

    await userEvent.type(password, "2");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("temporarily unavailable");
    });
    expect(screen.queryByText(/database path|secret/i)).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(username).toHaveValue("alex");
  });

  it("keeps account navigation explicit and preserves a binding destination when switching to sign in", async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(authResponse(200, { access_token: 'logged-in', user: SAMPLE_USER }));
    const from = '/bind/confirm?token=example#confirm';
    const router = createMemoryRouter([
      { path: '/register', element: <RegisterPage /> },
      { path: '/login', element: <LoginPage /> },
      { path: '/bind/confirm', element: <h1>Confirm computer</h1> },
    ], { initialEntries: [{ pathname: '/register', state: { from } }] });
    render(<RouterProvider router={router} />);
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Crewden home' })).toHaveAttribute('href', '/about');
    await userEvent.click(screen.getByRole('link', { name: 'Sign in' }));
    expect(router.state.location.state).toEqual({ from });
    await userEvent.type(screen.getByLabelText('Username', { exact: true }), 'poppy');
    await userEvent.type(screen.getByLabelText('Password', { exact: true }), 'secret12');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'Confirm computer' })).toBeInTheDocument();
    expect(router.state.location.pathname + router.state.location.search + router.state.location.hash).toBe(from);
  });

});
