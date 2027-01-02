import { createHash, randomBytes } from 'node:crypto';
import { gmailReplies, type GmailGrant } from '@nano/product-contracts/event-sources';
import type { SecretEnvelope } from '@nano/product-contracts/node-secrets';
import { sortedJsonUtf8 } from '@nano/product-contracts/serialization';
import { fail, now, one, transaction, type ImContext, type Row } from './context.js';
import { agentAvailable } from './identity.js';
import { requireLegacySecrets, sealSecret, supportsSealedSecrets } from './node-secrets.js';

export type EventTarget = Pick<GmailGrant, 'node_id' | 'key_id' | 'node_epoch'>;
type Attempt = { mode: 'sealed' | 'legacy'; grant: GmailGrant; redirectOrigin: string | null };
type Credential = { accountEmail?: string; envelope?: SecretEnvelope; legacy?: Record<string, string> };

function digest(state: string) {
  return createHash('sha256').update(state).digest('hex');
}

/** Check the original device binding before accepting a durable credential. */
export function checkEventTarget(ctx: ImContext, profile: Row, target: EventTarget) {
  const key = one(ctx.db, 'SELECT * FROM node_credential_keys WHERE node_id=? AND owner_id=?', profile.node_id, profile.owner_id);
  const connection = ctx.gateway.nodes.get(profile.node_id);
  if (!key || key.key_id !== target.key_id || profile.node_id !== target.node_id
    || !connection?.nodeSecrets || connection.node_epoch !== target.node_epoch || !ctx.gateway.valid(connection)) {
    fail(409, { code: 'credential_target_changed', message: '节点或密钥已变化，请重新连接后重试。' });
  }
  return key;
}

/** The exchange is asynchronous. Freeze all write preconditions before either protocol contacts Google. */
export class GmailGrants {
  constructor(private readonly ctx: ImContext) {}

  private callback() {
    return this.ctx.publicUrl.replace(/\/$/, '') + '/oauth/gmail/callback';
  }

  private snapshot(identity: Row, state: string, expiresAt: string): GmailGrant | undefined {
    const row = one(this.ctx.db, `SELECT s.*, b.node_epoch, k.key_id FROM agent_event_sources s
      JOIN node_binding_state b ON b.node_id=s.node_id AND b.owner_id=s.owner_id
      JOIN nodes n ON n.node_id=s.node_id AND n.owner_id=s.owner_id AND n.revoked_at IS NULL
      JOIN node_credential_keys k ON k.node_id=s.node_id AND k.owner_id=s.owner_id
      WHERE s.source_id=? AND s.owner_id=? AND s.agent_id=? AND s.node_id=? AND s.source_type='gmail'
        AND NOT EXISTS (SELECT 1 FROM agent_deletions d WHERE d.agent_id=s.agent_id AND (state!='failed' OR purged=1))`,
      identity.source_id, identity.owner_id, identity.agent_id, identity.node_id);
    if (!row) return;
    const binding = one(this.ctx.db, 'SELECT * FROM personal_agent_bindings WHERE agent_id=?', row.agent_id);
    if (binding && (binding.status !== 'active' || binding.owner_id !== row.owner_id || binding.node_id !== row.node_id
      || binding.node_epoch !== row.node_epoch)) return;
    const profile = one(this.ctx.db, "SELECT * FROM agent_profiles WHERE agent_id=? AND owner_id=? AND node_id=? AND work_mode='global'",
      row.agent_id, row.owner_id, row.node_id);
    if (!agentAvailable(this.ctx.db, profile)) return;
    return {
      node_id: row.node_id, owner_id: row.owner_id, agent_id: row.agent_id, source_id: row.source_id,
      key_id: row.key_id, node_epoch: row.node_epoch, secret_revision: row.secret_revision, source_revision: row.source_revision,
      client_id: process.env.NANO_GOOGLE_OAUTH_CLIENT_ID?.trim() ?? '', redirect_uri: this.callback(), expires_at: expiresAt, state,
    };
  }

  private record(mode: Attempt['mode'], grant: GmailGrant) {
    const { state, ...binding } = grant;
    this.ctx.db.prepare(`INSERT INTO gmail_authorization_heads(source_id,state_digest,mode,grant_json)
      VALUES(?,?,?,?) ON CONFLICT(source_id) DO UPDATE SET state_digest=excluded.state_digest,
      mode=excluded.mode,grant_json=excluded.grant_json`).run(grant.source_id, digest(state), mode, sortedJsonUtf8(binding));
  }

  /** Called in the state-consumption or commit transaction, never using an earlier snapshot. */
  current(grant: GmailGrant): boolean {
    const { state, ...binding } = grant;
    const head = one(this.ctx.db, 'SELECT * FROM gmail_authorization_heads WHERE source_id=?', grant.source_id);
    return grant.expires_at > now() && head?.state_digest === digest(state) && head.grant_json === sortedJsonUtf8(binding)
      && sortedJsonUtf8(this.snapshot(grant, state, grant.expires_at)) === sortedJsonUtf8(grant);
  }

