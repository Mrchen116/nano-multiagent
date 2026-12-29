import {
  AGENT_FAILURE_CATEGORIES,
  AGENT_LIFECYCLE_OBSERVED_STATES,
  resolveAgentPresenceStatus,
  type AgentFailureCategory,
  type AgentLifecycleObserved,
} from '@nano/product-contracts';
import { all, fail, type ImContext, type Row } from './context.js';
import { modelOptions, readNodeCapabilitiesRaw, requireOwnedNode } from './agent-creation.js';
import { readAgentHealth } from './agent-health.js';
import { settingsConnection } from './agent-settings.js';
import { readAgentProfile } from './configuration-records.js';
import { optionalText } from './control.js';
import { canAccessSpace, ownerAccount } from './identity.js';
import {
  deleteNodeAcpWorker,
  enabledWorkerRuntimesFromCatalog,
  normalizeNodeWorkerRuntimeCatalog,
  refreshNodeWorkers,
  updateNodeRuntimeSettings,
  upsertNodeAcpWorker,
} from './node-control-helpers.js';
import type { PersonalAgents } from './personal-agent.js';

const FAILURE_CATEGORIES = new Set<string>(AGENT_FAILURE_CATEGORIES);
const OBSERVED_STATES = new Set<string>(AGENT_LIFECYCLE_OBSERVED_STATES);
const NODE_ALIAS_MAX_LENGTH = 80;

function nodeAgentPresence(
  db: Parameters<typeof readAgentHealth>[0],
  agentId: string,
  nodeStatus: unknown,
): { presence: 'online' | 'offline' | 'degraded'; failure_category?: AgentFailureCategory } {
  const status = typeof nodeStatus === 'string' && nodeStatus.trim() ? nodeStatus : 'offline';
  const health = readAgentHealth(db, agentId);
  const presence = resolveAgentPresenceStatus(status, health) ?? 'offline';
  if (presence !== 'degraded') return { presence };
  const recorded = health?.failure_category;
  return {
    presence,
    failure_category: recorded && FAILURE_CATEGORIES.has(recorded) ? recorded : 'execution_failed',
  };
}

function normalizeObservedState(value: unknown): AgentLifecycleObserved {
  return typeof value === 'string' && OBSERVED_STATES.has(value)
    ? (value as AgentLifecycleObserved)
    : 'enabled';
}

function validateNodeAlias(value: unknown): string {
  if (typeof value !== 'string') {
    fail(422, { code: 'invalid_alias', message: 'alias must be a non-empty single-line string (<= 80 chars)' });
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > NODE_ALIAS_MAX_LENGTH || /[\r\n\0]/.test(trimmed)) {
    fail(422, { code: 'invalid_alias', message: 'alias must be a non-empty single-line string (<= 80 chars)' });
  }
  return trimmed;
}

/** Manage owner's non-revoked computers/nodes from the bound main PA through IM authority. */
export class PersonalNodeManagement {
  constructor(
    private readonly pa: PersonalAgents,
    private readonly admitWrite: () => void,
  ) {}

  private settingsUrl(): string {
    return `${this.pa.ctx.publicUrl.replace(/\/$/, '')}/settings/nodes`;
  }

