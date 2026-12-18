import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db.js';
import { createServer } from '../src/server.js';
import { all, one } from '../src/context.js';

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

async function seedTeamEnv() {
  const app = await createServer({ dbPath: ':memory:', jwtSecret: 'test-secret', publicUrl: 'https://im.example.test' });
  const db = app.im.db;
  const ts = new Date().toISOString();

  db.prepare(
    `INSERT INTO users(id,username,display_name,owner_id,password_hash,created_at,membership_status,personal_space_enabled)
     VALUES('u_owner','owner','Owner','u_owner','hash',?,'active',1),
           ('u_peer','peer','Peer','u_peer','hash',?,'active',1)`,
  ).run(ts, ts);
  db.prepare(
    `INSERT INTO nodes(node_id,owner_id,node_name,status,last_heartbeat_at,agent_count,version,relay_enabled,reporting_enabled)
     VALUES('node-1','u_owner','Mac1','online',?,3,'1.0',1,1),
           ('node-2','u_peer','Mac2','online',?,1,'1.0',1,1)`,
  ).run(ts, ts);
  db.prepare(
    `INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES('node-1','u_owner',1),('node-2','u_peer',1)`,
  ).run();
  db.prepare(
    `INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status)
     VALUES('u_agent_a','agent:agent_a','Agent A','u_owner',?,'active'),
           ('u_agent_b','agent:agent_b','Agent B','u_owner',?,'active'),
           ('u_agent_d','agent:agent_d','Agent D','u_owner',?,'active'),
           ('u_pa_c','agent:pa_c','Peer PA','u_peer',?,'active')`,
  ).run(ts, ts, ts, ts);
  db.prepare(
    `INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,collaboration_scope,space_id,created_at,updated_at)
     VALUES('agent_a','u_owner','node-1','Agent A','global','team','company:default',?,?),
           ('agent_b','u_owner','node-1','Agent B','global','team','company:default',?,?),
           ('agent_d','u_owner','node-1','Agent D','global','team','company:default',?,?),
           ('pa_c','u_peer','node-2','Peer PA','global','team','company:default',?,?)`,
  ).run(ts, ts, ts, ts, ts, ts, ts, ts);

  // Conversations: Group G (all members), Group G2 (owner + agent_b), PA C private chat
  db.prepare(
    `INSERT INTO conversations(id,title,type,owner_id,creator_id,space_id,visibility,created_at)
     VALUES('c_grp','Team Group','group','u_owner','u_owner','company:default','private',?),
           ('c_grp2','Second Group','group','u_owner','u_owner','company:default','private',?),
           ('c_pa_c','Peer PA','direct','u_peer','u_peer','company:default','private',?)`,
  ).run(ts, ts, ts);
  db.prepare(
    `INSERT INTO conversation_participants(conversation_id,user_id)
     VALUES('c_grp','u_owner'),('c_grp','u_peer'),('c_grp','u_agent_a'),('c_grp','u_agent_b'),('c_grp','u_agent_d'),('c_grp','u_pa_c'),
           ('c_grp2','u_owner'),('c_grp2','u_agent_b'),
           ('c_pa_c','u_peer'),('c_pa_c','u_pa_c')`,
  ).run();
  db.prepare(
    `INSERT INTO personal_agent_bindings(binding_id,owner_id,owner_user_id,agent_id,node_id,node_epoch,conversation_id,display_name,request_key,status,created_at)
     VALUES('b_pa_c','u_peer','u_peer','pa_c','node-2',1,'c_pa_c','Peer PA','rk-c','active',?)`,
  ).run(ts);
  db.prepare("INSERT INTO pa_binding_scopes(binding_id,collaboration_scope) VALUES('b_pa_c','team')").run();
  db.prepare("INSERT INTO pa_policies(binding_id,revision,excluded_json) VALUES('b_pa_c',1,'[]')").run();

  const conn1 = {
    node_id: 'node-1',
    owner_id: 'u_owner',
    node_epoch: 1,
    registered: true,
    socket: fakeWs() as unknown as import('ws').WebSocket,
    agents: new Set(['agent_a', 'agent_b', 'agent_d']),
  };
  const conn2 = {
    node_id: 'node-2',
    owner_id: 'u_peer',
    node_epoch: 1,
    registered: true,
    socket: fakeWs() as unknown as import('ws').WebSocket,
    agents: new Set(['pa_c']),
  };
  app.im.gateway.nodes.set('node-1', conn1 as never);
  app.im.gateway.nodes.set('node-2', conn2 as never);

  const ownerWs = fakeWs();
  const peerWs = fakeWs();
  app.im.gateway.browsers.add({ socket: ownerWs as never, userId: 'u_owner', sessionId: 's_owner', cursor: 0, ready: true } as never);
  app.im.gateway.browsers.add({ socket: peerWs as never, userId: 'u_peer', sessionId: 's_peer', cursor: 0, ready: true } as never);
  app.im.gateway.validBrowserSessionIds = () => new Set(['s_owner', 's_peer']);

  return { app, db, ts, conn1, conn2, ownerWs, peerWs };
}

