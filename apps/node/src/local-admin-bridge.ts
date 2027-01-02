import net from 'node:net';
import type { GuardrailStatus } from '@nano/product-contracts';
import {
  localBridgeReplies,
  localBridgeRequests,
  localPingReply,
  type DesktopLocalInspectResponse,
  type LocalAdminOutput,
} from '@nano/product-contracts/desktop-local-wire';
import type {
  CustomAcpWorkerProbeInput,
  CustomAcpWorkerProbeResult,
  CustomAcpWorkerRuntime,
  CustomAcpWorkerUpsertInput,
  WorkerRuntime,
  WorkerRuntimeCatalogItem,
} from '@nano/product-contracts/worker-runtimes';
import { NodeConfiguration } from './configuration.js';
import { LocalAdminHttpError } from './local-connection.js';
import { localNodeBridgeEndpoint } from './platform-io.js';

export const DEFAULT_RUNTIME_SETTINGS_BRIDGE_TIMEOUT_MS = 20_000;
export const DEFAULT_ACP_BRIDGE_TIMEOUT_MS = 40_000;

type BridgeFrameTransportOutcome =
  | { kind: 'frame'; frame: unknown }
  | { kind: 'timeout' }
  | { kind: 'receipt_lost'; error: string }
  | { kind: 'unreachable' };

function sendBridgeRpcFrame(
  configPath: string,
  payload: Record<string, unknown>,
  timeoutMs: number,
): Promise<BridgeFrameTransportOutcome> {
  const endpoint = localNodeBridgeEndpoint(configPath);
  let encoded: string;
  try {
    encoded = JSON.stringify(payload) + '\n';
  } catch {
    return Promise.resolve({ kind: 'unreachable' });
  }
  return new Promise<BridgeFrameTransportOutcome>(resolvePromise => {
    let writeStarted = false;
    let settled = false;
    const finish = (value: BridgeFrameTransportOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise(value);
    };
    const socket = net.connect(endpoint);
    socket.setEncoding('utf8');
    const timer = setTimeout(() => {
      finish({ kind: 'timeout' });
      socket.destroy();
    }, timeoutMs);
    let buf = '';
    socket.once('connect', () => {
      writeStarted = true;
      try {
        socket.write(encoded, err => {
          if (err) {
            finish({ kind: 'receipt_lost', error: err.message || 'Bridge write failed' });
          }
        });
      } catch (err) {
        finish({
          kind: 'receipt_lost',
          error: err instanceof Error ? err.message : 'Bridge write threw synchronously',
        });
      }
    });
    socket.on('data', (chunk: string) => {
      buf += chunk;
      const nl = buf.indexOf('\n');
      if (nl !== -1) {
        try {
          const frame: unknown = JSON.parse(buf.slice(0, nl));
          finish({ kind: 'frame', frame });
        } catch (err) {
          finish({
            kind: 'receipt_lost',
            error: err instanceof Error ? err.message : 'Invalid JSON in bridge reply',
          });
        }
        socket.end();
      }
    });
    socket.on('error', err => {
      if (writeStarted) {
        finish({ kind: 'receipt_lost', error: err.message || 'Bridge socket error after write' });
      } else {
        finish({ kind: 'unreachable' });
      }
    });
    socket.once('close', () => {
      if (writeStarted) {
        finish({ kind: 'receipt_lost', error: 'Bridge closed before reply frame was received' });
      } else {
        finish({ kind: 'unreachable' });
      }
    });
  });
}

/** Query active task count from a running daemon over `LocalNodeBridge` IPC. */
export async function pingBridgeActiveTasks(configPath: string): Promise<number> {
  const endpoint = localNodeBridgeEndpoint(configPath);
  return new Promise<number>(resolvePromise => {
    const socket = net.connect(endpoint);
    const timer = setTimeout(() => {
      socket.destroy();
      resolvePromise(0);
    }, 600);
    let buf = '';
    socket.once('connect', () => {
      socket.write(JSON.stringify({ id: 'ping', method: localBridgeRequests.ping.shape.method.value }) + '\n');
    });
    socket.on('data', chunk => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl !== -1) {
        clearTimeout(timer);
        try {
          const parsed = localPingReply.parse(JSON.parse(buf.slice(0, nl)));
          resolvePromise(parsed.id === 'ping' ? parsed.result.active_tasks : 0);
        } catch {
          resolvePromise(0);
        }
        socket.end();
      }
    });
    socket.on('error', () => {
      clearTimeout(timer);
      resolvePromise(0);
    });
  });
}

