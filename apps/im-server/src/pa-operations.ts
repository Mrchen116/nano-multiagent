import {randomUUID} from 'node:crypto';
import {chatOperationGuide,chatQueries,paOperationCard,type PaOperationCard} from '@nano/product-contracts/im-personal-http';
import {sortedJsonUtf8} from '@nano/product-contracts/serialization';
import {lifecycle,requireLifecycle} from './agent-lifecycle.js';
import {fail,now,one,transaction,type Row} from './context.js';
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
    ...(row.result_json?{result:JSON.parse(row.result_json)}:{})};
}

/** Resolve and commit narrowly scoped owner actions. The PA never holds a decision token. */
export class PaOperations {
  constructor(private readonly pa:PersonalAgents){}
  private get ctx(){return this.pa.ctx;}
  private get db(){return this.pa.db;}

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
    if(row.status==='pending'&&row.expires_at<=now())return this.update(row,{status:'expired',actions:[]});
    return row;
  }

  private fromUser(user:User,id:string){
    const b=this.pa.binding(user.owner_id);
    if(!b||b.owner_user_id!==user.id||user.username.startsWith('agent:'))fail(403,'operation_owner_required');
    const row=this.record(b,id);
    this.actor(b,row.lifecycle_revision);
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

  private assertSource(b:Row,id:string) {
    if(!id)fail(403,'owner_message_required');
    this.pa.ownerMessage(b,id);
  }

  async handle(b:Row,input:Row):Promise<Row>{
    const owner=this.actor(b,input.lifecycle_revision);
    const operation=input.operation, args=input.args??{};
    const allowed=(id:string)=>!this.pa.policy(b.binding_id).excluded_conversation_ids.includes(id);
    if(input.action==='describe'){
      const operations:Record<string,string>={...chatOperationGuide};
      const tools=JSON.parse(one(this.db,'SELECT tool_allowlist_json FROM agent_profiles WHERE agent_id=?',b.agent_id)!.tool_allowlist_json);
      if(tools.includes('agent_creation'))operations['team.assemble']=teamGuide;
      if(operation&&!Object.hasOwn(operations,operation))fail(422,'unavailable_operation');
      return {operations:operation?{[operation]:operations[operation]}:operations,queries:chatQueries};
    }
    if(input.action==='query'){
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
    const lookup=()=>one(this.db,`SELECT * FROM pa_delegated_operations WHERE binding_id=? AND
      (request_key=? OR (source_id=? AND operation=? AND args_json=?)) ORDER BY request_key=? DESC LIMIT 1`,
      b.binding_id,input.request_key,input.source_message_id,operation,frozen,input.request_key);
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
    const pending=plan.requiresConfirmation;
    const card=paOperationCard.parse({
      operation_ref:id,revision:1,action:operation,title:plan.title,summary:plan.summary,
      impact:plan.impact,details:plan.details,steps:plan.steps,confirm_label:plan.confirm_label,
      status:pending?'pending':'running',actions:pending?['confirm','cancel']:[],
      expires_at:pending?new Date(Date.now()+30*60*1000).toISOString():null,
    });
    const msg=this.ctx.messaging;
    const show=pending||operation==='team.assemble';
    const dispatch=transaction(this.db,()=>{
      const message=show?msg.records.insert(b.conversation_id,msg.agentUser(b.agent_id).id,'agent',
        pending?'请核对这项操作的范围和影响。':'组队进度',[],null,'completed',{publish:false}):undefined;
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

  private receipt(owner:User,b:Row,row:Row) {
    const result=row.result_json?JSON.parse(row.result_json):undefined;
    const allowed=(id:string)=>!this.pa.policy(b.binding_id).excluded_conversation_ids.includes(id);
    if(row.operation.startsWith('chat.'))assertChatReceiptAccess(this.ctx,owner,row.operation,JSON.parse(row.args_json),result,allowed);
    if(row.operation==='team.assemble'){
      requirePaTool(this.pa,b,'agent_creation');
      if(result?.conversation_id&&(!allowed(result.conversation_id)||!this.ctx.messaging.access(owner,result.conversation_id).is_member))
        fail(403,'source_excluded');
    }
    return projection(row);
  }

  private async plan(b:Row,owner:User,operation:string,args:Row,id:string,source:string,progress:Row,previous?:unknown):Promise<OperationPlan>{
    if(operation==='team.assemble')return planTeam(this.pa,b,owner,args,id,source,progress);
    return planChatOperation(this.ctx,owner,operation,args,
      cid=>!this.pa.policy(b.binding_id).excluded_conversation_ids.includes(cid));
  }

  private update(row:Row,change:Partial<PaOperationCard>,result?:Row):Row {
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
    if(decision==='cancel')return this.update(row,{status:row.status==='pending'?'cancelled':'stopped',actions:[],impact:'已停止后续步骤，已完成的内容保持不变。'});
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
      const result=plan.executeAsync?await plan.executeAsync(check):plan.execute!();
      const pending=result.status==='pending'||result.status==='unknown';
      return this.update(row,{status:pending?'unknown':'completed',actions:pending&&row.operation==='team.assemble'?['resume','cancel']:[],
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
