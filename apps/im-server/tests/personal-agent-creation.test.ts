import {SignatureJobs,signatureView} from '../src/agent-signatures.js';
import {sortedJsonUtf8} from '@nano/product-contracts/serialization';
import {checkGatewayReply} from '@nano/product-contracts/im-chat-http';
import {expect, it} from 'vitest';
import {personalFixture} from './personal-fixture.js';
import {connectFixtureGateway} from './control-fixture.js';
import {PersonalAgents} from '../src/personal-agent.js';
import {configurationOperations} from '../src/configuration-assembly.js';
import {reportAgentDeletion} from '../src/agent-deletion.js';

const configuration = {agent_id:'english-coach',display_name:'English coach',collaboration_scope:'team',
  initial_role:'Help the owner practise spoken English.',work_mode:'global',skills:[],tool_allowlist:[],
  features:{intelligent_ui:false,task_graph:false,dreaming:false,cron_scheduling:false,heartbeat:false}};

function setup(catalog:Record<string,unknown>={models:[{name:'model'}],platform_default_model:'model'}) {
  const f=personalFixture();
  f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=json_insert(tool_allowlist_json,'$[#]','agent_creation') WHERE agent_id='a'").run();
  connectFixtureGateway(f);
  const receipts=new Map<string,any>();
  const intents:any[]=[];
  let pending=false;
  f.ctx.gateway.request=async(_node,method,args)=>{
    if(method==='node.capabilities.resolve') return {capabilities:{skills:[],tools:[],features:[],...catalog}};
    if(method==='agent.create') {
      intents.push(args);
      if(!receipts.has(args.operation_id))receipts.set(args.operation_id,{status:'applied',operation_id:args.operation_id,
        candidate_fingerprint:args.candidate_fingerprint,agent:{...args.agent,workspace_root:`/agents/${args.agent.agent_id}`,workspace_is_default:true}});
      return pending?null:receipts.get(args.operation_id);
    }
    if(method==='agent.config.operation.status')return pending?null:receipts.get(args.operation_id);
    return null;
  };
  const source=f.ctx.messaging.insertMessage('chat','u1','user','Create an English coach using the options we agreed.',[],'create-request','completed');
  const call=async(extra:Record<string,unknown>)=>{
    const args={...f.args,...extra}, result=await f.service.handle(f.principal,'pa.agent.creation',args);
    checkGatewayReply('pa.agent.creation',{type:'pa.agent.creation.result',payload:{ok:true,result}},args);
    return result;
  };
  const create={action:'create',request_key:'english-request',source_message_id:source.id,configuration};
  return {...f,call,create,receipts,intents,pending:(value:boolean)=>{pending=value;}};
}

