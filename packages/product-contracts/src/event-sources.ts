import { z } from 'zod';

/** Supported external proactive event source types. */
export const EVENT_SOURCE_TYPES = ['webhook', 'local_plugin', 'gmail'] as const;
export type EventSourceType = (typeof EVENT_SOURCE_TYPES)[number];

/** Public delivery modes handled by the platform event pipeline. */
export const EVENT_DELIVERY_MODES = ['silent_inbox', 'immediate_wake'] as const;
export type EventDeliveryMode = (typeof EVENT_DELIVERY_MODES)[number];

/** Observed runtime lifecycle state of a managed event source. */
export const EVENT_SOURCE_RUNTIME_STATES = ['running', 'disabled', 'auth_expired', 'error', 'starting'] as const;
export type EventSourceRuntimeState = (typeof EVENT_SOURCE_RUNTIME_STATES)[number];

/** User-facing honest health phase reported by the node host. */
export const EVENT_SOURCE_HEALTH_PHASES = [
  'healthy',
  'reconnecting',
  'auth_expired',
  'paused_error',
  'disabled',
  'starting',
] as const;
export type EventSourceHealthPhase = (typeof EVENT_SOURCE_HEALTH_PHASES)[number];

/** Provenance of an event source proposal card. */
export const EVENT_SOURCE_PROPOSAL_ORIGINS = ['owner_request', 'fault_repair'] as const;
export type EventSourceProposalOrigin = (typeof EVENT_SOURCE_PROPOSAL_ORIGINS)[number];

/** Closed set of host-emitted fallback service card reason codes. */
export const EVENT_SOURCE_SERVICE_CARD_REASON_CODES = [
  'llm_unavailable',
  'diagnostic_timeout',
  'auth_expired',
  'script_crashed',
  'upstream_unreachable',
  'recovered',
] as const;
export type EventSourceServiceCardReasonCode = (typeof EVENT_SOURCE_SERVICE_CARD_REASON_CODES)[number];

/** Supported managed local plugin script runtimes. */
export const EVENT_SOURCE_PLUGIN_RUNTIMES = ['node', 'python3'] as const;
export type EventSourcePluginRuntime = (typeof EVENT_SOURCE_PLUGIN_RUNTIMES)[number];

/** Bounded coverage gap window reported alongside observed event source health. */
export interface EventSourceCoverageGap {
  from: string;
  to: string;
  reason: string;
}

/** Allowed actions on a conversational event source proposal card. */
export const EVENT_SOURCE_PROPOSAL_ACTIONS = ['create', 'update', 'disable', 'delete'] as const;
export type EventSourceProposalAction = (typeof EVENT_SOURCE_PROPOSAL_ACTIONS)[number];

/** Lifecycle states of a host-controlled event source proposal card. */
export const EVENT_SOURCE_PROPOSAL_STATUSES = ['pending', 'confirmed', 'cancelled', 'expired'] as const;
export type EventSourceProposalStatus = (typeof EVENT_SOURCE_PROPOSAL_STATUSES)[number];

/** Builtin skill name providing local event source authoring instructions for global root agents. */
export const EVENT_SOURCE_DEVELOPMENT_SKILL = 'nano-event-source-development';

export interface EventSourceAad {
  owner_id: string;
  node_id: string;
  agent_id: string;
  source_id: string;
  source_type: EventSourceType;
  secret_revision: number;
}

export interface EventSourceCredentialEnvelope {
  version: number;
  algorithm: string;
  ephemeral_public_key: string;
  salt: string;
  nonce: string;
  ciphertext: string;
}

export interface WebhookEventSourceConfig {
  default_delivery?: EventDeliveryMode;
  override_delivery?: EventDeliveryMode | null;
  note?: string;
  scope_generation?: number;
}

