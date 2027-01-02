import { randomUUID } from 'node:crypto';
import {
  AGENT_FAILURE_CATEGORIES,
  AGENT_LIFECYCLE_OBSERVED_STATES,
  inspectionTimeouts,
  isMainAgentRuntime,
  normalizeAgentWorkerPolicy,
  resolveAgentPresenceStatus,
  type AgentFailureCategory,
  type AgentLifecycleObserved,
  type AgentLifecycleSnapshot,
  type AgentWorkerPolicy,
  type CollaborationScope,
  type MainAgentRuntime,
} from '@nano/product-contracts';
import { sanitizeStaticToolAllowlist } from '@nano/product-contracts/capabilities';
import type { NodeCapabilities, NodeInput } from '@nano/product-contracts/node-rpc';
import { all, fail, now, one, type ImContext, type Row } from './context.js';
import { AgentLifecycles, lifecycle } from './agent-lifecycle.js';
import { allowlistOptions, featureOptions, modelOptions, readNodeCapabilitiesRaw, requireMainRuntime } from './agent-creation.js';
import {
  readSettingsSnapshot,
  requireSettingsNodeOnline,
  settingsBindingCurrent,
  settingsConnection,
  settingsReadCurrent,
} from './agent-settings.js';
import { readAgentHealth } from './agent-health.js';
import { catalogReads, hydrateOnlineNodeWorkerRuntimes, type CatalogRead, type CatalogScope } from './catalog-reads.js';
import { configurationOperations } from './configuration-assembly.js';
import type { ConfigurationCandidate } from './configuration-input.js';
import {
  activeConfigOperation,
  readAgentProfile,
  type AgentProfileRecord,
} from './configuration-records.js';
import {
  fromProfile,
  normalizeMainRuntimeTransition,
  optionalText,
  profileResponse,
  resolveEffectiveRuntimeModeMeta,
  type AgentProfileView,
} from './control.js';
import { conversationAccess } from './conversation-access.js';
import { canAccessSpace, isPersonalAgent, ownerAccount } from './identity.js';
import { gatewayRequest } from './node-rpc-request.js';
import { isRecord } from './node-rpc-values.js';
import type { PersonalAgents } from './personal-agent.js';

const ALLOWED_CHANGE_KEYS = new Set([
  'display_name',
  'description',
  'main_runtime',
  'runtime_mode',
  'default_model',
  'model_fallbacks',
  'reasoning_effort',
  'approval_mode',
  'collaboration_scope',
  'skills',
  'skills_selection_mode',
  'tool_allowlist',
  'features',
  'execution_mode',
  'worker_policy',
  'heartbeat',
]);

const FILE_ONLY_MEMORY_KEYS = new Set([
  'knowledge',
  'memoryMode',
  'memory_mode',
  'legacyMemory',
  'dreaming',
]);

const COLLABORATION_SCOPES = new Set<CollaborationScope>(['team', 'project', 'owner_only']);
const RETIRED_FEATURE_KEYS = new Set(['memory_curation', 'skill_creation']);
const ROLE_MAX_LENGTH = 2000;

interface ParsedAgentChanges {
  display_name?: string;
  description?: string;
  main_runtime?: MainAgentRuntime;
  runtime_mode?: string | null;
  default_model?: string | null;
  model_fallbacks?: string[];
  reasoning_effort?: string | null;
  approval_mode?: 'cc' | 'codex' | null;
  collaboration_scope?: CollaborationScope;
  skills?: string[];
  tool_allowlist?: string[];
  features?: Record<string, boolean>;
  execution_mode?: 'native'|'super';
  worker_policy?: AgentWorkerPolicy | null;
  heartbeat?: Record<string, unknown> | null;
}

function projectManagedAgent(view: AgentProfileView) {
  return {
    agent_id: view.agent_id,
    display_name: view.display_name,
    description: view.description,
    node_id: view.node_id,
    workspace_root: view.workspace_root,
    workspace_is_default: view.workspace_is_default,
    work_mode: view.work_mode,
    main_runtime: view.main_runtime,
    runtime_mode: view.runtime_mode,
    runtime_mode_inherited: view.runtime_mode == null,
    effective_runtime_mode: view.effective_runtime_mode,
    effective_runtime_mode_label: view.effective_runtime_mode_label,
    effective_runtime_mode_risk: view.effective_runtime_mode_risk,
    collaboration_scope: view.collaboration_scope,
    default_model: view.default_model,
    model_fallbacks: view.model_fallbacks,
    reasoning_effort: view.reasoning_effort,
    approval_mode: view.approval_mode,
    execution_mode: view.execution_mode,
    worker_policy: view.worker_policy,
    skills: view.skills,
    skills_selection_mode: view.skills_selection_mode,
    tool_allowlist: view.tool_allowlist,
    features: view.features,
    heartbeat_json: view.heartbeat_json,
    profile_version: view.profile_version,
    updated_at: view.updated_at,
  };
}

function formatNodeName(alias: unknown, nodeName: unknown, nodeId: string | null): string | null {
  return optionalText(alias) ?? optionalText(nodeName) ?? nodeId;
}

function findDirectChatId(
  ctx: ImContext,
  ownerUserId: string,
  ownerId: string,
  profile: Pick<AgentProfileRecord, 'agent_id' | 'space_id'>,
): string | undefined {
  const agentUser = one(
    ctx.db,
    "SELECT id FROM users WHERE username='agent:'||?",
    profile.agent_id,
  );
  if (!agentUser?.id) return undefined;
  const pairKey = [ownerUserId, String(agentUser.id)].sort().join('|');
  const spaces = ['company:default'];
  for (const space of spaces) {
    const existing = one(
      ctx.db,
      "SELECT id FROM conversations WHERE type='direct' AND dissolved_at IS NULL AND space_id=? AND (direct_key=? OR direct_key=?) ORDER BY COALESCE(last_message_at,created_at) DESC LIMIT 1",
      space,
      `${space}|${pairKey}`,
      pairKey,
    );
    if (existing?.id && conversationAccess(ctx.db, String(existing.id), ownerUserId)) {
      return String(existing.id);
    }
  }
  return undefined;
}

function buildUrls(
  ctx: ImContext,
  ownerUserId: string,
  ownerId: string,
  profile: Pick<AgentProfileRecord, 'agent_id' | 'space_id'>,
): { settings: string; chat?: string } {
  const base = ctx.publicUrl.replace(/\/$/, '');
  const settings = `${base}/settings/agents/${encodeURIComponent(profile.agent_id)}`;
  const chatId = findDirectChatId(ctx, ownerUserId, ownerId, profile);
  return chatId
    ? { settings, chat: `${base}/chat/${encodeURIComponent(chatId)}` }
    : { settings };
}

