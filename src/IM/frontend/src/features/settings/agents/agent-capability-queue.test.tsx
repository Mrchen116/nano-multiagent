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
import type { AgentConfig, PendingConfigOperation } from "./im-agent-config-api";

const stream = vi.hoisted(() => ({ subscribers: new Set<UserStreamSubscriber>() }));
vi.mock("../../../realtime/user-stream", () => ({
  retryUserStreamNow: vi.fn(),
  subscribeUserStream: (subscriber: UserStreamSubscriber) => {
    stream.subscribers.add(subscriber);
    return () => stream.subscribers.delete(subscriber);
  },
}));
vi.mock("./agents-rail-desktop", () => ({ AgentsRailDesktop: () => null }));
vi.mock("../nodes/browser-pairing-section", () => ({ BrowserPairingSection: () => null }));

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

describe("feat-1135 per-item capability queue (system queues, never the user)", () => {
  const fetchMock = vi.fn();
  const basePath = "/im/v1/agents/zen-q";
  let config: AgentConfig;
  let pendingOp: PendingConfigOperation | null;
  let patchBodies: Array<Record<string, unknown>>;
  let patchHandler: (body: Record<string, unknown>) => Promise<Response> | Response;

  function makeSettingsPayload() {
    return {
      config,
      node: { node_id: "node-mac", state: "online" },
      display: { source: "unavailable", captured_at: null, data: null, error: null },
      live_capabilities: {
        node_id: "node-mac",
        node_name: "Mac mini",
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
          { name: "nano-computer-use", description: "Computer use", default_on: false, source_group: "global" },
        ],
        features: featureDependencies
          .filter((f) => ["computer_use", "dreaming"].includes(f.key))
          .map((f) => ({
            ...f,
            label_i18n: `feature.${f.key}.label`,
            help_i18n: `feature.${f.key}.help`,
            available: true,
          })),
        desktop_permissions: { platform: "darwin", available: true, accessibility: true, screen_recording: true },
      },
      pending_operation: pendingOp,
      ready: pendingOp === null,
    };
  }

  beforeEach(() => {
    setLanguage("zh");
    useAuthStore.setState({ user: TEST_AUTH_USER, accessToken: TEST_ACCESS_TOKEN, hydrated: true });
    useAgentConfigToastStore.setState({ toasts: [], activeView: null, lastOutcomesByOp: {}, desktopContextByAgent: {} });
    useAgentCapabilityQueueStore.getState().resetAll();
    pendingOp = null;
    patchBodies = [];
    config = {
      agent_id: "zen-q",
      owner_id: TEST_AUTH_USER.owner_id,
      display_name: "禅",
      description: "",
      node_id: "node-mac",
      node_name: "Mac mini",
      node_status: "online",
      work_mode: "global",
      collaboration_scope: "team",
      default_model: "gpt-5.4",
      model_fallbacks: [],
      reasoning_effort: null,
      approval_mode: null,
      workspace_root: "/tmp/zen-q",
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
      if (url.startsWith(`${basePath}/settings`)) return json(makeSettingsPayload());
      if (url === `${basePath}/capability-usage`) return json({ checked_at: "now", active_tasks: 0, active_schedules: 0, busy: [] });
      if (url === `${basePath}/config` && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        patchBodies.push(body);
        return await patchHandler(body);
      }
      if (url === `${basePath}/role`) return json({ content: "", version: null });
      if (url === `${basePath}/lifecycle`) return json({ desired: "enabled", observed: "enabled", revision: 1, applied_revision: 1 });
      if (url === "/im/v1/agents") return json([]);
      return new Response(null, { status: 404 });
    });
  });

  afterEach(() => {
    fetchMock.mockReset();
    stream.subscribers.clear();
  });

  function renderApp() {
    const queryClient = createTestQueryClient();
    const router = createMemoryRouter(
      [
        { path: "/settings/agents/:agentId", element: <><AgentDetailPage /><AgentConfigToastHost /></> },
        { path: "/chat", element: <><div data-testid="chat-screen">Chat</div><AgentConfigToastHost /></> },
      ],
      { initialEntries: ["/settings/agents/zen-q?view=abilities"] },
    );
    return { router, ...render(withDataRouter(queryClient, router)) };
  }

  async function waitForFeatureToggle(key: string) {
    return await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>(`[data-feature-key="${key}"]`);
      expect(el).not.toBeNull();
      return el!;
    });
  }

  it("queues rapid consecutive toggles in FIFO order without dimming or adding helper lines to sibling cards", async () => {
    const user = userEvent.setup();
    let releaseFirstPatch!: () => void;
    let callNum = 0;
    patchHandler = (body) => {
      callNum += 1;
      if (callNum === 1) {
        return new Promise<Response>((resolve) => {
          releaseFirstPatch = () => {
            config = { ...config, ...(body as Partial<AgentConfig>), profile_version: config.profile_version + 1 };
            resolve(json(config));
          };
        });
      }
      config = { ...config, ...(body as Partial<AgentConfig>), profile_version: config.profile_version + 1 };
      return json(config);
    };

    renderApp();
    const cuToggle = await waitForFeatureToggle("computer_use");
    const drToggle = await waitForFeatureToggle("dreaming");
    expect(cuToggle.checked).toBe(false);
    expect(drToggle.checked).toBe(true);

    // Click computer_use ON -> while first PATCH is still in-flight, sibling dreaming is NOT disabled and has NO lockout text.
    await user.click(cuToggle);
    await waitFor(() => expect(patchBodies.length).toBe(1));
    expect(drToggle).not.toBeDisabled();
    expect(screen.queryByText(/等待当前更改生效后可继续调整/)).toBeNull();
    expect(screen.queryByTestId("feature-status-pill-computer_use")).toBeNull();

    // Immediately click dreaming OFF while computer_use PATCH is still in-flight!
    await user.click(drToggle);
    expect(cuToggle.checked).toBe(true);
    expect(drToggle.checked).toBe(false);
    expect(patchBodies.length).toBe(1); // System queues PATCH #2 instead of colliding!

    // Release PATCH #1 -> PATCH #2 drains automatically with profile_version 6!
    await act(async () => { releaseFirstPatch(); });
    await waitFor(() => expect(patchBodies.length).toBe(2));
    expect(patchBodies[0]?.profile_version).toBe(5);
    expect(patchBodies[1]?.profile_version).toBe(6);
    expect((patchBodies[1]?.features as Record<string, boolean>)?.computer_use).toBe(true);
    expect((patchBodies[1]?.features as Record<string, boolean>)?.dreaming).toBe(false);
    expect(cuToggle.checked).toBe(true);
    expect(drToggle.checked).toBe(false);
    expect(screen.queryByTestId("feature-status-pill-computer_use")).toBeNull();
    expect(screen.queryByTestId("feature-status-pill-dreaming")).toBeNull();
  });

  it("reverts only the failed switch when one of two queued switches is rejected", async () => {
    const user = userEvent.setup();
    let releaseFirst!: () => void;
    let callNum = 0;
    patchHandler = (body) => {
      callNum += 1;
      if (callNum === 1) {
        return new Promise<Response>((resolve) => {
          releaseFirst = () => resolve(json({ detail: { code: "operation_conflict", message: "冲突未生效" } }, 409));
        });
      }
      config = { ...config, ...(body as Partial<AgentConfig>), profile_version: config.profile_version + 1 };
      return json(config);
    };

    renderApp();
    const cuToggle = await waitForFeatureToggle("computer_use");
    const drToggle = await waitForFeatureToggle("dreaming");

    await user.click(cuToggle);
    await waitFor(() => expect(patchBodies.length).toBe(1));
    await user.click(drToggle);
    await act(async () => { releaseFirst(); });

    await waitFor(() => expect(screen.getByTestId("feature-status-pill-computer_use")).toHaveTextContent("未生效"));
    await waitFor(() => expect(patchBodies.length).toBe(2));
    // Only computer_use reverted; dreaming succeeded and stayed OFF!
    expect(cuToggle.checked).toBe(false);
    expect(drToggle.checked).toBe(false);
    expect(screen.queryByTestId("feature-status-pill-dreaming")).toBeNull();
  });

  it("shows verifying instead of falsely failing on unknown network disconnect, then reconciles cleanly", async () => {
    const user = userEvent.setup();
    let firstDisconnect = true;
    patchHandler = () => {
      if (firstDisconnect) {
        firstDisconnect = false;
        // Simulate server actually committed right as connection dropped.
        config = { ...config, features: { computer_use: true, dreaming: true }, tool_allowlist: ["read", "computer_use"], profile_version: 6 };
        throw new TypeError("Failed to fetch");
      }
      return json(config);
    };

    renderApp();
    const cuToggle = await waitForFeatureToggle("computer_use");
    await user.click(cuToggle);

    // Reconciles via settings refetch: stays ON, never falsely shows "未生效"!
    await waitFor(() => expect(cuToggle.checked).toBe(true));
    await waitFor(() => expect(screen.queryByTestId("feature-status-pill-computer_use")).toBeNull());
    expect(screen.queryByText("未生效")).toBeNull();
  });

  it("drains a toggle queued behind waiting_idle even after navigating away to Chat", async () => {
    const user = userEvent.setup();
    let callNum = 0;
    patchHandler = (body) => {
      callNum += 1;
      if (callNum === 1) {
        pendingOp = {
          operation_id: "op-wait-1",
          status: "pending",
          changed_keys: ["feature:computer_use"],
          reason: "waiting_idle",
          started_at: "2026-12-24T00:01:00Z",
        };
        return json({ detail: { code: "config_apply_pending", operation_id: "op-wait-1", changed_keys: ["feature:computer_use"], reason: "waiting_idle" } }, 503);
      }
      config = { ...config, ...(body as Partial<AgentConfig>), profile_version: config.profile_version + 1 };
      return json(config);
    };

    const { router } = renderApp();
    const cuToggle = await waitForFeatureToggle("computer_use");
    const drToggle = await waitForFeatureToggle("dreaming");

    await user.click(cuToggle);
    await waitFor(() => expect(screen.getByTestId("feature-status-pill-computer_use")).toHaveTextContent("等待生效"));
    expect(drToggle).not.toBeDisabled();

    // Queue dreaming OFF behind waiting_idle computer_use, then leave to Chat!
    await user.click(drToggle);
    await waitFor(() => expect(screen.getByTestId("feature-status-pill-dreaming")).toHaveTextContent("等待生效"));
    await act(async () => { await router.navigate("/chat"); });
    expect(screen.getByTestId("chat-screen")).toBeInTheDocument();

    // Server settles op-wait-1 -> background queue automatically drains dreaming OFF!
    config = { ...config, features: { computer_use: true, dreaming: true }, tool_allowlist: ["read", "computer_use"], profile_version: 6 };
    pendingOp = null;
    await act(async () => {
      for (const sub of stream.subscribers) {
        sub.onEvent({
          eventType: "agent.config.updated",
          payload: { agent_id: "zen-q", display_name: "禅", profile_version: 6, operation_id: "op-wait-1", status: "committed", changed_keys: ["feature:computer_use"] },
        });
      }
    });

    await waitFor(() => expect(patchBodies.length).toBe(2));
    expect(patchBodies[1]?.profile_version).toBe(6);
    expect((patchBodies[1]?.features as Record<string, boolean>)?.dreaming).toBe(false);
  });
});
