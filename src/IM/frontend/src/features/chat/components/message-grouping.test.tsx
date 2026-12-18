import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Message } from "../chat-types";
import { MessageFrame } from "./message-frame";
import { shouldGroupWithPreviousMessage } from "./message-grouping";

function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: "m1",
    conversation_id: "c1",
    sender: { type: "user", id: "u1", display_name: "Alice" },
    sender_user_id: "u1",
    sender_type: "user",
    content: "hello",
    attachments: [],
    delivery_status: "sent",
    created_at: "2026-06-15T10:00:00.000Z",
    permission_requests: [],
    ...overrides,
  };
}

describe("consecutive same-sender message grouping", () => {
  it("groups consecutive messages from the same sender within 5 minutes and breaks on boundaries", () => {
    const first = { kind: "live" as const, message: makeMessage({ id: "m1", created_at: "2026-06-15T10:00:00.000Z" }) };
    const second = { kind: "live" as const, message: makeMessage({ id: "m2", created_at: "2026-06-15T10:04:59.000Z" }) };
    const tooLate = { kind: "live" as const, message: makeMessage({ id: "m3", created_at: "2026-06-15T10:05:01.000Z" }) };
    const otherSender = {
      kind: "live" as const,
      message: makeMessage({
        id: "m4",
        sender: { type: "user", id: "u2", display_name: "Bob" },
        sender_user_id: "u2",
        created_at: "2026-06-15T10:01:00.000Z",
      }),
    };
    const delegated = {
      kind: "live" as const,
      message: makeMessage({
        id: "m5",
        pa_agent_id: "pa-1",
        created_at: "2026-06-15T10:01:00.000Z",
      }),
    };
    const systemMsg = {
      kind: "live" as const,
      message: makeMessage({
        id: "m6",
        sender_type: "system",
        sender: { type: "system", id: "sys", display_name: "System" },
        created_at: "2026-06-15T10:01:00.000Z",
      }),
    };

    const externalShadow = {
      kind: "live" as const,
      message: makeMessage({
        id: "m7",
        sender: { type: "user", id: "u1", display_name: "Feishu Visitor", avatar_id: "external:feishu:visitor" },
        sender_user_id: "u1",
        created_at: "2026-06-15T10:01:00.000Z",
      }),
    };

    expect(shouldGroupWithPreviousMessage(null, first, false)).toBe(false);
    expect(shouldGroupWithPreviousMessage(first, second, false)).toBe(true);
    expect(shouldGroupWithPreviousMessage(first, second, true)).toBe(false);
    expect(shouldGroupWithPreviousMessage(first, tooLate, false)).toBe(false);
    expect(shouldGroupWithPreviousMessage(first, otherSender, false)).toBe(false);
    expect(shouldGroupWithPreviousMessage(first, delegated, false)).toBe(false);
    expect(shouldGroupWithPreviousMessage(first, systemMsg, false)).toBe(false);
    expect(shouldGroupWithPreviousMessage(first, externalShadow, false)).toBe(false);

    // Offline/Desktop history entries must not merge different external shadow authors sharing sender_user_id
    const histA = {
      kind: "history" as const,
      message: { id: "h1", root_id: null, author: "Lin", sender_type: "user" as const, sender_user_id: "u1", text: "hi", created_at: "2026-06-15T10:00:00.000Z", position: 1 },
    };
    const histB = {
      kind: "history" as const,
      message: { id: "h2", root_id: null, author: "Alex", sender_type: "user" as const, sender_user_id: "u1", text: "yo", created_at: "2026-06-15T10:01:00.000Z", position: 2 },
    };
    const histA2 = {
      kind: "history" as const,
      message: { id: "h3", root_id: null, author: "Lin", sender_type: "user" as const, sender_user_id: "u1", text: "again", created_at: "2026-06-15T10:02:00.000Z", position: 3 },
    };
    expect(shouldGroupWithPreviousMessage(histA, histB, false)).toBe(false);
    expect(shouldGroupWithPreviousMessage(histA, histA2, false)).toBe(true);
  });

  it("collapses repeated avatar and sender header in Thread and Main Chat MessageFrame when grouped", () => {
    const msg = makeMessage({ id: "m2", created_at: "2026-06-15T10:01:00.000Z" });
    const { container, rerender } = render(
      <MessageFrame
        thread
        grouped
        message={msg}
        avatar={<span data-testid="avatar">A</span>}
        sender={<strong>Alice</strong>}
      >
        <div>Reply body</div>
      </MessageFrame>,
    );

    expect(screen.queryByTestId("avatar")).toBeNull();
    expect(screen.queryByText("Alice")).toBeNull();
    expect(container.querySelector(".chat-thread-message--grouped")).toBeTruthy();
    expect(container.querySelector(".chat-thread-avatar-spacer")).toBeTruthy();
    expect(screen.getByText("Reply body")).toBeTruthy();

    rerender(
      <MessageFrame
        grouped
        message={msg}
        avatar={<span data-testid="avatar">A</span>}
        sender={<span className="chat-bubble-sender">Alice</span>}
      >
        <div>Main body</div>
      </MessageFrame>,
    );

    expect(screen.queryByTestId("avatar")).toBeNull();
    expect(container.querySelector(".chat-bubble-sender")).toBeNull();
    expect(container.querySelector(".chat-bubble--grouped")).toBeTruthy();
    expect(container.querySelector(".chat-bubble-avatar-spacer")).toBeTruthy();
    expect(screen.getByText("Main body")).toBeTruthy();
  });
});
