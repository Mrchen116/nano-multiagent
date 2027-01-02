import { createTestQueryClient, withQueryClient } from "../../test/query-providers";
import { testAuthUser } from "../../test/auth-user";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { UserStreamSubscriber } from "../../realtime/user-stream/user-stream-runtime";
import { useAuthStore } from "../auth/auth-store";
import type { Conversation } from "./chat-types";
import { useMembershipCache } from "./use-membership-cache";
import { draftFailures, interactionDraftRecord, noteDraftFailed, resetInteractionBackground } from './interaction-background';

const { list, me } = vi.hoisted(() => ({ list: vi.fn(), me: vi.fn() }));
vi.mock("../auth/auth-api", () => ({getMe:me}));
vi.mock("./chat-api", () => ({ listConversations: list }));
let subscriber: UserStreamSubscriber;
vi.mock("../../realtime/user-stream", () => ({
  subscribeUserStream: (value: UserStreamSubscriber) => { subscriber = value; return () => {}; }
}));
const key = ["chat", "conversations"];
function fixture() {
  const client = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => withQueryClient(client, children);
  const hook = renderHook(() => useMembershipCache(), { wrapper });
  return { client, ...hook };
}
function change(id = "removed") {
  act(() => subscriber.onEvent({ eventType: "conversation.membership_changed", payload: { conversation_id: id } }));
}
beforeEach(() => {
  resetInteractionBackground('owner');
  list.mockReset().mockResolvedValue([]);
  me.mockReset().mockImplementation(async () => useAuthStore.getState().user);
  useAuthStore.getState().setSession({ access_token: "token", user: testAuthUser("owner", "owner", "Owner") });
});

it("updates an already visible Agent outside Chat without crossing accounts or introducing a contact", () => {
  const { client } = fixture();
  const agent = {user_id:"a-user", agent_id:"a", status:"online", health:{state:"healthy"}};
  const agents = ["contacts", "owner", "agents"];
  const other = ["contacts", "other", "agents"];
  const pages = {pageParams:[undefined], pages:[{items:[{person:{user_id:"lin"}, agents:[agent]}]}]};
  client.setQueryData(["people-directory", "owner", ""], pages);
  client.setQueryData(["people-directory", "other", ""], pages);
  client.setQueryData(agents, [agent]);
  client.setQueryData(other, [agent]);
  for (const agent_id of ["a", "hidden"]) {
    act(() => subscriber.onEvent({eventType:"agent.status_changed", payload:{agent_id, status:"offline", health:null}}));
  }
  expect(client.getQueryData(agents)).toEqual([{...agent, status:"offline", health:null}]);
  expect(client.getQueryData(other)).toEqual([agent]);
  expect(client.getQueryData(["people-directory", "owner", ""])).toBe(pages);
  expect(client.getQueryData(["people-directory", "other", ""])).toEqual(pages);
});

it.each(["change","recovery"])("cancels stale profile reads and clears only the current viewer on %s", async reason => {
  const {client} = fixture();
  const profile = ["person-profile","owner","lin"];
  const other = ["person-profile","other","lin"];
  for (const key of [profile,other]) client.setQueryData(key, "old signature");
  let request!: AbortSignal;
  const pending = client.fetchQuery({queryKey:profile, queryFn:({signal}) => {
    request = signal;
    return new Promise(() => {});
  }}).catch(() => {});
  await act(async () => {
    if (reason === "recovery") await subscriber.onRecovery!();
    else subscriber.onEvent({eventType:"contacts.changed",payload:{},contactDelta:{removed_user_ids:["private"],upserts:[]}});
  });
  expect(request.aborted).toBe(true);
  await pending;
  expect(client.getQueryData(profile)).toBeUndefined();
  expect(client.getQueryData(other)).toBe("old signature");
});

