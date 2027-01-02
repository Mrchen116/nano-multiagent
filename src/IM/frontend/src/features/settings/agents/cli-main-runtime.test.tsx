import { runtimeRecoveryReason } from "./runtime-verification";
import * as configApi from "./im-agent-config-api";
import * as desktop from "../../../desktop/desktop-api";
import { setDesktopBootContextForTest } from "../../../desktop/desktop-context";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import type { Message } from "../../chat/chat-types";
import { AgentProcessingFailedNotice } from "../../chat/components/agent-health-ui";
import { OnboardingPage } from "../../onboarding/onboarding-page";
import * as usageApi from "../../usage/usage-api";
import * as onboardingApi from "../../onboarding/onboarding-api";
import * as personalApi from "../../personal-agent/personal-agent-api";
import { CollaborationScopeField } from "./agent-behavior-fields";
import { patchForMainRuntimeChange } from "./agent-draft-fields";
import { AgentModelField } from "./agent-model-field";
import { AgentTrajectory } from "./agent-trajectory";
import type { WorkerRuntimeCatalogItem } from "./im-agent-config-api";

const READY_CODEX: WorkerRuntimeCatalogItem = {
  runtime: "codex",
  enabled: true,
  available: true,
  auth_status: "authenticated",
  ready_for_main: true,
  resolved_path: "/usr/local/bin/codex",
  detail: "logged in",
  model_probe_status: "ready",
  default_model: "gpt-5.4",
  models: [{ id: "gpt-5.4", display_name: "GPT-5.4", is_default: true, reasoning_efforts: ["medium", "high"] }],
  checked_at: "2026-12-11T00:00:00Z",
};

const UNAUTH_CLAUDE: WorkerRuntimeCatalogItem = {
  runtime: "claude",
  enabled: true,
  available: true,
  auth_status: "unauthenticated",
  ready_for_main: false,
  resolved_path: "/usr/local/bin/claude",
  detail: "login required",
  model_probe_status: "unprobed",
  default_model: null,
  models: [],
  checked_at: "2026-12-11T00:00:00Z",
};

