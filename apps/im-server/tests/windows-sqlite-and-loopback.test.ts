import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  allowedBrowserOrigins,
  createServer,
  defaultLoopbackPublicUrl,
} from '../src/server.js';
import { getWorkSyncDirectory } from '../src/work-sync.js';
import { registerActiveUser } from './helpers/team-fixture.js';

describe('IM Server Windows NTFS :memory: paths, Usage worker close, loopback IPv6 parity, and static directory guard', () => {
  const tempDirs: string[] = [];
  const makeTempDir = (prefix: string) => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(() => {
    while (tempDirs.length) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('IM-2: avoids illegal Windows NTFS :memory: colon paths for work-sync and usage stores', async () => {
    const isolatedCwd = makeTempDir('im-mem-cwd-');
    const previousCwd = process.cwd();
    process.chdir(isolatedCwd);
    try {
      const memApp = await createServer({
        dbPath: ':memory:',
        uploadDir: join(isolatedCwd, 'uploads'),
        publicUrl: 'http://127.0.0.1:18200',
        jwtSecret: 'test-jwt-secret-32-chars-minimum-ok',
        officialReleaseFallback: false,
        usage: {
          receiverUrl: 'https://stats.example.test/im/v1/usage/ingest',
          token: 'test-token',
          acceptToken: 'test-token',
          channel: 'test',
        },
      });
      let stagedDir: string | undefined;
      try {
        expect(existsSync(join(isolatedCwd, ':memory:.work-sync'))).toBe(false);
        expect(existsSync(join(isolatedCwd, ':memory:.usage.sqlite'))).toBe(false);
        const owner = await registerActiveUser(memApp.im.identity, 'owner', 'password-1234', 'Owner');
        await expect.poll(() => memApp.im.usage?.state(owner.user.owner_id).available, { timeout: 10_000 }).toBe(true);
        const consentRes = await memApp.inject({
          method: 'PATCH',
          url: '/im/v1/usage/consent',
          headers: { authorization: `Bearer ${owner.access_token}` },
          payload: {
            enabled: true,
            receiver: 'https://stats.example.test/im/v1/usage/ingest',
            policy_version: '1',
          },
        });
        expect(consentRes.statusCode).toBe(200);
        expect(existsSync(join(isolatedCwd, ':memory:.usage.sqlite'))).toBe(false);
        stagedDir = getWorkSyncDirectory(memApp.im.db);
        expect(stagedDir).toBeDefined();
        expect(existsSync(stagedDir!)).toBe(true);
      } finally {
        await memApp.close();
      }
      if (stagedDir) expect(existsSync(stagedDir)).toBe(false);
    } finally {
      process.chdir(previousCwd);
    }
  }, 30_000);

  it('IM-3: awaits Usage worker thread and SQLite handle closure before app.close() resolves', async () => {
    const dbDir = makeTempDir('im-usage-close-');
    const dbFile = join(dbDir, 'im_service.sqlite3');
    const fileApp = await createServer({
      dbPath: dbFile,
      publicUrl: 'http://127.0.0.1:18201',
      jwtSecret: 'test-jwt-secret-32-chars-minimum-ok',
      officialReleaseFallback: false,
      usage: {
        receiverUrl: 'https://stats.example.test/im/v1/usage/ingest',
        token: 'test-token',
        acceptToken: 'test-token',
        channel: 'test',
      },
    });
    const owner = await registerActiveUser(fileApp.im.identity, 'admin', 'password-1234', 'Admin');
    fileApp.im.identity.initializeCompany(owner.user.id);
    await expect.poll(() => fileApp.im.usage?.state(owner.user.owner_id).available, { timeout: 10_000 }).toBe(true);
    await fileApp.im.usage!.consent(owner.user.owner_id, true, {}, true);

    const workerRef = (fileApp.im.usage as unknown as { worker?: { threadId: number } }).worker;
    expect(workerRef).toBeDefined();
    let workerExited = false;
    (workerRef as unknown as NodeJS.EventEmitter).once('exit', () => {
      workerExited = true;
    });

    await fileApp.close();
    expect(workerExited).toBe(true);
  }, 30_000);

  it('IM-4 & IM-8: aligns loopback IPv4/IPv6 default publicUrl, CORS, and CSP, and guards dotted static directories from EISDIR', async () => {
    expect(defaultLoopbackPublicUrl('127.0.0.1', 8011)).toBe('http://127.0.0.1:8011');
    expect(defaultLoopbackPublicUrl('::1', 8011)).toBe('http://[::1]:8011');
    expect(defaultLoopbackPublicUrl('[::1]', 8011)).toBe('http://[::1]:8011');
    expect(defaultLoopbackPublicUrl('localhost', 8011)).toBe('http://localhost:8011');
    expect(defaultLoopbackPublicUrl('0.0.0.0', 8011)).toBe('http://localhost:8011');

    for (const url of ['http://127.0.0.1:18300', 'http://localhost:18300', 'http://[::1]:18300']) {
      expect(allowedBrowserOrigins(url, '')).toEqual(
        expect.arrayContaining([
          'http://127.0.0.1:18300',
          'http://localhost:18300',
          'http://[::1]:18300',
        ]),
      );
    }

    const dist = makeTempDir('im-static-dir-');
    const trajDist = makeTempDir('im-traj-dir-');
    writeFileSync(join(dist, 'index.html'), '<!doctype html><div id="root"></div>');
    mkdirSync(join(dist, 'folder.with.dot'), { recursive: true });
    mkdirSync(join(trajDist, 'viewer.dir'), { recursive: true });

    const app = await createServer({
      dbPath: ':memory:',
      uploadDir: join(dist, 'uploads'),
      publicUrl: 'http://[::1]:18300',
      jwtSecret: 'test-jwt-secret-32-chars-minimum-ok',
      frontendDistDir: dist,
      trajectoryDistDir: trajDist,
      officialReleaseFallback: false,
    });
    try {
      const rootRes = await app.inject({
        method: 'GET',
        url: '/login',
        headers: { origin: 'http://[::1]:18300' },
      });
      expect(rootRes.statusCode).toBe(200);
      const csp = String(rootRes.headers['content-security-policy'] ?? '');
      expect(csp).toContain("connect-src 'self'");
      expect(csp).toContain('ws://127.0.0.1:18300');
      expect(csp).toContain('ws://localhost:18300');
      expect(csp).not.toContain('[::1]');

      const corsPreflight = await app.inject({
        method: 'OPTIONS',
        url: '/im/v1/auth/config',
        headers: { origin: 'http://127.0.0.1:18300' },
      });
      expect(corsPreflight.statusCode).toBe(204);
      expect(corsPreflight.headers['access-control-allow-origin']).toBe('http://127.0.0.1:18300');

      const dottedFrontendDir = await app.inject({ method: 'GET', url: '/folder.with.dot' });
      expect(dottedFrontendDir.statusCode).toBe(404);
      const dottedTrajDir = await app.inject({
        method: 'GET',
        url: '/trajectory/viewer.dir',
      });
      expect(dottedTrajDir.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
