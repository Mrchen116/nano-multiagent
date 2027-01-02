import { httpFixture } from "../../../test/http-fixture";
import { createTestQueryClient, withMemoryDataRouter } from "../../../test/query-providers";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import * as wechat from "./wechat-channel-setup-api";
import * as agentApi from "./im-agent-config-api";
import { confirmedSettingsRead, nodeCapabilities, savedAgentConfig } from "../../../test/agent-settings-fixtures";
import { AgentProfilePage } from "./agent-profile-page";
import { NewChatModal } from "../../chat/components/new-chat-modal";
import { NewGroupModal } from "../../chat/components/new-group-modal";
import { useAuthStore } from "../../auth/auth-store";
import { setLanguage } from "../../../i18n";

vi.mock("../../../realtime/user-stream", () => ({ subscribeUserStream: () => () => {} }));

const visitor = {id:"visitor",membership_status:"active" as const,team_role: "admin" as const, is_company_admin: true,username:"visitor",display_name:"Visitor",owner_id:"visitor",locale:"en",default_entry_node_id:null,owned_node_ids:[],created_at:""};
const contact = {user_id:"agent-user",kind:"agent",agent_id:"colleague-agent",owner_id:"colleague",owner_display_name:"Colleague",display_name:"Muse",node_name:"Workstation",status:"online",work_mode:"global"};
function directConversation(id:string) {
  return {id,title:'Private conversation',type:'direct',direct_kind:'user-agent',participants:[],participant_ids:[],
    owner_id:'viewer',creator_id:'viewer',created_at:'2026-01-01',is_pinned:false,is_muted:false,unread_count:0,
    last_message_preview:null,last_message_at:null};
}
function response(data: unknown) { return new Response(JSON.stringify(data), {headers:{"Content-Type":"application/json"}}); }
function view(element: React.ReactNode, path = "/settings/agents/colleague-agent") {
  const client = createTestQueryClient();
  const rendered = render(withMemoryDataRouter(
    client,
    <Routes><Route path="/settings/agents" element={<h1>Agent list</h1>} /><Route path="/settings/agents/:agentId" element={element} /><Route path="/chat/:conversationId" element={<p>New private chat</p>} /></Routes>,
    { initialEntries: [path] },
  ));
  return { ...rendered, client };
}
beforeEach(async () => {
  await act(async () => setLanguage("en"));
  useAuthStore.getState().setSession({user:visitor,access_token:"visitor-token",});
});
afterEach(() => { vi.unstubAllGlobals(); useAuthStore.getState().clear(); });

it("opens another person's global Agent Work without requesting management configuration", async () => {
  const calls: string[] = [];
  vi.stubGlobal("fetch", httpFixture(async url => {
    calls.push(url);
    if (url.includes("/contacts?")) return response({items:[contact],next_cursor:null});
    if (url.endsWith("/conversations")) return response({items:[]});
    if (url.includes("/work?view=summary")) return response({root_agent_id:contact.agent_id,main_session_id:null,revision:1,node_connection_state:"online",main_execution:"idle",latest_main_usage:null,other_executions:[],turns:[],next_cursor:null});
    return new Response(null,{status:404});
  }));
  view(<AgentProfilePage />);
  expect(await screen.findByRole("heading",{name:"Muse"})).toBeVisible();
  expect(screen.queryByRole("button",{name:"Config"})).toBeNull();
  await userEvent.click(screen.getByRole("button",{name:"Work"}));
  await waitFor(() => expect(calls.some(url=>url.includes("/agents/colleague-agent/work?view=summary"))).toBe(true));
  expect(calls.some(url => !url.endsWith("/auth/config") && /\/config|\/capabilities|\/nodes/.test(url))).toBe(false);
});

