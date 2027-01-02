import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { appRoutes } from "../../app/router";
import { setDesktopBootContextForTest } from "../../desktop/desktop-context";
import { makeSnapshot } from "../../desktop/desktop-updater-test-fixture";
import { setLanguage } from "../../i18n";
import { renderRouter, TEST_AUTH_USER } from "../../test/render-router";
import { isSettingsCenterPath } from "./settings-center-nav";

const fetchMock = vi.fn();
globalThis.fetch = fetchMock as typeof fetch;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function installApiMocks(options?: { summaryAvailable?: boolean; nodes?: unknown[] }) {
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url === "/im/v1/usage/consent") {
      return json({
        enabled: false,
        available: false,
        receiver: "",
        policy_version: "1",
        retention_days: 90,
        scope: "current_server_account",
        generation: "",
        suspended: false,
        summary_available: options?.summaryAvailable ?? false,
      });
    }
    if (url.startsWith("/im/v1/nodes")) return json(options?.nodes ?? []);
    if (url === "/im/v1/account" || url === "/im/v1/me") {
      return json({
        ...TEST_AUTH_USER,
        user_id: TEST_AUTH_USER.id,
        signature: "",
      });
    }
    if (url === "/im/v1/agents" || url.startsWith("/im/v1/agents?")) return json([]);
    if (url === "/im/v1/personal-agent") return json({ binding: null, creation: null });
    if (url === "/im/v1/sync?view=cursor") return json({ items: [], max_event_id: 0 });
    if (url === "/im/v1/conversations") return json({ items: [] });
    if (url === "/desktop/v1/network-proxy") {
      return json({
        mode: "system",
        manual: { url: "", no_proxy: "", username: null, has_password: false },
        effective: { route: "direct", display_url: null },
        auth_required: null,
        revision: 1,
      });
    }
    if (url === "/desktop/v1/updater") {
      return json(makeSnapshot({ current_version: "2.14.0", phase: "idle", mode: null }));
    }
    return json({}, 200);
  });
}

beforeEach(() => {
  setLanguage("zh");
  setDesktopBootContextForTest(undefined);
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1280 });
  fetchMock.mockReset();
});

afterEach(() => {
  setDesktopBootContextForTest(undefined);
  fetchMock.mockReset();
});

