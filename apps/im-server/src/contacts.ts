import {randomUUID} from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { projectAgentHealthForViewer, readAgentHealth } from './agent-health.js';
import { all, fail, type ImContext, type Row } from './context.js';
import { canAccessSpace, canCollaborateWithAgent, humanUserSql } from './identity.js';

const batchSize = 100;

function candidates(db: DatabaseSync, where: string, args: string[], limit = batchSize): Row[] {
  return all(db, `SELECT u.id AS user_id,u.username AS username,u.membership_status AS membership_status,u.avatar_version AS user_avatar_version,
      CASE WHEN ap.agent_id IS NULL THEN 'human' ELSE 'agent' END AS kind,
      COALESCE(ap.display_name,u.display_name) AS display_name,ap.avatar_variant,ap.agent_id,ap.owner_id,ap.space_id,
      ap.collaboration_scope,ap.is_stale,
      owner.display_name AS owner_display_name,COALESCE(NULLIF(n.alias,''),n.node_name) AS node_name,
      COALESCE(n.status,'offline') AS status,ap.work_mode,pb.binding_id,pb.status AS personal_status,
      l.desired='disabled' AND l.observed='disabled' AND l.applied_revision=l.revision AS lifecycle_disabled
    FROM users u
    LEFT JOIN agent_profiles ap ON ap.agent_id=CASE WHEN substr(u.username,1,6)='agent:' THEN substr(u.username,7) END
    LEFT JOIN users owner ON owner.id=ap.owner_id
    LEFT JOIN nodes n ON n.node_id=ap.node_id
    LEFT JOIN agent_lifecycle l ON l.agent_id=ap.agent_id
    LEFT JOIN personal_agent_bindings pb ON pb.agent_id=ap.agent_id
    WHERE ((${humanUserSql('u')} AND ap.agent_id IS NULL)
      OR (ap.agent_id IS NOT NULL AND ap.is_stale=0)) AND ${where}
    ORDER BY u.id LIMIT ?`, ...args, limit);
}

