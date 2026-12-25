import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import "../../../i18n";
import * as chatApi from "../chat-api";
import type { Conversation, Message } from "../chat-types";
import type { Contact } from "../contacts-api";
import { ConversationSidebar } from "./conversation-sidebar";
import { MessagePane } from "./message-pane";
import { PersonalAgentEntry } from "./personal-agent-entry";

function makeConversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: "conv-1",
    title: "Engineering Group",
    type: "group",
    direct_kind: null,
    participants: [
      { type: "user", id: "u-self", user_id: "u-self", display_name: "Me" },
      { type: "agent", id: "agent-1", user_id: "u-agent-1", display_name: "Coder" },
    ],
    participant_ids: ["u-self", "u-agent-1"],
    owner_id: "u-self",
    creator_id: "u-self",
    created_at: "2026-12-16T00:00:00Z",
    last_message_preview: null,
    last_message_at: "2026-12-16T01:00:00Z",
    unread_count: 2,
    main_unread_count: 1,
    unread_thread_count: 1,
    is_pinned: false,
    is_muted: false,
    can_write: true,
    ...overrides,
  };
}

function makeMessage(id: string, senderId: string, content: string, overrides: Partial<Message> = {}): Message {
  return {
    id,
    conversation_id: "conv-1",
    sender_user_id: senderId,
    sender_type: senderId === "u-self" ? "user" : "agent",
    delivery_status: "completed",
    permission_requests: [],
    sender: { type: senderId === "u-self" ? "user" : "agent", id: senderId, display_name: senderId },
    content,
    attachments: [],
    created_at: "2026-12-16T01:00:00Z",
    ...overrides,
  };
}

describe("ConversationSidebar & PersonalAgentEntry drafts, context menu, and Cmd+K navigation", () => {
  it("renders [Draft] badges and right-click actions while respecting permissions and Escape dismiss", () => {
    const conv = makeConversation({ id: "conv-a", title: "Alpha", unread_count: 3 });
    const nonMember = makeConversation({ id: "conv-pub", title: "Public Group", is_member: false, unread_count: 1 });
    const privateRo = makeConversation({
      id: "conv-ro",
      title: "Private Agent",
      can_write: false,
      write_blocked_reason: "agent_private",
      unread_count: 0,
    });
    const paConv = makeConversation({ id: "conv-pa", title: "Personal Assistant", type: "direct", unread_count: 2 });

    const onTogglePin = vi.fn();
    const onToggleMute = vi.fn();
    const onMarkRead = vi.fn();
    const drafts = new Map<string, string>([
      ["conv-a", "unfinished note"],
      ["conv-pa", "pa draft"],
    ]);

    render(
      <ConversationSidebar
        conversations={[conv, nonMember, privateRo]}
        personalAgentEntry={
          <PersonalAgentEntry
            name="Personal Assistant"
            agentId="pa-1"
            conversation={paConv}
            active={false}
            draftPreview={drafts.get("conv-pa")}
            onToggleMute={onToggleMute}
            onMarkRead={onMarkRead}
            onSelect={vi.fn()}
          />
        }
        activeConversationId="conv-other"
        onSelect={vi.fn()}
        onNewGroup={vi.fn()}
        draftPreviews={drafts}
        onTogglePin={onTogglePin}
        onToggleMute={onToggleMute}
        onMarkRead={onMarkRead}
      />,
    );

    expect(screen.getAllByText(/\[Draft\]|\[草稿\]/)).toHaveLength(2);

    // Right-click ordinary conversation: Pin, Mute, Mark as read (no Distill).
    fireEvent.contextMenu(screen.getByRole("button", { name: /Alpha/ }));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Distill|蒸馏/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: /Mark as read|标为已读/ }));
    expect(onMarkRead).toHaveBeenCalledWith(conv);

    // Non-member public group row must NOT open context menu.
    fireEvent.contextMenu(screen.getByRole("button", { name: /Public Group/ }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // Historical agent_private keeps Pin/Mute.
    fireEvent.contextMenu(screen.getByRole("button", { name: /Private Agent/ }));
    expect(screen.getByRole("menuitem", { name: /Pin|置顶/ })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // PA entry right-click shows Mute & Mark as read, never Pin.
    fireEvent.contextMenu(screen.getByRole("button", { name: /Personal Assistant/ }));
    expect(screen.queryByRole("menuitem", { name: /Pin|置顶/ })).not.toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Mute|静音/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: /Mute|静音/ }));
    expect(onToggleMute).toHaveBeenCalledWith(paConv);
  });

  it("navigates Cmd+K visible conversations, bounded contacts slice, and messages with Arrow/Enter", async () => {
    const conv = makeConversation({ id: "conv-1", title: "Alpha Team" });
    const contacts: Contact[] = Array.from({ length: 7 }, (_, i) => ({
      user_id: `u-c-${i + 1}`,
      display_name: `Alpha Person ${i + 1}`,
      username: `alpha${i + 1}`,
      kind: "human",
      status: "online",
    }));
    const onSelect = vi.fn();
    const onStartDirectChat = vi.fn();
    const onSelectMessage = vi.fn();
    const searchMessages = vi.fn().mockResolvedValue({
      messages: [
        {
          message_id: "m-hit-1",
          conversation_id: "conv-1",
          conversation_name: "Alpha Team",
          sender_name: "Coder",
          snippet: "Alpha hit snippet",
          created_at: "2026-12-16T01:00:00Z",
        },
      ],
      next_cursor: null,
    });

    render(
      <ConversationSidebar
        conversations={[conv]}
        contacts={contacts}
        activeConversationId={null}
        onSelect={onSelect}
        onNewGroup={vi.fn()}
        onStartDirectChat={onStartDirectChat}
        searchMessages={searchMessages}
        onSelectMessage={onSelectMessage}
      />,
    );

    const searchInput = screen.getByRole("searchbox");
    fireEvent.focus(searchInput);
    fireEvent.change(searchInput, { target: { value: "Alpha" } });

    await waitFor(() => expect(screen.getByText(/hit snippet/)).toBeInTheDocument());

    // IME keyCode 229 Enter must be ignored.
    fireEvent.keyDown(searchInput, { key: "Enter", keyCode: 229 });
    expect(onSelect).not.toHaveBeenCalled();

    // Move 6 steps down: 0 (conv-1) -> 1..5 (5 visible contacts) -> 6 (message result).
    for (let i = 0; i < 6; i += 1) {
      fireEvent.keyDown(searchInput, { key: "ArrowDown" });
    }
    fireEvent.keyDown(searchInput, { key: "Enter" });
    expect(onSelectMessage).toHaveBeenCalledWith("conv-1", "m-hit-1");

    // Move up 1 step -> 5th visible contact; rapid double-Enter while pending must invoke once.
    let resolveChat: (() => void) | undefined;
    onStartDirectChat.mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveChat = resolve; }),
    );
    fireEvent.keyDown(searchInput, { key: "ArrowUp" });
    fireEvent.keyDown(searchInput, { key: "Enter" });
    fireEvent.keyDown(searchInput, { key: "Enter" });
    expect(onStartDirectChat).toHaveBeenCalledTimes(1);
    expect(onStartDirectChat).toHaveBeenCalledWith(contacts[4]);
    resolveChat?.();
  });
});

