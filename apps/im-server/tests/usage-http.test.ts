import {seedDatabaseFile} from './helpers/database-file.js';
import { DatabaseSync } from 'node:sqlite';
import { registerActiveUser } from './helpers/team-fixture.js';
import { createServer as createHttpServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createServer } from '../src/server.js';
import { randomUUID } from 'node:crypto';
const closers:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of closers.splice(0))await close();});
async function fixture(receiverUrl='https://stats.example.test/im/v1/usage/ingest', storage: 'disk' | 'memory' = 'disk'){
 const dir=mkdtempSync(join(tmpdir(),'usage-http-'));
 const app=await createServer({
  dbPath:seedDatabaseFile(join(dir,'im.sqlite')),publicUrl:'http://127.0.0.1:19400',
  // Queue and rate-limit tests retain real worker transactions without timing hundreds of NTFS journal flushes.
  usage:{receiverUrl,allowPrivateHttp:true,token:'test-write',acceptToken:'test-write',channel:'test',
   path:storage==='memory'?':memory:':undefined},
 });
 closers.push(async()=>{await app.close();rmSync(dir,{recursive:true,force:true});});
 const pair=await registerActiveUser(app.im.identity,'tester','test-password','Tester');
 const headers={authorization:`Bearer ${pair.access_token}`};
 await expect.poll(()=>app.im.usage?.state(pair.user.owner_id).available,{timeout:5000}).toBe(true);
 return {app,headers,owner:pair.user.owner_id,dir};
}
it('requires explicit consent and rejects statistics fields outside the fixed vocabulary',async()=>{
 const {app,headers}=await fixture();const state=await app.inject({url:'/im/v1/usage/consent',headers});expect(state.json().enabled).toBe(false);expect(state.headers['cache-control']).toBe('no-store');
 const enabled=await app.inject({url:'/im/v1/usage/consent',method:'PATCH',headers,payload:{enabled:true,receiver:state.json().receiver,policy_version:'1'}});expect(enabled.statusCode).toBe(200);expect(enabled.json().enabled).toBe(true);
 const unknown=await app.inject({url:'/im/v1/usage/activity',method:'POST',headers,payload:{kind:'active',client_id:randomUUID(),generation:enabled.json().generation,platform:'web',version:'test',prompt:'private'}});expect(unknown.statusCode).toBe(422);
 const disabled=await app.inject({url:'/im/v1/usage/consent',method:'PATCH',headers,payload:{enabled:false,receiver:state.json().receiver,policy_version:'1'}});expect(disabled.json().enabled).toBe(false);
});
it('ingest credentials cannot read business or administrator data and duplicate batches are idempotent',async()=>{
 const {app,headers}=await fixture();const write={authorization:'Bearer test-write'};
 const record={subject_id:randomUUID(),day:new Date().toISOString().slice(0,10),first_day:new Date().toISOString().slice(0,10),revision:1,channel:'test',version:'1',platform:'web',mode:'personal',devices:1,client_ids:[randomUUID()],metrics:{active_minutes:1,requests:2}};
 for(let i=0;i<2;i++){const res=await app.inject({url:'/im/v1/usage/ingest',method:'POST',headers:write,payload:{schema_version:1,records:[record]}});expect(res.statusCode,res.body).toBe(200);}
 const summary=await app.inject({url:'/im/v1/usage/summary',headers});expect(summary.statusCode,summary.body).toBe(200);expect(summary.json().metrics.requests).toBe(2);
 expect((await app.inject({url:'/im/v1/usage/summary',headers:write})).statusCode).toBe(401);
 expect((await app.inject({url:'/im/v1/conversations',headers:write})).statusCode).toBe(401);
});
it('a failed telemetry worker never stops health or normal application reads',async()=>{
 const {app,headers}=await fixture();await app.im.usage?.close();
 expect((await app.inject({url:'/health'})).statusCode).toBe(200);
 expect((await app.inject({url:'/im/v1/conversations',headers})).statusCode).toBe(200);
 expect((await app.inject({url:'/im/v1/usage/consent',headers})).json().enabled).toBe(false);
});
it('projects real profile and execution facts without private fields or global chat double counting',async()=>{
 const {app,headers,owner}=await fixture();const current=(await app.inject({url:'/im/v1/usage/consent',headers})).json();
 await app.inject({url:'/im/v1/usage/consent',method:'PATCH',headers,payload:{enabled:true,receiver:current.receiver,policy_version:'1'}});
 app.im.db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,display_name,work_mode,created_at,updated_at) VALUES('global',?,'Private name','global',datetime('now'),datetime('now'))").run(owner);
 app.im.db.prepare("INSERT INTO agent_work_sessions VALUES('session','global','node','global_main',NULL,?)").run(JSON.stringify({runtime:'dsh'}));
 const calls:any[]=[];const original=app.im.usage!.metric.bind(app.im.usage!);app.im.usage!.metric=((...args:any[])=>{calls.push(args);return (original as any)(...args);}) as any;
 app.im.db.prepare("UPDATE agent_profiles SET node_id='node' WHERE agent_id='global'").run();
 app.im.db.prepare("INSERT INTO node_installations VALUES('node',?,1,?,datetime('now'))").run(owner,JSON.stringify({kind:'managed',platform:'desktop-darwin-arm64',version:'v1.2.3'}));
 app.im.usageFacts!.snapshot('global',true);
 const start={root_agent_id:'global',session_id:'session',turn_id:'turn',seq:1,type:'turn_started',payload:{trigger:{kind:'cron'},model:'private-model'}};
 app.im.usageFacts!.work('node','journal',start);
 app.im.usageFacts!.work('node','journal',{...start,seq:2,type:'tool_end',payload:{tool_name:'read_file',arguments:{path:'/private/secret'},presentation:{summary:'private body'}}});
 app.im.usageFacts!.work('node','journal',{...start,seq:3,type:'turn_end',payload:{status:'interrupted',elapsed_ms:30}});
 expect(calls.some(c=>c[1]==='agents_created')).toBe(true);expect(calls.some(c=>c[1]==='files'&&c[4].platform==='macos'&&c[4].version==='1.2.3')).toBe(true);expect(calls.some(c=>c[1]==='runs_cancelled')).toBe(true);
 expect(JSON.stringify(calls)).not.toMatch(/Private name|private-model|private body|\/private\/secret/);
});
it('pauses immediately and reports unsaved withdrawal when the storage directory cannot create a journal',async()=>{
 const {app,headers,owner,dir}=await fixture();const c=app.im.usage!.state(owner);
 const patch=(enabled:boolean)=>app.inject({url:'/im/v1/usage/consent',method:'PATCH',headers,payload:{enabled,receiver:c.receiver,policy_version:'1'}});
 expect((await patch(true)).statusCode).toBe(200);
 // The successful PATCH queues two snapshot writes. Wait for their real journals to close first.
 await expect.poll(()=> (app.im.usage as any).outstanding,{timeout:5000}).toBe(0);
 expect(app.im.usage!.state(owner)).toMatchObject({available:true,enabled:true});
 // Block SQLite's DELETE journal itself, including on systems that ignore POSIX write bits.
 const journal=join(dir,'im.sqlite.usage.sqlite-journal');
 mkdirSync(journal);
 try {
  const failed=await patch(false);expect(failed.statusCode).toBe(503);
  const state=(await app.inject({url:'/im/v1/usage/consent',headers})).json();expect(state.enabled).toBe(false);expect(state.suspended).toBe(true);
  expect((await app.inject({url:'/im/v1/conversations',headers})).statusCode).toBe(200);
 }finally{rmSync(journal,{recursive:true});}
 const saved=await patch(false);expect(saved.statusCode).toBe(200);expect(saved.json().suspended).toBe(false);expect(saved.json().enabled).toBe(false);
});

