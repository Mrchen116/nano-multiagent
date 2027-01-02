import { type AgentDeletionLedger } from './agent-deletion.js';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { isPrivateLanHttpOrigin } from './bootstrap.js';
import { inspectDailyBrowserStatus } from './browser-pairing.js';
import { NodeConfiguration } from './configuration.js';
import { browserPairingFile, gatewayState, manageGateway } from './lifecycle.js';
import {
  annotateRestartRequiredWorkers,
  catalogToDesktopProbeItems,
  desktopActiveFilePath,
  probeDesktopWorkers,
  readLogTail,
} from './local-admin.js';
import { type ModelSetup } from './model-setup.js';
import { LocalNodeBridge } from './local-bridge.js';
import { stitchLocalLongTurnItems } from './local-work-projection.js';
import { type WorkItem, type WorkTurnPage, type WorkView } from '@nano/product-contracts/im-work-http';
import { createDaemonModelImporter } from './solo-bridge.js';
import { configuredWorkerPath } from './service-path.js';
import { buildWorkerRuntimeCatalog, readWorkerModelsCache, type WorkerModelCatalogManager } from './worker-models.js';
import { type NodeStore, type InboxStore } from '@nano/personal-assistant';
import { type AgentConfiguration } from '@nano/product-contracts';
import {
  extractDesktopProxySettings,
  mergeDesktopEnvironment,
  type DesktopLocalInspectResponse,
} from '@nano/product-contracts/desktop-local';
import { type WorkerCatalog } from './worker-catalog-service.js';
import { type RelaySession } from './relay-session.js';
import { type RuntimeHosts } from './runtime-hosts.js';

const AUTOSTART_STATUS_CACHE_TTL_MS = 60_000;
const CHROME_RUNNING_CACHE_TTL_MS = 20_000;
const WORKER_PROBE_CACHE_TTL_MS = 30_000;

function sameEnvironmentMap(
  left: Record<string, string> | undefined,
  right: Record<string, string> | undefined,
): boolean {
  const a = left ?? {};
  const b = right ?? {};
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && a[key] === b[key]);
}

async function sameCanonicalPath(left: string, right: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    realpath(left).catch(() => resolve(left)),
    realpath(right).catch(() => resolve(right)),
  ]);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

interface LocalOptions {
  configPath: string;
  configuration: NodeConfiguration;
  agents: AgentConfiguration[];
  home: string;
  modelSetup: ModelSetup;
  hosts: RuntimeHosts;
  workers: WorkerCatalog;
  workerModelCatalog: WorkerModelCatalogManager;
  store: NodeStore;
  inbox: InboxStore;
  deletionLedger: AgentDeletionLedger;
  connection: RelaySession;
  updating(): boolean;
  stopping(): boolean;
  trackAdmission<T>(action: () => Promise<T>): Promise<T>;
  prepareChange(operationId: string, opts?: { allowUnavailablePartitions?: boolean }): Promise<boolean>;
  resumeChange(operationId: string): Promise<void>;
  reportError(error: unknown): void;
  activeProductTasks(): number;
  inspectDeps?: {
    probeDesktopWorkers?: typeof probeDesktopWorkers;
    inspectDailyBrowserStatus?: typeof inspectDailyBrowserStatus;
    readLogTail?: typeof readLogTail;
  };
}