it("allows an account with no Gateway to message someone else's Agent using its public identity", async () => {
  const bodies: unknown[] = [];
  vi.stubGlobal("fetch", httpFixture(async (url, init) => {
    if (url.includes("/contacts?")) return response({items:[contact],next_cursor:null});
    if (url.endsWith("/conversations") && init?.method === "POST") { bodies.push(JSON.parse(String(init.body))); return response(directConversation("my-dm")); }
    return response({items:[]});
  }));
  view(<AgentProfilePage />);
  await userEvent.click(await screen.findByRole("button",{name:"Message"}));
  expect(await screen.findByText("New private chat")).toBeVisible();
  expect(bodies).toEqual([{title:"Muse",type:"direct",participants:[{type:"user",id:"visitor"},{type:"agent",id:"colleague-agent"}]}]);
});

it("finds a person on a later contacts page and keeps mixed group actors distinct", async () => {
  const chosen = vi.fn(async () => {});
  const human = {user_id:"person-b",kind:"human",display_name:"Bo",username:"bo"};
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input),"http://localhost");
    return response(url.searchParams.has("cursor") ? {items:[human],next_cursor:null} : {items:[contact],next_cursor:"page-two"});
  }));
  const modal = view(<NewChatModal onClose={() => {}} onSelect={chosen} />);
  await userEvent.click(await screen.findByRole("button",{name:/Bo/}));
  expect(chosen).toHaveBeenCalledWith(human);
  modal.unmount();
  const create = vi.fn();
  render(<NewGroupModal agents={[{agent_id:"person-b",display_name:"Bo",kind:"human"},{agent_id:"own-agent",display_name:"Iris",kind:"agent",status:"online"}]} onClose={()=>{}} onCreate={create}/>);
  await userEvent.click(screen.getByLabelText("Bo"));
  await userEvent.click(screen.getByLabelText("Iris"));
  await userEvent.click(screen.getByRole("button",{name:/Create group/}));
  expect(create).toHaveBeenCalledWith({visibility:"public",agentIds:["own-agent"],userIds:["person-b"]});
});


it("opens the owner's Work while configuration inspection is unavailable", async () => {
  const calls: string[] = [];
  vi.stubGlobal("fetch", httpFixture(async url => {
    calls.push(url);
    if(url.includes("/contacts?")) return response({items:[{...contact,owner_id:visitor.id}],next_cursor:null});
    if(url.includes("/work?view=summary")) return response({root_agent_id:contact.agent_id,main_session_id:null,revision:1,node_connection_state:"online",main_execution:"idle",latest_main_usage:null,other_executions:[],turns:[],next_cursor:null});
    if(url.endsWith("/conversations")) return response({items:[]});
    return new Response(null,{status:503});
  }));
  view(<AgentProfilePage />, "/settings/agents/colleague-agent?view=work");
  expect(await screen.findByRole("heading",{name:"Muse"})).toBeVisible();
  expect(await screen.findByRole("button",{name:"Config"})).toBeVisible();
  expect(calls.some(url=>url.includes("/settings") || url.includes("/capabilities"))).toBe(false);
});

it("shows the top-bar brake on the owner's Work view and hides it for non-owners or active deletion", async () => {
  let lifecycle = {agent_id: contact.agent_id, desired: "enabled", observed: "enabled", revision: 1, applied_revision: 1, disabled_through_revision: 0, actor_user_id: null, request_id: null, requested_at: "now", process_instance_id: null, confirmed_at: null, error_code: null, error_detail: null};
  let deletionInProgress = false;
  vi.stubGlobal("fetch", httpFixture(async (url, init) => {
    if (url.includes("/contacts?")) return response({items:[{...contact, owner_id: visitor.owner_id}], next_cursor:null});
    if (url.includes("/work?view=summary")) return response({root_agent_id:contact.agent_id,main_session_id:null,revision:1,node_connection_state:"online",main_execution:"idle",latest_main_usage:null,other_executions:[],turns:[],next_cursor:null});
    if (url.endsWith("/lifecycle")) {
      if (init?.method === "PUT") lifecycle = {...lifecycle, desired: "disabled", observed: "disabled", revision: 2, applied_revision: 2};
      return response(lifecycle);
    }
    if (url.endsWith("/deletion")) {
      return response(deletionInProgress
        ? {agent_id: contact.agent_id, eligible: false, revision: 2, profile_version: 1, operation: {operation_id: "del-1", state: "deleting", delete_workspace: false}}
        : {agent_id: contact.agent_id, eligible: true, revision: 2, profile_version: 1});
    }
    if (url.endsWith("/conversations")) return response({items:[]});
    return new Response(null, {status: 404});
  }));
  const ownWork = view(<AgentProfilePage />, "/settings/agents/colleague-agent?view=work");
  await userEvent.click(await screen.findByRole("button", {name: "Manage Muse"}));
  expect(screen.getByRole("button", {name: "Restart assistant"})).toBeEnabled();
  await userEvent.click(screen.getByRole("button", {name:"Disable assistant"}));
  expect(screen.getByRole("dialog")).toHaveTextContent("Disable Muse?");
  await userEvent.click(screen.getByRole("button", {name: "Confirm disable"}));
  expect(await screen.findByRole("button", {name: "Enable Agent Muse"})).toBeVisible();
  ownWork.unmount();

  deletionInProgress = true;
  const deletingWork = view(<AgentProfilePage />, "/settings/agents/colleague-agent?view=work");
  expect(await screen.findByText("Deleting permanently…")).toBeVisible();
  expect(screen.queryByRole("button", {name: /Enable Agent|Disable Agent|Manage Muse/})).toBeNull();
  deletingWork.unmount();
});

