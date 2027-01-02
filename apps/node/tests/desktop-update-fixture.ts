import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { onTestFinished } from 'vitest';
import { DESKTOP_SHELL_PROTOCOL, type NodeUpdateOperation, type ReleaseManifest } from '@nano/product-contracts';
import { gatewayState } from '../src/lifecycle.js';
import { reapTestProcesses } from '../../../tests/process-cleanup.js';

const exec = promisify(execFile);
const descriptorName = 'desktop-darwin-arm64.json';
const protocols = { updater_protocol: 1, data_epoch: 1, shell_protocol: DESKTOP_SHELL_PROTOCOL['desktop-darwin-arm64'] } as const;
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const writeJson = (path: string, value: unknown) => writeFile(path, JSON.stringify(value));

function gatewayProgram(pidsFile: string, failingVersion?: string) {
  const moduleUrl = (name: string) => JSON.stringify(pathToFileURL(resolve(`apps/node/lib/${name}.js`)).href);
  return `
import {appendFileSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {dirname, resolve, join} from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {NodeConfiguration} from ${moduleUrl('configuration')};
import {NodeUpdater} from ${moduleUrl('node-updater')};
import {atomicPrivate, processBirth, manageGateway, gatewayState} from ${moduleUrl('lifecycle')};
import {loadNodeRelease} from ${moduleUrl('release')};

const pidsFile = ${JSON.stringify(pidsFile)};
const recordPid = pid => { if (typeof pid === 'number' && pid > 0) { try { appendFileSync(pidsFile, String(pid) + '\\n'); } catch {} } };
const entry = fileURLToPath(import.meta.url);
const config = await NodeConfiguration.read(process.argv[process.argv.indexOf('--config') + 1]);
const release = await loadNodeRelease(resolve(dirname(entry), '../../..'));
if (process.argv[2] === 'stop') {
  await manageGateway(config.path, config.value, 'stop');
} else if (process.argv[2] === 'start') {
  ${failingVersion ? `if (release.version === ${JSON.stringify(failingVersion)}) process.exit(2);` : ''}
  const child = spawn(process.execPath, [entry, 'run', '--config', config.path], { detached: true, stdio: 'ignore', env: process.env });
  recordPid(child.pid);
  child.unref();
  const until = Date.now() + 5000;
  let ready = false;
  while (Date.now() < until) {
    if ((await gatewayState(config.path))?.ready) { ready = true; break; }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  if (!ready) { child.kill('SIGKILL'); process.exit(3); }
} else {
  recordPid(process.pid);
  const state = { pid: process.pid, process_start: await processBirth(process.pid), config_path: config.path,
    ready: true, connected: true, runtime_pid: process.pid, entry, node_exec: process.execPath, release };
  const updater = new NodeUpdater(config, { prepare: async () => true, resume: async () => {} });
  await updater.start();
  const statePath = join(dirname(config.path), '.gateway-state.json');
  await atomicPrivate(statePath, state);
  const timer = setInterval(() => {}, 1000);
  process.on('SIGTERM', async () => {
    clearInterval(timer);
    await updater.close();
    await rm(statePath, { force: true });
    process.exit(0);
  });
}
`;
}

async function installCurl(bin: string, origin: string, base: string, logPath?: string) {
  const privateCurlCheck = logPath ? `
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(args) + '\\n');
if (!args.includes('--max-redirs') || args[args.indexOf('--max-redirs') + 1] !== '0') process.exit(12);` : '';
  const curl = `#!${process.execPath}
const http = require('node:http'), fs = require('node:fs');
const args = process.argv.slice(2), base = ${JSON.stringify(base)};
${privateCurlCheck}
const out = args[args.indexOf('-o') + 1], url = args.find(arg => arg.startsWith(base));
if (!url) process.exit(8);
http.get(${JSON.stringify(origin)} + '/' + url.slice(base.length), res => {
  if (res.statusCode !== 200) process.exit(9);
  const stream = fs.createWriteStream(out);
  res.pipe(stream);
  stream.on('finish', () => process.exit(0));
});`;
  await mkdir(bin);
  await writeFile(join(bin, 'curl'), curl);
  await chmod(join(bin, 'curl'), 0o700);
}

