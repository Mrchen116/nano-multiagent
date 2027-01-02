import {expect,it} from 'vitest';
import {personalFixture} from './personal-fixture.js';

function setup() {
 const f=personalFixture();
 f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run('["crewden","agent_creation"]');
 const owner=f.ctx.messaging.insertMessage('chat','u1','user','Pin my chat with Peer',[],'origin','completed');
 const call=(params:Record<string,unknown>)=>f.service.handle(f.principal,'pa.operation',{...f.args,...params});
 const pin={action:'request',operation:'chat.set_preferences',args:{conversation_id:'peer',pinned:true},source_message_id:owner.id,request_key:'pin'};
 return {...f,call,pin};
}

it('exposes the delegated operation catalog only to the active PA',async()=>{
 const f=setup();
 expect(await f.call({action:'describe'})).toHaveProperty('operations');
 await expect(f.call({action:'describe',binding_id:'foreign'})).rejects.toBeDefined();
 f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json='[]' WHERE agent_id='a'").run();
 await expect(f.call({action:'describe'})).rejects.toBeDefined();
});

it('does not accept a write via a query or a non-owner source',async()=>{
 const f=setup();
 await expect(f.call({...f.pin,action:'query'})).rejects.toBeDefined();
 await expect(f.call({...f.pin,source_message_id:'forged'})).rejects.toBeDefined();
});

it('pins only for the owner and rejects a changed request replay',async()=>{
 const f=setup();
 const result=await f.call(f.pin);
 expect(result).toMatchObject({status:'completed'});
 expect(f.ctx.messaging.conversation('peer','u1').is_pinned).toBe(true);
 expect(f.ctx.messaging.conversation('peer','u2').is_pinned).toBe(false);
 expect(await f.call({...f.pin,request_key:'again'})).toMatchObject({operation_ref:result.operation_ref});
 await expect(f.call({...f.pin,args:{conversation_id:'peer',pinned:false}})).rejects.toThrow('conflict');
});

import {PaOperations} from '../src/pa-operations.js';
import {connectFixtureGateway} from './control-fixture.js';
function creation(path=false) {
 const f=setup();
 connectFixtureGateway(f);
 const creations=new Set<string>();
 const request={...f.pin,operation:'agent.create',request_key:'design',
   args:{display_name:'设计',initial_role:'负责设计',...(path?{workspace_root:'/design'}:{})}};
 f.ctx.gateway.request=async(_node,method,args)=>{
   if(method==='node.capabilities.resolve')return {capabilities:{skills:[],tools:[],features:[],models:[{name:'test'}],platform_default_model:'test'}};
   if(method==='agent.create'){
     creations.add(args.operation_id);
     return {status:'applied',operation_id:args.operation_id,candidate_fingerprint:args.candidate_fingerprint,agent:{...args.agent,workspace_root:args.agent.workspace_root||'/agents/'+args.agent.agent_id,workspace_is_default:!args.agent.workspace_root}};
   }
   return null;
 };
 return {...f,request,creations,ops:new PaOperations(f.service),owner:f.ctx.identity.user('u1')!,other:f.ctx.identity.user('u2')!};
}


function createInput(f:ReturnType<typeof creation>,name:string) {
  return {...f.request,request_key:name,args:{display_name:name,initial_role:'负责'+name}};
}

it('leaves sequencing to the PA and rejects retired composite requests',async()=>{
 const f=creation();
 expect((await f.call({action:'describe'})).operations).not.toHaveProperty(['team.assemble']);
 await expect(f.call({...f.request,operation:'team.assemble',args:{title:'合并',agents:[f.request.args]}})).rejects.toBeDefined();
 for(const args of [{agents:[]},{pinned:true},{agent_id:'agent'},{confirm_existing_workspace:true},{approval_mode:'auto'}])
   await expect(f.call({...f.request,args:{...f.request.args,...args}})).rejects.toBeDefined();
 expect(f.creations.size).toBe(0);
 const participants=[];
 for(const name of ['产品','设计','开发']){
   const input=createInput(f,name);
   const r=await f.call(input);
   expect(r.status).toBe('completed');
   expect(await f.call(input)).toEqual(r);
   expect(await f.call({...input,request_key:'alternate-'+name})).toEqual(r);
   participants.push({type:'agent',id:r.result.agent_id});
 }
 expect(f.creations.size).toBe(3);
 expect(f.db.prepare("SELECT 1 FROM conversations WHERE title='春季发布'").get()).toBeUndefined();
 const group={...f.pin,operation:'chat.create_group',request_key:'group',args:{title:'春季发布',participants}};
 const r=await f.call(group);
 expect(r).toMatchObject({status:'completed',result:{pinned:false,creator_id:'u1',visibility:'private'}});
 const cid=r.result.conversation_id;
 const members=f.db.prepare('SELECT user_id FROM conversation_participants WHERE conversation_id=?').all(cid).map(x=>x.user_id);
 expect(members).toHaveLength(4);expect(members).toContain('u1');expect(members).not.toContain('a1');
 expect(await f.call(group)).toEqual(r);
 expect((await f.call({...f.pin,args:{conversation_id:cid,pinned:true}})).status).toBe('completed');
 expect(f.ctx.messaging.conversation(cid,'u1').is_pinned).toBe(true);
 expect(f.db.prepare('SELECT 1 FROM pa_delegated_operations WHERE message_id IS NOT NULL').get()).toBeUndefined();
});

