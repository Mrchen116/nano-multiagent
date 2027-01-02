import { access, constants, lstat, open, readFile, realpath } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import {
  DESKTOP_PROXY_MANAGED_KEYS,
  extractDesktopProxySettings,
  isBlockedDesktopOpenPath,
  mergeDesktopEnvironment,
  redactUrlCredentials,
  type DesktopBrowserActionInput,
  type DesktopBrowserActionResponse,
  type DesktopLocalConfigInput,
  type DesktopLocalInspectResponse,
  type DesktopWorkerProbeItem,
} from '@nano/product-contracts/desktop-local';
import {
  normalizeCustomAcpWorkerUpsert,
  normalizeNodeWorkerRuntimes,
  type CustomAcpWorkerProbeInput,
  type CustomAcpWorkerProbeResult,
  type CustomAcpWorkerRuntime,
  type ResolvedAcpWorkerLaunchConfig,
  type CustomAcpWorkerUpsertInput,
  type WorkerRuntime,
  type WorkerRuntimeCatalogItem,
} from '@nano/product-contracts/worker-runtimes';
import { cliSearchPath } from '@nano/cli-runtime';
import { resolveWorkerExecutable } from '@nano/dsh-integration/client';
import { bootstrapNode } from './bootstrap.js';
import {
  BrowserPairingRequestError,
  handleNodeBrowserRequest,
  inspectDailyBrowserStatus,
  type BrowserPairingDeps,
} from './browser-pairing.js';
import {
  acpWorkerConfigFingerprint,
  NodeConfiguration,
  type NodeConfigurationFile,
  type StoredAcpWorkerConfig,
} from './configuration.js';
import { bindDevice } from './device-binding.js';
import {
  applyGatewayEnvironment,
  atomicPrivate,
  browserPairingFile,
  GATEWAY_CONFIG_MISMATCH_MESSAGE,
  GatewayConfigMismatchError,
  gatewayState,
  inspectGatewayStateConflict,
  manageGateway,
  processBirth,
  stopForDesktopExit,
} from './lifecycle.js';
import { isPathWithinRoot } from './platform-io.js';
import { buildServicePath, buildWorkerProbeEnv, configuredWorkerPath, splitServicePath } from './service-path.js';
import { windowsHost } from './windows-platform.js';
import {
  buildWorkerRuntimeCatalog,
  computeCandidateAcpFingerprint,
  probeAcpWorkerDraft,
  readWorkerModelsCache,
  shouldSkipAcpSaveProbe,
  WorkerModelCatalogManager,
  type WorkerModelProberDeps,
} from './worker-models.js';
import {
  confirmRuntimeSettingsConverged,
  DEFAULT_ACP_BRIDGE_TIMEOUT_MS,
  mapAcpBridgeErrorStatus,
  pingBridgeActiveTasks,
  readDiagnostics,
  requestBridgeDeleteAcpWorker,
  requestBridgeProbeAcpWorker,
  requestBridgeRefreshWorkers,
  requestBridgeUpdateRuntimeSettings,
  requestBridgeUpsertAcpWorker,
  requestBridgeWorkerSnapshot,
} from './local-admin-bridge.js';
export {
  confirmRuntimeSettingsConverged,
  requestBridgeDeleteAcpWorker,
  requestBridgeImportModels,
  requestBridgeInspect,
  requestBridgeSyncAgentKnowledge,
  requestBridgeUpdateRuntimeSettings,
  requestBridgeUpsertAcpWorker,
  type BridgeDeleteAcpOutcome,
  type BridgeImportModelsOutcome,
  type BridgeInspectOutcome,
  type BridgeRuntimeUpdateOutcome,
  type BridgeSyncKnowledgeOutcome,
  type BridgeUpsertAcpOutcome,
} from './local-admin-bridge.js';

import {connectionConfigPathForOrigin, LocalAdminHttpError, type LocalInspectInput} from './local-connection.js';
export {connectionConfigPathForOrigin, inspectLocalNode, LocalAdminHttpError} from './local-connection.js';

export const desktopActiveFilePath = (configPath: string) => join(dirname(configPath), '.desktop-active.json');

/** Probe local CLI and configured custom ACP worker runtimes using the unified service search path. */
export async function probeDesktopWorkers(
  candidatePath?: string,
  acpWorkers?: readonly (StoredAcpWorkerConfig | ResolvedAcpWorkerLaunchConfig)[],
): Promise<DesktopWorkerProbeItem[]> {
  const explicitEmptyPath = candidatePath !== undefined && candidatePath.trim() === '';
  const effectiveSearchPath = explicitEmptyPath
    ? ''
    : buildServicePath({
        configuredPath: candidatePath,
        basePath: cliSearchPath(process.env),
      });
  const uniqueDirs = splitServicePath(effectiveSearchPath);

  const findBinary = async (binary: string): Promise<string | null> => {
    if (process.platform === 'win32') {
      const {findWindowsWorker} = await import('@nano/dsh-integration/client');
      return findWindowsWorker(binary, effectiveSearchPath);
    }
    for (const dir of uniqueDirs) {
      const full = join(dir, binary);
      try {
        await access(full, constants.X_OK);
        const stat = await lstat(full);
        if (stat.isFile() || stat.isSymbolicLink()) return full;
      } catch {
        // Try next directory.
      }
    }
    return null;
  };

  const [codexPath, claudePath, agyPath, customProbes] = await Promise.all([
    findBinary('codex'),
    findBinary('claude'),
    findBinary('agy'),
    Promise.all(
      (acpWorkers ?? []).map(async worker => {
        const privatePath = configuredWorkerPath(worker.env);
        const executable = await resolveWorkerExecutable(worker.command, privatePath ?? effectiveSearchPath);
        // Only the public command can leave the node when the search directory is private.
        const resolvedPath = executable && privatePath !== undefined ? worker.command : executable;
        const envKeys = [...new Set([...('env_keys' in worker ? worker.env_keys ?? [] : []), ...Object.keys(worker.env ?? {})])].sort();
        const item: DesktopWorkerProbeItem = {
          runtime: worker.id,
          display_name: worker.display_name,
          source: 'custom_acp',
          available: resolvedPath !== null,
          resolved_path: resolvedPath,
          detail: resolvedPath ? `已检测到 · ${resolvedPath}` : `未找到命令 ${worker.command}`,
          acp: {
            command: worker.command,
            args: [...worker.args],
            ...(worker.mode ? { mode: worker.mode } : {}),
            env_keys: envKeys,
          },
        };
        return item;
      }),
    ),
  ]);
  return [
    {
      runtime: 'dsh',
      source: 'builtin',
      available: true,
      resolved_path: process.execPath,
      detail: '内置受管 DSH 运行时已就绪',
    },
    {
      runtime: 'codex',
      source: 'builtin',
      available: codexPath !== null,
      resolved_path: codexPath,
      detail: codexPath ? `已检测到 · ${codexPath}` : '未在当前 PATH 中找到 codex',
    },
    {
      runtime: 'claude',
      source: 'builtin',
      available: claudePath !== null,
      resolved_path: claudePath,
      detail: claudePath ? `已检测到 · ${claudePath}` : '未在当前 PATH 中找到 claude',
    },
    {
      runtime: 'antigravity',
      source: 'builtin',
      available: agyPath !== null,
      resolved_path: agyPath,
      detail: agyPath ? `已检测到 · ${agyPath}` : '未在当前 PATH 中找到 agy',
    },
    ...customProbes,
  ];
}

