import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import * as onboardingApi from "../../onboarding/onboarding-api";
import * as agentApi from "../agents/im-agent-config-api";
import { CustomAcpWorkerModal } from "../nodes/custom-acp-worker-modal";
import { NodeRuntimeSettingsSection } from "../nodes/node-runtime-settings-section";
import { ModelsPage } from "./models-page";

const READY_CODEX: agentApi.WorkerRuntimeCatalogItem = {
  runtime: "codex",
  enabled: true,
  available: true,
  auth_status: "authenticated",
  ready_for_main: true,
  resolved_path: "/usr/local/bin/codex",
  detail: "logged in",
  model_probe_status: "ready",
  default_model: "gpt-5.4",
  models: [{ id: "gpt-5.4", display_name: "GPT-5.4", is_default: true }],
  checked_at: "2026-12-26T00:00:00Z",
};

describe("feat-1168 guardrail models & nodes UX", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    useAuthStore.setState({
      user: {
        id: "u1",
        owner_id: "o1",
        username: "alice",
        display_name: "Alice",
        membership_status: "active",
        team_role: "member",
      } as any,
      accessToken: "tok",
      revision: 1,
    });
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("shows zero-API guidance card instead of an empty dropdown in NodeRuntimeSettingsSection", async () => {
    vi.spyOn(agentApi, "getNodeCapabilities").mockResolvedValue({
      node_id: "node-1",
      node_name: "Studio Mac",
      node_status: "online",
      fixed_tools: [],
      inherited_approval_rules: null,
      models: [],
      platform_default_model: null,
      tool_approval_model: null,
      guardrail: { enabled: false, source: "none", model: null, model_display_name: null },
      skills: [],
      tools: [],
      features: [],
      worker_runtimes: [READY_CODEX],
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <NodeRuntimeSettingsSection nodeId="node-1" canManage offline={false} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const link = await screen.findByTestId("node-guardrail-add-api-link");
    expect(screen.getByTestId("node-guardrail-zero-api-guide")).toHaveTextContent("未配模型 API");
    expect(screen.queryByLabelText("安全审核模型")).toBeNull();
    expect(link).toHaveAttribute(
      "href",
      "/settings/models?node=node-1&returnTo=%2Fsettings%2Fnodes%2Fnode-1&purpose=guardrail",
    );
  });

  it("displays human-readable default model label instead of raw nano-<uuid>/ prefix in NodeRuntimeSettingsSection", async () => {
    const rawName = "nano-e0d3ee43-9b16-4600-baa4-41b7e096da9b/deepseek:deepseek-v4-flash";
    vi.spyOn(agentApi, "getNodeCapabilities").mockResolvedValue({
      node_id: "node-2",
      node_name: "Alice MacBook",
      node_status: "online",
      fixed_tools: [],
      inherited_approval_rules: null,
      models: [{ name: rawName, display_name: "deepseek:deepseek-v4-flash", provider: "nano-e0d3ee43-9b16-4600-baa4-41b7e096da9b" }],
      platform_default_model: rawName,
      tool_approval_model: null,
      guardrail: { enabled: true, source: "default_model", model: rawName, model_display_name: "deepseek:deepseek-v4-flash" },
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
          default_model: rawName,
          models: [{ id: rawName, is_default: true }],
          checked_at: "2026-12-26T00:00:00Z",
        },
        READY_CODEX,
      ],
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <NodeRuntimeSettingsSection nodeId="node-2" canManage offline={false} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const select = await screen.findByLabelText("安全审核模型");
    expect(select).toHaveTextContent("自动跟随默认（deepseek-v4-flash）");
    expect(select).not.toHaveTextContent("nano-e0d3ee43");
  });

  it("supports ?node/?purpose=guardrail/?returnTo, rejects unsafe returnTo, renders guardrail badges, and warns on removing last API", async () => {
    vi.spyOn(onboardingApi, "getOnboarding").mockResolvedValue({
      nodes: [
        { node_id: "n1", node_name: "MacBook", alias: null, status: "online" },
        { node_id: "n2", node_name: "Studio", alias: null, status: "online" },
      ],
      agents: [],
      install: { available: false, origin: "http://im.test", command: "" } as any,
    });
    vi.spyOn(onboardingApi, "setupNode").mockResolvedValue({
      revision: "r1",
      services: [
        {
          provider: "deepseek",
          display_name: "DeepSeek",
          native: true,
          source: "deepseek",
          protocol: "openai-completions",
          base_url: "https://api.deepseek.com/v1",
          credential_stored: true,
          models: [{ id: "deepseek-chat", display_name: "DeepSeek Chat" }],
        },
      ],
      models: [{ model: "deepseek:deepseek-chat", display_name: "DeepSeek Chat", provider: "deepseek" }],
      catalog: [],
      default_model: "deepseek:deepseek-chat",
      workspace_base: "/tmp",
      guardrail: {
        enabled: true,
        source: "default_model",
        model: "deepseek:deepseek-chat",
        model_display_name: "DeepSeek Chat",
      },
    } as any);

    const qc1 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc1}>
        <MemoryRouter initialEntries={["/settings/models?node=n2&purpose=guardrail&returnTo=%2Fsettings%2Fagents%2Fpa-1"]}>
          <ModelsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByTestId("models-guardrail-purpose-banner")).toBeVisible();
    expect(screen.getByTestId("models-return-to-origin-btn")).toBeVisible();
    expect(await screen.findByTestId("models-guardrail-node-link")).toHaveAttribute("href", "/settings/nodes?node=n2");
    expect(await screen.findByTestId("model-service-guardrail-badge")).toHaveTextContent("✓ 安全审核");
    expect(screen.getByTestId("model-item-guardrail-badge")).toHaveTextContent("✓ 安全审核");

    await userEvent.click(screen.getByRole("button", { name: "移除 DeepSeek" }));
    expect(await screen.findByTestId("model-remove-last-guardrail-warning")).toHaveTextContent("AI 安全把关");

    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc2}>
        <MemoryRouter initialEntries={["/settings/models?node=n1&purpose=guardrail&returnTo=%2F%2Fevil.example"]}>
          <ModelsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findAllByTestId("models-guardrail-purpose-banner");
    expect(screen.getAllByTestId("models-return-to-origin-btn")).toHaveLength(1);
  });

  it("shows mode auto-approval hint and private env boundary note in CustomAcpWorkerModal for create and edit", async () => {
    const user = userEvent.setup();
    const onProbe = vi.fn().mockResolvedValue({
      available: true,
      outcome: "ready",
      available_modes: [{ id: "auto", name: "Auto" }],
      default_mode: "auto",
      models: ["model-a"],
      default_model: "model-a",
    });
    const { rerender } = render(
      <CustomAcpWorkerModal
        open
        editingItem={null}
        existingIds={[]}
        submitting={false}
        errorMessage={null}
        onClose={vi.fn()}
        onProbe={onProbe}
        onSubmit={vi.fn()}
      />,
    );
    await user.click(screen.getByTestId("acp-preset-card-custom"));
    expect(screen.getByTestId("acp-env-guardrail-note")).toHaveTextContent(/只供这个 ACP 引擎自己使用/);
    await user.type(screen.getByLabelText("显示名称"), "Studio ACP");
    await user.type(screen.getByLabelText("可执行命令"), "studio-acp");
    await user.click(screen.getByTestId("acp-probe-connect-btn"));
    expect(await screen.findByTestId("acp-mode-auto-hint")).toHaveTextContent(/帮我审批|auto/);

    rerender(
      <CustomAcpWorkerModal
        open
        editingItem={{
          runtime: "acp:studio",
          display_name: "Studio ACP",
          acp: { command: "studio-acp", args: [], mode: "auto", env_keys: ["API_KEY"] },
        }}
        existingIds={["acp:studio"]}
        submitting={false}
        errorMessage={null}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByTestId("acp-mode-auto-hint")).toHaveTextContent(/帮我审批|auto/);
    expect(screen.getByTestId("acp-env-guardrail-note")).toHaveTextContent(/不会用于平台的安全把关/);
  });
});
