import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as clipboard from "../../clipboard";
import * as desktopApi from "../../desktop/desktop-api";
import * as desktopContext from "../../desktop/desktop-context";
import { i18n } from "../../i18n";
import * as authApi from "../auth/auth-api";
import * as authFetch from "../auth/auth-fetch";
import { useAuthStore } from "../auth/auth-store";
import * as agentApi from "../settings/agents/im-agent-config-api";
import * as personalAgentEntry from "../settings/agents/personal-agent-entry";
import { SoloTeamInviteDialog } from "./solo-team-invite-dialog";

function makeClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function setSoloUser(overrides: Partial<NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>> = {}) {
  useAuthStore.setState({
    accessToken: "tok-1",
    sessionMode: "online",
    user: {
      id: "u-owner",
      username: "owner",
      display_name: "陈哲杰",
      owner_id: "owner-1",
      membership_status: "active",
      team_role: "owner",
      is_company_admin: true,
      team: {
        name: "陈哲杰的小团队",
        active_member_count: 1,
        invite_enabled: false,
        public_application_enabled: false,
        pending_request_count: 0,
      },
      ...overrides,
    } as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>,
  });
}

function renderDialog(props: { open?: boolean; contextAgentId?: string | null; onClose?: () => void } = {}) {
  const client = makeClient();
  const onClose = props.onClose ?? vi.fn();
  return {
    onClose,
    ...render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <SoloTeamInviteDialog
            open={props.open ?? true}
            contextAgentId={props.contextAgentId ?? null}
            onClose={onClose}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  };
}

