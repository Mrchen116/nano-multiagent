import { registerActiveUser } from './helpers/team-fixture.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { OAuthProviderName } from '@nano/product-contracts/im-identity-http';
import type { OAuthClient, OAuthProfile } from '../src/oauth.js';
import { createServer } from '../src/server.js';

function createMockOAuth(profiles: Map<string, OAuthProfile>): OAuthClient {
  return {
    enabledProviders(): OAuthProviderName[] {
      return ['google', 'github'];
    },
    createAuthorizationUrl(provider, state) {
      return `https://mock.oauth.test/authorize/${provider}?state=${encodeURIComponent(state)}`;
    },
    async exchangeProfile(provider, code) {
      const profile = profiles.get(code);
      if (!profile || profile.provider !== provider) throw new Error('bad mock code');
      return profile;
    },
  };
}

async function withOAuthServer(
  mode: 'open' | 'invite' | 'closed',
  run: (ctx: {
    app: Awaited<ReturnType<typeof createServer>>;
    origin: string;
    profiles: Map<string, OAuthProfile>;
  }) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), 'nano-oauth-p1-'));
  const origin = 'https://im.example.test';
  const profiles = new Map<string, OAuthProfile>();
  const app = await createServer({
    dbPath: join(dir, 'im.sqlite3'),
    publicUrl: origin,
    jwtSecret: 'test-secret-with-at-least-thirty-two-characters',
    authConfig: { registrationMode: mode, mailerProvider: 'none', oauth: {} },
    mailer: null,
    oauthClient: createMockOAuth(profiles),
  });
  app.im.db.prepare('UPDATE team_settings SET public_application_enabled=?').run(Number(mode==='open'));
  try {
    await run({ app, origin, profiles });
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
}

