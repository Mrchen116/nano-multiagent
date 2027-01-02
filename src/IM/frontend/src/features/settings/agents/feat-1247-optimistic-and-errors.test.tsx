import { featureDependencies } from "@nano/product-contracts/capabilities";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../auth/auth-store";
import { setLanguage } from "../../../i18n";
import { createTestQueryClient, withMemoryDataRouter } from "../../../test/query-providers";
import { TEST_ACCESS_TOKEN, TEST_AUTH_USER } from "../../../test/render-router";
import { useAgentCapabilityQueueStore, projectOptimisticCapabilityConfig } from "./agent-capability-queue-store";
import { AgentConfigToastHost } from "./agent-config-toast-host";
import { useAgentConfigToastStore } from "./agent-config-toast-store";
import { formatAgentConfigError } from "./agent-config-errors";
import { knownRuntimeRecoveryReason } from "./runtime-verification";
import { AgentDeletionCard, AgentDeletionDialog, AgentDeletionStatus, useAgentDeletion } from "./agent-deletion";
import { AgentFeatureField } from "./agent-behavior-fields";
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
    updated_at: "2026-12-29T10:00:00Z",
    ...overrides,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 25));

function DeletionUxHarness({ agentId }: { agentId: string }) {
  const deletion = useAgentDeletion(agentId, true, true);
  const [open, setOpen] = useState(false);
  return (
    <div>
      <AgentDeletionStatus deletion={deletion} online />
      <AgentDeletionCard deletion={deletion} online onOpenDelete={() => setOpen(true)} />
      <AgentDeletionDialog open={open} onOpenChange={setOpen} deletion={deletion} name="Ops" online />
    </div>
  );
}

