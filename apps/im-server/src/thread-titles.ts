import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  deriveRootFallbackTitle,
  limitThreadTitleExcerpt,
  sanitizeGeneratedThreadTitle,
  validateManualThreadTitle,
  type MessageSticker,
  type ThreadTitleSource,
} from '@nano/product-contracts';
import { all, fail, now, one, type ImContext, type Row } from './context.js';
import { threadRootOrFail } from './threads.js';

const MAX_CONCURRENT_PER_NODE = 2;
const STALE_PENDING_MS = 90_000;
const MAX_AUTO_ATTEMPTS = 3;
const EXCERPT_LIMIT = 1600;
const EARLIER_LIMIT = 4;
const EARLIER_EXCERPT_LIMIT = 500;

export interface ResolvedThreadTitle {
  title?: string;
  title_source: ThreadTitleSource;
}

/** Resolve viewer UI locale ('en' or 'zh') from `users.locale`. */
export function resolveViewerLocale(db: DatabaseSync, viewerId?: string | null): 'zh' | 'en' {
  if (!viewerId) return 'zh';
  const row = one(db, 'SELECT locale FROM users WHERE id=?', viewerId);
  const raw = typeof row?.locale === 'string' ? row.locale.trim().toLowerCase() : '';
  return raw.startsWith('en') ? 'en' : 'zh';
}

function conversationMentionNames(db: DatabaseSync, conversationId: string): Map<string, string> {
  const names = new Map<string, string>();
  for (const row of all(
    db,
    `SELECT u.id, COALESCE(ap.display_name, u.display_name, u.id) AS display_name
     FROM conversation_participants cp
     JOIN users u ON u.id=cp.user_id
     LEFT JOIN agent_profiles ap ON u.username='agent:'||ap.agent_id
     WHERE cp.conversation_id=?`,
    conversationId,
  )) {
    names.set(String(row.id), String(row.display_name));
  }
  return names;
}

