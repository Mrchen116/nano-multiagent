/** Upload one built candidate, verify it anonymously, then promote its IM manifest.
 *
 * Inputs: verified CREWDEN_RELEASE_IM_IMAGE, RELEASE_VERSION=X.Y.Z, RELEASE_CHANGES and RELEASE_UPGRADE_NOTES.
 * Usage: node scripts/publish-node-release.mjs [candidate-directory]
 * Run from the clean source checkout matching the candidate, with release-authorized gh.
 * Existing Release tags are never updated; deployment is a separate operation.
 */
import { releaseCompose, resolveTarBin, verifyDesktopImage } from './release-im-image.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

// The workflow keeps this publisher outside the selected source checkout.
const root = process.cwd();
const directory = resolve(process.argv[2] ?? join(root, 'dist/node-release'));
const repository = 'Mrchen116/nano-multiagent';
const version = process.env.RELEASE_VERSION;
if (!version || !/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(version))
  throw new Error('RELEASE_VERSION must be an explicit X.Y.Z version (without v prefix)');
const macMode = process.env.MACOS_DISTRIBUTION ?? 'unnotarized';
if (!['unnotarized', 'developer-id-notarized'].includes(macMode))
  throw new Error('MACOS_DISTRIBUTION must be unnotarized or developer-id-notarized');
const macDisclosure = macMode === 'unnotarized' ? '未经 Apple 公证' : '已通过 Apple 公证';
const changes = process.env.RELEASE_CHANGES?.trim();
const upgradeNotes = process.env.RELEASE_UPGRADE_NOTES?.trim();
if (!changes || !upgradeNotes) throw new Error('RELEASE_CHANGES and RELEASE_UPGRADE_NOTES are required');
const candidate = JSON.parse(await readFile(join(directory, 'manifest.candidate.json'), 'utf8'));
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const tag = `v${version}`;
const base = `https://github.com/${repository}/releases/download/${tag}/`;
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
if (candidate.version !== revision || !/^[a-f0-9]{40}$/.test(revision)
  || !/^[a-f0-9]{64}$/.test(candidate.sha256) || candidate.package !== 'nano-node.tgz'
  || candidate.node_major !== 24 || candidate.pnpm_version !== '11.7.0'
  || candidate.download_url !== `https://github.com/${repository}/releases/download/node-${revision}/nano-node.tgz`)
  throw new Error('Candidate manifest must match this checkout and the fixed public Release asset');
const manifest = { ...candidate, version, source_commit: revision,
  download_url: base + 'nano-node.tgz' };
execFileSync('git', ['diff', '--quiet', 'HEAD', '--'], { cwd: root });
const archive = join(directory, candidate.package);
if (hash(await readFile(archive)) !== candidate.sha256) throw new Error('Candidate package checksum does not match');
const metadata = JSON.parse(execFileSync(resolveTarBin(), ['-xOf', archive, './.nano-release.json'], {encoding: 'utf8'}));
if (metadata.source_commit !== revision || metadata.updater_protocol !== 1 || metadata.data_epoch !== 1
    || candidate.source_commit !== revision || candidate.updater_protocol !== 1 || candidate.data_epoch !== 1)
  throw new Error('Candidate package metadata does not match the source and updater protocol');

async function checksum(path) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest('hex');
}

const splitPlatforms = [
  {platform: 'win32-x64', installer: 'Crewden-Setup-x64.exe', sourceScript: 'scripts/build-windows-installer.ps1'},
  {platform: 'desktop-darwin-arm64', installer: 'Crewden-Desktop-arm64.dmg', sourceScript: 'scripts/package-macos-desktop.py'},
  {platform: 'desktop-win32-x64', installer: 'Crewden-Desktop-Setup-x64.exe', sourceScript: 'scripts/build-desktop-windows.ps1'},
];

