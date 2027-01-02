import { writeCliFixture } from '../../../tests/cli-fixture.js';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import { CliMainRuntime, LocalCliWorkers, type HostEventLedger } from '../src/index.js';
import * as driversMod from '../src/drivers/drivers.js';
import * as reportBridgeMod from '../src/drivers/report-bridge.js';
import { reapTestProcesses } from '../../../tests/process-cleanup.js';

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
    await reapTestProcesses({ markerPaths: dirs });
  }
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('CLI-7: CliMainRuntime reaps degraded CLI subprocesses on healthCategory and picks up fresh login', () => {
  it('detaches and terminates the degraded subprocess on cli_auth_required / cli_rate_limited so re-login spawns a fresh process resuming cliSessionId', async () => {
    const root = makeTempDir('nano-cli7-');
    const agentHome = join(root, 'home');
    const workspace = join(root, 'work');
    const authFile = join(root, 'auth-state.txt');
    const launchesFile = join(root, 'launches.jsonl');
    writeFileSync(authFile, 'expired', 'utf8');

    const fakeCodexFile = join(root, 'fake-codex-auth.mjs');
    const fakeCodex = writeCliFixture(
      fakeCodexFile,
      `#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

// Simulate real CLI behavior: auth token is loaded into memory once at process startup.
const bootAuth = readFileSync(${JSON.stringify(authFile)}, 'utf8').trim();
const log = entry => appendFileSync(${JSON.stringify(launchesFile)}, JSON.stringify(entry) + '\\n');
let threadId = 'codex-persist-thread-1';
let turnSeq = 0;
log({ event: 'spawn', pid: process.pid, bootAuth });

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
    threadId = msg.params.threadId;
    log({ event: 'thread/resume', pid: process.pid, threadId, bootAuth });
    process.stdout.write(JSON.stringify({ id: msg.id, result: { thread: { id: threadId }, model: 'gpt-5' } }) + '\\n');
    return;
  }
  if (msg.method === 'turn/start') {
    const turnId = 't-' + (++turnSeq);
    const text = msg.params.input?.[0]?.text ?? '';
    process.stdout.write(JSON.stringify({ id: msg.id, result: { turn: { id: turnId } } }) + '\\n');
    process.stdout.write(JSON.stringify({ method: 'turn/started', params: { threadId, turn: { id: turnId } } }) + '\\n');
    if (bootAuth !== 'valid') {
      process.stdout.write(JSON.stringify({
        method: 'turn/completed',
        params: { threadId, turn: { id: turnId, status: 'failed', error: { message: '401 unauthorized token expired' } } },
      }) + '\\n');
      return;
    }
    if (text.includes('RATE_LIMIT_NOW')) {
      process.stdout.write(JSON.stringify({
        method: 'turn/completed',
        params: { threadId, turn: { id: turnId, status: 'failed', error: { message: '429 usage_limit exceeded' } } },
      }) + '\\n');
      return;
    }
    process.stdout.write(JSON.stringify({
      method: 'turn/completed',
      params: {
        threadId,
        turn: {
          id: turnId,
          status: 'completed',
          items: [{ id: 'm-' + turnSeq, type: 'agentMessage', phase: 'final_answer', text: 'Authenticated reply' }],
        },
      },
    }) + '\\n');
  }
});
`,
    );

    const cfg: AgentConfiguration = {
      agentId: 'agent-auth',
      agentHome,
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      workspace,
      mode: 'single_thread',
      revision: 'rev-1',
    };

    const healthSignals: Array<{ status: string; category?: string }> = [];
    const runtime = new CliMainRuntime({
      agents: [cfg],
      idleTimeoutMs: 900_000,
      executableOverrides: { codex: fakeCodex },
      confirmCliAuth: async () => 'unauthenticated',
      onHealthSignal: sig => healthSignals.push({ status: sig.status, category: sig.category }),
    });

    const readLogs = () =>
      readFileSync(launchesFile, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as { event: string; pid: number; threadId?: string; bootAuth?: string });

    await runtime.start();
    try {
      await runtime.request('session.ensure', {
        sessionId: 'sess-auth',
        agentId: 'agent-auth',
        ownerId: 'owner-1',
        cwd: workspace,
        revision: 'rev-1',
      });

      await runtime.request('session.submit', {
        sessionId: 'sess-auth',
        inputId: 'in-1',
        mode: 'followup',
        content: [{ type: 'text', text: 'Hello before login' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm1' },
      });
      await runtime.drainAgent('agent-auth');

      expect(runtime.getSessionState('sess-auth')).toBe('degraded_paused');
      expect(healthSignals.at(-1)).toEqual({ status: 'degraded', category: 'cli_auth_required' });

      const firstPid = readLogs().find(e => e.event === 'spawn')!.pid;
      await vi.waitFor(() => expect(() => process.kill(firstPid, 0)).toThrow(), { timeout: 5000 });

      writeFileSync(authFile, 'valid', 'utf8');
      await runtime.request('session.submit', {
        sessionId: 'sess-auth',
        inputId: 'in-2',
        mode: 'followup',
        content: [{ type: 'text', text: 'Hello after login' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm2' },
      });
      await runtime.drainAgent('agent-auth');

      expect(runtime.getSessionState('sess-auth')).toBe('idle_warm');
      expect(healthSignals.at(-1)).toEqual({ status: 'healthy', category: undefined });

      const logsAfterLogin = readLogs();
      const spawns = logsAfterLogin.filter(e => e.event === 'spawn');
      expect(spawns).toHaveLength(2);
      expect(spawns[1]!.pid).not.toBe(firstPid);
      expect(spawns[1]!.bootAuth).toBe('valid');
      expect(logsAfterLogin.find(e => e.event === 'thread/resume')).toMatchObject({
        pid: spawns[1]!.pid,
        threadId: 'codex-persist-thread-1',
        bootAuth: 'valid',
      });

      const secondPid = spawns[1]!.pid;
      await runtime.request('session.submit', {
        sessionId: 'sess-auth',
        inputId: 'in-3',
        mode: 'followup',
        content: [{ type: 'text', text: 'RATE_LIMIT_NOW' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm3' },
      });
      await runtime.drainAgent('agent-auth');

      expect(runtime.getSessionState('sess-auth')).toBe('degraded_paused');
      expect(healthSignals.at(-1)).toEqual({ status: 'degraded', category: 'cli_rate_limited' });
      await vi.waitFor(() => expect(() => process.kill(secondPid, 0)).toThrow(), { timeout: 5000 });

      // Manual recoverAgent resets in-memory degraded_paused to hibernated so worker callbacks are not suppressed
      await runtime.recoverAgent('agent-auth', false);
      runtime.releaseRecovery('agent-auth');
      expect(runtime.getSessionState('sess-auth')).toBe('hibernated');
    } finally {
      await runtime.shutdown();
    }
  });
});

describe('CLI-8: LocalCliWorkers closes finished drivers/bridges and re-opens multi-turn sessions via cliSessionId', () => {
  it('reaps worker driver & report bridge at turn end and re-opens Antigravity (--process-per-session) across send() and deliverThread()', async () => {
    const driverInstances: Array<{
      options: driversMod.CliWorkerOptions;
      ended: boolean;
      sendCalls: string[];
      closeCalls: number;
    }> = [];
    const bridgeCloseSpies: Array<ReturnType<typeof vi.fn>> = [];

    vi.spyOn(reportBridgeMod, 'workerReportBridge').mockImplementation(async (_report, _comp, _plug, thread) => {
      const closeSpy = vi.fn(async () => {});
      bridgeCloseSpies.push(closeSpy);
      return {
        mcp: { command: process.execPath, args: ['--mcp'], env: {} },
        computer: undefined,
        tools: undefined,
        thread: thread ? { command: process.execPath, args: ['--thread-mcp'], env: {} } : undefined,
        close: closeSpy,
      };
    });

    vi.spyOn(driversMod, 'openCliWorker').mockImplementation(async options => {
      const state = { options, ended: false, sendCalls: [] as string[], closeCalls: 0 };
      driverInstances.push(state);
      return {
        get ended() {
          return state.ended;
        },
        sessionId: options.sessionId ?? 'agy-sess-777',
        send: async (prompt: string) => {
          state.sendCalls.push(prompt);
          setTimeout(async () => {
            await options.onEnd('turn-1', 'completed', 'Turn done', 25);
            state.ended = true;
            options.onActivity?.();
          }, 5);
          return 'turn-1';
        },
        stop: async () => {},
        close: async () => {
          state.closeCalls += 1;
          state.ended = true;
        },
      };
    });

    const terminated = vi.fn();
    const workers = new LocalCliWorkers({
      agentId: 'agent-main',
      rootSessionId: 'root-1',
      getConfig: () => ({
        agentId: 'agent-main',
        revision: '1',
        mode: 'global',
        model: 'gemini-2.5-pro',
        provider: 'antigravity',
        mainRuntime: 'antigravity',
        workerRuntimes: ['antigravity'],
      }),
      ledger: { recordWorkerChange: vi.fn() } as unknown as HostEventLedger,
      onWorkChanged: vi.fn(),
      onProductCall: async (method, args) => {
        if (method === 'thread_delegation.bind') {
          return {
            ok: true,
            thread_target: args.thread_target,
            canonical_thread_target: 'conv-1:msg-1',
            binding_created_at: 100,
          };
        }
        return { ok: true, released: true };
      },
      onWorkerCallback: vi.fn(),
      onThreadTerminated: terminated,
    });

    const started = await workers.delegate(
      {
        action: 'start',
        runtime: 'antigravity',
        prompt: 'Handle thread turn 1',
        thread_target: 'c_1:m_1',
        model: 'agy-fast',
        reasoning_effort: 'high',
      },
      'call-1',
      new AbortController().signal,
    );
    const workerId = String(started.worker_id);

    await vi.waitFor(() => {
      expect(driverInstances[0]?.closeCalls).toBe(1);
      expect(bridgeCloseSpies[0]).toHaveBeenCalledTimes(1);
    });
    expect(terminated).not.toHaveBeenCalled();
    expect(await workers.read({ worker_id: workerId })).toMatchObject({
      state: 'completed',
      thread_target: 'c_1:m_1',
    });

    const delivered = await workers.deliverThread({
      workerId,
      threadTarget: 'conv-1:msg-1',
      bindingCreatedAt: 100,
      text: 'User follow-up in thread',
    });
    expect(delivered).toEqual({ delivered: true, state: 'running' });
    expect(driverInstances).toHaveLength(2);
    expect(driverInstances[1]?.options.sessionId).toBe('agy-sess-777');
    expect(driverInstances[1]?.options.model).toBe('agy-fast');
    expect(driverInstances[1]?.options.reasoningEffort).toBe('high');
    expect(driverInstances[1]?.sendCalls).toEqual(['User follow-up in thread']);

    await vi.waitFor(() => {
      expect(driverInstances[1]?.closeCalls).toBe(1);
      expect(bridgeCloseSpies[1]).toHaveBeenCalledTimes(1);
    });

    await workers.delegate(
      { action: 'send', worker_id: workerId, prompt: 'Parent guidance' },
      'call-2',
      new AbortController().signal,
    );
    expect(driverInstances).toHaveLength(3);
    expect(driverInstances[2]?.options.sessionId).toBe('agy-sess-777');
    expect(driverInstances[2]?.sendCalls).toEqual(['Parent guidance']);

    await vi.waitFor(() => {
      expect(driverInstances[2]?.closeCalls).toBe(1);
      expect(bridgeCloseSpies[2]).toHaveBeenCalledTimes(1);
    });

    await expect(workers.closeIdle()).resolves.toBeUndefined();
    expect(terminated).not.toHaveBeenCalled();
  });
});
