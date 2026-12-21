import { ingestSnapshots, summarizeSnapshots } from './usage-snapshots.js';
import type { UsageSnapshot } from '@nano/product-contracts/im-usage-http';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { usageDaily, usagePolicyVersion, type UsageDaily, type UsageConsent, type UsageMetric, type UsageSummary, type UsageActivity } from '@nano/product-contracts/im-usage-http';

type Consent = {owner:string;receiver:string;subject:string;since:string;enabled:number};
type Meta = {platform?:UsageDaily['platform'];version?:string;mode?:UsageDaily['mode']};
const DAY=86_400_000;
const date=(at=Date.now())=>new Date(at).toISOString().slice(0,10);
/** Store only explicitly consented, fixed-field statistics in the telemetry worker's own database. */
export class UsageStore {
 readonly db:DatabaseSync;
 private closed=false;
 constructor(readonly path:string,readonly receiver:string,readonly channel:string,readonly defaultMode:'personal'|'team'='personal') {
  if (path !== ':memory:') mkdirSync(dirname(path),{recursive:true});
  this.db=new DatabaseSync(path);
  this.db.exec(`PRAGMA busy_timeout=50; PRAGMA journal_mode=DELETE; PRAGMA max_page_count=16384;
   CREATE TABLE IF NOT EXISTS consent(owner TEXT PRIMARY KEY,receiver TEXT,subject TEXT,since TEXT,enabled INTEGER);
   CREATE TABLE IF NOT EXISTS outgoing(key TEXT PRIMARY KEY,owner TEXT,day TEXT,payload TEXT,sent_revision INTEGER DEFAULT 0,sent_at INTEGER DEFAULT 0);
   CREATE TABLE IF NOT EXISTS usage_snapshots(key TEXT PRIMARY KEY,day TEXT,payload TEXT);
   CREATE TABLE IF NOT EXISTS incoming(key TEXT PRIMARY KEY,day TEXT,payload TEXT);
   CREATE TABLE IF NOT EXISTS seen(key TEXT PRIMARY KEY,owner TEXT,day TEXT);
   CREATE TABLE IF NOT EXISTS downloads(day TEXT,version TEXT,platform TEXT,channel TEXT,count INTEGER,PRIMARY KEY(day,version,platform,channel));`);
  if(!(this.db.prepare('PRAGMA table_info(outgoing)').all() as {name:string}[]).some(c=>c.name==='sent_at'))this.db.exec('ALTER TABLE outgoing ADD COLUMN sent_at INTEGER DEFAULT 0');
  // A receiver switch invalidates authorization and queued data, never redirects it.
  this.db.prepare('DELETE FROM outgoing WHERE owner IN (SELECT owner FROM consent WHERE receiver!=?)').run(receiver);
  this.db.prepare('UPDATE consent SET enabled=0,subject=\'\' WHERE receiver!=?').run(receiver);
  this.prune();
 }
 close(){if(!this.closed){this.closed=true;this.db.close();}}
 private authorization(owner:string){return this.db.prepare('SELECT * FROM consent WHERE owner=? AND enabled=1 AND receiver=?').get(owner,this.receiver) as Consent|undefined;}
 state(owner:string):UsageConsent & {since:string} {const c=this.authorization(owner);return {enabled:!!c,available:!!this.receiver,receiver:this.receiver,policy_version:usagePolicyVersion,retention_days:90,scope:'current_server_account',generation:c?.subject??'',suspended:false,since:c?.since??''};}
 states(){return (this.db.prepare('SELECT owner FROM consent WHERE enabled=1').all() as {owner:string}[]).map(r=>({owner:r.owner,...this.state(r.owner)}));}
 /** A membership change must never record a choice on behalf of the user. */
 revoke(owner:string) {
  if (!this.authorization(owner)) return;
  this.db.exec('BEGIN');
  try {
   this.db.prepare('DELETE FROM outgoing WHERE owner=?').run(owner);
   this.db.prepare('DELETE FROM seen WHERE owner=?').run(owner);
   this.db.prepare('DELETE FROM consent WHERE owner=?').run(owner);
   this.db.exec('COMMIT');
  } catch (error) { this.db.exec('ROLLBACK'); throw error; }
 }
 /** Persist the optional owner aggregate in the same transaction as personal consent. */
 consent(owner:string,enabled:boolean,meta:Meta={},saveTeam?:()=>void):UsageConsent {
  if(enabled&&!this.receiver)throw new Error('receiver_unavailable');
  const existing=enabled&&this.authorization(owner);
  this.db.exec('BEGIN');
  try {
   if(!existing){
    this.db.prepare('DELETE FROM outgoing WHERE owner=?').run(owner);
    this.db.prepare('DELETE FROM seen WHERE owner=?').run(owner);
    this.db.prepare('INSERT OR REPLACE INTO consent VALUES(?,?,?,?,?)').run(owner,this.receiver,enabled?randomUUID():'',new Date().toISOString(),enabled?1:0);
   }
   saveTeam?.();
   this.db.exec('COMMIT');
  }catch(error){this.db.exec('ROLLBACK');throw error;}
  if(enabled&&!existing&&!owner.startsWith('desktop:'))try{this.metric(owner,'consent_started',1,'consent',meta);}catch{/* Consent persistence must not depend on statistics capacity. */}
  return this.state(owner);
 }
 private key(r:UsageDaily){return [r.subject_id,r.day,r.channel,r.version,r.platform,r.mode].join('|');}
 metric(owner:string,metric:UsageMetric,value=1,eventKey?:string,meta:Meta={},at=Date.now(),replace=false) {
  const c=this.authorization(owner);if(!c||at<Date.parse(c.since)||at>Date.now()+60_000||at<Date.now()-7*DAY)return;
  if(replace)meta={mode:this.defaultMode};
  const day=date(at);const dedup=eventKey?`${c.subject}:${eventKey}`:undefined;
  if(dedup&&this.db.prepare('SELECT 1 FROM seen WHERE key=?').get(dedup))return;
  const seed:UsageDaily={...(owner.startsWith('desktop:')?{source:'local_agent' as const}:{}),subject_id:c.subject,day,first_day:c.since.slice(0,10),revision:1,channel:this.channel,version:meta.version??'unknown',platform:meta.platform??'unknown',mode:meta.mode??this.defaultMode,devices:0,client_ids:[],active_buckets:[],metrics:{}};
  const key=this.key(seed);const old=this.db.prepare('SELECT payload FROM outgoing WHERE key=?').get(key) as {payload:string}|undefined;
  const row=old?usageDaily.parse(JSON.parse(old.payload)):seed;
  row.revision++;row.metrics[metric]=Math.min(1_000_000_000,Math.max(0,replace?value:(row.metrics[metric]??0)+value));
  this.db.exec('BEGIN');try {
   this.db.prepare('INSERT INTO outgoing(key,owner,day,payload) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET payload=excluded.payload').run(key,owner,day,JSON.stringify(row));
   if(dedup)this.db.prepare('INSERT OR IGNORE INTO seen VALUES(?,?,?)').run(dedup,owner,day);
   this.db.exec('COMMIT');
  }catch(error){this.db.exec('ROLLBACK');throw error;}
  this.prune();
 }
 activity(owner:string,p:UsageActivity,mode:UsageDaily['mode']) {
  const c=this.authorization(owner);if(!c||p.generation!==c.subject)return;
  const meta={platform:p.platform,version:p.version,mode};
  const kind=p.kind==='active'?'active_minutes':p.kind;
  // Minute buckets deduplicate multiple tabs/devices for the same user's foreground activity.
  const unique=p.kind==='active'?`active:${Math.floor(Date.now()/60_000)}:${p.platform}:${p.version}:${mode}`:`${p.kind}:${p.kind.startsWith('feedback')?date():''}`;
  this.metric(owner,kind,1,unique,meta);
  this.metric(owner,kind,0,undefined,meta);
  const rows=this.db.prepare('SELECT key,payload FROM outgoing WHERE owner=? AND day=?').all(owner,date()) as {key:string;payload:string}[];
  const row=rows.map(r=>({key:r.key,value:usageDaily.parse(JSON.parse(r.payload))})).find(r=>r.value.platform===p.platform&&r.value.version===p.version&&r.value.mode===mode);
  if(row&&p.kind==='active'){const minute=Math.floor((Date.now()%DAY)/60000);if(!row.value.active_buckets.includes(minute))row.value.active_buckets.push(minute);row.value.revision++;this.db.prepare('UPDATE outgoing SET payload=? WHERE key=?').run(JSON.stringify(row.value),row.key);}
  if(row&&!row.value.client_ids.includes(p.client_id)&&row.value.client_ids.length<64){row.value.client_ids.push(p.client_id);row.value.devices=row.value.client_ids.length;row.value.revision++;this.db.prepare('UPDATE outgoing SET payload=? WHERE key=?').run(JSON.stringify(row.value),row.key);}
 }
 pending(local?:boolean,limit=50):UsageDaily[]{
  const rows=this.db.prepare(`SELECT payload FROM outgoing
    WHERE json_extract(payload,'$.revision')>sent_revision
    AND (? IS NULL OR (owner GLOB 'desktop:*')=?)
    ORDER BY sent_at,day LIMIT ?`).all(local===undefined?null:Number(local),Number(!!local),limit);
  return rows.map(r=>usageDaily.parse(JSON.parse(String(r.payload))));
 }
 sent(rows:UsageDaily[]){for(const r of rows)this.db.prepare('UPDATE outgoing SET sent_revision=MAX(sent_revision,?),sent_at=? WHERE key=?').run(r.revision,Date.now(),this.key(r));}
 ingest(records:UsageDaily[]|UsageSnapshot[]){
  if(records.length&&'kind' in records[0])return ingestSnapshots(this.db,records as UsageSnapshot[]);
  const parsed=records.map(r=>usageDaily.parse(r));
  this.db.exec('BEGIN');try {for(const r of parsed){const variants=this.db.prepare("SELECT count(*) AS n FROM incoming WHERE day=? AND json_extract(payload,'$.subject_id')=?").get(r.day,r.subject_id) as {n:number};if(variants.n>=32&&!this.db.prepare('SELECT 1 FROM incoming WHERE key=?').get(this.key(r)))throw new Error('usage_dimension_limit');if(r.day<date(Date.now()-90*DAY)||r.day>date()||r.first_day>r.day)throw new Error('invalid_statistics_date');
   this.db.prepare(`INSERT INTO incoming VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET payload=excluded.payload WHERE json_extract(excluded.payload,'$.revision')>json_extract(incoming.payload,'$.revision')`).run(this.key(r),r.day,JSON.stringify(r));
  }this.db.exec('COMMIT');}catch(error){this.db.exec('ROLLBACK');throw error;}this.prune();
 }
 download(version:string,platform:string){this.db.prepare('INSERT INTO downloads VALUES(?,?,?,?,1) ON CONFLICT(day,version,platform,channel) DO UPDATE SET count=count+1').run(date(),version,platform,this.channel);}
 prune(){
  this.db.prepare('DELETE FROM outgoing WHERE day<?').run(date(Date.now()-7*DAY));
  this.db.prepare('DELETE FROM seen WHERE day<?').run(date(Date.now()-7*DAY));
  this.db.prepare('DELETE FROM usage_snapshots WHERE day<?').run(date(Date.now()-89*DAY));
  this.db.prepare('DELETE FROM incoming WHERE day<?').run(date(Date.now()-90*DAY));
  this.db.prepare('DELETE FROM downloads WHERE day<?').run(date(Date.now()-90*DAY));
  while(Number((this.db.prepare('SELECT COALESCE(sum(length(payload)),0) AS bytes FROM outgoing').get() as {bytes:number}).bytes)>5*1024*1024)this.db.exec('DELETE FROM outgoing WHERE rowid=(SELECT rowid FROM outgoing ORDER BY day,rowid LIMIT 1)');
  this.db.exec(`DELETE FROM seen WHERE rowid IN (SELECT rowid FROM seen ORDER BY rowid DESC LIMIT -1 OFFSET 5120);
   DELETE FROM outgoing WHERE rowid IN (SELECT rowid FROM outgoing ORDER BY day DESC,rowid DESC LIMIT -1 OFFSET 512);`);
 }
 summary(days:number,filter:{channel?:string;version?:string;platform?:string},extended=true):UsageSummary {
  const since=date(Date.now()-(days-1)*DAY);
  const rows=(this.db.prepare('SELECT payload FROM incoming WHERE day>=? LIMIT 100000').all(since) as {payload:string}[]).map(r=>usageDaily.parse(JSON.parse(r.payload)));
  const selected=rows.filter(r=>(extended||!r.source)&&(!filter.channel||r.channel===filter.channel)&&(!filter.version||r.version===filter.version)&&(!filter.platform||r.platform===filter.platform));
  const subjects=new Map<string,{first:string;days:Set<string>;devices:Set<string>}>();
  const metrics:UsageSummary['metrics']={};
  const activeBuckets=new Set<string>();
  const milestones=new Map<UsageMetric,Set<string>>();const snapshots=new Map<string,{day:string;revision:number;value:number}>();const daily=new Map<string,{active:Set<string>;observed:Set<string>}>();const modes={personal:new Set<string>(),team:new Set<string>()};
  const observed=new Set(selected.map(r=>r.subject_id));
  for(const r of selected){
   // A local execution grant has no account foreground events or retention cohort.
   if(!r.source){
    for(const minute of r.active_buckets)activeBuckets.add(`${r.subject_id}:${r.day}:${minute}`);let sub=subjects.get(r.subject_id);if(!sub){sub={first:r.first_day,days:new Set(),devices:new Set()};subjects.set(r.subject_id,sub);}if((r.metrics.active_minutes??0)>0)sub.days.add(r.day);for(const id of r.client_ids)sub.devices.add(id);if(r.active_buckets.length)modes[r.mode].add(r.subject_id);
   let d=daily.get(r.day);if(!d){d={active:new Set(),observed:new Set()};daily.set(r.day,d);}d.observed.add(r.subject_id);if((r.metrics.active_minutes??0)>0)d.active.add(r.subject_id);
   }
   for(const [raw,v] of Object.entries(r.metrics)){const k=raw as UsageMetric;
    if(['consent_started','model_ready','assistant_ready','request_started','first_success'].includes(k)){if(!r.source&&v>0){const set=milestones.get(k)??new Set<string>();set.add(r.subject_id);milestones.set(k,set);}continue;}
    if(k==='agents_current'||k==='pa_current')continue;
    metrics[k]=(metrics[k]??0)+v;
   }
  }
  for(const r of rows){if(!observed.has(r.subject_id))continue;for(const k of ['agents_current','pa_current'] as const){const v=r.metrics[k];if(v===undefined)continue;const id=r.subject_id+':'+k,prev=snapshots.get(id);if(!prev||r.day>prev.day||r.day===prev.day&&r.revision>prev.revision)snapshots.set(id,{day:r.day,revision:r.revision,value:v});}}
  if(activeBuckets.size)metrics.active_minutes=activeBuckets.size;
  for(const [k,set]of milestones)metrics[k]=set.size;
  metrics.consent_started=[...subjects.values()].filter(s=>s.first>=since).length;
  for(const [key,s]of snapshots){const k=key.endsWith(':pa_current')?'pa_current':'agents_current';metrics[k]=(metrics[k]??0)+s.value;}
  const retention=[1,7].map(day=>{let eligible=0,retained=0;for(const s of subjects.values()){if(s.first<since)continue;const target=date(Date.parse(s.first)+day*DAY);if(target>=date())continue;eligible++;if(s.days.has(target))retained++;}return {day,eligible,retained};});
  const downloadRows=(this.db.prepare('SELECT * FROM downloads WHERE day>=?').all(since) as {version:string;platform:string;channel:string;count:number}[]);
  const downloads=downloadRows.filter(r=>(!filter.channel||r.channel===filter.channel)&&(!filter.version||r.version===filter.version)&&(!filter.platform||r.platform===filter.platform)).reduce((n,r)=>n+r.count,0);
  const dimensions={channels:[...new Set([...rows,...downloadRows].map(r=>r.channel))],versions:[...new Set([...rows,...downloadRows].map(r=>r.version))],platforms:[...new Set([...rows,...downloadRows].map(r=>r.platform))]};
  const extras=extended?summarizeSnapshots(this.db,since,filter,dimensions):{dimensions};
  return {days,subjects:subjects.size,devices:new Set([...subjects.values()].flatMap(s=>[...s.devices])).size,active_subjects:[...subjects.values()].filter(s=>s.days.has(date())).length,weekly_active:[...subjects.values()].filter(s=>[...s.days].some(d=>d>=date(Date.now()-6*DAY))).length,downloads,modes:{personal:modes.personal.size,team:modes.team.size},multi_device_subjects:[...subjects.values()].filter(s=>s.devices.size>1).length,metrics,retention,daily:[...daily].sort().map(([day,d])=>({day,active:d.active.size,observed:d.observed.size})),...extras,generated_at:new Date().toISOString()};
 }
}
