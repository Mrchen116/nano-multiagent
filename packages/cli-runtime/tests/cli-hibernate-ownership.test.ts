import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import { CliMainRuntime, HostMcpGateway } from '../src/index.js';
import * as driversMod from '../src/drivers/drivers.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

interface ControlledDriverRecord {
  index: number;
  closeCalls: number;
  ended: boolean;
  failNextCloses: number;
}

function createRuntimeHarness(options?: {
  idleTimeoutMs?: number;
  failClosesForFirstDriver?: number;
}) {
  const root = makeTempDir('nano-hibernate-own-');
  const agentHome = join(root, 'home');
  const workspace = join(root, 'work');
  const drivers: ControlledDriverRecord[] = [];
  let gatewayCloseCalls = 0;

  const originalGatewayClose = HostMcpGateway.prototype.close;
  vi.spyOn(HostMcpGateway.prototype, 'close').mockImplementation(async function (this: HostMcpGateway) {
    gatewayCloseCalls += 1;
    return originalGatewayClose.call(this);
  });

  vi.spyOn(driversMod, 'openCliWorker').mockImplementation(async workerOptions => {
    const index = drivers.length + 1;
    const record: ControlledDriverRecord = {
      index,
      closeCalls: 0,
      ended: false,
      failNextCloses: index === 1 ? (options?.failClosesForFirstDriver ?? 0) : 0,
    };
    drivers.push(record);
    return {
      get ended() {
        return record.ended;
      },
      sessionId: workerOptions.sessionId ?? `cli-sess-${index}`,
      send: async (prompt: string) => {
        setTimeout(() => {
          void workerOptions.onEnd(`turn-${index}`, 'completed', `reply-${index}:${prompt.slice(-16)}`, 10);
        }, 5);
        return `turn-${index}`;
      },
      stop: async () => {},
      close: async () => {
        record.closeCalls += 1;
        if (record.failNextCloses > 0) {
          record.failNextCloses -= 1;
          throw new Error(`close failed on attempt ${record.closeCalls}`);
        }
        record.ended = true;
      },
    };
  });

  const cfg: AgentConfiguration = {
    agentId: 'agent-own',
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
    idleTimeoutMs: options?.idleTimeoutMs ?? 900_000,
  });

  const getSlot = (sessionId: string) =>
    (runtime as unknown as {
      sessions: Map<string, {
        sessionId: string;
        state: string;
        driver?: unknown;
        gateway?: unknown;
        closing?: unknown;
        retiring?: { driver?: unknown; process?: unknown; gateway?: unknown; error?: unknown };
      }>;
    }).sessions.get(sessionId)!;

  const startAndWarm = async (sessionId = 'sess-1') => {
    await runtime.start();
    await runtime.request('session.ensure', {
      sessionId,
      agentId: cfg.agentId,
      ownerId: 'owner-1',
      cwd: workspace,
      revision: cfg.revision,
    });
    await runtime.request('session.submit', {
      sessionId,
      inputId: 'in-warm',
      mode: 'followup',
      content: [{ type: 'text', text: 'hello' }],
      source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm-1' },
    });
    await runtime.drainAgent(cfg.agentId);
    expect(runtime.getSessionState(sessionId)).toBe('idle_warm');
    return getSlot(sessionId);
  };

  return {
    cfg,
    runtime,
    drivers,
    getGatewayCloseCalls: () => gatewayCloseCalls,
    getSlot,
    startAndWarm,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('CliMainRuntime hibernation ownership & fail-closed admission', () => {
  it('retains retiring driver on failed hibernateSession(), skips already-closed gateway on retry, and transitions to hibernated only after confirmed close', async () => {
    const h = createRuntimeHarness({ failClosesForFirstDriver: 1 });
    try {
      const slot = await h.startAndWarm();
      expect(h.drivers).toHaveLength(1);

      // 1st hibernateSession(): driver.close() rejects while gateway.close() succeeds.
      await expect(h.runtime.hibernateSession(slot as never)).rejects.toThrow('close failed on attempt 1');
      expect(h.drivers[0]!.closeCalls).toBe(1);
      expect(h.getGatewayCloseCalls()).toBe(1);
      expect(h.runtime.getSessionState('sess-1')).not.toBe('hibernated');
      expect(slot.driver).toBeUndefined();
      expect(slot.closing).toBeUndefined();
      expect(slot.retiring?.driver).toBeDefined();
      expect(slot.retiring?.gateway).toBeUndefined();

      // 2nd hibernateSession(): retries the retiring driver (does not silently succeed) and skips closed gateway.
      await expect(h.runtime.hibernateSession(slot as never)).resolves.toBeUndefined();
      expect(h.drivers[0]!.closeCalls).toBe(2);
      expect(h.getGatewayCloseCalls()).toBe(1);
      expect(slot.retiring).toBeUndefined();
      expect(h.runtime.getSessionState('sess-1')).toBe('hibernated');
    } finally {
      h.drivers.forEach(d => { d.failNextCloses = 0; });
      await h.runtime.shutdown();
    }
  });

  it('fails closed on new prompts while retiring process is still alive and admits a replacement only after teardown succeeds', async () => {
    const h = createRuntimeHarness({ failClosesForFirstDriver: 2 });
    try {
      const slot = await h.startAndWarm();
      await expect(h.runtime.hibernateSession(slot as never)).rejects.toThrow('close failed on attempt 1');
      expect(h.drivers).toHaveLength(1);
      expect(slot.retiring?.driver).toBeDefined();

      // Prompt arrives while retry still fails -> ensureLiveDriver MUST NOT launch a second CLI process.
      await h.runtime.request('session.submit', {
        sessionId: 'sess-1',
        inputId: 'in-blocked',
        mode: 'followup',
        content: [{ type: 'text', text: 'should fail closed' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm-2' },
      });
      await h.runtime.drainAgent(h.cfg.agentId);

      expect(h.drivers).toHaveLength(1);
      expect(h.drivers[0]!.closeCalls).toBe(2);
      expect(slot.retiring?.driver).toBeDefined();
      expect(h.runtime.getSessionState('sess-1')).not.toBe('hibernated');

      const observedFailed = (await h.runtime.request('session.observe', {
        sessionId: 'sess-1',
        afterSeq: -1,
      })) as { events: Array<{ type: string; data: { reason?: { kind?: string; message?: string } } }> };
      const lastTurnEnd = observedFailed.events.filter(e => e.type === 'turn/end').at(-1);
      expect(lastTurnEnd?.data.reason?.kind).toBe('error');
      expect(lastTurnEnd?.data.reason?.message).toContain('close failed on attempt 2');

      // Next prompt arrives when retry succeeds -> old process is reaped first, then replacement process launches.
      await h.runtime.request('session.submit', {
        sessionId: 'sess-1',
        inputId: 'in-admitted',
        mode: 'followup',
        content: [{ type: 'text', text: 'now allowed' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm-3' },
      });
      await h.runtime.drainAgent(h.cfg.agentId);

      expect(h.drivers[0]!.closeCalls).toBe(3);
      expect(h.drivers).toHaveLength(2);
      expect(slot.retiring).toBeUndefined();
      expect(h.runtime.getSessionState('sess-1')).toBe('idle_warm');
    } finally {
      h.drivers.forEach(d => { d.failNextCloses = 0; });
      await h.runtime.shutdown();
    }
  });

  it('retries retiring teardown on agent.disable and refuses to return { confirmed: true } until close succeeds', async () => {
    const h = createRuntimeHarness({ failClosesForFirstDriver: 2 });
    try {
      const slot = await h.startAndWarm();
      await expect(h.runtime.hibernateSession(slot as never)).rejects.toThrow('close failed on attempt 1');
      expect(h.runtime.getSessionState('sess-1')).not.toBe('hibernated');

      // 1st agent.disable: retries retiring driver (attempt 2), fails -> must reject rather than confirm.
      await expect(h.runtime.request('agent.disable', { agentId: h.cfg.agentId })).rejects.toThrow(
        'close failed on attempt 2',
      );
      expect(h.drivers[0]!.closeCalls).toBe(2);
      expect(slot.retiring?.driver).toBeDefined();
      expect(h.runtime.getSessionState('sess-1')).not.toBe('hibernated');

      // 2nd agent.disable: retries retiring driver (attempt 3), succeeds -> confirms disable.
      await expect(h.runtime.request('agent.disable', { agentId: h.cfg.agentId })).resolves.toEqual({
        confirmed: true,
      });
      expect(h.drivers[0]!.closeCalls).toBe(3);
      expect(slot.retiring).toBeUndefined();
      expect(h.runtime.getSessionState('sess-1')).toBe('hibernated');
    } finally {
      h.drivers.forEach(d => { d.failNextCloses = 0; });
      await h.runtime.shutdown();
    }
  });

  it('preserves ownership after idle-timer hibernation failure and retries on shutdown()', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = createRuntimeHarness({ idleTimeoutMs: 30, failClosesForFirstDriver: 2 });
    try {
      const slot = await h.startAndWarm();

      await vi.waitFor(() => expect(h.drivers[0]!.closeCalls).toBe(1), { timeout: 2_000 });
      await vi.waitFor(() => expect(warnSpy).toHaveBeenCalled(), { timeout: 2_000 });
      expect(h.runtime.getSessionState('sess-1')).not.toBe('hibernated');
      expect(slot.retiring?.driver).toBeDefined();

      // First shutdown() fails because teardown attempt 2 still fails, keeping slot ownership intact.
      await expect(h.runtime.shutdown()).rejects.toThrow('close failed on attempt 2');
      expect(h.drivers[0]!.closeCalls).toBe(2);
      expect(slot.retiring?.driver).toBeDefined();

      // Second shutdown() succeeds on attempt 3 and cleans up completely.
      await expect(h.runtime.shutdown()).resolves.toBeUndefined();
      expect(h.drivers[0]!.closeCalls).toBe(3);
      expect(slot.retiring).toBeUndefined();
    } finally {
      h.drivers.forEach(d => { d.failNextCloses = 0; });
      await h.runtime.shutdown().catch(() => {});
    }
  });

  it('retains an onSpawn-only process when driver init and close fail, and retries it on unregisterAgent()', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const root = makeTempDir('nano-hibernate-proc-only-');
    const agentHome = join(root, 'home');
    const workspace = join(root, 'work');

    let procCloseCalls = 0;
    let failProcCloses = 2;
    const fakeProcess = {
      exited: false,
      ended: false,
      close: async () => {
        procCloseCalls += 1;
        if (failProcCloses > 0) {
          failProcCloses -= 1;
          throw new Error(`proc close failed #${procCloseCalls}`);
        }
        fakeProcess.ended = true;
        fakeProcess.exited = true;
      },
    };

    vi.spyOn(driversMod, 'openCliWorker').mockImplementationOnce(async workerOptions => {
      workerOptions.onSpawn?.(fakeProcess as never);
      throw new Error('handshake failed after spawn');
    });

    const cfg: AgentConfiguration = {
      agentId: 'agent-proc',
      agentHome,
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      workspace,
      mode: 'single_thread',
      revision: 'rev-1',
    };
    const runtime = new CliMainRuntime({ agents: [cfg], idleTimeoutMs: 900_000 });
    await runtime.start();
    try {
      await runtime.request('session.ensure', {
        sessionId: 'sess-proc',
        agentId: cfg.agentId,
        ownerId: 'owner-1',
        cwd: workspace,
        revision: cfg.revision,
      });
      await runtime.request('session.submit', {
        sessionId: 'sess-proc',
        inputId: 'in-init-fail',
        mode: 'followup',
        content: [{ type: 'text', text: 'boom' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm-p1' },
      });
      await runtime.drainAgent(cfg.agentId);

      // Background detach in finishTurnToIdleOrNext attempted close #1 and failed, keeping ownership in retiring.process.
      await vi.waitFor(() => expect(procCloseCalls).toBe(1), { timeout: 2_000 });
      await vi.waitFor(() => expect(warnSpy).toHaveBeenCalled(), { timeout: 2_000 });
      expect(runtime.getSessionState('sess-proc')).not.toBe('hibernated');

      // 1st unregisterAgent() retries proc.close() (#2) and fails closed without dropping the session slot.
      await expect(runtime.unregisterAgent(cfg.agentId)).rejects.toThrow('proc close failed #2');
      expect(procCloseCalls).toBe(2);

      // 2nd unregisterAgent() retries proc.close() (#3), succeeds, and removes the session cleanly.
      await expect(runtime.unregisterAgent(cfg.agentId)).resolves.toBeUndefined();
      expect(procCloseCalls).toBe(3);
      expect(runtime.getSessionState('sess-proc')).toBeUndefined();
    } finally {
      failProcCloses = 0;
      await runtime.shutdown().catch(() => {});
    }
  });
});
