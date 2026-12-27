import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {writeFileSync} from 'node:fs';

const installer = 'Crewden-Desktop-Setup-x64.exe';
const bot = 'github-actions[bot]';

function github(path,binary) {
  const args = ['api','--hostname','github.com','repos/Mrchen116/nano-multiagent/' + path];
  if (binary) args.push('-H','Accept: application/octet-stream');
  return execFileSync('gh',args,{maxBuffer:512 * 1024 * 1024});
}

// Derive both downloads from release metadata. Never follow a URL in the manifest.
export function verifiedInstaller(version,sha,read = github) {
  assert.match(version,/^\d+\.\d+\.\d+$/);
  assert.match(sha,/^[a-f0-9]{40}$/);
  const tag = 'v' + version;
  const release = JSON.parse(read('releases/tags/' + tag));
  assert.equal(release.tag_name,tag);
  assert.equal(release.draft,false);
  assert.equal(release.prerelease,false);
  assert.equal(release.author.login,bot);
  assert.equal(release.target_commitish,sha);
  const ref = JSON.parse(read('git/ref/tags/' + tag));
  assert.equal(ref.object.type,'commit');
  assert.equal(ref.object.sha,sha);

  function download(name) {
    const asset = release.assets.find(a => a.name === name);
    assert.equal(asset.uploader.login,bot);
    assert.equal(asset.state,'uploaded');
    assert(Number.isSafeInteger(asset.id));
    const bytes = read('releases/assets/' + asset.id,true);
    const digest = createHash('sha256').update(bytes).digest('hex');
    assert.equal(asset.size,bytes.length);
    assert.equal(asset.digest,'sha256:' + digest);
    return {bytes,digest};
  }

  const manifest = JSON.parse(download('manifest.desktop-win32-x64.json').bytes);
  assert.equal(manifest.platform,'desktop-win32-x64');
  assert.equal(manifest.version,version);
  assert.equal(manifest.source_commit,sha);
  const file = download(installer);
  assert.equal(manifest.installer.sha256,file.digest);
  assert.equal(manifest.installer.size,file.bytes.length);
  return file.bytes;
}

if (import.meta.main) {
  const bytes = verifiedInstaller(process.env.RELEASE_VERSION,process.env.SOURCE_SHA);
  writeFileSync(installer,bytes,{flag:'wx'});
}
