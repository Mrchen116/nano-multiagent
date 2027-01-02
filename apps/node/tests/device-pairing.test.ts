import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

import {backgroundCli, verifyGatewayIdentity} from './gateway-release-fixture.js';
const execFileAsync = promisify(execFile);
import { createServer as createImServer } from '../../im-server/src/server.js';
import { bootstrapNode } from '../src/bootstrap.js';
import { NodeConfiguration } from '../src/configuration.js';
import { bindDevice } from '../src/device-binding.js';
import { connectionConfigPathForOrigin } from '../src/local-connection.js';

const VALID_SECRET = 'fedcba9876543210'.repeat(4);

describe('Node one-time pairing code X25519 binding, CLI pair auto-bootstrap/startup, and install.sh forwarding', () => {
  const dirs: string[] = [];
  const makeDir = async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-node-pairing-'));
    dirs.push(dir);
    return dir;
  };

  afterEach(async () => {
    while (dirs.length) {
      await rm(dirs.pop()!, { recursive: true, force: true });
    }
  });

  it('binds a bootstrapped node via bindDevice({ pairingCode }), rejects replay, and supports re-pairing after revocation', async () => {
    const dir = await makeDir();
    const app = await createImServer({
      dbPath: join(dir, 'im.sqlite3'),
      publicUrl: 'http://127.0.0.1:18011',
      soloMode: true,
      soloAllowLan: true,
      soloBootstrapSecret: VALID_SECRET,
    });
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    app.im.publicUrl = origin;

    try {
      const boot = (
        await app.inject({
          method: 'POST',
          url: '/im/v1/auth/solo-bootstrap',
          remoteAddress: '127.0.0.1',
          headers: { 'content-type': 'application/json', 'x-crewden-solo-bootstrap': VALID_SECRET },
          payload: { display_name: 'Solo Owner' },
        })
      ).json();
      const ownerToken = boot.access_token as string;
      const ownerId = boot.user.owner_id as string;

      const pairRes = await app.inject({
        method: 'POST',
        url: '/im/v1/solo/pairings',
        headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
        payload: { kind: 'node', share_origin: origin, label: 'Second Mac' },
      });
      expect(pairRes.statusCode).toBe(200);
      const pairingCode = pairRes.json().code as string;

      const configPath = join(dir, 'node2', 'config.yaml');
      const nodeConfig = await bootstrapNode(origin, configPath);
      const openedUrls: string[] = [];

      const bound = await bindDevice(nodeConfig, {
        pairingCode,
        signal: AbortSignal.timeout(10_000),
        report: () => {},
        open: (u) => {
          openedUrls.push(u);
        },
        confirm: async () => false,
      });

      expect(openedUrls).toEqual([]);
      expect(bound.ownerId).toBe(ownerId);
      const reloaded = await NodeConfiguration.read(configPath);
      expect(reloaded.value.node.user_id).toBe(ownerId);
      expect(reloaded.value.im_service.token).toEqual(expect.any(String));
      expect(reloaded.value.im_service.token!.length).toBeGreaterThan(20);

      // Replaying the consumed pairing code on another node MUST fail
      const node3Config = await bootstrapNode(origin, join(dir, 'node3', 'config.yaml'));
      await expect(
        bindDevice(node3Config, {
          pairingCode,
          signal: AbortSignal.timeout(10_000),
          report: () => {},
          open: () => {},
          confirm: async () => false,
        }),
      ).rejects.toThrow(/HTTP 409/);

      // Sync a distinct primary host node, revoke node2, and verify node2 can cleanly re-pair with a fresh code
      await app.inject({
        method: 'PUT',
        url: '/im/v1/auth/solo-access-policy',
        remoteAddress: '127.0.0.1',
        headers: { 'content-type': 'application/json', 'x-crewden-solo-bootstrap': VALID_SECRET },
        payload: {
          allowed_origins: [origin],
          share_origin: origin,
          primary_host_node_id: 'primary-host-node',
        },
      });
      const revokeRes = await app.inject({
        method: 'POST',
        url: `/im/v1/solo/devices/${encodeURIComponent(`node:${bound.nodeId}`)}/revoke`,
        headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
        payload: {},
      });
      expect(revokeRes.statusCode).toBe(200);

      const freshPair = (
        await app.inject({
          method: 'POST',
          url: '/im/v1/solo/pairings',
          headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
          payload: { kind: 'node', share_origin: origin },
        })
      ).json();
      const rebound = await bindDevice(await NodeConfiguration.read(configPath), {
        pairingCode: freshPair.code,
        signal: AbortSignal.timeout(10_000),
        report: () => {},
        open: () => {},
        confirm: async () => false,
      });
      expect(rebound.nodeId).toBe(bound.nodeId);
      const afterRebind = await NodeConfiguration.read(configPath);
      expect(afterRebind.value.im_service.token).not.toBe(reloaded.value.im_service.token);
    } finally {
      await app.close();
    }
  });

  it('runs cli.js pair to auto-bootstrap missing config.yaml, complete X25519 pairing, and bring the node online', async () => {
    const dir = await makeDir();
    const installRoot = join(dir, 'install-root');
    const app = await createImServer({
      dbPath: join(dir, 'im-cli.sqlite3'),
      publicUrl: 'http://127.0.0.1:18011',
      soloMode: true,
      soloAllowLan: true,
      soloBootstrapSecret: VALID_SECRET,
    });
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    app.im.publicUrl = origin;

    const cliJs = resolve(import.meta.dirname, '../lib/cli.js');
    const childEnv = {
      ...process.env,
      NANO_INSTALL_ROOT: installRoot,
      NANO_INSTALL_AUTOSTART: '0',
    };
    let fgChild: ReturnType<typeof spawn> | undefined;

    try {
      const boot = (
        await app.inject({
          method: 'POST',
          url: '/im/v1/auth/solo-bootstrap',
          remoteAddress: '127.0.0.1',
          headers: { 'content-type': 'application/json', 'x-crewden-solo-bootstrap': VALID_SECRET },
          payload: { display_name: 'CLI Owner' },
        })
      ).json();
      const ownerToken = boot.access_token as string;

      const pairRes = (
        await app.inject({
          method: 'POST',
          url: '/im/v1/solo/pairings',
          headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
          payload: { kind: 'node', share_origin: origin },
        })
      ).json();

      const expectedConfigPath = connectionConfigPathForOrigin(origin);
      // Wait: compute under installRoot explicitly to assert connectionConfigPathForOrigin parity
      const prevRoot = process.env.NANO_INSTALL_ROOT;
      process.env.NANO_INSTALL_ROOT = installRoot;
      let expectedDefaultConfigPath: string;
      try {
        expectedDefaultConfigPath = connectionConfigPathForOrigin(origin);
      } finally {
        if (prevRoot === undefined) delete process.env.NANO_INSTALL_ROOT;
        else process.env.NANO_INSTALL_ROOT = prevRoot;
      }
      expect(expectedDefaultConfigPath).not.toBe(expectedConfigPath);

      fgChild = spawn(
        process.execPath,
        [cliJs, 'pair', '--im-service-url', origin, '--pairing-code', pairRes.code, '--foreground'],
        {
          env: childEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );

      let stderr = '';
      fgChild.stderr?.on('data', (chunk) => {
        stderr += String(chunk);
      });

      // Wait until Solo IM observes the newly bootstrapped & paired node online!
      let onlineNodeId: string | null = null;
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        const res = await app.inject({
          method: 'GET',
          url: '/im/v1/nodes',
          headers: { authorization: `Bearer ${ownerToken}` },
        });
        const nodes = res.json() as Array<{ node_id: string; status: string }>;
        const online = nodes.find((n) => n.status === 'online');
        if (online) {
          onlineNodeId = online.node_id;
          break;
        }
        if (fgChild.exitCode !== null) {
          throw new Error(`cli.js pair exited prematurely (${fgChild.exitCode}): ${stderr}`);
        }
        await delay(150);
      }

      expect(onlineNodeId).toEqual(expect.stringMatching(/^computer-/));
      const writtenCfg = await NodeConfiguration.read(expectedDefaultConfigPath);
      expect(writtenCfg.value.node.node_id).toBe(onlineNodeId);

      // Also verify background daemon startup (without --foreground) and explicit --config path.
      // Must use async execFile so the in-process Solo IM server event loop can serve HTTP/WS requests!
      const bgPairRes = (
        await app.inject({
          method: 'POST',
          url: '/im/v1/solo/pairings',
          headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
          payload: { kind: 'node', share_origin: origin },
        })
      ).json();
      const explicitBgConfig = join(dir, 'bg-node', 'config.yaml');
      const backgroundEntry = await backgroundCli();
      try {
        await execFileAsync(
          process.execPath,
          [backgroundEntry, 'pair', '--config', explicitBgConfig, '--im-service-url', origin, '--pairing-code', bgPairRes.code],
          { env: childEnv },
        );
        if (process.platform === 'win32') await verifyGatewayIdentity(backgroundEntry, explicitBgConfig);
        const bgCfg = await NodeConfiguration.read(explicitBgConfig);
        expect(bgCfg.value.node.node_id).not.toBe(onlineNodeId);
        let bgOnline = false;
        const bgDeadline = Date.now() + 10_000;
        while (Date.now() < bgDeadline) {
          const res = await app.inject({
            method: 'GET',
            url: '/im/v1/nodes',
            headers: { authorization: `Bearer ${ownerToken}` },
          });
          const nodes = res.json() as Array<{ node_id: string; status: string }>;
          if (nodes.some((n) => n.node_id === bgCfg.value.node.node_id && n.status === 'online')) {
            bgOnline = true;
            break;
          }
          await delay(150);
        }
        expect(bgOnline).toBe(true);
      } finally {
        await execFileAsync(process.execPath, [backgroundEntry, 'stop', '--config', explicitBgConfig], {
          env: childEnv,
        }).catch(() => {});
      }
    } finally {
      if (fgChild && fgChild.exitCode === null) {
        fgChild.kill('SIGTERM');
        await new Promise((done) => fgChild!.once('exit', done));
      }
      await app.close();
    }
  }, 35_000);

  it('forwards --pairing-code from assets/install.sh to cli.js pair instead of interactive setup', async () => {
    const home = await makeDir();
    const root = join(home, 'nano');
    const payload = join(home, 'payload');
    await mkdir(join(payload, 'apps/node/lib'), { recursive: true });
    await writeFile(
      join(payload, 'apps/node/lib/cli.js'),
      'require("node:fs").appendFileSync(process.env.NANO_INSTALL_ROOT+"/cli-calls", JSON.stringify(process.argv.slice(2))+"\\n")',
    );
    await mkdir(join(root, 'tooling/node_modules/pnpm/bin'), { recursive: true });
    await writeFile(join(root, 'tooling/node_modules/pnpm/bin/pnpm.cjs'), '');

    const archive = join(home, 'package.tgz');
    // GNU tar on Git Bash interprets the drive colon as a remote archive.
    const packed = spawnSync('tar', ['-czf', 'package.tgz', '-C', 'payload', '.'], {cwd: home, encoding: 'utf8'});
    if (packed.error) throw packed.error;
    expect(packed.status, packed.stderr).toBe(0);
    const sha256 = createHash('sha256').update(await readFile(archive)).digest('hex');
    const downloadUrl = 'https://github.com/Mrchen116/nano-multiagent/releases/download/v0.2.0/nano-node.tgz';
    const manifest = {
      version: '0.2.0',
      source_commit: 'a'.repeat(40),
      sha256,
      download_url: downloadUrl,
      package: 'nano-node.tgz',
      node_major: 24,
      pnpm_version: '11.7.0',
    };
    await writeFile(join(home, 'manifest.json'), JSON.stringify(manifest));
    await writeFile(
      join(home, 'curl.cjs'),
      `const fs = require('node:fs');
const args = process.argv.slice(2);
const url = args.find(x => x.startsWith('http://') || x.startsWith('https://'));
const output = args[args.indexOf('-o') + 1];
if (url === 'http://192.168.1.50:18011/install/manifest.json') fs.copyFileSync(${JSON.stringify(join(home, 'manifest.json'))}, output);
else if (url === ${JSON.stringify(downloadUrl)}) fs.copyFileSync(${JSON.stringify(archive)}, output);
else process.exit(99);
`,
    );

    const scriptPath = join(home, 'install.sh');
    const template = (await readFile(new URL('../../im-server/assets/install.sh', import.meta.url), 'utf8')).replace(
      '__NANO_ORIGIN__',
      "'http://192.168.1.50:18011'",
    );
    await writeFile(scriptPath, template);

    // Resolve Git Bash, not WSL. Let Bash provide paths in its own namespace.
    const bash = process.platform === 'win32'
      ? resolve((await execFileAsync('git', ['--exec-path'])).stdout.trim(), '../../../bin/bash.exe')
      : '/bin/bash';
    // Shell functions take precedence even after the installer prepends Node's directory to PATH.
    const res = spawnSync(bash, ['--noprofile', '--norc', '-c', `
      export NANO_INSTALL_ROOT="$PWD/nano"
      fixture="$PWD"
      uname() { case "$1" in -s) echo Linux;; -m) echo x86_64;; *) echo Linux;; esac; }
      curl() { node "$fixture/curl.cjs" "$@"; }
      npm() { return 99; }
      source ./install.sh
    `, 'install.sh', '--pairing-code', 'CRWD-ABCD-EFGH-JKLM'], {
      encoding: 'utf8', cwd: home, env: {...process.env, BASH_ENV: ''},
    });
    if (res.error) throw res.error;
    expect(res.status, res.stderr).toBe(0);
    const cliCalls = await readFile(join(root, 'cli-calls'), 'utf8');
    expect(cliCalls.trim()).toBe(
      JSON.stringify(['pair', '--im-service-url', 'http://192.168.1.50:18011', '--pairing-code', 'CRWD-ABCD-EFGH-JKLM']),
    );
  });
});
