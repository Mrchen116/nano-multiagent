import { createMemoryRouter } from "react-router-dom";
import {lifecycleFixture} from "../../../test/lifecycle-fixture";
import { createTestQueryClient, withDataRouter, withMemoryDataRouter } from "../../../test/query-providers";
import { useAuthStore } from '../../auth/auth-store';
vi.mock("../../../realtime/user-stream", () => ({subscribeUserStream: () => () => undefined}));
import { QueryClient } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
  verify: vi.fn(),
  restart: vi.fn(),
  getAgentDetailStateMock: vi.fn(),
  isMobileMock: vi.fn(() => false),
  updateAgentConfigMock: vi.fn(),
  getAgentRoleMock: vi.fn().mockResolvedValue({content: "", version: null}),
  saveAgentRoleMock: vi.fn(),
  createConversationMock: vi.fn(),
  listAgentsMock: vi.fn(),
  listAgentSummariesMock: vi.fn(),
  listNodesMock: vi.fn(),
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
  verifyRuntime: apiMocks.verify,
  restartRuntime: apiMocks.restart,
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

import { AgentConfigRequestError } from "./im-agent-config-api";
import { AgentDetailPage } from "./agent-detail-page";
import { setLanguage } from "../../../i18n";
import { agentSummary, confirmedSettingsRead, nodeCapabilities, savedAgentConfig } from "../../../test/agent-settings-fixtures";

function renderDetailPage(queryClient?: QueryClient, personal = false) {
  const client =
    queryClient ??
    createTestQueryClient();

  const router = createMemoryRouter([{path: "*", element: <AgentDetailPage personal={personal} />}]);
  return {...render(withDataRouter(client, router)), router};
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
  apiMocks.verify.mockReset().mockResolvedValue({status:"verified",ticket:"ok"});
  apiMocks.restart.mockReset();
  apiMocks.isMobileMock.mockReturnValue(false);
  apiMocks.listAgentChannelsMock.mockResolvedValue([]);
  apiMocks.listNodesMock.mockResolvedValue([]);
  apiMocks.listAgentSummariesMock.mockResolvedValue([
    agentSummary()
  ]);
});

