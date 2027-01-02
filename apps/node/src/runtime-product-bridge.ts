import { randomUUID } from 'node:crypto';
import { type AgentDeletionLedger } from './agent-deletion.js';
import { type NodeAgentLifecycle } from './agent-lifecycle.js';
import { join, resolve } from 'node:path';
import { type NodeConfiguration, type NodeConfigurationFile } from './configuration.js';
import {
  type InboxStore,
  type NodeStore,
  ScheduleDeletions,
  SingleThread,
  Heartbeat,
  type ExternalChannels,
  type GlobalAgent,
  type HeartbeatSettings,
  type PersonalAssistantRuntime,
  type ProactiveCoordinator,
  type ProductCall,
  type TaskContext,
  HandoffHistory,
  type TaskExecution,
} from '@nano/personal-assistant';
import { type AgentConfiguration, type ProactiveSyncObservationsInput } from '@nano/product-contracts';
import {
  HostEventLedger,
  CliDreamingRunner,
  type CliDreamingPendingTaskContext,
  type DreamingReadTaskSignal,
  type HostCredentialVault,
  type HostDynamicMcpProxy,
  HostScheduler,
  type SecretRedactionCore,
} from '@nano/cli-runtime';
import { LogicalClockController } from './logical-clock.js';
import { prepareWorkerCatalog, type WorkerCatalog } from './worker-catalog-service.js';
import { type RelaySession } from './relay-session.js';
import { type RuntimeHosts, type HostTools } from './runtime-hosts.js';

interface ScheduleOptions {
  configuration: NodeConfiguration;
  agents: AgentConfiguration[];
  store: NodeStore;
  inbox: InboxStore;
  home: string;
  catalog: Awaited<ReturnType<typeof prepareWorkerCatalog>>;
  nodeRedaction: SecretRedactionCore;
  reportError(error: unknown): void;
  stopping(): boolean;
  recovering(agentId: string): boolean;
  readonly hosts: RuntimeHosts;
  readonly product: SingleThread;
  readonly globalProduct: GlobalAgent;
}

