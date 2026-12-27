import { createTestQueryClient, withDataRouter } from "../../test/query-providers";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { setLanguage } from "../../i18n";
import type { UserStreamSubscriber } from "../../realtime/user-stream";
import { useAuthStore } from "../auth/auth-store";
import { ChatWorkspacePage } from "./chat-workspace-page";
import { WorkNavigationContext, WorkThreadLink } from "./components/work-thread-link";

const userStream = vi.hoisted(() => new Set<UserStreamSubscriber>());
vi.mock("../../realtime/user-stream", () => ({ subscribeUserStream: (subscriber: UserStreamSubscriber) => {
  userStream.add(subscriber);
  return () => userStream.delete(subscriber);
} }));

afterEach(() => {
  vi.unstubAllGlobals();
  useAuthStore.getState().clear();
});

const conversation = {id:"room",title:"Team",participants:[{id:"u-self",type:"user",display_name:"You"},{id:"u-other",type:"user",display_name:"Other"}],participant_ids:["u-self","u-other"],type:"group",direct_kind:null,owner_id:"owner",creator_id:"u-self",is_pinned:false,is_muted:false,unread_count:0,last_message_preview:null,last_message_at:null,created_at:"2026-09-09T00:00:00Z",run_state:"idle"};
const message = (id: string, root?: string) => ({id,conversation_id:"room",sender:{id:"u-other",type:"user",display_name:"Other"},sender_user_id:"u-other",sender_type:"user",content:`Message ${id}`,attachments:[],permission_requests:[],delivery_status:"completed",created_at:"2026-09-09T00:00:00Z",thread_root_message_id:root});
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), {status, headers:{"Content-Type":"application/json"}});
const timeline = (...messages: ReturnType<typeof message>[]) => ({items:messages.map(message => ({type:"message", message})),next_before_message_id:null});

async function signIn() {
  await act(async () => setLanguage("en"));
  useAuthStore.getState().setSession({access_token:"token",user:{id:"u-self",membership_status:"active" as const,team_role: "admin" as const, is_company_admin: true,username:"self",display_name:"You",owner_id:"owner",locale:"en",default_entry_node_id:null,owned_node_ids:[],created_at:"2026-09-09T00:00:00Z"}});
}

it("moves the original-message highlight when another work source opens in the same chat", async () => {
  await signIn();
  const messages = ["m1", "m2"].map(id => message(id));
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const data = url.includes("/room/messages") ? timeline(...messages)
      : url.endsWith("/conversations") ? {items:[conversation]}
      : url.endsWith("/conversations/room") ? conversation : [];
    return Response.json(data);
  }));
  const client = createTestQueryClient();
  const router = createMemoryRouter([{path:"/chat/:conversationId",element:<ChatWorkspacePage />}], {initialEntries:["/chat/room?message_id=m1"]});
  const view = render(withDataRouter(client, router));
  const highlightedIds = () => Array.from(view.container.querySelectorAll<HTMLElement>(".im-work-message-target")).map(node => node.dataset.messageId);
  await waitFor(() => expect(highlightedIds()).toEqual(["m1"]));
  await act(async () => { await router.navigate("/chat/room?message_id=m2"); });
  await waitFor(() => expect(highlightedIds()).toEqual(["m2"]));
  await act(async () => { await router.navigate("/chat/room"); });
  await waitFor(() => expect(highlightedIds()).toEqual([]));
  client.clear();
});

