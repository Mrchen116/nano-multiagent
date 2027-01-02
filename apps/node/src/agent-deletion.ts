import { DatabaseSync } from 'node:sqlite';
import type { AgentDeletionFailureStage, AgentDeletionIntent, AgentDeletionState } from '@nano/product-contracts';

interface DeletionPlan extends Record<string, unknown> {
  sessionIds: string[];
}
export interface AgentDeletionReceipt {
  intent: AgentDeletionIntent;
  plan?: DeletionPlan;
  /** Durable marker written immediately before `purge()` begins; forbids rollback even if `purge()` fails mid-way. */
  purgeStarted?: true;
  /** Durable marker written only after `purge()` succeeds so retries re-run `purge()` if an earlier attempt failed. */
  runtimePurged?: true;
  complete?: true;
}

/** Return true once destructive cleanup has started (or completed) and rollback is forbidden. */
export function hasDeletionPurgeStarted(receipt?: AgentDeletionReceipt | null): boolean {
  return Boolean(receipt?.purgeStarted || receipt?.runtimePurged);
}

export interface AgentDeletionReportMeta {
  purged?: boolean;
  failure_stage?: AgentDeletionFailureStage;
}

interface Dependencies {
  assertStopped(intent: AgentDeletionIntent): void;
  plan(intent: AgentDeletionIntent): Promise<DeletionPlan>;
  purge(intent: AgentDeletionIntent, plan: DeletionPlan): Promise<void>;
  finalize(intent: AgentDeletionIntent, plan: DeletionPlan): Promise<void>;
  report(
    intent: AgentDeletionIntent,
    state: AgentDeletionState,
    detail?: string,
    meta?: AgentDeletionReportMeta,
  ): Promise<void>;
  isTouched?(agentId: string): boolean;
  rollback?(intent: AgentDeletionIntent): Promise<void>;
}

/** Persist the irreversible scope and runtime checkpoint independently of the relay connection. */
export class AgentDeletionLedger {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS deletions(agent_id TEXT PRIMARY KEY, receipt TEXT NOT NULL)');
  }

  read(agentId: string): AgentDeletionReceipt | undefined {
    const row = this.db.prepare('SELECT receipt FROM deletions WHERE agent_id=?').get(agentId);
    return row ? JSON.parse(String(row.receipt)) as AgentDeletionReceipt : undefined;
  }

  save(receipt: AgentDeletionReceipt): void {
    this.db.prepare('INSERT INTO deletions VALUES(?,?) ON CONFLICT(agent_id) DO UPDATE SET receipt=excluded.receipt')
      .run(receipt.intent.agent_id, JSON.stringify(receipt));
  }

  /** Return all persisted deletion receipts (complete and incomplete). */
  entries(): AgentDeletionReceipt[] {
    return this.db.prepare('SELECT receipt FROM deletions').all().map((row) =>
      JSON.parse(String(row.receipt)) as AgentDeletionReceipt,
    );
  }

  /**
   * Remove a pre-purge deletion receipt when deletion failed before touching data.
   *
   * Refuses to remove any receipt that has already started purging (`purgeStarted` / `runtimePurged`) or completed.
   */
  remove(agentId: string): boolean {
    const saved = this.read(agentId);
    if (!saved || saved.complete || hasDeletionPurgeStarted(saved)) return false;
    this.db.prepare('DELETE FROM deletions WHERE agent_id=?').run(agentId);
    return true;
  }

  states(): Map<string, boolean> {
    return new Map(this.db.prepare('SELECT agent_id,receipt FROM deletions').all().map(row =>
      [String(row.agent_id), !!(JSON.parse(String(row.receipt)) as AgentDeletionReceipt).complete]));
  }

  close(): void { this.db.close(); }
}

/** Run independent target deletions without putting work for peers on this promise. */
export class NodeAgentDeletions {
  private readonly active = new Map<string, Promise<void>>();

  constructor(private readonly ledger: AgentDeletionLedger, private readonly dependencies: Dependencies) {}

  apply(intent: AgentDeletionIntent): Promise<void> {
    const current = this.active.get(intent.agent_id);
    if (current) return current;
    const task = this.run(intent).finally(() => this.active.delete(intent.agent_id));
    this.active.set(intent.agent_id, task);
    return task;
  }

  private async run(intent: AgentDeletionIntent): Promise<void> {
    const d = this.dependencies;
    const saved = this.ledger.read(intent.agent_id);
    if (saved && (saved.intent.operation_id !== intent.operation_id || saved.intent.revision !== intent.revision ||
      !saved.complete && JSON.stringify(saved.intent.workspace) !== JSON.stringify(intent.workspace)))
      throw new Error('Agent deletion scope changed');
    const receipt: AgentDeletionReceipt = saved ?? { intent };
    if (receipt.complete) {
      await d.report(intent, 'deleted', undefined, { purged: true });
      return;
    }
    let stage: AgentDeletionFailureStage = hasDeletionPurgeStarted(receipt) ? 'cleanup' : 'stop';
    try {
      if (!hasDeletionPurgeStarted(receipt)) {
        stage = 'stop';
        d.assertStopped(intent);
      }
      this.ledger.save(receipt);
      await d.report(intent, 'deleting');
      if (!receipt.plan) {
        stage = 'plan';
        receipt.plan = await d.plan(intent);
        this.ledger.save(receipt);
      }
      stage = 'cleanup';
      if (!receipt.runtimePurged) {
        if (!receipt.purgeStarted) {
          receipt.purgeStarted = true;
          this.ledger.save(receipt);
        }
        await d.purge(intent, receipt.plan);
        receipt.runtimePurged = true;
        this.ledger.save(receipt);
      }
      await d.finalize(intent, receipt.plan);
      const { agent_id, operation_id, revision } = intent;
      this.ledger.save({ intent: { agent_id, operation_id, revision }, complete: true });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const touched = hasDeletionPurgeStarted(receipt) || stage === 'cleanup' || d.isTouched?.(intent.agent_id) === true;
      if (!touched) {
        await d.rollback?.(intent).catch(() => {});
        this.ledger.remove(intent.agent_id);
        await d.report(intent, 'failed', detail, { purged: false, failure_stage: stage });
        return;
      }
      if (!hasDeletionPurgeStarted(receipt)) {
        receipt.purgeStarted = true;
        this.ledger.save(receipt);
      }
      await d.report(intent, 'failed', detail, { purged: true, failure_stage: 'cleanup' });
      return;
    }
    await d.report(intent, 'deleted', undefined, { purged: true });
  }

