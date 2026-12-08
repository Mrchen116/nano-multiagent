import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { setDesktopBootContextForTest } from "../../desktop/desktop-context";
import { testAuthUser } from "../../test/auth-user";
import { useAuthStore } from "../auth/auth-store";
import { ChatWorkspacePage } from "./chat-workspace-page";
import { DesktopHistoryProvider } from "./desktop-history-view";

const user = testAuthUser("user-a", "alice", "Alice");
const origin = "https://im.example";
afterEach(() => { setDesktopBootContextForTest(undefined); vi.restoreAllMocks(); useAuthStore.getState().clear(); });

it("opens read text and replies from an offline cold start, including a topic with an evicted root", async () => {
  useAuthStore.setState({user, hydrated:true, accessToken:null, sessionMode:"offline_cached"});
  setDesktopBootContextForTest({imOrigin:origin, platform:"darwin-arm64", contextEpoch:4, readHistory:true});
  const topic = {root_id:"evicted", preview:"Read response", created_at:"2026-12-02T10:00:00Z"};
  const api = vi.spyOn(globalThis,"fetch").mockImplementation(async (input, init) => {
    const path = String(input);
    if (path.endsWith("/state")) return Response.json({generation:"g",user_id:user.id,im_origin:origin,bytes:4096,conversations:[
      {conversation_id:"c", title:"Recent conversation", role:"member", revision:0,suspended:false,message_ids:["a","b"],topics:[topic]}]});
    if (path.endsWith("/read")) {
      const {root_id} = JSON.parse(String(init?.body));
      return Response.json({generation:"g",topics:[topic],messages:[{id:root_id?"b":"a",root_id,author:"Alice",text:root_id?"Saved reply body":"Saved main body",created_at:topic.created_at,position:3}]});
    }
    throw new Error("Remote access is offline");
  });
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={["/chat/c"]}>
    <DesktopHistoryProvider><Routes><Route path="/chat/:conversationId" element={<ChatWorkspacePage/>}/></Routes></DesktopHistoryProvider>
  </MemoryRouter></QueryClientProvider>);
  expect(await screen.findByText("Saved main body")).toBeVisible();
  fireEvent.click(screen.getByText("Read response"));
  expect(await screen.findByText("Saved reply body")).toBeVisible();
  expect(api.mock.calls.every(([url])=>String(url).startsWith("/desktop/"))).toBe(true);
});

it.each([200,404])("ignores a delayed %s admission result after a manual clear", async status => {
  const {DesktopHistorySession} = await import("./desktop-history-session");
  const {desktopHistoryApi} = await import("../../desktop/desktop-api");
  useAuthStore.getState().setSession({access_token:"test",user},true);
  const directory = {generation:"old",user_id:user.id,im_origin:origin,bytes:0,conversations:[]};
  vi.spyOn(desktopHistoryApi,"state").mockImplementation(async () => ({...directory}));
  const write = vi.spyOn(desktopHistoryApi,"write").mockImplementation(async () => {
    directory.generation = "cleared";
    return {generation:"cleared",bytes:0};
  });
  let reply!: (res:Response)=>void;
  const remote = vi.spyOn(globalThis,"fetch").mockImplementation(() => new Promise(resolve => {reply=resolve;}));
  const session = new DesktopHistorySession(user.id,origin);
  session.start();
  await vi.waitFor(() => expect(session.snapshot()).not.toBeNull());
  const oldVisit = session.visitGeneration("c");
  const pending = session.seen("c","Chat",["r"],oldVisit);
  await vi.waitFor(() => expect(remote).toHaveBeenCalledTimes(1));
  await session.invalidate({action:"clear"});
  reply(status === 404 ? Response.json({detail:{code:"read_history_conversation_unavailable",message:"not found"}},{status}) : Response.json({access:"member",dissolved_at:null,execution_cleanup_revision:0,items:[
    {id:"r",message:{id:"r",root_id:"root",author:"Alice",text:"old body",created_at:"2026-12-03T12:00:00Z",position:1}},
  ]}));
  await pending;
  await session.seen("c","Chat",["r"],oldVisit);
  expect(write.mock.calls.map(([arg])=>arg.action)).toEqual(["clear"]);
  expect(remote).toHaveBeenCalledTimes(1);
  session.stop();
});

