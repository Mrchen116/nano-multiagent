import type { DatabaseSync } from 'node:sqlite';
import {
  desensitizedFailureReason,
  sanitizeFailureDetail,
  type AgentFailureCategory,
  type AgentHealthSummary,
  type AgentProcessingFailedNotice,
  type RecipientStatus,
  type UnavailableRecipient,
} from '@nano/product-contracts';
import { all, now, one, type Row } from './context.js';
import { canAccessSpace, canCollaborateWithAgent, ownerAccount } from './identity.js';

export interface AgentHealthRecord {
  agent_id: string;
  state: 'healthy' | 'degraded';
  health_epoch: number;
  failure_category: AgentFailureCategory | null;
  failed_model: string | null;
  consecutive_failures: number;
  last_failure_at: string | null;
  last_failure_turn_id: string | null;
  detail: string | null;
  updated_at: string;
}

/** Read persisted runtime health for one Agent, or null if never degraded/recorded. */
export function readAgentHealth(db: DatabaseSync, agentId: string): AgentHealthRecord | null {
  const row = one(db, 'SELECT * FROM agent_health WHERE agent_id=?', agentId);
  if (!row) return null;
  return {
    agent_id: String(row.agent_id),
    state: row.state === 'degraded' ? 'degraded' : 'healthy',
    health_epoch: Number(row.health_epoch ?? 0),
    failure_category: (row.failure_category as AgentFailureCategory | null) ?? null,
    failed_model: typeof row.failed_model === 'string' ? row.failed_model : null,
    consecutive_failures: Number(row.consecutive_failures ?? 0),
    last_failure_at: typeof row.last_failure_at === 'string' ? row.last_failure_at : null,
    last_failure_turn_id: typeof row.last_failure_turn_id === 'string' ? row.last_failure_turn_id : null,
    detail: typeof row.detail === 'string' ? row.detail : null,
    updated_at: String(row.updated_at),
  };
}

/** Upsert Agent runtime health state, tracking unbroken failure streaks and health_epoch transitions. */
export function upsertAgentHealth(
  db: DatabaseSync,
  input: {
    agent_id: string;
    state: 'healthy' | 'degraded';
    failure_category?: AgentFailureCategory | null;
    failed_model?: string | null;
    turn_id?: string | null;
    detail?: string | null;
    occurred_at?: string | null;
  },
): { changed: boolean; record: AgentHealthRecord } {
  const previous = readAgentHealth(db, input.agent_id);
  const timestamp = input.occurred_at?.trim() || now();
  if (previous && input.occurred_at && Date.parse(timestamp) < Date.parse(previous.updated_at)) {
    return { changed: false, record: previous };
  }
  if (input.state === 'healthy') {
    const wasDegraded = previous?.state === 'degraded';
    const nextEpoch = (previous?.health_epoch ?? 0) + (wasDegraded ? 1 : 0);
    db.prepare(
      `INSERT INTO agent_health(agent_id,state,health_epoch,failure_category,failed_model,consecutive_failures,last_failure_at,last_failure_turn_id,detail,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(agent_id) DO UPDATE SET
         state='healthy', health_epoch=excluded.health_epoch, failure_category=NULL, failed_model=NULL,
         consecutive_failures=0, last_failure_at=NULL, last_failure_turn_id=NULL, detail=NULL, updated_at=excluded.updated_at`,
    ).run(input.agent_id, 'healthy', nextEpoch, null, null, 0, null, null, null, timestamp);
    return {
      changed: wasDegraded,
      record: readAgentHealth(db, input.agent_id)!,
    };
  }

  const wasHealthy = !previous || previous.state === 'healthy';
  const category = input.failure_category ?? 'execution_failed';
  const model = typeof input.failed_model === 'string' && input.failed_model.trim() ? input.failed_model.trim() : null;
  const turnId = typeof input.turn_id === 'string' && input.turn_id.trim() ? input.turn_id.trim() : null;
  const detail = sanitizeFailureDetail(input.detail) ?? null;

  // Deduplicate multiple frames from the same failed turn (e.g., agent.health.report + N delivery_receipts).
  const sameFailedTurn = !wasHealthy && Boolean(turnId && previous.last_failure_turn_id === turnId);
  const nextEpoch = (previous?.health_epoch ?? 0) + (wasHealthy ? 1 : 0);
  const nextFailures = wasHealthy
    ? 1
    : sameFailedTurn
      ? (previous.consecutive_failures || 1)
      : (previous.consecutive_failures || 0) + 1;
  const changed = !sameFailedTurn
    || previous.failure_category !== category
    || previous.failed_model !== model
    || previous.detail !== detail;

  db.prepare(
    `INSERT INTO agent_health(agent_id,state,health_epoch,failure_category,failed_model,consecutive_failures,last_failure_at,last_failure_turn_id,detail,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(agent_id) DO UPDATE SET
       state='degraded', health_epoch=excluded.health_epoch, failure_category=excluded.failure_category,
       failed_model=excluded.failed_model, consecutive_failures=excluded.consecutive_failures,
       last_failure_at=excluded.last_failure_at, last_failure_turn_id=excluded.last_failure_turn_id,
       detail=excluded.detail, updated_at=excluded.updated_at`,
  ).run(input.agent_id, 'degraded', nextEpoch, category, model, nextFailures, timestamp, turnId, detail, timestamp);

  return {
    changed,
    record: readAgentHealth(db, input.agent_id)!,
  };
}