function sameEnvironment(
  left: Record<string, string> | undefined,
  right: Record<string, string> | undefined,
): boolean {
  const a = left ?? {};
  const b = right ?? {};
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every(key => Object.prototype.hasOwnProperty.call(b, key) && a[key] === b[key]);
}

/** Project worker catalog entries into Desktop local-node probe rows. */
export function catalogToDesktopProbeItems(catalog: readonly WorkerRuntimeCatalogItem[]): DesktopWorkerProbeItem[] {
  return catalog.map(item => ({
    runtime: item.runtime,
    ...(item.display_name ? { display_name: item.display_name } : {}),
    ...(item.source ? { source: item.source } : {}),
    available: item.available,
    resolved_path: item.resolved_path,
    detail: item.detail,
    model_probe_status: item.model_probe_status,
    default_model: item.default_model,
    models: item.models,
    checked_at: item.checked_at,
    ...(item.acp ? { acp: item.acp } : {}),
  }));
}

/** Annotate live Gateway worker catalog items when a CLI exists locally on disk but is missing from the running Gateway's PATH. */
export function annotateRestartRequiredWorkers(
  liveCatalog: readonly WorkerRuntimeCatalogItem[],
  localProbes: readonly DesktopWorkerProbeItem[],
): DesktopWorkerProbeItem[] {
  return catalogToDesktopProbeItems(liveCatalog).map(item => {
    if (item.runtime === 'dsh' || item.available) return item;
    // Custom ACP entries with a resolved path failed handshake/auth rather than PATH discovery.
    if (item.source === 'custom_acp' && item.resolved_path) return item;
    const local = localProbes.find(probe => probe.runtime === item.runtime);
    if (local?.available && local.resolved_path) {
      return {
        ...item,
        available: false,
        resolved_path: local.resolved_path,
        restart_required: true,
        detail: `已检测到 · ${local.resolved_path}（当前运行中的节点进程尚未加载该路径，重启节点后生效）`,
      };
    }
    return item;
  });
}

/** Refresh local worker model catalogs via the running daemon bridge, falling back to local probing when stopped. */
export async function refreshLocalNodeWorkers(input: {
  origin: string;
  ownerId: string;
  configPath?: string;
  proberDeps?: WorkerModelProberDeps;
}): Promise<{ worker_runtimes: WorkerRuntimeCatalogItem[]; workers: DesktopWorkerProbeItem[]; delegated_to_daemon: boolean }> {
  const configPath = connectionConfigPathForOrigin(input.origin, input.configPath);
  if (!existsSync(configPath)) {
    throw new LocalAdminHttpError(404, 'not_bound', 'This computer is not connected yet');
  }
  const config = await NodeConfiguration.read(configPath);
  if (!input.ownerId || config.value.node.user_id !== input.ownerId) {
    throw new LocalAdminHttpError(403, 'foreign_owner', 'This computer belongs to another account');
  }
  const environment = config.value.gateway?.environment;
  const workerPath = configuredWorkerPath(environment);
  const beforeState = await gatewayState(config.path);
  const live = Boolean(beforeState && (await processBirth(beforeState.pid)) === beforeState.process_start);
  if (live) {
    const [delegated, localProbes] = await Promise.all([
      requestBridgeRefreshWorkers(config.path, input.ownerId),
      probeDesktopWorkers(workerPath, await config.resolveAcpWorkerLaunchConfigs()),
    ]);
    if (delegated) {
      return {
        worker_runtimes: delegated,
        workers: annotateRestartRequiredWorkers(delegated, localProbes),
        delegated_to_daemon: true,
      };
    }
  }
  const manager = new WorkerModelCatalogManager(
    () => config.ownerRoot,
    () => config.value,
    async () => probeDesktopWorkers(workerPath, await config.resolveAcpWorkerLaunchConfigs()),
    () => buildWorkerProbeEnv(environment),
    { ...input.proberDeps, resolveAcpLaunches: () => config.resolveAcpWorkerLaunchConfigs() },
  );
  const refreshed = await manager.refresh();
  return {
    worker_runtimes: refreshed,
    workers: catalogToDesktopProbeItems(refreshed),
    delegated_to_daemon: false,
  };
}

/** Read-only dry-run probe for a local custom ACP worker via the running daemon bridge or directly when stopped. */
export async function probeLocalNodeAcpWorker(input: {
  origin: string;
  ownerId: string;
  input: CustomAcpWorkerProbeInput;
  configPath?: string;
  bridgeTimeoutMs?: number;
  proberDeps?: WorkerModelProberDeps;
}): Promise<{ probe: CustomAcpWorkerProbeResult; delegated_to_daemon: boolean }> {
  const configPath = connectionConfigPathForOrigin(input.origin, input.configPath);
  if (!existsSync(configPath)) {
    throw new LocalAdminHttpError(404, 'not_bound', 'This computer is not connected yet');
  }
  const config = await NodeConfiguration.read(configPath);
  if (!input.ownerId || config.value.node.user_id !== input.ownerId) {
    throw new LocalAdminHttpError(403, 'foreign_owner', 'This computer belongs to another account');
  }
  const environment = config.value.gateway?.environment;
  const workerPath = configuredWorkerPath(environment);
  const beforeState = await gatewayState(config.path);
  const live = Boolean(beforeState && (await processBirth(beforeState.pid)) === beforeState.process_start);
  if (live) {
    const bridged = await requestBridgeProbeAcpWorker(
      config.path,
      input.ownerId,
      input.input,
      input.bridgeTimeoutMs ?? DEFAULT_ACP_BRIDGE_TIMEOUT_MS,
    );
    if (bridged.kind === 'ok') {
      return { probe: bridged.result, delegated_to_daemon: true };
    }
    if (bridged.kind === 'error') {
      throw new LocalAdminHttpError(bridged.status, bridged.code, bridged.message);
    }
    if (bridged.kind === 'timeout') {
      throw new LocalAdminHttpError(
        504,
        'acp_worker_bridge_timeout',
        '本机节点探测自定义 ACP 引擎超时，请检查引擎启动状态后重试',
      );
    }
    throw new LocalAdminHttpError(
      503,
      'local_node_bridge_unavailable',
      '本机节点守护进程桥接暂不可达，请确认本机节点运行正常后重试',
    );
  }
  try {
    const probe = await probeAcpWorkerDraft({
      input: input.input,
      existingLaunches: await config.resolveAcpWorkerLaunchConfigs(),
      workerPath,
      baseEnv: buildWorkerProbeEnv(environment),
      timeoutMs: input.proberDeps?.timeoutMs,
      signal: input.proberDeps?.signal,
      now: input.proberDeps?.now,
      probeCustomAcp: input.proberDeps?.probeCustomAcp,
    });
    return { probe, delegated_to_daemon: false };
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'error_code' in error && typeof (error as { error_code?: unknown }).error_code === 'string'
        ? (error as { error_code: string }).error_code
        : 'acp_worker_probe_failed';
    throw new LocalAdminHttpError(mapAcpBridgeErrorStatus(code), code, error instanceof Error ? error.message : String(error));
  }
}

