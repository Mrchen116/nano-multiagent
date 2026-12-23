import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { expectPrivateFile } from './helpers/private-file.js';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { ImContext } from '../src/context.js';
import { allowedBrowserOrigins, createServer, resolveSecret } from '../src/server.js';
import { temporaryDirectory } from './server-fixture.js';

const savedEnv = {
  IM_JWT_SECRET: process.env.IM_JWT_SECRET,
  IM_PUBLIC_MODE: process.env.IM_PUBLIC_MODE,
  IM_BROWSER_ORIGINS: process.env.IM_BROWSER_ORIGINS,
};

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('resolveSecret auto-persistence and security boundaries', () => {
  it('persists an auto-generated secret beside file-backed SQLite and preserves sessions across restarts', async () => {
    delete process.env.IM_JWT_SECRET;
    delete process.env.IM_PUBLIC_MODE;
    const dir = temporaryDirectory('im-secret-persist-');
    const dbPath = join(dir, 'im_service.sqlite3');

    const app1 = (await createServer({ dbPath, publicUrl: 'http://localhost:8011' })) as FastifyInstance & {
      im: ImContext;
    };
    const secretFile = join(dir, '.im_jwt_secret');
    expect(existsSync(secretFile)).toBe(true);
    const persisted = readFileSync(secretFile, 'utf8').trim();
    expect(persisted.length).toBeGreaterThanOrEqual(32);

    const setupRes = await app1.inject({
      method: 'POST',
      url: '/im/v1/auth/setup',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:8011',
        'x-im-session': 'browser',
      },
      payload: { username: 'admin', password: 'strong-password-123', display_name: 'Admin' },
    });
    expect(setupRes.statusCode).toBe(201);
    const cookieHeader = String(setupRes.headers['set-cookie']).split(';')[0]!;
    await app1.close();
    expectPrivateFile(secretFile);

    // Restart with the same data directory and still no IM_JWT_SECRET env var.
    const app2 = (await createServer({ dbPath, publicUrl: 'http://localhost:8011' })) as FastifyInstance & {
      im: ImContext;
    };
    try {
      expect(app2.im.jwtSecret).toBe(persisted);
      const refreshRes = await app2.inject({
        method: 'POST',
        url: '/im/v1/auth/refresh',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:8011',
          'x-im-session': 'browser',
          cookie: cookieHeader,
        },
        payload: {},
      });
      expect(refreshRes.statusCode).toBe(200);
      expect(refreshRes.json().user.username).toBe('admin');
      expect(refreshRes.json().user.is_company_admin).toBe(true);
    } finally {
      await app2.close();
    }
  });

  it.runIf(process.platform === 'win32')('isolates new secrets from inherited access and leaves existing files alone', () => {
    delete process.env.IM_JWT_SECRET;
    delete process.env.IM_PUBLIC_MODE;
    const dir = temporaryDirectory('im 密钥 ');
    const db = join(dir, 'im.db');
    const secret = join(dir, '.im_jwt_secret');
    // Give local Guests read access to child files only, within this disposable fixture.
    execFileSync('icacls.exe', [dir, '/grant', '*S-1-5-32-546:(OI)(IO)R']);
    const inheritedGuests = (path: string) => execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command', `
        $ErrorActionPreference = 'Stop'
        $acl = [IO.File]::GetAccessControl($env:IM_TEST_CONTROL)
        $acl.GetAccessRules($false, $true, [Security.Principal.SecurityIdentifier]) |
          Where-Object { $_.IdentityReference.Value -eq 'S-1-5-32-546' -and $_.AccessControlType -eq 'Allow' } |
          ForEach-Object { 'inherited' }
      `,
    ], { encoding: 'utf8', env: { ...process.env, IM_TEST_CONTROL: path } }).trim();
    const control = join(dir, 'control');
    writeFileSync(control, 'control');
    expect(inheritedGuests(control)).toContain('inherited');
    expect(resolveSecret(db)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expectPrivateFile(secret);

    const existing = join(dir, 'existing');
    mkdirSync(existing);
    const existingPath = join(existing, '.im_jwt_secret');
    const fixture = 'synthetic-existing-secret-for-test-only';
    writeFileSync(existingPath, fixture);
    expect(resolveSecret(join(existing, 'im.db'))).toBe(fixture);
    expect(readFileSync(existingPath, 'utf8')).toBe(fixture);
    expect(inheritedGuests(existingPath)).toContain('inherited');
  });

  it('keeps explicit env precedence, public-mode enforcement, :memory: isolation, and corrupted secret failure', () => {
    const dir = temporaryDirectory('im-secret-rules-');
    const dbPath = join(dir, 'im.sqlite3');

    delete process.env.IM_JWT_SECRET;
    process.env.IM_PUBLIC_MODE = '1';
    expect(() => resolveSecret(dbPath)).toThrow(/public mode requires IM_JWT_SECRET/);

    process.env.IM_JWT_SECRET = 'explicit-secret-that-is-at-least-32-chars-long';
    expect(resolveSecret(dbPath)).toBe('explicit-secret-that-is-at-least-32-chars-long');
    expect(existsSync(join(dir, '.im_jwt_secret'))).toBe(false);

    delete process.env.IM_PUBLIC_MODE;
    delete process.env.IM_JWT_SECRET;
    const memSecret = resolveSecret(':memory:');
    expect(memSecret.length).toBeGreaterThanOrEqual(32);

    // Corrupted / empty secret file must fail loudly.
    writeFileSync(join(dir, '.im_jwt_secret'), 'too-short\n', 'utf8');
    expect(() => resolveSecret(dbPath)).toThrow(/empty or shorter than 32 characters/);

    // Unwritable data directory must fail loudly.
    const readonlyDir = join(dir, 'readonly');
    mkdirSync(readonlyDir, { mode: 0o500 });
    // Deny adding files on the temporary directory only. The Windows read-only flag does not do this.
    if (process.platform === 'win32') {
      const account = execFileSync('whoami.exe', {encoding:'utf8'}).trim();
      execFileSync('icacls.exe', [readonlyDir, '/deny', account + ':(WD)']);
    }
    try {
      expect(() => resolveSecret(join(readonlyDir, 'im.sqlite3'))).toThrow(/unable to persist IM JWT secret/);
    } finally {
      if (process.platform !== 'win32') chmodSync(readonlyDir, 0o700);
    }
  });
});

describe('allowedBrowserOrigins loopback twin parity across HTTP, CSP, and WebSockets', () => {
  it('pairs localhost, 127.0.0.1, and [::1] on the same port while blocking cross-port and foreign origins', async () => {
    expect(allowedBrowserOrigins('http://localhost:8011', '')).toEqual([
      'http://localhost:8011',
      'http://127.0.0.1:8011',
      'http://[::1]:8011',
    ]);
    expect(allowedBrowserOrigins('http://127.0.0.1:9000', '')).toEqual([
      'http://127.0.0.1:9000',
      'http://localhost:9000',
      'http://[::1]:9000',
    ]);
    expect(allowedBrowserOrigins('http://[::1]:7000', '')).toEqual([
      'http://[::1]:7000',
      'http://localhost:7000',
      'http://127.0.0.1:7000',
    ]);
    expect(allowedBrowserOrigins('https://im.example.com', '')).toEqual(['https://im.example.com']);

    const dir = temporaryDirectory('im-loopback-ws-');
    const distDir = join(dir, 'dist');
    mkdirSync(distDir, { recursive: true });
    writeFileSync(join(distDir, 'index.html'), '<!doctype html><html><body><div id="root"></div></body></html>');

    const app = (await createServer({
      dbPath: join(dir, 'im.sqlite3'),
      publicUrl: 'http://localhost:8011',
      jwtSecret: 'loopback-origin-parity-secret-32-chars',
      frontendDistDir: distDir,
    })) as FastifyInstance & { im: ImContext };

    try {
      const htmlRes = await app.inject({ method: 'GET', url: '/setup' });
      expect(htmlRes.statusCode).toBe(200);
      const rootRedirect = await app.inject({ method: 'GET', url: '/' });
      expect(rootRedirect.statusCode).toBe(302);
      expect(rootRedirect.headers.location).toBe('/setup');
      const csp = String(htmlRes.headers['content-security-policy'] ?? '');
      expect(csp).toContain('ws://localhost:8011');
      expect(csp).toContain('ws://127.0.0.1:8011');
      expect(csp).toContain('ws://[::1]:8011');

      const badOriginRes = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/setup',
        headers: {
          'content-type': 'application/json',
          origin: 'http://127.0.0.1:9999',
          'x-im-session': 'browser',
        },
        payload: { username: 'root', password: 'strong-password-123' },
      });
      expect(badOriginRes.statusCode).toBe(403);

      const twinSetupRes = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/setup',
        headers: {
          'content-type': 'application/json',
          origin: 'http://127.0.0.1:8011',
          'x-im-session': 'browser',
        },
        payload: { username: 'root', password: 'strong-password-123' },
      });
      expect(twinSetupRes.statusCode).toBe(201);
      expect(twinSetupRes.headers['access-control-allow-origin']).toBe('http://127.0.0.1:8011');
      const token = twinSetupRes.json().access_token as string;

      const address = await app.listen({ host: '127.0.0.1', port: 0 });
      const actualPort = new URL(address).port;
      const ticketRes = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/ws-ticket',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        payload: {},
      });
      expect(ticketRes.statusCode).toBe(200);
      const ticket = ticketRes.json().ticket as string;

      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${actualPort}/im/ws/user?ticket=${encodeURIComponent(ticket)}`, {
          headers: { origin: 'http://127.0.0.1:8011' },
        });
        ws.once('open', () => {
          ws.close();
          resolve();
        });
        ws.once('close', code => {
          if (code === 1008) reject(new Error('loopback twin WS origin was rejected with 1008'));
        });
        ws.once('error', reject);
      });

      const foreignStatus = await new Promise<number>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${actualPort}/im/ws/user?ticket=ignored`, {
          headers: { origin: 'https://evil.example' },
        });
        ws.once('open', () => {
          ws.terminate();
          reject(new Error('foreign WS origin should be rejected before HTTP 101 upgrade'));
        });
        ws.once('unexpected-response', (_req, res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        ws.once('error', err => {
          if (!String(err.message).includes('Unexpected server response')) reject(err);
        });
      });
      expect(foreignStatus).toBe(403);

      const trajForeignClose = await new Promise<number>(resolve => {
        const ws = new WebSocket(
          `ws://127.0.0.1:${actualPort}/im/ws/agent-trajectory?ticket=bad&agent_id=a1&session_id=s1`,
          { headers: { origin: 'https://evil.example' } },
        );
        ws.once('close', code => resolve(code));
      });
      expect(trajForeignClose).toBe(1008);
    } finally {
      await app.close();
    }
  });
});

