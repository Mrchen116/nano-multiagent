import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  chatCredentialFieldDescriptorSchema,
  credentialDeliveryModeSchema,
  credentialHandoffEnvelopeSchema,
  credentialMountSpecSchema,
  credentialTargetBindingSchema,
  privacyNoticeKindForDeliveryMode,
  type ChatCredentialRequest,
  type CredentialDeliveryMode,
  type CredentialMountSpec,
  type CredentialTargetBinding,
} from '@nano/product-contracts';
import { chatHttp } from '@nano/product-contracts/im-chat-http';
import { lifecycle, requireLifecycle } from './agent-lifecycle.js';
import { all, body, fail, now, one, params, transaction, type ImContext, type Row } from './context.js';
import { agentAvailable, ownerAccount } from './identity.js';
import { jsonRouteOptions } from './json-response.js';

const CREDENTIAL_CARD_TTL_MS = 15 * 60 * 1000;
const CLEAR_OP_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const SUBMIT_IN_PROGRESS_CEILING_MS = 45_000;

function formatTargetWithThread(conversationId: string, threadRootId: string | null | undefined): string {
  return threadRootId ? `${conversationId}:${threadRootId}` : conversationId;
}

interface ResolvedAuthority {
  kind: 'personal' | 'ordinary';
  binding?: Row;
  profile: Row;
  agentId: string;
  nodeId: string;
  ownerId: string;
  ownerUserId: string;
}

/**
 * Unified consumer-agnostic protected credential request service for both PA and ordinary Agents.
 *
 * Responsibilities:
 * 1. Authorizes PA (including external Feishu/WeChat sources with Crewden owner-DM card placement)
 *    and ordinary Agents (strictly owner 1:1 direct chats via `ownerAccount(db, profile.owner_id)`).
 * 2. Owns monotonic `(card_seq, clear_seq, cleared_through_card_seq)` per `(agent_id, consumer_id, credential_slot)`,
 *    persistent `mount_spec_json` + immutable `target_binding_json`, and >=7-day clear fence receipts.
 * 3. Relays client-sealed ciphertexts to the target node via `node.credential.handoff` without persisting plaintext,
 *    and enqueues durable terminal wakeups (`pa_source_events` for PA, `agent_credential_wakeups` for ordinary Agents).
 */
export class CredentialRequestsService {
  private readonly submitInFlight = new Map<string, number>();

  constructor(private readonly ctx: ImContext) {}

  private nodeKey(nodeId: string, ownerId: string): { key_id: string; public_key: string } {
    const row = one(
      this.ctx.db,
      'SELECT key_id, public_key FROM node_credential_keys WHERE node_id=? AND owner_id=?',
      nodeId,
      ownerId,
    );
    if (!row) {
      fail(409, {
        code: 'node_credential_key_unavailable',
        message: 'Target node has not registered its X25519 credential key yet.',
      });
    }
    return { key_id: String(row.key_id), public_key: String(row.public_key) };
  }

  private resolveAuthority(conn: Row, input: Row): ResolvedAuthority {
    const db = this.ctx.db;
    const agentId = String(input.agent_id ?? '').trim();
    if (!agentId) fail(422, 'invalid_agent_id');
    const profile = one(db, 'SELECT * FROM agent_profiles WHERE agent_id=? AND node_id=?', agentId, conn.node_id);
    if (!profile || !agentAvailable(db, profile)) fail(409, 'credential_agent_unavailable');
    const existingBinding = one(db, 'SELECT * FROM personal_agent_bindings WHERE agent_id=?', agentId);
    if (existingBinding) {
      const binding = this.ctx.personal!.authority(conn, input);
      return {
        kind: 'personal',
        binding,
        profile,
        agentId: String(binding.agent_id),
        nodeId: String(binding.node_id),
        ownerId: String(binding.owner_id),
        ownerUserId: String(binding.owner_user_id),
      };
    }
    if (profile.owner_id !== conn.owner_id) fail(403, 'credential_agent_forbidden');
    const ownerUser = ownerAccount(db, String(profile.owner_id));
    if (!ownerUser) fail(409, 'credential_owner_unavailable');
    return {
      kind: 'ordinary',
      profile,
      agentId,
      nodeId: String(profile.node_id),
      ownerId: String(profile.owner_id),
      ownerUserId: String(ownerUser.id),
    };
  }

  private verifyOrdinaryOwnerDirectChat(profile: Row, ownerUserId: string, conversationId: string): Row {
    const db = this.ctx.db;
    const sender = this.ctx.messaging.agentUser(String(profile.agent_id)).id;
    const chat = one(
      db,
      `SELECT * FROM conversations c
       WHERE c.id=? AND c.type='direct' AND c.dissolved_at IS NULL AND c.external_source IS NULL
         AND (SELECT COUNT(*) FROM conversation_participants WHERE conversation_id=c.id)=2
         AND (SELECT COUNT(*) FROM conversation_participants WHERE conversation_id=c.id AND user_id IN (?,?))=2`,
      conversationId,
      sender,
      ownerUserId,
    );
    if (!chat) {
      fail(403, 'owner_direct_chat_required');
    }
    return chat;
  }

  private toView(row: Row): ChatCredentialRequest {
    const key = one(
      this.ctx.db,
      'SELECT key_id, public_key FROM node_credential_keys WHERE node_id=? AND owner_id=?',
      row.node_id,
      row.owner_id,
    );
    const deliveryMode = (row.delivery_mode || 'mcp') as CredentialDeliveryMode;
    const privacyNoticeKind = (row.privacy_notice_kind || privacyNoticeKindForDeliveryMode(deliveryMode)) as ChatCredentialRequest['privacy_notice_kind'];
    return {
      request_id: String(row.request_id),
      owner_id: String(row.owner_id),
      agent_id: String(row.agent_id),
      node_id: String(row.node_id),
      consumer_id: String(row.consumer_id),
      credential_slot: String(row.credential_slot),
      delivery_mode: deliveryMode,
      ...(row.requester_display_name ? { requester_display_name: String(row.requester_display_name) } : {}),
      ...(row.target_display ? { target_display: String(row.target_display) } : {}),
      privacy_notice_kind: privacyNoticeKind,
      title: String(row.title),
      description: String(row.description),
      ...(row.official_url ? { official_url: String(row.official_url) } : {}),
      fields: JSON.parse(String(row.fields_json || '[]')),
      status: row.status as ChatCredentialRequest['status'],
      expires_at: String(row.expires_at),
      resolved_at: row.resolved_at ? String(row.resolved_at) : null,
      credential_key_id: String(key?.key_id ?? row.credential_key_id ?? ''),
      credential_public_key: String(key?.public_key ?? row.credential_public_key ?? ''),
    };
  }

