import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CustomAcpWorkerProbeResult,
  WorkerRuntimeCatalogItem,
} from "@nano/product-contracts/worker-runtimes";
import { setLanguage } from "../../../i18n";
import { CustomAcpWorkerModal } from "./custom-acp-worker-modal";
import { NodeRuntimeSettingsSection } from "./node-runtime-settings-section";
import { WorkerPolicyField } from "../agents/worker-policy-field";
import * as onboardingApi from "../../onboarding/onboarding-api";
import * as agentApi from "../agents/im-agent-config-api";
import * as desktopApi from "../../../desktop/desktop-api";
import * as desktopContext from "../../../desktop/desktop-context";
import { DesktopLocalComputerCard } from "../../../desktop/desktop-local-computer-card";
import { useAuthStore } from "../../auth/auth-store";

const builtinCatalog: WorkerRuntimeCatalogItem[] = [
  {
    runtime: "dsh",
    source: "builtin",
    enabled: true,
    available: true,
    resolved_path: "/usr/local/bin/node",
    detail: "内置受管 DSH 运行时已就绪",
    model_probe_status: "ready",
    default_model: "deepseek:chat",
    models: [{ id: "deepseek:chat", is_default: true }],
    checked_at: null,
  },
  {
    runtime: "codex",
    source: "builtin",
    enabled: false,
    available: false,
    resolved_path: null,
    detail: "未找到 codex",
    model_probe_status: "unavailable",
    default_model: null,
    models: [],
    checked_at: null,
  },
  {
    runtime: "claude",
    source: "builtin",
    enabled: false,
    available: false,
    resolved_path: null,
    detail: "未找到 claude",
    model_probe_status: "unavailable",
    default_model: null,
    models: [],
    checked_at: null,
  },
  {
    runtime: "antigravity",
    source: "builtin",
    enabled: false,
    available: false,
    resolved_path: null,
    detail: "未找到 agy",
    model_probe_status: "unavailable",
    default_model: null,
    models: [],
    checked_at: null,
  },
];

const richProbeResult: CustomAcpWorkerProbeResult = {
  outcome: "ready",
  available: true,
  resolved_path: "/usr/local/bin/opencode",
  detail: "已检测到 · /usr/local/bin/opencode",
  default_model: "opencode-pro",
  models: [{ id: "opencode-pro", display_name: "OpenCode Pro", is_default: true }],
  available_modes: [
    { id: "default", name: "Default", description: "Ask before editing files or running commands." },
    { id: "auto", name: "Auto", description: "Approve routine actions automatically." },
    { id: "plan" },
  ],
  default_mode: "default",
  checked_at: "2026-12-26T00:00:00Z",
};

const sampleCustomItem: WorkerRuntimeCatalogItem = {
  runtime: "acp:opencode",
  display_name: "OpenCode",
  source: "custom_acp",
  enabled: true,
  available: true,
  resolved_path: "/usr/local/bin/opencode",
  detail: "已检测到 · /usr/local/bin/opencode",
  model_probe_status: "ready",
  default_model: "opencode-pro",
  models: [{ id: "opencode-pro", display_name: "OpenCode Pro", is_default: true }],
  checked_at: "2026-12-10T00:00:00Z",
  acp: {
    command: "opencode",
    args: ["acp", "--workspace name with spaces"],
    mode: "auto",
    env_keys: ["OPENCODE_KEY", "KEEP_ME"],
    available_modes: richProbeResult.available_modes,
    default_mode: "default",
  },
};

beforeEach(() => {
  vi.restoreAllMocks();
  setLanguage("zh");
});

