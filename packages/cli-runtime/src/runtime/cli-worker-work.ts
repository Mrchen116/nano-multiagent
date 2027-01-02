import { randomUUID } from 'node:crypto';
import type {
  ExternalCliMainRuntime,
  RuntimeWorkerDetail,
  RuntimeWorkCatalog,
  RuntimeWorkPage,
} from '@nano/product-contracts';
import type { HostEventLedger } from '../ledger/event-ledger.js';
import type { CliWorkerLedgerStore, PersistedCliWorkerRecord } from '../ledger/worker-ledger.js';

/** Default page size for `session.work.children` pagination. */
export const DEFAULT_WORK_CHILDREN_PAGE_SIZE = 100;

/** Default page size for `session.work.child` event pagination. */
export const DEFAULT_WORK_EVENTS_PAGE_SIZE = 200;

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
  launchedTurnsCount?: number;
  headSeq?: number;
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

/** Project one persisted CLI worker row into a `RuntimeWorkCatalog` child entry. */
export function projectPersistedWorkChild(
  worker: PersistedCliWorkerRecord,
): RuntimeWorkCatalog['children'][number] {
  return {
    kind: 'child',
    nativeWorker: true,
    id: worker.workerId,
    parentId: worker.rootSessionId,
    label: worker.label,
    mode: worker.runtime,
    depth: 1,
    activity: worker.state,
    throughSeq: worker.headSeq,
    modelVersion: '0:0',
  };
}

/** Project a paginated `RuntimeWorkCatalog` directly from `CliWorkerLedgerStore`. */
export function projectPersistedWorkChildren(
  store: CliWorkerLedgerStore,
  rootSessionId: string,
  afterId?: string,
  limit = DEFAULT_WORK_CHILDREN_PAGE_SIZE,
): RuntimeWorkCatalog {
  const { workers, next } = store.listWorkersPageForRoot(rootSessionId, afterId, limit);
  return {
    children: workers.map(projectPersistedWorkChild),
    ...(next ? { next } : {}),
  };
}

/** Project a paginated `RuntimeWorkPage` directly from `CliWorkerLedgerStore`. */
export function projectPersistedWorkChildPage(
  store: CliWorkerLedgerStore,
  rootSessionId: string,
  childId: string,
  afterSeq = -1,
  limit = DEFAULT_WORK_EVENTS_PAGE_SIZE,
): RuntimeWorkPage {
  const normalized = Math.max(-1, afterSeq);
  const meta = store.getWorker(childId);
  if (!meta || meta.rootSessionId !== rootSessionId) {
    return {
      durable: true,
      events: [],
      modelRuns: [],
      modelVersion: '0:0',
      throughSeq: normalized,
      more: false,
    };
  }
  const { events, throughSeq, more } = store.readEventsPage(childId, normalized, limit);
  return {
    durable: true,
    events,
    modelRuns: [],
    modelVersion: '0:0',
    throughSeq,
    more,
  };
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

  private get workerStore(): CliWorkerLedgerStore | undefined {
    return (this.options.ledger as Partial<HostEventLedger> | undefined)?.cliWorkers;
  }

  /** Append one raw work-view event (written through to SQLite when backed by `HostEventLedger`). */
  appendEvent(worker: CliWorkerWorkHandle, type: string, data: Record<string, unknown>, time = Date.now()): void {
    const store = this.workerStore;
    if (store) {
      const event = store.appendEvent(worker.workerId, type, data, time);
      worker.headSeq = event.seq;
      return;
    }
    const seq = worker.events.length;
    worker.events.push({ seq, time, type, data });
    worker.headSeq = seq;
  }

  /** Record a sanitized driver detail event, updating launch deduplication and work messages. */
  recordDetail(worker: CliWorkerWorkHandle, rawDetail: RuntimeWorkerDetail, callId: string): void {
    const detail = sanitizeWorkerStructuredValue(rawDetail, this.options.redact, this.options.redactJson);
    const fact = detail.fact;
    if (fact.type === 'turn_started' && detail.turnId) {
      const store = this.workerStore;
      if (store) {
        const { inserted, launchedTurnsCount } = store.recordTurn(worker.workerId, detail.turnId);
        worker.launchedTurnsCount = launchedTurnsCount;
        if (inserted) {
          this.emitChange(worker, callId, undefined, undefined, { callId, turnId: detail.turnId });
        }
      } else if (!worker.launchedTurns.has(detail.turnId)) {
        worker.launchedTurns.add(detail.turnId);
        worker.launchedTurnsCount = worker.launchedTurns.size;
        this.emitChange(worker, callId, undefined, undefined, { callId, turnId: detail.turnId });
      }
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

  /** Project a paginated Work UI child catalog for managed external CLI workers of this root. */
  listWorkChildren(
    workers: Iterable<CliWorkerWorkHandle>,
    afterId?: string,
    limit = DEFAULT_WORK_CHILDREN_PAGE_SIZE,
  ): RuntimeWorkCatalog {
    const store = this.workerStore;
    if (store) {
      return projectPersistedWorkChildren(store, this.options.rootSessionId, afterId, limit);
    }
    const pageSize = Math.max(1, Math.trunc(limit));
    const all = [...workers];
    let startIndex = 0;
    if (afterId) {
      const idx = all.findIndex(w => w.workerId === afterId);
      if (idx < 0) return { children: [] };
      startIndex = idx + 1;
    }
    const remaining = all.slice(startIndex);
    const hasMore = remaining.length > pageSize;
    const slice = hasMore ? remaining.slice(0, pageSize) : remaining;
    const next = hasMore ? slice[slice.length - 1]!.workerId : undefined;
    return {
      children: slice.map(w => ({
        kind: 'child',
        nativeWorker: true,
        id: w.workerId,
        parentId: w.rootSessionId,
        label: w.label,
        mode: w.runtime,
        depth: 1,
        activity: w.state,
        throughSeq: w.headSeq !== undefined ? w.headSeq : (w.events.length > 0 ? w.events.at(-1)!.seq : -1),
        modelVersion: '0:0',
      })),
      ...(next ? { next } : {}),
    };
  }

  /** Project a paged Work UI event slice for one managed external CLI worker. */
  workChildPage(
    workerOrId: CliWorkerWorkHandle | string | undefined,
    afterSeq = -1,
    limit = DEFAULT_WORK_EVENTS_PAGE_SIZE,
  ): RuntimeWorkPage {
    const store = this.workerStore;
    const normalized = Math.max(-1, afterSeq);
    if (store) {
      const childId = typeof workerOrId === 'string' ? workerOrId : workerOrId?.workerId;
      if (!childId) {
        return {
          durable: true,
          events: [],
          modelRuns: [],
          modelVersion: '0:0',
          throughSeq: normalized,
          more: false,
        };
      }
      return projectPersistedWorkChildPage(store, this.options.rootSessionId, childId, normalized, limit);
    }
    const worker = typeof workerOrId === 'string' ? undefined : workerOrId;
    const pageSize = Math.max(1, Math.trunc(limit));
    const filtered = worker ? worker.events.filter(e => e.seq > normalized) : [];
    const more = filtered.length > pageSize;
    const events = more ? filtered.slice(0, pageSize) : filtered;
    const throughSeq = events.length > 0 ? events.at(-1)!.seq : normalized;
    return {
      durable: true,
      events,
      modelRuns: [],
      modelVersion: '0:0',
      throughSeq,
      more,
    };
  }
}
