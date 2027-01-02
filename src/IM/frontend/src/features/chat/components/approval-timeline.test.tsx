import { approvalRuns } from "./approval-runs";
import { findBottomEdgeVisibleMessageId } from "./use-unread-anchor";
import { restoredScrollTop } from "./message-scroll-geometry";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import "../../../i18n";
import { completedMessage } from "../../../test/chat-records";
import type { Message, PermissionRequest } from "../chat-types";
import { pane, plannerConversation } from "./message-pane-test-fixture";

const chat = plannerConversation();
const sender = chat.participants[0]!;
const worker = {workerId:"w1",runtime:"antigravity",label:"Registry"};

function approval(id: string, override: Partial<PermissionRequest> = {}): Message {
  const path = "/work/docs/"+id+".md";
  return completedMessage({id, conversation_id:chat.id, sender, content:"[Approval · Allowed] Edit file", permission_requests:[{
    request_id:"req-"+id, agent_id:sender.id, status:"resolved", decision:"allow_once",
    worker, tool_name:"edit_file", action_kind:"edit", tool_input:{kind:"edit",input:{Path:path}},
    ...override,
  }]});
}

const three = ["one","two","three"].map(id=>approval(id));
const summary = () => screen.getByTestId("approval-group-toggle");

it("collapses only adjacent allowed requests, retaining each message and its actions on expansion", () => {
  const {rerender}=render(pane(chat,{messages:three}));
  expect(summary()).toHaveTextContent("3");
  expect(screen.queryByTestId("permission-card")).toBeNull();
  fireEvent.click(summary());
  expect(screen.getAllByTestId("permission-card")).toHaveLength(3);
  const second = screen.getByTestId("message-bubble-two");
  expect(second.closest("[data-message-id]")).toHaveAttribute("data-message-id","two");
  expect(within(second).getByRole("button", {name: /message actions/i})).toHaveAttribute("aria-haspopup","menu");
  fireEvent.click(second.querySelector("[data-approval-toggle]")!);
  expect(second).toHaveTextContent("/work/docs/two.md");
  rerender(pane(chat,{messages:[approval("earlier"),...three,approval("later")]}));
  expect(summary()).toHaveTextContent("5");
  expect(screen.getByTestId("message-bubble-two")).toHaveTextContent("/work/docs/two.md");
  fireEvent.click(summary());
  expect(screen.queryByTestId("permission-card")).toBeNull();
});

it("does not cross pending, non-allowed, main engine, unknown, other worker, content or time boundaries", () => {
  const list = [
    approval("pending",{status:"pending",decision:undefined}), approval("denied",{decision:"deny",decision_reason:"Wait"}),
    approval("timeout",{decision:"timed_out"}),approval("cancel",{decision:"cancelled"}),
    approval("invalid",{status:"invalidated"}),approval("other",{worker:{...worker,workerId:"other"}}),
    approval("empty",{worker:{...worker,workerId:""}}),approval("main",{worker:{...worker,isMainAgent:true}}),
    completedMessage({id:"talk",conversation_id:chat.id,sender,content:"Keep reading"}),
    {...approval("mixed"),content:"More than an approval"},
    {...approval("with-tool"),tool_calls:[{id:"x",name:"test",status:"completed" as const}] } as Message,
    {...approval("later"),created_at:"2026-01-01T00:07:00Z"}
  ];
  const {rerender}=render(pane(chat,{messages:[]}));
  for(const boundary of list){
    rerender(pane(chat,{messages:[three[0]!, boundary, three[2]!]}));
    expect(screen.queryByTestId("approval-group-toggle"),boundary.id).toBeNull();
  }
});

it("reveals the right record on direct navigation, and allows closing it after locating", () => {
  const messages = Array.from({length:30},(_,i)=>approval("m"+i));
  const {rerender}=render(pane(chat,{messages}));
  expect(summary()).toHaveTextContent("30");
  rerender(pane(chat,{messages,focusMessageId:"m17"}));
  expect(screen.getByTestId("message-bubble-m17")).toHaveTextContent("/work/docs/m17.md");
  expect(document.querySelectorAll("[data-approval-toggle][aria-expanded=true]")).toHaveLength(1);
  fireEvent.click(screen.getByTestId("approval-group-close"));
  expect(summary()).toHaveAttribute("aria-expanded","false");
  expect(summary()).toHaveFocus();
  rerender(pane(chat,{messages,focusMessageId:"m17",threadVisitKey:"new-visit"}));
  expect(screen.getByTestId("message-bubble-m17")).toHaveTextContent("/work/docs/m17.md");
});

