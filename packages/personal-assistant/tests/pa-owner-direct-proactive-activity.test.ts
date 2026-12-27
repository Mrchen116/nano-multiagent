import { expect, it, vi } from 'vitest';
import type { RelayInput } from '@nano/product-contracts';
import { InboxStore } from '../src/inbox.js';
import { NodeStore } from '../src/store.js';
import { createGlobalAgent } from './global-agent-fixture.js';

it('records proactive owner activity for bound Feishu and WeChat owner 1:1 DMs just like Web owner DM, while ignoring non-owner DMs, shared groups, and context_only messages', async () => {
  const inbox = new InboxStore(':memory:');
  const store = new NodeStore(':memory:', 'owner');
  const proactiveActivities: string[] = [];

  const sourceFactsById: Record<string, Record<string, unknown>> = {
    'm-web-owner': {
      allowed: true,
      is_owner: true,
      delivery: 'participant',
      conversation_type: 'direct',
      channel: 'web',
      owner_direct: true,
      addressed_to_agent: true,
    },
    'm-feishu-owner': {
      allowed: true,
      is_owner: true,
      delivery: 'participant',
      conversation_type: 'direct',
      channel: 'feishu',
      owner_direct: true,
      addressed_to_agent: true,
    },
    'm-wechat-owner': {
      allowed: true,
      is_owner: true,
      delivery: 'participant',
      conversation_type: 'direct',
      channel: 'wechat',
      owner_direct: true,
      addressed_to_agent: true,
    },
    'm-feishu-context-only': {
      allowed: true,
      is_owner: true,
      delivery: 'participant',
      conversation_type: 'direct',
      channel: 'feishu',
      owner_direct: true,
      addressed_to_agent: true,
      context_only: true,
    },
    'm-feishu-stranger': {
      allowed: true,
      is_owner: false,
      delivery: 'participant',
      conversation_type: 'direct',
      channel: 'feishu',
      owner_direct: false,
      addressed_to_agent: true,
    },
    'm-shared-group-owner': {
      allowed: true,
      is_owner: true,
      delivery: 'participant',
      conversation_type: 'group',
      channel: 'web',
      owner_direct: false,
      addressed_to_agent: true,
    },
  };

  const product = createGlobalAgent({
    nodeId: 'n',
    agents: [{
      agentId: 'pa',
      mode: 'global',
      workspace: '/tmp',
      revision: '1',
      provider: 'p',
      model: 'm',
      collaborationScope: 'team',
      personal: { bindingId: 'b', ownerId: 'owner', conversationId: 'c_web_owner', epoch: 1 },
    }],
    store,
    inbox,
    onError: () => {},
    onProactiveActivity: agentId => proactiveActivities.push(agentId),
    runtime: {
      request: async (method) => {
        if (method === 'pa.review') return { decision: 'allow', reason: 'benign' };
        if (method === 'session.submit') return { accepted: true, durable: true };
        if (method === 'session.work.children') return { children: [] };
        return { events: [], status: 'idle', durable: true };
      },
    },
    relay: {
      ready: true,
      request: async (type, args: any) => {
        if (type === 'pa.source.admit') {
          return { type: 'ack', payload: { ok: true, result: sourceFactsById[args.source_message_id] } };
        }
        if (type === 'pa.input.context') {
          const ids: string[] = args.source_message_ids ?? [args.source_message_id];
          return {
            type: 'ack',
            payload: {
              ok: true,
              result: {
                source_allowed: true,
                unavailable_message_ids: [],
                conversation: { id: args.conversation_id, type: 'direct', delivery: 'participant', channel: 'feishu' },
                previous: [],
                timeline: ids.map(id => ({
                  id,
                  needs_decision: true,
                  sender: { id: 'u_stranger', type: 'user', is_owner: false },
                  content: 'Hello',
                  created_at: '2026-12-26T10:00:00Z',
                })),
                omissions: [],
              },
            },
          };
        }
        if (type === 'pa.observations.read') return { type: 'ack', payload: { ok: true, result: { items: [] } } };
        if (type === 'pa.incidents.pending') return { type: 'ack', payload: { ok: true, result: { items: [] } } };
        if (type === 'pa.sources') return { type: 'ack', payload: { ok: true, result: { policy: { revision: 1 }, items: [] } } };
        if (type === 'conversation.query') return { type: 'ack', payload: { ok: true, result: { name: 'Chat', conversations: [] } } };
        return { type: 'ack', payload: { ok: true, result: {} } };
      },
    },
  });

  const makeInput = (id: string, conversationId: string, senderUserId = 'u_owner'): RelayInput => ({
    agent_id: 'pa',
    conversation_id: conversationId,
    relay_task_id: `relay-${id}`,
    idempotency_key: `key-${id}`,
    metadata: { personal_unclassified: true },
    message: { id, content: `Message ${id}`, sender_type: 'user', sender_user_id: senderUserId, attachments: [] },
  });

  try {
    await product.receive(makeInput('m-web-owner', 'c_web_owner'));
    expect(proactiveActivities).toHaveLength(1);

    await product.receive(makeInput('m-feishu-owner', 'external:feishu:cli_app:dm:ou_owner'));
    expect(proactiveActivities, 'Feishu bound owner 1:1 DM must record proactive owner activity').toHaveLength(2);

    await product.receive(makeInput('m-wechat-owner', 'external:wechat:wxbot_1:dm:wxid_owner'));
    expect(proactiveActivities, 'WeChat bound owner 1:1 DM must record proactive owner activity').toHaveLength(3);

    // Negative controls: context_only, stranger DM, and shared group participant messages do not count as owner private human activity.
    await product.receive(makeInput('m-feishu-context-only', 'external:feishu:cli_app:dm:ou_owner'));
    await product.receive(makeInput('m-feishu-stranger', 'external:feishu:cli_app:dm:ou_stranger', 'u_stranger'));
    await product.receive(makeInput('m-shared-group-owner', 'c_shared_group'));
    expect(proactiveActivities).toHaveLength(3);
  } finally {
    await product.stop();
    inbox.close();
    store.close();
  }
});