it("drops revoked people and assistants immediately while keeping already loaded pages", () => {
  const { client } = fixture();
  const people = ["people-directory", "owner", ""];
  const row = (user_id: string) => ({ person: {user_id}, agents: [] });
  client.setQueryData(people, {pageParams:[undefined, "next"], pages:[
    {items:[row("removed"), row("keep")]}, {items:[{...row("second"), agents:[{user_id:"private", agent_id:"a"}]}]},
  ]});
  act(() => subscriber.onEvent({eventType:"contacts.changed", payload:{},
    contactDelta:{removed_user_ids:["removed", "private"], upserts:[]}}));
  act(() => subscriber.onEvent({eventType:"agent.status_changed", payload:{agent_id:"a",status:"online"}}));
  expect(client.getQueryData(people)).toEqual({pageParams:[undefined, "next"],
    pages:[{items:[row("keep")]}, {items:[row("second")]}]});
});

it('forgets retained private edits for revoked chats even while no chat pane is mounted', async () => {
  const removed = interactionDraftRecord('removed', 'card');
  removed.update({'$body':'private removed edit'}, true);
  noteDraftFailed('removed', 'card', 'conflict');
  const kept = interactionDraftRecord('kept', 'card');
  kept.update({'$body':'private kept edit'}, true);
  noteDraftFailed('kept', 'card', 'conflict');
  const {client} = fixture();
  client.setQueryData(key, [{id:'removed'}, {id:'kept'}]);
  list.mockResolvedValue([{id:'kept'}]);
  await act(async () => { await subscriber.onRecovery!(); });
  expect(removed.current).toBe(false);
  expect(removed.state).toEqual({});
  expect(draftFailures('removed')).toEqual([]);
  expect(kept.current).toBe(true);
  expect(kept.state).toEqual({'$body':'private kept edit'});
  expect(draftFailures('kept')).toEqual([{messageId:'card',reason:'conflict'}]);
});

it("coalesces a replay burst and immediately removes only the changed conversation's read caches", async () => {
  const { client } = fixture();
  client.setQueryData(["chat", "messages", "removed"], ["private"]);
  client.setQueryData(["chat", "message-process", "removed", 0, "owner", "m1"], ["private process"]);
  client.setQueryData(["chat", "conversation-detail", "removed", "owner"], { id: "removed" });
  client.setQueryData(["chat", "message-process", "kept", 0, "owner", "m1"], ["other process"]);
  for (let i = 0; i < 100; i++) change();
  expect(client.getQueryData(["chat", "messages", "removed"])).toBeUndefined();
  expect(client.getQueryData(["chat", "message-process", "removed", 0, "owner", "m1"])).toBeUndefined();
  expect(client.getQueryData(["chat", "conversation-detail", "removed", "owner"])).toBeUndefined();
  expect(client.getQueryData(["chat", "message-process", "kept", 0, "owner", "m1"])).toEqual(["other process"]);
  await waitFor(() => expect(client.getQueryData(key)).toEqual([]));
  expect(list).toHaveBeenCalledTimes(1);
});

it("retires old execution reads and refreshes only the reconciled message's cached process off-route", async () => {
  const { client } = fixture();
  const oldPage = ["chat", "messages", "chat", 1];
  const oldDetail = ["chat", "conversation-detail", "chat", "owner"];
  const oldProcess = ["chat", "message-process", "chat", 1, "owner", "m1"];
  const pendingProcess = ["chat", "message-process", "chat", 1, "owner", "late"];
  const newProcess = ["chat", "message-process", "chat", 2, "owner", "m1"];
  const otherProcess = ["chat", "message-process", "chat", 2, "owner", "m2"];
  for (const key of [oldPage, oldDetail, oldProcess, newProcess, otherProcess]) {
    client.setQueryData(key, { execution_cleanup_revision: 1 });
  }
  let pendingSignal: AbortSignal | undefined;
  const pending = client.fetchQuery({ queryKey: pendingProcess, queryFn: ({signal}) => {
    pendingSignal = signal;
    return new Promise(() => {});
  } }).catch(() => undefined);
  await act(async () => {
    await subscriber.onRecovery!({ maxEventId: 10, executionCleanupRevisions: { chat: 2 } });
  });
  expect(pendingSignal?.aborted).toBe(true);
  await pending;
  for (const key of [oldPage, oldDetail, oldProcess]) expect(client.getQueryData(key)).toBeUndefined();
  expect(client.getQueryData(newProcess)).toBeDefined();
  act(() => subscriber.onEvent({ eventType: "message.reconciled", payload: { conversation_id: "chat", message_id: "m1" } }));
  expect(client.getQueryState(newProcess)?.isInvalidated).toBe(true);
  expect(client.getQueryState(otherProcess)?.isInvalidated).toBe(false);
});

