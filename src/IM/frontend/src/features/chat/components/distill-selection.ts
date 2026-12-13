import type { Conversation } from "../chat-types";

// Both source and execution require legacy single-thread agents.
export const DISTILL_ENTRY_ENABLED: boolean = false;

export function isDistillConversationEligible(conversation: Conversation): boolean {
  return (
    conversation.run_state !== "running"
    && Boolean(conversation.source_agent_id)
    && Boolean(conversation.source_node_id)
  );
}

export function getDistillConversationUnavailableKey(
  conversation: Conversation,
): "running" | "noTranscript" | null {
  if (conversation.run_state === "running") return "running";
  if (!conversation.source_agent_id || !conversation.source_node_id) {
    return "noTranscript";
  }
  return null;
}
