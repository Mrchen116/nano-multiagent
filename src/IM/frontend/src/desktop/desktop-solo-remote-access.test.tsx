import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appRoutes } from "../app/router";
import { setLanguage } from "../i18n";
import { renderRouter, TEST_AUTH_USER } from "../test/render-router";
import { setDesktopBootContextForTest } from "./desktop-context";

vi.mock("../realtime/user-stream", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../realtime/user-stream")>()),
  subscribeUserStream: vi.fn(() => () => undefined),
}));

const SOLO_OWNER = {
  ...TEST_AUTH_USER,
  id: "u_solo_owner",
  username: "local",
  display_name: "JJ",
  owner_id: "u_solo_owner",
  team: {name:"My Crew", active_member_count:1, invite_enabled:false, public_application_enabled:false, pending_request_count:0},
  membership_status: "active" as const,
  team_role: "owner" as const, is_company_admin: false,
  has_password: true,
  is_solo_owner: true,
  owned_node_ids: ["node-host-1"],
};

describe("feat-929 Desktop Solo multi-device QR pairing & in-place team hosting", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    localStorage.clear();
    setLanguage("zh");
    setDesktopBootContextForTest({
      imOrigin: "http://127.0.0.1:18011",
      contextEpoch: 1,
      platform: "darwin-arm64",
      workspaceMode: "solo",
      storageKey: "solo://local",
      soloAvailable: true,
      soloStartupState: "ready",
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setDesktopBootContextForTest(undefined);
    vi.restoreAllMocks();
  });

  it("navigates from chat + menu to /settings/remote-access, enables Tailscale/LAN, pairs & revokes devices, and widens assistant scope with lossless config merge", async () => {
    let tailscaleEnabled = false;
    let inviteEnabled = false;
    let reviewerScope: "owner_only" | "project" | "team" = "owner_only";
    let pairedDevices = [
      {
        device_id: "node:node-host-1",
        kind: "host_node" as const,
        name: "MacBook Air",
        status: "online" as const,
        subtitle: "127.0.0.1 · 在线",
        created_at: 1700000000,
        last_seen_at: 1700000100,
        revocable: false,
      },
      {
        device_id: "client:sess-iphone-1",
        kind: "client_session" as const,
        name: "iPhone",
        status: "active" as const,
        subtitle: "移动设备会话",
        created_at: 1700000050,
        last_seen_at: 1700000100,
        revocable: true,
      },
    ];
    const patchPayloads: unknown[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();

      if (url.endsWith("/im/v1/auth/config")) {
        return Response.json({
          registration_mode: inviteEnabled ? "invite" : "closed",
          email_enabled: false,
          email_verification_required: false,
          password_reset_mode: "admin",
          oauth_providers: [],
          setup_required: false,
          solo_mode: true,
          team_hosting_enabled: inviteEnabled,
        });
      }
      if (url.endsWith("/im/v1/auth/me")) {
        return Response.json({
          ...SOLO_OWNER,
          membership_status: inviteEnabled ? "active" : "none",
          is_company_admin: inviteEnabled,
        });
      }
      if (url === "/desktop/v1/solo/network" && method === "GET") {
        return Response.json({
          lan_enabled: false,
          lan_origins: ["http://192.168.1.25:18011"],
          primary_lan_origin: null,
          tailscale_installed: true,
          tailscale_running: true,
          tailscale_enabled: tailscaleEnabled,
          tailscale_dns_name: "jj-mac.tail99.ts.net",
          tailscale_origin: tailscaleEnabled ? "https://jj-mac.tail99.ts.net" : null,
          tailscale_error: null,
          active_share_origin: tailscaleEnabled ? "https://jj-mac.tail99.ts.net" : null,
        });
      }
      if (url === "/desktop/v1/solo/network" && method === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        if (typeof body.tailscale_enabled === "boolean") tailscaleEnabled = body.tailscale_enabled;
        return Response.json({
          lan_enabled: false,
          lan_origins: ["http://192.168.1.25:18011"],
          primary_lan_origin: null,
          tailscale_installed: true,
          tailscale_running: true,
          tailscale_enabled: tailscaleEnabled,
          tailscale_dns_name: "jj-mac.tail99.ts.net",
          tailscale_origin: tailscaleEnabled ? "https://jj-mac.tail99.ts.net" : null,
          tailscale_error: null,
          active_share_origin: tailscaleEnabled ? "https://jj-mac.tail99.ts.net" : null,
        });
      }
      if (url.endsWith("/im/v1/solo/devices") && method === "GET") {
        return Response.json({ items: pairedDevices });
      }
      if (url.includes("/im/v1/solo/devices/") && url.endsWith("/revoke") && method === "POST") {
        const id = decodeURIComponent(url.split("/im/v1/solo/devices/")[1].replace(/\/revoke$/, ""));
        pairedDevices = pairedDevices.filter((item) => item.device_id !== id);
        return Response.json({ revoked: true, device_id: id });
      }
      if (url.endsWith("/im/v1/solo/pairings") && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        return Response.json({
          pairing_id: "pair-1",
          kind: body.kind,
          code: "CRWD-9K2M-4X7P-8Q1Z",
          share_origin: body.share_origin,
          pair_url: `${body.share_origin}/pair#code=CRWD-9K2M-4X7P-8Q1Z`,
          ios_deep_link: `crewden://pair?im=${encodeURIComponent(body.share_origin)}&code=CRWD-9K2M-4X7P-8Q1Z`,
          desktop_deep_link:
            body.kind === "node"
              ? `crewden-desktop://pair-node?im=${encodeURIComponent(body.share_origin)}&code=CRWD-9K2M-4X7P-8Q1Z`
              : null,
          cli_command:
            body.kind === "node"
              ? `curl -fsSL '${body.share_origin}/install.sh' -o /tmp/crewden-node-install.sh && bash /tmp/crewden-node-install.sh --pairing-code CRWD-9K2M-4X7P-8Q1Z`
              : null,
          qr_svg: '<svg viewBox="0 0 10 10"><rect width="10" height="10" fill="#fff"/><path d="M1 1h3v3H1z" fill="#000"/></svg>',
          expires_at: Math.floor(Date.now() / 1000) + 600,
        });
      }
      if (url.endsWith("/im/v1/solo/team-hosting") && method === "GET") {
        return Response.json({
          invite_enabled: inviteEnabled,
          team_hosting_enabled: inviteEnabled,
          invite_id: inviteEnabled ? "inv-1" : null,
          invite_code: inviteEnabled ? "TEAM-7H3K" : null,
          invite_url:
            inviteEnabled && tailscaleEnabled
              ? "https://jj-mac.tail99.ts.net/register?invite=TEAM-7H3K"
              : null,
          created_at: inviteEnabled ? 1700000200 : null,
        });
      }
      if (url.endsWith("/im/v1/solo/team-hosting") && method === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        if (typeof body.invite_enabled === "boolean") inviteEnabled = body.invite_enabled;
        return Response.json({
          invite_enabled: inviteEnabled,
          team_hosting_enabled: inviteEnabled,
          invite_id: inviteEnabled ? "inv-1" : null,
          invite_code: inviteEnabled ? "TEAM-7H3K" : null,
          invite_url:
            inviteEnabled && tailscaleEnabled
              ? "https://jj-mac.tail99.ts.net/register?invite=TEAM-7H3K"
              : null,
          created_at: inviteEnabled ? 1700000200 : null,
        });
      }
      if (url.endsWith("/im/v1/personal-agent")) {
        return Response.json({
          binding: {
            binding_id: "b-pa-1",
            agent_id: "pa-1",
            owner_id: SOLO_OWNER.owner_id,
            owner_user_id: SOLO_OWNER.id,
            node_id: "node-host-1",
            node_epoch: 1,
            conversation_id: "conv-pa-1",
            display_name: "小助理",
            status: "active",
            collaboration_scope: "owner_only",
          },
          policy: { revision: 1, excluded_conversation_ids: [] },
        });
      }
      if (url.endsWith("/im/v1/agents")) {
        return Response.json([
          {
            agent_id: "pa-1",
            owner_id: SOLO_OWNER.owner_id,
            node_id: "node-host-1",
            display_name: "小助理",
            description: "个人总管",
            profile_version: 1,
            default_model: "gpt-6.2-sol",
            workspace_root: null,
            workspace_is_default: true,
            collaboration_scope: "owner_only",
          },
          {
            agent_id: "reviewer-1",
            owner_id: SOLO_OWNER.owner_id,
            node_id: "node-host-1",
            display_name: "代码审查官",
            description: "保留的原描述",
            profile_version: 3,
            default_model: "gpt-6.2-sol",
            workspace_root: null,
            workspace_is_default: true,
            collaboration_scope: reviewerScope,
          },
        ]);
      }
      if (url.includes("/im/v1/agents/reviewer-1/config") && method === "GET") {
        return Response.json({
          agent_id: "reviewer-1",
          owner_id: SOLO_OWNER.owner_id,
          node_id: "node-host-1",
          profile_version: 3,
          display_name: "代码审查官",
          description: "保留的原描述",
          skills: ["legacy-disabled"],
          skills_selection_mode: "explicit_denylist",
          tool_allowlist: ["read_file"],
          collaboration_scope: reviewerScope,
          work_mode: "global",
          workspace_root: null,
          workspace_is_default: true,
          default_model: "gpt-6.2-sol",
          model_fallbacks: ["claude-sonnet-4-5"],
          reasoning_effort: "high",
          approval_mode: "codex",
          features: { computer_use: false },
          worker_policy: null,
        });
      }
      if (url.endsWith("/im/v1/agents/reviewer-1/config") && method === "PATCH") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        patchPayloads.push(body);
        reviewerScope = body.collaboration_scope;
        return Response.json({
          ...body,
          agent_id: "reviewer-1",
          owner_id: SOLO_OWNER.owner_id,
          node_id: "node-host-1",
          profile_version: 4,
          work_mode: "global",
          workspace_root: body.workspace_root ?? null,
          workspace_is_default: true,
        });
      }
      if (url.endsWith("/im/v1/conversations")) {
        return Response.json({
          items: [
            {
              id: "conv-pa-1",
              title: "小助理",
              type: "direct",
              participants: [
                { id: SOLO_OWNER.id, type: "user", display_name: "JJ" },
                { id: "pa-1", type: "agent", display_name: "小助理" },
              ],
              unread_count: 0,
              is_pinned: true,
              is_muted: false,
              updated_at: "2026-01-01T00:00:00.000Z",
              created_at: "2026-01-01T00:00:00.000Z",
            },
          ],
        });
      }
      if (url.split("?")[0].endsWith("/im/v1/nodes")) {
        return Response.json([{ node_id: "node-host-1", owner_id: SOLO_OWNER.owner_id, node_name: "MacBook Air", status: "online", agent_count: 2 }]);
      }
      return Response.json({ items: [] });
    }) as typeof fetch;

    const user = userEvent.setup();
    const chatView = renderRouter({
      routes: appRoutes,
      initialEntries: ["/chat"],
      auth: SOLO_OWNER,
    });

    // 1. Open chat `+` menu and click "邀请同事" -> opens unified SoloTeamInviteDialog; navigate to /settings/remote-access
    const createTrigger = await screen.findByTestId("new-conversation-trigger", undefined, { timeout: 5000 });
    await user.click(createTrigger);
    const inviteEntry = await screen.findByTestId("new-conv-invite-team");
    expect(inviteEntry).toHaveTextContent("邀请同事");
    await user.click(inviteEntry);
    const inviteDialog = await screen.findByTestId("solo-team-invite-dialog");
    await user.click(within(inviteDialog).getByRole("button", { name: "关闭" }));
    chatView.unmount();

    // Navigate to /settings/remote-access via Settings center / direct route
    renderRouter({
      routes: appRoutes,
      initialEntries: ["/settings/remote-access"],
      auth: SOLO_OWNER,
    });

    // 2. Before network is enabled, pairing buttons are disabled and no 127.0.0.1 link is shown
    expect(await screen.findByTestId("remote-access-page")).toBeInTheDocument();
    expect(screen.getByTestId("remote-access-team-strip")).toBeInTheDocument();
    expect(screen.getByTestId("pair-phone-btn")).toBeDisabled();
    expect(screen.getByTestId("enable-network-hint")).toBeInTheDocument();
    expect(screen.queryByText(/http:\/\/127\.0\.0\.1/)).not.toBeInTheDocument();

    // 3. Toggle Tailscale HTTPS ON (without turning LAN on!)
    await user.click(screen.getByTestId("toggle-tailscale-btn"));
    await waitFor(() =>
      expect(screen.getByTestId("active-share-origin-pill")).toHaveTextContent("https://jj-mac.tail99.ts.net"),
    );

    const write = vi.spyOn(navigator.clipboard, "writeText");
    const address = within(screen.getByTestId("active-share-origin-pill")).getByRole("button");
    const origin = "https://jj-mac.tail99.ts.net";
    write.mockRejectedValueOnce(new Error("denied"));
    await user.click(address);
    expect(address).toHaveTextContent(/^复制$/);
    expect(await screen.findByRole("textbox", { name: /手动复制/ })).toHaveValue(origin);
    write.mockResolvedValue(undefined);
    await user.click(address);
    expect(address).toHaveTextContent("已复制");
    expect(screen.queryByRole("textbox", { name: /手动复制/ })).toBeNull();

    // 4. Generate Phone Pairing QR & Node Pairing CLI command
    await user.click(screen.getByTestId("pair-phone-btn"));
    expect(await screen.findByTestId("pairing-code-value")).toHaveTextContent("CRWD-9K2M-4X7P-8Q1Z");
    expect(screen.getByTestId("pairing-qr-svg").querySelector("svg")).not.toBeNull();

    const pairUrl = screen.getByTestId("copy-pair-url-btn");
    let finish!: () => void;
    write.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    await user.click(pairUrl);
    expect(write).toHaveBeenLastCalledWith(origin + "/pair#code=CRWD-9K2M-4X7P-8Q1Z");
    expect(pairUrl).not.toHaveTextContent("已复制");
    await user.click(screen.getByTestId("copy-pair-code-btn"));
    expect(write).toHaveBeenLastCalledWith("CRWD-9K2M-4X7P-8Q1Z");
    await act(async () => finish());
    expect(pairUrl).not.toHaveTextContent("已复制");
    expect(screen.getByTestId("copy-pair-code-btn")).toHaveTextContent("已复制配对码");

    await user.click(screen.getByTestId("pair-node-btn"));
    expect(await screen.findByTestId("pairing-cli-command")).toHaveTextContent(
      "https://jj-mac.tail99.ts.net/install.sh",
    );
    expect(screen.getByTestId("pairing-cli-command")).toHaveTextContent("--pairing-code CRWD-9K2M-4X7P-8Q1Z");

    await user.click(screen.getByTestId("copy-cli-cmd-btn"));
    expect(write).toHaveBeenLastCalledWith(screen.getByTestId("pairing-cli-command").textContent);
    await user.click(screen.getByRole("tab", { name: /另一台 Crewden/ }));
    await user.click(screen.getByRole("button", { name: "复制桌面配对链接" }));
    expect(write).toHaveBeenLastCalledWith(screen.getByTestId("pairing-desktop-deeplink").textContent);

    // 5. Revoke paired iPhone session while host node stays protected
    expect(screen.queryByTestId("revoke-device-node:node-host-1")).toBeNull();
    await user.click(screen.getByTestId("revoke-device-client:sess-iphone-1"));
    await waitFor(() => expect(screen.queryByTestId("paired-device-row-client:sess-iphone-1")).toBeNull());

    // 6. Open unified Invite Dialog from remote-access top strip, widen "代码审查官" (PA excluded), and enable invite with lossless merge
    await user.click(screen.getByTestId("remote-access-manage-invite-btn"));
    const modal = await screen.findByTestId("solo-team-invite-dialog");
    expect(within(modal).queryByTestId("solo-invite-agent-pa-1")).toBeNull();
    const reviewerRow = await within(modal).findByTestId("solo-invite-agent-reviewer-1");
    await user.click(within(reviewerRow).getByRole("checkbox"));
    expect(within(modal).getByTestId("solo-invite-widen-notice")).toBeInTheDocument();

    await user.click(within(modal).getByTestId("solo-invite-primary-btn"));
    expect(await within(modal).findByTestId("solo-invite-message-preview")).toHaveTextContent(
      "https://jj-mac.tail99.ts.net/register?invite=TEAM-7H3K",
    );
    expect(write).toHaveBeenLastCalledWith(
      expect.stringContaining("https://jj-mac.tail99.ts.net/register?invite=TEAM-7H3K"),
    );

    await waitFor(() => {
      expect(patchPayloads).toHaveLength(1);
    });
    expect(patchPayloads[0]).not.toHaveProperty("approval_mode");
    expect(patchPayloads[0]).toMatchObject({
      profile_version: 3,
      display_name: "代码审查官",
      description: "保留的原描述",
      default_model: "gpt-6.2-sol",
      model_fallbacks: ["claude-sonnet-4-5"],
      reasoning_effort: "high",
      collaboration_scope: "team",
      confirm_scope_widen: true,
    });
  }, 15_000);
});