/** Check whether a viewer user owns the given Agent by comparing owner_id (supporting owner_id !== user.id). */
export function isViewerAgentOwner(db: DatabaseSync, viewerUserId: string | undefined, agentId: string | undefined): boolean {
  if (!viewerUserId || !agentId) return false;
  const viewer = one(db, 'SELECT owner_id FROM users WHERE id=?', viewerUserId);
  const agent = one(db, 'SELECT owner_id FROM agent_profiles WHERE agent_id=?', agentId);
  return Boolean(viewer && agent && viewer.owner_id === agent.owner_id);
}

/** Project Agent runtime health for a specific viewer; strips technical owner fields for non-owners. */
export function projectAgentHealthForViewer(
  health: Pick<AgentHealthSummary, 'state' | 'failure_category' | 'failed_model' | 'consecutive_failures' | 'last_failure_at' | 'last_failure_turn_id' | 'detail'> | null | undefined,
  isOwner: boolean,
  options: { includeHealthy?: boolean } = {},
): AgentHealthSummary | null {
  if (!health) return null;
  if (health.state !== 'degraded') {
    return options.includeHealthy ? { state: 'healthy' } : null;
  }
  const base: AgentHealthSummary = {
    state: 'degraded',
    failure_category: health.failure_category ?? 'execution_failed',
    consecutive_failures: health.consecutive_failures ?? 1,
    last_failure_at: health.last_failure_at ?? null,
  };
  if (!isOwner) return base;
  return {
    ...base,
    failed_model: health.failed_model ?? null,
    last_failure_turn_id: health.last_failure_turn_id ?? null,
    detail: health.detail ?? null,
  };
}

/** Project an agent_processing_failed system_notice for a human viewer; passes other notice kinds through unchanged. */
export function projectFailureNoticeForViewer<T>(db: DatabaseSync, notice: T, viewerUserId?: string): T {
  if (!notice || typeof notice !== 'object') return notice;
  const record = notice as Record<string, unknown>;
  if (record.kind !== 'agent_processing_failed') return notice;
  const agentId = typeof record.agent_id === 'string' ? record.agent_id : undefined;
  const isOwner = isViewerAgentOwner(db, viewerUserId, agentId);
  const safe: Record<string, unknown> = {
    kind: 'agent_processing_failed',
    agent_id: record.agent_id,
    agent_display_name: record.agent_display_name,
    source_message_id: record.source_message_id,
    ...(typeof record.relay_task_id === 'string' ? { relay_task_id: record.relay_task_id } : {}),
    failure_category: record.failure_category ?? 'execution_failed',
    failed_at: record.failed_at,
    retry_state: record.retry_state ?? 'failed',
    ...(record.retry_interrupted === true ? {retry_interrupted: true} : {}),
    ...(typeof record.retry_count === 'number' ? { retry_count: record.retry_count } : {}),
    can_retry: isOwner,
  };
  if (isOwner) {
    if (record.failed_model != null) safe.failed_model = record.failed_model;
    if (record.turn_id != null) safe.turn_id = record.turn_id;
    if (record.detail != null) safe.detail = record.detail;
  }
  return safe as T;
}

/** Strictly desensitized projection of an agent_processing_failed notice for peer Agent bounce delivery. */
export function projectFailureNoticeForPeerAgent(notice: Record<string, unknown>): Record<string, unknown> {
  return {
    kind: 'agent_processing_failed',
    agent_id: notice.agent_id,
    agent_display_name: notice.agent_display_name,
    source_message_id: notice.source_message_id,
    failure_category: notice.failure_category ?? 'execution_failed',
    failed_at: notice.failed_at,
  };
}

/** Build strictly desensitized message content safe for FTS indexing, search snippets, and previews. */
export function desensitizedFailureNoticeContent(agentDisplayName: string, category: AgentFailureCategory): string {
  return `${agentDisplayName} 未能完成处理：${desensitizedFailureReason(category, 'zh')}`;
}

