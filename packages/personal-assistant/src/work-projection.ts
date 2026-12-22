import type { RuntimeEvent, WorkFact } from '@nano/product-contracts';
import { tokenUsage, toolPresentation, modelAt } from './presentation.js';

/** The same native facts render main and child execution without treating drafts as public replies. */
export function projectWorkEvent(sessionId: string, event: RuntimeEvent, events: RuntimeEvent[], child = false, workerParentId?: string): (WorkFact & { turn?: number }) | undefined {
  if (event.type === 'compaction/end') {
    const {turn, compactionId, sourceCommandId, error} = event.data;
    const matching = (candidate: RuntimeEvent) => typeof compactionId === 'string'
      && candidate.seq < event.seq && candidate.data.compactionId === compactionId;
    const start = events.findLast(candidate => candidate.type === 'compaction/start' && matching(candidate));
    const summary = typeof error === 'string' ? undefined
      : events.findLast(candidate => candidate.type === 'compaction/summary' && matching(candidate));
    return {
      type: 'control_result',
      turn: typeof turn === 'number' ? turn : undefined,
      payload: {
        command: 'compact',
        status: typeof error === 'string' ? 'failed' : 'completed',
        ...(typeof sourceCommandId === 'string' ? {manual: true} : {}),
        ...(typeof error === 'string' ? {error: error.slice(0, 512)} : {}),
        ...(start ? {duration_ms: event.time - start.time} : {}),
        ...(typeof summary?.data.shadowedTokenCount === 'number' ? {replaced_tokens: summary.data.shadowedTokenCount} : {}),
      },
    };
  }
  const turn = typeof event.data.turn === 'number' ? event.data.turn : events.findLast(candidate => candidate.seq < event.seq && candidate.type === 'turn/start')?.data.turn as number | undefined;
  if (
    event.type === 'system/notice'
    && (event.data.kind === 'session_rehydrated' || event.data.kind === 'dreaming_notice')
    && typeof event.data.message === 'string'
  ) {
    const messageId = typeof event.data.id === 'string' && event.data.id ? event.data.id : undefined;
    return {
      type: 'message',
      turn,
      payload: {
        ...(messageId ? { message_id: messageId } : {}),
        role: 'system',
        text: event.data.message,
      },
    };
  }
  if (event.type === 'turn/start') {
    const nextEnd = events.find(candidate => candidate.seq > event.seq && candidate.type === 'turn/end')?.seq ?? Infinity;
    const source = events.find(candidate => candidate.seq > event.seq && candidate.seq < nextEnd && candidate.type === 'user/message')?.data.source as { kind: string; channel?: string; scheduleId?: string; triggerKind?: string } | undefined;
    if (!source) return;
    const human = ['human', 'nano-human'].includes(source.kind) || source.kind === 'user' && 'actorId' in source && 'channel' in source && 'messageId' in source;
    return { type: 'turn_started', turn, payload: { model: modelAt(events, event.seq), run_id: `${sessionId}:${turn}`, origin: child ? 'background_task' : 'system', trigger: { kind: child || ['agent-message', 'subagent-settled'].includes(source.kind) ? 'background_task' : source.kind === 'schedule' ? 'cron' : human ? 'human' : source.channel ?? 'inbox', job_id: source.scheduleId, source, trigger_kind: source.triggerKind } } };
  }
  const model = event.type === 'request/header'
    ? (event.data.header as { config?: { model?: unknown } } | undefined)?.config?.model
    : event.type === 'request/context' ? event.data.model : undefined;
  if (typeof model === 'string') {
    const start = events.findLast(candidate => candidate.seq < event.seq && candidate.type === 'turn/start');
    if (start) return { type: 'model_selected', turn: start.data.turn as number, payload: { model } };
  }
  const tool = toolPresentation(event, events, !workerParentId);
  const related = (event.data.nanoToolView as {relatedSessionId?:string} | undefined)?.relatedSessionId;
  if (tool) return { type: event.type === 'tool/call' ? 'tool_start' : 'tool_end', turn, payload: { ...(event.type === 'tool/result' && !workerParentId && tool.status === 'completed' && related ? {related_session_ids:[related]} : {}), call_id: tool.id, tool_name: tool.name, arguments: tool.input, is_error: tool.status === 'failed', reason_code: 'reason' in tool ? tool.reason : undefined, duration_ms: "duration_ms" in tool ? tool.duration_ms : undefined, presentation: { summary: tool.output ?? '', detail:tool.detail } } };
  if (event.type === 'assistant/message') {
    const message = event.data.message as { id: string; content: { type: string; text?: string }[] };
    return { type: 'message', turn, payload: { message_id: message.id, role: 'assistant', text: message.content.filter(part => part.type === 'text').map(part => part.text ?? '').join(''), reasoning_content: message.content.filter(part => part.type === 'reasoning').map(part => part.text ?? '').join('') } };
  }
  if (event.type === 'user/message') {
    const source = event.data.source as {kind?: string; channel?: string; messageId?: string; senderSessionId?: string; background_returns?: unknown[]} | undefined;
    if (source?.background_returns?.length) return {type: 'injection_consumed', turn, payload: {background_returns: source.background_returns}};
    const workerReport = source?.kind === 'nano-system' && source.channel === 'worker-report';
    if (source?.kind === 'nano-system' && source.channel === 'dreaming-git-status') {
      const content = event.data.content as {type: string; text?: string}[];
      const text = content.filter(part => part.type === 'text').map(part => part.text ?? '').join('');
      const messageId = typeof source.messageId === 'string' && source.messageId
        ? source.messageId
        : typeof event.data.id === 'string' && event.data.id ? event.data.id : undefined;
      return {type: 'message', turn, payload: {...(messageId ? {message_id: messageId} : {}), role: 'system', source_kind: 'dreaming-git-status', text}};
    }
    if (workerParentId && (source?.kind === 'user' || (source?.kind === 'agent-message' && source.senderSessionId === workerParentId))) {
      const content = event.data.content as {type:string; text?:string}[];
      return {type:'message',turn,payload:{role:'user',text:content.filter(part=>part.type==='text').map(part=>part.text).join('')}};
    }
    if (source && (workerReport || ['agent-message', 'subagent-settled'].includes(source.kind ?? ''))) {
      const content = event.data.content as {type: string; text?: string}[];
      return {type: 'message', turn, payload: {message_id: typeof event.data.id === 'string' ? event.data.id : undefined, role: 'system', source_kind: workerReport ? 'worker-report' : source.kind, source_session_id: workerParentId ? undefined : source.senderSessionId, text: content.filter(part => part.type === 'text').map(part => part.text ?? '').join('')}};
    }
  }
  if (event.type === 'turn/end') {
    const reason = event.data.reason as { kind: string; error?: unknown };
    const start = events.find(candidate => candidate.type === 'turn/start' && candidate.data.turn === turn); const usage = tokenUsage(events, turn!);
    return { type: 'turn_end', turn, payload: { status: reason.kind === 'completed' ? 'completed' : ['cancelled', 'aborted', 'interrupted'].includes(reason.kind) ? 'interrupted' : 'failed', stop_reason: reason.kind, error: reason.error, elapsed_ms: start ? event.time - start.time : undefined,
      usage: usage ? { prompt_tokens: usage.context_used, completion_tokens: usage.output, total_tokens: usage.total, context_used: usage.context_used, output: usage.output, context_window: usage.context_window, cache_read_tokens: usage.cache_read_tokens, cache_total_input_tokens: usage.cache_total_input_tokens } : undefined,
    } };
  }
}

