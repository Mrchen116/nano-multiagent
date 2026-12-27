import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {verifiedInstaller} from './desktop-release.mjs';

const sha = 'a'.repeat(40);
const digest = data => createHash('sha256').update(data).digest('hex');

function fixture(version) {
  const exe = Buffer.from('fixture');
  const manifest = {version,source_commit:sha,platform:'desktop-win32-x64',
    installer:{sha256:digest(exe),size:exe.length}};
  const release = {tag_name:'v' + version,author:{login:'github-actions[bot]'},
    target_commitish:sha,prerelease:false,draft:false};
  const ref = {object:{type:'commit',sha}};
  const inputs = {manifest,release,ref,exe};
  inputs.read = path => {
    const json = Buffer.from(JSON.stringify(manifest));
    const asset = (name,id,bytes) => ({name,id,state:'uploaded',uploader:{login:'github-actions[bot]'},
      size:bytes.length,digest:'sha256:' + digest(bytes)});
    switch (path) {
      case 'releases/tags/v' + version:
        return JSON.stringify({...release,assets:[
          asset('manifest.desktop-win32-x64.json',1,json),asset('Crewden-Desktop-Setup-x64.exe',2,exe)
        ].map(a => ({...a,...inputs.assetOverride}))});
      case 'git/ref/tags/v' + version: return JSON.stringify(ref);
      case 'releases/assets/1': return inputs.badManifest ?? json;
      case 'releases/assets/2': return inputs.badExe ?? exe;
      default: throw Error('unexpected route');
    }
  };
  return inputs;
}

test('future stable versions resolve without a candidate allowlist',() => {
  for (const version of ['2.12.0','12.100.1']) {
    const f = fixture(version);
    assert.deepEqual(verifiedInstaller(version,sha,f.read),f.exe);
  }
});

test('reject URL, ref and short SHA inputs before any download',() => {
  for (const [version,source] of [['https://example.invalid',sha],['main',sha],['2.12.0','abc']]) {
    assert.throws(() => verifiedInstaller(version,source,() => { throw Error('network'); }),assert.AssertionError);
  }
});

test('reject non-official or inconsistent release, tag, manifest and binary',() => {
  for (const corrupt of [
    f => f.release.draft = true,
    f => f.release.prerelease = true,
    f => f.release.author.login = 'other',
    f => f.release.target_commitish = 'main',
    f => f.ref.object.sha = 'b'.repeat(40),
    f => f.assetOverride = {uploader:{login:'other'}},
    f => f.assetOverride = {digest:null},
    f => f.badManifest = Buffer.from('{}'),
    f => f.manifest.version = '2.12.1',
    f => f.manifest.platform = 'desktop-darwin-arm64',
    f => f.manifest.source_commit = 'b'.repeat(40),
    f => f.manifest.installer.sha256 = 'c'.repeat(64),
    f => f.manifest.installer.size++,
    f => f.badExe = Buffer.from('altered')
  ]) {
    const f = fixture('2.12.0');
    corrupt(f);
    assert.throws(() => verifiedInstaller('2.12.0',sha,f.read),assert.AssertionError);
  }
});