describe("feat-1247 optimistic switches, structured errors, toast priority, and two-stage deletion", () => {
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

  it("allows mid-flight flip-back while waiting_idle without snap-back on late old success", async () => {
    const caps = makeCapabilities();
    const base = makeConfig({ profile_version: 5, features: { computer_use: false, dreaming: true } });
    const patchFeatures: boolean[] = [];

    fetchMock.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? "GET").toUpperCase() === "PATCH") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { features?: Record<string, boolean> };
        const desired = Boolean(body.features?.computer_use);
        patchFeatures.push(desired);
        if (patchFeatures.length === 1) {
          return json(
            {
              detail: {
                code: "config_apply_pending",
                operation_id: "op-on-1",
                changed_keys: ["feature:computer_use"],
                reason: "waiting_idle",
                started_at: "2026-12-29T10:00:01Z",
              },
            },
            503,
          );
        }
        return json({ ...base, profile_version: 7, features: { computer_use: desired, dreaming: true } });
      }
      return json({}, 404);
    });

    const store = useAgentCapabilityQueueStore.getState();
    store.syncContext("zen-r", { serverBase: base, capabilities: caps, personal: false, zh: true, pendingOperation: null });

    // Flip ON -> server replies 503 waiting_idle
    store.enqueue("zen-r", [{ kind: "feature", name: "computer_use", enabled: true }]);
    await flush();
    expect(useAgentCapabilityQueueStore.getState().itemsByAgent["zen-r"]).toEqual(
      expect.arrayContaining([expect.objectContaining({ targetKey: "feature:computer_use", desiredEnabled: true, phase: "waiting_idle" })]),
    );

    // User immediately flips back OFF while op-on-1 is waiting_idle -> queued behind it, optimistic state is OFF
    store.enqueue("zen-r", [{ kind: "feature", name: "computer_use", enabled: false }]);
    const itemsAfterFlipBack = useAgentCapabilityQueueStore.getState().itemsByAgent["zen-r"] ?? [];
    expect(itemsAfterFlipBack).toHaveLength(2);
    const projectedMidFlight = projectOptimisticCapabilityConfig(base, itemsAfterFlipBack, caps, false);
    expect(projectedMidFlight.features?.computer_use).toBe(false);

    // Late old op-on-1 commits on server (computer_use: true, v6); optimistic UI stays OFF and immediately drains OFF -> v7
    const serverAfterOn = makeConfig({ profile_version: 6, features: { computer_use: true, dreaming: true } });
    store.reconcileFromServer("zen-r", serverAfterOn, null as PendingConfigOperation | null, true);
    await flush();

    expect(patchFeatures).toEqual([true, false]);
    expect(useAgentCapabilityQueueStore.getState().itemsByAgent["zen-r"] ?? []).toHaveLength(0);
  });

  it("silently discards a superseded late failure when the user already flipped the switch back", async () => {
    const caps = makeCapabilities();
    const base = makeConfig({ profile_version: 5, features: { computer_use: false, dreaming: true } });

    fetchMock.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? "GET").toUpperCase() === "PATCH") {
        return json(
          {
            detail: {
              code: "config_apply_pending",
              operation_id: "op-on-fail",
              changed_keys: ["feature:computer_use"],
              reason: "waiting_idle",
              started_at: "2026-12-29T10:00:01Z",
            },
          },
          503,
        );
      }
      return json({}, 404);
    });

    const store = useAgentCapabilityQueueStore.getState();
    store.syncContext("zen-r", { serverBase: base, capabilities: caps, personal: false, zh: true, pendingOperation: null });
    store.enqueue("zen-r", [{ kind: "feature", name: "computer_use", enabled: true }]);
    await flush();

    // User flips back OFF while op-on-fail is waiting_idle
    store.enqueue("zen-r", [{ kind: "feature", name: "computer_use", enabled: false }]);

    // Old op-on-fail gets rejected by server; since OFF matches base, it drops cleanly with NO stale red error
    useAgentConfigToastStore.getState().pushToast({
      agentId: "zen-r",
      displayName: "禅",
      operationId: "op-on-fail",
      status: "rejected",
      changedKeys: ["feature:computer_use"],
      errorCode: "agent_busy",
      message: "old request failed",
    });
    store.reconcileFromServer("zen-r", base, null, true);
    await flush();

    const remaining = useAgentCapabilityQueueStore.getState().itemsByAgent["zen-r"] ?? [];
    expect(remaining.filter((item) => item.phase === "error")).toHaveLength(0);
  });

  it("keeps feature toggles interactive during waiting_idle and renders collapsible diagnostic + deletion jump on error", async () => {
    const caps = makeCapabilities();
    const onToggle = vi.fn();
    const onViewDeletion = vi.fn();
    const user = userEvent.setup();
    const formatted = formatAgentConfigError({
      code: "agent_deletion_cleanup_incomplete",
      detail: "Error: Agent deletion cleanup did not finish",
      zh: true,
    });

    render(
      <AgentFeatureField
        features={caps.features ?? []}
        enabled={{ computer_use: true, dreaming: true }}
        liveMode
        onToggle={onToggle}
        itemStates={{
          computer_use: { phase: "waiting_idle", enabled: true },
          dreaming: {
            phase: "error",
            message: formatted.summary,
            diagnostic: formatted.diagnostic,
            recoveryAction: formatted.recoveryAction,
          },
        }}
        onViewDeletionStatus={onViewDeletion}
      />,
    );

    const computerUseToggle = document.querySelector<HTMLInputElement>('[data-feature-key="computer_use"]')!;
    expect(computerUseToggle).not.toBeDisabled();
    await user.click(computerUseToggle);
    expect(onToggle).toHaveBeenCalledWith("computer_use", false);

    // Diagnostic details stay collapsed until expanded, hiding raw technical error text from default view
    expect(screen.queryByText(/Agent deletion cleanup did not finish/)).toBeNull();
    await user.click(screen.getByRole("button", { name: /Technical details|查看技术详情/ }));
    expect(screen.getByText(/agent_deletion_cleanup_incomplete/)).toBeVisible();

    await user.click(screen.getByRole("button", { name: /View deletion status|查看删除状态/ }));
    expect(onViewDeletion).toHaveBeenCalledTimes(1);
  });

  it("prioritizes main_runtime over incidental feature keys in background toasts and suppresses self-echo on any settings section", () => {
    const toastStore = useAgentConfigToastStore.getState();

    // Suppress when viewing any settings section of the same agent (e.g. config)
    toastStore.setActiveView({ agentId: "zen-r", section: "config" });
    toastStore.pushToast({
      agentId: "zen-r",
      displayName: "禅",
      operationId: "op-suppressed",
      status: "rejected",
      changedKeys: ["main_runtime", "feature:plugin_management"],
      errorCode: "agent_deletion_cleanup_incomplete",
      message: "Agent deletion cleanup did not finish",
    });
    expect(useAgentConfigToastStore.getState().toasts).toHaveLength(0);

    // After leaving the agent's settings, render background toast with main_runtime priority + plain-language detail
    toastStore.setActiveView(null);
    toastStore.pushToast({
      agentId: "zen-r",
      displayName: "禅",
      operationId: "op-bg",
      status: "rejected",
      changedKeys: ["feature:plugin_management", "main_runtime"],
      errorCode: "agent_deletion_cleanup_incomplete",
      message: "Error: Agent deletion cleanup did not finish",
    });

    const client = createTestQueryClient();
    render(withMemoryDataRouter(client, <AgentConfigToastHost />));
    const toast = screen.getByTestId("agent-config-toast-op-bg");
    expect(toast.textContent).toMatch(/Main engine switch|主引擎切换/);
    expect(toast.textContent).not.toMatch(/plugin_management/);
    expect(toast.textContent).not.toMatch(/Error: Agent deletion/);
  });

  it("renders pre-purge dismiss button, post-purge cleanup-only banner, and has_pending_config dialog callout", async () => {
    let viewState: Record<string, unknown> = {
      agent_id: "ag-1247",
      eligible: true,
      has_pending_config: true,
      revision: 2,
      profile_version: 3,
      operation: {
        operation_id: "op-pre",
        state: "failed",
        failure_stage: "plan",
        purged: false,
        delete_workspace: false,
        error_detail: "workspace conflict",
      },
    };
    let dismissed = false;
    fetchMock.mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).endsWith("/deletion") && init?.method === "DELETE") {
        dismissed = true;
        viewState = {
          agent_id: "ag-1247",
          eligible: true,
          has_pending_config: true,
          revision: 2,
          profile_version: 3,
          workspace: { path: "/tmp/ag-1247", witness: "w-1" },
        };
        return json(viewState);
      }
      return json(viewState);
    });

    const client = createTestQueryClient();
    const user = userEvent.setup();
    render(withMemoryDataRouter(client, <DeletionUxHarness agentId="ag-1247" />));

    // Pre-purge failure shows both Retry deletion and Dismiss on banner, and keeps bottom AgentDeletionCard visible (F-06)
    expect(await screen.findByText(/Could not delete assistant|未能删除助手/)).toBeVisible();
    const statusBanner = screen.getByTestId("agent-deletion-status");
    expect(within(statusBanner).getByRole("button", { name: /Retry deletion|重试删除/ })).toBeVisible();
    const dismissBtn = within(statusBanner).getByRole("button", { name: /Dismiss|关闭提示/ });
    expect(dismissBtn).toBeVisible();
    expect(document.querySelector('[data-group="delete"]')).not.toBeNull();

    await user.click(dismissBtn);
    await waitFor(() => expect(dismissed).toBe(true));

    // After dismissal, Delete assistant card returns and opens dialog with pending-config note
    const deleteBtn = await screen.findByRole("button", { name: /Delete assistant|删除助手/ });
    await user.click(deleteBtn);
    expect(await screen.findByTestId("agent-delete-pending-config-note")).toBeVisible();
  });

  it("does not degrade mapped business codes into generic model/connection hints on runtime switch (F-05)", () => {
    expect(knownRuntimeRecoveryReason("workspace_parent_missing")).toBeNull();
    expect(knownRuntimeRecoveryReason("capability_in_use")).toBeNull();
    expect(knownRuntimeRecoveryReason("invalid_agent_config")).toBeNull();

    const workspaceErr = formatAgentConfigError({
      code: "workspace_parent_missing",
      detail: "ENOENT parent dir",
      zh: true,
    });
    expect(workspaceErr.summary).toContain("工作区路径不可用");
    expect(workspaceErr.summary).not.toContain("模型设置");

    const legacyFence = formatAgentConfigError({
      code: "invalid_agent_config",
      detail: "Error: Agent deletion requested",
      zh: true,
    });
    expect(legacyFence.summary).toContain("正在删除中");
    expect(legacyFence.recoveryAction).toBe("view_deletion");
  });

  it("localizes orphan cleanup English details in Chinese deletion banner without leaking raw text", async () => {
    setLanguage("zh");
    try {
      fetchMock.mockResolvedValue(json({
        agent_id: "ag-orphan",
        eligible: false,
        revision: 2,
        profile_version: 3,
        operation: {
          operation_id: "op-orphan",
          state: "failed",
          failure_stage: "cleanup",
          purged: true,
          delete_workspace: false,
          error_detail: "Previous agent deletion cleanup did not finish on this computer.",
        },
      }));
      const user = userEvent.setup();
      render(withMemoryDataRouter(createTestQueryClient(), <DeletionUxHarness agentId="ag-orphan" />));
      expect(await screen.findByText("删除未完成，助手已无法使用")).toBeVisible();
      expect(screen.queryByText(/Previous agent deletion cleanup/)).toBeNull();
      await user.click(screen.getByRole("button", { name: "查看技术详情" }));
      expect(screen.getByText(/Previous agent deletion cleanup did not finish/)).toBeVisible();
    } finally {
      setLanguage("en");
    }
  });
});
