import {lifecycleFixture} from "../../../test/lifecycle-fixture";
import { useAuthStore } from '../../auth/auth-store';
vi.mock("../../../realtime/user-stream", () => ({subscribeUserStream: () => () => undefined}));
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
  getAgentDetailStateMock: vi.fn(),
  isMobileMock: vi.fn(() => false),
  updateAgentConfigMock: vi.fn(),
  getAgentRoleMock: vi.fn().mockResolvedValue({content: "", version: null}),
  saveAgentRoleMock: vi.fn(),
  createConversationMock: vi.fn(),
  listAgentsMock: vi.fn(),
  listAgentSummariesMock: vi.fn(),
  listNodesMock: vi.fn(),
  navigateMock: vi.fn(),
  promptPreviewMock: vi.fn(),
  listAgentCronJobsMock: vi.fn(),
  deleteAgentCronJobMock: vi.fn(),
  getAgentHeartbeatMdMock: vi.fn(),
  getAgentSkillsUsageMock: vi.fn(),
  listAgentChannelsMock: vi.fn(),
  createAgentChannelMock: vi.fn(),
  updateAgentChannelMock: vi.fn()
}));

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual<typeof import("react-router-dom")>("react-router-dom");
  return {
    ...actual,
    useParams: () => ({ agentId: "agent-core-1" }),
    useNavigate: () => apiMocks.navigateMock
  };
});

vi.mock("../../chat/contacts-api", async importOriginal => ({
  ...await importOriginal<typeof import("../../chat/contacts-api")>(),
  listContacts: apiMocks.listAgentSummariesMock,
}));

vi.mock("../../chat/chat-api", () => ({
  listConversations: vi.fn().mockResolvedValue([]),
  createConversation: apiMocks.createConversationMock,
  listAgents: apiMocks.listAgentsMock
}));

vi.mock("../../../hooks/use-is-mobile", () => ({
  useIsMobile: apiMocks.isMobileMock
}));

vi.mock("./im-agent-config-api", async () => ({
  ...await vi.importActual<typeof import("./im-agent-config-api")>("./im-agent-config-api"),
  getAgentCapabilityUsage: vi.fn().mockResolvedValue({ checked_at: "now", active_tasks: 0, active_schedules: 0, busy: [] }),
  getAgentDetailState: apiMocks.getAgentDetailStateMock,
  updateAgentConfig: apiMocks.updateAgentConfigMock,
  getAgentRole: apiMocks.getAgentRoleMock,
  saveAgentRole: apiMocks.saveAgentRoleMock,
  listAgentSummaries: apiMocks.listAgentSummariesMock,
  listNodes: apiMocks.listNodesMock,
  promptPreview: apiMocks.promptPreviewMock,
  listAgentCronJobs: apiMocks.listAgentCronJobsMock,
  deleteAgentCronJob: apiMocks.deleteAgentCronJobMock,
  getAgentHeartbeatMd: apiMocks.getAgentHeartbeatMdMock,
  getAgentSkillsUsage: apiMocks.getAgentSkillsUsageMock,
  getAgentSettingsSection: async (agentId: string, section: string) => ({source: "current", captured_at: null, error: null, data: await (section === "cron" ? apiMocks.listAgentCronJobsMock(agentId) : apiMocks.getAgentSkillsUsageMock(agentId))}),
  listAgentChannels: apiMocks.listAgentChannelsMock,
  createAgentChannel: apiMocks.createAgentChannelMock,
  updateAgentChannel: apiMocks.updateAgentChannelMock
}));

import { AgentDetailPage } from "./agent-detail-page";
import { setLanguage } from "../../../i18n";

