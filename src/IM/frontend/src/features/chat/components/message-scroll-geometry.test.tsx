import fs from "node:fs";
import path from "node:path";
import { useRef } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setDesktopBootContextForTest } from "../../../desktop/desktop-context";
import { testAuthUser } from "../../../test/auth-user";
import { useAuthStore } from "../../auth/auth-store";
import { DesktopHistoryProvider, useDesktopHistory, useDesktopHistoryPage } from "../desktop-history-view";
import {
  captureViewportReadingAnchor,
  historyAnchorAt,
  restoredScrollTop,
  viewportReadingAnchorDelta,
} from "./message-scroll-geometry";

function makeScroller(
  scrollTop: number,
  scrollHeight: number,
  rows: Array<{ id: string; offsetTop: number; offsetHeight: number }>,
) {
  const scroller = document.createElement("div");
  Object.defineProperty(scroller, "scrollTop", { configurable: true, value: scrollTop });
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: scrollHeight });
  const elements = rows.map((row) => {
    const el = document.createElement("div");
    el.id = `chat-message-${row.id}`;
    el.dataset.messageId = row.id;
    Object.defineProperty(el, "offsetTop", { configurable: true, writable: true, value: row.offsetTop });
    Object.defineProperty(el, "offsetHeight", { configurable: true, writable: true, value: row.offsetHeight });
    scroller.appendChild(el);
    return el;
  });
  document.body.appendChild(scroller);
  return { scroller, elements };
}

afterEach(() => {
  document.body.innerHTML = "";
  setDesktopBootContextForTest(undefined);
  vi.restoreAllMocks();
  useAuthStore.getState().clear();
});

describe("historyAnchorAt / restoredScrollTop", () => {
  it("anchors inside a tall bottom message and preserves intra-row offset after prepending history", () => {
    const { scroller, elements } = makeScroller(5134, 5820, [
      { id: "m1", offsetTop: 20, offsetHeight: 120 },
      { id: "m2", offsetTop: 4800, offsetHeight: 180 },
      { id: "m65", offsetTop: 5000, offsetHeight: 803 },
    ]);

    const anchor = historyAnchorAt(scroller, 1);
    expect(anchor).toEqual({
      messageId: "m65",
      scrollTop: 5134,
      scrollHeight: 5820,
      offsetWithinAnchor: 134,
      epoch: 1,
    });

    // Prepending 1500px of older messages shifts every row down by +1500px.
    for (const el of elements) {
      Object.defineProperty(el, "offsetTop", { configurable: true, value: el.offsetTop + 1500 });
    }
    expect(restoredScrollTop(scroller, anchor!)).toBe(6634);
  });

  it("falls back to the last positioned row rather than nodes[0] when scrollTop is past every row top", () => {
    const { scroller } = makeScroller(900, 1200, [
      { id: "m1", offsetTop: 20, offsetHeight: 0 },
      { id: "m2", offsetTop: 300, offsetHeight: 0 },
      { id: "m3", offsetTop: 650, offsetHeight: 0 },
    ]);

    const anchor = historyAnchorAt(scroller, 2);
    expect(anchor?.messageId).toBe("m3");
    expect(anchor?.offsetWithinAnchor).toBe(0);
  });

  it("captures the viewport-midpoint browsing anchor and computes exact delta when above-viewport content resizes", () => {
    const scroller = document.createElement("div");
    vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue({
      top: 100, bottom: 700, left: 0, right: 500, width: 500, height: 600, x: 0, y: 100, toJSON() {},
    });
    const makeRow = (id: string, top: number, height: number) => {
      const el = document.createElement("div");
      el.dataset.messageId = id;
      let curTop = top;
      vi.spyOn(el, "getBoundingClientRect").mockImplementation(() => ({
        top: curTop, bottom: curTop + height, left: 0, right: 500, width: 500, height, x: 0, y: curTop, toJSON() {},
      }));
      scroller.appendChild(el);
      return { el, shift: (dy: number) => { curTop += dy; } };
    };
    makeRow("m1", 110, 100);
    const mid = makeRow("m2", 340, 120); // center 400 === viewport midY 400
    makeRow("m3", 520, 120);
    document.body.appendChild(scroller);

    const anchor = captureViewportReadingAnchor(scroller);
    expect(anchor?.element).toBe(mid.el);
    expect(anchor?.top).toBe(240);

    // An image above m2 expands by +386px, pushing m2 down by +386px.
    mid.shift(386);
    expect(viewportReadingAnchorDelta(scroller, anchor)).toBe(386);

    // Sub-pixel jitter (<= 1px) is ignored.
    mid.shift(-385.5);
    expect(viewportReadingAnchorDelta(scroller, anchor)).toBe(0);
  });
});

