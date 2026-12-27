import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { compareExternalBoundaries } from '../../../scripts/contract-inventory/external.js';
import { discoverNative } from '../../../scripts/contract-inventory/native.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const installer = 'apps/im-server/assets/install.sh';

it('locates SDK, iLink, upstream, curl and CLI drift at discovered consumption sites', () => {
  const work = mkdtempSync(join(tmpdir(), 'nano-external-ops-'));
  try {
    const read = (file: string) => readFileSync(join(root, file), 'utf8');
    const ilink = 'packages/channels/src/wechat/ilink.ts', sdk = 'packages/channels/src/feishu.ts';
    const release = 'scripts/publish-private-release.py', resources = 'apps/im-server/src/open-intelligent-resources/wiki.ts';
    const bypass = 'apps/node/src/new-feishu-client.ts';
    const mutations = {
      [ilink]: read(ilink)
        .replace("botPost(params, 'sendmessage'", "botPost(params, 'unmapped'")
        .replace("post ? 'POST' : 'GET'", "post ? 'PATCH' : 'GET'"),
      [sdk]: read(sdk).replace('this.client.im.v1.message.patch(', 'this.client.im.v1.message.newMethod('),
      [installer]: read(installer).replace('setup --im-service-url', 'setup --wrong-url').replace('fetch() { curl ', 'fetch() { curl -X POST '),
      [release]: read(release).replace(/\r?\n/g, '\r\n').replace('/install/candidates/{token}/{manifest_name}', '/install/candidates/typo/{token}/{manifest_name}'),
      [resources]: read(resources) + "\nfetch('https://unknown.invalid/route');\n",
      [bypass]: "import { Client } from '@larksuiteoapi/node-sdk';\n",
    };
    for (const [file, text] of Object.entries(mutations)) {
      mkdirSync(dirname(join(work, file)), { recursive: true });
      writeFileSync(join(work, file), text);
    }
    const files = Object.keys(mutations);
    const { unmapped, missing } = compareExternalBoundaries(work, files, discoverNative(work, files));
    expect(unmapped).toEqual(expect.arrayContaining([
      expect.stringMatching(/ilink\.ts:\d+ POST ilink\/bot\/unmapped/),
      expect.stringMatching(/ilink\.ts:\d+ fetch PATCH url/),
      expect.stringMatching(/feishu\.ts:\d+ im\.v1\.message\.newMethod/),
      expect.stringMatching(/install\.sh:\d+ node setup --wrong-url/),
      expect.stringMatching(/install\.sh:\d+ curl POST/),
      expect.stringMatching(/install\.sh:\d+ unmounted IM route fetch POST \/install\/manifest\.json/),
      expect.stringMatching(/publish-private-release\.py:\d+ unmounted IM route GET .*typo/),
      expect.stringMatching(/wiki\.ts:\d+ fetch GET https:\/\/unknown/),
      expect.stringMatching(/new-feishu-client\.ts:1 unowned upstream transport import/),
    ]));
    expect(missing).toContain(ilink + ' POST ilink/bot/sendmessage');
    expect(missing).toContain(ilink + ' fetch POST url');
    expect(missing).toContain(sdk + ' im.v1.message.patch');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

it('passes the installer argument vector to the production Node CLI option parser', () => {
  const source = readFileSync(join(root, installer), 'utf8');
  const args = /^"\$NANO_NODE"\s+"[^"]+\/cli\.js"\s+(\S+)\s+(\S+)\s+"\$NANO_ORIGIN"$/m.exec(source);
  expect(args).toBeTruthy();
  const argv = ['--import', 'tsx', 'apps/node/src/cli.ts', args![1], args![2], 'http://127.0.0.1:1', '--help'];
  const result = spawnSync(process.execPath, argv, { cwd: root, encoding: 'utf8', timeout: 10_000 });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain('--im-service-url URL');
});
