import {isDeepStrictEqual} from 'node:util';
import {paWorkTurn,paWorkFilter,paWorkInterrupt,turnInterruption} from '@nano/product-contracts';
import {all,fail,now,one,transaction,type ImContext,type Row} from './context.js';
import {lifecycle} from './agent-lifecycle.js';
import {workProfile,stopAgentWork,cancelAgentWork} from './work.js';
import type {User} from './identity.js';
import type {OperationPlan} from './pa-operations.js';

type Allowed=(id:string)=>boolean;
type Target={agent_id:string;session_id:string;turn_id:string};
const effects='仅针对指定主轮次，不暂缓任务，不取消其他会话、排队输入或独立工作。已发生的外部操作不会撤回。回执不能证明其他工作或输入的实际状态。';
const labels={interrupted:'已中断',ended:'已结束',stale:'目标已变化',unavailable:'当前不可用',pending:'待核实',skipped:'未执行'};
type Status=keyof typeof labels;
type Outcome=Target & {status:Status};

function checkTurnSources(ctx:ImContext,session_id:string,turn_id:string,turn:Row,allowed:Allowed){
  const {db}=ctx;
  const sources=new Set<string>();
  for (const ref of [...(turn.source_refs??[]),turn.trigger?.source]) {
    const id=ref?.conversation_id??ref?.conversationId;
    if (id) sources.add(id);
  }
  for (const {conversation_id} of all(db,`SELECT DISTINCT m.conversation_id FROM direct_message_turns d
    JOIN messages m ON m.id=d.message_id WHERE d.session_id=? AND d.turn_id=?`,session_id,turn_id)) sources.add(conversation_id);
  if ([...sources].some(id=>!allowed(id))) fail(404,'source_not_accessible');

}

function selectedTurn(ctx:ImContext,owner:User,target:Target,allowed:Allowed) {
  const {agent_id,session_id,turn_id}=target;
  const profile=workProfile(ctx,owner,agent_id,true);
  const {db}=ctx;
  const row=one(db,`SELECT s.node_id,t.payload,s.payload session FROM agent_work_sessions s
    JOIN agent_work_turns t USING(session_id) WHERE s.root_agent_id=? AND s.scope='global_main'
      AND t.session_id=? AND t.turn_id=?`,agent_id,session_id,turn_id);
  if (!row) fail(404,'work_turn_not_found');
  const turn=JSON.parse(row.payload), session=JSON.parse(row.session);
  checkTurnSources(ctx,session_id,turn_id,turn,allowed);
  const state=lifecycle(db,agent_id);
  const connection=ctx.gateway.nodes.get(profile.node_id);
  const latest=one(db,'SELECT turn_id FROM agent_work_turns WHERE session_id=? ORDER BY seq DESC LIMIT 1',session_id);
  const end=['completed','failed','cancelled','ended','interrupted'].includes(turn.status);
  const status = end ? 'ended' : !connection?.workInterruptTurn || !ctx.gateway.valid(connection) ? 'unavailable'
    : latest?.turn_id!==turn_id || !['running','waiting_permission'].includes(turn.status) ||
      row.node_id!==profile.node_id || session.retired || state.desired!=='enabled' ||
      connection.owner_id!==owner.owner_id || !turn.node_epoch || connection.node_epoch!==turn.node_epoch ? 'stale' : 'active';
  return {...target,display_name:String(profile.display_name),work_title:session.title || '主会话',started_at:turn.started_at,
    node_id:profile.node_id,node_epoch:turn.node_epoch,lifecycle_revision:state.revision,status} as const;
}

