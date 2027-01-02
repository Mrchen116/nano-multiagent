import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authFetchJson } from "../../auth/auth-fetch";
import { useAuthStore } from "../../auth/auth-store";
import { isUnreadMetadataPatchedSnapshot, patchSettledChatReads } from "../chat-event-refresh";
import { setActiveOpenThreadUnreadProjection, useProjectedConversationsForOpenThread } from "../open-thread-unread-projection";
import { projectSidebarConversationForOpenThread } from "../chat-workspace-page";
import type { Conversation, Message, UnreadThreadSummary } from "../chat-types";
import { MessagePane } from "./message-pane";
import { ThreadColumn } from "./thread-column";
import {
  flushDoubleRaf,
  installScrollerLayout,
  makeUnreadTestMessage,
  UNREAD_DIRECT_CONV,
} from "./unread-anchor-test-utils";

vi.mock("../../auth/auth-fetch", () => ({ authFetchJson: vi.fn() }));

function makeConv(overrides: Partial<Conversation> = {}): Conversation {
  return {
    ...UNREAD_DIRECT_CONV,
    ...overrides,
  };
}

describe("feat-1268: open thread unread suppression, scroll-follow guard, and reading bookmark", () => {
  beforeEach(() => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    useAuthStore.setState({ user: { id: "u-viewer", username: "viewer", display_name: "Viewer", role: "member" } as never });
    vi.mocked(authFetchJson).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("suppresses open-thread unread entry and jump pill while preserving summary and sibling thread B, restoring Option A on close", async () => {
    const rootA: Message = {
      ...makeUnreadTestMessage("root-a", "Root A", { created_at: "2026-12-30T10:00:00Z" }),
      thread: {
        reply_count: 4,
        unread_count: 1,
        recent_replies: [{ id: "ra-4", sender_user_id: "u-agent", display_name: "Helper", preview: "Latest reply in A" }],
      },
    };
    const rootB: Message = {
      ...makeUnreadTestMessage("root-b", "Root B", { created_at: "2026-12-30T10:01:00Z" }),
      thread: { reply_count: 2, unread_count: 1, recent_replies: [] },
    };
    const unreadThreads: UnreadThreadSummary[] = [
      { root_message_id: "root-a", unread_count: 1, root_created_at: rootA.created_at, latest_reply_at: "2026-12-30T10:05:00Z" },
      { root_message_id: "root-b", unread_count: 1, root_created_at: rootB.created_at, latest_reply_at: "2026-12-30T10:06:00Z" },
    ];

    vi.mocked(authFetchJson).mockResolvedValue({
      root: rootA,
      following: true,
      next_before: null,
      viewer_last_read_message_id: "ra-3",
      first_unread_message_id: null,
      unread_count: 0,
      items: [{ type: "message", message: makeUnreadTestMessage("ra-4", "Latest reply in A", { thread_root_message_id: "root-a" }) }],
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const paneProps = { conversation: makeConv(), messages: [rootA, rootB], selfUserId: "u-viewer", mentionCandidates: [], onSend: vi.fn(), onJumpToUnreadThread: vi.fn().mockResolvedValue("located" as const) };
    const { rerender } = render(<QueryClientProvider client={qc}><MessagePane {...paneProps} initialThreadId="root-a" unreadThreads={unreadThreads} /></QueryClientProvider>);

    const entryA = screen.getByTestId("thread-entry-root-a");
    expect(entryA).not.toHaveClass("chat-thread-entry--unread");
    expect(entryA).toHaveTextContent("Latest reply in A");
    expect(screen.getByTestId("thread-entry-root-b")).toHaveClass("chat-thread-entry--unread");
    expect(screen.getByTestId("thread-unread-jump-pill")).toHaveTextContent(/1 条未读话题|1 unread thread/);

    // Close thread A without clearing its unread (Option A): root A unread and count=2 immediately return.
    rerender(<QueryClientProvider client={qc}><MessagePane {...paneProps} initialThreadId={null} unreadThreads={unreadThreads} /></QueryClientProvider>);
    expect(screen.getByTestId("thread-entry-root-a")).toHaveClass("chat-thread-entry--unread");
    expect(screen.getByTestId("thread-unread-jump-pill")).toHaveTextContent(/2 条未读话题|2 unread threads/);

    // In-flight close read suppresses transient jump pill flash for root A.
    rerender(<QueryClientProvider client={qc}><MessagePane {...paneProps} initialThreadId={null} unreadThreads={[unreadThreads[0]!]} pendingReadThreadIds={new Set(["root-a"])} /></QueryClientProvider>);
    expect(screen.queryByTestId("thread-unread-jump-pill")).toBeNull();
  });

  it("keeps ThreadColumn in following mode on height growth, avoids live bottom divider, and re-reports same-ID late unread", async () => {
    const root = makeUnreadTestMessage("root-follow", "Root", { created_at: "2026-12-30T10:00:00Z" });
    const r1 = makeUnreadTestMessage("r1", "Reply 1", { created_at: "2026-12-30T10:01:00Z", thread_root_message_id: "root-follow" });
    const r2 = makeUnreadTestMessage("r2", "Streaming reply", { created_at: "2026-12-30T10:02:00Z", thread_root_message_id: "root-follow" });

    let pageState = {
      root,
      following: true,
      next_before: null,
      viewer_last_read_message_id: "r1",
      first_unread_message_id: null as string | null,
      unread_count: 0,
      items: [{ type: "message" as const, message: r1 }],
    };
    vi.mocked(authFetchJson).mockImplementation(async () => ({ ...pageState }));

    const onRead = vi.fn().mockResolvedValue(true);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <ThreadColumn
          conversation={makeConv({ type: "group" })}
          rootId="root-follow"
          selfUserId="u-viewer"
          mentionCandidates={[]}
          isMobile={false}
          onRead={onRead}
          onSent={vi.fn()}
          onClose={vi.fn()}
          renderAvatar={() => null}
          renderBody={(m) => <div>{m.content}</div>}
          renderQuote={(q) => <span>{q.content}</span>}
        />
      </QueryClientProvider>,
    );

    await screen.findByText("Reply 1");
    const scroller = container.querySelector(".chat-thread-column .chat-pane-messages") as HTMLDivElement;
    const layout = installScrollerLayout(scroller, 300, [
      { id: "thread-message-root-follow", top: 0, height: 100 },
      { id: "thread-message-r1", top: 120, height: 220 },
    ]);
    layout.setScrollTop(40);
    fireEvent.scroll(scroller);
    await waitFor(() => expect(onRead).toHaveBeenCalledWith("r1"));
    onRead.mockClear();

    // New reply arrives while focused at bottom and grows height > 80px before scroll event.
    pageState = {
      ...pageState,
      first_unread_message_id: "r2",
      unread_count: 0,
      items: [{ type: "message", message: r1 }, { type: "message", message: r2 }],
    };
    await qc.invalidateQueries({ queryKey: ["chat", "thread"] });
    await screen.findByText("Streaming reply");
    const grownLayout = installScrollerLayout(scroller, 300, [
      { id: "thread-message-root-follow", top: 0, height: 100 },
      { id: "thread-message-r1", top: 120, height: 220 },
      { id: "thread-message-r2", top: 360, height: 320 },
    ]);
    // Height grew while still at prior scrollTop (40 -> distanceFromBottom > 80px); must stay following and re-pin!
    grownLayout.setScrollTop(40);
    fireEvent.scroll(scroller);
    await flushDoubleRaf();
    expect(grownLayout.getScrollTop()).toBe(380);
    expect(screen.queryByTestId("thread-unread-divider")).toBeNull();
    await waitFor(() => expect(onRead).toHaveBeenCalledWith("r2"));

    // Group streaming completion adds late @mention unread on same message_id "r2" -> re-reports once.
    onRead.mockClear();
    pageState = { ...pageState, unread_count: 1 };
    await qc.invalidateQueries({ queryKey: ["chat", "thread"] });
    await waitFor(() => expect(onRead).toHaveBeenCalledWith("r2"));
    expect(onRead).toHaveBeenCalledTimes(1);
  });

  it("flushes bottom-visible read on explicit close/Escape when unfocused, and preserves unread when scrolled up", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const root = makeUnreadTestMessage("root-unfocused", "Root", { created_at: "2026-12-30T10:00:00Z" });
    const r1 = makeUnreadTestMessage("r1", "Old reply", { created_at: "2026-12-30T10:01:00Z", thread_root_message_id: "root-unfocused" });
    const r2 = makeUnreadTestMessage("r2", "Latest reply", { created_at: "2026-12-30T10:02:00Z", thread_root_message_id: "root-unfocused" });
    vi.mocked(authFetchJson).mockResolvedValue({
      root, following: true, next_before: null, viewer_last_read_message_id: "r1",
      first_unread_message_id: null, unread_count: 1,
      items: [{ type: "message", message: r1 }, { type: "message", message: r2 }],
    });
    const onRead = vi.fn().mockResolvedValue(true);
    const onClose = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <ThreadColumn conversation={makeConv()} rootId="root-unfocused" selfUserId="u-viewer" mentionCandidates={[]}
          isMobile={false} onRead={onRead} onSent={vi.fn()} onClose={onClose}
          renderAvatar={() => null} renderBody={(m) => <div>{m.content}</div>} renderQuote={(q) => <span>{q.content}</span>} />
      </QueryClientProvider>,
    );
    await screen.findByText("Latest reply");
    const scroller = container.querySelector(".chat-thread-column .chat-pane-messages") as HTMLDivElement;
    const layout = installScrollerLayout(scroller, 300, [
      { id: "thread-message-root-unfocused", top: 0, height: 100 },
      { id: "thread-message-r1", top: 120, height: 220 },
      { id: "thread-message-r2", top: 360, height: 240 },
    ]);
    await flushDoubleRaf();
    expect(onRead).not.toHaveBeenCalled();

    // Scrolled up to old reply (r2 bottom below viewport): closing does NOT mark r2 read (Option A).
    layout.setScrollTop(40);
    fireEvent.wheel(scroller, { deltaY: -100 });
    fireEvent.scroll(scroller);
    fireEvent.click(screen.getByRole("button", { name: /Close|关闭/i }));
    expect(onRead).not.toHaveBeenCalledWith("r2");

    // Back at bottom while still unfocused: closing flushes r2 as read.
    onRead.mockClear();
    layout.setScrollTop(300);
    fireEvent.scroll(scroller);
    fireEvent.click(screen.getByRole("button", { name: /Close|关闭/i }));
    expect(onRead).toHaveBeenCalledWith("r2");
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("places a single live reading-bookmark divider when browsing or unfocused and clears entry/live bookmark on send", async () => {
    const m1 = makeUnreadTestMessage("m1", "Message 1", { created_at: "2026-12-30T10:00:00Z" });
    const m2 = makeUnreadTestMessage("m2", "Message 2", { created_at: "2026-12-30T10:01:00Z" });
    const m3 = makeUnreadTestMessage("m3", "Peer live 1", { created_at: "2026-12-30T10:02:00Z" });
    const m4 = makeUnreadTestMessage("m4", "Peer live 2", { created_at: "2026-12-30T10:03:00Z" });

    const { container, rerender } = render(
      <MessagePane
        conversation={makeConv()}
        messages={[m1, m2]}
        selfUserId="u-viewer"
        mentionCandidates={[]}
        onSend={vi.fn()}
        firstUnreadMessageId={null}
      />,
    );
    const scroller = container.querySelector(".chat-pane-messages") as HTMLDivElement;
    const layout = installScrollerLayout(scroller, 300, [
      { id: "chat-message-m1", top: 0, height: 300 },
      { id: "chat-message-m2", top: 320, height: 300 },
    ]);

    // Scroll up into browsing mode, then receive two peer messages -> single bookmark divider above m3.
    layout.setScrollTop(20);
    fireEvent.wheel(scroller, { deltaY: -100 });
    fireEvent.scroll(scroller);

    rerender(
      <MessagePane
        conversation={makeConv()}
        messages={[m1, m2, m3]}
        selfUserId="u-viewer"
        mentionCandidates={[]}
        onSend={vi.fn()}
        firstUnreadMessageId={null}
      />,
    );
    const divider = await screen.findByTestId("chat-unread-divider");
    expect(divider.nextElementSibling?.id).toBe("chat-message-m3");

    // Second peer message arrives -> keeps single bookmark on m3, does not stack or move.
    rerender(
      <MessagePane
        conversation={makeConv()}
        messages={[m1, m2, m3, m4]}
        selfUserId="u-viewer"
        mentionCandidates={[]}
        onSend={vi.fn()}
        firstUnreadMessageId={null}
      />,
    );
    expect(screen.getAllByTestId("chat-unread-divider")).toHaveLength(1);
    expect(screen.getByTestId("chat-unread-divider").nextElementSibling?.id).toBe("chat-message-m3");
  });

  it("clears entry-unread bookmark permanently when user sends a reply and never resurrects on re-render", async () => {
    const m1 = makeUnreadTestMessage("m1", "Earlier", { created_at: "2026-12-30T10:00:00Z" });
    const m2 = makeUnreadTestMessage("m2", "Entry unread", { created_at: "2026-12-30T10:01:00Z" });
    const m3Self = makeUnreadTestMessage("m3-self", "My reply", {
      created_at: "2026-12-30T10:02:00Z",
      sender_user_id: "u-viewer",
      sender_type: "user",
      sender: { id: "u-viewer", user_id: "u-viewer", type: "user", display_name: "Viewer" },
    });
    const onSend = vi.fn().mockResolvedValue(m3Self);

    const { container, rerender } = render(
      <MessagePane
        conversation={makeConv()}
        messages={[m1, m2]}
        selfUserId="u-viewer"
        mentionCandidates={[]}
        onSend={onSend}
        firstUnreadMessageId="m2"
      />,
    );
    const scroller = container.querySelector(".chat-pane-messages") as HTMLDivElement;
    installScrollerLayout(
      scroller,
      400,
      [
        { id: "chat-message-m1", top: 0, height: 100 },
        { id: "chat-message-m2", top: 140, height: 100 },
      ],
      { id: "chat-unread-divider", top: 110, height: 24 },
    );
    await flushDoubleRaf();
    expect(screen.getByTestId("chat-unread-divider")).toBeInTheDocument();

    // Send own message -> sets forceScrollToBottomRef and appends self-authored message.
    const editor = container.querySelector("[contenteditable='true']") as HTMLElement;
    expect(editor).not.toBeNull();
    editor.textContent = "My reply";
    fireEvent.input(editor);
    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(onSend).toHaveBeenCalled());

    rerender(
      <MessagePane
        conversation={makeConv()}
        messages={[m1, m2, m3Self]}
        selfUserId="u-viewer"
        mentionCandidates={[]}
        onSend={onSend}
        firstUnreadMessageId="m2"
      />,
    );
    await flushDoubleRaf();
    // Old entry bookmark cleared and must NOT resurrect even though firstUnreadMessageId prop still holds "m2".
    expect(screen.queryByTestId("chat-unread-divider")).toBeNull();
  });

  it("projects sidebar unread accurately for open thread (including PA) and preserves updatedAt in patchSettledChatReads", () => {
    const conv = makeConv({ id: "c-pa", unread_count: 4, main_unread_count: 1, unread_thread_count: 2 });
    const unreadThreads: UnreadThreadSummary[] = [
      { root_message_id: "root-a", unread_count: 1, root_created_at: "2026-12-30T10:00:00Z", latest_reply_at: "2026-12-30T10:01:00Z" },
      { root_message_id: "root-b", unread_count: 2, root_created_at: "2026-12-30T10:02:00Z", latest_reply_at: "2026-12-30T10:03:00Z" },
    ];

    const withAOpen = projectSidebarConversationForOpenThread(conv, {
      activeConversationId: "c-pa",
      historyReady: true,
      unreadThreads,
      openThreadId: "root-a",
      pendingReadThreadIds: new Set(),
    });
    expect(withAOpen).toMatchObject({ unread_count: 3, main_unread_count: 1, unread_thread_count: 1 });

    // Closing A without reading restores full unread (Option A).
    const afterClose = projectSidebarConversationForOpenThread(conv, {
      activeConversationId: "c-pa",
      historyReady: true,
      unreadThreads,
      openThreadId: null,
      pendingReadThreadIds: new Set(),
    });
    expect(afterClose).toBe(conv);

    // Settled cache patch marks snapshot and preserves dataUpdatedAt.
    const qc = new QueryClient();
    const initialUpdatedAt = 1_700_000_000_000;
    qc.setQueryData(
      ["chat", "messages", "c-pa"],
      { items: [], unread_threads: unreadThreads },
      { updatedAt: initialUpdatedAt },
    );
    patchSettledChatReads<{ items: unknown[]; unread_threads: UnreadThreadSummary[] }>(
      qc,
      { queryKey: ["chat", "messages", "c-pa"] },
      (page) => ({ ...page, unread_threads: page.unread_threads.filter((r) => r.root_message_id !== "root-a") }),
    );
    const query = qc.getQueryCache().find({ queryKey: ["chat", "messages", "c-pa"] })!;
    expect(query.state.dataUpdatedAt).toBe(initialUpdatedAt);
    expect(isUnreadMetadataPatchedSnapshot(query.state.data, query.state.dataUpdatedAt)).toBe(true);
    const patchedRef = query.state.data as { items: unknown[]; unread_threads: UnreadThreadSummary[] };
    expect(patchedRef.unread_threads.map((r) => r.root_message_id)).toEqual(["root-b"]);

    // Structural-sharing refetch returning deeply equal data bumps dataUpdatedAt and reuses patchedRef;
    // snapshot check must unlock so re-entry can still latch initialUnreadAnchor.
    const nextUpdatedAt = initialUpdatedAt + 5_000;
    qc.setQueryData(
      ["chat", "messages", "c-pa"],
      { items: [], unread_threads: [unreadThreads[1]!] },
      { updatedAt: nextUpdatedAt },
    );
    expect(query.state.data).toBe(patchedRef);
    expect(query.state.dataUpdatedAt).toBe(nextUpdatedAt);
    expect(isUnreadMetadataPatchedSnapshot(query.state.data, query.state.dataUpdatedAt)).toBe(false);

    // Outer AppShell nav rail badge projection mirrors active open-thread suppression and clears cleanly.
    function BadgeProbe({ items }: { items: Conversation[] }) {
      const projected = useProjectedConversationsForOpenThread(items);
      return <span data-testid="nav-total">{projected.reduce((s, c) => s + c.unread_count, 0)}</span>;
    }
    setActiveOpenThreadUnreadProjection({ conversationId: "c-pa", unreadCount: 3, mainUnreadCount: 1, unreadThreadCount: 1 });
    const { rerender } = render(<BadgeProbe items={[conv]} />);
    expect(screen.getByTestId("nav-total")).toHaveTextContent("3");
    setActiveOpenThreadUnreadProjection(null);
    rerender(<BadgeProbe items={[conv]} />);
    expect(screen.getByTestId("nav-total")).toHaveTextContent("4");
  });
});
