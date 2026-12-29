import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { setDesktopBootContextForTest } from "../../desktop/desktop-context";
import { testAuthUser } from "../../test/auth-user";
import { conversationFixture } from "../../test/conversation";
import { useAuthStore } from "../auth/auth-store";
import { ChatWorkspacePage } from "./chat-workspace-page";
import { readComposerSnapshot, setComposerText } from "./components/composer-test-helpers";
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
  // Saved-only conversation without list metadata keeps peer speaker labels and avoids a bogus "?" header avatar.
  expect(document.querySelector(".chat-pane-header .chat-avatar")).toBeNull();
  const offlineComposer = screen.getByRole("textbox");
  setComposerText(offlineComposer, "Offline draft note");
  expect(readComposerSnapshot(offlineComposer).draft).toBe("Offline draft note");
  expect(document.querySelector(".chat-pane-pending-composer")).toBeNull();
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
        {id:"m2", root_id:null, author:"Alice", sender_type:"user", sender_user_id:user.id, text:"Cached message from self", created_at:"2026-12-02T10:01:00Z", position:2},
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
  // Unified chat pane keeps group member metadata and the real interactive composer (no blank pending placeholder).
  expect(container.querySelector(".chat-pane-header-meta")).not.toBeNull();
  expect(container.querySelector(".chat-pane-pending-composer")).toBeNull();
  const composer = screen.getByRole("textbox");
  expect(composer).toBeVisible();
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
  expect(container.querySelector(".chat-pane-header-meta")).not.toBeNull();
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
        {id:"d1", root_id:null, author:"禅", sender_type:"agent", sender_user_id:"u-zen", text:"Agent reply", created_at:"2026-12-02T10:00:00Z", position:1},
        {id:"d2", root_id:null, author:"Alice", sender_type:"user", sender_user_id:user.id, text:"User question", created_at:"2026-12-02T10:01:00Z", position:2},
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

it("keeps the same composer DOM element, focus, and draft intact when detail resolves during switch, and hides composer for read-only chats", async () => {
  useAuthStore.getState().setSession({access_token:"test-token", user}, true);
  setDesktopBootContextForTest({imOrigin:origin, platform:"darwin-arm64", contextEpoch:9, readHistory:true});
  const queryClient = new QueryClient({defaultOptions:{queries:{retry:false}}});
  const writableChat = conversationFixture("dm-write", "Personal Agent · wechat", {
    type:"direct",
    participants:[
      {id:"user-a", user_id:"user-a", type:"user", display_name:"Alice"},
      {id:"agent-pa", user_id:"u-pa", type:"agent", display_name:"Personal Agent"},
    ],
    participant_ids:["user-a", "agent-pa"],
    created_at:"2026-12-01T00:00:00Z",
    can_write:true,
    is_member:true,
  });
  const readOnlyChat = conversationFixture("obs-1", "Observed Chat", {
    type:"direct",
    participants:[
      {id:"agent-a", user_id:"u-a", type:"agent", display_name:"A"},
      {id:"agent-b", user_id:"u-b", type:"agent", display_name:"B"},
    ],
    participant_ids:["agent-a", "agent-b"],
    created_at:"2026-12-01T00:00:00Z",
    can_write:false,
    is_member:false,
    is_observer:true,
  });
  queryClient.setQueryData(["chat", "conversations"], [writableChat, readOnlyChat]);

  let resolveDetail!: (res: Response) => void;
  let resolveMessages!: (res: Response) => void;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const path = String(input);
    if (path.endsWith("/state")) {
      return Response.json({generation:"g", user_id:user.id, im_origin:origin, bytes:1024, conversations:[
        {conversation_id:"dm-write", title:"Personal Agent · wechat", role:"member", revision:0, suspended:false, message_ids:["m1"], topics:[]},
      ]});
    }
    if (path.endsWith("/read")) {
      return Response.json({generation:"g", topics:[], messages:[
        {id:"m1", root_id:null, author:"Personal Agent", text:"Cached greeting", created_at:"2026-12-02T10:00:00Z", position:1},
      ]});
    }
    if (path.endsWith("/conversations/dm-write")) {
      return new Promise<Response>(resolve => { resolveDetail = resolve; });
    }
    if (path.includes("/conversations/dm-write/messages")) {
      return new Promise<Response>(resolve => { resolveMessages = resolve; });
    }
    return Response.json({items:[]});
  });

  const {unmount} = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/chat/dm-write"]}>
        <DesktopHistoryProvider>
          <Routes><Route path="/chat/:conversationId" element={<ChatWorkspacePage/>}/></Routes>
        </DesktopHistoryProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );

  expect(await screen.findByText("Cached greeting")).toBeVisible();
  const initialComposer = screen.getByRole("textbox");
  initialComposer.focus();
  setComposerText(initialComposer, "Typing while switching");
  expect(document.activeElement).toBe(initialComposer);

  await vi.waitFor(() => expect(resolveDetail).toBeTypeOf("function"));
  resolveDetail(Response.json(writableChat));
  await vi.waitFor(() => expect(resolveMessages).toBeTypeOf("function"));
  resolveMessages(Response.json({
    items:[{type:"message", message:{
      id:"m1", conversation_id:"dm-write", sender_user_id:"u-pa", sender_type:"agent",
      sender:{type:"agent", id:"agent-pa", display_name:"Personal Agent"},
      content:"Live greeting", attachments:[], permission_requests:[], delivery_status:"completed", created_at:"2026-12-02T10:00:00Z",
    }}],
    next_before_message_id:null,
  }));

  expect(await screen.findByText("Live greeting")).toBeVisible();
  expect(screen.getByRole("textbox")).toBe(initialComposer);
  expect(readComposerSnapshot(initialComposer).draft).toBe("Typing while switching");
  expect(document.activeElement).toBe(initialComposer);
  unmount();

  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/chat/obs-1"]}>
        <DesktopHistoryProvider>
          <Routes><Route path="/chat/:conversationId" element={<ChatWorkspacePage/>}/></Routes>
        </DesktopHistoryProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
  expect(await screen.findByRole("heading", { name: "Observed Chat" })).toBeVisible();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(document.querySelector(".chat-pane-pending-composer")).toBeNull();
});

