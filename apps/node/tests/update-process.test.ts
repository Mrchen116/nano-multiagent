import { createServer } from 'node:http';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it, onTestFinished } from 'vitest';
import { gatewayState, processBirth } from '../src/lifecycle.js';
import { downloadCommand, releaseCommand, releaseEnvironment, releasePreload } from './release-fixture.js';
import { installedDesktopUpdate } from './desktop-update-fixture.js';
import { reapTestProcesses } from '../../../tests/process-cleanup.js';
import type { NodeUpdateOperation, ReleaseManifest } from '@nano/product-contracts';
const exec = promisify(execFile);
const moduleUrl = (name: string) => JSON.stringify(pathToFileURL(resolve(`apps/node/lib/${name}.js`)).href);

it.each([false, true])('switches actual detached processes and verifies %s rollback (runtime fixture)', async (fail) => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'nano-process-update-')));
  const oldRoot = join(home, 'releases', 'b'.repeat(64));
  const config = join(home, 'connections/test/config.yaml');
  const pidsFile = join(home, 'spawned-pids.log');
  let operation: NodeUpdateOperation;
  const phases: string[] = [];
  const server = createServer((req, res) => { let body = ''; req.on('data', b => body += b); req.on('end', () => { void (async () => {
    const request = JSON.parse(body);
    if (request.action === 'progress' || request.action === 'terminal') { operation.state = request.state; phases.push(request.state); }
    if (request.action === 'prepare') operation.relay_gated = true;
    if (request.action === 'resume') operation.relay_gated = false;
    if (request.action === 'claim_switch') {operation.state = 'switching'; phases.push('switching');}
    const state = await gatewayState(config);
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({operation, registered: {online: !!state?.connected, release: state?.release ?? null}}));
  })().catch(e => {res.statusCode = 500;res.end(String(e));}); }); });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as {port: number}).port;
  const windows = process.platform === 'win32';
  const cli = join(oldRoot, 'apps/node/lib/cli.js');
  const environment = {...releaseEnvironment(home), NANO_TEST_AUTOSTART_DIR: join(home, 'autostart')};
  const runCli = (...args: string[]) => exec(process.execPath, [cli, ...args, '--config', config], {env: environment, timeout: 15000});
  let cleanedUp = false;
  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    server.close();
    const stateBeforeStop = await gatewayState(config).catch(() => undefined);
    if (stateBeforeStop) await runCli('stop').catch(() => {});
    const stateAfterStop = await gatewayState(config).catch(() => undefined);
    const trackedPids = [stateBeforeStop?.pid, stateAfterStop?.pid].filter((pid): pid is number => typeof pid === 'number');
    await reapTestProcesses({ markerPaths: [home], pidFiles: [pidsFile], pids: trackedPids });
    await rm(home, {recursive:true, force:true, maxRetries:5});
  };
  onTestFinished(cleanup, 30_000);
  // This fixture uses real OS processes, lifecycle stop, controller lease and detached worker.
  // Runtime/registration readiness is deliberately simulated; full DSH is covered by stack acceptance.
  const program = `
import {appendFileSync} from 'node:fs'; import {readFile,rm} from 'node:fs/promises'; import {dirname,resolve,join} from 'node:path';
import {spawn} from 'node:child_process'; import {fileURLToPath} from 'node:url';
import {NodeConfiguration} from ${moduleUrl('configuration')};
import {NodeUpdater} from ${moduleUrl('node-updater')};
import {atomicPrivate,processBirth,manageGateway,gatewayState} from ${moduleUrl('lifecycle')};
import {loadNodeRelease} from ${moduleUrl('release')};
const pidsFile=${JSON.stringify(pidsFile)};
const recordPid=pid=>{if(typeof pid==='number'&&pid>0){try{appendFileSync(pidsFile,String(pid)+'\\n');}catch{}}};
const entry=fileURLToPath(import.meta.url),root=resolve(dirname(entry),'../../..');
const config=await NodeConfiguration.read(process.argv[process.argv.indexOf('--config')+1]);
const release=await loadNodeRelease(root);const action=process.argv[2];
if(action==='stop'){await manageGateway(config.path,config.value,'stop');}
else if(action==='start'){
 if(${fail}&&release.version==='1.2.3')process.exit(2);
 const win=process.platform==='win32';
 const child=win
   ? spawn(join(dirname(entry),'GatewayHost.exe'),['serve',config.path,'2000'],{detached:true,stdio:'ignore',windowsHide:true})
   : spawn(process.execPath,[entry,'run','--config',config.path],{detached:true,stdio:'ignore'});
 recordPid(child.pid);
 child.unref();
 const until=Date.now()+5000;let ready=false;while(Date.now()<until){const s=await gatewayState(config.path);if(s?.ready){ready=true;break;}await new Promise(r=>setTimeout(r,50));}if(!ready){child.kill();process.exit(3);}
}else{
 recordPid(process.pid);
 const state={pid:process.pid,process_start:await processBirth(process.pid),config_path:config.path,ready:true,connected:true,runtime_pid:process.pid,entry,node_exec:process.execPath,release};
 const updater=new NodeUpdater(config,{prepare:async()=>true,resume:async()=>{}});await updater.start();
 await atomicPrivate(join(dirname(config.path),'.gateway-state.json'),state);
 const timer=setInterval(()=>{},1000);const stop=async()=>{clearInterval(timer);await updater.close();await rm(join(dirname(config.path),'.gateway-state.json'),{force:true});process.exit(0);};
 process.on('SIGTERM',stop);
 if(process.platform==='win32')process.stdin.on('data',chunk=>{if(chunk.toString().trim()==='stop')void stop();});
}
`;
  try {
    await mkdir(dirname(config), {recursive: true}); await mkdir(dirname(cli), {recursive: true});
    await writeFile(config, JSON.stringify({node:{node_id:'fixture',user_id:'owner'}, im_service:{url:`http://127.0.0.1:${port}`,token:'token'},agents:[],llm:{default_model:'',providers:[]},gateway:{autostart:false,startup_timeout_seconds:3}}));
    const oldManifest: ReleaseManifest = {version:'1.2.2',source_commit:'a'.repeat(40),sha256:'b'.repeat(64),package:'nano-node.tgz',node_major:24,pnpm_version:'11.7.0',updater_protocol:1,data_epoch:1,download_url:'https://github.com/Mrchen116/nano-multiagent/releases/download/v1.2.2/nano-node.tgz'};
    const payload = join(home, 'payload');
    const release = async (root: string, manifest: ReleaseManifest) => {
      await mkdir(join(root, 'apps/node/lib'), {recursive:true});
      await writeFile(join(root, 'apps/node/lib/cli.js'), program);
      await writeFile(join(root, 'package.json'), '{"type":"module"}');
      await writeFile(join(root, '.nano-release.json'), JSON.stringify({
        source_commit:manifest.source_commit, updater_protocol:1, data_epoch:1,
      }));
      if (windows) {
        const base = new URL('.', manifest.download_url).href;
        Object.assign(manifest, {
          platform:'win32-x64', package:'windows-x64.json', size:1200, download_url:base+'windows-x64.json',
          installer:{size:2000, sha256:'e'.repeat(64), download_url:base+'Crewden-Setup-x64.exe'},
        });
        await mkdir(join(root, 'runtime'));
        await copyFile(process.execPath, join(root, 'runtime/node.exe'));
        await copyFile(resolve('apps/node/lib/GatewayHost.exe'), join(root, 'apps/node/lib/GatewayHost.exe'));
        await writeFile(join(root, '.ready'), manifest.sha256);
      }
      if (windows || root === oldRoot) await writeFile(join(root, '.release-manifest.json'), JSON.stringify(manifest));
    };
    const target = {...oldManifest, version:'1.2.3', source_commit:'c'.repeat(40), sha256:'d'.repeat(64),
      download_url:'https://github.com/Mrchen116/nano-multiagent/releases/download/v1.2.3/nano-node.tgz'};
    await release(oldRoot, oldManifest);
    await release(payload, target);
    if (windows) {
      // Only the external bootstrap is simulated. The worker validates the prepared
      // release and the real GatewayHost selects it from the live switch lease.
      await releaseCommand(home, 'crewden', `
        require('node:assert/strict').deepEqual(args, ['prepare', 'http://127.0.0.1:${port}', '${target.sha256}']);
        fs.renameSync(dir+'/payload', dir+'/releases/'+args[2]);
      `);
    } else {
      const archive=join(home,'fixture.tgz');
      execFileSync('tar',['-czf',archive,'-C',payload,'.']);
      target.sha256=createHash('sha256').update(await readFile(archive)).digest('hex');
      await mkdir(join(home,'tooling/node_modules/pnpm/bin'),{recursive:true});
      await writeFile(join(home,'tooling/node_modules/pnpm/bin/pnpm.cjs'),'');
      await downloadCommand(home, target.download_url, archive);
    }
    operation={id:'op',request_id:'req',node_id:'fixture',owner_id:'owner',node_epoch:1,target,state:'requested',cancel_requested:false,relay_gated:false,updated_at:new Date().toISOString()};
    await runCli('start');const before=(await gatewayState(config))!;
    const {stderr} = await exec(process.execPath,[...releasePreload,resolve('apps/node/lib/update-worker.js'),config,'op'],{env:environment,timeout:25000});
    expect(operation.state, stderr).toBe(fail?'rolled_back':'succeeded');
    const after=(await gatewayState(config))!;
    expect(after.pid).not.toBe(before.pid);expect(await processBirth(before.pid)).toBeUndefined();
    expect(after.release?.sha256).toBe(fail?oldManifest.sha256:target.sha256);
    if (windows) {
      const active = JSON.parse(await readFile(join(dirname(config), '.windows-active.json'),'utf8'));
      expect(active.sha256).toBe(after.release?.sha256);
      await expect(readFile(join(dirname(config), '.windows-switch.json'))).rejects.toMatchObject({code:'ENOENT'});
    }
    expect(phases).toContain('switching');expect(phases).toContain(fail?'rolling_back':'verifying');
  } finally {
    await cleanup();
  }
}, 40000);

