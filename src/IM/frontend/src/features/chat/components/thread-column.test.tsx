import updateWaitCases from "../../../../../shared/message-update-wait.json";
import { createTestQueryClient, withQueryClient } from "../../../test/query-providers";
import { onlineManager, QueryClient } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Avatar } from "./avatar";
import { composerStoreFor, threadDraftKey, writeComposerSnapshot } from "./composer-draft-store";
import { readComposerSnapshot, setComposerText } from "./composer-test-helpers";
import { ThreadColumn } from "./thread-column";
import type { Conversation, Message } from "../chat-types";
import { createMessage } from "../chat-api";
import { authFetchJson } from "../../auth/auth-fetch";
import { type AuthUser, useAuthStore } from "../../auth/auth-store";
import { confirmMessageDelivery } from "../../../realtime/user-stream/delivery-receipts";
import { confirmMessageRead } from "../../../realtime/user-stream/read-receipts";

vi.mock("../chat-api", () => ({createMessage: vi.fn(), lookupMessageAttempt: vi.fn().mockResolvedValue(null)}));
vi.mock("../../auth/auth-fetch", () => ({authFetchJson: vi.fn()}));
vi.mock("../../../realtime/user-stream/delivery-receipts", () => ({confirmMessageDelivery: vi.fn()}));
vi.mock("../../../realtime/user-stream/read-receipts", () => ({confirmMessageRead: vi.fn()}));

const message = (id: string): Message => ({
  id, conversation_id: "group", sender: {type: "user", id: "peer"}, sender_type: "user",
  sender_user_id: "peer", content: id, created_at: "2026-11-24T09:30:00Z", attachments: [], permission_requests: [], delivery_status: "completed"
});
const root = message("proposal");
const renderAvatar = (item: Message) => <Avatar id={item.sender_user_id} size={30} />;
const group: Conversation = {id: "group", type: "group", title: "Planning", participants: [],
  unread_count: 0, last_message_at: null, last_message_preview: null, participant_ids: [], direct_kind: null,
  owner_id: "me", creator_id: "me", is_pinned: false, is_muted: false, created_at: ""};

it("keeps one thread reply as the node update notice changes and clears", async () => {
  const client = createTestQueryClient();
  const reply = {...message("waiting reply"), thread_root_message_id: root.id};
  vi.mocked(createMessage).mockClear();
  const view = () => render(withQueryClient(client,
    <ThreadColumn conversation={group} selfUserId="me" isMobile={false} rootId={root.id}
      onSent={() => {}} onClose={() => {}} mentionCandidates={[]} renderAvatar={renderAvatar}
      renderBody={item => item.content} renderQuote={item => item.content} />,
  ));
  for (const [index, step] of updateWaitCases.entries()) {
    vi.mocked(authFetchJson).mockResolvedValue({
      root, following: false, items: [{type: "message", message: {...reply, ...step.snapshot}}],
    });
    if (!index) view();
    else await act(async () => { await client.invalidateQueries({queryKey:["chat","thread",group.id,root.id]}); });
    await waitFor(() => {
      expect(screen.getAllByText(reply.content)).toHaveLength(1);
      for (const {en} of updateWaitCases) {
        if (en) expect(screen.queryAllByText(en)).toHaveLength(en === step.en ? 1 : 0);
      }
    });
  }
  expect(createMessage).not.toHaveBeenCalled();
});

it("locates the searched reply, quotes it in the same thread and retries failed optimistic bubbles with the same key", async () => {
  const first = message("first reply"), second = message("second reply");
  const page = {root, following: false, items: [{type:"message",message:first}, {type:"message",message:second}]};
  vi.mocked(authFetchJson).mockResolvedValue(page);
  vi.mocked(createMessage).mockClear()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({...message("answer"), thread_root_message_id: root.id});
  const client = createTestQueryClient();
  const onRead = vi.fn();
  render(withQueryClient(
    client,
    <ThreadColumn conversation={group} selfUserId="me" isMobile={false}
    rootId={root.id} targetId={first.id} onRead={onRead} onSent={() => {}} onClose={() => {}} mentionCandidates={[]}
    renderAvatar={renderAvatar} renderBody={item => item.content} renderQuote={item => item.content}/>,
  ));
  await screen.findByText(first.content);
  const target = document.getElementById(`thread-message-${first.id}`)!;
  expect(target.querySelector("time")).toHaveAttribute("datetime", first.created_at);
  expect(target.querySelector(".chat-avatar")).toBeVisible();
  expect(target).toHaveFocus();
  expect(screen.getByTestId("thread-header-title")).toHaveTextContent(root.content);
  expect(document.getElementById(`thread-message-${root.id}`)).toHaveTextContent(root.content);
  fireEvent.click(target.querySelector("button")!);
  const input = screen.getByRole("textbox");
  setComposerText(input, "answer");
  fireEvent.submit(input.closest("form")!);
  // 0ms optimistic send immediately clears the composer while keeping the bubble retryable via the clickable red `!`.
  expect(readComposerSnapshot(input).draft).toBe("");
  const retryBtn = await screen.findByRole("button", { name: /Retry|重试/i });
  fireEvent.click(retryBtn);
  await waitFor(() => expect(createMessage).toHaveBeenCalledTimes(2));
  expect(createMessage).toHaveBeenLastCalledWith(expect.objectContaining({
    content: "answer",
    conversationId: group.id,
    replyToMessageId: first.id,
    threadRootMessageId: root.id,
    idempotencyKey: vi.mocked(createMessage).mock.calls[0][0].idempotencyKey,
  }));
  await waitFor(() => expect(onRead).toHaveBeenCalledWith("answer"));
});

