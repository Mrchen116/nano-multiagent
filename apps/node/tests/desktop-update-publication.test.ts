import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it, onTestFinished } from 'vitest';
import { DESKTOP_SHELL_PROTOCOL, type ReleaseManifest } from '@nano/product-contracts';
import { prepareDesktopUpdate } from '../src/update-worker.js';
import { holdFile } from './windows-file-lock.js';

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

async function desktopBundle(holdRuntime = false) {
  const home = await mkdtemp(join(tmpdir(), 'desktop-publish-'));
  const cache = join(home, 'cache');
  await mkdir(cache);
  const releaseLock = join(home, 'release-test-lock');
  onTestFinished(async () => {
    await writeFile(releaseLock, '');
    const held = join(home, 'holding-test-lock');
    for (let i = 0; i < 100 && await access(held).then(() => true, () => false); i++) await delay(50);
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const base = 'https://github.com/Mrchen116/nano-multiagent/releases/download/v1.2.3/';
  const meta = { version: '1.2.3', source_commit: 'a'.repeat(40), updater_protocol: 1, data_epoch: 1, shell_protocol: DESKTOP_SHELL_PROTOCOL['desktop-win32-x64'] } as const;
  async function archive(name: string, files: Record<string, string>) {
    const dir = join(home, name);
    for (const [path, data] of Object.entries(files)) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), data);
    }
    const tarFile = join(home, name + '.tgz');
    execFileSync('tar', ['-czf', tarFile, '-C', dir, '.']);
    const bytes = await readFile(tarFile);
    const sha256 = digest(bytes);
    name += '.tgz';
    await writeFile(join(cache, sha256 + '-' + name), bytes);
    return { name, sha256, size: bytes.length, download_url: base + name };
  }

  const layout = await readFile(new URL('../../../packaging/desktop/layout.mjs', import.meta.url), 'utf8');
  // Keep the staged Windows node.exe and its working directory in use after layout exits.
  const worker = `
    const fs = require('node:fs');
    const [held, release] = process.argv.slice(1);
    fs.writeFileSync(held, '');
    fs.writeFileSync('locked', 'held');
    const deadline = Date.now() + 30000;
    const timer = setInterval(() => {
      if (fs.existsSync(release) || Date.now() >= deadline) {
        fs.unlinkSync(held);
        clearInterval(timer);
      }
    }, 25);
  `;
  const hold = `
    if (process.platform === 'win32' && action === 'runtime') {
      const {spawn} = await import('node:child_process');
      const {existsSync} = await import('node:fs');
      const node = join(stage, 'node.exe');
      copyFileSync(process.execPath, node);
      spawn(node, ['-e', ${JSON.stringify(worker)}, ${JSON.stringify(join(home, 'holding-test-lock'))}, ${JSON.stringify(releaseLock)}],
        {cwd:stage, stdio:'ignore', detached:true, windowsHide:true}).unref();
      for (let i=0; i<250 && !existsSync(join(stage,'locked')); i++) await new Promise(r => setTimeout(r, 20));
      if (!existsSync(join(stage, 'locked'))) throw new Error('staged Node did not start');
    }`;
  const runtime = await archive('runtime', { 'layout.mjs': holdRuntime ? layout + hold : layout, 'dependencies.json': '{}' });
  const app = await archive('app', {
    '.nano-release.json': JSON.stringify(meta),
    'workspaces.json': JSON.stringify({ 'node_modules/@nano/dsh-integration': 'packages/dsh-integration' }),
    // Match the shipped package boundary so a missing client cannot resolve via pnpm's NODE_PATH.
    'packages/dsh-integration/package.json': JSON.stringify({type: 'module', exports: {'./client': './lib/client.js'}}),
    'node_modules/@nano/channels/index.js': '',
    'packages/dsh-integration/lib/client.js': '',
    'node_modules/@nano/personal-assistant/index.js': '',
    'node_modules/@deepseek-ai/dsh/package.json': '{}',
    'node_modules/@deepseek-ai/dsh-base/package.json': '{}',
    // Publication fixtures satisfy layout shape checks without borrowing host dependencies.
    'node_modules/fastify/index.js': 'module.exports = {};',
    'node_modules/sharp/index.js': 'module.exports = () => ({ png: () => ({ toBuffer: async () => Buffer.alloc(8) }) });',
    'packages/cli-runtime/lib/WindowsJobRunner.exe': 'MZ',
    'ui/frontend/index.html': 'updated',
  });
  const bytes = Buffer.from(JSON.stringify({ ...meta, runtime, app }));
  const platform = 'desktop-win32-x64';
  const target: ReleaseManifest = { ...meta, platform, sha256: digest(bytes), size: bytes.length,
    package: platform + '.json', download_url: base + platform + '.json', node_major: 24, pnpm_version: '11.7.0',
    installer: {size: 16, sha256: 'b'.repeat(64), download_url: base + 'Crewden-Desktop-Setup-x64.exe'} };
  await writeFile(join(cache, 'descriptor-' + target.sha256 + '.json'), bytes);
  const versionRoot = join(home, 'versions', target.sha256);
  const runtimeRoot = join(home, 'runtimes', runtime.sha256);
  const oldEntry = join(home, 'versions/old/apps/node/lib/cli.js');
  return { versionRoot, runtimeRoot, target, oldEntry, releaseLock };
}