function parseJsonSafe<T>(raw: unknown): T | undefined {
  if (typeof raw !== 'string' || !raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

function deriveRootFallbackFromRow(
  rootRow: Row | undefined,
  mentionNames: ReadonlyMap<string, string>,
  locale: 'zh' | 'en',
): string {
  if (!rootRow) return '';
  const attachments = parseJsonSafe<Array<{ file_name?: string | null; content_type?: string | null }>>(
    rootRow.attachments_json,
  );
  const sticker = parseJsonSafe<MessageSticker>(rootRow.sticker_json) ?? null;
  const rawAnnotation = parseJsonSafe<unknown>(rootRow.attachment_annotation_json);
  const attachment_annotations = Array.isArray(rawAnnotation)
    ? (rawAnnotation as Array<{ file_name?: string | null; comment?: string | null }>)
    : undefined;
  const attachment_annotation =
    !Array.isArray(rawAnnotation) && rawAnnotation && typeof rawAnnotation === 'object'
      ? (rawAnnotation as { file_name?: string | null; comment?: string | null })
      : undefined;
  return deriveRootFallbackTitle({
    content: typeof rootRow.content === 'string' ? rootRow.content : '',
    attachments,
    sticker,
    interactive: rootRow.interactive_id ? true : undefined,
    attachment_annotation,
    attachment_annotations,
    mentionNames,
    locale,
  });
}

/** Read only stored manual/ready-auto title without computing root fallback. */
export function readStoredThreadTitle(
  db: DatabaseSync,
  conversationId: string,
  rootMessageId: string,
): { title: string; title_source: 'manual' | 'auto' } | undefined {
  const row = one(
    db,
    `SELECT title, source, status FROM thread_titles WHERE conversation_id=? AND root_message_id=?`,
    conversationId,
    rootMessageId,
  );
  if (!row || typeof row.title !== 'string' || !row.title.trim()) return undefined;
  if (row.source === 'manual') return { title: row.title, title_source: 'manual' };
  if (row.source === 'auto' && (row.status === 'ready' || row.status === 'provisional' || row.status === 'pending')) {
    return { title: row.title, title_source: 'auto' };
  }
  return undefined;
}

/**
 * Resolve the effective title for one side thread using strict 3-tier priority:
 * manual (locked) > ready auto > 0ms root-message first-line fallback in viewer's locale.
 */
export function resolveThreadTitle(
  db: DatabaseSync,
  conversationId: string,
  rootMessageId: string,
  viewerId?: string | null,
): ResolvedThreadTitle {
  const stored = readStoredThreadTitle(db, conversationId, rootMessageId);
  if (stored) return stored;
  const root = one(
    db,
    `SELECT m.content, m.attachments_json, m.sticker_json, m.attachment_annotation_json,
            i.message_id AS interactive_id
     FROM messages m
     LEFT JOIN message_interactive i ON i.message_id=m.id
     WHERE m.id=? AND m.conversation_id=?`,
    rootMessageId,
    conversationId,
  );
  const locale = resolveViewerLocale(db, viewerId);
  const mentionNames =
    typeof root?.content === 'string' && root.content.includes('<mention')
      ? conversationMentionNames(db, conversationId)
      : new Map<string, string>();
  const fallback = deriveRootFallbackFromRow(root, mentionNames, locale);
  return fallback ? { title: fallback, title_source: 'fallback' } : { title_source: 'fallback' };
}

/** Batch-resolve effective titles for multiple threads in a single conversation for one viewer. */
export function resolveThreadTitlesBatch(
  db: DatabaseSync,
  conversationId: string,
  rootMessageIds: readonly string[],
  viewerId?: string | null,
): Map<string, ResolvedThreadTitle> {
  const out = new Map<string, ResolvedThreadTitle>();
  if (!rootMessageIds.length) return out;
  const uniqueIds = [...new Set(rootMessageIds)];
  const idsJson = JSON.stringify(uniqueIds);

  for (const row of all(
    db,
    `SELECT root_message_id, title, source, status
     FROM thread_titles
     WHERE conversation_id=? AND root_message_id IN (SELECT value FROM json_each(?))`,
    conversationId,
    idsJson,
  )) {
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    if (!title) continue;
    if (row.source === 'manual') {
      out.set(String(row.root_message_id), { title, title_source: 'manual' });
    } else if (row.source === 'auto' && (row.status === 'ready' || row.status === 'provisional' || row.status === 'pending')) {
      out.set(String(row.root_message_id), { title, title_source: 'auto' });
    }
  }

  const missing = uniqueIds.filter((id) => !out.has(id));
  if (!missing.length) return out;

  const locale = resolveViewerLocale(db, viewerId);
  const roots = all(
    db,
    `SELECT m.id, m.content, m.attachments_json, m.sticker_json, m.attachment_annotation_json,
            i.message_id AS interactive_id
     FROM messages m
     LEFT JOIN message_interactive i ON i.message_id=m.id
     WHERE m.conversation_id=? AND m.id IN (SELECT value FROM json_each(?))`,
    conversationId,
    JSON.stringify(missing),
  );
  const needsMentions = roots.some((row) => typeof row.content === 'string' && row.content.includes('<mention'));
  const mentionNames = needsMentions ? conversationMentionNames(db, conversationId) : new Map<string, string>();
  for (const root of roots) {
    const fallback = deriveRootFallbackFromRow(root, mentionNames, locale);
    out.set(String(root.id), fallback ? { title: fallback, title_source: 'fallback' } : { title_source: 'fallback' });
  }
  for (const id of missing) {
    if (!out.has(id)) out.set(id, { title_source: 'fallback' });
  }
  return out;
}

/** Persist a user-supplied manual thread title, permanently locking against auto overwrites. */
export function setManualThreadTitle(
  ctx: ImContext,
  conversationId: string,
  rootMessageId: string,
  rawTitle: unknown,
): { root_message_id: string; title: string; title_source: 'manual' } {
  threadRootOrFail(ctx.db, conversationId, rootMessageId);
  const title = validateManualThreadTitle(rawTitle);
  if (!title) fail(400, 'invalid thread title');
  const generation = randomUUID();
  const updatedAt = now();
  ctx.db
    .prepare(
      `INSERT INTO thread_titles(conversation_id, root_message_id, title, source, status, claimed_agent_id, generation, attempts, retry_at, updated_at)
       VALUES(?, ?, ?, 'manual', 'ready', NULL, ?, 0, 0, ?)
       ON CONFLICT(conversation_id, root_message_id) DO UPDATE SET
         title=excluded.title,
         source='manual',
         status='ready',
         claimed_agent_id=NULL,
         generation=excluded.generation,
         retry_at=0,
         updated_at=excluded.updated_at`,
    )
    .run(conversationId, rootMessageId, title, generation, updatedAt);

  ctx.gateway.broadcast('conversation-readers', {
    op: 'event',
    event_type: 'thread.title_updated',
    conversation_id: conversationId,
    data: {
      conversation_id: conversationId,
      root_message_id: rootMessageId,
      title,
      title_source: 'manual',
    },
  });
  return { root_message_id: rootMessageId, title, title_source: 'manual' };
}

function summarizeMessageExcerpt(
  row: Row | undefined,
  mentionNames: ReadonlyMap<string, string>,
  limit = EXCERPT_LIMIT,
  locale: 'zh' | 'en' = 'zh',
): string {
  if (!row) return '';
  let content = typeof row.content === 'string' ? row.content.trim() : '';
  if (content && content.includes('<mention')) {
    content = content.replace(/<mention\s+type="user"\s+target_id="([^"]+)"\s*\/>/g, (_t, id: string) => {
      const name = mentionNames.get(id);
      return name ? `@${name}` : '@member';
    });
  }
  const attachments = parseJsonSafe<Array<{ file_name?: string | null }>>(row.attachments_json);
  const attachmentNames = Array.isArray(attachments)
    ? attachments
        .map((a) => (typeof a?.file_name === 'string' ? a.file_name.trim() : ''))
        .filter(Boolean)
        .slice(0, 4)
    : [];
  const attachmentSuffix = attachmentNames.length > 0 ? `[Attachments: ${attachmentNames.join(', ')}]` : '';

  if (content) {
    const normalized = content
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    const combined = attachmentSuffix ? `${normalized}\n${attachmentSuffix}` : normalized;
    return limitThreadTitleExcerpt(combined, limit);
  }
  if (attachmentSuffix) {
    return limitThreadTitleExcerpt(attachmentSuffix, limit);
  }
  const fallback = deriveRootFallbackFromRow(row, mentionNames, locale);
  return limitThreadTitleExcerpt(fallback, limit);
}