export interface LocalPluginEventSourceConfig {
  command?: string;
  args?: string[];
  cwd?: string;
  summary_note?: string;
  /** Presence enables host-managed one-shot poll mode (15..3600s); omitted preserves legacy stream mode. */
  poll_interval_seconds?: number;
  /** Staging or managed artifact reference resolved strictly inside Agent Home. */
  artifact_ref?: string;
  /** Lowercase 64-hex SHA-256 content digest of the immutable managed artifact package. */
  artifact_digest?: string;
  /** Safe basename of the entry script inside the managed artifact package. */
  entry_filename?: string;
  /** Controlled runtime interpreter for managed artifact packages. */
  runtime?: EventSourcePluginRuntime;
  /** Monotonic scope generation isolating cursors and dedupe keys after target/account changes. */
  scope_generation?: number;
}

export interface GmailEventSourceConfig {
  poll_interval_seconds?: number;
  wake_keywords?: string[];
  wake_senders?: string[];
  ignore_categories?: string[];
  account_email?: string;
  scope_generation?: number;
}

export type EventSourceConfig =
  | WebhookEventSourceConfig
  | LocalPluginEventSourceConfig
  | GmailEventSourceConfig;

export interface ManagedEventSourceItem {
  source_id: string;
  node_id: string;
  agent_id: string;
  source_type: EventSourceType;
  display_name: string;
  enabled: boolean;
  config: Record<string, unknown>;
  secret_key_id?: string | null;
  oauth_client_id?: string;
  secret_envelope?: EventSourceCredentialEnvelope | null;
  secret_revision: number;
  source_revision: number;
}

export interface EventSourceRemovalItem {
  removal_token: string;
  source_id: string;
  agent_id?: string;
  source_type?: EventSourceType;
  deletion_manifest_revision: number;
}

export interface EventSourceManifest {
  request_id: string;
  node_id: string;
  owner_id: string;
  manifest_revision: number;
  sources: ManagedEventSourceItem[];
  removals: EventSourceRemovalItem[];
}

export interface EventSourceStatusFrame {
  source_id: string;
  agent_id: string;
  observed_revision: number;
  runtime_incarnation: string;
  status_sequence: number;
  runtime_state: EventSourceRuntimeState;
  error_code?: string | null;
  error_message?: string | null;
  last_activity_at?: string | null;
  account_email?: string | null;
  /** Cross-restart monotonic sequence persisted in node SQLite to reject stale status frames. */
  observed_seq?: number;
  health_phase?: EventSourceHealthPhase | null;
  last_success_at?: string | null;
  covered_through?: string | null;
  coverage_gap?: EventSourceCoverageGap | null;
  incident_id?: string | null;
  next_probe_at?: string | null;
  agent_notified_at?: string | null;
}

export interface EventSourceReconcileResultFrame {
  request_id?: string;
  manifest_revision: number;
  applied_manifest_revision: number;
  items: {
    source_id: string;
    source_revision: number;
    status: 'applied' | 'failed';
    error_code?: string;
    error_message?: string;
  }[];
  removals: {
    source_id: string;
    removal_token: string;
    status: 'applied' | 'failed';
    error_code?: string;
    error_message?: string;
  }[];
}

export interface EventDeliveryFrame {
  delivery_id: string;
  source_id: string;
  agent_id: string;
  lifecycle_revision: number;
  external_event_id: string;
  delivery_mode: EventDeliveryMode;
  title: string;
  summary?: string;
  payload?: unknown;
  occurred_at: string;
}

export interface EventDeliveryAckFrame {
  delivery_id: string;
  source_id: string;
  agent_id: string;
  external_event_id: string;
  outcome: 'accepted' | 'deduped' | 'dropped_disabled';
}

export interface EventRecentReportFrame {
  source_id: string;
  agent_id: string;
  external_event_id: string;
  delivery_mode: EventDeliveryMode;
  title: string;
  summary?: string;
  outcome: 'inbox' | 'woken' | 'deduped' | 'dropped_disabled';
  occurred_at: string;
}

export interface EventSourceRecentItem {
  id: string;
  source_id: string;
  external_event_id: string;
  delivery_mode: EventDeliveryMode;
  title: string;
  summary: string;
  outcome: string;
  occurred_at: string;
}

export interface EventSourceProposalDraft {
  source_type: EventSourceType;
  display_name: string;
  webhook?: WebhookEventSourceConfig;
  local_plugin?: LocalPluginEventSourceConfig;
  gmail?: GmailEventSourceConfig;
  summary_note?: string;
}

