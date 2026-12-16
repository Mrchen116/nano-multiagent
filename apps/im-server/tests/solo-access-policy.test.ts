import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db.js';
import { createServer } from '../src/server.js';
import { VALID_SECRET } from './helpers/solo-multidevice-harness.js';

describe('Solo migration, LAN host guard, and solo-access-policy dynamic Origin/Cookie security', () => {
  const dirs: string[] = [];
  const makeDir = () => {
    const dir = mkdtempSync(join(tmpdir(), 'im-solo-policy-'));
    dirs.push(dir);
    return dir;
  };

  afterEach(() => {
    while (dirs.length) {
      rmSync(dirs.pop()!, { recursive: true, force: true });
    }
  });

  it('publishes a stable identity only on explicitly shared LAN hosts', async () => {
    const dbPath = join(makeDir(), 'identity.sqlite3');
    const host = '192.168.1.50:18011';
    const url = '/im/v1/lan/identity';
    let saved: string | undefined;
    for (const soloAllowLan of [true, true, false]) {
      const app = await createServer({ dbPath, publicUrl: 'http://127.0.0.1:18011', soloAllowLan, soloMode:true, soloBootstrapSecret:VALID_SECRET });
      try {
        const policy = await app.inject({method:'PUT',url:'/im/v1/auth/solo-access-policy',remoteAddress:'127.0.0.1',
          headers:{'x-crewden-solo-bootstrap': VALID_SECRET}, payload:{allowed_origins:['http://' + host]}});
        expect(policy.statusCode).toBe(200);
        for (const other of ['127.0.0.1:18011','192.168.1.51:18011']) {
          expect((await app.inject({method:'GET',url,headers:{host:other}})).statusCode).not.toBe(200);
        }
        const res = await app.inject({method:'GET',url,headers:{host}});
        if (!soloAllowLan) { expect(res.statusCode).not.toBe(200); continue; }
        expect(res.statusCode).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.json()).toEqual({lan_im_id:saved ?? expect.stringMatching(/^[a-f0-9-]{36}$/)});
        saved=res.json().lan_im_id;
      } finally { await app.close(); }
    }
  });

  it('applies idempotent solo-multidevice-v1 SQLite migration and serves /pair SPA fallback', async () => {
    const dir = makeDir();
    const dbFile = join(dir, 'mig.sqlite3');
    const db1 = openDatabase(dbFile);
    try {
      const tables = (db1.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map(
        (r) => r.name,
      );
      expect(tables).toContain('solo_pairing_codes');
      expect(tables).toContain('solo_team_hosting');
      const sessionCols = (db1.prepare('PRAGMA table_info(auth_sessions)').all() as { name: string }[]).map(
        (r) => r.name,
      );
      expect(sessionCols).toEqual(
        expect.arrayContaining(['device_label', 'paired_via_code_id', 'created_at', 'last_seen_at']),
      );
      const nodeCols = (db1.prepare('PRAGMA table_info(nodes)').all() as { name: string }[]).map((r) => r.name);
      expect(nodeCols).toEqual(expect.arrayContaining(['created_at', 'revoked_at']));
    } finally {
      db1.close();
    }
    const db2 = openDatabase(dbFile);
    db2.close();

    const distDir = join(dir, 'dist');
    mkdirSync(distDir, { recursive: true });
    writeFileSync(join(distDir, 'index.html'), '<!doctype html><html><body><div id="root"></div></body></html>');
    const app = await createServer({
      dbPath: dbFile,
      publicUrl: 'http://127.0.0.1:18011',
      frontendDistDir: distDir,
      soloMode: true,
      soloBootstrapSecret: VALID_SECRET,
    });
    try {
      const pairPage = await app.inject({ method: 'GET', url: '/pair?kind=node' });
      expect(pairPage.statusCode).toBe(200);
      expect(pairPage.headers['content-type']).toContain('text/html');
      expect(pairPage.body).toContain('<div id="root">');
    } finally {
      await app.close();
    }
  });

  it('allows non-loopback --host 0.0.0.0 in CLI main ONLY when IM_SOLO_ALLOW_LAN=1', async () => {
    const dir = makeDir();
    const tsxCli = resolve(import.meta.dirname, '../../../node_modules/tsx/dist/cli.mjs');
    const entry = resolve(import.meta.dirname, '../src/main.ts');

    const child = spawn(process.execPath, [tsxCli, entry, 'serve', '--host', '0.0.0.0', '--port', '0'], {
      env: {
        ...process.env,
        IM_SOLO_MODE: '1',
        IM_SOLO_ALLOW_LAN: '1',
        IM_SOLO_WATCH_STDIN_EOF: '1',
        IM_SOLO_BOOTSTRAP_SECRET: VALID_SECRET,
        IM_DB_PATH: join(dir, 'lan-ok.sqlite3'),
        IM_OFFICIAL_RELEASE_FALLBACK: '0',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    await new Promise<void>((ready, reject) => {
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => {
        stdout += String(chunk);
        if (stdout.includes('IM listening on')) ready();
      });
      child.stderr.on('data', (chunk) => {
        stderr += String(chunk);
      });
      child.once('exit', (code) => reject(new Error(`Exited early (${code}): ${stderr}`)));
    });
    child.stdin.end();
    const exitCode = await new Promise<number | null>((done) => child.once('exit', (code) => done(code)));
    expect(exitCode).toBe(0);
  }, 20_000);

  it('guards solo-bootstrap & solo-access-policy against proxy headers, trusts only exact synced ts.net / active-port LAN origins, and sets dynamic Secure cookies', async () => {
    const dir = makeDir();

    const normalApp = await createServer({
      dbPath: join(dir, 'normal.sqlite3'),
      publicUrl: 'http://127.0.0.1:18011',
    });
    try {
      const unmounted = await normalApp.inject({
        method: 'PUT',
        url: '/im/v1/auth/solo-access-policy',
        headers: { 'content-type': 'application/json', 'x-crewden-solo-bootstrap': VALID_SECRET },
        payload: { allowed_origins: [] },
      });
      expect(unmounted.statusCode).toBe(404);
    } finally {
      await normalApp.close();
    }

    const app = await createServer({
      dbPath: join(dir, 'solo-origin.sqlite3'),
      publicUrl: 'http://127.0.0.1:18011',
      soloMode: true,
      soloAllowLan: true,
      soloBootstrapSecret: VALID_SECRET,
    });
    try {
      const proxyHeaders = [
        'x-forwarded-for',
        'x-forwarded-proto',
        'x-real-ip',
        'tailscale-user-login',
        'forwarded',
      ] as const;

      for (const h of proxyHeaders) {
        const bootBlocked = await app.inject({
          method: 'POST',
          url: '/im/v1/auth/solo-bootstrap',
          remoteAddress: '127.0.0.1',
          headers: {
            'content-type': 'application/json',
            'x-crewden-solo-bootstrap': VALID_SECRET,
            [h]: '1',
          },
          payload: {},
        });
        expect(bootBlocked.statusCode, `solo-bootstrap with ${h}`).toBe(403);

        const policyBlocked = await app.inject({
          method: 'PUT',
          url: '/im/v1/auth/solo-access-policy',
          remoteAddress: '127.0.0.1',
          headers: {
            'content-type': 'application/json',
            'x-crewden-solo-bootstrap': VALID_SECRET,
            [h]: '1',
          },
          payload: { allowed_origins: [] },
        });
        expect(policyBlocked.statusCode, `solo-access-policy with ${h}`).toBe(403);
      }

      const wildcardPolicy = await app.inject({
        method: 'PUT',
        url: '/im/v1/auth/solo-access-policy',
        remoteAddress: '127.0.0.1',
        headers: { 'content-type': 'application/json', 'x-crewden-solo-bootstrap': VALID_SECRET },
        payload: { allowed_origins: ['https://*.ts.net'] },
      });
      expect(wildcardPolicy.statusCode).toBe(422);

      const boot = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/solo-bootstrap',
        remoteAddress: '127.0.0.1',
        headers: { 'content-type': 'application/json', 'x-crewden-solo-bootstrap': VALID_SECRET },
        payload: { display_name: 'Owner' },
      });
      expect(boot.statusCode).toBe(200);
      const ownerToken = boot.json().access_token as string;
      expect(boot.json().user.is_solo_owner).toBe(true);

      const syncPolicy = await app.inject({
        method: 'PUT',
        url: '/im/v1/auth/solo-access-policy',
        remoteAddress: '127.0.0.1',
        headers: { 'content-type': 'application/json', 'x-crewden-solo-bootstrap': VALID_SECRET },
        payload: {
          allowed_origins: ['https://owner-mac.tail1234.ts.net'],
          share_origin: 'https://owner-mac.tail1234.ts.net',
          primary_host_node_id: 'node-host-primary',
        },
      });
      expect(syncPolicy.statusCode).toBe(200);

      const tsPairRes = await app.inject({
        method: 'POST',
        url: '/im/v1/solo/pairings',
        headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
        payload: { kind: 'client', share_origin: 'https://owner-mac.tail1234.ts.net', label: 'My iPhone' },
      });
      expect(tsPairRes.statusCode).toBe(200);
      const tsPairing = tsPairRes.json();
      expect(tsPairing.code).toMatch(/^CRWD-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      expect(tsPairing.qr_svg).toContain('<svg');
      expect(tsPairing.pair_url).toBe(`https://owner-mac.tail1234.ts.net/pair#code=${tsPairing.code}`);
      expect(tsPairing.ios_deep_link).toBe(
        `crewden://pair?im=${encodeURIComponent('https://owner-mac.tail1234.ts.net')}&code=${tsPairing.code}`,
      );

      const rawStored = app.im.db
        .prepare('SELECT code_hash FROM solo_pairing_codes WHERE id=?')
        .get(tsPairing.pairing_id) as { code_hash: string };
      expect(rawStored.code_hash).not.toBe(tsPairing.code);
      expect(rawStored.code_hash).toHaveLength(64);

      const attackerTsOrigin = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/pair-redeem',
        headers: {
          'content-type': 'application/json',
          'x-im-session': 'browser',
          origin: 'https://attacker.tail9999.ts.net',
        },
        payload: { code: tsPairing.code },
      });
      expect(attackerTsOrigin.statusCode).toBe(403);

      const wrongPortLan = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/pair-redeem',
        headers: {
          'content-type': 'application/json',
          'x-im-session': 'browser',
          origin: 'http://192.168.1.88:9999',
        },
        payload: { code: tsPairing.code },
      });
      expect(wrongPortLan.statusCode).toBe(403);

      const tsRedeem = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/pair-redeem',
        headers: {
          'content-type': 'application/json',
          'x-im-session': 'browser',
          origin: 'https://owner-mac.tail1234.ts.net',
        },
        payload: { code: tsPairing.code, device_name: 'Owner iPhone Safari' },
      });
      expect(tsRedeem.statusCode).toBe(200);
      expect(tsRedeem.headers['access-control-allow-origin']).toBe('https://owner-mac.tail1234.ts.net');
      const tsSetCookie = String(tsRedeem.headers['set-cookie'] ?? '');
      expect(tsSetCookie).toContain('im_refresh_18011=');
      expect(tsSetCookie).toContain('HttpOnly');
      expect(tsSetCookie).toContain('; Secure');
      expect(tsRedeem.json().user.is_solo_owner).toBe(true);

      const lanPairRes = await app.inject({
        method: 'POST',
        url: '/im/v1/solo/pairings',
        headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
        payload: { kind: 'client', share_origin: 'http://192.168.1.88:18011' },
      });
      expect(lanPairRes.statusCode).toBe(200);
      const lanRedeem = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/pair-redeem',
        headers: {
          'content-type': 'application/json',
          'x-im-session': 'browser',
          origin: 'http://192.168.1.88:18011',
        },
        payload: { code: lanPairRes.json().code },
      });
      expect(lanRedeem.statusCode).toBe(200);
      expect(lanRedeem.headers['access-control-allow-origin']).toBe('http://192.168.1.88:18011');
      const lanSetCookie = String(lanRedeem.headers['set-cookie'] ?? '');
      expect(lanSetCookie).toContain('im_refresh_18011=');
      expect(lanSetCookie).not.toContain('; Secure');
    } finally {
      await app.close();
    }
  });
});
