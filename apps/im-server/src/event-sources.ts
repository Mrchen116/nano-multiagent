import { gmailReplies } from '@nano/product-contracts/event-sources';
import { eventHttp } from '@nano/product-contracts/im-event-source-http';
import { jsonRouteOptions } from './json-response.js';
import {
  createCipheriv,
  createHash,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  EVENT_DELIVERY_MODES,
  EVENT_SOURCE_TYPES,
  gmailConfigSchema,
  localPluginConfigSchema,
  webhookConfigSchema,
  type EventDeliveryMode,
  type EventRecentReportFrame,
  type EventSourceAad,
  type EventSourceCredentialEnvelope,
  type EventSourceManifest,
  type EventSourceRecentItem,
  type EventSourceReconcileResultFrame,
  type EventSourceRuntimeState,
  type EventSourceStatusFrame,
  type EventSourceType,
  type EventSourceView,
  type ManagedEventSourceItem,
} from '@nano/product-contracts';
import { sortedJsonUtf8 } from '@nano/product-contracts/serialization';
import { lifecycle } from './agent-lifecycle.js';
import { requireSettingsNodeOnline } from './agent-settings.js';
import { all, body, fail, now, one, params, query, transaction, type ImContext, type Row } from './context.js';
import { agentAvailable, canAccessSpace, ownerAccount } from './identity.js';
import type { EventDeliveryLoop } from './event-delivery.js';

const WEBHOOK_MAX_BYTES = 64 * 1024;
const WEBHOOK_RATE_LIMIT = 60;
const WEBHOOK_RATE_WINDOW_SEC = 60;
const RECENT_EVENTS_MAX = 50;
const OAUTH_STATE_TTL_MS = 10 * 60_000;
const REMOVAL_TTL_MS = 30 * 24 * 60 * 60_000;