  /** Hydrate all credential request cards attached to one chat message. */
  forMessage(messageId: string): ChatCredentialRequest[] {
    const rows = all(
      this.ctx.db,
      'SELECT * FROM credential_requests WHERE message_id=? ORDER BY rowid ASC',
      messageId,
    );
    return rows.map(row => this.toView(row));
  }

  /** Live-adjudicate PA resume authorization. */
  credentialResumeAuthorized(
    binding: Row,
    originalMessageId: string | undefined,
    targetConversationId: string | undefined,
  ): { authorized: boolean; reason?: string; isOwnerPrivate: boolean } {
    const personal = this.ctx.personal;
    if (!personal) return { authorized: false, reason: 'personal_unavailable', isOwnerPrivate: false };
    const state = lifecycle(this.ctx.db, binding.agent_id);
    if (state.desired !== 'enabled') {
      return { authorized: false, reason: 'agent_disabled', isOwnerPrivate: false };
    }
    if (!originalMessageId || !targetConversationId) {
      return { authorized: false, reason: 'missing_origin_reference', isOwnerPrivate: false };
    }
    const chat = one(this.ctx.db, 'SELECT * FROM conversations WHERE id=?', targetConversationId);
    if (!chat || chat.dissolved_at) {
      return { authorized: false, reason: 'conversation_dissolved', isOwnerPrivate: false };
    }
    const isOwnerPrivate = personal.pureOwnerPrivateDestination(binding, targetConversationId);
    if (!personal.sourceAllowed(binding, targetConversationId, 'read')) {
      return { authorized: false, reason: 'source_read_revoked', isOwnerPrivate };
    }
    if (!personal.sourceAllowed(binding, targetConversationId, 'write')) {
      return { authorized: false, reason: 'source_write_revoked', isOwnerPrivate };
    }
    const msg = one(this.ctx.db, 'SELECT * FROM messages WHERE id=? AND conversation_id=?', originalMessageId, targetConversationId);
    if (!msg) {
      return { authorized: false, reason: 'source_message_missing', isOwnerPrivate };
    }
    if (!personal.directOwnerMessage(binding, msg) || !personal.messageAllowed(binding, msg)) {
      return { authorized: false, reason: 'owner_authorization_revoked', isOwnerPrivate };
    }
    return { authorized: true, isOwnerPrivate };
  }

  /** Live-adjudicate ordinary Agent resume authorization (owner 1:1 DM + enabled agent). */
  ordinaryResumeAuthorized(
    profile: Row,
    ownerUserId: string,
    originalMessageId: string | undefined,
    targetConversationId: string | undefined,
  ): { authorized: boolean; reason?: string; isOwnerPrivate: boolean } {
    const db = this.ctx.db;
    const state = lifecycle(db, profile.agent_id);
    if (state.desired !== 'enabled') {
      return { authorized: false, reason: 'agent_disabled', isOwnerPrivate: false };
    }
    if (!targetConversationId) {
      return { authorized: false, reason: 'missing_origin_reference', isOwnerPrivate: false };
    }
    try {
      this.verifyOrdinaryOwnerDirectChat(profile, ownerUserId, targetConversationId);
    } catch {
      return { authorized: false, reason: 'owner_direct_chat_unavailable', isOwnerPrivate: false };
    }
    if (originalMessageId) {
      const msg = one(
        db,
        "SELECT id FROM messages WHERE id=? AND conversation_id=? AND sender_type='user' AND sender_user_id=?",
        originalMessageId,
        targetConversationId,
        ownerUserId,
      );
      if (!msg) return { authorized: false, reason: 'source_message_missing', isOwnerPrivate: true };
    }
    return { authorized: true, isOwnerPrivate: true };
  }

  /** Project a stored `credential.handoff.resolved` PA event payload using live IM authorization state. */
  projectWakeupPayload(binding: Row, rawPayload: Row): Row {
    const outcome = String(rawPayload.outcome ?? 'expired');
    const originalMessageId = typeof rawPayload.original_message_id === 'string' ? rawPayload.original_message_id : undefined;
    const targetConversationId = typeof rawPayload.target_conversation_id === 'string' ? rawPayload.target_conversation_id : undefined;
    const threadRootId = typeof rawPayload.thread_root_id === 'string' ? rawPayload.thread_root_id : null;
    const fallbackOwnerTarget = `conversation:${binding.conversation_id}`;

    const auth = this.credentialResumeAuthorized(binding, originalMessageId, targetConversationId);
    if (!auth.authorized) {
      return {
        consumer_id: rawPayload.consumer_id,
        ...(rawPayload.credential_slot ? { credential_slot: rawPayload.credential_slot } : {}),
        ...(rawPayload.delivery_mode ? { delivery_mode: rawPayload.delivery_mode } : {}),
        outcome,
        lifecycle_revision: rawPayload.lifecycle_revision ?? 1,
        target_conversation_still_allowed: false,
        original_request_still_authorized: false,
        revocation_reason: auth.reason ?? 'revoked',
        fallback_owner_target: fallbackOwnerTarget,
      };
    }

    return {
      consumer_id: rawPayload.consumer_id,
      ...(rawPayload.credential_slot ? { credential_slot: rawPayload.credential_slot } : {}),
      ...(rawPayload.delivery_mode ? { delivery_mode: rawPayload.delivery_mode } : {}),
      ...(Array.isArray(rawPayload.mounted_tools) ? { mounted_tools: rawPayload.mounted_tools } : {}),
      ...(rawPayload.cli_delivery ? { cli_delivery: rawPayload.cli_delivery } : {}),
      ...(Array.isArray(rawPayload.env_names) ? { env_names: rawPayload.env_names } : {}),
      outcome,
      lifecycle_revision: rawPayload.lifecycle_revision ?? 1,
      target_conversation_still_allowed: true,
      original_request_still_authorized: true,
      target_conversation_id: targetConversationId,
      target_conversation_target: formatTargetWithThread(targetConversationId!, threadRootId),
      original_message_id: originalMessageId,
      is_owner_private: auth.isOwnerPrivate,
      fallback_owner_target: fallbackOwnerTarget,
    };
  }