it("opens the member before the in-place quote scrolls to its original message", () => {
  const reply=completedMessage({id:"reply",conversation_id:chat.id,sender,content:"Reply",reply_to:{
    message_id:"two", sender, content:"Check this", attachments:[]
  }});
  const scroll=vi.fn();
  const orig=HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView=scroll;
  try {
    render(<MemoryRouter>{pane(chat,{messages:[...three,reply]})}</MemoryRouter>);
    fireEvent.click(screen.getByRole("link",{name:/original|原消息/i}));
    expect(screen.getByTestId("message-bubble-two")).toHaveTextContent("/work/docs/two.md");
    expect(scroll).toHaveBeenCalled();
  } finally {HTMLElement.prototype.scrollIntoView=orig;}
});

it("splits at the first unread request and uses the collapsed group edge for member watermarks", () => {
  const {container}=render(pane(chat,{messages:three,firstUnreadMessageId:"two",hasMoreHistory:false}));
  expect(summary()).toHaveTextContent("2");
  const scroller=container.querySelector<HTMLElement>(".chat-pane-messages")!;
  const group=summary().closest<HTMLElement>("[data-approval-members]")!;
  expect(group.previousElementSibling?.id).toBe("chat-unread-divider");
  vi.spyOn(scroller,"getBoundingClientRect").mockReturnValue(new DOMRect(0,0,500,100));
  vi.spyOn(group,"getBoundingClientRect").mockReturnValue(new DOMRect(0,60,300,40));
  expect(findBottomEdgeVisibleMessageId(scroller,three,"chat-message-")).toBe("three");
  expect(scroller.querySelector('[data-message-id="three"]')).toBeNull();
  expect(restoredScrollTop(scroller,{messageId:"three",scrollTop:400,scrollHeight:600,offsetWithinAnchor:3,epoch:0})).toBe(group.offsetTop+3);
});

it("keeps an unresolved reply separate until the authoritative status changes and does not count replays twice", () => {
  const waiting=approval("three",{status:"submitted",decision:"allow_once"});
  const view=render(pane(chat,{messages:[...three.slice(0,2),waiting]}));
  expect(summary()).toHaveTextContent("2");
  expect(screen.getByTestId("message-bubble-three")).toBeInTheDocument();
  fireEvent.click(summary());
  for (let n=0;n<2;n++) {
    view.rerender(pane(chat,{messages:[...three]}));
    expect(summary()).toHaveTextContent("3");
    expect(screen.getAllByTestId("permission-card")).toHaveLength(3);
  }
});

it("reconciles an idempotent POST by original request ID without overwriting a prior device's note", async () => {
  const pending=approval("late",{status:"pending",decision:undefined,options:[{id:"deny"}]});
  const settled=approval("late",{decision:"deny",decision_reason:"Existing note"});
  const load=vi.fn().mockResolvedValue(settled);
  const onApprovalConfirmed=vi.fn();
  const post=vi.spyOn(globalThis,"fetch").mockResolvedValue(Response.json({
    status:"resolved", request_id:"req-late", decision:"deny", decided_by:"owner"
  }));
  try {
    render(pane(chat,{messages:[pending],historyProcess:{accountId:"u1",revision:0,load},onApprovalConfirmed}));
    fireEvent.click(screen.getByTestId("permission-reason-toggle"));
    fireEvent.change(screen.getByTestId("permission-reason-input"),{target:{value:"Late local note"}});
    fireEvent.click(screen.getByRole("button",{name:"Deny"}));
    await waitFor(()=>expect(onApprovalConfirmed).toHaveBeenCalledOnce());
    expect(onApprovalConfirmed).toHaveBeenCalledWith("late",settled.permission_requests![0]);
    expect(screen.queryByText("Late local note")).toBeNull();
  } finally {post.mockRestore()}
});

