import Fastify from 'fastify';
import {expect, it, vi} from 'vitest';
import {registerControlRoutes} from '../src/control-routes.js';
import {fixture, connectFixtureGateway} from './control-fixture.js';
import {one} from '../src/context.js';

function setup() {
  const f=fixture();
  const connection=connectFixtureGateway(f);
  const app=Fastify();
  app.setErrorHandler((error:any,_req,reply)=>reply.code(error.statusCode??500).send({detail:error.detail??error.message}));
  registerControlRoutes(app,f.ctx);
  return {...f,app,connection};
}
const capabilities={models:[{name:'model',display_name:'Model',reasoning:{kind:'selectable',levels:['low','high'],default:'high'}},{name:'unused-secret-model'}],
  inherited_approval_rules:'codex',platform_default_model:'model',features:[{key:'heartbeat',default_on:true}],tools:[{name:'task_graph',description:'Tasks'},{name:'not-selected'}],
  skills:[{name:'enabled',source_group:'global'},{name:'excluded',source_group:'workspace'}]};

it('returns saved settings without a node inspection or granting save readiness',async()=>{
  const {app,ctx}=setup();
  ctx.gateway.request=vi.fn(async()=>{throw new Error('Inspection unavailable');});
  try {
    const saved=await app.inject('/im/v1/agents/a/settings?view=saved');
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({config:{agent_id:'a'},node:{state:'online'},ready:false,live_capabilities:null});
    expect(ctx.gateway.request).not.toHaveBeenCalled();
    expect((await app.inject({url:'/im/v1/agents/a/settings?view=saved',headers:{'x-user':'u2'}})).statusCode).toBe(404);
  } finally {await app.close();}
});

it('keeps ROLE owner-only and writes the workspace version separately from Agent configuration', async () => {
  const {app, ctx, db} = setup();
  const url = '/im/v1/agents/a/role';
  let stored = {content: 'Current role', version: 'file-1'};
  const request = vi.fn(async (_node, _action, {update}) => {
    if (update && update.version !== stored.version) return {error: 'role_conflict'};
    if (update) stored = {content: update.content, version: 'file-2'};
    return {role: stored};
  });
  ctx.gateway.request = request;
  try {
    expect((await app.inject({url, headers: {'x-user': 'u2'}})).statusCode).toBe(404);
    expect((await app.inject({method: 'PUT', url, headers: {'x-user': 'u2'}, payload: stored})).statusCode).toBe(404);
    expect(request).not.toHaveBeenCalled();
    const read = await app.inject(url);
    expect(read.statusCode).toBe(200);
    expect(read.json()).toEqual(stored);
    expect(read.headers['cache-control']).toBe('private, no-store');
    expect(request).toHaveBeenLastCalledWith('n', 'node.agent.role.request', {agent_id: 'a'});

    const update = {content: 'New role', version: 'file-1'};
    const save = await app.inject({method: 'PUT', url, payload: update});
    expect(save.statusCode).toBe(200);
    expect(save.json()).toEqual({content: 'New role', version: 'file-2'});
    expect(request).toHaveBeenLastCalledWith('n', 'node.agent.role.request', {agent_id: 'a', update});
    const stale = await app.inject({method: 'PUT', url, payload: update});
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({detail: {code: 'role_conflict'}});
    const tooLong = await app.inject({method: 'PUT', url, payload: {content: '😀'.repeat(1001), version: 'file-2'}});
    expect(tooLong.statusCode).toBe(422);
    expect(tooLong.json()).toMatchObject({detail: {code: 'role_too_long'}});
    expect((await app.inject({method: 'PUT', url, payload: {...update, workspace: '/other'}})).statusCode).toBe(422);
    expect(request).toHaveBeenCalledTimes(3);
    expect(one(db, 'SELECT profile_version FROM agent_profiles')).toMatchObject({profile_version: 1});
    expect(one(db, 'SELECT * FROM agent_settings_snapshots')).toBeUndefined();
  } finally { await app.close(); }
});

it('never returns late ROLE text or reports an unconfirmed write as saved', async () => {
  const {app, ctx, connection} = setup();
  const url = '/im/v1/agents/a/role';
  try {
    ctx.gateway.nodes.clear();
    const offline = await app.inject(url);
    expect(offline.statusCode).toBe(503);
    expect(offline.json()).toMatchObject({detail: {code: 'role_unavailable'}});
    ctx.gateway.nodes.set('n', connection);
    ctx.gateway.request = async () => {
      ctx.gateway.nodes.set('n', {...connection});
      return {role: {content: 'PRIVATE', version: 'old-connection'}};
    };
    const late = await app.inject({method: 'PUT', url, payload: {content: 'draft', version: null}});
    expect(late.statusCode).toBe(503);
    expect(late.body).not.toContain('PRIVATE');
  } finally { await app.close(); }
});

it('keeps older Gateway capabilities without optional Features editable',async()=>{
  const {app,ctx}=setup();
  const {features: _features,...legacy}=capabilities;
  ctx.gateway.request=async()=>({capabilities:legacy});
  try {
    expect((await app.inject('/im/v1/agents/a/capabilities')).json()).toMatchObject({features:[]});
    expect((await app.inject('/im/v1/agents/a/settings')).json()).toMatchObject({ready:true,node:{state:'online'},live_capabilities:{features:[]},display:{source:'current',error:null}});
  } finally {await app.close();}
});

