import { randomUUID } from 'node:crypto';
import {
  isCustomAcpWorkerRuntime,
  isExternalCliMainRuntime,
  type AgentConfiguration,
  type ExternalCliMainRuntime,
  type ResolvedAcpWorkerLaunchConfig,
  type RuntimeWorkerDetail,
  type RuntimeWorkCatalog,
  type RuntimeWorkPage,
  type WorkUsage,
} from '@nano/product-contracts';
import type { ProductCallMethod } from '@nano/product-contracts/runtime-rpc';
import {
  PA_RECEIVER_REPRESENTATION_NOTE,
  PA_REPRESENTATION_RULE,
} from '@nano/product-contracts/pa-representation';
import { openCliWorker, type CliEndState } from '../drivers/drivers.js';
import { workerReportBridge, type WorkerThreadBridge } from '../drivers/report-bridge.js';
import { buildCliSkillContext } from '../drivers/cli-skills.js';
import { resolveWorkerDispatch } from '../drivers/policy.js';
import type { WorkerPermissionHandler } from '../drivers/worker-permissions.js';
import type { HostEventLedger } from '../ledger/event-ledger.js';
import type { HostComputerExecutor } from '../mcp/host-gateway.js';
import type { ActiveTurnContext } from '../mcp/security-gate.js';
import { HostComputerGateExecutor } from '../computer/computer-gate-executor.js';
import type { ComputerSurface, NodeSurfaceLockCoordinator } from '../computer/surface-lock.js';
import {
  formatThreadDeliveryWithImages,
  isValidCliModelOutputDetail,
  ThreadConsumptionTracker,
  type ThreadDeliveryImage,
} from './thread-consumption.js';
import {
  hashAcpLaunchSignature,
  workerRuntimeFingerprintsEqual,
  WorkerWarmPool,
  type WorkerRuntimeFingerprint,
  type WorkerWarmPoolPolicy,
  type WorkerWarmTier,
} from './worker-warm-pool.js';
import {
  CliWorkerWorkRecorder,
  type CliWorkerWorkEvent,
} from './cli-worker-work.js';

interface ManagedWorkerHandle {
  workerId: string;
  rootSessionId: string;
  agentId: string;
  label: string;
  runtime: ExternalCliMainRuntime;
  runtimeDisplayName?: string;
  cwd: string;
  requestedModel?: string;
  requestedReasoningEffort?: string;
  hadThreadOrigin?: boolean;
  thread?: { target: string; canonical: string; bindingCreatedAt?: number };
  // Keep the current turn silent even when handback or a stop has already cleared thread.
  threadTurn?: boolean;
  pendingHandback?: Record<string, unknown>;
  settledTokens?: number;
  missingTokens?: boolean;
  switching?: boolean;
  state: 'starting' | 'running' | 'completed' | 'interrupted' | 'failed';
  activeCallId: string;
  dispatchTurn?: ActiveTurnContext;
  launchedTurns: Set<string>;
  cliSessionId?: string;
  lastSummary: string;
  reports: Array<{ id: string; time: number; text: string }>;
  events: CliWorkerWorkEvent[];
  driver?: Awaited<ReturnType<typeof openCliWorker>>;
  bridge?: Awaited<ReturnType<typeof workerReportBridge>>;
  runtimeFingerprint?: WorkerRuntimeFingerprint;
  closing?: Promise<void>;
}

export interface LocalCliWorkersOptions {
  agentId: string;
  rootSessionId: string;
  agentHome?: string;
  getConfig: () => AgentConfiguration;
  ledger: HostEventLedger;
  onWorkChanged: (sessionId: string) => void;
  onProductCall: (
    method: ProductCallMethod,
    args: Record<string, unknown>,
    callId: string,
    signal: AbortSignal,
  ) => Promise<unknown>;
  onWorkerCallback: (workerId: string, label: string, state: CliEndState, text: string, handedBack?: boolean) => void;
  onThreadTerminated: (event: { workerId: string; threadTarget: string; bindingCreatedAt?: number; state: 'failed' | 'interrupted'; reason: string }) => void;
  onThreadConsumed?: (event: { workerId: string; threadTarget: string; bindingCreatedAt?: number; messageIds: string[] }) => void;
  onPermission?: WorkerPermissionHandler;
  getActiveTurn?: () => ActiveTurnContext | undefined;
  computer?: HostComputerExecutor;
  computerGate?: HostComputerGateExecutor;
  surfaceLock?: NodeSurfaceLockCoordinator;
  executableOverrides?: Partial<Record<ExternalCliMainRuntime, string>>;
  resolveAcpLaunch?: (runtime: ExternalCliMainRuntime) => ResolvedAcpWorkerLaunchConfig | undefined;
  redact?: (text: string) => string;
  redactJson?: <T>(value: T) => T;
  /** Optional shared warm pool across multiple session slots in the same runtime. */
  warmPool?: WorkerWarmPool;
  /** Optional warm pool policy override when constructing a standalone `LocalCliWorkers`. */
  warmPoolPolicy?: Partial<WorkerWarmPoolPolicy>;
  /** Optional clock provider for deterministic tests. */
  nowMs?: () => number;
}