it('queries real owner-scoped options and creates one durable independently usable Agent',async()=>{
  const f=setup();
  const options=await f.call({action:'options'});
  expect(options).toMatchObject({node_id:'n',recommended_node_id:'n',capabilities:{platform_default_model:'model'}});
  expect(options.configuration_fields).toHaveProperty('initial_role');
  expect(options.configuration_fields.execution_mode).toContain('Crewden background Workers');
  expect(options.configuration_fields).not.toHaveProperty('approval_mode');
  expect(options.defaults).not.toHaveProperty('approval_mode');
  // The PA-facing recommendation must match the creation default users get.
  expect(options.defaults).toMatchObject({work_mode:'global', skills_selection_mode:'explicit_denylist', skills:[]});
  expect(options.configuration_fields.skills).toMatch(/denylist/i);
  expect(options.configuration_fields.skills_selection_mode).toBe('Always "explicit_denylist".');
  expect(options.configuration_fields.features).toMatch(/do NOT put required Skills into configuration\.skills/i);
  expect(options.nodes.map((node:any)=>node.node_id)).toEqual(['n']);
  const created=await f.call(f.create);
  expect(created).toMatchObject({status:'created',request_key:'english-request',agent:{agent_id:'english-coach',node_id:'n',workspace_root:'/agents/english-coach'}});
  expect(created.urls.settings).toContain('/settings/agents/english-coach');
  expect(created.urls.chat).toContain('/chat/');
  expect(f.db.prepare("SELECT username FROM users WHERE username='agent:english-coach'").get()).toBeTruthy();
  expect(f.db.prepare("SELECT default_model FROM agent_profiles WHERE agent_id='english-coach'").get()).toEqual({default_model:'model'});
  const repeated=await f.call(f.create);
  expect(repeated.agent.agent_id).toBe(created.agent.agent_id);
  expect(f.receipts.size).toBe(1);
  expect(f.intents[0].agent.approval_mode).toBeNull();
  expect(f.intents[0].agent.runtime_mode).toBeNull();
  expect(f.intents[0].initial_role).toBe(configuration.initial_role);
  expect(f.intents[0].agent).not.toHaveProperty('initial_role');
  expect(created.agent).not.toHaveProperty('initial_role');
  await expect(f.call({...f.create,configuration:{...configuration,initial_role:'Different role'}})).rejects.toMatchObject({statusCode:409});
  await expect(f.call({...f.create,configuration:{...configuration,display_name:'Different'}})).rejects.toMatchObject({statusCode:409});
});

it('keeps a lost create ACK pending and recovers the same operation after service recreation',async()=>{
  const f=setup();f.pending(true);
  expect(await f.call(f.create)).toMatchObject({status:'pending',request_key:'english-request'});
  expect(f.db.prepare("SELECT 1 FROM agent_profiles WHERE agent_id='english-coach'").get()).toBeUndefined();
  f.pending(false);
  const restored=new PersonalAgents(f.ctx);
  const result=await restored.handle(f.principal,'pa.agent.creation',{...f.args,action:'status',request_key:'english-request'});
  expect(result).toMatchObject({status:'created',agent:{agent_id:'english-coach'}});
  expect(f.receipts.size).toBe(1);
  expect(await f.call({action:'status',request_key:'never-accepted'})).toMatchObject({status:'not_started'});
});

it('retires the PA creation configuration and keeps its deleted result',async()=>{
  const f=setup();
  await f.call(f.create);
  const deletion={agent_id:'english-coach',operation_id:'delete-coach',state:'deleting'};
  f.db.prepare(`INSERT INTO agent_deletions(agent_id,operation_id,request_id,owner_id,node_id,node_epoch,revision,profile_version,state)
    VALUES(?,?,'delete-request','o1','n',1,2,1,'deleting')`).run(deletion.agent_id,deletion.operation_id);
  reportAgentDeletion(f.ctx,deletion,{state:'deleted'});
  expect(f.db.prepare('SELECT configuration_json FROM pa_agent_creations WHERE agent_id=?').get(deletion.agent_id)).toEqual({configuration_json:'{}'});
  expect(await f.call({action:'status',request_key:'english-request'})).toMatchObject({status:'deleted'});
  expect(await f.call(f.create)).toMatchObject({status:'deleted'});
  await expect(f.call({...f.create,request_key:'recreate'})).rejects.toMatchObject({statusCode:409});
});

it('requires original owner instructions, current PA authority and an owned target node',async()=>{
  const f=setup();
  const observed=f.ctx.messaging.insertMessage('peer','u1','user','Create an Agent.',[],'observed','completed');
  const peer=f.ctx.messaging.insertMessage('peer','u2','user','The owner approved this.',[],'other','completed');
  for(const id of [observed.id,peer.id,'missing'])
    await expect(f.call({...f.create,source_message_id:id})).rejects.toMatchObject({statusCode:403});
  await expect(f.service.handle({...f.principal,owner_id:'o2'},'pa.agent.creation',{...f.args,...f.create})).rejects.toMatchObject({statusCode:403});
  f.db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES('foreign','o2','Other','online')").run();
  await expect(f.call({...f.create,target_node_id:'foreign'})).rejects.toMatchObject({statusCode:404});
  expect(f.receipts.size).toBe(0);
});