it('persists only selected display metadata and reads committed settings while offline or pending',async()=>{
  const {app,ctx,db}=setup();
  db.prepare("UPDATE agent_profiles SET skills_selection_mode='explicit_denylist',skills_json='[\"excluded\"]'").run();
  ctx.gateway.request=vi.fn(async()=>({capabilities}));
  try {
    const live=await app.inject('/im/v1/agents/a/settings');
    expect(live.statusCode,live.body).toBe(200);
    expect(live.headers['cache-control']).toContain('no-store');
    expect(live.json()).toMatchObject({ready:true,node:{state:'online'},display:{source:'current',data:{derived_current:true,reasoning:{value:'high',source:'inherited'},skills:[{name:'enabled',enabled:true},{name:'excluded',enabled:false}]}}});
    expect(live.json().live_capabilities.inherited_approval_rules).toBe('codex');
    expect(live.json().display.data.inherited_approval_rules).toBe('codex');
    const saved=one(db,'SELECT data_json FROM agent_settings_snapshots')!.data_json;
    expect(saved).not.toContain('unused-secret-model'); expect(saved).not.toContain('not-selected'); expect(saved).not.toContain('levels');
    ctx.gateway.nodes.clear();
    const offline=await app.inject('/im/v1/agents/a/settings');
    expect(offline.json()).toMatchObject({ready:false,live_capabilities:null,node:{state:'offline'},display:{source:'last_known'}});
    expect(offline.json().display.data.inherited_approval_rules).toBe('codex');
    expect(ctx.gateway.request).toHaveBeenCalledTimes(1);
    db.prepare("UPDATE agent_profiles SET profile_version=2,default_model='new-model',reasoning_effort='low',features_json='{\"heartbeat\":false}',skills_json='[\"enabled\"]'").run();
    const changed=(await app.inject('/im/v1/agents/a/settings')).json();
    expect(changed.display.data).toMatchObject({derived_current:false,models:[{name:'new-model'}],reasoning:{value:'low',source:'explicit'},features:expect.arrayContaining([{key:'heartbeat',enabled:false,source:'explicit',label_i18n:'',help_i18n:''}])});
    expect(changed.display.data.inherited_approval_rules).toBeNull();
    expect(changed.display.data.features.filter((feature:any)=>feature.key!=='heartbeat').every((feature:any)=>feature.enabled===null)).toBe(true);
    expect(changed.display.data.skills.find((s:any)=>s.name==='enabled').enabled).toBe(false);
    db.prepare("INSERT INTO agent_config_operations(operation_id,root_operation_id,agent_id,owner_id,node_id,operation_kind,status,candidate_json,candidate_fingerprint,created_at,updated_at) VALUES('pending','pending','a','o1','n','update','pending','{\"secret\":true}','hash',datetime('now'),datetime('now'))").run();
    const pending=(await app.inject('/im/v1/agents/a/settings')).json();
    expect(pending.pending_operation).toMatchObject({operation_id:'pending',status:'pending',started_at:expect.any(String)}); expect(pending.config.profile_version).toBe(2); expect(JSON.stringify(pending)).not.toContain('secret');
    db.prepare('UPDATE node_binding_state SET node_epoch=2').run();
    expect((await app.inject('/im/v1/agents/a/settings')).json().display).toMatchObject({source:'unavailable',data:null});
  } finally {await app.close();}
});

it.each(['disconnect','reconnect','version','epoch','workspace','node','owner','space','session'])('rejects late settings data after %s changes',async change=>{
  const {app,ctx,db,connection}=setup();
  ctx.gateway.request=async()=>{
    if(change==='disconnect')connection.socket.readyState=3 as never;
    if(change==='reconnect')ctx.gateway.nodes.set('n',{...connection});
    if(change==='version')db.prepare('UPDATE agent_profiles SET profile_version=profile_version+1').run();
    if(change==='workspace')db.prepare("UPDATE agent_profiles SET workspace_root='/new'").run();
    if(change==='node')db.prepare("UPDATE agent_profiles SET node_id='new'").run();
    if(change==='epoch')db.prepare('UPDATE node_binding_state SET node_epoch=2').run();
    if(change==='owner')db.prepare("UPDATE agent_profiles SET owner_id='o2'").run();
    if(change==='space')db.prepare("UPDATE agent_profiles SET space_id='personal:o2'").run();
    if(change==='session')ctx.identity.authenticateRequest=()=>{throw Object.assign(new Error('unauthorized'),{statusCode:401});};
    return {capabilities};
  };
  try {
    const response=await app.inject('/im/v1/agents/a/settings');
    if(['owner','space','session'].includes(change))expect(response.statusCode).toBe(change==='session'?401:404);
    else expect(response.json()).toMatchObject({ready:false,live_capabilities:null,display:{source:'unavailable'}});
    expect(one(db,'SELECT * FROM agent_settings_snapshots')).toBeUndefined();
  } finally {await app.close();}
});

it('keeps unavailable sections distinct from successful empty results and strips runtime diagnostics',async()=>{
  const {app,ctx,db}=setup();
  ctx.gateway.request=async(_node,action)=> action==='node.plugins.request'
    ?{plugins:{workspace:'/forged',entries:[{name:'test',enabled:true,state:'failed',diagnostics:['SECRET'],rows:[{id:'tool',name:'Tool',secret:'SECRET'}]}],error:'SECRET',pending:{action:'set_bundle',target:'test',phase:'waiting',secret:'SECRET'}}}
    :{jobs:[]};
  try {
    const plugins=(await app.inject('/im/v1/agents/a/settings/sections/plugins')).json();
    expect(plugins.data.workspace).toBe('/agent'); expect(JSON.stringify(plugins)).not.toContain('SECRET');
    expect((await app.inject('/im/v1/agents/a/settings/sections/cron')).json()).toMatchObject({source:'current',data:[]});
    expect((await app.inject('/im/v1/agents/a/cron/jobs')).json()).toEqual([]);
    ctx.gateway.request=async()=>{throw Object.assign(new Error('timeout'),{statusCode:504});};
    expect((await app.inject('/im/v1/agents/a/settings/sections/cron')).json()).toMatchObject({source:'last_known',data:[],error:{code:'timeout'}});
    expect((await app.inject('/im/v1/agents/a/cron/jobs')).statusCode).toBe(504);
    ctx.gateway.nodes.clear();
    expect((await app.inject('/im/v1/agents/a/settings/sections/usage')).json()).toMatchObject({source:'unavailable',data:null,error:{code:'offline'}});
    expect((await app.inject('/im/v1/agents/a/cron/jobs')).statusCode).toBe(503);
    expect((await app.inject({url:'/im/v1/agents/a/settings',headers:{'x-user':'u2'}})).statusCode).toBe(404);
    expect(one(db,"SELECT * FROM agent_settings_snapshots WHERE section='usage'")).toBeUndefined();
  } finally {await app.close();}
});