it("requires a new visit to save public-group text after a member becomes a visitor", async () => {
  const {DesktopHistorySession} = await import("./desktop-history-session");
  const {desktopHistoryApi} = await import("../../desktop/desktop-api");
  useAuthStore.getState().setSession({access_token:"test",user},true);
  const chat = {conversation_id:"c",title:"Public group",role:"member" as const,revision:0,suspended:false,message_ids:["r"],topics:[]};
  const directory = {generation:"member",user_id:user.id,im_origin:origin,bytes:4096,conversations:[chat]};
  vi.spyOn(desktopHistoryApi,"state").mockImplementation(async () => ({...directory}));
  const write = vi.spyOn(desktopHistoryApi,"write").mockImplementation(async event => {
    if (event.action === "forget") { directory.conversations=[]; directory.generation="after-removal"; }
    return {generation:directory.generation,bytes:0};
  });
  vi.spyOn(globalThis,"fetch").mockImplementation(async () => Response.json({access:"visitor",dissolved_at:null,
    execution_cleanup_revision:0,items:[{id:"r",message:{id:"r",root_id:null,author:"Alice",text:"Hello",created_at:"2026-12-03T12:00:00Z",position:1}}]}));
  const session = new DesktopHistorySession(user.id,origin);
  session.start();
  session.select("c");
  const memberVisit = session.visitGeneration("c");
  await session.recover();
  await session.seen("c","Public group",["r"],memberVisit);
  expect(write.mock.calls.map(([arg])=>arg.action)).toEqual(["forget"]);
  session.select("other");
  session.select("c");
  await session.seen("c","Public group",["r"],session.visitGeneration("c"));
  expect(write.mock.calls.at(-1)?.[0]).toMatchObject({action:"read",role:"visitor"});
  session.stop();
});

it("counts actual visible glyphs when a tall image fills the viewport", async () => {
  const {hasVisibleMessageText} = await import("./desktop-history-view");
  const clip = document.createElement("div");
  clip.className="chat-pane-messages";
  const body=document.createElement("div");
  body.innerHTML='<span class="chat-message-image-state">Loading</span><img alt=""><p>Actual message text</p>';
  clip.append(body); document.body.append(clip);
  const bounds=(top:number,bottom:number) => ({top,bottom,left:0,right:100,width:100,height:bottom-top} as DOMRect);
  vi.spyOn(clip,"getBoundingClientRect").mockReturnValue(bounds(0,200));
  let textTop=300;
  let selected:Node|null=null;
  vi.spyOn(document,"createRange").mockReturnValue({selectNodeContents:(node:Node)=>{selected=node;},
    getClientRects:()=>[selected?.textContent==="Loading"?bounds(7,20):bounds(textTop,textTop+20)]} as unknown as Range);
  try {
    expect(hasVisibleMessageText(body)).toBe(false);
    textTop=150;
    expect(hasVisibleMessageText(body)).toBe(true);
  } finally {clip.remove();}
});

it("keeps unified chat header, composer shell, and chat-bubble styling when switching online to a cached group chat", async () => {
  useAuthStore.getState().setSession({access_token:"test-token", user}, true);
  setDesktopBootContextForTest({imOrigin:origin, platform:"darwin-arm64", contextEpoch:5, readHistory:true});
  const queryClient = new QueryClient({defaultOptions:{queries:{retry:false}}});
  const groupChat = {
    id:"c",
    title:"一个群",
    type:"group" as const,
    participants:[
      {id:"user-a", user_id:"user-a", type:"user" as const, display_name:"Alice"},
      {id:"agent-jj", user_id:"u-jj", type:"agent" as const, display_name:"jj"},
    ],
    created_at:"2026-12-01T00:00:00Z",
    unread_count:0,
    can_write:true,
    is_member:true,
  };
  queryClient.setQueryData(["chat", "conversations"], [groupChat]);
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const path = String(input);
    if (path.endsWith("/state")) {
      return Response.json({generation:"g", user_id:user.id, im_origin:origin, bytes:2048, conversations:[
        {conversation_id:"c", title:"一个群", role:"member", revision:0, suspended:false, message_ids:["m1", "m2"], topics:[]},
      ]});
    }
    if (path.endsWith("/read")) {
      return Response.json({generation:"g", topics:[], messages:[
        {id:"m1", root_id:null, author:"jj", text:"Cached reply from jj", created_at:"2026-12-02T10:00:00Z", position:1},
        {id:"m2", root_id:null, author:"Alice", text:"Cached message from self", created_at:"2026-12-02T10:01:00Z", position:2},
      ]});
    }
    // Keep remote detail/history in flight to observe the switching frame.
    return new Promise(() => {});
  });

  const {container} = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/chat/c"]}>
        <DesktopHistoryProvider>
          <Routes><Route path="/chat/:conversationId" element={<ChatWorkspacePage/>}/></Routes>
        </DesktopHistoryProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );

  expect(await screen.findByText("Cached reply from jj")).toBeVisible();
  expect(screen.getByText("Cached message from self")).toBeVisible();
  // Unified chat pane keeps group member metadata and composer footprint instead of a stripped alternate page.
  expect(container.querySelector(".chat-pane-member-count")).not.toBeNull();
  expect(container.querySelector(".chat-pane-pending-composer")).not.toBeNull();
  expect(screen.queryByText(/Previously read on this computer|这台电脑已读过的部分文字/)).not.toBeInTheDocument();

  const peerBubble = container.querySelector('[data-message-id="m1"]');
  const selfBubble = container.querySelector('[data-message-id="m2"]');
  expect(peerBubble).toHaveClass("chat-bubble", "chat-bubble--agent");
  expect(peerBubble?.querySelector(".chat-bubble-avatar")).not.toBeNull();
  expect(peerBubble?.querySelector(".chat-bubble-sender")).toHaveTextContent("jj");
  expect(selfBubble).toHaveClass("chat-bubble", "chat-bubble--user");
  expect(selfBubble?.querySelector(".chat-bubble-sender")).toBeNull();
  expect(peerBubble?.querySelector('[data-history-local][data-history-chat="c"][data-history-message="m1"]')).not.toBeNull();
});

