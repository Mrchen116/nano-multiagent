/// <reference lib="es2024.promise" />
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  acpLaunchSignature,
  approvalDefaults,
  DEFAULT_DREAMING_SCHEDULE,
  isCustomAcpWorkerRuntime,
  isExternalCliMainRuntime,
  presentPermissionRequest,
  type AgentConfiguration,
  type ExternalCliMainRuntime,
  type ResolvedAcpWorkerLaunchConfig,
  type WorkerRuntimeCatalogItem,
  type WorkUsage,
} from '@nano/product-contracts';
import type {
  ControlInput,
  ControlResult,
  NotificationListener,
  ProductCallMethod,
} from '@nano/product-contracts/runtime-rpc';
import { createNodeDocumentFileSystem } from '../knowledge/atomic-write.js';
import { MemoryDocuments, memoryEntryLimit, proactivityPolicyLimit } from '../knowledge/memory-documents.js';
import {
  canonicalDreamingTimeZone,
  DREAMING_MAX_INTEGRATED_TASK_IDS,
  mergeDreamingScheduleHandoff,
  resolveInitialDreamingCycles,
  shouldDeferProactiveNightly,
  type DreamingHandoffSnapshot,
} from '../knowledge/dreaming-schedule.js';
import { initializeRoleDocument, roleDocument } from '../knowledge/role-document.js';
import { ANTIGRAVITY_MAX_INPUT_BYTES } from '../drivers/acp-driver.js';
import { acknowledged, type CliProcess } from '../drivers/cli-process.js';
import { isProcessExited, terminateRuntimeTree } from '../drivers/process-tree.js';
import { cliOneshotText, cliSignature } from '../drivers/signature.js';
import { DEFAULT_CODEX_RESUME_RETRY_DELAYS_MS, openCliWorker, type CliEndState } from '../drivers/drivers.js';
import { classifyCliError, isCliSessionLostError, isCodexActiveWriterError } from '../drivers/error-classification.js';
import { isNativeSubagentToolName } from '../drivers/auth-probe.js';
import { SecretRedactionCore } from '../credentials/redaction-core.js';
import type { HostCredentialVault } from '../credentials/host-credential-vault.js';
import type { HostDynamicMcpProxy } from '../credentials/host-dynamic-mcp.js';
import type { NodeSurfaceLockCoordinator } from '../computer/surface-lock.js';
import {
  HostComputerGateExecutor,
  type HostComputerGateExecutorOptions,
} from '../computer/computer-gate-executor.js';
import { HostEventLedger } from '../ledger/event-ledger.js';
import { buildRuntimeContextXml, InboxMediaStaging, type StagedInboxMedia } from '../ledger/pending-context.js';
import {
  HostMcpGateway,
  type HostComputerExecutor,
  type HostScheduleBridge,
} from '../mcp/host-gateway.js';
import {
  mergeTurnRoutes,
  normalizeHostApprovalDecision,
  resolveTurnRoute,
  type ActiveTurnContext,
  type HostApprovalDecision,
  type HostApprovalOutcome,
  type HostApprovalRequest,
  type TurnApprovalRoute,
  type TurnInputSource,
} from '../mcp/security-gate.js';
import { CliCatalogInspector, cliMainToolsForConfig } from './catalog-inspector.js';
import { buildCliMainSystemPrompt } from './prompt-builder.js';
import { LocalCliWorkers } from './cli-workers.js';
import {
  projectPersistedWorkChild,
  projectPersistedWorkChildPage,
  projectPersistedWorkChildren,
} from './cli-worker-work.js';
import { WorkerWarmPool, type WorkerWarmPoolPolicy } from './worker-warm-pool.js';
import type { HostScheduler } from '../scheduler/host-scheduler.js';
import {
  isolateDiskProactivitySignalsToLedger,
  type CliDreamingRunner,
} from '../knowledge/cli-dreaming-runner.js';

export const DEFAULT_CLI_IDLE_TIMEOUT_MS = 15 * 60 * 1000;

export type CliSessionLifecycleState = 'dormant' | 'running' | 'idle_warm' | 'hibernated' | 'degraded_paused';

export interface HandoffSnapshotProvider {
  consume(agentId: string, conversationId: string): { fromRuntime: string; toRuntime: string; content: string } | null;
  save(params: {
    agentId: string;
    conversationId: string;
    fromRuntime: import('@nano/product-contracts').MainAgentRuntime;
    toRuntime: import('@nano/product-contracts').MainAgentRuntime;
    content: string;
  }): unknown;
  purgeAgent?(agentId: string): void;
}

export interface CliMainRuntimeOptions {
  /** Initial external CLI agents managed by this runtime partition. */
  agents?: AgentConfiguration[];
  /** Node-owned shared services. */
  credentials?: HostCredentialVault;
  dynamicMcp?: HostDynamicMcpProxy;
  surfaceLock?: NodeSurfaceLockCoordinator;
  scheduler?: HostScheduleBridge;
  /** Node-authoritative HostScheduler for full schedule RPCs, logical clock advance, and deletion cleanup. */
  hostScheduler?: HostScheduler;
  /** Optional sandbox Dreaming runner for external CLI main agents. */
  dreamingRunner?: CliDreamingRunner;
  computer?: HostComputerExecutor;
  /** Optional node-level independent LLM Gate review callback for `computer_use` actions. */
  reviewComputerUse?: HostComputerGateExecutorOptions['reviewComputerUse'];
  handoffs?: HandoffSnapshotProvider;
  redaction?: SecretRedactionCore;
  /** Idle hibernation timeout (defaults to 15 minutes = 900_000ms). */
  idleTimeoutMs?: number;
  /** Optional policy override for the shared external CLI worker warm pool. */
  workerWarmPoolPolicy?: Partial<WorkerWarmPoolPolicy>;
  /** Optional CLI binary path overrides for tests. */
  executableOverrides?: Partial<Record<ExternalCliMainRuntime, string>>;
  /** Resolved custom ACP v1 launch configurations on this node (updated live on catalog refresh). */
  acpWorkers?: readonly ResolvedAcpWorkerLaunchConfig[];
  /** Optional clock provider for deterministic tests. */
  now?: () => number;
  /** Optional backoff schedule (ms) for Codex `thread/resume` active-writer lock retries. */
  resumeRetryDelaysMs?: readonly number[];
  /** Optional process-tree terminator override for deterministic teardown tests. */
  terminateTree?: (pid: number) => Promise<void>;
  /** Optional PID liveness probe override for deterministic teardown tests. */
  isProcessExited?: (pid: number) => boolean;
  /** Maximum wait (ms) for a reaped tracked PID to exit before failing closed (defaults to 2_000ms). */
  pidExitWaitMs?: number;
  /** Optional callback when an external CLI main agent hits auth/rate-limit failure or recovers. */
  onHealthSignal?: (event: {
    agentId: string;
    sessionId: string;
    runtime: ExternalCliMainRuntime;
    status: 'healthy' | 'degraded';
    category?: 'cli_auth_required' | 'cli_rate_limited';
    detail?: string;
  }) => void;
  /** Optional callback invoked to check/probe CLI auth when an auth failure signal is observed. */
  confirmCliAuth?: (runtime: ExternalCliMainRuntime) => Promise<'authenticated' | 'unauthenticated' | 'unknown'>;
  /** Resolve the authoritative conversationId for a bound sessionId (ensures SingleThread per-conversation handoff). */
  resolveConversationId?: (sessionId: string) => string | undefined;
}

interface PendingApprovalEntry {
  requestId: string;
  agentId: string;
  sessionId: string;
  timer?: NodeJS.Timeout;
  resolve: (decision: { outcome: HostApprovalOutcome; reason?: string }) => void;
}

type CliDriver = Awaited<ReturnType<typeof openCliWorker>>;

interface RetiringSessionResources {
  driver?: CliDriver;
  process?: CliProcess;
  gateway?: HostMcpGateway;
  controller?: AbortController;
  error?: unknown;
}

interface LiveSessionSlot {
  sessionId: string;
  agentId: string;
  conversationId: string;
  state: CliSessionLifecycleState;
  activeTurn?: ActiveTurnContext & { hasBackgroundInput: boolean; inputIds: string[] };
  contextUsage?: WorkUsage;
  activeTurnNumber: number;
  activeTurnId?: string;
  activeTurnPendingInboxIds?: Set<string>;
  activeTurnSteerInboxIds?: Set<string>;
  activeTurnSteerSends?: Promise<unknown>[];
  activeTurnPromptSent?: boolean;
  activeTurnHasModelOutput?: boolean;
  activeStreamChunkIndex?: number;
  activeStreamStarted?: boolean;
  lastPersistedAssistantText?: string;
  activeTurnDone?: PromiseWithResolvers<{ state: CliEndState; text: string; usage?: number | WorkUsage | null }>;
  activeTurnPromise?: Promise<void>;
  activeMediaPaths: Set<string>;
  controller?: AbortController;
  process?: CliProcess;
  interrupting?: boolean;
  lastActivityAt?: number;
  closing?: Promise<void>;
  driver?: CliDriver;
  acpLaunchSignature?: string;
  gateway?: HostMcpGateway;
  retiring?: RetiringSessionResources;
  workers?: LocalCliWorkers;
  idleTimer?: ReturnType<typeof setTimeout>;
  queuedInputs: Array<{
    inputId: string;
    text: string;
    source: Record<string, unknown>;
    projectedContent: Array<Record<string, unknown>>;
    rawContent: unknown[];
    inputSource: TurnInputSource;
    route: TurnApprovalRoute;
    interactive: boolean;
    isExternalEvent: boolean;
    isProactiveWake?: boolean;
    ownerRequestId?: string;
    stagedMedia: StagedInboxMedia[];
  }>;
  memoryNotice?: string;
  guardrailNotice?: string;
  rehydrated?: 'reset' | 'lost';
  retryingRehydrate?: boolean;
  skippedHostToolCallIds?: Set<string>;
  trackedPids: Map<number, CliProcess | undefined>;
  trackedCliSessionId?: string;
}

function unsupportedForCliError(feature: string, runtime: string): Error {
  return Object.assign(new Error(`${feature} is not supported on external CLI main runtime "${runtime}".`), {
    code: 'unsupported_for_main_runtime',
    runtime,
  });
}

function isInboxNotificationSource(source: Record<string, unknown> | undefined): boolean {
  return source?.kind === 'system' && (source.channel === 'inbox' || source.channel === 'inbox-background');
}

/**
 * Classify a runtime input `source` into its turn source label, three-state security route,
 * external-event taint flag, and optional direct/represented principal message reference.
 *
 * Non-PA sessions map verified `source.kind === 'represented'` inputs to `route: 'return_to_agent'`
 * (neither unattended nor human-card interactive), whereas PA sessions never elevate `represented`
 * inputs into interactive or represented authority.
 */
export function classifyInputSource(
  source: Record<string, unknown> | undefined,
  isPersonal = false,
): {
  inputSource: TurnInputSource;
  route: TurnApprovalRoute;
  interactive: boolean;
  isExternalEvent: boolean;
  ownerRequestId?: string;
} {
  const kind = String(source?.kind ?? 'human');
  const channel = String(source?.channel ?? '');
  const messageId = typeof source?.messageId === 'string' ? source.messageId : undefined;

  if (source?.credentialResume) {
    return {
      inputSource: 'credential_resume',
      route: 'interactive',
      interactive: true,
      isExternalEvent: false,
      ownerRequestId: messageId,
    };
  }
  if (channel === 'event' || channel === 'external_event' || channel === 'event-source-diagnostic' || channel.startsWith('event:')) {
    return { inputSource: 'external_event', route: 'unattended', interactive: false, isExternalEvent: true };
  }
  if (kind === 'system' && channel === 'runtime-recovery') {
    return { inputSource: 'runtime-recovery', route: 'unattended', interactive: false, isExternalEvent: false };
  }
  if (channel === 'inbox') {
    // Global/PA chat wakes arrive via channel='inbox'; verified owner/principal message IDs are harvested on inbox(action="read").
    return { inputSource: 'user', route: 'interactive', interactive: true, isExternalEvent: false };
  }
  if (channel === 'schedule' || channel === 'cron') {
    return { inputSource: 'schedule', route: 'unattended', interactive: false, isExternalEvent: false };
  }
  if (channel === 'heartbeat') {
    return { inputSource: 'heartbeat', route: 'unattended', interactive: false, isExternalEvent: false };
  }
  if (channel.startsWith('proactive')) {
    return { inputSource: 'proactive', route: 'unattended', interactive: false, isExternalEvent: false };
  }
  if (channel === 'worker' || source?.background_returns) {
    return { inputSource: 'worker_callback', route: 'unattended', interactive: false, isExternalEvent: false };
  }
  if (kind === 'human') {
    if (isPersonal && source?.pa_agent_id) {
      return { inputSource: 'schedule', route: 'unattended', interactive: false, isExternalEvent: false };
    }
    return {
      inputSource: 'user',
      route: 'interactive',
      interactive: true,
      isExternalEvent: false,
      ownerRequestId: source?.pa_agent_id ? undefined : messageId,
    };
  }
  if (kind === 'represented' && !isPersonal && !source?.pa_agent_id) {
    return {
      inputSource: 'user',
      route: 'return_to_agent',
      interactive: false,
      isExternalEvent: false,
      ownerRequestId: messageId,
    };
  }
  return { inputSource: 'schedule', route: 'unattended', interactive: false, isExternalEvent: false };
}

/**
 * In-process zero-DSH main runtime partition (`PartitionRuntime`) that orchestrates user-installed
 * external CLIs (`codex`, `claude`, `antigravity`) as independent OS subprocesses per Agent session.
 *
 * Implements the complete `RuntimePort` and host-control RPC contract without importing any
 * `@deepseek-ai/*` package or reimplementing an Agent Loop.
 */
export class CliMainRuntime {
  private readonly agents = new Map<string, AgentConfiguration>();
  private readonly ledgers = new Map<string, HostEventLedger>();
  private readonly sessions = new Map<string, LiveSessionSlot>();
  private readonly trackedSessionPids = new Map<string, Map<number, CliProcess | undefined>>();
  private readonly memoryDocs = new Map<string, Promise<MemoryDocuments>>();
  private readonly pendingApprovals = new Map<string, PendingApprovalEntry>();
  private readonly preparedConfigs = new Map<string, { operationId: string; fingerprint: string; config: AgentConfiguration }>();
  private readonly recovering = new Map<string, boolean>();
  private readonly disabledAgents = new Set<string>();
  private readonly knowledgeFactsQueue: Array<Record<string, unknown>> = [];
  private readonly knowledgeReviewsQueue: Array<Record<string, unknown>> = [];
  private readonly listeners = new Set<NotificationListener>();
  private readonly reverseHandlers = new Map<string, (params: unknown) => unknown | Promise<unknown>>();
  private readonly inspector = new CliCatalogInspector();
  private readonly docFs = createNodeDocumentFileSystem();
  private readonly redaction: SecretRedactionCore;
  private readonly idleTimeoutMs: number;
  private readonly workerWarmPool: WorkerWarmPool;
  private workerCatalog?: WorkerRuntimeCatalogItem[];
  private readonly acpWorkers = new Map<string, ResolvedAcpWorkerLaunchConfig>();
  private ownerTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  private logicalNowOffsetMs = 0;
  private started = false;
  private updateHolding = false;

  constructor(private readonly options: CliMainRuntimeOptions = {}) {
    this.redaction = options.redaction ?? options.credentials?.redaction ?? new SecretRedactionCore();
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_CLI_IDLE_TIMEOUT_MS;
    this.workerWarmPool = new WorkerWarmPool({
      policy: options.workerWarmPoolPolicy,
      nowMs: () => this.nowMs(),
    });
    for (const cfg of options.agents ?? []) {
      this.agents.set(cfg.agentId, cfg);
    }
    if (options.acpWorkers) {
      this.setAcpWorkers(options.acpWorkers);
    }
  }

  /** Replace the node's resolved custom ACP v1 launch map, register secret env values, and gently invalidate stale custom ACP runtimes. */
  setAcpWorkers(workers: readonly ResolvedAcpWorkerLaunchConfig[]): void {
    this.acpWorkers.clear();
    const secretValues: string[] = [];
    for (const launch of workers) {
      this.acpWorkers.set(launch.id, launch);
      for (const value of Object.values(launch.env)) {
        if (value) secretValues.push(value);
      }
    }
    if (secretValues.length > 0) {
      this.redaction.registerValues(secretValues);
    }
    for (const slot of this.sessions.values()) {
      const cfg = this.agents.get(slot.agentId);
      const mainRt = cfg?.mainRuntime;
      if (mainRt && isCustomAcpWorkerRuntime(mainRt)) {
        const nextLaunch = this.acpWorkers.get(mainRt);
        // Only invalidate when the engine still exists with a changed launch signature; never interrupt deleted engines.
        if (nextLaunch && slot.acpLaunchSignature !== undefined) {
          const nextSig = acpLaunchSignature(nextLaunch);
          if (slot.acpLaunchSignature !== nextSig) {
            if (slot.state === 'running' || slot.activeTurn || (slot.controller && !slot.driver)) {
              this.ledgerFor(slot.agentId).setConfigDirty(slot.sessionId, true);
            } else if (slot.driver || slot.process || slot.retiring || slot.state === 'idle_warm') {
              this.clearIdleTimer(slot);
              void this.detachDriver(slot).then(
                () => {
                  this.markHibernatedIfDetached(slot);
                },
                error => {
                  console.warn(`[CliMainRuntime] Failed to detach stale ACP runtime for session ${slot.sessionId}:`, error);
                },
              );
            }
          }
        }
      }
      slot.workers?.syncAcpLaunches();
    }
  }

  /** Look up the resolved custom ACP launch config for `runtime`, if configured. */
  resolveAcpLaunch(runtime: ExternalCliMainRuntime): ResolvedAcpWorkerLaunchConfig | undefined {
    return isCustomAcpWorkerRuntime(runtime) ? this.acpWorkers.get(runtime) : undefined;
  }

  private displayNameForRuntime(runtime: ExternalCliMainRuntime): string | undefined {
    if (isCustomAcpWorkerRuntime(runtime)) {
      return this.acpWorkers.get(runtime)?.display_name
        ?? this.workerCatalog?.find(item => item.runtime === runtime)?.display_name
        ?? runtime.slice(4);
    }
    return undefined;
  }

  get available(): boolean {
    return this.started;
  }

  private nowMs(): number {
    return (this.options.now?.() ?? Date.now()) + this.logicalNowOffsetMs;
  }

  /** Register a reverse RPC handler (`product.call`, `knowledge.role.workspace`, etc.) from `apps/node`. */
  handle(method: string, handler: (params: unknown) => unknown | Promise<unknown>): void {
    this.reverseHandlers.set(method, handler);
  }