it('publishes a fresh runtime with a held Windows handle and resumes a version awaiting its ready marker', async () => {
  const {versionRoot, runtimeRoot, oldEntry, target, releaseLock} = await desktopBundle(true);
  const install = () => prepareDesktopUpdate(target, oldEntry, async () => {}, undefined, {});
  expect((await install()).versionRoot).toBe(versionRoot);
  if (process.platform === 'win32') {
    expect((await lstat(runtimeRoot)).isSymbolicLink()).toBe(true);
    expect(await readFile(join(runtimeRoot, 'locked'), 'utf8')).toBe('held');
    await writeFile(releaseLock, '');
  }
  await rm(join(versionRoot, '.ready'));
  await writeFile(join(versionRoot, 'original-publication'), 'preserved');
  expect((await install()).versionRoot).toBe(versionRoot);
  expect(await readFile(join(versionRoot, '.ready'), 'utf8')).toBe(target.sha256 + '\n');
  expect(await readFile(join(versionRoot, 'original-publication'), 'utf8')).toBe('preserved');
}, 30000);

it('refuses to mark a conflicting version ready', async () => {
  const {versionRoot, target, oldEntry} = await desktopBundle();
  await mkdir(versionRoot, { recursive: true });
  await writeFile(join(versionRoot, '.release-manifest.json'), JSON.stringify({...target, sha256: 'c'.repeat(64)}));
  await writeFile(join(versionRoot, '.nano-release.json'), JSON.stringify(target));
  await expect(prepareDesktopUpdate(target, oldEntry, async () => {}, undefined, {})).rejects.toThrow();
  await expect(access(join(versionRoot, '.ready'))).rejects.toMatchObject({code:'ENOENT'});
}, 30000);

it('unpacks again after its freshly published layout fails verification', async () => {
  const {versionRoot, runtimeRoot, target, oldEntry} = await desktopBundle();
  const layout = join(runtimeRoot, 'layout.mjs');
  let original = '';
  await expect(prepareDesktopUpdate(target, oldEntry, async () => {
    original = await readFile(layout, 'utf8');
    // Damage only the first published copy before the real package resolver checks it.
    const fault = "if (process.argv[2] === 'verify') (await import('node:fs')).unlinkSync(process.argv[3] + '/packages/dsh-integration/lib/client.js');";
    await writeFile(layout, fault + '\n' + original);
  }, undefined, {})).rejects.toThrow();
  await expect(access(versionRoot)).rejects.toMatchObject({code:'ENOENT'});
  await writeFile(layout, original);
  await prepareDesktopUpdate(target, oldEntry, async () => {}, undefined, {});
  expect(await readFile(join(versionRoot, '.ready'), 'utf8')).toBe(target.sha256 + '\n');
}, 30000);

it('recovers a matching but damaged unready slot during concurrent updates', async () => {
  const {versionRoot, target, oldEntry} = await desktopBundle();
  const install = () => prepareDesktopUpdate(target, oldEntry, async () => {}, undefined, {});
  await install();
  await rm(join(versionRoot, '.ready'));
  const client = join(versionRoot, 'packages/dsh-integration/lib/client.js');
  await rm(client);
  const [first, second] = await Promise.all([install(), install()]);
  expect(first.versionRoot).toBe(second.versionRoot);
  await access(client);
  expect(await readFile(join(versionRoot, '.ready'), 'utf8')).toBe(target.sha256 + '\n');
}, 30000);

it.runIf(process.platform === 'win32')('preserves a native publisher finishing the slot while retirement is blocked', async () => {
  const {versionRoot, runtimeRoot, target, oldEntry} = await desktopBundle();
  const install = () => prepareDesktopUpdate(target, oldEntry, async () => {}, undefined, {});
  await install();
  const ready = join(versionRoot, '.ready');
  const client = join(versionRoot, 'packages/dsh-integration/lib/client.js');
  const verificationFailed = join(versionRoot, 'verify-failed');
  const nativeFile = join(versionRoot, 'native-publication');
  await rm(ready);
  await rm(client);
  const layout = join(runtimeRoot, 'layout.mjs');
  const observed = `if (process.argv[2] === 'verify') {
    const {writeFileSync} = await import('node:fs');
    process.on('exit', code => { if (code) writeFileSync(process.argv[3] + '/verify-failed', String(code)); });
  }`;
  await writeFile(layout, observed + '\n' + await readFile(layout, 'utf8'));

  const release = await holdFile(join(versionRoot, 'workspaces.json'));
  const update = install();
  try {
    await expect.poll(() => access(verificationFailed).then(() => true, () => false), { timeout: 5000 }).toBe(true);
    await delay(100);
    await writeFile(client, '');
    await writeFile(nativeFile, 'completed by native publisher');
    await writeFile(ready, target.sha256 + '\n');
  } finally {
    await release();
  }
  await update;
  expect(await readFile(nativeFile, 'utf8')).toBe('completed by native publisher');
}, 30000);
