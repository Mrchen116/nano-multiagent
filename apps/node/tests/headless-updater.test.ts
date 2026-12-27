import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { HeadlessUnixPlatform, ReleaseManifest } from '@nano/product-contracts';
import { loadTrustedReleaseOptions, resolveManagedSetupAction } from '../src/release.js';
import { prepareHeadlessUpdate } from '../src/update-worker.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function hostHeadlessPlatform(): HeadlessUnixPlatform {
  if (process.platform === 'linux' && process.arch === 'arm64') return 'headless-linux-arm64';
  if (process.platform === 'linux') return 'headless-linux-x64';
  if (process.platform === 'darwin' && process.arch === 'x64') return 'headless-darwin-x64';
  return 'headless-darwin-arm64';
}

it('prepares offline self-contained headless updates from private HTTP, reuses runtime, ignores CREWDEN_DESKTOP_HOME, and rejects untrusted GitHub fallback', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nano-headless-updater-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const platform = hostHeadlessPlatform();
  const osArch = platform.slice('headless-'.length);

  // Build fixture runtime & app archives served over local loopback HTTP (simulating private release host).
  const rtStage = join(dir, 'rt-stage');
  const appStage = join(dir, 'app-stage');
  await mkdir(join(rtStage, 'bin'), { recursive: true });
  await mkdir(join(appStage, 'apps/node/lib'), { recursive: true });
  await writeFile(join(rtStage, 'bin/node'), `#!/bin/sh\nexec "${process.execPath.replaceAll('\\', '/')}" "$@"\n`, { mode: 0o755 });
  await writeFile(join(rtStage, 'layout.mjs'), `
import { cpSync, symlinkSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
const [action, stage, finalDir, runtimeDir, appDir] = process.argv.slice(2);
if (action === 'version') {
  cpSync(appDir, stage, { recursive: true });
  symlinkSync(resolve(runtimeDir), join(stage, 'runtime'), 'dir');
} else if (action === 'verify') {
  if (!existsSync(join(stage, 'apps/node/lib/cli.js'))) process.exit(2);
}
`);
  await writeFile(join(appStage, 'apps/node/lib/cli.js'), 'export {};\n');

  const files = new Map<string, Buffer>();
  const server = createServer((req, res) => {
    const data = files.get(req.url ?? '');
    if (!data) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
    res.end(data);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())));
  const port = (server.address() as { port: number }).port;
  const trustedRoot = `http://127.0.0.1:${port}/downloads/`;
  const v2 = '2.4.0';
  const commit = 'b'.repeat(40);
  const base = `${trustedRoot}v${v2}/`;

  await writeFile(join(appStage, '.nano-release.json'), JSON.stringify({
    version: v2,
    source_commit: commit,
    updater_protocol: 1,
    data_epoch: 1,
    trusted_release_base_url: trustedRoot,
    allow_private_http_release_base: true,
  }));

  const rtPath = join(dir, `headless-runtime-${osArch}.tar.gz`);
  const appPath = join(dir, `headless-app-${osArch}.tar.gz`);
  execFileSync('tar', ['-czf', rtPath, '-C', rtStage, '.']);
  execFileSync('tar', ['-czf', appPath, '-C', appStage, '.']);
  const rtBuf = await readFile(rtPath);
  const appBuf = await readFile(appPath);
  const rtSha = createHash('sha256').update(rtBuf).digest('hex');
  const appSha = createHash('sha256').update(appBuf).digest('hex');

  const rtName = `headless-runtime-${osArch}.tar.gz`;
  const appName = `headless-app-${osArch}.tar.gz`;
  const descName = `${platform}.json`;
  const descriptor = {
    version: v2,
    source_commit: commit,
    updater_protocol: 1,
    data_epoch: 1,
    runtime: { name: rtName, size: rtBuf.length, sha256: rtSha, download_url: base + rtName },
    app: { name: appName, size: appBuf.length, sha256: appSha, download_url: base + appName },
  };
  const descBuf = Buffer.from(JSON.stringify(descriptor), 'utf8');
  const descSha = createHash('sha256').update(descBuf).digest('hex');

  files.set(`/downloads/v${v2}/${descName}`, descBuf);
  files.set(`/downloads/v${v2}/${rtName}`, rtBuf);
  files.set(`/downloads/v${v2}/${appName}`, appBuf);

  // Set up an installed v1 release under <installRoot>/releases/<oldSha>/
  const installRoot = join(dir, 'node-home');
  const desktopDecoy = join(dir, 'desktop-home-decoy');
  const oldVersionRoot = join(installRoot, 'releases', '1'.repeat(64));
  const oldEntry = join(oldVersionRoot, 'apps/node/lib/cli.js');
  await mkdir(join(oldVersionRoot, 'apps/node/lib'), { recursive: true });
  await writeFile(oldEntry, '');
  await writeFile(join(oldVersionRoot, '.nano-release.json'), JSON.stringify({
    version: '2.3.0',
    source_commit: 'a'.repeat(40),
    updater_protocol: 1,
    data_epoch: 1,
    trusted_release_base_url: trustedRoot,
    allow_private_http_release_base: true,
  }));

  const target: ReleaseManifest = {
    version: v2,
    source_commit: commit,
    sha256: descSha,
    size: descBuf.length,
    node_major: 24,
    pnpm_version: '11.7.0',
    updater_protocol: 1,
    data_epoch: 1,
    platform,
    package: descName as `${HeadlessUnixPlatform}.json`,
    release_base_url: base,
    download_url: base + descName,
  };

  const prevDesktopHome = process.env.CREWDEN_DESKTOP_HOME;
  process.env.CREWDEN_DESKTOP_HOME = desktopDecoy;
  try {
    let installingCalled = 0;
    const prepared = await prepareHeadlessUpdate(target, oldEntry, async () => { installingCalled += 1; });
    expect(installingCalled).toBe(1);
    expect(prepared.versionRoot).toBe(join(installRoot, 'releases', descSha));
    await access(join(prepared.versionRoot, '.ready'));
    await access(join(prepared.versionRoot, '.installed'));
    // Must NEVER write to CREWDEN_DESKTOP_HOME!
    await expect(access(desktopDecoy)).rejects.toThrow();

    // Second call reuses the already-ready version + runtime.
    const second = await prepareHeadlessUpdate(target, oldEntry, async () => {});
    expect(second.runtimeReused).toBe(true);

    // Untrusted official GitHub manifest (omitting release_base_url) MUST be rejected!
    const githubTarget: ReleaseManifest = {
      ...target,
      release_base_url: undefined,
      download_url: `https://github.com/Mrchen116/nano-multiagent/releases/download/v${v2}/${descName}`,
    };
    await expect(prepareHeadlessUpdate(githubTarget, oldEntry, async () => {})).rejects.toThrow(
      'Untrusted or invalid headless release manifest',
    );
  } finally {
    if (prevDesktopHome === undefined) delete process.env.CREWDEN_DESKTOP_HOME;
    else process.env.CREWDEN_DESKTOP_HOME = prevDesktopHome;
  }
});

