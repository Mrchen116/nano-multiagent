import { fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { setLanguage } from "../../../i18n";
import { renderRouter } from "../../../test/render-router";
import { authFetch } from "../../auth/auth-fetch";
import { IdentityCardPopover, resolveIdentitySubject } from "./identity-card-popover";

vi.mock("../../auth/auth-fetch", () => ({authFetch: vi.fn()}));
vi.mock("../../../realtime/user-stream", () => ({subscribeUserStream: () => () => {}}));
afterEach(() => vi.unstubAllGlobals());

it("shows active assignments on open and links each to its available records", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  setLanguage("zh");
  const worker = {scope: "worker", runtime: "claude", status: "running"};
  vi.mocked(authFetch).mockResolvedValue(new Response(JSON.stringify({
    revision: 1,main_session_id:"main",next_cursor:null,latest_tool:null, main_execution: "idle", node_connection_state: "online", record_sync_state: "current",
    running_count: 2, waiting_permission_count: 1, sessions: [
      {...worker, session_id: "worker/one", title: "检查登录超时原因", has_work_records: true, latest_tool: {name: "Read", label: "README"}},
      {...worker, session_id: "old", title: "核对部署清单"},
    ],
  })));
  const actor = { type: "agent" as const, id: "root", display_name: "Global" };
  const anchor = { actor, element: document.createElement("button") };
  const subject = resolveIdentitySubject({
    actor,
    globalAgentIds: ["root"],
    signatureOverride: "整理你的日程",
  });
  renderRouter({
    initialEntries: ["/"],
    routes: [{ path: "/", element: <IdentityCardPopover anchor={anchor} subject={subject} onClose={() => {}} /> }],
  });
  const toggle = await screen.findByRole("button", {name: /2 个执行中/});
  expect(screen.getByText("整理你的日程")).toBeVisible();
  expect(screen.queryByText(/个待授权/)).toBeNull();
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("link", {name: "检查登录超时原因"})).toHaveAttribute("href", "/settings/agents/root?view=work&work_session=worker%2Fone");
  expect(screen.getByText(/最近调用.*Read README/)).toBeVisible();
  expect(screen.getByRole("link", {name: "核对部署清单"})).toHaveAttribute("href", "/settings/agents/root?view=work&work_view=delegation");
  fireEvent.click(toggle);
  expect(screen.queryByRole("link", {name: "检查登录超时原因"})).toBeNull();
  fireEvent.click(toggle);
  expect(screen.getByRole("link", {name: "检查登录超时原因"})).toBeVisible();
});

it.each(["current", "catching_up"])("shows only the Native root while child records are %s", async record_sync_state => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  setLanguage("zh");
  vi.mocked(authFetch).mockResolvedValue(new Response(JSON.stringify({
    revision: 1, main_session_id: "main", execution_mode: "native", next_cursor: "more", main_execution: "running",
    node_connection_state: "online", record_sync_state,
    latest_tool: {name:"read", label:"周报", status:"running", turn_id:"t", item_id:"i", session_id:"main"},
    running_count: 1, waiting_permission_count: 0, sessions: [{session_id:"child", title:"查资料", status:"running"}],
  })));
  const actor = { type: "agent" as const, id: "native", display_name: "Native" };
  const anchor = { actor, element: document.createElement("button") };
  const subject = resolveIdentitySubject({
    actor,
    globalAgentIds: ["native"],
    manageableWorkAgentIds: ["native"],
  });
  renderRouter({
    initialEntries: ["/"],
    routes: [{ path: "/", element: <IdentityCardPopover anchor={anchor} subject={subject} onClose={() => {}} /> }],
  });
  expect(await screen.findByText(/周报/)).toBeVisible();
  expect(screen.getByText("主 Agent")).toBeVisible();
  expect(screen.getByRole("link", { name: "工作记录" })).toHaveAttribute("href", "/settings/agents/native?view=work");
  expect(screen.queryAllByText(/子 Agent|个执行中|查资料|加载更多/)).toHaveLength(0);
});

it("hides the Subagents row for idle Native global agents while keeping Message and Work records", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  setLanguage("zh");
  vi.mocked(authFetch).mockResolvedValue(new Response(JSON.stringify({
    revision: 2, main_session_id: "main", execution_mode: "native", next_cursor: null, main_execution: "idle",
    node_connection_state: "online", record_sync_state: "current",
    latest_tool: null, running_count: 0, waiting_permission_count: 0, sessions: [],
  })));
  const actor = { type: "agent" as const, id: "native-idle", display_name: "Native Idle" };
  const contact = {
    id: "u_native_idle",
    kind: "agent" as const,
    display_name: "Native Idle",
    user_id: "u_native_idle",
    agent_id: "native-idle",
    work_mode: "global" as const,
    owner_user_id: "u_lin",
    owner_display_name: "Lin Xia",
    health: { state: "healthy" as const },
  };
  const anchor = { actor, element: document.createElement("button") };
  const subject = resolveIdentitySubject({
    actor,
    contacts: [contact],
    selfUserId: "u_me",
    globalAgentIds: ["native-idle"],
    canStartDirectChat: true,
  });
  renderRouter({
    initialEntries: ["/"],
    routes: [{ path: "/", element: <IdentityCardPopover anchor={anchor} subject={subject} onMessage={vi.fn()} onClose={() => {}} /> }],
  });
  expect(await screen.findByText("空闲")).toBeVisible();
  expect(screen.getByText("主 Agent")).toBeVisible();
  expect(screen.getByRole("button", { name: "发消息" })).toBeVisible();
  expect(screen.getByRole("link", { name: "工作记录" })).toHaveAttribute("href", "/settings/agents/native-idle?view=work");
  expect(screen.queryAllByText(/子 Agent|0 个执行中/)).toHaveLength(0);
});