/**
 * Zero-DSH first-level external CLI worker manager for external CLI main agents.
 *
 * Implements `delegate_worker`, `read_worker`, `worker.thread.deliver`/`stop`/`release`,
 * and Work child inspection (`session.work.children` / `session.work.child`).
 * Never allows `'dsh'` workers for an external CLI main agent.
 */
export class LocalCliWorkers {
  private readonly workers = new Map<string, ManagedWorkerHandle>();
  private readonly threadConsumption = new ThreadConsumptionTracker();
  private readonly warmPool: WorkerWarmPool;
  private readonly workRecorder: CliWorkerWorkRecorder;

  constructor(private readonly options: LocalCliWorkersOptions) {
    this.warmPool = options.warmPool ?? new WorkerWarmPool({
      policy: options.warmPoolPolicy,
      nowMs: options.nowMs,
    });
    this.workRecorder = new CliWorkerWorkRecorder({
      rootSessionId: options.rootSessionId,
      ledger: options.ledger,
      onWorkChanged: options.onWorkChanged,
      redact: options.redact,
      redactJson: options.redactJson,
    });
  }

  private flushThreadConsumed(worker: ManagedWorkerHandle): void {
    const thread = worker.thread;
    if (!thread) return;
    const messageIds = this.threadConsumption.takePending(worker.workerId);
    if (!messageIds.length) return;
    this.options.onThreadConsumed?.({
      workerId: worker.workerId,
      threadTarget: thread.canonical,
      bindingCreatedAt: thread.bindingCreatedAt,
      messageIds,
    });
  }

  private resolveAllowedRuntime(requested?: string): ExternalCliMainRuntime {
    const config = this.options.getConfig();
    const policy = config.workerPolicy;
    const nodeEnabled = (config.workerRuntimes ?? []).filter(
      (rt): rt is ExternalCliMainRuntime => rt !== 'dsh',
    );
    const allowed = policy
      ? policy.allowed_runtimes.filter((rt): rt is ExternalCliMainRuntime => rt !== 'dsh')
      : nodeEnabled;
    if (requested === 'dsh') {
      throw new Error('External CLI main agents cannot delegate to DSH workers.');
    }
    if (requested) {
      if (!isExternalCliMainRuntime(requested)) {
        throw new Error(`Unsupported worker runtime: ${requested}`);
      }
      if (allowed.length > 0 && !allowed.includes(requested)) {
        throw new Error(`Worker runtime "${requested}" is not allowed by worker_policy.`);
      }
      return requested;
    }
    if (policy?.default_runtime && policy.default_runtime !== 'dsh') {
      return policy.default_runtime;
    }
    if (config.mainRuntime && config.mainRuntime !== 'dsh' && (!allowed.length || allowed.includes(config.mainRuntime))) {
      return config.mainRuntime;
    }
    if (allowed.length > 0) return allowed[0]!;
    throw new Error('No external CLI worker runtime is available on this node.');
  }

  private async undelegate(worker: ManagedWorkerHandle, reason: string, callId: string, signal: AbortSignal) {
    const result = await this.options.onProductCall('thread_delegation.undelegate', {
      worker_id: worker.workerId, reason,
    }, callId, signal) as Record<string, unknown>;
    if (result?.ok !== true) throw new Error(String(result?.error ?? 'Thread release failed.'));
    this.threadConsumption.clear(worker.workerId);
    worker.thread = undefined;
    return result.replayed_count;
  }