function isSubstantiveReply(row: Row): boolean {
  if (row.sender_type === 'system') return false;
  if (row.system_notice_json && row.system_notice_json !== 'null') return false;
  if (row.delivery_status === 'failed' || row.delivery_status === 'running') return false;
  const trimmed = typeof row.content === 'string' ? row.content.trim() : '';
  if (trimmed === 'NO_REPLY') return false;
  if (trimmed.length > 0) return true;
  const attachments = parseJsonSafe<unknown[]>(row.attachments_json);
  if (Array.isArray(attachments) && attachments.length > 0) return true;
  if (row.interactive_id) return true;
  if (row.attachment_annotation_json && row.attachment_annotation_json !== 'null') return true;
  if (row.sender_type === 'user' && row.sticker_json && row.sticker_json !== 'null') return true;
  return false;
}

function hasDistillableText(row: Row): boolean {
  const trimmed = typeof row.content === 'string' ? row.content.trim() : '';
  if (trimmed && trimmed !== 'NO_REPLY') return true;
  if (row.attachment_annotation_json && row.attachment_annotation_json !== 'null') return true;
  const attachments = parseJsonSafe<Array<{ file_name?: string }>>(row.attachments_json);
  if (Array.isArray(attachments) && attachments.some((a) => typeof a?.file_name === 'string' && a.file_name.trim())) {
    return true;
  }
  return false;
}

interface ElectedCandidate {
  agentId: string;
  nodeId: string;
}

/**
 * Asynchronous one-shot thread title distiller honoring 4-conversation-type election,
 * authoritative PA privacy checks, per-node concurrency bounds, CAS lock protection,
 * and watchdog-driven retry/recovery.
 */
export class ThreadTitleJobs {
  private readonly activeByNode = new Map<string, number>();

  constructor(private readonly ctx: ImContext) {}

  /** Observe a committed thread reply and asynchronously schedule one-shot distillation if eligible. */
  onThreadReply(messageId: string, options?: { relayedAgentIds?: readonly string[] }): void {
    void this.handleReply(messageId, options).catch(() => {});
  }