describe("cli main runtime frontend UX", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
  });

  afterEach(() => {
    localStorage.clear();
    setDesktopBootContextForTest(undefined);
    vi.restoreAllMocks();
  });

  it("keeps inactive Super engines when changing the Native main runtime", () => {
    const patch = patchForMainRuntimeChange({
      execution_mode: "native",
      tool_allowlist: [],
      worker_policy: {allowed_runtimes:["dsh"], default_runtime:"dsh"},
    }, "codex");
    expect(patch.worker_policy).toEqual({allowed_runtimes:["dsh"], default_runtime:"dsh"});
  });

  it("preserves explicit worker choices and clears DSH-only main fields when switching to external CLI", () => {
    const patchOnlyDsh = patchForMainRuntimeChange(
      {
        features: { plugin_management: true, dreaming: true },
        tool_allowlist: ["task_graph", "notes", "workflow"],
        model_fallbacks: ["gpt-4.1"],
        approval_mode: "cc",
        worker_policy: { allowed_runtimes: ["dsh"], default_runtime: "dsh" },
      },
      "codex",
    );
    expect(patchOnlyDsh).toMatchObject({
      main_runtime: "codex",
      model_fallbacks: [],
      worker_policy: { allowed_runtimes: ["dsh"], default_runtime: "dsh" },
      tool_allowlist: ["task_graph"],
    });
    expect(patchOnlyDsh).not.toHaveProperty("approval_mode");
    expect(patchOnlyDsh.features?.plugin_management).toBeUndefined();
    expect(patchOnlyDsh.features?.dreaming).toBe(true);

    const patchMixed = patchForMainRuntimeChange(
      {
        features: {},
        tool_allowlist: [],
        model_fallbacks: [],
        approval_mode: null,
        worker_policy: { allowed_runtimes: ["dsh", "claude"], default_runtime: "dsh" },
      },
      "codex",
    );
    expect(patchMixed.worker_policy).toEqual({
      allowed_runtimes: ["dsh", "claude"],
      default_runtime: "dsh",
    });
  });

  it("renders main runtime selector, hides fallbacks on external CLI, and maps CLI models", () => {
    const onMainRuntimeChange = vi.fn();
    render(
      <AgentModelField
        draft={{ main_runtime: "codex", default_model: null, model_fallbacks: [], reasoning_effort: null }}
        models={[{ name: "gpt-4o", provider: "openai" }]}
        platformDefaultModel="gpt-4o"
        mainRuntimes={[READY_CODEX, UNAUTH_CLAUDE]}
        onMainRuntimeChange={onMainRuntimeChange}
        reasoning={{ idPrefix: "test" }}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByTestId("main-runtime-select")).toHaveValue("codex");
    expect(screen.getByTestId("main-runtime-select")).toHaveAccessibleDescription(/对话.*任务/);
    expect(screen.getByTestId("external-cli-runtime-note")).toHaveTextContent(/常规工具.*高风险.*人工确认/);
    expect(screen.getByTestId("external-cli-runtime-note")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /备用/ })).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: /GPT-5\.4/ })).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("main-runtime-select"), { target: { value: "dsh" } });
    expect(onMainRuntimeChange).toHaveBeenCalledWith("dsh");
  });

  it("describes work visibility only for the relevant assistant type", () => {
    const {rerender} = render(<CollaborationScopeField value="team" workMode="global" onChange={vi.fn()} />);
    expect(screen.getByText(/也能查看它的工作记录/)).toBeInTheDocument();
    rerender(<CollaborationScopeField value="team" personal workMode="global" onChange={vi.fn()} />);
    expect(screen.getByText(/只有你能查看它的工作记录/)).toBeInTheDocument();
    rerender(<CollaborationScopeField value="project" workMode="single_thread" onChange={vi.fn()} />);
    expect(screen.getByText(/共同的私密群/)).toBeInTheDocument();
    expect(screen.queryByText(/工作记录/)).toBeNull();
  });

  it("shows authoritative PA guardrail risk notice for team and owner_only scopes, and hides it for dsh", () => {
    const { rerender } = render(
      <CollaborationScopeField value="team" personal mainRuntime="codex" onChange={vi.fn()} />,
    );
    expect(screen.getByTestId("pa-external-cli-risk-notice")).toHaveTextContent("对外协作建议加一层 AI 隐私把关");
    expect(screen.getByText(/同事可以直接找它聊天/)).toBeVisible();
    expect(screen.getByText(/日常权限控制始终生效/)).toBeVisible();

    rerender(<CollaborationScopeField value="owner_only" personal mainRuntime="codex" onChange={vi.fn()} />);
    const notice = screen.getByTestId("pa-external-cli-risk-notice");
    expect(notice).toHaveTextContent("私有模式 · 仅你可见");
    expect(notice).not.toHaveTextContent("同事可以直接找它聊天");

    rerender(<CollaborationScopeField value="team" personal mainRuntime="dsh" onChange={vi.fn()} />);
    expect(screen.queryByTestId("pa-external-cli-risk-notice")).not.toBeInTheDocument();
  });

  it("renders friendly empty state with back button on unsupported external CLI trajectory", () => {
    const onBack = vi.fn();
    useAuthStore.setState({ user: { id: "u1", owner_id: "o1", username: "alice", display_name: "Alice", membership_status: "active", team_role: "member" } as any, revision: 1 });
    render(
      <AgentTrajectory
        agentId="a1"
        sessionId="s1"
        unsupportedRuntime="codex"
        positions={{}}
        onBack={onBack}
      />,
    );
    expect(screen.getByTestId("trajectory-unsupported-state")).toHaveTextContent("Codex");
    fireEvent.click(screen.getByRole("button", { name: "返回工作记录" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("keeps known switch and reset failures actionable without echoing unknown codes", () => {
    expect(runtimeRecoveryReason("agent_disabled")).toContain("先启用");
    expect(runtimeRecoveryReason("cli_runtime_unready")).toContain("安装和登录");
    expect(runtimeRecoveryReason("connection_failed")).toContain("引擎连接失败");
    expect(runtimeRecoveryReason("recovery_failed")).toContain("重置当前会话");
    expect(runtimeRecoveryReason("private detail")).not.toContain("private detail");
  });

  it.each([
    ["cli_auth_required", "重新登录"], ["cli_rate_limited", "稍后重试"],
  ])("keeps the recovery action for %s in the message menu", (category, hint) => {
    const message = { id: "notice", system_notice: {
      kind:"agent_processing_failed", agent_id:"a1", agent_display_name:"小助理", failure_category:category, can_retry:true,
    }} as Message;
    render(<MemoryRouter><AgentProcessingFailedNotice message={message} isDirectChat /></MemoryRouter>);
    expect(screen.getByText(new RegExp(hint))).toBeVisible();
    fireEvent.click(screen.getByRole("button", {name:"更多操作"}));
    expect(screen.getByRole("link", {name:"切换引擎"})).toHaveAttribute("href", "/settings/agents/a1");
  });

  function renderSetup(runtimes: WorkerRuntimeCatalogItem[]) {
    useAuthStore.setState({
      user: { id: "u1", owner_id: "o1", username: "alice", display_name: "Alice", membership_status: "active", team_role: "member" } as any,
      accessToken: "tok",
      revision: 1,
    });
    vi.spyOn(usageApi, "getUsageConsent").mockResolvedValue({
      available: true, enabled: false, suspended: false, generation: "", receiver: "https://stats.example.test",
      scope: "current_server_account", policy_version: "1", retention_days: 90,
    });
    const saveUsage = vi.spyOn(usageApi, "setUsageConsent");
    vi.spyOn(onboardingApi, "getOnboarding").mockResolvedValue({
      nodes: [{ node_id: "n1", node_name: "MacBook", alias: null, status: "online" }],
      agents: [],
      install: { available: false, origin: "http://im.test", command: "" } as any,
    });
    const setupSpy = vi.spyOn(onboardingApi, "setupNode").mockResolvedValue({
      revision: "r1",
      services: [],
      models: [],
      catalog: [],
      main_runtimes: runtimes,
      default_model: "",
      workspace_base: "/tmp",
    } as any);
    vi.spyOn(personalApi, "getPersonalAgent").mockResolvedValue({ binding: null, policy: null, creation: null } as any);
    vi.spyOn(configApi, "verifyRuntime").mockResolvedValue({status:"verified",ticket:"abc"});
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

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter([
      { path: "/onboarding", element: <OnboardingPage /> },
      { path: "/chat/:id", element: <div>Chat opened</div> },
    ], { initialEntries: ["/onboarding"] });

    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    return { setupSpy, createPaSpy, saveUsage, client };
  }

  it("keeps installation and login instructions separate from optional Web proxy guidance", async () => {
    const {setupSpy} = renderSetup([{...READY_CODEX, available:false, ready_for_main:false, unready_reason:"not_installed"}, UNAUTH_CLAUDE]);
    await screen.findByTestId("onboarding-cli-panel");
    expect(screen.getByTestId("onboarding-cli-option-codex")).toHaveTextContent("未安装");
    expect(screen.getByTestId("onboarding-cli-option-claude")).toHaveTextContent("未登录");
    expect(screen.queryByText(/检查网络/)).toBeNull();
    fireEvent.click(screen.getByRole("button", {name:"配置网络代理"}));
    expect(await screen.findByRole("dialog")).toHaveTextContent("MacBook");
    expect(screen.queryByLabelText("代理地址")).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"返回"}));
    expect(setupSpy.mock.calls.some(([,input]) => input.action === "refresh_cli")).toBe(false);
  });

  it("immediately refreshes CLI after unified Desktop proxy hot-apply without waiting for reconnect", async () => {
    setDesktopBootContextForTest({platform:"win32-x64",imOrigin:"https://im.test",contextEpoch:1,workspaceMode:"solo"});
    const local = {
      ownership:"managed_online" as const, node_id:"n1", node_name:"MacBook", owner_id:"o1", desktop_managed:true,
      running:true, environment:[], worker_runtimes:["dsh" as const], tool_approval_model:null,
      proxy:{enabled:false, url:"", no_proxy:"localhost"},
    };
    const proxySnap = {
      revision: 1,
      mode: "system" as const,
      manual: { url: "", no_proxy: "localhost,127.0.0.1,::1", has_password: false },
      system_observed: {
        enabled: false, http_url: null, https_url: null, socks_url: null,
        bypass_list: "", pac_detected: false, active_origin: null, has_saved_password: false,
      },
      effective: { route: "direct" as const, display_url: null, protocol: null },
      auth_required: null,
    };
    vi.spyOn(desktop,"inspectDesktopLocalNode").mockResolvedValue(local);
    vi.spyOn(desktop,"getDesktopNetworkProxy").mockResolvedValue(proxySnap);
    const updateProxy = vi.spyOn(desktop,"updateDesktopNetworkProxy").mockResolvedValue({
      ...proxySnap,
      revision: 2,
      mode: "manual",
      manual: { url: "http://localhost:7890", no_proxy: "localhost,127.0.0.1,::1", has_password: false },
      effective: { route: "manual_proxy", display_url: "http://localhost:7890", protocol: "http" },
    });
    const pending: WorkerRuntimeCatalogItem = {...READY_CODEX,auth_status:"unknown",ready_for_main:false,unready_reason:"auth_probe_failed",model_probe_status:"unavailable"};
    const {setupSpy, createPaSpy} = renderSetup([pending, UNAUTH_CLAUDE]);
    const status = {revision:"r1",services:[],models:[],catalog:[],default_model:"",workspace_base:"/tmp",main_runtimes:[pending,UNAUTH_CLAUDE]};
    let attempts = 0;
    setupSpy.mockImplementation(async (id,input) => {
      if (input.action === "refresh_cli") {
        expect(id).toBe("n1");
        if (++attempts === 1) return {...status,error:{code:"network_unreachable",message:"offline"}};
        status.main_runtimes = [READY_CODEX,UNAUTH_CLAUDE];
      }
      return {...status};
    });
    await screen.findByTestId("onboarding-cli-panel");
    expect(await screen.findByText("检测未通过")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", {name:"配置网络代理"}));
    fireEvent.click(await screen.findByTestId("desktop-proxy-mode-manual"));
    const input = await screen.findByLabelText("代理地址");
    fireEvent.change(input,{target:{value:"http://localhost:7890"}});
    fireEvent.click(screen.getByRole("button",{name:"保存并返回"}));
    await waitFor(() => expect(updateProxy).toHaveBeenCalledWith(expect.objectContaining({
      mode: "manual",
      manual: expect.objectContaining({ url: "http://localhost:7890" }),
    })));
    // Immediately triggers refresh_cli without any reconnect wait!
    await screen.findByText(/无法连接到 CLI 服务/);
    expect(attempts).toBe(1);
    expect(screen.getByRole("button", {name:"继续"})).toBeDisabled();
    fireEvent.click(screen.getByRole("button", {name:"配置网络代理"}));
    fireEvent.click(await screen.findByTestId("desktop-proxy-mode-manual"));
    fireEvent.keyDown(await screen.findByLabelText("代理地址"), {key:"Escape"});
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("button", {name:"继续"})).toBeDisabled();
    fireEvent.click(screen.getByTestId("onboarding-tab-api"));
    fireEvent.click(screen.getByTestId("onboarding-tab-cli"));
    expect(screen.getByRole("button", {name:"继续"})).toBeDisabled();
    expect(attempts).toBe(1);
    expect(screen.getByTestId("onboarding-tab-cli")).toHaveAttribute("aria-selected","true");
    fireEvent.click(screen.getByTestId("onboarding-cli-refresh"));
    await waitFor(()=>expect(screen.getByRole("button", {name:"继续"})).toBeEnabled());
    expect(screen.getByTestId("onboarding-cli-option-codex")).toHaveAttribute("aria-checked","true");
    expect(attempts).toBe(2);
    expect(createPaSpy).not.toHaveBeenCalled();
  });

  it.each(["codex", "claude", "antigravity", "acp:studio"] as const)("shows the privacy trade-off before confirming %s and follows scope", async runtime => {
    renderSetup([{ ...READY_CODEX, runtime }, UNAUTH_CLAUDE]);
    const note = await screen.findByTestId("onboarding-pa-cli-risk-notice");
    expect(note).toHaveTextContent("对外协作建议加一层 AI 隐私把关");
    expect(note).toHaveTextContent("模型 API");
    fireEvent.click(screen.getByRole("button", {name:/^私有/}));
    expect(screen.getByTestId("onboarding-pa-cli-risk-notice")).toHaveTextContent("私有模式 · 仅你可见");
    expect(screen.getByRole("button", {name:"创建个人助手"})).toBeEnabled();
    fireEvent.click(screen.getByRole("button", {name:"← 返回"}));
    expect(await screen.findByTestId("onboarding-cli-option-claude")).not.toHaveTextContent("未登录");
  });

  it("hides multi-user privacy warnings in Solo mode while keeping creation smooth", async () => {
    setDesktopBootContextForTest({platform:"darwin-arm64",imOrigin:"https://im.test",contextEpoch:1,workspaceMode:"solo"});
    const {createPaSpy} = renderSetup([READY_CODEX]);
    useAuthStore.setState({user: {...useAuthStore.getState().user!,team_role:"owner",team:{
      active_member_count:1,invite_enabled:false,public_application_enabled:false,pending_request_count:0,
    }} as any});
    const createBtn = await screen.findByRole("button", {name:"创建个人助手"});
    expect(screen.queryByTestId("onboarding-pa-cli-risk-notice")).toBeNull();
    expect(screen.queryByRole("group",{name:"协作范围"})).toBeNull();
    fireEvent.click(createBtn);
    await waitFor(()=>expect(createPaSpy).toHaveBeenCalledWith(expect.objectContaining({main_runtime:"codex",collaboration_scope:"owner_only"})));
  });

  it("keeps the chosen CLI when polling reports only another engine", async () => {
    const {client, createPaSpy} = renderSetup([READY_CODEX]);
    await screen.findByTestId("onboarding-pa-cli-risk-notice");
    const key = ["node-setup", "u1", "n1"];
    const previous = client.getQueryData(key) as object;
    client.setQueryData(key, {...previous, main_runtimes: [{...READY_CODEX, runtime:"claude"}]});
    expect(await screen.findByText(/所选引擎已不可用/)).toBeVisible();
    expect(screen.getByRole("button", {name:"创建个人助手"})).toBeDisabled();
    expect(createPaSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", {name:"← 返回"}));
    fireEvent.click(await screen.findByTestId("onboarding-cli-option-claude"));
    fireEvent.click(screen.getByRole("button", {name:"继续"}));
    expect(await screen.findByRole("button", {name:"创建个人助手"})).toBeEnabled();
  });

  it("completes zero-API onboarding via compact Step 2 CLI tab and Step 3 PA creation with risk notice", async () => {
    const {setupSpy, createPaSpy, saveUsage} = renderSetup([READY_CODEX, UNAUTH_CLAUDE]);
    // A ready runtime already satisfies model setup; navigate back to inspect it.
    await screen.findByTestId("onboarding-pa-cli-risk-notice");
    fireEvent.click(screen.getByRole("button", {name:"← 返回"}));
    await screen.findByTestId("onboarding-cli-panel");
    expect(screen.getByTestId("onboarding-tab-cli")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("onboarding-cli-option-codex")).toHaveAttribute("aria-checked", "true");

    fireEvent.click(screen.getByTestId("onboarding-cli-refresh"));
    await waitFor(() => expect(setupSpy).toHaveBeenCalledWith("n1", { action: "refresh_cli" }));

    fireEvent.click(screen.getByRole("button", { name: "继续" }));
    await screen.findByTestId("onboarding-pa-cli-risk-notice");
    const choice = await screen.findByRole("checkbox", { name: "帮助改进 Crewden" });
    expect(choice).toBeChecked();
    const createButton = screen.getByRole("button", { name: "创建个人助手" });
    fireEvent.click(choice);
    expect(createButton).toHaveAccessibleName("创建个人助手");
    expect(screen.getByRole("radio", {name:/Native/})).toBeChecked();
    fireEvent.click(screen.getByRole("radio", {name:/Super/}));
    fireEvent.click(createButton);
    expect(saveUsage).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(createPaSpy).toHaveBeenCalledWith(expect.objectContaining({
        node_id: "n1",
        main_runtime: "codex",
        execution_mode: "super",
        runtime_verification:{ticket:"abc"},
        collaboration_scope: "team",
      }));
    });
  });

  it("includes main_runtime in PATCH /agents/:id/config payloads when hot-switching engines", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({
        agent_id: "ag-switch",
        owner_id: "u1",
        node_id: "n1",
        display_name: "Switch",
        description: "",
        profile_version: 2,
        main_runtime: "antigravity",
        execution_mode: "native",
        collaboration_scope: "team",
        default_model: null,
        model_fallbacks: [],
        reasoning_effort: null,
        approval_mode: null,
        work_mode: "global",
        worker_policy: null,
        workspace_root: "/tmp/ag",
        workspace_is_default: true,
        skills: [],
        skills_selection_mode: "explicit_denylist",
        tool_allowlist: [],
        features: {},
        updated_at: "2026-12-11T00:00:00Z",
      }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const { updateAgentConfig } = await import("./im-agent-config-api");
    const updated = await updateAgentConfig("ag-switch", {
      profile_version: 1,
      display_name: "Switch",
      description: "",
      main_runtime: "antigravity",
      execution_mode: "native",
      skills: [],
      tool_allowlist: [],
      collaboration_scope: "team",
      default_model: null,
      model_fallbacks: [],
      reasoning_effort: null,
      approval_mode: null,
      worker_policy: null,
    });
    expect(updated.execution_mode).toBe("native");
    expect(updated.main_runtime).toBe("antigravity");
    const [, init] = fetchSpy.mock.calls[0]!;
    expect(JSON.parse(String(init?.body)).execution_mode).toBe("native");
    expect(JSON.parse(String(init?.body)).main_runtime).toBe("antigravity");
  });
});