export interface EventSourceProposalCreateFrame {
  agent_id: string;
  node_epoch: number;
  request_key: string;
  source_message_id?: string | null;
  action: EventSourceProposalAction;
  target_source_id?: string | null;
  draft: EventSourceProposalDraft;
  expires_at: number;
  origin?: EventSourceProposalOrigin;
  fault_incident_id?: string | null;
  diagnosis_summary?: string | null;
  change_summary?: string | null;
  diff_preview?: string | null;
  artifact_digest?: string | null;
}

export interface ChatEventSourceProposal {
  proposal_id: string;
  agent_id: string;
  action: EventSourceProposalAction;
  target_source_id?: string | null;
  source_type: EventSourceType;
  display_name: string;
  summary_items: { label: string; value: string }[];
  status: EventSourceProposalStatus;
  expires_at: string;
  resolved_at?: string | null;
  created_source_id?: string | null;
  origin?: EventSourceProposalOrigin;
  fault_incident_id?: string | null;
  diagnosis_summary?: string | null;
  change_summary?: string | null;
  diff_preview?: string | null;
  artifact_digest?: string | null;
}

/** Host-emitted muted fallback service card upsert frame when LLM is unavailable. */
export interface EventSourceServiceCardUpsertFrame {
  agent_id: string;
  source_id: string;
  card_key: string;
  incident_id: string;
  display_name: string;
  source_type: EventSourceType;
  health_phase: 'auth_expired' | 'paused_error' | 'healthy';
  reason_code: EventSourceServiceCardReasonCode;
  last_success_at?: string | null;
  gap_from?: string | null;
  gap_to?: string | null;
  settings_path: string;
}

/** Read projection of a host-emitted muted fallback service card on a 1:1 DM system message. */
export interface ChatEventSourceServiceCard {
  card_id: string;
  card_key: string;
  agent_id: string;
  source_id: string;
  incident_id: string;
  display_name: string;
  source_type: EventSourceType;
  health_phase: 'auth_expired' | 'paused_error' | 'healthy';
  reason_code: EventSourceServiceCardReasonCode;
  last_success_at?: string | null;
  gap_from?: string | null;
  gap_to?: string | null;
  settings_path: string;
  updated_at: string;
}

export interface UnreadEventsSummary {
  total: number;
  by_source: { source_id: string; display_name: string; count: number }[];
}

export interface EventSourceView {
  source_id: string;
  agent_id: string;
  node_id: string;
  source_type: EventSourceType;
  display_name: string;
  enabled: boolean;
  config: Record<string, unknown>;
  secret_configured: boolean;
  webhook_endpoint?: string;
  webhook_token_preview?: string | null;
  source_revision: number;
  secret_revision: number;
  created_at: string;
  updated_at: string;
  observed: {
    runtime_state: EventSourceRuntimeState;
    observed_revision: number;
    observed_seq?: number;
    health_phase?: EventSourceHealthPhase | null;
    error_code?: string | null;
    error_message?: string | null;
    last_activity_at?: string | null;
    last_success_at?: string | null;
    covered_through?: string | null;
    coverage_gap?: EventSourceCoverageGap | null;
    incident_id?: string | null;
    next_probe_at?: string | null;
    agent_notified_at?: string | null;
    rejected_count: number;
    last_rejected_at?: string | null;
    updated_at?: string | null;
  };
}

export const localPluginConfigSchema = z.object({
  command: z.string().trim().min(1).max(512).optional(),
  args: z.array(z.string().max(1024)).max(64).default([]),
  cwd: z.string().trim().min(1).max(1024).optional(),
  summary_note: z.string().trim().max(500).optional(),
  poll_interval_seconds: z.number().int().min(15).max(3600).optional(),
  artifact_ref: z.string().trim().min(1).max(256).optional(),
  artifact_digest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  entry_filename: z.string().trim().min(1).max(128).optional(),
  runtime: z.enum(EVENT_SOURCE_PLUGIN_RUNTIMES).optional(),
  scope_generation: z.number().int().min(1).optional(),
}).strict().superRefine((value, ctx) => {
  const hasManagedArtifact = Boolean(value.runtime && value.artifact_ref && value.artifact_digest && value.entry_filename);
  if (!value.command && !hasManagedArtifact) {
    ctx.addIssue({
      code: 'custom',
      path: ['command'],
      message: 'local_plugin requires either command or managed artifact fields (runtime, entry_filename, artifact_ref, artifact_digest)',
    });
  }
});

