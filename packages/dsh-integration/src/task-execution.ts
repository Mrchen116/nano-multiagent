import {randomUUID} from 'node:crypto';
import type {Context} from '@deepseek-ai/cordis';
import type {Agent} from '@deepseek-ai/dsh-agent';
import {freezeMessage,MessageId,type UserMessage} from '@deepseek-ai/dsh-llm';
import type {TaskExecutionSnapshot,TaskWait} from '@nano/product-contracts';
import type {AgentConfiguration,SessionBinding} from './index.js';
import {isHumanSource,isPrincipalSource,isRestartContinuation} from './input-source.js';
import type {RpcPeer} from './rpc.js';
import {scheduleEvidence} from './schedule-evidence.js';
import {subagentRecoveryChannel} from './subagent-recovery.js';

const channel=(m:UserMessage)=>m.source.kind==='nano-system'?m.source.channel:undefined;
const externalWake=(m:UserMessage)=>isPrincipalSource(m.source)||m.source.kind==='user'||m.source.kind==='schedule'||
  m.source.kind==='nano-system'&&!isRestartContinuation(m.source)&&!['task-human-control','task-context','task-reminder','task-recovery','task-context-limitation','schedule-change','revalidation','personal-state','external_event','event-source-diagnostic',subagentRecoveryChannel].includes(m.source.channel);
const freshWake=(message:UserMessage,stoppedAt:number|undefined)=>{const admittedAt=(message.source as {admittedAt?:number}).admittedAt;return externalWake(message)&&typeof admittedAt==='number'&&admittedAt>(stoppedAt??Infinity);};

const WAITING_REFRESH_MESSAGE_GAP = 40;
const MAX_RECOVERY_TASKS = 20;

function isCompactionBoundary(ev: { type: string; data?: unknown }): boolean {
  if (ev.type === 'compaction/summary') return true;
  if (ev.type === 'user/message') {
    const data = ev.data as { source?: { kind?: string } } | undefined;
    return data?.source?.kind === 'compact-checkpoint';
  }
  return false;
}

