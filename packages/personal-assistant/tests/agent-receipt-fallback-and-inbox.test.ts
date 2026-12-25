import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration, RelayInput } from '@nano/product-contracts';
import { agentSessionStores, createGlobalAgent, testAgent } from './global-agent-fixture.js';
import { createSingleThread } from './agent-test-ports.js';
import type { ProductCall } from '../src/global-agent.js';
import { NodeStore } from '../src/store.js';
import { THREAD_FALLBACK_TIMEOUT_MS } from '../src/thread-delegations.js';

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

describe('Agent receipt semantics (fallback, redacted prepareRead, and SingleThread)', () => {
  it('does NOT falsely mark messages read on worker crash / releaseDelegationAndReplayToMain or 2-minute fallback, and advances normally via main Inbox', async () => {
    const { store, inbox } = agentSessionStores();
    let now = 1_700_000_000_000;
    const receiptLog: Array<{ relay_task_id: string; status: string }> = [];
    let notifyFn: ((method: string, params: unknown) => void) | undefined;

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
          if (method === 'session.submit') return { accepted: true, durable: true, acceptedSeq: 1 };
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
          return { type: 'ack', payload: {} };
        },
      },
    });
    try {
      const bindRes = await product.call(callOf('thread_delegation.bind', {
        worker_id: 'w-crash', label: 'CrashWorker', runtime: 'dsh', thread_target: 'conv-dm:root-1',
      })) as { binding_created_at: number };

      await product.receive(makeThreadInput({ message: { id: 'm-crash', content: 'will crash before model' } }));
      await vi.waitFor(() => expect(receiptLog).toContainEqual({ relay_task_id: 'relay-m-crash', status: 'accepted' }));

      // Worker crashes BEFORE producing model output -> releaseDelegationAndReplayToMain.
      notifyFn?.('worker.thread.terminated', {
        agentId: 'a',
        sessionId: 'main',
        workerId: 'w-crash',
        threadTarget: 'conv-dm:root-1',
        bindingCreatedAt: bindRes.binding_created_at,
        state: 'failed',
        reason: 'boom',
      });

      await vi.waitFor(() => expect(inbox.hasUnreadTarget('a', 'conv-dm:root-1')).toBe(true));
      await new Promise(r => setTimeout(r, 30));

      // Must NOT have sent or read receipts from the crashed worker!
      expect(receiptLog.filter(r => r.relay_task_id === 'relay-m-crash')).toEqual([
        { relay_task_id: 'relay-m-crash', status: 'accepted' },
      ]);

      // Also verify 2-minute fallback never falsely marks read.
      await product.call(callOf('thread_delegation.bind', {
        worker_id: 'w-slow', label: 'SlowWorker', runtime: 'dsh', thread_target: 'conv-dm:root-2',
      }));
      await product.receive(makeThreadInput({
        message: { id: 'm-fb', content: 'slow worker' },
        metadata: { thread_root_message_id: 'root-2' },
      }));
      now += THREAD_FALLBACK_TIMEOUT_MS + 1000;
      const claimed = store.threadDelegations.claimDueFallbacks('a', now);
      expect(claimed.map(c => c.messageId)).toEqual(['m-fb']);
      expect(receiptLog.filter(r => r.relay_task_id === 'relay-m-fb').some(r => r.status === 'read' || r.status === 'sent')).toBe(false);
    } finally {
      await product.stop();
      store.close();
      inbox.close();
    }
  });

  it('InboxStore.prepareRead validates redacted inbox(read) and read_messages bodies against truncation and mismatched image counts', () => {
    const { store, inbox } = agentSessionStores();
    try {
      const imgInput = makeThreadInput({
        message: {
          id: 'm-img',
          content: 'Secret sk_live_secret_123456 attached',
          attachments: [{ url: '/att/img1.png', content_type: 'image/png', file_name: 'pic.png' }],
        },
        metadata: { thread_root_message_id: undefined },
      });
      inbox.receive(imgInput, true, 1000, true);
      const body = inbox.read('a', 'sess-1', 'call-1', { target: 'conv-dm' }) as {
        target: string;
        messages: Array<{ id: string; content: Array<{ type: string; text?: string }> }>;
      };
      const rawJson = JSON.stringify(body);
      const redactedBody = structuredClone(body);
      redactedBody.messages[0]!.content[0]!.text = 'Secret [redacted] attached';
      const redactedJson = JSON.stringify(redactedBody);
      const imgTraceBlock = {
        type: 'image',
        mediaType: 'image/png',
        name: 'pic.png',
        sha256: createHash('sha256').update('png-b64').digest('hex'),
      };

      // Unredacted mode rejects altered text.
      expect(() => inbox.prepareRead('sess-1', 'call-1', [{ type: 'text', text: redactedJson }, imgTraceBlock], false)).toThrow();
      // Redacted mode rejects missing image block.
      expect(() => inbox.prepareRead('sess-1', 'call-1', [{ type: 'text', text: redactedJson }], true)).toThrow();
      // Redacted mode rejects truncated messages array.
      expect(() => inbox.prepareRead('sess-1', 'call-1', [{ type: 'text', text: JSON.stringify({ target: body.target, messages: [] }) }, imgTraceBlock], true)).toThrow();
      // Redacted mode rejects altered message id.
      const wrongIdBody = structuredClone(redactedBody);
      wrongIdBody.messages[0]!.id = 'm-other';
      expect(() => inbox.prepareRead('sess-1', 'call-1', [{ type: 'text', text: JSON.stringify(wrongIdBody) }, imgTraceBlock], true)).toThrow();
      // Redacted mode succeeds when message IDs and image count match, and commitRead commits it!
      inbox.prepareRead('sess-1', 'call-1', [{ type: 'text', text: redactedJson }, imgTraceBlock], true);
      expect(inbox.commitRead('sess-1', 'call-1', [{ type: 'text', text: redactedJson }, imgTraceBlock], false, 1)).toBe(true);
      expect(rawJson).toContain('sk_live_secret_123456');

      // Also verify redacted read_messages (query_reads).
      const plainInput = makeThreadInput({
        message: { id: 'm-q1', content: 'Token tok_secret_999999 here' },
        metadata: { thread_root_message_id: undefined },
      });
      inbox.receive(plainInput, true, 2000, true);
      const queryRaw = { messages: [{ message_id: 'm-q1', complete_message: true, content: 'Token tok_secret_999999 here' }] };
      const queryProjected = { messages: [{ message_id: 'm-q1', content: 'Token tok_secret_999999 here' }] };
      inbox.recordQueryRead('a', 'sess-1', 'call-q1', queryRaw, queryProjected);
      const queryRedacted = JSON.stringify({ messages: [{ message_id: 'm-q1', content: 'Token [redacted] here' }] });
      // Truncated query_reads is rejected.
      expect(() => inbox.prepareRead('sess-1', 'call-q1', [{ type: 'text', text: JSON.stringify({ messages: [] }) }], true)).toThrow();
      // Valid redacted query_reads updates digest and commits cleanly.
      inbox.prepareRead('sess-1', 'call-q1', [{ type: 'text', text: queryRedacted }], true);
      expect(inbox.commitRead('sess-1', 'call-q1', [{ type: 'text', text: queryRedacted }], false, 2)).toBe(true);
    } finally {
      store.close();
      inbox.close();
    }
  });

  it('SingleThread sets trackReceipt=true for owner-internal groups and holds read receipt until providerDelivered=true', async () => {
    const store = new NodeStore(':memory:', 'owner');
    const config: AgentConfiguration = {
      agentId: 'a',
      revision: '1',
      model: 'test',
      provider: 'test',
      mode: 'single_thread',
      workspace: '/tmp',
      collaborationScope: 'owner_only',
    };
    const submissions: Array<{ inputId: string; source: Record<string, unknown> }> = [];
    const receipts: string[] = [];
    let notifyFn: ((method: string, params: unknown) => void) | undefined;
    const evidence: { providerDelivered?: boolean; turn?: number; consumedSeq?: number } = {
      providerDelivered: false,
      turn: 1,
      consumedSeq: 2,
    };

    const product = createSingleThread({
      nodeId: 'n',
      store,
      agents: [config],
      image: async () => 'img',
      relay: { async request() { return { type: 'ack', payload: { message_id: 'm' } }; } },
      queueMessageReceipt: (input, read) => receipts.push(`${input.message.id}:${read ? 'read' : 'received'}`),
      runtime: {
        onNotification: cb => {
          notifyFn = cb as (method: string, params: unknown) => void;
          return () => { notifyFn = undefined; };
        },
        async request(method, params) {
          if (method === 'session.submit') submissions.push(params as { inputId: string; source: Record<string, unknown> });
          if (method === 'session.lookup') {
            return {
              ...evidence,
              accepted: submissions.some(item => item.inputId === (params as { inputId: string }).inputId),
            };
          }
          return { durable: true, events: [] };
        },
      },
    });
    try {
      const ownerGroupMsg: RelayInput = {
        agent_id: 'a',
        conversation_id: 'g-owner',
        relay_task_id: 'r-owner-grp',
        idempotency_key: 'k-owner-grp',
        message: {
          id: 'm-owner-grp',
          content: 'hi in owner group',
          sender_type: 'user',
          sender_user_id: 'owner',
          attachments: [],
          created_at: '2026-12-09T01:00:00Z',
        },
        metadata: {
          conversation_type: 'group',
          owner_internal: true,
          mentioned_agent_ids: ['a'],
          agent_receipt: true,
        },
      };
      await product.receive(ownerGroupMsg);
      expect(submissions).toHaveLength(1);
      // Owner-internal group has nanoTeamChat undefined/false, yet MUST set trackReceipt=true!
      expect(submissions[0]!.source.nanoTeamChat).toBeUndefined();
      expect(submissions[0]!.source.trackReceipt).toBe(true);
      // Must NOT emit 'read' while providerDelivered is false!
      expect(receipts).toEqual(['m-owner-grp:received']);

      // Once providerDelivered becomes true and session.work.changed fires, 'read' is emitted.
      evidence.providerDelivered = true;
      const sessionId = store.bindingFor('a', 'g-owner')!.sessionId;
      notifyFn?.('session.work.changed', { sessionId });
      await vi.waitFor(() => expect(receipts).toContain('m-owner-grp:read'));
    } finally {
      await product.stop();
      store.close();
    }
  });
});
