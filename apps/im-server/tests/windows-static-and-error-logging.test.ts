import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createServer, isStaticAssetWithinDir } from '../src/server.js';
import { resolveSafeFile } from '../src/static-range.js';

describe('Windows static asset boundary and 5xx diagnostic logging', () => {
  it('validates static asset paths inside dist across Windows backslashes and POSIX slashes while blocking prefix escapes', () => {
    expect(
      isStaticAssetWithinDir(
        'C:\\Users\\Alice\\AppData\\Local\\Crewden\\dist\\assets\\index-AbCd1234.js',
        'C:\\Users\\Alice\\AppData\\Local\\Crewden\\dist',
        'win32',
      ),
    ).toBe(true);
    expect(
      isStaticAssetWithinDir(
        'c:\\users\\alice\\appdata\\local\\crewden\\dist\\index.html',
        'C:\\Users\\Alice\\AppData\\Local\\Crewden\\dist\\',
        'win32',
      ),
    ).toBe(true);
    // Reject exact directory match (must be a child file) and sibling-prefix traversal.
    expect(
      isStaticAssetWithinDir(
        'C:\\Users\\Alice\\AppData\\Local\\Crewden\\dist',
        'C:\\Users\\Alice\\AppData\\Local\\Crewden\\dist',
        'win32',
      ),
    ).toBe(false);
    expect(
      isStaticAssetWithinDir(
        'C:\\Users\\Alice\\AppData\\Local\\Crewden\\dist-private\\secret.js',
        'C:\\Users\\Alice\\AppData\\Local\\Crewden\\dist',
        'win32',
      ),
    ).toBe(false);
    expect(
      isStaticAssetWithinDir(
        'C:\\Users\\Alice\\AppData\\Local\\Crewden\\dist\\..\\secret.js',
        'C:\\Users\\Alice\\AppData\\Local\\Crewden\\dist',
        'win32',
      ),
    ).toBe(false);

    expect(isStaticAssetWithinDir('/opt/crewden/dist/assets/boot.js', '/opt/crewden/dist', 'linux')).toBe(true);
    expect(isStaticAssetWithinDir('/opt/crewden/dist2/assets/boot.js', '/opt/crewden/dist', 'linux')).toBe(false);
  });

  it('serves real static assets and logs 5xx failures to stderr with query parameters redacted while keeping 4xx rejections quiet', async () => {
    const tempDist = mkdtempSync(join(tmpdir(), 'nano-im-static-'));
    mkdirSync(join(tempDist, 'assets'), { recursive: true });
    writeFileSync(join(tempDist, 'index.html'), '<!doctype html><div id="root"></div>');
    writeFileSync(join(tempDist, 'assets', 'app-12345678.js'), 'console.log("ok");');

    const stderrLines: string[] = [];
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderrLines.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    });
    const app = await createServer({
      dbPath: ':memory:',
      publicUrl: 'http://127.0.0.1:18100',
      jwtSecret: 'test-jwt-secret-32-chars-minimum-ok',
      frontendDistDir: tempDist,
      officialReleaseFallback: false,
    });
    try {
      const assetRes = await app.inject({
        method: 'GET',
        url: '/assets/app-12345678.js',
      });
      expect(assetRes.statusCode).toBe(200);
      expect(assetRes.body).toContain('console.log("ok");');

      // Trigger a 401 unauthorized request: should NOT emit 5xx stderr logs.
      const unauth = await app.inject({
        method: 'GET',
        url: '/im/v1/conversations?secret_token=should_not_appear',
      });
      expect(unauth.statusCode).toBe(401);
      expect(stderrLines.filter(line => line.includes('[im-server]'))).toHaveLength(0);

      // Force a synchronous SQLite failure on `/` (`isSetupRequired()` queries closed DB) with a sensitive query param.
      app.im.db.close();
      const crashed = await app.inject({
        method: 'GET',
        url: '/?ticket=SENSITIVE_TICKET_VALUE',
      });
      expect(crashed.statusCode).toBe(500);
      const serverLogs = stderrLines.filter(line => line.includes('[im-server]'));
      expect(serverLogs.length).toBeGreaterThanOrEqual(1);
      expect(serverLogs.join('\n')).toContain('GET / -> 500:');
      expect(serverLogs.join('\n')).not.toContain('SENSITIVE_TICKET_VALUE');
    } finally {
      spy.mockRestore();
      await app.close().catch(() => {});
      rmSync(tempDist, { recursive: true, force: true });
    }
  });

  it('matches on-disk filename casing case-insensitively in resolveSafeFile on Windows while still rejecting symlinks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-static-range-'));
    try {
      const target = join(dir, 'HeroBanner.PNG');
      writeFileSync(target, 'png-bytes');

      const exact = await resolveSafeFile(dir, ['HeroBanner.PNG']);
      expect(exact).toBeTruthy();

      if (process.platform === 'win32') {
        const lower = await resolveSafeFile(dir, ['herobanner.png']);
        expect(lower).toBeTruthy();
        expect(lower!.toLowerCase()).toBe(exact!.toLowerCase());
      }

      const alias = join(dir, 'alias.png');
      let linked = false;
      try {
        symlinkSync(target, alias);
        linked = true;
      } catch {
        // Symlink creation may require Developer Mode / elevation on restricted Windows hosts.
      }
      if (linked) {
        expect(await resolveSafeFile(dir, ['alias.png'])).toBeNull();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
