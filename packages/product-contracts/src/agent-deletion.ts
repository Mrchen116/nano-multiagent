export interface AgentWorkspaceWitness {
  path: string;
  witness: string;
}

export const agentDeletionStates = ['stopping', 'waiting_node', 'deleting', 'failed', 'deleted'] as const;
export type AgentDeletionState = (typeof agentDeletionStates)[number];

export const agentDeletionFailureStages = ['stop', 'plan', 'cleanup'] as const;
export type AgentDeletionFailureStage = (typeof agentDeletionFailureStages)[number];

export interface AgentDeletionIntent {
  agent_id: string;
  operation_id: string;
  revision: number;
  workspace?: AgentWorkspaceWitness;
}

export interface AgentDeletionOperationView {
  operation_id: string;
  state: AgentDeletionState;
  failure_stage?: AgentDeletionFailureStage;
  purged?: boolean;
  error_detail?: string;
  delete_workspace: boolean;
}

export interface AgentDeletionView {
  agent_id: string;
  eligible: boolean;
  requires_stop?: boolean;
  has_pending_config?: boolean;
  reason?: string;
  revision: number;
  profile_version: number;
  workspace?: AgentWorkspaceWitness;
  operation?: AgentDeletionOperationView;
}

/**
 * Determine whether a deletion operation view blocks editing, chat, or lifecycle actions.
 *
 * Pre-purge failures (`state === 'failed'` with `purged === false`) have already rolled
 * back the node fence and remain non-blocking so the assistant stays usable.
 *
 * Args:
 *   operation: Optional deletion operation view from IM.
 *
 * Returns:
 *   `true` when the deletion blocks normal usage or configuration changes.
 */
export function isBlockingAgentDeletionOperation(operation?: AgentDeletionOperationView | null): boolean {
  if (!operation) return false;
  if (operation.state !== 'failed') return true;
  if (operation.purged === false) return false;
  if (operation.purged === undefined && (operation.failure_stage === 'stop' || operation.failure_stage === 'plan')) {
    return false;
  }
  return true;
}

/**
 * Normalize a workspace path for cross-OS equality checks without depending on host `process.platform`.
 *
 * Recognizes Windows drive-letter and UNC paths from syntax, normalizes separators,
 * strips redundant trailing slashes, and folds Windows paths to lowercase.
 *
 * Args:
 *   rawPath: Raw workspace or session working directory string.
 *
 * Returns:
 *   Canonicalized comparison key (empty string for nullish or blank input).
 */
export function normalizeWorkspacePathForMatch(rawPath: string | null | undefined): string {
  if (!rawPath) return '';
  let value = rawPath.trim();
  if (!value) return '';
  const uncExtended = /^\\\\\?\\UNC\\/i.test(value);
  if (uncExtended) {
    value = '\\\\' + value.slice(8);
  } else if (/^\\\\\?\\[A-Za-z]:/.test(value)) {
    value = value.slice(4);
  }
  const isWindowsDrive = /^[A-Za-z]:[\\/]/.test(value) || /^[A-Za-z]:$/.test(value);
  const isUnc = value.startsWith('\\\\') || value.startsWith('//');
  const isWindows = isWindowsDrive || isUnc;
  value = value.replace(/\\/g, '/');
  if (isUnc) {
    value = '//' + value.replace(/^\/+/, '').replace(/\/+/g, '/');
  } else {
    value = value.replace(/\/+/g, '/');
  }
  if (isWindowsDrive) {
    if (value.length > 3) value = value.replace(/\/+$/, '');
    else if (value.length === 2) value = `${value}/`;
  } else if (isUnc) {
    value = value.replace(/\/+$/, '');
  } else if (value.length > 1) {
    value = value.replace(/\/+$/, '');
  }
  return isWindows ? value.toLowerCase() : value;
}