it("locates system rows again on each visit and resolves an unqualified privacy link to its original thread", async () => {
  await signIn();
  const system = (id: string, root?: string) => ({
    ...message(id, root), sender:{id:"system",type:"system",display_name:"System"}, sender_type:"system",
    system_notice:{kind:"task_graph"}, content:"更新了清单",
  });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://im.test").pathname;
    if (path.endsWith("/messages")) return response(timeline(system("main"), message("other")));
    if (path.endsWith("/messages/reply")) return response({execution_cleanup_revision:0,message:system("reply","root")});
    if (path.endsWith("/threads/root")) return response({root:message("root"), following:false, items:timeline(system("reply","root")).items});
    if (path.endsWith("/conversations")) return response({items:[conversation]});
    if (path.endsWith("/conversations/room")) return response(conversation);
    return response([]);
  }));
  const client = createTestQueryClient();
  const router = createMemoryRouter([{path:"/chat/:conversationId",element:<ChatWorkspacePage />}],{initialEntries:["/chat/room"]});
  const view = render(withDataRouter(client, router));
  await screen.findByText("Message other");
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  for (const id of ["main", "reply"]) {
    for (let visit=0; visit<2; visit++) {
      scroll.mockClear();
      await act(async () => { await router.navigate("/chat/room?message_id="+id); });
      await waitFor(() => expect(view.container.querySelector(".chat-bubble-system.im-work-message-target")).toHaveAttribute("data-message-id",id));
      await waitFor(() => expect(scroll.mock.contexts).toContain(view.container.querySelector(".chat-bubble-system.im-work-message-target")));
    }
  }
  scroll.mockRestore();
  expect(router.state.location.search).toContain("thread=root");
  view.unmount();
  client.clear();
});

async function openWorkSource(reply: string, getSource: () => Response | Promise<Response>, {pastMainPage = false, newTab = false} = {}) {
  await signIn();
  const url = "/settings/agents/agent?section=work";
  const beforeLeave = vi.fn();
  const root = message("root");
  const fetchSource = vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.endsWith(`/room/messages/${reply}`)) return getSource();
    if (path.split("?")[0].endsWith("/room/threads/root")) return response({root, following:false, items:timeline(message("other",root.id), message(reply,root.id)).items});
    if (path.includes(`/messages/${reply}/context?`)) return response({
      ...timeline(message(reply)), previous_cursor:null, next_cursor:null, execution_cleanup_revision:0,
    });
    if (path.includes("/room/messages?")) return response({...timeline(message("main")), next_before_message_id:pastMainPage ? "main" : null});
    if (path.endsWith("/conversations")) return response({items:[conversation]});
    if (path.endsWith("/conversations/room")) return response(conversation);
    return response([]);
  });
  vi.stubGlobal("fetch", fetchSource);
  const client = createTestQueryClient();
  const router = createMemoryRouter([
    {path:"/settings/agents/agent",element:<WorkNavigationContext.Provider value={{returnUrl:url,beforeLeave}}>
      <WorkThreadLink conversationId="room" messageId={reply}>Open original</WorkThreadLink>
    </WorkNavigationContext.Provider>},
    {path:"/chat/:conversationId",element:<ChatWorkspacePage />},
  ], {initialEntries:[url]});
  const view = render(withDataRouter(client, router));
  const link = screen.getByRole("link", {name:"Open original"});
  if (newTab) await act(async () => { await router.navigate(link.getAttribute("href")!); });
  else fireEvent.click(link);
  return {router, view, beforeLeave, fetchSource, client};
}

it("opens an old Work link at the exact reply, even when the root is absent from the main timeline", async () => {
  let resolve!: (value: Response) => void;
  const pending = new Promise<Response>(done => { resolve = done; });
  const {router, view, beforeLeave, client, fetchSource} = await openWorkSource("reply", () => pending);
  await screen.findByText("Message main", {}, {timeout:5000});
  await waitFor(() => expect(fetchSource.mock.calls.some(([url]) => String(url).endsWith("/room/messages/reply"))).toBe(true));
  // A late WS echo may enter the conversation store but must not count as a main-line hit.
  act(() => {
    for (const subscriber of userStream) subscriber.onEvent?.({
      eventType:"message.created", eventId:42,
      payload:{...message("reply","root"), message_id:"reply", tool_calls:[], token_usage:null},
    });
  });
  await act(async () => { resolve(response({execution_cleanup_revision:0,message:message("reply","root")})); });
  const thread = await screen.findByRole("complementary", {name:"Thread"}, {timeout:5000});
  await waitFor(() => expect(thread.querySelector(".im-work-message-target")).toHaveAttribute("id", "thread-message-reply"));
  expect(within(thread).getByTestId("thread-header-title")).toHaveTextContent("Message root");
  expect(thread.querySelector("#thread-message-root")).toHaveTextContent("Message root");
  expect(new URLSearchParams(router.state.location.search).get("thread")).toBe("root");
  expect(beforeLeave).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", {name:/back to work/i}));
  expect(await screen.findByRole("link", {name:"Open original"})).toBeVisible();
  expect(router.state.location.search).toBe("?section=work");
  view.unmount();
  client.clear();
});

