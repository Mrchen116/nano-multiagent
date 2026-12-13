import Fastify from 'fastify';
import {it, expect, vi} from 'vitest';
import {fixture,connectFixtureGateway} from './control-fixture.js';
import {registerControlRoutes} from '../src/control-routes.js';
import {contactDetail} from '../src/contacts.js';
import {personalFixture} from './personal-fixture.js';
import {SignatureJobs} from '../src/agent-signatures.js';

const hash='a'.repeat(64);
function setup(personal=false){
 const f=personal?personalFixture():fixture();
 const {ctx,db}=f;
 const connection=connectFixtureGateway(f);
 db.prepare("UPDATE agent_profiles SET work_mode='global' WHERE agent_id='a'").run();
 const app=Fastify();
 app.setErrorHandler((error:any,_req,reply)=>reply.code(error.statusCode??500).send({detail:error.detail??error.message}));
 registerControlRoutes(app,ctx);
 const generate=vi.fn(async(_input:unknown):Promise<{signature:string}|{error:string}>=>({signature:'帮你把想法变成计划'}));
 ctx.gateway.request=async(_node,command,input)=>{
  if(command==='node.agent.signature.request')return generate(input);
  if(command==='agent.config.apply')return {status:'applied',operation_id:input.operation_id,candidate_fingerprint:input.candidate_fingerprint,agent:input.agent};
  throw new Error(command);
 };
 const jobs=new SignatureJobs(ctx);
 const run=(role=hash)=>jobs.observe(connection,{a:role});
 const viewer=ctx.identity.user('u2')!;
 const contact=()=>contactDetail(db,viewer,'a1');
 const read=async()=> (await app.inject('/im/v1/agents/a/settings?view=saved')).json().config;
 const write=async(mode:string,description:string)=>{
   const res=await app.inject({method:'PATCH',url:'/im/v1/agents/a/config',payload:{
    display_name:'Agent',description,signature_mode:mode,profile_version:(await read()).profile_version,
   }});
   expect(res.statusCode,res.body).toBe(200);return res.json();
 };
 return {ctx,db,app,run,generate,contact,read,write};
}

