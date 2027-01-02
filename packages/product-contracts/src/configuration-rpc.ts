import type {CapabilityBlock} from './capabilities.js';
import { isCollaborationScope, type CollaborationScope } from './collaboration.js';
import type { PersonalAgentIdentity } from './personal-agent.js';
import { isMainAgentRuntime, normalizeAgentWorkerPolicy, type AgentWorkerPolicy, type MainAgentRuntime } from './worker-runtimes.js';

/** Public configuration fields carried by the existing node configuration protocol.
 *
 * Optional fields preserve older nodes and partial live snapshots. This is a wire
 * projection, not a runtime configuration and not an IM database record.
 */
export type AgentConfigurationFields = {
  agent_id?: string;
  main_runtime?: MainAgentRuntime;
  runtime_mode?: string | null;
  display_name?: string | null;
  skills?: string[] | null;
  skills_selection_mode?: 'explicit_denylist' | null;
  tool_allowlist?: string[];
  collaboration_scope?: CollaborationScope;
  default_model?: string | null;
  model_fallbacks?: string[];
  reasoning_effort?: string | null;
  approval_mode?: 'cc' | 'codex' | null;
  work_mode?: string;
  execution_mode?: 'native' | 'super';
  worker_policy?: AgentWorkerPolicy | null;
  workspace_root?: string | null;
  features?: Record<string, boolean>;
  heartbeat_json?: string | null;
  personal_agent?: PersonalAgentIdentity;
  workspace_is_default?: boolean | null;
  confirm_existing_workspace?: boolean;
  confirm_scope_widen?: boolean;
  confirm_runtime_switch?: boolean;
  create_operation_id?: string;
};

/** Durable intent identity is separate from the transport request identity. */
export interface ConfigurationIntent {
  runtime_verification?: {ticket:string;allow_unverified?:boolean};
  authorization_deadline?:number;
  authorization_timeout_ms?:number;
  /** One-time creation input, never a saved Agent configuration field. */
  initial_role?: string;
  operation_id: string;
  candidate_fingerprint: string;
  expected_previous_fingerprint: string | null;
  agent: AgentConfigurationFields & { agent_id: string };
}

/** Unconfirmed receipts intentionally allow missing fields for recovery. */
export interface ConfigurationResult {
  operation_id?: string;
  candidate_fingerprint?: string;
  status?: string;
  reason?: 'applying' | 'waiting_idle';
  mode_apply_timing?: 'immediate' | 'next_turn';
  agent?: AgentConfigurationFields | null;
  error_code?: string;
  message?: string;
  blocks?: CapabilityBlock[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string';
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(text);
const boolean = (value: unknown): value is boolean => typeof value === 'boolean';
const nullableText = (value: unknown) => value === null || text(value);
function field(value: Record<string, unknown>, key: keyof AgentConfigurationFields, valid: (value: unknown) => boolean): void {
  if (value[key] !== undefined && !valid(value[key])) throw new Error(`Invalid configuration field: ${key}`);
}
function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('Configuration must be an object');
  return value;
}

/** Validate consumed configuration fields without normalizing or dropping wire metadata. */
export function parseAgentConfigurationFields(value: unknown): AgentConfigurationFields {
  const p = record(value);
  for (const key of ['agent_id','work_mode','create_operation_id'] as const) field(p, key, text);
  for (const key of ['display_name','default_model','reasoning_effort','workspace_root','heartbeat_json','runtime_mode'] as const) field(p, key, nullableText);
  field(p, 'skills_selection_mode', value => value === null || value === 'explicit_denylist');
  for (const key of ['tool_allowlist','model_fallbacks'] as const) field(p, key, strings);
  field(p, 'collaboration_scope', isCollaborationScope);
  field(p, 'skills', value => value === null || strings(value));
  if (Array.isArray(p.skills) && p.skills.length > 0 && p.skills_selection_mode !== 'explicit_denylist') {
    throw new Error('Invalid configuration field: skills_selection_mode');
  }
  field(p, 'main_runtime', value => value === null || isMainAgentRuntime(value));
  field(p, 'approval_mode', value => value === null || value === 'cc' || value === 'codex');
  field(p, 'execution_mode', value => value === 'native' || value === 'super');
  field(p, 'worker_policy', value => {
    try { normalizeAgentWorkerPolicy(value); return true; } catch { return false; }
  });
  field(p, 'features', value => isRecord(value) && Object.values(value).every(boolean));
  field(p, 'workspace_is_default', value => value === null || boolean(value));
  field(p, 'confirm_existing_workspace', boolean);
  field(p, 'confirm_scope_widen', boolean);
  field(p, 'confirm_runtime_switch', boolean);
  field(p, 'personal_agent', value => isRecord(value) && text(value.bindingId) && text(value.ownerId)
    && text(value.conversationId) && Number.isSafeInteger(value.epoch) && Number(value.epoch) > 0);
  // The assertion follows checks for every field in the public projection. Extra
  // node metadata remains on the original object for durable receipt fidelity.
  return p as AgentConfigurationFields;
}

// A managed Windows cold worker loads the installed DSH and Nano bundles before mounting a candidate.
// Bound cold-start fallback (startupMs + managedWorkerMs) to 3 minutes (180s) instead of 30+ minutes,
// and fail fast on resident inspection hits at 30s so wedged workers are evicted promptly.
const windowsInspectionStartupMs = 150_000;

/** Bound managed startup, workspace inspection, resident hits, cleanup and the enclosing RPC separately. */
export function inspectionTimeouts(windows: boolean, _nodeCatalog = false) {
  if (!windows) {
    // Managed POSIX inspections (creation, existing agent settings, and capability save validation)
    // share bounded module-loading progress protection: stalled startups still fail at workerMs (7s),
    // while active loading under local CPU pressure gets up to 20s before the 7s execution budget.
    const startupMs = 20_000, workerMs = 7_000, residentMs = 15_000, cleanupMs = 500;
    const nodeMs = startupMs + workerMs + 2 * cleanupMs;
    return {startupMs, managedWorkerMs: workerMs, workerMs, residentMs, cleanupMs, nodeMs, rpcMs: nodeMs + 1_000};
  }
  const managedWorkerMs = 30_000, workerMs = 30_000, residentMs = 30_000, cleanupMs = 10_000;
  // A retry may wait for its cancelled predecessor to release, then reclaim its own worker.
  const nodeMs = windowsInspectionStartupMs + managedWorkerMs + 2 * cleanupMs + 5_000;
  return {startupMs: windowsInspectionStartupMs, managedWorkerMs, workerMs, residentMs, cleanupMs, nodeMs, rpcMs: nodeMs + 5_000};
}
