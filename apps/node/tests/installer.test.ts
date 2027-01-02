import { mkdtemp, mkdir, readFile, writeFile, chmod, rm, access, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';

// Git Bash translates POSIX arguments for Windows Node. Establish PATH inside
// Bash so a drive letter cannot split the fixture directory or bypass curl.
function runInstaller(home: string, script: string) {
  const bash = process.platform === 'win32' ? join(process.env.ProgramFiles!, 'Git/bin/bash.exe') : '/bin/bash';
  const result = spawnSync(bash, ['--noprofile', '--norc', '-ec', `
    export PATH="$PWD/bin:/usr/bin:/bin"
    export NANO_INSTALL_ROOT="$PWD/nano"
    test "$(command -v curl)" = "$PWD/bin/curl"
    test "$(command -v npm)" = "$PWD/bin/npm"
    exec /bin/bash "$1"
  `, 'installer', script], {
    cwd: home, encoding: 'utf8', env: { ...process.env, TEST_NODE: process.execPath.replaceAll('\\', '/') },
  });
  if (result.error) throw result.error;
  expect(result.signal).toBeNull();
  return result;
}

it('retries interrupted runtime extraction without accepting a partial node executable', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-installer-'));
  try {
    const bin = join(home, 'bin'); await mkdir(bin);
    const fullTemplate = (await readFile(new URL('../../im-server/assets/install.sh', import.meta.url), 'utf8'))
      .replace('__NANO_ORIGIN__', "'https://im.test'")
      .replace('__NANO_RELEASE_MODE__', "'official'")
      .replace('__NANO_OFFLINE_PLATFORMS__', "''")
      .replace('__NANO_ALLOW_PRIVATE_HTTP_DOWNLOAD__', "'0'");
    const onlineMarker = "echo '1/4 Preparing the computer runtime…'";
    const markerIdx = fullTemplate.indexOf(onlineMarker);
    const exportIdx = fullTemplate.indexOf('export PATH=', markerIdx);
    const script = fullTemplate.slice(0, exportIdx) + '\n"$NANO_NODE" --version\n"$NANO_NODE_DIR/bin/npm" --version\nfi\n';
    const path = join(home, 'runtime.sh'); await writeFile(path, script);
    const helpers: Record<string, string> = {
      node: 'exit 1', npm: 'exit 1',
      ...(process.platform === 'win32' ? { uname: 'case "$1" in -s) echo Linux;; -m) echo x86_64;; esac' } : {}),
      curl: 'while [ "$1" != "-o" ]; do shift; done; shift; case "$1" in *node-sums) echo "fixture node-v24.0.0-$(uname -s | tr A-Z a-z)-$(uname -m | sed s/x86_64/x64/).tar.gz" > "$1";; *) echo archive > "$1";; esac',
      shasum: 'echo "fixture $3"',
      tar: 'while [ "$1" != "-C" ]; do shift; done; shift; dest="$1/node-v24.0.0-$(uname -s | tr A-Z a-z)-$(uname -m | sed s/x86_64/x64/)"; mkdir -p "$dest/bin"; printf "#!/bin/sh\\nexit 0\\n" > "$dest/bin/node"; chmod +x "$dest/bin/node"; if [ ! -f "$NANO_INSTALL_ROOT/extraction-attempted" ]; then touch "$NANO_INSTALL_ROOT/extraction-attempted"; exit 1; fi; cp "$dest/bin/node" "$dest/bin/npm"',
    };
    for (const [name, content] of Object.entries(helpers)) { await writeFile(join(bin, name), `#!/bin/sh\n${content}\n`); await chmod(join(bin, name), 0o700); }
    const first = runInstaller(home, 'runtime.sh');
    expect(first.status).not.toBe(0);
    expect(first.stderr).toContain('Run the same command');
    const second = runInstaller(home, 'runtime.sh');
    expect(second.status, second.stderr).toBe(0);
    await access(join(home, 'nano', 'extraction-attempted'));
  } finally { await rm(home, {recursive: true, force: true}); }
});


