import { StrictMode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n";
import * as chatApi from "../chat/chat-api";
import * as contactsApi from "../chat/contacts-api";
import { ChatWorkspacePage } from "../chat/chat-workspace-page";
import * as authApi from "./auth-api";
import * as authSession from "./auth-session";
import { useAuthStore } from "./auth-store";
import { OAuthCompletePage, resetPendingOAuthExchangeForTest } from "./oauth-complete-page";
import { RegisterPage } from "./register-page";
import * as useAuthConfigMod from "./use-auth-config";

function makeClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

describe("Contextual shared-agent invite landing & direct-chat handoff", () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    resetPendingOAuthExchangeForTest();
    window.localStorage.setItem("im_locale", "zh");
    await i18n.changeLanguage("zh");
    useAuthStore.setState({ accessToken: null, user: null, sessionMode: "online" });
    vi.spyOn(useAuthConfigMod, "useAuthConfig").mockReturnValue({
      config: {
        registration_mode: "invite",
        email_enabled: false,
        email_verification_required: false,
        password_reset_mode: "admin",
        oauth_providers: ["google"],
        setup_required: false,
        solo_mode: true,
        team_name: "星火小队",
        public_application_enabled: false,
      },
      loading: false,
      error: false,
      retry: vi.fn(),
    });
  });

  afterEach(() => {
    window.history.replaceState(null, "", "/");
    vi.clearAllMocks();
  });

  it("shows public agent signature preview on /register and lands directly in 1v1 DM after registration", async () => {
    const previewSpy = vi.spyOn(authApi, "previewInvite").mockResolvedValue({
      valid: true,
      team_name: "星火小队",
      inviter_display_name: "陈哲杰",
      agent: {
        agent_id: "code-reviewer",
        display_name: "代码审查官",
        signature: "专注 PR 架构审查",
        avatar_variant: 3,
      },
    });
    vi.spyOn(authSession, "register").mockImplementation(async () => {
      useAuthStore.setState({
        accessToken: "tok-new",
        user: {
          id: "u-new",
          username: "linxiaoyu",
          display_name: "林小雨",
          membership_status: "active",
          team_role: "member",
        } as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>,
      });
      return {} as Awaited<ReturnType<typeof authSession.register>>;
    });
    const createConvSpy = vi.spyOn(chatApi, "createConversation").mockResolvedValue({
      id: "conv-agent-1",
    } as Awaited<ReturnType<typeof chatApi.createConversation>>);

    const client = makeClient();
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/register?invite=crw_8f2a&agent=code-reviewer"]}>
          <Routes>
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/chat/:conversationId" element={<div data-testid="landed-dm">DM Landed</div>} />
            <Route path="/chat" element={<div data-testid="landed-chat">Chat Home</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const preview = await screen.findByTestId("register-shared-agent-preview");
    expect(previewSpy).toHaveBeenCalledWith("crw_8f2a", "code-reviewer");
    expect(preview).toHaveTextContent("代码审查官");
    expect(preview).toHaveTextContent("专注 PR 架构审查");

    fireEvent.change(screen.getByLabelText(/用户名|Username/), { target: { value: "linxiaoyu" } });
    fireEvent.change(screen.getByLabelText(/^密码$|^Password$/), { target: { value: "Password123!" } });
    fireEvent.click(screen.getByRole("button", { name: /加入|注册|Create/ }));

    expect(await screen.findByTestId("landed-dm")).toBeInTheDocument();
    expect(createConvSpy).toHaveBeenCalledWith({
      type: "direct",
      title: "代码审查官",
      participants: [{ type: "agent", id: "code-reviewer" }],
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["chat", "conversations"] });
  });

  it("falls back safely to /chat when createConversation fails (e.g., agent revoked mid-registration)", async () => {
    vi.spyOn(authApi, "previewInvite").mockResolvedValue({
      valid: true,
      team_name: "星火小队",
      agent: { agent_id: "revoked-agent", display_name: "已撤回助手", avatar_variant: null },
    });
    vi.spyOn(authSession, "register").mockImplementation(async () => {
      useAuthStore.setState({
        accessToken: "tok-new",
        user: {
          id: "u-new",
          username: "linxiaoyu",
          display_name: "林小雨",
          membership_status: "active",
          team_role: "member",
        } as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>,
      });
      return {} as Awaited<ReturnType<typeof authSession.register>>;
    });
    vi.spyOn(chatApi, "createConversation").mockRejectedValue(new Error("403 forbidden"));

    render(
      <QueryClientProvider client={makeClient()}>
        <MemoryRouter initialEntries={["/register?invite=crw_8f2a&agent=revoked-agent"]}>
          <Routes>
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/chat" element={<div data-testid="fallback-chat">Fallback Chat</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByTestId("register-shared-agent-preview");
    fireEvent.change(screen.getByLabelText(/用户名|Username/), { target: { value: "linxiaoyu" } });
    fireEvent.change(screen.getByLabelText(/^密码$|^Password$/), { target: { value: "Password123!" } });
    fireEvent.click(screen.getByRole("button", { name: /加入|注册|Create/ }));

    expect(await screen.findByTestId("fallback-chat")).toBeInTheDocument();
  });

  it("exempts /chat?openAgent= from the new-user /onboarding redirect in OAuthCompletePage", async () => {
    vi.spyOn(authSession, "completeOAuthExchange").mockResolvedValue({
      user: { id: "u-oauth", membership_status: "active", team_role: "member" },
      is_new_user: true,
      return_to: "/chat?openAgent=code-reviewer",
    } as Awaited<ReturnType<typeof authSession.completeOAuthExchange>>);

    window.history.replaceState(null, "", "/oauth/complete#code=oauth-1&return_to=%2Fchat%3FopenAgent%3Dcode-reviewer");

    render(
      <MemoryRouter initialEntries={["/oauth/complete"]}>
        <Routes>
          <Route path="/oauth/complete" element={<OAuthCompletePage />} />
          <Route path="/chat" element={<div data-testid="oauth-chat-handoff">Chat Handoff</div>} />
          <Route path="/onboarding" element={<div data-testid="oauth-onboarding">Onboarding</div>} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("oauth-chat-handoff")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("oauth-onboarding")).not.toBeInTheDocument();
  });

  it("consumes /chat?openAgent= inside React StrictMode without short-circuiting and falls back cleanly when agent is invisible", async () => {
    useAuthStore.setState({
      accessToken: "tok-oauth",
      sessionMode: "online",
      user: {
        id: "u-oauth",
        username: "linxiaoyu",
        display_name: "林小雨",
        membership_status: "active",
        team_role: "member",
      } as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>,
    });

    vi.spyOn(chatApi, "listConversations").mockResolvedValue([]);
    const contactsSpy = vi.spyOn(contactsApi, "listContacts").mockResolvedValue([
      {
        kind: "agent",
        id: "code-reviewer",
        agent_id: "code-reviewer",
        user_id: "u-agent-1",
        display_name: "代码审查官",
      } as unknown as contactsApi.Contact,
    ]);
    const createConvSpy = vi.spyOn(chatApi, "createConversation").mockResolvedValue({
      id: "conv-oauth-dm",
    } as Awaited<ReturnType<typeof chatApi.createConversation>>);

    function LocationSpy() {
      const loc = useLocation();
      return <div data-testid="chat-loc">{`${loc.pathname}${loc.search}`}</div>;
    }

    const client = makeClient();
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");
    const first = render(
      <StrictMode>
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={["/chat?openAgent=code-reviewer"]}>
            <LocationSpy />
            <Routes>
              <Route path="/chat" element={<ChatWorkspacePage />} />
              <Route path="/chat/:conversationId" element={<div data-testid="strict-dm-landed">DM Landed</div>} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </StrictMode>,
    );

    expect(await screen.findByTestId("strict-dm-landed")).toBeInTheDocument();
    expect(contactsSpy).toHaveBeenCalledWith("", "agent", expect.any(AbortSignal));
    expect(createConvSpy).toHaveBeenCalledWith({
      type: "direct",
      title: "代码审查官",
      participants: [{ type: "agent", id: "code-reviewer" }],
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["chat", "conversations"] });
    first.unmount();

    // Invisible / revoked agent falls back cleanly to /chat with query cleared
    contactsSpy.mockResolvedValue([]);
    render(
      <StrictMode>
        <QueryClientProvider client={makeClient()}>
          <MemoryRouter initialEntries={["/chat?openAgent=revoked-agent"]}>
            <LocationSpy />
            <Routes>
              <Route path="/chat" element={<ChatWorkspacePage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </StrictMode>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("chat-loc")).toHaveTextContent(/^\/chat$/);
    });
  });
});