  private async bind(worker: ManagedWorkerHandle, target: string, callId: string, signal: AbortSignal, rebind = false) {
    const result = await this.options.onProductCall('thread_delegation.bind', {
      worker_id: worker.workerId, label: worker.label, runtime: worker.runtime,
      ...(worker.runtimeDisplayName ? { runtime_display_name: worker.runtimeDisplayName } : {}),
      thread_target: target, ...(rebind ? { rebind: true } : {}),
    }, callId, signal) as Record<string, unknown>;
    if (result?.ok !== true) throw new Error(String(result?.message ?? result?.error ?? 'Thread delegation refused.'));
    const { thread_target: short, canonical_thread_target: canonical } = result;
    if (typeof short !== 'string' || !short.trim() || typeof canonical !== 'string' || !canonical.trim() ||
        (result.worker_id !== undefined && result.worker_id !== worker.workerId)) {
      await this.undelegate(worker, rebind ? 'rebind_failed' : 'undelegate', randomUUID(), new AbortController().signal);
      throw new Error('Invalid thread delegation receipt.');
    }
    this.threadConsumption.clear(worker.workerId);
    worker.thread = { target: short, canonical, bindingCreatedAt: result.binding_created_at as number | undefined };
    worker.threadTurn = true;
    return short;
  }

  private computeRuntimeFingerprint(worker: ManagedWorkerHandle): WorkerRuntimeFingerprint {
    const config = this.options.getConfig();
    const acpLaunch = isCustomAcpWorkerRuntime(worker.runtime)
      ? this.options.resolveAcpLaunch?.(worker.runtime)
      : undefined;
    const model =
      worker.requestedModel ?? config.workerPolicy?.runtime_models?.[worker.runtime]?.default_model ?? undefined;
    const reasoningEffort =
      worker.requestedReasoningEffort ?? config.workerPolicy?.runtime_models?.[worker.runtime]?.reasoning_effort ?? undefined;
    const hasComputer = Boolean(this.options.computer && config.toolAllowlist?.includes('computer_use'));
    return {
      hasThread: Boolean(worker.thread),
      hasComputer,
      model,
      reasoningEffort,
      acpSignature: hashAcpLaunchSignature(acpLaunch, this.options.executableOverrides?.[worker.runtime]),
    };
  }

  private closeWorkerRuntime(
    worker: ManagedWorkerHandle,
    expectedDriver?: Awaited<ReturnType<typeof openCliWorker>>,
    expectedBridge?: Awaited<ReturnType<typeof workerReportBridge>>,
  ): Promise<void> {
    if (expectedDriver && worker.driver && worker.driver !== expectedDriver) {
      return worker.closing ?? Promise.resolve();
    }
    if (expectedBridge && worker.bridge && worker.bridge !== expectedBridge) {
      return worker.closing ?? Promise.resolve();
    }
    this.warmPool.cancel(worker.workerId);
    const driver = expectedDriver ?? worker.driver;
    const bridge = expectedBridge ?? worker.bridge;
    if (worker.driver === driver) {
      worker.driver = undefined;
      worker.runtimeFingerprint = undefined;
    }
    if (worker.bridge === bridge) worker.bridge = undefined;
    if (!driver && !bridge) return worker.closing ?? Promise.resolve();
    const prev = worker.closing ?? Promise.resolve();
    // Defer teardown by one microtask so an active TurnEvents.onEnd callback resolves events.finished first.
    const next = Promise.resolve()
      .then(() => prev)
      .then(async () => {
        await driver?.close().catch(() => {});
        await bridge?.close().catch(() => {});
      })
      .finally(() => {
        if (worker.closing === next) worker.closing = undefined;
      });
    worker.closing = next;
    return next;
  }

