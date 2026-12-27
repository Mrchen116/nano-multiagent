import { createServer } from 'node:http';
import { execFile, spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { downloadCommand, releaseEnvironment, releasePreload } from './release-fixture.js';
import { expect, it } from 'vitest';
import { installedPackageManager, loadNodeRelease } from '../src/release.js';
import { installRelease, prepareDesktopUpdate } from '../src/update-worker.js';
import { NodeUpdater, updatePath, type UpdateLease } from '../src/node-updater.js';
import { atomicPrivate, processBirth } from '../src/lifecycle.js';
import type { NodeConfiguration } from '../src/configuration.js';
import type { ReleaseManifest } from '@nano/product-contracts';
import { DESKTOP_SHELL_PROTOCOL } from '@nano/product-contracts/node-update';
const manifest = (): ReleaseManifest => ({version: '1.2.3', source_commit: 'a'.repeat(40), sha256: 'b'.repeat(64),
  download_url: 'https://github.com/Mrchen116/nano-multiagent/releases/download/v1.2.3/nano-node.tgz',
  package: 'nano-node.tgz', node_major: 24, pnpm_version: '11.7.0', updater_protocol: 1, data_epoch: 1});

it.each([
  ['desktop-win32-x64', DESKTOP_SHELL_PROTOCOL['desktop-win32-x64'], 'Crewden-Desktop-Setup-x64.exe'],
  ['desktop-darwin-arm64', DESKTOP_SHELL_PROTOCOL['desktop-darwin-arm64'], 'Crewden-Desktop-arm64.dmg'],
] as const)('accepts same-generation managed updates for %s and refuses another shell generation', async (platform, protocol, installerName) => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-generation-'));
  try {
    const descriptor = platform + '.json';
    const base = 'https://github.com/Mrchen116/nano-multiagent/releases/download/v1.2.3/';
    const target = {...manifest(), platform, package: descriptor, download_url: base + descriptor,
      size: 12, shell_protocol: protocol, installer: {download_url: base + installerName, size: 20, sha256: 'e'.repeat(64)}} as ReleaseManifest;
    const versionRoot = join(root, 'versions', target.sha256);
    await mkdir(join(versionRoot, 'apps/node/lib'), {recursive: true});
    await writeFile(join(versionRoot, 'apps/node/lib/cli.js'), '');
    await writeFile(join(versionRoot, '.ready'), `${target.sha256}\n`);
    await writeFile(join(versionRoot, '.release-manifest.json'), JSON.stringify(target));
    await writeFile(join(versionRoot, '.nano-release.json'), JSON.stringify(target));
    const oldEntry = join(root, 'versions/old/apps/node/lib/cli.js');
    await expect(prepareDesktopUpdate(target, oldEntry, async () => {}, undefined, {})).resolves.toMatchObject({versionRoot});
    await expect(prepareDesktopUpdate({...target, shell_protocol: protocol + 1} as ReleaseManifest,
      oldEntry, async () => {}, undefined, {})).rejects.toThrow('Incompatible desktop release');
  } finally { await rm(root, {recursive: true, force: true}); }
});

it('distinguishes source installs and refuses mismatched managed package identity', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nano-release-'));
  try {
    expect(await loadNodeRelease(root)).toEqual({kind: 'source', version: 'source'});
    expect(installedPackageManager(await loadNodeRelease(root), root)).toBeUndefined();
    await writeFile(join(root, '.release-manifest.json'), JSON.stringify(manifest()));
    await writeFile(join(root, '.nano-release.json'), JSON.stringify({source_commit: 'c'.repeat(40), updater_protocol: 1, data_epoch: 1}));
    await expect(loadNodeRelease(root)).rejects.toThrow('metadata');
    await writeFile(join(root, '.nano-release.json'), JSON.stringify({source_commit: 'a'.repeat(40), updater_protocol: 1, data_epoch: 1}));
    expect(await loadNodeRelease(root)).toMatchObject({kind: 'managed', version: '1.2.3', sha256: 'b'.repeat(64)});
  } finally { await rm(root, {recursive: true, force: true}); }
});

it('registers the Windows descriptor identity and resolves private pnpm within its runtime', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nano-windows-release-'));
  const release = manifest();
  const base = release.download_url.slice(0, release.download_url.lastIndexOf('/') + 1);
  const windows: ReleaseManifest = {
    ...release, platform: 'win32-x64', package: 'windows-x64.json', size: 1200,
    download_url: base + 'windows-x64.json',
    installer: {size: 2000, sha256: 'c'.repeat(64), download_url: base + 'Crewden-Setup-x64.exe'},
  };
  try {
    await writeFile(join(root, '.release-manifest.json'), JSON.stringify(windows));
    await writeFile(join(root, '.nano-release.json'), JSON.stringify({
      source_commit: release.source_commit, updater_protocol: 1, data_epoch: 1,
    }));
    const actual = await loadNodeRelease(root);
    expect(actual).toMatchObject({kind: 'managed', platform: 'win32-x64', sha256: windows.sha256});
    expect(installedPackageManager(actual, root)?.args).toEqual([join(root, 'runtime/tooling/node_modules/pnpm/bin/pnpm.cjs')]);
    await expect(installRelease(windows, root, async () => {})).rejects.toThrow('Incompatible');
  } finally { await rm(root, {recursive: true, force: true}); }
});