it('requires a separate decision for each protected creation and preserves the first on cancellation',async()=>{
 const f=creation(true);
 const args={...f.request.args,main_runtime:'dsh',default_model:'test',collaboration_scope:'project'};
 const first=await f.call({...f.request,args});
 const card=f.ops.view(f.owner,first.operation_ref);
 expect(card.status).toBe('pending');
 expect(JSON.stringify(card.details)).toContain('test');
 expect(JSON.stringify(card.details)).toContain('项目');
 expect(f.creations.size).toBe(0);
 await f.ops.decide(f.owner,first.operation_ref,{decision:'confirm',revision:1});
 const second=await f.call({...f.request,request_key:'second',args:{display_name:'编辑',workspace_root:'/edit'}});
 expect(second.status).toBe('pending');
 await f.ops.decide(f.owner,second.operation_ref,{decision:'cancel',revision:1});
 expect(f.creations.size).toBe(1);
 expect(f.db.prepare("SELECT collaboration_scope FROM agent_profiles WHERE display_name='设计'").get()?.collaboration_scope).toBe('project');
 expect(f.db.prepare("SELECT 1 FROM agent_profiles WHERE display_name='编辑'").get()).toBeUndefined();
});

it('only accepts the owner’s card decision for the frozen assistant once',async()=>{
 const f=creation(true);
 const r=await f.call(f.request);
 expect(r.status).toBe('pending');expect(f.creations.size).toBe(0);
 expect(f.ops.view(f.owner,r.operation_ref).impact).toContain('设计将能读写已有目录 /design');
 const ref=r.operation_ref;
 const decision={decision:'confirm' as const,revision:1};
 await expect(f.ops.decide(f.other,ref,decision)).rejects.toBeDefined();
 await expect(f.call({...f.request,action:'confirm',operation_ref:ref})).rejects.toBeDefined();
 expect(f.creations.size).toBe(0);
 const results=await Promise.allSettled([f.ops.decide(f.owner,ref,decision),f.ops.decide(f.owner,ref,decision)]);
 expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);
 expect(f.ops.view(f.owner,ref).status).toBe('completed');
 expect(f.creations.size).toBe(1);
 await expect(f.ops.decide(f.owner,ref,decision)).rejects.toBeDefined();
});
it('cancels a plan before creating anything',async()=>{
 const f=creation(true), r=await f.call(f.request);
 const card=await f.ops.decide(f.owner,r.operation_ref,{revision:1,decision:'cancel'});
 expect(card.status).toBe('cancelled');expect(f.creations.size).toBe(0);
});