describe("Custom ACP worker UI (2-stage Create, Single-page Edit + Rich Dropdown, Web Drawer, Desktop Card)", () => {
  it("runs 2-stage connect -> capability receipt + verbatim mode cards with literal args and tri-state masked env_updates on edit", async () => {
    const user = userEvent.setup();
    const onProbe = vi.fn().mockResolvedValue(richProbeResult);
    const onSubmit = vi.fn().mockResolvedValue(sampleCustomItem);
    const onClose = vi.fn();

    const { rerender } = render(
      <CustomAcpWorkerModal
        open={true}
        editingItem={null}
        existingIds={[]}
        submitting={false}
        errorMessage={null}
        onClose={onClose}
        onProbe={onProbe}
        onSubmit={onSubmit}
      />,
    );

    // Step 1: preset gallery -> choose custom tool -> no free-text mode input exposed
    expect(screen.queryByLabelText(/可选模式/)).not.toBeInTheDocument();
    await user.click(screen.getByTestId("acp-preset-card-custom"));
    await user.type(screen.getByLabelText("显示名称"), "My Local ACP");
    expect(screen.getByTestId("acp-slug-preview")).toHaveTextContent("acp:my-local-acp");
    await user.type(screen.getByLabelText("可执行命令"), "/opt/bin/my-acp");
    await user.type(screen.getByLabelText("启动参数（每行一个参数）"), "acp\n--label=hello world\n");
    await user.click(screen.getByRole("button", { name: "+ 添加环境变量" }));
    await user.type(screen.getByLabelText("环境变量名"), "MY_TOKEN");
    await user.type(screen.getByLabelText("环境变量值"), "secret-123");

    // Step 1 -> Probe -> Step 2
    await user.click(screen.getByTestId("acp-probe-connect-btn"));
    await waitFor(() => expect(onProbe).toHaveBeenCalledTimes(1));
    expect(onProbe).toHaveBeenCalledWith(
      {
        command: "/opt/bin/my-acp",
        args: ["acp", "--label=hello world"],
        mode: null,
        env_updates: [{ key: "MY_TOKEN", value: "secret-123" }],
      },
      expect.any(AbortSignal),
    );

    // Step 2: receipt + verbatim English mode radio cards + compact fallback for plan (no description)
    expect(await screen.findByTestId("acp-probe-receipt")).toHaveTextContent("发现 1 个模型");
    expect(screen.getByTestId("acp-mode-card-auto")).toHaveTextContent("Approve routine actions automatically.");
    expect(screen.getByTestId("acp-mode-card-plan")).toHaveClass("compact");
    await user.click(screen.getByTestId("acp-mode-card-auto"));
    await user.click(screen.getByTestId("acp-modal-submit"));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith("acp:my-local-acp", {
      display_name: "My Local ACP",
      command: "/opt/bin/my-acp",
      args: ["acp", "--label=hello world"],
      mode: "auto",
      env_updates: [{ key: "MY_TOKEN", value: "secret-123" }],
      enable: true,
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Re-open in Edit mode: single-page form (no tabs!), Rich Mode Dropdown + tri-state masked env_updates
    onSubmit.mockClear();
    onClose.mockClear();
    rerender(
      <CustomAcpWorkerModal
        open={true}
        editingItem={sampleCustomItem}
        existingIds={["acp:opencode"]}
        submitting={false}
        errorMessage={null}
        onClose={onClose}
        onProbe={onProbe}
        onSubmit={onSubmit}
      />,
    );

    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(screen.getByTestId("acp-worker-readonly-id")).toHaveTextContent("acp:opencode");
    expect(screen.getByTestId("acp-mode-dropdown-trigger")).toHaveTextContent("Auto");
    await user.click(screen.getByTestId("acp-mode-dropdown-trigger"));
    await user.click(screen.getByTestId("acp-mode-option-plan"));
    expect(screen.getByTestId("acp-mode-dropdown-trigger")).toHaveTextContent("plan");

    const opencodeRow = screen.getByTestId("acp-existing-env-OPENCODE_KEY");
    expect(opencodeRow).toHaveTextContent("已配置（已隐藏）");
    await user.click(within(opencodeRow).getByRole("button", { name: "删除" }));

    const keepRow = screen.getByTestId("acp-existing-env-KEEP_ME");
    await user.type(within(keepRow).getByLabelText("覆盖 KEEP_ME 的值"), "rotated-value");
    expect(screen.getByTestId("acp-edit-dirty-banner")).toBeInTheDocument();

    await user.click(screen.getByTestId("acp-modal-submit"));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith("acp:opencode", {
      display_name: "OpenCode",
      command: "opencode",
      args: ["acp", "--workspace name with spaces"],
      mode: "plan",
      env_updates: [
        { key: "OPENCODE_KEY", value: null },
        { key: "KEEP_ME", value: "rotated-value" },
      ],
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("handles minimal 0-mode engine with CLI flag guard, auth_required/timeout draft save, and invalid-mode edit repair + stay-open", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    // 1. Minimal engine (0 modes) + CLI --flag warning
    const noModesProbe = vi.fn().mockResolvedValue({
      outcome: "no_models",
      available: true,
      resolved_path: "/usr/local/bin/min-acp",
      detail: "ACP v1 握手成功",
      default_model: null,
      models: [],
      available_modes: [],
      default_mode: null,
      checked_at: "2026-12-26T00:00:00Z",
    } satisfies CustomAcpWorkerProbeResult);

    const { unmount } = render(
      <CustomAcpWorkerModal
        open={true}
        editingItem={null}
        existingIds={[]}
        submitting={false}
        errorMessage={null}
        onClose={onClose}
        onProbe={noModesProbe}
        onSubmit={vi.fn()}
      />,
    );
    await user.click(screen.getByTestId("acp-preset-card-custom"));
    await user.type(screen.getByLabelText("显示名称"), "Minimal ACP");
    await user.type(screen.getByLabelText("可执行命令"), "min-acp");
    await user.click(screen.getByTestId("acp-probe-connect-btn"));
    expect(await screen.findByTestId("acp-no-modes-box")).toBeInTheDocument();
    await user.click(screen.getByText(/高级：手动指定模式 ID/));
    await user.type(screen.getByPlaceholderText("留空使用引擎默认"), "--allow-dangerously-skip-permissions");
    expect(screen.getByTestId("acp-mode-flag-warning")).toBeInTheDocument();
    unmount();

    // 2. auth_required failure stays open at Step 1 and exposes secondary draft save (skip_probe: true, enable: false)
    const authFailProbe = vi.fn().mockResolvedValue({
      outcome: "auth_required",
      available: false,
      resolved_path: "/usr/local/bin/auth-acp",
      detail: "引擎尚未完成登录认证",
      default_model: null,
      models: [],
      available_modes: [],
      default_mode: null,
      checked_at: "2026-12-26T00:00:00Z",
    } satisfies CustomAcpWorkerProbeResult);
    const onDraftSubmit = vi.fn().mockResolvedValue({
      ...sampleCustomItem,
      runtime: "acp:auth-acp",
      enabled: false,
      available: false,
    });
    const draftClose = vi.fn();
    const r2 = render(
      <CustomAcpWorkerModal
        open={true}
        editingItem={null}
        existingIds={[]}
        submitting={false}
        errorMessage={null}
        onClose={draftClose}
        onProbe={authFailProbe}
        onSubmit={onDraftSubmit}
      />,
    );
    await user.click(screen.getByTestId("acp-preset-card-custom"));
    await user.type(screen.getByLabelText("显示名称"), "Auth ACP");
    await user.type(screen.getByLabelText("可执行命令"), "auth-acp");
    await user.click(screen.getByTestId("acp-probe-connect-btn"));
    expect(await screen.findByTestId("acp-probe-failure-banner")).toHaveTextContent("引擎尚未完成登录认证");
    await user.click(screen.getByTestId("acp-save-draft-btn"));
    await waitFor(() => expect(onDraftSubmit).toHaveBeenCalledTimes(1));
    expect(onDraftSubmit).toHaveBeenCalledWith("acp:auth-acp", {
      display_name: "Auth ACP",
      command: "auth-acp",
      args: [],
      mode: null,
      enable: false,
      skip_probe: true,
      draft_probe_outcome: "auth_required",
      draft_probe_detail: "引擎尚未完成登录认证",
    });
    expect(draftClose).toHaveBeenCalledTimes(1);
    r2.unmount();

    // 3. Edit invalid saved mode + save-failure stay-open contract (does NOT close or reset inputs)
    const invalidItem: WorkerRuntimeCatalogItem = {
      ...sampleCustomItem,
      available: false,
      detail: '配置的模式 "--allow-dangerously-skip-permissions" 不受支持',
      acp: {
        ...sampleCustomItem.acp!,
        mode: "--allow-dangerously-skip-permissions",
      },
    };
    const failingSave = vi.fn().mockResolvedValue(invalidItem);
    const stayClose = vi.fn();
    render(
      <CustomAcpWorkerModal
        open={true}
        editingItem={invalidItem}
        existingIds={["acp:opencode"]}
        submitting={false}
        errorMessage={null}
        onClose={stayClose}
        onProbe={vi.fn().mockResolvedValue(richProbeResult)}
        onSubmit={failingSave}
      />,
    );
    expect(screen.getByTestId("acp-mode-dropdown-trigger")).toHaveClass("invalid");
    expect(screen.getByTestId("acp-mode-dropdown-trigger")).toHaveTextContent("不受支持");
    await user.click(screen.getByTestId("acp-modal-submit"));
    await waitFor(() => expect(failingSave).toHaveBeenCalledTimes(1));
    expect(stayClose).not.toHaveBeenCalled();
    expect(screen.getByTestId("acp-modal-error-banner")).toHaveTextContent("不受支持");
  });

  it("creates, shows valid mode pill (omitting duplicate red pill on invalid), and deletes custom ACP runtimes inside Web NodeRuntimeSettingsSection", async () => {
    const user = userEvent.setup();
    const invalidCustomItem: WorkerRuntimeCatalogItem = {
      ...sampleCustomItem,
      runtime: "acp:broken",
      display_name: "Broken ACP",
      available: false,
      detail: '配置的模式 "--bad-flag" 不受支持',
      acp: {
        ...sampleCustomItem.acp!,
        mode: "--bad-flag",
      },
    };
    vi.spyOn(agentApi, "getNodeCapabilities").mockResolvedValue({
      node_id: "node-1",
      node_name: "Studio Mac",
      node_status: "online",
      fixed_tools: [],
      inherited_approval_rules: null,
      models: [{ name: "deepseek:chat", display_name: "DeepSeek Chat", provider: "deepseek" }],
      platform_default_model: "deepseek:chat",
      tool_approval_model: null,
      skills: [],
      tools: [],
      features: [],
      worker_runtimes: [...builtinCatalog, invalidCustomItem],
    });
    const probeSpy = vi.spyOn(agentApi, "probeNodeAcpWorker").mockResolvedValue({
      node_id: "node-1",
      probe: richProbeResult,
    });
    const upsertSpy = vi.spyOn(agentApi, "upsertNodeAcpWorker").mockResolvedValue({
      node_id: "node-1",
      worker_runtimes: [...builtinCatalog, invalidCustomItem, sampleCustomItem],
      catalog_item: sampleCustomItem,
    });
    const deleteSpy = vi.spyOn(agentApi, "deleteNodeAcpWorker").mockResolvedValue({
      node_id: "node-1",
      worker_runtimes: [...builtinCatalog, invalidCustomItem],
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter><NodeRuntimeSettingsSection nodeId="node-1" canManage={true} offline={false} /></MemoryRouter>
      </QueryClientProvider>,
    );

    // Invalid custom ACP row shows red error detail, NOT a duplicate mode pill
    expect(await screen.findByTestId("node-runtime-row-acp:broken")).toHaveTextContent("--bad-flag");
    expect(screen.queryByTestId("acp-mode-pill-acp:broken")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("add-custom-acp-btn"));
    await user.click(screen.getByTestId("acp-preset-card-opencode"));
    await user.click(screen.getByTestId("acp-probe-connect-btn"));
    await waitFor(() => expect(probeSpy).toHaveBeenCalledTimes(1));
    await user.click(await screen.findByTestId("acp-mode-card-auto"));
    await user.click(screen.getByTestId("acp-modal-submit"));

    await waitFor(() =>
      expect(upsertSpy).toHaveBeenCalledWith(
        "node-1",
        "acp:opencode",
        expect.objectContaining({ command: "opencode", mode: "auto" }),
      ),
    );
    expect(upsertSpy.mock.calls[0][2]).not.toHaveProperty("env_updates");
    expect(await screen.findByTestId("node-runtime-row-acp:opencode")).toHaveTextContent("OpenCode");
    expect(screen.getByTestId("acp-mode-pill-acp:opencode")).toHaveTextContent("模式: Auto (auto)");

    const state = {agents:[{agent_id:"planner",node_id:"node-1",display_name:"小荷"}]};
    vi.spyOn(onboardingApi,"getOnboarding").mockResolvedValue(state as onboardingApi.OnboardingState);
    const current = vi.spyOn(agentApi,"getAgentConfig").mockResolvedValue({
      agent_id:"planner",node_id:"node-1",execution_mode:"super",worker_policy:{allowed_runtimes:["acp:opencode"]},
    } as unknown as agentApi.AgentConfig);
    await user.click(screen.getByTestId("delete-acp-acp:opencode"));
    expect(await screen.findByRole("link",{name:/小荷.*后台/})).toHaveAttribute("href","/settings/agents/planner?view=config");
    expect(current).toHaveBeenCalledWith("planner","live");
    expect(deleteSpy).not.toHaveBeenCalled();
    current.mockResolvedValue({agent_id:"planner",node_id:"node-1",execution_mode:"native",
      worker_policy:{allowed_runtimes:["acp:opencode"]}} as unknown as agentApi.AgentConfig);
    await user.click(screen.getByRole("button",{name:"重新检查使用情况"}));
    await waitFor(()=>expect(screen.getByTestId("confirm-delete-acp-acp:opencode")).toBeEnabled());
    await user.click(screen.getByTestId("confirm-delete-acp-acp:opencode"));
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith("node-1", "acp:opencode"));
    await waitFor(() => expect(screen.queryByTestId("node-runtime-row-acp:opencode")).not.toBeInTheDocument());
  });

  it("preserves unsaved Desktop proxy/env drafts when adding a custom ACP worker via 2-stage probe + partial local sync", async () => {
    const user = userEvent.setup();
    vi.spyOn(desktopContext, "isDesktopClient").mockReturnValue(true);
    vi.spyOn(desktopContext, "getDesktopBootContext").mockReturnValue({
      imOrigin: "http://127.0.0.1:8011",
      contextEpoch: 1,
      platform: "darwin-arm64",
    });
    useAuthStore.setState({ user: { id: "owner-1", username: "owner", display_name: "Owner", role: "admin" } as never });

    vi.spyOn(desktopApi, "inspectDesktopLocalNode").mockResolvedValue({
      ownership: "managed_online",
      node_name: "My Mac",
      node_id: "node-1",
      owner_id: "owner-1",
      desktop_managed: true,
      running: true,
      ready: true,
      connected: true,
      active_tasks: 0,
      version: "source",
      autostart: true,
      worker_runtime: "dsh",
      worker_runtimes: ["dsh"],
      workers: builtinCatalog.map(({ enabled: _e, ...rest }) => rest),
      proxy: { enabled: false, url: "", no_proxy: "localhost,127.0.0.1,::1" },
      tool_approval_model: null,
      registered_models: [],
      environment: [],
      agents: [],
      logs: [],
    });
    vi.spyOn(desktopApi, "probeDesktopAcpWorker").mockResolvedValue({
      probe: richProbeResult,
      delegated_to_daemon: true,
    });
    const upsertDesktopSpy = vi.spyOn(desktopApi, "upsertDesktopAcpWorker").mockResolvedValue({
      worker_runtimes: [...builtinCatalog, sampleCustomItem],
      workers: [...builtinCatalog, sampleCustomItem].map(({ enabled: _e, ...rest }) => rest),
      catalog_item: sampleCustomItem,
      delegated_to_daemon: true,
    });

    vi.spyOn(desktopApi, "getDesktopNetworkProxy").mockResolvedValue({
      revision: 1,
      mode: "system",
      manual: { url: "", no_proxy: "localhost,127.0.0.1,::1", has_password: false },
      system_observed: {
        enabled: false,
        http_url: null,
        https_url: null,
        socks_url: null,
        bypass_list: "",
        pac_detected: false,
        active_origin: null,
        has_saved_password: false,
      },
      effective: { route: "direct", display_url: null, protocol: null },
      auth_required: null,
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <DesktopLocalComputerCard
            nodes={[]}
            onSaveAlias={async () => {}}
            aliasSaving={false}
            aliasError={false}
            onResetAliasError={() => {}}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    const advancedBtn = await screen.findByRole("button", { name: /高级与诊断/ });
    await user.click(advancedBtn);

    expect(await screen.findByTestId("local-node-proxy-summary")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /\+ 添加变量/ }));
    const envNameInputs = screen.getAllByLabelText("环境变量名") as HTMLInputElement[];
    const envValInputs = screen.getAllByLabelText("环境变量值") as HTMLInputElement[];
    await user.type(envNameInputs[envNameInputs.length - 1]!, "CUSTOM_FLAG");
    await user.type(envValInputs[envValInputs.length - 1]!, "keep_me");

    await user.click(screen.getByTestId("desktop-add-custom-acp-btn"));
    await user.click(screen.getByTestId("acp-preset-card-opencode"));
    await user.click(screen.getByTestId("acp-probe-connect-btn"));
    await user.click(await screen.findByTestId("acp-mode-card-auto"));
    await user.click(screen.getByTestId("acp-modal-submit"));

    await waitFor(() => expect(upsertDesktopSpy).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId("desktop-worker-row-acp:opencode")).toBeInTheDocument();
    expect(screen.getByTestId("desktop-acp-mode-pill-acp:opencode")).toHaveTextContent("模式: Auto (auto)");
    // Unsaved env draft MUST NOT be reset!
    expect((screen.getAllByLabelText("环境变量名").at(-1) as HTMLInputElement).value).toBe("CUSTOM_FLAG");
    expect((screen.getAllByLabelText("环境变量值").at(-1) as HTMLInputElement).value).toBe("keep_me");
  });

  it("displays node-enabled custom acp:<slug> engines in WorkerPolicyField and allows setting default", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <WorkerPolicyField
        workMode="global"
        value={null}
        nodeCatalog={[...builtinCatalog, sampleCustomItem]}
        dshModelOptions={[{ name: "deepseek:chat", display_name: "DeepSeek Chat", provider: "deepseek" }]}
        platformDefaultModel="deepseek:chat"
        onChange={onChange}
      />,
    );

    expect(screen.getByTestId("worker-policy-field")).toHaveTextContent("OpenCode");
    await user.click(screen.getByRole("button", { name: "自定义引擎与模型" }));
    const row = screen.getByTestId("worker-row-acp:opencode");
    expect(row).toHaveTextContent("OpenCode");
    expect(row.querySelector('[data-brand-key="opencode"]')).not.toBeNull();

    await user.click(within(row).getByRole("button", { name: "设为默认" }));
    expect(onChange).toHaveBeenCalledWith({
      allowed_runtimes: ["dsh", "acp:opencode"],
      default_runtime: "acp:opencode",
    });
  });

  it("clears sticky 422 errorMessage on field edit/reprobe, closes cleanly on display-name-only edit of an offline engine, and offers Step 2 draft fallback on 422", async () => {
    const user = userEvent.setup();

    // 1. Edit mode: 422 save rejection keeps modal open & inputs intact, editing any field clears sticky parent error
    const onClearError = vi.fn();
    const onCloseEdit = vi.fn();
    const rejectSave = vi.fn().mockRejectedValue(new Error("ACP v1 握手失败"));
    const editRender = render(
      <CustomAcpWorkerModal
        open={true}
        editingItem={sampleCustomItem}
        existingIds={["acp:opencode"]}
        submitting={false}
        errorMessage="ACP v1 握手失败：命令不可用"
        onClearError={onClearError}
        onClose={onCloseEdit}
        onProbe={vi.fn().mockResolvedValue(richProbeResult)}
        onSubmit={rejectSave}
      />,
    );
    expect(screen.getByTestId("acp-modal-error-banner")).toHaveTextContent("ACP v1 握手失败：命令不可用");
    await user.type(screen.getByLabelText("可执行命令"), "-fixed");
    expect(onClearError).toHaveBeenCalled();
    expect((screen.getByLabelText("可执行命令") as HTMLInputElement).value).toBe("opencode-fixed");
    expect(onCloseEdit).not.toHaveBeenCalled();
    editRender.unmount();

    // 2. Display-name-only edit on an offline/draft (available: false) engine closes modal cleanly on success
    const offlineItem: WorkerRuntimeCatalogItem = {
      ...sampleCustomItem,
      available: false,
      enabled: false,
      detail: "尚未完成连接探测",
    };
    const onCloseRename = vi.fn();
    const renameSubmit = vi.fn().mockResolvedValue({ ...offlineItem, display_name: "OpenCode 重命名" });
    const renameRender = render(
      <CustomAcpWorkerModal
        open={true}
        editingItem={offlineItem}
        existingIds={["acp:opencode"]}
        submitting={false}
        errorMessage={null}
        onClose={onCloseRename}
        onSubmit={renameSubmit}
      />,
    );
    const nameInput = screen.getByLabelText("显示名称");
    await user.clear(nameInput);
    await user.type(nameInput, "OpenCode 重命名");
    await user.click(screen.getByTestId("acp-modal-submit"));
    await waitFor(() => expect(renameSubmit).toHaveBeenCalledTimes(1));
    expect(onCloseRename).toHaveBeenCalledTimes(1);
    renameRender.unmount();

    // 3. Create Step 2: 422 save failure exposes explicit "暂不验证，先保存配置" draft fallback + back clears error
    const step2Clear = vi.fn();
    const step2Close = vi.fn();
    const step2Submit = vi.fn().mockResolvedValue({ ...sampleCustomItem, enabled: false, available: false });
    const step2Render = render(
      <CustomAcpWorkerModal
        open={true}
        editingItem={null}
        existingIds={[]}
        submitting={false}
        errorMessage={null}
        onClearError={step2Clear}
        onClose={step2Close}
        onProbe={vi.fn().mockResolvedValue(richProbeResult)}
        onSubmit={step2Submit}
      />,
    );
    await user.click(screen.getByTestId("acp-preset-card-custom"));
    await user.type(screen.getByLabelText("显示名称"), "Step2 ACP");
    await user.type(screen.getByLabelText("可执行命令"), "step2-acp");
    await user.click(screen.getByTestId("acp-probe-connect-btn"));
    expect(await screen.findByTestId("acp-mode-card-auto")).toBeInTheDocument();

    // Simulate parent passing 422 errorMessage after save failed on Step 2
    step2Render.rerender(
      <CustomAcpWorkerModal
        open={true}
        editingItem={null}
        existingIds={[]}
        submitting={false}
        errorMessage="保存时实时探测超时"
        onClearError={step2Clear}
        onClose={step2Close}
        onProbe={vi.fn().mockResolvedValue(richProbeResult)}
        onSubmit={step2Submit}
      />,
    );
    expect(screen.getByTestId("acp-modal-error-banner")).toHaveTextContent("保存时实时探测超时");
    const draftBtn = screen.getByTestId("acp-save-draft-btn");
    await user.click(draftBtn);
    await waitFor(() =>
      expect(step2Submit).toHaveBeenCalledWith(
        "acp:step2-acp",
        expect.objectContaining({
          enable: false,
          skip_probe: true,
          draft_probe_outcome: "handshake_failed",
          draft_probe_detail: "保存时实时探测超时",
        }),
      ),
    );
    expect(step2Close).toHaveBeenCalledTimes(1);
  });
});