async function releaseFixture(version = '0.2.0', withCuaDriver = false) {
  const home = await mkdtemp(join(tmpdir(), 'nano-release-install-'));
  const root = join(home, 'nano');
  const bin = join(home, 'bin');
  const payload = join(home, 'payload');
  await mkdir(bin);
  await mkdir(join(payload, 'apps/node/lib'), { recursive: true });
  await writeFile(join(payload, 'apps/node/lib/cli.js'), 'require("node:fs").appendFileSync(process.env.NANO_INSTALL_ROOT+"/setup-calls", JSON.stringify(process.argv.slice(2))+"\\n")');
  await mkdir(join(root, 'tooling/node_modules/pnpm/bin'), { recursive: true });
  await writeFile(join(root, 'tooling/node_modules/pnpm/bin/pnpm.cjs'), '');
  await mkdir(join(root, 'releases/previous'), { recursive: true });
  await writeFile(join(root, 'releases/previous/.installed'), 'old version');
  await writeFile(join(root, 'config.yaml'), 'node_id: retained\ntoken: retained\n');
  const cuaUrl = 'https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.87.0/_install-rust.sh';
  const cuaCommonUrl = 'https://raw.githubusercontent.com/trycua/cua/cua-driver-rs-v0.87.0/libs/cua-driver/scripts/_install-common.sh';
  const cuaExecutable = join(home, 'CuaDriver.app/Contents/MacOS/cua-driver');
  const cuaCommon = 'CUA_COMMON_LOADED=1\n';
  const cuaInstaller = `test "$CUA_DRIVER_RS_VERSION" = 0.87.0 || exit 1
test "$CUA_DRIVER_NO_CONNECT" = 1 || exit 1
test "$CUA_DRIVER_NO_TEST" = 1 || exit 1
test "$1" = --no-modify-path || exit 1
test "$2" = --no-connect || exit 1
test "$3" = --no-test || exit 1
. "$(dirname "$0")/_install-common.sh" || exit 1
test "$CUA_COMMON_LOADED" = 1 || exit 1
driver="$NANO_INSTALL_ROOT/../CuaDriver.app/Contents/MacOS/cua-driver"
mkdir -p "$(dirname "$driver")"
printf '#!/bin/sh\\nexit 0\\n' > "$driver"
chmod +x "$driver"
`;
  if (withCuaDriver) {
    const skill = join(payload, 'packages/personal-assistant/assets/skills/nano-computer-use');
    await mkdir(skill, { recursive: true });
    await writeFile(join(skill, 'SKILL.md'), 'fixture skill');
    await writeFile(join(bin, 'uname'), '#!/bin/sh\ncase "$1" in -s) echo Darwin;; -m) echo arm64;; *) echo Darwin;; esac\n', { mode: 0o700 });
  }
  const archive = join(home, 'package.tgz');
  // GNU tar from Git Bash interprets a drive colon as a remote archive.
  const packed = spawnSync('tar', ['-czf', 'package.tgz', '-C', 'payload', '.'], {cwd: home, encoding: 'utf8'});
  if (packed.error) throw packed.error;
  expect(packed.status, packed.stderr).toBe(0);
  const sha256 = createHash('sha256').update(await readFile(archive)).digest('hex');
  const url = `https://github.com/Mrchen116/nano-multiagent/releases/download/${version.length === 40 ? `node-${version}` : `v${version}`}/nano-node.tgz`;
  const manifest = { version, source_commit: 'a'.repeat(40), sha256, download_url: url, package: 'nano-node.tgz', node_major: 24, pnpm_version: '11.7.0' };
  await writeFile(join(home, 'manifest.json'), JSON.stringify(manifest));
  // Only this test process replaces curl. Production accepts no download-source override.
  await writeFile(join(bin, 'node'), '#!/bin/sh\nexec "$TEST_NODE" "$@"\n', { mode: 0o700 });
  await writeFile(join(bin, 'npm'), '#!/bin/sh\nexit 99\n', { mode: 0o700 });
  await writeFile(join(bin, 'curl'), '#!/bin/sh\nexec node "$NANO_INSTALL_ROOT/../curl.cjs" "$@"\n', { mode: 0o700 });
  await writeFile(join(home, 'curl.cjs'), `
const fs = require('node:fs');
const args = process.argv.slice(2), url = args.find(x => x.startsWith('https://'));
fs.appendFileSync(${JSON.stringify(join(home, 'downloads'))}, url+'\\n');
const output = args[args.indexOf('-o')+1];
if (url === 'https://im.test/install/manifest.json') fs.copyFileSync(${JSON.stringify(join(home, 'manifest.json'))}, output);
else if (url === ${JSON.stringify(url)}) {
  if (fs.existsSync(${JSON.stringify(join(home, 'fail-download'))})) process.exit(22);
  fs.copyFileSync(${JSON.stringify(archive)}, output);
} else if (${withCuaDriver} && url === ${JSON.stringify(cuaUrl)}) {
  fs.writeFileSync(output, ${JSON.stringify(cuaInstaller)});
} else if (${withCuaDriver} && url === ${JSON.stringify(cuaCommonUrl)}) {
  fs.writeFileSync(output, ${JSON.stringify(cuaCommon)});
} else process.exit(99);
`);
  const script = join(home, 'install.sh');
  const template = (await readFile(new URL('../../im-server/assets/install.sh', import.meta.url), 'utf8'))
    .replace('__NANO_ORIGIN__', "'https://im.test'")
    .replace('__NANO_RELEASE_MODE__', "'official'")
    .replace('__NANO_OFFLINE_PLATFORMS__', "''")
    .replace('__NANO_ALLOW_PRIVATE_HTTP_DOWNLOAD__', "'0'");
  await writeFile(script, withCuaDriver ? template
    .replaceAll('/Applications/CuaDriver.app/Contents/MacOS/cua-driver', '"$NANO_INSTALL_ROOT/../CuaDriver.app/Contents/MacOS/cua-driver"')
    .replace('ca37a24099afa2f0e91e9aca4e434ed7d11f183cccb1828fe22e750183005440', createHash('sha256').update(cuaInstaller).digest('hex'))
    .replace('6479f2d41d70f5e72d255bcba62dd3e639abc82fe7451456e382d9a1a5711552', createHash('sha256').update(cuaCommon).digest('hex'))
    : template);
  const run = () => runInstaller(home, 'install.sh');
  return { home, root, archive, manifest, run, cuaUrl, cuaCommonUrl, cuaExecutable };
}