export const webhookConfigSchema = z.object({
  default_delivery: z.enum(EVENT_DELIVERY_MODES).default('silent_inbox'),
  override_delivery: z.enum(EVENT_DELIVERY_MODES).nullable().optional(),
  note: z.string().trim().max(500).optional(),
  scope_generation: z.number().int().min(1).optional(),
}).strict();

export const gmailConfigSchema = z.object({
  poll_interval_seconds: z.number().int().min(15).max(3600).default(60),
  wake_keywords: z.array(z.string().trim().min(1).max(120)).max(50).default([]),
  wake_senders: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
  ignore_categories: z.array(z.string().trim().min(1).max(64)).max(20).default(['CATEGORY_PROMOTIONS', 'SPAM', 'TRASH']),
  account_email: z.string().trim().max(256).optional(),
  scope_generation: z.number().int().min(1).optional(),
}).strict();

/** Validate and normalize one local plugin NDJSON stdout message. */
export const localPluginLineSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('event'),
    external_event_id: z.string().trim().min(1).max(256),
    delivery: z.enum(EVENT_DELIVERY_MODES),
    title: z.string().trim().min(1).max(300),
    summary: z.string().max(4000).optional(),
    payload: z.unknown().optional(),
    occurred_at: z.string().trim().min(1).max(64).optional(),
  }),
  z.object({
    type: z.literal('checkpoint'),
    cursor: z.string().max(4096).nullable(),
    coverage_complete: z.boolean().default(true),
  }),
  z.object({
    type: z.literal('heartbeat'),
    at: z.string().trim().max(64).optional(),
  }),
  z.object({
    type: z.literal('error'),
    code: z.string().trim().min(1).max(64),
    message: z.string().trim().min(1).max(500),
  }),
]);

export type LocalPluginStdoutMessage = z.infer<typeof localPluginLineSchema>;

// These schemas are shared by the HTTP, user-stream and Node relay transports.
const text = z.string();
const integer = z.int();
const optionalText = text.nullish();
const sourceType = z.enum(EVENT_SOURCE_TYPES);
const action = z.enum(EVENT_SOURCE_PROPOSAL_ACTIONS);
const delivery = z.enum(EVENT_DELIVERY_MODES);
const runtimeState = z.enum(EVENT_SOURCE_RUNTIME_STATES);
const healthPhase = z.enum(EVENT_SOURCE_HEALTH_PHASES);
const proposalOrigin = z.enum(EVENT_SOURCE_PROPOSAL_ORIGINS);
const serviceCardHealthPhase = z.enum(['auth_expired', 'paused_error', 'healthy']);
const serviceCardReasonCode = z.enum(EVENT_SOURCE_SERVICE_CARD_REASON_CODES);
const coverageGapSchema = z.object({ from: text, to: text, reason: text }) satisfies z.ZodType<EventSourceCoverageGap>;
const config = z.record(text, z.unknown());

export const eventProposal = z.object({
  proposal_id: text, agent_id: text, action, target_source_id: optionalText, source_type: sourceType,
  display_name: text, summary_items: z.array(z.object({label:text, value:text})),
  status: z.enum(EVENT_SOURCE_PROPOSAL_STATUSES), expires_at: text, resolved_at: optionalText, created_source_id: optionalText,
  origin: proposalOrigin.optional(), fault_incident_id: optionalText, diagnosis_summary: optionalText,
  change_summary: optionalText, diff_preview: optionalText, artifact_digest: optionalText,
}) satisfies z.ZodType<ChatEventSourceProposal>;

