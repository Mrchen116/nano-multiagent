import { resolve } from 'node:path';
import { RuntimePartitions } from './runtime-partitions.js';
import { acpWorkerConfigFingerprint, type NodeConfiguration } from './configuration.js';
import { installedPackageManager } from './release.js';
import { CapabilityRequests } from './capability-requests.js';
import { probeDesktopWorkers } from './local-admin.js';
import { configuredWorkerPath } from './service-path.js';
import {
  computeCandidateAcpFingerprint,
  probeAcpWorkerDraft,
  registeredDshModelDescriptors,
  shouldSkipAcpSaveProbe,
  WorkerModelCatalogManager,
} from './worker-models.js';
import { type WebRelayConnection } from '@nano/channels';
import {
  compatibleWorkerRuntimes,
  inheritedWorkerRuntime,
  normalizeCustomAcpWorkerUpsert,
  type AgentConfiguration,
  type CustomAcpWorkerProbeInput,
  type CustomAcpWorkerProbeResult,
  type CustomAcpWorkerRuntime,
  type CustomAcpWorkerUpsertInput,
  type ResolvedAcpWorkerLaunchConfig,
  type WorkerRuntime,
} from '@nano/product-contracts';
import { type ConfigurationInspector } from '@nano/dsh-integration/client';
import { nativeCliEnvironment, type CliMainRuntime, type SecretRedactionCore } from '@nano/cli-runtime';
import { type NodeRelease } from '@nano/product-contracts/node-update';

/** Resolve launch secrets before any partition can consume the worker catalogue. */
export async function prepareWorkerCatalog(configuration: NodeConfiguration, signal: AbortSignal) {
  const config = configuration.value;
  const workerPath = configuredWorkerPath(config.gateway?.environment);
  const workerModelCatalog = new WorkerModelCatalogManager(
    () => configuration.ownerRoot,
    () => config,
    async () => probeDesktopWorkers(workerPath, await configuration.resolveAcpWorkerLaunchConfigs()),
    nativeCliEnvironment,
    { resolveAcpLaunches: () => configuration.resolveAcpWorkerLaunchConfigs(), signal },
  );
  let latestAcpLaunches: ResolvedAcpWorkerLaunchConfig[] = await configuration.resolveAcpWorkerLaunchConfigs();
  function syncAcpLaunches(
    launches: ResolvedAcpWorkerLaunchConfig[],
    nodeRedaction: SecretRedactionCore,
    cliMainRuntime?: CliMainRuntime,
  ): void {
    latestAcpLaunches = launches;
    const secretValues: string[] = [];
    for (const launch of launches) {
      for (const value of Object.values(launch.env)) {
        if (value) secretValues.push(value);
      }
    }
    if (secretValues.length > 0) {
      nodeRedaction.registerValues(secretValues);
    }
    cliMainRuntime?.setAcpWorkers(launches);
  }

  return {
    manager: workerModelCatalog,
    get launches() {
      return latestAcpLaunches;
    },
    syncAcpLaunches,
  };
}
interface WorkerOptions {
  health: import('./host-diagnostics.js').HostHealth;
  catalog: Awaited<ReturnType<typeof prepareWorkerCatalog>>;
  configuration: NodeConfiguration;
  agents: AgentConfiguration[];
  runtime: RuntimePartitions;
  relay: WebRelayConnection;
  inspector: ConfigurationInspector;
  release: NodeRelease;
  nodeRedaction: SecretRedactionCore;
  cli(): CliMainRuntime | undefined;
  reclaimDormantOrdinary?(): Promise<boolean>;
  updating(): boolean;
  trackAdmission<T>(action: () => Promise<T>): Promise<T>;
  isAgentDisabled?: (agentId: string) => boolean;
  reportError(error: unknown): void;
  /** Optional per-partition timeout (ms) for runtime settings push RPCs (default 5_000). */
  partitionRpcTimeoutMs?: number;
  /** Optional bounded wait (ms) before returning from `applyNodeRuntimeSettings` while slow partitions finish asynchronously (default 1_500). */
  propagationWaitMs?: number;
  /** Optional retry delay (ms) after a failed/timed-out partition settings RPC (default 1_500). */
  partitionRetryDelayMs?: number;
}

