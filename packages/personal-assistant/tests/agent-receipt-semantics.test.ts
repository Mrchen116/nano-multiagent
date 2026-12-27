import { describe, expect, it, vi } from 'vitest';
import type { RelayInput } from '@nano/product-contracts';
import { agentSessionStores, createGlobalAgent, testAgent } from './global-agent-fixture.js';
import type { ProductCall } from '../src/global-agent.js';

function makeThreadInput(overrides: Partial<RelayInput> & { message?: Partial<RelayInput['message']> } = {}): RelayInput {
  const { message, metadata, ...rest } = overrides;
  const threadRoot = (metadata as Record<string, unknown> | undefined)?.thread_root_message_id ?? 'root-1';
  const id = message?.id ?? 'm1';
  return {
    agent_id: 'a',
    conversation_id: 'conv-dm',
    relay_task_id: `relay-${id}`,
    idempotency_key: `key-${id}`,
    metadata: {
      conversation_type: 'direct',
      channel: 'web',
      agent_receipt: true,
      thread_root_message_id: threadRoot,
      ...(metadata ?? {}),
    },
    message: {
      id,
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
    } as RelayInput['message'],
    ...rest,
  };
}

function callOf(method: ProductCall['method'], args: Record<string, unknown>, sessionId = 'main', callId?: string): ProductCall {
  return {
    method,
    args,
    operationId: `op:${method}:${Math.random().toString(36).slice(2, 8)}`,
    callId: callId ?? `call:${Math.random().toString(36).slice(2, 8)}`,
    sessionId,
    rootSessionId: 'main',
    agentId: 'a',
    ownerId: 'owner',
  };
}

