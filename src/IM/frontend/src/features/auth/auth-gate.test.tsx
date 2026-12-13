import { testAuthUser } from "../../test/auth-user";
import { useEffect } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryRouter, RouterProvider } from "react-router-dom";

import { AUTH_STORAGE_KEY, useAuthStore } from "./auth-store";
import { LoginPage } from "./login-page";
import { RequireAuth } from "./require-auth";
import { DEFAULT_AUTH_CONFIG, setAuthConfigCacheForTest } from "./use-auth-config";

const SAMPLE_USER = testAuthUser("user-7", "alex", "Alex");

function ProtectedHello() {
  return <div data-testid="protected">welcome alex</div>;
}

function renderAt(initialPath: string) {
  const router = createMemoryRouter(
    [
      { path: "/login", element: <LoginPage /> },
      {
        path: "/",
        element: (
          <RequireAuth>
            <ProtectedHello />
          </RequireAuth>
        )
      },
      {
        path: "/chat",
        element: (
          <RequireAuth>
            <ProtectedHello />
          </RequireAuth>
        )
      },
      {
        path: "/chat/:conversationId",
        element: (
          <RequireAuth>
            <ProtectedHello />
          </RequireAuth>
        )
      }
    ],
    { initialEntries: [initialPath] }
  );
  return render(<RouterProvider router={router} />);
}

