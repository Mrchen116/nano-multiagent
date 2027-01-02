import { RecoveryRetry } from './recovery-retry.js';
import { type NodeAgentLifecycle } from './agent-lifecycle.js';
import { randomUUID } from 'node:crypto';
import { type RuntimePartitions, type RuntimePartition } from './runtime-partitions.js';
import {
  type NodeStore,
  type ScheduleDeletions,
  type SingleThread,
  type InboxStore,
  type ExternalChannels,
  KnowledgeUpdates,
  WorkflowResults,
  type PersonalAssistantRuntime,
  type ProactiveCoordinator,
} from '@nano/personal-assistant';
import { type NodeConfigurationFile } from './configuration.js';
import { type RelaySession } from './relay-session.js';

interface RecoveryOptions {
  config: NodeConfigurationFile;
  store: NodeStore;
  inbox: InboxStore;
  connection: RelaySession;
  external: ExternalChannels;
  product: SingleThread;
  paRuntime: PersonalAssistantRuntime<ProactiveCoordinator>;
  scheduleDeletions: ScheduleDeletions;
  runtime: RuntimePartitions;
  readonly agentLifecycle: NodeAgentLifecycle;
  admitted<T>(action: () => Promise<T>): Promise<T>;
  updating(): boolean;
  reportError(error: unknown): void;
  settlePartitions(tasks: Promise<unknown>[]): Promise<void>;
}

