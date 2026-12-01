import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { i18n } from "../../../i18n";
import type { Conversation, Message, UnreadThreadSummary } from "../chat-types";
import { ConversationMutedIcon, ConversationUnreadBadge } from "./conversation-unread-badge";
import { PersonalAgentEntry } from "./personal-agent-entry";
import { ThreadUnreadJumpPill } from "./thread-unread-jump-pill";
import { MessagePane } from "./message-pane";

function makeConversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: "conv-1",
    title: "产品研发群",
    participants: [
      { type: "user", id: "u1", user_id: "u1", display_name: "Alice" },
      { type: "user", id: "u2", user_id: "u2", display_name: "Bob" },
    ],
    participant_ids: ["u1", "u2"],
    type: "group",
    direct_kind: null,
    owner_id: "o1",
    creator_id: "u1",
    is_pinned: false,
    is_muted: false,
    unread_count: 0,
    main_unread_count: 0,
    unread_thread_count: 0,
    last_message_preview: "hello",
    last_message_at: "2026-12-01T08:00:00Z",
    created_at: "2026-12-01T07:00:00Z",
    ...overrides,
  };
}

function makeMessage(id: string, overrides: Partial<Message> = {}): Message {
  return {
    id,
    conversation_id: "conv-1",
    sender: { type: "user", id: "u2", user_id: "u2", display_name: "Bob" },
    sender_user_id: "u2",
    sender_type: "user",
    content: `Message ${id}`,
    attachments: [],
    delivery_status: "completed",
    created_at: "2026-12-01T08:00:00Z",
    permission_requests: [],
    ...overrides,
  };
}