describe("auth gate", () => {
  const originalLocks = Object.getOwnPropertyDescriptor(window.navigator, "locks");

  beforeEach(() => {
    localStorage.clear();
    setAuthConfigCacheForTest(DEFAULT_AUTH_CONFIG);
    useAuthStore.getState().clear();
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify(SAMPLE_USER), { status: 200 }));
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalLocks) Object.defineProperty(window.navigator, "locks", originalLocks);
    vi.restoreAllMocks();
    setAuthConfigCacheForTest(null);
    localStorage.clear();
  });

  it("restores a cookie session opened directly at login and enters chat", async () => {
    useAuthStore.setState({ hydrated: false });
    vi.mocked(fetch).mockImplementation(async (url) => new Response(JSON.stringify(
      String(url).endsWith("/refresh") ? { access_token: "restored", user: SAMPLE_USER } : SAMPLE_USER
    ), { status: 200 }));
    renderAt("/login");
    expect(await screen.findByTestId("protected")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /welcome back/i })).not.toBeInTheDocument();
  });

  it("uses the user just verified by cookie restoration without a second identity request", async () => {
    useAuthStore.setState({hydrated:false});
    vi.mocked(fetch).mockImplementation(async url => String(url).endsWith('/refresh')
      ? new Response(JSON.stringify({access_token:'restored',user:SAMPLE_USER}),{status:200})
      : new Response('',{status:503}));
    renderAt('/chat');
    expect(await screen.findByTestId('protected')).toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.some(([url])=>String(url).endsWith('/auth/me'))).toBe(false);
  });

  it("retries a temporary restoration failure without asking for a password", async () => {
    useAuthStore.setState({ hydrated: false });
    vi.mocked(fetch).mockResolvedValueOnce(new Response("", { status: 503 }));
    renderAt("/login");
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByLabelText(/^password/i)).not.toBeInTheDocument();
    vi.mocked(fetch).mockImplementation(async (url) => new Response(JSON.stringify(
      String(url).endsWith("/refresh") ? { access_token: "restored", user: SAMPLE_USER } : SAMPLE_USER
    ), { status: 200 }));
    await userEvent.click(screen.getByRole("button"));
    expect(await screen.findByTestId("protected")).toBeInTheDocument();
  });

  it("shows the password form after an explicit logout even with a loaded session", async () => {
    useAuthStore.getState().setSession({ access_token: "loaded", user: SAMPLE_USER });
    const router = createMemoryRouter(
      [{ path: "/login", element: <LoginPage /> }, { path: "/chat", element: <ProtectedHello /> }],
      { initialEntries: [{ pathname: "/login", state: { signOut: true } }] },
    );
    render(<RouterProvider router={router} />);
    expect(await screen.findByRole("heading", { name: /welcome back/i })).toBeInTheDocument();
    await waitFor(() => expect(useAuthStore.getState().user).toBeNull());
    expect(router.state.location.pathname).toBe("/login");
  });

  it("does not replay logout when the account provider remounts on the next login", async () => {
    const calls: string[] = [];
    vi.mocked(fetch).mockImplementation(async url => {
      calls.push(String(url));
      if (String(url).endsWith("/login")) return Response.json({ access_token: "new", user: SAMPLE_USER });
      if (String(url).endsWith("/config")) return Response.json(DEFAULT_AUTH_CONFIG);
      return Response.json({ ok: true });
    });
    useAuthStore.getState().setSession({ access_token: "loaded", user: SAMPLE_USER });
    const router = createMemoryRouter([
      { path: "/login", element: <LoginPage /> },
      { path: "/chat", element: <RequireAuth><ProtectedHello /></RequireAuth> },
    ], { initialEntries: [{ pathname: "/login", state: { signOut: true } }] });
    function AccountRouter() {
      const id = useAuthStore(s => s.user?.id);
      return <RouterProvider key={id ?? ""} router={router} />;
    }
    render(<AccountRouter />);
    await waitFor(() => expect(calls.some(url => url.endsWith("/logout"))).toBe(true));
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/^username/i), "alex");
    await user.type(screen.getByLabelText(/^password/i), "valid-password");
    await user.click(screen.getByRole("button", {name: /^(sign in|log in)$/i}));
    expect(await screen.findByTestId("protected")).toBeVisible();
    expect(useAuthStore.getState().user?.id).toBe(SAMPLE_USER.id);
    expect(calls.filter(url => url.endsWith("/logout"))).toHaveLength(1);
  });

  it("shows the password form when cookie restoration is rejected", async () => {
    useAuthStore.setState({ hydrated: false });
    vi.mocked(fetch).mockResolvedValue(new Response("", { status: 401 }));
    renderAt("/login");
    expect(await screen.findByRole("heading", { name: /welcome back/i })).toBeInTheDocument();
  });

  it("redirects to /login when unauthenticated", async () => {
    renderAt("/chat");
    expect(await screen.findByRole("heading", { name: /welcome back/i })).toBeInTheDocument();
    expect(screen.queryByTestId("protected")).not.toBeInTheDocument();
  });

  it("renders protected children when authenticated", async () => {
    useAuthStore.getState().setSession({
      access_token: "tok",
      user: SAMPLE_USER
    });
    renderAt("/chat");
    expect(await screen.findByTestId("protected")).toBeInTheDocument();
  });

  it("keeps a failed cookie restore retryable without losing the protected deep link", async () => {
    useAuthStore.setState({ hydrated: false });
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: "restored", user: SAMPLE_USER })))
      .mockResolvedValueOnce(new Response(JSON.stringify(SAMPLE_USER)));
    renderAt("/chat/conversation-1?focus=yes#message");
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /welcome back/i })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /refresh/i }));
    expect(await screen.findByTestId("protected")).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/auth/refresh"))).toHaveLength(2);
  });

  it("logs in via POST /im/v1/auth/login and stores session", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({
        access_token: "tok-new",
        user: SAMPLE_USER
      })
    );

    renderAt("/login");

    await userEvent.type(screen.getByLabelText(/username/i), "alex");
    await userEvent.type(screen.getByLabelText(/^password$/i), "secret");
    await userEvent.click(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() => {
      expect(useAuthStore.getState().accessToken).toBe("tok-new");
    });
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/auth/login"))).toHaveLength(1);
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain("/im/v1/auth/login");
    expect(localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull();
  });

  it("shows inline error on 401 login response", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({ detail: "invalid credentials" }, { status: 401 })
    );

    renderAt("/login");

    await userEvent.type(screen.getByLabelText(/username/i), "alex");
    await userEvent.type(screen.getByLabelText(/^password$/i), "wrong");
    await userEvent.click(screen.getByRole("button", { name: /sign in/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/username or password/i);
    expect(useAuthStore.getState().accessToken).toBeNull();
  });

  it("returns to the full protected path, query, and hash after login", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({
        access_token: "tok-new",
        user: SAMPLE_USER
      })
    );

    const router = createMemoryRouter(
      [
        { path: "/login", element: <LoginPage /> },
        {
          path: "/chat/:conversationId",
          element: (
            <RequireAuth>
              <ProtectedHello />
            </RequireAuth>
          )
        }
      ],
      { initialEntries: ["/chat/conversation-1?message_id=message-7#focus"] }
    );
    render(<RouterProvider router={router} />);

    await screen.findByRole("heading", { name: /welcome back/i });
    await userEvent.type(screen.getByLabelText(/username/i), "alex");
    await userEvent.type(screen.getByLabelText(/^password$/i), "secret12");
    await userEvent.click(screen.getByRole("button", { name: /sign in/i }));

    expect(await screen.findByTestId("protected")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/chat/conversation-1");
    expect(router.state.location.search).toBe("?message_id=message-7");
    expect(router.state.location.hash).toBe("#focus");
  });

  it("renders the login form on cleartext HTTP when navigator.locks is undefined", async () => {
    Object.defineProperty(window.navigator, "locks", { configurable: true, value: undefined });
    useAuthStore.setState({ hydrated: false, hydrationError: false, user: null, accessToken: null });
    vi.mocked(fetch).mockResolvedValue(new Response("", { status: 401 }));

    renderAt("/login");

    expect(await screen.findByRole("heading", { name: /welcome back/i })).toBeInTheDocument();
    expect(screen.queryByText(/restoring/i)).not.toBeInTheDocument();
  });

  it("falls through to the login form when another frozen tab holds the session lock", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    Object.defineProperty(window.navigator, "locks", {
      configurable: true,
      value: { request: () => new Promise(() => {}) }
    });
    useAuthStore.setState({ hydrated: false, hydrationError: false, user: null, accessToken: null });
    vi.mocked(fetch).mockResolvedValue(new Response("", { status: 401 }));

    renderAt("/login");
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.queryByLabelText(/^password$/i)).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000);
    });

    expect(await screen.findByLabelText(/^password$/i)).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows a retryable alert instead of a blank screen when /auth/me hangs on a protected route", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    useAuthStore.getState().setSession({ access_token: "tok", user: SAMPLE_USER });
    vi.mocked(fetch).mockImplementation(() => new Promise(() => {}));

    renderAt("/chat");
    expect(screen.queryByTestId("protected")).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /refresh/i })).toBeInTheDocument();
  });

  it("keeps protected children mounted without unmount/remount across offline_cached -> online recovery", async () => {
    let mountCount = 0;
    let unmountCount = 0;
    function LifecycleProbe() {
      useEffect(() => {
        mountCount += 1;
        return () => {
          unmountCount += 1;
        };
      }, []);
      return <div data-testid="continuous-shell">continuous</div>;
    }

    useAuthStore.setState({
      user: SAMPLE_USER,
      accessToken: null,
      hydrated: true,
      hydrationError: false,
      sessionMode: "offline_cached",
      verifiedAt: null,
    });

    const router = createMemoryRouter(
      [{ path: "/chat", element: <RequireAuth><LifecycleProbe /></RequireAuth> }],
      { initialEntries: ["/chat"] },
    );
    render(<RouterProvider router={router} />);
    expect(screen.getByTestId("continuous-shell")).toBeInTheDocument();
    expect(mountCount).toBe(1);
    expect(unmountCount).toBe(0);

    // Background refresh succeeds -> setSession(session, true) upgrades to online without unmounting.
    act(() => {
      useAuthStore.getState().setSession({ access_token: "fresh-online", user: SAMPLE_USER }, true);
    });
    expect(screen.getByTestId("continuous-shell")).toBeInTheDocument();
    expect(mountCount).toBe(1);
    expect(unmountCount).toBe(0);
  });
});