function renderDetailPage(queryClient?: QueryClient) {
  const client =
    queryClient ??
    new QueryClient({
      defaultOptions: {
        queries: { retry: false }
      }
    });

  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AgentDetailPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

afterEach(() => {
  setLanguage("en");
  apiMocks.getAgentDetailStateMock.mockReset();
  apiMocks.updateAgentConfigMock.mockReset();
  apiMocks.getAgentRoleMock.mockReset().mockResolvedValue({content: "", version: null});
  apiMocks.saveAgentRoleMock.mockReset();
  apiMocks.createConversationMock.mockReset();
  apiMocks.listAgentsMock.mockReset();
  apiMocks.listAgentSummariesMock.mockReset();
  apiMocks.listNodesMock.mockReset();
  apiMocks.navigateMock.mockReset();
  apiMocks.promptPreviewMock.mockReset();
  apiMocks.listAgentCronJobsMock.mockReset();
  apiMocks.deleteAgentCronJobMock.mockReset();
  apiMocks.getAgentHeartbeatMdMock.mockReset();
  apiMocks.getAgentSkillsUsageMock.mockReset();
  apiMocks.listAgentChannelsMock.mockReset();
  apiMocks.createAgentChannelMock.mockReset();
  apiMocks.updateAgentChannelMock.mockReset();
});

// Default listAgentSummaries/listNodes so the desktop rail (R12-bis-1) doesn't break tests.
beforeEach(() => {
  apiMocks.isMobileMock.mockReturnValue(false);
  apiMocks.listAgentChannelsMock.mockResolvedValue([]);
  apiMocks.listNodesMock.mockResolvedValue([]);
  apiMocks.listAgentSummariesMock.mockResolvedValue([
    { agent_id: "agent-core-1", display_name: "Core Planner", owner_id: "owner-1", description: "", profile_version: 1, default_model: null, workspace_root: "", workspace_is_default: false }
  ]);
});

describe("agent detail page", () => {
  function makeDashboardDetailState() {
    return {
      config: {
        agent_id: "agent-core-1",
        owner_id: "owner-1",
        display_name: "Core Planner",
        description: "",
        skills: [],
        tool_allowlist: [],
        collaboration_scope: "team",
        default_model: null,
        workspace_root: "/tmp/agent-core-1",
        workspace_is_default: false,
        profile_version: 1,
        node_id: "node-1",
        node_name: "MacBook",
        node_status: "online",
        updated_at: "2026-07-02T10:00:00Z"
      },
      capabilities: {
        node_id: "node-1",
        node_name: "MacBook",
        node_status: "online",
        capabilities_updated_at: "2026-07-02T10:00:00Z",
        skills: [],
        tools: [],
        model_options: [],
        platform_default_model: null,
      },
      ready: true, liveCapabilities: true, pendingOperation: null,
      display: {source: "current", captured_at: null, data: null, error: null},
      owningNode: {
        node_id: "node-1",
        node_name: "MacBook",
        status: "online",
        last_heartbeat_at: "2026-07-02T10:00:00Z",
        agent_count: 1,
        version: "1.0.0"
      }
    };
  }

  function makeSkillsUsage() {
    return {
      agent_id: "agent-core-1",
      node_id: "node-1",
      node_online: true,
      statistics_since: "2026-07-01T10:00:00Z",
      period_start: "2026-06-03",
      period_end: "2026-07-02",
      skills: [
        {
          skill_id: "deploy-check",
          statistics_since: "2026-07-01T10:00:00Z",
          name: "deploy-check",
          source: "F3",
          state: "active",
          use_count: 3,
          last_used_at: "2026-07-02T10:00:00Z",
          created_at: "2026-07-01T10:00:00Z",
          session_refs: [{ timestamp: "2026-07-01T12:00:00Z" }],
          recent_call_keys: ["s1:tc1"],
          trend_buckets: [0, 0, 1, 2]
        },
        {
          skill_id: "old-skill",
          statistics_since: "2026-07-01T10:00:00Z",
          name: "old-skill",
          source: "F4",
          state: "archived",
          use_count: 1,
          last_used_at: "2026-06-01T10:00:00Z",
          created_at: "2026-06-01T08:00:00Z",
          session_refs: [{ timestamp: "2026-06-01T09:00:00Z" }],
          recent_call_keys: [],
          trend_buckets: [0, 0, 1, 0]
        }
      ],
      heatmap_data: [0, 0, 2, 2],
      health: {
        created_auto_total: 2,
        active_auto_total: 1,
        used_auto_total: 2
      }
    };
  }

  it("retains an open channel draft when the viewport crosses the mobile breakpoint", async () => {
    const user = userEvent.setup();
    apiMocks.getAgentDetailStateMock.mockResolvedValue(makeDashboardDetailState());
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    const view = renderDetailPage(client);
    await screen.findByDisplayValue("Core Planner");
    await user.click(screen.getByRole("button", {name: "Channels"}));
    await user.click(await screen.findByRole("button", {name: "Connect channel"}));
    await user.click(screen.getByRole("button", {name: /Feishu/}));
    await user.type(screen.getByLabelText("App ID"), "draft-app-id");
    apiMocks.isMobileMock.mockReturnValue(true);
    view.rerender(<QueryClientProvider client={client}><MemoryRouter><AgentDetailPage /></MemoryRouter></QueryClientProvider>);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByLabelText("App ID")).toHaveValue("draft-app-id");
  });

  it("disables immediately without saving or replacing the current configuration draft", async () => {
    const original = useAuthStore.getState().user;
    useAuthStore.setState({user: {id: "owner-1"} as never});
    let lifecycle = lifecycleFixture("agent-core-1");
    vi.stubGlobal("fetch", vi.fn(async (url, init) => {
      if (String(url).includes("/lifecycle")) {
        if (init?.method === "PUT") lifecycle = {...lifecycle, desired: "disabled", observed: "stopping", revision: 2};
        return Response.json(lifecycle);
      }
      return Response.json({binding:null, creation:null});
    }));
    apiMocks.getAgentDetailStateMock.mockResolvedValue(makeDashboardDetailState());
    const view = renderDetailPage();
    try {
      const name = await screen.findByDisplayValue("Core Planner");
      await userEvent.clear(name);
      await userEvent.type(name, "Unsaved emergency edit");
      await userEvent.click(await screen.findByRole("button", {name: "Disable Agent"}));
      expect(await screen.findByRole("button", {name: "Disabling…"})).toBeDisabled();
      expect(name).toHaveValue("Unsaved emergency edit");
      expect(apiMocks.updateAgentConfigMock).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    } finally { view.unmount(); vi.unstubAllGlobals(); useAuthStore.setState({user:original}); }
  });

  it("removes the permanent deletion action when an Agent is turned back on", async () => {
    const original = useAuthStore.getState().user;
    useAuthStore.setState({user: {id: "owner-1"} as never});
    let lifecycle = lifecycleFixture("agent-core-1",{desired:"disabled",observed:"disabled",revision:2,applied_revision:2});
    vi.stubGlobal("fetch", vi.fn(async (url, init) => {
      if (String(url).endsWith("/lifecycle")) {
        if (init?.method === "PUT") lifecycle = {...lifecycle, desired: "enabled", observed: "enabled", revision: 3, applied_revision: 3};
        return Response.json(lifecycle);
      }
      if (String(url).endsWith("/deletion")) return Response.json({agent_id:"agent-core-1",eligible:true,revision:2,profile_version:1});
      return Response.json({binding: null, creation: null});
    }));
    apiMocks.getAgentDetailStateMock.mockResolvedValue(makeDashboardDetailState());
    const view = renderDetailPage();
    try {
      expect(await screen.findByRole("button", {name: "Permanently delete Agent"})).toBeVisible();
      await userEvent.click(screen.getByRole("button", {name: "Enable Agent"}));
      await screen.findByRole("button", {name: "Disable Agent"});
      expect(screen.queryByRole("button", {name: "Permanently delete Agent"})).not.toBeInTheDocument();
    } finally { view.unmount(); vi.unstubAllGlobals(); useAuthStore.setState({user: original}); }
  });

  it("protects an edited configuration when opening the personal assistant from the rail", async () => {
    const user = userEvent.setup();
    apiMocks.getAgentDetailStateMock.mockResolvedValue(makeDashboardDetailState());
    const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
    client.setQueryData(["personal-agent", undefined], {binding:{agent_id:"my-pa",display_name:"My assistant",status:"active"},creation:null});
    renderDetailPage(client);
    const name = await screen.findByDisplayValue("Core Planner");
    await user.clear(name);
    await user.type(name, "Unsaved name");
    await user.click(screen.getByRole("button", {name:"My assistant"}));
    expect(apiMocks.navigateMock).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", {name:/Keep editing/i}));
    expect(name).toHaveValue("Unsaved name");
    await user.click(screen.getByRole("button", {name:"My assistant"}));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", {name:/Leave without saving/i}));
    expect(apiMocks.navigateMock).toHaveBeenCalledWith("/settings/agents/my-pa");
    expect(apiMocks.updateAgentConfigMock).not.toHaveBeenCalled();
  });

  it("preserves an edited name when saving cannot obtain a server response", async () => {
    const user = userEvent.setup();
    apiMocks.getAgentDetailStateMock.mockResolvedValue(makeDashboardDetailState());
    apiMocks.updateAgentConfigMock.mockRejectedValue(new Error("PATCH config failed: 502 (Server response unavailable)"));
    renderDetailPage();
    const name = await screen.findByDisplayValue("Core Planner");
    await user.clear(name);
    await user.type(name, "My edited assistant");
    await user.click(screen.getByRole("button", { name: "Save Agent" }));
    expect(await screen.findByTestId("agent-save-error")).toHaveTextContent("Server response unavailable");
    expect(name).toHaveValue("My edited assistant");
    expect(apiMocks.updateAgentConfigMock).toHaveBeenCalledTimes(1);
  });

  it("shows skills usage list with use counts, status, trend, and archived filter", async () => {
    const user = userEvent.setup();
    await act(async () => {
      setLanguage("zh");
    });
    apiMocks.getAgentDetailStateMock.mockResolvedValue(makeDashboardDetailState());
    apiMocks.listAgentsMock.mockResolvedValue([]);
    apiMocks.getAgentSkillsUsageMock.mockResolvedValue(makeSkillsUsage());

    renderDetailPage();
    await screen.findByRole("heading", { name: "Core Planner" });
    expect(screen.getByRole("button", { name: "概览" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "配置" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "通道" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "会话" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "概览" }));
    expect(screen.getByRole("region", { name: "概览" })).toHaveTextContent("agent-core-1");
    expect(screen.getByRole("button", { name: "编辑设置" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "通道" }));
    expect(screen.getByRole("heading", { name: "外部通道" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "会话" }));
    expect(screen.getByRole("heading", { name: /相关聊天/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "技能" }));

    expect(apiMocks.getAgentSkillsUsageMock).toHaveBeenCalledWith("agent-core-1");
    expect(await screen.findByRole("heading", { name: "全部 Skill" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "名字" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "来源" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "状态" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "使用次数" })).toBeInTheDocument();
    expect(await screen.findByText("deploy-check")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
    expect(screen.getByText("active")).toBeInTheDocument();
    expect(screen.getByText("自动沉淀")).toBeInTheDocument();
    const trend = screen.getByTestId("skill-trend-deploy-check");
    expect(trend).toBeInTheDocument();
    const trendBars = within(trend).getAllByLabelText(/skill uses/);
    await user.hover(trendBars[trendBars.length - 1]);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(/skill uses on/);
    await user.unhover(trendBars[trendBars.length - 1]);
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(screen.queryByText("old-skill")).toBeNull();

    await user.click(screen.getByRole("button", { name: /显示 archived/i }));
    expect(await screen.findByText("old-skill")).toBeInTheDocument();
    expect(screen.getByText("archived")).toBeInTheDocument();
    expect(screen.getByText("批量复盘")).toBeInTheDocument();
  });

  it("opens skill statistics from the Access card entry in the real config flow", async () => {
    const user = userEvent.setup();
    apiMocks.getAgentDetailStateMock.mockResolvedValue({
      ...makeDashboardDetailState(),
      capabilities: {
        ...makeDashboardDetailState().capabilities,
        skills: [{ name: "conversation-skill-distiller", description: "Distill sessions" }],
        tools: [{ name: "skill_view", description: "View skills", default_on: true }]
      }
    });
    apiMocks.listAgentsMock.mockResolvedValue([]);
    apiMocks.getAgentSkillsUsageMock.mockResolvedValue(makeSkillsUsage());

    renderDetailPage();
    await screen.findByRole("heading", { name: "Core Planner" });
    expect(screen.getByRole("heading", { name: "Capabilities" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /View skill activity/i }));

    expect(apiMocks.getAgentSkillsUsageMock).toHaveBeenCalledWith("agent-core-1");
    expect(await screen.findByTestId("agent-skills-usage-panel")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Skills" })).toHaveAttribute("aria-pressed", "true");
  });

  it("shows agent heatmap, health funnel, and lifecycle timeline views", async () => {
    const user = userEvent.setup();
    apiMocks.getAgentDetailStateMock.mockResolvedValue(makeDashboardDetailState());
    apiMocks.listAgentsMock.mockResolvedValue([]);
    const usage = makeSkillsUsage();
    usage.skills[0].use_count = 75;
    apiMocks.getAgentSkillsUsageMock.mockResolvedValue(usage);

    renderDetailPage();
    await screen.findByRole("heading", { name: "Core Planner" });
    await user.click(screen.getByRole("button", { name: "Skills" }));
    await screen.findByText("deploy-check");

    await user.click(screen.getByRole("button", { name: "Agent activity" }));
    expect(screen.getByText("Usage activity")).toBeInTheDocument();
    expect(screen.getByText(/uses · last 30 days/)).toBeInTheDocument();
    expect(screen.getByTestId("skills-agent-heatmap")).toBeInTheDocument();
    expect(screen.getByText("76 total new calls")).toBeInTheDocument();
    expect(screen.getByText("4 uses · last 30 days (UTC)")).toBeInTheDocument();
    const heatmap = within(screen.getByTestId("skills-agent-heatmap"));
    expect(heatmap.getAllByLabelText(/Not included in statistics/)).toHaveLength(28);
    expect(heatmap.getAllByLabelText(/skill uses/)).toHaveLength(2);
    expect(heatmap.getByLabelText("Jul 2, 2026 (UTC): 2 skill uses")).toBeInTheDocument();
    expect(screen.getByText("Less")).toBeInTheDocument();
    expect(screen.getByText("More")).toBeInTheDocument();
    expect(screen.getByText("Mon")).toBeInTheDocument();
    expect(screen.getByText("Wed")).toBeInTheDocument();
    expect(screen.getByText("Fri")).toBeInTheDocument();
    expect(screen.getByText("Agent-created skills")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Uses" })).toBeInTheDocument();
    const contributionCells = screen.getAllByLabelText(/skill uses/);
    await user.hover(contributionCells[contributionCells.length - 1]);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(/skill uses on/);
    await user.unhover(contributionCells[contributionCells.length - 1]);
    expect(screen.queryByRole("tooltip")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Skill health" }));
    expect(screen.getByText("Skill retention")).toBeInTheDocument();
    expect(screen.getAllByText("Created").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.getByText("Used")).toBeInTheDocument();
    expect(screen.getAllByText(/Retention/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Lifecycle")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "First used" })).toBeInTheDocument();
    expect(screen.getAllByText("2").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("1")).toBeInTheDocument();
  });

  it("shows an empty state when usage exists but has no skills", async () => {
    const user = userEvent.setup();
    apiMocks.getAgentDetailStateMock.mockResolvedValue(makeDashboardDetailState());
    apiMocks.listAgentsMock.mockResolvedValue([]);
    apiMocks.getAgentSkillsUsageMock.mockResolvedValue({
      ...makeSkillsUsage(),
      skills: [],
      heatmap_data: [],
      health: { created_auto_total: 0, active_auto_total: 0, used_auto_total: 0 }
    });

    renderDetailPage();
    await screen.findByRole("heading", { name: "Core Planner" });
    await user.click(screen.getByRole("button", { name: "Skills" }));
    expect(await screen.findByText("No skill usage yet")).toBeInTheDocument();
  });

  it("shows an offline state when skills usage RPC fails", async () => {
    const user = userEvent.setup();
    apiMocks.getAgentDetailStateMock.mockResolvedValue(makeDashboardDetailState());
    apiMocks.listAgentsMock.mockResolvedValue([]);
    apiMocks.getAgentSkillsUsageMock.mockRejectedValue(
      new Error("GET /im/v1/agents/agent-core-1/skills/usage failed: 503 (target_node_id is not connected)")
    );

    renderDetailPage();
    await screen.findByRole("heading", { name: "Core Planner" });
    await user.click(screen.getByRole("button", { name: "Skills" }));
    expect(await screen.findByText(/Refresh failed/i)).toBeInTheDocument();
    expect(screen.queryByText(/Gateway offline/i)).not.toBeInTheDocument();
  });

  it("opens the canonical direct chat for the current agent", async () => {
    const user = userEvent.setup();

    // The canonical list cache belongs to the desktop rail. Its snapshot may lag
    // behind the detail draft and must not create a second query or name the chat.
    apiMocks.listAgentSummariesMock.mockResolvedValue([
      {
        agent_id: "agent-core-1",
        display_name: "Stale Summary Name",
        owner_id: "owner-1",
        description: "",
        profile_version: 1,
        default_model: null,
        workspace_root: "",
        workspace_is_default: false
      }
    ]);

    apiMocks.getAgentDetailStateMock.mockResolvedValue({
      config: {
        agent_id: "agent-core-1",
        owner_id: "owner-1",
        display_name: "Core Planner",
        description: "Milestone execution coordinator",
        skills: ["tdd-execution-worker"],
        tool_allowlist: ["read"],
        collaboration_scope: "team",
        default_model: "codex_oauth:gpt-5.5",
        workspace_root: "/tmp/agent-core-1",
        workspace_is_default: false,
        profile_version: 12,
        node_id: "node-1",
        node_name: "MacBook",
        node_status: "online",
        bound_nodes: ["node-1"],
        updated_at: "2026-03-13T10:00:00Z"
      },
      capabilities: {
        node_id: "node-1",
        node_name: "MacBook",
        node_status: "online",
        capabilities_updated_at: "2026-03-13T10:00:00Z",
        skills: [{ name: "tdd-execution-worker", description: "Execute TDD tasks" }],
        tools: [{ name: "read", description: "Read files" }],
        model_options: [{ name: "codex_oauth:gpt-5.5", provider: "openai_compat" }, { name: "kimiCoding:K2.6", provider: "anthropic" }],
        platform_default_model: "codex_oauth:gpt-5.5",
      },
      ready: true, liveCapabilities: true, pendingOperation: null,
      display: {source: "current", captured_at: null, data: null, error: null},
      owningNode: {
        node_id: "node-1",
        node_name: "MacBook",
        status: "online",
        last_heartbeat_at: "2026-03-13T10:00:00Z",
        agent_count: 1,
        version: "1.0.0"
      }
    });
    apiMocks.updateAgentConfigMock.mockResolvedValue(undefined);
    apiMocks.listAgentsMock.mockResolvedValue([
      { agent_id: "agent-core-1", display_name: "Core Planner", user_id: "user-agent-core-1" }
    ]);
    apiMocks.createConversationMock.mockResolvedValue({ id: "conv-agent-core-1" });

    renderDetailPage();

    expect(await screen.findByRole("heading", { name: "Core Planner" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Identity" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Instructions & behavior" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Capabilities" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Workspace & Runtime" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Open chat/i })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Open chat/i }));

    await waitFor(() => {
      expect(apiMocks.createConversationMock).toHaveBeenCalledWith({
        title: "Core Planner",
        type: "direct", participants: [{ type: "agent", id: "agent-core-1" }]
      });
    });
    await waitFor(() => {
      expect(apiMocks.navigateMock).toHaveBeenCalledWith("/chat/conv-agent-core-1");
    });
  });

  it("labels each model option with its provider", async () => {
    apiMocks.getAgentDetailStateMock.mockResolvedValue({
      config: {
        agent_id: "agent-core-1",
        owner_id: "owner-1",
        display_name: "Core Planner",
        description: "",
        skills: [],
        tool_allowlist: [],
        collaboration_scope: "team",
        default_model: "codex_oauth:gpt-5.5",
        workspace_root: "/tmp/agent-core-1",
        workspace_is_default: false,
        profile_version: 1,
        node_id: "node-1",
        node_name: "MacBook",
        node_status: "online",
        bound_nodes: ["node-1"],
        updated_at: "2026-03-13T10:00:00Z"
      },
      capabilities: {
        node_id: "node-1",
        node_name: "MacBook",
        node_status: "online",
        capabilities_updated_at: "2026-03-13T10:00:00Z",
        skills: [],
        tools: [],
        model_options: [
          { name: "codex_oauth:gpt-5.5", provider: "openai_compat" },
          { name: "kimiCoding:K2.6", provider: "anthropic" }
        ],
        platform_default_model: "kimiCoding:K2.6",
      },
      ready: true, liveCapabilities: true, pendingOperation: null,
      display: {source: "current", captured_at: null, data: null, error: null},
      owningNode: {
        node_id: "node-1",
        node_name: "MacBook",
        status: "online",
        last_heartbeat_at: "2026-03-13T10:00:00Z",
        agent_count: 1,
        version: "1.0.0"
      }
    });
    apiMocks.listAgentsMock.mockResolvedValue([
      { agent_id: "agent-core-1", display_name: "Core Planner", user_id: "user-agent-core-1" }
    ]);

    renderDetailPage();

    const select = (await screen.findByLabelText(/model/i)) as HTMLSelectElement;
    const optionText = Array.from(select.querySelectorAll("option")).map((o) => o.textContent ?? "");
    // gpt model labelled openai_compat; kimi (also platform default) labelled anthropic.
    expect(optionText.some((txt) => txt.includes("codex_oauth:gpt-5.5") && txt.includes("openai_compat"))).toBe(true);
    expect(optionText.some((txt) => txt.includes("kimiCoding:K2.6") && txt.includes("anthropic"))).toBe(true);
  });

  it("invalidates the canonical chat conversations cache before navigating to a new direct chat", async () => {
    const user = userEvent.setup();

    apiMocks.getAgentDetailStateMock.mockResolvedValue({
      config: {
        agent_id: "agent-core-1",
        owner_id: "owner-1",
        display_name: "Core Planner",
        description: "",
        skills: [],
        tool_allowlist: [],
        collaboration_scope: "team",
        default_model: null,
        workspace_root: "/tmp",
        workspace_is_default: false,
        profile_version: 1,
        node_id: "node-1",
        node_name: "MacBook",
        node_status: "online",
        bound_nodes: ["node-1"],
        updated_at: "2026-03-13T10:00:00Z"
      },
      capabilities: {
        node_id: "node-1",
        node_name: "MacBook",
        node_status: "online",
        capabilities_updated_at: "2026-03-13T10:00:00Z",
        skills: [],
        tools: [],
        model_options: [],
        platform_default_model: null,
      },
      ready: true, liveCapabilities: true, pendingOperation: null,
      display: {source: "current", captured_at: null, data: null, error: null},
      owningNode: null
    });
    apiMocks.listAgentsMock.mockResolvedValue([
      { agent_id: "agent-core-1", display_name: "Core Planner", user_id: "user-agent-core-1" }
    ]);
    apiMocks.createConversationMock.mockResolvedValue({ id: "conv-x" });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <AgentDetailPage />
        </MemoryRouter>
      </QueryClientProvider>
    );

    await screen.findByRole("heading", { name: "Core Planner" });
    await user.click(screen.getByRole("button", { name: /Open chat/i }));

    await waitFor(() => {
      const calls = invalidateSpy.mock.calls.map((c) => JSON.stringify(c[0]));
      const hitCanonical = calls.some((s) => s.includes(`"chat"`) && s.includes(`"conversations"`));
      expect(hitCanonical, `Expected chat/conversations invalidation; got ${calls.join(" | ")}`).toBe(true);
    });
  });

  it("shows the conversation API error when opening chat fails", async () => {
    const user = userEvent.setup();

    apiMocks.getAgentDetailStateMock.mockResolvedValue({
      config: {
        agent_id: "agent-core-1",
        owner_id: "owner-1",
        display_name: "Core Planner",
        description: "",
        skills: [],
        tool_allowlist: [],
        collaboration_scope: "team",
        default_model: null,
        workspace_root: "/tmp",
        workspace_is_default: false,
        profile_version: 1,
        node_id: "node-1",
        node_name: "MacBook",
        node_status: "online",
        bound_nodes: ["node-1"],
        updated_at: "2026-03-13T10:00:00Z"
      },
      capabilities: {
        node_id: "node-1",
        node_name: "MacBook",
        node_status: "online",
        capabilities_updated_at: "2026-03-13T10:00:00Z",
        skills: [],
        tools: [],
        model_options: [],
        platform_default_model: null,
      },
      ready: true, liveCapabilities: true, pendingOperation: null,
      display: {source: "current", captured_at: null, data: null, error: null},
      owningNode: null
    });
    apiMocks.listAgentsMock.mockResolvedValue([
      { agent_id: "agent-core-1", display_name: "Core Planner", user_id: "user-agent-core-1" }
    ]);
    apiMocks.createConversationMock.mockRejectedValue(
      new Error("POST /im/v1/conversations failed: participant_ids contains unknown users")
    );

    renderDetailPage();

    await screen.findByRole("heading", { name: "Core Planner" });
    await user.click(screen.getByRole("button", { name: /Open chat/i }));

    const errorBanner = await screen.findByTestId("open-chat-error");
    expect(errorBanner.textContent).toContain("participant_ids contains unknown users");
    expect(apiMocks.navigateMock).not.toHaveBeenCalled();
  });

  it("keeps fallbacks collapsed on the default model label row", async () => {
    const user = userEvent.setup();
    apiMocks.getAgentSkillsUsageMock.mockResolvedValue(makeSkillsUsage());
    apiMocks.getAgentDetailStateMock.mockResolvedValue({
      ...makeDashboardDetailState(),
      config: {
        ...makeDashboardDetailState().config,
        default_model: "primary",
        model_fallbacks: ["backup"],
      },
      capabilities: {
        ...makeDashboardDetailState().capabilities,
        model_options: [
          { name: "primary", provider: "p1" },
          { name: "backup", provider: "p2" },
          { name: "third", provider: "p3" },
        ],
      },
    });

    renderDetailPage();
    const toggle = await screen.findByRole("button", { name: /Fallbacks 1/i });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: /\+ Add fallback/i })).toBeNull();

    await user.click(toggle);
    expect(await screen.findByRole("button", { name: /\+ Add fallback/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /\+ Add fallback/i }));
    expect(screen.getByLabelText("Fallback 2")).toBeInTheDocument();
  });

  it("saves empty model_fallbacks after the last backup is removed", async () => {
    const user = userEvent.setup();
    apiMocks.getAgentSkillsUsageMock.mockResolvedValue(makeSkillsUsage());
    apiMocks.getAgentDetailStateMock.mockResolvedValue({
      ...makeDashboardDetailState(),
      config: {
        ...makeDashboardDetailState().config,
        default_model: "primary",
        model_fallbacks: ["backup"],
      },
      capabilities: {
        ...makeDashboardDetailState().capabilities,
        model_options: [
          { name: "primary", provider: "p1" },
          { name: "backup", provider: "p2" },
        ],
      },
    });
    apiMocks.updateAgentConfigMock.mockResolvedValue({
      ...makeDashboardDetailState().config,
      default_model: "primary",
      model_fallbacks: [],
      profile_version: 2,
    });

    renderDetailPage();
    const toggle = await screen.findByRole("button", { name: /Fallbacks 1/i });
    await user.click(toggle);
    await user.click(await screen.findByRole("button", { name: /^Remove$/i }));
    await user.click(screen.getByRole("button", { name: /Hide fallbacks/i }));
    expect(await screen.findByRole("button", { name: /Fallbacks unset/i })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Save Agent/i }));
    await waitFor(() => {
      expect(apiMocks.updateAgentConfigMock).toHaveBeenCalled();
    });
    const patchBody = apiMocks.updateAgentConfigMock.mock.calls.at(-1)?.[1] as {
      model_fallbacks?: string[];
    };
    expect(patchBody.model_fallbacks).toEqual([]);
  });
});

