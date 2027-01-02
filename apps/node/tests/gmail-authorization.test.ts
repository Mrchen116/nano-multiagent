import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChannelKey } from '@nano/channels';
import { eventSecretAad } from '@nano/product-contracts/event-sources';
import { nodeCommands } from '@nano/product-contracts/node-rpc';
import { expect, it, vi } from 'vitest';
import { GmailAuthorization } from '../src/gmail-authorization.js';

it('keeps the Gmail verifier and tokens on the bound node, consumes once and seals to the actual mailbox', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gmail-grant-'));
  try {
    const key = await ChannelKey.load(join(dir, 'node.pem'));
    let authorized = true;
    const auth = new GmailAuthorization(key, () => authorized);
    const grant = {
      source_id: 'source', node_id: 'node', agent_id: 'agent', owner_id: 'owner', node_epoch: 2,
      key_id: key.registration.credential_key_id, secret_revision: 3, source_revision: 7, state: 'state',
      expires_at: new Date(Date.now() + 60_000).toISOString(), client_id: 'oauth-client',
      redirect_uri: 'https://team.invalid/oauth/gmail/callback',
    };
    const app = key.sealSecret('gmail-app', { client_secret: 'test-app-secret' }, grant);
    const authorization = key.sealSecret('gmail-code', { code: 'test-code' }, grant);
    const begin = () => auth.begin({ grant, app });
    const finish = () => auth.finish({ grant, authorization });
    const calls: {url: string; params: RequestInit}[] = [];
    vi.stubEnv('NANO_GOOGLE_OAUTH_TOKEN_URL', 'https://token.invalid/');
    vi.stubEnv('NANO_GMAIL_API_BASE_URL', 'https://api.invalid/');
    vi.stubGlobal('fetch', async (url: URL, params: RequestInit) => {
      calls.push({ url: url.toString(), params });
      return Response.json(url.hostname === 'token.invalid'
        ? { refresh_token: 'test-refresh-token', access_token: 'test-access-token' }
        : { emailAddress: 'member@example.invalid' });
    });
    expect(await finish()).toEqual({});
    authorized = false;
    expect(begin()).toEqual({});
    authorized = true;
    const started = nodeCommands['node.event_source.gmail.begin'].result.parse(begin());
    expect(await auth.finish({ grant: { ...grant, redirect_uri: 'https://other.invalid/oauth/gmail/callback' }, authorization })).toEqual({});
    const result = nodeCommands['node.event_source.gmail.finish'].result.parse(await finish());
    expect(await finish()).toEqual({});
    expect(calls).toHaveLength(2);
    const form = calls[0]!.params.body as URLSearchParams;
    const verifier = form.get('code_verifier')!;
    expect(createHash('sha256').update(verifier).digest('base64url')).toEqual(started.challenge);
    expect(form.get('redirect_uri')).toBe(grant.redirect_uri);
    expect(form.get('code')).toBe('test-code');
    expect(form.get('client_secret')).toBe('test-app-secret');
    for (const value of [verifier, 'test-access-token', 'test-refresh-token', 'test-code', 'test-app-secret']) {
      expect(JSON.stringify({ started, result })).not.toContain(value);
    }
    const { account_email, envelope } = result.credential!;
    const aad = eventSecretAad({
      node_id: 'node', owner_id: 'owner', agent_id: 'agent', source_id: 'source', source_type: 'gmail', secret_revision: 4,
    }, grant.key_id, { account_email }, grant.client_id);
    expect(key.openSecret('event-source', envelope, aad)).toEqual({
      refresh_token: 'test-refresh-token', client_id: 'oauth-client', client_secret: 'test-app-secret',
    });
    expect(() => key.openSecret('event-source', envelope, { ...aad, secret_revision: 5 })).toThrow();
    vi.stubEnv('NANO_GOOGLE_OAUTH_TOKEN_URL', 'http://token.invalid/');
    begin();
    expect(await finish()).toEqual({});
    expect(calls).toHaveLength(2);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
});
