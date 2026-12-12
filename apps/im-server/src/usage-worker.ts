import { fetchImHttp } from '@nano/product-contracts/im-http-wire';
import { parentPort, workerData } from 'node:worker_threads';
import { UsageStore } from './usage-store.js';
import { usageHttp, type UsageDaily } from '@nano/product-contracts/im-usage-http';

const port=parentPort!;
const config=workerData as {path:string;receiver:string;channel:string;token:string;mode:'personal'|'team'};
let store:UsageStore;
let inFlight:{controller:AbortController; subjects:Set<string>}|undefined;
let retryAt=0,failures=0;
let suspended=new Set<string>();
try {store=new UsageStore(config.path,config.receiver,config.channel,config.mode);port.postMessage({ready:store.states()});}
catch {port.postMessage({failed:true});throw new Error('usage_storage_unavailable');}
const withdrawn = new Error('usage_withdrawn');
function suspend(owner:string) {
 const subject=store.state(owner).generation;
 if(!subject)return;
 suspended.add(subject);
 if(inFlight?.subjects.has(subject))inFlight.controller.abort(withdrawn);
}
async function flush(){
 if(inFlight||!config.receiver||Date.now()<retryAt)return;
 let rows:UsageDaily[];try {rows=store.pending().filter(r=>!suspended.has(r.subject_id));}catch{return;}
 if(!rows.length)return;
 // Share the existing 50-row budget across accounts; revisions make an aborted batch safe to retry.
 while(rows.length>1&&Buffer.byteLength(JSON.stringify(rows))>120_000)rows.pop();
 const controller=new AbortController();inFlight={controller,subjects:new Set(rows.map(r=>r.subject_id))};
 const timeout=setTimeout(()=>controller.abort(),3000);
 try {
  const request=usageHttp.ingest.request({body:{schema_version:1,records:rows}});
  const response=await fetchImHttp(config.receiver,{...request.init,headers:{...request.init.headers,authorization:`Bearer ${config.token}`},redirect:'error',signal:controller.signal});
  if(!response.ok)throw new Error('usage_delivery_failed');
  await response.body?.cancel();store.sent(rows);failures=0;retryAt=Date.now()+300_000;
 }catch {if (controller.signal.reason === withdrawn) return; failures++;retryAt=Date.now()+Math.min(3_600_000,30_000*2**Math.min(failures,7))*(0.8+Math.random()*0.4);}
 finally{clearTimeout(timeout);inFlight=undefined;}
}
const timer=setInterval(()=>{try{store.prune();void flush();}catch{/* Statistics must never become a business dependency. */}},30_000);timer.unref();
port.on('message',async ({id,op,args}:{id:number;op:string;args:any[]})=>{
 try {
  let value:unknown;
  switch(op){
   case 'suspend':suspend(args[0]);break;
   case 'revoke':suspend(args[0]);store.consent(args[0],false);break;
   case 'state':value=store.state(args[0]);break;
   case 'consent':
    if(!args[1])suspend(args[0]);
    value=store.consent(args[0],args[1],args[2]);if(args[1])suspended.delete(store.state(args[0]).generation);break;
   case 'activity':if(!suspended.has(store.state(args[0]).generation))store.activity(args[0],args[1],args[2]);break;
   case 'metric':if(!suspended.has(store.state(args[0]).generation))store.metric(args[0],args[1],args[2],args[3],args[4],args[5],args[6]);break;
   case 'ingest':store.ingest(args[0]);break;
   case 'summary':value=store.summary(args[0],args[1]);break;
   case 'download':store.download(args[0],args[1]);break;
   case 'flush':await flush();break;
   default:throw new Error('invalid_usage_operation');
  }
  port.postMessage({id,value});
 }catch {port.postMessage({id,error:'usage_unavailable'});}
});
