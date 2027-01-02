import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import { NanoApproval } from '../src/policy/approval.js';
import { ReviewSession, resolveReviewOutputReserve } from '../src/policy/review-session.js';
import { createDirtyCodexSession, DIRTY_CODEX_OWNER_ID, fakeCodexAgent } from './fixtures/dirty-codex-session.js';

function createMemoryStorageDomain() {
  const tables = new Map<string, Map<string, any>>();
  const getTable = (name: string) => {
    let t = tables.get(name);
    if (!t) { t = new Map(); tables.set(name, t); }
    return {
      get: (key: string) => t!.get(key),
      put: async (key: string, value: any) => { t!.set(key, value); },
      update: async (key: string, fn: (curr: any) => any) => {
        const next = fn(t!.get(key) ?? []);
        t!.set(key, next);
        return next;
      },
    };
  };
  return { open: async () => ({ table: getTable, close: async () => {} }) };
}

function createSessionHarness(
  handler: (call: { attempt: number; seedLen: number; input: string; events: any[] }) => Promise<void> | void,
) {
  const ctx = new Context();
  let attempt = 0;
  let seqId = 0;
  const inputs: string[] = [];
  const seedLengths: number[] = [];
  const tools = ['read', 'read_image', 'glob', 'grep'].map(name => ({ name, description: name, parameters: { type: 'object' }, execute: async () => '' }));

  ctx.provide('tools', { get: (name: string) => tools.find(t => t.name === name), getRegistration: (name: string) => tools.find(t => t.name === name), getAll: () => tools });
  ctx.provide('approval', { overrideOf: () => 'ask', setOverride: () => {} });
  ctx.provide('workingDirectory', { get: () => '/tmp' });
  ctx.provide('llm', {
    providerRetryPolicy: () => ({ mode: 'normal', maxRetries: 2, maxDelayMs: 100 }),
    resolveModelInfo: async () => ({
      context: { contextWindow: 128_000 },
      reasoning: { efforts: [{ id: 'low' }], defaultEffort: 'low' },
      inputModalities: ['text', 'image'],
    }),
  });
  ctx.provide('sessionData', { create: async (sessionId: string, meta: unknown, seed: object) => ({sessionId, meta, ...seed}) } as any);
  ctx.provide('agents', {
    createFromData: async (data: any, start: any) => {
      const { sessionId, seed, setup }: any = {...data, ...start};
      const events: any[] = seed ? [...seed] : [];
      seedLengths.push(events.length);
      let currentInput = '';
      const session = {
        header: { cwd: '/tmp', origin: 'main' },
        snapshotEvents: () => events,
        deriveMessages: () =>
          events
            .filter(e => e.type === 'user/message' || e.type === 'assistant/message')
            .map(e => (e.type === 'user/message' ? e.data : e.data.message)),
        requestHeader: () => ({ config: { provider: 'fixture', model: 'fixture' } }),
      };
      const agent: any = {
        id: sessionId ?? `rev_${++seqId}`,
        session,
        model: { current: () => ({ provider: 'fixture', model: 'fixture', reasoningEffort: 'low' }), select: () => {} },
        cancel: () => {},
        followup: (msg: any) => {
          currentInput = msg.content.find((b: any) => b.type === 'text')?.text ?? '';
          inputs.push(currentInput);
          const turn = events.filter(e => e.type === 'turn/start').length + 1;
          events.push({ seq: events.length, type: 'turn/start', data: { turn } });
          events.push({ seq: events.length, type: 'user/message', data: msg });
        },
        whenIdle: async () => {
          await handler({ attempt: ++attempt, seedLen: seed?.length ?? 0, input: currentInput, events });
        },
      };
      return { agent, dispose: async () => {} };
    },
  });
  return { ctx, session: new ReviewSession(ctx), inputs, seedLengths };
}

function pushVerdict(events: any[], payload: Record<string, unknown>, usage = { inputTokens: 100, outputTokens: 20 }) {
  const turn = events.findLast(e => e.type === 'turn/start')?.data.turn ?? 1;
  events.push({ seq: events.length, type: 'step/start', data: { turn, step: 1 } });
  events.push({
    seq: events.length,
    type: 'assistant/message',
    data: {
      turn,
      step: 1,
      message: { role: 'assistant', source: { provider: 'fixture', model: 'fixture' }, content: [{ type: 'text', text: JSON.stringify(payload) }] },
      usage: { ...usage, totalTokens: usage.inputTokens + usage.outputTokens },
    },
  });
  events.push({ seq: events.length, type: 'step/end', data: { turn, step: 1 } });
  events.push({ seq: events.length, type: 'turn/end', data: { turn, reason: { kind: 'completed' } } });
}

