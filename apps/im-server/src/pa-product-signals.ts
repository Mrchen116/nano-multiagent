import { randomUUID } from 'node:crypto';
import type { ProductSignalImpactedTask, ProductSignalView, ProductSignalsReadResult } from '@nano/product-contracts';
import { all, fail, one, transaction, type Row } from './context.js';
import { humanUserSql } from './identity.js';
import type { PersonalAgents } from './personal-agent.js';

export const DEFAULT_NODE_OFFLINE_GRACE_MS = 5 * 60_000;
export const DEFAULT_URGENT_DEADLINE_HORIZON_MS = 24 * 60 * 60_000;
const DUE_NOTIFY_THROTTLE_MS = 5 * 60_000;

export interface ProductSignalsOptions {
  nodeOfflineGraceMs?: number;
  urgentDeadlineHorizonMs?: number;
}

function lifecycleDesired(db: PersonalAgents['db'], agentId: string): string {
  const row = one(db, 'SELECT desired FROM agent_lifecycle WHERE agent_id=?', agentId);
  return typeof row?.desired === 'string' ? row.desired : 'enabled';
}

function parseIsoMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function impactedTaskSignature(tasks: readonly ProductSignalImpactedTask[]): string {
  return tasks
    .map(task => `${task.ref}:${task.status}:${task.expires_at ?? ''}:${task.next_check_at ?? ''}:${task.has_schedule ? 1 : 0}`)
    .sort()
    .join('|');
}

/**
 * Coalesces internal Crewden product events per `(binding_id, object_key)` for Personal Assistants.
 *
 * Keeps event emission, live permission/work-impact verification, and PA wake gating strictly separated:
 * ordinary changes stay `piggyback`, transient/no-impact disconnects resolve silently, and only sustained
 * node outages affecting active or imminent owner-accessible tasks promote to bounded `urgent` wakes.
 */
export class PaProductSignals {
  nodeOfflineGraceMs: number;
  urgentDeadlineHorizonMs: number;
  private readonly lastDueNotifiedAtMs = new Map<string, number>();

  constructor(private readonly pa: PersonalAgents, options: ProductSignalsOptions = {}) {
    this.nodeOfflineGraceMs = options.nodeOfflineGraceMs ?? DEFAULT_NODE_OFFLINE_GRACE_MS;
    this.urgentDeadlineHorizonMs = options.urgentDeadlineHorizonMs ?? DEFAULT_URGENT_DEADLINE_HORIZON_MS;
  }

  private nowMs(): number {
    return this.pa.ctx.now?.() ?? Date.now();
  }

  private nowIso(ms = this.nowMs()): string {
    return new Date(ms).toISOString();
  }

  private activeOwnerBinding(ownerId: string): Row | undefined {
    return one(
      this.pa.db,
      `SELECT b.* FROM personal_agent_bindings b
       JOIN users u ON u.id=b.owner_user_id
       JOIN agent_profiles a ON a.agent_id=b.agent_id
       WHERE b.owner_id=? AND b.status='active' AND u.membership_status='active' AND a.is_stale=0`,
      ownerId,
    );
  }

  private isBindingEnabled(binding: Row): boolean {
    return lifecycleDesired(this.pa.db, String(binding.agent_id)) === 'enabled';
  }