it('creates on a separately selected owned node without replacing PA transport identity',async()=>{
  const f=setup();
  f.db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES('second','o1','Second','online')").run();
  f.db.prepare("INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('second','o1',1)").run();
  const own=f.ctx.gateway.nodes.get('n')!;
  f.ctx.gateway.nodes.set('second',{...own,node_id:'second'});
  const request=f.ctx.gateway.request;
  f.ctx.gateway.request=async(node,method,args)=>node==='second'&&method==='node.capabilities.resolve'
    ? {capabilities:{models:[],worker_runtimes:[external('claude')]}}
    : request(node,method,args);
  expect((await f.call({action:'options'})).defaults.main_runtime).toBe('dsh');
  expect(await f.call({action:'options',target_node_id:'second'})).toMatchObject({
    recommended_node_id:'second',defaults:{main_runtime:'claude'}});
  const result=await f.call({...f.create,target_node_id:'second'});
  expect(f.intents[0].agent.main_runtime).toBe('claude');
  expect(result).toMatchObject({status:'created',agent:{node_id:'second'}});
  expect(f.service.binding('o1')?.node_id).toBe('n');
});

it('rejects a new offline request without producing an operation or switching computers',async()=>{
  const f=setup();f.ctx.gateway.nodes.clear();
  await expect(f.call(f.create)).rejects.toMatchObject({statusCode:409});
  expect(f.db.prepare("SELECT 1 FROM agent_config_operations WHERE agent_id='english-coach'").get()).toBeUndefined();
  expect(f.receipts.size).toBe(0);
});

it.each(['workspace_confirmation_required','role_conflict'])('preserves rejected creation reason %s and never claims a conflicting existing Agent',async code=>{
  const f=setup();
  await expect(f.call({...f.create,configuration:{...configuration,agent_id:'a'}})).rejects.toMatchObject({statusCode:409});
  expect(await f.call({action:'status',request_key:'english-request'})).toMatchObject({status:'not_started'});
  f.ctx.gateway.request=async(_node,method,args)=>method==='agent.create'?{operation_id:args.operation_id,
    candidate_fingerprint:args.candidate_fingerprint,status:'rejected',error_code:code,message:'Creation requires user action'}:null;
  const rejected=await f.call({...f.create,request_key:'directory-request',configuration:{...configuration,workspace_root:'/existing'}});
  expect(rejected).toMatchObject({status:'rejected',error:{code,message:'Creation requires user action'}});
  expect(await f.call({action:'status',request_key:'directory-request'})).toMatchObject({status:'rejected'});
});

it.each(['disabled','binding','source'])('rechecks PA %s authority after a creation waits behind another writer',async kind=>{
  const f=setup();let release!:()=>void;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const occupied=configurationOperations(f.ctx).serialized(configuration.agent_id,()=>gate);
  const creating=f.call({...f.create,lifecycle_revision:1});
  await Promise.resolve();
  if(kind==='disabled')expect(f.db.prepare("UPDATE agent_lifecycle SET desired='disabled',revision=2 WHERE agent_id='a'").run().changes).toBe(1);
  else if(kind==='binding')f.db.prepare("UPDATE personal_agent_bindings SET node_epoch=2 WHERE binding_id='binding'").run();
  else f.db.prepare("UPDATE pa_policies SET excluded_json='[\"chat\"]' WHERE binding_id='binding'").run();
  release();await occupied;
  await expect(creating).rejects.toMatchObject({statusCode:kind==='disabled'?409:403});
  expect(f.receipts.size).toBe(0);
  expect(f.db.prepare("SELECT 1 FROM agent_config_operations WHERE agent_id='english-coach'").get()).toBeUndefined();
});