it("discards an in-flight authority response after a newer membership change and waits for fresh recovery", async () => {
  const resolvers: Array<(value: Conversation[]) => void> = [];
  list.mockImplementation(() => new Promise(resolve => resolvers.push(resolve)));
  const { client } = fixture();
  client.setQueryData(key, []);
  change();
  await waitFor(() => expect(resolvers).toHaveLength(1));
  for (let i = 0; i < 100; i++) change();
  const recovery = subscriber.onRecovery!();
  await act(async () => { resolvers[0]!([{ id: "removed" } as Conversation]); });
  await waitFor(() => expect(resolvers).toHaveLength(2));
  expect(client.getQueryData(key)).toEqual([]);
  await act(async () => { resolvers[1]!([]); await recovery; });
  expect(client.getQueryData(key)).toEqual([]);
  expect(list).toHaveBeenCalledTimes(2);
});

it("retries recovery after a failed authority read", async () => {
  list.mockRejectedValueOnce(new Error("offline"));
  const { client } = fixture();
  await expect(subscriber.onRecovery!()).rejects.toThrow("offline");
  await act(async () => { await subscriber.onRecovery!(); });
  expect(client.getQueryData(key)).toEqual([]);
  expect(list).toHaveBeenCalledTimes(2);
});

it("does not publish a late authority response after unmount", async () => {
  let resolve!: (value: Conversation[]) => void;
  list.mockImplementation(() => new Promise(done => { resolve = done; }));
  const { client, unmount } = fixture();
  const recovery = subscriber.onRecovery!();
  await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
  unmount();
  await act(async () => { resolve([{ id: "removed" } as Conversation]); await recovery; });
  expect(client.getQueryData(key)).toBeUndefined();
});

it("invalidates the conversation list once when a coalesced event batch fails", async () => {
  list.mockRejectedValue(new Error("offline"));
  const { client } = fixture();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  for (let i = 0; i < 100; i++) change();
  await waitFor(() => expect(invalidate).toHaveBeenCalled());
  expect(list).toHaveBeenCalledTimes(1);
  expect(invalidate).toHaveBeenCalledTimes(1);
});

it("processes user.profile_updated across routes and refreshes contacts on stream recovery", async () => {
  const { client } = fixture();
  for (const k of [
    ["contacts", "owner"],
    ["settings", "account"],
    ["chat", "messages", "c1"],
    ["company", "members"],
    ["task-graphs", "list"],
    ["personal-agent", "b1", "incidents"],
  ]) {
    client.setQueryData(k, { cached: true });
  }
  client.setQueryData(["chat", "conversations"], []);
  client.setQueryData(["contacts", "owner"], [{user_id:"owner",display_name:"Owner",kind:"human"}]);

  act(() => {
    subscriber.onEvent({
      eventType: "user.profile_updated",
      payload: {
        user_id: "owner",
        display_name: "Owner Renamed",
        avatar_version: "ff00aa11bb22",
      },
    });
  });

  expect(useAuthStore.getState().user).toMatchObject({
    display_name: "Owner Renamed",
    avatar_version: "ff00aa11bb22",
  });
  expect(client.getQueryData(["contacts", "owner"])).toMatchObject([{user_id:"owner",display_name:"Owner Renamed",avatar_version:"ff00aa11bb22"}]);
  for (const k of [
    ["settings", "account"],
    ["chat", "conversations"],
    ["chat", "messages", "c1"],
    ["company", "members"],
    ["task-graphs", "list"],
    ["personal-agent", "b1", "incidents"],
  ]) {
    expect(client.getQueryState(k)?.isInvalidated).toBe(true);
  }

  // Stream recovery also invalidates contacts for non-chat routes like /people.
  client.setQueryData(["contacts", "owner"], { fresh: true });
  expect(client.getQueryState(["contacts", "owner"])?.isInvalidated).toBe(false);
  await act(async () => {
    await subscriber.onRecovery!();
  });
  expect(client.getQueryState(["contacts", "owner"])?.isInvalidated).toBe(true);
});

