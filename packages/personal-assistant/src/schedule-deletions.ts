import type {AgentConfiguration,RuntimePort} from '@nano/product-contracts';
import type {NodeStore} from './store.js';
export interface ScheduleDeletionIntent {
 operationId:string;agentId:string;sessionId:string;scheduleId:string;title:string;
 actor:{kind:'user'|'agent';id:string};phase:'pending'|'deleted';deletedAt?:string;
 expectedUpdatedAt?:string|null;
 changeInputId:string;changeNotified:boolean;
 repairInputId:string;repairNotified:boolean;
}
interface Identity {
 operationId:string;agentId:string;scheduleId:string;actor:ScheduleDeletionIntent['actor'];
 sessionId?:string;expectedUpdatedAt?:string|null;
}
interface Options {
 ownerId:string;agents:AgentConfiguration[];store:NodeStore;runtime:RuntimePort;
 notify(intent:ScheduleDeletionIntent):Promise<void>;
 repair?(intent:ScheduleDeletionIntent):Promise<void>;
 onError(error:unknown):void;
}
/** Durable intent for one authorized native deletion, not another Schedule catalog. */
export class ScheduleDeletions {
 private readonly chains=new Map<string,Promise<unknown>>();
 constructor(private readonly options:Options){}
 private exclusive<T>(agentId:string,action:()=>Promise<T>):Promise<T>{
  const next=(this.chains.get(agentId)??Promise.resolve()).catch(()=>{}).then(action)
   .finally(()=>{if(this.chains.get(agentId)===next)this.chains.delete(agentId);});
  this.chains.set(agentId,next);return next;
 }
 /** Save trusted operation identity before invoking the native owner. */
 delete(input:Identity):Promise<{id:string;deleted:boolean;code?:'schedule_not_found'|'schedule_conflict'}> {
  return this.exclusive(input.agentId,async()=>{
   if(!input.operationId||!this.options.agents.some(agent=>agent.agentId===input.agentId)||input.actor.kind==='user'&&input.actor.id!==this.options.ownerId||input.actor.kind==='agent'&&input.actor.id!==input.agentId)throw new Error('Invalid Schedule deletion authority');
   let intent=this.options.store.scheduleDeletion(input.operationId);
   if(intent&&(intent.agentId!==input.agentId||intent.scheduleId!==input.scheduleId||intent.actor.kind!==input.actor.kind||intent.actor.id!==input.actor.id||input.sessionId!==undefined&&input.sessionId!==intent.sessionId||intent.expectedUpdatedAt!==input.expectedUpdatedAt))throw new Error('Schedule deletion identity conflict');
   if(!intent){
    const catalog=await this.options.runtime.request('schedule.command',{agentId:input.agentId,action:'jobs'});
    const schedule=catalog.find(item=>item.id===input.scheduleId&&(input.sessionId===undefined||item.sessionId===input.sessionId));
    if(!schedule)return {id:input.scheduleId,deleted:false,code:'schedule_not_found'};
    intent={
     operationId:input.operationId,agentId:input.agentId,sessionId:schedule.sessionId,scheduleId:schedule.id,title:schedule.name,
     actor:input.actor,phase:'pending',
     ...(input.expectedUpdatedAt!==undefined?{expectedUpdatedAt:input.expectedUpdatedAt}:{}),
     changeInputId:'schedule-deleted:'+input.operationId,changeNotified:input.actor.kind!=='user',
     repairInputId:'schedule-repair:'+input.operationId,repairNotified:!this.options.repair,
    };
    if(!this.options.store.createScheduleDeletion(intent))throw new Error('Schedule deletion identity conflict');
   }
   const outcome=await this.execute(intent);
   if(outcome==='conflict')return {id:intent.scheduleId,deleted:false,code:'schedule_conflict'};
   return {id:intent.scheduleId,deleted:true};
  });
 }
 private async execute(intent:ScheduleDeletionIntent):Promise<'deleted'|'conflict'>{
  if(intent.phase==='pending'){
   const catalog=await this.options.runtime.request('schedule.command',{agentId:intent.agentId,action:'jobs'});
   if(catalog.some(item=>item.id===intent.scheduleId&&item.sessionId===intent.sessionId)){
    const result=await this.options.runtime.request('schedule.command',{
     agentId:intent.agentId,
     sessionId:intent.sessionId,
     action:'delete',
     args:{id:intent.scheduleId,...(intent.expectedUpdatedAt!==undefined?{expectedUpdatedAt:intent.expectedUpdatedAt}:{})},
    });
    if(!result.deleted){
     if(result.code==='schedule_conflict'){
      this.options.store.deleteScheduleDeletion(intent.operationId);
      return 'conflict';
     }
     const current=await this.options.runtime.request('schedule.command',{agentId:intent.agentId,action:'jobs'});
     if(current.some(item=>item.id===intent.scheduleId))throw new Error('Native Schedule deletion is unconfirmed');
    }
   }
   intent.phase='deleted';intent.deletedAt=new Date().toISOString();this.options.store.saveScheduleDeletion(intent);
  }
  if(!intent.changeNotified)try{await this.options.notify(intent);this.options.store.saveScheduleDeletion({...intent,changeNotified:true});intent.changeNotified=true;}catch(error){this.options.onError(error);}
  if(!intent.repairNotified){
   if(!this.options.repair){this.options.store.saveScheduleDeletion({...intent,repairNotified:true});intent.repairNotified=true;}
   else try{await this.options.repair(intent);this.options.store.saveScheduleDeletion({...intent,repairNotified:true});intent.repairNotified=true;}catch(error){this.options.onError(error);}
  }
  return 'deleted';
 }
 /** Reconcile pending deletion and unfinished change/repair receipts after runtime recovery. */
 async recover(agentIds:string[]):Promise<void>{
  await Promise.all(agentIds.map(agentId=>this.exclusive(agentId,async()=>{
   let incomplete=false;
   for(const intent of this.options.store.scheduleDeletions()) {
    if(intent.agentId!==agentId||intent.changeNotified&&intent.repairNotified&&intent.phase==='deleted')continue;
    const outcome=await this.execute(intent);
    if(outcome==='conflict')continue;
    if(!intent.changeNotified||!intent.repairNotified)incomplete=true;
   }
   if(incomplete)throw new Error('Schedule deletion has pending delivery receipts');
  })));
 }
}
