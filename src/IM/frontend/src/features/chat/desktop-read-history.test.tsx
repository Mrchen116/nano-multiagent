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