  async start(profile: Row, sourceId: string, origin?: string, target?: EventTarget) {
    const clientSecret = process.env.NANO_GOOGLE_OAUTH_CLIENT_SECRET?.trim();
    if (!process.env.NANO_GOOGLE_OAUTH_CLIENT_ID?.trim() || !clientSecret) {
      fail(503, { code: 'gmail_oauth_not_configured', message: '服务端尚未配置 Google OAuth 凭据。' });
    }
    const key = target ? checkEventTarget(this.ctx, profile, target) : undefined;
    if (!target) requireLegacySecrets();
    let redirectOrigin: string | null = null;
    if (origin && URL.canParse(origin)) {
      const candidate = new URL(origin);
      const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(candidate.hostname);
      if (['https:', 'http:'].includes(candidate.protocol) && (candidate.origin === new URL(this.ctx.publicUrl).origin || loopback)) {
        redirectOrigin = candidate.origin;
      }
    }

    const url = new URL(process.env.NANO_GOOGLE_OAUTH_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth');
    if (target && url.protocol !== 'https:') fail(409, 'gmail_authorization_requires_https');
    const state = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    const grant = transaction(this.ctx.db, () => {
      const frozen = this.snapshot({ ...profile, source_id: sourceId }, state, expiresAt);
      if (!frozen) fail(409, 'gmail_source_unavailable');
      this.ctx.db.prepare('DELETE FROM oauth_pending_states WHERE expires_at<=? OR source_id=?').run(now(), sourceId);
      this.ctx.db.prepare(`INSERT INTO oauth_pending_states(state_token,owner_id,agent_id,node_id,source_id,provider,redirect_origin,expires_at,created_at)
        VALUES(?,?,?,?,?,'gmail',?,?,?)`).run(state, frozen.owner_id, frozen.agent_id, frozen.node_id, sourceId, redirectOrigin, expiresAt, now());
      this.record(target ? 'sealed' : 'legacy', frozen);
      return frozen;
    });

    for (const [name, value] of Object.entries({
      client_id: grant.client_id, redirect_uri: grant.redirect_uri, response_type: 'code',
      scope: 'https://www.googleapis.com/auth/gmail.readonly', access_type: 'offline', prompt: 'consent', state,
    })) url.searchParams.set(name, value);
    if (key) {
      const app = sealSecret(key.public_key, 'gmail-app', { client_secret: clientSecret }, grant);
      const result = await this.ctx.gateway.request(grant.node_id, 'node.event_source.gmail.begin', { grant, app });
      if (!result.challenge || !this.current(grant)) fail(409, 'gmail_authorization_expired');
      url.searchParams.set('code_challenge_method', 'S256');
      url.searchParams.set('code_challenge', result.challenge);
    }
    return { authorize_url: url.toString(), state };
  }

  consume(state: string): Attempt | undefined {
    return transaction(this.ctx.db, () => {
      const row = one(this.ctx.db, `SELECT * FROM oauth_pending_states WHERE state_token=? AND consumed_at IS NULL
        AND provider='gmail' AND expires_at>?`, state, now());
      if (!row) return;
      const grant = this.snapshot(row, state, row.expires_at);
      if (!grant) return;
      const head = one(this.ctx.db, 'SELECT mode FROM gmail_authorization_heads WHERE source_id=?', row.source_id);
      if (!head) {
        // Old states had no revision. Only an unambiguous, unchanged source can be claimed.
        if (one(this.ctx.db, 'SELECT 1 FROM oauth_pending_states WHERE source_id=? AND state_token<>? AND (created_at>=? OR (consumed_at IS NULL AND expires_at>?))',
          row.source_id, state, row.created_at, now())
          || one(this.ctx.db, 'SELECT 1 FROM agent_event_sources WHERE source_id=? AND updated_at>?', row.source_id, row.created_at)
          || one(this.ctx.db, 'SELECT 1 FROM node_credential_keys WHERE node_id=? AND julianday(updated_at)>julianday(?)', row.node_id, row.created_at)) return;
        this.record('legacy', grant);
      }
      if (!this.current(grant)) return;
      if (head?.mode !== 'sealed') requireLegacySecrets();
      this.ctx.db.prepare('UPDATE oauth_pending_states SET consumed_at=? WHERE state_token=?').run(now(), state);
      return { mode: head?.mode === 'sealed' ? 'sealed' : 'legacy', grant, redirectOrigin: row.redirect_origin };
    });
  }

  async exchange({ grant, mode }: Attempt, code: string): Promise<Credential | undefined> {
    if (mode === 'sealed') {
      if (!supportsSealedSecrets(this.ctx, grant.node_id)) return;
      const key = checkEventTarget(this.ctx, grant, grant);
      const authorization = sealSecret(key.public_key, 'gmail-code', { code }, grant);
      const { credential } = await this.ctx.gateway.request(grant.node_id, 'node.event_source.gmail.finish', { grant, authorization });
      if (credential) return { accountEmail: credential.account_email, envelope: credential.envelope };
      return;
    }
    const client_secret = process.env.NANO_GOOGLE_OAUTH_CLIENT_SECRET?.trim();
    if (!grant.client_id || !client_secret) return;
    const tokenUrl = process.env.NANO_GOOGLE_OAUTH_TOKEN_URL || 'https://oauth2.googleapis.com/token';
    const token = await fetch(tokenUrl, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(25_000),
      body: new URLSearchParams({ code, client_id: grant.client_id, client_secret, redirect_uri: grant.redirect_uri, grant_type: 'authorization_code' }),
    });
    if (!token.ok) return;
    const { refresh_token, access_token } = gmailReplies.token.parse(await token.json());
    if (!refresh_token) return;
    let accountEmail: string | undefined;
    if (access_token) {
      const base = (process.env.NANO_GMAIL_API_BASE_URL || 'https://gmail.googleapis.com/gmail/v1').replace(/\/$/, '');
      try {
        const profile = await fetch(`${base}/users/me/profile`, {
          headers: { authorization: 'Bearer ' + access_token }, redirect: 'error', signal: AbortSignal.timeout(10_000),
        });
        if (profile.ok) accountEmail = gmailReplies.profile.parse(await profile.json()).emailAddress?.trim();
      } catch { /* v1 may discover the account on first poll. */ }
    }
    return { accountEmail, legacy: { refresh_token, client_id: grant.client_id, client_secret } };
  }
}
