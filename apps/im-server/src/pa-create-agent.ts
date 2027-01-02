import {paCreateAgent} from '@nano/product-contracts/im-control-http';
import {fail,type Row} from './context.js';
import {isSoloPersonalOnly} from './identity.js';
import {PersonalAgentCreation} from './personal-agent-creation.js';
import {sensitiveTools} from './personal-agent-management.js';
import type {PersonalAgents} from './personal-agent.js';
import {requirePaTool,type OperationPlan} from './pa-operations.js';

const scopeLabels = {owner_only:'私有',project:'项目级',team:'团队公开'};

export const createAgentGuide = 'Create ONE assistant. {display_name,initial_role?,node_id?,workspace_root?,main_runtime?,runtime_mode?,default_model?,collaboration_scope?}. Default private (owner_only), new folder, and engine default permission mode. Use agent_creation options for eligible configuration fields (including available_modes). No agent_id or confirmation fields. Existing folder, non-default runtime_mode, and extra privileges (extra_tools, extra_features) require a separate owner decision for this assistant. Use the same tool and key for status.';

function outcome(row:Row):Row {
  if(row.status==='created'){
    const agent=row.agent;
    return {status:'completed',agent_id:agent.agent_id,display_name:agent.display_name,
      collaboration_scope:agent.collaboration_scope,node_id:agent.node_id,urls:row.urls,impact:'已创建助手「'+agent.display_name+'」。'};
  }
  if(row.status==='not_started')return {status:'failed',reason:'not_started',impact:'没有提交创建请求。'};
  if(row.status==='rejected'||row.status==='deleted'){
    const reason=row.status==='deleted'?'该助手已被删除。':row.error?.code==='workspace_confirmation_required'
      ?'电脑拒绝了目录授权。':'电脑已拒绝本次创建。';
    return {status:'failed',impact:reason+'请重新核对。',reason:row.error?.code??row.status};
  }
  return {status:'unknown',impact:'创建结果待核实，请勿重复创建。'};
}

/** Reconcile an accepted creation without starting it or reopening a hidden direct chat. */
export async function checkCreatedAgent(pa:PersonalAgents,b:Row,id:string):Promise<Row>{
  const creator=new PersonalAgentCreation(pa,()=>fail(403,'status_only'));
  return outcome(await creator.handle(b,{action:'status',request_key:'create:'+id}));
}

/** Freeze the exact single assistant and any new grants on the owner's card. */
export async function planAgentCreation(pa:PersonalAgents,b:Row,args:Row,id:string,source:string):Promise<OperationPlan>{
  requirePaTool(pa,b,'agent_creation');
  const parsed=paCreateAgent.safeParse(args);
  if(!parsed.success)fail(422,'invalid_agent_creation_fields');
  const {node_id=b.node_id,extra_tools=[],extra_features=[],...fields}=parsed.data;
  if((fields.tool_allowlist&&extra_tools.length)||(fields.features!==undefined&&extra_features.length))fail(422,'ambiguous_creation_grants');
  const collaboration_scope=fields.collaboration_scope??'owner_only';
  if(isSoloPersonalOnly(pa.ctx)&&collaboration_scope!=='owner_only')fail(409,'private_agent_required');
  const {defaults,nodes}=await new PersonalAgentCreation(pa,()=>fail(403,'options_only')).handle(b,{action:'options',target_node_id:node_id});
  const node=nodes.find((n:Row)=>n.node_id===node_id);
  const runtime=fields.main_runtime??defaults.main_runtime;
  if(!runtime)fail(409,'node_runtime_unavailable');
  const model=fields.default_model===undefined?(runtime===defaults.main_runtime?defaults.default_model:null):fields.default_model;
  const tool_allowlist=fields.tool_allowlist??[...new Set([...defaults.tool_allowlist,...extra_tools])];
  const features={...defaults.features,...fields.features,...Object.fromEntries(extra_features.map(key=>[key,true]))};
  const configuration={...defaults,...fields,agent_id:'created-'+id,collaboration_scope,main_runtime:runtime,default_model:model,
    tool_allowlist,features,...(fields.workspace_root?{confirm_existing_workspace:true}:{})};
  const added=tool_allowlist.filter((key:string)=>!defaults.tool_allowlist.includes(key)&&(sensitiveTools.has(key)||key.startsWith('mcp__')));
  const grants=[...added,...['computer_use','plugin_management'].filter(k=>features[k]&&!defaults.features[k])];
  const effects=[];
  if(fields.workspace_root)effects.push(fields.display_name+'将能读写已有目录 '+fields.workspace_root);
  if(fields.runtime_mode){
    const sharedNote = collaboration_scope !== 'owner_only' ? '（该助手为共享/团队可见助手，请确认风险）' : '';
    effects.push(`将使用指定权限模式 ${fields.runtime_mode}${sharedNote}`);
  }
  if(grants.length)effects.push('将获得额外能力 '+[...new Set(grants)].join('、'));
  const details=[
    {label:'运行配置',value:[node?.alias||node?.node_name||node_id,runtime,model??'引擎默认模型',configuration.reasoning_effort,scopeLabels[collaboration_scope]].filter(Boolean).join(' · ')},
    ...(fields.runtime_mode ? [{label:'权限模式',value:String(fields.runtime_mode)}] : []),
    {label:'职责',value:fields.initial_role||'暂未指定'},
  ];
  if(fields.signature_mode==='manual')details.push({label:'公开签名',value:fields.description||'空'});
  return {title:'创建助手',summary:fields.display_name,details,confirm_label:'确认创建助手',
    requiresConfirmation:effects.length>0,snapshot:{node_id,configuration,grants},
    impact:effects.length?effects.join('。')+'。仅授权创建这位助手。':'创建一位'+scopeLabels[collaboration_scope]+'助手。',
    executeAsync:async check=>{
      const guard=()=>{check();requirePaTool(pa,b,'agent_creation');};
      guard();
      const creator=new PersonalAgentCreation(pa,guard,true);
      return outcome(await creator.handle(b,{action:'create',request_key:'create:'+id,
        source_message_id:source,target_node_id:node_id,configuration}));
    }};
}
