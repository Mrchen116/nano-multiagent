import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { agentProcessingFailedNoticeSchema } from '@nano/product-contracts';
import { settingsHttp } from '@nano/product-contracts/im-settings-http';
import { sortedJsonUtf8 } from '@nano/product-contracts/serialization';
import { formatAccountProfile, readPolicies, updateAccount, updatePolicies } from './account-settings.js';
import { isViewerAgentOwner } from './agent-health.js';
import { lifecycle } from './agent-lifecycle.js';
import { fail, one, type ImContext, type Row } from './context.js';
import { isHumanAccount, requireCompanyAdmin, type User } from './identity.js';
import type { OperationPlan } from './pa-operations.js';
import { clearUserAvatar, setUserAvatar, MAX_AVATAR_BYTES } from './user-avatars.js';

type Allowed = (id:string) => boolean;
export const accountQueries: readonly string[] = ['account.profile', 'account.policies', 'message.retry_status'];
export const accountOperationGuide: Record<string,string> = {
  'account.profile': '查询主人账号资料、昵称、签名、语言、本人电脑和当前默认电脑，无参数。登录、安全凭据与授权需本人操作。',
  'account.update': '仅传要修改的 display_name、signature（公开单行签名，空字符串清除）、locale（账号语言）或 default_entry_node_id（本人电脑，null 恢复自动选择）。',
  'account.set_avatar': '将主人选定的站内图片设为公开头像。传 conversation_id、message_id、attachment_index（从 0 开始）。须本人确认。',
  'account.clear_avatar': '移除主人自定义头像，恢复显示名首字母，无参数。须本人确认。',
  'account.policies': '查询团队兼容策略的存档值，无参数。这些字段不保证实际运行时采用。',
  'account.update_policies': '管理员更新兼容策略，仅传要修改的 default_model、max_turn_per_run、max_attachment_size_mb、retention_days、audit_level 或 rate_limit_per_min。须本人确认。',
  'message.retry': '重试名下助手明确处理失败的原消息，传 conversation_id 和 notice_message_id（失败系统提示）。可能重复外部操作，须本人确认。重投后回查原提示。',
  'message.retry_status': '查处理结果，传 conversation_id 和 notice_message_id，可传 retry_count 核对指定尝试。',
};

function fields(args:Row, allowed:string[]) {
  if (Object.keys(args).some(key => !allowed.includes(key))) fail(422,'unexpected_account_field');
}

function source(ctx:ImContext, owner:User, cid:string, id:string, allowed:Allowed) {
  if (!cid || !id || typeof cid!=='string' || typeof id!=='string' || !allowed(cid)) fail(403,'source_excluded');
  ctx.messaging.access(owner,cid,undefined,'read');
  const message = ctx.messaging.records.conversationMessage(cid,id);
  const binding = ctx.personal?.binding(owner.owner_id);
  if (!binding || !ctx.personal?.messageAllowed(binding,message)) fail(403,'source_not_accessible');
  return message;
}

function failure(ctx:ImContext, owner:User, args:Row, allowed:Allowed) {
  const cid=args.conversation_id;
  if (typeof cid!=='string' || typeof args.notice_message_id!=='string') fail(422,'failure_notice_required');
  const row=one(ctx.db,`SELECT n.*,a.display_name,a.profile_version,a.node_id FROM agent_failure_notices n
    JOIN agent_profiles a ON a.agent_id=n.failed_agent_id
    JOIN relay_tasks r ON r.relay_task_id=n.relay_task_id AND r.status='failed'
    WHERE n.notice_message_id=? AND n.conversation_id=?`,args.notice_message_id,cid);
  if (!row || !isViewerAgentOwner(ctx.db,owner.id,row.failed_agent_id)) fail(403,'owner_failure_notice_required');
  const original=source(ctx,owner,cid,row.source_message_id,allowed);
  const notice=agentProcessingFailedNoticeSchema.safeParse(ctx.messaging.records.conversationMessage(cid,row.notice_message_id).system_notice);
  if (!notice.success || notice.data.agent_id!==row.failed_agent_id || notice.data.source_message_id!==row.source_message_id)
    fail(404,'failure_notice_not_found');
  return {row,original,notice:notice.data};
}

