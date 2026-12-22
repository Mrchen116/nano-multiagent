import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../../../i18n";
import { testConversation } from "../../../test/chat-records";
import type { Actor, Conversation, Message } from "../chat-types";

const avatarRenderIds: string[] = [];
const avatarSlotRenderIds: string[] = [];

vi.mock("./avatar", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./avatar")>();
  return {
    ...actual,
    Avatar: (props: Parameters<typeof actual.Avatar>[0]) => {
      avatarRenderIds.push(props.id);
      return <actual.Avatar {...props} />;
    },
  };
});

vi.mock("./avatar-blob-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./avatar-blob-store")>();
  return {
    ...actual,
    useUserAvatarUrl: (userId: string | undefined, version: string | null | undefined) => {
      if (userId) avatarSlotRenderIds.push(userId);
      return actual.useUserAvatarUrl(userId, version);
    },
  };
});

import { Avatar, AvatarIdentities } from "./avatar";
import { pane } from "./message-pane-test-fixture";

function makeGroupConversation(participants: Actor[]): Conversation {
  return testConversation("grp-perf", "Perf Group", "u-self", {
    type: "group",
    direct_kind: null,
    participants,
    participant_ids: participants.map((actor) => actor.user_id ?? actor.id),
  });
}

function makeMessage(
  id: string,
  sender: Actor,
  isoTime: string,
  extra: Partial<Message> = {},
): Message {
  return {
    id,
    conversation_id: "grp-perf",
    sender,
    sender_user_id: sender.user_id ?? sender.id,
    sender_type: sender.type,
    content: `message ${id}`,
    attachments: [],
    permission_requests: [],
    delivery_status: "completed",
    created_at: isoTime,
    ...extra,
  };
}

function isoAtMinute(baseIso: string, offsetMinutes: number): string {
  return new Date(Date.parse(baseIso) + offsetMinutes * 60_000).toISOString();
}

function countById(ids: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  return counts;
}

