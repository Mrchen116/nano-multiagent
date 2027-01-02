import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DesktopHistoryWrite, DesktopReply } from "@nano/product-contracts/desktop-http";
import { desktopHistoryApi } from "../../desktop/desktop-api";
import { setDesktopBootContextForTest } from "../../desktop/desktop-context";
import { testAuthUser } from "../../test/auth-user";
import { useAuthStore } from "../auth/auth-store";
import { DesktopHistorySession } from "./desktop-history-session";
import { DesktopHistoryProvider, useCaptureDesktopText, useDesktopHistory } from "./desktop-history-view";

vi.mock("../../realtime/user-stream", () => ({ subscribeUserStream: () => () => {} }));

const user = testAuthUser("reader", "alice", "Alice");
const origin = "https://im.example";
const bounds = new DOMRect(0, 0, 100, 20);

type Directory = DesktopReply<"readHistoryState">;

function createMockHostStore(initial?: Directory) {
  let directory: Directory = initial ?? {
    generation: "g0",
    user_id: user.id,
    im_origin: origin,
    bytes: 0,
    conversations: [],
  };
  let genSeq = 0;

  const stateSpy = vi.spyOn(desktopHistoryApi, "state").mockImplementation(async () => ({
    ...directory,
    conversations: directory.conversations.map(c => ({
      ...c,
      message_ids: [...c.message_ids],
      topics: [...c.topics],
    })),
  }));

  const writeSpy = vi.spyOn(desktopHistoryApi, "write").mockImplementation(async (change: DesktopHistoryWrite) => {
    if (change.action === "read") {
      const existingIdx = directory.conversations.findIndex(c => c.conversation_id === change.conversation_id);
      const existing = existingIdx >= 0 ? directory.conversations[existingIdx] : undefined;
      const ids = Array.from(new Set([...(existing?.message_ids ?? []), ...change.messages.map(m => m.id)]));
      const updated = {
        conversation_id: change.conversation_id,
        title: change.title,
        role: change.role,
        revision: change.revision,
        suspended: false,
        message_ids: ids,
        topics: existing?.topics ?? [],
      };
      const others = directory.conversations.filter(c => c.conversation_id !== change.conversation_id);
      directory = {
        ...directory,
        bytes: (others.length + 1) * 4096,
        conversations: [updated, ...others],
      };
    } else if (change.action === "touch") {
      const existing = directory.conversations.find(c => c.conversation_id === change.conversation_id);
      if (existing) {
        const others = directory.conversations.filter(c => c.conversation_id !== change.conversation_id);
        directory = { ...directory, conversations: [existing, ...others] };
      }
    } else if (change.action === "forget") {
      genSeq += 1;
      const nextGen = `g${genSeq}`;
      if (change.message_id) {
        directory = {
          ...directory,
          generation: nextGen,
          conversations: directory.conversations
            .map(c => c.conversation_id === change.conversation_id
              ? { ...c, message_ids: c.message_ids.filter(id => id !== change.message_id) }
              : c)
            .filter(c => c.message_ids.length > 0),
        };
      } else {
        directory = {
          ...directory,
          generation: nextGen,
          conversations: directory.conversations.filter(c => c.conversation_id !== change.conversation_id),
        };
      }
      directory = { ...directory, bytes: directory.conversations.length * 4096 };
    } else if (change.action === "clear") {
      genSeq += 1;
      directory = { ...directory, generation: `g${genSeq}`, bytes: 0, conversations: [] };
    }
    return { generation: directory.generation, bytes: directory.bytes };
  });

  return { stateSpy, writeSpy, getDirectory: () => directory };
}

function stubViewportObserver() {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(document, "createRange").mockReturnValue({
    selectNodeContents: vi.fn(),
    getClientRects: () => [bounds],
  } as unknown as Range);
  const targets = new Map<Element, (visible: boolean) => void>();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {}
    observe(target: Element) {
      targets.set(target, visible => this.callback([{ target, isIntersecting: visible, intersectionRect: bounds }]));
    }
    disconnect() { targets.clear(); }
    unobserve(target: Element) { targets.delete(target); }
  });
  return {
    setVisible(messageId: string, visible: boolean) {
      for (const [el, trigger] of targets) {
        if ((el as HTMLElement).dataset.historyMessage === messageId) trigger(visible);
      }
    },
    hasTarget(messageId: string) {
      return [...targets.keys()].some(el => (el as HTMLElement).dataset.historyMessage === messageId);
    },
  };
}

function verifyReply(id: string, text: string) {
  return Response.json({
    access: "member",
    dissolved_at: null,
    execution_cleanup_revision: 0,
    items: [{
      id,
      message: { id, root_id: null, author: "Alice", text, created_at: "2026-12-27T12:00:00Z", position: 1 },
    }],
  });
}

