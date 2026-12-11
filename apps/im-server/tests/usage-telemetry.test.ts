import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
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
