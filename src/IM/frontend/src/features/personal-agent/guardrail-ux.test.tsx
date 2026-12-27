import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDesktopBootContextForTest } from "../../desktop/desktop-context";
import { i18n } from "../../i18n";
import { useAuthStore } from "../auth/auth-store";
import * as onboardingApi from "../onboarding/onboarding-api";
import { OnboardingPage } from "../onboarding/onboarding-page";
import * as agentApi from "../settings/agents/im-agent-config-api";
import { AgentOverviewPanel } from "../settings/agents/agent-summary-panels";
import * as workApi from "../settings/agents/agent-work-api";
import * as usageApi from "../usage/usage-api";
import * as personalApi from "./personal-agent-api";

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

const BASE_PA_CONFIG: agentApi.AgentConfig = {
  agent_id: "pa-1",
  owner_id: "u1",
  node_id: "n1",
  display_name: "小助理",
  description: "",
  profile_version: 1,
  main_runtime: "codex",
  execution_mode: "native",
  collaboration_scope: "team",
  default_model: "gpt-5.4",
  model_fallbacks: [],
  reasoning_effort: null,
  approval_mode: null,
  work_mode: "global",
  worker_policy: null,
  workspace_root: "/tmp/pa-1",
  workspace_is_default: true,
  skills: [],
  skills_selection_mode: "explicit_denylist",
  tool_allowlist: [],
  features: {},
  updated_at: "2026-12-26T00:00:00Z",
};

