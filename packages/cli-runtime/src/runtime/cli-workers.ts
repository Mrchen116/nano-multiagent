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
import { openCliWorker, type CliEndState } from '../drivers/drivers.js';
import { workerReportBridge, type WorkerThreadBridge } from '../drivers/report-bridge.js';
import { buildCliSkillContext } from '../drivers/cli-skills.js';
import { resolveWorkerDispatch } from '../drivers/policy.js';
import type { WorkerPermissionHandler } from '../drivers/worker-permissions.js';
import type { HostEventLedger } from '../ledger/event-ledger.js';
import type { HostComputerExecutor } from '../mcp/host-gateway.js';
import type { ComputerSurface, NodeSurfaceLockCoordinator } from '../computer/surface-lock.js';

interface ManagedWorkerHandle {
  workerId: string;
  rootSessionId: string;
  agentId: string;
  label: string;
  runtime: ExternalCliMainRuntime;
  runtimeDisplayName?: string;
  cwd: string;
  threadTarget?: string;
  state: 'starting' | 'running' | 'completed' | 'interrupted' | 'failed';
  activeCallId: string;
  launchedTurns: Set<string>;
  cliSessionId?: string;
  lastSummary: string;
  reports: Array<{ id: string; time: number; text: string }>;
  events: Array<{ seq: number; time: number; type: string; data: Record<string, unknown> }>;
  driver?: Awaited<ReturnType<typeof openCliWorker>>;
  bridge?: Awaited<ReturnType<typeof workerReportBridge>>;
}

export interface LocalCliWorkersOptions {
  agentId: string;
  rootSessionId: string;
  getConfig: () => AgentConfiguration;
  ledger: HostEventLedger;
  onWorkChanged: (sessionId: string) => void;
  onProductCall: (
    method: ProductCallMethod,
    args: Record<string, unknown>,
    callId: string,
    signal: AbortSignal,
  ) => Promise<unknown>;
  onWorkerCallback: (workerId: string, label: string, state: CliEndState, text: string) => void;
  onPermission?: WorkerPermissionHandler;
  computer?: HostComputerExecutor;
  surfaceLock?: NodeSurfaceLockCoordinator;
  executableOverrides?: Partial<Record<ExternalCliMainRuntime, string>>;
  resolveAcpLaunch?: (runtime: ExternalCliMainRuntime) => ResolvedAcpWorkerLaunchConfig | undefined;
  redact?: (text: string) => string;
  redactJson?: <T>(value: T) => T;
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

  constructor(private readonly options: LocalCliWorkersOptions) {}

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