it('withdrawal bypasses a saturated statistics queue and blocks the actual worker sender',async()=>{
 let received=0;const sink=createHttpServer((_req,res)=>{received++;res.writeHead(200,{'content-type':'application/json'});res.end('{"status":"ok"}');});
 await new Promise<void>(resolve=>sink.listen(0,'127.0.0.1',resolve));closers.push(()=>new Promise<void>(resolve=>sink.close(()=>resolve())));
 const address=sink.address() as {port:number};const {app,owner}=await fixture(`http://127.0.0.1:${address.port}/im/v1/usage/ingest`,'memory');
 await app.im.usage!.consent(owner,true);
 for(let i=0;i<300;i++)app.im.usage!.metric(owner,'requests',1,`request-${i}`);
 expect((app.im.usage as any).outstanding).toBe(256);
 await expect(app.im.usage!.consent(owner,false)).rejects.toThrow('usage_unavailable');
 expect(app.im.usage!.state(owner)).toMatchObject({enabled:false,suspended:true});
 await expect.poll(()=> (app.im.usage as any).outstanding).toBe(0);
 await (app.im.usage as any).request('flush',[]);
 expect(received).toBe(0);expect(app.im.usage!.state(owner).enabled).toBe(false);
 // A dead sender must not pass the zero-delivery assertion.
 await app.im.usage!.consent(owner,false);
 await app.im.usage!.consent(owner,true);
 app.im.usage!.metric(owner,'requests',1,'after-renewal');
 await (app.im.usage as any).request('flush',[]);
 expect(received).toBe(1);
});
it('attributes success to the consenting initiator even when the Agent owner opts out, without crossing consent generations',async()=>{
 const {app,owner}=await fixture();await app.im.usage!.consent(owner,true);
 const other=await registerActiveUser(app.im.identity,'other_owner','test-password','Other');
 app.im.db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,display_name,work_mode,created_at,updated_at) VALUES('other-agent',?,'Other','global',datetime('now'),datetime('now'))").run(other.user.owner_id);
 app.im.db.prepare("INSERT INTO agent_work_sessions VALUES('other-session','other-agent','node','global_main',NULL,'{}')").run();
 app.im.db.prepare("INSERT INTO conversations(id,title,type,created_at) VALUES('test-chat','Test','direct',datetime('now'))").run();
 app.im.db.prepare("INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,delivery_status,created_at) VALUES('source','test-chat',?,'user','private','completed',?)").run(owner,new Date().toISOString());
 const calls:any[]=[];const original=app.im.usage!.metric.bind(app.im.usage!);app.im.usage!.metric=((...args:any[])=>{calls.push(args);return (original as any)(...args);}) as any;
 const start={root_agent_id:'other-agent',session_id:'other-session',turn_id:'t1',seq:1,type:'turn_started',payload:{trigger:{kind:'human',source:{messageId:'source'}}}};
 app.im.usageFacts!.work('node','j',start);app.im.usageFacts!.work('node','j',{...start,seq:2,type:'turn_end',payload:{status:'completed'}});
 expect(calls.some(c=>c[0]===owner&&c[1]==='first_success')).toBe(true);calls.length=0;
 app.im.usageFacts!.work('node','j',{...start,turn_id:'t2',seq:3});
 await app.im.usage!.consent(owner,false);await app.im.usage!.consent(owner,true);
 app.im.usageFacts!.work('node','j',{...start,turn_id:'t2',seq:4,type:'turn_end',payload:{status:'completed'}});
 expect(calls.some(c=>c[1]==='first_success')).toBe(false);
 calls.length=0;app.im.db.prepare("UPDATE messages SET created_at=? WHERE id='source'").run(new Date(Date.now()-10000).toISOString());
 app.im.usageFacts!.work('node','j',{...start,turn_id:'t3',seq:5});app.im.usageFacts!.work('node','j',{...start,turn_id:'t3',seq:6,type:'turn_end',payload:{status:'completed'}});
 expect(calls.some(c=>c[1]==='first_success')).toBe(false);
});
it('does not count reasoning as public response or tool and worker completion from a revoked generation',async()=>{
 const {app,owner}=await fixture();await app.im.usage!.consent(owner,true);
 app.im.db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,display_name,work_mode,created_at,updated_at) VALUES('g',?,'Agent','global',datetime('now'),datetime('now'))").run(owner);
 app.im.db.prepare("INSERT INTO agent_work_sessions VALUES('s','g','n','global_main',NULL,'{}'),('w','g','n','worker','s','{}')").run();
 const calls:any[]=[];const original=app.im.usage!.metric.bind(app.im.usage!);app.im.usage!.metric=((...args:any[])=>{calls.push(args);return (original as any)(...args);}) as any;
 const event={root_agent_id:'g',session_id:'s',turn_id:'t',seq:1,type:'turn_started',payload:{}};
 app.im.usageFacts!.work('n','j',{...event,turn_id:'old',observed_at:new Date(Date.now()-60_000).toISOString()});
 expect(calls).toEqual([]);
 app.im.usageFacts!.work('n','j',event);calls.length=0;
 const query=vi.spyOn(app.im.db,'prepare');
 try {
  for(const type of ['text_delta','tool_end','model_selected']){
   app.im.usageFacts!.work('n','j',{...event,type});
  }
  expect(query).not.toHaveBeenCalled();
  expect(calls.map(call=>call[1])).toEqual(['other','custom']);
 } finally {query.mockRestore();calls.length=0;}
 app.im.usageFacts!.work('n','j',{...event,seq:2,type:'message',payload:{role:'assistant',text:'',reasoning_content:'private'}});
 expect(calls.some(c=>c[1]==='first_response_samples')).toBe(false);
 app.im.usageFacts!.work('n','j',{...event,session_id:'w',seq:3,type:'worker_state',payload:{status:'starting'}});
 await app.im.usage!.consent(owner,false);await app.im.usage!.consent(owner,true);calls.length=0;
 app.im.usageFacts!.work('n','j',{...event,seq:4,type:'tool_end',payload:{tool_name:'read_file'}});
 app.im.usageFacts!.work('n','j',{...event,session_id:'w',seq:5,type:'worker_state',payload:{status:'completed'}});
 expect(calls.some(c=>['files','worker_runs'].includes(c[1]))).toBe(false);
});

