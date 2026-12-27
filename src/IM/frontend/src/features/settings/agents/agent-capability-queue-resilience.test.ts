import { featureDependencies } from "@nano/product-contracts/capabilities";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../auth/auth-store";
import { TEST_ACCESS_TOKEN, TEST_AUTH_USER } from "../../../test/render-router";
import { useAgentCapabilityQueueStore } from "./agent-capability-queue-store";
import { useAgentConfigToastStore } from "./agent-config-toast-store";
import type { AgentConfig, CapabilitySnapshot, PendingConfigOperation } from "./im-agent-config-api";

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

function makeCapabilities(): CapabilitySnapshot {
  return {
    node_id: "node-mac",
    node_name: "Mac mini",
    node_status: "online",
    inherited_approval_rules: "codex",
    platform_default_model: "gpt-5.4",
    model_options: [{ name: "gpt-5.4", provider: "openai" }],
    fixed_tools: [],
    tools: [
      { name: "read", description: "Read", default_on: true },
      { name: "write", description: "Write", default_on: true },
      { name: "edit", description: "Edit", default_on: true },
      { name: "memory_maintenance", description: "Memory maintenance", default_on: true },
      { name: "computer_use", description: "Desktop control", default_on: false },
    ],
    skills: [{ name: "nano-computer-use", description: "Computer use", default_on: false, source_group: "global" }],
    features: featureDependencies
      .filter((f) => ["computer_use", "dreaming"].includes(f.key))
      .map((f) => ({
        ...f,
        label_i18n: `feature.${f.key}.label`,
        help_i18n: `feature.${f.key}.help`,
        available: true,
      })),
    desktop_permissions: { platform: "darwin", available: true, accessibility: true, screen_recording: true },
  };
}

function makeConfig(overrides: Partial<AgentConfig> = {}): AgentConfig {
  return {
    agent_id: "zen-r",
    owner_id: "u1",
    node_id: "node-mac",
    node_name: "Mac mini",
    node_status: "online",
    display_name: "禅",
    description: "",
    skills: [],
    skills_selection_mode: "explicit_denylist",
    tool_allowlist: ["read", "write", "edit", "memory_maintenance"],
    collaboration_scope: "team",
    main_runtime: "dsh",
    default_model: "gpt-5.4",
    model_fallbacks: [],
    reasoning_effort: "medium",
    approval_mode: null,
    work_mode: "global",
    execution_mode: "super",
    worker_policy: null,
    workspace_root: "/tmp/zen-r",
    workspace_is_default: true,
    features: { computer_use: false, dreaming: true },
    profile_version: 5,
    updated_at: "2026-12-24T10:00:00Z",
    ...overrides,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 25));