describe("agent behavior settings", () => {
  function makeDetailState(
    overrides: {
      features?: Array<{ key: string; label_i18n: string; help_i18n: string; default_on: boolean; available: boolean; requires: { features: string[]; tools: string[]; skills: string[] } }>;
      configFeatures?: Record<string, boolean>;
    } = {}
  ) {
    return {
      config: {
        agent_id: "agent-core-1",
        owner_id: "owner-1",
        display_name: "Core Planner",
        description: "",
        features: overrides.configFeatures ?? {},
        skills: [],
        tool_allowlist: overrides.features?.flatMap((f) => f.requires.tools) ?? [],
        collaboration_scope: "team" as const,
        default_model: null,
        workspace_root: "/tmp",
        workspace_is_default: false,
        profile_version: 1,
        node_id: "node-1",
        node_name: "MacBook",
        node_status: "online",
        updated_at: "2026-03-13T10:00:00Z"
      },
      capabilities: {
        node_id: "node-1",
        node_name: "MacBook",
        node_status: "online",
        capabilities_updated_at: "2026-03-13T10:00:00Z",
        skills: [],
        tools: [{ name: "memory", description: "Memory tool" }, ...Array.from(new Set((overrides.features ?? []).flatMap(f => f.requires.tools))).filter(name => name !== "memory").map(name => ({name, description: "Required feature tool"}))],
        model_options: [],
        platform_default_model: null,
        features: overrides.features ?? [
          { key: "memory_curation", label_i18n: "记忆自进化", help_i18n: "让 agent 主动把偏好/事实写入长期记忆", default_on: true, available: true, requires: { features: [], tools: ["memory"], skills: [] } },
          { key: "skill_creation", label_i18n: "技能自进化", help_i18n: "复杂任务后自动沉淀/修补 skill", default_on: true, available: false, requires: { features: [], tools: ["skill_manage"], skills: [] } }
        ]
      },
      ready: true, liveCapabilities: true, pendingOperation: null,
      display: {source: "current", captured_at: null, data: null, error: null},
      owningNode: null
    };
  }

  beforeEach(() => {
    apiMocks.listAgentSummariesMock.mockResolvedValue([
      { agent_id: "agent-core-1", display_name: "Core Planner", owner_id: "owner-1", description: "", profile_version: 1, default_model: null, workspace_root: "", workspace_is_default: false }
    ]);
    apiMocks.listAgentsMock.mockResolvedValue([]);
  });

  it("defaults Intelligent UI on and saves an explicit off choice", async () => {
    const user = userEvent.setup();
    const state = makeDetailState({features: [{key: "intelligent_ui", label_i18n: "feature.intelligent_ui.label", help_i18n: "feature.intelligent_ui.help", default_on: true, available: true, requires: { features: [], tools: ["send_message"], skills: [] }}]});
    apiMocks.getAgentDetailStateMock.mockResolvedValue(state);
    apiMocks.updateAgentConfigMock.mockImplementation(async () => {
      const config = {...state.config, features: {intelligent_ui: false}};
      apiMocks.getAgentDetailStateMock.mockResolvedValue({...state, config});
      return config;
    });
    renderDetailPage();
    const toggle = await screen.findByRole("checkbox", {name: /Intelligent UI/i});
    expect(toggle).toBeChecked();
    await user.click(toggle);
    await user.click(screen.getByRole("button", {name: /Save Agent/i}));
    await waitFor(() => expect(apiMocks.updateAgentConfigMock).toHaveBeenCalledWith("agent-core-1", expect.objectContaining({features: {intelligent_ui: false}})));
    expect(toggle).not.toBeChecked();
  });

  it("saves Dreaming off while keeping independently selected foreground tools", async () => {
    const user = userEvent.setup();
    const tools = ["read","write","edit","memory_maintenance"];
    const state = makeDetailState({features:[{key:"dreaming",label_i18n:"feature.dreaming.label",help_i18n:"feature.dreaming.help",default_on:true,available:true,requires:{features:[],tools:[],skills:[]}}],configFeatures:{dreaming:true}});
    state.config.tool_allowlist = tools;
    state.capabilities.tools = tools.map(name => ({name, description: "Independent foreground tool"}));
    apiMocks.getAgentDetailStateMock.mockResolvedValue(state);
    apiMocks.updateAgentConfigMock.mockImplementation(async () => {
      const config = {...state.config,features:{dreaming:false}};
      apiMocks.getAgentDetailStateMock.mockResolvedValue({...state,config});
      return config;
    });
    renderDetailPage();
    const toggle = await screen.findByRole("checkbox",{name:/Dreaming/i});
    expect(toggle).toBeChecked();
    expect(screen.getByText(/When off, existing memories remain readable/i)).toBeInTheDocument();
    expect(screen.queryByRole("checkbox",{name:/Memory Curation|Skill Creation/i})).not.toBeInTheDocument();
    await user.click(toggle);
    await user.click(screen.getByRole("button",{name:/Save Agent/i}));
    await waitFor(() => expect(apiMocks.updateAgentConfigMock).toHaveBeenCalledWith("agent-core-1",expect.objectContaining({features:{dreaming:false},tool_allowlist:tools})));
  });

  it("saves role and configuration together while keeping role out of the config payload and preview", async () => {
    const user = userEvent.setup();
    const state = makeDetailState();
    const originalUser = useAuthStore.getState().user;
    useAuthStore.setState({ user: { id: "owner-1", username: "owner" } as never });
    apiMocks.getAgentDetailStateMock.mockResolvedValue(state);
    apiMocks.getAgentRoleMock.mockResolvedValue({content: "Original role", version: "v1"});
    apiMocks.saveAgentRoleMock.mockResolvedValue({content: "Edited role", version: "v2"});
    apiMocks.updateAgentConfigMock.mockResolvedValue({...state.config, description: "New description", profile_version: 2});
    renderDetailPage();
    const role = await screen.findByLabelText("Role agreement");
    expect(screen.queryByLabelText(/Custom Instructions/i)).not.toBeInTheDocument();
    await user.clear(role);
    await user.type(role, "Edited role");
    await user.clear(screen.getByLabelText("Description"));
    await user.type(screen.getByLabelText("Description"), "New description");
    await user.click(screen.getByRole("button", {name: /Save Agent/i}));
    await waitFor(() => expect(apiMocks.updateAgentConfigMock).toHaveBeenCalled());
    const config = apiMocks.updateAgentConfigMock.mock.calls.at(-1)![1];
    expect(config).not.toHaveProperty("custom_prompt");
    expect(config).not.toHaveProperty("initial_role");
    expect(config).not.toHaveProperty("role");
    expect(apiMocks.saveAgentRoleMock).toHaveBeenCalledWith("agent-core-1", {content: "Edited role", version: "v1"});
    expect(screen.queryByRole("button", {name: "Save role agreement"})).not.toBeInTheDocument();
    expect(role).toHaveValue("Edited role");
    await user.click(screen.getByRole("button", {name: /Preview stable system prompt/i}));
    await waitFor(() => expect(apiMocks.promptPreviewMock).toHaveBeenCalled());
    const preview = apiMocks.promptPreviewMock.mock.calls.at(-1)![1];
    expect(preview).not.toHaveProperty("custom_prompt");
    expect(preview).not.toHaveProperty("initial_role");
    expect(apiMocks.saveAgentRoleMock).toHaveBeenCalledTimes(1);
    expect(apiMocks.updateAgentConfigMock).toHaveBeenCalledTimes(1);
    act(() => useAuthStore.setState({user: originalUser}));
  });

  it("does not offer to discard and switch agents while a combined save is running", async () => {
    const user = userEvent.setup();
    const state = makeDetailState();
    const originalUser = useAuthStore.getState().user;
    useAuthStore.setState({user: {id: "owner-1", username: "owner"} as never});
    apiMocks.getAgentDetailStateMock.mockResolvedValue(state);
    let finishRole!: (value: {content: string; version: string}) => void;
    apiMocks.saveAgentRoleMock.mockImplementation(() => new Promise(resolve => { finishRole = resolve; }));
    apiMocks.updateAgentConfigMock.mockResolvedValue({...state.config, description: "Edited description", profile_version: 2});
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
    client.setQueryData(["personal-agent", "owner-1"], {binding: {agent_id: "my-pa", display_name: "My assistant", status: "active"}, creation: null});
    const view = renderDetailPage(client);
    try {
      await user.type(await screen.findByLabelText("Role agreement"), "Edited role");
      await user.clear(screen.getByLabelText("Description"));
      await user.type(screen.getByLabelText("Description"), "Edited description");
      await user.click(screen.getByRole("button", {name: "Save Agent"}));
      await waitFor(() => expect(apiMocks.saveAgentRoleMock).toHaveBeenCalledTimes(1));
      await user.click(screen.getByRole("button", {name: "My assistant"}));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(apiMocks.navigateMock).not.toHaveBeenCalled();
      expect(apiMocks.updateAgentConfigMock).not.toHaveBeenCalled();
      await act(async () => finishRole({content: "Edited role", version: "v2"}));
      await waitFor(() => expect(apiMocks.updateAgentConfigMock).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.getByRole("button", {name: "Save Agent"})).toBeDisabled());
      await user.click(screen.getByRole("button", {name: "My assistant"}));
      expect(apiMocks.navigateMock).toHaveBeenCalledWith("/settings/agents/my-pa");
    } finally { view.unmount(); useAuthStore.setState({user: originalUser}); }
  });

  it("opens the stable prompt preview on demand", async () => {
    apiMocks.getAgentDetailStateMock.mockResolvedValue(makeDetailState());

    renderDetailPage();
    await screen.findByRole("heading", { name: "Core Planner" });

    const previewToggle = screen.getByRole("button", { name: /Preview stable system prompt/i });
    expect(previewToggle).toBeInTheDocument();
    expect(previewToggle.getAttribute("aria-expanded")).toBe("false");

    await userEvent.click(previewToggle);

    expect(previewToggle.getAttribute("aria-expanded")).toBe("true");
  });

});

