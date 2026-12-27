import { desktopManifest } from '../test/desktop-release';
import { createTestQueryClient, withDataRouter } from "../test/query-providers";
import "fake-indexeddb/auto";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { appRoutes } from "../app/router";
import { useAuthStore } from "../features/auth/auth-store";
import { resetComposerStores } from "../features/chat/components/composer-draft-store";
import { ToolDetailBody } from "../features/chat/components/tool-detail-renderers";
import { AgentTrajectory } from "../features/settings/agents/agent-trajectory";
import { setLanguage } from "../i18n";
import { renderRouter, TEST_ACCESS_TOKEN, TEST_AUTH_USER } from "../test/render-router";
import { setDesktopBootContextForTest } from "./desktop-context";
import { WorkspaceAgentContext } from "./use-desktop-local-agents";

describe("Crewden Desktop local computer admin, direct trajectory, and path safety", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    setLanguage("zh");
    resetComposerStores();
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    setDesktopBootContextForTest(undefined);
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("keeps a new Gateway's startup failure visible when Computers switches to the managed card", async () => {
    const user = userEvent.setup();
    setDesktopBootContextForTest({ imOrigin: "https://im.example", contextEpoch: 1, platform: "win32-x64" });
    let bound = false;
    globalThis.fetch = vi.fn(async (input) => {
      const path = new URL(String(input), window.location.origin).pathname;
      if (path === "/desktop/v1/local-node/connect") {
        bound = true;
        return Response.json({ ok: true, autostart: true, ownership: "managed_online", node_id: "win", node_name: "Windows", ready: false });
      }
      if (path === "/desktop/v1/local-node/inspect") {
        return Response.json(bound
          ? { ownership: "managed_stopped", node_id: "win", node_name: "Windows", running: false, logs: ["Error: startup database unavailable"] }
          : { ownership: "unbound", node_name: "Windows" });
      }
      if (path.split("?")[0] === "/im/v1/nodes") return Response.json([]);
      return Response.json({items: [], max_event_id: 0});
    }) as typeof fetch;
    renderRouter({ routes: appRoutes, initialEntries: ["/settings/nodes"] });
    await user.click(await screen.findByRole("button", {name: "连接本机节点"}));
    expect(await screen.findByTestId("nodes-local-row")).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent("Error: startup database unavailable");
    expect(screen.getByRole("button", {name: "重试连接"})).toBeEnabled();
  });

  it("keeps computer settings unavailable until an inspection supplies the bound configuration", async () => {
    const user = userEvent.setup();
    setDesktopBootContextForTest({imOrigin: "https://im.example", contextEpoch: 1, platform: "win32-x64"});
    let bound = false;
    globalThis.fetch = vi.fn(async (input) => {
      const path = new URL(String(input), window.location.origin).pathname;
      if (path === "/desktop/v1/local-node/connect") {
        bound = true;
        return Response.json({ok: true, autostart: true, ownership: "managed_online", node_id: "win", node_name: "Windows", ready: false});
      }
      if (path === "/desktop/v1/local-node/inspect") {
        return bound ? Response.json({code: "local_inspect_failed"}, {status: 500}) : Response.json({ownership: "unbound", node_name: "Windows"});
      }
      if (path.split("?")[0] === "/im/v1/nodes") return Response.json([]);
      return Response.json({items: [], max_event_id: 0});
    }) as typeof fetch;
    renderRouter({routes: appRoutes, initialEntries: ["/settings/nodes"]});
    await user.click(await screen.findByRole("button", {name: "连接本机节点"}));
    expect(await screen.findByRole("button", {name: "重新检查"})).toBeEnabled();
    expect(screen.queryByTestId("desktop-local-computer-card")).toBeNull();
    expect(screen.queryByRole("button", {name: "连接本机节点"})).toBeNull();
  });

  it.each([
    { ready: false, connected: false, remote: "offline", label: "正在启动运行环境" },
    { ready: true, connected: true, remote: "offline", label: "尚未连接到 IM" },
    { ready: true, connected: false, remote: "online", label: "尚未连接到 IM" },
  ])("shows $label on a running local process whose computer is not online", async ({ ready, connected, remote, label }) => {
    setDesktopBootContextForTest({ imOrigin: "https://im.example", contextEpoch: 1, platform: "win32-x64" });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.startsWith("/desktop/v1/local-node/inspect")) {
        return Response.json({ ownership: "managed_online", node_id: "win", node_name: "Windows", running: true, ready, connected });
      }
      if (path.split("?")[0] === "/im/v1/nodes") {
        return Response.json([{ node_id: "win", node_name: "Windows", owner_id: TEST_AUTH_USER.owner_id, status: remote }]);
      }
      return Response.json({ items: [], max_event_id: 0 });
    }) as typeof fetch;
    renderRouter({ routes: appRoutes, initialEntries: ["/settings/nodes"] });
    const row = within(await screen.findByTestId("nodes-local-row"));
    expect(row.getByText(label)).toBeInTheDocument();
    expect(row.queryByText("在线 · 运行正常")).toBeNull();
    // Navigate into the unified full-width detail page to verify disabled create-assistant & active stop control.
    await userEvent.click(row.getByRole("button", { name: /Windows/ }));
    const detail = within(await screen.findByTestId("desktop-local-node-detail"));
    expect(detail.getByText(label)).toBeInTheDocument();
    expect(detail.getByRole("button", { name: /创建助手|新建助手/ })).toBeDisabled();
    expect(detail.getByRole("button", { name: "停止" })).toBeEnabled();
  });

  it("renders '这台电脑' card with rename, update banner, autostart switch, rollback draft preservation, and workspace path safety", async () => {
    const user = userEvent.setup();
    setDesktopBootContextForTest({
      imOrigin: "https://im.example",
      contextEpoch: 1,
      platform: "darwin-arm64",
    });

    const localNode = {
      node_id: "local-1",
      owner_id: TEST_AUTH_USER.owner_id,
      node_name: "Air-Studio",
      alias: null,
      status: "online",
      version: "2.4.0",
      agent_count: 1,
      relay_enabled: true,
      reporting_enabled: true,
      last_heartbeat_at: "2026-11-25T10:00:00Z",
      last_error: null,
      update: {
        installation:"managed", available:true, operation:null, current: { kind:"managed", version: "2.4.0", platform: "desktop-darwin-arm64" },
        target: desktopManifest("2.4.1"),
        reason: "available",
        install_command: "",
      },
    };
    const remoteNode = {
      ...localNode,
      node_id: "remote-1",
      node_name: "Team-Build-Server",
      update: undefined,
    };

    let autostart = true;
    const probePayloads: Record<string, unknown>[] = [];
    const refreshCalls: number[] = [];
    const savedConfigPayloads: Record<string, unknown>[] = [];
    const savedNetworkProxyPayloads: Record<string, unknown>[] = [];
    let networkProxyState = {
      revision: 1,
      mode: "manual" as "system" | "manual" | "direct",
      manual: {
        url: "http://127.0.0.1:7890",
        no_proxy: "localhost,127.0.0.1,::1",
        username: "w00123",
        has_password: true,
      },
      system_observed: {
        enabled: false,
        http_url: null,
        https_url: null,
        socks_url: null,
        bypass_list: "",
        pac_detected: false,
        active_origin: null,
        has_saved_password: false,
      },
      effective: {
        route: "manual_proxy" as "direct" | "system_proxy" | "manual_proxy",
        display_url: "http://127.0.0.1:7890" as string | null,
        protocol: "http" as "http" | "https" | "socks5" | null,
      },
      auth_required: null,
    };
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/desktop/v1/network-proxy") {
        if (init?.method === "PUT") {
          const body = JSON.parse(String(init.body ?? "{}"));
          savedNetworkProxyPayloads.push(body);
          networkProxyState = {
            ...networkProxyState,
            revision: networkProxyState.revision + 1,
            mode: body.mode,
            manual: body.manual
              ? {
                  url: body.manual.url,
                  no_proxy: body.manual.no_proxy,
                  username: body.manual.username,
                  has_password: body.manual.clear_password ? false : Boolean(body.manual.password || networkProxyState.manual.has_password),
                }
              : {
                  ...networkProxyState.manual,
                  has_password: body.mode === "manual" ? networkProxyState.manual.has_password : false,
                },
            effective: body.mode === "manual"
              ? {
                  route: "manual_proxy",
                  display_url: body.manual?.url ?? networkProxyState.manual.url,
                  protocol: String(body.manual?.url ?? "").startsWith("socks5://") ? "socks5" : "http",
                }
              : { route: "direct", display_url: null, protocol: null },
          };
          return Response.json(networkProxyState);
        }
        return Response.json(networkProxyState);
      }
      if (url.startsWith("/desktop/v1/local-node/inspect")) {
        return Response.json({
          ownership: "managed_online",
          node_id: "local-1",
          node_name: "Air-Studio",
          running: true,
          ready: true,
          connected: true,
          active_tasks: 2,
          version: "2.4.0",
          autostart,
          worker_runtime: "dsh",
          worker_runtimes: ["dsh"],
          workers: [
            {
              runtime: "dsh",
              available: true,
              resolved_path: "C:\\Users\\alice\\AppData\\Local\\CrewdenDesktop\\runtime\\node.exe",
              detail: "内置受管 DSH 运行时已就绪",
              model_probe_status: "ready",
              default_model: "deepseek:deepseek-chat",
              models: [{ id: "deepseek:deepseek-chat", is_default: true }],
            },
            {
              runtime: "codex",
              available: true,
              resolved_path: "/opt/homebrew/bin/codex",
              detail: "Found",
              model_probe_status: "ready",
              default_model: "gpt-5.4",
              models: [{ id: "gpt-5.4", is_default: true }, { id: "o4-mini" }],
            },
            { runtime: "claude", available: false, resolved_path: null, detail: "Not found", model_probe_status: "unavailable", default_model: null, models: [] },
            { runtime: "antigravity", available: true, resolved_path: "/opt/homebrew/bin/agy", detail: "Found", model_probe_status: "unprobed", default_model: null, models: [] },
          ],
          proxy: {
            enabled: true,
            url: "http://127.0.0.1:7890",
            no_proxy: "localhost,127.0.0.1,::1",
            username: "w00123",
            has_password: true,
          },
          tool_approval_model: null,
          registered_models: [{ name: "deepseek:deepseek-chat", display_name: "DeepSeek Chat" }],
          environment: [{ key: "SEARXNG_URL", value: "http://127.0.0.1:8888" }],
          agents: [{ agent_id: "local-agent", display_name: "研发助手 E1", workspace_root: "/tmp/ws" }],
          logs: ["[10:00:00] INFO gateway ready", "[10:01:00] WARN proxy retry"],
        });
      }
      if (url === "/desktop/v1/local-node/refresh-workers") {
        refreshCalls.push(1);
        return new Response(
          JSON.stringify({
            workers: [
              { runtime: "dsh", available: true, resolved_path: null, detail: "Ready", model_probe_status: "ready", default_model: "deepseek:deepseek-chat", models: [{ id: "deepseek:deepseek-chat", is_default: true }] },
              { runtime: "codex", available: true, resolved_path: "/opt/homebrew/bin/codex", detail: "Found", model_probe_status: "ready", default_model: "gpt-5.4", models: [{ id: "gpt-5.4", is_default: true }, { id: "o4-mini" }, { id: "gpt-5.4-mini" }] },
              { runtime: "claude", available: false, resolved_path: null, detail: "Not found", model_probe_status: "unavailable", default_model: null, models: [] },
              { runtime: "antigravity", available: true, resolved_path: "/opt/homebrew/bin/agy", detail: "Found", model_probe_status: "ready", default_model: "gemini-3-pro", models: [{ id: "gemini-3-pro", is_default: true }] },
            ],
            worker_runtimes: [],
            delegated_to_daemon: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === "/desktop/v1/local-node/lifecycle") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        if (body.action === "autostart") autostart = Boolean(body.enabled);
        return Response.json({
          ownership: "managed_online",
          node_id: "local-1",
          node_name: "Air-Studio",
          running: true,
          ready: true,
          autostart,
        });
      }
      if (url === "/desktop/v1/local-node/probe-workers") {
        probePayloads.push(JSON.parse(String(init?.body)));
        return Response.json({ workers: [] });
      }
      if (url === "/desktop/v1/local-node/config") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        savedConfigPayloads.push(body);
        if (String(body.proxy?.url ?? "").startsWith("socks")) {
          return Response.json({
            error: "invalid_proxy_scheme",
            detail: "Only http:// and https:// proxies are supported; socks:// is not supported",
          }, { status: 422 });
        }
        return Response.json({
          ownership: "managed_online",
          node_id: "local-1",
          node_name: "Air-Studio",
          running: true,
          ready: true,
          active_tasks: 1,
          autostart,
          restarted: false,
          worker_runtime: body.worker_runtime ?? "dsh",
          worker_runtimes: body.worker_runtimes ?? ["dsh"],
          workers: [
            { runtime: "dsh", available: true, resolved_path: null, detail: "Ready", model_probe_status: "ready", default_model: "deepseek:deepseek-chat", models: [{ id: "deepseek:deepseek-chat", is_default: true }] },
            { runtime: "codex", available: true, resolved_path: "/opt/homebrew/bin/codex", detail: "Found", model_probe_status: "ready", default_model: "gpt-5.4", models: [{ id: "gpt-5.4", is_default: true }, { id: "o4-mini" }] },
            { runtime: "claude", available: false, resolved_path: null, detail: "Not found", model_probe_status: "unavailable", default_model: null, models: [] },
            { runtime: "antigravity", available: true, resolved_path: "/opt/homebrew/bin/agy", detail: "Found", model_probe_status: "ready", default_model: "gemini-3-pro", models: [{ id: "gemini-3-pro", is_default: true }] },
          ],
          tool_approval_model: body.tool_approval_model ?? null,
          registered_models: [{ name: "deepseek:deepseek-chat", display_name: "DeepSeek Chat" }],
          proxy: body.proxy
            ? {
                enabled: Boolean(body.proxy.enabled),
                url: body.proxy.url ?? "",
                no_proxy: body.proxy.no_proxy ?? "localhost,127.0.0.1",
                ...(body.proxy.username ? { username: body.proxy.username } : {}),
                ...(body.proxy.password || (!body.proxy.clear_password && body.proxy.username !== "")
                  ? { has_password: true }
                  : {}),
              }
            : { enabled: true, url: "http://127.0.0.1:7890", no_proxy: "localhost,127.0.0.1" },
          environment: body.environment ?? [],
        });
      }
      if (url === "/im/v1/nodes") {
        return Response.json([localNode, remoteNode]);
      }
      return Response.json({ items: [], max_event_id: 0 });
    }) as typeof fetch;

    renderRouter({ routes: appRoutes, initialEntries: ["/settings/nodes"] });

    // Local node is pinned at top of the unified directory alongside remote nodes.
    const localRow = await screen.findByTestId("nodes-local-row");
    expect(within(localRow).getByRole("heading", { name: "Air-Studio" })).toBeInTheDocument();
    expect(within(localRow).getByRole("link", { name: /创建助手|新建助手/ })).toHaveAttribute(
      "href",
      "/settings/nodes/local-1/agents/new",
    );
    expect(screen.getByRole("heading", { name: "Team-Build-Server" })).toBeInTheDocument();

    // Enter the unified full-width Node Detail page for the local node.
    await user.click(within(localRow).getByRole("button", { name: /Air-Studio/ }));
    const localCard = await screen.findByTestId("desktop-local-node-detail");
    expect(within(localCard).getByRole("heading", { name: "Air-Studio" })).toBeInTheDocument();
    expect(within(localCard).getByRole("link", { name: /创建助手|新建助手/ })).toHaveAttribute(
      "href",
      "/settings/nodes/local-1/agents/new",
    );

    const autostartSwitch = within(localCard).getByRole("switch", { name: "开机登录自启" });
    expect(autostartSwitch).toHaveAttribute("aria-checked", "true");
    await user.click(autostartSwitch);
    await waitFor(() => expect(autostartSwitch).toHaveAttribute("aria-checked", "false"));

    autostart = true;
    act(() => { window.dispatchEvent(new Event("crewden:login-autostart-changed")); });
    await waitFor(() => expect(autostartSwitch).toHaveAttribute("aria-checked", "true"));

    // Execution engines and safety review are directly visible on the full-width detail page (zero nested cards).
    expect(within(localCard).getByText("内置默认引擎（开箱即用）")).toBeInTheDocument();
    expect(within(localCard).getByText("随客户端内置 · 无需额外安装")).toBeInTheDocument();
    expect(within(localCard).queryByText(/node\.exe|DSH/)).toBeNull();
    expect(within(localCard).getByLabelText("安全审核模型")).toBeInTheDocument();
    expect(within(localCard).getByText(/Antigravity/)).toBeInTheDocument();
    expect(within(localCard).getByText(/已发现 2 个模型/)).toBeInTheDocument();
    // Uninstalled CLI must NOT claim engine default still works and checkbox renders explicit checkmark
    expect(within(localCard).queryByText(/仍可使用该引擎默认模型/)).toBeNull();
    expect(within(localCard).getByText("安装后自动探测可用模型")).toBeInTheDocument();
    const dshCheckIndicator = within(localCard).getByRole("checkbox", { name: /内置默认引擎/ });
    expect(dshCheckIndicator).toHaveClass("checked");
    expect(dshCheckIndicator).toHaveTextContent("✓");
    // Refresh models button calls /desktop/v1/local-node/refresh-workers
    await user.click(within(localCard).getByRole("button", { name: "刷新模型" }));
    await waitFor(() => expect(refreshCalls).toHaveLength(1));
    expect(await within(localCard).findByText(/已发现 3 个模型/)).toBeInTheDocument();
    // Zero-selection guard disables save and shows alert
    const dshCheckbox = within(localCard).getByRole("checkbox", { name: /内置默认引擎/ });
    const codexCheckbox = within(localCard).getByRole("checkbox", { name: /Codex CLI/ });
    expect(dshCheckbox).toHaveAttribute("aria-checked", "true");
    await user.click(dshCheckbox);
    expect(within(localCard).getByText(/至少需要勾选 1 个/)).toBeInTheDocument();
    expect(within(localCard).getByRole("button", { name: "保存设置" })).toBeDisabled();
    // Multi-select dsh + codex without changing proxy/env hot-applies directly even when active_tasks > 0 (no restart modal!)
    await user.click(dshCheckbox);
    await user.click(codexCheckbox);
    expect(dshCheckbox).toHaveAttribute("aria-checked", "true");
    expect(codexCheckbox).toHaveAttribute("aria-checked", "true");
    await user.click(within(localCard).getByRole("button", { name: "保存设置" }));
    expect(within(localCard).queryByRole("button", { name: "确认立即保存并重启" })).toBeNull();
    expect(await within(localCard).findByText(/已免重启热更新生效/)).toBeInTheDocument();
    expect(savedConfigPayloads[0]).toMatchObject({
      worker_runtimes: ["dsh", "codex"],
      worker_runtime: "dsh",
    });

    // Local card shows read-only active proxy route summary (no nested dual-save form) and opens the unified proxy modal.
    expect(await within(localCard).findByTestId("local-node-proxy-summary-route")).toHaveTextContent("http://127.0.0.1:7890");
    await user.click(within(localCard).getByTestId("local-node-proxy-summary-configure"));
    const proxyDialog = await screen.findByRole("dialog");
    const proxyInput = (await within(proxyDialog).findByLabelText("代理地址")) as HTMLInputElement;
    const proxyUserInput = within(proxyDialog).getByLabelText("代理账号（可选）") as HTMLInputElement;
    const proxyPassInput = within(proxyDialog).getByLabelText("代理密码（可选）") as HTMLInputElement;
    expect(proxyInput).toBeEnabled();
    expect(proxyUserInput).toHaveValue("w00123");
    expect(proxyPassInput).toHaveValue("");
    expect(proxyPassInput.type).toBe("password");
    expect(within(proxyDialog).getByTestId("desktop-proxy-password-status")).toHaveTextContent("已保存密码（留空沿用）");
    expect(within(proxyDialog).getByTestId("desktop-network-proxy-status")).toHaveTextContent("http://127.0.0.1:7890");

    // Invalid socks:// scheme is intercepted upfront while preserving user draft.
    await user.clear(proxyInput);
    await user.type(proxyInput, "socks://127.0.0.1:1080");
    expect(probePayloads).toHaveLength(0);
    await user.click(within(proxyDialog).getByTestId("desktop-network-proxy-save-btn"));
    expect(await within(proxyDialog).findByTestId("desktop-network-proxy-save-error")).toHaveTextContent(/不支持 socks:\/\//);
    expect(savedNetworkProxyPayloads).toHaveLength(0);
    expect(proxyInput).toHaveValue("socks://127.0.0.1:1080");

    // Pasting a new authenticated proxy URL splits cleanly and hot-applies via /desktop/v1/network-proxy WITHOUT restarting local node.
    fireEvent.paste(proxyInput, {
      clipboardData: {
        getData: () => "http://w00456:P@ss:99@proxyhk.huawei.com:8080",
      },
    });
    expect(proxyInput).toHaveValue("http://proxyhk.huawei.com:8080");
    expect(proxyUserInput).toHaveValue("w00456");
    expect(proxyPassInput).toHaveValue("P@ss:99");
    await user.click(within(proxyDialog).getByTestId("desktop-network-proxy-save-btn"));
    await waitFor(() => expect(savedNetworkProxyPayloads).toHaveLength(1));
    expect(savedNetworkProxyPayloads[0]).toMatchObject({
      expected_revision: 1,
      mode: "manual",
      manual: {
        url: "http://proxyhk.huawei.com:8080",
        username: "w00456",
        password: "P@ss:99",
      },
    });
    expect(savedConfigPayloads).toHaveLength(1);
    await user.keyboard("{Escape}");

    // Expand collapsible Advanced & Diagnostics to edit custom environment variables (triggers active-task restart confirmation).
    await user.click(within(localCard).getByRole("button", { name: /高级与诊断/ }));
    await user.click(within(localCard).getByRole("button", { name: /\+ 添加变量/ }));
    const envNameInputs = within(localCard).getAllByLabelText("环境变量名");
    const envValInputs = within(localCard).getAllByLabelText("环境变量值");
    await user.type(envNameInputs[envNameInputs.length - 1]!, "CUSTOM_FLAG");
    await user.type(envValInputs[envValInputs.length - 1]!, "1");
    await user.click(within(localCard).getByRole("button", { name: "保存并重启生效" }));
    expect(savedConfigPayloads).toHaveLength(1);
    await user.click(within(localCard).getByRole("button", { name: "确认立即保存并重启" }));
    await waitFor(() => expect(savedConfigPayloads).toHaveLength(2));
    expect(savedConfigPayloads[1]).toMatchObject({
      confirm_restart: true,
      worker_runtimes: ["dsh", "codex"],
      worker_runtime: "dsh",
    });
    expect(savedConfigPayloads[1]).not.toHaveProperty("proxy");

    const qc = createTestQueryClient();
    useAuthStore.setState({ user: TEST_AUTH_USER, accessToken: TEST_ACCESS_TOKEN, hydrated: true });
    const router = createMemoryRouter([
      {
        path: "/",
        element: (
          <WorkspaceAgentContext.Provider value="local-agent">
            <div data-testid="md-card">
              <ToolDetailBody
                call={{
                  id: "1",
                  name: "read",
                  status: "completed",
                  input: {},
                  detail: {
                    native_view: {
                      card: "read",
                      path: "reports/audit.md",
                      totalLines: 1,
                      offset: 1,
                      lines: [{ number: 1, text: "# Audit" }],
                    },
                  },
                }}
              />
            </div>
            <div data-testid="sh-card">
              <ToolDetailBody
                call={{
                  id: "2",
                  name: "edit",
                  status: "completed",
                  input: {},
                  detail: {
                    native_view: {
                      card: "diff",
                      diffs: [{ path: "scripts/run.sh", oldText: "echo old", newText: "echo hi" }],
                    },
                  },
                }}
              />
            </div>
          </WorkspaceAgentContext.Provider>
        ),
      },
    ]);
    render(withDataRouter(qc, router));
    const mdCard = await screen.findByTestId("md-card");
    await waitFor(() => expect(within(mdCard).getByRole("button", { name: "reports/audit.md" })).toBeInTheDocument());
    expect(within(mdCard).queryByRole("button", { name: /打开文件|在 Finder 中显示|预览/ })).toBeNull();

    const shCard = screen.getByTestId("sh-card");
    expect(within(shCard).getByRole("button", { name: "scripts/run.sh" })).toBeInTheDocument();
    expect(within(shCard).queryByRole("button", { name: /打开文件|在 Finder 中显示|预览/ })).toBeNull();
  }, 15000);

  it("connects AgentTrajectory directly over /desktop/ws/trajectory when prepared in local mode", async () => {
    setDesktopBootContextForTest({
      imOrigin: "https://im.example",
      contextEpoch: 1,
      platform: "darwin-arm64",
    });
    useAuthStore.setState({ user: TEST_AUTH_USER, accessToken: TEST_ACCESS_TOKEN, revision: 1, hydrated: true });

    const sockets: { url: string; readyState: number; onmessage?: (e: { data: string }) => void }[] = [];
    class FakeWS {
      static OPEN = 1;
      readyState = 1;
      onmessage?: (e: { data: string }) => void;
      onclose?: () => void;
      onerror?: () => void;
      send = vi.fn();
      close = vi.fn();
      constructor(readonly url: URL | string) {
        sockets.push(this as never);
      }
    }
    vi.stubGlobal("WebSocket", FakeWS);
    vi.stubGlobal(
      "MessageChannel",
      class {
        port1 = { close: vi.fn(), start: vi.fn(), postMessage: vi.fn(), onmessage: null };
        port2 = { close: vi.fn(), start: vi.fn(), postMessage: vi.fn(), onmessage: null };
      },
    );
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "/desktop/v1/trajectory/prepare") {
        return Response.json({ mode: "local", ticket: "local-ticket-1" });
      }
      throw new Error(`Unexpected fetch: ${String(input)}`);
    }) as typeof fetch;

    const { container } = render(
      <AgentTrajectory agentId="local-agent" sessionId="child-unsynced" positions={{}} onBack={() => {}} />,
    );
    await waitFor(() => expect(sockets).toHaveLength(1));
    expect(String(sockets[0].url)).toContain("/desktop/ws/trajectory?");
    expect(String(sockets[0].url)).toContain("ticket=local-ticket-1");

    const frame = container.querySelector("iframe")!;
    vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
    act(() => sockets[0].onmessage?.({ data: JSON.stringify({ type: "ready", version: "0.2.1" }) }));
    act(() => window.dispatchEvent(new MessageEvent("message", { source: frame.contentWindow, data: { type: "nano-trajectory-ready" } })));
    expect(screen.getByRole("status")).toHaveTextContent("本机直读 · 实时更新 · 只读");
  });
});