it("explains an exact deleted Work link even when the Agent is no longer in contacts", async () => {
  const fetch = httpFixture(async url => {
    if (url.includes("/contacts?")) return response({ items: [], next_cursor: null });
    if (url.includes("/work?view=summary&message_id=old-message")) {
      return Response.json({ detail: { code: "agent_execution_deleted" } }, { status: 410 });
    }
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);
  view(<AgentProfilePage />, "/settings/agents/colleague-agent?view=work&message_id=old-message");
  expect(await screen.findByText("Execution record deleted")).toBeVisible();
  expect(fetch.mock.calls.some(([url]) => String(url).includes("/deletion"))).toBe(false);
});

it("keeps showing the accepted deletion as the lifecycle and contact disappear", async () => {
  const ownAgent = {...contact, owner_id:visitor.id};
  const deletionKey = ["agent-deletion", visitor.id, ownAgent.agent_id];
  const lifecycleKey = ["agent-lifecycle", visitor.id, ownAgent.agent_id];
  const contactsKey = ["contacts", visitor.id, "agents"];
  const deleting = {
    agent_id: ownAgent.agent_id, eligible:false, revision:2, profile_version:1,
    operation:{operation_id:"remove-muse",state:"deleting",delete_workspace:false},
  };
  let lifecycleRemoved = false;
  let finished = false;
  vi.stubGlobal("fetch", httpFixture(async url => {
    if (url.includes("/contacts?")) return response({items:[ownAgent],next_cursor:null});
    if (url.endsWith("/lifecycle") && !lifecycleRemoved) return response({desired:"disabled",observed:"disabled",revision:2,applied_revision:2});
    if (url.endsWith("/deletion")) return response(finished
      ? {...deleting, operation:{...deleting.operation,state:"deleted"}} : deleting);
    return new Response(null, { status: 404 });
  }));
  const {client} = view(<AgentProfilePage />);
  await waitFor(() => expect(client.getQueryData(contactsKey)).toBeDefined());
  await act(async () => {
    client.setQueryData(deletionKey, deleting);
  });
  lifecycleRemoved = true;
  await act(async () => { await client.invalidateQueries({queryKey:lifecycleKey}); });
  expect(client.getQueryState(lifecycleKey)?.status).toBe("error");
  expect(client.getQueryData(contactsKey)).toEqual([ownAgent]);
  expect(await screen.findByText("Deleting permanently…")).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  await act(async () => { client.setQueryData(contactsKey, []); });
  await waitFor(() => expect(client.getQueryState(deletionKey)?.fetchStatus).toBe("idle"));
  expect(await screen.findByText("Deleting permanently…")).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  // A late directory read can return the old row before the deletion receipt.
  await act(async () => { client.setQueryData(contactsKey, [ownAgent]); });
  finished = true;
  await act(async () => { await client.invalidateQueries({queryKey:deletionKey}); });
  expect(await screen.findByRole("heading", { name:"Agent list" })).toBeVisible();
  expect(client.getQueryData(contactsKey)).toEqual([]);
});

it("lets a teammate message an Agent's human owner via owner_user_id and hides Work/Device on another user's public PA", async () => {
  const bodies: unknown[] = [];
  const specialistWithSeparateOwnerId = {
    ...contact,
    owner_id: "legacy-owner-o2",
    owner_user_id: "u-colleague",
    owner_display_name: "Lin Xia", signature: "Your writing partner"
  };
  const colleagueHuman = { user_id: "u-colleague", kind: "human", display_name: "Lin Xia", username: "linxia" };
  vi.stubGlobal("fetch", httpFixture(async (url, init) => {
    if (url.includes("kind=agent")) return response({ items: [specialistWithSeparateOwnerId], next_cursor: null });
    if (url.includes("kind=human")) return response({ items: [colleagueHuman], next_cursor: null });
    if (url.endsWith("/conversations") && init?.method === "POST") {
      bodies.push(JSON.parse(String(init.body)));
      return response(directConversation("owner-dm"));
    }
    return response({ items: [] });
  }));
  const first = view(<AgentProfilePage />);
  expect(await screen.findByRole("link",{name:/Lin Xia/})).toHaveAttribute("href","/people/u-colleague");
  const ownerBtn = await screen.findByRole("button", { name: "Message Lin Xia" });
  expect(screen.getByText(/Lin Xia \(@linxia\)/)).toBeVisible();
  expect(document.querySelector(".agent-cover")).toBeNull();
  expect(document.querySelector(".im-agent-panel-header .agent-overview-signature")).toHaveTextContent("Your writing partner");
  await userEvent.click(ownerBtn);
  expect(await screen.findByText("New private chat")).toBeVisible();
  expect(bodies).toEqual([{ title: "Lin Xia", type: "direct", participants: [{ type: "user", id: "visitor" }, { type: "user", id: "u-colleague" }] }]);
  first.unmount();

  const publicPa = {
    user_id: "pa-user",
    kind: "agent",
    role: "personal",
    agent_id: "colleague-pa",
    owner_id: "legacy-owner-o2",
    owner_user_id: "u-colleague",
    owner_display_name: "Lin Xia",
    display_name: "Lin PA", signature: "Hidden",
    status: "online",
    work_mode: "global"
  };
  vi.stubGlobal("fetch", httpFixture(async url => {
    if (url.includes("kind=agent")) return response({ items: [publicPa], next_cursor: null });
    if (url.includes("kind=human")) return response({ items: [colleagueHuman], next_cursor: null });
    return response({ items: [] });
  }));
  view(<AgentProfilePage />, "/settings/agents/colleague-pa");
  expect(await screen.findByRole("heading", { name: "Lin PA" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Work" })).toBeNull();
  expect(screen.queryByText("Hidden")).toBeNull();
  expect(document.querySelector(".agent-cover, .agent-overview-signature")).toBeNull();
  expect(screen.queryByText("Device")).toBeNull();
});

it("keeps an already-loaded agent profile and work view mounted when background contacts polling fails", async () => {
  let failContacts = false;
  vi.stubGlobal("fetch", httpFixture(async url => {
    if (url.includes("/contacts?")) {
      if (failContacts) return new Response(null, { status: 503 });
      return response({ items: [contact], next_cursor: null });
    }
    if (url.endsWith("/conversations")) return response({ items: [] });
    if (url.includes("/work?view=summary")) {
      return response({
        root_agent_id: contact.agent_id,
        main_session_id: null,
        revision: 1,
        node_connection_state: "online",
        main_execution: "idle",
        latest_main_usage: null,
        other_executions: [],
        turns: [],
        next_cursor: null,
      });
    }
    return new Response(null, { status: 404 });
  }));
  const { client } = view(<AgentProfilePage />, "/settings/agents/colleague-agent?view=work");
  expect(await screen.findByRole("heading", { name: "Muse" })).toBeVisible();

  failContacts = true;
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["contacts", visitor.id, "agents"] });
  });

  expect(screen.getByRole("heading", { name: "Muse" })).toBeVisible();
  expect(screen.queryByText(/Failed to load/i)).not.toBeInTheDocument();
  expect(await screen.findByText(/Could not refresh/i)).toBeVisible();
});

