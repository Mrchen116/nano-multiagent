import { randomUUID } from 'node:crypto';
import type { RuntimeWorkerDetail } from '@nano/product-contracts';
import type { PersistedCliWorkerRecord } from '../ledger/worker-ledger.js';
import { extractToolSummary } from '../drivers/work-details.js';
import {
  MAX_STORED_ENTRY_CHARS, WorkerInspection, inspectionSummary, redactSecrets, sanitizeWorkerValue,
  type InspectionWorker, type WorkerHistoryEntry,
} from '../worker-inspection.js';
import type { CliWorkerPersistenceAdapter, PersistableWorkerHandle } from './cli-worker-persistence.js';

type Entry = Omit<WorkerHistoryEntry, 'seq' | 'time'>;

/** Inspect the owning session's durable facts without hydrating or resuming a driver. */
export class CliWorkerInspection<H extends PersistableWorkerHandle> {
  private readonly inspector: WorkerInspection<{ id: string }>;
  private readonly hasReply = new WeakSet<H>();

  constructor(
    private readonly rootId: string,
    private readonly hot: Map<string, H>,
    private readonly persistence: CliWorkerPersistenceAdapter<H>,
    private readonly now: () => number,
    private readonly redact?: (text: string) => string,
  ) {
    this.inspector = new WorkerInspection({
      listRecords: async id => {
        const rows = persistence.store?.listWorkersForRoot(id) ?? [...hot.values()];
        return rows.filter(row => row.rootSessionId === id).map(row => this.snapshot(row));
      },
      getRecord: async (id, workerId) => {
        const row = persistence.store ? persistence.store.getWorker(workerId) : hot.get(workerId);
        return row?.rootSessionId === id ? this.snapshot(row) : undefined;
      },
      getCliHistory: async workerId => persistence.store?.readHistory(workerId),
      redactTextForWorker: (_id, text) => this.redact?.(text) ?? text,
    }, root => {
      if (!root || root.id !== rootId) throw new Error('Worker inspection requires the owning session');
      return root;
    });
  }

  private clean(value: string) {
    return redactSecrets(sanitizeWorkerValue(this.redact?.(value) ?? value, Infinity)).text;
  }

  private snapshot(row: H | PersistedCliWorkerRecord): InspectionWorker {
    const live = this.hot.get(row.workerId);
    const failed = row.state === 'failed' || row.state === 'interrupted';
    return {
      workerId: row.workerId, rootId: row.rootSessionId, state: row.state,
      label: this.clean(row.label), runtime: row.runtime,
      runtimeDisplayName: row.runtimeDisplayName && this.clean(row.runtimeDisplayName),
      resolvedModel: row.resolvedModel ?? row.requestedModel,
      resolvedReasoningEffort: row.resolvedReasoningEffort ?? row.requestedReasoningEffort,
      turnCount: row.launchedTurnsCount, totalTokens: row.settledTokens, tokensPartial: row.missingTokens,
      createdAt: row.createdAt, updatedAt: 'updatedAt' in row ? row.updatedAt : row.createdAt,
      delegatedThreadTarget: live?.thread?.target,
      latestReport: failed ? undefined : row.lastSummary,
      latestError: failed ? row.lastSummary : undefined,
    };
  }

  async read(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    // Pre-upgrade clients sent exactly {} or { worker_id }. Never silently ignore a new option.
    if (Object.keys(args).every(key => key === 'worker_id')) {
      const id = args.worker_id;
      if (id !== undefined && (typeof id !== 'string' || !id.trim())) throw new Error('Invalid worker_id');
      return this.persistence.read(this.hot, id?.trim(), value => this.clean(value).slice(0, MAX_STORED_ENTRY_CHARS));
    }
    return this.inspector.execute({ id: this.rootId }, args);
  }

  private append(worker: H, entry: Entry) {
    // Filter before clipping so a credential straddling the storage boundary cannot leak.
    const text = this.clean(entry.text);
    const summary = entry.summary && this.clean(entry.summary);
    const redacted = text !== entry.text || summary !== entry.summary || /\[REDACTED/i.test(text);
    this.persistence.store?.appendHistory(worker.workerId, {
      ...entry, time: this.now(), text,
      ...(summary ? { summary: summary.slice(0, 240) } : {}),
      ...(redacted ? { redacted: true } : {}),
    });
  }

  /** Capture the actual assignment before a driver wraps it in instructions or replays it. */
  assignment(worker: H, prompt: string) {
    this.hasReply.delete(worker);
    this.append(worker, { kind: 'message', role: 'parent', dedupeKey: randomUUID(), text: prompt });
  }

  /** A host fallback is a system notice. Preserve the sender context of routed thread text. */
  threadInput(worker: H, mode: 'user_message' | 'fallback_notice', text: string) {
    this.hasReply.delete(worker);
    this.append(worker, {
      kind: mode === 'fallback_notice' ? 'system' : 'message',
      dedupeKey: randomUUID(), text: mode === 'user_message' ? `[Thread message]\n${text}` : text,
    });
  }

  report(worker: H, id: string, text: string) {
    this.append(worker, { kind: 'message', role: 'worker', via: 'report', dedupeKey: 'report:' + id, text });
    this.hasReply.add(worker);
  }

  finish(worker: H, text: string) {
    if (worker.state !== 'completed') {
      this.append(worker, { kind: 'system', status: 'error', dedupeKey: randomUUID(), text: text || worker.state });
    } else if (text && !this.hasReply.has(worker)) {
      // A driver may finish with a transport status after an explicit report. Only use
      // the settlement as a fallback when no worker response was emitted this turn.
      this.append(worker, { kind: 'message', role: 'worker', dedupeKey: randomUUID(), text });
    }
    this.hasReply.delete(worker);
  }

  /** Consume normalized details only. Raw provider payloads and private reasoning stay out. */
  detail(worker: H, { turnId, fact }: RuntimeWorkerDetail) {
    if (fact.type === 'message') {
      // User echoes include host guidance. Driver reports also arrive via onReport.
      if (fact.payload.role === 'system' && fact.payload.message_id?.startsWith('error:') && fact.payload.text) {
        this.append(worker, { kind: 'system', status: 'error', dedupeKey: randomUUID(), text: fact.payload.text });
      }
      if (fact.payload.role !== 'assistant' || !fact.payload.text) return;
      const text = fact.payload.text;
      this.append(worker, {
        kind: 'message', role: 'worker', text,
        dedupeKey: JSON.stringify(['message', turnId, fact.payload.message_id ?? randomUUID()]),
      });
      this.hasReply.add(worker);
      return;
    }
    if (fact.type !== 'tool_start' && fact.type !== 'tool_end') return;
    const { call_id, tool_name, presentation, is_error, duration_ms, reason_code } = fact.payload;
    const output = (presentation?.detail as { content?: unknown } | undefined)?.content;
    this.append(worker, {
      kind: 'tool', dedupeKey: JSON.stringify(['tool', turnId, call_id ?? randomUUID()]),
      toolName: tool_name && this.clean(tool_name), callId: call_id,
      status: fact.type === 'tool_start' ? 'running' : is_error ? 'error' : 'ok',
      summary: inspectionSummary(fact.payload.arguments, presentation?.summary ?? extractToolSummary(fact.payload.arguments)),
      text: sanitizeWorkerValue(output, Infinity),
      durationMs: duration_ms, reasonCode: reason_code && this.clean(reason_code),
    });
  }
}