/** Read no authentication or error details through the delegated account surface. */
export function queryAccountOperation(ctx:ImContext, owner:User, operation:string, args:Row, allowed:Allowed):Row {
  if (operation==='message.retry_status') {
    fields(args,['conversation_id','notice_message_id','retry_count']);
    const {row,notice}=failure(ctx,owner,args,allowed);
    if (args.retry_count!==undefined && args.retry_count!==row.retry_count) fail(409,'retry_attempt_changed');
    const state=notice.retry_state;
    return {retry_count:row.retry_count,retry_state:state,status:state==='recovered'?'completed':state==='failed'?'failed':'unknown',
      impact:state==='recovered'?'助手已重新处理完成。':state==='failed'?'助手处理失败。':'已提交重试，结果仍待核实。'};
  }
  fields(args,[]);
  if (operation==='account.profile') return settingsHttp.account.response.parse(formatAccountProfile(owner));
  if (operation==='account.policies') return readPolicies(ctx,owner);
  fail(422,'unknown_account_query');
}

function avatarPlan(ctx:ImContext, owner:User, args:Row, allowed:Allowed, clear:boolean): OperationPlan {
  fields(args,clear?[]:['conversation_id','message_id','attachment_index']);
  const resolve=()=>{
    if (clear) return null;
    const {conversation_id:cid,attachment_index:index,message_id:id}=args;
    if (!Number.isSafeInteger(index) || index<0) fail(422,'attachment_index_required');
    const msg=source(ctx,owner,cid,id,allowed);
    const match=msg.attachments[index]?.url?.match(/^\/im\/v1\/conversations\/([^/]+)\/(?:images|attachments)\/([\w-]+)$/);
    if (!match || match[1]!==cid) fail(404,'attachment_not_found');
    const image=one(ctx.db,'SELECT * FROM message_images WHERE conversation_id=? AND image_id=?',cid,match[2]);
    if (!image || !['image/png','image/jpeg','image/webp'].includes(image.content_type) || image.byte_size>MAX_AVATAR_BYTES) fail(422,'invalid_avatar_image');
    return image;
  };
  const image=resolve();
  const title=clear?'移除账号头像':'更换账号头像';
  const summary=owner.display_name+' · @'+owner.username+(image?` · ${image.file_name}（第 ${args.attachment_index+1} 个附件）`:'');
  return {title,summary,requiresConfirmation:true,details:[],confirm_label:clear?'确认移除头像':'确认更换头像',
    snapshot:{avatar:owner.avatar_version,image_id:image?.image_id??null,digest:image?.sha256??null,summary},
    impact:(clear?'将恢复显示名首字母。':'图片将从中心裁剪为方形。')+'团队成员和有权查看的聊天对象将看到新头像，原自定义头像将被移除。',
    executeAsync:async revalidate=>{
      const check=()=>{
        const user=revalidate();
        const current=resolve();
        if (user.avatar_version!==owner.avatar_version || current?.image_id!==image?.image_id || current?.sha256!==image?.sha256) fail(409,'avatar_scope_changed');
        return user;
      };
      if (!image) {
        await clearUserAvatar(ctx,owner,check);
        return {avatar_version:null,impact:'已移除自定义头像，恢复显示名首字母。'};
      }
      const bytes=await readFile(join(dirname(ctx.dbPath),'message-images',image.storage_name));
      if (createHash('sha256').update(bytes).digest('hex')!==image.sha256) fail(409,'attachment_snapshot_changed');
      const updated=await setUserAvatar(ctx,owner,bytes,image.content_type,check);
      return {avatar_version:updated.avatar_version,impact:'已更换账号头像。'};
    }};
}

const policyNames = {default_model:'默认模型',max_turn_per_run:'单次轮数上限',max_attachment_size_mb:'附件上限（MB）',
  retention_days:'保留天数',audit_level:'审计级别',rate_limit_per_min:'每分钟请求上限'};