/** Keep recovery scoped to its owning runtime generation and its Agent's lifecycle. */
export function createRuntimeRecovery(options: RecoveryOptions) {
  const {
    config,
    store,
    inbox,
    external,
    product,
    scheduleDeletions,
    runtime,
    admitted,
    reportError,
    settlePartitions,
  } = options;
  const { tasks, globalAgent: globalProduct } = options.paRuntime;
  const { relay, im, workSync } = options.connection;
  const knowledgeByPartition = new Map<string, KnowledgeUpdates>();
  const knowledge = {
    get busy() {
      return [...knowledgeByPartition.values()].some((item) => item.busy);
    },
    recover: () =>
      settlePartitions(
        [...knowledgeByPartition]
          .filter(([key]) => runtime.partitions.get(key)?.runtime.available)
          .map(([, item]) => item.recover()),
      ),
    stop: () => Promise.all([...knowledgeByPartition.values()].map((item) => item.stop())),
  };
  const workflowsByPartition = new Map<string, WorkflowResults>();
  const workflows = {
    get busy() {
      return [...workflowsByPartition.values()].some((item) => item.busy);
    },
    recover: () =>
      settlePartitions(
        [...workflowsByPartition]
          .filter(([key]) => runtime.partitions.get(key)?.runtime.available)
          .map(([, item]) => item.recover()),
      ),
    stop: () => Promise.all([...workflowsByPartition.values()].map((item) => item.stop())),
  };
  function installPartitionConsumers(partition: RuntimePartition): void {
    if (knowledgeByPartition.has(partition.key)) return;
    const port = runtime.scoped(partition);
    const partitionKey = partition.key === 'ordinary' ? undefined : partition.key;
    knowledgeByPartition.set(
      partition.key,
      new KnowledgeUpdates({
        nodeId: config.node.node_id,
        agents: partition.agents,
        runtime: port,
        partitionKey,
        store,
        inbox,
        relay: external,
        im,
        onError: reportError,
        onWork: () => workSync.signal(),
      }),
    );
    workflowsByPartition.set(
      partition.key,
      new WorkflowResults({
        agents: partition.agents,
        store,
        runtime: port,
        partitionKey,
        receive: (sessionId, input) => product.background(sessionId, input),
        onError: reportError,
      }),
    );
  }
  async function reportPersonalAvailability(partition: RuntimePartition, available: boolean) {
    if (!relay.ready) return;
    for (const agent of partition.agents)
      if (agent.personal)
        await relay
          .request('pa.runtime.status', {
            request_id: randomUUID(),
            node_id: config.node.node_id,
            agent_id: agent.agentId,
            binding_id: agent.personal.bindingId,
            epoch: agent.personal.epoch,
            available,
          })
          .catch(reportError);
  }
  type ReadyRecovery = { generation: string; retry: RecoveryRetry; resume?: () => void };
  const readyRecovery = new Map<string, ReadyRecovery>();
  const readyRecoveryTasks = new Set<Promise<void>>();
  function recoverAfterReady(
    key: string,
    generation: string,
    current: () => boolean,
    restore: () => Promise<void>,
  ): void {
    const previous = readyRecovery.get(key);
    if (!current() || previous?.generation === generation) return;
    previous?.retry.cancel();
    const recovery: ReadyRecovery = { generation, retry: new RecoveryRetry() };
    readyRecovery.set(key, recovery);
    const run = () => {
      if (!current() || readyRecovery.get(key) !== recovery) return;
      if (options.updating()) {
        recovery.resume = run;
        return;
      }
      recovery.resume = undefined;
      const task = admitted(restore)
        .catch((error) => {
          if (error instanceof Error && error.message === 'agent_deletion_requested') return;
          reportError(error);
          if (!current() || readyRecovery.get(key) !== recovery) return;
          recovery.retry.schedule(run);
        })
        .finally(() => {
          readyRecoveryTasks.delete(task);
        });
      readyRecoveryTasks.add(task);
    };
    queueMicrotask(run);
  }
  function schedulePartitionRecovery(partition: RuntimePartition, generation: string, current: () => boolean): void {
    const key = `partition:${partition.key}`;
    for (const { agentId } of partition.agents) {
      if (runtime.isRetired(agentId)) continue;
      const available = () => current() && runtime.availableFor(agentId);
      recoverAfterReady(`${key}:${agentId}`, generation, available, async () => {
        await options.agentLifecycle.waitFor(agentId);
        if (!available()) return;
        if (relay.ready) {
          const scope = [agentId];
          await tasks.recoverStops(scope);
          if (!available()) return;
          await scheduleDeletions.recover(scope);
          if (!available()) return;
          await tasks.changed(agentId);
        }
        if (!available()) return;
        await product.recover(!relay.ready, [agentId]);
        if (!available()) return;
        await Promise.all([globalProduct.recoverForAgent(agentId), external.recover(agentId)]);
        if (available() && partition.agents.some((agent) => agent.agentId === agentId && agent.personal))
          await globalProduct.recoverPersonalObservations();
      });
    }
    recoverAfterReady(key, generation, current, async () => {
      const knowledge = knowledgeByPartition.get(partition.key);
      if (current()) await Promise.all([knowledge?.recover(), workflowsByPartition.get(partition.key)?.recover()]);
    });
  }

  async function disposePartition(partitionKey: string): Promise<void> {
    const prefix = `partition:${partitionKey}`;
    for (const [key, entry] of readyRecovery) {
      if (key === prefix || key.startsWith(`${prefix}:`)) {
        entry.retry.cancel();
        readyRecovery.delete(key);
      }
    }
    const partitionKnowledge = knowledgeByPartition.get(partitionKey);
    knowledgeByPartition.delete(partitionKey);
    const partitionWorkflows = workflowsByPartition.get(partitionKey);
    workflowsByPartition.delete(partitionKey);
    await Promise.allSettled([partitionKnowledge?.stop(), partitionWorkflows?.stop()]);
  }

  return {
    knowledge,
    workflows,
    installPartitionConsumers,
    disposePartition,
    reportPersonalAvailability,
    recoverAfterReady,
    schedulePartitionRecovery,
    resume() {
      for (const recovery of readyRecovery.values()) recovery.resume?.();
    },
    cancelTimers() {
      for (const recovery of readyRecovery.values()) recovery.retry.cancel();
    },
    settle: () => Promise.allSettled(readyRecoveryTasks),
  };
}
export type RuntimeRecovery = ReturnType<typeof createRuntimeRecovery>;
