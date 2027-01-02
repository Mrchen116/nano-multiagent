import type { LocalCliWorkersOptions } from './cli-worker-options.js';
export type { LocalCliWorkersOptions } from './cli-worker-options.js';
import { CliWorkerInspection } from './cli-worker-inspection.js';
import { threadInteraction, workerScope } from './global-interaction.js';
import { randomUUID } from 'node:crypto';
import {
  isCustomAcpWorkerRuntime,
  type RuntimeWorkerDetail,
  type RuntimeWorkCatalog,
  type RuntimeWorkPage,
  type WorkUsage,
} from '@nano/product-contracts';
import {
  PA_RECEIVER_REPRESENTATION_NOTE,
  PA_REPRESENTATION_RULE,
} from '@nano/product-contracts/pa-representation';
import { openCliWorker, type CliEndState } from '../drivers/drivers.js';
import { workerReportBridge } from '../drivers/report-bridge.js';
import { buildCliSkillContext } from '../drivers/cli-skills.js';
import { CliWorkerPersistenceAdapter, type PersistableWorkerHandle } from './cli-worker-persistence.js';
import type { ActiveTurnContext } from '../mcp/security-gate.js';
import {
  createWorkerComputerCall,
  createWorkerThreadBridge,
} from './cli-worker-bridge.js';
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
  type WorkerWarmTier,
} from './worker-warm-pool.js';
import {
  computeWorkerRuntimeFingerprint,
  resolveCliWorkerSelection,
  syncWorkerAcpLaunches,
} from './cli-worker-policy.js';
import { CliWorkerWorkRecorder } from './cli-worker-work.js';

interface ManagedWorkerHandle extends PersistableWorkerHandle {
  // Keep the current turn silent even when handback or a stop has already cleared thread.
  threadTurn?: boolean;
  dispatchTurn?: ActiveTurnContext;
  driver?: Awaited<ReturnType<typeof openCliWorker>>;
  bridge?: Awaited<ReturnType<typeof workerReportBridge>>;
  runtimeFingerprint?: WorkerRuntimeFingerprint;
  configDirty?: boolean;
}

