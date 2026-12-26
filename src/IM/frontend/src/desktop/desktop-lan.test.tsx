import "fake-indexeddb/auto";
import {AppProviders} from "../app/providers";
import {prepareSendAttempt, listSendAttempts} from "../features/chat/components/send-attempt-store";
import {useAuthStore} from "../features/auth/auth-store";
import {testAuthUser} from "../test/auth-user";
import {CACHED_PROFILE_STORAGE_KEY} from "../features/auth/cached-profile";
import {render, screen, fireEvent, waitFor, act} from "@testing-library/react";
import {afterEach, it, expect, vi} from "vitest";
import {QueryClient, QueryClientProvider} from "@tanstack/react-query";
import {setDesktopBootContextForTest, getDesktopBootContext} from "./desktop-context";
import {DesktopApiError, desktopLan} from "./desktop-api";
import {LanProvider, LanEntry} from "./desktop-lan";
import {setLanguage} from "../i18n";
import {composerStoreFor, EMPTY_COMPOSER_SNAPSHOT, writeComposerSnapshot} from "../features/chat/components/composer-draft-store";

const boot = {imOrigin:"http://10.0.0.2:8000", platform:"darwin-arm64" as const, contextEpoch:1, storageKey:"lan://one"};
const status = {version:2, previous_origin:"http://10.0.0.1:8000", current_origin:boot.imOrigin, pending:false, error:null, node_running:false};
function mount(role:"owner"|"member") {
  setLanguage("zh");
  vi.stubGlobal("ResizeObserver", class {observe() {} disconnect() {}});
  setDesktopBootContextForTest({...boot, ...(role==="owner"?{workspaceMode:"solo", storageKey:"solo://local"}:{})});
  vi.spyOn(desktopLan,"status").mockResolvedValue({...status, role, pending:role==="owner"});
  render(<QueryClientProvider client={new QueryClient()}><LanProvider>
    <LanEntry mode="sidebar"/><LanEntry mode="offline"/><textarea defaultValue="草稿"/>
  </LanProvider></QueryClientProvider>);
}
afterEach(()=>{
  setDesktopBootContextForTest(undefined);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("stores the first login profile under the trusted binding before the first cache write",()=>{
  setDesktopBootContextForTest({...boot,storageKey:boot.imOrigin});
  useAuthStore.getState().setSession({access_token:"test",user:testAuthUser("test","test","Test"),lan_im_id:"one"});
  expect(localStorage.getItem(`${CACHED_PROFILE_STORAGE_KEY}::${boot.storageKey}`)).toContain("Test");
  expect(localStorage.getItem(`${CACHED_PROFILE_STORAGE_KEY}::${boot.imOrigin}`)).toBeNull();
  useAuthStore.getState().clear();
});
it("keeps the draft across address and epoch changes only for the same bound workspace and account",()=>{
  setDesktopBootContextForTest(boot);
  writeComposerSnapshot(composerStoreFor("me"),"chat",{...EMPTY_COMPOSER_SNAPSHOT,draft:"hello",revision:"one"});
  // Changing the epoch creates a fresh store and exercises sessionStorage hydration.
  setDesktopBootContextForTest({...boot,storageKey:"lan://two"});
  expect(composerStoreFor("me").get("chat")).toBeUndefined();
  // Refresh failed before another workspace could identify the user.
  useAuthStore.getState().clear();
  expect(sessionStorage.getItem("crewden:composer-drafts::lan://one::me")).toContain("hello");
  setDesktopBootContextForTest({...boot,imOrigin:"http://10.0.0.9:8000",contextEpoch:3});
  expect(composerStoreFor("someone").get("chat")).toBeUndefined();
  expect(composerStoreFor("me").get("chat")?.draft).toBe("hello");
});
it("closes without acknowledging or disrupting the composer",async()=>{
  mount("owner");
  const ack = vi.spyOn(desktopLan,"acknowledge").mockResolvedValue({ok:true});
  const trigger=await screen.findByText("团队连接地址已变化");
  fireEvent.click(trigger);
  expect(screen.getByText(status.previous_origin)).toBeVisible();
  fireEvent.pointerDown(screen.getByDisplayValue("草稿"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(ack).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  fireEvent.click(screen.getByText("我已通知成员"));
  await waitFor(()=>expect(ack).toHaveBeenCalledWith(2));
});
it("cancels a delayed verification, preserves the preview and only commits a fresh ticket",async()=>{
  mount("member");
  let resolve!: (r:{ticket:string})=>void;
  const verify = vi.spyOn(desktopLan,"verify").mockReturnValueOnce(new Promise(r=>{resolve=r})).mockRejectedValueOnce(new Error("地址不匹配")).mockResolvedValue({ticket:"new"});
  const commit = vi.spyOn(desktopLan,"commit").mockResolvedValue({ok:true,context_epoch:2});
  const trigger=await screen.findByText("更新连接地址");
  fireEvent.click(trigger);
  const input = screen.getByLabelText("管理员提供的新地址");
  const origin = "http://10.1.1.1:8888";
  fireEvent.change(input,{target:{value:"地址 "+origin}});
  expect(input).toHaveValue(origin);
  expect(verify).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("验证并更新"));
  fireEvent.keyDown(document,{key:"Escape"});
  await act(async()=>resolve({ticket:"old"}));
  expect(commit).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  expect(screen.getByLabelText("管理员提供的新地址")).toHaveValue(origin);
  fireEvent.click(screen.getByText("验证并更新"));
  expect(await screen.findByText("地址不匹配")).toBeVisible();
  fireEvent.click(screen.getByText("验证并更新"));
  await waitFor(()=>expect(commit).toHaveBeenCalledWith(boot.storageKey,"new"));
  expect(getDesktopBootContext()).toMatchObject({imOrigin:origin, storageKey:boot.storageKey});
});

it("preserves the LAN outbox and draft on a workspace switch, then clears them on logout",async()=>{
  setDesktopBootContextForTest(boot);
  const session = {access_token:"test",user:testAuthUser("alice","alice","Alice")};
  useAuthStore.getState().setSession(session);
  render(<AppProviders/>);
  const draft = {...EMPTY_COMPOSER_SNAPSHOT,draft:"keep",revision:"rev-1"};
  writeComposerSnapshot(composerStoreFor("alice"),"chat",draft);
  await prepareSendAttempt("alice","chat",draft,{text:"keep",attachments:[]});
  act(()=>useAuthStore.getState().clear({preservePersistence:true}));
  setDesktopBootContextForTest({...boot,contextEpoch:4,imOrigin:"http://10.0.0.7:8000"});
  act(()=>useAuthStore.getState().setSession(session));
  expect(composerStoreFor("alice").get("chat")?.draft).toBe("keep");
  expect(await listSendAttempts("alice","chat")).toHaveLength(1);
  act(()=>useAuthStore.getState().clear());
  expect(composerStoreFor("alice").get("chat")).toBeUndefined();
  expect(await listSendAttempts("alice","chat")).toHaveLength(0);
});

it("enables LAN address recovery and preserves drafts for legacy standalone http://<LAN-IP> workspaces",async()=>{
  setLanguage("zh");
  vi.stubGlobal("ResizeObserver", class {observe() {} disconnect() {}});
  const legacyOrigin = "http://192.168.10.5:8011";
  const nextOrigin = "http://192.168.10.25:8011";
  const legacyBoot = {
    imOrigin: legacyOrigin,
    platform: "darwin-arm64" as const,
    contextEpoch: 1,
    workspaceMode: "remote" as const,
    storageKey: legacyOrigin,
  };
  setDesktopBootContextForTest(legacyBoot);
  const session = {access_token:"test",user:testAuthUser("bob","bob","Bob")};
  useAuthStore.getState().setSession(session);
  writeComposerSnapshot(composerStoreFor("bob"),"chat",{...EMPTY_COMPOSER_SNAPSHOT,draft:"standalone draft",revision:"r1"});
  vi.spyOn(desktopLan,"status").mockResolvedValue({...status, role:"member", current_origin:legacyOrigin, pending:false});
  const verify = vi.spyOn(desktopLan,"verify").mockResolvedValue({ticket:"legacy-ticket"});
  const commit = vi.spyOn(desktopLan,"commit").mockResolvedValue({ok:true,context_epoch:2});
  render(<QueryClientProvider client={new QueryClient()}><LanProvider>
    <LanEntry mode="offline"/>
  </LanProvider></QueryClientProvider>);
  const trigger = await screen.findByText("更新连接地址");
  fireEvent.click(trigger);
  fireEvent.change(screen.getByLabelText("管理员提供的新地址"),{target:{value:nextOrigin}});
  fireEvent.click(screen.getByText("验证并更新"));
  await waitFor(()=>expect(verify).toHaveBeenCalledWith(legacyOrigin, nextOrigin));
  await waitFor(()=>expect(commit).toHaveBeenCalledWith(legacyOrigin, "legacy-ticket"));
  expect(getDesktopBootContext()).toMatchObject({imOrigin:nextOrigin, storageKey:legacyOrigin, contextEpoch:2});
  expect(composerStoreFor("bob").get("chat")?.draft).toBe("standalone draft");
  act(()=>useAuthStore.getState().clear());
});

it("does not query desktopLan on HTTPS, loopback, or plain Web sessions",async()=>{
  const spy = vi.spyOn(desktopLan,"status").mockResolvedValue({...status, role:"member"});
  for (const ctx of [
    null,
    {imOrigin:"https://im.nanoim.win", platform:"darwin-arm64" as const, contextEpoch:1, workspaceMode:"remote" as const, storageKey:"https://im.nanoim.win"},
    {imOrigin:"http://127.0.0.1:8011", platform:"darwin-arm64" as const, contextEpoch:1, workspaceMode:"remote" as const, storageKey:"http://127.0.0.1:8011"},
  ]) {
    setDesktopBootContextForTest(ctx);
    const view = render(<QueryClientProvider client={new QueryClient()}><LanProvider><LanEntry mode="offline"/></LanProvider></QueryClientProvider>);
    expect(screen.queryByText("更新连接地址")).toBeNull();
    view.unmount();
  }
  expect(spy).not.toHaveBeenCalled();
});

it("offers inline force-stop confirmation on busy/unresponsive hold failure, preserves state on cancel, and never offers force on foreign_owner", async () => {
  mount("member");
  const origin = "http://10.1.1.9:8888";
  const verify = vi.spyOn(desktopLan, "verify").mockResolvedValueOnce({ ticket: "t1" }).mockResolvedValueOnce({ ticket: "t2" });
  const commit = vi
    .spyOn(desktopLan, "commit")
    .mockRejectedValueOnce(new DesktopApiError(409, "busy", "lan_move_node_busy"));

  fireEvent.click(await screen.findByText("更新连接地址"));
  fireEvent.change(screen.getByLabelText("管理员提供的新地址"), { target: { value: origin } });
  fireEvent.click(screen.getByText("验证并更新"));

  expect(await screen.findByText(/本机设备正在运行任务或更新/)).toBeVisible();
  expect(screen.getByText("强制停止并更新地址")).toBeVisible();

  // Cancel clears confirmation without force-committing.
  fireEvent.click(screen.getByText("取消"));
  expect(screen.queryByText("强制停止并更新地址")).toBeNull();
  expect(commit).toHaveBeenCalledTimes(1);
  expect(commit).toHaveBeenCalledWith(boot.storageKey, "t1");

  // Trigger unresponsive in English to confirm bilingual copy, then confirm force update.
  await act(async () => {
    setLanguage("en");
  });
  verify.mockResolvedValueOnce({ ticket: "t3" });
  commit
    .mockRejectedValueOnce(new DesktopApiError(409, "unresponsive", "lan_move_node_unresponsive"))
    .mockResolvedValueOnce({ ok: true, context_epoch: 3 });

  fireEvent.click(screen.getByText("Verify and update"));
  expect(await screen.findByText(/not responding/i)).toBeVisible();
  fireEvent.click(screen.getByText("Force stop and update address"));
  await waitFor(() => expect(commit).toHaveBeenLastCalledWith(boot.storageKey, "t3", true));
  expect(getDesktopBootContext()).toMatchObject({ imOrigin: origin, contextEpoch: 3 });

  // Foreign owner never offers force stop.
  await act(async () => {
    setLanguage("zh");
  });
  verify.mockResolvedValueOnce({ ticket: "t4" });
  commit.mockRejectedValueOnce(new DesktopApiError(403, "foreign", "lan_move_foreign_owner"));
  fireEvent.click(await screen.findByText("更新连接地址"));
  fireEvent.change(screen.getByLabelText("管理员提供的新地址"), { target: { value: "http://10.1.1.10:8888" } });
  fireEvent.click(screen.getByText("验证并更新"));
  expect(await screen.findByText(/归属于其他账号/)).toBeVisible();
  expect(screen.queryByText("强制停止并更新地址")).toBeNull();
});

it("clears plain Web localStorage composer drafts on sign-out even on a private RFC1918 LAN origin",()=>{
  setDesktopBootContextForTest(null);
  const draftKey = "crewden:composer-drafts::http://192.168.10.5:8011::web-user";
  localStorage.setItem(draftKey, JSON.stringify({chat:{draft:"secret"}}));
  useAuthStore.getState().setSession({access_token:"test",user:testAuthUser("web-user","web-user","Web User")});
  act(()=>useAuthStore.getState().clear());
  expect(localStorage.getItem(draftKey)).toBeNull();
});
