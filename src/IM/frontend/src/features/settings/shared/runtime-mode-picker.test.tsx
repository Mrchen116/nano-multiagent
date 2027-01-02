import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatSystemNotice } from "../../chat/system-notice";
import { AgentPermissionModeTrigger } from "../../chat/components/agent-permission-mode-pill";
import { patchForMainRuntimeChange } from "../agents/agent-draft-fields";
import * as agentApi from "../agents/im-agent-config-api";
import { useAuthStore } from "../../auth/auth-store";
import { RuntimeModePicker } from "./runtime-mode-picker";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("RuntimeModePicker & unified permission mode UX (feat-1280)", () => {
  it("exposes only 3 clean DSH modes (never auto-cc/auto-dsh) and preserves native external CLI mode names", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <RuntimeModePicker
        scope="agent"
        runtime="dsh"
        runtimeDisplayName="Crewden 内置"
        value={null}
        zh
        onChange={onChange}
      />,
    );

    expect(screen.getByTestId("runtime-mode-opt-ask")).toBeTruthy();
    expect(screen.getByTestId("runtime-mode-opt-smart")).toBeTruthy();
    expect(screen.getByTestId("runtime-mode-opt-full-auto")).toBeTruthy();
    expect(screen.queryByText(/auto-cc/i)).toBeNull();
    expect(screen.queryByText(/auto-dsh/i)).toBeNull();

    // External Codex preserves native names (e.g. workspace-write · never).
    rerender(
      <RuntimeModePicker
        scope="agent"
        runtime="codex"
        runtimeDisplayName="Codex"
        value={null}
        zh
        onChange={onChange}
      />,
    );
    expect(screen.getByText("workspace-write · never")).toBeTruthy();
    expect(screen.getByText("danger-full-access · never")).toBeTruthy();
  });

  it("prompts confirmation only when escalating to elevated (with shared warning) and allows zero-friction downgrade", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <RuntimeModePicker
        scope="agent"
        runtime="dsh"
        runtimeDisplayName="Crewden 内置"
        value="smart"
        collaborationScope="team"
        zh
        onChange={onChange}
      />,
    );

    // Downgrade smart -> ask: zero friction, immediate callback, no dialog.
    fireEvent.click(screen.getByTestId("runtime-mode-opt-ask"));
    expect(onChange).toHaveBeenCalledWith("ask");
    expect(screen.queryByTestId("elevated-mode-confirm-dialog")).toBeNull();

    // Escalate smart -> full-auto on a team-shared agent: opens confirmation dialog with shared warning!
    onChange.mockClear();
    fireEvent.click(screen.getByTestId("runtime-mode-opt-full-auto"));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByTestId("elevated-mode-confirm-dialog")).toBeTruthy();
    expect(screen.getByTestId("elevated-mode-shared-warning")).toBeTruthy();

    // Confirm applies mode.
    fireEvent.click(screen.getByTestId("elevated-mode-confirm"));
    expect(onChange).toHaveBeenCalledWith("full-auto");

    // Downgrade from elevated full-auto -> smart: zero friction!
    onChange.mockClear();
    rerender(
      <RuntimeModePicker
        scope="agent"
        runtime="dsh"
        runtimeDisplayName="Crewden 内置"
        value="full-auto"
        collaborationScope="team"
        zh
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByTestId("runtime-mode-opt-smart"));
    expect(onChange).toHaveBeenCalledWith("smart");
    expect(screen.queryByTestId("elevated-mode-confirm-dialog")).toBeNull();
  });

  it("renders AgentPermissionModeTrigger only for owners and surfaces next_turn toast on live switch", async () => {
    useAuthStore.setState({
      user: { id: "u-owner", owner_id: "o-owner", username: "owner", display_name: "Owner", role: "owner", membership_status: "active" } as any,
    });
    vi.spyOn(agentApi, "listAgentSummaries").mockResolvedValue([
      {
        agent_id: "agent-owned",
        owner_id: "o-owner",
        display_name: "Coder",
        description: "",
        profile_version: 2,
        default_model: "gpt-5.4",
        workspace_root: "/ws",
        workspace_is_default: true,
        main_runtime: "antigravity",
        runtime_mode: "auto",
        effective_runtime_mode: "auto",
        effective_runtime_mode_label: "Auto",
        effective_runtime_mode_risk: "balanced",
        node_status: "online",
      },
    ]);
    vi.spyOn(agentApi, "getAgentDetailState").mockResolvedValue({
      config: {
        agent_id: "agent-owned",
        owner_id: "o-owner",
        display_name: "Coder",
        description: "",
        profile_version: 2,
        default_model: "gpt-5.4",
        workspace_root: "/ws",
        workspace_is_default: true,
        main_runtime: "antigravity",
        runtime_mode: "auto",
        skills: [],
        tool_allowlist: [],
        collaboration_scope: "owner_only",
        model_fallbacks: [],
        reasoning_effort: null,
        work_mode: "global",
      },
      capabilities: {
        node_id: "n1",
        node_name: "My PC",
        node_status: "online",
        skills: [],
        tools: [],
        model_options: [],
        platform_default_model: null,
        main_runtimes: [
          {
            runtime: "antigravity",
            enabled: true,
            available: true,
            detail: "ready",
            resolved_path: "/bin/agy",
            model_probe_status: "ready",
            default_model: "gemini-3-pro",
            models: [],
            checked_at: null,
            default_mode: "auto",
            available_modes: [
              { id: "ask", name: "Ask", risk_tier: "conservative" },
              { id: "auto", name: "Auto", risk_tier: "balanced" },
              { id: "turbo", name: "Turbo", risk_tier: "elevated" },
            ],
          },
        ],
      },
      owningNode: null,
      display: { source: "unavailable", captured_at: null, data: null, error: null },
      ready: true,
      liveCapabilities: true,
      liveModelsReady: true,
      pendingOperation: null,
    });
    const updateSpy = vi.spyOn(agentApi, "updateAgentConfig").mockResolvedValue({
      agent_id: "agent-owned",
      owner_id: "o-owner",
      display_name: "Coder",
      description: "",
      profile_version: 3,
      default_model: "gpt-5.4",
      workspace_root: "/ws",
      workspace_is_default: true,
      main_runtime: "antigravity",
      runtime_mode: "turbo",
      effective_runtime_mode: "turbo",
      effective_runtime_mode_label: "Turbo",
      effective_runtime_mode_risk: "elevated",
      mode_apply_timing: "next_turn",
      skills: [],
      tool_allowlist: [],
      collaboration_scope: "owner_only",
      model_fallbacks: [],
      reasoning_effort: null,
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    // Non-owned agent renders nothing.
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <AgentPermissionModeTrigger agentId="agent-someone-else" variant="pill" />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(agentApi.listAgentSummaries).toHaveBeenCalled());
    expect(screen.queryByTestId("chat-permission-mode-pill")).toBeNull();

    // Owned agent renders pill, opens popover, confirms elevated Turbo, and shows next_turn toast.
    rerender(
      <QueryClientProvider client={qc}>
        <AgentPermissionModeTrigger agentId="agent-owned" variant="pill" />
      </QueryClientProvider>,
    );
    const pill = await screen.findByTestId("chat-permission-mode-pill");
    expect(pill.textContent).toContain("Auto");
    fireEvent.click(pill);

    const turboOpt = await screen.findByTestId("runtime-mode-opt-turbo");
    fireEvent.click(turboOpt);
    fireEvent.click(await screen.findByTestId("elevated-mode-confirm"));

    await waitFor(() => expect(updateSpy).toHaveBeenCalledWith("agent-owned", expect.objectContaining({ runtime_mode: "turbo" })));
    const toast = await screen.findByTestId("chat-permission-mode-toast");
    expect(toast.textContent).toMatch(/当前轮次结束后生效|next turn/i);
  });

  it("formats agent_permission_mode_changed timeline notices and resets runtime_mode on cross-engine switch", () => {
    const zhT = ((key: string) => (key === "common.cancel" ? "取消" : key)) as any;
    const enT = ((key: string) => (key === "common.cancel" ? "Cancel" : key)) as any;

    expect(
      formatSystemNotice(
        zhT,
        {
          kind: "agent_permission_mode_changed",
          runtime: "antigravity",
          runtime_display_name: "Antigravity",
          runtime_mode: "turbo",
          runtime_mode_label: "Turbo",
          mode_apply_timing: "next_turn",
        } as any,
        true,
      ),
    ).toBe("权限模式已切换为「Antigravity · Turbo」（当前轮次结束后生效）");

    expect(
      formatSystemNotice(
        enT,
        {
          kind: "agent_permission_mode_changed",
          runtime: "dsh",
          runtime_display_name: "Crewden",
          runtime_mode: "smart",
          runtime_mode_label: "Smart Guard",
          mode_apply_timing: "immediate",
        } as any,
        true,
      ),
    ).toBe('Permission mode switched to "Crewden · Smart Guard"');

    const patch = patchForMainRuntimeChange(
      { features: {}, tool_allowlist: [], execution_mode: "native", worker_policy: null, approval_mode: null, model_fallbacks: [] },
      "codex",
    );
    expect(patch.runtime_mode).toBeNull();
  });
});
