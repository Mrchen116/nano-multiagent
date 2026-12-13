import "fake-indexeddb/auto";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { appRoutes } from "../../app/router";
import { resetComposerStores } from "../../features/chat/components/composer-draft-store";
import { setLanguage } from "../../i18n";
import { testAuthUser } from "../../test/auth-user";
import { renderRouter } from "../../test/render-router";
import type { DesktopWorkspacesSnapshot } from "../desktop-api";
import { setDesktopBootContextForTest } from "../desktop-context";
import { DesktopServerBar } from "../desktop-server-bar";
import { DesktopWorkspaceSwitchDialog } from "../desktop-workspace-switch-dialog";

const TEAM_USER = testAuthUser("u-team-1", "czj", "陈子杰", {
  membership_status: "active",
  team_role: "admin" as const, is_company_admin: true,
  default_entry_node_id: "node-team-1",
  owned_node_ids: ["node-team-1"],
});

function makeWorkspacesFixture(): DesktopWorkspacesSnapshot {
  return {
    active_storage_key: "https://team-alpha.example.com",
    items: [
      {
        storage_key: "solo://local",
        mode: "solo",
        im_origin: "http://127.0.0.1:18011",
        label: "本机团队",
        team_name: "本机团队",
        keep_alive_in_background: true,
        is_active: false,
        has_session: true,
        account_display_name: "我",
        account_username: "local",
        node_managed: true,
        node_online: true,
        solo_running: true,
        last_used_at: 100,
      },
      {
        storage_key: "https://team-alpha.example.com",
        mode: "remote",
        im_origin: "https://team-alpha.example.com",
        label: "Alpha 研发团队",
        team_name: "Alpha 研发团队",
        keep_alive_in_background: true,
        is_active: true,
        has_session: true,
        account_display_name: "陈子杰",
        account_username: "czj",
        node_managed: true,
        node_online: true,
        solo_running: false,
        last_used_at: 300,
      },
      {
        storage_key: "https://team-beta.example.com",
        mode: "remote",
        im_origin: "https://team-beta.example.com",
        label: "Beta 协作空间",
        team_name: "Beta 协作空间",
        keep_alive_in_background: true,
        is_active: false,
        has_session: false,
        account_display_name: null,
        account_username: null,
        node_managed: true,
        node_online: false,
        solo_running: false,
        last_used_at: 200,
      },
    ],
  };
}