/** Create or update a local custom ACP worker via the running daemon bridge or directly on disk when stopped. */
export async function upsertLocalNodeAcpWorker(input: {
  origin: string;
  ownerId: string;
  runtimeId: CustomAcpWorkerRuntime;
  input: CustomAcpWorkerUpsertInput;
  configPath?: string;
  bridgeTimeoutMs?: number;
  proberDeps?: WorkerModelProberDeps;
}): Promise<{
  worker_runtimes: WorkerRuntimeCatalogItem[];
  workers: DesktopWorkerProbeItem[];
  catalog_item: WorkerRuntimeCatalogItem;
  delegated_to_daemon: boolean;
}> {
  const configPath = connectionConfigPathForOrigin(input.origin, input.configPath);
  if (!existsSync(configPath)) {
    throw new LocalAdminHttpError(404, 'not_bound', 'This computer is not connected yet');
  }
  const config = await NodeConfiguration.read(configPath);
  if (!input.ownerId || config.value.node.user_id !== input.ownerId) {
    throw new LocalAdminHttpError(403, 'foreign_owner', 'This computer belongs to another account');
  }
  const environment = config.value.gateway?.environment;
  const workerPath = configuredWorkerPath(environment);
  const beforeState = await gatewayState(config.path);
  const live = Boolean(beforeState && (await processBirth(beforeState.pid)) === beforeState.process_start);
  if (live) {
    const bridged = await requestBridgeUpsertAcpWorker(
      config.path,
      input.ownerId,
      input.runtimeId,
      input.input,
      input.bridgeTimeoutMs ?? DEFAULT_ACP_BRIDGE_TIMEOUT_MS,
    );
    if (bridged.kind === 'ok') {
      const reloaded = await NodeConfiguration.read(config.path);
      const localProbes = await probeDesktopWorkers(workerPath, await reloaded.resolveAcpWorkerLaunchConfigs());
      return {
        worker_runtimes: bridged.worker_runtimes,
        workers: annotateRestartRequiredWorkers(bridged.worker_runtimes, localProbes),
        catalog_item: bridged.catalog_item,
        delegated_to_daemon: true,
      };
    }
    if (bridged.kind === 'error') {
      throw new LocalAdminHttpError(bridged.status, bridged.code, bridged.message);
    }
    if (bridged.kind === 'timeout') {
      throw new LocalAdminHttpError(
        504,
        'acp_worker_bridge_timeout',
        '本机节点保存并探测自定义 ACP 引擎超时，请稍后重试',
      );
    }
    if (bridged.kind === 'receipt_lost') {
      throw new LocalAdminHttpError(
        503,
        'acp_worker_bridge_receipt_lost',
        '本机节点保存自定义 ACP 引擎回执中断，未能确认是否已生效，未重复写入，请刷新状态后确认或重试',
      );
    }
    throw new LocalAdminHttpError(
      503,
      'local_node_bridge_unavailable',
      '本机节点守护进程桥接暂不可达，为避免配置与运行态不一致未写入磁盘，请检查节点状态后重试',
    );
  }
  let normalized: ReturnType<typeof normalizeCustomAcpWorkerUpsert>;
  try {
    normalized = normalizeCustomAcpWorkerUpsert(input.runtimeId, input.input);
  } catch (error) {
    throw new LocalAdminHttpError(
      422,
      'invalid_acp_worker',
      error instanceof Error ? error.message : 'Invalid custom ACP worker configuration',
    );
  }
  const id = normalized.runtimeId;
  const body = normalized.input;
  const existing = config.configuredAcpWorkers().find(item => item.id === id);
  const currentlyEnabled = config.enabledWorkerRuntimes().includes(id);
  const isDraft = Boolean(body.skip_probe);
  const metadataOnly = !isDraft && shouldSkipAcpSaveProbe(existing, currentlyEnabled, body);

  let verifiedProbe: CustomAcpWorkerProbeResult | undefined;
  let probedFingerprint: string | undefined;
  if (!isDraft && !metadataOnly) {
    const existingLaunches = await config.resolveAcpWorkerLaunchConfigs();
    probedFingerprint = computeCandidateAcpFingerprint(id, body, existingLaunches);
    let probe: CustomAcpWorkerProbeResult;
    try {
      probe = await probeAcpWorkerDraft({
        input: {
          runtime_id: id,
          command: body.command,
          args: body.args,
          mode: body.mode ?? null,
          ...(body.env_updates && body.env_updates.length > 0 ? { env_updates: body.env_updates } : {}),
        },
        existingLaunches,
        workerPath,
        baseEnv: buildWorkerProbeEnv(environment),
        timeoutMs: input.proberDeps?.timeoutMs,
        signal: input.proberDeps?.signal,
        now: input.proberDeps?.now,
        probeCustomAcp: input.proberDeps?.probeCustomAcp,
      });
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'error_code' in error && typeof (error as { error_code?: unknown }).error_code === 'string'
          ? (error as { error_code: string }).error_code
          : 'acp_worker_probe_failed';
      throw new LocalAdminHttpError(
        mapAcpBridgeErrorStatus(code),
        code,
        error instanceof Error ? error.message : String(error),
      );
    }
    if (!probe.available) {
      throw new LocalAdminHttpError(422, 'acp_worker_probe_failed', probe.detail || 'ACP v1 探测失败');
    }
    verifiedProbe = probe;
  }

  let applied: Awaited<ReturnType<NodeConfiguration['upsertAcpWorker']>>;
  try {
    applied = await config.upsertAcpWorker(id, body);
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'error_code' in error && typeof (error as { error_code?: unknown }).error_code === 'string'
        ? (error as { error_code: string }).error_code
        : 'invalid_acp_worker';
    throw new LocalAdminHttpError(mapAcpBridgeErrorStatus(code), code, error instanceof Error ? error.message : String(error));
  }
  const manager = new WorkerModelCatalogManager(
    () => config.ownerRoot,
    () => config.value,
    async () => probeDesktopWorkers(workerPath, await config.resolveAcpWorkerLaunchConfigs()),
    () => buildWorkerProbeEnv(environment),
    { ...input.proberDeps, resolveAcpLaunches: () => config.resolveAcpWorkerLaunchConfigs() },
  );
  const catalog = isDraft
    ? await manager.recordDraftProbe(applied.runtimeId, applied.launchConfig, {
        outcome: body.draft_probe_outcome,
        detail: body.draft_probe_detail,
      })
    : metadataOnly
      ? await manager.syncAfterMetadataEdit()
      : verifiedProbe && acpWorkerConfigFingerprint(applied.launchConfig) === probedFingerprint
        ? await manager.recordVerifiedProbe(applied.runtimeId, applied.launchConfig, verifiedProbe)
        : await manager.refresh(undefined, [applied.runtimeId]);
  const catalogItem = catalog.find(item => item.runtime === applied.runtimeId);
  if (!catalogItem) {
    throw new LocalAdminHttpError(500, 'acp_worker_upsert_failed', 'Saved custom ACP worker missing from catalog');
  }
  return {
    worker_runtimes: catalog,
    workers: catalogToDesktopProbeItems(catalog),
    catalog_item: catalogItem,
    delegated_to_daemon: false,
  };
}