  /** Compute live active or imminent-deadline tasks assigned to enabled, non-stale agents on nodeId. */
  private computeImpactedTasks(binding: Row, nodeId: string, nowMs: number): ProductSignalImpactedTask[] {
    const agents = all(
      this.pa.db,
      `SELECT a.agent_id FROM agent_profiles a
       LEFT JOIN agent_lifecycle l ON l.agent_id=a.agent_id
       WHERE a.owner_id=? AND a.node_id=? AND a.is_stale=0
         AND COALESCE(l.desired, 'enabled')='enabled'
         AND NOT EXISTS (
           SELECT 1 FROM agent_deletions d WHERE d.agent_id=a.agent_id AND (d.state!='failed' OR d.purged=1)
         )`,
      binding.owner_id,
      nodeId,
    );
    if (!agents.length) return [];
    const agentSet = new Set(agents.map(row => String(row.agent_id)));
    const horizonMs = nowMs + this.urgentDeadlineHorizonMs;
    const graphs = all(this.pa.db, 'SELECT graph_id, conversation_id, document_json FROM task_graphs');
    const impacted: ProductSignalImpactedTask[] = [];
    for (const graph of graphs) {
      const conversationId = String(graph.conversation_id);
      if (!this.pa.sourceAllowed(binding, conversationId)) continue;
      let doc: { nodes?: Array<Record<string, unknown>> };
      try {
        doc = JSON.parse(String(graph.document_json));
      } catch {
        continue;
      }
      for (const node of doc.nodes ?? []) {
        const assignee = node.assignee as { type?: unknown; id?: unknown } | undefined;
        if (assignee?.type !== 'agent' || typeof assignee.id !== 'string' || !agentSet.has(assignee.id)) continue;
        const status = node.status;
        if (status !== 'doing' && status !== 'waiting') continue;
        const wait = (node.wait && typeof node.wait === 'object' ? node.wait : undefined) as Record<string, unknown> | undefined;
        const expiresAt = typeof wait?.expires_at === 'string' ? wait.expires_at : null;
        const nextCheckAt = typeof wait?.next_check_at === 'string' ? wait.next_check_at : null;
        const hasSchedule = typeof wait?.schedule_id === 'string' && wait.schedule_id.trim().length > 0;
        const expiresMs = parseIsoMs(expiresAt);
        const nextCheckMs = parseIsoMs(nextCheckAt);
        const imminent =
          status === 'doing'
          || (expiresMs !== null && expiresMs <= horizonMs)
          || (hasSchedule && (nextCheckMs === null || nextCheckMs <= horizonMs));
        if (!imminent) continue;
        const graphId = String(graph.graph_id);
        const taskNodeId = String(node.id);
        impacted.push({
          ref: `${graphId}:${taskNodeId}`,
          graph_id: graphId,
          node_id: taskNodeId,
          title: typeof node.title === 'string' ? node.title.slice(0, 200) : taskNodeId,
          status,
          assignee_agent_id: assignee.id,
          ...(expiresAt ? { expires_at: expiresAt } : {}),
          ...(nextCheckAt ? { next_check_at: nextCheckAt } : {}),
          ...(hasSchedule ? { has_schedule: true } : {}),
        });
      }
    }
    impacted.sort((a, b) => a.ref.localeCompare(b.ref));
    return impacted;
  }

  /** Resolve any open offline signal immediately when a node is revoked, even if no socket is connected. */
  recordNodeRevoked(nodeId: string): void {
    const node = one(this.pa.db, 'SELECT owner_id FROM nodes WHERE node_id=?', nodeId);
    if (!node?.owner_id) return;
    this.recordNodeStatus(String(node.owner_id), nodeId, 'offline', { reason: 'authority_revoked' });
  }

