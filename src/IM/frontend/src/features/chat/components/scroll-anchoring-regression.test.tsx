import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setDesktopBootContextForTest } from "../../../desktop/desktop-context";
import { testAuthUser } from "../../../test/auth-user";
import { conversationFixture } from "../../../test/conversation";
import { useAuthStore } from "../../auth/auth-store";
import type { Message } from "../chat-types";
import { DesktopHistoryProvider, useDesktopHistory, useDesktopHistoryPage } from "../desktop-history-view";
import { MessageImage } from "./message-image";
import { notifyMessageScrollerNavigation } from "./message-navigation";
import { MessagePane } from "./message-pane";
import { ThreadColumn } from "./thread-column";

function makeMessage(id: string, index: number, threadRootId?: string): Message {
  return {
    id,
    conversation_id: "c-anchor",
    thread_root_message_id: threadRootId,
    sender_user_id: "u1",
    sender_type: "user",
    sender: { id: "u1", type: "user", display_name: "J" },
    content: `Message ${id}`,
    attachments: [],
    delivery_status: "completed",
    created_at: new Date(Date.parse("2026-12-24T01:00:00Z") + index * 60_000).toISOString(),
    permission_requests: [],
  };
}

function setupMockResizeObserver() {
  const callbacks: ResizeObserverCallback[] = [];
  const Original = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class MockResizeObserver {
    constructor(cb: ResizeObserverCallback) {
      callbacks.push(cb);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  return {
    triggerAll() {
      for (const cb of callbacks) cb([], {} as ResizeObserver);
    },
    restore() {
      globalThis.ResizeObserver = Original;
    },
  };
}

function mockScrollerGeometry(
  scroller: HTMLElement,
  metrics: { scrollTop: number; scrollHeight: number; clientHeight: number; clientWidth: number },
) {
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => metrics.scrollTop,
    set: (v: number) => {
      const max = Math.max(0, metrics.scrollHeight - metrics.clientHeight);
      metrics.scrollTop = Math.max(0, Math.min(max, Number(v)));
    },
  });
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => metrics.scrollHeight });
  Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => metrics.clientHeight });
  Object.defineProperty(scroller, "clientWidth", { configurable: true, get: () => metrics.clientWidth });
  vi.spyOn(scroller, "getBoundingClientRect").mockImplementation(() => ({
    top: 100, bottom: 100 + metrics.clientHeight, left: 0, right: metrics.clientWidth,
    width: metrics.clientWidth, height: metrics.clientHeight, x: 0, y: 100, toJSON() {},
  }));
}

afterEach(() => {
  setDesktopBootContextForTest(undefined);
  vi.restoreAllMocks();
  useAuthStore.getState().clear();
});