it('isolates headless trust roots from CREWDEN_DESKTOP_HOME/desktop-defaults.json and classifies cross-mode Unix transitions cleanly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nano-headless-trust-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const releaseDir = join(dir, 'releases', 'v1');
  const desktopHome = join(dir, 'desktop-home');
  await mkdir(releaseDir, { recursive: true });
  await mkdir(desktopHome, { recursive: true });
  await writeFile(join(releaseDir, '.release-manifest.json'), JSON.stringify({ platform: 'headless-linux-x64' }));
  await writeFile(join(releaseDir, '.nano-release.json'), JSON.stringify({
    trusted_release_base_url: 'http://10.0.0.10:8011/downloads/',
    allow_private_http_release_base: true,
  }));
  await writeFile(join(desktopHome, 'desktop-defaults.json'), JSON.stringify({
    trusted_release_base_url: 'http://10.0.0.99:9000/desktop-only/',
    allow_private_http_release_base: true,
  }));

  const prevDesktopHome = process.env.CREWDEN_DESKTOP_HOME;
  process.env.CREWDEN_DESKTOP_HOME = desktopHome;
  try {
    const opts = await loadTrustedReleaseOptions(releaseDir);
    expect(opts.trustedReleaseBaseUrls).toEqual(['http://10.0.0.10:8011/downloads/']);
  } finally {
    if (prevDesktopHome === undefined) delete process.env.CREWDEN_DESKTOP_HOME;
    else process.env.CREWDEN_DESKTOP_HOME = prevDesktopHome;
  }

  expect(resolveManagedSetupAction(
    { kind: 'managed', platform: undefined, sha256: 'a'.repeat(64), updater_protocol: 1 },
    { kind: 'managed', platform: 'headless-darwin-arm64', sha256: 'b'.repeat(64) },
  )).toBe('switch_unix_mode');
  expect(resolveManagedSetupAction(
    { kind: 'managed', platform: 'headless-darwin-arm64', sha256: 'a'.repeat(64), updater_protocol: 1 },
    { kind: 'managed', platform: 'headless-darwin-arm64', sha256: 'b'.repeat(64) },
  )).toBe('request_update');
  expect(resolveManagedSetupAction(
    { kind: 'managed', platform: undefined, sha256: 'a'.repeat(64), updater_protocol: undefined },
    { kind: 'managed', platform: undefined, sha256: 'b'.repeat(64) },
  )).toBe('legacy_stop');
});
