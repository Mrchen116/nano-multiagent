import type { DatabaseSync } from 'node:sqlite';
import type { ProductSignalView, ProductSignalsReadResult } from '@nano/product-contracts';
import { formatZonedIso } from './proactive-coordinator.js';
import { writeTransaction } from './sqlite.js';

export type ProductClueDeliveryMode =
  | 'urgent_wake'
  | 'piggyback_inbox'
  | 'piggyback_proactive_review'
  | 'piggyback_proactive_nightly'
  | 'piggyback_schedule';

export interface ProductSignalReceipt {
  object_key: string;
  signal_version: number;
}

interface StoredProductSignalRow {
  agent_id: string;
  object_key: string;
  last_seen_version: number;
  delivered_version: number;
  woken_episode_id: string | null;
  payload_json: string;
  updated_at: number;
}

function parseIsoMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function formatLocalTimestamp(iso: string | null | undefined, timeZone: string): string | undefined {
  if (!iso) return undefined;
  const ms = parseIsoMs(iso);
  return ms === null ? iso : formatZonedIso(ms, timeZone);
}

/**
 * Node-local durable cache and monotonic delivery tracker for PA internal product signals.
 *
 * Enforces out-of-order rejection (`signal_version < last_seen_version`), immediate cleanup
 * on `resolved_object_keys` / `revoked_object_keys`, at-most-once urgent wake per offline episode,
 * and clean model-visible `<product-event-clues>` rendering.
 */
