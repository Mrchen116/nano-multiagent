import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguage } from "../../../i18n";
import { testAuthUser } from "../../../test/auth-user";
import { createTestQueryClient, withMemoryRouter } from "../../../test/query-providers";
import { useAuthStore } from "../../auth/auth-store";
import { JoinRequestsEntry } from "./join-requests-entry";

const team = {name:"Design Crew",active_member_count:1,invite_enabled:false,public_application_enabled:false,pending_request_count:2};
const owner = testAuthUser("owner","owner","Owner",{team_role:"owner",team});
const member = (id:string) => ({id,username:id,display_name:`Applicant ${id}`,membership_status:"pending",team_role:null,is_company_admin:false,node_count:0,agent_count:0});
function mount(path="/chat") {return render(withMemoryRouter(createTestQueryClient(),<JoinRequestsEntry/>,{initialEntries:[path]}));}
beforeEach(()=> {setLanguage("en");useAuthStore.getState().setSession({access_token:"owner-token",user:owner});});
afterEach(()=> {vi.restoreAllMocks();});

it.each(["member",null] as const)("never exposes administrator requests to role %s",role=> {
  const fetch=vi.spyOn(globalThis,"fetch");useAuthStore.getState().replaceUser({...owner,team_role:role});mount();
  expect(screen.queryByRole("button")).toBeNull();expect(fetch).not.toHaveBeenCalled();
});

it("approves and declines in the chat popup, removes each row and hides the empty entry",async()=> {
  let pending=[member("lin"),member("mei")];
  vi.spyOn(globalThis,"fetch").mockImplementation(async(input,init)=> {
    const url=String(input);
    if(url.endsWith("/auth/me")) return Response.json({...owner,team:{...team,pending_request_count:pending.length}});
    if(init?.method==="POST") {
      const id=url.split("/").at(-2)!;pending=pending.filter(m=>m.id!==id);
      return Response.json({...owner,id,membership_status:url.endsWith("/reject")?"rejected":"active",team_role:null});
    }
    return Response.json({members:pending,next_cursor:null});
  });
  mount();await userEvent.click(screen.getByRole("button",{name:"2 applications to join the crew"}));
  const dialog=screen.getByRole("dialog",{name:"Join requests"});
  const lin=await within(dialog).findByText("Applicant lin");
  await userEvent.click(within(lin.closest("li")!).getByRole("button",{name:"Approve"}));
  expect(await within(dialog).findByText("Approved Applicant lin. They have joined the crew.")).toBeVisible();
  await waitFor(()=>expect(screen.queryByText("Applicant lin",{selector:"strong"})).toBeNull());
  const mei=within(dialog).getByText("Applicant mei");await userEvent.click(within(mei.closest("li")!).getByRole("button",{name:"Decline"}));
  await waitFor(()=>expect(screen.queryByRole("button",{name:/applications to join the crew/})).toBeNull());
  await waitFor(()=>expect(screen.queryByRole("dialog")).toBeNull());
});

it("loads subsequent request pages and opens from a native notification without losing member management",async()=> {
  useAuthStore.getState().replaceUser({...owner,team:{...team,pending_request_count:51}});
  const fetch=vi.spyOn(globalThis,"fetch").mockImplementation(async input=> Response.json(String(input).includes("cursor=next")
    ? {members:[member("last")],next_cursor:null}
    : {members:Array.from({length:50},(_,i)=>member(`user${i}`)),next_cursor:"next"}));
  mount("/chat?join_requests=1");
  const dialog=await screen.findByRole("dialog",{name:"Join requests"});
  await within(dialog).findByText("Applicant user49");
  await userEvent.click(within(dialog).getByRole("button",{name:"Load more"}));
  expect(await within(dialog).findByText("Applicant last")).toBeVisible();
  expect(fetch.mock.calls.some(([url])=>String(url).includes("cursor=next")&&String(url).includes("status=pending"))).toBe(true);
  expect(within(dialog).getByRole("link",{name:/Team members/})).toHaveAttribute("href","/settings/company");
});

it("uses the bottom sheet at a narrow viewport with a visible close action",async()=> {
  const original=window.innerWidth;Object.defineProperty(window,"innerWidth",{configurable:true,value:390});
  vi.spyOn(globalThis,"fetch").mockResolvedValue(Response.json({members:[member("lin")],next_cursor:null}));
  try {
    mount();await userEvent.click(screen.getByRole("button",{name:"2 applications to join the crew"}));
    const dialog=screen.getByRole("dialog",{name:"Join requests"});expect(dialog).toHaveClass("is-mobile");
    await userEvent.click(within(dialog).getByRole("button",{name:"Close"}));expect(screen.queryByRole("dialog")).toBeNull();
  } finally {Object.defineProperty(window,"innerWidth",{configurable:true,value:original});}
});
