import {identityHttp} from '@nano/product-contracts/im-identity-http';
import {captureContactChanges} from './contact-changes.js';
import type {ImContext} from './context.js';
import {humanUserSql, soloShareOrigin, type Identity, type User} from './identity.js';

/** Resolve the configured listener shared by ordinary and delegated invitations. */
export function teamOrigin(ctx: ImContext) {
  return (ctx.soloMode ? soloShareOrigin(ctx.db) : null) ?? ctx.publicUrl;
}

/** Broadcast counts only to current administrators. */
export function publishApplications(ctx: ImContext) {
  const admins = ctx.identity.all("SELECT id FROM users WHERE membership_status='active' AND is_company_admin=1");
  ctx.gateway.broadcast(admins.map(user => user.id), {op:'event', event_type:'team.join_requests_changed',
    data:{pending_count:ctx.identity.pendingRequestCount()}});
  ctx.personal?.productSignals.syncTeamJoinRequests();
}

const memberFields = `SELECT u.id,u.username,u.display_name,u.membership_status,u.is_company_admin,u.avatar_version,
  (SELECT count(*) FROM nodes n WHERE n.owner_id=u.owner_id AND n.revoked_at IS NULL) AS node_count,
  (SELECT count(*) FROM agent_profiles a WHERE a.owner_id=u.owner_id AND a.space_id='company:default' AND a.is_stale=0) AS agent_count
  FROM users u WHERE ${humanUserSql("u")}`;

/** Read the same public member fields for approval and for the administrator list. */
export function teamMember(identity: Identity, id: string) {
  return identity.get(memberFields + ' AND u.id=?', id);
}

/** List human members and applications in stable pages. */
export function listTeamMembers(identity: Identity, status?: string, cursor = "") {
  const rows = identity.all(memberFields + ' AND (? IS NULL OR u.membership_status=?) AND u.id>? ORDER BY u.id LIMIT 51',
    status ?? null, status ?? null, cursor);
  return identityHttp.members.response.parse({
    members: rows.slice(0, 50).map(row => ({...row, is_company_admin: Boolean(row.is_company_admin),
      team_role: identity.teamRole(row), avatar_version: row.avatar_version ?? null})),
    next_cursor: rows.length > 50 ? rows[49]!.id : null,
  });
}

/** Reuse the same contact, session, node and pending-count effects on both entry points. */
export async function changeMember(ctx: ImContext, actorId: string, userId: string, action: string) {
  const publishContacts = captureContactChanges(ctx, {memberId:userId});
  const user = ctx.identity.transition(actorId, userId, action);
  publishContacts();
  if (action === 'suspend') {
    ctx.personal?.productSignals.revokeAdminForUser(userId);
    ctx.usage?.revoke(user.owner_id);
    try {
      await ctx.gateway.closeUser(userId);
    } finally {
      await ctx.gateway.revokeOwner(user.owner_id);
    }
  }
  publishApplications(ctx);
  return user;
}

/** Publish the persisted team state, including any enforced admission limits. */
export function updateTeam(ctx: ImContext, actor: User, patch: Parameters<Identity['updateTeamSettings']>[1]) {
  const settings = ctx.identity.updateTeamSettings(actor, patch);
  const members = ctx.identity.all("SELECT id FROM users WHERE membership_status='active'");
  ctx.gateway.broadcast(members.map(user => user.id), {op:'event',event_type:'team.settings_changed',data:settings});
  return settings;
}