describe("feat-1168 guardrail & harness UX", () => {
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
    vi.spyOn(workApi, "workRequest").mockResolvedValue({
      node_connection_state: "online",
      record_sync_state: "current",
      main_execution: "idle",
      running_count: 0,
      waiting_permission_count: 0,
      sessions: [],
    } as any);
  });

  afterEach(() => {
    localStorage.clear();
    setDesktopBootContextForTest(undefined);
    vi.restoreAllMocks();
  });

  it("lets onboarding Step 3 add a lightweight LLM API and returns straight to Step 3 keeping the external CLI", async () => {
    vi.spyOn(usageApi, "getUsageConsent").mockResolvedValue({
      available: true,
      enabled: false,
      suspended: false,
      generation: "",
      receiver: "https://stats.example.test",
      scope: "current_server_account",
      policy_version: "1",
      retention_days: 90,
    });
    vi.spyOn(onboardingApi, "getOnboarding").mockResolvedValue({
      nodes: [{ node_id: "n1", node_name: "MacBook", alias: null, status: "online" }],
      agents: [],
      install: { available: false, origin: "http://im.test", command: "" } as any,
    });
    vi.spyOn(personalApi, "getPersonalAgent").mockResolvedValue({
      binding: null,
      policy: null,
      creation: null,
    } as any);
    vi.spyOn(agentApi, "verifyRuntime").mockResolvedValue({ status: "verified", ticket: "tk-1" });
    const createPaSpy = vi.spyOn(personalApi, "createPersonalAgent").mockResolvedValue({
      binding: {
        binding_id: "b1",
        owner_id: "o1",
        agent_id: "pa1",
        node_id: "n1",
        conversation_id: "c1",
        display_name: "小助理",
        request_key: "rk",
        status: "active",
        main_runtime: "codex",
      },
    } as any);

    let apiConnected = false;
    let lastOp: { id: string; state: string; phase?: string } | undefined;
    vi.spyOn(onboardingApi, "setupNode").mockImplementation(async (_id, input) => {
      if (input.action === "verify_save" && input.operation_id) {
        lastOp = { id: input.operation_id, state: "testing", phase: "verified" };
      } else if (input.action === "confirm_save" && input.operation_id) {
        apiConnected = true;
        lastOp = { id: input.operation_id, state: "succeeded", phase: "succeeded" };
      }
      return {
        revision: apiConnected ? "r2" : "r1",
        operation: lastOp,
        services: apiConnected
          ? [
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
            ]
          : [],
        models: apiConnected
          ? [{ model: "deepseek:deepseek-chat", display_name: "DeepSeek Chat", provider: "deepseek" }]
          : [],
        catalog: [
          {
            provider: "deepseek",
            display_name: "DeepSeek",
            models: [{ id: "deepseek-chat", name: "DeepSeek Chat" }],
          },
        ],
        main_runtimes: [READY_CODEX],
        default_model: apiConnected ? "deepseek:deepseek-chat" : "",
        workspace_base: "/tmp",
        guardrail: apiConnected
          ? {
              enabled: true,
              source: "default_model",
              model: "deepseek:deepseek-chat",
              model_display_name: "DeepSeek Chat",
            }
          : { enabled: false, source: "none", model: null, model_display_name: null },
      } as any;
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter(
      [
        { path: "/onboarding", element: <OnboardingPage /> },
        { path: "/chat/:id", element: <div>Chat opened</div> },
      ],
      { initialEntries: ["/onboarding"] },
    );
    render(
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    // Step 3 opens with zero-API calm amber heads-up, model API CTA, and 1-click Switch to Private
    const warning = await screen.findByTestId("onboarding-pa-cli-risk-notice");
    expect(warning).toHaveAttribute("data-guardrail-state", "rule_only");
    const switchPrivateBtn = within(warning).getByTestId("pa-guardrail-switch-private-btn");
    fireEvent.click(switchPrivateBtn);
    expect(screen.getByTestId("onboarding-pa-cli-risk-notice")).toHaveAttribute("data-guardrail-state", "rule_only_private");
    fireEvent.click(screen.getByRole("button", { name: "团队公开" }));
    const restoredWarning = screen.getByTestId("onboarding-pa-cli-risk-notice");
    expect(restoredWarning).toHaveAttribute("data-guardrail-state", "rule_only");
    const cta = within(restoredWarning).getByTestId("pa-guardrail-configure-api-btn");
    expect(cta).toHaveTextContent("配置轻量模型 API 开启把关");

    // Click CTA -> jumps to Step 2 API tab with guardrail context banner
    fireEvent.click(cta);
    expect(await screen.findByTestId("onboarding-guardrail-api-banner")).toHaveTextContent("继续使用");

    // Add DeepSeek API key and save
    const keyInput = await screen.findByLabelText(/API 密钥|API Key/i);
    fireEvent.change(keyInput, { target: { value: "sk-test-guardrail" } });
    fireEvent.click(screen.getByRole("button", { name: /验证并继续|连接并继续|测试并保存/ }));

    // Automatically returns to Step 3 with green guardrail enabled and external CLI preserved
    const enabledCard = await screen.findByTestId("pa-guardrail-enabled");
    expect(enabledCard).toHaveTextContent("AI 安全把关已开启");
    expect(enabledCard).toHaveTextContent("DeepSeek Chat");

    fireEvent.click(screen.getByRole("button", { name: "创建个人助手" }));
    await waitFor(() =>
      expect(createPaSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          main_runtime: "codex",
          collaboration_scope: "team",
        }),
      ),
    );
  });

  it("renders authoritative guardrail status on PA Overview for rule_only, enabled, offline last_known, and offline unknown", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const renderOverview = (props: {
      nodeState: string;
      guardrail?: agentApi.GuardrailStatus | null;
    }) =>
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <AgentOverviewPanel
              config={BASE_PA_CONFIG}
              model="gpt-5.4"
              runtimes={[READY_CODEX]}
              nodeName="MacBook"
              nodeState={props.nodeState}
              personal
              nodeId="n1"
              guardrail={props.guardrail}
              onConfigure={vi.fn()}
              onOpen={vi.fn()}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      );

    // 1. Online zero-API -> prominent amber risk card with safe returnTo CTA pointing to PA Overview & post-creation copy
    const first = renderOverview({
      nodeState: "online",
      guardrail: { enabled: false, source: "none", model: null, model_display_name: null },
    });
    const riskCard = screen.getByTestId("pa-external-cli-risk-notice");
    expect(riskCard).toHaveAttribute("data-guardrail-state", "rule_only");
    expect(riskCard).not.toHaveTextContent("你仍可直接创建");
    const link = screen.getByTestId("pa-guardrail-configure-api-link");
    expect(link).toHaveAttribute(
      "href",
      "/settings/models?node=n1&purpose=guardrail&returnTo=%2Fsettings%2Fagents%2Fpa-1%3Fview%3Doverview",
    );
    first.unmount();

    // 2. Online enabled -> compact green strip
    const second = renderOverview({
      nodeState: "online",
      guardrail: {
        enabled: true,
        source: "explicit",
        model: "deepseek:chat",
        model_display_name: "DeepSeek Chat",
      },
    });
    expect(screen.getByTestId("pa-guardrail-enabled")).toHaveTextContent("DeepSeek Chat");
    expect(screen.getByTestId("pa-guardrail-enabled")).toHaveTextContent("指定安全审核模型");
    second.unmount();

    // 3. Offline with persisted last_known guardrail -> stays enabled (read-only last known), never false alarm
    const third = renderOverview({
      nodeState: "offline",
      guardrail: {
        enabled: true,
        source: "default_model",
        model: "deepseek:chat",
        model_display_name: "DeepSeek Chat",
      },
    });
    expect(screen.getByTestId("pa-guardrail-enabled")).toHaveTextContent("离线只读（上次状态）");
    expect(screen.queryByTestId("pa-guardrail-configure-api-link")).toBeNull();
    third.unmount();

    // 4. Offline without snapshot -> calm offline state, never misreports unconfigured
    const fourth = renderOverview({ nodeState: "offline", guardrail: null });
    expect(screen.getByTestId("pa-external-cli-risk-notice")).toHaveAttribute(
      "data-guardrail-state",
      "offline_unknown",
    );
    expect(screen.queryByTestId("pa-guardrail-configure-api-link")).toBeNull();
    fourth.unmount();
  });
});
