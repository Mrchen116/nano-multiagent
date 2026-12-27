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