beforeEach(() => {
  useAuthStore.getState().setSession({ access_token: "token", user }, true);
  setDesktopBootContextForTest({ imOrigin: origin, platform: "win32-x64", contextEpoch: 1, readHistory: true });
});

afterEach(() => {
  cleanup();
  setDesktopBootContextForTest(undefined);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useAuthStore.getState().clear();
});

it("deduplicates repeated viewport scroll-out/in cycles for a long online message (1 verify, 1 write)", async () => {
  const { stateSpy, writeSpy } = createMockHostStore();
  const observer = stubViewportObserver();
  const longText = "Long reply paragraph. ".repeat(200);
  const remote = vi.spyOn(globalThis, "fetch").mockImplementation(async () => verifyReply("long-1", longText));

  function Reader() {
    const root = useRef<HTMLDivElement>(null);
    useCaptureDesktopText(root, "c1", "Long Chat");
    return (
      <div ref={root} className="chat-pane-messages">
        <span data-history-chat="c1" data-history-message="long-1">{longText}</span>
      </div>
    );
  }

  const view = render(<DesktopHistoryProvider><Reader /></DesktopHistoryProvider>);
  vi.spyOn(view.container.firstElementChild!, "getBoundingClientRect").mockReturnValue(bounds);
  await waitFor(() => expect(observer.hasTarget("long-1")).toBe(true));

  await act(async () => observer.setVisible("long-1", true));
  await waitFor(() => expect(writeSpy).toHaveBeenCalledTimes(1));

  for (let i = 0; i < 20; i++) {
    await act(async () => observer.setVisible("long-1", false));
    await act(async () => observer.setVisible("long-1", true));
  }

  expect(remote).toHaveBeenCalledTimes(1);
  expect(writeSpy.mock.calls.filter(([c]) => c.action === "read")).toHaveLength(1);
  expect(stateSpy).toHaveBeenCalledTimes(2);
});

it("deduplicates offline local message touches across 20 scroll cycles and skips redundant state refresh on top chat", async () => {
  useAuthStore.setState({ user, hydrated: true, accessToken: null, sessionMode: "offline_cached" });
  const { stateSpy, writeSpy } = createMockHostStore({
    generation: "g0",
    user_id: user.id,
    im_origin: origin,
    bytes: 8192,
    conversations: [
      { conversation_id: "top", title: "Top", role: "member", revision: 0, suspended: false, message_ids: ["m1"], topics: [] },
      { conversation_id: "older", title: "Older", role: "member", revision: 0, suspended: false, message_ids: ["m2"], topics: [] },
    ],
  });
  const observer = stubViewportObserver();

  function OfflineReader({ chatId, msgId }: { chatId: string; msgId: string }) {
    const root = useRef<HTMLDivElement>(null);
    useCaptureDesktopText(root, chatId, chatId);
    return (
      <div ref={root} className="chat-pane-messages">
        <div data-history-local="" data-history-chat={chatId} data-history-message={msgId}>Cached body</div>
      </div>
    );
  }

  const view = render(<DesktopHistoryProvider><OfflineReader chatId="top" msgId="m1" /></DesktopHistoryProvider>);
  vi.spyOn(view.container.firstElementChild!, "getBoundingClientRect").mockReturnValue(bounds);
  await waitFor(() => expect(observer.hasTarget("m1")).toBe(true));

  await act(async () => observer.setVisible("m1", true));
  await waitFor(() => expect(writeSpy).toHaveBeenCalledTimes(1));

  for (let i = 0; i < 20; i++) {
    await act(async () => observer.setVisible("m1", false));
    await act(async () => observer.setVisible("m1", true));
  }

  expect(writeSpy).toHaveBeenCalledTimes(1);
  expect(writeSpy).toHaveBeenCalledWith(expect.objectContaining({ action: "touch", conversation_id: "top", message_ids: ["m1"] }));
  // Initial start() state() only; touch on top chat with unchanged bytes/generation skips redundant refresh().
  expect(stateSpy).toHaveBeenCalledTimes(1);

  // Touching a non-top conversation DOES refresh state() so directory ordering updates.
  view.rerender(<DesktopHistoryProvider><OfflineReader chatId="older" msgId="m2" /></DesktopHistoryProvider>);
  await waitFor(() => expect(observer.hasTarget("m2")).toBe(true));
  await act(async () => observer.setVisible("m2", true));
  await waitFor(() => expect(stateSpy).toHaveBeenCalledTimes(2));
});

