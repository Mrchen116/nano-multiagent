import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  EventSourceCoverageGap,
  EventSourceHealthPhase,
  EventSourceRuntimeState,
  EventSourceServiceCardReasonCode,
  EventSourceServiceCardUpsertFrame,
  ManagedEventSourceItem,
} from '@nano/product-contracts';
import {
  nonSecretSourceMetadata,
  type EventSourceFailureDiagnostic,
  type EventSourceStatusUpdate,
} from './event-source-types.js';

export const DEFAULT_ONLINE_FAILURE_THRESHOLD_MS = 15 * 60_000;
export const DEFAULT_SLEEP_RESUME_GRACE_MS = 60_000;
export const DEFAULT_LLM_UNAVAILABLE_FALLBACK_MS = 5 * 60_000;
export const RECOVERY_REARM_SUCCESSES = 2;

export interface IncidentRow {
  source_id: string;
  agent_id: string;
  source_revision: number;
  observed_seq: number;
  health_phase: EventSourceHealthPhase;
  runtime_state: EventSourceRuntimeState;
  incident_id: string | null;
  incident_reason: string | null;
  first_failed_at: number | null;
  online_failed_ms: number;
  last_fail_tick_at: number | null;
  agent_notified_at: number | null;
  agent_notify_pending: number;
  pending_diagnostic_json: string | null;
  fallback_card_key: string | null;
  fallback_card_sent_at: number | null;
  llm_unavailable_since: number | null;
  last_success_at: string | null;
  covered_through: string | null;
  gap_from: string | null;
  gap_to: string | null;
  gap_reason: string | null;
  consecutive_successes: number;
  error_code: string | null;
  error_message: string | null;
  next_probe_at: string | null;
  rollback_attempted_revision: number | null;
  last_approved_config_json: string | null;
  account_email: string | null;
  updated_at: string;
}

export interface IncidentTransitionResult {
  observedSeq: number;
  healthPhase: EventSourceHealthPhase;
  runtimeState: EventSourceRuntimeState;
  lastSuccessAt: string | null;
  coveredThrough: string | null;
  coverageGap: EventSourceCoverageGap | null;
  incidentId: string | null;
  nextProbeAt: string | null;
  agentNotifiedAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  shouldCircuitBreak: boolean;
  shouldTryRollback: boolean;
  rollbackConfig?: Record<string, unknown>;
  newConfirmedFailure?: EventSourceFailureDiagnostic;
  recoveryServiceCard?: EventSourceServiceCardUpsertFrame;
}

const TRANSIENT_ERROR_PATTERNS = [
  /etimedout/i,
  /econnrefused/i,
  /econnreset/i,
  /enotfound/i,
  /eai_again/i,
  /enetunreach/i,
  /ehostunreach/i,
  /socket hang up/i,
  /fetch failed/i,
  /proxy/i,
  /rate.?limit/i,
  /\b429\b/,
  /\b50[234]\b/,
  /timed out/i,
  /timeout/i,
  /temporarily unavailable/i,
  /network/i,
  /sync_error/i,
];

const DETERMINISTIC_ERROR_PATTERNS = [
  /module_not_found/i,
  /cannot find module/i,
  /syntaxerror/i,
  /referenceerror/i,
  /typeerror/i,
  /importerror/i,
  /modulenotfounderror/i,
  /enoent/i,
  /eacces/i,
  /artifact_digest_mismatch/i,
  /artifact_missing/i,
  /artifact_path_escape/i,
  /invalid_config/i,
  /missing_checkpoint/i,
  /invalid_protocol/i,
  /rapid_crash/i,
  /secret_decrypt_failed/i,
];

/** Classify an error report when the driver did not set explicit transient/deterministic flags. */
export function classifyEventSourceError(report: EventSourceStatusUpdate): 'auth_expired' | 'deterministic' | 'transient' {
  if (report.state === 'auth_expired') return 'auth_expired';
  if (report.deterministic) return 'deterministic';
  if (report.transient) return 'transient';
  const combined = `${report.code ?? ''} ${report.message ?? ''}`;
  if (DETERMINISTIC_ERROR_PATTERNS.some(re => re.test(combined))) return 'deterministic';
  if (TRANSIENT_ERROR_PATTERNS.some(re => re.test(combined))) return 'transient';
  return 'deterministic';
}