it('installs the pinned macOS driver for the packaged skill and reuses it on reinstall', async () => {
  const f = await releaseFixture('0.2.0', true);
  try {
    const first = f.run();
    expect(first.status, first.stderr).toBe(0);
    await access(f.cuaExecutable);
    const again = f.run();
    expect(again.status, again.stderr).toBe(0);
    const downloads = (await readFile(join(f.home, 'downloads'), 'utf8')).split('\n');
    expect(downloads.filter(url => url === f.cuaUrl || url === f.cuaCommonUrl)).toEqual([f.cuaUrl, f.cuaCommonUrl]);
  } finally { await rm(f.home, { recursive: true, force: true }); }
});

it.each(['0.2.0', 'a'.repeat(40)])('downloads pinned version %s and preserves existing files on reinstall', async (version) => {
  const f = await releaseFixture(version);
  try {
    const first = f.run();
    expect(first.status, first.stderr).toBe(0);
    const again = f.run();
    expect(again.status, again.stderr).toBe(0);
    expect((await readFile(join(f.home, 'downloads'), 'utf8')).split('\n').filter(Boolean)).toEqual([
      'https://im.test/install/manifest.json', f.manifest.download_url, 'https://im.test/install/manifest.json',
    ]);
    expect(await readFile(join(f.root, 'config.yaml'), 'utf8')).toBe('node_id: retained\ntoken: retained\n');
    expect(await readFile(join(f.root, 'releases/previous/.installed'), 'utf8')).toBe('old version');
    expect(await readdir(join(f.root, 'downloads'))).toEqual([]);
    expect(await readFile(join(f.root, 'setup-calls'), 'utf8')).toContain('["setup","--im-service-url","https://im.test"]');
  } finally { await rm(f.home, { recursive: true, force: true }); }
});

