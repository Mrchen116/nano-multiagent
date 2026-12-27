import type {
  EventDeliveryMode,
  EventSourceRuntimeState,
  EventSourceType,
  ManagedEventSourceItem,
} from '@nano/product-contracts';

export interface EventSourceStatusUpdate {
  state: EventSourceRuntimeState;
  code?: string | null;
  message?: string | null;
  lastActivityAt?: string | null;
  accountEmail?: string | null;
}

export interface EmittedSourceEvent {
  external_event_id: string;
  delivery: EventDeliveryMode;
  title: string;
  summary?: string;
  payload?: unknown;
  occurred_at?: string;
}

export interface EventSourceRuntime {
  start(): Promise<void>;
  stop(): Promise<void> | void;
  retry?(): Promise<void>;
  /** Reset incremental baseline cursor when the owning Agent is disabled (distinct from normal Node restart). */
  resetCursor?(): Promise<void> | void;
}

export interface EventSourceDiagnosticView {
  source_id: string;
  display_name: string;
  source_type: EventSourceType;
  enabled: boolean;
  runtime_state: EventSourceRuntimeState;
  last_activity_at: string | null;
  error_code: string | null;
  error_message: string | null;
  /** Read-only non-secret launch metadata for local_plugin troubleshooting. */
  command?: string;
  args?: string[];
  cwd?: string | null;
  /** Read-only non-secret account email for gmail troubleshooting. */
  account_email?: string | null;
}

export interface EventSourceFailureDiagnostic {
  alert_id: string;
  agent_id: string;
  source_id: string;
  source_type: EventSourceType;
  display_name: string;
  source_revision: number;
  runtime_state: 'error' | 'auth_expired';
  error_code: string | null;
  error_message: string | null;
  last_activity_at: string | null;
  occurred_at: string;
  command?: string;
  args?: string[];
  cwd?: string | null;
  account_email?: string | null;
}

/** Extract strictly non-secret source location metadata for Agent troubleshooting. */
export function nonSecretSourceMetadata(
  item: ManagedEventSourceItem,
  accountEmailOverride?: string | null,
): Pick<EventSourceDiagnosticView, 'command' | 'args' | 'cwd' | 'account_email'> {
  const cfg = item.config && typeof item.config === 'object' ? item.config : {};
  if (item.source_type === 'local_plugin') {
    const command = typeof cfg.command === 'string' && cfg.command.trim() ? cfg.command : undefined;
    const args = Array.isArray(cfg.args)
      ? cfg.args.filter((entry): entry is string => typeof entry === 'string')
      : undefined;
    const cwd = typeof cfg.cwd === 'string' && cfg.cwd.trim() ? cfg.cwd : null;
    return {
      ...(command !== undefined ? { command } : {}),
      ...(args !== undefined ? { args } : {}),
      ...(cwd !== null ? { cwd } : {}),
    };
  }
  if (item.source_type === 'gmail') {
    const configuredEmail = typeof cfg.account_email === 'string' && cfg.account_email.trim() ? cfg.account_email : null;
    const accountEmail = accountEmailOverride ?? configuredEmail;
    return accountEmail ? { account_email: accountEmail } : {};
  }
  return {};
}