interface Release { version: string; ui: string }

/** Set up an installed Desktop, a cached runtime and a loopback update coordinator. */
export async function installedDesktopUpdate(options: {
  installed: Release & { sha: string };
  next: Release;
  privateReleaseBase?: string;
  failStart?: boolean;
}) {
  const { installed, next, privateReleaseBase } = options;
  const home = await realpath(await mkdtemp(join(tmpdir(), privateReleaseBase ? 'nano-self-hosted-update-' : 'nano-desktop-update-')));
  const pidsFile = join(home, 'spawned-pids.log');
  const desktopHome = join(home, 'desktop-home');
  const oldRoot = join(desktopHome, 'versions', installed.sha);
  const config = join(home, 'connections/test/config.yaml');
  const activePath = join(dirname(config), '.desktop-active.json');
  const bin = join(home, 'bin');
  const cli = join(oldRoot, 'apps/node/lib/cli.js');
  const env: NodeJS.ProcessEnv = {
    ...process.env, CREWDEN_DESKTOP_HOME: desktopHome, NANO_TEST_AUTOSTART_DIR: join(home, 'autostart'), PATH: `${bin}:${process.env.PATH}`,
  };
  // The private installation has to discover its defaults from the installed path.
  if (privateReleaseBase) delete env.CREWDEN_DESKTOP_HOME;
  const runCli = (action: string) => exec(process.execPath, [cli, action, '--config', config], { env, timeout: 15000 });
  const assets = new Map<string, Buffer>();
  let operation: NodeUpdateOperation;
  let runtimeDownloads = 0;
  const server = createServer((req, res) => {
    const url = req.url ?? '/';
    if (req.method === 'GET' && assets.has(url)) {
      if (url.includes('runtime')) runtimeDownloads++;
      res.setHeader('Content-Type', 'application/octet-stream');
      res.end(assets.get(url));
      return;
    }
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      void (async () => {
        const request = JSON.parse(body);
        if (request.action === 'progress' || request.action === 'terminal') operation.state = request.state;
        if (request.action === 'prepare') operation.relay_gated = true;
        if (request.action === 'resume') operation.relay_gated = false;
        if (request.action === 'claim_switch') operation.state = 'switching';
        const state = await gatewayState(config);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ operation, registered: { online: !!state?.connected, release: state?.release ?? null } }));
      })().catch(error => { res.statusCode = 500; res.end(String(error)); });
    });
  });
  onTestFinished(async () => {
    const stateBeforeStop = await gatewayState(config).catch(() => undefined);
    await runCli('stop').catch(() => {});
    const stateAfterStop = await gatewayState(config).catch(() => undefined);
    server.close();
    const trackedPids = [stateBeforeStop?.pid, stateAfterStop?.pid].filter((pid): pid is number => typeof pid === 'number');
    await reapTestProcesses({ markerPaths: [home], pidFiles: [pidsFile], pids: trackedPids });
    await rm(home, { recursive: true, force: true, maxRetries: 5 });
  }, 40_000); // A detached gateway can use the full 15-second stop deadline.
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const releaseRoot = privateReleaseBase ?? 'https://github.com/Mrchen116/nano-multiagent/releases/download';
  const base = (version: string) => `${releaseRoot}/v${version}/`;
  const oldMeta = { source_commit: 'a'.repeat(40), ...protocols };
  const nextMeta = { source_commit: 'c'.repeat(40), ...protocols };
  function manifest(version: string, source: typeof oldMeta, sha: string, size: number, installerSha: string): ReleaseManifest {
    const url = base(version);
    return {
      version, ...source, sha256: sha, size, package: descriptorName, platform: 'desktop-darwin-arm64',
      node_major: 24, pnpm_version: '11.7.0', download_url: url + descriptorName,
      ...(privateReleaseBase ? { release_base_url: url } : {}),
      installer: { download_url: url + 'Crewden-Desktop-arm64.dmg', size: 1024, sha256: installerSha },
    };
  }
  const program = gatewayProgram(pidsFile, options.failStart ? next.version : undefined);
  async function writeApp(root: string, ui: string, metadata: typeof oldMeta & { trusted_release_base_url?: string; allow_private_http_release_base?: boolean }) {
    await mkdir(join(root, 'apps/node/lib'), { recursive: true });
    await mkdir(join(root, 'ui'));
    await writeJson(join(root, 'package.json'), { type: 'module' });
    await writeJson(join(root, '.nano-release.json'), metadata);
    await writeFile(join(root, 'apps/node/lib/cli.js'), program);
    await writeFile(join(root, 'ui/index.html'), ui);
  }
  await writeApp(oldRoot, installed.ui, oldMeta);
  await writeJson(join(oldRoot, '.release-manifest.json'), manifest(installed.version, oldMeta, installed.sha, 256, '2'.repeat(64)));
  await mkdir(dirname(config), { recursive: true });
  await writeJson(activePath, { managed_by: 'crewden-desktop', sha256: installed.sha, version: installed.version, version_root: oldRoot, ui_root: join(oldRoot, 'ui') });
  await writeJson(config, {
    node: { node_id: 'fixture', user_id: 'owner' }, im_service: { url: origin, token: 'token' },
    agents: [], llm: { default_model: '', providers: [] }, gateway: { autostart: true, startup_timeout_seconds: 3 },
  });
  if (privateReleaseBase) {
    await writeJson(join(desktopHome, 'desktop-defaults.json'), {
      default_im_origin: 'http://10.24.8.15:8011', trusted_release_base_url: privateReleaseBase, allow_private_http_release_base: true,
    });
  }

  async function archive(payload: string, name: string) {
    const path = join(home, name);
    execFileSync('tar', ['-czf', path, '-C', payload, '.']);
    const bytes = await readFile(path);
    return { bytes, descriptor: { name, size: bytes.length, sha256: sha256(bytes), download_url: base(next.version) + name } };
  }
  const runtimePayload = join(home, 'runtime-payload');
  await mkdir(runtimePayload);
  await writeJson(join(runtimePayload, 'dependencies.json'), {});
  const runtime = await archive(runtimePayload, 'desktop-runtime-darwin-arm64.tar.gz');
  const cache = join(desktopHome, 'runtimes', runtime.descriptor.sha256);
  await mkdir(cache, { recursive: true });
  await writeFile(join(cache, '.ready'), '');

  const appPayload = join(home, 'app-payload');
  await writeApp(appPayload, next.ui, {
    ...nextMeta, ...(privateReleaseBase ? { trusted_release_base_url: base(next.version), allow_private_http_release_base: true } : {}),
  });
  const app = await archive(appPayload, 'desktop-app-darwin-arm64.tar.gz');
  const descBytes = Buffer.from(JSON.stringify({ version: next.version, ...nextMeta, runtime: runtime.descriptor, app: app.descriptor }));
  const descSha = sha256(descBytes);
  assets.set('/' + descriptorName, descBytes);
  assets.set('/' + app.descriptor.name, app.bytes);
  if (!privateReleaseBase) assets.set('/' + runtime.descriptor.name, runtime.bytes);
  operation = { id: privateReleaseBase ? 'op-priv' : 'op-desk', request_id: privateReleaseBase ? 'req-priv' : 'req-desk',
    node_id: 'fixture', owner_id: 'owner', node_epoch: 1, target: manifest(next.version, nextMeta, descSha, descBytes.length, '4'.repeat(64)),
    state: 'requested', cancel_requested: false, relay_gated: false, updated_at: new Date().toISOString() };

  const argsLogPath = join(home, 'curl-args.jsonl');
  await installCurl(bin, origin, base(next.version), privateReleaseBase ? argsLogPath : undefined);

  return {
    config, operation, descSha, argsLogPath, get runtimeDownloads() { return runtimeDownloads; },
    start: () => runCli('start'),
    runWorker: () => exec(process.execPath, [resolve('apps/node/lib/update-worker.js'), config, operation.id], { env, timeout: 25000 }),
  };
}
