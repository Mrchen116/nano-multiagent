import { registerActiveUser } from './helpers/team-fixture.js';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { expect, it, describe } from 'vitest';
import { resolveAuthConfig } from '../src/auth-config.js';
import { openDatabase } from '../src/db.js';
import type { MailMessage } from '../src/mailer.js';
import { createServer } from '../src/server.js';

const execFileAsync = promisify(execFile);

function extractSixDigitCode(text: string): string {
  const match = /\b(\d{6})\b/.exec(text);
  if (!match) throw new Error(`no 6-digit code in mail: ${text}`);
  return match[1]!;
}

async function withServer(
  options: {
    mode?: 'open' | 'invite' | 'closed';
    emailEnabled?: boolean;
    withDist?: boolean;
  } = {},
  run: (ctx: {
    app: Awaited<ReturnType<typeof createServer>>;
    origin: string;
    dbPath: string;
    mails: MailMessage[];
  }) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), 'nano-auth-p1-'));
  const dbPath = join(dir, 'im.sqlite3');
  const origin = 'https://im.example.test';
  const mails: MailMessage[] = [];
  let frontendDistDir: string | undefined;
  if (options.withDist) {
    frontendDistDir = join(dir, 'dist');
    await mkdir(frontendDistDir, { recursive: true });
    await writeFile(join(frontendDistDir, 'index.html'), '<!doctype html><html><body><div id="root"></div></body></html>');
  }
  const app = await createServer({
    dbPath,
    publicUrl: origin,
    jwtSecret: 'test-secret-with-at-least-thirty-two-characters',
    frontendDistDir,
    authConfig: {
      registrationMode: options.mode ?? 'open',
      mailerProvider: 'none',
      oauth: {},
    },
    mailer: options.emailEnabled === false ? null : {
      async send(msg) {
        mails.push(msg);
      },
    },
  });
  app.im.db.prepare('UPDATE team_settings SET public_application_enabled=?').run(Number((options.mode ?? 'open') === 'open'));
  try {
    await run({ app, origin, dbPath, mails });
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
}

