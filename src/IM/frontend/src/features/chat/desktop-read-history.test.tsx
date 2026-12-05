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
