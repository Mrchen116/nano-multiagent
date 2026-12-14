/** Return the authoritative owner_id used by IM profile and lifecycle permissions. */
export function ownerIdForUser(user?: { id?: string | null; owner_id?: string | null } | null): string | undefined {
  return user?.owner_id || user?.id || undefined;
}

/** Match an agent contact against the signed-in owner even when legacy owner_id differs from user.id. */
export function isOwnedAgentContact(
  agent?: { owner_id?: string | null; owner_user_id?: string | null } | null,
  user?: { id?: string | null; owner_id?: string | null } | null,
): boolean {
  if (!agent || !user) return false;
  if (agent.owner_user_id && user.id && agent.owner_user_id === user.id) return true;
  const ownerId = ownerIdForUser(user);
  return Boolean(agent.owner_id && ownerId && agent.owner_id === ownerId);
}
