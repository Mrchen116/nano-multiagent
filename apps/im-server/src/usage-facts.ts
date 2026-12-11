import type { UsageMetric } from '@nano/product-contracts/im-usage-http';
import { all, one, type ImContext, type Row } from './context.js';

/** Project existing product facts to a fixed vocabulary before sending anything to the worker. */
export class UsageFacts {
 private starts=new Map<string,{at:number;first:boolean;generation:string;initiator?:string}>();
 constructor(private ctx:ImContext){}
 private emit(owner:string,metric:UsageMetric,key:string,value=1,at=Date.now()) {this.ctx.usage?.metric(owner,metric,value,key,{mode:this.ctx.soloMode?'personal':'team'},at);}
 private agent(id:string){return one(this.ctx.db,'SELECT owner_id,work_mode,main_runtime,default_model,EXISTS(SELECT 1 FROM personal_agent_bindings b WHERE b.agent_id=p.agent_id) AS binding_id FROM agent_profiles p WHERE agent_id=?',id);}
 private active(owner:string){return this.ctx.usage?.state(owner).enabled;}
 private start(owner:string,key:string,at:number){if(this.starts.size>=1000)this.starts.delete(this.starts.keys().next().value!);if(!this.ctx.usage?.accepts(owner,at))return;this.starts.set(key,{at,first:false,generation:this.ctx.usage.state(owner).generation});this.emit(owner,'runs_started',`start:${key}`,1,at);}
 private first(owner:string,key:string,at:number){const start=this.starts.get(key);if(!start||start.first||start.generation!==this.ctx.usage?.state(owner).generation)return;start.first=true;this.emit(owner,'first_response_ms',`first:${key}`,Math.max(0,Math.min(86_400_000,at-start.at)),at);this.emit(owner,'first_response_samples',`first-count:${key}`,1,at);}
 private finish(owner:string,key:string,status:string,elapsed:unknown,at:number){
  const live=this.starts.get(key);if(!live||live.generation!==this.ctx.usage?.state(owner).generation)return;
  const metric:UsageMetric=/cancel|abort|interrupt/.test(status)?'runs_cancelled':/fail|error/.test(status)?'runs_failed':'runs_completed';this.emit(owner,metric,`end:${key}`,1,at);
  const start=this.starts.get(key);const duration=typeof elapsed==='number'?elapsed:start?at-start.at:undefined;
  if(duration!==undefined&&Number.isFinite(duration)&&duration>=0){this.emit(owner,'duration_ms',`duration:${key}`,Math.min(86_400_000,Math.round(duration)),at);this.emit(owner,'duration_samples',`duration-count:${key}`,1,at);}
  if(metric==='runs_failed')this.emit(owner,'error_other',`error:${key}`,1,at);if(metric==='runs_completed'&&start?.initiator)this.emit(start.initiator,'first_success','first_success',1,at);this.starts.delete(key);
 }
 snapshot(id:string,created=false){try{const a=this.agent(id);if(!a||!this.active(a.owner_id))return;
  const rows=all(this.ctx.db,'SELECT EXISTS(SELECT 1 FROM personal_agent_bindings b WHERE b.agent_id=p.agent_id) AS personal FROM agent_profiles p WHERE owner_id=? AND is_stale=0',a.owner_id);
  const meta={mode:this.ctx.soloMode?'personal' as const:'team' as const};
  this.ctx.usage?.metric(a.owner_id,'agents_current',rows.filter(r=>!r.personal).length,undefined,meta,Date.now(),true);
  this.ctx.usage?.metric(a.owner_id,'pa_current',rows.filter(r=>r.personal).length,undefined,meta,Date.now(),true);
  if(created&&!a.binding_id)this.emit(a.owner_id,'agents_created',`created:${id}`);
  if(created)this.emit(a.owner_id,'assistant_ready','assistant_ready');
 }catch{}}
 work(node:string,journal:string,e:Row){try {
  if(!this.ctx.usage?.anyEnabled())return;
  const a=this.agent(e.root_agent_id);if(!a||!this.active(a.owner_id))return;
  const at=e.observed_at?Date.parse(e.observed_at):Date.now();if(!Number.isFinite(at)||!this.ctx.usage?.accepts(a.owner_id,at))return;
  const p=e.payload??{},key=`work:${e.session_id}:${e.turn_id??p.turn_id??''}`,event=`${node}:${journal}:${e.seq}`;
  const session=one(this.ctx.db,'SELECT scope,payload FROM agent_work_sessions WHERE session_id=?',e.session_id);
  if(session?.scope==='worker'){if(e.type==='worker_state'&&['completed','failed','cancelled'].includes(p.status))this.emit(a.owner_id,'worker_runs',`worker:${e.session_id}`,1,at);return;}
  if(e.type==='turn_start'||e.type==='turn_started'){const runtime=session?.payload?JSON.parse(session.payload).runtime:'dsh';if(['dsh','codex','claude','antigravity'].includes(runtime))this.emit(a.owner_id,runtime,`engine:${key}`,1,at);this.start(a.owner_id,key,at);
    const source=p.trigger?.source;
    if(p.trigger?.kind==='human'&&typeof source?.messageId==='string'){const initiator=one(this.ctx.db,"SELECT u.owner_id FROM messages m JOIN users u ON u.id=m.sender_user_id WHERE m.id=? AND m.sender_type='user'",source.messageId);if(initiator&&this.active(initiator.owner_id))this.starts.get(key)!.initiator=initiator.owner_id;}
    this.emit(a.owner_id,'agents_used',`agent:${e.root_agent_id}:${new Date(at).toISOString().slice(0,10)}`,1,at);}
  if(e.type==='message_delta'||e.type==='text_delta'||e.type==='message'&&p.role==='assistant')this.first(a.owner_id,key,at);
  if(e.type==='turn_end')this.finish(a.owner_id,key,String(p.status??p.stop_reason??'completed'),p.elapsed_ms??p.duration_ms,at);
  if(e.type==='tool_end')this.emit(a.owner_id,toolCategory(String(p.tool_name??p.name??'')),`tool:${event}`,1,at);
  if(e.type==='session_registered'&&['dsh','codex','claude','antigravity'].includes(p.runtime))this.emit(a.owner_id,p.runtime,`engine:${event}`,1,at);
  if(e.type==='model_selected')this.emit(a.owner_id,modelCategory(String(p.model??'')),`model:${event}`,1,at);
 }catch{/* Statistics cannot throw into Work persistence. */}}
 message(frame:{event_type:string;message_id?:string|null;data:Row;created_at?:string}){try{
  if(!this.ctx.usage?.anyEnabled())return;
  const p=frame.data;if(!frame.message_id)return;
  const m=one(this.ctx.db,'SELECT sender_type,sender_user_id,created_at,delivery_status,elapsed_ms FROM messages WHERE id=?',frame.message_id);if(!m)return;
  const at=frame.created_at?Date.parse(frame.created_at):Date.now();
  if(m.sender_type==='user'&&frame.event_type==='message.created'){
   const u=one(this.ctx.db,'SELECT id,owner_id,username FROM users WHERE id=?',m.sender_user_id);if(u&&!String(u.username).startsWith('agent:')&&this.active(u.owner_id)){
    const target=one(this.ctx.db,'SELECT 1 FROM relay_tasks WHERE message_id=? LIMIT 1',frame.message_id);
    if(target){this.emit(u.owner_id,'requests',`request:${frame.message_id}`,1,at);this.emit(u.owner_id,'request_started','request_started',1,at);}
   }return;
  }
  if(m.sender_type!=='agent')return;
  const user=one(this.ctx.db,'SELECT username FROM users WHERE id=?',m.sender_user_id);const id=String(user?.username??'').replace(/^agent:/,'');const a=this.agent(id);
  if(!a||a.work_mode!=='single_thread'||!this.active(a.owner_id))return;
  const key=`chat:${frame.message_id}`;
  if(frame.event_type==='message.created'&&m.delivery_status==='running'){this.start(a.owner_id,key,at);if(['dsh','codex','claude','antigravity'].includes(a.main_runtime))this.emit(a.owner_id,a.main_runtime,`engine:${key}`,1,at);if(a.default_model)this.emit(a.owner_id,modelCategory(a.default_model),`model:${key}`,1,at);this.emit(a.owner_id,'agents_used',`agent:${id}:${new Date(at).toISOString().slice(0,10)}`,1,at);}
  if(frame.event_type==='message.delta')this.first(a.owner_id,key,at);
  if(frame.event_type==='message.completed')this.finish(a.owner_id,key,String(m.delivery_status),m.elapsed_ms,at);
  if(frame.event_type==='tool_call.completed')this.emit(a.owner_id,toolCategory(String(p.tool_call?.name??'')),`tool:${key}:${p.tool_call?.id}`,1,at);
 }catch{/* Keep optional telemetry separate from publication. */}}
}
function toolCategory(name:string):UsageMetric {
 if(/^(read|write|edit|list_directory|file|glob|grep)(_|$)/.test(name))return 'files';
 if(/browser|web_search|web_fetch/.test(name))return 'browser';
 if(/cron|schedule/.test(name))return 'schedule';if(/memory|dream/.test(name))return 'memory';
 if(/skill/.test(name))return 'skills';if(/delegate|subagent|worker/.test(name))return 'delegation';return 'other';
}
function modelCategory(name:string):UsageMetric {if(/^(openai[:/]|gpt-|o[134]-)/i.test(name))return 'openai';if(/^(anthropic[:/]|claude)/i.test(name))return 'anthropic';if(/^(google[:/]|gemini)/i.test(name))return 'google';return 'custom';}
