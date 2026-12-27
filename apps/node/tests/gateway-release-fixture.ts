import { execFile } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { expect, onTestFinished } from 'vitest';
import { processBirth } from '../src/lifecycle.js';

const exec = promisify(execFile);
const sha = 'b'.repeat(64);
const base = 'https://github.com/Mrchen116/nano-multiagent/releases/download/v1.2.3/';

// Even with login disabled, an on-demand launch leaves a task registered.
// Match only the unique copy of GatewayHost from this test, never a task prefix.
async function removeTask(host: string) {
  await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    $service = New-Object -ComObject Schedule.Service
    $service.Connect()
    $folder = $service.GetFolder('\\')
    foreach ($task in $folder.GetTasks(0)) {
      if ($task.Name -like 'Crewden-Gateway-*' -and $task.Definition.Actions.Item(1).Path -eq $env:TEST_GATEWAY_HOST) {
        $running = $task.GetInstances(0).Count
        if ($running) { $task.Stop(0) }
        $folder.DeleteTask($task.Name, 0)
        if ($running) { throw 'Gateway task still running after test' }
      }
    }
  `], {env: {...process.env, TEST_GATEWAY_HOST: host}, timeout: 10000, windowsHide: true});
}

/** Stage a real standalone Windows launch, leaving the source CLI in use elsewhere. */
export async function backgroundCli(crashModule?: string): Promise<string> {
  if (process.platform !== 'win32') return resolve('apps/node/lib/cli.js');
  const install = await realpath(await mkdtemp(join(tmpdir(), 'gateway release ')));
  const version = join(install, 'versions', sha);
  const app = join(version, 'apps/node');
  const lib = join(app, 'lib');
  const host = join(lib, 'GatewayHost.exe');
  onTestFinished(async () => {
    try { await removeTask(host); }
    finally { await rm(install, {recursive:true, force:true, maxRetries:3}); }
  }, 15000);

  await mkdir(join(version, 'runtime'), {recursive:true});
  await copyFile(process.execPath, join(version, 'runtime/node.exe'));
  await cp(resolve('apps/node/lib'), lib, {recursive:true});
  await copyFile(resolve('apps/node/package.json'), join(app, 'package.json'));
  // pnpm's relative workspace links must resolve from their original location.
  const {dependencies} = JSON.parse(await readFile(join(app, 'package.json'), 'utf8'));
  for (const name of Object.keys(dependencies)) {
    const link = join(app, 'node_modules', name);
    await mkdir(dirname(link), {recursive:true});
    await symlink(await realpath(resolve('apps/node/node_modules', name)), link, 'junction');
  }
  const metadata = {source_commit:'a'.repeat(40), updater_protocol:1, data_epoch:1};
  await writeFile(join(version, '.nano-release.json'), JSON.stringify(metadata));
  await writeFile(join(version, '.release-manifest.json'), JSON.stringify({
    ...metadata, version:'1.2.3', platform:'win32-x64', package:'windows-x64.json',
    node_major:24, pnpm_version:'11.7.0', sha256:sha, size:1200, download_url:base+'windows-x64.json',
    installer:{size:2000, sha256:'c'.repeat(64), download_url:base+'Crewden-Setup-x64.exe'},
  }));
  if (crashModule) {
    // Scheduled tasks do not inherit the launching CLI's NODE_OPTIONS. Inject
    // the same failure only when the scheduled foreground CLI loads main.
    const main = join(lib, 'main.js');
    await writeFile(main, `import ${JSON.stringify(pathToFileURL(crashModule).href)};\n` + await readFile(main, 'utf8'));
  }
  await writeFile(join(version, '.ready'), sha);
  return join(lib, 'cli.js');
}

/** Exercise both pre-launch refusal paths against the real native adapter. */
export async function verifyReleaseGuard(cli: string, config: string) {
  const host = join(dirname(cli), 'GatewayHost.exe');
  const active = join(dirname(config), '.windows-active.json');
  const ready = resolve(dirname(cli), '../../../.ready');
  const serve = () => exec(host, ['serve', config, '250'], {timeout:5000, windowsHide:true});
  await writeFile(active, JSON.stringify({sha256:'invalid'}));
  await expect(serve()).rejects.toMatchObject({stderr:expect.stringContaining('Invalid active Windows release identity')});
  await rm(active);
  await writeFile(ready, 'c'.repeat(64));
  await expect(serve()).rejects.toMatchObject({stderr:expect.stringContaining('Windows release has not finished preparation')});
  await writeFile(ready, sha);
  await expect(readFile(join(dirname(config), '.gateway-state.json'))).rejects.toMatchObject({code:'ENOENT'});
}

/** Confirm that the scheduled process actually used this test's version and config. */
export async function verifyGatewayIdentity(cli: string, config: string) {
  const state = JSON.parse(await readFile(join(dirname(config), '.gateway-state.json'), 'utf8'));
  expect(state).toMatchObject({
    config_path: await realpath(config), ready:true, entry:cli,
    node_exec:resolve(dirname(cli), '../../../runtime/node.exe'),
    release:{kind:'managed', platform:'win32-x64', sha256:sha},
  });
  expect(state.process_start).toBeTruthy();
  expect(await processBirth(state.pid)).toBe(state.process_start);
  expect(JSON.parse(await readFile(join(dirname(config), '.windows-active.json'), 'utf8'))).toEqual({sha256:sha});
}
