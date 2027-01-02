import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { isPrincipalSource } from '../input-source.js';

/** Host-delivered reports have the same evidentiary role as native child messages. */
export function isWorkerReport(source: import('@deepseek-ai/dsh-llm').MessageSource): boolean {
  return source.kind === 'nano-system' && source.channel === 'worker-report';
}

/** Passive Task-Graph updates injected into the session carry authoritative status and human decision feedback. */
export function isTaskContext(source: import('@deepseek-ai/dsh-llm').MessageSource): boolean {
  return source.kind === 'nano-system' && (source.channel === 'task-context' || source.channel === 'task-notice' || 'taskSignals' in source);
}

export interface SafeBoundaryAnomaly {
  seq: number;
  kind: 'tool_not_started_result' | 'closed_turn_unclosed_call' | 'unpaired_result';
  toolCallId?: string;
  toolName?: string;
}

export interface SafeBoundaryResult {
  through: number;
  time: number;
  anomalies: SafeBoundaryAnomaly[];
  blocked?: { seq: number; reason: string };
}

export type BoundaryStepOutcome =
  | { kind: 'replace' }
  | { kind: 'assistant_declared' }
  | { kind: 'tool_call'; callId: string; toolName: string }
  | { kind: 'paired_result'; callId: string; toolName: string }
  | { kind: 'tool_not_started_result'; callId: string; toolName: string }
  | { kind: 'unpaired_result'; callId: string; reason: string }
  | { kind: 'turn_closed'; unclosedCallIds: string[] }
  | { kind: 'step_boundary'; safe: boolean }
  | { kind: 'other' };

/**
 * Single pure state machine shared by `safeBoundary`, `qualifiedEvents`, `MemorySources.freeze`,
 * and `MemorySources.children` so source-cut calculation and batch freezing never disagree on
 * `TOOL_NOT_STARTED` interrupted results, closed-turn unclosed calls, or real unpaired anomalies.
 */
export function createBoundaryTracker() {
  const pending = new Set<string>();
  const startedCalls = new Map<string, string>();
  const declaredCalls = new Map<string, string>();
  const anomalies: SafeBoundaryAnomaly[] = [];
  let blocked: { seq: number; reason: string } | undefined;
  let through = -1;
  let time = 0;

  const closeOpenTurn = (seq: number): string[] => {
    const unclosed = [...pending];
    if (unclosed.length > 0) {
      for (const callId of unclosed) {
        anomalies.push({
          seq,
          kind: 'closed_turn_unclosed_call',
          toolCallId: callId,
          toolName: startedCalls.get(callId) ?? declaredCalls.get(callId),
        });
      }
      pending.clear();
    }
    declaredCalls.clear();
    return unclosed;
  };

  return {
    observe(event: SessionEvent): BoundaryStepOutcome {
      if (event.type === 'tool/result' && typeof event.surfaceOp === 'object' && event.surfaceOp.op === 'replace') {
        return { kind: 'replace' };
      }
      if (event.type === 'turn/start') {
        const unclosed = closeOpenTurn(event.seq);
        return unclosed.length ? { kind: 'turn_closed', unclosedCallIds: unclosed } : { kind: 'other' };
      }
      if (event.type === 'turn/end') {
        const unclosed = closeOpenTurn(event.seq);
        return unclosed.length ? { kind: 'turn_closed', unclosedCallIds: unclosed } : { kind: 'other' };
      }
      if (event.type === 'assistant/message') {
        for (const block of event.data.message.content) {
          if (block.type === 'tool-call' && typeof block.id === 'string') {
            declaredCalls.set(block.id, typeof block.name === 'string' ? block.name : '');
          }
        }
        return { kind: 'assistant_declared' };
      }
      if (event.type === 'tool/call') {
        pending.add(event.data.callId);
        startedCalls.set(event.data.callId, event.data.name);
        declaredCalls.delete(event.data.callId);
        return { kind: 'tool_call', callId: event.data.callId, toolName: event.data.name };
      }
      if (event.type === 'tool/result') {
        const callId = event.data.message.toolCallId;
        if (pending.delete(callId)) {
          return { kind: 'paired_result', callId, toolName: startedCalls.get(callId) ?? '' };
        }
        if (declaredCalls.has(callId)) {
          const toolName = declaredCalls.get(callId) ?? '';
          declaredCalls.delete(callId);
          anomalies.push({ seq: event.seq, kind: 'tool_not_started_result', toolCallId: callId, toolName });
          return { kind: 'tool_not_started_result', callId, toolName };
        }
        const reason = `Unpaired tool/result for callId "${callId}" at seq ${event.seq}; source prefix is incomplete.`;
        anomalies.push({ seq: event.seq, kind: 'unpaired_result', toolCallId: callId });
        blocked = { seq: event.seq, reason };
        return { kind: 'unpaired_result', callId, reason };
      }
      if (event.type === 'step/end') {
        if (pending.size === 0) {
          through = event.seq;
          time = event.time;
          return { kind: 'step_boundary', safe: true };
        }
        return { kind: 'step_boundary', safe: false };
      }
      return { kind: 'other' };
    },
    pendingCount: () => pending.size,
    result: (): SafeBoundaryResult => ({ through, time, anomalies: [...anomalies], ...(blocked ? { blocked } : {}) }),
  };
}