it("keeps the live reading bookmark between consecutive approvals while browsing history", async () => {
  const options = {firstUnreadMessageId:null, hasMoreHistory:false};
  const {container, rerender} = render(pane(chat, {...options, messages:three.slice(0,2)}));
  const scroller = container.querySelector<HTMLElement>(".chat-pane-messages")!;
  Object.defineProperties(scroller, {clientHeight:{value:300}, scrollHeight:{value:900}});
  fireEvent.wheel(scroller, {deltaY:-100});
  rerender(pane(chat, {...options, messages:three}));
  const divider = await screen.findByTestId("chat-unread-divider");
  expect(summary()).toHaveTextContent("2");
  expect(divider.nextElementSibling).toContainElement(screen.getByTestId("message-bubble-three"));
  rerender(pane(chat, {...options, messages:[...three, approval("four")]}));
  expect(screen.getAllByTestId("chat-unread-divider")).toHaveLength(1);
  expect(divider.nextElementSibling).toHaveAttribute("data-message-id", "three");
  expect(screen.getAllByTestId("approval-group-toggle")).toHaveLength(2);
});

const pending = (id: string, fields: Partial<Pick<PermissionRequest, "tool_name" | "action_kind" | "tool_input" | "worker">> = {}) => approval(id,{
  status:"pending",decision:undefined,options:[{id:"allow_once"},{id:"deny"}],...fields,
});

it.each([
  ["edit_file", {Path:"/work/docs/repeated.md"}],
  ["run_command", {command:"git status"}],
  ["archive_lookup", {resource:"reports/1"}],
] as const)("confirms %s in place, with no target in the receipt and no next clickable request", async (tool_name, input) => {
  const fields={tool_name,action_kind:undefined,tool_input:input};
  const second=pending("two",fields);
  const settled=approval("two",fields);
  const third=pending("three",fields);
  const post=vi.spyOn(globalThis,"fetch").mockResolvedValue(Response.json({
    status:"submitted", request_id:"req-two", decision:"allow_once",
  }));
  try {
    const {rerender}=render(pane(chat,{messages:[three[0]!,second]}));
    expect(screen.getByTestId("permission-ordinal")).toHaveTextContent("2");
    fireEvent.click(within(screen.getByTestId("message-bubble-two")).getByTestId("permission-details-toggle"));
    const button=screen.getByRole("button",{name:"Allow once"});
    fireEvent.click(button);
    fireEvent.click(button);
    expect(post).toHaveBeenCalledTimes(1);
    await screen.findByTestId("permission-submitted-note");
    expect(screen.queryByTestId("approval-receipt")).toBeNull();
    const preview={...third,content:"[权限审批 · 等待确认] 申请写入文件",permission_requests:[]};
    rerender(pane(chat,{messages:[three[0]!,settled,preview]}));
    expect(screen.getByTestId("approval-receipt").textContent).toBe("Allowed");
    expect(screen.getByTestId("permission-details-body")).toBeVisible();
    expect(screen.queryByText(preview.content)).toBeNull();
    rerender(pane(chat,{messages:[three[0]!,settled,third]}));
    expect(screen.queryByRole("button",{name:"Allow once"})).toBeNull();
    expect(screen.getByTestId("message-bubble-two")).toHaveTextContent("Allowed");
    expect(screen.queryByTestId("approval-group-toggle")).toBeNull();
    await screen.findByRole("button",{name:"Allow once"},{timeout:2000});
    expect(screen.getByTestId("permission-ordinal")).toHaveTextContent("3");
    expect(summary()).toHaveTextContent("2");
    expect(screen.queryByTestId("approval-receipt")).toBeNull();
  } finally {post.mockRestore()}
});

it("keeps unrelated and pre-existing requests visible and never plays a receipt for a remote approval", async () => {
  const other=pending("other",{worker:{...worker,workerId:"w2"}});
  const {rerender}=render(pane(chat,{messages:[three[0]!,pending("two"),other]}));
  expect(screen.getAllByRole("button",{name:"Allow once"})).toHaveLength(2);
  expect(screen.getAllByTestId("permission-ordinal")).toHaveLength(1);
  rerender(pane(chat,{messages:[three[0]!,three[1]!,other]}));
  expect(screen.queryByTestId("approval-receipt")).toBeNull();
  expect(screen.queryByTestId("permission-ordinal")).toBeNull();
  expect(summary()).toHaveTextContent("2");
  expect(screen.getByRole("button",{name:"Allow once"})).toBeEnabled();
});

it("uses a resolved HTTP decision once even before the stream, then keeps the original denial", async () => {
  const post=vi.spyOn(globalThis,"fetch").mockResolvedValue(Response.json({
    status:"resolved",request_id:"req-one",decision:"deny",decided_by:"owner",
  }));
  try {
    const {rerender}=render(pane(chat,{messages:[pending("one")]}));
    fireEvent.click(screen.getByRole("button",{name:"Allow once"}));
    expect(await screen.findByTestId("approval-receipt")).toHaveTextContent("Denied · Not run");
    rerender(pane(chat,{messages:[approval("one",{decision:"deny",decision_reason:"Other device"})]}));
    await waitFor(()=>expect(screen.queryByTestId("approval-receipt")).toBeNull(),{timeout:2000});
    expect(screen.getByTestId("permission-decision-reason")).toHaveTextContent("Other device");
  } finally {post.mockRestore()}
});