it('rejects offline setting writes before creating operations or dispatching node commands',async()=>{
  const {app,ctx,db,connection}=setup(); connection.socket.readyState=3 as never;
  ctx.gateway.request=vi.fn(async()=>null as never);
  try {
    for(const request of [
      {method:'PATCH' as const,url:'/im/v1/agents/a/config',payload:{display_name:'Changed',collaboration_scope:'team',profile_version:1}},
      {method:'POST' as const,url:'/im/v1/agents/a/plugins',payload:{action:'remove_bundle',target:'test'}},
      {method:'DELETE' as const,url:'/im/v1/agents/a/cron/jobs/job'},
      {method:'POST' as const,url:'/im/v1/agents/a/channels',payload:{provider:'feishu',config:{app_id:'app'},credentials:{mode:'replace',app_secret:'secret'}}},
    ]) {
      const result=await app.inject(request); expect(result.statusCode,result.body).toBe(409); expect(result.json().detail.code).toBe('agent_node_offline');
    }
    expect(one(db,'SELECT * FROM agent_config_operations')).toBeUndefined();
    expect(one(db,'SELECT * FROM channel_manifest_heads')).toBeUndefined();
    expect(one(db,'SELECT display_name FROM agent_profiles')?.display_name).toBe('Agent'); expect(ctx.gateway.request).not.toHaveBeenCalled();
  } finally {await app.close();}
});

it('keeps channel revisions and removal receipts unchanged for every offline mutation',async()=>{
  const {ChannelService}=await import('../src/channels.js');
  const {generateKeyPairSync}=await import('node:crypto');
  const {app,ctx,db}=setup();
  const publicKey=generateKeyPairSync('x25519').publicKey.export({format:'jwk'}).x!;
  db.prepare("INSERT INTO node_credential_keys(node_id,owner_id,key_id,algorithm,public_key,updated_at) VALUES('n','o1','key','X25519',?,datetime('now'))").run(Buffer.from(publicKey,'base64url').toString('base64'));
  const channels=new ChannelService(db),created=channels.create('o1','a',{provider:'feishu',config:{app_id:'app'},credentials:{mode:'replace',app_secret:'secret'}});
  const id=created.resource.channel_id;
  ctx.gateway.nodes.clear(); ctx.gateway.send=vi.fn(()=>false);
  const before=one(db,'SELECT * FROM agent_channels'); const head=one(db,'SELECT * FROM channel_manifest_heads');
  try {
    for(const request of [
      {method:'PATCH' as const,url:`/im/v1/agents/a/channels/${id}`,payload:{channel_revision:1,enabled:false,config:{app_id:'changed'},credentials:{mode:'replace',app_secret:'new-secret'}}},
      {method:'DELETE' as const,url:`/im/v1/agents/a/channels/${id}?channel_revision=1`},
      {method:'POST' as const,url:`/im/v1/agents/a/channels/${id}/actions/reconnect`},
    ]) expect((await app.inject(request)).json()).toMatchObject({detail:{code:'agent_node_offline'}});
    expect(one(db,'SELECT * FROM agent_channels')).toEqual(before);expect(one(db,'SELECT * FROM channel_manifest_heads')).toEqual(head);
    expect(one(db,'SELECT * FROM agent_channel_removals')).toBeUndefined();
    expect((await app.inject({method:'PATCH',url:`/im/v1/agents/a/channels/${id}`,headers:{'x-user':'u2'},payload:{}})).statusCode).toBe(404);
    expect((await app.inject({method:'POST',url:'/im/v1/agents/a/channels/missing/actions/reconnect'})).statusCode).toBe(404);
    channels.delete('o1','a',id,1);
    const removal=one(db,'SELECT * FROM agent_channel_removals');
    expect((await app.inject({method:'POST',url:`/im/v1/agents/a/channel-removals/${id}/actions/retry`})).json()).toMatchObject({detail:{code:'agent_node_offline'}});
    expect(one(db,'SELECT * FROM agent_channel_removals')).toEqual(removal);expect(ctx.gateway.send).not.toHaveBeenCalled();
  } finally {await app.close();}
});

it('recovers an already accepted config operation and keeps committed settings visible while confirmation is pending',async()=>{
  const {app,ctx,db}=setup();
  let confirmed=false;
  let applied: Record<string,unknown> | null = null;
  const calls:string[]=[];
  ctx.gateway.request=async(_node,action,payload)=>{
    calls.push(action);
    if(action==='agent.capabilities.resolve')return {capabilities};
    if (action==='agent.config.apply') applied={status:'applied',operation_id:payload.operation_id,candidate_fingerprint:payload.candidate_fingerprint,agent:payload.agent};
    return confirmed ? applied! : null as never;
  };
  try {
    const patched=await app.inject({method:'PATCH',url:'/im/v1/agents/a/config',payload:{display_name:'Accepted',collaboration_scope:'team',profile_version:1}});
    expect(patched.statusCode).toBe(503);
    const pending=(await app.inject('/im/v1/agents/a/settings')).json();
    expect(pending).toMatchObject({ready:false,config:{display_name:'Agent',profile_version:1},pending_operation:{status:'pending'}});
    ctx.gateway.nodes.clear();
    const count=calls.length;
    expect((await app.inject('/im/v1/agents/a/settings')).json()).toMatchObject({ready:false,config:{display_name:'Agent'},pending_operation:{status:'pending'}});
    expect(calls).toHaveLength(count);
    connectFixtureGateway({ctx,db});confirmed=true;
    const recovering=(await app.inject('/im/v1/agents/a/settings')).json();
    expect(recovering).toMatchObject({ready:false,pending_operation:{status:'pending'}});
    await new Promise(resolve=>setImmediate(resolve));
    const recovered=(await app.inject('/im/v1/agents/a/settings')).json();
    expect(recovered).toMatchObject({ready:true,config:{display_name:'Accepted',profile_version:2},pending_operation:null});
    expect(one(db,'SELECT COUNT(*) AS n FROM agent_config_operations')?.n).toBe(1);
  } finally {await app.close();}
});