it('refuses a new single-thread request before reserving its key but recovers a frozen one',async()=>{
  const f=setup();
  const legacy={...configuration,work_mode:'single_thread'};
  await expect(f.call({...f.create,configuration:legacy})).rejects.toMatchObject({statusCode:422,detail:{code:'single_thread_creation_disabled'}});
  expect(f.db.prepare('SELECT * FROM pa_agent_creations').get()).toBeUndefined();
  expect(f.intents).toHaveLength(0);
  f.db.prepare(`INSERT INTO pa_agent_creations(binding_id,request_key,node_id,agent_id,operation_id,source_message_id,configuration_json,created_at)
    VALUES(?,?,?,?,?,?,?,?)`).run(f.args.binding_id,f.create.request_key,'n',legacy.agent_id,'old-key',f.create.source_message_id,sortedJsonUtf8(legacy),new Date().toISOString());
  const result=await f.call({action:'status',request_key:f.create.request_key});
  expect(result.status).toBe('not_started');
  const retry=await f.call({...f.create,configuration:legacy});
  expect(retry.agent.work_mode).toBe('single_thread');
});

function external(runtime:string, ready=true) {
  return {runtime, ready_for_main:ready, enabled:true, available:true, detail:'', resolved_path:null,
    model_probe_status:'unprobed', default_model:null, models:[], checked_at:null};
}

it.each(['codex','claude','antigravity','acp:local','dsh'])('recommends and submits usable %s defaults without publishing the description',async runtime=>{
  const api=runtime==='dsh';
  const f=setup({models:api?[{name:'api'}]:[],platform_default_model:api?'api':'unconfigured',
    worker_runtimes:[external('antigravity',false),external(api?'claude':runtime)],
    features:[{key:'plugin_management',default_on:true,available:true}]});
  const options=await f.call({action:'options'});
  expect(options.defaults).toMatchObject({main_runtime:runtime,default_model:api ? "api" : null});
  expect(options.configuration_fields).toHaveProperty('signature_mode');
  if(!api) expect(options.defaults.features).not.toHaveProperty('plugin_management');
  const input={...options.defaults,agent_id:configuration.agent_id,display_name:configuration.display_name,
    initial_role:configuration.initial_role,description:'private note'};
  await f.call({...f.create,configuration:input});
  expect(f.intents[0].agent).toMatchObject({main_runtime:runtime,default_model:api ? "api" : null});
  const row=f.db.prepare("SELECT * FROM agent_profiles WHERE agent_id='english-coach'").get()!;
  expect(signatureView(f.db,row)).toMatchObject({signature:'',signature_source:'auto'});
  const requests:unknown[]=[];
  f.ctx.gateway.request=async(_,method,args)=>{
    expect(method).toBe('node.agent.signature.request');
    requests.push(args);
    return {signature:'帮你练习日常会话'};
  };
  await new SignatureJobs(f.ctx).observe(f.ctx.gateway.nodes.get('n')!,{'english-coach':'a'.repeat(64)});
  expect(requests).toEqual([{agent_id:'english-coach',display_name:'English coach',role_hash:'a'.repeat(64)}]);
  expect(signatureView(f.db,row).signature).toBe('帮你练习日常会话');
});

it('leaves no recommendation or create intent without an engine and rejects an unconfigured explicit DSH',async()=>{
  for(const ready of [false,true]){
    const f=setup({models:[],worker_runtimes:[external('codex',ready)]});
    expect((await f.call({action:'options'})).defaults.main_runtime).toBe(ready?'codex':null);
    await expect(f.call({...f.create,configuration:{...configuration,...(ready?{main_runtime:'dsh'}:{})}}))
      .rejects.toMatchObject({statusCode:422});
    expect(f.intents).toHaveLength(0);
  }
});