describe("agent prompt preview", () => {
  const memoryCapFeature = {
    key: "memory_curation",
    label_i18n: "agents.features.memory_curation.label",
    help_i18n: "agents.features.memory_curation.help",
    default_on: true,
    available: true,
    requires: { features: [], tools: ["memory"], skills: [] }
  };

  function makeStateWithMemoryInAllowlist() {
    return {
      config: {
        agent_id: "agent-core-1",
        owner_id: "owner-1",
        display_name: "Mem Agent",
        description: "",
        features: {},
        skills: [],
        tool_allowlist: ["memory"] as string[],
        collaboration_scope: "team" as const,
        default_model: null,
        workspace_root: "/tmp",
        workspace_is_default: false,
        profile_version: 1,
        node_id: "node-1",
        node_name: "MacBook",
        node_status: "online",
        updated_at: "2026-03-13T10:00:00Z"
      },
      capabilities: {
        node_id: "node-1",
        node_name: "MacBook",
        node_status: "online",
        capabilities_updated_at: "2026-03-13T10:00:00Z",
        skills: [],
        tools: [{ name: "memory", description: "Memory tool" }],
        model_options: [],
        platform_default_model: null,
        features: [memoryCapFeature]
      },
      ready: true, liveCapabilities: true, pendingOperation: null,
      display: {source: "current", captured_at: null, data: null, error: null},
      owningNode: null
    };
  }

  function makeStateWithSkillSelection(
    mode: "default_discovery" | "explicit_allowlist" | "explicit_denylist",
    skills: string[],
  ) {
    const state = makeStateWithMemoryInAllowlist();
    return {
      ...state,
      config: {
        ...state.config,
        skills,
        skills_selection_mode: mode,
      },
      capabilities: {
        ...state.capabilities,
        skills: [
          { name: "workspace-skill", description: "Workspace" },
          { name: "shared-skill", description: "Shared" },
        ],
      },
    };
  }

  beforeEach(() => {
    apiMocks.listAgentSummariesMock.mockResolvedValue([
      { agent_id: "agent-core-1", display_name: "Mem Agent", owner_id: "owner-1", description: "", profile_version: 1, default_model: null, workspace_root: "", workspace_is_default: false }
    ]);
    apiMocks.listAgentsMock.mockResolvedValue([]);
  });

  it("keeps disabled skills gray after saving and reopening the config", async () => {
    const user = userEvent.setup();
    const state = makeStateWithSkillSelection("explicit_denylist", ["shared-skill", "hidden-disabled"]);
    apiMocks.getAgentDetailStateMock.mockResolvedValue(state);
    apiMocks.updateAgentConfigMock.mockImplementation(async (_id, next) => {
      const config = { ...state.config, ...next, profile_version: 2 };
      apiMocks.getAgentDetailStateMock.mockResolvedValue({ ...state, config });
      return config;
    });
    const page = renderDetailPage();
    const shared = await screen.findByRole("button", { name: "shared-skill" });
    expect(shared).toHaveAttribute("aria-pressed", "false");
    expect(shared).toHaveClass("bg-[oklch(0.96_0.005_240)]");
    await user.click(screen.getByRole("button", { name: "workspace-skill" }));
    await user.click(screen.getByRole("button", { name: /Save Agent/i }));
    await waitFor(() => expect(apiMocks.updateAgentConfigMock).toHaveBeenCalled());
    expect(apiMocks.updateAgentConfigMock.mock.calls[0][1]).toMatchObject({
      skills: ["shared-skill", "hidden-disabled", "workspace-skill"],
      skills_selection_mode: "explicit_denylist",
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "workspace-skill" })).toHaveAttribute("aria-pressed", "false"));
    page.unmount();
    renderDetailPage();
    expect(await screen.findByRole("button", { name: "shared-skill" })).toHaveClass("bg-[oklch(0.96_0.005_240)]");
    expect(screen.getByRole("button", { name: "workspace-skill" })).toHaveAttribute("aria-pressed", "false");
  });

  it("sends the selected tools to the preview API", async () => {
    const user = userEvent.setup();
    apiMocks.getAgentDetailStateMock.mockResolvedValue(makeStateWithMemoryInAllowlist());
    apiMocks.promptPreviewMock.mockResolvedValue("## Preview\n\nMemory guidance here.");

    renderDetailPage();
    await screen.findByRole("heading", { name: "Mem Agent" });

    const previewToggle = screen.getByRole("button", { name: /Preview stable system prompt/i });
    await user.click(previewToggle);

    await waitFor(() => {
      expect(apiMocks.promptPreviewMock).toHaveBeenCalled();
    });

    const calls = apiMocks.promptPreviewMock.mock.calls;
    const lastCall = calls[calls.length - 1];
    const body = lastCall[1] as { tool_ids?: string[] };
    expect(body.tool_ids).toEqual(["memory"]);
  });

  it.each([
    ["default discovery", "default_discovery", []],
    ["explicit names", "explicit_allowlist", ["shared-skill", "hidden-skill"]],
    ["explicit empty", "explicit_allowlist", []],
    ["disabled names", "explicit_denylist", ["shared-skill", "hidden-disabled"]],
  ] as const)("projects %s into the preview skill ids", async (_case, mode, skills) => {
    const user = userEvent.setup();
    apiMocks.getAgentDetailStateMock.mockResolvedValue(
      makeStateWithSkillSelection(mode, [...skills]),
    );
    apiMocks.promptPreviewMock.mockResolvedValue("## Preview");

    renderDetailPage();
    await screen.findByRole("heading", { name: "Mem Agent" });
    await user.click(
      screen.getByRole("button", { name: /Preview stable system prompt/i }),
    );

    await waitFor(() => expect(apiMocks.promptPreviewMock).toHaveBeenCalled());
    const lastCall = apiMocks.promptPreviewMock.mock.calls.at(-1);
    const body = lastCall?.[1] as { skill_ids?: string[]; skills_selection_mode?: string };
    expect(body.skill_ids).toEqual([...skills]);
    expect(body.skills_selection_mode).toBe(mode);
  });
});