/** Keep original event identity while selecting model-visible messages and paired tool records. */
export function qualifiedEvents(events: readonly SessionEvent[]): SessionEvent[] {
  const tracker = createBoundaryTracker();
  const output: SessionEvent[] = [];
  for (const original of events) {
    if (typeof original.surfaceOp === 'object' && original.surfaceOp.op === 'replace') continue;
    const outcome = tracker.observe(original);
    const event = structuredClone(original);
    if (event.type === 'user/message') {
      const source = event.data.source;
      if (!isPrincipalSource(source) && source.kind !== 'user' && source.kind !== 'agent-message' && source.kind !== 'subagent-settled' && !isWorkerReport(source) && !isTaskContext(source)) continue;
      output.push({ ...event, data: { ...event.data, content: event.data.content.filter(block => block.type !== 'reasoning') } });
      continue;
    }
    if (event.type === 'assistant/message') {
      const content = event.data.message.content.filter(block => block.type === 'text' || block.type === 'tool-call' && block.name !== 'read_handoff');
      if (content.length) output.push({ ...event, data: { ...event.data, message: { ...event.data.message, content } } });
      continue;
    }
    if (event.type === 'tool/call') {
      if (event.data.name === 'read_handoff') continue;
      output.push(event);
      continue;
    }
    if (event.type === 'tool/result') {
      if ((outcome.kind === 'paired_result' || outcome.kind === 'tool_not_started_result') && outcome.toolName !== 'read_handoff') {
        output.push(event);
      }
      continue;
    }
    // Window markers preserve native history locators; they carry no business claims.
    if (event.type === 'compaction/start' || event.type === 'compaction/end') {
      output.push(event);
      continue;
    }
    if (event.type === 'compaction/summary') {
      output.push({ ...event, data: { ...event.data, summary: [] } });
    }
  }
  return output;
}

/** Last complete paired step at the time boundary, tolerating official TOOL_NOT_STARTED and closed-turn gaps. */
export function safeBoundary(events: readonly SessionEvent[], cutoff = Infinity): SafeBoundaryResult {
  const tracker = createBoundaryTracker();
  for (const event of events) {
    if (!Number.isFinite(event.time) || event.time > cutoff) break;
    const outcome = tracker.observe(event);
    if (outcome.kind === 'unpaired_result') break;
  }
  return tracker.result();
}

/** Strip a `:threadId` suffix from non-external IM conversation targets to resolve the base conversation ID. */
export function normalizeConversationTarget(target: string): string {
  return target && !target.startsWith('external:') && target.includes(':')
    ? target.slice(0, target.indexOf(':'))
    : target;
}

/** Original conversation IDs from already-qualified material, never model-supplied scope. */
export function sourceConversations(events: readonly SessionEvent[]): string[] {
  const conversations = new Set<string>();
  const calls = new Map<string, string>();
  for (const event of events) {
    if (event.type === 'user/message' && 'conversationId' in event.data.source) conversations.add(String(event.data.source.conversationId));
    if (event.type === 'tool/call') calls.set(event.data.callId, event.data.name);
    if (event.type !== 'tool/result' || !['inbox', 'conversations', 'read_messages', 'search_messages'].includes(calls.get(event.data.message.toolCallId) ?? '')) continue;
    try {
      const body = JSON.parse(event.data.message.content.filter(block => block.type === 'text').map(block => block.text).join('\n'));
      if (Array.isArray(body.messages)) for (const message of body.messages) {
        const raw = String(message.source?.conversation_id ?? body.parent_target ?? message.conversation_id ?? message.target ?? body.conversation_id ?? body.target ?? body.source ?? '');
        const base = normalizeConversationTarget(raw);
        if (base) conversations.add(base);
      }
    } catch { /* The original result remains in the trajectory even without an IM index. */ }
  }
  return [...conversations];
}