function toCoverageGap(row: { gap_from: string | null; gap_to: string | null; gap_reason: string | null }): EventSourceCoverageGap | null {
  if (!row.gap_from || !row.gap_to) return null;
  return { from: row.gap_from, to: row.gap_to, reason: row.gap_reason ?? 'interrupted' };
}

function fallbackReasonFor(phase: 'auth_expired' | 'paused_error', incidentReason: string | null, trigger: 'llm_unavailable' | 'diagnostic_timeout'): EventSourceServiceCardReasonCode {
  if (phase === 'auth_expired') return 'auth_expired';
  if (trigger === 'diagnostic_timeout') return 'diagnostic_timeout';
  if (incidentReason === 'upstream_unreachable') return 'upstream_unreachable';
  if (incidentReason === 'script_crashed') return 'script_crashed';
  return 'llm_unavailable';
}

/**
 * Persistent per-source fault incident state machine stored in `event-sources.sqlite3`.
 *
 * Shields transient jitter silently, persists cross-restart monotonic `observed_seq`,
 * enforces at most one Agent diagnostic wake per fault incident, tracks coverage gaps,
 * and drives muted fallback service card intents when the LLM itself is unavailable.
 */
export class EventSourceIncidentStore {
  private readonly onlineThresholdMs: number;
  private readonly sleepGraceMs: number;
  private readonly llmUnavailableThresholdMs: number;
  private lastTickWallMs: number;
  private sleepGraceUntilMs = 0;

