import type { PersonalAgentIdentity } from './personal-agent.js';
export * from './personal-agent.js';
export * from './agent-lifecycle.js';
export * from './agent-health.js';
export * from './agent-signature.js';
export * from './thread-title.js';
export * from './collaboration.js';
export * from './agent-deletion.js';
export * from './credential-requests.js';
import type { AgentWorkerPolicy, MainAgentRuntime, WorkerRuntime } from './worker-runtimes.js';
export * from './worker-runtimes.js';
export * from './guardrail.js';
export { BUILTIN_MODEL_CATALOG, type BuiltinModelCatalogEntry, type BuiltinModelCatalogModel } from './builtin-model-catalog.js';
export interface SkillRoot {
  path: string;
  source: 'project' | 'agent' | 'global' | 'compat' | 'builtin' | 'workspace';
  audience?: 'root_only' | 'shared' | 'computer_use';
}
export interface AgentConfiguration {
  mainRuntime?: MainAgentRuntime;
  mainRuntimeDisplayName?: string;
  runtimeMode?: string | null;
  workerRuntime?: WorkerRuntime;
  workerRuntimes?: WorkerRuntime[];
  executionMode?: 'native' | 'super';
  workerPolicy?: AgentWorkerPolicy | null;
  agentId: string;
  displayName?: string;
  executionNode?: { id: string; name?: string };
  /** Server-issued personal identity; ordinary Agent configuration cannot grant this role. */
  personal?: PersonalAgentIdentity;
  revision: string;
  workspace: string;
  /** Dedicated per-Agent home directory (e.g. ~/.nanoassistant/agents/<agentId>) decoupled from workspace. */
  agentHome?: string;
  /** Node-managed shared directory for third-party ecosystem CLI tools and repositories (e.g. ~/.nanoassistant/tools). */
  sharedToolsRoot?: string;
  mode: 'single_thread' | 'global';
  collaborationScope?: import('./collaboration.js').CollaborationScope;
  provider: string;
  model: string;
  reasoningEffort?: string;
  maxTokens?: number;
  workflow?: {outputTokenTarget?:number;sizeGuideline?:string};
  modelFallbacks?: { provider: string; model: string; reasoningEffort?: string; maxTokens?: number }[];
  systemPrompt?: string;
  features?: Record<string, boolean>;
  toolAllowlist?: string[];
  skillSelection?: { mode: 'explicit_denylist'; names: string[] };
  skillRoots?: SkillRoot[];
  extensions?: { global?: string; agent?: string; workspace?: string };
  knowledge?: import('./knowledge.js').KnowledgeConfiguration;
  approval?: import('./approval.js').ApprovalConfiguration;
  /** Whether the node currently provides an independent AI safety review (LLM Gate) model for this agent. */
  guardrailEnabled?: boolean;
}
export interface SessionBinding {
  sessionId: string;
  conversationId: string;
  agentId: string;
  ownerId: string;
  cwd: string;
  revision: string;
}
export interface RelayInput {
  /** Execution epoch captured at first admission, retained on redelivery. */
  lifecycle_revision?: number;
  relay_task_id: string;
  agent_id: string;
  conversation_id: string;
  idempotency_key: string;
  metadata: Record<string, unknown> & { interaction_contexts?: import('./interactive.js').InteractionContext[] };
  participants?: { type: string; id: string; user_id: string; display_name: string }[];
  message: {
    id: string;
    content: string;
    sticker?: import('./default-emojis.js').MessageSticker | null;
    reply_to?: import('./chat.js').RelayReply;
    attachment_annotation?: import('./chat.js').AttachmentAnnotationRef;
    attachment_annotations?: import('./chat.js').AttachmentAnnotationBatchItem[];
    interactive?: import('./interactive.js').MessageInteractive;
    interaction_reply?: import('./interactive.js').InteractionSnapshot | null;
    sender_user_id: string;
    sender_type: string;
    thread_root_message_id?: string | null;
    pa_agent_id?: string;
    system_notice?: ({kind:string} & Record<string, unknown>)|null;
    created_at?: string;
    timezone?: string | null;
    sender?: {display_name?: string; represents?: import('./chat.js').PaPrincipal};
    attachments: { url: string; content_type?: string | null; file_name?: string | null }[];
    task_cards?: import('./task-graphs.js').TaskCardRef[];
  };
}
export * from './handoff.js';
export interface RuntimeEvent {
  /** Model-context placement, not another execution of the original event. */
  surfaceOp?: 'append' | { op: 'replace'; startSeq: number; endSeq: number };
  seq: number;
  type: string;
  time: number;
  data: Record<string, unknown>;
}
export interface RuntimePort {
  request: import('./runtime-rpc.js').RuntimeRequest;
  onNotification(listener: import('./runtime-notification.js').NotificationListener): () => void;
  /** Capture the current host generation for one asynchronous reconciliation. */
  capture?(): RuntimePort;
}
export type DeliveryState = 'prepared' | 'sending' | 'completing' | 'confirmed' | 'unknown' | 'failed' | 'withheld' | 'cancelled_by_disable';

/** Host-resolved public messaging identity; never supplied by model arguments. */
export interface MessageApprovalContext {
  target: string;
  sender: { type: 'agent'; agent_id: string };
  recipient: {
    kind: 'owner' | 'user' | 'agent' | 'group' | 'unknown';
    name?: string;
    includes_owner?: boolean;
  };
  channel?: string;
}