/** Apply reversible patches directly, with an owner decision for publication, policy or replay risk. */
export function planAccountOperation(ctx:ImContext,owner:User,operation:string,args:Row,allowed:Allowed):OperationPlan {
  if (!isHumanAccount(ctx.db,owner)) fail(403,'human_account_required');
  if (operation==='account.update') {
    if (!Object.keys(args).length || !settingsHttp.updateAccount.bodySchema.strict().safeParse({display_name:owner.display_name,...args}).success)
      fail(422,'invalid_account_patch');
    return {title:'修改个人资料',summary:owner.display_name,impact:'仅修改指定资料。',details:[],requiresConfirmation:false,snapshot:args,
      executeAsync:async revalidate=>{
        const user=revalidate();
        const updated=updateAccount(ctx,user,{display_name:user.display_name,...args});
        const profile=settingsHttp.account.response.parse(updated);
        return {profile,changed_fields:Object.keys(args),summary:profile.display_name,
          impact:args.locale!==undefined?'账号语言已保存，设备的本地语言偏好保持不变。':'已保存指定的个人资料。'};
      }};
  }
  if (operation==='account.set_avatar' || operation==='account.clear_avatar')
    return avatarPlan(ctx,owner,args,allowed,operation==='account.clear_avatar');
  if (operation==='account.update_policies') {
    requireCompanyAdmin(owner);
    const current=readPolicies(ctx,owner);
    const parsed=settingsHttp.updatePolicies.bodySchema.strict().safeParse({...current,...args});
    if (!Object.keys(args).length || !parsed.success || !parsed.data.default_model.trim()) fail(422,'invalid_policy_patch');
    const keys=Object.keys(args) as (keyof typeof current)[];
    const details=keys.map(key=>({label:policyNames[key],value:`${current[key]} → ${parsed.data[key]}`}));
    return {title:'修改团队系统策略',summary:ctx.identity.teamSettings().name+' · '+details.map(d=>d.label+' '+d.value).join('，'),
      requiresConfirmation:true,confirm_label:'确认保存策略',details:[],snapshot:{current,next:parsed.data,team:ctx.identity.teamSettings().name},
      impact:'将更新全团队的策略存档。实际模型、配额与数据留存仍由各服务的配置决定。',
      executeAsync:async revalidate=>{
        const fresh=revalidate();
        if (sortedJsonUtf8(readPolicies(ctx,fresh))!==sortedJsonUtf8(current)) fail(409,'policy_changed');
        return {policies:updatePolicies(ctx,fresh,parsed.data),impact:'已保存团队策略，不代表各服务已采用。'};
      }};
  }
  if (operation!=='message.retry') fail(422,'unknown_account_operation');
  fields(args,['conversation_id','notice_message_id']);
  const inspect=()=>{
    const {row,original,notice}=failure(ctx,owner,args,allowed);
    if (notice.retry_state!=='failed' || row.active_retry_relay_id || notice.retry_interrupted) fail(409,'confirmed_failure_required');
    const state=lifecycle(ctx.db,row.failed_agent_id);
    if (state.desired!=='enabled') fail(409,'agent_disabled');
    return {agent:row.failed_agent_id,name:row.display_name,node:row.node_id,profile:row.profile_version,revision:state.revision,
      source:row.source_message_id,relay:row.relay_task_id,attempt:row.retry_count,at:original.created_at,
      sender:original.sender.display_name || original.sender.id,
      digest:createHash('sha256').update(sortedJsonUtf8([original.content,original.attachments])).digest('hex')};
  };
  const snapshot=inspect();
  return {title:'重新处理失败消息',summary:`由 ${snapshot.name} 重新处理 ${snapshot.sender} 于 ${snapshot.at} 发送的消息`,details:[],
    impact:'将把原消息再次交给这位助手。上次处理失败前已发出的消息或已执行的外部操作可能重复。',requiresConfirmation:true,
    confirm_label:'确认重新处理',snapshot,
    executeAsync:async revalidate=>{
      const fresh=revalidate();
      if (sortedJsonUtf8(inspect())!==sortedJsonUtf8(snapshot)) fail(409,'retry_scope_changed');
      ctx.messaging.retryFailedProcessing(fresh,args.conversation_id,args.notice_message_id);
      return queryAccountOperation(ctx,fresh,'message.retry_status',{...args,retry_count:snapshot.attempt+1},allowed);
    }};
}
