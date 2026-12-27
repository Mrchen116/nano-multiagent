import { usageNodeMeta } from './usage-facts.js';
import { Worker } from 'node:worker_threads';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { usageHttp, usageExtendedAccept, usagePolicyVersion, normalizeUsageVersion, type UsageConsent, type UsageMetric, type UsageActivity, type UsageSummary, type UsageDaily, type UsageSnapshot } from '@nano/product-contracts/im-usage-http';
import { classifyOriginSecurity } from '@nano/product-contracts';
import type { FastifyInstance } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { jsonRouteOptions } from './json-response.js';
import { isSoloPersonalOnly, requireCompanyAdmin } from './identity.js';
import { fail, all, query, rateLimitSource, type ImContext } from './context.js';

export interface UsageOptions {mode?:'personal'|'team';receiverUrl?:string;channel?:string;token?:string;acceptToken?:string;allowPrivateHttp?:boolean;path?:string}

/** Resolve the sibling usage worker entry without falling back to stale compiled `lib/` artifacts. */
export function resolveUsageWorkerSpec(moduleUrl: string = import.meta.url): { url: URL; execArgv: string[] } {
  const jsUrl = new URL('./usage-worker.js', moduleUrl);
  if (existsSync(jsUrl)) {
    return { url: jsUrl, execArgv: [] };
  }
  const tsUrl = new URL('./usage-worker.ts', moduleUrl);
  if (existsSync(tsUrl)) {
    const tsxImport = pathToFileURL(createRequire(moduleUrl).resolve('tsx')).href;
    return { url: tsUrl, execArgv: ['--import', tsxImport] };
  }
  throw new Error('usage_worker_not_found');
}
type Pending={resolve:(value:any)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>};
/** Keep optional statistics off the IM request path, including disk work and HTTP delivery. */
export class Usage {
 readonly receiver:string;
 readonly channel:string;
 private worker?:Worker;
 private closing?:Promise<void>;
 private id=0;
 private outstanding=0;
 private pending=new Map<number,Pending>();
 private states=new Map<string,UsageConsent & {since?:string}>();
 private paused=new Set<string>();
 private accepting=false;
 private desktop?:string;
 private linked?:string;
 private change=0;
 onDesktopAccepted?:(owner:string)=>void;
 constructor(readonly options:UsageOptions,path:string,private activeOwner:(owner:string)=>boolean=()=>true,private soloOwner:()=>string|undefined=()=>undefined,source?:string){
  this.receiver=options.token?.trim() ? normalizeReceiver(options.receiverUrl,!!options.allowPrivateHttp) : '';
  this.channel=/^[a-zA-Z0-9._-]{1,80}$/.test(options.channel??'')?options.channel!:'unknown';
  // Reopening an existing store without a receiver must invalidate the previous grants.
  if(!this.receiver&&!options.acceptToken&&!existsSync(options.path??path))return;
  try {
   const { url: workerUrl, execArgv } = resolveUsageWorkerSpec(import.meta.url);
   this.worker=new Worker(workerUrl,{workerData:{source,path:options.path??path,receiver:this.receiver,channel:this.channel,token:options.token??'',mode:options.mode??'personal'},execArgv});
   this.worker.unref();
   this.worker.on('message',r=>{
    if(r.ready){
     try {
      for(const s of r.ready) {
       if(this.activeOwner(s.owner))this.states.set(s.owner,s);
       else this.revoke(s.owner);
      }
      this.accepting=true;
     } catch {void this.close();}
     return;
    }
    if(r.failed||r.closed){this.disable();return;}
    if(r.id===0)return;
    this.outstanding=Math.max(0,this.outstanding-1);
    const pending=this.pending.get(r.id);if(!pending)return;clearTimeout(pending.timer);this.pending.delete(r.id);
    if(r.error)pending.reject(new Error(r.error));else pending.resolve(r.value);
   });
   this.worker.on('error',()=>this.disable());this.worker.on('exit',()=>this.disable());
  }catch{this.disable();}
 }
 private disable(){this.accepting=false;this.states.clear();for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(new Error('usage_unavailable'));}this.pending.clear();this.outstanding=0;}
 close():Promise<void>{
  this.disable();
  if(this.closing)return this.closing;
  const worker=this.worker;
  this.worker=undefined;
  if(!worker)return Promise.resolve();
  this.closing=(async()=>{
   await new Promise<void>(resolve=>{
    let settled=false;
    const done=()=>{if(settled)return;settled=true;clearTimeout(fallback);resolve();};
    const fallback=setTimeout(done,500);fallback.unref();
    worker.once('exit',done);
    worker.on('message',(msg:{closed?:boolean})=>{if(msg?.closed)done();});
    try{worker.postMessage({id:0,op:'close',args:[]});}catch{done();}
   });
   await worker.terminate().catch(()=>{});
  })();
  return this.closing;
 }
 private request<T>(op:string,args:unknown[]):Promise<T>{
  if(!this.worker||(op!=='desktop'&&this.outstanding>=256))return Promise.reject(new Error('usage_unavailable'));
  return new Promise((resolve,reject)=>{const id=++this.id;const timer=setTimeout(()=>{this.pending.delete(id);reject(new Error('usage_unavailable'));},2000);timer.unref();this.pending.set(id,{resolve,reject,timer});try{this.outstanding++;this.worker!.postMessage({id,op,args});}catch{this.outstanding--;clearTimeout(timer);this.pending.delete(id);reject(new Error('usage_unavailable'));}});
 }
 /** Only the managed child can resume a linked account after an installation restart. */
 async setDesktop(id?:string){
  if(!this.receiver||this.options.mode!=='personal')return;
  const change=++this.change;
  if(this.desktop)this.states.delete(this.desktop);
  if(this.linked)this.states.delete(this.linked);
  this.desktop=this.linked=undefined;
  type Grant=UsageConsent & {since:string};
  const {grant,account}=await this.request<{grant?:Grant;account?:Grant & {owner:string}}>('desktop',[id,this.soloOwner()]);
  if(change!==this.change||!grant?.enabled)return;
  this.desktop='desktop:'+id;
  this.states.set(this.desktop,grant);
  const owner=this.soloOwner();
  if(account&&account.owner===owner){
   this.linked=owner;
   this.states.set(owner,account);
  }
  if(owner&&!this.state(owner).enabled)this.onDesktopAccepted?.(owner);
 }
 private sourceFor(owner:string){
  return this.desktop&&!this.state(owner).enabled&&this.soloOwner()===owner?this.desktop:owner;
 }
 factState(owner:string){return this.state(this.sourceFor(owner));}
 async preference(owner:string,opts:boolean|{extended:boolean;teamOwner:boolean}):Promise<UsageConsent> {
  const {extended,teamOwner}=typeof opts==='boolean'?{extended:opts,teamOwner:opts}:opts;
  const base=this.state(owner);
  if(!extended)return base;
  const summaryAvailable=Boolean(this.options.acceptToken?.trim())&&this.accepting;
  if(!teamOwner||!base.available)return {...base,summary_available:summaryAvailable};
  const team=await this.request<Pick<UsageConsent,'team_enabled'|'team_suspended'>>('teamState',[owner]);
  return {...this.state(owner),...team,summary_available:summaryAvailable};
 }
 accepts(owner:string,at=Date.now()){owner=this.sourceFor(owner);const s=this.states.get(owner);return this.state(owner).enabled&&!!s?.since&&at>=Date.parse(s.since);}
 anyEnabled(){return this.accepting&&[...this.states].some(([owner,s])=>s.enabled&&!this.paused.has(owner));}
 state(owner:string):UsageConsent {const s=this.states.get(owner);return {enabled:!!s?.enabled&&!this.paused.has(owner)&&this.accepting,available:!!this.receiver&&this.accepting,receiver:this.receiver,policy_version:usagePolicyVersion,retention_days:90,scope:'current_server_account',generation:s?.generation??'',suspended:this.paused.has(owner)};}
 /** Invalidate a disabled member immediately, even when the normal send queue is full. */
 revoke(owner:string) {
  this.states.delete(owner);
  this.paused.add(owner);
  try {this.worker?.postMessage({id:0,op:'revoke',args:[owner]});} catch {void this.close();}
 }
 async consent(owner:string,enabled:boolean,meta:{platform?:UsageDaily['platform'];version?:string}={},withTeam=false,link=false){
  if(!enabled){try{this.worker?.postMessage({id:0,op:'suspend',args:[owner,withTeam]});}catch{void this.close();}this.paused.add(owner);const old=this.states.get(owner);if(old)this.states.set(owner,{...old,enabled:false,suspended:true});}
  const s=await this.request<UsageConsent & {since:string}>('consent',[owner,enabled,meta,withTeam,link]);
  if(!this.activeOwner(owner)){this.revoke(owner);return this.state(owner);}
  if(link)this.linked=owner;
  else if(!enabled&&this.linked===owner)this.linked=undefined;
  this.states.set(owner,s);this.paused.delete(owner);return this.state(owner);
 }
 metric(owner:string,metric:UsageMetric,value=1,key?:string,meta:{mode?:'personal'|'team';platform?:UsageDaily['platform'];version?:string}={},at=Date.now(),replace=false){owner=this.sourceFor(owner);if(!this.state(owner).enabled)return;void this.request('metric',[owner,metric,value,key,meta,at,replace]).catch(()=>{});}
 activity(owner:string,p:UsageActivity,mode:'personal'|'team'){const state=this.state(owner);if(!state.enabled||state.generation!==p.generation)return;void this.request('activity',[owner,p,mode]).catch(()=>{});}
 ingest(rows:UsageDaily[]|UsageSnapshot[]){return this.request('ingest',[rows]);}
 summary(days:number,filter:Record<string,string|undefined>,extended=true){return this.request<UsageSummary>('summary',[days,filter,extended]);}
 download(version:string,platform:string){if(!this.options.acceptToken)return;void this.request('download',[normalizeUsageVersion(version),platform]).catch(()=>{});}
}
function normalizeReceiver(raw:string|undefined,allowPrivate:boolean){
 if(!raw)return '';try {const url=new URL(raw);if(url.username||url.password||url.search||url.hash||url.pathname!==usageHttp.ingest.route.url)return '';
 const security=classifyOriginSecurity(url.origin);if(security.kind!=='https'&&!(allowPrivate&&['private_http','loopback_http'].includes(security.kind)))return '';return url.href;}catch{return '';}
}
/** Register authenticated personal preferences and a separately authorized ingestion surface. */
export function registerUsage(app:FastifyInstance,ctx:ImContext,usage:Usage){
 function snapshot(owner:string){
  const counts=all(ctx.db,`SELECT EXISTS(SELECT 1 FROM personal_agent_bindings b WHERE b.agent_id=p.agent_id) AS personal
    FROM agent_profiles p WHERE owner_id=? AND is_stale=0`,owner);
  const personal=counts.filter(r=>r.personal).length;
  usage.metric(owner,'agents_current',counts.length-personal,undefined,{},Date.now(),true);
  usage.metric(owner,'pa_current',personal,undefined,{},Date.now(),true);
 }
 usage.onDesktopAccepted=snapshot;
 app.route({...jsonRouteOptions(usageHttp.consent),handler:async req=>{
  const user=ctx.identity.authenticateRequest(req);
  try{return await usage.preference(user.owner_id,{extended:req.headers.accept===usageExtendedAccept,teamOwner:ctx.identity.teamRole(user)==='owner'});}
  catch{fail(503,'usage_unavailable');}
 }});
 app.route({...jsonRouteOptions(usageHttp.setConsent),handler:async req=>{
  const user=ctx.identity.authenticateRequest(req);const parsed=usageHttp.setConsent.bodySchema!.safeParse(req.body);if(!parsed.success)fail(422,'invalid_usage_consent');const p=parsed.data;
  if(p.enabled&&p.receiver!==usage.receiver)fail(409,'usage_receiver_changed');
  const teamOwner=ctx.identity.teamRole(user)==='owner';
  if(user.membership_status!=='active')fail(422,'invalid_usage_consent');
  const link=p.enabled&&teamOwner&&usage.options.mode==='personal'&&req.headers['x-crewden-usage-installation']==='1';
  try{
   const nodes=all(ctx.db,'SELECT node_id FROM nodes WHERE owner_id=? AND revoked_at IS NULL LIMIT 2',user.owner_id);
   const meta=nodes.length===1?usageNodeMeta(ctx,nodes[0].node_id):{};
   const state=await usage.consent(user.owner_id,p.enabled,meta,teamOwner,link);
   if(state.enabled)snapshot(user.owner_id);
   return await usage.preference(user.owner_id,{extended:req.headers.accept===usageExtendedAccept,teamOwner});
  }catch{fail(503,'usage_preference_not_saved');}
 }});
 app.route({...jsonRouteOptions(usageHttp.activity),bodyLimit:2048,handler:req=>{const u=ctx.identity.authenticateRequest(req);const p=usageHttp.activity.bodySchema!.safeParse(req.body);if(!p.success)fail(422,'invalid_usage_activity');usage.activity(u.owner_id,p.data,isSoloPersonalOnly(ctx)?'personal':'team');return {status:'ok' as const};}});
 const rate=new Map<string,{at:number;count:number}>();
 app.route({...jsonRouteOptions(usageHttp.ingest),config:{selfManagedAuth:true},bodyLimit:131072,handler:async req=>{
  const expected=usage.options.acceptToken??'';const token=(req.headers.authorization??'').replace(/^Bearer /,'');if(!expected||Buffer.byteLength(token)!==Buffer.byteLength(expected)||!timingSafeEqual(Buffer.from(token),Buffer.from(expected)))fail(403,'usage_ingest_denied');
  const key=rateLimitSource(req),now=Date.now();for(const [ip,r]of rate)if(now-r.at>60_000)rate.delete(ip);let r=rate.get(key);if(!r){if(rate.size>=1000)fail(429,'usage_rate_limited');r={at:now,count:0};rate.set(key,r);}if(++r.count>60)fail(429,'usage_rate_limited');
  const p=usageHttp.ingest.bodySchema!.safeParse(req.body);if(!p.success)fail(422,'invalid_usage_batch');try{await usage.ingest(p.data.records);return {status:'ok' as const};}catch{fail(503,'usage_unavailable');}
 }});
 app.route({...jsonRouteOptions(usageHttp.summary),handler:async req=>{requireCompanyAdmin(ctx.identity.authenticateRequest(req));const q=query(req,usageHttp.summary.route);const days=q.days==='90'?90:30;if(q.days&&q.days!=='30'&&q.days!=='90')fail(422,'invalid_usage_days');try{return await usage.summary(days,{channel:q.channel,version:q.version,platform:q.platform},req.headers.accept===usageExtendedAccept);}catch{fail(503,'usage_unavailable');}}});
}