export { canonicalAgentConfiguration, agentConfigurationFingerprint, pickDefaultLevel as pickDefaultReasoningLevel, type AgentProfileSummary, type CanonicalAgentConfiguration } from './configuration.js';
export { validateTimeZone, formatLocalTime } from './time.js';
export { approvalDefaults, type ApprovalConfiguration } from './approval.js';
export { DESKTOP_SHELL_PROTOCOL, headlessUnixPlatforms, isHeadlessUnixPlatform, parseReleaseManifest, classifyOriginSecurity, normalizeReleaseBaseUrl,
  nodeUpdateTerminal, nodeUpdateCancellable,
  type OriginSecurityKind, type OriginSecurityClassification, type ParseReleaseManifestOptions,
  type DesktopPlatform, type HeadlessUnixPlatform, type PlatformInstaller,
  type MacDistribution, type ReleaseManifest, type NodeRelease, type NodeUpdateState, type NodeUpdateOperation,
  type NodeUpdateView, type NodeUpdateReport } from './node-update.js';
export * from './desktop-local.js';
export { TRAJECTORY_VERSION, TRAJECTORY_MAX_BYTES, type TrajectoryRun, type TrajectoryJson, type TrajectoryScope, type TrajectoryRequest, type TrajectoryResponse } from './trajectory.js';

/** Native attempts grouped into one product reply and its model notices. */
export interface ModelRunProjection {
  id: string; sessionId: string; turn: number; state: 'running' | 'switching' | 'completed'; terminal?: unknown; switched?: string;
  effortReset?: { from: string; to?: string };
  attempts: { turn: number; route: { provider: string; model: string }; error?: { message: string; code: string } }[];
}

export { encodeTrajectoryValue, TrajectoryValueDecoder } from './trajectory-wire.js';
export * from './interactive.js';
export { interactiveCatalog } from './interactive-catalog.js';

export * from './work-sync.js';
export * from './task-graphs.js';
export * from './task-execution.js';

export interface RuntimeWorkerDetail {
  turnId: string;
  fact: Extract<import('./work-events.js').WorkFact, {type: 'turn_started' | 'message' | 'tool_start' | 'tool_end' | 'turn_end'}>;
}

export interface RuntimeWorkerChange {
  id: string;
  time: number;
  workerId: string;
  rootId: string;
  callId: string;
  label: string;
  runtime: WorkerRuntime;
  runtimeDisplayName?: string;
  state: import('./work-events.js').WorkWorkerFields['status'];
  detail?: RuntimeWorkerDetail;
  launch?: {callId:string; turnId:string};
  /** One finished execution turn. A null total means the provider did not report it. */
  turnUsage?: {id:string; totalTokens:number | null};
}

/** Private runtime Work protocol; a page advances only over the included durable prefix. */
export interface RuntimeWorkPage {
  progress?: import('./work-progress.js').RuntimeProgress;
  durable: true;
  /** Last inherited offset when a read starts before this session's own events. */
  inheritedThroughSeq?: number;
  /** Durable Inbox notification deliveries awaiting product projection acknowledgement. */
  inboxDelivered?: string[];
  workerChanges?: RuntimeWorkerChange[];
  /** Native residency starts whose first child turn falls on this page. */
  launchHistoryNext?: number;
  toolLaunches?: {runId: string; callId: string; turn: number}[];
  events: RuntimeEvent[];
  modelRuns: ModelRunProjection[];
  modelVersion: string;
  throughSeq: number;
  more: boolean;
}
export interface RuntimeWorkChild {
  hasRecordedLaunches?: boolean;
  nativeWorker?: boolean;
  kind: 'child' | 'diagnostic';
  id: string;
  parentId: string;
  label?: string;
  reason?: string;
  workflowRunId?: string;
  mode?: string;
  depth?: number;
  activity?: string;
  hasChildren?: boolean;
  throughSeq?: number;
  modelVersion?: string;
}
export interface RuntimeWorkCatalog {
  children: RuntimeWorkChild[];
  next?: string;
}

/** Durable publication facts, separate from Work presentation and its checkpoint. */
export interface RuntimePublicationEvidence {
  durable: true;
  call?: {turn: number; seq: number};
  reads: RuntimeEvent[];
  throughSeq: number;
  head: number;
}

export type { AgentConfigurationFields, ConfigurationIntent, ConfigurationResult } from './configuration-rpc.js';
export {inspectionTimeouts, parseAgentConfigurationFields} from './configuration-rpc.js';
export * from './work-events.js';
export * from './work-progress.js';
export {decodeWorkEvent, decodeWorkBatch, WorkEventError, workObject} from './work-event-codec.js';
export * from './chat.js';
export * from './permission-presentation.js';
export * from './default-emojis.js';
export * from './attachment-media.js';
export * from './chat-codec.js';
export * from './client-parity.js';
export * from './event-sources.js';

export { intelligentUICatalog, interactiveTools } from './intelligent-ui-catalog.js';
export { definitionsForRole, effectiveFeatures, normalizeLegacyScheduleTools } from './capabilities.js';
export {normalizeKnowledge, DEFAULT_DREAMING_SCHEDULE, type KnowledgeConfiguration} from './knowledge.js';
export {normalizeSkillDenylist, normalizeSkillDenylistName} from './configuration.js';
export {
  isAbsoluteWorkspacePath,
  isPosixAbsoluteWorkspacePath,
  isWindowsAbsoluteWorkspacePath,
  workspacePathPlatformForRuntime,
  type WorkspacePathPlatform,
} from './workspace-path.js';

export type * from './memory-evaluation.js';