import {TaskGraphService} from '../src/task-graphs.js';
it.each(['task_graph','crewden','mixed'])('keeps private PA work direct and protects other creators in %s',async mode=>{
 const f=setup();
 const service=f.ctx.gateway.tasks=new TaskGraphService(f.db,f.ctx.messaging);
 f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run('["crewden","task_graph"]');
 const agent={kind:'agent' as const,id:'a',node_id:'n'};
 const root=service.execute(agent,'create',{conversation_id:'chat',title:'PA draft',mode:'dag',request_key:'create'});
 const graph_id=root.graph_id;
 if(mode==='mixed')service.execute({kind:'user',id:'u1'},'apply',{graph_id,base_revision:1,request_key:'child',
   change_note:'Owner follow-up',operations:[{op:'add_task',container_id:'n1',client_ref:'c',title:'Owner task'}]});
 const args={graph_id,base_revision:mode==='mixed'?2:1};
 if(mode==='crewden'){
   expect(await f.call({...f.pin,operation:'task.delete',args})).toMatchObject({status:'completed'});
 }else{
   const command={...args,request_key:'delete'};
   const resp=await f.service.handle(f.principal,'pa.action.prepare',{...f.args,request_key:'private-d',
     task:{action:'delete',arguments:command,source_message_id:f.pin.source_message_id}});
   if(mode==='mixed'){
     expect(resp.state).toBe('pending_approval');
     expect(()=>service.execute(agent,'delete',command)).toThrow();
     expect(f.db.prepare('SELECT 1 FROM task_graphs WHERE graph_id=?').get(graph_id)).toBeTruthy();
     return;
   }
   expect(resp.owner_private).toBe(true);
   service.execute(agent,'delete',command);
 }
 expect(f.db.prepare('SELECT 1 FROM task_graphs WHERE graph_id=?').get(graph_id)).toBeUndefined();
 expect(f.db.prepare('SELECT 1 FROM pa_delegated_operations WHERE message_id IS NOT NULL').get()).toBeUndefined();
});

it('binds deletion of a private task to an actual owner decision, including direct command fallback',async()=>{
 const f=setup(); const service=new TaskGraphService(f.db,f.ctx.messaging);
 f.ctx.gateway.tasks=service;
 f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run('["crewden","task_graph"]');
 const root=service.execute({kind:'user',id:'u1'},'create',{conversation_id:'chat',title:'remove',mode:'dag',request_key:'t'});
 const args={graph_id:root.graph_id,base_revision:1,request_key:'d'};
 const resp=await f.service.handle(f.principal,'pa.action.prepare',{...f.args,request_key:'private-d',
  task:{action:'delete',arguments:args,source_message_id:f.pin.source_message_id}});
 expect(resp.state).toBe('pending_approval');
 expect(f.db.prepare('SELECT 1 FROM task_graphs WHERE graph_id=?').get(root.graph_id)).toBeTruthy();
 // Stale base_revision on task.delete returns structured 409 task_revision_changed with current_revision.
 await expect(
   f.call({ ...f.pin, request_key: 'stale-del', operation: 'task.delete', args: { graph_id: root.graph_id, base_revision: 99 } }),
 ).rejects.toMatchObject({
   statusCode: 409,
   detail: {
     code: 'task_revision_changed',
     current_revision: 1,
   },
 });
 await new PaOperations(f.service).decide(f.ctx.identity.user('u1')!,resp.operation_ref,{revision:1,decision:'confirm'});
 expect(f.db.prepare('SELECT 1 FROM task_graphs WHERE graph_id=?').get(root.graph_id)).toBeUndefined();
});

it('keeps a high-impact delivery behind both review and an owner decision',async()=>{
 const f=setup();
 // Main PA sends are fixed tools and never appear in the configurable allowlist.
 expect((await f.call({action:'describe'})).operations).toHaveProperty(['message.send']);
 const message='Approved scope only';
 const prepare=await f.service.handle(f.principal,'pa.action.prepare',{...f.args,
   request_key:'commitment',representation:'owner',conversation_id:'peer',content:message,owner_card_source:f.pin.source_message_id});
 const approved=f.service.actions.review(f.principal,{...f.args,proposal_ref:prepare.proposal_ref,
   payload_digest:prepare.payload_digest,evidence_digest:prepare.evidence_digest,verdict:{decision:'allow'}});
 const params={...f.args,proposal_ref:prepare.proposal_ref,verdict_ref:approved.verdict_ref};
 const pending=await f.service.handle(f.principal,'pa.action.commit',params);
 expect(pending.state).toBe('pending_approval');
 const sent=()=>f.db.prepare("SELECT count(*) n FROM messages WHERE content=? AND conversation_id='peer'").get(message)?.n;
 expect(sent()).toBe(0);
 expect(()=>f.service.actions.commit(f.principal,params)).toThrow();
 const ops=new PaOperations(f.service);
 await ops.decide(f.ctx.identity.user('u1')!,pending.operation_ref,{decision:'confirm',revision:1});
 expect(sent()).toBe(0);
 const claims=f.service.observations(f.principal,f.args).approved_deliveries;
 expect(claims).toEqual([{decision_ref:pending.operation_ref,proposal_ref:params.proposal_ref,verdict_ref:params.verdict_ref}]);
 const forged=await f.service.handle(f.principal,'pa.action.commit',{...params,decision_ref:'other'});
 expect(forged.state).toBe('not_sent');
 expect(sent()).toBe(0);
 const claim=await f.service.handle(f.principal,'pa.action.commit',{...params,decision_ref:pending.operation_ref});
 expect(f.service.observations(f.principal,f.args).approved_deliveries).toBeUndefined();
 expect(ops.view(f.ctx.identity.user('u1')!,pending.operation_ref).status).toBe('completed');
 expect(claim.state).toBe('confirmed'); expect(sent()).toBe(1);
 await f.service.handle(f.principal,'pa.action.commit',{...params,decision_ref:pending.operation_ref});
 expect(sent()).toBe(1);
});