it("does not flash cached tail messages while locating an explicit message link before detail loads", async () => {
  useAuthStore.getState().setSession({access_token:"test-token", user}, true);
  setDesktopBootContextForTest({imOrigin:origin, platform:"darwin-arm64", contextEpoch:6, readHistory:true});
  const queryClient = new QueryClient({defaultOptions:{queries:{retry:false}}});
  queryClient.setQueryData(["chat", "conversations"], [{
    id:"c",
    title:"一个群",
    type:"group",
    participants:[{id:"user-a", user_id:"user-a", type:"user", display_name:"Alice"}],
    created_at:"2026-12-01T00:00:00Z",
    unread_count:0,
    can_write:true,
    is_member:true,
  }]);
  let stateLoaded = false;
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const path = String(input);
    if (path.endsWith("/state")) {
      stateLoaded = true;
      return Response.json({generation:"g", user_id:user.id, im_origin:origin, bytes:1024, conversations:[
        {conversation_id:"c", title:"一个群", role:"member", revision:0, suspended:false, message_ids:["m1"], topics:[]},
      ]});
    }
    if (path.endsWith("/read")) {
      return Response.json({generation:"g", topics:[], messages:[
        {id:"m1", root_id:null, author:"jj", text:"Unrelated cached tail", created_at:"2026-12-02T10:00:00Z", position:1},
      ]});
    }
    return new Promise(() => {});
  });

  const {container} = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/chat/c?message_id=target-99&thread=root-1"]}>
        <DesktopHistoryProvider>
          <Routes><Route path="/chat/:conversationId" element={<ChatWorkspacePage/>}/></Routes>
        </DesktopHistoryProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );

  await vi.waitFor(() => expect(stateLoaded).toBe(true));
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(container.querySelector(".chat-pane-member-count")).not.toBeNull();
  expect(screen.queryByText("Unrelated cached tail")).not.toBeInTheDocument();
  expect(screen.queryByText(/Connect to load more history|联网后可读取更多历史/)).not.toBeInTheDocument();
  expect(fetchSpy.mock.calls.some(([url]) => String(url).endsWith("/read"))).toBe(false);
});