it("filters the complete directory without per-key requests and drops revoked matches", async () => {
  const fetch = vi.fn(async () => response({items:[
    {...contact, signature:"Älpha studio"},
    {user_id:"person-b",kind:"human",display_name:"Bo",username:"bob"},
  ],next_cursor:null}));
  vi.stubGlobal("fetch", fetch);
  const {client} = view(<NewChatModal onClose={() => {}} onSelect={async () => {}} />);
  await screen.findByText("Muse");
  const input = screen.getByRole("searchbox");
  await userEvent.type(input,"@BO");
  expect(screen.getByText("Bo")).toBeVisible();
  expect(screen.queryByText("Muse")).toBeNull();
  await userEvent.clear(input);
  await userEvent.type(input,"älpha");
  expect(screen.getByText("Muse")).toBeVisible();
  expect(screen.queryByText("Bo")).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
  act(() => client.setQueryData(["contacts", visitor.id], []));
  await waitFor(() => expect(screen.queryByText("Muse")).toBeNull());
});

it.each(["access removed", "account switched"])("keeps the owner's WeChat code across a directory reset and cancels when %s", async reason => {
  const own = {...contact, owner_id: visitor.id};
  const queryKey = ["contacts", visitor.id, "agents"];
  const setup = vi.spyOn(wechat, "setupWeChatChannel").mockResolvedValue({
    setup_id: "scan-1", state: "need_verify_code",
  });
  vi.spyOn(agentApi, "getAgentDetailState").mockResolvedValue({
    config: { ...savedAgentConfig({agent_id: own.agent_id, owner_id: visitor.id}), model_fallbacks: [], reasoning_effort: null },
    capabilities: nodeCapabilities(),
    ...confirmedSettingsRead(),
  });
  vi.spyOn(agentApi, "listAgentChannels").mockResolvedValue([]);
  onTestFinished(() => { vi.restoreAllMocks(); });
  vi.stubGlobal("fetch", httpFixture(async url => {
    if (url.includes("/contacts?")) return response({items:[own], next_cursor:null});
    return new Response(null, {status:404});
  }));
  const {client} = view(<AgentProfilePage />, "/settings/agents/colleague-agent?view=channels");
  const user = userEvent.setup();
  const panel = within(await screen.findByTestId("agent-channels-panel"));
  await user.click(panel.getByRole("button", {name:"Add connection"}));
  await user.click(panel.getByRole("button", {name:/WeChat/}));
  const pin = await panel.findByLabelText(/numeric verification code/);
  const confirm = panel.getByRole("button", {name:"Confirm binding"});
  await user.type(pin, "123456");

  // contacts.changed without a delta resets this query before the replacement arrives.
  await act(async () => { client.getQueryCache().find({queryKey})!.reset(); });
  await waitFor(() => expect(confirm).toBeDisabled());
  expect(pin).toBeVisible();
  expect(screen.getByRole("button", {name: "Message"})).toBeDisabled();
  await act(async () => { client.setQueryData(queryKey, [own]); });
  await waitFor(() => expect(confirm).toBeEnabled());
  expect(pin).toBeVisible();
  expect(pin).toHaveValue("123456");
  expect(setup.mock.calls.map(([,req]) => req.action)).toEqual(["start"]);

  await act(async () => {
    if (reason === "access removed") client.setQueryData(queryKey, []);
    else useAuthStore.setState({ user: { ...visitor, id: "other", owner_id: "other" } });
  });
  await waitFor(() => expect(pin).not.toBeInTheDocument());
  expect(setup.mock.calls.map(([,req]) => req.action)).toEqual(["start", "cancel"]);
  expect(setup.mock.calls[1][1]).toMatchObject({setup_id:"scan-1"});
});
