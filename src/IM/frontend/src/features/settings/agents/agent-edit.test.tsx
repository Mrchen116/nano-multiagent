import {AgentDetailPage} from "./agent-detail-page";
import {createMemoryRouter} from "react-router-dom";
import {createTestQueryClient, withDataRouter} from "../../../test/query-providers";
import userEvent from "@testing-library/user-event";
import {focusManager} from "@tanstack/react-query";
import {act, fireEvent, render, screen, waitFor, within} from "@testing-library/react";
import {afterEach, beforeEach, vi} from "vitest";
import {useAuthStore} from "../../auth/auth-store";
import {useAgentCapabilityQueueStore} from "./agent-capability-queue-store";
import {appRoutes} from "../../../app/router";
import {renderRouter, TEST_AUTH_USER, TEST_ACCESS_TOKEN} from "../../../test/render-router";
import type {UserStreamSubscriber} from "../../../realtime/user-stream";
import type {AgentConfig, AgentRoleDocument} from "./im-agent-config-api";

const stream = vi.hoisted(() => ({subscribers: new Set<UserStreamSubscriber>()}));
vi.mock("../../../realtime/user-stream", () => ({retryUserStreamNow: vi.fn(), subscribeUserStream: (subscriber: UserStreamSubscriber) => {
  stream.subscribers.add(subscriber); return () => stream.subscribers.delete(subscriber);
}}));
const fetchMock = vi.fn();
const path = "/im/v1/agents/agent-core-1";
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {status, headers: {"Content-Type": "application/json"}});
const capabilities = {
  node_id: "node-1", node_name: "MacBook", node_status: "online",
  skills: ["tdd-execution-worker", "playwright", "plan"].map(name => ({name, description: name})),
  tools: ["bash", "read_file", "task"].map(name => ({name, description: name})),
  inherited_approval_rules: "codex", features: [],
  fixed_tools: [], models: [{name: "codex_oauth:gpt-5.5", provider: "openai_compat", reasoning: {kind: "selectable", default: "high", levels: ["high", "max"]}}],
  platform_default_model: "codex_oauth:gpt-5.5",
};
let config: AgentConfig;
let role: AgentRoleDocument;
let online: boolean;
let showPeer=false;
let pending: boolean;
let settingsRead: () => Promise<Response>;
let savedRead: (() => Promise<Response>) | undefined;
let modelsRead: (() => Promise<Response>) | undefined;
let save: (body: Record<string, unknown>) => Response;
function settings() {
  return {
    config, node: {node_id: "node-1", state: online ? "online" : "offline"},
    display: {source: "unavailable", captured_at: null, data: null, error: null},
    live_capabilities: online ? capabilities : null,
    pending_operation: pending ? {operation_id: "op-1", status: "pending"} : null,
    ready: online && !pending,
  };
}
function open() { return renderRouter({routes: appRoutes, initialEntries: ["/settings/agents/agent-core-1"]}); }
async function presence(status: "online" | "offline") {
  online = status === "online";
  await act(async () => { for (const s of stream.subscribers) s.onEvent({eventType: "agent.status_changed", payload: {agent_id: config.agent_id, status}}); });
}
const roleWrites = () => fetchMock.mock.calls.filter(([url, init]) => url === `${path}/role` && init?.method === "PUT");
const patches = () => fetchMock.mock.calls.filter(([url, init]) => url === `${path}/config` && init?.method === "PATCH");

beforeEach(() => {
  useAgentCapabilityQueueStore.getState().resetAll();
  showPeer=false; online = true; pending = false;
  role = {content: "", version: null};
  config = {
    agent_id: "agent-core-1", owner_id: "owner-1", display_name: "Core Planner", description: "Milestone execution coordinator",
    skills: ["plan"], skills_selection_mode: "explicit_denylist", tool_allowlist: ["bash", "read_file"],
    collaboration_scope: "team", default_model: null, model_fallbacks: [], reasoning_effort: null,
    workspace_root: "/Users/demo/nano-assistant/workspace/agent-core-1", workspace_is_default: true,
    profile_version: 12, node_id: "node-1", node_name: "MacBook", updated_at: "2026-03-13T10:00:00Z",
  };
  settingsRead = async () => json(settings());
  savedRead = undefined;
  modelsRead = undefined;
  save = body => {config = {...config, ...body, profile_version: config.profile_version + 1}; return json(config);};
  globalThis.fetch = fetchMock as typeof fetch;
  fetchMock.mockImplementation(async (input, init) => {
    const url = String(input);
    if (url === `${path}/capability-usage`) return json({checked_at: "now", active_tasks: 0, active_schedules: 0, busy: []});
    if (showPeer && url === "/im/v1/agents/peer/settings") return json({...settings(),config:{...config,agent_id:"peer",display_name:"Second assistant"}});
    if (url === `${path}/settings`) return settingsRead();
    if (url === `${path}/settings?view=saved` && savedRead) return savedRead();
    if (url === `${path}/settings?view=models` && modelsRead) return modelsRead();
    if (url === `${path}/role`) {
      if (!online) return json({code:"role_unavailable", message:"Unavailable"}, 503);
      if (init?.method !== "PUT") return json(role);
      const update = JSON.parse(init.body) as AgentRoleDocument;
      if (update.version !== role.version) return json({code:"role_conflict", message:"Role conflict"}, 409);
      role = {...update, version:"next-role-version"};
      return json(role);
    }
    if (url === `${path}/config` && init?.method === "PATCH") return save(JSON.parse(init.body));
    if (url.includes("/settings/sections/")) return json({source: "current", captured_at: "2026-10-23T00:00:00Z", data: [], error: null});
    if (url.includes("/im/v1/contacts?")) return json({items: [{user_id: "agent-user", kind: "agent", agent_id: config.agent_id, display_name: "Core Planner", owner_id: useAuthStore.getState().user?.id, work_mode: config.work_mode ?? "single_thread", node_name: "MacBook", status: "online"}, ...(showPeer ? [{user_id:"peer-user",kind:"agent",agent_id:"peer",display_name:"Second assistant",owner_id:useAuthStore.getState().user?.id,work_mode:"single_thread",status:"online"}] : [])], next_cursor: null});
    if (url.includes('/work?view=summary')) return json({root_agent_id:config.agent_id,main_session_id:null,revision:1,node_connection_state:'online',main_execution:'idle',latest_main_usage:null,other_executions:[],turns:[],next_cursor:null});
    if (url === "/im/v1/agents" || url.split("?")[0] === "/im/v1/nodes") return json([]);
    return new Response(null, {status: 404});
  });
});
afterEach(() => {vi.useRealTimers(); fetchMock.mockReset(); stream.subscribers.clear();});

it("only shows save actions for edits and hides them again when restored", async () => {
  open();
  const input = await screen.findByLabelText("Display Name", {}, {timeout: 5000});
  await waitFor(() => expect(input).toBeEnabled());
  expect(screen.queryByRole("button",{name:"Save Agent"})).toBeNull();
  expect(screen.queryByText(/fixed after creation/i)).toBeNull();
  fireEvent.change(input,{target:{value:"Edited name"}});
  expect(screen.getByRole("button",{name:"Save Agent"})).toBeVisible();
  fireEvent.change(input,{target:{value:"Core Planner"}});
  expect(screen.queryByRole("button",{name:"Save Agent"})).toBeNull();
});