it("does not delay a pending request that was visible before clicking its neighbour", async () => {
  const post=vi.spyOn(globalThis,"fetch").mockResolvedValue(Response.json({
    status:"submitted",request_id:"req-one",decision:"allow_once",
  }));
  try {
    const {rerender}=render(pane(chat,{messages:[pending("one"),pending("two")]}));
    fireEvent.click(screen.getAllByRole("button",{name:"Allow once"})[0]!);
    await screen.findByTestId("permission-submitted-note");
    rerender(pane(chat,{messages:[three[0]!,pending("two")]}));
    expect(screen.getByTestId("approval-receipt").textContent).toBe("Allowed");
    expect(within(screen.getByTestId("message-bubble-two")).getByRole("button",{name:"Allow once"})).toBeEnabled();
  } finally {post.mockRestore()}
});

it("keeps a failed submission retryable, without replaying a later remote answer", async () => {
  const post=vi.spyOn(globalThis,"fetch").mockResolvedValue(new Response("permission_decision_failed",{status:409}));
  try {
    const {rerender}=render(pane(chat,{messages:[pending("one")]}));
    fireEvent.click(screen.getByRole("button",{name:"Allow once"}));
    await screen.findByRole("alert");
    expect(screen.getByRole("button",{name:"Allow once"})).toBeEnabled();
    rerender(pane(chat,{messages:three}));
    expect(screen.queryByTestId("approval-receipt")).toBeNull();
    expect(summary()).toHaveTextContent("3");
  } finally {post.mockRestore()}
});

it("does not promote a submitted allowance over a resolved cancellation from HTTP", async () => {
  let resolvePost!: (value: Response) => void;
  const post=vi.spyOn(globalThis,"fetch").mockReturnValue(new Promise<Response>(r=>{resolvePost=r}));
  try {
    const {rerender}=render(pane(chat,{messages:[pending("one")]}));
    fireEvent.click(screen.getByRole("button",{name:"Allow once"}));
    rerender(pane(chat,{messages:[approval("one",{status:"submitted",decision:"allow_once"})]}));
    expect(screen.getByTestId("permission-submitted-note")).toBeInTheDocument();
    resolvePost(Response.json({status:"resolved",request_id:"req-one",decision:"cancelled",decided_by:"owner"}));
    await waitFor(()=>expect(screen.queryByTestId("permission-submitted-note")).toBeNull());
    expect(screen.queryByText("Allowed")).toBeNull();
    expect(screen.getByTestId("permission-status-badge")).toHaveTextContent("Cancelled · Not run");
  } finally {post.mockRestore()}
});

it("keeps an entire new burst behind the local receipt and reveals it in order", async () => {
  const post=vi.spyOn(globalThis,"fetch").mockResolvedValue(Response.json({
    status:"submitted",request_id:"req-one",decision:"allow_once",
  }));
  try {
    const {rerender}=render(pane(chat,{messages:[pending("one")]}));
    fireEvent.click(screen.getByRole("button",{name:"Allow once"}));
    await screen.findByTestId("permission-submitted-note");
    rerender(pane(chat,{messages:[three[0]!,pending("two"),pending("three")]}));
    expect(screen.getByTestId("approval-receipt")).toHaveTextContent("Allowed");
    expect(screen.queryByRole("button",{name:"Allow once"})).toBeNull();
    await waitFor(()=>expect(screen.getAllByRole("button",{name:"Allow once"})).toHaveLength(2),{timeout:2000});
    expect(screen.getAllByTestId("permission-ordinal").map(e=>e.textContent)).toEqual(["Item 2","Item 3"]);
  } finally {post.mockRestore()}
});

