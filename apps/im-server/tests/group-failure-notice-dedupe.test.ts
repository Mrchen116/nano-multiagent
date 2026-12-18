import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db.js';
import { all, one } from '../src/context.js';
import { noticeMessages, seedTeamEnv } from './group-failure-notice-dedupe.helpers.js';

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

describe('bugfix-1014: Rule 1 silence & Rule 2 same-turn coalescing', () => {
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
});