  /** Handle `delegate_worker` MCP calls (`start`, `send`, `stop`). */
  async delegate(args: Record<string, unknown>, callId: string, signal: AbortSignal): Promise<Record<string, unknown>> {
    const action = String(args.action ?? (args.worker_id ? 'send' : 'start'));
    if (action === 'stop') {
      const workerId = String(args.worker_id ?? '');
      const worker = this.workers.get(workerId);
      if (!worker) throw new Error(`Unknown worker: ${workerId}`);
      await worker.driver?.stop().catch(() => {});
      worker.state = 'interrupted';
      this.emitWorkerChange(worker, callId);
      return { worker_id: workerId, state: worker.state };
    }

    if (action === 'send') {
      const workerId = String(args.worker_id ?? '');
      const prompt = String(args.prompt ?? args.message ?? '');
      if (!prompt.trim()) throw new Error('prompt is required to send to worker');
      const worker = this.workers.get(workerId);
      if (!worker || !worker.driver) throw new Error(`Worker ${workerId} is not active.`);
      worker.state = 'running';
      worker.activeCallId = callId;
      this.emitWorkerChange(worker, callId);
      await worker.driver.send(prompt);
      return { worker_id: workerId, state: worker.state };
    }

    // action === 'start'
    const config = this.options.getConfig();
    const runtime = this.resolveAllowedRuntime(typeof args.runtime === 'string' ? args.runtime : undefined);
    const label = typeof args.label === 'string' && args.label.trim() ? args.label.trim() : `${runtime}-worker`;
    const prompt = String(args.prompt ?? '');
    if (!prompt.trim()) throw new Error('prompt is required to start a delegated worker.');
    const cwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : (config.workspace ?? process.cwd());
    const threadTarget = typeof args.thread_target === 'string' && args.thread_target.trim() ? args.thread_target.trim() : undefined;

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

    const workerId = `w_${randomUUID().slice(0, 12)}`;
    const handle: ManagedWorkerHandle = {
      workerId,
      rootSessionId: this.options.rootSessionId,
      agentId: this.options.agentId,
      label,
      runtime,
      ...(acpLaunch ? { runtimeDisplayName: acpLaunch.display_name } : {}),
      cwd,
      threadTarget,
      state: 'starting',
      activeCallId: callId,
      launchedTurns: new Set<string>(),
      lastSummary: '',
      reports: [],
      events: [],
    };
    this.workers.set(workerId, handle);
    this.emitWorkerChange(handle, callId);

    if (threadTarget) {
      await this.options.onProductCall(
        'thread_delegation.bind',
        {
          worker_id: workerId,
          label,
          runtime,
          ...(acpLaunch ? { runtime_display_name: acpLaunch.display_name } : {}),
          thread_target: threadTarget,
        },
        callId,
        signal,
      );
    }

    const threadBridge: WorkerThreadBridge | undefined = threadTarget
      ? {
          callTool: async (tool, toolArgs, toolCallId, toolSignal) => {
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
            return [{ type: 'text', text: typeof res === 'string' ? res : JSON.stringify(res) }];
          },
        }
      : undefined;

    const computerCall = this.options.computer && config.toolAllowlist?.includes('computer_use')
      ? async (computerArgs: unknown, computerSignal: AbortSignal) => {
          const parsed = computerArgs as { surface: ComputerSurface; action: string; input?: Record<string, unknown> };
          const lease = this.options.surfaceLock
            ? await this.options.surfaceLock.acquire(parsed.surface, computerSignal)
            : undefined;
          try {
            return await this.options.computer!.execute(parsed, computerSignal);
          } finally {
            lease?.release();
          }
        }
      : undefined;

    const bridge = await workerReportBridge(
      async (reportId, message) => {
        handle.reports.push({ id: reportId, time: Date.now(), text: message });
        this.appendWorkerEvent(handle, 'assistant/message', {
          turn: 1,
          message: { id: reportId, content: [{ type: 'text', text: message }] },
        });
        this.options.onWorkChanged(this.options.rootSessionId);
      },
      computerCall,
      undefined,
      threadBridge,
    );
    handle.bridge = bridge;

    const skillCtx = await buildCliSkillContext(config, runtime, { includeRootOnly: false });
    const baseInstructions = threadTarget
      ? `You are a delegated thread worker (${label}) for Nano Agent ${this.options.agentId}. Use thread_read/thread_reply/parent_report/thread_handback to collaborate on your assigned thread.${skillCtx.instructionsSuffix}`
      : `You are a delegated background worker (${label}) for Nano Agent ${this.options.agentId}. Report major milestones via send_message and return a concise final result when done.${skillCtx.instructionsSuffix}`;

    const modelOverride = typeof args.model === 'string' && args.model.trim()
      ? args.model.trim()
      : config.workerPolicy?.runtime_models?.[runtime]?.default_model ?? undefined;
    const effortOverride = typeof args.reasoning_effort === 'string' && args.reasoning_effort.trim()
      ? args.reasoning_effort.trim()
      : config.workerPolicy?.runtime_models?.[runtime]?.reasoning_effort ?? undefined;

    const driver = await openCliWorker({
      runtime,
      acpLaunch,
      redact: this.options.redact,
      cwd,
      model: modelOverride,
      reasoningEffort: effortOverride,
      instructions: baseInstructions,
      mcp: bridge.mcp,
      computer: bridge.computer,
      thread: bridge.thread,
      addDirs: skillCtx.addDirs,
      executableOverride: this.options.executableOverrides?.[runtime],
      onPermission: this.options.onPermission,
      onReport: async (reportId, message) => {
        const clean = this.options.redact ? this.options.redact(message) : message;
        handle.reports.push({ id: reportId, time: Date.now(), text: clean });
        this.options.onWorkChanged(this.options.rootSessionId);
      },
      onDetail: async (_id, detail: RuntimeWorkerDetail) => {
        this.recordWorkerDetail(handle, detail, handle.activeCallId);
      },
      onEnd: async (_id, state: CliEndState, text: string, usage?: number | WorkUsage | null) => {
        const clean = this.options.redact ? this.options.redact(text) : text;
        handle.state = state;
        handle.lastSummary = clean;
        const totalTokens = typeof usage === 'number' ? usage : (usage?.total_tokens ?? null);
        this.emitWorkerChange(handle, callId, undefined, { id: randomUUID(), totalTokens });
        this.options.onWorkerCallback(workerId, label, state, clean);
      },
    });
    handle.driver = driver;
    handle.cliSessionId = driver.sessionId;
    handle.state = 'running';
    this.emitWorkerChange(handle, callId);

    void driver.send(prompt).catch(error => {
      handle.state = 'failed';
      const rawMsg = error instanceof Error ? error.message : String(error);
      handle.lastSummary = this.options.redact ? this.options.redact(rawMsg) : rawMsg;
      this.emitWorkerChange(handle, callId);
      this.options.onWorkerCallback(workerId, label, 'failed', handle.lastSummary);
    });

    return {
      worker_id: workerId,
      label,
      runtime,
      state: handle.state,
      ...(threadTarget ? { thread_target: threadTarget } : {}),
    };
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
      summary: w.lastSummary,
      reports: w.reports,
    };
  }

  /** Deliver a follow-up thread user message or fallback notice to a thread-bound worker. */
  async deliverThread(params: { workerId: string; text: string }): Promise<{ delivered: boolean; state: ManagedWorkerHandle['state'] | 'missing' }> {
    const worker = this.workers.get(params.workerId);
    if (!worker || !worker.driver) return { delivered: false, state: worker?.state ?? 'missing' };
    try {
      worker.state = 'running';
      await worker.driver.send(params.text);
      return { delivered: true, state: worker.state };
    } catch {
      return { delivered: false, state: worker.state };
    }
  }

  async stopThread(workerId: string): Promise<{ stopped: boolean; state: ManagedWorkerHandle['state'] | 'missing' }> {
    const worker = this.workers.get(workerId);
    if (!worker) return { stopped: false, state: 'missing' };
    await worker.driver?.stop().catch(() => {});
    worker.state = 'interrupted';
    return { stopped: true, state: worker.state };
  }

  async releaseThread(workerId: string): Promise<{ released: true }> {
    const worker = this.workers.get(workerId);
    if (worker) {
      await worker.driver?.close().catch(() => {});
      await worker.bridge?.close().catch(() => {});
      worker.driver = undefined;
      worker.bridge = undefined;
    }
    return { released: true };
  }

  listWorkChildren(): RuntimeWorkCatalog {
    return {
      children: [...this.workers.values()].map(w => ({
        kind: 'child',
        nativeWorker: true,
        id: w.workerId,
        parentId: w.rootSessionId,
        label: w.label,
        mode: w.runtime,
        depth: 1,
        activity: w.state,
        throughSeq: w.events.length,
        modelVersion: '0:0',
      })),
    };
  }

  workChildPage(childId: string, afterSeq = -1): RuntimeWorkPage {
    const w = this.workers.get(childId);
    const normalized = Math.max(-1, afterSeq);
    const events = w ? w.events.filter(e => e.seq > normalized) : [];
    const throughSeq = events.length > 0 ? events.at(-1)!.seq : normalized;
    return {
      durable: true,
      events,
      modelRuns: [],
      modelVersion: '0:0',
      throughSeq,
      more: false,
    };
  }

  hasActiveWorkers(): boolean {
    return [...this.workers.values()].some(w => w.state === 'starting' || w.state === 'running');
  }

  async closeAll(): Promise<void> {
    const list = [...this.workers.values()];
    await Promise.allSettled(
      list.map(async w => {
        await w.driver?.close().catch(() => {});
        await w.bridge?.close().catch(() => {});
      }),
    );
  }

  private appendWorkerEvent(worker: ManagedWorkerHandle, type: string, data: Record<string, unknown>): void {
    const seq = worker.events.length;
    worker.events.push({ seq, time: Date.now(), type, data });
  }

  private sanitizeStructured<T>(value: T): T {
    if (this.options.redactJson) return this.options.redactJson(value);
    const redact = this.options.redact;
    if (!redact) return value;
    const walk = (item: unknown): unknown => {
      if (typeof item === 'string') return redact(item);
      if (Array.isArray(item)) return item.map(walk);
      if (item && typeof item === 'object') {
        return Object.fromEntries(Object.entries(item as Record<string, unknown>).map(([k, v]) => [k, walk(v)]));
      }
      return item;
    };
    return walk(value) as T;
  }

  private recordWorkerDetail(worker: ManagedWorkerHandle, rawDetail: RuntimeWorkerDetail, callId: string): void {
    const detail = this.sanitizeStructured(rawDetail);
    const fact = detail.fact;
    if (fact.type === 'turn_started' && detail.turnId && !worker.launchedTurns.has(detail.turnId)) {
      worker.launchedTurns.add(detail.turnId);
      this.emitWorkerChange(worker, callId, undefined, undefined, { callId, turnId: detail.turnId });
    }
    if (fact.type === 'message' && typeof fact.payload.text === 'string') {
      const role = fact.payload.role === 'user' ? 'user/message' : 'assistant/message';
      this.appendWorkerEvent(
        worker,
        role,
        role === 'user/message'
          ? { id: randomUUID(), source: { kind: 'system' }, content: [{ type: 'text', text: fact.payload.text }] }
          : { turn: 1, message: { id: randomUUID(), content: [{ type: 'text', text: fact.payload.text }] } },
      );
    }
    this.emitWorkerChange(worker, callId, detail as unknown as Record<string, unknown>);
  }

  private emitWorkerChange(
    worker: ManagedWorkerHandle,
    callId: string,
    detail?: Record<string, unknown>,
    turnUsage?: { id: string; totalTokens: number | null },
    launch?: { callId: string; turnId: string },
  ): void {
    this.options.ledger.recordWorkerChange(this.options.rootSessionId, {
      id: randomUUID(),
      time: Date.now(),
      workerId: worker.workerId,
      rootId: worker.rootSessionId,
      callId,
      label: worker.label,
      runtime: worker.runtime,
      ...(worker.runtimeDisplayName ? { runtimeDisplayName: worker.runtimeDisplayName } : {}),
      state: worker.state,
      ...(detail ? { detail } : {}),
      ...(turnUsage ? { turnUsage } : {}),
      ...(launch ? { launch } : {}),
    });
    this.options.onWorkChanged(this.options.rootSessionId);
  }
}