  private finish(
    worker: ManagedWorkerHandle,
    state: CliEndState,
    text: string,
    usage?: number | WorkUsage | null,
    settledDriver?: Awaited<ReturnType<typeof openCliWorker>>,
    settledBridge?: Awaited<ReturnType<typeof workerReportBridge>>,
  ) {
    if (settledDriver && worker.driver && worker.driver !== settledDriver) return;
    if (worker.state !== 'running' && !worker.thread) return;
    if (state === 'completed') {
      this.flushThreadConsumed(worker);
      this.threadConsumption.promoteQueued(worker.workerId);
    } else {
      this.threadConsumption.clear(worker.workerId);
    }
    worker.state = state;
    const clean = this.options.redact ? this.options.redact(text) : text;
    worker.lastSummary = clean;
    const totalTokens = typeof usage === 'number' ? usage : (usage?.total_tokens ?? null);
    if (totalTokens !== null) worker.settledTokens = (worker.settledTokens ?? 0) + totalTokens;
    else worker.missingTokens = true;
    this.emitWorkerChange(worker, worker.activeCallId, undefined, { id: randomUUID(), totalTokens });

    const activeDriver = settledDriver ?? worker.driver;
    const activeBridge = settledBridge ?? worker.bridge;
    const canKeepWarm =
      state === 'completed' &&
      !worker.pendingHandback &&
      Boolean(activeDriver && !activeDriver.ended) &&
      Boolean(worker.cliSessionId) &&
      worker.runtimeFingerprint?.hasThread === Boolean(worker.thread);

    if (canKeepWarm && activeDriver) {
      const tier: WorkerWarmTier = worker.thread ? 'thread' : 'background';
      // Defer warm admission by one microtask so TurnEvents.onEnd settles events.finished before any capacity close.
      void Promise.resolve().then(async () => {
        if (worker.driver !== activeDriver || worker.bridge !== activeBridge || worker.state !== 'completed') return;
        if (activeDriver.ended) {
          await this.closeWorkerRuntime(worker, activeDriver, activeBridge);
          return;
        }
        const admitted = await this.warmPool.admit({
          workerId: worker.workerId,
          runtime: worker.runtime,
          tier,
          onEvict: () => this.closeWorkerRuntime(worker, activeDriver, activeBridge),
        });
        if (!admitted.retained && worker.driver === activeDriver && worker.state === 'completed') {
          await this.closeWorkerRuntime(worker, activeDriver, activeBridge);
        }
      });
    } else {
      this.warmPool.cancel(worker.workerId);
      void this.closeWorkerRuntime(worker, settledDriver, settledBridge);
    }

    if (worker.pendingHandback) {
      const report = JSON.stringify({
        ...worker.pendingHandback,
        usage: { turns: worker.launchedTurns.size, total_tokens: worker.settledTokens ?? null, tokens_partial: !!worker.missingTokens },
      });
      worker.pendingHandback = undefined;
      this.options.onWorkerCallback(worker.workerId, worker.label, state, this.options.redact ? this.options.redact(report) : report, true);
    } else if (worker.thread && state !== 'completed') {
      const { canonical: threadTarget, bindingCreatedAt } = worker.thread;
      worker.thread = undefined;
      this.options.onThreadTerminated({ workerId: worker.workerId, threadTarget, bindingCreatedAt, state, reason: clean });
    } else if (!worker.threadTurn) {
      this.options.onWorkerCallback(worker.workerId, worker.label, state, clean);
    }
  }

  private async ensureWorkerDriver(
    worker: ManagedWorkerHandle,
    wasRunning: boolean,
  ): Promise<Awaited<ReturnType<typeof openCliWorker>>> {
    this.warmPool.cancel(worker.workerId);
    if (worker.driver && !worker.driver.ended) {
      if (wasRunning || workerRuntimeFingerprintsEqual(worker.runtimeFingerprint, this.computeRuntimeFingerprint(worker))) {
        return worker.driver;
      }
    }
    if (worker.driver || worker.bridge) {
      await this.closeWorkerRuntime(worker);
    }
    await this.warmPool.prepareForLaunch(worker.workerId);
    return this.openWorkerRuntime(worker, true);
  }

  private async send(worker: ManagedWorkerHandle, prompt: string, threadTarget: string, callId: string, signal: AbortSignal) {
    const { workerId } = worker;
    if ((!worker.driver || worker.driver.ended) && !worker.cliSessionId) {
      throw new Error(`Worker ${workerId} is unavailable in this session.`);
    }
    let target: string | undefined;
    if (threadTarget) {
      if (worker.thread) throw new Error('Worker already holds an active thread. Omit thread_target to send more context.');
      if (!worker.hadThreadOrigin) throw new Error('Worker has no original thread bridge.');
      if (worker.state !== 'completed') throw new Error(`Worker is ${worker.state}. Only a completed turn can resume a thread.`);
      target = await this.bind(worker, threadTarget, callId, signal, true);
    }
    const instruction = target ? `Your direct assignment to thread ${target} has resumed. Use thread_reply for user-visible replies.\n`
      : !worker.thread && worker.hadThreadOrigin ? 'Background work only. Thread tools are inactive. Return the result to the parent.\n' : '';
    const wasRunning = worker.state === 'running' || worker.state === 'starting';
    try {
      worker.threadTurn = !!worker.thread;
      worker.state = 'running';
      worker.activeCallId = callId;
      this.emitWorkerChange(worker, callId);
      signal.throwIfAborted();
      const driver = await this.ensureWorkerDriver(worker, wasRunning);
      signal.throwIfAborted();
      await driver.send(instruction + prompt);
    } catch (error) {
      await this.closeWorkerRuntime(worker);
      if (target && worker.thread) {
        worker.thread = undefined;
        worker.state = 'completed';
        this.emitWorkerChange(worker, callId);
        await this.undelegate(worker, 'rebind_failed', randomUUID(), new AbortController().signal);
      } else {
        this.finish(worker, 'failed', String(error));
      }
      throw error;
    }
    return { worker_id: workerId, state: worker.state, ...(target ? { accepted: true, thread_target: target } : {}) };
  }

