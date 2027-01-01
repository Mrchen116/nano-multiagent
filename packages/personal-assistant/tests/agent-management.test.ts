import { expect, it } from 'vitest';
import { RelayDeliveryError } from '@nano/channels';
import type { AgentConfiguration, SessionBinding } from '@nano/product-contracts';
import type { ProductCall } from '../src/global-agent.js';
import { PersonalAssistant } from '../src/personal-assistant.js';
import { InboxStore } from '../src/inbox.js';
import { NodeStore } from '../src/store.js';
import { toolPresentation } from '../src/presentation.js';

function setup() {
  const store = new NodeStore(':memory:', 'owner');
  const inbox = new InboxStore(':memory:');
  const calls: { type: string; payload: Record<string, unknown>; options?: { priority?: 'control' | 'normal'; timeoutMs?: number } }[] = [];
  const relay = {
    request: async (type: string, payload: Record<string, unknown>, options?: { priority?: 'control' | 'normal'; timeoutMs?: number }) => {
      calls.push({ type, payload, options });
      return { payload: { ok: true, result: { agents: [] } } };
    },
  };
  const config: AgentConfiguration = {
    agentId: 'pa',
    revision: '1',
    provider: 'p',
    model: 'm',
    mode: 'global',
    toolAllowlist: ['agent_creation', 'agent_management', 'node_management'],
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

    expect(refs.arguments('pa', 'crewden', { action: 'request', source_message_id: shortId }).source_message_id)
      .toBe('msg_real_long_identifier_123456');

    const resolvedNode = refs.arguments('pa', 'node_management', {
      action: 'rename',
      node_id: 'node-b',
      source_message_id: shortId,
      alias: 'Office Mac',
    });
    expect(resolvedNode.source_message_id).toBe('msg_real_long_identifier_123456');
  } finally {
    store.close();
  }
});

it('forwards node_management with target_node_id, per-action timeoutMs, allowlist guards, and agent set_enabled/reconnect timeouts', async () => {
  const f = setup();
  try {
    await f.pa.manageNode(f.config, f.binding, {
      ...f.baseCall,
      method: 'node_management',
      args: { action: 'get', node_id: 'node-b' },
    });
    expect(f.calls.at(-1)).toMatchObject({
      type: 'pa.node.management',
      payload: {
        node_id: 'node-a',
        target_node_id: 'node-b',
        agent_id: 'pa',
        binding_id: 'binding',
      },
      options: { timeoutMs: 35_000 },
    });

    await f.pa.manageNode(f.config, f.binding, {
      ...f.baseCall,
      method: 'node_management',
      args: { action: 'refresh_workers', node_id: 'node-b', source_message_id: 'm1' },
    });
    expect(f.calls.at(-1)?.options).toEqual({ timeoutMs: 70_000 });

    await f.pa.manageNode(f.config, f.binding, {
      ...f.baseCall,
      method: 'node_management',
      args: { action: 'rename', node_id: 'node-b', source_message_id: 'm1', alias: 'Studio' },
    });
    expect(f.calls.at(-1)?.options).toBeUndefined();

    // agent_management set_enabled defaults lifecycle_request_id from callId (preserving transport request_id), reconnect uses 90_000ms timeout
    await f.pa.manageAgent(f.config, f.binding, {
      ...f.baseCall,
      args: { action: 'set_enabled', agent_id: 'bot-1', source_message_id: 'm1', enabled: false, expected_lifecycle_revision: 1 },
    });
    expect(f.calls.at(-1)?.payload.lifecycle_request_id).toBe('pa-lifecycle:call-1');
    expect(f.calls.at(-1)?.payload.request_id).not.toBe('pa-lifecycle:call-1');

    await f.pa.manageAgent(f.config, f.binding, {
      ...f.baseCall,
      args: { action: 'reconnect', agent_id: 'bot-1', source_message_id: 'm1' },
    });
    expect(f.calls.at(-1)?.options).toEqual({ timeoutMs: 90_000 });

    // Guards
    await expect(f.pa.manageNode(f.config, f.binding, { ...f.baseCall, method: 'node_management', sessionId: 'child', args: { action: 'list' } }))
      .rejects.toThrow('main PA');
    await expect(f.pa.manageNode({ ...f.config, toolAllowlist: ['agent_management'] }, f.binding, { ...f.baseCall, method: 'node_management', args: { action: 'list' } }))
      .rejects.toThrow('not enabled');

    // Unknown relay delivery degrades writes to unknown, rethrows reads
    f.relay.request = async () => {
      throw new RelayDeliveryError('Lost ACK', 'unknown');
    };
    expect(await f.pa.manageNode(f.config, f.binding, {
      ...f.baseCall,
      method: 'node_management',
      args: { action: 'rename', node_id: 'node-b', source_message_id: 'm1', alias: 'X' },
    })).toMatchObject({ status: 'unknown', node_id: 'node-b' });
    expect(await f.pa.manageAgent(f.config, f.binding, {
      ...f.baseCall,
      args: { action: 'reconnect', agent_id: 'bot-1', source_message_id: 'm1' },
    })).toMatchObject({ status: 'unknown', agent_id: 'bot-1' });
    await expect(f.pa.manageNode(f.config, f.binding, {
      ...f.baseCall,
      method: 'node_management',
      args: { action: 'get', node_id: 'node-b' },
    })).rejects.toThrow('Lost ACK');
  } finally {
    f.inbox.close();
    f.store.close();
  }
});

