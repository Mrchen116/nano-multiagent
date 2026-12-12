import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setDesktopBootContextForTest } from "../../desktop/desktop-context";
import { setLanguage } from "../../i18n";
import { testAuthUser } from "../../test/auth-user";
import { JoinPage } from "./join-page";
import { RegisterPage } from "./register-page";
import { MembershipPage } from "./membership-page";
import { OAuthCompletePage } from "./oauth-complete-page";
import * as authApi from "./auth-api";
import { useAuthStore } from "./auth-store";
import { DEFAULT_AUTH_CONFIG, getCachedAuthConfig, setAuthConfigCacheForTest } from "./use-auth-config";

const config = {...DEFAULT_AUTH_CONFIG,team_name:"Design Crew",public_application_enabled:true};
const applicant = testAuthUser("applicant","lin","Lin",{membership_status:"pending",team_role:null,owned_node_ids:[]});
const json = (value:unknown,status=200) => Response.json(value,{status});
function mount(path:string) {
  return render(<MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/register" element={<RegisterPage/>}/><Route path="/join" element={<JoinPage/>}/><Route path="/membership" element={<MembershipPage/>}/>
    <Route path="/auth/oauth/complete" element={<OAuthCompletePage/>}/>
    <Route path="/onboarding" element={<p>First setup</p>}/><Route path="/chat" element={<p>Crew chats</p>}/><Route path="/login" element={<p>Sign in page</p>}/>
  </Routes></MemoryRouter>);
}
beforeEach(() => {
  setLanguage("en");useAuthStore.getState().clear();setAuthConfigCacheForTest(config);
  vi.spyOn(authApi, "getAuthConfig").mockImplementation(async () => getCachedAuthConfig() ?? config);
  useAuthStore.setState({hydrated:true,hydrationError:false});
});
afterEach(() => {setDesktopBootContextForTest(undefined);vi.useRealTimers();vi.restoreAllMocks();setAuthConfigCacheForTest(null);});

it.each(["invite_invalid", "invite_required"])("returns an OAuth %s admission failure to the joining flow", async error => {
  window.location.hash = `#error=${error}`;
  setAuthConfigCacheForTest({...config, public_application_enabled:false});
  mount("/auth/oauth/complete");
  expect(await screen.findByRole("heading", {name:error === "invite_invalid" ? "This invitation is no longer valid" : "Design Crew is invitation only"})).toBeVisible();
  expect(screen.queryByText("Sign in page")).toBeNull();
  expect(window.location.hash).toBe("");
});

it.each(["", "%20%20"])("does not turn a supplied empty invitation into an application (%s)", async code => {
  mount(`/register?invite=${code}`);
  expect(await screen.findByRole("heading", {name:"This invitation is no longer valid"})).toBeVisible();
  expect(screen.queryByRole("button", {name:"Submit application"})).toBeNull();
});

it("revalidates the joining policy cached before another administrator opened applications", async () => {
  vi.mocked(authApi.getAuthConfig).mockRestore();
  setAuthConfigCacheForTest({...config, public_application_enabled:false});
  const fetch = vi.spyOn(globalThis,"fetch").mockResolvedValue(json(config));
  mount("/join");
  expect(await screen.findByRole("link", {name:"Apply to join"})).toBeVisible();
  expect(fetch.mock.calls.some(([url]) => String(url).endsWith("/auth/config"))).toBe(true);
});

it.each([false, true])("waits for fresh policy before redirecting registration from a stale closed/setup cache (setup=%s)", async setupRequired => {
  vi.mocked(authApi.getAuthConfig).mockRestore();
  setAuthConfigCacheForTest({...config, public_application_enabled:false, setup_required:setupRequired});
  vi.spyOn(globalThis,"fetch").mockResolvedValue(json(config));
  mount("/register");
  expect(await screen.findByRole("button", {name:"Submit application"})).toBeVisible();
  expect(screen.getByRole("heading", {name:"Apply to join Design Crew"})).toBeVisible();
});

