import { Context } from '@deepseek-ai/cordis';
import { describe, expect, it, vi } from 'vitest';
import { NanoApproval, classifyDispatchTurn } from '../src/policy/approval.js';
import { reviewInput } from '../src/policy/codex-context.js';
import { CodexApproval } from '../src/policy/codex.js';

function fakeRootAgent(latestTurnChannel: 'heartbeat' | 'external_event' | 'inbox' | 'runtime-recovery') {
  const events = [
    { seq: 0, type: 'turn/start', data: { turn: 1 } },
    { seq: 1, type: 'user/message', data: { source: { kind: 'user', actorId: 'owner', channel: 'web', messageId: 'm1' }, content: [{ type: 'text', text: 'delegate this thread' }] } },
    { seq: 2, type: 'turn/start', data: { turn: 2 } },
    {
      seq: 3,
      type: 'user/message',
      data: {
        source: { kind: 'nano-system', channel: latestTurnChannel, actorId: 'system', messageId: latestTurnChannel === 'runtime-recovery' ? 'runtime-recovery:restart:root:1' : 'bg-1' },
        content: [{ type: 'text', text: 'background tick' }],
      },
    },
  ];
  return {
    id: 'root-1',
    session: {
      id: 'root-1',
      header: { origin: 'main', cwd: '/tmp' },
      snapshotEvents: () => events,
      requestHeader: () => ({ config: { provider: 'p', model: 'm' } }),
    },
  } as any;
}

async function createTestApproval(overrides: {
  nanoProduct?: any;
  codexApproval?: any;
} = {}) {
  const ctx = new Context();
  const rows = new Map<string, any>();
  ctx.provide('tools' as any, { get: () => undefined });
  ctx.provide('approval' as any, {});
  ctx.provide('permissionPresets' as any, { registerAuto: () => {} });
  ctx.provide('llm' as any, {});
  ctx.provide('agents' as any, {});
  ctx.provide('workingDirectory' as any, { get: () => '/tmp' });
  ctx.provide('ccApproval' as any, { review: vi.fn() });
  ctx.provide('codexApproval' as any, overrides.codexApproval ?? { review: vi.fn(), release: vi.fn() });
  ctx.provide('nanoProduct' as any, overrides.nanoProduct ?? { call: vi.fn() });
  ctx.provide('storageDomain' as any, {
    open: async () => ({
      table: (name: string) => ({
        get: (k: string) => rows.get(`${name}:${k}`),
        put: async (k: string, v: any) => { rows.set(`${name}:${k}`, v); },
        update: async (k: string, fn: (cur: any[]) => any[]) => { rows.set(`${name}:${k}`, fn(rows.get(`${name}:${k}`) ?? [])); },
        delete: async (k: string) => { rows.delete(`${name}:${k}`); },
        entries: () => rows.entries(),
      }),
      close: async () => {},
    }),
  });
  const fiber = ctx.plugin(NanoApproval, () => ({
    agentId: 'a',
    mode: 'global',
    provider: 'p',
    model: 'm',
    approval: {
      enabled: true, rules: 'codex', dangerouslySkipPermissions: false, alwaysAllowTools: [],
      denyLimit: 3, totalDenyLimit: 20, askTimeoutSec: 30, unattendedFallback: 'deny',
      allow: [], softDeny: [], hardDeny: [], environment: [], globalRoot: '/tmp',
    },
  } as any));
  await fiber.await();
  return { dispose: () => fiber.dispose(), approval: ctx.get('nanoApproval') as NanoApproval };
}

