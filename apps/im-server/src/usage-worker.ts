import { TeamUsage } from './usage-team.js';
import { fetchImHttp } from '@nano/product-contracts/im-http-wire';
import { parentPort, workerData } from 'node:worker_threads';
import { UsageStore } from './usage-store.js';
import { usageHttp, type UsageDaily } from '@nano/product-contracts/im-usage-http';

const port=parentPort!;
const config=workerData as {source?:string;path:string;receiver:string;channel:string;token:string;mode:'personal'|'team'};
let store:UsageStore;
let team:TeamUsage;
let teamFlight:AbortController|undefined;
let nextTeam=0;
const desktopPrefix='desktop:';
let desktop:string|undefined;

type Delivery={flight?:{controller:AbortController;subjects:Set<string>};retryAt:number;failures:number};
const accounts:Delivery={retryAt:0,failures:0};
const localAgents:Delivery={retryAt:0,failures:0};
const suspended=new Set<string>();
try {store=new UsageStore(config.path,config.receiver,config.channel,config.mode);team=new TeamUsage(store,config.source);
 const states=store.states();
 const linked=team.linked?.owner;
 for(const s of states)if(s.owner.startsWith(desktopPrefix)||s.owner===linked)suspended.add(s.generation);
 port.postMessage({ready:states.filter(s=>!suspended.has(s.generation))});}
catch {port.postMessage({failed:true});throw new Error('usage_storage_unavailable');}
const withdrawn = new Error('usage_withdrawn');
function suspend(owner:string) {
 const subject=store.state(owner).generation;
 if(!subject)return;
 suspended.add(subject);
 for(const {flight} of [accounts,localAgents])if(flight?.subjects.has(subject))flight.controller.abort(withdrawn);
}
function pauseOwner(owner:string,withTeam:boolean){
 suspend(owner);
 if(withTeam){team.suspend();teamFlight?.abort(withdrawn);}
}

function choose(owner:string,enabled:boolean,meta:Parameters<UsageStore['consent']>[2],withTeam:boolean,link:boolean){
 if(link&&!desktop)throw new Error('installation_unconfirmed');
 if(!enabled)pauseOwner(owner,withTeam);
 const result=store.consent(owner,enabled,meta,withTeam?()=>team.consent(owner,enabled,link?desktop:undefined):undefined);
 if(enabled)suspended.delete(result.generation);
 if(withTeam){
  team.resume();
  if(enabled){nextTeam=0;void flushTeam();}
 }
 return result;
}

