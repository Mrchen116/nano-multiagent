import type {
  EventDeliveryMode,
  EventSourceCoverageGap,
  EventSourceHealthPhase,
  EventSourcePluginRuntime,
  EventSourceRuntimeState,
  EventSourceStatusFrame,
  EventSourceType,
  ManagedEventSourceItem,
} from '@nano/product-contracts';
import type { CommitPollBatchInput, CommitPollBatchResult, PollCursorRecord } from './event-inbox.js';

export type EventIngestOutcome = 'inbox' | 'woken' | 'deduped' | 'dropped_disabled';

export interface EventSourceStatusUpdate {
  state: EventSourceRuntimeState;
  code?: string | null;
  message?: string | null;
  lastActivityAt?: string | null;
  accountEmail?: string | null;
  /** True only when a real upstream check or atomic poll commit succeeded (never 3s alive or heartbeat). */
  checkSucceeded?: boolean;
  /** True for transient jitter (network/proxy/429/5xx/sleep) handled silently by host backoff. */
  transient?: boolean;
  /** True for deterministic breakage (missing file/digest mismatch/syntax error/3 rapid crashes). */
  deterministic?: boolean;
  /** Optional explicit user-facing health phase hint. */
  healthPhase?: EventSourceHealthPhase;
  /** ISO timestamp covered by the last successful real check. */
  coveredThrough?: string | null;
  /** Whether the check completed coverage without skipping a window. */
  coverageComplete?: boolean;
  /** Next scheduled host retry/probe timestamp when reconnecting. */
  nextProbeAt?: string | null;
}

export interface EmittedSourceEvent {
  external_event_id: string;
  delivery: EventDeliveryMode;
  title: string;
  summary?: string;
  payload?: unknown;
  occurred_at?: string;
}

export interface EventSourceCallbacks {
  status(report: EventSourceStatusUpdate): void;
  emit(event: EmittedSourceEvent): Promise<EventIngestOutcome>;
  commitPollBatch?(input: Omit<CommitPollBatchInput, 'agent_id' | 'source_id' | 'source_name' | 'source_type'>): Promise<{
    result: CommitPollBatchResult;
    outcomes: EventIngestOutcome[];
  }>;
  getPollCursor?(scopeGeneration?: number): PollCursorRecord | undefined;
}

export interface EventSourceRuntime {
  start(): Promise<void>;
  stop(): Promise<void> | void;
  retry?(): Promise<void>;
  /** Stop polling/restarting after the host circuit-breaks a confirmed fault. */
  pauseCircuit?(): Promise<void> | void;
  /** Reset incremental baseline cursor when the owning Agent is disabled (distinct from normal Node restart). */
  resetCursor?(): Promise<void> | void;
}

export interface EventSourceDiagnosticView {
  source_id: string;
  display_name: string;
  source_type: EventSourceType;
  enabled: boolean;
  runtime_state: EventSourceRuntimeState;
  health_phase: EventSourceHealthPhase;
  last_activity_at: string | null;
  last_success_at: string | null;
  covered_through: string | null;
  coverage_gap: EventSourceCoverageGap | null;
  incident_id: string | null;
  next_probe_at: string | null;
  agent_notified_at: string | null;
  error_code: string | null;
  error_message: string | null;
  /** Read-only non-secret launch metadata for local_plugin troubleshooting. */
  command?: string;
  args?: string[];
  cwd?: string | null;
  poll_interval_seconds?: number;
  artifact_ref?: string;
  artifact_digest?: string;
  entry_filename?: string;
  runtime?: EventSourcePluginRuntime;
  scope_generation?: number;
  /** Read-only non-secret account email for gmail troubleshooting. */
  account_email?: string | null;
}

export interface EventSourceFailureDiagnostic {
  alert_id: string;
  incident_id: string;
  agent_id: string;
  source_id: string;
  source_type: EventSourceType;
  display_name: string;
  source_revision: number;
  runtime_state: 'error' | 'auth_expired';
  health_phase: 'auth_expired' | 'paused_error';
  error_code: string | null;
  error_message: string | null;
  last_activity_at: string | null;
  last_success_at: string | null;
  covered_through: string | null;
  coverage_gap: EventSourceCoverageGap | null;
  first_failed_at: string;
  occurred_at: string;
  command?: string;
  args?: string[];
  cwd?: string | null;
  poll_interval_seconds?: number;
  artifact_ref?: string;
  artifact_digest?: string;
  entry_filename?: string;
  runtime?: EventSourcePluginRuntime;
  scope_generation?: number;
  account_email?: string | null;
}

