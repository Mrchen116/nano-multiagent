import {identityHttp} from '@nano/product-contracts/im-identity-http';
import {sortedJsonUtf8} from '@nano/product-contracts/serialization';
import {fail, type ImContext, type Row} from './context.js';
import {isHumanAccount, requireCompanyAdmin, type User} from './identity.js';
import {teamStorage} from './media.js';
import type {OperationPlan} from './pa-operations.js';
import {changeMember, listTeamMembers, teamMember, teamOrigin, updateTeam} from './team-administration.js';

export const adminQueries: readonly string[] = ['team.overview', 'team.members', 'team.invites', 'team.storage', 'team.usage'];
export const adminOperationGuide: Record<string,string> = {
  'team.overview': '查询团队名称、欢迎简介、实际准入方式、人数和上限。无需参数。',
  'team.members': '查询成员、申请、角色、设备和助手数量。可传 status (active/pending/rejected/suspended)、cursor。重置登录链接由管理员本人在团队成员页领取。',
  'team.invites': '查询与成员页相同的邀请码、完整链接、备注、期限和次数。可传 status (active/expired/exhausted/revoked)、cursor。',
  'team.storage': '查询团队与成员存储容量及是否已满。无需参数。',
  'team.usage': '查可用的汇总统计，可传 days (30/90)、channel、platform、version。不可代替用户同意采集。',
  'team.settings': '仅传要修改的 name、welcome_note、public_application_enabled、open_join_enabled 或 open_join_max_members (可空)。扩大准入范围需本人确认。',
  'team.invite': '创建后默认在主人私聊直接给出邀请码、原始完整链接、期限和次数，遵循主人另有的交付要求。不要自动发给别人。必传 expires_in_hours 和 max_uses (整数，明确长期或不限次数时对应项传 null)，可选 note。主人明确要求不要在聊天展示时传 show_in_chat=false。超过 7 天、长期、不限次数须确认。缺条件先问，不得代填或传目标收件人。',
  'team.revoke_invite': '撤销指定邀请，传 invite_id。不会移除已加入者。',
  'team.approve': '通过单个申请，传 user_id，须本人点卡。',
  'team.reject': '拒绝单个申请，传 user_id，须本人点卡。',
  'team.suspend': '停用单个有效成员，传 user_id，须本人点卡。不可停用所有者或最后一名管理员。',
};

function admin(ctx:ImContext, owner:User) {
  const actor = ctx.identity.user(owner.id);
  if (!isHumanAccount(ctx.db, actor)) fail(403, 'administrator_required');
  requireCompanyAdmin(actor);
  ctx.identity.requireSpace(actor, 'company:default');
  return actor;
}

function fields(args:Row, keys:string[]) {
  if (Object.keys(args).some(key => !keys.includes(key))) fail(422, 'invalid_arguments');
}

/** Read only the administrator projections available to the requesting human. */
export async function queryAdminOperation(ctx: ImContext, owner: User, operation: string, args: Row): Promise<Row> {
  const actor = admin(ctx, owner);
  const {identity} = ctx;
  if (operation === 'team.members') {
    const parsed = identityHttp.members.query.strict().safeParse(args);
    if (!parsed.success) fail(422,'invalid_member_query');
    return listTeamMembers(identity, parsed.data.status, parsed.data.cursor);
  }
  if (operation === 'team.invites') {
    fields(args,['cursor','status']);
    const rows = ctx.identity.listInvites(teamOrigin(ctx)).filter(item => (!args.status || item.status === args.status) && item.id > (args.cursor ?? ''))
      .sort((a,b) => a.id < b.id ? -1 : 1);
    return {invites:rows.slice(0,50),next_cursor:rows.length > 50 ? rows[49]!.id : null};
  }
  if (operation === 'team.usage') {
    fields(args,['days','channel','version','platform']);
    if (![30,90].includes(args.days ?? 30) || ['channel','platform','version'].some(k => args[k] !== undefined && typeof args[k] !== 'string')) fail(422,'invalid_usage_query');
    const usage = ctx.usage;
    if (!usage || !(await usage.preference(actor.owner_id,{extended:true,teamOwner:false})).summary_available) return {available:false};
    const summary = await usage.summary(args.days ?? 30, {channel:args.channel,platform:args.platform,version:args.version},true);
    admin(ctx,owner);
    return {available:true,summary};
  }
  fields(args,[]);
  if (operation === 'team.storage') return teamStorage(ctx,actor);
  if (operation === 'team.overview') {
    const settings=identity.teamSettings();
    return {...settings,...identity.publicAdmissionState(),active_member_count:identity.activeMemberCount(),
      pending_request_count:identity.pendingRequestCount(),effective_open_join_limit:identity.effectiveOpenJoinLimit(settings.open_join_max_members)};
  }
  fail(422,'unknown_query');
}