describe("agent-capability-queue-store resilience regressions", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    useAuthStore.setState({ user: TEST_AUTH_USER, accessToken: TEST_ACCESS_TOKEN, hydrated: true });
    useAgentConfigToastStore.setState({ toasts: [], activeView: null, lastOutcomesByOp: {}, desktopContextByAgent: {} });
    useAgentCapabilityQueueStore.getState().resetAll();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    useAgentCapabilityQueueStore.getState().resetAll();
    vi.unstubAllGlobals();
  });

  it("pauses without retry storm on foreign 503 config_apply_pending and resumes once cleared", async () => {
    const caps = makeCapabilities();
    const base = makeConfig({ profile_version: 5, features: { computer_use: false, dreaming: true } });
    let patchCalls = 0;

    fetchMock.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? "GET").toUpperCase() === "PATCH") {
        patchCalls += 1;
        if (patchCalls === 1) {
          return json(
            {
              detail: {
                code: "config_apply_pending",
                operation_id: "foreign-op-1",
                changed_keys: ["feature:heartbeat"],
                reason: "waiting_idle",
                started_at: "2026-12-24T10:00:01Z",
              },
            },
            503,
          );
        }
        return json({ ...base, profile_version: 7, features: { computer_use: true, dreaming: true } });
      }
      return json({}, 404);
    });

    const store = useAgentCapabilityQueueStore.getState();
    store.syncContext("zen-r", { serverBase: base, capabilities: caps, personal: false, zh: true, pendingOperation: null });
    store.enqueue("zen-r", [{ kind: "feature", name: "computer_use", enabled: true }]);
    await flush();

    // Must stop after 1 PATCH when foreign op holds the lock (no infinite tight retry loop).
    expect(patchCalls).toBe(1);
    const paused = useAgentCapabilityQueueStore.getState().itemsByAgent["zen-r"] ?? [];
    expect(paused).toHaveLength(1);
    expect(paused[0]?.phase).toBe("queued");

    // Server clears foreign pending op -> queue automatically resumes and drains once.
    store.reconcileFromServer(
      "zen-r",
      { ...base, profile_version: 6 },
      null,
      true,
    );
    await flush();

    expect(patchCalls).toBe(2);
    expect(useAgentCapabilityQueueStore.getState().itemsByAgent["zen-r"] ?? []).toHaveLength(0);
  });

  it("does not downgrade serverBase on stale syncContext and clears stale error after rapid toggle cancellation", async () => {
    const caps = makeCapabilities();
    const base = makeConfig({ profile_version: 5, features: { computer_use: false, dreaming: true } });
    const sentVersions: number[] = [];
    let releaseFirstPatch!: (res: Response) => void;

    fetchMock.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { profile_version: number; features: Record<string, boolean> };
      sentVersions.push(body.profile_version);
      if (sentVersions.length === 1) {
        return new Promise<Response>((resolve) => {
          releaseFirstPatch = resolve;
        });
      }
      return json({ ...base, profile_version: body.profile_version + 1, features: body.features });
    });

    const store = useAgentCapabilityQueueStore.getState();
    store.syncContext("zen-r", { serverBase: base, capabilities: caps, personal: false, zh: true });

    // Rapid ON -> OFF while first PATCH is still in-flight; first PATCH fails, second cancels out to server base.
    store.enqueue("zen-r", [{ kind: "feature", name: "computer_use", enabled: true }]);
    store.enqueue("zen-r", [{ kind: "feature", name: "computer_use", enabled: false }]);
    releaseFirstPatch(json({ detail: { code: "agent_node_offline", message: "offline" } }, 503));
    await flush();

    // Stale error from entry #1 must be cleared once follow-up intent converged with server state.
    expect(useAgentCapabilityQueueStore.getState().itemsByAgent["zen-r"] ?? []).toHaveLength(0);

    // Advance via a normal commit while detached to v6, then sync a stale cached v5 -> must NOT downgrade serverBase!
    store.detachCallbacks("zen-r");
    store.enqueue("zen-r", [{ kind: "feature", name: "dreaming", enabled: false }]);
    await flush();
    expect(sentVersions[1]).toBe(5);

    store.syncContext("zen-r", { serverBase: base, capabilities: caps, personal: false, zh: true });
    store.enqueue("zen-r", [{ kind: "feature", name: "computer_use", enabled: true }]);
    await flush();

    // Third PATCH must use monotonic v6 (not downgraded v5).
    expect(sentVersions[2]).toBe(6);
  });

  it("requires configMatchesItem on waiting_idle settlement and verifies detached transport errors in background", async () => {
    const caps = makeCapabilities();
    const base = makeConfig({ profile_version: 5, features: { computer_use: false, dreaming: true } });
    let phase: "waiting" | "network_drop" = "waiting";

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PATCH") {
        if (phase === "waiting") {
          return json(
            {
              detail: {
                code: "config_apply_pending",
                operation_id: "op-cu",
                changed_keys: ["feature:computer_use"],
                reason: "waiting_idle",
              },
            },
            503,
          );
        }
        throw new TypeError("Failed to fetch");
      }
      if (url.endsWith("/settings")) {
        return json({
          config: { ...base, profile_version: 8, features: { computer_use: false, dreaming: false } },
          node: { node_id: "node-mac", state: "online" },
          display: { source: "unavailable", captured_at: null, data: null, error: null },
          live_capabilities: {
            ...caps,
            models: caps.model_options,
          },
          pending_operation: null,
          ready: true,
        });
      }
      return json({}, 404);
    });

    const store = useAgentCapabilityQueueStore.getState();
    store.syncContext("zen-r", { serverBase: base, capabilities: caps, personal: false, zh: true });
    store.enqueue("zen-r", [{ kind: "feature", name: "computer_use", enabled: true }]);
    await flush();

    // Unrelated profile_version bump (5 -> 6) with computer_use STILL false must NOT mark waiting_idle applied!
    store.reconcileFromServer(
      "zen-r",
      { ...base, profile_version: 6, features: { computer_use: false, dreaming: true } },
      null as PendingConfigOperation | null,
      true,
    );
    const afterUnrelatedBump = useAgentCapabilityQueueStore.getState().itemsByAgent["zen-r"] ?? [];
    expect(afterUnrelatedBump).toHaveLength(1);
    expect(afterUnrelatedBump[0]?.phase).toBe("error");
    store.dismissItem("zen-r", "feature:computer_use");

    // Detached transport error during turn-OFF triggers background /settings reconciliation and clears when matched.
    phase = "network_drop";
    store.detachCallbacks("zen-r");
    store.enqueue("zen-r", [{ kind: "feature", name: "dreaming", enabled: false }]);
    await flush();

    expect(useAgentCapabilityQueueStore.getState().itemsByAgent["zen-r"] ?? []).toHaveLength(0);
  });
});