  /** Record a node status change (online / offline / revoked), coalescing per `(binding_id, node:<id>)`. */
  recordNodeStatus(
    ownerId: string,
    nodeId: string,
    status: string,
    options: { reason?: string; observedAtMs?: number } = {},
  ): void {
    const binding = this.activeOwnerBinding(ownerId);
    if (!binding || String(binding.node_id) === nodeId) return;
    if (status === 'degraded') return;

    const currentMs = this.nowMs();
    const eventMs = options.observedAtMs ?? currentMs;
    const eventIso = this.nowIso(eventMs);
    const nowIso = this.nowIso(currentMs);
    const objectKey = `node:${nodeId}`;
    let wakeVersion: number | null = null;

    transaction(this.pa.db, () => {
      const existing = one(
        this.pa.db,
        'SELECT * FROM pa_product_signals WHERE binding_id=? AND object_key=?',
        binding.binding_id,
        objectKey,
      );
      const existingEventMs = parseIsoMs(existing?.latest_event_at);
      if (existingEventMs !== null && eventMs < existingEventMs) return;

      const node = one(
        this.pa.db,
        'SELECT node_id, alias, node_name, status, revoked_at FROM nodes WHERE node_id=? AND owner_id=?',
        nodeId,
        ownerId,
      );
      const revoked = Boolean(node?.revoked_at) || options.reason === 'authority_revoked';
      if (status === 'online' || revoked) {
        if (existing && existing.status === 'open') {
          this.pa.db
            .prepare(
              `UPDATE pa_product_signals
             SET status='resolved', wake_policy='piggyback', signal_version=signal_version+1,
                 acked_episode_id=NULL, episode_start_version=0, episode_id=NULL, episode_started_at=NULL, eligible_at=NULL,
                 latest_event_at=?, updated_at=?
             WHERE binding_id=? AND object_key=?`,
            )
            .run(eventIso, nowIso, binding.binding_id, objectKey);
        }
        return;
      }
      if (status !== 'offline' || !node) return;

      const impacted = this.computeImpactedTasks(binding, nodeId, currentMs);
      const wakePolicy = impacted.length > 0 ? 'urgent' : 'piggyback';
      const computerName =
        (typeof node.alias === 'string' && node.alias.trim())
        || (typeof node.node_name === 'string' && node.node_name.trim())
        || nodeId;
      const payload = {
        computer_node_id: nodeId,
        computer_name: computerName,
        impacted_tasks: impacted,
      };

      if (!existing || existing.status !== 'open') {
        const nextVersion = existing ? Number(existing.signal_version) + 1 : 1;
        const episodeId = randomUUID();
        const eligibleAt = this.nowIso(eventMs + this.nodeOfflineGraceMs);
        if (wakePolicy === 'urgent' && this.isBindingEnabled(binding)) wakeVersion = nextVersion;
        this.pa.db
          .prepare(
            `INSERT INTO pa_product_signals(
               binding_id, object_key, signal_type, status, wake_policy, signal_version, notified_version, acked_version,
               acked_episode_id, episode_start_version, episode_id, episode_started_at, eligible_at, coalesced_changes, latest_event_at, payload_json, updated_at
             ) VALUES(?,?,'node.offline','open',?,?,?,COALESCE(?,0),NULL,?,?,?,?,1,?,?,?)
             ON CONFLICT(binding_id, object_key) DO UPDATE SET
               status='open', wake_policy=excluded.wake_policy, signal_version=excluded.signal_version,
               notified_version=excluded.notified_version, acked_episode_id=NULL,
               episode_start_version=excluded.episode_start_version, episode_id=excluded.episode_id,
               episode_started_at=excluded.episode_started_at, eligible_at=excluded.eligible_at,
               coalesced_changes=1, latest_event_at=excluded.latest_event_at,
               payload_json=excluded.payload_json, updated_at=excluded.updated_at`,
          )
          .run(
            binding.binding_id,
            objectKey,
            wakePolicy,
            nextVersion,
            Number(existing?.notified_version ?? 0),
            existing ? Number(existing.acked_version) : 0,
            nextVersion,
            episodeId,
            eventIso,
            eligibleAt,
            eventIso,
            JSON.stringify(payload),
            nowIso,
          );
        return;
      }

      const prevPayload = JSON.parse(String(existing.payload_json)) as { impacted_tasks?: ProductSignalImpactedTask[] };
      const changed =
        existing.wake_policy !== wakePolicy
        || impactedTaskSignature(prevPayload.impacted_tasks ?? []) !== impactedTaskSignature(impacted);
      const nextVersion = changed ? Number(existing.signal_version) + 1 : Number(existing.signal_version);
      const alreadyWoken = Boolean(existing.episode_id && existing.acked_episode_id === existing.episode_id);
      if (
        !alreadyWoken
        && wakePolicy === 'urgent'
        && nextVersion > Number(existing.notified_version)
        && this.isBindingEnabled(binding)
      ) {
        wakeVersion = nextVersion;
      }
      this.pa.db
        .prepare(
          `UPDATE pa_product_signals
           SET wake_policy=?, signal_version=?, coalesced_changes=coalesced_changes+1,
               latest_event_at=?, payload_json=?, updated_at=?
           WHERE binding_id=? AND object_key=?`,
        )
        .run(wakePolicy, nextVersion, eventIso, JSON.stringify(payload), nowIso, binding.binding_id, objectKey);
    });

    if (wakeVersion !== null && this.pa.wake(binding)) {
      this.markNotified(binding, [{ object_key: objectKey, signal_version: wakeVersion }]);
    }
  }

