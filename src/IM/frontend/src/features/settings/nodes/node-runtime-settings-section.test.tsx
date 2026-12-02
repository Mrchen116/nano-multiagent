import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguage } from "../../../i18n";
import { NodeRuntimeSettingsSection } from "./node-runtime-settings-section";
import * as agentApi from "../agents/im-agent-config-api";

const sampleCaps: Awaited<ReturnType<typeof agentApi.getNodeCapabilities>> = {
  node_id: "node-1",
  node_name: "Studio Mac",
  node_status: "online",
  fixed_tools:[], inherited_approval_rules:null,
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
      <NodeRuntimeSettingsSection
        nodeId={props.nodeId ?? "node-1"}
        canManage={props.canManage ?? true}
        offline={props.offline ?? false}
      />
    </QueryClientProvider>,
  );
}

describe("NodeRuntimeSettingsSection", () => {
  beforeEach(() => {
    setLanguage("zh");
  });

  it("loads capabilities, guards zero runtimes, refreshes models, and hot-applies worker_runtimes + tool_approval_model", async () => {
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
    const updateSpy = vi.spyOn(agentApi, "updateNodeRuntimeSettings").mockResolvedValue({
      node_id: "node-1",
      tool_approval_model: null,
      worker_runtimes: sampleCaps.worker_runtimes!.map((item) => ({
        ...item,
        enabled: item.runtime === "dsh" || item.runtime === "codex",
      })),
    });

    renderSection();
    const section = await screen.findByTestId("node-runtime-settings");
    await waitFor(() => expect(getCaps).toHaveBeenCalledWith("node-1"));

    expect(await within(section).findByText(/已发现 2 个模型 · 默认 gpt-5\.4/)).toBeInTheDocument();
    expect(within(section).getByText(/本机尚未检测到该引擎 CLI/)).toBeInTheDocument();

    // Refresh models updates catalog count
    await user.click(within(section).getByRole("button", { name: "刷新模型" }));
    await waitFor(() => expect(refreshSpy).toHaveBeenCalledWith("node-1"));
    expect(await within(section).findByText(/已发现 3 个模型/)).toBeInTheDocument();

    // Unchecking all runtimes triggers alert and disables save
    const dsh = within(section).getByRole("checkbox", { name: /内置默认引擎/ });
    const codex = within(section).getByRole("checkbox", { name: /Codex CLI/ });
    await user.click(dsh);
    expect(within(section).getByRole("alert")).toHaveTextContent(/至少需要保留 1 个/);
    expect(within(section).getByRole("button", { name: "保存设置" })).toBeDisabled();

    // Re-check dsh + check codex + clear approval model back to default ("跟随各助手自身模型（默认）")
    await user.click(dsh);
    await user.click(codex);
    const select = within(section).getByLabelText("工具审批模型");
    expect(select).toHaveValue("deepseek:reasoner");
    await user.selectOptions(select, "");
    expect(select).toHaveValue("");

    await user.click(within(section).getByRole("button", { name: "保存设置" }));
    await waitFor(() =>
      expect(updateSpy).toHaveBeenCalledWith("node-1", {
        worker_runtimes: ["dsh", "codex"],
        tool_approval_model: null,
      }),
    );
    expect(await within(section).findByRole("status")).toHaveTextContent(/已免重启热更新生效/);

    getCaps.mockRestore();
    refreshSpy.mockRestore();
    updateSpy.mockRestore();
  });

  it("shows disabled explanation when node is offline or switching during update", () => {
    const { rerender } = renderSection({ canManage: false, offline: true });
    expect(screen.getByText(/电脑当前离线/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "保存设置" })).toBeNull();

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    rerender(
      <QueryClientProvider client={qc}>
        <NodeRuntimeSettingsSection nodeId="node-1" canManage={false} offline={false} />
      </QueryClientProvider>,
    );
    expect(screen.getByText(/电脑正在升级切换或恢复中/)).toBeInTheDocument();
  });

  it("preserves unsaved runtime selections when a background capabilities refetch fails", async () => {
    const user = userEvent.setup();
    const getCaps = vi.spyOn(agentApi, "getNodeCapabilities").mockResolvedValue(sampleCaps);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <NodeRuntimeSettingsSection nodeId="node-1" canManage={true} offline={false} />
      </QueryClientProvider>,
    );

    const section = await screen.findByTestId("node-runtime-settings");
    const codex = await within(section).findByRole("checkbox", { name: /Codex CLI/ });
    expect(codex).not.toBeChecked();
    await user.click(codex);
    expect(codex).toBeChecked();

    getCaps.mockRejectedValueOnce(new Error("transient timeout"));
    await qc.invalidateQueries({ queryKey: ["settings", "node-capabilities", "node-1"] });

    expect(await within(section).findByRole("status")).toHaveTextContent(/刷新节点能力目录失败/);
    expect(within(section).getByRole("checkbox", { name: /Codex CLI/ })).toBeChecked();
    expect(within(section).getByRole("button", { name: "保存设置" })).toBeEnabled();
    getCaps.mockRestore();
  });
});
