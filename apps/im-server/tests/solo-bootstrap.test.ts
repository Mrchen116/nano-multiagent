import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from '../src/server.js';

const VALID_SECRET = 'a1b2c3d4'.repeat(8); // 64 hex chars

describe('IM Solo mode and POST /im/v1/auth/solo-bootstrap', () => {
  const dirs: string[] = [];
  const makeDir = () => {
    const dir = mkdtempSync(join(tmpdir(), 'im-solo-test-'));
    dirs.push(dir);
    return dir;
  };

  afterEach(() => {
    while (dirs.length) {
      rmSync(dirs.pop()!, { recursive: true, force: true });
    }
  });

  it('keeps /im/v1/auth/solo-bootstrap physically unmounted (404) when soloMode is disabled', async () => {
    const dir = makeDir();
    const app = await createServer({
      dbPath: join(dir, 'im.sqlite3'),
      publicUrl: 'http://127.0.0.1:18011',
    });
    try {
      const cfg = await app.inject({ method: 'GET', url: '/im/v1/auth/config' });
      expect(cfg.statusCode).toBe(200);
      expect(cfg.json().setup_required).toBe(true);
      expect(cfg.json().solo_mode).toBeUndefined();

      const res = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/solo-bootstrap',
        headers: {
          'content-type': 'application/json',
          'x-crewden-solo-bootstrap': VALID_SECRET,
        },
        payload: {},
      });
      expect(res.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('fails closed on startup when Solo mode lacks 64-hex secret, uses non-loopback publicUrl, or enables IM_PUBLIC_MODE=1', async () => {
    const dir = makeDir();
    await expect(
      createServer({
        dbPath: join(dir, 'short.sqlite3'),
        publicUrl: 'http://127.0.0.1:18011',
        soloMode: true,
        soloBootstrapSecret: 'abcd1234',
      }),
    ).rejects.toThrow(/at least 64 hex characters/);

    await expect(
      createServer({
        dbPath: join(dir, 'nonloop.sqlite3'),
        publicUrl: 'https://im.example.com',
        soloMode: true,
        soloBootstrapSecret: VALID_SECRET,
      }),
    ).rejects.toThrow(/loopback HTTP IM_PUBLIC_URL/);

    const prevPublic = process.env.IM_PUBLIC_MODE;
    const prevJwt = process.env.IM_JWT_SECRET;
    process.env.IM_PUBLIC_MODE = '1';
    process.env.IM_JWT_SECRET = 'x'.repeat(40);
    try {
      await expect(
        createServer({
          dbPath: join(dir, 'pub.sqlite3'),
          publicUrl: 'http://127.0.0.1:18011',
          soloMode: true,
          soloBootstrapSecret: VALID_SECRET,
        }),
      ).rejects.toThrow(/cannot be combined with IM_PUBLIC_MODE=1/);
    } finally {
      if (prevPublic === undefined) delete process.env.IM_PUBLIC_MODE;
      else process.env.IM_PUBLIC_MODE = prevPublic;
      if (prevJwt === undefined) delete process.env.IM_JWT_SECRET;
      else process.env.IM_JWT_SECRET = prevJwt;
    }
  });

  it('disables initial admin setup, validates loopback + secret, and idempotently issues program tokens without cookies', async () => {
    const dir = makeDir();
    const app = await createServer({
      dbPath: join(dir, 'solo.sqlite3'),
      publicUrl: 'http://127.0.0.1:18011',
      soloMode: true,
      soloBootstrapSecret: VALID_SECRET,
    });
    try {
      const cfg = await app.inject({ method: 'GET', url: '/im/v1/auth/config' });
      expect(cfg.statusCode).toBe(200);
      expect(cfg.json()).toMatchObject({
        registration_mode: 'closed',
        setup_required: false,
        solo_mode: true,
      });

      // POST /im/v1/auth/setup must be blocked with 409 even when zero human users exist.
      const setupAttempt = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/setup',
        headers: { 'content-type': 'application/json' },
        payload: { username: 'attacker', password: 'Password123!' },
      });
      expect(setupAttempt.statusCode).toBe(409);

      // Missing secret -> 403
      const missingSecret = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/solo-bootstrap',
        headers: { 'content-type': 'application/json' },
        payload: {},
      });
      expect(missingSecret.statusCode).toBe(403);

      // Wrong secret -> 403
      const wrongSecret = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/solo-bootstrap',
        headers: {
          'content-type': 'application/json',
          'x-crewden-solo-bootstrap': 'f'.repeat(64),
        },
        payload: {},
      });
      expect(wrongSecret.statusCode).toBe(403);

      // Non-loopback peer -> 403 even with valid secret
      const remotePeer = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/solo-bootstrap',
        remoteAddress: '192.168.1.50',
        headers: {
          'content-type': 'application/json',
          'x-crewden-solo-bootstrap': VALID_SECRET,
        },
        payload: {},
      });
      expect(remotePeer.statusCode).toBe(403);

      // Browser cookie transport header -> 403 even with valid secret
      const browserAttempt = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/solo-bootstrap',
        headers: {
          'content-type': 'application/json',
          'x-crewden-solo-bootstrap': VALID_SECRET,
          'x-im-session': 'browser',
        },
        payload: {},
      });
      expect(browserAttempt.statusCode).toBe(403);

      // First valid bootstrap creates personal-space-only local account without company_initialization
      const first = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/solo-bootstrap',
        remoteAddress: '127.0.0.1',
        headers: {
          'content-type': 'application/json',
          'x-crewden-solo-bootstrap': VALID_SECRET,
        },
        payload: { locale: 'zh-CN' },
      });
      expect(first.statusCode).toBe(200);
      expect(first.headers['set-cookie']).toBeUndefined();
      const firstBody = first.json();
      expect(firstBody.access_token).toEqual(expect.any(String));
      expect(firstBody.refresh_token).toEqual(expect.any(String));
      expect(firstBody.user).toMatchObject({
        username: 'local',
        personal_space_enabled: true,
        membership_status: 'none',
        is_company_admin: false,
      });
      expect(firstBody.user.display_name).toEqual(expect.any(String));
      expect(firstBody.user.display_name.length).toBeGreaterThan(0);
      expect(firstBody.user.display_name).not.toBe('本机用户');
      expect(firstBody.user.display_name).not.toBe('Local User');

      // Authenticated read works with the issued access token
      const me = await app.inject({
        method: 'GET',
        url: '/im/v1/auth/me',
        headers: { authorization: `Bearer ${firstBody.access_token}` },
      });
      expect(me.statusCode).toBe(200);
      expect(me.json().id).toBe(firstBody.user.id);

      // Second bootstrap with an explicit OS display_name preserves custom names, while healing legacy "本机用户" placeholders
      const second = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/solo-bootstrap',
        remoteAddress: '::1',
        headers: {
          'content-type': 'application/json',
          'x-crewden-solo-bootstrap': VALID_SECRET,
        },
        payload: { locale: 'en-US' },
      });
      expect(second.statusCode).toBe(200);
      expect(second.json().user.id).toBe(firstBody.user.id);
      expect(second.json().user.owner_id).toBe(firstBody.user.owner_id);

      // Force legacy placeholder via PATCH /im/v1/me, then verify solo-bootstrap heals it to OS display_name
      const legacyPatch = await app.inject({
        method: 'PATCH',
        url: '/im/v1/me',
        headers: {
          authorization: `Bearer ${firstBody.access_token}`,
          'content-type': 'application/json',
        },
        payload: { display_name: '本机用户', default_entry_node_id: null, locale: 'zh-CN' },
      });
      expect(legacyPatch.statusCode).toBe(200);

      const healed = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/solo-bootstrap',
        remoteAddress: '127.0.0.1',
        headers: {
          'content-type': 'application/json',
          'x-crewden-solo-bootstrap': VALID_SECRET,
        },
        payload: { locale: 'zh-CN', display_name: 'J' },
      });
      expect(healed.statusCode).toBe(200);
      expect(healed.json().user.display_name).toBe('J');

      // Once user has a real name ("J"), another OS bootstrap with a different name does NOT overwrite their chosen name
      const preserved = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/solo-bootstrap',
        remoteAddress: '127.0.0.1',
        headers: {
          'content-type': 'application/json',
          'x-crewden-solo-bootstrap': VALID_SECRET,
        },
        payload: { locale: 'zh-CN', display_name: 'OtherUser' },
      });
      expect(preserved.statusCode).toBe(200);
      expect(preserved.json().user.display_name).toBe('J');
    } finally {
      await app.close();
    }
  });

  it('refuses non-loopback --host in CLI main and exits cleanly on stdin EOF when IM_SOLO_WATCH_STDIN_EOF=1', async () => {
    const dir = makeDir();
    const tsxCli = resolve(import.meta.dirname, '../../../node_modules/tsx/dist/cli.mjs');
    const entry = resolve(import.meta.dirname, '../src/main.ts');

    // 1. Non-loopback --host 0.0.0.0 must fail closed immediately
    const badHostExit = await new Promise<{ code: number | null; stderr: string }>((done) => {
      const child = spawn(process.execPath, [tsxCli, entry, 'serve', '--host', '0.0.0.0', '--port', '0'], {
        env: {
          ...process.env,
          IM_SOLO_MODE: '1',
          IM_SOLO_BOOTSTRAP_SECRET: VALID_SECRET,
          IM_DB_PATH: join(dir, 'bad-host.sqlite3'),
          IM_OFFICIAL_RELEASE_FALLBACK: '0',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', (chunk) => {
        stderr += String(chunk);
      });
      child.on('exit', (code) => done({ code, stderr }));
    });
    expect(badHostExit.code).not.toBe(0);
    expect(badHostExit.stderr).toMatch(/refuses to listen on non-loopback host/);

    // 2. Closing parent stdin pipe exits Solo IM gracefully with code 0
    const child = spawn(process.execPath, [tsxCli, entry, 'serve', '--host', '127.0.0.1', '--port', '0'], {
      env: {
        ...process.env,
        IM_SOLO_MODE: '1',
        IM_SOLO_WATCH_STDIN_EOF: '1',
        IM_SOLO_BOOTSTRAP_SECRET: VALID_SECRET,
        IM_DB_PATH: join(dir, 'eof.sqlite3'),
        IM_OFFICIAL_RELEASE_FALLBACK: '0',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    await new Promise<void>((ready, reject) => {
      let stdout = '';
      child.stdout.on('data', (chunk) => {
        stdout += String(chunk);
        if (stdout.includes('IM listening on')) ready();
      });
      child.once('exit', (code) => reject(new Error(`Exited early with ${code}`)));
    });
    child.stdin.end();
    const exitCode = await new Promise<number | null>((done) => child.once('exit', (code) => done(code)));
    expect(exitCode).toBe(0);
  }, 20_000);
});