describe("browsing-mode ResizeObserver compensation and decode race", () => {
  it("does not restore the old reading anchor over a second quote jump after expanding a group", () => {
    const ro = setupMockResizeObserver();
    try {
      const { container } = render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <MessagePane conversation={conversationFixture("c-anchor", "Chat")}
              messages={[makeMessage("target", 1), makeMessage("quote", 2)]}
              mentionCandidates={[]} selfUserId="u1" onSend={vi.fn()} onExitContext={vi.fn()} />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      const scroller = container.querySelector<HTMLElement>(".chat-pane-messages")!;
      const metrics = { scrollTop: 200, scrollHeight: 1100, clientHeight: 600, clientWidth: 500 };
      mockScrollerGeometry(scroller, metrics);
      const quote = container.querySelector<HTMLElement>('[data-message-id="quote"]')!;
      vi.spyOn(quote, "getBoundingClientRect").mockImplementation(() =>
        new DOMRect(0, metrics.scrollHeight - 560 - metrics.scrollTop, 500, 120));
      fireEvent.scroll(scroller);
      // Revealing the member pushes the quote down before the smooth scroll starts.
      metrics.scrollHeight += 1600;
      notifyMessageScrollerNavigation(container.querySelector('[data-message-id="target"]'));
      ro.triggerAll();
      expect(metrics.scrollTop).toBe(200);
    } finally {
      ro.restore();
    }
  });

  it("compensates above-viewport vertical growth, survives two-frame decode race, and stays armed after horizontal resize in MessagePane", async () => {
    const ro = setupMockResizeObserver();
    try {
      const conv = conversationFixture("c-anchor", "Chat");
      const messages = [makeMessage("m1", 1), makeMessage("m2", 2), makeMessage("m3", 3)];
      const { container } = render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <MessagePane
              conversation={conv}
              messages={messages}
              mentionCandidates={[]}
              selfUserId="u1"
              onSend={vi.fn().mockResolvedValue(undefined)}
              onExitContext={vi.fn()}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      );

      const scroller = container.querySelector(".chat-pane-messages") as HTMLElement;
      const metrics = { scrollTop: 1000, scrollHeight: 2000, clientHeight: 600, clientWidth: 500 };
      mockScrollerGeometry(scroller, metrics);

      const row2 = container.querySelector('[data-message-id="m2"]') as HTMLElement;
      let row2DocTop = 1340; // visual top = row2DocTop - scrollTop = 340 (center 400 === viewport midY 400)
      vi.spyOn(row2, "getBoundingClientRect").mockImplementation(() => {
        const top = row2DocTop - metrics.scrollTop;
        return {
          top, bottom: top + 120, left: 0, right: metrics.clientWidth, width: metrics.clientWidth, height: 120, x: 0, y: top, toJSON() {},
        };
      });

      // Enter browsing mode and capture m2 as browsingAnchor (works even in isHistoryContext).
      fireEvent.scroll(scroller);
      await new Promise((r) => window.requestAnimationFrame(() => r(undefined)));

      // Frame 1: placeholder collapses by -71px -> ResizeObserver writes scrollTop - 71.
      metrics.scrollHeight = 1929;
      row2DocTop -= 71;
      ro.triggerAll();
      expect(metrics.scrollTop).toBe(929);

      // Frame 2: image decodes (+457px) BEFORE Frame 1's async scroll event fires!
      metrics.scrollHeight = 2386;
      row2DocTop += 457;
      fireEvent.scroll(scroller);
      // Pending programmatic scroll handler must compensate +457px instead of baking drift!
      expect(metrics.scrollTop).toBe(1386);

      // Horizontal resize (clientWidth changes 500 -> 420) must refresh width baseline without stalling future vertical resizes.
      metrics.clientWidth = 420;
      metrics.scrollHeight = 2420;
      ro.triggerAll();
      expect(metrics.scrollTop).toBe(1386);

      // Subsequent vertical image growth at width 420 MUST still be compensated.
      metrics.scrollHeight = 2820;
      row2DocTop += 400;
      ro.triggerAll();
      expect(metrics.scrollTop).toBe(1786);
    } finally {
      ro.restore();
    }
  });

  it("compensates above-viewport growth, two-frame decode race, and post-horizontal-resize growth in ThreadColumn", async () => {
    const ro = setupMockResizeObserver();
    try {
      const user = testAuthUser("u1", "j", "J");
      useAuthStore.getState().setSession({ access_token: "tok", user }, true);
      const conv = conversationFixture("c-anchor", "Chat");
      const root = makeMessage("m-root", 0);
      const replies = [makeMessage("r1", 1, "m-root"), makeMessage("r2", 2, "m-root"), makeMessage("r3", 3, "m-root")];
      vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
        Response.json({
          root,
          following: true,
          next_before: null,
          items: replies.map((message) => ({ type: "message", message })),
        }),
      );

      const { container } = render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <MemoryRouter>
            <ThreadColumn
              conversation={conv}
              rootId="m-root"
              selfUserId="u1"
              isMobile={false}
              mentionCandidates={[]}
              onClose={vi.fn()}
              onSent={vi.fn()}
              renderAvatar={() => null}
              renderBody={(m) => <div>{m.content}</div>}
              renderQuote={(m) => m.content}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      );

      await screen.findByText("Message r2");
      const scroller = container.querySelector(".chat-thread-column .chat-pane-messages") as HTMLElement;
      const metrics = { scrollTop: 900, scrollHeight: 2000, clientHeight: 600, clientWidth: 400 };
      mockScrollerGeometry(scroller, metrics);

      const row2 = container.querySelector('.chat-thread-column [data-message-id="r2"]') as HTMLElement;
      let row2DocTop = 1240; // visual top = 1240 - 900 = 340
      vi.spyOn(row2, "getBoundingClientRect").mockImplementation(() => {
        const top = row2DocTop - metrics.scrollTop;
        return {
          top, bottom: top + 120, left: 0, right: metrics.clientWidth, width: metrics.clientWidth, height: 120, x: 0, y: top, toJSON() {},
        };
      });

      fireEvent.scroll(scroller);
      await new Promise((r) => window.requestAnimationFrame(() => r(undefined)));

      // Frame 1 (-71px) -> ResizeObserver adjusts scrollTop to 829.
      metrics.scrollHeight = 1929;
      row2DocTop -= 71;
      ro.triggerAll();
      expect(metrics.scrollTop).toBe(829);

      // Frame 2 (+457px) arrives before Frame 1's async scroll event -> trackScroll compensates +457px!
      metrics.scrollHeight = 2386;
      row2DocTop += 457;
      fireEvent.scroll(scroller);
      expect(metrics.scrollTop).toBe(1286);

      // Horizontal resize (400 -> 340) refreshes width baseline; subsequent vertical growth (+300px) still compensates.
      metrics.clientWidth = 340;
      metrics.scrollHeight = 2400;
      ro.triggerAll();
      expect(metrics.scrollTop).toBe(1286);

      metrics.scrollHeight = 2700;
      row2DocTop += 300;
      ro.triggerAll();
      expect(metrics.scrollTop).toBe(1586);
    } finally {
      ro.restore();
    }
  });
});