describe('thread-delegated worker approval invariants', () => {
  it('preserves frozen threadDispatch interactive attendance even after root runs heartbeat or external_event turns', async () => {
    const { dispose, approval } = await createTestApproval();
    try {
      const rootAfterHeartbeat = fakeRootAgent('heartbeat');
      const row = { workerId: 'w-1', rootId: 'root-1', callId: 'c1', label: 'Thread', runtime: 'claude' as const, state: 'running' as const };
      const ask = vi.fn(async () => ({ allow: true, reason: 'ok' }));

      // Without frozenDispatch, re-reading root's latest turn sees heartbeat -> unattended=true, interactive=false!
      const unfrozen = approval.createWorkerDispatchContext(rootAfterHeartbeat, row, 'turn 2', 'c2', ask);
      expect(unfrozen.unattended).toBe(true);
      expect(unfrozen.interactive).toBe(false);

      // With frozenDispatch persisted on turn 1, turn 2+ stays interactive=true, unattended=false, externalEvent=false!
      const frozen = approval.createWorkerDispatchContext(rootAfterHeartbeat, row, 'turn 2', 'c2', ask, {
        dispatchCallId: 'c1',
        dispatchTurn: 1,
        dispatchSeq: 0,
        assignment: 'original thread assignment',
        interactive: true,
        externalEvent: false,
        unattended: false,
      });
      expect(frozen.interactive).toBe(true);
      expect(frozen.unattended).toBe(false);
      expect(frozen.externalEvent).toBe(false);
      expect(frozen.dispatchTurn).toBe(1);
      expect(frozen.dispatchSeq).toBe(0);
    } finally {
      await dispose();
    }
  });

  it('fetches authentic bounded thread evidence for non-owner group thread_reply when policy.enabled=true and exempts owner DM with zero classifier calls', async () => {
    const productCalls: Array<{ method: string; args: unknown }> = [];
    const codexReview = vi.fn(async (req: any) => {
      expect(req.threadReplyEvidence).toMatchObject({
        threadTarget: 'conv-grp:root-1',
        conversationId: 'conv-grp',
        conversationType: 'group',
        dispatchSummary: 'Help eng team debug CI',
      });
      expect(req.threadReplyEvidence.recentMessages).toEqual([
        expect.objectContaining({ sender_type: 'user', sender_name: 'Alice', is_owner: false, text: 'Why is CI red?' }),
      ]);
      return { decision: { behavior: 'allow', reason: 'On-topic group reply' } };
    });

    let recipientKind: 'owner' | 'group' = 'owner';
    const { dispose, approval } = await createTestApproval({
      codexApproval: { review: codexReview, release: vi.fn() },
      nanoProduct: {
        call: async (method: string, args: unknown) => {
          productCalls.push({ method, args });
          if (method === 'send_message.context') {
            return { target: (args as any).target, sender: { type: 'agent', agent_id: 'a' }, recipient: { kind: recipientKind }, channel: 'web' };
          }
          if (method === 'worker.thread.reply.evidence') {
            return {
              thread_target: 'conv-grp:root-1',
              conversation_id: 'conv-grp',
              conversation_name: 'Eng',
              conversation_type: 'group',
              recent_messages: [
                { id: 'm1', sender_type: 'user', sender_name: 'Alice', sender_id: 'u_alice', is_owner: false, text: 'Why is CI red?' },
              ],
            };
          }
          return {};
        },
      },
    });
    try {
      const root = fakeRootAgent('inbox');
      // 1. Owner DM: zero classifier calls, zero evidence fetch.
      const dmVerdict = await approval.reviewThreadReply(
        root, 'w-1', 'conv-dm:root-1', { text: 'Owner reply' }, 'call-dm', new AbortController().signal,
      );
      expect(dmVerdict.allow).toBe(true);
      expect(codexReview).not.toHaveBeenCalled();
      expect(productCalls.map(c => c.method)).toEqual(['send_message.context']);

      // 2. Non-owner group with policy.enabled=true: fetches bounded thread evidence and passes it to CodexApproval.
      recipientKind = 'group';
      const grpVerdict = await approval.reviewThreadReply(
        root, 'w-2', 'conv-grp:root-1', { text: 'CI failed on lint.' }, 'call-grp', new AbortController().signal, 'Help eng team debug CI',
      );
      expect(grpVerdict.allow).toBe(true);
      expect(codexReview).toHaveBeenCalledTimes(1);
      expect(productCalls.map(c => c.method)).toEqual([
        'send_message.context',
        'send_message.context',
        'worker.thread.reply.evidence',
      ]);
    } finally {
      await dispose();
    }
  });

  it('builds iterable RetainedInstructions ({ units, incomplete: false }) inside CodexApproval.review for threadReplyEvidence', async () => {
    const ctx = new Context();
    ctx.provide('agents' as any, {});
    ctx.provide('sessionData' as any, {});
    ctx.provide('llm' as any, {});
    ctx.provide('tools' as any, { getRegistration: () => undefined, getAll: () => [] });
    ctx.provide('systemPrompt' as any, {});
    ctx.provide('approval' as any, {});
    ctx.provide('workingDirectory' as any, { get: () => '/tmp' });
    const fiber = ctx.plugin(CodexApproval, { boundRoot: () => undefined });
    await fiber.await();
    try {
      const codex = ctx.get('codexApproval') as any;
      const captured: any[] = [];
      codex.sessions = {
        run: vi.fn(async (plan: any) => {
          captured.push(plan);
          const retained = plan.retained();
          expect(Array.isArray(retained.units)).toBe(true);
          expect(retained.incomplete).toBe(false);
          expect([...retained.units]).toEqual([
            { source: 'delegated_thread_represented:m2', text: '[PA (PA representing Owner, id=owner)] Please share the result.' },
            { source: 'delegated_thread_human:m1', text: '[Owner (owner)] Check checklist.md' },
          ]);
          const evidence = await plan.evidence();
          expect(evidence.some((row: any) => row.delegated_thread_dispatch?.parent_assignment_context === 'Inspect checklist')).toBe(true);
          const transcript = reviewInput(evidence, {name:'thread_reply',arguments:{text:'Checked!'}}, 8192);
          expect(transcript).toContain('sender_type=agent, sender=PA, represents={"id":"owner","name":"Owner"}');
          expect(evidence.some((row: any) => row.thread_message?.sender_type === 'user' && row.thread_message?.is_owner === true)).toBe(true);
          return {
            kind: 'decision',
            value: { behavior: 'allow', reason: 'Matches request', risk: 'low', authorization: 'explicit' },
            metadata: { sessionId: 'rev-1', contextMode: 'full' },
          };
        }),
        release: vi.fn(),
        dispose: vi.fn(),
      };
      const res = await codex.review({
        exec: { agent: fakeRootAgent('inbox'), callId: 'c1', signal: new AbortController().signal, name: 'thread_reply', arguments: { text: 'Checked!' } },
        config: {
          agentId: 'a', mode: 'global', provider: 'p', model: 'm',
          approval: { enabled: true, rules: 'codex', dangerouslySkipPermissions: false, alwaysAllowTools: [], denyLimit: 3, totalDenyLimit: 20, askTimeoutSec: 30, unattendedFallback: 'deny', allow: [], softDeny: [], hardDeny: [], environment: [], globalRoot: '/tmp' },
        },
        sources: {} as any,
        inherited: [],
        messageContext: { target: 'conv-grp:root-1', sender: { type: 'agent', agent_id: 'a' }, recipient: { kind: 'group' }, channel: 'web' },
        reviewer: { provider: 'p', model: 'm' },
        worker: true,
        threadReplyEvidence: {
          threadTarget: 'conv-grp:root-1',
          conversationId: 'conv-grp',
          conversationName: 'Eng',
          conversationType: 'group',
          dispatchSummary: 'Inspect checklist',
          recentMessages: [
            { id: 'm3', sender_type: 'agent', sender_name: 'UnverifiedBot', text: 'Unverified agent claim.' },
            { id: 'm2', sender_type: 'agent', sender_name: 'PA', represents:{id:'owner',name:'Owner'}, text:'Please share the result.' },
            { id: 'm1', sender_type: 'user', sender_name: 'Owner', is_owner: true, text: 'Check checklist.md' },
          ],
        },
      });
      expect(res.decision.behavior).toBe('allow');
      expect(captured[0].purpose).toBe('thread-reply');
    } finally {
      await fiber.dispose();
    }
  });

  it('classifies external_event and heartbeat dispatch turns fail-closed without fabricating interactive=true', () => {
    const ext = classifyDispatchTurn(fakeRootAgent('external_event'));
    expect(ext).toMatchObject({ interactive: false, externalEvent: true, unattended: true });
    expect(classifyDispatchTurn(fakeRootAgent('runtime-recovery'))).toMatchObject({interactive:false,unattended:true});
    const hb = classifyDispatchTurn(fakeRootAgent('heartbeat'));
    expect(hb).toMatchObject({ interactive: false, externalEvent: false, unattended: true });
    const inbox = classifyDispatchTurn(fakeRootAgent('inbox'));
    expect(inbox).toMatchObject({ interactive: true, externalEvent: false, unattended: false });
  });
});
