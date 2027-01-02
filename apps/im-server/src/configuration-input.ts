import {runtimeVerification} from '@nano/product-contracts/node-rpc';
import {controlHttp} from '@nano/product-contracts/im-control-http';
import {isMainAgentRuntime, normalizeAgentWorkerPolicy, normalizeRuntimeMode, parseAgentConfigurationFields, type AgentConfigurationFields} from '@nano/product-contracts';
import {fail,query} from './context.js';
import {isRecord} from './node-rpc-values.js';

/** Business candidate: no SQL columns, transport IDs, or arbitrary field indexing. */
export interface ConfigurationCandidate extends AgentConfigurationFields {
  runtime_verification?: import('@nano/product-contracts').ConfigurationIntent['runtime_verification'];
  authorization_deadline?: number;
  /** IM identity metadata; excluded from the execution configuration. */
  avatar_variant?: number;
  agent_id: string;
  initial_role?: string;
  description?: string;
  signature_mode?: 'auto'|'manual';
  owner_id?: string;
  space_id?: string;
  node_id?: string | null;
}
interface ConfigurationWriteFields extends Omit<AgentConfigurationFields, 'work_mode' | 'features'> {
  runtime_verification?: ConfigurationCandidate['runtime_verification'];
  work_mode?: string | null;
  features?: Record<string, boolean> | null;
}
export interface CreateConfigurationInput extends ConfigurationWriteFields {
  avatar_variant?: number;
  initial_role?: string;
  agent_id: string;
  display_name: string;
  description?: string;
  signature_mode?: 'auto'|'manual';
}
export interface UpdateConfigurationInput extends ConfigurationWriteFields {
  display_name: string;
  profile_version: number;
  description?: string;
  signature_mode?: 'auto'|'manual';
  heartbeat?: unknown;
}

/** Parse the existing HTTP contract without normalizing text, omission, or explicit null.
 *
 * Args:
 *   value: Fastify body before a route has asserted any field types.
 *   create: Whether this is the node's Agent creation endpoint.
 * Returns:
 *   Checked public input. Unknown extra keys remain ignored by candidate construction.
 * Raises:
 *   Error: 422 with existing required/list/version errors, or invalid optional fields.
 */