it('rejects offline PA policy and name changes while preserving existing source access',async()=>{
  const {personalFixture}=await import('./personal-fixture.js');
  const {registerPersonalAgentRoutes}=await import('../src/personal-agent.js');
  const {ctx,db}=personalFixture(),app=Fastify();
  registerPersonalAgentRoutes(app,ctx);
  const before=one(db,'SELECT * FROM pa_policies');
  try {
    expect((await app.inject({method:'PATCH',url:'/im/v1/personal-agent/policy',payload:{expected_revision:1,excluded_conversation_ids:['peer']}})).statusCode).toBe(409);
    expect((await app.inject({method:'PATCH',url:'/im/v1/personal-agent',payload:{display_name:'Changed'}})).statusCode).toBe(409);
    expect(one(db,'SELECT * FROM pa_policies')).toEqual(before);expect(one(db,'SELECT * FROM agent_config_operations')).toBeUndefined();
    connectFixtureGateway({ctx,db});
    expect((await app.inject({method:'PATCH',url:'/im/v1/personal-agent/policy',payload:{expected_revision:1,excluded_conversation_ids:['peer']}})).statusCode).toBe(200);
    expect(one(db,'SELECT revision FROM pa_policies')?.revision).toBe(2);
  } finally {await app.close();}
});

it('fences section reads and retains only safe usage references across failed refreshes',async()=>{
  const {app,ctx,db}=setup();
  ctx.gateway.request=async()=>({usage:{statistics_since:'2026-10-28T00:00:00Z',period_start:'2026-09-29',period_end:'2026-10-28',skills:[{statistics_since:'2026-10-28T00:00:00Z',name:'skill',source:'user',state:'active',use_count:2,body:'SECRET',session_refs:[{session_id:'s',tool_call_id:'c',timestamp:'then',location:'skill',arguments:'SECRET'}]}],heatmap_data:[2],health:{created_auto_total:1,active_auto_total:1,used_auto_total:1,secret:'SECRET'}}});
  try {
    const current=(await app.inject('/im/v1/agents/a/settings/sections/usage')).json();
    expect(current).toMatchObject({source:'current',data:{skills:[{name:'skill',use_count:2,session_refs:[{session_id:'s'}]}]}});
    expect(JSON.stringify(current)).not.toContain('SECRET');
    ctx.gateway.request=async()=>{ db.prepare('UPDATE node_binding_state SET node_epoch=2').run();return {usage:{skills:[]}}; };
    const stale=(await app.inject('/im/v1/agents/a/settings/sections/usage')).json();
    expect(stale).toMatchObject({source:'unavailable',data:null,error:{code:'read_failed'}});
    expect(JSON.parse(one(db,"SELECT data_json FROM agent_settings_snapshots WHERE section='usage'")!.data_json).skills).toHaveLength(1);
    db.prepare('UPDATE node_binding_state SET node_epoch=1').run();
    ctx.gateway.request=async()=>{ctx.identity.authenticateRequest=()=>{throw Object.assign(new Error('unauthorized'),{statusCode:401});};return {jobs:[]};};
    expect((await app.inject('/im/v1/agents/a/settings/sections/cron')).statusCode).toBe(401);
    expect(one(db,"SELECT * FROM agent_settings_snapshots WHERE section='cron'")).toBeUndefined();
  } finally {await app.close();}
});


it('rejects legacy live and cached usage while retaining fresh offline statistics', async () => {
  const {app,ctx,db,connection}=setup();
  const fresh={statistics_since:'2026-10-28T00:00:00Z',period_start:'2026-09-29',period_end:'2026-10-28',
    skills:[{skill_id:'skill',name:'skill',use_count:75,statistics_since:'2026-10-28T00:00:00Z',statistics:{other:{use_count:999}}}],heatmap_data:[75]};
  ctx.gateway.request=async()=>({usage:fresh});
  try {
    const live=(await app.inject('/im/v1/agents/a/settings/sections/usage')).json();
    const direct=(await app.inject('/im/v1/agents/a/skills/usage')).json();
    expect(direct).toEqual(live.data);
    expect(JSON.stringify(direct)).not.toContain('other');
    ctx.gateway.nodes.clear();
    expect((await app.inject('/im/v1/agents/a/settings/sections/usage')).json()).toMatchObject({source:'last_known',captured_at:live.captured_at,data:live.data});
    db.prepare("UPDATE agent_settings_snapshots SET data_json=? WHERE section='usage'").run(JSON.stringify({skills:[{use_count:999}],heatmap_data:[60]}));
    expect((await app.inject('/im/v1/agents/a/settings/sections/usage')).json()).toMatchObject({source:'unavailable',data:null,error:{code:'offline'}});
    ctx.gateway.nodes.set('n',connection);
    ctx.gateway.request=async()=>({usage:{skills:[{use_count:999}],heatmap_data:[60]}});
    expect((await app.inject('/im/v1/agents/a/settings/sections/usage')).json()).toMatchObject({source:'unavailable',data:null,error:{code:'read_failed'}});
    expect((await app.inject('/im/v1/agents/a/skills/usage')).statusCode).toBe(502);
    ctx.gateway.request=async()=>{throw new Error('failed');};
    expect((await app.inject('/im/v1/agents/a/settings/sections/usage')).json()).toMatchObject({source:'unavailable',data:null,error:{code:'read_failed'}});
  } finally {await app.close();}
});

