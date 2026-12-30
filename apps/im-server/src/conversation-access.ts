import type { DatabaseSync } from 'node:sqlite';
import { all, one, type Row } from './context.js';
import {
  accountEnabled,
  agentAvailable,
  canAccessSpace,
  canActorAccess,
  canCollaborateWithAgent,
  canOwnerObservePersonalAgentDirect,
  currentActorCanAccess,
  humanUserSql,
  ownerAccount,
} from './identity.js';
import { canAgentAccessConversation, groupHasPrivateAgent, groupHasProjectAgent } from './collaboration.js';

/** Resolve account eligibility without treating personal access as company approval. */
export function qualifiedUser(db: DatabaseSync, userId: string): Row | undefined {
  const user = one(db, 'SELECT * FROM users WHERE id=?', userId);
  if (!user) return;
  if (user.username.startsWith('agent:')) {
    if (!agentAvailable(db, one(db, 'SELECT * FROM agent_profiles WHERE agent_id=?', user.username.slice(6)))) return;
  } else if (!accountEnabled(user)) return;
  return user;
}

const observerParticipants = `SELECT p.conversation_id,c.space_id conversation_space,c.external_source,u.id user_id,u.username,u.membership_status,
    ${humanUserSql()} AS is_human,a.work_mode,
    a.agent_id,a.owner_id,a.space_id,a.collaboration_scope,a.is_stale,b.owner_user_id pa_owner
  FROM conversation_participants p JOIN conversations c ON c.id=p.conversation_id JOIN users u ON u.id=p.user_id
  LEFT JOIN agent_profiles a ON u.username GLOB 'agent:*' AND a.agent_id=substr(u.username,7)
  LEFT JOIN personal_agent_bindings b ON b.agent_id=a.agent_id AND b.owner_id=a.owner_id`;

function observerOwners(db: DatabaseSync, participants: Row[], space: string): string[] {
  if (participants.length !== 2) return [];
  if (participants.every(p => p.owner_id && p.space_id === space)) {
    return [...new Set(participants.map(p => p.owner_id))];
  }
  if (participants.filter(p => !p.username.startsWith('agent:')).length !== 1) return [];
  const global = participants.find(p => p.work_mode === 'global' && !p.pa_owner);
  if (global && !global.external_source && global.space_id === space && participants.some(p => p.is_human)) {
    // Observation is derived from current ownership, never persisted as membership.
    return agentAvailable(db, global) ? [global.owner_id] : [];
  }
  return participants
    .filter(p => p.pa_owner && agentAvailable(db, p) && (p.space_id === space || (space === 'company:default' && canOwnerObservePersonalAgentDirect(db, p))))
    .map(p => p.pa_owner);
}

export function directAgentOwners(db: DatabaseSync, conversation: Row): string[] {
  if (conversation.type !== 'direct') return [];
  const participants = all(db, `${observerParticipants} WHERE p.conversation_id=?`, conversation.id);
  return observerOwners(db, participants, conversation.space_id);
}

// Profile ownership and PA binding ownership can refer to different account keys.
// This is only a candidate set. Observation rights still depend on both participants.
const observerAgentUsers = `SELECT id FROM users WHERE username IN (
  SELECT 'agent:'||agent_id FROM agent_profiles WHERE owner_id=?
  UNION ALL SELECT 'agent:'||agent_id FROM personal_agent_bindings WHERE owner_user_id=?)`;

/** Select joined-list candidates without visiting unrelated conversations.
 *
 * Args:
 *   db: Current IM database.
 *   userId: Reader whose own, historical and observed chats are requested.
 *   filterHidden: Whether to honor the reader's hidden-chat preferences.
 * Returns:
 *   Unique ordered rows that must still pass conversationRowAccess.
 */
