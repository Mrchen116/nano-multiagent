import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Conversation, Message } from "../chat-types";
import { MessagePane } from "./message-pane";
import { ThreadColumn } from "./thread-column";
import { useAuthStore } from "../../auth/auth-store";
import { authFetchJson } from "../../auth/auth-fetch";

vi.mock("../../auth/auth-fetch", () => ({ authFetchJson: vi.fn() }));

const DIRECT_CONV: Conversation = {
  id: "conv-unread-dm",
  title: "Agent Helper",
  type: "direct",
  direct_kind: "user-agent",
  owner_id: "u-viewer",
  creator_id: "u-viewer",
  participants: [
    { type: "user", id: "u-viewer", user_id: "u-viewer", display_name: "Viewer" },
    { type: "agent", id: "agent-1", user_id: "agent:agent-1", display_name: "Agent Helper" },
  ],
  participant_ids: ["u-viewer", "agent:agent-1"],
  is_pinned: false,
  is_muted: false,
  unread_count: 1,
  main_unread_count: 1,
  unread_thread_count: 0,
  last_message_preview: "Long reply",
  last_message_at: "2026-12-24T10:05:00Z",
  created_at: "2026-12-24T10:00:00Z",
  is_member: true,
  is_observer: false,
  can_write: true,
};

function makeMessage(id: string, content: string, overrides: Partial<Message> = {}): Message {
  return {
    id,
    conversation_id: DIRECT_CONV.id,
    sender: { type: "agent", id: "agent-1", display_name: "Agent Helper" },
    sender_user_id: "agent:agent-1",
    sender_type: "agent",
    content,
    attachments: [],
    permission_requests: [],
    delivery_status: "completed",
    created_at: "2026-12-24T10:01:00Z",
    ...overrides,
  };
}

interface MockLayoutRow {
  id: string;
  top: number;
  height: number;
}

function installScrollerLayout(
  scroller: HTMLDivElement,
  viewportHeight: number,
  rows: MockLayoutRow[],
  divider?: { id: string; top: number; height: number },
) {
  let scrollTop = 0;
  const maxBottom = Math.max(
    viewportHeight,
    ...rows.map((r) => r.top + r.height),
    divider ? divider.top + divider.height : 0,
  );
  Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => viewportHeight });
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => maxBottom });
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (v: number) => {
      const maxTop = Math.max(0, maxBottom - viewportHeight);
      scrollTop = Math.max(0, Math.min(maxTop, v));
    },
  });
  scroller.getBoundingClientRect = () =>
    ({ top: 0, bottom: viewportHeight, left: 0, right: 600, width: 600, height: viewportHeight, x: 0, y: 0, toJSON() {} }) as DOMRect;
  scroller.scrollTo = vi.fn((opts?: ScrollToOptions | number) => {
    if (typeof opts === "object" && opts && typeof opts.top === "number" && opts.behavior === "instant") {
      const maxTop = Math.max(0, maxBottom - viewportHeight);
      scrollTop = Math.max(0, Math.min(maxTop, opts.top));
    }
  }) as unknown as typeof scroller.scrollTo;

  const bindEl = (el: HTMLElement | null, top: number, height: number) => {
    if (!el) return;
    Object.defineProperty(el, "offsetTop", { configurable: true, get: () => top });
    Object.defineProperty(el, "offsetHeight", { configurable: true, get: () => height });
    el.getBoundingClientRect = () =>
      ({
        top: top - scrollTop,
        bottom: top + height - scrollTop,
        left: 0,
        right: 600,
        width: 600,
        height,
        x: 0,
        y: top - scrollTop,
        toJSON() {},
      }) as DOMRect;
  };

  const applyAll = () => {
    if (divider) bindEl(document.getElementById(divider.id), divider.top, divider.height);
    for (const row of rows) {
      bindEl(document.getElementById(row.id), row.top, row.height);
    }
  };
  applyAll();
  return {
    getScrollTop: () => scrollTop,
    setScrollTop: (v: number) => {
      const maxTop = Math.max(0, maxBottom - viewportHeight);
      scrollTop = Math.max(0, Math.min(maxTop, v));
    },
    rebind: applyAll,
  };
}

