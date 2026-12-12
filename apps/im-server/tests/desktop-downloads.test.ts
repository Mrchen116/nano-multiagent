import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createServer } from '../src/server.js';

const filename = 'Crewden-Desktop-Setup-x64.exe';
const asset = '/downloads/v1.2.3/' + filename;
const bytes = Buffer.from('0123456789');
let dir: string;
let root: string;
let server: Awaited<ReturnType<typeof createServer>>;

async function start(enabled: boolean, releaseBaseUrl?: string, track = false) {
  server = await createServer({
    dbPath: join(dir, 'im.db'), publicUrl: 'https://im.example.test', nodeReleaseDir: dir,
    usage: track ? {acceptToken:'test-write'} : undefined,
    frontendDistDir: dir, downloadDir: enabled ? root : undefined, releaseBaseUrl,
  });
  return server.listen({host: '127.0.0.1', port: 0});
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'im-downloads-'));
  root = join(dir, 'private');
  await mkdir(join(root, 'v1.2.3'), {recursive: true});
  await writeFile(join(root, 'v1.2.3', filename), bytes);
});
afterEach(async () => {
  await server?.close();
  await rm(dir, {recursive: true, force: true});
});

it('serves a Windows installer by full GET, HEAD, and a single byte range', async () => {
  const url = (await start(true)) + asset;
  const head = await fetch(url, {method: 'HEAD'});
  expect(head.status).toBe(200);
  expect(head.headers.get('content-length')).toBe('10');
  expect(head.headers.get('accept-ranges')).toBe('bytes');
  const tag = head.headers.get('etag')!;
  expect(tag).toBeTruthy();
  expect(await head.text()).toBe('');
  for (const [range, contentRange, body] of [
    ['bytes=5-', 'bytes 5-9/10', '56789'], ['bytes=-3', 'bytes 7-9/10', '789'],
    ['bytes=1-4', 'bytes 1-4/10', '1234'],
  ]) {
    const response = await fetch(url, {headers: {range, 'if-range': tag}});
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe(contentRange);
    expect(Number(response.headers.get('content-length'))).toBe(body.length);
    expect(await response.text()).toBe(body);
  }
  const full = await fetch(url, {headers: {range: 'bytes=5-', 'if-range': '"old"'}});
  expect(full.status).toBe(200);
  expect(await full.text()).toBe(bytes.toString());
  for (const range of ['bytes=99-', 'bytes=4-2', 'bytes=-0', 'bytes=1-2,4-5']) {
    const invalid = await fetch(url, {headers: {range}});
    expect(invalid.status).toBe(416);
    expect(invalid.headers.get('content-range')).toBe('bytes */10');
  }
});

it('publishes only named assets from a version directory', async () => {
  const origin = await start(true);
  await writeFile(join(root, 'v1.2.3', 'desktop-defaults.json'), 'private config');
  await symlink(dir, join(root, 'v2.0.0'));
  await writeFile(join(dir, filename), 'outside');
  await symlink(join(dir, filename), join(root, 'v1.2.3', 'desktop-win32-x64.json'));
  for (const path of ['/downloads', '/downloads/', '/downloads/v1.2.3/', '/downloads/v1.2.3/desktop-defaults.json',
    '/downloads/v2.0.0/' + filename, '/downloads/v1.2.3/desktop-win32-x64.json', '/downloads/latest/' + filename]) {
    expect((await fetch(origin + path)).status, path).toBe(404);
  }
});

it('keeps the default official installer URL when local distribution is disabled', async () => {
  const base = 'https://github.com/Mrchen116/nano-multiagent/releases/download/v1.2.3/';
  const descriptor = 'desktop-win32-x64.json';
  await writeFile(join(dir, 'manifest.desktop-win32-x64.json'), JSON.stringify({
    version: '1.2.3', source_commit: 'a'.repeat(40), platform: 'desktop-win32-x64', package: descriptor,
    node_major: 24, pnpm_version: '11.7.0', updater_protocol: 1, data_epoch: 1, shell_protocol: 2,
    sha256: 'b'.repeat(64), size: 60, download_url: base + descriptor,
    installer: {size: 10, sha256: 'c'.repeat(64), download_url: base + filename},
  }));
  const origin = await start(false);
  expect((await fetch(origin + asset)).status).toBe(404);
  const manifest = await (await fetch(origin + '/install/manifest.desktop-win32-x64.json')).json();
  expect(manifest.installer.download_url).toBe(base + filename);
  const materials = await (await fetch(origin + '/im/v1/public/install')).json();
  expect(JSON.stringify(materials)).toContain(base + filename);
});

it('uses the running IM trust configuration to preview a staged release before activation', async () => {
  const trusted = 'https://mirror.example.test/downloads/';
  const name = 'manifest.desktop-win32-x64.json';
  const current = {version: '1.2.3', source_commit: 'a'.repeat(40), package: 'desktop-win32-x64.json',
    platform: 'desktop-win32-x64', node_major: 24, pnpm_version: '11.7.0', updater_protocol: 1,
    data_epoch: 1, shell_protocol: 3, size: 10, sha256: 'b'.repeat(64)};
  function at(base: string) {
    const release = base + 'v1.2.3/';
    return {...current, release_base_url: release, download_url: release + current.package,
      installer: {size: 10, sha256: 'c'.repeat(64), download_url: release + filename}};
  }
  const origin = await start(true, trusted);
  await writeFile(join(dir, name), JSON.stringify(at(trusted)));
  const dirName = '.activate-test835';
  await mkdir(join(dir, dirName));
  await writeFile(join(dir, dirName, name), JSON.stringify(at('https://other.example/downloads/')));
  const preview = origin + '/install/candidates/test835/' + name;
  expect((await fetch(preview)).status).toBe(409);
  expect((await (await fetch(origin + '/install/' + name)).json()).release_base_url).toBe(trusted + 'v1.2.3/');
  await writeFile(join(dir, dirName, name), JSON.stringify(at(trusted)));
  expect(await (await fetch(preview)).json()).toEqual(at(trusted));
});

it('counts only initial private installer requests, not metadata or resumed transfers', async () => {
  const origin = await start(true, undefined, true);
  await expect.poll(()=>server.im.usage!.summary(30,{}).then(s=>s.downloads)).toBe(0);
  await fetch(origin+asset,{method:'HEAD'});
  for(const range of ['bytes=5-', 'bytes=0-4']){
    const response=await fetch(origin+asset,{headers:{range}});
    expect(response.status).toBe(206);
    await response.arrayBuffer();
  }
  expect((await server.im.usage!.summary(30,{})).downloads).toBe(1);
});