function admission(open:boolean, apply:boolean, limit:number|null) {
  if (!open) return apply ? '公开申请，须管理员审批' : '仅持邀请可加入';
  return limit === null ? '任何人都能免审批加入，人数不限' : `有效成员不足 ${limit} 人时免审批加入，达到上限后转为申请审批`;
}

function settingsPlan(ctx:ImContext, actor:User, args:Row): OperationPlan {
  const parsed=identityHttp.updateTeamSettings.body.strict().safeParse(args);
  if (!parsed.success || !Object.keys(args).length) fail(422,'invalid_team_patch');
  const {identity}=ctx;
  const current=identity.teamSettings();
  const next=identity.previewTeamSettings(actor,parsed.data);
  const before=identity.effectiveOpenJoinLimit(current.open_join_max_members);
  const after=identity.effectiveOpenJoinLimit(next.openJoinMaxMembers);
  const wider = (!current.public_application_enabled && next.publicApplicationEnabled)
    || (next.openJoinEnabled && (!current.open_join_enabled || (before !== null && (after === null || after > before))));
  const title='修改团队设置';
  const summary=[current.name, args.name !== undefined ? '新名称 '+next.name : '',
    args.welcome_note !== undefined ? '欢迎简介 '+(next.welcomeNote || '清空') : ''].filter(Boolean).join(' · ');
  const impact=admission(current.open_join_enabled,current.public_application_enabled,before)+' → '+
    admission(next.openJoinEnabled,next.publicApplicationEnabled,after)+'。邀请仍可直接加入。';
  return {title, summary, impact, details:[], requiresConfirmation:wider, confirm_label:'确认修改准入设置',
    snapshot:{current,next,role:identity.teamRole(actor)}, execute:()=>{
      const authorized=admin(ctx,actor);
      if (sortedJsonUtf8(identity.teamSettings())!==sortedJsonUtf8(current)) fail(409,'team_settings_changed');
      const settings=updateTeam(ctx,authorized,parsed.data);
      return {settings,summary:'已更新 '+settings.name,impact:'团队成员页与加入入口使用最新设置。'+
        admission(settings.open_join_enabled,settings.public_application_enabled,identity.effectiveOpenJoinLimit(settings.open_join_max_members))};
    }};
}

function invitePlan(ctx:ImContext, actor:User, args:Row): OperationPlan {
  const {show_in_chat=true,...input}=args;
  if(typeof show_in_chat!=='boolean')fail(422,'invalid_invite_delivery');
  const parsed=identityHttp.createInvite.body.strict().safeParse(input);
  if (!parsed.success || parsed.data.expires_in_hours===undefined || parsed.data.max_uses===undefined) fail(422,'invite_duration_and_limit_required');
  const {expires_in_hours:hours,max_uses:uses,note}=parsed.data;
  const origin=teamOrigin(ctx);
  if (!origin || (ctx.soloMode && ['127.0.0.1','localhost','[::1]'].includes(new URL(origin).hostname))) fail(409,'invite_share_origin_required');
  const name=ctx.identity.teamSettings().name;
  const summary=[name, note, hours===null?'长期有效':`${hours} 小时内有效`,uses===null?'不限次数':`限 ${uses} 次`].filter(Boolean).join(' · ');
  const requiresConfirmation=hours===null || hours>168 || uses===null;
  return {title:'生成团队邀请',summary,impact:`持有邀请的人可跳过审批加入团队。团队管理员也可在成员页查看，地址为 ${origin}。`,
    details:[],confirm_label:'确认生成邀请',requiresConfirmation,
    snapshot:{name,origin,show_in_chat,input:parsed.data,role:ctx.identity.teamRole(actor)}, execute:()=>{
      admin(ctx,actor);
      if (teamOrigin(ctx)!==origin) fail(409,'invite_origin_changed');
      const invite=ctx.identity.createInvite(actor.id,{note,maxUses:uses,expiresInHours:hours},origin);
      // The original PA turn has ended when the owner confirms. Complete that same card.
      const impact=requiresConfirmation && show_in_chat
        ? `邀请码 ${invite.code} · 邀请链接 ${invite.invite_url}`
        : '邀请已生成，团队成员管理页也可查看、复制和撤销。';
      return {invite,summary,impact};
    }};
}