export function joinedConversationCandidates(db: DatabaseSync, userId: string, filterHidden: boolean): Row[] {
  return all(db, `SELECT c.* FROM conversations c
    LEFT JOIN conversation_participants p ON p.conversation_id=c.id AND p.user_id=?
    WHERE c.dissolved_at IS NULL
      AND c.id IN (
        SELECT conversation_id FROM conversation_participants WHERE user_id=?
        UNION ALL SELECT conversation_id FROM conversation_historical_readers WHERE user_id=?
        UNION ALL SELECT cp.conversation_id FROM conversation_participants cp
          JOIN conversations direct ON direct.id=cp.conversation_id
          WHERE direct.type='direct' AND cp.user_id IN (${observerAgentUsers}))
      ${filterHidden ? 'AND NOT EXISTS (SELECT 1 FROM conversation_user_hidden h WHERE h.conversation_id=c.id AND h.user_id=?)' : ''}
    ORDER BY COALESCE(p.is_pinned,0) DESC,COALESCE(c.last_message_at,c.created_at) DESC,c.rowid`,
    userId, userId, userId, userId, userId, ...(filterHidden ? [userId] : []));
}

/** Find chats readable by a signed-in user, including dissolved history.
 *
 * Args:
 *   db: Database holding current memberships, profiles and PA bindings.
 *   user: Authenticated account making the search request.
 * Returns:
 *   A set of chat IDs eligible before message filtering and pagination.
 */
export function readableConversationIds(db: DatabaseSync, user: Row): Set<string> {
  const agent = user.username.startsWith('agent:');
  const agentProfile = agent ? one(db, 'SELECT * FROM agent_profiles WHERE agent_id=?', user.username.slice(6)) : undefined;
  if (agent) {
    if (!agentProfile || !agentAvailable(db, agentProfile)) return new Set();
    if (['owner_only', 'project'].includes(agentProfile.collaboration_scope ?? 'team')) {
      const joined = all(db, `SELECT c.* FROM conversations c
        JOIN conversation_participants p ON p.conversation_id=c.id
        WHERE p.user_id=?`, user.id)
        .filter(c => canAgentAccessConversation(db, agentProfile, c))
        .map(c => c.id);
      return new Set<string>(joined);
    }
  }
  const spaces = canActorAccess(db,user.id,'company:default') ? ['company:default'] : [];
  const spaceList = JSON.stringify(spaces);
  const readable = new Set<string>(all(db, `SELECT c.id FROM conversations c
    WHERE c.space_id IN (SELECT value FROM json_each(?)) AND c.id IN (
      SELECT conversation_id FROM conversation_participants WHERE user_id=?
      UNION ALL SELECT id FROM conversations WHERE type='group' AND visibility='public')`, spaceList, user.id).map(c => c.id));
  if (agent || !spaces.length) return readable;
  for (const row of all(db,'SELECT conversation_id FROM conversation_historical_readers WHERE user_id=?',user.id)) readable.add(row.conversation_id);

  // Only directs containing an owned Agent or PA can grant observation. Fetch
  // both participants so owner, pair cardinality and PA eligibility stay shared.
  const participants = all(db, `${observerParticipants} WHERE p.conversation_id IN (
    SELECT cp.conversation_id FROM conversation_participants cp JOIN conversations c ON c.id=cp.conversation_id
    WHERE c.type='direct' AND c.space_id IN (SELECT value FROM json_each(?))
      AND cp.user_id IN (${observerAgentUsers}))`, spaceList, user.id, user.id);
  const directs = new Map<string, Row[]>();
  for (const participant of participants) {
    if (readable.has(participant.conversation_id)) continue;
    const members = directs.get(participant.conversation_id);
    if (members) members.push(participant);
    else directs.set(participant.conversation_id, [participant]);
  }
  for (const [id, members] of directs) {
    if (observerOwners(db, members, members[0]!.conversation_space).includes(user.id)) readable.add(id);
  }
  return readable;
}

/** Project read and write rights from the fixed conversation and current actor. */
export function conversationAccess(db: DatabaseSync, id: string, userId: string): Row | undefined {
  const conversation = one(db, 'SELECT * FROM conversations WHERE id=?', id);
  return conversation && conversationRowAccess(db,conversation,userId);
}