it('redacts node_management acp_worker.env_updates values in toolPresentation projections', () => {
  const callEvent = {
    seq: 1,
    time: 1000,
    type: 'tool/call',
    data: {
      callId: 'c1',
      name: 'node_management',
      arguments: JSON.stringify({
        action: 'upsert_acp_worker',
        node_id: 'n1',
        runtime_id: 'acp:kimi',
        acp_worker: {
          display_name: 'Kimi',
          command: 'kimi',
          args: ['--acp'],
          env_updates: [
            { key: 'KIMI_API_KEY', value: 'sk-super-secret-value' },
            { key: 'REMOVE_ME', value: null },
          ],
        },
      }),
    },
  } as any;
  const presented = toolPresentation(callEvent, [callEvent])!;
  expect(JSON.stringify(presented)).not.toContain('sk-super-secret-value');
  expect((presented.input as any).acp_worker.env_updates).toEqual([
    { key: 'KIMI_API_KEY', value: '[REDACTED]' },
    { key: 'REMOVE_ME', value: null },
  ]);

  const malformed = {
    ...callEvent,
    data: { ...callEvent.data, arguments: '{"action":"upsert_acp_worker","acp_worker":{"env_updates":[{"key":"K","value":"sk-truncated-secret"' },
  } as any;
  const presentedMalformed = toolPresentation(malformed, [malformed])!;
  expect(JSON.stringify(presentedMalformed)).not.toContain('sk-truncated-secret');
  expect((presentedMalformed.input as any).raw).toBe('[REDACTED]');
});