it('allows a team owner to view aggregates while an invited member controls only their own preference', async () => {
 const {app,headers,owner}=await fixture();
 const member=await registerActiveUser(app.im.identity,'invitee','test-password','Invitee');
 const memberHeaders={authorization:'Bearer '+member.access_token};
 const summary='/im/v1/usage/summary';
 expect((await app.inject({url:summary,headers})).statusCode).toBe(200);
 expect((await app.inject({url:summary,headers:memberHeaders})).statusCode).toBe(403);
 const url='/im/v1/usage/consent';
 const preference=(await app.inject({url,headers:memberHeaders})).json();
 expect(preference.enabled).toBe(false);
 expect((await app.inject({url,method:'PATCH',headers:memberHeaders,payload:{enabled:true,receiver:preference.receiver,policy_version:'1'}})).json().enabled).toBe(true);
 expect(app.im.usage!.state(owner).enabled).toBe(false);
});

it('separates failed, cancelled and completed Work terminal variants',async()=>{
 const {app,owner}=await fixture();await app.im.usage!.consent(owner,true);
 app.im.db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,display_name,work_mode,created_at,updated_at) VALUES('g',?,'G','global',datetime('now'),datetime('now'))").run(owner);
 const outcomes:string[]=[];
 app.im.usage!.metric=(_,metric)=>{if(metric.startsWith('runs_')&&metric!=='runs_started')outcomes.push(metric);};
 for(const [i,[type,payload]] of [['turn_end',{completed:false,error:'failed'}],['run_failed',{}],['run_cancelled',{}],['run_completed',{}],['turn_end',{stop_reason:'interrupted'}]].entries()){
  const event={root_agent_id:'g',session_id:'s',turn_id:String(i),seq:i*2,type:'turn_started',payload:{}};
  app.im.usageFacts!.work('n','j',event);
  app.im.usageFacts!.work('n','j',{...event,seq:event.seq+1,type,payload});
 }
 expect(outcomes).toEqual(['runs_failed','runs_failed','runs_cancelled','runs_completed','runs_cancelled']);
});

