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

/** Project an authorized directory entry for the shared avatar renderer. */
export function contactAvatarActor(contact: Contact): Actor {
  return {
    ...contactActor(contact), user_id:contact.user_id, display_name:contact.display_name,
    role:contact.role, avatar_variant:contact.avatar_variant, avatar_version:contact.avatar_version,
  };
}

/** Fetch one page of people and their visible assistants.
 *
 * Args:
 *   q: Name, username or assistant name to match.
 *   cursor: Server continuation for the selected query.
 *   signal: Active query's cancellation signal.
 */
export async function listPeople(q: string, cursor: string | undefined, signal: AbortSignal): Promise<ChatResult<'listPeople'>> {
  const request = chatRequest('listPeople', {query:{q, cursor}});
  return request.decode(await authFetchJson(request.path, {...request.init, signal}));
}

export async function listContacts(q = "", kind?: Contact["kind"], signal?: AbortSignal): Promise<Contact[]> {
  const items: Contact[] = [];
  let cursor: string | null = null;
  do {
    const request = chatRequest('listContacts',{query:{q,kind,cursor:cursor ?? undefined}});
    const page: ChatResult<'listContacts'> = request.decode(await authFetchJson(request.path,{...request.init, signal}));
    items.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor);
  return items;
}

export async function getContact(userId: string): Promise<Contact> {
  const request = chatRequest('getContact',{params:{user_id:userId}});
  return request.decode(await authFetchJson(request.path,request.init));
}

/** Fetch a teammate and their assistants as visible to the signed-in viewer. */
export async function getPerson(userId: string, signal: AbortSignal): Promise<ChatResult<'getPerson'>> {
  const request = chatRequest('getPerson', {params:{user_id:userId}});
  return request.decode(await authFetchJson(request.path, {...request.init, signal}));
}