  /** Re-evaluate open offline-node signals when tasks are created or reassigned onto an offline node. */
  onTasksChanged(agentIds: readonly string[]): void {
    if (!agentIds.length) return;
    const placeholders = agentIds.map(() => '?').join(',');
    const rows = all(
      this.pa.db,
      `SELECT DISTINCT n.owner_id, n.node_id
       FROM agent_profiles a
       JOIN nodes n ON n.node_id=a.node_id AND n.owner_id=a.owner_id
       WHERE a.agent_id IN (${placeholders}) AND a.is_stale=0 AND n.status='offline' AND n.revoked_at IS NULL`,
      ...agentIds,
    );
    for (const row of rows) {
      this.reevaluateOfflineNode(String(row.owner_id), String(row.node_id));
    }
  }

  private reevaluateOfflineNode(ownerId: string, nodeId: string): void {
    const binding = this.activeOwnerBinding(ownerId);
    if (!binding || String(binding.node_id) === nodeId) return;
    const objectKey = `node:${nodeId}`;
    const currentMs = this.nowMs();
    const nowIso = this.nowIso(currentMs);
    let wakeVersion: number | null = null;

    transaction(this.pa.db, () => {
      const existing = one(
        this.pa.db,
        "SELECT * FROM pa_product_signals WHERE binding_id=? AND object_key=? AND status='open'",
        binding.binding_id,
        objectKey,
      );
      if (!existing) return;
      const node = one(
        this.pa.db,
        'SELECT node_id, alias, node_name, status, revoked_at FROM nodes WHERE node_id=? AND owner_id=?',
        nodeId,
        ownerId,
      );
      if (!node || node.status !== 'offline' || node.revoked_at) {
        this.pa.db
          .prepare(
            `UPDATE pa_product_signals
             SET status='resolved', wake_policy='piggyback', signal_version=signal_version+1,
                 acked_episode_id=NULL, episode_start_version=0, episode_id=NULL, episode_started_at=NULL, eligible_at=NULL, updated_at=?
             WHERE binding_id=? AND object_key=?`,
          )
          .run(nowIso, binding.binding_id, objectKey);
        return;
      }
      const impacted = this.computeImpactedTasks(binding, nodeId, currentMs);
      const wakePolicy = impacted.length > 0 ? 'urgent' : 'piggyback';
      const prevPayload = JSON.parse(String(existing.payload_json)) as { impacted_tasks?: ProductSignalImpactedTask[]; computer_name?: string };
      const changed =
        existing.wake_policy !== wakePolicy
        || impactedTaskSignature(prevPayload.impacted_tasks ?? []) !== impactedTaskSignature(impacted);
      if (!changed) return;
      const nextVersion = Number(existing.signal_version) + 1;
      const computerName =
        (typeof node.alias === 'string' && node.alias.trim())
        || (typeof node.node_name === 'string' && node.node_name.trim())
        || nodeId;
      const alreadyWoken = Boolean(existing.episode_id && existing.acked_episode_id === existing.episode_id);
      if (!alreadyWoken && wakePolicy === 'urgent' && this.isBindingEnabled(binding)) {
        wakeVersion = nextVersion;
      }
      this.pa.db
        .prepare(
          `UPDATE pa_product_signals
           SET wake_policy=?, signal_version=?, payload_json=?, updated_at=?
           WHERE binding_id=? AND object_key=?`,
        )
        .run(
          wakePolicy,
          nextVersion,
          JSON.stringify({ computer_node_id: nodeId, computer_name: computerName, impacted_tasks: impacted }),
          nowIso,
          binding.binding_id,
          objectKey,
        );
    });

    if (wakeVersion !== null && this.pa.wake(binding)) {
      this.markNotified(binding, [{ object_key: objectKey, signal_version: wakeVersion }]);
    }
  }

  private currentPendingApplicantIds(): string[] {
    const rows = all(
      this.pa.db,
      `SELECT id FROM users WHERE membership_status='pending' AND ${humanUserSql('users')} ORDER BY id`,
    );
    return rows.map(row => String(row.id));
  }

