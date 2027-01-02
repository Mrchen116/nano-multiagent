import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Message } from "../chat-types";
import { findLastReadableMessageId, useMessageReadBoundary } from "./use-message-read-boundary";

function makeMessage(id: string, conversationId: string): Message {
  return {
    id,
    conversation_id: conversationId,
    sender_user_id: "u_other",
    sender_type: "agent",
    sender: {
      id: "agent-1",
      user_id: "u_other",
      type: "agent",
      display_name: "Agent",
    },
    content: `msg ${id}`,
    attachments: [],
    delivery_status: "completed",
    created_at: "2026-12-27T00:00:00Z",
    tool_calls: [],
    token_usage: null,
  } as unknown as Message;
}

function Harness(props: {
  conversationId: string;
  messages: readonly Message[];
  directReadThroughId?: string;
  onReadMessage: (id: string) => void | Promise<boolean | void>;
}) {
  useMessageReadBoundary({
    conversationId: props.conversationId,
    isFollowing: () => true,
    messages: props.messages,
    directReadThroughId: props.directReadThroughId,
    isMobile: false,
    openThreadId: null,
    onReadMessage: props.onReadMessage,
  });
  return null;
}

describe("BUG-E02: useMessageReadBoundary conversation switch isolation", () => {
  it("never posts a stale message id from Conversation B to Conversation A during a transition frame", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const convBMessages = [makeMessage("m_b1", "c_conv_b"), makeMessage("m_b2", "c_conv_b")];
    const convAMessages = [makeMessage("m_a1", "c_conv_a"), makeMessage("m_a2", "c_conv_a")];
    const calls: Array<{ conv: string; msgId: string }> = [];

    const makeHandler = (conv: string) => (msgId: string) => {
      calls.push({ conv, msgId });
    };

    const { rerender } = render(
      <Harness
        conversationId="c_conv_b"
        messages={convBMessages}
        directReadThroughId="m_b2"
        onReadMessage={makeHandler("c_conv_b")}
      />,
    );
    expect(calls).toEqual([{ conv: "c_conv_b", msgId: "m_b2" }]);

    // 1-frame transition: conversationId and onReadMessage switched to c_conv_a,
    // while messages (and/or directReadThroughId) are still stale from c_conv_b.
    rerender(
      <Harness
        conversationId="c_conv_a"
        messages={convBMessages}
        directReadThroughId="m_b2"
        onReadMessage={makeHandler("c_conv_a")}
      />,
    );
    expect(calls).toEqual([{ conv: "c_conv_b", msgId: "m_b2" }]);

    // Next frame: c_conv_a messages arrive -> read boundary reports m_a2 cleanly.
    rerender(
      <Harness
        conversationId="c_conv_a"
        messages={convAMessages}
        directReadThroughId={undefined}
        onReadMessage={makeHandler("c_conv_a")}
      />,
    );
    expect(calls).toEqual([
      { conv: "c_conv_b", msgId: "m_b2" },
      { conv: "c_conv_a", msgId: "m_a2" },
    ]);
  });

  it("filters foreign conversation messages in findLastReadableMessageId", () => {
    const mixed = [
      makeMessage("m_a1", "c_conv_a"),
      makeMessage("m_b1", "c_conv_b"),
      makeMessage("m_a2:relay:1", "c_conv_a"),
    ];
    expect(findLastReadableMessageId(mixed, "c_conv_a")).toBe("m_a1");
    expect(findLastReadableMessageId(mixed, "c_conv_c")).toBeUndefined();
  });
});