it("keeps cached desktop messages visible when sending an optimistic message while offline", async () => {
  useAuthStore.setState({user, hydrated:true, accessToken:null, sessionMode:"offline_cached"});
  setDesktopBootContextForTest({imOrigin:origin, platform:"darwin-arm64", contextEpoch:10, readHistory:true});
  const queryClient = new QueryClient({defaultOptions:{queries:{retry:false}}});
  queryClient.setQueryData(["chat", "conversations"], [{
    id:"dm-off",
    title:"Personal Agent · wechat",
    type:"direct",
    participants:[
      {id:"user-a", user_id:"user-a", type:"user", display_name:"Alice"},
      {id:"agent-pa", user_id:"u-pa", type:"agent", display_name:"Personal Agent"},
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
        {conversation_id:"dm-off", title:"Personal Agent · wechat", role:"member", revision:0, suspended:false, message_ids:["m1"], topics:[]},
      ]});
    }
    if (path.endsWith("/read")) {
      return Response.json({generation:"g", topics:[], messages:[
        {id:"m1", root_id:null, author:"Personal Agent", text:"Earlier cached reply", created_at:"2026-12-02T10:00:00Z", position:1},
      ]});
    }
    throw new TypeError("Failed to fetch");
  });

  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/chat/dm-off"]}>
        <DesktopHistoryProvider>
          <Routes><Route path="/chat/:conversationId" element={<ChatWorkspacePage/>}/></Routes>
        </DesktopHistoryProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );

  expect(await screen.findByText("Earlier cached reply")).toBeVisible();
  const composer = screen.getByRole("textbox");
  setComposerText(composer, "Queued offline note");
  fireEvent.keyDown(composer, { key: "Enter" });

  expect(await screen.findByText("Queued offline note")).toBeVisible();
  expect(screen.getByText("Earlier cached reply")).toBeVisible();
});

