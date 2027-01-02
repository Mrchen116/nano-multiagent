import { normalizeLegacyScheduleTools } from './capabilities.js';
import { isCollaborationScope } from './collaboration.js';
import { sortedJsonAscii } from './serialization.js';
import { createHash } from 'node:crypto';
import type { PersonalAgentIdentity } from './index.js';
import { isMainAgentRuntime, normalizeAgentWorkerPolicy, normalizeRuntimeMode, type MainAgentRuntime } from './worker-runtimes.js';

const text = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value.trim() : null;
const strings = (value: unknown): string[] => Array.isArray(value) ? value.flatMap(item => text(item) ? [text(item)!] : []) : [];

/** Choose the same default for cold configuration and an edited effort range. */
export function pickDefaultLevel(levels: readonly string[], declared?: string, fallback?: string): string {
  if (declared) {
    if (levels.includes(declared)) return declared;
    if (declared === "none" && levels.includes("off")) return "off";
    throw new Error(`Unsupported default reasoning effort: ${declared}`);
  }
  if (fallback && levels.includes(fallback)) return fallback;
  if (levels.includes("off")) return "off";
  if (levels.includes("none")) return "none";
  if (levels.includes("medium")) return "medium";
  if (levels.includes("high")) return "high";
  return levels[0]!;
}

/** Map retired builtin skill names to their canonical replacement for denylist continuity.
 *
 * Args:
 *   name: Raw skill name from persisted configuration or user input.
 * Returns:
 *   Canonical skill name (`nano-pa-ecosystem` maps to `nano-ecosystem`).
 */
export function normalizeSkillDenylistName(name: string): string {
  const trimmed = name.trim();
  return trimmed === 'nano-pa-ecosystem' ? 'nano-ecosystem' : trimmed;
}

/** Normalize an explicit skill denylist by stripping fixed `skill-creator`, mapping retired aliases, and deduplicating.
 *
 * Args:
 *   names: Raw skill names from persisted configuration or UI payloads.
 * Returns:
 *   Order-preserving canonical denylist without duplicates or `skill-creator`.
 */
export function normalizeSkillDenylist(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of names) {
    const name = normalizeSkillDenylistName(raw);
    if (!name || name === 'skill-creator' || seen.has(name)) continue;
    seen.add(name);
    normalized.push(name);
  }
  return normalized;
}

