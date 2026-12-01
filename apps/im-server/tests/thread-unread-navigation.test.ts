import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db.js';
import { fixture } from './control-fixture.js';
import { Messaging, registerMessagingRoutes } from '../src/messaging.js';
import { listAgentFollowedThreads } from '../src/threads.js';

describe('feat-849 thread unread navigation backend contract', () => {
  it('exposes split main/thread unread counts, viewer-scoped thread.unread_count, and ordered unread_threads', async () => {
    const { ctx, db } = fixture();
    const broadcasts: Array<{ recipients: string[]; frame: Record<string, unknown> }> = [];
    ctx.gateway.broadcast = (recipients, frame) => {
      broadcasts.push({ recipients: [...recipients], frame: frame as Record<string, unknown> });
    };
    ctx.identity.authenticateRequest = (req: any) => ctx.identity.user(String(req.headers['x-user'] ?? 'u1'))!;
    ctx.messaging = new Messaging(ctx);
    const app = Fastify();
    registerMessagingRoutes(app, ctx);
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('chat','u2')").run();
    db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('u3','u3','Carol','o1',datetime('now'),'active')").run();
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('chat','u3')").run();

    try {
      const root1 = ctx.messaging.insertMessage('chat', 'u1', 'user', 'Earlier topic');
      const mainMid = ctx.messaging.insertMessage('chat', 'u2', 'user', 'Main timeline update');
      const root2 = ctx.messaging.insertMessage('chat', 'u1', 'user', 'Later topic');

      // u2 replies to root2 first, then root1 twice — unread_threads must still follow root.rowid ASC (root1 before root2).
      const sendTopic = (user: string, rootId: string, content: string, key: string) => app.inject({
        method: 'POST',
        url: '/im/v1/conversations/chat/messages',
        headers: { 'idempotency-key': key, 'x-user': user },
        payload: { sender: { type: 'user', id: user }, content, thread_root_message_id: rootId },
      });

      const r2 = await sendTopic('u2', root2.id, 'Reply on later root', 'k-r2');
      const r1a = await sendTopic('u2', root1.id, 'First reply on earlier root', 'k-r1a');
      const r1b = await sendTopic('u2', root1.id, 'Second reply on earlier root', 'k-r1b');
      expect(r2.statusCode).toBe(201);
      expect(r1a.statusCode).toBe(201);
      expect(r1b.statusCode).toBe(201);

      // u1 has 1 main unread (mainMid) + 2 unread threads (3 thread replies total -> unread_count = 4).
      const convU1 = ctx.messaging.conversation('chat', 'u1');
      expect(convU1.unread_count).toBe(4);
      expect(convU1.main_unread_count).toBe(1);
      expect(convU1.unread_thread_count).toBe(2);

      // u3 did not follow either group thread -> only sees main unread, 0 thread unread.
      const convU3 = ctx.messaging.conversation('chat', 'u3');
      expect(convU3.unread_count).toBe(3); // root1 + mainMid + root2
      expect(convU3.main_unread_count).toBe(3);
      expect(convU3.unread_thread_count).toBe(0);

      // First page of GET /messages includes ordered unread_threads and viewer-scoped thread.unread_count.
      const pageU1 = (await app.inject({ url: '/im/v1/conversations/chat/messages', headers: { 'x-user': 'u1' } })).json();
      expect(pageU1.unread_threads.map((t: { root_message_id: string; unread_count: number }) => [t.root_message_id, t.unread_count])).toEqual([
        [root1.id, 2],
        [root2.id, 1],
      ]);
      const msgById = (items: Array<{ type: string; message?: { id: string; thread?: { unread_count?: number } } }>, id: string) =>
        items.find((i) => i.type === 'message' && i.message?.id === id)?.message;
      expect(msgById(pageU1.items, root1.id)?.thread?.unread_count).toBe(2);
      expect(msgById(pageU1.items, root2.id)?.thread?.unread_count).toBe(1);

      const pageU3 = (await app.inject({ url: '/im/v1/conversations/chat/messages', headers: { 'x-user': 'u3' } })).json();
      expect(pageU3.unread_threads).toEqual([]);
      expect(msgById(pageU3.items, root1.id)?.thread?.unread_count).toBe(0);

      // Dedicated GET /unread-threads matches page 1 ordering.
      const endpointU1 = (await app.inject({ url: '/im/v1/conversations/chat/unread-threads', headers: { 'x-user': 'u1' } })).json();
      expect(endpointU1.unread_threads).toEqual(pageU1.unread_threads);

      // Older page (with before_message_id) omits unread_threads.
      const olderPage = (await app.inject({ url: `/im/v1/conversations/chat/messages?before_message_id=${root2.id}`, headers: { 'x-user': 'u1' } })).json();
      expect(olderPage.unread_threads).toBeUndefined();

      // Unfollowing root1 in group clears its 2 unread replies and broadcasts conversation.read.
      broadcasts.length = 0;
      const unfollowRes = await app.inject({
        method: 'POST',
        url: `/im/v1/conversations/chat/threads/${root1.id}/follow`,
        headers: { 'x-user': 'u1' },
        payload: { following: false },
      });
      expect(unfollowRes.statusCode).toBe(200);
      const afterUnfollow = ctx.messaging.conversation('chat', 'u1');
      expect(afterUnfollow.unread_count).toBe(2);
      expect(afterUnfollow.main_unread_count).toBe(1);
      expect(afterUnfollow.unread_thread_count).toBe(1);
      expect(broadcasts.some((b) =>
        b.recipients.includes('u1')
        && b.frame.event_type === 'conversation.read'
        && (b.frame.data as Record<string, unknown>).thread_root_message_id === root1.id
        && (b.frame.data as Record<string, unknown>).thread_unread_count === 0
        && (b.frame.data as Record<string, unknown>).unread_thread_count === 1
        && (b.frame.data as Record<string, unknown>).main_unread_count === 1,
      )).toBe(true);

      // Preference update broadcast also carries split unread counts.
      broadcasts.length = 0;
      const muteRes = await app.inject({
        method: 'PATCH',
        url: '/im/v1/conversations/chat',
        headers: { 'x-user': 'u1' },
        payload: { is_muted: true },
      });
      expect(muteRes.statusCode).toBe(200);
      expect(broadcasts.some((b) =>
        b.frame.event_type === 'conversation.preference_updated'
        && (b.frame.data as Record<string, unknown>).main_unread_count === 1
        && (b.frame.data as Record<string, unknown>).unread_thread_count === 1,
      )).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('tracks direct-chat threads independently, isolates receipts, preserves Agent thread_list scope, and tags publishAgent completed events', async () => {
    const { ctx, db } = fixture();
    const broadcasts: Array<Record<string, unknown>> = [];
    ctx.gateway.broadcast = (_recipients, frame) => {
      broadcasts.push(frame as Record<string, unknown>);
    };
    ctx.gateway.groupReply = () => {};
    ctx.identity.authenticateRequest = (req: any) => ctx.identity.user(String(req.headers['x-user'] ?? 'u1'))!;
    ctx.messaging = new Messaging(ctx);
    const app = Fastify();
    registerMessagingRoutes(app, ctx);

    db.prepare("UPDATE conversations SET type='direct' WHERE id='chat'").run();
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('chat','u2')").run();

    try {
      const root = ctx.messaging.insertMessage('chat', 'u1', 'user', 'Direct root');
      // u2 sends a main message and a thread reply, both with receipts requested for u1.
      const mainRes = await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/chat/messages',
        headers: { 'idempotency-key': 'dm-main', 'x-user': 'u2' },
        payload: { sender: { type: 'user', id: 'u2' }, content: 'Direct main follow-up' },
      });
      const topicRes = await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/chat/messages',
        headers: { 'idempotency-key': 'dm-topic', 'x-user': 'u2' },
        payload: { sender: { type: 'user', id: 'u2' }, content: 'Direct thread reply', thread_root_message_id: root.id },
      });
      expect(mainRes.statusCode).toBe(201);
      expect(topicRes.statusCode).toBe(201);
      const mainId = mainRes.json().id as string;
      const topicId = topicRes.json().id as string;

      // direct_read_through_message_id must point to the latest MAIN message, never the thread reply.
      const msgs = (await app.inject({ url: '/im/v1/conversations/chat/messages', headers: { 'x-user': 'u1' } })).json();
      expect(msgs.direct_read_through_message_id).toBe(mainId);
      expect(msgs.unread_threads).toHaveLength(1);
      expect(msgs.unread_threads[0].root_message_id).toBe(root.id);

      // Reading main timeline clears main unread & main receipt ONLY; direct thread unread & receipt remain!
      const readMain = await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/chat/read',
        headers: { 'x-user': 'u1' },
        payload: { last_read_message_id: mainId },
      });
      expect(readMain.statusCode).toBe(200);
      expect(readMain.json().main_unread_count).toBe(0);
      expect(readMain.json().unread_thread_count).toBe(1);
      expect(readMain.json().unread_count).toBe(1);

      const mainReceipt = db.prepare('SELECT status FROM message_receipts WHERE message_id=? AND recipient_id=?').get(mainId, 'u1') as { status: number };
      const topicReceipt = db.prepare('SELECT status FROM message_receipts WHERE message_id=? AND recipient_id=?').get(topicId, 'u1') as { status: number };
      expect(mainReceipt.status).toBe(2);
      expect(topicReceipt.status).toBeLessThan(2);

      // Unfollowing a direct-chat thread is rejected with 422.
      const unfollowDirect = await app.inject({
        method: 'POST',
        url: `/im/v1/conversations/chat/threads/${root.id}/follow`,
        headers: { 'x-user': 'u1' },
        payload: { following: false },
      });
      expect(unfollowDirect.statusCode).toBe(422);

      // Reading the direct thread reply clears the thread unread & advances the thread receipt.
      broadcasts.length = 0;
      const readTopic = await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/chat/read',
        headers: { 'x-user': 'u1' },
        payload: { last_read_message_id: topicId },
      });
      expect(readTopic.statusCode).toBe(200);
      expect(readTopic.json().unread_count).toBe(0);
      expect(readTopic.json().main_unread_count).toBe(0);
      expect(readTopic.json().unread_thread_count).toBe(0);
      expect((db.prepare('SELECT status FROM message_receipts WHERE message_id=? AND recipient_id=?').get(topicId, 'u1') as { status: number }).status).toBe(2);
      expect(broadcasts.some((frame) =>
        frame.event_type === 'conversation.read'
        && (frame.data as Record<string, unknown>).thread_root_message_id === root.id
        && (frame.data as Record<string, unknown>).thread_unread_count === 0,
      )).toBe(true);

      // Provisional direct-chat thread reply discard rolls back both thread_follows and conversation_participants.
      const provisional = ctx.messaging.insertMessage('chat', 'a1', 'agent', '', [], null, 'running', { thread_root_id: root.id });
      expect(ctx.messaging.conversation('chat', 'u1').unread_thread_count).toBe(1);
      ctx.messaging.records.discard(provisional.id);
      expect(ctx.messaging.conversation('chat', 'u1').unread_count).toBe(0);
      expect(ctx.messaging.conversation('chat', 'u1').unread_thread_count).toBe(0);

      // publishAgent in a direct-chat thread emits message.completed WITH thread_root_message_id.
      const published = ctx.messaging.publishAgent(
        { kind: 'gateway', node_id: 'n', owner_id: 'o1' },
        'a',
        'op-direct-thread',
        {
          from_session_id: 's1',
          to: 'chat',
          text: 'Async agent answer in direct thread',
          in_thread_of: root.id,
        },
      );
      const completedEvent = db.prepare(
        "SELECT payload_json FROM conversation_events WHERE message_id=? AND event_type='message.completed'",
      ).get(published.message_id) as { payload_json: string } | undefined;
      expect(completedEvent).toBeDefined();
      expect(JSON.parse(completedEvent!.payload_json).thread_root_message_id).toBe(root.id);

      // Agent thread_list remains strictly scoped to group conversations (zero Agent Context regression).
      expect(listAgentFollowedThreads(db, 'a1', ['chat'])).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('idempotently backfills direct-chat thread unread via direct-thread-unread-v1 while ignoring system and external chats', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nano-direct-thread-mig-'));
    const dbPath = join(dir, 'im.sqlite');
    try {
      const db1 = openDatabase(dbPath);
      db1.prepare("DELETE FROM schema_migrations WHERE version='direct-thread-unread-v1'").run();
      db1.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('u1','u1','Alice','o1','2026-01-01T00:00:00Z','active')").run();
      db1.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('u2','u2','Bob','o1','2026-01-01T00:00:00Z','active')").run();
      db1.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,created_at) VALUES('dm1','DM','direct','o1','u1','2026-01-01T00:00:00Z')").run();
      db1.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,external_source,created_at) VALUES('ext1','Ext','direct','o1','u1','feishu','2026-01-01T00:00:00Z')").run();

      // Messages in dm1: root (rowid 1), read reply (rowid 2), main message (rowid 3 = watermark), unread reply (rowid 4), system notice in thread (rowid 5).
      db1.prepare("INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,delivery_status,created_at) VALUES('m-root','dm1','u1','user','root','completed','2026-01-01T00:01:00Z')").run();
      db1.prepare("INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,delivery_status,created_at,thread_root_id) VALUES('m-read-reply','dm1','u2','user','old reply','completed','2026-01-01T00:02:00Z','m-root')").run();
      db1.prepare("INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,delivery_status,created_at) VALUES('m-main','dm1','u2','user','main','completed','2026-01-01T00:03:00Z')").run();
      db1.prepare("INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,delivery_status,created_at,thread_root_id) VALUES('m-unread-reply','dm1','u2','user','new reply','completed','2026-01-01T00:04:00Z','m-root')").run();
      db1.prepare("INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,delivery_status,created_at,thread_root_id,system_notice_json) VALUES('m-sys','dm1','u2','system','notice','completed','2026-01-01T00:05:00Z','m-root','{\"kind\":\"info\"}')").run();
      db1.prepare("INSERT INTO conversation_participants(conversation_id,user_id,unread_count,last_read_message_id) VALUES('dm1','u1',2,'m-main')").run();
      db1.prepare("INSERT INTO conversation_participants(conversation_id,user_id,unread_count,last_read_message_id) VALUES('dm1','u2',0,'m-main')").run();

      // External chat with thread_root_id should be ignored.
      db1.prepare("INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,delivery_status,created_at) VALUES('e-root','ext1','u1','user','ext root','completed','2026-01-01T00:01:00Z')").run();
      db1.prepare("INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,delivery_status,created_at,thread_root_id) VALUES('e-reply','ext1','u2','user','ext reply','completed','2026-01-01T00:02:00Z','e-root')").run();
      db1.prepare("INSERT INTO conversation_participants(conversation_id,user_id,unread_count) VALUES('ext1','u1',1)").run();
      db1.close();

      // Reopen triggers direct-thread-unread-v1 migration.
      const db2 = openDatabase(dbPath);
      const followU1 = db2.prepare("SELECT following, unread_count FROM thread_follows WHERE conversation_id='dm1' AND root_message_id='m-root' AND user_id='u1'").get() as { following: number; unread_count: number };
      expect(followU1).toEqual({ following: 1, unread_count: 1 });
      const partU1 = db2.prepare("SELECT unread_count FROM conversation_participants WHERE conversation_id='dm1' AND user_id='u1'").get() as { unread_count: number };
      expect(partU1.unread_count).toBe(1);
      expect(db2.prepare("SELECT 1 FROM thread_follows WHERE conversation_id='ext1'").get()).toBeUndefined();
      expect(db2.prepare("SELECT 1 FROM thread_deliveries WHERE message_id='m-sys'").get()).toBeUndefined();
      expect(db2.prepare("SELECT 1 FROM thread_deliveries WHERE message_id='m-read-reply'").get()).toBeUndefined();
      db2.close();

      // Reopen a second time: completely idempotent.
      const db3 = openDatabase(dbPath);
      const followAgain = db3.prepare("SELECT following, unread_count FROM thread_follows WHERE conversation_id='dm1' AND root_message_id='m-root' AND user_id='u1'").get() as { following: number; unread_count: number };
      expect(followAgain).toEqual({ following: 1, unread_count: 1 });
      db3.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