describe("feature tool linkage with an empty allowlist", () => {
  function makeFeatureToggleConfig(overrides: Partial<{
    agent_id: string; display_name: string; tool_allowlist: string[]
  }> = {}) {
    return {
      agent_id: overrides.agent_id ?? "bugfix-cron-1",
      owner_id: "owner-1",
      display_name: overrides.display_name ?? "Bugfix Agent",
      description: "",
      features: {} as Record<string, boolean>,
      skills: [] as string[],
      tool_allowlist: overrides.tool_allowlist ?? ([] as string[]),
      collaboration_scope: "team" as const,
      default_model: null,
      workspace_root: "/tmp",
      workspace_is_default: false,
      profile_version: 1,
      node_id: "node-1",
      node_name: "MacBook",
      node_status: "online" as const,
      updated_at: "2026-03-13T10:00:00Z"
    };
  }

  it("adds only the required tool when enabling a tool-backed feature", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    const baseConfig = makeFeatureToggleConfig({ agent_id: "bugfix-cron-1", display_name: "Cron Agent" });
    const state = {
      config: baseConfig,
      capabilities: {
        node_id: "node-1",
        node_name: "MacBook",
        node_status: "online",
        capabilities_updated_at: "2026-03-13T10:00:00Z",
        skills: [],
        tools: [
          { name: "read", description: "Read tool", default_on: true },
          { name: "bash", description: "Bash tool", default_on: true },
          { name: "cron_tool", description: "Cron tool", default_on: false }
        ],
        model_options: [],
        platform_default_model: null,
        features: [
          {
            key: "cron_scheduling",
            label_i18n: "agents.features.cron_scheduling.label",
            help_i18n: "agents.features.cron_scheduling.help",
            default_on: false,
            available: true,
            requires: { features: [], tools: ["cron_tool"], skills: [] }
          }
        ]
      },
      ready: true, liveCapabilities: true, pendingOperation: null,
      display: {source: "current", captured_at: null, data: null, error: null},
      owningNode: null
    };

    apiMocks.getAgentDetailStateMock.mockResolvedValue(state);
    apiMocks.listAgentCronJobsMock.mockResolvedValue([]);
    apiMocks.listAgentSummariesMock.mockResolvedValue([
      { agent_id: "bugfix-cron-1", display_name: "Cron Agent", owner_id: "owner-1", description: "", profile_version: 1, default_model: null, workspace_root: "", workspace_is_default: false }
    ]);
    apiMocks.listAgentsMock.mockResolvedValue([]);
    apiMocks.updateAgentConfigMock.mockResolvedValue(baseConfig);

    renderDetailPage(queryClient);
    await screen.findByRole("heading", { name: "Cron Agent" });

    const cronCheckbox = document.querySelector<HTMLInputElement>(
      '[data-feature-key="cron_scheduling"]'
    );
    expect(cronCheckbox, "cron_scheduling checkbox 应存在").not.toBeNull();
    await user.click(cronCheckbox!);

    const saveBtn = document.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(saveBtn, "submit 按钮应存在").not.toBeNull();
    await user.click(saveBtn!);

    await waitFor(() => {
      expect(apiMocks.updateAgentConfigMock).toHaveBeenCalled();
    });

    const calls = apiMocks.updateAgentConfigMock.mock.calls;
    const lastCall = calls[calls.length - 1];
    const patchBody = lastCall[1] as { tool_allowlist?: string[] };

    expect(patchBody.tool_allowlist).toEqual(["cron_tool"]);
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["chat"],
    });
  });

  it("does not add default tools for a feature without a tool requirement", async () => {
    const user = userEvent.setup();

    const baseConfig = makeFeatureToggleConfig({ agent_id: "bugfix-hb-1", display_name: "HB Agent" });
    const state = {
      config: baseConfig,
      capabilities: {
        node_id: "node-1",
        node_name: "MacBook",
        node_status: "online",
        capabilities_updated_at: "2026-03-13T10:00:00Z",
        skills: [],
        tools: [
          { name: "read", description: "Read tool", default_on: true },
          { name: "bash", description: "Bash tool", default_on: true }
        ],
        model_options: [],
        platform_default_model: null,
        features: [
          {
            key: "heartbeat",
            label_i18n: "agents.features.heartbeat.label",
            help_i18n: "agents.features.heartbeat.help",
            default_on: false,
            available: true,
            requires: { features: [], tools: [], skills: [] }
          }
        ]
      },
      ready: true, liveCapabilities: true, pendingOperation: null,
      display: {source: "current", captured_at: null, data: null, error: null},
      owningNode: null
    };

    apiMocks.getAgentDetailStateMock.mockResolvedValue(state);
    apiMocks.listAgentCronJobsMock.mockResolvedValue([]);
    apiMocks.getAgentHeartbeatMdMock.mockResolvedValue({ content: "" });
    apiMocks.listAgentSummariesMock.mockResolvedValue([
      { agent_id: "bugfix-hb-1", display_name: "HB Agent", owner_id: "owner-1", description: "", profile_version: 1, default_model: null, workspace_root: "", workspace_is_default: false }
    ]);
    apiMocks.listAgentsMock.mockResolvedValue([]);
    apiMocks.updateAgentConfigMock.mockResolvedValue(baseConfig);

    renderDetailPage();
    await screen.findByRole("heading", { name: "HB Agent" });

    const hbCheckbox = document.querySelector<HTMLInputElement>(
      '[data-feature-key="heartbeat"]'
    );
    expect(hbCheckbox, "heartbeat checkbox 应存在").not.toBeNull();
    await user.click(hbCheckbox!);

    const saveBtn = document.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(saveBtn, "submit 按钮应存在").not.toBeNull();
    await user.click(saveBtn!);

    await waitFor(() => {
      expect(apiMocks.updateAgentConfigMock).toHaveBeenCalled();
    });

    const calls = apiMocks.updateAgentConfigMock.mock.calls;
    const lastCall = calls[calls.length - 1];
    const patchBody = lastCall[1] as { tool_allowlist?: string[] };

    expect(
      patchBody.tool_allowlist,
      "heartbeat 无工具依赖，tool_allowlist 应保持为空"
    ).toEqual([]);
  });
});

