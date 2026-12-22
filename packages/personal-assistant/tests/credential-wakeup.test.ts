import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SingleThread } from '../src/single-thread.js';
import { GlobalAgent } from '../src/global-agent.js';
import { NodeStore } from '../src/store.js';
import { InboxStore } from '../src/inbox.js';

describe('PersonalAssistant & Ordinary Agent credential wakeup and product.call routing', () => {
  const cleanup: Array<() => void | Promise<void>> = [];

  afterEach(async () => {
    while (cleanup.length) await cleanup.pop()!();
  });

  function makeStores() {
    const dir = mkdtempSync(join(tmpdir(), 'nano-pa-cred-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const store = new NodeStore(join(dir, 'node.sqlite3'), 'owner-1');
    cleanup.push(() => store.close());
    const inbox = new InboxStore(join(dir, 'inbox.sqlite3'));
    cleanup.push(() => inbox.close());
    return { dir, store, inbox };
  }

  it('SingleThread.credentialWakeup registers synthetic RelayInput with runtime_input_id and interactive credentialResume source', async () => {
    const { dir, store } = makeStores();
    store.lifecycle.save({ agent_id: 'ord-st', desired: 'enabled', observed: 'enabled', revision: 1, applied_revision: 1, disabled_through_revision: 0 });
    const submittedPayloads: Array<Record<string, unknown>> = [];
    const relayCalls: Array<{ type: string; payload: Record<string, unknown> }> = [];

    const runtime = {
      request: vi.fn(async (method: string, params: Record<string, unknown>) => {
        if (method === 'session.ensure') return { ok: true };
        if (method === 'session.lookup') return { accepted: false };
        if (method === 'session.submit') {
          submittedPayloads.push(params);
          return { accepted: true, durable: true };
        }
        if (method === 'session.observe') {
          return { durable: true, events: [], modelRuns: [] };
        }
        return {};
      }),
      onNotification: vi.fn(() => () => {}),
    };
    const relay = {
      request: vi.fn(async (type: string, payload: Record<string, unknown>) => {
        relayCalls.push({ type, payload });
        return { payload: {} };
      }),
    };

    const st = new SingleThread({
      nodeId: 'node-1',
      ownerId: 'owner-1',
      agents: [
        {
          agentId: 'ord-st',
          displayName: 'Ordinary ST',
          revision: '1',
          mode: 'single_thread',
          workspace: dir,
          provider: 'deepseek',
          model: 'deepseek-chat',
        } as never,
      ],
      store,
      runtime: runtime as never,
      relay: relay as never,
      downloadImage: vi.fn(async () => ''),
      onError: vi.fn(),
    });

    cleanup.push(() => st.stop());
    await st.credentialWakeup({
      wakeup_id: 'cw_1',
      agent_id: 'ord-st',
      conversation_id: 'conv-dm-1',
      dedupe_key: 'cred_req:cred_123',
      lifecycle_revision: 1,
      payload: {
        consumer_id: 'mcp.amap',
        credential_slot: 'api_key',
        delivery_mode: 'mcp',
        mounted_tools: ['mcp__amap__maps_weather'],
        outcome: 'ready',
        target_conversation_still_allowed: true,
        original_request_still_authorized: true,
        target_conversation_id: 'conv-dm-1',
        original_message_id: 'msg-orig-1',
        is_owner_private: true,
      },
    });

    expect(submittedPayloads).toHaveLength(1);
    expect(submittedPayloads[0]).toMatchObject({
      inputId: 'ord-st:cred_req:cred_123',
      source: {
        kind: 'system',
        channel: 'credential-handoff',
        credentialResume: {
          status: 'authorized',
          consumerId: 'mcp.amap',
          credentialSlot: 'api_key',
          deliveryMode: 'mcp',
          mountedTools: ['mcp__amap__maps_weather'],
          targetConversationId: 'conv-dm-1',
          originalMessageId: 'msg-orig-1',
          isOwnerPrivate: true,
        },
      },
    });
    // Must NOT emit node.delivery_receipt for synthetic credential wakeups!
    expect(relayCalls.some(c => c.type === 'node.delivery_receipt')).toBe(false);
    // Input must be registered in NodeStore so reconcileAdmitted publishes replies back to IM!
    const binding = store.bindingFor('ord-st', 'conv-dm-1')!;
    expect(store.inputForIds(binding.sessionId, ['ord-st:cred_req:cred_123'])).toBeDefined();
  });

  it('GlobalAgent delivers ordinary global wakeups (stripping revoked refs) and routes credential.handoff.create for both PA and ordinary Agents', async () => {
    const { dir, store, inbox } = makeStores();
    store.lifecycle.save({ agent_id: 'ord-gl', desired: 'enabled', observed: 'enabled', revision: 1, applied_revision: 1, disabled_through_revision: 0 });
    store.lifecycle.save({ agent_id: 'pa-1', desired: 'enabled', observed: 'enabled', revision: 1, applied_revision: 1, disabled_through_revision: 0 });

    const submittedPayloads: Array<Record<string, unknown>> = [];
    const relayRequests: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const runtime = {
      request: vi.fn(async (method: string, params: Record<string, unknown>) => {
        if (method === 'session.ensure') return { ok: true };
        if (method === 'session.submit') {
          submittedPayloads.push(params);
          return { accepted: true, durable: true };
        }
        return {};
      }),
      onNotification: vi.fn(() => () => {}),
    };
    const relay = {
      request: vi.fn(async (type: string, payload: Record<string, unknown>) => {
        relayRequests.push({ type, payload });
        if (type === 'credential.request.create') {
          return {
            payload: {
              request_id: 'rpc-corr-1',
              ok: true,
              result: {
                request_id: 'cred_ok',
                message_id: 'msg_card_1',
                conversation_id: 'conv-dm-ord',
                status: 'pending',
                card_seq: 1,
                lifecycle_revision: 1,
              },
            },
          };
        }
        if (type === 'credential.request.clear_fence') {
          return {
            payload: {
              request_id: 'rpc-corr-2',
              ok: true,
              result: { clear_seq: 1, cleared_through_card_seq: 1 },
            },
          };
        }
        if (type === 'credential.request.resume_check') {
          return {
            payload: {
              request_id: 'rpc-corr-3',
              ok: false,
              error: { code: 'agent_disabled', message: 'Agent disabled' },
            },
          };
        }
        return { payload: { request_id: 'rpc-corr-other', ok: true, result: {} } };
      }),
    };

    const gl = new GlobalAgent({
      nodeId: 'node-1',
      ownerId: 'owner-1',
      agents: [
        {
          agentId: 'ord-gl',
          displayName: 'Ordinary Global',
          revision: '1',
          mode: 'global',
          workspace: dir,
          provider: 'deepseek',
          model: 'deepseek-chat',
        } as never,
        {
          agentId: 'pa-1',
          displayName: 'PA',
          revision: '1',
          mode: 'global',
          workspace: dir,
          provider: 'deepseek',
          model: 'deepseek-chat',
          personal: { bindingId: 'bind-1', ownerId: 'owner-1', conversationId: 'pa-dm', epoch: 1 },
        } as never,
      ],
      store,
      inbox,
      runtime: runtime as never,
      relay: relay as never,
      downloadImage: vi.fn(async () => ''),
      im: vi.fn(async () => ({})),
      onError: vi.fn(),
    });

    cleanup.push(() => gl.stop());

    // 1. Ordinary global wakeup with revoked authorization MUST strip target_conversation_target and original_message_id.
    await gl.deliverOrdinaryCredentialWakeup('ord-gl', {
      wakeup_id: 'cw_revoked',
      conversation_id: 'conv-dm-2',
      dedupe_key: 'cred_req:cred_rev',
      lifecycle_revision: 1,
      payload: {
        consumer_id: 'mcp.amap',
        credential_slot: 'api_key',
        delivery_mode: 'mcp',
        outcome: 'ready',
        target_conversation_still_allowed: false,
        original_request_still_authorized: false,
        target_conversation_id: 'conv-dm-2',
        target_conversation_target: 'conversation:conv-dm-2',
        original_message_id: 'msg-secret-orig',
      },
    });
    expect(submittedPayloads).toHaveLength(1);
    const bodyText = ((submittedPayloads[0]!.content as Array<{ text: string }>)[0]!).text;
    expect(bodyText).not.toContain('conv-dm-2');
    expect(bodyText).not.toContain('msg-secret-orig');
    expect(submittedPayloads[0]).toMatchObject({
      source: {
        channel: 'credential-handoff',
        credentialResume: { status: 'revoked', consumerId: 'mcp.amap', credentialSlot: 'api_key' },
      },
    });

    // 2. Ordinary global product.call('credential.handoff.create') resolves short message ref and omits PA binding fields.
    const ordBinding = store.bindingFor('ord-gl', 'global:ord-gl')!;
    const shortMsgRef = store.toolReferences.messageRef('ord-gl', 'long-canonical-message-id-999');
    const createResult = await gl.call({
      operationId: 'op-1',
      callId: 'call-1',
      method: 'credential.handoff.create',
      sessionId: ordBinding.sessionId,
      rootSessionId: ordBinding.sessionId,
      agentId: 'ord-gl',
      ownerId: 'owner-1',
      args: {
        consumer_id: 'mcp.amap',
        credential_slot: 'api_key',
        delivery_mode: 'mcp',
        target_display: 'https://mcp.amap.com/mcp',
        target_binding: { kind: 'mcp_http', origin: 'https://mcp.amap.com', path_prefix: '/mcp' },
        title: '高德 Key',
        description: '天气查询',
        fields: [{ key: 'api_key', label: 'Key', secret: true }],
        source_message_id: shortMsgRef,
      },
    });
    expect(createResult).toEqual({
      request_id: 'cred_ok',
      message_id: 'msg_card_1',
      conversation_id: 'conv-dm-ord',
      status: 'pending',
      card_seq: 1,
      lifecycle_revision: 1,
    });
    const ordCall = relayRequests.find(r => r.type === 'credential.request.create');
    expect(ordCall?.payload).toMatchObject({
      agent_id: 'ord-gl',
      source_message_id: 'long-canonical-message-id-999',
    });
    expect(ordCall?.payload.binding_id).toBeUndefined();

    // 3. clear_fence unwraps `.result` and resume_check surfaces gateway `{ ok: false, error }` envelopes.
    const clearResult = await gl.call({
      operationId: 'op-2',
      callId: 'call-2',
      method: 'credential.handoff.clear_fence',
      sessionId: ordBinding.sessionId,
      rootSessionId: ordBinding.sessionId,
      agentId: 'ord-gl',
      ownerId: 'owner-1',
      args: {
        consumer_id: 'mcp.amap',
        credential_slot: 'api_key',
        clear_operation_id: 'clear-op-1',
      },
    });
    expect(clearResult).toEqual({ clear_seq: 1, cleared_through_card_seq: 1 });

    await expect(
      gl.call({
        operationId: 'op-3',
        callId: 'call-3',
        method: 'credential.resume.check',
        sessionId: ordBinding.sessionId,
        rootSessionId: ordBinding.sessionId,
        agentId: 'ord-gl',
        ownerId: 'owner-1',
        args: { request_id: 'cred_ok' },
      }),
    ).rejects.toThrow('Agent disabled');
  });
});
