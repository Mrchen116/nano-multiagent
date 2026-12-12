import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { usageSummary } from '@nano/product-contracts/im-usage-http';
import { randomUUID } from 'node:crypto';
import { UsageStore } from '../src/usage-store.js';

const dirs:string[]=[];
function store(){const dir=mkdtempSync(join(tmpdir(),'crewden-usage-'));dirs.push(dir);return new UsageStore(join(dir,'usage.sqlite'), 'https://stats.example.test/im/v1/usage/ingest','official');}
afterEach(()=>{for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
it('collects nothing before consent, deduplicates, and discards pending data on withdrawal',()=>{
 const s=store();try {
 s.metric('u','requests',1,'request-a');expect(s.pending()).toEqual([]);
 const consent=s.consent('u',true);expect(consent.enabled).toBe(true);
 s.metric('u','requests',1,'request-a');s.metric('u','requests',1,'request-a');
 expect(s.pending()[0].metrics.requests).toBe(1);
 s.consent('u',false);expect(s.pending()).toEqual([]);
 s.metric('u','requests',1,'request-b');expect(s.pending()).toEqual([]);
 }finally{s.close();}
});
it('uses snapshot revisions so delivery retries never double count and immature retention is excluded',()=>{
 const s=store();try {
 s.consent('u',true);s.metric('u','active_minutes',1,'minute-a');const rows=s.pending();
 s.ingest(rows);s.ingest(rows);const summary=s.summary(30,{});
 expect(summary.subjects).toBe(1);expect(summary.metrics.active_minutes).toBe(1);
 expect(summary.retention).toEqual([{day:1,eligible:0,retained:0},{day:7,eligible:0,retained:0}]);
 }finally{s.close();}
});
it('cannot restore consent for a changed receiver and refuses unknown payload fields',()=>{
 const s=store();try {s.consent('u',true);const rows=s.pending();
 expect(()=>s.ingest([{...rows[0],prompt:'private'}] as any)).toThrow();
 const path=s.path;s.close();const changed=new UsageStore(path,'https://other.example.test/im/v1/usage/ingest','official');
 try{expect(changed.state('u').enabled).toBe(false);expect(changed.pending()).toEqual([]);}finally{changed.close();}
 }finally{s.close();}
});

it('persists only a successful consent and keeps data out after reopening a withdrawn store',()=>{
 const s=store();const path=s.path;s.consent('u',true);s.consent('u',false);s.close();
 const again=new UsageStore(path,'https://stats.example.test/im/v1/usage/ingest','official');try{expect(again.state('u').enabled).toBe(false);expect(again.pending()).toEqual([]);}finally{again.close();}
});
it('deduplicates multiple devices active in the same minute and retains their random installation IDs',()=>{
 const s=store();try{const c=s.consent('u',true);const input={kind:'active' as const,generation:c.generation,platform:'web' as const,version:'1.0.0'};
 s.activity('u',{...input,client_id:'1c1e1bd0-e42d-43e5-b745-8c415b5a8ab8'},'personal');
 s.activity('u',{...input,client_id:'2c1e1bd0-e42d-43e5-b745-8c415b5a8ab8'},'personal');
 s.ingest(s.pending());const summary=s.summary(30,{});expect(summary.metrics.active_minutes).toBe(1);expect(summary.devices).toBe(2);expect(summary.multi_device_subjects).toBe(1);
 }finally{s.close();}
});

it('keeps both platform slices active while deduplicating total time and permits large aggregate durations',()=>{
 const s=store();try{const c=s.consent('u',true);
 for(const platform of ['macos','ios'] as const)s.activity('u',{kind:'active',generation:c.generation,platform,version:'1.0.0',client_id:randomUUID()},'personal');
 s.ingest(s.pending());expect(s.summary(30,{}).metrics.active_minutes).toBe(1);
 for(const platform of ['macos','ios']){const row=s.summary(30,{platform});expect(row.active_subjects).toBe(1);expect(row.metrics.active_minutes).toBe(1);}
 const source=s.pending()[0];for(let i=0;i<25;i++)s.ingest([{...source,subject_id:randomUUID(),metrics:{duration_ms:42_000_000,duration_samples:1}}]);
 expect(s.summary(30,{}).metrics.duration_ms).toBe(1_050_000_000);expect(usageSummary.safeParse(s.summary(30,{})).success).toBe(true);
 }finally{s.close();}
});
it('does not let a continuously active subject starve an unsent peer',()=>{
 const s=store();try{s.consent('a',true);s.consent('b',true);const first=s.pending()[0].subject_id;
 const batch=s.pending().filter(r=>r.subject_id===first);s.sent(batch);s.metric('a','requests',1,'new-a');
 expect(s.pending()[0].subject_id).not.toBe(first);
 }finally{s.close();}
});
it('does not count an old consent as a new opt-in inside the selected period',()=>{
 const s=store();try{s.consent('u',true);const row=s.pending()[0];const old=new Date(Date.now()-45*86400000).toISOString().slice(0,10);
 s.ingest([{...row,first_day:old,metrics:{active_minutes:1},active_buckets:[1]}]);expect(s.summary(30,{}).metrics.consent_started).toBe(0);
 }finally{s.close();}
});

it('attributes only foreground activity to team modes, without doubling time across a transition',()=>{
 const s=store();try{
  const c=s.consent('u',true);
  const input={kind:'active' as const,generation:c.generation,platform:'web' as const,version:'1.0.0',client_id:randomUUID()};
  s.activity('u',input,'team');s.ingest(s.pending());
  expect(s.summary(30,{}).modes).toEqual({personal:0,team:1});
  s.activity('u',input,'personal');s.ingest(s.pending());
  const summary=s.summary(30,{});
  expect(summary.modes).toEqual({personal:1,team:1});
  expect(summary.metrics.active_minutes).toBe(1);
 }finally{s.close();}
});

it('keeps local execution totals out of account adoption and retention',()=>{
 const s=store();
 try{
  const owner='desktop:'+randomUUID();
  s.consent(owner,true);
  s.metric(owner,'runs_completed');
  s.metric(owner,'request_started');
  s.metric(owner,'agents_current',2,undefined,{},Date.now(),true);
  const first_day=new Date(Date.now()-9*86400000).toISOString().slice(0,10);
  s.ingest(s.pending().map(r=>({...r,first_day})));
  const extended=s.summary(30,{});
  expect(extended).toMatchObject({subjects:0,devices:0,daily:[],metrics:{runs_completed:1,agents_current:2,consent_started:0}});
  expect(extended.metrics.request_started).toBeUndefined();
  expect(extended.retention.map(row=>row.eligible)).toEqual([0,0]);
  expect(s.summary(30,{},false).metrics.runs_completed).toBeUndefined();
 }finally{s.close();}
});
