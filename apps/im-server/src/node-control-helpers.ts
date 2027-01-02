import { controlHttp } from '@nano/product-contracts/im-control-http';
import { settingsHttp } from '@nano/product-contracts/im-settings-http';
import { lifecycle } from './agent-lifecycle.js';
import { activeConfigOperation, type AgentProfileRecord } from './configuration-records.js';
import {requireLegacySecrets} from './node-secrets.js';
import {
  MAX_CUSTOM_ACP_MODES,
  MAX_CUSTOM_ACP_MODE_DESCRIPTION_CHARS,
  compareWorkerRuntimes,
  customAcpWorkerProbeResultSchema,
  inferRuntimeModeRiskTier,
  isCustomAcpWorkerRuntime,
  isWorkerRuntime,
  normalizeCustomAcpWorkerProbe,
  normalizeCustomAcpWorkerUpsert,
  normalizeNodeWorkerRuntimes,
  normalizeRuntimeDefaultModes,
  type CustomAcpModeOption,
  type CustomAcpWorkerMetadata,
  type CustomAcpWorkerProbeResult,
  type CustomAcpWorkerRuntime,
  type RuntimeModeRiskTier,
  type WorkerModelOption,
  type WorkerRuntime,
  type WorkerRuntimeCatalogItem,
} from '@nano/product-contracts';
import type { DesktopPermissions, NodeInput } from '@nano/product-contracts/node-rpc';
import { fail, type ImContext } from './context.js';
import { requireOwnedNode } from './agent-creation.js';
import { requireSettingsNodeOnline, settingsConnection } from './agent-settings.js';
import { catalogReads } from './catalog-reads.js';
import { CLI_PROBE_REQUEST_TIMEOUT_MS, NODE_CONTROL_MUTATION_TIMEOUT_MS } from './node-rpc.js';
import { isRecord } from './node-rpc-values.js';

export type NormalizedWorkerRuntimeItem = WorkerRuntimeCatalogItem & {
  source: 'builtin' | 'custom_acp';
};

function normalizeCustomAcpModeOptions(raw: unknown): CustomAcpModeOption[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: CustomAcpModeOption[] = [];
  for (const item of raw) {
    if (out.length >= MAX_CUSTOM_ACP_MODES) break;
    if (!isRecord(item) || typeof item.id !== 'string') continue;
    const id = item.id.trim();
    if (!id || id.length > 80 || seen.has(id)) continue;
    seen.add(id);
    const rawName = typeof item.name === 'string' ? item.name.trim() : '';
    const name = rawName && rawName !== id ? (rawName.length > 120 ? `${rawName.slice(0, 119)}…` : rawName) : undefined;
    const rawDesc = typeof item.description === 'string' ? item.description.trim() : '';
    const description = rawDesc
      ? rawDesc.length > MAX_CUSTOM_ACP_MODE_DESCRIPTION_CHARS
        ? `${rawDesc.slice(0, MAX_CUSTOM_ACP_MODE_DESCRIPTION_CHARS - 1)}…`
        : rawDesc
      : undefined;
    const riskTier: RuntimeModeRiskTier =
      item.risk_tier === 'conservative' || item.risk_tier === 'balanced' || item.risk_tier === 'elevated'
        ? item.risk_tier
        : inferRuntimeModeRiskTier(id);
    out.push({
      id,
      ...(name ? { name } : {}),
      ...(description ? { description } : {}),
      risk_tier: riskTier,
    });
  }
  return out;
}

/** Normalize one node worker runtime catalog entry, ensuring `source` is explicit and ACP metadata exposes `env_keys` only.
 *
 * Args:
 *   raw: Untrusted catalog item returned by a node RPC.
 * Returns:
 *   Normalized catalog item or null when `runtime` is unrecognized.
 */