describe("SoloTeamInviteDialog", () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.setItem("im_locale", "zh");
    await i18n.changeLanguage("zh");
    setSoloUser();
    vi.spyOn(desktopContext, "isDesktopClient").mockReturnValue(true);
    vi.spyOn(desktopContext, "isDesktopSoloMode").mockReturnValue(true);
    vi.spyOn(clipboard, "copyText").mockResolvedValue(true);
    vi.spyOn(authApi, "getMe").mockImplementation(async () => useAuthStore.getState().user!);
    vi.spyOn(personalAgentEntry, "usePersonalAgentEntry").mockReturnValue({
      data: { binding: { agent_id: "pa-baobao", display_name: "宝宝", status: "active" } },
    } as ReturnType<typeof personalAgentEntry.usePersonalAgentEntry>);
    vi.spyOn(agentApi, "listAgentSummaries").mockResolvedValue([
      { agent_id: "pa-baobao", display_name: "宝宝", collaboration_scope: "owner_only", node_status: "online" },
      { agent_id: "code-reviewer", display_name: "代码审查官", collaboration_scope: "owner_only", signature: "PR 审查", node_status: "online" },
      { agent_id: "release-bot", display_name: "项目发布官", collaboration_scope: "project", signature: "发版值守", node_status: "online" },
      { agent_id: "weekly-report", display_name: "周报助手", collaboration_scope: "team", signature: "周报汇总", node_status: "online" },
    ] as unknown as Awaited<ReturnType<typeof agentApi.listAgentSummaries>>);
    vi.spyOn(agentApi, "getAgentConfig").mockImplementation(async (agentId) => ({
      agent_id: agentId,
      profile_version: 2,
      display_name: agentId === "code-reviewer" ? "代码审查官" : "项目发布官",
      description: "",
      features: {},
      heartbeat: undefined,
      skills: [],
      tool_allowlist: [],
      collaboration_scope: agentId === "release-bot" ? "project" : "owner_only",
      default_model: null,
      model_fallbacks: [],
      reasoning_effort: null,
      approval_mode: null,
      worker_policy: null,
    } as unknown as agentApi.AgentConfig));
    vi.spyOn(agentApi, "updateAgentConfig").mockResolvedValue({} as agentApi.AgentConfig);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("shows Tailscale/LAN two-segment picker above CTA, handles HTTP 200 tailscale_error soft-failure & retry without losing input, and upgrades only checked agents", async () => {
    let networkState: desktopApi.DesktopSoloNetworkStatus = {
      lan_enabled: false,
      lan_origins: [],
      primary_lan_origin: null,
      tailscale_installed: true,
      tailscale_running: true,
      tailscale_enabled: false,
      tailscale_dns_name: "mac.tail.ts.net",
      tailscale_origin: "https://mac.tail.ts.net",
      tailscale_error: null,
      active_share_origin: null,
    };
    let hostingState: authApi.SoloTeamHostingState = {
      invite_enabled: false,
      team_hosting_enabled: false,
      invite_id: null,
      invite_code: null,
      invite_url: null,
      created_at: null,
    };
    vi.spyOn(desktopApi, "getDesktopSoloNetwork").mockImplementation(async () => networkState);
    vi.spyOn(authApi, "getSoloTeamHosting").mockImplementation(async () => hostingState);
    const sendImSpy = vi.spyOn(authFetch, "sendImJson").mockImplementation(async () => {
      const current = useAuthStore.getState().user!;
      useAuthStore.getState().replaceUser({
        ...current,
        team: { ...current.team!, name: "星火小队" },
      });
      return { name: "星火小队", public_application_enabled: false };
    });
    const netSpy = vi.spyOn(desktopApi, "updateDesktopSoloNetwork")
      // First call returns HTTP 200 soft failure!
      .mockImplementationOnce(async () => ({
        ...networkState,
        tailscale_origin: null,
        tailscale_error: "Tailscale port 443 busy",
        active_share_origin: null,
      }))
      // Second call succeeds!
      .mockImplementationOnce(async () => {
        networkState = {
          ...networkState,
          tailscale_enabled: true,
          tailscale_error: null,
          active_share_origin: "https://mac.tail.ts.net",
        };
        return networkState;
      });
    const hostingSpy = vi.spyOn(authApi, "updateSoloTeamHosting").mockImplementation(async () => {
      hostingState = {
        invite_enabled: true,
        team_hosting_enabled: true,
        invite_id: "inv-1",
        invite_code: "crw_abc123",
        invite_url: "/register?invite=crw_abc123",
        created_at: 1,
      };
      return hostingState;
    });

    renderDialog();

    // PA is excluded; 3 digital employees appear with honest 3-state badges
    await screen.findByTestId("solo-invite-agent-code-reviewer");
    expect(screen.queryByTestId("solo-invite-agent-pa-baobao")).not.toBeInTheDocument();
    expect(screen.getByText("当前：项目级")).toBeInTheDocument();
    expect(screen.getByText("已团队公开")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Tailscale 跨网" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "局域网" })).toHaveAttribute("aria-checked", "false");

    // Edit team name & check ONLY the private digital employee -> widen notice appears
    fireEvent.change(screen.getByLabelText("团队名称"), { target: { value: "星火小队" } });
    fireEvent.click(screen.getByLabelText("代码审查官 设为团队公开"));
    expect(screen.getByTestId("solo-invite-widen-notice")).toBeInTheDocument();

    // Submit -> HTTP 200 soft failure aborts before enabling team hosting and preserves input!
    fireEvent.click(screen.getByTestId("solo-invite-primary-btn"));
    await screen.findByText("Tailscale port 443 busy");
    expect(hostingSpy).not.toHaveBeenCalled();
    expect(screen.getByLabelText("团队名称")).toHaveValue("星火小队");
    expect(screen.getByLabelText("代码审查官 设为团队公开")).toBeChecked();

    // Retry succeeds: enables Tailscale, enables hosting, upgrades ONLY code-reviewer (not project release-bot)
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByTestId("solo-invite-message-preview");
    expect(sendImSpy).toHaveBeenCalled();
    expect(netSpy).toHaveBeenCalledTimes(2);
    expect(hostingSpy).toHaveBeenCalledWith({ invite_enabled: true });
    expect(agentApi.updateAgentConfig).toHaveBeenCalledTimes(1);
    expect(agentApi.updateAgentConfig).toHaveBeenCalledWith(
      "code-reviewer",
      expect.objectContaining({ collaboration_scope: "team", confirm_scope_widen: true }),
    );
    expect(screen.getByTestId("solo-invite-message-preview").textContent).toContain("https://mac.tail.ts.net/register?invite=crw_abc123");
    expect(clipboard.copyText).toHaveBeenCalledWith(expect.stringContaining("https://mac.tail.ts.net/register?invite=crw_abc123"));
  });

  it("shows neutral LAN copy without Wi-Fi/regretful wording, hides agent list when only PA exists, and falls back to ManualCopy when clipboard fails", async () => {
    vi.spyOn(clipboard, "copyText").mockResolvedValue(false);
    vi.spyOn(agentApi, "listAgentSummaries").mockResolvedValue([
      { agent_id: "pa-baobao", display_name: "宝宝", collaboration_scope: "owner_only", node_status: "online" },
    ] as unknown as Awaited<ReturnType<typeof agentApi.listAgentSummaries>>);
    let networkState: desktopApi.DesktopSoloNetworkStatus = {
      lan_enabled: false,
      lan_origins: [],
      primary_lan_origin: null,
      tailscale_installed: false,
      tailscale_running: false,
      tailscale_enabled: false,
      tailscale_dns_name: null,
      tailscale_origin: null,
      tailscale_error: null,
      active_share_origin: null,
    };
    let hostingState: authApi.SoloTeamHostingState = {
      invite_enabled: false,
      team_hosting_enabled: false,
      invite_id: null,
      invite_code: null,
      invite_url: null,
      created_at: null,
    };
    vi.spyOn(desktopApi, "getDesktopSoloNetwork").mockImplementation(async () => networkState);
    vi.spyOn(desktopApi, "updateDesktopSoloNetwork").mockImplementation(async () => {
      networkState = {
        ...networkState,
        lan_enabled: true,
        lan_origins: ["http://192.168.1.42:18012"],
        primary_lan_origin: "http://192.168.1.42:18012",
        active_share_origin: "http://192.168.1.42:18012",
      };
      return networkState;
    });
    vi.spyOn(authApi, "getSoloTeamHosting").mockImplementation(async () => hostingState);
    vi.spyOn(authApi, "updateSoloTeamHosting").mockImplementation(async () => {
      hostingState = {
        invite_enabled: true,
        team_hosting_enabled: true,
        invite_id: "inv-2",
        invite_code: "crw_lan99",
        invite_url: "/register?invite=crw_lan99",
        created_at: 1,
      };
      return hostingState;
    });

    renderDialog();
    await screen.findByText("局域网（同一内网直连）");
    expect(screen.queryByTestId("solo-invite-agents-section")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/同 Wi-Fi|异地|未检测到 Tailscale/);

    fireEvent.click(screen.getByTestId("solo-invite-cross-network-toggle"));
    expect(screen.getByTestId("solo-invite-cross-network-panel")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("solo-invite-primary-btn"));
    await screen.findByTestId("solo-invite-manual-copy");
    expect(screen.getByTestId("solo-invite-primary-btn")).not.toHaveTextContent("已复制");
  });
});
