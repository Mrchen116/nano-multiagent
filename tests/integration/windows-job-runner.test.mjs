import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const RUNNER_EXE = join(ROOT, 'packages', 'cli-runtime', 'lib', 'WindowsJobRunner.exe');

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

async function waitForFileText(filePath, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(filePath)) {
      const text = readFileSync(filePath, 'utf8').trim();
      if (text) return text;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for ${filePath}`);
}

async function waitForPidGone(pid, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Process ${pid} survived longer than ${timeoutMs}ms`);
}

// Grandchild spawner script: spawns a detached sleeping grandchild, records its PID to file,
// and optionally exits immediately (Sweep 1) or stays alive (Sweep 2 / Sweep 3).
const CHILD_WITH_GRANDCHILD_SCRIPT = `
const { spawn } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const [pidFile, mode, exitCodeRaw] = process.argv.slice(1);
if (process.env.NANO_JOB_RUNNER_SPEC) {
  process.stderr.write('LEAKED_SPEC_ENV');
  process.exit(99);
}
const grand = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], {
  detached: true,
  stdio: 'ignore',
  windowsHide: true,
});
grand.unref();
writeFileSync(pidFile, String(grand.pid));
if (mode === 'exit-now') {
  process.exit(Number(exitCodeRaw || 0));
}
setInterval(() => {}, 60000);
`;

