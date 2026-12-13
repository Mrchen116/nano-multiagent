import { describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration, RelayInput } from '@nano/product-contracts';
import { agentSessionStores, createGlobalAgent, testAgent } from './global-agent-fixture.js';
import type { ProductCall } from '../src/global-agent.js';

function makeInput(overrides: Partial<RelayInput> & { message?: Partial<RelayInput['message']> } = {}): RelayInput {
  const { message, metadata, ...rest } = overrides;
  const threadRoot = (metadata as any)?.thread_root_message_id ?? (message as any)?.thread_root_message_id ?? 'root-1';
  return {
    agent_id: 'a',
    conversation_id: 'conv-dm',
    relay_task_id: `relay-${message?.id ?? 'm1'}`,
    idempotency_key: `key-${message?.id ?? 'm1'}`,
    metadata: { conversation_type: 'direct', channel: 'web', thread_root_message_id: threadRoot, ...(metadata ?? {}) },
    message: {
      id: 'm1',
      conversation_id: 'conv-dm',
      conversation_type: 'direct',
      sender_type: 'user',
      sender_user_id: 'owner',
      sender: { id: 'owner', type: 'user', display_name: 'Owner' },
      content: 'hello thread',
      created_at: '2026-12-09T01:00:00Z',
      thread_root_message_id: threadRoot,
      attachments: [],
      ...(message ?? {}),
    } as any,
    ...rest,
  };
}

function callOf(method: ProductCall['method'], args: Record<string, unknown>, sessionId = 'main'): ProductCall {
  return {
    method,
    args,
    operationId: `op:${method}:${Math.random().toString(36).slice(2, 8)}`,
    callId: `call:${Math.random().toString(36).slice(2, 8)}`,
    sessionId,
    rootSessionId: 'main',
    agentId: 'a',
    ownerId: 'owner',
  };
}

