import { describe, expect, it } from 'vitest';
import { all, one } from '../src/context.js';
import { noticeMessages, seedTeamEnv } from './group-failure-notice-dedupe.helpers.js';

describe('bugfix-1014: Rule 3 epoch capping, Rule 4 human immediacy, and stale receipts', () => {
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