it.each([false, true])('updates desktop-darwin-arm64 split archives, reuses cached runtime, updates .desktop-active.json, and rolls back on failure (%s)', async (fail) => {
  if (process.platform !== 'darwin') return;
  const oldSha = '1'.repeat(64);
  const fixture = await installedDesktopUpdate({
    installed: { version: '2.0.0', ui: 'old-ui', sha: oldSha },
    next: { version: '2.0.1', ui: 'new-ui-2.0.1' }, failStart: fail,
  });
  await fixture.start();
  await fixture.runWorker();

  const { config, operation, descSha, runtimeDownloads } = fixture;
  expect(runtimeDownloads).toBe(0);
  expect(operation.state).toBe(fail ? 'rolled_back' : 'succeeded');
  const activePointer = JSON.parse(await readFile(join(dirname(config), '.desktop-active.json'), 'utf8'));
  expect(activePointer.sha256).toBe(fail ? oldSha : descSha);
  expect(await readFile(join(activePointer.ui_root, 'index.html'), 'utf8')).toBe(fail ? 'old-ui' : 'new-ui-2.0.1');
}, 40000);

it('updates desktop-darwin-arm64 from a trusted private-HTTP self-hosted release base with --max-redirs 0', async () => {
  if (process.platform !== 'darwin') return;
  const fixture = await installedDesktopUpdate({
    installed: { version: '2.0.9', ui: 'old-private-ui', sha: '5'.repeat(64) },
    next: { version: '2.1.0', ui: 'new-private-ui-2.1.0' },
    privateReleaseBase: 'http://10.24.8.15:9000/releases',
  });
  await fixture.start();
  await fixture.runWorker();

  const { config, operation, descSha, argsLogPath } = fixture;
  const loggedLines = (await readFile(argsLogPath, 'utf8')).trim().split('\n');
  const curlInvocations = loggedLines.map(line => JSON.parse(line));
  expect(curlInvocations.length).toBe(2);
  expect(operation.state).toBe('succeeded');
  const activePointer = JSON.parse(await readFile(join(dirname(config), '.desktop-active.json'), 'utf8'));
  expect(activePointer.sha256).toBe(descSha);
  expect(await readFile(join(activePointer.ui_root, 'index.html'), 'utf8')).toBe('new-private-ui-2.1.0');
}, 40000);
