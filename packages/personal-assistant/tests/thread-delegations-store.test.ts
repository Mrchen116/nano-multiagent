import { describe, expect, it } from 'vitest';
import type { RelayInput } from '@nano/product-contracts';
import { NodeStore } from '../src/store.js';
import { matchDelegatedStopPhrase, THREAD_FALLBACK_TIMEOUT_MS } from '../src/thread-delegations.js';

function relayInput(id: string, text: string, senderType: 'user' | 'agent' = 'user'): RelayInput {
  return {
    relay_task_id: `relay-${id}`,
    agent_id: 'a',
    conversation_id: 'conv-1',
    message: {
      id,
      conversation_id: 'conv-1',
      conversation_type: 'direct',
      sender_type: senderType,
      sender_user_id: senderType === 'user' ? 'owner' : 'agent:peer',
      sender: { id: senderType === 'user' ? 'owner' : 'agent:peer', type: senderType, display_name: 'Owner' },
      content: text,
      created_at: '2026-12-09T00:00:00Z',
      in_thread_of: 'root-1',
    },
    metadata: { channel: 'web' },
  };
}

describe('matchDelegatedStopPhrase', () => {
  it('matches explicit standalone stop phrases in Chinese and English (including @mention prefix)', () => {
    const positives = [
      'stop',
      'STOP!',
      'cancel.',
      'never mind',
      'nevermind',
      'abort',
      '停',
      '停下',
      '停下！',
      '先停',
      '先停一下',
      '别做了',
      '不用了',
      '算了',
      '取消',
      '@禅 停下',
      '@Zen, stop!',
      '停下，我想换个方向',
      'cancel, let us do something else',
    ];
    for (const phrase of positives) {
      expect(matchDelegatedStopPhrase(phrase), `expected positive match for ${JSON.stringify(phrase)}`).toBe(true);
    }
  });

  it('rejects normal questions, negated phrases, and mid-sentence occurrences', () => {
    const negatives = [
      '',
      '   ',
      'stop the build?',
      'should we stop?',
      '不要停',
      '别停下',
      '不用停',
      "don't stop",
      'do not cancel',
      '为什么先停一下？',
      '帮我查一下什么时候可以取消订单',
      '请问这个任务算了吗？',
      '继续做，不要取消',
      'Can you cancel the old PR later?',
    ];
    for (const phrase of negatives) {
      expect(matchDelegatedStopPhrase(phrase), `expected negative match for ${JSON.stringify(phrase)}`).toBe(false);
    }
  });
});