/** List only named active main turns the current owner may interrupt, without returning Work contents. */
export function queryWorkTurns(ctx:ImContext,owner:User,args:Row,allowed:Allowed):Row {
  const input=paWorkFilter.safeParse(args);
  if (!input.success) fail(422,'invalid_work_filter');
  const agent=input.data.agent_id??null;
  const rows=all(ctx.db,`SELECT a.agent_id,t.session_id,t.turn_id FROM agent_work_active_turns t
    JOIN agent_profiles a ON a.agent_id=t.root_agent_id JOIN agent_work_sessions s ON s.session_id=t.session_id
    WHERE a.owner_id=? AND a.is_stale=0 AND a.work_mode='global' AND s.scope='global_main'
      AND (? IS NULL OR a.agent_id=?) ORDER BY a.agent_id`,owner.owner_id,agent,agent);
  return {targets:rows.flatMap(row=>{
    try {
      const {agent_id,session_id,turn_id,display_name,started_at,status}=selectedTurn(ctx,owner,row as Target,allowed);
      return status==='active'?[{agent_id,session_id,turn_id,display_name,started_at}]:[];
    } catch (err) {
      if (err instanceof Error && 'statusCode' in err && [404,409].includes(Number(err.statusCode))) return [];
      throw err;
    }
  })};
}

function result(targets:Outcome[], names:string[]):Row {
  const unknown=targets.some(t=>t.status==='pending');
  const interrupted=targets.filter(t=>t.status==='interrupted').length;
  return {targets,status:unknown?'unknown':interrupted===targets.length?'interrupted':'incomplete',
    summary:targets.map((t,i)=>{
      const name=names[i]!;
      const label=names.indexOf(name)===names.lastIndexOf(name)?name:name+'（'+t.agent_id+'）';
      return label+' · 第 '+t.turn_id+' 轮'+labels[t.status];
    }).join('，'),impact:effects};
}

async function submit(ctx:ImContext,owner:User,row:Row,check_only:boolean):Promise<Outcome> {
  const {agent_id,operation_id,lifecycle_revision,node_id}=row;
  const {session_id,turn_id,node_epoch}=JSON.parse(row.target_json);
  const target={agent_id,session_id,turn_id};
  if (row.result_json) return {...target,status:JSON.parse(row.result_json).status};
  const reply=await ctx.gateway.request(node_id,'agent.work.interrupt_turn',{
    ...target,owner_id:owner.owner_id,operation_id,lifecycle_revision,node_epoch,check_only,
  }).catch(()=>({status:'pending' as const}));
  const {status}=turnInterruption.parse(reply);
  if (status!=='pending') ctx.db.prepare('UPDATE agent_work_stops SET result_json=? WHERE operation_id=? AND result_json IS NULL')
    .run(JSON.stringify({status}),operation_id);
  return {...target,status};
}

/** Reconcile an existing claim by ID. This path never submits a new interruption. */
export async function queryWorkInterrupt(ctx:ImContext,owner:User,operationId:string,allowed:Allowed):Promise<Row> {
  const rows=all(ctx.db,`SELECT * FROM agent_work_stops WHERE actor_user_id=? AND owner_id=?
    AND json_extract(target_json,'$.kind')='interrupt_turn' AND json_extract(target_json,'$.plan_id')=? ORDER BY rowid`,
    owner.id,owner.owner_id,operationId);
  if (!rows.length) fail(404,'work_interrupt_not_found');
  const targets:Outcome[]=[], names:string[]=[];
  for (const row of rows) {
    const {session_id,turn_id,node_epoch,display_name}=JSON.parse(row.target_json);
    const current=selectedTurn(ctx,owner,{agent_id:row.agent_id,session_id,turn_id},allowed);
    names.push(display_name??current.display_name);
    if (!row.result_json && (current.status==='unavailable' || current.node_id!==row.node_id || current.lifecycle_revision!==row.lifecycle_revision ||
        ctx.gateway.nodes.get(row.node_id)?.node_epoch!==node_epoch)) {
      targets.push({agent_id:row.agent_id,session_id,turn_id,status:'pending'});
    } else {
      const outcome=await submit(ctx,owner,row,true);
      // A finished Work turn proves it ended, not that our interruption caused it.
      targets.push(outcome.status==='pending' && current.status==='ended' ? {...outcome,status:'ended'} : outcome);
    }
  }
  return result(targets,names);
}

/** Freeze one ordered set of exact Work targets for a single owner instruction.
 *
 * Args:
 *   ctx: Team IM services.
 *   owner: Effective human manager.
 *   operation: Name of the narrow interruption action.
 *   args: Selected assistant, session and turn for each target.
 *   allowed: Current PA source policy.
 *   operationId: Immutable delegated operation ID.
 * Returns:
 *   A direct single-turn plan or one approval for the whole batch.
 */
