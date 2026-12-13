import type { z } from 'zod';
import type { contact } from './im-contacts.js';

/** Build a substring filter for contacts already projected for the viewer.
 *
 * Args:
 *   q: Directory search text, including optional @ before a username.
 */
export function contactMatcher(q: string) {
  // SQLite lower() is ASCII-only. Match Unicode names identically in IM and Web.
  const search = q.trim().toLowerCase();
  const usernameSearch = search.replace(/^@/, '');
  return (row: Partial<z.output<typeof contact>>) => !search ||
    [row.display_name, row.user_id, row.agent_id, row.node_name, row.owner_display_name, row.kind === 'agent' && row.signature]
      .some(value => typeof value === 'string' && value.toLowerCase().includes(search)) ||
    Boolean(usernameSearch && row.username?.toLowerCase().includes(usernameSearch));
}