  /** Reclaim stale pending claims (>90s) and retry due failed distillations (driven by server watchdog). */
  sweepDueRetries(): void {
    const db = this.ctx.db;
    const nowMs = this.ctx.now ? this.ctx.now() : Date.now();
    const staleCutoff = new Date(nowMs - STALE_PENDING_MS).toISOString();
    const updatedAt = now();

    // Reclaim stuck pending rows (e.g. after server restart or dropped node connection).
    // Rows that already had a provisional title finalize to 'ready' instead of reverting to fallback.
    db.prepare(
      `UPDATE thread_titles
       SET status=CASE WHEN trim(title) != '' THEN 'ready' ELSE 'failed' END,
           retry_at=CASE WHEN trim(title) != '' THEN 0 WHEN attempts < ? THEN ? ELSE 0 END,
           updated_at=?
       WHERE source='auto' AND status='pending' AND updated_at < ?`,
    ).run(MAX_AUTO_ATTEMPTS, nowMs, updatedAt, staleCutoff);

    const dueRows = all(
      db,
      `SELECT conversation_id, root_message_id
       FROM thread_titles
       WHERE source='auto' AND status='failed' AND retry_at > 0 AND retry_at <= ? AND attempts < ?
       ORDER BY retry_at ASC LIMIT 10`,
      nowMs,
      MAX_AUTO_ATTEMPTS,
    );
    for (const row of dueRows) {
      const candidates = all(
        db,
        `SELECT m.*, i.message_id AS interactive_id FROM messages m
         LEFT JOIN message_interactive i ON i.message_id=m.id
         WHERE m.conversation_id=? AND m.thread_root_id=?
           AND m.sender_type IN ('agent','user')
           AND m.delivery_status NOT IN ('failed','running')
           AND coalesce(m.system_notice_json,'null')='null'
         ORDER BY CASE WHEN m.sender_type='agent' THEN 0 ELSE 1 END, m.rowid DESC LIMIT 12`,
        row.conversation_id,
        row.root_message_id,
      );
      const substantiveReply = candidates.find((candidate) => isSubstantiveReply(candidate));
      if (!substantiveReply) {
        db.prepare(
          `UPDATE thread_titles
           SET attempts=?, retry_at=0, updated_at=?
           WHERE conversation_id=? AND root_message_id=? AND source='auto' AND status='failed'`,
        ).run(MAX_AUTO_ATTEMPTS, updatedAt, row.conversation_id, row.root_message_id);
        continue;
      }
      void this.handleReply(String(substantiveReply.id), { isRetry: true }).catch(() => {});
    }
  }

  private nodeAvailable(nodeId: string): boolean {
    const conn = this.ctx.gateway.nodes.get(nodeId);
    if (!conn || !this.ctx.gateway.valid(conn)) return false;
    return (this.activeByNode.get(nodeId) ?? 0) < MAX_CONCURRENT_PER_NODE;
  }

  private resolveEligibleAgent(agentId: string): ElectedCandidate | undefined {
    const row = one(
      this.ctx.db,
      `SELECT p.agent_id, p.node_id
       FROM agent_profiles p
       WHERE p.agent_id=? AND p.is_stale=0 AND p.pending_create_operation_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM agent_lifecycle l WHERE l.agent_id=p.agent_id AND l.desired!='enabled')
         AND NOT EXISTS (SELECT 1 FROM agent_config_operations o WHERE o.agent_id=p.agent_id AND o.status IN ('pending','gateway_applied','compensating'))`,
      agentId,
    );
    if (!row?.node_id) return undefined;
    const nodeId = String(row.node_id);
    if (!this.nodeAvailable(nodeId)) return undefined;
    return { agentId: String(row.agent_id), nodeId };
  }

  private resolveEligiblePaForHuman(
    humanUserId: string,
    conversationId: string,
    rootRow: Row,
    replyRow: Row,
  ): ElectedCandidate | undefined {
    const personal = this.ctx.personal;
    if (!personal) return undefined;
    const binding = one(
      this.ctx.db,
      `SELECT b.*
       FROM personal_agent_bindings b
       JOIN node_binding_state n ON n.node_id=b.node_id AND n.owner_id=b.owner_id AND n.node_epoch=b.node_epoch
       JOIN users u ON u.id=b.owner_user_id
       WHERE b.owner_user_id=? AND b.status='active' AND u.membership_status='active'`,
      humanUserId,
    );
    if (!binding) return undefined;
    const runtime = one(
      this.ctx.db,
      'SELECT available FROM pa_runtime_status WHERE binding_id=? AND node_epoch=?',
      binding.binding_id,
      binding.node_epoch,
    );
    if (runtime?.available === 0) return undefined;
    if (!personal.sourceAllowed(binding, conversationId)) return undefined;
    if (!personal.messageAllowed(binding, rootRow) || !personal.messageAllowed(binding, replyRow)) return undefined;
    return this.resolveEligibleAgent(String(binding.agent_id));
  }