it('verifies fixed HTTPS download and build metadata before dependency installation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nano-download-'));
  const install = async (target: ReleaseManifest) => {
    const {stdout} = await promisify(execFile)(process.execPath, [
      ...releasePreload, '--input-type=module', '-e', `
        import {installRelease} from './apps/node/lib/update-worker.js';
        console.log(await installRelease(JSON.parse(process.argv[1]), process.argv[2], async () => {}));
      `, JSON.stringify(target), root,
    ], {env: releaseEnvironment(root)});
    return stdout.trim();
  };
  try {
    const payload = join(root, 'payload');
    await mkdir(payload); await mkdir(join(root, 'tooling/node_modules/pnpm/bin'), {recursive: true});
    await writeFile(join(payload, '.nano-release.json'), JSON.stringify({source_commit: 'a'.repeat(40), updater_protocol: 1, data_epoch: 1}));
    await writeFile(join(payload, 'package.json'), '{}');
    const archive = join(root, 'fixture.tgz'); execFileSync('tar', ['-czf', archive, '-C', payload, '.']);
    const target = {...manifest(), sha256: createHash('sha256').update(await readFile(archive)).digest('hex')};
    await writeFile(join(root, 'tooling/node_modules/pnpm/bin/pnpm.cjs'), 'require("fs").writeFileSync("dependency-installed", "yes")');
    await expect(install(target)).rejects.toThrow('Missing release fixture: curl');
    await downloadCommand(root, target.download_url, archive);
    const installed = await install(target);
    expect(await readFile(join(installed, 'dependency-installed'), 'utf8')).toBe('yes');
    const release = await loadNodeRelease(installed);
    expect(release).toMatchObject({sha256: target.sha256});
    const manager = installedPackageManager(release, installed)!;
    await rm(join(installed, 'dependency-installed'));
    execFileSync(manager.command, [...manager.args, '--version'], {cwd: installed, env: {PATH: '', ...manager.env}});
    expect(await readFile(join(installed, 'dependency-installed'), 'utf8')).toBe('yes');
    await expect(install({...target, sha256: 'c'.repeat(64)})).rejects.toThrow('checksum');
    await expect(install({...target, download_url: 'https://attacker.example/package'})).rejects.toThrow('Incompatible');
  } finally { await rm(root, {recursive: true, force: true}); }
});

it('releases a prepared barrier after real worker death without launching replacement work', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nano-update-lease-'));
  const worker = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {stdio: 'ignore'});
  await new Promise(resolve => worker.once('spawn', resolve));
  let prepare = 0, resume = 0;
  const reports: Record<string, unknown>[] = [];
  const server = createServer((req, res) => { let text = ''; req.on('data', b => text += b); req.on('end', () => {
    reports.push(JSON.parse(text)); res.setHeader('Content-Type', 'application/json'); res.end('{}');
  }); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as {port: number}).port;
  const config = {path: join(root, 'config.yaml'), value: {node: {node_id: 'test'}, im_service: {url: `http://127.0.0.1:${port}`, token: 'test'}}} as NodeConfiguration;
  const updater = new NodeUpdater(config, {prepare: async () => {prepare++; return true;}, resume: async () => {resume++;}});
  try {
    const lease: UpdateLease = {operation_id: 'op', worker_pid: worker.pid!, worker_birth: (await processBirth(worker.pid!))!, heartbeat: Date.now(), state: 'waiting', command: 'prepare', sequence: 1};
    await atomicPrivate(updatePath(config.path), lease);
    await updater.start();
    expect(prepare).toBe(1);
    expect(JSON.parse(await readFile(updatePath(config.path, '.node-update-handoff.json'), 'utf8')).ready).toBe(true);
    worker.kill('SIGKILL');
    await expect.poll(() => reports.length, {timeout: 4000}).toBe(1);
    expect(resume).toBe(1);
    expect(reports[0]).toMatchObject({action: 'terminal', state: 'interrupted', resumed: true});
    await expect(readFile(updatePath(config.path, '.node-update-handoff.json'))).rejects.toThrow();
    expect(prepare).toBe(1);
  } finally { await updater.close(); worker.kill(); server.close(); await rm(root, {recursive: true, force: true}); }
});