export function parseConfigurationInput(value: unknown, create: true): CreateConfigurationInput;
export function parseConfigurationInput(value: unknown, create?: false): UpdateConfigurationInput;
export function parseConfigurationInput(value: unknown, create = false): CreateConfigurationInput | UpdateConfigurationInput {
  const p = isRecord(value) ? value : {};
  const avatar = create ? parseAvatarVariant(p.avatar_variant) : undefined;
  if ('initial_role' in p && (!create || typeof p.initial_role !== 'string' || p.initial_role.length > 2000)) fail(422, 'initial_role is creation-only text of at most 2000 UTF-16 code units');
  if (['knowledge', 'memoryMode', 'memory_mode', 'legacyMemory', 'dreaming'].some(key => key in p)) fail(422, 'Memory mode and maintenance budgets are file-only settings');
  for (const key of create ? ['agent_id','display_name'] : ['display_name']) {
    if (typeof p[key] !== 'string' || !p[key].trim()) fail(422, `${key} is required`);
  }
  for (const key of ['skills','tool_allowlist','model_fallbacks']) {
    const field = p[key];
    if (key in p && (!Array.isArray(field) || field.some(item => typeof item !== 'string'))) fail(422, `${key} must be a string list`);
  }
  if (p.approval_mode != null && p.approval_mode !== 'cc' && p.approval_mode !== 'codex') fail(422, 'invalid approval_mode');
  if (p.runtime_mode != null) {
    try { normalizeRuntimeMode(p.runtime_mode); } catch { fail(422, { code: 'invalid_runtime_mode', message: 'invalid runtime_mode' }); }
  }
  if (p.main_runtime != null && !isMainAgentRuntime(p.main_runtime)) fail(422, 'invalid main_runtime');
  if (p.work_mode != null && p.work_mode !== 'single_thread' && p.work_mode !== 'global') fail(422, 'invalid work_mode');
  if ('execution_mode' in p && (p.work_mode === 'single_thread' || !['native','super'].includes(String(p.execution_mode)))) fail(422, 'invalid execution_mode');
  if ('worker_policy' in p) {
    let normalizedPolicy: ReturnType<typeof normalizeAgentWorkerPolicy>;
    try { normalizedPolicy = normalizeAgentWorkerPolicy(p.worker_policy); }
    catch { fail(422, 'invalid worker_policy'); }
    const effectiveMode = create ? (p.work_mode ?? 'global') : p.work_mode;
    if (effectiveMode === 'single_thread' && normalizedPolicy !== null) fail(422, 'invalid worker_policy');
  }
  if (p.skills_selection_mode != null && String(p.skills_selection_mode) !== 'explicit_denylist') fail(422, 'invalid skills_selection_mode');
  if (Array.isArray(p.skills) && p.skills.length > 0 && p.skills_selection_mode !== 'explicit_denylist') fail(422, 'invalid skills_selection_mode');
  if (!create && (typeof p.profile_version !== 'number' || !Number.isInteger(p.profile_version) || p.profile_version < 1)) fail(422, 'invalid profile_version');
  if (p.description != null && typeof p.description !== 'string') fail(422, 'description must be text');
  const mode=p.signature_mode;
  if (mode !== undefined && mode !== 'manual' && mode !== 'auto') fail(422,'invalid signature mode');
  if (mode === 'manual' && (typeof p.description !== 'string' || [...p.description].length>80 || /[\r\n\u2028\u2029]/.test(p.description))) fail(422,'invalid signature');
  if (mode === 'auto' && p.work_mode && p.work_mode !== 'global') fail(422,'automatic signatures require a global agent');
  let fields: AgentConfigurationFields;
  try { fields = parseAgentConfigurationFields({...p,work_mode:p.work_mode ?? undefined,features:p.features ?? undefined}); }
  catch { fail(422, 'invalid configuration fields'); }
  const displayName = p.display_name;
  // Explicitly narrow the required fields rather than asserting an HTTP object
  // to a business type. The earlier checks retain their existing error details.
  if (typeof displayName !== 'string') fail(422, 'invalid configuration fields');
  const proof = runtimeVerification.optional().safeParse(p.runtime_verification);
  if (!proof.success) fail(422,'invalid runtime verification');
  const input = {...fields,...(mode ? {signature_mode:mode} as const : {}), ...(proof.data && {runtime_verification:proof.data}), display_name:displayName,
    // Creation resolves an omitted mode to the product default; an update that
    // omits it keeps the stored mode instead of resetting it.
    work_mode: create
      ? (p.work_mode == null ? 'global' : fields.work_mode)
      : (p.work_mode === null ? null : (p.work_mode === undefined ? undefined : fields.work_mode)),
    features:p.features === null ? null : fields.features,
    ...(typeof p.description === 'string' ? {description:p.description} : {})};
  if (create) {
    if (typeof p.agent_id !== 'string') fail(422, 'agent_id is required');
    const candidate = {...input,agent_id:p.agent_id,...(avatar === undefined ? {} : {avatar_variant:avatar}),...(typeof p.initial_role === 'string' ? {initial_role:p.initial_role} : {})};
    if (!controlHttp.create.bodySchema.safeParse(candidate).success) fail(422, 'invalid configuration fields');
    return candidate;
  }
  if (typeof p.profile_version !== 'number') fail(422, 'invalid profile_version');
  const patch = {...input,profile_version:p.profile_version,...('heartbeat' in p ? {heartbeat:p.heartbeat} : {})};
  if (!controlHttp.configure.bodySchema.safeParse(patch).success) fail(422, 'invalid configuration fields');
  return patch;
}

/** Decode our persisted candidate at its JSON storage boundary, not in each caller. */
export function storedConfigurationCandidate(json: string): ConfigurationCandidate {
  const value: unknown = JSON.parse(json);
  const fields = parseAgentConfigurationFields(value);
  if (!fields.agent_id || !isRecord(value)) throw new Error('Invalid stored configuration candidate');
  for (const key of ['description','owner_id','space_id']) if (value[key] !== undefined && typeof value[key] !== 'string') throw new Error(`Invalid stored configuration ${key}`);
  if (value.node_id != null && typeof value.node_id !== 'string') throw new Error('Invalid stored configuration node');
  if (value.initial_role !== undefined && (typeof value.initial_role !== 'string' || value.initial_role.length > 2000)) throw new Error('Invalid stored initial_role');
  const mode=value.signature_mode;
  if (mode!==undefined && mode!=='manual' && mode!=='auto') throw new Error('Invalid stored signature mode');
  return {...fields,...(mode ? {signature_mode:mode} as const : {}),
    ...(value.runtime_verification !== undefined && {runtime_verification:runtimeVerification.parse(value.runtime_verification)}),
    ...(typeof value.authorization_deadline === 'number' && {authorization_deadline:value.authorization_deadline}),
    agent_id:fields.agent_id,...(value.avatar_variant === undefined ? {} : {avatar_variant:parseAvatarVariant(value.avatar_variant)}),...(typeof value.initial_role === 'string' ? {initial_role:value.initial_role} : {})};
}

/** Read the configured resource identity from the HTTP router, never a Row cast. */
export function controlRouteId(request: {params: unknown}, name: string): string {
  const value = isRecord(request.params) ? request.params[name] : undefined;
  if (typeof value !== 'string') fail(422, `${name} is required`);
  return value;
}

/** Preserve the existing live/mirror default; authorization still distinguishes humans and devices. */
export function configurationSource(request: {query: unknown}): unknown {
  return query(request, controlHttp.config.route).source ?? 'live';
}

/** Validate the optional preset selected by the owner at creation. */
export function parseAvatarVariant(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 23) fail(422, 'invalid_avatar_variant');
  return value;
}