it.each(['checksum', 'download', 'manifest'])('preserves the old installation when %s verification fails', async (failure) => {
  const f = await releaseFixture();
  try {
    if (failure === 'checksum') await writeFile(f.archive, 'damaged bytes');
    if (failure === 'download') await writeFile(join(f.home, 'fail-download'), '');
    if (failure === 'manifest') await writeFile(join(f.home, 'manifest.json'), JSON.stringify({ ...f.manifest, download_url: 'https://attacker.test/nano-node.tgz' }));
    const result = f.run();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/retry|again/i);
    expect(result.stderr).toContain({
      checksum: 'Download verification failed',
      download: 'GitHub package download failed',
      manifest: 'Invalid installation manifest',
    }[failure]);
    expect(await readdir(join(f.root, 'releases'))).toEqual(['previous']);
    expect(await readFile(join(f.root, 'config.yaml'), 'utf8')).toBe('node_id: retained\ntoken: retained\n');
    expect(await readdir(join(f.root, 'downloads'))).toEqual([]);
    await expect(access(join(f.root, 'setup-calls'))).rejects.toThrow();
    const downloads = await readFile(join(f.home, 'downloads'), 'utf8');
    expect(downloads).not.toContain('/latest/');
    expect(downloads).not.toContain('https://im.test/install/nano-node.tgz');
  } finally { await rm(f.home, { recursive: true, force: true }); }
});

