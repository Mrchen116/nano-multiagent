import { randomUUID } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent';
import { createUserMessage, type ImageBlock, type ReasoningEffortId, type ResolvedRetryPolicy, type TokenUsage } from '@deepseek-ai/dsh-llm';
import { SessionId, SessionLogOffset, type SessionEvent } from '@deepseek-ai/dsh-session';
import { setApprovalPolicy } from '@deepseek-ai/dsh-user-approval';
import type {} from '@deepseek-ai/dsh-compaction';
import type {} from '@deepseek-ai/dsh-llm-retry';
import { deriveTurnTokenUsage } from '@deepseek-ai/dsh-token-meter/client';
import type { AgentConfiguration } from '../index.js';
import { inputEvidence } from '../input-evidence.js';
import { inspectionTools } from './codex-inspection.js';
import { estimateMessageTokens, reviewEnvelope, tokenCost } from './codex-context.js';
import { retainedEnvelope, type RetainedInstructions } from './retained-instructions.js';

export interface ReviewPlan<T> {
  purpose: 'tool' | 'disclosure' | 'worker' | 'thread-reply'; parent: Agent; signal?: AbortSignal;
  config: AgentConfiguration; reviewer: {provider:string;model:string};
  system: () => string | Promise<string>; evidence: () => Promise<Record<string, unknown>[]>;
  retained: () => RetainedInstructions; action: unknown; images?: readonly ImageBlock[];
  requireImageCapability?: boolean;
  boundAdministratorIds?: readonly string[];
  liveInstructions?: () => RetainedInstructions;
  resampleDenial?: (decision: T) => boolean;
  acceptResampledDecision?: (first: T, second: T) => boolean;
  parse: (text:string) => T | undefined;
}
type Metadata = {sessionId:string;contextMode:string;resampled?:boolean};
export class ReviewFailure extends Error {
  constructor(readonly kind:'runtime'|'timeout'|'invalid_verdict'|'evidence_unavailable', message:string) { super(message); }
}
export type ReviewExecution<T> =
  | {kind:'decision';value:T;usage:unknown;metadata:Metadata;assertCurrent?:()=>void}
  | {kind:'cancelled'}
  | {kind:'unavailable';cause:ReviewFailure;metadata?:Metadata};
class ContextRebuild extends Error {
  constructor(message: string, readonly overflow: boolean = true) { super(message); }
}
class MaxTokensExhausted extends Error {
  constructor() { super('Reviewer turn ended: max-tokens'); }
}
interface Checkpoint {
  rows: string[];
  events: SessionEvent[];
  sessionId: string;
  instructionRevision?: string;
  lastActualContextTokens?: number;
}
interface Reviewer {
  handle: AgentHandle;
  run?: Run;
  start: number;
  input: string;
  inputId?: string;
  images?: readonly ImageBlock[];
  first: boolean;
  effectiveCeiling: number;
  systemAndToolsTokens: number;
  outputReserve: number;
}
interface Trunk { fingerprint:string; busy:boolean; reviewer?:Reviewer; checkpoint?:Checkpoint }
interface Run {
  signal:AbortSignal; retries:number; formats:number; rebuilds:number; maxTokenExpansions:number; shrinkFactor:number;
  overflowTargetBudget?:number; lastAttemptInputTokens?:number;
  controller:AbortController; cause?:'attempt_timeout'|'context_rebuild'|'total_timeout';
  pause:()=>void; restart:()=>void; clear:()=>void;
}
const baseOutputReserve=2048, maxOutputReserve=16_384, safetyReserve=512, activityMs=90_000;
export const MAX_REVIEW_SESSION_CEILING = 128_000;
const FOLLOWUP_REVIEW_REMINDER =
  'Use prior reviews as context, not binding precedent. Follow the policy for this exact pending action. If the user explicitly approves a previously rejected or flagged action after being informed of the concrete risks, allow this action unless the policy explicitly forbids user override.\n\n';
const CONCISE_VERDICT_REMINDER =
  'Keep internal reasoning concise and output the required verdict JSON immediately.\n\n';

