import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setDesktopBootContextForTest } from "../../desktop/desktop-context";
import { setLanguage } from "../../i18n";
import { testAuthUser } from "../../test/auth-user";
import { JoinPage } from "./join-page";
import { LoginPage } from "./login-page";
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

it("revalidates the joining policy cached before another administrator opened applications and routes straight to /register", async () => {
  vi.mocked(authApi.getAuthConfig).mockRestore();
  setAuthConfigCacheForTest({...config, public_application_enabled:false});
  const fetch = vi.spyOn(globalThis,"fetch").mockResolvedValue(json(config));
  mount("/join");
  expect(await screen.findByRole("heading", {name:"Apply to join Design Crew"})).toBeVisible();
  expect(screen.getByRole("button", {name:"Submit application"})).toBeVisible();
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
  expect(screen.getByLabelText("Invitation link or code")).toBeVisible();
  expect(fetch.mock.calls.some(([,init])=>init?.method==="POST")).toBe(false);
});

it("requires explicit confirmation of a cross-service invitation and preserves the input when cancelled",async () => {
  setAuthConfigCacheForTest({...config,public_application_enabled:false});
  const fetch=vi.spyOn(globalThis,"fetch").mockResolvedValue(json({},404));
  mount("/join");
  await userEvent.type(screen.getByLabelText("Invitation link or code"),"https://design.example.com/register?invite=TEAM-INVITE&team=Design%20Lab");
  await userEvent.click(screen.getByRole("button",{name:"Join crew"}));
  expect(screen.getByText("Design Lab",{selector:"strong"})).toBeVisible();
  expect(screen.getByText("design.example.com")).toBeVisible();
  expect(screen.getByText(/Confirm this is the crew you want to join/)).toBeVisible();
  expect(fetch).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button",{name:"Cancel"}));
  expect(screen.queryByRole("button",{name:"Continue to crew"})).toBeNull();
  expect(screen.getByLabelText("Invitation link or code")).toHaveFocus();
  expect(screen.getByLabelText("Invitation link or code")).toHaveValue("https://design.example.com/register?invite=TEAM-INVITE&team=Design%20Lab");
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
  await userEvent.click(screen.getByRole("button",{name:"Enter an invitation link or code"}));
  await userEvent.type(screen.getByLabelText("Invitation link or code"),"RESTORE-CODE");
  await userEvent.click(screen.getByRole("button",{name:"Join crew"}));
  expect(await screen.findByRole("heading",{name:"You’ve joined the crew"})).toBeVisible();
  expect(fetch.mock.calls.some(([url])=>String(url).endsWith("/auth/register"))).toBe(false);
  expect(fetch.mock.calls.find(([url])=>String(url).endsWith("/redeem-invite"))?.[1]?.body).toBe('{"code":"RESTORE-CODE"}');
});

it("lets visitors enter an optional invite code directly inside the registration form to skip approval", async () => {
  let body: Record<string, unknown> | undefined;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (String(input).includes("/invite-preview?")) {
      return json({ valid: true, team_name: "Design Crew", inviter_display_name: "Alex" });
    }
    if (String(input).endsWith("/auth/register")) {
      body = JSON.parse(String(init?.body));
      return json({ access_token: "joined", user: { ...applicant, membership_status: "active", team_role: "member" } }, 201);
    }
    return json({}, 404);
  });
  mount("/register");
  expect(screen.getByRole("button", { name: "Submit application" })).toBeVisible();
  await userEvent.click(screen.getByTestId("register-optional-invite-toggle"));
  await userEvent.type(screen.getByLabelText("Invite code or link"), "FASTPASS-1");
  expect(await screen.findByTestId("register-optional-invite-valid")).toHaveTextContent("Invited by Alex");
  expect(screen.getByRole("button", { name: "Create account & join" })).toBeVisible();
  await userEvent.type(screen.getByLabelText(/^Username/), "lin");
  await userEvent.type(screen.getByLabelText(/^Password/), "valid-password");
  await userEvent.click(screen.getByRole("button", { name: "Create account & join" }));
  expect(await screen.findByText("First setup")).toBeVisible();
  expect(body?.invite_code).toBe("FASTPASS-1");
});