it("retains the source chat and return link when only the source message is missing", async () => {
  const {router, view, client} = await openWorkSource("missing", () => response({detail:"message not found"}, 404));
  expect(await screen.findByText("Chat opened, but the original message is unavailable")).toBeVisible();
  expect(screen.getByText("Message main")).toBeVisible();
  expect(screen.getByRole("button", {name:/back to work/i})).toBeVisible();
  expect(screen.queryByRole("complementary", {name:"Thread"})).not.toBeInTheDocument();
  expect(router.state.location.pathname).toBe("/chat/room");
  view.unmount();
  client.clear();
});

it("opens a Work thread link from its href without router return state", async () => {
  const {view, client} = await openWorkSource("reply", () => response({execution_cleanup_revision:0,message:message("reply","root")}), {newTab:true});
  const thread = await screen.findByRole("complementary", {name:"Thread"}, {timeout:5000});
  await waitFor(() => expect(thread.querySelector(".im-work-message-target")).toHaveAttribute("id", "thread-message-reply"));
  view.unmount();
  client.clear();
});

it("reads the centered context of an older mainline source and returns to Work", async () => {
  const {view, client} = await openWorkSource("earlier", () => response({execution_cleanup_revision:0,message:message("earlier")}), {pastMainPage:true});
  await waitFor(() => expect(view.container.querySelector(".im-work-message-target")).toHaveAttribute("data-message-id", "earlier"), {timeout:5000});
  expect(screen.queryByRole("complementary", {name:"Thread"})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", {name:/back to work/i}));
  expect(await screen.findByRole("link", {name:"Open original"})).toBeVisible();
  view.unmount();
  client.clear();
});

it("reads adjacent context on demand and returns to the live tail without joining across the gap", async () => {
  await signIn();
  const pages: string[] = [];
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://im.test");
    if (url.pathname.endsWith("/messages/target")) return response({execution_cleanup_revision:0, message:message("target")});
    if (url.pathname.endsWith("/context")) {
      const direction = url.searchParams.get("direction")!;
      pages.push(direction);
      const ids = direction === "around" ? ["left", "target", "right"] : [direction];
      return response({items:timeline(...ids.map(id=>message(id))).items, execution_cleanup_revision:0,
        previous_cursor: direction === "before" ? null : ids[0],
        next_cursor: direction === "after" ? null : ids.at(-1)});
    }
    if (url.pathname.endsWith("/messages")) return response({...timeline(message("latest")), next_before_message_id:"latest"});
    if (url.pathname.endsWith("/conversations")) return response({items:[conversation]});
    if (url.pathname.endsWith("/conversations/room")) return response(conversation);
    return response([]);
  });
  vi.stubGlobal("fetch",fetcher);
  const router = createMemoryRouter([{path:"/chat/:conversationId",element:<ChatWorkspacePage/>}], {initialEntries:["/chat/room?message_id=target"]});
  const client = createTestQueryClient();
  const view = render(withDataRouter(client,router));
  await waitFor(()=>expect(view.container.querySelector(".im-work-message-target")).toHaveAttribute("data-message-id","target"));
  expect(screen.queryByText("Message latest")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button",{name:"Load earlier messages"}));
  expect(await screen.findByText("Message before")).toBeVisible();
  fireEvent.click(screen.getByRole("button",{name:"Load later messages"}));
  expect(await screen.findByText("Message after")).toBeVisible();
  expect(pages).toEqual(["around","before","after"]);
  act(()=>{ for (const listener of userStream) listener.onEvent?.({
    eventType:"message.discarded", eventId:21, payload:{conversation_id:"room",message_id:"left",reason:"empty_visible_reply"}
  }); });
  await waitFor(()=>expect(screen.queryByText("Message left")).not.toBeInTheDocument());
  expect(fetcher.mock.calls.some(([url])=>String(url).endsWith("/read"))).toBe(false);
  fireEvent.click(screen.getByRole("button",{name:"Back to latest"}));
  expect(await screen.findByText("Message latest")).toBeVisible();
  expect(screen.queryByText("Message target")).not.toBeInTheDocument();
  view.unmount();
  client.clear();
});