/** Delete a local custom ACP worker via the running daemon bridge or directly on disk when stopped. */
export async function deleteLocalNodeAcpWorker(input: {
  origin: string;
  ownerId: string;
  runtimeId: CustomAcpWorkerRuntime;
  configPath?: string;
  proberDeps?: WorkerModelProberDeps;
}): Promise<{
  worker_runtimes: WorkerRuntimeCatalogItem[];
  workers: DesktopWorkerProbeItem[];
  delegated_to_daemon: boolean;
}> {
  const configPath = connectionConfigPathForOrigin(input.origin, input.configPath);
  if (!existsSync(configPath)) {
    throw new LocalAdminHttpError(404, 'not_bound', 'This computer is not connected yet');
  }
  const config = await NodeConfiguration.read(configPath);
  if (!input.ownerId || config.value.node.user_id !== input.ownerId) {
    throw new LocalAdminHttpError(403, 'foreign_owner', 'This computer belongs to another account');
  }
  const environment = config.value.gateway?.environment;
  const workerPath = configuredWorkerPath(environment);
  const beforeState = await gatewayState(config.path);
  const live = Boolean(beforeState && (await processBirth(beforeState.pid)) === beforeState.process_start);
  if (live) {
    const bridged = await requestBridgeDeleteAcpWorker(config.path, input.ownerId, input.runtimeId);
    if (bridged.kind === 'ok') {
      const reloaded = await NodeConfiguration.read(config.path);
      const localProbes = await probeDesktopWorkers(workerPath, await reloaded.resolveAcpWorkerLaunchConfigs());
      return {
        worker_runtimes: bridged.worker_runtimes,
        workers: annotateRestartRequiredWorkers(bridged.worker_runtimes, localProbes),
        delegated_to_daemon: true,
      };
    }
    if (bridged.kind === 'error') {
      throw new LocalAdminHttpError(bridged.status, bridged.code, bridged.message);
    }
    if (bridged.kind === 'timeout') {
      throw new LocalAdminHttpError(
        504,
        'acp_worker_bridge_timeout',
        '本机节点删除自定义 ACP 引擎超时，请稍后重试',
      );
    }
    if (bridged.kind === 'receipt_lost') {
      const [snapshot, reloaded] = await Promise.all([
        requestBridgeWorkerSnapshot(config.path, input.ownerId),
        NodeConfiguration.read(config.path).catch(() => null),
      ]);
      if (
        snapshot &&
        reloaded &&
        !snapshot.some(item => item.runtime === input.runtimeId) &&
        !reloaded.configuredAcpWorkers().some(item => item.id === input.runtimeId)
      ) {
        const localProbes = await probeDesktopWorkers(workerPath, await reloaded.resolveAcpWorkerLaunchConfigs());
        return {
          worker_runtimes: snapshot,
          workers: annotateRestartRequiredWorkers(snapshot, localProbes),
          delegated_to_daemon: true,
        };
      }
      throw new LocalAdminHttpError(
        503,
        'acp_worker_bridge_receipt_lost',
        '本机节点删除自定义 ACP 引擎回执中断，未能确认是否已生效，未重复修改配置，请刷新状态后确认或重试',
      );
    }
  }
  try {
    await config.deleteAcpWorker(input.runtimeId);
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'error_code' in error && typeof (error as { error_code?: unknown }).error_code === 'string'
        ? (error as { error_code: string }).error_code
        : 'acp_worker_delete_failed';
    throw new LocalAdminHttpError(mapAcpBridgeErrorStatus(code), code, error instanceof Error ? error.message : String(error));
  }
  const manager = new WorkerModelCatalogManager(
    () => config.ownerRoot,
    () => config.value,
    async () => probeDesktopWorkers(workerPath, await config.resolveAcpWorkerLaunchConfigs()),
    () => buildWorkerProbeEnv(environment),
    { ...input.proberDeps, resolveAcpLaunches: () => config.resolveAcpWorkerLaunchConfigs() },
  );
  await manager.removeRuntime(input.runtimeId);
  const catalog = await manager.snapshot();
  return {
    worker_runtimes: catalog,
    workers: catalogToDesktopProbeItems(catalog),
    delegated_to_daemon: false,
  };
}

const AUTH_HEADER_SECRET_RE = /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/-]+=*/gi;

function redactDiagnosticText(text: string): string {
  return redactUrlCredentials(text).replace(AUTH_HEADER_SECRET_RE, '[redacted-auth]');
}

const DEFAULT_LOG_TAIL_WINDOW_BYTES = 256 * 1024;
const MAX_LOG_TAIL_SCAN_BYTES = 4 * 1024 * 1024;

/** Read and redact a bounded tail of `gateway.log` without loading multi-megabyte log histories into memory.
 *
 * Args:
 *   configPath: Node configuration file path locating `gateway.log` in the same directory.
 *   query: Optional case-insensitive filter matched strictly against already-redacted lines.
 *   maxLines: Maximum number of trailing lines to return (default 200).
 *
 * Returns:
 *   Redacted trailing non-empty log lines.
 */
