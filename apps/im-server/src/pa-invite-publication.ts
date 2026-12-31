import type {DatabaseSync} from 'node:sqlite';
import {fail,one,type ImContext,type Row} from './context.js';
import {digest,isHumanAccount,requireCompanyAdmin,type User} from './identity.js';
import type {PersonalAgents} from './personal-agent.js';
import {teamOrigin} from './team-administration.js';

const marker='{{crewden_invite}}';

function resolveInvite(pa:PersonalAgents,b:Row,id:string) {
  const {identity}=pa.ctx;
  const active=pa.authority(b,{binding_id:b.binding_id,agent_id:b.agent_id});
  const owner=identity.user(active.owner_user_id);
  if (!isHumanAccount(pa.db,owner)) fail(403,'invite_owner_required');
  requireCompanyAdmin(owner);
  const origin=teamOrigin(pa.ctx);
  const row=one(pa.db,`SELECT i.*,p.owner_user_id FROM auth_invite_codes i LEFT JOIN pa_protected_invites p
    ON p.invite_id=i.id WHERE i.id=?`,id);
  if (!row) fail(404,'invite_not_found');
  if (row.owner_user_id!=null && (row.owner_user_id!==owner.id || row.created_by!==owner.id)) fail(403,'invite_owner_required');
  const invitation=identity.usableInvite(id,origin);
  const {invite_url:url,expires_at:expires,max_uses:limit,use_count:used}=invitation;
  const fingerprint=digest(JSON.stringify([id,active.binding_id,owner.id,invitation.created_by,invitation.created_at,url,expires,limit]));
  const summary=[identity.teamSettings().name,expires?'有效期至 '+expires:'长期有效',
    limit===null?'不限次数':`限 ${limit} 次，已用 ${used} 次`,'持有链接可免审批加入团队'].join(' · ');
  return {url,code:invitation.code,metadata:{id,fingerprint,summary}};
}

/** Freeze scope and the final address without giving the model a redeemable value. */
export function freezeInvite(pa:PersonalAgents,b:Row,id:string):Row {
  if (typeof id!=='string'||!id) fail(422,'invite_id_required');
  return resolveInvite(pa,b,id).metadata;
}

function publicationLink(ref:string) {
  return '[领取团队邀请](/join?invitation_ref='+encodeURIComponent(ref)+')';
}

/** Resolve the sole reviewed placeholder immediately before sending the approved text. */
export function renderInvite(pa:PersonalAgents,b:Row,invite:Row,content:string,external:boolean,proposalRef:string):string {
  if (!content.endsWith(marker) || content.indexOf(marker)!==content.length-marker.length) fail(422,'invalid_invitation_placeholder');
  const {url,code,metadata}=resolveInvite(pa,b,invite.id);
  if (metadata.fingerprint!==invite.fingerprint || metadata.summary!==invite.summary) fail(409,'invitation_changed');
  if (content.toUpperCase().includes(code)) fail(422,'invitation_reference_required');
  if (external && ['127.0.0.1','localhost','[::1]'].includes(new URL(url).hostname)) fail(409,'invite_share_origin_required');
  return content.slice(0,-marker.length)+(external?url:publicationLink(proposalRef));
}

/** Authorize the original human recipient, independent of who knows or forwards the URL. */
export function claimPublishedInvite(ctx:ImContext,viewer:User,ref:string) {
  const denied=()=>fail(403,'invitation_not_available');
  if (!isHumanAccount(ctx.db,viewer) || viewer.membership_status!=='active') return denied();
  const op=one(ctx.db,`SELECT p.* FROM pa_operations p JOIN messages m ON m.id=p.message_id AND m.conversation_id=p.conversation_id
    JOIN conversation_participants cp ON cp.conversation_id=m.conversation_id AND cp.user_id=?
    WHERE p.operation_id=? AND p.state='confirmed' AND instr(m.content,?)>0`,viewer.id,ref,publicationLink(ref));
  if (!op || !JSON.parse(op.audience_json).includes(viewer.id)) return denied();
  const payload=JSON.parse(op.payload_json);
  if (!payload.invite || payload.transport || !payload.owner_card_source) return denied();
  const binding=one(ctx.db,'SELECT * FROM personal_agent_bindings WHERE binding_id=?',op.binding_id);
  if (!binding || !ctx.personal) return denied();
  ctx.messaging.access(viewer,op.conversation_id);
  const {url,metadata}=resolveInvite(ctx.personal,binding,payload.invite.id);
  if (metadata.fingerprint!==payload.invite.fingerprint) fail(409,'invitation_changed');
  return {invite_url:url};
}

/** Remove echoed credentials before creating a message, receipt, search entry or model-facing event. */
export function redactPublishedInvites(db:DatabaseSync,content:string):string {
  const candidate=/(?:https?:\/\/[^\s<>]+?\/register\?invite=)?([A-Z2-9]{4}-[A-Z2-9]{4})(?:&(?:amp;)?team=[\w.!~*'()%-]*)?/gi;
  return content.replace(candidate,(match,code:string)=>{
    const invite=one(db,`SELECT id FROM auth_invite_codes WHERE code=? AND EXISTS (
      SELECT 1 FROM pa_operations p WHERE json_extract(p.payload_json,'$.invite.id')=auth_invite_codes.id
        AND json_type(p.payload_json,'$.transport')='object' AND p.state IN ('sending','confirmed','unknown'))`,code.toUpperCase());
    return invite?'[团队邀请]':match;
  });
}