export function normalizeNodeWorkerRuntimeItem(raw: unknown): NormalizedWorkerRuntimeItem | null {
  if (!isRecord(raw) || !isWorkerRuntime(raw.runtime)) return null;
  const runtime = raw.runtime;
  const source: 'builtin' | 'custom_acp' =
    raw.source === 'builtin' || raw.source === 'custom_acp'
      ? raw.source
      : isCustomAcpWorkerRuntime(runtime)
        ? 'custom_acp'
        : 'builtin';

  let acp: CustomAcpWorkerMetadata | undefined;
  if (isRecord(raw.acp) && typeof raw.acp.command === 'string' && raw.acp.command.trim()) {
    const args = Array.isArray(raw.acp.args)
      ? raw.acp.args.filter((item): item is string => typeof item === 'string')
      : [];
    const envKeys = Array.isArray(raw.acp.env_keys)
      ? raw.acp.env_keys.filter((item): item is string => typeof item === 'string')
      : [];
    const mode = raw.acp.mode === null || typeof raw.acp.mode === 'string' ? raw.acp.mode : undefined;
    const availableModes = normalizeCustomAcpModeOptions(raw.acp.available_modes);
    const defaultMode =
      raw.acp.default_mode === null || (typeof raw.acp.default_mode === 'string' && raw.acp.default_mode.trim())
        ? (raw.acp.default_mode === null ? null : raw.acp.default_mode.trim())
        : undefined;
    acp = {
      command: raw.acp.command,
      args,
      ...(mode !== undefined ? { mode } : {}),
      env_keys: envKeys,
      ...(availableModes && availableModes.length > 0 ? { available_modes: availableModes } : {}),
      ...(defaultMode !== undefined ? { default_mode: defaultMode } : {}),
    };
  }

  const models: WorkerModelOption[] = Array.isArray(raw.models)
    ? raw.models.flatMap(entry => {
        if (!isRecord(entry) || typeof entry.id !== 'string') return [];
        const reasoningEfforts = Array.isArray(entry.reasoning_efforts)
          ? entry.reasoning_efforts.filter((item): item is string => typeof item === 'string')
          : undefined;
        return [{
          id: entry.id,
          ...(typeof entry.display_name === 'string' ? { display_name: entry.display_name } : {}),
          ...(typeof entry.is_default === 'boolean' ? { is_default: entry.is_default } : {}),
          ...(reasoningEfforts ? { reasoning_efforts: reasoningEfforts } : {}),
          ...(entry.default_reasoning_effort === null || typeof entry.default_reasoning_effort === 'string'
            ? { default_reasoning_effort: entry.default_reasoning_effort }
            : {}),
        }];
      })
    : [];

  const probeStatus =
    raw.model_probe_status === 'ready'
    || raw.model_probe_status === 'cached'
    || raw.model_probe_status === 'unavailable'
    || raw.model_probe_status === 'unprobed'
      ? raw.model_probe_status
      : 'unprobed';

  const authStatus =
    raw.auth_status === 'authenticated'
    || raw.auth_status === 'unauthenticated'
    || raw.auth_status === 'unknown'
      ? raw.auth_status
      : undefined;

  const unreadyReason =
    raw.unready_reason === null
    || raw.unready_reason === 'not_installed'
    || raw.unready_reason === 'not_logged_in'
    || raw.unready_reason === 'auth_probe_failed'
    || raw.unready_reason === 'no_llm_api'
    || raw.unready_reason === 'acp_handshake_failed'
      ? raw.unready_reason
      : undefined;

  const topAvailableModes = normalizeCustomAcpModeOptions(raw.available_modes) ?? acp?.available_modes;
  const topDefaultMode =
    raw.default_mode === null || (typeof raw.default_mode === 'string' && raw.default_mode.trim())
      ? (raw.default_mode === null ? null : raw.default_mode.trim())
      : acp?.default_mode;

  return {
    runtime,
    ...(typeof raw.display_name === 'string' ? { display_name: raw.display_name } : {}),
    source,
    ...(acp ? { acp } : {}),
    enabled: Boolean(raw.enabled),
    available: Boolean(raw.available),
    resolved_path: typeof raw.resolved_path === 'string' ? raw.resolved_path : null,
    detail: typeof raw.detail === 'string' ? raw.detail : '',
    model_probe_status: probeStatus,
    default_model: typeof raw.default_model === 'string' ? raw.default_model : null,
    models,
    ...(topAvailableModes !== undefined ? { available_modes: topAvailableModes } : {}),
    ...(topDefaultMode !== undefined ? { default_mode: topDefaultMode } : {}),
    checked_at: typeof raw.checked_at === 'string' ? raw.checked_at : null,
    ...(authStatus !== undefined ? { auth_status: authStatus } : {}),
    ...(typeof raw.ready_for_main === 'boolean' ? { ready_for_main: raw.ready_for_main } : {}),
    ...(unreadyReason !== undefined ? { unready_reason: unreadyReason } : {}),
    ...(raw.auth_checked_at === null || typeof raw.auth_checked_at === 'string'
      ? { auth_checked_at: raw.auth_checked_at }
      : {}),
  };
}

