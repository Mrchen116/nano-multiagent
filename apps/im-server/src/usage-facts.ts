import { workTerminalStatus } from './work-terminal.js';
import { executionFailureCategory } from '@nano/product-contracts';
import { normalizeUsageVersion, type UsageDaily, type UsageMetric } from '@nano/product-contracts/im-usage-http';
import { all, one, type ImContext, type Row } from './context.js';

type Meta={mode?:'personal'|'team';platform?:UsageDaily['platform'];version?:string};
type Grant={owner:string;generation:string};
type Execution={at:number;first:boolean;owner?:Grant;initiator?:Grant;meta:Meta};
/** Use the authenticated node's actual release, never an archive checksum or a user's model name. */
export function usageNodeMeta(ctx:ImContext,node:string|undefined):Meta {
 try {const row=node&&one(ctx.db,'SELECT release_json FROM node_installations WHERE node_id=?',node);const release=row?JSON.parse(row.release_json):undefined;
  const platform=String(release?.platform??'');return {version:normalizeUsageVersion(release?.version),platform:platform.includes('darwin')?'macos':platform.includes('win32')?'windows':platform.includes('linux')?'linux':'unknown'};
 }catch{return {};}
}
/** Project existing product facts to a fixed vocabulary before sending anything to the worker. */
export class UsageFacts {
 private starts=new Map<string,Execution>();
 private chatRuns=new Map<string,string>();
 constructor(private ctx:ImContext){}
 private agent(id:string){return one(this.ctx.db,'SELECT owner_id,node_id,work_mode,main_runtime,default_model,EXISTS(SELECT 1 FROM personal_agent_bindings b WHERE b.agent_id=p.agent_id) AS binding_id FROM agent_profiles p WHERE agent_id=?',id);}
 private meta(a:Row):Meta{return usageNodeMeta(this.ctx,a.node_id);}
 private grant(owner:string,at:number):Grant|undefined {return this.ctx.usage?.accepts(owner,at)?{owner,generation:this.ctx.usage.factState(owner).generation}:undefined;}
 private valid(g:Grant|undefined){return !!g&&this.ctx.usage?.factState(g.owner).enabled&&this.ctx.usage.factState(g.owner).generation===g.generation;}
 private emit(owner:string,metric:UsageMetric,key:string,value=1,at=Date.now(),meta:Meta={}) {this.ctx.usage?.metric(owner,metric,value,key,meta,at);}
 private initiator(messageId:unknown,conversation?:string):Grant|undefined {
  if(typeof messageId!=='string')return;
  const m=one(this.ctx.db,"SELECT u.owner_id,m.created_at,m.conversation_id FROM messages m JOIN users u ON u.id=m.sender_user_id WHERE m.id=? AND m.sender_type='user'",messageId);
  if(!m||conversation&&m.conversation_id!==conversation)return;return this.grant(m.owner_id,Date.parse(m.created_at));
 }
 private start(a:Row,key:string,at:number,initiator?:Grant){
  const owner=this.grant(a.owner_id,at);if(!owner&&!initiator)return;
  if(this.starts.size>=1000)this.starts.delete(this.starts.keys().next().value!);
  const meta=this.meta(a);this.starts.set(key,{at,first:false,owner,initiator,meta});
  if(owner){this.emit(owner.owner,'runs_started',`start:${key}`,1,at,meta);this.emit(owner.owner,'agents_used',`agent:${key.split(':').slice(0,2).join(':')}:${new Date(at).toISOString().slice(0,10)}`,1,at,meta);}
 }
 private first(key:string,at:number){const start=this.starts.get(key);if(!start||start.first||!this.valid(start.owner))return;start.first=true;
  this.emit(start.owner!.owner,'first_response_ms',`first:${key}`,Math.max(0,Math.min(86_400_000,at-start.at)),at,start.meta);
  this.emit(start.owner!.owner,'first_response_samples',`first-count:${key}`,1,at,start.meta);
 }
 private finish(key:string,status:string,elapsed:unknown,error:unknown,at:number){
  const start=this.starts.get(key);if(!start)return;
  const metric:UsageMetric=/cancel|abort|interrupt/.test(status)?'runs_cancelled':/fail|error/.test(status)?'runs_failed':'runs_completed';
  if(this.valid(start.owner)){
   const owner=start.owner!.owner;this.emit(owner,metric,`end:${key}`,1,at,start.meta);
   const duration=typeof elapsed==='number'?elapsed:key.startsWith('work:')?at-start.at:undefined;
   if(typeof duration==='number'&&Number.isFinite(duration)&&duration>=0){this.emit(owner,'duration_ms',`duration:${key}`,Math.min(86_400_000,Math.round(duration)),at,start.meta);this.emit(owner,'duration_samples',`duration-count:${key}`,1,at,start.meta);}
   if(metric==='runs_failed')this.emit(owner,errorCategory(error),`error:${key}`,1,at,start.meta);
  }
  if(metric==='runs_completed'&&this.valid(start.initiator))this.emit(start.initiator!.owner,'first_success','first_success',1,at,start.meta);
  this.starts.delete(key);
 }
 snapshot(id:string,created=false,createdAt=Date.now()){try{const a=this.agent(id);if(!a||!this.ctx.usage?.factState(a.owner_id).enabled)return;
  const rows=all(this.ctx.db,'SELECT EXISTS(SELECT 1 FROM personal_agent_bindings b WHERE b.agent_id=p.agent_id) AS personal FROM agent_profiles p WHERE owner_id=? AND is_stale=0',a.owner_id),meta=this.meta(a);
  this.ctx.usage.metric(a.owner_id,'agents_current',rows.filter(r=>!r.personal).length,undefined,meta,Date.now(),true);
  this.ctx.usage.metric(a.owner_id,'pa_current',rows.filter(r=>r.personal).length,undefined,meta,Date.now(),true);
  created=created&&!!this.grant(a.owner_id,createdAt);
  if(created&&!a.binding_id)this.emit(a.owner_id,'agents_created',`created:${id}`,1,Date.now(),meta);
  if(created)this.emit(a.owner_id,'assistant_ready','assistant_ready',1,Date.now(),meta);
 }catch{}}
 work(node:string,journal:string,e:Row){try{
  const starting=e.type==='turn_start'||e.type==='turn_started';
  const terminal=['turn_end','run_completed','run_failed','run_cancelled'].includes(e.type);
  if(!starting&&!terminal&&!['worker_state','message_sent','tool_end','model_selected'].includes(e.type))return;
  const at=e.observed_at?Date.parse(e.observed_at):Date.now();if(!Number.isFinite(at))return;
  const p=e.payload??{},key=`work:${e.root_agent_id}:${e.session_id}:${e.turn_id??p.turn_id??''}`;
  // Deltas never touch statistics. Reuse the start's grant and release for
  // high-frequency tool/model facts without querying the Agent or session.
  if(e.type==='message_sent')return this.first(key,at);
  if(e.type==='tool_end'||e.type==='model_selected'){
   const start=this.starts.get(key);
   if(!start?.owner||!this.valid(start.owner))return;
   const event=`${node}:${journal}:${e.seq}`;
   if(e.type==='tool_end')this.emit(start.owner.owner,toolCategory(String(p.tool_name??p.name??'')),`tool:${event}`,1,at,start.meta);
   else this.emit(start.owner.owner,modelCategory(String(p.model??'')),`model:${event}`,1,at,start.meta);
   return;
  }
  if(!this.ctx.usage?.anyEnabled())return;
  if(starting||e.type==='worker_state'){
   const session=one(this.ctx.db,'SELECT scope,payload FROM agent_work_sessions WHERE session_id=?',e.session_id);
   if(session?.scope==='worker'){
    if(e.type!=='worker_state')return;
    const workerKey=`worker:${e.session_id}`;
    if(p.status==='starting'){
     const a=this.agent(e.root_agent_id),owner=a&&this.grant(a.owner_id,at);
     if(a&&owner){if(this.starts.size>=1000)this.starts.delete(this.starts.keys().next().value!);this.starts.set(workerKey,{at,first:false,owner,meta:this.meta(a)});}
    }else if(['completed','failed','interrupted'].includes(p.status)){
     const start=this.starts.get(workerKey);
     if(start?.owner&&this.valid(start.owner))this.emit(start.owner.owner,'worker_runs',workerKey,1,at,start.meta);
     this.starts.delete(workerKey);
    }
    return;
   }
   if(!starting)return;
   const a=this.agent(e.root_agent_id);if(!a)return;
   this.start(a,key,at,p.trigger?.kind==='human'?this.initiator(p.trigger?.source?.messageId):undefined);
   const start=this.starts.get(key),runtime=session?.payload?JSON.parse(session.payload).runtime:a.main_runtime;
   if(start?.owner&&['dsh','codex','claude','antigravity'].includes(runtime))this.emit(a.owner_id,runtime,`engine:${key}`,1,at,start.meta);
  }
  if (terminal) {
   const meta=this.starts.get(key)?.meta;
   const status = workTerminalStatus(e.type, p);
   this.finish(key, status, p.elapsed_ms ?? p.duration_ms, p.error, at);
   // Inbox wakes are system inputs. Only a committed reply to a fully read DM
   // proves which humans received an answer, even when the owner opted out.
   if (status === 'completed' && e.turn_id) {
    const replies = all(this.ctx.db, `SELECT u.owner_id,m.created_at FROM direct_message_turns d
      JOIN messages m ON m.id=d.message_id JOIN users u ON u.id=m.sender_user_id
      WHERE d.session_id=? AND d.turn_id=? AND d.replied=1 AND m.sender_type='user'
        AND u.membership_status='active'`, e.session_id, e.turn_id);
    for (const reply of replies) {
     const grant = this.grant(reply.owner_id, Date.parse(reply.created_at));
     if (grant) this.emit(grant.owner, 'first_success', 'first_success', 1, at, meta ?? usageNodeMeta(this.ctx,node));
    }
   }
  }
 }catch{/* Optional statistics never throw into Work persistence. */}}
 /** Link an accepted single-thread response to its actual input without retaining message contents. */
 chatStart(agent:string,messageId:string,sourceMessageId?:string,run?:string){try{
  const a=this.agent(agent),m=one(this.ctx.db,'SELECT created_at,conversation_id FROM messages WHERE id=?',messageId);
  if(!sourceMessageId||!a||a.work_mode!=='single_thread'||!m)return;
  const messageKey=`chat:${agent}:${messageId}`,key=run?`chat:${agent}:${run}`:messageKey;
  if(this.chatRuns.size>=1000)this.chatRuns.delete(this.chatRuns.keys().next().value!);this.chatRuns.set(messageKey,key);
  const initiator=this.initiator(sourceMessageId,m.conversation_id),existing=this.starts.get(key);
  if(existing){if(initiator)existing.initiator=initiator;}else this.start(a,key,Date.parse(m.created_at),initiator);
  const meta=this.meta(a);if(['dsh','codex','claude','antigravity'].includes(a.main_runtime))this.emit(a.owner_id,a.main_runtime,`engine:${key}`,1,Date.parse(m.created_at),meta);if(a.default_model)this.emit(a.owner_id,modelCategory(a.default_model),`model:${key}`,1,Date.parse(m.created_at),meta);
 }catch{}}
 chatEnd(agent:string,message:string,outcome:string|undefined,category:string|undefined,elapsed:unknown){try{const key=this.chatRuns.get(`chat:${agent}:${message}`);if(!key||!outcome)return;this.finish(key,outcome,elapsed,category,Date.now());}catch{}}
 message(frame:{event_type:string;message_id?:string|null;data:Row;created_at?:string}){try{
  if(!this.ctx.usage?.anyEnabled()||!frame.message_id)return;const p=frame.data;
  const m=one(this.ctx.db,'SELECT sender_type,sender_user_id,conversation_id,created_at,delivery_status,elapsed_ms FROM messages WHERE id=?',frame.message_id);if(!m)return;
  const at=frame.created_at?Date.parse(frame.created_at):Date.now();
  if(m.sender_type==='user'&&frame.event_type==='message.created'){
   const u=one(this.ctx.db,'SELECT owner_id,username FROM users WHERE id=?',m.sender_user_id);if(!u||!this.grant(u.owner_id,Date.parse(m.created_at)))return;
   const target=one(this.ctx.db,'SELECT target_node_id FROM relay_tasks WHERE message_id=? LIMIT 1',frame.message_id);
   if(target){const meta=usageNodeMeta(this.ctx,target.target_node_id);this.emit(u.owner_id,'requests',`request:${frame.message_id}`,1,at,meta);this.emit(u.owner_id,'request_started','request_started',1,at,meta);}return;
  }
  if(m.sender_type!=='agent')return;
  const user=one(this.ctx.db,'SELECT username FROM users WHERE id=?',m.sender_user_id),id=String(user?.username??'').replace(/^agent:/,''),a=this.agent(id);
  if(!a||a.work_mode!=='single_thread')return;const key=this.chatRuns.get(`chat:${id}:${frame.message_id}`),meta=this.meta(a);if(!key)return;
  if(frame.event_type==='message.delta')this.first(key,at);
  if(frame.event_type==='tool_call.completed'&&this.valid(this.starts.get(key)?.owner))this.emit(a.owner_id,toolCategory(String(p.tool_call?.name??'')),`tool:${key}:${p.tool_call?.id}`,1,at,meta);
 }catch{/* Optional statistics never throw into message publication. */}}
}
function errorCategory(error:unknown):UsageMetric {return `error_${executionFailureCategory(error)}`;}
function toolCategory(name:string):UsageMetric {if(/^(read|write|edit|list_directory|file|glob|grep)(_|$)/.test(name))return 'files';if(/browser|web_search|web_fetch/.test(name))return 'browser';if(/cron|schedule/.test(name))return 'schedule';if(/memory|dream/.test(name))return 'memory';if(/skill/.test(name))return 'skills';if(/delegate|subagent|worker/.test(name))return 'delegation';return 'other';}
function modelCategory(name:string):UsageMetric {if(/^(openai[:/]|gpt-|o[134]-)/i.test(name))return 'openai';if(/^(anthropic[:/]|claude)/i.test(name))return 'anthropic';if(/^(google[:/]|gemini)/i.test(name))return 'google';return 'custom';}
