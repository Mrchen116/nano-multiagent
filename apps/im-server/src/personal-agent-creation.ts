import {randomUUID} from 'node:crypto';
import {sortedJsonUtf8} from '@nano/product-contracts/serialization';
import {definitionsForRole, featureClosure, sanitizeStaticToolAllowlist} from '@nano/product-contracts/capabilities';
import {all, one, fail, now, type Row} from './context.js';
import {isSoloPersonalOnly} from './identity.js';
import type {PersonalAgents} from './personal-agent.js';
import {createAgent, requireCreationMode, nodeMainRuntime, readNodeCreationCapabilities, requireOwnedNode} from './agent-creation.js';
import {parseConfigurationInput} from './configuration-input.js';
import {configurationOperations} from './configuration-assembly.js';
import {sensitiveTools} from './personal-agent-management.js';
import {profileResponse} from './control.js';
import {readAgentProfile,readConfigOperation} from './configuration-records.js';
import {requireSettingsNodeOnline} from './agent-settings.js';

const fields = {
  agent_id:'Required stable unique Agent ID. Keep it unchanged while recovering this request.',
  display_name:'Required visible name.',description:'Optional private note. Never copy private notes to a public signature.',
  signature_mode:'Omit for automatic signatures from name and ROLE on every Global main engine. Only for an explicit public signature use manual and supply the owner-approved text in description (empty to clear).',
  initial_role:'Optional initial ROLE.md agreement (at most 2,000 UTF-16 code units), saved once at creation. Follow the nano-role-agreement standard: focus positively on target outcomes, recurring workflows, proactive follow-up, and division of work; keep boundaries brief and relevant, and omit it if the owner prefers to define responsibilities later with the new Agent.',
  work_mode:'Only global is available for new agents. If the owner explicitly requests single_thread, explain it is unavailable and do not create a substitute.',
  main_runtime:'Main execution engine: Use defaults.main_runtime for this computer. If null, do not create. Configure an API model or a ready local engine first. External CLI and acp:<slug> require ready_for_main.',
  runtime_mode:'Optional engine-native permission mode ID from capabilities.main_runtimes[].available_modes, or null to inherit the computer engine default. Specifying a non-empty runtime_mode requires owner confirmation via crewden agent.create.',
  default_model:'For dsh use defaults.default_model or a name from capabilities.models. External engines accept a model ID or null to follow the engine default.',
  model_fallbacks:'Ordered model names, excluding the primary model.',reasoning_effort:'A level declared by the chosen model, or null for its default.',
  execution_mode:'Native (native, default) works directly with engine-native assistance. Super (super) enables Crewden background Workers.',
  worker_policy:'Optional worker runtime/model policy for global agents, or null to inherit the target computer enabled runtimes.',
  skills:'Disabled skill names (denylist). Leave [] to enable all discovered skills; do NOT populate from capabilities.skills[].default_on—only list skills you want to disable.',skills_selection_mode:'Always "explicit_denylist".',
  tool_allowlist:'Tool names from the target catalog. Enabled Features require their declared dependencies.',
  features:'Boolean settings by capabilities.features[].key. Include required Features and tools together, and do NOT put required Skills into configuration.skills (skills is a denylist).',
  collaboration_scope:"team (visible to team colleagues for direct and group collaboration), project (project-scoped: visible, direct-messageable, and Work-transparent only to team members currently sharing an active private group with this Agent), or owner_only (private: hidden from colleagues; communicates only with the owner and the owner's own Agents). Use defaults.collaboration_scope for the current team's default.",
  workspace_root:'null uses the target computer default; custom paths are validated by that computer.',
  confirm_existing_workspace:'true only after the owner explicitly confirms using the specified existing directory; never overwrite its contents.',
};

/** Bind PA requests to configuration receipts; configuration remains the lifecycle owner. */
export class PersonalAgentCreation {
  constructor(private readonly pa: PersonalAgents, private readonly admitCreate: () => void, private readonly approvedPlan=false) {}

