import type { Contact } from "./contacts-api";

export type AgentPresence = {
  node_status: NonNullable<Contact["status"]> | null;
  health: NonNullable<Contact["health"]> | null;
};

/** Normalize a complete directory snapshot. Missing fields in a stream patch mean "unchanged". */
export function contactPresence(contact: Contact): AgentPresence {
  return { node_status: contact.status ?? null, health: contact.health ?? null };
}
