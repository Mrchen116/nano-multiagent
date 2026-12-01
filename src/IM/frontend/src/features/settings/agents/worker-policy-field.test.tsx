import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentWorkerPolicy, WorkerRuntimeCatalogItem } from "@nano/product-contracts/worker-runtimes";
import { i18n } from "../../../i18n";
import { validateWorkerPolicyDraft, WorkerPolicyField } from "./worker-policy-field";

const SAMPLE_CATALOG: WorkerRuntimeCatalogItem[] = [
  {
    runtime: "dsh",
    enabled: true,
    available: true,
    resolved_path: null,
    detail: "Ready",
    model_probe_status: "ready",
    default_model: "deepseek:deepseek-chat",
    models: [
      { id: "deepseek:deepseek-chat", display_name: "DeepSeek Chat", is_default: true },
      { id: "deepseek:deepseek-reasoner", display_name: "DeepSeek Reasoner" },
    ],
    checked_at: "2026-12-01T00:00:00.000Z",
  },
  {
    runtime: "codex",
    enabled: true,
    available: true,
    resolved_path: "/opt/homebrew/bin/codex",
    detail: "Found",
    model_probe_status: "ready",
    default_model: "gpt-5.4",
    models: [
      { id: "gpt-5.4", display_name: "GPT-5.4", is_default: true, reasoning_efforts: ["low", "medium", "high", "xhigh"], default_reasoning_effort: "low" },
      { id: "o4-mini", reasoning_efforts: ["low", "medium"], default_reasoning_effort: "low" },
    ],
    checked_at: "2026-12-01T00:00:00.000Z",
  },
  {
    runtime: "claude",
    enabled: false,
    available: true,
    resolved_path: "/opt/homebrew/bin/claude",
    detail: "Found",
    model_probe_status: "ready",
    default_model: "claude-sonnet-4-6",
    models: [{ id: "claude-sonnet-4-6", is_default: true }],
    checked_at: "2026-12-01T00:00:00.000Z",
  },
  {
    runtime: "antigravity",
    enabled: true,
    available: true,
    resolved_path: "/opt/homebrew/bin/agy",
    detail: "Found",
    model_probe_status: "unavailable",
    default_model: null,
    models: [],
    checked_at: "2026-12-01T00:00:00.000Z",
  },
];

function Harness({
  initial = null,
  catalog = SAMPLE_CATALOG,
  workMode = "global",
  disabled = false,
  offlineNotice = false,
  onRefreshWorkers,
}: {
  initial?: AgentWorkerPolicy | null;
  catalog?: WorkerRuntimeCatalogItem[];
  workMode?: "global" | "single_thread";
  disabled?: boolean;
  offlineNotice?: boolean;
  onRefreshWorkers?: () => Promise<unknown>;
}) {
  const [policy, setPolicy] = useState<AgentWorkerPolicy | null>(initial);
  const error = validateWorkerPolicyDraft(policy, catalog, workMode, true);
  return (
    <div>
      <WorkerPolicyField
        workMode={workMode}
        value={policy}
        nodeCatalog={catalog}
        dshModelOptions={[
          { name: "deepseek:deepseek-chat", provider: "deepseek", display_name: "DeepSeek Chat" },
          { name: "deepseek:deepseek-reasoner", provider: "deepseek", display_name: "DeepSeek Reasoner" },
        ]}
        platformDefaultModel="deepseek:deepseek-chat"
        disabled={disabled}
        offlineNotice={offlineNotice}
        onChange={setPolicy}
        onRefreshWorkers={onRefreshWorkers}
      />
      <output data-testid="policy-json">{JSON.stringify(policy)}</output>
      <output data-testid="validation-state">{error ?? "valid"}</output>
    </div>
  );
}

