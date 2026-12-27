import "fake-indexeddb/auto";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { appRoutes } from "../app/router";
import { composerStoreFor, resetComposerStores, writeComposerSnapshot, EMPTY_COMPOSER_SNAPSHOT } from "../features/chat/components/composer-draft-store";
import { listSendAttempts, prepareSendAttempt } from "../features/chat/components/send-attempt-store";
import { isNotificationSupported, showAgentNotification } from "../features/notifications/notification-api";
import { bindingTargetKey } from "../features/onboarding/binding-target";
import { setLanguage } from "../i18n";
import { renderRouter, TEST_ACCESS_TOKEN, TEST_AUTH_USER } from "../test/render-router";
import { createTestQueryClient, withMemoryRouter } from "../test/query-providers";
import { useAuthStore } from "../features/auth/auth-store";
import { classifyDesktopImOrigin, setDesktopBootContextForTest } from "./desktop-context";
import { DesktopNodeOnboardingBanner } from "./desktop-node-onboarding-banner";
import { DesktopDualInstallPicker } from "./desktop-install-picker";
import { DesktopServerBar } from "./desktop-server-bar";
import { DesktopServerSwitchModal } from "./desktop-server-switch-modal";
import { ProductHeader } from "../features/home/product-header";

describe("Crewden Desktop session isolation, onboarding picker, and foreign-owner guard", () => {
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

  it("isolates IndexedDB send attempts, composer drafts, and binding targets by imOrigin in Desktop mode", async () => {
    setDesktopBootContextForTest({
      imOrigin: "https://im-alpha.example",
      contextEpoch: 1,
      platform: "darwin-arm64",
    });

    await prepareSendAttempt(
      "same-user",
      "conv-1",
      { ...EMPTY_COMPOSER_SNAPSHOT, draft: "alpha message", revision: "rev-alpha" },
      { text: "alpha message", attachments: [] },
    );
    writeComposerSnapshot(composerStoreFor("same-user"), "conv-1", {
      ...EMPTY_COMPOSER_SNAPSHOT,
      draft: "alpha draft",
    });
    expect(bindingTargetKey("same-user")).toBe("nano-onboarding-binding:same-user::https://im-alpha.example");

    // Switch Desktop target server to im-beta while keeping the same userId
    setDesktopBootContextForTest({
      imOrigin: "https://im-beta.example",
      contextEpoch: 2,
      platform: "darwin-arm64",
    });

    const betaAttempts = await listSendAttempts("same-user", "conv-1");
    expect(betaAttempts).toHaveLength(0);
    expect(composerStoreFor("same-user").get("conv-1")).toBeUndefined();
    expect(bindingTargetKey("same-user")).toBe("nano-onboarding-binding:same-user::https://im-beta.example");

    // Switch back to im-alpha: pending send attempt is preserved intact
    setDesktopBootContextForTest({
      imOrigin: "https://im-alpha.example",
      contextEpoch: 3,
      platform: "darwin-arm64",
    });
    const alphaAttempts = await listSendAttempts("same-user", "conv-1");
    expect(alphaAttempts).toHaveLength(1);
    expect(alphaAttempts[0].text).toBe("alpha message");
  });

  it("suppresses WebView Notification constructor in Desktop mode so the Rust daemon is sole owner", () => {
    const FakeNotification = Object.assign(
      vi.fn(function () {
        return { close: vi.fn(), onclick: null };
      }),
      { permission: "granted" as NotificationPermission, requestPermission: vi.fn() },
    );
    vi.stubGlobal("Notification", FakeNotification);

    setDesktopBootContextForTest(null);
    expect(isNotificationSupported()).toBe(true);

    setDesktopBootContextForTest({
      imOrigin: "https://im.example",
      contextEpoch: 1,
      platform: "darwin-arm64",
    });
    expect(isNotificationSupported()).toBe(false);
    expect(showAgentNotification({ title: "Hi", body: "Body", onClick: () => {} })).toBeNull();
    expect(FakeNotification).not.toHaveBeenCalled();
  });

  it("renders side-by-side Desktop and lightweight node entries with Intel Mac guidance and unpublished fallback", async () => {
    const user = userEvent.setup();
    const recheck = vi.fn();
    render(
      <DesktopDualInstallPicker
        install={{
          available: true,
          origin: "https://im.example",
          command: "curl -fsSL 'https://im.example/install.sh' -o /tmp/nano-install.sh && bash /tmp/nano-install.sh",
          script_url: "https://im.example/install.sh",
          windows_x64: {
            download_url: "https://im.example/Crewden-Setup-x64.exe",
            connect_url: "crewden://connect?origin=https%3A%2F%2Fim.example",
          },
          desktop_darwin_arm64: {
            download_url: "https://im.example/Crewden-Desktop-arm64.dmg",
            connect_url: "crewden-desktop://connect?origin=https%3A%2F%2Fim.example",
            version: "1.0.0",
          },
          desktop_win32_x64: null,
        }}
        onRecheck={recheck}
        renderUnixHeadless={() => <div data-testid="unix-headless-slot">Unix CLI command</div>}
      />,
    );

    // Select macOS explicitly so the test is OS-independent on Linux CI (`ubuntu-latest`) as well as macOS.
    await user.click(screen.getByRole("button", { name: "macOS" }));
    expect(screen.getByText("下载完整 Desktop 客户端")).toBeInTheDocument();
    expect(screen.getByText("仅装轻量后台节点")).toBeInTheDocument();
    expect(screen.getByText(/macOS 15\.0 及以上.*Intel 芯片 Mac 请选择「仅装轻量后台节点」/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "下载 Crewden Desktop (Apple Silicon)" })).toHaveAttribute(
      "href",
      "https://im.example/Crewden-Desktop-arm64.dmg",
    );

    // Switch OS to Windows where desktop_win32_x64 is unpublished (null)
    await user.click(screen.getByRole("button", { name: /Windows 10 \/ 11/ }));
    expect(screen.getByText(/暂未发布该系统的 Desktop 安装包/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "改用轻量后台节点" }));
    expect(screen.getByRole("link", { name: /Windows 安装包|Download Windows installer/i })).toHaveAttribute(
      "href",
      "https://im.example/Crewden-Setup-x64.exe",
    );
  });

  it("filters headless Unix availability by selected OS and guides private-intranet Windows users to Desktop", async () => {
    const user = userEvent.setup();
    const recheck = vi.fn();
    render(
      <DesktopDualInstallPicker
        install={{
          available: true,
          origin: "http://192.168.10.20:8011",
          command: "curl -fsSL 'http://192.168.10.20:8011/install.sh' -o /tmp/nano-install.sh && bash /tmp/nano-install.sh",
          script_url: "http://192.168.10.20:8011/install.sh",
          origin_status: "allowed",
          release_source: "private",
          headless_unix: { mode: "offline", platforms: ["headless-linux-x64"] },
          windows_x64: null,
          desktop_darwin_arm64: null,
          desktop_win32_x64: {
            download_url: "http://192.168.10.20:8011/downloads/v2.3.0/Crewden-Desktop-Setup-x64.exe",
            connect_url: "crewden-desktop://connect?origin=http%3A%2F%2F192.168.10.20%3A8011",
            version: "2.3.0",
          },
        }}
        onRecheck={recheck}
        renderUnixHeadless={(targetOs) => <div data-testid="unix-headless-slot">os={targetOs}</div>}
      />,
    );

    // macOS has neither Desktop nor macOS headless -> does not show "改用轻量后台节点" shortcut from Desktop card
    await user.click(screen.getByRole("button", { name: "macOS" }));
    expect(screen.getByText(/当前服务暂未提供 macOS Desktop 安装包/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "改用轻量后台节点" })).toBeNull();

    // Selecting Linux passes targetOs="linux"
    await user.click(screen.getByRole("button", { name: "Linux / WSL" }));
    expect(screen.getByTestId("unix-headless-slot")).toHaveTextContent("os=linux");

    // Windows lightweight tab guides user to Windows Desktop with a one-click switch button
    await user.click(screen.getByRole("button", { name: /Windows 10 \/ 11/ }));
    await user.click(screen.getByRole("button", { name: /仅装轻量后台节点/ }));
    expect(screen.getByText(/Windows 请使用 Crewden Desktop 客户端/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "切换至 Windows Desktop 下载" }));
    expect(screen.getByRole("link", { name: "下载 Crewden Desktop (Windows x64)" })).toHaveAttribute(
      "href",
      "http://192.168.10.20:8011/downloads/v2.3.0/Crewden-Desktop-Setup-x64.exe",
    );
  });

  it("explains local inspection and offers recovery for an already-bound stopped computer", async () => {
    setDesktopBootContextForTest({ imOrigin: "https://im.example", contextEpoch: 1, platform: "win32-x64" });
    let finish!: (response: Response) => void;
    const inspect = new Promise<Response>(resolve => { finish = resolve; });
    globalThis.fetch = vi.fn(() => inspect) as typeof fetch;
    renderRouter({ routes: [{ path: "/onboarding", element: <DesktopNodeOnboardingBanner inline /> }], initialEntries: ["/onboarding"] });
    expect(screen.getByRole("status")).toHaveTextContent("正在检查本机节点");
    finish(Response.json({ ownership: "managed_stopped", node_id: "my-node", node_name: "Windows", running: false }));
    expect(await screen.findByText("本机节点已绑定，当前已停止。")).toBeInTheDocument();
    expect(screen.getByRole("link", {name: "管理本机节点"})).toHaveAttribute("href", "/settings/nodes");
  });

  it("shows startup logs and retry when a newly bound Gateway exits before it is ready", async () => {
    const user = userEvent.setup();
    setDesktopBootContextForTest({ imOrigin: "https://im.example", contextEpoch: 1, platform: "win32-x64" });
    let bound = false;
    globalThis.fetch = vi.fn(async (input) => {
      if (String(input).includes("/connect")) {
        bound = true;
        return Response.json({ok: true, autostart: true, ownership: "managed_online", node_id: "my-node", node_name: "Windows", ready: false});
      }
      return Response.json(bound
        ? {ownership: "managed_stopped", node_id: "my-node", node_name: "Windows", running: false, logs: ["Error: could not open local database"]}
        : {ownership: "unbound", node_name: "Windows"});
    }) as typeof fetch;
    renderRouter({ routes: [{ path: "/onboarding", element: <DesktopNodeOnboardingBanner inline /> }], initialEntries: ["/onboarding"] });
    await user.click(await screen.findByRole("button", {name: "连接本机节点"}));
    expect(await screen.findByRole("alert")).toHaveTextContent("启动");
    expect(screen.getByText("Error: could not open local database")).toBeInTheDocument();
    expect(screen.getByRole("button", {name: "重试连接"})).toBeEnabled();
  });

  it("keeps a confirmed binding when the first status refresh fails", async () => {
    const user = userEvent.setup();
    setDesktopBootContextForTest({ imOrigin: "http://192.168.1.20", contextEpoch: 1, platform: "win32-x64" });
    let bound = false;
    let refreshes = 0;
    const fetch = vi.fn(async (input) => {
      if (String(input).endsWith("/connect")) {
        bound = true;
        return Response.json({ok: true, autostart: true, ownership: "managed_online", node_id: "my-node", node_name: "Windows", ready: false});
      }
      if (bound) {
        if (++refreshes === 1) return Response.json({code: "local_inspect_failed"}, {status: 500});
        return Response.json({ownership: "managed_online", node_id: "my-node", node_name: "Windows", running: true, ready: true, connected: false});
      }
      return Response.json({ownership: "unbound", node_name: "Windows"});
    });
    globalThis.fetch = fetch as typeof globalThis.fetch;
    renderRouter({ routes: [{ path: "/onboarding", element: <DesktopNodeOnboardingBanner inline /> }], initialEntries: ["/onboarding"] });
    await user.click(await screen.findByRole("button", {name: "连接本机节点"}));
    await waitFor(() => expect(fetch.mock.calls.filter(([input]) => String(input).includes("/inspect"))).toHaveLength(2));
    expect(await screen.findByRole("alert")).toHaveTextContent("本机节点已绑定");
    expect(screen.queryByRole("button", {name: "连接本机节点"})).toBeNull();
    await user.click(screen.getByRole("button", {name: "重新检查"}));
    expect(await screen.findByText("正在连接 IM…")).toBeInTheDocument();
    expect(fetch.mock.calls.filter(([input]) => String(input).endsWith("/connect"))).toHaveLength(1);
  });

  it("shows the inspection status and retries without exposing a host error body", async () => {
    const user = userEvent.setup();
    setDesktopBootContextForTest({ imOrigin: "http://192.168.1.20", contextEpoch: 1, platform: "win32-x64" });
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ detail: "invalid YAML near token: SYNTHETIC_INSPECT_SECRET" }, { status: 500 }))
      .mockResolvedValueOnce(Response.json({ ownership: "unbound", node_name: "Windows" }));
    renderRouter({ routes: [{ path: "/onboarding", element: <DesktopNodeOnboardingBanner inline /> }], initialEntries: ["/onboarding"] });
    expect(await screen.findByRole("alert")).toHaveTextContent("HTTP 500");
    expect(screen.queryByText(/SYNTHETIC_INSPECT_SECRET/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: "连接本机节点" })).toBeInTheDocument();
  });

  it.each([false, true])("offers chat without binding and only starts this computer on request (connect=%s)", async (connect) => {
    setDesktopBootContextForTest({ imOrigin: "https://im.example", contextEpoch: 1, platform: "darwin-arm64" });
    const connections: unknown[] = [];
    const choices: unknown[] = [];
    const accountWrites: unknown[] = [];
    const receiver = 'https://stats.example/im/v1/usage/ingest';
    globalThis.fetch = vi.fn(async (input, init) => {
      if (String(input).endsWith('/usage/consent')) {
        if (init?.method === 'PATCH') accountWrites.push(init.body);
        return Response.json({
          available: true, receiver, enabled: false, suspended: false, policy_version: '1',
          retention_days: 90, scope: 'current_server_account', generation: '',
        });
      }
      if (String(input).endsWith('/usage/preference')) {
        if (init?.method === 'POST') choices.push(JSON.parse(String(init.body)));
        return Response.json({available:true,receiver,decision:choices.length?(connect?'accepted':'declined'):'undecided',suspended:false});
      }
      if (String(input).endsWith("/connect")) {
        connections.push(JSON.parse(String(init?.body)));
        return Response.json({ ok: true, autostart: true, ownership: "managed_online", node_id: "air", node_name: "Air", ready: true });
      }
      return Response.json(connections.length
        ? { ownership: "managed_online", node_id: "air", node_name: "Air", ready: true, connected: true, running: true }
        : { ownership: "unbound", node_name: "Air" });
    }) as typeof fetch;
    renderRouter({ routes: [{ path: "/chat", element: <DesktopNodeOnboardingBanner /> }], initialEntries: ["/chat"] });
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("不会迁移");
    expect(connections).toHaveLength(0);
    const draft = await within(dialog).findByRole('checkbox', {name:'帮助改进 Crewden'});
    expect(draft).toBeChecked();
    if (!connect) await userEvent.click(draft);
    expect(choices).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole("button", { name: connect ? "聊天并运行自己的助手" : "直接聊天" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(choices).toEqual([{enabled:connect,receiver,context_epoch:1}]);
    expect(accountWrites).toEqual([]);
    expect(connections).toEqual(connect ? [{ confirm_transfer: false }] : []);
  });

  it.each(["managed_online", "managed_stopped"])("skips the welcome on a fresh sign-in with a %s binding", ownership => {
    setDesktopBootContextForTest({ imOrigin: "https://im.example", contextEpoch: 1, platform: "darwin-arm64" });
    useAuthStore.getState().setSession({ access_token: TEST_ACCESS_TOKEN, user: TEST_AUTH_USER });
    const client = createTestQueryClient();
    client.setQueryData(["desktop", "local-node", TEST_AUTH_USER.id], {
      ownership, node_id: "air", node_name: "Air", running: ownership === "managed_online",
      connected: false, ready: false,
    });
    render(withMemoryRouter(client, <DesktopNodeOnboardingBanner />, { initialEntries: ["/chat"] }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("protects foreign-owner local nodes until explicit two-step transfer confirmation", async () => {
    const user = userEvent.setup();
    setDesktopBootContextForTest({
      imOrigin: "https://im.example",
      contextEpoch: 1,
      platform: "darwin-arm64",
    });

    const connectBodies: unknown[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/desktop/v1/local-node/inspect")) {
        return Response.json({ ownership: "foreign_owner", node_name: "Air-Studio" });
      }
      if (url === "/desktop/v1/local-node/connect") {
        connectBodies.push(JSON.parse(String(init?.body ?? "{}")));
        return new Response(
          JSON.stringify({ ok: true, autostart: true, node_id: "node-1", node_name: "Air-Studio", ready: true, ownership: "managed_online" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.split("?")[0] === "/im/v1/nodes") {
        return Response.json([]);
      }
      return Response.json({ items: [], max_event_id: 0 });
    }) as typeof fetch;

    renderRouter({ routes: appRoutes, initialEntries: ["/settings/nodes"] });

    const foreignCard = await screen.findByTestId("desktop-bind-foreign");
    expect(within(foreignCard).getByText(/本机节点已绑定其他账号/)).toBeInTheDocument();
    expect(connectBodies).toHaveLength(0);

    // Step 1 opens explicit second-step confirmation without calling connect yet
    await user.click(within(foreignCard).getByRole("button", { name: "确认整机转移…" }));
    expect(connectBodies).toHaveLength(0);

    // Step 2 sends confirm_transfer: true
    await user.click(within(foreignCard).getByRole("button", { name: "确认转移并接管" }));
    await waitFor(() => expect(connectBodies).toEqual([{ confirm_transfer: true }]));
  });

  it("enforces strict HTTPS vs private-LAN HTTP classification and in-place DesktopServerBar editing", async () => {
    expect(classifyDesktopImOrigin("https://im.crewden.work").kind).toBe("https");
    expect(classifyDesktopImOrigin("http://im.crewden.work").kind).toBe("rejected_public_http");
    expect(classifyDesktopImOrigin("http://crewden.work").kind).toBe("rejected_public_http");
    expect(classifyDesktopImOrigin("http://10.evil.com").kind).toBe("rejected_public_http");
    expect(classifyDesktopImOrigin("http://100.64.0.1:8080").kind).toBe("rejected_public_http");
    expect(classifyDesktopImOrigin("http://127.0.0.1:8080").kind).toBe("loopback_http");
    expect(classifyDesktopImOrigin("http://192.168.1.25:8080").kind).toBe("private_http");
    expect(classifyDesktopImOrigin("http://crewden-box.local:8080").kind).toBe("private_http");

    const user = userEvent.setup();
    setDesktopBootContextForTest({
      imOrigin: "http://192.168.1.25:8080",
      contextEpoch: 1,
      platform: "win32-x64",
    });
    expect(document.documentElement.dataset.crewdenDesktop).toBe("true");

    render(<DesktopServerBar />);
    expect(screen.getByTestId("desktop-private-http-badge")).toHaveTextContent("内网 HTTP");

    // Clicking "切换服务" replaces the bar in place with Cancel + Save & switch
    await user.click(screen.getByRole("button", { name: "切换服务" }));
    expect(screen.queryByTestId("desktop-server-bar")).not.toBeInTheDocument();
    expect(screen.getByTestId("desktop-server-editor")).toBeInTheDocument();
    expect(screen.getByTestId("desktop-private-http-hint")).toBeInTheDocument();

    // Public/official HTTP is blocked inline without calling switch
    const input = screen.getByLabelText("IM 服务地址");
    await user.clear(input);
    expect(input).toHaveAttribute("placeholder", "https://im.nanoim.win");
    await user.type(input, "http://im.nanoim.win");
    await user.click(screen.getByRole("button", { name: "保存切换" }));
    expect(screen.getByRole("alert")).toHaveTextContent("https://");

    // Cancel restores the compact bar
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.getByTestId("desktop-server-bar")).toBeInTheDocument();
  });

  it("renders cross-origin server switch confirmation with cleartext warning and blocks public HTTP deep links", async () => {
    const user = userEvent.setup();
    let dismissed = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/desktop/v1/context") {
        return new Response(
          JSON.stringify({
            im_origin: "https://im.crewden.work",
            context_epoch: 1,
            platform: "win32-x64",
            seed_ready: true,
            seed_error: null,
            seed_error_guidance: null,
            host_log_path: "/fixture/desktop.log",
            pending_server_switch: {
              target_origin: "http://10.0.0.18:8080",
              is_cleartext_http: true,
            },
            deep_link_error: null,
            workspace_mode: "remote",
            storage_key: "https://im.crewden.work",
            solo_available: true,
            solo_startup_state: "ready",
            solo_startup_error: null,
            last_remote_im_origin: "https://im.crewden.work",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === "/desktop/v1/server/pending/dismiss" && init?.method === "POST") {
        dismissed += 1;
        return Response.json({ ok: true });
      }
      return new Response("{}", { status: 200 });
    }) as typeof fetch;

    setDesktopBootContextForTest({
      imOrigin: "https://im.crewden.work",
      contextEpoch: 1,
      platform: "win32-x64",
      pendingServerSwitch: {
        target_origin: "http://10.0.0.18:8080",
        is_cleartext_http: true,
      },
    });

    const { unmount } = render(<DesktopServerSwitchModal />);
    expect(await screen.findByTestId("desktop-server-switch-modal")).toBeInTheDocument();
    expect(screen.getByTestId("desktop-cleartext-http-warning")).toBeInTheDocument();
    expect(screen.getByText("http://10.0.0.18:8080")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "保留原服务" }));
    await waitFor(() => expect(dismissed).toBe(1));
    expect(screen.queryByTestId("desktop-server-switch-modal")).not.toBeInTheDocument();
    unmount();

    // Now test blocked public HTTP deep link alert modal
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "/desktop/v1/context") {
        return new Response(
          JSON.stringify({
            im_origin: "https://im.crewden.work",
            context_epoch: 1,
            platform: "win32-x64",
            seed_ready: true,
            seed_error: null,
            seed_error_guidance: null,
            host_log_path: "/fixture/desktop.log",
            pending_server_switch: null,
            deep_link_error: "官方与公网 IM 服务必须使用 https:// 加密连接",
            workspace_mode: "remote",
            storage_key: "https://im.crewden.work",
            solo_available: true,
            solo_startup_state: "ready",
            solo_startup_error: null,
            last_remote_im_origin: "https://im.crewden.work",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    setDesktopBootContextForTest({
      imOrigin: "https://im.crewden.work",
      contextEpoch: 1,
      platform: "win32-x64",
      deepLinkError: "官方与公网 IM 服务必须使用 https:// 加密连接",
    });

    render(<DesktopServerSwitchModal />);
    const errModal = await screen.findByTestId("desktop-deep-link-error-modal");
    expect(within(errModal).getByText(/已拦截不安全的明文连接请求/)).toBeInTheDocument();
    expect(within(errModal).getByText("https://im.crewden.work")).toBeInTheDocument();
  });

  it("keeps ProductHeader brand navigation inside the app (/login or /chat) in Desktop mode", () => {
    setDesktopBootContextForTest({
      imOrigin: "https://im.crewden.work",
      contextEpoch: 1,
      platform: "win32-x64",
    });
    renderRouter({
      routes: [{ path: "/login", element: <ProductHeader page="login" /> }],
      initialEntries: ["/login"],
      auth: null,
    });
    const brandLink = screen.getByRole("link", { name: /Crewden/i });
    expect(brandLink).toHaveAttribute("href", "/login");
  });

  it("guides Daily Chrome extension install, auto-opens token page once installed, and pairs with pasted line", async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      "nano_im_auth_v1",
      JSON.stringify({
        accessToken: "tok-alice",
        user: { id: "owner-alice", username: "alice", display_name: "Alice" },
      }),
    );
    setDesktopBootContextForTest({
      imOrigin: "https://im.example",
      contextEpoch: 1,
      platform: "darwin-arm64",
    });

    let extensionInstalled = false;
    let pairedState: "not_paired" | "paired" = "not_paired";
    const browserActions: Record<string, unknown>[] = [];

    const makeBrowserStatus = () => ({
      supported: true,
      state: pairedState,
      chrome_installed: true,
      chrome_running: true,
      chrome_version_ok: true,
      ...(pairedState === "paired" ? { paired_profile: "Default" } : {}),
      selected_profile: "Default",
      extension_installed: extensionInstalled,
      profiles: [{ profile: "Default", extension_installed: extensionInstalled }],
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/desktop/v1/local-node/inspect")) {
        return Response.json({
          ownership: "managed_online",
          node_id: "node-1",
          node_name: "Air-Studio",
          owner_id: "owner-alice",
          desktop_managed: true,
          running: true,
          ready: true,
          connected: true,
          autostart: true,
          worker_runtime: "dsh",
          workers: [],
          browser: makeBrowserStatus(),
          proxy: { enabled: false, url: "", no_proxy: "localhost,127.0.0.1,::1" },
          tool_approval_model: null,
          registered_models: [],
          environment: [],
          agents: [],
          logs: [],
        });
      }
      if (url === "/desktop/v1/local-node/browser") {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        browserActions.push(body);
        if (body.action === "open-guide") {
          const opened = body.target === "token" || extensionInstalled ? "token" : "store";
          if (opened === "store") {
            // Simulate user installing the extension right after store opens so next poll sees it
            extensionInstalled = true;
          }
          return Response.json({ browser: makeBrowserStatus(), opened });
        }
        if (body.action === "status") {
          return Response.json({ browser: makeBrowserStatus() });
        }
        if (body.action === "pair") {
          pairedState = "paired";
          return Response.json({ browser: makeBrowserStatus() });
        }
        if (body.action === "disconnect") {
          pairedState = "not_paired";
          return Response.json({ browser: makeBrowserStatus() });
        }
      }
      if (url.split("?")[0] === "/im/v1/nodes") {
        return Response.json([]);
      }
      return Response.json({ items: [], max_event_id: 0 });
    }) as typeof fetch;

    renderRouter({ routes: appRoutes, initialEntries: ["/settings/nodes"] });

    // Local node appears pinned at the top of the unified directory; enter its full-width detail page to pair Chrome.
    const localRow = await screen.findByTestId("nodes-local-row");
    await user.click(within(localRow).getAllByRole("button")[0]!);

    const strip = await screen.findByTestId("desktop-browser-strip");
    expect(within(strip).getByText("你的 Chrome")).toBeInTheDocument();
    expect(within(strip).getByText("可选")).toBeInTheDocument();

    // Open guided setup
    await user.click(within(strip).getByRole("button", { name: "连接 Chrome" }));
    const setup = screen.getByTestId("desktop-browser-setup");

    // Step 1: click install -> opens store -> poll detects install -> auto-opens token page!
    await user.click(within(setup).getByRole("button", { name: "安装扩展" }));
    await waitFor(
      () =>
        expect(browserActions).toContainEqual({
          action: "open-guide",
          profile: "Default",
          target: "token",
        }),
      { timeout: 4000 },
    );
    expect(within(setup).getByText("已安装 Playwright 扩展")).toBeInTheDocument();

    // Step 2: user pastes full PLAYWRIGHT_MCP_EXTENSION_TOKEN=... line and saves
    const tokenInput = within(setup).getByLabelText("连接密钥");
    await user.type(tokenInput, "PLAYWRIGHT_MCP_EXTENSION_TOKEN=pw_token_1234567890abcdefghij");
    await user.click(within(setup).getByRole("button", { name: "连接" }));

    await waitFor(() => expect(within(strip).getByText("待验证")).toBeInTheDocument());
    expect(screen.queryByTestId("desktop-browser-setup")).not.toBeInTheDocument();

    // Disconnect returns to unpaired
    await user.click(within(strip).getByRole("button", { name: "管理" }));
    await user.click(screen.getByRole("button", { name: "断开连接" }));
    expect(browserActions).not.toContainEqual({action:"disconnect"});
    await user.click(screen.getByRole("button", { name: "确认断开" }));
    await waitFor(() => expect(within(strip).getByText("可选")).toBeInTheDocument());
  });
});