  private electCandidate(
    conv: Row,
    rootRow: Row,
    replyRow: Row,
    options?: { relayedAgentIds?: readonly string[]; isRetry?: boolean },
  ): ElectedCandidate | undefined {
    const db = this.ctx.db;
    const cid = String(conv.id);
    const rootId = String(rootRow.id);

    if (replyRow.sender_type === 'agent') {
      const candidateIds: string[] = [];
      const senderUser = one(db, 'SELECT username FROM users WHERE id=?', replyRow.sender_user_id);
      if (typeof senderUser?.username === 'string' && senderUser.username.startsWith('agent:')) {
        candidateIds.push(senderUser.username.slice(6));
      }
      if (conv.type === 'direct') {
        // Agent <-> Agent DM: fallback to the other agent participant.
        for (const p of all(
          db,
          `SELECT u.username FROM conversation_participants cp JOIN users u ON u.id=cp.user_id
           WHERE cp.conversation_id=? AND u.username GLOB 'agent:*'`,
          cid,
        )) {
          candidateIds.push(String(p.username).slice(6));
        }
      } else {
        // Group chat: fallback to other agents following this thread.
        for (const f of all(
          db,
          `SELECT u.username FROM thread_follows tf JOIN users u ON u.id=tf.user_id
           WHERE tf.conversation_id=? AND tf.root_message_id=? AND tf.following=1 AND u.username GLOB 'agent:*'`,
          cid,
          rootId,
        )) {
          candidateIds.push(String(f.username).slice(6));
        }
      }
      for (const agentId of new Set(candidateIds)) {
        const elected = this.resolveEligibleAgent(agentId);
        if (elected) return elected;
      }
      return undefined;
    }

    // Human reply: if this reply actually triggered Agent relays (e.g. Human <-> Agent DM,
    // or Group thread with @Agent / following Agent), defer until the Agent replies.
    if (!options?.isRetry && options?.relayedAgentIds && options.relayedAgentIds.length > 0) {
      return undefined;
    }

    // Human <-> Agent DM: even when the DM Agent is disabled, stale, or relay-suppressed
    // (so relayedAgentIds is empty), NEVER fall through to a human's Personal Agent.
    if (conv.type === 'direct') {
      const hasAgentParticipant = one(
        db,
        `SELECT 1 AS hit FROM conversation_participants cp JOIN users u ON u.id=cp.user_id
         WHERE cp.conversation_id=? AND u.username GLOB 'agent:*' LIMIT 1`,
        cid,
      );
      if (hasAgentParticipant) return undefined;
    }

    // Human <-> Human DM or pure-human Group thread: elect an authorized online PA.
    const humanIds: string[] = [];
    if (replyRow.sender_type === 'user') humanIds.push(String(replyRow.sender_user_id));
    if (rootRow.sender_type === 'user') humanIds.push(String(rootRow.sender_user_id));
    for (const row of all(
      db,
      `SELECT DISTINCT sender_user_id FROM messages
       WHERE conversation_id=? AND thread_root_id=? AND sender_type='user'
       ORDER BY rowid DESC LIMIT 6`,
      cid,
      rootId,
    )) {
      humanIds.push(String(row.sender_user_id));
    }
    for (const uid of new Set(humanIds)) {
      const elected = this.resolveEligiblePaForHuman(uid, cid, rootRow, replyRow);
      if (elected) return elected;
    }
    return undefined;
  }

