import "fake-indexeddb/auto";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { appRoutes } from "../app/router";
import { resetComposerStores } from "../features/chat/components/composer-draft-store";
import { PersonalAgentDialog } from "../features/personal-agent/personal-agent-dialog";
import { CollaborationScopeField } from "../features/settings/agents/agent-behavior-fields";
import { setLanguage } from "../i18n";
import { testAuthUser } from "../test/auth-user";
import { renderRouter } from "../test/render-router";
import { setDesktopBootContextForTest } from "./desktop-context";
import { DesktopServerBar } from "./desktop-server-bar";

const SOLO_USER = testAuthUser("user-solo-local", "local", "我", {
  team: {name:"My Crew", active_member_count:1, invite_enabled:false, public_application_enabled:false, pending_request_count:0},
  membership_status: "active",
  team_role: "owner" as const, is_company_admin: false,
  default_entry_node_id: "node-solo-1",
  owned_node_ids: ["node-solo-1"],
});

describe("Crewden Desktop Solo UI simplification & bidirectional workspace switch", () => {
  const originalFetch = globalThis.fetch;
  const originalLocation = window.location;

  beforeEach(() => {
    setLanguage("zh");
    resetComposerStores();
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    setDesktopBootContextForTest(undefined);
    globalThis.fetch = originalFetch;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: originalLocation,
    });
    vi.restoreAllMocks();
  });

  it("hides sign-out, password/OAuth security card, team membership, People tab, and collaboration scope across Solo workspace surfaces", async () => {
    setDesktopBootContextForTest({
      imOrigin: "http://127.0.0.1:18011",
      contextEpoch: 1,
      platform: "darwin-arm64",
      workspaceMode: "solo",
      storageKey: "solo://local",
      soloAvailable: true,
      soloStartupState: "ready",
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/desktop/v1/attention")) {
        return Response.json({ ok: true, route: "/settings/account", navigate_to: null });
      }
      if (url.startsWith("/desktop/v1/updater")) {
        return Response.json({
          current_version: "1.0.0",
          platform: "darwin-arm64",
          auto_update: true,
          phase: "idle",
          mode: null,
          target: null,
          progress: null,
          active_tasks: 0,
          just_updated_version: null,
          capsule_dismissed: false,
          active_ui_sha256: null,
          reload_generation: 0,
          error_code: null,
          last_checked_at: null,
        });
      }
      if (url.startsWith("/desktop/v1/read-history/state")) {
        return Response.json({
          generation: "gen-1",
          im_origin: "http://127.0.0.1:18011",
          user_id: SOLO_USER.id,
          conversations: [],
          bytes: 0,
        });
      }
      if (url === "/im/v1/me") {
        return Response.json({
          id: SOLO_USER.id,
          user_id: SOLO_USER.id,
          username: "local",
          display_name: "我",
          owner_id: SOLO_USER.id,
          locale: "zh-CN",
          default_entry_node_id: "node-solo-1",
          owned_node_ids: ["node-solo-1"],
          created_at: "2026-01-01T00:00:00.000Z",
          avatar_version: null,
        });
      }
      if (url.startsWith("/im/v1/conversations")) {
        return Response.json({ items: [] });
      }
      if (url.split("?")[0] === "/im/v1/nodes") {
        return Response.json([
          {
            node_id: "node-solo-1",
            owner_id: SOLO_USER.id,
            node_name: "Mac",
            status: "online",
            last_heartbeat_at: "2026-01-01T00:00:00.000Z",
            agent_count: 0,
            version: "1.0.0",
            relay_enabled: true,
            reporting_enabled: true,
            alias: null,
            last_error: null,
          },
        ]);
      }
      return Response.json({ items: [] });
    }) as typeof fetch;

    const user = userEvent.setup();
    const { unmount } = renderRouter({
      routes: appRoutes,
      initialEntries: ["/settings/account"],
      auth: SOLO_USER,
    });

    expect(await screen.findByDisplayValue("我")).toBeInTheDocument();
    expect(screen.queryByText(/修改密码|登录与安全|Password/)).toBeNull();
    expect(screen.queryByRole("link", { name: /加入团队|申请加入/ })).toBeNull();
    expect(screen.getByTestId("account-connect-team-btn")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /同事|通讯录|People/ })).toBeNull();

    await user.click(screen.getByRole("button", { name: "我" }));
    expect(screen.getByTestId("user-menu-connect-team")).toHaveTextContent("加入团队");
    expect(screen.queryByText("@local")).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /退出/ })).toBeNull();
    unmount();

    const nodesRender = renderRouter({
      routes: appRoutes,
      initialEntries: ["/settings/nodes"],
      auth: SOLO_USER,
    });
    expect(await screen.findByRole("heading", { name: "我的电脑" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /连接节点|连接电脑|添加电脑/ })).toBeNull();
    nodesRender.unmount();

    const { container } = render(
      <CollaborationScopeField value="owner_only" onChange={() => {}} />,
    );
    expect(container).toBeEmptyDOMElement();

    renderRouter({
      routes: [
        {
          path: "/",
          element: (
            <PersonalAgentDialog
              state={{ binding: null, policy: null, creation: null }}
              nodes={[{ node_id: "node-solo-1", node_name: "Mac", status: "online" }]}
              onClose={() => {}}
              onCreated={() => {}}
            />
          ),
        },
      ],
      initialEntries: ["/"],
      auth: SOLO_USER,
    });
    expect(screen.queryByText("协作范围")).toBeNull();
  });

  it("hides the dead-end People filter tab in Solo chat sidebar and exposes Join a team inside the + menu", async () => {
    setDesktopBootContextForTest({
      imOrigin: "http://127.0.0.1:18011",
      contextEpoch: 1,
      platform: "darwin-arm64",
      workspaceMode: "solo",
      storageKey: "solo://local",
      soloAvailable: true,
      soloStartupState: "ready",
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/desktop/v1/attention")) {
        return Response.json({ ok: true, route: "/chat", navigate_to: null });
      }
      if (url.startsWith("/desktop/v1/updater")) {
        return Response.json({
          current_version: "1.0.0",
          platform: "darwin-arm64",
          auto_update: true,
          phase: "idle",
          mode: null,
          target: null,
          progress: null,
          active_tasks: 0,
          just_updated_version: null,
          capsule_dismissed: false,
          active_ui_sha256: null,
          reload_generation: 0,
          error_code: null,
          last_checked_at: null,
        });
      }
      if (url.startsWith("/desktop/v1/read-history/state")) {
        return Response.json({
          generation: "gen-1",
          im_origin: "http://127.0.0.1:18011",
          user_id: SOLO_USER.id,
          conversations: [],
          bytes: 0,
        });
      }
      if (url === "/im/v1/personal-agent") {
        return Response.json({
          binding: {
            binding_id: "bind-solo-1",
            owner_id: SOLO_USER.id,
            owner_user_id: SOLO_USER.id,
            node_id: "node-solo-1",
            node_epoch: 1,
            agent_id: "pa-solo-1",
            display_name: "brobro",
            conversation_id: "conv-pa-1",
            status: "active",
            request_key: "req-1",
            collaboration_scope: "owner_only",
          },
          policy: null,
          creation: null,
        });
      }
      if (url.startsWith("/im/v1/conversations")) {
        return Response.json({
          items: [
            {
              id: "conv-pa-1",
              title: "brobro",
              type: "direct",
              kind_label: "DIRECT_AGENT",
              participant_ids: [SOLO_USER.id, "agent:pa-solo-1"],
              participants: [
                { id: SOLO_USER.id, type: "user", display_name: "JJ" },
                { id: "pa-solo-1", type: "agent", display_name: "brobro" },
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
      if (url === "/im/v1/onboarding") {
        return Response.json({
          nodes: [{ node_id: "node-solo-1", node_name: "Mac", status: "online" }],
          agents: [{ agent_id: "pa-solo-1", display_name: "brobro", node_id: "node-solo-1" }],
          install: { available: false, origin: "http://127.0.0.1:18011", command: "", script_url: "" },
        });
      }
      return Response.json({ items: [] });
    }) as typeof fetch;

    const user = userEvent.setup();
    renderRouter({
      routes: appRoutes,
      initialEntries: ["/chat"],
      auth: SOLO_USER,
    });

    const filterGroup = await screen.findByRole("tablist", undefined, { timeout: 5000 });
    expect(within(filterGroup).getByRole("tab", { name: "全部" })).toBeInTheDocument();
    expect(within(filterGroup).getByRole("tab", { name: "助手" })).toBeInTheDocument();
    expect(within(filterGroup).queryByRole("tab", { name: "同事" })).toBeNull();

    await user.click(screen.getByTestId("new-conversation-trigger"));
    const joinTeamOption = await screen.findByTestId("new-conv-join-team");
    expect(joinTeamOption).toHaveTextContent("加入团队");
    await user.click(joinTeamOption);

    const switchDialog = await screen.findByTestId("desktop-workspace-switch-dialog");
    expect(within(switchDialog).getByRole("heading", { name: "加入团队" })).toBeInTheDocument();
  });

  it("switches bidirectionally between Remote and Solo via DesktopServerBar without calling /im/v1/auth/logout", async () => {
    const user = userEvent.setup();
    const assignMock = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, assign: assignMock, href: "http://127.0.0.1:43123/login" },
    });

    const requests: Array<{ url: string; method?: string; body?: unknown }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ url, method: init?.method, body });
      if (url === "/desktop/v1/server" && init?.method === "PUT") {
        const toSolo = (body as { mode?: string } | undefined)?.mode === "solo";
        return Response.json({
          im_origin: toSolo ? "http://127.0.0.1:18011" : "https://team.example.com",
          context_epoch: toSolo ? 2 : 3,
          platform: "darwin-arm64",
          seed_ready: true,
          seed_error: null,
          seed_error_guidance: null,
          host_log_path: "/tmp/host.log",
          pending_server_switch: null,
          deep_link_error: null,
          workspace_mode: toSolo ? "solo" : "remote",
          storage_key: toSolo ? "solo://local" : "https://team.example.com",
          solo_available: true,
          solo_startup_state: "ready",
          solo_startup_error: null,
          last_remote_im_origin: "https://team.example.com",
        });
      }
      return Response.json({});
    }) as typeof fetch;

    setDesktopBootContextForTest({
      imOrigin: "https://team.example.com",
      contextEpoch: 1,
      platform: "darwin-arm64",
      workspaceMode: "remote",
      storageKey: "https://team.example.com",
      soloAvailable: true,
      soloStartupState: "ready",
    });

    render(<DesktopServerBar />);
    expect(within(screen.getByTestId("desktop-server-bar")).getByRole("button", { name: "切换服务" })).toBeInTheDocument();
    expect(within(screen.getByTestId("desktop-server-bar")).getByRole("button", { name: "网络代理" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "切换服务" }));
    await user.click(screen.getByTestId("desktop-switch-to-solo-btn"));

    await waitFor(() =>
      expect(requests).toContainEqual({
        url: "/desktop/v1/server",
        method: "PUT",
        body: { mode: "solo" },
      }),
    );
    expect(requests.some((r) => r.url.includes("/im/v1/auth/logout"))).toBe(false);
    expect(assignMock).toHaveBeenCalledWith("/");
  });
});