/** Extract strictly non-secret source location metadata for Agent troubleshooting. */
export function nonSecretSourceMetadata(
  item: ManagedEventSourceItem,
  accountEmailOverride?: string | null,
): Pick<
  EventSourceDiagnosticView,
  | 'command'
  | 'args'
  | 'cwd'
  | 'poll_interval_seconds'
  | 'artifact_ref'
  | 'artifact_digest'
  | 'entry_filename'
  | 'runtime'
  | 'scope_generation'
  | 'account_email'
> {
  const cfg = item.config && typeof item.config === 'object' ? item.config : {};
  const scopeGeneration = typeof cfg.scope_generation === 'number' && Number.isInteger(cfg.scope_generation) && cfg.scope_generation >= 1
    ? cfg.scope_generation
    : undefined;
  if (item.source_type === 'local_plugin') {
    const command = typeof cfg.command === 'string' && cfg.command.trim() ? cfg.command : undefined;
    const args = Array.isArray(cfg.args)
      ? cfg.args.filter((entry): entry is string => typeof entry === 'string')
      : undefined;
    const cwd = typeof cfg.cwd === 'string' && cfg.cwd.trim() ? cfg.cwd : null;
    const pollInterval = typeof cfg.poll_interval_seconds === 'number' && Number.isInteger(cfg.poll_interval_seconds)
      ? cfg.poll_interval_seconds
      : undefined;
    const artifactRef = typeof cfg.artifact_ref === 'string' && cfg.artifact_ref.trim() ? cfg.artifact_ref : undefined;
    const artifactDigest = typeof cfg.artifact_digest === 'string' && /^[0-9a-f]{64}$/.test(cfg.artifact_digest)
      ? cfg.artifact_digest
      : undefined;
    const entryFilename = typeof cfg.entry_filename === 'string' && cfg.entry_filename.trim() ? cfg.entry_filename : undefined;
    const runtime = cfg.runtime === 'node' || cfg.runtime === 'python3' ? cfg.runtime : undefined;
    return {
      ...(command !== undefined ? { command } : {}),
      ...(args !== undefined ? { args } : {}),
      ...(cwd !== null ? { cwd } : {}),
      ...(pollInterval !== undefined ? { poll_interval_seconds: pollInterval } : {}),
      ...(artifactRef !== undefined ? { artifact_ref: artifactRef } : {}),
      ...(artifactDigest !== undefined ? { artifact_digest: artifactDigest } : {}),
      ...(entryFilename !== undefined ? { entry_filename: entryFilename } : {}),
      ...(runtime !== undefined ? { runtime } : {}),
      ...(scopeGeneration !== undefined ? { scope_generation: scopeGeneration } : {}),
    };
  }
  if (item.source_type === 'gmail') {
    const configuredEmail = typeof cfg.account_email === 'string' && cfg.account_email.trim() ? cfg.account_email : null;
    const accountEmail = accountEmailOverride ?? configuredEmail;
    return {
      ...(accountEmail ? { account_email: accountEmail } : {}),
      ...(scopeGeneration !== undefined ? { scope_generation: scopeGeneration } : {}),
    };
  }
  return scopeGeneration !== undefined ? { scope_generation: scopeGeneration } : {};
}

/** Merge carried account_email and last_activity_at across superseded outbox status frames for the same revision. */
export function coalesceEventSourceStatusPayload(
  payload: Record<string, unknown>,
  existingRows: readonly { seq: number; payload: string }[],
): Record<string, unknown> {
  if (!existingRows.length) return payload;
  let carriedEmail = typeof payload.account_email === 'string' && payload.account_email ? payload.account_email : undefined;
  let carriedActivity = typeof payload.last_activity_at === 'string' && payload.last_activity_at ? payload.last_activity_at : undefined;
  for (const row of existingRows) {
    try {
      const parsed = JSON.parse(row.payload) as Record<string, unknown>;
      if (parsed.observed_revision !== payload.observed_revision) continue;
      if (!carriedEmail && typeof parsed.account_email === 'string' && parsed.account_email) carriedEmail = parsed.account_email;
      if (!carriedActivity && typeof parsed.last_activity_at === 'string' && parsed.last_activity_at) carriedActivity = parsed.last_activity_at;
    } catch {
      /* ignore malformed legacy payload */
    }
  }
  return {
    ...payload,
    ...(carriedActivity ? { last_activity_at: carriedActivity } : {}),
    ...(carriedEmail ? { account_email: carriedEmail } : {}),
  };
}