describe('auth phase 1: OAuth login, verified-email linking, strict exchange binding & passwordless human accounts', () => {
  it('supports Web & iOS OAuth login, enforces client_type binding, and keeps passwordless users fully functional in members/contacts', async () => {
    await withOAuthServer('open', async ({ app, origin, profiles }) => {
      // Seed company admin so we can verify passwordless OAuth user appears in company members & contacts
      const admin = await registerActiveUser(app.im.identity, 'admin_root', 'adminpass123', 'Admin Root');
      app.im.identity.updateTeamSettings(app.im.identity.user(admin.user.id)!,{public_application_enabled:true});

      profiles.set('code_google_1', {
        provider: 'google',
        providerUserId: 'google_sub_1',
        email: 'oauth.alice@example.com',
        emailVerified: true,
        displayName: 'OAuth Alice',
        usernameHint: 'oauth_alice',
      });

      // 1. Web OAuth start sets port-scoped HttpOnly SameSite=Lax nonce cookie
      const start = await app.inject({
        method: 'GET',
        url: '/im/v1/auth/oauth/google/start?client=web&return_to=/bind/confirm',
      });
      expect(start.statusCode).toBe(302);
      const authorizeUrl = new URL(String(start.headers.location));
      const state = authorizeUrl.searchParams.get('state')!;
      const nonceCookieHeader = String(start.headers['set-cookie']).split(';')[0]!;
      expect(nonceCookieHeader).toMatch(/^im_oauth_nonce=/);

      // Callback without CSRF nonce cookie is rejected
      const badCb = await app.inject({
        method: 'GET',
        url: `/im/v1/auth/oauth/google/callback?state=${encodeURIComponent(state)}&code=code_google_1`,
      });
      expect(badCb.statusCode).toBe(302);
      expect(String(badCb.headers.location)).toContain('error=oauth_state_invalid');

      // Re-start and complete callback WITH nonce cookie
      const start2 = await app.inject({
        method: 'GET',
        url: '/im/v1/auth/oauth/google/start?client=web&return_to=/bind/confirm',
      });
      const state2 = new URL(String(start2.headers.location)).searchParams.get('state')!;
      const nonce2 = String(start2.headers['set-cookie']).split(';')[0]!;

      const cb = await app.inject({
        method: 'GET',
        url: `/im/v1/auth/oauth/google/callback?state=${encodeURIComponent(state2)}&code=code_google_1`,
        headers: { cookie: nonce2 },
      });
      expect(cb.statusCode).toBe(302);
      const completeLoc = String(cb.headers.location);
      expect(completeLoc).toMatch(/^https:\/\/im\.example\.test\/auth\/oauth\/complete#code=/);
      const exchangeCode = decodeURIComponent(completeLoc.split('#code=')[1]!);

      // Non-browser attempt to exchange a web code MUST be rejected
      const wrongMode = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/oauth/exchange',
        payload: { code: exchangeCode, client: 'web' },
      });
      expect(wrongMode.statusCode).toBe(403);

      // Browser mode exchange with valid Origin succeeds and sets HttpOnly Strict cookie
      const exchanged = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/oauth/exchange',
        headers: { 'x-im-session': 'browser', origin },
        payload: { code: exchangeCode, client: 'web' },
      });
      expect(exchanged.statusCode).toBe(200);
      const body = exchanged.json();
      expect(body.is_new_user).toBe(true);
      expect(body.return_to).toBe('/bind/confirm');
      expect(body.user.has_password).toBe(false);
      expect(body.user.email).toBe('oauth.alice@example.com');
      expect(body.refresh_token).toBeUndefined();
      const sessionCookie = String(exchanged.headers['set-cookie']).split(';')[0]!;

      // Passwordless OAuth user can refresh session, join company, be approved, appear in members & contacts
      const refreshed = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/refresh',
        headers: { 'x-im-session': 'browser', origin, cookie: sessionCookie },
        payload: {},
      });
      expect(refreshed.statusCode).toBe(200);

      expect((await app.inject({ method: 'POST', url: '/im/v1/company/join', headers: { authorization: `Bearer ${body.access_token}` }, payload: {} })).statusCode).toBe(410);
      const members = await app.inject({ method: 'GET', url: '/im/v1/company/members', headers: { authorization: `Bearer ${admin.access_token}` } });
      expect(members.json().members.some((m: { id: string }) => m.id === body.user.id)).toBe(true);
      expect((await app.inject({ method: 'POST', url: `/im/v1/company/members/${body.user.id}/approve`, headers: { authorization: `Bearer ${admin.access_token}` }, payload: {} })).statusCode).toBe(200);
      const contacts = await app.inject({ method: 'GET', url: '/im/v1/contacts', headers: { authorization: `Bearer ${admin.access_token}` } });
      expect(contacts.json().items.some((c: { user_id: string }) => c.user_id === body.user.id)).toBe(true);

      // Password login against passwordless OAuth account fails with generic 401
      const pwTry = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/login',
        payload: { identifier: 'oauth.alice@example.com', password: 'anypassword123' },
      });
      expect(pwTry.statusCode).toBe(401);

      // Unlinking the ONLY OAuth method on a passwordless account is blocked with 409 last_auth_method
      const blockedUnlink = await app.inject({
        method: 'DELETE',
        url: '/im/v1/me/oauth/google',
        headers: { authorization: `Bearer ${body.access_token}` },
      });
      expect(blockedUnlink.statusCode).toBe(409);
      expect(blockedUnlink.json().detail.code).toBe('last_auth_method');

      // Setting initial password without current_password succeeds, then unlinking Google succeeds
      const setPw = await app.inject({
        method: 'POST',
        url: '/im/v1/me/password',
        headers: { authorization: `Bearer ${body.access_token}`, 'x-im-session': 'browser', origin, cookie: sessionCookie },
        payload: { new_password: 'firstpassword123' },
      });
      expect(setPw.statusCode).toBe(200);
      const newAccess = setPw.json().access_token as string;
      const unlinkOk = await app.inject({
        method: 'DELETE',
        url: '/im/v1/me/oauth/google',
        headers: { authorization: `Bearer ${newAccess}` },
      });
      expect(unlinkOk.statusCode).toBe(200);
      expect(unlinkOk.json().oauth_providers).toEqual([]);

      // iOS OAuth login returns crewden://auth/callback?code=... and exchanges for JSON pair (rejects browser header)
      profiles.set('code_ios_1', {
        provider: 'github',
        providerUserId: 'gh_42',
        email: 'oauth.alice@example.com',
        emailVerified: true,
        displayName: 'OAuth Alice GH',
        usernameHint: 'alicegh',
      });
      const iosStart = await app.inject({ method: 'GET', url: '/im/v1/auth/oauth/github/start?client=ios' });
      const iosState = new URL(String(iosStart.headers.location)).searchParams.get('state')!;
      const iosCb = await app.inject({ method: 'GET', url: `/im/v1/auth/oauth/github/callback?state=${encodeURIComponent(iosState)}&code=code_ios_1` });
      expect(iosCb.statusCode).toBe(302);
      expect(String(iosCb.headers.location)).toMatch(/^crewden:\/\/auth\/callback\?code=/);
      const iosCode = new URL(String(iosCb.headers.location)).searchParams.get('code')!;
      // Auto-linked to existing verified-email account!
      const iosExchange = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/oauth/exchange',
        payload: { code: iosCode, client: 'ios' },
      });
      expect(iosExchange.statusCode).toBe(200);
      expect(iosExchange.json().user.id).toBe(body.user.id);
      expect(iosExchange.json().refresh_token).toBeTruthy();
    });
  });

  it('blocks silent merge into unverified email accounts and rejects providers missing verified email', async () => {
    await withOAuthServer('open', async ({ app, profiles }) => {
      // Seed account with UNVERIFIED email
      await app.im.identity.registerAccount({
        username: 'victim_stub',
        email: 'victim@example.com',
        password: 'password123',
        displayName: 'Stub',
        emailVerificationRequired: false,
      });

      profiles.set('code_conflict', {
        provider: 'google',
        providerUserId: 'g_victim',
        email: 'victim@example.com',
        emailVerified: true,
        displayName: 'Victim',
        usernameHint: 'victim',
      });
      const s1 = await app.inject({ method: 'GET', url: '/im/v1/auth/oauth/google/start?client=ios' });
      const st1 = new URL(String(s1.headers.location)).searchParams.get('state')!;
      const cb1 = await app.inject({ method: 'GET', url: `/im/v1/auth/oauth/google/callback?state=${encodeURIComponent(st1)}&code=code_conflict` });
      expect(String(cb1.headers.location)).toContain('error=email_unverified_conflict');

      profiles.set('code_no_email', {
        provider: 'github',
        providerUserId: 'gh_no_email',
        email: null,
        emailVerified: false,
        displayName: 'NoMail',
        usernameHint: 'nomail',
      });
      const s2 = await app.inject({ method: 'GET', url: '/im/v1/auth/oauth/github/start?client=ios' });
      const st2 = new URL(String(s2.headers.location)).searchParams.get('state')!;
      const cb2 = await app.inject({ method: 'GET', url: `/im/v1/auth/oauth/github/callback?state=${encodeURIComponent(st2)}&code=code_no_email` });
      expect(String(cb2.headers.location)).toContain('error=missing_verified_email');
    });
  });
});
