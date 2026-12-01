import { chatRequest, type ChatResult } from '@nano/product-contracts/im-chat-http';
import { authFetchJson } from "../auth/auth-fetch";
import type { Actor } from "./chat-types";

/** Public chat identity; management configuration is deliberately separate. */
export type Contact = ChatResult<'getContact'>;

export function contactActor(contact: Contact): Actor {
  return {
    type: contact.kind === "human" ? "user" : "agent",
    id: contact.agent_id ?? contact.user_id,
  };
}

export async function listContacts(q = "", kind?: Contact["kind"]): Promise<Contact[]> {
  const items: Contact[] = [];
  let cursor: string | null = null;
  do {
    const request = chatRequest('listContacts',{query:{q,kind,cursor:cursor ?? undefined}});
    const page: ChatResult<'listContacts'> = request.decode(await authFetchJson<unknown>(request.path,request.init));
    items.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor);
  return items;
}

export async function getContact(userId: string): Promise<Contact> {
  const request = chatRequest('getContact',{params:{user_id:userId}});
  return request.decode(await authFetchJson<unknown>(request.path,request.init));
}