function compactCapabilities(profile: AgentProfileRecord, raw: NodeCapabilities) {
  const workMode = profile.work_mode === 'global' ? 'global' : 'single_thread';
  return {
    models: modelOptions(raw.models).map(model => ({
      name: String(model.name),
      ...(model.display_name ? { display_name: String(model.display_name) } : {}),
      provider: String(model.provider ?? ''),
      ...(model.provider_display_name ? { provider_display_name: String(model.provider_display_name) } : {}),
      reasoning: (model.reasoning as Row | null) ?? null,
    })),
    platform_default_model: raw.platform_default_model ?? null,
    inherited_approval_rules: raw.inherited_approval_rules ?? null,
    features: featureOptions(raw.features, workMode).map(feature => ({
      key: String(feature.key),
      default_on: Boolean(feature.default_on),
      available: Boolean(feature.available),
      requires: feature.requires as { features: string[]; tools: string[]; skills: string[] },
    })),
    tools: allowlistOptions(raw.tools).map(tool => ({
      name: String(tool.name),
      ...(tool.source_group ? { source_group: String(tool.source_group) } : {}),
    })),
    skills: allowlistOptions(raw.skills).map(skill => ({
      name: String(skill.name),
      ...(skill.source_group ? { source_group: String(skill.source_group) } : {}),
    })),
    ...(Array.isArray(raw.worker_runtimes) ? { worker_runtimes: raw.worker_runtimes as Row[] } : {}),
  };
}

function compactLastKnownSummary(data: Row): Row {
  const summary: Row = {};
  if (Array.isArray(data.models)) {
    summary.models = data.models.map((item: Row) => ({
      name: item.name,
      ...(item.display_name ? { display_name: item.display_name } : {}),
      source: item.source,
    }));
  }
  if (data.reasoning !== undefined) summary.reasoning = data.reasoning;
  if (Array.isArray(data.features)) {
    summary.features = data.features.map((item: Row) => ({
      key: item.key,
      enabled: item.enabled,
      source: item.source,
    }));
  }
  if (Array.isArray(data.tools)) {
    summary.tools = data.tools.map((item: Row) => item.name).filter((name: unknown) => typeof name === 'string');
  }
  if (Array.isArray(data.skills)) {
    summary.disabled_skills = data.skills
      .filter((item: Row) => item.enabled === false && typeof item.name === 'string')
      .map((item: Row) => item.name);
  }
  if (data.approval_mode !== undefined) summary.approval_mode = data.approval_mode;
  if (data.inherited_approval_rules !== undefined) summary.inherited_approval_rules = data.inherited_approval_rules;
  if (data.execution_mode) summary.execution_mode = data.execution_mode;
  if (data.worker_policy !== undefined) summary.worker_policy = data.worker_policy;
  return summary;
}

/** Parse and validate a partial agent configuration patch with an explicit key allowlist.
 *
 * Args:
 *   value: Untrusted `changes` object supplied by the main PA.
 * Returns:
 *   Validated partial patch distinguishing omitted keys from explicit `null`.
 * Raises:
 *   Error: 422 when empty, immutable, file-only, unknown, or malformed fields are supplied.
 */
export function parsePartialAgentChanges(value: unknown): ParsedAgentChanges {
  if (!isRecord(value)) fail(422, { code: 'invalid_configuration_field', message: 'changes must be an object' });
  const keys = Object.keys(value);
  if (!keys.length) fail(422, { code: 'empty_changes', message: 'changes must contain at least one field to update' });

  for (const key of keys) {
    if (key === 'workspace_root') {
      fail(422, { code: 'workspace_root_immutable', message: 'workspace_root is immutable after creation' });
    }
    if (key === 'work_mode') {
      fail(422, { code: 'work_mode_immutable', message: 'work_mode is immutable after creation' });
    }
    if (key === 'initial_role') {
      fail(422, { code: 'initial_role_creation_only', message: 'initial_role is creation-only; use action="update_role" to update ROLE.md' });
    }
    if (FILE_ONLY_MEMORY_KEYS.has(key)) {
      fail(422, { code: 'file_only_memory_settings', message: 'Memory mode and maintenance budgets are file-only settings' });
    }
    if (!ALLOWED_CHANGE_KEYS.has(key)) {
      fail(422, { code: 'invalid_configuration_field', message: `Unsupported or immutable field: ${key}` });
    }
  }

  const parsed: ParsedAgentChanges = {};

  if (Object.hasOwn(value, 'display_name')) {
    if (typeof value.display_name !== 'string' || !value.display_name.trim()) {
      fail(422, { code: 'invalid_configuration_field', message: 'display_name must be a non-empty string' });
    }
    parsed.display_name = value.display_name.trim();
  }
  if (Object.hasOwn(value, 'description')) {
    if (typeof value.description !== 'string') {
      fail(422, { code: 'invalid_configuration_field', message: 'description must be a string' });
    }
    parsed.description = value.description;
  }
  if (Object.hasOwn(value, 'main_runtime')) {
    if (!isMainAgentRuntime(value.main_runtime)) {
      fail(422, { code: 'invalid_configuration_field', message: 'main_runtime must be "dsh", "codex", "claude", "antigravity", or a valid custom ACP id "acp:<slug>"' });
    }
    parsed.main_runtime = value.main_runtime;
  }
  if (Object.hasOwn(value, 'runtime_mode')) {
    if (value.runtime_mode !== null && (typeof value.runtime_mode !== 'string' || !value.runtime_mode.trim() || value.runtime_mode.trim().length > 80 || /[\r\n\0]/.test(value.runtime_mode))) {
      fail(422, { code: 'invalid_runtime_mode', message: 'runtime_mode must be a single-line mode ID string (<= 80 chars) or null' });
    }
    parsed.runtime_mode = value.runtime_mode === null ? null : value.runtime_mode.trim();
  }
  if (Object.hasOwn(value, 'default_model')) {
    if (value.default_model !== null && (typeof value.default_model !== 'string' || !value.default_model.trim())) {
      fail(422, { code: 'invalid_configuration_field', message: 'default_model must be a non-empty string or null' });
    }
    parsed.default_model = value.default_model === null ? null : value.default_model.trim();
  }
  if (Object.hasOwn(value, 'model_fallbacks')) {
    if (!Array.isArray(value.model_fallbacks) || value.model_fallbacks.some(item => typeof item !== 'string' || !item.trim())) {
      fail(422, { code: 'invalid_configuration_field', message: 'model_fallbacks must be a string array' });
    }
    parsed.model_fallbacks = value.model_fallbacks.map(item => item.trim());
  }
  if (Object.hasOwn(value, 'reasoning_effort')) {
    if (value.reasoning_effort !== null && (typeof value.reasoning_effort !== 'string' || !value.reasoning_effort.trim())) {
      fail(422, { code: 'invalid_configuration_field', message: 'reasoning_effort must be a non-empty string or null' });
    }
    parsed.reasoning_effort = value.reasoning_effort === null ? null : value.reasoning_effort.trim();
  }
  if (Object.hasOwn(value, 'approval_mode')) {
    if (value.approval_mode !== null && value.approval_mode !== 'cc' && value.approval_mode !== 'codex') {
      fail(422, { code: 'invalid_configuration_field', message: 'approval_mode must be "cc", "codex", or null' });
    }
    parsed.approval_mode = value.approval_mode;
  }
  if (Object.hasOwn(value, 'collaboration_scope')) {
    if (typeof value.collaboration_scope !== 'string' || !COLLABORATION_SCOPES.has(value.collaboration_scope as CollaborationScope)) {
      fail(422, { code: 'invalid_configuration_field', message: 'collaboration_scope must be "team", "project", or "owner_only"' });
    }
    parsed.collaboration_scope = value.collaboration_scope as CollaborationScope;
  }
  if (Object.hasOwn(value, 'skills_selection_mode')) {
    if (value.skills_selection_mode !== 'explicit_denylist') {
      fail(422, { code: 'invalid_skills_selection_mode', message: 'skills_selection_mode must be "explicit_denylist"' });
    }
  }
  if (Object.hasOwn(value, 'skills')) {
    if (!Array.isArray(value.skills) || value.skills.some(item => typeof item !== 'string')) {
      fail(422, { code: 'invalid_configuration_field', message: 'skills must be a string array (explicit denylist)' });
    }
    parsed.skills = value.skills.map(item => item.trim()).filter(Boolean);
  }
  if (Object.hasOwn(value, 'tool_allowlist')) {
    if (!Array.isArray(value.tool_allowlist) || value.tool_allowlist.some(item => typeof item !== 'string')) {
      fail(422, { code: 'invalid_configuration_field', message: 'tool_allowlist must be a string array' });
    }
    parsed.tool_allowlist = value.tool_allowlist.map(item => item.trim()).filter(Boolean);
  }
  if (Object.hasOwn(value, 'features')) {
    if (!isRecord(value.features)) {
      fail(422, { code: 'invalid_configuration_field', message: 'features must be a boolean map' });
    }
    const nextFeatures: Record<string, boolean> = {};
    for (const [featureKey, enabled] of Object.entries(value.features)) {
      if (RETIRED_FEATURE_KEYS.has(featureKey)) {
        fail(422, { code: 'invalid_configuration_field', message: `Retired feature key is not writable: ${featureKey}` });
      }
      if (typeof enabled !== 'boolean') {
        fail(422, { code: 'invalid_configuration_field', message: `Feature ${featureKey} must be a boolean` });
      }
      nextFeatures[featureKey] = enabled;
    }
    parsed.features = nextFeatures;
  }
  if (Object.hasOwn(value, 'execution_mode')) {
    if (value.execution_mode !== 'native' && value.execution_mode !== 'super') fail(422,{code:'invalid_configuration_field',message:'Invalid execution_mode'});
    parsed.execution_mode = value.execution_mode;
  }
  if (Object.hasOwn(value, 'worker_policy')) {
    try {
      parsed.worker_policy = normalizeAgentWorkerPolicy(value.worker_policy);
    } catch {
      fail(422, { code: 'invalid_worker_policy', message: 'invalid worker_policy' });
    }
  }
  if (Object.hasOwn(value, 'heartbeat')) {
    if (value.heartbeat !== null && !isRecord(value.heartbeat)) {
      fail(422, { code: 'invalid_configuration_field', message: 'heartbeat must be an object or null' });
    }
    parsed.heartbeat = value.heartbeat as Record<string, unknown> | null;
  }

  // Reject a patch containing only skills_selection_mode without actual field mutations.
  if (Object.keys(parsed).length === 0) {
    fail(422, { code: 'empty_changes', message: 'changes must contain at least one field to update' });
  }
  return parsed;
}