describe("WorkerPolicyField progressive disclosure & validation", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
  });

  it("renders nothing for single_thread agents", () => {
    render(<Harness workMode="single_thread" />);
    expect(screen.queryByTestId("worker-policy-field")).toBeNull();
  });

  it("collapses by default showing inherited summary, expands Level 1 subset/default controls, and resets to node default", async () => {
    const user = userEvent.setup();
    const onRefresh = vi.fn(async () => {});
    render(<Harness onRefreshWorkers={onRefresh} />);

    // Collapsed by default
    expect(screen.getByText("跟随节点默认")).toBeInTheDocument();
    expect(screen.queryByTestId("worker-policy-editor")).toBeNull();

    // Expand Level 1
    await user.click(screen.getByRole("button", { name: "自定义引擎与模型" }));
    const editor = screen.getByTestId("worker-policy-editor");
    expect(within(editor).getByTestId("worker-row-dsh")).toBeInTheDocument();
    expect(within(editor).getByTestId("worker-row-codex")).toBeInTheDocument();
    expect(within(editor).getByTestId("worker-row-antigravity")).toBeInTheDocument();
    // Node-disabled claude is NOT shown
    expect(within(editor).queryByTestId("worker-row-claude")).toBeNull();

    // Refresh button triggers callback
    await user.click(within(editor).getByRole("button", { name: "刷新节点引擎与模型" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    // Uncheck antigravity and set codex as default
    await user.click(within(editor).getByRole("checkbox", { name: "Antigravity CLI" }));
    const codexRow = within(editor).getByTestId("worker-row-codex");
    await user.click(within(codexRow).getByRole("button", { name: "设为默认" }));

    expect(JSON.parse(screen.getByTestId("policy-json").textContent ?? "null")).toEqual({
      allowed_runtimes: ["dsh", "codex"],
      default_runtime: "codex",
    });

    // Reset back to node defaults
    await user.click(within(editor).getByRole("button", { name: "恢复跟随节点默认" }));
    expect(screen.getByTestId("policy-json").textContent).toBe("null");
    expect(screen.getByText("跟随节点默认")).toBeInTheDocument();
  });

  it("supports Level 2 model override, whitelist + default coupling, manual model ID, and single input when unprobed", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole("button", { name: "自定义引擎与模型" }));

    // Open Codex Level 2 drawer (probed ready)
    const codexRow = screen.getByTestId("worker-row-codex");
    await user.click(within(codexRow).getByRole("button", { name: /配置模型/ }));
    const codexDrawer = screen.getByTestId("worker-model-drawer-codex");
    // Has select, not text input for default model
    const defaultSelect = within(codexDrawer).getByLabelText("该引擎默认模型覆盖");
    expect(defaultSelect.tagName).toBe("SELECT");

    // Switch to whitelist mode and exclude runtime default gpt-5.4 -> auto-selects o4-mini as default_model
    await user.click(within(codexDrawer).getByLabelText("收紧为指定白名单"));
    await user.click(within(codexDrawer).getByLabelText("o4-mini"));
    await user.click(within(codexDrawer).getByLabelText(/GPT-5\.4/));

    const parsed = JSON.parse(screen.getByTestId("policy-json").textContent ?? "null") as AgentWorkerPolicy;
    expect(parsed.runtime_models?.codex).toEqual({
      default_model: "o4-mini",
      allowed_models: ["o4-mini"],
    });
    expect(screen.getByTestId("validation-state").textContent).toBe("valid");

    // Add manual model ID
    await user.type(within(codexDrawer).getByLabelText("手动添加允许模型 ID"), "gpt-5.5-custom");
    await user.click(within(codexDrawer).getByRole("button", { name: "添加" }));
    const parsedAfterManual = JSON.parse(screen.getByTestId("policy-json").textContent ?? "null") as AgentWorkerPolicy;
    expect(parsedAfterManual.runtime_models?.codex?.allowed_models).toEqual(["o4-mini", "gpt-5.5-custom"]);

    // Open Antigravity Level 2 drawer (probe unavailable -> single text input, NO select!)
    const agyRow = screen.getByTestId("worker-row-antigravity");
    await user.click(within(agyRow).getByRole("button", { name: /配置模型/ }));
    const agyDrawer = screen.getByTestId("worker-model-drawer-antigravity");
    const agyDefaultInput = within(agyDrawer).getByLabelText("该引擎默认模型覆盖");
    expect(agyDefaultInput.tagName).toBe("INPUT");
    expect(within(agyDrawer).queryByRole("combobox")).toBeNull();
  });

  it("auto-expands revoked runtime warning, blocks save, and offers one-click cleanup", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initial={{
          allowed_runtimes: ["dsh", "claude"],
          default_runtime: "claude",
          runtime_models: { claude: { default_model: "claude-sonnet-4-6" } },
        }}
      />,
    );

    // Auto-expanded and blocked because claude is disabled on node
    expect(screen.getByTestId("worker-policy-editor")).toBeInTheDocument();
    expect(screen.getByTestId("validation-state").textContent).not.toBe("valid");

    await user.click(screen.getByRole("button", { name: "移除已停用引擎" }));
    expect(screen.getByTestId("validation-state").textContent).toBe("valid");
    expect(JSON.parse(screen.getByTestId("policy-json").textContent ?? "null")).toEqual({
      allowed_runtimes: ["dsh"],
      default_runtime: "dsh",
    });
  });

  it("shows offline notice and disables controls when node is offline", async () => {
    const user = userEvent.setup();
    render(<Harness disabled offlineNotice onRefreshWorkers={async () => {}} />);
    expect(screen.getByText(/当前节点离线/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "自定义引擎与模型" }));
    expect(screen.getByRole("button", { name: "刷新节点引擎与模型" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "内置默认引擎" })).toBeDisabled();
  });

  it("handles Enter in manual model input without form submit, preserves custom default_model, and validates DSH against agent base model", async () => {
    const user = userEvent.setup();
    const onFormSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    render(
      <form onSubmit={onFormSubmit}>
        <Harness
          initial={{
            allowed_runtimes: ["dsh", "codex"],
            default_runtime: "dsh",
            runtime_models: {
              codex: { default_model: "gpt-6-manual-override" },
            },
          }}
        />
      </form>,
    );

    await user.click(screen.getByRole("button", { name: "自定义引擎与模型" }));
    const codexRow = screen.getByTestId("worker-row-codex");
    await user.click(within(codexRow).getByRole("button", { name: /配置模型/ }));
    const codexDrawer = screen.getByTestId("worker-model-drawer-codex");
    // Out-of-catalog saved default_model remains visible in <select> when not restricted (FE-W4)
    const select = within(codexDrawer).getByLabelText("该引擎默认模型覆盖") as HTMLSelectElement;
    expect(select.value).toBe("gpt-6-manual-override");

    // Switch to allowlist and press Enter in manual model input -> adds model without submitting outer form (FE-W3)
    await user.click(within(codexDrawer).getByLabelText("收紧为指定白名单"));
    const manualInput = within(codexDrawer).getByLabelText("手动添加允许模型 ID");
    await user.type(manualInput, "gpt-6-enter-added{Enter}");
    expect(onFormSubmit).not.toHaveBeenCalled();
    const parsed = JSON.parse(screen.getByTestId("policy-json").textContent ?? "null") as AgentWorkerPolicy;
    expect(parsed.runtime_models?.codex?.allowed_models).toContain("gpt-6-enter-added");

    // DSH allowlist validation honors agent's own default_model when it differs from node platform default (F3)
    const policyWithAgentBaseOnly: AgentWorkerPolicy = {
      allowed_runtimes: ["dsh"],
      default_runtime: "dsh",
      runtime_models: {
        dsh: { allowed_models: ["deepseek:deepseek-reasoner"] },
      },
    };
    expect(validateWorkerPolicyDraft(policyWithAgentBaseOnly, SAMPLE_CATALOG, "global", true, undefined, "deepseek:deepseek-reasoner")).toBeNull();
    expect(validateWorkerPolicyDraft(policyWithAgentBaseOnly, SAMPLE_CATALOG, "global", true, undefined, "deepseek:deepseek-chat")).not.toBeNull();
  });

  it("supports Level 2 default reasoning_effort override and clears incompatible effort on model switch", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole("button", { name: "自定义引擎与模型" }));
    const codexRow = screen.getByTestId("worker-row-codex");
    await user.click(within(codexRow).getByRole("button", { name: /配置模型/ }));
    const codexDrawer = screen.getByTestId("worker-model-drawer-codex");

    const effortSelect = within(codexDrawer).getByLabelText("默认推理强度") as HTMLSelectElement;
    expect(effortSelect.value).toBe("");
    await user.selectOptions(effortSelect, "xhigh");
    expect(JSON.parse(screen.getByTestId("policy-json").textContent ?? "null")).toMatchObject({
      runtime_models: { codex: { reasoning_effort: "xhigh" } },
    });
    expect(within(codexRow).getByText(/推理强度 xhigh/)).toBeInTheDocument();

    // Switching default model to o4-mini (which only supports low/medium) clears incompatible xhigh automatically
    await user.selectOptions(within(codexDrawer).getByLabelText("该引擎默认模型覆盖"), "o4-mini");
    const parsedAfterSwitch = JSON.parse(screen.getByTestId("policy-json").textContent ?? "null") as AgentWorkerPolicy;
    expect(parsedAfterSwitch.runtime_models?.codex).toEqual({ default_model: "o4-mini" });
    expect(screen.getByTestId("validation-state").textContent).toBe("valid");
  });
});