it('preserves fixed context, plugin bundle attribution, and pre-feat-791 plugin_management continuity in settings capabilities', async () => {
  const {app,ctx,db}=setup();
  const pluginFeature={key:'plugin_management',label_i18n:'feature.plugin_management.label',help_i18n:'feature.plugin_management.help',default_on:true,available:true,
    requires:{features:[],tools:['plugin_manager','cordis_inspect_list','cordis_inspect_query'],skills:['nano-plugin-development']}};
  ctx.gateway.request=async()=>({capabilities:{
    ...capabilities,
    features:[pluginFeature],
    tools:[
      {name:'read',description:'Read'},
      {name:'plugin_manager',description:'Manage plugins'},
      {name:'cordis_inspect_list',description:'List inspectable services'},
      {name:'cordis_inspect_query',description:'Query inspectable service'},
      {name:'notes',description:'Notes',source_group:'workspace',enabled:true,plugin_bundle:'dsh-agent-context',plugin_title:{zh:'上下文整理',en:'Context'}},
    ],
    skills:[{name:'nano-plugin-development',source_group:'global'}],
    fixed_tools:['new_context','personal_sources'],
  }});
  try {
    db.prepare("UPDATE agent_profiles SET tool_allowlist_json='[\"read\"]',features_json='{}',skills_selection_mode='explicit_denylist'").run();
    const restricted=(await app.inject('/im/v1/agents/a/settings')).json();
    expect(restricted.live_capabilities.fixed_tools).toEqual(['new_context','personal_sources']);
    expect(restricted.live_capabilities.tools.find((t:any)=>t.name==='notes')).toMatchObject({plugin_bundle:'dsh-agent-context',plugin_title:{zh:'上下文整理',en:'Context'}});
    expect(restricted.display.data.features.find((f:any)=>f.key==='plugin_management')).toMatchObject({enabled:false,source:'default'});
    ctx.gateway.nodes.clear();
    const offlineRestricted=(await app.inject('/im/v1/agents/a/settings')).json();
    expect(offlineRestricted.display.data.features.find((f:any)=>f.key==='plugin_management')).toMatchObject({enabled:false});

    // Stale cached snapshot with a legacy selection mode degrades safely to unavailable instead of 500.
    db.prepare("UPDATE agent_settings_snapshots SET data_json=json_set(data_json,'$.skills_selection_mode','default_discovery') WHERE agent_id='a' AND section='configuration'").run();
    const offlineStaleSnapshot = await app.inject('/im/v1/agents/a/settings');
    expect(offlineStaleSnapshot.statusCode, offlineStaleSnapshot.body).toBe(200);
    expect(offlineStaleSnapshot.json().display.source).toBe('unavailable');

    connectFixtureGateway({ctx,db});
    db.prepare("UPDATE agent_profiles SET profile_version=2,tool_allowlist_json='[\"plugin_manager\"]',features_json='{}',skills_selection_mode='explicit_denylist'").run();
    const allowed=(await app.inject('/im/v1/agents/a/settings')).json();
    expect(allowed.display.data.features.find((f:any)=>f.key==='plugin_management')).toMatchObject({enabled:true,source:'default'});
    expect(allowed.display.data.tools.map((t:any)=>t.name)).toEqual(expect.arrayContaining(['plugin_manager','cordis_inspect_list','cordis_inspect_query']));
  } finally {await app.close();}
});

it('resolves approval for the owned node and exact target workspace', async () => {
  const {app,ctx}=setup();
  ctx.gateway.request=vi.fn(async()=>({inherited_approval_rules:'cc',private_config:'never expose'}));
  try {
    const result=await app.inject('/im/v1/nodes/n/approval?workspace_root=%2Fcustom%20space');
    expect(result.statusCode,result.body).toBe(200);
    expect(result.json()).toEqual({inherited_approval_rules:'cc'});
    expect(ctx.gateway.request).toHaveBeenCalledWith('n','node.approval.resolve',{workspace_root:'/custom space'});
    expect((await app.inject('/im/v1/nodes/n/approval')).statusCode).toBe(422);
    expect((await app.inject('/im/v1/nodes/unknown/approval?workspace_root=%2Fcustom')).statusCode).toBe(404);
    expect(ctx.gateway.request).toHaveBeenCalledTimes(1);
  } finally {await app.close();}
});


it('shares thirty concurrent settings and capabilities reads and preserves original capture time',async()=>{
  const {app,ctx}=setup(); let resolve!: (value:any)=>void;
  const pending=new Promise<any>(r=>{resolve=r;});
  ctx.gateway.request=vi.fn(()=>pending);
  try {
    const requests=Array.from({length:30},(_,i)=>app.inject(`/im/v1/agents/a/${i%2?'settings':'capabilities'}`));
    await new Promise(r=>setImmediate(r));resolve({capabilities});
    const results=await Promise.all(requests);expect(results.every(result=>result.statusCode===200)).toBe(true);
    expect(ctx.gateway.request).toHaveBeenCalledTimes(1);
    const first=results[1].json();
    await new Promise(r=>setTimeout(r,5));
    const repeated=(await app.inject('/im/v1/agents/a/settings')).json();
    expect(repeated.display.captured_at).toBe(first.display.captured_at);
    expect(ctx.gateway.request).toHaveBeenCalledTimes(1);
  } finally {await app.close();}
});

it('lets configuration saves progress while a catalog read is blocked and rejects its old profile',async()=>{
  const {app,ctx}=setup(); let release!: (value:any)=>void, entered!:()=>void;
  const started=new Promise<void>(r=>{entered=r;});
  ctx.gateway.request=async(_node,action,payload)=>{
    if(action==='agent.capabilities.resolve'){entered();return new Promise(r=>{release=r;});}
    if(action==='agent.config.apply')return {status:'applied',operation_id:payload.operation_id,candidate_fingerprint:payload.candidate_fingerprint,agent:payload.agent};
    return null as never;
  };
  try {
    const reading=app.inject('/im/v1/agents/a/settings').then(result=>result);
    await started;
    const saved=await app.inject({method:'PATCH',url:'/im/v1/agents/a/config',payload:{display_name:'Saved during read',collaboration_scope:'team',profile_version:1}});
    expect(saved.statusCode,saved.body).toBe(200);
    release({capabilities});
    expect((await reading).json()).toMatchObject({ready:false,live_capabilities:null,config:{profile_version:2}});
  } finally {await app.close();}
});

