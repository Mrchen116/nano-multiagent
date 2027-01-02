// Native Windows test for DesktopGatewayHost.exe isolation, birth verification,
// crash recovery, and clean takeover of feat-781 Crewden-Gateway-* tasks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, mkdir, copyFile, writeFile, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const exec = promisify(execFile);

const fixture = `
  const { spawn } = require('node:child_process');
  const { writeFileSync, readFileSync } = require('node:fs');
  const { join, dirname } = require('node:path');
  const root = dirname(process.argv[process.argv.indexOf('--config') + 1]);
  const dsh = spawn(process.execPath, ['-e', 'setInterval(() => {}, 5000)'], {stdio: 'ignore'});
  writeFileSync(join(root, 'pids.json'), JSON.stringify([process.pid, dsh.pid, process.env.CREWDEN_DESKTOP_MANAGED || '']));
  require('node:readline').createInterface({input: process.stdin}).on('line', line => {
    if (line === 'stop' && readFileSync(join(root, 'mode'), 'utf8') === 'drain') {
      writeFileSync(join(root, 'drained'), 'yes');
      process.exit();
    }
  });
`;

async function waitJson(path, attempts = 150) {
  for (let i = 0; i < attempts; i++) {
    try {
      return JSON.parse(await readFile(path, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
      await delay(100);
    }
  }
  throw new Error(`Timed out waiting for ${path}`);
}

function serve(host, config) {
  const proc = spawn(host, ['serve', config, '250'], { stdio: 'ignore', windowsHide: true });
  const exit = new Promise((done, reject) => {
    proc.once('error', reject);
    proc.once('exit', done);
  });
  return { process: proc, exit };
}

test(
  'DesktopGatewayHost isolates CrewdenDesktop tasks/pipes and cleanly retires standalone feat-781 tasks on takeover',
  { skip: process.platform !== 'win32', timeout: 120_000 },
  async () => {
    const temp = await mkdtemp(join(tmpdir(), 'CrewdenDesktopHost '));
    const sha = 'b'.repeat(64);
    const desktopRoot = join(temp, 'desktop', 'versions', sha);
    const cli = join(desktopRoot, 'apps', 'node', 'lib', 'cli.js');
    const desktopHost = join(dirname(cli), 'DesktopGatewayHost.exe');

    const standaloneSha = 'c'.repeat(64);
    const standaloneRoot = join(temp, 'standalone', 'versions', standaloneSha);
    const standaloneCli = join(standaloneRoot, 'apps', 'node', 'lib', 'cli.js');
    const standaloneHost = join(dirname(standaloneCli), 'GatewayHost.exe');

    const connDir = join(temp, 'conn');
    const config = join(connDir, 'config.yaml');
    const runDesktop = async (...args) =>
      (await exec(desktopHost, args, { windowsHide: true, timeout: 15_000 })).stdout.trim();
    const runStandalone = async (...args) =>
      (await exec(standaloneHost, args, { windowsHide: true, timeout: 15_000 })).stdout.trim();

    let controller;
    let fakeDesktop;
    try {
      await mkdir(dirname(cli), { recursive: true });
      await mkdir(join(desktopRoot, 'runtime'), { recursive: true });
      await mkdir(connDir, { recursive: true });
      await writeFile(join(desktopRoot, '.ready'), sha);
      await copyFile(process.execPath, join(desktopRoot, 'runtime', 'node.exe'));
      await copyFile(resolve('dist/desktop-windows-build/DesktopGatewayHost.exe'), desktopHost);
      await writeFile(cli, fixture);
      await writeFile(
        join(dirname(cli), 'update-worker.js'),
        `
        const fs = require('node:fs'), path = require('node:path');
        const home = path.dirname(process.argv[2]);
        fs.writeFileSync(path.join(home, 'worker-result'), JSON.stringify({
          op: process.argv[3],
          desktopManaged: process.env.CREWDEN_DESKTOP_MANAGED,
          proxyBrokerUrl: process.env.CREWDEN_DESKTOP_PROXY_BROKER_URL || ''
        }));
        process.exit(0);
      `,
      );
      await writeFile(config, '{}');
      await writeFile(join(connDir, 'mode'), 'drain');

      // 1. Verify standalone feat-781 coexistence & clean takeover without deleting .windows-active.json
      if (existsSync(resolve('dist/windows-build/GatewayHost.exe'))) {
        await mkdir(dirname(standaloneCli), { recursive: true });
        await mkdir(join(standaloneRoot, 'runtime'), { recursive: true });
        await writeFile(join(standaloneRoot, '.ready'), standaloneSha);
        await copyFile(process.execPath, join(standaloneRoot, 'runtime', 'node.exe'));
        await copyFile(resolve('dist/windows-build/GatewayHost.exe'), standaloneHost);
        await writeFile(standaloneCli, fixture);
        await writeFile(join(connDir, '.windows-active.json'), JSON.stringify({ sha256: standaloneSha }));

        await runStandalone('start', config, '250', 'true');
        const [legacyPid, legacyDsh] = await waitJson(join(connDir, 'pids.json'));
        assert.match(await runDesktop('birth', String(legacyPid)), /^\d+$/);

        await exec(desktopHost, ['stop', config, '0', ''], {
          env: {...process.env, CREWDEN_DESKTOP_EXIT_DEADLINE_MS:String(Date.now()+2000)}, timeout:3000,
        });
        assert.match(await runDesktop('birth', String(legacyPid)), /^\d+$/);
        assert.equal(await runDesktop('retire-standalone', config, String(legacyPid), ''), 'retired');
        for (let i = 0; i < 40 && (await runDesktop('birth', String(legacyPid))); i++) await delay(50);
        assert.equal(await runDesktop('birth', String(legacyPid)), '');
        for (let i = 0; i < 40 && (await runDesktop('birth', String(legacyDsh))); i++) await delay(50);
        assert.equal(await runDesktop('birth', String(legacyDsh)), '');
        // .windows-active.json must remain intact for Crewden.lnk coexistence
        assert.equal(
          JSON.parse(await readFile(join(connDir, '.windows-active.json'), 'utf8')).sha256,
          standaloneSha,
        );
        await rm(join(connDir, 'pids.json'), { force: true });
        await rm(join(connDir, 'drained'), { force: true });
      }

      // 2. Verify DesktopGatewayHost serve, verbatim \\?\ path stripping, CrewdenDesktop.exe proxy broker PID recognition, worker launch, and graceful drain
      const fakeDesktopExe = join(temp, 'CrewdenDesktop.exe');
      await copyFile(process.execPath, fakeDesktopExe);
      fakeDesktop = spawn(fakeDesktopExe, ['-e', 'setInterval(() => {}, 5000)'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      await writeFile(
        join(temp, 'desktop', 'proxy-broker.json'),
        JSON.stringify({
          port: 19090,
          token: 'broker-test-token',
          generation: 'gen-1',
          pid: fakeDesktop.pid,
        }),
      );
      await writeFile(
        join(connDir, '.desktop-active.json'),
        JSON.stringify({
          managed_by: 'crewden-desktop',
          sha256: sha,
          version_root: '\\\\?\\' + desktopRoot,
        }),
      );
      controller = serve(desktopHost, '\\\\?\\' + config);
      const [gwPid, dshPid, managedFlag] = await waitJson(join(connDir, 'pids.json'));
      assert.equal(managedFlag, '1');
      const birth = await runDesktop('birth', String(gwPid));
      assert.match(birth, /^\d+$/);

      const op = randomUUID();
      await runDesktop('launch-worker', config, op, String(gwPid), birth);
      const workerResult = await waitJson(join(connDir, 'worker-result'));
      assert.equal(workerResult.op, op);
      assert.equal(workerResult.desktopManaged, '1');
      assert.equal(workerResult.proxyBrokerUrl, 'http://crewden:broker-test-token@127.0.0.1:19090');

      await assert.rejects(runDesktop('stop', config, String(gwPid), 'wrong-birth'), /identity changed/);
      await runDesktop('stop', config, String(gwPid), birth);
      assert.equal(await controller.exit, 0);
      assert.equal(await readFile(join(connDir, 'drained'), 'utf8'), 'yes');
      for (let i = 0; i < 40 && (await runDesktop('birth', String(dshPid))); i++) await delay(50);
      assert.equal(await runDesktop('birth', String(dshPid)), '');

      // 3. Verify Task Scheduler start + crash auto-recovery + autostart-off without stopping live job
      await rm(join(connDir, 'pids.json'), { force: true });
      assert.equal(await runDesktop('start', config, '250', 'true'), 'enabled');
      const [firstPid] = await waitJson(join(connDir, 'pids.json'));
      await rm(join(connDir, 'pids.json'), { force: true });
      process.kill(firstPid);
      const [recoveredPid] = await waitJson(join(connDir, 'pids.json'), 250);
      assert.notEqual(firstPid, recoveredPid);
      const recoveredBirth = await runDesktop('birth', String(recoveredPid));
      assert.equal(await runDesktop('autostart-off', config, '250', 'false'), 'disabled');
      // Turning off login autostart must not kill the currently running job
      assert.equal(await runDesktop('birth', String(recoveredPid)), recoveredBirth);
      await runDesktop('stop', config, String(recoveredPid), recoveredBirth);
      // A wedged child with a 30s grace must still go down with its desktop Job.
      await rm(join(connDir, 'pids.json'), { force:true });
      await writeFile(join(connDir, 'mode'), 'wedged');
      await runDesktop('start', config, '30000', 'false');
      const [blocked, descendant] = await waitJson(join(connDir, 'pids.json'));
      // Simulate a crash leaving the preceding generation's PID in gateway-state.
      await exec(desktopHost, ['stop', config, String(recoveredPid), recoveredBirth], {
        env: {...process.env, CREWDEN_DESKTOP_EXIT_DEADLINE_MS:String(Date.now()+3000)}, timeout:4000,
      });
      for (const pid of [blocked, descendant]) {
        for (let i=0; i<30 && await runDesktop('birth',String(pid)); i++) await delay(50);
        assert.equal(await runDesktop('birth',String(pid)), '');
      }
      // 4. Verify BUG-W09 (Birth never throws on System/protected PIDs, returning "" on ACCESS_DENIED / exited),
      // BUG-W08 (PrepareInstall empty user folder + non-empty unrelated rejection + Crewden marker reuse),
      // BUG-W10 (prepare-overwrite falls through on broken shell binary),
      // BUG-W13/W28 (SelectedPackage switch lease, corrupt switch fallback, proxy-broker refresh & dev-repo-root discovery).
      assert.match(await runDesktop('birth', '4'), /^(\d+)?$/);
      assert.equal(await runDesktop('birth', '0'), '');

      const emptyDir = join(temp, 'e');
      await mkdir(emptyDir, { recursive: true });
      await runDesktop('prepare-install', emptyDir);

      const unrelatedDir = join(temp, 'u');
      await mkdir(unrelatedDir, { recursive: true });
      await writeFile(join(unrelatedDir, 'keep.txt'), 'do-not-touch');
      await assert.rejects(runDesktop('prepare-install', unrelatedDir), /Folder already in use/);

      const reuseDir = join(temp, 'r');
      await mkdir(join(reuseDir, 'data', 'desktop'), { recursive: true });
      await runDesktop('prepare-install', reuseDir);

      const brokenShell = join(temp, 'BrokenCrewdenDesktop.exe');
      await writeFile(brokenShell, 'not-a-valid-pe');
      await runDesktop('prepare-overwrite', brokenShell, join(temp, 'desktop'));

      // SelectedPackage: active .desktop-switch.json + live lease picks target_sha256 without overwriting .desktop-active.json.
      const targetSha = 'd'.repeat(64);
      const targetRoot = join(temp, 'desktop', 'versions', targetSha);
      const targetCli = join(targetRoot, 'apps', 'node', 'lib', 'cli.js');
      await mkdir(dirname(targetCli), { recursive: true });
      await mkdir(join(targetRoot, 'runtime'), { recursive: true });
      await writeFile(join(targetRoot, '.ready'), targetSha);
      await copyFile(process.execPath, join(targetRoot, 'runtime', 'node.exe'));
      await writeFile(
        targetCli,
        `
        const { writeFileSync } = require('node:fs');
        const { join, dirname } = require('node:path');
        const root = dirname(process.argv[process.argv.indexOf('--config') + 1]);
        writeFileSync(join(root, 'selected-target.json'), JSON.stringify({
          pid: process.pid,
          sha: ${JSON.stringify(targetSha)},
          proxy: process.env.CREWDEN_DESKTOP_PROXY_BROKER_URL || ''
        }));
        require('node:readline').createInterface({input: process.stdin}).on('line', line => {
          if (line === 'stop') process.exit(0);
        });
      `,
      );
      const selfBirth = await runDesktop('birth', String(process.pid));
      const switchOp = randomUUID();
      await writeFile(
        join(connDir, '.desktop-switch.json'),
        JSON.stringify({
          operation_id: switchOp,
          worker_pid: process.pid,
          worker_birth: selfBirth,
          previous_sha256: sha,
          target_sha256: targetSha,
        }),
      );
      await writeFile(
        join(connDir, '.node-update.json'),
        JSON.stringify({
          operation_id: switchOp,
          worker_pid: process.pid,
          worker_birth: selfBirth,
          heartbeat: Date.now(),
          state: 'switching',
        }),
      );
      controller = serve(desktopHost, config);
      const selectedTarget = await waitJson(join(connDir, 'selected-target.json'));
      assert.equal(selectedTarget.sha, targetSha);
      const targetBirth = await runDesktop('birth', String(selectedTarget.pid));
      await runDesktop('stop', config, String(selectedTarget.pid), targetBirth);
      assert.equal(await controller.exit, 0);

      // Corrupt .desktop-switch.json must NOT crash Serve(); falls back to .desktop-active.json.
      await writeFile(join(connDir, '.desktop-switch.json'), '{corrupt');
      await rm(join(connDir, 'pids.json'), { force: true });
      await writeFile(join(connDir, 'mode'), 'drain');
      controller = serve(desktopHost, config);
      const [fallbackPid] = await waitJson(join(connDir, 'pids.json'));
      const fallbackBirth = await runDesktop('birth', String(fallbackPid));
      await runDesktop('stop', config, String(fallbackPid), fallbackBirth);
      assert.equal(await controller.exit, 0);
      await rm(join(connDir, '.desktop-switch.json'), { force: true });
      await rm(join(connDir, '.node-update.json'), { force: true });

      // --dev-repo-root proxy discovery: sibling desktop/proxy-broker.json discovered from nano/connections/<id>/config.yaml.
      const devRepo = join(temp, 'dev-repo');
      const devCli = join(devRepo, 'apps', 'node', 'lib', 'cli.js');
      const devHost = join(dirname(devCli), 'DesktopGatewayHost.exe');
      const isoRoot = join(temp, 'iso-dev');
      const devConnDir = join(isoRoot, 'nano', 'connections', 'solo-local');
      const devConfig = join(devConnDir, 'config.yaml');
      await mkdir(dirname(devCli), { recursive: true });
      await mkdir(join(devRepo, 'runtime'), { recursive: true });
      await mkdir(join(isoRoot, 'desktop'), { recursive: true });
      await mkdir(devConnDir, { recursive: true });
      await copyFile(process.execPath, join(devRepo, 'runtime', 'node.exe'));
      await copyFile(resolve('dist/desktop-windows-build/DesktopGatewayHost.exe'), devHost);
      await writeFile(devConfig, '{}');
      await writeFile(
        join(isoRoot, 'desktop', 'proxy-broker.json'),
        JSON.stringify({ port: 19191, token: 'dev-token', generation: 'dev-gen-1', pid: fakeDesktop.pid }),
      );
      await writeFile(
        devCli,
        `
        const { writeFileSync } = require('node:fs');
        const { join, dirname } = require('node:path');
        const root = dirname(process.argv[process.argv.indexOf('--config') + 1]);
        writeFileSync(join(root, 'dev-proxy.json'), JSON.stringify({
          pid: process.pid,
          proxy: process.env.CREWDEN_DESKTOP_PROXY_BROKER_URL || '',
          gen: process.env.CREWDEN_DESKTOP_PROXY_GENERATION || ''
        }));
        require('node:readline').createInterface({input: process.stdin}).on('line', line => {
          if (line === 'stop') process.exit(0);
        });
      `,
      );
      controller = serve(devHost, devConfig);
      const devProxy = await waitJson(join(devConnDir, 'dev-proxy.json'));
      assert.equal(devProxy.proxy, 'http://crewden:dev-token@127.0.0.1:19191');
      assert.equal(devProxy.gen, 'dev-gen-1');
      const devBirth = (await exec(devHost, ['birth', String(devProxy.pid)], { windowsHide: true, timeout: 15_000 })).stdout.trim();
      await exec(devHost, ['stop', devConfig, String(devProxy.pid), devBirth], { windowsHide: true, timeout: 15_000 });
      assert.equal(await controller.exit, 0);
    } finally {
      if (fakeDesktop && fakeDesktop.exitCode === null) fakeDesktop.kill();
      if (controller && controller.process.exitCode === null) controller.process.kill();
      await exec(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          'Get-ScheduledTask | Where-Object {$_.Actions.Execute -eq $env:TEST_DESKTOP_HOST -or $_.Actions.Execute -eq $env:TEST_STANDALONE_HOST} | Unregister-ScheduledTask -Confirm:$false',
        ],
        { env: { ...process.env, TEST_DESKTOP_HOST: desktopHost, TEST_STANDALONE_HOST: standaloneHost } },
      ).catch(() => {});
      await rm(temp, { force: true, recursive: true, maxRetries: 10, retryDelay: 100 });
    }
  },
);

test('DesktopGatewayHost.cs preserves release CrewdenDesktop process name, verbatim path stripping, and bounded uninstall stop', async () => {
  const source = await readFile(
    resolve('packaging/desktop/windows/DesktopGatewayHost.cs'),
    'utf8',
  );
  assert.match(
    source,
    /String\.Equals\(processName,\s*"CrewdenDesktop",\s*StringComparison\.OrdinalIgnoreCase\)/,
  );
  assert.match(
    source,
    /String\.Equals\(processName,\s*"crewden-desktop",\s*StringComparison\.OrdinalIgnoreCase\)/,
  );
  assert.match(source, /static string StripVerbatimPrefix\(string path\)/);
  assert.match(source, /path\.StartsWith\(@"\\\\\?\\UNC\\",\s*StringComparison\.OrdinalIgnoreCase\)/);
  assert.match(source, /string config = Path\.GetFullPath\(StripVerbatimPrefix\(call\.ArgConfig\)\);/);
  assert.match(source, /stop\.WaitForExit\(35000\)/);
  assert.match(source, /new ProcessStartInfo\(shell,\s*"--stop"\)\s*\{UseShellExecute = false,\s*CreateNoWindow = true\}/);
  // External 04: asynchronous control pipe + graceful check in IOException prevent Serve() deadlocks.
  assert.match(source, /PipeOptions\.Asynchronous/);
  assert.match(source, /BeginWaitForConnection\(null,\s*null\)/);
  assert.match(source, /WaitHandle\.WaitAny\(new WaitHandle\[\]\s*\{\s*pending\.AsyncWaitHandle,\s*graceful\s*\}\)/);
  // Candidate A: empty private directory created by an interrupted PrepareInstall may be reused.
  assert.match(source, /Directory\.EnumerateFileSystemEntries\(dir\.FullName\)\.GetEnumerator\(\)/);
  // Candidate F: per-operation update task naming prevents silent drop and cross-deletion.
  assert.match(source, /return taskKey \+ "-Update-" \+ operationId\.ToString\("N"\);/);
  assert.match(source, /DeleteTaskIfPresent\(folder,\s*UpdateTaskName\(TaskKey\(config\),\s*opId\)\);/);
  // P2-4 & P3-4: Win32Exception 299/87 handling and UTF-8 worker log capture.
  assert.match(source, /ex\.NativeErrorCode == 5 \|\| ex\.NativeErrorCode == 299 \|\| ex\.NativeErrorCode == 87/);
  assert.match(source, /StandardOutputEncoding = Utf8,\s*StandardErrorEncoding = Utf8/);
  // BUG-W08/W09/W11/W28: TokenOwner admin reinstall, Birth ACCESS_DENIED, StopInstallation pipe fallback, started null guard, loop env refresh.
  assert.match(source, /WindowsIdentity\.GetCurrent\(\)\.Owner/);
  assert.match(source, /if \(error == 87 \|\| error == 5\) return "";/);
  assert.match(source, /if \(started != null\) started\.Stop\(\);/);
  assert.match(source, /ApplyDesktopHostEnv\(package,\s*config\);/);
});