  /** Sync coalesced `team:join_requests` clues for all active PA bindings; never fires extra wakes. */
  syncTeamJoinRequests(observedAtMs?: number): void {
    const currentMs = this.nowMs();
    const eventMs = observedAtMs ?? currentMs;
    const eventIso = this.nowIso(eventMs);
    const nowIso = this.nowIso(currentMs);
    const pendingIds = this.currentPendingApplicantIds();
    const pendingCount = pendingIds.length;
    const fingerprint = pendingIds.join(',');
    const objectKey = 'team:join_requests';

    transaction(this.pa.db, () => {
      const bindings = all(
        this.pa.db,
        `SELECT b.binding_id, u.membership_status, u.is_company_admin
         FROM personal_agent_bindings b
         JOIN users u ON u.id=b.owner_user_id
         WHERE b.status='active'`,
      );
      for (const b of bindings) {
        const isAdmin = b.membership_status === 'active' && Boolean(b.is_company_admin);
        if (!isAdmin) {
          this.pa.db
            .prepare('DELETE FROM pa_product_signals WHERE binding_id=? AND object_key=?')
            .run(b.binding_id, objectKey);
          continue;
        }
        const existing = one(
          this.pa.db,
          'SELECT * FROM pa_product_signals WHERE binding_id=? AND object_key=?',
          b.binding_id,
          objectKey,
        );
        const existingEventMs = parseIsoMs(existing?.latest_event_at);
        if (existingEventMs !== null && eventMs < existingEventMs) continue;

        if (pendingCount === 0) {
          if (existing && existing.status === 'open') {
            this.pa.db
              .prepare(
                `UPDATE pa_product_signals
                 SET status='resolved', signal_version=signal_version+1,
                     latest_event_at=?, payload_json=?, updated_at=?
                 WHERE binding_id=? AND object_key=?`,
              )
              .run(eventIso, JSON.stringify({ pending_count: 0, pending_fingerprint: '' }), nowIso, b.binding_id, objectKey);
          }
          continue;
        }

        const prevPayload = existing ? (JSON.parse(String(existing.payload_json)) as { pending_fingerprint?: string }) : undefined;
        if (existing?.status === 'open' && prevPayload?.pending_fingerprint === fingerprint) continue;

        const nextVersion = existing ? Number(existing.signal_version) + 1 : 1;
        const coalesced = existing?.status === 'open' ? Number(existing.coalesced_changes) + 1 : 1;
        this.pa.db
          .prepare(
            `INSERT INTO pa_product_signals(
               binding_id, object_key, signal_type, status, wake_policy, signal_version, notified_version, acked_version,
               coalesced_changes, latest_event_at, payload_json, updated_at
             ) VALUES(?,?,'team.join_requests','open','piggyback',?,0,COALESCE(?,0),?,?,?,?)
             ON CONFLICT(binding_id, object_key) DO UPDATE SET
               status='open', wake_policy='piggyback', signal_version=excluded.signal_version,
               coalesced_changes=excluded.coalesced_changes, latest_event_at=excluded.latest_event_at,
               payload_json=excluded.payload_json, updated_at=excluded.updated_at`,
          )
          .run(
            b.binding_id,
            objectKey,
            nextVersion,
            existing ? Number(existing.acked_version) : 0,
            coalesced,
            eventIso,
            JSON.stringify({ pending_count: pendingCount, pending_fingerprint: fingerprint }),
            nowIso,
          );
      }
    });
  }

  /** Eagerly purge admin-restricted team join request clues when a user loses active admin authority. */
  revokeAdminForUser(userId: string): void {
    this.pa.db
      .prepare(
        `DELETE FROM pa_product_signals
         WHERE object_key='team:join_requests'
           AND binding_id IN (SELECT binding_id FROM personal_agent_bindings WHERE owner_user_id=?)`,
      )
      .run(userId);
  }

