import { createTestQueryClient, withMemoryRouter } from "../../../test/query-providers";
import {render, screen, waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {beforeEach, expect, it, vi} from "vitest";
import {setLanguage} from "../../../i18n";
import type {Conversation} from "../../chat/chat-types";
import {savedAgentConfig} from "../../../test/agent-settings-fixtures";
import type {WorkActivity} from "./agent-work-api";
import {AgentOverviewPanel, AgentSessionsPanel} from "./agent-summary-panels";

const activity = vi.hoisted(() => vi.fn());
vi.mock("./agent-work-api", async importActual => ({
  ...await importActual<typeof import("./agent-work-api")>(), workRequest: activity,
}));
const api = vi.hoisted(() => ({listConversations: vi.fn()}));
vi.mock("../../chat/chat-api", () => api);

function conversation(id: string, patch: Partial<Conversation> = {}): Conversation {
  return {id, title: id, participants: [], participant_ids: [], type: "direct", direct_kind: "agent",
    owner_id: "owner", creator_id: "owner", is_pinned: false, is_muted: false, unread_count: 0,
    last_message_preview: null, last_message_at: null, created_at: "2026-10-24T00:00:00Z", ...patch};
}

const onOpen = vi.fn();
function mount() {
  return render(withMemoryRouter(createTestQueryClient(), <AgentSessionsPanel agentId="agent-a" onOpen={onOpen} />));
}

beforeEach(() => {setLanguage("en"); vi.resetAllMocks();});

it("lists only this Agent's visible conversations, resolves mentions, and searches titles", async () => {
  api.listConversations.mockResolvedValue([
    conversation("direct", {title: "Planning", participants: [{type: "agent", id: "agent-a", user_id: "a-user", display_name: "Planner"}], last_message_preview: '<mention type="user" target_id="a-user"/> done'}),
    conversation("channel", {title: "Project channel", source_agent_id: "agent-a"}),
    conversation("other", {participants: [{type: "agent", id: "agent-b"}]}),
    conversation("user-collision", {participants: [{type: "user", id: "agent-a"}]}),
  ]);
  mount();
  expect(await screen.findByRole("link", {name: /Planning/})).toHaveAttribute("href", "/chat/direct");
  await userEvent.click(screen.getByRole("link", {name: /Planning/}));
  expect(onOpen).toHaveBeenCalledWith("/chat/direct");
  expect(screen.getByText("@Planner done")).toBeInTheDocument();
  expect(screen.getByRole("link", {name: /Project channel/})).toBeInTheDocument();
  expect(screen.queryByRole("link", {name: /other|user-collision/})).not.toBeInTheDocument();
  await userEvent.type(screen.getByRole("searchbox"), "PROJECT");
  expect(screen.queryByRole("link", {name: /Planning/})).not.toBeInTheDocument();
  expect(screen.getByRole("link", {name: /Project channel/})).toBeInTheDocument();
});

it("keeps a failed read distinct from an empty list and retries explicitly", async () => {
  api.listConversations.mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce([]);
  mount();
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load conversations");
  expect(screen.queryByText("No conversations yet")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", {name: "Retry"}));
  expect(await screen.findByText("No conversations yet")).toBeInTheDocument();
  expect(api.listConversations).toHaveBeenCalledTimes(2);
});

const snapshot: WorkActivity = {
  revision: 1, main_session_id: null, next_cursor: null, sessions: [], latest_tool: null,
  node_connection_state: "online", record_sync_state: "current", main_execution: "waiting_permission",
  running_count: 2, waiting_permission_count: 1,
};

function overview({personal = false, single = false, client = createTestQueryClient()} = {}) {
  const config = {
    ...savedAgentConfig({signature: "Organizes research", work_mode: single ? "single_thread" : "global"}),
    reasoning_effort: null, model_fallbacks: [],
  };
  render(withMemoryRouter(client, <AgentOverviewPanel config={config} personal={personal} model="model-1"
    runtimes={[]} nodeName="Mini" nodeState="online" onOpen={onOpen} onConfigure={vi.fn()} />));
  return client;
}

it("keeps the main assistant's permission state separate from delegated counts", async () => {
  activity.mockResolvedValue(snapshot);
  overview();
  expect(await screen.findByText("Waiting for permission")).toBeVisible();
  expect(screen.getByText("Delegated · 2 running · 1 awaiting permission")).toBeVisible();
  await userEvent.click(screen.getByRole("button", {name: "View work"}));
  expect(onOpen).toHaveBeenCalledWith("work");
});

it.each([
  {record_sync_state:"catching_up", running_count:2, waiting_permission_count:1},
  {record_sync_state:"unknown", running_count:2, waiting_permission_count:1},
  {record_sync_state:"current", running_count:null, waiting_permission_count:1},
  {record_sync_state:"current", running_count:2, waiting_permission_count:null},
])("withholds unconfirmed counts and keeps the main status · %j", async patch => {
  activity.mockResolvedValue({...snapshot, ...patch, main_execution: "running"});
  overview();
  expect(await screen.findByText("Working")).toBeVisible();
  expect(screen.getByText(/Delegated work/)).toBeVisible();
  expect(screen.queryByText(/\d+ running|\d+ awaiting permission/)).toBeNull();
});

it("never reuses online execution facts offline or after a failed read", async () => {
  activity.mockResolvedValueOnce({...snapshot, node_connection_state:"offline"}).mockRejectedValue(new Error("lost"));
  const client = overview();
  expect(await screen.findByText("Device offline")).toBeVisible();
  expect(screen.queryByText("Waiting for permission")).toBeNull();
  await client.invalidateQueries();
  expect(await screen.findByText("Work status unavailable")).toBeVisible();
  expect(screen.queryByText(/\d+ running/)).toBeNull();
});

it("does not duplicate navigation or fetch global activity on single-thread profiles", async () => {
  overview({single:true});
  expect(activity).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", {name:"View work"})).toBeNull();
  expect(screen.queryByRole("button", {name:"Manage skills"})).toBeNull();
  expect(screen.queryByRole("button", {name:"Edit settings"})).toBeNull();
});

it("shows only confirmed active work titles and drops them during sync", async () => {
  const sessions = ["Verify receipts","   ","Archived work"].map((title, i) => ({
    session_id:String(i), title, status:i === 2 ? "completed" : "running",
    parent_session_id:null, turn_id:null, last_active_at:null,
  }));
  activity.mockResolvedValue({...snapshot,sessions});
  const client = overview();
  expect(await screen.findByText("Verify receipts")).toBeVisible();
  expect(screen.queryByText("Archived work")).toBeNull();
  activity.mockResolvedValue({...snapshot,sessions,record_sync_state:"catching_up"});
  await client.invalidateQueries();
  await waitFor(() => expect(screen.queryByText("Verify receipts")).toBeNull());
});

it("keeps personal assistant copy independent of a saved signature", async () => {
  activity.mockResolvedValue({...snapshot, main_execution:"unknown", running_count:0, waiting_permission_count:0});
  overview({personal:true});
  expect(await screen.findByText("Status unconfirmed")).toBeVisible();
  expect(screen.queryByText("Organizes research")).toBeNull();
  expect(document.querySelector(".agent-cover")).toBeNull();
});

it("checks again before presenting activity cached by an earlier visit", async () => {
  const client = createTestQueryClient();
  client.setQueryData(["chat-work-activity", "agent-core-1"], snapshot);
  activity.mockResolvedValue({...snapshot, main_execution:"idle", running_count:0, waiting_permission_count:0});
  overview({client});
  expect(screen.queryByText("Waiting for permission")).toBeNull();
  expect(await screen.findByText("Assistant idle")).toBeVisible();
  expect(screen.queryByText("No active delegated work")).toBeNull();
});
