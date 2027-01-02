import type { ExternalCliMainRuntime } from '@nano/product-contracts';
import type { HostEventLedger } from '../ledger/event-ledger.js';
import type { CliWorkerLedgerStore, PersistedCliWorkerRecord, PersistedCliWorkerSummary, PersistedCliWorkerReport } from '../ledger/worker-ledger.js';
import type { WorkerThreadBinding } from './cli-worker-bridge.js';
import type { CliWorkerWorkEvent } from './cli-worker-work.js';

/** Persisted and hot-cache state fields of a managed CLI worker handle. */
export interface PersistableWorkerHandle {
  workerId: string;
  rootSessionId: string;
  agentId: string;
  label: string;
  runtime: ExternalCliMainRuntime;
  runtimeDisplayName?: string;
  cwd: string;
  requestedModel?: string;
  resolvedModel?: string;
  resolvedReasoningEffort?: string;
  requestedReasoningEffort?: string;
  hadThreadOrigin?: boolean;
  thread?: WorkerThreadBinding;
  pendingHandback?: Record<string, unknown>;
  settledTokens?: number;
  missingTokens?: boolean;
  switching?: boolean;
  state: 'starting' | 'running' | 'completed' | 'interrupted' | 'failed';
  activeCallId: string;
  launchedTurns: Set<string>;
  launchedTurnsCount: number;
  headSeq: number;
  reportsCount: number;
  createdAt: number;
  cliSessionId?: string;
  lastSummary: string;
  reports: PersistedCliWorkerReport[];
  events: CliWorkerWorkEvent[];
  driver?: unknown;
  bridge?: unknown;
  closing?: Promise<void>;
}

/**
 * Adapter bridging `LocalCliWorkers` hot in-memory handles with `CliWorkerLedgerStore`.
 *
 * Handles write-through metadata/report persistence, terminal hot-Map eviction,
 * cold hydration for `delegate(action='send'|'stop')`, and `read_worker` projection
 * while gracefully falling back to in-memory collections for minimal mock ledgers.
 */
export class CliWorkerPersistenceAdapter<H extends PersistableWorkerHandle> {
  constructor(
    private readonly options: {
      rootSessionId: string;
      ledger: HostEventLedger;
      nowMs: () => number;
    },
  ) {}

  /** Underlying SQLite worker store when backed by a real `HostEventLedger`. */
  get store(): CliWorkerLedgerStore | undefined {
    return (this.options.ledger as Partial<HostEventLedger> | undefined)?.cliWorkers;
  }

  /** Create, register in `hotMap`, and write-through a fresh starting worker handle. */
  create(
    hotMap: Map<string, H>,
    params: {
      workerId: string;
      agentId: string;
      label: string;
      runtime: ExternalCliMainRuntime;
      runtimeDisplayName?: string;
      cwd: string;
      requestedModel?: string;
      requestedReasoningEffort?: string;
      hadThreadOrigin: boolean;
      activeCallId: string;
    },
    extra?: Partial<H>,
  ): H {
    const base: PersistableWorkerHandle = {
      workerId: params.workerId,
      rootSessionId: this.options.rootSessionId,
      agentId: params.agentId,
      label: params.label,
      runtime: params.runtime,
      ...(params.runtimeDisplayName ? { runtimeDisplayName: params.runtimeDisplayName } : {}),
      cwd: params.cwd,
      ...(params.requestedModel ? { requestedModel: params.requestedModel } : {}),
      ...(params.requestedReasoningEffort ? { requestedReasoningEffort: params.requestedReasoningEffort } : {}),
      hadThreadOrigin: params.hadThreadOrigin,
      state: 'starting',
      activeCallId: params.activeCallId,
      launchedTurns: new Set<string>(),
      launchedTurnsCount: 0,
      headSeq: -1,
      reportsCount: 0,
      createdAt: this.options.nowMs(),
      lastSummary: '',
      reports: [],
      events: [],
    };
    const handle = (extra ? { ...base, ...extra } : base) as H;
    hotMap.set(params.workerId, handle);
    this.persist(handle);
    return handle;
  }

  /** Write-through current worker metadata into `cli_workers` when SQLite-backed. */
  persist(worker: H): void {
    const store = this.store;
    if (!store) return;
    store.upsertWorker({
      workerId: worker.workerId,
      rootSessionId: worker.rootSessionId,
      agentId: worker.agentId,
      label: worker.label,
      runtime: worker.runtime,
      ...(worker.runtimeDisplayName ? { runtimeDisplayName: worker.runtimeDisplayName } : {}),
      cwd: worker.cwd,
      resolvedModel: worker.resolvedModel,
      resolvedReasoningEffort: worker.resolvedReasoningEffort,
      ...(worker.requestedModel ? { requestedModel: worker.requestedModel } : {}),
      ...(worker.requestedReasoningEffort ? { requestedReasoningEffort: worker.requestedReasoningEffort } : {}),
      hadThreadOrigin: Boolean(worker.hadThreadOrigin),
      state: worker.state,
      ...(worker.cliSessionId ? { cliSessionId: worker.cliSessionId } : {}),
      lastSummary: worker.lastSummary,
      ...(worker.settledTokens !== undefined ? { settledTokens: worker.settledTokens } : {}),
      missingTokens: Boolean(worker.missingTokens),
      createdAt: worker.createdAt,
      updatedAt: this.options.nowMs(),
    });
  }

