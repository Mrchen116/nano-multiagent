import { taskReceipt } from '../../test/task-receipt';
import { conversationFixture } from '../../test/conversation';
import { createTestQueryClient, withQueryClient } from "../../test/query-providers";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguage } from "../../i18n";
import { TEST_ACCESS_TOKEN, TEST_AUTH_USER } from "../../test/render-router";
import { useAuthStore } from "../auth/auth-store";
import { TaskEditor } from "./task-editor";
import type { TaskGraph, TaskNode } from "./task-graphs-api";

const root: TaskNode = { id: "n1", container_id: null, title: "Release", description: "Original", mode: "dag", status: "todo", result: "", derived_from_id: null, selected_candidate_id: null, selection_reason: "", links: [], order: 0, created_at: "2026-10-12", updated_at: "2026-10-12", updated_by: "Owner", last_chat_id: "group", last_chat_title: "Team", assignee: {type:"agent",id:"a"}, can_edit: true };
const graph: TaskGraph = { schema_version:2, graph_id:"tg_test", root_node_id:"n1", revision:9, nodes:[root], dependencies:[], created_at:"2026-10-12", updated_at:"2026-10-12", updated_by:"Owner", relative_url:"/tasks/tg_test", conversation:{id:"group",title:"Team",visibility:"public",is_member:true,can_write:true,dissolved_at:null} };
const members = conversationFixture("group","Team",{ participants: [{type:"user",id:"u",display_name:"Human"},{type:"agent",id:"a",display_name:"Agent A"},{type:"agent",id:"stale",display_name:"Stale",is_stale:true}] });
let writes: Record<string, any>[];
let rejectFirst: boolean;
beforeEach(() => {
  setLanguage("en");
  useAuthStore.getState().setSession({ access_token:TEST_ACCESS_TOKEN, user:TEST_AUTH_USER });
  writes=[]; rejectFirst=false;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      writes.push(JSON.parse(init.body as string));
      if (rejectFirst && writes.length === 1) return Response.json({detail:{code:"version_conflict",message:"Conflict"}},{status:409});
      return Response.json(taskReceipt('tg_test',11));
    }
    if (url.includes("/task-graphs/")) return Response.json({...graph,revision:10,nodes:[{...root,description:"A teammate changed this",assignee:{type:"user",id:"u"}}]});
    if (url.endsWith("/conversations")) return Response.json({items:[conversationFixture("group","Team",{can_write:true}),conversationFixture("readonly","Read only",{can_write:false})]});
    return Response.json(members);
  }));
});
afterEach(() => vi.unstubAllGlobals());
function renderEditor(target: Parameters<typeof TaskEditor>[0]["target"]) {
  const saved=vi.fn();
  render(withQueryClient(createTestQueryClient(), <TaskEditor target={target} onClose={vi.fn()} onSaved={saved}/>));
  return saved;
}
it("keeps the draft after a revision conflict and retries only after reading and explicit confirmation", async () => {
  rejectFirst=true;
  const saved=renderEditor({graph,node:root});
  expect(screen.queryByLabelText("Rework reason (required)")).not.toBeInTheDocument();
  expect(screen.queryByText(/Assign only to current conversation members/i)).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Assignee rules" }));
  expect(screen.getByRole("tooltip")).toHaveTextContent("Assign only to current conversation members");
  await userEvent.clear(screen.getByLabelText("Goal description"));
  await userEvent.type(screen.getByLabelText("Goal description"),"My draft");
  await userEvent.click(screen.getByRole("button",{name:"Save"}));
  expect(await screen.findByRole("alert")).toHaveTextContent("draft is kept");
  expect(screen.getByLabelText("Goal description")).toHaveValue("My draft");
  expect(screen.getByRole("button",{name:"Save"})).toBeDisabled();
  expect(writes).toHaveLength(1);
  await userEvent.click(screen.getByRole("button",{name:"Read latest record"}));
  await screen.findByText("A teammate changed this");
  expect(screen.getByLabelText("Goal description")).toHaveValue("My draft");
  expect(writes).toHaveLength(1);
  await userEvent.click(screen.getByRole("button",{name:"Confirm and retry"}));
  await waitFor(()=>expect(saved).toHaveBeenCalledWith("tg_test"));
  expect(writes[0].base_revision).toBe(9);
  expect(writes[1].base_revision).toBe(10);
  expect(writes[1].request_key).not.toBe(writes[0].request_key);
  expect(writes[1].operations).toContainEqual({op:"update_task",node_id:"n1",patch:expect.objectContaining({description:"My draft"})});
});
it("creates a child unassigned without inheriting its parent's owner and expands result on demand", async () => {
  const saved=renderEditor({graph,parent:root});
  expect(screen.getByLabelText("Task description")).toBeInTheDocument();
  expect(screen.queryByLabelText("Progress & result")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "+ Add progress or result" }));
  await userEvent.type(screen.getByLabelText("Progress & result"), "Initial spike done");
  await userEvent.type(screen.getByLabelText("Title"),"Check deployment");
  await screen.findByRole("option",{name:"Human"});
  const owners=screen.getByLabelText("Assignee");
  expect(owners).toHaveValue("");
  expect(within(owners).queryByRole("option",{name:"Stale"})).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button",{name:"Save"}));
  await waitFor(()=>expect(saved).toHaveBeenCalled());
  expect(writes[0].operations).toContainEqual(expect.objectContaining({op:"add_task",container_id:"n1",assignee:null,title:"Check deployment",result:"Initial spike done"}));
});
it("offers only writable conversations for a root and sends its fixed ownership and member assignment", async () => {
  renderEditor({});
  await screen.findByRole("option",{name:"Team"});
  expect(screen.queryByRole("option",{name:"Read only"})).not.toBeInTheDocument();
  await userEvent.selectOptions(screen.getByLabelText("Owning conversation"),"group");
  await screen.findByRole("option",{name:"Human"});
  await userEvent.selectOptions(screen.getByLabelText("Assignee"),"user:u");
  await userEvent.type(screen.getByLabelText("Title"),"New goal");
  await userEvent.click(screen.getByRole("button",{name:"Save"}));
  await waitFor(()=>expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({conversation_id:"group",title:"New goal",assignee:{type:"user",id:"u"},mode:"dag"});
});
it("requires a rework reason when claiming completed work", async () => {
  renderEditor({graph,node:{...root,status:"done"},claim:true});
  await userEvent.click(screen.getByRole("button",{name:"Save"}));
  expect(await screen.findByRole("alert")).toHaveTextContent("rework reason");
  expect(writes).toHaveLength(0);
  await userEvent.type(screen.getByLabelText("Rework reason (required)"),"Validation failed");
  await userEvent.click(screen.getByRole("button",{name:"Save"}));
  await waitFor(()=>expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({change_note:"Validation failed",operations:expect.arrayContaining([{op:"claim_task",node_id:"n1"}])});
});

it("preserves an existing wait when saving other fields without offering a new wait", async () => {
  const waiting = {...root, status: "waiting" as const, wait: {reason:"Await budget approval, then purchase",schedule_id:"s",owner_agent_id:"a",session_id:"main",next_check_at:"2026-10-22T12:00:00Z"}};
  renderEditor({graph,node:waiting});
  expect(screen.getByLabelText("Status")).toHaveValue("waiting");
  await userEvent.clear(screen.getByLabelText("Title"));
  await userEvent.type(screen.getByLabelText("Title"),"Budget check");
  await userEvent.click(screen.getByRole("button",{name:"Save"}));
  await waitFor(()=>expect(writes).toHaveLength(1));
  expect(writes[0].operations[0].patch).toMatchObject({title:"Budget check",status:"waiting"});
  expect(writes[0].operations[0].patch).not.toHaveProperty("wait");
});
it("does not offer waiting for a new task", async () => {
  renderEditor({graph,parent:root});
  expect(within(screen.getByLabelText("Status")).queryByRole("option",{name:"Waiting"})).not.toBeInTheDocument();
});
it("supports creating a single-card root with mode 'none' and exposes all 8 non-waiting statuses", async () => {
  renderEditor({ defaultMode: "none", initialTitle: "Quick errand" });
  expect(screen.getByLabelText("Title")).toHaveValue("Quick errand");
  const statusSelect = screen.getByLabelText("Status");
  for (const label of ["Proposed", "To do", "Advancing", "In review", "Stashed", "Paused", "Done", "Closed"]) {
    expect(within(statusSelect).getByRole("option", { name: label })).toBeInTheDocument();
  }
  await screen.findByRole("option", { name: "Team" });
  await userEvent.selectOptions(screen.getByLabelText("Owning conversation"), "group");
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({ conversation_id: "group", title: "Quick errand", mode: "none", status: "todo" });
});

it("edits waiting condition while passing untouched expires_at verbatim, supports clearing expires_at, and omits wait when leaving waiting", async () => {
  const originalExpiry = "2026-12-08T23:59:59+08:00";
  const waitingNode: TaskNode = {
    ...root,
    status: "waiting",
    wait: {
      reason: "If XX reaches out tomorrow, check flights",
      kind: "event_cue",
      condition: "XX reaches out tomorrow",
      expires_at: originalExpiry,
      source_message_ids: ["01abc2ef"],
      schedule_id: "sched-1",
      owner_agent_id: "a",
      session_id: "main",
      next_check_at: "2026-12-08T15:00:00Z",
    },
  };
  const { unmount } = render(
    withQueryClient(createTestQueryClient(), <TaskEditor target={{ graph, node: waitingNode }} onClose={vi.fn()} onSaved={vi.fn()} />),
  );
  const condInput = screen.getByLabelText("Trigger / release condition");
  await userEvent.clear(condInput);
  await userEvent.type(condInput, "XX reaches out about flights or hotel");
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].operations[0].patch.wait).toEqual({
    reason: "If XX reaches out tomorrow, check flights",
    kind: "event_cue",
    condition: "XX reaches out about flights or hotel",
    expires_at: originalExpiry,
    source_message_ids: ["01abc2ef"],
    schedule_id: "sched-1",
    owner_agent_id: "a",
    session_id: "main",
    next_check_at: "2026-12-08T15:00:00Z",
  });
  unmount();

  // Clearing expires_at sends expires_at: null
  writes = [];
  const { unmount: unmount2 } = render(
    withQueryClient(createTestQueryClient(), <TaskEditor target={{ graph, node: waitingNode }} onClose={vi.fn()} onSaved={vi.fn()} />),
  );
  await userEvent.click(screen.getByRole("button", { name: "Clear deadline" }));
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].operations[0].patch.wait.expires_at).toBeNull();
  unmount2();

  // Changing status away from waiting hides waiting fieldset and omits wait from patch
  writes = [];
  render(
    withQueryClient(createTestQueryClient(), <TaskEditor target={{ graph, node: waitingNode }} onClose={vi.fn()} onSaved={vi.fn()} />),
  );
  await userEvent.selectOptions(screen.getByLabelText("Status"), "closed");
  expect(screen.queryByLabelText("Trigger / release condition")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].operations[0].patch.status).toBe("closed");
  expect(writes[0].operations[0].patch).not.toHaveProperty("wait");
});
