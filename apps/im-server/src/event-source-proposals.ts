import { checkEventTarget, type EventTarget } from './gmail-authorization.js';
import { requireLegacySecrets } from './node-secrets.js';
import { eventHttp } from '@nano/product-contracts/im-event-source-http';
import { jsonRouteOptions } from './json-response.js';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  EVENT_SOURCE_PROPOSAL_ACTIONS,
  EVENT_SOURCE_TYPES,
  gmailConfigSchema,
  localPluginConfigSchema,
  webhookConfigSchema,
  type ChatEventSourceProposal,
  type EventSourceProposalAction,
  type EventSourceProposalCreateFrame,
  type EventSourceProposalDraft,
  type EventSourceType,
} from '@nano/product-contracts';
import { lifecycle } from './agent-lifecycle.js';
import { requireSettingsNodeOnline } from './agent-settings.js';
import { canAgentAccessConversation } from './collaboration.js';
import { all, body, fail, now, one, params, transaction, type ImContext, type Row } from './context.js';
import type { EventSourceService } from './event-sources.js';
import { agentAvailable, canAccessSpace, ownerAccount } from './identity.js';
import { paPrincipal } from './pa-principal.js';

const FORBIDDEN_CREDENTIAL_KEYS = new Set([
  'secret',
  'secrets',
  'env',
  'token',
  'password',
  'passwd',
  'api_key',
  'apikey',
  'access_token',
  'refresh_token',
  'client_secret',
  'private_key',
]);

function assertNoCredentialFields(obj: unknown): void {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    for (const item of obj) assertNoCredentialFields(item);
    return;
  }
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    if (FORBIDDEN_CREDENTIAL_KEYS.has(key.trim().toLowerCase())) {
      fail(422, {
        code: 'proposal_credentials_not_allowed',
        message: '聊天确认卡片不支持直接收集凭据字段，请前往事件源设置页配置凭据或在本地配置后注册。',
      });
    }
    if (value && typeof value === 'object') assertNoCredentialFields(value);
  }
}

function sourceTypeLabel(type: EventSourceType): string {
  if (type === 'gmail') return 'Gmail 邮箱';
  if (type === 'webhook') return '通用外部推送 (Webhook)';
  return '节点本地监听 (Local Plugin)';
}

function actionLeadText(action: EventSourceProposalAction, displayName: string, origin?: string): string {
  if (origin === 'fault_repair') return `「${displayName}」监听脚本出现异常，我已准备好同源修复更新，确认后生效：`;
  if (action === 'create') return `我已准备好新增外部事件源「${displayName}」，请确认后生效：`;
  if (action === 'update') return `我已准备好更新外部事件源「${displayName}」，请确认后生效：`;
  if (action === 'disable') return `我建议停用外部事件源「${displayName}」，请确认：`;
  return `我建议删除外部事件源「${displayName}」，请确认：`;
}

/** Deterministically project verified draft fields into host-rendered summary items. */
function buildSummaryItems(
  action: EventSourceProposalAction,
  draft: EventSourceProposalDraft,
): { label: string; value: string }[] {
  const items: { label: string; value: string }[] = [
    { label: '类型', value: sourceTypeLabel(draft.source_type) },
  ];
  if (action === 'disable' || action === 'delete') {
    items.push({ label: '操作', value: action === 'disable' ? '停用事件源' : '永久删除事件源' });
    if (draft.summary_note) items.push({ label: '说明', value: draft.summary_note });
    return items;
  }
  if (draft.source_type === 'local_plugin' && draft.local_plugin) {
    if (draft.local_plugin.poll_interval_seconds) {
      items.push({ label: '检查频率', value: `每 ${draft.local_plugin.poll_interval_seconds} 秒` });
    }
    const launchDisplay = draft.local_plugin.command
      ?? [draft.local_plugin.runtime, draft.local_plugin.entry_filename].filter(Boolean).join(' ');
    if (launchDisplay) items.push({ label: '启动命令', value: launchDisplay });
    if (draft.local_plugin.args?.length) {
      items.push({ label: '启动参数', value: draft.local_plugin.args.join(' ') });
    }
    if (draft.local_plugin.cwd) {
      items.push({ label: '工作目录', value: draft.local_plugin.cwd });
    }
    if (draft.local_plugin.summary_note || draft.summary_note) {
      items.push({ label: '说明', value: draft.local_plugin.summary_note || draft.summary_note || '' });
    }
  } else if (draft.source_type === 'webhook') {
    const cfg = draft.webhook ?? { default_delivery: 'silent_inbox' };
    items.push({
      label: '默认投递方式',
      value: cfg.default_delivery === 'immediate_wake' ? '及时唤醒' : '静默入箱',
    });
    if (cfg.override_delivery) {
      items.push({
        label: '强制覆写',
        value: cfg.override_delivery === 'immediate_wake' ? '全部及时唤醒' : '全部静默入箱',
      });
    }
    if (cfg.note || draft.summary_note) {
      items.push({ label: '说明', value: cfg.note || draft.summary_note || '' });
    }
  } else if (draft.source_type === 'gmail') {
    const cfg = draft.gmail ?? {};
    items.push({ label: '检查间隔', value: `${cfg.poll_interval_seconds ?? 60} 秒` });
    if (cfg.wake_keywords?.length) {
      items.push({ label: '唤醒关键词', value: cfg.wake_keywords.join('、') });
    }
    if (cfg.wake_senders?.length) {
      items.push({ label: '唤醒发件人', value: cfg.wake_senders.join('、') });
    }
    if (draft.summary_note) items.push({ label: '说明', value: draft.summary_note });
  }
  return items;
}