it("keeps thread composer mounted across remoteEnabled false->true while thread fetch is pending", async () => {
  useAuthStore.getState().setSession({access_token:"test-token", user}, true);
  setDesktopBootContextForTest({imOrigin:origin, platform:"darwin-arm64", contextEpoch:11, readHistory:true});
  const queryClient = new QueryClient({defaultOptions:{queries:{retry:false}}});
  const topic = {root_id:"root-1", preview:"Saved topic preview", created_at:"2026-12-02T10:00:00Z"};
  const groupChat = conversationFixture("c-thread", "一个群", {
    type:"group",
    participants:[
      {id:"user-a", user_id:"user-a", type:"user", display_name:"Alice"},
      {id:"agent-jj", user_id:"u-jj", type:"agent", display_name:"jj"},
    ],
    participant_ids:["user-a", "agent-jj"],
    can_write:true,
    is_member:true,
  });
  queryClient.setQueryData(["chat", "conversations"], [groupChat]);

  let resolveDetail!: (res: Response) => void;
  let resolveThreadHttp!: (res: Response) => void;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const path = String(input);
    if (path.endsWith("/state")) {
      return Response.json({generation:"g", user_id:user.id, im_origin:origin, bytes:2048, conversations:[
        {conversation_id:"c-thread", title:"一个群", role:"member", revision:0, suspended:false, message_ids:["m1", "r1"], topics:[topic]},
      ]});
    }
    if (path.endsWith("/read")) {
      const {root_id} = JSON.parse(String(init?.body));
      return Response.json({generation:"g", topics:[topic], messages:[
        {id:root_id ? "r1" : "m1", root_id, author:"jj", text:root_id ? "Cached reply" : "Cached main", created_at:"2026-12-02T10:00:00Z", position:1},
      ]});
    }
    if (path.endsWith("/conversations/c-thread")) {
      return new Promise<Response>(resolve => { resolveDetail = resolve; });
    }
    if (path.includes("/threads/root-1")) {
      return new Promise<Response>(resolve => { resolveThreadHttp = resolve; });
    }
    if (path.includes("/conversations/c-thread/messages")) {
      return Response.json({items:[], next_before_message_id:null});
    }
    return Response.json({items:[]});
  });

  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/chat/c-thread"]}>
        <DesktopHistoryProvider>
          <Routes><Route path="/chat/:conversationId" element={<ChatWorkspacePage/>}/></Routes>
        </DesktopHistoryProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );

  expect(await screen.findByText("Cached main")).toBeVisible();
  fireEvent.click(screen.getByText("Saved topic preview"));
  expect(await screen.findByText("Cached reply")).toBeVisible();

  const textboxesBefore = screen.getAllByRole("textbox");
  const threadComposer = textboxesBefore.at(-1)!;
  threadComposer.focus();
  setComposerText(threadComposer, "Replying before thread loads");
  expect(document.activeElement).toBe(threadComposer);

  // Conversation detail resolves -> ThreadColumn remoteEnabled flips false -> true while thread fetch stays in flight.
  await vi.waitFor(() => expect(resolveDetail).toBeTypeOf("function"));
  resolveDetail(Response.json(groupChat));
  await vi.waitFor(() => expect(resolveThreadHttp).toBeTypeOf("function"));

  // Thread composer must stay the exact same DOM node with focus and draft preserved.
  expect(screen.getAllByRole("textbox").at(-1)).toBe(threadComposer);
  expect(readComposerSnapshot(threadComposer).draft).toBe("Replying before thread loads");
  expect(document.activeElement).toBe(threadComposer);
});

it("preserves peer sender labels for saved-only chats, hides offline Join button for non-member public groups, and revokes composer on server downgrade/404", async () => {
  // 1. Saved-only chat without localConversations keeps peer sender label and has no "?" header avatar.
  useAuthStore.setState({user, hydrated:true, accessToken:null, sessionMode:"offline_cached"});
  setDesktopBootContextForTest({imOrigin:origin, platform:"darwin-arm64", contextEpoch:12, readHistory:true});
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const path = String(input);
    if (path.endsWith("/state")) {
      return Response.json({generation:"g", user_id:user.id, im_origin:origin, bytes:1024, conversations:[
        {conversation_id:"saved-group", title:"Saved Group", role:"member", revision:0, suspended:false, message_ids:["sg1"], topics:[]},
      ]});
    }
    if (path.endsWith("/read")) {
      return Response.json({generation:"g", topics:[], messages:[
        {id:"sg1", root_id:null, author:"Teammate", text:"Saved group message", created_at:"2026-12-02T10:00:00Z", position:1},
      ]});
    }
    throw new Error("Unexpected remote fetch while offline");
  });

  const savedOnlyView = render(
    <QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>
      <MemoryRouter initialEntries={["/chat/saved-group"]}>
        <DesktopHistoryProvider>
          <Routes><Route path="/chat/:conversationId" element={<ChatWorkspacePage/>}/></Routes>
        </DesktopHistoryProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
  expect(await screen.findByText("Saved group message")).toBeVisible();
  expect(savedOnlyView.container.querySelector('[data-message-id="sg1"] .chat-bubble-sender')).toHaveTextContent("Teammate");
  expect(savedOnlyView.container.querySelector(".chat-pane-header .chat-avatar")).toBeNull();
  savedOnlyView.unmount();

  // 2. Offline cached public non-member group must not show an unbacked Join button.
  const offlineClient = new QueryClient({defaultOptions:{queries:{retry:false}}});
  offlineClient.setQueryData(["chat", "conversations"], [conversationFixture("pub-1", "Public Room", {
    type:"group",
    visibility:"public",
    is_member:false,
    can_write:false,
  })]);
  const publicView = render(
    <QueryClientProvider client={offlineClient}>
      <MemoryRouter initialEntries={["/chat/pub-1"]}>
        <DesktopHistoryProvider>
          <Routes><Route path="/chat/:conversationId" element={<ChatWorkspacePage/>}/></Routes>
        </DesktopHistoryProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
  expect(await screen.findByRole("heading", { name: "Public Room" })).toBeVisible();
  expect(screen.queryByRole("button", { name: /Join|加入/i })).not.toBeInTheDocument();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  publicView.unmount();
  fetchSpy.mockRestore();

  // 3. Stale writable list metadata downgrades to read-only or closes on 404 when server detail returns.
  useAuthStore.getState().setSession({access_token:"test-token", user}, true);
  setDesktopBootContextForTest({imOrigin:origin, platform:"darwin-arm64", contextEpoch:13, readHistory:true});
  const staleChat = conversationFixture("stale-1", "Stale Group", {
    type:"group",
    participants:[{id:"user-a", user_id:"user-a", type:"user", display_name:"Alice"}],
    participant_ids:["user-a"],
    can_write:true,
    is_member:true,
  });
  const downgradeClient = new QueryClient({defaultOptions:{queries:{retry:false}}});
  downgradeClient.setQueryData(["chat", "conversations"], [staleChat]);
  let resolveDetail!: (res: Response) => void;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const path = String(input);
    if (path.endsWith("/state")) return Response.json({generation:"g", user_id:user.id, im_origin:origin, bytes:0, conversations:[]});
    if (path.endsWith("/conversations/stale-1")) return new Promise<Response>(resolve => { resolveDetail = resolve; });
    if (path.includes("/conversations/stale-1/messages")) return Response.json({items:[], next_before_message_id:null});
    return Response.json({items:[]});
  });

  render(
    <QueryClientProvider client={downgradeClient}>
      <MemoryRouter initialEntries={["/chat/stale-1"]}>
        <DesktopHistoryProvider>
          <Routes><Route path="/chat/:conversationId" element={<ChatWorkspacePage/>}/></Routes>
        </DesktopHistoryProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
  expect(screen.getByRole("textbox")).toBeVisible();
  await vi.waitFor(() => expect(resolveDetail).toBeTypeOf("function"));
  resolveDetail(Response.json({...staleChat, can_write:false}));
  await vi.waitFor(() => expect(screen.queryByRole("textbox")).not.toBeInTheDocument());
});

