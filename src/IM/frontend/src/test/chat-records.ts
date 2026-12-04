import type { Conversation, Message, WsEvent } from "../features/chat/chat-types";

/** A direct agent chat with no unread or preview state. */
export function testConversation(id: string, title: string, ownerId: string, overrides: Partial<Conversation> = {}): Conversation {
  return {
    id, title, participants: [], participant_ids: [], type: "direct", direct_kind: "agent",
    owner_id: ownerId, creator_id: ownerId, is_pinned: false, is_muted: false, unread_count: 0,
    last_message_preview: null, last_message_at: null, created_at: "2026-01-01T00:00:00Z", ...overrides,
  };
}

export function completedMessage(
  { id, conversation_id, sender, content, ...overrides }: Pick<Message, "id" | "conversation_id" | "sender" | "content"> & Partial<Message>,
): Message {
  return {
    id, conversation_id, sender, sender_user_id: sender.id, sender_type: sender.type, content,
    attachments: [], delivery_status: "completed", created_at: "2026-01-01T00:00:00Z", permission_requests: [],
    ...overrides,
  };
}

type MessageCreated = Extract<WsEvent, { type: "message.created" }>;

/** A live message before any tool activity or token usage arrives. */
export function messageCreatedEvent(
  event: Pick<MessageCreated, "message_id" | "sender_user_id" | "content" | "created_at"> &
    Partial<Pick<MessageCreated, "conversation_id" | "sender_type" | "delivery_status">>,
): MessageCreated {
  return {
    type: "message.created",
    conversation_id: event.conversation_id ?? "c1",
    message_id: event.message_id,
    sender_user_id: event.sender_user_id,
    sender_type: event.sender_type ?? "agent",
    content: event.content,
    tool_calls: [],
    token_usage: null,
    delivery_status: event.delivery_status ?? "completed",
    created_at: event.created_at,
  };
}