it('binds pa.operation to the main PA, preserves receipt references and distinguishes lost acknowledgements', async () => {
  const f = setup();
  try {
    const config = { ...f.config, toolAllowlist: ['crewden'] };
    const call: ProductCall = { ...f.baseCall, method: 'crewden', args: { action: 'describe' } };
    await expect(f.pa.operate(f.config, f.binding, call)).rejects.toThrow('not enabled');
    await expect(f.pa.operate(config, f.binding, { ...call, sessionId: 'child' })).rejects.toThrow('main PA');
    await expect(f.pa.operate(config, { ...f.binding, conversationId: 'history:old' }, call)).rejects.toThrow('main PA');
    expect(f.calls).toHaveLength(0);
    await f.pa.operate(config, f.binding, call);
    expect(f.calls.at(-1)).toMatchObject({
      type: 'pa.operation',
      payload: { agent_id: 'pa', node_id: 'node-a', binding_id: 'binding', epoch: 1, lifecycle_revision: 3, action: 'describe' },
    });
    f.relay.request = async () => { throw new RelayDeliveryError('Lost ACK', 'unknown'); };
    await expect(f.pa.operate(config, f.binding, call)).rejects.toThrow('Lost ACK');
    expect(await f.pa.operate(config, f.binding, { ...call, args: { action: 'cancel', operation_ref: 'o1', source_message_id: 'm1' } }))
      .toMatchObject({ status: 'unknown', operation_ref: 'o1' });
    expect(await f.pa.operate(config, f.binding, { ...call, args: { action: 'request', operation: 'chat.set_preferences', request_key: 'k1', source_message_id: 'm1' } }))
      .toMatchObject({ status: 'unknown', request_key: 'k1' });
  } finally {
    f.inbox.close();
    f.store.close();
  }
});

it('round-trips nested chat, member, thread and operation references within the same PA', () => {
  const store = new NodeStore(':memory:', 'owner');
  try {
    const refs = store.toolReferences;
    const result = {
      operation_ref: 'operation-long-1000',
      result: {
        conversation_id: 'conversation-long-1000',
        root_id: 'msg-long-1000', fork_message_id: 'msg-fork-long-1000', in_thread_of: 'msg-thread-long-1000',
        channel_id: 'channel-long-1000', source_id: 'source-long-1000', created_source_id: 'source-long-1000',
        targets: [{session_id:'session-long-1000', turn_id:'1', agent_id:'writer'}],
        device_id: 'device-long-1000',
        invites: [{id:'invite-long-1000', created_by:'user-long-1000', code:'KEEP-CODE'}],
        operation_id: 'upgrade-long-1000', proposal_id: 'proposal-long-1000',
        participants: [{ type: 'user', id: 'user-long-1000' }, { type: 'agent', id: 'writer' }],
      },
    };
    const projected = refs.result('pa', 'crewden', result) as typeof result;
    const focus=refs.result('pa','crewden',{next_cursors:{active:'opaque-page-token',stashed:null}}) as any;
    expect(focus.next_cursors).toEqual({active:expect.stringMatching(/^p_/),stashed:null});
    const page={action:'query',operation:'task.focus',args:{scope:'assignee',assignee_type:'user',
      assignee_id:projected.result.participants[0].id,section:'active',cursor:focus.next_cursors.active}};
    expect(refs.arguments('pa','crewden',page).args).toMatchObject({assignee_id:'user-long-1000',cursor:'opaque-page-token'});
    expect(refs.arguments('pa','crewden',{...page,args:{assignee_type:'agent',assignee_id:'writer'}}).args)
      .toMatchObject({assignee_id:'writer'});
    expect(projected.operation_ref.length).toBeLessThanOrEqual(8);
    expect(projected.result.created_source_id).toBe(projected.result.source_id);
    expect(projected.result.invites[0]).toMatchObject({created_by:projected.result.participants[0].id, code:'KEEP-CODE'});
    const invite_id = projected.result.invites[0].id;
    expect(refs.arguments('pa','crewden',{args:{invite_id}}).args).toEqual({invite_id:'invite-long-1000'});
    expect(() => refs.arguments('pa','crewden',{args:{device_id:invite_id}})).toThrow('scope');
    expect(JSON.stringify(projected)).not.toContain('long-1000');
    expect(refs.arguments('pa', 'crewden', { action: 'status', operation_ref: projected.operation_ref }))
      .toEqual({ action: 'status', operation_ref: result.operation_ref });
    expect(refs.arguments('pa', 'crewden', { action: 'request', args: projected.result }).args).toEqual(result.result);
    expect(() => refs.arguments('other', 'crewden', { action: 'status', operation_ref: projected.operation_ref })).toThrow('scope');
  } finally { store.close(); }
});