it("shows an editable saved draft during inspection, allows lightweight save immediately, and retains edits after confirmation", async () => {
  let finish!: (value: Response) => void;
  settingsRead = () => new Promise(resolve => {finish = resolve;});
  savedRead = async () => json({...settings(), ready:false, live_capabilities:null});
  open();
  const input = await screen.findByLabelText("Display Name");
  await waitFor(() => expect(input).toBeEnabled());
  expect(screen.queryByTestId("settings-availability")).toBeNull();
  fireEvent.change(input, {target:{value:"Draft before confirmation"}});
  expect(screen.getByRole("button", {name:/^Save Agent$/})).toBeEnabled();
  await act(async () => finish(json(settings())));
  expect(input).toHaveValue("Draft before confirmation");
  await waitFor(() => expect(screen.getByRole("button", {name:/^Save Agent$/})).toBeEnabled());
});

async function leaveWithoutSaving() {
  const dialog = await screen.findByRole("dialog");
  await userEvent.click(within(dialog).getByRole("button", {name: /Leave without saving/i}));
}

it("cancels or resumes the original Back navigation without a second prompt", async () => {
  const router = createMemoryRouter([{path:"/settings/agents",element:<p>List</p>},{path:"/settings/agents/:agentId",element:<AgentDetailPage/>}], {initialEntries:["/settings/agents","/settings/agents/agent-core-1"]});
  useAuthStore.getState().setSession({user:TEST_AUTH_USER,access_token:TEST_ACCESS_TOKEN});
  render(withDataRouter(createTestQueryClient(),router));
  const input = await screen.findByLabelText("Display Name");
  fireEvent.change(input, {target:{value:"Unsaved"}});
  await act(async () => { await router.navigate(-1); });
  await userEvent.click(screen.getByRole("button", {name:"Keep editing"}));
  expect(input).toHaveValue("Unsaved");
  await act(async () => { await router.navigate(-1); });
  await leaveWithoutSaving();
  await waitFor(() => expect(router.state.location.pathname).toBe("/settings/agents"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(patches()).toHaveLength(0);
});

it("keeps edits on Escape and requires discarding before leaving Settings for Work", async () => {
  config.work_mode = "global";
  const user = userEvent.setup();
  open();
  const name = await screen.findByLabelText("Display Name");
  fireEvent.change(name, {target: {value: "Unsubmitted draft"}});
  await user.click(screen.getByRole("button", {name: "Overview"}));
  expect(screen.getByRole("dialog")).toHaveTextContent(/settings/i);
  await user.keyboard("{Escape}");
  expect(name).toHaveValue("Unsubmitted draft");
  await user.click(screen.getByRole("button", {name: "Overview"}));
  await leaveWithoutSaving();
  await user.click(screen.getByRole("button", {name: "Work"}));
  expect(screen.queryByLabelText("Display Name")).toBeNull();
  await user.click(screen.getByRole("button", {name:"Config"}));
  expect(await screen.findByLabelText("Display Name")).toHaveValue("Core Planner");
  expect(patches()).toHaveLength(0);
});

it("keeps lightweight fields saveable without a top banner on capability timeout and shows in-place retry notice in Capabilities", async () => {
  let finish!: (value: Response) => void;
  settingsRead = () => new Promise(resolve => {finish = resolve;});
  savedRead = async () => json({...settings(), ready: false, live_capabilities: null});
  modelsRead = async () => json({
    ...settings(),
    ready: false,
    live_capabilities: null,
    live_models: {
      platform_default_model: "codex_oauth:gpt-5.5",
      models: [
        {name: "codex_oauth:gpt-5.5", provider: "openai_compat", reasoning: {kind: "selectable", default: "high", levels: ["high", "max"]}},
        {name: "codex_oauth:gpt-6.3", provider: "anthropic", reasoning: {kind: "selectable", default: "medium", levels: ["low", "medium", "high"]}},
      ],
    },
  });
  open();
  const input = await screen.findByLabelText("Display Name");
  await waitFor(() => expect(input).toBeEnabled());
  await act(async () => {
    for (const subscriber of stream.subscribers) if (subscriber.onConnectionStatus && subscriber.onRecovery)
      void Promise.resolve(subscriber.onRecovery()).catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(input).toBeEnabled();
  expect(fetchMock.mock.calls.filter(([url]) => url === `${path}/settings`)).toHaveLength(1);
  fireEvent.change(input, {target: {value: "Keep my draft"}});
  await act(async () => finish(json({
    ...settings(),
    ready: false,
    live_capabilities: null,
    live_models: {
      platform_default_model: "codex_oauth:gpt-5.5",
      models: [
        {name: "codex_oauth:gpt-5.5", provider: "openai_compat", reasoning: {kind: "selectable", default: "high", levels: ["high", "max"]}},
        {name: "codex_oauth:gpt-6.3", provider: "anthropic", reasoning: {kind: "selectable", default: "medium", levels: ["low", "medium", "high"]}},
      ],
    },
    display: {source: "unavailable", captured_at: null, data: null, error: {code: "timeout", message: "The computer did not respond in time."}},
  })));
  // 1B: no distracting top page banner on Basic Info / Model settings when node is online.
  expect(screen.queryByTestId("settings-availability")).toBeNull();
  expect(input).toBeEnabled();
  expect(input).toHaveValue("Keep my draft");
  // 2B: lightweight model switch & save works immediately even while capabilities timed out.
  const modelSelect = screen.getByLabelText("Default Model");
  expect(modelSelect).toBeEnabled();
  fireEvent.change(modelSelect, {target: {value: "codex_oauth:gpt-6.3"}});
  expect(screen.getByRole("button", {name: /^Save Agent$/})).toBeEnabled();
  fireEvent.click(screen.getByRole("button", {name: /^Save Agent$/}));
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(JSON.parse(patches()[0][1].body)).toMatchObject({display_name: "Keep my draft", default_model: "codex_oauth:gpt-6.3"});
  // 1B + 4B: Capabilities and Automation tabs show the in-place timeout/retrying notice.
  fireEvent.click(screen.getByRole("button", {name: "Overview"}));
  fireEvent.click(screen.getByRole("button", {name: "Capabilities"}));
  expect(await screen.findByTestId("capabilities-availability-notice")).toHaveTextContent(/retrying automatically/i);
  fireEvent.click(screen.getByRole("button", {name: "Automation"}));
  expect(await screen.findByTestId("capabilities-availability-notice")).toHaveTextContent(/retrying automatically/i);
});

it("keeps unprobed live_models reasoning non-blocking after node restart and disables main-runtime while capabilities are unavailable", async () => {
  config.default_model = "codex_oauth:gpt-6.2-sol";
  config.reasoning_effort = "high";
  const unprobedModels = {
    platform_default_model: "codex_oauth:gpt-6.2-sol",
    models: [
      {name: "codex_oauth:gpt-6.2-sol", provider: "codex_oauth", display_name: "GPT 6.2 Sol"},
      {name: "codex_oauth:gpt-6.3", provider: "codex_oauth", display_name: "GPT 6.3"},
    ],
    worker_runtimes: [
      {runtime: "dsh", display_name: "DSH", enabled: true, available: true, resolved_path: null, detail: "", model_probe_status: "ready", default_model: null, models: [], checked_at: null, ready_for_main: true},
      {runtime: "codex", display_name: "Codex CLI", enabled: true, available: true, resolved_path: "/usr/local/bin/codex", detail: "", model_probe_status: "ready", default_model: "gpt-5", models: [], checked_at: null, ready_for_main: true},
    ],
  };
  const degraded = () => json({
    ...settings(),
    ready: false,
    live_capabilities: null,
    live_models: unprobedModels,
    display: {source: "last_known", captured_at: "2026-04-08T10:00:00Z", data: null, error: {code: "timeout", message: "Timed out"}},
  });
  savedRead = async () => json({...settings(), ready: false, live_capabilities: null, live_models: unprobedModels});
  modelsRead = async () => json({...settings(), ready: false, live_capabilities: null, live_models: unprobedModels});
  settingsRead = async () => degraded();

  open();
  const input = await screen.findByLabelText("Display Name");
  await waitFor(() => expect(input).toBeEnabled());
  // G1-F1: unprobed reasoning must NOT render unsupported warning or block lightweight save.
  expect(screen.queryByText(/no longer accepts|does not support/i)).toBeNull();
  // G1-F2: main-runtime selector must stay disabled while capabilities are unconfirmed.
  expect(screen.getByTestId("main-runtime-select")).toBeDisabled();
  fireEvent.change(input, {target: {value: "Renamed After Restart"}});
  expect(screen.getByRole("button", {name: /^Save Agent$/})).toBeEnabled();
  fireEvent.click(screen.getByRole("button", {name: /^Save Agent$/}));
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(JSON.parse(patches()[0][1].body)).toMatchObject({display_name: "Renamed After Restart", reasoning_effort: "high"});
});

it("transitions capability timeout notice from retrying to exhausted after 2 automatic retries", async () => {
  vi.useFakeTimers({shouldAdvanceTime: true});
  try {
    const liveModels = {
      platform_default_model: "codex_oauth:gpt-5.4",
      models: capabilities.models,
    };
    let fullCalls = 0;
    savedRead = async () => json({...settings(), ready: false, live_capabilities: null, live_models: liveModels});
    modelsRead = async () => json({...settings(), ready: false, live_capabilities: null, live_models: liveModels});
    settingsRead = async () => {
      fullCalls += 1;
      return json({
        ...settings(),
        ready: false,
        live_capabilities: null,
        live_models: liveModels,
        display: {source: "last_known", captured_at: "2026-04-08T10:00:00Z", data: null, error: {code: "timeout", message: "Timed out"}},
      });
    };

    open();
    await screen.findByLabelText("Display Name");
    fireEvent.click(screen.getByRole("button", {name: "Overview"}));
    fireEvent.click(screen.getByRole("button", {name: "Capabilities"}));
    const notice = await screen.findByTestId("capabilities-availability-notice");
    expect(notice).toHaveTextContent(/retrying automatically/i);
    const initialCalls = fullCalls;

    // Attempt 1 after 3s
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
    await waitFor(() => expect(fullCalls).toBe(initialCalls + 1));
    expect(screen.getByTestId("capabilities-availability-notice")).toHaveTextContent(/retrying automatically/i);

    // Attempt 2 after 8s -> exhausted state, no further automatic retries
    await act(async () => { await vi.advanceTimersByTimeAsync(8_100); });
    await waitFor(() => expect(fullCalls).toBe(initialCalls + 2));
    await waitFor(() => {
      expect(screen.getByTestId("capabilities-availability-notice")).toHaveTextContent(/Node is busy; capability refresh timed out/i);
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(fullCalls).toBe(initialCalls + 2);
  } finally {
    vi.useRealTimers();
  }
});

it.each([403,404])('locks a saved draft when confirmation reports access loss (%s)',async status=>{
  let finish!: (value:Response)=>void;
  settingsRead=()=>new Promise(resolve=>{finish=resolve;});
  savedRead=async()=>json({...settings(),ready:false,live_capabilities:null});
  open();const input=await screen.findByLabelText('Display Name');
  await waitFor(()=>expect(input).toBeEnabled());
  await act(async()=>finish(json({detail:'Resource not accessible'},status)));
  await waitFor(()=>expect(input).toBeDisabled());
  expect(screen.queryByRole('button',{name:/^Save Agent$/})).toBeNull();
});

it("saves profile and capabilities separately against the latest saved version", async () => {
  const user = userEvent.setup(); open();
  const input = await screen.findByLabelText("Display Name");
  expect(screen.getByText(config.workspace_root!)).toBeVisible();
  expect(screen.queryByRole("option", {name: /Follow node/})).toBeNull();
  expect(screen.queryByRole("button", {name: /^Save Agent$/})).toBeNull();
  expect(screen.queryByLabelText("Approval strategy")).toBeNull();
  await user.selectOptions(screen.getByLabelText("Reasoning effort"), "max");
  fireEvent.change(input, {target: {value: "Core Planner X"}});
  await user.click(screen.getByRole("button", {name: /^Save Agent$/}));
  await waitFor(() => expect(screen.getByText("v13")).toBeInTheDocument());
  expect(JSON.parse(patches()[0][1].body)).toMatchObject({skills:["plan"],display_name:"Core Planner X",reasoning_effort:"max"});
  await user.click(screen.getByRole("button", {name: "Overview"}));
  await user.click(screen.getByRole("button", {name: "Capabilities"}));
  await user.click(screen.getByRole("button", {name:"Manage skills"}));
  await user.click(screen.getByRole("button", {name: /^playwright$/i}));
  await waitFor(() => expect(patches()).toHaveLength(2));
  await user.click(screen.getByRole("button", {name: /^plan$/i}));
  await waitFor(() => expect(patches()).toHaveLength(3));
  await user.click(screen.getByTestId("pill-selector-tools-toggle"));
  await user.click(screen.getByRole("button", {name: /^bash$/i}));
  await waitFor(() => expect(patches()).toHaveLength(4));
  expect(screen.queryByRole("button", {name: /^Save Agent$/})).toBeNull();
  await user.click(screen.getByRole("button", {name: "Config"}));
  await waitFor(() => expect(screen.getByText("v16")).toBeInTheDocument());
  expect(JSON.parse(patches()[0][1].body)).not.toHaveProperty("approval_mode");
  expect(JSON.parse(patches()[3][1].body)).toMatchObject({profile_version: 15, display_name: "Core Planner X", skills: ["playwright"], skills_selection_mode: "explicit_denylist", tool_allowlist: ["read_file"], default_model: null, reasoning_effort: "max"});
});

it("keeps saved settings readable and blocks editing when live capabilities are unavailable", async () => {
  online = false;
  config.default_model = "codex_oauth:gpt-5.5"; config.reasoning_effort = "high";
  open();
  expect(await screen.findByLabelText("Display Name")).toBeDisabled();
  expect(screen.getByLabelText("Default Model")).toHaveValue(config.default_model);
  expect(screen.getByLabelText("Reasoning effort")).toHaveValue("high");
  expect(screen.queryByRole("button", {name: /^Save Agent$/})).toBeNull();
  expect(screen.queryByText(/no longer accepts|Remove unavailable/i)).not.toBeInTheDocument();
  expect(patches()).toHaveLength(0);
});

it.each([{disabled: []}, {disabled: ["hidden-disabled-skill"]}])("distinguishes an unconfirmed discovered Skill count from confirmed empty results ($disabled)", async ({disabled}) => {
  online = false;
  config.skills = disabled; config.skills_selection_mode = "explicit_denylist";
  open();
  await screen.findByLabelText("Display Name");
  await userEvent.click(screen.getByRole("button", {name: "Overview"}));
  await userEvent.click(screen.getByRole("button", {name: "Capabilities"}));
  expect(screen.getByTestId("pill-selector-skills-mode")).toHaveTextContent(/State unconfirmed/i);
  if (disabled.length) await userEvent.click(screen.getByRole("button",{name:"View skills"}));
  for (const name of disabled) expect(screen.getByRole("button", {name})).toBeDisabled();
  settingsRead = async () => json({...settings(), live_capabilities: {...capabilities, skills: []}});
  await presence("online");
  await waitFor(() => expect(screen.getByTestId("pill-selector-skills-mode")).toHaveTextContent(`0 / ${disabled.length} enabled`));
});

it("blocks save when required fields are empty", async () => {
  const user = userEvent.setup(); open();
  await user.clear(await screen.findByLabelText("Display Name"));
  await user.click(screen.getByRole("button", {name: /^Save Agent$/}));
  expect(await screen.findByText(/Display name is required/i)).toBeInTheDocument();
  expect(patches()).toHaveLength(0);
});

it("keeps lightweight edits saveable during a background focus refresh while protecting capability edits", async () => {
  open();
  const input = await screen.findByLabelText("Display Name");
  await waitFor(() => expect(input).toBeEnabled());
  let finish!: (response: Response) => void;
  settingsRead = () => new Promise(resolve => {finish = resolve;});
  act(() => {focusManager.setFocused(false); focusManager.setFocused(true);});
  await waitFor(() => expect(finish).toBeDefined());
  expect(input).toBeEnabled();
  expect(screen.queryByTestId("settings-availability")).toBeNull();
  fireEvent.change(input, {target: {value: "During refresh"}});
  expect(screen.getByRole("button", {name: /^Save Agent$/})).toBeEnabled();
  await act(async () => {finish(json(settings()));});
  await waitFor(() => expect(screen.getByRole("button", {name: /^Save Agent$/})).toBeEnabled());
  expect(input).toHaveValue("During refresh");
  focusManager.setFocused(undefined);
});

it("maps catalog_timeout (504) and catalog_busy (503) to honest node timeout/busy copy instead of capability_usage_unavailable", async () => {
  const user = userEvent.setup();
  save = () => json({detail: {code: "catalog_timeout", message: "Capability inspection timed out"}}, 504);
  open();
  const input = await screen.findByLabelText("Display Name");
  fireEvent.change(input, {target: {value: "Timed out save"}});
  await user.click(screen.getByRole("button", {name: /^Save Agent$/}));
  const timeoutError = await screen.findByTestId("agent-save-error");
  expect(timeoutError).toHaveTextContent(/timed out while validating settings/i);
  expect(timeoutError).not.toHaveTextContent(/which features are in use/i);
  expect(input).toHaveValue("Timed out save");

  save = () => json({detail: {code: "catalog_busy", message: "Capability inspections are busy"}}, 503);
  await user.click(screen.getByRole("button", {name: /^Save Agent$/}));
  const busyError = await screen.findByTestId("agent-save-error");
  expect(busyError).toHaveTextContent(/busy validating capabilities/i);
});

it("surfaces a version conflict without replacing the draft or its base version", async () => {
  const user = userEvent.setup();
  save = () => { config = {...config, display_name: "Latest", profile_version: 13}; return json({detail: "profile_version conflict"}, 409); };
  open(); fireEvent.change(await screen.findByLabelText("Display Name"), {target: {value: "Draft"}});
  await user.click(screen.getByRole("button", {name: /^Save Agent$/}));
  const review = await screen.findByRole("button", {name: "View latest settings"});
  expect(screen.getAllByText(/Settings changed elsewhere/i)).toHaveLength(1);
  expect(screen.getByTestId("agent-save-error").closest("footer")).not.toBeNull();
  await user.click(review);
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("Latest");
  expect(dialog).toHaveTextContent("Draft");
  await user.click(within(dialog).getByRole("button",{name:"Keep draft"}));
  expect(patches()).toHaveLength(1);
  expect(screen.getByLabelText("Display Name")).toHaveValue("Draft");
  expect(screen.getByText("v12")).toBeInTheDocument();
});

it("compares a pending signature with the latest published signature", async () => {
  config = {...config, signature_source: "manual", signature:"Before"};
  save = () => {
    config = {...config, signature:"New signature", profile_version:13};
    return json({detail:"profile_version conflict"}, 409);
  };
  open();
  fireEvent.change(await screen.findByLabelText("Signature"), {target: {value:"Draft signature"}});
  await userEvent.click(screen.getByRole("button", {name:"Save Agent"}));
  await userEvent.click(await screen.findByRole("button", {name:"View latest settings"}));
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("New signature");
  expect(dialog).toHaveTextContent("Draft signature");
  expect(dialog).not.toHaveTextContent(config.description);
});

it("distinguishes a pinned model from following the same default", async () => {
  const user = userEvent.setup();
  save = () => {
    config = {...config, profile_version:13};
    return json({detail:"profile_version conflict"}, 409);
  };
  open();
  await user.selectOptions(await screen.findByLabelText("Default Model"), "codex_oauth:gpt-5.5");
  await user.click(screen.getByRole("button", {name:/^Save Agent$/}));
  await user.click(await screen.findByRole("button", {name:"View latest settings"}));
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getAllByText(/gpt-5.5/)).toHaveLength(2);
  expect(within(dialog).getByText(/Follow default/)).toBeVisible();
});

it("keeps one actionable save error when the computer cannot check tool usage", async () => {
  save = () => json({detail:{code:"capability_usage_unavailable",message:"Unable to confirm capability usage"}},503);
  open();
  fireEvent.change(await screen.findByLabelText("Display Name"), {target:{value:"Draft"}});
  fireEvent.click(screen.getByRole("button",{name:"Save Agent"}));
  const error = await screen.findByTestId("agent-save-error");
  expect(error.closest("footer")).not.toBeNull();
  expect(error).toHaveTextContent(/try saving again/i);
  expect(screen.queryByText("Unable to confirm capability usage")).toBeNull();
  expect(screen.getByLabelText("Display Name")).toHaveValue("Draft");
});

it("reverts a conflicting single tool toggle inline without showing a bottom save bar", async () => {
  const user = userEvent.setup();
  save = () => {
    config = {...config, tool_allowlist:["bash"], skills:["playwright"], profile_version:13};
    return json({ detail:"profile_version conflict" }, 409);
  };
  open();
  await user.click(await screen.findByRole("button", {name: "Overview"}));
  await user.click(await screen.findByRole("button", {name: "Capabilities"}));
  await user.click(await screen.findByTestId("pill-selector-tools-toggle"));
  await user.click(screen.getByRole("button", {name:/^bash$/i}));
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(screen.queryByRole("button", {name:/^Save Agent$/})).toBeNull();
  await waitFor(() => expect(screen.getByTestId("tools-skills-status-slot")).toHaveTextContent(/Not applied|未生效/i));
  expect(screen.getByRole("button", {name:/^bash$/i})).toHaveAttribute("aria-pressed","true");
});

it("confirms an accepted pending save via live update without replaying it or locking navigation", async () => {
  const user = userEvent.setup();
  config.default_model = "codex_oauth:gpt-5.5"; config.reasoning_effort = "high";
  save = () => {pending = true; return json({detail: {code: "config_apply_pending", message: "Awaiting receipt", operation_id: "op-1", reason: "waiting_idle"}}, 503);};
  open(); await user.selectOptions(await screen.findByLabelText("Reasoning effort"), "max");
  await user.click(screen.getByRole("button", {name: /^Save Agent$/}));
  await waitFor(() => expect(screen.getByRole("button", {name: /^Save Agent$/})).toBeDisabled());
  expect(screen.getByLabelText("Reasoning effort")).toHaveValue("max");
  config = {...config, reasoning_effort: "max", profile_version: 13}; pending = false;
  await act(async () => {
    for (const s of stream.subscribers) s.onEvent({eventType: "agent.config.updated", payload: {agent_id: config.agent_id, operation_id: "op-1", status: "committed", profile_version: 13}});
  });
  await waitFor(() => expect(screen.getByText("v13")).toBeInTheDocument(), {timeout: 2500});
  expect(patches()).toHaveLength(1);
});

it("preserves a dirty draft through disconnect, delayed refresh and a remote version change", async () => {
  const user = userEvent.setup(); open();
  fireEvent.change(await screen.findByLabelText("Display Name"), {target: {value: "Unsubmitted draft"}});
  await user.selectOptions(screen.getByLabelText("Reasoning effort"), "max");
  await presence("offline");
  expect(screen.getByLabelText("Display Name")).toHaveValue("Unsubmitted draft");
  await waitFor(() => expect(screen.getByLabelText("Display Name")).toBeDisabled());
  let finish!: (response: Response) => void;
  settingsRead = () => new Promise(resolve => {finish = resolve;});
  await presence("online");
  expect(screen.getByLabelText("Display Name")).toBeDisabled();
  config = {...config, display_name: "Changed elsewhere", profile_version: 13};
  await act(async () => {finish(json(settings()));});
  expect(screen.getByLabelText("Display Name")).toHaveValue("Unsubmitted draft");
  expect(screen.getByLabelText("Reasoning effort")).toHaveValue("max");
  expect(screen.queryByRole("button", {name: /^Save Agent$/})).toBeNull();
  expect(screen.getByText(/Settings changed elsewhere/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", {name:"View latest settings"}));
  await user.click(screen.getByRole("button", {name: /Discard/i}));
  expect(screen.getByLabelText("Display Name")).toHaveValue("Changed elsewhere");
  expect(screen.getByText("v13")).toBeInTheDocument();
  expect(patches()).toHaveLength(0);
});

it("does not save a capability default when only the name was edited", async () => {
  const user = userEvent.setup(); open();
  fireEvent.change(await screen.findByLabelText("Display Name"), {target: {value: "Renamed"}});
  await user.click(screen.getByRole("button", {name: /^Save Agent$/}));
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(JSON.parse(patches()[0][1].body).reasoning_effort).toBeNull();
});

it("discards a late response from the previous connection and waits for stream recovery", async () => {
  open(); await screen.findByLabelText("Display Name");
  const oldResponse = settings();
  let late!: (response: Response) => void;
  settingsRead = () => new Promise(resolve => {late = resolve;});
  await presence("online");
  await waitFor(() => expect(late).toBeDefined());
  settingsRead = async () => json(settings());
  await presence("offline");
  await waitFor(() => expect(screen.getByLabelText("Display Name")).toBeDisabled());
  await act(async () => {late(json(oldResponse));});
  expect(screen.getByLabelText("Display Name")).toBeDisabled();
  expect(screen.getByTestId("settings-availability")).toHaveTextContent(/Node offline/i);
  await presence("online");
  await waitFor(() => expect(screen.getByLabelText("Display Name")).toBeEnabled());
  await act(async () => {for (const s of stream.subscribers) s.onConnectionStatus?.({kind: "reconnecting", retryAt: Date.now() + 1000});});
  await waitFor(() => expect(screen.getByLabelText("Display Name")).toBeDisabled());
  expect(screen.queryByTestId("settings-availability")).toBeNull();
  expect(screen.getByTestId("connection-notice")).toHaveTextContent(/settings are temporarily read-only/i);
  expect(screen.queryByText(/Connection unconfirmed/i)).toBeNull();
  await act(async () => {for (const s of stream.subscribers) s.onConnectionStatus?.(null);});
  await waitFor(() => expect(screen.getByLabelText("Display Name")).toBeEnabled());
  expect(patches()).toHaveLength(0);
});

it("shows an unavailable cron observation instead of claiming there are no jobs", async () => {
  online = false; config.features = {cron_scheduling: true};
  const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((input, init) => String(input).endsWith("/settings/sections/cron")
    ? Promise.resolve(json({source: "unavailable", captured_at: null, data: null, error: {code: "offline", message: "offline"}}))
    : original(input, init));
  open(); await screen.findByLabelText("Display Name");
  expect(screen.queryByTestId("cron-jobs-list")).toBeNull();
  await userEvent.click(screen.getByRole("button",{name:"Overview"}));
  await waitFor(() => expect(screen.getByTestId("cron-jobs-list")).toHaveTextContent(/No confirmed information/i));
  expect(screen.getByTestId("cron-jobs-list")).not.toHaveTextContent(/no scheduled jobs/i);
});

it("shows an accepted pending operation after reopening offline", async () => {
  online = false; pending = true; open();
  await screen.findByLabelText("Display Name");
  expect(screen.getByTestId("settings-availability")).toHaveTextContent(/waiting for.*confirm|awaiting.*confirm/i);
  expect(screen.queryByRole("button", {name: /^Save Agent$/})).toBeNull();
  expect(patches()).toHaveLength(0);
});

it("lets offline users expand saved fallback models without editing", async () => {
  online = false; config.model_fallbacks = ["retired:fallback"];
  const user = userEvent.setup(); open(); await screen.findByLabelText("Display Name");
  await user.click(screen.getByRole("button", {name: /Fallbacks.*1/i}));
  const fallback = screen.getByRole("combobox", {name: /Fallback.*1/i});
  expect(fallback).toHaveValue("retired:fallback");
  expect(fallback).toBeDisabled();
});

it("retains missing catalog selections and requires explicit correction before save", async () => {
  config.default_model = "retired:primary"; config.model_fallbacks = ["retired:fallback"];
  config.tool_allowlist = ["retired-tool"]; config.skills = ["retired-disabled-skill"]; config.skills_selection_mode = "explicit_denylist";
  const user = userEvent.setup(); open();
  fireEvent.change(await screen.findByLabelText("Display Name"), {target: {value: "Kept draft"}});
  expect(screen.getByText(/No longer available/i)).toBeInTheDocument();
  expect(screen.getByRole("button", {name: /^Save Agent$/})).toBeDisabled();
  await user.selectOptions(screen.getByLabelText("Default Model"), "codex_oauth:gpt-5.5");
  await user.click(screen.getByRole("button", {name: /Fallbacks.*1/i}));
  await user.click(screen.getByRole("button", {name: /^Remove$/i}));
  await user.click(screen.getByRole("button", {name: "Remove unavailable tool: retired-tool"}));
  await waitFor(() => expect(screen.getByRole("button", {name: /^Save Agent$/})).toBeEnabled());
  await user.click(screen.getByRole("button", {name: /^Save Agent$/}));
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(JSON.parse(patches()[0][1].body)).toMatchObject({display_name: "Kept draft", skills: ["retired-disabled-skill"], skills_selection_mode: "explicit_denylist", tool_allowlist: [], model_fallbacks: []});
});

it.each([
  {view: "Automation", label: /View scheduled checklist/i, content: "Remember weekly review"},
  {view: "Config", label: /Preview stable system prompt/i, content: "Confirmed stable prompt"},
])("keeps the captured $view preview after an online read failure", async ({view, label, content}) => {
  config.features = {heartbeat: true};
  let fail = false;
  const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((input, init) => {
    const url = String(input);
    if (url.endsWith("/heartbeat-md") || url.endsWith("/prompt-preview")) {
      if (fail) return Promise.resolve(json({detail: "temporary read failure"}, 503));
      return Promise.resolve(json(url.endsWith("/heartbeat-md") ? {node_online: true, content: "Remember weekly review"} : {prompt:"Confirmed stable prompt",section_count:1}));
    }
    return original(input, init);
  });
  const user = userEvent.setup(); open(); await screen.findByLabelText("Display Name");
  if (view === "Automation") {
    await user.click(screen.getByRole("button", {name: "Overview"}));
    await user.click(screen.getByRole("button", {name:view}));
  }
  const button = screen.getByRole("button", {name:label});
  await user.click(button);
  expect(await screen.findByText(content)).toBeInTheDocument();
  await presence("offline");
  expect(await screen.findByText(/Last confirmed/i)).toBeInTheDocument();
  fail = true; await presence("online");
  if (view === "Automation") {
    await waitFor(() => expect(screen.getByTestId("cron-enabled-toggle")).toBeEnabled());
    await user.click(button);
    await user.click(button);
  }
  expect(await screen.findByText(/Refresh failed/i)).toBeInTheDocument();
  expect(screen.getByText(content)).toBeInTheDocument();
  expect(screen.queryByText(/Node is offline/i)).not.toBeInTheDocument();
});

it.each(["transport", "envelope"] as const)("preserves a last successful usage read when the next usage request fails (%s)", async (failure) => {
  let fail = false;
  const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((input, init) => {
    if (String(input).endsWith("/settings/sections/usage")) return fail && failure === "transport" ? Promise.reject(new Error("usage transport failed")) : Promise.resolve(json({source: fail ? "last_known" : "current", captured_at: "2026-10-23T00:00:00Z", error: fail ? {code: "read_failed", message: "RPC timeout"} : null, data: {agent_id: config.agent_id, node_id: "node-1", node_online:true,statistics_since:null,period_start:"2026-09-24",period_end:"2026-10-23",skills:[],heatmap_data:[],health: {created_auto_total: 0, active_auto_total: 0, used_auto_total: 0}}}));
    return original(input, init);
  });
  const user = userEvent.setup(); open(); await screen.findByLabelText("Display Name");
  await user.click(screen.getByRole("button", {name: "Overview"}));
  await user.click(screen.getByRole("button", {name: "Capabilities"}));
  await user.click(screen.getByRole("button", {name: "Manage skills"}));
  await user.click(screen.getByRole("button", {name: /View skill activity/i}));
  expect(await screen.findByText("No skill usage yet")).toBeInTheDocument();
  fail = true; await presence("online");
  expect(await screen.findByText(/Last confirmed.*Refresh failed/i)).toBeInTheDocument();
  expect(within(screen.getByText("No skill usage yet").closest("section")!).getByRole("button", {name: /^Retry$/i})).toBeEnabled();
  expect(screen.getByText("No skill usage yet")).toBeInTheDocument();
  expect(screen.queryByText(/Gateway offline/i)).not.toBeInTheDocument();
});


it("saves role and ordinary configuration with one Save Agent action", async () => {
  config.owner_id = "user-1";
  open();
  const editor = await screen.findByRole("textbox", {name: "Role agreement"}, {timeout: 5000});
  expect(screen.queryByRole("button", {name: "Save role agreement"})).not.toBeInTheDocument();
  fireEvent.change(editor, {target:{value:"Coordinate the team's long-term planning."}});
  fireEvent.change(screen.getByLabelText("Display Name"), {target:{value:"New name"}});
  const save = screen.getByRole("button", {name:"Save Agent"});
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.click(save);
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(roleWrites()).toHaveLength(1);
  expect(JSON.parse(roleWrites()[0]![1].body)).toEqual({content:"Coordinate the team's long-term planning.", version:null});
  await waitFor(() => expect(save).toBeDisabled());
}, 15_000);

it("blocks an oversized role draft until it fits the save limit", async () => {
  config.owner_id = "user-1";
  open();
  const editor = await screen.findByRole("textbox", {name: "Role agreement"});
  fireEvent.change(editor, {target: {value: "💡".repeat(1000) + "x"}});
  const save = screen.getByRole("button", {name: "Save Agent"});
  expect(editor).toHaveAttribute("aria-invalid", "true");
  expect(save).toBeDisabled();
  expect(roleWrites()).toHaveLength(0);
  fireEvent.change(editor, {target: {value: "💡".repeat(1000)}});
  expect(save).toBeEnabled();
});

it("keeps the role draft and shows the latest saved agreement after a conflict", async () => {
  config.owner_id = "user-1";
  role = {content:"Original role", version:"old"};
  open();
  const editor = await screen.findByRole("textbox", {name: "Role agreement"}, {timeout: 5000});
  expect(editor).toHaveValue("Original role");
  fireEvent.change(editor, {target:{value:"My draft"}});
  role = {content:"Changed in chat", version:"current"};
  fireEvent.click(screen.getByRole("button", {name:"Save Agent"}));
  expect(await screen.findByText("Changed in chat", {}, {timeout: 5000})).toBeVisible();
  expect(editor).toHaveValue("My draft");
  expect(roleWrites()).toHaveLength(1);
  const roleSave = screen.getByRole("button", {name:"Save Agent"});
  await waitFor(() => expect(roleSave).toBeEnabled());
  fireEvent.click(roleSave);
  expect(await screen.findByText("Role agreement saved.", {}, {timeout: 5000})).toBeVisible();
  expect(JSON.parse(roleWrites()[1]![1].body)).toEqual({content:"My draft", version:"current"});
}, 15_000);

it("keeps a role draft offline and refreshes the file before unlocking save", async () => {
  config.owner_id = "user-1";
  role = {content:"Original role", version:"old"};
  open();
  const editor = await screen.findByRole("textbox", {name:"Role agreement"}, {timeout: 5000});
  fireEvent.change(editor, {target:{value:"Draft during outage"}});
  await presence("offline");
  await waitFor(() => expect(editor).toBeDisabled());
  expect(editor).toHaveValue("Draft during outage");
  expect(screen.getByText("Last read agreement")).toBeVisible();
  role = {content:"Updated during outage", version:"after-outage"};
  await presence("online");
  expect(await screen.findByText("Updated during outage", {}, {timeout: 5000})).toBeVisible();
  expect(editor).toHaveValue("Draft during outage");
  expect(roleWrites()).toHaveLength(0);
  await waitFor(() => expect(screen.getByRole("button", {name:"Save Agent"})).toBeEnabled());
}, 15_000);

it("saves a role-only change without resubmitting configuration and discards role edits", async () => {
  config.owner_id = "user-1";
  open();
  const editor = await screen.findByRole("textbox", {name: "Role agreement"});
  fireEvent.change(editor, {target: {value: "Help with long-term planning."}});
  const save = screen.getByRole("button", {name: "Save Agent"});
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.click(save);
  await waitFor(() => expect(roleWrites()).toHaveLength(1));
  await waitFor(() => expect(save).toBeDisabled());
  expect(patches()).toHaveLength(0);
  fireEvent.change(editor, {target: {value: "Unsaved revision"}});
  fireEvent.click(screen.getByRole("button", {name: /Discard/i}));
  expect(editor).toHaveValue("Help with long-term planning.");
  expect(save).toBeDisabled();
});

it("keeps both drafts after a role conflict without submitting ordinary configuration", async () => {
  config.owner_id = "user-1";
  open();
  const editor = await screen.findByRole("textbox", {name: "Role agreement"});
  fireEvent.change(editor, {target: {value: "Role draft"}});
  fireEvent.change(screen.getByLabelText("Display Name"), {target: {value: "Name draft"}});
  role = {content: "Updated elsewhere", version: "new-version"};
  fireEvent.click(screen.getByRole("button", {name: "Save Agent"}));
  expect(await screen.findByText("Updated elsewhere")).toBeVisible();
  expect(editor).toHaveValue("Role draft");
  expect(screen.getByLabelText("Display Name")).toHaveValue("Name draft");
  expect(patches()).toHaveLength(0);
});

it("retries only unsaved configuration if it fails after the role was saved", async () => {
  config.owner_id = "user-1";
  const originalSave = save;
  save = () => json({code: "config_save_failed", message: "Configuration save failed"}, 503);
  open();
  const editor = await screen.findByRole("textbox", {name: "Role agreement"});
  fireEvent.change(editor, {target: {value: "Saved role"}});
  fireEvent.change(screen.getByLabelText("Display Name"), {target: {value: "Name draft"}});
  fireEvent.click(screen.getByRole("button", {name: "Save Agent"}));
  expect(await screen.findByTestId("agent-save-error")).toHaveTextContent("Configuration save failed");
  expect(roleWrites()).toHaveLength(1);
  expect(editor).toHaveValue("Saved role");
  expect(screen.getByLabelText("Display Name")).toHaveValue("Name draft");
  save = originalSave;
  const button = screen.getByRole("button", {name: "Save Agent"});
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await waitFor(() => expect(patches()).toHaveLength(2));
  expect(roleWrites()).toHaveLength(1);
  await waitFor(() => expect(button).toBeDisabled());
});

it("restores saved information after leaving a draft for Overview",async()=>{
  config.signature = "Summarizes your milestones";
  const user=userEvent.setup();open();
  fireEvent.change(await screen.findByLabelText("Display Name"),{target:{value:"A draft"}});
  await user.click(screen.getByRole("button",{name:"Overview"}));
  await leaveWithoutSaving();
  expect(screen.getByRole("heading",{name:"Core Planner"})).toBeInTheDocument();
  expect(screen.getByText(config.signature!).closest("header")).not.toBeNull();
  expect(document.querySelector(".agent-cover")).toBeNull();
  expect(screen.queryByRole("button", {name:"Show more"})).toBeNull();
  expect(screen.queryByText(config.description)).not.toBeInTheDocument();
  const details=screen.getByText("Technical details").closest("details")!;
  expect(details.open).toBe(false);
  await user.click(within(details).getByText("Technical details"));
  expect(within(details).getByText(config.workspace_root!)).toBeVisible();
  await user.click(screen.getByRole("button",{name:"Config"}));
  expect(await screen.findByLabelText("Display Name")).toHaveValue("Core Planner");
  expect(screen.getByRole("navigation",{name:"Settings sections"})).toBeInTheDocument();
  expect(document.querySelector(".agent-overview-signature")).toBeNull();
  expect(patches()).toHaveLength(0);
});

it("guards switching assistants from a dirty settings page", async () => {
  config.work_mode = "global";
  showPeer = true;
  const user = userEvent.setup();
  open();
  const name = await screen.findByLabelText("Display Name");
  fireEvent.change(name, {target: {value: "Changed in draft"}});
  await user.click(await screen.findByRole("button", {name: "Second assistant"}));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", {name:/Keep editing/i}));
  expect(name).toHaveValue("Changed in draft");
  await user.click(screen.getByRole("button", {name: "Second assistant"}));
  await leaveWithoutSaving();
  expect(await screen.findByRole("region",{name:"Overview"})).toHaveTextContent("peer");
  expect(patches()).toHaveLength(0);
});

it("protects mobile drafts on the back button, main chat tab and open chat action", async () => {
  vi.stubGlobal("innerWidth",390);
  try {
    config.work_mode="global";
    const user=userEvent.setup();open();
    const name = await screen.findByLabelText("Display Name");
    fireEvent.change(name,{target:{value:"Mobile draft"}});
    expect(window.dispatchEvent(new Event("beforeunload", {cancelable:true}))).toBe(false);
    const chat = within(screen.getByRole("navigation",{name:"mobile"})).getAllByRole("link")[0];
    for(const target of [screen.getByRole("button",{name:"Agents"}),chat,screen.getByRole("button",{name:"Message"})]){
      await user.click(target);
      await user.click(within(screen.getByRole("dialog")).getByRole("button",{name:/Keep editing/i}));
      expect(name).toHaveValue("Mobile draft");
    }
    expect(fetchMock.mock.calls.filter(([url,init])=>url==="/im/v1/conversations" && init?.method==="POST")).toHaveLength(0);
    expect(patches()).toHaveLength(0);
    fireEvent.change(name,{target:{value:config.display_name}});
    expect(window.dispatchEvent(new Event("beforeunload", {cancelable:true}))).toBe(true);
    await user.click(screen.getByRole("button",{name:"Overview"}));
    expect(await screen.findByRole("region",{name:"Overview"})).toBeVisible();
  } finally {vi.unstubAllGlobals();}
});

it("keeps legacy text private on unrelated edits and only publishes a signature on explicit save", async () => {
  config.signature_source = "legacy";
  open();
  const input = await screen.findByLabelText("Signature");
  expect(input).toHaveValue("");
  expect(screen.getByText(/Private description/)).toHaveTextContent(config.description);
  expect(screen.queryByText("Generate with AI")).toBeNull();
  fireEvent.change(screen.getByLabelText("Display Name"), {target: {value: "Renamed"}});
  const button = screen.getByRole("button", {name: "Save Agent"});
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await waitFor(() => expect(patches()).toHaveLength(1));
  const body = JSON.parse(patches()[0][1]!.body);
  expect(body.description).toBe(config.description);
  expect(body).not.toHaveProperty("signature_mode");
  await waitFor(() => expect(input).toBeEnabled());
  fireEvent.click(screen.getByText("Use as signature"));
  expect(input).toHaveValue(config.description);
  fireEvent.change(input, {target: {value: "🧁".repeat(81)}});
  const nextSave = screen.getByRole("button", {name: "Save Agent"});
  expect(nextSave).toBeDisabled();
  fireEvent.change(input, {target: {value: "My new signature"}});
  await waitFor(() => expect(nextSave).toBeEnabled());
  fireEvent.click(nextSave);
  await waitFor(() => expect(patches()).toHaveLength(2));
  expect(JSON.parse(patches()[1][1]!.body)).toMatchObject({signature_mode: "manual", description: "My new signature"});
});

it("keeps a manual draft during AI refresh and can clear, then resume generation", async () => {
  config = {...config, work_mode: "global", signature_source: "auto", signature_status: "pending", signature: "Old"};
  save = body => {
    config = {...config, ...body, profile_version: config.profile_version + 1,
      signature_source: body.signature_mode === "auto" ? "auto" : "manual", signature: "", signature_status: body.signature_mode === "auto" ? "pending" : "empty"};
    return json(config);
  };
  open();
  const input = await screen.findByLabelText("Signature");
  expect(input).toHaveValue("Old");
  fireEvent.change(input, {target: {value: "Local draft"}});
  config = {...config, signature: "Generated", signature_status: "ready"};
  await presence("online");
  const button = screen.getByRole("button", {name: "Save Agent"});
  await waitFor(() => expect(button).toBeEnabled());
  expect(input).toHaveValue("Local draft");
  fireEvent.change(input, {target: {value: ""}});
  fireEvent.click(button);
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(JSON.parse(patches()[0][1]!.body)).toMatchObject({signature_mode: "manual", description: ""});
  await waitFor(() => expect(input).toBeEnabled());
  fireEvent.click(screen.getByText("Generate with AI"));
  expect(patches()).toHaveLength(1);
  expect(screen.getByText(/Save to turn on AI/)).toBeVisible();
  const nextSave = screen.getByRole("button", {name: "Save Agent"});
  await waitFor(() => expect(nextSave).toBeEnabled());
  fireEvent.click(nextSave);
  expect(await screen.findByText(/Generating signature/)).toBeVisible();
  expect(JSON.parse(patches()[1][1]!.body)).toMatchObject({signature_mode: "auto"});
});

it("accepts a delayed signature receipt without replaying the request", async () => {
  save = () => {
    pending = true;
    return json({detail: {code: "config_apply_pending", message: "Awaiting receipt"}}, 503);
  };
  open();
  fireEvent.change(await screen.findByLabelText("Signature"), {target: {value: "Proofreader"}});
  const button = screen.getByRole("button", {name: "Save Agent"});
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await waitFor(() => expect(patches()).toHaveLength(1));
  await waitFor(() => expect(screen.getByLabelText("Signature")).toBeDisabled());
  config = {...config, description: "Proofreader", signature_source: "manual", signature: "Proofreader", profile_version: 13};
  pending = false;
  await act(async () => {
    for (const s of stream.subscribers) s.onEvent({eventType: "agent.config.updated", payload: {agent_id: config.agent_id, operation_id: "op-sig", status: "committed", profile_version: 13}});
  });
  await waitFor(() => expect(screen.getByText("v13")).toBeInTheDocument(), {timeout: 2500});
  expect(button).toBeDisabled();
  expect(patches()).toHaveLength(1);
});

it.each(["codex","claude","antigravity","acp:local"] as const)("offers automatic and manual signatures on %s", async main_runtime => {
  config = {...config, work_mode: "global", main_runtime, signature_source: "auto"};
  open();
  const field = await screen.findByLabelText("Signature");
  expect(screen.getByText("Generate with AI")).toBeEnabled();
  fireEvent.click(screen.getByRole("button", {name: "About signatures"}));
  expect(screen.getByText(/AI updates it/)).toBeVisible();
  fireEvent.change(field, {target: {value: "Atlas"}});
  expect(field).toHaveValue("Atlas");
});

it("keeps the last signature editable without announcing a failed background update", async () => {
  config = {...config, work_mode: "global", signature_source: "auto", signature_status: "failed", signature: "Atlas"};
  open();
  expect(await screen.findByLabelText("Signature")).toHaveValue("Atlas");
  expect(screen.queryByText(/Generation failed/)).toBeNull();
});

it("keeps signature help behind a hoverable, keyboard and click disclosure", async () => {
  config = {...config, work_mode: "global", signature_source: "auto", signature_status: "ready", signature: "Planner"};
  const user = userEvent.setup();
  open();
  const help = await screen.findByRole("button", {name: "About signatures"});
  expect(screen.queryByText(/Anyone who can see/)).toBeNull();
  await user.hover(help);
  expect(screen.getByText(/Anyone who can see/)).toBeVisible();
  await user.unhover(help);
  await user.hover(screen.getByRole("button",{name:"Clear and turn off"}));
  expect(screen.getByText(/Automatic updates are on/)).toBeVisible();
  await user.hover(document.body);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await user.click(help);
  await user.unhover(help);
  expect(screen.getByText(/Automatic updates are on/)).toBeVisible();
  await user.keyboard("{Escape}");
  expect(help).toHaveAttribute("aria-expanded","false");
  await user.keyboard("{Enter}");
  await user.click(screen.getByRole("button",{name:"Clear and turn off"}));
  expect(screen.getByLabelText("Signature")).toHaveValue("");
  expect(help).toHaveAttribute("aria-expanded","false");
  expect(patches()).toHaveLength(0);
});

it("commits skill toggle immediately and never saves discarded role changes from Automation", async () => {
  const user = userEvent.setup();
  config = {...config, owner_id:"user-1", work_mode:"global", features:{heartbeat:true}, heartbeat:{every:"1h"}};
  open();
  const editor = await screen.findByRole("textbox", {name:"Role agreement"});
  await waitFor(() => expect(editor).toBeEnabled());
  fireEvent.change(editor, {target:{value:"Summarize project updates."}});
  await user.click(screen.getByRole("button", {name:"Overview"}));
  await leaveWithoutSaving();
  await user.click(screen.getByRole("button", {name:"Capabilities"}));
  await user.click(screen.getByRole("button", {name:"Manage skills"}));
  await user.click(screen.getByRole("button", {name:"playwright"}));
  await waitFor(() => expect(patches()).toHaveLength(1));
  expect(screen.queryByRole("button", {name:"Save Agent"})).toBeNull();
  await user.click(screen.getByRole("button", {name:"Automation"}));
  expect(screen.queryByRole("dialog")).toBeNull();
  const every = document.querySelector<HTMLInputElement>("#heartbeat-every")!;
  fireEvent.change(every, {target:{value:"2"}});
  await user.click(screen.getByRole("button", {name:"Save Agent"}));
  await waitFor(() => expect(patches()).toHaveLength(2));
  expect(roleWrites()).toHaveLength(0);
  expect(JSON.parse(patches()[1][1].body)).toMatchObject({skills:["plan", "playwright"], heartbeat:{every:"2h"}});
  await user.click(screen.getByRole("button", {name:"Config"}));
  expect(await screen.findByRole("textbox", {name:"Role agreement"})).toHaveValue("");
});

it("keeps the draft on the original page if the node goes offline", async () => {
  open();
  const name = await screen.findByLabelText("Display Name");
  fireEvent.change(name, {target:{value:"Offline draft"}});
  await presence("offline");
  await userEvent.click(screen.getByRole("button", {name:"Overview"}));
  await userEvent.keyboard("{Escape}");
  expect(name).toBeVisible();
  expect(name).toHaveValue("Offline draft");
  expect(patches()).toHaveLength(0);
});

it("treats cleared active hours like an untouched schedule without a cadence", async () => {
  config.features = {heartbeat:true};
  open();
  await screen.findByLabelText("Display Name");
  await userEvent.click(screen.getByRole("button", {name:"Overview"}));
  await userEvent.click(screen.getByRole("button", {name:"Automation"}));
  const start = await screen.findByTestId("heartbeat-active-hours-start");
  fireEvent.change(start, {target:{value:"08:00"}});
  expect(screen.getByRole("button", {name:"Save Agent"})).toBeEnabled();
  fireEvent.change(start, {target:{value:""}});
  expect(screen.queryByRole("button", {name:"Save Agent"})).toBeNull();
  await userEvent.click(screen.getByRole("button", {name:"Overview"}));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("allows leaving a pending save without replaying it or losing server state", async () => {
  save = () => {
    pending = true;
    return json({detail:{code:"config_apply_pending",message:"Awaiting receipt",operation_id:"op-pending-leave",reason:"waiting_idle"}},503);
  };
  open();
  fireEvent.change(await screen.findByLabelText("Display Name"), {target:{value:"Pending name"}});
  await userEvent.click(screen.getByRole("button",{name:"Save Agent"}));
  await waitFor(() => expect(patches()).toHaveLength(1));
  await userEvent.click(screen.getByRole("button", {name:"Overview"}));
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent(/won’t cancel/);
  await userEvent.click(within(dialog).getByRole("button",{name:"Leave for now"}));
  expect(screen.queryByLabelText("Display Name")).toBeNull();
  expect(patches()).toHaveLength(1);
});
