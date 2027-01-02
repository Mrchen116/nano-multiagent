import { detachedSession } from './helpers/detached-session.js';
import { rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local';
import { SessionId } from '@deepseek-ai/dsh-session';
import { Dreaming } from '../src/knowledge/dreaming.js';
import { MemoryDocuments } from '../src/knowledge/memory-documents.js';
import type { SleepInhibitor } from '@nano/cli-runtime';
import type { AgentConfiguration } from '../src/index.js';

export async function makeDreamingWatchdogFixture(
  cleanups: Array<() => Promise<void> | void>,
  options: {
    timeoutMs?: number;
    abortGraceMs?: number;
    agentCreate?: (sessionId: string) => Promise<any>;
    productCall?: (method: string, payload: unknown, opts: { signal: AbortSignal }) => Promise<unknown>;
    nowMs?: () => number;
    sleepInhibitor?: SleepInhibitor;
    onNotify?: () => void;
  } = {},
) {
  const workspace = await mkdtemp(join(tmpdir(), 'dreaming-watchdog-'));
  const library = await MemoryDocuments.open(
    workspace,
    'expert',
    new LocalFileSystem(new Context(), { cwd: workspace, diffBasisMaxBytes: 10 * 1024 * 1024 }),
  );
  const owners = new Map<string, any>();
  const runs = new Map<string, any>();
  const summaries = new Map<string, any>();
  const finishedMaintenance: Array<{ runId: string; state: string }> = [];
  const warnings: string[] = [];
  const notifications: number[] = [];
  const disposals: Array<() => void> = [];

  const config: AgentConfiguration = {
    agentId: 'a',
    revision: '1',
    workspace,
    provider: 'fixture',
    model: 'test',
    features: { dreaming: true },
    knowledge: { dreaming: { maxInputTokens: 24_000, intervalMs: 100, quietMs: 0 } },
  };
  const rootSession = detachedSession(SessionId('root-a'), [], {
    ...detachedSession(SessionId('root-a')).header,
    cwd: workspace,
  });
  const parent: any = {
    id: SessionId('root-a'),
    status: 'idle',
    session: rootSession,
    model: { current: () => undefined },
    options: {},
    ctx: {
      tools: { get: () => undefined },
    },
  };
  const ctx: any = {
    llm: { resolveModelInfo: async () => ({ context: { contextWindow: 256_000 } }) },
    logger: () => ({ warn: (msg: string) => warnings.push(msg) }),
    storageDomain: {
      open: async () => ({
        table: (name: string) => {
          const rows = name === 'owners' ? owners : name === 'runs' ? runs : summaries;
          return {
            get: (id: string) => rows.get(id),
            put: async (id: string, value: any) => { rows.set(id, structuredClone(value)); },
            entries: () => rows.entries(),
          };
        },
        close: async () => {},
      }),
    },
    on: () => {},
    effect: (factory: () => () => void) => disposals.push(factory()),
    tools: { getAll: () => [] },
    agents: {
      get: () => parent,
      withInitiator: async (_parent: unknown, fn: () => Promise<unknown>) => fn(),
      create: async (args: { sessionId: string }) => {
        if (!options.agentCreate) throw new Error('unexpected agents.create');
        return options.agentCreate(args.sessionId);
      },
    },
    nanoProduct: {
      call: async (method: string, payload: unknown, opts: { signal: AbortSignal }) => {
        if (options.productCall) return options.productCall(method, payload, opts);
        return {};
      },
    },
    nanoTrajectoryRuns: {
      startMaintenance: async () => {},
      finishMaintenance: async (runId: string, state: string) => {
        finishedMaintenance.push({ runId, state });
      },
    },
    sessions: {
      get: (id: string) => (id === 'root-a' ? rootSession : undefined),
      flush: async () => true,
    },
    sessionQuery: {
      observeSession: async () => ({
        header: rootSession.header,
        events: rootSession.snapshotEvents(),
        inheritedEventCount: 0,
        source: 'live',
        cursor: rootSession.seq - 1,
        revision: 1,
        [Symbol.dispose]: () => {},
      }),
    },
    sessionPersistence: { stat: async () => undefined },
    systemPrompt: { assemble: async () => ({ sections: [], contexts: [], tools: [] }) },
  };
  const configs = new Map([['a', config]]);
  const bindings = new Map([['root-a', { sessionId: 'root-a', agentId: 'a', ownerId: 'owner', cwd: workspace, revision: '1' }]]);
  const dreaming = new Dreaming(
    ctx,
    {
      forConfig: async () => library,
      sourcesPending: async () => {},
    } as never,
    {
      nativeEffort: () => undefined,
      childConfiguration: async () => undefined,
      configOf: () => configs.get('a'),
      configs,
      bindings,
      notify: () => {
        notifications.push(Date.now());
        options.onNotify?.();
      },
      timeoutMs: options.timeoutMs,
      abortGraceMs: options.abortGraceMs,
      sleepInhibitor: options.sleepInhibitor,
    },
  );
  if (options.nowMs) dreaming.useClock(options.nowMs);
  cleanups.push(async () => {
    for (const fn of disposals) fn();
    await library.close();
    await rm(workspace, { recursive: true, force: true });
  });
  return {
    workspace,
    library,
    owners,
    runs,
    finishedMaintenance,
    warnings,
    notifications,
    config,
    parent,
    rootSession,
    dreaming,
  };
}

export function makeFakeAgentHandle(opts: {
  sessionId: string;
  cwd: string;
  hangIdle?: boolean;
  completeImmediately?: boolean;
  disposeHang?: boolean;
}) {
  const session = detachedSession(SessionId(opts.sessionId), [], {
    ...detachedSession(SessionId(opts.sessionId)).header,
    cwd: opts.cwd,
    origin: 'subagent',
    parentSession: SessionId('root-a'),
  });
  const cancelReasons: string[] = [];
  let disposed = false;
  let idleResolver: (() => void) | undefined;
  const idlePromise = opts.hangIdle
    ? new Promise<void>(() => {})
    : new Promise<void>(resolve => {
        idleResolver = resolve;
        if (opts.completeImmediately) resolve();
      });
  const handle = {
    agent: {
      id: SessionId(opts.sessionId),
      session,
      model: { current: () => undefined },
      options: {},
      ctx: {
        tools: { restrict: () => {} },
        systemPrompt: { section: () => {} },
        on: () => {},
      },
      cancel: (reason: { kind: string; reason: string }) => {
        cancelReasons.push(reason.reason);
        if (!opts.hangIdle) idleResolver?.();
      },
      followup: () => {
        if (opts.completeImmediately) {
          rmSync(join(opts.cwd, 'memory', 'scratch.tmp'), { force: true });
          session.append('turn/start', { turn: 1 } as never);
          session.append('turn/end', { turn: 1, reason: { kind: 'completed' } } as never);
        }
      },
      whenIdle: () => idlePromise,
    },
    dispose: () => {
      disposed = true;
      if (opts.disposeHang) return new Promise<void>(() => {});
      return Promise.resolve();
    },
  };
  return { handle, session, cancelReasons, wasDisposed: () => disposed };
}