/** Bind host schedules and CLI Dreaming to the current Agent, not a captured engine choice. */
export function createHostSchedule(options: ScheduleOptions): HostSchedule {
  const { configuration, agents, store, inbox, home, catalog, nodeRedaction, reportError } = options;
  const hostScheduler = new HostScheduler({
    resolveAgentHome: (agentId) =>
      agents.find((a) => a.agentId === agentId)?.agentHome ?? configuration.agentHome(agentId),
    listAgentIds: () => agents.map((a) => a.agentId),
    isAgentPaused: (agentId) =>
      options.stopping() ||
      options.recovering(agentId) ||
      !store.lifecycle.allowed(agentId) ||
      inbox.isCliPausedDegraded(agentId),
    legacyDshHomes: () => [home],
    onError: (error) => reportError(error),
    deliver: async (payload) => {
      const agent = agents.find((a) => a.agentId === payload.agentId);
      if (
        !agent ||
        options.stopping() ||
        options.recovering(agent.agentId) ||
        !options.hosts.runtime.availableFor(agent.agentId)
      )
        return { accepted: false };
      const binding =
        agent.mode === 'global'
          ? await options.globalProduct.heartbeatBinding(agent)
          : await options.product.heartbeatBinding(agent);
      // A switch can retire the binding while it is being resolved. Leave the reminder due.
      if (
        options.stopping() ||
        options.recovering(agent.agentId) ||
        (agent.mode === 'global' &&
          store.bindingFor(agent.agentId, binding.conversationId)?.sessionId !== binding.sessionId)
      )
        return { accepted: false };
      const clues =
        agent.mode === 'global' && agent.personal
          ? await options.globalProduct.collectProductClues(agent, 'piggyback_schedule').catch((error) => {
              reportError(error);
              return undefined;
            })
          : undefined;
      const content: Array<{ type: 'text'; text: string }> = [
        {
          type: 'text',
          text: `[Scheduled reminder: ${payload.title} (${payload.scheduledAtLocal})]\n${payload.prompt}`,
        },
      ];
      if (clues) content.push({ type: 'text', text: clues.text });
      const submitted = await options.hosts.runtime.product.request('session.submit', {
        sessionId: binding.sessionId,
        inputId: payload.messageId,
        mode: 'followup',
        content,
        source: { kind: 'system', actorId: agent.agentId, channel: 'schedule', messageId: payload.messageId },
      });
      if (
        clues?.receipts.length
        && (submitted as { accepted?: boolean; durable?: boolean })?.accepted !== false
        && (submitted as { durable?: boolean })?.durable !== false
      ) {
        await options.globalProduct.ackProductClues(agent, clues.receipts, clues.wokenEpisodes).catch((error) => reportError(error));
      }
      return { accepted: true, targetSessionId: binding.sessionId };
    },
  });
  const invokeGlobalMemoryRefresh = async (
    agentId: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown> | undefined> => {
    const agent = agents.find((a) => a.agentId === agentId);
    if (!agent || agent.mode !== 'global') return undefined;
    const binding =
      store.bindingFor(agentId, `global:${agentId}`)
      ?? store.bindings(agentId).find((b) => !b.conversationId.startsWith('history:'))
      ?? (await options.globalProduct.heartbeatBinding(agent));
    const operationId = `cli-dreaming-refresh:${agentId}:${randomUUID().slice(0, 8)}`;
    const call: ProductCall = {
      operationId,
      callId: operationId,
      agentId,
      sessionId: binding.sessionId,
      rootSessionId: binding.sessionId,
      ownerId: binding.ownerId,
      method: 'memory.sources.refresh',
      args,
    };
    return (await options.globalProduct.call(call)) as Record<string, unknown> | undefined;
  };
  let resolveEffectiveTimeZone: () => string = () => store.ownerTimezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
  const cliDreamingRunner = new CliDreamingRunner({
    getConfig: (agentId) => agents.find((a) => a.agentId === agentId),
    getMemoryContext: async (agentId) => options.hosts.cliMainRuntime?.dreamingContext(agentId),
    references: {
      messageRef: (id, message) => store.toolReferences.messageRef(id, message),
      conversationRef: (id, conversation) => store.toolReferences.conversationRef(id, conversation),
    },
    resolveRootSessionId: (agentId) =>
      store.bindingFor(agentId, `global:${agentId}`)?.sessionId ?? store.bindings(agentId)[0]?.sessionId,
    resolveAcpLaunch: (rt) => catalog.launches.find((item) => item.id === rt),
    redact: (text) => nodeRedaction.redactText(text),
    timeZone: () => resolveEffectiveTimeZone(),
    isAgentPaused: (agentId) =>
      options.stopping() || options.recovering(agentId) || !store.lifecycle.allowed(agentId),
    pausedReason: (agentId) =>
      inbox.isCliPausedDegraded(agentId) ? 'external_cli_degraded_or_unauthenticated' : undefined,
    isForegroundBusy: (agentId) => options.hosts.cliMainRuntime?.isAgentForegroundBusy(agentId) ?? false,
    getLastActivityAt: (agentId) =>
      Math.max(
        options.hosts.cliMainRuntime?.getLiveLastActivityAtForAgent(agentId) ?? 0,
        store.proactiveState(agentId).lastActivityAt ?? 0,
      ) || undefined,
    refreshSources: async (agentId) => {
      const res = await invokeGlobalMemoryRefresh(agentId, { includePendingTaskContext: true });
      const pending = Array.isArray(res?.pendingTaskContext)
        ? (res.pendingTaskContext as CliDreamingPendingTaskContext[]).filter(
            (item) =>
              item
              && typeof item.messageId === 'string'
              && typeof item.conversationId === 'string'
              && typeof item.timeMs === 'number'
              && typeof item.text === 'string',
          )
        : [];
      return { synchronized: Boolean(res?.synchronized), pendingTaskContext: pending };
    },
    queryTaskReadSignals: async (agentId, taskReads) => {
      const res = await invokeGlobalMemoryRefresh(agentId, { taskReads });
      return Array.isArray(res?.taskSignals) ? (res.taskSignals as DreamingReadTaskSignal[]) : [];
    },
    onDreamingProgress: (agentId, review) => {
      options.hosts.cliMainRuntime?.notifyDreamingProgress(agentId, review);
    },
    onMemoryUpdated: (agentId, facts, review) => {
      options.hosts.cliMainRuntime?.notifyMemoryUpdated(agentId, facts, review);
    },
  });

  return {
    hostScheduler,
    cliDreamingRunner,
    setTimeZoneProvider: (provider: () => string) => {
      resolveEffectiveTimeZone = provider;
    },
  };
}
export interface HostSchedule {
  hostScheduler: HostScheduler;
  cliDreamingRunner: CliDreamingRunner;
  setTimeZoneProvider(provider: () => string): void;
}
export type ProductCalls = Map<string, { sessionId: string; promise: Promise<unknown> }>;

interface BridgeOptions {
  agents: AgentConfiguration[];
  config: NodeConfigurationFile;
  configuration: NodeConfiguration;
  hosts: RuntimeHosts;
  tools: HostTools;
  hostScheduler: HostScheduler;
  store: NodeStore;
  product: SingleThread;
  inbox: InboxStore;
  paRuntime: PersonalAssistantRuntime<ProactiveCoordinator>;
  productCalls: ProductCalls;
  reportError(error: unknown): void;
  settlePartitions(tasks: Promise<unknown>[]): Promise<void>;
}

/** Install host and product RPC handlers once, including for partitions added after startup. */
export function installProductBridge(options: BridgeOptions) {
  const {
    agents,
    config,
    configuration,
    hosts,
    hostScheduler,
    store,
    product,
    productCalls,
    reportError,
    settlePartitions,
  } = options;
  const { runtime } = hosts;
  const { nodeSurfaceLock, hostCredentialVault, hostDynamicMcp } = options.tools;
  const { taskContext, tasks, proactive: proactiveCoordinator, globalAgent: globalProduct } = options.paRuntime;
  const history = new HandoffHistory(store,options.inbox,agents,{
    canRead: (binding,target)=>globalProduct.canReadHandoffTarget(binding,target),
    messages: (binding,target,ids)=>globalProduct.handoffMessages(binding,target,ids),
    redact: text=>options.tools.nodeRedaction.redactText(text),
    read: async (source,page)=>{
      const {agentId,sessionId}=source;
      const request={agentId,sessionId,...page};
      if (source.runtime==='dsh')
        return await runtime.request('session.handoff.read',request) as import('@nano/product-contracts').HandoffPage;
      const home=agents.find(a=>a.agentId===agentId)?.agentHome??configuration.agentHome(agentId);
      return HostEventLedger.readHandoff(home,request);
    },
  });
  globalProduct.installHandoff(history);
  runtime.handle('product.handoff.prepare', value=>history.prepare(value as import('@nano/product-contracts/runtime-rpc').ControlInput<'product.handoff.prepare'>));
  runtime.handle('product.handoff.commit', value=>{
    const p=value as import('@nano/product-contracts/runtime-rpc').ControlInput<'product.handoff.commit'>;
    return history.commit(p.sessionId,p.agentId,p.token);
  });
  runtime.handle('session.recovery.mark', (value) => {
    const { sessionId, agentId } = value as { sessionId: string; agentId: string };
    const binding = store.bindingForSession(sessionId);

    const generation = hosts.instanceFor(agentId);
    if (!generation || binding?.agentId !== agentId) throw new Error('Invalid writable Session recovery identity');
    store.markSessionWritable(sessionId, generation);
    return { marked: true };
  });
  runtime.handle('host.computer.lock.acquire', async (value) => {
    const { surface } = value as { surface: 'browser' | 'desktop' };
    const lease = await nodeSurfaceLock.acquire(surface);
    return { leaseId: lease.leaseId };
  });
  runtime.handle('host.computer.lock.release', (value) => {
    const { leaseId } = value as { leaseId: string };
    return { released: nodeSurfaceLock.releaseById(leaseId) };
  });
  runtime.handle('host.schedule.command', (value) => {
    const p = value as { agentId: string; sessionId?: string; action: string; args?: Record<string, unknown> };
    return hostScheduler.command(p);
  });
  runtime.handle('host.schedule.evidence', (value) => {
    const p = value as { agentId: string; sessionId: string };
    return hostScheduler.evidence(p.agentId, p.sessionId);
  });
  runtime.handle('host.credential.list', (value) => {
    const p = value as { agentId: string; consumerId?: string };
    return hostCredentialVault.listSlots(p.agentId, p.consumerId);
  });
  runtime.handle('host.credential.resolve', (value) => {
    const p = value as { agentId: string; consumerId: string; slotId: string };
    return hostCredentialVault.resolveSlot(p.agentId, p.consumerId, p.slotId) ?? null;
  });
  runtime.handle('host.credential.clear', (value) => {
    const p = value as { agentId: string; consumerId: string; slotId: string };
    return hostCredentialVault.clearSlot(p.agentId, p.consumerId, p.slotId);
  });
  runtime.handle('host.credential.submit_and_verify', (value) => {
    return hostCredentialVault.submitAndVerify(value as Parameters<HostCredentialVault['submitAndVerify']>[0]);
  });
  runtime.handle('host.credential.status', (value) => {
    return hostCredentialVault.attemptStatus(value as Parameters<HostCredentialVault['attemptStatus']>[0]);
  });
  runtime.handle('host.credential.clear_remote', (value) => {
    return hostCredentialVault.clearFromRemote(value as Parameters<HostCredentialVault['clearFromRemote']>[0]);
  });
  runtime.handle('host.dynamic_mcp.list_mounts', (value) => {
    const p = value as { agentId: string };
    return hostDynamicMcp.listPersistedMounts(p.agentId);
  });
  runtime.handle('host.dynamic_mcp.save_mount', (value) => {
    return hostDynamicMcp.savePersistedMount(value as Parameters<HostDynamicMcpProxy['savePersistedMount']>[0]);
  });
  runtime.handle('host.dynamic_mcp.remove_mount', (value) => {
    const p = value as { agentId: string; serverName: string };
    return hostDynamicMcp.removePersistedMount(p.agentId, p.serverName);
  });
  async function syncRuntimeTimeZone(): Promise<void> {
    const timezone = proactiveCoordinator.effectiveTimeZone();
    await settlePartitions(
      [...runtime.partitions.values()]
        .filter((partition) => partition.runtime.available)
        .map((partition) => partition.runtime.request('runtime.timezone', { timezone })),
    );
  }
  runtime.handle('configuration.workflow', async (value) => {
    const { agentId, guideline } = value as { agentId: string; guideline: string };
    const next = await configuration.setWorkflowGuideline(agentId, guideline);
    await runtime.request('configuration.apply', next);
    Object.assign(agents.find((agent) => agent.agentId === agentId)!, next);
    return { effective: true };
  });
  runtime.handle('model.check', (value) => {
    const request = value as { sessionId: string; turn: number };
    const binding = store.bindingForSession(request.sessionId);
    // Subagent sessions and Global/history sessions do not publish through SingleThread.
    if (!binding || binding.conversationId.startsWith('global:') || binding.conversationId.startsWith('history:')) {
      return { published: false };
    }
    const agent = agents.find((item) => item.agentId === binding.agentId);
    if (agent && agent.mode !== 'single_thread') return { published: false };
    return product.modelCheck(request);
  });
  runtime.handle('knowledge.role.workspace', async (value) => ({
    workspace: await configuration.roleHome((value as { agentId: string }).agentId),
  }));
  const scheduleDeletions = new ScheduleDeletions({
    ownerId: config.node.user_id,
    agents,
    store,
    runtime: runtime.product,
    onError: reportError,
    notify: async (intent) => {
      await runtime.request('schedule.deleted.notify', {
        agentId: intent.agentId,
        sessionId: intent.sessionId,
        inputId: intent.changeInputId,
        content: [
          {
            type: 'text',
            text:
              'The user deleted the Schedule identified below. It will no longer wake you as planned. Account for this change when checking your existing arrangements. This is a Schedule change, not a new task or permission, and it does not resume paused work.\n' +
              JSON.stringify({
                schedule_id: intent.scheduleId,
                title: intent.title,
                agent_id: intent.agentId,
                session_id: intent.sessionId,
                deleted_at: intent.deletedAt,
                actor: intent.actor,
              }),
          },
        ],
      });
    },
  });
  runtime.handle('product.task_context.prepare', (value) =>
    taskContext.prepare(value as Parameters<TaskContext['prepare']>[0]),
  );
  runtime.handle('product.task_context.commit', (value) =>
    taskContext.commit(value as Parameters<TaskContext['commit']>[0]),
  );
  runtime.handle('product.task_execution.snapshot', (value) =>
    tasks.snapshot(value as Parameters<TaskExecution['snapshot']>[0]),
  );
  runtime.handle('product.proactive.sync_observations', (value) =>
    proactiveCoordinator.syncObservations(value as ProactiveSyncObservationsInput),
  );
  runtime.handle('product.call', (value) => {
    const call = value as ProductCall;
    const promise =
      call.method === 'schedule.delete'
        ? (async () => {
            const binding = store
              .bindings()
              .find((binding) => binding.sessionId === (call.rootSessionId ?? call.sessionId));
            if (
              !binding ||
              binding.agentId !== call.agentId ||
              binding.ownerId !== call.ownerId ||
              call.ownerId !== config.node.user_id
            )
              throw new Error('Invalid Schedule tool identity');
            const args = call.args as { id?: unknown; expectedUpdatedAt?: unknown };
            if (typeof args.id !== 'string') throw new Error('Invalid Schedule identity');
            if (
              args.expectedUpdatedAt !== undefined &&
              args.expectedUpdatedAt !== null &&
              typeof args.expectedUpdatedAt !== 'string'
            )
              throw new Error('Invalid Schedule expectedUpdatedAt');
            store.lifecycle.assert(call.agentId);
            return scheduleDeletions.delete({
              operationId: call.operationId,
              agentId: call.agentId,
              sessionId: call.sessionId,
              scheduleId: args.id,
              actor: { kind: 'agent', id: call.agentId },
              ...(args.expectedUpdatedAt !== undefined ? { expectedUpdatedAt: args.expectedUpdatedAt } : {}),
            });
          })()
        : globalProduct.call(call);
    productCalls.set(call.operationId, { sessionId: call.rootSessionId, promise });
    void promise.finally(() => productCalls.delete(call.operationId)).catch(() => {});
    return promise;
  });

  return { scheduleDeletions, syncRuntimeTimeZone };
}

interface ClockOptions {
  home: string;
  config: NodeConfigurationFile;
  agents: AgentConfiguration[];
  store: NodeStore;
  inbox: InboxStore;
  hosts: RuntimeHosts;
  product: SingleThread;
  external: ExternalChannels;
  connection: RelaySession;
  paRuntime: PersonalAssistantRuntime<ProactiveCoordinator>;
  deletionLedger: AgentDeletionLedger;
  schedule: HostSchedule;
  settlePartitions(tasks: Promise<unknown>[]): Promise<void>;
  readonly agentLifecycle: NodeAgentLifecycle;
  stopping(): boolean;
  updating(): boolean;
  recovering(agentId: string): boolean;
  reportError(error: unknown): void;
  publishCatalogChange: WorkerCatalog['publishCatalogChange'];
  isBusy(): boolean;
}

/** Advance DSH before host schedules and let each CLI settle its own receipts. */
export function createNodeClock(options: ClockOptions) {
  const {
    home,
    config,
    agents,
    store,
    inbox,
    product,
    external,
    paRuntime,
    deletionLedger,
    settlePartitions,
    reportError,
    publishCatalogChange,
  } = options;
  const { runtime } = options.hosts;
  const { relay, localWorkHub } = options.connection;
  const { hostScheduler, cliDreamingRunner } = options.schedule;
  const { globalAgent: globalProduct } = paRuntime;
  const heartbeat = new Heartbeat(join(home, 'heartbeat.sqlite3'), {
    agents,
    runtime: runtime.product,
    lifecycle: store.lifecycle,
    onError: reportError,
    settings: (agentId) =>
      ({
        ...(config.agents.find((agent) => agent.agent_id === agentId)?.heartbeat ?? {}),
        timezone: store.ownerTimezone,
      }) as HeartbeatSettings,
    binding: (agent) =>
      agent.mode === 'global' ? globalProduct.heartbeatBinding(agent) : product.heartbeatBinding(agent),
    beforeAdmit: (agent, binding) => globalProduct.syncProactiveObservations(agent, binding),
    available: (agentId) =>
      !options.stopping() &&
      !options.updating() &&
      !options.recovering(agentId) &&
      !inbox.isCliPausedDegraded(agentId) &&
      runtime.availableFor(agentId) &&
      (relay.ready ||
        (external.available(agentId) &&
          (agents.find((agent) => agent.agentId === agentId)?.mode === 'global' ||
            store.canonical(agentId)?.conversationId.startsWith('external:') === true))),
  });
  const logicalClock = LogicalClockController.fromEnvironment({
    advancePartitions: async (nowMs, settle) => {
      const activeDshAgentIds = agents
        .filter(
          (agent) =>
            (!agent.mainRuntime || agent.mainRuntime === 'dsh') &&
            options.agentLifecycle.allowed(agent.agentId) &&
            !deletionLedger.read(agent.agentId),
        )
        .map((agent) => agent.agentId);
      if (activeDshAgentIds.length > 0) {
        // Sync logical time to DSH partitions before hostScheduler fires due DSH schedules.
        await settlePartitions(
          [...runtime.partitions.values()]
            .filter((partition) => partition.key !== 'cli-main' && partition.runtime.available)
            .map((partition) => partition.runtime.request('runtime.clock.advance', { nowMs, clockOnly: true })),
        );
        await hostScheduler.advanceTo(nowMs, activeDshAgentIds);
      }
      await settlePartitions(
        [...runtime.partitions.values()]
          .filter((partition) => partition.runtime.available)
          .map((partition) => partition.runtime.request('runtime.clock.advance', { nowMs, settle })),
      );
    },
    tickNode: async (nowMs) => {
      await paRuntime.tickLogicalClock(nowMs, {
        runProactive: true,
        runBackground: true,
        beforeProactive: () => heartbeat.tick(undefined, false, nowMs),
      });
    },
    isNodeBusy: () => options.isBusy() || heartbeat.busy,
  });
  if (logicalClock) {
    const readLogicalNow = () => logicalClock!.now();
    paRuntime.useClock(readLogicalNow);
    heartbeat.useClock(readLogicalNow);
    hostScheduler.useClock(readLogicalNow);
    cliDreamingRunner.useClock(readLogicalNow);
  }
  runtime.onNotification((method, value) => {
    if (method === 'session.stream') {
      const data = value as { sessionId?: string; frame?: unknown } | undefined;
      if (data?.sessionId) {
        const binding = store.bindingForSession(data.sessionId);
        if (binding?.agentId) {
          localWorkHub.publishStreamFrame(binding.agentId, data.sessionId, data.frame);
        }
      }
      return;
    }
    if (method === 'configuration.catalog.changed') {
      const agentId =
        typeof (value as { agentId?: unknown } | undefined)?.agentId === 'string'
          ? (value as { agentId: string }).agentId
          : undefined;
      publishCatalogChange(agentId ? { agentId } : undefined);
    }
    if (method === 'heartbeat.subscription') heartbeat.subscription(value.agentId, value.enabled);
  });

  function startDreamingWatch() {
    const cliDreamingWatch = setInterval(() => {
      if (logicalClock || options.updating() || options.stopping()) return;
      const nowMs = Date.now();
      for (const agent of agents) {
        if (
          agent.mainRuntime &&
          agent.mainRuntime !== 'dsh' &&
          store.lifecycle.allowed(agent.agentId)
        ) {
          void cliDreamingRunner.tick(agent.agentId, nowMs).catch(reportError);
        }
      }
    }, 60_000);
    cliDreamingWatch.unref();

    return cliDreamingWatch;
  }
  return { heartbeat, logicalClock, startDreamingWatch };
}
