import { contactMatcher } from '@nano/product-contracts/im-chat-http';
import { directoryAccess, directoryAgents } from './agent-directory.js';
import type { DatabaseSync } from 'node:sqlite';
import { projectAgentHealthForViewer, readContactHealth } from './agent-health.js';
import { lifecycleDisabledSql, lifecycleStoppingSql, nodeStatusSql, paRuntimeUnavailableSql } from './agent-status.js';
import { all, fail, type Row } from './context.js';
import { allowsAgentCollaboration, canAccessSpace, humanUserSql, sharedProjectsByReader } from './identity.js';

const batchSize = 100;

function candidates(db: DatabaseSync, where: string, args: string[], limit = batchSize): Row[] {
  return all(db, `SELECT u.id AS user_id,u.username AS username,u.membership_status AS membership_status,u.avatar_version AS user_avatar_version,
      CASE WHEN ap.agent_id IS NULL THEN 'human' ELSE 'agent' END AS kind,
      COALESCE(ap.display_name,u.display_name) AS display_name,ap.avatar_variant,ap.agent_id,ap.owner_id,ap.space_id,
      ap.collaboration_scope,ap.is_stale,CASE WHEN ap.agent_id IS NULL THEN u.signature ELSE s.signature END AS signature,
      owner.display_name AS owner_display_name,COALESCE(NULLIF(n.alias,''),n.node_name) AS node_name,
      ${nodeStatusSql('n')} AS status,ap.work_mode,pb.binding_id,pb.status AS personal_status,
      ${lifecycleDisabledSql('l')} AS lifecycle_disabled,
      ${lifecycleStoppingSql('l')} AS lifecycle_stopping,
      ${paRuntimeUnavailableSql('pb', 'prs')} AS runtime_unavailable
    FROM users u
    LEFT JOIN agent_profiles ap ON ap.agent_id=CASE WHEN substr(u.username,1,6)='agent:' THEN substr(u.username,7) END
    LEFT JOIN users owner ON owner.id=ap.owner_id
    LEFT JOIN agent_signatures s ON s.agent_id=ap.agent_id AND s.owner_id=ap.owner_id
    LEFT JOIN nodes n ON n.node_id=ap.node_id
    LEFT JOIN agent_lifecycle l ON l.agent_id=ap.agent_id
    LEFT JOIN personal_agent_bindings pb ON pb.agent_id=ap.agent_id
    LEFT JOIN pa_runtime_status prs ON prs.binding_id=pb.binding_id AND prs.node_epoch=pb.node_epoch
    WHERE ((${humanUserSql('u')} AND ap.agent_id IS NULL)
      OR (ap.agent_id IS NOT NULL AND ap.is_stale=0)) AND ${where}
    ORDER BY u.id LIMIT ?`, ...args, limit);
}

function visible(db: DatabaseSync, viewer: Row, rows: Row[], namesOnly = false): Row[] {
  const ownerIds = [...new Set(rows.filter(row => row.kind === 'agent').map(row => row.owner_id))];
  const owners = new Map<string, Row>();
  if (ownerIds.length) {
    // Match ownerAccount's first human row, including installations where owner_id differs from id.
    for (const owner of all(db, `SELECT id,owner_id,display_name,membership_status FROM users
      WHERE owner_id IN (${ownerIds.map(() => '?').join(',')})
      AND username NOT LIKE 'agent:%' AND username NOT LIKE 'shadow:%' AND username!='system' ORDER BY rowid`, ...ownerIds)) {
      if (!owners.has(owner.owner_id)) owners.set(owner.owner_id, owner);
    }
  }
  const allowed = directoryAccess(db, rows, [viewer.id]);
  const permitted = rows.filter(row => {
    if (row.kind === 'human') return row.user_id === viewer.id || viewer.membership_status === 'active' && row.membership_status === 'active';
    const owner = owners.get(row.owner_id);
    if (!canAccessSpace(owner, row.space_id)) return false;
    return allowed(viewer, row);
  });
  if (namesOnly) return permitted.map(({user_id, display_name}) => ({user_id, display_name}));
  const healthByAgent = readContactHealth(db, permitted.filter(row => row.kind === 'agent').map(row => row.agent_id));
  return permitted.map(row => {
    const {membership_status: _membership, binding_id, personal_status: _personal, is_stale: _stale, username, user_avatar_version, signature, lifecycle_stopping, runtime_unavailable, ...contact} = row;
    if (row.kind === 'human') return {user_id:row.user_id,kind:row.kind,display_name:row.display_name,username,avatar_version:user_avatar_version ?? null,...(signature ? {signature} : {})};
    const owner = owners.get(row.owner_id);
    const owner_display_name = row.owner_display_name ?? owner?.display_name ?? null;
    const owner_user_id = owner?.id;
    const collaboration_scope = row.collaboration_scope ?? 'team';
    const health = projectAgentHealthForViewer(healthByAgent.get(row.agent_id), row.owner_id === viewer.owner_id);
    const statusExtras = {
      lifecycle_disabled: !!row.lifecycle_disabled,
      lifecycle_stopping: !!lifecycle_stopping,
      ...(runtime_unavailable ? { runtime_unavailable: true } : {}),
      ...(health ? { health } : {}),
    };
    if (binding_id) return {user_id:row.user_id,kind:row.kind,display_name:row.display_name,agent_id:row.agent_id,
      owner_id:row.owner_id,...(owner_user_id ? {owner_user_id} : {}),owner_display_name,avatar_variant:row.avatar_variant,role:'personal',
      collaboration_scope,status:row.status,work_mode:row.work_mode,...statusExtras};
    return {...contact,...(signature ? {signature} : {}),collaboration_scope,...(owner_user_id ? {owner_user_id} : {}),owner_display_name,...statusExtras};
  });
}

