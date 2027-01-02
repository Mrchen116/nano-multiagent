import { decodeRelayInput } from '@nano/product-contracts/im-chat-http';
import type { ProtocolFrame } from '@nano/channels';
import type { AgentConfiguration, RuntimePort, TaskWaitInspection } from '@nano/product-contracts';
import type { EventInboxStore } from './event-inbox.js';
import type { ManagedEventSources } from './event-sources.js';
import { GlobalAgent } from './global-agent.js';
import type { InboxStore } from './inbox.js';
import { ProactiveCoordinator } from './proactive-coordinator.js';
import type { AttachmentDownloader, AttachmentUploader, ScreenshotUploader } from './screenshot-delivery.js';
import type { NodeStore } from './store.js';
import { TaskContext } from './task-context.js';
import { TaskExecution } from './task-execution.js';
import { TaskManagedSchedules } from './task-managed-schedules.js';

export interface PersonalAssistantRelayPort {
  readonly ready?: boolean;
  request(type: string, payload: Record<string, unknown>): Promise<ProtocolFrame>;
}

export interface PersonalAssistantProactiveOptions {
  available(agentId: string): boolean;
  onError?(error: unknown): void;
  reviewQuietMs?: number;
  nightlyQuietMs?: number;
}

export interface PersonalAssistantTaskGatewayHooks {
  onGatewayFrame(frame: { type: string; payload: unknown }): void;
  taskRuntimeHooks: {
    validateWait(input: Record<string, unknown>): Promise<TaskWaitInspection>;
  };
}

export interface PersonalAssistantRuntimeOptions<
  TProactive extends false | PersonalAssistantProactiveOptions = false | PersonalAssistantProactiveOptions,
> {
  nodeId: string;
  ownerId: string;
  agents: AgentConfiguration[];
  store: NodeStore;
  inbox: InboxStore;
  runtime: RuntimePort;
  relay: PersonalAssistantRelayPort;
  taskContextRelay?: { request(type: string, payload: Record<string, unknown>): Promise<ProtocolFrame> };
  image(url: string, agentId: string): Promise<string>;
  onError(error: unknown): void;
  drain?(sessionId: string): Promise<void>;
  clockNow?(): number;
  uploadScreenshot?: ScreenshotUploader;
  stageExternalImage?: ScreenshotUploader;
  stageExternalFile?: AttachmentUploader;
  uploadAttachment?: AttachmentUploader;
  downloadAttachment?: AttachmentDownloader;
  onWork?(): void;
  onProgress?(agentId:string,value?:Omit<import('@nano/product-contracts').NodeProgress,'revision'>):void;
  authorityEpoch?(): number | undefined;
  eventSources?: {
    eventInbox: EventInboxStore;
    managedEventSources?: ManagedEventSources;
  };
  proactive: TProactive;
}

export interface PersonalAssistantLogicalTickOptions {
  /** Run ProactiveCoordinator tick when proactive is enabled (defaults to `true`). */
  runProactive?: boolean;
  /** Drain GlobalAgent background inbox queues around the tick (defaults to `false`). */
  runBackground?: boolean;
  /** Optional host step run after event-cue expiry and before proactive tick (e.g., Node Heartbeat). */
  beforeProactive?: () => Promise<void> | void;
}

export interface PersonalAssistantRuntime<
  TProactive extends ProactiveCoordinator | undefined = ProactiveCoordinator | undefined,
> {
  readonly globalAgent: GlobalAgent;
  readonly taskContext: TaskContext;
  readonly tasks: TaskExecution;
  readonly managedSchedules: TaskManagedSchedules;
  readonly proactive: TProactive;
  /** Switch GlobalAgent, TaskExecution, and ProactiveCoordinator onto the same logical clock atomically. */
  useClock(now: () => number): void;
  /** Run one canonical PA logical-clock tick across event-cue expiry, optional background drains, and proactive windows. */
  tickLogicalClock(
    nowMs: number,
    options?: PersonalAssistantLogicalTickOptions,
  ): Promise<{ expiredEventCues: number }>;
  /** Start background wall-clock watchers (TaskExecution expiry watcher and ProactiveCoordinator). */
  startWatchers(onError?: (error: unknown) => void): void;
  /** Stop background watchers without stopping GlobalAgent (preserves Node shutdown order around runtime.shutdown). */
  stopWatchers(): Promise<void>;
  /** Idempotently stop watchers and GlobalAgent cleanly. */
  stop(): Promise<void>;
  /** Invalidate task state for existing sessions. */
  handleTaskExecutionChanged(agentId: string): Promise<void>;
  /** Reconcile persisted task-managed schedules against IM after startup or reconnect. */
  reconcileManagedSchedules(agentIds?: readonly string[]): Promise<void>;
  /** Validate a schedule-backed task wait through TaskExecution. */
  validateTaskWait(input: { agent_id: string; conversation_id: string; schedule_id: string; bound_session_id?: string }): Promise<TaskWaitInspection>;
  /** Build gateway frame and wait-validation hooks for offline EvaluationChat hosts. */
  evaluationGatewayHooks(options?: {
    defaultAgentId?: string;
    onError?: (error: unknown) => void;
  }): PersonalAssistantTaskGatewayHooks;
}

