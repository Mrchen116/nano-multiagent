import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session';
import { SessionQueryError } from '@deepseek-ai/dsh-session-query';
import { stripContextItemId } from 'dsh-agent-context';
import { extractToolSummary } from './work-details.js';
import {
  WorkerInspection, workerIsoTime as isoTime, type InspectionWorker, type TraceItem,
  type WorkerReadSource, type WorkerUsageSnapshot,
} from '@nano/cli-runtime';
export {
  formatWorkerUsage, MAX_HISTORY_ENTRIES, MAX_STORED_ENTRY_CHARS, redactSecrets,
  sanitizeWorkerValue, SUMMARY_PREVIEW_CHARS, type WorkerHistoryEntry,
  type WorkerHistoryRecord, type WorkerUsageSnapshot,
} from '@nano/cli-runtime';

const EXCLUDED_DSH_USER_SOURCES = new Set([
  'agent-instructions',
  'agent-context',
  'runtime-context',
  'skill-catalog',
  'skill-invocation',
  'working-directory',
  'compact-checkpoint',
  'model-selection',
  'tool-registry',
  'action-cards',
  'ptc-mode',
  'plan-mode',
]);

function renderBlocks(blocks: readonly ContentBlock[]): string {
  const parts: string[] = [];
  for (const block of stripContextItemId(blocks)) {
    if (block.type === 'text' && block.text) {
      parts.push(block.text);
    } else if (block.type === 'image') {
      parts.push('[image omitted]');
    }
  }
  return parts.join('\n').trim();
}

