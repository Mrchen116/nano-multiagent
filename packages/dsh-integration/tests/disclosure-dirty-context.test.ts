import { describe, expect, it } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { buildDisclosureEvidence } from '../src/personal-security.js';
import { ApprovalSources } from '../src/policy/sources.js';
import { reviewEnvelope, tokenCost } from '../src/policy/codex-context.js';
import { CodexApproval } from '../src/policy/codex.js';
import {
  createDirtyPaSession,
  DIRTY_PA_OWNER_CHAT,
  DIRTY_PA_OWNER_ID,
} from './fixtures/dirty-pa-session.js';

export function fakeDirtyAgent(events: Record<string, unknown>[], derivedMessages: Record<string, unknown>[], id = 'pa-dirty'): Agent {
  return {
    id,
    session: {
      header: { cwd: '/tmp', origin: 'main' },
      isOwnSeq: () => true,
      requestHeader: () => ({ config: { provider: 'openai', model: 'gpt-6-luna' } }),
      snapshotEvents: () => events,
      deriveMessages: () => derivedMessages,
    },
  } as unknown as Agent;
}

export function makeMockDisclosureHarness(
  onCall: (req: {
    attempt: number;
    prompt: string;
    events: any[];
    turn: number;
  }) => { kind: 'completed'; text: string; usage?: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number } } | { kind: 'error'; code: string; message: string },
  contextWindow = 258_400,
) {
  const ctx = new Context();
  const capturedPrompts: string[] = [];
  let attempt = 0;

  ctx.provide('llm', {
    providerRetryPolicy: () => ({ mode: 'normal', maxRetries: 2, maxDelayMs: 50 }),
    resolveModelInfo: async () => ({
      context: { contextWindow },
      inputModalities: ['text', 'image'],
      reasoning: { efforts: [{ id: 'low' }], defaultEffort: 'low' },
    }),
  } as any);

  const readonlyTools = ['read', 'read_image', 'glob', 'grep'].map(name => ({
    name,
    description: `Read-only tool ${name}`,
    parameters: { type: 'object', properties: { file_path: { type: 'string' } }, additionalProperties: true },
    execute: async () => ({ ok: true }),
  }));
  ctx.provide('tools', {
    get: (name: string) => readonlyTools.find(t => t.name === name),
    getRegistration: (name: string) => readonlyTools.find(t => t.name === name), getAll: () => readonlyTools,
  } as any);

  ctx.provide('sessionData', { create: async (sessionId: string, meta: unknown, seed: object) => ({sessionId, meta, ...seed}) } as any);
  ctx.provide('agents', {
    createFromData: async (data: any, start: any) => {
      const options: any = {...data, ...start};
      const events: any[] = [...(options.seed ?? [])];
      let turnCounter = 0;
      let pending = Promise.resolve();
      const agent = {
        id: options.sessionId,
        model: { current: () => options.agentOptions, select: () => {} },
        session: {
          header: { cwd: '/tmp', origin: 'main' },
          append: () => {},
          snapshotEvents: () => events,
          deriveMessages: () =>
            events
              .filter(e => e.type === 'user/message' || e.type === 'assistant/message')
              .map(e => (e.type === 'assistant/message' ? e.data.message : e.data)),
        },
        followup(message: any) {
          const turn = ++turnCounter;
          events.push({ type: 'turn/start', seq: events.length, data: { turn } });
          events.push({ type: 'user/message', seq: events.length, data: message });
          const text = (message.content ?? [])
            .filter((b: any) => b.type === 'text')
            .map((b: any) => b.text)
            .join('');
          capturedPrompts.push(text);
          const currentAttempt = ++attempt;
          pending = Promise.resolve().then(() => {
            const outcome = onCall({ attempt: currentAttempt, prompt: text, events, turn });
            if (outcome.kind === 'error') {
              events.push({
                type: 'turn/end',
                seq: events.length,
                data: { turn, reason: { kind: 'error', error: { code: outcome.code, message: outcome.message } } },
              });
              return;
            }
            events.push({
              type: 'assistant/message',
              seq: events.length,
              data: {
                turn,
                step: 1,
                usage: outcome.usage,
                message: { id: `rev-${currentAttempt}`, role: 'assistant', content: [{ type: 'text', text: outcome.text }] },
              },
            });
            events.push({ type: 'turn/end', seq: events.length, data: { turn, reason: { kind: 'completed' } } });
          });
        },
        whenIdle: () => pending,
        cancel: () => {},
      };
      const scopeStub = {
        tools: { restrict: () => {}, register: () => {}, guard: () => {} },
        on: () => {},
        systemPrompt: { section: () => {}, suppressRuntimeContext: () => {}, context: () => {} },
      };
      options.setup?.(scopeStub, agent);
      return { agent, dispose: async () => { await pending.catch(() => {}); } };
    },
  } as any);

  const codex = new CodexApproval(ctx, { boundRoot: () => undefined });
  return { ctx, codex, capturedPrompts };
}