it("keeps cached main messages visible and avoids offline copy when opening a saved topic during slow online cold start", async () => {
  useAuthStore.getState().setSession({access_token:"test-token", user}, true);
  setDesktopBootContextForTest({imOrigin:origin, platform:"darwin-arm64", contextEpoch:8, readHistory:true});
  const queryClient = new QueryClient({defaultOptions:{queries:{retry:false}}});
  const topic = {root_id:"root-1", preview:"Saved topic preview", created_at:"2026-12-02T10:00:00Z"};
  queryClient.setQueryData(["chat", "conversations"], [{
    id:"c",
    title:"一个群",
    type:"group",
    participants:[
      {id:"user-a", user_id:"user-a", type:"user", display_name:"Alice"},
      {id:"agent-jj", user_id:"u-jj", type:"agent", display_name:"jj"},
    ],
    created_at:"2026-12-01T00:00:00Z",
    unread_count:0,
    can_write:true,
    is_member:true,
  }]);
  let resolveThreadRead!: (res: Response) => void;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const path = String(input);
    if (path.endsWith("/state")) {
      return Response.json({generation:"g", user_id:user.id, im_origin:origin, bytes:2048, conversations:[
        {conversation_id:"c", title:"一个群", role:"member", revision:0, suspended:false, message_ids:["m1", "r1"], topics:[topic]},
      ]});
    }
    if (path.endsWith("/read")) {
      const {root_id} = JSON.parse(String(init?.body));
      if (!root_id) {
        return Response.json({generation:"g", topics:[topic], messages:[
          {id:"m1", root_id:null, author:"jj", text:"Cached main text", created_at:"2026-12-02T10:00:00Z", position:1},
        ]});
      }
      return new Promise<Response>(resolve => { resolveThreadRead = resolve; });
    }
    return new Promise(() => {});
  });

  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/chat/c"]}>
        <DesktopHistoryProvider>
          <Routes><Route path="/chat/:conversationId" element={<ChatWorkspacePage/>}/></Routes>
        </DesktopHistoryProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );

  expect(await screen.findByText("Cached main text")).toBeVisible();
  fireEvent.click(screen.getByText("Saved topic preview"));
  // Main cached text must stay visible and online pending thread must not flash offline savedMiss copy.
  expect(screen.getByText("Cached main text")).toBeVisible();
  expect(screen.queryByText(/Connect to load more history|联网后可读取更多历史/)).not.toBeInTheDocument();

  await vi.waitFor(() => expect(resolveThreadRead).toBeTypeOf("function"));
  resolveThreadRead(Response.json({generation:"g", topics:[topic], messages:[
    {id:"r1", root_id:"root-1", author:"jj", text:"Cached topic reply", created_at:"2026-12-02T10:02:00Z", position:2},
  ]}));
  expect(await screen.findByText("Cached topic reply")).toBeVisible();
  expect(screen.getByText("Cached main text")).toBeVisible();
});

it("matches direct-chat bubble conventions (no repeated peer sender label, self right-aligned) for cached rows", async () => {
  useAuthStore.getState().setSession({access_token:"test-token", user}, true);
  setDesktopBootContextForTest({imOrigin:origin, platform:"darwin-arm64", contextEpoch:7, readHistory:true});
  const queryClient = new QueryClient({defaultOptions:{queries:{retry:false}}});
  queryClient.setQueryData(["chat", "conversations"], [{
    id:"dm-1",
    title:"禅",
    type:"direct",
    participants:[
      {id:"user-a", user_id:"user-a", type:"user", display_name:"Alice"},
      {id:"agent-zen", user_id:"u-zen", type:"agent", display_name:"禅"},
    ],
    created_at:"2026-12-01T00:00:00Z",
    unread_count:0,
    can_write:true,
    is_member:true,
  }]);
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const path = String(input);
    if (path.endsWith("/state")) {
      return Response.json({generation:"g", user_id:user.id, im_origin:origin, bytes:1024, conversations:[
        {conversation_id:"dm-1", title:"禅", role:"member", revision:0, suspended:false, message_ids:["d1", "d2"], topics:[]},
      ]});
    }
    if (path.endsWith("/read")) {
      return Response.json({generation:"g", topics:[], messages:[
        {id:"d1", root_id:null, author:"禅", text:"Agent reply", created_at:"2026-12-02T10:00:00Z", position:1},
        {id:"d2", root_id:null, author:"Alice", text:"User question", created_at:"2026-12-02T10:01:00Z", position:2},
      ]});
    }
    return new Promise(() => {});
  });

  const {container} = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/chat/dm-1"]}>
        <DesktopHistoryProvider>
          <Routes><Route path="/chat/:conversationId" element={<ChatWorkspacePage/>}/></Routes>
        </DesktopHistoryProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );

  expect(await screen.findByText("Agent reply")).toBeVisible();
  expect(container.querySelector('[data-message-id="d1"] .chat-bubble-sender')).toBeNull();
  expect(container.querySelector('[data-message-id="d1"]')).toHaveClass("chat-bubble--agent");
  expect(container.querySelector('[data-message-id="d2"]')).toHaveClass("chat-bubble--user");
});