it.each([
  { isComposing: true, keyCode: 13 },
  { isComposing: false, keyCode: 229 },
])("keeps confirmed IME text until a separate Enter sends the thread reply (%j)", async ime => {
  vi.mocked(authFetchJson).mockResolvedValue({root, following: false, items: []});
  vi.mocked(createMessage).mockClear().mockResolvedValue(message("hello"));
  render(withQueryClient(createTestQueryClient(),
    <ThreadColumn conversation={group} composerStore={new Map()} rootId={root.id} isMobile={false}
      onSent={() => {}} onClose={() => {}} mentionCandidates={[]} renderAvatar={renderAvatar}
      renderBody={item => item.content} renderQuote={item => item.content} />,
  ));
  const input = await screen.findByRole("textbox");
  setComposerText(input, "hello");
  await act(async () => {
    expect(fireEvent.keyDown(input, {key: "Enter", ...ime})).toBe(true);
    expect(createMessage).not.toHaveBeenCalled();
    fireEvent.keyDown(input, {key: "Enter", keyCode: 13, repeat: true});
  });
  expect(createMessage).not.toHaveBeenCalled();
  expect(readComposerSnapshot(input).draft).toBe("hello");

  fireEvent.keyUp(input, {key: "Enter"});
  fireEvent.keyDown(input, {key: "Enter"});
  await waitFor(() => expect(readComposerSnapshot(input).draft).toBe(""));
  expect(createMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    content: "hello", threadRootMessageId: root.id,
  }));
});

it("keeps a newer topic draft when an earlier reply is confirmed", async () => {
  vi.mocked(authFetchJson).mockResolvedValue({root, following: false, items: []});
  let confirm!: (created: Message) => void;
  vi.mocked(createMessage).mockReturnValueOnce(new Promise(resolve => { confirm = resolve; }));
  render(withQueryClient(
    new QueryClient(),
    <ThreadColumn conversation={group} selfUserId="me"
    isMobile={false} rootId={root.id} onSent={() => {}} onClose={() => {}} mentionCandidates={[]}
    renderAvatar={renderAvatar} renderBody={item => item.content} renderQuote={item => item.content}/>,
  ));
  const input = await screen.findByRole("textbox");
  setComposerText(input, "original");
  fireEvent.submit(input.closest("form")!);
  const store = composerStoreFor("me"), key = threadDraftKey(group.id, root.id);
  const newer = {...store.get(key)!, draft: "next reply", revision: "newer"};
  act(() => writeComposerSnapshot(store, key, newer, group.id));
  await act(async () => { confirm(message("confirmed")); });
  expect(input).toHaveAttribute("contenteditable", "true");
  expect(input).not.toHaveAttribute("aria-disabled", "true");
  expect(readComposerSnapshot(input).draft).toBe("next reply");
});

