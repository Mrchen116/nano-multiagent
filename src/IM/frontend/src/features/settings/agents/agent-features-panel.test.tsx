import { createTestQueryClient, withMemoryDataRouter } from "../../../test/query-providers";
vi.mock("../../../realtime/user-stream", () => ({subscribeUserStream: () => () => undefined}));
import userEvent from "@testing-library/user-event";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {AgentConfigRequestError} from "./im-agent-config-api";

const apiMocks = vi.hoisted(() => ({
  getAgentDetailState: vi.fn(),
  getAgentCapabilityUsage: vi.fn(),
  listAgentSummaries: vi.fn(),
  listNodes: vi.fn(),
  listAgents: vi.fn(),
  navigate: vi.fn(),
  createConversation: vi.fn(),
  updateAgentConfig: vi.fn(),
}));

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual<typeof import("react-router-dom")>("react-router-dom");
  return {
    ...actual,
    useParams: () => ({ agentId: "agent-1" }),
    useNavigate: () => apiMocks.navigate,
  };
});

vi.mock("../../chat/chat-api", () => ({
  createConversation: apiMocks.createConversation,
  listAgents: apiMocks.listAgents,
}));

vi.mock("../../../hooks/use-is-mobile", () => ({ useIsMobile: () => false }));

vi.mock("./im-agent-config-api", async (importOriginal) => ({
  ...await importOriginal<typeof import("./im-agent-config-api")>(),
  getAgentDetailState: apiMocks.getAgentDetailState,
  getAgentSettingsSection: async (_id: string, section: string) => {
    if (section !== "cron") throw new Error("Unexpected settings section: " + section);
    return {source: "current", captured_at: null, error: null, data: []};
  },
  getAgentCapabilityUsage: apiMocks.getAgentCapabilityUsage,
  listAgentSummaries: apiMocks.listAgentSummaries,
  listNodes: apiMocks.listNodes,
  promptPreview: vi.fn(),
  updateAgentConfig: apiMocks.updateAgentConfig,
}));

import { AgentDetailPage } from "./agent-detail-page";
import type { AgentDetailState } from "./im-agent-config-api";
import { agentSummary, confirmedSettingsRead, nodeCapabilities } from "../../../test/agent-settings-fixtures";

const HEARTBEAT = {
  key: "heartbeat",
  label_i18n: "Heartbeat",
  help_i18n: "Run periodic checks",
  default_on: false,
  available: true,
  requires: { features: [], tools: [], skills: [] },
};

const CRON = {
  key: "cron_scheduling",
  label_i18n: "Cron scheduling",
  help_i18n: "Run scheduled jobs",
  default_on: false,
  available: true,
  requires: { features: [], tools: ["cron"], skills: [] },
};

function agentState(feature: typeof HEARTBEAT | typeof CRON): AgentDetailState {
  return {
    config: {
      agent_id: "agent-1",
      owner_id: "owner-1",
      display_name: "Settings Agent",
      description: "",
      features: {},
      skills: [],
      tool_allowlist: [] as string[],
      collaboration_scope: "team" as const,
      default_model: null,
      model_fallbacks: [],
      reasoning_effort: null,
      workspace_root: "/tmp",
      workspace_is_default: false,
      profile_version: 1,
      node_id: "node-1",
      node_name: "MacBook",
      node_status: "online",
      updated_at: "2026-03-13T10:00:00Z",
      heartbeat: { every: "1h" },
    },
    capabilities: nodeCapabilities({
      tools: [{ name: "cron", description: "Cron scheduling", default_on: false }],
      features: [feature],
    }),
    ...confirmedSettingsRead(),
  };
}

function renderDetail(view: "config" | "abilities" | "automation" = "abilities") {
  const queryClient = createTestQueryClient();
  return render(withMemoryDataRouter(queryClient, <AgentDetailPage />, {initialEntries: [`/?view=${view}`]}));
}