  /**
   * Return urgent signals that still need a gateway wake for an unwoken episode
   * (either unseen `signal_version > notified_version` or past grace window `eligible_at <= now`).
   */
  pendingUrgentWakeKeys(binding: Row): Array<{ object_key: string; signal_version: number }> {
    if (!this.isBindingEnabled(binding)) return [];
    const currentMs = this.nowMs();
    const openNodes = all(
      this.pa.db,
      "SELECT object_key FROM pa_product_signals WHERE binding_id=? AND signal_type='node.offline' AND status='open'",
      binding.binding_id,
    );
    for (const row of openNodes) {
      const nodeId = String(row.object_key).replace(/^node:/, '');
      if (nodeId) this.reevaluateOfflineNode(String(binding.owner_id), nodeId);
    }

    const keys: Array<{ object_key: string; signal_version: number }> = [];
    const urgents = all(
      this.pa.db,
      `SELECT object_key, signal_version, notified_version, acked_version, acked_episode_id, episode_id, eligible_at
       FROM pa_product_signals
       WHERE binding_id=? AND status='open' AND wake_policy='urgent'`,
      binding.binding_id,
    );
    for (const row of urgents) {
      const episodeId = typeof row.episode_id === 'string' && row.episode_id ? row.episode_id : null;
      if (episodeId && row.acked_episode_id === episodeId) continue;
      const version = Number(row.signal_version);
      const notified = Number(row.notified_version);
      const acked = Number(row.acked_version);
      const eligibleMs = parseIsoMs(row.eligible_at);
      const unseen = version > notified;
      const key = String(row.object_key);
      const throttleKey = `${String(binding.binding_id)}:${key}`;
      const lastDueAt = this.lastDueNotifiedAtMs.get(throttleKey);
      const dueThrottled = lastDueAt !== undefined && currentMs - lastDueAt < DUE_NOTIFY_THROTTLE_MS;
      const dueUnacked = eligibleMs !== null && eligibleMs <= currentMs && acked < version && !dueThrottled;
      if (unseen || dueUnacked) {
        keys.push({ object_key: key, signal_version: version });
      }
    }
    return keys;
  }

  /** Advance notified_version only after IM actually delivered a wakeup frame to an online PA node. */
  markNotified(binding: Row, entries: ReadonlyArray<{ object_key: string; signal_version: number }>): void {
    if (!entries.length) return;
    const nowMs = this.nowMs();
    transaction(this.pa.db, () => {
      const stmt = this.pa.db.prepare(
        'UPDATE pa_product_signals SET notified_version=max(notified_version, ?) WHERE binding_id=? AND object_key=?',
      );
      for (const entry of entries) {
        stmt.run(entry.signal_version, binding.binding_id, entry.object_key);
        this.lastDueNotifiedAtMs.set(`${String(binding.binding_id)}:${entry.object_key}`, nowMs);
      }
    });
  }

  /** Check whether an enabled PA has an unwoken urgent signal that needs a gateway wakeup. */
  hasPendingUrgentWake(binding: Row): boolean {
    return this.pendingUrgentWakeKeys(binding).length > 0;
  }