it('recovers the original group after a lost receipt and retries only a verified failed pin',async()=>{
 const f=creation();
 const a=await f.call(f.request);
 const group={...f.pin,operation:'chat.create_group',request_key:'group',args:{title:'春季发布',participants:[{type:'agent',id:a.result.agent_id}]}};
 const op=await f.call(group);
 const cid=op.result.conversation_id;
 const row=f.db.prepare('SELECT * FROM pa_delegated_operations WHERE id=?').get(op.operation_ref)!;
 expect(JSON.parse(String(row.progress_json))).toMatchObject({conversation_id:cid});
 f.ops.update(row,{status:'running',actions:[]});
 f.db.prepare('UPDATE pa_delegated_operations SET result_json=NULL WHERE id=?').run(op.operation_ref);
 f.ops.recoverInterrupted();
 expect(await f.call(group)).toMatchObject({status:'completed',result:{conversation_id:cid}});
 const pin={...f.pin,args:{conversation_id:cid,pinned:true}};
 const update=f.ctx.messaging.prepareUpdateConversation.bind(f.ctx.messaging);
 f.ctx.messaging.prepareUpdateConversation=()=>()=>{throw Error('offline');};
 await expect(f.call(pin)).rejects.toThrow('offline');
 f.ctx.messaging.prepareUpdateConversation=update;
 expect((await f.call(pin)).status).toBe('failed');
 expect(f.ctx.messaging.conversation(cid,'u1').is_pinned).toBe(false);
 const next=f.ctx.messaging.insertMessage('chat','u1','user','Continue',[],'next','completed');
 expect((await f.call({...pin,source_message_id:next.id,request_key:'pin-again'})).status).toBe('completed');
 expect(f.ctx.messaging.conversation(cid,'u1').is_pinned).toBe(true);
 expect(f.creations.size).toBe(1);
 expect(f.db.prepare("SELECT count(*) n FROM conversations WHERE title='春季发布'").get()!.n).toBe(1);
});

it('does not resurrect a pending card after the owner changed source permissions',async()=>{
 const f=creation(true);
 const r=await f.call(f.request);
 const binding=f.service.binding(f.owner.owner_id)!;
 const policy=f.service.policy(binding.binding_id);
 const next=f.service.updatePolicy(f.owner.owner_id,{expected_revision:policy.revision,excluded_conversation_ids:['peer']});
 f.service.updatePolicy(f.owner.owner_id,{expected_revision:next.revision,excluded_conversation_ids:[]});
 expect(f.ops.view(f.owner,r.operation_ref).status).toBe('stale');
 expect(f.creations.size).toBe(0);
});

import {createIdentity} from '../src/identity.js';