test(
  'WindowsJobRunner sweeps orphaned grandchildren when child exits non-zero, strips spec env, and preserves exit code (Sweep 1)',
  { skip: process.platform !== 'win32' },
  async () => {
    assert.equal(existsSync(RUNNER_EXE), true, `Expected compiled ${RUNNER_EXE}`);
    const { wrapWithWindowsJobRunner } = await import('../../packages/cli-runtime/lib/drivers/windows-job-runner.js');
    const dir = mkdtempSync(join(tmpdir(), 'nano-win-job-s1-'));
    try {
      const pidFile = join(dir, 'grandchild.pid');
      const wrapped = wrapWithWindowsJobRunner(
        {
          command: process.execPath,
          args: ['-e', CHILD_WITH_GRANDCHILD_SCRIPT, pidFile, 'exit-now', '42'],
          env: { ...process.env },
          windowsVerbatimArguments: false,
        },
        { platform: 'win32', runnerPath: RUNNER_EXE, parentPid: process.pid },
      );
      assert.equal(wrapped.wrapped, true);

      let stdout = '';
      let stderr = '';
      const child = spawn(wrapped.command, wrapped.args, {
        env: wrapped.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
      });
      child.stdout.on('data', (d) => {
        stdout += d.toString();
      });
      child.stderr.on('data', (d) => {
        stderr += d.toString();
      });
      const exitCode = await new Promise((resolveExit, rejectExit) => {
        child.once('error', rejectExit);
        child.once('close', (code) => resolveExit(code));
      });
      assert.equal(stdout, '', 'WindowsJobRunner must never pollute stdout');
      assert.equal(stderr, '', `Unexpected stderr: ${stderr}`);
      assert.equal(exitCode, 42);
      const grandPid = Number(await waitForFileText(pidFile));
      await waitForPidGone(grandPid, 4_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  'WindowsJobRunner releases job on clean exit (code 0) so intentionally opened apps/services survive',
  { skip: process.platform !== 'win32' },
  async () => {
    assert.equal(existsSync(RUNNER_EXE), true, `Expected compiled ${RUNNER_EXE}`);
    const { wrapWithWindowsJobRunner } = await import('../../packages/cli-runtime/lib/drivers/windows-job-runner.js');
    const dir = mkdtempSync(join(tmpdir(), 'nano-win-job-clean-'));
    let grandPid = 0;
    let child;
    try {
      const pidFile = join(dir, 'grandchild-clean.pid');
      const wrapped = wrapWithWindowsJobRunner(
        {
          command: process.execPath,
          args: ['-e', CHILD_WITH_GRANDCHILD_SCRIPT, pidFile, 'exit-now', '0'],
          env: { ...process.env },
          windowsVerbatimArguments: false,
        },
        { platform: 'win32', runnerPath: RUNNER_EXE, parentPid: process.pid },
      );
      let stdout = '';
      let stderr = '';
      child = spawn(wrapped.command, wrapped.args, {
        env: wrapped.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
      });
      child.stdout.on('data', (d) => {
        stdout += d.toString();
      });
      child.stderr.on('data', (d) => {
        stderr += d.toString();
      });
      const exitCode = await new Promise((resolveExit, rejectExit) => {
        child.once('error', rejectExit);
        // Wait for process exit rather than stdio close: the surviving detached grandchild
        // can hold inherited pipe handles on Windows until terminated in finally.
        child.once('exit', (code) => resolveExit(code));
      });
      grandPid = Number(await waitForFileText(pidFile));
      assert.equal(stdout, '', 'WindowsJobRunner must never pollute stdout');
      assert.equal(stderr, '', `Unexpected stderr: ${stderr}`);
      assert.equal(exitCode, 0);
      await new Promise((r) => setTimeout(r, 400));
      assert.equal(isPidAlive(grandPid), true, 'Clean exit (code 0) must not kill intentionally launched child');
    } finally {
      child?.stdin?.destroy();
      child?.stdout?.destroy();
      child?.stderr?.destroy();
      if (grandPid > 0) {
        try { process.kill(grandPid); } catch {}
      }
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  'WindowsJobRunner sweeps grandchildren when wrapper is killed (Sweep 3) and when parent Node dies (Sweep 2)',
  { skip: process.platform !== 'win32' },
  async () => {
    assert.equal(existsSync(RUNNER_EXE), true, `Expected compiled ${RUNNER_EXE}`);
    const { wrapWithWindowsJobRunner } = await import('../../packages/cli-runtime/lib/drivers/windows-job-runner.js');
    const dir = mkdtempSync(join(tmpdir(), 'nano-win-job-s23-'));
    let runner3;
    let parentProc;
    try {
      // Sweep 3: killing wrapper directly triggers KILL_ON_JOB_CLOSE for child + grandchild.
      const pidFile3 = join(dir, 'grand3.pid');
      const wrapped3 = wrapWithWindowsJobRunner(
        {
          command: process.execPath,
          args: ['-e', CHILD_WITH_GRANDCHILD_SCRIPT, pidFile3, 'stay-alive', '0'],
          env: { ...process.env },
          windowsVerbatimArguments: false,
        },
        { platform: 'win32', runnerPath: RUNNER_EXE, parentPid: process.pid },
      );
      runner3 = spawn(wrapped3.command, wrapped3.args, {
        env: wrapped3.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
      });
      const grandPid3 = Number(await waitForFileText(pidFile3));
      assert.equal(isPidAlive(grandPid3), true);
      runner3.kill();
      await new Promise((r) => runner3.once('close', r));
      runner3 = undefined;
      await waitForPidGone(grandPid3, 4_000);

      // Sweep 2: killing intermediate parent Node triggers parent-handle watch to sweep grandchild.
      const pidFile2 = join(dir, 'grand2.pid');
      const parentScript = `
        const { spawn } = require('node:child_process');
        const runner = process.argv[1];
        const script = process.argv[2];
        const pidFile = process.argv[3];
        const spec = JSON.stringify({
          application: process.execPath,
          commandLine: '"' + process.execPath + '" -e "' + script.replace(/"/g, '\\\\"').replace(/\\r?\\n/g, ' ') + '" "' + pidFile + '" stay-alive 0',
          parentPid: process.pid,
        });
        spawn(runner, ['--spec-env', 'NANO_JOB_RUNNER_SPEC'], {
          env: { ...process.env, NANO_JOB_RUNNER_SPEC: spec },
          stdio: 'ignore',
          windowsHide: true,
        });
        setInterval(() => {}, 60000);
      `;
      parentProc = spawn(
        process.execPath,
        ['-e', parentScript, RUNNER_EXE, CHILD_WITH_GRANDCHILD_SCRIPT, pidFile2],
        { stdio: 'ignore', windowsHide: true },
      );
      const grandPid2 = Number(await waitForFileText(pidFile2));
      assert.equal(isPidAlive(grandPid2), true);
      parentProc.kill();
      await new Promise((r) => parentProc.once('close', r));
      parentProc = undefined;
      await waitForPidGone(grandPid2, 5_000);
    } finally {
      try { runner3?.kill(); } catch {}
      try { parentProc?.kill(); } catch {}
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  'WindowsJobRunner closes CliProcess cleanly across rapid startup/close race windows without leaking pipes or PIDs',
  { skip: process.platform !== 'win32' },
  async () => {
    assert.equal(existsSync(RUNNER_EXE), true, `Expected compiled ${RUNNER_EXE}`);
    const { CliProcess } = await import('../../packages/cli-runtime/lib/drivers/cli-process.js');
    const dir = mkdtempSync(join(tmpdir(), 'nano-win-job-race-'));
    const recordedPids = [];
    try {
      const delaysMs = [0, 0, 0, 5, 10, 15, 20, 25, 30, 35, 40, 50, 0, 10, 20];
      for (let i = 0; i < delaysMs.length; i++) {
        const pidFile = join(dir, `child-${i}.pid`);
        const script = `require('node:fs').writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 60000);`;
        const proc = new CliProcess(process.execPath, ['-e', script, pidFile], dir, {
          env: { ...process.env, NANO_WINDOWS_JOB_RUNNER_PATH: RUNNER_EXE },
          closeTimeoutMs: 3_000,
        });
        if (delaysMs[i] > 0) {
          await new Promise((r) => setTimeout(r, delaysMs[i]));
        }
        await proc.close();
        if (existsSync(pidFile)) {
          const pid = Number(readFileSync(pidFile, 'utf8').trim());
          if (Number.isInteger(pid) && pid > 0) recordedPids.push(pid);
        }
      }
      for (const pid of recordedPids) {
        await waitForPidGone(pid, 4_000);
      }
    } finally {
      for (const pid of recordedPids) {
        try { process.kill(pid); } catch {}
      }
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  'WindowsJobRunner works cleanly inside a nested outer KILL_ON_JOB_CLOSE Job (GatewayHost topology)',
  { skip: process.platform !== 'win32' },
  async () => {
    assert.equal(existsSync(RUNNER_EXE), true, `Expected compiled ${RUNNER_EXE}`);
    const { wrapWithWindowsJobRunner } = await import('../../packages/cli-runtime/lib/drivers/windows-job-runner.js');
    const dir = mkdtempSync(join(tmpdir(), 'nano-win-job-nested-'));
    let cleanGrandPid = 0;
    let outerClean;
    let outerKill;
    try {
      // 1. Clean exit (code 0) under an outer KILL_ON_JOB_CLOSE Job preserves intentionally launched apps.
      const cleanPidFile = join(dir, 'nested-clean.pid');
      const innerClean = wrapWithWindowsJobRunner(
        {
          command: process.execPath,
          args: ['-e', CHILD_WITH_GRANDCHILD_SCRIPT, cleanPidFile, 'exit-now', '0'],
          env: { ...process.env },
          windowsVerbatimArguments: false,
        },
        { platform: 'win32', runnerPath: RUNNER_EXE, parentPid: process.pid },
      );
      const outerCleanSpec = wrapWithWindowsJobRunner(
        {
          command: innerClean.command,
          args: innerClean.args,
          env: innerClean.env,
          windowsVerbatimArguments: innerClean.windowsVerbatimArguments,
        },
        { platform: 'win32', runnerPath: RUNNER_EXE, parentPid: process.pid },
      );
      let cleanStderr = '';
      outerClean = spawn(outerCleanSpec.command, outerCleanSpec.args, {
        env: outerCleanSpec.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
      });
      outerClean.stderr.on('data', (d) => { cleanStderr += d.toString(); });
      const cleanCode = await new Promise((resolveExit, rejectExit) => {
        outerClean.once('error', rejectExit);
        outerClean.once('exit', (code) => resolveExit(code));
      });
      cleanGrandPid = Number(await waitForFileText(cleanPidFile));
      assert.equal(cleanStderr, '', `Unexpected stderr: ${cleanStderr}`);
      assert.equal(cleanCode, 0);
      await new Promise((r) => setTimeout(r, 400));
      assert.equal(isPidAlive(cleanGrandPid), true, 'Nested clean exit (code 0) must keep intentionally launched child');

      // 2. Stopping the outer Job reaps inner runner, child, and detached grandchild with stdio closed.
      const killPidFile = join(dir, 'nested-kill.pid');
      const innerKill = wrapWithWindowsJobRunner(
        {
          command: process.execPath,
          args: ['-e', CHILD_WITH_GRANDCHILD_SCRIPT, killPidFile, 'stay-alive', '0'],
          env: { ...process.env },
          windowsVerbatimArguments: false,
        },
        { platform: 'win32', runnerPath: RUNNER_EXE, parentPid: process.pid },
      );
      const outerKillSpec = wrapWithWindowsJobRunner(
        {
          command: innerKill.command,
          args: innerKill.args,
          env: innerKill.env,
          windowsVerbatimArguments: innerKill.windowsVerbatimArguments,
        },
        { platform: 'win32', runnerPath: RUNNER_EXE, parentPid: process.pid },
      );
      outerKill = spawn(outerKillSpec.command, outerKillSpec.args, {
        env: outerKillSpec.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true,
      });
      const killGrandPid = Number(await waitForFileText(killPidFile));
      assert.equal(isPidAlive(killGrandPid), true);
      outerKill.kill();
      await new Promise((r) => outerKill.once('close', r));
      outerKill = undefined;
      await waitForPidGone(killGrandPid, 4_000);
    } finally {
      outerClean?.stdin?.destroy();
      outerClean?.stdout?.destroy();
      outerClean?.stderr?.destroy();
      try { outerKill?.kill(); } catch {}
      if (cleanGrandPid > 0) {
        try { process.kill(cleanGrandPid); } catch {}
      }
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
