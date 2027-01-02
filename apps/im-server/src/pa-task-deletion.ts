import {taskRemovalScope} from './task-removal.js';
import {conversationAccess} from './conversation-access.js';
import {fail,one,type Row} from './context.js';
import {lifecycle} from './agent-lifecycle.js';
import type {PersonalAgents} from './personal-agent.js';
import type {User} from './identity.js';
import {type OperationPlan,requirePaTool} from './pa-operations.js';

/** Task deletion is permanent. Approval covers descendants, not just the root title. */
export function planTaskDeletion(pa:PersonalAgents,b:Row,owner:User,args:Row,source:string,id:string,previous?:Row):OperationPlan {
  requirePaTool(pa,b,'task_graph');
  const {graph_id,node_id,base_revision,proposal_ref}=args;
  if(typeof graph_id!=='string'||!Number.isInteger(base_revision)||
    (node_id!==undefined&&typeof node_id!=='string')||
    Object.keys(args).some(k=>!['graph_id','node_id','base_revision','proposal_ref'].includes(k)))fail(422,'invalid_task_deletion');
  const graph=one(pa.db,'SELECT conversation_id,document_json,revision FROM task_graphs WHERE graph_id=?',graph_id);
  if(!graph||!pa.sourceAllowed(b,graph.conversation_id,'write'))fail(403,'task_not_available');
  if(graph.revision!==base_revision)fail(409,{code:'task_revision_changed',message:`task_revision_changed (passed base_revision=${base_revision}, current_revision=${graph.revision})`,current_revision:graph.revision});
  const cid=graph.conversation_id;
  const doc=JSON.parse(graph.document_json);
  const nodes:Row[]=doc.nodes;
  const root=nodes.find(n=>n.id===(node_id??doc.root_node_id));
  if(!root)fail(404,'task_not_found');
  const byAgent=root.created_by?.type==='agent'&&root.created_by.id===b.agent_id;
  if(!byAgent&&!(root.created_by?.type==='user'&&root.created_by.id===owner.id)&&!owner.is_company_admin)fail(403,'task_deletion_forbidden');
  const {ids:affected,nodes:removed,own}=taskRemovalScope(doc,root.id,b.agent_id);
  const privateChat=pa.pureOwnerPrivateDestination(b,cid);
  const direct=privateChat&&own;
  if(!direct&&!conversationAccess(pa.db,cid,owner.id)?.can_write)fail(403,'task_deletion_forbidden');
  const edges=doc.dependencies.filter((d:Row)=>affected.has(d.from)||affected.has(d.to));
  let proposal=proposal_ref??previous?.proposal;
  if(!proposal&&!privateChat){
    // Only the PA host can complete the original disclosure review after the owner decision.
    const request_key='task-delete:'+id;
    const task={action:'delete',source_message_id:source,arguments:{graph_id,node_id,base_revision,request_key}};
    const prepared=pa.actions.prepare(b,{agent_id:b.agent_id,request_key,task});
    if(!('proposal_ref' in prepared)||!prepared.proposal_ref)fail(409,'shared_task_review_required');
    proposal=prepared.proposal_ref;
  }
  const reviewed=proposal?pa.actions.operation(b,proposal):undefined;
  if(reviewed){
    pa.actions.validate(b,reviewed);
    const task=JSON.parse(reviewed.payload_json).task;
    if((proposal_ref?(reviewed.state!=='allowed'||!reviewed.verdict_ref):reviewed.state!=='prepared')||task?.action!=='delete'||task.source_message_id!==source||
       task.arguments.graph_id!==graph_id||task.arguments.node_id!==node_id||task.arguments.base_revision!==base_revision)
      fail(403,'task_review_mismatch');
  }
  return {
    title:'永久删除任务',summary:root.title,impact:'将永久删除 '+removed.length+' 项任务、关联活动和 '+edges.length+' 条依赖。此操作无法撤销。',
    confirm_label:'永久删除',requiresConfirmation:!direct,
    details:[{label:'所属会话',value:one(pa.db,'SELECT title FROM conversations WHERE id=?',cid)?.title||cid},
      ...removed.map(n=>({label:String(n.title),value:n.assignee?String(n.assignee.id):'未分派'}))],
    reviewAfterDecision:reviewed?.state==='prepared',
    snapshot:{cid,byAgent,removed,edges,revision:graph.revision,proposal,digest:reviewed?.payload_digest,audience:reviewed?.audience_json},
    execute:()=>{
      requirePaTool(pa,b,'task_graph');
      const rev=lifecycle(pa.db,b.agent_id).revision;
      if(reviewed){
        const r=pa.actions.commit(b,{agent_id:b.agent_id,proposal_ref,verdict_ref:reviewed.verdict_ref,lifecycle_revision:rev},[],{id,byAgent});
        if(r.state!=='confirmed')fail(409,'review_no_longer_valid');
        return r.result;
      }
      const actor=byAgent?{kind:'agent' as const,id:b.agent_id,node_id:b.node_id,lifecycle_revision:rev,source_message_id:source,approvedDeletion:direct?undefined:id}
        :{kind:'user' as const,id:owner.id,source_message_id:source};
      return pa.ctx.gateway.tasks.execute(actor,'delete',{graph_id,node_id:root.id,base_revision,request_key:'pa-delete:'+id});
    },
  };
}
