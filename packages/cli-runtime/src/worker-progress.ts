import { isNativeSubagentToolName } from './drivers/auth-probe.js';
import type { InspectionWorker, TraceItem } from './worker-inspection.js';

// A child may itself collaborate. Its management wire belongs to that child,
// including old history written before capture-time filtering was introduced.
const internalTools = new Set([
  'list_agents', 'list_agent_models', 'wait_agent', 'interrupt_agent',
  'send_input', 'send_message', 'agent_message', 'followup_task', 'resume_agent',
  'close_agent', 'delegate_worker', 'read_worker', 'collabagenttoolcall', 'taskoutput', 'taskstop',
]);

/** Identify internal collaboration tools independent of host namespace. */
export function internalWorkerTool(name: string | undefined): boolean {
  if (name === 'agent/message') return true;
  const tool = name?.trim().toLowerCase().split(/__|[./:]/).at(-1);
  return !!tool && (isNativeSubagentToolName(tool) || internalTools.has(tool) || tool.startsWith('subagent_'));
}

/** Exclude provider lifecycle receipts that carry no worker answer. */
export function workerAnswer(text: string) {
  return !!text.trim() && !/^(?:transport completed|.{1,80} turn (?:completed|success|end_turn|stop|max_tokens|max_turn_requests))\.?$/i.test(text.trim());
}

/** Attach each turn to its original input, even if another arrives mid-turn. */
export function visibleWork(items: TraceItem[]) {
  const turns = new Map<string, string | undefined>();
  let assignment: string | undefined;
  return items.filter(item => item.kind !== 'tool' || !internalWorkerTool(item.tool_name)).map(item => {
    const input = item.role === 'parent' || item.threadInput;
    if (input && item.previousTurn && !turns.has(item.previousTurn)) turns.set(item.previousTurn, assignment);
    if (input) assignment = item.item_id;
    const turn = item.turnId;
    // A new input sharing the active turn does not prove its output included it.
    if (turn && !turns.has(turn)) turns.set(turn, assignment);
    const id = turn && !input ? turns.get(turn) : assignment;
    return { ...item, assignment_id: id };
  });
}

/** Derive task progress separately from worker lifetime and delivery status. */
export function currentWork(row: InspectionWorker, items: ReturnType<typeof visibleWork>) {
  const input = items.findLast(item => item.role === 'parent' || item.threadInput);
  const scope = items.filter(item => item.assignment_id === input?.item_id);
  const failed = row.state === 'failed' || row.state === 'interrupted';
  const lastReply = scope.findLast(item => item.role === 'worker' && workerAnswer(item.text));
  // DSH can report the substantive answer to its parent and then simply say
  // "Done" to close that same turn. Preserve both, never prefer an older turn.
  const report = row.runtime === 'dsh' && lastReply?.turnId
    ? scope.findLast(item => item.via === 'report' && item.turnId === lastReply.turnId) ?? lastReply
    : lastReply;
  const error = scope.findLast(item => item.is_error || (failed && item.kind === 'tool' && item.status === 'error'));
  const waiting = row.waitingFor;
  const terminal = row.state === 'completed' && !waiting && !!input && lastReply?.final === true
    && scope.at(-1) === lastReply;
  const lateFailure = failed && items.some(item => item.is_error && item.assignment_id !== input?.item_id
    && input && item.seq > input.seq) && !error;
  const state = lateFailure ? 'unknown' : failed ? row.state : waiting ? 'waiting_for_' + waiting
    : terminal ? 'result_available' : row.state === 'completed' ? 'unknown' : 'working';
  // A bare acknowledgement adds no evidence. Keep distinct substantive answers
  // addressable even when an earlier same-turn report was only a progress update.
  const result = lastReply && report !== lastReply && /^(?:done|completed|已完成|完成)[.!。！]?$/i.test(lastReply.text.trim())
    ? report : lastReply;
  return { input, scope, report, error, state, terminal, resultId: terminal ? result?.item_id : undefined };
}

/** Track only live waits, never action details or a child's internal identifiers in the result. */
export class WorkerWaits {
  private readonly permissions = new Map<string, number>();
  private readonly parent = new Set<string>();
  private readonly dependencies = new Map<string, string>();

  async permission<T>(id: string, run: () => Promise<T>) {
    this.permissions.set(id, (this.permissions.get(id) ?? 0) + 1);
    try {
      return await run();
    } finally {
      const left = (this.permissions.get(id) ?? 1) - 1;
      if (left) this.permissions.set(id, left);
      else this.permissions.delete(id);
    }
  }

  report(id: string, kind: unknown) {
    if (kind === 'needs_parent' || kind === 'needs_decision') this.parent.add(id);
    else this.parent.delete(id);
  }

  dependency(runId: string, parent?: string) {
    if (parent) this.dependencies.set(runId, parent);
    else this.dependencies.delete(runId);
  }

  reason(id: string): InspectionWorker['waitingFor'] {
    if (this.permissions.has(id)) return 'approval';
    if (this.parent.has(id)) return 'parent';
    if ([...this.dependencies.values()].includes(id)) return 'dependencies';
    return undefined;
  }
}