describe("chat bubble CSS WebKit scroll stability", () => {
  it("does not apply content-visibility: auto to .chat-bubble (prevents WebKit 96px collapse jumps)", () => {
    const cssPath = path.resolve(import.meta.dirname, "../../../styles/global.css");
    const css = fs.readFileSync(cssPath, "utf8");
    expect(css).not.toMatch(/\.chat-bubble[^{]*\{[^}]*content-visibility\s*:\s*auto/s);
  });
});

describe("useDesktopHistoryPage stability and scope isolation", () => {
  const user = testAuthUser("u-scroll", "j", "J");
  const origin = "https://im.example";

  function Probe({ chatId, rootId, enabled = true, onRender }: {
    chatId: string;
    rootId: string | null;
    enabled?: boolean;
    onRender: (ids: string[] | null) => void;
  }) {
    const page = useDesktopHistoryPage(chatId, rootId, enabled);
    const { session } = useDesktopHistory();
    const seenSeqRef = useRef(0);
    onRender(page ? page.messages.map((m) => m.id) : null);
    return (
      <div>
        <span data-testid="rows">{page ? page.messages.map((m) => m.id).join(",") : "NONE"}</span>
        <button
          type="button"
          data-testid="save-seen"
          onClick={() => {
            seenSeqRef.current += 1;
            void session?.seen(chatId, "Chat", [`m_live_${seenSeqRef.current}`], session.visitGeneration(chatId));
          }}
        >
          save
        </button>
        <button
          type="button"
          data-testid="forget-m1"
          onClick={() => { void session?.invalidate({ action: "forget", conversation_id: chatId, message_id: "m1" }); }}
        >
          forget
        </button>
      </div>
    );
  }

  it("keeps retained rows mounted across in-flight message_ids updates, prunes forgotten IDs, and isolates scopes", async () => {
    useAuthStore.getState().setSession({ access_token: "tok", user }, true);
    setDesktopBootContextForTest({ imOrigin: origin, platform: "darwin-arm64", contextEpoch: 1, readHistory: true });

    let generation = "g1";
    let retainedIds = ["m1", "m2"];
    let evictIdOnNextRead: string | null = null;
    const pendingReads: Array<(ids?: string[]) => void> = [];
    const makeRows = (ids: string[]) => ids.map((id, i) => ({
      id, root_id: null, author: "J", text: `Body ${id}`, created_at: `2026-12-24T01:0${i}:00Z`, position: i + 1,
    }));

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const pathStr = String(input);
      if (pathStr.endsWith("/state")) {
        return Response.json({
          generation, user_id: user.id, im_origin: origin, bytes: 1024,
          conversations: [{
            conversation_id: "c1", title: "Chat", role: "member", revision: 0, suspended: false,
            message_ids: [...retainedIds], topics: [],
          }],
        });
      }
      if (pathStr.endsWith("/read")) {
        const snapshotIds = [...retainedIds];
        return new Promise<Response>((resolve) => {
          pendingReads.push((overrideIds) => resolve(Response.json({
            generation, messages: makeRows(overrideIds ?? snapshotIds), topics: [],
          })));
        });
      }
      if (pathStr.endsWith("/write")) {
        const body = JSON.parse(String(init?.body));
        if (body.action === "read") {
          retainedIds = [...new Set([...retainedIds, ...body.messages.map((m: { id: string }) => m.id)])];
          if (evictIdOnNextRead) {
            retainedIds = retainedIds.filter((id) => id !== evictIdOnNextRead);
            evictIdOnNextRead = null;
          }
        } else if (body.action === "forget" && body.message_id) {
          retainedIds = retainedIds.filter((id) => id !== body.message_id);
        }
        return Response.json({ generation, bytes: 2048 });
      }
      if (pathStr.endsWith("/read-history/reconcile")) {
        const body = JSON.parse(String(init?.body));
        return Response.json({
          access: "member", dissolved_at: null, execution_cleanup_revision: 0,
          items: body.message_ids.map((id: string) => ({
            id, message: { id, root_id: null, author: "J", text: `Body ${id}`, created_at: "2026-12-24T02:00:00Z", position: 10 },
          })),
        });
      }
      return Response.json({ items: [] });
    });

    const observed: Array<string[] | null> = [];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <DesktopHistoryProvider>
          <Probe chatId="c1" rootId={null} onRender={(ids) => observed.push(ids)} />
        </DesktopHistoryProvider>
      </QueryClientProvider>,
    );

    // Resolve initial read -> ["m1", "m2"]
    await vi.waitFor(() => expect(pendingReads.length).toBeGreaterThanOrEqual(1));
    await act(async () => { pendingReads.shift()!(["m1", "m2"]); });
    await vi.waitFor(() => expect(screen.getByTestId("rows")).toHaveTextContent("m1,m2"));

    // Clear observed after hydration, then trigger two back-to-back session.seen() writes while reads stay in flight!
    observed.length = 0;
    await act(async () => { screen.getByTestId("save-seen").click(); });
    await vi.waitFor(() => expect(pendingReads.length).toBeGreaterThanOrEqual(1));
    // Trigger a second scope.message_ids growth while the first read is still pending.
    retainedIds = [...retainedIds, "m_live_2"];
    await act(async () => { screen.getByTestId("save-seen").click(); });
    // Must NEVER flash null/empty across either in-flight queryKey transition!
    expect(observed.every((ids) => ids !== null && ids.includes("m1") && ids.includes("m2"))).toBe(true);
    expect(screen.getByTestId("rows")).toHaveTextContent("m1,m2");

    // If the host evicts m1 while available stays true, fallback prunes m1 synchronously before the read finishes.
    evictIdOnNextRead = "m1";
    await act(async () => { screen.getByTestId("save-seen").click(); });
    await vi.waitFor(() => expect(screen.getByTestId("rows")).toHaveTextContent("m2"));
    expect(screen.getByTestId("rows").textContent).not.toContain("m1");

    // Explicit invalidation clears cached fallback immediately (privacy fence) until fresh read resolves.
    await act(async () => { screen.getByTestId("forget-m1").click(); });
    await vi.waitFor(() => expect(screen.getByTestId("rows")).toHaveTextContent("NONE"));
    await act(async () => {
      while (pendingReads.length) pendingReads.shift()!(["m2"]);
    });
    await vi.waitFor(() => expect(screen.getByTestId("rows")).toHaveTextContent("m2"));

    // Switching to another thread or conversation must immediately return null (zero cross-scope leak).
    rerender(
      <QueryClientProvider client={client}>
        <DesktopHistoryProvider>
          <Probe chatId="c1" rootId="root-other" onRender={(ids) => observed.push(ids)} />
        </DesktopHistoryProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("rows")).toHaveTextContent("NONE");
  });
});