async function flushDoubleRaf() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
}

describe("feat-1144 unread anchor, quiet divider, and thread back-to-bottom pill", () => {
  beforeEach(() => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    useAuthStore.setState({ user: { id: "u-viewer", username: "viewer", display_name: "Viewer", role: "member" } as never });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("anchors once to a single >1-screen unread Agent reply without clearing unread via directReadThroughId", async () => {
    const onReadMessage = vi.fn().mockResolvedValue(true);
    const messages = [
      makeMessage("m1", "Earlier message", { created_at: "2026-12-24T10:00:00Z" }),
      makeMessage("m_long", "Very long unread Agent reply", { created_at: "2026-12-24T10:01:00Z" }),
    ];

    const { container, rerender } = render(
      <MessagePane
        conversation={DIRECT_CONV}
        messages={messages}
        selfUserId="u-viewer"
        mentionCandidates={[]}
        onSend={vi.fn()}
        onReadMessage={onReadMessage}
        directReadThroughId="m_long"
        firstUnreadMessageId={undefined}
        awaitingUnreadAnchor
      />,
    );

    const scroller = container.querySelector(".chat-pane-messages") as HTMLDivElement;
    const layout = installScrollerLayout(
      scroller,
      400,
      [
        { id: "chat-message-m1", top: 0, height: 300 },
        { id: "chat-message-m_long", top: 340, height: 900 },
      ],
      { id: "chat-unread-divider", top: 312, height: 24 },
    );

    // Server metadata arrives with firstUnreadMessageId="m_long".
    rerender(
      <MessagePane
        conversation={DIRECT_CONV}
        messages={messages}
        selfUserId="u-viewer"
        mentionCandidates={[]}
        onSend={vi.fn()}
        onReadMessage={onReadMessage}
        directReadThroughId="m_long"
        firstUnreadMessageId="m_long"
        awaitingUnreadAnchor={false}
      />,
    );
    layout.rebind();
    await flushDoubleRaf();

    // Divider is rendered quietly above m_long without highlight on m_long bubble.
    const divider = screen.getByTestId("chat-unread-divider");
    expect(divider).toHaveTextContent(/以下为新消息|New messages/);
    expect(document.getElementById("chat-message-m_long")?.className).not.toContain("im-work-message-target");

    // Anchored near top of divider (312 - 12 = 300), NOT bottom (840).
    expect(layout.getScrollTop()).toBeLessThanOrEqual(330);
    expect(layout.getScrollTop()).toBeGreaterThanOrEqual(280);

    // Must NOT clear m_long on entry because its bottom edge (1240) is below viewport bottom (700).
    expect(onReadMessage).not.toHaveBeenCalledWith("m_long");
    expect(screen.getByTestId("chat-scroll-to-bottom-pill")).toBeInTheDocument();

    // Reading mid-way: user scrolls down to 500; a new message m_new arrives -> MUST NOT re-anchor back to 300 or pull to bottom!
    layout.setScrollTop(500);
    fireEvent.scroll(scroller);
    const messagesWithNew = [...messages, makeMessage("m_new", "Another message", { created_at: "2026-12-24T10:02:00Z" })];
    rerender(
      <MessagePane
        conversation={DIRECT_CONV}
        messages={messagesWithNew}
        selfUserId="u-viewer"
        mentionCandidates={[]}
        onSend={vi.fn()}
        onReadMessage={onReadMessage}
        directReadThroughId="m_new"
        firstUnreadMessageId="m_long"
        awaitingUnreadAnchor={false}
      />,
    );
    expect(layout.getScrollTop()).toBe(500);

    // Give m_new its real layout below m_long (top 1260..1560), then scroll to 840 so m_long's bottom (1240)
    // enters viewport while m_new's bottom (1560) stays below -> progressive read reports m_long (NOT m_new).
    const layoutWithNew = installScrollerLayout(
      scroller,
      400,
      [
        { id: "chat-message-m1", top: 0, height: 300 },
        { id: "chat-message-m_long", top: 340, height: 900 },
        { id: "chat-message-m_new", top: 1260, height: 300 },
      ],
      { id: "chat-unread-divider", top: 312, height: 24 },
    );
    layoutWithNew.setScrollTop(840);
    fireEvent.scroll(scroller);
    await flushDoubleRaf();
    expect(onReadMessage).toHaveBeenCalledWith("m_long");
    expect(onReadMessage).not.toHaveBeenCalledWith("m_new");
  });

  it("keeps short unread on one screen without bottom whitespace and latches divider for the visit", async () => {
    const onReadMessage = vi.fn().mockResolvedValue(true);
    const messages = [
      makeMessage("m1", "Older", { created_at: "2026-12-24T10:00:00Z" }),
      makeMessage("m2", "Short unread 1", { created_at: "2026-12-24T10:01:00Z" }),
      makeMessage("m3", "Short unread 2", { created_at: "2026-12-24T10:02:00Z" }),
    ];

    const { container, rerender } = render(
      <MessagePane
        conversation={DIRECT_CONV}
        messages={messages}
        selfUserId="u-viewer"
        mentionCandidates={[]}
        onSend={vi.fn()}
        onReadMessage={onReadMessage}
        firstUnreadMessageId={undefined}
        awaitingUnreadAnchor
      />,
    );

    const scroller = container.querySelector(".chat-pane-messages") as HTMLDivElement;
    // Total content height 360 fits inside 500px viewport -> maxScrollTop is 0 (no forced whitespace).
    const layout = installScrollerLayout(
      scroller,
      500,
      [
        { id: "chat-message-m1", top: 0, height: 100 },
        { id: "chat-message-m2", top: 140, height: 90 },
        { id: "chat-message-m3", top: 240, height: 90 },
      ],
      { id: "chat-unread-divider", top: 110, height: 24 },
    );

    rerender(
      <MessagePane
        conversation={DIRECT_CONV}
        messages={messages}
        selfUserId="u-viewer"
        mentionCandidates={[]}
        onSend={vi.fn()}
        onReadMessage={onReadMessage}
        firstUnreadMessageId="m2"
        awaitingUnreadAnchor={false}
      />,
    );
    layout.rebind();
    await flushDoubleRaf();

    expect(layout.getScrollTop()).toBe(0);
    expect(screen.getByTestId("chat-unread-divider")).toBeInTheDocument();
    await waitFor(() => expect(onReadMessage).toHaveBeenCalledWith("m3"));

    // Even if server/query later clears firstUnreadMessageId to null, divider stays latched for this visit.
    rerender(
      <MessagePane
        conversation={DIRECT_CONV}
        messages={messages}
        selfUserId="u-viewer"
        mentionCandidates={[]}
        onSend={vi.fn()}
        onReadMessage={onReadMessage}
        firstUnreadMessageId={null}
        awaitingUnreadAnchor={false}
      />,
    );
    expect(screen.getByTestId("chat-unread-divider")).toBeInTheDocument();
  });

  it("cancels pending anchor when user manually scrolls during cached first paint", async () => {
    const messages = [
      makeMessage("m1", "Cached 1", { created_at: "2026-12-24T10:00:00Z" }),
      makeMessage("m2", "Cached 2", { created_at: "2026-12-24T10:01:00Z" }),
    ];

    const { container, rerender } = render(
      <MessagePane
        conversation={DIRECT_CONV}
        messages={messages}
        selfUserId="u-viewer"
        mentionCandidates={[]}
        onSend={vi.fn()}
        firstUnreadMessageId={undefined}
        awaitingUnreadAnchor
      />,
    );
    const scroller = container.querySelector(".chat-pane-messages") as HTMLDivElement;
    const layout = installScrollerLayout(scroller, 400, [
      { id: "chat-message-m1", top: 0, height: 600 },
      { id: "chat-message-m2", top: 640, height: 600 },
    ]);

    // User manually scrolls before online unread metadata arrives.
    layout.setScrollTop(120);
    fireEvent.wheel(scroller, { deltaY: -80 });
    fireEvent.scroll(scroller);

    rerender(
      <MessagePane
        conversation={DIRECT_CONV}
        messages={messages}
        selfUserId="u-viewer"
        mentionCandidates={[]}
        onSend={vi.fn()}
        firstUnreadMessageId="m2"
        awaitingUnreadAnchor={false}
      />,
    );
    await flushDoubleRaf();

    // Divider passively appears, but user's scrollTop (120) is never stolen.
    expect(screen.getByTestId("chat-unread-divider")).toBeInTheDocument();
    expect(layout.getScrollTop()).toBe(120);
  });

  it("bounds older-page auto-fetch to 3 pages and respects explicit focusMessageId priority", async () => {
    const onLoadOlder = vi.fn();
    const messages = [makeMessage("m10", "Recent", { created_at: "2026-12-24T10:10:00Z" })];

    const { rerender } = render(
      <MessagePane
        conversation={DIRECT_CONV}
        messages={messages}
        selfUserId="u-viewer"
        mentionCandidates={[]}
        onSend={vi.fn()}
        hasMoreHistory
        isLoadingHistory={false}
        onLoadOlder={onLoadOlder}
        firstUnreadMessageId="m_very_old"
      />,
    );
    expect(onLoadOlder).toHaveBeenCalledTimes(1);

    // Explicit focusMessageId suppresses unread anchor & divider.
    render(
      <MessagePane
        conversation={{ ...DIRECT_CONV, id: "conv-focus-prio" }}
        messages={messages}
        selfUserId="u-viewer"
        mentionCandidates={[]}
        onSend={vi.fn()}
        focusMessageId="m10"
        firstUnreadMessageId="m10"
      />,
    );
    expect(screen.queryByTestId("chat-unread-divider")).not.toBeInTheDocument();
    rerender(
      <MessagePane
        conversation={DIRECT_CONV}
        messages={[makeMessage("m9", "Older", { created_at: "2026-12-24T10:09:00Z" }), ...messages]}
        selfUserId="u-viewer"
        mentionCandidates={[]}
        onSend={vi.fn()}
        hasMoreHistory
        isLoadingHistory={false}
        onLoadOlder={onLoadOlder}
        firstUnreadMessageId="m_very_old"
      />,
    );
    expect(onLoadOlder).toHaveBeenCalledTimes(2);
  });

  it("anchors side ThreadColumn to first_unread_message_id with quiet divider and interruptible back-to-bottom pill", async () => {
    const root = makeMessage("root-1", "Thread root", { created_at: "2026-12-24T09:59:00Z" });
    const r1 = makeMessage("r1", "Earlier read reply", { created_at: "2026-12-24T10:00:00Z", thread_root_message_id: "root-1" });
    const r2 = makeMessage("r2", "First unread long reply", { created_at: "2026-12-24T10:01:00Z", thread_root_message_id: "root-1" });
    const r3 = makeMessage("r3", "Second unread reply", { created_at: "2026-12-24T10:02:00Z", thread_root_message_id: "root-1" });

    vi.mocked(authFetchJson).mockResolvedValue({
      root,
      following: true,
      next_before: null,
      viewer_last_read_message_id: "r1",
      first_unread_message_id: "r2",
      unread_count: 2,
      items: [
        { type: "message", message: r1 },
        { type: "message", message: r2 },
        { type: "message", message: r3 },
      ],
    });

    const onRead = vi.fn().mockResolvedValue(true);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <ThreadColumn
          conversation={DIRECT_CONV}
          rootId="root-1"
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

    await screen.findByTestId("thread-unread-divider");
    const scroller = container.querySelector(".chat-thread-column .chat-pane-messages") as HTMLDivElement;
    const layout = installScrollerLayout(
      scroller,
      400,
      [
        { id: "thread-message-root-1", top: 0, height: 120 },
        { id: "thread-message-r1", top: 150, height: 220 },
        { id: "thread-message-r2", top: 410, height: 500 },
        { id: "thread-message-r3", top: 930, height: 250 },
      ],
      { id: "thread-unread-divider", top: 380, height: 24 },
    );

    // Simulate user positioned at unread top (divider visible, r2/r3 extend below 400px viewport).
    layout.setScrollTop(368);
    fireEvent.scroll(scroller);
    await flushDoubleRaf();

    const pill = screen.getByTestId("thread-scroll-to-bottom-pill");
    expect(pill).toBeInTheDocument();
    expect(onRead).not.toHaveBeenCalledWith("r3");

    // Click pill -> hides immediately, does not mark r3 read before reaching bottom.
    onRead.mockClear();
    fireEvent.click(pill);
    expect(screen.queryByTestId("thread-scroll-to-bottom-pill")).not.toBeInTheDocument();
    expect(onRead).not.toHaveBeenCalledWith("r3");

    // Upward wheel mid-smooth-scroll interrupts immediately and re-shows pill.
    fireEvent.wheel(scroller, { deltaY: -100 });
    expect(screen.getByTestId("thread-scroll-to-bottom-pill")).toBeInTheDocument();

    // Click again and settle at bottom via scrollend -> marks tail r3 read.
    fireEvent.click(screen.getByTestId("thread-scroll-to-bottom-pill"));
    layout.setScrollTop(780);
    fireEvent(scroller, new Event("scrollend"));
    await waitFor(() => expect(onRead).toHaveBeenCalledWith("r3"));
  });

  it("keeps side-thread unread top anchor intact after multi-page auto-paging instead of restoring pre-prepend row", async () => {
    const root = makeMessage("root-multi", "Thread root", { created_at: "2026-12-24T09:50:00Z" });
    const rOld1 = makeMessage("r-old-1", "First unread on older page", { created_at: "2026-12-24T10:00:00Z", thread_root_message_id: "root-multi" });
    const rOld2 = makeMessage("r-old-2", "Second unread on older page", { created_at: "2026-12-24T10:01:00Z", thread_root_message_id: "root-multi" });
    const rNew1 = makeMessage("r-new-1", "Latest page reply 1", { created_at: "2026-12-24T10:02:00Z", thread_root_message_id: "root-multi" });
    const rNew2 = makeMessage("r-new-2", "Latest page reply 2", { created_at: "2026-12-24T10:03:00Z", thread_root_message_id: "root-multi" });

    vi.mocked(authFetchJson).mockImplementation(async (url: string) => {
      if (url.includes("before=cursor-1")) {
        return {
          root,
          following: true,
          next_before: null,
          items: [
            { type: "message", message: rOld1 },
            { type: "message", message: rOld2 },
          ],
        };
      }
      return {
        root,
        following: true,
        next_before: "cursor-1",
        viewer_last_read_message_id: null,
        first_unread_message_id: "r-old-1",
        unread_count: 4,
        items: [
          { type: "message", message: rNew1 },
          { type: "message", message: rNew2 },
        ],
      };
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <ThreadColumn
          conversation={DIRECT_CONV}
          rootId="root-multi"
          selfUserId="u-viewer"
          mentionCandidates={[]}
          isMobile={false}
          onRead={vi.fn().mockResolvedValue(true)}
          onSent={vi.fn()}
          onClose={vi.fn()}
          renderAvatar={() => null}
          renderBody={(m) => <div>{m.content}</div>}
          renderQuote={(q) => <span>{q.content}</span>}
        />
      </QueryClientProvider>,
    );

    // Wait for auto-paging to fetch older page containing r-old-1 and mount divider above it.
    await screen.findByTestId("thread-unread-divider");
    expect(screen.getByText("First unread on older page")).toBeInTheDocument();
    const scroller = container.querySelector(".chat-thread-column .chat-pane-messages") as HTMLDivElement;
    // Scroll must remain anchored at top of r-old-1 (0), not overwritten down to r-new-1.
    expect(scroller.scrollTop).toBe(0);
  });
});