it("cancels old context when its chat is revoked and ignores the late page", async () => {
  await signIn();
  let revoked = false;
  let finish!: (value: Response) => void;
  let signal: AbortSignal | null | undefined;
  vi.stubGlobal("fetch",vi.fn(async(input: RequestInfo | URL, init?:RequestInit) => {
    const url = new URL(String(input), "http://im.test");
    if (url.pathname.endsWith("/messages/target")) return response({execution_cleanup_revision:0, message:message("target")});
    if (url.pathname.endsWith("/context")) {
      signal = init?.signal;
      return new Promise<Response>(done=>{finish=done;});
    }
    if (url.pathname.endsWith("/messages")) return response({...timeline(message("latest")),next_before_message_id:"latest"});
    if (url.pathname.endsWith("/conversations")) return response({items:revoked ? [] : [conversation]});
    if (url.pathname.endsWith("/conversations/room")) return revoked ? response({detail:"unavailable"},404) : response(conversation);
    return response([]);
  }));
  const client = createTestQueryClient();
  const router = createMemoryRouter([{path:"/chat/:conversationId",element:<ChatWorkspacePage/>},{path:"/chat",element:<div>Chats</div>}],{initialEntries:["/chat/room?message_id=target"]});
  const view = render(withDataRouter(client,router));
  await waitFor(()=>expect(finish).toBeDefined());
  revoked = true;
  act(()=>{ for(const listener of userStream) listener.onEvent?.({eventType:"conversation.membership_changed",payload:{conversation_id:"room"}}); });
  await waitFor(()=>expect(signal?.aborted).toBe(true));
  await act(async()=>finish(response({items:timeline(message("target")).items,execution_cleanup_revision:0,previous_cursor:null,next_cursor:null})));
  expect(await screen.findByText("Chats")).toBeVisible();
  expect(screen.queryByText("Message target")).not.toBeInTheDocument();
  view.unmount();
  client.clear();
});

it("lets the reader retry a temporarily failed lookup without calling the reply unavailable", async () => {
  const source = vi.fn(() => response({execution_cleanup_revision:0,message:message("reply","root")}))
    .mockReturnValueOnce(response({detail:"temporarily unavailable"}, 503));
  const {view, client} = await openWorkSource("reply", source);
  expect(await screen.findByText("Could not locate the original message. Try again.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", {name:"Retry"}));
  const thread = await screen.findByRole("complementary", {name:"Thread"});
  await waitFor(() => expect(thread.querySelector(".im-work-message-target")).toHaveAttribute("id", "thread-message-reply"));
  view.unmount();
  client.clear();
});

it("ignores an old source lookup that settles after the reader selects another destination", async () => {
  let resolve!: (value: Response) => void;
  const pending = new Promise<Response>(done => { resolve = done; });
  const {router, view, client} = await openWorkSource("reply", () => pending);
  expect(await screen.findByText("Locating original message…")).toBeVisible();
  await act(async () => { await router.navigate("/chat/room?message_id=main"); });
  await waitFor(() => expect(view.container.querySelector(".im-work-message-target")).toHaveAttribute("data-message-id", "main"));
  await act(async () => { resolve(response({execution_cleanup_revision:0,message:message("reply","root")})); });
  expect(router.state.location.search).toBe("?message_id=main");
  expect(screen.queryByRole("complementary", {name:"Thread"})).not.toBeInTheDocument();
  view.unmount();
  client.clear();
});

