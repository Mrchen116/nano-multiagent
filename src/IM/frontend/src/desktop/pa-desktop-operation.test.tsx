import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it,vi } from "vitest";
import type { PaOperationCard } from "@nano/product-contracts/im-personal-http";
import { useAuthStore } from "../features/auth/auth-store";
import { testAuthUser } from "../test/auth-user";
import { setLanguage } from "../i18n";
import { setDesktopBootContextForTest } from "./desktop-context";
import { DesktopOperation } from "./pa-desktop-operation";
import { prepareDesktopHandoff } from "./pa-desktop-handoff";

const boot={imOrigin:"https://example.test",contextEpoch:3,platform:"darwin-arm64" as const,workspaceMode:"remote" as const,storageKey:"team"};
const operation:PaOperationCard={operation_ref:"op",action:"desktop.clone_agent",revision:1,status:"needs_owner",actions:["cancel"],
  title:"Clone",summary:"Team",impact:"",details:[],expires_at:null};
const requests:{url:string;body:string}[]=[];
beforeEach(async()=>{
  await setLanguage("zh");
  setDesktopBootContextForTest(boot);
  useAuthStore.setState({accessToken:"session",user:testAuthUser("owner","alice","Alice"),sessionMode:"online"});
  const workspace={im_origin:"",label:"",keep_alive_in_background:false,has_session:true,account_display_name:"user",
    account_username:"alice",node_managed:true,node_online:true,solo_running:true,last_used_at:0};
  vi.stubGlobal("fetch",vi.fn(async (path:RequestInfo|URL,init?:RequestInit)=>{
    const url=String(path).split("?")[0]!;
    requests.push({url,body:String(init?.body??"")});
    if (url==="/desktop/v1/local-node/inspect") return Response.json({ownership:"managed_online",node_id:"n",node_name:"Work",
      owner_id:"owner",connected:true,desktop_managed:true,desktop_proxy_generation:"local-generation"});
    if (url==="/desktop/v1/workspaces") return Response.json({active_storage_key:"team",items:[
      {...workspace,mode:"solo",storage_key:"solo",is_active:false,team_name:"Personal"},
      {...workspace,mode:"remote",storage_key:"team",is_active:true,team_name:"Studio"},
    ]});
    if (url==="/desktop/v1/local-node/solo-assets") return Response.json({solo_initialized:true,solo_default_model:null,
      team_node_status:{ownership:"managed_online",node_id:"n",node_name:"Work",running:true,connected:true},
      model_services:[],agents:[{agent_id:"local-agent",display_name:"Artist",description:"",avatar_variant:null,
        work_mode:"global",default_model:null,workspace_root:"/private/source",workspace_is_default:true,
        default_workspace_strategy:"new_isolated",has_memory_files:false,has_heartbeat:false,role_chars:4,role_within_limit:true,
        required_providers:[],required_worker_runtimes:[]}]});
    if (url==="/im/v1/pa/operations/op/desktop/claim") return Response.json({ticket:"a".repeat(64),revision:2});
    if (url==="/desktop/v1/local-node/clone-solo-agent") return Response.json({ok:true,agent_id:"copied",display_name:"Artist",
      collaboration_scope:"team",workspace_root:"/private/destination",imported_providers:[],imported_models:[],memory_copied:false,heartbeat_synced:false});
    if (url==="/im/v1/pa/operations/op/desktop/finish") return Response.json({...operation,status:"completed",actions:[],revision:3});
    throw Error(url);
  }));
});
afterEach(()=>{
  setDesktopBootContextForTest(undefined);
  useAuthStore.setState({accessToken:null,user:null,sessionMode:"unknown"});
  vi.unstubAllGlobals();
  requests.length=0;
});

it("opens the scoped local dialog and returns only a verified receipt to the same owner card",async()=>{
  const updated=vi.fn();
  render(<QueryClientProvider client={new QueryClient()}><DesktopOperation card={operation} ready updated={updated}/></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button",{name:"在这台电脑继续"}));
  expect(await screen.findByText(/来源团队.*Personal/)).toBeVisible();
  expect(screen.getByText(/目标团队.*Studio/)).toBeVisible();
  expect(requests.some(r=>r.url.endsWith("/claim"))).toBe(false);
  fireEvent.click(screen.getByTestId("solo-bridge-clone-agent-btn"));
  await waitFor(()=>expect(updated).toHaveBeenCalledWith(expect.objectContaining({status:"completed"})));
  const written=requests.filter(r=>r.body);
  expect(written.map(r=>r.url)).toEqual(["/im/v1/pa/operations/op/desktop/claim","/desktop/v1/local-node/clone-solo-agent","/im/v1/pa/operations/op/desktop/finish"]);
  const im=written.filter(r=>r.url.startsWith("/im/")).map(r=>r.body).join("");
  expect(im).not.toMatch(/private|local-agent|local-generation|Studio|Personal/);
  expect(JSON.parse(written[2]!.body).receipt).toEqual({kind:"cloned",agent_id:"copied"});
});

it("invalidates an open handoff if the desktop team or login changed",async()=>{
  const {submit}=await prepareDesktopHandoff(operation,vi.fn());
  setDesktopBootContextForTest({...boot,contextEpoch:4});
  const run=vi.fn();
  await expect(submit(run,()=>({kind:"unconfirmed"}))).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  expect(requests.some(r=>r.url.endsWith("/claim"))).toBe(false);
});