  constructor(
    private readonly db: DatabaseSync,
    opts: {
      onlineFailureThresholdMs?: number;
      sleepResumeGraceMs?: number;
      llmUnavailableFallbackMs?: number;
      nowMs?: number;
    } = {},
  ) {
    this.onlineThresholdMs = opts.onlineFailureThresholdMs ?? DEFAULT_ONLINE_FAILURE_THRESHOLD_MS;
    this.sleepGraceMs = opts.sleepResumeGraceMs ?? DEFAULT_SLEEP_RESUME_GRACE_MS;
    this.llmUnavailableThresholdMs = opts.llmUnavailableFallbackMs ?? DEFAULT_LLM_UNAVAILABLE_FALLBACK_MS;
    this.lastTickWallMs = opts.nowMs ?? Date.now();
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS source_incidents (
        source_id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        source_revision INTEGER NOT NULL DEFAULT 0,
        observed_seq INTEGER NOT NULL DEFAULT 0,
        health_phase TEXT NOT NULL DEFAULT 'starting',
        runtime_state TEXT NOT NULL DEFAULT 'starting',
        incident_id TEXT,
        incident_reason TEXT,
        first_failed_at INTEGER,
        online_failed_ms INTEGER NOT NULL DEFAULT 0,
        last_fail_tick_at INTEGER,
        agent_notified_at INTEGER,
        agent_notify_pending INTEGER NOT NULL DEFAULT 0,
        pending_diagnostic_json TEXT,
        fallback_card_key TEXT,
        fallback_card_sent_at INTEGER,
        llm_unavailable_since INTEGER,
        last_success_at TEXT,
        covered_through TEXT,
        gap_from TEXT,
        gap_to TEXT,
        gap_reason TEXT,
        consecutive_successes INTEGER NOT NULL DEFAULT 0,
        error_code TEXT,
        error_message TEXT,
        next_probe_at TEXT,
        rollback_attempted_revision INTEGER,
        last_approved_config_json TEXT,
        account_email TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_source_incidents_agent ON source_incidents(agent_id, agent_notify_pending);
    `);
    // Clear persisted tick anchors on process startup so downtime never counts toward 15m online failure budget.
    this.db.exec('UPDATE source_incidents SET last_fail_tick_at = NULL WHERE last_fail_tick_at IS NOT NULL');
  }

  /** Detect host sleep-resume jumps (> 90s wall jump between ticks) and open a 60s grace window. */
  noteWakeTick(nowMs: number): boolean {
    const jump = nowMs - this.lastTickWallMs;
    this.lastTickWallMs = nowMs;
    if (jump > 90_000) {
      this.sleepGraceUntilMs = nowMs + this.sleepGraceMs;
      this.db.exec('UPDATE source_incidents SET last_fail_tick_at = NULL WHERE last_fail_tick_at IS NOT NULL');
      return true;
    }
    return nowMs < this.sleepGraceUntilMs;
  }

  /** Explicitly arm a sleep-resume grace window (used by host power events or deterministic tests). */
  armSleepGrace(nowMs: number): void {
    this.lastTickWallMs = nowMs;
    this.sleepGraceUntilMs = nowMs + this.sleepGraceMs;
    this.db.exec('UPDATE source_incidents SET last_fail_tick_at = NULL WHERE last_fail_tick_at IS NOT NULL');
  }

  isSleepGraceActive(nowMs: number): boolean {
    return nowMs < this.sleepGraceUntilMs;
  }

  getRow(sourceId: string): IncidentRow | undefined {
    return this.db.prepare('SELECT * FROM source_incidents WHERE source_id=?').get(sourceId) as IncidentRow | undefined;
  }

  private allocateObservedSeq(sourceId: string): number {
    const row = this.getRow(sourceId);
    const current = row ? Number(row.observed_seq) : 0;
    const floorRow = this.db.prepare("SELECT value FROM state WHERE key='observed_seq_floor'").get() as { value: string } | undefined;
    const floor = floorRow ? Number(JSON.parse(floorRow.value)) || 0 : 0;
    const next = Math.max(current, floor) + 1;
    this.db.prepare("INSERT INTO state VALUES('observed_seq_floor', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(JSON.stringify(next));
    return next;
  }

  /** Record a status update through the incident state machine and return normalized projection + host actions. */
  transition(
    item: ManagedEventSourceItem,
    report: EventSourceStatusUpdate,
    ctx: { nowMs: number; isOnline: boolean; agentRunnable: boolean },
  ): IncidentTransitionResult {
    const nowMs = ctx.nowMs;
    const nowIso = new Date(nowMs).toISOString();
    const sleepGrace = this.isSleepGraceActive(nowMs);
    const prev = this.getRow(item.source_id);
    const observedSeq = this.allocateObservedSeq(item.source_id);

    const row: IncidentRow = prev
      ? { ...prev, agent_id: item.agent_id, source_revision: item.source_revision, observed_seq: observedSeq, updated_at: nowIso }
      : {
          source_id: item.source_id,
          agent_id: item.agent_id,
          source_revision: item.source_revision,
          observed_seq: observedSeq,
          health_phase: 'starting',
          runtime_state: 'starting',
          incident_id: null,
          incident_reason: null,
          first_failed_at: null,
          online_failed_ms: 0,
          last_fail_tick_at: null,
          agent_notified_at: null,
          agent_notify_pending: 0,
          pending_diagnostic_json: null,
          fallback_card_key: null,
          fallback_card_sent_at: null,
          llm_unavailable_since: null,
          last_success_at: null,
          covered_through: null,
          gap_from: null,
          gap_to: null,
          gap_reason: null,
          consecutive_successes: 0,
          error_code: null,
          error_message: null,
          next_probe_at: null,
          rollback_attempted_revision: null,
          last_approved_config_json: null,
          account_email: null,
          updated_at: nowIso,
        };

    if (report.accountEmail) row.account_email = report.accountEmail;

    let shouldCircuitBreak = false;
    let shouldTryRollback = false;
    let rollbackConfig: Record<string, unknown> | undefined;
    let newConfirmedFailure: EventSourceFailureDiagnostic | undefined;
    let recoveryServiceCard: EventSourceServiceCardUpsertFrame | undefined;

    if (report.state === 'disabled') {
      row.health_phase = 'disabled';
      row.runtime_state = 'disabled';
      row.agent_notify_pending = 0;
      row.pending_diagnostic_json = null;
      row.llm_unavailable_since = null;
      row.next_probe_at = null;
      row.error_code = null;
      row.error_message = null;
      row.consecutive_successes = 0;
      this.saveRow(row);
      return this.toResult(row, { shouldCircuitBreak, shouldTryRollback });
    }

    if (report.state === 'starting') {
      row.runtime_state = 'starting';
      // Never overwrite an active fault/reconnecting phase with 'starting' noise.
      if (row.health_phase === 'disabled' || row.health_phase === 'starting') {
        row.health_phase = 'starting';
      }
      this.saveRow(row);
      return this.toResult(row, { shouldCircuitBreak, shouldTryRollback });
    }

    const isRealSuccess = report.checkSucceeded === true
      || (report.state === 'running' && report.checkSucceeded !== false);
    if (isRealSuccess) {
      const hadFailure = Boolean(row.first_failed_at !== null || row.incident_id !== null || row.health_phase === 'reconnecting' || row.health_phase === 'paused_error' || row.health_phase === 'auth_expired');
      const hadFallbackCard = Boolean(row.fallback_card_sent_at && row.fallback_card_key && row.incident_id);
      const prevIncidentId = row.incident_id;
      const prevCardKey = row.fallback_card_key;

      row.consecutive_successes = Math.min(100, row.consecutive_successes + 1);
      row.health_phase = 'healthy';
      row.runtime_state = 'running';
      row.error_code = null;
      row.error_message = null;
      row.next_probe_at = null;
      row.agent_notify_pending = 0;
      row.pending_diagnostic_json = null;
      row.llm_unavailable_since = null;
      row.online_failed_ms = 0;
      row.last_fail_tick_at = null;

      if (hadFailure && (report.coverageComplete === false || report.code === 'cursor_reset')) {
        row.gap_from = row.last_success_at ?? (row.first_failed_at ? new Date(row.first_failed_at).toISOString() : nowIso);
        row.gap_to = nowIso;
        row.gap_reason = report.code === 'cursor_reset' ? 'cursor_reset' : (row.incident_reason ?? 'interrupted');
      } else if (report.coverageComplete === true) {
        row.gap_from = null;
        row.gap_to = null;
        row.gap_reason = null;
      } else if (hadFailure && row.gap_from) {
        // Update gap end to actual recovery time rather than leaving first_failed_at frozen.
        row.gap_to = nowIso;
      }

      row.first_failed_at = null;
      row.last_success_at = report.lastActivityAt ?? nowIso;
      row.covered_through = report.coveredThrough ?? row.last_success_at;

      if (item.source_type === 'local_plugin') {
        row.last_approved_config_json = JSON.stringify({
          source_revision: item.source_revision,
          config: item.config,
        });
      }

      if (hadFallbackCard && prevCardKey && prevIncidentId) {
        recoveryServiceCard = {
          agent_id: item.agent_id,
          source_id: item.source_id,
          card_key: prevCardKey,
          incident_id: prevIncidentId,
          display_name: item.display_name,
          source_type: item.source_type,
          health_phase: 'healthy',
          reason_code: 'recovered',
          last_success_at: row.last_success_at,
          gap_from: row.gap_from,
          gap_to: row.gap_to,
          settings_path: `/settings/agents/${encodeURIComponent(item.agent_id)}?view=events`,
        };
        row.fallback_card_sent_at = null;
        row.fallback_card_key = null;
      }

      // Only re-arm incident alert budget after consecutive real checks succeed (prevents flapping storms).
      if (item.source_type === 'webhook' || row.consecutive_successes >= RECOVERY_REARM_SUCCESSES) {
        row.incident_id = null;
        row.incident_reason = null;
        row.agent_notified_at = null;
      }

      this.saveRow(row);
      return this.toResult(row, { shouldCircuitBreak: false, shouldTryRollback: false, recoveryServiceCard });
    }

    // Legacy running heartbeat without checkSucceeded: update activity timestamp only, never clear fault state.
    if (report.state === 'running') {
      if (row.health_phase === 'starting') {
        row.runtime_state = 'starting';
      }
      this.saveRow(row);
      return this.toResult(row, { shouldCircuitBreak: false, shouldTryRollback: false });
    }

    // Failure path: auth_expired | deterministic | transient
    row.consecutive_successes = 0;
    const category = classifyEventSourceError(report);
    const sanitizedMessage = report.message ? report.message.slice(0, 500) : null;
    row.error_code = report.code ?? (category === 'auth_expired' ? 'auth_expired' : 'error');
    row.error_message = sanitizedMessage;
    row.next_probe_at = report.nextProbeAt ?? null;
    if (row.first_failed_at === null) {
      row.first_failed_at = nowMs;
    }

    if (category === 'transient') {
      row.runtime_state = 'error';
      if (!sleepGrace && ctx.isOnline) {
        if (row.last_fail_tick_at !== null && nowMs > row.last_fail_tick_at) {
          // Bound single-tick increment so unobserved sleep/clock jumps cannot blow the 15m budget in one step.
          row.online_failed_ms += Math.min(nowMs - row.last_fail_tick_at, 5 * 60_000);
        }
        row.last_fail_tick_at = nowMs;
      } else {
        // Offline or sleep-resume grace: reset tick anchor so offline duration does not count toward 15m online budget.
        row.last_fail_tick_at = null;
      }

      if (row.online_failed_ms < this.onlineThresholdMs) {
        row.health_phase = 'reconnecting';
        row.incident_reason = 'upstream_unreachable';
        this.saveRow(row);
        return this.toResult(row, { shouldCircuitBreak: false, shouldTryRollback: false });
      }
      // Online continuous failure exceeded threshold -> escalate to confirmed fault.
      row.health_phase = 'paused_error';
      row.incident_reason = 'upstream_unreachable';
      shouldCircuitBreak = true;
    } else if (category === 'auth_expired') {
      row.health_phase = 'auth_expired';
      row.runtime_state = 'auth_expired';
      row.incident_reason = 'auth_expired';
      row.next_probe_at = null;
      shouldCircuitBreak = true;
    } else {
      // Deterministic failure: attempt one automatic rollback to last approved local_plugin version if available.
      if (item.source_type === 'local_plugin' && row.last_approved_config_json && row.rollback_attempted_revision !== item.source_revision) {
        try {
          const parsed = JSON.parse(row.last_approved_config_json) as { source_revision?: number; config?: Record<string, unknown> };
          if (parsed.config && parsed.source_revision !== item.source_revision) {
            row.rollback_attempted_revision = item.source_revision;
            row.health_phase = 'reconnecting';
            row.runtime_state = 'starting';
            shouldTryRollback = true;
            rollbackConfig = parsed.config;
            this.saveRow(row);
            return this.toResult(row, { shouldCircuitBreak: false, shouldTryRollback, rollbackConfig });
          }
        } catch {
          /* ignore malformed historical approved config */
        }
      }
      row.health_phase = 'paused_error';
      row.runtime_state = 'error';
      row.incident_reason = item.source_type === 'local_plugin' ? 'script_crashed' : 'upstream_unreachable';
      row.next_probe_at = null;
      shouldCircuitBreak = true;
    }

    // Confirmed fault: open or reuse incident_id, and arm at most 1 Agent diagnostic wake per incident.
    if (!row.incident_id) {
      row.incident_id = `inc_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    }
    row.gap_from = row.last_success_at ?? new Date(row.first_failed_at).toISOString();
    row.gap_to = nowIso;
    row.gap_reason = row.incident_reason ?? 'error';

    if (row.agent_notified_at === null && row.agent_notify_pending === 0 && ctx.agentRunnable && item.enabled) {
      const diagnostic: EventSourceFailureDiagnostic = {
        alert_id: randomUUID(),
        incident_id: row.incident_id,
        agent_id: item.agent_id,
        source_id: item.source_id,
        source_type: item.source_type,
        display_name: item.display_name,
        source_revision: item.source_revision,
        runtime_state: row.health_phase === 'auth_expired' ? 'auth_expired' : 'error',
        health_phase: row.health_phase === 'auth_expired' ? 'auth_expired' : 'paused_error',
        error_code: row.error_code,
        error_message: row.error_message,
        last_activity_at: report.lastActivityAt ?? row.last_success_at,
        last_success_at: row.last_success_at,
        covered_through: row.covered_through,
        coverage_gap: toCoverageGap(row),
        first_failed_at: new Date(row.first_failed_at).toISOString(),
        occurred_at: nowIso,
        ...nonSecretSourceMetadata(item, row.account_email),
      };
      row.agent_notify_pending = 1;
      row.pending_diagnostic_json = JSON.stringify(diagnostic);
      newConfirmedFailure = diagnostic;
    }

    this.saveRow(row);
    return this.toResult(row, { shouldCircuitBreak, shouldTryRollback, newConfirmedFailure });
  }

