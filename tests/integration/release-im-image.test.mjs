import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { releaseCompose, resolveTarBin, verifyDesktopImage, verifyImage } from '../../scripts/release-im-image.mjs';

const version = '3.0.1';
const revision = 'a'.repeat(40);
const repository = 'ghcr.io/mrchen116/crewden-im';
const labels = {
  'org.opencontainers.image.version': version,
  'org.opencontainers.image.revision': revision,
  'org.opencontainers.image.source': 'https://github.com/Mrchen116/nano-multiagent',
};
function registry(architectures, overrides = {}) {
  const manifests = architectures.map(architecture => ({
    platform: {os: 'linux', architecture}, digest: 'sha256:' + architecture,
  }));
  return (flag, ref) => {
    if (flag === '--raw') {
      assert.equal(ref, repository + ':' + version);
      return JSON.stringify({manifests});
    }
    assert.equal(flag, '--config');
    const child = manifests.find(m => ref === repository + '@' + m.digest);
    const changed = child.platform.architecture === 'arm64' ? overrides : {};
    return JSON.stringify({...child.platform, config: {Labels: {...labels, ...changed}}});
  };
}

test('manual validation keeps the entire image tag as its OCI version', t => {
  const workflow = readFileSync('.github/workflows/docker-im.yml', 'utf8');
  const script = workflow.split('id: tags')[1].split('run: |')[1].split('\n      - name:')[0];
  const dir = mkdtempSync(join(tmpdir(), 'test-im-tags-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const file = join(dir, 'output');
  execFileSync('bash', ['-ec', script], {
    env: {
      EVENT_NAME: 'workflow_dispatch', VALIDATION_ONLY: 'true', SHORT_SHA: revision,
      REGISTRY: 'ghcr.io', IMAGE_NAME: 'mrchen116/crewden-im', GITHUB_OUTPUT: file,
    },
  });
  const output = readFileSync(file, 'utf8');
  assert.ok(output.includes('tags=' + repository + ':validation-aaaaaaa\n'));
  assert.ok(output.includes('version=validation-aaaaaaa\n'));
});

test('both published Linux platforms must match the exact release source', () => {
  assert.throws(() => verifyImage(version, revision, registry(['amd64'])), /arm64/);
  for (const key of Object.keys(labels))
    assert.throws(() => verifyImage(version, revision, registry(['amd64', 'arm64'], {[key]: 'wrong'})), /does not match/);
});

test('release Compose and both desktop archives require the same pinned image', t => {
  const image = verifyImage(version, revision, registry(['amd64', 'arm64']));
  const template = readFileSync('docker-compose.yml', 'utf8');
  assert.match(image, /^ghcr\.io\/mrchen116\/crewden-im@sha256:[0-9a-f]{64}$/);
  assert.ok(releaseCompose(template, image).includes('${CREWDEN_IM_IMAGE:-' + image + '}'));
  assert.throws(() => releaseCompose(template, repository + ':latest'));
  const dir = mkdtempSync(join(tmpdir(), 'test-im-image-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const archive = join(dir, 'desktop.tar.gz');
  writeFileSync(join(dir, '.nano-release.json'), JSON.stringify({version, source_commit: revision, im_image: image}));
  execFileSync('tar', ['-czf', archive, '-C', dir, '.nano-release.json']);
  verifyDesktopImage(archive, version, revision, image);
  assert.throws(() => verifyDesktopImage(archive, '3.0.2', revision, image));
  assert.throws(() => verifyDesktopImage(archive, version, revision, repository + ':latest'));
});

test('resolveTarBin selects Windows System32 bsdtar on win32 and bare tar elsewhere', () => {
  assert.equal(
    resolveTarBin('win32', p => p === 'C:\\Windows\\System32\\tar.exe', 'C:\\Windows'),
    'C:\\Windows\\System32\\tar.exe',
  );
  assert.equal(
    resolveTarBin('win32', p => p === 'D:\\Windows\\System32\\tar.exe', 'D:\\Windows\\'),
    'D:\\Windows\\System32\\tar.exe',
  );
  assert.equal(resolveTarBin('win32', () => false, 'C:\\Windows'), 'tar');
  assert.equal(resolveTarBin('darwin', () => true, 'C:\\Windows'), 'tar');
  assert.equal(resolveTarBin('linux', () => true, 'C:\\Windows'), 'tar');

  for (const scriptPath of ['scripts/build-node-release.mjs', 'scripts/publish-node-release.mjs']) {
    const source = readFileSync(scriptPath, 'utf8');
    assert.ok(source.includes('resolveTarBin'), `${scriptPath} must resolve tar via resolveTarBin`);
    assert.ok(!source.includes("execFileSync('tar'"), `${scriptPath} must not call bare tar`);
  }
});