it('publishes only a signature to visible contacts and deduplicates unchanged role and name',async()=>{
 const {run,db,generate,contact,read}=setup();
 await run('');expect(generate).not.toHaveBeenCalled();
 await run();await run();
 expect(generate).toHaveBeenCalledExactlyOnceWith({agent_id:'a',display_name:'Agent',role_hash:hash});
 expect(contact()?.signature).toBe('帮你把想法变成计划');
 expect(contact()).not.toHaveProperty('signature_source');
 expect(await read()).toMatchObject({signature_source:'auto',signature_status:'ready',profile_version:1});
 db.prepare("UPDATE agent_profiles SET display_name='New name'").run();
 await run();await run('b'.repeat(64));expect(generate).toHaveBeenCalledTimes(3);
 db.prepare("UPDATE agent_profiles SET collaboration_scope='owner_only'").run();
 expect(contact()).toBeUndefined();
});
it('preserves private legacy text, explicit clearing and resuming AI across normal config saves',async()=>{
 const {db,run,generate,contact,read,write}=setup();
 db.prepare("UPDATE agent_profiles SET description='old private note'").run();
 await run();expect(generate).not.toHaveBeenCalled();expect(contact()?.signature).toBeUndefined();
 expect(await read()).toMatchObject({signature_source:'legacy',description:'old private note'});
 expect(await write('manual','Writer')).toMatchObject({signature_source:'manual',signature:'Writer'});
 expect(contact()?.signature).toBe('Writer');
 await write('manual','');await run();expect(contact()?.signature).toBeUndefined();
 expect(generate).not.toHaveBeenCalled();
 await write('auto','');await run();expect(generate).toHaveBeenCalledOnce();
 expect(contact()?.signature).toBe('帮你把想法变成计划');
});
it('rejects a late response after a manual override and leaves manual text in place after a failed retry',async()=>{
 const {run,generate,contact,write}=setup();
 const deferred=Promise.withResolvers<{signature:string}>();
 generate.mockReturnValueOnce(deferred.promise);
 const pending=run();
 expect(generate).toHaveBeenCalledOnce();
 await write('manual','My own words');deferred.resolve({signature:'Too late'});await pending;
 expect(contact()?.signature).toBe('My own words');
 await write('auto','');generate.mockRejectedValueOnce(new Error('offline'));await run();
 expect(contact()?.signature).toBe('My own words');
});
it('does not generate for personal assistants or single-thread agents',async()=>{
 const personal=setup(true);await personal.run();expect(personal.generate).not.toHaveBeenCalled();
 const single=setup();single.db.prepare("UPDATE agent_profiles SET work_mode='single_thread'").run();
 await single.run();expect(single.generate).not.toHaveBeenCalled();
 expect(await single.write('manual','Review')).toMatchObject({signature:'Review'});
});
it('discards an in-flight reply after a newer digest, including clearing the role', async()=>{
 const {run,generate,contact,read}=setup();
 const pending=Promise.withResolvers<{signature:string}>();
 generate.mockReturnValueOnce(pending.promise);
 const first=run();
 await run('b'.repeat(64));
 pending.resolve({signature:'旧的签名'});await first;
 expect(contact()?.signature).toBeUndefined();
 await run('b'.repeat(64));
 expect(contact()?.signature).toBe('帮你把想法变成计划');
 await run('');
 expect(contact()?.signature).toBeUndefined();
 expect((await read()).signature_status).toBe('empty');
 expect(generate).toHaveBeenCalledTimes(2);
});
it('backs off on unavailable engines, retains published text and accepts explicit retry',async()=>{
 const {run,generate,read,write}=setup();
 await run();
 generate.mockResolvedValueOnce({error:'unavailable'});
 const next='f'.repeat(64);
 await run(next);await run(next);
 expect(generate).toHaveBeenCalledTimes(2);
 expect(await read()).toMatchObject({signature_status:'failed',signature:'帮你把想法变成计划'});
 await write('auto','');await run(next);
 expect(generate).toHaveBeenCalledTimes(3);
});
it('refuses publication without explicit text, for PA, and for oversized input',async()=>{
 for (const [personal,description] of [[false,undefined],[true,'公开'],[false,'长'.repeat(81)],[false,'分\n行'],[false,'分\u2028行']] as const){
  const {app}=setup(personal);
  const response=await app.inject({method:'PATCH',url:'/im/v1/agents/a/config',payload:{
    display_name:'Agent',description,signature_mode:'manual',profile_version:1,
  }});
  expect(response.statusCode).toBe(422);
 }
});
it('does not interpret a client echoing a complete read as publication intent',async()=>{
 const {app,run,generate,read,contact}=setup();
 await run();
 const saved=await read();
 const res=await app.inject({method:'PATCH',url:'/im/v1/agents/a/config',payload:{
   ...saved,description:'private edit by an older client',
 }});
 expect(res.statusCode,res.body).toBe(200);
 await run();
 expect(generate).toHaveBeenCalledOnce();
 expect(contact()?.signature).toBe('帮你把想法变成计划');
});
it.each(['codex','claude','antigravity','acp:local'])('supports auto and manual signatures on %s',async runtime=>{
 const {db,run,generate,read,write}=setup();
 db.prepare('UPDATE agent_profiles SET main_runtime=?').run(runtime);
 expect(await read()).toMatchObject({signature_source:'auto'});
 await write('auto','');
 await run();
 expect(generate).toHaveBeenCalledOnce();
 for(const text of ['x'.repeat(80),'']){
   await write('manual',text);
   db.prepare("UPDATE agent_profiles SET main_runtime='dsh'").run();
   await run('b'.repeat(64));
   expect(await read()).toMatchObject({signature_source:'manual',signature:text});
   expect(generate).toHaveBeenCalledOnce();
   db.prepare('UPDATE agent_profiles SET main_runtime=?').run(runtime);
 }
});
it('drops a late result on a main engine switch and checks the replacement before publishing',async()=>{
 const {db,run,generate,contact}=setup();
 generate.mockImplementationOnce(async()=>{
   db.prepare("UPDATE agent_profiles SET main_runtime='codex',profile_version=2").run();
   return {signature:'outdated'};
 });
 await run();
 expect(contact()?.signature).toBeUndefined();
 generate.mockResolvedValueOnce({signature:'x'.repeat(31)});
 await run();
 expect(generate).toHaveBeenCalledTimes(2);
 expect(contact()?.signature).toBeUndefined();
 await run('b'.repeat(64));
 expect(contact()?.signature).toBe('帮你把想法变成计划');
});
it('never schedules automatic retries of an unsafe result for the same material',async()=>{
 const {run,db,generate,contact}=setup();
 generate.mockResolvedValueOnce({error:'unsafe'});
 await run();
 expect(db.prepare('SELECT retry_at FROM agent_signatures').get()).toMatchObject({retry_at:0});
 await run();expect(generate).toHaveBeenCalledOnce();
 expect(contact()?.signature).toBeUndefined();
 await run('c'.repeat(64));expect(generate).toHaveBeenCalledTimes(2);
});

it('publishes generated, cleared and manually edited signatures only to authorized readers', async()=>{
 const {ctx,db,run,write}=setup();
 const broadcast=vi.fn();
 ctx.gateway.broadcast=broadcast;
 ctx.gateway.browsers.add({userId:'u2'} as never);
 await run();
 expect(broadcast).toHaveBeenCalledWith(['u2'],expect.objectContaining({event_type:'contacts.changed',
   contact_delta:expect.objectContaining({upserts:[expect.objectContaining({signature:'帮你把想法变成计划'})]})}));
 broadcast.mockClear();
 await run('');
 expect(broadcast.mock.calls[0]![1].contact_delta.upserts[0]).not.toHaveProperty('signature');
 broadcast.mockClear();
 await write('manual','Published');
 expect(broadcast.mock.calls.some(([,event])=>event.contact_delta?.upserts[0]?.signature==='Published')).toBe(true);
 db.exec("UPDATE agent_profiles SET collaboration_scope='owner_only'");
 broadcast.mockClear();
 await write('auto','');
 await run();
 expect(JSON.stringify(broadcast.mock.calls)).not.toContain('帮你把想法变成计划');
});
