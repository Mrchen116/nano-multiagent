import type { DatabaseSync } from 'node:sqlite';
import { deriveAgentLifecycleFlags } from '@nano/product-contracts/agent-health';
import { one, type Row } from './context.js';

/** Canonical SQL projection for effective node status, forcing revoked nodes offline. */
export function nodeStatusSql(nodeAlias: string): string {
  return `CASE WHEN ${nodeAlias}.revoked_at IS NOT NULL THEN 'offline' ELSE COALESCE(${nodeAlias}.status,'offline') END`;
}

/** Canonical SQL projection for confirmed disabled lifecycle state. */
export function lifecycleDisabledSql(lifecycleAlias: string): string {
  return `COALESCE(${lifecycleAlias}.desired='disabled' AND ${lifecycleAlias}.observed='disabled' AND ${lifecycleAlias}.applied_revision=${lifecycleAlias}.revision, 0)`;
}

/** Canonical SQL projection for in-progress stopping lifecycle state (disable requested, not yet confirmed). */
export function lifecycleStoppingSql(lifecycleAlias: string): string {
  return `COALESCE(${lifecycleAlias}.desired='disabled' AND NOT (${lifecycleAlias}.observed='disabled' AND ${lifecycleAlias}.applied_revision=${lifecycleAlias}.revision), 0)`;
}

/** Canonical SQL projection for PA runtime unavailability on an active binding. */
export function paRuntimeUnavailableSql(bindingAlias: string, runtimeAlias: string): string {
  return `COALESCE(${bindingAlias}.status='active' AND ${runtimeAlias}.available=0, 0)`;
}

export interface AgentStatusSignals {
  lifecycle_disabled: boolean;
  lifecycle_stopping: boolean;
  runtime_unavailable: boolean;
}

/**
 * Read canonical lifecycle and PA runtime availability signals for one Agent from SQLite.
 *
 * Args:
 *   db: IM business database.
 *   agentId: Product Agent identifier.
 * Returns:
 *   Consistent `{ lifecycle_disabled, lifecycle_stopping, runtime_unavailable }` flags.
 */
export function readAgentStatusSignals(db: DatabaseSync, agentId: string): AgentStatusSignals {
  const row = one(
    db,
    `SELECT l.desired, l.observed, l.revision, l.applied_revision,
        ${paRuntimeUnavailableSql('pb', 'prs')} AS runtime_unavailable
      FROM agent_profiles ap
      LEFT JOIN agent_lifecycle l ON l.agent_id=ap.agent_id
      LEFT JOIN personal_agent_bindings pb ON pb.agent_id=ap.agent_id
      LEFT JOIN pa_runtime_status prs ON prs.binding_id=pb.binding_id AND prs.node_epoch=pb.node_epoch
      WHERE ap.agent_id=?`,
    agentId,
  );
  const { lifecycle_disabled, lifecycle_stopping } = deriveAgentLifecycleFlags(row);
  return {
    lifecycle_disabled,
    lifecycle_stopping,
    runtime_unavailable: !!row?.runtime_unavailable,
  };
}

/** Return true when the Agent has a persisted disable intent (stopping or confirmed disabled). */
export function isAgentDisableRequested(db: DatabaseSync, agentId: string): boolean {
  const row = one(db, 'SELECT desired FROM agent_lifecycle WHERE agent_id=?', agentId);
  return row?.desired === 'disabled';
}

/**
 * Resolve `node.state` for `GET /im/v1/agents/:agent_id/settings`, preserving node `'degraded'` when connected.
 *
 * Args:
 *   db: IM business database.
 *   profile: Agent profile row carrying `node_id`.
 *   isLiveConnected: Whether a valid live gateway socket is currently open for this node.
 * Returns:
 *   `'unknown' | 'offline' | 'degraded' | 'online'`.
 */
export function settingsNodeState(
  db: DatabaseSync,
  profile: Row,
  isLiveConnected: boolean,
): 'unknown' | 'offline' | 'degraded' | 'online' {
  if (!profile.node_id) return 'unknown';
  if (!isLiveConnected) return 'offline';
  const node = one(db, 'SELECT status, revoked_at FROM nodes WHERE node_id=?', profile.node_id);
  if (node?.revoked_at) return 'offline';
  if (node?.status === 'degraded') return 'degraded';
  return 'online';
}
