import { expect, it } from 'vitest';
import type { RelayInput } from '@nano/product-contracts';
import { InboxStore } from '../src/inbox.js';
import { NodeStore } from '../src/store.js';
import { createGlobalAgent } from './global-agent-fixture.js';

function makeAttachmentInput(id: string, conversationId: string, senderType: 'agent' | 'user' = 'agent', content = 'Attached file'): RelayInput {
  return {
    agent_id: 'pa',
    conversation_id: conversationId,
    relay_task_id: `relay-${id}`,
    idempotency_key: `key-${id}`,
    metadata: { personal_unclassified: true, conversation_type: 'direct' },
    message: {
      id,
      content,
      sender_type: senderType,
      sender_user_id: senderType === 'agent' ? 'u_health' : 'u_peer',
      attachments: [{ url: `/im/v1/conversations/${conversationId}/attachments/a1`, file_name: 'report.pdf', content_type: 'application/pdf' }],
    },
  };
}

it('admits trusted pure-owner-private owner_only agent attachments without owner authority, while failing closed on untrusted attachments across all 3 paths', async () => {
  const inbox = new InboxStore(':memory:');
  const store = new NodeStore(':memory:', 'owner');
  let reviewCalls = 0;
  const trustedByMessageId: Record<string, boolean> = {
    'm-trusted': true,
    'm-trusted-stop': true,
    'm-untrusted': false,
    'm-removed-team': false,
  };
  const config = {
    agentId: 'pa',
    mode: 'global' as const,
    workspace: '/tmp',
    revision: '1',
    provider: 'p',
    model: 'm',
    personal: { bindingId: 'b', ownerId: 'owner', conversationId: 'owner-chat', epoch: 1 },
  };
  const submissions: any[] = [];
  const product = createGlobalAgent({
    nodeId: 'n',
    agents: [config],
    store,
    inbox,
    onError: () => {},
    runtime: {
      request: async (method, args: any) => {
        if (method === 'pa.review') {
          reviewCalls++;
          return { decision: 'allow', reason: 'should not be called for attachments' };
        }
        if (method === 'session.submit') {
          submissions.push(args);
          return { accepted: true, durable: true };
        }
        if (method === 'session.work.children') return { children: [] };
        return { events: [], status: 'idle', durable: true };
      },
    },
    relay: {
      request: async (type, args: any) => {
        if (type === 'pa.source.admit') {
          const trusted = trustedByMessageId[args.source_message_id] === true;
          return {
            type: 'ack',
            payload: {
              ok: true,
              result: {
                allowed: true,
                is_owner: false,
                delivery: 'participant',
                conversation_type: 'direct',
                channel: 'web',
                addressed_to_agent: true,
                ...(trusted ? { trusted_owner_only_agent_sender: true } : {}),
              },
            },
          };
        }
        const result = type === 'pa.sources'
          ? { policy: { revision: 1 }, items: [{ id: 'c_private', excluded: false }, { id: 'c_ext', excluded: false }, { id: 'c_batch', excluded: false }] }
          : type === 'pa.incidents.pending' || type === 'pa.observations.read'
            ? { items: [] }
            : type === 'conversation.query'
              ? { name: 'Chat', conversations: [] }
              : {};
        return { type: 'ack', payload: { ok: true, result } };
      },
    },
  });

  try {
    // 1) Pure-owner-private owner_only agent attachment is admitted directly without pa.review
    await product.receive(makeAttachmentInput('m-trusted', 'c_private', 'agent', 'Health report attached'));
    expect(inbox.reviews.get('pa', 'm-trusted')?.state).toBe('admitted');
    expect(reviewCalls).toBe(0);
    const binding = store.bindingFor('pa', 'global:pa')!;
    const call = (action: string, extras = {}) => product.call({
      method: 'inbox',
      args: { action, ...extras },
      operationId: `${action}-${JSON.stringify(extras)}`,
      callId: action,
      sessionId: binding.sessionId,
      rootSessionId: binding.sessionId,
      agentId: 'pa',
      ownerId: 'owner',
    });
    const read = await call('read', { target: 'c_private' }) as any;
    expect(read.messages.flatMap((m: any) => m.content)).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'attachment', file_name: 'report.pdf' }),
    ]));

    // 2) Trusted owner_only agent still has personal_is_owner = false (cannot trigger owner /stop control)
    await product.receive(makeAttachmentInput('m-trusted-stop', 'c_private', 'agent', '/stop'));
    expect(inbox.input('pa', 'm-trusted-stop')?.metadata.personal_is_owner).toBe(false);

    // 3) Untrusted participant attachment (external / team / removed agent) fails closed on ingest
    await product.receive(makeAttachmentInput('m-untrusted', 'c_ext', 'agent', 'Untrusted PDF'));
    expect(inbox.reviews.get('pa', 'm-untrusted')).toMatchObject({
      state: 'failed',
      error_code: 'review_unavailable',
    });
    expect(reviewCalls).toBe(0);

    // 4) Manual inbox(action="review") MUST NOT bypass fail-closed on untrusted attachments
    const manualRetry = await call('review', { message_id: 'm-untrusted' }) as any;
    expect(manualRetry).toMatchObject({
      kind: 'failed',
      error_code: 'review_unavailable',
    });
    expect(inbox.reviews.get('pa', 'm-untrusted')?.state).toBe('failed');
    expect(reviewCalls).toBe(0);

    // 5) Removed non-owner_only agent message (trusted_owner_only_agent_sender absent) also fails closed
    await product.receive(makeAttachmentInput('m-removed-team', 'c_private', 'agent', 'Old team agent file'));
    expect(inbox.reviews.get('pa', 'm-removed-team')).toMatchObject({
      state: 'failed',
      error_code: 'review_unavailable',
    });
    expect(reviewCalls).toBe(0);

    // 6) Batch-review path (drainConversationReviews via inbox read) enforces the exact same rule
    const batchTrusted = {
      ...makeAttachmentInput('m-batch-trusted', 'c_batch', 'agent', 'Batch trusted'),
      metadata: { personal_delivery: 'participant', personal_trusted_owner_only_agent: true, personal_is_owner: false, conversation_type: 'direct' },
    };
    const batchUntrusted = {
      ...makeAttachmentInput('m-batch-untrusted', 'c_batch', 'agent', 'Batch untrusted'),
      metadata: { personal_delivery: 'participant', personal_trusted_owner_only_agent: false, personal_is_owner: false, conversation_type: 'direct' },
    };
    inbox.stagePersonal(batchTrusted, true, Date.now());
    inbox.stagePersonal(batchUntrusted, true, Date.now());
    await call('read', { target: 'c_batch' });
    expect(inbox.reviews.get('pa', 'm-batch-trusted')?.state).toBe('admitted');
    expect(inbox.reviews.get('pa', 'm-batch-untrusted')).toMatchObject({
      state: 'failed',
      error_code: 'review_unavailable',
    });
    expect(reviewCalls).toBe(0);
  } finally {
    await product.stop();
    inbox.close();
    store.close();
  }
});