it('keeps additions and revocations local to loaded account directories even during a stale read', async () => {
  const {client}=fixture();
  const mine=['contacts','owner'];
  const agent={kind:'agent' as const, agent_id:'pa',user_id:'agent',display_name:'PA'};
  const other=['contacts','other'];
  client.setQueryData(mine,[agent]);client.setQueryData(other,[agent]);
  client.setQueryData([...mine,'agents'],[agent]);
  client.setQueryData([...mine,'humans'],[]);
  let finish!: (v: unknown)=>void;
  const late=client.fetchQuery({queryKey:mine,staleTime:0,queryFn:()=>new Promise(resolve=>{finish=resolve})}).catch(()=>{});
  act(()=>subscriber.onEvent({eventType:'contacts.changed',payload:{},contactDelta:{
    upserts:[{kind:'human',user_id:'new',display_name:'Lin',username:'lin'}],removed_user_ids:['agent']}}));
  expect(client.getQueryData(mine)).toMatchObject([{user_id:'new'}]);
  expect(client.getQueryData([...mine,'agents'])).toEqual([]);
  expect(client.getQueryData([...mine,'humans'])).toMatchObject([{user_id:'new'}]);
  expect(client.getQueryData(other)).toEqual([agent]);
  finish([agent]);await late;
  expect(client.getQueryData(mine)).toMatchObject([{user_id:'new'}]);
  expect(list).not.toHaveBeenCalled();
});

it('updates preference order and active detail without a membership refresh', () => {
  const {client}=fixture(), detail=['chat','conversation-detail','a','owner'];
  client.setQueryData(key,[{id:'b',is_pinned:false},{id:'a',is_pinned:false}]);
  client.setQueryData(detail,{id:'a',is_muted:false});
  act(()=>subscriber.onEvent({eventType:'conversation.preference_updated',payload:{conversation_id:'a',is_muted:true,is_pinned:true}}));
  expect(client.getQueryData(key)).toMatchObject([{id:'a',is_muted:true,is_pinned:true},{id:'b'}]);
  expect(client.getQueryData(detail)).toMatchObject({is_muted:true,is_pinned:true});
  expect(list).not.toHaveBeenCalled();
});

it.each([
  {eventType:"contacts.changed", payload:{}},
  {eventType:"conversation.membership_changed", payload:{conversation_id:"project-room"}},
])("withdraws loaded directory pages and chat candidates after $eventType", async event => {
  const {client} = fixture();
  const people = ["people-directory", "owner", ""];
  const contacts = ["contacts", "owner"];
  const other = ["people-directory", "someone-else", ""];
  for (const key of [people, contacts, other]) client.setQueryData(key, ["previously visible"]);
  await act(async () => { subscriber.onEvent(event); });
  expect(client.getQueryData(people)).toBeUndefined();
  expect(client.getQueryData(contacts)).toBeUndefined();
  expect(client.getQueryData(other)).toEqual(["previously visible"]);
});


