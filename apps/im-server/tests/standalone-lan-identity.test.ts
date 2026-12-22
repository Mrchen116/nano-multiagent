import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from '../src/server.js';

describe('Standalone LAN IM persistent identity and session binding', () => {
  const dirs: string[] = [];
  const makeDir = () => {
    const dir = mkdtempSync(join(tmpdir(), 'im-standalone-lan-'));
    dirs.push(dir);
    return dir;
  };

  afterEach(() => {
    while (dirs.length) {
      rmSync(dirs.pop()!, { recursive: true, force: true });
    }
  });

  it('persists lan_im_id across restarts and LAN IP changes and includes it on setup, login, register, and refresh', async () => {
    const dbPath = join(makeDir(), 'standalone.sqlite3');
    const firstHost = '192.168.10.20:8011';
    const nextHost = '10.20.30.40:8011';
    let savedId: string | undefined;

    const app1 = await createServer({ dbPath, publicUrl: `http://${firstHost}` });
    try {
      const idRes = await app1.inject({ method: 'GET', url: '/im/v1/lan/identity', headers: { host: firstHost } });
      expect(idRes.statusCode).toBe(200);
      expect(idRes.headers['cache-control']).toBe('no-store');
      savedId = idRes.json().lan_im_id;
      expect(savedId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

      // Setup returns lan_im_id on RFC1918 host.
      const setup = await app1.inject({
        method: 'POST',
        url: '/im/v1/auth/setup',
        headers: { host: firstHost, 'content-type': 'application/json' },
        payload: { team_name: 'LAN Team', username: 'admin', password: 'Password123!', display_name: 'Admin' },
      });
      expect(setup.statusCode).toBe(201);
      expect(setup.json().lan_im_id).toBe(savedId);

      // Login returns lan_im_id.
      const login = await app1.inject({
        method: 'POST',
        url: '/im/v1/auth/login',
        headers: { host: firstHost, 'content-type': 'application/json' },
        payload: { username: 'admin', password: 'Password123!' },
      });
      expect(login.statusCode).toBe(200);
      expect(login.json().lan_im_id).toBe(savedId);

      // Refresh returns lan_im_id for opportunistic legacy backfill.
      const refresh = await app1.inject({
        method: 'POST',
        url: '/im/v1/auth/refresh',
        headers: { host: firstHost, 'content-type': 'application/json' },
        payload: { refresh_token: login.json().refresh_token },
      });
      expect(refresh.statusCode).toBe(200);
      expect(refresh.json().lan_im_id).toBe(savedId);

      // Enable public registration so register path is exercised end-to-end.
      const openTeam = await app1.inject({
        method: 'PUT',
        url: '/im/v1/team/settings',
        headers: {
          host: firstHost,
          authorization: `Bearer ${setup.json().access_token}`,
          'content-type': 'application/json',
        },
        payload: { public_application_enabled: true },
      });
      expect(openTeam.statusCode).toBe(200);

      // Register returns lan_im_id.
      const register = await app1.inject({
        method: 'POST',
        url: '/im/v1/auth/register',
        headers: { host: firstHost, 'content-type': 'application/json' },
        payload: { username: 'alice', password: 'Password123!', display_name: 'Alice' },
      });
      expect(register.statusCode).toBe(201);
      expect(register.json().lan_im_id).toBe(savedId);

      // Non-RFC1918 and malformed hosts never expose lan_im_id.
      for (const badHost of ['127.0.0.1:8011', 'localhost:8011', '8.8.8.8:8011', 'team.local:8011', '192.168.10.20:08011', '192.168.10.20:0']) {
        const bad = await app1.inject({ method: 'GET', url: '/im/v1/lan/identity', headers: { host: badHost } });
        expect(bad.statusCode, badHost).toBe(404);
      }
      // Use a distinct account to avoid colliding with the 1-req/s per-account login rate limit.
      const loopbackLogin = await app1.inject({
        method: 'POST',
        url: '/im/v1/auth/login',
        headers: { host: '127.0.0.1:8011', 'content-type': 'application/json' },
        payload: { username: 'alice', password: 'Password123!' },
      });
      expect(loopbackLogin.statusCode).toBe(200);
      expect(loopbackLogin.json().lan_im_id).toBeUndefined();
    } finally {
      await app1.close();
    }

    // Restart with the same DB on a new RFC1918 IP: lan_im_id remains identical.
    const app2 = await createServer({ dbPath, publicUrl: `http://${firstHost}` });
    try {
      const moved = await app2.inject({ method: 'GET', url: '/im/v1/lan/identity', headers: { host: nextHost } });
      expect(moved.statusCode).toBe(200);
      expect(moved.json()).toEqual({ lan_im_id: savedId });
    } finally {
      await app2.close();
    }
  });

  it('never exposes lan_im_id on HTTPS or public-mode IM servers or behind HTTPS proxies', async () => {
    const dir = makeDir();
    const httpsApp = await createServer({
      dbPath: join(dir, 'https.sqlite3'),
      publicUrl: 'https://im.example.com',
    });
    try {
      const res = await httpsApp.inject({
        method: 'GET',
        url: '/im/v1/lan/identity',
        headers: { host: '192.168.10.20:8011' },
      });
      expect(res.statusCode).toBe(404);
    } finally {
      await httpsApp.close();
    }

    const httpApp = await createServer({
      dbPath: join(dir, 'proxied.sqlite3'),
      publicUrl: 'http://192.168.10.20:8011',
    });
    try {
      for (const headers of [
        { host: '192.168.10.20:8011', 'x-forwarded-proto': 'https' },
        { host: '192.168.10.20:8011', 'x-forwarded-proto': 'https, http' },
        { host: '192.168.10.20:8011', forwarded: 'for=10.0.0.1;proto=https' },
        { host: '192.168.10.20:8011', forwarded: 'for=10.0.0.1;proto="HTTPS", for=10.0.0.2;proto=http' },
      ]) {
        const forwardedHttps = await httpApp.inject({
          method: 'GET',
          url: '/im/v1/lan/identity',
          headers,
        });
        expect(forwardedHttps.statusCode, JSON.stringify(headers)).toBe(404);
      }
    } finally {
      await httpApp.close();
    }

    const prevPublic = process.env.IM_PUBLIC_MODE;
    const prevSecret = process.env.IM_JWT_SECRET;
    process.env.IM_PUBLIC_MODE = '1';
    process.env.IM_JWT_SECRET = 'a'.repeat(40);
    try {
      const pubApp = await createServer({
        dbPath: join(dir, 'public.sqlite3'),
        publicUrl: 'http://192.168.10.20:8011',
      });
      try {
        const res = await pubApp.inject({
          method: 'GET',
          url: '/im/v1/lan/identity',
          headers: { host: '192.168.10.20:8011' },
        });
        expect(res.statusCode).toBe(404);
      } finally {
        await pubApp.close();
      }
    } finally {
      if (prevPublic === undefined) delete process.env.IM_PUBLIC_MODE;
      else process.env.IM_PUBLIC_MODE = prevPublic;
      if (prevSecret === undefined) delete process.env.IM_JWT_SECRET;
      else process.env.IM_JWT_SECRET = prevSecret;
    }
  });
});
