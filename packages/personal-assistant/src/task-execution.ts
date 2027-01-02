import { joinThreadTarget } from './tool-references.js';
import type { ControlIntent } from './session-controls.js';
import { randomUUID } from 'node:crypto';
import type { AgentConfiguration, RelayInput, RuntimePort, SessionBinding, TaskExecutionSnapshot, TaskResponsibility, TaskWaitInspection } from '@nano/product-contracts';
import type { ProtocolFrame } from '@nano/channels';
import { isDeepStrictEqual } from 'node:util';
import type { NodeParams, NodeReply } from '@nano/product-contracts/node-rpc';
import type { NodeStore, WorkCancelClaim, WorkStopClaim } from './store.js';

interface Options {
  authorityEpoch?:()=>number|undefined;
  nodeId:string;ownerId:string;agents:AgentConfiguration[];store:NodeStore;runtime:RuntimePort;
  relay:{request(type:string,payload:Record<string,unknown>):Promise<ProtocolFrame>};
  drain(sessionId:string):Promise<void>;
  context(binding:SessionBinding):Promise<{messages:{inputId:string;conversationId:string;content:{type:'text';text:string}[]}[];revoked:string[];unavailable?:boolean}>;
  reconcileManagedSchedules?:(agentId:string)=>Promise<unknown>;
}
/** Resolve current responsibility, waiting deadlines and authenticated stops. */
export class TaskExecution {
  private readonly nextEventCueExpiry=new Map<string, number | null>();
  private expiryTimer?: ReturnType<typeof setInterval>;
  private hostClock = false;
  private now: () => number = () => Date.now();
  constructor(private readonly options:Options) {
    const runtime=options.runtime,relay=options.relay;
    this.options={...options,runtime:{onNotification:runtime.onNotification.bind(runtime),request:(method,params)=>runtime.request(method,options.store.executionPayload(params))},
      relay:{request:(type,payload)=>relay.request(type,options.store.executionPayload(payload))}};
  }
  private binding(identity:{sessionId:string;agentId:string;ownerId:string}):SessionBinding {
    const binding=this.options.store.bindingForSession(identity.sessionId);
    if(!binding||binding.agentId!==identity.agentId||binding.ownerId!==identity.ownerId||binding.ownerId!==this.options.ownerId)throw new Error('Task execution identity mismatch');
    return binding;
  }
  private scope(binding:SessionBinding):string|undefined {
    return this.options.agents.find(a=>a.agentId===binding.agentId)?.mode==='global'?undefined:this.options.store.imConversation(binding.agentId,binding.conversationId);
  }
  /** Read current responsibility without starting work. */
  async snapshot(identity:{sessionId:string;agentId:string;ownerId:string}):Promise<TaskExecutionSnapshot> {
    if(!this.options.store.lifecycle.allowed(identity.agentId))return {kind:'quiescent',tasks:[],reason:'agent_disabled'};
    return this.options.store.lifecycle.run(identity.agentId,undefined,()=>this.snapshotAdmitted(identity));
  }
  private async snapshotAdmitted(identity:{sessionId:string;agentId:string;ownerId:string}):Promise<TaskExecutionSnapshot> {
    const binding=this.binding(identity),config=this.options.agents.find(a=>a.agentId===binding.agentId)!;
    const empty={tasks:[] as TaskResponsibility[]};
    if(!this.options.store.lifecycle.allowed(binding.agentId))return {kind:'quiescent',...empty,reason:'agent_disabled'};
    if(this.options.store.bindingFor(binding.agentId,binding.conversationId)?.sessionId!==binding.sessionId)return {kind:'quiescent',...empty,reason:'session_superseded'};
    if(config.features?.task_graph===false||config.toolAllowlist&&!config.toolAllowlist.includes('task_graph'))return {kind:'quiescent',...empty};
    if(this.options.store.recoveryStopped(binding.sessionId))return {kind:'unavailable',...empty,reason:'stop_pending'};
    const conversation=this.scope(binding);
    if(config.mode==='single_thread'&&!conversation)return {kind:'quiescent',...empty};
    try {
      const frame=await this.options.relay.request('task.execution.snapshot',{node_id:this.options.nodeId,agent_id:binding.agentId,conversation_id:conversation,request_id:randomUUID()});
      this.options.store.lifecycle.assert(binding.agentId);
      if(!frame.payload.ok)throw new Error('Task source unavailable');
      const items=(frame.payload.result as {items:TaskResponsibility[]}).items;
      const tasks:TaskResponsibility[]=items.map(item=>{
        const refs = this.options.store.toolReferences;
        const conversationRef = refs.conversationRef(binding.agentId, item.conversation.id);
        const threadRootRef = typeof item.thread_root_id === 'string' && item.thread_root_id
          ? refs.messageRef(binding.agentId, item.thread_root_id)
          : null;
        const deliveryTarget = joinThreadTarget(conversationRef, threadRootRef ?? undefined);
        const projectedWait = item.wait ? {
          ...item.wait,
          ...(typeof item.wait.asked_user_id === 'string' ? { asked_user_id: refs.userRef(binding.agentId, item.wait.asked_user_id) } : {}),
          ...(Array.isArray(item.wait.source_message_ids) ? {
            source_message_ids: item.wait.source_message_ids.map(msgId => typeof msgId === 'string' ? refs.messageRef(binding.agentId, msgId) : msgId),
          } : {}),
        } : undefined;
        return {
          graph_id:item.graph_id,node_id:item.node_id,title:item.title,status:item.status,
          revision:item.revision,updated_at:item.updated_at,conversation:{id:item.conversation.id},
          conversation_ref:conversationRef,
          thread_root_id:threadRootRef,
          delivery_target:deliveryTarget,
          relative_url:item.relative_url,
          ...(item.root_node_id?{root_node_id:item.root_node_id}:{}),
          ...(item.root_title?{root_title:item.root_title}:{}),
          ...(item.root_goal_summary!==undefined?{root_goal_summary:item.root_goal_summary}:{}),
          ...(item.parent_path?{parent_path:item.parent_path}:{}),
          ...(projectedWait?{wait:projectedWait}:{}),
          ...(item.resume_request?{resume_request:item.resume_request}:{}),
        };
      });
      let earliestExpiry: number | null = null;
      for (const t of tasks) {
        if (t.status !== 'waiting' || t.wait?.kind !== 'event_cue' || typeof t.wait.expires_at !== 'string') continue;
        const expMs = Date.parse(t.wait.expires_at);
        if (!Number.isFinite(expMs)) continue;
        const nextCheckMs = typeof t.wait.next_check_at === 'string' ? Date.parse(t.wait.next_check_at) : NaN;
        const effectiveAt = t.wait.schedule_id && Number.isFinite(nextCheckMs) ? Math.max(expMs, nextCheckMs) : expMs;
        if (earliestExpiry === null || effectiveAt < earliestExpiry) earliestExpiry = effectiveAt;
      }
      this.nextEventCueExpiry.set(binding.agentId, earliestExpiry);
      return {kind:'quiescent',tasks};
    } catch {return {kind:'unavailable',...empty,reason:'task_source_unavailable'};}
  }
  /** Verify new waits in the current session and existing waits in their trusted conversation. */
  async inspect(input:{agent_id:string;conversation_id:string;schedule_id:string;bound_session_id?:string}):Promise<TaskWaitInspection> {
    this.options.store.lifecycle.assert(input.agent_id);
    const config=this.options.agents.find(a=>a.agentId===input.agent_id);
    if(!config)throw new Error('Unknown task owner');
    const binding=this.options.store.bindingFor(config.agentId,config.mode==='global'?`global:${config.agentId}`:input.conversation_id);
    if(!binding || (config.mode!=='global' && this.options.store.imConversation(binding.agentId,binding.conversationId)!==input.conversation_id))return {valid:false,checked_at:new Date().toISOString(),reason_code:'owner_or_session_mismatch'};
    let sessionId = binding.sessionId;
    const original = input.bound_session_id;
    if (original && original !== sessionId) {
      const prior = this.options.store.bindingForSession(original);
      if (!prior || prior.agentId !== config.agentId || prior.ownerId !== this.options.ownerId ||
          binding.ownerId !== prior.ownerId) {
        return {valid:false,checked_at:new Date().toISOString(),reason_code:'owner_or_session_mismatch'};
      }
      // /new retains the old delivery conversation. Engine rotation retires the
      // binding and transfers its schedules to this conversation's replacement.
      if (config.mode !== 'global' && prior.conversationId !== `history:${original}`) {
        if (prior.conversationId !== binding.conversationId)
          return {valid:false,checked_at:new Date().toISOString(),reason_code:'owner_or_session_mismatch'};
        sessionId = original;
      }
    }
    const proof = await this.options.runtime.request('schedule.wait.inspect',{
      agentId:config.agentId, sessionId, scheduleId:input.schedule_id,
    });
    if (original && original !== sessionId && proof.session_id === sessionId && proof.owner_agent_id === config.agentId &&
        this.options.store.bindingFor(config.agentId,binding.conversationId)?.sessionId === sessionId) {
      return { ...proof, rebound_from_session_id: original };
    }
    return proof;
  }
  /** Fence, drain, and atomically pause the host-attested human stop scope. */
  async stop(binding:SessionBinding,input:RelayInput):Promise<{wasRunning:boolean;paused:number}> {
    input=this.options.store.admitInput(input);
    return this.options.store.lifecycle.run(binding.agentId,input.lifecycle_revision,()=>this.stopAdmitted(binding,input));
  }
  private async stopAdmitted(binding:SessionBinding,input:RelayInput):Promise<{wasRunning:boolean;paused:number}> {
    const config=this.options.agents.find(a=>a.agentId===binding.agentId);
    const taskGraphDisabled=config?.features?.task_graph===false||!!(config?.toolAllowlist&&!config.toolAllowlist.includes('task_graph'));
    const id=`task-stop:${binding.agentId}:${input.message.id}`;
    const intent:ControlIntent=this.options.store.control(id)??{id,binding,input,action:'task-stop',argument:''};
    intent.stoppedAt??=new Date().toISOString();
    this.options.store.saveControl(intent);
    if(intent.text)return JSON.parse(intent.text);
    await this.options.runtime.request('task.execution.block',{sessionId:binding.sessionId,blocked:true});
    await this.options.runtime.request('session.ensure',(({conversationId,...value})=>value)(binding));
    const cancelled=await this.options.runtime.request('session.cancel',{sessionId:binding.sessionId,stoppedAt:intent.stoppedAt});
    const paused=await this.pause(binding,taskGraphDisabled,{request_key:id,control_message_id:input.message.id});
    const result={...cancelled,paused};
    intent.text=JSON.stringify(result);intent.delivered=true;this.options.store.saveControl(intent);
    await this.options.runtime.request('task.execution.block',{sessionId:binding.sessionId,blocked:false});
    return result;
  }
  private async pause(binding:SessionBinding,disabled:boolean,credential:Record<string,unknown>):Promise<number> {
    await this.options.drain(binding.sessionId);
    if(disabled)return 0;
    const frame=await this.options.relay.request('task.execution.pause',{
      node_id:this.options.nodeId,agent_id:binding.agentId,conversation_id:this.scope(binding),request_id:randomUUID(),...credential,
    });
    if(!frame.payload.ok)throw new Error('Stop is pending until Task state can be confirmed');
    const result=frame.payload.result as {paused:number;offline_unmirrored?:boolean};
    if(!result.offline_unmirrored) {
      // Keep the stop fence until the authenticated control is durable.
      const prepared=await this.options.context(binding);
      if(prepared.unavailable)throw new Error('Task context synchronization unavailable');
      await this.options.runtime.request('task.context.passive',{sessionId:binding.sessionId,agentId:binding.agentId,...prepared});
    }
    return Number(result.paused);
  }