it("shows the team and approval requirement, registers once and stays restricted", async () => {
  const fetch = vi.spyOn(globalThis,"fetch").mockImplementation(async (input,init) => {
    if (String(input).endsWith("/auth/register")) return json({access_token:"pending-token",user:applicant},201);
    if (String(input).endsWith("/auth/me")) return json(applicant);
    return json({},404);
  });
  mount("/register");
  expect(screen.getByRole("heading",{name:"Apply to join Design Crew"})).toBeVisible();
  expect(screen.getByText(/administrator must approve/i)).toBeVisible();
  expect(screen.queryByLabelText("Invite code")).toBeNull();
  await userEvent.type(screen.getByLabelText(/^Username/),"lin");
  await userEvent.type(screen.getByLabelText(/^Password/),"valid-password");
  await userEvent.click(screen.getByRole("button",{name:"Submit application"}));
  expect(await screen.findByRole("heading",{name:"Waiting for approval"})).toBeVisible();
  expect(screen.getByText("Design Crew",{selector:"strong"})).toBeVisible();
  expect(screen.queryByRole("button",{name:/Refresh status|Apply to join|Continue/})).toBeNull();
  expect(fetch.mock.calls.filter(([url]) => String(url).includes("/company/join"))).toHaveLength(0);
  expect(fetch.mock.calls.filter(([,init]) => init?.method === "POST")).toHaveLength(1);
});

it("uses the original Chinese invitation caption with the creator’s name", async () => {
  setLanguage("zh");
  vi.spyOn(authApi, "previewInvite").mockResolvedValue({
    valid: true, team_name: "XX 科技", inviter_display_name: "王磊",
  });
  mount("/register?invite=VALID-INVITE");
  expect(await screen.findByText("王磊 分享的邀请链接")).toBeVisible();
});

it.each([false, true])("joins by invite and opens the appropriate welcome (desktop=%s)", async desktop => {
  if (desktop) setDesktopBootContextForTest({imOrigin:"https://design.example.com",contextEpoch:1,platform:"darwin-arm64"});
  let body:Record<string,unknown>|undefined;
  vi.spyOn(globalThis,"fetch").mockImplementation(async (input,init) => {
    if (String(input).includes("/invite-preview?")) return json({valid:true,team_name:"Design Crew",inviter_display_name:"Lin Yao"});
    if (String(input).endsWith("/auth/register")) {body=JSON.parse(String(init?.body));return json({access_token:"joined",user:{...applicant,membership_status:"active",team_role:"member"}},201);}
    return json({},404);
  });
  mount("/register?invite=VALID-INVITE");
  expect(await screen.findByRole("heading",{name:"Join Design Crew"})).toBeVisible();
  const banner = screen.getByText("You’re invited to Design Crew").closest(".im-auth-admin-notice");
  expect(banner).toBeVisible();
  expect(banner).toHaveTextContent("Invited by Lin Yao");
  expect(banner?.previousElementSibling).toHaveClass("crew-account-heading");
  expect(screen.queryByText(/administrator must approve/i)).toBeNull();
  expect(screen.queryByLabelText("Invite code")).toBeNull();
  await userEvent.type(screen.getByLabelText(/^Username/),"lin");
  await userEvent.type(screen.getByLabelText(/^Password/),"valid-password");
  await userEvent.click(screen.getByRole("button",{name:"Join crew"}));
  expect(await screen.findByText(desktop ? "Crew chats" : "First setup")).toBeVisible();expect(body?.invite_code).toBe("VALID-INVITE");
});