// A stopped child learns about withdrawal on its next startup. No linked row is
// released for delivery until the host confirms the exact same grant.
function setDesktop(id:string|undefined,owner:string|undefined){
 const next=id?desktopPrefix+id:undefined;
 if(desktop&&desktop!==next)suspend(desktop);
 desktop=undefined;
 const linked=team.linked;
 const resume=linked&&linked.installation===next&&linked.owner===owner;
 if(linked&&!resume)choose(linked.owner,false,{},true,false);
 for(const s of store.states()){
  if(!s.owner.startsWith(desktopPrefix)||s.owner===next)continue;
  suspend(s.owner);
  store.revoke(s.owner);
 }
 if(!next)return {};
 const grant=store.consent(next,true);
 desktop=next;
 suspended.delete(grant.generation);
 if(resume){
  const account=store.state(linked.owner);
  suspended.delete(account.generation);
  team.resume();
  return {grant,account:{...account,owner:linked.owner}};
 }
 return {grant};
}
async function flushTeam(){
 if(teamFlight||!config.receiver||Date.now()<nextTeam)return;
 nextTeam=Date.now()+300_000;
 const controller=new AbortController();
 teamFlight=controller;
 const timeout=setTimeout(()=>controller.abort(),3000);
 try{
  const row=team.sample();if(!row)return;
  const request=usageHttp.ingest.request({body:{schema_version:2,records:[row]}});
  const response=await fetchImHttp(config.receiver,{...request.init,headers:{...request.init.headers,authorization:`Bearer ${config.token}`},redirect:'error',signal:controller.signal});
  await response.body?.cancel();
 }catch{/* The next sample replaces this snapshot. */}
 finally{clearTimeout(timeout);teamFlight=undefined;}
}
// An older receiver may reject local_agent. Keep its retries out of account delivery.
async function flush(){
 if(!config.receiver)return;
 try{
  const local=desktop?store.pending(true,10):[];
  const personal=store.pending(false,50-local.length);
  await Promise.all([deliver(accounts,personal),deliver(localAgents,local)]);
 }catch{/* Read failures drop this tick only. */}
}
async function deliver(batch:Delivery,pending:UsageDaily[]){
 if(batch.flight||Date.now()<batch.retryAt)return;
 const rows=pending.filter(r=>!suspended.has(r.subject_id));
 if(!rows.length)return;
 while(rows.length>1&&Buffer.byteLength(JSON.stringify(rows))>120_000)rows.pop();
 const controller=new AbortController();batch.flight={controller,subjects:new Set(rows.map(r=>r.subject_id))};
 const timeout=setTimeout(()=>controller.abort(),3000);
 try {
  const request=usageHttp.ingest.request({body:{schema_version:1,records:rows}});
  const response=await fetchImHttp(config.receiver,{...request.init,headers:{...request.init.headers,authorization:`Bearer ${config.token}`},redirect:'error',signal:controller.signal});
  if(!response.ok)throw new Error('usage_delivery_failed');
  await response.body?.cancel();store.sent(rows);batch.failures=0;batch.retryAt=Date.now()+300_000;
 }catch {if (controller.signal.reason === withdrawn) return; batch.failures++;batch.retryAt=Date.now()+Math.min(3_600_000,30_000*2**Math.min(batch.failures,7))*(0.8+Math.random()*0.4);}
 finally{clearTimeout(timeout);batch.flight=undefined;}
}
const timer=setInterval(()=>{try{store.prune();void flush();void flushTeam();}catch{/* Statistics must never become a business dependency. */}},30_000);timer.unref();
port.on('message',async ({id,op,args}:{id:number;op:string;args:any[]})=>{
 try {
  let value:unknown;
  switch(op){
   case 'desktop':value=setDesktop(args[0],args[1]);break;
   case 'teamState':value=team.state(args[0]);break;
   case 'suspend':pauseOwner(args[0],args[1]);team.forget(args[0]);break;
   case 'revoke':{
    const owner=args[0],withTeam=team.state(owner).team_enabled||team.linked?.owner===owner;
    pauseOwner(owner,withTeam);
    store.revoke(owner);team.forget(owner);
    if(withTeam)team.consent(owner,false);
    break;
   }
   case 'state':value=store.state(args[0]);break;
   case 'consent':value=choose(args[0],args[1],args[2],args[3],args[4]);break;
   case 'activity':{
    const grant=store.state(args[0]);
    if(grant.enabled&&grant.generation===args[1].generation&&!suspended.has(grant.generation)){
     store.activity(args[0],args[1],args[2]);
     if(args[1].kind==='active')team.active(args[0]);
    }
    break;
   }
   case 'metric':if((!args[0].startsWith(desktopPrefix)||args[0]===desktop)&&!suspended.has(store.state(args[0]).generation))store.metric(args[0],args[1],args[2],args[3],args[4],args[5],args[6]);break;
   case 'ingest':store.ingest(args[0]);break;
   case 'summary':value=store.summary(args[0],args[1],args[2]);break;
   case 'download':store.download(args[0],args[1]);break;
   case 'flush':await flush();break;
   case 'close':
    clearInterval(timer);
    accounts.flight?.controller.abort(withdrawn);
    localAgents.flight?.controller.abort(withdrawn);
    teamFlight?.abort(withdrawn);
    store.close();
    port.postMessage({closed:true});
    return;
   default:throw new Error('invalid_usage_operation');
  }
  port.postMessage({id,value});
 }catch {port.postMessage({id,error:'usage_unavailable'});}
});
