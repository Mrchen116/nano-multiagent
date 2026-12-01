import type { ChatResult } from '@nano/product-contracts/im-chat-http';

/** Complete empty group returned by IM. Tests can supply the fields relevant to their scenario. */
export function conversationFixture(id: string, title: string, fields: Partial<ChatResult<'getConversation'>> = {}): ChatResult<'getConversation'> {
  return {
    id, title, type:'group', direct_kind:null, owner_id:'owner', creator_id:'owner',
    participants:[], participant_ids:[], is_pinned:false, is_muted:false, unread_count:0,
    last_message_preview:null, last_message_at:null, created_at:'2026-10-12T00:00:00Z', ...fields,
  };
}