function agentRights(c: Row, profile: Row, member: boolean, archivedDirect: boolean): Row | undefined {
  if (!member && !(c.type === 'group' && c.visibility === 'public' && (profile.collaboration_scope ?? 'team') === 'team')) return;
  return {
    ...c,
    is_member: member,
    is_observer: false,
    can_write: member && !c.dissolved_at && !archivedDirect,
    write_blocked_reason: archivedDirect ? 'agent_transferred' : null,
    can_join: !member && c.type === 'group' && c.visibility === 'public' && !c.dissolved_at && (profile.collaboration_scope ?? 'team') === 'team',
    can_change_visibility: false,
  };
}

/**
 * Resolve a native direct stream's writer in one snapshot on each append.
 * Missing or special cases fall through to the full authorization and error path.
 */
export function directStreamWriter(
  db: DatabaseSync, connection: { node_id: string; owner_id: string },
  agentId: string, conversationId: string,
): boolean {
  const row = one(db, `SELECT c.id, c.type, c.space_id, c.dissolved_at,
      a.agent_id, a.node_id, a.owner_id, a.space_id agent_space, a.is_stale, a.collaboration_scope,
      EXISTS(SELECT 1 FROM conversation_historical_readers h WHERE h.conversation_id=c.id) archived
    FROM conversations c
    JOIN agent_profiles a ON a.agent_id=? AND a.node_id=? AND a.owner_id=?
    JOIN users u ON u.username='agent:'||a.agent_id
    JOIN conversation_participants p ON p.conversation_id=c.id AND p.user_id=u.id
    WHERE c.id=? AND c.type='direct' AND c.external_source IS NULL AND a.collaboration_scope='team'
      AND NOT EXISTS (SELECT 1 FROM personal_agent_bindings b WHERE b.agent_id=a.agent_id)`,
    agentId, connection.node_id, connection.owner_id, conversationId);
  if (!row) return false;
  const profile = { ...row, space_id: row.agent_space };
  return canAgentAccessConversation(db, profile, row) &&
    !!agentRights(row, profile, true, !!row.archived)?.can_write;
}

/** Resolve membership after the caller has checked this Agent's scope in the same snapshot. */
export function authorizedAgentRights(db: DatabaseSync, c: Row, profile: Row, userId: string): Row | undefined {
  const member = !!one(db, 'SELECT 1 FROM conversation_participants WHERE conversation_id=? AND user_id=?', c.id, userId);
  const archived = c.type === 'direct' && !!one(db, 'SELECT 1 FROM conversation_historical_readers WHERE conversation_id=?', c.id);
  return agentRights(c, profile, member, archived);
}