it('flushes a team together and drops a suspended member before the next send',async()=>{
 const batches:string[][]=[];
 const sink=createHttpServer(async(req,res)=>{let body='';for await(const part of req)body+=part;
  batches.push(JSON.parse(body).records.map((r:any)=>r.subject_id));res.end('{}');});
 await new Promise<void>(resolve=>sink.listen(0,'127.0.0.1',resolve));
 closers.push(()=>new Promise<void>(resolve=>sink.close(()=>resolve())));
 const {app,headers,owner}=await fixture('http://127.0.0.1:'+(sink.address() as {port:number}).port+'/im/v1/usage/ingest');
 const u=app.im.usage!;
 const member=await registerActiveUser(app.im.identity,'member','test-password','Member');
 const removed=await registerActiveUser(app.im.identity,'removed','test-password','Removed');
 const ids=await Promise.all([owner,member.user.owner_id,removed.user.owner_id].map(async o=>(await u.consent(o,true)).generation));
 const res=await app.inject({method:'POST',url:'/im/v1/company/members/'+removed.user.id+'/suspend',headers,payload:{}});
 expect(res.statusCode).toBe(200);
 await (u as any).request('flush',[]);
 expect(u.state(removed.user.owner_id).enabled).toBe(false);
 expect(batches).toHaveLength(1);
 expect(batches[0].sort()).toEqual(ids.slice(0,2).sort());
});

it('does not create a consent record when the team suspends a nonparticipant',async()=>{
 const {app,headers,dir}=await fixture();
 const member=await registerActiveUser(app.im.identity,'no_stats','test-password','Member');
 const res=await app.inject({method:'POST',url:'/im/v1/company/members/'+member.user.id+'/suspend',headers,payload:{}});
 expect(res.statusCode).toBe(200);
 await app.im.usage!.summary(30,{});
 const db=new DatabaseSync(join(dir,'im.sqlite.usage.sqlite'),{readOnly:true});
 try {
  expect(db.prepare('SELECT 1 FROM consent WHERE owner=?').get(member.user.owner_id)).toBeUndefined();
 }finally{db.close();}
});