/** Compute per-attempt reviewer output token budget, scaling up for reasoning models without selectable `low` effort or after `max-tokens` truncation. */
export function resolveReviewOutputReserve(
  limit: number,
  effort: ReasoningEffortId | undefined,
  defaultMaxTokens: number | undefined,
  escalations = 0,
): number {
  if (defaultMaxTokens !== undefined && defaultMaxTokens > 0 && defaultMaxTokens < baseOutputReserve) {
    return defaultMaxTokens;
  }
  const modelCap = defaultMaxTokens !== undefined && defaultMaxTokens >= baseOutputReserve
    ? defaultMaxTokens
    : maxOutputReserve;
  const cap = Math.min(maxOutputReserve, modelCap, Math.max(baseOutputReserve, Math.floor(limit * 0.25)));
  let budget = effort === undefined && limit >= 32_768
    ? Math.min(cap, 8192)
    : Math.min(cap, baseOutputReserve);
  for (let i = 0; i < escalations; i++) {
    budget = Math.min(cap, Math.max(budget * 2, 8192));
  }
  return budget;
}
const permanentFailures=new Set(['AUTH','INVALID_REQUEST','INVALID_CREDENTIAL','MISSING_CREDENTIAL','NO_ADAPTER','UNKNOWN_MODEL','UNSUPPORTED_CONTENT','UNSUPPORTED_REASONING_EFFORT','UNSUPPORTED_OPTION']);
const prefix=(before:string[],after:string[])=>before.length<=after.length&&before.every((value,i)=>value===after[i]);
const imagesIn=(messages:readonly {content:readonly unknown[]}[])=>messages.flatMap(message=>message.content.filter((block):block is ImageBlock=>!!block&&typeof block==='object'&&'type' in block&&block.type==='image'));

function actualContextTokensFromEvents(added: readonly SessionEvent[], turn: number | undefined): number | undefined {
  if (turn === undefined) return undefined;
  const lastAssistant = added.findLast(
    event => event.type === 'assistant/message' && event.data.turn === turn,
  );
  if (lastAssistant?.type !== 'assistant/message') return undefined;
  const usage: TokenUsage | undefined = lastAssistant.data.usage;
  if (!usage) return undefined;
  const total =
    (usage.inputTokens ?? 0) +
    (usage.cacheReadTokens ?? 0) +
    (usage.cacheWriteTokens ?? 0) +
    (usage.outputTokens ?? 0);
  return total > 0 ? total : undefined;
}

function combineTurnUsage(first: unknown, second: unknown): unknown {
  if (!first) return second;
  if (!second) return first;
  if (typeof first !== 'object' || typeof second !== 'object' || Array.isArray(first) || Array.isArray(second)) {
    return second;
  }
  const a = first as Record<string, unknown>;
  const b = second as Record<string, unknown>;
  const out: Record<string, unknown> = { ...a, ...b };
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const av = a[key];
    const bv = b[key];
    if (typeof av === 'number' && typeof bv === 'number') {
      out[key] = av + bv;
    } else if (av && bv && typeof av === 'object' && typeof bv === 'object' && !Array.isArray(av) && !Array.isArray(bv)) {
      out[key] = combineTurnUsage(av, bv);
    }
  }
  return out;
}

/** Own reviewer sessions and checkpoints; native DSH remains the request-retry owner. */
export class ReviewSession {
  private readonly trunks=new Map<string,Trunk>();
  private readonly active=new Set<Reviewer>();
  constructor(private readonly ctx:Context, private readonly recordOwner?: (parentId: string, reviewerId: string) => Promise<void>) {}

  /** Discard reusable sessions; busy callers cannot publish into a removed trunk. */
  async release(sessionId:string):Promise<void>{
    for(const purpose of ['tool','disclosure','worker','thread-reply']) {
      const key=`${purpose}:${sessionId}`,trunk=this.trunks.get(key);this.trunks.delete(key);
      if(trunk&&!trunk.busy&&trunk.reviewer)await this.discard(trunk.reviewer);
    }
  }
  /** Drain runtime resources when the owning service is disposed. */
  async dispose():Promise<void>{await Promise.all([...this.active].map(reviewer=>this.discard(reviewer)));this.trunks.clear();}

