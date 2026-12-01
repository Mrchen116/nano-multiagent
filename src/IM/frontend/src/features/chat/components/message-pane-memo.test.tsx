import { completedMessage, testConversation } from "../../../test/chat-records";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

import "../../../i18n";
import type { Conversation, Message } from "../chat-types";
import { MessagePane } from "./message-pane";

const { markdownRenderSpy } = vi.hoisted(() => ({
  markdownRenderSpy: vi.fn(),
}));

vi.mock("react-markdown", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-markdown")>();
  const react = await import("react");

  function InstrumentedReactMarkdown(
    props: Parameters<typeof actual.default>[0]
  ) {
    markdownRenderSpy();
    return react.createElement(actual.default, props);
  }

  return {
    ...actual,
    default: InstrumentedReactMarkdown,
  };
});

const CONVERSATION: Conversation = testConversation("memo-conversation", "Planner", "user-1", {
  participants: [{ type: "agent", id: "planner", display_name: "Planner" }],
  participant_ids: ["planner"],
});

const MARKDOWN_MESSAGE: Message = completedMessage({
  id: "markdown-message",
  conversation_id: CONVERSATION.id,
  sender: { type: "agent", id: "planner", display_name: "Planner" },
  content: "Historical **Markdown** with `code`.",
  created_at: "2026-01-01T00:00:01Z",
});

beforeEach(() => {
  markdownRenderSpy.mockClear();
});

it("does not rebuild historical Markdown while the user types a draft", async () => {
  const user = userEvent.setup();
  render(
    <MessagePane
      conversation={CONVERSATION}
      messages={[MARKDOWN_MESSAGE]}
      mentionCandidates={[]}
      onSend={() => {}}
    />
  );

  expect(markdownRenderSpy).toHaveBeenCalledTimes(1);
  await user.type(screen.getByRole("textbox"), "new draft");
  expect(markdownRenderSpy).toHaveBeenCalledTimes(1);
});
