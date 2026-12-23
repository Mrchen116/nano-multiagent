import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { desktopHistoryApi } from "../../desktop/desktop-api";
import { setDesktopBootContextForTest } from "../../desktop/desktop-context";
import { testAuthUser } from "../../test/auth-user";
import { useAuthStore } from "../auth/auth-store";
import { DesktopHistorySession } from "./desktop-history-session";
import { DesktopHistoryProvider, useCaptureDesktopText, useDesktopHistory } from "./desktop-history-view";

vi.mock("../../realtime/user-stream", () => ({subscribeUserStream: () => () => {}}));

const user = testAuthUser("reader", "alice", "Alice");
const origin = "https://im.example";
const directory = {generation:"g", user_id:user.id, im_origin:origin, bytes:0, conversations:[]};
const reply = () => Response.json({
  access:"member", dissolved_at:null, execution_cleanup_revision:0,
  items:[{id:"m", message:{id:"m", root_id:null, author:"Alice", text:"Verified text", created_at:"2026-12-03T12:00:00Z", position:1}}],
});

beforeEach(() => {
  useAuthStore.getState().setSession({access_token:"token", user}, true);
  setDesktopBootContextForTest({imOrigin:origin, platform:"darwin-arm64", contextEpoch:1, readHistory:true});
  vi.spyOn(desktopHistoryApi, "state").mockResolvedValue(directory);
  vi.spyOn(desktopHistoryApi, "write").mockResolvedValue({generation:"g", bytes:0});
});
afterEach(() => {
  cleanup();
  setDesktopBootContextForTest(undefined);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useAuthStore.getState().clear();
});

it("continues to verify the next conversation after a timeout and opts into author identity without changing the body", async () => {
  vi.mocked(desktopHistoryApi.state).mockResolvedValue({...directory, conversations:["slow","next"].map(conversation_id => ({
    conversation_id, title:conversation_id, role:"member", revision:0, suspended:false, message_ids:["m"], topics:[],
  }))});
  const remote = vi.spyOn(globalThis,"fetch").mockRejectedValueOnce(new DOMException("Timed out","TimeoutError")).mockResolvedValueOnce(reply());
  const session = new DesktopHistorySession(user.id,origin);
  session.start();
  await session.recover();
  session.stop();
  expect(desktopHistoryApi.write).toHaveBeenCalledWith(expect.objectContaining({action:"reconcile", conversation_id:"next"}));
  const init = remote.mock.calls[1][1];
  expect(new Headers(init?.headers).get("x-crewden-history-author")).toBe("1");
  expect(JSON.parse(String(init?.body))).toEqual({message_ids:["m"]});
});

async function openMessage() {
  let session!: DesktopHistorySession;
  function Reader() {
    const root = useRef<HTMLDivElement>(null);
    session = useDesktopHistory().session!;
    useCaptureDesktopText(root, "c", "Chat");
    return <div ref={root} className="chat-pane-messages"><span data-history-chat="c" data-history-message="m">Rendered text</span></div>;
  }
  const bounds = new DOMRect(0,0,100,20);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(document, "createRange").mockReturnValue({selectNodeContents:vi.fn(), getClientRects:() => [bounds]} as unknown as Range);
  let intersect!: (visible:boolean) => void;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private callback: (entries:Partial<IntersectionObserverEntry>[]) => void) {}
    observe(target:Element) {
      intersect = visible => this.callback([{target, isIntersecting:visible, intersectionRect:bounds}]);
    }
    disconnect() {}
    unobserve() {}
  });
  const view = render(<DesktopHistoryProvider><Reader/></DesktopHistoryProvider>);
  vi.spyOn(view.container.firstElementChild!, "getBoundingClientRect").mockReturnValue(bounds);
  await waitFor(() => expect(intersect).toBeDefined());
  await act(async () => intersect(true));
  return {session, leave:() => intersect(false)};
}

it.each(["timeout","503","storage"])("rechecks still visible text after %s on recovery, without scrolling or duplicating a save", async failure => {
  const remote = vi.spyOn(globalThis,"fetch").mockImplementation(async () => reply());
  if (failure === "timeout") remote.mockRejectedValueOnce(new DOMException("Timed out","TimeoutError"));
  if (failure === "503") remote.mockResolvedValueOnce(new Response(null,{status:503}));
  if (failure === "storage") vi.mocked(desktopHistoryApi.write).mockRejectedValueOnce(new Error("Write failed"));
  await openMessage();
  expect(remote).toHaveBeenCalledTimes(1);
  await act(async () => { window.dispatchEvent(new Event("online")); });
  fireEvent.focus(window);
  expect(remote).toHaveBeenCalledTimes(2);
  expect(desktopHistoryApi.write).toHaveBeenCalledTimes(failure === "storage" ? 2 : 1);
  expect(desktopHistoryApi.write).toHaveBeenLastCalledWith(expect.objectContaining({
    action:"read", messages:[expect.objectContaining({text:"Verified text"})],
  }));
});

it.each([
  null, {action:"clear"}, {action:"forget",conversation_id:"c"}, {action:"forget",conversation_id:"c",message_id:"m"},
  {action:"suspend",conversation_id:"c"},
] as const)("does not replay a failed admission after leaving the viewport or invalidation %j", async change => {
  const remote = vi.spyOn(globalThis,"fetch").mockRejectedValueOnce(new TypeError("Offline")).mockResolvedValueOnce(reply());
  const {session,leave} = await openMessage();
  if (change) await act(async () => session.invalidate(change));
  else leave();
  await act(async () => session.recover());
  expect(remote).toHaveBeenCalledTimes(1);
  expect(desktopHistoryApi.write).not.toHaveBeenCalledWith(expect.objectContaining({action:"read"}));
});