  /** Handle `delegate_worker` MCP calls for the current root session. */
  async delegate(args: Record<string, unknown>, callId: string, signal: AbortSignal): Promise<Record<string, unknown>> {
    const action = String(args.action ?? (args.worker_id ? 'send' : 'start'));
    const threadTarget = typeof args.thread_target === 'string' ? args.thread_target.trim() : '';
    if ('thread_target' in args && !threadTarget) throw new Error('thread_target must be a non-empty thread reference.');
    if (action !== 'start') {
      const workerId = String(args.worker_id ?? '');
      const worker = this.workers.get(workerId);
      if (!worker) throw new Error(`Unknown worker: ${workerId}`);
      if (worker.switching) throw new Error('Worker is busy changing thread ownership.');
      worker.switching = true;
      try {
        if (action === 'stop' || action === 'undelegate') {
          if (action === 'undelegate' && !worker.thread) throw new Error('Worker has no active thread.');
          const replayed = worker.thread ? await this.undelegate(worker, action, callId, signal) : undefined;
          if (action === 'stop') await this.stopThread(workerId);
          else if (worker.state !== 'running' && worker.state !== 'starting') await this.closeWorkerRuntime(worker);
          return { worker_id: workerId, state: worker.state, ...(replayed !== undefined ? { replayed_count: replayed } : {}) };
        }
        if (action !== 'send') throw new Error('Unsupported worker action.');
        const prompt = args.prompt ?? args.message;
        if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('prompt is required to send to worker');
        const currentTurn = this.options.getActiveTurn?.();
        if (currentTurn) worker.dispatchTurn = currentTurn;
        return await this.send(worker, prompt, threadTarget, callId, signal);
      } finally {
        worker.switching = false;
      }
    }

    // action === 'start'
    const config = this.options.getConfig();
    const runtime = this.resolveAllowedRuntime(typeof args.runtime === 'string' ? args.runtime : undefined);
    const label = typeof args.label === 'string' && args.label.trim() ? args.label.trim() : `${runtime}-worker`;
    const prompt = String(args.prompt ?? '');
    if (!prompt.trim()) throw new Error('prompt is required to start a delegated worker.');
    const cwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : (config.workspace ?? process.cwd());

    if (config.workerPolicy) {
      const decision = resolveWorkerDispatch(
        {
          mode: config.mode,
          provider: config.provider,
          model: config.model,
          reasoningEffort: config.reasoningEffort,
          workerRuntime: runtime,
          workerRuntimes: (config.workerRuntimes ?? [runtime]).filter(rt => rt !== 'dsh'),
          workerPolicy: config.workerPolicy,
        },
        [],
        [],
        {
          runtime,
          model: typeof args.model === 'string' ? args.model : undefined,
          reasoningEffort: typeof args.reasoning_effort === 'string' ? args.reasoning_effort : undefined,
        },
      );
      if (!decision.ok) throw new Error(decision.message);
    }

    const acpLaunch = isCustomAcpWorkerRuntime(runtime)
      ? this.options.resolveAcpLaunch?.(runtime)
      : undefined;
    if (isCustomAcpWorkerRuntime(runtime) && !acpLaunch) {
      throw new Error(`Custom ACP worker runtime "${runtime}" is not configured on this node.`);
    }

    const requestedModel = typeof args.model === 'string' && args.model.trim() ? args.model.trim() : undefined;
    const requestedReasoningEffort =
      typeof args.reasoning_effort === 'string' && args.reasoning_effort.trim() ? args.reasoning_effort.trim() : undefined;

    const workerId = `w_${randomUUID().slice(0, 12)}`;
    const handle: ManagedWorkerHandle = {
      workerId,
      rootSessionId: this.options.rootSessionId,
      agentId: this.options.agentId,
      label,
      runtime,
      ...(acpLaunch ? { runtimeDisplayName: acpLaunch.display_name } : {}),
      cwd,
      ...(requestedModel ? { requestedModel } : {}),
      ...(requestedReasoningEffort ? { requestedReasoningEffort } : {}),
      hadThreadOrigin: Boolean(threadTarget),
      state: 'starting',
      activeCallId: callId,
      dispatchTurn: this.options.getActiveTurn?.(),
      launchedTurns: new Set<string>(),
      lastSummary: '',
      reports: [],
      events: [],
    };
    this.workers.set(workerId, handle);
    this.emitWorkerChange(handle, callId);

    try {
      if (threadTarget) await this.bind(handle, threadTarget, callId, signal);
      await this.launch(handle, prompt);
    } catch (error) {
      handle.state = 'failed';
      this.emitWorkerChange(handle, callId);
      await this.closeWorkerRuntime(handle);
      if (handle.thread) await this.undelegate(handle, 'undelegate', randomUUID(), new AbortController().signal);
      throw error;
    }

    return {
      worker_id: workerId, label, runtime, state: handle.state,
      ...(handle.thread ? { thread_target: handle.thread.target } : {}),
    };
  }

