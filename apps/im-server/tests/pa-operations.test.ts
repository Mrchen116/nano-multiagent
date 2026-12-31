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