export function planWorkOperation(ctx:ImContext,owner:User,operation:string,args:Row,allowed:Allowed,operationId:string):OperationPlan {
  const input=paWorkInterrupt.safeParse(args);
  if (operation!=='work.interrupt_turn' || !operationId || !input.success) fail(422,'invalid_work_targets');
  const {targets}=input.data;
  if (new Set(targets.map(t=>t.agent_id)).size!==targets.length) fail(422,'duplicate_work_target');
  const snapshot=targets.map(t=>selectedTurn(ctx,owner,t,allowed));
  const batch=targets.length>1;
  const details=snapshot.map(t=>({label:t.display_name+'（'+t.agent_id+'）',
    value:`${t.work_title} · 第 ${t.turn_id} 轮${t.started_at?' · '+t.started_at:''} · ${t.session_id}`}));

  const ready=snapshot.every(t=>t.status==='active');
  return {title:batch?'中断多位助手的当前轮次':'中断当前轮次',summary:details.map(t=>t.label).join('、'),
    impact:effects,requiresConfirmation:batch && ready,confirm_label:'中断指定轮次',snapshot,details,
    executeAsync:async check=>{
      const outcomes:Outcome[]=targets.map((t,i)=>{
        const status=snapshot[i]!.status;
        return {...t,status:status==='active'?'skipped':status};
      });
      const names=snapshot.map(t=>t.display_name);
      if (!ready) return result(outcomes,names);
      const fresh=check();
      if (!isDeepStrictEqual(snapshot,targets.map(t=>selectedTurn(ctx,fresh,t,allowed)))) fail(409,'work_target_changed');
      const rows=transaction(ctx.db,()=>snapshot.map((t,i)=>{
        const key=operationId+':interrupt:'+i;
        const target={kind:'interrupt_turn',plan_id:operationId,display_name:t.display_name,session_id:t.session_id,turn_id:t.turn_id,node_epoch:t.node_epoch};
        return one(ctx.db,`INSERT INTO agent_work_stops(operation_id,agent_id,actor_user_id,owner_id,node_id,lifecycle_revision,target_json,confirmed_at,result_json)
          VALUES(?,?,?,?,?,?,?,?,?) RETURNING *`,key,t.agent_id,owner.id,owner.owner_id,t.node_id,t.lifecycle_revision,
          JSON.stringify(target),now(),JSON.stringify({status:'skipped'}))!;
      }));
      for (const [i,row] of rows.entries()) {
        let current;
        try { current=selectedTurn(ctx,check(),targets[i]!,allowed); }
        catch (error) {
          // Loss of authorization stops the rest of the batch. Keep prior receipts.
          if (error instanceof Error && 'statusCode' in error) break;
          throw error;
        }
        if (!isDeepStrictEqual(current,snapshot[i])) {
          const status=current.status==='active'?'stale':current.status;
          outcomes[i]!.status=status;
          ctx.db.prepare('UPDATE agent_work_stops SET result_json=? WHERE operation_id=?').run(JSON.stringify({status}),row.operation_id);
          continue;
        }
        ctx.db.prepare('UPDATE agent_work_stops SET result_json=NULL WHERE operation_id=?').run(row.operation_id);
        outcomes[i]=await submit(ctx,owner,{...row,result_json:null},false);
      }
      return result(outcomes,names);
    }};
}

