import { describe, expect, it } from 'vitest';
import { createServer } from '../src/server.js';
import { one } from '../src/context.js';

function fakeWs() {
  const sent: Record<string, unknown>[] = [];
  return {
    readyState: 1,
    OPEN: 1,
    sent,
    send(raw: string) {
      sent.push(JSON.parse(raw));
    },
    close() {},
  };
}

describe('feat-926: Agent health, attributed failure notices, privacy projection, bounce, and retry', () => {
  it('manages agent health, keeps sender message completed on global failure, projects privacy by owner, bounces once per epoch, and supports idempotent owner retry', async () => {
    const app = await createServer({ dbPath: ':memory:', jwtSecret: 'test-secret', publicUrl: 'https://im.example.test' });
    const db = app.im.db;
    const ts = new Date().toISOString();

    // Seed Owner (u_owner) + Teammate (u_peer) + Node + 2 global agents (pa & health)
    db.prepare(
      "INSERT INTO users(id,username,display_name,owner_id,password_hash,created_at,membership_status,personal_space_enabled) VALUES('u_owner','owner','Owner','u_owner','hash',?,'active',1)",
    ).run(ts);
    db.prepare(
      "INSERT INTO users(id,username,display_name,owner_id,password_hash,created_at,membership_status,personal_space_enabled) VALUES('u_peer','peer','Peer','u_peer','hash',?,'active',1)",
    ).run(ts);
    db.prepare(
      "INSERT INTO nodes(node_id,owner_id,node_name,status,last_heartbeat_at,agent_count,version,relay_enabled,reporting_enabled) VALUES('node-1','u_owner','Mac Mini','online',?,2,'1.0',1,1)",
    ).run(ts);
    db.prepare(
      "INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('node-1','u_owner',1)",
    ).run();
    db.prepare(
      "INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('u_pa','agent:pa','Personal Agent','u_owner',?,'active'),('u_health','agent:health','家庭健康助手','u_owner',?,'active')",
    ).run(ts, ts);
    db.prepare(
      "INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,collaboration_scope,space_id,created_at,updated_at) VALUES('pa','u_owner','node-1','Personal Agent','global','team','company:default',?,?),('health','u_owner','node-1','家庭健康助手','global','team','company:default',?,?)",
    ).run(ts, ts, ts, ts);

    // Direct chat between health & pa + group chat with owner, peer, and pa
    db.prepare(
      "INSERT INTO conversations(id,title,type,owner_id,creator_id,space_id,visibility,created_at) VALUES('c_dm','家庭健康助手','direct','u_owner','u_pa','company:default','private',?),('c_grp','Team','group','u_owner','u_owner','company:default','private',?)",
    ).run(ts, ts);
    db.prepare(
      "INSERT INTO conversation_participants(conversation_id,user_id) VALUES('c_dm','u_pa'),('c_dm','u_health'),('c_grp','u_owner'),('c_grp','u_peer'),('c_grp','u_pa')",
    ).run();

    const conn = {
      node_id: 'node-1',
      owner_id: 'u_owner',
      node_epoch: 1,
      registered: true,
      socket: fakeWs() as unknown as import('ws').WebSocket,
      agents: new Set(['pa', 'health']),
    };
    app.im.gateway.nodes.set('node-1', conn as never);

    // Attach owner & peer browser sockets to verify real-time per-recipient privacy projection
    const ownerWs = fakeWs();
    const peerWs = fakeWs();
    app.im.gateway.browsers.add({ socket: ownerWs as never, userId: 'u_owner', sessionId: 's_owner', cursor: 0, ready: true } as never);
    app.im.gateway.browsers.add({ socket: peerWs as never, userId: 'u_peer', sessionId: 's_peer', cursor: 0, ready: true } as never);
    // Stub validBrowserSessionIds for unit test sockets
    app.im.gateway.validBrowserSessionIds = () => new Set(['s_owner', 's_peer']);

    // 1. Agent health report (degraded) -> broadcasts owner full vs peer desensitized
    await app.im.gateway.handle(conn as never, 'agent.health.report', {
      node_id: 'node-1',
      agent_id: 'pa',
      state: 'degraded',
      failure_category: 'model_unavailable',
      failed_model: 'claude-opus-5-5',
      turn_id: '2793',
      detail: '503 No available accounts',
    });

    const ownerStatusEvent = ownerWs.sent.find(e => e.event_type === 'agent.status_changed');
    const peerStatusEvent = peerWs.sent.find(e => e.event_type === 'agent.status_changed');
    expect(ownerStatusEvent).toBeDefined();
    expect(peerStatusEvent).toBeDefined();
    expect((ownerStatusEvent!.data as { health?: { failed_model?: string; detail?: string } }).health?.failed_model).toBe('claude-opus-5-5');
    expect((ownerStatusEvent!.data as { health?: { detail?: string } }).health?.detail).toContain('503');
    expect((peerStatusEvent!.data as { health?: { state?: string; failure_category?: string; failed_model?: string; detail?: string } }).health).toMatchObject({
      state: 'degraded',
      failure_category: 'model_unavailable',
    });
    expect((peerStatusEvent!.data as { health?: Record<string, unknown> }).health?.failed_model).toBeUndefined();
    expect((peerStatusEvent!.data as { health?: Record<string, unknown> }).health?.detail).toBeUndefined();

    // 2. Synchronous recipient_status when health sends to degraded pa
    const pubReceipt = app.im.messaging.publishAgent(
      { kind: 'gateway', node_id: 'node-1', owner_id: 'u_owner' },
      'health',
      'op-1',
      { to: 'conversation:c_dm', text: '请补发附件' },
    );
    expect(pubReceipt.recipient_status).toBe('degraded');
    expect(pubReceipt.recipient_health_category).toBe('model_unavailable');

    const initialRelay = one(db, 'SELECT * FROM relay_tasks WHERE message_id=? AND idempotency_key LIKE ?', pubReceipt.message_id, 'agent-dm:%')!;
    expect(initialRelay).toBeDefined();

    // 3. PA reports node.delivery_receipt(failed) -> original message stays 'completed', durable notice created, bounce sent ONLY to health
    const raw = '503 No available accounts\n  Bearer test-fixture ' + 'x'.repeat(300) + '\n  actual cause';
    await app.im.gateway.handle(conn as never, 'node.delivery_receipt', {
      node_id: 'node-1',
      relay_task_id: initialRelay.relay_task_id,
      delivery_status: 'failed',
      failure_category: 'model_unavailable',
      failed_model: 'claude-opus-5-5',
      turn_id: '2793',
      detail: raw,
    });

    const originalMsgRow = one(db, 'SELECT delivery_status FROM messages WHERE id=?', pubReceipt.message_id)!;
    expect(originalMsgRow.delivery_status).toBe('completed');

    const noticeRow = one(db, 'SELECT * FROM agent_failure_notices WHERE relay_task_id=?', initialRelay.relay_task_id)!;
    expect(noticeRow).toBeDefined();
    const storedNoticeMsg = one(db, 'SELECT content, system_notice_json FROM messages WHERE id=?', noticeRow.notice_message_id)!;
    // FTS / preview content must NEVER contain model name or raw error
    expect(storedNoticeMsg.content).not.toContain('claude-opus-5-5');
    expect(storedNoticeMsg.content).not.toContain('503');
    expect(storedNoticeMsg.content).toContain('Personal Agent');

    // Privacy projection: owner sees full notice + can_retry=true; peer sees desensitized + can_retry=false
    const ownerView = app.im.messaging.records.senderView(app.im.messaging.message(noticeRow.notice_message_id), 'u_owner');
    const peerView = app.im.messaging.records.senderView(app.im.messaging.message(noticeRow.notice_message_id), 'u_peer');
    expect(ownerView.system_notice).toMatchObject({detail: raw});
    expect((ownerView.system_notice as Record<string, unknown>).failed_model).toBe('claude-opus-5-5');
    expect((ownerView.system_notice as Record<string, unknown>).can_retry).toBe(true);
    expect((peerView.system_notice as Record<string, unknown>).failed_model).toBeUndefined();
    expect((peerView.system_notice as Record<string, unknown>).detail).toBeUndefined();
    expect((peerView.system_notice as Record<string, unknown>).can_retry).toBe(false);

    // A sibling Agent shares the human's owner_id, not the right to inspect or retry failures.
    const sibling = app.im.messaging.records.senderView(app.im.messaging.message(noticeRow.notice_message_id), 'u_health');
    const preview = (id: string) => app.im.messaging.conversations(id).find(c => c.id === 'c_dm')?.last_message_system_notice;
    for (const summary of [sibling.system_notice, preview('u_health'), preview('u_owner')]) {
      expect(summary).toMatchObject({ failure_category: 'model_unavailable', can_retry: false });
      expect(summary).not.toHaveProperty('detail');
      expect(summary).not.toHaveProperty('failed_model');
      expect(summary).not.toHaveProperty('turn_id');
    }
    const siblingUser = {kind:'user', ...one(db, "SELECT * FROM users WHERE id='u_health'")!};
    expect(() => app.im.messaging.retryFailedProcessing(siblingUser, 'c_dm', noticeRow.notice_message_id)).toThrow();

    // Bounce relay: created ONLY for 'health', NEVER for 'pa', payload strictly desensitized
    const bounceRelays = db
      .prepare("SELECT * FROM relay_tasks WHERE idempotency_key LIKE 'failure-bounce:%'")
      .all() as { payload_json: string }[];
    expect(bounceRelays).toHaveLength(1);
    const bouncePayload = JSON.parse(bounceRelays[0]!.payload_json);
    expect(bouncePayload.agent_id).toBe('health');
    expect(bouncePayload.metadata.addressed_to_agent).toBe(true);
    expect(bouncePayload.message.system_notice.failed_model).toBeUndefined();
    expect(bouncePayload.message.system_notice.detail).toBeUndefined();

    // 4. Second failure during the same unbroken degraded epoch does NOT create a duplicate bounce relay
    const pubReceipt2 = app.im.messaging.publishAgent(
      { kind: 'gateway', node_id: 'node-1', owner_id: 'u_owner' },
      'health',
      'op-2',
      { to: 'conversation:c_dm', text: '再问一次' },
    );
    const secondRelay = one(db, 'SELECT * FROM relay_tasks WHERE message_id=?', pubReceipt2.message_id)!;
    await app.im.gateway.handle(conn as never, 'node.delivery_receipt', {
      node_id: 'node-1',
      relay_task_id: secondRelay.relay_task_id,
      delivery_status: 'failed',
      failure_category: 'model_unavailable',
      detail: '503 still down',
    });
    const bounceRelaysAfterSecond = db
      .prepare("SELECT * FROM relay_tasks WHERE idempotency_key LIKE 'failure-bounce:%'")
      .all();
    expect(bounceRelaysAfterSecond).toHaveLength(1);
    expect(
      db.prepare('SELECT COUNT(*) AS n FROM agent_failure_notices WHERE conversation_id=?').get('c_dm'),
    ).toEqual({ n: 1 });
    expect(one(db, 'SELECT delivery_status FROM messages WHERE id=?', pubReceipt2.message_id)?.delivery_status).toBe('completed');

    // 5. Retry endpoint: non-owner gets 403; owner retries idempotently; retry completed converges in-place to 'recovered' & restores healthy
    const peerUser = { kind: 'user', ...one(db, 'SELECT * FROM users WHERE id=?', 'u_peer')! };
    const ownerUser = { kind: 'user', ...one(db, 'SELECT * FROM users WHERE id=?', 'u_owner')! };
    expect(() => app.im.messaging.retryFailedProcessing(peerUser, 'c_dm', noticeRow.notice_message_id)).toThrow();

    const retryingView1 = app.im.messaging.retryFailedProcessing(ownerUser, 'c_dm', noticeRow.notice_message_id);
    expect((retryingView1.system_notice as Record<string, unknown>).retry_state).toBe('retrying');
    const retryingView2 = app.im.messaging.retryFailedProcessing(ownerUser, 'c_dm', noticeRow.notice_message_id);
    expect((retryingView2.system_notice as Record<string, unknown>).retry_count).toBe(1);

    const retryRelays = db
      .prepare("SELECT * FROM relay_tasks WHERE idempotency_key LIKE 'retry:%'")
      .all() as { relay_task_id: string }[];
    expect(retryRelays).toHaveLength(1);

    // A newer healthy report is sent first on reconnect. Late relay failures still update the card.
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    await app.im.gateway.handle(conn as never, 'agent.health.report', {
      node_id:'node-1',agent_id:'pa',state:'healthy',occurred_at:at(20_000),
    });
    // Retry fails once -> updates notice in place without creating a second notice
    await app.im.gateway.handle(conn as never, 'node.delivery_receipt', {
      node_id: 'node-1',
      relay_task_id: retryRelays[0]!.relay_task_id,
      delivery_status: 'failed',
      failure_category: 'rate_limited',
      detail: '429 rate limited\n' + raw,
      occurred_at:at(10_000),
    });
    const afterRetryFail = app.im.messaging.records.senderView(app.im.messaging.message(noticeRow.notice_message_id), 'u_owner');
    expect(afterRetryFail.system_notice).toMatchObject({detail: '429 rate limited\n' + raw});
    const receipts = db.prepare("SELECT payload_json FROM conversation_events WHERE event_type='relay.delivery_receipt'").all();
    expect(receipts.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(receipts)).not.toContain('test-fixture');
    expect((afterRetryFail.system_notice as Record<string, unknown>).retry_state).toBe('failed');
    expect((afterRetryFail.system_notice as Record<string, unknown>).failure_category).toBe('rate_limited');
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM agent_failure_notices WHERE source_message_id=?").get(pubReceipt.message_id),
    ).toEqual({ n: 1 });

    expect(one(db, 'SELECT state FROM agent_health WHERE agent_id=?', 'pa')!.state).toBe('healthy');
    // Conversely, a new failure cannot be hidden by an older successful retry.
    await app.im.gateway.handle(conn as never, 'agent.health.report', {
      node_id:'node-1',agent_id:'pa',state:'degraded',failure_category:'network_error',occurred_at:at(40_000),
    });
    app.im.messaging.retryFailedProcessing(ownerUser, 'c_dm', noticeRow.notice_message_id);
    const updatedNoticeRow = one(db, 'SELECT * FROM agent_failure_notices WHERE notice_message_id=?', noticeRow.notice_message_id)!;
    await app.im.gateway.handle(conn as never, 'node.delivery_receipt', {
      node_id: 'node-1',
      relay_task_id: updatedNoticeRow.active_retry_relay_id,
      occurred_at:at(30_000),
      delivery_status: 'completed',
    });
    const recoveredView = app.im.messaging.records.senderView(app.im.messaging.message(noticeRow.notice_message_id), 'u_owner');
    expect((recoveredView.system_notice as Record<string, unknown>).retry_state).toBe('recovered');
    expect(one(db, 'SELECT state FROM agent_health WHERE agent_id=?', 'pa')!.state).toBe('degraded');
    await app.im.gateway.handle(conn as never, 'agent.health.report', {
      node_id:'node-1',agent_id:'pa',state:'healthy',occurred_at:at(50_000),
    });
    const healthRow = one(db, 'SELECT state, consecutive_failures FROM agent_health WHERE agent_id=?', 'pa')!;
    expect(healthRow.state).toBe('healthy');
    expect(healthRow.consecutive_failures).toBe(0);

    // Verify contacts API returns null/omitted health once recovered
    await app.close();
  });
});