it('shows only safe Solo device and hosting facts, protects the host, and revokes one selected paired node on approval',async()=>{
 const f=setup();
 f.ctx.soloMode=true;
 f.db.exec("INSERT OR REPLACE INTO company_initialization VALUES(1,'u1','[]')");
 f.ctx.identity=createIdentity(f.db,'testing',undefined,{soloMode:true});
 f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run('["crewden","node_management"]');
 f.db.exec("INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES('second','o1','Office node','online')");
 f.db.exec("INSERT INTO solo_team_hosting(singleton,invite_enabled,primary_host_node_id,allowed_origins_json,updated_at) VALUES(1,0,'n','[]',1)");
 const devices=await f.call({action:'query',operation:'solo.devices'});
 expect(devices.items).toMatchObject([{kind:'host_node',revocable:false},{kind:'paired_node',revocable:true}]);
 const hosting=await f.call({action:'query',operation:'solo.hosting'});
 expect(hosting).toMatchObject({invite_enabled:false,invite_code:null,invite_url:null});
 const user=f.ctx.identity.user('u1')!;
 const enabled=f.ctx.identity.updateSoloTeamHosting(user,{invite_enabled:true},'http://127.0.0.1');
 expect(enabled.invite_code).toBeTruthy();
 expect(await f.call({action:'query',operation:'solo.hosting'})).toMatchObject({invite_code:enabled.invite_code,invite_url:null});
 f.db.exec("UPDATE solo_team_hosting SET share_origin='https://team.example.test'");
 const shared=await f.call({action:'query',operation:'solo.hosting'});
 expect(shared).toEqual(f.ctx.identity.getSoloTeamHosting(user));
 expect(shared.invite_url).toContain(enabled.invite_code);
 expect(()=>f.ctx.identity.getSoloTeamHosting(f.ctx.identity.user('u2')!)).toThrow();
 const catalog=await f.call({action:'describe'});
 expect(catalog.operations).not.toHaveProperty('desktop.status');
 expect(catalog.operations['desktop.enable_lan']).toContain('node_management');
 const revoke=(device_id:string)=>f.call({...f.pin,operation:'solo.revoke_device',args:{device_id}});
 await expect(revoke('node:n')).rejects.toBeDefined();
 const ids:string[]=[];
 f.ctx.gateway.revokeNode=(id)=>ids.push(id);
 const card=await revoke('node:second');
 expect(card.status).toBe('pending');
 expect(ids).toHaveLength(0);
 const ops=new PaOperations(f.service);
 await ops.decide(f.ctx.identity.user('u1')!,card.operation_ref,{revision:1,decision:'confirm'});
 expect(ids).toEqual(['second']);
 expect((await f.call({action:'query',operation:'solo.devices'})).items).toHaveLength(1);
});

it('distinguishes a definitive workspace rejection from a lost receipt and offers no dead-end retry',async()=>{
 const f=creation(true);
 const request=f.ctx.gateway.request;
 f.ctx.gateway.request=async(node,method,args)=>method==='agent.create'?
   {status:'rejected',operation_id:args.operation_id,candidate_fingerprint:args.candidate_fingerprint,error_code:'workspace_confirmation_required',message:'Workspace target requires confirmation.'}:request(node,method,args);
 const card=await f.call(f.request);
 const after=await f.ops.decide(f.owner,card.operation_ref,{revision:1,decision:'confirm'});
 expect(after.status).toBe('failed');
 expect(after.actions).toEqual([]);
 expect(after.impact).toContain('目录授权');
 expect(after.impact).toContain('拒绝');
});

it.each(['continue','stop'])('reconciles the second creation on lost acknowledgement before %s',async choice=>{
 const f=creation();
 const request=f.ctx.gateway.request;
 const attempts:string[]=[];
 let accepted:any;
 let online=false;
 f.ctx.gateway.request=async(node,method,args)=>{
   if(method==='agent.config.operation.status')return online&&args.operation_id===accepted?.operation_id?accepted:null;
   const response=await request(node,method,args);
   if(method!=='agent.create')return response;
   attempts.push(args.operation_id);
   if(attempts.length!==2)return response;
   accepted=response;
   return null;
 };
 const first=await f.call(createInput(f,'产品'));
 const input=createInput(f,'设计');
 const second=await f.call(input);
 expect(second.status).toBe('unknown');
 expect((await f.call(input)).status).toBe('unknown');
 expect(attempts).toHaveLength(2);
 expect(f.db.prepare("SELECT 1 FROM conversations WHERE title='春季发布'").get()).toBeUndefined();
 online=true;
 const checked=await f.call({action:'status',operation_ref:second.operation_ref});
 expect(checked.status).toBe('completed');
 expect(checked.result.agent_id).not.toBe(first.result.agent_id);
 expect(await f.call(input)).toEqual(checked);
 if(choice==='continue'){
   const next=f.ctx.messaging.insertMessage('chat','u1','user','Continue',[],'next','completed');
   const last=await f.call({...createInput(f,'开发'),source_message_id:next.id});
   const participants=[first,checked,last].map(r=>({type:'agent',id:r.result.agent_id}));
   const group=await f.call({...f.pin,source_message_id:next.id,operation:'chat.create_group',request_key:'group',args:{title:'春季发布',participants}});
   expect(group.result.participant_ids).toHaveLength(4);
 }
 expect(attempts).toHaveLength(choice==='continue'?3:2);
 expect(new Set(attempts).size).toBe(attempts.length);
 expect(f.db.prepare("SELECT count(*) n FROM conversations WHERE title='春季发布'").get()?.n).toBe(choice==='continue'?1:0);
 expect(f.db.prepare("SELECT count(*) n FROM agent_profiles WHERE display_name IN ('产品','设计','开发')").get()?.n).toBe(choice==='continue'?3:2);
});

