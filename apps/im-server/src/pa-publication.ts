import {all,fail,one,type Row} from './context.js';
import type {PersonalAgents} from './personal-agent.js';
import {requirePaTool,type OperationPlan,PaOperations} from './pa-operations.js';

/** The review verdict and the private decision apply to exactly the same publication. */
export function planPublication(pa:PersonalAgents,b:Row,args:Row,source:string):OperationPlan {
  if(!args.proposal_ref||Object.keys(args).length!==1)fail(422,'reviewed_proposal_required');
  const op=pa.actions.operation(b,args.proposal_ref);
  const payload=JSON.parse(op.payload_json), {recipient}=JSON.parse(op.evidence_json);
  if(!['prepared','allowed'].includes(op.state)||payload.owner_card_source!==source)fail(403,'reviewed_proposal_required');
  pa.actions.validate(b,op);
  const audience=recipient.members.map((m:Row)=>[m.display_name??m.name,m.user_id].filter(Boolean).join(' '));
  const identity=payload.representation==='owner'?'代你发送':'个人助手发送';
  const preview=payload.invite?payload.content.replace('{{crewden_invite}}','领取团队邀请（受保护链接）'):payload.content;
  return {title:'确认发送',summary:identity+' · '+recipient.name,
    impact:payload.invite?'收件人可以领取团队邀请。'+payload.invite.summary:'发送后对方可能保留或转发内容。',confirm_label:'确认发送',
    details:[
      {label:'发送身份',value:payload.representation==='owner'?'代你发送':'个人助手'},
      {label:'收件位置',value:[recipient.channel,recipient.name,op.conversation_id,payload.in_thread_of,payload.transport?.destination.source_id].filter(Boolean).join(' · ')},
      {label:'可见成员',value:audience.join('、')+(recipient.additional_readers?'（另有其他可读成员）':'')},
      {label:'内容',value:preview},
      ...payload.attachment_snapshots.map((a:Row)=>({label:'附件',value:a.file_name+' · '+a.byte_size+' B · '+a.sha256})),
      ...(payload.invite?[{label:'团队邀请',value:payload.invite.id}]:[]),
    ],requiresConfirmation:true,snapshot:{proposal:op.operation_id,digest:op.payload_digest,verdict:op.verdict_ref,audience:op.audience_json},
  };
}

/** Only the original host receives continuation references, never the model. */
export function approvedDeliveries(pa:PersonalAgents,b:Row){
  return all(pa.db,`SELECT d.id decision_ref,p.operation_id proposal_ref,p.verdict_ref FROM pa_delegated_operations d
    JOIN pa_operations p ON p.binding_id=d.binding_id AND json_extract(d.snapshot_json,'$.proposal')=p.operation_id
    WHERE d.operation IN ('message.send','task.delete') AND d.binding_id=? AND d.status='running' AND p.state IN ('prepared','allowed')`,b.binding_id);
}

function publicationCard(pa:PersonalAgents,op:Row){
  return one(pa.db,`SELECT * FROM pa_delegated_operations WHERE binding_id=? AND operation IN ('message.send','task.delete')
    AND json_extract(snapshot_json,'$.proposal')=?`,op.binding_id,op.operation_id);
}

export function requirePublicationDecision(pa:PersonalAgents,b:Row,op:Row,ref:string){
  const row=publicationCard(pa,op);
  if(!row||row.status!=='running'||row.id!==ref||row.node_epoch!==b.node_epoch)fail(403,'owner_card_required');
  new PaOperations(pa).assertSource(b,row.source_id);
  requirePaTool(pa,b,'crewden');
  if(row.operation==='task.delete')requirePaTool(pa,b,'task_graph');
  const snapshot=JSON.parse(row.snapshot_json);
  if(snapshot.digest!==op.payload_digest||(snapshot.verdict&&snapshot.verdict!==op.verdict_ref)||snapshot.audience!==op.audience_json)fail(409,'publication_changed');
  return {decision:'confirm',decided_by:b.owner_user_id,operation_ref:row.id,revision:row.revision,
    source_message_id:row.source_id,conversation_id:op.conversation_id};
}

export function publicationResult(pa:PersonalAgents,op:Row,state:string,result?:Row){
  const row=publicationCard(pa,op);
  if(!row||!['running','unknown'].includes(row.status))return;
  const status=state==='confirmed'?'completed':state==='not_sent'?'failed':'unknown';
  const task=row.operation==='task.delete';
  const impact=task?(status==='completed'?'任务已删除。':'任务未删除。请重新核对任务和权限。'):
    status==='completed'?'已发送。':status==='failed'?'未发送。':'发送结果待核实，请勿重复发送。';
  new PaOperations(pa).update(row,{status,impact},result);
}
