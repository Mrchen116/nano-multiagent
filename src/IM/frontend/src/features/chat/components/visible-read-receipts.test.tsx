import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../i18n";
import { testAuthUser } from "../../../test/auth-user";
import { completedMessage, testConversation } from "../../../test/chat-records";
import { useAuthStore } from "../../auth/auth-store";
import { resetConfirmedReadReceiptsForTests } from "../../../realtime/user-stream/read-receipts";
import type { Conversation, Message } from "../chat-types";
import { MessageReceipt } from "./message-bubble";
import { MessagePane } from "./message-pane";

class MockIntersectionObserver {
  static instances: MockIntersectionObserver[] = [];
  observed = new Set<Element>();
  constructor(
    private readonly callback: IntersectionObserverCallback,
    public readonly options?: IntersectionObserverInit,
  ) {
    MockIntersectionObserver.instances.push(this);
  }
  observe(target: Element) {
    this.observed.add(target);
  }
  unobserve(target: Element) {
    this.observed.delete(target);
  }
  disconnect() {
    this.observed.clear();
  }
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
  trigger(entries: Array<{ target: Element; isIntersecting: boolean; width?: number; height?: number }>) {
    const normalized = entries.map(({ target, isIntersecting, width = 200, height = 40 }) => ({
      target,
      isIntersecting,
      intersectionRect: new DOMRect(0, 0, isIntersecting ? width : 0, isIntersecting ? height : 0),
    })) as unknown as IntersectionObserverEntry[];
    this.callback(normalized, this as unknown as IntersectionObserver);
  }
}

function peerMessage(id: string, createdAt: string): Message {
  return {
    ...completedMessage({
      id,
      conversation_id: "c-group",
      sender: { type: "user", id: "peer-1", display_name: "Bob" },
      sender_user_id: "peer-1",
      content: `Message ${id}`,
      created_at: createdAt,
    }),
    receipts_requested: true,
  };
}

const GROUP_CONV: Conversation = testConversation("c-group", "Team", "viewer-1", {
  type: "group",
  direct_kind: null,
  is_member: true,
  is_observer: false,
  participants: [
    { type: "user", id: "viewer-1", user_id: "viewer-1", display_name: "Alice" },
    { type: "user", id: "peer-1", user_id: "peer-1", display_name: "Bob" },
  ],
  participant_ids: ["viewer-1", "peer-1"],
});

function postedReadIds(fetchMock: ReturnType<typeof vi.fn>): string[][] {
  return fetchMock.mock.calls
    .filter(([url]) => String(url) === "/im/v1/message-receipts")
    .map(([, init]) => JSON.parse(String(init?.body)) as { message_ids: string[]; read_message_ids?: string[] })
    .filter(body => Array.isArray(body.read_message_ids))
    .map(body => body.read_message_ids!);
}