it("does not replay failed off-screen items on recover(), but retries when scrolled back into view", async () => {
  const { writeSpy } = createMockHostStore();
  const observer = stubViewportObserver();
  const remote = vi.spyOn(globalThis, "fetch")
    .mockRejectedValueOnce(new TypeError("Offline"))
    .mockResolvedValueOnce(verifyReply("m1", "Recovered text"));

  let session!: DesktopHistorySession;
  function Reader() {
    const root = useRef<HTMLDivElement>(null);
    session = useDesktopHistory().session!;
    useCaptureDesktopText(root, "c1", "Chat");
    return (
      <div ref={root} className="chat-pane-messages">
        <span data-history-chat="c1" data-history-message="m1">Recovered text</span>
      </div>
    );
  }

  const view = render(<DesktopHistoryProvider><Reader /></DesktopHistoryProvider>);
  vi.spyOn(view.container.firstElementChild!, "getBoundingClientRect").mockReturnValue(bounds);
  await waitFor(() => expect(observer.hasTarget("m1")).toBe(true));

  await act(async () => observer.setVisible("m1", true));
  expect(remote).toHaveBeenCalledTimes(1);

  await act(async () => observer.setVisible("m1", false));
  await act(async () => session.recover());
  expect(remote).toHaveBeenCalledTimes(1);
  expect(writeSpy).not.toHaveBeenCalled();

  await act(async () => observer.setVisible("m1", true));
  await waitFor(() => expect(writeSpy).toHaveBeenCalledTimes(1));
  expect(remote).toHaveBeenCalledTimes(2);

  for (let i = 0; i < 5; i++) {
    await act(async () => observer.setVisible("m1", false));
    await act(async () => observer.setVisible("m1", true));
  }
  expect(remote).toHaveBeenCalledTimes(2);
  expect(writeSpy).toHaveBeenCalledTimes(1);
});

it("syncs content updates, skips re-verify across chat switches, and clears cache on deletion events", async () => {
  const { writeSpy } = createMockHostStore();
  const observer = stubViewportObserver();
  let serverText = "Version 1";
  const remote = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes("/c2/")) return verifyReply("m2", "Other chat text");
    return verifyReply("m1", serverText);
  });

  let session!: DesktopHistorySession;
  function Reader({ chatId, msgId, text }: { chatId: string; msgId: string; text: string }) {
    const root = useRef<HTMLDivElement>(null);
    session = useDesktopHistory().session!;
    useCaptureDesktopText(root, chatId, `Title ${chatId}`);
    return (
      <div ref={root} className="chat-pane-messages">
        <span data-history-chat={chatId} data-history-message={msgId}>{text}</span>
      </div>
    );
  }

  const view = render(<DesktopHistoryProvider><Reader chatId="c1" msgId="m1" text="Version 1" /></DesktopHistoryProvider>);
  vi.spyOn(view.container.firstElementChild!, "getBoundingClientRect").mockReturnValue(bounds);
  await waitFor(() => expect(observer.hasTarget("m1")).toBe(true));

  await act(async () => observer.setVisible("m1", true));
  await waitFor(() => expect(writeSpy).toHaveBeenCalledTimes(1));
  expect(remote).toHaveBeenCalledTimes(1);

  // Content update re-verifies and writes the updated message.
  serverText = "Version 2 edited";
  view.rerender(<DesktopHistoryProvider><Reader chatId="c1" msgId="m1" text="Version 2 edited" /></DesktopHistoryProvider>);
  await waitFor(() => expect(writeSpy).toHaveBeenCalledTimes(2));
  expect(remote).toHaveBeenCalledTimes(2);
  expect(writeSpy).toHaveBeenLastCalledWith(expect.objectContaining({
    action: "read",
    messages: [expect.objectContaining({ id: "m1", text: "Version 2 edited" })],
  }));

  // Switch to c2 (admits m2), then switch back to c1: cached unchanged m1 does not trigger another remote verify.
  view.rerender(<DesktopHistoryProvider><Reader chatId="c2" msgId="m2" text="Other chat text" /></DesktopHistoryProvider>);
  await waitFor(() => expect(observer.hasTarget("m2")).toBe(true));
  await act(async () => observer.setVisible("m2", true));
  await waitFor(() => expect(remote).toHaveBeenCalledTimes(3));

  view.rerender(<DesktopHistoryProvider><Reader chatId="c1" msgId="m1" text="Version 2 edited" /></DesktopHistoryProvider>);
  await waitFor(() => expect(observer.hasTarget("m1")).toBe(true));
  await act(async () => observer.setVisible("m1", true));
  expect(remote).toHaveBeenCalledTimes(3);
  expect(writeSpy.mock.calls.filter(([c]) => c.action === "read")).toHaveLength(3);

  // Deletion events still clear cached entries immediately.
  await act(async () => {
    await session.event({ eventType: "message.discarded", payload: { conversation_id: "c1", message_id: "m1" } });
    await session.event({ eventType: "conversation.deleted", payload: { conversation_id: "c2" } });
  });
  expect(writeSpy).toHaveBeenCalledWith(expect.objectContaining({ action: "forget", conversation_id: "c1", message_id: "m1" }));
  expect(writeSpy).toHaveBeenCalledWith(expect.objectContaining({ action: "forget", conversation_id: "c2" }));
  expect(session.snapshot()?.conversations).toEqual([]);
});
