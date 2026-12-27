import { desktopWindowEvents } from "@nano/product-contracts/window-bridge";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../features/auth/auth-store";
import { setLanguage } from "../i18n";
import { createTestQueryClient } from "../test/query-providers";
import { TEST_ACCESS_TOKEN, TEST_AUTH_USER } from "../test/render-router";
import { MemoryRouter } from "react-router-dom";
import { setDesktopBootContextForTest } from "./desktop-context";
import { DesktopLocalComputerCard } from "./desktop-local-computer-card";

function makeContextPayload(localNodeError: { code: string; message: string; config_path?: string } | null) {
  return {
    im_origin: "https://im.example.com",
    context_epoch: 1,
    platform: "darwin-arm64",
    seed_ready: true,
    seed_error: null,
    seed_error_guidance: null,
    host_log_path: "/tmp/host.log",
    pending_server_switch: null,
    deep_link_error: null,
    workspace_mode: "remote",
    storage_key: "https://im.example.com",
    solo_available: false,
    solo_startup_state: "ready",
    solo_startup_error: null,
    last_remote_im_origin: "https://im.example.com",
    local_node_error: localNodeError,
  };
}

function renderCard(qc = createTestQueryClient(), onOpenRecovery?: (id:string)=>void) {
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <DesktopLocalComputerCard
          nodes={[]}
          onOpenRecovery={onOpenRecovery}
          onSaveAlias={async () => {}}
          aliasSaving={false}
          aliasError={false}
          onResetAliasError={() => {}}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("DesktopLocalComputerCard gateway config mismatch UX", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    setLanguage("zh");
    setDesktopBootContextForTest({
      imOrigin: "https://im.example.com",
      storageKey: "https://im.example.com",
      contextEpoch: 1,
      platform: "darwin-arm64",
    });
    useAuthStore.setState({
      user: TEST_AUTH_USER,
      accessToken: TEST_ACCESS_TOKEN,
      sessionMode: "online",
      hydrated: true,
    });
  });

  afterEach(() => {
    setDesktopBootContextForTest(undefined);
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("shows scoped live issues, never raw errors, and clears them on a matching read", async () => {
    const user = userEvent.setup();
    let pid = 83;
    let owner = "legacy-owner";
    useAuthStore.setState({user:{...TEST_AUTH_USER,owner_id:owner}});
    const diagnostics = {
      pid:83, relay:"retrying", work:"paused", quarantined:2,
      inspections:[{operation:"preview", reason:"timeout", agent_id:"agent-one"}], debug:"DO_NOT_RENDER"
    };
    globalThis.fetch = vi.fn(async (input) => {
      const path = new URL(String(input), window.location.origin).pathname;
      if (path === "/desktop/v1/context") return Response.json(makeContextPayload(null));
      return Response.json({
        ownership:"managed_online", running:true, ready:true, connected:false,
        node_name:"Mac", node_id:"n1", owner_id:owner, pid, diagnostics,
        agents:[{agent_id:"agent-one",display_name:"Alice",workspace_root:"/private"}],
      });
    }) as typeof fetch;
    renderCard();
    const banner = await screen.findByTestId("desktop-node-diagnostics");
    expect(banner).toHaveTextContent("正在自动重连");
    expect(banner).toHaveTextContent("同步已暂停");
    expect(banner).toHaveTextContent("已隔离 2 条");
    expect(banner).toHaveTextContent("预览超时");
    expect(banner).not.toHaveTextContent("DO_NOT_RENDER");
    expect(within(banner).getByRole("link",{name:/Alice/})).toHaveAttribute("href","/settings/agents/agent-one");
    pid++;
    await user.click(screen.getByRole("button",{name:"重新检查"}));
    await waitFor(()=>expect(screen.queryByTestId("desktop-node-diagnostics")).toBeNull());
    owner="elsewhere"; pid--;
    await act(async()=>{window.dispatchEvent(new CustomEvent(desktopWindowEvents.context));});
    await waitFor(()=>expect(globalThis.fetch).toHaveBeenCalledTimes(6));
    expect(screen.queryByTestId("desktop-node-diagnostics")).toBeNull();
  });

  it("rechecks a supervisor conflict without starting the stopped node or trusting a failed read", async () => {
    let failed = false;
    const user = userEvent.setup();
    const calls: string[] = [];
    const client = createTestQueryClient();
    globalThis.fetch = vi.fn(async (input) => {
      const path = new URL(String(input), window.location.origin).pathname;
      calls.push(path);
      if (path === "/desktop/v1/context") {
        return Response.json(makeContextPayload({code:"gateway_config_mismatch",message:"old conflict"}));
      }
      if (failed) return Response.json({detail:"unavailable"}, {status:500});
      return Response.json({ownership:"managed_stopped", node_id:"n", node_name:"Mac", running:false});
    }) as typeof fetch;
    const card = renderCard(client);
    const button = await screen.findByRole("button",{name:"重新检查"});
    failed = true;
    await user.click(button);
    await waitFor(()=>expect(button).toBeEnabled());
    expect(screen.getByTestId("desktop-local-node-error")).toBeInTheDocument();
    failed = false;
    await user.click(button);
    await waitFor(()=>expect(screen.queryByTestId("desktop-local-node-error")).toBeNull());
    expect(screen.getByText("已停止运行")).toBeInTheDocument();
    expect(calls.filter(p=>p.endsWith("/inspect"))).toHaveLength(3);
    expect(calls.some(p=>p.endsWith("/lifecycle"))).toBe(false);
    // The supervisor can still be in backoff on the next visit.
    card.unmount();
    renderCard(client);
    await waitFor(()=>expect(calls.filter(p=>p.endsWith("/context"))).toHaveLength(2));
    await act(async()=>{window.dispatchEvent(new CustomEvent(desktopWindowEvents.context));});
    await waitFor(()=>expect(calls.filter(p=>p.endsWith("/context"))).toHaveLength(3));
    expect(screen.queryByTestId("desktop-local-node-error")).toBeNull();
  });

  it("retires a visible snapshot immediately on a workspace epoch change", async () => {
    globalThis.fetch = vi.fn(async input => {
      if (String(input).endsWith("/context")) return Response.json(makeContextPayload(null));
      return Response.json({ownership:"managed_online", node_name:"Mac", node_id:"n1", running:true,
        owner_id:TEST_AUTH_USER.owner_id, pid:2, diagnostics:{pid:2,work:"paused",quarantined:0,inspections:[]}});
    }) as typeof fetch;
    renderCard();
    expect(await screen.findByTestId("desktop-node-diagnostics")).toBeInTheDocument();
    act(() => setDesktopBootContextForTest({
      imOrigin:"https://im.example.com", storageKey:"https://im.example.com", contextEpoch:2,platform:"darwin-arm64",
    }));
    expect(screen.queryByTestId("desktop-node-diagnostics")).toBeNull();
  });

  it("opens the guide without a listing for a revoked node and routes a creation preview to its computer", async () => {
    const open = vi.fn();
    globalThis.fetch = vi.fn(async input => {
      if (String(input).endsWith("/context")) return Response.json(makeContextPayload(null));
      return Response.json({ownership:"managed_online",node_name:"Mac",node_id:"revoked",running:true,
        owner_id:TEST_AUTH_USER.owner_id,pid:2,diagnostics:{pid:2,relay:"rejected",quarantined:0,
        inspections:[{operation:"preview",reason:"timeout"}]}});
    }) as typeof fetch;
    renderCard(createTestQueryClient(), open);
    await userEvent.click(await screen.findByRole("button",{name:"查看接入指引"}));
    expect(open).toHaveBeenCalledWith("revoked");
    expect(screen.getByRole("link",{name:"返回新建助手页"})).toHaveAttribute("href","/settings/nodes/revoked/agents/new");
  });

  it("renders actionable Chinese conflict alert when inspect reports state_conflict instead of plain stopped", async () => {
    globalThis.fetch = vi.fn(async (input) => {
      const path = new URL(String(input), window.location.origin).pathname;
      if (path === "/desktop/v1/context") {
        return Response.json(makeContextPayload(null));
      }
      if (path === "/desktop/v1/local-node/inspect") {
        return Response.json({
          ownership: "managed_stopped",
          node_name: "MacBook-Pro",
          running: false,
          ready: false,
          connected: false,
          autostart: true,
          state_conflict: {
            code: "gateway_config_mismatch",
            message: "Gateway state belongs to another config; refusing to signal it",
            config_path: "/Users/demo/.nanoassistant/other/config.yaml",
          },
        });
      }
      return Response.json({ ok: true });
    }) as typeof fetch;

    renderCard();

    const alert = await screen.findByTestId("desktop-local-node-error");
    expect(alert).toHaveTextContent("检测到另一份配置的本地节点仍在运行，无法启动当前配置节点");
    expect(alert).toHaveTextContent("请先停止正在运行的旧节点");
    expect(alert).toHaveTextContent("/Users/demo/.nanoassistant/other/config.yaml");
    expect(alert).not.toHaveTextContent("Gateway state belongs to another config");
    expect(screen.getByText("配置冲突 · 无法启动")).toBeInTheDocument();
  });

  it("surfaces supervision local_node_error from host context and clears it automatically after recovery", async () => {
    let contextError: { code: string; message: string; config_path?: string } | null = {
      code: "gateway_config_mismatch",
      message: "Gateway state belongs to another config; refusing to signal it",
      config_path: "/other/config.yaml",
    };
    let running = false;

    globalThis.fetch = vi.fn(async (input) => {
      const path = new URL(String(input), window.location.origin).pathname;
      if (path === "/desktop/v1/context") {
        return Response.json(makeContextPayload(contextError));
      }
      if (path === "/desktop/v1/local-node/inspect") {
        return Response.json({
          ownership: running ? "managed_online" : "managed_stopped",
          node_name: "MacBook-Pro",
          running,
          ready: running,
          connected: running,
          autostart: true,
        });
      }
      return Response.json({ ok: true });
    }) as typeof fetch;

    renderCard();

    expect(await screen.findByTestId("desktop-local-node-error")).toHaveTextContent(
      "检测到另一份配置的本地节点仍在运行，无法启动当前配置节点",
    );

    contextError = null;
    running = true;
    await act(async () => {
      window.dispatchEvent(new CustomEvent(desktopWindowEvents.context));
    });

    await waitFor(() => {
      expect(screen.queryByTestId("desktop-local-node-error")).toBeNull();
    });
  });

  it("localizes manual start HTTP 409 gateway_config_mismatch instead of showing raw English stderr", async () => {
    const user = userEvent.setup();
    globalThis.fetch = vi.fn(async (input) => {
      const path = new URL(String(input), window.location.origin).pathname;
      if (path === "/desktop/v1/context") {
        return Response.json(makeContextPayload(null));
      }
      if (path === "/desktop/v1/local-node/inspect") {
        return Response.json({
          ownership: "managed_stopped",
          node_name: "MacBook-Pro",
          running: false,
          ready: false,
          connected: false,
          autostart: false,
        });
      }
      if (path === "/desktop/v1/local-node/lifecycle") {
        return Response.json(
          {
            code: "gateway_config_mismatch",
            detail: "Gateway state belongs to another config; refusing to signal it",
          },
          { status: 409 },
        );
      }
      return Response.json({ ok: true });
    }) as typeof fetch;

    renderCard();

    const startBtn = await screen.findByRole("button", { name: "启动" });
    await user.click(startBtn);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("检测到另一份配置的本地节点仍在运行，无法启动当前配置节点");
    expect(alert).not.toHaveTextContent("Gateway state belongs to another config");
    await user.click(screen.getByRole("button",{name:"重新检查"}));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByText("已停止运行")).toBeInTheDocument();
  });
});