describe('Agent receipt semantics (personal-assistant delegated threads)', () => {
  it('persists ordinary delegated messages into threadDelegations BEFORE accepting relay receipts', async () => {
    const { store, inbox } = agentSessionStores();
    const order: string[] = [];
    const origEnqueue = store.threadDelegations.enqueuePendingMessage.bind(store.threadDelegations);
    const origAccept = inbox.acceptDelegatedRelay.bind(inbox);
    vi.spyOn(store.threadDelegations, 'enqueuePendingMessage').mockImplementation(arg => {
      order.push('enqueuePendingMessage');
      return origEnqueue(arg);
    });
    vi.spyOn(inbox, 'acceptDelegatedRelay').mockImplementation(arg => {
      order.push('acceptDelegatedRelay');
      return origAccept(arg);
    });

    const product = createGlobalAgent({
      agents: [testAgent('global')],
      store,
      inbox,
      runtime: {
        request: async method => {
          if (method === 'worker.thread.deliver') return { delivered: true, state: 'running' };
          if (method === 'session.work.children') return { children: [] };
          return { events: [], durable: true, status: 'idle' };
        },
      },
      relay: {
        request: async (type, payload: Record<string, unknown>) => {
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
                    members: [{ type: 'user', user_id: 'owner' }, { type: 'agent', user_id: 'agent-acct' }],
                  },
                },
              };
            }
            if (payload.action === 'describe') {
              const targets = Array.isArray(payload.targets) ? payload.targets as string[] : [];
              return {
                type: 'conversation.query.result',
                payload: { ok: true, result: { conversations: targets.map(target => ({ target, name: 'Owner DM' })) } },
              };
            }
            return { type: 'conversation.query.result', payload: { ok: true, result: { messages: [] } } };
          }
          return { type: 'ack', payload: {} };
        },
      },
    });
    try {
      await product.call(callOf('thread_delegation.bind', {
        worker_id: 'w-1', label: 'Worker', runtime: 'dsh', thread_target: 'conv-dm:root-1',
      }));
      await product.receive(makeThreadInput({ message: { id: 'm-dur-1', content: 'please check' } }));
      expect(order).toEqual(['enqueuePendingMessage', 'acceptDelegatedRelay']);
      expect(store.threadDelegations.hasPendingMessage('a', 'm-dur-1')).toBe(true);
    } finally {
      await product.stop();
      store.close();
      inbox.close();
    }
  });

  it('InboxStore.markDelegatedDeliveredAndRead advances accepted->sent and read_pending 0->1 without regressing confirmed read_pending=2 or skipped rows', () => {
    const { store, inbox } = agentSessionStores();
    try {
      const m1 = makeThreadInput({ message: { id: 'm1' } });
      const m2 = makeThreadInput({ message: { id: 'm2' }, metadata: { agent_receipt: false } });
      const m3 = makeThreadInput({ message: { id: 'm3' } });
      inbox.acceptDelegatedRelay(m1);
      inbox.acceptDelegatedRelay(m2);
      inbox.skip(m3);

      inbox.markDelegatedDeliveredAndRead('a', ['m1', 'm2', 'm3']);

      // First pending flush emits 'sent' for m1 and m2, and 'skipped' for m3 (untouched).
      const firstBatch = inbox.pendingRelays();
      expect(firstBatch.find(r => r.input.message.id === 'm1')?.status).toBe('sent');
      expect(firstBatch.find(r => r.input.message.id === 'm2')?.status).toBe('sent');
      expect(firstBatch.find(r => r.input.message.id === 'm3')?.status).toBe('skipped');

      inbox.confirmRelay(m1.relay_task_id, 'sent');
      inbox.confirmRelay(m2.relay_task_id, 'sent');
      inbox.confirmRelay(m3.relay_task_id, 'skipped');

      // Second pending flush emits 'read' ONLY for m1 (agent_receipt=true), NOT m2 or m3.
      const secondBatch = inbox.pendingRelays();
      expect(secondBatch.map(r => [r.input.message.id, r.status])).toEqual([['m1', 'read']]);

      inbox.confirmRelay(m1.relay_task_id, 'read');
      expect(inbox.pendingRelays()).toEqual([]);

      // Calling markDelegatedDeliveredAndRead again MUST NOT regress read_pending=2 -> 1 or status!
      inbox.markDelegatedDeliveredAndRead('a', ['m1']);
      expect(inbox.pendingRelays()).toEqual([]);
    } finally {
      store.close();
      inbox.close();
    }
  });

  it('handles worker.thread.consumed notification, guards bindingCreatedAt, and prevents false read for M2 arriving during M1 reply', async () => {
    const { store, inbox } = agentSessionStores();
    let now = 1_700_000_000_000;
    const receiptLog: Array<{ relay_task_id: string; status: string }> = [];
    let notifyFn: ((method: string, params: unknown) => void) | undefined;
    let releasePublish: (() => void) | undefined;
    const publishStarted = Promise.withResolvers<void>();

    const product = createGlobalAgent({
      agents: [testAgent('global')],
      store,
      inbox,
      clockNow: () => now,
      runtime: {
        onNotification: cb => {
          notifyFn = cb as (method: string, params: unknown) => void;
          return () => { notifyFn = undefined; };
        },
        request: async method => {
          if (method === 'worker.thread.deliver') return { delivered: true, state: 'running' };
          if (method === 'session.work.children') return { children: [] };
          return { events: [], durable: true, status: 'idle' };
        },
      },
      relay: {
        request: async (type, payload: Record<string, unknown>) => {
          if (type === 'node.delivery_receipt') {
            receiptLog.push({
              relay_task_id: String(payload.relay_task_id),
              status: String(payload.delivery_status),
            });
            return { type: 'ack', payload: {} };
          }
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
                    members: [{ type: 'user', user_id: 'owner' }, { type: 'agent', user_id: 'agent-acct' }],
                  },
                },
              };
            }
            if (payload.action === 'describe') {
              const targets = Array.isArray(payload.targets) ? payload.targets as string[] : [];
              return {
                type: 'conversation.query.result',
                payload: { ok: true, result: { conversations: targets.map(target => ({ target, name: 'Owner DM' })) } },
              };
            }
            return { type: 'conversation.query.result', payload: { ok: true, result: { messages: [] } } };
          }
          if (type === 'agent.message') {
            publishStarted.resolve();
            await new Promise<void>(resolve => { releasePublish = resolve; });
            return { type: 'ack', payload: { message_id: 'reply-1' } };
          }
          return { type: 'ack', payload: {} };
        },
      },
    });
    try {
      const bindRes = await product.call(callOf('thread_delegation.bind', {
        worker_id: 'w-1', label: 'Worker', runtime: 'dsh', thread_target: 'conv-dm:root-1',
      })) as { binding_created_at: number };

      // 1. M0 arrives at t=100; consumed via worker.thread.consumed notification.
      now += 100;
      await product.receive(makeThreadInput({ message: { id: 'm0', content: 'first' } }));
      await vi.waitFor(() => expect(receiptLog).toContainEqual({ relay_task_id: 'relay-m0', status: 'accepted' }));

      // Wrong bindingCreatedAt is ignored.
      notifyFn?.('worker.thread.consumed', {
        agentId: 'a',
        sessionId: 'main',
        workerId: 'w-1',
        threadTarget: 'conv-dm:root-1',
        bindingCreatedAt: bindRes.binding_created_at + 999,
        messageIds: ['m0'],
      });
      await new Promise(r => setTimeout(r, 20));
      expect(receiptLog.filter(r => r.relay_task_id === 'relay-m0')).toEqual([
        { relay_task_id: 'relay-m0', status: 'accepted' },
      ]);

      // Matching bindingCreatedAt advances m0 to sent -> read.
      notifyFn?.('worker.thread.consumed', {
        agentId: 'a',
        sessionId: 'main',
        workerId: 'w-1',
        threadTarget: 'conv-dm:root-1',
        bindingCreatedAt: bindRes.binding_created_at,
        messageIds: ['m0'],
      });
      await vi.waitFor(() => {
        expect(receiptLog).toContainEqual({ relay_task_id: 'relay-m0', status: 'sent' });
        expect(receiptLog).toContainEqual({ relay_task_id: 'relay-m0', status: 'read' });
      });

      // 2. M1 arrives at t=200; M2 arrives at t=250 (delivered BEFORE replyStartedAt=300, NOT consumed!).
      now += 100;
      await product.receive(makeThreadInput({ message: { id: 'm1', content: 'question 1' } }));
      now += 50;
      await product.receive(makeThreadInput({ message: { id: 'm2', content: 'concurrent question 2 before reply' } }));

      // Worker starts replyDelegatedThread quoting M1 at t=300 (replyStartedAt = now).
      now += 50;
      const replyPromise = product.call(callOf('worker.thread.reply', {
        worker_id: 'w-1', reply_to_message_id: 'm1', text: 'answer 1',
      }, 'w-1'));
      await publishStarted.promise;

      // M3 arrives and is delivered DURING publishMessage (t=350 > replyStartedAt=300).
      now += 50;
      await product.receive(makeThreadInput({ message: { id: 'm3', content: 'new question 3 during reply' } }));

      // publishMessage completes at t=400.
      now += 50;
      releasePublish?.();
      await replyPromise;

      // M1 (explicitly quoted) gets read + completed; BOTH unconsumed M2 (delivered before reply)
      // and M3 (delivered during reply) MUST remain ONLY 'accepted' (never falsely read or completed!).
      await vi.waitFor(() => {
        expect(receiptLog).toContainEqual({ relay_task_id: 'relay-m1', status: 'read' });
        expect(receiptLog).toContainEqual({ relay_task_id: 'relay-m1', status: 'completed' });
      });
      await new Promise(r => setTimeout(r, 30));
      expect(receiptLog.filter(r => r.relay_task_id === 'relay-m2')).toEqual([
        { relay_task_id: 'relay-m2', status: 'accepted' },
      ]);
      expect(receiptLog.filter(r => r.relay_task_id === 'relay-m3')).toEqual([
        { relay_task_id: 'relay-m3', status: 'accepted' },
      ]);

      // 3. handbackDelegatedThread replays BOTH unconsumed M2 and M3 to main Inbox WITHOUT marking either read!
      await product.call(callOf('worker.thread.handback', {
        worker_id: 'w-1', summary: 'Done with M1', worth_remembering: 'none',
      }, 'w-1'));
      await new Promise(r => setTimeout(r, 30));
      expect(inbox.hasUnreadTarget('a', 'conv-dm:root-1')).toBe(true);
      expect(receiptLog.filter(r => r.relay_task_id === 'relay-m2').some(r => r.status === 'read' || r.status === 'sent')).toBe(false);
      expect(receiptLog.filter(r => r.relay_task_id === 'relay-m3').some(r => r.status === 'read' || r.status === 'sent')).toBe(false);
    } finally {
      await product.stop();
      store.close();
      inbox.close();
    }
  });
});