/** Prepare a frozen plan. A later owner decision rebuilds the same snapshot before executing. */
export function planAdminOperation(ctx:ImContext, owner:User, operation:string, args:Row): OperationPlan {
  const actor=admin(ctx,owner);
  const {identity}=ctx;
  if (operation==='team.settings') return settingsPlan(ctx,actor,args);
  if (operation==='team.invite') return invitePlan(ctx,actor,args);
  if (operation==='team.revoke_invite') {
    fields(args,['invite_id']);
    const invite=ctx.identity.listInvites(teamOrigin(ctx)).find(item=>item.id===args.invite_id);
    if (!invite) fail(404,'invite_not_found');
    return {title:'撤销团队邀请', summary:invite.note, impact:'已加入成员不受影响。', details:[], requiresConfirmation:false, snapshot:invite,
      execute:()=>{
        admin(ctx,actor);
        identity.revokeInvite(invite.id,teamOrigin(ctx));
        return {invite_id:invite.id,status:'revoked',impact:'邀请已撤销，已加入的成员不受影响。'};
      }};
  }
  if (!['team.approve','team.reject','team.suspend'].includes(operation)) fail(422,'unknown_operation');
  fields(args,['user_id']);
  if (typeof args.user_id!=='string') fail(422,'member_id_required');
  const member=teamMember(identity,args.user_id);
  const action=operation.slice('team.'.length);
  const suspend=action==='suspend';
  if (!member || member.membership_status!==(suspend?'active':'pending')) fail(409,'member_ineligible');
  if (suspend && (identity.teamRole(member)==='owner' || (member.is_company_admin &&
    identity.get("SELECT COUNT(*) n FROM users WHERE membership_status='active' AND is_company_admin=1")!.n<=1))) fail(409,'protected_administrator');
  const name=identity.teamSettings().name;
  const verb=suspend?'停用':action==='approve'?'通过':'拒绝';
  const access=`${member.node_count} 台电脑、${member.agent_count} 位助手`;
  const account=`${member.display_name} · @${member.username}`;
  const impact=suspend ? `将立即撤销全部登录会话和节点访问，${access} 的团队服务将中断。历史和配置保留，设备不会关机或转交。`
    : action==='approve' ? '通过后该账号将获得团队成员访问权限。' : '拒绝后无法直接恢复这份申请。';
  return {title:verb+(suspend?'团队成员':'加入申请'),summary:`${account} · ${name} · ${suspend?'有效':'待审批'}`,
    impact,details:[],confirm_label:'确认'+verb,requiresConfirmation:true,snapshot:{name,member,role:identity.teamRole(actor)},
    executeAsync:async revalidate=>{
      const fresh=admin(ctx,revalidate());
      if (sortedJsonUtf8(teamMember(identity,member.id)??null)!==sortedJsonUtf8(member)) fail(409,'member_changed');
      let updated: User;
      try {
        updated=await changeMember(ctx,fresh.id,member.id,action);
      } catch (error) {
        if (!suspend || identity.user(member.id)?.membership_status!=='suspended') throw error;
        return {user_id:member.id, membership_status:'suspended', summary:account, status:'unknown',
          impact:'账号已停用。实时连接和节点访问是否已全部断开仍待核实。'};
      }
      return {user_id:member.id,membership_status:updated.membership_status,summary:account,
        impact:suspend?`已撤销登录和节点访问，${access} 的团队服务已暂停。历史和配置已保留。`:`已${verb}加入申请。`};
    }};
}