/** Serve local IPC from the live Node configuration, journal and admission barrier. */
export function createLocalNodeService(options: LocalOptions) {
  const {
    configPath,
    configuration,
    agents,
    home,
    modelSetup,
    workerModelCatalog,
    store,
    inbox,
    deletionLedger,
    prepareChange,
    resumeChange,
    reportError,
  } = options;
  const { runtime, runningSessionsByPartition } = options.hosts;
  const { relay, localWorkHub, lan } = options.connection;
  const {
    applyNodeRuntimeSettings,
    probeNodeAcpWorker,
    applyNodeAcpWorkerUpsert,
    applyNodeAcpWorkerDelete,
    refreshWorkerCatalogAndBroadcast,
  } = options.workers;
  const config = configuration.value;
  const activeTasksCount = () => {
    let runningSessions = 0;
    for (const set of runningSessionsByPartition.values()) runningSessions += set.size;
    return Math.max(runningSessions, options.activeProductTasks());
  };
  const diagnosticsSnapshot = () => ({
    pid: process.pid,
    relay: options.connection.health.relay,
    work: options.connection.workSync.diagnostic,
    quarantined: inbox.quarantinedCount,
    inspections: options.connection.health.inspections,
  });

  // Track config.yaml mtime+size so out-of-band `autostart-on/off` CLI edits sync cleanly without self-invalidating on daemon writes.
  let lastConfigStamp: string | undefined;
  let scheduledAtLoginEpoch = 0;
  let scheduledAtLoginCache: { value: boolean; checkedAtMs: number } | undefined;
  let scheduledAtLoginInFlight: Promise<boolean> | undefined;
  let chromeRunningCache: { value: { running: boolean; versionOk: boolean }; checkedAtMs: number } | undefined;
  let chromeProbeInFlight: Promise<void> | undefined;
  let workerProbeCache:
    | {
        key: string;
        value: Awaited<ReturnType<typeof probeDesktopWorkers>>;
        checkedAtMs: number;
      }
    | undefined;
  const probeWorkers = options.inspectDeps?.probeDesktopWorkers ?? probeDesktopWorkers;
  const inspectBrowser = options.inspectDeps?.inspectDailyBrowserStatus ?? inspectDailyBrowserStatus;
  const readLogs = options.inspectDeps?.readLogTail ?? readLogTail;

  async function recordOwnConfigMtime(): Promise<void> {
    const info = await stat(configPath).catch(() => undefined);
    if (info) lastConfigStamp = `${info.mtimeMs}:${info.size}`;
  }

  async function syncExternalAutostartFromDisk(): Promise<void> {
    const info = await stat(configPath).catch(() => undefined);
    if (!info) return;
    const stamp = `${info.mtimeMs}:${info.size}`;
    if (lastConfigStamp !== undefined && stamp === lastConfigStamp) return;
    try {
      const disk = await NodeConfiguration.read(configPath);
      const diskAutostart = disk.value.gateway?.autostart;
      if (diskAutostart !== config.gateway?.autostart) {
        if (!config.gateway) config.gateway = {};
        if (diskAutostart === undefined) delete config.gateway.autostart;
        else config.gateway.autostart = diskAutostart;
      }
      // Only advance stamp after read succeeds so transient file-lock failures retry cleanly.
      lastConfigStamp = stamp;
      // Bump epoch and drop any in-flight pre-edit probe so stale results cannot poison the cache.
      scheduledAtLoginEpoch += 1;
      scheduledAtLoginCache = undefined;
      scheduledAtLoginInFlight = undefined;
      workerProbeCache = undefined;
    } catch {
      // Keep live in-memory config and retry mtime sync on the next call.
    }
  }

  function refreshScheduledAtLogin(): Promise<boolean> {
    if (process.platform !== 'win32' || options.stopping() || !existsSync(desktopActiveFilePath(configPath))) {
      return Promise.resolve(false);
    }
    if (!scheduledAtLoginInFlight) {
      const runEpoch = scheduledAtLoginEpoch;
      const run = manageGateway(configPath, config, 'autostart-status')
        .then((res) => {
          const enabled = res.text === 'enabled';
          if (!options.stopping() && runEpoch === scheduledAtLoginEpoch) {
            scheduledAtLoginCache = { value: enabled, checkedAtMs: Date.now() };
          }
          return enabled;
        })
        .catch(() => scheduledAtLoginCache?.value ?? false)
        .finally(() => {
          if (scheduledAtLoginInFlight === run) scheduledAtLoginInFlight = undefined;
        });
      scheduledAtLoginInFlight = run;
    }
    return scheduledAtLoginInFlight;
  }

  async function resolveScheduledAtLogin(): Promise<boolean> {
    if (process.platform !== 'win32' || !existsSync(desktopActiveFilePath(configPath))) return false;
    if (scheduledAtLoginCache && Date.now() - scheduledAtLoginCache.checkedAtMs < AUTOSTART_STATUS_CACHE_TTL_MS) {
      return scheduledAtLoginCache.value;
    }
    return refreshScheduledAtLogin();
  }

  function triggerChromeRunningProbe(): void {
    if (process.platform !== 'darwin' && process.platform !== 'win32') return;
    if (options.stopping() || chromeProbeInFlight) return;
    const pairingFile = browserPairingFile(configPath, config.node);
    const run = inspectBrowser(pairingFile)
      .then((status) => {
        if (!options.stopping()) {
          chromeRunningCache = {
            value: { running: status.chrome_running, versionOk: status.chrome_version_ok },
            checkedAtMs: Date.now(),
          };
        }
      })
      .catch(() => {})
      .finally(() => {
        if (chromeProbeInFlight === run) chromeProbeInFlight = undefined;
      });
    chromeProbeInFlight = run;
  }

  async function resolveLiveWorkerProbes(
    workerPath: string | undefined,
    acpLaunches: Awaited<ReturnType<NodeConfiguration['resolveAcpWorkerLaunchConfigs']>>,
    force = false,
  ) {
    const key = JSON.stringify([
      workerPath ?? '',
      acpLaunches.map((item) => [item.id, item.command, item.env ?? null]),
    ]);
    if (
      !force &&
      workerProbeCache &&
      workerProbeCache.key === key &&
      Date.now() - workerProbeCache.checkedAtMs < WORKER_PROBE_CACHE_TTL_MS
    ) {
      return workerProbeCache.value;
    }
    const probed = await probeWorkers(workerPath, acpLaunches);
    workerProbeCache = { key, value: probed, checkedAtMs: Date.now() };
    return probed;
  }

  async function annotateLiveWorkers(workerRuntimes: Awaited<ReturnType<typeof workerModelCatalog.snapshot>>) {
    const workerPath = configuredWorkerPath(config.gateway?.environment);
    const acpLaunches = await configuration.resolveAcpWorkerLaunchConfigs();
    const localProbes = await resolveLiveWorkerProbes(workerPath, acpLaunches, true);
    return annotateRestartRequiredWorkers(workerRuntimes, localProbes);
  }

  async function inspectLiveLocalNode(input: {
    logQuery?: string;
    includeLogs?: boolean;
    includeBrowser?: boolean;
    probeChrome?: boolean;
    includeWorkers?: boolean;
  }): Promise<DesktopLocalInspectResponse> {
    const desktopManaged = existsSync(desktopActiveFilePath(configPath));
    if (!desktopManaged) {
      throw Object.assign(new Error('Local node is not desktop-managed'), { error_code: 'not_desktop_managed' });
    }
    const rawState = await gatewayState(configPath);
    if (
      rawState &&
      (rawState.pid !== process.pid ||
        !rawState.config_path ||
        !(await sameCanonicalPath(rawState.config_path, configPath)))
    ) {
      throw Object.assign(new Error('Gateway state belongs to another process or config'), {
        error_code: 'state_mismatch',
      });
    }
    const includeLogs = input.includeLogs !== false;
    const includeBrowser = input.includeBrowser !== false;
    const probeChrome = includeBrowser && input.probeChrome !== false;
    const includeWorkers = input.includeWorkers !== false;

    await syncExternalAutostartFromDisk();
    if (
      probeChrome &&
      (!chromeRunningCache || Date.now() - chromeRunningCache.checkedAtMs >= CHROME_RUNNING_CACHE_TTL_MS)
    ) {
      triggerChromeRunningProbe();
    }
    const workerPath = configuredWorkerPath(config.gateway?.environment);
    const acpLaunches = includeWorkers ? await configuration.resolveAcpWorkerLaunchConfigs() : [];
    const { proxy, userEnvironment } = extractDesktopProxySettings(config.gateway?.environment);
    const [scheduledAtLogin, liveCatalog, rawWorkers, cache, browser, logs] = await Promise.all([
      resolveScheduledAtLogin(),
      includeWorkers ? workerModelCatalog.cachedSnapshot().catch(() => undefined) : Promise.resolve(undefined),
      includeWorkers ? resolveLiveWorkerProbes(workerPath, acpLaunches) : Promise.resolve(undefined),
      includeWorkers ? readWorkerModelsCache(configuration.ownerRoot) : Promise.resolve(undefined),
      includeBrowser
        ? inspectBrowser(browserPairingFile(configPath, config.node), undefined, {
            chromeRunning: chromeRunningCache?.value ?? { running: false, versionOk: false },
          })
        : Promise.resolve(undefined),
      includeLogs ? readLogs(configPath, input.logQuery) : Promise.resolve([]),
    ]);
    const workerRuntimesList = configuration.enabledWorkerRuntimes();
    const workers =
      includeWorkers && rawWorkers && cache
        ? liveCatalog
          ? annotateRestartRequiredWorkers(liveCatalog, rawWorkers)
          : catalogToDesktopProbeItems(
              buildWorkerRuntimeCatalog(config, rawWorkers, cache, new Set(), new Set(), acpLaunches),
            )
        : undefined;
    return {
      ownership: 'managed_online',
      node_name: config.node.node_name ?? config.node.node_id ?? hostname(),
      version: rawState?.release?.version ?? 'source',
      autostart: config.gateway?.autostart !== false,
      scheduled_at_login: scheduledAtLogin,
      ...(rawState?.desktop_proxy_generation ? { desktop_proxy_generation: rawState.desktop_proxy_generation } : {}),
      diagnostics: diagnosticsSnapshot(),
      node_id: config.node.node_id,
      owner_id: config.node.user_id,
      desktop_managed: true,
      running: true,
      ready: rawState ? Boolean(rawState.ready) : !options.stopping(),
      connected: relay.ready,
      active_tasks: activeTasksCount(),
      pid: process.pid,
      ...(rawState?.runtime_pid ? { runtime_pid: rawState.runtime_pid } : {}),
      worker_runtime: workerRuntimesList[0] ?? 'dsh',
      worker_runtimes: workerRuntimesList,
      runtime_default_modes: configuration.runtimeDefaultModes(),
      ...(workers !== undefined ? { workers } : {}),
      ...(browser !== undefined ? { browser } : {}),
      proxy,
      tool_approval_model: config.llm.tool_approval_model ?? null,
      guardrail: configuration.guardrailStatus(),
      registered_models: config.llm.providers.flatMap((provider) =>
        provider.models.map((model) => ({
          name: model.name,
          display_name: model.display_name ?? model.id ?? model.name,
        })),
      ),
      environment: userEnvironment,
      agents: config.agents.map((agent) => ({
        agent_id: agent.agent_id,
        display_name: String(agent.title ?? agent.display_name ?? agent.agent_id),
        workspace_root: agent.workspace_root,
      })),
      logs,
    };
  }

  function readableAgent(agentId: string, ownerId: string) {
    if (ownerId !== config.node.user_id || deletionLedger.read(agentId) || inbox.isDeletedAgent(agentId)) return;
    return agents.find((item) => item.agentId === agentId && item.mode === 'global');
  }
  const daemonModelImporter = createDaemonModelImporter({
    configuration,
    runtime,
    dshHome: home,
    isBusy: () => options.updating() || modelSetup.busy,
  });
  const localBridge = new LocalNodeBridge({
    configPath,
    nodeId: config.node.node_id,
    ownerId: () => config.node.user_id,
    nodeEpoch: () => relay.registration?.node_epoch,
    ready: () => !options.stopping(),
    connected: () => relay.ready,
    bindings: () => store.bindings(),
    runtime,
    diagnostics: diagnosticsSnapshot,
    inspect: inspectLiveLocalNode,
    workerSnapshot: () => workerModelCatalog.snapshot(),
    refreshWorkers: async () => {
      const worker_runtimes = await refreshWorkerCatalogAndBroadcast('always');
      return { worker_runtimes, workers: await annotateLiveWorkers(worker_runtimes) };
    },
    updateHolding: () => options.updating(),
    updateRuntimeSettings: async (patch) => {
      await syncExternalAutostartFromDisk();
      if (patch.environment !== undefined) {
        let mergedEnvironment: Record<string, string>;
        try {
          mergedEnvironment = mergeDesktopEnvironment(config.gateway?.environment, undefined, patch.environment);
        } catch (error) {
          throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), {
            error_code: 'invalid_env_var',
          });
        }
        if (!sameEnvironmentMap(config.gateway?.environment, mergedEnvironment)) {
          throw Object.assign(new Error('Environment variables changed; restart required'), {
            error_code: 'restart_required',
          });
        }
      }
      const result = await applyNodeRuntimeSettings({
        ...(patch.worker_runtimes !== undefined ? { worker_runtimes: patch.worker_runtimes } : {}),
        ...(patch.tool_approval_model !== undefined ? { tool_approval_model: patch.tool_approval_model } : {}),
        ...(patch.runtime_default_modes !== undefined ? { runtime_default_modes: patch.runtime_default_modes } : {}),
      });
      workerProbeCache = undefined;
      await recordOwnConfigMtime();
      return result;
    },
    importModels: async (input) => {
      if (options.updating() || modelSetup.busy) {
        throw Object.assign(new Error('节点正在执行模型变更或更新，请稍后重试'), { error_code: 'node_busy' });
      }
      return options.trackAdmission(() => daemonModelImporter(input));
    },
    syncAgentKnowledge: async ({ target_agent_id, custom_knowledge }) => {
      const next = await configuration.setAgentKnowledge(target_agent_id, custom_knowledge);
      if (!next) return { synced: false };
      await runtime.request('configuration.apply', next);
      const live = agents.find((agent) => agent.agentId === target_agent_id);
      if (live) Object.assign(live, next);
      return { synced: true };
    },
    probeAcpWorker: probeNodeAcpWorker,
    upsertAcpWorker: async (runtimeId, input) => {
      await syncExternalAutostartFromDisk();
      const result = await applyNodeAcpWorkerUpsert(runtimeId, input);
      await recordOwnConfigMtime();
      return { ...result, workers: await annotateLiveWorkers(result.worker_runtimes) };
    },
    deleteAcpWorker: async (runtimeId) => {
      await syncExternalAutostartFromDisk();
      const result = await applyNodeAcpWorkerDelete(runtimeId);
      await recordOwnConfigMtime();
      return { ...result, workers: await annotateLiveWorkers(result.worker_runtimes) };
    },
    work: {
      check: (agentId, ownerId) => {
        const agent = readableAgent(agentId, ownerId);
        if (!agent) return { available: false, node_id: config.node.node_id, main_session_id: null };
        const mainBinding = store
          .bindings()
          .find((b) => b.agentId === agentId && b.conversationId === `global:${agentId}`);
        return {
          available: true,
          node_id: config.node.node_id,
          main_session_id: mainBinding?.sessionId ?? null,
        };
      },
      snapshot: (agentId, ownerId) => {
        const agent = readableAgent(agentId, ownerId);
        if (!agent) return null;
        const life = store.lifecycle.snapshot(agentId);
        const mainBinding = store
          .bindings()
          .find((b) => b.agentId === agentId && b.conversationId === `global:${agentId}`);
        const res = inbox.workStore.query({
          agent_id: agentId,
          owner_id: ownerId,
          action: 'view',
          timeline: 'combined',
          view_mode: 'full',
          catalog: 'inline',
          limit: 20,
        });
        if (!res.ok) return null;
        const data = res.data as Record<string, unknown>;
        const mainSessionId = (data.main_session_id as string | null) ?? mainBinding?.sessionId ?? null;
        const turns = stitchLocalLongTurnItems(
          inbox.workStore,
          agentId,
          ownerId,
          Array.isArray(data.turns) ? (data.turns as WorkView['turns']) : [],
        );
        const otherExecutions: WorkView['other_executions'] = inbox.workStore
          .allRegisteredSessions()
          .filter((s) => s.root_agent_id === agentId && s.session_id !== mainSessionId && JSON.parse(s.payload).maintenance_kind !== 'dreaming')
          .map((s) => {
            const parsed = JSON.parse(s.payload) as Record<string, unknown>;
            return {
              session_id: s.session_id,
              scope: s.scope as WorkView['other_executions'][number]['scope'],
              title: typeof parsed.title === 'string' ? parsed.title : null,
              description: typeof parsed.description === 'string' ? parsed.description : null,
              status: typeof parsed.status === 'string' ? parsed.status : null,
              parent_session_id: s.parent_session_id,
              parent_tool_call_id: typeof parsed.parent_tool_call_id === 'string' ? parsed.parent_tool_call_id : null,
              ...(s.runtime ? { runtime: s.runtime as WorkView['other_executions'][number]['runtime'] } : {}),
              ...(s.runtime_display_name ? { runtime_display_name: s.runtime_display_name } : {}),
              retired: s.retired === 1,
              has_work_records: true,
            };
          });
        const mainRunning = turns.some(
          (t) => t.session_id === mainSessionId && (t.status === 'running' || t.status === 'waiting_permission'),
        );
        return {
          root_agent_id: agentId,
          main_session_id: mainSessionId,
          timeline: 'combined',
          main_runtime: agent.mainRuntime ?? 'dsh',
          main_execution: mainRunning ? 'running' : 'idle',
          node_connection_state: options.stopping() ? 'offline' : 'online',
          record_sync_state: 'current',
          revision: inbox.journalSeq,
          latest_main_usage: (data.latest_main_usage as WorkView['latest_main_usage']) ?? null,
          turns,
          other_executions: otherExecutions,
          next_cursor: (data.next_cursor as string | null) ?? null,
          next_turn_id: (data.next_turn_id as string | null) ?? null,
          next_turn_seq: (data.next_turn_seq as number | null) ?? null,
          detail_source: 'node',
          progress: localWorkHub.latestProgress(agentId) ?? undefined,
          lifecycle_disabled: life?.desired === 'disabled' && life.observed === 'disabled',
          lifecycle_stopping: life?.desired === 'disabled' && life.observed !== 'disabled',
          health: inbox.readAgentHealth(agentId) ?? { state: 'healthy' },
        };
      },
      turns: (agentId, ownerId, params) => {
        const agent = readableAgent(agentId, ownerId);
        if (!agent) return null;
        const res = inbox.workStore.query({
          agent_id: agentId,
          owner_id: ownerId,
          ...(params.beforeSeq !== undefined
            ? { action: 'view' as const, timeline: 'combined' as const, before_seq: params.beforeSeq }
            : { action: 'turns' as const, session_id: params.sessionId }),
          ...(params.beforeTurn ? { before_turn: params.beforeTurn } : {}),
          limit: params.limit ?? 20,
          view_mode: 'full',
          catalog: 'inline',
        });
        if (!res.ok) return null;
        const data = res.data as Record<string, unknown>;
        return {
          turns: stitchLocalLongTurnItems(
            inbox.workStore,
            agentId,
            ownerId,
            Array.isArray(data.turns) ? (data.turns as WorkTurnPage['turns']) : [],
          ),
          next_cursor: (data.next_cursor as string | null) ?? null,
          next_turn_id: (data.next_turn_id as string | null) ?? null,
          next_turn_seq: (data.next_turn_seq as number | null) ?? null,
          detail_source: 'node',
        };
      },
      item: (agentId, ownerId, params) => {
        const agent = readableAgent(agentId, ownerId);
        if (!agent) return null;
        const res = inbox.workStore.query({
          agent_id: agentId,
          owner_id: ownerId,
          action: 'item',
          session_id: params.sessionId,
          turn_id: params.turnId,
          item_id: params.itemId,
        });
        return res.ok ? (res.data as WorkItem) : null;
      },
      subscribe: (observerId, agentId, send) => localWorkHub.subscribe(observerId, agentId, send),
    },
    holdLanMove: async () => {
      const lanEligible = Boolean(lan || isPrivateLanHttpOrigin(config.im_service.url));
      if (!lanEligible || options.updating() || options.stopping()) return;
      const operationId = randomUUID();
      const release = () => {
        if (!options.stopping()) void resumeChange(operationId).catch(reportError);
      };
      let ready = false;
      try {
        ready = await prepareChange(operationId, { allowUnavailablePartitions: true });
        if (ready) return release;
      } finally {
        if (!ready && !options.stopping()) {
          await resumeChange(operationId).catch(reportError);
        }
      }
    },
    activeTasks: () => {
      let runningSessions = 0;
      for (const set of runningSessionsByPartition.values()) runningSessions += set.size;

      return Math.max(runningSessions, options.activeProductTasks());
    },
  });
  const origStart = localBridge.start.bind(localBridge);
  localBridge.start = async () => {
    await origStart();
    // Warm mtime and Windows autostart-status asynchronously after the bridge starts.
    // Chrome running status is probed lazily only when an inspect explicitly requests probeChrome.
    if (!options.stopping()) {
      void recordOwnConfigMtime();
      if (process.platform === 'win32' && existsSync(desktopActiveFilePath(configPath))) {
        void refreshScheduledAtLogin();
      }
    }
  };
  return localBridge;
}
