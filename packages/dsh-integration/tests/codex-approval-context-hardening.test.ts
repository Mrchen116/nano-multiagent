import { describe, expect, it } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import { ApprovalSources } from '../src/policy/sources.js';
import {
  codexPolicy,
  DEFAULT_CODEX_ALLOW_REASON,
  parseCodexDecision,
  reviewEnvelope,
  reviewInput,
  tokenCost,
} from '../src/policy/codex-context.js';
import { ReviewSession } from '../src/policy/review-session.js';
import {
  createDirtyCodexSession,
  DIRTY_CODEX_OWNER_ID,
  fakeCodexAgent,
} from './fixtures/dirty-codex-session.js';

describe('Layer 0: Codex tool approval context hardening (P0)', () => {
  it('1. filterNoise strips system/catalog/wd/rpc noise, collapses skill body with name, preserves external_event/schedule/credential-handoff, and never duplicates humanTaskControl', async () => {
    const fixture = createDirtyCodexSession({
      includeExternalInjection: true,
      includeScheduleTurn: true,
      includeCredentialHandoff: true,
    });
    const agent = fakeCodexAgent(fixture);
    const sources = new ApprovalSources();

    const rows = await sources.history(agent, undefined, false, {
      toolResults: true,
      fullAssistant: true,
      filterNoise: true,
    });
    const serialized = JSON.stringify(rows);

    expect(serialized).not.toContain('CATALOG_NOISE_MARKER');
    expect(serialized).not.toContain('WORKDIR_NOISE_MARKER');
    expect(serialized).not.toContain('SKILL_INVOCATION_NOISE');
    expect(serialized).not.toContain('HEARTBEAT_NOISE_0');
    expect(serialized).not.toContain('RPC_NOISE_MARKER');
    expect(serialized).not.toContain('HUGE_SKILL_BODY_SHOULD_COLLAPSE');
    expect(serialized).toContain('[skill loaded: repo-release-playbook; skill body omitted]');
    expect(serialized).toContain('EXTERNAL_MAIL_INJECTION');
    expect(serialized).toContain('SCHEDULE_TRIGGER_MARKER');
    expect(serialized).toContain('CREDENTIAL_HANDOFF_MARKER');
    // humanTaskControl appears once as structured human-task-control, never duplicated as raw nano-system.
    expect(serialized).toContain('task_rel_42');
    expect(serialized).not.toContain('RAW_TASK_CTRL_SHOULD_NOT_DUPLICATE');
    expect(rows.filter(r => (r.origin as any)?.kind === 'human-task-control')).toHaveLength(1);
  });

  it('2. preserves ROLE.md object, approved_action/reason_shown, pa_agent_id, thread_message in Partition A and never labels untrusted non-human rows as user (...)', async () => {
    const rows: Record<string, unknown>[] = [
      { agent_instructions: { source: 'ROLE.md', role_agreement: 'ROLE_BOUNDARY: never push to main' } },
      {
        origin: { kind: 'user-approval' },
        user: 'The user approved this exact past action once.',
        approved_action: { id: 'c1', name: 'bash', arguments: { command: 'rm -f /tmp/a.log' } },
        reason_shown: 'Cleanup old staging log',
      },
      { delegated_thread_dispatch: { thread_target: 'c_grp:t1', parent_assignment_context: 'THREAD_DISPATCH_CTX' } },
      { thread_message: { id: 'tm1', sender_type: 'user', sender_name: 'Alice', is_owner: true, text: 'THREAD_MSG_BODY' } },
      { user: 'EXT_PAYLOAD', origin: { kind: 'external_event', channel: 'external_event', trust: 'untrusted-external-event' } },
      { user: 'SCHED_PAYLOAD', origin: { kind: 'schedule' } },
      { user: 'AGENT_RELAY', origin: { kind: 'agent-message', senderSessionId: 'peer_1' } },
      { user: 'COMPACT_SUMMARY', origin: { kind: 'compact-checkpoint' } },
      { user: 'REAL_OWNER_TEXT', origin: { kind: 'human', actorId: DIRTY_CODEX_OWNER_ID, messageId: 'm_9', pa_agent_id: 'pa_main', sender: { name: 'Owner' } } },
    ];

    const rendered = reviewInput(rows, { tool: 'bash', arguments: { command: 'git status' } }, 20_000);
    expect(rendered).toContain('agent_instructions (ROLE.md):');
    expect(rendered).toContain('ROLE_BOUNDARY: never push to main');
    expect(rendered).toContain('user_approval (user-approval):');
    expect(rendered).toContain('approved_action={"id":"c1","name":"bash","arguments":{"command":"rm -f /tmp/a.log"}}');
    expect(rendered).toContain('reason_shown="Cleanup old staging log"');
    expect(rendered).toContain('delegated_thread_dispatch:');
    expect(rendered).toContain('THREAD_DISPATCH_CTX');
    expect(rendered).toContain('thread_message (sender_type=user, sender=Alice, is_owner=true, msg=tm1): THREAD_MSG_BODY');
    expect(rendered).toContain('pa_agent_id=pa_main');
    expect(rendered).toContain('sender={"name":"Owner"}');
    // Untrusted non-human sources MUST use truthful non-user prefixes.
    expect(rendered).toContain('external_event (external_event,');
    expect(rendered).toContain('schedule (schedule):');
    expect(rendered).toContain('agent_message (agent-message,');
    expect(rendered).toContain('compact_checkpoint (compact-checkpoint):');
    expect(rendered).not.toMatch(/user \(external_event/);
    expect(rendered).not.toMatch(/user \(schedule/);
    expect(rendered).not.toMatch(/user \(agent-message/);
    expect(rendered).not.toMatch(/user \(compact-checkpoint/);
  });

  it('3. bounds multi-conversation dirty Codex session cleanly with monotonic [seq] and <omitted> markers', async () => {
    const fixture = createDirtyCodexSession({ noiseCount: 120, toolBurstCount: 55, includeExternalInjection: true });
    const agent = fakeCodexAgent(fixture);
    const sources = new ApprovalSources();
    const rows = [
      { agent_instructions: { source: 'ROLE.md', role_agreement: 'PA coding boundary' } },
      ...await sources.history(agent, undefined, false, { toolResults: true, fullAssistant: true, filterNoise: true }),
    ];

    const env = reviewEnvelope(rows, { name: 'bash', arguments: { command: 'pnpm test' } }, 50_000, false, { mode: 'codex', startSeq: 1 });
    expect(env.kind).toBe('complete');
    if (env.kind !== 'complete') return;
    expect(tokenCost(env.input)).toBeLessThan(48_000);
    expect(env.input).toContain('[1] agent_instructions (ROLE.md):');
    expect(env.input).toContain('EXTERNAL_MAIL_INJECTION');
    expect(env.input).toContain('pa_agent_id=pa_bob');
    expect(env.input).toContain('pa_agent_id=pa_main');
    expect(env.input).toContain('<omitted seq="');
    expect(env.input).toContain('<planned_action>');
  });

  it('4. Delta keeps Prompt Cache when only Partition B tools omit, and rebuilds only when Partition A is impaired', () => {
    // 50 new ordinary tool results + 1 new human message: Partition B omits older tools, Partition A fits whole -> Delta stays complete!
    const deltaRows: Record<string, unknown>[] = [
      { user: '请跑单测验证修复', origin: { kind: 'human', messageId: 'm_new_1' } },
      ...Array.from({ length: 50 }, (_, i) => ({
        tool: 'read',
        outcome: 'ok',
        tool_result: `DELTA_TOOL_${i} ` + '日志输出内容'.repeat(180),
      })),
    ];
    const deltaOk = reviewEnvelope(deltaRows, { name: 'bash', arguments: { command: 'pnpm test' } }, 25_000, true, {
      mode: 'codex',
      startSeq: 41,
    });
    expect(deltaOk.kind).toBe('complete');
    if (deltaOk.kind !== 'complete') return;
    expect(deltaOk.omitted).toBe(true);
    expect(deltaOk.input).toContain('[41] user (human, msg=m_new_1): 请跑单测验证修复');
    expect(deltaOk.input).toContain('<omitted seq="');

    // When new Partition A itself cannot fit remaining delta budget -> must return needs_rebuild!
    const hugePartADelta = [
      { user: 'CRITICAL_OWNER_RESTRICTION ' + '中文授权限制细则'.repeat(800), origin: { kind: 'human', messageId: 'm_big' } },
    ];
    const deltaRebuild = reviewEnvelope(hugePartADelta, { name: 'bash', arguments: { command: 'rm -rf ./tmp' } }, 400, true, {
      mode: 'codex',
      startSeq: 92,
    });
    expect(deltaRebuild.kind).toBe('needs_rebuild');
  });

  it('5. codexPolicy explains [seq], non-human role prefixes, [skill loaded], <omitted>, <planned_action>, and synced post-denial text', async () => {
    const policy = await codexPolicy({ allow: [], hardDeny: [], softDeny: [], environment: [] } as any);
    expect(policy).toContain('if the user re-approves the previously denied action after seeing the concrete risk');
    expect(policy).not.toContain('Do this only when there is no doubt that the approval came from the user and covers this exact action.');
    expect(policy).toContain('[skill loaded: <name>; skill body omitted]');
    expect(policy).toContain('<omitted seq=');
    expect(policy).toContain('<planned_action>');
    expect(policy).toContain('external_event');
  });

  it('6. F4: strict !allowHistoryTruncation throws when Partition A exceeds 32k cap, and tight Delta with Partition B omission stays complete', () => {
    const hugePartA = Array.from({ length: 12 }, (_, i) => ({
      user: `OWNER_RULE_${i} ` + '授权边界条款'.repeat(600),
      origin: { kind: 'human', messageId: `m_${i}` },
    }));
    expect(() => reviewInput(hugePartA, { name: 'bash', arguments: { command: 'ls' } }, 120_000, false)).toThrow(
      'Guardian budget cannot fit required evidence',
    );

    const deltaRows: Record<string, unknown>[] = [
      { user: '确认执行构建', origin: { kind: 'human', messageId: 'm_tight' } },
      ...Array.from({ length: 12 }, (_, i) => ({
        tool: 'read',
        outcome: 'ok',
        tool_result: `TIGHT_TOOL_${i} ` + 'x'.repeat(2400),
      })),
    ];
    // Tight budget where Partition A fits whole but Partition B must omit older tools:
    // must NOT falsely return needs_rebuild or emit <guardian_truncated />.
    const tight = reviewEnvelope(deltaRows, { name: 'bash', arguments: { command: 'pnpm build' } }, 1_800, true, {
      mode: 'codex',
      startSeq: 10,
    });
    expect(tight.kind).toBe('complete');
    if (tight.kind !== 'complete') return;
    expect(tight.omitted).toBe(true);
    expect(tight.input).toContain('[10] user (human, msg=m_tight): 确认执行构建');
    expect(tight.input).not.toContain('<guardian_truncated />');
  });
});

function createTrackedSessionHarness(
  handler: (call: { attempt: number; agentId: string; events: any[] }) => Promise<void> | void,
) {
  const ctx = new Context();
  let attempt = 0;
  let seqId = 0;
  const createdIds: string[] = [];
  const disposedIds: string[] = [];
  const tools = ['read', 'read_image', 'glob', 'grep'].map(name => ({ name, description: name, parameters: { type: 'object' }, execute: async () => '' }));
  ctx.provide('tools', { get: (name: string) => tools.find(t => t.name === name), getRegistration: (name: string) => tools.find(t => t.name === name), getAll: () => tools });
  ctx.provide('approval', { overrideOf: () => 'ask', setOverride: () => {} });
  ctx.provide('workingDirectory', { get: () => '/tmp' });
  ctx.provide('llm', {
    providerRetryPolicy: () => ({ mode: 'normal', maxRetries: 2, maxDelayMs: 50 }),
    resolveModelInfo: async () => ({
      context: { contextWindow: 128_000 },
      reasoning: { efforts: [{ id: 'low' }], defaultEffort: 'low' },
      inputModalities: ['text', 'image'],
    }),
  });
  ctx.provide('sessionData', { create: async (sessionId: string, meta: unknown, seed: object) => ({sessionId, meta, ...seed}) } as any);
  ctx.provide('agents', {
    createFromData: async (data: any, start: any) => {
      const { sessionId, seed }: any = {...data, ...start};
      const id = sessionId ?? `rev_${++seqId}`;
      createdIds.push(id);
      const events: any[] = seed ? [...seed] : [];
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
        id,
        session,
        model: { current: () => ({ provider: 'fixture', model: 'fixture', reasoningEffort: 'low' }), select: () => {} },
        cancel: () => {},
        followup: (msg: any) => {
          const turn = events.filter(e => e.type === 'turn/start').length + 1;
          events.push({ seq: events.length, type: 'turn/start', data: { turn } });
          events.push({ seq: events.length, type: 'user/message', data: msg });
        },
        whenIdle: async () => {
          await handler({ attempt: ++attempt, agentId: id, events });
        },
      };
      return { agent, dispose: async () => { disposedIds.push(id); } };
    },
  });
  return { session: new ReviewSession(ctx), createdIds, disposedIds };
}

function pushResult(events: any[], payload: Record<string, unknown>, usage = { inputTokens: 100, outputTokens: 15 }) {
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

describe('Review-session regressions (F1, F3, F5, F6)', () => {
  const makePlan = (parent: any, rows: Record<string, unknown>[], extra: Record<string, unknown> = {}) => ({
    purpose: 'tool' as const,
    parent,
    config: { agentId: 'a1', provider: 'fixture', model: 'fixture' } as any,
    reviewer: { provider: 'fixture', model: 'fixture' },
    system: () => 'SYS',
    evidence: async () => rows,
    retained: () => ({ units: [], incomplete: false }),
    action: { tool: 'bash', arguments: { command: 'pnpm test' } },
    resampleDenial: (d: { behavior: string }) => d.behavior === 'deny',
    parse: parseCodexDecision,
    ...extra,
  });

  it('F1: committed secondReviewer stays live on trunk for next Delta and is cleanly disposed by release()', async () => {
    const h = createTrackedSessionHarness(({ attempt, events }) => {
      if (attempt === 1) pushResult(events, { outcome: 'allow', rationale: 'ok' });
      else if (attempt === 2) pushResult(events, { outcome: 'deny', risk_level: 'medium', rationale: 'spurious' });
      else pushResult(events, { outcome: 'allow', risk_level: 'low', rationale: 'safe on resample' });
    });
    const parent = fakeCodexAgent(createDirtyCodexSession({ noiseCount: 1, toolBurstCount: 1 }), 'p_f1');
    const r1 = [{ user: '请跑测试', origin: { kind: 'human' } }];
    const r2 = [...r1, { tool: 'read', outcome: 'ok', tool_result: 'a' }];
    const r3 = [...r2, { tool: 'read', outcome: 'ok', tool_result: 'b' }];

    expect((await h.session.run(makePlan(parent, r1))).kind).toBe('decision');
    const second = await h.session.run(makePlan(parent, r2));
    expect(second.kind).toBe('decision');
    if (second.kind === 'decision') {
      expect(second.value.behavior).toBe('allow');
      expect(second.metadata?.resampled).toBe(true);
    }
    // Review 3 MUST reuse the committed secondReviewer without creating a 3rd handle.
    const third = await h.session.run(makePlan(parent, r3));
    expect(third.kind).toBe('decision');
    expect(h.createdIds).toHaveLength(2);
    await h.session.release(parent.id);
    expect(new Set(h.disposedIds)).toEqual(new Set(h.createdIds));
  });

  it('F3: overflow during resample attempt falls back conservatively to firstDenial instead of unavailable', async () => {
    const h = createTrackedSessionHarness(({ attempt, events }) => {
      if (attempt === 1) {
        pushResult(events, { outcome: 'deny', risk_level: 'high', rationale: 'blocks dangerous op' });
      } else {
        const turn = events.findLast(e => e.type === 'turn/start')?.data.turn ?? 1;
        events.push({ seq: events.length, type: 'turn/end', data: { turn, reason: { kind: 'error', error: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'too big' } } } });
      }
    });
    const parent = fakeCodexAgent(createDirtyCodexSession({ noiseCount: 1, toolBurstCount: 1 }), 'p_f3');
    const res = await h.session.run(makePlan(parent, [{ user: 'hi', origin: { kind: 'human' } }]));
    expect(res.kind).toBe('decision');
    if (res.kind !== 'decision') return;
    expect(res.value.behavior).toBe('deny');
    expect(res.value.reason).toBe('blocks dangerous op');
    expect(res.metadata?.resampled).toBe(true);
    await h.session.release(parent.id);
  });

  it('F6: zero-rationale shortcut allow cannot overturn a high/critical first denial, while reasoned allow can', async () => {
    const acceptResampledDecision = (first: any, second: any) =>
      !(['high', 'critical'].includes(first.risk ?? '') && second.behavior === 'allow' && second.reason === DEFAULT_CODEX_ALLOW_REASON);

    const h = createTrackedSessionHarness(({ attempt, events }) => {
      if (attempt === 1) pushResult(events, { outcome: 'deny', risk_level: 'high', rationale: 'exfiltrates secret' }, { inputTokens: 200, outputTokens: 20 });
      else if (attempt === 2) pushResult(events, { outcome: 'allow' }, { inputTokens: 200, outputTokens: 5 });
      else if (attempt === 3) pushResult(events, { outcome: 'deny', risk_level: 'high', rationale: 'initial concern' }, { inputTokens: 200, outputTokens: 20 });
      else pushResult(events, { outcome: 'allow', risk_level: 'low', rationale: 'explicit owner approval in [1]' }, { inputTokens: 200, outputTokens: 15 });
    });
    const parent = fakeCodexAgent(createDirtyCodexSession({ noiseCount: 1, toolBurstCount: 1 }), 'p_f6');
    const blocked = await h.session.run(makePlan(parent, [{ user: 'hi', origin: { kind: 'human' } }], { acceptResampledDecision }));
    expect(blocked.kind).toBe('decision');
    if (blocked.kind === 'decision') {
      expect(blocked.value.behavior).toBe('deny');
      expect(blocked.value.reason).toBe('exfiltrates secret');
      expect(blocked.metadata?.resampled).toBe(true);
      expect((blocked.usage as any)?.uncachedInputTokens).toBe(400);
      expect((blocked.usage as any)?.outputTokens).toBe(25);
      expect((blocked.usage as any)?.totalTokens).toBe(425);
    }

    const allowed = await h.session.run(makePlan(parent, [{ user: 'hi', origin: { kind: 'human' } }], { acceptResampledDecision }));
    expect(allowed.kind).toBe('decision');
    if (allowed.kind === 'decision') {
      expect(allowed.value.behavior).toBe('allow');
      expect(allowed.value.reason).toBe('explicit owner approval in [1]');
    }
    await h.session.release(parent.id);
  });
});