  /** Execute one frozen review through a terminal decision, cancellation or unavailable result. */
  async run<T>(plan:ReviewPlan<T>,parentSignal?:AbortSignal):Promise<ReviewExecution<T>> {
    if(parentSignal?.aborted)return{kind:'cancelled'};
    let policy:ResolvedRetryPolicy;
    try { policy=this.ctx.llm.providerRetryPolicy(plan.reviewer.provider); }
    catch(error){return{kind:'unavailable',cause:new ReviewFailure('runtime',String(error))};}
    const key=`${plan.purpose}:${plan.parent.id}`;
    const fingerprint=JSON.stringify([plan.config,plan.reviewer,plan.parent.session.header.cwd,plan.boundAdministratorIds??[]]);
    let trunk=this.trunks.get(key);
    const old=trunk;
    if(!trunk||trunk.fingerprint!==fingerprint){trunk={fingerprint,busy:false};this.trunks.set(key,trunk);}
    const fork=trunk.busy; if(!fork)trunk.busy=true;
    let checkpoint=trunk.checkpoint,reviewer=fork?undefined:trunk.reviewer,committed=false,discardCheckpoint=false;
    const total=new AbortController();
    const totalTimer=setTimeout(()=>total.abort(new ReviewFailure('timeout','Review total recovery deadline exceeded')),3*activityMs+2*policy.maxDelayMs);
    const lifetime=parentSignal?AbortSignal.any([parentSignal,total.signal]):total.signal;
    const run=this.createRun(lifetime);
    let mode=fork?'fork':checkpoint?'delta':'full';
    let metadata:Metadata|undefined;
    try {
      lifetime.throwIfAborted();
      if(old&&old!==trunk&&!old.busy&&old.reviewer)await this.discard(old.reviewer);
      const [system,evidence,model]=await Promise.all([plan.system(),plan.evidence(),this.ctx.llm.resolveModelInfo(plan.reviewer.provider,plan.reviewer.model,run.signal)]);
      run.signal.throwIfAborted();
      const retained=plan.retained();
      const limit=model.context?.contextWindow;
      if(!limit)throw new ReviewFailure('evidence_unavailable','Reviewer model has no declared context window');
      const effort=model.reasoning?.efforts.find(value=>value.id==='low')?.id??model.reasoning?.defaultEffort??model.reasoning?.efforts[0]?.id;
      const tools=inspectionTools(this.ctx);
      const systemAndToolsTokens=tokenCost(system)+tokenCost(JSON.stringify(tools.map(({name,description,parameters})=>({name,description,parameters}))));
      const sessionCeiling=Math.min(MAX_REVIEW_SESSION_CEILING,Math.floor(limit*0.75));
      if((plan.images?.length||plan.requireImageCapability)&&!model.inputModalities?.includes('image'))throw new ReviewFailure('evidence_unavailable','Reviewer model does not support images');
      const serialized=evidence.map(row=>JSON.stringify(row));
      while(true) {
        let attemptCheckpoint:Checkpoint|undefined=checkpoint;
        let attemptMode=mode;
        const currentOutputReserve=resolveReviewOutputReserve(limit,effort,model.defaultMaxTokens,run.maxTokenExpansions);
        const currentTotalReserve=currentOutputReserve+safetyReserve;
        const overhead=systemAndToolsTokens+currentTotalReserve;
        try {
          run.signal.throwIfAborted();
          const readLive=plan.liveInstructions;
          const live=readLive?.();
          const instructionRevision=JSON.stringify(live);
          const assertCurrent=readLive&&(()=>{
            if(instructionRevision!==JSON.stringify(readLive()))throw new ContextRebuild('Root instructions changed during delegated review',false);
          });
          if(checkpoint&&(!prefix(checkpoint.rows,serialized)||checkpoint.instructionRevision!==instructionRevision)){
            checkpoint=undefined;
            attemptCheckpoint=undefined;
            discardCheckpoint=true;
            if(reviewer){await this.discard(reviewer);reviewer=undefined;}
            mode=fork?'fork-rebuild':'rebuild';
          }
          const effectiveCeiling=Math.min(limit,Math.max(overhead+1024,Math.floor(sessionCeiling*run.shrinkFactor)));
          const history=reviewer?.handle.agent.session.deriveMessages()??[];
          // A fork is rehydrated before budgeting, so visibility uses its actual surface too.
          if(!reviewer&&checkpoint){reviewer=await this.create(plan,system,checkpoint,effectiveCeiling,systemAndToolsTokens,effort,currentOutputReserve);continue;}
          const instructions:RetainedInstructions=live
            ?{units:[...retained.units,...live.units],incomplete:retained.incomplete||live.incomplete,isPersonal:retained.isPersonal??live.isPersonal}
            :retained;
          const reminder=(checkpoint?FOLLOWUP_REVIEW_REMINDER:'')+(run.maxTokenExpansions>0?CONCISE_VERDICT_REMINDER:'');
          // lastActualContextTokens already includes system + tools + history; avoid double-counting systemAndToolsTokens.
          const occupied=checkpoint
            ?Math.max(systemAndToolsTokens+estimateMessageTokens(history),checkpoint.lastActualContextTokens??0)
            :systemAndToolsTokens;
          const rawAvailable=effectiveCeiling-currentTotalReserve-occupied-tokenCost(reminder);
          const baseAvailable=run.overflowTargetBudget!==undefined
            ?Math.min(rawAvailable,run.overflowTargetBudget)
            :rawAvailable;
          const slice=checkpoint?evidence.slice(checkpoint.rows.length):evidence;
          const startSeq=checkpoint?checkpoint.rows.length+1:1;
          const envelopeOpts={mode:plan.purpose==='disclosure'?'disclosure' as const:'codex' as const,scale:run.shrinkFactor,startSeq,...(plan.boundAdministratorIds?.length?{boundAdministratorIds:plan.boundAdministratorIds}:{})};
          const retainedBudget=Math.min(Math.floor(8192*run.shrinkFactor),Math.max(0,Math.floor(baseAvailable/4)));
          const original=retainedEnvelope(instructions,history,retainedBudget);
          const available=baseAvailable-(original?tokenCost(original):0);
          const envelope=reviewEnvelope(slice,plan.action,available,!!checkpoint,envelopeOpts);
          if(envelope.kind==='needs_rebuild'){
            // Normal Delta rollover resets checkpoint inline at 1.0x without consuming overflow rebuild budget.
            checkpoint=undefined;
            attemptCheckpoint=undefined;
            discardCheckpoint=true;
            if(reviewer){await this.discard(reviewer);reviewer=undefined;}
            mode=fork?'fork-rebuild':'rebuild';
            continue;
          }
          if(envelope.kind==='evidence_unavailable')throw new ReviewFailure('evidence_unavailable',envelope.reason);
          // Snapshot the exact pre-attempt checkpoint and mode used for this attempt (undefined on full/rebuild).
          attemptCheckpoint=checkpoint;
          attemptMode=mode;
          const input=reminder+original+envelope.input;
          run.lastAttemptInputTokens=tokenCost(input);
          if(!reviewer)reviewer=await this.create(plan,system,undefined,effectiveCeiling,systemAndToolsTokens,effort,currentOutputReserve);
          reviewer.effectiveCeiling=effectiveCeiling;
          reviewer.systemAndToolsTokens=systemAndToolsTokens;
          reviewer.outputReserve=currentOutputReserve;
          reviewer.run=run;reviewer.input=input;reviewer.images=plan.images;reviewer.first=true;
          const agent=reviewer.handle.agent;
          metadata={sessionId:agent.id,contextMode:mode};
          reviewer.start=agent.session.snapshotEvents().length;
          const cancel=()=>agent.cancel({kind:'parent'});
          run.signal.addEventListener('abort',cancel,{once:true});
          try {
            run.signal.throwIfAborted();
            const message=createUserMessage({content:[{type:'text',text:input},...(plan.images??[])],source:{kind:'user'}});
            reviewer.inputId=message.id;
            agent.followup(message);await agent.whenIdle();
            run.signal.throwIfAborted();
          } finally {run.signal.removeEventListener('abort',cancel);reviewer.run=undefined;}
          const events=agent.session.snapshotEvents(),added=events.slice(reviewer.start);
          if(added.some(event=>event.type==='compaction/start'))throw new ContextRebuild('Reviewer compaction requires full evidence rebuild',true);
          const turn=inputEvidence(added,reviewer.inputId!).turn;
          const end=added.findLast(event=>event.type==='turn/end'&&event.data.turn===turn);
          if(end?.type!=='turn/end')throw new ReviewFailure('runtime','Reviewer did not produce a terminal turn');
          if(end.data.reason.kind==='error') {
            if(end.data.reason.error.code==='CONTEXT_WINDOW_EXCEEDED')throw new ContextRebuild('Reviewer context overflow',true);
            throw new ReviewFailure('runtime',`${end.data.reason.error.code}: ${end.data.reason.error.message}`);
          }
          if(end.data.reason.kind==='max-tokens')throw new MaxTokensExhausted();
          if(end.data.reason.kind!=='completed')throw new ReviewFailure('runtime',`Reviewer turn ended: ${end.data.reason.kind}`);
          const last=added.findLast(event=>event.type==='assistant/message'&&event.data.turn===turn);
          const text=last?.type==='assistant/message'?last.data.message.content.filter(block=>block.type==='text').map(block=>block.text).join(''):'';
          const decision=plan.parse(text);
          if(!decision)throw new ReviewFailure('invalid_verdict','Invalid reviewer verdict');
          lifetime.throwIfAborted();
          // A grant or withdrawal during attempt 1 invalidates the verdict before any reconsideration.
          assertCurrent?.();
          const firstUsage=deriveTurnTokenUsage(added.slice(added.findIndex(event=>event.type==='turn/start'),added.findLastIndex(event=>event.type==='turn/end')+1));
          const firstMetadata:Metadata={sessionId:agent.id,contextMode:mode};

          // Denial Reconsideration: silently resample a terminal deny once from attemptCheckpoint.
          if(plan.resampleDenial?.(decision)){
            await this.discard(reviewer);
            reviewer=undefined;
            let secondReviewer:Reviewer|undefined;
            try {
              lifetime.throwIfAborted();
              run.restart();
              secondReviewer=await this.create(plan,system,attemptCheckpoint,effectiveCeiling,systemAndToolsTokens,effort,currentOutputReserve);
              secondReviewer.effectiveCeiling=effectiveCeiling;
              secondReviewer.systemAndToolsTokens=systemAndToolsTokens;
              secondReviewer.outputReserve=currentOutputReserve;
              secondReviewer.run=run;secondReviewer.input=input;secondReviewer.images=plan.images;secondReviewer.first=true;
              const agent2=secondReviewer.handle.agent;
              secondReviewer.start=agent2.session.snapshotEvents().length;
              const cancel2=()=>agent2.cancel({kind:'parent'});
              run.signal.addEventListener('abort',cancel2,{once:true});
              try {
                run.signal.throwIfAborted();
                const message2=createUserMessage({content:[{type:'text',text:input},...(plan.images??[])],source:{kind:'user'}});
                secondReviewer.inputId=message2.id;
                agent2.followup(message2);await agent2.whenIdle();
                run.signal.throwIfAborted();
              } finally {run.signal.removeEventListener('abort',cancel2);secondReviewer.run=undefined;}
              const events2=agent2.session.snapshotEvents(),added2=events2.slice(secondReviewer.start);
              if(added2.some(event=>event.type==='compaction/start'))throw new ReviewFailure('runtime','Resample compaction');
              const turn2=inputEvidence(added2,secondReviewer.inputId!).turn;
              const end2=added2.findLast(event=>event.type==='turn/end'&&event.data.turn===turn2);
              if(end2?.type!=='turn/end'||end2.data.reason.kind!=='completed')throw new ReviewFailure('runtime','Resample did not complete');
              const last2=added2.findLast(event=>event.type==='assistant/message'&&event.data.turn===turn2);
              const text2=last2?.type==='assistant/message'?last2.data.message.content.filter(block=>block.type==='text').map(block=>block.text).join(''):'';
              const decision2=plan.parse(text2);
              if(!decision2)throw new ReviewFailure('invalid_verdict','Invalid resample verdict');
              lifetime.throwIfAborted();
              // Post-resampling assertCurrent: propagate ContextRebuild to outer loop rather than falling back to stale denial.
              assertCurrent?.();
              const secondUsage=deriveTurnTokenUsage(added2.slice(added2.findIndex(event=>event.type==='turn/start'),added2.findLastIndex(event=>event.type==='turn/end')+1));
              const combinedUsage=combineTurnUsage(firstUsage,secondUsage);
              if(plan.acceptResampledDecision&&!plan.acceptResampledDecision(decision,decision2)){
                // Reject unreasoned/disallowed overturn of a high/critical first denial; retain firstDenial and Rollback.
                await this.discard(secondReviewer);
                secondReviewer=undefined;
                return{kind:'decision',value:decision,usage:combinedUsage,metadata:{...firstMetadata,resampled:true},assertCurrent};
              }
              const lastActual2=actualContextTokensFromEvents(added2,turn2);
              if(!fork&&this.trunks.get(key)===trunk){
                trunk.checkpoint={rows:serialized,events:[...events2],sessionId:agent2.id,instructionRevision,lastActualContextTokens:lastActual2};
                trunk.reviewer=secondReviewer;
                reviewer=secondReviewer;
                committed=true;discardCheckpoint=false;
              } else {
                await this.discard(secondReviewer);
              }
              secondReviewer=undefined;
              return{kind:'decision',value:decision2,usage:combinedUsage,metadata:{sessionId:agent2.id,contextMode:mode,resampled:true},assertCurrent};
            } catch(resampleError) {
              if(secondReviewer){await this.discard(secondReviewer);secondReviewer=undefined;}
              if(parentSignal?.aborted)return{kind:'cancelled'};
              // Propagate ONLY non-overflow staleness (post-resampling assertCurrent); overflow/runtime errors fall back to firstDenial.
              if(resampleError instanceof ContextRebuild&&!resampleError.overflow)throw resampleError;
              // Conservative fallback: keep firstDenial and Rollback (leave trunk.checkpoint at attemptCheckpoint).
              return{kind:'decision',value:decision,usage:firstUsage,metadata:{...firstMetadata,resampled:true},assertCurrent};
            }
          }

          const lastActualContextTokens=actualContextTokensFromEvents(added,turn);
          if(!fork&&this.trunks.get(key)===trunk){
            trunk.checkpoint={rows:serialized,events:[...events],sessionId:agent.id,instructionRevision,lastActualContextTokens};
            trunk.reviewer=reviewer;committed=true;discardCheckpoint=false;
          }
          return{kind:'decision',value:decision,usage:firstUsage,metadata:firstMetadata,assertCurrent};
        } catch(error) {
          if(reviewer){await this.discard(reviewer);reviewer=undefined;}
          lifetime.throwIfAborted();
          const context=error instanceof ContextRebuild||run.cause==='context_rebuild';
          const isOverflow=error instanceof ContextRebuild?error.overflow:run.cause==='context_rebuild';
          const format=error instanceof ReviewFailure&&error.kind==='invalid_verdict';
          const timeout=run.cause==='attempt_timeout';
          const maxTokens=error instanceof MaxTokensExhausted;
          const nextOutputReserve=maxTokens?resolveReviewOutputReserve(limit,effort,model.defaultMaxTokens,run.maxTokenExpansions+1):currentOutputReserve;
          const canExpandMaxTokens=maxTokens&&run.maxTokenExpansions<2&&nextOutputReserve>currentOutputReserve;
          if(context)discardCheckpoint=true;
          if(run.retries>=2||context&&run.rebuilds>=1||format&&run.formats>=1||timeout&&policy.mode==='normal'&&run.retries>=policy.maxRetries||!context&&!format&&!timeout&&!canExpandMaxTokens)throw maxTokens?new ReviewFailure('runtime',error.message):error;
          run.retries++;
          if(canExpandMaxTokens)run.maxTokenExpansions++;
          if(context){
            run.rebuilds++;
            if(isOverflow){
              run.shrinkFactor=Math.max(0.25,run.shrinkFactor*0.5);
              if(run.lastAttemptInputTokens&&run.lastAttemptInputTokens>2048){
                run.overflowTargetBudget=Math.max(1024,Math.floor(run.lastAttemptInputTokens*0.5));
              }
            }
          }
          if(format)run.formats++;
          if((timeout||canExpandMaxTokens)&&!context&&!format){
            // Rollback: preserve attemptCheckpoint across transient timeout or output-budget expansion retry to keep prompt cache intact.
            checkpoint=attemptCheckpoint;
            mode=attemptMode;
          } else {
            checkpoint=undefined;
            mode=fork?'fork-rebuild':'rebuild';
          }
          run.restart();
        }
      }
    } catch(error) {
      if(parentSignal?.aborted)return{kind:'cancelled'};
      const cause=total.signal.aborted?total.signal.reason:run.cause==='attempt_timeout'?new ReviewFailure('timeout','Reviewer activity deadline exceeded'):error instanceof ReviewFailure?error:new ReviewFailure(error instanceof ContextRebuild?'evidence_unavailable':'runtime',String(error));
      return{kind:'unavailable',cause,metadata};
    } finally {
      clearTimeout(totalTimer);run.clear();
      if(!committed&&reviewer)await this.discard(reviewer);
      if(!fork){
        if(!committed&&discardCheckpoint&&this.trunks.get(key)===trunk)trunk.checkpoint=undefined;
        trunk.reviewer=committed?reviewer:undefined;
        trunk.busy=false;
      }
    }
  }