/**
 * Manages host-controlled conversational event source proposals strictly in the
 * owner's 1-on-1 native DM, verified by owner-authored `source_message_id`.
 */
export class EventSourceProposals {
  constructor(
    private readonly ctx: ImContext,
    private readonly sources: EventSourceService,
  ) {}

  private destination(agentId: string, nodeId: string, epoch: number, create: boolean) {
    const { db, messaging } = this.ctx;
    const profile = one(db, 'SELECT * FROM agent_profiles WHERE agent_id=? AND node_id=?', agentId, nodeId);
    if (!profile || !agentAvailable(db, profile)) fail(409, 'proposal_agent_unavailable');
    if (profile.work_mode !== 'global') fail(409, 'event_sources_require_global_mode');
    const binding = one(db, 'SELECT * FROM personal_agent_bindings WHERE agent_id=?', agentId);
    if (binding && (binding.status !== 'active' || binding.owner_id !== profile.owner_id || binding.node_id !== nodeId || binding.node_epoch !== epoch)) {
      fail(409, 'personal_binding_not_authorized');
    }
    const owner = binding?.owner_user_id ?? ownerAccount(db, profile.owner_id)?.id;
    if (!owner) fail(409, 'proposal_owner_unavailable');
    const target = `user:${owner}`;
    const cid = binding?.conversation_id ?? (create ? messaging.resolveTarget(agentId, target) : messaging.resolveTarget(agentId, target, false));
    const sender = messaging.agentUser(agentId).id;
    if (
      !cid ||
      !one(
        db,
        `SELECT 1 FROM conversations c WHERE id=? AND type='direct' AND external_source IS NULL AND space_id=?
         AND (SELECT COUNT(*) FROM conversation_participants WHERE conversation_id=c.id)=2
         AND (SELECT COUNT(*) FROM conversation_participants WHERE conversation_id=c.id AND user_id IN (?,?))=2`,
        cid,
        profile.space_id,
        sender,
        owner,
      )
    ) {
      fail(409, 'proposal_owner_chat_unavailable');
    }
    return { profile, cid, owner, sender, binding };
  }

  private toView(row: Row): ChatEventSourceProposal {
    return {
      proposal_id: row.proposal_id,
      agent_id: row.agent_id,
      action: row.action,
      target_source_id: row.target_source_id ?? null,
      source_type: row.source_type,
      display_name: row.display_name,
      summary_items: JSON.parse(row.summary_items_json || '[]'),
      status: row.status,
      expires_at: row.expires_at,
      resolved_at: row.resolved_at ?? null,
      created_source_id: row.created_source_id ?? null,
      origin: row.origin === 'fault_repair' ? 'fault_repair' : 'owner_request',
      fault_incident_id: row.fault_incident_id ?? null,
      diagnosis_summary: row.diagnosis_summary ?? null,
      change_summary: row.change_summary ?? null,
      diff_preview: row.diff_preview ?? null,
      artifact_digest: row.artifact_digest ?? null,
    };
  }