  /** Persist a parent-visible progress report to SQLite (or in-memory fallback). */
  recordReport(worker: H, reportId: string, text: string): void {
    const time = this.options.nowMs();
    const store = this.store;
    if (store) {
      store.appendReport(worker.workerId, { id: reportId, time, text });
      worker.reportsCount += 1;
      return;
    }
    worker.reports.push({ id: reportId, time, text });
    worker.reportsCount = worker.reports.length;
  }

  /** Evict a terminal, closed, unattached worker from the hot `Map` when SQLite-backed. */
  maybeEvict(hotMap: Map<string, H>, worker: H): void {
    if (!this.store) return;
    if (hotMap.get(worker.workerId) !== worker) return;
    if (worker.state === 'starting' || worker.state === 'running') return;
    if (worker.driver || worker.bridge || worker.closing) return;
    if (worker.thread || worker.switching || worker.pendingHandback) return;
    hotMap.delete(worker.workerId);
  }

  /** Hydrate a previously evicted worker from SQLite back into the hot `Map` for follow-up actions. */
  hydrate(hotMap: Map<string, H>, workerId: string): H | undefined {
    const store = this.store;
    if (!store) return undefined;
    const persisted = store.getWorker(workerId);
    if (!persisted || persisted.rootSessionId !== this.options.rootSessionId) return undefined;
    const base: PersistableWorkerHandle = {
      workerId: persisted.workerId,
      rootSessionId: persisted.rootSessionId,
      agentId: persisted.agentId,
      label: persisted.label,
      runtime: persisted.runtime,
      ...(persisted.runtimeDisplayName ? { runtimeDisplayName: persisted.runtimeDisplayName } : {}),
      cwd: persisted.cwd,
      resolvedModel: persisted.resolvedModel,
      resolvedReasoningEffort: persisted.resolvedReasoningEffort,
      ...(persisted.requestedModel ? { requestedModel: persisted.requestedModel } : {}),
      ...(persisted.requestedReasoningEffort ? { requestedReasoningEffort: persisted.requestedReasoningEffort } : {}),
      hadThreadOrigin: persisted.hadThreadOrigin,
      state: persisted.state,
      activeCallId: '',
      launchedTurns: new Set<string>(),
      launchedTurnsCount: persisted.launchedTurnsCount,
      headSeq: persisted.headSeq,
      reportsCount: store.countReports(workerId),
      createdAt: persisted.createdAt,
      ...(persisted.cliSessionId ? { cliSessionId: persisted.cliSessionId } : {}),
      lastSummary: persisted.lastSummary,
      ...(persisted.settledTokens !== undefined ? { settledTokens: persisted.settledTokens } : {}),
      missingTokens: persisted.missingTokens,
      reports: [],
      events: [],
    };
    const handle = base as H;
    hotMap.set(workerId, handle);
    return handle;
  }

  /** Resolve persisted state for a worker absent from the hot `Map` (without re-hydrating it). */
  lookupColdState(workerId: string): H['state'] | 'missing' {
    const persisted = this.store?.getWorker(workerId);
    return persisted?.rootSessionId === this.options.rootSessionId ? persisted.state : 'missing';
  }

  /** Project `read_worker` list or detail payload from SQLite + live hot handles (without re-populating `hotMap`). */
  read(hotMap: Map<string, H>, workerId: string | undefined, clean: (text: string) => string): Record<string, unknown> {
    const store = this.store;
    const rootId = this.options.rootSessionId;
    const project = (row: H | PersistedCliWorkerSummary | PersistedCliWorkerRecord) => {
      const live = hotMap.get(row.workerId);
      return {
        worker_id: row.workerId, label: clean(row.label), runtime: row.runtime, state: row.state,
        ...(live?.thread ? { thread_target: live.thread.target } : {}),
        summary: clean(row.lastSummary),
      };
    };
    if (!workerId) {
      const rows = store?.listWorkersForRoot(rootId) ?? [...hotMap.values()];
      return { workers: rows.filter(row => row.rootSessionId === rootId).map(row => ({
        ...project(row), reports_count: row.reportsCount,
      })) };
    }
    const row = store ? store.getWorker(workerId) : hotMap.get(workerId);
    if (!row || row.rootSessionId !== rootId) throw new Error('Worker not found or does not belong to this Global session');
    const reports = store?.listReports(workerId) ?? hotMap.get(workerId)?.reports ?? [];
    return { ...project(row), reports: reports.map(report => ({ ...report, text: clean(report.text) })) };
  }
}
