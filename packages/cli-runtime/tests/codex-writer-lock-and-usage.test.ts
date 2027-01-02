import { writeCliFixture } from '../../../tests/cli-fixture.js';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import {
  classifyCliError,
  CliMainRuntime,
  isCodexActiveWriterError,
  normalizeTurnUsage,
} from '../src/index.js';
import * as driversMod from '../src/drivers/drivers.js';
import { reapCliTestProcesses } from './process-cleanup.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  const dirs = tempDirs.splice(0, tempDirs.length);
  if (dirs.length > 0) {
    await reapCliTestProcesses({ markerPaths: dirs });
  }
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('OPT-14 Part 1: Codex writer-lock classification, retry, and tracked PID serialization', () => {
  it('classifies Codex active writer errors with diagnosticCode=cli_writer_lock without degrading auth/rate health', () => {
    const detail = 'thread 019abc already has an active writer';
    expect(isCodexActiveWriterError(detail)).toBe(true);
    expect(isCodexActiveWriterError('thread not found')).toBe(false);
    expect(classifyCliError('codex', detail)).toEqual({
      category: null,
      confirmAuthWithProbe: false,
      diagnosticCode: 'cli_writer_lock',
    });
  });

  it('retries Codex thread/resume with bounded backoff on active writer lock without triggering session rehydration', async () => {
    const root = makeTempDir('nano-codex-lock-retry-');
    const agentHome = join(root, 'home');
    const workspace = join(root, 'work');
    const stateFile = join(root, 'resume-attempts.txt');
    const logFile = join(root, 'events.jsonl');
    writeFileSync(stateFile, '0', 'utf8');

    const fakeCodex = writeCliFixture(
      join(root, 'fake-codex-lock.mjs'),
      `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const stateFile = ${JSON.stringify(stateFile)};
const logFile = ${JSON.stringify(logFile)};
const log = entry => appendFileSync(logFile, JSON.stringify(entry) + '\\n');
let threadId = 'codex-lock-thread-1';
let turnSeq = 0;

createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ id: msg.id, result: { ok: true } }) + '\\n');
    return;
  }
  if (msg.method === 'thread/start') {
    log({ event: 'thread/start', pid: process.pid, threadId });
    process.stdout.write(JSON.stringify({ id: msg.id, result: { thread: { id: threadId }, model: 'gpt-5' } }) + '\\n');
    return;
  }
  if (msg.method === 'thread/resume') {
    const attempt = Number(readFileSync(stateFile, 'utf8').trim() || '0') + 1;
    writeFileSync(stateFile, String(attempt), 'utf8');
    log({ event: 'thread/resume', pid: process.pid, threadId: msg.params.threadId, attempt });
    if (attempt <= 2) {
      process.stdout.write(JSON.stringify({
        id: msg.id,
        error: { code: -32000, message: \`thread \${msg.params.threadId} already has an active writer\` },
      }) + '\\n');
      return;
    }
    threadId = msg.params.threadId;
    process.stdout.write(JSON.stringify({ id: msg.id, result: { thread: { id: threadId }, model: 'gpt-5' } }) + '\\n');
    return;
  }
  if (msg.method === 'turn/start') {
    const turnId = 't-' + (++turnSeq);
    process.stdout.write(JSON.stringify({ id: msg.id, result: { turn: { id: turnId } } }) + '\\n');
    process.stdout.write(JSON.stringify({ method: 'turn/started', params: { threadId, turn: { id: turnId } } }) + '\\n');
    process.stdout.write(JSON.stringify({
      method: 'turn/completed',
      params: {
        threadId,
        turn: {
          id: turnId,
          status: 'completed',
          items: [{ id: 'm-' + turnSeq, type: 'agentMessage', phase: 'final_answer', text: 'Recovered after lock' }],
        },
      },
    }) + '\\n');
  }
});
`,
    );

    const cfg: AgentConfiguration = {
      agentId: 'agent-lock',
      agentHome,
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      workspace,
      mode: 'single_thread',
      revision: 'rev-1',
    };

    const runtime = new CliMainRuntime({
      agents: [cfg],
      idleTimeoutMs: 900_000,
      executableOverrides: { codex: fakeCodex },
      resumeRetryDelaysMs: [10, 20, 40],
    });
    await runtime.start();
    try {
      await runtime.request('session.ensure', {
        sessionId: 'sess-lock',
        agentId: cfg.agentId,
        ownerId: 'owner-1',
        cwd: workspace,
        revision: 'rev-1',
      });
      await runtime.request('session.submit', {
        sessionId: 'sess-lock',
        inputId: 'in-1',
        mode: 'followup',
        content: [{ type: 'text', text: 'first turn' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm1' },
      });
      await runtime.drainAgent(cfg.agentId);

      // Force hibernate so the second turn must run thread/resume.
      const slot = (runtime as unknown as { sessions: Map<string, never> }).sessions.get('sess-lock')!;
      await runtime.hibernateSession(slot);
      expect(runtime.getSessionState('sess-lock')).toBe('hibernated');

      await runtime.request('session.submit', {
        sessionId: 'sess-lock',
        inputId: 'in-2',
        mode: 'followup',
        content: [{ type: 'text', text: 'second turn' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm2' },
      });
      await runtime.drainAgent(cfg.agentId);

      const events = readFileSync(logFile, 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line) as { event: string; attempt?: number; threadId?: string });
      expect(events.filter(e => e.event === 'thread/start')).toHaveLength(1);
      expect(events.filter(e => e.event === 'thread/resume').map(e => e.attempt)).toEqual([1, 2, 3]);

      const observed = (await runtime.request('session.observe', {
        sessionId: 'sess-lock',
        afterSeq: -1,
      })) as { events: Array<{ type: string; data: Record<string, unknown> }> };
      expect(observed.events.some(e => e.type === 'system/notice' && e.data.kind === 'session_rehydrated')).toBe(false);
      const lastTurnEnd = observed.events.filter(e => e.type === 'turn/end').at(-1);
      expect(lastTurnEnd?.data.reason).toEqual({ kind: 'completed' });
    } finally {
      await runtime.shutdown();
    }
  });

  it('records cli_writer_lock diagnostic code when active writer lock persists past retries without rehydrating or degrading', async () => {
    const root = makeTempDir('nano-codex-lock-exhaust-');
    const agentHome = join(root, 'home');
    const workspace = join(root, 'work');

    const fakeCodex = writeCliFixture(
      join(root, 'fake-codex-always-locked.mjs'),
      `#!/usr/bin/env node
import { createInterface } from 'node:readline';
let threadId = 'codex-perm-locked-1';
let turnSeq = 0;
createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ id: msg.id, result: { ok: true } }) + '\\n');
    return;
  }
  if (msg.method === 'thread/start') {
    process.stdout.write(JSON.stringify({ id: msg.id, result: { thread: { id: threadId }, model: 'gpt-5' } }) + '\\n');
    return;
  }
  if (msg.method === 'thread/resume') {
    process.stdout.write(JSON.stringify({
      id: msg.id,
      error: { code: -32000, message: \`thread \${msg.params.threadId} already has an active writer\` },
    }) + '\\n');
    return;
  }
  if (msg.method === 'turn/start') {
    const turnId = 't-' + (++turnSeq);
    process.stdout.write(JSON.stringify({ id: msg.id, result: { turn: { id: turnId } } }) + '\\n');
    process.stdout.write(JSON.stringify({ method: 'turn/started', params: { threadId, turn: { id: turnId } } }) + '\\n');
    process.stdout.write(JSON.stringify({
      method: 'turn/completed',
      params: {
        threadId,
        turn: {
          id: turnId,
          status: 'completed',
          items: [{ id: 'm-' + turnSeq, type: 'agentMessage', phase: 'final_answer', text: 'ok' }],
        },
      },
    }) + '\\n');
  }
});
`,
    );

    const healthSignals: Array<{ status: string; category?: string }> = [];
    const cfg: AgentConfiguration = {
      agentId: 'agent-lock-exhaust',
      agentHome,
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      workspace,
      mode: 'single_thread',
      revision: 'rev-1',
    };
    const runtime = new CliMainRuntime({
      agents: [cfg],
      idleTimeoutMs: 900_000,
      executableOverrides: { codex: fakeCodex },
      resumeRetryDelaysMs: [5, 10],
      onHealthSignal: sig => healthSignals.push({ status: sig.status, category: sig.category }),
    });
    await runtime.start();
    try {
      await runtime.request('session.ensure', {
        sessionId: 'sess-exhaust',
        agentId: cfg.agentId,
        ownerId: 'owner-1',
        cwd: workspace,
        revision: 'rev-1',
      });
      await runtime.request('session.submit', {
        sessionId: 'sess-exhaust',
        inputId: 'in-1',
        mode: 'followup',
        content: [{ type: 'text', text: 'warm' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm1' },
      });
      await runtime.drainAgent(cfg.agentId);
      const slot = (runtime as unknown as { sessions: Map<string, never> }).sessions.get('sess-exhaust')!;
      await runtime.hibernateSession(slot);

      await runtime.request('session.submit', {
        sessionId: 'sess-exhaust',
        inputId: 'in-2',
        mode: 'followup',
        content: [{ type: 'text', text: 'should hit lock' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm2' },
      });
      await runtime.drainAgent(cfg.agentId);

      expect(runtime.getSessionState('sess-exhaust')).not.toBe('degraded_paused');
      expect(healthSignals.every(s => s.status !== 'degraded')).toBe(true);

      const observed = (await runtime.request('session.observe', {
        sessionId: 'sess-exhaust',
        afterSeq: -1,
      })) as {
        events: Array<{ type: string; data: Record<string, unknown> }>;
        modelRuns: Array<{ attempts: Array<{ error?: { code?: string; message?: string } }> }>;
      };
      expect(observed.events.some(e => e.type === 'system/notice' && e.data.kind === 'session_rehydrated')).toBe(false);
      const lastRun = observed.modelRuns.at(-1);
      expect(lastRun?.attempts.at(-1)?.error?.code).toBe('cli_writer_lock');
      expect(lastRun?.attempts.at(-1)?.error?.message).toContain('already has an active writer');
    } finally {
      await runtime.shutdown();
    }
  });

  it('tracks spawned PID per (agentId, cliSessionId), escalates SIGKILL before launching a replacement, and refuses launch if prior PID refuses to exit', async () => {
    const root = makeTempDir('nano-pid-serialize-');
    const agentHome = join(root, 'home');
    const workspace = join(root, 'work');

    const livePids = new Set<number>([41001]);
    const reapedPids: number[] = [];
    let allowExitOnKill = false;
    let launchCount = 0;

    vi.spyOn(driversMod, 'openCliWorker').mockImplementation(async options => {
      launchCount += 1;
      const myPid = 41000 + launchCount;
      livePids.add(myPid);
      let ended = false;
      options.onSpawn?.({
        pid: myPid,
        get exited() { return !livePids.has(myPid); },
        get ended() { return ended; },
        close: async () => {
          ended = true;
          // Simulate a close() that returns while PID 41001 is still alive on OS!
          if (myPid !== 41001) livePids.delete(myPid);
        },
      } as never);
      return {
        get ended() { return ended; },
        sessionId: options.sessionId ?? 'codex-tracked-thread',
        send: async () => {
          setTimeout(() => {
            void options.onEnd(`turn-${launchCount}`, 'completed', `reply-${launchCount}`, 10);
          }, 5);
          return `turn-${launchCount}`;
        },
        stop: async () => {},
        close: async () => {
          ended = true;
          if (myPid !== 41001) livePids.delete(myPid);
        },
      };
    });

    const cfg: AgentConfiguration = {
      agentId: 'agent-pid',
      agentHome,
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      workspace,
      mode: 'single_thread',
      revision: 'rev-1',
    };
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
      await runtime.request('session.ensure', {
        sessionId: 'sess-pid',
        agentId: cfg.agentId,
        ownerId: 'owner-1',
        cwd: workspace,
        revision: 'rev-1',
      });
      // First turn launches PID 41001.
      await runtime.request('session.submit', {
        sessionId: 'sess-pid',
        inputId: 'in-1',
        mode: 'followup',
        content: [{ type: 'text', text: 'first' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm1' },
      });
      await runtime.drainAgent(cfg.agentId);
      expect(launchCount).toBe(1);

      // Hibernation attempts close, sees PID 41001 still alive, escalates terminateTree, and fails closed while PID refuses to exit.
      const slot = (runtime as unknown as { sessions: Map<string, never> }).sessions.get('sess-pid')!;
      await expect(runtime.hibernateSession(slot)).rejects.toThrow(/did not exit after SIGKILL escalation/);
      expect(reapedPids).toContain(41001);
      expect(runtime.getSessionState('sess-pid')).not.toBe('hibernated');

      // While PID 41001 still refuses to exit, a new prompt MUST NOT launch a second codex app-server
      // and MUST preserve error.code === 'cli_writer_lock' on the recorded modelRun!
      await runtime.request('session.submit', {
        sessionId: 'sess-pid',
        inputId: 'in-2',
        mode: 'followup',
        content: [{ type: 'text', text: 'blocked while old pid alive' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm2' },
      });
      await runtime.drainAgent(cfg.agentId);
      expect(launchCount).toBe(1);
      const observedBlocked = (await runtime.request('session.observe', {
        sessionId: 'sess-pid',
        afterSeq: -1,
      })) as {
        modelRuns: Array<{ attempts: Array<{ error?: { code?: string; message?: string } }> }>;
      };
      expect(observedBlocked.modelRuns.at(-1)?.attempts.at(-1)?.error?.code).toBe('cli_writer_lock');

      // Once SIGKILL actually terminates PID 41001, the next prompt reaps it first and launches replacement PID 41002.
      allowExitOnKill = true;
      await runtime.request('session.submit', {
        sessionId: 'sess-pid',
        inputId: 'in-3',
        mode: 'followup',
        content: [{ type: 'text', text: 'now allowed' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm3' },
      });
      await runtime.drainAgent(cfg.agentId);
      expect(launchCount).toBe(2);
      expect(livePids.has(41001)).toBe(false);
    } finally {
      allowExitOnKill = true;
      livePids.clear();
      await runtime.shutdown().catch(() => {});
    }
  });

  it('prunes exited CliProcess PIDs without probing or killing recycled PIDs, and skips raw process.kill when terminateTree is injected', async () => {
    const root = makeTempDir('nano-pid-recycled-');
    const agentHome = join(root, 'home');
    const workspace = join(root, 'work');

    const recycledPid = 42001;
    let firstProcExited = false;
    let launchCount = 0;
    const terminatedPids: number[] = [];

    vi.spyOn(driversMod, 'openCliWorker').mockImplementation(async options => {
      launchCount += 1;
      const myPid = launchCount === 1 ? recycledPid : 42002;
      let ended = false;
      options.onSpawn?.({
        pid: myPid,
        get exited() { return launchCount === 1 ? firstProcExited : ended; },
        get ended() { return ended; },
        close: async () => {
          ended = true;
          if (launchCount === 1) firstProcExited = true;
        },
      } as never);
      return {
        get ended() { return ended; },
        sessionId: options.sessionId ?? 'codex-recycled-thread',
        send: async () => {
          setTimeout(() => {
            void options.onEnd(`turn-${launchCount}`, 'completed', `reply-${launchCount}`, 10);
          }, 5);
          return `turn-${launchCount}`;
        },
        stop: async () => {},
        close: async () => {
          ended = true;
          if (launchCount === 1) firstProcExited = true;
        },
      };
    });

    const killSpy = vi.spyOn(process, 'kill');
    const cfg: AgentConfiguration = {
      agentId: 'agent-recycled',
      agentHome,
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      workspace,
      mode: 'single_thread',
      revision: 'rev-1',
    };
    const runtime = new CliMainRuntime({
      agents: [cfg],
      idleTimeoutMs: 900_000,
      // Simulate OS PID recycling: pid 42001 appears alive in the OS table even after CliProcess exited!
      isProcessExited: pid => pid !== recycledPid,
      terminateTree: async pid => {
        terminatedPids.push(pid);
        throw new Error('should not be invoked for exited CliProcess');
      },
    });
    await runtime.start();
    try {
      await runtime.request('session.ensure', {
        sessionId: 'sess-recycled',
        agentId: cfg.agentId,
        ownerId: 'owner-1',
        cwd: workspace,
        revision: 'rev-1',
      });
      await runtime.request('session.submit', {
        sessionId: 'sess-recycled',
        inputId: 'in-1',
        mode: 'followup',
        content: [{ type: 'text', text: 'first' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm1' },
      });
      await runtime.drainAgent(cfg.agentId);

      // Process exits cleanly on its own; OS later recycles recycledPid to an unrelated process.
      firstProcExited = true;
      const slot = (runtime as unknown as { sessions: Map<string, never> }).sessions.get('sess-recycled')!;
      await runtime.hibernateSession(slot);
      expect(runtime.getSessionState('sess-recycled')).toBe('hibernated');

      // Second turn launches replacement without ever signaling recycledPid.
      await runtime.request('session.submit', {
        sessionId: 'sess-recycled',
        inputId: 'in-2',
        mode: 'followup',
        content: [{ type: 'text', text: 'second' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm2' },
      });
      await runtime.drainAgent(cfg.agentId);
      expect(launchCount).toBe(2);
      expect(terminatedPids).toEqual([]);
      expect(killSpy).not.toHaveBeenCalledWith(recycledPid, expect.anything());
      expect(killSpy).not.toHaveBeenCalledWith(-recycledPid, expect.anything());
    } finally {
      await runtime.shutdown().catch(() => {});
    }
  });
});

describe('OPT-09: CLI Main Agent normalizeTurnUsage preserves contextUsed and contextWindow', () => {
  it('preserves explicit context_used and context_window distinctly from cumulative cache_total_input_tokens', () => {
    const normalized = normalizeTurnUsage({
      context_used: 42_000,
      context_window: 200_000,
      cache_read_tokens: 180_000,
      cache_total_input_tokens: 200_000,
      output: 1_500,
      total_tokens: 201_500,
    });
    expect(normalized).toEqual({
      inputTokens: 20_000,
      outputTokens: 1_500,
      totalTokens: 201_500,
      cacheReadTokens: 180_000,
      contextUsed: 42_000,
      contextWindow: 200_000,
    });

    // Context-only payload (when a driver reports context_used/context_window without cache counters).
    expect(normalizeTurnUsage({ context_used: 12_500, context_window: 128_000 })).toEqual({
      inputTokens: 12_500,
      outputTokens: 0,
      totalTokens: 12_500,
      contextUsed: 12_500,
      contextWindow: 128_000,
    });
  });

  it('persists contextUsed and contextWindow onto assistant/message and turn/end ledger events in CliMainRuntime', async () => {
    const root = makeTempDir('nano-usage-preserve-');
    const agentHome = join(root, 'home');
    const workspace = join(root, 'work');

    vi.spyOn(driversMod, 'openCliWorker').mockImplementationOnce(async options => ({
      ended: false,
      sessionId: 'agy-usage-sess-1',
      send: async () => {
        setTimeout(() => {
          void options.onEnd('turn-usage', 'completed', 'Usage preserved', {
            context_used: 42_000,
            context_window: 200_000,
            cache_read_tokens: 180_000,
            cache_total_input_tokens: 200_000,
            output: 1_500,
            total_tokens: 201_500,
          });
        }, 5);
        return 'turn-usage';
      },
      stop: async () => {},
      close: async () => {},
    }));

    const cfg: AgentConfiguration = {
      agentId: 'agent-usage',
      agentHome,
      mainRuntime: 'antigravity',
      provider: 'antigravity',
      model: 'gemini-3-pro',
      workspace,
      mode: 'single_thread',
      revision: 'rev-1',
    };
    const runtime = new CliMainRuntime({ agents: [cfg], idleTimeoutMs: 900_000 });
    await runtime.start();
    try {
      await runtime.request('session.ensure', {
        sessionId: 'sess-usage',
        agentId: cfg.agentId,
        ownerId: 'owner-1',
        cwd: workspace,
        revision: 'rev-1',
      });
      await runtime.request('session.submit', {
        sessionId: 'sess-usage',
        inputId: 'in-usage-1',
        mode: 'followup',
        content: [{ type: 'text', text: 'check context' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm-u1' },
      });
      await runtime.drainAgent(cfg.agentId);

      const observed = (await runtime.request('session.observe', {
        sessionId: 'sess-usage',
        afterSeq: -1,
      })) as { events: Array<{ type: string; data: { usage?: Record<string, number> } }> };

      const assistantEvent = observed.events.find(e => e.type === 'assistant/message');
      const turnEndEvent = observed.events.find(e => e.type === 'turn/end');
      const expected = {
        inputTokens: 20_000,
        outputTokens: 1_500,
        totalTokens: 201_500,
        cacheReadTokens: 180_000,
        contextUsed: 42_000,
        contextWindow: 200_000,
      };
      expect(assistantEvent?.data.usage).toEqual(expected);
      expect(turnEndEvent?.data.usage).toEqual(expected);
    } finally {
      await runtime.shutdown();
    }
  });
});

describe('OPT-16: reapCliTestProcesses terminates detached SIGTERM-ignoring and SIGSTOP-stopped children', () => {
  it('deterministically kills orphaned detached child process groups referencing the test temp dir', async () => {
    if (process.platform === 'win32') return;
    const dir = makeTempDir('nano-reap-verify-');
    const scriptPath = join(dir, 'stubborn-child.mjs');
    writeFileSync(
      scriptPath,
      "process.on('SIGTERM', () => {}); setInterval(() => {}, 10_000);\n",
      'utf8',
    );
    const child = spawn(process.execPath, [scriptPath], { detached: true, stdio: 'ignore' });
    child.unref();
    const pid = child.pid!;
    expect(pid).toBeGreaterThan(0);

    // Put the detached child into stopped (T) state to mirror orphaned macOS processes.
    process.kill(pid, 'SIGSTOP');
    expect(() => process.kill(pid, 0)).not.toThrow();

    await reapCliTestProcesses({ markerPaths: [dir] });
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it('never signals PID 0, 1, -1, selfPid, or parent/ancestor PIDs even when present in pids or JSON pidFiles', async () => {
    if (process.platform === 'win32') return;
    const dir = makeTempDir('nano-reap-guard-');
    const pidFile = join(dir, 'peer.json');
    writeFileSync(pidFile, JSON.stringify({ pid: 1, parent: process.ppid }) + '\n', 'utf8');

    const killSpy = vi.spyOn(process, 'kill');
    await reapCliTestProcesses({
      pidFiles: [pidFile],
      pids: [0, 1, -1, process.pid, process.ppid],
    });
    expect(killSpy).not.toHaveBeenCalled();
  });
});
