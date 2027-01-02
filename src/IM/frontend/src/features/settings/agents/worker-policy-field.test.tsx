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
  mainRuntime = "dsh",
  disabled = false,
  offlineNotice = false,
  onRefreshWorkers,
}: {
  initial?: AgentWorkerPolicy | null;
  catalog?: WorkerRuntimeCatalogItem[];
  mainRuntime?: WorkerRuntimeCatalogItem["runtime"];
  workMode?: "global" | "single_thread";
  disabled?: boolean;
  offlineNotice?: boolean;
  onRefreshWorkers?: () => Promise<unknown>;
}) {
  const [policy, setPolicy] = useState<AgentWorkerPolicy | null>(initial);
  const error = validateWorkerPolicyDraft(policy, catalog, workMode, true, undefined, null, mainRuntime);
  return (
    <div>
      <WorkerPolicyField
        workMode={workMode}
        mainRuntime={mainRuntime}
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

  it.each(["default", "effort", "allowlist"])("keeps Claude preferred when the first edit changes the Codex %s", async edit => {
    const user = userEvent.setup();
    const catalog = SAMPLE_CATALOG.map(item => ({ ...item, enabled: true }));
    render(<Harness mainRuntime="claude" catalog={catalog} />);
    expect(screen.getByText(/默认引擎：Claude Code/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "自定义引擎与模型" }));
    await user.click(within(screen.getByTestId("worker-row-codex")).getByRole("button", { name: /配置模型/ }));
    if (edit === "default") await user.selectOptions(screen.getByLabelText("该引擎默认模型覆盖"), "o4-mini");
    if (edit === "effort") await user.selectOptions(screen.getByLabelText("默认推理强度"), "high");
    if (edit === "allowlist") await user.click(screen.getByLabelText("收紧为指定白名单"));
    expect(JSON.parse(screen.getByTestId("policy-json").textContent!)).toMatchObject({
      default_runtime: "claude",
      allowed_runtimes: ["codex", "claude", "antigravity"],
      runtime_models: { codex: expect.any(Object) },
    });
    expect(screen.getByText(/默认引擎：Claude Code/)).toBeVisible();
  });

  it("keeps disabled main engines out of inheritance and blocks known empty Super catalogs", async () => {
    const {rerender} = render(<Harness mainRuntime="claude" />);
    expect(screen.getByText(/默认引擎：Codex · 共 2 个引擎/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "自定义引擎与模型" }));
    expect(screen.queryByTestId("worker-row-claude")).toBeNull();
    rerender(<Harness mainRuntime="claude" catalog={SAMPLE_CATALOG.slice(0, 1)} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/Super.*Native/);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(validateWorkerPolicyDraft(null, [], "global", true)).not.toBeNull();
    expect(validateWorkerPolicyDraft(null, undefined, "global", true)).toBeNull();
    expect(validateWorkerPolicyDraft(null, [], "single_thread", true)).toBeNull();
    const explicit = {allowed_runtimes: ["claude" as const], default_runtime: "claude" as const};
    expect(validateWorkerPolicyDraft(explicit, SAMPLE_CATALOG, "global", true, [], null, "claude")).not.toBeNull();
    expect(validateWorkerPolicyDraft(explicit, undefined, "global", true, ["claude"], null, "claude")).not.toBeNull();
  });

  it("requires choosing a replacement or resetting when a switch invalidates the entire subset", async () => {
    render(<Harness mainRuntime="codex" initial={{allowed_runtimes:["dsh"], default_runtime:"dsh"}} />);
    const cleanup = screen.getByRole("button", {name:"移除失效引擎"});
    expect(cleanup).toBeDisabled();
    expect(screen.getByTestId("validation-state")).not.toHaveTextContent("valid");
    await userEvent.click(screen.getByRole("checkbox", {name:"Codex"}));
    await userEvent.click(cleanup);
    expect(JSON.parse(screen.getByTestId("policy-json").textContent!)).toEqual({
      allowed_runtimes: ["codex"], default_runtime: "codex",
    });
  });

  it("renders nothing for single_thread agents", () => {
    render(<Harness workMode="single_thread" />);
    expect(screen.queryByTestId("worker-policy-field")).toBeNull();
    expect(screen.queryByText(/写代码.*跑测试.*Token.*套餐.*默认引擎和模型/)).toBeNull();
  });

  it("explains background delegation once, both before and after customization", async () => {
    render(<WorkerPolicyField compact workMode="global" value={null} nodeCatalog={SAMPLE_CATALOG}
      dshModelOptions={[]} platformDefaultModel={null} onChange={vi.fn()} />);
    const customize = screen.getByRole("button", {name: /后台任务/});
    expect(customize).toHaveAccessibleDescription(/写代码.*跑测试.*Token.*套餐.*默认引擎和模型/);
    await userEvent.click(customize);
    expect(screen.getByText(/写代码.*跑测试.*Token.*套餐.*默认引擎和模型/)).toBeVisible();
  });

  it("collapses by default showing inherited summary, expands Level 1 subset/default controls, and resets to node default", async () => {
    const user = userEvent.setup();
    const onRefresh = vi.fn(async () => {});
    render(<Harness onRefreshWorkers={onRefresh} />);

    expect(screen.queryByText(/默认跟随节点开放/)).toBeNull();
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
    await user.click(within(editor).getByRole("checkbox", { name: "Antigravity" }));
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

  it("supports Level 2 pure-selection model override, whitelist + default coupling, and unavailable state with refresh button instead of manual inputs", async () => {
    const user = userEvent.setup();
    const onRefresh = vi.fn(async () => {});
    render(<Harness onRefreshWorkers={onRefresh} />);

    await user.click(screen.getByRole("button", { name: "自定义引擎与模型" }));

    // Open Codex Level 2 drawer (probed ready)
    const codexRow = screen.getByTestId("worker-row-codex");
    await user.click(within(codexRow).getByRole("button", { name: /配置模型/ }));
    const codexDrawer = screen.getByTestId("worker-model-drawer-codex");
    // Has select, never text input for default model or manual allowlist
    const defaultSelect = within(codexDrawer).getByLabelText("该引擎默认模型覆盖");
    expect(defaultSelect.tagName).toBe("SELECT");
    expect(within(codexDrawer).queryByRole("textbox")).toBeNull();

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
    // No manual model ID textbox exists anywhere in allowlist box
    expect(within(codexDrawer).queryByRole("textbox")).toBeNull();
    expect(within(codexDrawer).queryByLabelText("手动添加允许模型 ID")).toBeNull();

    // Open Antigravity Level 2 drawer (probe unavailable -> explicit reason + refresh button, NO textbox!)
    const agyRow = screen.getByTestId("worker-row-antigravity");
    await user.click(within(agyRow).getByRole("button", { name: /配置模型/ }));
    const agyDrawer = screen.getByTestId("worker-model-drawer-antigravity");
    expect(within(agyDrawer).queryByRole("textbox")).toBeNull();
    expect(within(agyDrawer).queryByRole("combobox")).toBeNull();
    const unavailableBox = within(agyDrawer).getByTestId("worker-model-unavailable-antigravity");
    expect(unavailableBox).toHaveTextContent(/暂无法从该引擎获取模型列表/);
    // Allowlist radio is disabled when no models are discovered and not already restricted
    expect(within(agyDrawer).getByLabelText("收紧为指定白名单")).toBeDisabled();
    // Clicking inline refresh button invokes onRefreshWorkers
    await user.click(within(unavailableBox).getByRole("button", { name: "刷新可用模型" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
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

    await user.click(screen.getByRole("button", { name: "移除失效引擎" }));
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
    expect(screen.getByRole("checkbox", { name: "Crewden 内置引擎" })).toBeDisabled();
  });

  it("surfaces stale saved models for cleanup in both catalog-ready and catalog-empty states without manual inputs, and validates DSH against agent base model", async () => {
    const user = userEvent.setup();
    const onRefresh = vi.fn(async () => {});
    render(
      <Harness
        onRefreshWorkers={onRefresh}
        initial={{
          allowed_runtimes: ["dsh", "codex", "antigravity"],
          default_runtime: "dsh",
          runtime_models: {
            codex: {
              default_model: "gpt-6-legacy-override",
              allowed_models: ["gpt-5.4", "gpt-6-legacy-override"],
            },
            antigravity: {
              default_model: "legacy-agy-model",
            },
          },
        }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "自定义引擎与模型" }));

    // 1) Catalog-ready runtime with stale saved model in allowlist: visible, labeled, and removable via ×
    const codexRow = screen.getByTestId("worker-row-codex");
    await user.click(within(codexRow).getByRole("button", { name: /配置模型/ }));
    const codexDrawer = screen.getByTestId("worker-model-drawer-codex");
    expect(within(codexDrawer).queryByRole("textbox")).toBeNull();
    const select = within(codexDrawer).getByLabelText("该引擎默认模型覆盖") as HTMLSelectElement;
    expect(select.value).toBe("gpt-6-legacy-override");
    expect(within(codexDrawer).getByText(/不在当前列表/)).toBeInTheDocument();
    await user.click(within(codexDrawer).getByRole("button", { name: "移除 gpt-6-legacy-override" }));
    const parsedCodex = JSON.parse(screen.getByTestId("policy-json").textContent ?? "null") as AgentWorkerPolicy;
    expect(parsedCodex.runtime_models?.codex?.allowed_models).toEqual(["gpt-5.4"]);

    // 2) Catalog-empty runtime with stale saved default_model: still shows unavailable reason + refresh + one-click reset, NO textbox
    const agyRow = screen.getByTestId("worker-row-antigravity");
    await user.click(within(agyRow).getByRole("button", { name: /配置模型/ }));
    const agyDrawer = screen.getByTestId("worker-model-drawer-antigravity");
    expect(within(agyDrawer).queryByRole("textbox")).toBeNull();
    expect(within(agyDrawer).getByTestId("worker-model-unavailable-antigravity")).toBeInTheDocument();
    const staleStrip = within(agyDrawer).getByTestId("worker-stale-default-antigravity");
    expect(staleStrip).toHaveTextContent(/legacy-agy-model/);
    await user.click(within(staleStrip).getByRole("button", { name: "恢复跟随引擎默认" }));
    const parsedAgy = JSON.parse(screen.getByTestId("policy-json").textContent ?? "null") as AgentWorkerPolicy;
    expect(parsedAgy.runtime_models?.antigravity).toBeUndefined();

    // 3) DSH allowlist validation honors agent's own default_model when it differs from node platform default (F3)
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

  it("shows a saved default_model outside an allowlist explicitly so switching back to follow-default fires onChange", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initial={{
          allowed_runtimes: ["dsh", "codex"],
          default_runtime: "dsh",
          runtime_models: {
            codex: {
              default_model: "legacy-removed-default-v1",
              allowed_models: ["gpt-5.4"],
            },
          },
        }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "自定义引擎与模型" }));
    const codexRow = screen.getByTestId("worker-row-codex");
    await user.click(within(codexRow).getByRole("button", { name: /配置模型/ }));
    const codexDrawer = screen.getByTestId("worker-model-drawer-codex");

    const select = within(codexDrawer).getByLabelText("该引擎默认模型覆盖") as HTMLSelectElement;
    expect(select.value).toBe("legacy-removed-default-v1");
    expect(select.selectedOptions[0]?.textContent).toContain("已保存：legacy-removed-default-v1");
    expect(screen.getByTestId("validation-state").textContent).toContain("不在允许白名单内");

    await user.selectOptions(select, "");
    const parsed = JSON.parse(screen.getByTestId("policy-json").textContent ?? "null") as AgentWorkerPolicy;
    expect(parsed.runtime_models?.codex).toEqual({ allowed_models: ["gpt-5.4"] });
    expect(screen.getByTestId("validation-state").textContent).toBe("valid");
  });
});
