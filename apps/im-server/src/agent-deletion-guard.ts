import type { DatabaseSync } from 'node:sqlite';
import { one } from './context.js';

/** SQL predicate matching `agent_deletions` rows that actively block editing, execution, or lifecycle actions. */
export const BLOCKING_AGENT_DELETION_SQL = "(state != 'failed' OR purged = 1)";

/** Qualified SQL predicate for `agent_deletions` aliased as `d` in joined queries. */
export const BLOCKING_AGENT_DELETION_D_SQL = "(d.state != 'failed' OR d.purged = 1)";

/** Return true when the Agent has a blocking deletion operation (excludes rolled-back pre-purge failures). */
export function hasBlockingAgentDeletion(db: DatabaseSync, agentId: string): boolean {
  return Boolean(one(db, `SELECT 1 FROM agent_deletions WHERE agent_id=? AND ${BLOCKING_AGENT_DELETION_SQL}`, agentId));
}

/** Delete any non-blocking pre-purge failed deletion row once the user resumes normal editing or lifecycle actions. */
export function clearNonBlockingFailedDeletion(db: DatabaseSync, agentId: string): boolean {
  const result = db.prepare("DELETE FROM agent_deletions WHERE agent_id=? AND state='failed' AND purged=0").run(agentId);
  return Number(result.changes ?? 0) > 0;
}
