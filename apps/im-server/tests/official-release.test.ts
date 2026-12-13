import { registerActiveUser } from './helpers/team-fixture.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OfficialReleaseRegistry } from '../src/official-release.js';
import { createServer } from '../src/server.js';
import { temporaryDirectory } from './server-fixture.js';

describe('OfficialReleaseRegistry fallback, synthesis, offline degradation, and local precedence', () => {
  const commit = 'd095be8a2ac3217d8f630e918f3ce58241e72e58';
  const sha = (ch: string) => ch.repeat(64);
  const tag = 'v2.6.1';
  const base = `https://github.com/Mrchen116/nano-multiagent/releases/download/${tag}/`;

  function makeLegacyReleaseFetch(delayMs = 0): typeof fetch {
    const releasePayload = {
      tag_name: tag,
      draft: false,
      prerelease: false,
      target_commitish: commit,
      body: '## 本版变化\n- Improved onboarding\n\n## 升级说明\n无需额外操作',
      assets: [
        { name: 'nano-node.tgz', size: 4096, digest: `sha256:${sha('a')}`, browser_download_url: base + 'nano-node.tgz' },
        { name: 'desktop-darwin-arm64.json', size: 748, digest: `sha256:${sha('b')}`, browser_download_url: base + 'desktop-darwin-arm64.json' },
        { name: 'Crewden-Desktop-arm64.dmg', size: 97000000, digest: `sha256:${sha('c')}`, browser_download_url: base + 'Crewden-Desktop-arm64.dmg' },
        { name: 'desktop-win32-x64.json', size: 736, digest: `sha256:${sha('d')}`, browser_download_url: base + 'desktop-win32-x64.json' },
        { name: 'Crewden-Desktop-Setup-x64.exe', size: 98000000, digest: `sha256:${sha('e')}`, browser_download_url: base + 'Crewden-Desktop-Setup-x64.exe' },
      ],
    };
    const descriptor = {
      version: '2.6.1',
      source_commit: commit,
      updater_protocol: 1,
      data_epoch: 1,
      shell_protocol: 2,
    };
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (delayMs > 0) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, delayMs);
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new Error('aborted'));
          });
        });
      }
      const url = String(input);
      if (url.endsWith('/releases/latest')) {
        return new Response(JSON.stringify(releasePayload), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url === base + 'desktop-darwin-arm64.json' || url === base + 'desktop-win32-x64.json') {
        return new Response(JSON.stringify(descriptor), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;
  }

  it('counts official installer redirects once without exposing an arbitrary redirect',async()=>{
    const dir=temporaryDirectory('usage-public-');
    const app=await createServer({dbPath:join(dir,'im.db'),publicUrl:'https://crew.example.test',
      nodeReleaseDir:dir,officialReleaseFallback:true,officialReleaseOptions:{fetchImpl:makeLegacyReleaseFetch()},usage:{acceptToken:'write'}});
    try {
      const materials=(await app.inject({url:'/im/v1/public/install'})).json();
      for(const [key,name] of [['desktop_darwin_arm64','Crewden-Desktop-arm64.dmg'],['desktop_win32_x64','Crewden-Desktop-Setup-x64.exe']]){
        const link=new URL(materials[key].download_url);
        expect(link.origin).toBe('https://crew.example.test');
        const url=link.pathname;
        await app.inject({url,method:'HEAD'});
        await app.inject({url,headers:{range:'bytes=500-'}});
        const res=await app.inject({url});
        expect(res.statusCode).toBe(302);
        expect(res.headers.location).toBe(base+name);
      }
      expect((await app.inject({url:'/downloads/github/v2.6.1/other.exe'})).statusCode).toBe(404);
      await expect.poll(async()=>(await app.im.usage!.summary(30,{})).downloads).toBe(2);
    }finally{await app.close();}
  });

  it('synthesizes verified manifests from legacy GitHub Releases and populates cold-start /im/v1/public/install and HTML bootstrap', async () => {
    const dir = temporaryDirectory('im-official-fallback-');
    const distDir = join(dir, 'dist');
    const emptyReleaseDir = join(dir, 'empty-releases');
    mkdirSync(distDir, { recursive: true });
    mkdirSync(emptyReleaseDir, { recursive: true });
    writeFileSync(join(distDir, 'index.html'), '<!doctype html><html><body><div id="root"></div></body></html>');

    const app = await createServer({
      dbPath: join(dir, 'im.sqlite3'),
      publicUrl: 'http://localhost:8011',
      jwtSecret: 'official-fallback-secret-32-chars-ok',
      frontendDistDir: distDir,
      nodeReleaseDir: emptyReleaseDir,
      officialReleaseFallback: true,
      officialReleaseOptions: { fetchImpl: makeLegacyReleaseFetch(20) },
    });

    try {
      // Mark instance initialized so GET / serves the public homepage HTML bootstrap (not /setup redirect).
      const admin = await registerActiveUser(app.im.identity, 'admin', 'strong-password-123', 'Admin');
      app.im.identity.initializeCompany(admin.user.id);

      const htmlRes = await app.inject({ method: 'GET', url: '/' });
      expect(htmlRes.statusCode).toBe(200);
      expect(htmlRes.body).toContain('Crewden-Desktop-arm64.dmg');
      expect(htmlRes.body).toContain('Crewden-Desktop-Setup-x64.exe');

      const installRes = await app.inject({ method: 'GET', url: '/im/v1/public/install' });
      expect(installRes.statusCode).toBe(200);
      const body = installRes.json();
      expect(body.available).toBe(true);
      expect(body.desktop_darwin_arm64.download_url).toBe(base + 'Crewden-Desktop-arm64.dmg');
      expect(body.desktop_darwin_arm64.version).toBe('2.6.1');
      expect(body.desktop_darwin_arm64.macos_distribution).toBe('unnotarized');
      expect(body.desktop_win32_x64.download_url).toBe(base + 'Crewden-Desktop-Setup-x64.exe');
    } finally {
      await app.close();
    }
  });

  it('reads direct manifest*.json assets when uploaded on newer GitHub Releases', async () => {
    const dir = temporaryDirectory('im-direct-manifest-');
    const manifestPayload = {
      version: '2.6.1',
      source_commit: commit,
      package: 'desktop-darwin-arm64.json',
      platform: 'desktop-darwin-arm64',
      sha256: sha('f'),
      size: 748,
      node_major: 24,
      pnpm_version: '11.7.0',
      updater_protocol: 1,
      data_epoch: 1,
      shell_protocol: 2,
      macos_distribution: 'developer-id-notarized',
      download_url: base + 'desktop-darwin-arm64.json',
      installer: {
        download_url: base + 'Crewden-Desktop-arm64.dmg',
        size: 97000000,
        sha256: sha('9'),
      },
    };
    const directFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: tag,
            draft: false,
            prerelease: false,
            assets: [
              {
                name: 'manifest.desktop-darwin-arm64.json',
                size: 512,
                browser_download_url: base + 'manifest.desktop-darwin-arm64.json',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === base + 'manifest.desktop-darwin-arm64.json') {
        return new Response(JSON.stringify(manifestPayload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const app = await createServer({
      dbPath: join(dir, 'im.sqlite3'),
      publicUrl: 'http://localhost:8011',
      jwtSecret: 'direct-manifest-secret-32-chars-ok',
      nodeReleaseDir: join(dir, 'missing-dir'),
      officialReleaseFallback: true,
      officialReleaseOptions: { fetchImpl: directFetch },
    });
    try {
      const res = await app.inject({ method: 'GET', url: '/im/v1/public/install' });
      expect(res.statusCode).toBe(200);
      expect(res.json().desktop_darwin_arm64.version).toBe('2.6.1');
      expect(res.json().desktop_darwin_arm64.macos_distribution).toBe('developer-id-notarized');
    } finally {
      await app.close();
    }
  });

  it('prefers local IM_NODE_RELEASE_DIR manifests over remote official releases and degrades cleanly when offline', async () => {
    const dir = temporaryDirectory('im-local-precedence-');
    const localReleaseDir = join(dir, 'local-releases');
    mkdirSync(localReleaseDir, { recursive: true });
    const pinnedTag = 'v2.5.0';
    const pinnedBase = `https://github.com/Mrchen116/nano-multiagent/releases/download/${pinnedTag}/`;
    writeFileSync(
      join(localReleaseDir, 'manifest.desktop-darwin-arm64.json'),
      JSON.stringify({
        version: '2.5.0',
        source_commit: commit,
        package: 'desktop-darwin-arm64.json',
        platform: 'desktop-darwin-arm64',
        sha256: sha('1'),
        size: 700,
        node_major: 24,
        pnpm_version: '11.7.0',
        updater_protocol: 1,
        data_epoch: 1,
        shell_protocol: 2,
        macos_distribution: 'developer-id-notarized',
        download_url: pinnedBase + 'desktop-darwin-arm64.json',
        installer: {
          download_url: pinnedBase + 'Crewden-Desktop-arm64.dmg',
          size: 90000000,
          sha256: sha('2'),
        },
      }),
    );

    const appLocal = await createServer({
      dbPath: join(dir, 'local.sqlite3'),
      publicUrl: 'http://localhost:8011',
      jwtSecret: 'local-precedence-secret-32-chars-ok',
      nodeReleaseDir: localReleaseDir,
      officialReleaseFallback: true,
      officialReleaseOptions: { fetchImpl: makeLegacyReleaseFetch() },
    });
    try {
      const res = await appLocal.inject({ method: 'GET', url: '/im/v1/public/install' });
      expect(res.statusCode).toBe(200);
      expect(res.json().desktop_darwin_arm64.version).toBe('2.5.0');
      expect(res.json().desktop_darwin_arm64.macos_distribution).toBe('developer-id-notarized');
    } finally {
      await appLocal.close();
    }

    const offlineFetch = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    const appOffline = await createServer({
      dbPath: join(dir, 'offline.sqlite3'),
      publicUrl: 'http://localhost:8011',
      jwtSecret: 'offline-fallback-secret-32-chars-ok',
      nodeReleaseDir: join(dir, 'missing-dir'),
      officialReleaseFallback: true,
      officialReleaseOptions: { fetchImpl: offlineFetch, timeoutMs: 100 },
    });
    try {
      const res = await appOffline.inject({ method: 'GET', url: '/im/v1/public/install' });
      expect(res.statusCode).toBe(200);
      expect(res.json().available).toBe(false);
      expect(res.json().desktop_darwin_arm64).toBeNull();
      expect(res.json().desktop_win32_x64).toBeNull();
    } finally {
      await appOffline.close();
    }
  });

  it('aborts in-flight requests cleanly when closed', () => {
    let aborted = false;
    const hangingFetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('aborted'));
        });
      })) as typeof fetch;

    const registry = new OfficialReleaseRegistry({ fetchImpl: hangingFetch, timeoutMs: 10_000 });
    registry.warmUp();
    registry.close();
    expect(aborted).toBe(true);
  });
});
