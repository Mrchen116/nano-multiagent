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

      const restore = { worker_id: 'w-1', label: 'Design', runtime: 'dsh', thread_target: 'conv-dm:root-1', rebind: true };
      const bind = (args = restore) => product.call(callOf('thread_delegation.bind', args));
      expect(await bind()).toMatchObject({ ok: false });
      expect(await bind({ ...restore, worker_id: 'ordinary' })).toMatchObject({ ok: false });
      await product.call(callOf('worker.thread.handback', {
        worker_id: 'w-1', summary: 'First part delivered', worth_remembering: 'none',
      }, 'w-1'));
      expect(await bind({ ...restore, thread_target: 'conv-dm:root-2' })).toMatchObject({ ok: false });
      expect(store.threadDelegations.activeByWorker('a', 'w-1')).toBeUndefined();
      expect(await bind()).toMatchObject({ ok: true, worker_id: 'w-1' });
      await product.call(callOf('thread_delegation.undelegate', { worker_id: 'w-1', reason: 'rebind_failed' }));
      expect(await bind()).toMatchObject({ ok: true });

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

      await product.call(callOf('thread_delegation.undelegate', { worker_id: 'w-1' }));
      expect(await bind()).toMatchObject({ ok: false });
      expect(store.threadDelegations.activeByWorker('a', 'w-1')).toBeUndefined();

      // DSH subagent identity spoof rejected.
      await expect(product.call(callOf('worker.thread.reply', { worker_id: 'w-other', text: 'spoof' }, 'w-1')))
        .rejects.toThrow(/worker identity mismatch/i);
    } finally {
      await product.stop();
      inbox.close();
      store.close();
    }
  });

  it.each(['ensure', 'attachment', 'delivery'])('ignores late %s work from a handed-back binding', async delay => {
    const { store, inbox } = agentSessionStores();
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const target = 'conv-dm:root-1';
    const args = { worker_id: 'w', label: 'Plan', runtime: 'dsh', thread_target: target };
    const deliver = vi.fn(async () => {
      started.resolve();
      await resume.promise;
      return { delivered: false, state: 'missing' };
    });
    const product = createGlobalAgent({
      agents: [testAgent('global')], store, inbox, clockNow: () => 1700000000000,
      downloadAttachment: async () => {
        if (delay === 'attachment') {
          started.resolve();
          await resume.promise;
        }
        return { local_path: '/tmp/file.txt', file_name: 'file.txt', content_type:'text/plain', byte_size:1, sha256:'aa' };
      },
      runtime: { request: async method => {
        if (method === 'worker.thread.deliver') return deliver();
        if (method === 'session.ensure' && delay === 'ensure') {
          started.resolve();
          await resume.promise;
        }
        return { events: [], children: [], accepted: true, durable: true, acceptedSeq: 1 };
      } },
      relay: { request: async () => ({ type:'conversation.query.result', payload:{ok:true,result:{ type:'direct',channel:'web' }} }) },
    });
    try {
      await product.call(callOf('thread_delegation.bind', args));
      const pending = product.receive(makeInput({message: { id:'m-late', attachments:[
        { url:'/im/v1/conversations/conv-dm/attachments/att2', content_type:'text/plain', file_name:'file.txt' },
      ]}}));
      await started.promise;
      await product.call(callOf('worker.thread.handback', {worker_id:'w', summary:'Done', worth_remembering:'none'}, 'w'));
      expect(inbox.hasUnreadTarget('a', target)).toBe(true);
      const page = inbox.read('a', 'main', 'after-release', { target });
      inbox.commitRead('main','after-release',[{type:'text',text:JSON.stringify(page)}],false,1);
      expect(await product.call(callOf('thread_delegation.bind', { ...args, rebind:true }))).toMatchObject({ok:true});
      resume.resolve();
      await pending;
      expect(deliver).toHaveBeenCalledTimes(delay === 'delivery' ? 1 : 0);
      expect(store.threadDelegations.activeByTarget('a', target)?.workerId).toBe('w');
      expect(inbox.hasUnreadTarget('a', target)).toBe(false);
    } finally {
      resume.resolve();
      await product.stop();
      inbox.close();
      store.close();
    }
  });

  it('rechecks CLI main audience, unread input during follow, and the current holder before restoring', async () => {
    const { store, inbox } = agentSessionStores();
    const args = { worker_id: 'original', label: 'Plan', runtime: 'codex', thread_target: 'conv-dm:root-1' };
    let owner = false;
    let arrived = false;
    const product = createGlobalAgent({
      agents: [{ ...testAgent('global'), mainRuntime: 'codex' }], store, inbox,
      runtime: { request: async () => ({ events: [], children: [] }) },
      relay: { request: async (type, payload: any) => {
        if (type !== 'conversation.query') return { type: 'ack', payload: {} };
        if (arrived && payload.action === 'thread_follow') inbox.acceptRelay(makeInput(), false);
        return { type: 'conversation.query.result', payload: { ok: true, result: {
          id: 'conv-dm', type: owner ? 'direct' : 'group', channel: 'web',
          members: [{ type: 'user', user_id: 'owner' }, { type: 'agent', user_id: 'agent-acct' }],
        } } };
      } },
    });
    const resume = () => product.call(callOf('thread_delegation.bind', { ...args, rebind: true }));
    const release = () => product.call(callOf('worker.thread.handback', {
      worker_id: 'original', summary: 'Delivered', worth_remembering: 'none',
    }));
    try {
      expect(await product.call(callOf('thread_delegation.bind', args))).toMatchObject({ ok: true });
      await release();
      expect(await resume()).toMatchObject({ code: 'thread_review_unavailable' });
      owner = true;
      expect(await resume()).toMatchObject({ ok: true, worker_id: 'original' });
      await release();
      await product.call(callOf('thread_delegation.bind', { ...args, worker_id: 'other' }));
      expect(await resume()).toMatchObject({ code: 'thread_already_delegated' });
      expect(store.threadDelegations.activeByTarget('a', args.thread_target)?.workerId).toBe('other');
      await product.call(callOf('thread_delegation.undelegate', { worker_id: 'other' }));
      arrived = true;
      expect(await resume()).toMatchObject({ code: 'thread_has_unread' });
      expect(store.threadDelegations.activeByTarget('a', args.thread_target)).toBeUndefined();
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
});