beforeEach(() => {
  apiMocks.updateAgentConfig.mockReset();
  apiMocks.getAgentCapabilityUsage.mockResolvedValue({ checked_at: "now", active_tasks: 0, active_schedules: 0, busy: [] });
  apiMocks.listNodes.mockResolvedValue([]);
  apiMocks.listAgentSummaries.mockResolvedValue([
    agentSummary({ agent_id: "agent-1", display_name: "Settings Agent" }),
  ]);
  apiMocks.listAgents.mockResolvedValue([]);
});

afterEach(() => vi.clearAllMocks());

it("keeps a busy named Skill selected before saving", async () => {
  const state = agentState(CRON);
  state.capabilities.features = [];
  state.config.features = {};
  state.config.skills = [];
  state.config.skills_selection_mode = "explicit_denylist";
  state.capabilities.skills = [{name:"ordinary-method",description:"Method",default_on:true}];
  apiMocks.getAgentDetailState.mockResolvedValue(state);
  apiMocks.getAgentCapabilityUsage.mockResolvedValue({checked_at:"now",active_tasks:0,active_schedules:0,busy:[{kind:"skill",name:"ordinary-method"}]});
  renderDetail();
  await userEvent.click(await screen.findByRole("button", {name:"Manage skills"}));
  const skill = await screen.findByRole("button", {name:"ordinary-method"});
  await userEvent.click(skill);
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/in use/i));
  expect(skill).toHaveAttribute("aria-pressed","true");
  expect(apiMocks.updateAgentConfig).not.toHaveBeenCalled();
});