  private async handleReply(
    messageId: string,
    options?: { relayedAgentIds?: readonly string[]; isRetry?: boolean },
  ): Promise<void> {
    const db = this.ctx.db;
    const replyRow = one(
      db,
      `SELECT m.rowid, m.*, i.message_id AS interactive_id,
              coalesce(nullif(m.sender_display_name,''), u.display_name, m.sender_user_id) AS resolved_sender_name
       FROM messages m
       LEFT JOIN users u ON u.id=m.sender_user_id
       LEFT JOIN message_interactive i ON i.message_id=m.id
       WHERE m.id=?`,
      messageId,
    );
    if (!replyRow?.thread_root_id) return;
    if (!isSubstantiveReply(replyRow)) return;

    const cid = String(replyRow.conversation_id);
    const rootId = String(replyRow.thread_root_id);
    const conv = one(
      db,
      `SELECT * FROM conversations
       WHERE id=? AND type IN ('direct','group') AND external_source IS NULL AND dissolved_at IS NULL`,
      cid,
    );
    if (!conv) return;

    const rootRow = one(
      db,
      `SELECT m.*, i.message_id AS interactive_id,
              coalesce(nullif(m.sender_display_name,''), u.display_name, m.sender_user_id) AS resolved_sender_name
       FROM messages m
       LEFT JOIN users u ON u.id=m.sender_user_id
       LEFT JOIN message_interactive i ON i.message_id=m.id
       WHERE m.id=? AND m.conversation_id=?`,
      rootId,
      cid,
    );
    if (!rootRow) return;
    if (!hasDistillableText(rootRow) && !hasDistillableText(replyRow)) return;

    const nowMs = this.ctx.now ? this.ctx.now() : Date.now();
    const existing = one(
      db,
      'SELECT * FROM thread_titles WHERE conversation_id=? AND root_message_id=?',
      cid,
      rootId,
    );
    let previousTitleForRefinement: string | undefined;
    if (existing) {
      if (existing.source === 'manual' || existing.status === 'ready') return;
      if (existing.status === 'provisional') {
        const attempts = Number(existing.attempts ?? 0);
        const existingTitle = typeof existing.title === 'string' ? existing.title.trim() : '';
        if (attempts >= MAX_AUTO_ATTEMPTS || !existingTitle) return;
        previousTitleForRefinement = existingTitle;
      }
      if (existing.status === 'pending') {
        const updatedMs = Date.parse(String(existing.updated_at ?? ''));
        if (Number.isFinite(updatedMs) && nowMs - updatedMs < STALE_PENDING_MS) return;
        const existingTitle = typeof existing.title === 'string' ? existing.title.trim() : '';
        if (existingTitle) {
          db.prepare(
            `UPDATE thread_titles
             SET status='ready', retry_at=0, updated_at=?
             WHERE conversation_id=? AND root_message_id=? AND source='auto' AND status='pending'`,
          ).run(now(), cid, rootId);
          return;
        }
        if (Number(existing.attempts ?? 0) >= MAX_AUTO_ATTEMPTS) return;
      }
      if (existing.status === 'failed') {
        const attempts = Number(existing.attempts ?? 0);
        const retryAt = Number(existing.retry_at ?? 0);
        if (attempts >= MAX_AUTO_ATTEMPTS) return;
        if (retryAt === 0) return;
        if (retryAt > nowMs) return;
      }
    }

    const candidate = this.electCandidate(conv, rootRow, replyRow, options);
    if (!candidate) return;

    const generation = randomUUID();
    const attempts = Number(existing?.attempts ?? 0) + 1;
    const claimedAt = now();
    const claim = db
      .prepare(
        `INSERT INTO thread_titles(conversation_id, root_message_id, title, source, status, claimed_agent_id, generation, attempts, retry_at, updated_at)
         VALUES(?, ?, '', 'auto', 'pending', ?, ?, ?, 0, ?)
         ON CONFLICT(conversation_id, root_message_id) DO UPDATE SET
           status='pending',
           claimed_agent_id=excluded.claimed_agent_id,
           generation=excluded.generation,
           attempts=excluded.attempts,
           retry_at=0,
           updated_at=excluded.updated_at
         WHERE thread_titles.source='auto' AND thread_titles.status!='ready'`,
      )
      .run(cid, rootId, candidate.agentId, generation, attempts, claimedAt);
    if (claim.changes === 0) return;

    const mentionNames = conversationMentionNames(db, cid);
    const excerptLocale = resolveViewerLocale(
      db,
      rootRow.sender_type === 'user' ? String(rootRow.sender_user_id) : String(replyRow.sender_user_id),
    );
    const earlierRows = all(
      db,
      `SELECT m.*, i.message_id AS interactive_id,
              coalesce(nullif(m.sender_display_name,''), u.display_name, m.sender_user_id) AS resolved_sender_name
       FROM messages m
       LEFT JOIN users u ON u.id=m.sender_user_id
       LEFT JOIN message_interactive i ON i.message_id=m.id
       WHERE m.conversation_id=? AND m.thread_root_id=? AND m.rowid < ?
         AND m.sender_type IN ('user','agent')
         AND m.delivery_status NOT IN ('failed','running')
         AND coalesce(m.system_notice_json,'null')='null'
       ORDER BY m.rowid DESC LIMIT ?`,
      cid,
      rootId,
      replyRow.rowid,
      EARLIER_LIMIT,
    ).reverse();
    const earlier_replies = earlierRows
      .filter((row) => isSubstantiveReply(row))
      .map((row) => ({
        sender: String(row.resolved_sender_name ?? '').slice(0, 120),
        role: (row.sender_type === 'agent' ? 'agent' : 'user') as 'user' | 'agent',
        text: summarizeMessageExcerpt(row, mentionNames, EARLIER_EXCERPT_LIMIT, excerptLocale),
      }))
      .filter((item) => item.text.length > 0);

    const convTitle = typeof conv.title === 'string' ? conv.title.trim().slice(0, 120) : '';
    const convType = conv.type === 'group' ? 'group' : 'direct';
    const payload = {
      agent_id: candidate.agentId,
      ...(convTitle ? { conversation_title: convTitle } : {}),
      conversation_type: convType as 'direct' | 'group',
      root_sender: String(rootRow.resolved_sender_name ?? '').slice(0, 120),
      root_role: (rootRow.sender_type === 'agent' ? 'agent' : 'user') as 'user' | 'agent',
      root_text: summarizeMessageExcerpt(rootRow, mentionNames, EXCERPT_LIMIT, excerptLocale),
      reply_sender: String(replyRow.resolved_sender_name ?? '').slice(0, 120),
      reply_role: (replyRow.sender_type === 'agent' ? 'agent' : 'user') as 'user' | 'agent',
      reply_text: summarizeMessageExcerpt(replyRow, mentionNames, EXCERPT_LIMIT, excerptLocale),
      ...(earlier_replies.length ? { earlier_replies } : {}),
      ...(previousTitleForRefinement ? { previous_title: previousTitleForRefinement } : {}),
    };

    this.activeByNode.set(candidate.nodeId, (this.activeByNode.get(candidate.nodeId) ?? 0) + 1);
    let title: string | null = null;
    let needsRefinement = false;
    let transient = true;
    try {
      const result = await this.ctx.gateway.request(candidate.nodeId, 'node.thread.title.request', payload);
      transient = 'error' in result && result.error !== 'unsafe';
      if ('title' in result) {
        title = sanitizeGeneratedThreadTitle(result.title);
        needsRefinement = !previousTitleForRefinement && result.needs_refinement === true;
        if (!title) transient = false;
      }
    } catch {
      transient = true;
    } finally {
      const remaining = (this.activeByNode.get(candidate.nodeId) ?? 1) - 1;
      if (remaining <= 0) this.activeByNode.delete(candidate.nodeId);
      else this.activeByNode.set(candidate.nodeId, remaining);
    }

    const finishedAt = now();
    if (title) {
      // Allow at most one follow-up refinement when initial distillation explicitly flags needs_refinement.
      const nextStatus = needsRefinement && attempts < MAX_AUTO_ATTEMPTS ? 'provisional' : 'ready';
      const updated = db
        .prepare(
          `UPDATE thread_titles
           SET title=?, status=?, retry_at=0, updated_at=?
           WHERE conversation_id=? AND root_message_id=? AND generation=? AND source='auto'`,
        )
        .run(title, nextStatus, finishedAt, cid, rootId, generation);
      if (updated.changes > 0 && title !== previousTitleForRefinement) {
        this.ctx.gateway.broadcast('conversation-readers', {
          op: 'event',
          event_type: 'thread.title_updated',
          conversation_id: cid,
          data: {
            conversation_id: cid,
            root_message_id: rootId,
            title,
            title_source: 'auto',
          },
        });
      }
      return;
    }

    // If a refinement pass fails, finalize cleanly while preserving the existing provisional title.
    if (previousTitleForRefinement) {
      db.prepare(
        `UPDATE thread_titles
         SET status='ready', retry_at=0, updated_at=?
         WHERE conversation_id=? AND root_message_id=? AND generation=? AND source='auto'`,
      ).run(finishedAt, cid, rootId, generation);
      return;
    }

    const retryAt = transient && attempts < MAX_AUTO_ATTEMPTS
      ? (this.ctx.now ? this.ctx.now() : Date.now()) + attempts * 60_000
      : 0;
    db.prepare(
      `UPDATE thread_titles
       SET status='failed', retry_at=?, updated_at=?
       WHERE conversation_id=? AND root_message_id=? AND generation=? AND source='auto'`,
    ).run(retryAt, finishedAt, cid, rootId, generation);
  }
}