describe('GlobalAgent thread delegation lifecycle, evidence, and PA replay', () => {
  it('handles thread /stop, stop-words, abnormal termination, cold restart, and revocation cleanup cleanly', async () => {
    const { store, inbox } = agentSessionStores();
    let onNotif: ((method: string, params: any) => void) | undefined;
    const stopCalls: Array<Record<string, unknown>> = [];
    const published: Array<Record<string, unknown>> = [];
    const submitted: Array<Record<string, unknown>> = [];

    const product = createGlobalAgent({
      agents: [testAgent('global')],
      store,
      inbox,
      runtime: {
        onNotification: (fn) => { onNotif = fn; return () => {}; },
        request: async (method, args: any) => {
          if (method === 'worker.thread.deliver') return { delivered: true, state: 'running' };
          if (method === 'worker.thread.stop') { stopCalls.push(args); return { stopped: true, state: 'interrupted' }; }
          if (method === 'worker.thread.release') return { released: true };
          if (method === 'session.submit') { submitted.push(args); return { accepted: true, durable: true, acceptedSeq: submitted.length }; }
          if (method === 'session.work.children') return { children: [] };
          return { events: [], durable: true, status: 'idle' };
        },
      },
      relay: {
        request: async (type, payload: any) => {
          if (type === 'conversation.query') {
            if (payload.action === 'info') {
              return {
                type: 'conversation.query.result',
                payload: { ok: true, result: { id: 'conv-dm', name: 'DM', type: 'direct', channel: 'web', members: [{ type: 'user', user_id: 'owner' }, { type: 'agent', user_id: 'a' }] } },
              };
            }
            if (payload.action === 'describe') {
              return {
                type: 'conversation.query.result',
                payload: { ok: true, result: { conversations: (payload.targets ?? []).map((target: string) => ({ target, name: 'DM' })) } },
              };
            }
            return { type: 'conversation.query.result', payload: { ok: true, result: { ok: true } } };
          }
          if (type === 'agent.message') {
            published.push(payload);
            return { type: 'ack', payload: { message_id: `ack-${published.length}` } };
          }
          return { type: 'ack', payload: {} };
        },
      },
    });

    try {
      // 1. Thread /stop stops ONLY that worker, sends short host ack, replays unanswered business msg without /stop.
      await product.call(callOf('thread_delegation.bind', { worker_id: 'w-stop', label: 'L1', runtime: 'dsh', thread_target: 'conv-dm:r1' }));
      await product.receive(makeInput({ metadata: { thread_root_message_id: 'r1' }, message: { id: 'm-biz-1', content: 'please check auth' } }));
      await product.receive(makeInput({ metadata: { thread_root_message_id: 'r1' }, message: { id: 'm-cmd-stop', content: '/stop' } }));
      expect(stopCalls.at(-1)).toMatchObject({ workerId: 'w-stop', reason: 'stop_command' });
      expect(published.some(p => String(p.text) === '已停止当前操作。')).toBe(true);
      expect(store.threadDelegations.activeByTarget('a', 'conv-dm:r1')).toBeUndefined();
      const page1 = inbox.read('a', 'main', 'r-1', { target: 'conv-dm:r1' });
      expect(page1.messages.map((m: any) => m.id)).toEqual(['m-biz-1']);

      // 2. Explicit stop word replays both unanswered message and stop word itself.
      await product.call(callOf('thread_delegation.bind', { worker_id: 'w-word', label: 'L2', runtime: 'dsh', thread_target: 'conv-dm:r2' }));
      await product.receive(makeInput({ metadata: { thread_root_message_id: 'r2' }, message: { id: 'm-biz-2', content: 'analyze logs' } }));
      await product.receive(makeInput({ metadata: { thread_root_message_id: 'r2' }, message: { id: 'm-stop-word', content: '停下，先别做了' } }));
      expect(stopCalls.at(-1)).toMatchObject({ workerId: 'w-word', reason: 'stop_word' });
      const page2 = inbox.read('a', 'main', 'r-2', { target: 'conv-dm:r2' });
      expect(page2.messages.map((m: any) => m.id)).toEqual(['m-biz-2', 'm-stop-word']);

      // 3. Abnormal termination notification releases and replays in order.
      await product.call(callOf('thread_delegation.bind', { worker_id: 'w-crash', label: 'L3', runtime: 'dsh', thread_target: 'conv-dm:r3' }));
      await product.receive(makeInput({ metadata: { thread_root_message_id: 'r3' }, message: { id: 'm-biz-3', content: 'keep going' } }));
      onNotif?.('worker.thread.terminated', {
        agentId: 'a', sessionId: 'main', workerId: 'w-crash', threadTarget: 'conv-dm:r3', state: 'failed', reason: 'oom',
      });
      await vi.waitFor(() => {
        expect(store.threadDelegations.activeByWorker('a', 'w-crash')).toBeUndefined();
      });
      const page3 = inbox.read('a', 'main', 'r-3', { target: 'conv-dm:r3' });
      expect(page3.messages.map((m: any) => m.id)).toEqual(['m-biz-3']);

      // 4. Cold restart (runtimeUnavailable -> recover) releases active delegations and replays unanswered messages in order.
      await product.call(callOf('thread_delegation.bind', { worker_id: 'w-cold', label: 'L4-cold', runtime: 'dsh', thread_target: 'conv-dm:r-cold' }));
      await product.receive(makeInput({ metadata: { thread_root_message_id: 'r-cold' }, message: { id: 'm-cold-1', content: 'before restart 1' } }));
      await product.receive(makeInput({ metadata: { thread_root_message_id: 'r-cold' }, message: { id: 'm-cold-2', content: 'before restart 2' } }));
      product.runtimeUnavailable(['a']);
      await product.recover();
      expect(store.threadDelegations.activeByWorker('a', 'w-cold')).toBeUndefined();
      const pageCold = inbox.read('a', 'main', 'r-cold-read', { target: 'conv-dm:r-cold' });
      expect(pageCold.messages.map((m: any) => m.id)).toEqual(['m-cold-1', 'm-cold-2']);

      // 5. Revoking a conversation drops active delegation without leaking revoked messages to main Inbox.
      await product.call(callOf('thread_delegation.bind', { worker_id: 'w-rev', label: 'L4', runtime: 'dsh', thread_target: 'conv-dm:r4' }));
      await product.receive(makeInput({ metadata: { thread_root_message_id: 'r4' }, message: { id: 'm-rev-1', content: 'secret' } }));
      await product.revokeConversations('a', ['conv-dm']);
      expect(store.threadDelegations.activeByWorker('a', 'w-rev')).toBeUndefined();
      expect(inbox.hasUnreadTarget('a', 'conv-dm:r4')).toBe(false);
    } finally {
      await product.stop();
      inbox.close();
      store.close();
    }
  });

  it('parses real conversation.query(action=read) shape chronologically in worker.thread.reply.evidence and preserves PA replay owner provenance', async () => {
    const { store, inbox } = agentSessionStores();
    const paConfig: AgentConfiguration = {
      ...testAgent('global'),
      personal: { ownerId: 'owner', ownerName: 'Owner', conversationId: 'conv-owner-dm', sources: { revision: 1, excludedConversationIds: [] } } as any,
    };
    const stopCalls: Array<Record<string, unknown>> = [];
    const product = createGlobalAgent({
      agents: [paConfig],
      store,
      inbox,
      runtime: {
        request: async (method, args: any) => {
          if (method === 'worker.thread.deliver') return { delivered: true, state: 'running' };
          if (method === 'worker.thread.stop') { stopCalls.push(args); return { stopped: true, state: 'interrupted' }; }
          if (method === 'session.submit') return { accepted: true, durable: true, acceptedSeq: 1 };
          return { events: [], durable: true, status: 'idle', children: [] };
        },
      },
      relay: {
        request: async (type, payload: any) => {
          if (type === 'conversation.query') {
            if (payload.action === 'info') {
              return {
                type: 'conversation.query.result',
                payload: {
                  ok: true,
                  result: {
                    id: 'conv-owner-dm',
                    name: 'Owner DM',
                    type: 'direct',
                    channel: 'web',
                    members: [{ type: 'user', user_id: 'owner' }, { type: 'agent', user_id: 'a' }],
                  },
                },
              };
            }
            if (payload.action === 'read') {
              return {
                type: 'conversation.query.result',
                payload: {
                  ok: true,
                  result: {
                    thread_root: {
                      message_id: 'root-ev',
                      sender: { id: 'owner', name: 'Test User', kind: 'user', is_owner: true },
                      source_time: '2026-12-09T06:00:00Z',
                      content: [{ type: 'text', text: 'Root topic from owner' }],
                    },
                    messages: [
                      {
                        message_id: 'm-reply-2',
                        sender: { id: 'u_alice', name: 'Alice', kind: 'user' },
                        source_time: '2026-12-09T06:02:00Z',
                        content: [{ type: 'text', text: 'Second reply' }],
                      },
                      {
                        message_id: 'm-reply-1',
                        sender: { id: 'agent:a', name: 'PA', kind: 'agent', represents:{id:'u_chen',name:'Chen'} },
                        source_time: '2026-12-09T06:01:00Z',
                        content: [{ type: 'text', text: 'First agent reply' }],
                      },
                    ],
                  },
                },
              };
            }
            if (payload.action === 'describe') {
              return {
                type: 'conversation.query.result',
                payload: { ok: true, result: { conversations: (payload.targets ?? []).map((target: string) => ({ target, name: 'Owner DM' })) } },
              };
            }
            return { type: 'conversation.query.result', payload: { ok: true, result: { ok: true } } };
          }
          return { type: 'ack', payload: { message_id: 'ack-1' } };
        },
      },
    });
    try {
      await product.call(callOf('thread_delegation.bind', {
        worker_id: 'w-ev', label: 'Evidence & PA replay', runtime: 'dsh', thread_target: 'conv-owner-dm:root-ev',
      }));

      const ev = await product.call(callOf('worker.thread.reply.evidence', { worker_id: 'w-ev' }, 'w-ev')) as any;
      expect(ev.recent_messages).toEqual([
        { id: 'root-ev', sender_type: 'user', sender_name: 'Test User', sender_id: 'owner', is_owner: true, time: '2026-12-09T06:00:00Z', text: 'Root topic from owner' },
        { id: 'm-reply-1', sender_type: 'agent', sender_name: 'PA', sender_id: 'agent:a', represents:{id:'u_chen',name:'Chen'}, time: '2026-12-09T06:01:00Z', text: 'First agent reply' },
        { id: 'm-reply-2', sender_type: 'user', sender_name: 'Alice', sender_id: 'u_alice', is_owner: false, time: '2026-12-09T06:02:00Z', text: 'Second reply' },
      ]);

      await product.receive(makeInput({
        conversation_id: 'conv-owner-dm',
        metadata: { conversation_type: 'direct', channel: 'web', thread_root_message_id: 'root-ev' },
        message: { id: 'm-pa-stop', conversation_id: 'conv-owner-dm', content: '停下，帮我发给团队' },
      }));
      expect(stopCalls.at(-1)).toMatchObject({ workerId: 'w-ev', reason: 'stop_word' });
      const checked = inbox.check('a', true);
      expect(checked.sources).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ target: 'conv-owner-dm:root-ev', delivery: 'participant' }),
        ]),
      );
      const readPage = inbox.read('a', 'main', 'r-pa-replay', { target: 'conv-owner-dm:root-ev' }) as any;
      expect(readPage.delivery).toBe('participant');
      expect(readPage.messages).toHaveLength(1);
      expect(readPage.messages[0].sender).toMatchObject({ is_owner: true });
    } finally {
      await product.stop();
      inbox.close();
      store.close();
    }
  });

  it('ignores stop phrases explicitly mentioning another agent in a multi-agent group thread and uses unified /stop text', async () => {
    const { store, inbox } = agentSessionStores();
    const stopCalls: Array<Record<string, unknown>> = [];
    const deliverCalls: Array<Record<string, unknown>> = [];
    const publishedTexts: string[] = [];
    const product = createGlobalAgent({
      store,
      inbox,
      agents: [{ ...testAgent('global'), collaborationScope: 'team' }],
      runtime: {
        request: async (method, payload) => {
          if (method === 'session.ensure') return { sessionId: 'main' };
          if (method === 'worker.thread.stop') { stopCalls.push(payload); return { stopped: true, state: 'interrupted' }; }
          if (method === 'worker.thread.deliver') { deliverCalls.push(payload); return { delivered: true, state: 'running' }; }
          return { events: [], durable: true, status: 'idle', accepted: true, acceptedSeq: 1 };
        },
        notify: () => {},
      },
      relay: {
        request: async (type, payload) => {
          if (type === 'conversation.query') {
            if (payload.action === 'info') {
              return { type: 'conversation.query.result', payload: { ok: true, result: { id: 'grp-1', name: 'Team', type: 'group', channel: 'web' } } };
            }
            if (payload.action === 'describe') {
              return { type: 'conversation.query.result', payload: { ok: true, result: { conversations: ((payload.targets as string[]) ?? []).map(target => ({ target, name: 'Team' })) } } };
            }
            return { type: 'conversation.query.result', payload: { ok: true, result: { ok: true } } };
          }
          if (type === 'agent.message' && typeof payload.text === 'string') publishedTexts.push(payload.text);
          return { type: 'ack', payload: { message_id: 'ack-1' } };
        },
      },
    });
    const participants = [
      { type: 'user' as const, id: 'u-1', user_id: 'u-1', display_name: 'Owner' },
      { type: 'agent' as const, id: 'a', user_id: 'ua', display_name: 'Agent A' },
      { type: 'agent' as const, id: 'b', user_id: 'ub', display_name: 'Agent B' },
    ];
    try {
      await product.call(callOf('thread_delegation.bind', {
        worker_id: 'w-grp', label: 'Group task', runtime: 'dsh', thread_target: 'grp-1:root-g',
      }));
      // @AgentB 停下 and @AgentB /stop must NOT stop Agent A's worker
      await product.receive(makeInput({
        conversation_id: 'grp-1',
        participants,
        metadata: { conversation_type: 'group', channel: 'web', thread_root_message_id: 'root-g', explicit_mentioned_agent_ids: ['b'] },
        message: { id: 'm-stop-b', conversation_id: 'grp-1', content: '<mention type="user" target_id="ub"/> 停下' },
      }));
      await product.receive(makeInput({
        conversation_id: 'grp-1',
        participants,
        metadata: { conversation_type: 'group', channel: 'web', thread_root_message_id: 'root-g', explicit_mentioned_agent_ids: ['b'] },
        message: { id: 'm-cmd-b', conversation_id: 'grp-1', content: '<mention type="user" target_id="ub"/> /stop' },
      }));
      expect(stopCalls).toHaveLength(0);
      expect(deliverCalls).toHaveLength(2);
      expect(store.threadDelegations.activeByTarget('a', 'grp-1:root-g')?.workerId).toBe('w-grp');

      // @AgentA /stop stops Agent A's worker with unified non-leaking confirmation text
      await product.receive(makeInput({
        conversation_id: 'grp-1',
        participants,
        metadata: { conversation_type: 'group', channel: 'web', thread_root_message_id: 'root-g', explicit_mentioned_agent_ids: ['a'] },
        message: { id: 'm-cmd-a', conversation_id: 'grp-1', content: '<mention type="user" target_id="ua"/> /stop' },
      }));
      expect(stopCalls).toEqual([expect.objectContaining({ workerId: 'w-grp', reason: 'stop_command' })]);
      expect(publishedTexts).toContain('已停止当前操作。');
      expect(publishedTexts.join('\n')).not.toContain('主助手');
    } finally {
      await product.stop();
      inbox.close();
      store.close();
    }
  });
});
