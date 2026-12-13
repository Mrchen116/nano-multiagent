import type { AuthUser } from "../features/auth/auth-store";

/** An active company admin with no connected nodes; each account owns its node list. */
export function testAuthUser(id: string, username: string, displayName: string, overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id, username, display_name: displayName, owner_id: id, locale: "en",
    default_entry_node_id: null, membership_status: "active", team_role: "admin" as const, is_company_admin: true,
    owned_node_ids: [], created_at: "", ...overrides,
  };
}