function localCalendarDay(ms: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

function projectWaitFields(wait: TaskWait) {
  return {
    reason: wait.reason,
    ...(wait.kind ? { kind: wait.kind } : {}),
    ...(wait.condition ? { condition: wait.condition } : {}),
    ...(wait.expires_at ? { expires_at: wait.expires_at } : {}),
    ...(wait.source_message_ids?.length ? { source_message_ids: wait.source_message_ids } : {}),
    ...(wait.schedule_id ? { schedule_id: wait.schedule_id, next_check_at: wait.next_check_at } : {}),
    ...(wait.asked_user_id ? { asked_user_id: wait.asked_user_id } : {}),
  };
}

interface State {
  dirty:boolean;stoppedAt?:number;
  blocked:boolean;workOperationId?:string;contextUnavailable?:boolean;shown?:TaskExecutionSnapshot;
  unavailableInputs?:{inputId:string;conversationId:string}[];
  recoveredCheckpointSeq?:number;
  eventDays:Map<number,string>;
}
type Task=TaskExecutionSnapshot['tasks'][number];
const taskId=(task:{graph_id:string;node_id:string})=>`${task.graph_id}/${task.node_id}`;

/** Revalidate Task state at native execution boundaries without starting new turns. */
export class TaskExecutionDriver {
  /** Record the current step's source authority without reviving uncertain automatic work. */
  contextAvailability(agent:Agent,available:boolean,inputs:{inputId:string;conversationId:string}[]=[]):void {
    const state=this.state(agent.id);state.contextUnavailable=!available;state.unavailableInputs=inputs;
  }
  private readonly states=new Map<string,State>();
  constructor(private readonly ctx:Context,private readonly options:{peer:RpcPeer;bindings:Map<string,SessionBinding>;configuration:(agent:Agent)=>AgentConfiguration|undefined;lifecycleRevision?:(agentId:string)=>number;allowed?:(agentId:string)=>boolean;clockNow?:()=>number;timeZone?:()=>string}) {
    ctx.on('session/event',(session,event)=>{
      const binding=options.bindings.get(session.id);if(!binding)return;
      const state=this.state(session.id);
      if (event.type === 'user/message' || event.type === 'tool/result') {
        const nowMs = this.options.clockNow?.() ?? Date.now();
        const tz = this.options.timeZone?.() ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
        state.eventDays.set(event.seq, localCalendarDay(nowMs, tz));
        if (state.eventDays.size > 512) {
          const oldest = state.eventDays.keys().next().value;
          if (oldest !== undefined) state.eventDays.delete(oldest);
        }
      }
    });
    ctx.on('tools/pre-execute',async(exec,next)=>{
      if(exec.name==='task_graph'&&exec.agent&&options.bindings.has(exec.agent.id)){
        const state=this.state(exec.agent.id);
        if(state.contextUnavailable||(await this.snapshot(exec.agent)).kind==='unavailable')return {kind:'deny',reason:'Current Task facts or source permissions are unavailable; revalidate before using Task tools.'};
      }
      return next();
    },{prepend:true});
    ctx.on('agent/disposed',({agent})=>{
      if(!this.states.get(agent.id)?.workOperationId)this.states.delete(agent.id);
    });
    ctx.on('agent/pre-step',async({agent,messages,signal},next)=>{
      if(!options.bindings.has(agent.id))return next();
      const state=this.state(agent.id);
      if(state.blocked||state.workOperationId){this.restore(agent,messages);return {kind:'reject'};}
      if(state.stoppedAt!==undefined&&messages.some(message=>freshWake(message,state.stoppedAt)))state.stoppedAt=undefined;
      if(!this.enabled(agent)&&!state.contextUnavailable)return next();
      if(!messages.length&&!state.dirty&&!state.contextUnavailable)return next();
      // Clear before awaiting so a racing invalidation survives to the next boundary.
      state.dirty=false;
      const snapshot=await this.snapshot(agent);
      if(state.blocked||state.workOperationId){this.restore(agent,messages);return {kind:'reject'};}
      signal.throwIfAborted();
      if(snapshot.kind==='unavailable'){
        const limitation=this.limitation(agent,state,snapshot);
        if(limitation)messages.push(this.message(agent,limitation,'task-context-limitation'));
        return next();
      }
      state.shown=snapshot;
      const nowIso=new Date(this.options.clockNow?.()??Date.now()).toISOString();
      const ids=new Set<string>(messages.filter(message=>message.source.kind==='schedule').map(message=>message.id));
      const checks=ids.size?scheduleEvidence(agent.session.snapshotEvents()).filter(item=>ids.has(item.messageId)).flatMap(item=>snapshot.tasks
        .filter(task=>task.status==='waiting'&&task.wait?.schedule_id&&task.wait.schedule_id===item.scheduleId&&task.wait.session_id===agent.id)
        .map(task=>({graph_id:task.graph_id,node_id:task.node_id,schedule_id:item.scheduleId,occurrence_id:item.messageId,planned_check_at:item.scheduledAt??task.wait!.next_check_at,checked_at:nowIso}))):[];
      if(checks.length) {
        this.markCurrentCheckpointHandled(agent, state);
        messages.push(this.message(agent,this.schedulePrompt(agent,snapshot,checks),'task-reminder'));
      } else if (messages.length) {
        const recovery = this.detectRecovery(agent, state, snapshot, messages);
        if (recovery) messages.push(this.message(agent, this.recoveryPrompt(agent, recovery.trigger, recovery.tasks), 'task-recovery'));
      }
      return next();
    },{prepend:true});
  }
  private state(id:string):State {
    let state=this.states.get(id);
    if(!state){state={dirty:true,blocked:false,eventDays:new Map()};this.states.set(id,state);}return state;
  }
  private enabled(agent:Agent):boolean {
    const config=this.options.configuration(agent);
    return !!config&&this.options.allowed?.(config.agentId)!==false&&config.features?.task_graph!==false&&(!config.toolAllowlist||config.toolAllowlist.includes('task_graph'));
  }
  private identity(agent:Agent){const binding=this.options.bindings.get(agent.id)!;return {sessionId:agent.id,agentId:binding.agentId,ownerId:binding.ownerId};}
  private async snapshot(agent:Agent):Promise<TaskExecutionSnapshot> {
    if(agent.status==='running'&&this.state(agent.id).contextUnavailable)return {kind:'unavailable',tasks:[],reason:'task_context_sync_unavailable'};
    try{return await this.options.peer.request('product.task_execution.snapshot',this.identity(agent)) as TaskExecutionSnapshot;}
    catch{return {kind:'unavailable',tasks:[],reason:'task_source_unavailable'};}
  }
  /** Explain only known affected work; native visible evidence owns repetition. */
  private limitation(agent:Agent,state:State,snapshot:TaskExecutionSnapshot):string|undefined {
    const tasks=snapshot.tasks.length?snapshot.tasks:state.shown?.tasks??[];
    const task_refs=tasks.filter(task=>task.status==='doing'||task.status==='waiting').map(({graph_id,node_id})=>({graph_id,node_id})).sort((a,b)=>taskId(a).localeCompare(taskId(b)));
    const input_refs=(state.unavailableInputs??[]).map(({inputId,conversationId})=>({input_id:inputId,conversation_id:conversationId})).sort((a,b)=>a.input_id.localeCompare(b.input_id));
    if(!task_refs.length&&!input_refs.length)return;
    const text='Verification is unavailable for the Task references or queued Task inputs listed below. Recheck their current facts and access before acting on them; queued input content has not been delivered. This does not complete or pause a Task. Independently authorized work can continue.\n'
      +JSON.stringify({reason_code:snapshot.reason??'task_source_unavailable',task_refs,input_refs});
    const events=agent.session.snapshotEvents(),visible=new Set(agent.session.surface.nodes);
    const calls=new Map(events.filter(event=>event.type==='tool/call').map(event=>[event.data.callId,event.data.name]));
    for(const event of events.toReversed()){
      if(!visible.has(event.seq))continue;
      if(event.type==='tool/result'&&!event.data.message.isError&&calls.get(event.data.message.toolCallId)==='task_graph')break;
      if(event.type!=='user/message'||event.data.source.kind!=='nano-system')continue;
      if(['task-context','task-reminder'].includes(event.data.source.channel))break;
      if(event.data.source.channel==='task-context-limitation')return event.data.content.some(block=>block.type==='text'&&block.text===text)?undefined:text;
    }
    return text;
  }
  private schedulePrompt(agent:Agent,snapshot:TaskExecutionSnapshot,checks:{graph_id:string;node_id:string;schedule_id:string;occurrence_id:string;planned_check_at?:string|null;checked_at:string}[]):string {
    const closing=this.options.configuration(agent)?.mode==='global'
      ? "Deliver meaningful results or a new blocker with send_message to the Task's delivery_target (within its fixed conversation, including any associated thread; if unbound, stay in the active thread of that same conversation when the user is speaking there). Skip confirmed feedback and unchanged routine progress. End with a brief non-empty private closing note."
      : "Deliver meaningful results or a new blocker within the Task's fixed conversation: when delivery_target includes a thread (<chat>:<root>), deliver with send_message(target=delivery_target) and end with NO_REPLY; otherwise deliver to the current conversation (or stay in the active thread). Skip confirmed feedback and unchanged routine progress. Use NO_REPLY only when the SingleThread delivery protocol requires silence.";
    const tasks=snapshot.tasks.map(task=>{
      const conversationId = task.conversation_ref ?? task.conversation.id;
      const deliveryTarget = task.delivery_target ?? (task.thread_root_id ? `${conversationId}:${task.thread_root_id}` : conversationId);
      return {
        graph_id:task.graph_id,node_id:task.node_id,title:task.title,status:task.status,
        ...(task.root_node_id?{root_node_id:task.root_node_id}:{}),
        ...(task.root_title?{root_title:task.root_title}:{}),
        ...(task.root_goal_summary?{root_goal_summary:task.root_goal_summary}:{}),
        ...(task.parent_path?.length?{parent_path:task.parent_path}:{}),
        conversation_id:conversationId,
        ...(task.thread_root_id?{thread_root_id:task.thread_root_id}:{}),
        delivery_target:deliveryTarget,
        relative_url:task.relative_url,
        ...(task.wait?{wait:projectWaitFields(task.wait)}:{}),
      };
    });
    const context={tasks,checks};
    return [
      "This scheduled check concerns the Tasks listed in checks. Read current Task state, Inbox, and external facts (including original/revised source_message_ids via read_messages when present) first—completion, cancellation, or changes may already have happened. Judge Wait / Observe / Act / Satisfied / Invalidated, keep each Task's root North Star goal in view, retire one-off tasks only after confirmed delivery, update or close Tasks that are already resolved or cancelled without sending redundant nudges (leaving waiting automatically cleans up task-managed schedules), or reschedule in place via task_graph (wait.schedule) if timed waiting is still needed. This timer grants no new human consent and cannot reopen paused, backlog, closed, done or in_review Tasks.",
      'Current Task context:',JSON.stringify(context),closing,
    ].join('\n\n');
  }
  private markCurrentCheckpointHandled(agent: Agent, state: State): void {
    const visible = new Set(agent.session.surface.nodes);
    const events = agent.session.snapshotEvents();
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i]!;
      if (!visible.has(ev.seq)) continue;
      if (isCompactionBoundary(ev)) {
        state.recoveredCheckpointSeq = ev.seq;
        return;
      }
    }
  }
  private detectRecovery(
    agent: Agent,
    state: State,
    snapshot: TaskExecutionSnapshot,
    ordinary: readonly UserMessage[],
  ): { trigger: 'post-compaction' | 'waiting-refresh'; tasks: Task[] } | undefined {
    const activeTasks = snapshot.tasks.filter(task => task.status === 'doing' || task.status === 'waiting');
    const visible = new Set(agent.session.surface.nodes);
    const events = agent.session.snapshotEvents();
    const calls = new Map<string, string>();
    for (const ev of events) {
      if (ev.type === 'tool/call') calls.set(ev.data.callId, ev.data.name);
    }
    let cpIndex = -1;
    let cpSeq = -1;
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i]!;
      if (!visible.has(ev.seq)) continue;
      if (isCompactionBoundary(ev)) {
        cpIndex = i;
        cpSeq = ev.seq;
        break;
      }
    }
    // Trigger 1: strictly first model step after compact-checkpoint.
    if (cpIndex >= 0 && state.recoveredCheckpointSeq !== cpSeq) {
      let hasAssistantOrTaskNoticeAfterCp = false;
      for (let i = cpIndex + 1; i < events.length; i++) {
        const ev = events[i]!;
        if (!visible.has(ev.seq)) continue;
        if (ev.type === 'assistant/message') { hasAssistantOrTaskNoticeAfterCp = true; break; }
        if (ev.type === 'user/message' && ev.data.source.kind === 'nano-system' && ['task-recovery', 'task-reminder'].includes(ev.data.source.channel)) {
          hasAssistantOrTaskNoticeAfterCp = true;
          break;
        }
      }
      state.recoveredCheckpointSeq = cpSeq;
      if (!hasAssistantOrTaskNoticeAfterCp && activeTasks.length > 0) {
        return { trigger: 'post-compaction', tasks: activeTasks.slice(0, MAX_RECOVERY_TASKS) };
      }
    }
    // Trigger 2: long same-window anti-drift refresh for unscheduled waiting tasks.
    const unscheduledWaiting = activeTasks.filter(task => task.status === 'waiting' && !task.wait?.schedule_id);
    if (!unscheduledWaiting.length) return undefined;
    const cfg = this.options.configuration(agent);
    const isGlobal = cfg?.mode === 'global';
    const eligibleWake = ordinary.some(m => isGlobal
      ? m.source.kind === 'nano-system' && (m.source.channel === 'inbox' || m.source.channel === 'external_event')
      : (cfg?.personal ? isHumanSource(m.source) : isPrincipalSource(m.source)));
    if (!eligibleWake) return undefined;
    let lastAnchorIndex = -1;
    let lastAnchorSeq = -1;
    let lastAnchorTime = 0;
    for (let i = events.length - 1; i > cpIndex; i--) {
      const ev = events[i]!;
      if (!visible.has(ev.seq)) continue;
      const isTaskNotice = ev.type === 'user/message' && ev.data.source.kind === 'nano-system'
        && ['task-recovery', 'task-reminder'].includes(ev.data.source.channel);
      const isTaskToolResult = ev.type === 'tool/result' && !ev.data.message.isError && calls.get(ev.data.message.toolCallId) === 'task_graph';
      if (isTaskNotice || isTaskToolResult) {
        lastAnchorIndex = i;
        lastAnchorSeq = ev.seq;
        lastAnchorTime = ev.time;
        break;
      }
    }
    let messagesSinceAnchor = 0;
    const startIdx = lastAnchorIndex >= 0 ? lastAnchorIndex + 1 : cpIndex + 1;
    for (let i = startIdx; i < events.length; i++) {
      const ev = events[i]!;
      if (!visible.has(ev.seq)) continue;
      if (ev.type === 'user/message' || ev.type === 'assistant/message') messagesSinceAnchor++;
    }
    const nowMs = this.options.clockNow?.() ?? Date.now();
    const tz = this.options.timeZone?.() ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const anchorDay = lastAnchorIndex >= 0
      ? (state.eventDays.get(lastAnchorSeq) ?? (Number.isFinite(lastAnchorTime) ? localCalendarDay(lastAnchorTime, tz) : undefined))
      : undefined;
    const crossedDay = anchorDay !== undefined && anchorDay !== localCalendarDay(nowMs, tz);
    if (lastAnchorIndex < 0 || crossedDay || messagesSinceAnchor >= WAITING_REFRESH_MESSAGE_GAP) {
      const sorted = [...unscheduledWaiting].sort((a, b) => {
        const expA = a.wait?.expires_at ? Date.parse(a.wait.expires_at) : Infinity;
        const expB = b.wait?.expires_at ? Date.parse(b.wait.expires_at) : Infinity;
        return expA - expB || b.updated_at.localeCompare(a.updated_at);
      });
      return { trigger: 'waiting-refresh', tasks: sorted.slice(0, MAX_RECOVERY_TASKS) };
    }
    return undefined;
  }
  private recoveryPrompt(agent: Agent, trigger: 'post-compaction' | 'waiting-refresh', items: Task[]): string {
    const isGlobal = this.options.configuration(agent)?.mode === 'global';
    const tasks = items.map(task => {
      const conversationId = task.conversation_ref ?? task.conversation.id;
      const deliveryTarget = task.delivery_target ?? (task.thread_root_id ? `${conversationId}:${task.thread_root_id}` : conversationId);
      return {
        graph_id: task.graph_id,
        node_id: task.node_id,
        title: task.title,
        status: task.status,
        delivery_target: deliveryTarget,
        ...(task.wait ? { wait: projectWaitFields(task.wait) } : {}),
      };
    });
    const header = trigger === 'post-compaction'
      ? 'Active owned tasks restored after context rollover (read-only snapshot; grants no new human consent; do not reopen paused/closed/done tasks):'
      : 'Active unscheduled waiting tasks still pending in this session (read-only snapshot; grants no new human consent; do not reopen paused/closed/done tasks):';
    const verifyScope = isGlobal
      ? 'latest Inbox messages and original/revised messages via read_messages(message_id=...)'
      : 'latest messages in this conversation and original/revised messages via read_messages(message_id=...)';
    return [
      `<active-task-checklist trigger="${trigger}">`,
      header,
      JSON.stringify({ tasks }),
      `Before acting on any waiting cue, verify ${verifyScope}, judge Wait / Observe / Act / Satisfied / Invalidated, and mark one-off tasks done only after delivery succeeds.`,
      '</active-task-checklist>',
    ].join('\n');
  }
  private message(agent:Agent,text:string,sourceChannel:'task-reminder'|'task-recovery'|'task-context-limitation'):UserMessage {
    const id=MessageId(`${sourceChannel}:${randomUUID()}`);
    return freezeMessage({id,role:'user',source:{kind:'nano-system',lifecycle_revision:this.options.lifecycleRevision?.(this.options.bindings.get(agent.id)!.agentId)??1,actorId:this.options.bindings.get(agent.id)!.agentId,channel:sourceChannel,messageId:id},content:[{type:'text',text}]});
  }
  private restore(agent:Agent,messages:UserMessage[]):void {
    for(const message of messages.toReversed())if(!agent.inbox.nextTurn.some(m=>m.id===message.id)&&!agent.inbox.nextStep.some(m=>m.id===message.id))agent.inbox.prepend(channel(message)==='task-human-control'?'next-step':'next-turn',message);
  }
  /** Notifications do not override the stop fence or an explicit cancellation. */
  passive(sessionId:string):boolean {const state=this.state(sessionId);return state.blocked||!!state.workOperationId||state.stoppedAt!==undefined;}
  /** Observe bound native sessions without loading or waking them. */
  observe(agentId:string):{state:'running'|'idle'} {
    for(const [id,binding] of this.options.bindings)if(binding.agentId===agentId&&this.ctx.agents.get(id as Agent['id'])?.status==='running')return {state:'running'};
    return {state:'idle'};
  }
  /** Invalidate only. Idle sessions must wait for chat or an independent trigger. */
  changed(agentId:string):void {
    for(const [id,binding] of this.options.bindings)if(binding.agentId===agentId)this.state(id).dirty=true;
  }
  /** Fence all native admission while a durable stop is unresolved, retaining queued input. */
  block(sessionId:string,blocked:boolean,workOperationId?:string):void {
    const state=this.state(sessionId);
    // A concurrent chat /stop cannot release the Work operation's fence.
    if(!workOperationId)state.blocked=blocked;
    else if(blocked)state.workOperationId=workOperationId;
    else if(state.workOperationId===workOperationId)delete state.workOperationId;
  }
  /** Identify a live claim without loading or waking the session. */
  workStop(sessionId:string):string|undefined {return this.states.get(sessionId)?.workOperationId;}
  interrupt(sessionId:string,stoppedAt?:string):void {const state=this.state(sessionId);const at=stoppedAt?Date.parse(stoppedAt):NaN;state.stoppedAt=Math.max(state.stoppedAt??-Infinity,Number.isFinite(at)?at:Date.now());}
}