it("supports instant open-join registration and gracefully lands on membership when the last slot fills concurrently", async () => {
  setAuthConfigCacheForTest({
    ...config,
    admission_mode: "open_instant",
    team_welcome_note: "Internal playground — jump right in",
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    if (String(input).endsWith("/auth/register")) {
      return json({ access_token: "pending-token", user: applicant }, 201);
    }
    if (String(input).endsWith("/auth/me")) return json(applicant);
    return json({}, 404);
  });
  mount("/register");
  expect(screen.getByRole("heading", { name: "Join Design Crew" })).toBeVisible();
  expect(screen.getByText("Internal playground — jump right in")).toBeVisible();
  await userEvent.type(screen.getByLabelText(/^Username/), "lin");
  await userEvent.type(screen.getByLabelText(/^Password/), "valid-password");
  await userEvent.click(screen.getByRole("button", { name: "Create account & join" }));
  expect(await screen.findByRole("heading", { name: "Waiting for approval" })).toBeVisible();
  expect(screen.getByText(/Instant-join spots just filled up/i)).toBeVisible();
});

it("shows team name, welcome note, human-friendly desktop space bar, direct /register link, and local crew shortcut on login", async () => {
  setLanguage("zh");
  setDesktopBootContextForTest({
    imOrigin: "http://10.44.222.33:8011",
    contextEpoch: 1,
    platform: "win32-x64",
    soloAvailable: true,
    workspaceMode: "remote",
  });
  setAuthConfigCacheForTest({
    ...config,
    team_name: "内源交流广场",
    team_welcome_note: "内网公共体验空间，欢迎加入一起玩耍",
    admission_mode: "open_instant",
  });
  render(
    <MemoryRouter initialEntries={["/login"]}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
      </Routes>
    </MemoryRouter>,
  );
  expect(await screen.findByRole("heading", { name: "登录「内源交流广场」" })).toBeVisible();
  expect(screen.getByText("内网公共体验空间，欢迎加入一起玩耍")).toBeVisible();
  const bar = screen.getByTestId("desktop-server-bar");
  expect(bar).toHaveTextContent("当前空间：内源交流广场");
  expect(bar).not.toHaveTextContent("10.44.222.33");
  expect(screen.queryByTestId("desktop-private-http-badge")).toBeNull();
  expect(screen.getByRole("link", { name: "注册" })).toHaveAttribute("href", "/register");
  expect(screen.getByTestId("desktop-solo-footer-entry")).toHaveTextContent("切换到本机团队");
});

it("blocks invalid optional invite on email-verified Step 1 and retries cleanly after transient preview network errors", async () => {
  setAuthConfigCacheForTest({
    ...config,
    email_enabled: true,
    email_verification_required: true,
  });
  let previewCalls = 0;
  let sendCodeCalls = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes("/invite-preview?")) {
      previewCalls += 1;
      if (url.includes("BAD-CODE")) return json({ valid: false, team_name: "Design Crew" });
      if (previewCalls === 2) throw new Error("network blip");
      return json({ valid: true, team_name: "Design Crew", inviter_display_name: "Alex" });
    }
    if (url.endsWith("/email-code/send")) {
      sendCodeCalls += 1;
      return json({ ok: true, cooldown_seconds: 60 });
    }
    return json({}, 404);
  });
  mount("/register");
  await userEvent.type(screen.getByLabelText(/^Email/i), "lin@example.com");
  await userEvent.click(screen.getByTestId("register-optional-invite-toggle"));
  const inviteInput = screen.getByLabelText("Invite code or link");
  await userEvent.type(inviteInput, "BAD-CODE");
  await userEvent.click(screen.getByRole("button", { name: /Continue/i }));
  expect(await screen.findByText(/This invite code is invalid or expired/i)).toBeVisible();
  expect(sendCodeCalls).toBe(0);

  // Replace with valid code; first preview throws a network error, then retry on submit succeeds.
  await userEvent.clear(inviteInput);
  await userEvent.type(inviteInput, "GOOD-CODE");
  expect(await screen.findByText(/Could not join right now/i)).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: /Continue/i }));
  await waitFor(() => expect(sendCodeCalls).toBe(1));
});

it("requires the logged-in recipient to claim a publication without exposing it in the URL or page",async()=>{
  const recipient=testAuthUser("r","recipient","Recipient");
  useAuthStore.getState().setSession({access_token:"session",user:recipient},true);
  const user=userEvent.setup();
  const copy=vi.spyOn(navigator.clipboard,"writeText").mockResolvedValue(undefined);
  const link="https://crew.example/register?invite=fixture";
  const fetch=vi.spyOn(globalThis,"fetch").mockResolvedValue(json({invite_url:link}));
  mount("/join?invitation_ref=publication");
  const claim=await screen.findByRole("button",{name:"Claim and copy"});
  expect(copy).not.toHaveBeenCalled();
  await user.click(claim);
  await waitFor(()=>expect(copy).toHaveBeenCalledWith(link));
  expect(fetch.mock.calls.some(([url,init])=>String(url).endsWith("/team/invite-publications/publication/claim") && init?.method==="POST")).toBe(true);
  expect(document.body.textContent).not.toContain(link);
});