  /** Interrupt one exact main turn. A lost reply never becomes a broad recovery stop.
   *
   * Args:
   *   request: Authenticated node command with a frozen Work target and execution generation.
   * Returns:
   *   The recorded terminal outcome, or pending if the runtime may have accepted the claim.
   */
  async interruptTurn(request:NodeParams<'agent.work.interrupt_turn'>):Promise<NodeReply<'agent.work.interrupt_turn'>> {
    const {store,agents,runtime,authorityEpoch}=this.options;
    const {agent_id,session_id,turn_id,owner_id,lifecycle_revision,node_epoch,operation_id,check_only}=request;
    const binding=store.bindingFor(agent_id,'global:'+agent_id);
    if (!operation_id || !turn_id || !session_id || !agent_id || !owner_id || !node_epoch || !lifecycle_revision ||
        binding?.sessionId!==session_id || binding.ownerId!==owner_id || owner_id!==this.options.ownerId ||
        authorityEpoch?.()!==node_epoch || !store.lifecycle.allowed(agent_id,lifecycle_revision) ||
        !agents.some(a=>a.agentId===agent_id && a.mode==='global')) return {status:'stale'};

    // The normal work_stop_claims table restores pause fences after a restart.
    // These append-only receipts must never participate in that recovery path.
    const claim='interrupt-turn:claim:'+operation_id, receipt='interrupt-turn:result:'+operation_id;
    const target=JSON.stringify([agent_id,session_id,turn_id,owner_id,lifecycle_revision,node_epoch]);
    const previous=store.command(claim);
    if (previous && previous!==target) return {status:'stale'};
    const saved=store.command(receipt);
    if (saved) return JSON.parse(saved);
    if (previous || check_only) return {status:'pending'};
    store.saveCommand(claim,target);
    try {
      const result=await store.lifecycle.run(agent_id,lifecycle_revision,()=>runtime.request('session.interruptTurn',{
        sessionId:session_id,agentId:agent_id,turnId:turn_id,ownerId:owner_id,nodeEpoch:node_epoch,
        operationId:operation_id,lifecycle_revision,
      }));
      // A pending outcome keeps the one-shot claim but is not a terminal receipt.
      if (result.status!=='pending') store.saveCommand(receipt,JSON.stringify(result));
      return result;
    } catch (error) {
      if (error instanceof Error && /unsupported|method not found/i.test(error.message)) {
        store.saveCommand(receipt,JSON.stringify({status:'unavailable'}));
        return {status:'unavailable'};
      }
      return {status:'pending'};
    }
  }

