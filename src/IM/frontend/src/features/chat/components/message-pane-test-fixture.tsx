import { testConversation } from "../../../test/chat-records";
import type { Conversation } from "../chat-types";
import { MessagePane, type MessagePaneProps } from "./message-pane";

export function plannerConversation(): Conversation {
  return testConversation("c1", "Planner", "u1", {
    participants: [{ type: "agent", id: "a-planner", display_name: "Planner" }],
    participant_ids: ["a-planner"],
  });
}

export function pane(conversation: Conversation, extra: Partial<MessagePaneProps> = {}) {
  return (
    <MessagePane
      conversation={conversation}
      messages={[]}
      mentionCandidates={[]}
      onSend={() => {}}
      {...extra}
    />
  );
}