it.each(["current","catching_up"])("distinguishes a retry from a completed tool when sync is %s", async record_sync_state => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  setLanguage("zh");
  vi.mocked(authFetch).mockImplementation(async()=>new Response(JSON.stringify({
    revision: 1, main_session_id: "main", next_cursor: null, main_execution: "running",
    node_connection_state: "online", record_sync_state,
    latest_tool: {name:"pwsh", label:"出货表", status:"completed", turn_id:"t", item_id:"i", session_id:"main"},
    running_count: 0, waiting_permission_count: 0, sessions: [],
    progress: record_sync_state === "current" ? {session_id:"main",turn_id:"t",phase:"retrying",since_ms:0,server_ms:180000,quiet:false,
      retry:{segment_id:"1",started_ms:0,retry_count:1,last_retry_ms:120000,reason:"timeout"}} : undefined,
  })));
  const actor = { type: "agent" as const, id: "root", display_name: "Global" };
  const anchor = { actor, element: document.createElement("button") };
  const subject = resolveIdentitySubject({actor,globalAgentIds:["root"]});
  renderRouter({initialEntries:["/"],routes:[{path:"/",element:<IdentityCardPopover anchor={anchor} subject={subject} onClose={()=>{}}/>}]});
  expect(await screen.findByText("pwsh")).toBeVisible();
  if (record_sync_state === "current") {
    expect(screen.getByText("正在重试")).toBeVisible();
    expect(screen.getByText("模型响应超时，已等待 3 分钟")).toBeVisible();
    expect(screen.getByRole("link",{name:/工作记录/})).toHaveAttribute("href","/settings/agents/root?view=work&wait_session=main&wait_turn=t");
    fireEvent(window,new Event("offline"));
    expect(screen.queryByText("正在重试")).toBeNull();
    expect(screen.getByText("pwsh")).toBeVisible();
    fireEvent(window,new Event("online"));
    expect(await screen.findByText("正在重试")).toBeVisible();
  } else expect(screen.queryByText(/重试/)).toBeNull();
});

it("shows retrying progress while degraded without leaking quiet text or rendering latest_tool under degraded", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  setLanguage("zh");
  vi.mocked(authFetch).mockResolvedValue(new Response(JSON.stringify({
    revision: 1, main_session_id: "main", next_cursor: null, main_execution: "running",
    node_connection_state: "online", record_sync_state: "current",
    health: { state: "degraded", failure_category: "network_error" },
    latest_tool: { name: "bash", label: "复核启动文件", status: "completed", turn_id: "t2", item_id: "i1", session_id: "main" },
    running_count: 0, waiting_permission_count: 0, sessions: [],
    progress: {
      session_id: "main", turn_id: "t2", phase: "retrying", since_ms: 0, server_ms: 120000, quiet: false,
      retry: { segment_id: "1", started_ms: 0, retry_count: 1, last_retry_ms: 60000, reason: "timeout" },
    },
  })));
  const actor = { type: "agent" as const, id: "chan", display_name: "禅" };
  const anchor = { actor, element: document.createElement("button") };
  const subject = resolveIdentitySubject({ actor, globalAgentIds: ["chan"] });
  renderRouter({ initialEntries: ["/"], routes: [{ path: "/", element: <IdentityCardPopover anchor={anchor} subject={subject} onClose={() => {}} /> }] });
  expect(await screen.findByText("正在重试")).toBeVisible();
  expect(screen.getByText("模型响应超时，已等待 2 分钟")).toBeVisible();
  expect(screen.queryByText(/复核启动文件/)).toBeNull();
});

it("suppresses quiet progress and latest_tool while degraded without retry", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  setLanguage("zh");
  vi.mocked(authFetch).mockResolvedValue(new Response(JSON.stringify({
    revision: 2, main_session_id: "main", next_cursor: null, main_execution: "running",
    node_connection_state: "online", record_sync_state: "current",
    health: { state: "degraded", failure_category: "network_error" },
    latest_tool: { name: "bash", label: "复核启动文件", status: "completed", turn_id: "t2", item_id: "i1", session_id: "main" },
    running_count: 0, waiting_permission_count: 0, sessions: [],
    progress: { session_id: "main", turn_id: "t2", phase: "waiting", since_ms: 0, server_ms: 180000, quiet: true },
  })));
  const actor = { type: "agent" as const, id: "chan-quiet", display_name: "禅" };
  const anchor = { actor, element: document.createElement("button") };
  const subject = resolveIdentitySubject({ actor, globalAgentIds: ["chan-quiet"] });
  renderRouter({ initialEntries: ["/"], routes: [{ path: "/", element: <IdentityCardPopover anchor={anchor} subject={subject} onClose={() => {}} /> }] });
  expect(await screen.findByText("运行异常")).toBeVisible();
  expect(screen.queryByText(/未收到新进展/)).toBeNull();
  expect(screen.queryByText(/复核启动文件/)).toBeNull();
});
