import { vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import { LocalWorkers } from '../../src/local-workers/manager.js';
import * as driversMod from '../../src/local-workers/drivers.js';

interface MockCliInstance {
  options: driversMod.CliWorkerOptions;
  ended: boolean;
  sendCalls: string[];
  closeCalls: number;
  stopCalls: number;
}

export function createHarness(options: {
  approvePlugin?: () => Promise<{ allow: boolean; reason: string }>;
  maxWarmIdle?: number;
  threadIdleMs?: number;
  acpThreadIdleMs?: number;
  backgroundIdleMs?: number;
} = {}) {
  const domain = new Map<string, Map<string, unknown>>();
  const storage = {
    table: (name: string) => {
      let rows = domain.get(name);
      if (!rows) domain.set(name, (rows = new Map()));
      return {
        get: rows.get.bind(rows),
        put: rows.set.bind(rows),
        delete: rows.delete.bind(rows),
        entries: () => rows.entries(),
      };
    },
    close: vi.fn(),
  };

  let exportedTools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> = [];
  const productCalls: Array<{ method: string; args: Record<string, unknown> }> = [];
  const seatReleases: Array<ReturnType<typeof vi.fn>> = [];
  let computerAllowed = false;
  let reportImpl: (...args: unknown[]) => Promise<void> = async () => {};
  let bindWorkerOverride: (() => Promise<(() => void) | undefined>) | undefined;

  const bindWorker = vi.fn(async () => {
    if (bindWorkerOverride) return bindWorkerOverride();
    if (!computerAllowed) return undefined;
    const rel = vi.fn();
    seatReleases.push(rel);
    return rel;
  });
  const syncWorkerAuthOnly = vi.fn(async () => computerAllowed);
  const releaseWorkerSeat = vi.fn();

  const productService = {
    call: vi.fn(async (method: string, args: Record<string, unknown>) => {
      productCalls.push({ method, args });
      if (method === 'thread_delegation.bind') {
        return {
          ok: true,
          worker_id: args.worker_id,
          thread_target: args.thread_target,
          canonical_thread_target: `canon:${String(args.thread_target)}`,
          binding_created_at: 100,
        };
      }
      return { ok: true, released: true };
    }),
  };

  const session = { header: { cwd: process.cwd() }, append: vi.fn(), snapshotEvents: () => [] };
  const effectCleanups: Array<() => Promise<void> | void> = [];
  const ctx = {
    nanoComputer: {
      bindWorker,
      callWorker: vi.fn(async () => []),
      releaseWorkerSeat,
      clearRootWorkers: vi.fn(),
      syncWorkerAuthOnly,
    },
    get: (name: string) => {
      if (name === 'nanoProduct') return productService;
      if (name === 'nanoConfiguration') {
        return {
          forAgent: () => ({ agentId: 'a-1', mode: 'global', personal: false, features: { intelligent_ui: true } }),
          exportedPluginTools: () => exportedTools.map(t => t.name),
        };
      }
      return undefined;
    },
    tools: {
      schemas: () => exportedTools,
      get: () => undefined,
    },
    provide: vi.fn(),
    on: vi.fn(),
    effect: (fn: () => () => Promise<void> | void) => { effectCleanups.push(fn()); },
    logger: { error: vi.fn() },
    storageDomain: { open: async () => storage },
    sessions: { get: () => session, flush: async () => true },
  };

  const makeRoot = (id: string) => ({ id, session, ctx } as unknown as Agent);
  const rootA = makeRoot('root-A');
  const rootB = makeRoot('root-B');

  const clis: MockCliInstance[] = [];
  vi.mocked(driversMod.openCliWorker).mockImplementation(async (cliOptions) => {
    const inst: MockCliInstance = {
      options: cliOptions,
      ended: false,
      sendCalls: [],
      closeCalls: 0,
      stopCalls: 0,
    };
    clis.push(inst);
    return {
      get ended() { return inst.ended; },
      sessionId: cliOptions.sessionId ?? `cli-sess-${clis.length}`,
      send: async (text: string) => {
        inst.sendCalls.push(text);
        return `turn-${inst.sendCalls.length}`;
      },
      stop: async () => { inst.stopCalls += 1; },
      close: async () => {
        inst.closeCalls += 1;
        inst.ended = true;
      },
    };
  });

  const manager = new LocalWorkers(
    ctx as unknown as Context,
    vi.fn((...args: unknown[]) => reportImpl(...args)),
    () => true,
    vi.fn(),
    async () => async () => ({ allow: true, reason: 'ok' }),
    async () => options.approvePlugin ?? (async () => ({ allow: true, reason: 'ok' })),
    {
      policy: {
        maxWarmIdle: options.maxWarmIdle ?? 2,
        threadIdleMs: options.threadIdleMs ?? 60_000,
        acpThreadIdleMs: options.acpThreadIdleMs ?? 60_000,
        backgroundIdleMs: options.backgroundIdleMs ?? 60_000,
      },
    },
  );
  const terminated = vi.fn();
  manager.onThreadTerminated = terminated;

  const exec = (callId: string) => ({ callId, signal: new AbortController().signal } as ToolRunContext);

  return {
    manager,
    domain,
    rootA,
    rootB,
    clis,
    terminated,
    seatReleases,
    setComputerAllowed: (value: boolean) => { computerAllowed = value; },
    setExportedTools: (tools: typeof exportedTools) => { exportedTools = tools; },
    setReportImpl: (fn: (...args: unknown[]) => Promise<void>) => { reportImpl = fn; },
    setBindWorkerOverride: (fn: (() => Promise<(() => void) | undefined>) | undefined) => { bindWorkerOverride = fn; },
    exec,
    dispose: async () => {
      for (const cleanup of effectCleanups) await cleanup();
    },
  };
}