  private async openWorkerRuntime(
    handle: ManagedWorkerHandle,
    isResume: boolean,
  ): Promise<Awaited<ReturnType<typeof openCliWorker>>> {
    if (handle.closing) await handle.closing;
    const { workerId, label, runtime, cwd } = handle;
    if (isResume && !handle.cliSessionId) {
      throw new Error(`Worker ${workerId} is unavailable in this session.`);
    }
    const config = this.options.getConfig();
    const acpLaunch = isCustomAcpWorkerRuntime(runtime)
      ? this.options.resolveAcpLaunch?.(runtime)
      : undefined;
    if (isCustomAcpWorkerRuntime(runtime) && !acpLaunch) {
      throw new Error(`Custom ACP worker runtime "${runtime}" is not configured on this node.`);
    }

    const threadBridge: WorkerThreadBridge | undefined = handle.hadThreadOrigin || handle.thread
      ? {
          callTool: async (tool, toolArgs, toolCallId, toolSignal) => {
            const thread = handle.thread;
            if (!thread) throw new Error('thread_not_delegated: This worker no longer holds a thread.');
            this.flushThreadConsumed(handle);
            const methodMap: Record<typeof tool, ProductCallMethod> = {
              thread_read: 'worker.thread.read',
              thread_reply: 'worker.thread.reply',
              parent_report: 'worker.thread.report',
              thread_handback: 'worker.thread.handback',
            };
            const res = await this.options.onProductCall(
              methodMap[tool],
              { ...(toolArgs as Record<string, unknown>), worker_id: workerId },
              toolCallId,
              toolSignal,
            );
            if (tool === 'thread_handback') {
              const receipt = res as Record<string, unknown>;
              if (receipt?.ok !== true || receipt.released !== true) throw new Error('Thread handback failed.');
              if (handle.thread === thread) {
                // Revoke immediately. Only turn_end knows the cost of this turn.
                this.threadConsumption.clear(workerId);
                handle.thread = undefined;
                handle.pendingHandback = {
                  worker_id: workerId, thread_target: thread.target, status: receipt.status,
                  summary: receipt.summary, worth_remembering: receipt.worth_remembering, replayed_count: receipt.replayed_count,
                };
              }
              return [{ type: 'text', text: JSON.stringify({ ok: true, released: true, thread_target: thread.target }) }];
            }
            return [{ type: 'text', text: typeof res === 'string' ? res : JSON.stringify(res) }];
          },
        }
      : undefined;

    const computerCall = this.options.computer && config.toolAllowlist?.includes('computer_use')
      ? async (computerArgs: unknown, computerSignal: AbortSignal) => {
          const parsed = computerArgs as { surface: ComputerSurface; action: string; input?: Record<string, unknown> };
          const latestConfig = this.options.getConfig();
          const executor =
            this.options.computerGate ??
            new HostComputerGateExecutor({
              computer: this.options.computer!,
              surfaceLock: this.options.surfaceLock,
              isToolAllowed: name => Boolean(this.options.getConfig().toolAllowlist?.includes(name)),
              isGuardrailEnabled: () => Boolean(this.options.getConfig().guardrailEnabled),
            });
          return executor.execute(
            parsed,
            {
              agentId: this.options.agentId,
              sessionId: this.options.rootSessionId,
              mode: latestConfig.mode === 'global' ? 'global' : 'single_thread',
              personal: Boolean(latestConfig.personal),
              turn: handle.dispatchTurn,
              isWorker: true,
            },
            computerSignal,
          );
        }
      : undefined;

    const bridge = await workerReportBridge(
      async (reportId, message) => {
        handle.reports.push({ id: reportId, time: Date.now(), text: message });
        this.workRecorder.appendEvent(handle, 'assistant/message', {
          turn: 1,
          message: { id: reportId, content: [{ type: 'text', text: message }] },
        });
        this.options.onWorkChanged(this.options.rootSessionId);
      },
      computerCall,
      undefined,
      threadBridge,
    );

    try {
      const skillCtx = await buildCliSkillContext(config, runtime, { includeRootOnly: false });
      const threadRepresentationGuidance = Boolean(config.personal)
        ? PA_RECEIVER_REPRESENTATION_NOTE
        : PA_REPRESENTATION_RULE;
      const baseInstructions = handle.thread
        ? `You are a delegated thread worker (${label}) for Nano Agent ${this.options.agentId}. Use thread_read and thread_reply for your assigned thread and parent_report for internal updates. If direct follow-up still fits the matter and participants' intent, end your turn and wait without polling. Use thread_handback only when the parent should take over. All thread tools then remain inactive until an explicit reassignment.\n\n${threadRepresentationGuidance}${skillCtx.instructionsSuffix}`
        : `You are a delegated background worker (${label}) for Nano Agent ${this.options.agentId}. Report major milestones via send_message and return a concise final result when done.${skillCtx.instructionsSuffix}`;

      const modelOverride =
        handle.requestedModel ?? config.workerPolicy?.runtime_models?.[runtime]?.default_model ?? undefined;
      const effortOverride =
        handle.requestedReasoningEffort ?? config.workerPolicy?.runtime_models?.[runtime]?.reasoning_effort ?? undefined;
      const runtimeFingerprint: WorkerRuntimeFingerprint = {
        hasThread: Boolean(handle.thread),
        hasComputer: Boolean(computerCall),
        model: modelOverride,
        reasoningEffort: effortOverride,
        acpSignature: hashAcpLaunchSignature(acpLaunch, this.options.executableOverrides?.[runtime]),
      };

      let driverRef: Awaited<ReturnType<typeof openCliWorker>> | undefined;
      const driver = await openCliWorker({
        runtime,
        acpLaunch,
        redact: this.options.redact,
        cwd,
        ...(isResume ? { sessionId: handle.cliSessionId } : {}),
        model: modelOverride,
        reasoningEffort: effortOverride,
        instructions: baseInstructions,
        mcp: bridge.mcp,
        computer: bridge.computer,
        thread: bridge.thread,
        addDirs: skillCtx.addDirs,
        executableOverride: this.options.executableOverrides?.[runtime],
        onStreamDelta: (_turnId, delta) => {
          if (delta) this.flushThreadConsumed(handle);
        },
        onReasoningDelta: (_turnId, delta) => {
          if (delta) this.flushThreadConsumed(handle);
        },
        onPermission: this.options.onPermission,
        onReport: async (reportId, message) => {
          const clean = this.options.redact ? this.options.redact(message) : message;
          handle.reports.push({ id: reportId, time: Date.now(), text: clean });
          this.options.onWorkChanged(this.options.rootSessionId);
        },
        onDetail: async (_id, detail: RuntimeWorkerDetail) => {
          if (isValidCliModelOutputDetail(detail)) this.flushThreadConsumed(handle);
          this.workRecorder.recordDetail(handle, detail, handle.activeCallId);
        },
        onEnd: async (_id, state, text, usage) => this.finish(handle, state, text, usage, driverRef, bridge),
        onActivity: () => {
          // A warm idle CLI can exit between turns when no turn is active.
          if (driverRef && handle.driver === driverRef && driverRef.ended && handle.state === 'completed') {
            if (handle.cliSessionId) {
              // Silently drop the dead warm process/bridge while preserving the thread binding for cold resume.
              this.warmPool.cancel(handle.workerId);
              void this.closeWorkerRuntime(handle, driverRef, bridge);
            } else if (handle.thread) {
              this.finish(handle, 'failed', 'Worker process exited between turns.', null, driverRef, bridge);
            }
          }
        },
      });
      driverRef = driver;
      handle.bridge = bridge;
      handle.driver = driver;
      handle.runtimeFingerprint = runtimeFingerprint;
      if (driver.sessionId) handle.cliSessionId = driver.sessionId;
      return driver;
    } catch (error) {
      await bridge.close().catch(() => {});
      throw error;
    }
  }

