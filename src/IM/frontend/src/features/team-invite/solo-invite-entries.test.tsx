import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "../../app/shell/app-shell";
import * as desktopApi from "../../desktop/desktop-api";
import * as desktopContext from "../../desktop/desktop-context";
import { DesktopWorkspaceSwitchDialog } from "../../desktop/desktop-workspace-switch-dialog";
import { useAuthStore } from "../auth/auth-store";
import { CollaborationScopeField } from "../settings/agents/agent-behavior-fields";
import { closeSoloTeamInviteDialog, useSoloTeamInviteModal } from "./solo-team-invite-store";

function makeClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function ModalObserver() {
  const modal = useSoloTeamInviteModal();
  return <div data-testid="modal-observer">{`${modal.open}:${modal.agentId ?? ""}`}</div>;
}

describe("Solo invite entries lifecycle & scope gating", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    closeSoloTeamInviteDialog();
    window.localStorage.setItem("im_locale", "zh");
    vi.spyOn(desktopContext, "isDesktopClient").mockReturnValue(true);
    vi.spyOn(desktopContext, "isDesktopSoloMode").mockReturnValue(true);
    vi.spyOn(desktopContext, "getDesktopImOrigin").mockReturnValue("http://127.0.0.1:18012");
    vi.spyOn(desktopApi, "getDesktopWorkspaces").mockResolvedValue({
      active_storage_key: "solo",
      items: [
        {
          storage_key: "solo",
          mode: "solo",
          im_origin: "http://127.0.0.1:18012",
          label: "本机团队",
          team_name: "本机团队",
          keep_alive_in_background: true,
          is_active: true,
          has_session: true,
          account_display_name: "陈哲杰",
          account_username: "owner",
          node_managed: true,
          node_online: true,
          solo_running: true,
          last_used_at: 1,
        },
      ],
    });
  });

  afterEach(() => {
    closeSoloTeamInviteDialog();
    vi.clearAllMocks();
  });

  it("shows quiet rail Invite button in Solo personal mode and hides it once small team is enabled", () => {
    useAuthStore.setState({
      accessToken: "tok-1",
      sessionMode: "online",
      user: {
        id: "u1",
        username: "owner",
        display_name: "陈哲杰",
        membership_status: "active",
        team_role: "owner",
        team: { name: "本机团队", active_member_count: 1, invite_enabled: false, public_application_enabled: false, pending_request_count: 0 },
      } as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>,
    });

    const { rerender } = render(
      <QueryClientProvider client={makeClient()}>
        <MemoryRouter initialEntries={["/chat"]}>
          <AppShell><div>chat</div></AppShell>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByTestId("shell-solo-invite-btn")).toBeInTheDocument();

    useAuthStore.setState({
      user: {
        ...useAuthStore.getState().user!,
        team: { name: "星火小队", active_member_count: 1, invite_enabled: true, public_application_enabled: false, pending_request_count: 0 },
      },
    });
    rerender(
      <QueryClientProvider client={makeClient()}>
        <MemoryRouter initialEntries={["/chat"]}>
          <AppShell><div>chat</div></AppShell>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.queryByTestId("shell-solo-invite-btn")).not.toBeInTheDocument();
  });

  it("shows parallel Invite + Join options in DesktopWorkspaceSwitchDialog when initialMode='switch' on Solo", async () => {
    useAuthStore.setState({
      accessToken: "tok-1",
      sessionMode: "online",
      user: {
        id: "u1",
        username: "owner",
        display_name: "陈哲杰",
        membership_status: "active",
        team_role: "owner",
        team: { name: "本机团队", active_member_count: 1, invite_enabled: false, public_application_enabled: false, pending_request_count: 0 },
      } as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>,
    });

    const onClose = vi.fn();
    render(
      <QueryClientProvider client={makeClient()}>
        <MemoryRouter>
          <DesktopWorkspaceSwitchDialog open initialMode="switch" onClose={onClose} />
          <ModalObserver />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const inviteBtn = await screen.findByTestId("desktop-workspace-invite-teammates");
    expect(screen.getByTestId("desktop-toggle-add-team")).toBeInTheDocument();
    fireEvent.click(inviteBtn);
    expect(onClose).toHaveBeenCalled();
    expect(screen.getByTestId("modal-observer")).toHaveTextContent("true:");
  });

  it("renders read-only scope + Share button for Solo digital employee detail, hides on create page & PA", () => {
    useAuthStore.setState({
      accessToken: "tok-1",
      sessionMode: "online",
      user: {
        id: "u1",
        username: "owner",
        display_name: "陈哲杰",
        membership_status: "active",
        team_role: "owner",
        team: { name: "本机团队", active_member_count: 1, invite_enabled: false, public_application_enabled: false, pending_request_count: 0 },
      } as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>,
    });

    const { rerender } = render(
      <QueryClientProvider client={makeClient()}>
        <MemoryRouter>
          <CollaborationScopeField agentId="code-reviewer" value="owner_only" onChange={vi.fn()} />
          <ModalObserver />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("solo-agent-share-row")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("agent-share-with-teammates-btn"));
    expect(screen.getByTestId("modal-observer")).toHaveTextContent("true:code-reviewer");

    // Create page (no agentId) stays hidden in Solo
    rerender(
      <QueryClientProvider client={makeClient()}>
        <MemoryRouter>
          <CollaborationScopeField value="owner_only" onChange={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId("solo-agent-share-row")).not.toBeInTheDocument();

    // PA stays hidden in Solo
    rerender(
      <QueryClientProvider client={makeClient()}>
        <MemoryRouter>
          <CollaborationScopeField agentId="pa-1" personal value="owner_only" onChange={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId("solo-agent-share-row")).not.toBeInTheDocument();
  });
});
