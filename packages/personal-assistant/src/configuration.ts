import {capabilityBlock, type CapabilityBlock} from '@nano/product-contracts/capabilities';
import { sortedJsonAscii } from '@nano/product-contracts/serialization';
import { DatabaseSync } from 'node:sqlite';
import { agentConfigurationFingerprint, canonicalAgentConfiguration, type CanonicalAgentConfiguration, type ConfigurationIntent, type MainAgentRuntime } from '@nano/product-contracts';

import type { NodeReply } from '@nano/product-contracts/node-rpc';
type ConfigurationResult = NodeReply<'agent.config.apply'>;
type Intent = ConfigurationIntent;
interface ArchitectureTransition {
  oldSessionId: string | null;
  fromRuntime: CanonicalAgentConfiguration['main_runtime'];
  fromMode: 'native'|'super';
}
/** Switch provenance captured before the durable configuration changes. Null explicitly identifies an ordinary Agent. */
export interface RuntimeSwitch {
  operationId: string;
  agentId: string;
  fromRuntime: MainAgentRuntime;
  toRuntime: MainAgentRuntime;
  toRevision?: string;
  personal: { bindingId: string; epoch: number } | null;
  bindings: { oldSessionId: string; newSessionId: string; ownerId: string; conversationId: string }[];
}
export interface ConfigurationPreparation { switch?: RuntimeSwitch; transition?: ArchitectureTransition; ready: boolean; error_code?: string; message?: string; blocks?: CapabilityBlock[] }
/** Safe non-secret diagnostic payload emitted when a configuration apply hits operation_conflict. */
export interface ConfigurationConflictDiagnostic {
  operation_id: string;
  agent_id: string;
  current_fingerprint: string | null;
  expected_previous_fingerprint: string | null;
  candidate_fingerprint: string;
  differing_fields: string[];
}
interface Receipt { switch?: RuntimeSwitch; transition?: ArchitectureTransition; kind: string; intent: Intent; candidate: CanonicalAgentConfiguration; status: 'pending' | 'applied' | 'rejected'; mode_apply_timing?: 'immediate' | 'next_turn'; error_code?: string; message?: string; blocks?: CapabilityBlock[] }
interface Options {
  current(agentId: string): Record<string, unknown> | undefined;
  resolve(candidate: CanonicalAgentConfiguration, creating: boolean, intent?: Intent): Promise<CanonicalAgentConfiguration>;
  verify?(candidate: CanonicalAgentConfiguration, intent: Intent): Promise<void>;
  persist(candidate: CanonicalAgentConfiguration): Promise<void>;
  prepare?(candidate: CanonicalAgentConfiguration, intent: Intent, transition?: ArchitectureTransition, priorSwitch?: RuntimeSwitch, persisted?: boolean): Promise<ConfigurationPreparation>;
  release?(candidate: CanonicalAgentConfiguration, intent: Intent): Promise<void>;
  apply(candidate: CanonicalAgentConfiguration, intent: Intent, transition?: ArchitectureTransition, runtimeSwitch?: RuntimeSwitch): Promise<void | { mode_apply_timing?: 'immediate' | 'next_turn' }>;
  onConflict?(diagnostic: ConfigurationConflictDiagnostic): void;
  /** Optional grace period (ms) once `apply()` starts waiting for idle before returning `status: 'pending'` while continuing in background. */
  pendingGraceMs?: number;
  /** Called when a fast-returned `pending` operation later reaches a terminal `'applied' | 'rejected'` outcome in the background. */
  onSettled?(result: ConfigurationResult): void;
  /** Called if a fast-returned background operation rejects with an unexpected error. */
  onError?(error: unknown): void;
}

function fingerprintComparableProjection(payload: Record<string, unknown>): Record<string, unknown> {
  const canonical = canonicalAgentConfiguration(payload);
  if (canonical.heartbeat_json === '{}') canonical.heartbeat_json = null;
  const projected: Record<string, unknown> = { ...canonical };
  if (canonical.main_runtime === 'dsh') delete projected.main_runtime;
  if (canonical.runtime_mode === null) delete projected.runtime_mode;
  if (canonical.approval_mode === null) delete projected.approval_mode;
  if (canonical.execution_mode !== 'native') delete projected.execution_mode;
  if (canonical.worker_policy === null) delete projected.worker_policy;
  return projected;
}