it("holds the reading position above the bottom and follows new replies at the bottom", async () => {
  const first = {type:"message",message: message("first")};
  const page = {root, following: true, items: [first]};
  vi.mocked(authFetchJson).mockResolvedValue(page);
  const client = createTestQueryClient();
  const onRead = vi.fn();
  render(withQueryClient(
    client,
    <ThreadColumn conversation={group} selfUserId="me" isMobile={false}
    rootId={root.id} onRead={onRead} onSent={() => {}} onClose={() => {}} mentionCandidates={[]}
    renderAvatar={renderAvatar} renderBody={item => item.content} renderQuote={item => item.content}/>,
  ));
  const scroller = (await screen.findByText("first")).closest(".chat-pane-messages")!;
  Object.defineProperties(scroller, {clientHeight: {value: 200}, scrollHeight: {value: 800}});
  scroller.scrollTop = 100;
  fireEvent.scroll(scroller);
  const key = ["chat", "thread", group.id, root.id, "me"];
  act(() => { client.setQueryData(key, {...page, items: [first, {type:"message",message: message("second")}]}); });
  await screen.findByText("second");
  expect(scroller.scrollTop).toBe(100);
  expect(onRead).not.toHaveBeenCalledWith("second");
  scroller.scrollTop = 600;
  fireEvent.scroll(scroller);
  act(() => {client.setQueryData(key, {...page, items: [first, {type:"message",message: message("second")}, {type:"message",message: message("third")}]});});
  await screen.findByText("third");
  expect(scroller.scrollTop).toBe(800);
  expect(onRead).toHaveBeenCalledWith("third");
});

it("restores the draft and quote only in their original topic", async () => {
  const client = new QueryClient();
  vi.mocked(authFetchJson).mockResolvedValue({root, following: false, items: []});
  const open = (id: string) => render(withQueryClient(
    client,
    <ThreadColumn
    conversation={group} selfUserId="draft-owner" isMobile={false} rootId={id}
    onSent={() => {}} onClose={() => {}} mentionCandidates={[]}
    renderAvatar={renderAvatar} renderBody={item => item.content} renderQuote={item => item.content} />,
  ));
  const original = open(root.id);
  const input = await screen.findByRole("textbox");
  expect(input).toHaveFocus();
  fireEvent.click(await screen.findByRole("button", {name: /Reply|回复/}));
  setComposerText(input, "Half a thought");
  original.unmount();

  const other = open("second-topic");
  expect(readComposerSnapshot(await screen.findByRole("textbox")).draft).toBe("");
  other.unmount();
  open(root.id);
  expect(readComposerSnapshot(await screen.findByRole("textbox")).draft).toBe("Half a thought");
  expect(screen.getByRole("button", {name: /Cancel|取消/})).toBeInTheDocument();
});

it("renders thread_unfollowed system notices with system styling and excludes them from reply count", async () => {
  const reply = message("visible reply");
  const notice: Message = {
    ...message("unfollow-notice"),
    sender: { type: "system", id: "system", display_name: "System" },
    sender_type: "system",
    sender_user_id: "system",
    content: "@E 已取消关注此话题（任务已完成），后续不再自动接收回复；需要时可 @ 提及再次唤醒。",
    system_notice: { kind: "thread_unfollowed", agent_id: "e", reason: "任务已完成" },
  };
  vi.mocked(authFetchJson).mockResolvedValue({ root, following: true, items: [{ type:"message", message: reply }, { type:"message", message: notice }] });
  const client = createTestQueryClient();
  render(withQueryClient(
    client,
    <ThreadColumn conversation={group} selfUserId="me" isMobile={false}
    rootId={root.id} onSent={() => {}} onClose={() => {}} mentionCandidates={[]}
    renderAvatar={renderAvatar} renderBody={item => item.content} renderQuote={item => item.content} />,
  ));
  const noticeEl = await screen.findByText(notice.content);
  expect(noticeEl).toHaveClass("chat-bubble-system");
  expect(screen.getByRole("separator")).toHaveTextContent(/1\s*(reply|条回复)/);
});

it("uses renderSystemNotice for thread system notices so task links and mentions render richly", async () => {
  const taskNotice: Message = {
    ...message("task-notice"),
    sender: { type: "system", id: "system", display_name: "System" },
    sender_type: "system",
    sender_user_id: "system",
    content: 'Test User: [完成评审](/tasks/tg_1?node=n6), 已完成。<mention type="user" target_id="u1"/>',
    system_notice: { kind: "task_graph", actor: { type: "user", id: "u1" } },
  };
  vi.mocked(authFetchJson).mockResolvedValue({
    root,
    following: true,
    items: [{ type: "message", message: taskNotice }],
  });
  const client = createTestQueryClient();
  render(withQueryClient(
    client,
    <ThreadColumn
      conversation={group}
      selfUserId="me"
      isMobile={false}
      rootId={root.id}
      onSent={() => {}}
      onClose={() => {}}
      mentionCandidates={[]}
      renderAvatar={renderAvatar}
      renderBody={item => item.content}
      renderSystemNotice={item => <a href="/tasks/tg_1?node=n6">{`rendered:${item.id}`}</a>}
      renderQuote={item => item.content}
    />,
  ));
  const link = await screen.findByRole("link", { name: "rendered:task-notice" });
  expect(link.closest(".chat-bubble-system")).toBeTruthy();
  expect(screen.queryByText(/<mention/)).toBeNull();
});