  /** Live permission-verified projection of pending product clues for an authenticated PA node. */
  read(principal: Row, args: Row): ProductSignalsReadResult {
    const binding = this.pa.authority(principal, args);
    if (!this.isBindingEnabled(binding)) {
      return { signals: [], resolved_object_keys: [], revoked_object_keys: [], next_eligible_at: null };
    }
    const currentMs = this.nowMs();
    const nowIso = this.nowIso(currentMs);
    const signals: ProductSignalView[] = [];
    const resolvedKeys: string[] = [];
    const revokedKeys: string[] = [];
    let earliestEligibleMs: number | null = null;

    transaction(this.pa.db, () => {
      const owner = one(
        this.pa.db,
        'SELECT id, membership_status, is_company_admin FROM users WHERE id=?',
        binding.owner_user_id,
      );
      const isAdmin = owner?.membership_status === 'active' && Boolean(owner.is_company_admin);
      const rows = all(
        this.pa.db,
        'SELECT * FROM pa_product_signals WHERE binding_id=? ORDER BY object_key ASC',
        binding.binding_id,
      );

      for (const row of rows) {
        const objectKey = String(row.object_key);
        const signalType = String(row.signal_type);
        const version = Number(row.signal_version);
        const acked = Number(row.acked_version);

        if (signalType === 'team.join_requests') {
          if (!isAdmin) {
            this.pa.db
              .prepare('DELETE FROM pa_product_signals WHERE binding_id=? AND object_key=?')
              .run(binding.binding_id, objectKey);
            revokedKeys.push(objectKey);
            continue;
          }
          const pendingIds = this.currentPendingApplicantIds();
          if (pendingIds.length === 0) {
            if (row.status === 'open') {
              this.pa.db
                .prepare(
                  `UPDATE pa_product_signals
                   SET status='resolved', signal_version=signal_version+1, acked_version=signal_version+1,
                       payload_json=?, updated_at=?
                   WHERE binding_id=? AND object_key=?`,
                )
                .run(JSON.stringify({ pending_count: 0, pending_fingerprint: '' }), nowIso, binding.binding_id, objectKey);
              resolvedKeys.push(objectKey);
            } else if (version > acked) {
              this.pa.db
                .prepare('UPDATE pa_product_signals SET acked_version=signal_version WHERE binding_id=? AND object_key=?')
                .run(binding.binding_id, objectKey);
              resolvedKeys.push(objectKey);
            }
            continue;
          }
          if (row.status !== 'open') {
            if (version > acked) {
              this.pa.db
                .prepare('UPDATE pa_product_signals SET acked_version=signal_version WHERE binding_id=? AND object_key=?')
                .run(binding.binding_id, objectKey);
              resolvedKeys.push(objectKey);
            }
            continue;
          }
          if (version > acked) {
            signals.push({
              object_key: objectKey,
              signal_type: 'team.join_requests',
              signal_version: version,
              wake_policy: 'piggyback',
              pending_count: pendingIds.length,
              coalesced_changes: Number(row.coalesced_changes),
              latest_event_at: String(row.latest_event_at),
            });
          }
          continue;
        }

        if (signalType === 'node.offline') {
          const nodeId = objectKey.replace(/^node:/, '');
          const node = one(
            this.pa.db,
            'SELECT node_id, alias, node_name, status, revoked_at FROM nodes WHERE node_id=? AND owner_id=?',
            nodeId,
            binding.owner_id,
          );
          if (!node || node.revoked_at || nodeId === String(binding.node_id) || node.status !== 'offline') {
            if (row.status === 'open') {
              this.pa.db
                .prepare(
                  `UPDATE pa_product_signals
                   SET status='resolved', wake_policy='piggyback', signal_version=signal_version+1,
                       acked_version=signal_version+1, acked_episode_id=NULL, episode_start_version=0,
                       episode_id=NULL, episode_started_at=NULL, eligible_at=NULL, updated_at=?
                   WHERE binding_id=? AND object_key=?`,
                )
                .run(nowIso, binding.binding_id, objectKey);
              resolvedKeys.push(objectKey);
            } else if (version > acked) {
              this.pa.db
                .prepare('UPDATE pa_product_signals SET acked_version=signal_version WHERE binding_id=? AND object_key=?')
                .run(binding.binding_id, objectKey);
              resolvedKeys.push(objectKey);
            }
            continue;
          }
          if (row.status !== 'open') {
            if (version > acked) {
              this.pa.db
                .prepare('UPDATE pa_product_signals SET acked_version=signal_version WHERE binding_id=? AND object_key=?')
                .run(binding.binding_id, objectKey);
              resolvedKeys.push(objectKey);
            }
            continue;
          }
          const impacted = this.computeImpactedTasks(binding, nodeId, currentMs);
          const computerName =
            (typeof node.alias === 'string' && node.alias.trim())
            || (typeof node.node_name === 'string' && node.node_name.trim())
            || nodeId;
          const wakePolicy = impacted.length > 0 ? 'urgent' : 'piggyback';
          let effectiveVersion = version;
          const prevPayload = JSON.parse(String(row.payload_json)) as { impacted_tasks?: ProductSignalImpactedTask[] };
          if (
            row.wake_policy !== wakePolicy
            || impactedTaskSignature(prevPayload.impacted_tasks ?? []) !== impactedTaskSignature(impacted)
          ) {
            effectiveVersion = version + 1;
            this.pa.db
              .prepare(
                `UPDATE pa_product_signals
                 SET wake_policy=?, signal_version=?, payload_json=?, updated_at=?
                 WHERE binding_id=? AND object_key=?`,
              )
              .run(
                wakePolicy,
                effectiveVersion,
                JSON.stringify({ computer_node_id: nodeId, computer_name: computerName, impacted_tasks: impacted }),
                nowIso,
                binding.binding_id,
                objectKey,
              );
          }
          // Sustained offline with zero active/imminent tasks stays quiet (no noise clue or wake).
          if (impacted.length === 0) continue;

          const eligibleMs = parseIsoMs(row.eligible_at);
          if (eligibleMs !== null && currentMs < eligibleMs) {
            if (earliestEligibleMs === null || eligibleMs < earliestEligibleMs) earliestEligibleMs = eligibleMs;
            continue;
          }
          if (effectiveVersion > acked) {
            const episodeId = String(row.episode_id);
            const episodeAlreadyAcked =
              typeof row.acked_episode_id === 'string' && row.acked_episode_id === episodeId;
            signals.push({
              object_key: objectKey,
              signal_type: 'node.offline',
              signal_version: effectiveVersion,
              wake_policy: episodeAlreadyAcked ? 'piggyback' : 'urgent',
              episode_id: episodeId,
              offline_since: String(row.episode_started_at ?? row.latest_event_at),
              eligible_at: String(row.eligible_at ?? row.latest_event_at),
              computer_node_id: nodeId,
              computer_name: computerName,
              coalesced_changes: Number(row.coalesced_changes),
              latest_event_at: String(row.latest_event_at),
              impacted_tasks: impacted,
            });
          }
        }
      }

      // If owner is not admin and no row existed, still return revoked key if caller had cached state?
      // Non-admin with no row needs no extra hint; revokedKeys covers any row that existed upon revocation.
      if (!isAdmin && !revokedKeys.includes('team:join_requests')) {
        revokedKeys.push('team:join_requests');
      }
    });

    return {
      signals,
      resolved_object_keys: resolvedKeys,
      revoked_object_keys: revokedKeys,
      next_eligible_at: earliestEligibleMs !== null ? this.nowIso(earliestEligibleMs) : null,
    };
  }