import {reportAgentDeletion} from '../src/agent-deletion.js';
it('projects live creation receipts without re-opening hidden chats or reviving deleted assistants',async()=>{
 const f=creation();
 const original=await f.call(f.request);
 const cid=original.result.urls.chat.split('/').at(-1);
 const id=original.result.agent_id;
 const read=()=>f.call({action:'status',operation_ref:original.operation_ref});
 f.db.prepare("INSERT INTO conversation_user_hidden(conversation_id,user_id,hidden_at) VALUES(?,'u1',?)").run(cid,new Date().toISOString());
 expect((await read()).result.urls.chat).toBeUndefined();
 expect(f.db.prepare("SELECT 1 FROM conversation_user_hidden WHERE conversation_id=? AND user_id='u1'").get(cid)).toBeTruthy();
 f.db.prepare('UPDATE conversations SET direct_key=NULL WHERE id=?').run(cid);
 const count=()=>f.db.prepare('SELECT COUNT(*) n FROM conversations').get()?.n;
 const total=count();
 expect((await f.call(f.request)).result.urls.chat).toBeUndefined();
 expect(count()).toBe(total);
 const deletion={agent_id:id,operation_id:'retire-agent',state:'deleting'};
 f.db.prepare(`INSERT INTO agent_deletions(agent_id,operation_id,request_id,owner_id,node_id,node_epoch,revision,profile_version,state)
   VALUES(?,?,'delete-request','o1','n',1,2,1,'deleting')`).run(id,deletion.operation_id);
 reportAgentDeletion(f.ctx,deletion,{state:'deleted'});
 for(const r of [await read(),await f.call(f.request)]){
   expect(r.result.reason).toBe('deleted');
   expect(r.result.urls).toBeUndefined();
 }
 expect(f.creations.size).toBe(1);
});

it('reports an interrupted creation that never entered the creation service without dispatching it',async()=>{
 const f=creation(true);
 const pending=await f.call(f.request);
 const row=f.db.prepare('SELECT * FROM pa_delegated_operations WHERE id=?').get(pending.operation_ref)!;
 f.ops.update(row,{status:'running',actions:[]});
 f.ops.recoverInterrupted();
 const result=await f.call({action:'status',operation_ref:pending.operation_ref});
 expect(result).toMatchObject({status:'failed',result:{reason:'not_started'}});
 expect(f.creations.size).toBe(0);
});
it.each([['deleted',false],['failed',false],['deleted',true]] as const)(
 'settles a pending owner deletion on node report %s without another turn (restart=%s)',async (state,restart)=>{
 const f=creation();
 const id=(await f.call(f.request)).result.agent_id;
 f.db.prepare("UPDATE agent_profiles SET tool_allowlist_json=? WHERE agent_id='a'").run('["crewden","agent_management"]');
 Object.assign(f.ctx.gateway,{trajectory:{closeAgent() {}},tasks:{freezeAgent() {}}});
 Object.assign(f.ctx.gateway.nodes.get('n')!,{agent_deletion_v1:true,agent_lifecycle_v1:true});
 const input={...f.pin,operation:'agent.delete',request_key:'remove',args:{agent_id:id}};
 const op=await f.call(input);
 const card=()=>f.ops.view(f.owner,op.operation_ref);
 expect(card().status).toBe('pending');
 expect(f.db.prepare('SELECT * FROM agent_deletions WHERE agent_id=?').get(id)).toBeUndefined();
 await f.ops.decide(f.owner,op.operation_ref,{decision:'confirm',revision:op.revision});
 const saved=f.db.prepare("SELECT * FROM agent_deletions WHERE agent_id=?").get(id)!;
 expect(card().status).toBe('unknown');
 if(restart)f.ctx.personal=undefined;
 reportAgentDeletion(f.ctx,saved,{state});
 if(restart){
   f.ctx.personal=f.service;
   expect(card().status).toBe('unknown');
   f.ops.recoverInterrupted();
 }
 if(state==='deleted')expect(card().impact).toContain('已保留工作目录');
 const status=state==='deleted'?'completed':'failed';
 expect(card()).toMatchObject({status,actions:[]});
 const revision=card().revision;
 reportAgentDeletion(f.ctx,f.db.prepare('SELECT * FROM agent_deletions WHERE agent_id=?').get(id)!,{state});
 expect(card().revision).toBe(revision);
 expect(await f.call({action:'status',operation_ref:op.operation_ref})).toMatchObject({status,result:{state,agent_id:id}});
});