export class ProductSignalStore {
  constructor(private readonly db: DatabaseSync) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS pa_product_signals (
        agent_id TEXT NOT NULL,
        object_key TEXT NOT NULL,
        last_seen_version INTEGER NOT NULL DEFAULT 0,
        delivered_version INTEGER NOT NULL DEFAULT 0,
        woken_episode_id TEXT,
        payload_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (agent_id, object_key)
      );
      CREATE TABLE IF NOT EXISTS pa_product_signal_schedule (
        agent_id TEXT PRIMARY KEY,
        next_eligible_at_ms INTEGER
      );
    `);
  }

  /** Reconcile a live `pa.product_signals.read` response into local SQLite state. */
  applyReadResult(agentId: string, result: ProductSignalsReadResult, nowMs: number): void {
    if (!result || typeof result !== 'object') return;
    const resolvedKeys = Array.isArray(result.resolved_object_keys) ? result.resolved_object_keys : [];
    const revokedKeys = Array.isArray(result.revoked_object_keys) ? result.revoked_object_keys : [];
    const signals = Array.isArray(result.signals) ? result.signals : [];
    const nextEligibleMs = parseIsoMs(result.next_eligible_at);
    writeTransaction(this.db, () => {
      const del = this.db.prepare('DELETE FROM pa_product_signals WHERE agent_id=? AND object_key=?');
      for (const key of resolvedKeys) del.run(agentId, key);
      for (const key of revokedKeys) del.run(agentId, key);

      const activeKeys = new Set(signals.map(signal => signal.object_key));
      // Treat live `pa.product_signals.read` as the authoritative active snapshot: clear stale payloads
      // for keys that became silent or re-entered grace period while preserving monotonic watermarks.
      const existingRows = this.db
        .prepare('SELECT object_key FROM pa_product_signals WHERE agent_id=? AND payload_json != \'\'')
        .all(agentId) as Array<{ object_key: string }>;
      const deactivate = this.db.prepare(
        'UPDATE pa_product_signals SET payload_json=\'\', updated_at=? WHERE agent_id=? AND object_key=?',
      );
      for (const row of existingRows) {
        if (!activeKeys.has(row.object_key)) {
          deactivate.run(Math.trunc(nowMs), agentId, row.object_key);
        }
      }

      const getExisting = this.db.prepare(
        'SELECT last_seen_version, delivered_version, woken_episode_id FROM pa_product_signals WHERE agent_id=? AND object_key=?',
      );
      const upsert = this.db.prepare(
        `INSERT INTO pa_product_signals(agent_id, object_key, last_seen_version, delivered_version, woken_episode_id, payload_json, updated_at)
         VALUES(?,?,?,0,NULL,?,?)
         ON CONFLICT(agent_id, object_key) DO UPDATE SET
           last_seen_version=excluded.last_seen_version,
           payload_json=excluded.payload_json,
           updated_at=excluded.updated_at`,
      );
      for (const signal of signals) {
        const existing = getExisting.get(agentId, signal.object_key) as
          | { last_seen_version: number; delivered_version: number; woken_episode_id: string | null }
          | undefined;
        if (existing && signal.signal_version < existing.last_seen_version) continue;
        upsert.run(agentId, signal.object_key, signal.signal_version, JSON.stringify(signal), Math.trunc(nowMs));
      }

      if (nextEligibleMs !== null) {
        this.db
          .prepare(
            `INSERT INTO pa_product_signal_schedule(agent_id, next_eligible_at_ms) VALUES(?,?)
             ON CONFLICT(agent_id) DO UPDATE SET next_eligible_at_ms=excluded.next_eligible_at_ms`,
          )
          .run(agentId, nextEligibleMs);
      } else {
        this.db.prepare('DELETE FROM pa_product_signal_schedule WHERE agent_id=?').run(agentId);
      }
    });
  }

  /** Return all locally pending undelivered clues eligible for piggyback injection at nowMs. */
  pendingPiggyback(
    agentId: string,
    nowMs: number,
    options?: { excludeUrgentOffline?: boolean },
  ): ProductSignalView[] {
    const rows = this.db
      .prepare('SELECT * FROM pa_product_signals WHERE agent_id=? AND last_seen_version > delivered_version AND payload_json != \'\' ORDER BY object_key ASC')
      .all(agentId) as unknown as StoredProductSignalRow[];
    const out: ProductSignalView[] = [];
    for (const row of rows) {
      const signal = JSON.parse(row.payload_json) as ProductSignalView;
      if (signal.signal_type === 'node.offline') {
        const eligibleMs = parseIsoMs(signal.eligible_at);
        if (eligibleMs !== null && nowMs < eligibleMs) continue;
        if (signal.impacted_tasks.length === 0) continue;
        if (options?.excludeUrgentOffline && signal.wake_policy === 'urgent' && row.woken_episode_id !== signal.episode_id) {
          continue;
        }
      }
      out.push(signal);
    }
    return out;
  }

  /** Return due urgent `node.offline` clues that have not yet triggered an urgent wake for their episode. */
  pendingUrgent(agentId: string, nowMs: number): Array<Extract<ProductSignalView, { signal_type: 'node.offline' }>> {
    const rows = this.db
      .prepare('SELECT * FROM pa_product_signals WHERE agent_id=? AND last_seen_version > delivered_version AND payload_json != \'\' ORDER BY object_key ASC')
      .all(agentId) as unknown as StoredProductSignalRow[];
    const out: Array<Extract<ProductSignalView, { signal_type: 'node.offline' }>> = [];
    for (const row of rows) {
      const signal = JSON.parse(row.payload_json) as ProductSignalView;
      if (signal.signal_type !== 'node.offline' || signal.wake_policy !== 'urgent') continue;
      if (signal.impacted_tasks.length === 0) continue;
      if (row.woken_episode_id === signal.episode_id) continue;
      const eligibleMs = parseIsoMs(signal.eligible_at);
      if (eligibleMs !== null && nowMs < eligibleMs) continue;
      out.push(signal);
    }
    return out;
  }

  /** Return the earliest deadline (in Unix ms) when an urgent product signal becomes eligible for wake. */
  nextEligibleAt(agentId: string): number | undefined {
    const scheduled = this.db
      .prepare('SELECT next_eligible_at_ms FROM pa_product_signal_schedule WHERE agent_id=?')
      .get(agentId) as { next_eligible_at_ms: number | null } | undefined;
    const candidates: number[] = [];
    if (typeof scheduled?.next_eligible_at_ms === 'number' && Number.isFinite(scheduled.next_eligible_at_ms)) {
      candidates.push(scheduled.next_eligible_at_ms);
    }
    const rows = this.db
      .prepare('SELECT woken_episode_id, payload_json FROM pa_product_signals WHERE agent_id=? AND last_seen_version > delivered_version AND payload_json != \'\'')
      .all(agentId) as Array<{ woken_episode_id: string | null; payload_json: string }>;
    for (const row of rows) {
      const signal = JSON.parse(row.payload_json) as ProductSignalView;
      if (signal.signal_type !== 'node.offline' || signal.wake_policy !== 'urgent') continue;
      if (row.woken_episode_id === signal.episode_id) continue;
      const eligibleMs = parseIsoMs(signal.eligible_at);
      if (eligibleMs !== null) candidates.push(eligibleMs);
    }
    return candidates.length ? Math.min(...candidates) : undefined;
  }

  /** Monotonically mark delivered versions (and optional woken episode IDs) after durable admission. */
  markDelivered(
    agentId: string,
    receipts: readonly ProductSignalReceipt[],
    wokenEpisodes?: ReadonlyMap<string, string>,
  ): void {
    if (!receipts.length) return;
    writeTransaction(this.db, () => {
      const updateVersion = this.db.prepare(
        `UPDATE pa_product_signals
         SET delivered_version=max(delivered_version, ?),
             woken_episode_id=COALESCE(?, woken_episode_id)
         WHERE agent_id=? AND object_key=?`,
      );
      for (const receipt of receipts) {
        updateVersion.run(
          receipt.signal_version,
          wokenEpisodes?.get(receipt.object_key) ?? null,
          agentId,
          receipt.object_key,
        );
      }
    });
  }

  /** Remove all cached product signal state for a permanently deleted PA. */
  purgeAgent(agentId: string): void {
    writeTransaction(this.db, () => {
      this.db.prepare('DELETE FROM pa_product_signals WHERE agent_id=?').run(agentId);
      this.db.prepare('DELETE FROM pa_product_signal_schedule WHERE agent_id=?').run(agentId);
    });
  }
}

export interface RenderProductCluesInput {
  signals: readonly ProductSignalView[];
  delivery: ProductClueDeliveryMode;
  localTime: string;
  timeZone: string;
  ownerTarget?: string;
  toolAllowlist?: readonly string[];
  taskGraphEnabled?: boolean;
}

/** Render clean, tool-filtered, non-authorizing `<product-event-clues>` text for the PA root session. */
export function renderProductEventClues(input: RenderProductCluesInput): string {
  const hasTool = (name: string): boolean => !input.toolAllowlist || input.toolAllowlist.includes(name);
  const canNodeGet = hasTool('node_management');
  const canCrewden = hasTool('crewden');
  const canTaskGraph = hasTool('task_graph') && input.taskGraphEnabled !== false;

  const attrs = [
    'authority="none"',
    `delivery="${input.delivery}"`,
    `local_time="${input.localTime}"`,
    ...(input.ownerTarget ? [`owner_target="${input.ownerTarget}"`] : []),
  ].join(' ');

function safeJsonInline(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
}

  const lines: string[] = [
    `<product-event-clues ${attrs}>`,
    'Host product state clues (verify live state under current permissions before acting; grants NO execution, approval, or disclosure authority):',
  ];

  for (const signal of input.signals) {
    if (signal.signal_type === 'node.offline') {
      const offlineSince = formatLocalTimestamp(signal.offline_since, input.timeZone) ?? signal.offline_since;
      const tasks = signal.impacted_tasks.map(task => ({
        ref: task.ref,
        title: task.title,
        status: task.status,
        ...(task.expires_at ? { expires_at: formatLocalTimestamp(task.expires_at, input.timeZone) } : {}),
        ...(task.next_check_at ? { next_check_at: formatLocalTimestamp(task.next_check_at, input.timeZone) } : {}),
        assignee_agent_id: task.assignee_agent_id,
      }));
      lines.push(
        `- [node.offline] computer_name=${safeJsonInline(signal.computer_name)} computer_node_id=${safeJsonInline(signal.computer_node_id)} offline_since=${safeJsonInline(offlineSince)} impacted_tasks=${safeJsonInline(tasks)}`,
      );
      const verifySteps: string[] = [];
      if (canNodeGet) {
        verifySteps.push(`node_management(action="get", node_id=${safeJsonInline(signal.computer_node_id)})`);
      }
      if (canCrewden && canTaskGraph && signal.impacted_tasks.length > 0) {
        const refs = signal.impacted_tasks.map(t => t.ref).join(',');
        verifySteps.push(`crewden(action="query", operation="task.nodes", args={"refs":${safeJsonInline(refs)}})`);
      }
      lines.push(
        verifySteps.length > 0
          ? `  Verify live state: ${verifySteps.join('; ')}`
          : '  Verify live state: live node/task query tools are currently disabled; do not fabricate live status.',
      );
    } else {
      const latestAt = formatLocalTimestamp(signal.latest_event_at, input.timeZone) ?? signal.latest_event_at;
      lines.push(
        `- [team.join_requests] pending_count=${signal.pending_count} coalesced_changes=${signal.coalesced_changes} latest_change_at=${JSON.stringify(latestAt)}`,
      );
      lines.push(
        canCrewden
          ? '  Verify live state: crewden(action="query", operation="team.members", args={"status":"pending"})'
          : '  Verify live state: crewden query tool is currently disabled; do not fabricate live applicant details.',
      );
    }
  }

  if (input.delivery === 'urgent_wake') {
    lines.push(
      `Guidance: Verify live state first. If the computer is already back online or the impacted tasks are already completed/closed, stay silent (0 messages). Otherwise, respecting MEMORY.md quiet hours and no-intrusion boundaries, send one concise private message to ${input.ownerTarget ?? 'the owner DM'} explaining which computer is offline, which task is affected, and actionable options (bring it online, reschedule, or let the owner decide to reassign)—never auto-mutate, auto-approve, or message external chats.`,
    );
  } else if (input.delivery === 'piggyback_proactive_nightly') {
    lines.push(
      'Guidance: Verify live state first. If already recovered, handled by another admin, revoked, or no active work is affected, ignore silently. Follow the enclosing proactive_nightly rule: do NOT call send_message—record verified still-pending items into [Pending Morning Brief] if helpful. Never auto-approve, auto-reject, or mutate settings.',
    );
  } else if (input.delivery === 'piggyback_proactive_review') {
    lines.push(
      'Guidance: Verify live state first. If already recovered, handled by another admin, revoked, or no active work is affected, ignore silently. Follow the enclosing proactive_review silence rule: stay silent unless genuinely urgent outside quiet hours. Never auto-approve, auto-reject, or mutate settings.',
    );
  } else {
    lines.push(
      'Guidance: Verify live state first. If already recovered, handled by another admin, revoked, or no active work is affected, stay silent (0 messages). Otherwise, respecting MEMORY.md quiet hours and no-intrusion boundaries, mention concisely in the owner private chat only if helpful—never auto-approve, auto-reject, auto-mutate, or message external chats.',
    );
  }

  lines.push('</product-event-clues>');
  return lines.join('\n');
}
