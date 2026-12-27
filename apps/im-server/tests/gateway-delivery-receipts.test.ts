import { expect, it } from 'vitest';
import { cancelChatRelay } from '../src/collaboration.js';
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