/** An older or unavailable daemon must not block the rest of local inspection. */
export function readDiagnostics(configPath: string, ownerId: string, nodeId: string, pid: number) {
  return new Promise<DesktopLocalInspectResponse['diagnostics']>(resolve => {
    const socket = net.connect(localNodeBridgeEndpoint(configPath));
    const timer = setTimeout(() => socket.destroy(), 1000);
    const id = 'diagnostics';
    socket.on('error', () => socket.destroy());
    socket.once('close', () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    socket.once('connect', () => {
      socket.write(
        JSON.stringify({ id, method: localBridgeRequests.diagnostics.shape.method.value, ownerId, nodeId, pid }) + '\n',
      );
    });
    let buffer = '';
    socket.setEncoding('utf8').on('data', chunk => {
      buffer += chunk;
      if (buffer.length > 65536) return socket.destroy();
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      try {
        const reply = localBridgeReplies.diagnostics.parse(JSON.parse(buffer.slice(0, newline)));
        if (reply.id === id && reply.result.pid === pid) resolve(reply.result);
      } catch {
        // Unknown/invalid snapshots are not evidence of recovery.
      }
      socket.destroy();
    });
  });
}

export async function requestBridgeWorkerSnapshot(
  configPath: string,
  ownerId: string,
  timeoutMs = 1_000,
): Promise<WorkerRuntimeCatalogItem[] | null> {
  const transport = await sendBridgeRpcFrame(
    configPath,
    { id: 'worker-snapshot', method: localBridgeRequests.workerSnapshot.shape.method.value, ownerId },
    timeoutMs,
  );
  if (transport.kind !== 'frame') return null;
  const parsed = localBridgeReplies.workerSnapshot.safeParse(transport.frame);
  return parsed.success && parsed.data.id === 'worker-snapshot' ? parsed.data.result.worker_runtimes : null;
}

export async function requestBridgeRefreshWorkers(
  configPath: string,
  ownerId: string,
  timeoutMs = 18_000,
): Promise<WorkerRuntimeCatalogItem[] | null> {
  const transport = await sendBridgeRpcFrame(
    configPath,
    { id: 'refresh-workers', method: localBridgeRequests.refreshWorkers.shape.method.value, ownerId },
    timeoutMs,
  );
  if (transport.kind !== 'frame') return null;
  const parsed = localBridgeReplies.refreshWorkers.safeParse(transport.frame);
  return parsed.success && parsed.data.id === 'refresh-workers' ? parsed.data.result.worker_runtimes : null;
}

export type BridgeInspectOutcome =
  | { kind: 'ok'; result: DesktopLocalInspectResponse }
  | { kind: 'error'; code: string; message: string }
  | { kind: 'timeout' }
  | { kind: 'receipt_lost'; error: string }
  | { kind: 'unreachable' };

/** Request a read-only live status snapshot from `LocalNodeBridge` IPC. */
export async function requestBridgeInspect(
  configPath: string,
  ownerId: string,
  timeoutMs = 3_000,
): Promise<BridgeInspectOutcome> {
  const transport = await sendBridgeRpcFrame(
    configPath,
    {
      id: 'inspect',
      method: localBridgeRequests.inspect.shape.method.value,
      ownerId,
      includeLogs: false,
      includeBrowser: false,
      probeChrome: false,
      includeWorkers: false,
    },
    timeoutMs,
  );
  if (transport.kind !== 'frame') return transport;
  const success = localBridgeReplies.inspect.safeParse(transport.frame);
  if (success.success && success.data.id === 'inspect') {
    return { kind: 'ok', result: success.data.result };
  }
  const failure = localBridgeReplies.failure.safeParse(transport.frame);
  if (failure.success && failure.data.id === 'inspect') {
    return { kind: 'error', code: failure.data.code, message: failure.data.message };
  }
  return { kind: 'receipt_lost', error: 'Unexpected or mismatched inspect bridge reply frame' };
}

export type BridgeRuntimeUpdateOutcome =
  | {
      kind: 'ok';
      worker_runtimes: WorkerRuntimeCatalogItem[];
      tool_approval_model: string | null;
      guardrail?: GuardrailStatus | null;
      runtime_default_modes?: Record<string, string | null>;
    }
  | { kind: 'error'; status: number; code: string; message: string }
  | { kind: 'timeout' }
  | { kind: 'receipt_lost'; error: string }
  | { kind: 'unreachable' };

/** Request an online hot update of `worker_runtimes` / `tool_approval_model` / `runtime_default_modes` over `LocalNodeBridge` IPC. */
export async function requestBridgeUpdateRuntimeSettings(
  configPath: string,
  ownerId: string,
  patch: { worker_runtimes?: WorkerRuntime[]; tool_approval_model?: string | null; runtime_default_modes?: Record<string, string | null> },
  timeoutMs = DEFAULT_RUNTIME_SETTINGS_BRIDGE_TIMEOUT_MS,
): Promise<BridgeRuntimeUpdateOutcome> {
  const transport = await sendBridgeRpcFrame(
    configPath,
    {
      id: 'update-runtime-settings',
      method: localBridgeRequests.updateRuntimeSettings.shape.method.value,
      ownerId,
      ...patch,
    },
    timeoutMs,
  );
  if (transport.kind !== 'frame') return transport;
  const success = localBridgeReplies.updateRuntimeSettings.safeParse(transport.frame);
  if (success.success && success.data.id === 'update-runtime-settings') {
    return { kind: 'ok', ...success.data.result };
  }
  const failure = localBridgeReplies.failure.safeParse(transport.frame);
  if (failure.success && failure.data.id === 'update-runtime-settings') {
    const { code, message } = failure.data;
    const status =
      code === 'foreign_owner'
        ? 403
        : code === 'node_updating'
          ? 409
          : code === 'invalid_worker_runtimes' ||
              code === 'unregistered_approval_model' ||
              code === 'invalid_runtime_mode' ||
              code === 'unsupported_runtime_mode' ||
              code === 'invalid_node_runtime_settings'
            ? 422
            : 500;
    return { kind: 'error', status, code, message };
  }
  return { kind: 'receipt_lost', error: 'Unexpected or mismatched runtime settings bridge reply frame' };
}

function sameRuntimeSet(
  actual: readonly string[] | undefined,
  expected: readonly WorkerRuntime[],
): boolean {
  if (!actual) return false;
  const left = [...new Set(actual)].sort();
  const right = [...new Set(expected)].sort();
  return left.length === right.length && left.every((item, idx) => item === right[idx]);
}

function normalizeOptionalModel(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/** Verify via read-only bridge inspect (or config readback when inspect is unsupported/unavailable) whether a runtime-settings write converged. */
export async function confirmRuntimeSettingsConverged(input: {
  configPath: string;
  ownerId: string;
  expectedWorkerRuntimes?: readonly WorkerRuntime[];
  expectedApprovalModel?: string | null;
}): Promise<boolean> {
  const inspected = await requestBridgeInspect(input.configPath, input.ownerId, 3_000);
  if (inspected.kind === 'ok') {
    const runtimesOk =
      input.expectedWorkerRuntimes === undefined ||
      sameRuntimeSet(inspected.result.worker_runtimes, input.expectedWorkerRuntimes);
    const approvalOk =
      input.expectedApprovalModel === undefined ||
      normalizeOptionalModel(inspected.result.tool_approval_model) ===
        normalizeOptionalModel(input.expectedApprovalModel);
    return runtimesOk && approvalOk;
  }
  if (inspected.kind === 'error' && inspected.code !== 'unsupported' && inspected.code !== 'unknown_method') {
    return false;
  }
  try {
    const reloaded = await NodeConfiguration.read(input.configPath);
    const runtimesOk =
      input.expectedWorkerRuntimes === undefined ||
      sameRuntimeSet(reloaded.enabledWorkerRuntimes(), input.expectedWorkerRuntimes);
    const approvalOk =
      input.expectedApprovalModel === undefined ||
      normalizeOptionalModel(reloaded.value.llm.tool_approval_model) ===
        normalizeOptionalModel(input.expectedApprovalModel);
    return runtimesOk && approvalOk;
  } catch {
    return false;
  }
}

/** Hot-apply required worker runtimes over the live bridge, converging on lost receipts and only falling back to disk persistence when genuinely unreachable. */
export async function applyTeamWorkerRuntimesViaBridge(
  teamConfig: NodeConfiguration,
  ownerId: string,
  unionRuntimes: WorkerRuntime[],
): Promise<void> {
  const bridged = await requestBridgeUpdateRuntimeSettings(teamConfig.path, ownerId, {
    worker_runtimes: unionRuntimes,
  });
  if (bridged.kind === 'ok') return;
  if (bridged.kind === 'error') {
    throw new LocalAdminHttpError(bridged.status, bridged.code, bridged.message);
  }
  if (bridged.kind === 'timeout') {
    throw new LocalAdminHttpError(
      504,
      'runtime_settings_bridge_timeout',
      '本机节点热更新设置超时，未覆盖磁盘配置，请稍后重试',
    );
  }
  if (bridged.kind === 'receipt_lost') {
    const converged = await confirmRuntimeSettingsConverged({
      configPath: teamConfig.path,
      ownerId,
      expectedWorkerRuntimes: unionRuntimes,
    });
    if (converged) return;
    throw new LocalAdminHttpError(
      503,
      'runtime_settings_bridge_receipt_lost',
      '本机节点热更新回执中断，未能确认设置是否已生效，未覆盖磁盘配置，请刷新状态后确认或重试',
    );
  }
  await teamConfig.persistNodeSettings({
    ...teamConfig.value,
    gateway: {
      ...(teamConfig.value.gateway ?? {}),
      worker_runtimes: unionRuntimes,
      worker_runtime: unionRuntimes[0],
    },
  });
}

export type BridgeImportModelsOutcome =
  | {
      ok: true;
      result: Omit<LocalAdminOutput<'import-solo-models'>, 'ok' | 'hot_reloaded'>;
    }
  | { ok: false; status: number; code: string; message: string };

/** Request an online hot import of Solo model services over `LocalNodeBridge` IPC. */
export async function requestBridgeImportModels(
  configPath: string,
  ownerId: string,
  providers: readonly unknown[],
  credentials: Record<string, unknown>,
  timeoutMs = 15_000,
): Promise<BridgeImportModelsOutcome | null> {
  const transport = await sendBridgeRpcFrame(
    configPath,
    {
      id: 'import-models',
      method: localBridgeRequests.importModels.shape.method.value,
      ownerId,
      providers,
      credentials,
    },
    timeoutMs,
  );
  if (transport.kind === 'unreachable') return null;
  if (transport.kind === 'timeout') {
    return {
      ok: false,
      status: 504,
      code: 'import_models_bridge_timeout',
      message: '本机节点导入模型服务超时，未覆盖磁盘配置，请刷新状态后确认或重试',
    };
  }
  if (transport.kind === 'receipt_lost') {
    return {
      ok: false,
      status: 503,
      code: 'import_models_bridge_receipt_lost',
      message: '本机节点导入模型服务回执中断，未能确认是否已生效，未覆盖磁盘配置，请刷新状态后确认或重试',
    };
  }
  const success = localBridgeReplies.importModels.safeParse(transport.frame);
  if (success.success && success.data.id === 'import-models') {
    return { ok: true, result: success.data.result };
  }
  const failure = localBridgeReplies.failure.safeParse(transport.frame);
  if (failure.success && failure.data.id === 'import-models') {
    const { code, message } = failure.data;
    const status =
      code === 'foreign_owner'
        ? 403
        : code === 'node_busy' || code === 'node_updating' || code === 'conflict' || code === 'in_use'
          ? 409
          : 500;
    return { ok: false, status, code, message };
  }
  return {
    ok: false,
    status: 503,
    code: 'import_models_bridge_receipt_lost',
    message: '本机节点导入模型服务回执异常，未能确认是否已生效，未覆盖磁盘配置，请刷新状态后确认或重试',
  };
}

export type BridgeSyncKnowledgeOutcome =
  | { ok: true; synced: boolean }
  | { ok: false; status: number; code: string; message: string };

/** Request an online serialized update of file-owned `knowledge` on a newly cloned agent over `LocalNodeBridge` IPC. */
export async function requestBridgeSyncAgentKnowledge(
  configPath: string,
  ownerId: string,
  targetAgentId: string,
  customKnowledge: unknown,
  timeoutMs = 10_000,
): Promise<BridgeSyncKnowledgeOutcome | null> {
  const transport = await sendBridgeRpcFrame(
    configPath,
    {
      id: 'sync-agent-knowledge',
      method: localBridgeRequests.syncAgentKnowledge.shape.method.value,
      ownerId,
      target_agent_id: targetAgentId,
      custom_knowledge: customKnowledge,
    },
    timeoutMs,
  );
  if (transport.kind === 'unreachable') return null;
  if (transport.kind === 'timeout') {
    return {
      ok: false,
      status: 504,
      code: 'sync_agent_knowledge_bridge_timeout',
      message: '本机节点同步知识配置超时，未覆盖磁盘配置，请稍后重试',
    };
  }
  if (transport.kind === 'receipt_lost') {
    return {
      ok: false,
      status: 503,
      code: 'sync_agent_knowledge_bridge_receipt_lost',
      message: '本机节点同步知识配置回执中断，未能确认是否已生效，未覆盖磁盘配置，请刷新状态后确认或重试',
    };
  }
  const success = localBridgeReplies.syncAgentKnowledge.safeParse(transport.frame);
  if (success.success && success.data.id === 'sync-agent-knowledge') {
    return { ok: true, synced: success.data.result.synced };
  }
  const failure = localBridgeReplies.failure.safeParse(transport.frame);
  if (failure.success && failure.data.id === 'sync-agent-knowledge') {
    const { code, message } = failure.data;
    const status = code === 'foreign_owner' ? 403 : code === 'node_busy' ? 409 : 500;
    return { ok: false, status, code, message };
  }
  return {
    ok: false,
    status: 503,
    code: 'sync_agent_knowledge_bridge_receipt_lost',
    message: '本机节点同步知识配置回执异常，未能确认是否已生效，未覆盖磁盘配置，请刷新状态后确认或重试',
  };
}

/** Map a custom ACP worker bridge error code to its corresponding HTTP status code. */
export function mapAcpBridgeErrorStatus(code: string): number {
  if (code === 'foreign_owner') return 403;
  if (code === 'acp_worker_not_found') return 404;
  if (code === 'node_updating' || code === 'cannot_delete_last_enabled_runtime' || code === 'acp_worker_in_use_by_main_agent') {
    return 409;
  }
  if (
    code === 'invalid_acp_worker' ||
    code === 'invalid_worker_runtimes' ||
    code === 'invalid_node_runtime_settings' ||
    code === 'acp_worker_probe_failed'
  ) {
    return 422;
  }
  return 500;
}

export type BridgeProbeAcpOutcome =
  | { kind: 'ok'; result: CustomAcpWorkerProbeResult }
  | { kind: 'error'; status: number; code: string; message: string }
  | { kind: 'timeout' }
  | { kind: 'receipt_lost'; error: string }
  | { kind: 'unreachable' };

export async function requestBridgeProbeAcpWorker(
  configPath: string,
  ownerId: string,
  input: CustomAcpWorkerProbeInput,
  timeoutMs = DEFAULT_ACP_BRIDGE_TIMEOUT_MS,
): Promise<BridgeProbeAcpOutcome> {
  const transport = await sendBridgeRpcFrame(
    configPath,
    {
      id: 'probe-acp-worker',
      method: localBridgeRequests.probeAcpWorker.shape.method.value,
      ownerId,
      ...input,
    },
    timeoutMs,
  );
  if (transport.kind !== 'frame') return transport;
  const success = localBridgeReplies.probeAcpWorker.safeParse(transport.frame);
  if (success.success && success.data.id === 'probe-acp-worker') {
    return { kind: 'ok', result: success.data.result.probe };
  }
  const failure = localBridgeReplies.failure.safeParse(transport.frame);
  if (failure.success && failure.data.id === 'probe-acp-worker') {
    return {
      kind: 'error',
      status: mapAcpBridgeErrorStatus(failure.data.code),
      code: failure.data.code,
      message: failure.data.message,
    };
  }
  return { kind: 'receipt_lost', error: 'Unexpected or mismatched probe-acp-worker bridge reply frame' };
}

export type BridgeUpsertAcpOutcome =
  | { kind: 'ok'; worker_runtimes: WorkerRuntimeCatalogItem[]; catalog_item: WorkerRuntimeCatalogItem }
  | { kind: 'error'; status: number; code: string; message: string }
  | { kind: 'timeout' }
  | { kind: 'receipt_lost'; error: string }
  | { kind: 'unreachable' };

export async function requestBridgeUpsertAcpWorker(
  configPath: string,
  ownerId: string,
  runtimeId: CustomAcpWorkerRuntime,
  input: CustomAcpWorkerUpsertInput,
  timeoutMs = DEFAULT_ACP_BRIDGE_TIMEOUT_MS,
): Promise<BridgeUpsertAcpOutcome> {
  const transport = await sendBridgeRpcFrame(
    configPath,
    {
      id: 'upsert-acp-worker',
      method: localBridgeRequests.upsertAcpWorker.shape.method.value,
      ownerId,
      runtime_id: runtimeId,
      ...input,
    },
    timeoutMs,
  );
  if (transport.kind !== 'frame') return transport;
  const success = localBridgeReplies.upsertAcpWorker.safeParse(transport.frame);
  if (success.success && success.data.id === 'upsert-acp-worker') {
    return { kind: 'ok', ...success.data.result };
  }
  const failure = localBridgeReplies.failure.safeParse(transport.frame);
  if (failure.success && failure.data.id === 'upsert-acp-worker') {
    return {
      kind: 'error',
      status: mapAcpBridgeErrorStatus(failure.data.code),
      code: failure.data.code,
      message: failure.data.message,
    };
  }
  return { kind: 'receipt_lost', error: 'Unexpected or mismatched upsert-acp-worker bridge reply frame' };
}

export type BridgeDeleteAcpOutcome =
  | { kind: 'ok'; worker_runtimes: WorkerRuntimeCatalogItem[] }
  | { kind: 'error'; status: number; code: string; message: string }
  | { kind: 'timeout' }
  | { kind: 'receipt_lost'; error: string }
  | { kind: 'unreachable' };

export async function requestBridgeDeleteAcpWorker(
  configPath: string,
  ownerId: string,
  runtimeId: CustomAcpWorkerRuntime,
  timeoutMs = 10_000,
): Promise<BridgeDeleteAcpOutcome> {
  const transport = await sendBridgeRpcFrame(
    configPath,
    {
      id: 'delete-acp-worker',
      method: localBridgeRequests.deleteAcpWorker.shape.method.value,
      ownerId,
      runtime_id: runtimeId,
    },
    timeoutMs,
  );
  if (transport.kind !== 'frame') return transport;
  const success = localBridgeReplies.deleteAcpWorker.safeParse(transport.frame);
  if (success.success && success.data.id === 'delete-acp-worker') {
    return { kind: 'ok', ...success.data.result };
  }
  const failure = localBridgeReplies.failure.safeParse(transport.frame);
  if (failure.success && failure.data.id === 'delete-acp-worker') {
    return {
      kind: 'error',
      status: mapAcpBridgeErrorStatus(failure.data.code),
      code: failure.data.code,
      message: failure.data.message,
    };
  }
  return { kind: 'receipt_lost', error: 'Unexpected or mismatched delete-acp-worker bridge reply frame' };
}
