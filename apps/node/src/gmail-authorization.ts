import { createHash, randomBytes } from 'node:crypto';
import { rejectSecretEcho } from './node-secrets.js';
import type { ChannelKey } from '@nano/channels';
import { eventSecretAad, gmailReplies, type GmailGrant } from '@nano/product-contracts/event-sources';
import type { NodeParams, NodeReply } from '@nano/product-contracts/node-rpc';
import { sortedJsonUtf8 } from '@nano/product-contracts/serialization';

type Pending = { grant: GmailGrant; verifier: string; clientSecret: string; timer: NodeJS.Timeout };

/** One verifier per source. IM receives only its S256 challenge and the encrypted refresh credential. */
export class GmailAuthorization {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly key: ChannelKey, private readonly current: (grant: GmailGrant) => boolean) {}

  begin({ grant, app }: NodeParams<'node.event_source.gmail.begin'>): NodeReply<'node.event_source.gmail.begin'> {
    if (!this.current(grant) || grant.key_id !== this.key.registration.credential_key_id) return {};
    const callback = new URL(grant.redirect_uri);
    // The team's registered public callback can differ from the node's private LAN address.
    if (!['https:', 'http:'].includes(callback.protocol) || callback.pathname !== '/oauth/gmail/callback'
      || callback.search || callback.hash || callback.username || callback.password) return {};
    const { client_secret } = this.key.openSecret('gmail-app', app, grant);
    if (!client_secret) return {};
    const verifier = randomBytes(32).toString('base64url');
    clearTimeout(this.pending.get(grant.source_id)?.timer);
    const timer = setTimeout(() => this.pending.delete(grant.source_id), 10 * 60_000);
    timer.unref();
    this.pending.set(grant.source_id, { grant, verifier, clientSecret: client_secret, timer });
    return { challenge: createHash('sha256').update(verifier).digest('base64url') };
  }

  async finish({ grant, authorization }: NodeParams<'node.event_source.gmail.finish'>): Promise<NodeReply<'node.event_source.gmail.finish'>> {
    const pending = this.pending.get(grant.source_id);
    if (!pending || !this.current(grant) || sortedJsonUtf8(grant) !== sortedJsonUtf8(pending.grant)) return {};
    this.pending.delete(grant.source_id);
    clearTimeout(pending.timer);
    try {
      const { code } = this.key.openSecret('gmail-code', authorization, grant);
      if (!code) return {};
      const tokenEndpoint = process.env.NANO_GOOGLE_OAUTH_TOKEN_URL || 'https://oauth2.googleapis.com/token';
      const tokenUrl = new URL(tokenEndpoint);
      const base = (process.env.NANO_GMAIL_API_BASE_URL || 'https://gmail.googleapis.com/gmail/v1').replace(/\/$/, '');
      const profileUrl = new URL(`${base}/users/me/profile`);
      if (tokenUrl.protocol !== 'https:' || profileUrl.protocol !== 'https:') return {};
      const signal = AbortSignal.timeout(25_000);
      const tokenRes = await fetch(tokenUrl, {
        method: 'POST', redirect: 'error', signal,
        body: new URLSearchParams({
          code, code_verifier: pending.verifier, client_id: grant.client_id, client_secret: pending.clientSecret,
          redirect_uri: grant.redirect_uri, grant_type: 'authorization_code',
        }),
      });
      if (!tokenRes.ok) return {};
      const { refresh_token, access_token } = gmailReplies.token.parse(await tokenRes.json());
      if (!refresh_token || !access_token) return {};
      const profileRes = await fetch(profileUrl, {
        headers: { authorization: 'Bearer ' + access_token }, redirect: 'error', signal,
      });
      if (!profileRes.ok) return {};
      const account_email = gmailReplies.profile.parse(await profileRes.json()).emailAddress?.trim();
      if (!account_email || account_email.length > 256 || !this.current(grant)) return {};
      rejectSecretEcho(account_email, [access_token, refresh_token, pending.clientSecret, pending.verifier, code]);
      const aad = eventSecretAad({
        owner_id: grant.owner_id, node_id: grant.node_id, agent_id: grant.agent_id,
        source_id: grant.source_id, source_type: 'gmail', secret_revision: grant.secret_revision + 1,
      }, grant.key_id, { account_email }, grant.client_id);
      const envelope = this.key.sealSecret('event-source', {
        refresh_token, client_id: grant.client_id, client_secret: pending.clientSecret,
      }, aad);
      return { credential: { account_email, envelope } };
    } catch {
      // Fetch and provider errors can include authorization material. Never return or log them.
      return {};
    }
  }
}
