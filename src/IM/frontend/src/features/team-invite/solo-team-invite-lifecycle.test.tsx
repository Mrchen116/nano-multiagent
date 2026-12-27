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

function setSoloUser() {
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
    } as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>,
  });
}

function renderDialog(props: { contextAgentId?: string | null; client?: QueryClient } = {}) {
  const client = props.client ?? makeClient();
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SoloTeamInviteDialog open contextAgentId={props.contextAgentId ?? null} onClose={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("SoloTeamInviteDialog lifecycle, channel stability, and PA gating", () => {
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

  it("supports rotate-invite, disable-invite, QR toggle, and invite_enabled && !activeOrigin recovery", async () => {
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
      invite_enabled: true,
      team_hosting_enabled: true,
      invite_id: "inv-3",
      invite_code: "crw_old",
      invite_url: "/register?invite=crw_old",
      created_at: 1,
    };
    vi.spyOn(desktopApi, "getDesktopSoloNetwork").mockImplementation(async () => networkState);
    vi.spyOn(authApi, "getSoloTeamHosting").mockImplementation(async () => hostingState);
    vi.spyOn(desktopApi, "updateDesktopSoloNetwork").mockImplementation(async () => {
      networkState = {
        ...networkState,
        tailscale_enabled: true,
        active_share_origin: "https://mac.tail.ts.net",
      };
      return networkState;
    });
    const hostingSpy = vi
      .spyOn(authApi, "updateSoloTeamHosting")
      .mockImplementationOnce(async () => {
        hostingState = {
          invite_enabled: true,
          team_hosting_enabled: true,
          invite_id: "inv-4",
          invite_code: "crw_rotated",
          invite_url: "/register?invite=crw_rotated",
          created_at: 2,
        };
        return hostingState;
      })
      .mockImplementationOnce(async () => {
        hostingState = {
          invite_enabled: false,
          team_hosting_enabled: true,
          invite_id: null,
          invite_code: null,
          invite_url: null,
          created_at: null,
        };
        return hostingState;
      });

    renderDialog({ contextAgentId: "code-reviewer" });

    await screen.findByTestId("solo-invite-network-paused-notice");
    fireEvent.click(screen.getByTestId("solo-invite-primary-btn"));
    await screen.findByTestId("solo-invite-message-preview");
    expect(screen.getByTestId("solo-invite-message-preview").textContent).toContain("agent=code-reviewer");

    fireEvent.click(screen.getByTestId("solo-invite-toggle-qr"));
    expect(screen.getByTestId("solo-invite-qr-card")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("solo-invite-rotate-btn"));
    await waitFor(() => {
      expect(hostingSpy).toHaveBeenCalledWith({ invite_enabled: true, rotate_invite: true });
    });
    await waitFor(() => {
      expect(screen.getByTestId("solo-invite-message-preview").textContent).toContain("crw_rotated");
    });

    fireEvent.click(screen.getByTestId("solo-invite-disable-btn"));
    fireEvent.click(screen.getByTestId("solo-invite-confirm-disable-btn"));
    await waitFor(() => {
      expect(hostingSpy).toHaveBeenCalledWith({ invite_enabled: false });
    });
  });

  it("preserves explicit LAN channel choice and WYSIWYG parity when renaming the team while Tailscale is already enabled", async () => {
    let networkState: desktopApi.DesktopSoloNetworkStatus = {
      lan_enabled: false,
      lan_origins: [],
      primary_lan_origin: null,
      tailscale_installed: true,
      tailscale_running: true,
      tailscale_enabled: true,
      tailscale_dns_name: "mac.tail.ts.net",
      tailscale_origin: "https://mac.tail.ts.net",
      tailscale_error: null,
      active_share_origin: "https://mac.tail.ts.net",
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
      };
      return networkState;
    });
    vi.spyOn(authApi, "getSoloTeamHosting").mockImplementation(async () => hostingState);
    vi.spyOn(authApi, "updateSoloTeamHosting").mockImplementation(async () => {
      hostingState = {
        invite_enabled: true,
        team_hosting_enabled: true,
        invite_id: "inv-lan-rename",
        invite_code: "crw_lan_keep",
        invite_url: "/register?invite=crw_lan_keep",
        created_at: 2,
      };
      return hostingState;
    });
    vi.spyOn(authFetch, "sendImJson").mockImplementation(async () => {
      const current = useAuthStore.getState().user!;
      useAuthStore.getState().replaceUser({
        ...current,
        team: { ...current.team!, name: "内网研发组" },
      });
      return { name: "内网研发组", public_application_enabled: false };
    });

    renderDialog();
    await screen.findByTestId("solo-invite-agent-code-reviewer");

    fireEvent.click(screen.getByRole("radio", { name: "局域网" }));
    fireEvent.change(screen.getByLabelText("团队名称"), { target: { value: "内网研发组" } });
    fireEvent.click(screen.getByTestId("solo-invite-primary-btn"));

    const preview = await screen.findByTestId("solo-invite-message-preview");
    expect(preview.textContent).toContain("http://192.168.1.42:18012/register?invite=crw_lan_keep");
    expect(preview.textContent).not.toContain("https://mac.tail.ts.net");
    expect(clipboard.copyText).toHaveBeenCalledWith(
      expect.stringContaining("http://192.168.1.42:18012/register?invite=crw_lan_keep"),
    );
  });

  it("hides PA while personalQuery is pending or pending-status and pre-selects contextAgentId after stale same-length cache refreshes", async () => {
    vi.spyOn(personalAgentEntry, "usePersonalAgentEntry").mockReturnValue({
      isPending: true,
      data: undefined,
    } as unknown as ReturnType<typeof personalAgentEntry.usePersonalAgentEntry>);
    vi.spyOn(desktopApi, "getDesktopSoloNetwork").mockResolvedValue({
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
    });
    vi.spyOn(authApi, "getSoloTeamHosting").mockResolvedValue({
      invite_enabled: false,
      team_hosting_enabled: false,
      invite_id: null,
      invite_code: null,
      invite_url: null,
      created_at: null,
    });

    const pendingView = renderDialog();
    await screen.findByText("局域网（同一内网直连）");
    expect(screen.queryByTestId("solo-invite-agent-pa-baobao")).not.toBeInTheDocument();
    expect(screen.queryByTestId("solo-invite-agents-section")).not.toBeInTheDocument();
    pendingView.unmount();

    vi.spyOn(personalAgentEntry, "usePersonalAgentEntry").mockReturnValue({
      isPending: false,
      data: { binding: { agent_id: "pa-baobao", display_name: "宝宝", status: "pending" } },
    } as unknown as ReturnType<typeof personalAgentEntry.usePersonalAgentEntry>);

    const client = makeClient();
    client.setQueryData(
      ["owned-agent-summaries", "u-owner"],
      [
        { agent_id: "pa-baobao", display_name: "宝宝", collaboration_scope: "owner_only", node_status: "online" },
        { agent_id: "code-reviewer", display_name: "代码审查官", collaboration_scope: "team", node_status: "online" },
      ],
    );
    vi.spyOn(agentApi, "listAgentSummaries").mockResolvedValue([
      { agent_id: "pa-baobao", display_name: "宝宝", collaboration_scope: "owner_only", node_status: "online" },
      { agent_id: "code-reviewer", display_name: "代码审查官", collaboration_scope: "owner_only", node_status: "online" },
    ] as unknown as Awaited<ReturnType<typeof agentApi.listAgentSummaries>>);

    renderDialog({ contextAgentId: "code-reviewer", client });

    await screen.findByTestId("solo-invite-agent-code-reviewer");
    expect(screen.queryByTestId("solo-invite-agent-pa-baobao")).not.toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByLabelText("代码审查官 设为团队公开")).toBeChecked();
    });
  });
});