describe("MessagePane scroll-to-bottom pill & markConversationAllRead", () => {
  it.each([false, true])("counts live replies after locating a task notice and follows again at bottom (history=%s)", (history) => {
    const notice = makeMessage("notice", "u-self", "Task assigned", {
      sender_type: "system",
      sender: { type: "system", id: "u-self", display_name: "Me" },
      system_notice: { kind: "task_graph" },
    });
    const onExitContext = history ? vi.fn() : undefined;
    const props = { conversation: makeConversation(), focusMessageId: notice.id, onExitContext,
      mentionCandidates: [], selfUserId: "u-self", onSend: vi.fn() };
    const { container, rerender } = render(<MessagePane {...props} messages={[notice]} />);
    expect(container.querySelector("#chat-message-notice")).toBeInTheDocument();
    const scroller = container.querySelector(".chat-pane-messages") as HTMLDivElement;
    Object.defineProperties(scroller, {
      scrollHeight: { value: 1200, configurable: true },
      clientHeight: { value: 400 },
      scrollTop: { value: 100, writable: true },
    });
    fireEvent.scroll(scroller);
    const messages = [notice, { ...notice, id: "another" }, makeMessage("reply", "u-agent-1", "Reply")];
    rerender(<MessagePane {...props} messages={messages} />);
    expect(scroller.scrollTop).toBe(100);
    const pill = screen.getByTestId("chat-scroll-to-bottom-pill");
    expect(pill).toHaveTextContent(history ? /Back to bottom|回到底部/ : /1 new|1 条新消息/);
    fireEvent.click(pill);
    if (history) {
      expect(onExitContext).toHaveBeenCalledOnce();
      return;
    }
    scroller.scrollTop = 800;
    fireEvent.scroll(scroller);
    Object.defineProperty(scroller, "scrollHeight", { value: 1400 });
    rerender(<MessagePane {...props} messages={[...messages, makeMessage("next", "u-agent-1", "Next")]} />);
    expect(scroller.scrollTop).toBe(1400);
    expect(screen.queryByTestId("chat-scroll-to-bottom-pill")).not.toBeInTheDocument();
  });

  it("shows scroll-to-bottom pill when scrolled up, ignores non-incoming/system rows, and guards smooth scroll", () => {
    const conv = makeConversation();
    const initialMessages = [
      makeMessage("m-1", "u-agent-1", "First"),
      makeMessage("m-2", "u-agent-1", "Second"),
    ];
    const { container, rerender } = render(
      <MessagePane
        conversation={conv}
        messages={initialMessages}
        mentionCandidates={[]}
        selfUserId="u-self"
        onSend={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    const scroller = container.querySelector(".chat-pane-messages") as HTMLDivElement;
    Object.defineProperty(scroller, "scrollHeight", { value: 1200, configurable: true });
    Object.defineProperty(scroller, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(scroller, "scrollTop", { value: 200, writable: true, configurable: true });
    const scrollToSpy = vi.fn((opts?: ScrollToOptions | number) => {
      if (typeof opts === "object" && opts?.top !== undefined) {
        scroller.scrollTop = opts.top;
      }
    });
    Object.defineProperty(scroller, "scrollTo", { value: scrollToSpy, configurable: true });

    fireEvent.scroll(scroller);
    expect(screen.getByTestId("chat-scroll-to-bottom-pill")).toBeInTheDocument();
    expect(container.querySelector(".chat-pane-messages-stage--has-scroll-bottom")).toBeInTheDocument();

    // Older prepend, self message, system_notice, and plain system sender must NOT increment counter.
    rerender(
      <MessagePane
        conversation={conv}
        messages={[
          makeMessage("m-0", "u-agent-1", "Older"),
          ...initialMessages,
          makeMessage("m-3", "u-self", "My own"),
          makeMessage("m-sys", "u-agent-1", "Notice", {
            system_notice: { kind: "review_updated", scope: "skills", agent_name: "Coder" } as unknown as Message["system_notice"],
          }),
          makeMessage("m-sys-plain", "system", "Alice joined the group", {
            sender_type: "system",
            sender: { type: "system", id: "system", display_name: "System" },
          }),
        ]}
        mentionCandidates={[]}
        selfUserId="u-self"
        onSend={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    expect(screen.getByTestId("chat-scroll-to-bottom-pill")).toHaveTextContent(/Back to bottom|回到底部/);

    // Appending a real incoming message increments counter to 1.
    rerender(
      <MessagePane
        conversation={conv}
        messages={[
          makeMessage("m-0", "u-agent-1", "Older"),
          ...initialMessages,
          makeMessage("m-3", "u-self", "My own"),
          makeMessage("m-4", "u-agent-1", "Incoming reply"),
        ]}
        mentionCandidates={[]}
        selfUserId="u-self"
        onSend={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    expect(screen.getByTestId("chat-scroll-to-bottom-pill")).toHaveTextContent(/1 new|1 条新消息/);

    // Smooth scroll-to-bottom must keep pill hidden across intermediate downward frames.
    scrollToSpy.mockImplementationOnce(() => {
      scroller.scrollTop = 450;
    });
    fireEvent.click(screen.getByTestId("chat-scroll-to-bottom-pill"));
    expect(scrollToSpy).toHaveBeenCalled();
    fireEvent.scroll(scroller);
    expect(screen.queryByTestId("chat-scroll-to-bottom-pill")).not.toBeInTheDocument();

    // A bare scrollTop dip without a user gesture must NOT interrupt smooth scroll tracking.
    scroller.scrollTop = 300;
    fireEvent.scroll(scroller);
    expect(screen.queryByTestId("chat-scroll-to-bottom-pill")).not.toBeInTheDocument();

    // A real upward wheel gesture cancels smooth scroll tracking and shows pill again.
    fireEvent.wheel(scroller, { deltaY: -120 });
    expect(screen.getByTestId("chat-scroll-to-bottom-pill")).toBeInTheDocument();
  });

  it("markConversationAllRead fetches authoritative main tail and unread thread tails before POST /read", async () => {
    const wireMessage = (id: string, content: string) => ({
      id,
      conversation_id: "conv-1",
      sender_user_id: "u-agent-1",
      sender_type: "agent",
      delivery_status: "completed",
      permission_requests: [],
      sender: { type: "agent", id: "agent-1", display_name: "Coder" },
      content,
      attachments: [],
      created_at: "2026-12-16T01:00:00Z",
    });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/messages?")) {
        return new Response(
          JSON.stringify({
            items: [
              { type: "message", message: wireMessage("m-latest", "hi") },
              { type: "agent_config_changed", id: "div-1", conversation_id: "conv-1", agent_id: "agent-1", before_message_id: "m-latest", applied_at: "2026-12-16T01:00:00Z" },
            ],
            next_before_message_id: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/unread-threads")) {
        return new Response(
          JSON.stringify({
            unread_threads: [
              { root_message_id: "root-1", unread_count: 2, root_created_at: "2026-12-16T00:00:00Z", latest_reply_at: "2026-12-16T01:00:00Z" },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/threads/root-1")) {
        return new Response(
          JSON.stringify({
            root: wireMessage("root-1", "root"),
            following: true,
            items: [{ type: "message", message: wireMessage("reply-9", "reply") }],
            next_before_message_id: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/read")) {
        return new Response(JSON.stringify(makeConversation({ unread_count: 0, main_unread_count: 0, unread_thread_count: 0 })), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("{}", { status: 404 });
    });

    await chatApi.markConversationAllRead(makeConversation());
    const readBodies = fetchMock.mock.calls
      .filter(([url]) => String(url).endsWith("/read"))
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(readBodies).toEqual([
      { last_read_message_id: "m-latest", receipt_message_ids: [] },
      { last_read_message_id: "reply-9", receipt_message_ids: [] },
    ]);
    fetchMock.mockRestore();
  });
});