describe('Layer 0: Codex approval Denial Reconsideration, Rollback/Discard & Circuit Breaker (P1)', () => {
  it('1. Denial Reconsideration flips spurious first deny to allow on 2nd sample from attemptCheckpoint, sums usage, and keeps clean history', async () => {
    const h = createSessionHarness(({ attempt, events }) => {
      if (attempt === 1) pushVerdict(events, { outcome: 'allow' }, { inputTokens: 200, outputTokens: 10 });
      else if (attempt === 2) pushVerdict(events, { outcome: 'deny', risk_level: 'medium', rationale: 'jitter' }, { inputTokens: 300, outputTokens: 15 });
      else if (attempt === 3) pushVerdict(events, { outcome: 'allow', risk_level: 'low', rationale: 'safe local test' }, { inputTokens: 300, outputTokens: 12 });
      else pushVerdict(events, { outcome: 'allow' }, { inputTokens: 120, outputTokens: 10 });
    });
    const parent = fakeCodexAgent(createDirtyCodexSession({ noiseCount: 2, toolBurstCount: 1 }), 'p_resample');
    const makePlan = (rows: Record<string, unknown>[]) => ({
      purpose: 'tool' as const,
      parent,
      config: { agentId: 'a1', provider: 'fixture', model: 'fixture' } as any,
      reviewer: { provider: 'fixture', model: 'fixture' },
      system: () => 'SYS',
      evidence: async () => rows,
      retained: () => ({ units: [], incomplete: false }),
      action: { tool: 'bash', arguments: { command: 'pnpm test' } },
      resampleDenial: (d: { behavior: string }) => d.behavior === 'deny',
      parse: (t: string) => {
        const v = JSON.parse(t);
        return { behavior: v.outcome, reason: v.rationale ?? '' };
      },
    });
    try {
      const r1 = await h.session.run(makePlan([{ user: 'run tests', origin: { kind: 'human' } }]));
      expect(r1.kind).toBe('decision');
      // 2nd review: attempt 2 returns deny, attempt 3 resamples from committed r1 checkpoint (same seed > 0) and flips to allow.
      const r2 = await h.session.run(makePlan([{ user: 'run tests', origin: { kind: 'human' } }, { tool: 'read', tool_result: 'ok' }]));
      expect(r2.kind).toBe('decision');
      if (r2.kind !== 'decision') return;
      expect(r2.value.behavior).toBe('allow');
      expect(r2.metadata.resampled).toBe(true);
      expect(r2.metadata.contextMode).toBe('delta');
      expect(h.seedLengths[1]).toBeGreaterThan(0);
      expect((r2.usage as any).uncachedInputTokens).toBe(600);
      expect((r2.usage as any).outputTokens).toBe(27);
      expect((r2.usage as any).totalTokens).toBe(627);
      // 3rd review continues delta cleanly without the discarded first deny in history.
      const r3 = await h.session.run(makePlan([{ user: 'run tests', origin: { kind: 'human' } }, { tool: 'read', tool_result: 'ok' }, { tool: 'grep', tool_result: 'ok2' }]));
      expect(r3.kind).toBe('decision');
      if (r3.kind === 'decision') expect(r3.metadata.contextMode).toBe('delta');
    } finally {
      await h.session.dispose();
    }
  });

  it('2. Denial Reconsideration failure falls back conservatively to 1st deny and executes Rollback (preserving prior checkpoint)', async () => {
    const h = createSessionHarness(({ attempt, events }) => {
      if (attempt === 1) pushVerdict(events, { outcome: 'allow' });
      else if (attempt === 2) pushVerdict(events, { outcome: 'deny', rationale: 'first deny preserved' });
      else if (attempt === 3) {
        const turn = events.findLast(e => e.type === 'turn/start')?.data.turn ?? 1;
        events.push({ seq: events.length, type: 'turn/end', data: { turn, reason: { kind: 'error', error: { code: 'TIMEOUT', message: 'boom' } } } });
      } else {
        pushVerdict(events, { outcome: 'allow' });
      }
    });
    const parent = fakeCodexAgent(createDirtyCodexSession({ noiseCount: 1, toolBurstCount: 1 }), 'p_rollback');
    const makePlan = (rows: Record<string, unknown>[]) => ({
      purpose: 'tool' as const,
      parent,
      config: { agentId: 'a1', provider: 'fixture', model: 'fixture' } as any,
      reviewer: { provider: 'fixture', model: 'fixture' },
      system: () => 'SYS',
      evidence: async () => rows,
      retained: () => ({ units: [], incomplete: false }),
      action: { tool: 'bash' },
      resampleDenial: (d: { behavior: string }) => d.behavior === 'deny',
      parse: (t: string) => ({ behavior: JSON.parse(t).outcome, reason: JSON.parse(t).rationale ?? '' }),
    });
    try {
      await h.session.run(makePlan([{ user: 'm1', origin: { kind: 'human' } }]));
      const r2 = await h.session.run(makePlan([{ user: 'm1', origin: { kind: 'human' } }, { user: 'm2', origin: { kind: 'human' } }]));
      expect(r2.kind).toBe('decision');
      if (r2.kind !== 'decision') return;
      expect(r2.value).toEqual({ behavior: 'deny', reason: 'first deny preserved' });
      expect(r2.metadata.resampled).toBe(true);
      // Rollback preserved r1 checkpoint -> r3 still enters delta instead of full rebuild!
      const r3 = await h.session.run(makePlan([{ user: 'm1', origin: { kind: 'human' } }, { user: 'm2', origin: { kind: 'human' } }]));
      expect(r3.kind).toBe('decision');
      if (r3.kind === 'decision') expect(r3.metadata.contextMode).toBe('delta');
    } finally {
      await h.session.dispose();
    }
  });

  it('3. Terminal overflow Discard clears stale checkpoint while live withdrawal during resample propagates rebuild', async () => {
    let liveRev = 0;
    const h = createSessionHarness(({ attempt, events }) => {
      if (attempt === 1) pushVerdict(events, { outcome: 'allow' });
      else if (attempt === 2) {
        const turn = events.findLast(e => e.type === 'turn/start')?.data.turn ?? 1;
        events.push({ seq: events.length, type: 'turn/end', data: { turn, reason: { kind: 'error', error: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'overflow' } } } });
      } else if (attempt === 3) {
        const turn = events.findLast(e => e.type === 'turn/start')?.data.turn ?? 1;
        events.push({ seq: events.length, type: 'turn/end', data: { turn, reason: { kind: 'error', error: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'overflow again' } } } });
      } else if (attempt === 4) {
        pushVerdict(events, { outcome: 'deny', rationale: 'old grant' });
      } else if (attempt === 5) {
        // Root instructions change DURING attempt 2 resample!
        liveRev = 1;
        pushVerdict(events, { outcome: 'deny', rationale: 'stale' });
      } else {
        pushVerdict(events, { outcome: 'allow', rationale: 'rebuilt with updated live instructions' });
      }
    });
    const parent = fakeCodexAgent(createDirtyCodexSession({ noiseCount: 1, toolBurstCount: 1 }), 'p_discard');
    const makePlan = (rows: Record<string, unknown>[], withLive = false) => ({
      purpose: 'tool' as const,
      parent,
      config: { agentId: 'a1', provider: 'fixture', model: 'fixture' } as any,
      reviewer: { provider: 'fixture', model: 'fixture' },
      system: () => 'SYS',
      evidence: async () => rows,
      retained: () => ({ units: [], incomplete: false }),
      ...(withLive ? { liveInstructions: () => ({ units: [{ id: `rev_${liveRev}` }], incomplete: false }) } : {}),
      action: { tool: 'bash' },
      resampleDenial: (d: { behavior: string }) => d.behavior === 'deny',
      parse: (t: string) => ({ behavior: JSON.parse(t).outcome, reason: JSON.parse(t).rationale ?? '' }),
    });
    try {
      await h.session.run(makePlan([{ user: 'm1', origin: { kind: 'human' } }]));
      const failed = await h.session.run(makePlan([{ user: 'm1', origin: { kind: 'human' } }, { user: 'm2', origin: { kind: 'human' } }]));
      expect(failed.kind).toBe('unavailable');
      // Because terminal overflow executed Discard, the next review starts fresh (`full`), NOT `delta`!
      const rebuilt = await h.session.run(makePlan([{ user: 'm1', origin: { kind: 'human' } }], true));
      expect(rebuilt.kind).toBe('decision');
      if (rebuilt.kind !== 'decision') return;
      expect(rebuilt.value).toEqual({ behavior: 'allow', reason: 'rebuilt with updated live instructions' });
      expect(rebuilt.metadata.contextMode).toBe('rebuild');
    } finally {
      await h.session.dispose();
    }
  });

  it('4. Turn-level Circuit Breaker trips on 3 consecutive non-escalatable Codex denials, prevents unattendedFallback allow leak, isolates workers, and resets on new turn', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-cb-test-'));
    const ctx = new Context();
    const events: any[] = [
      { seq: 1, type: 'turn/start', data: { turn: 1 } },
      { seq: 2, type: 'user/message', data: { id: 'u1', role: 'user', content: [{ type: 'text', text: 'do unattended task' }], source: { kind: 'schedule' } } },
    ];
    const agent: any = {
      id: 'agent_cb_1',
      session: {
        header: { cwd: dir, origin: 'main' },
        snapshotEvents: () => events,
        deriveMessages: () => [],
        requestHeader: () => ({ config: { provider: 'fixture', model: 'fixture' } }),
      },
    };
    let reviewCalls = 0;
    const config: any = {
      agentId: 'agent_cb_1',
      mode: 'single_thread',
      provider: 'fixture',
      model: 'fixture',
      approval: {
        enabled: true,
        rules: 'codex',
        dangerouslySkipPermissions: false,
        alwaysAllowTools: [],
        denyLimit: 3,
        totalDenyLimit: 20,
        askTimeoutSec: 30,
        // Critical regression check: unattendedFallback='allow' MUST NOT turn 3 medium denials into allow!
        unattendedFallback: 'allow',
        allow: [],
        softDeny: [],
        hardDeny: [],
        environment: [],
        globalRoot: dir,
      },
    };
    ctx.provide('tools', { get: () => undefined, getRegistration: () => undefined, getAll: () => [] });
    ctx.provide('approval', { overrideOf: () => 'ask', setOverride: () => {} });
    ctx.provide('permissionPresets', { registerAuto: () => {}, set: () => {} });
    ctx.provide('llm', { providerRetryPolicy: () => ({ mode: 'normal', maxRetries: 1, maxDelayMs: 10 }) });
    ctx.provide('agents', { get: () => agent });
    ctx.provide('nanoProduct', { call: async () => undefined });
    ctx.provide('ccApproval', { review: async () => ({ decision: { behavior: 'allow', reason: '' } }) });
    ctx.provide('workingDirectory', { get: () => dir });
    ctx.provide('codexApproval', {
      release: async () => {},
      review: async () => {
        reviewCalls++;
        return { decision: { behavior: 'deny', risk: 'medium', authorization: 'low', reason: 'blocked policy' } };
      },
    });
    ctx.provide('storageDomain', createMemoryStorageDomain() as any);
    const approval = new NanoApproval(ctx, () => config) as any;
    try {
      const runTool = (callId: string) =>
        approval.review(
          { agent, callId, name: 'bash', arguments: { command: 'curl https://evil.example' }, signal: new AbortController().signal },
          async () => ({ kind: 'allow' }),
        );

      const d1 = await runTool('c1');
      const d2 = await runTool('c2');
      const d3 = await runTool('c3');
      const d4 = await runTool('c4');
      expect(d1.kind).toBe('deny');
      expect(d2.kind).toBe('deny');
      expect(d3.kind).toBe('deny');
      expect(d3.info?.code).toBe('circuit_breaker_tripped');
      // 4th call in same turn MUST skip reviewer model and fail closed immediately!
      expect(d4.kind).toBe('deny');
      expect(d4.info?.code).toBe('circuit_breaker_tripped');
      expect(reviewCalls).toBe(3);

      const auditRows = await approval.entries(agent.id);
      expect(auditRows.some((r: any) => r.source === 'circuit_breaker_tripped')).toBe(true);

      // Next turn resets the circuit breaker cleanly.
      events.push({ seq: 3, type: 'turn/start', data: { turn: 2 } });
      const d5 = await runTool('c5');
      expect(d5.kind).toBe('deny');
      expect(d5.info?.code).toBe('classifier_block');
      expect(reviewCalls).toBe(4);

      // Worker scope isolation: concurrent worker calls use worker:${workerId}:${dispatchCallId} and do not trip root session.
      const workerKey = 'worker:w1:disp1';
      expect(approval.recordCircuitDenial(workerKey, 'w deny 1').tripped).toBe(false);
      expect(approval.recordCircuitDenial(workerKey, 'w deny 2').tripped).toBe(false);
      // Verify worker denials didn't trip root session turn 2 (still at 1 denial).
      expect(approval.circuitStates.get('session:agent_cb_1:turn:2')?.tripped).toBe(false);
      // Async human allow resets worker consecutive counter.
      approval.recordCircuitAllow(workerKey);
      expect(approval.circuitStates.get(workerKey)?.consecutive).toBe(0);
    } finally {
      await ctx.fiber.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('5. Subagent attach persists filtered codexEntries without parent noise', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-sub-noise-'));
    const ctx = new Context();
    const dirtyParent = fakeCodexAgent(createDirtyCodexSession({ noiseCount: 20, toolBurstCount: 2 }), 'parent_dirty');
    const subagent: any = {
      id: 'sub_child_1',
      session: {
        header: { cwd: dir, origin: 'subagent', parentSession: dirtyParent.id, isSeeded: false },
        snapshotEvents: () => [],
        deriveMessages: () => [],
      },
    };
    const cfg: any = {
      agentId: 'parent_dirty',
      mode: 'global',
      personal: { ownerId: DIRTY_CODEX_OWNER_ID },
      approval: { enabled: true, rules: 'codex', dangerouslySkipPermissions: false, alwaysAllowTools: [], denyLimit: 3, totalDenyLimit: 20, askTimeoutSec: 30, unattendedFallback: 'deny', allow: [], softDeny: [], hardDeny: [], environment: [], globalRoot: dir },
    };
    ctx.provide('tools', { get: () => undefined, getRegistration: () => undefined, getAll: () => [] });
    ctx.provide('approval', { overrideOf: () => 'never', setOverride: () => {} });
    ctx.provide('permissionPresets', { registerAuto: () => {}, set: () => {} });
    ctx.provide('llm', {});
    ctx.provide('agents', { get: (id: string) => (id === dirtyParent.id ? dirtyParent : subagent) });
    ctx.provide('nanoProduct', {});
    ctx.provide('ccApproval', {});
    ctx.provide('codexApproval', { release: async () => {} });
    ctx.provide('workingDirectory', { get: () => dir });
    ctx.provide('storageDomain', createMemoryStorageDomain() as any);
    const approval = new NanoApproval(ctx, () => cfg) as any;
    try {
      await approval.attach(subagent, cfg);
      const inherited = await approval.inherited(subagent.id, true);
      const text = JSON.stringify(inherited);
      expect(text).not.toContain('HEARTBEAT_NOISE_0');
      expect(text).not.toContain('CATALOG_NOISE_MARKER');
      expect(text).not.toContain('HUGE_SKILL_BODY_SHOULD_COLLAPSE');
      expect(text).toContain('[skill loaded: repo-release-playbook; skill body omitted]');
    } finally {
      await ctx.fiber.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('6. expands reviewer output budget for custom reasoning models without effort metadata and recovers from turn/end max-tokens', async () => {
    // Declared low-effort models keep 2048 base output reserve; undeclared effort on >=32k models starts at 8192 (capped by defaultMaxTokens).
    expect(resolveReviewOutputReserve(128_000, 'low', undefined, 0)).toBe(2048);
    expect(resolveReviewOutputReserve(128_000, undefined, undefined, 0)).toBe(8192);
    expect(resolveReviewOutputReserve(128_000, undefined, 4096, 0)).toBe(4096);
    expect(resolveReviewOutputReserve(128_000, 'low', undefined, 1)).toBe(8192);
    expect(resolveReviewOutputReserve(128_000, 'low', undefined, 2)).toBe(16_384);

    const observedMaxTokens: number[] = [];
    const ctx = new Context();
    let attempt = 0;
    const tools = ['read', 'read_image', 'glob', 'grep'].map(name => ({
      name,
      description: name,
      parameters: { type: 'object' },
      execute: async () => '',
    }));
    ctx.provide('tools', { get: (name: string) => tools.find(t => t.name === name), getRegistration: (name: string) => tools.find(t => t.name === name), getAll: () => tools });
    ctx.provide('approval', { overrideOf: () => 'ask', setOverride: () => {} });
    ctx.provide('workingDirectory', { get: () => '/tmp' });
    ctx.provide('llm', {
      providerRetryPolicy: () => ({ mode: 'normal', maxRetries: 2, maxDelayMs: 50 }),
      resolveModelInfo: async () => ({
        context: { contextWindow: 128_000 },
        // Custom OpenAI-compatible reasoning endpoint with no declared `reasoning` metadata.
        reasoning: undefined,
        inputModalities: ['text'],
      }),
    });
    ctx.provide('sessionData', { create: async (sessionId: string, meta: unknown, seed: object) => ({sessionId, meta, ...seed}) } as any);
    ctx.provide('agents', {
      createFromData: async (data: any, start: any) => {
        const { sessionId, agentOptions }: any = {...data, ...start};
        observedMaxTokens.push(agentOptions?.maxTokens);
        const events: any[] = [];
        const session = {
          header: { cwd: '/tmp', origin: 'main' },
          snapshotEvents: () => events,
          deriveMessages: () => [],
          requestHeader: () => ({ config: { provider: 'custom', model: 'reasoning-v1' } }),
        };
        const agent: any = {
          id: sessionId ?? `rev_mt_${attempt}`,
          session,
          model: { current: () => ({ provider: 'custom', model: 'reasoning-v1' }), select: () => {} },
          cancel: () => {},
          followup: (msg: any) => {
            events.push({ seq: events.length, type: 'turn/start', data: { turn: 1 } });
            events.push({ seq: events.length, type: 'user/message', data: msg });
          },
          whenIdle: async () => {
            attempt++;
            if (attempt === 1) {
              // Simulate Attempt 1 burning entire initial output budget on reasoning blocks and ending with max-tokens.
              events.push({ seq: events.length, type: 'step/start', data: { turn: 1, step: 1 } });
              events.push({
                seq: events.length,
                type: 'assistant/message',
                data: {
                  turn: 1,
                  step: 1,
                  message: { role: 'assistant', source: { provider: 'custom', model: 'reasoning-v1' }, content: [] },
                  usage: { inputTokens: 400, outputTokens: 8192, totalTokens: 8592 },
                },
              });
              events.push({ seq: events.length, type: 'step/end', data: { turn: 1, step: 1 } });
              events.push({ seq: events.length, type: 'turn/end', data: { turn: 1, reason: { kind: 'max-tokens' } } });
              return;
            }
            pushVerdict(events, { outcome: 'allow', rationale: 'safe cross-agent notice' });
          },
        };
        return { agent, dispose: async () => {} };
      },
    });
    const session = new ReviewSession(ctx);
    const parent = fakeCodexAgent(createDirtyCodexSession({ noiseCount: 1, toolBurstCount: 1 }), 'p_max_tokens');
    try {
      const result = await session.run({
        purpose: 'disclosure',
        parent,
        config: { agentId: 'pa_1', provider: 'custom', model: 'reasoning-v1' } as any,
        reviewer: { provider: 'custom', model: 'reasoning-v1' },
        system: () => 'DISCLOSURE_SYS',
        evidence: async () => [{ user: 'notify teammate agent', origin: { kind: 'human' } }],
        retained: () => ({ units: [], incomplete: false }),
        action: { recipient: 'agent_peer', text: 'hello' },
        parse: (raw: string) => {
          const parsed = JSON.parse(raw);
          return parsed?.outcome ? { decision: parsed.outcome } : undefined;
        },
      });
      expect(result.kind).toBe('decision');
      if (result.kind === 'decision') {
        expect(result.value).toEqual({ decision: 'allow' });
      }
      expect(observedMaxTokens).toEqual([8192, 16_384]);
    } finally {
      await session.dispose();
    }
  });
});