describe("explicit empty tool allowlist", () => {
  function makeClearConfig(toolAllowlist: string[], profileVersion: number) {
    return {
      agent_id: "agent-core-1",
      owner_id: "owner-1",
      display_name: "Core Planner",
      description: "",
      skills: [] as string[],
      tool_allowlist: toolAllowlist,
      collaboration_scope: "team" as const,
      default_model: null,
      workspace_root: "/tmp/agent-core-1",
      workspace_is_default: false,
      profile_version: profileVersion,
      node_id: "node-1",
      node_name: "MacBook",
      node_status: "online",
      updated_at: "2026-07-17T10:00:00Z",
      features: {}
    };
  }

  function makeClearState(toolAllowlist: string[], profileVersion: number) {
    return {
      config: makeClearConfig(toolAllowlist, profileVersion),
      capabilities: {
        node_id: "node-1",
        node_name: "MacBook",
        node_status: "online",
        capabilities_updated_at: "2026-07-17T10:00:00Z",
        skills: [],
        tools: [
          { name: "read", description: "Read tool", default_on: true },
          { name: "write", description: "Write tool", default_on: true },
          { name: "edit", description: "Edit tool", default_on: true }
        ],
        model_options: [],
        platform_default_model: null,
        features: []
      },
      ready: true, liveCapabilities: true, pendingOperation: null,
      display: {source: "current", captured_at: null, data: null, error: null},
      owningNode: null
    };
  }

  function pill(name: string) {
    return document.querySelector<HTMLButtonElement>(
      `[data-testid="pill-selector-tools"] [data-pill-name="${name}"]`
    );
  }

  it("persists an empty tool selection after refetch", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    apiMocks.getAgentDetailStateMock.mockResolvedValue(makeClearState(["read", "write"], 1));
    apiMocks.updateAgentConfigMock.mockResolvedValue(makeClearConfig([], 2));

    renderDetailPage(queryClient);
    await screen.findByRole("heading", { name: "Core Planner" });
    await user.click(screen.getByTestId("pill-selector-tools-toggle"));

    await waitFor(() => {
      expect(pill("read")?.getAttribute("aria-pressed")).toBe("true");
    });
    expect(pill("write")?.getAttribute("aria-pressed")).toBe("true");

    // 显式取消所有选中的 tool pill。
    for (const name of ["read", "write"]) {
      await user.click(pill(name)!);
    }
    await waitFor(() => {
      expect(pill("read")?.getAttribute("aria-pressed")).toBe("false");
    });
    expect(pill("write")?.getAttribute("aria-pressed")).toBe("false");

    // 保存。
    await user.click(screen.getByRole("button", { name: /Save Agent/i }));

    await waitFor(() => {
      expect(apiMocks.updateAgentConfigMock).toHaveBeenCalled();
    });

    const calls = apiMocks.updateAgentConfigMock.mock.calls;
    const patchBody = calls[calls.length - 1][1] as { tool_allowlist?: string[] };
    expect(patchBody.tool_allowlist).toEqual([]);

    // 模拟 refetch 返回空名单后重渲染，断言所有 pill 未选中（不回弹 default_on）。
    apiMocks.getAgentDetailStateMock.mockResolvedValue(makeClearState([], 2));
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ["settings", "agents", "agent-core-1", "detail-state"] });
    });

    await waitFor(() => {
      expect(pill("read")?.getAttribute("aria-pressed")).toBe("false");
    });
    expect(pill("write")?.getAttribute("aria-pressed")).toBe("false");
    expect(pill("edit")?.getAttribute("aria-pressed")).toBe("false");
  });

  it("offers 3-tier scope for ordinary Global Agents, omits project for PA, and requires confirmation before widening from owner_only", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const privState = {
      ...makeClearState([], 1),
      config: { ...makeClearConfig([], 1), collaboration_scope: "owner_only" as const, work_mode: "global" as const },
    };
    apiMocks.getAgentDetailStateMock.mockResolvedValue(privState);
    apiMocks.updateAgentConfigMock.mockResolvedValue({
      ...privState.config,
      collaboration_scope: "project",
      profile_version: 2,
    });

    renderDetailPage(queryClient);
    await screen.findByRole("heading", { name: "Core Planner" });

    const scopeSelect = screen.getByLabelText(/Collaboration scope/i) as HTMLSelectElement;
    expect(Array.from(scopeSelect.options).map(o => o.value)).toEqual(["team", "project", "owner_only"]);

    await user.selectOptions(scopeSelect, "project");
    await user.click(screen.getByRole("button", { name: /Save Agent/i }));

    // Save must pause at the scope-widen confirmation modal before firing PATCH.
    expect(apiMocks.updateAgentConfigMock).not.toHaveBeenCalled();
    expect(screen.getByText(/Confirm widening collaboration scope/i)).toBeTruthy();
    expect(screen.getByText(/full Global Work and trajectories/i)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Confirm and save/i }));
    await waitFor(() => {
      expect(apiMocks.updateAgentConfigMock).toHaveBeenCalledWith(
        "agent-core-1",
        expect.objectContaining({
          collaboration_scope: "project",
          confirm_scope_widen: true,
        }),
      );
    });
  });
});
