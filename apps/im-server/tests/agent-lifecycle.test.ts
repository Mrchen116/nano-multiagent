import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { fixture, connectFixtureGateway } from './control-fixture.js';
import {registerControlRoutes} from '../src/control-routes.js';
import { Gateway } from '../src/gateway.js';
import { Messaging, registerMessagingRoutes } from '../src/messaging.js';
import { PersonalAgents } from '../src/personal-agent.js';
import { chatHttp } from '@nano/product-contracts/im-chat-http';
import { registerConversationActions } from '../src/conversation-actions.js';
import { ChannelService } from '../src/channels.js';

const apps: ReturnType<typeof Fastify>[]=[];
afterEach(async()=>{for(const app of apps.splice(0))await app.close();});
function setup() {
  const f=fixture();f.ctx.messaging=new Messaging(f.ctx);
  const connection=connectFixtureGateway(f);const frames:any[]=[];
  connection.socket={readyState:1,bufferedAmount:0,send:(frame:string)=>frames.push(JSON.parse(frame)),close:vi.fn()} as any;
  f.ctx.gateway=new Gateway(f.ctx);
  const registered=f.ctx.gateway.register(connection,{node_id:'n',agents:['a'],capabilities:{agent_lifecycle_v1:true}});
  const app=Fastify();apps.push(app);registerControlRoutes(app,f.ctx);registerMessagingRoutes(app,f.ctx);registerConversationActions(app,f.ctx);
  const http=(method:'GET'|'PUT'|'POST',payload?:object,user='u1')=>app.inject({method,url:'/im/v1/agents/a/lifecycle'+(method==='POST'?'/retry':''),payload,headers:{'x-user':user}});
  const report=(revision:number,observed:string,instance='process-a')=>f.ctx.gateway.handle(connection,'agent.lifecycle.report',{node_id:'n',agent_id:'a',revision,observed,process_instance_id:instance});
  return {...f,app,http,report,registered,frames,connection};
}
it('persists human intent with CAS and request identity, separately confirms stop and rejects unauthorized mutation',async()=>{
  const f=setup();
  expect(f.registered).toMatchObject({agent_lifecycle_v1:1,agent_lifecycles:[{agent_id:'a',desired:'enabled',revision:1}]});
  expect((await f.http('GET')).json()).toMatchObject({desired:'enabled',revision:1});
  expect((await f.http('GET',undefined,'u2')).statusCode).toBe(200);
  expect((await f.http('PUT',{enabled:false,request_id:'deny',expected_revision:1},'u2')).statusCode).toBe(403);
  await f.report(1,'enabling');await f.report(1,'enabled');
  const off={enabled:false,request_id:'off',expected_revision:1};
  const stopped=await f.http('PUT',off);expect(stopped.statusCode).toBe(202);
  expect(stopped.json()).toMatchObject({desired:'disabled',revision:2,observed:'stopping',disabled_through_revision:2});
  expect(f.frames.find(frame=>frame.type==='agent.lifecycle.apply')).toMatchObject({type:'agent.lifecycle.apply',payload:{desired:'disabled',revision:2}});
  expect((await f.http('PUT',off)).json().revision).toBe(2);
  expect((await f.http('PUT',{enabled:true,request_id:'on-too-soon',expected_revision:2})).statusCode).toBe(409);
  expect((await f.http('PUT',{enabled:true,request_id:'off',expected_revision:2})).statusCode).toBe(409);
  await expect(f.report(1,'enabled')).rejects.toThrow();
  await expect(f.report(2,'disabled','stale-process')).rejects.toThrow();
  await f.report(2,'stop_unconfirmed');
  expect((await f.http('POST',{request_id:'retry'})).json()).toMatchObject({revision:2,desired:'disabled',observed:'stopping'});
  await f.report(2,'disabled');
  expect((await f.http('PUT',off)).statusCode).toBe(200);
  expect((await f.http('PUT',{enabled:true,request_id:'on',expected_revision:2})).json()).toMatchObject({revision:3,desired:'enabled',disabled_through_revision:2});
});
it('closes relay, output and Task admission immediately, retains reads and requires a human to restore old work',async()=>{
  const f=setup(),tasks=f.ctx.gateway.tasks;
  const human={kind:'user' as const,id:'u1'},agent={kind:'agent' as const,id:'a',node_id:'n'};
  const graph=tasks.execute(human,'create',{title:'Old work',conversation_id:'chat',request_key:'create',mode:'dag',assignee:{type:'agent',id:'a'},status:'doing'});
  const added=tasks.execute(human,'apply',{graph_id:graph.graph_id,base_revision:1,request_key:'add',change_note:'Queued work',operations:[{op:'add_task',container_id:'n1',client_ref:'later',title:'Later',status:'todo',assignee:{type:'agent',id:'a'}}]});
  const start=await f.ctx.gateway.handle(f.connection,'node.streaming_delta',{node_id:'n',agent_id:'a',conversation_id:'chat',kind:'turn_start',lifecycle_revision:1});
  await f.ctx.gateway.handle(f.connection,'node.streaming_delta',{node_id:'n',kind:'permission_request',message_id:start.payload.message_id,run_id:'run',lifecycle_revision:1,permission_request:{request_id:'approve',options:[{id:'allow_once'}]}});
  const send=(content:string)=>f.app.inject({method:'POST',url:'/im/v1/conversations/chat/messages',headers:{'x-user':'u1'},payload:{sender_user_id:'u1',content}});
  expect((await send('Before stop')).statusCode).toBe(201);
  expect(f.frames.find(frame=>frame.type==='relay.message')?.payload.lifecycle_revision).toBe(1);
  await f.report(1,'enabling');await f.report(1,'enabled');
  await f.http('PUT',{enabled:false,request_id:'off',expected_revision:1});
  const count=f.frames.filter(frame=>frame.type==='relay.message').length;
  const held=await send('During stop');expect(held.statusCode).toBe(201);
  expect(f.frames.filter(frame=>frame.type==='relay.message')).toHaveLength(count);
  expect(f.ctx.messaging.message(held.json().id).content).toBe('During stop');
  expect(f.ctx.messaging.message(start.payload.message_id)).toMatchObject({delivery_status:'failed',permission_requests:[{status:'invalidated'}]});
  expect(tasks.execute(human,'get',{graph_id:graph.graph_id,view:'all'}).nodes[0].status).toBe('paused');
  expect(tasks.executionSnapshot(agent,'chat').items).toEqual([]);
  await expect(f.ctx.gateway.handle(f.connection,'node.streaming_delta',{node_id:'n',kind:'message_completed',message_id:start.payload.message_id,final_content:'Late output',lifecycle_revision:1})).rejects.toThrow();
  await f.report(2,'disabled');await f.http('PUT',{enabled:true,request_id:'on',expected_revision:2});
  expect((await f.app.inject({method:'POST',url:'/im/v1/conversations/chat/permissions/approve',headers:{'x-user':'u1'},payload:{message_id:start.payload.message_id,decision:'allow_once'}})).statusCode).toBe(409);
  await expect(f.ctx.gateway.handle(f.connection,'agent.message',{node_id:'n',from_session_id:'agent:a|tool_call:late',to:'conversation:chat',text:'Old result',lifecycle_revision:1})).rejects.toThrow();
  const resume=(who:typeof human|typeof agent,id:string,revision:number,key:string)=>tasks.execute(who,'apply',{graph_id:graph.graph_id,base_revision:revision,request_key:key,change_note:'Resume',operations:[{op:'update_task',node_id:id,patch:{status:'doing'}}]});
  expect(()=>resume(agent,added.client_refs.later,3,'agent-resume')).toThrow();
  resume(human,'n1',3,'human-resume');
  expect(tasks.executionSnapshot(agent,'chat').items.map((n:any)=>n.node_id)).toEqual(['n1']);
  expect(tasks.execute(human,'get',{graph_id:graph.graph_id,view:'all'}).nodes.find((n:any)=>n.id===added.client_refs.later).status).toBe('todo');
});
it('does not wait for an in-flight Task validation and rejects the write when it finally returns',async()=>{
  const f=setup(),tasks=f.ctx.gateway.tasks;
  const graph=tasks.execute({kind:'user',id:'u1'},'create',{title:'Pending write',mode:'dag',conversation_id:'chat',request_key:'create',status:'doing',assignee:{type:'agent',id:'a'}});
  let release!:(value:any)=>void,entered!:()=>void;
  const checking=new Promise<void>(resolve=>{entered=resolve;});
  f.ctx.gateway.request=async()=>{entered();return new Promise(resolve=>{release=resolve;});};
  const writing=f.ctx.gateway.handle(f.connection,'task_graph.command',{node_id:'n',agent_id:'a',request_id:'write',lifecycle_revision:1,action:'apply',args:{graph_id:graph.graph_id,base_revision:1,request_key:'wait',change_note:'Wait',operations:[{op:'update_task',node_id:'n1',patch:{status:'waiting',wait:{reason:'External result pending',schedule_id:'schedule'}}}]}});
  await checking;
  expect((await f.http('PUT',{enabled:false,request_id:'off',expected_revision:1})).statusCode).toBe(202);
  expect(f.frames.some(frame=>frame.type==='agent.lifecycle.apply')).toBe(true);
  release({valid:true,owner_agent_id:'a',session_id:'s',next_check_at:new Date(Date.now()+60000).toISOString(),checked_at:new Date().toISOString()});
  expect((await writing).payload.ok).toBe(false);
  expect(tasks.execute({kind:'user',id:'u1'},'get',{graph_id:graph.graph_id,view:'all'}).nodes[0].status).toBe('paused');
});
it('retains durable stop intent on database reopen and old-node registration',async()=>{
  const {backup}=await import('node:sqlite'),{mkdtempSync,rmSync}=await import('node:fs'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
  const {openDatabase}=await import('../src/db.js');
  const f=setup();await f.http('PUT',{enabled:false,request_id:'offline-off',expected_revision:1});
  const directory=mkdtempSync(join(tmpdir(),'lifecycle-reopen-')),path=join(directory,'im.db');
  await backup(f.db,path);
  const db=openDatabase(path);
  try {
    expect(db.prepare('SELECT * FROM agent_lifecycle WHERE agent_id=?').get('a')).toMatchObject({desired:'disabled',revision:2,request_id:'offline-off'});
    const ctx={...f.ctx,db};ctx.messaging=new Messaging(ctx);ctx.gateway=new Gateway(ctx);
    const ack=ctx.gateway.register(f.connection,{node_id:'n',agents:['a']});
    expect(ack.agent_lifecycles[0]).toMatchObject({desired:'disabled',revision:2,observed:'stop_unconfirmed',error_code:'node_upgrade_required'});
  }finally{db.close();rmSync(directory,{recursive:true,force:true});}
});
it('sends lifecycle authority in the real socket registration ACK before recovery and rejects replaced connections',async()=>{
  const {default:websocket}=await import('@fastify/websocket'),{default:WebSocket}=await import('ws'),{once}=await import('node:events');
  const {registerSockets}=await import('../src/gateway.js'),{digest}=await import('../src/identity.js'),{Frames}=await import('./e2e/helpers.js');
  const f=setup();await f.report(1,'enabling');await f.report(1,'enabled');
  await f.http('PUT',{enabled:false,request_id:'off',expected_revision:1});
  // Use a separate unstarted app so real upgrade hooks are installed before routes.
  const app=Fastify();apps.push(app);await app.register(websocket);registerSockets(app,f.ctx);
  f.db.prepare('UPDATE node_binding_state SET runtime_token_hash=? WHERE node_id=?').run(digest('lifecycle-runtime'),'n');
  const url=await app.listen({port:0,host:'127.0.0.1'});
  const socket=new WebSocket(url.replace('http:','ws:')+'/im/ws/gateway',{headers:{authorization:'Bearer lifecycle-runtime'}}),frames=new Frames(socket);
  try {
    await once(socket,'open');socket.send(JSON.stringify({type:'node.register',payload:{node_id:'n',agents:['a'],capabilities:{agent_lifecycle_v1:true}}}));
    const ack=await frames.next(()=>true);expect(ack.type).toBe('ack');
    expect(ack.payload.agent_lifecycles).toMatchObject([{desired:'disabled',revision:2,process_instance_id:'process-a'}]);
    await expect(f.report(2,'disabled')).rejects.toThrow('node_not_registered');
    socket.send(JSON.stringify({type:'agent.lifecycle.report',payload:{node_id:'n',agent_id:'a',revision:2,observed:'disabled',process_instance_id:'process-a',request_id:'stop-confirmed'}}));
    expect((await frames.next(frame=>frame.payload?.request_id==='stop-confirmed')).type).toBe('ack');
    expect((await f.http('GET')).json()).toMatchObject({observed:'disabled',applied_revision:2});
  }finally{const server=f.ctx.gateway.nodes.get('n')?.socket;const closed=server?once(server,'close'):Promise.resolve();socket.close();await closed;await app.close();}
});
it('continues historical Work synchronization and ACK while an old approval loses execution authority',async()=>{
  const {registerWorkRoutes}=await import('../src/work.js');
  const f=setup();registerWorkRoutes(f.app,f.ctx);
  f.db.prepare("UPDATE agent_profiles SET work_mode='global' WHERE agent_id='a'").run();
  const events=[
    {type:'session_registered',payload:{scope:'global_main'}},
    {type:'turn_started',payload:{lifecycle_revision:1}},
    {type:'permission_request',payload:{lifecycle_revision:1,request_id:'work-permission',options:[{id:'allow_once'}]}},
  ].map((event,i)=>({...event,seq:i+1,event_id:'work-'+i,root_agent_id:'a',session_id:'main',...(i?{turn_id:'turn'}:{})}));
  await f.report(1,'enabling');await f.report(1,'enabled');
  await f.http('PUT',{enabled:false,request_id:'off',expected_revision:1});
  const ack=await f.ctx.gateway.handle(f.connection,'agent.work.append',{node_id:'n',journal_id:'work',from_seq:1,events});
  expect(ack).toMatchObject({type:'agent.work.ack',payload:{through_seq:3}});
  await f.report(2,'disabled');await f.http('PUT',{enabled:true,request_id:'on',expected_revision:2});
  const response=await f.app.inject({method:'POST',url:'/im/v1/agents/a/work/permissions/work-permission',headers:{'x-user':'u1'},payload:{decision:'allow_once'}});
  expect(response.statusCode,response.body).toBe(409);
  expect(f.db.prepare('SELECT through_seq FROM agent_work_journals WHERE journal_id=?').get('work')).toMatchObject({through_seq:3});
});

it('keeps only old Task schedules frozen and releases the specific human-resumed Task',async()=>{
  const f=setup(),tasks=f.ctx.gateway.tasks,human={kind:'user' as const,id:'u1'};
  const graph=tasks.execute(human,'create',{title:'Waiting work',conversation_id:'chat',request_key:'waiting-create',mode:'dag',assignee:{type:'agent',id:'a'},status:'doing'});
  // Persist the already validated native Schedule reference as it exists before disable.
  const row=f.db.prepare('SELECT document_json FROM task_graphs WHERE graph_id=?').get(graph.graph_id) as {document_json:string};
  const document=JSON.parse(row.document_json);document.nodes[0].status='waiting';document.nodes[0].wait={schedule_id:'task-schedule',session_id:'s',owner_agent_id:'a',reason:'Waiting',next_check_at:new Date(Date.now()+60000).toISOString()};
  f.db.prepare('UPDATE task_graphs SET document_json=? WHERE graph_id=?').run(JSON.stringify(document),graph.graph_id);
  await f.report(1,'enabling');await f.report(1,'enabled');
  await f.http('PUT',{enabled:false,request_id:'freeze',expected_revision:1});
  const frozen=()=>f.ctx.gateway.handle(f.connection,'task.execution.frozen_schedules',{node_id:'n',agent_id:'a'});
  expect((await frozen()).payload.schedule_ids).toEqual(['task-schedule']);
  await f.report(2,'disabled');await f.http('PUT',{enabled:true,request_id:'restore',expected_revision:2});
  expect((await frozen()).payload.schedule_ids).toEqual(['task-schedule']);
  tasks.execute(human,'apply',{graph_id:graph.graph_id,base_revision:2,request_key:'resume-one',change_note:'Resume',operations:[{op:'update_task',node_id:'n1',patch:{status:'doing'}}]});
  expect((await frozen()).payload.schedule_ids).toEqual([]);
});

it('requires confirmed stop, preserves chat history and rejects re-registration after deletion', async()=>{
  const f=setup();
  f.connection.agent_deletion_v1=true;
  const path='/im/v1/agents/a/deletion';
  const confirm={request_id:'delete-a',expected_revision:2,expected_profile_version:1};
  const start=await f.ctx.gateway.handle(f.connection,'node.streaming_delta',{node_id:'n',agent_id:'a',conversation_id:'chat',kind:'turn_start',lifecycle_revision:1});
  const messageId=start.payload.message_id;
  const attachments=[{url:'/im/v1/conversations/chat/images/kept-image',file_name:'kept.png',content_type:'image/png'}];
  f.db.prepare("UPDATE messages SET content='Published result',thinking_json='[{}]',attachments_json=? WHERE id=?").run(JSON.stringify(attachments),messageId);
  f.ctx.messaging.event('chat',messageId,'permission.submitted',{request_id:'approval',decision:'allow_once'},'running');
  f.db.prepare(`INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,created_at,updated_at)
    SELECT 'b',owner_id,node_id,'Other Agent',created_at,updated_at FROM agent_profiles WHERE agent_id='a'`).run();
  f.db.prepare(`INSERT INTO agent_settings_snapshots
    SELECT agent_id,'cron',owner_id,node_id,1,workspace_root,profile_version,created_at,'[{"instruction":"Private schedule"}]'
    FROM agent_profiles WHERE agent_id IN ('a','b')`).run();
  f.db.prepare("INSERT INTO channel_manifest_heads(node_id,owner_id,manifest_revision,updated_at) VALUES('n','o1',1,datetime('now'))").run();
  f.db.prepare(`INSERT INTO agent_channel_removals(channel_id,removal_token,owner_id,agent_id,node_id,provider,display_config_json,
    deleted_channel_revision,deletion_manifest_revision,apply_state,expires_at,created_at,updated_at)
    VALUES('a-channel','a-removal','o1','a','n','feishu','{"label":"old channel"}',1,1,'pending',datetime('now'),datetime('now'),datetime('now'))`).run();
  f.db.prepare("INSERT INTO conversations(id,title,created_at) VALUES('empty','No Agent replies',datetime('now'))").run();
  f.db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('empty','u1'),('empty','a1')").run();
  const del=(payload:object,user='u1')=>f.app.inject({method:'POST',url:path,headers:{'x-user':user},payload});
  expect((await del(confirm)).statusCode).toBe(409);
  expect((await del(confirm,'u2')).statusCode).toBe(403);
  await f.report(1,'enabling');await f.report(1,'enabled');
  await f.http('PUT',{enabled:false,request_id:'off',expected_revision:1});
  const stoppingDelete=await del(confirm);
  expect(stoppingDelete.statusCode,stoppingDelete.body).toBe(202);
  expect(stoppingDelete.json().operation.state).toBe('stopping');
  await f.report(2,'disabled');
  const accepted=await del(confirm);
  expect(accepted.statusCode,accepted.body).toBe(200);
  expect(accepted.json().operation.state).toBe('waiting_node');
  const operation_id=accepted.json().operation.operation_id;
  await f.ctx.gateway.handle(f.connection,'agent.deletion.report',{node_id:'n',agent_id:'a',operation_id,state:'deleting'});
  f.frames.length = 0;
  await f.ctx.gateway.handle(f.connection,'node.heartbeat',{node_id:'n'});
  expect(f.frames).toContainEqual(expect.objectContaining({type:'agent.deletion.apply',payload:{agent_id:'a',operation_id,revision:2}}));
  const reconnect=f.ctx.gateway.register(f.connection,{node_id:'n',agents:['b'],capabilities:{agent_lifecycle_v1:true,agent_deletion_v1:true}});
  expect(reconnect.agent_deletions).toMatchObject([{agent_id:'a',operation_id}]);
  expect((await f.app.inject({url:'/im/v1/agents',headers:{'x-user':'u1'}})).json()).toContainEqual(expect.objectContaining({agent_id:'a'}));
  expect((await f.http('PUT',{enabled:true,request_id:'on',expected_revision:2})).statusCode).toBe(409);
  const cursor = Number(f.db.prepare('SELECT MAX(event_id) AS id FROM conversation_events').get()!.id);
  await f.ctx.gateway.handle(f.connection,'agent.deletion.report',{node_id:'n',agent_id:'a',operation_id,state:'deleted'});
  expect(f.ctx.messaging.message(messageId)).toMatchObject({content:'Published result',attachments,thinking:[]});
  expect(f.db.prepare('SELECT agent_id FROM agent_settings_snapshots ORDER BY agent_id').all()).toEqual([{agent_id:'b'}]);
  const priorManifest=new ChannelService(f.db).recordReconcile({node_id:'n',manifest_revision:1,outcome:'retryable_failed',
    failures:[{channel_id:'b-channel'}],removal_outcomes:[{channel_id:'a-channel',removal_token:'a-removal',deletion_manifest_revision:1,outcome:'applied'}]});
  expect(priorManifest).toMatchObject({head_outcome:'accepted',removal_token_outcomes:[{outcome:'already_applied'}]});
  expect(f.db.prepare("SELECT display_config_json FROM agent_channel_removals WHERE removal_token='a-removal'").get()).toEqual({display_config_json:'{}'});
  expect(f.ctx.messaging.conversation('chat','u1')).toMatchObject({execution_cleanup_revision:1});
  expect(f.db.prepare("SELECT event_id FROM conversation_events WHERE event_type='permission.submitted' AND message_id=?").get(messageId)).toBeUndefined();
  const replayed: any[] = [];
  f.ctx.gateway.replay({socket:{readyState:1,bufferedAmount:0,send:(frame:string)=>replayed.push(JSON.parse(frame))},
    userId:'u1',cursor,ready:false} as any,cursor);
  expect(replayed).toContainEqual(expect.objectContaining({event_type:'conversation.execution_cleanup',
    conversation_id:'chat',data:expect.objectContaining({execution_cleanup_revision:1})}));
  expect(replayed).toContainEqual(expect.objectContaining({event_type:'conversation.execution_cleanup',conversation_id:'empty'}));
  expect(f.ctx.messaging.conversation('empty','u1').participants).toContainEqual(expect.objectContaining({id:'a',is_deleted:true}));
  expect(f.ctx.gateway.register(f.connection,{node_id:'n',agents:['a'],capabilities:{agent_lifecycle_v1:true,agent_deletion_v1:true}}).agent_lifecycles).toEqual([]);
  expect((await f.app.inject({url:path,headers:{'x-user':'u1'}})).json().operation.state).toBe('deleted');
});

it('validates invalidated permission cards across chat HTTP and PA observations without waking PA on disable teardown',async()=>{
  const f=setup();
  f.ctx.personal=new PersonalAgents(f.ctx);
  f.db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,created_at,updated_at) VALUES('pa','o1','n','PA','global',datetime('now'),datetime('now'))").run();
  f.db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at) VALUES('pa1','agent:pa','PA','o1',datetime('now'))").run();
  f.db.prepare("INSERT INTO conversations(id,title,type,owner_id,created_at) VALUES('pa-chat','PA','direct','o1',datetime('now'))").run();
  f.db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('pa-chat','u1'),('pa-chat','pa1')").run();
  f.db.prepare("INSERT INTO personal_agent_bindings(binding_id,owner_id,owner_user_id,agent_id,node_id,node_epoch,conversation_id,display_name,request_key,status,created_at) VALUES('b1','o1','u1','pa','n',1,'pa-chat','PA','rk','active',datetime('now'))").run();
  f.db.prepare("INSERT INTO pa_policies(binding_id,revision,excluded_json) VALUES('b1',1,'[]')").run();
  f.ctx.gateway.register(f.connection,{node_id:'n',agents:['a','pa'],capabilities:{agent_lifecycle_v1:true}});
  const start=await f.ctx.gateway.handle(f.connection,'node.streaming_delta',{node_id:'n',agent_id:'a',conversation_id:'chat',kind:'turn_start',lifecycle_revision:1});
  await f.ctx.gateway.handle(f.connection,'node.streaming_delta',{node_id:'n',kind:'message_delta',message_id:start.payload.message_id,delta_text:'Checking workspace...',lifecycle_revision:1});
  await f.ctx.gateway.handle(f.connection,'node.streaming_delta',{node_id:'n',kind:'permission_request',message_id:start.payload.message_id,run_id:'run',lifecycle_revision:1,permission_request:{request_id:'approve',tool_name:'bash',tool_input:{command:'ls'},question:'Allow bash?',options:[{id:'allow_once',label:'Allow once',description:'Allow'}]}});
  // Also exercise a real approval submission without reason (persists `reason: null`) to ensure
  // nullish reason values keep passing chat HTTP and PA observation contract validation.
  const normalStart=await f.ctx.gateway.handle(f.connection,'node.streaming_delta',{node_id:'n',agent_id:'a',conversation_id:'chat',kind:'turn_start',lifecycle_revision:1});
  await f.ctx.gateway.handle(f.connection,'node.streaming_delta',{node_id:'n',kind:'message_delta',message_id:normalStart.payload.message_id,delta_text:'Running normal command...',lifecycle_revision:1});
  await f.ctx.gateway.handle(f.connection,'node.streaming_delta',{node_id:'n',kind:'permission_request',message_id:normalStart.payload.message_id,run_id:'run-2',lifecycle_revision:1,permission_request:{request_id:'approve-null-reason',tool_name:'bash',tool_input:{command:'pwd'},question:'Allow pwd?',options:[{id:'allow_once',label:'Allow once',description:'Allow'}]}});
  expect((await f.app.inject({method:'POST',url:'/im/v1/conversations/chat/permissions/approve-null-reason',headers:{'x-user':'u1'},payload:{message_id:normalStart.payload.message_id,decision:'allow_once'}})).statusCode).toBe(200);
  await f.ctx.gateway.handle(f.connection,'node.streaming_delta',{node_id:'n',kind:'permission_resolved',message_id:normalStart.payload.message_id,request_id:'approve-null-reason',decision:'allow_once',lifecycle_revision:1});
  await f.ctx.gateway.handle(f.connection,'node.streaming_delta',{node_id:'n',kind:'message_completed',message_id:normalStart.payload.message_id,final_content:'Done',lifecycle_revision:1});
  await f.report(1,'enabling');await f.report(1,'enabled');
  expect((await f.http('PUT',{enabled:false,request_id:'off-pa',expected_revision:1})).statusCode).toBe(202);
  // Disabling Agent `a` must not create a new PA observation event for the teardown completion.
  expect(f.db.prepare("SELECT event_id,kind FROM pa_source_events WHERE message_id=? AND kind='message.completed'").all(start.payload.message_id)).toEqual([]);
  // Collaboration scope restriction teardown completions must likewise not wake PA.
  f.ctx.messaging.event('chat',start.payload.message_id,'message.completed',{...f.ctx.messaging.message(start.payload.message_id),interruption_reason:'collaboration_scope_restricted'},'failed');
  expect(f.db.prepare("SELECT event_id,kind FROM pa_source_events WHERE message_id=? AND kind='message.completed'").all(start.payload.message_id)).toEqual([]);
  // Normal message.completed events (without teardown interruption_reason) must still produce PA observations.
  f.ctx.messaging.event('chat',start.payload.message_id,'message.completed',{...f.ctx.messaging.message(start.payload.message_id)},'completed');
  expect(f.db.prepare("SELECT event_id,kind FROM pa_source_events WHERE message_id=? AND kind='message.completed'").all(start.payload.message_id)).toHaveLength(1);
  // HTTP message history with invalidated and null-reason permissions must satisfy the shared contract schema.
  const listed=await f.app.inject({method:'GET',url:'/im/v1/conversations/chat/messages',headers:{'x-user':'u1'}});
  expect(listed.statusCode).toBe(200);
  const decoded=chatHttp.listMessages.response.parse(listed.json());
  const entry=decoded.items.find(item=>('message' in item ? item.message.id : item.id)===start.payload.message_id);
  const invalidatedMsg=entry && ('message' in entry ? entry.message : entry);
  expect(invalidatedMsg?.permission_requests).toMatchObject([{request_id:'approve',status:'invalidated',reason:'agent_disabled'}]);
  // Even if PA observations reference invalidated or null-reason permission messages, pa.observations.read
  // must pass Gateway.handle checkGatewayReply validation without throwing GatewayReplyError (WS 1011).
  const obs=await f.ctx.gateway.handle(f.connection,'pa.observations.read',{node_id:'n',request_id:'obs-1',agent_id:'pa',binding_id:'b1',epoch:1,limit:10});
  expect(obs.type).toBe('pa.observations.read.result');
  expect(obs.payload.ok).toBe(true);
  expect(obs.payload.result.items.some((item:any)=>item.message_id===start.payload.message_id && item.message?.permission_requests?.[0]?.status==='invalidated')).toBe(true);
  expect(obs.payload.result.items.some((item:any)=>item.message_id===normalStart.payload.message_id && item.message?.permission_requests?.[0]?.reason===null)).toBe(true);
});
