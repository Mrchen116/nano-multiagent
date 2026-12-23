import { randomUUID } from 'node:crypto';
import type {
  ExternalCliMainRuntime,
  RuntimeWorkerDetail,
  RuntimeWorkCatalog,
  RuntimeWorkPage,
} from '@nano/product-contracts';
import type { HostEventLedger } from '../ledger/event-ledger.js';

/** Single projected work event recorded for an external CLI worker child. */
export interface CliWorkerWorkEvent {
  seq: number;
  time: number;
  type: string;
  data: Record<string, unknown>;
}

/** Minimal worker view needed to project work catalog/pages and record ledger updates. */
export interface CliWorkerWorkHandle {
  workerId: string;
  rootSessionId: string;
  label: string;
  runtime: ExternalCliMainRuntime;
  runtimeDisplayName?: string;
  state: 'starting' | 'running' | 'completed' | 'interrupted' | 'failed';
  launchedTurns: Set<string>;
  events: CliWorkerWorkEvent[];
}

/** Sink and redaction options for `CliWorkerWorkRecorder`. */
export interface CliWorkerWorkRecorderOptions {
  rootSessionId: string;
  ledger: HostEventLedger;
  onWorkChanged: (sessionId: string) => void;
  redact?: (text: string) => string;
  redactJson?: <T>(value: T) => T;
}

/**
 * Recursively redact strings inside a structured worker detail payload.
 *
 * Args:
 *   value: Arbitrary structured payload emitted by a worker driver.
 *   redact: Optional string redactor.
 *   redactJson: Optional structured JSON redactor (takes precedence when provided).
 * Returns:
 *   Sanitized copy of `value` when a redactor is configured; otherwise `value` unchanged.
 */
export function sanitizeWorkerStructuredValue<T>(
  value: T,
  redact?: (text: string) => string,
  redactJson?: <TValue>(item: TValue) => TValue,
): T {
  if (redactJson) return redactJson(value);
  if (!redact) return value;
  const walk = (item: unknown): unknown => {
    if (typeof item === 'string') return redact(item);
    if (Array.isArray(item)) return item.map(walk);
    if (item && typeof item === 'object') {
      return Object.fromEntries(
        Object.entries(item as Record<string, unknown>).map(([k, v]) => [k, walk(v)]),
      );
    }
    return item;
  };
  return walk(value) as T;
}

/**
 * Records sanitized external CLI worker progress into the host event ledger and
 * projects Work UI child catalogs and paged event streams.
 */
export class CliWorkerWorkRecorder {
  constructor(private readonly options: CliWorkerWorkRecorderOptions) {}

  /** Append one raw work-view event to `worker.events`. */
  appendEvent(worker: CliWorkerWorkHandle, type: string, data: Record<string, unknown>): void {
    const seq = worker.events.length;
    worker.events.push({ seq, time: Date.now(), type, data });
  }

  /** Record a sanitized driver detail event, updating launch deduplication and work messages. */
  recordDetail(worker: CliWorkerWorkHandle, rawDetail: RuntimeWorkerDetail, callId: string): void {
    const detail = sanitizeWorkerStructuredValue(rawDetail, this.options.redact, this.options.redactJson);
    const fact = detail.fact;
    if (fact.type === 'turn_started' && detail.turnId && !worker.launchedTurns.has(detail.turnId)) {
      worker.launchedTurns.add(detail.turnId);
      this.emitChange(worker, callId, undefined, undefined, { callId, turnId: detail.turnId });
    }
    if (fact.type === 'message' && typeof fact.payload.text === 'string') {
      const role = fact.payload.role === 'user' ? 'user/message' : 'assistant/message';
      this.appendEvent(
        worker,
        role,
        role === 'user/message'
          ? { id: randomUUID(), source: { kind: 'system' }, content: [{ type: 'text', text: fact.payload.text }] }
          : { turn: 1, message: { id: randomUUID(), content: [{ type: 'text', text: fact.payload.text }] } },
      );
    }
    this.emitChange(worker, callId, detail as unknown as Record<string, unknown>);
  }

  /** Emit a worker state/detail/usage/launch change into the host event ledger and notify observers. */
  emitChange(
    worker: CliWorkerWorkHandle,
    callId: string,
    detail?: Record<string, unknown>,
    turnUsage?: { id: string; totalTokens: number | null },
    launch?: { callId: string; turnId: string },
  ): void {
    this.options.ledger.recordWorkerChange(this.options.rootSessionId, {
      id: randomUUID(),
      time: Date.now(),
      workerId: worker.workerId,
      rootId: worker.rootSessionId,
      callId,
      label: worker.label,
      runtime: worker.runtime,
      ...(worker.runtimeDisplayName ? { runtimeDisplayName: worker.runtimeDisplayName } : {}),
      state: worker.state,
      ...(detail ? { detail } : {}),
      ...(turnUsage ? { turnUsage } : {}),
      ...(launch ? { launch } : {}),
    });
    this.options.onWorkChanged(this.options.rootSessionId);
  }

  /** Project the Work UI child catalog for all managed external CLI workers of this root. */
  listWorkChildren(workers: Iterable<CliWorkerWorkHandle>): RuntimeWorkCatalog {
    return {
      children: [...workers].map(w => ({
        kind: 'child',
        nativeWorker: true,
        id: w.workerId,
        parentId: w.rootSessionId,
        label: w.label,
        mode: w.runtime,
        depth: 1,
        activity: w.state,
        throughSeq: w.events.length,
        modelVersion: '0:0',
      })),
    };
  }

  /** Project a paged Work UI event slice for one managed external CLI worker. */
  workChildPage(worker: CliWorkerWorkHandle | undefined, afterSeq = -1): RuntimeWorkPage {
    const normalized = Math.max(-1, afterSeq);
    const events = worker ? worker.events.filter(e => e.seq > normalized) : [];
    const throughSeq = events.length > 0 ? events.at(-1)!.seq : normalized;
    return {
      durable: true,
      events,
      modelRuns: [],
      modelVersion: '0:0',
      throughSeq,
      more: false,
    };
  }
}
