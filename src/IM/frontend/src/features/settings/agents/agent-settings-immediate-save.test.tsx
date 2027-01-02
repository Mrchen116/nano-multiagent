import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter } from "react-router-dom";
import { featureDependencies } from "@nano/product-contracts/capabilities";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguage } from "../../../i18n";
import { createTestQueryClient, withDataRouter } from "../../../test/query-providers";
import { TEST_ACCESS_TOKEN, TEST_AUTH_USER } from "../../../test/render-router";
import type { UserStreamSubscriber } from "../../../realtime/user-stream";
import { useAuthStore } from "../../auth/auth-store";
import { useAgentCapabilityQueueStore } from "./agent-capability-queue-store";
import { AgentConfigToastHost } from "./agent-config-toast-host";
import { useAgentConfigToastStore } from "./agent-config-toast-store";
import { AgentDetailPage } from "./agent-detail-page";
import type { AgentConfig, DesktopPermissions, PendingConfigOperation } from "./im-agent-config-api";

const stream = vi.hoisted(() => ({ subscribers: new Set<UserStreamSubscriber>() }));
vi.mock("../../../realtime/user-stream", () => ({
  retryUserStreamNow: vi.fn(),
  subscribeUserStream: (subscriber: UserStreamSubscriber) => {
    stream.subscribers.add(subscriber);
    return () => stream.subscribers.delete(subscriber);
  },
}));
vi.mock("./agents-rail-desktop", () => ({ AgentsRailDesktop: () => null }));
vi.mock("../nodes/browser-pairing-section", () => ({
  BrowserPairingSection: () => <div data-testid="mock-browser-pairing">chrome</div>,
}));

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

