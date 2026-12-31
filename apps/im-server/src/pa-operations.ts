import {soloGuide,planSolo,querySolo} from './pa-solo-operations.js';
import {settingGuide,settingQueries,querySetting,planSetting} from './pa-settings-operations.js';
import {planPublication} from './pa-publication.js';
import {accountOperationGuide,accountQueries,queryAccountOperation,planAccountOperation} from './pa-account-operations.js';
import {desktopOperationGuide,queryDesktopStatus,planDesktopOperation} from './pa-desktop-operations.js';
import {connectionQueries,connectionOperationGuide,planConnectionOperation,queryConnectionOperation,readConnectionReceipt} from './pa-connection-operations.js';
import {planTaskDeletion} from './pa-task-deletion.js';
import {adminOperationGuide,adminQueries,queryAdminOperation,planAdminOperation} from './pa-admin-operations.js';
import {requireCompanyAdmin} from './identity.js';
import {agentOperationGuide,planAgentOperation,queryPaProfile} from './pa-agent-operations.js';
import {planWorkStop,queryWorkHistory,planWorkOperation,queryWorkTurns,queryWorkInterrupt} from './pa-work-operations.js';
import {randomUUID} from 'node:crypto';
import {chatOperationGuide,chatQueries,paOperationCard,type PaOperationCard} from '@nano/product-contracts/im-personal-http';
import {sortedJsonUtf8} from '@nano/product-contracts/serialization';
import {lifecycle,requireLifecycle} from './agent-lifecycle.js';
import {all,fail,now,one,transaction,type Row} from './context.js';
import type {User} from './identity.js';
import type {PersonalAgents} from './personal-agent.js';
import {assertChatReceiptAccess,planChatOperation,queryChatOperation} from './pa-chat-operations.js';
import {planTeam,teamGuide} from './pa-team.js';

type Decision='confirm'|'cancel'|'resume';
export interface OperationPlan {
  title:string;
  summary:string;
  impact:string;
  details:PaOperationCard['details'];
  steps?:PaOperationCard['steps'];
  confirm_label?:string;
  requiresConfirmation:boolean;
  reviewAfterDecision?:boolean;
  snapshot:unknown;
  execute?:()=>Row;
  executeAsync?:(revalidate:()=>User)=>Promise<Row>;
}

export function requirePaTool(pa:PersonalAgents,b:Row,tool:string) {
  const row=one(pa.db,'SELECT tool_allowlist_json FROM agent_profiles WHERE agent_id=? AND owner_id=? AND is_stale=0',b.agent_id,b.owner_id);
  if(!row||!JSON.parse(row.tool_allowlist_json).includes(tool)) fail(403,'pa_tool_disabled');
}

function projection(row:Row) {
  const card:PaOperationCard=JSON.parse(row.card_json);
  return {operation_ref:row.id,action:row.operation,status:card.status,revision:card.revision,
    summary:card.summary,impact:card.impact,steps:card.steps,
    ...(row.message_id&&card.actions.length>0?{owner_notified:true,reply_guidance:'The card already shows the steps and choices. End here. Do not repeat its request or status. The owner may have already acted.'}:{}),
    ...(row.result_json?{result:JSON.parse(row.result_json)}:{})};
}

/** Resolve and commit narrowly scoped owner actions. The PA never holds a decision token. */
export class PaOperations {
  constructor(private readonly pa:PersonalAgents){}
  private get ctx(){return this.pa.ctx;}
  private get db(){return this.pa.db;}

  /** One IM process owns the local database. Never automatically repeat interrupted writes. */
  recoverInterrupted(){
    for(const row of all(this.db,"SELECT * FROM pa_delegated_operations WHERE status='running' AND operation NOT LIKE 'desktop.%'")){
      if(row.operation==='message.send'||row.operation==='task.delete'&&JSON.parse(row.snapshot_json).proposal){
        const original=one(this.db,'SELECT state FROM pa_operations WHERE operation_id=? AND binding_id=?',JSON.parse(row.snapshot_json).proposal,row.binding_id);
        if(original&&['prepared','allowed'].includes(original.state))continue;
        if(original?.state==='confirmed'){
          this.update(row,{status:'completed',actions:[],impact:row.operation==='message.send'?'已发送。':'任务已删除。'});
          continue;
        }
      }
      this.update(row,{status:'unknown',actions:row.operation==='team.assemble'?['resume','cancel']:[],impact:'服务中断，结果待核实。'});
    }
  }

