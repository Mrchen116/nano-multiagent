import { reapTestProcesses } from '../../../tests/process-cleanup.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import { CliMainRuntime } from '../src/index.js';
import * as driversMod from '../src/drivers/drivers.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeCodexCfg(root: string, agentId: string): AgentConfiguration {
  return {
    agentId,
    agentHome: join(root, 'home'),
    mainRuntime: 'codex',
    provider: 'codex',
    model: 'gpt-5',
    workspace: join(root, 'work'),
    mode: 'single_thread',
    revision: 'rev-1',
  };
}

async function submitAndDrain(
  runtime: CliMainRuntime,
  agentId: string,
  sessionId: string,
  inputId: string,
  text: string,
): Promise<void> {
  await runtime.request('session.submit', {
    sessionId,
    inputId,
    mode: 'followup',
    content: [{ type: 'text', text }],
    source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: inputId },
  });
  await runtime.drainAgent(agentId);
}

afterEach(async () => {
  vi.restoreAllMocks();
  const dirs = tempDirs.splice(0, tempDirs.length);
  if (dirs.length > 0) await reapTestProcesses({ markerPaths: dirs });
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe('OPT-14 Part 1: tracked PID serialization, reap escalation, and teardown diagnostics', () => {
  it('tracks spawned PID per (agentId, cliSessionId), escalates SIGKILL before launching a replacement, and refuses launch if prior PID refuses to exit', async () => {
    const root = makeTempDir('nano-pid-serialize-');
    const cfg = makeCodexCfg(root, 'agent-pid');
    const livePids = new Set<number>([41001]);
    const reapedPids: number[] = [];
    let allowExitOnKill = false;
    let launchCount = 0;

    vi.spyOn(driversMod, 'openCliWorker').mockImplementation(async options => {
      launchCount += 1;
      const myPid = 41000 + launchCount;
      livePids.add(myPid);
      let ended = false;
      const closeFn = async () => {
        ended = true;
        if (myPid !== 41001) livePids.delete(myPid);
      };
      options.onSpawn?.({ pid: myPid, get exited() { return !livePids.has(myPid); }, get ended() { return ended; }, close: closeFn } as never);
      return {
        get ended() { return ended; },
        sessionId: options.sessionId ?? 'codex-tracked-thread',
        send: async () => {
          setTimeout(() => { void options.onEnd(`turn-${launchCount}`, 'completed', `reply-${launchCount}`, 10); }, 5);
          return `turn-${launchCount}`;
        },
        stop: async () => {},
        close: closeFn,
      };
    });

    const runtime = new CliMainRuntime({
      agents: [cfg],
      idleTimeoutMs: 900_000,
      pidExitWaitMs: 60,
      isProcessExited: pid => !livePids.has(pid),
      terminateTree: async pid => {
        reapedPids.push(pid);
        if (allowExitOnKill) livePids.delete(pid);
      },
    });
    await runtime.start();
    try {
      await runtime.request('session.ensure', { sessionId: 'sess-pid', agentId: cfg.agentId, ownerId: 'owner-1', cwd: cfg.workspace!, revision: 'rev-1' });
      await submitAndDrain(runtime, cfg.agentId, 'sess-pid', 'in-1', 'first');
      expect(launchCount).toBe(1);

      const slot = (runtime as unknown as { sessions: Map<string, never> }).sessions.get('sess-pid')!;
      await expect(runtime.hibernateSession(slot)).rejects.toThrow(/did not exit after SIGKILL escalation/);
      expect(reapedPids).toContain(41001);
      expect(runtime.getSessionState('sess-pid')).not.toBe('hibernated');

      await submitAndDrain(runtime, cfg.agentId, 'sess-pid', 'in-2', 'blocked while old pid alive');
      expect(launchCount).toBe(1);
      const observedBlocked = (await runtime.request('session.observe', { sessionId: 'sess-pid', afterSeq: -1 })) as {
        modelRuns: Array<{ attempts: Array<{ error?: { code?: string } }> }>;
      };
      expect(observedBlocked.modelRuns.at(-1)?.attempts.at(-1)?.error?.code).toBe('cli_writer_lock');

      allowExitOnKill = true;
      await submitAndDrain(runtime, cfg.agentId, 'sess-pid', 'in-3', 'now allowed');
      expect(launchCount).toBe(2);
      expect(livePids.has(41001)).toBe(false);
    } finally {
      allowExitOnKill = true;
      livePids.clear();
      await runtime.shutdown().catch(() => {});
    }
  });

  it('preserves cli_writer_lock when graceful driver.close() times out and subsequent SIGKILL reap still sees the PID alive', async () => {
    const root = makeTempDir('nano-close-timeout-reap-');
    const cfg = makeCodexCfg(root, 'agent-timeout-reap');
    const stuckPid = 41501;
    const livePids = new Set<number>([stuckPid]);

    vi.spyOn(driversMod, 'openCliWorker').mockImplementationOnce(async options => {
      let ended = false;
      const closeTimeout = async () => {
        ended = true;
        throw new Error('Timed out waiting for CLI process to close');
      };
      options.onSpawn?.({ pid: stuckPid, get exited() { return !livePids.has(stuckPid); }, get ended() { return ended; }, close: closeTimeout } as never);
      return {
        get ended() { return ended; },
        sessionId: 'codex-timeout-reap-thread',
        send: async () => {
          setTimeout(() => { void options.onEnd('turn-1', 'completed', 'reply-1', 10); }, 5);
          return 'turn-1';
        },
        stop: async () => {},
        close: closeTimeout,
      };
    });

    const runtime = new CliMainRuntime({
      agents: [cfg],
      idleTimeoutMs: 900_000,
      pidExitWaitMs: 40,
      isProcessExited: pid => !livePids.has(pid),
      terminateTree: async () => {},
    });
    await runtime.start();
    try {
      await runtime.request('session.ensure', { sessionId: 'sess-timeout-reap', agentId: cfg.agentId, ownerId: 'owner-1', cwd: cfg.workspace!, revision: 'rev-1' });
      await submitAndDrain(runtime, cfg.agentId, 'sess-timeout-reap', 'in-1', 'first');

      const slot = (runtime as unknown as { sessions: Map<string, never> }).sessions.get('sess-timeout-reap')!;
      let caught: unknown;
      try {
        await runtime.hibernateSession(slot);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error & { code?: string }).code).toBe('cli_writer_lock');
      expect((caught as Error & { cause?: Error }).cause?.message).toContain('Timed out waiting for CLI process to close');

      await submitAndDrain(runtime, cfg.agentId, 'sess-timeout-reap', 'in-2', 'second');
      const observed = (await runtime.request('session.observe', { sessionId: 'sess-timeout-reap', afterSeq: -1 })) as {
        modelRuns: Array<{ attempts: Array<{ error?: { code?: string } }> }>;
      };
      expect(observed.modelRuns.at(-1)?.attempts.at(-1)?.error?.code).toBe('cli_writer_lock');
    } finally {
      livePids.clear();
      await runtime.shutdown().catch(() => {});
    }
  });

  it('prunes exited CliProcess PIDs without probing or killing recycled PIDs, and skips raw process.kill when terminateTree is injected', async () => {
    const root = makeTempDir('nano-pid-recycled-');
    const cfg = makeCodexCfg(root, 'agent-recycled');
    const recycledPid = 42001;
    let firstProcExited = false;
    let launchCount = 0;
    const terminatedPids: number[] = [];

    vi.spyOn(driversMod, 'openCliWorker').mockImplementation(async options => {
      launchCount += 1;
      const myPid = launchCount === 1 ? recycledPid : 42002;
      let ended = false;
      const closeFn = async () => {
        ended = true;
        if (launchCount === 1) firstProcExited = true;
      };
      options.onSpawn?.({ pid: myPid, get exited() { return launchCount === 1 ? firstProcExited : ended; }, get ended() { return ended; }, close: closeFn } as never);
      return {
        get ended() { return ended; },
        sessionId: options.sessionId ?? 'codex-recycled-thread',
        send: async () => {
          setTimeout(() => { void options.onEnd(`turn-${launchCount}`, 'completed', `reply-${launchCount}`, 10); }, 5);
          return `turn-${launchCount}`;
        },
        stop: async () => {},
        close: closeFn,
      };
    });

    const killSpy = vi.spyOn(process, 'kill');
    const runtime = new CliMainRuntime({
      agents: [cfg],
      idleTimeoutMs: 900_000,
      isProcessExited: pid => pid !== recycledPid,
      terminateTree: async pid => {
        terminatedPids.push(pid);
        throw new Error('should not be invoked for exited CliProcess');
      },
    });
    await runtime.start();
    try {
      await runtime.request('session.ensure', { sessionId: 'sess-recycled', agentId: cfg.agentId, ownerId: 'owner-1', cwd: cfg.workspace!, revision: 'rev-1' });
      await submitAndDrain(runtime, cfg.agentId, 'sess-recycled', 'in-1', 'first');

      firstProcExited = true;
      const slot = (runtime as unknown as { sessions: Map<string, never> }).sessions.get('sess-recycled')!;
      await runtime.hibernateSession(slot);
      expect(runtime.getSessionState('sess-recycled')).toBe('hibernated');

      await submitAndDrain(runtime, cfg.agentId, 'sess-recycled', 'in-2', 'second');
      expect(launchCount).toBe(2);
      expect(terminatedPids).toEqual([]);
      expect(killSpy).not.toHaveBeenCalledWith(recycledPid, expect.anything());
      expect(killSpy).not.toHaveBeenCalledWith(-recycledPid, expect.anything());
    } finally {
      await runtime.shutdown().catch(() => {});
    }
  });

  it('does not report hibernated in finishTurnToIdleOrNext while a tracked PID from a failed launch is still alive', async () => {
    const root = makeTempDir('nano-live-pid-idle-');
    const cfg = makeCodexCfg(root, 'agent-live-pid');
    const lingeringPid = 43001;
    const livePids = new Set<number>([lingeringPid]);

    vi.spyOn(driversMod, 'openCliWorker').mockImplementationOnce(async options => {
      options.onSpawn?.({ pid: lingeringPid, get exited() { return !livePids.has(lingeringPid); }, get ended() { return false; }, close: async () => {} } as never);
      throw new Error('startup handshake boom');
    });

    const runtime = new CliMainRuntime({
      agents: [cfg],
      idleTimeoutMs: 900_000,
      pidExitWaitMs: 40,
      isProcessExited: pid => !livePids.has(pid),
      terminateTree: async () => {},
    });
    await runtime.start();
    try {
      await runtime.request('session.ensure', { sessionId: 'sess-live-pid', agentId: cfg.agentId, ownerId: 'owner-1', cwd: cfg.workspace!, revision: 'rev-1' });
      await submitAndDrain(runtime, cfg.agentId, 'sess-live-pid', 'in-1', 'fails on startup');
      expect(runtime.getSessionState('sess-live-pid')).toBe('idle_warm');
    } finally {
      livePids.clear();
      await runtime.shutdown().catch(() => {});
    }
  });
});