export const eventSourceServiceCard = z.object({
  card_id: text, card_key: text, agent_id: text, source_id: text, incident_id: text,
  display_name: text, source_type: sourceType, health_phase: serviceCardHealthPhase,
  reason_code: serviceCardReasonCode, last_success_at: optionalText, gap_from: optionalText,
  gap_to: optionalText, settings_path: text, updated_at: text,
}) satisfies z.ZodType<ChatEventSourceServiceCard>;

export const eventSourceView = z.object({
  source_id:text, agent_id:text, node_id:text, source_type:sourceType, display_name:text, enabled:z.boolean(),
  config, secret_configured:z.boolean(), webhook_endpoint:text.optional(), webhook_token_preview:optionalText,
  source_revision:integer, secret_revision:integer, created_at:text, updated_at:text,
  observed:z.object({
    runtime_state:runtimeState, observed_revision:integer, observed_seq:integer.nonnegative().optional(),
    health_phase:healthPhase.nullish(), error_code:optionalText, error_message:optionalText,
    last_activity_at:optionalText, last_success_at:optionalText, covered_through:optionalText,
    coverage_gap:coverageGapSchema.nullish(), incident_id:optionalText, next_probe_at:optionalText,
    agent_notified_at:optionalText, rejected_count:integer, last_rejected_at:optionalText, updated_at:optionalText,
  }),
}) satisfies z.ZodType<EventSourceView>;

export const eventSourceRecentItem = z.object({
  id:text, source_id:text, external_event_id:text, delivery_mode:delivery, title:text, summary:text, outcome:text, occurred_at:text,
}) satisfies z.ZodType<EventSourceRecentItem>;

export const eventSourceManifest = z.object({
  request_id:text, node_id:text, owner_id:text, manifest_revision:integer,
  sources:z.array(z.object({source_id:text,node_id:text,agent_id:text,source_type:sourceType,display_name:text,enabled:z.boolean(),
    config,secret_key_id:optionalText,oauth_client_id:text.optional(), secret_envelope:z.object({version:integer,algorithm:text,ephemeral_public_key:text,salt:text,nonce:text,ciphertext:text}).nullish(),
    secret_revision:integer,source_revision:integer})),
  removals:z.array(z.object({removal_token:text,source_id:text,agent_id:text.optional(),source_type:sourceType.optional(),deletion_manifest_revision:integer})),
}) satisfies z.ZodType<EventSourceManifest>;

export const eventDelivery = z.object({delivery_id:text,source_id:text,agent_id:text,lifecycle_revision:integer,external_event_id:text,
  delivery_mode:delivery,title:text,summary:text.optional(),payload:z.unknown().optional(),occurred_at:text}) satisfies z.ZodType<EventDeliveryFrame>;