describe('auth phase 1: config, migration, email verification, invites, recovery & password change', () => {
  it('validates partial env configs loudly and upgrades pre-auth-phase1 SQLite DBs cleanly', async () => {
    expect(() => resolveAuthConfig({ IM_MAILER_PROVIDER: 'resend' })).toThrow(/IM_MAIL_FROM|RESEND_API_KEY/);
    expect(() => resolveAuthConfig({ IM_OAUTH_GOOGLE_CLIENT_ID: 'only-id' })).toThrow(/Google OAuth/);

    const dir = await mkdtemp(join(tmpdir(), 'nano-legacy-db-'));
    const dbPath = join(dir, 'legacy.sqlite3');
    try {
      const legacy = new DatabaseSync(dbPath);
      legacy.exec(`CREATE TABLE users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        default_entry_node_id TEXT,
        password_hash TEXT,
        locale TEXT NOT NULL DEFAULT 'en',
        timezone TEXT,
        created_at TEXT NOT NULL,
        personal_space_enabled INTEGER NOT NULL DEFAULT 1,
        membership_status TEXT NOT NULL DEFAULT 'none',
        is_company_admin INTEGER NOT NULL DEFAULT 0,
        auth_epoch INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO users(id,username,display_name,owner_id,password_hash,locale,created_at,personal_space_enabled,membership_status)
      VALUES('u_old001','legacy_alice','Legacy Alice','u_old001','$2b$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxaT4eLQiYxL6vO9eCzH8K9vAWe','zh','2026-01-01T00:00:00Z',1,'active');`);
      legacy.close();

      // Upgrading must NOT fail with "no such column: email" before ALTER TABLE runs.
      const upgraded = openDatabase(dbPath);
      const cols = (upgraded.prepare('PRAGMA table_info(users)').all() as { name: string }[]).map(c => c.name);
      expect(cols).toContain('email');
      expect(cols).toContain('email_verified_at');
      const idx = upgraded.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='users_email_unique'").get();
      expect(idx).toBeTruthy();
      upgraded.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('serves capabilities and SPA fallback routes without 404 in dist mode', async () => {
    await withServer({ mode: 'open', emailEnabled: true, withDist: true }, async ({ app }) => {
      const cfg = await app.inject({ method: 'GET', url: '/im/v1/auth/config' });
      expect(cfg.statusCode).toBe(200);
      expect(cfg.json()).toEqual({
        registration_mode: 'open',
        email_enabled: true,
        email_verification_required: true,
        password_reset_mode: 'email',
        oauth_providers: [],
        setup_required: true,
        desktop_oauth_supported: true,
        node_secret_policy: "compatible",
        solo_mode: false,
        team_name: 'Crewden',
        team_welcome_note: null,
        public_application_enabled: true,
        admission_mode: 'approval_required',
        open_join_capacity_reached: false,
      });
      for (const route of ['/setup', '/forgot-password', '/reset-password', '/auth/oauth/complete']) {
        const res = await app.inject({ method: 'GET', url: route });
        expect(res.statusCode, route).toBe(200);
        expect(res.headers['content-type']).toMatch(/text\/html/);
      }
    });
  });

  it('verifies email 6-digit code on register, supports >64-char email login without sending mail, and rotates sessions on password reset & change', async () => {
    await withServer({ mode: 'open', emailEnabled: true }, async ({ app, origin, mails }) => {
      const longEmail = `${'a'.repeat(55)}.${'b'.repeat(20)}@example.com`; // 88 chars > 64
      const send1 = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/email-code/send',
        payload: { purpose: 'register', email: longEmail.toUpperCase(), locale: 'zh' },
      });
      expect(send1.statusCode).toBe(200);
      expect(mails).toHaveLength(1);
      const code1 = extractSixDigitCode(mails[0]!.text);

      // Wrong code fails without creating user
      const badReg = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/register',
        payload: { email: longEmail, email_code: '000000', password: 'password123', locale: 'zh' },
      });
      expect(badReg.statusCode).toBe(400);

      // Valid code registers with optional display_name and auto-generated username
      const reg = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/register',
        payload: { email: longEmail, email_code: code1, password: 'password123', locale: 'zh' },
      });
      expect(reg.statusCode).toBe(201);
      const regBody = reg.json();
      app.im.db.prepare("UPDATE users SET membership_status='active' WHERE id=?").run(regBody.user.id);
      expect(regBody.user.email).toBe(longEmail);
      expect(regBody.user.email_verified).toBe(true);
      expect(regBody.user.has_password).toBe(true);

      // Login by >64-char email works and sends zero mail
      const mailCountBeforeLogin = mails.length;
      const loginRes = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/login',
        headers: { 'x-im-session': 'browser', origin },
        payload: { identifier: longEmail, password: 'password123' },
      });
      expect(loginRes.statusCode).toBe(200);
      expect(mails.length).toBe(mailCountBeforeLogin);
      const browserCookie = String(loginRes.headers['set-cookie']).split(';')[0]!;
      const browserAccess = loginRes.json().access_token as string;

      // Change password in browser mode: succeeds (passes onSend!), updates cookie, invalidates old program token
      const changeRes = await app.inject({
        method: 'POST',
        url: '/im/v1/me/password',
        headers: {
          authorization: `Bearer ${browserAccess}`,
          'x-im-session': 'browser',
          origin,
          cookie: browserCookie,
        },
        payload: { current_password: 'password123', new_password: 'newpassword456' },
      });
      expect(changeRes.statusCode).toBe(200);
      const nextAccess = changeRes.json().access_token as string;
      expect(nextAccess).not.toBe(browserAccess);
      expect(changeRes.headers['set-cookie']).toMatch(/HttpOnly; SameSite=Strict/i);

      // New browser token works, old program token is revoked
      expect((await app.inject({ method: 'GET', url: '/im/v1/auth/me', headers: { authorization: `Bearer ${nextAccess}` } })).statusCode).toBe(200);
      expect((await app.inject({ method: 'GET', url: '/im/v1/auth/me', headers: { authorization: `Bearer ${regBody.access_token}` } })).statusCode).toBe(401);

      // Forgot password: unknown email returns neutral 200 without sending mail
      const unknownReset = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/email-code/send',
        payload: { purpose: 'password_reset', email: 'nobody@example.com', locale: 'en' },
      });
      expect(unknownReset.statusCode).toBe(200);
      expect(mails.length).toBe(mailCountBeforeLogin);

      // Real email receives reset code; confirm resets password, invalidates nextAccess, and sends security notice
      const knownReset = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/email-code/send',
        payload: { purpose: 'password_reset', email: longEmail, locale: 'en' },
      });
      expect(knownReset.statusCode).toBe(200);
      const resetCode = extractSixDigitCode(mails.at(-1)!.text);
      const confirmReset = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/password-reset/confirm',
        payload: { email: longEmail, code: resetCode, new_password: 'resetpassword789' },
      });
      expect(confirmReset.statusCode).toBe(200);
      expect((await app.inject({ method: 'GET', url: '/im/v1/auth/me', headers: { authorization: `Bearer ${nextAccess}` } })).statusCode).toBe(401);
      // Security notice follows the account's saved locale ('zh')
      await new Promise(r => setTimeout(r, 20));
      expect(mails.at(-1)!.subject).toContain('密码已重置');

      const relogin = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/login',
        payload: { username: regBody.user.username, password: 'resetpassword789' },
      });
      expect(relogin.statusCode).toBe(200);

      // 5 wrong verification attempts must persist and lock out the code even on a subsequent correct code
      const lockSend = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/email-code/send',
        payload: { purpose: 'register', email: 'lockout@example.com', locale: 'en' },
      });
      expect(lockSend.statusCode).toBe(200);
      const validCode = extractSixDigitCode(mails.at(-1)!.text);
      const wrongCode = validCode === '000000' ? '111111' : '000000';
      for (let i = 0; i < 5; i += 1) {
        await expect(
          app.im.identity.registerAccount({
            email: 'lockout@example.com',
            emailCode: wrongCode,
            password: 'password123',
            registrationMode: 'open',
            emailVerificationRequired: true,
          }),
        ).rejects.toMatchObject({ statusCode: 400 });
      }
      await expect(
        app.im.identity.registerAccount({
          email: 'lockout@example.com',
          emailCode: validCode,
          password: 'password123',
          registrationMode: 'open',
          emailVerificationRequired: true,
        }),
      ).rejects.toMatchObject({ statusCode: 400 });
    });
  }, 30_000);

  it('enforces invite-only and closed registration modes, atomic invite consumption, and admin/CLI reset link boundaries', async () => {
    await withServer({ mode: 'invite', emailEnabled: true }, async ({ app, dbPath, mails }) => {
      // Seed admin + company member + pure personal user
      const adminPair = await registerActiveUser(app.im.identity, 'root_admin', 'adminpass123', 'Root Admin');
      app.im.identity.initializeCompany(adminPair.user.id);
      const memberPair = await registerActiveUser(app.im.identity, 'team_bob', 'memberpass123', 'Team Bob');
      app.im.identity.run("UPDATE users SET membership_status='active' WHERE id=?", memberPair.user.id);
      const personalPair = await registerActiveUser(app.im.identity, 'solo_carol', 'personalpass123', 'Solo Carol');
      app.im.identity.run("UPDATE users SET membership_status='rejected' WHERE id=?",personalPair.user.id);

      // Sending register email code without valid invite code is rejected before sending mail
      const noInviteSend = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/email-code/send',
        payload: { purpose: 'register', email: 'newuser@example.com' },
      });
      expect(noInviteSend.statusCode).toBe(403);
      expect(mails).toHaveLength(0);

      // Admin creates a single-use invite code
      const createInv = await app.inject({
        method: 'POST',
        url: '/im/v1/company/invites',
        headers: { authorization: `Bearer ${adminPair.access_token}` },
        payload: { note: 'Beta invite', max_uses: 1, expires_in_hours: 24 },
      });
      expect(createInv.statusCode).toBe(201);
      const invite = createInv.json();
      expect(invite.status).toBe('active');

      // Sending register code with valid invite succeeds without consuming it
      const withInviteSend = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/email-code/send',
        payload: { purpose: 'register', email: 'newuser@example.com', invite_code: invite.code },
      });
      expect(withInviteSend.statusCode).toBe(200);
      const regCode = extractSixDigitCode(mails[0]!.text);

      // Register consumes the single-use invite atomically
      const regOk = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/register',
        payload: { email: 'newuser@example.com', email_code: regCode, invite_code: invite.code, password: 'password123' },
      });
      expect(regOk.statusCode).toBe(201);

      // Invite is now exhausted and blocks further sends
      const secondSend = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/email-code/send',
        payload: { purpose: 'register', email: 'another@example.com', invite_code: invite.code },
      });
      expect(secondSend.statusCode).toBe(403);

      // Admin cannot generate reset link for pure personal user (membership_status='none')
      const forbiddenPersonal = await app.inject({
        method: 'POST',
        url: `/im/v1/company/members/${personalPair.user.id}/password-reset-link`,
        headers: { authorization: `Bearer ${adminPair.access_token}` },
        payload: {},
      });
      expect(forbiddenPersonal.statusCode).toBe(404);

      // Admin CAN generate one-time reset link for active company member
      const resetLinkRes = await app.inject({
        method: 'POST',
        url: `/im/v1/company/members/${memberPair.user.id}/password-reset-link`,
        headers: { authorization: `Bearer ${adminPair.access_token}` },
        payload: {},
      });
      expect(resetLinkRes.statusCode).toBe(200);
      const resetUrl = resetLinkRes.json().reset_url as string;
      const rawToken = resetUrl.split('#token=')[1]!;

      const inspectRes = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/password-reset/link/inspect',
        payload: { token: rawToken },
      });
      expect(inspectRes.statusCode).toBe(200);
      expect(inspectRes.json().username).toBe('team_bob');

      const confirmLink = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/password-reset/link/confirm',
        payload: { token: rawToken, new_password: 'bobnewpassword123' },
      });
      expect(confirmLink.statusCode).toBe(200);

      // Reusing same link fails with 410 and old session is revoked
      expect((await app.inject({ method: 'POST', url: '/im/v1/auth/password-reset/link/inspect', payload: { token: rawToken } })).statusCode).toBe(410);
      expect((await app.inject({ method: 'GET', url: '/im/v1/auth/me', headers: { authorization: `Bearer ${memberPair.access_token}` } })).statusCode).toBe(401);

      // Host CLI create-reset-link works for any human user (including solo personal user)
      const { stdout } = await execFileAsync(
        process.execPath,
        [join(process.cwd(), 'apps/im-server/lib/main.js'), 'create-reset-link', '--db', dbPath, '--username', 'solo_carol', '--public-url', 'https://im.example.test'],
        { env: { ...process.env, IM_JWT_SECRET: 'test-secret-with-at-least-thirty-two-characters' } },
      );
      expect(stdout).toContain('/reset-password#token=');
      const cliToken = stdout.split('#token=')[1]!.trim();
      expect((await app.inject({ method: 'POST', url: '/im/v1/auth/password-reset/link/inspect', payload: { token: cliToken } })).statusCode).toBe(200);
    });
  });

  it('rejects email-code send when email is disabled or registration is closed', async () => {
    await withServer({ mode: 'closed', emailEnabled: true }, async ({ app, mails }) => {
      const res = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/email-code/send',
        payload: { purpose: 'register', email: 'closed@example.com' },
      });
      expect(res.statusCode).toBe(403);
      expect(mails).toHaveLength(0);
    });

    await withServer({ mode: 'open', emailEnabled: false }, async ({ app }) => {
      expect((await app.inject({ method: 'GET', url: '/im/v1/auth/config' })).json().password_reset_mode).toBe('admin');
      const res = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/email-code/send',
        payload: { purpose: 'password_reset', email: 'nomail@example.com' },
      });
      expect(res.statusCode).toBe(403);
    });
  });
});