/** Return sorted, safe non-secret canonical field names differing between current and candidate configs.
 *
 * Args:
 *   current: Current local agent configuration on the node, or undefined when absent.
 *   candidate: Resolved canonical candidate configuration being applied.
 * Returns:
 *   Sorted array of differing field names (never values or secrets), expanding boolean feature keys
 *   as `features.<key>` for actionable drift diagnostics.
 */
export function diffCanonicalConfigurationFields(
  current: Record<string, unknown> | undefined,
  candidate: CanonicalAgentConfiguration,
): string[] {
  if (!current) return ['agent_missing'];
  const left = fingerprintComparableProjection(current);
  const right = fingerprintComparableProjection(candidate);
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  const differing: string[] = [];
  for (const key of keys) {
    if (key === 'features') {
      const leftFeatures = (left.features ?? {}) as Record<string, boolean>;
      const rightFeatures = (right.features ?? {}) as Record<string, boolean>;
      const featureKeys = new Set([...Object.keys(leftFeatures), ...Object.keys(rightFeatures)]);
      for (const featureKey of featureKeys) {
        if (leftFeatures[featureKey] !== rightFeatures[featureKey]) {
          differing.push(`features.${featureKey}`);
        }
      }
      continue;
    }
    if (sortedJsonAscii(left[key] ?? null) !== sortedJsonAscii(right[key] ?? null)) {
      differing.push(key);
    }
  }
  return differing.sort();
}
/** Write-ahead operation receipts reconcile durable node configuration with runtime scopes. */
export class ConfigurationOperations {
  private readonly db: DatabaseSync;
  private readonly executing = new Set<string>();
  private readonly activeReasons = new Map<string, 'applying' | 'waiting_idle'>();
  private readonly chains = new Map<string, Promise<unknown>>();
  constructor(path: string, private readonly options: Options) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY, receipt TEXT NOT NULL)');
  }
  /** Includes write-ahead operations that have not yet reached the runtime. */
  get busy(): boolean { return this.chains.size > 0 || !!this.db.prepare("SELECT 1 FROM operations WHERE json_extract(receipt,'$.status')='pending' LIMIT 1").get(); }
  private get(id: string): Receipt | undefined {
    const row = this.db.prepare('SELECT receipt FROM operations WHERE id=?').get(id) as { receipt: string } | undefined;
    return row ? JSON.parse(row.receipt) as Receipt : undefined;
  }
  private save(receipt: Receipt): void { this.db.prepare('INSERT INTO operations VALUES(?,?) ON CONFLICT(id) DO UPDATE SET receipt=excluded.receipt').run(receipt.intent.operation_id, JSON.stringify(receipt)); }
  private result(receipt: Receipt): ConfigurationResult {
    const activeReason = receipt.status === 'pending' && this.executing.has(receipt.intent.operation_id)
      ? (this.activeReasons.get(receipt.intent.operation_id) ?? 'applying')
      : undefined;
    return { operation_id: receipt.intent.operation_id, candidate_fingerprint: receipt.intent.candidate_fingerprint, status: receipt.status,
      ...(activeReason ? { reason: activeReason } : {}),
      ...(receipt.mode_apply_timing ? { mode_apply_timing: receipt.mode_apply_timing } : {}),
      ...(receipt.status === 'applied' ? { agent: receipt.candidate } : {}),
      ...(receipt.error_code ? { error_code: receipt.error_code, message: receipt.message, ...(receipt.blocks ? {blocks: receipt.blocks} : {}) } : {}) };
  }
  status(id: string): ConfigurationResult { const receipt = this.get(id); return receipt ? this.result(receipt) : { operation_id: id, status: 'pending' }; }
  /** Reconnecting a busy Agent must never queue behind an older save. */
  async reconnect(agentId:string, run:()=>Promise<void>):Promise<boolean> {
    if (this.chains.has(agentId) || this.pending().some(item => item.candidate.agent_id === agentId)) return false;
    const task = Promise.resolve().then(run);
    const settled = task.catch(()=>{});
    this.chains.set(agentId, settled);
    try { await task; return true; }
    finally { if (this.chains.get(agentId) === settled) this.chains.delete(agentId); }
  }
  handle(kind: 'create' | 'apply', intent: Intent, opts?: { fastReturn?: boolean }): Promise<ConfigurationResult> {
    const opId = intent.operation_id;
    // Deduplicate concurrent retries of the exact same in-flight operation without re-queuing behind itself.
    if (opId && this.executing.has(opId)) {
      const existing = this.get(opId);
      if (existing) {
        if (
          existing.kind !== kind ||
          existing.intent.candidate_fingerprint !== intent.candidate_fingerprint ||
          existing.intent.expected_previous_fingerprint !== intent.expected_previous_fingerprint ||
          existing.intent.initial_role !== intent.initial_role
        ) {
          return Promise.resolve({
            operation_id: opId,
            candidate_fingerprint: intent.candidate_fingerprint,
            status: 'rejected',
            error_code: 'operation_id_reused',
            message: 'Operation identity is already bound to a different intent',
          });
        }
        return Promise.resolve(this.result(existing));
      }
      return Promise.resolve({
        operation_id: opId,
        candidate_fingerprint: intent.candidate_fingerprint,
        status: 'pending',
        reason: this.activeReasons.get(opId) ?? 'applying',
      });
    }
    if (opId) {
      this.executing.add(opId);
      this.activeReasons.set(opId, 'applying');
    }
    const key = String(intent.agent?.agent_id ?? opId);
    const graceMs =
      opts?.fastReturn !== false &&
      kind === 'apply' &&
      typeof this.options.pendingGraceMs === 'number' &&
      this.options.pendingGraceMs > 0
        ? this.options.pendingGraceMs
        : 0;
    let fastReturned = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let resolveFast: ((result: ConfigurationResult) => void) | undefined;
    const fastPromise = graceMs > 0
      ? new Promise<ConfigurationResult>((resolve) => { resolveFast = resolve; })
      : null;

    const armApplyGrace = () => {
      if (opId) this.activeReasons.set(opId, 'waiting_idle');
      if (!graceMs || !resolveFast || timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        fastReturned = true;
        resolveFast?.({
          operation_id: intent.operation_id,
          candidate_fingerprint: intent.candidate_fingerprint,
          status: 'pending',
          reason: 'waiting_idle',
        });
      }, graceMs);
      timer.unref?.();
    };

    const task = (this.chains.get(key) ?? Promise.resolve()).then(async () => {
      try {
        const res = await this.perform(kind, intent, armApplyGrace);
        if (fastReturned && (res.status === 'applied' || res.status === 'rejected')) {
          try { this.options.onSettled?.(res); } catch (err) { this.options.onError?.(err); }
        }
        return res;
      } catch (err) {
        if (fastReturned) {
          this.options.onError?.(err);
        }
        throw err;
      } finally {
        if (timer) { clearTimeout(timer); timer = undefined; }
        if (opId) {
          this.executing.delete(opId);
          this.activeReasons.delete(opId);
        }
      }
    });
    const settled = task.catch(() => {}); this.chains.set(key, settled);
    void settled.then(() => { if (this.chains.get(key) === settled) this.chains.delete(key); });
    if (!fastPromise) return task;
    return Promise.race([task, fastPromise]);
  }
  private async perform(kind: string, intent: Intent, onEnteringApply?: () => void): Promise<ConfigurationResult> {
    const reject = (code: string, message: string) => ({ operation_id: intent.operation_id, candidate_fingerprint: intent.candidate_fingerprint, status: 'rejected' as const, error_code: code, message });
    if (!intent.operation_id || !intent.candidate_fingerprint || !intent.agent) return reject('invalid_agent_config', 'Missing operation identity or candidate');
    if (intent.initial_role !== undefined && (kind !== 'create' || typeof intent.initial_role !== 'string' || intent.initial_role.length > 2000)) return reject('invalid_agent_config', 'initial_role is creation-only text of at most 2000 UTF-16 code units');
    let receipt = this.get(intent.operation_id);
    if (receipt) {
      if (receipt.kind !== kind || receipt.intent.candidate_fingerprint !== intent.candidate_fingerprint || receipt.intent.expected_previous_fingerprint !== intent.expected_previous_fingerprint || receipt.intent.initial_role !== intent.initial_role) return reject('operation_id_reused', 'Operation identity is already bound to a different intent');
      if (receipt.status !== 'pending') return this.result(receipt);
    } else {
      // An unresolved switch owns both the old and replacement roots until its runtime acknowledges the candidate.
      if (this.pending().some(item => item.switch && item.candidate.agent_id === intent.agent.agent_id))
        return reject('agent_busy', 'Runtime switch recovery is pending');
      try {
        if (agentConfigurationFingerprint(intent.agent) !== intent.candidate_fingerprint) return reject('invalid_agent_config', 'Candidate fingerprint does not match');
        if (kind === 'apply' && !intent.expected_previous_fingerprint || kind === 'create' && intent.expected_previous_fingerprint != null) return reject('invalid_agent_config', 'Invalid expected previous fingerprint');
        const effectiveAuthorizationDeadline = intent.authorization_timeout_ms !== undefined
          ? Date.now() + intent.authorization_timeout_ms
          : intent.authorization_deadline;
        if (effectiveAuthorizationDeadline !== undefined && Date.now() >= effectiveAuthorizationDeadline)
          return reject('runtime_verification_expired','Verification expired. Verify again.');
        const canonical = canonicalAgentConfiguration(intent.agent);
        const normalizedIntent: Intent = {
          ...intent,
          ...(effectiveAuthorizationDeadline !== undefined ? { authorization_deadline: effectiveAuthorizationDeadline } : {}),
          agent: canonical,
        };
        // Directory consent belongs only to this create, never to subsequent edits or the saved profile.
        const resolutionIntent = kind === 'create' && intent.agent.confirm_existing_workspace === true
          ? {...normalizedIntent,agent:{...canonical,confirm_existing_workspace:true}} : normalizedIntent;
        const candidate = await this.options.resolve(canonical, kind === 'create', resolutionIntent);
        await this.options.verify?.(candidate, normalizedIntent);
        receipt = { kind, intent: normalizedIntent, candidate, status: 'pending' };
        this.save(receipt);
      } catch (error) { const failure = error as {error_code?: string; blocks?: unknown[]}; return {...reject(failure.error_code ?? 'invalid_agent_config', String(error)), ...(failure.blocks ? {blocks: capabilityBlock.array().parse(failure.blocks)} : {})}; }
    }
    const current = this.options.current(receipt.candidate.agent_id);
    const fingerprint = current ? agentConfigurationFingerprint(current) : null;
    // Device recovery can reissue the PA identity after the candidate was written. Never persist the earlier
    // identity back over the device's claim. Any non-identity drift still takes the optimistic conflict path.
    if (receipt.switch && current && fingerprint !== receipt.intent.expected_previous_fingerprint &&
        agentConfigurationFingerprint({...receipt.candidate, personal_agent: current.personal_agent}) === fingerprint)
      receipt.candidate = canonicalAgentConfiguration(current);
    const desired = agentConfigurationFingerprint(receipt.candidate);
    if (fingerprint !== desired && fingerprint !== receipt.intent.expected_previous_fingerprint) {
      const differingFields = diffCanonicalConfigurationFields(current, receipt.candidate);
      receipt.status = 'rejected';
      receipt.error_code = 'operation_conflict';
      receipt.message = differingFields.length
        ? `Node configuration no longer matches the expected previous state (differing fields: ${differingFields.join(', ')})`
        : 'Node configuration no longer matches the expected previous state';
      this.save(receipt);
      try {
        this.options.onConflict?.({
          operation_id: receipt.intent.operation_id,
          agent_id: receipt.candidate.agent_id,
          current_fingerprint: fingerprint,
          expected_previous_fingerprint: receipt.intent.expected_previous_fingerprint ?? null,
          candidate_fingerprint: desired,
          differing_fields: differingFields,
        });
      } catch {
        // Diagnostic hooks are best-effort and must never interfere with conflict persistence.
      }
      if (receipt.switch || receipt.transition) await this.options.release?.(receipt.candidate, receipt.intent);
      return this.result(receipt);
    }
    const preparation = await this.options.prepare?.(receipt.candidate, receipt.intent, fingerprint === desired ? receipt.transition : undefined,
      receipt.switch, fingerprint === desired);
    if (preparation && !preparation.ready) {
      // A persisted candidate still needs runtime reconciliation; never claim it was rolled back.
      if (fingerprint === desired && receipt.intent.expected_previous_fingerprint !== desired) throw new Error(preparation.message ?? 'Configuration recovery is unavailable');
      receipt.status = 'rejected'; receipt.error_code = preparation.error_code ?? 'capability_in_use';
      receipt.message = preparation.message; receipt.blocks = preparation.blocks; this.save(receipt);
      await this.options.release?.(receipt.candidate, receipt.intent);
      return this.result(receipt);
    }
    // The local configuration can already be new when a pending receipt is replayed.
    if (preparation?.transition || preparation?.switch) {
      if (preparation.transition) receipt.transition = preparation.transition;
      if (preparation.switch) receipt.switch = preparation.switch;
      this.save(receipt);
    }
    try { if (fingerprint !== desired) await this.options.persist(receipt.candidate); }
    catch (error) {
      const saved = this.options.current(receipt.candidate.agent_id);
      if (!receipt.switch || !saved || agentConfigurationFingerprint(saved) !== desired)
        await this.options.release?.(receipt.candidate, receipt.intent);
      throw error;
    }
    // A crash or disconnected runtime keeps a pending receipt, recoverable by the same intent.
    onEnteringApply?.();
    const applyOutcome = await this.options.apply(receipt.candidate, receipt.intent, receipt.transition, receipt.switch);
    delete receipt.transition;
    delete receipt.switch;
    if (applyOutcome && typeof applyOutcome === 'object' && applyOutcome.mode_apply_timing) {
      receipt.mode_apply_timing = applyOutcome.mode_apply_timing;
    }
    receipt.status = 'applied'; this.save(receipt);
    await this.options.release?.(receipt.candidate, receipt.intent);
    return this.result(receipt);
  }
  /** Restore admission holds from the existing receipt before automatic work resumes. */
  pending(): Pick<Receipt, 'intent'|'candidate'|'transition'|'switch'>[] {
    return (this.db.prepare("SELECT receipt FROM operations WHERE json_extract(receipt,'$.status')='pending'").all() as {receipt: string}[]).map(row => {
      const receipt = JSON.parse(row.receipt) as Receipt; return {intent: receipt.intent, candidate: receipt.candidate, ...(receipt.transition && {transition:receipt.transition}), ...(receipt.switch && {switch:receipt.switch})};
    });
  }
  async recover(): Promise<void> {
    for (const row of this.db.prepare('SELECT receipt FROM operations').all() as { receipt: string }[]) {
      const receipt = JSON.parse(row.receipt) as Receipt;
      // Lazy ordinary startup can call recover from the prepare that owns this very receipt.
      if (receipt.status === 'pending' && !this.executing.has(receipt.intent.operation_id)) await this.handle(receipt.kind as 'apply' | 'create', receipt.intent, { fastReturn: false });
    }
  }
  /** Drop receipts with the retired Agent's configuration. */
  purgeAgent(agentId:string):void {
    this.db.prepare("DELETE FROM operations WHERE json_extract(receipt,'$.candidate.agent_id')=?").run(agentId);
  }
  async close(): Promise<void> { await Promise.all(this.chains.values()); this.db.close(); }
}