  private async launch(handle: ManagedWorkerHandle, prompt: string) {
    await this.warmPool.prepareForLaunch(handle.workerId);
    const driver = await this.openWorkerRuntime(handle, false);
    handle.state = 'running';
    this.emitWorkerChange(handle, handle.activeCallId);
    void driver.send(prompt).catch(error => this.finish(handle, 'failed', String(error)));
  }

  /** Handle `read_worker` MCP calls. */
  async read(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const workerId = typeof args.worker_id === 'string' ? args.worker_id : undefined;
    if (!workerId) {
      return {
        workers: [...this.workers.values()].map(w => ({
          worker_id: w.workerId,
          label: w.label,
          runtime: w.runtime,
          state: w.state,
          ...(w.thread ? { thread_target: w.thread.target } : {}),
          summary: w.lastSummary,
          reports_count: w.reports.length,
        })),
      };
    }
    const w = this.workers.get(workerId);
    if (!w) throw new Error(`Unknown worker: ${workerId}`);
    return {
      worker_id: w.workerId,
      label: w.label,
      runtime: w.runtime,
      state: w.state,
      ...(w.thread ? { thread_target: w.thread.target } : {}),
      summary: w.lastSummary,
      reports: w.reports,
    };
  }

  /** Deliver a follow-up thread user message or fallback notice to a thread-bound worker. */
  async deliverThread(params: {
    workerId: string;
    threadTarget: string;
    messageId?: string;
    mode?: 'user_message' | 'fallback_notice';
    bindingCreatedAt?: number;
    text: string;
    images?: ThreadDeliveryImage[];
  }): Promise<{ delivered: boolean; state: ManagedWorkerHandle['state'] | 'missing' }> {
    const worker = this.workers.get(params.workerId);
    if (!worker || !worker.thread || worker.thread.canonical !== params.threadTarget ||
        (params.bindingCreatedAt !== undefined && worker.thread.bindingCreatedAt !== params.bindingCreatedAt)) {
      return { delivered: false, state: worker?.state ?? 'missing' };
    }
    if ((!worker.driver || worker.driver.ended) && !worker.cliSessionId) {
      return { delivered: false, state: worker.state };
    }
    const mode = params.mode ?? 'user_message';
    const messageId = mode === 'user_message' ? params.messageId : undefined;
    const wasRunning = worker.state === 'running' || worker.state === 'starting';
    const queuedForNextTurn = wasRunning && worker.runtime !== 'codex';
    const deliveryText = formatThreadDeliveryWithImages(params.text, params.images, this.options.agentHome);
    try {
      worker.threadTurn = true;
      worker.state = 'running';
      const driver = await this.ensureWorkerDriver(worker, wasRunning);
      if (messageId && !wasRunning) this.threadConsumption.recordPending(worker.workerId, messageId);
      await driver.send(deliveryText);
      if (messageId && wasRunning) {
        this.threadConsumption.recordPending(worker.workerId, messageId, { queuedForNextTurn });
      }
      return { delivered: true, state: worker.state };
    } catch (error) {
      if (messageId) this.threadConsumption.removePending(worker.workerId, messageId);
      this.finish(worker, 'failed', String(error));
      return { delivered: false, state: worker.state };
    }
  }