  /** Monotonically advance acked_version for delivered product signal versions (out-of-order safe). */
  ack(principal: Row, args: Row): { acknowledged: Array<{ object_key: string; signal_version: number }> } {
    const binding = this.pa.authority(principal, args);
    if (!Array.isArray(args.receipts)) fail(422, 'invalid_product_signal_ack');
    const acknowledged: Array<{ object_key: string; signal_version: number }> = [];
    transaction(this.pa.db, () => {
      for (const raw of args.receipts as Array<Record<string, unknown>>) {
        const objectKey = typeof raw?.object_key === 'string' && raw.object_key.trim() ? raw.object_key : null;
        const version = typeof raw?.signal_version === 'number' && Number.isInteger(raw.signal_version) && raw.signal_version > 0
          ? raw.signal_version
          : null;
        if (!objectKey || version === null) fail(422, 'invalid_product_signal_ack');
        const row = one(
          this.pa.db,
          'SELECT status, signal_version, acked_version, episode_start_version, episode_id, acked_episode_id FROM pa_product_signals WHERE binding_id=? AND object_key=?',
          binding.binding_id,
          objectKey,
        );
        if (!row) continue;
        const clamped = Math.min(version, Number(row.signal_version));
        const nextAcked = Math.max(Number(row.acked_version), clamped);
        const episodeStartVersion = Number(row.episode_start_version ?? 0);
        const nextAckedEpisode =
          row.status === 'open'
          && typeof row.episode_id === 'string'
          && row.episode_id
          && episodeStartVersion > 0
          && clamped >= episodeStartVersion
            ? row.episode_id
            : row.acked_episode_id;
        this.pa.db
          .prepare('UPDATE pa_product_signals SET acked_version=?, acked_episode_id=? WHERE binding_id=? AND object_key=?')
          .run(nextAcked, nextAckedEpisode ?? null, binding.binding_id, objectKey);
        acknowledged.push({ object_key: objectKey, signal_version: nextAcked });
      }
    });
    return { acknowledged };
  }
}