  /** Project a stored ordinary-agent wakeup row using live IM authorization state. */
  projectOrdinaryWakeupPayload(profile: Row, ownerUserId: string, rawPayload: Row): Row {
    const outcome = String(rawPayload.outcome ?? 'expired');
    const originalMessageId = typeof rawPayload.original_message_id === 'string' && rawPayload.original_message_id ? rawPayload.original_message_id : undefined;
    const targetConversationId = typeof rawPayload.target_conversation_id === 'string' ? rawPayload.target_conversation_id : undefined;
    const threadRootId = typeof rawPayload.thread_root_id === 'string' ? rawPayload.thread_root_id : null;

    const auth = this.ordinaryResumeAuthorized(profile, ownerUserId, originalMessageId, targetConversationId);
    if (!auth.authorized) {
      return {
        consumer_id: rawPayload.consumer_id,
        ...(rawPayload.credential_slot ? { credential_slot: rawPayload.credential_slot } : {}),
        ...(rawPayload.delivery_mode ? { delivery_mode: rawPayload.delivery_mode } : {}),
        outcome,
        lifecycle_revision: rawPayload.lifecycle_revision ?? 1,
        target_conversation_still_allowed: false,
        original_request_still_authorized: false,
        revocation_reason: auth.reason ?? 'revoked',
      };
    }

    return {
      consumer_id: rawPayload.consumer_id,
      ...(rawPayload.credential_slot ? { credential_slot: rawPayload.credential_slot } : {}),
      ...(rawPayload.delivery_mode ? { delivery_mode: rawPayload.delivery_mode } : {}),
      ...(Array.isArray(rawPayload.mounted_tools) ? { mounted_tools: rawPayload.mounted_tools } : {}),
      ...(rawPayload.cli_delivery ? { cli_delivery: rawPayload.cli_delivery } : {}),
      ...(Array.isArray(rawPayload.env_names) ? { env_names: rawPayload.env_names } : {}),
      outcome,
      lifecycle_revision: rawPayload.lifecycle_revision ?? 1,
      target_conversation_still_allowed: true,
      original_request_still_authorized: true,
      target_conversation_id: targetConversationId,
      target_conversation_target: formatTargetWithThread(targetConversationId!, threadRootId),
      ...(originalMessageId ? { original_message_id: originalMessageId } : {}),
      is_owner_private: true,
    };
  }

  private buildWakeupPayload(
    updated: Row,
    outcome: 'ready' | 'cancelled' | 'expired',
    mountedTools?: string[],
  ): Row {
    let targetBinding: CredentialTargetBinding | undefined;
    try {
      targetBinding = JSON.parse(String(updated.target_binding_json || 'null')) as CredentialTargetBinding | undefined;
    } catch {
      targetBinding = undefined;
    }
    return {
      consumer_id: String(updated.consumer_id),
      credential_slot: String(updated.credential_slot),
      delivery_mode: String(updated.delivery_mode || 'mcp'),
      outcome,
      lifecycle_revision: Number(updated.lifecycle_revision),
      original_message_id: updated.source_message_id ? String(updated.source_message_id) : undefined,
      target_conversation_id: String(updated.target_conversation_id),
      thread_root_id: updated.thread_root_id ? String(updated.thread_root_id) : null,
      ...(mountedTools?.length ? { mounted_tools: mountedTools } : {}),
      ...(targetBinding?.kind === 'cli'
        ? {
            cli_delivery: targetBinding.delivery,
            ...(targetBinding.env_names?.length ? { env_names: targetBinding.env_names } : {}),
          }
        : {}),
    };
  }

  private enqueueTerminalWakeup(
    updated: Row,
    outcome: 'ready' | 'cancelled' | 'expired',
    mountedTools?: string[],
  ): { paBinding?: Row; ordinaryNotice?: { nodeId: string; agentId: string; lifecycleRevision: number } } {
    const db = this.ctx.db;
    const dedupeKey = `cred_req:${updated.request_id}`;
    const payload = this.buildWakeupPayload(updated, outcome, mountedTools);

    if (updated.binding_id) {
      const binding = one(db, 'SELECT * FROM personal_agent_bindings WHERE binding_id=?', updated.binding_id);
      if (!binding) return {};
      const policy = this.ctx.personal!.policy(binding.binding_id);
      db.prepare(
        `INSERT OR IGNORE INTO pa_source_events(
          binding_id, kind, conversation_id, message_id, payload_json, policy_revision, state, created_at, dedupe_key
        ) VALUES(?, 'credential.handoff.resolved', NULL, NULL, ?, ?, 'pending', ?, ?)`,
      ).run(binding.binding_id, JSON.stringify(payload), policy.revision, now(), dedupeKey);
      return { paBinding: binding };
    }

    const wakeupId = `cw_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
    db.prepare(
      `INSERT OR IGNORE INTO agent_credential_wakeups(
        wakeup_id, agent_id, node_id, conversation_id, request_id, dedupe_key, lifecycle_revision, payload_json, state, created_at
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    ).run(
      wakeupId,
      String(updated.agent_id),
      String(updated.node_id),
      String(updated.target_conversation_id),
      String(updated.request_id),
      dedupeKey,
      Number(updated.lifecycle_revision),
      JSON.stringify(payload),
      now(),
    );
    return {
      ordinaryNotice: {
        nodeId: String(updated.node_id),
        agentId: String(updated.agent_id),
        lifecycleRevision: Number(updated.lifecycle_revision),
      },
    };
  }

  private notifyOrdinaryWakeup(notice: { nodeId: string; agentId: string; lifecycleRevision: number } | undefined): void {
    if (!notice) return;
    this.ctx.gateway.send(notice.nodeId, {
      type: 'credential.handoff.resolved',
      payload: {
        agent_id: notice.agentId,
        lifecycle_revision: notice.lifecycleRevision,
      },
    });
  }

  private ensureSlotSequenceRow(agentId: string, consumerId: string, slotId: string): Row {
    this.ctx.db
      .prepare(
        `INSERT OR IGNORE INTO credential_slot_sequences(
          agent_id, consumer_id, credential_slot, last_card_seq, last_clear_seq, cleared_through_card_seq
        ) VALUES(?, ?, ?, 0, 0, 0)`,
      )
      .run(agentId, consumerId, slotId);
    return one(
      this.ctx.db,
      'SELECT * FROM credential_slot_sequences WHERE agent_id=? AND consumer_id=? AND credential_slot=?',
      agentId,
      consumerId,
      slotId,
    )!;
  }