describe("chat message list render performance regressions", () => {
  beforeEach(() => {
    avatarRenderIds.length = 0;
    avatarSlotRenderIds.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("does not re-render unchanged MessageBubbles on history prepend or tail append", () => {
    const existingSenders: Actor[] = Array.from({ length: 50 }, (_, i) => ({
      type: "user",
      id: `u-${i}`,
      user_id: `u-${i}`,
      display_name: `User ${i}`,
    }));
    const olderSenders: Actor[] = Array.from({ length: 10 }, (_, i) => ({
      type: "user",
      id: `old-${i}`,
      user_id: `old-${i}`,
      display_name: `Older ${i}`,
    }));
    const appendedSender: Actor = {
      type: "user",
      id: "u-new",
      user_id: "u-new",
      display_name: "Newcomer",
    };

    const conversation = makeGroupConversation([
      ...existingSenders,
      ...olderSenders,
      appendedSender,
    ]);
    const baseMessages = existingSenders.map((sender, i) =>
      makeMessage(`m-${i}`, sender, isoAtMinute("2026-12-01T10:00:00.000Z", i)),
    );
    const olderMessages = olderSenders.map((sender, i) =>
      makeMessage(`old-${i}`, sender, isoAtMinute("2026-12-01T09:00:00.000Z", i)),
    );
    const appendedMessage = makeMessage(
      "m-new",
      appendedSender,
      "2026-12-01T12:00:00.000Z",
    );

    const { rerender } = render(
      <MemoryRouter>{pane(conversation, { messages: baseMessages, selfUserId: "u-self" })}</MemoryRouter>,
    );
    expect(countById(avatarRenderIds).size).toBe(50);

    avatarRenderIds.length = 0;
    rerender(
      <MemoryRouter>
        {pane(conversation, { messages: [...olderMessages, ...baseMessages], selfUserId: "u-self" })}
      </MemoryRouter>,
    );
    const prependCounts = countById(avatarRenderIds);
    for (let i = 0; i < 50; i += 1) {
      expect(prependCounts.get(`u-${i}`) ?? 0).toBe(0);
    }
    for (let i = 0; i < 10; i += 1) {
      expect(prependCounts.get(`old-${i}`)).toBe(1);
    }

    avatarRenderIds.length = 0;
    rerender(
      <MemoryRouter>
        {pane(conversation, {
          messages: [...olderMessages, ...baseMessages, appendedMessage],
          selfUserId: "u-self",
        })}
      </MemoryRouter>,
    );
    const appendCounts = countById(avatarRenderIds);
    for (let i = 0; i < 50; i += 1) {
      expect(appendCounts.get(`u-${i}`) ?? 0).toBe(0);
    }
    for (let i = 0; i < 10; i += 1) {
      expect(appendCounts.get(`old-${i}`) ?? 0).toBe(0);
    }
    expect(appendCounts.get("u-new")).toBe(1);
  });

  it("updates an expanded ReplyProcessRow when prepended history makes its predecessor available without re-rendering other bubbles", () => {
    const existingSenders: Actor[] = Array.from({ length: 20 }, (_, i) => ({
      type: i === 10 ? "agent" : "user",
      id: `u-${i}`,
      user_id: `u-${i}`,
      display_name: `Member ${i}`,
    }));
    const olderSender: Actor = {
      type: "user",
      id: "old-sender",
      user_id: "old-sender",
      display_name: "Older Sender",
    };
    const conversation = makeGroupConversation([...existingSenders, olderSender]);
    const baseMessages = existingSenders.map((sender, i) =>
      makeMessage(
        `m-${i}`,
        sender,
        isoAtMinute("2026-12-01T10:00:00.000Z", i),
        i === 10
          ? {
              reply_process: [
                {
                  item_id: "rp-1",
                  kind: "revalidation",
                  run_id: "run-1",
                  seq: 1,
                  status: "completed",
                  source_messages: [],
                  predecessor_message_id: "old-9",
                },
              ],
            }
          : {},
      ),
    );
    const olderMessage = makeMessage("old-9", olderSender, "2026-12-01T09:00:00.000Z");

    const { container, rerender } = render(
      <MemoryRouter>{pane(conversation, { messages: baseMessages, selfUserId: "u-self" })}</MemoryRouter>,
    );
    const toggle = container.querySelector<HTMLButtonElement>(".chat-tool-calls-toggle");
    expect(toggle).not.toBeNull();
    fireEvent.click(toggle!);
    expect(screen.getByText(/查看上一段处理.*消息不可用/)).toBeInTheDocument();

    avatarRenderIds.length = 0;
    rerender(
      <MemoryRouter>
        {pane(conversation, { messages: [olderMessage, ...baseMessages], selfUserId: "u-self" })}
      </MemoryRouter>,
    );

    expect(screen.getByRole("button", { name: /查看上一段处理/ })).toBeInTheDocument();
    const counts = countById(avatarRenderIds);
    for (let i = 0; i < 20; i += 1) {
      expect(counts.get(`u-${i}`) ?? 0).toBe(0);
    }
  });

  it("updates AvatarIdentities in place and notifies only changed avatar subscribers once", () => {
    const alice: Actor = { type: "user", id: "u-alice", user_id: "u-alice", display_name: "Alice" };
    const bob: Actor = { type: "user", id: "u-bob", user_id: "u-bob", display_name: "Bob" };
    const carol: Actor = { type: "user", id: "u-carol", user_id: "u-carol", display_name: "Carol" };
    // Memoize children so assertions observe IdentityDirectory notifications rather than parent JSX churn.
    const TrackedAvatars = React.memo(function TrackedAvatars() {
      return (
        <>
          <Avatar id="u-alice" />
          <Avatar id="u-bob" />
        </>
      );
    });

    const { rerender } = render(
      <AvatarIdentities source="history" actors={[alice, bob]}>
        <TrackedAvatars />
      </AvatarIdentities>,
    );
    avatarSlotRenderIds.length = 0;

    // Fresh array with unchanged existing actors + one new actor: no notification on existing slots.
    rerender(
      <AvatarIdentities source="history" actors={[alice, bob, carol]}>
        <TrackedAvatars />
      </AvatarIdentities>,
    );
    expect(avatarSlotRenderIds).toEqual([]);

    // Updating one actor notifies only that actor once (no delete + add double flush).
    rerender(
      <AvatarIdentities source="history" actors={[{ ...alice, display_name: "Alice Updated" }, bob, carol]}>
        <TrackedAvatars />
      </AvatarIdentities>,
    );
    expect(avatarSlotRenderIds).toEqual(["u-alice"]);
  });

  it("does not flush sibling avatars when MessagePane appends messages with unchanged actor data", () => {
    const alice: Actor = { type: "user", id: "u-alice", user_id: "u-alice", display_name: "Alice" };
    const bob: Actor = { type: "user", id: "u-bob", user_id: "u-bob", display_name: "Bob" };
    const conversation = makeGroupConversation([alice, bob]);
    const initialMessages = [
      makeMessage("m-1", alice, "2026-12-01T10:00:00.000Z"),
      makeMessage("m-2", bob, "2026-12-01T10:01:00.000Z"),
    ];
    const SiblingAvatars = React.memo(function SiblingAvatars() {
      return (
        <>
          <Avatar id="u-alice" />
          <Avatar id="u-bob" />
        </>
      );
    });
    const view = (messages: Message[]) => (
      <MemoryRouter>
        <AvatarIdentities source="names" actors={[alice, bob]}>
          <SiblingAvatars />
          {pane(conversation, { messages, selfUserId: "u-self" })}
        </AvatarIdentities>
      </MemoryRouter>
    );

    const { rerender } = render(view(initialMessages));
    avatarSlotRenderIds.length = 0;

    // Appending a message with a cloned sender object whose fields match Alice must not notify avatars.
    const appendedSame = makeMessage("m-3", { ...alice }, "2026-12-01T10:05:00.000Z");
    rerender(view([...initialMessages, appendedSame]));
    expect(countById(avatarSlotRenderIds).get("u-bob") ?? 0).toBe(0);
    // Only the newly appended message's own AvatarFaceSlot mounts once; sibling and existing avatars stay idle.
    expect(countById(avatarSlotRenderIds).get("u-alice")).toBe(1);

    // Non-participant sender: changing Guest's name in a newer message updates in place without touching Alice/Bob.
    // Total u-guest renders = 3 (m-5 initial render before useLayoutEffect + single in-place update for m-4 and m-5),
    // rather than 5 under delete+add double notification.
    const guestV1: Actor = { type: "user", id: "u-guest", user_id: "u-guest", display_name: "Guest v1" };
    const guestMsg1 = makeMessage("m-4", guestV1, "2026-12-01T10:06:00.000Z");
    rerender(view([...initialMessages, appendedSame, guestMsg1]));
    avatarSlotRenderIds.length = 0;
    rerender(
      view([
        ...initialMessages,
        appendedSame,
        guestMsg1,
        makeMessage("m-5", { ...guestV1, display_name: "Guest v2" }, "2026-12-01T10:07:00.000Z"),
      ]),
    );
    expect(countById(avatarSlotRenderIds).get("u-bob") ?? 0).toBe(0);
    expect(countById(avatarSlotRenderIds).get("u-alice") ?? 0).toBe(0);
    expect(countById(avatarSlotRenderIds).get("u-guest")).toBe(3);
  });

  it("reserves MarkdownCodeBlock height via a shared batched ResizeObserver without synchronous mount reads", () => {
    const callbacks = new Map<FakeResizeObserver, ResizeObserverCallback>();
    const preObservers = new Set<FakeResizeObserver>();
    const observed: Array<{ target: Element; options?: ResizeObserverOptions }> = [];
    const unobserved: Element[] = [];

    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        callbacks.set(this, cb);
      }
      observe(target: Element, options?: ResizeObserverOptions) {
        if (target.tagName === "PRE") {
          preObservers.add(this);
          observed.push({ target, options });
        }
      }
      unobserve(target: Element) {
        if (target.tagName === "PRE") unobserved.push(target);
      }
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);

    const agent: Actor = { type: "agent", id: "a-code", display_name: "Coder" };
    const conversation = makeGroupConversation([agent]);
    const messages = [0, 1, 2].map((i) =>
      makeMessage(`code-${i}`, agent, isoAtMinute("2026-12-01T10:00:00.000Z", i), {
        content: `\`\`\`ts\nconst n = ${i};\n\`\`\``,
      }),
    );

    const origRect = HTMLElement.prototype.getBoundingClientRect;
    let mountRectCalls = 0;
    HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
      if (this.tagName === "PRE") mountRectCalls += 1;
      return origRect.call(this);
    };

    try {
      const { container, unmount } = render(
        <MemoryRouter>{pane(conversation, { messages, selfUserId: "u-self" })}</MemoryRouter>,
      );
      expect(mountRectCalls).toBe(0);
      expect(preObservers.size).toBe(1);
      const codeObserver = Array.from(preObservers)[0]!;
      const codeCallback = callbacks.get(codeObserver)!;
      expect(observed).toHaveLength(3);
      for (const entry of observed) {
        expect(entry.options).toEqual({ box: "border-box" });
      }

      const wrappers = Array.from(container.querySelectorAll<HTMLDivElement>(".im-code-block"));
      const pres = Array.from(container.querySelectorAll<HTMLPreElement>(".im-code-block pre"));
      expect(wrappers).toHaveLength(3);

      // Fallback path without borderBoxSize must finish all reads before any style writes.
      const ioOrder: string[] = [];
      const fallbackHeights = [110, 220, 330];
      pres.forEach((pre, index) => {
        pre.getBoundingClientRect = () => {
          ioOrder.push(`read:${index}`);
          return { height: fallbackHeights[index] } as DOMRect;
        };
      });
      wrappers.forEach((wrapper, index) => {
        const origStyle = wrapper.style;
        let current = origStyle.minBlockSize;
        const proxy = new Proxy(origStyle, {
          get(target, prop) {
            if (prop === "minBlockSize") return current;
            const value = Reflect.get(target, prop, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
          set(target, prop, value) {
            if (prop === "minBlockSize") {
              ioOrder.push(`write:${index}`);
              current = String(value);
            }
            return Reflect.set(target, prop, value, target);
          },
        });
        Object.defineProperty(wrapper, "style", { configurable: true, get: () => proxy });
      });

      act(() => {
        codeCallback(
          pres.map((target) => ({ target }) as unknown as ResizeObserverEntry),
          codeObserver as unknown as ResizeObserver,
        );
      });
      expect(ioOrder).toEqual(["read:0", "read:1", "read:2", "write:0", "write:1", "write:2"]);
      expect(wrappers.map((w) => w.style.minBlockSize)).toEqual(["110px", "220px", "330px"]);

      // borderBoxSize path updates reserved height without calling getBoundingClientRect.
      ioOrder.length = 0;
      act(() => {
        codeCallback(
          pres.map((target, index) => ({
            target,
            borderBoxSize: [{ blockSize: 150 + index * 20, inlineSize: 400 }],
          })) as unknown as ResizeObserverEntry[],
          codeObserver as unknown as ResizeObserver,
        );
      });
      expect(ioOrder).toEqual(["write:0", "write:1", "write:2"]);
      expect(wrappers.map((w) => w.style.minBlockSize)).toEqual(["150px", "170px", "190px"]);

      unmount();
      expect(unobserved).toEqual(pres);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = origRect;
    }
  });

  it("unmounts MarkdownCodeBlock cleanly when ResizeObserver omits unobserve", () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const agent: Actor = { type: "agent", id: "a-code", display_name: "Coder" };
    const conversation = makeGroupConversation([agent]);
    const messages = [makeMessage("code-only", agent, "2026-12-01T10:00:00.000Z", { content: "```js\n1\n```" })];
    const { unmount } = render(
      <MemoryRouter>{pane(conversation, { messages, selfUserId: "u-self" })}</MemoryRouter>,
    );
    expect(() => unmount()).not.toThrow();
  });
});
