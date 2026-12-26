import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkerRuntimeCatalogItem } from "@nano/product-contracts/worker-runtimes";
import { setLanguage } from "../../../i18n";
import { CustomAcpWorkerModal } from "./custom-acp-worker-modal";
import { NodeRuntimeSettingsSection } from "./node-runtime-settings-section";
import { WorkerPolicyField } from "../agents/worker-policy-field";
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
    mode: "code",
    env_keys: ["OPENCODE_KEY", "KEEP_ME"],
  },
};

beforeEach(() => {
  vi.restoreAllMocks();
  setLanguage("zh");
});

describe("Custom ACP worker UI (Modal, Web Node Drawer, Desktop Card, Agent Policy)", () => {
  it("submits literal multi-line args without splitting spaces and tri-state masked env_updates on edit", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      <CustomAcpWorkerModal
        open={true}
        editingItem={null}
        existingIds={[]}
        submitting={false}
        errorMessage={null}
        onClose={() => {}}
        onSubmit={onSubmit}
      />,
    );

    await user.type(screen.getByLabelText("显示名称"), "My Local ACP");
    expect((screen.getByLabelText("引擎标识") as HTMLInputElement).value).toBe("my-local-acp");
    await user.type(screen.getByLabelText("可执行命令"), "/opt/bin/my-acp");
    await user.type(screen.getByLabelText("启动参数（每行一个参数）"), "acp\n--label=hello world\n");
    await user.click(screen.getByRole("button", { name: "+ 添加环境变量" }));
    await user.type(screen.getByLabelText("环境变量名"), "MY_TOKEN");
    await user.type(screen.getByLabelText("环境变量值"), "secret-123");
    await user.click(screen.getByTestId("acp-modal-submit"));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith("acp:my-local-acp", {
      display_name: "My Local ACP",
      command: "/opt/bin/my-acp",
      args: ["acp", "--label=hello world"],
      mode: null,
      env_updates: [{ key: "MY_TOKEN", value: "secret-123" }],
      enable: true,
    });

    // Re-open in Edit mode: existing env keys are masked; untouched key omitted, overwritten key sent, deleted key sent as null.
    onSubmit.mockClear();
    rerender(
      <CustomAcpWorkerModal
        open={true}
        editingItem={sampleCustomItem}
        existingIds={["acp:opencode"]}
        submitting={false}
        errorMessage={null}
        onClose={() => {}}
        onSubmit={onSubmit}
      />,
    );

    expect(screen.getByTestId("acp-worker-readonly-id")).toHaveTextContent("acp:opencode");
    const opencodeRow = screen.getByTestId("acp-existing-env-OPENCODE_KEY");
    expect(opencodeRow).toHaveTextContent("已配置（已隐藏）");
    await user.click(within(opencodeRow).getByRole("button", { name: "删除" }));

    const keepRow = screen.getByTestId("acp-existing-env-KEEP_ME");
    await user.type(within(keepRow).getByLabelText("覆盖 KEEP_ME 的值"), "rotated-value");
    await user.click(screen.getByTestId("acp-modal-submit"));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith("acp:opencode", {
      display_name: "OpenCode",
      command: "opencode",
      args: ["acp", "--workspace name with spaces"],
      mode: "code",
      env_updates: [
        { key: "OPENCODE_KEY", value: null },
        { key: "KEEP_ME", value: "rotated-value" },
      ],
    });
  });

  it("creates and deletes custom ACP runtimes inside Web NodeRuntimeSettingsSection without restart", async () => {
    const user = userEvent.setup();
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
      worker_runtimes: builtinCatalog,
    });
    const upsertSpy = vi.spyOn(agentApi, "upsertNodeAcpWorker").mockResolvedValue({
      node_id: "node-1",
      worker_runtimes: [...builtinCatalog, sampleCustomItem],
      catalog_item: sampleCustomItem,
    });
    const deleteSpy = vi.spyOn(agentApi, "deleteNodeAcpWorker").mockResolvedValue({
      node_id: "node-1",
      worker_runtimes: builtinCatalog,
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <NodeRuntimeSettingsSection nodeId="node-1" canManage={true} offline={false} />
      </QueryClientProvider>,
    );

    await screen.findByTestId("add-custom-acp-btn");
    await user.click(screen.getByTestId("add-custom-acp-btn"));
    await user.type(screen.getByLabelText("显示名称"), "OpenCode");
    await user.type(screen.getByLabelText("可执行命令"), "opencode");
    await user.type(screen.getByLabelText("启动参数（每行一个参数）"), "acp");
    await user.click(screen.getByTestId("acp-modal-submit"));

    await waitFor(() => expect(upsertSpy).toHaveBeenCalledWith("node-1", "acp:opencode", expect.objectContaining({ command: "opencode" })));
    expect(await screen.findByTestId("node-runtime-row-acp:opencode")).toHaveTextContent("OpenCode");

    await user.click(screen.getByTestId("delete-acp-acp:opencode"));
    await user.click(screen.getByTestId("confirm-delete-acp-acp:opencode"));
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith("node-1", "acp:opencode"));
    await waitFor(() => expect(screen.queryByTestId("node-runtime-row-acp:opencode")).not.toBeInTheDocument());
  });

  it("preserves unsaved Desktop proxy/env drafts when adding a custom ACP worker via partial local sync", async () => {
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

    const summary = await screen.findByText(/高级运行设置/);
    await user.click(summary);

    // Dirty an unsaved node environment variable draft before opening the custom ACP modal
    // (network proxy now opens via a single unified modal from local-node-proxy-summary without dual-save conflicts)
    expect(await screen.findByTestId("local-node-proxy-summary")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /\+ 添加变量/ }));
    const envNameInputs = screen.getAllByLabelText("环境变量名") as HTMLInputElement[];
    const envValInputs = screen.getAllByLabelText("环境变量值") as HTMLInputElement[];
    await user.type(envNameInputs[envNameInputs.length - 1]!, "CUSTOM_FLAG");
    await user.type(envValInputs[envValInputs.length - 1]!, "keep_me");

    // Add custom ACP worker via modal
    await user.click(screen.getByTestId("desktop-add-custom-acp-btn"));
    await user.type(screen.getByLabelText("显示名称"), "OpenCode");
    await user.type(screen.getByLabelText("可执行命令"), "opencode");
    await user.click(screen.getByTestId("acp-modal-submit"));

    await waitFor(() => expect(upsertDesktopSpy).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId("desktop-worker-row-acp:opencode")).toBeInTheDocument();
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
    expect(row).toHaveTextContent("acp:opencode");

    await user.click(within(row).getByRole("button", { name: "设为默认" }));
    expect(onChange).toHaveBeenCalledWith({
      allowed_runtimes: ["dsh", "acp:opencode"],
      default_runtime: "acp:opencode",
    });
  });
});
