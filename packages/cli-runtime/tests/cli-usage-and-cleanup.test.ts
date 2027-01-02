import { reapTestProcesses } from '../../../tests/process-cleanup.js';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import { CliMainRuntime, normalizeTurnUsage } from '../src/index.js';
import * as driversMod from '../src/drivers/drivers.js';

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

    expect(normalizeTurnUsage({ context_used: 12_500, context_window: 128_000 })).toEqual({
      inputTokens: 12_500,
      outputTokens: 0,
      totalTokens: 12_500,
      contextUsed: 12_500,
      contextWindow: 128_000,
    });

    // Window-only payload without any token counts or context_used must not synthesize a fake 0%.
    expect(normalizeTurnUsage({ context_window: 200_000 })).toBeUndefined();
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

describe('OPT-16: reapTestProcesses terminates detached SIGTERM-ignoring and SIGSTOP-stopped children', () => {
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

    try {
      // Put the detached child into stopped (T) state to mirror orphaned macOS processes.
      process.kill(pid, 'SIGSTOP');
      expect(() => process.kill(pid, 0)).not.toThrow();

      await reapTestProcesses({ markerPaths: [dir] });
      expect(() => process.kill(pid, 0)).toThrow();
    } finally {
      try { process.kill(-pid, 'SIGKILL'); } catch { /* already exited */ }
      try { process.kill(pid, 'SIGKILL'); } catch { /* already exited */ }
    }
  });

  it('never signals PID 0, 1, -1, selfPid, or parent/ancestor PIDs even when present in pids or JSON pidFiles', async () => {
    if (process.platform === 'win32') return;
    const dir = makeTempDir('nano-reap-guard-');
    const pidFile = join(dir, 'peer.json');
    writeFileSync(pidFile, JSON.stringify({ pid: 1, parent: process.ppid }) + '\n', 'utf8');

    const killSpy = vi.spyOn(process, 'kill');
    await reapTestProcesses({
      pidFiles: [pidFile],
      pids: [0, 1, -1, process.pid, process.ppid],
    });
    expect(killSpy).not.toHaveBeenCalled();
  });
});
