import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguage } from "../../../i18n";
import { NodeRuntimeSettingsSection } from "./node-runtime-settings-section";
import * as agentApi from "../agents/im-agent-config-api";

const sampleCaps: Awaited<ReturnType<typeof agentApi.getNodeCapabilities>> = {
  node_id: "node-1",
  node_name: "Studio Mac",
  node_status: "online",
  fixed_tools: [],
  inherited_approval_rules: null,
  models: [
    { name: "deepseek:chat", display_name: "DeepSeek Chat", provider: "deepseek" },
    { name: "deepseek:reasoner", display_name: "DeepSeek Reasoner", provider: "deepseek" },
  ],
  platform_default_model: "deepseek:chat",
  tool_approval_model: "deepseek:reasoner",
  skills: [],
  tools: [],
  features: [],
  worker_runtimes: [
    {
      runtime: "dsh",
      enabled: true,
      available: true,
      resolved_path: null,
      detail: "Ready",
      model_probe_status: "ready",
      default_model: "deepseek:chat",
      models: [{ id: "deepseek:chat", is_default: true }],
      checked_at: "2026-12-01T00:00:00Z",
    },
    {
      runtime: "codex",
      enabled: false,
      available: true,
      resolved_path: "/opt/homebrew/bin/codex",
      detail: "Found",
      model_probe_status: "ready",
      default_model: "gpt-5.4",
      models: [{ id: "gpt-5.4", is_default: true }, { id: "o4-mini" }],
      checked_at: "2026-12-01T00:00:00Z",
    },
    {
      runtime: "claude",
      enabled: false,
      available: false,
      resolved_path: null,
      detail: "Not found",
      model_probe_status: "unavailable",
      default_model: null,
      models: [],
      checked_at: "2026-12-01T00:00:00Z",
    },
    {
      runtime: "antigravity",
      enabled: false,
      available: true,
      resolved_path: "/opt/homebrew/bin/agy",
      detail: "Found",
      model_probe_status: "ready",
      default_model: "gemini-3-pro",
      models: [{ id: "gemini-3-pro", is_default: true }],
      checked_at: "2026-12-01T00:00:00Z",
    },
  ],
};

