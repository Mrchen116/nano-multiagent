import {storeSignatureChoice} from './agent-signatures.js';
import type {AgentProfileSummary, ChatMessage} from '@nano/product-contracts';
import { applyCollaborationScopeTransitionInTx, type ScopeTransitionEffects } from './collaboration.js';
import { captureTaskContextAccess } from './task-context-access.js';
import { sortedJsonUtf8 } from '@nano/product-contracts/serialization';
import {createHash, randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {canonicalAgentConfiguration, defaultModeForBuiltinRuntime, inferRuntimeModeRiskTier, isAbsoluteWorkspacePath, normalizeAgentWorkerPolicy, normalizeSkillDenylist, normalizeWorkspacePathForMatch, parseAgentConfigurationFields, resolveRuntimeModeOption, type AgentConfigurationFields, type AgentWorkerPolicy, type ConfigurationResult, type MainAgentRuntime, type RuntimeModeRiskTier, type WorkerRuntimeCatalogItem} from '@nano/product-contracts';
import { clearNonBlockingFailedDeletion, hasBlockingAgentDeletion } from './agent-deletion-guard.js';
import {cliNativeSatisfiedTools, definitionsForRole, effectiveFeatures, filterToolsForMainRuntime, normalizeLegacyScheduleTools, pluginInspectTools, validateCapabilities} from '@nano/product-contracts/capabilities';
import {chatId, fail, now, transaction} from './context.js';
import {defaultSpace, accountEnabled, canAccessSpace, isPersonalAgent, ownerAccount} from './identity.js';
import {activeTaskCount, withdrawsTask} from './task-graphs.js';
import type {ConfigurationRequest} from '@nano/product-contracts/node-rpc';
import {decodeNodeResult} from './node-rpc-values.js';
import {requestConfiguration} from './node-rpc-request.js';
import {readAgentProfile, activeConfigOperation, readConfigOperation, configurationPersonalBinding,
  type AgentProfileRecord, type ConfigOperationRecord} from './configuration-records.js';
import {storedConfigurationCandidate, type ConfigurationCandidate} from './configuration-input.js';

export interface AgentConfigUpdatedEvent {
  ownerId: string;
  agentId: string;
  displayName?: string;
  profileVersion?: number;
  operationId: string;
  status: 'committed' | 'rejected';
  changedKeys?: string[];
  mainRuntime?: MainAgentRuntime;
  runtimeMode?: string | null;
  effectiveRuntimeMode?: string | null;
  effectiveRuntimeModeLabel?: string | null;
  effectiveRuntimeModeRisk?: RuntimeModeRiskTier | null;
  modeApplyTiming?: 'immediate' | 'next_turn';
  errorCode?: string;
  message?: string;
}

export interface PermissionModeNoticeEvent {
  ownerId: string;
  agentId: string;
  agentDisplayName: string;
  runtime: MainAgentRuntime;
  runtimeDisplayName?: string;
  previousRuntimeMode: string | null;
  previousRuntimeModeLabel: string | null;
  runtimeMode: string | null;
  runtimeModeLabel: string | null;
  runtimeModeRisk: RuntimeModeRiskTier | null;
  modeApplyTiming?: 'immediate' | 'next_turn';
}

export interface ConfigurationDependencies {
  db: DatabaseSync;
  request: ConfigurationRequest;
  readLiveConfig?(nodeId: string, agentId: string): Promise<AgentConfigurationFields | null>;
  deliverLifecycle(agentId: string): void;
  observeCommitted?(agentId:string, created:boolean,at:string):void;
  captureContacts?(agentId: string): () => void;
  captureDynamicGroupTitles?(agentId: string): () => void;
  queueTaskNotice?(message:ChatMessage): void;
  publishScopeTransition?(agentId: string, operationId: string, effects: ScopeTransitionEffects): void;
  publishConfigUpdated?(event: AgentConfigUpdatedEvent): void;
  publishPermissionModeNotice?(event: PermissionModeNoticeEvent): void;
  resolveRuntimeCatalogItem?(nodeId: string | null, runtime: MainAgentRuntime): WorkerRuntimeCatalogItem | undefined;
}
export const optionalText = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
export const stringList = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim()) : [];
// Candidate receipts historically escape DEL as well as non-ASCII characters.
const serializeCandidateJson = (v: unknown) =>
  sortedJsonUtf8(v).replace(
    /[\u007f-\uffff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
export function requireDenylistMode(mode: string | null | undefined, context: string): 'explicit_denylist' {
  if (mode !== 'explicit_denylist') {
    throw new Error(`Unmigrated skills_selection_mode (${String(mode)}) on ${context}; run refactor-881 one-time migration`);
  }
  return 'explicit_denylist';
}
export function selection(mode: string | null | undefined, skills: string[] | null): 'explicit_denylist' {
  if (mode != null && mode !== 'explicit_denylist') {
    throw new Error('Invalid skills_selection_mode');
  }
  if (mode == null && Array.isArray(skills) && skills.length > 0) {
    throw new Error('Invalid skills_selection_mode');
  }
  return 'explicit_denylist';
}
function heartbeat(v: unknown): string | null {
  if (typeof v !== "string" || !v.trim()) return null;
  try {
    return serializeCandidateJson(JSON.parse(v));
  } catch {
    return v.trim();
  }
}
export const gatewayKeys: (keyof AgentConfigurationFields)[] = [
  "agent_id",
  "main_runtime",
  "runtime_mode",
  "display_name",
  "skills",
  "skills_selection_mode",
  "tool_allowlist",
  "collaboration_scope",
  "default_model",
  "model_fallbacks",
  "reasoning_effort",
  "approval_mode",
  "work_mode",
  "execution_mode",
  "worker_policy",
  "workspace_root",
  "features",
  "heartbeat_json",
];
/** Copy a present public field while retaining key/value correlation and omission. */
export function copyConfigurationField<K extends keyof AgentConfigurationFields>(target: AgentConfigurationFields, source: AgentConfigurationFields, key: K): void {
  if (key in source) target[key] = source[key];
}
export function gatewayCandidate(c: AgentConfigurationFields): AgentConfigurationFields & {agent_id: string} {
  const mainRuntime: MainAgentRuntime = c.main_runtime ?? "dsh";
  const p: AgentConfigurationFields & {agent_id: string} = {
    agent_id: optionalText(c.agent_id) ?? "",
    main_runtime: mainRuntime,
    runtime_mode: optionalText(c.runtime_mode),
    display_name: optionalText(c.display_name) ?? c.agent_id,
    tool_allowlist: normalizeLegacyScheduleTools(stringList(c.tool_allowlist)),
    collaboration_scope: c.collaboration_scope ?? "team",
    default_model: optionalText(c.default_model),
    model_fallbacks: stringList(c.model_fallbacks),
    reasoning_effort: optionalText(c.reasoning_effort),
    approval_mode: c.approval_mode ?? null,
    // Normalization shared with candidate fingerprints: a candidate without a
    // mode is a pre-existing record, so keep hashes comparable across upgrades.
    work_mode: c.work_mode || "single_thread",
    ...(c.work_mode === 'global' ? { execution_mode: c.execution_mode ?? 'super' } : {}),
    worker_policy: normalizeAgentWorkerPolicy(c.worker_policy),
    workspace_root: optionalText(c.workspace_root),
    features: Object.fromEntries(
      Object.entries(c.features ?? {}).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean" && !["memory_curation", "skill_creation"].includes(entry[0])),
    ),
    heartbeat_json: heartbeat(c.heartbeat_json),
  };
  if (c.personal_agent) p.personal_agent = c.personal_agent;
  if ("skills" in c) p.skills = Array.isArray(c.skills) ? stringList(c.skills) : null;
  if ("skills" in c || "skills_selection_mode" in c)
    p.skills_selection_mode = Array.isArray(p.skills)
      ? selection(c.skills_selection_mode ?? null, p.skills)
      : (c.skills_selection_mode == null ? null : selection(c.skills_selection_mode, null));
  if ("confirm_existing_workspace" in c)
    p.confirm_existing_workspace = c.confirm_existing_workspace === true;
  if (p.skills) p.skills = normalizeSkillDenylist(p.skills);
  return p;
}
export function candidateFingerprint(c: AgentConfigurationFields): string {
  const p = gatewayCandidate(c);
  if (p.heartbeat_json === "{}") p.heartbeat_json = null;
  // Default 'dsh' main_runtime, null approval_mode, and null worker_policy are omitted to keep legacy receipts compatible.
  const keys = gatewayKeys.filter(
    k =>
      (k !== "main_runtime" || (p.main_runtime ?? "dsh") !== "dsh") &&
      (k !== "runtime_mode" || p.runtime_mode !== null) &&
      (k !== "approval_mode" || p.approval_mode !== null) &&
      (k !== "execution_mode" || p.execution_mode === 'native') &&
      (k !== "worker_policy" || p.worker_policy !== null),
  );
  if(p.personal_agent) keys.push("personal_agent");
  return createHash("sha256")
    .update(serializeCandidateJson(Object.fromEntries(keys.map((k) => [k, p[k] ?? null]))))
    .digest("hex");
}
/**
 * Validate explicit DSH-only fields against `targetRuntime` and auto-normalize inherited DSH fields
 * when transitioning an Agent between `dsh` and an external CLI / custom ACP runtime.
 */
export function normalizeMainRuntimeTransition(
  candidate: ConfigurationCandidate,
  options: {
    previousRuntime: MainAgentRuntime;
    /** Derived from the persisted PA binding, before the request is assembled for the node. */
    personal?:boolean;
    previousExecutionMode?: 'native' | 'super';
    explicitFallbacks?: boolean;
    explicitApprovalMode?: boolean;
    explicitPluginManagement?: boolean;
  },
): ConfigurationCandidate {
  const target: MainAgentRuntime = candidate.main_runtime ?? 'dsh';
  const runtimeSwitched = options.previousRuntime !== target;
  if (target === 'dsh') {
    if (runtimeSwitched) {
      const enablePluginManagement =
        !options.explicitPluginManagement && candidate.features?.plugin_management === undefined;
      const nextFeatures = enablePluginManagement
        ? { ...(candidate.features ?? {}), plugin_management: true }
        : { ...(candidate.features ?? {}) };
      const restoredTools = new Set<string>(Array.isArray(candidate.tool_allowlist) ? candidate.tool_allowlist : []);
      for (const tool of cliNativeSatisfiedTools) restoredTools.add(tool);
      if (nextFeatures.plugin_management !== false) {
        restoredTools.add('plugin_manager');
        for (const tool of pluginInspectTools) restoredTools.add(tool);
      }
      return {
        ...candidate,
        main_runtime: 'dsh',
        runtime_mode: null,
        approval_mode: null,
        features: nextFeatures,
        tool_allowlist: [...restoredTools],
      };
    }
    return { ...candidate, main_runtime: 'dsh' };
  }
  // Reject explicit DSH-only settings submitted for an external CLI main agent.
  if (options.explicitFallbacks && Array.isArray(candidate.model_fallbacks) && candidate.model_fallbacks.length > 0) {
    fail(422, { code: 'unsupported_for_main_runtime', message: `model_fallbacks is not supported for main_runtime "${target}".` });
  }
  if (options.explicitApprovalMode && candidate.approval_mode != null) {
    fail(422, { code: 'unsupported_for_main_runtime', message: `approval_mode is not supported for main_runtime "${target}".` });
  }
  if (options.explicitPluginManagement && candidate.features?.plugin_management === true) {
    fail(422, { code: 'unsupported_for_main_runtime', message: `plugin_management is not supported for main_runtime "${target}".` });
  }

  // Only the user may replace a restricted policy with dynamic inheritance.
  const nextWorkerPolicy = candidate.worker_policy ?? null;
  if (candidate.execution_mode !== 'native' && nextWorkerPolicy?.allowed_runtimes.includes('dsh')) {
    fail(422, { code: 'invalid_worker_policy', message: 'Choose an available background engine before switching. A CLI main engine cannot use DSH Workers.' });
  }
  const nextFeatures = { ...(candidate.features ?? {}) };
  delete nextFeatures.plugin_management;
  const nextTools = Array.isArray(candidate.tool_allowlist)
    ? filterToolsForMainRuntime(candidate.tool_allowlist, target, options.personal || candidate.personal_agent ? 'personal' : 'root')
    : [];
  return {
    ...candidate,
    main_runtime: target,
    ...(runtimeSwitched ? { runtime_mode: null } : {}),
    model_fallbacks: [],
    approval_mode: null,
    worker_policy: nextWorkerPolicy,
    features: nextFeatures,
    tool_allowlist: nextTools,
  };
}

/** Resolve effective runtime permission mode, display label, and risk tier for an Agent profile. */
export function resolveEffectiveRuntimeModeMeta(
  mainRuntime: MainAgentRuntime,
  runtimeMode: string | null | undefined,
  approvalMode: string | null | undefined,
  catalogItem?: Pick<WorkerRuntimeCatalogItem, 'available_modes' | 'default_mode'>,
): {
  effective_runtime_mode: string | null;
  effective_runtime_mode_label: string | null;
  effective_runtime_mode_risk: RuntimeModeRiskTier | null;
} {
  const explicit = optionalText(runtimeMode);
  if (explicit) {
    const opt = resolveRuntimeModeOption(mainRuntime, explicit, catalogItem?.available_modes);
    return {
      effective_runtime_mode: explicit,
      effective_runtime_mode_label: opt?.name ?? explicit,
      effective_runtime_mode_risk: opt?.risk_tier ?? inferRuntimeModeRiskTier(explicit),
    };
  }
  if (mainRuntime === 'dsh') {
    if (approvalMode === 'cc') {
      return {
        effective_runtime_mode: 'cc',
        effective_runtime_mode_label: '跟随节点配置（历史兼容）',
        effective_runtime_mode_risk: 'balanced',
      };
    }
    const inherited = optionalText(catalogItem?.default_mode) ?? 'smart';
    const opt = resolveRuntimeModeOption('dsh', inherited, catalogItem?.available_modes);
    return {
      effective_runtime_mode: inherited,
      effective_runtime_mode_label: opt?.name ?? inherited,
      effective_runtime_mode_risk: opt?.risk_tier ?? inferRuntimeModeRiskTier(inherited),
    };
  }
  const inherited = optionalText(catalogItem?.default_mode) ?? defaultModeForBuiltinRuntime(mainRuntime);
  if (!inherited) {
    return {
      effective_runtime_mode: null,
      effective_runtime_mode_label: null,
      effective_runtime_mode_risk: null,
    };
  }
  const opt = resolveRuntimeModeOption(mainRuntime, inherited, catalogItem?.available_modes);
  return {
    effective_runtime_mode: inherited,
    effective_runtime_mode_label: opt?.name ?? inherited,
    effective_runtime_mode_risk: opt?.risk_tier ?? inferRuntimeModeRiskTier(inherited),
  };
}
type ProfileFields = Pick<AgentProfileSummary, "agent_id" | "owner_id" | "display_name" | "description" |
  "profile_version" | "default_model" | "workspace_root" | "workspace_is_default">;
export interface AgentProfileView extends Omit<ConfigurationCandidate, 'initial_role' | keyof ProfileFields>, ProfileFields {
  space_id: string;
  node_id: string | null;
  main_runtime: MainAgentRuntime;
  runtime_mode: string | null;
  effective_runtime_mode: string | null;
  effective_runtime_mode_label: string | null;
  effective_runtime_mode_risk: RuntimeModeRiskTier | null;
  mode_apply_timing?: 'immediate' | 'next_turn';
  collaboration_scope: import('@nano/product-contracts').CollaborationScope;
  reasoning_effort: string | null;
  approval_mode: 'cc' | 'codex' | null;
  work_mode: string;
  execution_mode?: 'native' | 'super';
  worker_policy: AgentWorkerPolicy | null;
  updated_at: string;
  heartbeat_json: string | null;
  skills: string[] | null;
  skills_selection_mode: 'explicit_denylist';
  tool_allowlist: string[];
  model_fallbacks: string[];
  features: Record<string, boolean>;
}
function storedStrings(json: string): string[] {
  const value: unknown = JSON.parse(json);
  if (!Array.isArray(value) || !value.every((item): item is string => typeof item === 'string')) throw new Error('Invalid stored configuration list');
  return value;
}
function storedFeatures(json: string): Record<string, boolean> {
  const fields = parseAgentConfigurationFields({features: JSON.parse(json)});
  return Object.fromEntries(Object.entries(fields.features!).filter(([key]) => !['memory_curation','skill_creation'].includes(key)));
}
/** Project public fields once; callers never expose the SQLite JSON columns. */
export function profileResponse(
  p: AgentProfileRecord,
  _mirror = false,
  catalogItem?: Pick<WorkerRuntimeCatalogItem, 'available_modes' | 'default_mode'>,
): AgentProfileView {
  const rawSkills: unknown = JSON.parse(p.skills_json);
  const skills = rawSkills === null ? null : storedStrings(p.skills_json);
  const skillMode = requireDenylistMode(p.skills_selection_mode, `agent_profiles(${p.agent_id})`);
  const mainRuntime = (p.main_runtime ?? 'dsh') as MainAgentRuntime;
  const runtimeMode = optionalText(p.runtime_mode);
  const effectiveMeta = resolveEffectiveRuntimeModeMeta(mainRuntime, runtimeMode, p.approval_mode, catalogItem);
  return {
    agent_id:p.agent_id, owner_id:p.owner_id, space_id:p.space_id, node_id:p.node_id,
    main_runtime: mainRuntime,
    runtime_mode: runtimeMode,
    ...effectiveMeta,
    ...(p.avatar_variant == null ? {} : {avatar_variant:p.avatar_variant}),
    display_name:p.display_name, description:p.description, collaboration_scope:p.collaboration_scope,
    default_model:p.default_model, reasoning_effort:p.reasoning_effort, approval_mode:p.approval_mode,
    ...(p.work_mode === 'global' ? {execution_mode:p.execution_mode ?? 'super'} : {}),
    work_mode:p.work_mode, worker_policy:p.worker_policy_json ? normalizeAgentWorkerPolicy(JSON.parse(p.worker_policy_json)) : null, workspace_root:p.workspace_root, profile_version:p.profile_version,
    updated_at:p.updated_at, heartbeat_json:p.heartbeat_json,
    skills:skills ? normalizeSkillDenylist(skills) : null, skills_selection_mode:skillMode,
    tool_allowlist:normalizeLegacyScheduleTools(storedStrings(p.tool_allowlist_json)), model_fallbacks:storedStrings(p.model_fallbacks_json),
    features:storedFeatures(p.features_json),
    workspace_is_default:p.workspace_is_default == null ? null : !!p.workspace_is_default,
  };
}
/** Reconstruct the existing complete candidate without carrying display freshness into intent. */
export function fromProfile(p: AgentProfileRecord): Omit<AgentProfileView, 'node_id' | 'workspace_is_default' | 'profile_version' | 'updated_at' | 'effective_runtime_mode' | 'effective_runtime_mode_label' | 'effective_runtime_mode_risk' | 'mode_apply_timing'> {
  const {node_id,workspace_is_default,profile_version,updated_at,effective_runtime_mode,effective_runtime_mode_label,effective_runtime_mode_risk,mode_apply_timing,...candidate} = profileResponse(p, true);
  candidate.heartbeat_json = heartbeat(candidate.heartbeat_json);
  return candidate;
}

export interface NodeConvergenceResult {
  changed: boolean;
  profile: AgentProfileRecord;
  scopeEffects?: ScopeTransitionEffects;
}

function syncMirroredIdentityAndTitleProjectionsInTx(
  db: DatabaseSync,
  params: {
    agentId: string;
    ownerId: string;
    previousDisplayName?: string | null;
    nextDisplayName: string;
    collaborationScope: string;
    syncDisplayName: boolean;
    syncScope: boolean;
  },
): void {
  const { agentId, ownerId, previousDisplayName, nextDisplayName, collaborationScope, syncDisplayName, syncScope } = params;
  if (syncDisplayName) {
    db.prepare('UPDATE users SET display_name=? WHERE username=?').run(nextDisplayName, `agent:${agentId}`);
    db.prepare('UPDATE personal_agent_bindings SET display_name=? WHERE agent_id=? AND owner_id=?').run(nextDisplayName, agentId, ownerId);
    db.prepare('UPDATE conversations SET title=? WHERE title_is_custom=0 AND id IN (SELECT conversation_id FROM personal_agent_bindings WHERE agent_id=? AND owner_id=?)').run(nextDisplayName, agentId, ownerId);
    for (const prevName of new Set([agentId, previousDisplayName].filter((v): v is string => typeof v === 'string' && v.length > 0 && v !== nextDisplayName))) {
      const oldLead = `${prevName} · `;
      for (const row of db.prepare('SELECT id, title FROM conversations WHERE title_is_custom=0 AND external_source IS NOT NULL AND config_agent_id=? AND owner_id=?').all(agentId, ownerId) as { id: string; title: string }[]) {
        if (typeof row.title === 'string' && row.title.startsWith(oldLead)) {
          db.prepare('UPDATE conversations SET title=? WHERE id=?').run(`${nextDisplayName} · ${row.title.slice(oldLead.length)}`, row.id);
        }
      }
    }
  }
  if (syncScope) {
    const paScope = collaborationScope === 'owner_only' ? 'owner_only' : 'team';
    db.prepare('INSERT OR REPLACE INTO pa_binding_scopes(binding_id,collaboration_scope) SELECT binding_id,? FROM personal_agent_bindings WHERE agent_id=? AND owner_id=?').run(paScope, agentId, ownerId);
  }
}

/** Converge IM's agent_profiles mirror toward the node's authoritative local configuration.
 *
 * Args:
 *   db: Center business database.
 *   profile: Existing durable agent profile row in IM.
 *   incoming: Authoritative non-secret configuration fields reported by the owning node.
 *   options: Transaction nesting and collaboration-scope notification hooks.
 * Returns:
 *   Convergence outcome carrying the latest durable profile and any collaboration-scope
 *   transition effects when the canonical fingerprint actually changed.
 * Notes:
 *   Never overwrites an active config operation (`pending`, `gateway_applied`, `compensating`),
 *   a `registration_seed` create in flight, a deleting agent, immutable `work_mode`, or
 *   IM-owned authority fields (`owner_id`, `space_id`, `node_id`, `description`, `avatar_variant`,
 *   `workspace_is_default`, `personal_agent_bindings`). Omitted keys in `incoming` retain
 *   existing mirrored values.
 */
export function convergeAgentProfileFromNode(
  db: DatabaseSync,
  profile: AgentProfileRecord,
  incoming: Record<string, unknown>,
  options?: {
    inTransaction?: boolean;
    queueTaskNotice?: (message: ChatMessage) => void;
  },
): NodeConvergenceResult {
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
    return { changed: false, profile };
  }
  if (typeof incoming.agent_id === 'string' && incoming.agent_id.trim() && incoming.agent_id.trim() !== profile.agent_id) {
    return { changed: false, profile };
  }
  const hasBlockingState = (target: AgentProfileRecord): boolean => {
    if (target.registration_seed || target.pending_create_operation_id != null) return true;
    if (
      db.prepare("SELECT 1 FROM agent_config_operations WHERE agent_id=? AND status IN ('pending','gateway_applied','compensating') LIMIT 1").get(target.agent_id)
    ) {
      return true;
    }
    if (hasBlockingAgentDeletion(db, target.agent_id)) {
      return true;
    }
    return false;
  };
  if (hasBlockingState(profile)) return { changed: false, profile };

  const previous = fromProfile(profile);
  const merged: Record<string, unknown> = { ...previous };
  for (const key of gatewayKeys) {
    if (key === 'agent_id' || key === 'work_mode') continue;
    if (!(key in incoming) || incoming[key] === undefined) continue;
    if (key === 'workspace_root') {
      const ws = optionalText(incoming.workspace_root);
      if (ws) merged.workspace_root = ws;
      continue;
    }
    if (key === 'display_name') {
      const name = optionalText(incoming.display_name);
      if (name) merged.display_name = name;
      continue;
    }
    if (key === 'execution_mode') {
      if (profile.work_mode === 'global' && (incoming.execution_mode === 'native' || incoming.execution_mode === 'super')) {
        merged.execution_mode = incoming.execution_mode;
      }
      continue;
    }
    if (key === 'worker_policy') {
      if (profile.work_mode === 'global') merged.worker_policy = incoming.worker_policy;
      continue;
    }
    if (key === 'collaboration_scope') {
      if (isPersonalAgent(db, profile.agent_id) && incoming.collaboration_scope === 'project') continue;
      merged.collaboration_scope = incoming.collaboration_scope;
      continue;
    }
    merged[key] = incoming[key];
  }

  let converged: ReturnType<typeof canonicalAgentConfiguration>;
  try {
    converged = canonicalAgentConfiguration({
      ...merged,
      agent_id: profile.agent_id,
      work_mode: profile.work_mode,
    });
  } catch {
    return { changed: false, profile };
  }

  if (candidateFingerprint(previous) === candidateFingerprint(converged)) {
    return { changed: false, profile };
  }

  let scopeEffects: ScopeTransitionEffects | undefined;
  let updated = false;
  const applyUpdate = () => {
    const fresh = readAgentProfile(db, profile.agent_id);
    if (!fresh || fresh.profile_version !== profile.profile_version || hasBlockingState(fresh)) return;
    const scopeChanged = (fresh.collaboration_scope ?? 'team') !== converged.collaboration_scope;
    const beforeTaskAccess = scopeChanged ? captureTaskContextAccess(db, { agentIds: [profile.agent_id] }) : undefined;
    const result = db
      .prepare(
        'UPDATE agent_profiles SET display_name=?,skills_json=?,skills_selection_mode=?,tool_allowlist_json=?,collaboration_scope=?,default_model=?,model_fallbacks_json=?,reasoning_effort=?,approval_mode=?,workspace_root=?,features_json=?,heartbeat_json=?,worker_policy_json=?,main_runtime=?,runtime_mode=?,execution_mode=?,profile_version=profile_version+1,updated_at=? WHERE agent_id=? AND profile_version=?',
      )
      .run(
        converged.display_name || profile.agent_id,
        JSON.stringify(converged.skills ?? []),
        converged.skills_selection_mode ?? 'explicit_denylist',
        JSON.stringify(converged.tool_allowlist),
        converged.collaboration_scope,
        converged.default_model,
        JSON.stringify(converged.model_fallbacks),
        converged.reasoning_effort,
        converged.approval_mode,
        converged.workspace_root,
        JSON.stringify(converged.features),
        converged.heartbeat_json,
        converged.worker_policy ? JSON.stringify(converged.worker_policy) : null,
        converged.main_runtime,
        converged.runtime_mode ?? null,
        converged.execution_mode ?? 'super',
        now(),
        profile.agent_id,
        fresh.profile_version,
      );
    if (!result.changes) return;
    updated = true;
    const nextDisplayName = converged.display_name || profile.agent_id;
    syncMirroredIdentityAndTitleProjectionsInTx(db, {
      agentId: profile.agent_id,
      ownerId: fresh.owner_id,
      previousDisplayName: fresh.display_name,
      nextDisplayName,
      collaborationScope: converged.collaboration_scope,
      syncDisplayName: nextDisplayName !== fresh.display_name,
      syncScope: scopeChanged,
    });
    if (scopeChanged) {
      const actorUserId = ownerAccount(db, fresh.owner_id)?.id ?? fresh.owner_id;
      scopeEffects = applyCollaborationScopeTransitionInTx(
        db,
        profile.agent_id,
        fresh.collaboration_scope,
        converged.collaboration_scope,
        actorUserId,
        beforeTaskAccess,
        options?.queueTaskNotice,
      );
    }
  };

  if (options?.inTransaction) applyUpdate();
  else transaction(db, applyUpdate);

  return {
    changed: updated,
    profile: readAgentProfile(db, profile.agent_id) ?? profile,
    ...(scopeEffects ? { scopeEffects } : {}),
  };
}
/** Compute user-facing changed capability/section keys between previous and candidate config JSON. */
export function diffPendingConfigKeys(previousJson: string | null | undefined, candidateJson: string): string[] {
  let prev: Record<string, unknown> | null = null;
  let next: Record<string, unknown> | null = null;
  try { next = JSON.parse(candidateJson) as Record<string, unknown>; } catch { return []; }
  if (previousJson) {
    try { prev = JSON.parse(previousJson) as Record<string, unknown>; } catch { prev = null; }
  }
  if (!next || typeof next !== 'object') return [];
  if (!prev || typeof prev !== 'object') return [];
  const keys: string[] = [];
  const prevRuntime = prev.main_runtime ?? 'dsh';
  const nextRuntime = next.main_runtime ?? 'dsh';
  const runtimeChanged = prevRuntime !== nextRuntime;
  const switchedToExternalRuntime = prevRuntime === 'dsh' && nextRuntime !== 'dsh';
  if (runtimeChanged) keys.push('main_runtime');
  const prevFeatures = (prev.features && typeof prev.features === 'object' ? prev.features : {}) as Record<string, unknown>;
  const nextFeatures = (next.features && typeof next.features === 'object' ? next.features : {}) as Record<string, unknown>;
  for (const key of new Set([...Object.keys(prevFeatures), ...Object.keys(nextFeatures)])) {
    if (switchedToExternalRuntime && key === 'plugin_management') continue;
    if (Boolean(prevFeatures[key]) !== Boolean(nextFeatures[key])) {
      keys.push(`feature:${key}`);
    }
  }
  const prevTools = new Set(Array.isArray(prev.tool_allowlist) ? prev.tool_allowlist.map(String) : []);
  const nextTools = new Set(Array.isArray(next.tool_allowlist) ? next.tool_allowlist.map(String) : []);
  for (const name of new Set([...prevTools, ...nextTools])) {
    if (prevTools.has(name) !== nextTools.has(name)) {
      keys.push(`tool:${name}`);
    }
  }
  const prevSkills = new Set(Array.isArray(prev.skills) ? prev.skills.map(String) : []);
  const nextSkills = new Set(Array.isArray(next.skills) ? next.skills.map(String) : []);
  for (const name of new Set([...prevSkills, ...nextSkills])) {
    if (prevSkills.has(name) !== nextSkills.has(name)) {
      keys.push(`skill:${name}`);
    }
  }
  const modelChanged =
    (prev.default_model ?? null) !== (next.default_model ?? null) ||
    (prev.main_runtime ?? 'dsh') !== (next.main_runtime ?? 'dsh') ||
    (prev.execution_mode ?? 'super') !== (next.execution_mode ?? 'super') ||
    (prev.reasoning_effort ?? null) !== (next.reasoning_effort ?? null) ||
    JSON.stringify(prev.model_fallbacks ?? []) !== JSON.stringify(next.model_fallbacks ?? []) ||
    JSON.stringify(prev.worker_policy ?? null) !== JSON.stringify(next.worker_policy ?? null);
  if (modelChanged) keys.push('model');
  const profileChanged =
    (prev.display_name ?? '') !== (next.display_name ?? '') ||
    (prev.description ?? '') !== (next.description ?? '') ||
    (prev.collaboration_scope ?? 'team') !== (next.collaboration_scope ?? 'team') ||
    (prev.heartbeat_json ?? null) !== (next.heartbeat_json ?? null);
  if (profileChanged) keys.push('profile');
  return keys;
}

function readPendingReason(gatewayResultJson: string | null | undefined): 'applying' | 'waiting_idle' | undefined {
  if (!gatewayResultJson) return undefined;
  try {
    const parsed = JSON.parse(gatewayResultJson) as { reason?: unknown };
    if (parsed?.reason === 'waiting_idle' || parsed?.reason === 'applying') return parsed.reason;
  } catch { /* ignore malformed historical rows */ }
  return undefined;
}

/** Build the public `pending_operation` descriptor exposed by `GET /settings` and `503 config_apply_pending`. */
export function describePendingOperation(op: Pick<ConfigOperationRecord, 'operation_id' | 'status' | 'candidate_json' | 'previous_candidate_json' | 'created_at' | 'gateway_result_json'>, overrideReason?: 'applying' | 'waiting_idle') {
  const changedKeys = diffPendingConfigKeys(op.previous_candidate_json, op.candidate_json);
  const reason = overrideReason ?? readPendingReason(op.gateway_result_json) ?? 'applying';
  return {
    operation_id: op.operation_id,
    status: op.status,
    ...(changedKeys.length ? { changed_keys: changedKeys } : {}),
    reason,
    ...(op.created_at ? { started_at: op.created_at } : {}),
  };
}

function pending(op?: ConfigOperationRecord, reason?: 'applying' | 'waiting_idle'): never {
  const meta = op ? describePendingOperation(op, reason) : undefined;
  fail(503, {
    code: "config_apply_pending",
    message: "Configuration application is still being confirmed.",
    ...(meta
      ? {
          operation_id: meta.operation_id,
          ...(meta.changed_keys ? { changed_keys: meta.changed_keys } : {}),
          ...(meta.reason ? { reason: meta.reason } : {}),
          ...(meta.started_at ? { started_at: meta.started_at } : {}),
        }
      : {}),
  });
}
const safeRejections = new Set([
  'runtime_verification_failed', 'runtime_verification_expired', 'agent_busy', 'agent_disabled', 'recovery_failed',
  'agent_deletion_requested', 'agent_deletion_cleanup_incomplete',
  'upstream_server_error', 'access_denied', 'endpoint_not_found', 'invalid_request',
  'connection_failed', 'network_unreachable', 'auth_failed', 'quota_or_rate_limited', 'model_not_found', 'empty_response', 'verification_timeout',
  'role_conflict', 'role_unavailable', 'role_too_long',
  'unsupported_for_main_runtime', 'cli_runtime_unready',
  'capability_in_use', 'invalid_capability_dependencies', 'capability_unavailable', 'capability_usage_unavailable',
  'catalog_timeout', 'catalog_busy',
  "agent_id_already_exists",
  "invalid_agent_config",
  "operation_conflict",
  "operation_id_reused",
  "workspace_already_assigned",
  "workspace_confirmation_required",
  "workspace_initialization_failed",
  "workspace_parent_missing",
  "workspace_parent_unusable",
  "workspace_path_invalid",
  "workspace_target_not_directory",
]);
/** Recover durable Gateway apply receipts before exposing a committed profile. */
export class ConfigOperations {
  private locks = new Map<string, Promise<unknown>>();
  constructor(private readonly dependencies: ConfigurationDependencies) {}
  async serialized<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(id) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(fn);
    this.locks.set(id, next);
    try {
      return await next;
    } finally {
      if (this.locks.get(id) === next) this.locks.delete(id);
    }
  }
  private authorize(owner: string, node: string, agent: string): void {
    const user = ownerAccount(this.dependencies.db, owner);
    const device = this.dependencies.db.prepare("SELECT owner_id FROM nodes WHERE node_id=?").get(node);
    const profile = readAgentProfile(this.dependencies.db, agent);
    if (!accountEnabled(user) || device?.owner_id !== owner || (profile && (profile.owner_id !== owner || !canAccessSpace(user, profile.space_id)))) fail(404, "agent_id not found");
  }
  private insert(
    candidate: ConfigurationCandidate,
    owner: string,
    node: string,
    write: {kind: 'create'; id?: string} | {kind: 'apply'; previous: ConfigurationCandidate; version: number; id?: string}
      | {kind: 'compensation'; applied: ConfigOperationRecord},
  ): ConfigOperationRecord {
    let previous = write.kind === 'apply' ? write.previous : null;
    const applied = write.kind === 'compensation' ? write.applied : null;
    this.authorize(owner, node, candidate.agent_id);
    const explicitWorkspace = optionalText(candidate.workspace_root);
    if (write.kind === 'create' && explicitWorkspace && !isAbsoluteWorkspacePath(explicitWorkspace, 'any')) {
      fail(422, { code: 'workspace_path_invalid', message: 'Workspace path must be an absolute path on the target node.' });
    }
    if (hasBlockingAgentDeletion(this.dependencies.db, candidate.agent_id)) fail(409, 'agent_deletion_requested');
    clearNonBlockingFailedDeletion(this.dependencies.db, candidate.agent_id);
    const binding=configurationPersonalBinding(this.dependencies.db,candidate.agent_id,owner,node);
    if((binding || isPersonalAgent(this.dependencies.db,candidate.agent_id)) && (candidate.collaboration_scope ?? 'team')==='project') {
      fail(422, {code:'invalid_collaboration_scope', message:'Personal Assistant supports only team or owner_only collaboration scopes.'});
    }
    if(binding) {
      candidate={...candidate,personal_agent:binding};
      if(previous)previous={...previous,personal_agent:candidate.personal_agent};
    } else {candidate={...candidate};delete candidate.personal_agent;}
    const candidateMode = candidate.work_mode === 'global' ? 'global' : 'single_thread';
    const candidateMainRuntime: MainAgentRuntime = candidate.main_runtime ?? 'dsh';
    const roleFeatures = definitionsForRole(Boolean(candidate.personal_agent), undefined, candidateMode, candidateMainRuntime);
    const unchangedDreaming = !!previous && previous.features?.dreaming !== false && candidate.features?.dreaming !== false
      && validateCapabilities(previous).some(block => block.required_by?.includes('dreaming'));
    const blocks = validateCapabilities(candidate, {features:roleFeatures.filter(feature => feature.key !== 'dreaming' || !unchangedDreaming)});
    if (blocks.length) fail(422, {code:'invalid_capability_dependencies', message:'Configuration is missing required capabilities', blocks});
    if (previous && withdrawsTask(previous, candidate) && activeTaskCount(this.dependencies.db, candidate.agent_id)) {
      const prevMode = previous.work_mode === 'global' ? 'global' : 'single_thread';
      const prevFeatures = definitionsForRole(Boolean(previous.personal_agent), undefined, prevMode, previous.main_runtime ?? 'dsh');
      const kind = effectiveFeatures(previous.features, prevFeatures, previous).task_graph && !effectiveFeatures(candidate.features, roleFeatures, candidate).task_graph ? 'feature' : 'tool';
      fail(409, {code:'capability_in_use', message:'Pause or finish active tasks before withdrawing Task capability', blocks:[{code:'active_tasks',target:{kind,name:'task_graph'}}]});
    }
    const id = (write.kind === 'compensation' ? undefined : write.id) ?? randomUUID().replaceAll("-", ""),
      hash = candidateFingerprint(candidate);
    const existingPending = this.dependencies.db
      .prepare("SELECT * FROM agent_config_operations WHERE agent_id=? AND status IN ('pending','gateway_applied') ORDER BY rowid DESC LIMIT 1")
      .get(candidate.agent_id) as ConfigOperationRecord | undefined;
    if (existingPending) pending(existingPending);
    this.dependencies.db
      .prepare(
        "INSERT INTO agent_config_operations(operation_id,root_operation_id,agent_id,owner_id,node_id,operation_kind,status,candidate_json,candidate_fingerprint,previous_candidate_json,expected_previous_fingerprint,expected_profile_version,created_at,updated_at) VALUES(?,?,?,?,?,?,'pending',?,?,?,?,?,?,?)",
      )
      .run(
        id,
        applied?.operation_id ?? null,
        candidate.agent_id, owner, node, write.kind,
        JSON.stringify({...candidate, ...(candidateMode === 'global' && !applied && {authorization_deadline:Date.now()+45_000})}), hash,
        previous ? JSON.stringify(previous) : null,
        applied?.candidate_fingerprint ?? (previous ? candidateFingerprint(previous) : null),
        write.kind === 'apply' ? write.version : null,
        now(),
        now(),
      );
    return readConfigOperation(this.dependencies.db, id)!;
  }
  private async request(op: ConfigOperationRecord) {
    this.authorize(op.owner_id, op.node_id, op.agent_id);
    const candidate = storedConfigurationCandidate(op.candidate_json);
    const c = gatewayCandidate(candidate);
    const binding = configurationPersonalBinding(this.dependencies.db,op.agent_id,op.owner_id,op.node_id);
    if(binding) c.personal_agent=binding;
    else delete c.personal_agent;
    const createsAgent = op.operation_kind === "create" || op.operation_kind === "restore";
    if (createsAgent) c.create_operation_id = op.operation_id;
    return requestConfiguration(
      this.dependencies.request,
      op.node_id,
      createsAgent ? "agent.create" : "agent.config.apply",
      {
        operation_id: op.operation_id,
        ...(candidate.runtime_verification && {runtime_verification:candidate.runtime_verification}),
        ...(candidate.authorization_deadline && {
          authorization_deadline:candidate.authorization_deadline,
          authorization_timeout_ms:Math.max(0, candidate.authorization_deadline - Date.now()),
        }),
        ...(op.operation_kind === 'create' && candidate.initial_role !== undefined ? {initial_role:candidate.initial_role} : {}),
        candidate_fingerprint: op.candidate_fingerprint,
        expected_previous_fingerprint: op.expected_previous_fingerprint,
        agent: c,
      },
    );
  }
  private persistPendingReason(op: ConfigOperationRecord, reason?: 'applying' | 'waiting_idle'): void {
    if (!reason || op.status !== 'pending') return;
    this.dependencies.db
      .prepare("UPDATE agent_config_operations SET gateway_result_json=?,updated_at=? WHERE operation_id=? AND status='pending'")
      .run(JSON.stringify({ status: 'pending', reason }), now(), op.operation_id);
  }
  private async resolve(op: ConfigOperationRecord, initial?: ConfigurationResult | null): Promise<ConfigurationResult> {
    let result = initial;
    if (op.status === "gateway_applied") {
      result = decodeNodeResult('agent.config.operation.status', JSON.parse(op.gateway_result_json!));
    } else if (result?.status === "pending") {
      // Fresh fast-return from the node: do not re-send a second apply behind the active chain.
      const reason = result.reason === 'waiting_idle' || result.reason === 'applying' ? result.reason : 'waiting_idle';
      this.persistPendingReason(op, reason);
      pending(op, reason);
    } else if (!result) {
      result = await requestConfiguration(this.dependencies.request, op.node_id, "agent.config.operation.status", {
        operation_id: op.operation_id,
      });
      if (result?.status === "pending") {
        if (result.reason === 'waiting_idle' || result.reason === 'applying') {
          this.persistPendingReason(op, result.reason);
          pending(op, result.reason);
        }
        result = await this.request(op);
        if (result?.status === "pending") {
          const reason = result.reason === 'waiting_idle' || result.reason === 'applying' ? result.reason : 'applying';
          this.persistPendingReason(op, reason);
          pending(op, reason);
        }
      }
    }
    this.authorize(op.owner_id, op.node_id, op.agent_id);
    if (!result || (result.status !== "applied" && result.status !== "rejected")) pending(op);
    if (
      result.operation_id !== op.operation_id ||
      result.candidate_fingerprint !== op.candidate_fingerprint
    )
      pending(op);
    if (
      result.status === "applied" &&
      (!result.agent || typeof result.agent !== "object" || Array.isArray(result.agent))
    )
      pending(op);
    if (result.status === "rejected") {
      if (op.operation_kind === "compensation") pending(op);
      const code = result.error_code && safeRejections.has(result.error_code)
        ? result.error_code
        : "invalid_agent_config";
      this.dependencies.db
        .prepare(
          "UPDATE agent_config_operations SET status='rejected',gateway_result_json=?,error_code=?,error_message=?,updated_at=? WHERE operation_id=?",
        )
        .run(JSON.stringify(result), code, result.message ?? null, now(), op.operation_id);
      if (op.operation_kind !== "create") {
        const currentForNotice = readAgentProfile(this.dependencies.db, op.agent_id, op.owner_id);
        const changedKeys = diffPendingConfigKeys(op.previous_candidate_json, op.candidate_json);
        this.dependencies.publishConfigUpdated?.({
          ownerId: op.owner_id,
          agentId: op.agent_id,
          displayName: currentForNotice?.display_name,
          profileVersion: currentForNotice?.profile_version,
          operationId: op.operation_id,
          status: 'rejected',
          ...(changedKeys.length ? { changedKeys } : {}),
          errorCode: code,
          message: result.message ?? code,
        });
      }
      if (code === 'operation_conflict' && op.operation_kind === 'apply' && this.dependencies.readLiveConfig) {
        // Best-effort mirror refresh after a rejected conflict so refreshing Settings
        // surfaces the node's authoritative config instead of repeating 409.
        try {
          const live = await this.dependencies.readLiveConfig(op.node_id, op.agent_id);
          const currentProfile = live ? readAgentProfile(this.dependencies.db, op.agent_id, op.owner_id) : undefined;
          if (live && currentProfile) {
            const publishContacts = this.dependencies.captureContacts?.(op.agent_id);
            const publishDynamicTitles = this.dependencies.captureDynamicGroupTitles?.(op.agent_id);
            const converged = convergeAgentProfileFromNode(this.dependencies.db, currentProfile, live as Record<string, unknown>, {
              queueTaskNotice: this.dependencies.queueTaskNotice,
            });
            if (converged.changed) {
              publishContacts?.();
              if (converged.scopeEffects) {
                this.dependencies.publishScopeTransition?.(op.agent_id, op.operation_id, converged.scopeEffects);
              }
              publishDynamicTitles?.();
            }
          }
        } catch {
          // Never mask the authoritative 409 conflict rejection if live convergence fails.
        }
      }
      fail(
        code === 'catalog_timeout' ? 504
          : (code === 'catalog_busy' || code === 'capability_usage_unavailable') ? 503
          : ['invalid_capability_dependencies','capability_unavailable','unsupported_for_main_runtime','cli_runtime_unready'].includes(code) ? 422
          : code.startsWith("workspace_") &&
          !["workspace_already_assigned", "workspace_confirmation_required"].includes(code)
          ? 422
          : 409,
        { code, message: result.message ?? code, ...(Array.isArray(result.blocks) ? {blocks:result.blocks} : {}) },
      );
    }
    this.dependencies.db
      .prepare(
        "UPDATE agent_config_operations SET status='gateway_applied',gateway_result_json=?,updated_at=? WHERE operation_id=?",
      )
      .run(JSON.stringify(result), now(), op.operation_id);
    return result;
  }
  // Make the write-ahead record durable before contacting the node.
  private async submit(writeIntent: () => ConfigOperationRecord): Promise<AgentProfileView> {
    const op = transaction(this.dependencies.db, writeIntent);
    return this.confirm(op, await this.request(op));
  }
  private async confirm(op: ConfigOperationRecord, initial?: ConfigurationResult | null): Promise<AgentProfileView> {
    return this.commit(op, await this.resolve(op, initial));
  }
  /** A status lookup may reconcile an accepted result, but must never submit an intent. */
  async creationReceipt(agent:string,owner:string,id:string){
    const op=activeConfigOperation(this.dependencies.db,agent,owner);
    if(!op||op.operation_id!==id||op.operation_kind!=='create')return null;
    this.authorize(owner,op.node_id,agent);
    const receipt=await requestConfiguration(this.dependencies.request,op.node_id,'agent.config.operation.status',{operation_id:id});
    if(!receipt||receipt.status==='pending')return null;
    return this.confirm(op,receipt);
  }
  async recover(agent: string, owner: string, initial?: ConfigurationResult | null) {
    const op = activeConfigOperation(this.dependencies.db, agent, owner);
    if (!op) return null;
    const matchedInitial = initial && initial.operation_id === op.operation_id ? initial : undefined;
    return this.confirm(op, matchedInitial);
  }
  /** Finish an interrupted edit before admitting another writer. Only its own retry inherits the outcome. */
  async recoverEdit(agent: string, owner: string, version: number | undefined, candidateFor: (profile: AgentProfileRecord) => ConfigurationCandidate) {
    const op = activeConfigOperation(this.dependencies.db, agent, owner);
    if (!op) return null;
    const profile = readAgentProfile(this.dependencies.db, agent, owner);
    let retry = false;
    if (op.operation_kind === 'apply' && profile && profile.profile_version === op.expected_profile_version &&
        (version === undefined || version === op.expected_profile_version)) {
      const stored = storedConfigurationCandidate(op.candidate_json);
      const candidate = candidateFor(profile);
      if (profile.main_runtime && profile.main_runtime !== 'dsh' && candidate.main_runtime === 'dsh'
          && candidate.approval_mode == null && stored.approval_mode === 'codex') candidate.approval_mode = 'codex';
      // The Gateway fingerprint includes the server-issued PA binding but excludes the IM description.
      retry = candidateFingerprint({...candidate, personal_agent:stored.personal_agent}) === op.candidate_fingerprint &&
        candidate.signature_mode === stored.signature_mode && (candidate.description ?? '') === (stored.description ?? '');
    }
    try {
      const result = await this.confirm(op);
      return retry ? result : null;
    } catch (error) {
      // A terminal rejection of a different edit frees its slot. Pending and authorization errors still fence writes.
      if (!retry && readConfigOperation(this.dependencies.db, op.operation_id)?.status === 'rejected') return null;
      throw error;
    }
  }
  // Validate unified runtime_mode while blocking legacy approval_mode: 'cc' writes and preserving old rows.
  private normalizeApprovalAndMode(candidate: ConfigurationCandidate, previous?: AgentProfileRecord): ConfigurationCandidate {
    const mainRuntime: MainAgentRuntime = candidate.main_runtime ?? 'dsh';
    const nextRuntimeMode = optionalText(candidate.runtime_mode);
    if (mainRuntime !== 'dsh') {
      if (nextRuntimeMode !== null) {
        if (mainRuntime === 'claude' && !['default', 'acceptEdits', 'auto', 'bypassPermissions'].includes(nextRuntimeMode)) {
          fail(422, { code: 'invalid_runtime_mode', message: `Unsupported Claude runtime_mode "${nextRuntimeMode}".` });
        }
        if (mainRuntime === 'codex' && !['read-only', 'on-request', 'auto-review', 'workspace-full-auto', 'danger-full-access'].includes(nextRuntimeMode)) {
          fail(422, { code: 'invalid_runtime_mode', message: `Unsupported Codex runtime_mode "${nextRuntimeMode}".` });
        }
      }
      return { ...candidate, runtime_mode: nextRuntimeMode, approval_mode: null };
    }
    if (nextRuntimeMode !== null) {
      if (!['ask', 'smart', 'full-auto'].includes(nextRuntimeMode)) {
        fail(422, { code: 'invalid_runtime_mode', message: `Unsupported DSH runtime_mode "${nextRuntimeMode}"; expected ask, smart, or full-auto.` });
      }
      // Explicit runtime_mode enters the unified mode system and supersedes legacy approval_mode.
      return { ...candidate, runtime_mode: nextRuntimeMode, approval_mode: null };
    }
    const existing = previous && (previous.main_runtime ?? 'dsh') === 'dsh';
    const preservedApproval = existing ? previous.approval_mode : null;
    if (candidate.approval_mode !== undefined && candidate.approval_mode !== preservedApproval) {
      if (candidate.approval_mode === 'cc') {
        fail(422, { code: 'approval_mode_locked', message: 'Legacy approval_mode "cc" is retired; choose a permission mode via runtime_mode.' });
      }
      if (existing) {
        fail(422, { code: 'approval_mode_locked', message: 'The approval strategy cannot be changed via approval_mode; use runtime_mode.' });
      }
    }
    return { ...candidate, runtime_mode: null, approval_mode: candidate.approval_mode === undefined ? preservedApproval : candidate.approval_mode };
  }
  async create(candidate: ConfigurationCandidate, owner: string, node: string, operationId?: string) {
    if (readAgentProfile(this.dependencies.db, candidate.agent_id))
      fail(409, "agent_id already exists");
    return this.submit(() => this.insert(this.normalizeApprovalAndMode(candidate), owner, node, {kind: "create", id: operationId}));
  }
  async update(profile: AgentProfileRecord, candidate: ConfigurationCandidate, owner: string, operationId?: string) {
    if (!profile.node_id) fail(404, "agent_id not found");
    const node = profile.node_id;
    return this.submit(() => this.insert(this.normalizeApprovalAndMode(candidate, profile), owner, node, {
      kind: "apply", id: operationId, previous: fromProfile(profile), version: profile.profile_version,
    }));
  }
  private async commit(op: ConfigOperationRecord, result: ConfigurationResult): Promise<AgentProfileView> {
    this.authorize(op.owner_id, op.node_id, op.agent_id);
    const db = this.dependencies.db;
    const markCommitted = () => db.prepare("UPDATE agent_config_operations SET status='committed',updated_at=? WHERE operation_id=?").run(now(), op.operation_id);
    if (op.operation_kind === "compensation") {
      transaction(db, () => {
        markCommitted();
        db.prepare(
          "UPDATE agent_config_operations SET status='rejected',error_code='profile_version_conflict',updated_at=? WHERE operation_id=?",
        ).run(now(), op.root_operation_id);
      });
      fail(409, "profile_version conflict");
    }
    const candidate = storedConfigurationCandidate(op.candidate_json);
    const canonical = result.agent ?? {};
    const c: ConfigurationCandidate = {
      ...candidate,
      workspace_is_default:canonical.workspace_is_default ?? candidate.workspace_is_default ?? null,
    };
    for (const key of gatewayKeys) copyConfigurationField(c, canonical, key);
    c.description = candidate.description ?? "";
    c.owner_id = op.owner_id;
    c.node_id = op.node_id;
    const existing = readAgentProfile(db, op.agent_id);
    if (op.operation_kind === "apply" && existing) {
      c.workspace_root = existing.workspace_root;
      c.workspace_is_default =
        existing.workspace_is_default === null ? null : !!existing.workspace_is_default;
      c.work_mode = existing.work_mode;
    }
    if (["create","restore"].includes(op.operation_kind) && !optionalText(c.workspace_root)) pending();
    if (
      op.operation_kind === "apply" &&
      existing?.profile_version !== op.expected_profile_version
    ) {
      if (
        existing &&
        op.expected_profile_version !== null && existing.profile_version === op.expected_profile_version + 1 &&
        candidateFingerprint(fromProfile(existing)) === candidateFingerprint(c) &&
        existing.description === c.description
      ) {
        markCommitted();
        return profileResponse(existing);
      }
      if (!existing) pending();
      return this.submit(() => {
        db.prepare(
          "UPDATE agent_config_operations SET status='compensating',error_code='profile_version_conflict',updated_at=? WHERE operation_id=?",
        ).run(now(), op.operation_id);
        return this.insert(fromProfile(existing), op.owner_id, op.node_id, {kind: 'compensation', applied: op});
      });
    }
    if (op.operation_kind === "create" && existing) {
      const identityMatches =
        existing.owner_id === op.owner_id &&
        existing.node_id === op.node_id &&
        existing.display_name === c.display_name;
      const pathsMatch =
        normalizeWorkspacePathForMatch(existing.workspace_root) ===
        normalizeWorkspacePathForMatch(c.workspace_root);
      let migratedLiveMatch = false;
      if (identityMatches && !pathsMatch && op.status === "gateway_applied" && this.dependencies.readLiveConfig) {
        try {
          const live = await this.dependencies.readLiveConfig(op.node_id, op.agent_id);
          const liveRoot = live && typeof live === "object" ? optionalText((live as Record<string, unknown>).workspace_root) : null;
          if (
            liveRoot &&
            normalizeWorkspacePathForMatch(liveRoot) === normalizeWorkspacePathForMatch(existing.workspace_root)
          ) {
            migratedLiveMatch = true;
          }
        } catch {
          migratedLiveMatch = false;
        }
      }
      const matches = identityMatches && (pathsMatch || migratedLiveMatch);
      const seed =
        existing.registration_seed && existing.pending_create_operation_id === op.operation_id;
      const defaultProvenanceCompatible =
        existing.workspace_is_default == null ||
        c.workspace_is_default == null ||
        existing.workspace_is_default === Number(c.workspace_is_default);
      if (!matches || (existing.registration_seed && !seed) || (seed && !defaultProvenanceCompatible)) {
        pending();
      }
      if (!seed || migratedLiveMatch) {
        // Never overwrite a migrated existing profile with stale fields from the historical create receipt.
        transaction(db, () => {
          markCommitted();
          if (existing.registration_seed || existing.pending_create_operation_id != null) {
            db.prepare(
              "UPDATE agent_profiles SET registration_seed=0,pending_create_operation_id=NULL,updated_at=? WHERE agent_id=?",
            ).run(now(), op.agent_id);
          }
        });
        return profileResponse(readAgentProfile(db, op.agent_id) ?? existing);
      }
    }
    const publishContacts = this.dependencies.captureContacts?.(op.agent_id);
    const publishDynamicTitles = this.dependencies.captureDynamicGroupTitles?.(op.agent_id);
    let scopeEffects: ScopeTransitionEffects | undefined;
    transaction(db, () => {
      if(op.operation_kind==='restore') {
        db.prepare("UPDATE personal_agent_bindings SET status='active' WHERE agent_id=? AND node_id=?").run(op.agent_id,op.node_id);
        db.prepare('UPDATE agent_profiles SET is_stale=0,staled_at=NULL WHERE agent_id=?').run(op.agent_id);
        db.prepare("INSERT INTO pa_source_events(binding_id,kind,payload_json,policy_revision,created_at) SELECT b.binding_id,'runtime.restored','{}',p.revision,? FROM personal_agent_bindings b JOIN pa_policies p USING(binding_id) WHERE b.agent_id=?").run(now(),op.agent_id);
      }
      const vals = [
        c.display_name || op.agent_id,
        c.description ?? "",
        JSON.stringify(c.skills ?? []),
        c.skills_selection_mode ?? "explicit_denylist",
        JSON.stringify(c.tool_allowlist ?? []),
        c.collaboration_scope ?? "team",
        c.default_model ?? null,
        JSON.stringify(c.model_fallbacks ?? []),
        c.reasoning_effort ?? null,
        c.approval_mode ?? null,
        c.work_mode ?? "single_thread",
        c.workspace_root ?? null,
        c.workspace_is_default == null ? null : +c.workspace_is_default,
        JSON.stringify(c.features ?? {}),
        c.heartbeat_json ?? null,
        c.worker_policy ? JSON.stringify(normalizeAgentWorkerPolicy(c.worker_policy)) : null,
        c.main_runtime ?? "dsh",
        optionalText(c.runtime_mode),
        c.execution_mode ?? "super",
      ];
      if (existing) {
        const scopeChanged = (existing.collaboration_scope ?? "team") !== (c.collaboration_scope ?? "team");
        const beforeTaskAccess = scopeChanged ? captureTaskContextAccess(db, { agentIds: [op.agent_id] }) : undefined;
        const changed = db
          .prepare(
            "UPDATE agent_profiles SET display_name=?,description=?,skills_json=?,skills_selection_mode=?,tool_allowlist_json=?,collaboration_scope=?,default_model=?,model_fallbacks_json=?,reasoning_effort=?,approval_mode=?,work_mode=?,workspace_root=?,workspace_is_default=?,features_json=?,heartbeat_json=?,worker_policy_json=?,main_runtime=?,runtime_mode=?,execution_mode=?,profile_version=profile_version+1,registration_seed=0,pending_create_operation_id=NULL,updated_at=? WHERE agent_id=? AND profile_version=?",
          )
          .run(...vals, now(), op.agent_id, existing.profile_version);
        if (!changed.changes) fail(409, "profile_version conflict");
        if (scopeChanged) {
          const actorUserId = ownerAccount(db, op.owner_id)?.id ?? op.owner_id;
          scopeEffects = applyCollaborationScopeTransitionInTx(
            db,
            op.agent_id,
            existing.collaboration_scope,
            c.collaboration_scope,
            actorUserId,
            beforeTaskAccess,
            this.dependencies.queueTaskNotice,
          );
        }
      } else
        db.prepare(
          "INSERT INTO agent_profiles(display_name,description,skills_json,skills_selection_mode,tool_allowlist_json,collaboration_scope,default_model,model_fallbacks_json,reasoning_effort,approval_mode,work_mode,workspace_root,workspace_is_default,features_json,heartbeat_json,worker_policy_json,main_runtime,runtime_mode,execution_mode,agent_id,owner_id,node_id,profile_version,created_at,updated_at,space_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?)",
        ).run(...vals, op.agent_id, op.owner_id, op.node_id, now(), now(), defaultSpace(ownerAccount(db, op.owner_id)!));
      db.prepare(
        "INSERT OR IGNORE INTO users(id,username,display_name,owner_id,created_at) VALUES(?,?,?,?,?)",
      ).run(chatId("u_"), `agent:${op.agent_id}`, c.display_name || op.agent_id, op.owner_id, now());
      if (op.operation_kind!=='restore') storeSignatureChoice(db,c,op.owner_id,op.operation_kind==='create');
      // Appearance is center-owned metadata, never sent to the execution runtime.
      if (c.avatar_variant !== undefined) db.prepare('UPDATE agent_profiles SET avatar_variant=? WHERE agent_id=?').run(c.avatar_variant, op.agent_id);
      // All configuration entry points and delayed recovery commit the same PA identity.
      syncMirroredIdentityAndTitleProjectionsInTx(db, {
        agentId: op.agent_id,
        ownerId: op.owner_id,
        previousDisplayName: existing?.display_name,
        nextDisplayName: c.display_name || op.agent_id,
        collaborationScope: c.collaboration_scope ?? "team",
        syncDisplayName: true,
        syncScope: true,
      });
      markCommitted();
    });
    publishContacts?.();
    if (scopeEffects) this.dependencies.publishScopeTransition?.(op.agent_id, op.operation_id, scopeEffects);
    publishDynamicTitles?.();
    this.dependencies.deliverLifecycle(op.agent_id);
    this.dependencies.observeCommitted?.(op.agent_id, op.operation_kind === "create",op.created_at);
    const committedProfile = readAgentProfile(db, op.agent_id)!;
    const nextMainRuntime = (committedProfile.main_runtime ?? 'dsh') as MainAgentRuntime;
    const nextCatalogItem = this.dependencies.resolveRuntimeCatalogItem?.(committedProfile.node_id, nextMainRuntime);
    const responseView = profileResponse(committedProfile, false, nextCatalogItem);
    const modeApplyTiming = result.mode_apply_timing;
    if (op.operation_kind !== "create") {
      const changedKeys = diffPendingConfigKeys(op.previous_candidate_json, op.candidate_json);
      this.dependencies.publishConfigUpdated?.({
        ownerId: op.owner_id,
        agentId: op.agent_id,
        displayName: committedProfile.display_name,
        profileVersion: committedProfile.profile_version,
        operationId: op.operation_id,
        status: 'committed',
        mainRuntime: nextMainRuntime,
        runtimeMode: responseView.runtime_mode,
        effectiveRuntimeMode: responseView.effective_runtime_mode,
        effectiveRuntimeModeLabel: responseView.effective_runtime_mode_label,
        effectiveRuntimeModeRisk: responseView.effective_runtime_mode_risk,
        ...(modeApplyTiming ? { modeApplyTiming } : {}),
        ...(changedKeys.length ? { changedKeys } : {}),
      });
      if (existing) {
        const prevMainRuntime = (existing.main_runtime ?? 'dsh') as MainAgentRuntime;
        const prevCatalogItem = this.dependencies.resolveRuntimeCatalogItem?.(existing.node_id, prevMainRuntime);
        const prevMeta = resolveEffectiveRuntimeModeMeta(prevMainRuntime, existing.runtime_mode, existing.approval_mode, prevCatalogItem);
        const modeOrRuntimeChanged =
          prevMainRuntime !== nextMainRuntime
          || prevMeta.effective_runtime_mode !== responseView.effective_runtime_mode
          || optionalText(existing.runtime_mode) !== responseView.runtime_mode;
        if (modeOrRuntimeChanged && prevMeta.effective_runtime_mode !== responseView.effective_runtime_mode) {
          this.dependencies.publishPermissionModeNotice?.({
            ownerId: op.owner_id,
            agentId: op.agent_id,
            agentDisplayName: committedProfile.display_name,
            runtime: nextMainRuntime,
            runtimeDisplayName: nextCatalogItem?.display_name,
            previousRuntimeMode: prevMeta.effective_runtime_mode,
            previousRuntimeModeLabel: prevMeta.effective_runtime_mode_label,
            runtimeMode: responseView.effective_runtime_mode,
            runtimeModeLabel: responseView.effective_runtime_mode_label,
            runtimeModeRisk: responseView.effective_runtime_mode_risk,
            ...(modeApplyTiming ? { modeApplyTiming } : {}),
          });
        }
      }
    }
    return {
      ...responseView,
      ...(modeApplyTiming ? { mode_apply_timing: modeApplyTiming } : {}),
    };
  }
}