it("retains the earliest loaded reply when a new reply advances the live page", async () => {
  let last = 31;
  const requests: string[] = [];
  vi.mocked(authFetchJson).mockImplementation(async path => {
    const query = new URL(String(path), "http://im.test").searchParams;
    const before = Number(query.get("before")?.split(":")[1] ?? last+1);
    const lower = Number(query.get("from_cursor")?.split(":")[1] ?? 1);
    const first = Math.max(lower, before-Number(query.get("limit")));
    requests.push(String(path));
    return {root,following:true,next_before:first>lower ? root.id+":"+first : null,
      items:Array.from({length:before-first},(_,i)=>({type:"message",message:message("Row "+(i+first))}))};
  });
  const client=createTestQueryClient();
  render(withQueryClient(client,<ThreadColumn conversation={group} selfUserId="me" isMobile={false}
    rootId={root.id} onSent={()=>{}} onClose={()=>{}} mentionCandidates={[]}
    renderAvatar={renderAvatar} renderBody={item=>item.content} renderQuote={item=>item.content}/>));
  await screen.findByText("Row 31");
  fireEvent.click(screen.getByRole("button",{name:/earlier replies|更早回复/i}));
  await screen.findByText("Row 2");
  const start=requests.length;
  last=32;
  await act(async()=>{await client.invalidateQueries({queryKey:["chat","thread",group.id,root.id,"me"],exact:true});});
  expect(await screen.findByText("Row 32")).toBeVisible();
  expect(screen.getByText("Row 2")).toBeInTheDocument();
  expect(requests.slice(start)).toHaveLength(1);
});

it("pins the first historical cursor only after an in-flight live refresh settles", async () => {
  const page = (from:number,to:number) => ({root,following:true,next_before:from>1 ? "proposal:"+from : null,
    items:Array.from({length:to-from+1},(_,i)=>({type:"message",message:message("Reply "+(from+i))}))});
  let finish!: (p: ReturnType<typeof page>) => void;
  vi.mocked(authFetchJson).mockResolvedValueOnce(page(17,31))
    .mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;})).mockResolvedValueOnce(page(3,17));
  const client=createTestQueryClient();
  render(withQueryClient(client,<ThreadColumn conversation={group} selfUserId="me" isMobile={false}
    rootId={root.id} onSent={()=>{}} onClose={()=>{}} mentionCandidates={[]}
    renderAvatar={renderAvatar} renderBody={item=>item.content} renderQuote={item=>item.content}/>));
  await screen.findByText("Reply 31");
  act(()=>{void client.invalidateQueries({queryKey:["chat","thread",group.id,root.id,"me"],exact:true});});
  const earlier=screen.getByRole("button",{name:/earlier replies|更早回复/i});
  await waitFor(()=>expect(earlier).toBeDisabled());
  await act(async()=>finish(page(18,32)));
  await waitFor(()=>expect(earlier).toBeEnabled());
  fireEvent.click(earlier);
  expect(await screen.findByText("Reply 17")).toBeVisible();
  expect(screen.getByText("Reply 18")).toBeVisible();
  expect(String(vi.mocked(authFetchJson).mock.lastCall?.[0])).toContain("proposal%3A18");
});


it("preserves visible replies while offline and resumes the requested older page on reconnect", async () => {
  const recent = message("recent reply"), early = message("earlier reply");
  vi.mocked(authFetchJson).mockResolvedValueOnce({root, following:true, items:[{type:"message",message:recent}], next_before:"proposal:10"})
    .mockResolvedValue({root, following:true, items:[{type:"message",message:early}], next_before:null});
  const client = createTestQueryClient();
  const view = render(withQueryClient(client, <ThreadColumn conversation={group} selfUserId="me" isMobile={false}
    rootId={root.id} onSent={() => {}} onClose={() => {}} mentionCandidates={[]}
    renderAvatar={renderAvatar} renderBody={item => item.content} renderQuote={item => item.content}/>));
  try {
    const earlier = await screen.findByRole("button", {name: /earlier replies|更早回复/i});
    act(() => onlineManager.setOnline(false));
    fireEvent.click(earlier);
    await waitFor(() => expect(earlier).toHaveTextContent(/connect to load more history|联网后可读取更多历史/i));
    expect(earlier).toBeDisabled();
    expect(screen.getByText(recent.content)).toBeVisible();
    act(() => onlineManager.setOnline(true));
    expect(await screen.findByText(early.content)).toBeVisible();
  } finally {
    view.unmount();
    onlineManager.setOnline(true);
    client.clear();
  }
});