  private projectNodeSummary(node: Row, ownerId: string) {
    const ctx = this.pa.ctx;
    const owner = ownerAccount(ctx.db, ownerId);
    const nodeId = String(node.node_id);
    const status = typeof node.status === 'string' && node.status.trim() ? node.status : 'offline';
    const agentRows = all(
      ctx.db,
      `SELECT p.agent_id, p.display_name, p.work_mode, p.main_runtime, p.space_id,
              COALESCE(l.desired, 'enabled') AS lifecycle_desired,
              COALESCE(l.observed, 'enabled') AS lifecycle_observed,
              CASE WHEN b.agent_id IS NOT NULL THEN 1 ELSE 0 END AS is_personal
       FROM agent_profiles p
       LEFT JOIN agent_lifecycle l ON l.agent_id=p.agent_id
       LEFT JOIN personal_agent_bindings b ON b.agent_id=p.agent_id
       WHERE p.is_stale=0
         AND p.node_id=?
         AND p.owner_id=?
         AND NOT EXISTS (SELECT 1 FROM agent_deletions d WHERE d.agent_id=p.agent_id AND (d.state!='failed' OR d.purged=1))
       ORDER BY p.created_at, p.rowid`,
      nodeId,
      ownerId,
    ).filter(row => canAccessSpace(owner, row.space_id));

    const agents = agentRows.map(row => ({
      agent_id: String(row.agent_id),
      display_name: String(row.display_name ?? row.agent_id),
      is_personal: Boolean(row.is_personal),
      work_mode: String(row.work_mode ?? 'global'),
      main_runtime: String(row.main_runtime ?? 'dsh'),
      lifecycle_desired: row.lifecycle_desired === 'disabled' ? ('disabled' as const) : ('enabled' as const),
      lifecycle_observed: normalizeObservedState(row.lifecycle_observed),
      ...nodeAgentPresence(ctx.db, String(row.agent_id), status),
    }));

    const updateView = ctx.updates ? ctx.updates.view(node) : null;
    const alias = optionalText(node.alias) ?? null;
    const nodeName = typeof node.node_name === 'string' ? node.node_name : nodeId;
    return {
      node_id: nodeId,
      node_name: nodeName,
      alias,
      display_name: alias ?? optionalText(node.node_name) ?? nodeId,
      status,
      connected: Boolean(settingsConnection(ctx, { owner_id: ownerId, node_id: nodeId })),
      updating: Boolean(ctx.updates?.gate(nodeId)),
      version: typeof node.version === 'string' ? node.version : '',
      last_heartbeat_at: typeof node.last_heartbeat_at === 'string' ? node.last_heartbeat_at : null,
      last_error: typeof node.last_error === 'string' ? node.last_error : null,
      agent_count: agents.length,
      agents,
      update: updateView
        ? {
            available: updateView.available,
            reason: updateView.reason,
            installation: updateView.installation,
            current_version: updateView.current?.version ?? null,
            target_version: updateView.target?.version ?? null,
            operation_state: updateView.operation?.state ?? null,
          }
        : null,
      urls: { settings: this.settingsUrl() },
    };
  }

