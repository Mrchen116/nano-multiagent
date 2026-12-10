import { expect, it } from 'vitest';
import { RelayDeliveryError } from '@nano/channels';
import type { AgentConfiguration, SessionBinding } from '@nano/product-contracts';
import type { ProductCall } from '../src/global-agent.js';
import { PersonalAssistant } from '../src/personal-assistant.js';
import { InboxStore } from '../src/inbox.js';
import { NodeStore } from '../src/store.js';

function setup() {
  const store = new NodeStore(':memory:', 'owner');
  const inbox = new InboxStore(':memory:');
  const calls: { type: string; payload: Record<string, unknown> }[] = [];
  const relay = {
    request: async (type: string, payload: Record<string, unknown>) => {
      calls.push({ type, payload });
      return { payload: { ok: true, result: { agents: [] } } };
    },
  };
  const config: AgentConfiguration = {
    agentId: 'pa',
    revision: '1',
    provider: 'p',
    model: 'm',
    mode: 'global',
    toolAllowlist: ['agent_creation', 'agent_management'],
    personal: { bindingId: 'binding', ownerId: 'owner', conversationId: 'c_owner', epoch: 1 },
  };
  const binding: SessionBinding = {
    sessionId: 'main',
    agentId: 'pa',
    ownerId: 'owner',
    conversationId: 'owner:pa',
    revision: '1',
    active: true,
    updatedAt: 0,
  };
  const pa = new PersonalAssistant({
    nodeId: 'node-a',
    ownerId: 'owner',
    relay: relay as any,
    runtime: {} as any,
    store,
    inbox,
    queryConversation: async () => ({ payload: {} }),
    onError: () => {},
  });
  const baseCall: ProductCall = {
    method: 'agent_management',
    args: { action: 'list' },
    operationId: 'op-1',
    callId: 'call-1',
    sessionId: 'main',
    rootSessionId: 'main',
    agentId: 'pa',
    ownerId: 'owner',
    lifecycle_revision: 3,
  };
  return { store, inbox, calls, relay, config, binding, pa, baseCall };
}

it('maps target agent_id without overriding PA identity, enforces toolAllowlist, and returns unknown only on mutation relay uncertainty', async () => {
  const f = setup();
  try {
    await f.pa.manageAgent(f.config, f.binding, {
      ...f.baseCall,
      args: { action: 'get', agent_id: 'nano-manager' },
    });
    expect(f.calls.at(-1)).toMatchObject({
      type: 'pa.agent.management',
      payload: {
        node_id: 'node-a',
        agent_id: 'pa',
        target_agent_id: 'nano-manager',
        binding_id: 'binding',
        epoch: 1,
        lifecycle_revision: 3,
      },
    });

    await expect(f.pa.manageAgent(f.config, f.binding, { ...f.baseCall, sessionId: 'child' })).rejects.toThrow('main PA');
    await expect(f.pa.manageAgent({ ...f.config, personal: undefined }, f.binding, f.baseCall)).rejects.toThrow('personal binding');
    const before = f.calls.length;
    await expect(f.pa.manageAgent({ ...f.config, toolAllowlist: ['agent_creation'] }, f.binding, f.baseCall)).rejects.toThrow('not enabled');
    expect(f.calls).toHaveLength(before);

    f.relay.request = async () => {
      throw new RelayDeliveryError('Lost ACK', 'unknown');
    };
    // Mutations degrade to unknown receipt
    expect(await f.pa.manageAgent(f.config, f.binding, {
      ...f.baseCall,
      args: { action: 'update', agent_id: 'nano-manager', source_message_id: 'm1', expected_profile_version: 1, changes: { display_name: 'X' } },
    })).toMatchObject({ status: 'unknown', agent_id: 'nano-manager' });
    expect(await f.pa.manageAgent(f.config, f.binding, {
      ...f.baseCall,
      args: { action: 'update_role', agent_id: 'nano-manager', source_message_id: 'm1', expected_role_version: 'v1', content: 'Y' },
    })).toMatchObject({ status: 'unknown', agent_id: 'nano-manager' });
    // Read actions rethrow instead of faking unknown mutation state
    await expect(f.pa.manageAgent(f.config, f.binding, {
      ...f.baseCall,
      args: { action: 'get', agent_id: 'nano-manager' },
    })).rejects.toThrow('Lost ACK');
  } finally {
    f.inbox.close();
    f.store.close();
  }
});

it('resolves compact source_message_id references for agent_management calls', () => {
  const store = new NodeStore(':memory:', 'owner');
  const refs = store.toolReferences;
  try {
    const projected = refs.result('pa', 'read_messages', {
      messages: [{ message_id: 'msg_real_long_identifier_123456', content: [{ type: 'text', text: 'Change model' }] }],
    }, 'read') as { messages: { message_id: string }[] };
    const shortId = projected.messages[0].message_id;
    expect(shortId).not.toBe('msg_real_long_identifier_123456');

    const resolved = refs.arguments('pa', 'agent_management', {
      action: 'update',
      agent_id: 'nano-manager',
      source_message_id: shortId,
      expected_profile_version: 2,
      changes: { display_name: '禅' },
    });
    expect(resolved.source_message_id).toBe('msg_real_long_identifier_123456');
  } finally {
    store.close();
  }
});
