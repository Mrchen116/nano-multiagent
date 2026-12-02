import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { createServer } from '../src/server.js';

const run = promisify(execFile);

it.skipIf(process.platform === 'win32')('the published Unix installer decodes the actual IM manifest and verifies its selected archive', async () => {
  const directory = await mkdtemp(join(tmpdir(),'nano-installer-contract-'));
  const app = await createServer({dbPath:join(directory,'im.db'),publicUrl:'http://127.0.0.1',nodeReleaseDir:directory,jwtSecret:'test'});
  try {
    const version = '1.2.3', commit = 'a'.repeat(40);
    const url = 'https://github.com/Mrchen116/nano-multiagent/releases/download/v1.2.3/nano-node.tgz';
    const files = join(directory,'files'), bin = join(directory,'bin'), install = join(directory,'install');
    const tooling = join(install,'tooling/node_modules/pnpm/bin');
    for (const path of [files,bin,tooling]) await mkdir(path,{recursive:true});
    await writeFile(join(files,'.nano-release.json'),JSON.stringify({updater_protocol:1,data_epoch:1,source_commit:commit}));
    const archive = join(directory,'fixture.tgz');
    await run('tar',['-czf',archive,'-C',files,'.']);
    const sha256 = createHash('sha256').update(await readFile(archive)).digest('hex');
    const manifest = {version, source_commit:commit, sha256, package:'nano-node.tgz', node_major:24,
      pnpm_version:'11.7.0', updater_protocol:1, data_epoch:1, download_url:url};
    await writeFile(join(directory,'manifest.json'),JSON.stringify(manifest));
    const origin = await app.listen({host:'127.0.0.1', port:0});
    app.im.publicUrl = origin;
    const response = await fetch(origin + '/install.sh');
    expect(response.status).toBe(200);
    const script = join(directory,'install.sh');
    await writeFile(script,await response.text());
    // Only the release archive is served from the fixture. The script still fetches the manifest over actual HTTP.
    const curl = (await run('which',['curl'])).stdout.trim();
    await writeFile(join(bin,'curl'), [
      '#!/usr/bin/env bash', 'set -eu', 'for arg in "$@"; do',
      '  if [[ "$arg" == "$FIXTURE_ARCHIVE_URL" ]]; then cp "$FIXTURE_ARCHIVE" "${!#}"; exit; fi',
      '  if [[ "$arg" == "$FIXTURE_ORIGIN/install/manifest.json" ]]; then',
      '    "$FIXTURE_CURL" "$@"',
      '    if [[ -n "${BREAK_COMMIT_FIELD:-}" ]]; then',
      '      node -e \'const fs=require("fs"),p=process.argv[1],m=JSON.parse(fs.readFileSync(p)); m.commit=m.source_commit; delete m.source_commit; fs.writeFileSync(p,JSON.stringify(m))\' "${!#}"',
      '    fi', '    exit 0', '  fi', 'done', 'exit 78',
    ].join('\n'),{mode:0o755});
    // Stop at the first dependency install, after digest and package metadata verification.
    const receipt = join(directory,'decoded.json');
    await writeFile(join(tooling,'pnpm.cjs'),"require('node:fs').copyFileSync('.release-manifest.json',process.env.FIXTURE_RECEIPT);process.exit(75)");
    const env = {...process.env, PATH:bin + ':' + process.env.PATH, NANO_INSTALL_ROOT:install,
      FIXTURE_ORIGIN:origin,FIXTURE_CURL:curl,FIXTURE_ARCHIVE_URL:url,FIXTURE_ARCHIVE:archive,FIXTURE_RECEIPT:receipt};
    await expect(run('bash',[script],{env})).rejects.toMatchObject({code:75});
    expect(JSON.parse(await readFile(receipt,'utf8'))).toEqual(manifest);
    await rm(receipt);
    await expect(run('bash',[script],{env:{...env,BREAK_COMMIT_FIELD:'1'}})).rejects.toMatchObject({
      code:1, stderr:expect.stringContaining('Invalid installation manifest'),
    });
    await expect(readFile(receipt)).rejects.toMatchObject({code:'ENOENT'});
  } finally { await app.close(); await rm(directory,{recursive:true,force:true}); }
});