/**
 * Assemble and cross-wire the canonical Personal Assistant runtime components.
 *
 * Shared by production Node (`apps/node`) and offline evaluation harnesses (`evals/`)
 * so task execution, task context, proactive scheduling, logical clock handoff, and
 * gateway hooks stay aligned by construction.
 *
 * Args:
 *   options: Host ports, optional production adapters, and explicit proactive configuration.
 * Returns:
 *   Assembled PA runtime handle exposing core services and unified lifecycle methods.
 */
export function assemblePersonalAssistantRuntime(
  options: PersonalAssistantRuntimeOptions<PersonalAssistantProactiveOptions>,
): PersonalAssistantRuntime<ProactiveCoordinator>;
export function assemblePersonalAssistantRuntime(
  options: PersonalAssistantRuntimeOptions<false>,
): PersonalAssistantRuntime<undefined>;
export function assemblePersonalAssistantRuntime(
  options: PersonalAssistantRuntimeOptions,
): PersonalAssistantRuntime;
export function assemblePersonalAssistantRuntime(
  options: PersonalAssistantRuntimeOptions,
): PersonalAssistantRuntime {
  let readClockNow: () => number = options.clockNow ?? (() => Date.now());
  options.inbox.useClock(() => readClockNow());
  let proactive: ProactiveCoordinator | undefined;

  // Bind late-resolved callbacks through closures so construction order cannot leave stale hooks.
  let tasks!: TaskExecution;
  let taskContext!: TaskContext;

  const managedSchedules = new TaskManagedSchedules({
    nodeId: options.nodeId,
    agents: options.agents,
    store: options.store,
    runtime: options.runtime,
    relay: options.relay,
    clockNow: () => readClockNow(),
    onError: options.onError,
  });

  const globalAgent = new GlobalAgent({
    nodeId: options.nodeId,
    ownerId: options.ownerId,
    agents: options.agents,
    store: options.store,
    inbox: options.inbox,
    runtime: options.runtime,
    relay: options.relay,
    image: options.image,
    ...(options.uploadScreenshot ? { uploadScreenshot: options.uploadScreenshot } : {}),
    ...(options.stageExternalImage ? { stageExternalImage: options.stageExternalImage } : {}),
    ...(options.stageExternalFile ? { stageExternalFile: options.stageExternalFile } : {}),
    ...(options.uploadAttachment ? { uploadAttachment: options.uploadAttachment } : {}),
    ...(options.downloadAttachment ? { downloadAttachment: options.downloadAttachment } : {}),
    onError: options.onError,
    onProgress:options.onProgress,
    ...(options.onWork ? { onWork: options.onWork } : {}),
    ...(options.authorityEpoch ? { authorityEpoch: options.authorityEpoch } : {}),
    onProactiveActivity: agentId => proactive?.recordActivity(agentId),
    clockNow: () => readClockNow(),
    taskStop: (binding, input) => tasks.stop(binding, input),
    managedSchedules,
  });

  taskContext = new TaskContext({
    nodeId: options.nodeId,
    ownerId: options.ownerId,
    agents: options.agents,
    store: options.store,
    inbox: options.inbox,
    runtime: options.runtime,
    relay: options.taskContextRelay ?? options.relay,
    refreshSources: agentId => globalAgent.prepareSystemContext(agentId),
    settlePersonalInputs: (agentId, sessionId) => globalAgent.settleSyncedTaskContext(agentId, sessionId),
  });
  globalAgent.attachTaskContext(taskContext);

  if (options.eventSources) {
    globalAgent.attachEventSources(
      options.eventSources.eventInbox,
      options.eventSources.managedEventSources,
    );
  }

  tasks = new TaskExecution({
    authorityEpoch: options.authorityEpoch,
    nodeId: options.nodeId,
    ownerId: options.ownerId,
    agents: options.agents,
    store: options.store,
    runtime: options.runtime,
    relay: options.relay,
    context: binding => taskContext.prepare({
      sessionId: binding.sessionId,
      agentId: binding.agentId,
      ownerId: binding.ownerId,
    }),
    drain: options.drain ?? (async () => {}),
    reconcileManagedSchedules: agentId => managedSchedules.reconcileAgent(agentId),
  });

  if (options.proactive !== false) {
    proactive = new ProactiveCoordinator({
      ownerId: options.ownerId,
      agents: options.agents,
      store: options.store,
      inbox: options.inbox,
      runtime: options.runtime,
      binding: agent => globalAgent.heartbeatBinding(agent),
      available: options.proactive.available,
      syncObservations: (agent, binding) => globalAgent.syncProactiveObservations(agent, binding),
      onError: options.proactive.onError ?? options.onError,
      ...(options.proactive.reviewQuietMs !== undefined ? { reviewQuietMs: options.proactive.reviewQuietMs } : {}),
      ...(options.proactive.nightlyQuietMs !== undefined ? { nightlyQuietMs: options.proactive.nightlyQuietMs } : {}),
    });
  }

  const stopWatchers = async (): Promise<void> => {
    tasks.stopExpiryWatcher();
    if (proactive) {
      await proactive.stop();
    }
  };

  const handleTaskExecutionChanged = (agentId: string) => tasks.changed(agentId);

  const validateTaskWait = (input: {
    agent_id: string;
    conversation_id: string;
    schedule_id: string;
    bound_session_id?: string;
  }): Promise<TaskWaitInspection> => tasks.inspect(input);

  return {
    globalAgent,
    taskContext,
    tasks,
    managedSchedules,
    proactive,
    useClock(now: () => number): void {
      readClockNow = now;
      options.inbox.useClock(now);
      tasks.useClock(now);
      managedSchedules.useClock(now);
      proactive?.useClock(now);
    },
    async tickLogicalClock(
      nowMs: number,
      tickOptions?: PersonalAssistantLogicalTickOptions,
    ): Promise<{ expiredEventCues: number }> {
      const runProactive = tickOptions?.runProactive ?? true;
      const runBackground = tickOptions?.runBackground ?? false;
      const expiredEventCues = await tasks.expireDueEventCues(nowMs);
      if (runBackground) {
        await globalAgent.tickBackground();
      }
      if (tickOptions?.beforeProactive) {
        await tickOptions.beforeProactive();
      }
      if (runProactive && proactive) {
        await proactive.tick(nowMs);
        if (runBackground) {
          await globalAgent.tickBackground();
        }
      }
      return { expiredEventCues };
    },
    startWatchers(onError?: (error: unknown) => void): void {
      tasks.startExpiryWatcher(onError ?? options.onError);
      proactive?.start();
    },
    stopWatchers,
    async stop(): Promise<void> {
      await stopWatchers();
      await globalAgent.stop();
    },
    handleTaskExecutionChanged,
    reconcileManagedSchedules: (agentIds?: readonly string[]) => managedSchedules.reconcileAll(agentIds),
    validateTaskWait,
    evaluationGatewayHooks(hookOptions?: {
      defaultAgentId?: string;
      onError?: (error: unknown) => void;
    }): PersonalAssistantTaskGatewayHooks {
      const fallbackAgentId = hookOptions?.defaultAgentId ?? options.agents[0]?.agentId;
      return {
        onGatewayFrame(frame: { type: string; payload: unknown }): void {
          // EvaluationChat loops system notices back through the same chat entry as a live node.
          if (frame.type === 'relay.message') {
            const input = decodeRelayInput(frame.payload);
            if (input.message.sender_type === 'system' && input.message.system_notice?.kind === 'task_graph') {
              void globalAgent.receive(input).catch(hookOptions?.onError ?? options.onError);
            }
            return;
          }
          if (frame.type !== 'task.execution.changed') return;
          const payload = (frame.payload ?? {}) as { agent_id?: unknown };
          const targetAgentId = typeof payload.agent_id === 'string' && payload.agent_id
            ? payload.agent_id
            : fallbackAgentId;
          if (!targetAgentId) return;
          void handleTaskExecutionChanged(targetAgentId).catch(error => {
            hookOptions?.onError?.(error);
          });
        },
        taskRuntimeHooks: {
          validateWait: input => validateTaskWait(input as {
            agent_id: string;
            conversation_id: string;
            schedule_id: string;
            bound_session_id?: string;
          }),
        },
      };
    },
  };
}