/** Product processing progress, deliberately separate from the WorkSync ACK. */
export interface WorkCheckpoint {
  retryState?: import('./work-retry-summary.js').RetryCheckpoint;
  rootSessionId: string;
  throughSeq: number;
  replayFrom: number;
  modelVersion?: string;
  localReplay?: boolean;
  launchHistoryChecked?: boolean;
  model?: string;
  contextWindow?: number;
  compaction?: RuntimeEvent[];
}

/** Restore only effective metadata needed by the new/open logical turn.
 *
 * Args:
 *   events: Own events from the caller's durable read or local root ledger.
 *   prior: Last atomically committed product projection position.
 * Returns:
 *   The unprocessed/open suffix with small model/context carry-forward facts.
 */
export function workSuffix(events: RuntimeEvent[], prior?: WorkCheckpoint): RuntimeEvent[] {
  const context:RuntimeEvent[]=[];
  if(prior?.model)context.push({seq:-2,time:0,type:'request/header',data:{header:{config:{model:prior.model}}}});
  if(prior?.contextWindow!==undefined)context.push({seq:-1,time:0,type:'request/context',data:{contextWindow:prior.contextWindow}});
  return [...context,...(prior?.compaction ?? []),...events.filter(event=>event.seq>=(prior?.replayFrom??0))];
}

/** Advance a cut while retaining the beginning of an unfinished logical turn.
 *
 * Args:
 *   rootSessionId: Product root whose Work contains this execution.
 *   throughSeq: Native position covered by this durable observation.
 *   events: Logical own suffix, including carried model/context metadata.
 *   modelVersion: Projection metadata version at the same observation cut.
 * Returns:
 *   A small checkpoint; completed historical turns no longer need processing.
 */
export function workCheckpoint(rootSessionId:string,throughSeq:number,events:RuntimeEvent[],modelVersion?:string):WorkCheckpoint {
  let replayFrom=throughSeq+1;
  let compaction: RuntimeEvent[] = [];
  for(const event of events) {
    if(event.type==='turn/start')replayFrom=event.seq;
    if(event.type==='turn/end')replayFrom=throughSeq+1;
    if(event.type==='compaction/start')compaction=[event];
    if(event.type==='compaction/summary' && compaction[0] && compaction[0].data.compactionId===event.data.compactionId) {
      const {compactionId,shadowedTokenCount}=event.data;
      compaction=[compaction[0],{seq:event.seq,time:event.time,type:event.type,data:{compactionId,shadowedTokenCount}}];
    }
    if(event.type==='compaction/end' && compaction[0]?.data.compactionId===event.data.compactionId)compaction=[];
  }
  // Carry only small source facts when a standalone compaction crosses a page boundary.
  compaction=compaction.filter(event=>event.seq<replayFrom);
  const context=events.findLast(event=>event.type==='request/context');
  return {rootSessionId,throughSeq,replayFrom,modelVersion,model:modelAt(events,Infinity),
    ...(compaction.length ? {compaction} : {}),
    contextWindow:typeof context?.data.contextWindow==='number'?context.data.contextWindow:undefined};
}