  /** Query options, submit agreed configuration, or recover one existing request.
   *
   * Args:
   *   binding: Current server-authenticated main PA binding.
   *   args: Tool arguments with a separate target_node_id, never transport identity.
   * Returns:
   *   Current options or a truthful creation result associated with request_key.
   */
  async handle(binding: Row, args: Row): Promise<Row> {
    const ctx=this.pa.ctx;
    if(args.action==='options') {
      const id=args.target_node_id ?? binding.node_id;
      requireOwnedNode(ctx,id,binding.owner_id);
      const nodes=all(ctx.db,'SELECT node_id,node_name,alias,status FROM nodes WHERE owner_id=? AND revoked_at IS NULL ORDER BY node_id',binding.owner_id);
      const capabilities=await readNodeCreationCapabilities(ctx,id,binding.owner_id);
      // Recommend a valid dependency closure, using this computer's actual catalog.
      const choice=nodeMainRuntime(capabilities);
      const runtime=choice?.main_runtime;
      const roleFeatures=definitionsForRole(false, undefined, 'global', runtime);
      const features=featureClosure(Object.fromEntries(roleFeatures.map(feature=>{
        const available=capabilities.features.find((entry:Row)=>entry.key===feature.key);
        return [feature.key,!!available?.default_on && available.available!==false];
      })), roleFeatures);
      const dependencies=roleFeatures.filter(feature=>features[feature.key]);
      const defaultScope = isSoloPersonalOnly(ctx) ? 'owner_only' : 'team';
      const defaults={main_runtime:runtime ?? null,runtime_mode:null,work_mode:'global',collaboration_scope:defaultScope,default_model:choice?.default_model ?? null,
        model_fallbacks:[],reasoning_effort:null,execution_mode:'native',worker_policy:null,workspace_root:null,features,
        skills_selection_mode:'explicit_denylist' as const,
        skills:[] as string[],
        tool_allowlist:sanitizeStaticToolAllowlist(
          [...capabilities.tools.filter((t:Row)=>t.default_on && t.source_group!=='workspace').map((t:Row)=>t.name),...dependencies.flatMap(feature=>feature.requires.tools)],
          'global',
          'root',
          capabilities.tools.filter((t:Row)=>t.source_group==='workspace').map((t:Row)=>t.name),
          runtime,
        )};
      return {node_id:id,recommended_node_id:id,nodes,capabilities,configuration_fields:fields,defaults};
    }
    if(!['create','status'].includes(args.action))fail(422,'invalid_creation_action');
    if(typeof args.request_key!=='string'||!args.request_key.trim())fail(422,'request_key is required');
    let record=one(ctx.db,'SELECT * FROM pa_agent_creations WHERE binding_id=? AND request_key=?',binding.binding_id,args.request_key);
    if(args.action==='status'&&!record)return {status:'not_started',request_key:args.request_key};
    if(record && one(ctx.db,"SELECT 1 FROM agent_deletions WHERE agent_id=? AND state='deleted'",record.agent_id)) {
      if(args.action==='create') this.pa.ownerMessage(binding,args.source_message_id);
      return {status:'deleted',request_key:args.request_key};
    }
    if(args.action==='create') {
      this.pa.ownerMessage(binding,args.source_message_id);
      const node=args.target_node_id ?? binding.node_id;
      requireOwnedNode(ctx,node,binding.owner_id);
      const parsedConfiguration=parseConfigurationInput(args.configuration,true);
      if(parsedConfiguration.confirm_existing_workspace&&!this.approvedPlan)fail(409,{code:'owner_card_required',message:'Use crewden request agent.create with display_name, initial_role and workspace_root for owner approval.'});
      const configuration=isSoloPersonalOnly(ctx)
        ? {...parsedConfiguration,collaboration_scope:'owner_only' as const}
        : parsedConfiguration;
      if(one(ctx.db,"SELECT 1 FROM agent_deletions WHERE agent_id=? AND (state!='failed' OR purged=1)",configuration.agent_id)) fail(409,'agent_id already exists');
      const frozen=sortedJsonUtf8(configuration);
      if(record) {
        if(record.node_id!==node||record.configuration_json!==frozen)fail(409,'creation_request_key_conflict');
      } else {
        requireCreationMode(configuration.work_mode);
        if(!this.approvedPlan){
          if(configuration.runtime_mode != null){
            fail(409,{code:'owner_card_required',message:'Use crewden agent.create with runtime_mode for owner approval.'});
          }
          const extraTools=(configuration.tool_allowlist??[]).filter((t:string)=>sensitiveTools.has(t)||t.startsWith('mcp__'));
          const extraFeatures=['computer_use','plugin_management'].filter(k=>(configuration.features as Row|undefined)?.[k]);
          if(extraTools.length||extraFeatures.length){
            const {defaults}=await this.handle(binding,{action:'options',target_node_id:node});
            if(extraTools.some((t:string)=>!defaults.tool_allowlist.includes(t))||extraFeatures.some(k=>!defaults.features[k]))
              fail(409,{code:'owner_card_required',message:'Use crewden agent.create with extra_tools and extra_features for owner approval.'});
          }
        }
        requireSettingsNodeOnline(ctx,{owner_id:binding.owner_id,node_id:node});
        const operation=randomUUID().replaceAll('-','');
        ctx.db.prepare('INSERT INTO pa_agent_creations(binding_id,request_key,node_id,agent_id,operation_id,source_message_id,configuration_json,created_at,direct_chat_id) VALUES(?,?,?,?,?,?,?,?,NULL)')
          .run(binding.binding_id,args.request_key,node,configuration.agent_id,operation,args.source_message_id,frozen,now());
        record=one(ctx.db,'SELECT * FROM pa_agent_creations WHERE binding_id=? AND request_key=?',binding.binding_id,args.request_key)!;
      }
    }
    const saved=record!;
    requireOwnedNode(ctx,saved.node_id,binding.owner_id);
    const operation=readConfigOperation(ctx.db,saved.operation_id);
    if(args.action==='status'&&!operation)return {status:'not_started',request_key:args.request_key};
    if(operation?.status==='rejected')return {status:'rejected',request_key:args.request_key,
      error:{code:operation.error_code,message:operation.error_message}};
    try {
      // Read a completed receipt without re-running direct-chat creation: opening
      // a hidden direct is an explicit owner action, never a status side effect.
      const profile=operation?.status==='committed'?readAgentProfile(ctx.db,saved.agent_id,binding.owner_id):undefined;
      if(operation?.status==='committed'&&(!profile||profile.node_id!==saved.node_id))fail(409,'created_agent_unavailable');
      const ops=configurationOperations(ctx);
      const create=async()=>{
        const config=parseConfigurationInput(JSON.parse(saved.configuration_json),true);
        // Freeze the same recommendation used by agent.create in the first config operation.
        // An explicit list (including []) or a replay must never acquire new permissions.
        if(!operation&&config.work_mode==='global'&&config.tool_allowlist===undefined){
          const {defaults}=await this.handle(binding,{action:'options',target_node_id:saved.node_id});
          config.tool_allowlist=defaults.tool_allowlist;
          if(config.features===undefined)config.features=defaults.features;
        }
        return createAgent(ctx,binding.owner_id,saved.node_id,config,saved.operation_id,this.admitCreate);
      };
      const agent=profile?profileResponse(profile):args.action==='status'
        ?await ops.serialized(saved.agent_id,()=>ops.creationReceipt(saved.agent_id,binding.owner_id,saved.operation_id))
        :await create();
      if(!agent)return {status:'pending',request_key:args.request_key};
      const owner=ctx.identity.user(binding.owner_user_id)!;
      const remember=(cid:string)=>ctx.db.prepare('UPDATE pa_agent_creations SET direct_chat_id=? WHERE operation_id=? AND direct_chat_id IS NULL').run(cid,saved.operation_id);
      const direct=ctx.messaging.prepareCreateConversation(owner,
        {type:'direct',title:agent.display_name,participants:[{type:'agent',id:agent.agent_id}]},false,remember);
      let cid=direct.existingId;
      const receipt=one(ctx.db,'SELECT direct_chat_id FROM pa_agent_creations WHERE operation_id=?',saved.operation_id);
      if(args.action==='create'&&receipt?.direct_chat_id===null){
        this.admitCreate();
        if(cid)remember(cid);
        else cid=direct.execute().id;
      }
      // Looking up a receipt must not offer an obsolete or deliberately hidden chat.
      if(cid&&one(ctx.db,'SELECT 1 FROM conversation_user_hidden WHERE conversation_id=? AND user_id=?',cid,owner.id))cid=undefined;
      const base=ctx.publicUrl.replace(/\/$/,'');
      return {status:'created',request_key:args.request_key,agent,
        urls:{settings:`${base}/settings/agents/${encodeURIComponent(agent.agent_id)}`,...(cid?{chat:`${base}/chat/${encodeURIComponent(cid)}`}:{})}};
    } catch(error) {
      const failure=error as {statusCode?:number;detail?:Row|string};
      const detail=failure.detail;
      if(typeof detail==='object'&&detail?.code==='config_apply_pending')return {status:'pending',request_key:args.request_key};
      const settled=readConfigOperation(ctx.db,saved.operation_id);
      if(settled?.status==='rejected')return {status:'rejected',request_key:args.request_key,
        error:{code:settled.error_code,message:settled.error_message}};
      throw error;
    }
  }
}
