import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { fixture } from './control-fixture.js';
import { Messaging, registerMessagingRoutes } from '../src/messaging.js';

describe('IM server message receipt semantics (bugfix-1129)', () => {
  it('decouples unread clearing from visible per-message read receipts and supports read_message_ids', async () => {
    const { ctx, db } = fixture();
    const events: Array<{ event_type: string; conversation_id: string }> = [];
    ctx.gateway.broadcast = (_targets: any, frame: any) => {
      events.push({ event_type: frame.event_type, conversation_id: frame.conversation_id });
    };
    ctx.messaging = new Messaging(ctx);
    const app = Fastify();
    registerMessagingRoutes(app, ctx);
    db.prepare("UPDATE conversations SET type='group' WHERE id='chat'").run();
    db.prepare("DELETE FROM conversation_participants WHERE conversation_id='chat' AND user_id='a1'").run();
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('chat','u2')").run();
    try {
      const send = (content: string, key: string) =>
        app.inject({
          method: 'POST',
          url: '/im/v1/conversations/chat/messages',
          headers: { 'idempotency-key': key, 'x-user': 'u1' },
          payload: { sender: { type: 'user', id: 'u1' }, content },
        });
      const m1 = (await send('msg-1', 'k1')).json();
      const m2 = (await send('msg-2', 'k2')).json();
      const m3 = (await send('msg-3', 'k3')).json();

      // Sync cursor & full sync return all 3 pending receipt IDs for u2.
      const cursorSync = (await app.inject({ method: 'GET', url: '/im/v1/sync?view=cursor', headers: { 'x-user': 'u2' } })).json();
      expect(cursorSync.pending_receipt_message_ids).toEqual(expect.arrayContaining([m1.id, m2.id, m3.id]));
      const fullSync = (await app.inject({ method: 'GET', url: '/im/v1/sync', headers: { 'x-user': 'u2' } })).json();
      expect(fullSync.pending_receipt_message_ids).toEqual(expect.arrayContaining([m1.id, m2.id, m3.id]));

      // Confirm delivery for all 3.
      const deliver = await app.inject({
        method: 'POST',
        url: '/im/v1/message-receipts',
        headers: { 'x-user': 'u2' },
        payload: { message_ids: [m1.id, m2.id, m3.id] },
      });
      expect(deliver.statusCode).toBe(200);
      const afterDeliverSync = (await app.inject({ method: 'GET', url: '/im/v1/sync?view=cursor', headers: { 'x-user': 'u2' } })).json();
      expect(afterDeliverSync.pending_receipt_message_ids).toBeUndefined();

      // Sidebar mark-all-read passes receipt_message_ids: [] -> clears unread without sending read receipt.
      const clearOnly = await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/chat/read',
        headers: { 'x-user': 'u2' },
        payload: { last_read_message_id: m3.id, receipt_message_ids: [] },
      });
      expect(clearOnly.statusCode).toBe(200);
      expect(clearOnly.json().unread_count).toBe(0);
      for (const id of [m1.id, m2.id, m3.id]) {
        const detail = (await app.inject({ method: 'GET', url: `/im/v1/conversations/chat/messages/${id}`, headers: { 'x-user': 'u1' } })).json();
        expect(detail.message.receipts).toEqual([expect.objectContaining({ recipient_id: 'u2', status: 'received' })]);
      }

      // Per-message visible read via POST /im/v1/message-receipts read_message_ids advances ONLY m3 (e.g. bottom visible).
      const readVisible = await app.inject({
        method: 'POST',
        url: '/im/v1/message-receipts',
        headers: { 'x-user': 'u2' },
        payload: { message_ids: [], read_message_ids: [m3.id] },
      });
      expect(readVisible.statusCode).toBe(200);
      const d1 = (await app.inject({ method: 'GET', url: `/im/v1/conversations/chat/messages/${m1.id}`, headers: { 'x-user': 'u1' } })).json();
      const d3 = (await app.inject({ method: 'GET', url: `/im/v1/conversations/chat/messages/${m3.id}`, headers: { 'x-user': 'u1' } })).json();
      expect(d1.message.receipts[0].status).toBe('received');
      expect(d3.message.receipts[0].status).toBe('read');

      // Explicit receipt_message_ids on /read advances only m2, leaving m1 untouched.
      const readM2 = await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/chat/read',
        headers: { 'x-user': 'u2' },
        payload: { last_read_message_id: m3.id, receipt_message_ids: [m2.id] },
      });
      expect(readM2.statusCode).toBe(200);
      const d1b = (await app.inject({ method: 'GET', url: `/im/v1/conversations/chat/messages/${m1.id}`, headers: { 'x-user': 'u1' } })).json();
      const d2b = (await app.inject({ method: 'GET', url: `/im/v1/conversations/chat/messages/${m2.id}`, headers: { 'x-user': 'u1' } })).json();
      expect(d1b.message.receipts[0].status).toBe('received');
      expect(d2b.message.receipts[0].status).toBe('read');

      // Legacy client omitting receipt_message_ids still advances m1 via watermark.
      const legacyRead = await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/chat/read',
        headers: { 'x-user': 'u2' },
        payload: { last_read_message_id: m3.id },
      });
      expect(legacyRead.statusCode).toBe(200);
      const d1c = (await app.inject({ method: 'GET', url: `/im/v1/conversations/chat/messages/${m1.id}`, headers: { 'x-user': 'u1' } })).json();
      expect(d1c.message.receipts[0].status).toBe('read');
    } finally {
      await app.close();
    }
  });

  it('cleans pending receipts on member removal, excludes stale/PA-excluded agents, and blocks non-member read receipts', async () => {
    const { ctx, db } = fixture();
    const events: string[] = [];
    ctx.gateway.broadcast = (_targets: any, frame: any) => {
      events.push(String(frame.event_type));
    };
    ctx.messaging = new Messaging(ctx);
    const app = Fastify();
    registerMessagingRoutes(app, ctx);
    const now = new Date().toISOString();
    db.prepare("UPDATE conversations SET type='group', creator_id='u1', visibility='public' WHERE id='chat'").run();
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('chat','u2')").run();
    // Stale agent & PA-excluded agent in group
    db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('a_stale','agent:stale','Stale','o1',?,'active')").run(now);
    db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,tool_allowlist_json,workspace_root,work_mode,is_stale,created_at,updated_at) VALUES('stale','o1','n','Stale','[]','/tmp','global',1,?,?)").run(now, now);
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('chat','a_stale')").run();

    db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('a_pa','agent:pa1','PA','o1',?,'active')").run(now);
    db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,tool_allowlist_json,workspace_root,work_mode,collaboration_scope,created_at,updated_at) VALUES('pa1','o1','n','PA','[]','/tmp','global','team',?,?)").run(now, now);
    db.prepare("INSERT INTO personal_agent_bindings(binding_id,owner_id,owner_user_id,agent_id,node_id,node_epoch,conversation_id,display_name,request_key,status,created_at) VALUES('b1','o1','u1','pa1','n',1,'chat_pa','PA','rk1','active',?)").run(now);
    db.prepare("INSERT INTO pa_policies(binding_id,revision,excluded_json) VALUES('b1',1,'[\"chat\"]')").run();
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('chat','a_pa')").run();
    db.prepare("DELETE FROM conversation_participants WHERE conversation_id='chat' AND user_id='a1'").run();

    try {
      const m1 = (await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/chat/messages',
        headers: { 'idempotency-key': 'k-stale-1', 'x-user': 'u1' },
        payload: { sender: { type: 'user', id: 'u1' }, content: 'hello group' },
      })).json();
      // Only u2 should be tracked; stale and PA-excluded agents are excluded.
      expect(m1.receipts.map((r: any) => r.recipient_id)).toEqual(['u2']);

      // Add a second message where u2 already delivered (status=1), while m1 stays pending (status=0).
      const m2 = (await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/chat/messages',
        headers: { 'idempotency-key': 'k-stale-2', 'x-user': 'u1' },
        payload: { sender: { type: 'user', id: 'u1' }, content: 'hello group 2' },
      })).json();
      await app.inject({
        method: 'POST',
        url: '/im/v1/message-receipts',
        headers: { 'x-user': 'u2' },
        payload: { message_ids: [m2.id] },
      });

      events.length = 0;
      const remove = await app.inject({
        method: 'DELETE',
        url: '/im/v1/conversations/chat/participants/u2',
        headers: { 'x-user': 'u1' },
      });
      expect(remove.statusCode).toBe(204);
      expect(events).toContain('message.receipts_changed');

      // Pending status=0 row on m1 was deleted; already-received status=1 row on m2 is preserved.
      const d1 = (await app.inject({ method: 'GET', url: `/im/v1/conversations/chat/messages/${m1.id}`, headers: { 'x-user': 'u1' } })).json();
      const d2 = (await app.inject({ method: 'GET', url: `/im/v1/conversations/chat/messages/${m2.id}`, headers: { 'x-user': 'u1' } })).json();
      expect(d1.message.receipts ?? []).toEqual([]);
      expect(d2.message.receipts).toEqual([expect.objectContaining({ recipient_id: 'u2', status: 'received' })]);

      // Removed u2 visiting public group cannot advance m2 from received -> read.
      await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/chat/read',
        headers: { 'x-user': 'u2' },
        payload: { last_read_message_id: m2.id, receipt_message_ids: [m2.id] },
      });
      const d2After = (await app.inject({ method: 'GET', url: `/im/v1/conversations/chat/messages/${m2.id}`, headers: { 'x-user': 'u1' } })).json();
      expect(d2After.message.receipts).toEqual([expect.objectContaining({ recipient_id: 'u2', status: 'received' })]);
    } finally {
      await app.close();
    }
  });
});
