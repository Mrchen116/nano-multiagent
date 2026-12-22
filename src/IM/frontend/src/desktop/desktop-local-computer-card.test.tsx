import { desktopWindowEvents } from "@nano/product-contracts/window-bridge";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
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

function renderCard() {
  const qc = createTestQueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <DesktopLocalComputerCard
          nodes={[]}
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
  });
});