// Preview one's own page as a teammate without any shared projects.
function inPublicPreview(viewer: Row, agent: Row) {
  return viewer.owner_id !== agent.owner_id || allowsAgentCollaboration(agent.collaboration_scope, agent.personal_status, false);
}

/** Read one active human's profile and the contacts they manage.
 *
 * Args:
 *   db: IM database.
 *   viewer: Authenticated team member.
 *   id: Human user ID, distinct from the account's owner ID.
 * Returns:
 *   The authorized profile, or a uniform 404 for absent and hidden members.
 */
export function personProfile(db: DatabaseSync, viewer: Row, id: string) {
  const person = contactDetail(db, viewer, id);
  if (!person || person.kind !== 'human' || viewer.membership_status !== 'active') fail(404, 'person not found');
  const rows = candidates(db, 'ap.owner_id=(SELECT owner_id FROM users WHERE id=?)', [id], -1);
  const agents = visible(db, viewer, rows.filter(row => inPublicPreview(viewer, row)))
    .filter(agent => agent.owner_user_id === id);
  return {person, agents};
}

const peoplePageSize = 50;
type PeoplePosition = { name: string; id: string };

function peoplePosition(cursor: string): PeoplePosition {
  try {
    const { name, id } = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    if (typeof name === 'string' && typeof id === 'string') return { name, id };
  } catch { /* Invalid cursors use the normal request error below. */ }
  return fail(400, 'invalid_cursor');
}

/** Read a page of visible people with all their visible assistants.
 *
 * Args:
 *   db: IM database.
 *   viewer: Current authenticated account.
 *   options: A name, username or assistant search and an optional continuation.
 * Returns:
 *   Matching people in display order, with a continuation when available.
 */
export function peoplePage(db: DatabaseSync, viewer: Row, options: {q?: string; cursor?: string}): Row {
  const items: {person: Row; agents: Row[]}[] = [];
  const term = options.q?.trim().toLowerCase() ?? '';
  const usernameTerm = term.replace(/^@/, '');
  let position = options.cursor ? peoplePosition(options.cursor) : undefined;

  while (items.length <= peoplePageSize) {
    const after = position ? 'AND (u.display_name COLLATE NOCASE, u.id) > (?, ?)' : '';
    const afterArgs = position ? [position.name, position.id] : [];
    const people = all(db, `SELECT u.id AS user_id, u.display_name, u.username, u.owner_id, u.avatar_version
      FROM users u WHERE ${humanUserSql('u')}
      AND (u.id=? OR (u.membership_status='active' AND ?='active')) ${after}
      ORDER BY u.display_name COLLATE NOCASE, u.id LIMIT ?`,
      viewer.id, viewer.membership_status, ...afterArgs, peoplePageSize + 1);
    if (!people.length) break;
    const ownerIds = [...new Set(people.map(person => person.owner_id))];
    const agents = directoryAgents(db, {kind:'people', ownerIds});
    const allowed = directoryAccess(db, agents, [viewer.id]);
    const byOwner = new Map<string, Row[]>();
    for (const agent of agents) {
      if (!allowed(viewer, agent) || !inPublicPreview(viewer, agent)) continue;
      const {user_id, agent_id, display_name, avatar_variant, owner_user_id} = agent;
      const siblings = byOwner.get(owner_user_id) ?? [];
      siblings.push({kind:'agent', user_id, agent_id, display_name, avatar_variant,
        ...(agent.personal_status != null ? {role:'personal'} : {})});
      byOwner.set(owner_user_id, siblings);
    }
    for (const { owner_id: _owner, ...person } of people) {
      const linked = byOwner.get(person.user_id) ?? [];
      if (term && !person.display_name.toLowerCase().includes(term)
        && !(usernameTerm && person.username.toLowerCase().includes(usernameTerm))
        && !linked.some(agent => agent.display_name.toLowerCase().includes(term))) continue;
      items.push({person: {kind:'human', ...person}, agents:linked});
      if (items.length > peoplePageSize) break;
    }
    if (people.length <= peoplePageSize) break;
    const last = people[people.length - 1]!;
    position = {name:last.display_name, id:last.user_id};
  }

  if (items.length <= peoplePageSize) return {items, next_cursor:null};
  items.pop();
  const last = items[items.length - 1]!.person;
  return {items, next_cursor:Buffer.from(JSON.stringify({name:last.display_name, id:last.user_id})).toString('base64url')};
}

