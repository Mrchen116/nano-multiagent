import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import { CliMainRuntime, type LocalCliWorkers } from '../src/index.js';
import * as driversMod from '../src/drivers/drivers.js';
import * as reportBridgeMod from '../src/drivers/report-bridge.js';
import * as cliSkillsMod from '../src/drivers/cli-skills.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('CliMainRuntime shared worker warm pool wiring', () => {
  it('shares workerWarmPoolPolicy across sessions and closes idle warm workers on update.prepare and recoverAgent(switching=true)', async () => {
    vi.spyOn(cliSkillsMod, 'buildCliSkillContext').mockResolvedValue({ instructionsSuffix: '', addDirs: [] });
    vi.spyOn(reportBridgeMod, 'workerReportBridge').mockImplementation(async () => ({
      mcp: { command: process.execPath, args: ['--mcp'], env: {} },
      computer: undefined,
      tools: undefined,
      thread: undefined,
      close: vi.fn(async () => {}),
    }));

    const mainDrivers: Array<{ options: driversMod.CliWorkerOptions; closeCalls: number; ended: boolean }> = [];
    const workerDrivers: Array<{ options: driversMod.CliWorkerOptions; closeCalls: number; ended: boolean }> = [];

    vi.spyOn(driversMod, 'openCliWorker').mockImplementation(async options => {
      const state = { options, closeCalls: 0, ended: false };
      const isMain = Boolean(options.hostMcp);
      (isMain ? mainDrivers : workerDrivers).push(state);
      return {
        get ended() { return state.ended; },
        sessionId: options.sessionId ?? `${isMain ? 'main' : 'worker'}-sess-${mainDrivers.length + workerDrivers.length}`,
        send: async () => {
          if (isMain) {
            queueMicrotask(() => {
              void options.onEnd('main-turn', 'completed', 'ok', 1);
            });
          }
          return 'turn-1';
        },
        stop: async () => {},
        close: async () => {
          state.closeCalls += 1;
          state.ended = true;
        },
      };
    });

    const rootDir = makeTempDir('nano-cli-main-warm-');
    const makeCfg = (agentId: string): AgentConfiguration => ({
      agentId,
      agentHome: join(rootDir, agentId, 'home'),
      workspace: join(rootDir, agentId, 'work'),
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      mode: 'global',
      executionMode: 'super',
      workerRuntimes: ['codex'],
      workerPolicy: { default_runtime: 'codex', allowed_runtimes: ['codex'],
        runtime_models: { codex: { allowed_models: ['pinned'] } } },
      revision: '1',
    });

    const runtime = new CliMainRuntime({
      agents: [makeCfg('agent-a'), makeCfg('agent-b')],
      idleTimeoutMs: 900_000,
      workerWarmPoolPolicy: { maxWarmIdle: 1, backgroundIdleMs: 60_000, threadIdleMs: 60_000, acpThreadIdleMs: 60_000 },
    });

    await runtime.start();
    try {
      await runtime.request('runtime.workers.catalog.updated', {
        workerCatalog: [{ runtime: 'codex', available: true, enabled: true,
          default_model: 'pinned', models: [{ id: 'pinned' }], model_probe_status: 'ready' }],
      });
      for (const [sessionId, agentId] of [['sess-a', 'agent-a'], ['sess-b', 'agent-b']] as const) {
        await runtime.request('session.ensure', {
          sessionId,
          agentId,
          ownerId: 'owner-1',
          cwd: join(rootDir, agentId, 'work'),
          revision: '1',
        });
        await runtime.request('session.submit', {
          sessionId,
          inputId: `boot-${sessionId}`,
          mode: 'followup',
          content: [{ type: 'text', text: 'boot' }],
          source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: `m-${sessionId}` },
        });
        await runtime.drainAgent(agentId);
      }

      const sessions = (runtime as unknown as { sessions: Map<string, { workers?: LocalCliWorkers }> }).sessions;
      const workersA = sessions.get('sess-a')!.workers!;
      const workersB = sessions.get('sess-b')!.workers!;
      expect(workersA).toBeDefined();
      expect(workersB).toBeDefined();

      // 1. Background worker on session A completes -> enters shared warm pool (maxWarmIdle = 1).
      await workersA.delegate(
        { action: 'start', runtime: 'codex', prompt: 'work A' },
        'call-a',
        new AbortController().signal,
      );
      expect(workerDrivers).toHaveLength(1);
      expect(workerDrivers[0]!.options.model).toBe("pinned");
      await workerDrivers[0]!.options.onEnd('t-a', 'completed', 'done A', 5);
      await Promise.resolve();
      await Promise.resolve();
      expect(workerDrivers[0]!.closeCalls).toBe(0);

      // 2. Starting a worker on session B pre-evicts session A's warm worker via the shared pool.
      await workersB.delegate(
        { action: 'start', runtime: 'codex', prompt: 'work B' },
        'call-b',
        new AbortController().signal,
      );
      await vi.waitFor(() => expect(workerDrivers[0]!.closeCalls).toBe(1));
      expect(workerDrivers).toHaveLength(2);
      await workerDrivers[1]!.options.onEnd('t-b', 'completed', 'done B', 5);
      await Promise.resolve();
      await Promise.resolve();
      expect(workerDrivers[1]!.closeCalls).toBe(0);

      // 3. update.prepare closes idle warm workers before returning { ready: true }.
      const prep = await runtime.request('update.prepare', { operationId: 'upd-1' });
      expect(prep).toEqual({ ready: true });
      expect(workerDrivers[1]!.closeCalls).toBe(1);
      await runtime.request('update.release', { operationId: 'upd-1' });

      // 4. recoverAgent(agentId, switching=true) closes idle warm workers of the switched agent.
      await workersA.delegate(
        { action: 'start', runtime: 'codex', prompt: 'work A2' },
        'call-a2',
        new AbortController().signal,
      );
      expect(workerDrivers).toHaveLength(3);
      await workerDrivers[2]!.options.onEnd('t-a2', 'completed', 'done A2', 5);
      await Promise.resolve();
      await Promise.resolve();
      expect(workerDrivers[2]!.closeCalls).toBe(0);

      await runtime.recoverAgent('agent-a', true);
      expect(workerDrivers[2]!.closeCalls).toBe(1);
      runtime.releaseRecovery('agent-a');
    } finally {
      await runtime.shutdown();
    }
  });
});