/** Normalize an array of worker runtime catalog entries returned by a node RPC. */
export function normalizeNodeWorkerRuntimeCatalog(raw: unknown): NormalizedWorkerRuntimeItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(normalizeNodeWorkerRuntimeItem)
    .filter((item): item is NormalizedWorkerRuntimeItem => item !== null);
}

/** Extract enabled worker runtime IDs in canonical display order. */
export function enabledWorkerRuntimesFromCatalog(items: readonly WorkerRuntimeCatalogItem[]): WorkerRuntime[] {
  return [...new Set(items.filter(item => item.enabled).map(item => item.runtime))].sort(compareWorkerRuntimes);
}

/** Refresh live worker runtime and model catalog on an owned online node. */
export async function refreshNodeWorkers(
  ctx: ImContext,
  ownerId: string,
  nodeId: string,
  options?: { structuredErrors?: boolean },
): Promise<{ node_id: string; worker_runtimes: NormalizedWorkerRuntimeItem[] }> {
  requireOwnedNode(ctx, nodeId, ownerId);
  if (ctx.updates?.gate(nodeId)) fail(409, { code: 'node_updating', message: 'Computer update is in progress' });
  if (!settingsConnection(ctx, { owner_id: ownerId, node_id: nodeId })) {
    if (options?.structuredErrors) {
      fail(503, { code: 'node_offline', message: 'target_node_id is not connected' });
    }
    fail(503, 'target_node_id is not connected');
  }
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(Object.assign(new Error('Worker refresh timed out'), { statusCode: 504 })),
    CLI_PROBE_REQUEST_TIMEOUT_MS,
  );
  try {
    const response = await ctx.gateway.request(nodeId, 'node.workers.refresh', {}, controller.signal);
    if (!response) {
      if (options?.structuredErrors) {
        fail(503, { code: 'node_offline', message: 'target_node_id is not connected' });
      }
      fail(503, 'target_node_id is not connected');
    }
    if ('error_code' in response && response.error_code && !Array.isArray(response.worker_runtimes)) {
      const code = String(response.error_code);
      const message = response.message || 'Worker model refresh failed';
      if (options?.structuredErrors) {
        if (code === 'node_updating') fail(409, { code, message });
        fail(502, { code, message });
      }
      fail(502, message);
    }
    catalogReads(ctx).invalidateNode(nodeId);
    return {
      node_id: nodeId,
      worker_runtimes: normalizeNodeWorkerRuntimeCatalog(response.worker_runtimes ?? []),
    };
  } catch (error) {
    if (isRecord(error) && error.code === 'node_offline') {
      if (options?.structuredErrors) {
        fail(503, { code: 'node_offline', message: 'target_node_id is not connected' });
      }
      fail(503, 'target_node_id is not connected');
    }
    if (controller.signal.aborted || (isRecord(error) && error.statusCode === 504)) {
      if (options?.structuredErrors) {
        fail(504, { code: 'worker_refresh_timeout', message: 'Worker refresh timed out' });
      }
      fail(504, 'Worker refresh timed out');
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Validate and apply online node runtime settings (`worker_runtimes`, `tool_approval_model`, and/or `runtime_default_modes`). */
export async function updateNodeRuntimeSettings(
  ctx: ImContext,
  ownerId: string,
  nodeId: string,
  raw: Record<string, unknown>,
): Promise<{
  node_id: string;
  worker_runtimes: NormalizedWorkerRuntimeItem[];
  tool_approval_model: string | null;
  guardrail?: import('@nano/product-contracts').GuardrailStatus | null;
  runtime_default_modes?: Record<string, string | null>;
}> {
  requireOwnedNode(ctx, nodeId, ownerId);
  if (ctx.updates?.gate(nodeId)) fail(409, { code: 'node_updating', message: 'Computer update is in progress' });
  if (!settingsConnection(ctx, { owner_id: ownerId, node_id: nodeId })) {
    fail(503, { code: 'node_offline', message: 'target_node_id is not connected' });
  }
  const hasRuntimes = Object.prototype.hasOwnProperty.call(raw, 'worker_runtimes') && raw.worker_runtimes !== undefined;
  const hasApproval = Object.prototype.hasOwnProperty.call(raw, 'tool_approval_model') && raw.tool_approval_model !== undefined;
  const hasDefaultModes = Object.prototype.hasOwnProperty.call(raw, 'runtime_default_modes') && raw.runtime_default_modes !== undefined;
  if (!hasRuntimes && !hasApproval && !hasDefaultModes) {
    fail(422, { code: 'invalid_node_runtime_settings', message: 'Provide worker_runtimes, tool_approval_model, or runtime_default_modes' });
  }
  let workerRuntimesInput: WorkerRuntime[] | undefined;
  if (hasRuntimes) {
    if (!Array.isArray(raw.worker_runtimes)) {
      fail(422, { code: 'invalid_worker_runtimes', message: 'worker_runtimes must be a non-empty list' });
    }
    try {
      const requestedCustom = new Set<CustomAcpWorkerRuntime>(
        raw.worker_runtimes.filter((item): item is CustomAcpWorkerRuntime => isCustomAcpWorkerRuntime(item)),
      );
      workerRuntimesInput = normalizeNodeWorkerRuntimes(raw.worker_runtimes, undefined, requestedCustom);
    } catch (error) {
      fail(422, {
        code: 'invalid_worker_runtimes',
        message: error instanceof Error ? error.message : 'Invalid worker_runtimes',
      });
    }
  }
  let approvalModelInput: string | null | undefined;
  if (hasApproval) {
    if (raw.tool_approval_model !== null && typeof raw.tool_approval_model !== 'string') {
      fail(422, { code: 'invalid_node_runtime_settings', message: 'tool_approval_model must be a string or null' });
    }
    approvalModelInput = raw.tool_approval_model === null ? null : raw.tool_approval_model.trim() || null;
  }
  let defaultModesInput: Record<string, string | null> | undefined;
  if (hasDefaultModes) {
    try {
      defaultModesInput = normalizeRuntimeDefaultModes(raw.runtime_default_modes) as Record<string, string | null>;
    } catch (error) {
      fail(422, {
        code: 'invalid_runtime_mode',
        message: error instanceof Error ? error.message : 'Invalid runtime_default_modes',
      });
    }
  }

  const payload: NodeInput<'node.runtime_settings.update'> = {
    ...(workerRuntimesInput !== undefined ? { worker_runtimes: workerRuntimesInput as [WorkerRuntime, ...WorkerRuntime[]] } : {}),
    ...(approvalModelInput !== undefined ? { tool_approval_model: approvalModelInput } : {}),
    ...(defaultModesInput !== undefined ? { runtime_default_modes: defaultModesInput } : {}),
  };
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(Object.assign(new Error('Node runtime settings update timed out'), { statusCode: 504 })),
    NODE_CONTROL_MUTATION_TIMEOUT_MS,
  );
  try {
    const response = await ctx.gateway.request(nodeId, 'node.runtime_settings.update', payload, controller.signal);
    if (!response) fail(503, { code: 'node_offline', message: 'target_node_id is not connected' });
    if ('error_code' in response && response.error_code && !Array.isArray(response.worker_runtimes)) {
      const code = response.error_code;
      const message = response.message || 'Failed to update node runtime settings';
      if (
        code === 'invalid_worker_runtimes'
        || code === 'unregistered_approval_model'
        || code === 'invalid_runtime_mode'
        || code === 'unsupported_runtime_mode'
        || code === 'invalid_node_runtime_settings'
      ) {
        fail(422, { code, message });
      }
      if (code === 'node_updating') fail(409, { code, message });
      fail(502, { code, message });
    }
    catalogReads(ctx).invalidateNode(nodeId);
    ctx.gateway.publishNodeCapabilitiesUpdated?.(ownerId, nodeId);
    return {
      node_id: nodeId,
      worker_runtimes: normalizeNodeWorkerRuntimeCatalog(response.worker_runtimes ?? []),
      tool_approval_model: response.tool_approval_model ?? null,
      ...(response.guardrail !== undefined ? { guardrail: response.guardrail } : {}),
      ...(response.runtime_default_modes !== undefined ? { runtime_default_modes: response.runtime_default_modes } : {}),
    };
  } catch (error) {
    if (isRecord(error) && error.code === 'node_offline') {
      fail(503, { code: 'node_offline', message: 'target_node_id is not connected' });
    }
    if (controller.signal.aborted || (isRecord(error) && error.statusCode === 504)) {
      fail(504, { code: 'runtime_settings_timeout', message: 'Node runtime settings update timed out' });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Run a read-only dry-run probe for a custom ACP worker on an owned online node without persisting config. */
export async function probeNodeAcpWorker(
  ctx: ImContext,
  ownerId: string,
  nodeId: string,
  raw: unknown,
  sealed?: NodeInput<'node.acp_workers.probe.sealed'>,
): Promise<{ node_id: string; probe: CustomAcpWorkerProbeResult }> {
  requireOwnedNode(ctx, nodeId, ownerId);
  if (ctx.updates?.gate(nodeId)) fail(409, { code: 'node_updating', message: 'Computer update is in progress' });
  if (!settingsConnection(ctx, { owner_id: ownerId, node_id: nodeId })) {
    fail(503, { code: 'node_offline', message: 'target_node_id is not connected' });
  }
  let normalized: ReturnType<typeof normalizeCustomAcpWorkerProbe>;
  try {
    normalized = normalizeCustomAcpWorkerProbe(raw);
  } catch (error) {
    fail(422, {
      code: 'invalid_acp_worker',
      message: error instanceof Error ? error.message : 'Invalid custom ACP worker probe configuration',
    });
  }
  const payload: NodeInput<'node.acp_workers.probe'> = normalized;
  if (!sealed && payload.env_updates?.some(item=>item.value!==null)) requireLegacySecrets();
  if (!sealed && isRecord(raw) && ('submission' in raw || 'envelope' in raw)) fail(422,'Unexpected credential fields');
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(Object.assign(new Error('Custom ACP worker probe timed out'), { statusCode: 504 })),
    CLI_PROBE_REQUEST_TIMEOUT_MS,
  );
  try {
    const response = sealed
      ? await ctx.gateway.request(nodeId,'node.acp_workers.probe.sealed',sealed,controller.signal)
      : await ctx.gateway.request(nodeId,'node.acp_workers.probe',payload,controller.signal);
    if (!response) fail(503, { code: 'node_offline', message: 'target_node_id is not connected' });
    if ('error_code' in response && response.error_code && !response.probe) {
      const code = response.error_code;
      const message = response.message || 'Failed to probe custom ACP worker';
      if (code === 'invalid_acp_worker') fail(422, { code, message });
      if (code === 'node_updating') fail(409, { code, message });
      fail(502, { code, message });
    }
    const rawProbe = response.probe;
    if (!isRecord(rawProbe)) {
      fail(502, { code: 'invalid_acp_worker_probe_response', message: 'Node returned an invalid custom ACP probe result' });
    }
    const parsed = customAcpWorkerProbeResultSchema.safeParse({
      ...rawProbe,
      available_modes: normalizeCustomAcpModeOptions(rawProbe.available_modes) ?? [],
    });
    if (!parsed.success) {
      fail(502, { code: 'invalid_acp_worker_probe_response', message: 'Node returned an invalid custom ACP probe result' });
    }
    return { node_id: nodeId, probe: parsed.data };
  } catch (error) {
    if (isRecord(error) && error.code === 'node_offline') {
      fail(503, { code: 'node_offline', message: 'target_node_id is not connected' });
    }
    if (controller.signal.aborted || (isRecord(error) && error.statusCode === 504)) {
      fail(504, { code: 'acp_worker_probe_timeout', message: 'Custom ACP worker probe timed out' });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Validate and save a custom ACP worker definition on an owned online node. */
export async function upsertNodeAcpWorker(
  ctx: ImContext,
  ownerId: string,
  nodeId: string,
  runtimeId: string,
  raw: unknown,
  sealed?: NodeInput<'node.acp_workers.upsert.sealed'>,
): Promise<{
  node_id: string;
  worker_runtimes: NormalizedWorkerRuntimeItem[];
  catalog_item: NormalizedWorkerRuntimeItem;
}> {
  requireOwnedNode(ctx, nodeId, ownerId);
  if (ctx.updates?.gate(nodeId)) fail(409, { code: 'node_updating', message: 'Computer update is in progress' });
  if (!settingsConnection(ctx, { owner_id: ownerId, node_id: nodeId })) {
    fail(503, { code: 'node_offline', message: 'target_node_id is not connected' });
  }
  let normalized: ReturnType<typeof normalizeCustomAcpWorkerUpsert>;
  try {
    normalized = normalizeCustomAcpWorkerUpsert(runtimeId, raw);
  } catch (error) {
    fail(422, {
      code: 'invalid_acp_worker',
      message: error instanceof Error ? error.message : 'Invalid custom ACP worker configuration',
    });
  }
  const payload: NodeInput<'node.acp_workers.upsert'> = {
    runtime_id: normalized.runtimeId,
    ...normalized.input,
  };
  if (!sealed && payload.env_updates?.some(item=>item.value!==null)) requireLegacySecrets();
  if (!sealed && isRecord(raw) && ('submission' in raw || 'envelope' in raw)) fail(422,'Unexpected credential fields');
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(Object.assign(new Error('Custom ACP worker save timed out'), { statusCode: 504 })),
    CLI_PROBE_REQUEST_TIMEOUT_MS,
  );
  try {
    const response = sealed
      ? await ctx.gateway.request(nodeId,'node.acp_workers.upsert.sealed',sealed,controller.signal)
      : await ctx.gateway.request(nodeId,'node.acp_workers.upsert',payload,controller.signal);
    if (!response) fail(503, { code: 'node_offline', message: 'target_node_id is not connected' });
    if ('error_code' in response && response.error_code && !Array.isArray(response.worker_runtimes)) {
      const code = response.error_code;
      const message = response.message || 'Failed to save custom ACP worker';
      if (code === 'invalid_acp_worker' || code === 'invalid_worker_runtimes' || code === 'acp_worker_probe_failed') {
        fail(422, { code, message });
      }
      if (code === 'node_updating') fail(409, { code, message });
      fail(502, { code, message });
    }
    catalogReads(ctx).invalidateNode(nodeId);
    const workerRuntimes = normalizeNodeWorkerRuntimeCatalog(response.worker_runtimes ?? []);
    const catalogItem = normalizeNodeWorkerRuntimeItem(response.catalog_item)
      ?? workerRuntimes.find(item => item.runtime === normalized.runtimeId);
    if (!catalogItem) fail(502, { code: 'invalid_acp_worker_response', message: 'Node did not return saved custom ACP worker' });
    return {
      node_id: nodeId,
      worker_runtimes: workerRuntimes,
      catalog_item: catalogItem,
    };
  } catch (error) {
    if (isRecord(error) && error.code === 'node_offline') {
      fail(503, { code: 'node_offline', message: 'target_node_id is not connected' });
    }
    if (controller.signal.aborted || (isRecord(error) && error.statusCode === 504)) {
      fail(504, { code: 'acp_worker_timeout', message: 'Custom ACP worker save timed out' });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Delete a custom ACP worker definition from an owned online node. */
export async function deleteNodeAcpWorker(
  ctx: ImContext,
  ownerId: string,
  nodeId: string,
  runtimeId: string,
): Promise<{
  node_id: string;
  worker_runtimes: NormalizedWorkerRuntimeItem[];
}> {
  requireOwnedNode(ctx, nodeId, ownerId);
  if (!isCustomAcpWorkerRuntime(runtimeId)) {
    fail(422, { code: 'invalid_acp_worker', message: 'runtime_id must be a valid acp:<slug> identifier' });
  }
  if (ctx.updates?.gate(nodeId)) fail(409, { code: 'node_updating', message: 'Computer update is in progress' });
  if (!settingsConnection(ctx, { owner_id: ownerId, node_id: nodeId })) {
    fail(503, { code: 'node_offline', message: 'target_node_id is not connected' });
  }
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(Object.assign(new Error('Custom ACP worker delete timed out'), { statusCode: 504 })),
    NODE_CONTROL_MUTATION_TIMEOUT_MS,
  );
  try {
    const response = await ctx.gateway.request(nodeId, 'node.acp_workers.delete', { runtime_id: runtimeId }, controller.signal);
    if (!response) fail(503, { code: 'node_offline', message: 'target_node_id is not connected' });
    if ('error_code' in response && response.error_code && !Array.isArray(response.worker_runtimes)) {
      const code = response.error_code;
      const message = response.message || 'Failed to delete custom ACP worker';
      if (code === 'invalid_acp_worker' || code === 'invalid_worker_runtimes') fail(422, { code, message });
      if (code === 'acp_worker_not_found') fail(404, { code, message });
      if (code === 'node_updating' || code === 'cannot_delete_last_enabled_runtime' || code === 'acp_worker_in_use_by_main_agent') {
        fail(409, { code, message });
      }
      fail(502, { code, message });
    }
    catalogReads(ctx).invalidateNode(nodeId);
    return {
      node_id: nodeId,
      worker_runtimes: normalizeNodeWorkerRuntimeCatalog(response.worker_runtimes ?? []),
    };
  } catch (error) {
    if (isRecord(error) && error.code === 'node_offline') {
      fail(503, { code: 'node_offline', message: 'target_node_id is not connected' });
    }
    if (controller.signal.aborted || (isRecord(error) && error.statusCode === 504)) {
      fail(504, { code: 'acp_worker_timeout', message: 'Custom ACP worker delete timed out' });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Ensure the macOS desktop control component is running on an owned online node and invalidate its catalog cache. */
export async function ensureNodeDesktopControl(
  ctx: ImContext,
  ownerId: string,
  nodeId: string,
  raw?: unknown,
): Promise<{
  node_id: string;
  desktop_permissions: DesktopPermissions;
  recovered: boolean;
}> {
  requireOwnedNode(ctx, nodeId, ownerId);
  if (ctx.updates?.gate(nodeId)) fail(409, { code: 'node_updating', message: 'Computer update is in progress' });
  if (!settingsConnection(ctx, { owner_id: ownerId, node_id: nodeId })) {
    fail(503, { code: 'node_offline', message: 'target_node_id is not connected' });
  }
  const repair = isRecord(raw) && typeof raw.repair === 'boolean' ? raw.repair : true;
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(Object.assign(new Error('Desktop control recovery timed out'), { statusCode: 504 })),
    NODE_CONTROL_MUTATION_TIMEOUT_MS,
  );
  try {
    const response = await ctx.gateway.request(
      nodeId,
      'node.desktop_control.ensure',
      { repair },
      controller.signal,
    );
    if (!response) fail(503, { code: 'node_offline', message: 'target_node_id is not connected' });
    catalogReads(ctx).invalidateNode(nodeId);
    return {
      node_id: nodeId,
      desktop_permissions: response.desktop_permissions,
      recovered: response.recovered === true,
    };
  } catch (error) {
    if (isRecord(error) && error.code === 'node_offline') {
      fail(503, { code: 'node_offline', message: 'target_node_id is not connected' });
    }
    if (controller.signal.aborted || (isRecord(error) && error.statusCode === 504)) {
      fail(504, { code: 'desktop_control_timeout', message: 'Desktop control recovery timed out' });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Apply only the existing settings fields for a currently owned computer. */
export function configureOwnedNode(ctx: ImContext, owner: string, id: string, input: unknown) {
  const node = requireOwnedNode(ctx,id,owner);
  const checked = settingsHttp.nodeConfig.bodySchema.safeParse(input);
  if (!checked.success) fail(422,'Invalid node configuration');
  const fields = checked.data;
  ctx.db.prepare("UPDATE nodes SET alias=?,relay_enabled=?,reporting_enabled=? WHERE node_id=?").run(
    fields.alias ?? node.alias,
    fields.relay_enabled == null ? node.relay_enabled : +fields.relay_enabled,
    fields.reporting_enabled == null ? node.reporting_enabled : +fields.reporting_enabled,
    id,
  );
  return requireOwnedNode(ctx,id,owner);
}

/** Verify a runtime against the online owner-bound computer. Tickets stay inside the control boundary. */
export async function verifyOwnedRuntime(ctx: ImContext, owner: string, id: string, input: unknown) {
  const node = requireOwnedNode(ctx,id,owner);
  requireSettingsNodeOnline(ctx,node);
  const payload = controlHttp.verifyRuntime.bodySchema.safeParse(input);
  if (!payload.success) fail(422,'invalid verification request');
  return controlHttp.verifyRuntime.response.parse(await ctx.gateway.request(id,'node.runtime.verify',payload.data));
}

/** Restart only a current enabled Global profile with no outstanding configuration transaction. */
export async function restartOwnedRuntime(ctx: ImContext, profile: AgentProfileRecord, input: unknown) {
  const id = profile.agent_id;
  const state = lifecycle(ctx.db,id);
  if (!profile.node_id || profile.work_mode !== 'global' || profile.is_stale) fail(409, {code:'agent_unavailable'});
  if (state.desired !== 'enabled') fail(409, {code:'agent_disabled'});
  requireSettingsNodeOnline(ctx, profile);
  if (activeConfigOperation(ctx.db,id,profile.owner_id)) fail(409, {code:'config_operation_pending'});
  if (!controlHttp.restart.bodySchema.safeParse(input).success) fail(422,'invalid restart request');
  return controlHttp.restart.response.parse(await ctx.gateway.request(profile.node_id, 'agent.runtime.restart', {
    agent_id:id, lifecycle_revision:state.revision,
  }));
}
