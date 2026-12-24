import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {cpus, release, tmpdir, totalmem, userInfo} from 'node:os';
import {basename, dirname, join, sep} from 'node:path';
import {desktop} from './windows/desktop.mjs';
import {model} from './windows/probes.mjs';

const win = process.platform === 'win32';

function environment(root) {
  const tmp = join(root,'tmp');
  mkdirSync(tmp);
  const env = {HOME:root,TEMP:tmp,TMP:tmp,TMPDIR:tmp};
  if (!win) return {...env,PATH:'/usr/bin:/bin:/usr/sbin:/sbin'};
  const {SystemRoot,ComSpec,PATHEXT} = process.env;
  const APPDATA = join(root,'Roaming'), LOCALAPPDATA = join(root,'Local');
  mkdirSync(APPDATA);
  mkdirSync(LOCALAPPDATA);
  return {...env,SystemRoot,ComSpec,PATHEXT,USERPROFILE:root,APPDATA,LOCALAPPDATA,
    PATH:[join(SystemRoot,'System32'),SystemRoot,join(SystemRoot,'System32/WindowsPowerShell/v1.0')].join(';')};
}

async function candidate(input,sourceSha) {
  const exe = realpathSync(input);
  const roots = win ? [tmpdir()] : [tmpdir(),'/private/tmp'];
  assert(roots.some(dir => exe.startsWith(realpathSync(dir) + sep)));
  assert.equal(basename(exe),win ? 'CrewdenDesktop.exe' : 'crewden-desktop');
  const seed = join(dirname(exe),win ? 'seed-archives' : '../Resources/seed-archives');
  const defaults = join(seed,'desktop-defaults.json');
  if (existsSync(defaults)) assert(!JSON.parse(readFileSync(defaults)).default_im_origin);
  const platform = win ? 'win32-x64' : 'darwin-arm64';
  const manifest = JSON.parse(readFileSync(join(seed,'manifest.desktop-' + platform + '.json')));
  assert.equal(manifest.source_commit,sourceSha);
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(exe)) hash.update(bytes);
  return {exe,manifest,digest:hash.digest('hex')};
}

function runtime(root) {
  const {version,sha256,runtime_sha256,version_root} = JSON.parse(readFileSync(join(root,'desktop/seed-current.json')));
  assert.match(sha256,/^[a-f0-9]{64}$/);
  const dir = join(root,'desktop/versions',sha256);
  assert.equal(realpathSync(version_root),realpathSync(dir));
  realpathSync(join(dir,win ? 'runtime/node.exe' : 'runtime/bin/node'));
  return {version,sha256,runtime_sha256};
}

async function run(input,sourceSha,output) {
  const report = {
    schema:1, sourceSha, started:new Date().toISOString(), platform:process.platform,
    release:release(), arch:process.arch, cpu:cpus()[0].model, memory:totalmem(), driver:process.version,
    mode:'headless-host', model:'loopback', pollMs:25, rounds:[], stage:'candidate', ok:false
  };
  writeFileSync(output,JSON.stringify(report),{flag:'wx',mode:0o600});
  let root, stub, app;
  const measure = async (key,operation) => {
    report.stage = key;
    const start = performance.now();
    const value = await operation();
    report[key] = performance.now() - start;
    return value;
  };
  try {
    if (win) {
      report.stage = 'requires-disposable-windows-sandbox';
      const hosted = process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted' &&
        process.env.GITHUB_WORKFLOW_REF?.startsWith('Mrchen116/nano-multiagent/.github/workflows/desktop-benchmark.yml@');
      if (!hosted && userInfo().username !== 'WDAGUtilityAccount') throw Error('disposable machine required');
      report.windowsIsolation = hosted ? 'github-hosted' : 'sandbox';
      report.discardWindowsSandboxAfterRun = !hosted;
      report.stage = 'candidate';
    }
    const {exe,manifest,digest} = await candidate(input,sourceSha);
    report.exeSha256 = digest;
    // Keep the macOS IPC socket below the Unix path limit.
    root = realpathSync(mkdtempSync(join(win ? tmpdir() : '/private/tmp','crewden-bench-')));
    mkdirSync(join(root,'desktop'));
    writeFileSync(join(root,'desktop/updater-prefs.json'),'{"auto_update":false}');
    stub = await model();
    app = await desktop(root,exe,true,stub,{env:environment(root)});
    let binding;
    for (const phase of ['fresh','reopen']) {
      await measure(phase + 'ReadyMs',app.start);
      report.stage = 'runtime';
      if (phase === 'fresh') {
        report.bundle = runtime(root);
        assert.equal(report.bundle.sha256,manifest.sha256);
        assert.equal(report.bundle.version,manifest.version);
        binding = await measure('setupMs',app.create);
      } else {
        assert.deepEqual(runtime(root),report.bundle);
        await measure('restoreMs',() => app.history(binding));
      }
      for (let i = 0; i < 3; i++) {
        const turn = report.rounds.length + 1;
        const sample = {phase,turn,first:i === 0};
        report.rounds.push(sample);
        report.stage = 'turn-' + turn;
        await app.chat(turn,false,undefined,sample);
      }
      await measure(phase + 'HistoryMs',() => app.history(binding));
      await measure(phase + 'StopMs',app.shutdown);
    }
    report.identityAndHistoryVerified = true;
    report.ok = true;
    report.stage = 'done';
  } catch (error) {
    report.failure = error.code === 'ERR_ASSERTION' ? 'assertion' :
      error.message.startsWith('Timeout:') ? 'timeout' : 'operation';
    process.exitCode = 1;
  } finally {
    report.cleanup = true;
    try { await app?.shutdown(true); } catch { report.cleanup = false; }
    stub?.close();
    try {
      if (root && report.cleanup) rmSync(root,{recursive:true,force:true,maxRetries:10});
    } catch { report.cleanup = false; }
    if (!report.cleanup || process.exitCode) {
      report.ok = false;
      process.exitCode = 1;
    }
    writeFileSync(output,JSON.stringify(report,null,2) + '\n');
    console.log('benchmark', report.stage, 'ok', report.ok, 'cleanup', report.cleanup);
  }
}

const [input,sourceSha,output] = process.argv.slice(2);
if (!(win || process.platform === 'darwin') || process.argv.length !== 5 || !/^[a-f0-9]{40}$/.test(sourceSha)) {
  console.error('Usage on macOS/Windows: node tests/integration/desktop-benchmark.mjs <temporary-executable> <source-sha> <new.json>');
  process.exitCode = 1;
} else {
  run(input,sourceSha,output).catch(() => {
    console.error('Cannot create or update benchmark report');
    process.exitCode = 1;
  });
}
