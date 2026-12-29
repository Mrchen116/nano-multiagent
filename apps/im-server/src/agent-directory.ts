import type { DatabaseSync } from 'node:sqlite';
import { all, type Row } from './context.js';
import { allowsAgentCollaboration, canAccessSpace, sharedProjectsByReader } from './identity.js';
import { lifecycleDisabledSql, lifecycleStoppingSql, nodeStatusSql, paRuntimeUnavailableSql } from './agent-status.js';

type Scope =
  | { kind: 'people'; ownerIds: string[] }
  | { kind: 'replay'; viewer: Row }
  | { kind: 'node'; nodeId: string; ownerId: string }
  | { kind: 'health'; agentId: string }
  | { kind: 'runtime'; agentId: string };

function filter(scope: Scope): [string, string[]] {
  switch (scope.kind) {
    case 'people':
      return ['a.owner_id IN (SELECT value FROM json_each(?)) AND agent.id IS NOT NULL', [JSON.stringify(scope.ownerIds)]];
    case 'replay':
      // Skip unrelated private profiles before joining health and runtime state. directoryAccess
      // still checks each candidate, including active PA and shared-project visibility.
      return ["a.node_id IS NOT NULL AND (a.owner_id=? OR a.collaboration_scope!='owner_only')", [scope.viewer.owner_id]];
    case 'health':
    case 'runtime':
      return ['a.agent_id=?', [scope.agentId]];
    case 'node':
      return ['a.node_id=? AND a.owner_id=?', [scope.nodeId, scope.ownerId]];
  }
}

/** Read one batch of managed identities. Only state consumers join runtime tables.
 *
 * Args:
 *   db: Current IM database.
 *   scope: Owners on a directory page, a reconnecting owner, or a live change.
 * Returns:
 *   Internal rows for the current read, subject to per-viewer filtering.
 */
export function directoryAgents(db: DatabaseSync, scope: Scope): Row[] {
  const [where, args] = filter(scope);
  const people = scope.kind === 'people';
  const storedHealth = scope.kind === 'node' || scope.kind === 'replay' || scope.kind === 'runtime';
  const replayLifecycle = scope.kind === 'replay';
  // Match ownerAccount's first human, including accounts where id differs from owner_id.
  return all(db, `SELECT a.agent_id, a.owner_id, a.space_id, a.collaboration_scope,
      agent.id AS user_id, manager.id AS owner_user_id, pb.binding_id, pb.status AS personal_status,
      ${people ? 'a.display_name, a.avatar_variant' : `a.node_id, ${nodeStatusSql('n')} AS status, ${paRuntimeUnavailableSql('pb', 'prs')} AS runtime_unavailable`}
      ${storedHealth ? `, h.state, h.failure_category,
        h.failed_model, h.consecutive_failures, h.last_failure_at, h.last_failure_turn_id, h.detail` : ''}
      ${replayLifecycle ? `, ${lifecycleDisabledSql('l')} AS lifecycle_disabled, ${lifecycleStoppingSql('l')} AS lifecycle_stopping` : ''}
    FROM agent_profiles a
    JOIN users manager ON manager.rowid=(
      SELECT rowid FROM users WHERE owner_id=a.owner_id AND username NOT LIKE 'agent:%'
        AND username NOT LIKE 'shadow:%' AND username!='system' ORDER BY rowid LIMIT 1)
    LEFT JOIN users agent ON agent.username='agent:'||a.agent_id
    LEFT JOIN personal_agent_bindings pb ON pb.agent_id=a.agent_id
    ${people ? '' : 'LEFT JOIN nodes n ON n.node_id=a.node_id LEFT JOIN pa_runtime_status prs ON prs.binding_id=pb.binding_id AND prs.node_epoch=pb.node_epoch'}
    ${storedHealth ? 'LEFT JOIN agent_health h ON h.agent_id=a.agent_id' : ''}
    ${replayLifecycle ? 'LEFT JOIN agent_lifecycle l ON l.agent_id=a.agent_id' : ''}
    WHERE a.is_stale=0 AND manager.membership_status='active' AND ${where}
    ${people ? 'ORDER BY agent.id' : ''}`, ...args);
}

/** Resolve project relationships once for this batch, without caching permissions across writes. */
export function directoryAccess(db: DatabaseSync, agents: Row[], viewerIds: string[]) {
  const projects = sharedProjectsByReader(db, agents
    .filter(a => a.collaboration_scope === 'project' && a.user_id)
    .map(a => a.user_id), viewerIds);
  const shared = new Map([...projects].map(([id, ids]) => [id, new Set(ids)]));
  return (viewer: Row, agent: Row) => canAccessSpace(viewer, agent.space_id) &&
    (viewer.owner_id === agent.owner_id || allowsAgentCollaboration(
      agent.collaboration_scope, agent.personal_status, shared.get(viewer.id)?.has(agent.user_id) ?? false));
}