  /** Dispatch PA management operations for the owner's computers/nodes.
   *
   * Args:
   *   binding: Current server-authenticated main PA binding.
   *   args: Validated `pa.node.management` RPC payload.
   * Returns:
   *   Compact, model-ready node management result matching `im-gateway-results`.
   */
  async handle(binding: Row, args: Row): Promise<Row> {
    const ctx = this.pa.ctx;
    const ownerId = String(binding.owner_id);
    const paProfile = readAgentProfile(ctx.db, String(binding.agent_id), ownerId);
    if (paProfile) {
      const paTools: unknown = JSON.parse(paProfile.tool_allowlist_json);
      if (Array.isArray(paTools) && !paTools.includes('node_management')) {
        fail(403, {
          code: 'node_management_disabled',
          message: 'Node management tool is not enabled for this Personal Assistant.',
        });
      }
    }

    if (args.action === 'list') {
      const rows = all(
        ctx.db,
        'SELECT * FROM nodes WHERE owner_id=? AND revoked_at IS NULL ORDER BY node_id',
        ownerId,
      );
      return {
        nodes: rows.map(row => this.projectNodeSummary(row, ownerId)),
        urls: { settings: this.settingsUrl() },
      };
    }

    const targetNodeId = optionalText(args.target_node_id);
    if (!targetNodeId) fail(422, { code: 'invalid_node_id', message: 'target_node_id is required' });

    if (args.action === 'get') {
      const nodeRow = requireOwnedNode(ctx, targetNodeId, ownerId);
      const node = this.projectNodeSummary(nodeRow, ownerId);
      if (!node.connected) {
        return {
          node,
          runtime_error: { code: 'node_offline', message: 'The computer is offline.' },
        };
      }
      if (node.updating) {
        return {
          node,
          runtime_error: { code: 'node_updating', message: 'Computer update is in progress.' },
        };
      }
      try {
        const raw = await readNodeCapabilitiesRaw(ctx, targetNodeId, ownerId);
        const workerRuntimes = normalizeNodeWorkerRuntimeCatalog(raw.worker_runtimes ?? []);
        const registeredModels = modelOptions(raw.models).map(model => ({
          name: String(model.name),
          ...(model.display_name ? { display_name: String(model.display_name) } : {}),
          provider: String(model.provider ?? ''),
          ...(model.provider_display_name ? { provider_display_name: String(model.provider_display_name) } : {}),
        }));
        const toolApprovalModel =
          typeof raw.tool_approval_model === 'string' && raw.tool_approval_model.trim()
            ? raw.tool_approval_model.trim()
            : null;
        return {
          node,
          runtime_settings: {
            enabled_worker_runtimes: enabledWorkerRuntimesFromCatalog(workerRuntimes),
            tool_approval_model: toolApprovalModel,
            ...(raw.guardrail !== undefined ? { guardrail: raw.guardrail } : {}),
            registered_models: registeredModels,
            worker_runtimes: workerRuntimes,
          },
          runtime_error: null,
        };
      } catch (error) {
        const status = (error as { statusCode?: number })?.statusCode;
        const detail = (error as { detail?: unknown })?.detail;
        const detailCode = typeof detail === 'string' ? detail : (detail as { code?: string } | undefined)?.code;
        if (status === 504 || detailCode === 'catalog_timeout') {
          return { node, runtime_error: { code: 'timeout', message: 'The computer did not respond in time.' } };
        }
        if (status === 503 || detailCode === 'node_offline' || detailCode === 'target_node_id is not connected') {
          return { node, runtime_error: { code: 'node_offline', message: 'The computer is offline.' } };
        }
        return {
          node,
          runtime_error: { code: 'runtime_settings_unavailable', message: 'Live runtime settings could not be confirmed.' },
        };
      }
    }

    if (args.action === 'rename') {
      const alias = validateNodeAlias(args.alias);
      this.admitWrite();
      requireOwnedNode(ctx, targetNodeId, ownerId);
      ctx.db
        .prepare('UPDATE nodes SET alias=? WHERE node_id=? AND owner_id=? AND revoked_at IS NULL')
        .run(alias, targetNodeId, ownerId);
      this.admitWrite();
      const updated = requireOwnedNode(ctx, targetNodeId, ownerId);
      return {
        status: 'updated',
        node: this.projectNodeSummary(updated, ownerId),
      };
    }

    if (args.action === 'refresh_workers') {
      this.admitWrite();
      const result = await refreshNodeWorkers(ctx, ownerId, targetNodeId, { structuredErrors: true });
      this.admitWrite();
      return {
        status: 'refreshed',
        node_id: targetNodeId,
        worker_runtimes: result.worker_runtimes,
        urls: { settings: this.settingsUrl() },
      };
    }

    if (args.action === 'update_runtime_settings') {
      this.admitWrite();
      const patch: Record<string, unknown> = {};
      if (Object.prototype.hasOwnProperty.call(args, 'worker_runtimes') && args.worker_runtimes !== undefined) {
        patch.worker_runtimes = args.worker_runtimes;
      }
      if (Object.prototype.hasOwnProperty.call(args, 'tool_approval_model') && args.tool_approval_model !== undefined) {
        patch.tool_approval_model = args.tool_approval_model;
      }
      const result = await updateNodeRuntimeSettings(ctx, ownerId, targetNodeId, patch);
      this.admitWrite();
      return {
        status: 'updated',
        node_id: targetNodeId,
        enabled_worker_runtimes: enabledWorkerRuntimesFromCatalog(result.worker_runtimes),
        tool_approval_model: result.tool_approval_model,
        ...(result.guardrail !== undefined ? { guardrail: result.guardrail } : {}),
        urls: { settings: this.settingsUrl() },
      };
    }

    if (args.action === 'upsert_acp_worker') {
      const runtimeId = optionalText(args.runtime_id);
      if (!runtimeId) fail(422, { code: 'invalid_acp_worker', message: 'runtime_id is required' });
      const rawAcpWorker = args.acp_worker && typeof args.acp_worker === 'object' ? (args.acp_worker as Record<string, unknown>) : null;
      if (
        rawAcpWorker &&
        (rawAcpWorker.skip_probe !== undefined ||
          rawAcpWorker.draft_probe_outcome !== undefined ||
          rawAcpWorker.draft_probe_detail !== undefined)
      ) {
        fail(422, {
          code: 'invalid_acp_worker',
          message: 'PA upsert_acp_worker does not support skip_probe or draft_probe_* overrides',
        });
      }
      this.admitWrite();
      const result = await upsertNodeAcpWorker(ctx, ownerId, targetNodeId, runtimeId, args.acp_worker);
      this.admitWrite();
      return {
        status: 'saved',
        node_id: targetNodeId,
        enabled_worker_runtimes: enabledWorkerRuntimesFromCatalog(result.worker_runtimes),
        catalog_item: result.catalog_item,
        urls: { settings: this.settingsUrl() },
      };
    }

    if (args.action === 'delete_acp_worker') {
      const runtimeId = optionalText(args.runtime_id);
      if (!runtimeId) fail(422, { code: 'invalid_acp_worker', message: 'runtime_id is required' });
      this.admitWrite();
      const result = await deleteNodeAcpWorker(ctx, ownerId, targetNodeId, runtimeId);
      this.admitWrite();
      return {
        status: 'deleted',
        node_id: targetNodeId,
        runtime_id: runtimeId,
        enabled_worker_runtimes: enabledWorkerRuntimesFromCatalog(result.worker_runtimes),
        urls: { settings: this.settingsUrl() },
      };
    }

    fail(422, { code: 'invalid_node_management_action', message: 'Unsupported node management action' });
  }
}