class ThreadStartCancelled extends Error {
  constructor() { super('Thread assignment cancelled.'); }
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
  private readonly threadStarts = new Map<string, { ready: Promise<boolean>; controller: AbortController }>();
  private readonly threadConsumption = new ThreadConsumptionTracker();
  private readonly warmPool: WorkerWarmPool;
  private readonly workRecorder: CliWorkerWorkRecorder;
  private readonly inspection: CliWorkerInspection<ManagedWorkerHandle>;
  private readonly persistence: CliWorkerPersistenceAdapter<ManagedWorkerHandle>;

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
    this.persistence = new CliWorkerPersistenceAdapter<ManagedWorkerHandle>({
      rootSessionId: options.rootSessionId,
      ledger: options.ledger,
      nowMs: () => this.nowMs(),
    });
    this.inspection = new CliWorkerInspection(
      options.rootSessionId, this.workers, this.persistence, () => this.nowMs(), options.redact,
    );
  }

  private nowMs(): number {
    return this.options.nowMs?.() ?? Date.now();
  }

  private persistWorker(worker: ManagedWorkerHandle): void {
    this.persistence.persist(worker);
  }

  private maybeEvictWorker(worker: ManagedWorkerHandle): void {
    this.persistence.maybeEvict(this.workers, worker);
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

  private async undelegate(worker: ManagedWorkerHandle, reason: string, callId: string, signal: AbortSignal) {
    const result = await this.options.onProductCall('thread_delegation.undelegate', {
      worker_id: worker.workerId, reason,
    }, callId, signal) as Record<string, unknown>;
    if (result?.ok !== true) throw new Error(String(result?.error ?? 'Thread release failed.'));
    this.threadConsumption.clear(worker.workerId);
    worker.thread = undefined;
    this.inspection.waits.report(worker.workerId, undefined);
    return result.replayed_count;
  }

  private async bind(worker: ManagedWorkerHandle, target: string, callId: string, signal: AbortSignal, rebind = false) {
    const result = await this.options.onProductCall('thread_delegation.bind', {
      worker_id: worker.workerId, label: worker.label, runtime: worker.runtime,
      ...(worker.runtimeDisplayName ? { runtime_display_name: worker.runtimeDisplayName } : {}),
      thread_target: target, ...(rebind ? { rebind: true } : {}),
    }, callId, signal) as Record<string, unknown>;
    this.threadStarts.get(worker.workerId)?.controller.signal.throwIfAborted();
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

  private computeRuntimeFingerprint(worker: ManagedWorkerHandle, isResume: boolean): WorkerRuntimeFingerprint {
    return computeWorkerRuntimeFingerprint({
      catalog: this.options.getWorkerCatalog?.(),
      isResume,
      config: this.options.getConfig(),
      worker: {
        runtime: worker.runtime,
        requestedModel: worker.requestedModel,
        requestedReasoningEffort: worker.requestedReasoningEffort,
        hasThread: Boolean(worker.thread),
      },
      hasComputerHost: Boolean(this.options.computer),
      executableOverrides: this.options.executableOverrides,
      resolveAcpLaunch: this.options.resolveAcpLaunch,
    });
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
      worker.configDirty = false;
    }
    if (worker.bridge === bridge) worker.bridge = undefined;
    if (!driver && !bridge) {
      if (!worker.closing) this.maybeEvictWorker(worker);
      return worker.closing ?? Promise.resolve();
    }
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
        this.maybeEvictWorker(worker);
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
    this.inspection.finish(worker, clean);
    const totalTokens = typeof usage === 'number' ? usage : (usage?.total_tokens ?? null);
    if (totalTokens !== null) worker.settledTokens = (worker.settledTokens ?? 0) + totalTokens;
    else worker.missingTokens = true;
    this.persistWorker(worker);
    this.emitWorkerChange(worker, worker.activeCallId, undefined, { id: randomUUID(), totalTokens });

    const activeDriver = settledDriver ?? worker.driver;
    const activeBridge = settledBridge ?? worker.bridge;
    const latestAcpLaunch = isCustomAcpWorkerRuntime(worker.runtime)
      ? this.options.resolveAcpLaunch?.(worker.runtime)
      : undefined;
    const acpConfigChanged =
      worker.configDirty === true ||
      Boolean(
        latestAcpLaunch &&
        worker.runtimeFingerprint?.acpSignature &&
        hashAcpLaunchSignature(latestAcpLaunch, this.options.executableOverrides?.[worker.runtime]) !==
          worker.runtimeFingerprint.acpSignature,
      );
    worker.configDirty = false;
    const canKeepWarm =
      state === 'completed' &&
      !worker.pendingHandback &&
      !acpConfigChanged &&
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
        usage: { turns: worker.launchedTurnsCount, total_tokens: worker.settledTokens ?? null, tokens_partial: !!worker.missingTokens },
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
    this.maybeEvictWorker(worker);
  }

  private async ensureWorkerDriver(
    worker: ManagedWorkerHandle,
    wasRunning: boolean,
  ): Promise<Awaited<ReturnType<typeof openCliWorker>>> {
    this.warmPool.cancel(worker.workerId);
    if (worker.driver && !worker.driver.ended) {
      if (wasRunning || workerRuntimeFingerprintsEqual(worker.runtimeFingerprint, this.computeRuntimeFingerprint(worker, true))) {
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
      this.persistWorker(worker);
      this.emitWorkerChange(worker, callId);
      signal.throwIfAborted();
      const driver = await this.ensureWorkerDriver(worker, wasRunning);
      signal.throwIfAborted();
      this.threadStarts.get(workerId)?.controller.signal.throwIfAborted();
      this.inspection.assignment(worker, prompt);
      await driver.send(instruction + prompt);
    } catch (error) {
      await this.closeWorkerRuntime(worker);
      this.threadStarts.get(workerId)?.controller.signal.throwIfAborted();
      if (target && worker.thread) {
        worker.thread = undefined;
        worker.state = 'completed';
        this.persistWorker(worker);
        this.emitWorkerChange(worker, callId);
        await this.undelegate(worker, 'rebind_failed', randomUUID(), new AbortController().signal);
        this.maybeEvictWorker(worker);
      } else {
        this.finish(worker, 'failed', String(error));
      }
      throw error;
    }
    return { worker_id: workerId, state: worker.state, ...(target ? { accepted: true, thread_target: target } : {}) };
  }

  // The host can route follow-ups before bind returns. Publish the barrier before the RPC,
  // and keep it until the driver accepts the original assignment, including on rebind.
  private async startThread<T>(workerId: string, start: () => Promise<T>): Promise<T> {
    if (this.threadStarts.has(workerId)) throw new Error('Worker is already starting a thread.');
    const controller = new AbortController();
    const pending = Promise.resolve().then(async () => {
      controller.signal.throwIfAborted();
      try {
        return await start();
      } finally {
        controller.signal.throwIfAborted();
      }
    });
    this.threadStarts.set(workerId, { ready: pending.then(() => true, () => false), controller });
    try {
      return await pending;
    } finally {
      this.threadStarts.delete(workerId);
    }
  }

  /** Handle `delegate_worker` MCP calls for the current root session. */
  async delegate(args: Record<string, unknown>, callId: string, signal: AbortSignal): Promise<Record<string, unknown>> {
    const action = String(args.action ?? (args.worker_id ? 'send' : 'start'));
    const threadTarget = typeof args.thread_target === 'string' ? args.thread_target.trim() : '';
    if ('thread_target' in args && !threadTarget) throw new Error('thread_target must be a non-empty thread reference.');
    if (action !== 'start') {
      const workerId = String(args.worker_id ?? '');
      const worker = this.workers.get(workerId) ?? this.persistence.hydrate(this.workers, workerId);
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
        const send = () => this.send(worker, prompt, threadTarget, callId, signal);
        return await (threadTarget ? this.startThread(workerId, send) : send());
      } finally {
        worker.switching = false;
        this.maybeEvictWorker(worker);
      }
    }

    // action === 'start'
    const config = this.options.getConfig();
    const requestedModel = typeof args.model === 'string' ? args.model.trim() || undefined : undefined;
    const requestedReasoningEffort = typeof args.reasoning_effort === 'string' ? args.reasoning_effort.trim() || undefined : undefined;
    const decision = resolveCliWorkerSelection(config, this.options.getWorkerCatalog?.(), {
      runtime: typeof args.runtime === 'string' ? args.runtime : undefined,
      model: requestedModel,
      reasoningEffort: requestedReasoningEffort,
    });
    if (!decision.ok) return { ...decision };
    const { runtime } = decision;
    const label = typeof args.label === 'string' && args.label.trim() ? args.label.trim() : `${runtime}-worker`;
    const prompt = String(args.prompt ?? '');
    if (!prompt.trim()) throw new Error('prompt is required to start a delegated worker.');
    const cwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : (config.workspace ?? process.cwd());

    const acpLaunch = isCustomAcpWorkerRuntime(runtime)
      ? this.options.resolveAcpLaunch?.(runtime)
      : undefined;
    if (isCustomAcpWorkerRuntime(runtime) && !acpLaunch) {
      throw new Error(`Custom ACP worker runtime "${runtime}" is not configured on this node.`);
    }

    const workerId = `w_${randomUUID().slice(0, 12)}`;
    const handle = this.persistence.create(
      this.workers,
      {
        workerId,
        agentId: this.options.agentId,
        label,
        runtime,
        ...(acpLaunch ? { runtimeDisplayName: acpLaunch.display_name } : {}),
        cwd,
        ...(requestedModel ? { requestedModel } : {}),
        ...(requestedReasoningEffort ? { requestedReasoningEffort } : {}),
        hadThreadOrigin: Boolean(threadTarget),
        activeCallId: callId,
      },
      { dispatchTurn: this.options.getActiveTurn?.() },
    );
    this.emitWorkerChange(handle, callId);

    try {
      if (threadTarget) {
        await this.startThread(workerId, async () => {
          await this.bind(handle, threadTarget, callId, signal);
          await this.launch(handle, prompt);
        });
      } else {
        await this.launch(handle, prompt);
      }
    } catch (error) {
      if (error instanceof ThreadStartCancelled) {
        await this.closeWorkerRuntime(handle);
        throw error;
      }
      handle.state = 'failed';
      this.inspection.finish(handle, String(error));
      this.persistWorker(handle);
      this.emitWorkerChange(handle, callId);
      await this.closeWorkerRuntime(handle);
      if (handle.thread) await this.undelegate(handle, 'undelegate', randomUUID(), new AbortController().signal);
      this.maybeEvictWorker(handle);
      throw error;
    }

    const { resolvedModel, reasoningEffort } = handle.runtimeFingerprint ?? {};
    return {
      worker_id: workerId, label, runtime, state: handle.state,
      ...(handle.runtimeDisplayName ? { runtime_display_name: handle.runtimeDisplayName } : {}),
      ...(resolvedModel ? { model: resolvedModel } : {}),
      ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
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

    const threadBridge = handle.hadThreadOrigin || handle.thread
      ? createWorkerThreadBridge({
          workerId,
          getThread: () => handle.thread,
          flushConsumed: () => this.flushThreadConsumed(handle),
          onProductCall: async (method, args, callId, signal) => {
            const result = await this.options.onProductCall(method, args, callId, signal);
            if (method === 'worker.thread.report' && (result as { ok?: boolean })?.ok !== false) {
              this.inspection.waits.report(workerId, args.kind);
            }
            return result;
          },
          onHandbackReleased: (expectedThread, receipt) => {
            if (handle.thread !== expectedThread) return;
            // Revoke immediately. Only turn_end knows the cost of this turn.
            this.inspection.waits.report(workerId, undefined);
            this.threadConsumption.clear(workerId);
            handle.thread = undefined;
            handle.pendingHandback = {
              worker_id: workerId,
              thread_target: expectedThread.target,
              status: receipt.status,
              summary: receipt.summary,
              worth_remembering: receipt.worth_remembering,
              replayed_count: receipt.replayed_count,
            };
          },
        })
      : undefined;

    const computerCall = this.options.computer && config.toolAllowlist?.includes('computer_use')
      ? createWorkerComputerCall({
          agentId: this.options.agentId,
          rootSessionId: this.options.rootSessionId,
          getConfig: this.options.getConfig,
          getDispatchTurn: () => handle.dispatchTurn,
          computer: this.options.computer,
          computerGate: this.options.computerGate,
          surfaceLock: this.options.surfaceLock,
        })
      : undefined;

    const bridge = await workerReportBridge(
      async (reportId, message) => {
        const clean = this.options.redact ? this.options.redact(message) : message;
        this.inspection.report(handle, reportId, clean);
        this.persistence.recordReport(handle, reportId, clean);
        this.workRecorder.appendEvent(
          handle,
          'assistant/message',
          {
            turn: 1,
            message: { id: reportId, content: [{ type: 'text', text: clean }] },
          },
          this.nowMs(),
        );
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
        ? `You are a delegated thread worker (${label}) for Crewden Agent ${this.options.agentId}. Use thread_read and thread_reply for your assigned thread and parent_report for internal updates. If direct follow-up still fits the matter and participants' intent, end your turn and wait without polling. Use thread_handback only when the parent should take over. All thread tools then remain inactive until an explicit reassignment.\n\n${threadRepresentationGuidance}\n${threadInteraction}${skillCtx.instructionsSuffix}`
        : `You are a delegated background worker (${label}) for Crewden Agent ${this.options.agentId}. Report major milestones via send_message and return a concise final result when done.\n${workerScope}${skillCtx.instructionsSuffix}`;

      const runtimeFingerprint = this.computeRuntimeFingerprint(handle, isResume);
      const { model: modelOverride, reasoningEffort: effortOverride } = runtimeFingerprint;
      handle.configDirty = false;
      handle.runtimeFingerprint = runtimeFingerprint;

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
        onPermission: this.options.onPermission
          ? (action, signal) =>
              this.inspection.waits.permission(workerId, () => this.options.onPermission!(action, signal, {
                workerId: handle.workerId,
                label: handle.label,
                runtime,
                ...(acpLaunch?.display_name ? { runtimeDisplayName: acpLaunch.display_name } : {}),
              }))
          : undefined,
        onReport: async (reportId, message) => {
          const clean = this.options.redact ? this.options.redact(message) : message;
          this.inspection.report(handle, reportId, clean);
          this.persistence.recordReport(handle, reportId, clean);
          this.options.onWorkChanged(this.options.rootSessionId);
        },
        onDetail: async (_id, detail: RuntimeWorkerDetail) => {
          if (isValidCliModelOutputDetail(detail)) this.flushThreadConsumed(handle);
          this.inspection.detail(handle, detail);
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
      handle.resolvedModel = runtimeFingerprint.resolvedModel;
      handle.resolvedReasoningEffort = runtimeFingerprint.reasoningEffort;
      if (driver.sessionId) {
        handle.cliSessionId = driver.sessionId;
        this.persistWorker(handle);
      }
      return driver;
    } catch (error) {
      await bridge.close().catch(() => {});
      throw error;
    }
  }

  private async launch(handle: ManagedWorkerHandle, prompt: string) {
    await this.warmPool.prepareForLaunch(handle.workerId);
    const start = this.threadStarts.get(handle.workerId);
    start?.controller.signal.throwIfAborted();
    const driver = await this.openWorkerRuntime(handle, false);
    start?.controller.signal.throwIfAborted();
    handle.state = 'running';
    this.persistWorker(handle);
    this.emitWorkerChange(handle, handle.activeCallId);
    this.inspection.assignment(handle, prompt);
    if (handle.thread) await driver.send(prompt);
    else void driver.send(prompt).catch(error => this.finish(handle, 'failed', String(error)));
  }

  /** Gently invalidate warm or running custom ACP workers whose launch configuration changed. */
  syncAcpLaunches(): void {
    syncWorkerAcpLaunches({
      workers: this.workers.values(),
      executableOverrides: this.options.executableOverrides,
      resolveAcpLaunch: this.options.resolveAcpLaunch,
      closeIdleWorker: (worker) => {
        void this.closeWorkerRuntime(worker).catch(() => {});
      },
    });
  }

  /** Handle `read_worker` MCP calls. */
  async read(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.inspection.read(args);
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
    const pending = this.threadStarts.get(params.workerId);
    const ready = !pending || await pending.ready;
    const worker = this.workers.get(params.workerId);
    if (!ready || !worker || !worker.thread || worker.thread.canonical !== params.threadTarget ||
        (params.bindingCreatedAt !== undefined && worker.thread.bindingCreatedAt !== params.bindingCreatedAt)) {
      const state = worker?.state ?? this.persistence.lookupColdState(params.workerId);
      return { delivered: false, state };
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
      this.persistWorker(worker);
      const driver = await this.ensureWorkerDriver(worker, wasRunning);
      if (messageId && !wasRunning) this.threadConsumption.recordPending(worker.workerId, messageId);
      this.inspection.threadInput(worker, mode, params.text);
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
    const worker = this.workers.get(workerId) ?? this.persistence.hydrate(this.workers, workerId);
    if (!worker) return { stopped: false, state: 'missing' };
    this.threadStarts.get(workerId)?.controller.abort(new ThreadStartCancelled());
    this.threadConsumption.clear(workerId);
    worker.thread = undefined;
    await worker.driver?.stop().catch(() => {});
    await this.closeWorkerRuntime(worker);
    worker.state = 'interrupted';
    this.persistWorker(worker);
    this.emitWorkerChange(worker, worker.activeCallId);
    this.maybeEvictWorker(worker);
    return { stopped: true, state: worker.state };
  }

  async releaseThread(workerId: string): Promise<{ released: true }> {
    if (this.threadStarts.has(workerId)) {
      await this.stopThread(workerId);
      return { released: true };
    }
    const worker = this.workers.get(workerId);
    if (worker) {
      this.threadConsumption.clear(workerId);
      worker.thread = undefined;
      await this.closeWorkerRuntime(worker);
      this.maybeEvictWorker(worker);
    }
    return { released: true };
  }

  listWorkChildren(afterId?: string, limit?: number): RuntimeWorkCatalog {
    return this.workRecorder.listWorkChildren(this.workers.values(), afterId, limit);
  }

  workChildPage(childId: string, afterSeq = -1, limit?: number): RuntimeWorkPage {
    return this.workRecorder.workChildPage(this.persistence.store ? childId : this.workers.get(childId), afterSeq, limit);
  }

  hasActiveWorkers(): boolean {
    return [...this.workers.values()].some(w => w.thread || w.state === 'starting' || w.state === 'running');
  }

  /** Close idle worker subprocesses and report bridges while retaining resumable `cliSessionId` state in SQLite. */
  async closeIdle(): Promise<void> {
    const idle = [...this.workers.values()].filter(w => w.state !== 'starting' && w.state !== 'running');
    await Promise.allSettled(idle.map(w => this.closeWorkerRuntime(w)));
    for (const w of idle) this.maybeEvictWorker(w);
  }

  async closeAll(): Promise<void> {
    const list = [...this.workers.values()];
    await Promise.allSettled(list.map(w => this.closeWorkerRuntime(w)));
    for (const w of list) this.maybeEvictWorker(w);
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