function noticeMessages(db: DatabaseSync, conversationId: string) {
  return all(
    db,
    `SELECT id, content, thread_root_id, system_notice_json
     FROM messages
     WHERE conversation_id=? AND sender_type='system'
       AND json_extract(system_notice_json,'$.kind')='agent_processing_failed'
     ORDER BY rowid ASC`,
    conversationId,
  );
}

describe('bugfix-1014: legacy DB upgrade for agent_failure_notices columns and indexes', () => {
  it('upgrades a pre-bugfix-1014 database cleanly via openDatabase() and creates all 3 new indexes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-im-legacy-'));
    const dbPath = join(dir, 'legacy.db');
    try {
      // Seed a legacy DB with pre-bugfix-1014 agent_failure_notices (missing thread_root_id, turn_id, health_epoch).
      const seed = new DatabaseSync(dbPath);
      seed.exec(`
        CREATE TABLE agent_failure_notices (
          relay_task_id TEXT PRIMARY KEY,
          notice_message_id TEXT NOT NULL,
          conversation_id TEXT NOT NULL,
          source_message_id TEXT NOT NULL,
          failed_agent_id TEXT NOT NULL,
          retry_count INTEGER NOT NULL DEFAULT 0,
          active_retry_relay_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO agent_failure_notices
          (relay_task_id, notice_message_id, conversation_id, source_message_id, failed_agent_id, retry_count, active_retry_relay_id, created_at, updated_at)
        VALUES
          ('legacy-relay-1', 'legacy-notice-1', 'c1', 'm1', 'agent_b', 0, NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
      `);
      seed.close();

      // openDatabase() must succeed without "no such column" errors and add columns + indexes.
      const db = openDatabase(dbPath);
      try {
        const cols = (db.prepare('PRAGMA table_info(agent_failure_notices)').all() as Array<{ name: string }>).map(c => c.name);
        expect(cols).toEqual(expect.arrayContaining(['thread_root_id', 'turn_id', 'health_epoch']));

        const legacyRow = db
          .prepare('SELECT thread_root_id, turn_id, health_epoch FROM agent_failure_notices WHERE relay_task_id=?')
          .get('legacy-relay-1') as { thread_root_id: string; turn_id: string | null; health_epoch: number | null };
        expect(legacyRow).toEqual({ thread_root_id: '', turn_id: null, health_epoch: null });

        const indexes = (
          db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as Array<{ name: string }>
        ).map(i => i.name);
        expect(indexes).toEqual(
          expect.arrayContaining([
            'agent_failure_notices_turn',
            'agent_failure_notices_epoch',
            'agent_failure_bounces_notice',
          ]),
        );
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('bugfix-1014: 4-rule group failure notice convergence pipeline', () => {
  it('Rule 1: silences unaddressed passive group messages, PA observer relays, context_only relays, and failure_bounce relays while updating health and keeping sender messages completed', async () => {
    const { app, db, ts, conn1, conn2, ownerWs } = await seedTeamEnv();
    try {
      // 1a. Unaddressed passive group message from human
      const passiveMsg = app.im.messaging.insertMessage('c_grp', 'u_owner', 'user', '大家下午好，随便聊聊', [], null, 'pending');
      db.prepare(
        `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
         VALUES('r_passive',?,'c_grp','node-1',?,'k_passive','sent',?,?)`,
      ).run(
        passiveMsg.id,
        JSON.stringify({
          agent_id: 'agent_b',
          message: passiveMsg,
          metadata: { conversation_type: 'group', addressed_to_agent: false },
        }),
        ts,
        ts,
      );

      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1',
        relay_task_id: 'r_passive',
        delivery_status: 'failed',
        failure_category: 'model_unavailable',
        failed_model: 'model-x',
        turn_id: 'turn-passive-1',
        detail: '503 upstream',
      });

      expect(one(db, 'SELECT state FROM agent_health WHERE agent_id=?', 'agent_b')?.state).toBe('degraded');
      expect(ownerWs.sent.some(e => e.event_type === 'agent.status_changed')).toBe(true);
      expect(noticeMessages(db, 'c_grp')).toHaveLength(0);
      expect(one(db, 'SELECT delivery_status FROM messages WHERE id=?', passiveMsg.id)?.delivery_status).toBe('completed');

      // 1b. PA observer relay + context_only relay
      const obsMsg = app.im.messaging.insertMessage('c_grp', 'u_owner', 'user', '旁观测试', [], null, 'pending');
      db.prepare(
        `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
         VALUES('r_obs',?,'c_grp','node-2',?,'k_obs','sent',?,?),
               ('r_ctx',?,'c_grp','node-1',?,'k_ctx','sent',?,?)`,
      ).run(
        obsMsg.id,
        JSON.stringify({
          agent_id: 'pa_c',
          message: obsMsg,
          metadata: { conversation_type: 'group', delivery: 'observer', addressed_to_agent: true },
        }),
        ts,
        ts,
        obsMsg.id,
        JSON.stringify({
          agent_id: 'agent_b',
          message: obsMsg,
          metadata: { conversation_type: 'group', context_only: true, addressed_to_agent: true },
        }),
        ts,
        ts,
      );

      await app.im.gateway.handle(conn2 as never, 'node.delivery_receipt', {
        node_id: 'node-2',
        relay_task_id: 'r_obs',
        delivery_status: 'failed',
        failure_category: 'model_unavailable',
        turn_id: 'turn-obs-1',
      });
      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1',
        relay_task_id: 'r_ctx',
        delivery_status: 'failed',
        failure_category: 'model_unavailable',
        turn_id: 'turn-ctx-1',
      });

      expect(one(db, 'SELECT state FROM agent_health WHERE agent_id=?', 'pa_c')?.state).toBe('degraded');
      expect(noticeMessages(db, 'c_grp')).toHaveLength(0);
      expect(one(db, 'SELECT delivery_status FROM messages WHERE id=?', obsMsg.id)?.delivery_status).toBe('completed');

      // 1c. failure_bounce relay failing on another global agent (shared outage) must NOT create cascading notices or reverse bounces
      const bounceNoticeMsg = app.im.messaging.insertMessage(
        'c_grp',
        'u_agent_b',
        'system',
        'Agent B 未能完成处理：模型服务暂时不可用',
        [],
        'seed-bounce-notice',
        'completed',
        {
          system_notice: {
            kind: 'agent_processing_failed',
            agent_id: 'agent_b',
            agent_display_name: 'Agent B',
            source_message_id: passiveMsg.id,
            failure_category: 'model_unavailable',
            failed_at: ts,
            retry_state: 'failed',
            notify_agent_id: 'agent_a',
          },
          publish: false,
        },
      );
      db.prepare(
        `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
         VALUES('r_bounce_fail',?,'c_grp','node-1',?,'k_bounce_fail','sent',?,?)`,
      ).run(
        bounceNoticeMsg.id,
        JSON.stringify({
          agent_id: 'agent_a',
          message: bounceNoticeMsg,
          metadata: { conversation_type: 'group', addressed_to_agent: true, failure_bounce: true },
        }),
        ts,
        ts,
      );

      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1',
        relay_task_id: 'r_bounce_fail',
        delivery_status: 'failed',
        failure_category: 'model_unavailable',
        turn_id: 'turn-bounce-1',
      });

      expect(one(db, 'SELECT state FROM agent_health WHERE agent_id=?', 'agent_a')?.state).toBe('degraded');
      expect(noticeMessages(db, 'c_grp')).toHaveLength(1); // Only the pre-seeded notice; no cascading notice created
      expect(all(db, "SELECT * FROM relay_tasks WHERE idempotency_key LIKE 'failure-bounce:%'")).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('Rule 2: coalesces multiple addressed relays in the same turn regardless of arrival order, prefers human anchor, blocks overwrite after retry_count >= 1, and isolates across threads/conversations', async () => {
    const { app, db, ts, conn1, ownerWs } = await seedTeamEnv();
    try {
      // 2a. Order M1 (older) -> M2 (newer) in same turn -> 1 notice anchored to M2 + message.reconciled emitted
      const m1 = app.im.messaging.insertMessage('c_grp', 'u_owner', 'user', '@Agent B 第一条', [], null, 'pending');
      const m2 = app.im.messaging.insertMessage('c_grp', 'u_owner', 'user', '@Agent B 第二条', [], null, 'pending');
      db.prepare('UPDATE messages SET created_at=? WHERE id=?').run('2026-12-18T01:00:01.000Z', m1.id);
      db.prepare('UPDATE messages SET created_at=? WHERE id=?').run('2026-12-18T01:00:02.000Z', m2.id);
      db.prepare(
        `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
         VALUES('r_m1',?,'c_grp','node-1',?,'k_m1','sent',?,?),
               ('r_m2',?,'c_grp','node-1',?,'k_m2','sent',?,?)`,
      ).run(
        m1.id, JSON.stringify({ agent_id: 'agent_b', message: m1, metadata: { conversation_type: 'group', addressed_to_agent: true } }), ts, ts,
        m2.id, JSON.stringify({ agent_id: 'agent_b', message: m2, metadata: { conversation_type: 'group', addressed_to_agent: true } }), ts, ts,
      );

      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1',
        relay_task_id: 'r_m1',
        delivery_status: 'failed',
        failure_category: 'model_unavailable',
        failed_model: 'm-a',
        turn_id: 'turn-1',
      });
      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1',
        relay_task_id: 'r_m2',
        delivery_status: 'failed',
        failure_category: 'model_unavailable',
        failed_model: 'm-a',
        turn_id: 'turn-1',
      });

      const notices1 = noticeMessages(db, 'c_grp');
      expect(notices1).toHaveLength(1);
      const noticeRow1 = one(db, 'SELECT * FROM agent_failure_notices WHERE notice_message_id=?', notices1[0]!.id)!;
      expect(noticeRow1.source_message_id).toBe(m2.id);
      expect(noticeRow1.relay_task_id).toBe('r_m2');
      expect(JSON.parse(String(notices1[0]!.system_notice_json)).source_message_id).toBe(m2.id);
      expect(ownerWs.sent.some(e => e.event_type === 'message.reconciled' && e.message_id === notices1[0]!.id)).toBe(true);
      expect(one(db, 'SELECT delivery_status FROM messages WHERE id=?', m1.id)?.delivery_status).toBe('completed');
      expect(one(db, 'SELECT delivery_status FROM messages WHERE id=?', m2.id)?.delivery_status).toBe('completed');

      // 2b. Reverse arrival order (newer M4 then older M3) + human strictly preferred over newer Agent message in same turn
      const mHuman = app.im.messaging.insertMessage('c_grp', 'u_owner', 'user', '@Agent B 真人提问', [], null, 'pending');
      const mAgentNewer = app.im.messaging.insertMessage('c_grp', 'u_agent_a', 'agent', '@Agent B Agent补充', [], null, 'pending');
      db.prepare('UPDATE messages SET created_at=? WHERE id=?').run('2026-12-18T01:01:01.000Z', mHuman.id);
      db.prepare('UPDATE messages SET created_at=? WHERE id=?').run('2026-12-18T01:01:05.000Z', mAgentNewer.id);
      db.prepare(
        `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
         VALUES('r_ag_newer',?,'c_grp','node-1',?,'k_ag_newer','sent',?,?),
               ('r_hu_older',?,'c_grp','node-1',?,'k_hu_older','sent',?,?)`,
      ).run(
        mAgentNewer.id, JSON.stringify({ agent_id: 'agent_b', message: mAgentNewer, metadata: { conversation_type: 'group', addressed_to_agent: true } }), ts, ts,
        mHuman.id, JSON.stringify({ agent_id: 'agent_b', message: mHuman, metadata: { conversation_type: 'group', addressed_to_agent: true } }), ts, ts,
      );

      // Arrive human first, then newer agent -> human MUST stay anchor (not overwritten by agent)
      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1', relay_task_id: 'r_hu_older', delivery_status: 'failed', failure_category: 'model_unavailable', turn_id: 'turn-2',
      });
      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1', relay_task_id: 'r_ag_newer', delivery_status: 'failed', failure_category: 'model_unavailable', turn_id: 'turn-2',
      });
      const turn2Notice = one(db, 'SELECT * FROM agent_failure_notices WHERE turn_id=?', 'turn-2')!;
      expect(turn2Notice.source_message_id).toBe(mHuman.id);
      expect(turn2Notice.relay_task_id).toBe('r_hu_older');

      // 2c. retry_count >= 1 guard: after admin retries turn-2 and that retry fails back to 'failed', a late receipt for turn-2 must NOT overwrite anchor
      const ownerUser = { kind: 'user', ...one(db, 'SELECT * FROM users WHERE id=?', 'u_owner')! };
      app.im.messaging.retryFailedProcessing(ownerUser, 'c_grp', String(turn2Notice.notice_message_id));
      const retryingRow = one(db, 'SELECT * FROM agent_failure_notices WHERE notice_message_id=?', turn2Notice.notice_message_id)!;
      expect(Number(retryingRow.retry_count)).toBe(1);
      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1', relay_task_id: retryingRow.active_retry_relay_id, delivery_status: 'failed', failure_category: 'model_unavailable', turn_id: 'turn-retry-2',
      });
      // Now retry_state === 'failed', active_retry_relay_id === null, retry_count === 1
      const mHumanLate = app.im.messaging.insertMessage('c_grp', 'u_owner', 'user', '@Agent B 迟到消息', [], null, 'pending');
      db.prepare('UPDATE messages SET created_at=? WHERE id=?').run('2026-12-18T01:01:09.000Z', mHumanLate.id);
      db.prepare(
        `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
         VALUES('r_hu_late',?,'c_grp','node-1',?,'k_hu_late','sent',?,?)`,
      ).run(mHumanLate.id, JSON.stringify({ agent_id: 'agent_b', message: mHumanLate, metadata: { conversation_type: 'group', addressed_to_agent: true } }), ts, ts);
      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1', relay_task_id: 'r_hu_late', delivery_status: 'failed', failure_category: 'model_unavailable', turn_id: 'turn-2',
      });
      const afterLate = one(db, 'SELECT * FROM agent_failure_notices WHERE notice_message_id=?', turn2Notice.notice_message_id)!;
      expect(afterLate.source_message_id).toBe(mHuman.id);
      expect(afterLate.relay_task_id).toBe('r_hu_older');

      // 2d. Same turn across different thread and different conversation -> each scope gets 1 independent notice
      const threadRoot = app.im.messaging.insertMessage('c_grp', 'u_owner', 'user', '话题根消息', [], null, 'completed');
      const threadMsg = app.im.messaging.insertMessage('c_grp', 'u_owner', 'user', '@Agent B 话题里问一下', [], null, 'pending', { thread_root_id: threadRoot.id });
      const conv2Msg = app.im.messaging.insertMessage('c_grp2', 'u_owner', 'user', '@Agent B 另一群问一下', [], null, 'pending');
      db.prepare(
        `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
         VALUES('r_t1',?,'c_grp','node-1',?,'k_t1','sent',?,?),
               ('r_c2',?,'c_grp2','node-1',?,'k_c2','sent',?,?)`,
      ).run(
        threadMsg.id, JSON.stringify({ agent_id: 'agent_b', message: threadMsg, metadata: { conversation_type: 'group', addressed_to_agent: true } }), ts, ts,
        conv2Msg.id, JSON.stringify({ agent_id: 'agent_b', message: conv2Msg, metadata: { conversation_type: 'group', addressed_to_agent: true } }), ts, ts,
      );

      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1', relay_task_id: 'r_t1', delivery_status: 'failed', failure_category: 'model_unavailable', turn_id: 'turn-1',
      });
      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1', relay_task_id: 'r_c2', delivery_status: 'failed', failure_category: 'model_unavailable', turn_id: 'turn-1',
      });

      expect(noticeMessages(db, 'c_grp').filter(n => n.thread_root_id === threadRoot.id)).toHaveLength(1);
      expect(noticeMessages(db, 'c_grp2')).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('Rule 3 & Rule 4: caps Agent-authored public notices to 1 per (conversation, agent, health_epoch) while isolating cross-thread bounces (including PA reconnect) and allowing recovery epochs + immediate human feedback', async () => {
    const { app, db, ts, conn1 } = await seedTeamEnv();
    try {
      // Create two distinct threads T1 and T2 in c_grp
      const rootT1 = app.im.messaging.insertMessage('c_grp', 'u_owner', 'user', 'T1 话题根', [], null, 'completed');
      const t1Earlier = app.im.messaging.insertMessage('c_grp', 'u_owner', 'user', 'T1 历史上下文', [], null, 'completed', { thread_root_id: rootT1.id });
      const rootT2 = app.im.messaging.insertMessage('c_grp', 'u_owner', 'user', 'T2 话题根', [], null, 'completed');
      const t2Earlier = app.im.messaging.insertMessage('c_grp', 'u_owner', 'user', 'T2 专属上下文', [], null, 'completed', { thread_root_id: rootT2.id });
      expect(t1Earlier.id).toBeTruthy();
      expect(t2Earlier.id).toBeTruthy();

      // 3a. Agent A sends in T1 -> fails in turn-a1 -> creates 1st public notice N1 (in T1) + bounce to Agent A
      const mA1 = app.im.messaging.insertMessage('c_grp', 'u_agent_a', 'agent', '@Agent B T1 请求1', [], null, 'pending', { thread_root_id: rootT1.id });
      db.prepare(
        `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
         VALUES('r_a1',?,'c_grp','node-1',?,'k_a1','sent',?,?)`,
      ).run(mA1.id, JSON.stringify({ agent_id: 'agent_b', message: mA1, metadata: { conversation_type: 'group', addressed_to_agent: true } }), ts, ts);

      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1', relay_task_id: 'r_a1', delivery_status: 'failed', failure_category: 'model_unavailable', turn_id: 'turn-a1',
      });

      expect(noticeMessages(db, 'c_grp')).toHaveLength(1);
      const n1 = noticeMessages(db, 'c_grp')[0]!;
      expect(n1.thread_root_id).toBe(rootT1.id);
      const n1SystemBefore = n1.system_notice_json;

      // 3b. Agent A sends a second message in a new turn within same health_epoch -> NO 2nd public notice, NO 2nd bounce
      const mA2 = app.im.messaging.insertMessage('c_grp', 'u_agent_a', 'agent', '@Agent B T1 请求2', [], null, 'pending', { thread_root_id: rootT1.id });
      db.prepare(
        `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
         VALUES('r_a2',?,'c_grp','node-1',?,'k_a2','sent',?,?)`,
      ).run(mA2.id, JSON.stringify({ agent_id: 'agent_b', message: mA2, metadata: { conversation_type: 'group', addressed_to_agent: true } }), ts, ts);

      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1', relay_task_id: 'r_a2', delivery_status: 'failed', failure_category: 'model_unavailable', turn_id: 'turn-a2',
      });

      expect(noticeMessages(db, 'c_grp')).toHaveLength(1);
      expect(one(db, 'SELECT delivery_status FROM messages WHERE id=?', mA2.id)?.delivery_status).toBe('completed');
      expect(all(db, "SELECT * FROM relay_tasks WHERE idempotency_key LIKE 'failure-bounce:%'")).toHaveLength(1);

      // 3c. Personal Agent C (pa_c) sends in thread T2 -> NO 2nd public notice, BUT pa_c gets 1 bounce with T2 context & mC.id (NOT T1!)
      //     AND relayEligible(bounceTask) returns true for pa_c (verifying personal-agent.ts agent_failure_bounces check)
      const mC = app.im.messaging.insertMessage('c_grp', 'u_pa_c', 'agent', '@Agent B T2 协作请求', [], null, 'pending', { thread_root_id: rootT2.id });
      db.prepare(
        `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
         VALUES('r_c1',?,'c_grp','node-1',?,'k_c1','sent',?,?)`,
      ).run(mC.id, JSON.stringify({ agent_id: 'agent_b', message: mC, metadata: { conversation_type: 'group', addressed_to_agent: true } }), ts, ts);

      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1', relay_task_id: 'r_c1', delivery_status: 'failed', failure_category: 'model_unavailable', turn_id: 'turn-c1',
      });

      expect(noticeMessages(db, 'c_grp')).toHaveLength(1);
      // Stored N1 must NEVER be mutated
      expect(noticeMessages(db, 'c_grp')[0]!.system_notice_json).toBe(n1SystemBefore);
      expect(noticeMessages(db, 'c_grp')[0]!.thread_root_id).toBe(rootT1.id);

      const paCBounceTask = one(
        db,
        "SELECT * FROM relay_tasks WHERE idempotency_key LIKE 'failure-bounce:%' AND json_extract(payload_json,'$.agent_id')='pa_c'",
      )!;
      expect(paCBounceTask).toBeDefined();
      const paCBouncePayload = JSON.parse(String(paCBounceTask.payload_json));
      expect(paCBouncePayload.message.system_notice.source_message_id).toBe(mC.id);
      expect(paCBouncePayload.message.thread_root_message_id).toBe(rootT2.id);
      expect(paCBouncePayload.metadata.thread_root_message_id).toBe(rootT2.id);
      expect(JSON.stringify(paCBouncePayload.metadata.thread_earlier ?? [])).toContain('T2 专属上下文');
      expect(JSON.stringify(paCBouncePayload.metadata.thread_earlier ?? [])).not.toContain('T1 历史上下文');
      // Offline reconnect check for PA
      expect(app.im.messaging.relayEligible(paCBounceTask, paCBouncePayload)).toBe(true);

      // 3d. Agent D sends on main timeline -> NO 2nd public notice, bounce has NO thread_root_message_id and NO T1 history
      const mD = app.im.messaging.insertMessage('c_grp', 'u_agent_d', 'agent', '@Agent B 主时间线协作', [], null, 'pending');
      db.prepare(
        `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
         VALUES('r_d1',?,'c_grp','node-1',?,'k_d1','sent',?,?)`,
      ).run(mD.id, JSON.stringify({ agent_id: 'agent_b', message: mD, metadata: { conversation_type: 'group', addressed_to_agent: true } }), ts, ts);

      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1', relay_task_id: 'r_d1', delivery_status: 'failed', failure_category: 'model_unavailable', turn_id: 'turn-d1',
      });

      expect(noticeMessages(db, 'c_grp')).toHaveLength(1);
      const agentDBounceTask = one(
        db,
        "SELECT * FROM relay_tasks WHERE idempotency_key LIKE 'failure-bounce:%' AND json_extract(payload_json,'$.agent_id')='agent_d'",
      )!;
      expect(agentDBounceTask).toBeDefined();
      const agentDBouncePayload = JSON.parse(String(agentDBounceTask.payload_json));
      expect(agentDBouncePayload.message.system_notice.source_message_id).toBe(mD.id);
      expect(agentDBouncePayload.message.thread_root_message_id).toBeUndefined();
      expect(agentDBouncePayload.metadata.thread_root_message_id).toBeUndefined();
      expect(agentDBouncePayload.metadata.thread_earlier).toBeUndefined();

      // 4. Rule 4: Human explicitly @mentions Agent B in two separate turns during the SAME degraded epoch -> BOTH get immediate feedback!
      const mHuman1 = app.im.messaging.insertMessage('c_grp', 'u_owner', 'user', '@Agent B 真人第1次', [], null, 'pending');
      const mHuman2 = app.im.messaging.insertMessage('c_grp', 'u_owner', 'user', '@Agent B 真人第2次', [], null, 'pending');
      db.prepare(
        `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
         VALUES('r_h1',?,'c_grp','node-1',?,'k_h1','sent',?,?),
               ('r_h2',?,'c_grp','node-1',?,'k_h2','sent',?,?)`,
      ).run(
        mHuman1.id, JSON.stringify({ agent_id: 'agent_b', message: mHuman1, metadata: { conversation_type: 'group', addressed_to_agent: true } }), ts, ts,
        mHuman2.id, JSON.stringify({ agent_id: 'agent_b', message: mHuman2, metadata: { conversation_type: 'group', addressed_to_agent: true } }), ts, ts,
      );

      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1', relay_task_id: 'r_h1', delivery_status: 'failed', failure_category: 'model_unavailable', turn_id: 'turn-h1',
      });
      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1', relay_task_id: 'r_h2', delivery_status: 'failed', failure_category: 'model_unavailable', turn_id: 'turn-h2',
      });

      expect(noticeMessages(db, 'c_grp')).toHaveLength(3); // N1 + human1 + human2

      // 3e. Recovery -> new degraded epoch allows a fresh Agent-authored notice
      await app.im.gateway.handle(conn1 as never, 'agent.health.report', {
        node_id: 'node-1', agent_id: 'agent_b', state: 'healthy',
      });
      const mA3 = app.im.messaging.insertMessage('c_grp', 'u_agent_a', 'agent', '@Agent B 恢复后再失败', [], null, 'pending');
      db.prepare(
        `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
         VALUES('r_a3',?,'c_grp','node-1',?,'k_a3','sent',?,?)`,
      ).run(mA3.id, JSON.stringify({ agent_id: 'agent_b', message: mA3, metadata: { conversation_type: 'group', addressed_to_agent: true } }), ts, ts);

      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1', relay_task_id: 'r_a3', delivery_status: 'failed', failure_category: 'model_unavailable', turn_id: 'turn-a3',
      });

      expect(noticeMessages(db, 'c_grp')).toHaveLength(4); // New epoch produced 1 fresh notice
    } finally {
      await app.close();
    }
  });

  it('W1: preserves Rule 2 coalescing and Rule 3 agent-authored capping on stale/post-recovery failed receipts without emitting stale bounces', async () => {
    const { app, db, ts, conn1 } = await seedTeamEnv();
    try {
      const t1 = '2026-12-18T02:00:01.000Z';
      const t2 = '2026-12-18T02:00:10.000Z';
      const t3 = '2026-12-18T02:01:01.000Z';
      const t4 = '2026-12-18T02:01:10.000Z';

      // Case A: Initial-healthy (health_epoch = 0) reported at t2 BEFORE delayed receipts from t1 arrive.
      await app.im.gateway.handle(conn1 as never, 'agent.health.report', {
        node_id: 'node-1',
        agent_id: 'agent_b',
        state: 'healthy',
        occurred_at: t2,
      });
      expect(one(db, 'SELECT state, health_epoch FROM agent_health WHERE agent_id=?', 'agent_b')).toMatchObject({
        state: 'healthy',
        health_epoch: 0,
      });

      // Rule 2 under initial-healthy epoch 0: two delayed human receipts from same turn_id coalesce into 1 notice anchored to newer m2
      const h1 = app.im.messaging.insertMessage('c_grp', 'u_owner', 'user', '@Agent B 迟到人1', [], null, 'pending');
      const h2 = app.im.messaging.insertMessage('c_grp', 'u_owner', 'user', '@Agent B 迟到人2', [], null, 'pending');
      db.prepare('UPDATE messages SET created_at=? WHERE id=?').run('2026-12-18T02:00:00.100Z', h1.id);
      db.prepare('UPDATE messages SET created_at=? WHERE id=?').run('2026-12-18T02:00:00.200Z', h2.id);
      db.prepare(
        `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
         VALUES('r_late_h1',?,'c_grp','node-1',?,'k_late_h1','sent',?,?),
               ('r_late_h2',?,'c_grp','node-1',?,'k_late_h2','sent',?,?)`,
      ).run(
        h1.id, JSON.stringify({ agent_id: 'agent_b', message: h1, metadata: { conversation_type: 'group', addressed_to_agent: true } }), ts, ts,
        h2.id, JSON.stringify({ agent_id: 'agent_b', message: h2, metadata: { conversation_type: 'group', addressed_to_agent: true } }), ts, ts,
      );
      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1', relay_task_id: 'r_late_h1', delivery_status: 'failed', failure_category: 'model_unavailable', turn_id: 'late-turn-0', occurred_at: t1,
      });
      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1', relay_task_id: 'r_late_h2', delivery_status: 'failed', failure_category: 'model_unavailable', turn_id: 'late-turn-0', occurred_at: t1,
      });
      expect(noticeMessages(db, 'c_grp')).toHaveLength(1);
      expect(one(db, 'SELECT source_message_id, health_epoch FROM agent_failure_notices WHERE turn_id=?', 'late-turn-0')).toEqual({
        source_message_id: h2.id,
        health_epoch: 0,
      });

      // Rule 3 under initial-healthy epoch 0: Agent-authored delayed receipt in another turn is capped by epoch 0 notice and emits ZERO bounce
      const a0 = app.im.messaging.insertMessage('c_grp', 'u_agent_a', 'agent', '@Agent B 迟到Agent0', [], null, 'pending');
      db.prepare(
        `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
         VALUES('r_late_a0',?,'c_grp','node-1',?,'k_late_a0','sent',?,?)`,
      ).run(a0.id, JSON.stringify({ agent_id: 'agent_b', message: a0, metadata: { conversation_type: 'group', addressed_to_agent: true } }), ts, ts);
      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1', relay_task_id: 'r_late_a0', delivery_status: 'failed', failure_category: 'model_unavailable', turn_id: 'late-turn-a0', occurred_at: t1,
      });
      expect(noticeMessages(db, 'c_grp')).toHaveLength(1);
      expect(all(db, "SELECT * FROM relay_tasks WHERE idempotency_key LIKE 'failure-bounce:%'")).toHaveLength(0);

      // Case B: Post-recovery (degraded epoch=1 -> healthy epoch=2 at t4), delayed receipts from t3 map to noticeEpoch = 1.
      await app.im.gateway.handle(conn1 as never, 'agent.health.report', {
        node_id: 'node-1', agent_id: 'agent_b', state: 'degraded', failure_category: 'model_unavailable', occurred_at: t3,
      });
      expect(one(db, 'SELECT state, health_epoch FROM agent_health WHERE agent_id=?', 'agent_b')).toMatchObject({
        state: 'degraded',
        health_epoch: 1,
      });
      // First failure in epoch=1 (recorded while degraded) -> creates notice with health_epoch = 1
      const a1 = app.im.messaging.insertMessage('c_grp2', 'u_agent_a', 'agent', '@Agent B 周期1首次', [], null, 'pending');
      db.prepare(
        `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
         VALUES('r_ep1_first',?,'c_grp2','node-1',?,'k_ep1_first','sent',?,?)`,
      ).run(a1.id, JSON.stringify({ agent_id: 'agent_b', message: a1, metadata: { conversation_type: 'group', addressed_to_agent: true } }), ts, ts);
      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1', relay_task_id: 'r_ep1_first', delivery_status: 'failed', failure_category: 'model_unavailable', turn_id: 'ep1-turn-1', occurred_at: t3,
      });
      expect(noticeMessages(db, 'c_grp2')).toHaveLength(1);

      // Agent recovers -> healthy (health_epoch = 2) at t4
      await app.im.gateway.handle(conn1 as never, 'agent.health.report', {
        node_id: 'node-1', agent_id: 'agent_b', state: 'healthy', occurred_at: t4,
      });
      expect(one(db, 'SELECT state, health_epoch FROM agent_health WHERE agent_id=?', 'agent_b')).toMatchObject({
        state: 'healthy',
        health_epoch: 2,
      });
      const bouncesBeforeLate = all(db, "SELECT * FROM relay_tasks WHERE idempotency_key LIKE 'failure-bounce:%'").length;

      // Delayed receipt from same turn ep1-turn-1 AND delayed receipt from another Agent D in ep1-turn-2 (both occurred_at: t3 < t4):
      // - Rule 2 coalesces ep1-turn-1 into the epoch=1 notice
      // - Rule 3 caps Agent D's ep1-turn-2 against epoch=1 notice
      // - Neither emits a stale bounce because agent_b is already healthy!
      const hLateEp1 = app.im.messaging.insertMessage('c_grp2', 'u_owner', 'user', '@Agent B 周期1迟到同轮', [], null, 'pending');
      const dLateEp1 = app.im.messaging.insertMessage('c_grp2', 'u_agent_d', 'agent', '@Agent B 周期1迟到AgentD', [], null, 'pending');
      db.prepare(
        `INSERT INTO relay_tasks(relay_task_id,message_id,conversation_id,target_node_id,payload_json,idempotency_key,status,created_at,updated_at)
         VALUES('r_ep1_same_turn',?,'c_grp2','node-1',?,'k_ep1_same_turn','sent',?,?),
               ('r_ep1_agent_d',?,'c_grp2','node-1',?,'k_ep1_agent_d','sent',?,?)`,
      ).run(
        hLateEp1.id, JSON.stringify({ agent_id: 'agent_b', message: hLateEp1, metadata: { conversation_type: 'group', addressed_to_agent: true } }), ts, ts,
        dLateEp1.id, JSON.stringify({ agent_id: 'agent_b', message: dLateEp1, metadata: { conversation_type: 'group', addressed_to_agent: true } }), ts, ts,
      );
      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1', relay_task_id: 'r_ep1_same_turn', delivery_status: 'failed', failure_category: 'model_unavailable', turn_id: 'ep1-turn-1', occurred_at: t3,
      });
      await app.im.gateway.handle(conn1 as never, 'node.delivery_receipt', {
        node_id: 'node-1', relay_task_id: 'r_ep1_agent_d', delivery_status: 'failed', failure_category: 'model_unavailable', turn_id: 'ep1-turn-2', occurred_at: t3,
      });

      expect(noticeMessages(db, 'c_grp2')).toHaveLength(1);
      expect(one(db, 'SELECT source_message_id, health_epoch FROM agent_failure_notices WHERE turn_id=?', 'ep1-turn-1')).toEqual({
        source_message_id: hLateEp1.id, // Human source in same turn promoted over Agent source
        health_epoch: 1,
      });
      // Agent is already healthy -> zero new stale bounces emitted
      expect(all(db, "SELECT * FROM relay_tasks WHERE idempotency_key LIKE 'failure-bounce:%'")).toHaveLength(bouncesBeforeLate);
    } finally {
      await app.close();
    }
  });
});