describe("Settings Center IA and role/mode gating", () => {
  it("matches only Settings Center paths and excludes top-level Agents routes", () => {
    expect(isSettingsCenterPath("/settings/account")).toBe(true);
    expect(isSettingsCenterPath("/settings/general")).toBe(true);
    expect(isSettingsCenterPath("/settings/nodes")).toBe(true);
    expect(isSettingsCenterPath("/settings/nodes/node-1")).toBe(true);
    expect(isSettingsCenterPath("/settings/models")).toBe(true);
    expect(isSettingsCenterPath("/settings/company")).toBe(true);
    expect(isSettingsCenterPath("/settings/policies")).toBe(true);
    expect(isSettingsCenterPath("/settings/usage")).toBe(true);
    expect(isSettingsCenterPath("/settings/remote-access")).toBe(true);

    expect(isSettingsCenterPath("/settings/agents")).toBe(false);
    expect(isSettingsCenterPath("/settings/agents/new")).toBe(false);
    expect(isSettingsCenterPath("/settings/agents/agent-1")).toBe(false);
    expect(isSettingsCenterPath("/settings/nodes/node-1/agents/new")).toBe(false);
  });

  it("keeps Settings Center nav visible with Nodes active on /settings/nodes/:nodeId", async () => {
    installApiMocks({
      nodes: [
        { node_id: "node-1", node_name: "Studio", owner_id: TEST_AUTH_USER.owner_id, status: "online" },
      ],
    });
    renderRouter({ routes: appRoutes, initialEntries: ["/settings/nodes/node-1"] });

    const nav = await screen.findByTestId("settings-center-nav");
    const nodesLink = within(nav).getByTestId("settings-nav-nodes");
    expect(nodesLink).toHaveClass("is-active");
    expect(nodesLink).toHaveAttribute("aria-current", "page");
    expect(await screen.findByTestId("node-detail-page")).toBeInTheDocument();
  });

  it("shows Personal & Team groups for admins, gates Usage on summary_available, and activates the avatar ring", async () => {
    installApiMocks({ summaryAvailable: true });
    renderRouter({ routes: appRoutes, initialEntries: ["/settings/general"] });

    const nav = await screen.findByTestId("settings-center-nav");
    expect(within(nav).getByTestId("settings-nav-account")).toBeInTheDocument();
    expect(within(nav).getByTestId("settings-nav-general")).toHaveTextContent("通用与显示");
    expect(within(nav).getByTestId("settings-nav-nodes")).toBeInTheDocument();
    expect(within(nav).getByTestId("settings-nav-models")).toHaveTextContent("模型");
    expect(within(nav).getByTestId("settings-nav-team-group")).toBeInTheDocument();
    expect(within(nav).getByTestId("settings-nav-policies")).toHaveTextContent("存储容量");
    await waitFor(() => {
      expect(within(nav).getByTestId("settings-nav-usage")).toHaveTextContent("产品使用统计");
    });

    const avatarTrigger = screen.getByRole("button", { name: TEST_AUTH_USER.display_name });
    expect(avatarTrigger).toHaveAttribute("data-settings-active", "true");
  });

  it("exposes Nodes directly in the avatar popover linking into Settings Center", async () => {
    installApiMocks({
      nodes: [
        {
          node_id: "node-1",
          owner_id: TEST_AUTH_USER.id,
          node_name: "MacBook",
          status: "online",
          last_heartbeat_at: "2026-12-26T00:00:00Z",
          agent_count: 2,
          version: "2.14.0",
          relay_enabled: true,
          reporting_enabled: true,
          alias: "MacBook",
          last_error: null,
        },
      ],
    });
    renderRouter({
      routes: appRoutes,
      initialEntries: ["/settings/account"],
      auth: { ...TEST_AUTH_USER, owned_node_ids: ["node-1"] },
    });
    const avatarTrigger = await screen.findByRole("button", { name: TEST_AUTH_USER.display_name });
    fireEvent.click(avatarTrigger);
    const nodesItem = await screen.findByTestId("user-menu-nodes");
    expect(nodesItem).toHaveAttribute("href", "/settings/nodes");
    expect(await screen.findByTestId("user-menu-nodes-online")).toHaveTextContent("1 在线");
  });

  it("hides Team management group for regular members and hides Usage when summary_available is false", async () => {
    installApiMocks({ summaryAvailable: false });
    renderRouter({
      routes: appRoutes,
      initialEntries: ["/settings/account"],
      auth: { ...TEST_AUTH_USER, team_role: "member", is_company_admin: false },
    });

    const nav = await screen.findByTestId("settings-center-nav");
    expect(within(nav).queryByTestId("settings-nav-team-group")).not.toBeInTheDocument();
    expect(within(nav).queryByTestId("settings-nav-usage")).not.toBeInTheDocument();
    expect(await screen.findByTestId("account-role-meta")).toHaveTextContent(`@${TEST_AUTH_USER.username}`);
  });

  it("renders General & Desktop controls including secondary Network Proxy card on Desktop", async () => {
    setDesktopBootContextForTest({
      imOrigin: "https://im.example.test",
      contextEpoch: 1,
      platform: "darwin-arm64",
      workspaceMode: "remote",
    });
    installApiMocks({ summaryAvailable: false });
    renderRouter({ routes: appRoutes, initialEntries: ["/settings/general"] });

    expect(await screen.findByRole("heading", { name: "通用与桌面" })).toBeInTheDocument();
    const proxyRow = await screen.findByTestId("general-proxy-summary");
    expect(proxyRow).toHaveClass("settings-row");
    expect(proxyRow).not.toHaveClass("im-proxy-summary-route");
    const proxyBtn = await screen.findByTestId("general-proxy-summary-configure");
    expect(proxyBtn).toHaveClass("im-btn-muted");
    expect(proxyBtn).not.toHaveClass("im-btn-primary");
    expect(await screen.findByTestId("desktop-client-update-card")).toBeInTheDocument();
    expect(screen.queryByText("本机聊天文字")).not.toBeInTheDocument();
  });

  it("keeps Settings Center nav and avatar ring active on guardrail query deep-links", async () => {
    installApiMocks({ summaryAvailable: false });
    renderRouter({
      routes: appRoutes,
      initialEntries: ["/settings/models?node=n1&purpose=guardrail&returnTo=%2Fsettings%2Fnodes"],
    });

    const nav = await screen.findByTestId("settings-center-nav");
    expect(within(nav).getByTestId("settings-nav-models")).toHaveClass("is-active");
    const avatarTrigger = screen.getByRole("button", { name: TEST_AUTH_USER.display_name });
    expect(avatarTrigger).toHaveAttribute("data-settings-active", "true");
  });

  it("does not wrap /settings/agents with the Settings Center sidebar", async () => {
    installApiMocks();
    renderRouter({ routes: appRoutes, initialEntries: ["/settings/agents"] });
    await waitFor(() => {
      expect(screen.queryByTestId("settings-center-nav")).not.toBeInTheDocument();
    });
  });

  it("keeps Settings Center child state mounted when resizing across the 768px mobile breakpoint (A4)", async () => {
    installApiMocks({ summaryAvailable: false });
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 810 });
    renderRouter({ routes: appRoutes, initialEntries: ["/settings/general"] });

    const pageEl = await screen.findByTestId("general-settings-page");
    expect(screen.getByTestId("settings-center-nav")).toBeInTheDocument();

    // Cross 768px downward to 750px and back up to 810px — DOM node must stay the exact same mounted instance.
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 750 });
    fireEvent(window, new Event("resize"));
    await waitFor(() => {
      expect(screen.queryByTestId("settings-center-nav")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("general-settings-page")).toBe(pageEl);

    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 810 });
    fireEvent(window, new Event("resize"));
    await waitFor(() => {
      expect(screen.getByTestId("settings-center-nav")).toBeInTheDocument();
    });
    expect(screen.getByTestId("general-settings-page")).toBe(pageEl);
  });

  it("keeps Web General & Display page concise without redundant subtitle or duplicate card header (B5)", async () => {
    installApiMocks({ summaryAvailable: false });
    renderRouter({ routes: appRoutes, initialEntries: ["/settings/general"] });

    expect(await screen.findByRole("heading", { level: 1, name: "通用与显示" })).toBeInTheDocument();
    expect(screen.getByText("界面语言")).toBeInTheDocument();
    expect(screen.getByText("切换后立即生效。")).toBeInTheDocument();
    expect(screen.queryByText("管理界面语言与显示偏好")).not.toBeInTheDocument();
    expect(screen.queryByText("管理当前浏览器的界面语言。")).not.toBeInTheDocument();
  });
});