it.each([["en", "Location unavailable"], ["zh", "暂不可定位"]] as const)("localizes unavailable source links in %s", async (locale, label) => {
  await act(async () => setLanguage(locale));
  render(<MemoryRouter><WorkThreadLink conversationId="local:pending">External chat</WorkThreadLink></MemoryRouter>);
  expect(screen.getByText(`External chat · ${label}`)).toBeInTheDocument();
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
});

it('keeps source visits in the app and offers an explicit return to the originating PA conversation',async()=>{
 const {TaskGraphLink}=await import('../tasks/task-graph-link');
 const {useLocation}=await import('react-router-dom');
 const {default:userEvent}=await import('@testing-library/user-event');
 function Source(){const location=useLocation();return <p>{location.state?.sourceReturnUrl}</p>;}
 const router=createMemoryRouter([{path:'/chat/pa',element:<TaskGraphLink href="/chat/history?message_id=old">Original message</TaskGraphLink>},{path:'/chat/history',element:<Source/>}],{initialEntries:['/chat/pa']});
 render(<RouterProvider router={router}/>);
 await userEvent.click(screen.getByRole('link',{name:'Original message'}));
 expect(router.state.location.pathname).toBe('/chat/history');
 expect(router.state.location.search).toBe('?message_id=old');
 expect(await screen.findByText('/chat/pa')).toBeInTheDocument();
});

it("tracks the ordinary read boundary when a search result is already on the live timeline", async () => {
  await signIn();
  const reads: string[] = [];
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), "http://im.test").pathname;
    if (path.endsWith("/read")) {
      reads.push(JSON.parse(String(init?.body)).last_read_message_id);
      return response({});
    }
    if (path.endsWith("/messages")) return response(timeline(message("near"), {...message("latest"),created_at:"2026-09-09T00:01:00Z"}));
    if (path.endsWith("/conversations")) return response({items:[conversation]});
    if (path.endsWith("/conversations/room")) return response(conversation);
    return response([]);
  });
  vi.stubGlobal("fetch", fetcher);
  const router = createMemoryRouter([{path:"/chat/:conversationId",element:<ChatWorkspacePage/>}], {initialEntries:["/chat/room?message_id=near"]});
  const client = createTestQueryClient();
  const view = render(withDataRouter(client,router));
  await waitFor(() => expect(view.container.querySelector(".im-work-message-target")).toHaveAttribute("data-message-id","near"));
  fireEvent.scroll(view.container.querySelector(".chat-pane-messages")!);
  await waitFor(() => expect(reads).toContain("latest"));
  expect(fetcher.mock.calls.some(([url]) => String(url).includes("/context?"))).toBe(false);
  view.unmount();client.clear();
});