it("updates the shared crew projection when another administrator changes team settings", async () => {
  const current = useAuthStore.getState().user!;
  useAuthStore.getState().replaceUser({...current, team:{name:"Before",active_member_count:1,invite_enabled:false,public_application_enabled:false,pending_request_count:0}});
  const {client} = fixture();
  client.setQueryData(["team","settings"], {name:"Before", public_application_enabled:false});
  me.mockResolvedValue({...useAuthStore.getState().user,team:{name:"Design Crew",active_member_count:1,invite_enabled:false,public_application_enabled:true,pending_request_count:0}});
  await act(async () => subscriber.onEvent({eventType:"team.settings_changed",payload:{name:"Design Crew",public_application_enabled:true}}));
  expect(useAuthStore.getState().user?.team).toMatchObject({name:"Design Crew",public_application_enabled:true});
  expect(client.getQueryState(["team","settings"])?.isInvalidated).toBe(true);
});

// Whole projections prevent remote setting and membership events from mixing old counts with new policy.
it('keeps pending applications visible after another device closes applications and refreshes active counts after approval', async () => {
  const current = useAuthStore.getState().user!;
  const base={name:'Crew',active_member_count:1,invite_enabled:false,public_application_enabled:true,pending_request_count:0};
  useAuthStore.getState().replaceUser({...current,team:base});
  fixture();
  me.mockResolvedValue({...current,team:{...base,public_application_enabled:false,pending_request_count:1}});
  await act(async () => {
    subscriber.onEvent({eventType:'team.join_requests_changed',payload:{pending_count:1}});
    subscriber.onEvent({eventType:'team.settings_changed',payload:{name:'Crew',public_application_enabled:false}});
  });
  expect(useAuthStore.getState().user?.team).toMatchObject({active_member_count:1,public_application_enabled:false,pending_request_count:1});
  me.mockResolvedValue({...current,team:{...base,public_application_enabled:false,active_member_count:2,pending_request_count:0}});
  await act(async () => subscriber.onEvent({eventType:'contacts.changed',payload:{}}));
  expect(useAuthStore.getState().user?.team).toMatchObject({active_member_count:2,pending_request_count:0});
});

it("refreshes reader-specific mention previews on directory changes without a membership event", async () => {
  const {client} = fixture();
  client.setQueryData(key, [{id:"shared",last_message_preview:"@Eve"}]);
  list.mockResolvedValue([{id:"shared",last_message_preview:"@unknown"}]);
  await act(async () => {
    subscriber.onEvent({eventType:"contacts.changed",payload:{}});
    subscriber.onEvent({eventType:"contacts.changed",payload:{}});
  });
  await waitFor(() => expect(client.getQueryData(key)).toEqual([{id:"shared",last_message_preview:"@unknown"}]));
  expect(list).toHaveBeenCalledTimes(1);
});


it("invalidates personal-agent and conversations queries when a contactDelta removes an agent", async () => {
  const { client } = fixture();
  const invalidateSpy = vi.spyOn(client, "invalidateQueries");
  await act(async () => {
    subscriber.onEvent({
      eventType: "contacts.changed",
      payload: {},
      contactDelta: { removed_user_ids: ["agent-pa-1"], upserts: [] },
    });
  });
  expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["personal-agent"] });
  expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["chat", "conversations"] });
});

it("refreshes the open chat title and PA name only after a profile edit commits", () => {
  const { client } = fixture();
  const keys = [["chat", "conversation-detail", "direct", "owner"], ["personal-agent"], ["chat", "conversations"]];
  for (const key of keys) client.setQueryData(key, {});
  const update = (status: string, changed_keys: string[]) => act(() =>
    subscriber.onEvent({eventType:"agent.config.updated",payload:{agent_id:"pa", status, changed_keys}}));
  update("rejected", ["profile"]);
  update("committed", ["model"]);
  for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
  update("committed", ["profile"]);
  for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
});