  private actor(b:Row,revision:unknown):User {
    const active=this.pa.authority(b,{agent_id:b.agent_id,binding_id:b.binding_id});
    requireLifecycle(this.db,active.agent_id,revision);
    requirePaTool(this.pa,active,'crewden');
    const owner=this.ctx.identity.user(active.owner_user_id);
    if(!owner||owner.membership_status!=='active'||owner.username.startsWith('agent:'))fail(403,'owner_unavailable');
    return owner;
  }

  private record(b:Row,id:string):Row {
    if(!id)fail(422,'operation_ref_required');
    const row=one(this.db,'SELECT * FROM pa_delegated_operations WHERE binding_id=? AND id=?',b.binding_id,id);
    if(!row)fail(404,'operation_not_found');
    if(['pending','needs_owner'].includes(row.status)&&row.expires_at&&row.expires_at<=now())return this.update(row,{status:'expired',actions:[]});
    if(row.operation.startsWith('desktop.')&&row.status==='running'&&row.expires_at&&row.expires_at<=now())
      return this.update(row,{status:'unknown',actions:[],impact:'本机已领取，结果待核实。请在指定电脑上检查。'});
    return row;
  }

  fromUser(user:User,id:string){
    const b=this.pa.binding(user.owner_id);
    if(!b||b.owner_user_id!==user.id||user.username.startsWith('agent:'))fail(403,'operation_owner_required');
    const row=this.record(b,id);
    const current=this.actor(b,row.lifecycle_revision);
    if(row.operation==='account.update_policies'||Object.hasOwn(adminOperationGuide,row.operation))requireCompanyAdmin(current);
    if(row.operation.startsWith('desktop.'))requirePaTool(this.pa,b,'node_management');
    return {b,row};
  }

  view(user:User,id:string):PaOperationCard {
    return JSON.parse(this.fromUser(user,id).row.card_json);
  }

  async decide(user:User,id:string,input:{revision:number;decision:Decision}):Promise<PaOperationCard>{
    const {b,row}=this.fromUser(user,id);
    if(row.revision!==input.revision)fail(409,'operation_revision_changed');
    const current=await this.advance(b,row,input.decision);
    return JSON.parse(current.card_json);
  }

  assertSource(b:Row,id:string) {
    if(!id)fail(403,'owner_message_required');
    this.pa.ownerMessage(b,id);
  }