it("keeps the main timeline visible on /context 404/503, preserves window on page 404, and resumes live reads", async () => {
  const focusSpy = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  try {
  await signIn();
  let contextMode: "404" | "503" | "ok" = "404";
  const reads: string[] = [];
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://im.test");
    if (url.pathname.endsWith("/read")) { reads.push(JSON.parse(String(init?.body)).last_read_message_id); return response({}); }
    if (url.pathname.endsWith("/messages/missing")) return response({ detail: "message not found" }, 404);
    if (url.pathname.endsWith("/messages/older")) return response({ execution_cleanup_revision: 0, message: message("older") });
    if (url.pathname.endsWith("/context")) {
      if (url.searchParams.get("direction") === "before") return response({ detail: "message not found" }, 404);
      if (contextMode === "404") return response({ detail: "message not found" }, 404);
      if (contextMode === "503") return response({ detail: "temporarily unavailable" }, 503);
      return response({ items: timeline(message("older")).items, execution_cleanup_revision: 0, previous_cursor: "older", next_cursor: null });
    }
    if (url.pathname.endsWith("/messages")) return response({ ...timeline(message("latest")), next_before_message_id: "latest" });
    if (url.pathname.endsWith("/conversations")) return response({ items: [conversation] });
    if (url.pathname.endsWith("/conversations/room")) return response(conversation);
    return response([]);
  });
  vi.stubGlobal("fetch", fetcher);
  const client = createTestQueryClient();
  const router = createMemoryRouter([{ path: "/chat/:conversationId", element: <ChatWorkspacePage /> }], { initialEntries: ["/chat/room?message_id=missing"] });
  const view = render(withDataRouter(client, router));
  expect(await screen.findByText("Chat opened, but the original message is unavailable")).toBeVisible();
  expect(screen.getByText("Message latest")).toBeVisible();
  fireEvent.scroll(view.container.querySelector(".chat-pane-messages")!);
  await waitFor(() => expect(reads).toContain("latest"));

  reads.length = 0;
  await act(async () => { await router.navigate("/chat/room?message_id=older"); });
  expect(await screen.findByText("Chat opened, but the original message is unavailable")).toBeVisible();
  expect(screen.getByText("Message latest")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Back to latest" })).not.toBeInTheDocument();
  fireEvent.scroll(view.container.querySelector(".chat-pane-messages")!);
  await waitFor(() => expect(reads).toContain("latest"));

  contextMode = "503";
  await act(async () => { await router.navigate("/chat/room?message_id=older", { state: { retry: 1 } }); });
  expect(await screen.findByText("Could not locate the original message. Try again.")).toBeVisible();
  expect(screen.getByText("Message latest")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Back to latest" })).not.toBeInTheDocument();

  contextMode = "ok";
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(view.container.querySelector(".im-work-message-target")).toHaveAttribute("data-message-id", "older"));
  expect(screen.queryByText("Message latest")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Load earlier messages" }));
  expect(await screen.findByText("Chat opened, but the original message is unavailable")).toBeVisible();
  expect(screen.getByText("Message older")).toBeVisible();
  expect(screen.getByRole("button", { name: "Back to latest" })).toBeVisible();
  expect(screen.queryByText("Unable to read this chat")).not.toBeInTheDocument();
  view.unmount(); client.clear();
  } finally {
    focusSpy.mockRestore();
  }
});

it("opens canonical ?thread=&message_id= links directly and surfaces chat read error when history fails", async () => {
  await signIn();
  const root = message("root"), failingRoom = { ...conversation, id: "room-err", title: "Broken" };
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const p = new URL(String(input), "http://im.test").pathname;
    if (p.endsWith("/room/threads/root")) return response({ root, following: false, items: timeline(message("reply", "root")).items });
    if (p.endsWith("/room/messages")) return response(timeline(message("latest")));
    if (p.endsWith("/room-err/messages")) return response({ detail: "boom" }, 500);
    if (p.endsWith("/conversations")) return response({ items: [conversation, failingRoom] });
    if (p.endsWith("/conversations/room")) return response(conversation);
    if (p.endsWith("/conversations/room-err")) return response(failingRoom);
    return response([]);
  });
  vi.stubGlobal("fetch", fetcher);
  const client = createTestQueryClient();
  client.setDefaultOptions({ queries: { retry: false, retryDelay: 0 } });
  const router = createMemoryRouter([{ path: "/chat/:conversationId", element: <ChatWorkspacePage /> }], { initialEntries: ["/chat/room?thread=root&message_id=reply"] });
  const view = render(withDataRouter(client, router));
  const thread = await screen.findByRole("complementary", { name: "Thread" }, { timeout: 5000 });
  await waitFor(() => expect(thread.querySelector(".im-work-message-target")).toHaveAttribute("id", "thread-message-reply"));
  expect(fetcher.mock.calls.some(([url]) => String(url).endsWith("/room/messages/reply"))).toBe(false);
  await act(async () => { await router.navigate("/chat/room-err?message_id=reply"); });
  expect(await screen.findByText("Unable to read this chat")).toBeVisible();
  expect(screen.queryByText("Locating original message…")).not.toBeInTheDocument();
  view.unmount(); client.clear();
});