it('keeps installation counters separate, rejects identifiers and merges late retries by UTC day',async()=>{
 const {app,headers}=await fixture();
 const row={kind:'installation',id:randomUUID(),day:new Date().toISOString().slice(0,10),revision:2,channel:'preview',version:'1',platform:'macos',current:2,cumulative:3,active_7d:2,uses_local:true,switches:2,active_minutes:5,feedback_helpful:0,feedback_problem:0,assistant_ready:1,model_ready:1};
 const send=(records:unknown[])=>app.inject({url:'/im/v1/usage/ingest',method:'POST',headers:{authorization:'Bearer test-write'},payload:{schema_version:2,records}});
 expect((await send([{...row,address:'https://private.test'}])).statusCode).toBe(422);
 expect((await send([row,row,{...row,revision:1,current:9},{...row,current:1,day:new Date(Date.now()-86400000).toISOString().slice(0,10)}])).statusCode).toBe(200);
 const legacy=(await app.inject({url:'/im/v1/usage/summary',headers})).json();
 expect(legacy).not.toHaveProperty('installations');
 expect(legacy).not.toHaveProperty('teams');
 const result=(await app.inject({url:'/im/v1/usage/summary',headers:{...headers,accept:'application/json; usage=2'}})).json();
 expect(result.subjects).toBe(0);
 expect(result.installations).toEqual([expect.objectContaining({current:2,cumulative:3,active_minutes:10,switches:4})]);
 expect(JSON.stringify(result)).not.toContain(row.id);
});

it('saves owner consent and anonymous team totals together without enrolling members',async()=>{
 const batches:any[]=[];
 const sink=createHttpServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;
  batches.push(JSON.parse(body));res.end('{}');});
 await new Promise<void>(resolve=>sink.listen(0,'127.0.0.1',resolve));
 closers.push(()=>new Promise<void>(resolve=>sink.close(()=>resolve())));
 const receiver='http://127.0.0.1:'+(sink.address() as {port:number}).port+'/im/v1/usage/ingest';
 const {app,headers,owner}=await fixture(receiver);
 const patch=(enabled:boolean,auth=headers)=>app.inject({url:'/im/v1/usage/consent',method:'PATCH',headers:{...auth,accept:'application/json; usage=2'},payload:{enabled,receiver,policy_version:'1'}});
 const url='/im/v1/usage/consent';
 expect((await app.inject({url,headers})).json()).not.toHaveProperty('team_enabled');
 expect((await app.inject({url,headers:{...headers,accept:'application/json; usage=2'}})).json().team_enabled).toBe(false);
 await app.im.usage!.consent(owner,true);
 const previous=await app.inject({url,headers:{...headers,accept:'application/json; usage=2'}});
 expect(previous.json()).toMatchObject({enabled:true,team_enabled:false});
 expect(batches).toEqual([]);
 expect((await app.inject({url,method:'PATCH',headers,payload:{scope:'team',enabled:true,receiver,policy_version:'1'}})).statusCode).toBe(422);
 const response=await patch(true);
 expect(response.statusCode,response.body).toBe(200);
 expect(response.json()).toMatchObject({enabled:true,team_enabled:true});
 await expect.poll(()=>batches.length).toBe(1);
 expect(batches[0].records[0]).toMatchObject({kind:'team',initial:1,members:1,dau:0,wau:0});
 const member=await registerActiveUser(app.im.identity,'newcomer','test-password','Sensitive');
 expect(app.im.usage!.state(member.user.owner_id).generation).toBe('');
 expect((await patch(false,{authorization:'Bearer '+member.access_token})).json()).not.toHaveProperty('team_enabled');
 expect((await app.inject({url,headers:{...headers,accept:'application/json; usage=2'}})).json().team_enabled).toBe(true);
 const u=app.im.usage!;
 const grant=await u.consent(owner,true);
 u.activity(owner,{kind:'active',generation:grant.generation,client_id:randomUUID(),platform:'web',version:'test'},'team');
 await patch(true);
 await expect.poll(()=>batches.length).toBe(2);
 const second=batches[1].records[0];
 expect(second).toMatchObject({members:2,invites:1,invite_joins:1,new_members:1,dau:1,wau:1,peak:2,initial:1});
 expect(JSON.stringify(second)).not.toContain(owner);
 expect(JSON.stringify(second)).not.toContain(member.user.owner_id);
 for(const payload of batches)expect((await app.inject({url:'/im/v1/usage/ingest',method:'POST',headers:{authorization:'Bearer test-write'},payload})).statusCode).toBe(200);
 const summary=(await app.inject({url:'/im/v1/usage/summary?platform=windows',headers:{...headers,accept:'application/json; usage=2'}})).json();
 expect(summary.teams).toEqual([expect.objectContaining({members:2,peak:2,initial:1})]);
 expect((await patch(false)).json()).toMatchObject({enabled:false,team_enabled:false});
});