it("waits for in-flight admission and retries only after it fails, even if online arrived first", async () => {
  let fail!: () => void;
  const remote = vi.spyOn(globalThis,"fetch").mockImplementationOnce(() => new Promise((_,reject) => {
    fail = () => reject(new TypeError("Connection lost"));
  })).mockResolvedValueOnce(reply());
  const {session} = await openMessage();
  await act(async () => { window.dispatchEvent(new Event("online")); });
  fireEvent.focus(window);
  expect(remote).toHaveBeenCalledTimes(1);
  await act(async () => { fail(); });
  expect(remote).toHaveBeenCalledTimes(2);
  expect(desktopHistoryApi.write).toHaveBeenCalledTimes(1);
  await act(async () => session.recover());
  expect(remote).toHaveBeenCalledTimes(2);
});

it.each(["other", "same", "discard", "clear", "leave", "account"] as const)(
  "rechecks only still-visible eligible text after an in-flight invalidation (%s)", async scenario => {
    setDesktopBootContextForTest({imOrigin:origin, platform:"win32-x64", contextEpoch:1, readHistory:true});
    let release!: (response:Response) => void;
    const pending = new Promise<Response>(resolve => { release = resolve; });
    const remote = vi.spyOn(globalThis,"fetch").mockReturnValueOnce(pending).mockImplementation(async () => reply());
    const {session,leave} = await openMessage();
    expect(remote).toHaveBeenCalledTimes(1);
    // The native host rotates the whole directory generation even for a single suspension.
    vi.mocked(desktopHistoryApi.state).mockResolvedValue({...directory,generation:"next"});
    await act(async () => {
      if (scenario === "clear") await session.invalidate({action:"clear"});
      else if (scenario === "discard") await session.event({eventType:"message.discarded", payload:{conversation_id:"c",message_id:"m"}});
      else await session.event({eventType:"conversation.membership_changed",payload:{conversation_id:scenario === "same" ? "c" : "b"}});
      if (scenario === "leave") leave();
      if (scenario === "account") useAuthStore.getState().setSession({access_token:"new",user:testAuthUser("other","bob","Bob")},true);
    });
    await act(async () => { release(reply()); await pending; });
    expect(desktopHistoryApi.write).not.toHaveBeenCalledWith(expect.objectContaining({action:"read"}));
    await act(async () => session.recover());
    await act(async () => session.recover());
    const reads = vi.mocked(desktopHistoryApi.write).mock.calls.filter(([change]) => change.action === "read");
    expect(remote).toHaveBeenCalledTimes(scenario === "other" ? 2 : 1);
    expect(reads).toHaveLength(scenario === "other" ? 1 : 0);
    if (scenario === "other") expect(reads[0][0]).toMatchObject({
      conversation_id:"c",generation:"next",messages:[{id:"m",text:"Verified text"}],
    });
  },
);

it.each([false,true])("waits for pending host invalidations before recovery retries (second queued: %s)", async second => {
  setDesktopBootContextForTest({imOrigin:origin, platform:"win32-x64", contextEpoch:1, readHistory:true});
  let releaseFirst!: (response:Response) => void;
  let releaseSuspend!: () => void;
  const first = new Promise<Response>(resolve => { releaseFirst = resolve; });
  let releaseSecond!: () => void;
  const secondSuspend = new Promise<void>(resolve => { releaseSecond = resolve; });
  const suspend = new Promise<void>(resolve => { releaseSuspend = resolve; });
  const remote = vi.spyOn(globalThis,"fetch").mockReturnValueOnce(first).mockImplementation(async () => reply());
  vi.mocked(desktopHistoryApi.write).mockImplementation(async change => {
    if (change.action === "suspend") {
      await (change.conversation_id === "b" ? suspend : secondSuspend);
      const generation = change.conversation_id;
      vi.mocked(desktopHistoryApi.state).mockResolvedValue({...directory,generation});
      return {generation,bytes:0};
    }
    return {generation:change.generation,bytes:0};
  });
  const {session} = await openMessage();
  let recovery!: Promise<void>;
  let invalidation!: Promise<void>;
  await act(async () => { recovery = session.recover(); });
  await act(async () => {
    invalidation = session.event({
      eventType:"conversation.membership_changed",payload:{conversation_id:"b"},
    });
  });
  expect(desktopHistoryApi.write).toHaveBeenCalledWith(expect.objectContaining({action:"suspend",conversation_id:"b",generation:"g"}));
  await act(async () => { releaseFirst(reply()); await first; });
  expect(desktopHistoryApi.write).not.toHaveBeenCalledWith(expect.objectContaining({action:"read"}));
  const queued = second && session.event({eventType:"conversation.membership_changed",payload:{conversation_id:"d"}});
  await act(async () => { releaseSuspend(); await invalidation; });
  await act(async () => { releaseSecond(); await queued; await recovery; });
  await act(async () => session.recover());
  expect(remote).toHaveBeenCalledTimes(2);
  expect(desktopHistoryApi.write).toHaveBeenCalledWith(expect.objectContaining({action:"read",conversation_id:"c",generation:second ? "d" : "b"}));
});