/** Return all human user IDs authorized to observe presence and health updates for one Agent. */
export function authorizedAgentStatusRecipients(db: DatabaseSync, agentId: string): string[] {
  const agent = one(
    db,
    'SELECT agent_id,owner_id,space_id,collaboration_scope,is_stale FROM agent_profiles WHERE agent_id=? AND is_stale=0',
    agentId,
  );
  if (!agent) return [];
  const owner = ownerAccount(db, String(agent.owner_id));
  if (!owner || !canAccessSpace(owner, agent.space_id)) return [];
  const viewers = all(
    db,
    `SELECT id,owner_id,membership_status,personal_space_enabled FROM users
     WHERE username NOT LIKE 'agent:%' AND username NOT LIKE 'shadow:%' AND username!='system'
       AND (personal_space_enabled=1 OR membership_status='active')`,
  );
  return viewers
    .filter(viewer => {
      if (viewer.owner_id === agent.owner_id) return canAccessSpace(viewer, agent.space_id);
      return canCollaborateWithAgent(db, viewer, agent);
    })
    .map(viewer => String(viewer.id));
}

/** Atomically claim one bounce slot for an unbroken degraded health_epoch to prevent retry/bounce storms. */
export function recordBounceIfAllowed(
  db: DatabaseSync,
  input: {
    conversationId: string;
    failedAgentId: string;
    notifyAgentId: string;
    healthEpoch: number;
    noticeMessageId: string;
  },
): boolean {
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO agent_failure_bounces(conversation_id,failed_agent_id,notify_agent_id,health_epoch,notice_message_id,created_at)
       VALUES(?,?,?,?,?,?)`,
    )
    .run(
      input.conversationId,
      input.failedAgentId,
      input.notifyAgentId,
      input.healthEpoch,
      input.noticeMessageId,
      now(),
    );
  return Number(result.changes) > 0;
}

/** Compute synchronous recipient availability hint for send_message receipts (omitted when healthy & online). */
export function resolveRecipientDeliveryStatus(
  db: DatabaseSync,
  conversationId: string,
  senderAgentId: string,
  options: { mentionedAgentIds?: readonly string[]; replyToAgentId?: string | null } = {},
): {
  recipient_status?: RecipientStatus;
  recipient_health_category?: AgentFailureCategory | null;
  unavailable_recipients?: UnavailableRecipient[];
} {
  const chat = one(db, 'SELECT id,type FROM conversations WHERE id=?', conversationId);
  if (!chat) return {};

  const members = all(
    db,
    `SELECT ap.agent_id, ap.display_name, COALESCE(n.status,'offline') AS node_status
     FROM conversation_participants cp
     JOIN users u ON u.id=cp.user_id
     JOIN agent_profiles ap ON u.username='agent:'||ap.agent_id AND ap.is_stale=0
     LEFT JOIN nodes n ON n.node_id=ap.node_id
     WHERE cp.conversation_id=? AND ap.agent_id!=?`,
    conversationId,
    senderAgentId,
  );
  if (!members.length) return {};

  let targets: Row[];
  if (chat.type === 'direct') {
    targets = members.slice(0, 1);
  } else if (chat.type === 'group') {
    const addressed = new Set<string>([
      ...(options.mentionedAgentIds ?? []),
      ...(options.replyToAgentId ? [options.replyToAgentId] : []),
    ]);
    addressed.delete(senderAgentId);
    if (!addressed.size) return {};
    targets = members.filter(m => addressed.has(String(m.agent_id)));
    if (!targets.length) return {};
  } else {
    return {};
  }

  const unavailable: UnavailableRecipient[] = [];
  for (const target of targets) {
    const agentId = String(target.agent_id);
    const displayName = String(target.display_name ?? agentId);
    if (target.node_status !== 'online') {
      unavailable.push({ agent_id: agentId, display_name: displayName, status: 'offline_queued' });
      continue;
    }
    const health = readAgentHealth(db, agentId);
    if (health?.state === 'degraded') {
      unavailable.push({
        agent_id: agentId,
        display_name: displayName,
        status: 'degraded',
        failure_category: health.failure_category ?? 'execution_failed',
      });
    }
  }

  if (!unavailable.length) return {};
  if (targets.length === 1) {
    const only = unavailable[0]!;
    return {
      recipient_status: only.status,
      ...(only.status === 'degraded' && only.failure_category
        ? { recipient_health_category: only.failure_category }
        : {}),
    };
  }
  return { unavailable_recipients: unavailable };
}

/** Type guard for persisted agent_processing_failed system_notice objects. */
export function isAgentProcessingFailedNotice(notice: unknown): notice is AgentProcessingFailedNotice {
  return Boolean(notice && typeof notice === 'object' && (notice as { kind?: unknown }).kind === 'agent_processing_failed');
}