/** Seal event source credentials in an X25519-HKDF-SHA256-AES-256-GCM envelope bound to AAD. */
export function sealEventSourceSecret(
  publicKey: string,
  secret: Record<string, string>,
  aad: EventSourceAad,
): EventSourceCredentialEnvelope {
  const recipient = createPublicKey({
    key: {
      kty: 'OKP',
      crv: 'X25519',
      x: Buffer.from(publicKey, 'base64').toString('base64url'),
    },
    format: 'jwk',
  });
  const ephemeral = generateKeyPairSync('x25519');
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const key = Buffer.from(
    hkdfSync(
      'sha256',
      diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipient }),
      salt,
      Buffer.from('nano-multiagent/event-source-envelope-v1'),
      32,
    ),
  );
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(sortedJsonUtf8(aad)));
  const ciphertext = Buffer.concat([
    cipher.update(sortedJsonUtf8(secret)),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return {
    version: 1,
    algorithm: 'X25519-HKDF-SHA256-AES-256-GCM',
    ephemeral_public_key: Buffer.from(
      ephemeral.publicKey.export({ format: 'jwk' }).x!,
      'base64url',
    ).toString('base64'),
    salt: salt.toString('base64'),
    nonce: nonce.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

function generateWebhookToken(): { token: string; salt: string; hash: string; preview: string } {
  const token = `evt_live_${randomBytes(24).toString('base64url')}`;
  const salt = randomBytes(16).toString('hex');
  const hash = createHash('sha256').update(`${salt}:${token}`).digest('hex');
  const preview = `${token.slice(0, 12)}…${token.slice(-4)}`;
  return { token, salt, hash, preview };
}

function verifyWebhookToken(token: string, salt: string, expectedHash: string): boolean {
  const actual = Buffer.from(createHash('sha256').update(`${salt}:${token}`).digest('hex'), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

function validateSourceConfig(sourceType: EventSourceType, rawConfig: unknown): Record<string, unknown> {
  const input = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
  if (sourceType === 'webhook') {
    const parsed = webhookConfigSchema.safeParse(input);
    if (!parsed.success) fail(422, { code: 'invalid_event_source_config', message: parsed.error.issues[0]?.message ?? 'Invalid webhook config' });
    return parsed.data;
  }
  if (sourceType === 'local_plugin') {
    const parsed = localPluginConfigSchema.safeParse(input);
    if (!parsed.success) fail(422, { code: 'invalid_event_source_config', message: parsed.error.issues[0]?.message ?? 'Invalid local_plugin config' });
    return parsed.data;
  }
  if (sourceType === 'gmail') {
    const parsed = gmailConfigSchema.safeParse(input);
    if (!parsed.success) fail(422, { code: 'invalid_event_source_config', message: parsed.error.issues[0]?.message ?? 'Invalid gmail config' });
    return parsed.data;
  }
  fail(422, { code: 'unsupported_event_source_type', message: `Unsupported source_type: ${String(sourceType)}` });
}

function normalizeSecretMap(raw: unknown): Record<string, string> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) fail(422, { code: 'invalid_secret', message: 'secret must be a key-value string map' });
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim();
    if (!key || key.length > 128) fail(422, { code: 'invalid_secret', message: 'Invalid secret key' });
    if (typeof v !== 'string' || v.length > 8192) fail(422, { code: 'invalid_secret', message: `Secret value for ${key} must be a string` });
    out[key] = v;
  }
  return out;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Manages Agent external event sources on IM Server: owner CRUD, sealed manifest
 * reconciliation, Webhook ingestion, Google OAuth, recent history, and failure alerts.
 */
export class EventSourceService {
  constructor(
    private readonly ctx: ImContext,
    private readonly deliveries: EventDeliveryLoop,
  ) {}

  /** Authorize an owner-only read or write against a global-mode Agent. */
  authorizeAgent(user: Row, agentId: string, requireOnline: boolean): Row {
    const profile = one(this.ctx.db, 'SELECT * FROM agent_profiles WHERE agent_id=?', agentId);
    const canRead = Boolean(
      profile &&
      agentAvailable(this.ctx.db, profile) &&
      user.owner_id === profile.owner_id &&
      canAccessSpace(user, profile.space_id),
    );
    if (!canRead) fail(404, 'agent_not_found');
    if (user.username.startsWith('agent:') || user.owner_id !== profile!.owner_id) {
      fail(403, 'agent_owner_required');
    }
    if (one(this.ctx.db, "SELECT 1 FROM agent_deletions WHERE agent_id=? AND (state!='failed' OR purged=1)", agentId)) {
      fail(409, 'agent_deletion_requested');
    }
    if (profile!.work_mode !== 'global') {
      fail(409, { code: 'event_sources_require_global_mode', message: '外部事件源仅支持全局模式 Agent' });
    }
    if (requireOnline) {
      requireSettingsNodeOnline(this.ctx, profile!);
    }
    return profile!;
  }

  /** Whether the connected node advertises managed one-shot poll + artifact support (`event_source_poll_v1`). */
  nodeSupportsPollV1(nodeId: string): boolean {
    return this.ctx.gateway.nodes.get(nodeId)?.event_source_poll_v1 === true;
  }

  /** Whether a source config requires `event_source_poll_v1` on the executing node. */
  requiresPollV1(sourceType: EventSourceType, config: Record<string, unknown>): boolean {
    if (sourceType !== 'local_plugin') return false;
    return (
      config.poll_interval_seconds !== undefined
      || config.artifact_digest !== undefined
      || config.artifact_ref !== undefined
    );
  }

  /** Reject managed poll/artifact configs when targeting a legacy node without `event_source_poll_v1`. */
  assertNodeSupportsConfig(nodeId: string, sourceType: EventSourceType, config: Record<string, unknown>): void {
    if (this.requiresPollV1(sourceType, config) && !this.nodeSupportsPollV1(nodeId)) {
      fail(409, {
        code: 'unsupported_poll_artifact',
        message: '当前节点版本暂不支持托管单次轮询与不可变受管包，请先升级节点后再启用。',
      });
    }
  }

  private view(row: Row): EventSourceView {
    const status = one(this.ctx.db, 'SELECT * FROM agent_event_source_status WHERE source_id=?', row.source_id);
    const config = JSON.parse(row.config_json || '{}');
    const sourceType = row.source_type as EventSourceType;
    const defaultState: EventSourceRuntimeState = row.enabled
      ? (sourceType === 'webhook' ? 'running' : (sourceType === 'gmail' && !row.secret_envelope_json ? 'auth_expired' : 'starting'))
      : 'disabled';
    const runtimeState = (status?.runtime_state as EventSourceRuntimeState | undefined) ?? defaultState;
    const defaultPhase = runtimeState === 'running'
      ? 'healthy'
      : runtimeState === 'error'
        ? 'paused_error'
        : runtimeState;
    let coverageGap = null;
    if (typeof status?.coverage_gap_json === 'string' && status.coverage_gap_json) {
      try { coverageGap = JSON.parse(status.coverage_gap_json); } catch { coverageGap = null; }
    }
    return {
      source_id: row.source_id,
      agent_id: row.agent_id,
      node_id: row.node_id,
      source_type: sourceType,
      display_name: row.display_name,
      enabled: row.enabled === 1,
      config,
      secret_configured: Boolean(row.secret_envelope_json || row.webhook_token_hash),
      ...(sourceType === 'webhook'
        ? {
            webhook_endpoint: `${this.ctx.publicUrl.replace(/\/$/, '')}/hooks/events/${row.source_id}`,
            webhook_token_preview: row.webhook_token_preview ?? null,
          }
        : {}),
      source_revision: Number(row.source_revision),
      secret_revision: Number(row.secret_revision),
      created_at: row.created_at,
      updated_at: row.updated_at,
      observed: {
        runtime_state: runtimeState,
        observed_revision: Number(status?.observed_revision ?? 0),
        observed_seq: Number(status?.observed_seq ?? 0),
        health_phase: status?.health_phase ?? defaultPhase,
        error_code: status?.error_code ?? null,
        error_message: status?.error_message ?? null,
        last_activity_at: status?.last_activity_at ?? null,
        last_success_at: status?.last_success_at ?? null,
        covered_through: status?.covered_through ?? null,
        coverage_gap: coverageGap,
        incident_id: status?.incident_id ?? null,
        next_probe_at: status?.next_probe_at ?? null,
        agent_notified_at: status?.agent_notified_at ?? null,
        rejected_count: Number(status?.rejected_count ?? 0),
        last_rejected_at: status?.last_rejected_at ?? null,
        updated_at: status?.received_at ?? null,
      },
    };
  }

  list(profile: Row): {
    agent_id: string;
    node_id: string;
    node_online: boolean;
    capabilities: { gmail_oauth_configured: boolean; event_source_poll_v1: boolean };
    sources: EventSourceView[];
  } {
    const rows = all(
      this.ctx.db,
      'SELECT * FROM agent_event_sources WHERE agent_id=? AND owner_id=? ORDER BY created_at ASC, source_id ASC',
      profile.agent_id,
      profile.owner_id,
    );
    const gmailOAuthConfigured = Boolean(
      process.env.NANO_GOOGLE_OAUTH_CLIENT_ID?.trim() &&
      process.env.NANO_GOOGLE_OAUTH_CLIENT_SECRET?.trim(),
    );
    return {
      agent_id: profile.agent_id,
      node_id: profile.node_id,
      node_online: this.ctx.gateway.nodes.has(profile.node_id),
      capabilities: {
        gmail_oauth_configured: gmailOAuthConfigured,
        event_source_poll_v1: this.nodeSupportsPollV1(profile.node_id),
      },
      sources: rows.map(row => this.view(row)),
    };
  }

  recent(profile: Row, sourceId: string, limit = 20): { source_id: string; events: EventSourceRecentItem[] } {
    const source = one(
      this.ctx.db,
      'SELECT source_id FROM agent_event_sources WHERE source_id=? AND agent_id=? AND owner_id=?',
      sourceId,
      profile.agent_id,
      profile.owner_id,
    );
    if (!source) fail(404, 'event_source_not_found');
    const bounded = Math.max(1, Math.min(50, Math.floor(limit || 20)));
    const rows = all(
      this.ctx.db,
      `SELECT id, source_id, external_event_id, delivery_mode, title, summary, outcome, occurred_at
       FROM agent_event_recent WHERE source_id=? ORDER BY created_at DESC LIMIT ?`,
      sourceId,
      bounded,
    );
    return {
      source_id: sourceId,
      events: rows.map(row => ({
        id: row.id,
        source_id: row.source_id,
        external_event_id: row.external_event_id,
        delivery_mode: row.delivery_mode,
        title: row.title,
        summary: row.summary,
        outcome: row.outcome,
        occurred_at: row.occurred_at,
      })),
    };
  }

  private bumpManifestHead(nodeId: string, ownerId: string): number {
    const at = now();
    const existing = one(this.ctx.db, 'SELECT manifest_revision FROM event_source_manifest_heads WHERE node_id=?', nodeId);
    if (existing) {
      const next = Number(existing.manifest_revision) + 1;
      this.ctx.db
        .prepare('UPDATE event_source_manifest_heads SET owner_id=?, manifest_revision=?, updated_at=? WHERE node_id=?')
        .run(ownerId, next, at, nodeId);
      return next;
    }
    this.ctx.db
      .prepare('INSERT INTO event_source_manifest_heads(node_id,owner_id,manifest_revision,applied_manifest_revision,updated_at) VALUES(?,?,1,0,?)')
      .run(nodeId, ownerId, at);
    return 1;
  }

  private buildManifest(nodeId: string, ownerId: string): EventSourceManifest {
    const head = one(this.ctx.db, 'SELECT manifest_revision FROM event_source_manifest_heads WHERE node_id=?', nodeId);
    const manifestRevision = Number(head?.manifest_revision ?? 0);
    const supportsPollV1 = this.nodeSupportsPollV1(nodeId);
    const sources: ManagedEventSourceItem[] = all(
      this.ctx.db,
      'SELECT * FROM agent_event_sources WHERE node_id=? AND owner_id=? ORDER BY created_at ASC, source_id ASC',
      nodeId,
      ownerId,
    )
      .map(row => ({
        source_id: row.source_id,
        node_id: row.node_id,
        agent_id: row.agent_id,
        source_type: row.source_type as EventSourceType,
        display_name: row.display_name,
        enabled: row.enabled === 1,
        config: JSON.parse(row.config_json || '{}'),
        secret_key_id: row.secret_key_id ?? null,
        secret_envelope: row.secret_envelope_json ? JSON.parse(row.secret_envelope_json) : null,
        secret_revision: Number(row.secret_revision),
        source_revision: Number(row.source_revision),
      }))
      // Protect legacy nodes without event_source_poll_v1 from mis-spawning managed poll packages as stream daemons.
      .filter(item => supportsPollV1 || !this.requiresPollV1(item.source_type, item.config));
    const removals = all(
      this.ctx.db,
      "SELECT * FROM agent_event_source_removals WHERE node_id=? AND owner_id=? AND apply_state!='applied' AND expires_at>?",
      nodeId,
      ownerId,
      now(),
    ).map(row => ({
      removal_token: row.removal_token,
      source_id: row.source_id,
      agent_id: row.agent_id,
      source_type: row.source_type as EventSourceType,
      deletion_manifest_revision: Number(row.deletion_manifest_revision),
    }));
    return {
      request_id: randomUUID(),
      node_id: nodeId,
      owner_id: ownerId,
      manifest_revision: manifestRevision,
      sources,
      removals,
    };
  }

  /** Push the latest event source manifest to the target node when online. */
  pushManifest(nodeId: string, ownerId: string): void {
    if (!this.ctx.gateway.nodes.has(nodeId)) return;
    if (!one(this.ctx.db, 'SELECT 1 FROM node_credential_keys WHERE node_id=?', nodeId)) return;
    const manifest = this.buildManifest(nodeId, ownerId);
    this.ctx.gateway.send(nodeId, { type: 'event_source.reconcile', payload: manifest });
  }

  /** Called on `node.register` to sync all configured event sources and drain queued deliveries. */
  initializeNode(nodeId: string): void {
    const node = one(this.ctx.db, 'SELECT owner_id FROM nodes WHERE node_id=?', nodeId);
    if (!node) return;
    if (one(this.ctx.db, 'SELECT 1 FROM node_credential_keys WHERE node_id=?', nodeId)) {
      const hasAny = one(
        this.ctx.db,
        `SELECT 1 FROM event_source_manifest_heads WHERE node_id=?
         UNION SELECT 1 FROM agent_event_sources WHERE node_id=? LIMIT 1`,
        nodeId,
        nodeId,
      );
      if (hasAny) {
        const manifest = this.buildManifest(nodeId, node.owner_id);
        this.ctx.gateway.send(nodeId, { type: 'event_source.reconcile', payload: manifest });
      }
    }
    this.deliveries.onNodeConnected(nodeId);
  }

  private sealForNode(
    nodeId: string,
    ownerId: string,
    agentId: string,
    sourceId: string,
    sourceType: EventSourceType,
    secretRevision: number,
    secret: Record<string, string>,
  ): { keyId: string; envelopeJson: string } {
    const keyRow = one(this.ctx.db, 'SELECT key_id, public_key FROM node_credential_keys WHERE node_id=?', nodeId);
    if (!keyRow) fail(503, { code: 'node_credential_key_unavailable', message: '节点尚未注册加密公钥，请稍后重试' });
    const envelope = sealEventSourceSecret(keyRow.public_key, secret, {
      owner_id: ownerId,
      node_id: nodeId,
      agent_id: agentId,
      source_id: sourceId,
      source_type: sourceType,
      secret_revision: secretRevision,
    });
    return { keyId: String(keyRow.key_id), envelopeJson: JSON.stringify(envelope) };
  }

  private broadcastStatusChanged(ownerId: string, agentId: string, sourceId: string): void {
    const userIds = all(
      this.ctx.db,
      "SELECT id FROM users WHERE owner_id=? AND username NOT LIKE 'agent:%'",
      ownerId,
    ).map(r => String(r.id));
    if (!userIds.length) return;
    this.ctx.gateway.broadcast(userIds, {
      op: 'event',
      event_type: 'agent.event_source.status_changed',
      data: { agent_id: agentId, source_id: sourceId },
    });
  }

  /** Execute create inside an active caller transaction (used by single-tx CAS proposal confirm). */
  createInTransaction(profile: Row, input: Row): { row: Row; webhook_token?: string } {
    const sourceType = String(input.source_type ?? '') as EventSourceType;
    if (!EVENT_SOURCE_TYPES.includes(sourceType)) {
      fail(422, { code: 'unsupported_event_source_type', message: '不支持的事件源类型' });
    }
    const displayName = typeof input.display_name === 'string' ? input.display_name.trim() : '';
    if (!displayName || displayName.length > 80) {
      fail(422, { code: 'invalid_display_name', message: '事件源名称需为 1-80 个字符' });
    }
    const config = validateSourceConfig(sourceType, input.config);
    this.assertNodeSupportsConfig(profile.node_id, sourceType, config);
    const secret = normalizeSecretMap(input.secret);
    const sourceId = `es_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const at = now();
    let webhookToken: string | undefined;

    let secretEnvelopeJson: string | null = null;
    let secretKeyId: string | null = null;
    let secretRevision = 0;
    let tokenHash: string | null = null;
    let tokenSalt: string | null = null;
    let tokenPreview: string | null = null;

    if (sourceType === 'webhook') {
      const generated = generateWebhookToken();
      webhookToken = generated.token;
      tokenHash = generated.hash;
      tokenSalt = generated.salt;
      tokenPreview = generated.preview;
    } else if (secret && Object.keys(secret).length > 0) {
      secretRevision = 1;
      const sealed = this.sealForNode(
        profile.node_id,
        profile.owner_id,
        profile.agent_id,
        sourceId,
        sourceType,
        secretRevision,
        secret,
      );
      secretKeyId = sealed.keyId;
      secretEnvelopeJson = sealed.envelopeJson;
    }

    const defaultEnabled = sourceType === 'gmail' && !secretEnvelopeJson ? 0 : 1;
    const enabled = typeof input.enabled === 'boolean' ? (input.enabled ? 1 : 0) : defaultEnabled;

    this.ctx.db
      .prepare(
        `INSERT INTO agent_event_sources(
          source_id, owner_id, agent_id, node_id, source_type, display_name, enabled,
          config_json, secret_envelope_json, secret_key_id, secret_revision,
          webhook_token_hash, webhook_token_salt, webhook_token_preview,
          source_revision, created_at, updated_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`,
      )
      .run(
        sourceId,
        profile.owner_id,
        profile.agent_id,
        profile.node_id,
        sourceType,
        displayName,
        enabled,
        JSON.stringify(config),
        secretEnvelopeJson,
        secretKeyId,
        secretRevision,
        tokenHash,
        tokenSalt,
        tokenPreview,
        at,
        at,
      );

    const initialState: EventSourceRuntimeState = enabled
      ? (sourceType === 'webhook' ? 'running' : 'starting')
      : (sourceType === 'gmail' && !secretEnvelopeJson ? 'auth_expired' : 'disabled');
    const initialPhase = initialState === 'running' ? 'healthy' : initialState;
    this.ctx.db
      .prepare(
        `INSERT INTO agent_event_source_status(
          source_id, node_id, observed_revision, runtime_incarnation, status_sequence,
          observed_seq, runtime_state, health_phase, error_code, error_message, received_at
        ) VALUES(?,?,1,'',0,0,?,?,?,?,?)`,
      )
      .run(
        sourceId,
        profile.node_id,
        initialState,
        initialPhase,
        sourceType === 'gmail' && !secretEnvelopeJson ? 'oauth_pending' : null,
        sourceType === 'gmail' && !secretEnvelopeJson ? '尚未完成 Google 授权，请前往授权。' : null,
        at,
      );

    this.bumpManifestHead(profile.node_id, profile.owner_id);
    const row = one(this.ctx.db, 'SELECT * FROM agent_event_sources WHERE source_id=?', sourceId)!;
    return { row, ...(webhookToken ? { webhook_token: webhookToken } : {}) };
  }

  /** Notify node & connected browsers after a committed in-transaction mutation. */
  notifyAfterMutation(profile: Row, sourceId: string): void {
    this.pushManifest(profile.node_id, profile.owner_id);
    this.broadcastStatusChanged(profile.owner_id, profile.agent_id, sourceId);
  }

  /** Project a committed DB row to EventSourceView (for callers using InTransaction helpers). */
  viewRow(row: Row): EventSourceView {
    return this.view(row);
  }

  create(
    profile: Row,
    input: Row,
  ): { source: EventSourceView; webhook_token?: string } {
    const created = transaction(this.ctx.db, () => this.createInTransaction(profile, input));
    this.notifyAfterMutation(profile, created.row.source_id);
    return { source: this.view(created.row), ...(created.webhook_token ? { webhook_token: created.webhook_token } : {}) };
  }

  /** Execute update inside an active caller transaction (used by single-tx CAS proposal confirm). */
  updateInTransaction(profile: Row, sourceId: string, input: Row): Row {
    const existing = one(
      this.ctx.db,
      'SELECT * FROM agent_event_sources WHERE source_id=? AND agent_id=? AND owner_id=?',
      sourceId,
      profile.agent_id,
      profile.owner_id,
    );
    if (!existing) fail(404, 'event_source_not_found');
    if (input.source_type !== undefined && input.source_type !== existing.source_type) {
      fail(422, { code: 'source_type_immutable', message: '事件源类型创建后不可修改' });
    }
    if (input.expected_revision !== undefined && Number(input.expected_revision) !== Number(existing.source_revision)) {
      fail(409, { code: 'event_source_revision_conflict', current_revision: Number(existing.source_revision) });
    }

    const sourceType = existing.source_type as EventSourceType;
    const displayName = input.display_name !== undefined
      ? String(input.display_name).trim()
      : String(existing.display_name);
    if (!displayName || displayName.length > 80) {
      fail(422, { code: 'invalid_display_name', message: '事件源名称需为 1-80 个字符' });
    }
    const config = input.config !== undefined
      ? validateSourceConfig(sourceType, input.config)
      : JSON.parse(existing.config_json || '{}');
    this.assertNodeSupportsConfig(profile.node_id, sourceType, config);
    const enabled = typeof input.enabled === 'boolean' ? (input.enabled ? 1 : 0) : Number(existing.enabled);
    const secretMode = input.secret_mode ?? (input.secret !== undefined ? 'replace' : 'keep');
    if (!['keep', 'replace'].includes(String(secretMode))) {
      fail(422, { code: 'invalid_secret_mode', message: 'secret_mode 必须为 keep 或 replace' });
    }
    const replacementSecret = secretMode === 'replace' ? normalizeSecretMap(input.secret) : undefined;
    const at = now();

    let secretEnvelopeJson: string | null = existing.secret_envelope_json ?? null;
    let secretKeyId: string | null = existing.secret_key_id ?? null;
    let secretRevision = Number(existing.secret_revision);
    const nextSourceRevision = Number(existing.source_revision) + 1;

    if (secretMode === 'replace') {
      secretRevision += 1;
      if (replacementSecret && Object.keys(replacementSecret).length > 0) {
        const sealed = this.sealForNode(
          profile.node_id,
          profile.owner_id,
          profile.agent_id,
          sourceId,
          sourceType,
          secretRevision,
          replacementSecret,
        );
        secretKeyId = sealed.keyId;
        secretEnvelopeJson = sealed.envelopeJson;
      } else {
        secretKeyId = null;
        secretEnvelopeJson = null;
      }
    }

    this.ctx.db
      .prepare(
        `UPDATE agent_event_sources
         SET display_name=?, enabled=?, config_json=?, secret_envelope_json=?, secret_key_id=?,
             secret_revision=?, source_revision=?, updated_at=?
         WHERE source_id=?`,
      )
      .run(
        displayName,
        enabled,
        JSON.stringify(config),
        secretEnvelopeJson,
        secretKeyId,
        secretRevision,
        nextSourceRevision,
        at,
        sourceId,
      );

    if (enabled === 0) {
      this.ctx.db
        .prepare("UPDATE agent_event_deliveries SET status='dropped_disabled', delivered_at=? WHERE source_id=? AND status='queued'")
        .run(at, sourceId);
      this.ctx.db
        .prepare(
          `INSERT INTO agent_event_source_status(source_id,node_id,observed_revision,runtime_incarnation,status_sequence,runtime_state,health_phase,error_code,error_message,received_at)
           VALUES(?,?,?,'',0,'disabled','disabled',NULL,NULL,?)
           ON CONFLICT(source_id) DO UPDATE SET runtime_state='disabled', health_phase='disabled', error_code=NULL, error_message=NULL, received_at=excluded.received_at`,
        )
        .run(sourceId, profile.node_id, nextSourceRevision, at);
    } else if (sourceType === 'webhook') {
      this.ctx.db
        .prepare(
          `INSERT INTO agent_event_source_status(source_id,node_id,observed_revision,runtime_incarnation,status_sequence,runtime_state,health_phase,error_code,error_message,received_at)
           VALUES(?,?,?,'',0,'running','healthy',NULL,NULL,?)
           ON CONFLICT(source_id) DO UPDATE SET runtime_state='running', health_phase='healthy', error_code=NULL, error_message=NULL, received_at=excluded.received_at`,
        )
        .run(sourceId, profile.node_id, nextSourceRevision, at);
    }

    this.bumpManifestHead(profile.node_id, profile.owner_id);
    return one(this.ctx.db, 'SELECT * FROM agent_event_sources WHERE source_id=?', sourceId)!;
  }

  update(profile: Row, sourceId: string, input: Row): { source: EventSourceView } {
    const updated = transaction(this.ctx.db, () => this.updateInTransaction(profile, sourceId, input));
    this.notifyAfterMutation(profile, sourceId);
    return { source: this.view(updated) };
  }

  /** Execute removal inside an active caller transaction (used by single-tx CAS proposal confirm). */
  removeInTransaction(profile: Row, sourceId: string): { deleted: true; source_id: string } {
    const existing = one(
      this.ctx.db,
      'SELECT * FROM agent_event_sources WHERE source_id=? AND agent_id=? AND owner_id=?',
      sourceId,
      profile.agent_id,
      profile.owner_id,
    );
    if (!existing) fail(404, 'event_source_not_found');
    const at = now();
    const expiresAt = new Date(Date.now() + REMOVAL_TTL_MS).toISOString();
    const manifestRev = this.bumpManifestHead(profile.node_id, profile.owner_id);
    this.ctx.db
      .prepare("UPDATE agent_event_deliveries SET status='dropped_disabled', delivered_at=? WHERE source_id=? AND status='queued'")
      .run(at, sourceId);
    this.ctx.db.prepare('DELETE FROM agent_event_recent WHERE source_id=?').run(sourceId);
    this.ctx.db.prepare('DELETE FROM agent_event_source_status WHERE source_id=?').run(sourceId);
    this.ctx.db.prepare('DELETE FROM oauth_pending_states WHERE source_id=?').run(sourceId);
    this.ctx.db.prepare('DELETE FROM agent_event_sources WHERE source_id=?').run(sourceId);
    this.ctx.db
      .prepare(
        `INSERT INTO agent_event_source_removals(
          source_id, removal_token, owner_id, agent_id, node_id, source_type,
          deleted_source_revision, deletion_manifest_revision, apply_state,
          expires_at, created_at, updated_at
        ) VALUES(?,?,?,?,?,?,?,?,'pending',?,?,?)
        ON CONFLICT(source_id) DO UPDATE SET
          removal_token=excluded.removal_token,
          deleted_source_revision=excluded.deleted_source_revision,
          deletion_manifest_revision=excluded.deletion_manifest_revision,
          apply_state='pending',
          apply_error_code=NULL,
          apply_error_message=NULL,
          applied_at=NULL,
          expires_at=excluded.expires_at,
          updated_at=excluded.updated_at`,
      )
      .run(
        sourceId,
        randomUUID(),
        profile.owner_id,
        profile.agent_id,
        profile.node_id,
        existing.source_type,
        Number(existing.source_revision),
        manifestRev,
        expiresAt,
        at,
        at,
      );
    return { deleted: true, source_id: sourceId };
  }

  remove(profile: Row, sourceId: string): { deleted: true; source_id: string } {
    const res = transaction(this.ctx.db, () => this.removeInTransaction(profile, sourceId));
    this.notifyAfterMutation(profile, sourceId);
    return res;
  }

  rotateWebhookToken(profile: Row, sourceId: string): { source: EventSourceView; webhook_token: string } {
    const existing = one(
      this.ctx.db,
      'SELECT * FROM agent_event_sources WHERE source_id=? AND agent_id=? AND owner_id=?',
      sourceId,
      profile.agent_id,
      profile.owner_id,
    );
    if (!existing) fail(404, 'event_source_not_found');
    if (existing.source_type !== 'webhook') {
      fail(422, { code: 'not_a_webhook_source', message: '仅通用外部推送事件源支持轮换令牌' });
    }
    const generated = generateWebhookToken();
    const at = now();
    const updated = transaction(this.ctx.db, () => {
      this.ctx.db
        .prepare(
          `UPDATE agent_event_sources
           SET webhook_token_hash=?, webhook_token_salt=?, webhook_token_preview=?,
               source_revision=source_revision+1, updated_at=?
           WHERE source_id=?`,
        )
        .run(generated.hash, generated.salt, generated.preview, at, sourceId);
      return one(this.ctx.db, 'SELECT * FROM agent_event_sources WHERE source_id=?', sourceId)!;
    });
    this.broadcastStatusChanged(profile.owner_id, profile.agent_id, sourceId);
    return { source: this.view(updated), webhook_token: generated.token };
  }

  async retry(profile: Row, sourceId: string): Promise<{ ok: boolean; error?: string }> {
    const existing = one(
      this.ctx.db,
      'SELECT source_id, source_type FROM agent_event_sources WHERE source_id=? AND agent_id=? AND owner_id=?',
      sourceId,
      profile.agent_id,
      profile.owner_id,
    );
    if (!existing) fail(404, 'event_source_not_found');
    if (existing.source_type === 'webhook') {
      this.deliveries.drain(profile.node_id);
      return { ok: true };
    }
    const result = await this.ctx.gateway.request(profile.node_id, 'node.event_source.retry', {
      agent_id: profile.agent_id,
      source_id: sourceId,
    });
    return { ok: result.ok, ...(result.error ? { error: result.error } : {}) };
  }

  /** Create a short-lived anti-replay OAuth state and return the Google authorization URL. */
  startGmailOAuth(profile: Row, sourceId: string, redirectOrigin?: string): { authorize_url: string; state: string } {
    const clientId = process.env.NANO_GOOGLE_OAUTH_CLIENT_ID?.trim();
    const clientSecret = process.env.NANO_GOOGLE_OAUTH_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      fail(503, {
        code: 'gmail_oauth_not_configured',
        message: '服务端尚未配置 Google OAuth 凭据（NANO_GOOGLE_OAUTH_CLIENT_ID / NANO_GOOGLE_OAUTH_CLIENT_SECRET）。',
      });
    }
    const source = one(
      this.ctx.db,
      'SELECT * FROM agent_event_sources WHERE source_id=? AND agent_id=? AND owner_id=?',
      sourceId,
      profile.agent_id,
      profile.owner_id,
    );
    if (!source) fail(404, 'event_source_not_found');
    if (source.source_type !== 'gmail') fail(422, { code: 'not_a_gmail_source', message: '该事件源不是 Gmail 类型' });

    let safeRedirectOrigin: string | null = null;
    if (redirectOrigin) {
      try {
        const candidate = new URL(redirectOrigin);
        const pub = new URL(this.ctx.publicUrl);
        const isLoopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(candidate.hostname);
        if ((candidate.protocol === 'http:' || candidate.protocol === 'https:') && (candidate.origin === pub.origin || isLoopback)) {
          safeRedirectOrigin = candidate.origin;
        }
      } catch {
        safeRedirectOrigin = null;
      }
    }

    const stateToken = randomBytes(24).toString('base64url');
    const at = now();
    const expiresAt = new Date(Date.now() + OAUTH_STATE_TTL_MS).toISOString();
    this.ctx.db
      .prepare(
        `INSERT INTO oauth_pending_states(state_token,owner_id,agent_id,node_id,source_id,provider,redirect_origin,expires_at,created_at)
         VALUES(?,?,?,?,?,'gmail',?,?,?)`,
      )
      .run(stateToken, profile.owner_id, profile.agent_id, profile.node_id, sourceId, safeRedirectOrigin, expiresAt, at);

    const authBase = (process.env.NANO_GOOGLE_OAUTH_AUTH_URL ?? 'https://accounts.google.com/o/oauth2/v2/auth').trim();
    const callbackUrl = `${this.ctx.publicUrl.replace(/\/$/, '')}/oauth/gmail/callback`;
    const url = new URL(authBase);
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', callbackUrl);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'https://www.googleapis.com/auth/gmail.readonly');
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
    url.searchParams.set('state', stateToken);
    return { authorize_url: url.toString(), state: stateToken };
  }

  /** Verify anti-replay state, exchange authorization code, seal refresh_token for Node, and reconcile. */
  async handleGmailOAuthCallback(code: string | undefined, state: string | undefined, oauthError?: string): Promise<{ redirectUrl: string }> {
    const at = now();
    if (!state) fail(400, 'missing_oauth_state');

    const pending = transaction(this.ctx.db, () => {
      const row = one(
        this.ctx.db,
        'SELECT * FROM oauth_pending_states WHERE state_token=? AND consumed_at IS NULL AND expires_at>?',
        state,
        at,
      );
      if (!row) return undefined;
      const changed = this.ctx.db
        .prepare('UPDATE oauth_pending_states SET consumed_at=? WHERE state_token=? AND consumed_at IS NULL')
        .run(at, state).changes;
      return changed ? row : undefined;
    });

    if (!pending) fail(400, { code: 'invalid_or_expired_oauth_state', message: '授权会话已失效或已使用，请回到设置页重新发起授权。' });

    const baseTarget = (pending.redirect_origin || this.ctx.publicUrl).replace(/\/$/, '');
    const failRedirect = (reason: string) => ({
      redirectUrl: `${baseTarget}/settings/agents/${encodeURIComponent(pending.agent_id)}?view=events&oauth=error&reason=${encodeURIComponent(reason)}`,
    });

    if (oauthError) return failRedirect(oauthError);
    if (!code) return failRedirect('missing_code');

    const clientId = process.env.NANO_GOOGLE_OAUTH_CLIENT_ID?.trim();
    const clientSecret = process.env.NANO_GOOGLE_OAUTH_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) return failRedirect('gmail_oauth_not_configured');

    const tokenUrl = (process.env.NANO_GOOGLE_OAUTH_TOKEN_URL ?? 'https://oauth2.googleapis.com/token').trim();
    const callbackUrl = `${this.ctx.publicUrl.replace(/\/$/, '')}/oauth/gmail/callback`;
    const tokenRes = await fetch(tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: callbackUrl,
        grant_type: 'authorization_code',
      }),
    });
    if (!tokenRes.ok) return failRedirect(`token_exchange_${tokenRes.status}`);
    const tokenData = gmailReplies.token.parse(await tokenRes.json());
    if (!tokenData.refresh_token) return failRedirect('missing_refresh_token');

    let accountEmail: string | undefined;
    if (tokenData.access_token) {
      const apiBase = (process.env.NANO_GMAIL_API_BASE_URL ?? 'https://gmail.googleapis.com/gmail/v1').replace(/\/$/, '');
      try {
        const profRes = await fetch(`${apiBase}/users/me/profile`, {
          headers: { authorization: `Bearer ${tokenData.access_token}` },
        });
        if (profRes.ok) {
          const prof = gmailReplies.profile.parse(await profRes.json());
          if (typeof prof.emailAddress === 'string' && prof.emailAddress.trim()) {
            accountEmail = prof.emailAddress.trim();
          }
        }
      } catch { /* non-fatal; driver will discover email on bootstrap */ }
    }

    const updated = transaction(this.ctx.db, () => {
      const source = one(
        this.ctx.db,
        'SELECT * FROM agent_event_sources WHERE source_id=? AND owner_id=?',
        pending.source_id,
        pending.owner_id,
      );
      if (!source) return undefined;
      const nextSecretRev = Number(source.secret_revision) + 1;
      const nextSourceRev = Number(source.source_revision) + 1;
      const sealed = this.sealForNode(
        source.node_id,
        source.owner_id,
        source.agent_id,
        source.source_id,
        'gmail',
        nextSecretRev,
        {
          refresh_token: tokenData.refresh_token!,
          client_id: clientId,
          client_secret: clientSecret,
        },
      );
      const cfg = JSON.parse(source.config_json || '{}');
      if (accountEmail) cfg.account_email = accountEmail;
      this.ctx.db
        .prepare(
          `UPDATE agent_event_sources
           SET enabled=1, config_json=?, secret_envelope_json=?, secret_key_id=?,
               secret_revision=?, source_revision=?, updated_at=?
           WHERE source_id=?`,
        )
        .run(JSON.stringify(cfg), sealed.envelopeJson, sealed.keyId, nextSecretRev, nextSourceRev, at, source.source_id);
      this.ctx.db
        .prepare(
          `INSERT INTO agent_event_source_status(source_id,node_id,observed_revision,runtime_incarnation,status_sequence,runtime_state,error_code,error_message,last_alert_key,received_at)
           VALUES(?,?,?,'',0,'starting',NULL,NULL,NULL,?)
           ON CONFLICT(source_id) DO UPDATE SET runtime_state='starting', error_code=NULL, error_message=NULL, last_alert_key=NULL, received_at=excluded.received_at`,
        )
        .run(source.source_id, source.node_id, nextSourceRev, at);
      this.bumpManifestHead(source.node_id, source.owner_id);
      return source;
    });

    if (!updated) return failRedirect('event_source_not_found');
    this.pushManifest(updated.node_id, updated.owner_id);
    this.broadcastStatusChanged(updated.owner_id, updated.agent_id, updated.source_id);
    return {
      redirectUrl: `${baseTarget}/settings/agents/${encodeURIComponent(updated.agent_id)}?view=events&oauth=success&source_id=${encodeURIComponent(updated.source_id)}`,
    };
  }

  /** Validate and enqueue one public Webhook event push (`POST /hooks/events/:source_id`). */
  ingestWebhook(
    sourceId: string,
    authHeader: string | undefined,
    rawBody: unknown,
    bodyBytes: number,
    remoteIp = 'unknown',
  ): { status: 'accepted' | 'deduped'; delivery_id: string; external_event_id: string; delivery_mode: EventDeliveryMode } {
    this.ctx.identity.rateLimit(`webhook:${sourceId}:${remoteIp}`, WEBHOOK_RATE_LIMIT, WEBHOOK_RATE_WINDOW_SEC);
    this.ctx.identity.rateLimit(`webhook:src:${sourceId}`, WEBHOOK_RATE_LIMIT * 5, WEBHOOK_RATE_WINDOW_SEC);
    if (bodyBytes > WEBHOOK_MAX_BYTES) {
      fail(413, { code: 'payload_too_large', message: 'Webhook 请求体不能超过 64 KiB' });
    }
    const source = one(
      this.ctx.db,
      "SELECT * FROM agent_event_sources WHERE source_id=? AND source_type='webhook'",
      sourceId,
    );
    const recordRejection = (target: Row) => {
      const at = now();
      this.ctx.db
        .prepare(
          `INSERT INTO agent_event_source_status(source_id,node_id,observed_revision,runtime_incarnation,status_sequence,runtime_state,rejected_count,last_rejected_at,received_at)
           VALUES(?,?,?,'',0,?,1,?,?)
           ON CONFLICT(source_id) DO UPDATE SET rejected_count=rejected_count+1, last_rejected_at=excluded.last_rejected_at`,
        )
        .run(target.source_id, target.node_id, Number(target.source_revision), target.enabled === 1 ? 'running' : 'disabled', at, at);
      this.broadcastStatusChanged(target.owner_id, target.agent_id, target.source_id);
    };
    const token = (authHeader ?? '').replace(/^Bearer\s+/i, '').trim();
    if (!source || !token || !source.webhook_token_hash || !source.webhook_token_salt || !verifyWebhookToken(token, source.webhook_token_salt, source.webhook_token_hash)) {
      if (source) recordRejection(source);
      fail(401, { code: 'invalid_webhook_token', message: 'Webhook 令牌无效' });
    }
    if (source.enabled !== 1) {
      recordRejection(source);
      fail(403, { code: 'event_source_disabled', message: '该事件源已停用' });
    }
    if (one(this.ctx.db, "SELECT 1 FROM agent_deletions WHERE agent_id=? AND (state!='failed' OR purged=1)", source.agent_id)) {
      fail(409, { code: 'agent_deletion_requested', message: '目标 Agent 正在删除' });
    }
    const lc = lifecycle(this.ctx.db, source.agent_id);
    if (lc.desired !== 'enabled') {
      fail(409, { code: 'agent_disabled', message: '目标 Agent 当前已停用，拒绝接收外部事件' });
    }

    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      fail(422, { code: 'invalid_payload', message: '请求体必须为 JSON 对象' });
    }
    const payload = rawBody as Row;
    const title = typeof payload.title === 'string' ? payload.title.trim().slice(0, 300) : '';
    if (!title) fail(422, { code: 'title_required', message: 'title 字段为必填项' });
    const summary = typeof payload.summary === 'string' ? payload.summary.slice(0, 4000) : '';
    const externalEventId = typeof payload.event_id === 'string' && payload.event_id.trim()
      ? payload.event_id.trim().slice(0, 256)
      : `wh_${randomUUID()}`;
    const occurredAt = typeof payload.occurred_at === 'string' && payload.occurred_at.trim()
      ? payload.occurred_at.trim().slice(0, 64)
      : now();

    const cfg = JSON.parse(source.config_json || '{}') as { default_delivery?: EventDeliveryMode; override_delivery?: EventDeliveryMode | null };
    const requestedDelivery = EVENT_DELIVERY_MODES.includes(payload.delivery) ? (payload.delivery as EventDeliveryMode) : undefined;
    const deliveryMode: EventDeliveryMode = cfg.override_delivery ?? requestedDelivery ?? cfg.default_delivery ?? 'silent_inbox';
    const dataJson = payload.payload !== undefined ? JSON.stringify(payload.payload) : null;
    const deliveryId = `ed_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const at = now();

    const result = transaction(this.ctx.db, () => {
      const existing = one(
        this.ctx.db,
        'SELECT delivery_id, delivery_mode FROM agent_event_deliveries WHERE source_id=? AND external_event_id=?',
        source.source_id,
        externalEventId,
      );
      if (existing) {
        return {
          status: 'deduped' as const,
          delivery_id: String(existing.delivery_id),
          external_event_id: externalEventId,
          delivery_mode: existing.delivery_mode as EventDeliveryMode,
        };
      }
      this.ctx.db
        .prepare(
          `INSERT INTO agent_event_deliveries(
            delivery_id, source_id, agent_id, node_id, lifecycle_revision, external_event_id,
            delivery_mode, title, summary, payload_json, occurred_at, status, created_at
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,'queued',?)`,
        )
        .run(
          deliveryId,
          source.source_id,
          source.agent_id,
          source.node_id,
          lc.revision,
          externalEventId,
          deliveryMode,
          title,
          summary,
          dataJson,
          occurredAt,
          at,
        );
      this.ctx.db
        .prepare(
          `INSERT INTO agent_event_source_status(source_id,node_id,observed_revision,runtime_incarnation,status_sequence,runtime_state,last_activity_at,received_at)
           VALUES(?,?,?,'',0,'running',?,?)
           ON CONFLICT(source_id) DO UPDATE SET last_activity_at=excluded.last_activity_at, received_at=excluded.received_at`,
        )
        .run(source.source_id, source.node_id, Number(source.source_revision), at, at);
      return {
        status: 'accepted' as const,
        delivery_id: deliveryId,
        external_event_id: externalEventId,
        delivery_mode: deliveryMode,
      };
    });

    if (result.status === 'accepted') {
      this.deliveries.drain(source.node_id);
    }
    return result;
  }

  /** Record Node manifest reconciliation receipts. */
  recordReconcile(nodeId: string, frame: EventSourceReconcileResultFrame): { ok: true } {
    const at = now();
    transaction(this.ctx.db, () => {
      const failedItems = frame.items.filter(item => item.status === 'failed');
      this.ctx.db
        .prepare(
          `UPDATE event_source_manifest_heads
           SET applied_manifest_revision=MAX(applied_manifest_revision, ?),
               last_apply_error_json=?,
               applied_at=?,
               updated_at=?
           WHERE node_id=?`,
        )
        .run(
          frame.applied_manifest_revision,
          failedItems.length ? JSON.stringify(failedItems) : null,
          at,
          at,
          nodeId,
        );
      for (const removal of frame.removals ?? []) {
        if (removal.status === 'applied') {
          this.ctx.db
            .prepare(
              `UPDATE agent_event_source_removals
               SET apply_state='applied', apply_error_code=NULL, apply_error_message=NULL, applied_at=?, updated_at=?
               WHERE removal_token=? AND node_id=?`,
            )
            .run(at, at, removal.removal_token, nodeId);
        } else {
          this.ctx.db
            .prepare(
              `UPDATE agent_event_source_removals
               SET apply_state='failed', apply_error_code=?, apply_error_message=?, updated_at=?
               WHERE removal_token=? AND node_id=?`,
            )
            .run(removal.error_code ?? 'remove_failed', removal.error_message ?? null, at, removal.removal_token, nodeId);
        }
      }
    });
    return { ok: true };
  }

  /** Record runtime status from Node, update account_email if present, and broadcast settings status changes. */
  recordStatus(nodeId: string, frame: EventSourceStatusFrame): { outcome: 'accepted' | 'ignored' } {
    const source = one(
      this.ctx.db,
      'SELECT * FROM agent_event_sources WHERE source_id=? AND node_id=?',
      frame.source_id,
      nodeId,
    );
    if (!source) return { outcome: 'ignored' };
    const at = now();

    let ignored = false;
    transaction(this.ctx.db, () => {
      const existing = one(this.ctx.db, 'SELECT * FROM agent_event_source_status WHERE source_id=?', source.source_id);
      if (existing && Number(frame.observed_revision) < Number(existing.observed_revision)) {
        ignored = true;
        return;
      }
      if (existing && Number(frame.observed_revision) === Number(existing.observed_revision)) {
        const existingObservedSeq = Number(existing.observed_seq ?? 0);
        if (typeof frame.observed_seq === 'number') {
          if (existingObservedSeq > frame.observed_seq) {
            ignored = true;
            return;
          }
        } else if (
          existing.runtime_incarnation === frame.runtime_incarnation
          && Number(existing.status_sequence) > Number(frame.status_sequence)
        ) {
          ignored = true;
          return;
        }
      }
      if (frame.account_email && source.source_type === 'gmail') {
        const cfg = JSON.parse(source.config_json || '{}');
        if (cfg.account_email !== frame.account_email) {
          cfg.account_email = frame.account_email;
          this.ctx.db
            .prepare('UPDATE agent_event_sources SET config_json=?, updated_at=? WHERE source_id=?')
            .run(JSON.stringify(cfg), at, source.source_id);
        }
      }

      const isFailure = frame.runtime_state === 'auth_expired' || frame.runtime_state === 'error';
      const prevAlertKey = existing?.last_alert_key ?? null;
      const alertKey = isFailure
        ? `${frame.runtime_state}:${frame.error_code ?? 'error'}:${source.source_revision}`
        : frame.runtime_state === 'running'
          ? null
          : prevAlertKey;
      const nextObservedSeq = typeof frame.observed_seq === 'number'
        ? frame.observed_seq
        : Number(existing?.observed_seq ?? 0);
      const nextHealthPhase = frame.health_phase
        ?? (frame.runtime_state === 'running' ? 'healthy' : frame.runtime_state === 'error' ? 'paused_error' : frame.runtime_state);
      const coverageGapJson = frame.coverage_gap === undefined
        ? (existing?.coverage_gap_json ?? null)
        : frame.coverage_gap === null
          ? null
          : JSON.stringify(frame.coverage_gap);

      this.ctx.db
        .prepare(
          `INSERT INTO agent_event_source_status(
            source_id, node_id, observed_revision, runtime_incarnation, status_sequence,
            observed_seq, runtime_state, health_phase, error_code, error_message,
            last_activity_at, last_success_at, covered_through, coverage_gap_json,
            incident_id, next_probe_at, agent_notified_at, last_alert_key, received_at
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(source_id) DO UPDATE SET
            observed_revision=excluded.observed_revision,
            runtime_incarnation=excluded.runtime_incarnation,
            status_sequence=excluded.status_sequence,
            observed_seq=excluded.observed_seq,
            runtime_state=excluded.runtime_state,
            health_phase=excluded.health_phase,
            error_code=excluded.error_code,
            error_message=excluded.error_message,
            last_activity_at=COALESCE(excluded.last_activity_at, agent_event_source_status.last_activity_at),
            last_success_at=COALESCE(excluded.last_success_at, agent_event_source_status.last_success_at),
            covered_through=COALESCE(excluded.covered_through, agent_event_source_status.covered_through),
            coverage_gap_json=excluded.coverage_gap_json,
            incident_id=excluded.incident_id,
            next_probe_at=excluded.next_probe_at,
            agent_notified_at=excluded.agent_notified_at,
            last_alert_key=excluded.last_alert_key,
            received_at=excluded.received_at`,
        )
        .run(
          source.source_id,
          nodeId,
          frame.observed_revision,
          frame.runtime_incarnation,
          frame.status_sequence,
          nextObservedSeq,
          frame.runtime_state,
          nextHealthPhase,
          frame.error_code ?? null,
          frame.error_message ?? null,
          frame.last_activity_at ?? null,
          frame.last_success_at ?? null,
          frame.covered_through ?? null,
          coverageGapJson,
          frame.incident_id ?? null,
          frame.next_probe_at ?? null,
          frame.agent_notified_at ?? null,
          alertKey,
          at,
        );
    });

    if (ignored) return { outcome: 'ignored' };
    this.broadcastStatusChanged(source.owner_id, source.agent_id, source.source_id);
    return { outcome: 'accepted' };
  }

  /** Persist a recent external event summary for UI observability and trim to latest 50. */
  recordRecent(nodeId: string, frame: EventRecentReportFrame): { outcome: 'accepted' | 'ignored' } {
    const source = one(
      this.ctx.db,
      'SELECT source_id, owner_id, agent_id FROM agent_event_sources WHERE source_id=? AND node_id=?',
      frame.source_id,
      nodeId,
    );
    if (!source) return { outcome: 'ignored' };
    const at = now();
    transaction(this.ctx.db, () => {
      this.ctx.db
        .prepare(
          `INSERT INTO agent_event_recent(id,source_id,agent_id,external_event_id,delivery_mode,title,summary,outcome,occurred_at,created_at)
           VALUES(?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          randomUUID(),
          source.source_id,
          source.agent_id,
          frame.external_event_id,
          frame.delivery_mode,
          frame.title.slice(0, 300),
          (frame.summary ?? '').slice(0, 500),
          frame.outcome,
          frame.occurred_at,
          at,
        );
      this.ctx.db
        .prepare(
          `DELETE FROM agent_event_recent
           WHERE source_id=? AND id NOT IN (
             SELECT id FROM agent_event_recent WHERE source_id=? ORDER BY created_at DESC LIMIT ?
           )`,
        )
        .run(source.source_id, source.source_id, RECENT_EVENTS_MAX);
      this.ctx.db
        .prepare('UPDATE agent_event_source_status SET last_activity_at=?, received_at=? WHERE source_id=?')
        .run(at, at, source.source_id);
    });
    this.broadcastStatusChanged(source.owner_id, source.agent_id, source.source_id);
    return { outcome: 'accepted' };
  }
}

/** Register owner-only Agent event source APIs, public Webhook endpoint, and Google OAuth callback. */
export function registerEventSourceRoutes(app: FastifyInstance, ctx: ImContext, service: EventSourceService): void {
  app.route({ ...jsonRouteOptions(eventHttp.list), handler: async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = ctx.identity.authenticateRequest(req);
    const profile = service.authorizeAgent(user, params(req).agent_id, false);
    return service.list(profile);
  }});

  app.route({ ...jsonRouteOptions(eventHttp.create), handler: async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = ctx.identity.authenticateRequest(req);
    const profile = service.authorizeAgent(user, params(req).agent_id, true);
    const result = service.create(profile, body(req));
    return reply.code(201).send(result);
  }});

  app.route({ ...jsonRouteOptions(eventHttp.update), handler: async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = ctx.identity.authenticateRequest(req);
    const profile = service.authorizeAgent(user, params(req).agent_id, true);
    return service.update(profile, params(req).source_id, body(req));
  }});

  app.route({ ...jsonRouteOptions(eventHttp.remove), handler: async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = ctx.identity.authenticateRequest(req);
    const profile = service.authorizeAgent(user, params(req).agent_id, true);
    return service.remove(profile, params(req).source_id);
  }});

  app.route({ ...jsonRouteOptions(eventHttp.rotate), handler: async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = ctx.identity.authenticateRequest(req);
    const profile = service.authorizeAgent(user, params(req).agent_id, true);
    return service.rotateWebhookToken(profile, params(req).source_id);
  }});

  app.route({ ...jsonRouteOptions(eventHttp.retry), handler: async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = ctx.identity.authenticateRequest(req);
    const profile = service.authorizeAgent(user, params(req).agent_id, true);
    return service.retry(profile, params(req).source_id);
  }});

  app.route({ ...jsonRouteOptions(eventHttp.recent), handler: async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = ctx.identity.authenticateRequest(req);
    const profile = service.authorizeAgent(user, params(req).agent_id, false);
    const limit = Number(query(req, eventHttp.recent.route).limit ?? 20);
    return service.recent(profile, params(req).source_id, limit);
  }});

  app.route({ ...jsonRouteOptions(eventHttp.oauthStart), handler: async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const user = ctx.identity.authenticateRequest(req);
    const profile = service.authorizeAgent(user, params(req).agent_id, true);
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    return service.startGmailOAuth(profile, params(req).source_id, origin);
  }});

  app.route({
    ...jsonRouteOptions(eventHttp.webhook), bodyLimit: WEBHOOK_MAX_BYTES, config: { selfManagedAuth: true },
    handler: async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      const raw = req.body;
      const bodyBytes = Buffer.byteLength(typeof raw === 'string' ? raw : JSON.stringify(raw ?? {}), 'utf8');
      const parsed = typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch { fail(422, 'invalid_json'); } })() : raw;
      const result = service.ingestWebhook(
        params(req).source_id,
        typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined,
        parsed,
        bodyBytes,
        req.ip || 'unknown',
      );
      return reply.code(result.status === 'deduped' ? 200 : 202).send(result);
    },
  });

  app.get(
    eventHttp.callback.url,
    { config: { selfManagedAuth: true } },
    async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      const q = query(req, eventHttp.callback);
      try {
        const { redirectUrl } = await service.handleGmailOAuthCallback(
          typeof q.code === 'string' ? q.code : undefined,
          typeof q.state === 'string' ? q.state : undefined,
          typeof q.error === 'string' ? q.error : undefined,
        );
        return reply.redirect(redirectUrl);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Google 授权回调失败';
        return reply
          .code(400)
          .type('text/html; charset=utf-8')
          .send(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>授权失败</title></head><body style="font-family:system-ui,sans-serif;padding:32px;max-width:520px;margin:0 auto;"><h2>Gmail 授权未完成</h2><p>${escapeHtml(message)}</p><p><a href="/">返回应用</a></p></body></html>`);
      }
    },
  );
}
