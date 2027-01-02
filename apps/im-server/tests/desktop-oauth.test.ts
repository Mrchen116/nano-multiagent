import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { OAuthProviderName } from '@nano/product-contracts/im-identity-http';
import { openDatabase } from '../src/db.js';
import type { OAuthClient, OAuthProfile } from '../src/oauth.js';
import { createServer } from '../src/server.js';
import { registerActiveUser } from './helpers/team-fixture.js';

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

async function withDesktopOAuthServer(
  run: (ctx: {
    app: Awaited<ReturnType<typeof createServer>>;
    origin: string;
    profiles: Map<string, OAuthProfile>;
  }) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), 'nano-desktop-oauth-'));
  const origin = 'https://im.desktop-test.example';
  const profiles = new Map<string, OAuthProfile>();
  const app = await createServer({
    dbPath: join(dir, 'im.sqlite3'),
    publicUrl: origin,
    jwtSecret: 'test-secret-with-at-least-thirty-two-characters',
    authConfig: { registrationMode: 'open', mailerProvider: 'none', oauth: {} },
    mailer: null,
    oauthClient: createMockOAuth(profiles),
  });
  app.im.db.prepare('UPDATE team_settings SET public_application_enabled=1').run();
  try {
    await run({ app, origin, profiles });
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
}