describe("feat-849 Web thread unread badges and jump pill", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
  });

  afterEach(async () => {
    await i18n.changeLanguage("zh");
  });

  it("renders main-only, thread-only, split, muted, and legacy fallback unread segments in zh and en", async () => {
    const { rerender, container } = render(
      <ConversationUnreadBadge conversation={makeConversation({ unread_count: 3, main_unread_count: 3, unread_thread_count: 0 })} />
    );
    expect(screen.getByText("3")).toBeInTheDocument();
    expect(container.querySelector(".chat-sidebar-row-unread--thread")).toBeNull();

    rerender(
      <ConversationUnreadBadge conversation={makeConversation({ unread_count: 4, main_unread_count: 0, unread_thread_count: 2 })} />
    );
    expect(screen.getByText("话题 2")).toBeInTheDocument();
    expect(container.querySelector(".chat-sidebar-row-unread--thread")).not.toBeNull();

    rerender(
      <ConversationUnreadBadge conversation={makeConversation({ unread_count: 7, main_unread_count: 3, unread_thread_count: 2, is_muted: true })} />
    );
    expect(screen.getByText("3")).toBeInTheDocument();
    expect(screen.getByText("话题 2")).toBeInTheDocument();
    expect(container.querySelector(".chat-sidebar-row-unread--muted")).not.toBeNull();

    await i18n.changeLanguage("en");
    rerender(
      <ConversationUnreadBadge conversation={makeConversation({ unread_count: 5, main_unread_count: 2, unread_thread_count: 1 })} />
    );
    expect(screen.getByText("2")).toBeInTheDocument();
    expect(screen.getByText("1 thread")).toBeInTheDocument();

    // Legacy server without main_unread_count / unread_thread_count falls back to total.
    rerender(
      <ConversationUnreadBadge conversation={makeConversation({ unread_count: 6, main_unread_count: undefined, unread_thread_count: undefined })} />
    );
    expect(screen.getByText("6")).toBeInTheDocument();

    // Muted bell icon renders only when muted.
    const { rerender: rerenderIcon } = render(<ConversationMutedIcon muted />);
    expect(screen.getByLabelText("Muted")).toBeInTheDocument();
    rerenderIcon(<ConversationMutedIcon muted={false} />);
    expect(screen.queryByLabelText("Muted")).toBeNull();
  });

  it("renders split thread unread and muted icon on PersonalAgentEntry", () => {
    const paConv = makeConversation({
      id: "pa-dm",
      title: "我的个人助手",
      type: "direct",
      direct_kind: "user-agent",
      is_muted: true,
      unread_count: 3,
      main_unread_count: 1,
      unread_thread_count: 1,
    });
    const { container } = render(
      <PersonalAgentEntry
        name="我的个人助手"
        agentId="pa-1"
        conversation={paConv}
        active={false}
        onSelect={() => {}}
      />
    );
    expect(screen.getByText("1")).toBeInTheDocument();
    expect(screen.getByText("话题 1")).toBeInTheDocument();
    expect(screen.getByLabelText("已静音")).toBeInTheDocument();
    expect(container.querySelector(".chat-sidebar-row-unread--muted")).not.toBeNull();
  });

  it("highlights unread root ThreadEntry and hides highlight when read", () => {
    const unreadRoot = makeMessage("m-unread", {
      thread: { reply_count: 4, unread_count: 2, recent_replies: [{ id: "r1", sender_user_id: "u2", display_name: "Bob", preview: "最新进展" }] },
    });
    const readRoot = makeMessage("m-read", {
      thread: { reply_count: 3, unread_count: 0 },
    });
    render(
      <MemoryRouter>
        <MessagePane
          conversation={makeConversation()}
          messages={[unreadRoot, readRoot]}
          mentionCandidates={[]}
          onSend={() => {}}
          onOpenThread={() => {}}
        />
      </MemoryRouter>
    );
    const unreadEntry = screen.getByTestId("thread-entry-m-unread");
    expect(unreadEntry).toHaveClass("chat-thread-entry--unread");
    expect(unreadEntry).toHaveTextContent("4 条回复 · 2 条新回复");

    const readEntry = screen.getByTestId("thread-entry-m-read");
    expect(readEntry).not.toHaveClass("chat-thread-entry--unread");
    expect(readEntry).toHaveTextContent("查看全部 3 条回复");
  });

  it("supports jump loading, retry on failure, open-thread fallback on limit_exceeded, and dismiss-until-count-changes", async () => {
    const scrollContainer = document.createElement("div");
    const ref = { current: scrollContainer };
    const unreadThreads: UnreadThreadSummary[] = [
      { root_message_id: "m-old", unread_count: 2, root_created_at: "2026-12-01T07:00:00Z", latest_reply_at: "2026-12-01T08:00:00Z" },
    ];
    const onJump = vi.fn()
      .mockResolvedValueOnce("failed")
      .mockResolvedValueOnce("limit_exceeded");
    const onOpenFallback = vi.fn();

    const { rerender } = render(
      <ThreadUnreadJumpPill
        conversationId="conv-1"
        unreadThreads={unreadThreads}
        loadedRootIds={["m-new-1", "m-new-2"]}
        scrollContainerRef={ref}
        onJumpToRoot={onJump}
        onOpenThreadFallback={onOpenFallback}
      />
    );

    const pill = screen.getByTestId("thread-unread-jump-pill");
    expect(pill).toHaveTextContent("1 条未读话题");

    // First click -> failed -> shows retry button.
    fireEvent.click(pill);
    await waitFor(() => expect(screen.getByText("历史加载失败")).toBeInTheDocument());
    expect(onJump).toHaveBeenCalledWith("m-old");

    // Click Retry -> limit_exceeded -> shows direct open thread fallback.
    fireEvent.click(screen.getByText("重试"));
    await waitFor(() => expect(screen.getByText("该话题位置较早")).toBeInTheDocument());
    fireEvent.click(screen.getByText("打开话题"));
    expect(onOpenFallback).toHaveBeenCalledWith("m-old");

    // Dismiss hides pill until count changes.
    fireEvent.click(screen.getByTestId("thread-unread-jump-dismiss"));
    expect(screen.queryByTestId("thread-unread-jump-wrap")).toBeNull();

    // Count increases to 2 -> pill reappears automatically.
    rerender(
      <ThreadUnreadJumpPill
        conversationId="conv-1"
        unreadThreads={[
          ...unreadThreads,
          { root_message_id: "m-old-2", unread_count: 1, root_created_at: "2026-12-01T07:30:00Z", latest_reply_at: "2026-12-01T08:05:00Z" },
        ]}
        loadedRootIds={["m-new-1", "m-new-2"]}
        scrollContainerRef={ref}
        onJumpToRoot={onJump}
        onOpenThreadFallback={onOpenFallback}
      />
    );
    expect(screen.getByTestId("thread-unread-jump-pill")).toHaveTextContent("2 条未读话题");
  });
});
