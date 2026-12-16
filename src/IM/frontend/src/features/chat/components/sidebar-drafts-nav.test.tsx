import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../../../i18n";
import { AppProviders } from "../../../app/providers";
import { useAuthStore } from "../../auth/auth-store";
import * as chatApi from "../chat-api";
import type { Conversation, Message } from "../chat-types";
import type { Contact } from "../contacts-api";
import {
  composerStoreFor,
  editComposerDraft,
  forgetComposerConversation,
  forgetComposerUser,
  resetComposerStores,
  threadDraftKey,
  useComposerDraftPreviews,
} from "./composer-draft-store";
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

describe("Web localStorage draft persistence & useComposerDraftPreviews", () => {
  beforeEach(() => {
    resetComposerStores();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    resetComposerStores();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("persists logged-in Web drafts across reload, excludes anon, and clears on logout or revocation", () => {
    // Anon user must never persist to localStorage.
    const anonStore = composerStoreFor(null);
    editComposerDraft(anonStore, "conv-1", { draft: "anon draft" });
    expect(window.localStorage.length).toBe(0);

    // Logged-in user persists text, mentions, replyTo, and pending attachments (not uploads).
    const store = composerStoreFor("u-1");
    editComposerDraft(store, "conv-1", {
      draft: "@Coder check this",
      draftMentions: [{ label: "@Coder", type: "user", target_id: "u-agent-1", start: 0, end: 6 }],
      pending: [{ url: "/u/doc.pdf", content_type: "application/pdf", file_name: "doc.pdf" }],
      uploads: [
        {
          id: "tmp-1",
          file: new File(["x"], "tmp.txt", { type: "text/plain" }),
          status: "uploading",
        },
      ],
    });
    const key = `crewden:composer-drafts::${window.location.origin}::u-1`;
    expect(window.localStorage.getItem(key)).toContain("@Coder check this");

    // Simulate a fresh page reload without wiping localStorage.
    const saved = window.localStorage.getItem(key)!;
    resetComposerStores();
    window.localStorage.setItem(key, saved);
    const hydrated = composerStoreFor("u-1");
    expect(hydrated.get("conv-1")?.draft).toBe("@Coder check this");
    expect(hydrated.get("conv-1")?.draftMentions).toHaveLength(1);
    expect(hydrated.get("conv-1")?.pending).toHaveLength(1);
    expect(hydrated.get("conv-1")?.uploads).toEqual([]);

    // Revoking conversation removes only that conversation from localStorage.
    forgetComposerConversation(hydrated, "conv-1");
    expect(window.localStorage.getItem(key)).toBeNull();

    // Signing out via auth store clears persisted drafts immediately.
    const store2 = composerStoreFor("u-2");
    editComposerDraft(store2, "conv-2", { draft: "secret" });
    const key2 = `crewden:composer-drafts::${window.location.origin}::u-2`;
    expect(window.localStorage.getItem(key2)).toContain("secret");
    forgetComposerUser("u-2");
    expect(window.localStorage.getItem(key2)).toBeNull();
  });

  it("does not wipe Web localStorage drafts during initial sessionMode='unknown' hydration", () => {
    const key = `crewden:composer-drafts::${window.location.origin}::u-1`;
    window.localStorage.setItem(
      key,
      JSON.stringify({ "conv-1": { draft: "keep me", draftMentions: [], pending: [], slashDismissed: false } }),
    );
    useAuthStore.setState({ user: null, accessToken: null, sessionMode: "unknown", hydrated: false, hydrationError: false });
    const { unmount } = render(
      <AppProviders>
        <div>shell</div>
      </AppProviders>,
    );
    // Transient hydration state update while still `unknown` must NOT wipe drafts.
    act(() => {
      useAuthStore.setState({ hydrationError: true });
    });
    expect(window.localStorage.getItem(key)).toContain("keep me");

    // Explicit sign-out clears drafts.
    act(() => {
      useAuthStore.getState().clear();
    });
    expect(window.localStorage.getItem(key)).toBeNull();
    unmount();
  });

  it("useComposerDraftPreviews ignores thread keys, trims whitespace, and falls back to attachment labels", () => {
    const store = composerStoreFor("u-preview");
    editComposerDraft(store, "conv-text", { draft: "  hello\nworld  " });
    editComposerDraft(store, "conv-blank", { draft: "   \n  " });
    editComposerDraft(store, "conv-img", {
      draft: "",
      pending: [{ url: "/a.png", content_type: "image/png", file_name: "a.png" }],
    });
    editComposerDraft(store, "conv-file", {
      draft: "",
      pending: [{ url: "/a.pdf", content_type: "application/pdf", file_name: "a.pdf" }],
    });
    editComposerDraft(store, threadDraftKey("conv-text", "root-1"), { draft: "thread reply" });

    let latest = new Map<string, string>();
    function Probe() {
      latest = new Map(useComposerDraftPreviews(store, { image: "[Image]", file: "[File]" }));
      return null;
    }
    render(<Probe />);
    expect(latest.get("conv-text")).toBe("hello world");
    expect(latest.has("conv-blank")).toBe(false);
    expect(latest.get("conv-img")).toBe("[Image]");
    expect(latest.get("conv-file")).toBe("[File]");
    expect([...latest.keys()].some((k) => k.startsWith("thread/"))).toBe(false);
  });
});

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

    // Index 0 = conv-1, indices 1..5 = 5 visible contacts, index 6 = m-hit-1 (6th & 7th contacts are folded).
    // IME keyCode 229 Enter must be ignored.
    fireEvent.keyDown(searchInput, { key: "Enter", keyCode: 229 });
    expect(onSelect).not.toHaveBeenCalled();

    // Move 6 steps down: 0 -> 1..5 (5 contacts) -> 6 (message result).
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
  it("shows scroll-to-bottom pill when scrolled up, counts only appended incoming messages, and resets on click", () => {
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

    // Prepending older history + appending self message + system notice + plain system sender must NOT increment counter.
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

    // Smooth scroll-to-bottom must keep the pill hidden across intermediate downward frames.
    scrollToSpy.mockImplementationOnce(() => {
      // Simulate smooth animation still mid-way down (scrollTop moves 200 -> 450, still >200px from 800 bottom).
      scroller.scrollTop = 450;
    });
    fireEvent.click(screen.getByTestId("chat-scroll-to-bottom-pill"));
    expect(scrollToSpy).toHaveBeenCalled();
    fireEvent.scroll(scroller);
    expect(screen.queryByTestId("chat-scroll-to-bottom-pill")).not.toBeInTheDocument();

    // User reversing scroll upward cancels smooth scroll tracking and shows pill again.
    scroller.scrollTop = 300;
    fireEvent.scroll(scroller);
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
      { last_read_message_id: "m-latest" },
      { last_read_message_id: "reply-9" },
    ]);
    fetchMock.mockRestore();
  });
});
