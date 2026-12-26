import { resolve } from 'node:path';
import { RuntimePartitions } from './runtime-partitions.js';
import { type NodeConfiguration } from './configuration.js';
import { installedPackageManager } from './release.js';
import { CapabilityRequests } from './capability-requests.js';
import { probeDesktopWorkers } from './local-admin.js';
import { configuredWorkerPath } from './service-path.js';
import {
  probeAcpWorkerDraft,
  registeredDshModelDescriptors,
  WorkerModelCatalogManager,
} from './worker-models.js';
import { type WebRelayConnection } from '@nano/channels';
import {
  defaultWorkerRuntimeFor,
  type AgentConfiguration,
  type CustomAcpWorkerProbeInput,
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
}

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
  const config = configuration.value;
  const workerModelCatalog = catalogState.manager;
  let catalogRevision = 0;
  const partitionSyncedRevision = new Map<string, number>();
  const partitionRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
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
    partitionSyncedRevision.delete(partitionKey);
  }

  function currentCatalogRevision(): number {
    return catalogRevision;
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
      await partition.runtime.request('runtime.workers.catalog.updated', payload);
      const prev = partitionSyncedRevision.get(partitionKey) ?? 0;
      if (revision > prev) partitionSyncedRevision.set(partitionKey, revision);
      clearPartitionRetry(partitionKey);
    } catch (error) {
      reportError(error);
      if (attempt < 1 && !partitionRetryTimers.has(partitionKey)) {
        const timer = setTimeout(() => {
          partitionRetryTimers.delete(partitionKey);
          void syncPartitionWorkerCatalog(partitionKey, undefined, attempt + 1).catch(reportError);
        }, 1_500);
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
    if (targetRevision === 0 || synced >= targetRevision) return;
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
        acp: item.acp ?? null,
      })),
    );
  }
  async function refreshWorkerCatalogAndBroadcast(
    notifyMode: 'always' | 'if-changed' | 'never' = 'never',
    previousCatalog?: Awaited<ReturnType<typeof workerModelCatalog.snapshot>>,
    options?: { forceAuth?: boolean },
  ) {
    const beforeFingerprint =
      notifyMode === 'if-changed' && previousCatalog ? workerCatalogChangeFingerprint(previousCatalog) : null;
    const catalog = await workerModelCatalog.refresh(undefined, undefined, options);
    await fanOutWorkerCatalog(catalog);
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
      await cliPartition.runtime
        .request('runtime.guardrail.updated', { enabled: guardrail.enabled })
        .catch(reportError);
    }
    if (!guardrail.enabled) {
      await options.reclaimDormantOrdinary?.().catch(reportError);
    } else if (
      runtime.isDormant('ordinary') &&
      [...projectedAgents()].some((a) => a.mainRuntime && a.mainRuntime !== 'dsh' && Boolean(a.personal))
    ) {
      // Pre-warm ordinary DSH asynchronously so the first external-CLI PA review has low latency.
      void runtime.startOrdinary().catch(reportError);
    }
  }
  async function applyNodeRuntimeSettings(patch: {
    worker_runtimes?: WorkerRuntime[];
    tool_approval_model?: string | null;
  }) {
    return mutate(async () => {
      const applied = await configuration.persistRuntimeSettings(patch);
      const nextDefaultRuntime = defaultWorkerRuntimeFor(applied.workerRuntimes);
      const guardrail = configuration.guardrailStatus();
      for (const agentCfg of projectedAgents()) {
        if (applied.workerRuntimesChanged) {
          agentCfg.workerRuntimes = [...applied.workerRuntimes];
          agentCfg.workerRuntime = agentCfg.workerPolicy?.default_runtime ?? nextDefaultRuntime;
        }
        if (applied.approvalModelChanged && agentCfg.approval) {
          if (applied.approvalReviewer) {
            agentCfg.approval.reviewer = { ...applied.approvalReviewer };
          } else {
            delete agentCfg.approval.reviewer;
          }
        }
        agentCfg.guardrailEnabled = agentCfg.mainRuntime && agentCfg.mainRuntime !== 'dsh' ? guardrail.enabled : true;
      }
      const catalog = await workerModelCatalog.snapshot();
      await fanOutWorkerCatalog(catalog, applied.workerRuntimesChanged ? applied.workerRuntimes : undefined);
      if (applied.approvalModelChanged) {
        await Promise.all(
          [...runtime.partitions.values()].map((partition) =>
            partition.runtime.available
              ? partition.runtime
                  .request('runtime.approval.reviewer.updated', {
                    reviewer: applied.approvalReviewer,
                  })
                  .catch(reportError)
              : Promise.resolve(),
          ),
        );
        await syncGuardrailRuntimeState();
      }
      if (applied.workerRuntimesChanged || applied.approvalModelChanged) {
        publishCatalogChange();
      }
      const needsBackgroundProbe = applied.newlyEnabledRuntimes.some((rt) => {
        if (rt === 'dsh') return false;
        const item = catalog.find((entry) => entry.runtime === rt);
        return Boolean(item?.available && item.model_probe_status === 'unprobed');
      });
      if (needsBackgroundProbe) {
        void refreshWorkerCatalogAndBroadcast('always').catch(reportError);
      }
      return {
        worker_runtimes: catalog,
        tool_approval_model: applied.approvalModel,
        guardrail,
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
    return mutate(async () => {
      const applied = await configuration.upsertAcpWorker(runtimeId, input);
      for (const agentCfg of projectedAgents()) {
        if (agentCfg.mainRuntime === applied.runtimeId) {
          agentCfg.mainRuntimeDisplayName = applied.launchConfig.display_name;
        }
        if (applied.workerRuntimesChanged) {
          agentCfg.workerRuntimes = [...applied.workerRuntimes];
          agentCfg.workerRuntime =
            agentCfg.workerPolicy?.default_runtime ?? defaultWorkerRuntimeFor(applied.workerRuntimes);
        }
      }
      const catalog = input.skip_probe
        ? await workerModelCatalog.recordDraftProbe(applied.runtimeId, applied.launchConfig, {
            outcome: input.draft_probe_outcome,
            detail: input.draft_probe_detail,
          })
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
    });
  }
  async function applyNodeAcpWorkerDelete(runtimeId: CustomAcpWorkerRuntime) {
    return mutate(async () => {
      const applied = await configuration.deleteAcpWorker(runtimeId);
      if (applied.workerRuntimesChanged) {
        const nextDefaultRuntime = defaultWorkerRuntimeFor(applied.workerRuntimes);
        for (const agentCfg of projectedAgents()) {
          agentCfg.workerRuntimes = [...applied.workerRuntimes];
          agentCfg.workerRuntime = agentCfg.workerPolicy?.default_runtime ?? nextDefaultRuntime;
        }
      }
      await workerModelCatalog.removeRuntime(applied.runtimeId);
      const catalog = await workerModelCatalog.snapshot();
      await fanOutWorkerCatalog(catalog, applied.workerRuntimesChanged ? applied.workerRuntimes : undefined);
      notifyImCapabilitiesChanged();
      return {
        worker_runtimes: catalog,
      };
    });
  }
  const capabilityRequests = new CapabilityRequests({
    health: options.health,
    configuration,
    inspector,
    packageManager: installedPackageManager(release),
    workerCatalogSnapshot: () => workerModelCatalog.snapshot(),
    isAgentDisabled: options.isAgentDisabled,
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