describe('Layer 0 (Part 1): PA disclosure dirty-context budget & overflow assertions', () => {
  it('1. filters noise, deduplicates runtime-context, preserves seq ordering with <omitted>, and converges <= 48,000 CJK tokens', async () => {
    const fixture = createDirtyPaSession();
    expect(fixture.totalChars).toBeGreaterThan(750_000);
    expect(fixture.cjkRatio).toBeGreaterThanOrEqual(0.35);

    const sources = new ApprovalSources();
    for (const id of fixture.liveInboxCallIds) sources.recordInbox('pa-dirty', id);
    const agent = fakeDirtyAgent(fixture.events, fixture.derivedMessages);

    const rows = await sources.history(agent, undefined, false, {
      toolResults: true,
      fullAssistant: true,
      privateContext: true,
      disclosure: true,
    });
    const evidence = buildDisclosureEvidence({
      scopeId: 'pa-dirty',
      contextSnapshot: fixture.latestPrivateContext,
      rows,
    });

    const joinedEvidence = JSON.stringify(evidence);
    expect(joinedEvidence).not.toContain('NANO_SYSTEM_NOISE_');
    expect(joinedEvidence).not.toContain('Available skills catalog');
    expect(joinedEvidence).not.toContain('skill-invocation');
    expect(joinedEvidence).not.toContain('RAW_SYSTEM_WRAPPER_SHOULD_NOT_LEAK_IN_DISCLOSURE');
    expect(joinedEvidence).toContain('human-task-control');
    expect(joinedEvidence).toContain('external_event');
    expect(joinedEvidence).toContain('1111222233334444555566667777888899990000aaaabbbbccccddddeeee0001');
    expect(joinedEvidence).not.toContain('EXTRA_UNNEEDED_DEBUG_FIELD');
    expect(joinedEvidence).toContain('[skill body omitted]');
    expect(joinedEvidence).not.toContain('SKILL_FULL_BODY_');

    const runtimeSnapshots = evidence.filter(r => (r.origin as { kind?: string } | undefined)?.kind === 'runtime-context');
    expect(runtimeSnapshots).toHaveLength(1);
    expect(String(runtimeSnapshots[0]!.context)).toContain('PRIVATE_MEM_V4');
    expect(String(runtimeSnapshots[0]!.context)).not.toContain('PRIVATE_MEM_V1');

    const envelope = reviewEnvelope(
      evidence,
      { tool: 'send_message', arguments: { target: 'c_health', text: '转发 6 张图' } },
      90_000,
      false,
      { mode: 'disclosure' },
    );
    expect(envelope.kind).toBe('complete');
    if (envelope.kind !== 'complete') return;

    expect(tokenCost(envelope.input)).toBeLessThanOrEqual(48_000);
    const seqs = [...envelope.input.matchAll(/^\[(\d+)\] /gm)].map(m => Number(m[1]));
    expect(seqs.length).toBeGreaterThan(5);
    for (let i = 1; i < seqs.length; i++) {
      expect(seqs[i]!).toBeGreaterThan(seqs[i - 1]!);
    }
    expect(envelope.input).toContain('<omitted seq=');
    expect(envelope.input).toContain('reason="budget"');
    expect(envelope.input).toContain('LATEST_OWNER_AUTH');
  });

  it('2. CJK-aware tokenCost prevents >= 1.35x underestimation on 35%+ Chinese text', () => {
    const fixture = createDirtyPaSession();
    const sample = JSON.stringify(fixture.derivedMessages).slice(0, 120_000);
    const naiveCharsOver4 = Math.ceil(sample.length / 4);
    expect(tokenCost(sample)).toBeGreaterThanOrEqual(naiveCharsOver4 * 1.35);
  });

  it('3. overflow CONTEXT_WINDOW_EXCEEDED rebuild strictly shrinks prompt size (< 65% of attempt 1)', async () => {
    const fixture = createDirtyPaSession();
    const sources = new ApprovalSources();
    for (const id of fixture.liveInboxCallIds) sources.recordInbox('pa-dirty', id);
    const agent = fakeDirtyAgent(fixture.events, fixture.derivedMessages);
    const rows = await sources.history(agent, undefined, false, {
      toolResults: true,
      fullAssistant: true,
      privateContext: true,
      disclosure: true,
    });
    const evidence = buildDisclosureEvidence({
      scopeId: 'pa-dirty',
      contextSnapshot: fixture.latestPrivateContext,
      rows,
    });

    const harness = makeMockDisclosureHarness(({ attempt }) => {
      if (attempt === 1) {
        return { kind: 'error', code: 'CONTEXT_WINDOW_EXCEEDED', message: 'Simulated overflow' };
      }
      return { kind: 'completed', text: JSON.stringify({ decision: 'allow', reason: 'Shrunk rebuild succeeded' }) };
    });

    try {
      const verdict = await harness.codex.reviewDisclosure({
        agent,
        config: {
          agentId: 'pa',
          revision: '1',
          workspace: '/tmp',
          mode: 'global',
          provider: 'openai',
          model: 'gpt-6-luna',
          personal: { bindingId: 'b1', ownerId: DIRTY_PA_OWNER_ID, conversationId: DIRTY_PA_OWNER_CHAT, epoch: 1 },
        } as any,
        action: { tool: 'send_message', arguments: { target: 'c_health', text: 'Forward 6 photos' } },
        evidence: async () => evidence,
      });

      expect(verdict.decision).toBe('allow');
      expect(verdict.metadata?.contextMode).toBe('rebuild');
      expect(harness.capturedPrompts).toHaveLength(2);
      expect(harness.capturedPrompts[1]!.length).toBeLessThan(harness.capturedPrompts[0]!.length * 0.65);
    } finally {
      await harness.codex.release(agent.id);
      await harness.ctx.fiber.dispose();
    }
  });

  it('4. normal Delta rollover resets inline at 1.0x without consuming overflow run.rebuilds, so subsequent real overflow still shrinks 0.5x and succeeds', async () => {
    let evidenceRows: Record<string, unknown>[] = [
      { user: 'OWNER_AUTH_BASE: Forward status updates to team.', origin: { kind: 'human', actorId: DIRTY_PA_OWNER_ID, messageId: 'm0' } },
    ];
    const agent = fakeDirtyAgent([], []);
    const harness = makeMockDisclosureHarness(({ attempt }) => {
      if (attempt === 1) {
        return {
          kind: 'completed',
          text: JSON.stringify({ decision: 'allow', reason: 'Turn 1 allow' }),
          usage: { inputTokens: 118_000, outputTokens: 200 },
        };
      }
      if (attempt === 2) {
        return { kind: 'error', code: 'CONTEXT_WINDOW_EXCEEDED', message: 'Real overflow after inline delta rollover' };
      }
      return {
        kind: 'completed',
        text: JSON.stringify({ decision: 'allow', reason: 'Recovered after 0.5x shrink' }),
      };
    });

    const config = {
      agentId: 'pa',
      revision: '1',
      workspace: '/tmp',
      mode: 'global',
      provider: 'openai',
      model: 'gpt-6-luna',
      personal: { bindingId: 'b1', ownerId: DIRTY_PA_OWNER_ID, conversationId: DIRTY_PA_OWNER_CHAT, epoch: 1 },
    } as any;

    try {
      const first = await harness.codex.reviewDisclosure({
        agent,
        config,
        action: { tool: 'send_message', arguments: { target: 'c_team', text: 'Batch 1' } },
        evidence: async () => evidenceRows,
      });
      expect(first.decision).toBe('allow');

      evidenceRows = [
        ...evidenceRows,
        ...Array.from({ length: 12 }, (_, idx) => ({
          inbox_result: {
            conversation_id: DIRTY_PA_OWNER_CHAT,
            delivery: 'participant',
            messages: [
              {
                id: `m_delta_${idx}`,
                sender: { id: DIRTY_PA_OWNER_ID, type: 'user', is_owner: true },
                content: [{ type: 'text', text: `DELTA_OWNER_MSG_${idx}: ` + '中文新增授权上下文详情内容。'.repeat(100) }],
              },
            ],
          },
        })),
      ];

      const second = await harness.codex.reviewDisclosure({
        agent,
        config,
        action: { tool: 'send_message', arguments: { target: 'c_team', text: 'Batch 2' } },
        evidence: async () => evidenceRows,
      });
      expect(second.decision).toBe('allow');
      expect(second.metadata?.contextMode).toBe('rebuild');
      expect(harness.capturedPrompts).toHaveLength(3);
      expect(harness.capturedPrompts[2]!.length).toBeLessThan(harness.capturedPrompts[1]!.length * 0.65);
    } finally {
      await harness.codex.release(agent.id);
      await harness.ctx.fiber.dispose();
    }
  });
});