function parseArgs(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/** Synchronously compute settled turn count and accumulated token usage from DSH own events. */
export function computeDshUsage(
  events: readonly SessionEvent[],
  inheritedEventCount: number,
  includeInFlightTurn = false,
): WorkerUsageSnapshot {
  const turnTokens = new Map<number, { sum: number; missing: boolean; seen: boolean }>();
  const settledTurns = new Set<number>();
  let turnCount = 0;
  let totalTokens: number | undefined;
  let tokensPartial = false;

  for (const event of events) {
    if (event.seq < inheritedEventCount) continue;
    if (typeof event.surfaceOp === 'object' && event.surfaceOp?.op === 'replace') continue;
    if (event.type === 'assistant/message') {
      const turn = event.data.turn;
      const bucket = turnTokens.get(turn) ?? { sum: 0, missing: false, seen: false };
      const tokens = event.data.usage?.totalTokens;
      if (typeof tokens === 'number' && Number.isFinite(tokens) && tokens >= 0) {
        bucket.sum += tokens;
        bucket.seen = true;
      } else {
        bucket.missing = true;
      }
      turnTokens.set(turn, bucket);
    } else if (event.type === 'turn/end') {
      turnCount++;
      settledTurns.add(event.data.turn);
      const bucket = turnTokens.get(event.data.turn);
      if (bucket?.seen) {
        totalTokens = (totalTokens ?? 0) + bucket.sum;
        if (bucket.missing) tokensPartial = true;
      } else {
        tokensPartial = true;
      }
    }
  }

  if (includeInFlightTurn) {
    for (const [turn, bucket] of turnTokens) {
      if (settledTurns.has(turn)) continue;
      turnCount++;
      if (bucket.seen) {
        totalTokens = (totalTokens ?? 0) + bucket.sum;
        if (bucket.missing) tokensPartial = true;
      } else {
        tokensPartial = true;
      }
    }
  }

  return {
    turnCount,
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(tokensPartial ? { tokensPartial: true } : {}),
  };
}

function projectDshSession(
  rootId: string,
  events: readonly SessionEvent[],
  inheritedEventCount: number,
): { items: TraceItem[]; usage: WorkerUsageSnapshot; updatedAt?: number } {
  const items: TraceItem[] = [];
  const toolByCallId = new Map<string, TraceItem>();
  const parentReportCallIds = new Set<string>();
  let updatedAt: number | undefined;

  for (const event of events) {
    if (event.seq < inheritedEventCount) continue;
    if (typeof event.surfaceOp === 'object' && event.surfaceOp?.op === 'replace') continue;
    if (typeof event.time === 'number' && Number.isFinite(event.time) && event.time > 0) {
      updatedAt = updatedAt === undefined ? event.time : Math.max(updatedAt, event.time);
    }

    if (event.type === 'user/message') {
      const source = event.data.source;
      if (EXCLUDED_DSH_USER_SOURCES.has(source.kind)) continue;
      const text = renderBlocks(event.data.content);
      if (!text) continue;
      const isParent =
        source.kind === 'user' ||
        (source.kind === 'agent-message' && source.senderSessionId === rootId);
      items.push({
        item_id: `dsh:${event.seq}`,
        seq: event.seq,
        time: isoTime(event.time),
        kind: isParent ? 'message' : 'system',
        ...(isParent ? { role: 'parent' as const } : {}),
        text,
      });
    } else if (event.type === 'tool/call') {
      const parsed = parseArgs(event.data.arguments);
      const record = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : undefined;
      const target = record?.agent_id ?? record?.agent;
      if (
        event.data.name === 'send_message' &&
        (target === rootId || target === 'lead') &&
        typeof record?.message === 'string' &&
        record.message.trim()
      ) {
        parentReportCallIds.add(event.data.callId);
        items.push({
          item_id: `dsh:${event.seq}`,
          seq: event.seq,
          time: isoTime(event.time),
          kind: 'message',
          role: 'worker',
          via: 'report',
          text: record.message.trim(),
        });
        continue;
      }
      const summary = extractToolSummary(parsed);
      const item: TraceItem = {
        item_id: `dsh:${event.seq}`,
        seq: event.seq,
        time: isoTime(event.time),
        kind: 'tool',
        tool_name: event.data.name,
        status: 'running',
        summary: summary ?? event.data.name,
        text: '',
      };
      toolByCallId.set(event.data.callId, item);
      items.push(item);
    } else if (event.type === 'tool/result') {
      const callId = event.data.message.toolCallId;
      if (parentReportCallIds.has(callId)) continue;
      const existing = toolByCallId.get(callId);
      const text = renderBlocks(event.data.message.content);
      if (existing) {
        const nonZeroBash =
          existing.tool_name === 'bash' && /\[exit code:\s*[1-9]\d*\]/.test(text);
        existing.status = event.data.message.isError || nonZeroBash ? 'error' : 'ok';
        existing.text = text;
      }
    } else if (event.type === 'assistant/message') {
      const text = renderBlocks(event.data.message.content);
      if (!text) continue;
      const prev = items.at(-1);
      if (prev?.kind === 'message' && prev.role === 'worker' && prev.text.trim() === text.trim()) {
        continue;
      }
      items.push({
        item_id: `dsh:${event.seq}`,
        seq: event.seq,
        time: isoTime(event.time),
        kind: 'message',
        role: 'worker',
        text,
      });
    } else if (event.type === 'turn/end' && event.data.reason.kind !== 'completed') {
      const reason = event.data.reason;
      const message =
        'error' in reason && reason.error
          ? String(reason.error)
          : `Turn ended with reason: ${reason.kind}`;
      items.push({
        item_id: `dsh:${event.seq}`,
        seq: event.seq,
        time: isoTime(event.time),
        kind: 'system',
        is_error: true,
        text: message,
      });
    }
  }

  return { items, usage: computeDshUsage(events, inheritedEventCount), updatedAt };
}

export class WorkerInspector extends WorkerInspection<Agent> {
  constructor(private readonly ctx: Context, workers: WorkerReadSource, bound: (rootId: string) => boolean) {
    super(workers, root => {
      if (!root || root.session.header.origin === 'subagent') {
        throw new Error('Only the Global root can read workers');
      }
      if (!bound(root.id)) throw new Error('Worker inspection requires the bound Global root');
      return root;
    });
  }

  protected override async loadTrace(
    root: Agent,
    row: InspectionWorker,
  ): Promise<{
    items: TraceItem[];
    usage?: WorkerUsageSnapshot;
    updatedAt?: number;
    historyTruncated: boolean;
  }> {
    if (row.runtime === 'dsh') {
      const sessionId = SessionId(row.workerId);
      const live = this.ctx.sessions.get(sessionId);
      if (live) {
        const projected = projectDshSession(root.id, live.snapshotEvents(), live.inheritedEventCount);
        return { ...projected, historyTruncated: false };
      }
      try {
        using observation = await this.ctx.sessionQuery.observeSession(sessionId, { projectionMode: 'none' });
        const projected = projectDshSession(root.id, observation.events, observation.inheritedEventCount);
        return { ...projected, historyTruncated: false };
      } catch (error) {
        if (error instanceof SessionQueryError && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
          return { items: [], historyTruncated: false };
        }
        throw error;
      }
    }
    return super.loadTrace(root, row);
  }
}