type LiveCatalogOutcome = {
  capabilities?: ReturnType<typeof compactCapabilities>;
  memoryMode?: string;
  error?: { code: string; message: string };
};

const FAILURE_CATEGORIES = new Set<string>(AGENT_FAILURE_CATEGORIES);
const OBSERVED_STATES = new Set<string>(AGENT_LIFECYCLE_OBSERVED_STATES);

function normalizeObservedState(value: unknown): AgentLifecycleObserved {
  return typeof value === 'string' && OBSERVED_STATES.has(value)
    ? (value as AgentLifecycleObserved)
    : 'enabled';
}

function projectLifecycle(state: AgentLifecycleSnapshot) {
  return {
    desired: state.desired,
    observed: state.observed,
    revision: state.revision,
    applied_revision: state.applied_revision,
    error_code: state.error_code ?? null,
  };
}

/**
 * Resolve the avatar presence a managed Agent should report.
 *
 * The node status record is the same input the product avatar uses. The live
 * socket remains a separate read/write signal and is not consulted here.
 */
function managedAgentPresence(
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

export const sensitiveTools = new Set(['computer_use', 'bash', 'run_code', 'external_credential', 'dynamic_mcp', 'plugin_manager', 'workflow', 'write', 'edit', 'apply_patch']);

/** Compare effective ownership and sensitive capabilities before accepting a delegated patch. */
export function managementNeedsApproval(profile: AgentProfileRecord, changes: ParsedAgentChanges): boolean {
  const previous = fromProfile(profile);
  const rank = { owner_only: 0, project: 1, team: 2 };
  return Boolean(
    Object.hasOwn(changes, 'runtime_mode')
    || changes.collaboration_scope && rank[changes.collaboration_scope] > rank[previous.collaboration_scope]
    || changes.tool_allowlist?.some(tool => (sensitiveTools.has(tool) || tool.startsWith('mcp__')) && !previous.tool_allowlist.includes(tool))
    || ['computer_use', 'plugin_management'].some(name => changes.features?.[name] && !previous.features?.[name])
  );
}

function requireOperation(operation: string): never {
  fail(409, { code: 'owner_approval_required', message: `Use crewden request for ${operation}. Only the owner can approve the card.` });
}

/** Verify that the exception is for this target and follows a still-applicable uncertain result. */
export function reconnectAttempt(pa: PersonalAgents, binding: Row, profile: AgentProfileRecord, source: string) {
  const prior = one(pa.db, 'SELECT * FROM pa_reconnect_attempts WHERE binding_id=? AND agent_id=?', binding.binding_id, profile.agent_id);
  const message = one(pa.db, 'SELECT created_at FROM messages WHERE id=?', source);
  if (!prior || prior.node_id !== profile.node_id || prior.profile_version !== profile.profile_version
    || source === prior.source_id || !message || message.created_at < prior.created_at) {
    fail(409, 'new_owner_message_after_uncertain_verification_required');
  }
  pa.ownerMessage(binding, prior.source_id);
  return prior;
}

/** Manage owner's other persistent Agents from the bound main PA through IM authority. */
export class PersonalAgentManagement {
  constructor(
    private readonly pa: PersonalAgents,
    private readonly admitWrite: () => void,
    // Only the IM operation executor can supply this argument, never a product tool payload.
    private readonly delegation?: { self?: string; approved: boolean; operationId?: string },
  ) {}

  private requireManagedProfile(targetAgentId: string, ownerId: string): AgentProfileRecord {
    const profile = readAgentProfile(this.pa.ctx.db, targetAgentId, ownerId);
    if (!profile || !canAccessSpace(ownerAccount(this.pa.ctx.db, ownerId), profile.space_id)) {
      fail(404, 'agent_id not found');
    }
    if (!profile.node_id) fail(404, 'agent_id not found');
    const ownedNode = one(
      this.pa.ctx.db,
      'SELECT node_id FROM nodes WHERE node_id=? AND owner_id=?',
      profile.node_id,
      ownerId,
    );
    if (!ownedNode) fail(404, 'agent_id not found');
    if (isPersonalAgent(this.pa.ctx.db, profile.agent_id) && this.delegation?.self !== profile.agent_id) {
      fail(403, {
        code: 'personal_agent_self_managed_in_settings',
        message: 'Personal Assistant cannot be viewed or modified through agent_management; use the PA settings page instead.',
      });
    }
    if (one(this.pa.ctx.db, "SELECT 1 FROM agent_deletions WHERE agent_id=? AND (state!='failed' OR purged=1)", profile.agent_id)) {
      fail(409, {
        code: 'agent_deleting',
        message: 'This Agent is being deleted and cannot be managed.',
      });
    }
    return profile;
  }

  private async readLiveCatalog(profile: AgentProfileRecord): Promise<LiveCatalogOutcome> {
    const ctx = this.pa.ctx;
    const connection = settingsConnection(ctx, profile);
    if (!connection) {
      return { error: { code: 'node_offline', message: 'The Agent computer is offline.' } };
    }
    if (profile.node_id && ctx.updates?.gate(profile.node_id)) {
      return { error: { code: 'node_updating', message: 'Computer is updating; try again when it reconnects.' } };
    }
    if (!profile.workspace_root) {
      return { error: { code: 'workspace_pending', message: 'workspace_root is pending gateway registration.' } };
    }
    const scope: CatalogScope = {
      owner_id: profile.owner_id,
      node_id: profile.node_id!,
      agent_id: profile.agent_id,
      node_epoch: connection.node_epoch,
      connection,
      workspace_root: profile.workspace_root,
      profile_version: profile.profile_version,
    };
    const catalogs = catalogReads(ctx);
    const deadline = Date.now() + inspectionTimeouts(connection.managedWindows === true).rpcMs;
    try {
      let catalog: CatalogRead | undefined;
      for (let attempt = 0; attempt < 2; attempt++) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          return { error: { code: 'timeout', message: 'The computer did not respond in time.' } };
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const pending = catalogs.read(scope, async (signal, requestId) => {
            const response = await ctx.gateway.request(
              profile.node_id!,
              'agent.capabilities.resolve',
              {
                request_id: requestId,
                agent_id: profile.agent_id,
                workspace_root: profile.workspace_root!,
              },
              signal,
            );
            if (!response?.capabilities) fail(502, 'Agent capabilities are unavailable');
            return response.capabilities;
          });
          catalog = attempt === 0
            ? await pending
            : await Promise.race([
                pending,
                new Promise<never>((_, reject) => {
                  timer = setTimeout(
                    () => reject(Object.assign(new Error('Catalog response timeout'), { statusCode: 504 })),
                    remaining,
                  );
                }),
              ]);
          break;
        } catch (error) {
          const msg = String((error as { detail?: unknown; message?: string })?.detail ?? (error as { message?: string })?.message ?? '');
          const superseded = /Catalog (?:read superseded|request cancelled)/.test(msg);
          if (attempt === 0 && superseded && settingsConnection(ctx, profile) === connection) continue;
          throw error;
        } finally {
          clearTimeout(timer);
        }
      }
      const after = readAgentProfile(ctx.db, profile.agent_id, profile.owner_id);
      if (!catalog || !after || !settingsReadCurrent(ctx, profile, after, connection) || !catalog.current()) {
        return { error: { code: 'catalog_unavailable', message: 'Capabilities changed while reading; retry.' } };
      }
      return {
        capabilities: compactCapabilities(profile, catalog.capabilities),
        memoryMode: typeof (catalog.capabilities as Row).memory_mode === 'string'
          ? String((catalog.capabilities as Row).memory_mode)
          : undefined,
      };
    } catch (error) {
      const status = (error as { statusCode?: number })?.statusCode;
      return {
        error: status === 504
          ? { code: 'timeout', message: 'The computer did not respond in time.' }
          : { code: 'catalog_unavailable', message: 'Live capabilities could not be confirmed.' },
      };
    }
  }

  private async readRoleBestEffort(profile: AgentProfileRecord): Promise<
    | { status: 'loaded'; content: string; version: string | null }
    | { status: 'unavailable'; reason: 'node_offline' | 'node_updating' | 'role_unavailable' }
  > {
    const ctx = this.pa.ctx;
    const connection = settingsConnection(ctx, profile);
    if (!profile.node_id || !connection) return { status: 'unavailable', reason: 'node_offline' };
    if (ctx.updates?.gate(profile.node_id)) return { status: 'unavailable', reason: 'node_updating' };
    try {
      const result = await gatewayRequest(ctx, profile.node_id, 'node.agent.role.request', {
        agent_id: profile.agent_id,
      });
      const after = readAgentProfile(ctx.db, profile.agent_id, profile.owner_id);
      if (!result || !after || !settingsBindingCurrent(ctx, profile, after, connection) || 'error' in result) {
        return { status: 'unavailable', reason: 'role_unavailable' };
      }
      return {
        status: 'loaded',
        content: result.role.content,
        version: result.role.version,
      };
    } catch {
      return { status: 'unavailable', reason: 'role_unavailable' };
    }
  }

  /** Read or write duties only through the currently bound, connected target node. */
  async executeRoleRpc(
    profile: AgentProfileRecord,
    update?: { content: string; version: string | null },
    recovery?: NodeInput<'node.agent.role.request'>['recovery'],
  ): Promise<{ content: string; version: string | null; recoverable?: boolean }> {
    const ctx = this.pa.ctx;
    const node = profile.node_id;
    const connection = settingsConnection(ctx, profile);
    if (!node || !connection) {
      fail(503, { code: 'agent_node_offline', message: 'The Agent computer is offline.' });
    }
    if (ctx.updates?.gate(node)) {
      fail(503, { code: 'node_updating', message: 'Computer is updating; try again when it reconnects.' });
    }
    const command: NodeInput<'node.agent.role.request'> = {
      agent_id: profile.agent_id,
      ...(update ? { update } : {}), ...(recovery ? { recovery } : {}),
    };
    const result = await gatewayRequest(ctx, node, 'node.agent.role.request', command);
    const after = readAgentProfile(ctx.db, profile.agent_id, profile.owner_id);
    if (!result || !after || !settingsBindingCurrent(ctx, profile, after, connection)) {
      fail(503, { code: 'role_unavailable', message: 'The current role agreement could not be confirmed.' });
    }
    if ('error' in result) {
      if (result.error === 'role_conflict') {
        fail(409, { code: 'role_conflict', message: 'The role agreement changed. Reload it before saving.' });
      }
      if (result.error === 'role_too_long') {
        fail(422, { code: 'role_too_long', message: 'The role agreement must fit within 2,000 characters.' });
      }
      fail(503, { code: 'role_unavailable', message: 'The current role agreement could not be confirmed.' });
    }
    return { content: result.role.content, version: result.role.version, recoverable: result.recoverable };
  }

  /** Dispatch PA management operations for the owner's other persistent Agents.
   *
   * Args:
   *   binding: Current server-authenticated main PA binding.
   *   args: Validated `pa.agent.management` RPC payload.
   * Returns:
   *   Compact, model-ready management result matching `im-gateway-results`.
   */
  async handle(binding: Row, args: Row): Promise<Row> {
    const ctx = this.pa.ctx;
    const ownerId = String(binding.owner_id);
    const ownerUserId = String(binding.owner_user_id);
    const paProfile = readAgentProfile(ctx.db, String(binding.agent_id), ownerId);
    if (paProfile && !this.delegation?.self) {
      const paTools: unknown = JSON.parse(paProfile.tool_allowlist_json);
      if (Array.isArray(paTools) && !paTools.includes('agent_management')) {
        fail(403, {
          code: 'agent_management_disabled',
          message: 'Agent management tool is not enabled for this Personal Assistant.',
        });
      }
    }

    if (args.action === 'list') {
      const owner = ownerAccount(ctx.db, ownerId);
      const rows = all(
        ctx.db,
        `SELECT p.*, n.alias AS node_alias, n.node_name, COALESCE(n.status, 'offline') AS node_record_status,
                COALESCE(l.desired, 'enabled') AS lifecycle_desired,
                COALESCE(l.observed, 'enabled') AS lifecycle_observed
         FROM agent_profiles p
         JOIN nodes n ON n.node_id=p.node_id AND n.owner_id=p.owner_id
         LEFT JOIN agent_lifecycle l ON l.agent_id=p.agent_id
         WHERE p.is_stale=0
           AND p.node_id IS NOT NULL
           AND p.owner_id=?
           AND NOT EXISTS (SELECT 1 FROM personal_agent_bindings b WHERE b.agent_id=p.agent_id)
           AND NOT EXISTS (SELECT 1 FROM agent_deletions d WHERE d.agent_id=p.agent_id AND (d.state!='failed' OR d.purged=1))
         ORDER BY p.created_at, p.rowid`,
        ownerId,
      ).filter(row => canAccessSpace(owner, row.space_id));

      await hydrateOnlineNodeWorkerRuntimes(ctx, rows.map(row => row.node_id ? String(row.node_id) : null));
      return {
        agents: rows.map(row => {
          const profile = row as unknown as AgentProfileRecord;
          const mainRuntime = (profile.main_runtime ?? 'dsh') as MainAgentRuntime;
          const connection = settingsConnection(ctx, profile);
          const catalogItem = connection && profile.node_id
            ? catalogReads(ctx).peekWorkerRuntimes(profile.node_id, connection)?.find(item => item.runtime === mainRuntime)
            : undefined;
          const modeMeta = resolveEffectiveRuntimeModeMeta(mainRuntime, profile.runtime_mode, profile.approval_mode, catalogItem);
          return {
            agent_id: profile.agent_id,
            display_name: profile.display_name,
            description: profile.description,
            node_id: profile.node_id,
            node_name: formatNodeName(row.node_alias, row.node_name, profile.node_id),
            node_online: Boolean(connection),
            ...managedAgentPresence(ctx.db, profile.agent_id, row.node_record_status),
            lifecycle_desired: row.lifecycle_desired === 'disabled' ? 'disabled' : 'enabled',
            lifecycle_observed: normalizeObservedState(row.lifecycle_observed),
            workspace_root: profile.workspace_root,
            workspace_is_default: profile.workspace_is_default == null ? null : Boolean(profile.workspace_is_default),
            work_mode: profile.work_mode,
            ...(profile.work_mode === 'global' ? {execution_mode:profile.execution_mode ?? 'super'} : {}),
            main_runtime: mainRuntime,
            runtime_mode: optionalText(profile.runtime_mode),
            effective_runtime_mode: modeMeta.effective_runtime_mode,
            effective_runtime_mode_label: modeMeta.effective_runtime_mode_label,
            effective_runtime_mode_risk: modeMeta.effective_runtime_mode_risk,
            collaboration_scope: profile.collaboration_scope,
            default_model: profile.default_model,
            profile_version: profile.profile_version,
            updated_at: profile.updated_at,
            urls: buildUrls(ctx, ownerUserId, ownerId, profile),
          };
        }),
      };
    }

    const targetAgentId = optionalText(args.target_agent_id);
    if (!targetAgentId) fail(422, 'target_agent_id is required');

    if (args.action === 'get') {
      const profile = this.requireManagedProfile(targetAgentId, ownerId);
      const nodeRow = one(ctx.db, "SELECT node_id, alias, node_name, COALESCE(status, 'offline') AS status FROM nodes WHERE node_id=? AND owner_id=?", profile.node_id, ownerId);
      const connection = settingsConnection(ctx, profile);
      const updating = Boolean(profile.node_id && ctx.updates?.gate(profile.node_id));
      const ops = configurationOperations(ctx);
      const pending = activeConfigOperation(ctx.db, profile.agent_id, ownerId);
      if (connection && pending) {
        void ops.serialized(profile.agent_id, () => ops.recover(profile.agent_id, ownerId)).catch(() => undefined);
      }

      const [catalogResult, rawRole] = await Promise.all([
        pending
          ? Promise.resolve<LiveCatalogOutcome>({ error: { code: 'operation_pending', message: 'A configuration update is still pending confirmation.' } })
          : this.readLiveCatalog(profile),
        this.readRoleBestEffort(profile),
      ]);

      const role =
        rawRole.status === 'unavailable' && rawRole.reason === 'role_unavailable' && catalogResult.memoryMode === 'legacy'
          ? ({ status: 'unavailable', reason: 'legacy_memory_mode' } as const)
          : rawRole;

      const latestPending = activeConfigOperation(ctx.db, profile.agent_id, ownerId);
      const mainRuntime = (profile.main_runtime ?? 'dsh') as MainAgentRuntime;
      const liveRuntimes = (catalogResult.capabilities?.worker_runtimes as import('@nano/product-contracts').WorkerRuntimeCatalogItem[] | undefined)
        ?? (connection && profile.node_id ? catalogReads(ctx).peekWorkerRuntimes(profile.node_id, connection) : undefined);
      const runtimeCatalogItem = liveRuntimes?.find(item => item.runtime === mainRuntime);
      const view = projectManagedAgent(profileResponse(profile, true, runtimeCatalogItem));
      const urls = buildUrls(ctx, ownerUserId, ownerId, profile);
      const lifecycleState = projectLifecycle(lifecycle(ctx.db, profile.agent_id));
      const nodeInfo = {
        node_id: profile.node_id,
        node_name: formatNodeName(nodeRow?.alias, nodeRow?.node_name, profile.node_id),
        online: Boolean(connection),
        updating,
        ...managedAgentPresence(ctx.db, profile.agent_id, nodeRow?.status),
      };

      if (catalogResult.capabilities && !latestPending) {
        return {
          agent: view,
          node: nodeInfo,
          lifecycle: lifecycleState,
          config_source: 'current',
          pending_operation: null,
          capabilities: catalogResult.capabilities,
          catalog_error: null,
          role,
          urls,
        };
      }

      const snapshot = readSettingsSnapshot(ctx, profile, 'configuration');
      const hasLastKnown = snapshot.source === 'last_known' && isRecord(snapshot.data);
      return {
        agent: view,
        node: nodeInfo,
        lifecycle: lifecycleState,
        config_source: hasLastKnown ? 'last_known' : 'saved_only',
        pending_operation: latestPending ? { operation_id: latestPending.operation_id, status: latestPending.status } : null,
        ...(hasLastKnown ? { last_known_summary: compactLastKnownSummary(snapshot.data as Row) } : {}),
        catalog_error: catalogResult.error ?? null,
        role,
        urls,
      };
    }

    if (args.action === 'get_role') {
      const profile = this.requireManagedProfile(targetAgentId, ownerId);
      const role = await this.executeRoleRpc(profile);
      return {
        agent_id: profile.agent_id,
        content: role.content,
        version: role.version,
        urls: { settings: buildUrls(ctx, ownerUserId, ownerId, profile).settings },
      };
    }

    if (args.action === 'update') {
      const expectedVersion = args.expected_profile_version;
      if (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion) || expectedVersion < 1) {
        fail(422, { code: 'invalid_profile_version', message: 'expected_profile_version must be a positive integer' });
      }
      const changes = parsePartialAgentChanges(args.changes);
      this.admitWrite();

      const ops = configurationOperations(ctx);
      return ops.serialized(targetAgentId, async () => {
        // Re-verify PA binding, lifecycle, and direct owner message inside the write queue.
        this.admitWrite();
        const profile = this.requireManagedProfile(targetAgentId, ownerId);
        if (!this.delegation?.approved && managementNeedsApproval(profile, changes)) requireOperation('agent.update');
        if (profile.work_mode === 'single_thread' && changes.execution_mode) fail(422,'invalid execution_mode');
        if (profile.work_mode === 'single_thread' && changes.worker_policy != null) {
          fail(422, { code: 'invalid_worker_policy', message: 'worker_policy is only supported for global Agents' });
        }

        const candidateFor = (p: AgentProfileRecord): ConfigurationCandidate => {
          const previous = fromProfile(p);
          const connection = settingsConnection(ctx, p);
          const cachedCatalog = connection && p.node_id
            ? catalogReads(ctx).peek({
                owner_id: ownerId,
                node_id: p.node_id,
                agent_id: p.agent_id,
                node_epoch: connection.node_epoch,
                connection,
                workspace_root: p.workspace_root,
                profile_version: p.profile_version,
              })
            : undefined;
          const workspaceToolNames = cachedCatalog
            ? allowlistOptions(cachedCatalog.capabilities.tools)
                .filter(tool => tool.source_group === 'workspace')
                .map(tool => String(tool.name))
            : [];

          const prevRuntime: MainAgentRuntime = previous.main_runtime ?? 'dsh';
          const candidate: ConfigurationCandidate = {
            ...previous,
            ...(changes.main_runtime && changes.main_runtime !== prevRuntime
              ? { main_runtime: changes.main_runtime, default_model:null, reasoning_effort:null } : {}),
            ...(changes.display_name !== undefined ? { display_name: changes.display_name } : {}),
            ...(changes.description !== undefined ? { description: changes.description } : {}),
            ...(Object.hasOwn(changes, 'default_model') ? { default_model: changes.default_model } : {}),
            ...(changes.model_fallbacks !== undefined ? { model_fallbacks: changes.model_fallbacks } : {}),
            ...(Object.hasOwn(changes, 'reasoning_effort') ? { reasoning_effort: changes.reasoning_effort } : {}),
            ...(Object.hasOwn(changes, 'approval_mode') ? { approval_mode: changes.approval_mode } : {}),
            ...(changes.collaboration_scope !== undefined ? { collaboration_scope: changes.collaboration_scope } : {}),
            ...(changes.skills !== undefined
              ? { skills: changes.skills, skills_selection_mode: 'explicit_denylist' as const }
              : {}),
            ...(changes.tool_allowlist !== undefined
              ? {
                  tool_allowlist: sanitizeStaticToolAllowlist(
                    changes.tool_allowlist,
                    p.work_mode,
                    'root',
                    workspaceToolNames,
                  ),
                }
              : {}),
            ...(changes.features !== undefined
              ? { features: { ...(previous.features ?? {}), ...changes.features } }
              : {}),
            ...(changes.execution_mode ? {execution_mode:changes.execution_mode} : {}),
            ...(Object.hasOwn(changes, 'worker_policy') ? { worker_policy: changes.worker_policy } : {}),
            ...(Object.hasOwn(changes, 'runtime_mode') ? { runtime_mode: changes.runtime_mode } : {}),
            ...(Object.hasOwn(changes, 'heartbeat')
              ? { heartbeat_json: changes.heartbeat === null ? null : JSON.stringify(changes.heartbeat) }
              : {}),
          };
          return normalizeMainRuntimeTransition(candidate, {
            personal:isPersonalAgent(ctx.db,p.agent_id),
            previousRuntime: prevRuntime, previousExecutionMode: previous.execution_mode,
            explicitFallbacks: changes.model_fallbacks !== undefined && changes.model_fallbacks.length > 0,
            explicitApprovalMode: Object.hasOwn(changes, 'approval_mode') && changes.approval_mode != null,
            explicitPluginManagement: changes.features?.plugin_management === true,
          });
        };

        const recovered = await ops.recoverEdit(targetAgentId, ownerId, expectedVersion, candidateFor);
        if (recovered) {
          const refreshed = readAgentProfile(ctx.db, targetAgentId, ownerId) ?? profile;
          return {
            status: 'updated',
            agent: projectManagedAgent(recovered),
            urls: buildUrls(ctx, ownerUserId, ownerId, refreshed),
          };
        }

        const current = this.requireManagedProfile(targetAgentId, ownerId);
        // Re-verify PA authorization after async recoverEdit before issuing a fresh write.
        this.admitWrite();
        if (expectedVersion !== current.profile_version) {
          fail(409, {
            code: 'profile_version_conflict',
            message: `The Agent configuration changed (current profile_version=${current.profile_version}). Reload it with action="get" before updating.`,
          });
        }
        requireSettingsNodeOnline(ctx, current);
        if (!this.delegation?.approved && managementNeedsApproval(current, changes)) requireOperation('agent.update');
        const candidate = candidateFor(current);
        if (candidate.main_runtime !== (current.main_runtime ?? 'dsh')) {
          const catalog = await readNodeCapabilitiesRaw(ctx, current.node_id!, ownerId);
          this.admitWrite();
          requireSettingsNodeOnline(ctx, current);
          const engine = requireMainRuntime(catalog, candidate.main_runtime, candidate.default_model);
          // An existing assistant's engine-only patch must replay with the same null model fingerprint.
          if (candidate.default_model || engine.default_model !== catalog.platform_default_model) {
            candidate.default_model = engine.default_model;
          }
        }
        const updated = await ops.update(current, candidate, ownerId, this.delegation?.operationId);
        const refreshed = readAgentProfile(ctx.db, targetAgentId, ownerId) ?? current;
        return {
          status: 'updated',
          agent: projectManagedAgent(updated),
          urls: buildUrls(ctx, ownerUserId, ownerId, refreshed),
        };
      });
    }

    if (args.action === 'restore_role' && this.delegation) {
      return configurationOperations(ctx).serialized(targetAgentId, async () => {
        this.admitWrite();
        const profile = this.requireManagedProfile(targetAgentId, ownerId);
        const restored = await this.executeRoleRpc(profile, undefined,
          { action: 'restore', binding_id: binding.binding_id, version: args.expected_role_version });
        return { status: 'updated', agent_id: targetAgentId, version: restored.version };
      });
    }

    if (args.action === 'update_role') {
      if (typeof args.content !== 'string') {
        fail(422, { code: 'invalid_role_content', message: 'content must be a string' });
      }
      if (args.content.length > ROLE_MAX_LENGTH) {
        fail(422, { code: 'role_too_long', message: 'The role agreement must fit within 2,000 characters.' });
      }
      if (args.expected_role_version !== null && typeof args.expected_role_version !== 'string') {
        fail(422, { code: 'invalid_role_version', message: 'expected_role_version must be a string or null' });
      }
      this.admitWrite();

      const ops = configurationOperations(ctx);
      return ops.serialized(targetAgentId, async () => {
        this.admitWrite();
        const profile = this.requireManagedProfile(targetAgentId, ownerId);
        const before = await this.executeRoleRpc(profile, undefined, { action: 'check' });
        this.admitWrite();
        const content: string = args.content;
        const version = args.expected_role_version;
        const canSave = before.recoverable && before.content && before.content.length <= ROLE_MAX_LENGTH
          && content.trim() && (content !== before.content || before.version !== version);
        if (before.version !== version && (!canSave || before.content !== content)) {
          fail(409, { code: 'role_conflict', message: 'The role agreement changed. Reload it before saving.' });
        }
        if (!this.delegation?.approved && (!content.trim() || (before.content && !canSave && !content.startsWith(before.content)))) {
          requireOperation(this.delegation?.self ? 'pa.update_role' : 'agent.update_role');
        }
        const saved = before.version === version && before.content === content ? { content, version, recoverable: false } : await this.executeRoleRpc(profile, { content, version }, canSave
          ? { action: 'save', binding_id: binding.binding_id, request_key: args.source_message_id }
          : undefined);
        return {
          status: 'updated',
          agent_id: profile.agent_id,
          content: saved.content,
          version: saved.version,
          ...(saved.recoverable ? { recoverable: true } : {}),
          urls: { settings: buildUrls(ctx, ownerUserId, ownerId, profile).settings },
        };
      });
    }

    if (args.action === 'set_enabled') {
      const retryStop = args.retry_stop === true;
      if (args.retry_stop !== undefined && typeof args.retry_stop !== 'boolean') {
        fail(422, { code: 'invalid_lifecycle_change', message: 'retry_stop must be a boolean' });
      }
      if (retryStop && args.enabled === true) {
        fail(422, { code: 'invalid_lifecycle_change', message: 'retry_stop cannot be combined with enabled=true' });
      }
      if (!retryStop) {
        if (typeof args.enabled !== 'boolean') {
          fail(422, { code: 'invalid_lifecycle_change', message: 'enabled must be a boolean' });
        }
        const expectedRev = args.expected_lifecycle_revision;
        if (typeof expectedRev !== 'number' || !Number.isInteger(expectedRev) || expectedRev < 1) {
          fail(422, { code: 'invalid_lifecycle_change', message: 'expected_lifecycle_revision must be a positive integer' });
        }
      }
      let requestId: string;
      if (args.lifecycle_request_id !== undefined) {
        if (typeof args.lifecycle_request_id !== 'string' || !args.lifecycle_request_id.trim() || args.lifecycle_request_id.length > 200) {
          fail(422, { code: 'request_id_required', message: 'request_id must be a non-empty string (<= 200 chars)' });
        }
        requestId = args.lifecycle_request_id.trim();
      } else {
        requestId = `pa-lifecycle:${randomUUID()}`;
      }
      this.admitWrite();

      const ops = configurationOperations(ctx);
      return ops.serialized(targetAgentId, async () => {
        this.admitWrite();
        const profile = this.requireManagedProfile(targetAgentId, ownerId);
        const before = lifecycle(ctx.db, targetAgentId);
        const prior = one(
          ctx.db,
          'SELECT * FROM agent_lifecycle_requests WHERE agent_id=? AND request_id=?',
          targetAgentId,
          requestId,
        );
        if (retryStop && !prior && (before.desired !== 'disabled' || before.observed !== 'stop_unconfirmed')) {
          fail(409, {
            code: 'retry_stop_not_applicable',
            message: 'retry_stop is only allowed when the Agent is disabled with stop_unconfirmed.',
          });
        }
        const saved = new AgentLifecycles(ctx).change(
          targetAgentId,
          ownerUserId,
          {
            request_id: requestId,
            ...(retryStop
              ? {}
              : {
                  enabled: args.enabled as boolean,
                  expected_revision: args.expected_lifecycle_revision as number,
                }),
          },
          retryStop,
        );
        const targetDesired = args.enabled === true ? 'enabled' : 'disabled';
        const status: 'applied' | 'pending_confirmation' | 'unchanged' =
          !retryStop
          && !prior
          && before.desired === targetDesired
          && before.observed === targetDesired
          && before.applied_revision === before.revision
            ? 'unchanged'
            : saved.applied_revision === saved.revision && saved.observed === saved.desired
              ? 'applied'
              : 'pending_confirmation';
        return {
          status,
          agent_id: profile.agent_id,
          request_id: requestId,
          lifecycle: projectLifecycle(saved),
          urls: buildUrls(ctx, ownerUserId, ownerId, profile),
        };
      });
    }

    if (args.action === 'reconnect') {
      if (args.force_unverified !== undefined && typeof args.force_unverified !== 'boolean') {
        fail(422, { code: 'invalid_reconnect_request', message: 'force_unverified must be a boolean' });
      }
      const forceUnverified = args.force_unverified === true;
      this.admitWrite();

      const ops = configurationOperations(ctx);
      return ops.serialized(targetAgentId, async () => {
        this.admitWrite();
        const initialProfile = this.requireManagedProfile(targetAgentId, ownerId);
        if (activeConfigOperation(ctx.db, targetAgentId, ownerId)) {
          try {
            await ops.recover(targetAgentId, ownerId);
          } catch {
            // Re-check persisted state below so unresolved operations fail cleanly.
          }
          if (activeConfigOperation(ctx.db, targetAgentId, ownerId)) {
            fail(409, {
              code: 'config_operation_pending',
              message: 'A configuration update is still pending confirmation on this Agent.',
            });
          }
        }
        const current = this.requireManagedProfile(targetAgentId, ownerId);
        const mainRuntime = (current.main_runtime ?? 'dsh') as MainAgentRuntime;
        const urls = buildUrls(ctx, ownerUserId, ownerId, current);
        const state = lifecycle(ctx.db, targetAgentId);
        if (current.work_mode !== 'global') {
          fail(409, {
            code: 'single_thread_reconnect_unsupported',
            message: 'Only global Agents support main runtime reconnect.',
          });
        }
        if (state.desired !== 'enabled' || current.is_stale) {
          fail(409, {
            code: 'agent_unavailable',
            message: 'The Agent must be enabled before reconnecting its main runtime.',
          });
        }
        if (current.node_id && ctx.updates?.gate(current.node_id)) {
          fail(409, {
            code: 'node_updating',
            message: 'Computer is updating; try again when it reconnects.',
          });
        }
        requireSettingsNodeOnline(ctx, current);
        if (initialProfile.node_id !== current.node_id) {
          fail(409, { code: 'agent_unavailable', message: 'Agent host changed while preparing reconnect.' });
        }

        const verify = await ctx.gateway.request(current.node_id!, 'node.runtime.verify', {
          action: 'verify',
          verification_id: randomUUID(),
          main_runtime: mainRuntime,
          default_model: current.default_model ?? null,
          reasoning_effort: current.reasoning_effort ?? null,
        });
        if (!verify) {
          fail(409, { code: 'agent_node_offline', message: 'The Agent computer is offline. Reconnect it before making changes.' });
        }
        this.admitWrite();
        const clearAttempt = () => ctx.db.prepare('DELETE FROM pa_reconnect_attempts WHERE binding_id=? AND agent_id=?')
          .run(binding.binding_id, targetAgentId);
        if (verify.status === 'failed') {
          clearAttempt();
          const code = verify.code ?? 'connection_failed';
          return {
            status: 'verification_failed',
            agent_id: current.agent_id,
            main_runtime: mainRuntime,
            verification_code: code,
            message: `Runtime verification failed (${code}). Fix the model/CLI login or network issue before reconnecting.`,
            can_force: false,
            urls,
          };
        }
        let forced = false;
        if (verify.status === 'timeout' || verify.status === 'unsupported') {
          const verificationCode: 'timeout' | 'unsupported' =
            verify.status === 'unsupported' ? 'unsupported' : 'timeout';
          if (!forceUnverified) {
            ctx.db.prepare(`INSERT OR REPLACE INTO pa_reconnect_attempts
              (binding_id,agent_id,source_id,profile_version,node_id,verification_code,created_at) VALUES (?,?,?,?,?,?,?)`)
              .run(binding.binding_id, targetAgentId, args.source_message_id, current.profile_version, current.node_id, verificationCode, now());
            return {
              status: 'verification_uncertain',
              agent_id: current.agent_id,
              main_runtime: mainRuntime,
              verification_code: verificationCode,
              message:
                verificationCode === 'timeout'
                  ? "Runtime verification timed out; the engine was not reconnected. If the owner explicitly approves retrying without verification, request agent.reconnect via crewden using the owner's new confirmation source_message_id for a private approval card."
                  : "This runtime does not support automatic verification; the engine was not reconnected. If the owner explicitly approves retrying without verification, request agent.reconnect via crewden using the owner's new confirmation source_message_id for a private approval card.",
              can_force: true,
              urls,
            };
          }
          if (!this.delegation?.approved) requireOperation('agent.reconnect');
          reconnectAttempt(this.pa, binding, current, args.source_message_id);
          forced = true;
        } else if (verify.status !== 'verified') {
          return {
            status: 'failed',
            agent_id: current.agent_id,
            main_runtime: mainRuntime,
            code: verify.code ?? 'verification_cancelled',
            message: 'Runtime verification did not complete.',
            urls,
          };
        }
        if (!verify.ticket) {
          return {
            status: 'failed',
            agent_id: current.agent_id,
            main_runtime: mainRuntime,
            code: 'verification_ticket_missing',
            message: 'Node did not return a runtime verification ticket.',
            urls,
          };
        }

        clearAttempt();
        // Re-verify PA binding, lifecycle, and node readiness before executing the live reconnect.
        this.admitWrite();
        const latestProfile = this.requireManagedProfile(targetAgentId, ownerId);
        const latestState = lifecycle(ctx.db, targetAgentId);
        if (latestProfile.work_mode !== 'global' || latestState.desired !== 'enabled' || latestProfile.is_stale) {
          return {
            status: 'failed',
            agent_id: latestProfile.agent_id,
            main_runtime: (latestProfile.main_runtime ?? 'dsh') as MainAgentRuntime,
            code: 'agent_unavailable',
            message: 'The Agent is no longer enabled or available for reconnect.',
            urls,
          };
        }
        if (latestProfile.node_id && ctx.updates?.gate(latestProfile.node_id)) {
          fail(409, {
            code: 'node_updating',
            message: 'Computer is updating; try again when it reconnects.',
          });
        }
        requireSettingsNodeOnline(ctx, latestProfile);

        const reconnect = await ctx.gateway.request(latestProfile.node_id!, 'agent.runtime.reconnect', {
          agent_id: latestProfile.agent_id,
          lifecycle_revision: latestState.revision,
          runtime_verification: {
            ticket: verify.ticket,
            ...(forced ? { allow_unverified: true } : {}),
          },
        });
        if (!reconnect) {
          fail(409, { code: 'agent_node_offline', message: 'The Agent computer is offline. Reconnect it before making changes.' });
        }
        if (reconnect.ok) {
          return {
            status: 'reconnected',
            agent_id: latestProfile.agent_id,
            main_runtime: (latestProfile.main_runtime ?? 'dsh') as MainAgentRuntime,
            verification: forced ? 'forced_unverified' : 'verified',
            urls,
          };
        }
        if (reconnect.message === 'agent_busy') {
          return {
            status: 'busy',
            agent_id: latestProfile.agent_id,
            main_runtime: (latestProfile.main_runtime ?? 'dsh') as MainAgentRuntime,
            code: 'agent_busy',
            message: 'The Agent is currently busy. Wait for it to finish or stop it before reconnecting.',
            urls,
          };
        }
        const failCode = reconnect.message || 'reconnect_failed';
        return {
          status: 'failed',
          agent_id: latestProfile.agent_id,
          main_runtime: (latestProfile.main_runtime ?? 'dsh') as MainAgentRuntime,
          code: failCode,
          message:
            failCode === 'runtime_verification_expired'
              ? 'Runtime verification expired before reconnect completed. Retry the reconnect.'
              : failCode === 'agent_unavailable'
                ? 'The Agent is unavailable for reconnect.'
                : failCode === 'recovery_failed'
                  ? 'Runtime reconnect recovery failed on the computer.'
                  : `Runtime reconnect failed (${failCode}).`,
          urls,
        };
      });
    }

    fail(422, 'invalid_management_action');
  }
}