describe("Crewden Desktop multi-workspace switcher across AppShell rail and DesktopServerBar", () => {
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

  it("renders left-rail workspace capsule, lists Solo + Team workspaces, and manages keep-alive and remove without local renaming", async () => {
    let snapshot = makeWorkspacesFixture();
    const calls: Array<{ url: string; method?: string; body?: unknown }> = [];

    setDesktopBootContextForTest({
      imOrigin: "https://team-alpha.example.com",
      contextEpoch: 3,
      platform: "darwin-arm64",
      workspaceMode: "remote",
      storageKey: "https://team-alpha.example.com",
      soloAvailable: true,
      soloStartupState: "ready",
      lastRemoteImOrigin: "https://team-alpha.example.com",
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method: init?.method, body });

      if (url === "/desktop/v1/workspaces") {
        return Response.json(snapshot);
      }
      if (url === "/desktop/v1/workspaces/manage" && init?.method === "POST") {
        const req = body as {
          action: "update" | "remove";
          storage_key: string;
          label?: string;
          keep_alive_in_background?: boolean;
        };
        if (req.action === "update") {
          snapshot = {
            ...snapshot,
            items: snapshot.items.map((item) =>
              item.storage_key === req.storage_key
                ? {
                    ...item,
                    label: req.label ?? item.label,
                    keep_alive_in_background:
                      req.keep_alive_in_background ?? item.keep_alive_in_background,
                  }
                : item,
            ),
          };
        } else {
          snapshot = {
            ...snapshot,
            items: snapshot.items.filter((i) => i.storage_key !== req.storage_key),
          };
        }
        return Response.json(snapshot);
      }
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
          generation: "g-1",
          im_origin: "https://team-alpha.example.com",
          user_id: TEAM_USER.id,
          conversations: [],
          bytes: 0,
        });
      }
      if (url === "/im/v1/personal-agent") {
        return Response.json({ binding: null, policy: null, creation: null });
      }
      if (url === "/im/v1/onboarding") {
        return Response.json({
          nodes: [{ node_id: "node-team-1", node_name: "MacNode", status: "online" }],
          agents: [],
          install: { available: false, origin: "https://team-alpha.example.com", command: "", script_url: "" },
        });
      }
      return Response.json({ items: [] });
    }) as typeof fetch;

    const user = userEvent.setup();
    renderRouter({
      routes: appRoutes,
      initialEntries: ["/chat"],
      auth: TEAM_USER,
    });

    const railPill = await screen.findByTestId("desktop-rail-workspace-switcher");
    await waitFor(() => expect(railPill).toHaveTextContent("Alpha 研发团队"));
    await user.click(railPill);

    const dialog = await screen.findByTestId("desktop-workspace-switch-dialog");
    expect(within(dialog).getByRole("heading", { name: "切换团队" })).toBeInTheDocument();
    expect(within(dialog).getByText("本机团队")).toBeInTheDocument();
    expect(within(dialog).getAllByText("节点在线").length).toBeGreaterThanOrEqual(2);
    expect(within(dialog).getByText("节点未启动")).toBeInTheDocument();
    expect(within(dialog).getByText("未登录")).toBeInTheDocument();

    expect(within(dialog).getAllByRole("button", { name: "切换" })).toHaveLength(2);
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
    expect(within(dialog).queryByText("https://team-alpha.example.com")).toBeNull();
    expect(within(dialog).queryByText("从这台电脑移除")).toBeNull();
    await user.click(within(dialog).getByRole("button", {name: "Alpha 研发团队的更多选项"}));
    expect(within(dialog).getByText("https://team-alpha.example.com")).toBeVisible();
    expect(within(dialog).queryByText("从这台电脑移除")).toBeNull();
    await user.click(within(dialog).getByRole("button", {name: "返回"}));
    await user.click(within(dialog).getByRole("button", {name: "本机团队的更多选项"}));
    expect(within(dialog).queryByText("https://team-alpha.example.com")).toBeNull();
    expect(within(dialog).queryByText("从这台电脑移除")).toBeNull();
    await user.click(within(dialog).getByTestId("desktop-workspace-keepalive-solo://local"));
    await waitFor(() =>
      expect(calls).toContainEqual({
        url: "/desktop/v1/workspaces/manage",
        method: "POST",
        body: {
          action: "update",
          storage_key: "solo://local",
          keep_alive_in_background: false,
        },
      }),
    );

    expect(within(dialog).queryByTestId("desktop-workspace-rename-https://team-alpha.example.com")).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", {name: "返回"}));
    await user.click(within(dialog).getByRole("button", {name: "Beta 协作空间的更多选项"}));
    expect(within(dialog).getByRole("checkbox")).toBeChecked();
    await user.click(within(dialog).getByRole("button", {name: "从这台电脑移除"}));
    const confirmBox = within(dialog).getByTestId("desktop-workspace-remove-confirm-https://team-beta.example.com");
    expect(confirmBox).toHaveTextContent("不会退出团队");
    expect(within(dialog).queryByTestId("desktop-workspace-list")).toBeNull();
    expect(confirmBox).toHaveTextContent("停止");
    await user.click(within(confirmBox).getByRole("button", {name: "取消"}));
    expect(calls.filter(call => call.url === "/desktop/v1/workspaces/manage")).toHaveLength(1);
    await user.click(within(dialog).getByRole("button", {name: "从这台电脑移除"}));
    await user.click(
      within(dialog).getByTestId("desktop-workspace-confirm-remove-https://team-beta.example.com"),
    );
    await within(dialog).findByTestId("desktop-workspace-list");
    await waitFor(() =>
      expect(
        within(dialog).queryByTestId("desktop-workspace-item-https://team-beta.example.com"),
      ).toBeNull(),
    );
  });

  it("hides background controls for teams with no connected node and keeps removal local", async () => {
    const snapshot = makeWorkspacesFixture();
    for (const item of snapshot.items) {
      item.node_managed = false;
      item.node_online = false;
      item.solo_running = false;
    }
    snapshot.items[0].account_display_name = null;
    setDesktopBootContextForTest({imOrigin: snapshot.active_storage_key, contextEpoch: 2, platform: "darwin-arm64"});
    globalThis.fetch = vi.fn(async () => Response.json(snapshot));
    const close = vi.fn();
    const user = userEvent.setup();
    render(<DesktopWorkspaceSwitchDialog open onClose={close} />);
    await user.click(await screen.findByRole("button", {name: "Beta 协作空间的更多选项"}));
    expect(screen.queryByText("本机空间")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    await user.click(screen.getByRole("button", {name: "从这台电脑移除"}));
    expect(screen.getByText(/不会退出团队/)).not.toHaveTextContent("停止");
    await user.keyboard("{Escape}");
    expect(screen.queryByText(/不会退出团队/)).toBeNull();
    expect(close).not.toHaveBeenCalled();
  });

  it("keeps local options accessible while joining the first remote crew", async () => {
    const snapshot = makeWorkspacesFixture();
    const solo = snapshot.items[0];
    solo.is_active = true;
    snapshot.items = [solo];
    snapshot.active_storage_key = solo.storage_key;
    setDesktopBootContextForTest({ imOrigin: solo.im_origin, workspaceMode: "solo", contextEpoch: 1, platform: "darwin-arm64" });
    globalThis.fetch = vi.fn(async () => Response.json(snapshot));
    const user = userEvent.setup();
    render(<DesktopWorkspaceSwitchDialog open onClose={() => {}} />);
    const input = await screen.findByRole("textbox");
    await user.type(input, "https://crew.example.com");
    await user.click(screen.getByRole("button", { name: "本机团队的更多选项" }));
    expect(screen.getByRole("checkbox")).toBeChecked();
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(screen.getByRole("textbox")).toHaveValue("https://crew.example.com");
  });

  it("exposes 1-click saved workspace switching inside DesktopServerBar on unauthenticated screens", async () => {
    const assignMock = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, assign: assignMock, href: "http://127.0.0.1:43123/login" },
    });

    setDesktopBootContextForTest({
      imOrigin: "https://team-alpha.example.com",
      contextEpoch: 2,
      platform: "darwin-arm64",
      workspaceMode: "remote",
      storageKey: "https://team-alpha.example.com",
      soloAvailable: true,
      soloStartupState: "ready",
    });

    const requests: Array<{ url: string; body?: unknown }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ url, body });
      if (url === "/desktop/v1/workspaces") {
        return Response.json(makeWorkspacesFixture());
      }
      if (url === "/desktop/v1/server") {
        return Response.json({
          im_origin: "https://team-beta.example.com",
          context_epoch: 3,
          platform: "darwin-arm64",
          seed_ready: true,
          seed_error: null,
          seed_error_guidance: null,
          host_log_path: "/tmp/host.log",
          pending_server_switch: null,
          deep_link_error: null,
          workspace_mode: "remote",
          storage_key: "https://team-beta.example.com",
          solo_available: true,
          solo_startup_state: "ready",
          solo_startup_error: null,
          last_remote_im_origin: "https://team-beta.example.com",
        });
      }
      return Response.json({});
    }) as typeof fetch;

    const user = userEvent.setup();
    render(<DesktopServerBar />);

    await user.click(screen.getByRole("button", { name: "切换服务" }));
    const quickBtn = await screen.findByTestId(
      "desktop-server-bar-quick-https://team-beta.example.com",
    );
    expect(quickBtn).toHaveTextContent("Beta 协作空间");
    await user.click(quickBtn);

    await waitFor(() =>
      expect(requests).toContainEqual({
        url: "/desktop/v1/server",
        body: { mode: "remote", im_origin: "https://team-beta.example.com" },
      }),
    );
    expect(assignMock).toHaveBeenCalledWith("/login");
  });

  it("prefills the official origin on first join and lets a paste replace it without switching", async () => {
    setDesktopBootContextForTest({
      imOrigin: "http://127.0.0.1:18011", contextEpoch: 1, platform: "darwin-arm64",
      workspaceMode: "solo", storageKey: "solo://local", soloAvailable: true,
    });
    const snapshot = makeWorkspacesFixture();
    const fetchMock = vi.fn(async () => Response.json({
      ...snapshot, active_storage_key: "solo://local", items: snapshot.items.slice(0, 1),
    }));
    globalThis.fetch = fetchMock as typeof fetch;
    const user = userEvent.setup();
    render(<DesktopWorkspaceSwitchDialog open onClose={() => {}} />);
    const input = await screen.findByRole("textbox");
    expect(input).toHaveValue("https://im.nanoim.win");
    await user.paste("http://192.168.1.80:8011/register?invite=ABCD-EFGH");
    expect(await screen.findByTestId("desktop-invite-target-confirmation")).toHaveTextContent("192.168.1.80:8011");
    expect(screen.getByTestId("desktop-workspace-private-http-hint")).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("requires target confirmation before switching to a pasted invitation and opens its registration route", async () => {
    const assign = vi.fn();
    Object.defineProperty(window, "location", {configurable:true,value:{...originalLocation,assign}});
    setDesktopBootContextForTest({imOrigin:"https://team-alpha.example.com",contextEpoch:2,platform:"darwin-arm64",workspaceMode:"remote",storageKey:"https://team-alpha.example.com",soloAvailable:true});
    const switches: unknown[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/desktop/v1/workspaces") return Response.json(makeWorkspacesFixture());
      if (String(input) === "/desktop/v1/server") {
        switches.push(JSON.parse(String(init?.body)));
        return Response.json({im_origin:"https://invited.example.com",context_epoch:3,platform:"darwin-arm64",seed_ready:true,seed_error:null,seed_error_guidance:null,host_log_path:"/tmp/host.log",pending_server_switch:null,deep_link_error:null,workspace_mode:"remote",storage_key:"https://invited.example.com",solo_available:true,solo_startup_state:"ready",solo_startup_error:null,last_remote_im_origin:"https://invited.example.com"});
      }
      return Response.json({});
    }) as typeof fetch;
    const user = userEvent.setup();
    render(<DesktopWorkspaceSwitchDialog open onClose={() => {}} />);
    await user.click(await screen.findByTestId("desktop-toggle-add-team"));
    expect(screen.queryByTestId("desktop-workspace-list")).toBeNull();
    const input = screen.getByRole("textbox");
    await user.clear(input);
    await user.type(input,"https://invited.example.com/register?invite=ABCD-EFGH");
    expect(await screen.findByTestId("desktop-invite-target-confirmation")).toHaveTextContent("invited.example.com");
    expect(switches).toEqual([]);
    expect(assign).not.toHaveBeenCalled();
    await user.clear(input);
    expect(screen.queryByTestId("desktop-invite-target-confirmation")).toBeNull();
    await user.type(input, "https://invited.example.com/register?invite=NEW-CODE");
    await user.click(screen.getByRole("button",{name:"继续加入"}));
    await waitFor(() => expect(switches).toEqual([{mode:"remote",im_origin:"https://invited.example.com"}]));
    expect(assign).toHaveBeenCalledWith("/register?invite=NEW-CODE");
  });

});