it.each(["missing", "denied"])("reports a %s thread target without showing unavailable content", async (reason) => {
  if (reason === "denied") {
    vi.mocked(authFetchJson).mockRejectedValue(Object.assign(new Error("forbidden"), {status: 403}));
  } else {
    vi.mocked(authFetchJson).mockResolvedValue({root, following: false, items: []});
  }
  const client = createTestQueryClient();
  render(withQueryClient(client,
    <ThreadColumn conversation={group} selfUserId="me" isMobile={false} rootId={root.id} targetId="gone"
      onSent={() => {}} onClose={() => {}} mentionCandidates={[]} renderAvatar={renderAvatar}
      renderBody={item => item.content} renderQuote={item => item.content} />
  ));
  expect(await screen.findByText(/original message is unavailable|原消息已不可定位/i)).toBeVisible();
  expect(document.querySelector(".im-work-message-target")).toBeNull();
  if (reason === "denied") expect(screen.queryByText(root.content)).toBeNull();
  client.clear();
});

it("confirms delivery on readPage, reports only intersecting visible thread messages when focused, and retries failed onRead", async () => {
  class StubObserver {
    static latest: StubObserver | null = null;
    constructor(private cb: IntersectionObserverCallback) {
      StubObserver.latest = this;
    }
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() { return []; }
    emit(entries: Array<{ target: Element; isIntersecting: boolean }>) {
      this.cb(
        entries.map(({ target, isIntersecting }) => ({
          target,
          isIntersecting,
          intersectionRect: new DOMRect(0, 0, isIntersecting ? 100 : 0, isIntersecting ? 30 : 0),
        })) as unknown as IntersectionObserverEntry[],
        this as unknown as IntersectionObserver,
      );
    }
  }

  let focused = false;
  const focusSpy = vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  vi.stubGlobal("IntersectionObserver", StubObserver);
  useAuthStore.setState({ user: { id: "me" } as AuthUser });
  vi.mocked(confirmMessageDelivery).mockClear();
  vi.mocked(confirmMessageRead).mockClear();

  const rootReq: Message = { ...root, receipts_requested: true };
  const reply1: Message = { ...message("reply-1"), receipts_requested: true };
  const reply2: Message = { ...message("reply-2"), receipts_requested: true };
  vi.mocked(authFetchJson).mockResolvedValue({
    root: rootReq,
    following: true,
    items: [
      { type: "message", message: reply1 },
      { type: "message", message: reply2 },
    ],
  });
  const onRead = vi.fn<(id: string) => Promise<boolean>>()
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);

  const client = createTestQueryClient();
  try {
    render(withQueryClient(client,
      <ThreadColumn conversation={group} selfUserId="me" isMobile={false} rootId={rootReq.id}
        onRead={onRead} onSent={() => {}} onClose={() => {}} mentionCandidates={[]}
        renderAvatar={renderAvatar} renderBody={item => item.content} renderQuote={item => item.content} />,
    ));
    await screen.findByText("reply-2");

    // Delivery confirmation ran on readPage for root + replies.
    expect(confirmMessageDelivery).toHaveBeenCalledWith([rootReq, reply1, reply2]);

    // While unfocused, neither visible read receipts nor onRead watermark fire.
    const reply2El = document.getElementById("thread-message-reply-2")!;
    act(() => {
      StubObserver.latest!.emit([{ target: reply2El, isIntersecting: true }]);
    });
    expect(confirmMessageRead).not.toHaveBeenCalled();
    expect(onRead).not.toHaveBeenCalled();

    // Refocus triggers visible read receipt ONLY for reply-2 and attempts onRead (which fails once).
    focused = true;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => {
      expect(confirmMessageRead).toHaveBeenCalledWith([reply2]);
      expect(onRead).toHaveBeenCalledTimes(1);
      expect(onRead).toHaveBeenCalledWith("reply-2");
    });

    // Because first onRead resolved false, readRef was not latched and refocus retries it.
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(onRead).toHaveBeenCalledTimes(2));
  } finally {
    focusSpy.mockRestore();
    vi.unstubAllGlobals();
    useAuthStore.getState().clear();
    client.clear();
  }
});