it('freezes desktop grants across solo restarts until the host confirms and preserves independent account consent',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'usage-solo-'));
 const dbPath=join(dir,'solo.sqlite'),secret='aa'.repeat(32);
 const sent:string[]=[];
 const sink=createHttpServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;
  sent.push(...JSON.parse(body).records.map((r:any)=>r.subject_id));res.end('{}');});
 await new Promise<void>(resolve=>sink.listen(0,'127.0.0.1',resolve));
 const receiverUrl='http://127.0.0.1:'+(sink.address() as {port:number}).port+'/im/v1/usage/ingest';
 const start=()=>createServer({dbPath,soloMode:true,soloBootstrapSecret:secret,publicUrl:'http://127.0.0.1:19400',usage:{receiverUrl,allowPrivateHttp:true,token:'test-write'}});
 let app=await start();
 closers.push(async()=>{await app.close();await new Promise<void>(resolve=>sink.close(()=>resolve()));rmSync(dir,{recursive:true,force:true});});
 const bootstrap=await app.inject({method:'POST',url:'/im/v1/auth/solo-bootstrap',headers:{'x-crewden-solo-bootstrap':secret},payload:{}});
 const owner=bootstrap.json().user.owner_id;
 const id=randomUUID();
 let u=app.im.usage!;
 await u.setDesktop(id);
 const first=u.factState(owner);
 expect(first.enabled).toBe(true);
 expect(u.state(owner).enabled).toBe(false);
 expect(u.factState('nonowner').enabled).toBe(false);
 u.metric(owner,'agents_created');
 await (u as any).request('state',[owner]);
 await app.close();
 app=await start();u=app.im.usage!;
 await (u as any).request('flush',[]);
 expect(sent).toEqual([]);
 await u.setDesktop(id);
 expect(u.factState(owner).generation).toBe(first.generation);
 await u.setDesktop();
 expect(u.factState(owner).enabled).toBe(false);
 await (u as any).request('flush',[]);
 expect(sent).toEqual([]);
 await u.setDesktop(randomUUID());
 expect(u.factState(owner).generation).not.toBe(first.generation);
 const account=await u.consent(owner,true);
 expect(u.factState(owner).generation).toBe(account.generation);
 await u.setDesktop();
 expect(u.state(owner).enabled).toBe(true);
 await (u as any).request('flush',[]);
 expect(sent).toEqual([account.generation]);
});

it('delivers independent account rows even when an older receiver rejects local agent fields',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'usage-legacy-'));
 const accepted:string[]=[],rejected:string[]=[];
 const sink=createHttpServer(async(req,res)=>{
  let body='';for await(const part of req)body+=part;
  const rows=JSON.parse(body).records;
  const legacy=rows.every((r:any)=>!r.source);
  (legacy?accepted:rejected).push(...rows.map((r:any)=>r.subject_id));
  res.writeHead(legacy?200:422);res.end('{}');
 });
 await new Promise<void>(resolve=>sink.listen(0,'127.0.0.1',resolve));
 const {Usage}=await import('../src/usage.js');
 const u=new Usage({mode:'personal',receiverUrl:'http://127.0.0.1:'+(sink.address() as {port:number}).port+'/im/v1/usage/ingest',allowPrivateHttp:true,token:'test-write'},join(dir,'usage.sqlite'),()=>true,()=>'owner');
 try{
  await expect.poll(()=>u.state('owner').available,{timeout:5000}).toBe(true);
  await u.setDesktop(randomUUID());
  const desktop=u.factState('owner');
  u.metric('owner','agents_created');
  const account=await u.consent('owner',true);
  await (u as any).request('flush',[]);
  expect(accepted).toEqual([account.generation]);
  expect(rejected).toEqual([desktop.generation]);
 }finally{
  await u.close();await new Promise<void>(resolve=>sink.close(()=>resolve()));rmSync(dir,{recursive:true,force:true});
 }
});