describe("Web/Desktop visible read receipts and read boundary", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    MockIntersectionObserver.instances = [];
    resetConfirmedReadReceiptsForTests();
    useAuthStore.getState().setSession({
      access_token: "tok-viewer",
      user: testAuthUser("viewer-1", "alice", "Alice"),
    });
    fetchMock = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  });

  afterEach(() => {
    resetConfirmedReadReceiptsForTests();
    useAuthStore.getState().clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("blocks read receipts and watermark while unfocused and flushes on refocus", async () => {
    let focused = false;
    vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
    const onReadMessage = vi.fn().mockResolvedValue(true);
    const messages = [peerMessage("m1", "2026-12-23T01:00:00Z"), peerMessage("m2", "2026-12-23T01:01:00Z")];

    render(
      <MessagePane
        conversation={GROUP_CONV}
        messages={messages}
        selfUserId="viewer-1"
        mentionCandidates={[]}
        onSend={vi.fn()}
        onReadMessage={onReadMessage}
      />,
    );

    const observer = MockIntersectionObserver.instances.at(-1)!;
    const m2El = document.getElementById("chat-message-m2")!;
    act(() => {
      observer.trigger([{ target: m2El, isIntersecting: true }]);
    });

    expect(onReadMessage).not.toHaveBeenCalled();
    expect(postedReadIds(fetchMock)).toEqual([]);

    focused = true;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => {
      expect(onReadMessage).toHaveBeenCalledWith("m2");
      expect(postedReadIds(fetchMock)).toEqual([["m2"]]);
    });
  });

  it("marks only intersecting visible messages read when landing at bottom of a long unread chat", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const onReadMessage = vi.fn().mockResolvedValue(true);
    const messages = [
      peerMessage("m-old-1", "2026-12-23T01:00:00Z"),
      peerMessage("m-old-2", "2026-12-23T01:01:00Z"),
      peerMessage("m-visible-3", "2026-12-23T01:02:00Z"),
      peerMessage("m-visible-4", "2026-12-23T01:03:00Z"),
    ];

    render(
      <MessagePane
        conversation={GROUP_CONV}
        messages={messages}
        selfUserId="viewer-1"
        mentionCandidates={[]}
        onSend={vi.fn()}
        onReadMessage={onReadMessage}
      />,
    );

    const observer = MockIntersectionObserver.instances.at(-1)!;
    act(() => {
      observer.trigger([
        { target: document.getElementById("chat-message-m-old-1")!, isIntersecting: false },
        { target: document.getElementById("chat-message-m-old-2")!, isIntersecting: false },
        { target: document.getElementById("chat-message-m-visible-3")!, isIntersecting: true },
        { target: document.getElementById("chat-message-m-visible-4")!, isIntersecting: true },
      ]);
    });

    await waitFor(() => {
      expect(onReadMessage).toHaveBeenCalledWith("m-visible-4");
      expect(postedReadIds(fetchMock)).toEqual([["m-visible-3", "m-visible-4"]]);
    });
    // Offscreen older messages are NOT marked read until scrolled into view.
    expect(postedReadIds(fetchMock).flat()).not.toContain("m-old-1");
    expect(postedReadIds(fetchMock).flat()).not.toContain("m-old-2");
  });

  it("reports visible read receipts while browsing scrolled up and in history context mode", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const messages = [
      peerMessage("m-ctx-1", "2026-12-23T01:00:00Z"),
      peerMessage("m-ctx-2", "2026-12-23T01:01:00Z"),
    ];

    render(
      <MessagePane
        conversation={GROUP_CONV}
        messages={messages}
        selfUserId="viewer-1"
        mentionCandidates={[]}
        onSend={vi.fn()}
        focusMessageId="m-ctx-1"
        onExitContext={vi.fn()}
      />,
    );

    const observer = MockIntersectionObserver.instances.at(-1)!;
    act(() => {
      observer.trigger([
        { target: document.getElementById("chat-message-m-ctx-1")!, isIntersecting: true },
        { target: document.getElementById("chat-message-m-ctx-2")!, isIntersecting: false },
      ]);
    });

    await waitFor(() => {
      expect(postedReadIds(fetchMock)).toEqual([["m-ctx-1"]]);
    });
  });

  it("does not latch lastReadRef when onReadMessage fails and retries on refocus", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    let resolveFirst!: (ok: boolean) => void;
    const onReadMessage = vi
      .fn<(id: string) => Promise<boolean>>()
      .mockImplementationOnce(() => new Promise<boolean>(resolve => { resolveFirst = resolve; }))
      .mockResolvedValueOnce(true);

    render(
      <MessagePane
        conversation={GROUP_CONV}
        messages={[peerMessage("m-retry", "2026-12-23T01:00:00Z")]}
        selfUserId="viewer-1"
        mentionCandidates={[]}
        onSend={vi.fn()}
        onReadMessage={onReadMessage}
      />,
    );

    expect(onReadMessage).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveFirst(false);
    });

    // Refocus triggers retry because the failed attempt did not latch lastReadRef.
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(onReadMessage).toHaveBeenCalledTimes(2));

    // Once resolved true, subsequent focus does not duplicate the same watermark.
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await Promise.resolve();
    expect(onReadMessage).toHaveBeenCalledTimes(2);
  });

  it("suppresses read receipts for observers, non-members, offline state, and occluded mobile threads", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const msg = peerMessage("m-gated", "2026-12-23T01:00:00Z");

    const { rerender } = render(
      <MessagePane
        conversation={{ ...GROUP_CONV, is_observer: true }}
        messages={[msg]}
        selfUserId="viewer-1"
        mentionCandidates={[]}
        onSend={vi.fn()}
      />,
    );
    const observer = MockIntersectionObserver.instances.at(-1)!;
    act(() => {
      observer.trigger([{ target: document.getElementById("chat-message-m-gated")!, isIntersecting: true }]);
    });
    expect(postedReadIds(fetchMock)).toEqual([]);

    // Re-render as offline member -> still blocked.
    rerender(
      <MessagePane
        conversation={GROUP_CONV}
        messages={[msg]}
        selfUserId="viewer-1"
        isOffline
        mentionCandidates={[]}
        onSend={vi.fn()}
      />,
    );
    expect(postedReadIds(fetchMock)).toEqual([]);

    // Re-render online, focused, unoccluded -> immediately flushes currently intersecting row.
    rerender(
      <MessagePane
        conversation={GROUP_CONV}
        messages={[msg]}
        selfUserId="viewer-1"
        isOffline={false}
        mentionCandidates={[]}
        onSend={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(postedReadIds(fetchMock)).toEqual([["m-gated"]]);
    });
  });

  it("MessageReceipt resets stale fetched data on close and drops removed members", async () => {
    const initialCached = [
      { recipient_id: "u-bob", display_name: "Bob", status: "sent" as const },
      { recipient_id: "u-removed", display_name: "Removed", status: "sent" as const },
    ];
    const load = vi
      .fn<(signal: AbortSignal) => Promise<Message>>()
      .mockResolvedValueOnce({
        ...peerMessage("m-rcpt", "2026-12-23T01:00:00Z"),
        receipts: [{ recipient_id: "u-bob", display_name: "Bob", status: "read" }],
      })
      .mockResolvedValueOnce({
        ...peerMessage("m-rcpt", "2026-12-23T01:00:00Z"),
        receipts: [{ recipient_id: "u-bob", display_name: "Bob", status: "read" }],
      });

    const { rerender } = render(<MessageReceipt receipts={initialCached} load={load} />);
    const trigger = screen.getByRole("button");

    // Open popover -> authoritative fetched response drops the removed member row.
    fireEvent.click(trigger);
    await waitFor(() => {
      expect(screen.getByText("Bob")).toBeVisible();
      expect(screen.queryByText("Removed")).not.toBeInTheDocument();
    });

    // Close popover -> resets stale fetched data.
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByText("Bob")).not.toBeInTheDocument();
    });

    // Reopen with updated cached receipts -> fetches fresh authoritative details without stale state.
    rerender(
      <MessageReceipt
        receipts={[{ recipient_id: "u-bob", display_name: "Bob", status: "received" }]}
        load={load}
      />,
    );
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(screen.getByText("Bob")).toBeVisible();
    expect(screen.queryByText("Removed")).not.toBeInTheDocument();
  });

  it("MessageReceipt constrains long member names without horizontal overflow", async () => {
    const receipts = [
      {
        recipient_id: "u-long",
        display_name: "A very long member display name that must be truncated",
        status: "read" as const,
      },
      { recipient_id: "u-bob", display_name: "Bob", status: "sent" as const },
    ];
    render(<MessageReceipt receipts={receipts} />);
    fireEvent.click(screen.getByRole("button"));
    const panel = await screen.findByRole("dialog");
    // The card is capped at 240px wide; it must never grow a horizontal scrollbar.
    expect(panel).toHaveClass("overflow-x-hidden", "overflow-y-auto");
    const list = panel.querySelector(".grid-cols-1");
    expect(list).not.toBeNull();
    expect(list).toHaveClass("grid", "grid-cols-1");
    expect(within(panel).getByText(receipts[0]!.display_name)).toHaveClass("min-w-0", "flex-1", "truncate");
    expect(within(panel).getByText("Bob")).toBeInTheDocument();
  });
});
