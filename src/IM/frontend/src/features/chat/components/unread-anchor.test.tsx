import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessagePane } from "./message-pane";
import { useAuthStore } from "../../auth/auth-store";
import {
  flushDoubleRaf,
  installScrollerLayout,
  makeUnreadTestMessage,
  UNREAD_DIRECT_CONV,
} from "./unread-anchor-test-utils";

describe("main timeline unread anchor and quiet divider", () => {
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
      makeUnreadTestMessage("m1", "Earlier message", { created_at: "2026-12-24T10:00:00Z" }),
      makeUnreadTestMessage("m_long", "Very long unread Agent reply", { created_at: "2026-12-24T10:01:00Z" }),
    ];

    const { container, rerender } = render(
      <MessagePane
        conversation={UNREAD_DIRECT_CONV}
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

    rerender(
      <MessagePane
        conversation={UNREAD_DIRECT_CONV}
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

    const divider = screen.getByTestId("chat-unread-divider");
    expect(divider).toHaveTextContent(/以下为新消息|New messages/);
    expect(document.getElementById("chat-message-m_long")?.className).not.toContain("im-work-message-target");

    expect(layout.getScrollTop()).toBeLessThanOrEqual(330);
    expect(layout.getScrollTop()).toBeGreaterThanOrEqual(280);
    expect(onReadMessage).not.toHaveBeenCalledWith("m_long");
    expect(screen.getByTestId("chat-scroll-to-bottom-pill")).toBeInTheDocument();

    layout.setScrollTop(500);
    fireEvent.scroll(scroller);
    const messagesWithNew = [...messages, makeUnreadTestMessage("m_new", "Another message", { created_at: "2026-12-24T10:02:00Z" })];
    rerender(
      <MessagePane
        conversation={UNREAD_DIRECT_CONV}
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
      makeUnreadTestMessage("m1", "Older", { created_at: "2026-12-24T10:00:00Z" }),
      makeUnreadTestMessage("m2", "Short unread 1", { created_at: "2026-12-24T10:01:00Z" }),
      makeUnreadTestMessage("m3", "Short unread 2", { created_at: "2026-12-24T10:02:00Z" }),
    ];

    const { container, rerender } = render(
      <MessagePane
        conversation={UNREAD_DIRECT_CONV}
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
        conversation={UNREAD_DIRECT_CONV}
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

    rerender(
      <MessagePane
        conversation={UNREAD_DIRECT_CONV}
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
      makeUnreadTestMessage("m1", "Cached 1", { created_at: "2026-12-24T10:00:00Z" }),
      makeUnreadTestMessage("m2", "Cached 2", { created_at: "2026-12-24T10:01:00Z" }),
    ];

    const { container, rerender } = render(
      <MessagePane
        conversation={UNREAD_DIRECT_CONV}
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

    layout.setScrollTop(120);
    fireEvent.wheel(scroller, { deltaY: -80 });
    fireEvent.scroll(scroller);

    rerender(
      <MessagePane
        conversation={UNREAD_DIRECT_CONV}
        messages={messages}
        selfUserId="u-viewer"
        mentionCandidates={[]}
        onSend={vi.fn()}
        firstUnreadMessageId="m2"
        awaitingUnreadAnchor={false}
      />,
    );
    await flushDoubleRaf();

    expect(screen.getByTestId("chat-unread-divider")).toBeInTheDocument();
    expect(layout.getScrollTop()).toBe(120);
  });

  it("bounds older-page auto-fetch to 3 pages and respects explicit focusMessageId priority", async () => {
    const onLoadOlder = vi.fn();
    const messages = [makeUnreadTestMessage("m10", "Recent", { created_at: "2026-12-24T10:10:00Z" })];

    const { rerender } = render(
      <MessagePane
        conversation={UNREAD_DIRECT_CONV}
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

    render(
      <MessagePane
        conversation={{ ...UNREAD_DIRECT_CONV, id: "conv-focus-prio" }}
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
        conversation={UNREAD_DIRECT_CONV}
        messages={[makeUnreadTestMessage("m9", "Older", { created_at: "2026-12-24T10:09:00Z" }), ...messages]}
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
});