const DEFAULT_PARTITION_SETTINGS_RPC_TIMEOUT_MS = 5_000;
const DEFAULT_HOT_APPLY_PROPAGATION_WAIT_MS = 1_500;
const DEFAULT_PARTITION_RETRY_DELAY_MS = 1_500;

/** Share live settings mutations, probes and invalidation between IPC and IM. */
export function installWorkerCatalog(options: WorkerOptions) {
  const {
    catalog: catalogState,
    configuration,
    agents,
    runtime,
    relay,
    inspector,
    release,
    nodeRedaction,
    reportError,
  } = options;
  const partitionRpcTimeoutMs = options.partitionRpcTimeoutMs ?? DEFAULT_PARTITION_SETTINGS_RPC_TIMEOUT_MS;
  const propagationWaitMs = options.propagationWaitMs ?? DEFAULT_HOT_APPLY_PROPAGATION_WAIT_MS;
  const partitionRetryDelayMs = options.partitionRetryDelayMs ?? DEFAULT_PARTITION_RETRY_DELAY_MS;
  const config = configuration.value;
  const workerModelCatalog = catalogState.manager;
  let catalogRevision = 0;
  let approvalRevision = 0;
  const partitionSyncedRevision = new Map<string, number>();
  const partitionRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const partitionApprovalRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const acpRuntimeQueues = new Map<string, Promise<unknown>>();
  // Serialize upsert/delete per custom ACP runtime so a 30s live probe cannot race with concurrent edits or deletion.
  function serializeAcpRuntime<T>(runtimeId: string, action: () => Promise<T>): Promise<T> {
    const previous = acpRuntimeQueues.get(runtimeId) ?? Promise.resolve();
    const run = previous.then(action, action);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    acpRuntimeQueues.set(runtimeId, settled);
    void settled.finally(() => {
      if (acpRuntimeQueues.get(runtimeId) === settled) acpRuntimeQueues.delete(runtimeId);
    });
    return run;
  }
  // A pending runtime transition can still reference a different projection of the same agent.
  function projectedAgents() {
    return new Set([...agents, ...[...runtime.partitions.values()].flatMap((partition) => partition.agents)]);
  }

  function clearPartitionRetry(partitionKey: string) {
    const existing = partitionRetryTimers.get(partitionKey);
    if (existing) {
      clearTimeout(existing);
      partitionRetryTimers.delete(partitionKey);
    }
  }

  function markPartitionWorkerCatalogStale(partitionKey: string) {
    clearPartitionRetry(partitionKey);
    clearPartitionApprovalRetry(partitionKey);
    partitionSyncedRevision.delete(partitionKey);
  }

  function currentCatalogRevision(): number {
    return catalogRevision;
  }

  function clearPartitionApprovalRetry(partitionKey: string) {
    const existing = partitionApprovalRetryTimers.get(partitionKey);
    if (existing) {
      clearTimeout(existing);
      partitionApprovalRetryTimers.delete(partitionKey);
    }
  }

  async function withPartitionTimeout(
    partitionKey: string,
    methodLabel: string,
    call: Promise<unknown>,
  ): Promise<void> {
    // Prevent late rejections after a timeout wins Promise.race from becoming unhandled.
    void call.then(
      () => undefined,
      () => undefined,
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        call,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`Partition ${partitionKey} ${methodLabel} timed out after ${partitionRpcTimeoutMs}ms`));
          }, partitionRpcTimeoutMs);
          timer.unref();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function awaitBounded(promise: Promise<unknown>, maxWaitMs: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        promise.then(
          () => undefined,
          () => undefined,
        ),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, maxWaitMs);
          timer.unref();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function pushApprovalReviewerToPartition(
    partitionKey: string,
    revision: number,
    reviewer: { provider: string; model: string } | null,
    attempt = 0,
  ): Promise<void> {
    if (approvalRevision !== revision) return;
    clearPartitionApprovalRetry(partitionKey);
    const partition = runtime.partitions.get(partitionKey);
    if (!partition || !partition.runtime.available) return;
    try {
      await withPartitionTimeout(
        partitionKey,
        'runtime.approval.reviewer.updated',
        partition.runtime.request('runtime.approval.reviewer.updated', { reviewer }),
      );
    } catch (error) {
      reportError(error);
      if (attempt < 1 && approvalRevision === revision && !partitionApprovalRetryTimers.has(partitionKey)) {
        const timer = setTimeout(() => {
          partitionApprovalRetryTimers.delete(partitionKey);
          void pushApprovalReviewerToPartition(partitionKey, revision, reviewer, attempt + 1).catch(reportError);
        }, partitionRetryDelayMs);
        timer.unref();
        partitionApprovalRetryTimers.set(partitionKey, timer);
      }
    }
  }

  async function pushCatalogToPartition(
    partitionKey: string,
    revision: number,
    payload: {
      workerCatalog: Awaited<ReturnType<typeof workerModelCatalog.snapshot>>;
      registeredDshModels: ReturnType<typeof registeredDshModelDescriptors>;
      acpWorkers: ResolvedAcpWorkerLaunchConfig[];
      workerRuntimes?: WorkerRuntime[];
    },
    attempt = 0,
  ): Promise<void> {
    const partition = runtime.partitions.get(partitionKey);
    if (!partition || !partition.runtime.available) return;
    try {
      await withPartitionTimeout(
        partitionKey,
        'runtime.workers.catalog.updated',
        partition.runtime.request('runtime.workers.catalog.updated', payload),
      );
      const prev = partitionSyncedRevision.get(partitionKey) ?? 0;
      if (revision > prev) partitionSyncedRevision.set(partitionKey, revision);
      clearPartitionRetry(partitionKey);
    } catch (error) {
      reportError(error);
      if (attempt < 1 && !partitionRetryTimers.has(partitionKey)) {
        const timer = setTimeout(() => {
          partitionRetryTimers.delete(partitionKey);
          void syncPartitionWorkerCatalog(partitionKey, undefined, attempt + 1).catch(reportError);
        }, partitionRetryDelayMs);
        timer.unref();
        partitionRetryTimers.set(partitionKey, timer);
      }
    }
  }

  async function syncPartitionWorkerCatalog(
    partitionKey: string,
    knownSyncedRevision?: number,
    attempt = 0,
  ): Promise<void> {
    if (knownSyncedRevision !== undefined) {
      const prev = partitionSyncedRevision.get(partitionKey) ?? 0;
      if (knownSyncedRevision > prev) partitionSyncedRevision.set(partitionKey, knownSyncedRevision);
    }
    const targetRevision = catalogRevision;
    const synced = partitionSyncedRevision.get(partitionKey) ?? 0;
    // CLI partitions do not receive an initial catalog in their startup payload.
    if (partitionKey !== 'cli-main' && (targetRevision === 0 || synced >= targetRevision)) return;
    const partition = runtime.partitions.get(partitionKey);
    if (!partition || !partition.runtime.available) return;
    const [resolvedCatalog, acpWorkers] = await Promise.all([
      workerModelCatalog.snapshot(),
      configuration.resolveAcpWorkerLaunchConfigs(),
    ]);
    const workerRuntimes = configuration.enabledWorkerRuntimes();
    await pushCatalogToPartition(
      partitionKey,
      targetRevision,
      {
        workerCatalog: resolvedCatalog,
        registeredDshModels: registeredDshModelDescriptors(config),
        acpWorkers,
        ...(workerRuntimes.length > 0 ? { workerRuntimes } : {}),
      },
      attempt,
    );
  }

  async function mutate<T>(write: () => Promise<T>) {
    if (options.updating())
      throw Object.assign(new Error('Node update is currently in progress'), { error_code: 'node_updating' });
    return options.trackAdmission(write);
  }
  async function fanOutWorkerCatalog(
    catalog?: Awaited<ReturnType<typeof workerModelCatalog.snapshot>>,
    workerRuntimes?: WorkerRuntime[],
  ) {
    const revision = ++catalogRevision;
    const [resolvedCatalog, acpWorkers] = await Promise.all([
      catalog ? Promise.resolve(catalog) : workerModelCatalog.snapshot(),
      configuration.resolveAcpWorkerLaunchConfigs(),
    ]);
    catalogState.syncAcpLaunches(acpWorkers, nodeRedaction, options.cli());
    const registeredDshModels = registeredDshModelDescriptors(config);
    const payload = {
      workerCatalog: resolvedCatalog,
      registeredDshModels,
      acpWorkers,
      ...(workerRuntimes && workerRuntimes.length > 0 ? { workerRuntimes } : {}),
    };
    await Promise.all(
      [...runtime.partitions.values()].map((partition) =>
        partition.runtime.available
          ? pushCatalogToPartition(partition.key, revision, payload)
          : Promise.resolve(),
      ),
    );
    return resolvedCatalog;
  }
  function workerCatalogChangeFingerprint(
    catalog: readonly Awaited<ReturnType<typeof workerModelCatalog.snapshot>>[number][],
  ): string {
    return JSON.stringify(
      catalog.map((item) => ({
        runtime: item.runtime,
        display_name: item.display_name ?? null,
        enabled: item.enabled,
        available: item.available,
        resolved_path: item.resolved_path,
        detail: item.detail,
        model_probe_status: item.model_probe_status,
        default_model: item.default_model,
        models: item.models,
        available_modes: item.available_modes ?? [],
        default_mode: item.default_mode ?? null,
        acp: item.acp ?? null,
      })),
    );
  }
  async function refreshWorkerCatalogAndBroadcast(
    notifyMode: 'always' | 'if-changed' | 'never' = 'never',
    previousCatalog?: Awaited<ReturnType<typeof workerModelCatalog.snapshot>>,
    options?: { forceAuth?: boolean; workerRuntimes?: WorkerRuntime[] },
  ) {
    const beforeFingerprint =
      notifyMode === 'if-changed' && previousCatalog ? workerCatalogChangeFingerprint(previousCatalog) : null;
    const catalog = await workerModelCatalog.refresh(undefined, undefined, options);
    await fanOutWorkerCatalog(catalog, options?.workerRuntimes);
    if (
      notifyMode === 'always' ||
      (notifyMode === 'if-changed' && beforeFingerprint !== workerCatalogChangeFingerprint(catalog))
    ) {
      // worker_runtimes is merged outside ConfigurationInspector; notify IM without aborting in-flight tool/skill inspections.
      notifyImCapabilitiesChanged();
    }
    return catalog;
  }
  async function syncGuardrailRuntimeState(): Promise<void> {
    const guardrail = configuration.guardrailStatus();
    for (const agentCfg of projectedAgents()) {
      agentCfg.guardrailEnabled = agentCfg.mainRuntime && agentCfg.mainRuntime !== 'dsh' ? guardrail.enabled : true;
    }
    const cliPartition = runtime.partitions.get('cli-main');
    if (cliPartition?.runtime.available) {
      await withPartitionTimeout(
        'cli-main',
        'runtime.guardrail.updated',
        cliPartition.runtime.request('runtime.guardrail.updated', { enabled: guardrail.enabled }),
      ).catch(reportError);
    }
    if (!guardrail.enabled) {
      // Process teardown of a dormant DSH partition can take seconds on Windows; never block hot-apply IPC.
      void options.reclaimDormantOrdinary?.().catch(reportError);
    } else if (
      runtime.isDormant('ordinary') &&
      [...projectedAgents()].some((a) => a.mainRuntime && a.mainRuntime !== 'dsh' && Boolean(a.personal))
    ) {
      // Pre-warm ordinary DSH asynchronously so the first external-CLI PA review has low latency.
      void runtime.startOrdinary().catch(reportError);
    }
  }
  function refreshWorkerGrants(agent: AgentConfiguration, opened: WorkerRuntime[]) {
    const main = agent.mainRuntime ?? 'dsh';
    agent.workerRuntimes = compatibleWorkerRuntimes(opened, main);
    agent.workerRuntime = agent.workerPolicy?.default_runtime ?? inheritedWorkerRuntime(opened, main);
  }

  async function applyNodeRuntimeSettings(patch: {
    worker_runtimes?: WorkerRuntime[];
    tool_approval_model?: string | null;
    runtime_default_modes?: Record<string, string | null>;
  }) {
    return mutate(async () => {
      const currentCatalog = await workerModelCatalog.immediateSnapshot();
      const applied = await configuration.persistRuntimeSettings(patch, currentCatalog);
      const guardrail = configuration.guardrailStatus();
      const changedModesSet = new Set<WorkerRuntime>(applied.changedDefaultModeRuntimes);
      const inheritingDshUpdates: AgentConfiguration[] = [];
      for (const agentCfg of projectedAgents()) {
        if (applied.workerRuntimesChanged) {
          refreshWorkerGrants(agentCfg, applied.workerRuntimes);
        }
        if (applied.approvalModelChanged && agentCfg.approval) {
          if (applied.approvalReviewer) {
            agentCfg.approval.reviewer = { ...applied.approvalReviewer };
          } else {
            delete agentCfg.approval.reviewer;
          }
        }
        if (
          applied.runtimeDefaultModesChanged
          && (agentCfg.mainRuntime ?? 'dsh') === 'dsh'
          && !agentCfg.runtimeMode
          && changedModesSet.has('dsh')
        ) {
          const stored = configuration.current(agentCfg.agentId);
          if (stored && !stored.runtime_mode && stored.approval_mode !== 'cc') {
            const refreshed = configuration.runtime(stored);
            agentCfg.approval = refreshed.approval;
            inheritingDshUpdates.push(refreshed);
          }
        }
        agentCfg.guardrailEnabled = agentCfg.mainRuntime && agentCfg.mainRuntime !== 'dsh' ? guardrail.enabled : true;
      }
      // Never block hot-apply on cold executable discovery or slow CLI auth probes.
      const probesWarm = workerModelCatalog.hasCachedProbes();
      const catalog = await workerModelCatalog.immediateSnapshot();
      const propagationTasks: Promise<unknown>[] = [];
      if ((applied.workerRuntimesChanged && probesWarm) || applied.runtimeDefaultModesChanged) {
        propagationTasks.push(fanOutWorkerCatalog(catalog, applied.workerRuntimes).catch(reportError));
      }
      for (const refreshedDsh of inheritingDshUpdates) {
        const part = runtime.forAgent(refreshedDsh.agentId);
        if (part.key !== 'cli-main' && part.runtime.available) {
          propagationTasks.push(
            withPartitionTimeout(
              part.key,
              'configuration.apply',
              part.runtime.request('configuration.apply', refreshedDsh),
            ).catch(reportError),
          );
        }
      }
      if (applied.approvalModelChanged) {
        const revision = ++approvalRevision;
        propagationTasks.push(
          Promise.all(
            [...runtime.partitions.values()].map((partition) =>
              partition.runtime.available
                ? pushApprovalReviewerToPartition(partition.key, revision, applied.approvalReviewer)
                : Promise.resolve(),
            ),
          ).catch(reportError),
        );
        propagationTasks.push(syncGuardrailRuntimeState().catch(reportError));
      }
      if (propagationTasks.length > 0) {
        await awaitBounded(Promise.allSettled(propagationTasks), propagationWaitMs);
      }
      if (applied.workerRuntimesChanged || applied.approvalModelChanged || applied.runtimeDefaultModesChanged) {
        // worker_runtimes, tool_approval_model, and runtime_default_modes are projected outside ConfigurationInspector;
        // notify IM without invalidating the warm tool/skill inspector or aborting in-flight inspections.
        notifyImCapabilitiesChanged();
      }
      const needsBackgroundProbe =
        (applied.workerRuntimesChanged && !probesWarm) ||
        applied.newlyEnabledRuntimes.some((rt) => {
          if (rt === 'dsh') return false;
          if (!probesWarm) return true;
          const item = catalog.find((entry) => entry.runtime === rt);
          return Boolean(item?.available && item.model_probe_status === 'unprobed');
        });
      if (needsBackgroundProbe) {
        void refreshWorkerCatalogAndBroadcast(
          'always',
          undefined,
          applied.workerRuntimesChanged ? { workerRuntimes: applied.workerRuntimes } : undefined,
        ).catch(reportError);
      }
      return {
        worker_runtimes: catalog,
        tool_approval_model: applied.approvalModel,
        guardrail,
        runtime_default_modes: applied.runtimeDefaultModes,
      };
    });
  }
  async function probeNodeAcpWorker(input: CustomAcpWorkerProbeInput) {
    const existingLaunches = await configuration.resolveAcpWorkerLaunchConfigs();
    return probeAcpWorkerDraft({
      input,
      existingLaunches,
      workerPath: configuredWorkerPath(config.gateway?.environment),
      baseEnv: nativeCliEnvironment(),
    });
  }
  async function applyNodeAcpWorkerUpsert(runtimeId: CustomAcpWorkerRuntime, input: CustomAcpWorkerUpsertInput) {
    return serializeAcpRuntime(runtimeId, () =>
      mutate(async () => {
        let normalized: ReturnType<typeof normalizeCustomAcpWorkerUpsert>;
        try {
          normalized = normalizeCustomAcpWorkerUpsert(runtimeId, input);
        } catch (error) {
          throw Object.assign(
            new Error(error instanceof Error ? error.message : 'Invalid custom ACP worker configuration'),
            { error_code: 'invalid_acp_worker' },
          );
        }
        const id = normalized.runtimeId;
        const body = normalized.input;
        const existing = configuration.configuredAcpWorkers().find((item) => item.id === id);
        const currentlyEnabled = configuration.enabledWorkerRuntimes().includes(id);
        const isDraft = Boolean(body.skip_probe);
        const metadataOnly = !isDraft && shouldSkipAcpSaveProbe(existing, currentlyEnabled, body);

        let verifiedProbe: CustomAcpWorkerProbeResult | undefined;
        let probedFingerprint: string | undefined;
        if (!isDraft && !metadataOnly) {
          const existingLaunches = await configuration.resolveAcpWorkerLaunchConfigs();
          probedFingerprint = computeCandidateAcpFingerprint(id, body, existingLaunches);
          const probe = await probeAcpWorkerDraft({
            input: {
              runtime_id: id,
              command: body.command,
              args: body.args,
              mode: body.mode ?? null,
              ...(body.env_updates && body.env_updates.length > 0 ? { env_updates: body.env_updates } : {}),
            },
            existingLaunches,
            workerPath: configuredWorkerPath(config.gateway?.environment),
            baseEnv: nativeCliEnvironment(),
          });
          if (!probe.available) {
            throw Object.assign(new Error(probe.detail || 'ACP v1 探测失败'), {
              error_code: 'acp_worker_probe_failed',
            });
          }
          if (options.updating()) {
            throw Object.assign(new Error('Computer update is in progress'), {
              error_code: 'node_updating',
            });
          }
          verifiedProbe = probe;
        }

        const applied = await configuration.upsertAcpWorker(id, body);
        for (const agentCfg of projectedAgents()) {
          if (agentCfg.mainRuntime === applied.runtimeId) {
            agentCfg.mainRuntimeDisplayName = applied.launchConfig.display_name;
          }
          if (applied.workerRuntimesChanged) {
            refreshWorkerGrants(agentCfg, applied.workerRuntimes);
          }
        }
        const catalog = isDraft
          ? await workerModelCatalog.recordDraftProbe(applied.runtimeId, applied.launchConfig, {
              outcome: body.draft_probe_outcome,
              detail: body.draft_probe_detail,
            })
          : metadataOnly
            ? await workerModelCatalog.syncAfterMetadataEdit()
            : verifiedProbe && acpWorkerConfigFingerprint(applied.launchConfig) === probedFingerprint
              ? await workerModelCatalog.recordVerifiedProbe(applied.runtimeId, applied.launchConfig, verifiedProbe)
              : await workerModelCatalog.refresh(undefined, [applied.runtimeId]);
        await fanOutWorkerCatalog(catalog, applied.workerRuntimesChanged ? applied.workerRuntimes : undefined);
        notifyImCapabilitiesChanged();
        const catalogItem = catalog.find((item) => item.runtime === applied.runtimeId);
        if (!catalogItem) {
          throw Object.assign(new Error('Saved custom ACP worker missing from catalog'), {
            error_code: 'acp_worker_upsert_failed',
          });
        }
        return {
          worker_runtimes: catalog,
          catalog_item: catalogItem,
        };
      }),
    );
  }
  async function applyNodeAcpWorkerDelete(runtimeId: CustomAcpWorkerRuntime) {
    return serializeAcpRuntime(runtimeId, () =>
      mutate(async () => {
        const applied = await configuration.deleteAcpWorker(runtimeId);
        if (applied.workerRuntimesChanged) {
          for (const agentCfg of projectedAgents()) {
            refreshWorkerGrants(agentCfg, applied.workerRuntimes);
          }
        }
        await workerModelCatalog.removeRuntime(applied.runtimeId);
        const catalog = await workerModelCatalog.snapshot();
        await fanOutWorkerCatalog(catalog, applied.workerRuntimesChanged ? applied.workerRuntimes : undefined);
        notifyImCapabilitiesChanged();
        return {
          worker_runtimes: catalog,
        };
      }),
    );
  }
  const capabilityRequests = new CapabilityRequests({
    health: options.health,
    configuration,
    inspector,
    packageManager: installedPackageManager(release),
    workerCatalogSnapshot: () => workerModelCatalog.snapshot(),
    isAgentDisabled: options.isAgentDisabled,
    waitForResidentPartition: async (config, signal) => {
      const partition = runtime.partitions.get(RuntimePartitions.key(config));
      if (!partition || partition.runtime.available || partition.state !== 'starting' || signal.aborted) return;
      await runtime.waitForPartitionStart(partition.key).catch(() => {});
    },
    residentCatalog: async (params) => {
      const partition = runtime.partitions.get(RuntimePartitions.key(params.config));
      if (!partition || !partition.runtime.available) return undefined;
      return (await partition.runtime.request('configuration.catalog', params)) as Parameters<
        typeof import('./capabilities.js').projectCapabilities
      >[0];
    },
  });
  workerModelCatalog.setOnAuthChanged(() => {
    void fanOutWorkerCatalog().catch(reportError);
    notifyImCapabilitiesChanged();
  });
  function notifyImCapabilitiesChanged(options?: { modelRevision?: string; agentId?: string }) {
    if (relay.ready)
      void relay
        .request('node.capabilities.changed', {
          node_id: config.node.node_id,
          ...(options?.modelRevision ? { model_revision: options.modelRevision } : {}),
          ...(options?.agentId ? { agent_id: options.agentId } : {}),
        })
        .catch(reportError);
  }
  function publishCatalogChange(options?: string | { modelRevision?: string; agentId?: string }) {
    const normalized = typeof options === 'string' ? { modelRevision: options } : options;
    if (normalized?.agentId) {
      const workspace = config.agents.find((agent) => agent.agent_id === normalized.agentId)?.workspace_root;
      inspector.invalidate({ agentId: normalized.agentId, ...(workspace ? { workspace } : {}) });
      notifyImCapabilitiesChanged({ agentId: normalized.agentId });
      return;
    }
    if (normalized?.modelRevision) capabilityRequests.invalidateModelReasoning();
    inspector.invalidate();
    notifyImCapabilitiesChanged(normalized);
  }
  configuration.onModelsChanged = (modelRevision) => {
    publishCatalogChange(modelRevision);
    void fanOutWorkerCatalog().catch(reportError);
    void syncGuardrailRuntimeState().catch(reportError);
  };

  function warmOnStartup(stopping: () => boolean) {
    void workerModelCatalog
      .snapshot()
      .then((items) => {
        const needsWarm = items.some(
          (item) =>
            item.runtime !== 'dsh' &&
            item.available &&
            (item.model_probe_status === 'unprobed' || item.model_probe_status === 'cached'),
        );
        if (needsWarm && !stopping())
          return refreshWorkerCatalogAndBroadcast('if-changed', items, { forceAuth: false });
      })
      .catch(reportError);
  }
  return {
    warmOnStartup,
    capabilityRequests,
    currentCatalogRevision,
    syncPartitionWorkerCatalog,
    markPartitionWorkerCatalogStale,
    fanOutWorkerCatalog,
    notifyImCapabilitiesChanged,
    publishCatalogChange,
    refreshWorkerCatalogAndBroadcast,
    applyNodeRuntimeSettings,
    probeNodeAcpWorker,
    applyNodeAcpWorkerUpsert,
    applyNodeAcpWorkerDelete,
  };
}
export type WorkerCatalog = ReturnType<typeof installWorkerCatalog>;
