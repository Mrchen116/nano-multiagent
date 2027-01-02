import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { cancelChatRelay } from '../src/collaboration.js';
import { openDatabase } from '../src/db.js';
import { seedTeamEnv } from './group-failure-notice-dedupe.helpers.js';

it.each([false, true])(
  'keeps cancellation when receipts cross a scope change (node confirmed skip: %s)',
  async (skipped) => {
    const { app, db, ts } = await seedTeamEnv();
    try {
      const gateway = app.im.gateway;
      const message = app.im.messaging.insertMessage(
        'c_grp',
        'u_owner',
        'user',
        'before scope change',
        [],
        null,
        'pending',
      );
      const payload = { agent_id: 'agent_b', message, metadata: { agent_receipt: true } };
      db.prepare(
        `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
       VALUES('relay',?,'c_grp','node-1',?,'key','sent',?,?)`,
      ).run(message.id, JSON.stringify(payload), ts, ts);
      const relay = () => db.prepare("SELECT * FROM relay_tasks WHERE relay_task_id='relay'").get()!;
      cancelChatRelay(db, relay(), 'agent_b', skipped);
      const receipt = db.prepare("SELECT status FROM message_receipts WHERE message_id=? AND recipient_id='u_agent_b'");
      expect(receipt.get(message.id)).toBeUndefined();
      for (const [delivery_status, expected] of [
        ['sent', 1],
        ['read', 2],
        ['sent', 2],
      ] as const) {
        const reply = await gateway.handle(gateway.nodes.get('node-1')!, 'node.delivery_receipt', {
          node_id: 'node-1',
          relay_task_id: 'relay',
          delivery_status,
        });
        expect(reply).toMatchObject({ type: 'ack', payload: { relay_task_id: 'relay' } });
        expect(relay()).toMatchObject({ status: 'cancelled', receipt_detail: 'collaboration_scope' });
        if (skipped) expect(receipt.get(message.id)).toBeUndefined();
        else expect(receipt.get(message.id)?.status).toBe(expected);
      }
    } finally {
      await app.close();
    }
  },
);