function visible(db: DatabaseSync, viewer: Row, rows: Row[]): Row[] {
  const ownerIds = [...new Set(rows.filter(row => row.kind === 'agent').map(row => row.owner_id))];
  const owners = new Map<string, Row>();
  if (ownerIds.length) {
    // Match ownerAccount's first human row, including installations where owner_id differs from id.
    for (const owner of all(db, `SELECT id,owner_id,display_name,membership_status,personal_space_enabled FROM users
      WHERE owner_id IN (${ownerIds.map(() => '?').join(',')})
      AND username NOT LIKE 'agent:%' AND username NOT LIKE 'shadow:%' AND username!='system' ORDER BY rowid`, ...ownerIds)) {
      if (!owners.has(owner.owner_id)) owners.set(owner.owner_id, owner);
    }
  }
  return rows.filter(row => {
    if (row.kind === 'human') return row.user_id === viewer.id || viewer.membership_status === 'active' && row.membership_status === 'active';
    const owner = owners.get(row.owner_id);
    if (!canAccessSpace(owner, row.space_id)) return false;
    if (row.owner_id === viewer.owner_id) return canAccessSpace(viewer, row.space_id);
    return canCollaborateWithAgent(db, viewer, row);
  }).map(row => {
    const {membership_status: _membership, binding_id, personal_status: _personal, is_stale: _stale, username, user_avatar_version, ...contact} = row;
    if (row.kind === 'human') return {user_id:row.user_id,kind:row.kind,display_name:row.display_name,username,avatar_version:user_avatar_version ?? null};
    const owner = owners.get(row.owner_id);
    const owner_display_name = row.owner_display_name ?? owner?.display_name ?? null;
    const owner_user_id = owner?.id;
    const collaboration_scope = row.collaboration_scope ?? 'team';
    const health = projectAgentHealthForViewer(readAgentHealth(db, row.agent_id), row.owner_id === viewer.owner_id);
    if (binding_id) return {user_id:row.user_id,kind:row.kind,display_name:row.display_name,agent_id:row.agent_id,
      owner_id:row.owner_id,...(owner_user_id ? {owner_user_id} : {}),owner_display_name,avatar_variant:row.avatar_variant,role:'personal',
      collaboration_scope,status:row.status,work_mode:row.work_mode,lifecycle_disabled:!!row.lifecycle_disabled,...(health ? {health} : {})};
    return {...contact,collaboration_scope,...(owner_user_id ? {owner_user_id} : {}),owner_display_name,lifecycle_disabled:!!row.lifecycle_disabled,...(health ? {health} : {})};
  });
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
 *   Matching people in display order, with the viewer last and a continuation when available.
 */
export function peoplePage(db: DatabaseSync, viewer: Row, options: {q?: string; cursor?: string}): Row {
  const items: {person: Row; agents: Row[]}[] = [];
  const term = options.q?.trim().toLowerCase() ?? '';
  const usernameTerm = term.replace(/^@/, '');
  let position = options.cursor ? peoplePosition(options.cursor) : undefined;

  while (items.length <= peoplePageSize) {
    // Move the viewer behind teammates. The ID breaks name ties at page boundaries.
    const after = position ? 'AND (u.id=?, u.display_name COLLATE NOCASE, u.id) > (?, ?, ?)' : '';
    const afterArgs = position ? [viewer.id, Number(position.id === viewer.id), position.name, position.id] : [];
    const people = all(db, `SELECT u.id AS user_id, u.display_name, u.username, u.owner_id, u.avatar_version
      FROM users u WHERE ${humanUserSql('u')}
      AND (u.id=? OR (u.membership_status='active' AND ?='active')) ${after}
      ORDER BY u.id=?, u.display_name COLLATE NOCASE, u.id LIMIT ?`,
      viewer.id, viewer.membership_status, ...afterArgs, viewer.id, peoplePageSize + 1);
    if (!people.length) break;
    const ownerIds = [...new Set(people.map(person => person.owner_id))];
    const agents = candidates(db, `u.username IN (
      SELECT 'agent:' || agent_id FROM agent_profiles WHERE owner_id IN (SELECT value FROM json_each(?))
    )`, [JSON.stringify(ownerIds)], -1);
    const byOwner = new Map<string, Row[]>();
    for (const agent of visible(db, viewer, agents)) {
      const ownerId = agent.owner_user_id ?? agent.owner_id;
      const siblings = byOwner.get(ownerId);
      if (siblings) siblings.push(agent);
      else byOwner.set(ownerId, [agent]);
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
  const result: Row[] = [], search = options.q?.trim().toLowerCase();
  const usernameSearch = search?.startsWith('@') ? search.slice(1) : search;
  let cursor = options.cursor;
  while (result.length < 51) {
    const where: string[] = [], args: string[] = [];
    if (cursor) { where.push('u.id>?'); args.push(cursor); }
    if (options.kind) where.push(options.kind === 'human' ? 'ap.agent_id IS NULL' : 'ap.agent_id IS NOT NULL');
    const batch = candidates(db, where.join(' AND ') || '1', args);
    for (const row of visible(db, viewer, batch)) {
      // SQLite lower() is ASCII-only; retain the directory's existing Unicode matching semantics.
      if (search) {
        const matched = [row.display_name,row.user_id,row.agent_id,row.node_name,row.owner_display_name]
          .some(value => typeof value === 'string' && value.toLowerCase().includes(search))
          || (typeof row.username === 'string' && Boolean(usernameSearch) && (row.username.toLowerCase().includes(search) || row.username.toLowerCase().includes(usernameSearch!)));
        if (!matched) continue;
      }
      result.push(row);
      if (result.length === 51) break;
    }
    if (batch.length < batchSize) break;
    cursor = batch.at(-1)!.user_id;
  }
  return {items:result.slice(0,50),next_cursor:result.length > 50 ? result[49]!.user_id : null};
}

const revisions = new WeakMap<DatabaseSync, string>();

/** Return a non-identifying version for detecting changes between sync and resume. */
export function contactsRevision(db: DatabaseSync): string {
  if (!revisions.has(db)) revisions.set(db, randomUUID());
  return revisions.get(db)!;
}

export function markContactsChanged(db: DatabaseSync): void {
  revisions.set(db, randomUUID());
}

type ContactScope = {agentIds: string[]} | {memberId: string} | {nodeId: string};

function affectedRows(db: DatabaseSync, scope: ContactScope) {
  if ('memberId' in scope) return candidates(db,
    '(u.id=? OR ap.owner_id=(SELECT owner_id FROM users WHERE id=?))', [scope.memberId, scope.memberId], -1);
  if ('nodeId' in scope) return candidates(db, 'ap.node_id=?', [scope.nodeId], -1);
  return candidates(db, "u.username IN (SELECT 'agent:'||value FROM json_each(?))", [JSON.stringify(scope.agentIds)], -1);
}

function projectForReaders(db: DatabaseSync, readers: Row[], rows: Row[]) {
  // Non-owner teammates share a projection unless project membership is involved.
  // Owners must never share privileged health data with another account.
  const ownerIds = new Set(rows.filter(row => row.kind === 'agent').map(row => row.owner_id));
  const project = rows.some(row => row.collaboration_scope === 'project');
  const common = new Map<string, Map<string,Row>>();
  const result = new Map<string, Map<string,Row>>();
  for (const reader of readers) {
    const key = reader.membership_status !== 'active' || project || ownerIds.has(reader.owner_id) || rows.some(r => r.user_id === reader.id)
      ? reader.id : '';
    let projected = common.get(key);
    if (!projected) {
      projected = new Map(visible(db, reader, rows).map(row => [row.user_id, row]));
      common.set(key, projected);
    }
    result.set(reader.id, projected);
  }
  return result;
}

/** Capture only affected contacts before a synchronous write.
 *
 * Args:
 *   ctx: Current IM instance.
 *   scope: Identities whose directory visibility or metadata may change.
 * Returns:
 *   Call immediately after commit to send viewer-specific changes. An ID may be
 *   removed only for someone who could see it before the write.
 */
export function captureContactChanges(ctx: ImContext, scope: ContactScope): () => void {
  const db = ctx.db;
  const online = [...new Set(Array.from(ctx.gateway?.browsers ?? [], b => b.userId))];
  if (!online.length) return () => markContactsChanged(db);
  const readers = all(db, `SELECT id, owner_id, username, membership_status, personal_space_enabled
    FROM users WHERE id IN (SELECT value FROM json_each(?)) AND (membership_status='active' OR personal_space_enabled=1)`,
    JSON.stringify(online));
  const before = projectForReaders(db, readers, affectedRows(db, scope));
  return () => {
    markContactsChanged(db);
    const after = projectForReaders(db, readers, affectedRows(db, scope));
    const batches = new Map<string, {ids: string[]; delta: Row}>();
    for (const reader of readers) {
      if ('memberId' in scope && reader.id === scope.memberId) continue;
      const old = before.get(reader.id)!;
      const next = after.get(reader.id)!;
      const removed_user_ids = [...old.keys()].filter(id => !next.has(id));
      const upserts = [...next.values()].filter(row => JSON.stringify(old.get(row.user_id)) !== JSON.stringify(row));
      if (!upserts.length && !removed_user_ids.length) continue;
      const delta = {upserts, removed_user_ids};
      const key = JSON.stringify(delta);
      const batch = batches.get(key) ?? {ids: [] as string[], delta};
      batch.ids.push(reader.id);
      batches.set(key, batch);
    }
    for (const {ids, delta} of batches.values()) {
      ctx.gateway.broadcast(ids, {op:'event', event_type:'contacts.changed', data:{}, contact_delta:delta});
    }
    if ('memberId' in scope && online.includes(scope.memberId)) {
      ctx.gateway.broadcast([scope.memberId], {op:'event',event_type:'contacts.changed',data:{}});
    }
  };
}