/** One non-secret configuration representation shared by node and IM. */
export function canonicalAgentConfiguration(payload: Record<string, unknown>) {
  const agentId = text(payload.agent_id) ?? '';
  const scope = payload.collaboration_scope === undefined ? 'team' : payload.collaboration_scope;
  if (!isCollaborationScope(scope)) throw new Error('Invalid collaboration_scope');
  const approvalMode = payload.approval_mode ?? null;
  if (approvalMode !== null && approvalMode !== 'cc' && approvalMode !== 'codex') throw new Error('Invalid approval_mode');
  const runtimeMode = normalizeRuntimeMode(payload.runtime_mode);
  const originalSkills = Array.isArray(payload.skills) ? strings(payload.skills) : null;
  const skills = originalSkills ? normalizeSkillDenylist(originalSkills) : null;
  const rawModeValue = payload.skills_selection_mode;
  let mode: 'explicit_denylist' | null;
  if (rawModeValue === undefined || rawModeValue === null) {
    mode = null;
  } else if (typeof rawModeValue === 'string' && rawModeValue.trim() === 'explicit_denylist') {
    mode = 'explicit_denylist';
  } else {
    throw new Error('Invalid skills_selection_mode');
  }
  if (skills !== null) {
    if (!mode && originalSkills!.length > 0) throw new Error('Invalid skills_selection_mode');
    mode ??= 'explicit_denylist';
  }
  let personal: PersonalAgentIdentity | undefined;
  if (payload.personal_agent != null) {
    const value = payload.personal_agent as Partial<PersonalAgentIdentity>;
    if (!value || typeof value !== 'object' || !text(value.bindingId) || !text(value.ownerId)
      || !text(value.conversationId) || !Number.isSafeInteger(value.epoch) || value.epoch! < 1) {
      throw new Error('Invalid server-issued personal_agent binding');
    }
    personal = { bindingId: value.bindingId!, ownerId: value.ownerId!, conversationId: value.conversationId!, epoch: value.epoch! };
  }
  const heartbeat = text(payload.heartbeat_json);
  let heartbeatJson: string | null = null;
  if (heartbeat) {
    const decoded: unknown = JSON.parse(heartbeat);
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) throw new Error('heartbeat_json must encode an object');
    heartbeatJson = sortedJsonAscii(decoded);
  }
  const workMode = text(payload.work_mode) ?? 'single_thread';
  const rawMainRuntime = payload.main_runtime;
  let mainRuntime: MainAgentRuntime = 'dsh';
  if (rawMainRuntime !== undefined && rawMainRuntime !== null) {
    if (!isMainAgentRuntime(rawMainRuntime)) throw new Error('Invalid main_runtime');
    mainRuntime = rawMainRuntime;
  }
  const execution = payload.execution_mode;
  if (execution !== undefined && (workMode !== 'global' || (execution !== 'native' && execution !== 'super'))) {
    throw new Error('Invalid execution_mode');
  }
  const workerPolicy = normalizeAgentWorkerPolicy(payload.worker_policy);
  if (workMode === 'single_thread' && workerPolicy !== null) {
    throw new Error('Invalid worker_policy: single_thread agents do not support worker_policy');
  }
  return {
    ...(personal ? { personal_agent: personal } : {}),
    // A record without a mode is a pre-existing one: keep normalizing it to
    // single_thread so stored fingerprints and legacy receipts stay stable.
    // New Agent creation resolves its own default to global before this point.
    agent_id: agentId, main_runtime: mainRuntime, runtime_mode: runtimeMode, approval_mode: approvalMode as 'cc' | 'codex' | null, work_mode: workMode,
    ...(workMode === 'global' ? {execution_mode: (execution ?? 'super') as 'native' | 'super'} : {}),
    worker_policy: workerPolicy,
    display_name: text(payload.display_name) ?? agentId, skills, skills_selection_mode: mode,
    tool_allowlist: normalizeLegacyScheduleTools(strings(payload.tool_allowlist)), collaboration_scope: scope,
    default_model: text(payload.default_model), model_fallbacks: strings(payload.model_fallbacks), reasoning_effort: text(payload.reasoning_effort),
    workspace_root: text(payload.workspace_root), heartbeat_json: heartbeatJson,
    features: payload.features && typeof payload.features === 'object' && !Array.isArray(payload.features)
      ? Object.fromEntries(Object.entries(payload.features).filter((pair): pair is [string, boolean] => typeof pair[1] === 'boolean' && !['memory_curation', 'skill_creation'].includes(pair[0]))) : {} as Record<string, boolean>,
  };
}
export type CanonicalAgentConfiguration = ReturnType<typeof canonicalAgentConfiguration>;
/** Empty heartbeat settings and absent settings have the same effective fingerprint. */
export function agentConfigurationFingerprint(payload: Record<string, unknown>): string {
  const canonical = canonicalAgentConfiguration(payload);
  if (canonical.heartbeat_json === '{}') canonical.heartbeat_json = null;
  // Inherited mode, inherited worker_policy, and default dsh main_runtime preserve legacy receipt fingerprints.
  const hashObject: Record<string, unknown> = { ...canonical };
  if (canonical.main_runtime === 'dsh') delete hashObject.main_runtime;
  if (canonical.runtime_mode === null) delete hashObject.runtime_mode;
  if (canonical.approval_mode === null) delete hashObject.approval_mode;
  if (canonical.execution_mode !== 'native') delete hashObject.execution_mode;
  if (canonical.worker_policy === null) delete hashObject.worker_policy;
  return createHash('sha256').update(sortedJsonAscii(hashObject)).digest('hex');
}

/** Fields shared by the IM Agent list and the individual configuration response. */
export interface AgentProfileSummary {
  agent_id: string;
  owner_id: string;
  display_name: string;
  description: string;
  profile_version: number;
  default_model: string | null;
  workspace_root: string | null;
  workspace_is_default: boolean | null;
}