/** Resolve a page of distinct mention IDs under the viewer's directory permissions.
 *
 * Args:
 *   db: IM database.
 *   viewer: Current human reader.
 *   ids: Referenced identities absent from their respective conversations.
 * Returns:
 *   Names visible to this viewer, without querying Agent health or returning profiles.
 */
export function mentionContactNames(db: DatabaseSync, viewer: Row, ids: Set<string>): Map<string, string> {
  const names = new Map<string, string>();
  if (ids.has(viewer.id)) names.set(viewer.id, viewer.display_name);
  const other = [...ids].filter(id => id !== viewer.id);
  if (!other.length) return names;
  const rows = candidates(db, 'u.id IN (SELECT value FROM json_each(?))', [JSON.stringify(other)], other.length);
  for (const row of visible(db, viewer, rows, true)) names.set(row.user_id, row.display_name);
  return names;
}

/** Read one contact with the same visibility and projection as the directory.
 *
 * Args:
 *   db: IM database.
 *   viewer: Authenticated human account.
 *   id: Contact user ID.
 * Returns:
 *   The visible contact, or undefined for missing/inaccessible identities.
 */
export function contactDetail(db: DatabaseSync, viewer: Row, id: string): Row | undefined {
  return visible(db, viewer, candidates(db, 'u.id=?', [id]))[0];
}

/** Read a cursor page without assembling the complete directory.
 *
 * Args:
 *   db: IM database.
 *   viewer: Authenticated human account.
 *   options: Existing cursor, kind and substring search filters.
 * Returns:
 *   Up to 50 visible contacts and the next cursor, if more matching contacts exist.
 */
export function contactPage(db: DatabaseSync, viewer: Row, options: {cursor?: string; kind?: string; q?: string}): Row {
  const result: Row[] = [];
  const matches = contactMatcher(options.q ?? '');
  let cursor = options.cursor;
  while (result.length < 51) {
    const where: string[] = [], args: string[] = [];
    if (cursor) { where.push('u.id>?'); args.push(cursor); }
    if (options.kind) where.push(options.kind === 'human' ? 'ap.agent_id IS NULL' : 'ap.agent_id IS NOT NULL');
    const batch = candidates(db, where.join(' AND ') || '1', args);
    for (const row of visible(db, viewer, batch)) {
      if (!matches(row)) continue;
      result.push(row);
      if (result.length === 51) break;
    }
    if (batch.length < batchSize) break;
    cursor = batch.at(-1)!.user_id;
  }
  return {items:result.slice(0,50),next_cursor:result.length > 50 ? result[49]!.user_id : null};
}

export type ContactScope = {agentIds: string[]} | {memberId: string} | {nodeId: string};

function affectedRows(db: DatabaseSync, scope: ContactScope) {
  if ('memberId' in scope) return candidates(db,
    '(u.id=? OR ap.owner_id=(SELECT owner_id FROM users WHERE id=?))', [scope.memberId, scope.memberId], -1);
  if ('nodeId' in scope) return candidates(db, 'ap.node_id=?', [scope.nodeId], -1);
  return candidates(db, "u.username IN (SELECT 'agent:'||value FROM json_each(?))", [JSON.stringify(scope.agentIds)], -1);
}

/** Project a limited set of identities for connected accounts using directory policy. */
export function projectForReaders(db: DatabaseSync, readers: Row[], scope: ContactScope) {
  const rows = affectedRows(db, scope);
  // Non-owner teammates share a projection unless project membership is involved.
  // Owners must never share privileged health data with another account.
  const ownerIds = new Set(rows.filter(row => row.kind === 'agent').map(row => row.owner_id));
  const projects = sharedProjectsByReader(db, rows.filter(r => r.collaboration_scope === 'project').map(r => r.user_id), readers.map(r => r.id));
  const common = new Map<string, Map<string,Row>>();
  const result = new Map<string, Map<string,Row>>();
  for (const reader of readers) {
    const key = reader.membership_status !== 'active' || ownerIds.has(reader.owner_id) || rows.some(r => r.user_id === reader.id)
      ? 'self:' + reader.id : JSON.stringify(projects.get(reader.id) ?? []);
    let projected = common.get(key);
    if (!projected) {
      projected = new Map(visible(db, reader, rows).map(row => [row.user_id, row]));
      common.set(key, projected);
    }
    result.set(reader.id, projected);
  }
  return result;
}