describe("agent detail page", () => {
  function makeDashboardDetailState() {
    return {
      config: savedAgentConfig({ workspace_root: "/tmp/agent-core-1", updated_at: "2026-07-02T10:00:00Z" }),
      capabilities: nodeCapabilities({ capabilities_updated_at: "2026-07-02T10:00:00Z" }),
      ...confirmedSettingsRead({
        node_id: "node-1",
        node_name: "MacBook",
        status: "online",
        last_heartbeat_at: "2026-07-02T10:00:00Z",
        agent_count: 1,
        version: "1.0.0"
      })
    };
  }

  it.each([
    [null, "gpt-5.5", "Engine default (gpt-5.5)"],
    [null, null, "Engine default"],
    ["chosen-model", "gpt-5.5", "chosen-model"],
  ])("shows the saved model selection for an external engine (%s / %s)", async (chosen, fallback, expected) => {
    const detail = makeDashboardDetailState();
    apiMocks.getAgentDetailStateMock.mockResolvedValue({
      ...detail,
      config: {...detail.config, main_runtime:"codex", default_model:chosen},
      capabilities: {...detail.capabilities, main_runtimes: fallback ? [
        {runtime:"codex", default_model:fallback, ready_for_main:true, models:[{id:fallback}]}
      ] : []},
    });
    renderDetailPage();
    await userEvent.click(await screen.findByRole("button",{name:"Overview"}));
    await userEvent.click(screen.getByText("Technical details"));
    expect(screen.getByText(expected!)).toBeVisible();
  });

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
    const client = createTestQueryClient();
    const view = renderDetailPage(client);
    await screen.findByDisplayValue("Core Planner");
    await user.click(screen.getByRole("button", {name: "Channels"}));
    await user.click(await screen.findByRole("button", {name: "Add connection"}));
    await user.click(screen.getByRole("button", {name: /Feishu/}));
    await user.type(screen.getByLabelText("App ID"), "draft-app-id");
    apiMocks.isMobileMock.mockReturnValue(true);
    view.rerender(withMemoryDataRouter(client, <AgentDetailPage />));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByLabelText("App ID")).toHaveValue("draft-app-id");
  });

  it("disables from the top header with lightweight confirmation without saving or replacing the current configuration draft", async () => {
    const original = useAuthStore.getState().user;
    useAuthStore.setState({user: {id: "user-legacy-1", owner_id: "owner-1"} as never});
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
      // Top header uses unified Manage menu and no duplicate stop brake exists at the bottom.
      await userEvent.click(await screen.findByRole("button", {name: "Manage Core Planner"}));
      await userEvent.click(screen.getByRole("button", {name: "Disable assistant"}));
      const dialog = screen.getByRole("dialog");
      expect(dialog).toHaveTextContent("Disable Core Planner?");
      await userEvent.click(screen.getByRole("button", {name: "Confirm disable"}));
      expect(await screen.findByRole("button", {name: "Disabling… Core Planner"})).toBeDisabled();
      expect(name).toHaveValue("Unsaved emergency edit");
      expect(apiMocks.updateAgentConfigMock).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    } finally { view.unmount(); vi.unstubAllGlobals(); useAuthStore.setState({user:original}); }
  });

  it("keeps the permanent deletion action visible across disabled and enabled states", async () => {
    const original = useAuthStore.getState().user;
    useAuthStore.setState({user: {id: "owner-1"} as never});
    let lifecycle = lifecycleFixture("agent-core-1",{desired:"disabled",observed:"disabled",revision:2,applied_revision:2});
    vi.stubGlobal("fetch", vi.fn(async (url, init) => {
      if (String(url).endsWith("/lifecycle")) {
        if (init?.method === "PUT") lifecycle = {...lifecycle, desired: "enabled", observed: "enabled", revision: 3, applied_revision: 3};
        return Response.json(lifecycle);
      }
      if (String(url).endsWith("/deletion")) {
        return Response.json({
          agent_id: "agent-core-1",
          eligible: true,
          requires_stop: lifecycle.desired === "enabled",
          revision: lifecycle.revision,
          profile_version: 1,
        });
      }
      return Response.json({binding: null, creation: null});
    }));
    apiMocks.getAgentDetailStateMock.mockResolvedValue(makeDashboardDetailState());
    const view = renderDetailPage();
    try {
      const deleteButtons = await screen.findAllByRole("button", {name: "Delete assistant"});
      expect(deleteButtons.length).toBeGreaterThanOrEqual(1);
      await userEvent.click(screen.getByRole("button", {name: "Enable Agent Core Planner"}));
      await screen.findByRole("button", {name: "Manage Core Planner"});
      // Even after re-enabling, the bottom Delete assistant card stays visible and enabled.
      const deleteCard = view.container.querySelector<HTMLElement>('[data-group="delete"]')!;
      expect(within(deleteCard).getByRole("button", {name: "Delete assistant"})).toBeVisible();
    } finally { view.unmount(); vi.unstubAllGlobals(); useAuthStore.setState({user: original}); }
  });

  it("protects an edited configuration when opening the personal assistant from the rail", async () => {
    const user = userEvent.setup();
    apiMocks.getAgentDetailStateMock.mockResolvedValue(makeDashboardDetailState());
    const client = createTestQueryClient();
    client.setQueryData(["personal-agent", undefined], {binding:{agent_id:"my-pa",display_name:"My assistant",status:"active"},creation:null});
    const view = renderDetailPage(client);
    const name = await screen.findByDisplayValue("Core Planner");
    await user.clear(name);
    await user.type(name, "Unsaved name");
    await user.click(screen.getByRole("button", {name:"My assistant"}));
    expect(view.router.state.location.pathname).toBe("/");
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", {name:/Keep editing/i}));
    expect(name).toHaveValue("Unsaved name");
    await user.click(screen.getByRole("button", {name:"My assistant"}));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", {name:/Leave without saving/i}));
    expect(view.router.state.location).toMatchObject({pathname: "/settings/agents/my-pa", search: "?view=overview"});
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
    expect(screen.getByTestId("agent-focused-settings-header")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "概览" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "外部连接" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "对话" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "概览" }));
    expect(screen.getByRole("region", { name: "概览" })).toHaveTextContent("agent-core-1");
    expect(screen.queryByRole("button", { name: "编辑设置" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "设置" }));
    await user.click(screen.getByRole("button", { name: "外部连接" }));
    expect(screen.getByRole("heading", { name: "外部连接" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "概览" }));
    await user.click(screen.getByRole("button", { name: "对话" }));
    expect(screen.getByRole("heading", { name: /相关聊天/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "能力" }));
    await user.click(screen.getByRole("button", { name: "使用统计" }));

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

  it("opens skill statistics from the Access card in Capabilities", async () => {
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
    await user.click(screen.getByRole("button", { name: "Overview" }));
    await user.click(await screen.findByRole("button", { name: "Capabilities" }));
    expect(screen.getByRole("heading", { name: "Capabilities" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Manage skills" }));
    await user.click(screen.getByRole("button", { name: /View skill activity/i }));

    expect(apiMocks.getAgentSkillsUsageMock).toHaveBeenCalledWith("agent-core-1");
    expect(await screen.findByTestId("agent-skills-usage-panel")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Skill activity" })).toHaveAttribute("aria-pressed", "true");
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
    await user.click(screen.getByRole("button", { name: "Overview" }));
    await user.click(await screen.findByRole("button", { name: "Capabilities" }));
    await user.click(screen.getByRole("button", { name: "Skill activity" }));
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
    await user.click(screen.getByRole("button", { name: "Overview" }));
    await user.click(await screen.findByRole("button", { name: "Capabilities" }));
    await user.click(screen.getByRole("button", { name: "Skill activity" }));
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
    await user.click(screen.getByRole("button", { name: "Overview" }));
    await user.click(await screen.findByRole("button", { name: "Capabilities" }));
    await user.click(screen.getByRole("button", { name: "Skill activity" }));
    expect(await screen.findByText(/Refresh failed/i)).toBeInTheDocument();
    expect(screen.queryByText(/Gateway offline/i)).not.toBeInTheDocument();
  });

  it("opens the canonical direct chat for the current agent", async () => {
    const user = userEvent.setup();

    // The canonical list cache belongs to the desktop rail. Its snapshot may lag
    // behind the detail draft and must not create a second query or name the chat.
    apiMocks.listAgentSummariesMock.mockResolvedValue([
      agentSummary({ display_name: "Stale Summary Name" })
    ]);

    apiMocks.getAgentDetailStateMock.mockResolvedValue({
      config: savedAgentConfig({
        description: "Milestone execution coordinator",
        skills: ["tdd-execution-worker"],
        tool_allowlist: ["read"],
        default_model: "codex_oauth:gpt-5.5",
        workspace_root: "/tmp/agent-core-1",
        profile_version: 12,
        bound_nodes: ["node-1"],
      }),
      capabilities: nodeCapabilities({
        skills: [{ name: "tdd-execution-worker", description: "Execute TDD tasks" }],
        tools: [{ name: "read", description: "Read files" }],
        model_options: [{ name: "codex_oauth:gpt-5.5", provider: "openai_compat" }, { name: "kimiCoding:K2.6", provider: "anthropic" }],
        platform_default_model: "codex_oauth:gpt-5.5",
      }),
      ...confirmedSettingsRead({
        node_id: "node-1",
        node_name: "MacBook",
        status: "online",
        last_heartbeat_at: "2026-03-13T10:00:00Z",
        agent_count: 1,
        version: "1.0.0"
      })
    });
    apiMocks.updateAgentConfigMock.mockResolvedValue(undefined);
    apiMocks.listAgentsMock.mockResolvedValue([
      { agent_id: "agent-core-1", display_name: "Core Planner", user_id: "user-agent-core-1" }
    ]);
    apiMocks.createConversationMock.mockResolvedValue({ id: "conv-agent-core-1" });

    const view = renderDetailPage();

    expect(await screen.findByRole("heading", { name: "Core Planner" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Identity" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Instructions & behavior" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", {name:"Capabilities"})).toBeNull();
    expect(screen.getByRole("heading", { name: "Workspace & Runtime" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Message$/i })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Message$/i }));

    await waitFor(() => {
      expect(apiMocks.createConversationMock).toHaveBeenCalledWith({
        title: "Core Planner",
        type: "direct", participants: [{ type: "agent", id: "agent-core-1" }]
      });
    });
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe("/chat/conv-agent-core-1");
    });
  });

  it("labels each model option with its provider", async () => {
    apiMocks.getAgentDetailStateMock.mockResolvedValue({
      config: savedAgentConfig({
        default_model: "codex_oauth:gpt-5.5",
        workspace_root: "/tmp/agent-core-1",
        bound_nodes: ["node-1"],
      }),
      capabilities: nodeCapabilities({
        model_options: [
          { name: "codex_oauth:gpt-5.5", provider: "openai_compat" },
          { name: "kimiCoding:K2.6", provider: "anthropic" }
        ],
        platform_default_model: "kimiCoding:K2.6",
      }),
      ...confirmedSettingsRead({
        node_id: "node-1",
        node_name: "MacBook",
        status: "online",
        last_heartbeat_at: "2026-03-13T10:00:00Z",
        agent_count: 1,
        version: "1.0.0"
      })
    });
    apiMocks.listAgentsMock.mockResolvedValue([
      { agent_id: "agent-core-1", display_name: "Core Planner", user_id: "user-agent-core-1" }
    ]);

    renderDetailPage();

    const select = (await screen.findByLabelText(/model/i)) as HTMLSelectElement;
    const optionText = Array.from(select.querySelectorAll("option")).map((o) => o.textContent ?? "");
    expect(Array.from(select.options, option => option.value)).toEqual(["codex_oauth:gpt-5.5", "kimiCoding:K2.6"]);
    expect(optionText.some((txt) => txt.includes("gpt-5.5") && txt.includes("openai_compat") && !txt.includes("codex_oauth:"))).toBe(true);
    expect(optionText.some((txt) => txt.includes("K2.6") && txt.includes("anthropic") && !txt.includes("kimiCoding:"))).toBe(true);
  });

  it("disambiguates colliding short model names under the same service with raw route IDs while keeping unique models clean (04)", async () => {
    apiMocks.getAgentDetailStateMock.mockResolvedValue({
      config: savedAgentConfig({
        default_model: "providerA:demo-chat",
        workspace_root: "/tmp/agent-core-1",
        bound_nodes: ["node-1"],
      }),
      capabilities: nodeCapabilities({
        model_options: [
          { name: "providerA:demo-chat", provider: "anthropic" },
          { name: "providerB:demo-chat", provider: "anthropic" },
          { name: "codexOAuth:gpt-6.2-sol", provider: "anthropic" },
        ],
        platform_default_model: "providerA:demo-chat",
      }),
      ...confirmedSettingsRead({
        node_id: "node-1",
        node_name: "MacBook",
        status: "online",
        last_heartbeat_at: "2026-03-13T10:00:00Z",
        agent_count: 1,
        version: "1.0.0",
      }),
    });
    apiMocks.listAgentsMock.mockResolvedValue([
      { agent_id: "agent-core-1", display_name: "Core Planner", user_id: "user-agent-core-1" },
    ]);

    renderDetailPage();

    const select = (await screen.findByLabelText(/model/i)) as HTMLSelectElement;
    const optionText = Array.from(select.querySelectorAll("option")).map((o) => o.textContent ?? "");
    expect(Array.from(select.options, option => option.value)).toEqual([
      "providerA:demo-chat",
      "providerB:demo-chat",
      "codexOAuth:gpt-6.2-sol",
    ]);
    expect(optionText[0]).toContain("providerA:demo-chat");
    expect(optionText[1]).toContain("providerB:demo-chat");
    expect(optionText[0]).not.toBe(optionText[1]);
    // Unique non-colliding model stays clean without raw routing prefix
    expect(optionText[2]).toBe("gpt-6.2-sol");
  });

  it("invalidates the canonical chat conversations cache before navigating to a new direct chat", async () => {
    const user = userEvent.setup();

    apiMocks.getAgentDetailStateMock.mockResolvedValue({
      config: savedAgentConfig({ bound_nodes: ["node-1"] }),
      capabilities: nodeCapabilities(),
      ...confirmedSettingsRead()
    });
    apiMocks.listAgentsMock.mockResolvedValue([
      { agent_id: "agent-core-1", display_name: "Core Planner", user_id: "user-agent-core-1" }
    ]);
    apiMocks.createConversationMock.mockResolvedValue({ id: "conv-x" });

    const queryClient = createTestQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    render(withMemoryDataRouter(queryClient, <AgentDetailPage />));

    await screen.findByRole("heading", { name: "Core Planner" });
    await user.click(screen.getByRole("button", { name: /^Message$/i }));

    await waitFor(() => {
      const calls = invalidateSpy.mock.calls.map((c) => JSON.stringify(c[0]));
      const hitCanonical = calls.some((s) => s.includes(`"chat"`) && s.includes(`"conversations"`));
      expect(hitCanonical, `Expected chat/conversations invalidation; got ${calls.join(" | ")}`).toBe(true);
    });
  });

  it("shows the conversation API error when opening chat fails", async () => {
    const user = userEvent.setup();

    apiMocks.getAgentDetailStateMock.mockResolvedValue({
      config: savedAgentConfig({ bound_nodes: ["node-1"] }),
      capabilities: nodeCapabilities(),
      ...confirmedSettingsRead()
    });
    apiMocks.listAgentsMock.mockResolvedValue([
      { agent_id: "agent-core-1", display_name: "Core Planner", user_id: "user-agent-core-1" }
    ]);
    apiMocks.createConversationMock.mockRejectedValue(
      new Error("POST /im/v1/conversations failed: participant_ids contains unknown users")
    );

    const view = renderDetailPage();

    await screen.findByRole("heading", { name: "Core Planner" });
    await user.click(screen.getByRole("button", { name: /^Message$/i }));

    const errorBanner = await screen.findByTestId("open-chat-error");
    expect(errorBanner.textContent).toContain("participant_ids contains unknown users");
    expect(view.router.state.location.pathname).toBe("/");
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
      config: savedAgentConfig({
        features: overrides.configFeatures ?? {},
        tool_allowlist: overrides.features?.flatMap((f) => f.requires.tools) ?? [],
      }),
      capabilities: nodeCapabilities({
        tools: [{ name: "memory", description: "Memory tool" }, ...Array.from(new Set((overrides.features ?? []).flatMap(f => f.requires.tools))).filter(name => name !== "memory").map(name => ({name, description: "Required feature tool"}))],
        features: overrides.features ?? [
          { key: "memory_curation", label_i18n: "记忆自进化", help_i18n: "让 agent 主动把偏好/事实写入长期记忆", default_on: true, available: true, requires: { features: [], tools: ["memory"], skills: [] } },
          { key: "skill_creation", label_i18n: "技能自进化", help_i18n: "复杂任务后自动沉淀/修补 skill", default_on: true, available: false, requires: { features: [], tools: ["skill_manage"], skills: [] } }
        ],
      }),
      ...confirmedSettingsRead()
    };
  }

  beforeEach(() => {
    apiMocks.listAgentSummariesMock.mockResolvedValue([
      agentSummary()
    ]);
    apiMocks.listAgentsMock.mockResolvedValue([]);
  });

  it("keeps an offline PA's feature indeterminate and limits its scope choices", async () => {
    const feature = {
      key: "dreaming", label_i18n: "feature.dreaming.label", help_i18n: "feature.dreaming.help",
      default_on: true, available: false, requires: { features: [], tools: [], skills: [] },
    };
    const state = makeDetailState({ features: [feature] });
    apiMocks.getAgentDetailStateMock.mockResolvedValue({
      ...state,
      config: { ...state.config, node_status: "offline", collaboration_scope: "owner_only" },
      ready: false,
      liveCapabilities: false,
      display: { ...state.display, data: { derived_current: false, features: [{ ...feature, enabled: null }] } },
    });

    renderDetailPage(undefined, true);
    await userEvent.click(await screen.findByRole("button", { name: "Overview" }));
    await userEvent.click(await screen.findByRole("button",{name:"Capabilities"}));
    const toggle = await screen.findByRole("checkbox", { name: /Dreaming/i });
    expect(toggle).toBeDisabled();
    expect(toggle).toBePartiallyChecked();
    expect(toggle).toHaveAccessibleDescription(/State unconfirmed/);
    await userEvent.click(screen.getByRole("button",{name:"Config"}));
    expect(screen.queryByLabelText("Signature")).toBeNull();
    const scope = screen.getByRole("combobox", { name: "Collaboration scope" });
    expect(scope).toBeDisabled();
    expect(scope).toHaveValue("owner_only");
    expect(within(scope).getAllByRole("option").map(option => option.getAttribute("value"))).toEqual(["team", "owner_only"]);
    expect(screen.getByRole("button", { name: /Preview stable system prompt/i })).toBeDisabled();
  });

  it("tests the saved model without applying or restarting and ignores late replies after cancellation", async ({ onTestFinished }) => {
    const original = useAuthStore.getState().user;
    useAuthStore.setState({user: {id: "owner-1"} as never});
    onTestFinished(() => act(() => useAuthStore.setState({user: original})));
    const user = userEvent.setup();
    const state = makeDetailState();
    const runtime = {runtime:"acp:office",display_name:"Office",ready_for_main:true,enabled:true,models:[{id:"chat"}]};
    apiMocks.getAgentDetailStateMock.mockResolvedValue({
      ...state, config:{...state.config, work_mode:"global", main_runtime:"dsh", default_model:"saved"},
      capabilities:{...state.capabilities,main_runtimes:[runtime]},
    });
    let resolve!: (value: unknown) => void;
    apiMocks.verify.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    renderDetailPage();
    await user.click(await screen.findByRole("button", { name: "Test model" }));
    expect(apiMocks.verify).not.toHaveBeenCalled();
    expect(screen.getByText(/small amount of credit/i)).toBeVisible();
    expect(screen.queryByText(/interrupt work in progress/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Start test" }));
    await user.click(await screen.findByRole("button", { name: "Cancel verification" }));
    expect(apiMocks.verify).toHaveBeenLastCalledWith("node-1", {action:"cancel", verification_id:apiMocks.verify.mock.calls[0][1].verification_id});
    await act(async () => resolve({status:"verified", ticket:"stale"}));
    expect(apiMocks.restart).not.toHaveBeenCalled();
    apiMocks.verify.mockRejectedValueOnce(new AgentConfigRequestError({
      status:409, code:"agent_node_offline", detail:"private detail", method:"POST", path:"/runtime-verification",
    }));
    await user.click(screen.getByRole("button", { name: "Start test" }));
    expect(await screen.findByText(/computer is offline/i)).toBeVisible();
    expect(screen.queryByText(/private detail/i)).toBeNull();
    expect(apiMocks.restart).not.toHaveBeenCalled();
    apiMocks.verify.mockResolvedValueOnce({status:"failed",code:"model_not_found"});
    await user.click(screen.getByRole("button", { name: "Start test" }));
    expect(await screen.findByText(/Model not found/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", {name:/anyway/i})).toBeNull();
    apiMocks.verify.mockResolvedValueOnce({status:"timeout",ticket:"slow"});
    await user.click(screen.getByRole("button", { name: "Start test" }));
    expect(await screen.findByText(/Verification timed out/)).toBeVisible();
    expect(screen.queryByRole("button", { name:/anyway/i })).toBeNull();
    const selector = screen.getByTestId("main-runtime-select");
    await user.selectOptions(selector, "acp:office");
    await user.click(screen.getByRole("button", { name: "Start test" }));
    expect(await screen.findByText(/Model test passed/)).toBeVisible();
    expect(apiMocks.verify).toHaveBeenLastCalledWith("node-1", expect.objectContaining({
      action:"verify", main_runtime:"dsh", default_model:"saved",
    }));
    expect(selector).toHaveValue("acp:office");
    expect(apiMocks.restart).not.toHaveBeenCalled();
    expect(apiMocks.updateAgentConfigMock).not.toHaveBeenCalled();
  });

  it("confirms restart separately from testing and keeps drafts and the actual outcome", async ({ onTestFinished }) => {
    const original = useAuthStore.getState().user;
    useAuthStore.setState({user: {id: "owner-1"} as never});
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(lifecycleFixture("agent-core-1"))));
    onTestFinished(() => { vi.unstubAllGlobals(); act(() => useAuthStore.setState({user: original})); });
    const user = userEvent.setup();
    const state = makeDetailState();
    apiMocks.getAgentDetailStateMock.mockResolvedValue({...state, config:{...state.config, work_mode:"global"}});
    renderDetailPage();
    const name = await screen.findByDisplayValue("Core Planner");
    await user.type(name, " draft");
    const openRestart = async () => {
      await user.click(screen.getByRole("button", {name:"Manage Core Planner"}));
      await user.click(screen.getByRole("button", {name:"Restart assistant"}));
    };
    await openRestart();
    expect(screen.getByRole("dialog")).toHaveTextContent(/interrupt/i);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", {name:"Cancel"}));
    expect(apiMocks.restart).not.toHaveBeenCalled();
    let complete!: (value: unknown) => void;
    apiMocks.restart.mockReturnValueOnce(new Promise(done => { complete = done; }));
    await openRestart();
    await user.click(screen.getByRole("button", {name:"Confirm restart"}));
    expect(await screen.findByText("Restarting assistant…")).toBeVisible();
    await user.click(screen.getByRole("button", {name:"Manage Core Planner"}));
    expect(screen.getByRole("button", {name:"Restart assistant"})).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(apiMocks.restart).toHaveBeenCalledExactlyOnceWith("agent-core-1");
    await act(async () => complete({ok:true, resumed:true}));
    expect(await screen.findByText(/requested continuation/i)).toBeVisible();
    for (const [result, message] of [
      [{ok:true, resumed:false}, /no work to resume/i],
      [{ok:false, message:"agent_busy"}, /still working/i],
      [{ok:false, message:"resume_failed"}, /continuation not confirmed/i],
      [new Error("sensitive"), /restart not confirmed/i],
    ] as const) {
      if (result instanceof Error) apiMocks.restart.mockRejectedValueOnce(result);
      else apiMocks.restart.mockResolvedValueOnce(result);
      await openRestart();
      await user.click(screen.getByRole("button", {name:"Confirm restart"}));
      expect(await screen.findByText(message)).toBeVisible();
    }
    expect(name).toHaveValue("Core Planner draft");
    expect(apiMocks.verify).not.toHaveBeenCalled();
    expect(apiMocks.updateAgentConfigMock).not.toHaveBeenCalled();
  });

  it("refreshes the prompt preview with the unsaved execution mode", async () => {
    const user = userEvent.setup();
    const state = makeDetailState();
    apiMocks.getAgentDetailStateMock.mockResolvedValue({...state, config:{...state.config, work_mode:"global", execution_mode:"native"}});
    apiMocks.promptPreviewMock.mockResolvedValue("## Preview");
    renderDetailPage();
    expect(await screen.findByRole("radio", {name:/Native/})).toBeChecked();
    expect(screen.queryByTestId("worker-policy-field")).toBeNull();
    await user.click(screen.getByRole("button", {name:/Preview stable system prompt/i}));
    await waitFor(() => expect(apiMocks.promptPreviewMock.mock.calls.at(-1)?.[1].execution_mode).toBe("native"));
    await user.click(screen.getByRole("radio", {name:/Super/}));
    expect(screen.getByTestId("worker-policy-field")).toBeVisible();
    await waitFor(() => expect(apiMocks.promptPreviewMock.mock.calls.at(-1)?.[1].execution_mode).toBe("super"));
    expect(apiMocks.updateAgentConfigMock).not.toHaveBeenCalled();
  });

  it("keeps a Native draft after a busy rejection and preserves the old Super policy", async () => {
    const user = userEvent.setup();
    const state = makeDetailState();
    const worker_policy = { allowed_runtimes: ["codex"], default_runtime: "codex" };
    apiMocks.getAgentDetailStateMock.mockResolvedValue({...state, capabilities: {...state.capabilities, worker_runtimes:[{runtime:"codex", enabled:false, models:[]}]}, config:{...state.config, work_mode:"global", worker_policy}});
    apiMocks.updateAgentConfigMock.mockRejectedValueOnce(new AgentConfigRequestError({
      detail:"reclaim", code:"agent_busy", method:"PATCH", path:"/config", status:409,
    }));
    renderDetailPage();
    expect(await screen.findByRole("radio", {name:/Super/})).toBeChecked();
    await user.click(screen.getByRole("radio", {name:/Native/}));
    expect(screen.queryByText(/Codex disabled on node/)).toBeNull();
    expect(screen.getByText(/new execution context/i)).toBeVisible();
    await user.click(screen.getByRole("button", {name:/Save Agent/i}));
    expect(await screen.findByText(/reclaim/i)).toBeVisible();
    expect(apiMocks.updateAgentConfigMock).toHaveBeenCalledWith("agent-core-1", expect.objectContaining({execution_mode:"native", worker_policy}));
    expect(screen.getByRole("radio", {name:/Native/})).toBeChecked();
    await user.click(screen.getByRole("radio", {name:/Super/}));
    expect(screen.queryByText(/new execution context/i)).toBeNull();
    expect(await screen.findByText(/Codex disabled on node/)).toBeVisible();
  });

  it("keeps the ACP draft through a failed probe and a declined switch until the node confirms", async () => {
    const user = userEvent.setup();
    const state = makeDetailState();
    const runtime = {runtime:"acp:office",display_name:"Office",ready_for_main:true,enabled:true,models:[{id:"chat"}]};
    const config = {...state.config,work_mode:"global",main_runtime:"dsh"};
    const capabilities = {...state.capabilities,main_runtimes:[runtime],platform_default_model:"old"};
    apiMocks.getAgentDetailStateMock.mockResolvedValue({...state,config,capabilities});
    apiMocks.verify.mockResolvedValueOnce({status:"failed",code:"empty_response"});
    apiMocks.updateAgentConfigMock.mockRejectedValueOnce(new AgentConfigRequestError({
      detail:"busy",code:"agent_busy",method:"PATCH",path:"/config",status:409,
    })).mockRejectedValueOnce(new AgentConfigRequestError({
      detail:"profile_version conflict",method:"PATCH",path:"/config",status:409,
    })).mockImplementationOnce(async () => {
      const next = {...config,main_runtime:"acp:office",profile_version:2};
      apiMocks.getAgentDetailStateMock.mockResolvedValue({...state,config:next,capabilities});
      return next;
    });
    renderDetailPage();
    const selector = await screen.findByTestId("main-runtime-select");
    await user.selectOptions(selector, "acp:office");
    expect(apiMocks.verify).not.toHaveBeenCalled();
    async function save() {
      await user.click(screen.getByRole("button",{name:/Save Agent/i}));
      expect(screen.queryByTestId("runtime-switch-confirm-modal")).not.toBeInTheDocument();
    }
    await save();
    expect(await screen.findByText(/No reply from the model/i)).toBeInTheDocument();
    expect(apiMocks.updateAgentConfigMock).not.toHaveBeenCalled();
    expect(selector).toHaveValue("acp:office");
    await user.click(screen.getByRole("button",{name:"Verify again and save"}));
    expect((await screen.findAllByText(/still using Built-in API · old/i)).length).toBeGreaterThan(0);
    expect(selector).toHaveValue("acp:office");
    await waitFor(() => expect(screen.getByRole("button",{name:/Save Agent/i})).toBeEnabled());
    await save();
    expect(await screen.findByText(/review the latest settings/i)).toBeVisible();
    expect(screen.queryByText(/still using Built-in API/i)).toBeNull();
    await waitFor(() => expect(screen.getByRole("button",{name:/Save Agent/i})).toBeEnabled());
    await save();
    expect(await screen.findByText(/Switched to Office/i)).toBeInTheDocument();
    expect(apiMocks.updateAgentConfigMock).toHaveBeenCalledWith("agent-core-1",expect.objectContaining({
      runtime_verification:{ticket:"ok"},main_runtime:"acp:office",
    }));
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
    await user.click(await screen.findByRole("button", { name: "Overview" }));
    await user.click(await screen.findByRole("button", { name: "Capabilities" }));
    const toggle = await screen.findByRole("checkbox", {name: /Intelligent UI/i});
    expect(toggle).toBeChecked();
    await user.click(toggle);
    expect(screen.queryByRole("button", {name: /Save Agent/i})).toBeNull();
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
    await user.click(await screen.findByRole("button", { name: "Overview" }));
    await user.click(await screen.findByRole("button", { name: "Capabilities" }));
    const toggle = await screen.findByRole("checkbox",{name:/Dreaming/i});
    expect(toggle).toBeChecked();
    expect(toggle).toHaveAccessibleDescription(/still use and organize saved memories when this is off/i);
    expect(screen.queryByRole("checkbox",{name:/Memory Curation|Skill Creation/i})).not.toBeInTheDocument();
    await user.click(toggle);
    expect(screen.queryByRole("button",{name:/Save Agent/i})).toBeNull();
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
    await user.clear(screen.getByLabelText("Signature"));
    await user.type(screen.getByLabelText("Signature"), "New description");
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
    const client = createTestQueryClient();
    client.setQueryData(["personal-agent", "owner-1"], {binding: {agent_id: "my-pa", display_name: "My assistant", status: "active"}, creation: null});
    const view = renderDetailPage(client);
    try {
      await user.type(await screen.findByLabelText("Role agreement"), "Edited role");
      await user.clear(screen.getByLabelText("Signature"));
      await user.type(screen.getByLabelText("Signature"), "Edited description");
      await user.click(screen.getByRole("button", {name: "Save Agent"}));
      await waitFor(() => expect(apiMocks.saveAgentRoleMock).toHaveBeenCalledTimes(1));
      await user.click(screen.getByRole("button", {name: "My assistant"}));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(view.router.state.location.pathname).toBe("/");
      expect(apiMocks.updateAgentConfigMock).not.toHaveBeenCalled();
      await act(async () => finishRole({content: "Edited role", version: "v2"}));
      await waitFor(() => expect(apiMocks.updateAgentConfigMock).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.queryByRole("button", {name: "Save Agent"})).toBeNull());
      await user.click(screen.getByRole("button", {name: "My assistant"}));
      expect(view.router.state.location).toMatchObject({pathname: "/settings/agents/my-pa", search: "?view=overview"});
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
      config: savedAgentConfig({
        display_name: "Mem Agent",
        features: {},
        tool_allowlist: ["memory"] as string[],
      }),
      capabilities: nodeCapabilities({
        tools: [{ name: "memory", description: "Memory tool" }],
        features: [memoryCapFeature],
      }),
      ...confirmedSettingsRead()
    };
  }

  function makeStateWithSkillSelection(
    mode: "explicit_denylist",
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
      agentSummary({ display_name: "Mem Agent" })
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
    await user.click(await screen.findByRole("button", { name: "Overview" }));
    await user.click(await screen.findByRole("button", { name: "Capabilities" }));
    await user.click(screen.getByRole("button",{name:"Manage skills"}));
    const shared = await screen.findByRole("button", { name: "shared-skill" });
    expect(shared).toHaveAttribute("aria-pressed", "false");
    await user.click(screen.getByRole("button", { name: "workspace-skill" }));
    expect(screen.queryByRole("button", { name: /Save Agent/i })).toBeNull();
    await waitFor(() => expect(apiMocks.updateAgentConfigMock).toHaveBeenCalled());
    expect(apiMocks.updateAgentConfigMock.mock.calls[0][1]).toMatchObject({
      skills: ["shared-skill", "hidden-disabled", "workspace-skill"],
      skills_selection_mode: "explicit_denylist",
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "workspace-skill" })).toHaveAttribute("aria-pressed", "false"));
    page.unmount();
    renderDetailPage();
    await user.click(await screen.findByRole("button", { name: "Overview" }));
    await user.click(await screen.findByRole("button", { name: "Capabilities" }));
    await user.click(screen.getByRole("button",{name:"Manage skills"}));
    expect(await screen.findByRole("button", { name: "shared-skill" })).toHaveAttribute("aria-pressed", "false");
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
    ["all enabled (empty denylist)", "explicit_denylist", []],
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
    return savedAgentConfig({
      agent_id: overrides.agent_id ?? "bugfix-cron-1",
      display_name: overrides.display_name ?? "Bugfix Agent",
      features: {} as Record<string, boolean>,
      tool_allowlist: overrides.tool_allowlist ?? ([] as string[]),
    });
  }

  it("adds only the required tool when enabling a tool-backed feature", async () => {
    const user = userEvent.setup();
    const queryClient = createTestQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    const baseConfig = makeFeatureToggleConfig({ agent_id: "bugfix-cron-1", display_name: "Cron Agent" });
    const state = {
      config: baseConfig,
      capabilities: nodeCapabilities({
        tools: [
          { name: "read", description: "Read tool", default_on: true },
          { name: "bash", description: "Bash tool", default_on: true },
          { name: "cron_tool", description: "Cron tool", default_on: false }
        ],
        features: [
          {
            key: "cron_scheduling",
            label_i18n: "agents.features.cron_scheduling.label",
            help_i18n: "agents.features.cron_scheduling.help",
            default_on: false,
            available: true,
            requires: { features: [], tools: ["cron_tool"], skills: [] }
          }
        ],
      }),
      ...confirmedSettingsRead()
    };

    apiMocks.getAgentDetailStateMock.mockResolvedValue(state);
    apiMocks.listAgentCronJobsMock.mockResolvedValue([]);
    apiMocks.listAgentSummariesMock.mockResolvedValue([
      agentSummary({ agent_id: "bugfix-cron-1", display_name: "Cron Agent" })
    ]);
    apiMocks.listAgentsMock.mockResolvedValue([]);
    apiMocks.updateAgentConfigMock.mockResolvedValue(baseConfig);

    renderDetailPage(queryClient);
    await screen.findByRole("heading", { name: "Cron Agent" });

    await user.click(screen.getByRole("button", { name: "Overview" }));
    await user.click(screen.getByRole("button", { name: "Automation" }));
    const cronCheckbox = document.querySelector<HTMLInputElement>(
      '[data-feature-key="cron_scheduling"]'
    );
    expect(cronCheckbox, "cron_scheduling checkbox 应存在").not.toBeNull();
    await user.click(cronCheckbox!);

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
      capabilities: nodeCapabilities({
        tools: [
          { name: "read", description: "Read tool", default_on: true },
          { name: "bash", description: "Bash tool", default_on: true }
        ],
        features: [
          {
            key: "heartbeat",
            label_i18n: "agents.features.heartbeat.label",
            help_i18n: "agents.features.heartbeat.help",
            default_on: false,
            available: true,
            requires: { features: [], tools: [], skills: [] }
          }
        ],
      }),
      ...confirmedSettingsRead()
    };

    apiMocks.getAgentDetailStateMock.mockResolvedValue(state);
    apiMocks.listAgentCronJobsMock.mockResolvedValue([]);
    apiMocks.getAgentHeartbeatMdMock.mockResolvedValue({ content: "" });
    apiMocks.listAgentSummariesMock.mockResolvedValue([
      agentSummary({ agent_id: "bugfix-hb-1", display_name: "HB Agent" })
    ]);
    apiMocks.listAgentsMock.mockResolvedValue([]);
    apiMocks.updateAgentConfigMock.mockResolvedValue(baseConfig);

    renderDetailPage();
    await screen.findByRole("heading", { name: "HB Agent" });

    await user.click(screen.getByRole("button", { name: "Overview" }));
    await user.click(screen.getByRole("button", { name: "Automation" }));
    const hbCheckbox = document.querySelector<HTMLInputElement>(
      '[data-feature-key="heartbeat"]'
    );
    expect(hbCheckbox, "heartbeat checkbox 应存在").not.toBeNull();
    await user.click(hbCheckbox!);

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
      ...savedAgentConfig({
        tool_allowlist: toolAllowlist,
        workspace_root: "/tmp/agent-core-1",
        profile_version: profileVersion,
        updated_at: "2026-07-17T10:00:00Z",
      }),
      features: {},
    };
  }

  function makeClearState(toolAllowlist: string[], profileVersion: number) {
    return {
      config: makeClearConfig(toolAllowlist, profileVersion),
      capabilities: nodeCapabilities({
        capabilities_updated_at: "2026-07-17T10:00:00Z",
        tools: [
          { name: "read", description: "Read tool", default_on: true },
          { name: "write", description: "Write tool", default_on: true },
          { name: "edit", description: "Edit tool", default_on: true }
        ],
        features: [],
      }),
      ...confirmedSettingsRead()
    };
  }

  function pill(name: string) {
    return document.querySelector<HTMLButtonElement>(
      `[data-testid="pill-selector-tools"] [data-pill-name="${name}"]`
    );
  }

  it("persists an empty tool selection after refetch", async () => {
    const user = userEvent.setup();
    const queryClient = createTestQueryClient();

    apiMocks.getAgentDetailStateMock.mockResolvedValue(makeClearState(["read", "write"], 1));
    apiMocks.updateAgentConfigMock.mockResolvedValue(makeClearConfig([], 2));

    renderDetailPage(queryClient);
    await screen.findByRole("heading", { name: "Core Planner" });
    await user.click(screen.getByRole("button", { name: "Overview" }));
    await user.click(await screen.findByRole("button", { name: "Capabilities" }));
    await user.click(screen.getByTestId("pill-selector-tools-toggle"));

    await waitFor(() => {
      expect(pill("read")?.getAttribute("aria-pressed")).toBe("true");
    });
    expect(pill("write")?.getAttribute("aria-pressed")).toBe("true");

    // 显式依次取消所有选中的 tool pill（单项即时提交）。
    apiMocks.updateAgentConfigMock
      .mockResolvedValueOnce(makeClearConfig(["write"], 2))
      .mockResolvedValueOnce(makeClearConfig([], 3));
    await user.click(pill("read")!);
    await waitFor(() => expect(apiMocks.updateAgentConfigMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(pill("read")?.getAttribute("aria-pressed")).toBe("false"));
    await user.click(pill("write")!);
    await waitFor(() => expect(apiMocks.updateAgentConfigMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(pill("write")?.getAttribute("aria-pressed")).toBe("false"));
    expect(screen.queryByRole("button", { name: /Save Agent/i })).toBeNull();

    const calls = apiMocks.updateAgentConfigMock.mock.calls;
    const patchBody = calls[calls.length - 1][1] as { tool_allowlist?: string[] };
    expect(patchBody.tool_allowlist).toEqual([]);

    // 模拟 refetch 返回空名单后重渲染，断言所有 pill 未选中（不回弹 default_on）。
    apiMocks.getAgentDetailStateMock.mockResolvedValue(makeClearState([], 3));
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ["settings", "agents", "agent-core-1", "detail-state"] });
    });

    await waitFor(() => {
      expect(pill("read")?.getAttribute("aria-pressed")).toBe("false");
    });
    expect(pill("write")?.getAttribute("aria-pressed")).toBe("false");
    expect(pill("edit")?.getAttribute("aria-pressed")).toBe("false");
  });

  it("offers 3-tier scope for ordinary Global Agents and requires confirmation before widening from owner_only", async () => {
    const user = userEvent.setup();
    const queryClient = createTestQueryClient();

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