  async stopThread(workerId: string): Promise<{ stopped: boolean; state: ManagedWorkerHandle['state'] | 'missing' }> {
    const worker = this.workers.get(workerId);
    if (!worker) return { stopped: false, state: 'missing' };
    this.threadConsumption.clear(workerId);
    worker.thread = undefined;
    await worker.driver?.stop().catch(() => {});
    await this.closeWorkerRuntime(worker);
    worker.state = 'interrupted';
    this.emitWorkerChange(worker, worker.activeCallId);
    return { stopped: true, state: worker.state };
  }

  async releaseThread(workerId: string): Promise<{ released: true }> {
    const worker = this.workers.get(workerId);
    if (worker) {
      this.threadConsumption.clear(workerId);
      worker.thread = undefined;
      await this.closeWorkerRuntime(worker);
    }
    return { released: true };
  }

  listWorkChildren(): RuntimeWorkCatalog {
    return this.workRecorder.listWorkChildren(this.workers.values());
  }

  workChildPage(childId: string, afterSeq = -1): RuntimeWorkPage {
    return this.workRecorder.workChildPage(this.workers.get(childId), afterSeq);
  }

  hasActiveWorkers(): boolean {
    return [...this.workers.values()].some(w => w.thread || w.state === 'starting' || w.state === 'running');
  }

  /** Close idle worker subprocesses and report bridges while retaining resumable `cliSessionId` state. */
  async closeIdle(): Promise<void> {
    const idle = [...this.workers.values()].filter(w => w.state !== 'starting' && w.state !== 'running');
    await Promise.allSettled(idle.map(w => this.closeWorkerRuntime(w)));
  }

  async closeAll(): Promise<void> {
    const list = [...this.workers.values()];
    await Promise.allSettled(list.map(w => this.closeWorkerRuntime(w)));
  }

  private emitWorkerChange(
    worker: ManagedWorkerHandle,
    callId: string,
    detail?: Record<string, unknown>,
    turnUsage?: { id: string; totalTokens: number | null },
    launch?: { callId: string; turnId: string },
  ): void {
    this.workRecorder.emitChange(worker, callId, detail, turnUsage, launch);
  }
}
