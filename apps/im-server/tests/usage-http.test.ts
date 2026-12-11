import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createServer } from '../src/server.js';
import { randomUUID } from 'node:crypto';
const closers:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of closers.splice(0))await close();});
async function fixture(){const dir=mkdtempSync(join(tmpdir(),'usage-http-'));const app=await createServer({dbPath:join(dir,'im.sqlite'),publicUrl:'http://127.0.0.1:19400',usage:{receiverUrl:'https://stats.example.test/im/v1/usage/ingest',token:'test-write',acceptToken:'test-write',channel:'test'}});closers.push(async()=>{await app.close();await new Promise(r=>setTimeout(r,30));rmSync(dir,{recursive:true,force:true});});const pair=await app.im.identity.register('tester','test-password','Tester');app.im.identity.initializeCompany(pair.user.id);const headers={authorization:`Bearer ${pair.access_token}`};await expect.poll(()=>app.im.usage?.state(pair.user.owner_id).available).toBe(true);return {app,headers,owner:pair.user.owner_id};}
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
 const {app,headers}=await fixture();app.im.usage?.close();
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
 app.im.usageFacts!.snapshot('global',true);
 const start={root_agent_id:'global',session_id:'session',turn_id:'turn',seq:1,type:'turn_started',payload:{trigger:{kind:'cron'},model:'private-model'}};
 app.im.usageFacts!.work('node','journal',start);
 app.im.usageFacts!.work('node','journal',{...start,seq:2,type:'tool_end',payload:{tool_name:'read_file',arguments:{path:'/private/secret'},presentation:{summary:'private body'}}});
 app.im.usageFacts!.work('node','journal',{...start,seq:3,type:'turn_end',payload:{status:'interrupted',elapsed_ms:30}});
 expect(calls.some(c=>c[1]==='agents_created')).toBe(true);expect(calls.some(c=>c[1]==='files')).toBe(true);expect(calls.some(c=>c[1]==='runs_cancelled')).toBe(true);
 expect(JSON.stringify(calls)).not.toMatch(/Private name|private-model|private body|\/private\/secret/);
});
