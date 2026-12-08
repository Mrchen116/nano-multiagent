import { describe, expect, it, vi } from 'vitest';
import { reportAgentDeletion } from '../src/agent-deletion.js';
import {
  AMAP_MCP_BINDING,
  CLI_BINDING,
  makeDummyEnvelope,
  setupCredentialRequestsFixture,
} from './credential-requests-fixture.js';

describe('IM CredentialRequestsService: ordinary Agents, durable wakeups, monotonic clear fencing, and revocation', () => {
  it('supports ordinary Agents strictly in 1:1 owner DMs with durable agent_credential_wakeups read/ack and blocks groups/non-owners', async () => {
    const { credSvc, ctx, db, principal, ordOwnerMsg, ordOtherMsg, ordGroupMsg, ownerUser, otherUser } = setupCredentialRequestsFixture();
    const sentFrames: Array<{ nodeId: string; frame: Record<string, unknown> }> = [];
    ctx.gateway.send = vi.fn((nodeId: string, frame: Record<string, unknown>) => {
      sentFrames.push({ nodeId, frame });
      return true;
    }) as never;

    // Group chat is rejected for ordinary Agent.
    expect(() =>
      credSvc.create(principal, {
        agent_id: 'ord',
        lifecycle_revision: 1,
        consumer_id: 'mcp.amap',
        credential_slot: 'api_key',
        delivery_mode: 'mcp',
        target_display: 'https://mcp.amap.com/mcp',
        target_binding: AMAP_MCP_BINDING,
        title: '高德 MCP Key',
        description: '高德路线规划',
        fields: [{ key: 'api_key', label: 'Key', secret: true }],
        conversation_id: 'ord-grp',
        source_message_id: ordGroupMsg.id,
      }),
    ).toThrow(/owner_direct_chat_required/);

    // Non-owner 1:1 DM is rejected for ordinary Agent.
    expect(() =>
      credSvc.create(principal, {
        agent_id: 'ord',
        lifecycle_revision: 1,
        consumer_id: 'mcp.amap',
        credential_slot: 'api_key',
        delivery_mode: 'mcp',
        target_display: 'https://mcp.amap.com/mcp',
        target_binding: AMAP_MCP_BINDING,
        title: '高德 MCP Key',
        description: '高德路线规划',
        fields: [{ key: 'api_key', label: 'Key', secret: true }],
        conversation_id: 'ord-other-dm',
        source_message_id: ordOtherMsg.id,
      }),
    ).toThrow(/direct_owner_evidence_required/);

    // Owner 1:1 DM succeeds with binding_id = NULL and requester_display_name = 'Coder Agent'.
    const created = credSvc.create(principal, {
      agent_id: 'ord',
      lifecycle_revision: 1,
      consumer_id: 'mcp.amap',
      credential_slot: 'api_key',
      delivery_mode: 'mcp',
      target_display: 'https://mcp.amap.com/mcp',
      target_binding: AMAP_MCP_BINDING,
      mount_spec: {
        kind: 'mcp_http' as const,
        server_name: 'amap',
        url_template: 'https://mcp.amap.com/mcp?key=${credentials.api_key}',
      },
      title: '高德 MCP Key',
      description: '高德路线规划',
      fields: [{ key: 'api_key', label: 'Key', secret: true }],
      conversation_id: 'ord-dm',
      source_message_id: ordOwnerMsg.id,
    });
    expect(created).toMatchObject({
      conversation_id: 'ord-dm',
      status: 'pending',
      card_seq: 1,
    });
    expect(created.conversation_url).toBeUndefined();

    const rawRow = db.prepare('SELECT binding_id, requester_display_name, privacy_notice_kind FROM credential_requests WHERE request_id=?').get(created.request_id) as Record<string, unknown>;
    expect(rawRow).toEqual({
      binding_id: null,
      requester_display_name: 'Coder Agent',
      privacy_notice_kind: 'host_only',
    });

    // Non-owner cannot submit.
    await expect(
      credSvc.submit(otherUser, created.request_id, { credential_key_id: 'sha256:key-v1', envelope: makeDummyEnvelope() }),
    ).rejects.toThrow(/credential_request_forbidden/);

    // Owner submits -> verified + notifies node + persists durable agent_credential_wakeups row.
    ctx.gateway.request = vi.fn(async () => ({ status: 'verified', mounted_tools: ['mcp__amap__maps_geo'] })) as never;
    const submitted = await credSvc.submit(ownerUser, created.request_id, {
      credential_key_id: 'sha256:key-v1',
      envelope: makeDummyEnvelope(),
    });
    expect(submitted.credential_request.status).toBe('verified');
    expect(sentFrames.some(f => f.nodeId === 'n' && f.frame.type === 'credential.handoff.resolved')).toBe(true);

    // Node pulls pending ordinary wakeups and acknowledges them.
    const pulled = credSvc.readWakeups(principal, { agent_id: 'ord', limit: 10 });
    expect(pulled.items).toHaveLength(1);
    expect(pulled.items[0]).toMatchObject({
      agent_id: 'ord',
      conversation_id: 'ord-dm',
      request_id: created.request_id,
      payload: {
        consumer_id: 'mcp.amap',
        credential_slot: 'api_key',
        delivery_mode: 'mcp',
        mounted_tools: ['mcp__amap__maps_geo'],
        outcome: 'ready',
        target_conversation_still_allowed: true,
        original_request_still_authorized: true,
        target_conversation_id: 'ord-dm',
        original_message_id: ordOwnerMsg.id,
        is_owner_private: true,
      },
    });

    const acked = credSvc.ackWakeups(principal, { agent_id: 'ord', wakeup_ids: [pulled.items[0]!.wakeup_id] });
    expect(acked).toEqual({ acknowledged: [pulled.items[0]!.wakeup_id] });
    expect(credSvc.readWakeups(principal, { agent_id: 'ord' }).items).toHaveLength(0);

    // Live resumeCheck confirms authorization and denies once conversation is dissolved.
    expect(
      credSvc.resumeCheck(principal, {
        agent_id: 'ord',
        lifecycle_revision: 1,
        consumer_id: 'mcp.amap',
        original_message_id: ordOwnerMsg.id,
        target_conversation_id: 'ord-dm',
      }),
    ).toMatchObject({ authorized: true });

    db.prepare('UPDATE conversations SET dissolved_at=? WHERE id=?').run(new Date().toISOString(), 'ord-dm');
    expect(
      credSvc.resumeCheck(principal, {
        agent_id: 'ord',
        lifecycle_revision: 1,
        consumer_id: 'mcp.amap',
        original_message_id: ordOwnerMsg.id,
        target_conversation_id: 'ord-dm',
      }),
    ).toMatchObject({ authorized: false, reason: 'owner_direct_chat_unavailable' });

    // Agent deletion purges credential_requests, credential_slot_sequences, credential_clear_operations, and agent_credential_wakeups.
    db.prepare(
      `INSERT INTO agent_deletions(agent_id,operation_id,request_id,owner_id,node_id,node_epoch,revision,profile_version,state)
       VALUES('ord','del-ord','req-del-ord','o1','n',1,1,1,'deleting')`,
    ).run();
    const op = db.prepare("SELECT * FROM agent_deletions WHERE operation_id='del-ord'").get() as Record<string, unknown>;
    reportAgentDeletion(ctx, op, { state: 'deleted' });
    expect(db.prepare('SELECT COUNT(*) AS c FROM credential_requests WHERE agent_id=?').get('ord')).toEqual({ c: 0 });
    expect(db.prepare('SELECT COUNT(*) AS c FROM credential_slot_sequences WHERE agent_id=?').get('ord')).toEqual({ c: 0 });
    expect(db.prepare('SELECT COUNT(*) AS c FROM agent_credential_wakeups WHERE agent_id=?').get('ord')).toEqual({ c: 0 });
  });

  it('fences clear_operation_id idempotently without expiring newer cards and redacts revoked PA conversations on observations()', async () => {
    const { service, credSvc, ctx, principal, args, ownerGroupMsg, ownerUser } = setupCredentialRequestsFixture();

    // Card #1 issued from group message -> placed in PA's owner DM.
    const card1 = credSvc.create(principal, {
      ...args,
      lifecycle_revision: 1,
      consumer_id: 'mcp.amap',
      credential_slot: 'api_key',
      delivery_mode: 'mcp',
      target_display: 'https://mcp.amap.com/mcp',
      target_binding: AMAP_MCP_BINDING,
      title: '高德 Key',
      description: 'desc',
      fields: [{ key: 'api_key', label: 'Key', secret: true }],
      source_message_id: ownerGroupMsg.id,
    });
    expect(card1.card_seq).toBe(1);
    expect(card1.conversation_id).toBe('chat');

    // Clear #1 fences card_seq <= 1 and cancels card #1.
    const fence1 = credSvc.clearFence(principal, {
      ...args,
      lifecycle_revision: 1,
      consumer_id: 'mcp.amap',
      credential_slot: 'api_key',
      clear_operation_id: 'clear-op-1',
      snapshot_card_seq: 1,
      is_retry: false,
    });
    expect(fence1).toEqual({ clear_seq: 1, cleared_through_card_seq: 1 });
    expect(ctx.messaging.message(card1.message_id).credential_requests![0]!.status).toBe('cancelled');

    // Card #2 created AFTER clear #1 gets card_seq = 2.
    const card2 = credSvc.create(principal, {
      ...args,
      lifecycle_revision: 1,
      consumer_id: 'mcp.amap',
      credential_slot: 'api_key',
      delivery_mode: 'mcp',
      target_display: 'https://mcp.amap.com/mcp',
      target_binding: AMAP_MCP_BINDING,
      title: '高德 Key',
      description: 'desc',
      fields: [{ key: 'api_key', label: 'Key', secret: true }],
      source_message_id: ownerGroupMsg.id,
    });
    expect(card2.card_seq).toBe(2);

    // Replaying clear-op-1 returns original fence (1, 1) and does NOT expire card #2.
    const replayFence1 = credSvc.clearFence(principal, {
      ...args,
      lifecycle_revision: 1,
      consumer_id: 'mcp.amap',
      credential_slot: 'api_key',
      clear_operation_id: 'clear-op-1',
      snapshot_card_seq: 1,
      is_retry: true,
    });
    expect(replayFence1).toEqual({ clear_seq: 1, cleared_through_card_seq: 1, idempotent: true });
    expect(ctx.messaging.message(card2.message_id).credential_requests![0]!.status).toBe('pending');

    // A missed first clear retried with is_retry=true after card #2 was issued returns clear_superseded_by_newer_card.
    const missedRetry = credSvc.clearFence(principal, {
      ...args,
      lifecycle_revision: 1,
      consumer_id: 'mcp.amap',
      credential_slot: 'api_key',
      clear_operation_id: 'clear-op-missed',
      snapshot_card_seq: 1,
      is_retry: true,
    });
    expect(missedRetry).toMatchObject({ error_code: 'clear_superseded_by_newer_card' });
    expect(ctx.messaging.message(card2.message_id).credential_requests![0]!.status).toBe('pending');

    // Verify card #2, then EXCLUDE 'grp' before PA reads observations().
    ctx.gateway.request = vi.fn(async () => ({ status: 'verified' })) as never;
    await credSvc.submit(ownerUser, card2.request_id, {
      credential_key_id: 'sha256:key-v1',
      envelope: makeDummyEnvelope(),
    });

    const policyBefore = service.policy('binding');
    service.updatePolicy('o1', { expected_revision: policyBefore.revision, excluded_conversation_ids: ['grp'] });

    // Live observations() delivers the wakeup with conversation_id=NULL, flags false, and strips revoked refs.
    const obs = service.observations(principal, args);
    const wake = obs.items.find(item => item.kind === 'credential.handoff.resolved');
    expect(wake).toBeDefined();
    expect(wake!.conversation_id).toBeNull();
    expect(wake!.payload.target_conversation_still_allowed).toBe(false);
    expect(wake!.payload.original_request_still_authorized).toBe(false);
    expect(wake!.payload.target_conversation_target).toBeUndefined();
    expect(wake!.payload.original_message_id).toBeUndefined();
    expect(wake!.payload.fallback_owner_target).toBe('conversation:chat');

    // Acknowledge succeeds cleanly without 409 deadlock.
    expect(service.acknowledge(principal, { ...args, event_ids: [wake!.event_id], stage: 'processed' })).toMatchObject({
      stage: 'processed',
    });

    // Live resumeCheck denies continuing to excluded group.
    const check = credSvc.resumeCheck(principal, {
      ...args,
      lifecycle_revision: 1,
      consumer_id: 'mcp.amap',
      original_message_id: ownerGroupMsg.id,
      target_conversation_id: 'grp',
    });
    expect(check).toMatchObject({ authorized: false, reason: 'source_read_revoked' });
  });
});