/** Read Work metadata and visible outputs, excluding internal prompts and model reasoning. */
export function queryWorkHistory(ctx:ImContext,owner:User,args:Row,allowed:Allowed) {
  const {agent_id,session_id,turn_id,before}=args;
  if(typeof agent_id!=='string'||(session_id!=null&&typeof session_id!=='string')||
    (turn_id!=null&&(!session_id||typeof turn_id!=='string'))||(before!=null&&!Number.isSafeInteger(before))||
    Object.keys(args).some(k=>!['agent_id','session_id','turn_id','before'].includes(k)))fail(422,'invalid_history_request');
  workProfile(ctx,owner,agent_id,false);
  const page=all(ctx.db,`SELECT t.rowid cursor,t.session_id,t.turn_id,t.payload,s.scope
    FROM agent_work_turns t JOIN agent_work_sessions s USING(session_id)
    WHERE s.root_agent_id=? AND (? IS NULL OR s.session_id=?) AND (? IS NULL OR t.turn_id=?) AND t.rowid<?
    ORDER BY t.rowid DESC LIMIT 21`,agent_id,session_id??null,session_id??null,turn_id??null,turn_id??null,before??Number.MAX_SAFE_INTEGER);
  const turns=page.slice(0,20).flatMap(row=>{
    const turn=JSON.parse(row.payload);
    try{checkTurnSources(ctx,row.session_id,row.turn_id,turn,allowed);}
    catch(error){if((error as {statusCode:number}).statusCode===404)return []; throw error;}
    const items=turn_id?all(ctx.db,`SELECT kind,payload,item_id FROM agent_work_items WHERE session_id=? AND turn_id=? ORDER BY seq LIMIT 100`,
      row.session_id,row.turn_id).flatMap<Row>(item=>{
        const p=JSON.parse(item.payload);
        if(item.kind==='tool')return [{kind:item.kind,item_id:item.item_id,name:p.name,status:p.status}];
        if(item.kind==='message'&&p.role==='assistant'&&p.text)return [{kind:item.kind,item_id:item.item_id,text:p.text}];
        return [];
      }):undefined;
    return [{session_id:row.session_id,turn_id:row.turn_id,scope:row.scope,status:turn.status,started_at:turn.started_at,ended_at:turn.ended_at,items}];
  });
  return {turns,next_before:page.length>20?page[19]!.cursor:null};
}

async function stop(ctx:ImContext,owner:User,id:string,target:Target,retry?:NonNullable<ReturnType<ImContext['gateway']['work']['stopTarget']>>) {
  const reply=retry?await stopAgentWork(ctx,owner,target.agent_id,id,retry)
    :await cancelAgentWork(ctx,owner,target.agent_id,id,target.session_id,target.turn_id);
  if(reply.status==='pending')return {status:'unknown' as const,impact:'停止结果待核实。'};
  if(reply.status!=='stopped')return {status:'stale' as const,impact:'原轮次已结束或发生变化，未暂缓任务。'};
  const paused='paused' in reply?reply.paused:undefined;
  return {status:'completed' as const,paused,impact:paused===undefined?'工作已停止。':`工作已停止，已暂缓 ${paused} 项任务。`};
}

/** Only reconcile an existing stop claim. Never choose the currently running replacement. */
export async function queryWorkStop(ctx:ImContext,owner:User,id:string,allowed:Allowed) {
  const row=one(ctx.db,'SELECT * FROM agent_work_stops WHERE operation_id=? AND actor_user_id=? AND owner_id=?',id,owner.id,owner.owner_id);
  if(!row)return;
  const saved=JSON.parse(row.target_json);
  const target={agent_id:row.agent_id,session_id:saved.session_id,turn_id:saved.turn_id};
  selectedTurn(ctx,owner,target,allowed);
  return stop(ctx,owner,id,target,saved.kind==='active_turn'?undefined:saved);
}

/** Stop with the existing cross-chat pause semantics only after an explicit card decision. */
export function planWorkStop(ctx:ImContext,owner:User,args:Row,allowed:Allowed,id:string):OperationPlan{
  const input=paWorkTurn.safeParse(args);
  if(!input.success)fail(422,'exact_work_turn_required');
  const {agent_id,session_id,turn_id}=input.data;
  const target=selectedTurn(ctx,owner,input.data,allowed);
  const retry=ctx.gateway.work.stopTarget(agent_id);
  if(target.status!=='active'||retry&&(retry.session_id!==session_id||retry.turn_id!==turn_id))
    fail(409,'work_target_changed');
  return {title:'停止工作并跨群暂缓任务',summary:`${target.display_name} · 第 ${turn_id} 轮`,requiresConfirmation:true,
    impact:'将停止当前执行，同时暂缓该助手在其他可写聊天中负责的进行中和等待中任务。已经执行的操作无法撤回。',
    details:[{label:'目标轮次',value:`${target.work_title} · 第 ${turn_id} 轮 · ${session_id}`}],
    confirm_label:'停止并暂缓',snapshot:{target,retry:retry??null},
    executeAsync:async check=>stop(ctx,check(),id,target,retry)};
}