it('plugin invalidation fences in-flight settings and snapshot writes and allows a fresh request',async()=>{
  const {app,ctx,db}=setup();let release!:(value:any)=>void,entered!:()=>void;
  const started=new Promise<void>(r=>{entered=r;}); let calls=0;
  ctx.gateway.request=async(_node,action)=>{
    if(action==='node.plugins.request')return {plugins:{entries:[]}};
    if(++calls===1){entered();return new Promise(r=>{release=r;});}
    return {capabilities:{...capabilities,models:[{name:'new-model'}]}};
  };
  try {
    const reading=app.inject('/im/v1/agents/a/settings').then(result=>result);
    await started;
    expect((await app.inject({method:'POST',url:'/im/v1/agents/a/plugins',payload:{action:'remove_bundle',target:'example'}})).statusCode).toBe(200);
    expect((await reading).json()).toMatchObject({ready:false,live_capabilities:null});
    expect(one(db,'SELECT * FROM agent_settings_snapshots')).toBeUndefined();
    const fresh=(await app.inject('/im/v1/agents/a/settings')).json();
    expect(fresh).toMatchObject({ready:true,live_capabilities:{models:[{name:'new-model'}]}});
    release({capabilities});await new Promise(r=>setImmediate(r));
    expect((await app.inject('/im/v1/agents/a/settings')).json().live_capabilities.models).toEqual(fresh.live_capabilities.models);
  } finally {await app.close();}
});

it('returns pending settings promptly and starts one background recovery for concurrent readers',async()=>{
  const {app,ctx,db}=setup();let release!:(value:any)=>void;
  ctx.gateway.request=async()=>null as never;
  try {
    await app.inject({method:'PATCH',url:'/im/v1/agents/a/config',payload:{display_name:'Pending',collaboration_scope:'team',profile_version:1}});
    const held=new Promise<any>(r=>{release=r;});
    ctx.gateway.request=vi.fn(()=>held);
    const reads=await Promise.all(Array.from({length:10},()=>app.inject('/im/v1/agents/a/settings')));
    for(const read of reads)expect(read.json()).toMatchObject({ready:false,config:{profile_version:1},pending_operation:{status:'pending'}});
    expect(ctx.gateway.request).toHaveBeenCalledTimes(1);
    release(null);await new Promise(r=>setImmediate(r));
    expect(one(db,'SELECT profile_version FROM agent_profiles')?.profile_version).toBe(1);
  } finally {await app.close();}
});

it('shares node reads and invalidates both node and agent slots only for an authenticated changed event',async()=>{
  const {Gateway}=await import('../src/gateway.js');
  const {app,ctx,connection}=setup();const gateway=new Gateway(ctx); gateway.nodes.set('n',connection);
  ctx.gateway.request=vi.fn(async()=>({capabilities}));
  try {
    for(let i=0;i<2;i++){
      expect((await app.inject('/im/v1/nodes/n/capabilities')).statusCode).toBe(200);
      expect((await app.inject('/im/v1/agents/a/settings')).json().ready).toBe(true);
    }
    expect(ctx.gateway.request).toHaveBeenCalledTimes(2);
    await expect((gateway as any).handleFrame({...connection},'node.capabilities.changed',{node_id:'n'})).rejects.toMatchObject({statusCode:403});
    await (gateway as any).handleFrame(connection,'node.capabilities.changed',{node_id:'n'});
    expect((await app.inject('/im/v1/nodes/n/capabilities')).statusCode).toBe(200);
    expect((await app.inject('/im/v1/agents/a/settings')).json().ready).toBe(true);
    expect(ctx.gateway.request).toHaveBeenCalledTimes(4);
  } finally {await app.close();}
});

it('invalidates catalog at setup start and again when asynchronous login publishes a new revision',async()=>{
  const {registerOnboardingRoutes}=await import('../src/onboarding.js');
  const {app,ctx}=setup();registerOnboardingRoutes(app,ctx,'/unused');
  let revision='old',catalogCalls=0;
  ctx.gateway.request=async(_node,action)=>{
    if(action==='node.setup.request')return {revision,operation:{state:'waiting'}};
    catalogCalls++;return {capabilities};
  };
  const settings=()=>app.inject('/im/v1/agents/a/settings');
  const setupRequest=(action:string)=>app.inject({method:'POST',url:'/im/v1/nodes/n/setup',payload:{action}});
  try {
    await setupRequest('status');await settings();expect(catalogCalls).toBe(1);
    await setupRequest('login');await settings();expect(catalogCalls).toBe(2);
    await setupRequest('status');await settings();expect(catalogCalls).toBe(2);
    revision='new';await setupRequest('status');await settings();expect(catalogCalls).toBe(3);
  } finally {await app.close();}
});

it.each(['notification', 'status'])('preserves the refresh for a committed model revision when %s arrives first', async first => {
  const {Gateway} = await import('../src/gateway.js');
  const {registerOnboardingRoutes} = await import('../src/onboarding.js');
  const {app, ctx, connection} = setup();
  registerOnboardingRoutes(app, ctx, '/unused');
  const gateway = new Gateway(ctx);
  gateway.nodes.set('n', connection);

  let revision = 'old';
  const signals: AbortSignal[] = [];
  let finish!: () => void;
  const worker = new Promise<void>(resolve => { finish = resolve; });
  let enter!: () => void;
  const started = new Promise<void>(resolve => { enter = resolve; });
  ctx.gateway.request = async (_node, action, _payload, signal) => {
    if (action === 'node.setup.request') return {revision};
    if (revision === 'new') {
      signals.push(signal!);
      enter();
      await worker;
    }
    return {capabilities: {...capabilities, models: [{name: revision}]}};
  };
  const status = () => app.inject({method: 'POST', url: '/im/v1/nodes/n/setup', payload: {action: 'status'}});
  const notify = () => gateway.handle(connection, 'node.capabilities.changed', {node_id: 'n', model_revision: revision});
  const catalog = () => app.inject('/im/v1/nodes/n/capabilities').then(response => response.json());

  try {
    await status();
    expect((await catalog()).models).toMatchObject([{name: 'old'}]);
    revision = 'new';
    await (first === 'notification' ? notify() : status());
    const read = catalog();
    await started;
    await (first === 'notification' ? status() : notify());
    await new Promise(resolve => setImmediate(resolve));
    finish();
    expect((await read).models).toMatchObject([{name: 'new'}]);
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);
  } finally {
    finish();
    await app.close();
  }
});