function renderSection(props: { nodeId?: string; canManage?: boolean; offline?: boolean } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <NodeRuntimeSettingsSection
          nodeId={props.nodeId ?? "node-1"}
          canManage={props.canManage ?? true}
          offline={props.offline ?? false}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("NodeRuntimeSettingsSection", () => {
  beforeEach(() => {
    setLanguage("zh");
  });

  it("loads brand engine rows, locks sole enabled switch, refreshes models, and hot-applies switches + guardrail model instantly", async () => {
    const user = userEvent.setup();
    const getCaps = vi.spyOn(agentApi, "getNodeCapabilities").mockResolvedValue(sampleCaps);
    const refreshSpy = vi.spyOn(agentApi, "refreshNodeWorkers").mockResolvedValue({
      node_id: "node-1",
      worker_runtimes: sampleCaps.worker_runtimes!.map((item) =>
        item.runtime === "codex"
          ? { ...item, models: [{ id: "gpt-5.4", is_default: true }, { id: "o4-mini" }, { id: "gpt-5.5" }] }
          : item,
      ),
    });
    let serverApproval: string | null = sampleCaps.tool_approval_model ?? null;
    let serverRuntimes = ["dsh"];
    const updateSpy = vi
      .spyOn(agentApi, "updateNodeRuntimeSettings")
      .mockImplementation(async (_nodeId, payload) => {
        if ("tool_approval_model" in payload) {
          serverApproval = payload.tool_approval_model ?? null;
        }
        if ("worker_runtimes" in payload && Array.isArray(payload.worker_runtimes)) {
          serverRuntimes = payload.worker_runtimes.map(String);
        }
        return {
          node_id: "node-1",
          tool_approval_model: serverApproval,
          worker_runtimes: sampleCaps.worker_runtimes!.map((item) => ({
            ...item,
            enabled: serverRuntimes.includes(item.runtime),
          })),
        };
      });

    renderSection();
    const section = await screen.findByTestId("node-runtime-settings");
    await waitFor(() => expect(getCaps).toHaveBeenCalledWith("node-1"));

    expect(await within(section).findByText(/已发现 2 个模型 · 默认 GPT-5\.4/i)).toBeInTheDocument();
    expect(within(section).getByText(/本机尚未安装/)).toBeInTheDocument();
    expect(within(section).queryByRole("button", { name: "保存设置" })).toBeNull();

    // Sole enabled engine (dsh) is locked so user cannot turn off the last engine
    const dshSwitch = within(section).getByRole("switch", { name: "Crewden 内置引擎" });
    const codexSwitch = within(section).getByRole("switch", { name: "Codex" });
    expect(dshSwitch).toHaveAttribute("aria-checked", "true");
    expect(dshSwitch).toBeDisabled();
    expect(within(section).getByTestId("last-enabled-lock-dsh")).toHaveTextContent("至少保留 1 项");

    // Refresh models updates catalog count
    await user.click(within(section).getByRole("button", { name: "刷新模型" }));
    await waitFor(() => expect(refreshSpy).toHaveBeenCalledWith("node-1"));
    expect(await within(section).findByText(/已发现 3 个模型/)).toBeInTheDocument();

    // Toggling Codex ON immediately hot-saves ONLY worker_runtimes and unlocks Crewden 内置引擎
    await user.click(codexSwitch);
    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith("node-1", {
        worker_runtimes: ["dsh", "codex"],
      }),
    );
    expect(codexSwitch).toHaveAttribute("aria-checked", "true");
    expect(dshSwitch).toBeEnabled();
    expect(await within(section).findByRole("status")).toHaveTextContent(/已生效/);

    // Changing AI safety guardrail dropdown immediately hot-saves ONLY tool_approval_model
    const select = within(section).getByLabelText("安全审核模型");
    expect(select).toHaveValue("deepseek:reasoner");
    await user.selectOptions(select, "");
    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith("node-1", {
        tool_approval_model: null,
      }),
    );
    expect(select).toHaveValue("");

    getCaps.mockRestore();
    refreshSpy.mockRestore();
    updateSpy.mockRestore();
  });

  it("shows disabled explanation when node is offline or switching during update", () => {
    const { rerender } = renderSection({ canManage: false, offline: true });
    expect(screen.getByText(/节点当前离线/)).toBeInTheDocument();

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    rerender(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <NodeRuntimeSettingsSection nodeId="node-1" canManage={false} offline={false} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByText(/节点正在升级切换或恢复中/)).toBeInTheDocument();
  });

  it("rolls back optimistic switch toggle on save failure and preserves state on transient capabilities refetch failure", async () => {
    const user = userEvent.setup();
    const getCaps = vi.spyOn(agentApi, "getNodeCapabilities").mockResolvedValue(sampleCaps);
    const updateSpy = vi
      .spyOn(agentApi, "updateNodeRuntimeSettings")
      .mockRejectedValueOnce(new Error("500 internal error"))
      .mockResolvedValueOnce({
        node_id: "node-1",
        tool_approval_model: "deepseek:reasoner",
        worker_runtimes: sampleCaps.worker_runtimes!.map((item) => ({
          ...item,
          enabled: item.runtime === "dsh" || item.runtime === "codex",
        })),
      });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <NodeRuntimeSettingsSection nodeId="node-1" canManage={true} offline={false} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const section = await screen.findByTestId("node-runtime-settings");
    const codex = await within(section).findByRole("switch", { name: "Codex" });
    expect(codex).toHaveAttribute("aria-checked", "false");

    // 1. Failed instant toggle rolls back to unchecked and surfaces alert
    await user.click(codex);
    expect(await within(section).findByRole("alert")).toHaveTextContent(/同步节点运行设置失败/);
    expect(within(section).getByRole("switch", { name: "Codex" })).toHaveAttribute("aria-checked", "false");

    // 2. Successful toggle persists even if a subsequent background capabilities refetch fails
    await user.click(within(section).getByRole("switch", { name: "Codex" }));
    await waitFor(() =>
      expect(within(section).getByRole("switch", { name: "Codex" })).toHaveAttribute("aria-checked", "true"),
    );

    getCaps.mockRejectedValueOnce(new Error("transient timeout"));
    await qc.invalidateQueries({ queryKey: ["settings", "node-capabilities", "node-1"] });

    expect(await within(section).findByText(/刷新节点能力目录失败/)).toBeInTheDocument();
    expect(within(section).getByRole("switch", { name: "Codex" })).toHaveAttribute("aria-checked", "true");

    getCaps.mockRestore();
    updateSpy.mockRestore();
  });

  it("surfaces guardrail switch failure inside the guardrail card with active model info and retry, without leaking into engines card (A3)", async () => {
    const user = userEvent.setup();
    const getCaps = vi.spyOn(agentApi, "getNodeCapabilities").mockResolvedValue(sampleCaps);
    const updateSpy = vi
      .spyOn(agentApi, "updateNodeRuntimeSettings")
      .mockRejectedValueOnce(new Error("500 internal error"))
      .mockResolvedValueOnce({
        node_id: "node-1",
        tool_approval_model: "deepseek:chat",
        worker_runtimes: sampleCaps.worker_runtimes!,
      });

    renderSection();
    const enginesCard = await screen.findByTestId("node-runtime-engines-card");
    const guardrailCard = await screen.findByTestId("node-guardrail-model-section");
    const select = within(guardrailCard).getByLabelText("安全审核模型");
    expect(select).toHaveValue("deepseek:reasoner");

    await user.selectOptions(select, "deepseek:chat");

    const guardrailAlert = await within(guardrailCard).findByTestId("guardrail-save-error");
    expect(guardrailAlert).toHaveTextContent(/未切换，仍使用 DeepSeek Reasoner/);
    expect(within(enginesCard).queryByTestId("engine-save-error")).toBeNull();
    expect(select).toHaveValue("deepseek:reasoner");

    // Clicking Retry re-submits ONLY tool_approval_model (deepseek:chat) and clears the error on success.
    await user.click(within(guardrailCard).getByTestId("guardrail-retry-btn"));
    await waitFor(() =>
      expect(updateSpy).toHaveBeenLastCalledWith("node-1", {
        tool_approval_model: "deepseek:chat",
      }),
    );
    await waitFor(() => expect(within(guardrailCard).queryByTestId("guardrail-save-error")).toBeNull());
    expect(select).toHaveValue("deepseek:chat");

    getCaps.mockRestore();
    updateSpy.mockRestore();
  });

  it("distinguishes unauthenticated local engines from ready ones and avoids duplicating model counts on enabled pills (B3)", async () => {
    const capsWithUnauthClaude = {
      ...sampleCaps,
      worker_runtimes: sampleCaps.worker_runtimes!.map((item) =>
        item.runtime === "claude"
          ? {
              ...item,
              available: true,
              auth_status: "unauthenticated" as const,
              unready_reason: "not_logged_in" as const,
              model_probe_status: "unavailable" as const,
            }
          : item,
      ),
    };
    const getCaps = vi.spyOn(agentApi, "getNodeCapabilities").mockResolvedValue(capsWithUnauthClaude);

    renderSection();
    const claudeRow = await screen.findByTestId("node-runtime-row-claude");
    expect(within(claudeRow).getByText("未登录")).toBeInTheDocument();
    expect(within(claudeRow).getByText(/本机已安装但尚未登录/)).toBeInTheDocument();
    expect(within(claudeRow).queryByText(/使用该引擎默认模型直连/)).toBeNull();

    const dshRow = screen.getByTestId("node-runtime-row-dsh");
    // Enabled pill shows "已启用" once without duplicating the model count from the meta line.
    expect(within(dshRow).getByText("已启用")).toBeInTheDocument();
    expect(within(dshRow).queryByText(/已启用 · \d+ 个模型/)).toBeNull();
    expect(within(dshRow).getByText(/已发现 2 个模型/)).toBeInTheDocument();

    getCaps.mockRestore();
  });
});