it('settles passive unaddressed group relays to completed on sent without breaking read receipts or addressed attention=1 tracking (OPT-14 Part 2)', async () => {
  const { app, db, ts } = await seedTeamEnv();
  try {
    const gateway = app.im.gateway;
    const nodeConn = gateway.nodes.get('node-1')!;
    const receiptStage = db.prepare("SELECT status FROM message_receipts WHERE message_id=? AND recipient_id='u_agent_b'");
    const relayRow = (id: string) =>
      db.prepare('SELECT status, receipt_status, receipt_detail FROM relay_tasks WHERE relay_task_id=?').get(id) as {
        status: string;
        receipt_status: string | null;
        receipt_detail: string | null;
      };

    // 1. Passive unaddressed group message (attention=0): 'sent' settles relay_tasks to 'completed'
    //    while still advancing message_receipts 0 -> 1 ('received') and allowing later 'read' -> 2!
    const passiveMsg = app.im.messaging.insertMessage('c_grp', 'u_owner', 'user', 'group chatter', [], null, 'pending');
    const passivePayload = {
      agent_id: 'agent_b',
      message: passiveMsg,
      metadata: {
        conversation_type: 'group',
        mentioned_agent_ids: [],
        agent_receipt: true,
        addressed_to_agent: false,
      },
    };
    db.prepare(
      `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
       VALUES('relay-passive',?,'c_grp','node-1',?,'key-passive','queued',?,?)`,
    ).run(passiveMsg.id, JSON.stringify(passivePayload), ts, ts);

    await gateway.handle(nodeConn, 'node.delivery_receipt', {
      node_id: 'node-1',
      relay_task_id: 'relay-passive',
      delivery_status: 'accepted',
    });
    expect(relayRow('relay-passive')).toMatchObject({ status: 'accepted', receipt_status: 'accepted' });

    await gateway.handle(nodeConn, 'node.delivery_receipt', {
      node_id: 'node-1',
      relay_task_id: 'relay-passive',
      delivery_status: 'sent',
    });
    expect(relayRow('relay-passive')).toEqual({
      status: 'completed',
      receipt_status: 'sent',
      receipt_detail: 'passive_observed',
    });
    expect(receiptStage.get(passiveMsg.id)).toEqual({ status: 1 });

    // A later explicit inbox(action="read") STILL advances message_receipts from 1 -> 2.
    await gateway.handle(nodeConn, 'node.delivery_receipt', {
      node_id: 'node-1',
      relay_task_id: 'relay-passive',
      delivery_status: 'read',
    });
    expect(receiptStage.get(passiveMsg.id)).toEqual({ status: 2 });
    expect(relayRow('relay-passive').status).toBe('completed');

    // 1b. If the Agent actually opened that passive message and later crashed, the subsequent
    //     'failed' receipt MUST NOT be swallowed: it transitions relay to 'failed' and degrades
    //     agent_health without posting a noisy public failure notice.
    const passiveFailMsg = app.im.messaging.insertMessage('c_grp', 'u_owner', 'user', 'passive then crash', [], null, 'pending');
    db.prepare(
      `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
       VALUES('relay-passive-fail',?,'c_grp','node-1',?,'key-passive-fail','queued',?,?)`,
    ).run(
      passiveFailMsg.id,
      JSON.stringify({
        agent_id: 'agent_b',
        message: passiveFailMsg,
        metadata: { conversation_type: 'group', mentioned_agent_ids: [], agent_receipt: true, addressed_to_agent: false },
      }),
      ts,
      ts,
    );
    await gateway.handle(nodeConn, 'node.delivery_receipt', {
      node_id: 'node-1',
      relay_task_id: 'relay-passive-fail',
      delivery_status: 'sent',
    });
    expect(relayRow('relay-passive-fail')).toEqual({
      status: 'completed',
      receipt_status: 'sent',
      receipt_detail: 'passive_observed',
    });
    await gateway.handle(nodeConn, 'node.delivery_receipt', {
      node_id: 'node-1',
      relay_task_id: 'relay-passive-fail',
      delivery_status: 'failed',
      failure_category: 'execution_failed',
      detail: 'crashed while reading passive group message',
    });
    expect(relayRow('relay-passive-fail')).toMatchObject({ status: 'failed', receipt_status: 'failed' });
    expect(db.prepare("SELECT state FROM agent_health WHERE agent_id='agent_b'").get()).toEqual({ state: 'degraded' });
    expect(
      db.prepare("SELECT 1 FROM agent_failure_notices WHERE relay_task_id='relay-passive-fail'").get(),
    ).toBeUndefined();
    db.prepare("DELETE FROM agent_health WHERE agent_id='agent_b'").run();

    // 1c. PA @owner wake in a group chat (addressed_to_owner=true, addressed_to_agent=false) MUST stay 'sent'.
    const ownerWakeMsg = app.im.messaging.insertMessage('c_grp', 'u_owner', 'user', '@owner urgent', [], null, 'pending');
    db.prepare(
      `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
       VALUES('relay-pa-owner',?,'c_grp','node-1',?,'key-pa-owner','queued',?,?)`,
    ).run(
      ownerWakeMsg.id,
      JSON.stringify({
        agent_id: 'agent_b',
        message: ownerWakeMsg,
        metadata: {
          conversation_type: 'group',
          mentioned_agent_ids: [],
          addressed_to_agent: false,
          addressed_to_owner: true,
        },
      }),
      ts,
      ts,
    );
    await gateway.handle(nodeConn, 'node.delivery_receipt', {
      node_id: 'node-1',
      relay_task_id: 'relay-pa-owner',
      delivery_status: 'sent',
    });
    expect(relayRow('relay-pa-owner')).toMatchObject({ status: 'sent', receipt_status: 'sent' });

    // 1d. Real-time task_graph system notice in a group chat (without meta.task_context) MUST stay 'sent'.
    const taskNoticeMsg = app.im.messaging.insertMessage(
      'c_grp',
      'u_owner',
      'system',
      'Task updated',
      [],
      null,
      'completed',
      { system_notice: { kind: 'task_graph', graph_id: 'g-1', change_kinds: ['node_updated'] } },
    );
    db.prepare(
      `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
       VALUES('relay-task-live',?,'c_grp','node-1',?,'key-task-live','queued',?,?)`,
    ).run(
      taskNoticeMsg.id,
      JSON.stringify({
        agent_id: 'agent_b',
        message: taskNoticeMsg,
        metadata: { conversation_type: 'group', mentioned_agent_ids: [], addressed_to_agent: false },
      }),
      ts,
      ts,
    );
    await gateway.handle(nodeConn, 'node.delivery_receipt', {
      node_id: 'node-1',
      relay_task_id: 'relay-task-live',
      delivery_status: 'sent',
    });
    expect(relayRow('relay-task-live')).toMatchObject({ status: 'sent', receipt_status: 'sent' });

    // 2. Addressed group message (attention=1 via @mention): MUST stay in status='sent' until 'completed'!
    const addressedMsg = app.im.messaging.insertMessage('c_grp', 'u_owner', 'user', '@agent_b please help', [], null, 'pending');
    const addressedPayload = {
      agent_id: 'agent_b',
      message: addressedMsg,
      metadata: {
        conversation_type: 'group',
        mentioned_agent_ids: ['agent_b'],
        agent_receipt: true,
        addressed_to_agent: true,
      },
    };
    db.prepare(
      `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
       VALUES('relay-addressed',?,'c_grp','node-1',?,'key-addressed','queued',?,?)`,
    ).run(addressedMsg.id, JSON.stringify(addressedPayload), ts, ts);

    await gateway.handle(nodeConn, 'node.delivery_receipt', {
      node_id: 'node-1',
      relay_task_id: 'relay-addressed',
      delivery_status: 'sent',
    });
    expect(relayRow('relay-addressed')).toMatchObject({ status: 'sent', receipt_status: 'sent' });
    expect(receiptStage.get(addressedMsg.id)).toEqual({ status: 1 });

    await gateway.handle(nodeConn, 'node.delivery_receipt', {
      node_id: 'node-1',
      relay_task_id: 'relay-addressed',
      delivery_status: 'completed',
    });
    expect(relayRow('relay-addressed')).toMatchObject({ status: 'completed', receipt_status: 'completed' });

    // 3. Legacy DM relay omitting metadata.conversation_type: MUST stay 'sent' so subsequent 'failed' degrades health.
    db.prepare("INSERT INTO conversations(id,title,type,creator_id,created_at) VALUES('c_dm_legacy','DM','direct','u_owner',?)").run(ts);
    const dmMsg = app.im.messaging.insertMessage('c_dm_legacy', 'u_owner', 'user', 'legacy dm', [], null, 'pending');
    db.prepare(
      `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
       VALUES('relay-dm-legacy',?,'c_dm_legacy','node-1',?,'key-dm-legacy','queued',?,?)`,
    ).run(dmMsg.id, JSON.stringify({ agent_id: 'agent_b', message: dmMsg, metadata: { agent_receipt: true } }), ts, ts);

    await gateway.handle(nodeConn, 'node.delivery_receipt', {
      node_id: 'node-1',
      relay_task_id: 'relay-dm-legacy',
      delivery_status: 'sent',
    });
    expect(relayRow('relay-dm-legacy')).toMatchObject({ status: 'sent', receipt_status: 'sent' });

    await gateway.handle(nodeConn, 'node.delivery_receipt', {
      node_id: 'node-1',
      relay_task_id: 'relay-dm-legacy',
      delivery_status: 'failed',
      failure_category: 'execution_failed',
      detail: 'legacy dm failed',
    });
    expect(relayRow('relay-dm-legacy')).toMatchObject({ status: 'failed', receipt_status: 'failed' });
    expect(db.prepare("SELECT state FROM agent_health WHERE agent_id='agent_b'").get()).toEqual({ state: 'degraded' });

    // Reset health before testing failure_bounce group relay.
    db.prepare("DELETE FROM agent_health WHERE agent_id='agent_b'").run();

    // 4. failure_bounce group relay: MUST NOT settle as passive on 'sent'; subsequent 'failed' marks health degraded.
    const bounceMsg = app.im.messaging.insertMessage('c_grp', 'u_owner', 'system', 'Agent failed notice', [], null, 'completed');
    const bouncePayload = {
      agent_id: 'agent_b',
      message: bounceMsg,
      metadata: {
        conversation_type: 'group',
        mentioned_agent_ids: [],
        addressed_to_agent: true,
        failure_bounce: true,
      },
    };
    db.prepare(
      `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
       VALUES('relay-bounce',?,'c_grp','node-1',?,'failure-bounce:agent_b:1','queued',?,?)`,
    ).run(bounceMsg.id, JSON.stringify(bouncePayload), ts, ts);

    await gateway.handle(nodeConn, 'node.delivery_receipt', {
      node_id: 'node-1',
      relay_task_id: 'relay-bounce',
      delivery_status: 'sent',
    });
    expect(relayRow('relay-bounce')).toMatchObject({ status: 'sent', receipt_status: 'sent' });

    await gateway.handle(nodeConn, 'node.delivery_receipt', {
      node_id: 'node-1',
      relay_task_id: 'relay-bounce',
      delivery_status: 'failed',
      failure_category: 'execution_failed',
      detail: 'bounce turn failed',
    });
    expect(relayRow('relay-bounce')).toMatchObject({ status: 'failed', receipt_status: 'failed' });
    expect(db.prepare("SELECT state FROM agent_health WHERE agent_id='agent_b'").get()).toEqual({ state: 'degraded' });
  } finally {
    await app.close();
  }
});