  /** Create or replay a host-controlled event source proposal card in owner's 1-on-1 native DM. */
  create(
    conn: { node_id: string; node_epoch: number },
    input: EventSourceProposalCreateFrame,
  ): { proposal_id: string; message_id: string; conversation_id: string; status: string } {
    const origin = input.origin === 'fault_repair' ? 'fault_repair' : 'owner_request';
    if (!EVENT_SOURCE_PROPOSAL_ACTIONS.includes(input.action)) fail(422, 'invalid_proposal_action');
    if (!input.request_key || typeof input.request_key !== 'string') fail(422, 'request_key_required');
    if (origin !== 'fault_repair' && (!input.source_message_id || typeof input.source_message_id !== 'string')) {
      fail(422, 'source_message_id_required');
    }
    if (!input.draft || typeof input.draft !== 'object') fail(422, 'draft_required');
    assertNoCredentialFields(input.draft);

    const sourceType = input.draft.source_type as EventSourceType;
    if (!EVENT_SOURCE_TYPES.includes(sourceType)) fail(422, 'unsupported_event_source_type');
    const displayName = typeof input.draft.display_name === 'string' ? input.draft.display_name.trim() : '';
    if (!displayName || displayName.length > 80) fail(422, 'invalid_display_name');

    const validatedDraft: EventSourceProposalDraft = {
      source_type: sourceType,
      display_name: displayName,
      ...(typeof input.draft.summary_note === 'string' ? { summary_note: input.draft.summary_note.trim().slice(0, 500) } : {}),
    };
    if (input.action === 'create' || input.action === 'update') {
      if (sourceType === 'local_plugin') {
        const parsed = localPluginConfigSchema.safeParse(input.draft.local_plugin ?? {});
        if (!parsed.success) fail(422, { code: 'invalid_event_source_config', message: parsed.error.issues[0]?.message ?? 'Invalid local_plugin draft' });
        this.sources.assertNodeSupportsConfig(conn.node_id, 'local_plugin', parsed.data);
        validatedDraft.local_plugin = parsed.data;
      } else if (sourceType === 'webhook') {
        const parsed = webhookConfigSchema.safeParse(input.draft.webhook ?? {});
        if (!parsed.success) fail(422, { code: 'invalid_event_source_config', message: parsed.error.issues[0]?.message ?? 'Invalid webhook draft' });
        validatedDraft.webhook = parsed.data;
      } else if (sourceType === 'gmail') {
        const parsed = gmailConfigSchema.safeParse(input.draft.gmail ?? {});
        if (!parsed.success) fail(422, { code: 'invalid_event_source_config', message: parsed.error.issues[0]?.message ?? 'Invalid gmail draft' });
        validatedDraft.gmail = parsed.data;
      }
    }

    const diagnosisSummary = typeof input.diagnosis_summary === 'string' && input.diagnosis_summary.trim()
      ? input.diagnosis_summary.trim().slice(0, 240)
      : null;
    const changeSummary = typeof input.change_summary === 'string' && input.change_summary.trim()
      ? input.change_summary.trim().slice(0, 300)
      : null;
    const diffPreview = typeof input.diff_preview === 'string' && input.diff_preview.trim()
      ? input.diff_preview.slice(0, 2000)
      : null;
    const artifactDigest = typeof input.artifact_digest === 'string' && /^[0-9a-f]{64}$/.test(input.artifact_digest)
      ? input.artifact_digest
      : (validatedDraft.local_plugin?.artifact_digest ?? null);
    const faultIncidentId = origin === 'fault_repair' && typeof input.fault_incident_id === 'string' && input.fault_incident_id.trim()
      ? input.fault_incident_id.trim()
      : null;

    const { db, messaging } = this.ctx;
    const result = transaction(db, () => {
      const { profile, cid, owner, sender, binding } = this.destination(input.agent_id, conn.node_id, conn.node_epoch, true);
      if (lifecycle(db, input.agent_id).desired !== 'enabled') fail(409, 'agent_lifecycle_revoked');

      const previous = one(db, 'SELECT * FROM event_source_proposals WHERE agent_id=? AND request_key=?', input.agent_id, input.request_key);
      if (previous) {
        if (previous.conversation_id !== cid) {
          fail(409, 'proposal_request_key_conflict');
        }
        return {
          proposal_id: String(previous.proposal_id),
          message_id: String(previous.message_id),
          conversation_id: String(previous.conversation_id),
          status: String(previous.status),
        };
      }

      if (origin === 'fault_repair') {
        if (input.action !== 'update' || !input.target_source_id) {
          fail(422, 'fault_repair_requires_same_source_update');
        }
        if (!faultIncidentId || !diagnosisSummary || !changeSummary) {
          fail(422, 'fault_repair_metadata_required');
        }
        const target = one(
          db,
          'SELECT source_id, source_type, config_json FROM agent_event_sources WHERE source_id=? AND agent_id=? AND owner_id=?',
          input.target_source_id,
          input.agent_id,
          profile.owner_id,
        );
        if (!target) fail(404, 'event_source_not_found');
        if (target.source_type !== sourceType) fail(422, 'source_type_immutable');
        if (target.source_type !== 'local_plugin') fail(422, 'fault_repair_requires_local_plugin');
        const statusRow = one(db, 'SELECT incident_id, health_phase, runtime_state FROM agent_event_source_status WHERE source_id=?', target.source_id);
        const activeIncident = statusRow && statusRow.incident_id === faultIncidentId
          && (statusRow.health_phase === 'paused_error' || statusRow.health_phase === 'auth_expired'
            || statusRow.runtime_state === 'error' || statusRow.runtime_state === 'auth_expired');
        if (!activeIncident) {
          fail(409, 'fault_repair_incident_inactive');
        }
        const duplicateForIncident = one(
          db,
          'SELECT proposal_id FROM event_source_proposals WHERE agent_id=? AND target_source_id=? AND fault_incident_id=? LIMIT 1',
          input.agent_id,
          target.source_id,
          faultIncidentId,
        );
        if (duplicateForIncident) {
          fail(409, 'fault_repair_limit_exceeded');
        }
        if (sourceType === 'local_plugin') {
          const prevCfg = JSON.parse(target.config_json || '{}') as Record<string, unknown>;
          const nextLp = validatedDraft.local_plugin;
          if (!nextLp || !nextLp.artifact_ref || !nextLp.artifact_digest || (nextLp.runtime !== 'node' && nextLp.runtime !== 'python3')) {
            fail(422, 'fault_repair_requires_managed_artifact');
          }
          if (nextLp.cwd !== undefined && nextLp.cwd !== prevCfg.cwd) {
            fail(422, 'fault_repair_cwd_immutable');
          }
          if (nextLp.scope_generation !== undefined && nextLp.scope_generation !== prevCfg.scope_generation) {
            fail(422, 'fault_repair_scope_immutable');
          }
        }
      } else {
        // Verify provenance: source_message_id must reside in a same-space conversation that the target Agent participates in and can receive,
        // authored directly by the owner user (excluding send_user_message delegation) or—for non-PA Global Agents—by the owner's verified PA.
        const sourceMsg = one(
          db,
          `SELECT m.id, m.sender_user_id, m.sender_type, m.conversation_id, c.space_id
           FROM messages m JOIN conversations c ON c.id=m.conversation_id
           WHERE m.id=?`,
          input.source_message_id,
        );
        const sourceConv = sourceMsg ? one(db, 'SELECT * FROM conversations WHERE id=?', sourceMsg.conversation_id) : undefined;
        const isPaDelegatedAsOwner = Boolean(
          one(db, 'SELECT 1 FROM pa_delegated_messages WHERE message_id=? AND representation_operation_id IS NOT NULL', input.source_message_id),
        );
        const isParticipantAndAccessible = Boolean(
          sourceMsg
          && sourceConv
          && one(db, 'SELECT 1 FROM conversation_participants WHERE conversation_id=? AND user_id=?', sourceMsg.conversation_id, sender)
          && (binding
            ? Boolean(this.ctx.personal?.sourceAllowed(binding, String(sourceMsg.conversation_id), 'read'))
            : canAgentAccessConversation(db, profile, sourceConv)),
        );
        const isDirectOwnerMessage = Boolean(
          sourceMsg && sourceMsg.sender_type === 'user' && sourceMsg.sender_user_id === owner && !isPaDelegatedAsOwner,
        );
        const isVerifiedOwnerPaMessage = Boolean(
          !binding
          && sourceMsg
          && sourceMsg.sender_type === 'agent'
          && !isPaDelegatedAsOwner
          && paPrincipal(db, String(sourceMsg.conversation_id), String(sourceMsg.id))?.id === owner,
        );
        if (!sourceMsg || !isParticipantAndAccessible || (!isDirectOwnerMessage && !isVerifiedOwnerPaMessage)) {
          fail(403, { code: 'proposal_owner_message_required', message: '事件源提案必须由主人直接发送，或由主人的 PA 在该助手参与的会话中转达。' });
        }
        if (sourceMsg.space_id !== profile.space_id) {
          fail(403, 'proposal_space_mismatch');
        }
        if (input.action !== 'create') {
          if (!input.target_source_id) fail(422, 'target_source_id_required');
          const target = one(
            db,
            'SELECT source_id, source_type FROM agent_event_sources WHERE source_id=? AND agent_id=? AND owner_id=?',
            input.target_source_id,
            input.agent_id,
            profile.owner_id,
          );
          if (!target) fail(404, 'event_source_not_found');
          if (target.source_type !== sourceType) fail(422, 'source_type_immutable');
        }
      }

      const expiresMs = typeof input.expires_at === 'number' && input.expires_at > Date.now()
        ? Math.min(input.expires_at, Date.now() + 24 * 60 * 60_000)
        : Date.now() + 30 * 60_000;
      const expiresAt = new Date(expiresMs).toISOString();
      const proposalId = `esp_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
      const summaryItems = buildSummaryItems(input.action, validatedDraft);
      const at = now();

      const message = messaging.records.insert(
        cid,
        sender,
        'agent',
        actionLeadText(input.action, displayName, origin),
        [],
        null,
        'completed',
        { publish: false },
      );

      db.prepare(
        `INSERT INTO event_source_proposals(
          proposal_id, owner_id, agent_id, node_id, node_epoch, request_key, source_message_id,
          conversation_id, message_id, action, target_source_id, source_type, display_name,
          draft_json, summary_items_json, status, expires_at, origin, fault_incident_id,
          diagnosis_summary, change_summary, diff_preview, artifact_digest, created_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?,?,?,?,?,?,?)`,
      ).run(
        proposalId,
        profile.owner_id,
        input.agent_id,
        conn.node_id,
        conn.node_epoch,
        input.request_key,
        origin === 'fault_repair' ? null : (input.source_message_id ?? null),
        cid,
        message.id,
        input.action,
        input.target_source_id ?? null,
        sourceType,
        displayName,
        JSON.stringify(validatedDraft),
        JSON.stringify(summaryItems),
        expiresAt,
        origin,
        faultIncidentId,
        diagnosisSummary,
        changeSummary,
        diffPreview,
        artifactDigest,
        at,
      );

      const hydrated = messaging.message(message.id);
      const frame = messaging.records.chatEvent(cid, message.id, { type: 'message.completed', data: hydrated }, 'completed', false);
      return {
        proposal_id: proposalId,
        message_id: message.id,
        conversation_id: cid,
        status: 'pending',
        message: hydrated,
        frame,
      };
    });

    if ('frame' in result && result.frame && result.message) {
      messaging.publishMessages([result.message], { deferDelivery: true });
      messaging.publishCommitted(result.frame);
    }
    return {
      proposal_id: result.proposal_id,
      message_id: result.message_id,
      conversation_id: result.conversation_id,
      status: result.status,
    };
  }

  private authorizeProposal(proposalId: string, user: Row): { row: Row; profile: Row } {
    const row = one(this.ctx.db, 'SELECT * FROM event_source_proposals WHERE proposal_id=?', proposalId);
    if (!row) fail(404, 'event_source_proposal_not_found');
    const profile = one(this.ctx.db, 'SELECT * FROM agent_profiles WHERE agent_id=?', row.agent_id);
    if (!profile || !agentAvailable(this.ctx.db, profile) || user.owner_id !== profile.owner_id || !canAccessSpace(user, profile.space_id)) {
      fail(404, 'event_source_proposal_not_found');
    }
    if (user.username.startsWith('agent:') || user.owner_id !== row.owner_id) {
      fail(403, 'agent_owner_required');
    }
    return { row, profile };
  }

  private publishResolved(row: Row): void {
    const proposal = this.toView(row);
    const hydrated = this.ctx.messaging.message(row.message_id);
    const frames = [
      this.ctx.messaging.records.chatEvent(
        row.conversation_id,
        row.message_id,
        {
          type: 'event_source.proposal.resolved',
          data: {
            conversation_id: row.conversation_id,
            message_id: row.message_id,
            proposal,
          },
        },
        'completed',
        false,
      ),
      this.ctx.messaging.records.chatEvent(
        row.conversation_id,
        row.message_id,
        { type: 'message.completed', data: hydrated },
        'completed',
        false,
      ),
    ];
    for (const frame of frames) this.ctx.messaging.publishCommitted(frame);
  }

  async confirm(
    proposalId: string,
    user: Row,
    origin?: string,
    target?: EventTarget,
  ): Promise<{
    proposal: ChatEventSourceProposal;
    source?: unknown;
    webhook_token?: string;
    oauth_start_url?: string;
    oauth_not_configured?: boolean;
  }> {
    const { row, profile } = this.authorizeProposal(proposalId, user);
    const gmail = row.action === 'create' && row.source_type === 'gmail';
    if (target && !gmail) fail(422, 'not_a_gmail_proposal');
    if (gmail && row.status === 'confirmed') {
      const source = this.sources.list(profile).sources.find(s => s.source_id === row.created_source_id);
      return { proposal: this.toView(row), source };
    }
    if (row.status !== 'pending') {
      fail(409, { code: 'proposal_already_resolved', status: row.status });
    }
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      const expired = transaction(this.ctx.db, () => {
        this.ctx.db
          .prepare("UPDATE event_source_proposals SET status='expired', resolved_at=? WHERE proposal_id=? AND status='pending'")
          .run(now(), proposalId);
        return one(this.ctx.db, 'SELECT * FROM event_source_proposals WHERE proposal_id=?', proposalId)!;
      });
      this.publishResolved(expired);
      fail(409, { code: 'proposal_expired', message: '该确认卡片已过期，请让助手重新发起。' });
    }
    if (one(this.ctx.db, "SELECT 1 FROM agent_deletions WHERE agent_id=? AND (state!='failed' OR purged=1)", profile.agent_id)) {
      fail(409, 'agent_deletion_requested');
    }
    requireSettingsNodeOnline(this.ctx, profile);

    const draft = JSON.parse(row.draft_json) as EventSourceProposalDraft;
    const action = row.action as EventSourceProposalAction;
    let sourceResult: unknown;
    let webhookToken: string | undefined;
    if (gmail) {
      if (target) checkEventTarget(this.ctx, profile, target);
      else requireLegacySecrets();
    }
    const resolve = (sourceId: string | null) => {
      const current = this.authorizeProposal(proposalId, user);
      if (current.profile.node_id !== profile.node_id || current.row.status !== 'pending'
        || new Date(current.row.expires_at).getTime() <= Date.now()) {
        if (current.row.status !== 'pending') {
          fail(409, { code: 'proposal_already_resolved', status: current.row.status });
        }
        fail(409, 'proposal_no_longer_current');
      }
      const claim = this.ctx.db
        .prepare("UPDATE event_source_proposals SET status='confirmed', resolved_at=?, created_source_id=? WHERE proposal_id=? AND status='pending'")
        .run(now(), sourceId, proposalId);
      if (claim.changes !== 1) {
        const latest = one(this.ctx.db, 'SELECT status FROM event_source_proposals WHERE proposal_id=?', proposalId);
        fail(409, { code: 'proposal_already_resolved', status: latest?.status ?? 'confirmed' });
      }
    };

    if (action === 'create') {
      const cfg = draft.source_type === 'local_plugin'
        ? draft.local_plugin
        : draft.source_type === 'webhook'
          ? draft.webhook
          : draft.gmail;
      const created = this.sources.create(profile, {
        source_type: draft.source_type,
        display_name: draft.display_name,
        config: cfg ?? {},
      }, resolve);
      sourceResult = created.source;
      webhookToken = created.webhook_token;
    } else if (action === 'update') {
      const cfg = draft.source_type === 'local_plugin'
        ? draft.local_plugin
        : draft.source_type === 'webhook'
          ? draft.webhook
          : draft.gmail;
      const updated = await this.sources.update(profile, row.target_source_id, {
        display_name: draft.display_name,
        config: cfg,
        secret_mode: 'keep',
      }, () => resolve(row.target_source_id));
      sourceResult = updated.source;
    } else if (action === 'disable') {
      const updated = await this.sources.update(profile, row.target_source_id, { enabled: false }, () => resolve(row.target_source_id));
      sourceResult = updated.source;
    } else if (action === 'delete') {
      sourceResult = this.sources.remove(profile, row.target_source_id, () => resolve(row.target_source_id));
    }

    const updatedRow = one(this.ctx.db, 'SELECT * FROM event_source_proposals WHERE proposal_id=?', proposalId)!;
    this.publishResolved(updatedRow);
    let oauthStartUrl: string | undefined;
    let oauthNotConfigured: boolean | undefined;
    if (gmail) {
      try {
        const result = await this.sources.gmail.start(profile, updatedRow.created_source_id, origin, target);
        oauthStartUrl = result.authorize_url;
      } catch (err) {
        if ((err as { detail?: { code?: string } })?.detail?.code === 'gmail_oauth_not_configured') oauthNotConfigured = true;
        else fail(409, { code: 'gmail_authorization_pending', message: '已创建 Gmail 事件源，请从设置页继续授权。' });
      }
    }
    return {
      proposal: this.toView(updatedRow),
      ...(sourceResult !== undefined ? { source: sourceResult } : {}),
      ...(webhookToken ? { webhook_token: webhookToken } : {}),
      ...(oauthStartUrl ? { oauth_start_url: oauthStartUrl } : {}),
      ...(oauthNotConfigured ? { oauth_not_configured: true } : {}),
    };
  }

  cancel(proposalId: string, user: Row): { proposal: ChatEventSourceProposal } {
    const { row } = this.authorizeProposal(proposalId, user);
    if (row.status !== 'pending') {
      fail(409, { code: 'proposal_already_resolved', status: row.status });
    }
    const updatedRow = transaction(this.ctx.db, () => {
      const claim = this.ctx.db
        .prepare("UPDATE event_source_proposals SET status='cancelled', resolved_at=? WHERE proposal_id=? AND status='pending'")
        .run(now(), proposalId);
      if (claim.changes !== 1) {
        const current = one(this.ctx.db, 'SELECT status FROM event_source_proposals WHERE proposal_id=?', proposalId);
        fail(409, { code: 'proposal_already_resolved', status: current?.status ?? 'cancelled' });
      }
      return one(this.ctx.db, 'SELECT * FROM event_source_proposals WHERE proposal_id=?', proposalId)!;
    });
    this.publishResolved(updatedRow);
    return { proposal: this.toView(updatedRow) };
  }

  /** Expire overdue pending proposals cleanly across restarts. */
  expire(): void {
    const overdue = all(
      this.ctx.db,
      "SELECT proposal_id FROM event_source_proposals WHERE status='pending' AND expires_at<=?",
      now(),
    );
    for (const item of overdue) {
      const updated = transaction(this.ctx.db, () => {
        const changed = this.ctx.db
          .prepare("UPDATE event_source_proposals SET status='expired', resolved_at=? WHERE proposal_id=? AND status='pending'")
          .run(now(), item.proposal_id).changes;
        return changed ? one(this.ctx.db, 'SELECT * FROM event_source_proposals WHERE proposal_id=?', item.proposal_id) : undefined;
      });
      if (updated) this.publishResolved(updated);
    }
  }
}

/** Register owner-only confirmation & cancellation routes for chat event source proposals. */
export function registerEventSourceProposalRoutes(
  app: FastifyInstance,
  ctx: ImContext,
  proposals: EventSourceProposals,
): void {
  app.route({ ...jsonRouteOptions(eventHttp.confirm), handler: async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = ctx.identity.authenticateRequest(req);
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    if (!eventHttp.confirm.bodySchema.safeParse(body(req)).success) fail(422, 'invalid_authorization');
    return proposals.confirm(params(req).proposal_id, user, origin);
  }});

  app.route({ ...jsonRouteOptions(eventHttp.confirmSealed), handler: async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = ctx.identity.authenticateRequest(req);
    const parsed = eventHttp.confirmSealed.bodySchema.safeParse(body(req));
    if (!parsed.success) fail(422, 'invalid_authorization');
    return proposals.confirm(params(req).proposal_id, user, req.headers.origin, parsed.data);
  }});

  app.route({ ...jsonRouteOptions(eventHttp.cancel), handler: async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = ctx.identity.authenticateRequest(req);
    return proposals.cancel(params(req).proposal_id, user);
  }});
}
