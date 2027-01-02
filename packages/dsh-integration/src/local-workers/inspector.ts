import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session';
import { SessionQueryError } from '@deepseek-ai/dsh-session-query';
import { stripContextItemId } from 'dsh-agent-context';
import { extractToolSummary } from './work-details.js';
import {
  internalWorkerTool, WorkerInspection, workerToolInput, workerIsoTime as isoTime, type InspectionWorker, type TraceItem,
  type WorkerReadSource, type WorkerUsageSnapshot,
} from '@nano/cli-runtime';
export {
  formatWorkerUsage, MAX_HISTORY_ENTRIES, MAX_STORED_ENTRY_CHARS, redactSecrets,
  sanitizeWorkerValue, SUMMARY_PREVIEW_CHARS, type WorkerHistoryEntry,
  type WorkerHistoryRecord, type WorkerUsageSnapshot,
} from '@nano/cli-runtime';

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
  commandExit: (event: SessionEvent) => Promise<number | undefined>,
): { items: TraceItem[]; usage: WorkerUsageSnapshot; updatedAt?: number } {
  const items: TraceItem[] = [];
  const toolByCallId = new Map<string, TraceItem>();
  let updatedAt: number | undefined;
  let activeTurn: string | undefined;

  for (const event of events) {
    if (event.seq < inheritedEventCount) continue;
    if (typeof event.surfaceOp === 'object' && event.surfaceOp?.op === 'replace') continue;
    if (typeof event.time === 'number' && Number.isFinite(event.time) && event.time > 0) {
      updatedAt = updatedAt === undefined ? event.time : Math.max(updatedAt, event.time);
    }

    if (event.type === 'turn/start') activeTurn = String(event.data.turn);
    if (event.type === 'turn/end') activeTurn = undefined;
    if (event.type === 'user/message') {
      const source = event.data.source;
      // Nested-agent mail and settlement notices belong to the worker only.
      if (source.kind !== 'user' && !(source.kind === 'agent-message' && source.senderSessionId === rootId)) continue;
      const rpc = 'rpcId' in source && typeof source.rpcId === 'string' ? source.rpcId : '';
      const threadInput = /^thread:.+:user_message$/.test(rpc);
      const notice = /^thread:.+:fallback_notice$/.test(rpc);
      const text = renderBlocks(event.data.content);
      if (!text) continue;
      items.push({
        item_id: `dsh:${event.seq}`,
        seq: event.seq,
        time: isoTime(event.time),
        kind: notice ? 'system' : 'message',
        ...(threadInput ? { threadInput: true } : notice ? {} : { role: 'parent' as const }),
        turnId: activeTurn,
        text,
      });
    } else if (event.type === 'tool/call') {
      // Providers may reuse call IDs across turns. A hidden call must not write
      // its result into a previous visible operation, even on malformed replay.
      const key = `${event.data.turn}:${event.data.callId}`;
      toolByCallId.delete(key);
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
        items.push({
          item_id: `dsh:${event.seq}`,
          seq: event.seq,
          time: isoTime(event.time),
          kind: 'message',
          role: 'worker',
          via: 'report', turnId: String(event.data.turn),
          text: record.message.trim(),
        });
        continue;
      }
      if (internalWorkerTool(event.data.name)) continue;
      const input = workerToolInput(event.data.name, parsed);
      const summary = input.evidence?.command_input?.slice(0, 120) ?? extractToolSummary(parsed);
      const item: TraceItem = {
        item_id: `dsh:${event.seq}`,
        seq: event.seq,
        time: isoTime(event.time),
        kind: 'tool',
        ...input,
        tool_name: event.data.name, turnId: String(event.data.turn),
        status: 'running',
        summary: summary ?? event.data.name,
        text: '',
      };
      toolByCallId.set(key, item);
      items.push(item);
    } else if (event.type === 'tool/result') {
      const existing = toolByCallId.get(`${event.data.turn}:${event.data.message.toolCallId}`);
      if (!existing) continue;
      const text = renderBlocks(event.data.message.content);
      if (existing.status === 'running') {
        const shell = existing.tool_name === 'bash' || existing.tool_name === 'pwsh';
        const nonZeroExit = shell && /\[exit code:\s*-?[1-9]\d*\]/.test(text);
        existing.status = event.data.message.isError || nonZeroExit ? 'error' : 'ok';
        existing.text = text;
        if (!text) existing.output_state = 'empty';
        // Only the executor's presentation records the exit. Terminal text is untrusted.
        if (shell) {
          existing.readExitCode = () => commandExit(event);
        }
        const started = existing.time && Date.parse(existing.time);
        if (typeof started === 'number' && event.time >= started) existing.duration_ms = event.time - started;
        existing.changeSeq = event.seq;
      }
    } else if (event.type === 'assistant/message') {
      const text = renderBlocks(event.data.message.content);
      if (!text) continue;
      const prev = items.at(-1);
      if (prev?.kind === 'message' && prev.role === 'worker' && prev.turnId === String(event.data.turn)
          && prev.text.trim() === text.trim()) {
        if (!prev.final) {
          prev.final = true;
          prev.changeSeq = event.seq;
        }
        continue;
      }
      items.push({
        item_id: `dsh:${event.seq}`,
        seq: event.seq,
        time: isoTime(event.time),
        kind: 'message',
        role: 'worker', turnId: String(event.data.turn), final: true,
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
        is_error: true, turnId: String(event.data.turn),
        text: message,
      });
    }
  }

  return { items, usage: computeDshUsage(events, inheritedEventCount), updatedAt };
}

export class WorkerInspector extends WorkerInspection<Agent> {
  presentCommand?: (sessionId: string, event: SessionEvent) => Promise<SessionEvent>;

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
      const commandExit = async (event: SessionEvent) => {
        const view = await this.presentCommand?.(sessionId, event);
        const code = (view?.data as { nanoToolView?: { commandExitCode?: number | null } } | undefined)
          ?.nanoToolView?.commandExitCode;
        return typeof code === 'number' && Number.isSafeInteger(code) ? code : undefined;
      };
      const live = this.ctx.sessions.get(sessionId);
      if (live) {
        const projected = projectDshSession(root.id, live.snapshotEvents(), live.inheritedEventCount, commandExit);
        return { ...projected, historyTruncated: false };
      }
      try {
        using observation = await this.ctx.sessionQuery.observeSession(sessionId, { projectionMode: 'none' });
        const projected = projectDshSession(root.id, observation.events, observation.inheritedEventCount, commandExit);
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
