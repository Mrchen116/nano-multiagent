import { contactPresence } from "../../chat/agent-presence";
import { listContacts, type Contact } from "../../chat/contacts-api";

/** Project the shared contact catalog into the Agent rail/list fields. */
export function publicAgentsFromContacts(contacts: Contact[]) {
  return contacts.map(c => ({
    agent_id: c.agent_id!, user_id: c.user_id, display_name: c.display_name,
    signature: c.role === "personal" ? undefined : c.signature?.trim(),
    lifecycle_disabled: c.lifecycle_disabled, description: c.owner_display_name ?? "", owner_id: c.owner_id, owner_user_id: c.owner_user_id,
    ...contactPresence(c), node_name: c.node_name, work_mode: c.work_mode, role: c.role, avatar_variant:c.avatar_variant ?? undefined,
  }));
}

export async function listPublicAgents() {
  return publicAgentsFromContacts(await listContacts("", "agent"));
}