  private readonly activeStops=new Map<string,Promise<NodeReply<'agent.work.stop'>>>();
  private readonly activeCancels=new Map<string,Promise<NodeReply<'agent.work.cancel'>>>();
  /** Interrupt any running main turn for an owned Global Agent with durable claim + scoped stop fence. */
  async cancelActiveWork(request:NodeParams<'agent.work.cancel'>):Promise<NodeReply<'agent.work.cancel'>> {
    const {agent_id,owner_id,lifecycle_revision,operation_id,node_epoch,session_id,turn_id,check_only}=request;
    const {store,agents,authorityEpoch}=this.options;
    const binding=store.bindingFor(agent_id,'global:'+agent_id);
    const config=agents.find(a=>a.agentId===agent_id);
    if(config?.mode!=='global'||!binding||binding.ownerId!==owner_id||
       owner_id!==this.options.ownerId||!store.lifecycle.allowed(agent_id,lifecycle_revision))
      return {status:'stale'};
    if(node_epoch!==undefined&&authorityEpoch&&authorityEpoch()!==node_epoch)return {status:'stale'};
    if(session_id&&session_id!==binding.sessionId)return {status:'stale'};
    const target={kind:'active_turn' as const,node_epoch:node_epoch??authorityEpoch?.()??0,session_id:session_id??null,turn_id:turn_id??null};
    const existing=store.workStop(operation_id);
    if(existing) {
      if(existing.kind!=='active_turn'||existing.agent_id!==agent_id||existing.lifecycle_revision!==lifecycle_revision||
         !isDeepStrictEqual(existing.target,target))
        return {status:'stale'};
      if(existing.paused!==undefined)return {status:'stopped',paused:existing.paused};
    }
    const inFlight=this.activeCancels.get(operation_id);
    if(inFlight)return inFlight;
    if(check_only&&!existing)return {status:'pending'};
    const task=store.lifecycle.run(agent_id,lifecycle_revision,()=>this.finishWorkCancel(binding,config,request,target,existing?.kind==='active_turn'?existing:undefined));
    this.activeCancels.set(operation_id,task);
    try{return await task;}finally{this.activeCancels.delete(operation_id);}
  }
  private async finishWorkCancel(
    binding:SessionBinding,
    config:AgentConfiguration,
    request:NodeParams<'agent.work.cancel'>,
    target:WorkCancelClaim['target'],
    claim?:WorkCancelClaim,
  ):Promise<NodeReply<'agent.work.cancel'>> {
    const {runtime,store}=this.options;
    const {sessionId,agentId}=binding;
    const {operation_id:operationId,lifecycle_revision,owner_id}=request;
    if(!claim) {
      const stoppedAt=new Date(this.now()).toISOString();
      await runtime.request('task.execution.block',{sessionId,blocked:true,workOperationId:operationId});
      let cancelled:{wasRunning:boolean};
      try {
        cancelled=await runtime.request('session.cancel',{sessionId,stoppedAt,
          ...(target.turn_id?{expectedTurnId:target.turn_id}:{})});
      } catch(error) {
        await runtime.request('task.execution.block',{sessionId,blocked:false,workOperationId:operationId}).catch(()=>{});
        throw error;
      }
      if(!cancelled.wasRunning) {
        await runtime.request('task.execution.block',{sessionId,blocked:false,workOperationId:operationId}).catch(()=>{});
        return {status:'idle',paused:0};
      }
      store.lifecycle.assert(agentId,lifecycle_revision);
      claim={kind:'active_turn',agent_id:agentId,owner_id,lifecycle_revision,operation_id:operationId,node_epoch:target.node_epoch,session_id:sessionId,target,stoppedAt};
      store.saveWorkStop(claim);
    } else {
      await runtime.request('task.execution.block',{sessionId,blocked:true,workOperationId:operationId});
    }
    const disabled=config.features?.task_graph===false||!!(config.toolAllowlist&&!config.toolAllowlist.includes('task_graph'));
    claim.paused=await this.pause(binding,disabled,{lifecycle_revision,work_stop:{operation_id:operationId,target:claim.target,claimed:true}});
    await runtime.request('task.execution.block',{sessionId,blocked:false,workOperationId:operationId});
    store.lifecycle.assert(agentId,lifecycle_revision);
    store.saveWorkStop(claim);
    return {status:'stopped',paused:claim.paused};
  }
  /** Match the current authorized main session and resume only claims already held by this node. */
  async stopWork(request:NodeParams<'agent.work.stop'>):Promise<NodeReply<'agent.work.stop'>> {
    const {agent_id,owner_id,lifecycle_revision,target,operation_id}=request;
    const {store,agents,authorityEpoch}=this.options;
    const binding=store.bindingFor(agent_id,'global:'+agent_id);
    const config=agents.find(a=>a.agentId===agent_id);
    if(config?.mode!=='global'||!binding||binding.sessionId!==target.session_id||binding.ownerId!==owner_id||
       owner_id!==this.options.ownerId||authorityEpoch?.()!==target.node_epoch||!store.lifecycle.allowed(agent_id,lifecycle_revision))
      return {status:'stale'};
    const claim=store.workStop(operation_id);
    if(claim&&(claim.kind==='active_turn'||!isDeepStrictEqual(claim.target,target)||claim.agent_id!==agent_id||claim.lifecycle_revision!==lifecycle_revision))
      return {status:'stale'};
    const active=this.activeStops.get(operation_id);
    if(active)return active;
    if(claim?.paused!==undefined)return {status:'stopped',paused:claim.paused};
    if(request.check_only&&!claim)return {status:'pending'};
    const task=store.lifecycle.run(agent_id,lifecycle_revision,()=>this.finishWorkStop(binding,config,request,claim));
    this.activeStops.set(operation_id,task);
    try{return await task;}finally{this.activeStops.delete(operation_id);}
  }
  private async finishWorkStop(binding:SessionBinding,config:AgentConfiguration,request:NodeParams<'agent.work.stop'>,claim?:Exclude<WorkStopClaim,WorkCancelClaim>):Promise<NodeReply<'agent.work.stop'>> {
    const {runtime,store}=this.options;
    const {sessionId,agentId}=binding;
    const {target,operation_id:operationId,lifecycle_revision}=request;
    if(!claim) {
      const stoppedAt=new Date(this.now()).toISOString();
      const result=await runtime.request('session.cancelRetry',{sessionId,agentId,target,operationId,stoppedAt,lifecycle_revision});
      if(!result.claimed)return {status:'stale'};
      store.lifecycle.assert(agentId,lifecycle_revision);
      claim={...request,stoppedAt};
      store.saveWorkStop(claim);
    }
    if(!claim.settled) {
      await runtime.request('session.settleRetryStop',{sessionId,operationId});
      store.lifecycle.assert(agentId,lifecycle_revision);
      claim.settled=true;
      store.saveWorkStop(claim);
    }
    const disabled=config.features?.task_graph===false||!!(config.toolAllowlist&&!config.toolAllowlist.includes('task_graph'));
    claim.paused=await this.pause(binding,disabled,{work_stop:{operation_id:operationId,target,claimed:true}});
    await runtime.request('task.execution.block',{sessionId,blocked:false,workOperationId:operationId});
    store.lifecycle.assert(agentId,lifecycle_revision);
    store.saveWorkStop(claim);
    return {status:'stopped',paused:claim.paused};
  }
  /** Restore pending stop fences before any runtime session is recovered. */
  async recoverStops(agentIds?:string[]):Promise<void> {
    for(const claim of this.options.store.workStops(true)) {
      if(agentIds&&!agentIds.includes(claim.agent_id))continue;
      if(claim.kind==='active_turn') {
        await this.cancelActiveWork({
          agent_id:claim.agent_id,
          owner_id:claim.owner_id,
          lifecycle_revision:claim.lifecycle_revision,
          operation_id:claim.operation_id,
          node_epoch:claim.node_epoch,
          ...(claim.target.session_id?{session_id:claim.target.session_id}:{}),
          ...(claim.target.turn_id?{turn_id:claim.target.turn_id}:{}),
          check_only:true,
        });
      } else {
        await this.stopWork({...claim,check_only:true});
      }
    }
    const intents=agentIds ? agentIds.flatMap(id=>this.options.store.pendingControls(id)) : this.options.store.pendingControls();
    for(const intent of intents)
      if(this.options.store.lifecycle.allowed(intent.binding.agentId,intent.input.lifecycle_revision??1)&&intent.action==='task-stop'&&!intent.text)
        await this.stop(intent.binding,intent.input);
  }
  /** Switch expiry sweeps to an isolated logical clock; disables wall-clock polling. */
  useClock(now: () => number): void {
    this.now = now;
    this.hostClock = true;
    if (this.expiryTimer) {
      clearInterval(this.expiryTimer);
      this.expiryTimer = undefined;
    }
  }
  /** Start periodic wall-clock expiry sweeps for due event_cue waiting nodes. */
  startExpiryWatcher(onError?: (error: unknown) => void): void {
    if (this.expiryTimer || this.hostClock) return;
    this.expiryTimer = setInterval(() => {
      void this.expireDueEventCues().catch(err => onError?.(err));
    }, 60_000);
    this.expiryTimer.unref();
  }
  /** Stop periodic expiry sweeps. */
  stopExpiryWatcher(): void {
    if (this.expiryTimer) {
      clearInterval(this.expiryTimer);
      this.expiryTimer = undefined;
    }
  }
  /** Deterministically close expired event_cue waiting nodes across all enabled task_graph Agents. */
  async expireDueEventCues(nowMs = this.now()): Promise<number> {
    const nowIso = new Date(nowMs).toISOString();
    let totalExpired = 0;
    for (const config of this.options.agents) {
      if (!this.options.store.lifecycle.allowed(config.agentId)) continue;
      if (config.features?.task_graph === false || (config.toolAllowlist && !config.toolAllowlist.includes('task_graph'))) continue;
      const nextExpiry = this.nextEventCueExpiry.get(config.agentId);
      // When known to have no expiring event_cue (null) or expiry is still in the future, skip RPC.
      if (nextExpiry === null || (typeof nextExpiry === 'number' && nowMs < nextExpiry)) continue;
      try {
        const frame = await this.options.relay.request('task.execution.expire_waiting', {
          node_id: this.options.nodeId,
          agent_id: config.agentId,
          now_iso: nowIso,
          request_id: randomUUID(),
        });
        if (!frame.payload.ok) continue;
        const result = frame.payload.result as { expired_count?: number; next_expiry_at?: string | null } | undefined;
        const count = Number(result?.expired_count ?? 0);
        totalExpired += count;
        const nextMs = typeof result?.next_expiry_at === 'string' ? Date.parse(result.next_expiry_at) : NaN;
        if (count > 0) {
          await this.changed(config.agentId);
        }
        this.nextEventCueExpiry.set(config.agentId, Number.isFinite(nextMs) ? nextMs : null);
      } catch { /* Retry on next sweep or after task mutation. */ }
    }
    return totalExpired;
  }
  /** Invalidate current work without creating or activating a session. */
  async changed(agentId:string):Promise<void> {
    this.nextEventCueExpiry.delete(agentId);
    if(!this.options.store.lifecycle.allowed(agentId))return;
    await this.options.store.lifecycle.run(agentId,undefined,()=>this.options.runtime.request('task.execution.changed',{agentId}));
    if (this.options.reconcileManagedSchedules) {
      await this.options.reconcileManagedSchedules(agentId).catch(() => {});
    }
  }
}