describe("feat-1135 immediate capability toggle, async waiting_idle, permissions layer, and background toast", () => {
  const fetchMock = vi.fn();
  const basePath = "/im/v1/agents/zen-1";
  let config: AgentConfig;
  let pendingOp: PendingConfigOperation | null;
  let desktopPerms: DesktopPermissions;
  let patchHandler: (body: Record<string, unknown>) => Response;
  let settingsCalls: string[];
  let ensureCalls: Array<{ url: string; body: Record<string, unknown> }>;

  function makeSettingsPayload() {
    return {
      config,
      node: { node_id: "node-mac", state: "online" },
      display: {
        source: "unavailable",
        captured_at: null,
        data: null,
        error: null,
      },
      live_capabilities: {
        node_id: "node-mac",
        node_name: "MacBook-Air",
        node_status: "online",
        inherited_approval_rules: "codex",
        platform_default_model: "gpt-5.4",
        models: [{ name: "gpt-5.4", provider: "openai" }],
        fixed_tools: [],
        tools: [
          { name: "read", description: "Read", default_on: true },
          { name: "computer_use", description: "Desktop control", default_on: false },
        ],
        skills: [
          { name: "nano-computer-use", description: "Computer use guide", default_on: false, source_group: "global" },
          { name: "custom-skill", description: "Custom", default_on: true, source_group: "global" },
        ],
        features: featureDependencies
          .filter((f) => ["computer_use", "dreaming"].includes(f.key))
          .map((f) => ({
            ...f,
            label_i18n: `feature.${f.key}.label`,
            help_i18n: `feature.${f.key}.help`,
            available: true,
          })),
        desktop_permissions: desktopPerms,
      },
      pending_operation: pendingOp,
      ready: pendingOp === null,
    };
  }

  beforeEach(() => {
    setLanguage("zh");
    useAuthStore.setState({ user: TEST_AUTH_USER, accessToken: TEST_ACCESS_TOKEN, hydrated: true });
    useAgentConfigToastStore.setState({ toasts: [], activeView: null });
    useAgentCapabilityQueueStore.getState().resetAll();
    settingsCalls = [];
    ensureCalls = [];
    pendingOp = null;
    desktopPerms = {
      platform: "darwin",
      available: true,
      accessibility: false,
      screen_recording: true,
    };
    config = {
      agent_id: "zen-1",
      owner_id: TEST_AUTH_USER.owner_id,
      display_name: "禅",
      description: "",
      node_id: "node-mac",
      node_name: "MacBook-Air",
      node_status: "online",
      work_mode: "global",
      collaboration_scope: "team",
      default_model: "gpt-5.4",
      model_fallbacks: [],
      reasoning_effort: null,
      approval_mode: null,
      workspace_root: "/tmp/zen",
      workspace_is_default: true,
      profile_version: 5,
      updated_at: "2026-12-24T00:00:00Z",
      features: { computer_use: false, dreaming: true },
      tool_allowlist: ["read"],
      skills: [],
      skills_selection_mode: "explicit_denylist",
    };
    patchHandler = (body) => {
      config = { ...config, ...(body as Partial<AgentConfig>), profile_version: config.profile_version + 1 };
      return json(config);
    };
    globalThis.fetch = fetchMock as typeof fetch;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith(`${basePath}/settings`)) {
        settingsCalls.push(url);
        return json(makeSettingsPayload());
      }
      if (url === `${basePath}/capability-usage`) {
        return json({ checked_at: "now", active_tasks: 0, active_schedules: 0, busy: [] });
      }
      if (url === `${basePath}/config` && init?.method === "PATCH") {
        return patchHandler(JSON.parse(String(init.body)));
      }
      if (url === `${basePath}/role`) return json({ content: "", version: null });
      if (url === `${basePath}/lifecycle`) {
        return json({ desired: "enabled", observed: "enabled", revision: 1, applied_revision: 1 });
      }
      if (url.includes("/settings/sections/")) {
        return json({ source: "current", captured_at: "2026-12-24T00:00:00Z", data: [], error: null });
      }
      if (url === "/im/v1/nodes/node-mac/desktop-control/ensure" && init?.method === "POST") {
        ensureCalls.push({ url, body: init.body ? JSON.parse(String(init.body)) : {} });
        return json({ node_id: "node-mac", recovered: true, desktop_permissions: desktopPerms });
      }
      if (url === "/im/v1/agents") return json([]);
      return new Response(null, { status: 404 });
    });
  });

  afterEach(() => {
    fetchMock.mockReset();
    stream.subscribers.clear();
  });

  function renderApp(initialEntry = "/settings/agents/zen-1?view=abilities") {
    const queryClient = createTestQueryClient();
    const router = createMemoryRouter(
      [
        {
          path: "/settings/agents/:agentId",
          element: (
            <>
              <AgentDetailPage />
              <AgentConfigToastHost />
            </>
          ),
        },
        {
          path: "/chat",
          element: (
            <>
              <div data-testid="chat-screen">Chat Screen</div>
              <AgentConfigToastHost />
            </>
          ),
        },
      ],
      { initialEntries: [initialEntry] },
    );
    return { router, ...render(withDataRouter(queryClient, router)) };
  }

  it("commits computer_use immediately with no confirmation modal, no bottom Save bar, and renders layered macOS permissions with refresh=1 recheck", async () => {
    const user = userEvent.setup();
    renderApp();

    const cuToggle = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>('[data-feature-key="computer_use"]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(cuToggle.checked).toBe(false);
    expect(screen.queryByRole("button", { name: /保存修改|Save Agent/i })).toBeNull();

    await user.click(cuToggle);

    // No confirmation modal should appear.
    expect(screen.queryByRole("dialog")).toBeNull();
    // Immediate PATCH sent without clicking any Save bar.
    await waitFor(() => expect(cuToggle.checked).toBe(true));
    // Fast commit stays quiet (no transient "生效中" / "✓ 已生效" flash, no sibling lockout line).
    // While macOS Accessibility permission is still missing, steady amber "需本机授权" remains visible.
    expect(screen.getByTestId("feature-status-pill-computer_use")).toHaveTextContent("需本机授权");
    expect(screen.queryByText(/等待当前更改生效后可继续调整/)).toBeNull();
    expect(screen.queryByText(/已同步到/)).toBeNull();
    expect(screen.queryByRole("button", { name: /保存修改|Save Agent/i })).toBeNull();

    // Layered macOS desktop permissions card names the computer while toggle stays ON
    // (even when CuaDriver daemon is running: available=true, accessibility=false).
    const permCard = await screen.findByTestId("desktop-permissions-card");
    expect(permCard).toHaveTextContent("MacBook-Air");
    expect(permCard).toHaveTextContent("辅助功能");
    expect(permCard).toHaveTextContent("Cua Driver");
    expect(cuToggle.checked).toBe(true);

    // When daemon is unavailable (available=false without booleans), shows retry recovery without telling user to install CuaDriver.
    desktopPerms = { platform: "darwin", available: false, state: "start_failed", message: "CuaDriver not running" };
    await user.click(screen.getByTestId("refresh-desktop-permissions-btn"));
    await waitFor(() => expect(screen.getByTestId("desktop-permissions-card")).toHaveTextContent("桌面控制组件暂未启动"));
    expect(screen.getByTestId("desktop-permissions-card")).not.toHaveTextContent(/CuaDriver|已就绪/);

    // Clicking 重试 calls POST /desktop-control/ensure and hides the card quietly once ready.
    desktopPerms = { platform: "darwin", available: true, state: "ready", accessibility: true, screen_recording: true };
    await user.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(ensureCalls.length).toBeGreaterThan(0));
    await waitFor(() => expect(settingsCalls.some((u) => u.includes("refresh=1"))).toBe(true));
    await waitFor(() => expect(screen.queryByTestId("desktop-permissions-card")).toBeNull());
  });

  it("shows starting state while first-time enabling computer_use and refreshes desktop permissions automatically on commit", async () => {
    const user = userEvent.setup();
    desktopPerms = { platform: "darwin", available: false, state: "start_failed", message: "daemon stopped" };
    let resolvePatch!: (res: Response) => void;
    patchHandler = () => {
      // Simulate backend auto-starting bundled CuaDriver during PATCH so subsequent ?refresh=1 sees ready.
      return new Promise<Response>((resolve) => {
        resolvePatch = resolve;
      }) as unknown as Response;
    };
    renderApp();

    const cuToggle = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>('[data-feature-key="computer_use"]');
      expect(el).not.toBeNull();
      return el!;
    });

    await user.click(cuToggle);

    // While enabling computer_use, card projects starting instead of flashing start_failed.
    const startingCard = await screen.findByTestId("desktop-permissions-card");
    expect(startingCard).toHaveTextContent("正在准备桌面控制");

    // Once PATCH commits, backend has started CuaDriver and settings refreshes with ?refresh=1.
    config = { ...config, features: { computer_use: true, dreaming: true }, profile_version: 6 };
    desktopPerms = { platform: "darwin", available: true, state: "ready", accessibility: true, screen_recording: true };
    resolvePatch(json(config));

    await waitFor(() => expect(settingsCalls.some((u) => u.includes("refresh=1"))).toBe(true));
    await waitFor(() => expect(screen.queryByTestId("desktop-permissions-card")).toBeNull());
  });

  it("reverts optimistic toggle and unlocks UI when a background waiting_idle op settles as rejected", async () => {
    const user = userEvent.setup();
    patchHandler = () => {
      pendingOp = {
        operation_id: "op-reject-bg",
        status: "pending",
        changed_keys: ["feature:computer_use"],
        reason: "waiting_idle",
        started_at: "2026-12-24T00:01:00Z",
      };
      return json(
        {
          detail: {
            code: "config_apply_pending",
            message: "Waiting for idle",
            operation_id: "op-reject-bg",
            changed_keys: ["feature:computer_use"],
            reason: "waiting_idle",
            started_at: "2026-12-24T00:01:00Z",
          },
        },
        503,
      );
    };
    desktopPerms = { platform: "darwin", available: true, accessibility: true, screen_recording: true };
    renderApp();

    const cuToggle = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>('[data-feature-key="computer_use"]');
      expect(el).not.toBeNull();
      return el!;
    });

    await user.click(cuToggle);
    await waitFor(() => expect(screen.getByTestId("feature-status-pill-computer_use")).toHaveTextContent("等待生效"));
    expect(cuToggle.checked).toBe(true);

    // Background apply is rejected on node -> profile_version unchanged, pending_operation clears.
    pendingOp = null;
    await act(async () => {
      for (const subscriber of stream.subscribers) {
        subscriber.onEvent({
          eventType: "agent.config.updated",
          payload: {
            agent_id: "zen-1",
            display_name: "禅",
            operation_id: "op-reject-bg",
            status: "rejected",
            changed_keys: ["feature:computer_use"],
            error_code: "operation_conflict",
            message: "节点配置冲突，未应用",
          },
        });
      }
    });

    // Toggle reverts to OFF, shows inline 未生效 + plain-language reason + collapsible diagnostic, and unlocks sibling switches.
    await waitFor(() => expect(screen.getByTestId("feature-status-pill-computer_use")).toHaveTextContent("未生效"));
    expect(cuToggle.checked).toBe(false);
    expect(screen.getByTestId("feature-status-slot-computer_use")).toHaveTextContent("设置在别处已更新");
    await user.click(screen.getByRole("button", { name: "查看技术详情" }));
    expect(screen.getByTestId("feature-diagnostic-computer_use")).toHaveTextContent("节点配置冲突，未应用");
    expect(document.querySelector<HTMLInputElement>('[data-feature-key="dreaming"]')).not.toBeDisabled();
  });

  it("handles busy waiting_idle without blocking navigation, keeps Tools/Skills visible, and shows background floating toast when away", async () => {
    const user = userEvent.setup();
    patchHandler = () => {
      pendingOp = {
        operation_id: "op-busy-1",
        status: "pending",
        changed_keys: ["feature:computer_use"],
        reason: "waiting_idle",
        started_at: "2026-12-24T00:01:00Z",
      };
      return json(
        {
          detail: {
            code: "config_apply_pending",
            message: "Waiting for current reply to finish",
            operation_id: "op-busy-1",
            changed_keys: ["feature:computer_use"],
            reason: "waiting_idle",
            started_at: "2026-12-24T00:01:00Z",
          },
        },
        503,
      );
    };
    const { router } = renderApp();

    const cuToggle = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>('[data-feature-key="computer_use"]');
      expect(el).not.toBeNull();
      return el!;
    });

    await user.click(cuToggle);

    // Shows inline waiting_idle state, no top yellow lockout banner, Tools/Skills stay confirmed and visible.
    await waitFor(() => expect(screen.getByTestId("feature-status-pill-computer_use")).toHaveTextContent("等待生效"));
    expect(screen.getByTestId("feature-status-slot-computer_use")).toHaveTextContent("当前回复结束后生效，可先离开");
    expect(screen.queryByTestId("settings-availability")).toBeNull();
    expect(screen.getByTestId("pill-selector-tools-toggle")).toBeInTheDocument();
    expect(screen.getByTestId("pill-selector-skills-mode")).not.toHaveTextContent(/状态未确认|Catalog unavailable/i);

    // Navigating away to Chat succeeds immediately without any confirmation modal.
    await act(async () => {
      await router.navigate("/chat");
    });
    expect(screen.getByTestId("chat-screen")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();

    // When WS agent.config.updated arrives while away in Chat, the floating toast appears.
    config = { ...config, features: { computer_use: true, dreaming: true }, tool_allowlist: ["read", "computer_use"], profile_version: 6 };
    pendingOp = null;
    await act(async () => {
      for (const subscriber of stream.subscribers) {
        subscriber.onEvent({
          eventType: "agent.config.updated",
          payload: {
            agent_id: "zen-1",
            display_name: "禅",
            profile_version: 6,
            operation_id: "op-busy-1",
            status: "committed",
            changed_keys: ["feature:computer_use"],
          },
        });
      }
    });
    const toast = await screen.findByTestId("agent-config-toast-op-busy-1");
    expect(toast).toHaveTextContent("禅 已允许「电脑操作」");
    expect(toast).toHaveTextContent("MacBook-Air");
    expect(toast).toHaveTextContent("Cua Driver");
  });

  it("reverts failed capability toggle inline with Retry and Cancel without leaving stale state", async () => {
    const user = userEvent.setup();
    let failFirst = true;
    patchHandler = (body) => {
      if (failFirst) {
        failFirst = false;
        return json({ detail: { code: "agent_node_offline", message: "offline" } }, 409);
      }
      config = { ...config, ...(body as Partial<AgentConfig>), profile_version: config.profile_version + 1 };
      return json(config);
    };
    desktopPerms = { platform: "darwin", available: true, accessibility: true, screen_recording: true };
    renderApp();

    const cuToggle = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>('[data-feature-key="computer_use"]');
      expect(el).not.toBeNull();
      return el!;
    });

    await user.click(cuToggle);

    // Reverted back to OFF with inline error naming the offline computer + Retry / Cancel.
    await waitFor(() => expect(screen.getByTestId("feature-status-pill-computer_use")).toHaveTextContent("未生效"));
    expect(cuToggle.checked).toBe(false);
    expect(screen.getByTestId("feature-status-slot-computer_use")).toHaveTextContent("MacBook-Air");

    // Clicking 重试 commits quietly and turns the toggle ON (permissions ready -> no noisy status pill).
    await user.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(cuToggle.checked).toBe(true));
    await waitFor(() => expect(screen.queryByTestId("feature-status-pill-computer_use")).toBeNull());
  });

  it("re-enabling computer_use works immediately after a waiting_idle disable settles while away in Chat", async () => {
    const user = userEvent.setup();
    config = {
      ...config,
      profile_version: 16,
      features: { computer_use: true, dreaming: true },
      tool_allowlist: ["read", "computer_use"],
      skills: [],
    };
    desktopPerms = { platform: "darwin", available: true, state: "ready", accessibility: true, screen_recording: true };
    const patchBodies: Array<Record<string, unknown>> = [];
    let firstPatchPending = true;
    patchHandler = (body) => {
      patchBodies.push(body);
      if (firstPatchPending) {
        firstPatchPending = false;
        pendingOp = {
          operation_id: "op-v17",
          status: "pending",
          changed_keys: ["feature:computer_use", "tool:computer_use", "skill:nano-computer-use"],
          reason: "waiting_idle",
          started_at: "2026-12-24T07:27:37Z",
        };
        return json(
          {
            detail: {
              code: "config_apply_pending",
              message: "Configuration application is still being confirmed.",
              operation_id: "op-v17",
              changed_keys: ["feature:computer_use", "tool:computer_use", "skill:nano-computer-use"],
              reason: "waiting_idle",
              started_at: "2026-12-24T07:27:37Z",
            },
          },
          503,
        );
      }
      config = { ...config, ...(body as Partial<AgentConfig>), profile_version: config.profile_version + 1 };
      return json(config);
    };

    const { router } = renderApp();
    const cuToggle1 = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>('[data-feature-key="computer_use"]');
      expect(el?.checked).toBe(true);
      return el!;
    });

    // 1. Disable computer_use while agent is busy -> 503 waiting_idle.
    await user.click(cuToggle1);
    await waitFor(() => expect(screen.getByTestId("feature-status-pill-computer_use")).toHaveTextContent("等待生效"));

    // 2. Navigate away to Chat (AgentDetailPage unmounts while query cache still holds v16).
    await act(async () => {
      await router.navigate("/chat");
    });
    expect(screen.getByTestId("chat-screen")).toBeInTheDocument();

    // 3. Server commits v17 (computer_use=false) while user is in Chat and emits WS agent.config.updated.
    config = {
      ...config,
      profile_version: 17,
      features: { computer_use: false, dreaming: true },
      tool_allowlist: ["read"],
      skills: ["nano-computer-use"],
    };
    pendingOp = null;
    await act(async () => {
      for (const subscriber of stream.subscribers) {
        subscriber.onEvent({
          eventType: "agent.config.updated",
          payload: {
            agent_id: "zen-1",
            display_name: "禅",
            profile_version: 17,
            operation_id: "op-v17",
            status: "committed",
            changed_keys: ["feature:computer_use", "tool:computer_use", "skill:nano-computer-use"],
          },
        });
      }
    });
    // Wait for background reconciliation in AgentConfigToastHost to clear the queue.
    await waitFor(() => expect(useAgentCapabilityQueueStore.getState().itemsByAgent["zen-1"] ?? []).toHaveLength(0));

    // 4. Return to Abilities page (mounts with cached v16, then refetches v17).
    await act(async () => {
      await router.navigate("/settings/agents/zen-1?view=abilities");
    });
    const cuToggle2 = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>('[data-feature-key="computer_use"]');
      expect(el).not.toBeNull();
      expect(el!.checked).toBe(false);
      expect(el!.disabled).toBe(false);
      return el!;
    });

    // 5. Immediately click computer_use ON -> must send PATCH with computer_use=true and stay checked!
    const beforeCount = patchBodies.length;
    await user.click(cuToggle2);
    await waitFor(() => expect(patchBodies.length).toBe(beforeCount + 1));
    expect((patchBodies.at(-1)?.features as Record<string, boolean>)?.computer_use).toBe(true);
    await waitFor(() => expect(document.querySelector<HTMLInputElement>('[data-feature-key="computer_use"]')?.checked).toBe(true));
  });
});