describe('desktop external-browser OAuth relay (IM server)', () => {
  const validNonce = 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6';

  it('declares desktop_oauth_supported on auth config & me/security and completes desktop login + exchange', async () => {
    await withDesktopOAuthServer(async ({ app, origin, profiles }) => {
      const admin = await registerActiveUser(app.im.identity, 'admin_desk', 'adminpass123', 'Admin Desk');
      app.im.identity.updateTeamSettings(app.im.identity.user(admin.user.id)!, { public_application_enabled: true });

      const configRes = await app.inject({ method: 'GET', url: '/im/v1/auth/config' });
      expect(configRes.statusCode).toBe(200);
      expect(configRes.json().desktop_oauth_supported).toBe(true);

      const secRes = await app.inject({
        method: 'GET',
        url: '/im/v1/me/security',
        headers: { authorization: `Bearer ${admin.access_token}` },
      });
      expect(secRes.statusCode).toBe(200);
      expect(secRes.json().desktop_oauth_supported).toBe(true);

      // Missing or malformed desktop_nonce is rejected with 422
      const missingNonce = await app.inject({
        method: 'GET',
        url: '/im/v1/auth/oauth/google/start?client=desktop',
      });
      expect(missingNonce.statusCode).toBe(422);
      expect(missingNonce.json().detail.code).toBe('invalid_desktop_nonce');

      const shortNonce = await app.inject({
        method: 'GET',
        url: '/im/v1/auth/oauth/google/start?client=desktop&desktop_nonce=short',
      });
      expect(shortNonce.statusCode).toBe(422);

      const badClient = await app.inject({
        method: 'GET',
        url: '/im/v1/auth/oauth/google/start?client=unknown',
      });
      expect(badClient.statusCode).toBe(422);

      // Valid desktop start does NOT set im_oauth_nonce cookie
      const start = await app.inject({
        method: 'GET',
        url: `/im/v1/auth/oauth/google/start?client=desktop&desktop_nonce=${validNonce}&return_to=%2Fbind%2Fconfirm`,
      });
      expect(start.statusCode).toBe(302);
      expect(start.headers['set-cookie']).toBeUndefined();
      const state = new URL(String(start.headers.location)).searchParams.get('state')!;

      profiles.set('desk_google_code', {
        provider: 'google',
        providerUserId: 'desk_g_1',
        email: 'desk.alice@example.com',
        emailVerified: true,
        displayName: 'Desk Alice',
        usernameHint: 'desk_alice',
      });

      const cb = await app.inject({
        method: 'GET',
        url: `/im/v1/auth/oauth/google/callback?state=${encodeURIComponent(state)}&code=desk_google_code`,
      });
      expect(cb.statusCode).toBe(302);
      const cbUrl = new URL(String(cb.headers.location));
      expect(cbUrl.protocol).toBe('crewden-desktop:');
      expect(cbUrl.host).toBe('auth');
      expect(cbUrl.pathname).toBe('/callback');
      expect(cbUrl.searchParams.get('origin')).toBe(origin);
      expect(cbUrl.searchParams.get('desktop_nonce')).toBe(validNonce);
      const exchangeCode = cbUrl.searchParams.get('code')!;
      expect(exchangeCode.length).toBeGreaterThan(10);

      // Browser mode header is rejected for desktop exchange
      const rejectBrowser = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/oauth/exchange',
        headers: { 'x-im-session': 'browser', origin },
        payload: { code: exchangeCode, client: 'desktop' },
      });
      expect(rejectBrowser.statusCode).toBe(403);

      // Cross-client code reuse (`ios`) is rejected with 401
      const wrongClient = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/oauth/exchange',
        payload: { code: exchangeCode, client: 'ios' },
      });
      expect(wrongClient.statusCode).toBe(401);

      // Program exchange succeeds, returns refresh_token + is_new_user + return_to, sets no cookie
      const exchanged = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/oauth/exchange',
        payload: { code: exchangeCode, client: 'desktop' },
      });
      expect(exchanged.statusCode).toBe(200);
      expect(exchanged.headers['set-cookie']).toBeUndefined();
      expect(exchanged.headers['cache-control']).toBe('no-store');
      const body = exchanged.json();
      expect(body.access_token).toBeTruthy();
      expect(body.refresh_token).toBeTruthy();
      expect(body.is_new_user).toBe(true);
      expect(body.return_to).toBe('/bind/confirm');
      expect(body.user.email).toBe('desk.alice@example.com');

      // Replaying consumed exchange code fails with 401
      const replay = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/oauth/exchange',
        payload: { code: exchangeCode, client: 'desktop' },
      });
      expect(replay.statusCode).toBe(401);
    });
  });

  it('routes desktop cancel/error callbacks and falls back to Web error page if desktop_nonce is corrupted (R1-R1)', async () => {
    await withDesktopOAuthServer(async ({ app, origin }) => {
      const startCancel = await app.inject({
        method: 'GET',
        url: `/im/v1/auth/oauth/github/start?client=desktop&desktop_nonce=${validNonce}&return_to=%2Fchat`,
      });
      const cancelState = new URL(String(startCancel.headers.location)).searchParams.get('state')!;
      const cancelCb = await app.inject({
        method: 'GET',
        url: `/im/v1/auth/oauth/github/callback?state=${encodeURIComponent(cancelState)}&error=access_denied`,
      });
      expect(cancelCb.statusCode).toBe(302);
      const cancelUrl = new URL(String(cancelCb.headers.location));
      expect(cancelUrl.protocol).toBe('crewden-desktop:');
      expect(cancelUrl.pathname).toBe('/callback');
      expect(cancelUrl.searchParams.get('error')).toBe('oauth_cancelled');
      expect(cancelUrl.searchParams.get('provider')).toBe('github');
      expect(cancelUrl.searchParams.get('origin')).toBe(origin);
      expect(cancelUrl.searchParams.get('desktop_nonce')).toBe(validNonce);
      expect(cancelUrl.searchParams.get('return_to')).toBe('/chat');

      // Simulate corrupted desktop state row missing desktop_nonce -> R1-R1 web error fallback
      const startCorrupt = await app.inject({
        method: 'GET',
        url: `/im/v1/auth/oauth/google/start?client=desktop&desktop_nonce=${validNonce}`,
      });
      const corruptState = new URL(String(startCorrupt.headers.location)).searchParams.get('state')!;
      app.im.db.prepare("UPDATE auth_oauth_states SET desktop_nonce = NULL WHERE client_type = 'desktop'").run();
      const corruptCb = await app.inject({
        method: 'GET',
        url: `/im/v1/auth/oauth/google/callback?state=${encodeURIComponent(corruptState)}&code=any`,
      });
      expect(corruptCb.statusCode).toBe(302);
      expect(String(corruptCb.headers.location)).toBe(`${origin}/auth/oauth/complete#error=oauth_state_invalid&provider=google`);
    });
  });

  it('supports desktop account linking without browser session header and handles link conflicts', async () => {
    await withDesktopOAuthServer(async ({ app, origin, profiles }) => {
      const userA = await registerActiveUser(app.im.identity, 'link_user_a', 'password123', 'Link A');
      const userB = await registerActiveUser(app.im.identity, 'link_user_b', 'password123', 'Link B');

      // Browser session header rejected for desktop link
      const badHeader = await app.inject({
        method: 'POST',
        url: '/im/v1/me/oauth/github/start',
        headers: { authorization: `Bearer ${userA.access_token}`, 'x-im-session': 'browser', origin },
        payload: { client: 'desktop', desktop_nonce: validNonce },
      });
      expect(badHeader.statusCode).toBe(403);

      // Missing desktop_nonce rejected with 422
      const missingNonce = await app.inject({
        method: 'POST',
        url: '/im/v1/me/oauth/github/start',
        headers: { authorization: `Bearer ${userA.access_token}` },
        payload: { client: 'desktop' },
      });
      expect(missingNonce.statusCode).toBe(422);

      // Valid desktop link start with Bearer only
      const startA = await app.inject({
        method: 'POST',
        url: '/im/v1/me/oauth/github/start',
        headers: { authorization: `Bearer ${userA.access_token}` },
        payload: { client: 'desktop', return_to: '/settings/account', desktop_nonce: validNonce },
      });
      expect(startA.statusCode).toBe(200);
      expect(startA.headers['set-cookie']).toBeUndefined();
      const stateA = new URL(startA.json().authorize_url).searchParams.get('state')!;

      profiles.set('link_gh_code', {
        provider: 'github',
        providerUserId: 'gh_linked_99',
        email: 'link.a@example.com',
        emailVerified: true,
        displayName: 'Link A GH',
        usernameHint: 'linka',
      });

      const cbA = await app.inject({
        method: 'GET',
        url: `/im/v1/auth/oauth/github/callback?state=${encodeURIComponent(stateA)}&code=link_gh_code`,
      });
      expect(cbA.statusCode).toBe(302);
      const linkUrlA = new URL(String(cbA.headers.location));
      expect(linkUrlA.protocol).toBe('crewden-desktop:');
      expect(linkUrlA.host).toBe('auth');
      expect(linkUrlA.pathname).toBe('/link');
      expect(linkUrlA.searchParams.get('provider')).toBe('github');
      expect(linkUrlA.searchParams.get('status')).toBe('linked');
      expect(linkUrlA.searchParams.get('origin')).toBe(origin);
      expect(linkUrlA.searchParams.get('desktop_nonce')).toBe(validNonce);

      // User B attempting to link the same GitHub provider identity receives status=error&error=oauth_already_linked
      const startB = await app.inject({
        method: 'POST',
        url: '/im/v1/me/oauth/github/start',
        headers: { authorization: `Bearer ${userB.access_token}` },
        payload: { client: 'desktop', desktop_nonce: validNonce },
      });
      const stateB = new URL(startB.json().authorize_url).searchParams.get('state')!;
      const cbB = await app.inject({
        method: 'GET',
        url: `/im/v1/auth/oauth/github/callback?state=${encodeURIComponent(stateB)}&code=link_gh_code`,
      });
      const linkUrlB = new URL(String(cbB.headers.location));
      expect(linkUrlB.pathname).toBe('/link');
      expect(linkUrlB.searchParams.get('status')).toBe('error');
      expect(linkUrlB.searchParams.get('error')).toBe('oauth_already_linked');
      expect(linkUrlB.searchParams.get('provider')).toBe('github');
      expect(linkUrlB.searchParams.get('desktop_nonce')).toBe(validNonce);
    });
  });

  it('migrates legacy 13-col auth_oauth_states & 8-col auth_oauth_exchanges tables cleanly while preserving unexpired rows', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-desktop-oauth-mig-'));
    const dbPath = join(dir, 'legacy.sqlite3');
    try {
      // Seed a database with legacy 13-col / 8-col OAuth tables (CHECK IN ('web','ios'), no desktop_nonce)
      const initial = openDatabase(dbPath);
      initial.prepare(
        "INSERT INTO users(id,username,display_name,owner_id,password_hash,locale,created_at,membership_status) VALUES('u_mig','miguser','Mig User','u_mig','hash','en','2026-01-01T00:00:00Z','active')",
      ).run();
      initial.exec(`
        DROP TABLE auth_oauth_states;
        DROP TABLE auth_oauth_exchanges;
        CREATE TABLE auth_oauth_states (
          state_hash TEXT PRIMARY KEY,
          provider TEXT NOT NULL CHECK(provider IN ('google','github')),
          intent TEXT NOT NULL CHECK(intent IN ('login','link')),
          client_type TEXT NOT NULL CHECK(client_type IN ('web','ios')),
          code_verifier TEXT,
          user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
          return_to TEXT,
          invite_code TEXT,
          locale TEXT NOT NULL DEFAULT 'en',
          nonce_hash TEXT,
          expires_at INTEGER NOT NULL,
          consumed_at INTEGER,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE auth_oauth_exchanges (
          code_hash TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          client_type TEXT NOT NULL CHECK(client_type IN ('web','ios')),
          is_new_user INTEGER NOT NULL DEFAULT 0,
          return_to TEXT,
          expires_at INTEGER NOT NULL,
          consumed_at INTEGER,
          created_at INTEGER NOT NULL
        );
        DELETE FROM schema_migrations WHERE version = 'desktop-oauth-client-v1';
      `);
      const future = Math.floor(Date.now() / 1000) + 600;
      const past = Math.floor(Date.now() / 1000) - 600;
      initial.prepare(
        "INSERT INTO auth_oauth_states VALUES('st_live','google','login','web','v1',NULL,'/chat',NULL,'en','nh1',?,NULL,?)",
      ).run(future, past);
      initial.prepare(
        "INSERT INTO auth_oauth_states VALUES('st_exp','google','login','web','v2',NULL,'/chat',NULL,'en','nh2',?,NULL,?)",
      ).run(past, past);
      initial.prepare(
        "INSERT INTO auth_oauth_exchanges VALUES('ex_live','u_mig','ios',0,'/chat',?,NULL,?)",
      ).run(future, past);
      initial.close();

      // Re-open with openDatabase -> migration runs and preserves unexpired rows
      const migrated = openDatabase(dbPath);
      const liveState = migrated.prepare("SELECT state_hash, desktop_nonce FROM auth_oauth_states WHERE state_hash='st_live'").get() as { state_hash: string; desktop_nonce: string | null } | undefined;
      expect(liveState).toEqual({ state_hash: 'st_live', desktop_nonce: null });
      expect(migrated.prepare("SELECT 1 FROM auth_oauth_states WHERE state_hash='st_exp'").get()).toBeUndefined();
      expect(migrated.prepare("SELECT code_hash FROM auth_oauth_exchanges WHERE code_hash='ex_live'").get()).toEqual({ code_hash: 'ex_live' });

      // New 'desktop' rows can now be inserted without CHECK constraint violations
      migrated.prepare(
        "INSERT INTO auth_oauth_states(state_hash,provider,intent,client_type,code_verifier,user_id,return_to,invite_code,locale,nonce_hash,desktop_nonce,expires_at,created_at) VALUES('st_desk','google','login','desktop','v3',NULL,'/chat',NULL,'en',NULL,?,?,?)",
      ).run(validNonce, future, past);
      migrated.prepare(
        "INSERT INTO auth_oauth_exchanges(code_hash,user_id,client_type,is_new_user,return_to,expires_at,created_at) VALUES('ex_desk','u_mig','desktop',1,'/chat',?,?)",
      ).run(future, past);
      migrated.close();

      // Opening a second time is idempotent
      const reopened = new DatabaseSync(dbPath);
      expect(reopened.prepare("SELECT version FROM schema_migrations WHERE version='desktop-oauth-client-v1'").get()).toEqual({ version: 'desktop-oauth-client-v1' });
      reopened.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
