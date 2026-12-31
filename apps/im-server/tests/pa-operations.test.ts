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
function assembly(path=false) {
 const f=setup();
 connectFixtureGateway(f);
 const creations=new Set<string>();
 const request={...f.pin,operation:'team.assemble',args:{title:'春季发布',pinned:true,
   agents:['产品','设计','开发'].map((display_name,i)=>({display_name,initial_role:'负责'+display_name,...(path&&i===1?{workspace_root:'/design'}:{})}))}};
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

it('creates three assistants, a private owner group and pin with no approval',async()=>{
 const f=assembly();
 const r=await f.call(f.request);
 expect(r).toMatchObject({status:'completed',result:{pinned:true,creator_id:'u1'}});
 expect(f.creations.size).toBe(3);
 const members=f.db.prepare('SELECT user_id FROM conversation_participants WHERE conversation_id=?').all(r.result.conversation_id).map(x=>x.user_id);
 expect(members).toHaveLength(4); expect(members).toContain('u1');expect(members).not.toContain('a1');
 expect(await f.call(f.request)).toEqual(r);
});

it('only accepts the owner’s card decision for the frozen team once',async()=>{
 const f=assembly(true);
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
 expect(f.creations.size).toBe(3);
 await expect(f.ops.decide(f.owner,ref,decision)).rejects.toBeDefined();
});
it('cancels a plan before creating anything',async()=>{
 const f=assembly(true), r=await f.call(f.request);
 const card=await f.ops.decide(f.owner,r.operation_ref,{revision:1,decision:'cancel'});
 expect(card.status).toBe('cancelled');expect(f.creations.size).toBe(0);
});

import {TaskGraphService} from '../src/task-graphs.js';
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

it('recovers a lost pin receipt after restart without creating another group or agent',async()=>{
 const f=assembly();
 const update=f.ctx.messaging.updateConversation.bind(f.ctx.messaging);
 f.ctx.messaging.updateConversation=()=>{throw Error('offline');};
 const op=await f.call(f.request);
 expect(op.status).toBe('failed');
 const row=f.db.prepare('SELECT * FROM pa_delegated_operations WHERE id=?').get(op.operation_ref)!;
 const chat=JSON.parse(String(row.progress_json)).conversation_id;
 expect(chat).toBeTruthy();
 f.ctx.messaging.updateConversation=update;
 // Model a process loss just after committing the group and before receiving a pin result.
 f.ops.update(row,{status:'running',actions:[]});
 f.ops.recoverInterrupted();
 const current=f.ops.view(f.owner,op.operation_ref);
 expect(current.status).toBe('unknown');
 const done=await f.ops.decide(f.owner,op.operation_ref,{decision:'resume',revision:current.revision});
 expect(done).toMatchObject({status:'completed',result_conversation_id:chat});
 expect(f.creations.size).toBe(3);
 expect(f.db.prepare("SELECT count(*) n FROM conversations WHERE title='春季发布'").get()!.n).toBe(1);
});

it('does not resurrect a pending card after the owner changed source permissions',async()=>{
 const f=assembly(true);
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
 expect(hosting).not.toHaveProperty('invite_code');
 expect(hosting).not.toHaveProperty('invite_url');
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
 const f=assembly(true);
 const request=f.ctx.gateway.request;
 f.ctx.gateway.request=async(node,method,args)=>method==='agent.create'?
   {status:'rejected',operation_id:args.operation_id,candidate_fingerprint:args.candidate_fingerprint,error_code:'workspace_confirmation_required',message:'Workspace target requires confirmation.'}:request(node,method,args);
 const card=await f.call(f.request);
 const after=await f.ops.decide(f.owner,card.operation_ref,{revision:1,decision:'confirm'});
 expect(after.status).toBe('failed');
 expect(after.actions).toEqual([]);
 expect(after.impact).toContain('目录授权');
 expect(after.steps?.[0]?.status).toBe('已拒绝');
});

it.each([['resume',false],['cancel',false],['cancel',true]] as const)(
 'keeps accepted slots on lost acknowledgement, decision %s with late receipt %s',async (decision,received)=>{
 const f=assembly();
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
 const first=await f.call(f.request);
 expect(first).toMatchObject({status:'unknown',owner_notified:true});
 expect(await f.call({action:'status',operation_ref:first.operation_ref})).toMatchObject({
   owner_notified:true,revision:first.revision,status:'unknown',
 });
 expect(first.steps.map((s:any)=>s.status)).toEqual(['已创建','待核实','未创建']);
 expect(attempts).toHaveLength(2);
 expect(await f.call(f.request)).toEqual(first);
 expect(attempts).toHaveLength(2);
 expect(f.db.prepare("SELECT 1 FROM conversations WHERE title='春季发布'").get()).toBeUndefined();
 online=true;
 if(received){
   const receipt=await f.service.handle(f.principal,'pa.agent.creation',{...f.args,action:'status',request_key:'team:'+first.operation_ref+':1'});
   expect(receipt.status).toBe('created');
 }
 const result=await f.ops.decide(f.owner,first.operation_ref,{revision:first.revision,decision});
 expect(result.status).toBe(decision==='resume'?'completed':'stopped');
 expect(result.steps?.map(s=>s.status)).toEqual(['已创建',received||decision==='resume'?'已创建':'待核实',decision==='resume'?'已创建':'未创建']);
 expect(attempts).toHaveLength(decision==='resume'?3:2);
 expect(new Set(attempts).size).toBe(attempts.length);
 expect(f.db.prepare("SELECT count(*) n FROM conversations WHERE title='春季发布'").get()?.n).toBe(decision==='resume'?1:0);
 expect(f.db.prepare("SELECT count(*) n FROM agent_profiles WHERE agent_id LIKE 'team-%'").get()?.n).toBe(decision==='resume'?3:received?2:1);
 await expect(f.ops.decide(f.owner,first.operation_ref,{revision:first.revision,decision})).rejects.toBeDefined();
});