  async handle(b:Row,input:Row):Promise<Row>{
    const owner=this.actor(b,input.lifecycle_revision);
    const operation=input.operation, args=input.args??{};
    const allowed=(id:string)=>!this.pa.policy(b.binding_id).excluded_conversation_ids.includes(id);
    if(input.action==='describe'){
      const operations:Record<string,string>={...(this.ctx.soloMode&&owner.is_solo_owner?soloGuide:{}),...settingGuide,
        'account.usage_consent':'Read current statistics consent and availability. Only the user can change it.',...accountOperationGuide,
        'pa.incidents':'List visible security incidents and their status. No arguments. Decisions require the owner.',
        'pa.blocks':'Show blocked contacts. No arguments. Only the owner can unblock.',...desktopOperationGuide,'desktop.status':'List your computers, optional node_id.',...connectionOperationGuide,...chatOperationGuide,...agentOperationGuide,...(owner.is_company_admin?adminOperationGuide:{}),
        'work.history':'Inspect visible Work by agent_id, optional session_id, turn_id and numeric before cursor. Select a turn to see public outputs and tool statuses.',
        'work.stop':'Explicit broad stop: agent_id. Also pauses tasks in other chats. Never use for a single-turn interruption.',
        'work.active_turns':'Find running main turns by optional agent_id. Select the current session_id and turn_id.',
        'work.interrupt_turn':'Stop precisely the requested main turn(s). Submit all targets in ONE call {targets:[{agent_id,session_id,turn_id}]}. Never split batches. Does not pause other tasks.'};
      const tools=JSON.parse(one(this.db,'SELECT tool_allowlist_json FROM agent_profiles WHERE agent_id=?',b.agent_id)!.tool_allowlist_json);
      // Both send identities are fixed Global PA tools. The original disclosure path checks scope.
      operations['message.send']='For a consequential commitment, new disclosure or forwarding a protected invitation. Pass {conversation_id,text,as_owner?,attachments?,invite_id?,in_thread_of?}. Use a known chat. The system appends the invitation. Requires review and an owner card.';
      if(!owner.is_company_admin)delete operations['account.update_policies'];
      if(!tools.includes('node_management'))for(const key of Object.keys(operations))if(key.startsWith('node.')||key.startsWith('desktop.')||key.startsWith('solo.'))delete operations[key];
      if(!tools.includes('agent_management'))for(const key of Object.keys(operations))if(key.startsWith('agent.'))delete operations[key];
      if(tools.includes('task_graph'))operations['task.delete']='For private or shared tasks use this operation with graph_id, optional node_id, base_revision. The owner can delegate deletion of their own task in a writable chat even if the PA did not create it. Owner card and shared disclosure review are automatic.';
      if(tools.includes('agent_creation')){
        operations['team.assemble']=teamGuide;
        operations['agent.create']='Create one private Agent with optional existing directory. {display_name,initial_role?,node_id?,workspace_root?,extra_tools?:string[],extra_features?:(computer_use|plugin_management)[]}. Existing directories and extra permissions require an owner approval card.';
      }
      if(operation&&!Object.hasOwn(operations,operation))fail(422,'unavailable_operation');
      return {operations:operation?{[operation]:operations[operation]}:operations,queries:['account.usage_consent','solo.hosting','solo.devices','pa.incidents','pa.blocks',...settingQueries,...accountQueries,"desktop.status",...connectionQueries,...(owner.is_company_admin?adminQueries:[]),...chatQueries,"pa.profile","work.active_turns","work.history"].filter(key=>Object.hasOwn(operations,key))};
    }
    if(input.action==='query'){
      if(operation==='solo.devices'||operation==='solo.hosting'){
        requirePaTool(this.pa,b,'node_management');
        return querySolo(this.ctx,owner,operation,args);
      }
      if(operation==='account.usage_consent'){
        if(Object.keys(args).length)fail(422,'unexpected_arguments');
        if(!this.ctx.usage)return {available:false};
        const {enabled,available,suspended,team_enabled,team_suspended,summary_available,retention_days}=await this.ctx.usage.preference(owner.owner_id,{extended:true,teamOwner:this.ctx.identity.teamRole(owner)==='owner'});
        this.actor(b,input.lifecycle_revision);
        return {enabled,available,suspended,team_enabled,team_suspended,summary_available,retention_days};
      }
      if(operation==='pa.blocks'||operation==='pa.incidents'){
        if(Object.keys(args).length)fail(422,'unexpected_arguments');
        if(operation==='pa.blocks')return this.pa.blockedContacts(b.owner_id);
        const items=this.pa.incidents(b.owner_id).items.filter(r=>this.pa.sourceAllowed(b,r.conversation_id));
        return {items:items.map(({id,category,status,conversation_id,source_message_id})=>({id,category,status,conversation_id,source_message_id}))};
      }
      if(settingQueries.includes(operation)){
        const result=await querySetting(this.pa,b,owner,operation,args);
        this.actor(b,input.lifecycle_revision);
        return result;
      }
      if(accountQueries.includes(operation))return queryAccountOperation(this.ctx,owner,operation,args,allowed);
      if(operation==='desktop.status'){
        requirePaTool(this.pa,b,'node_management');
        return queryDesktopStatus(this.ctx,owner,args);
      }
      if(connectionQueries.includes(operation)){
        const result=await queryConnectionOperation(this.pa,b,owner,operation,args);
        this.actor(b,input.lifecycle_revision);
        return result;
      }
      if(adminQueries.includes(operation)){
        const result=await queryAdminOperation(this.ctx,owner,operation,args);
        requireCompanyAdmin(this.actor(b,input.lifecycle_revision));
        return result;
      }
      if(operation==='pa.profile'){
        if(Object.keys(args).length)fail(422,'invalid_profile_query');
        const result=await queryPaProfile(this.pa,b);
        this.actor(b,input.lifecycle_revision);
        return result;
      }
      if(operation==='work.history')return queryWorkHistory(this.ctx,owner,args,cid=>this.pa.sourceAllowed(b,cid));
      if(operation==='work.active_turns')return queryWorkTurns(this.ctx,owner,args,cid=>this.pa.sourceAllowed(b,cid));
      if(!chatQueries.includes(operation))fail(422,'unknown_query');
      return queryChatOperation(this.ctx,owner,operation,args,allowed);
    }
    if(['status','resume','cancel'].includes(input.action)){
      const ref=input.operation_ref??(input.action==='status'&&input.source_message_id&&input.request_key?
        one(this.db,'SELECT id FROM pa_delegated_operations WHERE binding_id=? AND source_id=? AND request_key=?',
          b.binding_id,input.source_message_id,input.request_key)?.id:undefined);
      const row=this.record(b,ref);
      this.assertSource(b,row.source_id);
      if(input.action==='status')return this.receipt(owner,b,row);
      this.assertSource(b,input.source_message_id);
      if(row.source_id===input.source_message_id)fail(403,'new_owner_message_required');
      return projection(await this.advance(b,row,input.action,input.source_message_id));
    }
    if(input.action!=='request'||!input.request_key||!operation)fail(422,'invalid_operation_request');
    this.assertSource(b,input.source_message_id);
    const frozen=sortedJsonUtf8(args);
    const lookup=()=>{
    if(operation==='work.interrupt_turn'&&one(this.db,`SELECT 1 FROM pa_delegated_operations
      WHERE binding_id=? AND source_id=? AND operation=? AND args_json!=?`,b.binding_id,input.source_message_id,operation,frozen))
      fail(409,'interrupt_target_set_changed');
    return one(this.db,`SELECT * FROM pa_delegated_operations WHERE binding_id=? AND
      (request_key=? OR (source_id=? AND operation=? AND args_json=?)) ORDER BY request_key=? DESC LIMIT 1`,
      b.binding_id,input.request_key,input.source_message_id,operation,frozen,input.request_key);
    };
    const existing=lookup();
    if(existing){
      if(existing.operation!==operation||existing.args_json!==frozen||existing.source_id!==input.source_message_id)fail(409,'operation_request_key_conflict');
      return this.receipt(owner,b,this.record(b,existing.id));
    }
    const guard=this.pa.authorizationGuard(b);
    const id=randomUUID();
    const plan=await this.plan(b,owner,operation,args,id,input.source_message_id,{});
    this.actor(b,input.lifecycle_revision);
    this.assertSource(b,input.source_message_id);
    if(guard!==this.pa.authorizationGuard(b))fail(409,'owner_instruction_changed');
    if(lookup())return this.handle(b,input);
    const handoff=operation.startsWith('desktop.');
    const pending=plan.requiresConfirmation||handoff;
    const card=paOperationCard.parse({
      operation_ref:id,revision:1,action:operation,title:plan.title,summary:plan.summary,
      impact:plan.impact,details:plan.details,steps:plan.steps,confirm_label:plan.confirm_label,
      status:handoff?'needs_owner':pending?'pending':'running',actions:handoff?['cancel']:pending?['confirm','cancel']:[],
      expires_at:pending?new Date(Date.now()+30*60*1000).toISOString():null,
    });
    const msg=this.ctx.messaging;
    const show=pending||operation==='team.assemble';
    const dispatch=transaction(this.db,()=>{
      const message=show?msg.records.insert(b.conversation_id,msg.agentUser(b.agent_id).id,'agent',
        handoff?'请在指定电脑上继续。':pending?'请核对这项操作的范围和影响。':'组队进度',[],null,'completed',{publish:false}):undefined;
      this.db.prepare(`INSERT INTO pa_delegated_operations(id,binding_id,source_id,request_key,operation,
        owner_guard,lifecycle_revision,node_epoch,args_json,snapshot_json,message_id,status,card_json,expires_at,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,b.binding_id,input.source_message_id,input.request_key,operation,
        guard,lifecycle(this.db,b.agent_id).revision,b.node_epoch,frozen,sortedJsonUtf8(plan.snapshot),
        message?.id??null,card.status,JSON.stringify(card),card.expires_at,now());
      if(!message)return;
      const hydrated=msg.message(message.id);
      return {hydrated,frame:msg.records.chatEvent(b.conversation_id,message.id,{type:'message.completed',data:hydrated},'completed',false)};
    });
    if(dispatch){msg.publishMessages([dispatch.hydrated],{deferDelivery:true});msg.publishCommitted(dispatch.frame);}
    const row=this.record(b,id);
    return projection(pending?row:await this.run(b,row,plan));
  }

  private async receipt(owner:User,b:Row,row:Row) {
    const result=row.result_json?JSON.parse(row.result_json):undefined;
    const allowed=(id:string)=>!this.pa.policy(b.binding_id).excluded_conversation_ids.includes(id);
    if(row.operation==='account.update_policies'||Object.hasOwn(adminOperationGuide,row.operation))requireCompanyAdmin(owner);
    if(row.operation==='message.retry'||row.operation==='account.set_avatar'){
      const args=JSON.parse(row.args_json);
      if(!this.pa.sourceAllowed(b,args.conversation_id))fail(403,'source_excluded');
      if(row.operation==='message.retry'&&row.status==='unknown'&&result){
        const current=queryAccountOperation(this.ctx,owner,'message.retry_status',{...args,retry_count:result.retry_count},allowed);
        if(current.status!=='unknown')return projection(this.update(row,{status:current.status,impact:current.impact},current));
      }
    }
    if(row.operation.startsWith('node.')||row.operation.startsWith('solo.'))requirePaTool(this.pa,b,'node_management');
    if(Object.hasOwn(connectionOperationGuide,row.operation)&&result&&['unknown','needs_owner'].includes(row.status)){
      const current=await readConnectionReceipt(this.pa,b,owner,row,result);
      this.actor(b,row.lifecycle_revision);
      const status=current.status==='pending'?'unknown':current.status;
      if(status!==row.status||current.impact!==result.impact)return projection(this.update(row,{status,impact:current.impact},current));
    }
    if(row.operation.startsWith('chat.'))assertChatReceiptAccess(this.ctx,owner,row.operation,JSON.parse(row.args_json),result,allowed);
    if(row.operation==='team.assemble'||row.operation==='agent.create'){
      requirePaTool(this.pa,b,'agent_creation');
      if(result?.conversation_id&&(!allowed(result.conversation_id)||!this.ctx.messaging.access(owner,result.conversation_id).is_member))
        fail(403,'source_excluded');
    }
    if(row.operation==='task.delete'){
      const cid=JSON.parse(row.snapshot_json).cid;
      if(!this.pa.sourceAllowed(b,cid))fail(403,'source_excluded');
    }
    if(row.operation.startsWith('agent.')&&row.operation!=='agent.create')requirePaTool(this.pa,b,'agent_management');
    if(row.operation==='agent.delete'&&row.status==='unknown'&&result){
      const r=one(this.db,'SELECT state FROM agent_deletions WHERE request_id=? AND agent_id=? AND owner_id=?',result.request_id,result.agent_id,b.owner_id);
      if(r&&['deleted','failed'].includes(r.state))return projection(this.update(row,{status:r.state==='deleted'?'completed':'failed',
        impact:r.state==='deleted'?'助手已删除。':'删除失败，请核实进度。'}, {...result,state:r.state,status:r.state}));
    }
    if(row.operation==='work.interrupt_turn')planWorkOperation(this.ctx,owner,row.operation,JSON.parse(row.args_json),cid=>this.pa.sourceAllowed(b,cid),row.id);
    if(row.operation==='work.interrupt_turn'&&row.status==='unknown'){
      const checked=await queryWorkInterrupt(this.ctx,owner,row.id,cid=>this.pa.sourceAllowed(b,cid));
      this.actor(b,row.lifecycle_revision);
      if(checked.status!=='unknown')return projection(this.update(row,{status:checked.status==='interrupted'?'completed':'failed',
        summary:checked.summary,impact:checked.impact??checked.summary},checked));
    }
    return projection(row);
  }

  private async plan(b:Row,owner:User,operation:string,args:Row,id:string,source:string,progress:Row,previous?:unknown):Promise<OperationPlan>{
    if(operation==='solo.revoke_device'||operation==='solo.update_hosting'){
      requirePaTool(this.pa,b,'node_management');
      return planSolo(this.ctx,owner,operation,args);
    }
    if(operation==='agent.remove_schedule'||operation==='agent.plugin')return planSetting(this.pa,b,owner,operation,args);
    if(operation==='message.send')return planPublication(this.pa,b,args,source);
    if(Object.hasOwn(accountOperationGuide,operation)&&!accountQueries.includes(operation))
      return planAccountOperation(this.ctx,owner,operation,args,cid=>!this.pa.policy(b.binding_id).excluded_conversation_ids.includes(cid));
    if(Object.hasOwn(desktopOperationGuide,operation)){
      requirePaTool(this.pa,b,'node_management');
      return planDesktopOperation(this.ctx,owner,operation,args,b.node_id);
    }
    if(Object.hasOwn(connectionOperationGuide,operation)&&!connectionQueries.includes(operation))
      return planConnectionOperation(this.pa,b,owner,operation,args,source,id);
    if(Object.hasOwn(adminOperationGuide,operation)&&!adminQueries.includes(operation))return planAdminOperation(this.ctx,owner,operation,args);
    if(Object.hasOwn(agentOperationGuide,operation)&&operation!=='pa.profile')return planAgentOperation(this.pa,b,owner,operation,args,source);
    if(operation==='work.interrupt_turn')return planWorkOperation(this.ctx,owner,operation,args,cid=>this.pa.sourceAllowed(b,cid),id);
    if(operation==='work.stop')return planWorkStop(this.ctx,owner,args,cid=>this.pa.sourceAllowed(b,cid),id);
    if(operation==='task.delete')return planTaskDeletion(this.pa,b,owner,args,source,id,previous as Row|undefined);
    if(operation==='agent.create'){
      const {node_id,...agent}=args;
      if(Object.hasOwn(agent,'agent_id'))fail(422,'invalid_agent_creation_fields');
      return planTeam(this.pa,b,owner,{title:agent.display_name,agents:[agent],node_id},id,source,progress,true);
    }
    if(operation==='team.assemble')return planTeam(this.pa,b,owner,args,id,source,progress);
    return planChatOperation(this.ctx,owner,operation,args,
      cid=>!this.pa.policy(b.binding_id).excluded_conversation_ids.includes(cid));
  }

  update(row:Row,change:Partial<PaOperationCard>,result?:Row):Row {
    // A stale membership card must not present the former membership as current.
    if(change.status==='stale'&&['team.approve','team.reject','team.suspend'].includes(row.operation)){
      const {name,member}=JSON.parse(row.snapshot_json);
      change={...change,summary:member.display_name+' · @'+member.username+' · '+name,
        impact:'成员状态或管理条件已变化，本次未执行。请到团队成员页核对最新状态。'};
    }
    const card=paOperationCard.parse({...JSON.parse(row.card_json),...change,revision:row.revision+1});
    const saved=this.db.prepare(`UPDATE pa_delegated_operations SET revision=?,status=?,card_json=?,result_json=COALESCE(?,result_json)
      WHERE id=? AND revision=? RETURNING *`).get(card.revision,card.status,JSON.stringify(card),result?JSON.stringify(result):null,row.id,row.revision);
    if(!saved)fail(409,'operation_revision_changed');
    if(row.message_id){
      const cid=one(this.db,'SELECT conversation_id FROM messages WHERE id=?',row.message_id)?.conversation_id;
      if(cid)this.ctx.messaging.records.chatEvent(cid,row.message_id,{type:'pa.operation.updated',data:{conversation_id:cid,message_id:row.message_id,pa_operation:card}});
    }
    return saved;
  }

  private async advance(b:Row,row:Row,decision:Decision,newSource?:string) {
    const card:PaOperationCard=JSON.parse(row.card_json);
    if(!card.actions.includes(decision))fail(409,'operation_decision_unavailable');
    if(decision==='cancel'){
      // A delayed creation receipt may have arrived since the recovery card was shown.
      // Stopping only reads the original receipt. It must never dispatch another create.
      if(row.operation==='team.assemble'){
        const slot=JSON.parse(row.progress_json).waiting;
        const step=card.steps?.[slot];
        if(step&&step.status==='待核实'){
          const receipt=one(this.db,`SELECT o.status FROM pa_agent_creations c
            JOIN agent_config_operations o ON o.operation_id=c.operation_id
            WHERE c.binding_id=? AND c.request_key=?`,row.binding_id,'team:'+row.id+':'+slot);
          if(receipt?.status==='committed')step.status='已创建';
          if(receipt?.status==='rejected')step.status='已拒绝';
        }
      }
      return this.update(row,{status:['pending','needs_owner'].includes(row.status)?'cancelled':'stopped',
        steps:card.steps,actions:[],impact:'已停止后续步骤，已完成的内容保持不变。'});
    }
    this.assertSource(b,row.source_id);
    if(row.node_epoch!==b.node_epoch||(!newSource&&decision==='confirm'&&this.pa.authorizationGuard(b)!==row.owner_guard))
      return this.update(row,{status:'stale',actions:[],impact:'原计划已失效，请重新核对目标与范围。'});
    const owner=this.actor(b,row.lifecycle_revision);
    const guard=this.pa.authorizationGuard(b);
    let plan:OperationPlan;
    try{
      plan=await this.plan(b,owner,row.operation,JSON.parse(row.args_json),row.id,row.source_id,JSON.parse(row.progress_json),JSON.parse(row.snapshot_json));
    }catch(error){
      if(decision!=='confirm')throw error;
      return this.update(row,{status:'stale',actions:[],impact:'操作对象或可用条件已改变，请重新核对。'});
    }
    if(this.record(b,row.id).revision!==row.revision)fail(409,'operation_revision_changed');
    this.actor(b,row.lifecycle_revision);
    if(sortedJsonUtf8(plan.snapshot)!==row.snapshot_json||this.pa.authorizationGuard(b)!==guard)
      return this.update(row,{status:'stale',actions:[],impact:'原计划已失效，请重新核对目标与范围。'});
    const claimed=this.update(row,{status:'running',expires_at:null,actions:[]});
    this.db.prepare('UPDATE pa_delegated_operations SET owner_guard=? WHERE id=?').run(guard,row.id);
    return this.run(b,{...claimed,owner_guard:guard},plan);
  }

  private async run(b:Row,row:Row,plan:OperationPlan):Promise<Row>{
    const check=()=>{
      const owner=this.actor(b,row.lifecycle_revision);
      this.assertSource(b,row.source_id);
      if(this.pa.authorizationGuard(b)!==row.owner_guard||this.record(b,row.id).status!=='running')fail(409,'owner_instruction_changed');
      return owner;
    };
    try{
      check();
      if(row.operation==='message.send'||plan.reviewAfterDecision){
        this.pa.wake(b);
        return row;
      }
      const result=plan.executeAsync?await plan.executeAsync(check):plan.execute!();
      const pending=result.status==='pending'||result.status==='unknown';
      return this.update(row,{status:pending?'unknown':result.status==='stale'?'stale':result.status==='needs_owner'?'needs_owner':result.status==='incomplete'||result.status==='failed'?'failed':'completed',actions:pending&&row.operation==='team.assemble'?['resume','cancel']:[],
        ...(result.steps?{steps:result.steps}:{}),...(result.conversation_id?{result_conversation_id:result.conversation_id}:{}),
        ...(result.summary?{summary:result.summary}:{}),impact:result.impact??(pending?'结果尚待核实。':'已完成。')},result);
    }catch(err){
      if(this.record(b,row.id).revision!==row.revision)throw err;
      const recover=row.operation==='team.assemble';
      const progress=JSON.parse(this.record(b,row.id).progress_json);
      const steps=plan.steps?.map((s,i)=>progress.agents?.[i]?{...s,status:'已创建'}:progress.waiting===i?{...s,status:'待核实'}:s);
      if(recover){
        const groupReady=steps?.every(s=>s.status==='已创建'||s.status==='已选定');
        return this.update(row,{status:'failed',actions:['resume','cancel'],steps,
          resume_label:progress.conversation_id?'重试置顶':groupReady?'重试建群和置顶':'核实后继续',
          impact:progress.conversation_id?'群已建好，置顶未完成。':groupReady?'助手均已就绪，建群未完成。':'已保留已完成步骤，继续前将核实原结果。'});
      }
      this.update(row,{status:'failed',actions:[],impact:'操作未完成，请核实当前条件。'});
      throw err;
    }
  }
}