export async function readLogTail(configPath: string, query?: string, maxLines = 200): Promise<string[]> {
  const safeMaxLines = Math.max(0, Math.trunc(maxLines));
  if (safeMaxLines === 0) return [];
  const logPath = join(dirname(configPath), 'gateway.log');
  const needle = query?.trim().toLowerCase() || '';
  let handle;
  try {
    handle = await open(logPath, 'r');
    const { size } = await handle.stat();
    if (size <= 0) return [];

    let windowBytes = needle
      ? Math.min(size, MAX_LOG_TAIL_SCAN_BYTES)
      : Math.min(size, Math.max(DEFAULT_LOG_TAIL_WINDOW_BYTES, safeMaxLines * 2048));

    for (;;) {
      const startOffset = Math.max(0, size - windowBytes);
      const buffer = Buffer.allocUnsafe(size - startOffset);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, startOffset);
      if (bytesRead <= 0) return [];

      let slice = buffer.subarray(0, bytesRead);
      if (startOffset > 0) {
        const firstNewline = slice.indexOf(0x0a);
        if (firstNewline === -1) {
          if (windowBytes < Math.min(size, MAX_LOG_TAIL_SCAN_BYTES)) {
            windowBytes = Math.min(size, Math.min(MAX_LOG_TAIL_SCAN_BYTES, windowBytes * 2));
            continue;
          }
          // Single line exceeds the maximum bounded scan cap; align past any leading UTF-8 continuation bytes.
          let utf8Start = 0;
          while (utf8Start < slice.length && utf8Start < 3 && (slice[utf8Start]! & 0xc0) === 0x80) {
            utf8Start++;
          }
          slice = slice.subarray(utf8Start);
        } else {
          slice = slice.subarray(firstNewline + 1);
        }
      }

      const rawLines = slice.toString('utf8').split(/\r?\n/).filter(Boolean);
      if (!needle) {
        if (rawLines.length < safeMaxLines && startOffset > 0 && windowBytes < MAX_LOG_TAIL_SCAN_BYTES) {
          windowBytes = Math.min(size, Math.min(MAX_LOG_TAIL_SCAN_BYTES, windowBytes * 2));
          continue;
        }
        return rawLines.slice(-safeMaxLines).map(redactDiagnosticText);
      }

      // Redact credentials before filtering so `?log_query=` cannot act as a password oracle.
      return rawLines
        .map(redactDiagnosticText)
        .filter(line => line.toLowerCase().includes(needle))
        .slice(-safeMaxLines);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function disableStandaloneWindowsTaskIfPresent(configPath: string): Promise<void> {
  if (process.platform !== 'win32' || process.env.NANO_TEST_AUTOSTART_DIR) return;
  try {
    await windowsHost('retire-standalone', {config:configPath});
  } catch {
    // Best-effort cleanup when taking over a feat-781 lightweight node.
  }
}

/** Inspect local node status, configuration, workers, and logs with strict `owner_id` isolation. */
export async function inspectConfiguredLocalNode(input: LocalInspectInput, configPath: string): Promise<DesktopLocalInspectResponse> {
  const config = await NodeConfiguration.read(configPath);
  const value = config.value;
  const environment = value.gateway?.environment;
  const workerPath = configuredWorkerPath(environment);
  const nodeName = value.node.node_name ?? value.node.node_id ?? hostname();
  const includeLogs = input.includeLogs !== false;
  const includeBrowser = input.includeBrowser !== false;
  const probeChrome = includeBrowser && input.probeChrome !== false;
  const includeWorkers = input.includeWorkers !== false;
  const probeWorkers = input.inspectDeps?.probeDesktopWorkers ?? probeDesktopWorkers;
  const inspectBrowser = input.inspectDeps?.inspectDailyBrowserStatus ?? inspectDailyBrowserStatus;
  const readLogs = input.inspectDeps?.readLogTail ?? readLogTail;

  if (input.supervisionOnly && (!value.node.user_id || !value.im_service.token)) {
    return { ownership: 'unbound', node_name: nodeName };
  }
  if (!value.node.user_id || !value.im_service.token) {
    const workers = includeWorkers ? await probeWorkers(workerPath) : undefined;
    return {
      ownership: 'unbound',
      node_id: value.node.node_id,
      node_name: nodeName,
      ...(workers !== undefined ? { workers } : {}),
    };
  }
  if (!input.ownerId || value.node.user_id !== input.ownerId) {
    return {
      ownership: 'foreign_owner',
      node_name: nodeName,
    };
  }

  const desktopActivePath = desktopActiveFilePath(configPath);
  const desktopManaged = existsSync(desktopActivePath);
  const stateCheck = await inspectGatewayStateConflict(config.path);
  const rawState = stateCheck.kind === 'same_config' ? stateCheck.state : undefined;
  const live = Boolean(rawState && (await processBirth(rawState.pid)) === rawState.process_start);
  const stateConflict = stateCheck.kind === 'live_mismatch'
    ? {
        code: 'gateway_config_mismatch',
        message: GATEWAY_CONFIG_MISMATCH_MESSAGE,
        ...(stateCheck.state.config_path ? { config_path: stateCheck.state.config_path } : {}),
      }
    : undefined;
  const ownership = !desktopManaged
    ? 'takeover_available'
    : live
      ? 'managed_online'
      : 'managed_stopped';
  let stoppedManagedVersion: string | undefined;
  if (!live && desktopManaged) {
    try {
      const parsed = JSON.parse(await readFile(desktopActivePath, 'utf8')) as { version?: unknown };
      if (typeof parsed.version === 'string' && parsed.version.trim()) {
        stoppedManagedVersion = parsed.version.trim();
      }
    } catch {
      // Fall back to default version when pointer is unreadable.
    }
  }

  // A Windows gateway task may still start this connection independently of the desktop Run item.
  const scheduledAtLogin = desktopManaged && process.platform === 'win32'
    ? (await manageGateway(config.path, value, 'autostart-status')).text === 'enabled'
    : false;
  const status = {
    ownership,
    node_name: nodeName,
    version: rawState?.release?.version ?? stoppedManagedVersion ?? 'source',
    autostart: value.gateway?.autostart !== false,
    ...(live && rawState?.desktop_proxy_generation
      ? { desktop_proxy_generation: rawState.desktop_proxy_generation }
      : {}),
    ...(stateConflict ? { state_conflict: stateConflict } : {}),
  } satisfies DesktopLocalInspectResponse;
  const loginStatus = { ...status, scheduled_at_login: scheduledAtLogin };
  if (input.supervisionOnly) return loginStatus;
  const activeTasks = live ? await pingBridgeActiveTasks(configPath) : 0;
  const { proxy, userEnvironment } = extractDesktopProxySettings(value.gateway?.environment);
  const acpLaunches = includeWorkers ? await config.resolveAcpWorkerLaunchConfigs() : [];
  const browserDeps = probeChrome
    ? input.browserDeps
    : { ...input.browserDeps, skipChromeProcessProbe: true };
  const [liveCatalog, rawWorkers, cache, browser, logs, diagnostics] = await Promise.all([
    includeWorkers && live ? requestBridgeWorkerSnapshot(configPath, input.ownerId) : Promise.resolve(null),
    includeWorkers ? probeWorkers(workerPath, acpLaunches) : Promise.resolve(null),
    includeWorkers ? readWorkerModelsCache(config.ownerRoot) : Promise.resolve(undefined),
    includeBrowser
      ? inspectBrowser(browserPairingFile(configPath, value.node), undefined, browserDeps)
      : Promise.resolve(undefined),
    includeLogs ? readLogs(configPath, input.logQuery) : Promise.resolve([]),
    live && desktopManaged && rawState ? readDiagnostics(configPath, input.ownerId, value.node.node_id, rawState.pid) : undefined,
  ]);
  const workerRuntimesList = config.enabledWorkerRuntimes();
  const workers =
    includeWorkers && rawWorkers && cache
      ? liveCatalog
        ? annotateRestartRequiredWorkers(liveCatalog, rawWorkers)
        : catalogToDesktopProbeItems(buildWorkerRuntimeCatalog(value, rawWorkers, cache, new Set(), new Set(), acpLaunches))
      : undefined;
  return {
    ...loginStatus,
    ...(diagnostics ? {diagnostics} : {}),
    node_id: value.node.node_id,
    owner_id: value.node.user_id,
    desktop_managed: desktopManaged,
    running: live,
    ready: live ? Boolean(rawState?.ready) : false,
    connected: live ? Boolean(rawState?.connected) : false,
    active_tasks: activeTasks,
    ...(live && rawState ? { pid: rawState.pid, ...(rawState.runtime_pid ? { runtime_pid: rawState.runtime_pid } : {}) } : {}),
    worker_runtime: workerRuntimesList[0] ?? 'dsh',
    worker_runtimes: workerRuntimesList,
    ...(workers !== undefined ? { workers } : {}),
    ...(browser !== undefined ? { browser } : {}),
    proxy,
    tool_approval_model: value.llm.tool_approval_model ?? null,
    guardrail: config.guardrailStatus(),
    registered_models: value.llm.providers.flatMap(provider =>
      provider.models.map(model => ({
        name: model.name,
        display_name: model.display_name ?? model.id ?? model.name,
      })),
    ),
    environment: userEnvironment,
    agents: value.agents.map(agent => ({
      agent_id: agent.agent_id,
      display_name: String(agent.title ?? agent.display_name ?? agent.agent_id),
      workspace_root: agent.workspace_root,
    })),
    logs,
  };
}

/** Bind a fresh computer, smoothly take over a same-owner node, or guard cross-owner device transfer. */
export async function connectLocalNode(input: {
  origin: string;
  ownerId: string;
  accessToken: string;
  lanImId?: string;
  confirmTransfer?: boolean;
  configPath?: string;
  activeMetadata?: { sha256?: string | null; version?: string; version_root?: string; ui_root?: string };
}): Promise<{ ok: true; node_id: string; node_name: string; ready: boolean; autostart: boolean; pid?: number }> {
  if (!input.ownerId || !input.accessToken) {
    throw new LocalAdminHttpError(401, 'unauthorized', 'Sign in before connecting this computer');
  }
  const targetPath = connectionConfigPathForOrigin(input.origin, input.configPath);
  const config = await bootstrapNode(input.origin, targetPath, input.lanImId);
  const value = config.value;
  const sameOwnerBound = value.node.user_id === input.ownerId && Boolean(value.im_service.token);

  if (!sameOwnerBound && value.node.user_id && value.node.user_id !== input.ownerId && !input.confirmTransfer) {
    throw new LocalAdminHttpError(
      409,
      'transfer_confirmation_required',
      'This computer is already bound to another account. Explicit device transfer confirmation is required.',
      { node_name: value.node.node_name ?? value.node.node_id },
    );
  }

  // A retry from the same owner must not restart a cold runtime that already claimed this binding.
  if (!sameOwnerBound || !existsSync(desktopActiveFilePath(config.path))) {
    await manageGateway(config.path, value, 'stop');
    await disableStandaloneWindowsTaskIfPresent(config.path);
  }

  if (!sameOwnerBound) {
    try {
      await bindDevice(config, {
        inAppAccessToken: input.accessToken,
        confirmTransfer: Boolean(input.confirmTransfer),
        signal: AbortSignal.timeout(45_000),
        confirm: async () => Boolean(input.confirmTransfer),
        open: () => {},
        report: () => {},
      });
    } catch (error) {
      if ((error as { code?: string }).code === 'transfer_confirmation_required') {
        throw new LocalAdminHttpError(
          409,
          'transfer_confirmation_required',
          'Explicit device transfer confirmation is required',
          { node_name: value.node.node_name ?? value.node.node_id },
        );
      }
      throw error;
    }
  }

  const refreshed = await NodeConfiguration.read(config.path);
  await atomicPrivate(desktopActiveFilePath(config.path), {
    managed_by: 'crewden-desktop',
    sha256: input.activeMetadata?.sha256 ?? null,
    version: input.activeMetadata?.version ?? 'source',
    version_root: input.activeMetadata?.version_root ?? null,
    ui_root: input.activeMetadata?.ui_root ?? null,
    updated_at: new Date().toISOString(),
  });
  applyGatewayEnvironment(refreshed.value);
  const started = await manageGateway(refreshed.path, refreshed.value, 'ensure-started');
  return {
    ok: true,
    node_id: refreshed.value.node.node_id,
    node_name: refreshed.value.node.node_name ?? refreshed.value.node.node_id,
    ready: Boolean(started.state?.ready),
    autostart: refreshed.value.gateway?.autostart !== false,
    ...(started.state?.pid ? { pid: started.state.pid } : {}),
  };
}

/** Control local node lifecycle (`start`, `stop`, `restart`, `autostart-on`, `autostart-off`) for its owner. */
export async function controlLocalNodeLifecycle(input: {
  origin: string;
  ownerId: string;
  action: 'start' | 'stop' | 'restart' | 'autostart-on' | 'autostart-off';
  preserveUserStopped?: boolean;
  configPath?: string;
}): Promise<{ ok: true; autostart: boolean; running: boolean; active_tasks: number }> {
  const configPath = connectionConfigPathForOrigin(input.origin, input.configPath);
  if (!existsSync(configPath)) {
    throw new LocalAdminHttpError(404, 'not_bound', 'This computer is not connected yet');
  }
  const config = await NodeConfiguration.read(configPath);
  if (!input.ownerId || config.value.node.user_id !== input.ownerId) {
    throw new LocalAdminHttpError(403, 'foreign_owner', 'This computer belongs to another account');
  }

  if (input.action === 'stop' && input.preserveUserStopped && process.env.CREWDEN_DESKTOP_EXIT_DEADLINE_MS) {
    await stopForDesktopExit(config.path, Number(process.env.CREWDEN_DESKTOP_EXIT_DEADLINE_MS));
    return { ok: true, autostart: config.value.gateway?.autostart !== false, running: false, active_tasks: 0 };
  }

  if (input.action === 'autostart-on' || input.action === 'autostart-off') {
    const enabled = input.action === 'autostart-on';
    const next: NodeConfigurationFile = {
      ...config.value,
      gateway: { ...(config.value.gateway ?? {}), autostart: enabled },
    };
    const previous = { ...config.value };
    const rawState = await gatewayState(config.path);
    const running = Boolean(rawState && (await processBirth(rawState.pid)) === rawState.process_start);
    const activeTasks = running ? await pingBridgeActiveTasks(config.path) : 0;
    await config.persistNodeSettings(next);
    try {
      await manageGateway(config.path, next, input.action);
    } catch (error) {
      await config.persistNodeSettings(previous);
      throw error;
    }
    return { ok: true, autostart: enabled, running, active_tasks: activeTasks };
  }

  const activeFile = desktopActiveFilePath(config.path);
  if (existsSync(activeFile) && !(input.action === 'stop' && input.preserveUserStopped)) {
    const prevActive = JSON.parse(await readFile(activeFile, 'utf8')) as Record<string, unknown>;
    await atomicPrivate(activeFile, {
      ...prevActive,
      user_stopped: input.action === 'stop',
      updated_at: new Date().toISOString(),
    });
  }

  if (input.action !== 'stop') {
    config.validateNodeSettings();
    for (const agent of config.value.agents) config.runtime(agent);
  }
  applyGatewayEnvironment(config.value);
  try {
    await manageGateway(config.path, config.value, input.action);
  } catch (error) {
    if (error instanceof GatewayConfigMismatchError) {
      throw new LocalAdminHttpError(
        409,
        error.code,
        error.message,
        error.stateConfigPath ? { config_path: error.stateConfigPath } : undefined,
      );
    }
    throw error;
  }
  const rawState = await gatewayState(config.path);
  const running = Boolean(rawState && (await processBirth(rawState.pid)) === rawState.process_start);
  const activeTasks = running ? await pingBridgeActiveTasks(config.path) : 0;
  return {
    ok: true,
    autostart: config.value.gateway?.autostart !== false,
    running,
    active_tasks: activeTasks,
  };
}

function classifyConfigValidationCode(message: string): string {
  if (message.includes('socks://')) return 'invalid_proxy_scheme';
  if (message.includes('Proxy credentials')) return 'invalid_proxy_credentials';
  if (message.includes('Proxy URL')) return 'invalid_proxy_url';
  if (message.includes('tool_approval_model')) return 'unregistered_approval_model';
  if (message.includes('worker_runtime')) return 'invalid_worker_runtime';
  if (message.includes('environment variable') || message.includes('NO_PROXY') || message.includes('managed automatically')) {
    return 'invalid_env_var';
  }
  return 'invalid_config';
}

const PROXY_MANAGED_KEY_SET = new Set<string>(DESKTOP_PROXY_MANAGED_KEYS);

function isDesktopBrokerManaged(): boolean {
  return (
    process.env.CREWDEN_DESKTOP_MANAGED === '1' &&
    Boolean(process.env.CREWDEN_DESKTOP_PROXY_BROKER_URL?.trim())
  );
}

function clearRemovedProcessEnvKeys(
  previousConfiguredEnv: Record<string, string> | undefined,
  nextConfiguredEnv: Record<string, string>,
): void {
  const preserveBrokerKeys = isDesktopBrokerManaged();
  if (!preserveBrokerKeys) {
    for (const key of DESKTOP_PROXY_MANAGED_KEYS) {
      if (!(key in nextConfiguredEnv)) {
        delete process.env[key];
      }
    }
  }
  for (const key of Object.keys(previousConfiguredEnv ?? {})) {
    if (preserveBrokerKeys && PROXY_MANAGED_KEY_SET.has(key)) continue;
    if (key !== 'NANO_OWNER_CONFIG_ROOT' && !(key in nextConfiguredEnv)) {
      delete process.env[key];
    }
  }
}

function restoreProcessEnvSnapshot(snapshot: Record<string, string | undefined>): void {
  for (const key of Object.keys(process.env)) {
    if (!(key in snapshot)) {
      delete process.env[key];
    }
  }
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

/** Atomically validate, persist, and apply local node configuration with automatic rollback on failed restart. */
export async function updateLocalNodeConfig(input: {
  origin: string;
  ownerId: string;
  update: DesktopLocalConfigInput;
  configPath?: string;
  bridgeTimeoutMs?: number;
}): Promise<{ ok: true; restarted: boolean; running: boolean }> {
  const configPath = connectionConfigPathForOrigin(input.origin, input.configPath);
  if (!existsSync(configPath)) {
    throw new LocalAdminHttpError(404, 'not_bound', 'This computer is not connected yet');
  }
  const originalRaw = await readFile(configPath, 'utf8');
  const config = await NodeConfiguration.read(configPath);
  if (!input.ownerId || config.value.node.user_id !== input.ownerId) {
    throw new LocalAdminHttpError(403, 'foreign_owner', 'This computer belongs to another account');
  }

  const hasEnvironmentPatch = input.update.environment !== undefined || input.update.proxy !== undefined;
  let mergedEnvironment: Record<string, string>;
  try {
    mergedEnvironment = hasEnvironmentPatch
      ? mergeDesktopEnvironment(
          config.value.gateway?.environment,
          input.update.proxy,
          input.update.environment,
        )
      : { ...(config.value.gateway?.environment ?? {}) };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new LocalAdminHttpError(422, classifyConfigValidationCode(msg), redactDiagnosticText(msg));
  }

  const hasApprovalPatch = input.update.tool_approval_model !== undefined;
  const nextLlm = { ...config.value.llm };
  if (hasApprovalPatch) {
    const trimmedApproval =
      typeof input.update.tool_approval_model === 'string'
        ? input.update.tool_approval_model.trim()
        : '';
    if (trimmedApproval) {
      nextLlm.tool_approval_model = trimmedApproval;
    } else {
      delete nextLlm.tool_approval_model;
    }
  }

  const hasRuntimesPatch =
    input.update.worker_runtimes !== undefined || input.update.worker_runtime !== undefined;
  let normalizedWorkerRuntimes: ReturnType<typeof normalizeNodeWorkerRuntimes>;
  try {
    normalizedWorkerRuntimes = hasRuntimesPatch
      ? normalizeNodeWorkerRuntimes(
          input.update.worker_runtimes,
          input.update.worker_runtime,
          config.allowedCustomRuntimeIds(),
        )
      : config.enabledWorkerRuntimes();
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new LocalAdminHttpError(422, classifyConfigValidationCode(msg), msg);
  }

  const nextValue: NodeConfigurationFile = {
    ...config.value,
    llm: nextLlm,
    gateway: {
      ...(config.value.gateway ?? {}),
      worker_runtimes: normalizedWorkerRuntimes,
      worker_runtime: normalizedWorkerRuntimes[0],
      environment: mergedEnvironment,
    },
  };

  try {
    config.validateNodeSettings(nextValue);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new LocalAdminHttpError(422, classifyConfigValidationCode(msg), msg);
  }

  const previousConfiguredEnv = config.value.gateway?.environment
    ? { ...config.value.gateway.environment }
    : undefined;
  const beforeState = await gatewayState(config.path);
  const wasRunning = Boolean(beforeState && (await processBirth(beforeState.pid)) === beforeState.process_start);
  const envChanged = !hasEnvironmentPatch
    ? false
    : isDesktopBrokerManaged() && input.update.proxy === undefined
      ? !sameEnvironment(
          Object.fromEntries(
            Object.entries(previousConfiguredEnv ?? {}).filter(([k]) => !PROXY_MANAGED_KEY_SET.has(k)),
          ),
          Object.fromEntries(
            Object.entries(mergedEnvironment).filter(([k]) => !PROXY_MANAGED_KEY_SET.has(k)),
          ),
        )
      : !sameEnvironment(previousConfiguredEnv, mergedEnvironment);

  // No-op partial environment/proxy PATCH on a running node must not trigger active-task 409 or restart.
  if (wasRunning && !envChanged && !hasRuntimesPatch && !hasApprovalPatch) {
    return { ok: true, restarted: false, running: true };
  }

  // Hot-apply worker_runtimes and/or tool_approval_model without restarting the running daemon when proxy/env did not change.
  if (wasRunning && !envChanged && (hasRuntimesPatch || hasApprovalPatch)) {
    const bridgePatch: { worker_runtimes?: typeof normalizedWorkerRuntimes; tool_approval_model?: string | null } = {
      ...(hasRuntimesPatch ? { worker_runtimes: normalizedWorkerRuntimes } : {}),
      ...(hasApprovalPatch ? { tool_approval_model: nextLlm.tool_approval_model ?? null } : {}),
    };
    const bridged = await requestBridgeUpdateRuntimeSettings(
      config.path,
      input.ownerId,
      bridgePatch,
      input.bridgeTimeoutMs,
    );
    if (bridged.kind === 'ok') {
      return { ok: true, restarted: false, running: true };
    }
    if (bridged.kind === 'error') {
      throw new LocalAdminHttpError(bridged.status, bridged.code, bridged.message);
    }
    if (bridged.kind === 'timeout') {
      throw new LocalAdminHttpError(
        504,
        'runtime_settings_bridge_timeout',
        '本机节点热更新设置超时，未重启本机服务，请稍候刷新状态或重试',
      );
    }
    if (bridged.kind === 'receipt_lost') {
      const converged = await confirmRuntimeSettingsConverged({
        configPath: config.path,
        ownerId: input.ownerId,
        ...(hasRuntimesPatch ? { expectedWorkerRuntimes: normalizedWorkerRuntimes } : {}),
        ...(hasApprovalPatch ? { expectedApprovalModel: nextLlm.tool_approval_model ?? null } : {}),
      });
      if (converged) {
        return { ok: true, restarted: false, running: true };
      }
      throw new LocalAdminHttpError(
        503,
        'runtime_settings_bridge_receipt_lost',
        '本机节点热更新回执中断，未能确认设置是否已生效，未重启本机服务，请刷新状态后确认或重试',
      );
    }
    // Bridge socket unreachable (pre-connect failure): fall through to local file persist + restart gate below.
  }

  if (wasRunning && !input.update.confirm_restart) {
    const activeTasks = await pingBridgeActiveTasks(config.path);
    if (activeTasks > 0) {
      throw new LocalAdminHttpError(
        409,
        'active_tasks_running',
        `There are ${activeTasks} active task(s) running on this computer; confirm restart before applying`,
        { active_tasks: activeTasks },
      );
    }
  }

  try {
    await config.persistNodeSettings(nextValue);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new LocalAdminHttpError(422, classifyConfigValidationCode(msg), redactDiagnosticText(msg));
  }

  if (!wasRunning) {
    return { ok: true, restarted: false, running: false };
  }

  const previousEnv: Record<string, string | undefined> = { ...process.env };
  try {
    clearRemovedProcessEnvKeys(previousConfiguredEnv, mergedEnvironment);
    applyGatewayEnvironment(nextValue);
    await manageGateway(config.path, nextValue, 'restart');
    return { ok: true, restarted: true, running: true };
  } catch (restartError) {
    // Atomically restore the previous working configuration and recover the prior running state.
    await atomicPrivate(config.path, originalRaw);
    restoreProcessEnvSnapshot(previousEnv);
    try {
      const restored = await NodeConfiguration.read(config.path);
      clearRemovedProcessEnvKeys(mergedEnvironment, restored.value.gateway?.environment ?? {});
      applyGatewayEnvironment(restored.value);
      await manageGateway(restored.path, restored.value, 'start').catch(() =>
        manageGateway(restored.path, restored.value, 'restart'),
      );
    } catch {
      // Preserve rollback error surface below.
    }
    const rawErr = restartError instanceof Error ? restartError.message : String(restartError);
    throw new LocalAdminHttpError(
      422,
      'restart_rolled_back',
      `Restart failed and configuration was rolled back: ${redactDiagnosticText(rawErr)}`,
      { rolled_back: true },
    );
  }
}

function isWithinWorkspace(target: string, root: string): boolean {
  return isPathWithinRoot(target, root);
}

/** Validate and canonicalize a local Agent workspace file/directory target for Finder/Explorer reveal or open. */
export async function resolveLocalWorkspaceTarget(input: {
  origin: string;
  ownerId: string;
  agentId: string;
  targetPath: string;
  mode: 'open' | 'reveal' | 'read';
  configPath?: string;
}): Promise<{ ok: true; resolved_path: string; is_directory: boolean; workspace_root: string }> {
  const configPath = connectionConfigPathForOrigin(input.origin, input.configPath);
  if (!existsSync(configPath)) {
    throw new LocalAdminHttpError(404, 'not_bound', 'This computer is not connected yet');
  }
  const config = await NodeConfiguration.read(configPath);
  if (!input.ownerId || config.value.node.user_id !== input.ownerId) {
    throw new LocalAdminHttpError(403, 'foreign_owner', 'This computer belongs to another account');
  }
  const agent = config.value.agents.find(item => item.agent_id === input.agentId);
  if (!agent) {
    throw new LocalAdminHttpError(404, 'agent_not_local', 'Agent does not belong to this computer');
  }
  let rawTarget = input.targetPath;
  if (/^file:\/\//i.test(rawTarget)) {
    try {
      rawTarget = fileURLToPath(rawTarget);
    } catch {
      throw new LocalAdminHttpError(400, 'invalid_file_url', 'Invalid workspace file URL for this computer');
    }
  }
  const workspaceRoot = await realpath(agent.workspace_root).catch(() => null);
  if (!workspaceRoot) {
    throw new LocalAdminHttpError(404, 'workspace_missing', 'Local workspace directory does not exist');
  }
  const candidate = isAbsolute(rawTarget) ? resolve(rawTarget) : resolve(workspaceRoot, rawTarget);
  // A configured root may use a Windows short name or a symlink. Its real path
  // is still the authority for the final check after resolving the target.
  if (!isWithinWorkspace(candidate, workspaceRoot) && !isWithinWorkspace(candidate, agent.workspace_root)) {
    throw new LocalAdminHttpError(403, 'outside_workspace', 'Target path is outside the Agent workspace');
  }
  const resolvedTarget = await realpath(candidate).catch(() => null);
  if (!resolvedTarget) {
    throw new LocalAdminHttpError(404, 'path_not_found', 'Target file no longer exists on this computer');
  }
  if (!isWithinWorkspace(resolvedTarget, workspaceRoot)) {
    throw new LocalAdminHttpError(403, 'outside_workspace', 'Target path is outside the Agent workspace');
  }
  const stat = await lstat(resolvedTarget);
  const isDirectory = stat.isDirectory();
  if (input.mode === 'open' && !isDirectory && isBlockedDesktopOpenPath(resolvedTarget)) {
    throw new LocalAdminHttpError(
      403,
      'executable_open_blocked',
      'Executable scripts and application bundles can only be revealed in Finder/Explorer, not executed directly',
    );
  }
  return { ok: true, resolved_path: resolvedTarget, is_directory: isDirectory, workspace_root: workspaceRoot };
}

/** Inspect, open guided setup pages, pair, or disconnect the owner's local daily Chrome extension. */
export async function manageLocalNodeBrowser(input: {
  origin: string;
  ownerId: string;
  actionInput: DesktopBrowserActionInput;
  configPath?: string;
  deps?: BrowserPairingDeps;
}): Promise<DesktopBrowserActionResponse> {
  const configPath = connectionConfigPathForOrigin(input.origin, input.configPath);
  if (!existsSync(configPath)) {
    throw new LocalAdminHttpError(404, 'not_bound', 'This computer is not connected yet');
  }
  const config = await NodeConfiguration.read(configPath);
  if (!input.ownerId || config.value.node.user_id !== input.ownerId) {
    throw new LocalAdminHttpError(403, 'foreign_owner', 'This computer belongs to another account');
  }
  const pairingFile = browserPairingFile(config.path, config.value.node);
  try {
    return await handleNodeBrowserRequest(pairingFile, input.actionInput, input.deps);
  } catch (err) {
    if (err instanceof BrowserPairingRequestError) {
      throw new LocalAdminHttpError(err.status, err.code, err.message);
    }
    throw err;
  }
}