it('installs offline self-contained headless archives without preinstalled node/python, rejects unpublished arch, and enforces --max-redirs 0 on private HTTP', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-offline-install-'));
  try {
    const root = join(home, 'nano');
    const bin = join(home, 'bin');
    const rtStage = join(home, 'rt-stage');
    const appStage = join(home, 'app-stage');
    await mkdir(bin, { recursive: true });
    await mkdir(join(rtStage, 'bin'), { recursive: true });
    await mkdir(join(appStage, 'apps/node/lib'), { recursive: true });

    // Bundled Node wrapper pointing to current test Node (host PATH has NO node/python3!).
    await writeFile(join(rtStage, 'bin/node'), `#!/bin/sh\nexec "${process.execPath.replaceAll('\\', '/')}" "$@"\n`, { mode: 0o755 });
    await writeFile(join(rtStage, 'layout.mjs'), `
import { cpSync, mkdirSync, symlinkSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
const [action, stage, finalDir, runtimeDir, appDir] = process.argv.slice(2);
if (action === 'runtime') {
  // no-op for fixture
} else if (action === 'version') {
  cpSync(appDir, stage, { recursive: true });
  symlinkSync(resolve(runtimeDir), join(stage, 'runtime'), 'dir');
} else if (action === 'verify') {
  if (!existsSync(join(stage, 'apps/node/lib/cli.js'))) process.exit(2);
}
`);
    await writeFile(join(appStage, 'apps/node/lib/cli.js'), `
const fs = require('node:fs');
fs.appendFileSync(process.env.NANO_INSTALL_ROOT + '/offline-setup-calls', JSON.stringify(process.argv.slice(2)) + '\\n');
`);
    const version = '2.3.0';
    const commit = 'a'.repeat(40);
    const origin = 'http://192.168.10.20:8011';
    const trustedRoot = `${origin}/downloads/`;
    const base = `${trustedRoot}v${version}/`;
    await writeFile(join(appStage, '.nano-release.json'), JSON.stringify({
      version, source_commit: commit, updater_protocol: 1, data_epoch: 1,
      trusted_release_base_url: trustedRoot, allow_private_http_release_base: true,
    }));

    const runtimeArchive = join(home, 'headless-runtime-linux-x64.tar.gz');
    const appArchive = join(home, 'headless-app-linux-x64.tar.gz');
    expect(spawnSync('tar', ['-czf', runtimeArchive, '-C', rtStage, '.']).status).toBe(0);
    expect(spawnSync('tar', ['-czf', appArchive, '-C', appStage, '.']).status).toBe(0);

    const runtimeBytes = await readFile(runtimeArchive);
    const appBytes = await readFile(appArchive);
    const runtimeSha = createHash('sha256').update(runtimeBytes).digest('hex');
    const appSha = createHash('sha256').update(appBytes).digest('hex');
    // Put "app" BEFORE "runtime" (sorted keys, matching build-headless-archives.py) to verify Stage 1 awk extracts runtime block, not app!
    const descriptorObj = {
      app: { download_url: base + 'headless-app-linux-x64.tar.gz', name: 'headless-app-linux-x64.tar.gz', sha256: appSha, size: appBytes.length },
      data_epoch: 1,
      runtime: { download_url: base + 'headless-runtime-linux-x64.tar.gz', name: 'headless-runtime-linux-x64.tar.gz', sha256: runtimeSha, size: runtimeBytes.length },
      source_commit: commit,
      updater_protocol: 1,
      version,
    };
    const descriptorBytes = Buffer.from(JSON.stringify(descriptorObj, null, 2) + '\n', 'utf8');
    const descSha = createHash('sha256').update(descriptorBytes).digest('hex');
    const manifestObj = {
      version, source_commit: commit, sha256: descSha, size: descriptorBytes.length,
      node_major: 24, pnpm_version: '11.7.0', updater_protocol: 1, data_epoch: 1,
      platform: 'headless-linux-x64', package: 'headless-linux-x64.json',
      release_base_url: base, download_url: base + 'headless-linux-x64.json',
    };
    await writeFile(join(home, 'manifest.headless-linux-x64.json'), JSON.stringify(manifestObj));
    await writeFile(join(home, 'headless-linux-x64.json'), descriptorBytes);

    // Fake uname to simulate Linux x86_64 first, then Darwin arm64 (unpublished).
    await writeFile(join(bin, 'uname'), '#!/bin/sh\ncase "$1" in -s) echo "${FAKE_UNAME_S:-Linux}";; -m) echo "${FAKE_UNAME_M:-x86_64}";; esac\n', { mode: 0o755 });
    // Strict curl shim recording every URL + verifying --max-redirs 0 and absence of --location on private HTTP!
    await writeFile(join(home, 'curl-offline.cjs'), `
const fs = require('node:fs');
const args = process.argv.slice(2);
const url = args.find(x => x.startsWith('http://') || x.startsWith('https://'));
const out = args[args.indexOf('-o') + 1];
fs.appendFileSync(${JSON.stringify(join(home, 'offline-curl-log'))}, JSON.stringify({ url, args }) + '\\n');
if (url.startsWith('http://')) {
  const hasMaxRedirsZero = args.includes('--max-redirs=0') || (args.includes('--max-redirs') && args[args.indexOf('--max-redirs') + 1] === '0');
  if (!hasMaxRedirsZero || args.includes('--location')) {
    console.error('Missing --max-redirs=0 or disallowed --location on cleartext HTTP:', args);
    process.exit(88);
  }
}
const map = {
  ${JSON.stringify(origin + '/install/manifest.headless-linux-x64.json')}: ${JSON.stringify(join(home, 'manifest.headless-linux-x64.json'))},
  ${JSON.stringify(base + 'headless-linux-x64.json')}: ${JSON.stringify(join(home, 'headless-linux-x64.json'))},
  ${JSON.stringify(base + 'headless-runtime-linux-x64.tar.gz')}: ${JSON.stringify(runtimeArchive)},
  ${JSON.stringify(base + 'headless-app-linux-x64.tar.gz')}: ${JSON.stringify(appArchive)},
};
if (!map[url]) { console.error('Unexpected URL:', url); process.exit(99); }
fs.copyFileSync(map[url], out);
`);
    await writeFile(join(bin, 'curl'), `#!/bin/sh\nexec "${process.execPath.replaceAll('\\', '/')}" "${join(home, 'curl-offline.cjs')}" "$@"\n`, { mode: 0o755 });
    // Ensure NO node or python3 is reachable in PATH!
    await writeFile(join(bin, 'node'), '#!/bin/sh\necho "host node must not be called" >&2; exit 77\n', { mode: 0o755 });
    await writeFile(join(bin, 'python3'), '#!/bin/sh\necho "host python3 must not be called" >&2; exit 78\n', { mode: 0o755 });

    const rendered = (await readFile(new URL('../../im-server/assets/install.sh', import.meta.url), 'utf8'))
      .replace('__NANO_ORIGIN__', `'${origin}'`)
      .replace('__NANO_RELEASE_MODE__', "'private'")
      .replace('__NANO_OFFLINE_PLATFORMS__', "'headless-linux-x64'")
      .replace('__NANO_ALLOW_PRIVATE_HTTP_DOWNLOAD__', "'1'");
    const scriptPath = join(home, 'offline-install.sh');
    await writeFile(scriptPath, rendered);

    const runBare = (extraEnv: Record<string, string> = {}) => {
      const bash = process.platform === 'win32' ? join(process.env.ProgramFiles!, 'Git/bin/bash.exe') : '/bin/bash';
      return spawnSync(bash, ['--noprofile', '--norc', scriptPath], {
        cwd: home,
        encoding: 'utf8',
        env: { PATH: `${bin}:/usr/bin:/bin`, NANO_INSTALL_ROOT: root, HOME: home, ...extraEnv },
      });
    };

    // 1) Unpublished arch (Darwin arm64) fails cleanly with published platform list and ZERO network calls!
    const macResult = runBare({ FAKE_UNAME_S: 'Darwin', FAKE_UNAME_M: 'arm64' });
    expect(macResult.status).not.toBe(0);
    expect(macResult.stderr).toContain('darwin-arm64');
    expect(macResult.stderr).toContain('headless-linux-x64');
    await expect(access(join(home, 'offline-curl-log'))).rejects.toThrow();

    // 2) Published arch (Linux x86_64) installs completely offline without host node/python3!
    const first = runBare({ FAKE_UNAME_S: 'Linux', FAKE_UNAME_M: 'x86_64' });
    expect(first.status, first.stderr).toBe(0);
    expect(await readFile(join(root, 'offline-setup-calls'), 'utf8')).toContain(`["setup","--im-service-url","${origin}"]`);
    await access(join(root, 'releases', descSha, '.ready'));
    await access(join(root, 'runtimes', runtimeSha, '.ready'));

    // 3) Re-running reuses verified release without re-downloading archives!
    const beforeCalls = (await readFile(join(home, 'offline-curl-log'), 'utf8')).trim().split('\n').length;
    expect(beforeCalls).toBe(4);
    const second = runBare({ FAKE_UNAME_S: 'Linux', FAKE_UNAME_M: 'x86_64' });
    expect(second.status, second.stderr).toBe(0);
    const afterCalls = (await readFile(join(home, 'offline-curl-log'), 'utf8')).trim().split('\n').length;
    expect(afterCalls).toBe(5); // only manifest re-check, zero archive re-downloads!
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