describe("PrivateMessageImage prefetch root & useDesktopHistoryPage error clearing", () => {
  it("passes .chat-pane-messages as IntersectionObserver root with 600px vertical rootMargin", () => {
    const user = testAuthUser("u1", "j", "J");
    useAuthStore.getState().setSession({ access_token: "tok", user }, true);
    let capturedInit: IntersectionObserverInit | undefined;
    vi.stubGlobal("IntersectionObserver", class {
      constructor(_cb: IntersectionObserverCallback, init?: IntersectionObserverInit) {
        capturedInit = init;
      }
      observe() {}
      disconnect() {}
    });

    const { container } = render(
      <div className="chat-pane-messages">
        <MessageImage src="/im/v1/conversations/c1/attachments/img1" alt="shot.png" />
      </div>,
    );

    expect(capturedInit?.root).toBe(container.querySelector(".chat-pane-messages"));
    expect(capturedInit?.rootMargin).toBe("600px 0px");
  });

  it("clears cached fallback on error/null read so a later refetch cannot resurrect pre-failure rows", async () => {
    const user = testAuthUser("u-err", "j", "J");
    const origin = "https://im.example";
    useAuthStore.getState().setSession({ access_token: "tok", user }, true);
    setDesktopBootContextForTest({ imOrigin: origin, platform: "darwin-arm64", contextEpoch: 1, readHistory: true });

    let readMode: "ok" | "fail" | "hang" = "ok";
    let retainedIds = ["m1"];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const p = String(input);
      if (p.endsWith("/state")) {
        return Response.json({
          generation: "g1", user_id: user.id, im_origin: origin, bytes: 512,
          conversations: [{
            conversation_id: "c1", title: "Chat", role: "member", revision: 0, suspended: false,
            message_ids: [...retainedIds], topics: [],
          }],
        });
      }
      if (p.endsWith("/read")) {
        if (readMode === "ok") {
          return Response.json({
            generation: "g1", topics: [],
            messages: [{ id: "m1", root_id: null, author: "J", text: "Old", created_at: "2026-12-24T01:00:00Z", position: 1 }],
          });
        }
        if (readMode === "fail") {
          return new Response("host error", { status: 500 });
        }
        return new Promise<Response>(() => {});
      }
      if (p.endsWith("/write")) {
        const body = JSON.parse(String(init?.body));
        if (body.action === "read") retainedIds = [...new Set([...retainedIds, ...body.messages.map((m: { id: string }) => m.id)])];
        return Response.json({ generation: "g1", bytes: 1024 });
      }
      if (p.endsWith("/read-history/reconcile")) {
        const body = JSON.parse(String(init?.body));
        return Response.json({
          access: "member", dissolved_at: null, execution_cleanup_revision: 0,
          items: body.message_ids.map((id: string) => ({
            id, message: { id, root_id: null, author: "J", text: `Body ${id}`, created_at: "2026-12-24T02:00:00Z", position: 2 },
          })),
        });
      }
      return Response.json({ items: [] });
    });

    function Probe() {
      const page = useDesktopHistoryPage("c1", null, true);
      const { session } = useDesktopHistory();
      return (
        <div>
          <span data-testid="rows">{page ? page.messages.map((m) => m.id).join(",") : "NONE"}</span>
          <button
            type="button"
            data-testid="grow"
            onClick={() => { void session?.seen("c1", "Chat", ["m2"], session.visitGeneration("c1")); }}
          >
            grow
          </button>
          <button
            type="button"
            data-testid="grow2"
            onClick={() => { void session?.seen("c1", "Chat", ["m3"], session.visitGeneration("c1")); }}
          >
            grow2
          </button>
        </div>
      );
    }

    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <DesktopHistoryProvider>
          <Probe />
        </DesktopHistoryProvider>
      </QueryClientProvider>,
    );

    await vi.waitFor(() => expect(screen.getByTestId("rows")).toHaveTextContent("m1"));

    // Next read fails -> must settle to NONE and clear lastLoadedRef.
    readMode = "fail";
    await act(async () => { screen.getByTestId("grow").click(); });
    await vi.waitFor(() => expect(screen.getByTestId("rows")).toHaveTextContent("NONE"));

    // Subsequent in-flight read must NOT resurrect pre-failure "m1"!
    readMode = "hang";
    await act(async () => { screen.getByTestId("grow2").click(); });
    await vi.waitFor(() => expect(retainedIds).toContain("m3"));
    expect(screen.getByTestId("rows")).toHaveTextContent("NONE");
  });
});