  /** Unified gateway RPC: `credential.request.create` (supports PA + ordinary Agent 1:1 owner DM). */
  create(conn: Row, input: Row): Row {
    const auth = this.resolveAuthority(conn, input);
    const db = this.ctx.db;
    const messaging = this.ctx.messaging;

    const fields = Array.isArray(input.fields)
      ? input.fields.map(f => chatCredentialFieldDescriptorSchema.parse(f))
      : [];
    if (!fields.length) fail(422, 'credential_fields_required');

    const consumerId = String(input.consumer_id ?? '').trim();
    const slotId = String(input.credential_slot ?? '').trim();
    const title = String(input.title ?? '').trim();
    const description = String(input.description ?? '').trim();
    const targetDisplay = String(input.target_display ?? '').trim();
    const deliveryMode = credentialDeliveryModeSchema.parse(input.delivery_mode);
    const targetBinding = credentialTargetBindingSchema.parse(input.target_binding);
    const modeMatches =
      (deliveryMode === 'mcp' && (targetBinding.kind === 'mcp_http' || targetBinding.kind === 'mcp_stdio'))
      || (deliveryMode === 'cli' && targetBinding.kind === 'cli')
      || (deliveryMode === 'ssh' && targetBinding.kind === 'ssh');
    if (!modeMatches) fail(422, 'invalid_credential_target_binding');
    const mountSpec = input.mount_spec !== undefined ? credentialMountSpecSchema.parse(input.mount_spec) : undefined;
    const rawOfficialUrl = typeof input.official_url === 'string' && input.official_url.trim() ? input.official_url.trim() : null;
    if (rawOfficialUrl && !/^https?:\/\//i.test(rawOfficialUrl)) fail(422, 'invalid_official_url');
    const officialUrl = rawOfficialUrl;
    if (!consumerId || !slotId || !title || !targetDisplay) fail(422, 'invalid_credential_request');

    let cardConversationId: string;
    let targetConversationId: string;
    let sourceMessageId = typeof input.source_message_id === 'string' && input.source_message_id.trim() ? input.source_message_id.trim() : '';
    let threadRootId: string | null = null;
    let conversationUrl: string | undefined;

    if (auth.kind === 'personal') {
      const binding = auth.binding!;
      if (!sourceMessageId) fail(422, 'source_message_id_required');
      this.ctx.personal!.ownerMessage(binding, sourceMessageId);
      const sourceMsg = one(db, 'SELECT * FROM messages WHERE id=?', sourceMessageId)!;
      targetConversationId = String(sourceMsg.conversation_id);
      threadRootId = sourceMsg.thread_root_id ? String(sourceMsg.thread_root_id) : null;
      cardConversationId = String(binding.conversation_id);
      conversationUrl = `${this.ctx.publicUrl.replace(/\/$/, '')}/chat/${encodeURIComponent(cardConversationId)}`;
    } else {
      let resolvedConversationId = typeof input.conversation_id === 'string' && input.conversation_id.trim() ? input.conversation_id.trim() : '';
      if (sourceMessageId) {
        const sourceMsg = one(
          db,
          "SELECT id, conversation_id, thread_root_id, sender_type, sender_user_id FROM messages WHERE id=?",
          sourceMessageId,
        );
        if (!sourceMsg || sourceMsg.sender_type !== 'user' || String(sourceMsg.sender_user_id) !== auth.ownerUserId) {
          fail(403, 'direct_owner_evidence_required');
        }
        if (resolvedConversationId && String(sourceMsg.conversation_id) !== resolvedConversationId) {
          fail(403, 'source_message_conversation_mismatch');
        }
        resolvedConversationId = String(sourceMsg.conversation_id);
        threadRootId = sourceMsg.thread_root_id ? String(sourceMsg.thread_root_id) : null;
      }
      if (!resolvedConversationId) {
        resolvedConversationId = messaging.resolveTarget(auth.agentId, `user:${auth.ownerUserId}`, false) ?? '';
      }
      if (!resolvedConversationId) fail(403, 'owner_direct_chat_required');
      this.verifyOrdinaryOwnerDirectChat(auth.profile, auth.ownerUserId, resolvedConversationId);
      cardConversationId = resolvedConversationId;
      targetConversationId = resolvedConversationId;
    }

    const key = this.nodeKey(auth.nodeId, auth.ownerId);
    const lifecycleRev = Number(input.lifecycle_revision ?? lifecycle(db, auth.agentId).revision);
    const requesterDisplayName = String(auth.profile.display_name || auth.agentId);
    const privacyNoticeKind = privacyNoticeKindForDeliveryMode(deliveryMode);

    const created = transaction(db, () => {
      requireLifecycle(db, auth.agentId, lifecycleRev);

      const existing = one(
        db,
        `SELECT * FROM credential_requests
         WHERE agent_id=? AND consumer_id=? AND credential_slot=? AND status='pending' AND expires_at>?
         ORDER BY card_seq DESC LIMIT 1`,
        auth.agentId,
        consumerId,
        slotId,
        now(),
      );
      const serializedBinding = JSON.stringify(targetBinding);
      const serializedMountSpec = mountSpec ? JSON.stringify(mountSpec) : null;
      if (
        existing
        && Number(existing.lifecycle_revision) === lifecycleRev
        && String(existing.conversation_id) === cardConversationId
        && String(existing.delivery_mode) === deliveryMode
        && String(existing.target_binding_json ?? '') === serializedBinding
        && (existing.mount_spec_json ?? null) === serializedMountSpec
      ) {
        return {
          reused: true as const,
          request_id: String(existing.request_id),
          message_id: String(existing.message_id),
          conversation_id: String(existing.conversation_id),
          status: existing.status as 'pending' | 'verified',
          card_seq: Number(existing.card_seq),
          lifecycle_revision: Number(existing.lifecycle_revision),
        };
      }

      const seqRow = this.ensureSlotSequenceRow(auth.agentId, consumerId, slotId);
      const nextCardSeq = Number(seqRow.last_card_seq) + 1;
      db.prepare(
        'UPDATE credential_slot_sequences SET last_card_seq=? WHERE agent_id=? AND consumer_id=? AND credential_slot=?',
      ).run(nextCardSeq, auth.agentId, consumerId, slotId);

      const requestId = `cred_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
      const expiresAt = new Date(Date.now() + CREDENTIAL_CARD_TTL_MS).toISOString();
      const at = now();
      const sender = messaging.agentUser(auth.agentId).id;
      const leadText = deliveryMode === 'cli'
        ? `需要配置「${title}」，请核对下方目标命令并在受保护卡片中填写（不进入聊天记录或模型上下文，仅交给本次受控命令使用）：`
        : `需要配置「${title}」，请核对下方目标地址并在受保护卡片中填写并验证（客户端加密直交本机节点，不会进入聊天或模型上下文）：`;

      const message = messaging.records.insert(
        cardConversationId,
        sender,
        'agent',
        leadText,
        [],
        null,
        'completed',
        { publish: false },
      );

      db.prepare(
        `INSERT INTO credential_requests(
          request_id, binding_id, owner_id, owner_user_id, agent_id, node_id, lifecycle_revision,
          card_seq, last_attempt_seq, consumer_id, credential_slot, delivery_mode,
          requester_display_name, target_display, privacy_notice_kind,
          target_binding_json, mount_spec_json,
          title, description, official_url, fields_json, source_message_id, target_conversation_id, thread_root_id,
          message_id, conversation_id, status, expires_at, created_at,
          credential_key_id, credential_public_key
        ) VALUES(?,?,?,?,?,?,?,?,0,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?,?,?)`,
      ).run(
        requestId,
        auth.binding ? String(auth.binding.binding_id) : null,
        auth.ownerId,
        auth.ownerUserId,
        auth.agentId,
        auth.nodeId,
        lifecycleRev,
        nextCardSeq,
        consumerId,
        slotId,
        deliveryMode,
        requesterDisplayName,
        targetDisplay,
        privacyNoticeKind,
        JSON.stringify(targetBinding),
        mountSpec ? JSON.stringify(mountSpec) : null,
        title,
        description,
        officialUrl,
        JSON.stringify(fields),
        sourceMessageId,
        targetConversationId,
        threadRootId,
        message.id,
        cardConversationId,
        expiresAt,
        at,
        key.key_id,
        key.public_key,
      );

      const hydrated = messaging.message(message.id);
      const frame = messaging.records.chatEvent(
        cardConversationId,
        message.id,
        { type: 'message.completed', data: hydrated },
        'completed',
        false,
      );

      return {
        reused: false as const,
        request_id: requestId,
        message_id: message.id,
        conversation_id: cardConversationId,
        status: 'pending' as const,
        card_seq: nextCardSeq,
        lifecycle_revision: lifecycleRev,
        message: hydrated,
        frame,
      };
    });

    if (!created.reused && created.message && created.frame) {
      messaging.publishMessages([created.message], { deferDelivery: true });
      messaging.publishCommitted(created.frame);
    }

    return {
      request_id: created.request_id,
      message_id: created.message_id,
      conversation_id: created.conversation_id,
      ...(conversationUrl ? { conversation_url: conversationUrl } : {}),
      status: created.status,
      card_seq: created.card_seq,
      lifecycle_revision: created.lifecycle_revision,
    };
  }

  /** Unified gateway RPC: `credential.request.clear_fence` (idempotent by `clear_operation_id`). */
  clearFence(conn: Row, input: Row): Row {
    const auth = this.resolveAuthority(conn, input);
    const db = this.ctx.db;
    const messaging = this.ctx.messaging;
    const consumerId = String(input.consumer_id ?? '').trim();
    const slotId = String(input.credential_slot ?? '').trim();
    const clearOpId = String(input.clear_operation_id ?? '').trim();
    const snapshotCardSeq = Number(input.snapshot_card_seq ?? 0);
    const isRetry = input.is_retry === true;
    const lifecycleRev = Number(input.lifecycle_revision ?? lifecycle(db, auth.agentId).revision);

    const out = transaction(db, () => {
      requireLifecycle(db, auth.agentId, lifecycleRev);

      const prior = one(db, 'SELECT * FROM credential_clear_operations WHERE clear_operation_id=?', clearOpId);
      if (prior) {
        if (prior.agent_id !== auth.agentId || prior.consumer_id !== consumerId || prior.credential_slot !== slotId) {
          fail(409, 'clear_operation_id_slot_mismatch');
        }
        return {
          clear_seq: Number(prior.clear_seq),
          cleared_through_card_seq: Number(prior.cleared_through_card_seq),
          idempotent: true,
          expiredFrames: [] as ReturnType<typeof messaging.records.chatEvent>[],
        };
      }

      const seqRow = this.ensureSlotSequenceRow(auth.agentId, consumerId, slotId);
      const lastCardSeq = Number(seqRow.last_card_seq);
      if (isRetry && lastCardSeq > snapshotCardSeq) {
        return {
          error_code: 'clear_superseded_by_newer_card' as const,
          message: 'A newer credential card was issued while the previous clear attempt was pending.',
          expiredFrames: [] as ReturnType<typeof messaging.records.chatEvent>[],
        };
      }

      const nextClearSeq = Number(seqRow.last_clear_seq) + 1;
      const clearedThrough = Math.max(Number(seqRow.cleared_through_card_seq), lastCardSeq);
      db.prepare(
        `UPDATE credential_slot_sequences
         SET last_clear_seq=?, cleared_through_card_seq=?
         WHERE agent_id=? AND consumer_id=? AND credential_slot=?`,
      ).run(nextClearSeq, clearedThrough, auth.agentId, consumerId, slotId);

      const toCancel = all(
        db,
        `SELECT request_id, message_id, conversation_id FROM credential_requests
         WHERE agent_id=? AND consumer_id=? AND credential_slot=? AND status='pending' AND card_seq<=?`,
        auth.agentId,
        consumerId,
        slotId,
        clearedThrough,
      );
      const at = now();
      const expiredFrames: ReturnType<typeof messaging.records.chatEvent>[] = [];
      for (const row of toCancel) {
        const res = db
          .prepare("UPDATE credential_requests SET status='cancelled', resolved_at=? WHERE request_id=? AND status='pending'")
          .run(at, row.request_id);
        if (res.changes === 1) {
          const hydrated = messaging.message(row.message_id);
          expiredFrames.push(
            messaging.records.chatEvent(row.conversation_id, row.message_id, { type: 'message.completed', data: hydrated }, 'completed', false),
          );
        }
      }

      db.prepare(
        `INSERT INTO credential_clear_operations(
          clear_operation_id, agent_id, consumer_id, credential_slot, lifecycle_revision,
          clear_seq, cleared_through_card_seq, created_at
        ) VALUES(?,?,?,?,?,?,?,?)`,
      ).run(clearOpId, auth.agentId, consumerId, slotId, lifecycleRev, nextClearSeq, clearedThrough, at);

      return {
        clear_seq: nextClearSeq,
        cleared_through_card_seq: clearedThrough,
        expiredFrames,
      };
    });

    for (const frame of out.expiredFrames) messaging.publishCommitted(frame);
    if ('error_code' in out && out.error_code) {
      return { error_code: out.error_code, message: out.message };
    }
    return {
      clear_seq: out.clear_seq,
      cleared_through_card_seq: out.cleared_through_card_seq,
      ...(out.idempotent ? { idempotent: true } : {}),
    };
  }

  /** Unified gateway RPC: `credential.request.resume_check` (supports PA & ordinary Agents). */
  resumeCheck(conn: Row, input: Row): Row {
    const auth = this.resolveAuthority(conn, input);
    const originalMessageId = typeof input.original_message_id === 'string' && input.original_message_id ? input.original_message_id : undefined;
    const targetConversationId = typeof input.target_conversation_id === 'string' ? input.target_conversation_id : undefined;
    const check = auth.kind === 'personal'
      ? this.credentialResumeAuthorized(auth.binding!, originalMessageId, targetConversationId)
      : this.ordinaryResumeAuthorized(auth.profile, auth.ownerUserId, originalMessageId, targetConversationId);
    return {
      authorized: check.authorized,
      ...(check.reason ? { reason: check.reason } : {}),
    };
  }

  /** Ordinary Agent durable wakeup pull: `credential.wakeups.read`. */
  readWakeups(conn: Row, input: Row): Row {
    const auth = this.resolveAuthority(conn, input);
    const db = this.ctx.db;
    const limit = Math.trunc(Math.max(1, Math.min(50, Number(input.limit) || 20)));
    const state = lifecycle(db, auth.agentId);
    if (state.desired !== 'enabled') return { items: [] };
    const rows = all(
      db,
      `SELECT * FROM agent_credential_wakeups
       WHERE agent_id=? AND node_id=? AND state='pending' AND lifecycle_revision=?
       ORDER BY rowid ASC LIMIT ?`,
      auth.agentId,
      auth.nodeId,
      state.revision,
      limit,
    );
    return {
      items: rows.map(row => ({
        wakeup_id: String(row.wakeup_id),
        agent_id: String(row.agent_id),
        conversation_id: String(row.conversation_id),
        request_id: String(row.request_id),
        dedupe_key: String(row.dedupe_key),
        lifecycle_revision: Number(row.lifecycle_revision),
        payload: this.projectOrdinaryWakeupPayload(auth.profile, auth.ownerUserId, JSON.parse(String(row.payload_json || '{}'))),
        created_at: String(row.created_at),
      })),
    };
  }

  /** Ordinary Agent durable wakeup ack: `credential.wakeups.ack`. */
  ackWakeups(conn: Row, input: Row): Row {
    const auth = this.resolveAuthority(conn, input);
    const db = this.ctx.db;
    const ids = Array.isArray(input.wakeup_ids) ? input.wakeup_ids.map(String) : [];
    const acknowledged: string[] = [];
    transaction(db, () => {
      const at = now();
      for (const id of ids) {
        const res = db
          .prepare("UPDATE agent_credential_wakeups SET state='acked', acked_at=? WHERE wakeup_id=? AND agent_id=? AND node_id=? AND state='pending'")
          .run(at, id, auth.agentId, auth.nodeId);
        if (res.changes === 1) acknowledged.push(id);
      }
    });
    return { acknowledged };
  }

  /** Retry pending ordinary Agent credential wakeups on node heartbeat / reconnect. */
  retryWakeups(conn: Row): void {
    const rows = all(
      this.ctx.db,
      `SELECT DISTINCT w.agent_id, w.lifecycle_revision
       FROM agent_credential_wakeups w
       WHERE w.node_id=? AND w.state='pending'`,
      conn.node_id,
    );
    for (const row of rows) {
      const state = lifecycle(this.ctx.db, String(row.agent_id));
      if (state.desired === 'enabled' && state.revision === Number(row.lifecycle_revision)) {
        this.notifyOrdinaryWakeup({
          nodeId: String(conn.node_id),
          agentId: String(row.agent_id),
          lifecycleRevision: Number(row.lifecycle_revision),
        });
      }
    }
  }

  /** Owner HTTP: `POST /im/v1/credential-requests/:request_id/submit` */
  async submit(user: Row, requestId: string, rawBody: Row): Promise<{ credential_request: ChatCredentialRequest }> {
    const db = this.ctx.db;
    const messaging = this.ctx.messaging;
    const credentialKeyId = typeof rawBody.credential_key_id === 'string' ? rawBody.credential_key_id.trim() : '';
    const parsedEnv = credentialHandoffEnvelopeSchema.safeParse(rawBody.envelope);
    if (!credentialKeyId || !parsedEnv.success) {
      fail(422, { code: 'invalid_credential_envelope', message: 'Encrypted credential envelope is malformed.' });
    }

    const row = one(db, 'SELECT * FROM credential_requests WHERE request_id=?', requestId);
    if (!row) fail(404, 'credential_request_not_found');
    if (row.owner_id !== user.owner_id || row.owner_user_id !== user.id) {
      fail(403, 'credential_request_forbidden');
    }

    const inflightSince = this.submitInFlight.get(requestId);
    if (inflightSince !== undefined && Date.now() - inflightSince < SUBMIT_IN_PROGRESS_CEILING_MS) {
      fail(409, {
        code: 'credential_submit_in_progress',
        message: 'A verification attempt for this card is already in progress.',
        credential_request: this.toView(row),
      });
    }

    const terminalCheck = transaction(db, () => {
      const current = one(db, 'SELECT * FROM credential_requests WHERE request_id=?', requestId)!;
      const agentState = lifecycle(db, current.agent_id);
      const lifecycleRevoked = agentState.desired !== 'enabled' || agentState.revision !== Number(current.lifecycle_revision);
      const expired = current.status === 'pending' && current.expires_at <= now();
      if (current.status === 'pending' && (expired || lifecycleRevoked)) {
        const res = db
          .prepare("UPDATE credential_requests SET status='expired', resolved_at=? WHERE request_id=? AND status='pending'")
          .run(now(), requestId);
        const updated = one(db, 'SELECT * FROM credential_requests WHERE request_id=?', requestId)!;
        const wake = res.changes === 1 && !lifecycleRevoked ? this.enqueueTerminalWakeup(updated, 'expired') : {};
        const frame = res.changes === 1
          ? messaging.records.chatEvent(
              updated.conversation_id,
              updated.message_id,
              { type: 'message.completed', data: messaging.message(updated.message_id) },
              'completed',
              false,
            )
          : undefined;
        return {
          terminal: true as const,
          code: lifecycleRevoked ? 'agent_lifecycle_revoked' : 'credential_request_expired',
          row: updated,
          frame,
          ...wake,
        };
      }
      if (current.status !== 'pending') {
        return { terminal: true as const, code: `credential_request_${current.status}`, row: current };
      }
      const nextAttemptSeq = Number(current.last_attempt_seq) + 1;
      db.prepare('UPDATE credential_requests SET last_attempt_seq=? WHERE request_id=?').run(nextAttemptSeq, requestId);
      return { terminal: false as const, row: { ...current, last_attempt_seq: nextAttemptSeq } as Row, attemptSeq: nextAttemptSeq };
    });

    if (terminalCheck.terminal) {
      if ('frame' in terminalCheck && terminalCheck.frame) messaging.publishCommitted(terminalCheck.frame);
      if ('paBinding' in terminalCheck && terminalCheck.paBinding) this.ctx.personal?.wake(terminalCheck.paBinding);
      if ('ordinaryNotice' in terminalCheck) this.notifyOrdinaryWakeup(terminalCheck.ordinaryNotice);
      fail(409, {
        code: terminalCheck.code,
        message: 'This credential card is no longer pending.',
        credential_request: this.toView(terminalCheck.row),
      });
    }

    const submitAttemptId = randomUUID();
    const attemptSeq = terminalCheck.attemptSeq;
    const cardSeq = Number(terminalCheck.row.card_seq);
    const targetBinding = JSON.parse(String(terminalCheck.row.target_binding_json)) as CredentialTargetBinding;
    const mountSpec = terminalCheck.row.mount_spec_json
      ? (JSON.parse(String(terminalCheck.row.mount_spec_json)) as CredentialMountSpec)
      : undefined;
    const fields = JSON.parse(String(terminalCheck.row.fields_json || '[]'));

    this.submitInFlight.set(requestId, Date.now());
    let nodeOutcome: { status: string; error_code?: string; message?: string; mounted_tools?: string[] };
    try {
      try {
        nodeOutcome = await this.ctx.gateway.request(terminalCheck.row.node_id, 'node.credential.handoff', {
          action: 'submit',
          agent_id: terminalCheck.row.agent_id,
          owner_id: terminalCheck.row.owner_id,
          node_id: terminalCheck.row.node_id,
          consumer_id: terminalCheck.row.consumer_id,
          credential_slot: terminalCheck.row.credential_slot,
          request_id: requestId,
          submit_attempt_id: submitAttemptId,
          card_seq: cardSeq,
          attempt_seq: attemptSeq,
          delivery_mode: terminalCheck.row.delivery_mode,
          target_display: terminalCheck.row.target_display,
          target_binding: targetBinding,
          ...(mountSpec ? { mount_spec: mountSpec } : {}),
          fields,
          credential_key_id: credentialKeyId,
          envelope: parsedEnv.data,
        });
      } catch {
        try {
          nodeOutcome = await this.ctx.gateway.request(terminalCheck.row.node_id, 'node.credential.handoff', {
            action: 'status',
            agent_id: terminalCheck.row.agent_id,
            owner_id: terminalCheck.row.owner_id,
            node_id: terminalCheck.row.node_id,
            consumer_id: terminalCheck.row.consumer_id,
            credential_slot: terminalCheck.row.credential_slot,
            request_id: requestId,
            submit_attempt_id: submitAttemptId,
            card_seq: cardSeq,
            attempt_seq: attemptSeq,
          });
        } catch {
          nodeOutcome = {
            status: 'unknown',
            error_code: 'node_unreachable',
            message: 'Unable to confirm verification with target node. Please retry once the node is online.',
          };
        }
      }
    } finally {
      this.submitInFlight.delete(requestId);
    }

    if (nodeOutcome.status === 'in_progress') {
      this.submitInFlight.set(requestId, Date.now());
      fail(409, {
        code: 'credential_submit_in_progress',
        message: 'Verification is still running on the target node.',
        credential_request: this.toView(one(db, 'SELECT * FROM credential_requests WHERE request_id=?', requestId)!),
      });
    }

    if (nodeOutcome.status === 'unknown') {
      fail(503, {
        code: nodeOutcome.error_code ?? 'credential_verification_unknown',
        message: nodeOutcome.message ?? 'Verification status could not be confirmed; your input was preserved so you can retry.',
      });
    }

    if (nodeOutcome.status === 'failed') {
      const current = one(db, 'SELECT * FROM credential_requests WHERE request_id=?', requestId)!;
      fail(422, {
        code: nodeOutcome.error_code ?? 'credential_verification_failed',
        message: nodeOutcome.message ?? 'Credential verification failed. Please check and retry.',
        credential_request: this.toView(current),
      });
    }

    if (nodeOutcome.status === 'superseded') {
      const expired = transaction(db, () => {
        const res = db
          .prepare("UPDATE credential_requests SET status='expired', resolved_at=? WHERE request_id=? AND status='pending'")
          .run(now(), requestId);
        const updated = one(db, 'SELECT * FROM credential_requests WHERE request_id=?', requestId)!;
        const frame = res.changes === 1
          ? messaging.records.chatEvent(
              updated.conversation_id,
              updated.message_id,
              { type: 'message.completed', data: messaging.message(updated.message_id) },
              'completed',
              false,
            )
          : undefined;
        return { updated, frame };
      });
      if (expired.frame) messaging.publishCommitted(expired.frame);
      fail(409, {
        code: 'credential_request_superseded',
        message: 'A newer credential submission or clear operation superseded this card.',
        credential_request: this.toView(expired.updated),
      });
    }

    const verified = transaction(db, () => {
      const res = db
        .prepare("UPDATE credential_requests SET status='verified', resolved_at=? WHERE request_id=? AND status='pending'")
        .run(now(), requestId);
      const updated = one(db, 'SELECT * FROM credential_requests WHERE request_id=?', requestId)!;
      let frame: ReturnType<typeof messaging.records.chatEvent> | undefined;
      let wake: { paBinding?: Row; ordinaryNotice?: { nodeId: string; agentId: string; lifecycleRevision: number } } = {};
      if (res.changes === 1) {
        wake = this.enqueueTerminalWakeup(updated, 'ready', nodeOutcome.mounted_tools);
        frame = messaging.records.chatEvent(
          updated.conversation_id,
          updated.message_id,
          { type: 'message.completed', data: messaging.message(updated.message_id) },
          'completed',
          false,
        );
      }
      return { updated, frame, ...wake, transitioned: res.changes === 1 };
    });

    if (verified.frame) messaging.publishCommitted(verified.frame);
    if (verified.transitioned && verified.paBinding) this.ctx.personal?.wake(verified.paBinding);
    if (verified.transitioned) this.notifyOrdinaryWakeup(verified.ordinaryNotice);

    if (!verified.transitioned && verified.updated.status !== 'verified') {
      fail(409, {
        code: `credential_request_${verified.updated.status}`,
        message: 'This credential card already ended.',
        credential_request: this.toView(verified.updated),
      });
    }

    return { credential_request: this.toView(verified.updated) };
  }

  /** Owner HTTP: `POST /im/v1/credential-requests/:request_id/cancel` */
  cancel(user: Row, requestId: string): { credential_request: ChatCredentialRequest } {
    const db = this.ctx.db;
    const messaging = this.ctx.messaging;
    const existing = one(db, 'SELECT * FROM credential_requests WHERE request_id=?', requestId);
    if (!existing) fail(404, 'credential_request_not_found');
    if (existing.owner_id !== user.owner_id || existing.owner_user_id !== user.id) {
      fail(403, 'credential_request_forbidden');
    }

    const res = transaction(db, () => {
      const current = one(db, 'SELECT * FROM credential_requests WHERE request_id=?', requestId)!;
      const agentState = lifecycle(db, current.agent_id);
      const revoked = agentState.desired !== 'enabled' || agentState.revision !== Number(current.lifecycle_revision);
      const expired = current.status === 'pending' && current.expires_at <= now();
      if (current.status === 'pending' && (revoked || expired)) {
        const upd = db
          .prepare("UPDATE credential_requests SET status='expired', resolved_at=? WHERE request_id=? AND status='pending'")
          .run(now(), requestId);
        const updated = one(db, 'SELECT * FROM credential_requests WHERE request_id=?', requestId)!;
        const wake = upd.changes === 1 && !revoked ? this.enqueueTerminalWakeup(updated, 'expired') : {};
        const frame = upd.changes === 1
          ? messaging.records.chatEvent(
              updated.conversation_id,
              updated.message_id,
              { type: 'message.completed', data: messaging.message(updated.message_id) },
              'completed',
              false,
            )
          : undefined;
        return {
          alreadyTerminal: true as const,
          code: revoked ? 'agent_lifecycle_revoked' : 'credential_request_expired',
          updated,
          frame,
          ...wake,
        };
      }
      if (current.status !== 'pending') {
        return { alreadyTerminal: true as const, code: `credential_request_${current.status}`, updated: current };
      }

      const upd = db
        .prepare("UPDATE credential_requests SET status='cancelled', resolved_at=? WHERE request_id=? AND status='pending'")
        .run(now(), requestId);
      const updated = one(db, 'SELECT * FROM credential_requests WHERE request_id=?', requestId)!;
      const wake = upd.changes === 1 ? this.enqueueTerminalWakeup(updated, 'cancelled') : {};
      const frame = upd.changes === 1
        ? messaging.records.chatEvent(
            updated.conversation_id,
            updated.message_id,
            { type: 'message.completed', data: messaging.message(updated.message_id) },
            'completed',
            false,
          )
        : undefined;
      return { alreadyTerminal: false as const, updated, frame, ...wake };
    });

    if ('frame' in res && res.frame) messaging.publishCommitted(res.frame);
    if ('paBinding' in res && res.paBinding) this.ctx.personal?.wake(res.paBinding);
    if ('ordinaryNotice' in res) this.notifyOrdinaryWakeup(res.ordinaryNotice);
    if (res.alreadyTerminal) {
      fail(409, {
        code: res.code,
        message: 'This credential card is already finalized.',
        credential_request: this.toView(res.updated),
      });
    }
    return { credential_request: this.toView(res.updated) };
  }

  /** Expire all pending credential cards & discard pending wakeups for a disabled agent. */
  expireForAgent(agentId: string): void {
    const db = this.ctx.db;
    const messaging = this.ctx.messaging;
    const frames = transaction(db, () => {
      const at = now();
      const pendingCards = all(
        db,
        "SELECT request_id, message_id, conversation_id FROM credential_requests WHERE agent_id=? AND status='pending'",
        agentId,
      );
      const out: ReturnType<typeof messaging.records.chatEvent>[] = [];
      for (const card of pendingCards) {
        const res = db
          .prepare("UPDATE credential_requests SET status='expired', resolved_at=? WHERE request_id=? AND status='pending'")
          .run(at, card.request_id);
        if (res.changes === 1) {
          const hydrated = messaging.message(card.message_id);
          out.push(
            messaging.records.chatEvent(card.conversation_id, card.message_id, { type: 'message.completed', data: hydrated }, 'completed', false),
          );
        }
      }
      db.prepare("UPDATE agent_credential_wakeups SET state='acked', acked_at=? WHERE agent_id=? AND state='pending'").run(at, agentId);
      return out;
    });
    for (const frame of frames) messaging.publishCommitted(frame);
  }

  /** Periodic sweep: expire overdue cards, enqueue expiry wakeups, and prune >7d clear receipts. */
  expire(): void {
    const db = this.ctx.db;
    const messaging = this.ctx.messaging;
    const at = now();
    const clearCutoff = new Date(Date.now() - CLEAR_OP_RETENTION_MS).toISOString();

    const expiredCards = all(
      db,
      "SELECT request_id FROM credential_requests WHERE status='pending' AND expires_at<=?",
      at,
    );
    const paBindings = new Map<string, Row>();
    const ordinaryNotices = new Map<string, { nodeId: string; agentId: string; lifecycleRevision: number }>();
    const frames: ReturnType<typeof messaging.records.chatEvent>[] = [];

    for (const item of expiredCards) {
      transaction(db, () => {
        const res = db
          .prepare("UPDATE credential_requests SET status='expired', resolved_at=? WHERE request_id=? AND status='pending'")
          .run(at, item.request_id);
        if (res.changes !== 1) return;
        const updated = one(db, 'SELECT * FROM credential_requests WHERE request_id=?', item.request_id)!;
        const wake = this.enqueueTerminalWakeup(updated, 'expired');
        if (wake.paBinding) paBindings.set(String(wake.paBinding.binding_id), wake.paBinding);
        if (wake.ordinaryNotice) ordinaryNotices.set(`${wake.ordinaryNotice.nodeId}:${wake.ordinaryNotice.agentId}`, wake.ordinaryNotice);
        const hydrated = messaging.message(updated.message_id);
        frames.push(
          messaging.records.chatEvent(updated.conversation_id, updated.message_id, { type: 'message.completed', data: hydrated }, 'completed', false),
        );
      });
    }

    db.prepare('DELETE FROM credential_clear_operations WHERE created_at<?').run(clearCutoff);
    for (const frame of frames) messaging.publishCommitted(frame);
    for (const binding of paBindings.values()) this.ctx.personal?.wake(binding);
    for (const notice of ordinaryNotices.values()) this.notifyOrdinaryWakeup(notice);
  }
}

/** Register owner HTTP routes for protected credential request card submission & cancellation. */
export function registerCredentialRequestRoutes(
  app: FastifyInstance,
  ctx: ImContext,
  service: CredentialRequestsService,
): void {
  const user = (req: unknown) => ctx.identity.authenticateRequest(req as never);
  app.route({
    ...jsonRouteOptions(chatHttp.submitCredentialRequest),
    handler: req => service.submit(user(req), String(params(req).request_id), body(req)),
  });
  app.route({
    ...jsonRouteOptions(chatHttp.cancelCredentialRequest),
    handler: req => service.cancel(user(req), String(params(req).request_id)),
  });
}