describe('initial admin setup lifecycle and concurrency', () => {
  it('allows one-time setup even in closed registration mode, rejects invalid input, handles concurrency, and locks permanently', async () => {
    const dir = temporaryDirectory('im-setup-flow-');
    const app = (await createServer({
      dbPath: join(dir, 'im.sqlite3'),
      publicUrl: 'http://localhost:8011',
      jwtSecret: 'setup-flow-test-secret-32-chars-min',
      authConfig: { registrationMode: 'closed' },
    })) as FastifyInstance & { im: ImContext };

    try {
      const cfgBefore = await app.inject({ method: 'GET', url: '/im/v1/auth/config' });
      expect(cfgBefore.statusCode).toBe(200);
      expect(cfgBefore.json().setup_required).toBe(true);
      expect(cfgBefore.json().registration_mode).toBe('invite');

      const reservedRes = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/setup',
        headers: { 'content-type': 'application/json' },
        payload: { username: 'agent:ops', password: 'strong-password-123' },
      });
      expect(reservedRes.statusCode).toBe(422);
      expect(reservedRes.json().detail).toBe('username uses a reserved runtime identity');

      const shortPwRes = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/setup',
        headers: { 'content-type': 'application/json' },
        payload: { username: 'admin', password: 'short' },
      });
      expect(shortPwRes.statusCode).toBe(422);
      expect(shortPwRes.json().detail).toBe('password must be at least 8 characters');

      const [r1, r2] = await Promise.all([
        app.inject({
          method: 'POST',
          url: '/im/v1/auth/setup',
          headers: { 'content-type': 'application/json' },
          payload: { username: 'founder1', password: 'strong-password-123', display_name: 'Founder One' },
        }),
        app.inject({
          method: 'POST',
          url: '/im/v1/auth/setup',
          headers: { 'content-type': 'application/json' },
          payload: { username: 'founder2', password: 'strong-password-123', display_name: 'Founder Two' },
        }),
      ]);
      const statuses = [r1.statusCode, r2.statusCode].sort((a, b) => a - b);
      expect(statuses).toEqual([201, 409]);
      const winner = r1.statusCode === 201 ? r1 : r2;
      const loser = r1.statusCode === 409 ? r1 : r2;
      expect(winner.json().user.is_company_admin).toBe(true);
      expect(winner.json().user.membership_status).toBe('active');
      expect(loser.json().detail).toEqual({
        code: 'setup_already_completed',
        message: 'initial setup already completed',
      });

      const cfgAfter = await app.inject({ method: 'GET', url: '/im/v1/auth/config' });
      expect(cfgAfter.statusCode).toBe(200);
      expect(cfgAfter.json().setup_required).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('does not trigger setup on instances with existing human users or CLI init-admin', async () => {
    const dir = temporaryDirectory('im-setup-existing-');
    const app = (await createServer({
      dbPath: join(dir, 'im.sqlite3'),
      publicUrl: 'http://localhost:8011',
      jwtSecret: 'existing-users-test-secret-32-chars',
    })) as FastifyInstance & { im: ImContext };

    try {
      app.im.db.exec('UPDATE team_settings SET public_application_enabled=1');
      await app.im.identity.register('alice', 'strong-password-123', 'Alice');
      const cfg = await app.inject({ method: 'GET', url: '/im/v1/auth/config' });
      expect(cfg.json().setup_required).toBe(false);

      const setupRes = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/setup',
        headers: { 'content-type': 'application/json' },
        payload: { username: 'attacker', password: 'strong-password-123' },
      });
      expect(setupRes.statusCode).toBe(409);
      expect(setupRes.json().detail.code).toBe('setup_already_completed');

      // Source IP rate-limit bucket protects /im/v1/auth/setup from repeated brute-force / bcrypt DoS.
      let limitedStatus = 0;
      for (let i = 0; i < 12; i += 1) {
        const res = await app.inject({
          method: 'POST',
          url: '/im/v1/auth/setup',
          headers: { 'content-type': 'application/json' },
          payload: { username: 'attacker', password: 'strong-password-123' },
        });
        if (res.statusCode === 429) {
          limitedStatus = 429;
          break;
        }
      }
      expect(limitedStatus).toBe(429);
    } finally {
      await app.close();
    }
  });
});
