import { describe, expect, it, vi } from 'vitest';
import {
  AMAP_MCP_BINDING,
  CLI_BINDING,
  makeDummyEnvelope,
  setupCredentialRequestsFixture,
} from './credential-requests-fixture.js';

describe('IM CredentialRequestsService: PA dual-field cards, submit, wakeup, and convergence', () => {
  it('supports PA generic dual-field cards, idempotent reuse, 422 preserve-pending, verified wakeup, and 409 convergence', async () => {
    const { service, credSvc, ctx, principal, args, ownerDmMsg, nonOwnerGroupMsg, ownerUser, otherUser } = setupCredentialRequestsFixture();

    // Non-owner message cannot trigger PA credential card creation.
    expect(() =>
      credSvc.create(principal, {
        ...args,
        lifecycle_revision: 1,
        consumer_id: 'mcp.amap',
        credential_slot: 'api_key',
        delivery_mode: 'mcp',
        target_display: 'https://mcp.amap.com/mcp',
        target_binding: AMAP_MCP_BINDING,
        title: '高德地图 API Key',
        description: '配置高德 Key',
        fields: [{ key: 'api_key', label: 'Key', secret: true }],
        source_message_id: nonOwnerGroupMsg.id,
      }),
    ).toThrow();

    // Create PA dual-field generic card with delivery_mode='cli' and verify privacy_notice_kind.
    const created1 = credSvc.create(principal, {
      ...args,
      lifecycle_revision: 1,
      consumer_id: 'test.stub_dual',
      credential_slot: 'access_pair',
      delivery_mode: 'cli',
      target_display: 'node /opt/skills/ctrip-query.mjs',
      target_binding: CLI_BINDING,
      title: 'Dual Stub',
      description: 'Test dual AK/SK',
      fields: [
        { key: 'access_key_id', label: 'AK', secret: false },
        { key: 'secret_access_key', label: 'SK', secret: true },
      ],
      source_message_id: ownerDmMsg.id,
    });
    expect(created1).toMatchObject({
      conversation_id: 'chat',
      status: 'pending',
      card_seq: 1,
      lifecycle_revision: 1,
      conversation_url: 'http://im.test/chat/chat',
    });

    // Idempotent reuse of active pending card for identical (agent, consumer, slot, delivery_mode, target_binding).
    const reused = credSvc.create(principal, {
      ...args,
      lifecycle_revision: 1,
      consumer_id: 'test.stub_dual',
      credential_slot: 'access_pair',
      delivery_mode: 'cli',
      target_display: 'node /opt/skills/ctrip-query.mjs',
      target_binding: CLI_BINDING,
      title: 'Dual Stub',
      description: 'Test dual AK/SK',
      fields: [
        { key: 'access_key_id', label: 'AK', secret: false },
        { key: 'secret_access_key', label: 'SK', secret: true },
      ],
      source_message_id: ownerDmMsg.id,
    });
    expect(reused.request_id).toBe(created1.request_id);

    // Hydrated message includes requester_display_name, target_display, delivery_mode, privacy_notice_kind, and node key.
    const hydratedMsg = ctx.messaging.message(created1.message_id);
    expect(hydratedMsg.credential_requests).toHaveLength(1);
    expect(hydratedMsg.credential_requests![0]).toMatchObject({
      request_id: created1.request_id,
      consumer_id: 'test.stub_dual',
      credential_slot: 'access_pair',
      delivery_mode: 'cli',
      privacy_notice_kind: 'controlled_cli',
      target_display: 'node /opt/skills/ctrip-query.mjs',
      status: 'pending',
      credential_key_id: 'sha256:key-v1',
      credential_public_key: 'pub-v1',
    });

    // Non-owner cannot submit or cancel.
    await expect(
      credSvc.submit(otherUser, created1.request_id, { credential_key_id: 'sha256:key-v1', envelope: makeDummyEnvelope() }),
    ).rejects.toThrow(/credential_request_forbidden/);

    // Failed live probe keeps card pending (HTTP 422).
    const nodeCalls: Array<{ command: string; payload: Record<string, unknown> }> = [];
    ctx.gateway.request = vi.fn(async (_nodeId: string, command: string, payload: Record<string, unknown>) => {
      nodeCalls.push({ command, payload });
      if (nodeCalls.length === 1) {
        return { status: 'failed', error_code: 'credential_verification_failed', message: 'Invalid AK/SK' };
      }
      return { status: 'verified', mounted_tools: ['mcp__amap__maps_geo'] };
    }) as never;

    await expect(
      credSvc.submit(ownerUser, created1.request_id, { credential_key_id: 'sha256:key-v1', envelope: makeDummyEnvelope() }),
    ).rejects.toMatchObject({ statusCode: 422 });
    expect(ctx.messaging.message(created1.message_id).credential_requests![0]!.status).toBe('pending');

    // Second submit succeeds -> verified + PA wakeup with mounted_tools + cli_delivery/env_names.
    const ok = await credSvc.submit(ownerUser, created1.request_id, {
      credential_key_id: 'sha256:key-v1',
      envelope: makeDummyEnvelope(),
    });
    expect(ok.credential_request.status).toBe('verified');
    expect(nodeCalls[1]!.payload).toMatchObject({
      action: 'submit',
      agent_id: 'a',
      card_seq: 1,
      attempt_seq: 2,
      consumer_id: 'test.stub_dual',
      credential_slot: 'access_pair',
      delivery_mode: 'cli',
      target_binding: CLI_BINDING,
    });

    // Stale resubmit returns 409 WITH authoritative terminal `credential_request`.
    try {
      await credSvc.submit(ownerUser, created1.request_id, {
        credential_key_id: 'sha256:key-v1',
        envelope: makeDummyEnvelope(),
      });
      expect.fail('Expected 409');
    } catch (error) {
      const err = error as { statusCode?: number; detail?: { credential_request?: { status: string; request_id: string } } };
      expect(err.statusCode).toBe(409);
      expect(err.detail?.credential_request).toMatchObject({
        request_id: created1.request_id,
        status: 'verified',
      });
    }

    const obs = service.observations(principal, args);
    const wake = obs.items.find(item => item.kind === 'credential.handoff.resolved');
    expect(wake).toBeDefined();
    expect(wake!.conversation_id).toBeNull();
    expect(wake!.payload).toMatchObject({
      consumer_id: 'test.stub_dual',
      delivery_mode: 'cli',
      cli_delivery: 'env',
      env_names: ['CTRIP_API_KEY'],
      outcome: 'ready',
      target_conversation_still_allowed: true,
      original_request_still_authorized: true,
      original_message_id: ownerDmMsg.id,
      is_owner_private: true,
    });
  });

});