it('separates trusted Tunnel visitors but keeps one quota for an untrusted peer',async()=>{
 const {app}=await fixture(undefined,'memory');
 const previous=process.env.IM_TRUSTED_PROXY;
 process.env.IM_TRUSTED_PROXY='127.0.0.1';
 const day=new Date().toISOString().slice(0,10);
 async function send(peer:string,visitor:string,token='test-write'){
  const record={subject_id:randomUUID(),day,first_day:day,revision:1,channel:'test',version:'1',
   platform:'web',mode:'team',devices:1,client_ids:[randomUUID()],metrics:{active_minutes:1}};
  const res=await app.inject({url:'/im/v1/usage/ingest',method:'POST',remoteAddress:peer,
   headers:{authorization:'Bearer '+token,'cf-connecting-ip':visitor,'x-forwarded-for':'198.51.100.42'},
   payload:{schema_version:1,records:[record]}});
  return res.statusCode;
 }
 try {
  expect(await send('127.0.0.1','192.0.2.1','wrong')).toBe(403);
  for(let i=1;i<=61;i++){
   expect(await send('127.0.0.1','192.0.2.'+i)).toBe(200);
   expect(await send('10.0.0.1','192.0.2.'+i)).toBe(i<=60?200:429);
   expect(await send('127.0.0.1','bad,'+i)).toBe(i<=60?200:429);
  }
  for(let i=1;i<=60;i++)expect(await send('127.0.0.1','192.0.2.1')).toBe(i<60?200:429);
 }finally{
  if(previous===undefined)delete process.env.IM_TRUSTED_PROXY;
  else process.env.IM_TRUSTED_PROXY=previous;
 }
});

it('does not offer account reporting without a write token, even on a receiver',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'usage-disabled-'));
 const app=await createServer({dbPath:join(dir,'im.sqlite'),publicUrl:'http://127.0.0.1:19400',usage:{
  receiverUrl:'https://example.test/im/v1/usage/ingest',acceptToken:'write-only'}});
 closers.push(async()=>{await app.close();rmSync(dir,{recursive:true,force:true});});
 const usage=app.im.usage!;
 await usage.summary(30,{});
 expect(usage.state('owner')).toMatchObject({receiver:'',available:false});
 await expect(usage.consent('owner',true)).rejects.toThrow();
});

it('rolls back owner consent if storing team consent fails and pauses both before retrying withdrawal',async()=>{
 const {app,headers,owner,dir}=await fixture();
 const url='/im/v1/usage/consent';
 const auth={...headers,accept:'application/json; usage=2'};
 const receiver=app.im.usage!.receiver;
 const patch=(enabled:boolean)=>app.inject({url,method:'PATCH',headers:auth,payload:{enabled,receiver,policy_version:'1'}});
 const db=new DatabaseSync(join(dir,'im.sqlite.usage.sqlite'));
 try{
  db.exec("CREATE TRIGGER fail_team BEFORE INSERT ON team_grant BEGIN SELECT RAISE(ABORT,'full'); END");
  expect((await patch(true)).statusCode).toBe(503);
  expect(app.im.usage!.state(owner).enabled).toBe(false);
  expect(db.prepare('SELECT * FROM outgoing').all()).toHaveLength(0);
  expect(db.prepare('SELECT * FROM consent').all()).toHaveLength(0);
  db.exec('DROP TRIGGER fail_team');
  expect((await patch(true)).json()).toMatchObject({enabled:true,team_enabled:true});
  db.exec("CREATE TRIGGER fail_off BEFORE DELETE ON team_grant BEGIN SELECT RAISE(ABORT,'full'); END");
  expect((await patch(false)).statusCode).toBe(503);
  expect((await app.inject({url,headers:auth})).json()).toMatchObject({enabled:false,suspended:true,team_enabled:false,team_suspended:true});
  expect((await app.inject({url:'/im/v1/conversations',headers})).statusCode).toBe(200);
  db.exec('DROP TRIGGER fail_off');
  expect((await patch(false)).json()).toMatchObject({enabled:false,suspended:false,team_enabled:false,team_suspended:false});
  for(const table of ['team_grant','team_activity','outgoing'])expect(db.prepare('SELECT * FROM '+table).all()).toHaveLength(0);
 }finally{db.close();}
});