/** Evaluate access using the conversation row read for this operation. */
export function conversationRowAccess(db: DatabaseSync, c: Row, userId: string, list?: {
  user: Row; members: Row[]; archived: boolean; historical: boolean;
}): Row | undefined {
  const user = list?.user ?? one(db, 'SELECT * FROM users WHERE id=?', userId);
  if (!user) return;
  const isAgent = user.username.startsWith('agent:');
  const archivedDirect = c.type === 'direct' && (list?.archived ?? !!one(db,'SELECT 1 FROM conversation_historical_readers WHERE conversation_id=?',c.id));
  const member = list?.members.some(m => m.id === userId) ?? !!one(db, 'SELECT 1 FROM conversation_participants WHERE conversation_id=? AND user_id=?', c.id, userId);
  if (isAgent) {
    const profile = one(db, 'SELECT * FROM agent_profiles WHERE agent_id=?', user.username.slice(6));
    if (!canAgentAccessConversation(db, profile, c)) return;
    return agentRights(c, profile!, member, archivedDirect);
  }
  if (!currentActorCanAccess(db,user,c.space_id)) return;
  const historicalReader = list?.historical ?? !!one(db,'SELECT 1 FROM conversation_historical_readers WHERE conversation_id=? AND user_id=?',c.id,userId);
  const observer = !member && (historicalReader || directAgentOwners(db,c).includes(userId));
  if (!member && !observer && !(c.type === 'group' && c.visibility === 'public')) return;
  let canWrite = member && !c.dissolved_at && !archivedDirect;
  let writeBlockedReason: string | null = archivedDirect ? 'agent_transferred' : null;
  if (canWrite && c.type === 'direct' && !c.external_source) {
    const peer = list ? list.members.find(m => m.id !== userId && m.agent_id) : one(db, `SELECT ap.* FROM conversation_participants cp
      JOIN users u ON u.id=cp.user_id
      JOIN agent_profiles ap ON u.username GLOB 'agent:*' AND ap.agent_id=substr(u.username,7)
      WHERE cp.conversation_id=? AND cp.user_id!=? LIMIT 1`, c.id, userId);
    if (peer && peer.owner_id !== user.owner_id) {
      const peerScope = peer.collaboration_scope ?? 'team';
      if (peerScope === 'owner_only') {
        canWrite = false;
        writeBlockedReason = 'agent_private';
      } else if (peerScope === 'project' && !canCollaborateWithAgent(db, user, peer)) {
        canWrite = false;
        writeBlockedReason = 'agent_project_restricted';
      }
    }
  }
  return {
    ...c,
    is_member: member,
    is_observer: observer,
    can_write: canWrite,
    write_blocked_reason: writeBlockedReason,
    can_join: !member && !observer && c.type === 'group' && c.visibility === 'public' && !c.dissolved_at,
    can_change_visibility: c.space_id === 'company:default' && member && !c.dissolved_at && c.type === 'group' && !!user.is_company_admin &&
      (list ? !list.members.some(m => m.is_stale === 0 && ['owner_only','project'].includes(m.collaboration_scope))
        : !groupHasPrivateAgent(db, c.id) && !groupHasProjectAgent(db, c.id)),
  };
}

/** Select event readers using the same current eligibility as HTTP and replay.
 *
 * Args:
 *   db: IM database containing the current ownership and membership records.
 *   id: Conversation whose persisted events are being delivered.
 *   candidates: Ready browser identities for this event, when known.
 *
 * Returns:
 *   Unique eligible member and owner user IDs; public-group visitors keep polling.
 */
export function conversationReaderIds(db: DatabaseSync, id: string, candidates?: Pick<ReadonlySet<string>, 'has'>): string[] {
  const c = one(db,'SELECT id,type,space_id,visibility,external_source,external_chat_id,config_agent_id,owner_id FROM conversations WHERE id=?',id);
  if (!c) return [];
  // Direct-message observer eligibility depends on exactly these two participants.
  // Read both roles from one snapshot instead of joining membership twice per delta.
  const direct = c.type === 'direct';
  const members = direct
    ? all(db, `${observerParticipants} WHERE p.conversation_id=?`, id)
    : all(db, `SELECT u.id user_id,u.username,u.membership_status
        FROM conversation_participants p JOIN users u ON u.id=p.user_id WHERE p.conversation_id=?`, id);
  const readers = new Set<string>();
  for (const member of members) {
    if (candidates && !candidates.has(member.user_id)) continue;
    if (member.username.startsWith('agent:')) {
      const profile = one(db, 'SELECT * FROM agent_profiles WHERE agent_id=?', member.username.slice(6));
      if (canAgentAccessConversation(db, profile, c)) readers.add(member.user_id);
    } else if (currentActorCanAccess(db,member,c.space_id)) {
      readers.add(member.user_id);
    }
  }
  const missingOwners = (direct ? observerOwners(db, members, c.space_id) : []).filter(
    uid => !readers.has(uid) && (!candidates || candidates.has(uid)),
  );
  if (missingOwners.length) {
    for (const owner of all(
      db,
      'SELECT id,username,owner_id,membership_status FROM users WHERE id IN (SELECT value FROM json_each(?))',
      JSON.stringify(missingOwners),
    )) {
      if (!owner.username.startsWith('agent:') && canAccessSpace(owner, c.space_id)) {
        readers.add(String(owner.id));
      }
    }
  }
  return [...readers];
}