const image = process.env.CREWDEN_RELEASE_IM_IMAGE;
const compose = releaseCompose(await readFile(join(root, 'docker-compose.yml'), 'utf8'), image);
const composePath = join(directory, 'docker-compose.yml');
await writeFile(composePath, compose);
const extraAssets = [{name: 'docker-compose.yml', path: composePath, url: base + 'docker-compose.yml', sha256: hash(compose)}];
const promotedManifests = [];
for (const {platform, installer, sourceScript} of splitPlatforms) {
  const desktop = platform.startsWith('desktop-');
  const mac = platform === 'desktop-darwin-arm64';
  const family = desktop ? 'Desktop' : 'Windows';
  const detail = desktop ? ` (${platform})` : '';
  const sub = join(directory, desktop ? platform : 'windows');
  const manifestName = `manifest.${platform}.json`;
  const path = join(sub, manifestName);
  const selected = existsSync(path) ? JSON.parse(await readFile(path, 'utf8')) : null;
  if (!selected && (desktop || existsSync(join(root, sourceScript))))
    throw new Error(`The selected source requires its matching ${family} build${detail}`);
  if (!selected) continue;
  if (mac && selected.macos_distribution !== macMode)
    throw new Error(`macOS release requires the verified ${macMode} artifact; received ${selected.macos_distribution ?? 'unmarked'}`);

  const descriptorName = desktop ? `${platform}.json` : 'windows-x64.json';
  const archiveName = kind => desktop ? `desktop-${kind}-${platform.slice(8)}.tar.gz` : `windows-${kind}-x64.zip`;
  const protocols = desktop ? ['updater_protocol', 'data_epoch', 'shell_protocol'] : ['updater_protocol', 'data_epoch'];
  const validProtocol = desktop ? n => Number.isSafeInteger(n) && n >= 1 : n => n === 1;
  if (selected.package !== descriptorName || selected.platform !== platform
      || selected.version !== version || selected.source_commit !== revision
      || !protocols.every(key => validProtocol(selected[key]))
      || selected.node_major !== 24 || selected.pnpm_version !== '11.7.0'
      || selected.download_url !== base + descriptorName || selected.installer?.download_url !== base + installer)
    throw new Error(`${family} candidate${detail} does not match the requested release`);
  const descriptor = JSON.parse(await readFile(join(sub, descriptorName), 'utf8'));
  if (descriptor.version !== version || descriptor.source_commit !== revision
      || (!desktop && descriptor.launcher_protocol !== 1)
      || !protocols.every(key => descriptor[key] === selected[key])
      || descriptor.runtime?.name !== archiveName('runtime') || descriptor.app?.name !== archiveName('app'))
    throw new Error(`${family} descriptor${detail} has an incompatible source or asset layout`);
  for (const [name, asset] of [[descriptorName, selected], [installer, selected.installer],
      [descriptor.runtime.name, descriptor.runtime], [descriptor.app.name, descriptor.app]]) {
    const path = join(sub, name);
    if ((await stat(path)).size !== asset.size || await checksum(path) !== asset.sha256)
      throw new Error(`${family} asset failed size or SHA-256 verification: ${name}`);
    extraAssets.push({name, path, url: base + name, sha256: asset.sha256});
  }
  if (desktop) verifyDesktopImage(join(sub, descriptor.app.name), version, revision, image);
  promotedManifests.push({name: manifestName, payload: desktop ? {...selected, release_notes: changes.slice(0, 2000)} : selected});
}

const visibility = execFileSync('gh', ['repo', 'view', repository, '--json', 'visibility', '--jq', '.visibility'], { encoding: 'utf8' }).trim();
if (visibility !== 'PUBLIC') throw new Error('Installer releases require a public repository');
const notes = [
  '## 本版变化', changes,
  '## 升级说明', upgradeNotes,
  '## 安装包与校验', [
    `- 安装包 [${candidate.package}](${manifest.download_url})`,
    `- 源码提交 [\`${revision}\`](https://github.com/${repository}/commit/${revision})`,
    `- SHA-256 \`${candidate.sha256}\``,
    `- Docker IM \`${image}\``,
    ...extraAssets.map(({name, url, sha256}) => `- [${name}](${url})${name === 'Crewden-Desktop-arm64.dmg' ? '（' + macDisclosure + '）' : ''} SHA-256 \`${sha256}\``),
  ].join('\n'),
].join('\n\n');
// gh release create fails if this tag already has a Release; never use upload --clobber.
execFileSync('gh', ['release', 'create', tag, archive, ...extraAssets.map(asset => asset.path), '--repo', repository, '--target', revision,
  '--title', `Nano Node v${version}`, '--notes', notes], { stdio: 'inherit' });
const temporary = await mkdtemp(join(directory, '.verify-'));
try {
  // Disable curl config so publisher credentials cannot mask anonymous access failures.
  for (const asset of [{name: candidate.package, url: manifest.download_url, sha256: candidate.sha256}, ...extraAssets]) {
    const downloaded = join(temporary, asset.name);
    execFileSync('curl', ['--disable', '--fail', '--location', '--silent', '--show-error', '--retry', '2',
      '--proto', '=https', '--proto-redir', '=https', asset.url, '-o', downloaded], { stdio: 'inherit' });
    if (await checksum(downloaded) !== asset.sha256)
      throw new Error(`Anonymous Release download checksum does not match: ${asset.name}`);
  }
  const verified = join(temporary, 'manifest.json');
  const uploadedManifests = [join(directory, 'manifest.json')];
  await writeFile(verified, JSON.stringify(manifest, null, 2) + '\n');
  await rename(verified, join(directory, 'manifest.json'));
  for (const item of promotedManifests) {
    await writeFile(join(temporary, item.name), JSON.stringify(item.payload, null, 2) + '\n');
    const dest = join(directory, item.name);
    await rename(join(temporary, item.name), dest);
    uploadedManifests.push(dest);
  }
  // Upload verified manifests only after anonymous asset downloads and SHA-256 checks succeed.
  execFileSync('gh', ['release', 'upload', tag, ...uploadedManifests, '--repo', repository], { stdio: 'inherit' });
  console.log(`Verified IM manifest ready: ${join(directory, 'manifest.json')}`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