it('freezes installation-linked owner grants until the same desktop resumes and clears them on offline withdrawal',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'usage-linked-'));
 const dbPath=join(dir,'solo.sqlite'),secret='be'.repeat(32),receiver='http://127.0.0.1:1/im/v1/usage/ingest';
 const start=()=>createServer({dbPath,soloMode:true,soloBootstrapSecret:secret,publicUrl:'http://127.0.0.1:19400',
  usage:{receiverUrl:receiver,allowPrivateHttp:true,token:'test-write'}});
 let app=await start();
 closers.push(async()=>{await app.close();rmSync(dir,{recursive:true,force:true});});
 const pair=(await app.inject({method:'POST',url:'/im/v1/auth/solo-bootstrap',headers:{'x-crewden-solo-bootstrap':secret},payload:{}})).json();
 const owner=pair.user.owner_id,id=randomUUID();
 const headers={authorization:'Bearer '+pair.access_token,accept:'application/json; usage=2','x-crewden-usage-installation':'1'};
 const url='/im/v1/usage/consent';
 const grant=()=>app.inject({method:'PATCH',url,headers,payload:{enabled:true,receiver,policy_version:'1'}});
 await app.im.usage!.setDesktop(id);
 expect((await grant()).json()).toMatchObject({enabled:true,team_enabled:true});
 await app.close();app=await start();
 await app.im.usage!.summary(30,{});
 expect(app.im.usage!.state(owner).enabled).toBe(false);
 await app.im.usage!.setDesktop(id);
 expect(app.im.usage!.state(owner).enabled).toBe(true);
 await app.close();app=await start();
 await app.im.usage!.setDesktop();
 expect(app.im.usage!.state(owner).enabled).toBe(false);
 const db=new DatabaseSync(dbPath+'.usage.sqlite',{readOnly:true});
 try{
  for(const table of ['team_grant','outgoing'])expect(db.prepare('SELECT * FROM '+table).all()).toHaveLength(0);
 }finally{db.close();}
 await app.im.usage!.setDesktop(randomUUID());
 expect((await grant()).json()).toMatchObject({enabled:true,team_enabled:true});
 await app.im.usage!.setDesktop();
 expect(app.im.usage!.state(owner).enabled).toBe(false);
});

it('rejects an enabled draft for a different receiver without recording a grant',async()=>{
 const {app,headers,owner}=await fixture();
 const res=await app.inject({method:'PATCH',url:'/im/v1/usage/consent',headers,
  payload:{enabled:true,receiver:'https://other.example.test/im/v1/usage/ingest',policy_version:'1'}});
 expect(res.statusCode).toBe(409);
 expect(await app.im.usage!.preference(owner,true)).toMatchObject({enabled:false,team_enabled:false,generation:'',summary_available:true});
});

it('reports summary_available only under usage=2 for owners, admins and ingest-only servers, and hides it when acceptToken is absent',async()=>{
 const extHeaders=(token:string)=>({authorization:'Bearer '+token,accept:'application/json; usage=2'});
 const dir1=mkdtempSync(join(tmpdir(),'usage-ingest-only-'));
 const ingestOnly=await createServer({dbPath:join(dir1,'im.sqlite'),publicUrl:'http://127.0.0.1:19401',usage:{acceptToken:'central-accept-secret'}});
 closers.push(async()=>{await ingestOnly.close();rmSync(dir1,{recursive:true,force:true});});
 const owner1=await registerActiveUser(ingestOnly.im.identity,'central_owner','test-password','Central Owner');
 const admin1=await registerActiveUser(ingestOnly.im.identity,'central_admin','test-password','Central Admin');
 ingestOnly.im.db.prepare(`UPDATE users SET is_company_admin=1 WHERE id=?`).run(admin1.user.id);
 // Legacy request omits summary_available
 expect((await ingestOnly.inject({url:'/im/v1/usage/consent',headers:{authorization:'Bearer '+owner1.access_token}})).json()).not.toHaveProperty('summary_available');
 // Ingest-only server (no outgoing receiverUrl) still reports summary_available=true for owner & non-owner admin
 expect((await ingestOnly.inject({url:'/im/v1/usage/consent',headers:extHeaders(owner1.access_token)})).json()).toMatchObject({available:false,summary_available:true});
 expect((await ingestOnly.inject({url:'/im/v1/usage/consent',headers:extHeaders(admin1.access_token)})).json()).toMatchObject({available:false,summary_available:true});
 expect((await ingestOnly.inject({url:'/im/v1/usage/consent',method:'PATCH',headers:extHeaders(admin1.access_token),payload:{enabled:false,receiver:'',policy_version:'1'}})).json()).toMatchObject({summary_available:true});

 // Self-hosted server without acceptToken reports summary_available=false
 const dir2=mkdtempSync(join(tmpdir(),'usage-no-accept-'));
 const selfHosted=await createServer({dbPath:join(dir2,'im.sqlite'),publicUrl:'http://127.0.0.1:19402',usage:{}});
 closers.push(async()=>{await selfHosted.close();rmSync(dir2,{recursive:true,force:true});});
 const owner2=await registerActiveUser(selfHosted.im.identity,'self_owner','test-password','Self Owner');
 expect((await selfHosted.inject({url:'/im/v1/usage/consent',headers:extHeaders(owner2.access_token)})).json()).toMatchObject({summary_available:false});
});