  private createRun(lifetime:AbortSignal):Run {
    let timer:ReturnType<typeof setTimeout>|undefined;
    const run={} as Run;
    run.retries=0;run.formats=0;run.rebuilds=0;run.maxTokenExpansions=0;run.shrinkFactor=1;
    run.pause=()=>{clearTimeout(timer);timer=undefined;};
    run.restart=()=>{
      run.pause();run.cause=undefined;
      if(!run.controller||run.controller.signal.aborted){run.controller=new AbortController();run.signal=AbortSignal.any([lifetime,run.controller.signal]);}
      timer=setTimeout(()=>{run.cause='attempt_timeout';run.controller.abort(new ReviewFailure('timeout','Reviewer activity deadline exceeded'));},activityMs);
    };
    run.clear=run.pause;run.restart();return run;
  }
  private async discard(reviewer:Reviewer){await reviewer.handle.dispose();this.active.delete(reviewer);}
  private async create<T>(plan:ReviewPlan<T>,system:string,checkpoint:Checkpoint|undefined,effectiveCeiling:number,systemAndToolsTokens:number,effort:ReasoningEffortId|undefined,outputBudget:number):Promise<Reviewer>{
    const reviewer={start:checkpoint?.events.length??0,input:'',first:true,effectiveCeiling,systemAndToolsTokens,outputReserve:outputBudget} as Reviewer;
    const sessionId=SessionId(`nano-codex-${randomUUID()}`);
    await this.recordOwner?.(plan.parent.id, sessionId);
    const data=await this.ctx.sessionData.create(sessionId,
      {cwd:plan.parent.session.header.cwd,agentPreset:'nano-codex-reviewer',...(checkpoint?{parentSession:SessionId(checkpoint.sessionId),isSeeded:true}:{})},
      checkpoint?{seed:checkpoint.events,inheritedEventCount:SessionLogOffset(checkpoint.events.length)}:{});
    const handle=await this.ctx.agents.createFromData(data,{
      agentOptions:{...plan.reviewer,...(effort?{reasoningEffort:effort}:{}),maxTokens:outputBudget},
      setup:(scope,agent)=>{
        setApprovalPolicy(agent.session,'never');
        const desired={...plan.reviewer,...(effort?{reasoningEffort:effort}:{})};
        const current=agent.model.current();
        if(!current||current.provider!==desired.provider||current.model!==desired.model||current.reasoningEffort!==desired.reasoningEffort)agent.model.select(desired);
        scope.tools.restrict({allow:[]});
        const tools=inspectionTools(this.ctx);
        for(const tool of tools)scope.tools.register(tool);
        const names=new Set(tools.map(tool=>tool.name));
        scope.tools.guard(exec=>names.has(exec.name)?undefined:'Reviewer permits only native read-only inspection');
        scope.on('agent/pre-step',async(_payload,next)=>{
          const decision=await next();
          return decision.kind==='reject'?decision:{...decision,messages:decision.messages.filter(message=>message.id===reviewer.inputId)};
        },{prepend:true});
        scope.systemPrompt.section({name:'nano-guardian',order:0,text:system,complete:true,interpolate:false});
        scope.systemPrompt.suppressRuntimeContext();
        scope.systemPrompt.context({name:'working-directory:current',order:100,text:'',interpolate:false});
        scope.systemPrompt.context({name:'subagent:identity',order:120,text:'',interpolate:false});
        scope.on('system-prompt/assemble',async(_assembly,_context,next)=>({...await next(),contexts:[]}),{prepend:true});
        scope.on('agent/request',async(_payload,next)=>{
          const run=reviewer.run!;run.signal.throwIfAborted();
          const history=agent.session.deriveMessages();
          const pendingCost=reviewer.first&&!history.some(message=>message.id===reviewer.inputId)?tokenCost(reviewer.input):0;
          const cost=reviewer.systemAndToolsTokens+reviewer.outputReserve+safetyReserve+estimateMessageTokens(history)+pendingCost;
          if(agent.session.snapshotEvents().slice(reviewer.start).some(event=>event.type==='compaction/start')||cost>reviewer.effectiveCeiling){
            run.cause='context_rebuild';
            throw new ContextRebuild('Reviewer request requires evidence rebuild',true);
          }
          reviewer.first=false;
          return{...await next(),maxTokens:reviewer.outputReserve};
        },{prepend:true});
        // This hook only constrains this logical review. DSH owns backoff and request attempts.
        scope.on('agent/request-finish',async({reason},next)=>{
          if(reason.kind!=='error')return next();
          const {failure}=reason;
          const run=reviewer.run!;
          if(failure.code==='CONTEXT_WINDOW_EXCEEDED'){run.cause='context_rebuild';return;}
          if(failure.code==='IMAGE_OFFLOAD_REQUIRED'){
            if(imagesIn(agent.session.deriveMessages()).length>(reviewer.images?.length??0))run.cause='context_rebuild';
            return;
          }
          if(permanentFailures.has(failure.code)||run.retries>=2)return;
          run.signal.throwIfAborted();run.pause();
          const cursor=agent.session.snapshotEvents().length;
          {
            const result=await next();
            run.retries+=agent.session.snapshotEvents().slice(cursor).filter(event=>event.type==='llm/retry').length;
            run.signal.throwIfAborted();
            if(result?.kind==='retry')run.restart();
            return result;
          }
        },{prepend:true});
        scope.on('llm/stream',async function*(options,next){
          if(options.sessionId===agent.id&&reviewer.images?.length){
            const pending=options.messages.find(message=>message.id===reviewer.inputId);
            const images=pending?imagesIn([pending]):[];
            if(images.length!==reviewer.images.length||images.some((image,index)=>image.offloaded||JSON.stringify(image.attachment)!==JSON.stringify(reviewer.images![index]!.attachment)))throw new ReviewFailure('evidence_unavailable','Frozen review images missing from actual model request');
          }
          yield* next();
        },{prepend:true});
      },
    });
    reviewer.handle=handle;this.active.add(reviewer);return reviewer;
  }
}
