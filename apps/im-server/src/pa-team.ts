import {teamAssembly} from '@nano/product-contracts/im-personal-http';
import {fail,one,type Row} from './context.js';
import {PersonalAgentCreation} from './personal-agent-creation.js';
import type {PersonalAgents} from './personal-agent.js';
import {requirePaTool,type OperationPlan} from './pa-operations.js';
import type {User} from './identity.js';

export const teamGuide='Create or reuse owned assistants and open a private group as the owner. {title,agents:[{display_name,initial_role?,workspace_root?} or {agent_id}],pinned?:boolean,node_id?:string}. Prefer a new default folder. The PA stays outside.';

/** Freeze real node defaults, and keep the original slot keys on recovery. */
export async function planTeam(pa:PersonalAgents,b:Row,owner:User,args:Row,id:string,source:string,progress:Row,single=false):Promise<OperationPlan>{
  const parsed=teamAssembly.safeParse(args);
  if(!parsed.success)fail(422,'invalid_team_plan');
  const {agents,title,pinned,node_id=b.node_id}=parsed.data;
  const creates=agents.some(item=>'display_name' in item);
  if(creates)requirePaTool(pa,b,'agent_creation');
  const options=creates?await new PersonalAgentCreation(pa,()=>fail(403,'not_a_create')).handle(b,{action:'options',target_node_id:node_id}):undefined;
  if(options&&!options.defaults.main_runtime)fail(409,'node_runtime_unavailable');
  const node=options?.nodes.find((n:Row)=>n.node_id===node_id);
  const slots=agents.map((item,index)=>{
    if('agent_id' in item){
      const a=one(pa.db,`SELECT agent_id,display_name,profile_version,collaboration_scope FROM agent_profiles a
        WHERE agent_id=? AND owner_id=? AND is_stale=0 AND NOT EXISTS
        (SELECT 1 FROM personal_agent_bindings WHERE agent_id=a.agent_id)`,item.agent_id,b.owner_id);
      if(!a)fail(403,'team_agent_unavailable');
      return {agent_id:item.agent_id,name:String(a.display_name),existing:a,config:null};
    }
    const agent_id='team-'+id+'-'+index;
    const {extra_tools=[],extra_features=[],...creation}=item;
    const defaults=options!.defaults;
    const features={...defaults.features,...Object.fromEntries(extra_features.map(key=>[key,true]))};
    const tool_allowlist=[...new Set([...defaults.tool_allowlist,...extra_tools])];
    return {agent_id,name:item.display_name,extras:[...extra_tools,...extra_features],config:{...defaults,...creation,features,tool_allowlist,agent_id,collaboration_scope:'owner_only',
      ...(item.workspace_root?{confirm_existing_workspace:true}:{})}};
  });
  if(new Set(slots.map(x=>x.agent_id)).size!==slots.length)fail(422,'duplicate_team_member');
  const grants=slots.flatMap(s=>[
    ...(s.config?.workspace_root?[s.name+'将能读写已有目录 '+s.config.workspace_root]:[]),
    ...(s.extras?.length?[s.name+'将获得额外能力 '+s.extras.join('、')]:[]),
  ]);
  const impact=grants.length?grants.join('。')+(single?'。批准前不会创建助手。':'。批准前不会创建助手或群聊。'):
    single?'创建一位新的私有助手。':'你将是群主，只有你和所选助手入群。';
  const steps=()=>slots.map((s,i)=>({label:s.name,value:String(s.config?.initial_role??(s.config?'新建私有助手':'已有助手')),
    status:!s.config?'已选定':progress.agents?.[i]?'已创建':progress.waiting===i?'待核实':'未创建'}));
  const details=slots.flatMap(s=>s.config?[{label:s.name,value:[node?.alias||node?.node_name||node_id,s.config.main_runtime,
    s.config.default_model,s.config.reasoning_effort,s.config.workspace_root||'新建默认目录',s.config.initial_role,'私有'].filter(Boolean).join(' · ')}]:[]);
  return {title:single?'创建助手':'组建'+title,summary:single?title:'建立私密群「'+title+'」'+(pinned?'并为你置顶。':'。'),details,impact,
    requiresConfirmation:grants.length>0,steps:steps(),confirm_label:single?'确认创建助手':'确认创建并建群',snapshot:{node_id,slots,title,pinned},
    executeAsync:async check=>{
      const save=()=>pa.db.prepare("UPDATE pa_delegated_operations SET progress_json=? WHERE id=? AND status='running'").run(JSON.stringify(progress),id);
      const guard=()=>{check();if(creates)requirePaTool(pa,b,'agent_creation');};
      const creator=new PersonalAgentCreation(pa,guard,true);
      progress.agents??={};
      if(single&&!slots[0]?.config)fail(422,'new_agent_required');
      for(const [i,slot] of slots.entries()){
        guard();
        if(!slot.config||progress.agents[i])continue;
        progress.waiting=i; save();
        const outcome=await creator.handle(b,{action:'create',request_key:'team:'+id+':'+i,
          source_message_id:source,target_node_id:node_id,configuration:slot.config});
        if(outcome.status!=='created'){
          if(outcome.status==='deleted'||outcome.status==='rejected'){
            delete progress.waiting;
            save();
            const reason=outcome.status==='deleted'?'已被删除':outcome.error?.code==='workspace_confirmation_required'
              ?'的目录授权未获电脑确认':'未能创建，电脑已拒绝本次配置';
            return {status:'failed',steps:steps().map((s,j)=>j===i?{...s,status:outcome.status==='deleted'?'已删除':'已拒绝'}:s),
              impact:slot.name+reason+'。已完成的步骤保留，请核对后重新交办。'};
          }
          return {status:'unknown',steps:steps(),impact:slot.name+'的创建结果待核实，后续步骤尚未执行。'};
        }
        progress.agents[i]=outcome.agent.agent_id;
        if(single)progress.urls=outcome.urls;
        delete progress.waiting;save();
      }
      guard();
      for(const slot of slots){
        const a=one(pa.db,'SELECT * FROM agent_profiles WHERE agent_id=? AND owner_id=? AND is_stale=0',slot.agent_id,b.owner_id);
        if(!a||(slot.existing&&slot.existing.profile_version!==a.profile_version)||
          (slot.config&&a.collaboration_scope!=='owner_only'))fail(409,'team_member_changed');
      }
      if(single)return {agent_id:slots[0]!.agent_id,urls:progress.urls,steps:steps(),impact:'助手已创建，只有你和你名下的助手可以联系。'};
      if(!progress.conversation_id){
        // Persist the group ID with its members so a lost pin receipt cannot duplicate a group.
        pa.ctx.messaging.prepareCreateConversation(owner,{title,type:'group',visibility:'private',
          participants:slots.map(slot=>({type:'agent',id:slot.agent_id}))},false,cid=>{
            progress.conversation_id=cid;
            save();
          }).execute();
      }
      const cid=progress.conversation_id;
      if(pa.policy(b.binding_id).excluded_conversation_ids.includes(cid))fail(403,'source_excluded');
      const chat=pinned?pa.ctx.messaging.updateConversation(owner,cid,{is_pinned:true}):pa.ctx.messaging.conversation(cid,owner.id);
      return {conversation_id:cid,agent_ids:slots.map(slot=>slot.agent_id),steps:steps(),pinned:chat.is_pinned,creator_id:chat.creator_id,
        impact:'你是群主，成员为你和所选助手。'+(pinned?'群已在你的聊天列表置顶。':'')};
    }};
}