/** Build one read-only diagnostic view row for events(action="sources"). */
export function buildEventSourceDiagnosticView(
  item: ManagedEventSourceItem,
  disabled: boolean,
  active: { state: EventSourceRuntimeState; errorCode: string | null; errorMessage: string | null; lastActivityAt: string | null } | undefined,
  recorded: { state: EventSourceRuntimeState; errorCode: string | null; errorMessage: string | null; lastActivityAt: string | null } | undefined,
  inc: {
    runtime_state: EventSourceRuntimeState;
    health_phase: EventSourceHealthPhase;
    last_success_at: string | null;
    covered_through: string | null;
    gap_from: string | null;
    gap_to: string | null;
    gap_reason: string | null;
    incident_id: string | null;
    next_probe_at: string | null;
    agent_notified_at: number | null;
    error_code: string | null;
    error_message: string | null;
    account_email: string | null;
  } | undefined,
): EventSourceDiagnosticView {
  const state: EventSourceRuntimeState = inc?.runtime_state
    ?? active?.state
    ?? recorded?.state
    ?? (disabled ? 'disabled' : item.source_type === 'webhook' ? 'running' : 'starting');
  const healthPhase = inc?.health_phase
    ?? (disabled ? 'disabled' : item.source_type === 'webhook' ? 'healthy' : 'starting');
  return {
    source_id: item.source_id,
    display_name: item.display_name,
    source_type: item.source_type,
    enabled: item.enabled,
    runtime_state: state,
    health_phase: healthPhase,
    last_activity_at: active?.lastActivityAt ?? recorded?.lastActivityAt ?? inc?.last_success_at ?? null,
    last_success_at: inc?.last_success_at ?? null,
    covered_through: inc?.covered_through ?? null,
    coverage_gap: inc?.gap_from && inc?.gap_to ? { from: inc.gap_from, to: inc.gap_to, reason: inc.gap_reason ?? 'interrupted' } : null,
    incident_id: inc?.incident_id ?? null,
    next_probe_at: inc?.next_probe_at ?? null,
    agent_notified_at: inc?.agent_notified_at != null ? new Date(inc.agent_notified_at).toISOString() : null,
    error_code: inc?.error_code ?? active?.errorCode ?? recorded?.errorCode ?? null,
    error_message: inc?.error_message ?? active?.errorMessage ?? recorded?.errorMessage ?? null,
    ...nonSecretSourceMetadata(item, inc?.account_email),
  };
}

/** Build an EventSourceStatusFrame from an incident state transition and runtime report. */
export function buildEventSourceStatusFrame(
  item: ManagedEventSourceItem,
  incarnation: string,
  sequence: number,
  report: EventSourceStatusUpdate,
  transition: {
    observedSeq: number;
    runtimeState: EventSourceRuntimeState;
    healthPhase: EventSourceHealthPhase;
    errorCode: string | null;
    errorMessage: string | null;
    lastSuccessAt: string | null;
    coveredThrough: string | null;
    coverageGap: EventSourceCoverageGap | null;
    incidentId: string | null;
    nextProbeAt: string | null;
    agentNotifiedAt: string | null;
  },
): EventSourceStatusFrame {
  return {
    source_id: item.source_id,
    agent_id: item.agent_id,
    observed_revision: item.source_revision,
    runtime_incarnation: incarnation,
    status_sequence: sequence,
    observed_seq: transition.observedSeq,
    runtime_state: transition.runtimeState,
    health_phase: transition.healthPhase,
    error_code: transition.errorCode,
    error_message: transition.errorMessage,
    last_activity_at: report.lastActivityAt ?? null,
    last_success_at: transition.lastSuccessAt,
    covered_through: transition.coveredThrough,
    coverage_gap: transition.coverageGap,
    incident_id: transition.incidentId,
    next_probe_at: transition.nextProbeAt,
    agent_notified_at: transition.agentNotifiedAt,
    ...(report.accountEmail ? { account_email: report.accountEmail } : {}),
  };
}