  /** Subscribe to runtime notifications (`session.work.changed`, `approval.request`, `session.stream.delta`, etc.). */
  onNotification(listener: NotificationListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(method: string, params: Record<string, unknown>): void {
    for (const listener of this.listeners) {
      try {
        (listener as (method: string, params: Record<string, unknown>) => void)(method, params);
      } catch {
        // Isolate notification listeners.
      }
    }
  }

  async start(): Promise<void> {
    // RuntimePartitions creates this adapter before assigning restored agents to the partition.
    for (const config of this.options.agents ?? []) {
      if (!this.agents.has(config.agentId)) this.registerAgent(config);
    }
    this.started = true;
  }

  async resumeAfterDependency(_needed: () => boolean): Promise<void> {
    this.started = true;
  }

  /** Add or update a managed agent configuration inside this partition. */
  registerAgent(config: AgentConfiguration): void {
    const prev = this.agents.get(config.agentId);
    this.agents.set(config.agentId, config);
    if (prev) {
      const modelChanged = prev.model !== config.model || prev.reasoningEffort !== config.reasoningEffort || prev.revision !== config.revision;
      if (modelChanged) {
        for (const slot of this.sessions.values()) {
          if (slot.agentId !== config.agentId) continue;
          if (slot.activeTurn) slot.activeTurn.handoffRevision = (slot.activeTurn.handoffRevision ?? 0) + 1;
          const ledger = this.ledgerFor(config.agentId);
          // A resumed native session can retain its explicit model or effort. Clearing either
          // requires a fresh session to use the same defaults as the verified candidate.
          if (prev.mainRuntime === config.mainRuntime && ((prev.model && !config.model)
            || (prev.reasoningEffort && !config.reasoningEffort)) && ledger.getSession(slot.sessionId)?.cliSessionId) {
            ledger.updateCliSessionId(slot.sessionId, null);
            slot.rehydrated = 'reset';
          }
          ledger.updateModelAndEffort(slot.sessionId, config.model || null, config.reasoningEffort ?? null);
          ledger.setConfigDirty(slot.sessionId, !!slot.controller);
          if (slot.state === 'idle_warm') {
            void this.hibernateSession(slot).catch(error => {
              console.warn(`[CliMainRuntime] Failed to hibernate session ${slot.sessionId} after config update:`, error);
            });
          }
        }
      }
    }
  }

  /** Remove an agent from this partition (closing active CLI processes & ledgers). */
  async unregisterAgent(agentId: string): Promise<void> {
    for (const [sid, slot] of [...this.sessions.entries()]) {
      if (slot.agentId === agentId) {
        await this.closeSessionSlot(slot);
        this.sessions.delete(sid);
      }
    }
    const ledger = this.ledgers.get(agentId);
    if (ledger) {
      ledger.close();
      this.ledgers.delete(agentId);
    }
    const docs = this.memoryDocs.get(agentId);
    if (docs) {
      await docs.then(owner => owner.close()).catch(() => {});
      this.memoryDocs.delete(agentId);
    }
    this.agents.delete(agentId);
    for (let i = this.knowledgeFactsQueue.length - 1; i >= 0; i--) {
      if (this.knowledgeFactsQueue[i]?.agentId === agentId) this.knowledgeFactsQueue.splice(i, 1);
    }
    for (let i = this.knowledgeReviewsQueue.length - 1; i >= 0; i--) {
      if (this.knowledgeReviewsQueue[i]?.agentId === agentId) this.knowledgeReviewsQueue.splice(i, 1);
    }
  }

  /** Publish an in-progress Dreaming review update so Work UI observes running maintenance. */
  notifyDreamingProgress(agentId: string, review: Record<string, unknown>): void {
    this.upsertReview(agentId, review);
    this.emit('knowledge.changed', {});
  }

  /** Queue a memory update notice and Dreaming review for an agent's active sessions (called by CliDreamingRunner). */
  notifyMemoryUpdated(agentId: string, facts: Record<string, unknown>[], review?: Record<string, unknown>): void {
    const ledger = this.agents.has(agentId) ? this.ledgerFor(agentId) : undefined;
    for (const f of facts) {
      if (ledger) ledger.putKnowledgeFact(f, this.nowMs());
      else this.knowledgeFactsQueue.push(f);
    }
    if (review) {
      this.upsertReview(agentId, review);
    }
    if (facts.length > 0) {
      for (const slot of this.sessions.values()) {
        if (slot.agentId === agentId) {
          slot.memoryNotice = 'MEMORY.md was updated by background Dreaming; re-read before relying on stale facts.';
        }
      }
    }
    this.emit('knowledge.changed', {});
  }

  /** Build deduplicated `<updated-formal-memory>` / `<proactive-policy>` wake tags (never proactivity-signals.md). */
  private buildProactiveWakeMemoryTags(
    slot: LiveSessionSlot,
    ledger: HostEventLedger,
  ): { tags: string[]; includesMemory: boolean; commit?: () => void } {
    const cfg = this.agents.get(slot.agentId);
    if (!cfg || cfg.knowledge?.enabled === false || cfg.knowledge?.memoryMode === 'legacy') {
      return { tags: [], includesMemory: false };
    }
    const agentHome = this.agentHomeFor(slot.agentId);
    const sessionHeader = ledger.getSession(slot.sessionId);
    const currentCliSessionId = sessionHeader?.cliSessionId ?? null;
    const prev = ledger.getWakeMemoryState(slot.sessionId);
    const providerChanged = prev.cliSessionId !== currentCliSessionId;
    const tags: string[] = [];

    const memoryPath = join(agentHome, 'memory', 'MEMORY.md');
    let nextMemoryHash = prev.memoryHash;
    let clearMemoryNotice = false;
    if (existsSync(memoryPath)) {
      try {
        const raw = readFileSync(memoryPath, 'utf8').trim();
        if (raw) {
          const complete = raw.length <= memoryEntryLimit;
          const body = complete ? raw : raw.slice(0, memoryEntryLimit);
          const hash = createHash('sha256').update(body).digest('hex');
          nextMemoryHash = hash;
          if (providerChanged || prev.memoryHash !== hash) {
            tags.push(`<updated-formal-memory complete="${complete ? 'true' : 'preview'}">\n${body}\n</updated-formal-memory>`);
            clearMemoryNotice = true;
          }
        }
      } catch {
        // Ignore transient read errors.
      }
    }

    const policyPath = join(agentHome, 'memory', 'knowledge', 'proactivity-policy.md');
    let nextPolicyHash = prev.policyHash;
    if ((cfg.personal || cfg.mode === 'global') && existsSync(policyPath)) {
      try {
        const raw = readFileSync(policyPath, 'utf8').trim();
        if (raw && raw.length <= proactivityPolicyLimit) {
          const hash = createHash('sha256').update(raw).digest('hex');
          nextPolicyHash = hash;
          if (providerChanged || prev.policyHash !== hash) {
            tags.push(`<proactive-policy>\n${raw}\n</proactive-policy>`);
          }
        }
      } catch {
        // Ignore transient read errors.
      }
    }

    const changed =
      nextMemoryHash !== prev.memoryHash
      || nextPolicyHash !== prev.policyHash
      || currentCliSessionId !== prev.cliSessionId;
    return {
      tags,
      includesMemory: clearMemoryNotice,
      ...(changed || clearMemoryNotice
        ? {
            commit: () => {
              if (clearMemoryNotice) slot.memoryNotice = undefined;
              if (changed) {
                ledger.setWakeMemoryState(slot.sessionId, {
                  memoryHash: nextMemoryHash,
                  policyHash: nextPolicyHash,
                  cliSessionId: currentCliSessionId,
                });
              }
            },
          }
        : {}),
    };
  }

  private upsertReview(agentId: string, review: Record<string, unknown>): void {
    const reviewId = typeof review.id === 'string' ? review.id : undefined;
    const ledger = this.agents.has(agentId) ? this.ledgerFor(agentId) : undefined;
    if (
      ledger
      && reviewId
      && typeof review.rootSessionId === 'string'
      && typeof review.childSessionId === 'string'
    ) {
      ledger.upsertDreamingRun({
        runId: reviewId,
        agentId,
        rootSessionId: review.rootSessionId,
        childSessionId: review.childSessionId,
        status: String(review.status ?? 'completed'),
        review,
        updatedAt: this.nowMs(),
      });
      return;
    }
    const existingIdx = reviewId ? this.knowledgeReviewsQueue.findIndex(item => item.id === reviewId) : -1;
    if (existingIdx >= 0) this.knowledgeReviewsQueue[existingIdx] = review;
    else this.knowledgeReviewsQueue.push(review);
  }

  private resolveLedgerForRootSession(rootSessionId: string): { agentId: string; ledger: HostEventLedger } | undefined {
    const slot = this.sessions.get(rootSessionId);
    if (slot) return { agentId: slot.agentId, ledger: this.ledgerFor(slot.agentId) };
    for (const agentId of this.agents.keys()) {
      const ledger = this.ledgerFor(agentId);
      if (
        ledger.getSession(rootSessionId)
        || ledger.listDreamingRuns(agentId, rootSessionId).length > 0
        || ledger.cliWorkers.hasWorkersForRoot(rootSessionId)
      ) {
        return { agentId, ledger };
      }
    }
    return undefined;
  }

  /** Inspect current lifecycle state of one session (useful for hibernation/health tests). */
  getSessionState(sessionId: string): CliSessionLifecycleState | undefined {
    return this.sessions.get(sessionId)?.state;
  }

  /** Export a bounded <= 8 KiB handoff summary for one session during hot runtime switching. */
  exportHandoffSummary(agentId: string, sessionId: string): string {
    const ledger = this.ledgerFor(agentId);
    return ledger.recentConversationSummary(sessionId, 7_500);
  }

  /** Share the live eligibility snapshot and durable ledger with the agent's Dreaming runner. */
  async dreamingContext(agentId: string) {
    if (!this.agents.has(agentId)) return undefined;
    return { ledger: this.ledgerFor(agentId), documents: await this.memoryDocsFor(agentId) };
  }

  /** Return all persisted ledger session headers belonging to `agentId`. */
  listAgentSessions(agentId: string): Array<{ sessionId: string; conversationId: string; mainRuntime: string }> {
    if (!this.agents.has(agentId)) return [];
    return this.ledgerFor(agentId)
      .listSessionsForAgent(agentId)
      .map(s => ({ sessionId: s.sessionId, conversationId: s.conversationId, mainRuntime: s.mainRuntime }));
  }

  /** Read the last protocol or host activity time in milliseconds, without capturing payloads. */
  getLastActivityAt(sessionId: string): number | undefined {
    return this.sessions.get(sessionId)?.lastActivityAt;
  }

  /** True if any session of `agentId` has an active turn, queued input, or active worker. */
  isAgentForegroundBusy(agentId: string): boolean {
    for (const slot of this.sessions.values()) {
      if (slot.agentId !== agentId) continue;
      if (
        slot.state === 'running'
        || Boolean(slot.activeTurn)
        || slot.queuedInputs.length > 0
        || Boolean(slot.workers?.hasActiveWorkers())
      ) {
        return true;
      }
    }
    return false;
  }

  /** Read the latest in-memory activity timestamp across live session slots without querying SQLite. */
  getLiveLastActivityAtForAgent(agentId: string): number | undefined {
    let latest = 0;
    for (const slot of this.sessions.values()) {
      if (slot.agentId !== agentId) continue;
      if (slot.lastActivityAt && slot.lastActivityAt > latest) latest = slot.lastActivityAt;
    }
    return latest > 0 ? latest : undefined;
  }

  /** Recover the latest substantive activity time for `agentId` across live slots and durable SQLite events. */
  getLastActivityAtForAgent(agentId: string): number | undefined {
    let latest = this.getLiveLastActivityAtForAgent(agentId) ?? 0;
    if (this.agents.has(agentId)) {
      const persisted = this.ledgerFor(agentId).latestBusinessEventTime(agentId);
      if (persisted && persisted > latest) latest = persisted;
    }
    return latest > 0 ? latest : undefined;
  }

  /** Export Dreaming cycle, task-dedup, and private proactivity signals before leaving external CLI runtime. */
  exportDreamingHandoff(agentId: string): DreamingHandoffSnapshot | null {
    if (!this.agents.has(agentId)) return null;
    const saved = this.ledgerFor(agentId).getDreamingState(agentId);
    if (!saved) return null;
    return {
      ...(saved.lastSuccessAutomatic !== undefined ? { lastSuccessAutomatic: saved.lastSuccessAutomatic } : {}),
      ...(saved.lastCompletedCycle !== undefined ? { lastCompletedCycle: saved.lastCompletedCycle } : {}),
      ...(saved.lastConsolidatedCycle !== undefined ? { lastConsolidatedCycle: saved.lastConsolidatedCycle } : {}),
      ...(saved.integratedTaskContextIds.length ? { integratedTaskContextIds: [...saved.integratedTaskContextIds] } : {}),
      proactivitySignalsMd: saved.proactivitySignalsMd,
    };
  }

  /** Merge incoming DSH Dreaming handoff metadata and isolate any disk `proactivity-signals.md` into SQLite. */
  async importDreamingHandoff(agentId: string, snapshot: DreamingHandoffSnapshot): Promise<{ merged: boolean }> {
    const cfg = this.agents.get(agentId);
    if (!cfg) return { merged: false };
    const ledger = this.ledgerFor(agentId);
    const nowMs = this.nowMs();
    const tz = canonicalDreamingTimeZone(this.ownerTimezone);
    const anchorHour = cfg.knowledge?.dreaming?.nightlyHour ?? DEFAULT_DREAMING_SCHEDULE.nightlyHour;
    const saved = ledger.getDreamingState(agentId);
    const merged = saved
      ? mergeDreamingScheduleHandoff(saved, snapshot)
      : (() => {
          const { lastCompletedCycle, lastConsolidatedCycle } = resolveInitialDreamingCycles({
            nowMs,
            timeZone: tz,
            anchorHour,
            handoff: snapshot,
          });
          return {
            agentId,
            activationAt: nowMs,
            ...(snapshot.lastSuccessAutomatic !== undefined ? { lastSuccessAutomatic: snapshot.lastSuccessAutomatic } : {}),
            lastCompletedCycle,
            lastConsolidatedCycle,
            failures: 0,
            integratedTaskContextIds: [...new Set(snapshot.integratedTaskContextIds ?? [])].slice(
              -DREAMING_MAX_INTEGRATED_TASK_IDS,
            ),
            proactivitySignalsMd: null,
            lastError: null,
            updatedAt: nowMs,
          };
        })();
    const nextSignals =
      snapshot.proactivitySignalsMd !== undefined
        ? (snapshot.proactivitySignalsMd && snapshot.proactivitySignalsMd.trim()
            ? snapshot.proactivitySignalsMd
            : (saved?.proactivitySignalsMd ?? null))
        : (saved?.proactivitySignalsMd ?? null);
    ledger.saveDreamingState({
      ...merged,
      proactivitySignalsMd: nextSignals,
      lastError: saved?.lastError ?? null,
      updatedAt: nowMs,
    });
    const docs = await this.memoryDocsFor(agentId);
    const role = cfg.personal ? 'personal' : cfg.mode === 'global' ? 'global_expert' : 'single_thread_expert';
    await isolateDiskProactivitySignalsToLedger(docs, ledger, agentId, role, nowMs);
    return { merged: true };
  }

  /**
   * Freeze admissions and retire only this Agent's main CLI before the host settles Work.
   *
   * Args:
   *   agentId: Global or personal Agent already held by the Inbox coordinator.
   *   idleOnly: Refuse an architecture change before interrupting any active turn.
   *   switching: True when leaving this engine and its worker/session bindings.
   *   restartRoot: Restrict a manual restart to this foreground session.
   * Returns:
   *   The turn interrupted by this restart, if any.
   * Raises:
   *   Error: Background work cannot migrate, or teardown was not confirmed.
   */
  async recoverAgent(agentId: string, switching: boolean, idleOnly = false, restartRoot?: string): Promise<{turn:number;channel:string} | undefined> {
    const slots = [...this.sessions.values()].filter(slot => slot.agentId === agentId && (!restartRoot || slot.sessionId === restartRoot));
    const restartChannel = restartRoot && slots[0]?.activeTurn
      ? this.ledgerFor(agentId).restartChannel(restartRoot, slots[0].activeTurnNumber) : undefined;
    let interruptedTurn: {turn:number;channel:string} | undefined;
    if (slots.some(slot => (slot.activeTurn?.hasBackgroundInput &&
        !restartChannel) ||
        (idleOnly && (slot.activeTurn || slot.state === 'running' || slot.queuedInputs.length || slot.workers?.hasActiveWorkers())) ||
        (switching && (slot.workers?.hasActiveWorkers() ||
          slot.queuedInputs.some(item => item.source.channel !== 'inbox'))))) {
      throw Object.assign(new Error('Agent has active workers or queued background inputs'), { code: 'agent_busy' });
    }
    this.recovering.set(agentId, switching);
    await Promise.all(slots.map(async slot => {
      if (slot.activeTurnPromise) {
        await acknowledged(slot.activeTurnPromise, 'current turn to finish', 150).catch(() => {});
      }
      const turn = restartRoot && slot.activeTurn && !slot.interrupting ? slot.activeTurnNumber : undefined;
      await this.interruptMain(slot);
      if (slot.state === 'degraded_paused') {
        await this.detachDriver(slot);
        if (!this.hasOwnedRuntime(slot)) {
          slot.state = 'hibernated';
        }
      }
      if (switching) {
        await slot.workers?.closeIdle().catch(() => {});
      }
      if (turn !== undefined && this.ledgerFor(agentId).turnCancelled(slot.sessionId, turn)) {
        interruptedTurn = {turn, channel:restartChannel ?? 'user'};
      }
      // Only the host knows which of the queued notifications have since been consumed.
      this.ledgerFor(agentId).withdrawQueuedInbox(slot.sessionId);
      slot.queuedInputs = slot.queuedInputs.filter(item => item.source.channel !== 'inbox');
    }));
    return interruptedTurn;
  }

  /** Resume this Agent's local queue after the host has settled the old attempt and applied or rejected the change. */
  releaseRecovery(agentId: string): void {
    if (!this.recovering.delete(agentId)) return;
    for (const slot of this.sessions.values()) {
      if (slot.agentId === agentId && slot.state !== 'running' && !this.disabledAgents.has(agentId)) {
        this.startQueuedTurn(slot);
      }
    }
  }

  /** Wait for all active turns of `agentId` to drain before hot switching or shutdown. */
  async drainAgent(agentId: string): Promise<void> {
    for (;;) {
      const waiters: Promise<unknown>[] = [];
      for (const slot of this.sessions.values()) {
        if (slot.agentId !== agentId) continue;
        if (slot.activeTurnPromise) waiters.push(slot.activeTurnPromise.catch(() => {}));
      }
      if (waiters.length === 0) break;
      await Promise.all(waiters);
    }
  }

  async shutdown(): Promise<void> {
    this.started = false;
    for (const [requestId, pending] of [...this.pendingApprovals.entries()]) {
      this.pendingApprovals.delete(requestId);
      if (pending.timer) clearTimeout(pending.timer);
      pending.resolve({ outcome: 'rejected' });
    }
    let firstError: unknown;
    for (const [sid, slot] of [...this.sessions.entries()]) {
      try {
        await this.closeSessionSlot(slot);
        this.sessions.delete(sid);
      } catch (error) {
        firstError ??= error;
      }
    }
    this.workerWarmPool.dispose();
    if (firstError !== undefined) {
      throw firstError;
    }
    this.sessions.clear();
    for (const ledger of this.ledgers.values()) ledger.close();
    this.ledgers.clear();
    for (const docs of this.memoryDocs.values()) await docs.then(owner => owner.close()).catch(() => {});
    this.memoryDocs.clear();
  }

  private agentHomeFor(agentId: string): string {
    const cfg = this.agents.get(agentId);
    if (cfg?.agentHome) return cfg.agentHome;
    if (cfg?.workspace) return join(cfg.workspace, '.nanoassistant');
    throw new Error(`Cannot resolve agentHome for unknown agent ${agentId}`);
  }

  private ledgerFor(agentId: string): HostEventLedger {
    let ledger = this.ledgers.get(agentId);
    if (!ledger) {
      ledger = new HostEventLedger(this.agentHomeFor(agentId));
      this.ledgers.set(agentId, ledger);
    }
    return ledger;
  }

  private async memoryDocsFor(agentId: string): Promise<MemoryDocuments> {
    let docs = this.memoryDocs.get(agentId);
    if (!docs) {
      const cfg = this.agents.get(agentId);
      const role = cfg?.personal
        ? 'personal'
        : cfg?.mode === 'global'
          ? 'global_expert'
          : 'single_thread_expert';
      // Cache the opening promise so concurrent policy sync and Dreaming cannot create separate owners.
      docs = MemoryDocuments.open(this.agentHomeFor(agentId), role, this.docFs).then(async owner => {
        if (cfg?.personal) owner.markSourcesPending();
        if (this.agents.has(agentId)) {
          await isolateDiskProactivitySignalsToLedger(owner, this.ledgerFor(agentId), agentId, role, this.nowMs()).catch(() => {});
        }
        return owner;
      }).catch(error => {
        this.memoryDocs.delete(agentId);
        throw error;
      });
      this.memoryDocs.set(agentId, docs);
    }
    return docs;
  }

  private sessionSlotFor(sessionId: string): LiveSessionSlot {
    const slot = this.sessions.get(sessionId);
    if (!slot) throw new Error(`Unknown CLI session: ${sessionId}`);
    return slot;
  }

  private runtimeOf(agentId: string): ExternalCliMainRuntime {
    const rt = this.agents.get(agentId)?.mainRuntime;
    if (rt && rt !== 'dsh') return rt;
    return 'codex';
  }

  /** Complete `PartitionRuntime.request(method, params)` dispatcher covering the full RPC matrix. */
  async request(method: string, rawParams: unknown): Promise<unknown> {
    const params = (rawParams && typeof rawParams === 'object' ? rawParams : {}) as Record<string, unknown>;

    switch (method) {
      case 'runtime.health':
        return { healthy: true, modules: 1 };

      case 'runtime.timezone':
        if (typeof params.timezone === 'string') this.ownerTimezone = params.timezone;
        return { ok: true };

      case 'runtime.clock.advance': {
        const target = Number(params.nowMs);
        if (Number.isFinite(target)) {
          const base = this.options.now?.() ?? Date.now();
          this.logicalNowOffsetMs = target - base;
          const activeAgentIds = [...this.agents.keys()].filter(id => !this.disabledAgents.has(id));
          if (this.options.hostScheduler) {
            await this.options.hostScheduler.advanceTo(target, activeAgentIds);
          }
          if (params.settle) {
            for (const id of activeAgentIds) await this.drainAgent(id);
          }
          if (this.options.dreamingRunner) {
            for (const id of activeAgentIds) {
              await this.options.dreamingRunner.tick(id, target).catch(() => {});
              await this.options.dreamingRunner.whenSettled(id);
            }
          }
          if (params.settle) {
            for (const id of activeAgentIds) await this.drainAgent(id);
          }
        }
        return { nowMs: Math.max(0, Math.trunc(this.nowMs())) };
      }

      case 'runtime.workers.catalog.updated':
        if (Array.isArray(params.workerCatalog)) {
          this.workerCatalog = params.workerCatalog as WorkerRuntimeCatalogItem[];
        }
        if (Array.isArray(params.acpWorkers)) {
          this.setAcpWorkers(params.acpWorkers as ResolvedAcpWorkerLaunchConfig[]);
        }
        return { ok: true };

      case 'runtime.approval.reviewer.updated':
        return { ok: true };

      case 'runtime.guardrail.updated': {
        const enabled = params.enabled === true;
        const flippedAgents = new Set<string>();
        for (const [id, agent] of this.agents) {
          const prev = agent.guardrailEnabled === true;
          if (prev !== enabled) flippedAgents.add(id);
          this.agents.set(id, { ...agent, guardrailEnabled: enabled });
        }
        if (flippedAgents.size > 0) {
          const notice = enabled
            ? 'Platform safety review status changed: Independent AI safety review is now ENABLED on this computer. Inbound anti-injection, outbound disclosure (including images), and computer-use write actions are now reviewed by the node safety review model.'
            : 'Platform safety review status changed: Independent AI safety review is now OFF (no LLM API configured on this computer). Deterministic host boundaries remain enforced, and you are now the sole semantic check before external delivery—verify owner authorization and avoid leaking private information.';
          for (const slot of this.sessions.values()) {
            if (flippedAgents.has(slot.agentId) && slot.driver && !slot.driver.ended) {
              slot.guardrailNotice = notice;
            }
          }
        }
        return { ok: true };
      }

      case 'update.prepare': {
        const busy = [...this.sessions.values()].some(s => s.state === 'running' || s.workers?.hasActiveWorkers());
        if (busy) return { ready: false };
        await Promise.allSettled([...this.sessions.values()].map(s => s.workers?.closeIdle()));
        this.updateHolding = true;
        return { ready: true };
      }

      case 'update.release':
        this.updateHolding = false;
        return { released: true };

      case 'session.ensure':
        return this.handleSessionEnsure(params);

      case 'session.lookup': {
        const slot = this.sessions.get(String(params.sessionId));
        if (!slot) return { accepted: false, pending: false };
        return this.ledgerFor(slot.agentId).lookupInput(slot.sessionId, String(params.inputId));
      }

      case 'session.submit':
        return this.handleSessionSubmit(params);

      case 'session.interruptTurn':
        return this.interruptTurn(params);

      case 'session.cancel':
        return this.handleSessionCancel(params);

      case 'session.command':
        return this.handleSessionCommand(params);

      case 'session.observe':
        return this.handleSessionObserve(params);

      case 'session.recovery.probe': {
        const sid = String(params.sessionId);
        const afterSeq = typeof params.afterSeq === 'number' ? params.afterSeq : -1;
        const slot = this.sessions.get(sid);
        if (!slot) return { live: false, unseen: false };
        const head = this.ledgerFor(slot.agentId).headSeq(sid);
        return { live: slot.state === 'running', unseen: head > afterSeq };
      }

      case 'session.status': {
        const slot = this.sessions.get(String(params.sessionId));
        return { status: slot?.state === 'running' ? 'running' : 'idle' };
      }

      case 'session.capabilities': {
        const slot = this.sessionSlotFor(String(params.sessionId));
        const cfg = this.agents.get(slot.agentId)!;
        const sel = await this.inspector.selection(cfg);
        return { tools: sel.tools, skills: sel.skills, prompt: {} };
      }

      case 'session.export': {
        const slot = this.sessionSlotFor(String(params.sessionId));
        return { path: this.ledgerFor(slot.agentId).exportTranscript(slot.sessionId) };
      }

      case 'session.fork': {
        const slot = this.sessions.get(String(params.sessionId));
        throw unsupportedForCliError('session.fork', slot ? this.runtimeOf(slot.agentId) : 'cli');
      }

      case 'session.work.check': {
        const sid = String(params.sessionId);
        const slot = this.sessions.get(sid);
        const afterSeq = Number(params.afterSeq ?? -1);
        if (!slot) return { rootSettled: true };
        const ledger = this.ledgerFor(slot.agentId);
        const head = ledger.headSeq(sid);
        return { rootSettled: slot.state !== 'running' && head <= afterSeq && !ledger.hasPendingInboxDelivered(sid) };
      }

      case 'session.work.root': {
        const slot = this.sessionSlotFor(String(params.sessionId));
        const afterSeq = typeof params.afterSeq === 'number' ? params.afterSeq : -1;
        const stoppedRevision = typeof params.stoppedRevision === 'number' ? params.stoppedRevision : undefined;
        return this.ledgerFor(slot.agentId).workRootPage(slot.sessionId, afterSeq, stoppedRevision);
      }

      case 'session.work.children': {
        const rootSessionId = String(params.sessionId);
        const afterId = typeof params.afterId === 'string' && params.afterId ? params.afterId : undefined;
        const slot = this.sessions.get(rootSessionId);
        if (slot?.workers) {
          return slot.workers.listWorkChildren(afterId);
        }
        const resolved = this.resolveLedgerForRootSession(rootSessionId);
        if (resolved) {
          return projectPersistedWorkChildren(resolved.ledger.cliWorkers, rootSessionId, afterId);
        }
        return { children: [] };
      }

      case 'session.work.targets': {
        const rootSessionId = String(params.sessionId);
        const childId = typeof params.childId === 'string' ? params.childId : undefined;
        const slot = this.sessions.get(rootSessionId);
        const resolved = this.resolveLedgerForRootSession(rootSessionId);
        if (childId) {
          const persistedWorker = resolved?.ledger.cliWorkers.getWorker(childId);
          if (persistedWorker && persistedWorker.rootSessionId === rootSessionId) {
            return { children: [projectPersistedWorkChild(persistedWorker)] };
          }
          const workerMatch = slot?.workers?.listWorkChildren().children.filter(child => child.id === childId) ?? [];
          if (workerMatch.length > 0) return { children: workerMatch };
          const run = resolved?.ledger.getDreamingRunByChild(childId);
          if (resolved && run && run.rootSessionId === rootSessionId) {
            return {
              children: [{
                kind: 'child',
                id: run.childSessionId,
                parentId: run.rootSessionId,
                label: typeof run.review.title === 'string' ? run.review.title : 'Dreaming · 整合长期记忆',
                mode: 'one-shot',
                depth: 1,
                activity: run.status === 'running' ? 'running' : 'inactive',
                throughSeq: resolved.ledger.headSeq(run.childSessionId),
                modelVersion: resolved.ledger.modelVersion(run.childSessionId),
              }],
            };
          }
          return { children: [] };
        }
        if (slot?.workers) return slot.workers.listWorkChildren();
        if (resolved) return projectPersistedWorkChildren(resolved.ledger.cliWorkers, rootSessionId);
        return { children: [] };
      }

      case 'session.work.child': {
        const rootSessionId = String(params.sessionId);
        const childId = String(params.childId);
        const afterSeq = typeof params.afterSeq === 'number' ? params.afterSeq : -1;
        const resolved = this.resolveLedgerForRootSession(rootSessionId);
        if (resolved) {
          const dreamingRun = resolved.ledger.getDreamingRunByChild(childId);
          if (dreamingRun && dreamingRun.rootSessionId === rootSessionId) {
            return resolved.ledger.workChildPage(childId, afterSeq);
          }
        }
        const slot = this.sessions.get(rootSessionId);
        if (slot?.workers) {
          return slot.workers.workChildPage(childId, afterSeq);
        }
        if (resolved) {
          return projectPersistedWorkChildPage(resolved.ledger.cliWorkers, rootSessionId, childId, afterSeq);
        }
        throw new Error(`Unknown CLI session: ${rootSessionId}`);
      }

      case 'session.work.workers.confirm': {
        const slot = this.sessions.get(String(params.sessionId));
        if (slot && Array.isArray(params.changes)) {
          this.ledgerFor(slot.agentId).confirmWorkerChanges(
            slot.sessionId,
            params.changes as Array<{ workerId: string; id: string }>,
          );
        }
        return {};
      }

      case 'session.inbox-delivered.confirm': {
        const slot = this.sessions.get(String(params.sessionId));
        if (slot && Array.isArray(params.inputIds)) {
          this.ledgerFor(slot.agentId).confirmInboxDelivered(slot.sessionId, params.inputIds as string[]);
        }
        return {};
      }

      case 'session.publication': {
        const slot = this.sessionSlotFor(String(params.sessionId));
        return this.ledgerFor(slot.agentId).publicationEvidence(
          slot.sessionId,
          typeof params.afterSeq === 'number' ? params.afterSeq : -1,
          typeof params.callId === 'string' ? params.callId : undefined,
          Array.isArray(params.readIds) ? (params.readIds as string[]) : [],
        );
      }

      case 'task.context.passive': {
        const slot = this.sessionSlotFor(String(params.sessionId));
        const ledger = this.ledgerFor(slot.agentId);
        if (Array.isArray(params.revoked)) {
          ledger.removePendingContext(params.revoked as string[]);
        }
        if (Array.isArray(params.messages)) {
          for (const msg of params.messages as Array<{ inputId: string; conversationId: string; content: unknown }>) {
            ledger.enqueuePendingContext({
              inputId: msg.inputId,
              sessionId: slot.sessionId,
              kind: 'passive_task_context',
              conversationId: msg.conversationId,
              payload: { content: msg.content },
              createdAt: this.nowMs(),
            });
          }
        }
        return { durable: true };
      }

      case 'task.execution.block':
      case 'task.execution.changed':
        return { ok: true };

      case 'task.execution.state':
        return { state: 'idle' };

      case 'worker.thread.deliver': {
        const slot = this.sessions.get(String(params.sessionId));
        if (!slot?.workers || slot.agentId !== params.agentId || this.recovering.get(slot.agentId)) return { delivered: false, state: 'missing' };
        return slot.workers.deliverThread({
          workerId: String(params.workerId),
          threadTarget: String(params.threadTarget),
          messageId: typeof params.messageId === 'string' ? params.messageId : undefined,
          mode: params.mode === 'fallback_notice' ? 'fallback_notice' : 'user_message',
          bindingCreatedAt: params.bindingCreatedAt as number | undefined,
          text: String(params.text ?? ''),
          images: Array.isArray(params.images)
            ? (params.images as Array<{ mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'; data: string; name?: string }>)
            : undefined,
        });
      }

      case 'worker.thread.stop': {
        const slot = this.sessions.get(String(params.sessionId));
        if (!slot?.workers || slot.agentId !== params.agentId) return { stopped: false, state: 'missing' };
        return slot.workers.stopThread(String(params.workerId));
      }

      case 'worker.thread.release': {
        const slot = this.sessions.get(String(params.sessionId));
        if (!slot?.workers || slot.agentId !== params.agentId) return { released: true };
        return slot.workers.releaseThread(String(params.workerId));
      }

      case 'approval.answer': {
        const requestId = String(params.requestId);
        const pending = this.pendingApprovals.get(requestId);
        if (!pending) throw new Error(`Unknown approval request: ${requestId}`);
        this.pendingApprovals.delete(requestId);
        if (pending.timer) clearTimeout(pending.timer);
        const session = this.sessions.get(pending.sessionId);
        if (session) session.lastActivityAt = this.nowMs();
        const decision: HostApprovalOutcome = params.decision === 'allowed-once' ? 'allowed-once' : 'rejected';
        const reason = typeof params.reason === 'string' && params.reason.trim() ? params.reason.trim() : undefined;
        pending.resolve({ outcome: decision, ...(reason ? { reason } : {}) });
        this.emit('approval.resolved', {
          requestId,
          agentId: pending.agentId,
          sessionId: pending.sessionId,
          decision,
          outcome: decision,
          ...(reason ? { reason } : {}),
        });
        return { answered: true };
      }

      case 'pa.review':
        // External CLI PA operates in self-governed mode (deterministic guards stay enforced in PA/IM/Host).
        return {
          decision: 'allow',
          reason: 'external_cli_self_governed',
        };

      case 'pa.evidence': {
        const sid = String(params.sessionId);
        const slot = this.sessions.get(sid);
        return {
          sessionId: sid,
          rootSessionId: sid,
          messages: slot ? this.ledgerFor(slot.agentId).readEvents(sid, 0, 50).events : [],
          system: '',
          contexts: '',
          ancestors: [],
        };
      }

      case 'configuration.catalog': {
        const cfg = (params.config as AgentConfiguration | undefined) ??
          (typeof params.agentId === 'string' ? this.agents.get(params.agentId) : undefined);
        if (!cfg) return { tools: [], skills: [], workflows: [] };
        return this.inspector.catalog(cfg);
      }

      case 'configuration.preview': {
        const cfg = params.config as AgentConfiguration;
        return this.inspector.preview(cfg);
      }

      case 'configuration.selection': {
        const cfg = this.agents.get(String(params.agentId));
        if (!cfg) return { tools: [], skills: [] };
        return this.inspector.selection(cfg);
      }

      case 'configuration.signature': {
        const cfg = this.agents.get(String(params.agentId));
        if (!cfg || cfg.personal || cfg.mode !== 'global' || cfg.revision !== params.revision ||
            this.disabledAgents.has(cfg.agentId) || !isExternalCliMainRuntime(cfg.mainRuntime)) throw new Error('Signature unavailable');
        return cliSignature(cfg.mainRuntime, cfg.model === cfg.mainRuntime ? '' : cfg.model, String(params.system),
          String(params.data), this.resolveAcpLaunch(cfg.mainRuntime), this.options.executableOverrides?.[cfg.mainRuntime]);
      }

      case 'runtime.oneshot_text': {
        const cfg = this.agents.get(String(params.agentId));
        if (!cfg || cfg.revision !== params.revision ||
            this.disabledAgents.has(cfg.agentId) || !isExternalCliMainRuntime(cfg.mainRuntime)) throw new Error('Oneshot text unavailable');
        const rawTimeout = typeof params.timeoutMs === 'number' && Number.isFinite(params.timeoutMs)
          ? Math.min(55_000, Math.max(5_000, Math.trunc(params.timeoutMs)))
          : 45_000;
        return cliOneshotText(cfg.mainRuntime, cfg.model === cfg.mainRuntime ? '' : cfg.model, String(params.system),
          String(params.data), this.resolveAcpLaunch(cfg.mainRuntime), this.options.executableOverrides?.[cfg.mainRuntime], rawTimeout);
      }

      case 'configuration.role': {
        const agentId = String(params.agentId);
        const agentHome = typeof params.agentHome === 'string' && params.agentHome
          ? params.agentHome
          : this.agentHomeFor(agentId);
        mkdirSync(agentHome, { recursive: true });
        const update = params.update as { content: string; version: string | null } | undefined;
        return roleDocument(this.docFs, agentHome, update);
      }

      case 'configuration.usage': {
        const agentId = String(params.agentId);
        const activeSchedules = this.options.hostScheduler
          ? this.options.hostScheduler.jobs(agentId).filter(j => j.status === 'active').length
          : 0;
        return {
          checked_at: new Date(this.nowMs()).toISOString(),
          active_schedules: activeSchedules,
          // A running session is not a feature, tool or skill. Recovery checks the slot directly.
          busy: [],
        };
      }

      case 'configuration.prepare': {
        const operationId = String(params.operationId);
        const fingerprint = String(params.fingerprint);
        const cfg = params.config as AgentConfiguration;
        if (typeof params.initialRole === 'string' && cfg.agentHome) {
          mkdirSync(cfg.agentHome, { recursive: true });
          const res = await initializeRoleDocument(this.docFs, cfg.agentHome, params.initialRole);
          if ('error' in res) {
            return { ready: false, error_code: res.error, message: `Initial ROLE failed: ${res.error}` };
          }
        }
        this.preparedConfigs.set(cfg.agentId, { operationId, fingerprint, config: cfg });
        return { ready: true };
      }

      case 'configuration.release': {
        this.preparedConfigs.delete(String(params.agentId));
        return { released: true };
      }

      case 'configuration.apply': {
        const { operationId: _op, fingerprint: _fp, initialRole: _ir, ...rest } = params;
        const cfg = rest as unknown as AgentConfiguration;
        this.preparedConfigs.delete(cfg.agentId);
        const prev = this.agents.get(cfg.agentId);
        const prevRt = prev?.mainRuntime && prev.mainRuntime !== 'dsh' ? prev.mainRuntime : undefined;
        const nextRt = cfg.mainRuntime && cfg.mainRuntime !== 'dsh' ? cfg.mainRuntime : undefined;
        // Node-managed engine switches use predecessor links. Standalone and
        // architecture-only changes retain their original snapshot path.
        const architectureChanged = (prev?.executionMode ?? 'super') !== (cfg.executionMode ?? 'super');
        if (prevRt && nextRt && (prevRt !== nextRt || architectureChanged)) {
          await this.drainAgent(cfg.agentId);
          const ledger = this.ledgerFor(cfg.agentId);
          const legacy = prevRt === nextRt || !this.reverseHandlers.has('product.handoff.prepare');
          for (const sess of ledger.listSessionsForAgent(cfg.agentId)) {
            const summary = legacy && !this.recovering.has(cfg.agentId) && this.options.handoffs
              ? ledger.recentConversationSummary(sess.sessionId, 7_500) : '';
            if (summary.trim() && this.options.handoffs) {
              this.options.handoffs.save({
                agentId: cfg.agentId,
                conversationId: sess.conversationId,
                fromRuntime: prevRt,
                toRuntime: nextRt,
                content: summary,
              });
            }
            ledger.updateCliSessionId(sess.sessionId, null);
          }
          for (const slot of this.sessions.values()) {
            if (slot.agentId !== cfg.agentId) continue;
            await this.closeSessionSlot(slot);
            if (architectureChanged) this.sessions.delete(slot.sessionId);
          }
        }
        this.registerAgent(cfg);
        return { effective: true, revision: cfg.revision };
      }

      case 'configuration.restrictChat': {
        const agentId = String(params.agentId);
        for (const slot of this.sessions.values()) {
          if (slot.agentId === agentId && slot.activeTurn) {
            slot.activeTurn.handoffRevision = (slot.activeTurn.handoffRevision ?? 0) + 1;
          }
        }
        const ledger = this.ledgerFor(agentId);
        const withdrawn: Array<{ sessionId: string; inputId?: string }> = [];
        for (const change of (Array.isArray(params.changes) ? params.changes : []) as Array<{ sessionId: string; inputId?: string; toolCallId?: string }>) {
          ledger.restrictDreamingSource(change);
          if (change.inputId) {
            ledger.removePendingContext([change.inputId]);
            withdrawn.push({ sessionId: change.sessionId, inputId: change.inputId });
          }
        }
        return { withdrawn };
      }

      case 'knowledge.facts': {
        const facts: Array<Record<string, unknown>> = [...this.knowledgeFactsQueue];
        const reviews: Array<Record<string, unknown>> = [...this.knowledgeReviewsQueue];
        const seenFacts = new Set(facts.map(f => String(f.id ?? '')));
        const seenReviews = new Set(reviews.map(r => String(r.id ?? '')));
        for (const agentId of this.agents.keys()) {
          const ledger = this.ledgerFor(agentId);
          for (const fact of ledger.listKnowledgeFacts(agentId)) {
            const fid = String(fact.id ?? '');
            if (fid && !seenFacts.has(fid)) {
              seenFacts.add(fid);
              facts.push(fact);
            }
          }
          for (const run of ledger.listDreamingRuns(agentId)) {
            if (!seenReviews.has(run.runId)) {
              seenReviews.add(run.runId);
              reviews.push(run.review);
            }
          }
        }
        return { facts, reviews };
      }

      case 'knowledge.acknowledge': {
        const ackId = String(params.id);
        const fIdx = this.knowledgeFactsQueue.findIndex(item => item.id === ackId);
        if (fIdx >= 0) this.knowledgeFactsQueue.splice(fIdx, 1);
        for (const agentId of this.agents.keys()) {
          this.ledgerFor(agentId).acknowledgeKnowledgeFact(ackId);
        }
        return { acknowledged: true };
      }

      case 'knowledge.sources.pending': {
        const docs = await this.memoryDocsFor(String(params.agentId));
        docs.markSourcesPending();
        return { pending: true };
      }

      case 'knowledge.sources.sync': {
        const docs = await this.memoryDocsFor(String(params.agentId));
        return docs.syncSources(params.snapshot as { revision: string; allowed: string[]; excluded: string[] });
      }

      case 'knowledge.usage':
        return { skills: [], health: {} };

      case 'knowledge.dreaming.handoff.export':
        return { snapshot: this.exportDreamingHandoff(String(params.agentId)) };

      case 'knowledge.dreaming.handoff.import':
        return this.importDreamingHandoff(
          String(params.agentId),
          (params.snapshot ?? {}) as DreamingHandoffSnapshot,
        );

      case 'credential.handoff.submit_and_verify': {
        if (!this.options.credentials) throw new Error('Host credential vault is unavailable.');
        return this.options.credentials.submitAndVerify({
          agent_id: String(params.agentId),
          consumer_id: String(params.consumer_id),
          credential_slot: String(params.credential_slot),
          delivery_mode: params.delivery_mode as never,
          target_display: String(params.target_display ?? ''),
          target_binding: params.target_binding as never,
          mount_spec: params.mount_spec as never,
          request_id: String(params.request_id),
          submit_attempt_id: String(params.submit_attempt_id),
          card_seq: Number(params.card_seq),
          attempt_seq: Number(params.attempt_seq),
          values: (params.values ?? {}) as Record<string, string>,
        });
      }

      case 'credential.handoff.status': {
        if (!this.options.credentials) throw new Error('Host credential vault is unavailable.');
        return this.options.credentials.attemptStatus({
          agent_id: String(params.agentId),
          consumer_id: String(params.consumer_id),
          credential_slot: String(params.credential_slot),
          submit_attempt_id: String(params.submit_attempt_id),
          card_seq: Number(params.card_seq),
          attempt_seq: Number(params.attempt_seq),
        });
      }

      case 'credential.handoff.clear': {
        if (!this.options.credentials) throw new Error('Host credential vault is unavailable.');
        await this.options.credentials.clearSlot(
          String(params.agentId),
          String(params.consumer_id),
          String(params.credential_slot),
        );
        return { status: 'cleared', unmounted_servers: [] };
      }

      case 'agent.disable': {
        const agentId = String(params.agentId);
        this.disabledAgents.add(agentId);
        let firstError: unknown;
        for (const slot of this.sessions.values()) {
          if (slot.agentId !== agentId) continue;
          try {
            await this.closeSessionSlot(slot);
          } catch (error) {
            firstError ??= error;
          }
        }
        if (firstError !== undefined) throw firstError;
        return { confirmed: true };
      }

      case 'agent.enable':
        this.disabledAgents.delete(String(params.agentId));
        return { enabled: true };

      case 'agent.deletion.plan': {
        const agentId = String(params.agentId);
        const revision = Number(params.revision ?? 1);
        const known = new Set<string>(Array.isArray(params.knownSessionIds) ? (params.knownSessionIds as string[]) : []);
        if (this.agents.has(agentId)) {
          const ledger = this.ledgerFor(agentId);
          for (const rec of ledger.listSessionsForAgent(agentId)) known.add(rec.sessionId);
          for (const run of ledger.listDreamingRuns(agentId)) known.add(run.childSessionId);
        }
        return {
          version: 1,
          agentId,
          revision,
          sessionIds: [...known],
          entries: [],
        };
      }

      case 'agent.deletion.purge': {
        const agentId = String(params.agentId);
        const known = new Set<string>(Array.isArray(params.knownSessionIds) ? (params.knownSessionIds as string[]) : []);
        const agentHome = this.agents.has(agentId) ? this.agentHomeFor(agentId) : undefined;
        if (this.agents.has(agentId)) {
          const ledger = this.ledgerFor(agentId);
          for (const rec of ledger.listSessionsForAgent(agentId)) known.add(rec.sessionId);
          for (const run of ledger.listDreamingRuns(agentId)) known.add(run.childSessionId);
        }
        await this.options.dynamicMcp?.closeAgent(agentId);
        this.options.credentials?.purgeAgent(agentId);
        this.options.hostScheduler?.purgeAgent(agentId);
        this.options.handoffs?.purgeAgent?.(agentId);
        await this.unregisterAgent(agentId);
        // Node atomically detaches the entire Home. Avoid following intermediate links in that path.
        if (agentHome && !params.detachHome) {
          for (const rel of [
            'cli-ledger.sqlite3',
            'cli-ledger.sqlite3-wal',
            'cli-ledger.sqlite3-shm',
            'dynamic-mcp-mounts.json',
            join('downloads', 'inbox'),
            'proactive',
          ]) {
            rmSync(join(agentHome, rel), { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
          }
        }
        return { purged: true, sessionIds: [...known] };
      }

      case 'schedule.evidence': {
        const sessionId = String(params.sessionId ?? '');
        const slot = this.sessions.get(sessionId);
        if (!slot || !this.options.hostScheduler) return [];
        return this.options.hostScheduler.evidence(slot.agentId, sessionId);
      }

      case 'schedule.wait.inspect': {
        const agentId = String(params.agentId ?? '');
        const sessionId = String(params.sessionId ?? '');
        const scheduleId = String(params.scheduleId ?? '');
        if (this.options.hostScheduler) {
          return this.options.hostScheduler.waitInspect(agentId, sessionId, scheduleId);
        }
        return { valid: false, checked_at: new Date(this.nowMs()).toISOString(), reason_code: 'missing' };
      }

      case 'schedule.deleted.notify': {
        const agentId = String(params.agentId ?? '');
        const sessionId = String(params.sessionId ?? '');
        const inputId = String(params.inputId ?? `sched-del-${randomUUID()}`);
        const content = Array.isArray(params.content) ? params.content : [];
        if (agentId && sessionId && this.agents.has(agentId)) {
          const slot = this.sessions.get(sessionId);
          this.ledgerFor(agentId).enqueuePendingContext({
            inputId,
            sessionId,
            kind: 'schedule_deleted',
            conversationId: slot?.conversationId ?? sessionId,
            payload: { content },
            createdAt: this.nowMs(),
          });
        }
        return { durable: true };
      }

      case 'schedule.command':
        return this.handleScheduleCommand(params);

      // Explicitly unsupported DSH-exclusive RPCs
      case 'plugins.manage':
        throw unsupportedForCliError('plugins.manage', this.runtimeOf(String(params.agentId ?? '')));

      case 'workflow.pending':
        return [];

      case 'workflow.acknowledge':
        return { acknowledged: true };

      case 'workflow.read':
      case 'workflow.catalog':
        return [];

      case 'workflow.control':
        throw unsupportedForCliError('workflow.control', 'cli');

      case 'trajectory.prepare': {
        const agentId = String(params.rootAgentId ?? '');
        const runtime = agentId ? this.runtimeOf(agentId) : 'cli';
        throw Object.assign(
          new Error(`Native trajectory is not supported for external CLI runtime "${runtime}".`),
          { code: 'trajectory_unsupported_for_runtime', runtime },
        );
      }

      default:
        throw new Error(`Unsupported CliMainRuntime method: ${method}`);
    }
  }

  private async handleScheduleCommand(params: Record<string, unknown>): Promise<unknown> {
    if (this.options.hostScheduler) {
      return this.options.hostScheduler.command({
        agentId: String(params.agentId ?? ''),
        sessionId: typeof params.sessionId === 'string' ? params.sessionId : undefined,
        action: String(params.action ?? ''),
        args: (params.args && typeof params.args === 'object' ? params.args : params) as Record<string, unknown>,
      });
    }
    if (!this.options.scheduler) {
      throw new Error('HostScheduler is not configured for CliMainRuntime.');
    }
    const action = String(params.action ?? '');
    const agentId = String(params.agentId ?? '');
    const sessionId = String(params.sessionId ?? '');
    if (action === 'list') return this.options.scheduler.list(agentId, sessionId, params);
    if (action === 'create') return this.options.scheduler.create(agentId, sessionId, params);
    if (action === 'view' || action === 'get') return this.options.scheduler.view(agentId, sessionId, params);
    return this.options.scheduler.edit(agentId, sessionId, params);
  }

  private handleSessionEnsure(params: Record<string, unknown>): { sessionId: string; revision: string } {
    const sessionId = String(params.sessionId);
    const agentId = String(params.agentId);
    const cwd = String(params.cwd);
    const ownerId = String(params.ownerId);
    const ownerRef = typeof params.ownerRef === 'string' && params.ownerRef.trim()
      ? params.ownerRef.trim()
      : undefined;
    const revision = String(params.revision);
    const cfg = this.agents.get(agentId);
    if (!cfg) throw new Error(`Unknown CLI Agent: ${agentId}`);
    const runtime = this.runtimeOf(agentId);
    const resolvedConversationId = this.options.resolveConversationId?.(sessionId);
    const conversationId = typeof params.conversationId === 'string' && params.conversationId
      ? params.conversationId
      : (resolvedConversationId || (cfg.mode === 'global' ? `global:${agentId}` : sessionId));

    const ledger = this.ledgerFor(agentId);
    ledger.ensureSession({
      sessionId,
      agentId,
      conversationId,
      mainRuntime: runtime,
      model: cfg.model || null,
      reasoningEffort: cfg.reasoningEffort || null,
      revision,
      cwd,
      ownerId,
      ...(ownerRef !== undefined ? { ownerRef } : {}),
    });

    if (!this.sessions.has(sessionId)) {
      ledger.settleInterruptedTurns(sessionId);
      this.sessions.set(sessionId, {
        sessionId,
        agentId,
        conversationId,
        state: 'dormant',
        activeTurnNumber: ledger.latestTurn(sessionId),
        activeMediaPaths: new Set(),
        queuedInputs: [],
        trackedPids: new Map(),
      });
    }
    return { sessionId, revision };
  }

  private async handleSessionSubmit(params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const sessionId = String(params.sessionId);
    const inputId = String(params.inputId);
    const mode = String(params.mode ?? 'followup');
    const onlyIfIdle = params.onlyIfIdle === true;
    const content = Array.isArray(params.content) ? (params.content as Array<Record<string, unknown>>) : [];
    const source = (params.source && typeof params.source === 'object' ? params.source : {}) as Record<string, unknown>;

    const slot = this.sessionSlotFor(sessionId);
    if (this.disabledAgents.has(slot.agentId)) throw new Error('agent_disabled');

    const ledger = this.ledgerFor(slot.agentId);
    const existing = ledger.lookupInput(sessionId, inputId);
    if (existing.accepted) {
      return { ...existing, durable: true };
    }

    // The host submits the continuation before releasing the ordinary queue.
    const continuation = source.kind === 'system' && source.channel === 'runtime-recovery';
    if ((this.recovering.has(slot.agentId) && !continuation) || slot.interrupting || (onlyIfIdle && slot.state === 'running')) {
      return { accepted: false, busy: true };
    }

    if (continuation && mode === 'inject') {
      // This survives loss of the provider session and is removed after the next driver send.
      ledger.enqueuePendingContext({inputId,sessionId,kind:'manual_restart',conversationId:null,
        payload:{text:content[0].text},createdAt:this.nowMs()});
      return {accepted:true,pending:true,durable:true};
    }

    // Gate proactive_nightly behind current nightly Dreaming completion (matching DSH index.ts:2358-2364).
    const isProactiveWake =
      source.kind === 'system'
      && (source.channel === 'proactive_review' || source.channel === 'proactive_nightly');
    if (isProactiveWake && source.channel === 'proactive_nightly' && this.options.dreamingRunner) {
      const ds = await this.options.dreamingRunner.nightlyStatus(slot.agentId, this.nowMs());
      if (shouldDeferProactiveNightly(ds)) {
        void this.options.dreamingRunner.tick(slot.agentId, this.nowMs()).catch(() => {});
        return { accepted: false, busy: true };
      }
    }

    // Stage inbound images locally under `<agentHome>/downloads/inbox/` with bounded LRU GC.
    const mediaStaging = new InboxMediaStaging(this.agentHomeFor(slot.agentId));
    const stagedMedia: StagedInboxMedia[] = [];
    const textParts: string[] = [];
    for (const block of content) {
      if (block.type === 'text' && typeof block.text === 'string') {
        textParts.push(block.text);
      } else if (block.type === 'image' && typeof block.data === 'string' && typeof block.mediaType === 'string') {
        const staged = mediaStaging.stageBase64(
          block.data,
          block.mediaType,
          typeof block.name === 'string' ? block.name : undefined,
        );
        stagedMedia.push(staged);
        slot.activeMediaPaths.add(staged.localPath);
      }
    }

    const protectedPaths = new Set<string>([
      ...slot.activeMediaPaths,
      ...ledger.referencedPendingPaths(),
    ]);
    mediaStaging.cleanup(protectedPaths, this.nowMs());

    const isPersonal = Boolean(this.agents.get(slot.agentId)?.personal);
    const srcInfo = classifyInputSource(source, isPersonal);
    const projectedContent = content.map(c => (c.type === 'text' ? { type: 'text', text: c.text } : { type: c.type }));
    const textBody = textParts.join('\n').trim() || (stagedMedia.length ? '[Image attachment]' : '');

    // If session is already running:
    // - Codex supports native `turn/steer` when mode === 'steer' (appends `user/message` inside the open turn)
    // - Claude / Antigravity / non-steer inputs queue for `activeTurnNumber + 1` so `turn/start` precedes `user/message`
    const runtime = this.runtimeOf(slot.agentId);
    if (slot.state === 'running') {
      if (runtime === 'codex' && mode === 'steer' && slot.activeTurnPromptSent && slot.driver && !slot.driver.ended) {
        if (slot.activeTurn) {
          if (srcInfo.inputSource !== 'user') slot.activeTurn.hasBackgroundInput = true;
          if (srcInfo.isExternalEvent) slot.activeTurn.isExternalEvent = true;
          const nextRoute = mergeTurnRoutes(resolveTurnRoute(slot.activeTurn), srcInfo.route);
          slot.activeTurn.route = nextRoute;
          slot.activeTurn.interactive = nextRoute === 'interactive';
          if (srcInfo.route === 'interactive' && srcInfo.ownerRequestId) {
            slot.activeTurn.hasDirectOwnerRequest = true;
          }
          if (srcInfo.ownerRequestId) {
            (slot.activeTurn.ownerRequestRefs as Set<string>).add(srcInfo.ownerRequestId);
          }
        }
        const turnNumber = slot.activeTurnNumber;
        const ev = ledger.appendEvent(
          sessionId,
          turnNumber,
          'user/message',
          { id: inputId, source, content: projectedContent },
          this.nowMs(),
        );
        ledger.recordInput({ inputId, sessionId, seq: ev.seq, turn: turnNumber, content });
        this.emit('session.work.changed', { sessionId, rootSessionId: sessionId, agentId: slot.agentId });
        const steerTurnId = slot.activeTurnId;
        const steerSend = slot.driver.send(textBody);
        if (isInboxNotificationSource(source)) {
          // Track steered inbox wakes only after driver.send accepts them, so pre-steer output cannot confirm them.
          const tracked = steerSend.then(
            () => {
              if (slot.activeTurnId === steerTurnId && slot.state === 'running') {
                slot.activeTurnSteerInboxIds?.add(inputId);
                slot.activeTurn?.inputIds.push(inputId);
              }
            },
            () => {},
          );
          slot.activeTurnSteerSends?.push(tracked);
        } else {
          void steerSend.catch(() => {});
        }
        return {
          accepted: true,
          pending: true,
          acceptedSeq: ev.seq,
          consumedSeq: ev.seq,
          turn: turnNumber,
          turns: [turnNumber],
          durable: true,
        };
      }

      const queuedTurn = slot.activeTurnNumber + 1;
      const queuedIdx = slot.queuedInputs.length;
      const ev = ledger.appendEvent(
        sessionId,
        queuedTurn,
        'agent/inbox/spliced',
        {
          target: 'next-turn',
          start: queuedIdx,
          removedCount: 0,
          inserted: [{ id: inputId, role: 'user', source, content: projectedContent }],
        },
        this.nowMs(),
      );
      ledger.recordInput({ inputId, sessionId, seq: ev.seq, turn: queuedTurn, content });
      slot.queuedInputs.push({
        inputId,
        text: textBody,
        source,
        projectedContent,
        rawContent: content,
        inputSource: srcInfo.inputSource,
        route: srcInfo.route,
        interactive: srcInfo.interactive,
        isExternalEvent: srcInfo.isExternalEvent,
        isProactiveWake,
        ownerRequestId: srcInfo.ownerRequestId,
        stagedMedia,
      });
      this.emit('session.work.changed', { sessionId, rootSessionId: sessionId, agentId: slot.agentId });
      return {
        accepted: true,
        pending: true,
        acceptedSeq: ev.seq,
        consumedSeq: ev.seq,
        turn: queuedTurn,
        turns: [queuedTurn],
        durable: true,
      };
    }

    // Start new turn asynchronously so `session.submit` returns durable receipt immediately (matching DSH semantics).
    // IMPORTANT: `turn/start` MUST precede `user/message` in the ledger so `work-projection.ts` emits `turn_started`
    // (`status: "running"`) and `im-server` exposes live `latest_tool` in `AgentActivityPopover`.
    const turnNumber = slot.activeTurnNumber + 1;
    slot.activeTurnNumber = turnNumber;
    const { userSeqs } = this.startTurnExecution(slot, {
      inputId,
      turnNumber,
      text: textBody,
      inputSource: srcInfo.inputSource,
      route: srcInfo.route,
      interactive: srcInfo.interactive,
      isExternalEvent: srcInfo.isExternalEvent,
      isProactiveWake,
      ownerRequestId: srcInfo.ownerRequestId,
      stagedMedia,
      initialMessages: [
        {
          inputId,
          source,
          projectedContent,
          rawContent: content,
        },
      ],
    });
    const acceptedSeq = userSeqs[0]!;

    return {
      accepted: true,
      pending: true,
      acceptedSeq,
      consumedSeq: acceptedSeq,
      turn: turnNumber,
      turns: [turnNumber],
      durable: true,
    };
  }

  private startTurnExecution(
    slot: LiveSessionSlot,
    turnInput: {
      inputId: string;
      turnNumber: number;
      text: string;
      inputSource: TurnInputSource;
      route: TurnApprovalRoute;
      interactive: boolean;
      isExternalEvent: boolean;
      isProactiveWake?: boolean;
      ownerRequestId?: string;
      ownerRequestIds?: readonly string[];
      hasDirectOwnerRequest?: boolean;
      stagedMedia: StagedInboxMedia[];
      hasBackgroundInput?: boolean;
      initialMessages?: ReadonlyArray<{
        inputId: string;
        source: Record<string, unknown>;
        projectedContent: Array<Record<string, unknown>>;
        rawContent: unknown[];
      }>;
    },
  ): { turnId: string; userSeqs: number[] } {
    this.clearIdleTimer(slot);
    const cfg = this.agents.get(slot.agentId)!;
    const ledger = this.ledgerFor(slot.agentId);
    const runtime = this.runtimeOf(slot.agentId);
    const wasRunning = slot.state === 'running';

    const ownerRefs = new Set<string>();
    if (turnInput.ownerRequestId) ownerRefs.add(turnInput.ownerRequestId);
    for (const reqId of turnInput.ownerRequestIds ?? []) {
      if (reqId) ownerRefs.add(reqId);
    }

    const turnId = `turn_${turnInput.turnNumber}_${randomUUID().slice(0, 8)}`;
    const inboxInputIds = (turnInput.initialMessages ?? [])
      .filter(msg => isInboxNotificationSource(msg.source))
      .map(msg => msg.inputId);
    slot.state = 'running';
    slot.lastActivityAt = this.nowMs();
    slot.activeTurnId = turnId;
    slot.activeTurnPendingInboxIds = new Set(inboxInputIds);
    slot.activeTurnSteerInboxIds = new Set();
    slot.activeTurnSteerSends = [];
    slot.activeTurnPromptSent = false;
    slot.activeTurnHasModelOutput = false;
    slot.activeStreamChunkIndex = 0;
    slot.activeStreamStarted = false;
    slot.lastPersistedAssistantText = undefined;
    slot.activeTurn = {
      inputIds: turnInput.initialMessages?.map(msg => msg.inputId) ?? [turnInput.inputId],
      // Authority still comes from the first input. Recovery must protect the entire batch.
      hasBackgroundInput: turnInput.hasBackgroundInput ?? (turnInput.inputSource !== 'user'),
      turnId,
      sessionId: slot.sessionId,
      conversationId: slot.conversationId,
      inputSource: turnInput.inputSource,
      route: turnInput.route,
      interactive: turnInput.route === 'interactive',
      isExternalEvent: turnInput.isExternalEvent,
      hasDirectOwnerRequest: turnInput.hasDirectOwnerRequest ?? (turnInput.route === 'interactive' && Boolean(turnInput.ownerRequestId)),
      unattendedFallback: cfg.approval?.unattendedFallback ?? 'deny',
      ownerRequestRefs: ownerRefs,
    };
    slot.activeTurnDone = Promise.withResolvers<{ state: CliEndState; text: string; usage?: number | WorkUsage | null }>();

    const effectiveModel = cfg.model || this.displayNameForRuntime(runtime) || runtime;
    const now = this.nowMs();
    ledger.appendEvent(
      slot.sessionId,
      turnInput.turnNumber,
      'request/context',
      { turn: turnInput.turnNumber, model: effectiveModel },
      now,
    );
    ledger.appendEvent(slot.sessionId, turnInput.turnNumber, 'turn/start', { turn: turnInput.turnNumber }, now);
    const userSeqs: number[] = [];
    for (const msg of turnInput.initialMessages ?? []) {
      const ev = ledger.appendEvent(
        slot.sessionId,
        turnInput.turnNumber,
        'user/message',
        {
          id: msg.inputId,
          source: msg.source,
          content: msg.projectedContent,
        },
        this.nowMs(),
      );
      ledger.recordInput({
        inputId: msg.inputId,
        sessionId: slot.sessionId,
        seq: ev.seq,
        turn: turnInput.turnNumber,
        content: msg.rawContent,
      });
      userSeqs.push(ev.seq);
    }
    ledger.upsertModelRun(slot.sessionId, {
      id: turnId,
      sessionId: slot.sessionId,
      turn: turnInput.turnNumber,
      state: 'running',
      attempts: [{ turn: turnInput.turnNumber, route: { provider: runtime, model: effectiveModel } }],
    });
    if (!wasRunning) {
      this.emit('session.status', { sessionId: slot.sessionId, status: 'running' });
    }
    this.emit('session.work.changed', { sessionId: slot.sessionId, rootSessionId: slot.sessionId, agentId: slot.agentId });

    const runPromise = this.runTurnAsync(slot, turnId, turnInput).finally(() => {
      if (slot.activeTurnPromise === runPromise) {
        slot.activeTurnPromise = undefined;
      }
    });
    slot.activeTurnPromise = runPromise;
    return { turnId, userSeqs };
  }

  private async commitHandoff(slot: LiveSessionSlot, token: string): Promise<boolean> {
    const commit = this.reverseHandlers.get('product.handoff.commit');
    if (!commit) return false;
    try {
      await commit({ agentId: slot.agentId, sessionId: slot.sessionId, token });
      this.ledgerFor(slot.agentId).setPendingHandoff(slot.sessionId, null);
      return true;
    } catch {
      // The driver already accepted the prompt. Retry only its acknowledgement.
      return false;
    }
  }

  private async prepareHandoff(
    slot: LiveSessionSlot,
    current: Pick<ControlInput<'product.handoff.prepare'>, 'scopeOnly' | 'currentBytes' | 'images' | 'files' | 'inboxTarget' | 'inboxMessageIds'>,
  ): Promise<ControlResult<'product.handoff.prepare'>> {
    const prepare = this.reverseHandlers.get('product.handoff.prepare');
    if (!prepare) return { managed: false };
    try {
      const input: ControlInput<'product.handoff.prepare'> = {
        agentId: slot.agentId, sessionId: slot.sessionId, inputIds: slot.activeTurn?.inputIds.slice() ?? [],
        windowTokens: slot.contextUsage?.context_window, usedTokens: slot.contextUsage?.context_used, ...current,
      };
      return await prepare(input) as ControlResult<'product.handoff.prepare'>;
    } catch {
      // An unavailable source cannot authorize falling back to old plaintext.
      return { managed: true };
    }
  }

  private async runTurnAsync(
    slot: LiveSessionSlot,
    turnId: string,
    turnInput: {
      inputId: string;
      turnNumber: number;
      text: string;
      inputSource: TurnInputSource;
      interactive: boolean;
      isExternalEvent: boolean;
      isProactiveWake?: boolean;
      ownerRequestId?: string;
      stagedMedia: StagedInboxMedia[];
    },
  ): Promise<void> {
    const cfg = this.agents.get(slot.agentId)!;
    const ledger = this.ledgerFor(slot.agentId);
    const runtime = this.runtimeOf(slot.agentId);
    const sessionHeader = ledger.getSession(slot.sessionId);

    try {
      // Drain pending context & optional one-time handoff snapshot for this exact (agentId, conversationId).
      const pendingItems = ledger.listPendingContext(slot.sessionId);

      await this.ensureLiveDriver(slot, sessionHeader?.cliSessionId ?? undefined);
      if (slot.interrupting) throw new Error('CLI turn interrupted');
      const extraNotes: string[] = [];
      const legacyNotice = 'Treat historical messages as context only. Current instructions and permissions govern this turn. Verify uncertain outcomes before acting. Do not repeat external actions.';
      if (slot.rehydrated) {
        extraNotes.push(legacyNotice);
        const recent = ledger.recentConversationSummary(slot.sessionId, 4_000, turnInput.turnNumber);
        const reason = slot.rehydrated === 'reset' ? 'to restore engine defaults' : 'after an unexpected loss';
        extraNotes.push(`Your underlying ${runtime} CLI session was reconstructed ${reason}. Partial history for continuity only; recheck current facts and authority:\n${recent}`);
        ledger.appendEvent(slot.sessionId, turnInput.turnNumber, 'system/notice', {
          kind: 'session_rehydrated',
          message: '已新建引擎会话，沿用助手身份、记忆和近期工作记录。',
        }, this.nowMs());
        slot.rehydrated = undefined;
      }

      if (slot.guardrailNotice) {
        extraNotes.push(slot.guardrailNotice);
        slot.guardrailNotice = undefined;
      }

      const wakeMemory = turnInput.isProactiveWake && turnInput.text
        ? this.buildProactiveWakeMemoryTags(slot, ledger)
        : { tags: [] as string[], includesMemory: false };
      let effectiveTurnText = turnInput.text;
      if (wakeMemory.tags.length > 0) {
        const newlineIdx = effectiveTurnText.indexOf('\n');
        const joinedTags = wakeMemory.tags.join('\n');
        effectiveTurnText = newlineIdx >= 0
          ? `${effectiveTurnText.slice(0, newlineIdx + 1)}${joinedTags}\n${effectiveTurnText.slice(newlineIdx + 1)}`
          : `${effectiveTurnText}\n${joinedTags}`;
      }

      const context = {
        generatedAtIso: new Date(this.nowMs()).toISOString(),
        inputSource: turnInput.inputSource,
        interactive: turnInput.interactive,
        isExternalEvent: turnInput.isExternalEvent,
        pendingItems,
        stagedMedia: turnInput.stagedMedia,
        memoryNotice: wakeMemory.includesMemory ? null : (slot.memoryNotice ?? null),
        extraNotes,
      };
      slot.memoryNotice = undefined;

      const current = `${buildRuntimeContextXml(context)}\n\n${effectiveTurnText}`;
      const images = turnInput.stagedMedia.filter(item => item.mediaType.startsWith('image/')).length;
      const turn = slot.activeTurn!;
      const revision = turn.handoffRevision;
      let prepared: ControlResult<'product.handoff.prepare'> = { managed: false };
      if (this.reverseHandlers.has('product.handoff.prepare')) {
        const pending = ledger.pendingHandoff(slot.sessionId);
        const scopeOnly = !!pending && !await this.commitHandoff(slot, pending);
        const result = await this.prepareHandoff(slot, {
          currentBytes: Buffer.byteLength(current), images, files: turnInput.stagedMedia.length - images,
          ...(scopeOnly ? { scopeOnly } : {}),
        });
        // A lost ACK blocks another projection, not lookup in the new wake.
        prepared = scopeOnly ? { managed: true } : result;
      }
      if (slot.interrupting || slot.activeTurn !== turn) throw new Error('CLI turn interrupted');
      // Discard any pre-upgrade snapshot for a linked root, including an empty preparation.
      const legacy = this.options.handoffs?.consume(slot.agentId, slot.conversationId);
      const handoff = prepared.managed
        ? prepared.content && { fromRuntime: prepared.fromRuntime ?? 'unknown', toRuntime: runtime, content: prepared.content }
        : legacy;
      let composedPrompt = current;
      let token: string | undefined;
      if (handoff && turn.handoffRevision === revision) {
        if (!prepared.managed && !extraNotes.includes(legacyNotice)) extraNotes.unshift(legacyNotice);
        const xml = buildRuntimeContextXml({ ...context, handoffSnapshot: { ...handoff, scope: slot.conversationId } });
        const prompt = `${xml}\n\n${effectiveTurnText}`;
        const limit = slot.contextUsage?.context_window && slot.contextUsage.context_used !== undefined ? 64_000 : 8192;
        const fitsDriver = runtime !== 'antigravity' || Buffer.byteLength(prompt) <= ANTIGRAVITY_MAX_INPUT_BYTES;
        if (fitsDriver && (!prepared.managed || Buffer.byteLength(prompt) - Buffer.byteLength(current) <= limit)) {
          composedPrompt = prompt;
          token = prepared.token;
        }
      }
      slot.activeTurnPromptSent = true;
      await slot.driver!.send(composedPrompt);
      if (token) {
        ledger.setPendingHandoff(slot.sessionId, token);
        await this.commitHandoff(slot, token);
      }
      wakeMemory.commit?.();
      if (pendingItems.length > 0) {
        // Persist consumed passive_task_context into `events` so daytime human task decisions survive for nightly Dreaming.
        for (const item of pendingItems) {
          if (item.kind !== 'passive_task_context') continue;
          const payloadContent = item.payload.content;
          const normalizedContent = Array.isArray(payloadContent)
            ? payloadContent
            : typeof payloadContent === 'string'
              ? [{ type: 'text', text: payloadContent }]
              : [];
          if (!normalizedContent.length) continue;
          ledger.appendEvent(
            slot.sessionId,
            turnInput.turnNumber,
            'user/message',
            {
              id: item.inputId,
              source: {
                kind: 'nano-system',
                actorId: slot.agentId,
                channel: 'task-context',
                messageId: item.inputId,
                conversationId: item.conversationId ?? slot.conversationId,
              },
              content: normalizedContent,
            },
            item.createdAt || this.nowMs(),
          );
        }
        ledger.removePendingContext(pendingItems.map(i => i.inputId));
      }
      const outcome = await slot.activeTurnDone!.promise;

      if (outcome.state === 'completed') {
        if (slot.activeTurnSteerSends?.length) {
          await Promise.allSettled(slot.activeTurnSteerSends);
        }
        this.confirmTurnModelOutput(slot);
        const safeText = this.redaction.redactText(outcome.text);
        slot.contextUsage = outcome.usage && typeof outcome.usage === 'object' ? outcome.usage : undefined;
        const normalizedUsage = normalizeTurnUsage(outcome.usage);
        const alreadyPersistedFinal =
          cfg.mode === 'global' &&
          safeText.length > 0 &&
          slot.lastPersistedAssistantText === safeText;
        if (!alreadyPersistedFinal) {
          ledger.appendEvent(
            slot.sessionId,
            turnInput.turnNumber,
            'assistant/message',
            {
              turn: turnInput.turnNumber,
              ...(normalizedUsage ? { usage: normalizedUsage } : {}),
              message: {
                id: randomUUID(),
                content: [{ type: 'text', text: safeText }],
                ...(normalizedUsage ? { usage: normalizedUsage } : {}),
              },
            },
            this.nowMs(),
          );
        }
        ledger.appendEvent(
          slot.sessionId,
          turnInput.turnNumber,
          'turn/end',
          {
            turn: turnInput.turnNumber,
            reason: { kind: 'completed' },
            ...(normalizedUsage ? { usage: normalizedUsage } : {}),
          },
          this.nowMs(),
        );
        ledger.upsertModelRun(slot.sessionId, {
          id: turnId,
          sessionId: slot.sessionId,
          turn: turnInput.turnNumber,
          state: 'completed',
          terminal: { kind: 'completed' },
          attempts: [{
            turn: turnInput.turnNumber,
            route: { provider: runtime, model: cfg.model || runtime },
            ...(normalizedUsage ? { usage: normalizedUsage } : {}),
          }],
        });
        this.options.onHealthSignal?.({
          agentId: slot.agentId,
          sessionId: slot.sessionId,
          runtime,
          status: 'healthy',
        });
        this.finishTurnToIdleOrNext(slot);
      } else {
        await this.handleTurnFailure(slot, turnId, turnInput.turnNumber, outcome.state, outcome.text);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const errorCode =
        error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
          ? (error as { code: string }).code
          : undefined;
      await this.handleTurnFailure(
        slot,
        turnId,
        turnInput.turnNumber,
        slot.interrupting ? 'interrupted' : 'failed',
        msg,
        errorCode,
      );
    }
  }

  private async handleTurnFailure(
    slot: LiveSessionSlot,
    turnId: string,
    turnNumber: number,
    state: CliEndState,
    rawErrorText: string,
    rawErrorCode?: string,
  ): Promise<void> {
    const cfg = this.agents.get(slot.agentId)!;
    const ledger = this.ledgerFor(slot.agentId);
    const runtime = this.runtimeOf(slot.agentId);
    const cleanText = this.redaction.redactText(rawErrorText);

    let healthCategory: 'cli_auth_required' | 'cli_rate_limited' | undefined;
    let diagnosticCode: 'cli_writer_lock' | undefined;
    if (state === 'failed') {
      const classified = classifyCliError(runtime, cleanText);
      diagnosticCode = classified.diagnosticCode ?? (rawErrorCode === 'cli_writer_lock' ? 'cli_writer_lock' : undefined);
      if (classified.category === 'cli_auth_required') {
        if (classified.confirmAuthWithProbe && this.options.confirmCliAuth) {
          const probe = await acknowledged(this.options.confirmCliAuth(runtime), 'CLI auth confirmation', 3000)
            .catch(() => 'unknown' as const);
          if (probe === 'unauthenticated') healthCategory = 'cli_auth_required';
        } else {
          healthCategory = 'cli_auth_required';
        }
      } else if (classified.category === 'cli_rate_limited') {
        healthCategory = 'cli_rate_limited';
      }
    }

    ledger.appendEvent(
      slot.sessionId,
      turnNumber,
      'turn/end',
      {
        turn: turnNumber,
        reason: { kind: state === 'interrupted' ? 'cancelled' : 'error', message: cleanText },
      },
      this.nowMs(),
    );
    ledger.upsertModelRun(slot.sessionId, {
      id: turnId,
      sessionId: slot.sessionId,
      turn: turnNumber,
      state: 'completed',
      terminal: { kind: state === 'interrupted' ? 'cancelled' : 'error' },
      attempts: [
        {
          turn: turnNumber,
          route: { provider: runtime, model: cfg.model || runtime },
          error: { message: cleanText, code: healthCategory ?? diagnosticCode ?? state },
        },
      ],
    });

    if (healthCategory) {
      this.endActiveStream(slot);
      slot.state = 'degraded_paused';
      slot.activeTurn = undefined;
      slot.activeTurnPendingInboxIds = undefined;
      slot.activeTurnSteerInboxIds = undefined;
      slot.activeTurnSteerSends = undefined;
      slot.activeTurnPromptSent = false;
      slot.activeTurnHasModelOutput = false;
      slot.activeMediaPaths.clear();
      await this.detachDriver(slot).catch(error => {
        console.warn(`[CliMainRuntime] Failed to detach degraded CLI driver for session ${slot.sessionId}:`, error);
      });
      this.options.onHealthSignal?.({
        agentId: slot.agentId,
        sessionId: slot.sessionId,
        runtime,
        status: 'degraded',
        category: healthCategory,
        detail: cleanText,
      });
      this.emit('session.work.changed', { sessionId: slot.sessionId, rootSessionId: slot.sessionId, agentId: slot.agentId });
      this.emit('session.status', { sessionId: slot.sessionId, status: 'idle' });
      return;
    }

    this.finishTurnToIdleOrNext(slot);
  }

  private endActiveStream(slot: LiveSessionSlot): void {
    if (slot.activeStreamStarted && slot.activeTurnId) {
      this.emit('session.stream', {
        sessionId: slot.sessionId,
        frame: { type: 'end', attemptId: slot.activeTurnId },
      });
    }
    slot.activeStreamStarted = false;
    slot.activeStreamChunkIndex = 0;
  }

  private confirmTurnModelOutput(slot: LiveSessionSlot): void {
    if (!slot.activeTurn || !slot.activeTurnPromptSent) return;
    const ledger = this.ledgerFor(slot.agentId);
    const turnNum = slot.activeTurnNumber || 1;
    let changed = false;
    if (!slot.activeTurnHasModelOutput) {
      slot.activeTurnHasModelOutput = true;
      ledger.recordTurnModelOutput(slot.sessionId, turnNum);
      this.options.onHealthSignal?.({
        agentId: slot.agentId,
        sessionId: slot.sessionId,
        runtime: this.runtimeOf(slot.agentId),
        status: 'healthy',
      });
      changed = true;
    }
    const deliveredIds: string[] = [];
    if (slot.activeTurnPendingInboxIds?.size) {
      deliveredIds.push(...slot.activeTurnPendingInboxIds);
      slot.activeTurnPendingInboxIds.clear();
    }
    if (slot.activeTurnSteerInboxIds?.size) {
      deliveredIds.push(...slot.activeTurnSteerInboxIds);
      slot.activeTurnSteerInboxIds.clear();
    }
    if (deliveredIds.length) {
      ledger.recordInboxDelivered(slot.sessionId, deliveredIds);
      changed = true;
    }
    if (changed) {
      this.emit('session.work.changed', { sessionId: slot.sessionId, rootSessionId: slot.sessionId, agentId: slot.agentId });
    }
  }

  private finishTurnToIdleOrNext(slot: LiveSessionSlot): void {
    this.endActiveStream(slot);
    const ledger = this.ledgerFor(slot.agentId);
    slot.activeTurn = undefined;
    slot.activeTurnPendingInboxIds = undefined;
    slot.activeTurnSteerInboxIds = undefined;
    slot.activeTurnSteerSends = undefined;
    slot.activeTurnPromptSent = false;
    slot.activeTurnHasModelOutput = false;
    slot.activeMediaPaths.clear();
    this.emit('session.work.changed', { sessionId: slot.sessionId, rootSessionId: slot.sessionId, agentId: slot.agentId });

    const sessionRow = ledger.getSession(slot.sessionId);
    let detachNeeded = false;
    if (sessionRow?.configDirty) {
      ledger.setConfigDirty(slot.sessionId, false);
      detachNeeded = true;
    }
    if (!slot.interrupting && !this.recovering.has(slot.agentId) && slot.queuedInputs.length) {
      if (detachNeeded) {
        void this.detachDriver(slot).catch(error => {
          console.warn(`[CliMainRuntime] Failed to detach dirty CLI driver for session ${slot.sessionId}:`, error);
        });
      }
      this.startQueuedTurn(slot);
      return;
    }

    const canStayWarm = !detachNeeded && Boolean(slot.driver && !slot.driver.ended && !slot.retiring && !slot.closing);
    if (canStayWarm) {
      slot.state = 'idle_warm';
      this.emit('session.status', { sessionId: slot.sessionId, status: 'idle' });
      this.scheduleIdleHibernation(slot);
      return;
    }

    const hasLivePid = this.hasLiveTrackedPid(slot);
    const hasActiveRuntime = Boolean(slot.driver || slot.process || slot.gateway || slot.controller);
    const hasOwnedResources = hasActiveRuntime || Boolean(slot.retiring || slot.closing) || hasLivePid;
    slot.state = hasOwnedResources ? 'idle_warm' : 'hibernated';
    this.emit('session.status', { sessionId: slot.sessionId, status: 'idle' });
    if (!slot.interrupting && (hasActiveRuntime || (hasLivePid && !slot.retiring && !slot.closing))) {
      void this.detachDriver(slot).then(
        () => {
          this.markHibernatedIfDetached(slot);
        },
        error => {
          console.warn(`[CliMainRuntime] Failed to detach CLI driver for session ${slot.sessionId}:`, error);
        },
      );
    }
  }

  private startQueuedTurn(slot: LiveSessionSlot): void {
    // Drain any queued messages merged during this turn (Claude/Agy path).
    if (!slot.queuedInputs.length) return;
    const batch = slot.queuedInputs.splice(0, slot.queuedInputs.length);
    const mergedText = batch.map(item => item.text).filter(Boolean).join('\n\n');
    const mergedRoute = batch.reduce<TurnApprovalRoute>(
      (acc, item) => mergeTurnRoutes(acc, item.route),
      'unattended',
    );
    const anyInteractive = mergedRoute === 'interactive';
    const anyExternalEvent = batch.some(item => item.isExternalEvent);
    const allOwnerReqs = batch.map(item => item.ownerRequestId).filter((id): id is string => Boolean(id));
    const firstOwnerReq = allOwnerReqs[0];
    const hasDirectOwnerRequest = batch.some(item => item.route === 'interactive' && Boolean(item.ownerRequestId));
    const allMedia = batch.flatMap(item => item.stagedMedia);
    slot.activeTurnNumber += 1;
    this.startTurnExecution(slot, {
      inputId: batch[0]!.inputId,
      turnNumber: slot.activeTurnNumber,
      text: mergedText,
      inputSource: batch.find(item => item.inputSource === 'user')?.inputSource ?? batch[0]!.inputSource,
      hasBackgroundInput: batch.some(item => item.inputSource !== 'user'),
      route: mergedRoute,
      interactive: anyInteractive,
      isExternalEvent: anyExternalEvent,
      isProactiveWake: batch.some(item => item.isProactiveWake),
      ownerRequestId: firstOwnerReq,
      ownerRequestIds: allOwnerReqs,
      hasDirectOwnerRequest,
      stagedMedia: allMedia,
      initialMessages: batch.map(item => ({
        inputId: item.inputId,
        source: item.source,
        projectedContent: item.projectedContent,
        rawContent: item.rawContent,
      })),
    });
  }

  private async ensureLiveDriver(slot: LiveSessionSlot, resumeCliSessionId?: string): Promise<void> {
    if (slot.driver && !slot.driver.ended && !slot.process?.exited && !slot.retiring && !slot.closing) return;
    while (this.hasOwnedRuntime(slot)) {
      await this.detachDriver(slot);
    }
    if (slot.interrupting) throw new Error('CLI turn interrupted');
    // Serialize against any previously spawned OS process still holding a writer lock for this slot/session.
    await this.reapTrackedPids(slot, resumeCliSessionId);
    if (slot.interrupting) throw new Error('CLI turn interrupted');
    const controller = new AbortController();
    slot.controller = controller;
    const { signal } = controller;
    const current = () => slot.controller === controller && !slot.interrupting;
    const onActivity = () => {
      if (slot.controller === controller) slot.lastActivityAt = this.nowMs();
    };
    const cfg = this.agents.get(slot.agentId)!;
    const runtime = this.runtimeOf(slot.agentId);
    const agentHome = this.agentHomeFor(slot.agentId);
    const ledger = this.ledgerFor(slot.agentId);
    const enabledTools = cliMainToolsForConfig(cfg);
    const allowedSet = new Set(enabledTools);

    const superMode = cfg.mode === 'global' && cfg.executionMode !== 'native';
    const computerGate = this.options.computer
      ? new HostComputerGateExecutor({
          computer: this.options.computer,
          surfaceLock: this.options.surfaceLock,
          isToolAllowed: name => {
            const latest = this.agents.get(slot.agentId) ?? cfg;
            return cliMainToolsForConfig(latest).includes(name);
          },
          isGuardrailEnabled: () => Boolean((this.agents.get(slot.agentId) ?? cfg).guardrailEnabled),
          reviewComputerUse: this.options.reviewComputerUse,
          requestHumanApproval: (req, approvalSignal) => this.requestOwnerApproval(slot, req, approvalSignal),
        })
      : undefined;
    if (!slot.workers && superMode) {
      slot.workers = new LocalCliWorkers({
        agentId: slot.agentId,
        rootSessionId: slot.sessionId,
        agentHome,
        getConfig: () => this.agents.get(slot.agentId) ?? cfg,
        getWorkerCatalog: () => this.workerCatalog,
        getActiveTurn: () => (current() && !slot.driver?.ended ? slot.activeTurn : undefined),
        ledger,
        onWorkChanged: sid => this.emit('session.work.changed', { sessionId: sid, rootSessionId: sid, agentId: slot.agentId }),
        onProductCall: (method, args, callId, signal) => this.invokeProductCall(slot, method, args, callId, signal),
        onThreadTerminated: event => this.emit('worker.thread.terminated', {
          agentId: slot.agentId, sessionId: slot.sessionId, ...event,
        }),
        onThreadConsumed: event => this.emit('worker.thread.consumed', {
          agentId: slot.agentId, sessionId: slot.sessionId, ...event,
        }),
        onWorkerCallback: (workerId, label, state, text, handedBack) => {
          const inputId = `worker:${workerId}:${Date.now()}`;
          ledger.enqueuePendingContext({
            inputId,
            sessionId: slot.sessionId,
            kind: 'worker_return',
            conversationId: slot.conversationId,
            payload: { worker_id: workerId, label, state, text },
            createdAt: this.nowMs(),
          });
          this.emit('session.work.changed', { sessionId: slot.sessionId, rootSessionId: slot.sessionId, agentId: slot.agentId });
          // A worker may finish during recovery. Keep its wake until the old main turn is settled.
          if (!slot.workers || !this.started || this.disabledAgents.has(slot.agentId)) return;
          if (this.recovering.has(slot.agentId) || (!slot.interrupting && (handedBack || slot.state !== 'running') && slot.state !== 'degraded_paused')) {
            const summary = handedBack
              ? `Worker "${label}" (${workerId}) returned its thread to you. Review the handback in <nano-runtime-context> and avoid repeating delivered replies.`
              : `Delegated worker "${label}" (${workerId}) finished with state=${state}. Review its output in <nano-runtime-context> and act or report to the owner as needed.`;
            const content = [{ type: 'text', text: summary }];
            slot.queuedInputs.push({
              inputId, text: summary, inputSource: 'worker_callback', route: 'unattended', interactive: false, isExternalEvent: false,
              source: { kind: 'system', actorId: slot.agentId, channel: 'worker', messageId: inputId },
              projectedContent: content, rawContent: content, stagedMedia: [],
            });
            if (!this.recovering.has(slot.agentId) && slot.state !== 'running') this.startQueuedTurn(slot);
          }
        },
        onPermission: (action, signal, workerMeta) =>
          this.handleCliNativePermission(slot, action.name, action.summary, signal, workerMeta),
        computer: this.options.computer,
        computerGate,
        surfaceLock: this.options.surfaceLock,
        executableOverrides: this.options.executableOverrides,
        resolveAcpLaunch: rt => this.resolveAcpLaunch(rt),
        redact: text => this.redaction.redactText(text),
        redactJson: value => this.redaction.redactJson(value).value,
        warmPool: this.workerWarmPool,
      });
    }

    if (!slot.gateway) {
      slot.gateway = new HostMcpGateway({
        agentId: slot.agentId,
        sessionId: slot.sessionId,
        mode: cfg.mode === 'global' ? 'global' : 'single_thread',
        personal: Boolean(cfg.personal),
        agentHome,
        workspace: cfg.workspace ?? process.cwd(),
        getActiveTurn: () => current() && !slot.driver?.ended ? slot.activeTurn : undefined,
        isToolAllowed: name => allowedSet.has(name) && !(name === 'delegate_worker' && this.recovering.get(slot.agentId)),
        requestHumanApproval: (req, signal) => this.requestOwnerApproval(slot, req, signal),
        onProductCall: (method, args, callId, signal) => this.invokeProductCall(slot, method, args, callId, signal),
        prepareInboxHandoff: async input => (await this.prepareHandoff(slot, input)).content,
        onToolTrace: trace => {
          if (!current() || !slot.activeTurn) return;
          onActivity();
          if (trace.phase === 'start') this.confirmTurnModelOutput(slot);
          const turnNum = slot.activeTurnNumber || 1;
          if (trace.phase === 'start') {
            ledger.appendEvent(
              slot.sessionId,
              turnNum,
              'tool/call',
              {
                turn: turnNum,
                callId: trace.callId,
                name: trace.tool,
                arguments: JSON.stringify(trace.args ?? {}),
              },
              this.nowMs(),
            );
          } else {
            ledger.appendEvent(
              slot.sessionId,
              turnNum,
              'tool/result',
              {
                turn: turnNum,
                message: {
                  toolCallId: trace.callId,
                  isError: Boolean(trace.isError),
                  content: Array.isArray(trace.content)
                    ? trace.content
                    : [{ type: 'text', text: String(trace.content ?? '') }],
                },
              },
              this.nowMs(),
            );
          }
          this.emit('session.work.changed', { sessionId: slot.sessionId, rootSessionId: slot.sessionId, agentId: slot.agentId });
        },
        computer: this.options.computer,
        computerGate,
        surfaceLock: this.options.surfaceLock,
        workers: superMode ? slot.workers : undefined,
        scheduler: this.options.hostScheduler ? this.options.hostScheduler.asBridge() : this.options.scheduler,
        credentials: this.options.credentials,
        dynamicMcp: this.options.dynamicMcp,
        onMemoryMaintenance: this.options.dreamingRunner
          ? async (action, signal, requestRef) => {
              const runner = this.options.dreamingRunner!;
              if (action === 'status') {
                return runner.status(slot.agentId, this.nowMs());
              }
              if (
                !requestRef
                || !slot.activeTurn
                || slot.activeTurn.isExternalEvent
                || resolveTurnRoute(slot.activeTurn) === 'unattended'
              ) {
                throw new Error('memory_maintenance run requires a current human or represented request.');
              }
              if (cfg.mode === 'global' && !slot.activeTurn.ownerRequestRefs.has(requestRef)) {
                return {
                  runId: `skip-${randomUUID().slice(0, 8)}`,
                  agentId: slot.agentId,
                  status: 'failed',
                  changedPaths: [],
                  repairTurnsUsed: 0,
                  reason: 'invalid_request_ref',
                };
              }
              return runner.run(slot.agentId, {
                sessionId: slot.sessionId, turn: slot.activeTurnNumber, requestRef, signal,
              });
            }
          : undefined,
        redaction: this.redaction,
      });
    }

    const cwd = cfg.workspace ?? process.cwd();
    mkdirSync(cwd, { recursive: true });
    for (const root of cfg.skillRoots ?? []) {
      if (root.source === 'agent' && root.path) {
        try { mkdirSync(root.path, { recursive: true }); } catch { /* Best-effort pre-create for Claude --add-dir. */ }
      }
    }
    const acpLaunch = this.resolveAcpLaunch(runtime);
    if (isCustomAcpWorkerRuntime(runtime) && !acpLaunch) {
      throw new Error(`Custom ACP main runtime "${runtime}" is not configured on this node.`);
    }
    slot.acpLaunchSignature = acpLaunch ? acpLaunchSignature(acpLaunch) : undefined;
    const runtimeDisplayName = this.displayNameForRuntime(runtime);
    const gateway = slot.gateway;
    const mcpEndpoints = await gateway.start();
    if (signal.aborted) {
      await gateway.close();
      signal.throwIfAborted();
    }
    const sessionHeader = ledger.getSession(slot.sessionId);
    const promptData = await buildCliMainSystemPrompt({
      config: cfg,
      runtime,
      runtimeDisplayName,
      agentHome,
      enabledTools,
      ownerRef: sessionHeader?.ownerRef ?? undefined,
      ownerId: sessionHeader?.ownerId || cfg.personal?.ownerId || undefined,
    });

    const launchDriver = async (cliSessionId?: string, retryDelaysOverride?: readonly number[]) =>
      openCliWorker({
        signal, onActivity,
        resumeRetryDelaysMs: retryDelaysOverride ?? this.options.resumeRetryDelaysMs,
        onBeforeResumeRetry: async () => {
          await this.reapTrackedPids(slot, cliSessionId, {
            excludePid: slot.process?.pid,
            signal,
          });
        },
        onSpawn: process => {
          if (typeof process.pid === 'number') {
            this.recordTrackedPid(slot, process.pid, cliSessionId, process);
          }
          if (slot.controller === controller) slot.process = process;
        },
        runtime,
        acpLaunch,
        redact: text => this.redaction.redactText(text),
        cwd,
        sessionId: cliSessionId,
        model: cfg.model || undefined,
        reasoningEffort: cfg.reasoningEffort,
        instructions: promptData.prompt,
        hostMcp: {
          server: 'nano-host',
          launch: mcpEndpoints.hostLaunch,
          tools: mcpEndpoints.hostTools,
          approveAll: true,
        },
        computer: mcpEndpoints.computerLaunch,
        addDirs: promptData.addDirs,
        disallowedTools: superMode ? ['Agent', 'Task'] : undefined,
        prohibitNativeSubagents: superMode,
        streamPartial: true,
        executableOverride: this.options.executableOverrides?.[runtime],
        onStreamDelta: (turnId, delta) => {
          if (!current() || !slot.activeTurn) return;
          if (delta) this.confirmTurnModelOutput(slot);
          const clean = this.redaction.redactText(delta);
          const attemptId = slot.activeTurnId ?? turnId;
          if (!slot.activeStreamStarted) {
            slot.activeStreamStarted = true;
            slot.activeStreamChunkIndex = 0;
            this.emit('session.stream', {
              sessionId: slot.sessionId,
              frame: { type: 'start', attemptId, turn: slot.activeTurnNumber || 1 },
            });
          }
          const idx = (slot.activeStreamChunkIndex ?? 0) + 1;
          slot.activeStreamChunkIndex = idx;
          this.emit('session.stream', {
            sessionId: slot.sessionId,
            frame: { type: 'chunk', attemptId, index: idx, chunk: { type: 'text-delta', text: clean } },
          });
        },
        onReasoningDelta: (turnId, delta) => {
          if (!current() || !slot.activeTurn) return;
          if (delta) this.confirmTurnModelOutput(slot);
          if (cfg.mode !== 'global') return;
          const clean = this.redaction.redactText(delta);
          if (!clean) return;
          const attemptId = slot.activeTurnId ?? turnId;
          if (!slot.activeStreamStarted) {
            slot.activeStreamStarted = true;
            slot.activeStreamChunkIndex = 0;
            this.emit('session.stream', {
              sessionId: slot.sessionId,
              frame: { type: 'start', attemptId, turn: slot.activeTurnNumber || 1 },
            });
          }
          const idx = (slot.activeStreamChunkIndex ?? 0) + 1;
          slot.activeStreamChunkIndex = idx;
          this.emit('session.stream', {
            sessionId: slot.sessionId,
            frame: { type: 'chunk', attemptId, index: idx, chunk: { type: 'reasoning-delta', text: clean } },
          });
        },
        onPermission: async (action, permissionSignal) => current() && slot.activeTurn
          ? this.handleCliNativePermission(slot, action.name, action.summary, permissionSignal)
          : { allow: false, reason: 'CLI turn no longer active.' },
        onReport: async (_id, text) => {
          if (!current() || !slot.activeTurn) return;
          ledger.appendEvent(
            slot.sessionId,
            slot.activeTurnNumber || 1,
            'system/notice',
            { text: this.redaction.redactText(text) },
            this.nowMs(),
          );
        },
        onDetail: async (_id, detail) => {
          if (!current() || !slot.activeTurn) return;
          const fact = detail.fact;
          const turnNum = slot.activeTurnNumber || 1;
          if (fact.type === 'tool_start') {
            this.confirmTurnModelOutput(slot);
            const p = fact.payload as { call_id?: string; tool_name?: string; arguments?: unknown };
            const toolName = String(p.tool_name ?? '');
            const callId = String(p.call_id ?? randomUUID());
            // Host MCP tools (`nano-host` / `nano-computer`), including Antigravity's `call_mcp_tool` wrapper,
            // are already traced authoritatively by `onToolTrace`.
            if (isHostMcpWrappedTool(toolName, p.arguments)) {
              if (!slot.skippedHostToolCallIds) slot.skippedHostToolCallIds = new Set();
              slot.skippedHostToolCallIds.add(callId);
              return;
            }
            const serializedArgs = typeof p.arguments === 'string'
              ? p.arguments
              : JSON.stringify(p.arguments ?? {});
            ledger.appendEvent(
              slot.sessionId,
              turnNum,
              'tool/call',
              { turn: turnNum, callId, name: toolName, native: true, arguments: this.redaction.redactText(serializedArgs) },
              this.nowMs(),
            );
            this.emit('session.work.changed', { sessionId: slot.sessionId, rootSessionId: slot.sessionId, agentId: slot.agentId });
          } else if (fact.type === 'tool_end') {
            const p = fact.payload;
            const toolName = String(p.tool_name ?? '');
            const callId = String(p.call_id ?? '');
            if (isHostMcpPrefixedTool(toolName) || (callId && slot.skippedHostToolCallIds?.delete(callId))) return;
            if (!callId) return;
            const rawOut = (p.presentation?.detail as { content?: unknown } | undefined)?.content;
            const changes = (p.arguments as { changes?: { path?: string }[] } | undefined)?.changes;
            const paths = toolName === 'fileChange' && Array.isArray(changes)
              ? changes.flatMap(change => typeof change?.path === 'string' ? [{ path: this.redaction.redactText(change.path) }] : [])
              : [];
            const outText = typeof rawOut === 'string'
              ? this.redaction.redactText(rawOut)
              : this.redaction.redactText(JSON.stringify(rawOut ?? ''));
            ledger.appendEvent(
              slot.sessionId,
              turnNum,
              'tool/result',
              {
                turn: turnNum,
                handoff_terminal: p.handoff_terminal,
                exit_code: p.exit_code,
                reason_code: p.reason_code,
                ...(paths.length ? { changes: paths } : {}),
                message: {
                  toolCallId: callId,
                  isError: Boolean(p.is_error),
                  content: [{ type: 'text', text: outText }],
                },
              },
              this.nowMs(),
            );
            this.emit('session.work.changed', { sessionId: slot.sessionId, rootSessionId: slot.sessionId, agentId: slot.agentId });
          } else if (fact.type === 'message') {
            const p = fact.payload as {
              message_id?: string;
              role?: string;
              text?: string;
              reasoning_content?: string;
            };
            if (p.role !== 'assistant') return;
            const safeText = typeof p.text === 'string' && p.text ? this.redaction.redactText(p.text) : '';
            const safeReasoning =
              typeof p.reasoning_content === 'string' && p.reasoning_content
                ? this.redaction.redactText(p.reasoning_content)
                : '';
            const content: { type: string; text: string }[] = [];
            if (safeReasoning) content.push({ type: 'reasoning', text: safeReasoning });
            if (safeText) content.push({ type: 'text', text: safeText });
            if (content.length === 0) return;
            this.confirmTurnModelOutput(slot);
            if (cfg.mode !== 'global') return;
            ledger.appendEvent(
              slot.sessionId,
              turnNum,
              'assistant/message',
              {
                turn: turnNum,
                message: {
                  id: typeof p.message_id === 'string' && p.message_id ? p.message_id : randomUUID(),
                  content,
                },
              },
              this.nowMs(),
            );
            if (safeText) slot.lastPersistedAssistantText = safeText;
            this.emit('session.work.changed', { sessionId: slot.sessionId, rootSessionId: slot.sessionId, agentId: slot.agentId });
          }
        },
        onEnd: async (_id, state, text, usage) => {
          if (current()) slot.activeTurnDone?.resolve({ state, text, usage });
        },
      });

    const launchWithLockRetry = async (cliSessionId?: string): Promise<CliDriver> => {
      const delays = this.options.resumeRetryDelaysMs ?? DEFAULT_CODEX_RESUME_RETRY_DELAYS_MS;
      let attempt = 0;
      for (;;) {
        try {
          return await launchDriver(cliSessionId, delays.slice(attempt));
        } catch (error) {
          const err = error instanceof Error ? error : new Error(String(error));
          const meta = err as {
            codexActiveWriterRetriesExhausted?: unknown;
            codexActiveWriterRetriesUsed?: unknown;
          };
          const exhausted = Boolean(meta.codexActiveWriterRetriesExhausted);
          if (
            signal.aborted
            || !cliSessionId
            || exhausted
            || !isCodexActiveWriterError(err.message)
          ) {
            throw err;
          }
          const used =
            typeof meta.codexActiveWriterRetriesUsed === 'number'
            && Number.isInteger(meta.codexActiveWriterRetriesUsed)
            && meta.codexActiveWriterRetriesUsed > 0
              ? meta.codexActiveWriterRetriesUsed
              : 0;
          attempt += used;
          if (attempt >= delays.length) {
            throw Object.assign(
              new Error(`Codex thread "${cliSessionId}" writer lock persisted after ${delays.length} retries: ${err.message}`),
              { code: 'cli_writer_lock', codexActiveWriterRetriesExhausted: true },
            );
          }
          const delayMs = delays[attempt]!;
          attempt += 1;
          await this.cleanupFailedLaunchProcess(slot, cliSessionId, signal);
          await sleepWithSignal(delayMs, signal);
        }
      }
    };

    try {
      slot.driver = await launchWithLockRetry(resumeCliSessionId);
      this.bindTrackedPidsToCliSession(slot, slot.driver.sessionId);
      ledger.updateCliSessionId(slot.sessionId, slot.driver.sessionId);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      // SessionRehydration: if CLI underlying session was lost/corrupted, create a fresh session and record transparent notice.
      if (
        !signal.aborted
        && resumeCliSessionId
        && !isCodexActiveWriterError(msg)
        && isCliSessionLostError(msg)
        && !slot.retryingRehydrate
      ) {
        slot.retryingRehydrate = true;
        try {
          await this.cleanupFailedLaunchProcess(slot, resumeCliSessionId, signal);
          slot.driver = await launchDriver(undefined);
          this.bindTrackedPidsToCliSession(slot, slot.driver.sessionId);
          ledger.updateCliSessionId(slot.sessionId, slot.driver.sessionId);
          slot.rehydrated = 'lost';
        } finally {
          slot.retryingRehydrate = false;
        }
      } else {
        throw error;
      }
    }
  }

  private async handleCliNativePermission(
    slot: LiveSessionSlot,
    toolName: string,
    summary: Record<string, unknown>,
    signal: AbortSignal,
    workerMeta?: { workerId: string; label: string; runtime: string; runtimeDisplayName?: string },
  ): Promise<{ allow: boolean; reason: string; report?: boolean }> {
    const cfg = this.agents.get(slot.agentId);
    if (cfg?.mode === 'global' && cfg.executionMode !== 'native' && isNativeSubagentToolName(toolName)) {
      return {
        allow: false,
        reason: 'Native subagents are disabled for Crewden main agents. Use `delegate_worker` instead.',
        report: true,
      };
    }
    const turn = slot.activeTurn;
    if (turn?.isExternalEvent) {
      return {
        allow: false,
        reason: 'Escalated CLI permission requests are fail-closed during external_event turns.',
        report: true,
      };
    }
    const route = resolveTurnRoute(turn);
    if (route === 'return_to_agent') {
      return {
        allow: false,
        reason: `Escalated CLI permission for "${toolName}" requires direct confirmation from the represented user in person.`,
        report: true,
      };
    }
    if (route !== 'interactive') {
      const allow = turn?.unattendedFallback === 'allow';
      return {
        allow,
        reason: allow ? 'Allowed by unattendedFallback policy.' : 'Denied during unattended turn.',
        report: !allow,
      };
    }
    const actionKind = typeof summary.kind === 'string' && summary.kind.trim() ? summary.kind.trim() : undefined;
    const actionTitle = typeof summary.title === 'string' && summary.title.trim() ? summary.title.trim() : undefined;
    const nestedInput =
      summary.input && typeof summary.input === 'object' && !Array.isArray(summary.input)
        ? (summary.input as Record<string, unknown>)
        : summary;
    const rawLocations = Array.isArray(summary.locations)
      ? summary.locations.filter((loc): loc is string => typeof loc === 'string' && loc.trim().length > 0)
      : [];
    const normalizedKind = actionKind?.toLowerCase();
    const normalizedTool = toolName.trim().toLowerCase();
    const isFileOriented =
      rawLocations.length > 0 ||
      (normalizedKind !== 'execute' &&
        normalizedKind !== 'fetch' &&
        !['computer_use', 'send_message', 'web_fetch', 'web_search', 'bash', 'run_command'].includes(normalizedTool));
    const candidatePath = isFileOriented
      ? rawLocations[0] ??
        [nestedInput.Path, nestedInput.path, nestedInput.file_path, nestedInput.filePath, nestedInput.target_file]
          .find((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : undefined;
    const locations = rawLocations.length > 0 ? rawLocations : (candidatePath ? [candidatePath] : undefined);
    const explicitReason =
      typeof nestedInput.reason === 'string' && nestedInput.reason.trim() ? nestedInput.reason.trim() : undefined;
    const presentation = presentPermissionRequest(
      {
        tool_name: toolName,
        tool_input: summary,
        action_kind: actionKind,
        action_title: actionTitle,
        locations,
        ...(explicitReason ? { request_reason: explicitReason } : {}),
      },
      'zh',
    );
    const readableSummary = presentation.target
      ? `${presentation.title}：${presentation.target}`
      : presentation.title;
    const rawDecision = await this.requestOwnerApproval(
      slot,
      {
        toolName,
        summary: readableSummary,
        input: summary,
        ...(actionKind ? { actionKind } : {}),
        ...(actionTitle ? { actionTitle } : {}),
        ...(locations?.length ? { locations } : {}),
        ...(explicitReason ? { requestReason: explicitReason } : {}),
        ...(workerMeta ? { worker: workerMeta } : {}),
      },
      signal,
    );
    const { outcome, reason: userReason } = normalizeHostApprovalDecision(rawDecision);
    if (outcome === 'allowed-once') {
      return { allow: true, reason: 'Approved by owner.', report: false };
    }
    if (outcome === 'timed-out') {
      return {
        allow: false,
        reason: 'Owner approval timed out; the action was not executed.',
        report: true,
      };
    }
    return {
      allow: false,
      reason: userReason ? `Rejected by owner: ${userReason}` : 'Rejected by owner.',
      report: true,
    };
  }

  private async requestOwnerApproval(
    slot: LiveSessionSlot,
    req: HostApprovalRequest,
    signal: AbortSignal,
  ): Promise<HostApprovalDecision> {
    if (signal.aborted) return { outcome: 'rejected' };
    const cfg = this.agents.get(slot.agentId);
    const timeoutSec = Math.max(1, cfg?.approval?.askTimeoutSec ?? approvalDefaults.askTimeoutSec);
    const expiresAt = this.nowMs() + timeoutSec * 1000;
    const requestId = `cli_appr_${randomUUID()}`;
    return new Promise<HostApprovalDecision>(resolveDecision => {
      const finishAbort = () => {
        const entry = this.pendingApprovals.get(requestId);
        if (!entry) return;
        this.pendingApprovals.delete(requestId);
        if (entry.timer) clearTimeout(entry.timer);
        resolveDecision({ outcome: 'rejected' });
        this.emit('approval.resolved', {
          requestId, agentId: slot.agentId, sessionId: slot.sessionId, outcome: 'cancelled',
        });
      };
      const timer = setTimeout(() => {
        if (!this.pendingApprovals.delete(requestId)) return;
        signal.removeEventListener('abort', finishAbort);
        const timeoutReason = 'Owner approval timed out; the action was not executed.';
        resolveDecision({ outcome: 'timed-out', reason: timeoutReason });
        this.emit('approval.resolved', {
          requestId,
          agentId: slot.agentId,
          sessionId: slot.sessionId,
          decision: 'timed_out',
          outcome: 'timed_out',
          reason: timeoutReason,
        });
      }, Math.max(0, timeoutSec * 1000));
      timer.unref?.();
      signal.addEventListener('abort', finishAbort, { once: true });
      this.pendingApprovals.set(requestId, {
        requestId,
        agentId: slot.agentId,
        sessionId: slot.sessionId,
        timer,
        resolve: decision => {
          clearTimeout(timer);
          signal.removeEventListener('abort', finishAbort);
          resolveDecision(decision);
        },
      });
      const isGlobal = cfg?.mode === 'global';
      const runtimeDisplayName = this.displayNameForRuntime(this.runtimeOf(slot.agentId));
      const callId = `cli_call_${randomUUID().slice(0, 8)}`;
      const cleanSummary = this.redaction.redactText(req.summary);
      const cleanInput = this.redaction.redactJson(req.input).value as typeof req.input;
      const cleanActionTitle = req.actionTitle ? this.redaction.redactText(req.actionTitle) : undefined;
      const cleanRequestReason = req.requestReason ? this.redaction.redactText(req.requestReason) : undefined;
      const cleanLocations = req.locations?.map(loc => this.redaction.redactText(loc));
      slot.lastActivityAt = this.nowMs();
      this.emit('approval.request', {
        requestId,
        callId,
        agentId: slot.agentId,
        sessionId: slot.sessionId,
        toolName: req.toolName,
        reason: cleanSummary,
        summary: cleanSummary,
        toolInput: { arguments: cleanInput },
        input: cleanInput,
        expiresAt,
        ...(req.actionKind ? { actionKind: req.actionKind } : {}),
        ...(cleanActionTitle ? { actionTitle: cleanActionTitle } : {}),
        ...(cleanLocations?.length ? { locations: cleanLocations } : {}),
        ...(req.reasonCode ? { reasonCode: req.reasonCode } : {}),
        ...(cleanRequestReason ? { requestReason: cleanRequestReason } : {}),
        ...(req.worker ? { worker: req.worker } : isGlobal ? { isMainAgent: true } : {}),
        ...(runtimeDisplayName ? { runtimeDisplayName } : {}),
      });
    });
  }

  private async invokeProductCall(
    slot: LiveSessionSlot,
    method: ProductCallMethod,
    args: Record<string, unknown>,
    callId: string,
    signal: AbortSignal,
  ): Promise<unknown> {
    signal.throwIfAborted();
    const handler = this.reverseHandlers.get('product.call');
    if (!handler) {
      throw new Error(`Reverse product.call handler is not registered for method ${method}`);
    }
    const cfg = this.agents.get(slot.agentId)!;
    const sessionHeader = this.ledgerFor(slot.agentId).getSession(slot.sessionId);
    const operationId = `${slot.sessionId}:${callId}`;
    return handler({
      method,
      args,
      operationId,
      callId,
      sessionId: slot.sessionId,
      rootSessionId: slot.sessionId,
      agentId: slot.agentId,
      ownerId: cfg.personal?.ownerId ?? sessionHeader?.ownerId ?? '',
    });
  }

  private async interruptTurn(params:Record<string,unknown>) {
    const slot=this.sessions.get(String(params.sessionId));
    if (!slot || slot.agentId!==params.agentId || this.disabledAgents.has(slot.agentId) ||
        this.agents.get(slot.agentId)?.mode!=='global' || this.recovering.has(slot.agentId) ||
        !params.operationId || !params.nodeEpoch || !params.lifecycle_revision || !params.ownerId ||
        this.ledgerFor(slot.agentId).getSession(slot.sessionId)?.ownerId!==params.ownerId) return {status:'stale'};
    if (slot.state!=='running' || !slot.activeTurn) return {status:'ended'};
    if (String(slot.activeTurnNumber)!==params.turnId || slot.interrupting) return {status:'stale'};
    const {driver,controller,activeTurn,activeTurnId,activeTurnDone,activeTurnPromise}=slot;
    if (!driver || driver.ended || !activeTurnDone || !activeTurnPromise || !slot.activeTurnPromptSent)
      return {status:'unavailable'};
    // Capture the driver generation before requesting stop. Never detach a replacement after an await.
    slot.interrupting=true;
    try {
      await acknowledged(driver.stop(),'CLI turn cancellation',1000).catch(()=>{});
      if (slot.driver!==driver || slot.controller!==controller || slot.activeTurn!==activeTurn) return {status:'pending'};
      const closing=this.detachDriver(slot);
      activeTurnDone.resolve({state:'interrupted',text:'Owner interrupted this turn'});
      await Promise.all([closing,activeTurnPromise]);
      const run=this.ledgerFor(slot.agentId).listModelRuns(slot.sessionId).find(r=>r.id===activeTurnId);
      const end=run?.terminal;
      return {status:end && typeof end==='object' && 'kind' in end && end.kind==='cancelled'?'interrupted':'pending'};
    } finally {
      slot.interrupting=false;
      if (!slot.activeTurn && !this.hasOwnedRuntime(slot) && !this.recovering.has(slot.agentId)) {
        slot.state='hibernated';
        this.startQueuedTurn(slot);
      }
    }
  }

  private async handleSessionCancel(params: Record<string, unknown>): Promise<{ stopped: true; wasRunning: boolean }> {
    const slot = this.sessions.get(String(params.sessionId));
    if (!slot) return { stopped: true, wasRunning: false };
    const wasRunning = slot.state === 'running';
    if (params.expectedTurnId!==undefined && (!wasRunning || !slot.activeTurn || slot.interrupting ||
        params.expectedTurnId!==String(slot.activeTurnNumber))) return {stopped:true,wasRunning:false};
    this.ledgerFor(slot.agentId).withdrawQueuedInbox(slot.sessionId);
    slot.queuedInputs.length = 0;
    if (wasRunning) await this.interruptMain(slot);
    return { stopped: true, wasRunning };
  }

  private async handleSessionCommand(params: Record<string, unknown>): Promise<{ text: string; success: boolean }> {
    const slot = this.sessionSlotFor(String(params.sessionId));
    const runtime = this.runtimeOf(slot.agentId);
    const runtimeDisplayName = this.displayNameForRuntime(runtime);
    const runtimeLabel = runtimeDisplayName ? `${runtimeDisplayName} (${runtime})` : runtime;
    const action = String(params.action ?? '');
    const argument = typeof params.argument === 'string' ? params.argument.trim() : '';

    if (action === 'compact') {
      return {
        success: false,
        text: `当前主运行引擎为外部引擎 (${runtimeLabel})，上下文由该引擎原生管理，暂不支持 Crewden 内置 /compact。`,
      };
    }
    if (action === 'workflows') {
      return {
        success: false,
        text: `当前主运行引擎为外部引擎 (${runtimeLabel})，不支持 DSH Workflow 能力。`,
      };
    }
    if (action === 'effort') {
      const cfg = this.agents.get(slot.agentId)!;
      if (argument) {
        cfg.reasoningEffort = argument === 'default' || argument === 'clear' ? undefined : argument;
        const ledger = this.ledgerFor(slot.agentId);
        ledger.updateModelAndEffort(slot.sessionId, undefined, cfg.reasoningEffort ?? null);
        ledger.setConfigDirty(slot.sessionId, true);
        if (slot.state === 'idle_warm') await this.hibernateSession(slot);
        return { success: true, text: `推理强度已更新为：${cfg.reasoningEffort ?? '跟随引擎默认'}（下次对话生效）。` };
      }
      return { success: true, text: `当前推理强度：${cfg.reasoningEffort ?? '跟随引擎默认'}` };
    }
    if (action === 'config') {
      const cfg = this.agents.get(slot.agentId)!;
      return {
        success: true,
        text: [
          `主运行引擎: ${runtimeLabel}`,
          `模型: ${cfg.model || '跟随引擎默认'}`,
          `推理强度: ${cfg.reasoningEffort ?? '跟随引擎默认'}`,
          `工作模式: ${cfg.mode ?? 'single_thread'}`,
          `会话状态: ${slot.state}`,
        ].join('\n'),
      };
    }
    return { success: false, text: `Unsupported command action: ${action}` };
  }

  private handleSessionObserve(params: Record<string, unknown>): Record<string, unknown> {
    const sid = String(params.sessionId);
    const afterSeq = typeof params.afterSeq === 'number' ? params.afterSeq : -1;
    const slot = this.sessions.get(sid);
    if (!slot) {
      return {
        status: 'idle',
        events: [],
        durable: true,
        throughSeq: afterSeq,
        modelRuns: [],
        modelVersion: '0:0',
        approvals: [],
      };
    }
    const ledger = this.ledgerFor(slot.agentId);
    const { events, throughSeq } = ledger.readEvents(sid, afterSeq);
    return {
      status: slot.state === 'running' ? 'running' : 'idle',
      events,
      durable: true,
      throughSeq,
      modelRuns: ledger.listModelRuns(sid),
      modelVersion: ledger.modelVersion(sid),
      approvals: [],
    };
  }

  private clearIdleTimer(slot: LiveSessionSlot): void {
    if (slot.idleTimer) {
      clearTimeout(slot.idleTimer);
      slot.idleTimer = undefined;
    }
  }

  private trackedPidKey(agentId: string, cliSessionId: string): string {
    return `${agentId}\0${cliSessionId}`;
  }

  private isTrackedProcessExited(pid: number, proc?: CliProcess): boolean {
    // Trust the CliProcess handle when it already observed OS exit so a recycled OS PID
    // belonging to an unrelated process is never probed or signaled.
    if (proc?.exited) return true;
    return (this.options.isProcessExited ?? isProcessExited)(pid);
  }

  private recordTrackedPid(slot: LiveSessionSlot, pid: number, cliSessionId?: string, proc?: CliProcess): void {
    if (!Number.isInteger(pid) || pid <= 1) return;
    if (proc?.exited) return;
    slot.trackedPids.set(pid, proc);
    const effectiveSessionId = cliSessionId ?? slot.trackedCliSessionId;
    if (effectiveSessionId) {
      slot.trackedCliSessionId = effectiveSessionId;
      const key = this.trackedPidKey(slot.agentId, effectiveSessionId);
      let map = this.trackedSessionPids.get(key);
      if (!map) {
        map = new Map();
        this.trackedSessionPids.set(key, map);
      }
      map.set(pid, proc);
    }
  }

  private bindTrackedPidsToCliSession(slot: LiveSessionSlot, cliSessionId?: string): void {
    if (!cliSessionId) return;
    slot.trackedCliSessionId = cliSessionId;
    const key = this.trackedPidKey(slot.agentId, cliSessionId);
    let map = this.trackedSessionPids.get(key);
    for (const [pid, proc] of slot.trackedPids) {
      if (this.isTrackedProcessExited(pid, proc)) {
        slot.trackedPids.delete(pid);
        continue;
      }
      if (!map) {
        map = new Map();
        this.trackedSessionPids.set(key, map);
      }
      map.set(pid, proc);
    }
  }

  private collectTrackedPids(
    slot: LiveSessionSlot,
    cliSessionId?: string,
    excludePid?: number,
  ): Map<number, CliProcess | undefined> {
    const pids = new Map<number, CliProcess | undefined>();
    const addEntry = (pid: number, proc?: CliProcess) => {
      if (!Number.isInteger(pid) || pid <= 1) return;
      if (proc?.exited) {
        this.pruneExitedTrackedPid(slot, pid, cliSessionId);
        return;
      }
      const existing = pids.get(pid);
      if (!existing && proc) pids.set(pid, proc);
      else if (!pids.has(pid)) pids.set(pid, proc);
    };
    for (const [pid, proc] of slot.trackedPids) addEntry(pid, proc);
    for (const candidate of [slot.process, slot.retiring?.process]) {
      if (!candidate) continue;
      const candidatePid = candidate.pid;
      if (typeof candidatePid === 'number' && Number.isInteger(candidatePid) && candidatePid > 1) {
        if (candidate.exited) {
          this.pruneExitedTrackedPid(slot, candidatePid, cliSessionId);
        } else {
          addEntry(candidatePid, candidate);
        }
      }
    }
    for (const sid of new Set([cliSessionId, slot.trackedCliSessionId].filter((v): v is string => Boolean(v)))) {
      const map = this.trackedSessionPids.get(this.trackedPidKey(slot.agentId, sid));
      if (map) {
        for (const [pid, proc] of map) addEntry(pid, proc);
      }
    }
    if (excludePid !== undefined) pids.delete(excludePid);
    return pids;
  }

  private pruneExitedTrackedPid(slot: LiveSessionSlot, pid: number, cliSessionId?: string): void {
    slot.trackedPids.delete(pid);
    for (const sid of new Set([cliSessionId, slot.trackedCliSessionId].filter((v): v is string => Boolean(v)))) {
      const key = this.trackedPidKey(slot.agentId, sid);
      const map = this.trackedSessionPids.get(key);
      if (map) {
        map.delete(pid);
        if (map.size === 0) this.trackedSessionPids.delete(key);
      }
    }
  }

  private hasLiveTrackedPid(slot: LiveSessionSlot, cliSessionId?: string): boolean {
    for (const [pid, proc] of this.collectTrackedPids(slot, cliSessionId)) {
      if (!this.isTrackedProcessExited(pid, proc)) return true;
      this.pruneExitedTrackedPid(slot, pid, cliSessionId);
    }
    return false;
  }

  private async waitForPidExit(
    pid: number,
    proc: CliProcess | undefined,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (this.isTrackedProcessExited(pid, proc)) return true;
    const deadline = Date.now() + Math.max(0, timeoutMs);
    while (Date.now() < deadline) {
      if (signal?.aborted) return this.isTrackedProcessExited(pid, proc);
      await sleepWithSignal(25, signal).catch(() => {});
      if (this.isTrackedProcessExited(pid, proc)) return true;
    }
    return this.isTrackedProcessExited(pid, proc);
  }

  private async reapTrackedPids(
    slot: LiveSessionSlot,
    cliSessionId?: string,
    options?: { excludePid?: number; signal?: AbortSignal },
  ): Promise<void> {
    const pids = this.collectTrackedPids(slot, cliSessionId, options?.excludePid);
    const livePids: Array<[number, CliProcess | undefined]> = [];
    for (const [pid, proc] of pids) {
      if (this.isTrackedProcessExited(pid, proc)) {
        this.pruneExitedTrackedPid(slot, pid, cliSessionId);
      } else {
        livePids.push([pid, proc]);
      }
    }
    if (livePids.length === 0) return;

    const terminateTree = this.options.terminateTree ?? terminateRuntimeTree;
    const waitMs = this.options.pidExitWaitMs ?? 2_000;
    const stillAlive: number[] = [];

    for (const [pid, proc] of livePids) {
      if (this.isTrackedProcessExited(pid, proc)) {
        this.pruneExitedTrackedPid(slot, pid, cliSessionId);
        continue;
      }
      try {
        await terminateTree(pid);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH' && !this.isTrackedProcessExited(pid, proc)) {
          // Best-effort direct SIGKILL fallback on real POSIX hosts only (never when terminateTree is injected).
          if (!this.options.terminateTree && process.platform !== 'win32' && pid > 1) {
            try { process.kill(-pid, 'SIGKILL'); } catch { /* ignore */ }
            try { process.kill(pid, 'SIGKILL'); } catch { /* ignore */ }
          }
        }
      }
      const exited = await this.waitForPidExit(pid, proc, waitMs, options?.signal);
      if (exited) {
        this.pruneExitedTrackedPid(slot, pid, cliSessionId);
      } else {
        stillAlive.push(pid);
      }
    }

    if (stillAlive.length > 0) {
      throw Object.assign(
        new Error(`Prior CLI process(es) [${stillAlive.join(', ')}] for session ${slot.sessionId} did not exit after SIGKILL escalation`),
        { code: 'cli_writer_lock' },
      );
    }
  }

  private async cleanupFailedLaunchProcess(
    slot: LiveSessionSlot,
    cliSessionId: string | undefined,
    signal?: AbortSignal,
  ): Promise<void> {
    const failedProc = slot.process;
    slot.process = undefined;
    if (failedProc && !failedProc.exited) {
      await failedProc.close().catch(() => {});
    }
    await this.reapTrackedPids(slot, cliSessionId, { signal });
  }

  private hasOwnedRuntime(slot: LiveSessionSlot): boolean {
    return Boolean(
      slot.driver
      || slot.process
      || slot.gateway
      || slot.controller
      || slot.retiring
      || slot.closing
      || this.hasLiveTrackedPid(slot),
    );
  }

  private markHibernatedIfDetached(slot: LiveSessionSlot): void {
    if (slot.state !== 'running' && slot.state !== 'degraded_paused' && !this.hasOwnedRuntime(slot)) {
      slot.state = 'hibernated';
    }
  }

  private scheduleIdleHibernation(slot: LiveSessionSlot): void {
    this.clearIdleTimer(slot);
    if (this.idleTimeoutMs <= 0) return;
    slot.idleTimer = setTimeout(() => {
      void this.hibernateSession(slot).catch(error => {
        console.warn(`[CliMainRuntime] Idle hibernation failed for session ${slot.sessionId}:`, error);
      });
    }, this.idleTimeoutMs);
    slot.idleTimer.unref();
  }

  private detachDriver(slot: LiveSessionSlot): Promise<void> {
    if (slot.closing) return slot.closing;
    const existing = slot.retiring;
    const hasActive = Boolean(
      slot.driver || slot.process || slot.gateway || slot.controller || this.hasLiveTrackedPid(slot),
    );
    if (!hasActive && !existing) {
      slot.acpLaunchSignature = undefined;
      slot.skippedHostToolCallIds?.clear();
      return Promise.resolve();
    }

    // Revoke the old callback generation immediately before waiting for subprocess/gateway teardown.
    slot.controller?.abort();
    existing?.controller?.abort();

    const retiring: RetiringSessionResources = {
      driver: slot.driver ?? existing?.driver,
      process: slot.process ?? existing?.process,
      gateway: slot.gateway ?? existing?.gateway,
      controller: slot.controller ?? existing?.controller,
    };

    slot.process = undefined;
    slot.driver = undefined;
    slot.acpLaunchSignature = undefined;
    slot.gateway = undefined;
    slot.controller = undefined;
    slot.skippedHostToolCallIds?.clear();
    slot.retiring = retiring;

    const closing: Promise<void> = (async () => {
      let runtimeError: unknown;
      let gatewayError: unknown;

      const closeRuntime = retiring.driver
        ? Promise.resolve()
            .then(() => retiring.driver!.close())
            .then(
              () => {
                retiring.driver = undefined;
                retiring.process = undefined;
              },
              error => {
                runtimeError = error;
              },
            )
        : retiring.process
          ? Promise.resolve()
              .then(() => retiring.process!.close())
              .then(
                () => {
                  retiring.process = undefined;
                },
                error => {
                  runtimeError = error;
                },
              )
          : Promise.resolve();

      const closeGateway = retiring.gateway
        ? Promise.resolve()
            .then(() => retiring.gateway!.close())
            .then(
              () => {
                retiring.gateway = undefined;
              },
              error => {
                gatewayError = error;
              },
            )
        : Promise.resolve();

      await Promise.all([closeRuntime, closeGateway]);

      // Escalate tracked OS PIDs via SIGKILL if graceful close timed out or resolved before OS exit.
      if (this.hasLiveTrackedPid(slot)) {
        try {
          await this.reapTrackedPids(slot, slot.trackedCliSessionId);
        } catch (reapError) {
          if (runtimeError && reapError instanceof Error && !('cause' in reapError)) {
            (reapError as Error & { cause?: unknown }).cause = runtimeError;
          }
          // Preserve cli_writer_lock from forced-reap failure over an earlier untyped close timeout.
          runtimeError = reapError;
        }
        if (!this.hasLiveTrackedPid(slot)) {
          try {
            // Re-run close once after forced kill so CliProcess/driver finishes cleanup cleanly.
            if (retiring.driver) {
              await retiring.driver.close();
              retiring.driver = undefined;
              retiring.process = undefined;
              runtimeError = undefined;
            } else if (retiring.process) {
              await retiring.process.close();
              retiring.process = undefined;
              runtimeError = undefined;
            }
          } catch (closeRetryError) {
            runtimeError ??= closeRetryError;
          }
        }
      }

      if (!retiring.driver && !retiring.process && !retiring.gateway && !this.hasLiveTrackedPid(slot)) {
        retiring.controller = undefined;
        retiring.error = undefined;
        if (slot.retiring === retiring) {
          slot.retiring = undefined;
        }
        return;
      }

      const failure = runtimeError ?? gatewayError ?? new Error('Failed to confirm CLI runtime teardown');
      retiring.error = failure;
      throw failure;
    })().finally(() => {
      if (slot.closing === closing) {
        slot.closing = undefined;
      }
    });
    void closing.catch(() => {});
    slot.closing = closing;
    return closing;
  }

  private async interruptMain(slot: LiveSessionSlot): Promise<void> {
    this.clearIdleTimer(slot);
    slot.interrupting = true;
    try {
      if (slot.activeTurn && slot.driver) {
        await acknowledged(slot.driver.stop(), 'CLI cancellation', 1000).catch(() => {});
      }
      const closing = this.detachDriver(slot);
      slot.activeTurnDone?.resolve({ state: 'interrupted', text: 'CLI turn interrupted' });
      const teardown = Promise.all([closing, slot.activeTurnPromise]);
      void teardown.catch(() => {});
      await acknowledged(teardown, 'CLI recovery', 6000);
      if (!this.hasOwnedRuntime(slot)) {
        slot.state = 'hibernated';
      }
    } finally {
      slot.interrupting = false;
    }
  }

  /** Hibernate an idle warm CLI process while preserving `cliSessionId` on disk for seamless resume. */
  async hibernateSession(slot: LiveSessionSlot): Promise<void> {
    this.clearIdleTimer(slot);
    if (slot.state === 'running') return;
    await Promise.all([
      this.detachDriver(slot),
      slot.workers?.closeIdle().catch(() => {}),
    ]);
    // Only mark hibernated after teardown is confirmed and no active or retiring runtime owns the slot.
    this.markHibernatedIfDetached(slot);
    const ledger = this.ledgers.get(slot.agentId);
    if (ledger && !slot.activeTurn) {
      const staging = new InboxMediaStaging(this.agentHomeFor(slot.agentId));
      staging.cleanup(ledger.referencedPendingPaths(), this.nowMs());
    }
  }

  private async closeSessionSlot(slot: LiveSessionSlot): Promise<void> {
    slot.queuedInputs.length = 0;
    await this.interruptMain(slot);
    if (slot.workers) {
      const w = slot.workers;
      slot.workers = undefined;
      await w.closeAll().catch(() => {});
    }
  }

  /** Project bounded host-verified evidence from `HostEventLedger` and `ROLE.md` for node-level LLM Gate reviews.
   *
   * Args:
   *   agentId: External CLI agent under review.
   *   sessionId: Optional session ID to read; falls back to the active session for `agentId`.
   * Returns:
   *   Bounded history rows, authentic retained human/owner instructions, and ROLE.md content.
   */
  async collectGuardrailContext(agentId: string, sessionId?: string): Promise<{
    agentHome: string;
    workspace: string;
    roleAgreement?: string;
    historyRows: Record<string, unknown>[];
    retainedInstructions: Array<{ source: string; text: string }>;
    retainedIncomplete: boolean;
  }> {
    const cfg = this.agents.get(agentId);
    const agentHome = this.agentHomeFor(agentId);
    const workspace = cfg?.workspace ?? process.cwd();
    const role = await roleDocument(this.docFs, agentHome).catch(() => ({ content: '' }));
    const roleAgreement = 'content' in role && role.content.trim() ? role.content.trim() : undefined;

    const targetSessionId =
      sessionId ||
      [...this.sessions.values()].find(s => s.agentId === agentId)?.sessionId;
    const historyRows: Record<string, unknown>[] = [];
    const retainedInstructions: Array<{ source: string; text: string }> = [];
    let retainedIncomplete = false;

    if (!targetSessionId) {
      return { agentHome, workspace, roleAgreement, historyRows, retainedInstructions, retainedIncomplete };
    }

    const ledger = this.ledgerFor(agentId);
    const head = ledger.headSeq(targetSessionId);
    const maxEvents = 200;
    const afterSeq = head > maxEvents ? head - maxEvents : -1;
    if (afterSeq >= 0) retainedIncomplete = true;
    const { events } = ledger.readEvents(targetSessionId, afterSeq, maxEvents);

    const callNameById = new Map<string, string>();
    const extractText = (content: unknown): string => {
      if (typeof content === 'string') return content;
      if (!Array.isArray(content)) return '';
      return content
        .map(part => {
          if (!part || typeof part !== 'object') return '';
          const rec = part as Record<string, unknown>;
          if (rec.type === 'text' && typeof rec.text === 'string') return rec.text;
          if (rec.type === 'image') return `[image:${String(rec.name ?? rec.mediaType ?? 'attachment')}]`;
          return '';
        })
        .filter(Boolean)
        .join('\n');
    };

    const isPersonal = Boolean(cfg?.personal);
    for (const event of events) {
      const data = event.data as Record<string, unknown>;
      if (event.type === 'user/message') {
        const msg = (data.message && typeof data.message === 'object' ? data.message : data) as Record<string, unknown>;
        const text = extractText(msg.content);
        if (!text.trim()) continue;
        const src = (msg.source && typeof msg.source === 'object' ? msg.source : {}) as Record<string, unknown>;
        const kind = typeof src.kind === 'string' ? src.kind : 'system';
        const origin = {
          kind,
          ...(typeof src.actorId === 'string' ? { actorId: src.actorId } : {}),
          ...(typeof src.channel === 'string' ? { channel: src.channel } : {}),
          ...(typeof src.messageId === 'string' ? { messageId: src.messageId } : {}),
        };
        historyRows.push({ user: text, origin });
        if (kind === 'human' || (!isPersonal && kind === 'represented')) {
          retainedInstructions.push({
            source: `${typeof src.channel === 'string' ? src.channel : 'user'}:${typeof src.messageId === 'string' ? src.messageId : event.seq}`,
            text,
          });
        }
      } else if (event.type === 'assistant/message') {
        const msg = (data.message && typeof data.message === 'object' ? data.message : data) as Record<string, unknown>;
        const text = extractText(msg.content);
        if (text.trim()) historyRows.push({ assistant: text });
      } else if (event.type === 'tool/call') {
        const callId = typeof data.callId === 'string' ? data.callId : '';
        const name = typeof data.name === 'string' ? data.name : '';
        if (callId && name) callNameById.set(callId, name);
        historyRows.push({
          tool_call: {
            callId,
            name,
            arguments: data.arguments,
          },
        });
      } else if (event.type === 'tool/result') {
        const msg = (data.message && typeof data.message === 'object' ? data.message : data) as Record<string, unknown>;
        const toolCallId = typeof msg.toolCallId === 'string' ? msg.toolCallId : '';
        const toolName = callNameById.get(toolCallId);
        const text = extractText(msg.content);
        if (!text.trim()) continue;
        let parsed: Record<string, unknown> | undefined;
        if (toolName && ['inbox', 'read_messages', 'conversations', 'search_messages'].includes(toolName)) {
          try {
            const candidate = JSON.parse(text) as unknown;
            if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
              parsed = candidate as Record<string, unknown>;
            }
          } catch {
            // Fall through to plain tool_result
          }
        }
        if (parsed && toolName) {
          const resultKey = `${toolName}_result`;
          historyRows.push({ [resultKey]: parsed });
          // Extract authentic participant owner/human messages from host inbox reads into retainedInstructions.
          // InboxStore only emits `delivery` for personal agents; non-personal Global agents receive all
          // inbox messages without a `delivery` field, so gate `delivery === 'participant'` only for PA.
          const delivery = typeof parsed.delivery === 'string' ? parsed.delivery : undefined;
          const messages = Array.isArray(parsed.messages) ? (parsed.messages as Record<string, unknown>[]) : [];
          if (toolName === 'inbox' && (!isPersonal || delivery === 'participant')) {
            for (const m of messages) {
              const sender = m.sender && typeof m.sender === 'object' ? (m.sender as Record<string, unknown>) : undefined;
              const isOwner = sender?.is_owner === true;
              const isHuman = (sender?.type ?? sender?.kind) === 'user' || Boolean(sender?.represents);
              if ((isPersonal && isOwner) || (!isPersonal && isHuman)) {
                const body = extractText(m.content);
                if (body.trim()) {
                  retainedInstructions.push({
                    source: `inbox:${String(parsed.target ?? '')}:${String(m.id ?? '')}`,
                    text: body,
                  });
                }
              }
            }
          }
        } else {
          historyRows.push({ tool_result: text, ...(toolCallId ? { toolCallId } : {}) });
        }
      }
    }

    return {
      agentHome,
      workspace,
      roleAgreement,
      historyRows,
      retainedInstructions,
      retainedIncomplete,
    };
  }
}

function isHostMcpPrefixedTool(toolName: string): boolean {
  const lower = toolName.toLowerCase();
  return (
    lower.startsWith('mcp__nano-host__')
    || lower.startsWith('mcp_nano-host_')
    || lower.startsWith('nano-host.')
    || lower.startsWith('nano-host/')
    || lower.startsWith('nano-host:')
    || lower.startsWith('mcp__nano-computer__')
    || lower.startsWith('mcp_nano-computer_')
    || lower.startsWith('nano-computer.')
    || lower.startsWith('nano-computer/')
    || lower.startsWith('nano-computer:')
  );
}

function isHostMcpWrappedTool(toolName: string, rawArgs: unknown): boolean {
  if (isHostMcpPrefixedTool(toolName)) return true;
  const lower = toolName.toLowerCase();
  if (lower !== 'call_mcp_tool' && lower !== 'invoke_mcp_tool') return false;
  let parsed: unknown = rawArgs;
  if (typeof rawArgs === 'string') {
    try {
      parsed = JSON.parse(rawArgs);
    } catch {
      return false;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const obj = parsed as Record<string, unknown>;
  const server = String(obj.ServerName ?? obj.serverName ?? obj.server_name ?? obj.server ?? '').toLowerCase();
  return server === 'nano-host' || server === 'nano-computer';
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('CLI turn interrupted'));
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('CLI turn interrupted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Normalize raw driver turn usage into ledger-persisted token counters while preserving
 * explicit single-request context window fill (`contextUsed`) and window size (`contextWindow`).
 *
 * Args:
 *   raw: Scalar token total or structured `WorkUsage` reported by a CLI driver.
 * Returns:
 *   Normalized usage fields for ledger events, or `undefined` when empty/non-positive.
 */
export function normalizeTurnUsage(raw: number | WorkUsage | null | undefined): Record<string, number> | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return undefined;
    return { inputTokens: 0, outputTokens: 0, totalTokens: raw };
  }
  const cacheRead = typeof raw.cache_read_tokens === 'number' ? raw.cache_read_tokens : undefined;
  const contextUsed =
    typeof raw.context_used === 'number' && Number.isFinite(raw.context_used) && raw.context_used >= 0
      ? raw.context_used
      : undefined;
  const contextWindow =
    typeof raw.context_window === 'number' && Number.isFinite(raw.context_window) && raw.context_window > 0
      ? raw.context_window
      : undefined;
  const totalInput = typeof raw.cache_total_input_tokens === 'number'
    ? raw.cache_total_input_tokens
    : (typeof raw.prompt_tokens === 'number'
        ? raw.prompt_tokens
        : (contextUsed !== undefined ? contextUsed : undefined));
  const inputTokens = totalInput !== undefined
    ? Math.max(0, totalInput - (cacheRead ?? 0))
    : 0;
  const outputTokens = typeof raw.output === 'number'
    ? raw.output
    : (typeof raw.completion_tokens === 'number' ? raw.completion_tokens : 0);
  const totalTokens = typeof raw.total === 'number'
    ? raw.total
    : (typeof raw.total_tokens === 'number'
        ? raw.total_tokens
        : (totalInput !== undefined ? totalInput + outputTokens : outputTokens));
  if (
    inputTokens === 0
    && outputTokens === 0
    && totalTokens === 0
    && cacheRead === undefined
    && contextUsed === undefined
  ) return undefined;
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    ...(cacheRead !== undefined ? { cacheReadTokens: cacheRead } : {}),
    ...(contextUsed !== undefined ? { contextUsed } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
  };
}