describe("agent feature settings", () => {
  it("reveals heartbeat cadence after the user enables heartbeat", async () => {
    const user = userEvent.setup();
    apiMocks.getAgentDetailState.mockResolvedValue(agentState(HEARTBEAT));

    renderDetail("automation");
    await screen.findByRole("heading", { name: "Settings Agent" });
    expect(screen.queryByRole("heading", { name: /Heartbeat/i })).toBeNull();

    await user.click(document.querySelector<HTMLInputElement>('[data-feature-key="heartbeat"]')!);

    expect(await screen.findByRole("heading", { name: /Heartbeat/i })).toBeInTheDocument();
    expect(document.querySelector<HTMLInputElement>("#heartbeat-every")).toHaveValue(1);
  });

  it("offers scheduling in chat for an enabled empty schedule", async () => {
    const user = userEvent.setup();
    const state = agentState(CRON);
    state.config.features = {cron_scheduling:true};
    state.config.tool_allowlist = ["cron"];
    apiMocks.getAgentDetailState.mockResolvedValue(state);
    renderDetail("automation");
    const schedule = await screen.findByRole("button", {name:"Schedule in chat"});
    expect(screen.queryByRole("button", {name:"Save Agent"})).toBeNull();
    apiMocks.createConversation.mockResolvedValueOnce({id:"calendar-chat"});
    await user.click(schedule);
    await waitFor(() => expect(apiMocks.navigate).toHaveBeenCalledWith("/chat/calendar-chat"));
  });

  it("commits scheduling toggle immediately and keeps the list out of config", async () => {
    const user = userEvent.setup();
    const state = agentState(CRON);
    apiMocks.getAgentDetailState.mockResolvedValue(state);
    apiMocks.updateAgentConfig.mockImplementation(async (_id, payload) => ({ ...state.config, ...payload, profile_version: 2 }));

    renderDetail("config");
    await screen.findByRole("heading", { name: "Settings Agent" });
    expect(screen.queryByTestId("cron-jobs-list")).toBeNull();
    expect(document.querySelector('[data-feature-key="cron_scheduling"]')).toBeNull();
    await user.click(screen.getByRole("button", {name: "Automation"}));
    expect(await screen.findByText("No scheduled tasks pending")).toBeVisible();

    await user.click(
      document.querySelector<HTMLInputElement>('[data-feature-key="cron_scheduling"]')!,
    );

    await waitFor(() => expect(apiMocks.updateAgentConfig).toHaveBeenCalledWith("agent-1", expect.objectContaining({
      features: expect.objectContaining({ cron_scheduling: true }),
    })));
    expect(screen.getByTestId("cron-jobs-list")).toBeVisible();
    await user.click(screen.getByRole("button", {name: "Overview"}));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

it("saves a single Goal tool without a feature or selecting its siblings", async () => {
  const user = userEvent.setup();
  const state = agentState(CRON);
  state.capabilities.features = [];
  const names = ['create_goal', 'get_goal', 'update_goal'];
  state.capabilities.tools = names.map(name => ({name, description:name, default_on:false}));
  apiMocks.getAgentDetailState.mockResolvedValue(state);
  apiMocks.updateAgentConfig.mockImplementation(async (_id, payload) => ({...state.config,...payload}));
  renderDetail();
  await screen.findByRole('heading', {name:'Settings Agent'});
  await user.click(screen.getByTestId('pill-selector-tools-toggle'));
  const pill = (name: string) => document.querySelector<HTMLButtonElement>(`[data-testid="pill-selector-tools"] [data-pill-name="${name}"]`)!;
  expect(screen.queryByRole('checkbox', {name:/DSH Goal/})).toBeNull();
  for (const name of names) expect(pill(name)).toHaveAttribute('aria-pressed', 'false');
  await user.click(pill('get_goal'));
  expect(pill('create_goal')).toHaveAttribute('aria-pressed', 'false');
  expect(pill('update_goal')).toHaveAttribute('aria-pressed', 'false');
  expect(screen.queryByRole('button', {name:/^Save Agent$/i})).toBeNull();
  await waitFor(() => expect(apiMocks.updateAgentConfig).toHaveBeenCalledWith('agent-1', expect.objectContaining({features:{},tool_allowlist:['get_goal']})));
});

// A protected capability must remain selected without disabling its parent feature.
it("keeps required tools selected and presents a transient overlay", async () => {
  const state = agentState(HEARTBEAT);
  state.config.features = { heartbeat: true };
  state.config.tool_allowlist = ["read"];
  state.capabilities.tools = [{ name: "read", description: "Read", default_on: true }];
  state.capabilities.features = [{ ...HEARTBEAT, requires: { features: [], tools: ["read"], skills: [] } }];
  apiMocks.getAgentDetailState.mockResolvedValue(state);
  renderDetail();
  await userEvent.click(await screen.findByTestId("pill-selector-tools-toggle"));
  const tool = await screen.findByRole("button", { name: "read" });
  await userEvent.click(tool);
  expect(tool).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("status")).toHaveTextContent("Heartbeat");
});

it("guides plugin-provided tools to Plugins via toast and purifies legacy fixed/context tools without marking clean profiles dirty", async () => {
  const user = userEvent.setup();
  const state = agentState(HEARTBEAT);
  state.config.work_mode = "global";
  state.config.tool_allowlist = ["read", "notes", "inbox"];
  state.capabilities.fixed_tools = ["inbox", "notes"];
  state.capabilities.tools = [
    { name: "read", description: "Read", default_on: true },
    { name: "notes", description: "Notes", default_on: false, enabled: true, source_group: "workspace", plugin_bundle: "dsh-agent-context", plugin_title: "Context Management" },
  ];
  apiMocks.getAgentDetailState.mockResolvedValue(state);
  apiMocks.updateAgentConfig.mockImplementation(async (_id, payload) => ({ ...state.config, ...payload }));
  renderDetail();
  await screen.findByRole("heading", { name: "Settings Agent" });
  expect(screen.queryByRole("button", { name: /^Save Agent$/i })).toBeNull();
  expect(screen.queryByText(/No longer available/i)).toBeNull();

  await user.click(screen.getByTestId("pill-selector-tools-toggle"));
  const notes = screen.getByRole("button", { name: "notes" });
  expect(notes).toHaveAttribute("aria-pressed", "true");
  await user.click(notes);
  expect(notes).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("status")).toHaveTextContent(/Context Management.*Plugins/i);

  await user.click(screen.getByRole("button", {name:"Config"}));
  const desc = screen.getByLabelText("Signature");
  await user.type(desc, "Updated");
  await user.click(screen.getByRole("button", { name: /^Save Agent$/i }));
  await waitFor(() => expect(apiMocks.updateAgentConfig).toHaveBeenCalledWith("agent-1", expect.objectContaining({ tool_allowlist: ["read"] })));
});


it("keeps Task on while checking usage and when active responsibilities block closing", async () => {
  const state = agentState({ ...HEARTBEAT, key: "task_graph", label_i18n: "Task", default_on: true, requires: { features: [], tools: ["task_graph"], skills: [] } });
  state.config.features = {};
  state.config.tool_allowlist = ["task_graph"];
  state.capabilities.tools = [{ name: "task_graph", description: "Task", default_on: true }];
  let resolve!: (value: unknown) => void;
  apiMocks.getAgentCapabilityUsage.mockImplementation(() => new Promise(done => { resolve = done; }));
  apiMocks.getAgentDetailState.mockResolvedValue(state);
  renderDetail();
  await screen.findByRole("heading", { name: "Settings Agent" });
  const toggle = document.querySelector<HTMLInputElement>('[data-feature-key="task_graph"]')!;
  await userEvent.click(toggle);
  expect(toggle).toBeChecked();
  expect(apiMocks.getAgentCapabilityUsage).toHaveBeenCalledWith("agent-1");
  await act(async () => { resolve({ checked_at: "now", active_tasks: 1, active_schedules: 0, busy: [] }); });
  expect(toggle).toBeChecked();
  expect(screen.getByRole("status")).toHaveTextContent("Task");
  expect(apiMocks.updateAgentConfig).not.toHaveBeenCalled();
});

it("can resolve a missing model and its unavailable tool dependency on the Settings page", async () => {
  const state = agentState({...HEARTBEAT, requires: {features:[], tools:["old-tool"], skills:[]}});
  state.config.features = {heartbeat:true};
  state.config.tool_allowlist = ["old-tool"];
  state.config.default_model = "old:model";
  apiMocks.getAgentDetailState.mockResolvedValue(state);
  apiMocks.updateAgentConfig.mockImplementation(async (_id, payload) => ({...state.config, ...payload}));
  renderDetail("config");
  const model = await screen.findByLabelText("Default Model");
  fireEvent.change(model, {target:{value:""}});
  const save = screen.getByRole("button", {name:"Save Agent"});
  expect(save).toBeDisabled();
  await userEvent.click(document.querySelector<HTMLInputElement>('[data-feature-key="heartbeat"]')!);
  await waitFor(() => expect(save).toBeEnabled());
  await userEvent.click(save);
  expect(apiMocks.updateAgentConfig).toHaveBeenCalledWith("agent-1",expect.objectContaining({
    default_model:null, tool_allowlist:[], features:expect.objectContaining({heartbeat:false}),
  }));
});

it("restores a rejected capability and retains other edits on the same page", async () => {
  const state = agentState(HEARTBEAT);
  state.config.features = { heartbeat: true };
  apiMocks.getAgentDetailState.mockResolvedValue(state);
  apiMocks.updateAgentConfig.mockRejectedValueOnce(new AgentConfigRequestError({status: 409, method: "PATCH", path: "/config", detail: "busy", blocks: [{ code: "capability_busy", target: {kind: "feature", name: "heartbeat"} }] }));
  renderDetail("automation");
  await screen.findByRole("heading", { name: "Settings Agent" });
  fireEvent.change(document.getElementById("heartbeat-every")!, {target:{value:"2"}});
  const toggle = document.querySelector<HTMLInputElement>('[data-feature-key="heartbeat"]')!;
  await userEvent.click(toggle);
  await waitFor(() => expect(apiMocks.updateAgentConfig).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(toggle).toBeChecked());
  expect(screen.getByRole("status")).toBeInTheDocument();
  expect(document.getElementById("heartbeat-every")).toHaveValue(2);
  await userEvent.click(screen.getByRole("button", {name:"Config"}));
  expect(screen.getByRole("dialog")).toHaveTextContent("Automation");
});

it("does not prompt after toggling an implicit default off and back on", async () => {
  const state = agentState({...HEARTBEAT, key:"intelligent_ui", default_on:true});
  apiMocks.getAgentDetailState.mockResolvedValue(state);
  renderDetail();
  await screen.findByRole("heading", {name:"Settings Agent"});
  const toggle = document.querySelector<HTMLInputElement>('[data-feature-key="intelligent_ui"]')!;
  await userEvent.click(toggle);
  await waitFor(() => expect(toggle).not.toBeChecked());
  await userEvent.click(toggle);
  expect(toggle).toBeChecked();
  await userEvent.click(screen.getByRole("button", {name:"Config"}));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByLabelText(/Display Name/i)).toBeVisible();
});

it("ignores a late capability check after leaving and reopening the page", async () => {
  const state = agentState({...HEARTBEAT,key:"intelligent_ui",default_on:true});
  apiMocks.getAgentDetailState.mockResolvedValue(state);
  renderDetail();
  await screen.findByRole("heading", {name:"Settings Agent"});
  let finish!: (data:unknown)=>void;
  apiMocks.getAgentCapabilityUsage.mockImplementationOnce(() => new Promise(resolve=>{finish=resolve;}));
  const toggle = () => document.querySelector<HTMLInputElement>('[data-feature-key="intelligent_ui"]')!;
  await userEvent.click(toggle());
  await userEvent.click(screen.getByRole("button", {name:"Config"}));
  await userEvent.click(screen.getByRole("button", {name:"Capabilities"}));
  await act(async()=>finish({checked_at:"now",active_tasks:0,active_schedules:0,busy:[]}));
  expect(toggle()).toBeChecked();
  expect(screen.queryByRole("button",{name:"Save Agent"})).toBeNull();
});

it("extends one overlay on repeated attempts and fades it after two seconds", async () => {
  const state = agentState(HEARTBEAT);
  state.config.features = { heartbeat: true };
  state.config.tool_allowlist = ["read"];
  state.capabilities.tools = [{ name: "read", description: "Read", default_on: true }];
  state.capabilities.features = [{ ...HEARTBEAT, requires: { features: [], tools: ["read"], skills: [] } }];
  apiMocks.getAgentDetailState.mockResolvedValue(state);
  renderDetail();
  await userEvent.click(await screen.findByTestId("pill-selector-tools-toggle"));
  const tool = await screen.findByRole("button", { name: "read" });
  vi.useFakeTimers();
  try {
    tool.focus();
    fireEvent.click(tool);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    act(() => vi.advanceTimersByTime(1000));
    fireEvent.click(tool);
    act(() => vi.advanceTimersByTime(1500));
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(tool).toHaveFocus();
    act(() => vi.advanceTimersByTime(600));
    expect(screen.queryByRole("status")).toBeNull();
    expect(tool).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(tool);
    const view = screen.getByRole("button", {name: "View feature"});
    view.focus();
    act(() => vi.advanceTimersByTime(2100));
    expect(view).toHaveFocus();
    expect(view).toBeVisible();
    tool.focus();
    act(() => vi.advanceTimersByTime(2100));
    expect(screen.queryByRole("status")).toBeNull();
    expect(tool).toHaveAttribute("aria-pressed", "true");
  } finally { vi.useRealTimers(); }
});