it("keeps a newly delivered request behind a submitted card until its late result has been readable", async () => {
  const post=vi.spyOn(globalThis,"fetch").mockResolvedValue(Response.json({
    status:"submitted",request_id:"req-one",decision:"allow_once",
  }));
  try {
    const {rerender}=render(pane(chat,{messages:[pending("one")]}));
    fireEvent.click(screen.getByRole("button",{name:"Allow once"}));
    await screen.findByTestId("permission-submitted-note");
    const submitted=approval("one",{status:"submitted",decision:"allow_once"});
    const next=pending("two");
    const preview={...next,content:"[权限审批 · 等待确认] 申请写入文件",permission_requests:[]};
    rerender(pane(chat,{messages:[submitted,preview]}));
    expect(screen.queryByText(preview.content)).toBeNull();
    rerender(pane(chat,{messages:[submitted,next]}));
    expect(screen.queryByRole("button",{name:"Allow once"})).toBeNull();
    expect(screen.queryByTestId("approval-receipt")).toBeNull();
    rerender(pane(chat,{messages:[three[0]!,next]}));
    expect(screen.getByTestId("approval-receipt").textContent).toBe("Allowed");
    expect(screen.queryByRole("button",{name:"Allow once"})).toBeNull();
    await screen.findByRole("button",{name:"Allow once"},{timeout:2000});
  } finally {post.mockRestore()}
});

it("does not hide a subsequent request forever or pull it back when confirmation is very late", async () => {
  const post=vi.spyOn(globalThis,"fetch").mockResolvedValue(Response.json({
    status:"submitted",request_id:"req-one",decision:"allow_once",
  }));
  try {
    const {rerender}=render(pane(chat,{messages:[pending("one")]}));
    fireEvent.click(screen.getByRole("button",{name:"Allow once"}));
    await screen.findByTestId("permission-submitted-note");
    const next=pending("two");
    rerender(pane(chat,{messages:[approval("one",{status:"submitted",decision:"allow_once"}),next]}));
    await screen.findByRole("button",{name:"Allow once"},{timeout:3000});
    expect(screen.queryByTestId("approval-receipt")).toBeNull();
    rerender(pane(chat,{messages:[three[0]!,next]}));
    expect(screen.getByRole("button",{name:"Allow once"})).toBeEnabled();
  } finally {post.mockRestore()}
});

it("starts a fresh sender group after a compact approval or the last hidden member", () => {
  const text = (id: string) => completedMessage({id, conversation_id:chat.id, sender, content:id});
  const {rerender} = render(pane(chat,{messages:[]}));
  for (const approvals of [[pending("one")], [approval("denied",{decision:"deny"})], three]) {
    rerender(pane(chat,{messages:[...approvals,text("reply"),text("more")]}));
    expect(screen.getByTestId("message-avatar-reply")).toBeVisible();
    expect(document.getElementById("chat-message-reply")).not.toHaveClass("chat-bubble--grouped");
    expect(document.getElementById("chat-message-more")).toHaveClass("chat-bubble--grouped");
  }
  fireEvent.click(summary());
  expect(screen.getByTestId("message-avatar-reply")).toBeVisible();
});

const preview = (id: string): Message => ({
  ...pending(id), content:"[权限审批 · 等待确认] 申请修改文件", permission_requests:[],
});

function handoff(messages: Message[], time?: string, unread: string | null = null) {
  return approvalRuns(messages.map(message => ({type:"message", message})),
    time ? new Map([[time,"13:25"]]) : new Map(), new Map(), unread,
    new Map([["one",{requestId:"req-one",atTail:true,confirmed:true}]]));
}

it("defers adjacent previews and later pending cards until the receipt clears, without folding through a preview", () => {
  const first = three[0]!;
  expect([...handoff([first,preview("two"),pending("three")]).deferred]).toEqual(["two","three"]);
  expect([...handoff([first,preview("two"),preview("three"),pending("four")]).deferred]).toEqual(["two","three","four"]);
  expect([...handoff([first,preview("two"),pending("other",{worker:{...worker,workerId:"w2"}})]).deferred]).toEqual(["two"]);
  expect(handoff([first,preview("two"),three[2]!]).runs.get("three")).toEqual([three[2]]);
});

it("stops the preview handoff at a time divider, unread boundary or normal message", () => {
  const rows = [three[0]!,preview("two"),pending("three")];
  expect([...handoff(rows,"two").deferred]).toEqual([]);
  expect([...handoff(rows,undefined,"two").deferred]).toEqual([]);
  expect([...handoff(rows,"three").deferred]).toEqual(["two"]);
  const reply = completedMessage({id:"reply",conversation_id:chat.id,sender,content:"More context"});
  expect([...handoff([three[0]!,preview("two"),reply,pending("three")]).deferred]).toEqual(["two"]);
});