  /** Reset incident alert budget when the owner confirms a new source or secret revision. */
  onRevisionUpdated(sourceId: string, newRevision: number, nowMs = Date.now()): void {
    const row = this.getRow(sourceId);
    if (!row) return;
    row.source_revision = newRevision;
    row.incident_id = null;
    row.incident_reason = null;
    row.first_failed_at = null;
    row.online_failed_ms = 0;
    row.last_fail_tick_at = null;
    row.agent_notified_at = null;
    row.agent_notify_pending = 0;
    row.pending_diagnostic_json = null;
    row.llm_unavailable_since = null;
    row.consecutive_successes = 0;
    row.rollback_attempted_revision = null;
    row.updated_at = new Date(nowMs).toISOString();
    this.saveRow(row);
  }

  /** Return all pending confirmed failure diagnostics for one Agent (at most 1 per source). */
  pendingDiagnostics(agentId: string): EventSourceFailureDiagnostic[] {
    const rows = this.db.prepare(
      'SELECT pending_diagnostic_json FROM source_incidents WHERE agent_id=? AND agent_notify_pending=1 AND pending_diagnostic_json IS NOT NULL ORDER BY first_failed_at ASC',
    ).all(agentId) as { pending_diagnostic_json: string }[];
    const out: EventSourceFailureDiagnostic[] = [];
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.pending_diagnostic_json) as EventSourceFailureDiagnostic;
        if (parsed && parsed.agent_id === agentId && parsed.incident_id) out.push(parsed);
      } catch {
        /* ignore malformed persisted diagnostic */
      }
    }
    return out;
  }

  /** Build the host-trusted source_id -> active incident_id map for RuntimePort faultContext. */
  activeFaultMap(agentId: string): Record<string, string> {
    const rows = this.db.prepare(
      "SELECT source_id, incident_id FROM source_incidents WHERE agent_id=? AND incident_id IS NOT NULL AND health_phase IN ('paused_error', 'auth_expired')",
    ).all(agentId) as { source_id: string; incident_id: string }[];
    const map: Record<string, string> = {};
    for (const row of rows) {
      map[row.source_id] = row.incident_id;
    }
    return map;
  }

  /** Verify whether a source still has the specified active fault incident. */
  isActiveFault(agentId: string, sourceId: string, incidentId: string): boolean {
    const row = this.db.prepare(
      "SELECT incident_id FROM source_incidents WHERE agent_id=? AND source_id=? AND health_phase IN ('paused_error', 'auth_expired')",
    ).get(agentId, sourceId) as { incident_id: string | null } | undefined;
    return row?.incident_id === incidentId;
  }

  /** Mark pending diagnostics as durably admitted by the Agent runtime (locks this incident). */
  ackNotified(agentId: string, sourceIds: readonly string[], nowMs = Date.now()): void {
    if (!sourceIds.length) return;
    const nowIso = new Date(nowMs).toISOString();
    const stmt = this.db.prepare(
      'UPDATE source_incidents SET agent_notified_at=?, agent_notify_pending=0, pending_diagnostic_json=NULL, llm_unavailable_since=NULL, updated_at=? WHERE agent_id=? AND source_id=?',
    );
    for (const sourceId of sourceIds) {
      stmt.run(nowMs, nowIso, agentId, sourceId);
    }
  }

  /**
   * Track continuous LLM unavailability for pending confirmed faults and emit muted fallback
   * service card intents once the threshold (default 5m) elapses.
   */
  recordLlmUnavailable(
    agentId: string,
    itemsById: ReadonlyMap<string, ManagedEventSourceItem>,
    nowMs = Date.now(),
  ): EventSourceServiceCardUpsertFrame[] {
    const rows = this.db.prepare(
      "SELECT * FROM source_incidents WHERE agent_id=? AND agent_notify_pending=1 AND incident_id IS NOT NULL AND health_phase IN ('paused_error', 'auth_expired')",
    ).all(agentId) as unknown as IncidentRow[];
    const cards: EventSourceServiceCardUpsertFrame[] = [];
    const nowIso = new Date(nowMs).toISOString();
    for (const row of rows) {
      if (row.fallback_card_sent_at !== null) continue;
      const since = row.llm_unavailable_since ?? nowMs;
      if (row.llm_unavailable_since === null) {
        this.db.prepare('UPDATE source_incidents SET llm_unavailable_since=?, updated_at=? WHERE source_id=?')
          .run(since, nowIso, row.source_id);
      }
      if (nowMs - since < this.llmUnavailableThresholdMs) continue;
      const item = itemsById.get(row.source_id);
      if (!item || !row.incident_id) continue;
      const card = this.buildAndMarkFallbackCard(row, item, 'llm_unavailable', nowMs);
      if (card) cards.push(card);
    }
    return cards;
  }

  /** Emit muted fallback service cards when the unique diagnostic turn itself fails/times out. */
  recordDiagnosticTurnFailed(
    agentId: string,
    sourceIds: readonly string[],
    itemsById: ReadonlyMap<string, ManagedEventSourceItem>,
    nowMs = Date.now(),
  ): EventSourceServiceCardUpsertFrame[] {
    const cards: EventSourceServiceCardUpsertFrame[] = [];
    for (const sourceId of sourceIds) {
      const row = this.getRow(sourceId);
      if (!row || row.agent_id !== agentId || !row.incident_id) continue;
      if (row.health_phase !== 'paused_error' && row.health_phase !== 'auth_expired') continue;
      if (row.fallback_card_sent_at !== null) continue;
      const item = itemsById.get(sourceId);
      if (!item) continue;
      const card = this.buildAndMarkFallbackCard(row, item, 'diagnostic_timeout', nowMs);
      if (card) cards.push(card);
    }
    return cards;
  }

  /** Clear llm_unavailable_since once runtime reports LLM healthy again. */
  clearLlmUnavailable(agentId: string, nowMs = Date.now()): void {
    this.db.prepare('UPDATE source_incidents SET llm_unavailable_since=NULL, updated_at=? WHERE agent_id=? AND llm_unavailable_since IS NOT NULL')
      .run(new Date(nowMs).toISOString(), agentId);
  }

  deleteSource(sourceId: string): void {
    this.db.prepare('DELETE FROM source_incidents WHERE source_id=?').run(sourceId);
  }

  deleteAgent(agentId: string): void {
    this.db.prepare('DELETE FROM source_incidents WHERE agent_id=?').run(agentId);
  }

  clearAll(): void {
    this.db.prepare('DELETE FROM source_incidents').run();
  }

  private buildAndMarkFallbackCard(
    row: IncidentRow,
    item: ManagedEventSourceItem,
    trigger: 'llm_unavailable' | 'diagnostic_timeout',
    nowMs: number,
  ): EventSourceServiceCardUpsertFrame | null {
    if (!row.incident_id) return null;
    const phase = row.health_phase === 'auth_expired' ? 'auth_expired' : 'paused_error';
    const cardKey = `fallback:${item.source_id}:${row.incident_id}`;
    const nowIso = new Date(nowMs).toISOString();
    this.db.prepare(
      'UPDATE source_incidents SET fallback_card_key=?, fallback_card_sent_at=?, updated_at=? WHERE source_id=?',
    ).run(cardKey, nowMs, nowIso, row.source_id);
    return {
      agent_id: item.agent_id,
      source_id: item.source_id,
      card_key: cardKey,
      incident_id: row.incident_id,
      display_name: item.display_name,
      source_type: item.source_type,
      health_phase: phase,
      reason_code: fallbackReasonFor(phase, row.incident_reason, trigger),
      last_success_at: row.last_success_at,
      gap_from: row.gap_from,
      gap_to: row.gap_to,
      settings_path: `/settings/agents/${encodeURIComponent(item.agent_id)}?view=events`,
    };
  }

  private saveRow(row: IncidentRow): void {
    this.db.prepare(`
      INSERT INTO source_incidents (
        source_id, agent_id, source_revision, observed_seq, health_phase, runtime_state,
        incident_id, incident_reason, first_failed_at, online_failed_ms, last_fail_tick_at,
        agent_notified_at, agent_notify_pending, pending_diagnostic_json, fallback_card_key,
        fallback_card_sent_at, llm_unavailable_since, last_success_at, covered_through,
        gap_from, gap_to, gap_reason, consecutive_successes, error_code, error_message,
        next_probe_at, rollback_attempted_revision, last_approved_config_json, account_email, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      )
      ON CONFLICT(source_id) DO UPDATE SET
        agent_id=excluded.agent_id,
        source_revision=excluded.source_revision,
        observed_seq=excluded.observed_seq,
        health_phase=excluded.health_phase,
        runtime_state=excluded.runtime_state,
        incident_id=excluded.incident_id,
        incident_reason=excluded.incident_reason,
        first_failed_at=excluded.first_failed_at,
        online_failed_ms=excluded.online_failed_ms,
        last_fail_tick_at=excluded.last_fail_tick_at,
        agent_notified_at=excluded.agent_notified_at,
        agent_notify_pending=excluded.agent_notify_pending,
        pending_diagnostic_json=excluded.pending_diagnostic_json,
        fallback_card_key=excluded.fallback_card_key,
        fallback_card_sent_at=excluded.fallback_card_sent_at,
        llm_unavailable_since=excluded.llm_unavailable_since,
        last_success_at=excluded.last_success_at,
        covered_through=excluded.covered_through,
        gap_from=excluded.gap_from,
        gap_to=excluded.gap_to,
        gap_reason=excluded.gap_reason,
        consecutive_successes=excluded.consecutive_successes,
        error_code=excluded.error_code,
        error_message=excluded.error_message,
        next_probe_at=excluded.next_probe_at,
        rollback_attempted_revision=excluded.rollback_attempted_revision,
        last_approved_config_json=excluded.last_approved_config_json,
        account_email=excluded.account_email,
        updated_at=excluded.updated_at
    `).run(
      row.source_id, row.agent_id, row.source_revision, row.observed_seq, row.health_phase, row.runtime_state,
      row.incident_id, row.incident_reason, row.first_failed_at, row.online_failed_ms, row.last_fail_tick_at,
      row.agent_notified_at, row.agent_notify_pending, row.pending_diagnostic_json, row.fallback_card_key,
      row.fallback_card_sent_at, row.llm_unavailable_since, row.last_success_at, row.covered_through,
      row.gap_from, row.gap_to, row.gap_reason, row.consecutive_successes, row.error_code, row.error_message,
      row.next_probe_at, row.rollback_attempted_revision, row.last_approved_config_json, row.account_email, row.updated_at,
    );
  }

  private toResult(
    row: IncidentRow,
    extra: {
      shouldCircuitBreak: boolean;
      shouldTryRollback: boolean;
      rollbackConfig?: Record<string, unknown>;
      newConfirmedFailure?: EventSourceFailureDiagnostic;
      recoveryServiceCard?: EventSourceServiceCardUpsertFrame;
    },
  ): IncidentTransitionResult {
    return {
      observedSeq: row.observed_seq,
      healthPhase: row.health_phase,
      runtimeState: row.runtime_state,
      lastSuccessAt: row.last_success_at,
      coveredThrough: row.covered_through,
      coverageGap: toCoverageGap(row),
      incidentId: row.incident_id,
      nextProbeAt: row.next_probe_at,
      agentNotifiedAt: row.agent_notified_at !== null ? new Date(row.agent_notified_at).toISOString() : null,
      errorCode: row.error_code,
      errorMessage: row.error_message,
      ...extra,
    };
  }
}
