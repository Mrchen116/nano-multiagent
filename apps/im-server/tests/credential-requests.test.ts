import { describe, expect, it, vi } from 'vitest';
import { CredentialRequestsService } from '../src/credential-requests.js';
import { reportAgentDeletion } from '../src/agent-deletion.js';
import { personalFixture } from './personal-fixture.js';

function makeDummyEnvelope() {
  return {
    version: 1 as const,
    algorithm: 'X25519-HKDF-SHA256-AES-256-GCM' as const,
    ephemeral_public_key: Buffer.alloc(32, 1).toString('base64'),
    salt: Buffer.alloc(32, 2).toString('base64'),
    nonce: Buffer.alloc(12, 3).toString('base64'),
    ciphertext: Buffer.alloc(48, 4).toString('base64'),
  };
}

const AMAP_MCP_BINDING = {
  kind: 'mcp_http' as const,
  origin: 'https://mcp.amap.com',
  path_prefix: '/mcp',
};

const CLI_BINDING = {
  kind: 'cli' as const,
  command: 'node',
  args_prefix: ['/opt/skills/ctrip-query.mjs'],
  delivery: 'env' as const,
  env_names: ['CTRIP_API_KEY'],
};

describe('IM CredentialRequestsService: unified PA + ordinary Agent cards, monotonic fencing, wakeups, and purge', () => {
  function setup() {
    const f = personalFixture();
    const credSvc = new CredentialRequestsService(f.ctx);
    f.ctx.credentialRequests = credSvc;
    const at = new Date().toISOString();
    f.db
      .prepare(
        "INSERT INTO node_credential_keys(node_id, owner_id, key_id, algorithm, public_key, updated_at) VALUES('n','o1','sha256:key-v1','X25519-HKDF-SHA256-AES-256-GCM','pub-v1',?)",
      )
      .run(at);

    // Seed PA DM message and PA group messages (owner & non-owner).
    const ownerDmMsg = f.ctx.messaging.insertMessage('chat', 'u1', 'user', '帮我查路线', [], 'k-dm-1', 'completed');
    f.db.prepare("INSERT INTO conversations(id,title,type,created_at) VALUES('grp','Team','group',?)").run(at);
    for (const uid of ['u1', 'u2', 'a1']) {
      f.db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('grp',?)").run(uid);
    }
    const ownerGroupMsg = f.ctx.messaging.insertMessage('grp', 'u1', 'user', '<mention type="user" target_id="a1" /> 查高德', [], 'k-grp-1', 'completed');
    const nonOwnerGroupMsg = f.ctx.messaging.insertMessage('grp', 'u2', 'user', '<mention type="user" target_id="a1" /> 帮我配 Key', [], 'k-grp-2', 'completed');

    // Seed an ordinary Agent ('ord') owned by 'o1' on node 'n', with:
    // - 1:1 owner direct chat ('ord-dm')
    // - 1:1 non-owner direct chat ('ord-other-dm')
    // - group chat ('ord-grp')
    f.db
      .prepare(
        `INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,tool_allowlist_json,workspace_root,work_mode,created_at,updated_at)
         VALUES('ord','o1','n','Coder Agent','[]','/tmp','single_thread',?,?)`,
      )
      .run(at, at);
    const ordUser = f.ctx.messaging.agentUser('ord');
    f.db.prepare("INSERT INTO conversations(id,title,type,created_at) VALUES('ord-dm','Coder DM','direct',?)").run(at);
    for (const uid of ['u1', ordUser.id]) {
      f.db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('ord-dm',?)").run(uid);
    }
    f.db.prepare("INSERT INTO conversations(id,title,type,created_at) VALUES('ord-other-dm','Other DM','direct',?)").run(at);
    for (const uid of ['u2', ordUser.id]) {
      f.db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('ord-other-dm',?)").run(uid);
    }
    f.db.prepare("INSERT INTO conversations(id,title,type,created_at) VALUES('ord-grp','Coder Group','group',?)").run(at);
    for (const uid of ['u1', 'u2', ordUser.id]) {
      f.db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('ord-grp',?)").run(uid);
    }

    const ordOwnerMsg = f.ctx.messaging.insertMessage('ord-dm', 'u1', 'user', '连接高德 MCP', [], 'k-ord-1', 'completed');
    const ordOtherMsg = f.ctx.messaging.insertMessage('ord-other-dm', 'u2', 'user', '帮我配 Key', [], 'k-ord-2', 'completed');
    const ordGroupMsg = f.ctx.messaging.insertMessage('ord-grp', 'u1', 'user', '群里配 Key', [], 'k-ord-3', 'completed');

    const ownerUser = { id: 'u1', owner_id: 'o1' };
    const otherUser = { id: 'u2', owner_id: 'o2' };
    return {
      ...f,
      credSvc,
      ownerDmMsg,
      ownerGroupMsg,
      nonOwnerGroupMsg,
      ordOwnerMsg,
      ordOtherMsg,
      ordGroupMsg,
      ownerUser,
      otherUser,
    };
  }

  it('supports PA generic dual-field cards, idempotent reuse, 422 preserve-pending, verified wakeup, and 409 convergence', async () => {
    const { service, credSvc, ctx, principal, args, ownerDmMsg, nonOwnerGroupMsg, ownerUser, otherUser } = setup();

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

  it('supports ordinary Agents strictly in 1:1 owner DMs with durable agent_credential_wakeups read/ack and blocks groups/non-owners', async () => {
    const { credSvc, ctx, db, principal, ordOwnerMsg, ordOtherMsg, ordGroupMsg, ownerUser, otherUser } = setup();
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
    const { service, credSvc, ctx, principal, args, ownerGroupMsg, ownerUser } = setup();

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