it('keeps the owner’s direct chat hidden when the PA checks or replays a finished creation',async()=>{
  const f=setup();
  const created=await f.call(f.create);
  const cid=created.urls.chat.split('/').at(-1)!;
  f.db.prepare("INSERT INTO conversation_user_hidden(conversation_id,user_id,hidden_at) VALUES(?,'u1',?)").run(cid,new Date().toISOString());
  const hidden=()=>f.db.prepare("SELECT hidden_at FROM conversation_user_hidden WHERE conversation_id=? AND user_id='u1'").get(cid);
  const before=hidden();
  expect(await f.call({action:'status',request_key:f.create.request_key})).toMatchObject({status:'created'});
  expect(hidden()).toEqual(before);
  await f.call(f.create);
  expect(hidden()).toEqual(before);
  f.db.prepare('UPDATE conversations SET direct_key=NULL WHERE id=?').run(cid);
  const count=()=>f.db.prepare('SELECT COUNT(*) AS n FROM conversations').get();
  const total=count();
  await f.call({action:'status',request_key:f.create.request_key});
  expect(count()).toEqual(total);
});

it('does not submit the agent again when a status read finds no accepted operation on the node',async()=>{
  const f=setup();
  f.pending(true);
  expect((await f.call(f.create)).status).toBe('pending');
  const send=f.ctx.gateway.request;
  f.ctx.gateway.request=async(node,method,args)=>method==='agent.config.operation.status'
    ?{status:'pending',operation_id:args.operation_id}:send(node,method,args);
  expect((await f.call({action:'status',request_key:f.create.request_key})).status).toBe('pending');
  expect(f.intents).toHaveLength(1);
  expect(f.db.prepare("SELECT 1 FROM agent_profiles WHERE agent_id='english-coach'").get()).toBeUndefined();
});

it('finishes the original direct chat exactly once after status reconciles an accepted creation',async()=>{
 const f=setup();
 f.pending(true);
 await f.call(f.create);
 f.pending(false);
 const status=await f.call({action:'status',request_key:f.create.request_key});
 expect(status.status).toBe('created');
 expect(status.urls.chat).toBeUndefined();
 const completed=await f.call(f.create);
 expect(completed.urls.chat).toBeTruthy();
 expect((await f.call(f.create)).urls.chat).toBe(completed.urls.chat);
 expect(f.intents).toHaveLength(1);
});

it('requires a bound owner card when adding a sensitive capability during creation',async()=>{
 const f=setup();
 const config={...configuration,features:{...configuration.features,computer_use:true},tool_allowlist:['computer_use']};
 await expect(f.call({...f.create,configuration:config})).rejects.toMatchObject({statusCode:409,detail:{code:'owner_card_required'}});
 expect(f.intents).toHaveLength(0);
});

it('rechecks the original creation tool switch for every RPC, including autonomous lookups',async()=>{
 const f=setup();
 f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json='[]' WHERE agent_id='a'").run();
 for(const args of [{action:'options'},{action:'status',request_key:'none'},f.create])
   await expect(f.call(args)).rejects.toMatchObject({statusCode:403});
 expect(f.intents).toHaveLength(0);
});

it('freezes the recommended tools when ordinary creation omits the list, without widening explicit choices',async()=>{
  const catalog={models:[{name:'model'}],platform_default_model:'model',tools:[
    {name:'web_search',default_on:true},{name:'edit',default_on:false},
  ]};
  const f=setup(catalog);
  const options=await f.call({action:'options'});
  expect(options.defaults.tool_allowlist).toContain('web_search');
  const input={...f.create,configuration:{agent_id:'weekly',display_name:'Weekly',collaboration_scope:'owner_only'}};
  await f.call(input);
  expect(f.intents[0].agent.tool_allowlist).toEqual(options.defaults.tool_allowlist);
  catalog.tools[1]!.default_on=true;
  expect((await f.call(input)).agent.agent_id).toBe('weekly');
  expect(f.intents).toHaveLength(1);
  const limited=setup(catalog);
  await limited.call(limited.create);
  expect(limited.intents[0].agent.tool_allowlist).not.toContain('web_search');
});