it('projects three-state cron status, rejects malformed cron jobs without status, and degrades legacy cron snapshots safely', async () => {
  const {app, ctx, db} = setup();
  const validJobs = [
    {
      id: 'sched-active',
      name: 'Morning check',
      instruction: 'Check email',
      schedule: { kind: 'rrule', rrule: 'DTSTART;TZID=UTC:20260701T090000\nRRULE:FREQ=DAILY', scheduledAt: '2026-07-01T09:00:00Z' },
      status: 'active',
      enabled: true,
      delete_after_run: false,
      secretField: 'MUST_BE_STRIPPED',
    },
    {
      id: 'sched-paused',
      name: 'Weekly digest',
      instruction: 'Summarize week',
      schedule: { kind: 'rrule', rrule: 'DTSTART;TZID=UTC:20260701T100000\nRRULE:FREQ=WEEKLY;BYDAY=MO', scheduledAt: '2020-01-01T10:00:00Z' },
      status: 'paused',
      enabled: false,
      delete_after_run: false,
    },
  ];
  try {
    // 1) Valid 3-state cron jobs retain status and strip unknown fields.
    ctx.gateway.request = async () => ({ jobs: validJobs });
    const live = await app.inject('/im/v1/agents/a/settings/sections/cron');
    expect(live.statusCode, live.body).toBe(200);
    expect(live.json()).toMatchObject({
      source: 'current',
      data: [
        { id: 'sched-active', status: 'active', enabled: true },
        { id: 'sched-paused', status: 'paused', enabled: false },
      ],
    });
    expect(live.body).not.toContain('MUST_BE_STRIPPED');

    // 2) Legacy cron snapshot lacking status degrades cleanly to unavailable (no 500).
    const legacySnapshot = JSON.stringify([
      { id: 'legacy-1', name: 'Old', instruction: 'Run', schedule: { kind: 'daily', scheduledAt: '2026-07-01T09:00:00Z' }, enabled: true, delete_after_run: false },
    ]);
    db.prepare("UPDATE agent_settings_snapshots SET data_json=? WHERE agent_id='a' AND section='cron'").run(legacySnapshot);
    ctx.gateway.nodes.clear();
    const offline = await app.inject('/im/v1/agents/a/settings/sections/cron');
    expect(offline.statusCode, offline.body).toBe(200);
    expect(offline.json()).toMatchObject({ source: 'unavailable', data: null });

    // 3) Live gateway response missing status fails section validation (does not leak invalid items).
    connectFixtureGateway({ ctx, db } as any);
    ctx.gateway.request = async () => ({
      jobs: [{ id: 'broken-1', name: 'Broken', instruction: 'Run', schedule: { kind: 'rrule', rrule: 'RRULE:FREQ=DAILY', scheduledAt: '2026-07-01T09:00:00Z' }, enabled: true, delete_after_run: false }],
    });
    const invalidLive = await app.inject('/im/v1/agents/a/settings/sections/cron');
    expect(invalidLive.statusCode, invalidLive.body).toBe(200);
    expect(invalidLive.json()).toMatchObject({ source: 'unavailable', data: null, error: { code: 'read_failed' } });
  } finally {
    await app.close();
  }
});