  async close(): Promise<void> {
    await Promise.allSettled(this.active.values());
    this.ledger.close();
  }
}

/**
 * Reconcile local orphan deletion fences against the authoritative IM deletion set before `runtime.start()`.
 *
 * Unpurged orphan fences are automatically rolled back so the assistant recovers without restarting
 * the node; partially purged orphan fences are never restored and instead reported to IM so the user
 * can retry and finish cleanup.
 */
export async function reconcileOrphanDeletionFences(options: {
  ledger: AgentDeletionLedger;
  knownDeletionAgentIds: ReadonlySet<string>;
  isTouched: (agentId: string) => boolean;
  ensureDirectories: (agentId: string) => Promise<void>;
  rollbackRuntimeFence: (agentId: string, revision?: number, forceUnpurged?: boolean) => Promise<void>;
  reconcileDormantOwners: (
    knownDeletionAgentIds: ReadonlySet<string>,
    canForceUnpurged: (agentId: string) => boolean,
  ) => Promise<{ removed: string[]; retainedPurged: string[] }>;
  reportOrphanIncomplete: (receipt: AgentDeletionReceipt) => Promise<void>;
  onError: (error: unknown) => void;
}): Promise<{ recovered: string[]; reportedIncomplete: string[] }> {
  const recovered = new Set<string>();
  const reportedIncomplete: string[] = [];
  const orphanReceipts = new Map<string, AgentDeletionReceipt>();

  for (const receipt of options.ledger.entries()) {
    const agentId = receipt.intent.agent_id;
    if (receipt.complete || options.knownDeletionAgentIds.has(agentId)) continue;
    orphanReceipts.set(agentId, receipt);
  }

  for (const [agentId, receipt] of orphanReceipts) {
    const touched = hasDeletionPurgeStarted(receipt) || options.isTouched(agentId);
    if (!touched) {
      try {
        await options.rollbackRuntimeFence(agentId, receipt.intent.revision, true);
        options.ledger.remove(agentId);
        await options.ensureDirectories(agentId);
        recovered.add(agentId);
      } catch (error) {
        options.onError(error);
      }
      continue;
    }
    try {
      await options.reportOrphanIncomplete(receipt);
      reportedIncomplete.push(agentId);
    } catch (error) {
      options.onError(error);
    }
  }

  try {
    const dormant = await options.reconcileDormantOwners(
      options.knownDeletionAgentIds,
      (agentId) => {
        const saved = options.ledger.read(agentId);
        return !hasDeletionPurgeStarted(saved) && !saved?.complete && !options.isTouched(agentId);
      },
    );
    for (const agentId of dormant.removed) {
      await options.ensureDirectories(agentId).catch(options.onError);
      recovered.add(agentId);
    }
  } catch (error) {
    options.onError(error);
  }

  return { recovered: [...recovered], reportedIncomplete };
}

/**
 * Enable Work sync immediately when no deletions are pending; otherwise wait for each
 * pending target's lifecycle transition and deletion/redaction registration first so
 * reconnect flushes do not race ahead and trigger avoidable HTTP 403 rejections.
 *
 * Args:
 *   options: Pending deletion intents, lifecycle synchronization handles, connection
 *     validity check, deletion runner, Work enable callback, and error sink.
 *
 * Returns:
 *   `true` if the registration remained current after startup gating and transitions
 *   completed; `false` if the connection changed or stopped before finishing.
 */
export async function startWorkWithPendingDeletions(options: {
  intents: readonly AgentDeletionIntent[];
  transitions: Promise<unknown>;
  waitForAgent: (agentId: string) => Promise<void>;
  current: () => boolean;
  applyDeletion: (intent: AgentDeletionIntent) => Promise<void>;
  enableWork: () => void;
  onError: (error: unknown) => void;
}): Promise<boolean> {
  if (!options.intents.length) {
    if (!options.current()) return false;
    options.enableWork();
    await options.transitions;
    return options.current();
  }
  await Promise.all(
    options.intents.map(async intent => {
      try {
        await options.waitForAgent(intent.agent_id);
        if (!options.current()) return;
        await options.applyDeletion(intent);
      } catch (error) {
        options.onError(error);
      }
    }),
  );
  if (!options.current()) return false;
  options.enableWork();
  await options.transitions;
  return options.current();
}