describe('ThreadDelegationStore', () => {
  it('enforces 1:1 active binding uniqueness and atomically tracks fallback slots and ordered replay', () => {
    const store = new NodeStore(':memory:', 'owner');
    const now = 1_700_000_000_000;

    const b1 = store.threadDelegations.bind({
      agentId: 'a',
      threadTarget: 'conv-1:root-1',
      conversationId: 'conv-1',
      threadRootMessageId: 'root-1',
      workerId: 'w-1',
      label: 'Design thread',
      runtime: 'dsh',
      now,
    });
    expect(b1.workerId).toBe('w-1');
    expect(b1.status).toBe('active');

    // Same thread cannot bind a second worker.
    expect(() =>
      store.threadDelegations.bind({
        agentId: 'a',
        threadTarget: 'conv-1:root-1',
        conversationId: 'conv-1',
        threadRootMessageId: 'root-1',
        workerId: 'w-2',
        label: 'Other',
        runtime: 'dsh',
        now: now + 1,
      }),
    ).toThrow(/already delegated/);

    // Same worker cannot bind a second thread.
    expect(() =>
      store.threadDelegations.bind({
        agentId: 'a',
        threadTarget: 'conv-1:root-2',
        conversationId: 'conv-1',
        threadRootMessageId: 'root-2',
        workerId: 'w-1',
        label: 'Other',
        runtime: 'dsh',
        now: now + 2,
      }),
    ).toThrow(/already holds/);

    // Enqueue 3 messages: m1 (user, answered), m2 (user, unanswered), m3 (agent, no fallback timer).
    expect(store.threadDelegations.enqueuePendingMessage({
      agentId: 'a', threadTarget: 'conv-1:root-1', workerId: 'w-1',
      messageId: 'm1', senderType: 'user', payload: relayInput('m1', 'first'), receivedAt: now + 1000,
    }).inserted).toBe(true);
    // Duplicate messageId is idempotent.
    expect(store.threadDelegations.enqueuePendingMessage({
      agentId: 'a', threadTarget: 'conv-1:root-1', workerId: 'w-1',
      messageId: 'm1', senderType: 'user', payload: relayInput('m1', 'first'), receivedAt: now + 1000,
    }).inserted).toBe(false);

    // Reply settles m1.
    expect(store.threadDelegations.settlePendingOnReply('a', 'w-1', now + 2000)).toEqual(['m1']);
    expect(store.threadDelegations.claimDueFallbacks('a', now + THREAD_FALLBACK_TIMEOUT_MS + 5000)).toEqual([]);

    // m2 (user) goes unanswered past 120s -> triggers single fallback and opens 1 reply slot.
    store.threadDelegations.enqueuePendingMessage({
      agentId: 'a', threadTarget: 'conv-1:root-1', workerId: 'w-1',
      messageId: 'm2', senderType: 'user', payload: relayInput('m2', 'still there?'), receivedAt: now + 10_000,
    });
    store.threadDelegations.enqueuePendingMessage({
      agentId: 'a', threadTarget: 'conv-1:root-1', workerId: 'w-1',
      messageId: 'm3', senderType: 'agent', payload: relayInput('m3', 'peer note', 'agent'), receivedAt: now + 11_000,
    });

    expect(store.threadDelegations.hasDueFallback('a', now + 10_000 + THREAD_FALLBACK_TIMEOUT_MS - 1)).toBe(false);
    expect(store.threadDelegations.hasDueFallback('a', now + 10_000 + THREAD_FALLBACK_TIMEOUT_MS)).toBe(true);

    const claimed = store.threadDelegations.claimDueFallbacks('a', now + 10_000 + THREAD_FALLBACK_TIMEOUT_MS);
    expect(claimed.map(c => c.messageId)).toEqual(['m2']);
    // At-most-once: claiming again yields empty.
    expect(store.threadDelegations.claimDueFallbacks('a', now + 10_000 + THREAD_FALLBACK_TIMEOUT_MS + 1000)).toEqual([]);

    // Fallback reply slot is 1-shot.
    const active = store.threadDelegations.activeByTarget('a', 'conv-1:root-1');
    expect(active?.fallbackReplyBudget).toBe(1);
    expect(store.threadDelegations.consumeFallbackReplySlot('a', 'conv-1:root-1', now + 200_000)).toBe(true);
    expect(store.threadDelegations.consumeFallbackReplySlot('a', 'conv-1:root-1', now + 200_001)).toBe(false);

    // Release collects ONLY unanswered human messages not already handed off via fallback (m4, not m1/m2 or non-human m3).
    store.threadDelegations.enqueuePendingMessage({
      agentId: 'a', threadTarget: 'conv-1:root-1', workerId: 'w-1',
      messageId: 'm4', senderType: 'user', payload: relayInput('m4', 'latest'), receivedAt: now + 210_000,
    });
    const released = store.threadDelegations.releaseAndCollectUnanswered('a', { workerId: 'w-1' }, 'undelegate', now + 220_000);
    expect(released?.unanswered.map(m => m.message.id)).toEqual(['m4']);
    expect(released?.settledMessageIds).toEqual(['m2', 'm3', 'm4']);
    expect(store.threadDelegations.activeByWorker('a', 'w-1')).toBeUndefined();
    store.close();
  });
});
