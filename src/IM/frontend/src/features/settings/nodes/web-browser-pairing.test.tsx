import { createTestQueryClient, withDataRouter, withQueryClient } from "../../../test/query-providers";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { appRoutes } from "../../../app/router";
import { setDesktopBootContextForTest } from "../../../desktop/desktop-context";
import { setLanguage } from "../../../i18n";
import { renderRouter } from "../../../test/render-router";
import { TaskGraphLink } from "../../tasks/task-graph-link";
import { BrowserPairingSection } from "./browser-pairing-section";

function pairingNode(nodeId: string, name: string) {
  return {
    node_id: nodeId,
    owner_id: "user-1",
    node_name: name,
    alias: name,
    status: "online",
    last_heartbeat_at: "2026-11-27T02:00:00Z",
    agent_count: 1,
    version: "0.4.2",
    relay_enabled: true,
    reporting_enabled: true,
    last_error: null,
  };
}

describe("Web IM Daily Chrome pairing across computer drawer, agent tool callout, and chat deep-link", () => {
  const originalFetch = globalThis.fetch;
  const legacyConfig = () => Response.json({registration_mode:"open",email_enabled:false,
    email_verification_required:false,password_reset_mode:"admin",oauth_providers:[],team_name:"Team",public_application_enabled:true});

  beforeEach(() => {
    setLanguage("zh");
    setDesktopBootContextForTest(null);
    localStorage.clear();
    sessionStorage.clear();
    setLanguage("zh");
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setDesktopBootContextForTest(undefined);
    vi.restoreAllMocks();
  });

  it("auto-opens the online computer drawer via /settings/nodes?pair_browser=1 and guides Web Chrome pairing", async () => {
    const user = userEvent.setup();
    let extensionInstalled = false;
    let pairedState: "not_paired" | "paired" = "not_paired";
    const browserCalls: Record<string, unknown>[] = [];

    const makeBrowser = () => ({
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
      if (url.endsWith("/im/v1/auth/config")) return legacyConfig();
      if (url.split("?")[0].endsWith("/im/v1/nodes")) {
        return Response.json([
          pairingNode("mac-studio", "Mac-Studio"),
        ]);
      }
      if (url.endsWith("/im/v1/onboarding")) {
        return Response.json({ nodes: [], agents: [], install: { available: false, origin: "", command: "", script_url: "" } });
      }
      if (url.endsWith("/im/v1/nodes/mac-studio/browser")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        browserCalls.push(body);
        if (body.action === "open-guide") {
          const opened = body.target === "token" || extensionInstalled ? "token" : "store";
          if (opened === "store") {
            extensionInstalled = true;
          }
          return Response.json({ browser: makeBrowser(), opened });
        }
        if (body.action === "pair") {
          pairedState = "paired";
        }
        return Response.json({ browser: makeBrowser() });
      }
      return Response.json({ items: [], max_event_id: 0 });
    }) as typeof fetch;

    renderRouter({ routes: appRoutes, initialEntries: ["/settings/nodes?pair_browser=1"] });

    // Deep-link automatically opens Mac-Studio's drawer with expanded browser setup!
    const drawerSetup = await screen.findByTestId("node-drawer-browser-setup");
    expect(within(drawerSetup).getByText(/Mac-Studio/)).toBeInTheDocument();

    await user.click(within(drawerSetup).getByRole("button", { name: "安装扩展" }));
    await waitFor(
      () =>
        expect(browserCalls).toContainEqual({
          action: "open-guide",
          profile: "Default",
          target: "token",
        }),
      { timeout: 4000 },
    );

    const tokenInput = within(drawerSetup).getByLabelText("连接密钥");
    await user.type(tokenInput, "PLAYWRIGHT_MCP_EXTENSION_TOKEN=pw_web_token_1234567890abcdef");
    await user.click(within(drawerSetup).getByRole("button", { name: "连接" }));

    const drawerCard = await screen.findByTestId("node-drawer-browser-pairing");
    await waitFor(() => expect(within(drawerCard).getByText("待验证")).toBeInTheDocument());
  });

  it("pairs inside an outer Agent form on Enter without triggering outer form submission, and routes /settings/ chat links in-app", async () => {
    const user = userEvent.setup();
    const outerSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    let paired = false;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/im/v1/auth/config")) return legacyConfig();
      if (url.endsWith("/im/v1/nodes/node-1/browser")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        if (body.action === "pair") paired = true;
        return Response.json({
          browser: {
            supported: true,
            state: paired ? "paired" : "not_paired",
            chrome_installed: true,
            chrome_running: true,
            chrome_version_ok: true,
            ...(paired ? { paired_profile: "Default" } : {}),
            selected_profile: "Default",
            extension_installed: true,
            profiles: [{ profile: "Default", extension_installed: true }],
          },
        });
      }
      return new Response("{}", { status: 200 });
    }) as typeof fetch;

    function LocationReadout() {
      const loc = useLocation();
      return <span data-testid="loc">{loc.pathname + loc.search}</span>;
    }

    const router = createMemoryRouter(
      [
        {
          path: "/chat",
          element: (
            <div>
              <form onSubmit={outerSubmit}>
                <BrowserPairingSection variant="agent-callout" nodeId="node-1" computerName="MacBook" online />
              </form>
              <TaskGraphLink href="/settings/nodes?pair_browser=1">连接日常 Chrome</TaskGraphLink>
              <LocationReadout />
            </div>
          ),
        },
        { path: "/settings/nodes", element: <LocationReadout /> },
      ],
      { initialEntries: ["/chat"] },
    );

    const queryClient = createTestQueryClient();
    render(withDataRouter(queryClient, router));

    const callout = await screen.findByTestId("agent-computer-use-browser-callout");
    expect(within(callout).getByText(/独立浏览器/)).toBeInTheDocument();

    await user.click(within(callout).getByRole("button", { name: "连接 Chrome" }));
    const setup = screen.getByTestId("agent-browser-setup");
    const input = within(setup).getByLabelText("连接密钥");
    await user.type(input, "pw_agent_token_1234567890abcdef");
    fireEvent.keyDown(input, { key: "Enter", code: "Enter" });

    await waitFor(() => expect(within(callout).getByText("待验证")).toBeInTheDocument());
    expect(outerSubmit).not.toHaveBeenCalled();

    // Clicking /settings/nodes?pair_browser=1 in chat navigates in-place via SPA Router
    await user.click(screen.getByRole("link", { name: "连接日常 Chrome" }));
    expect(screen.getByTestId("loc")).toHaveTextContent("/settings/nodes?pair_browser=1");
  });

  it("lands on the computer list without guessing when multiple online computers exist on /settings/nodes?pair_browser=1", async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/im/v1/auth/config")) return legacyConfig();
      if (url.split("?")[0].endsWith("/im/v1/nodes")) {
        return Response.json([
          pairingNode("mac-1", "Mac-1"),
          pairingNode("mac-2", "Mac-2"),
        ]);
      }
      return Response.json({ items: [], max_event_id: 0 });
    }) as typeof fetch;

    renderRouter({ routes: appRoutes, initialEntries: ["/settings/nodes?pair_browser=1"] });

    expect(await screen.findByText("Mac-1")).toBeInTheDocument();
    expect(screen.getByText("Mac-2")).toBeInTheDocument();
    expect(screen.queryByTestId("node-drawer-browser-setup")).not.toBeInTheDocument();
  });

  it.each([false, true])("waits for Desktop ownership before opening a unique target (two computers: %s)", async (multiple) => {
    localStorage.setItem("nano_im_auth_v1", JSON.stringify({
      accessToken:"test", user:{id:"user-1",username:"alice",display_name:"Alice"},
    }));
    setDesktopBootContextForTest({imOrigin:"https://im.example",contextEpoch:1,platform:"darwin-arm64"});
    let finish!: (data:Response) => void;
    const inspect = new Promise<Response>(resolve => { finish = resolve; });
    const targets = [pairingNode("mac-1","Mac-1")];
    if (multiple) targets.push(pairingNode("mac-2","Mac-2"));
    const remote = vi.fn();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/im/v1/auth/config")) return legacyConfig();
      if (url.startsWith("/desktop/v1/local-node/inspect")) return (await inspect).clone();
      if (url.split("?")[0].endsWith("/im/v1/nodes")) return Response.json(targets);
      if (url.endsWith("/browser")) remote();
      return Response.json({items:[],max_event_id:0});
    }) as typeof fetch;
    renderRouter({routes:appRoutes,initialEntries:["/settings/nodes?pair_browser=1"]});
    await screen.findByText("Mac-1");
    finish(Response.json({ownership:"managed_online",node_id:"mac-1",node_name:"Mac-1",owner_id:"user-1",
      desktop_managed:true,running:true,ready:true,connected:true,autostart:true,worker_runtime:"dsh",proxy:{enabled:false,url:"",no_proxy:""},tool_approval_model:null,workers:[],registered_models:[],environment:[],agents:[],logs:[],
      browser:{supported:true,state:"not_paired",chrome_installed:true,chrome_running:true,chrome_version_ok:true,extension_installed:false,selected_profile:"Default",profiles:[{profile:"Default",extension_installed:false}]}}));
    if (multiple) {
      await screen.findByTestId("nodes-local-row");
      expect(screen.queryByTestId("desktop-browser-setup")).toBeNull();
    } else {
      await screen.findByTestId("desktop-browser-strip");
      expect(await screen.findByTestId("desktop-browser-setup")).toBeVisible();
    }
    expect(remote).not.toHaveBeenCalled();
  });

  it("uses the recommended profile on deep link and clears the secret on switch or cancel", async () => {
    const user = userEvent.setup();
    const browser = {supported:true, state:"not_paired" as const, chrome_installed:true, chrome_running:true, chrome_version_ok:true,
      selected_profile:"Profile 1", extension_installed:true, profiles:["Default","Profile 1"].map(profile=>({profile,extension_installed:true}))};
    render(withQueryClient(createTestQueryClient(), <BrowserPairingSection variant="desktop-strip" localDesktopTransport initialBrowser={browser} defaultExpanded />));
    const select = screen.getByRole("combobox");
    expect(select).toHaveValue("Profile 1");
    const field = screen.getByLabelText("连接密钥");
    await user.type(field,"draft");
    await user.selectOptions(select,"Default");
    expect(field).toHaveValue("");
    await user.type(field,"draft");
    await user.click(screen.getByRole("button",{name:"取消"}));
    await user.click(screen.getByRole("button",{name:"连接 Chrome"}));
    expect(screen.getByLabelText("连接密钥")).toHaveValue("");
  });

  it("retries failed reconnection without exposing the key and drops drafts when changing computers", async () => {
    const user = userEvent.setup();
    const client = createTestQueryClient();
    const browser = {supported:true, state:"reconnect" as const, chrome_installed:true, chrome_running:true, chrome_version_ok:true,
      selected_profile:"Default", extension_installed:true, profiles:[{profile:"Default",extension_installed:true}]};
    let attempts = 0;
    globalThis.fetch = vi.fn(async (_input, init) => {
      if (String(_input).endsWith("/im/v1/auth/config")) return legacyConfig();
      if (JSON.parse(String(init?.body ?? "{}")).action === "pair") {
        if (++attempts === 1) return Response.json({code:"invalid_browser_token",message:"draft-secret"}, {status:422});
        return Response.json({browser:{...browser,state:"paired",paired_profile:"Default"}});
      }
      return Response.json({browser});
    }) as typeof fetch;
    const content = (id:string) => withQueryClient(client,
      <BrowserPairingSection variant="agent-callout" nodeId={id} initialBrowser={browser} />);
    const view = render(content("one"));
    await user.click(screen.getByRole("button",{name:"重新连接"}));
    await user.type(screen.getByLabelText("连接密钥"),"draft-secret");
    await user.click(screen.getByRole("button",{name:"连接"}));
    expect(await screen.findByRole("alert")).not.toHaveTextContent("draft-secret");
    view.rerender(content("two"));
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button",{name:"重新连接"}));
    expect(screen.getByLabelText("连接密钥")).toHaveValue("");
    await user.type(screen.getByLabelText("连接密钥"),"replacement");
    await user.click(screen.getByRole("button",{name:"连接"}));
    expect(await screen.findByText("待验证")).toBeVisible();
  });

  it("clearly explains Chrome browser automation actions, signed-in session reuse, and isolated browser boundaries in ZH and EN", async () => {
    const user = userEvent.setup();
    const queryClient = createTestQueryClient();
    const baseBrowser = {
      supported: true,
      state: "not_paired" as const,
      chrome_installed: true,
      chrome_running: true,
      chrome_version_ok: true,
      selected_profile: "Default",
      extension_installed: false,
      profiles: [{ profile: "Default", extension_installed: false }],
    };

    setLanguage("zh");
    const zhStrip = render(
      withQueryClient(
        queryClient,
        <BrowserPairingSection variant="desktop-strip" localDesktopTransport initialBrowser={baseBrowser} />,
      ),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("desktop-browser-strip")).toHaveTextContent(/已登录.*独立浏览器/);
    await user.click(screen.getByRole("button", {name:"连接 Chrome"}));
    expect(screen.getByRole("dialog")).toHaveTextContent(/后台.*读取.*点击.*输入.*截图/);
    expect(screen.queryByRole("combobox")).toBeNull();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    zhStrip.unmount();

    setLanguage("en");
    const enCallout = render(
      withQueryClient(
        queryClient,
        <BrowserPairingSection
          variant="agent-callout"
          localDesktopTransport
          initialBrowser={{ ...baseBrowser, state: "verified", paired_profile: "Default" }}
        />,
      ),
    );
    await user.click(screen.getByRole("button", {name:"Manage"}));
    expect(screen.getByRole("dialog")).toHaveTextContent(/background.*read.*click.*type.*screenshot/i);
    expect(screen.getByRole("dialog")).toHaveTextContent(/signed-in/i);
    expect(screen.getByRole("dialog")).toHaveTextContent(/isolated browser/i);
    enCallout.unmount();
  });
});