const applied = z.object({source_id:text,status:z.enum(['applied','failed']),error_code:text.optional(),error_message:text.optional()});
export const eventRequests = {
  'event_source.reconcile.result': z.object({request_id:text.optional(),manifest_revision:integer,applied_manifest_revision:integer,
    items:z.array(applied.extend({source_revision:integer})),removals:z.array(applied.extend({removal_token:text}))}) satisfies z.ZodType<EventSourceReconcileResultFrame>,
  'event_source.status': z.object({
    source_id:text, agent_id:text, observed_revision:integer, runtime_incarnation:text, status_sequence:integer,
    runtime_state:runtimeState, error_code:optionalText, error_message:optionalText, last_activity_at:optionalText, account_email:optionalText,
    observed_seq:integer.nonnegative().optional(), health_phase:healthPhase.nullish(), last_success_at:optionalText,
    covered_through:optionalText, coverage_gap:coverageGapSchema.nullish(), incident_id:optionalText,
    next_probe_at:optionalText, agent_notified_at:optionalText,
  }) satisfies z.ZodType<EventSourceStatusFrame>,
  'event.delivery.ack': z.object({delivery_id:text,source_id:text,agent_id:text,external_event_id:text,outcome:z.enum(['accepted','deduped','dropped_disabled'])}) satisfies z.ZodType<EventDeliveryAckFrame>,
  'event.recent_report': z.object({source_id:text,agent_id:text,external_event_id:text,delivery_mode:delivery,title:text,summary:text.optional(),
    outcome:z.enum(['inbox','woken','deduped','dropped_disabled']),occurred_at:text}) satisfies z.ZodType<EventRecentReportFrame>,
  'event_source.proposal.create': z.object({
    agent_id:text, node_epoch:integer, request_key:text, source_message_id:optionalText, action, target_source_id:optionalText,
    draft:z.looseObject({source_type:sourceType,display_name:text,webhook:webhookConfigSchema.optional(),local_plugin:localPluginConfigSchema.optional(),
      gmail:gmailConfigSchema.optional(),summary_note:text.optional()}),
    expires_at:integer, origin:proposalOrigin.optional(), fault_incident_id:optionalText,
    diagnosis_summary:z.string().trim().min(1).max(240).nullish(), change_summary:z.string().trim().min(1).max(300).nullish(),
    diff_preview:z.string().max(2000).nullish(), artifact_digest:z.string().regex(/^[0-9a-f]{64}$/).nullish(),
  }) satisfies z.ZodType<EventSourceProposalCreateFrame>,
  'event_source.service_card.upsert': z.object({
    agent_id:text, source_id:text, card_key:text, incident_id:text, display_name:text, source_type:sourceType,
    health_phase:serviceCardHealthPhase, reason_code:serviceCardReasonCode, last_success_at:optionalText,
    gap_from:optionalText, gap_to:optionalText, settings_path:text,
  }) satisfies z.ZodType<EventSourceServiceCardUpsertFrame>,
};

/** Projections of Google's OAuth and Gmail replies consumed by the IM callback and the event source. */
export const gmailReplies = {
  token: z.object({access_token:text.optional(),refresh_token:text.optional(),expires_in:z.number().optional(),
    error:text.optional(),error_description:text.optional()}),
  profile: z.object({historyId:text.optional(),emailAddress:text.optional()}),
  history: z.object({historyId:text,nextPageToken:text.optional(),history:z.array(z.object({
    messagesAdded:z.array(z.object({message:z.object({id:text})})).optional(),
  })).optional()}),
  message: z.object({id:text,threadId:text.optional(),labelIds:z.array(text).optional(),snippet:text.optional(),
    internalDate:text.optional(),payload:z.object({headers:z.array(z.object({name:text,value:text})).optional()}).optional()}),
};
export type GmailMessageResponse = z.output<typeof gmailReplies.message>;


/** Only the effective consumer identity is immutable across display and filtering edits. */
export function eventSourceConsumer(type: EventSourceType, config: Record<string, unknown>, clientId?: string) {
  if (type === 'local_plugin') {
    const { command, args, cwd, runtime, entry_filename, artifact_ref, artifact_digest } = localPluginConfigSchema.parse(config);
    if (runtime || entry_filename || artifact_ref || artifact_digest) {
      return {
        command: command ?? null,
        args,
        cwd: cwd ?? null,
        runtime: runtime ?? null,
        entry_filename: entry_filename ?? null,
        artifact_ref: artifact_ref ?? null,
        artifact_digest: artifact_digest ?? null,
      };
    }
    return { command, args, cwd: cwd ?? null };
  }
  if (type === 'gmail') return { account_email: config.account_email ?? null, client_id: clientId ?? null };
  throw new Error('Webhook authentication belongs to IM');
}

/** Bind a durable credential to the exact listener and resource revision, independent of reconnects. */
export function eventSecretAad(aad: EventSourceAad, keyId: string, config: Record<string, unknown>, clientId?: string) {
  return { ...aad, version: 2, purpose: 'event-source', key_id: keyId, consumer: eventSourceConsumer(aad.source_type, config, clientId) };
}

export const gmailGrant = z.object({
  owner_id: text, node_id: text, node_epoch: integer, key_id: text, agent_id: text, source_id: text,
  source_revision: integer, secret_revision: integer, state: text, redirect_uri: text, expires_at: text, client_id: text,
}).strict();
export type GmailGrant = z.infer<typeof gmailGrant>;