it("keeps saved topics on their roots, uses stable authors and groups dates in both readers", async () => {
  useAuthStore.setState({user, hydrated:true, accessToken:null, sessionMode:"offline_cached"});
  setDesktopBootContextForTest({imOrigin:origin, platform:"darwin-arm64", contextEpoch:9, readHistory:true});
  const topic = {root_id:"root", preview:"Follow-up", created_at:"2026-12-05T10:00:00Z"};
  const rows = ["root","other","legacy","reply1","reply2"].map((id, index) => ({
    id, text:"Body " + id, root_id:index < 3 ? null : "root", author:"Alice", position:index,
    created_at:"2026-12-0"+(1+index)+"T10:00:00Z",
    ...(id === "legacy" ? {} : {sender_type:"user", sender_user_id:index === 0 ? user.id : "second"}),
  }));
  vi.spyOn(globalThis,"fetch").mockImplementation(async (input,init) => {
    if (String(input).endsWith("/state")) return Response.json({generation:"g",user_id:user.id,im_origin:origin,bytes:4096,
      conversations:[{conversation_id:"c",title:"Chat",role:"member",revision:0,suspended:false,message_ids:rows.map(r=>r.id),topics:[topic]}]});
    if (String(input).endsWith("/read")) return Response.json({generation:"g",topics:[topic],
      messages:rows.filter(row=>row.root_id === JSON.parse(String(init?.body)).root_id)});
    throw new Error("Offline");
  });
  const {container} = render(<QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={["/chat/c"]}>
    <DesktopHistoryProvider><Routes><Route path="/chat/:conversationId" element={<ChatWorkspacePage/>}/></Routes></DesktopHistoryProvider>
  </MemoryRouter></QueryClientProvider>);
  await screen.findByText("Body root");
  const row = (id:string) => container.querySelector('[data-message-id="'+id+'"]');
  const entry = screen.getByText("Follow-up");
  expect(row("root")).toContainElement(entry);
  expect(container.querySelectorAll(".chat-thread-entry")).toHaveLength(1);
  expect(row("root")).toHaveClass("chat-bubble--user");
  expect(row("other")).not.toHaveClass("chat-bubble--user");
  expect(row("legacy")).not.toHaveClass("chat-bubble--user");
  expect(screen.getAllByTestId("chat-time-divider")).toHaveLength(3);
  expect(screen.queryByText("Body reply1")).toBeNull();
  fireEvent.click(entry);
  expect(await screen.findByText("Body reply2")).toBeVisible();
  expect(screen.getAllByTestId("thread-time-divider")).toHaveLength(2);
});
