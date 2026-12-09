import { describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration, RelayInput } from '@nano/product-contracts';
import { agentSessionStores, createGlobalAgent, testAgent } from './global-agent-fixture.js';
import type { ProductCall } from '../src/global-agent.js';
import { THREAD_FALLBACK_TIMEOUT_MS } from '../src/thread-delegations.js';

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

describe('GlobalAgent thread delegation routing, guardrails, and lifecycle', () => {
  it('binds a web thread, routes messages with interaction/quote/attachment context, enforces write lock, and supports fallback slot', async () => {
    const { store, inbox } = agentSessionStores();
    let now = 1_700_000_000_000;
    const delivered: Array<Record<string, unknown>> = [];
    const submitted: Array<Record<string, unknown>> = [];
    const published: Array<Record<string, unknown>> = [];

    const product = createGlobalAgent({
      agents: [testAgent('global')],
      store,
      inbox,
      clockNow: () => now,
      image: async () => 'aW1hZ2U=',
      downloadAttachment: async ({ attachmentId }) => ({
        local_path: `/tmp/${attachmentId}.png`,
        file_name: 'shot.png',
        content_type: 'image/png',
        byte_size: 42,
        sha256: 'deadbeef',
      }),
      runtime: {
        request: async (method, args: any) => {
          if (method === 'worker.thread.deliver') {
            delivered.push(args);
            return { delivered: true, state: 'running' };
          }
          if (method === 'session.submit') {
            submitted.push(args);
            return { accepted: true, durable: true, acceptedSeq: submitted.length };
          }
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
                payload: {
                  ok: true,
                  result: {
                    id: 'conv-dm',
                    name: 'Owner DM',
                    type: 'direct',
                    channel: 'web',
                    members: [
                      { type: 'user', user_id: 'owner' },
                      { type: 'agent', user_id: 'agent-acct' },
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
            return { type: 'conversation.query.result', payload: { ok: true, result: { messages: [] } } };
          }
          if (type === 'agent.message') {
            published.push(payload);
            return { type: 'ack', payload: { message_id: `sent-${published.length}` } };
          }
          return { type: 'ack', payload: {} };
        },
      },
    });
    try {
      // Main timeline rejected.
      const mainReject = await product.call(callOf('thread_delegation.bind', {
        worker_id: 'w-1', label: 'Bad', runtime: 'dsh', thread_target: 'conv-dm',
      }));
      expect(mainReject).toMatchObject({ ok: false, code: 'main_timeline_not_delegable' });

      // Valid web thread bind succeeds.
      const bindRes = await product.call(callOf('thread_delegation.bind', {
        worker_id: 'w-1', label: 'Design', runtime: 'dsh', thread_target: 'conv-dm:root-1',
      }));
      expect(bindRes).toMatchObject({ ok: true, worker_id: 'w-1' });

      // Write lock blocks concurrent root send_message to the delegated thread.
      const locked = await product.call(callOf('send_message', { target: 'conv-dm:root-1', text: 'duplicate' }));
      expect(locked).toMatchObject({ status: 'thread_delegated', worker_id: 'w-1' });
      expect(published).toHaveLength(0);

      // Incoming human thread message with OpenUI interaction_reply, quote, and image routes straight to worker.
      await product.receive(makeInput({
        message: {
          id: 'm-user-1',
          content: 'pick option B',
          interaction_reply: { action_label: 'Confirm', card_title: 'Plan', data: { choice: 'B' } } as any,
          reply_to: { message_id: 'root-1', sender: { name: 'Owner', type: 'user' }, content: 'original root', attachments: [] } as any,
          attachments: [{ url: '/im/v1/conversations/conv-dm/attachments/att1', content_type: 'image/png', file_name: 'shot.png' }],
        },
      }));
      expect(delivered).toHaveLength(1);
      expect(String(delivered[0]!.text)).toContain('Confirm');
      expect(String(delivered[0]!.text)).toContain('original root');
      expect(String(delivered[0]!.text)).toContain('/tmp/');
      expect(delivered[0]!.images).toHaveLength(1);
      // Root inbox was NOT polluted (only relay_receipt accepted).
      expect(inbox.hasUnreadTarget('a', 'conv-dm:root-1')).toBe(false);
      expect(submitted).toHaveLength(0);

      // Advance logical clock by 120s -> triggers 1-shot fallback to main Agent + fallback_notice to worker.
      now += THREAD_FALLBACK_TIMEOUT_MS;
      await product.tickBackground();
      expect(inbox.hasUnreadTarget('a', 'conv-dm:root-1')).toBe(true);
      expect(delivered).toHaveLength(2);
      expect(delivered[1]!.mode).toBe('fallback_notice');

      // Main Agent can now use its 1-shot fallback reply slot once; second send is blocked again.
      const fallbackSent = await product.call(callOf('send_message', { target: 'conv-dm:root-1', text: 'Checking in' }));
      expect(fallbackSent).toMatchObject({ status: 'sent' });
      const secondBlocked = await product.call(callOf('send_message', { target: 'conv-dm:root-1', text: 'Another' }));
      expect(secondBlocked).toMatchObject({ status: 'thread_delegated', worker_id: 'w-1' });

      // Worker reply settles pending messages and publishes to IM using the IM gateway `|tool_call:` from_session_id format.
      const replyRes = await product.call(callOf('worker.thread.reply', { worker_id: 'w-1', text: 'Here is the plan' }, 'w-1'));
      expect(replyRes).toMatchObject({ status: 'sent' });
      expect(String(published.at(-1)?.from_session_id)).toMatch(/^a\|tool_call:worker_thread:w-1:/);

      // DSH subagent identity spoof rejected.
      await expect(product.call(callOf('worker.thread.reply', { worker_id: 'w-other', text: 'spoof' }, 'w-1')))
        .rejects.toThrow(/worker identity mismatch/i);
    } finally {
      await product.stop();
      inbox.close();
      store.close();
    }
  });

  it('rejects PA non-owner/group threads and unread threads, and isolates PA pa_observation dual-path dedupe', async () => {
    const { store, inbox } = agentSessionStores();
    const paConfig: AgentConfiguration = {
      ...testAgent('global'),
      personal: { ownerId: 'owner', ownerName: 'Owner', conversationId: 'conv-owner-dm', sources: { revision: 1, excludedConversationIds: [] } } as any,
    };
    const delivered: Array<Record<string, unknown>> = [];
    const infoByTarget: Record<string, Record<string, unknown>> = {
      'conv-group': {
        id: 'conv-group', name: 'Team Group', type: 'group', channel: 'web',
        members: [{ type: 'user', user_id: 'owner' }, { type: 'user', user_id: 'alice' }, { type: 'agent', user_id: 'pa' }],
      },
      'conv-owner-dm': {
        id: 'conv-owner-dm', name: 'Owner DM', type: 'direct', channel: 'web',
        members: [{ type: 'user', user_id: 'owner' }, { type: 'agent', user_id: 'pa' }],
      },
    };
    const product = createGlobalAgent({
      agents: [paConfig],
      store,
      inbox,
      runtime: {
        request: async (method, args: any) => {
          if (method === 'worker.thread.deliver') { delivered.push(args); return { delivered: true, state: 'running' }; }
          return { events: [], durable: true, status: 'idle', children: [] };
        },
      },
      relay: {
        request: async (type, payload: any) => {
          if (type === 'conversation.query') {
            if (payload.action === 'info') {
              return { type: 'conversation.query.result', payload: { ok: true, result: infoByTarget[payload.target] } };
            }
            return { type: 'conversation.query.result', payload: { ok: true, result: { ok: true } } };
          }
          return { type: 'ack', payload: {} };
        },
      },
    });
    try {
      // PA external group thread rejected.
      const groupReject = await product.call(callOf('thread_delegation.bind', {
        worker_id: 'w-pa-1', label: 'Group', runtime: 'dsh', thread_target: 'conv-group:root-1',
      }));
      expect(groupReject).toMatchObject({ ok: false, code: 'pa_thread_delegation_owner_dm_only' });

      // Unread messages in target thread reject bind (control=false => unread).
      inbox.acceptRelay(makeInput({ conversation_id: 'conv-owner-dm', metadata: { thread_root_message_id: 'root-unread' }, message: { id: 'unread-1', conversation_id: 'conv-owner-dm' } }), false);
      const unreadReject = await product.call(callOf('thread_delegation.bind', {
        worker_id: 'w-pa-2', label: 'Unread', runtime: 'dsh', thread_target: 'conv-owner-dm:root-unread',
      }));
      expect(unreadReject).toMatchObject({ ok: false, code: 'thread_has_unread' });

      // Owner 1:1 DM thread succeeds and blocks PA send_message via unified front-door lock.
      const okBind = await product.call(callOf('thread_delegation.bind', {
        worker_id: 'w-pa-3', label: 'Owner task', runtime: 'dsh', thread_target: 'conv-owner-dm:root-clean',
      }));
      expect(okBind).toMatchObject({ ok: true });
      const paLocked = await product.call(callOf('send_message', { target: 'conv-owner-dm:root-clean', text: 'conflict' }));
      expect(paLocked).toMatchObject({ status: 'thread_delegated', worker_id: 'w-pa-3' });

      // Dual-path PA observation for same messageId does not leak into main Inbox.
      const obsInput = makeInput({
        conversation_id: 'conv-owner-dm',
        metadata: { conversation_type: 'direct', channel: 'web', pa_observation: true, thread_root_message_id: 'root-clean' },
        message: { id: 'm-obs-1', conversation_id: 'conv-owner-dm', content: 'owner msg' },
      });
      await product.receive(obsInput);
      expect(delivered).toHaveLength(1);
      expect(inbox.hasUnreadTarget('a', 'conv-owner-dm:root-clean')).toBe(false);
    } finally {
      await product.stop();
      inbox.close();
      store.close();
    }
  });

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
      expect(published.some(p => String(p.text).includes('已停止该话题'))).toBe(true);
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
              // Exact IM conversation.query(action="read") newest-first block-array format.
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
                        sender: { id: 'agent:a', name: 'PA', kind: 'agent' },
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

      // 1. worker.thread.reply.evidence normalizes real IM read response chronologically with authentic sender_type/is_owner/text.
      const ev = await product.call(callOf('worker.thread.reply.evidence', { worker_id: 'w-ev' }, 'w-ev')) as any;
      expect(ev.recent_messages).toEqual([
        {
          id: 'root-ev',
          sender_type: 'user',
          sender_name: 'Test User',
          sender_id: 'owner',
          is_owner: true,
          time: '2026-12-09T06:00:00Z',
          text: 'Root topic from owner',
        },
        {
          id: 'm-reply-1',
          sender_type: 'agent',
          sender_name: 'PA',
          sender_id: 'agent:a',
          time: '2026-12-09T06:01:00Z',
          text: 'First agent reply',
        },
        {
          id: 'm-reply-2',
          sender_type: 'user',
          sender_name: 'Alice',
          sender_id: 'u_alice',
          is_owner: false,
          time: '2026-12-09T06:02:00Z',
          text: 'Second reply',
        },
      ]);

      // 2. PA replay via explicit stop-word preserves personal_delivery='participant' and sender.is_owner=true in inbox.check & inbox.read.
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
});