it('migrates pre-existing stuck passive sent relays to completed while leaving addressed and task_context relays intact', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nano-im-passive-mig-'));
  const dbPath = join(dir, 'im.sqlite3');
  try {
    const db1 = openDatabase(dbPath);
    const ts = new Date().toISOString();
    db1.prepare("DELETE FROM schema_migrations WHERE version='settle-passive-sent-relays-v1'").run();
    db1.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('u1','alice','Alice','o1',?,'active')").run(ts);
    db1.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status,last_heartbeat_at,created_at) VALUES('n1','o1','n1','online',?,?)").run(ts, ts);
    db1.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,tool_allowlist_json,workspace_root,work_mode,created_at,updated_at) VALUES('g1','o1','n1','G1','[]','/tmp','global',?,?)").run(ts, ts);
    db1.prepare("INSERT INTO conversations(id,title,type,creator_id,created_at) VALUES('c_grp','Grp','group','u1',?)").run(ts);
    db1.prepare("INSERT INTO conversations(id,title,type,creator_id,created_at) VALUES('c_dm','DM','direct','u1',?)").run(ts);
    db1.prepare("INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,delivery_status,created_at) VALUES('m_passive','c_grp','u1','user','hi','completed',?)").run(ts);
    db1.prepare("INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,delivery_status,created_at) VALUES('m_addr','c_grp','u1','user','@g1 hi','completed',?)").run(ts);
    db1.prepare("INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,delivery_status,created_at) VALUES('m_ctx','c_grp','u1','system','ctx','completed',?)").run(ts);
    db1.prepare("INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,delivery_status,created_at) VALUES('m_dm_legacy','c_dm','u1','user','dm hi','completed',?)").run(ts);
    db1.prepare("INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,delivery_status,created_at) VALUES('m_bounce','c_grp','u1','system','bounce','completed',?)").run(ts);
    db1.prepare("INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,delivery_status,created_at) VALUES('m_pa_owner','c_grp','u1','user','@owner hi','completed',?)").run(ts);
    db1.prepare(
      "INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,delivery_status,system_notice_json,created_at) VALUES('m_task_live','c_grp','u1','system','task update','completed',?,?)",
    ).run(JSON.stringify({ kind: 'task_graph', graph_id: 'g-1' }), ts);

    const ins = db1.prepare(
      "INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,receipt_status,created_at,updated_at) VALUES(?,?,?,?,?,?,'sent','sent',?,?)",
    );
    ins.run('r_passive', 'm_passive', 'c_grp', 'n1', JSON.stringify({ agent_id: 'g1', metadata: { conversation_type: 'group', mentioned_agent_ids: [] } }), 'k1', ts, ts);
    ins.run('r_addr', 'm_addr', 'c_grp', 'n1', JSON.stringify({ agent_id: 'g1', metadata: { conversation_type: 'group', mentioned_agent_ids: ['g1'] } }), 'k2', ts, ts);
    ins.run('r_ctx', 'm_ctx', 'c_grp', 'n1', JSON.stringify({ agent_id: 'g1', metadata: { conversation_type: 'group', task_context: true, context_only: true } }), 'k3', ts, ts);
    ins.run('r_dm_legacy', 'm_dm_legacy', 'c_dm', 'n1', JSON.stringify({ agent_id: 'g1', metadata: {} }), 'k4', ts, ts);
    ins.run('r_bounce', 'm_bounce', 'c_grp', 'n1', JSON.stringify({ agent_id: 'g1', metadata: { conversation_type: 'group', failure_bounce: true, addressed_to_agent: true } }), 'failure-bounce:g1:1', ts, ts);
    ins.run('r_pa_owner', 'm_pa_owner', 'c_grp', 'n1', JSON.stringify({ agent_id: 'g1', metadata: { conversation_type: 'group', addressed_to_agent: false, addressed_to_owner: true } }), 'k6', ts, ts);
    ins.run('r_task_live', 'm_task_live', 'c_grp', 'n1', JSON.stringify({ agent_id: 'g1', metadata: { conversation_type: 'group', addressed_to_agent: false } }), 'k7', ts, ts);
    db1.close();

    const db2 = openDatabase(dbPath);
    try {
      const statusOf = (id: string) =>
        db2.prepare('SELECT status, receipt_status, receipt_detail FROM relay_tasks WHERE relay_task_id=?').get(id);
      expect(statusOf('r_passive')).toEqual({ status: 'completed', receipt_status: 'sent', receipt_detail: 'passive_observed' });
      expect(statusOf('r_addr')).toEqual({ status: 'sent', receipt_status: 'sent', receipt_detail: null });
      expect(statusOf('r_ctx')).toEqual({ status: 'sent', receipt_status: 'sent', receipt_detail: null });
      expect(statusOf('r_dm_legacy')).toEqual({ status: 'sent', receipt_status: 'sent', receipt_detail: null });
      expect(statusOf('r_bounce')).toEqual({ status: 'sent', receipt_status: 'sent', receipt_detail: null });
      expect(statusOf('r_pa_owner')).toEqual({ status: 'sent', receipt_status: 'sent', receipt_detail: null });
      expect(statusOf('r_task_live')).toEqual({ status: 'sent', receipt_status: 'sent', receipt_detail: null });
    } finally {
      db2.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