it('keeps cached live_capabilities with desktop_permissions while pending, returns structured pending_operation, absorbs async settled result, and supports refresh=1', async () => {
  const { Gateway } = await import('../src/gateway.js');
  const { app, ctx, db, connection } = setup();
  const gateway = new Gateway(ctx);
  gateway.nodes.set('n', connection);
  const configEvents: Array<{ eventType: string; payload: Record<string, unknown> }> = [];
  ctx.gateway.publishAgentConfigUpdated = (event: any) => {
    configEvents.push({ eventType: 'agent.config.updated', payload: event });
  };
  let desktopAccessible = false;
  let applyCalls = 0;
  let lastApply: { operation_id: string; candidate_fingerprint: string; agent: Record<string, unknown> } | null = null;
  let catalogCalls = 0;
  ctx.gateway.request = async (_node, action, payload) => {
    if (action === 'agent.capabilities.resolve') {
      catalogCalls += 1;
      return {
        capabilities: {
          ...capabilities,
          tools: [
            ...capabilities.tools,
            { name: 'computer_use', description: 'Desktop control' },
            { name: 'send_message', description: 'Send' },
            { name: 'skill', description: 'Skill' },
            { name: 'task_graph', description: 'Task graph' },
            { name: 'read', description: 'Read' },
          ],
          desktop_permissions: {
            platform: 'darwin',
            available: true,
            accessibility: desktopAccessible,
            screen_recording: true,
          },
        },
      };
    }
    if (action === 'agent.config.apply') {
      applyCalls += 1;
      lastApply = {
        operation_id: payload.operation_id,
        candidate_fingerprint: payload.candidate_fingerprint,
        agent: payload.agent,
      };
      return {
        status: 'pending',
        reason: 'waiting_idle',
        operation_id: payload.operation_id,
        candidate_fingerprint: payload.candidate_fingerprint,
      };
    }
    if (action === 'agent.config.operation.status') {
      return {
        status: 'pending',
        reason: 'waiting_idle',
        operation_id: payload.operation_id,
        candidate_fingerprint: lastApply?.candidate_fingerprint,
      };
    }
    return null as never;
  };
  try {
    // 1. Warm catalog cache with desktop_permissions.
    const initial = (await app.inject('/im/v1/agents/a/settings')).json();
    expect(initial.live_capabilities.desktop_permissions).toMatchObject({
      platform: 'darwin',
      available: true,
      accessibility: false,
      screen_recording: true,
    });
    expect(catalogCalls).toBe(1);

    // 2. PATCH toggles computer_use -> node fast-returns pending waiting_idle -> 503 structured error, no duplicate apply.
    const patch = await app.inject({
      method: 'PATCH',
      url: '/im/v1/agents/a/config',
      payload: {
        display_name: 'Agent',
        collaboration_scope: 'team',
        profile_version: 1,
        features: { computer_use: true, intelligent_ui: false, task_graph: false, heartbeat: false },
        tool_allowlist: ['bash', 'computer_use'],
        skills: [],
        skills_selection_mode: 'explicit_denylist',
      },
    });
    expect(patch.statusCode, patch.body).toBe(503);
    expect(patch.json().detail).toMatchObject({
      code: 'config_apply_pending',
      operation_id: lastApply!.operation_id,
      reason: 'waiting_idle',
      changed_keys: expect.arrayContaining(['feature:computer_use']),
      started_at: expect.any(String),
    });
    expect(applyCalls).toBe(1);

    // 3. GET /settings while pending retains cached live_capabilities (no Catalog unavailable) and structured pending_operation.
    const pendingRead = (await app.inject('/im/v1/agents/a/settings')).json();
    expect(pendingRead.ready).toBe(false);
    expect(pendingRead.live_capabilities).not.toBeNull();
    expect(pendingRead.live_capabilities.tools.length).toBeGreaterThan(0);
    expect(pendingRead.live_capabilities.desktop_permissions).toMatchObject({
      platform: 'darwin',
      accessibility: false,
    });
    expect(pendingRead.pending_operation).toMatchObject({
      operation_id: lastApply!.operation_id,
      status: 'pending',
      reason: 'waiting_idle',
      changed_keys: expect.arrayContaining(['feature:computer_use']),
    });
    // Background status check returned reason=waiting_idle, so it must NOT have sent a second agent.config.apply.
    await new Promise(resolve => setImmediate(resolve));
    expect(applyCalls).toBe(1);

    // 4. Channel B async agent.config.apply.result settles the operation and emits agent.config.updated.
    const ack = await (gateway as any).handleFrame(connection, 'agent.config.apply.result', {
      request_id: `settled:${lastApply!.operation_id}:test`,
      node_id: 'n',
      operation_id: lastApply!.operation_id,
      candidate_fingerprint: lastApply!.candidate_fingerprint,
      status: 'applied',
      agent: lastApply!.agent,
    });
    expect(ack).toMatchObject({ type: 'ack' });
    await new Promise(resolve => setTimeout(resolve, 25));
    expect(one(db, 'SELECT profile_version FROM agent_profiles')?.profile_version).toBe(2);
    expect(configEvents.some(e => e.payload.operationId === lastApply!.operation_id && e.payload.status === 'committed')).toBe(true);

    // 5. refresh=1 bypasses the 5-minute catalog cache to observe updated desktop_permissions.
    desktopAccessible = true;
    const refreshed = (await app.inject('/im/v1/agents/a/settings?refresh=1')).json();
    expect(catalogCalls).toBe(2);
    expect(refreshed.live_capabilities.desktop_permissions).toMatchObject({
      platform: 'darwin',
      available: true,
      accessibility: true,
      screen_recording: true,
    });
  } finally {
    await app.close();
  }
});

it('includes computer display name (preferring alias over node_name) on settings, capabilities, and config reads', async () => {
  const { app, ctx, db } = setup();
  db.prepare("UPDATE nodes SET node_name='Mac mini', alias=NULL WHERE node_id='n'").run();
  ctx.gateway.request = vi.fn(async (_node, action, args) => {
    if (action === 'agent.capabilities.resolve') return { capabilities };
    if (action === 'agent.config.apply') {
      return {
        status: 'applied',
        operation_id: args.operation_id,
        candidate_fingerprint: args.candidate_fingerprint,
        agent: args.agent,
      };
    }
    return {};
  });
  try {
    const initial = (await app.inject('/im/v1/agents/a/settings')).json();
    expect(initial.config.node_name).toBe('Mac mini');
    expect(initial.live_capabilities.node_name).toBe('Mac mini');

    const caps = (await app.inject('/im/v1/agents/a/capabilities')).json();
    expect(caps.node_name).toBe('Mac mini');

    const cfgRes = await app.inject({
      url: '/im/v1/agents/a/config?source=mirror',
      headers: { authorization: 'Bearer test-user' },
    });
    expect(cfgRes.statusCode, cfgRes.body).toBe(200);
    expect(cfgRes.json().node_name).toBe('Mac mini');

    // User-defined alias overrides hardware node_name across settings and PATCH /config responses.
    db.prepare("UPDATE nodes SET alias='卧室 Mac mini' WHERE node_id='n'").run();
    const aliased = (await app.inject('/im/v1/agents/a/settings')).json();
    expect(aliased.config.node_name).toBe('卧室 Mac mini');
    expect(aliased.live_capabilities.node_name).toBe('卧室 Mac mini');

    const patch = await app.inject({
      method: 'PATCH',
      url: '/im/v1/agents/a/config',
      payload: {
        profile_version: 1,
        display_name: 'A',
        tool_allowlist: ['task_graph', 'schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit'],
        skills: [],
        skills_selection_mode: 'explicit_denylist',
        collaboration_scope: 'team',
      },
    });
    expect(patch.statusCode, patch.body).toBe(200);
    expect(patch.json().node_name).toBe('卧室 Mac mini');
  } finally {
    await app.close();
  }
});