it.each([false,true])("does not render a registration form for invitation-only or invalid-link state (invalid=%s)",async invalid => {
  setAuthConfigCacheForTest({...config,public_application_enabled:false});
  const fetch=vi.spyOn(globalThis,"fetch").mockResolvedValue(json({valid:false,team_name:"Design Crew"}));
  mount(invalid ? "/register?invite=EXPIRED" : "/register");
  expect(await screen.findByRole("heading",{name:invalid ? "This invitation is no longer valid" : "Design Crew is invitation only"})).toBeVisible();
  expect(screen.queryByLabelText(/^Username/)).toBeNull();
  expect(screen.getByRole("button",{name:"Paste an invitation link"})).toBeVisible();
  expect(fetch.mock.calls.some(([,init])=>init?.method==="POST")).toBe(false);
});

it("requires explicit confirmation of a cross-service invitation and preserves the input when cancelled",async () => {
  const fetch=vi.spyOn(globalThis,"fetch").mockResolvedValue(json({},404));
  mount("/join");await userEvent.click(screen.getByRole("button",{name:"Paste an invitation link"}));
  await userEvent.type(screen.getByLabelText("Invitation link"),"https://design.example.com/register?invite=TEAM-INVITE");
  await userEvent.click(screen.getByRole("button",{name:"Join crew"}));
  expect(screen.getByText("design.example.com",{selector:"strong"})).toBeVisible();
  expect(screen.getByText(/login from this site will not be transferred/)).toBeVisible();
  expect(fetch).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button",{name:"Cancel"}));
  expect(screen.queryByRole("button",{name:"Continue to crew"})).toBeNull();
  expect(screen.getByLabelText("Invitation link")).toHaveFocus();
  expect(screen.getByLabelText("Invitation link")).toHaveValue("https://design.example.com/register?invite=TEAM-INVITE");
});

it.each([false, true])("polls every five seconds and opens the welcome after approval (desktop=%s)",async desktop => {
  if (desktop) setDesktopBootContextForTest({imOrigin:"https://design.example.com",contextEpoch:1,platform:"darwin-arm64"});
  vi.useFakeTimers();let approved=false;
  const fetch=vi.spyOn(globalThis,"fetch").mockImplementation(async () => json(approved ? {...applicant,membership_status:"active",team_role:"member"} : applicant));
  useAuthStore.getState().setSession({access_token:"pending",user:applicant});mount("/membership");
  await act(async()=>{await vi.advanceTimersByTimeAsync(0);});expect(fetch).toHaveBeenCalledTimes(1);
  approved=true;await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
  expect(screen.getByRole("heading",{name:"You’ve joined the crew"})).toBeVisible();
  await act(async()=>{await vi.advanceTimersByTimeAsync(700);});expect(screen.getByText(desktop ? "Crew chats" : "First setup")).toBeVisible();
});

it("refreshes on focus, shows rejection, and redeems a same-team invitation without registering again",async () => {
  let rejected=false;
  const fetch=vi.spyOn(globalThis,"fetch").mockImplementation(async(input,init) => {
    if(String(input).endsWith("/redeem-invite")) return json({...applicant,membership_status:"active",team_role:"member"});
    return json(rejected ? {...applicant,membership_status:"rejected"} : applicant);
  });
  useAuthStore.getState().setSession({access_token:"pending",user:applicant});mount("/membership");
  await waitFor(()=>expect(fetch).toHaveBeenCalledTimes(1));rejected=true;fireEvent(window,new Event("focus"));
  expect(await screen.findByRole("heading",{name:"Application declined"})).toBeVisible();
  await userEvent.click(screen.getByRole("button",{name:"Paste an invitation link"}));
  await userEvent.type(screen.getByLabelText("Invitation link"),"RESTORE-CODE");
  await userEvent.click(screen.getByRole("button",{name:"Join crew"}));
  expect(await screen.findByRole("heading",{name:"You’ve joined the crew"})).toBeVisible();
  expect(fetch.mock.calls.some(([url])=>String(url).endsWith("/auth/register"))).toBe(false);
  expect(fetch.mock.calls.find(([url])=>String(url).endsWith("/redeem-invite"))?.[1]?.body).toBe('{"code":"RESTORE-CODE"}');
});
