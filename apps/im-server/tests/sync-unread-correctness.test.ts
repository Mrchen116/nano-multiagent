import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type WebSocket from 'ws';
import { fixture, connectFixtureGateway } from './control-fixture.js';
import { Gateway } from '../src/gateway.js';
import { Messaging, registerMessagingRoutes } from '../src/messaging.js';
import { applyCollaborationScopeTransitionInTx } from '../src/collaboration.js';
import { projectBroadcastNotificationHints } from '../src/notification-projector.js';
import { one, transaction } from '../src/context.js';

const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

function setup() {
  const f = fixture();
  const { db, ctx } = f;
  ctx.messaging = new Messaging(ctx);
  const connection = connectFixtureGateway(f);
  ctx.gateway = new Gateway(ctx);
  const broadcasts: Array<{ audience: unknown; frame: Record<string, any> }> = [];
  const origBroadcast = ctx.gateway.broadcast.bind(ctx.gateway);
  ctx.gateway.broadcast = vi.fn((audience: any, frame: any) => {
    broadcasts.push({ audience, frame });
    return origBroadcast(audience, frame);
  });
  ctx.gateway.register(connection, { node_id: 'n', agents: ['a'], capabilities: { agent_lifecycle_v1: true } });
  const app = Fastify();
  apps.push(app);
  registerMessagingRoutes(app, ctx);
  return { ...f, ctx, connection, app, broadcasts };
}

describe('bugfix-990: im-server sync, unread, discard, 1v1 thread hint & rename', () => {
  it('emits resync_required(cursor_ahead_of_event_store) without skipping cursor/presence tail when cursor > top', () => {
    const { db, ctx } = setup();
    const sent: Array<Record<string, any>> = [];
    const socket = {
      readyState: 1,
      bufferedAmount: 0,
      send(raw: string) { sent.push(JSON.parse(raw)); },
      close() {},
    } as unknown as WebSocket;
    const browser = { socket, userId: 'u1', sessionId: 'sess-u1', ready: false, cursor: 0 };
    ctx.gateway.replay(browser, 9999, 'stale-contacts-rev');

    expect(sent).toContainEqual({ op: 'resync_required', reason: 'cursor_ahead_of_event_store' });
    expect(browser.ready).toBe(true);
    const top = one(db, 'SELECT COALESCE(MAX(event_id),0) n FROM conversation_events')!.n;
    expect(browser.cursor).toBe(top);
    expect(sent.some(f => f.event_type === 'contacts.changed')).toBe(true);
    expect(sent.some(f => f.event_type === 'node.status_changed')).toBe(true);
  });

  it('records exact UTF-16 offset on message.delta including emoji surrogate pairs', async () => {
    const { ctx, connection, broadcasts } = setup();
    const started = ((await ctx.gateway.handle(connection, 'node.streaming_delta', {
      node_id: 'n',
      agent_id: 'a',
      conversation_id: 'chat',
      kind: 'turn_start',
      lifecycle_revision: 1,
    })) as { payload: { message_id: string } }).payload;

    await ctx.gateway.handle(connection, 'node.streaming_delta', {
      node_id: 'n',
      kind: 'message_delta',
      message_id: started.message_id,
      delta_text: 'Hi😀',
      idempotency_key: 'd1',
      lifecycle_revision: 1,
    });
    await ctx.gateway.handle(connection, 'node.streaming_delta', {
      node_id: 'n',
      kind: 'message_delta',
      message_id: started.message_id,
      delta_text: ' world',
      idempotency_key: 'd2',
      lifecycle_revision: 1,
    });

    const deltas = broadcasts.filter(b => b.frame.event_type === 'message.delta').map(b => b.frame.data);
    expect(deltas).toHaveLength(2);
    expect(deltas[0]).toMatchObject({ delta_text: 'Hi😀', offset: 0 });
    // 'Hi😀'.length === 4 in UTF-16 (surrogate pair = 2 code units)
    expect(deltas[1]).toMatchObject({ delta_text: ' world', offset: 4 });
  });

  it('repairs dangling last_read_message_id on main and thread discard and never decrements sender unread', async () => {
    const { db, ctx, connection, app } = setup();
    const m1 = ctx.messaging.insertMessage('chat', 'a1', 'agent', 'first');
    const m2 = ctx.messaging.insertMessage('chat', 'a1', 'agent', 'second');
    const started = ((await ctx.gateway.handle(connection, 'node.streaming_delta', {
      node_id: 'n',
      agent_id: 'a',
      conversation_id: 'chat',
      kind: 'turn_start',
      lifecycle_revision: 1,
    })) as { payload: { message_id: string } }).payload;

    // u1 marks up to the running placeholder as read (m1, m2, started are all read).
    const r1 = await app.inject({
      method: 'POST',
      url: '/im/v1/conversations/chat/read',
      headers: { 'x-user': 'u1' },
      payload: { last_read_message_id: started.message_id },
    });
    expect(r1.statusCode).toBe(200);
    // Give sender a1 an independent unread count and no watermark to verify discard does not decrement sender unread.
    db.prepare('UPDATE conversation_participants SET unread_count=2, last_read_message_id=NULL WHERE conversation_id=? AND user_id=?').run('chat', 'a1');

    await ctx.gateway.handle(connection, 'node.streaming_delta', {
      node_id: 'n',
      kind: 'message_discarded',
      message_id: started.message_id,
      conversation_id: 'chat',
      lifecycle_revision: 1,
      reason: 'no_reply',
    });

    const pU1 = one(db, 'SELECT unread_count, last_read_message_id FROM conversation_participants WHERE conversation_id=? AND user_id=?', 'chat', 'u1');
    expect(pU1?.last_read_message_id).toBe(m2.id);
    expect(pU1?.unread_count).toBe(0);
    const pA1 = one(db, 'SELECT unread_count FROM conversation_participants WHERE conversation_id=? AND user_id=?', 'chat', 'a1');
    expect(pA1?.unread_count).toBe(2);

    // Re-marking older m1 must NOT regress watermark backward to m1 or create fake unread for m2!
    await app.inject({
      method: 'POST',
      url: '/im/v1/conversations/chat/read',
      headers: { 'x-user': 'u1' },
      payload: { last_read_message_id: m1.id },
    });
    const afterOldRead = one(db, 'SELECT unread_count, last_read_message_id FROM conversation_participants WHERE conversation_id=? AND user_id=?', 'chat', 'u1');
    expect(afterOldRead?.last_read_message_id).toBe(m2.id);
    expect(afterOldRead?.unread_count).toBe(0);

    // Thread reply discard also repairs thread_follows.last_read_message_id.
    const rootByU1 = ctx.messaging.insertMessage('chat', 'u1', 'user', 'thread root');
    const t1 = ctx.messaging.insertMessage('chat', 'a1', 'agent', 'reply 1', [], null, 'completed', { thread_root_id: rootByU1.id });
    const tRunning = ((await ctx.gateway.handle(connection, 'node.streaming_delta', {
      node_id: 'n',
      agent_id: 'a',
      conversation_id: 'chat',
      thread_root_message_id: rootByU1.id,
      kind: 'turn_start',
      lifecycle_revision: 1,
    })) as { payload: { message_id: string } }).payload;
    await app.inject({
      method: 'POST',
      url: '/im/v1/conversations/chat/read',
      headers: { 'x-user': 'u1' },
      payload: { last_read_message_id: tRunning.message_id },
    });
    await ctx.gateway.handle(connection, 'node.streaming_delta', {
      node_id: 'n',
      kind: 'message_discarded',
      message_id: tRunning.message_id,
      conversation_id: 'chat',
      lifecycle_revision: 1,
      reason: 'no_reply',
    });
    const follow = one(db, 'SELECT last_read_message_id, unread_count FROM thread_follows WHERE conversation_id=? AND root_message_id=? AND user_id=?', 'chat', rootByU1.id, 'u1');
    expect(follow?.last_read_message_id).toBe(t1.id);
    expect(follow?.unread_count).toBe(0);
  });

  it('rolls back unread_count when collaboration scope revocation deletes an empty running main placeholder', async () => {
    const { db, ctx, connection } = setup();
    // Create a group with u1 (owner of agent a), u2 (colleague), and agent a1.
    db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,visibility,created_at) VALUES('grp','Team','group','u1','u1','private',?)").run(new Date().toISOString());
    for (const uid of ['u1', 'u2', 'a1']) {
      db.prepare('INSERT INTO conversation_participants(conversation_id,user_id,unread_count) VALUES(?,?,0)').run('grp', uid);
    }
    await ctx.gateway.handle(connection, 'node.streaming_delta', {
      node_id: 'n',
      agent_id: 'a',
      conversation_id: 'grp',
      kind: 'turn_start',
      lifecycle_revision: 1,
    });
    expect(one(db, 'SELECT unread_count FROM conversation_participants WHERE conversation_id=? AND user_id=?', 'grp', 'u2')?.unread_count).toBe(1);

    transaction(db, () => {
      db.prepare("UPDATE agent_profiles SET collaboration_scope='owner_only' WHERE agent_id='a'").run();
      applyCollaborationScopeTransitionInTx(db, 'a', 'team', 'owner_only', 'u1');
    });

    expect(one(db, 'SELECT unread_count FROM conversation_participants WHERE conversation_id=? AND user_id=?', 'grp', 'u2')?.unread_count).toBe(0);
  });

  it('includes thread_root_message_id and ?thread= target_route in 1v1 direct thread notification_hint', () => {
    const { db, ctx } = setup();
    db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,visibility,created_at) VALUES('dm1','DM','direct','u1','u1','private',?)").run(new Date().toISOString());
    for (const uid of ['u1', 'a1']) {
      db.prepare('INSERT INTO conversation_participants(conversation_id,user_id,unread_count) VALUES(?,?,0)').run('dm1', uid);
    }
    const root = ctx.messaging.insertMessage('dm1', 'u1', 'user', 'root in 1v1');
    const reply = ctx.messaging.insertMessage('dm1', 'a1', 'agent', 'thread reply in 1v1', [], null, 'completed', { thread_root_id: root.id });

    const hint = projectBroadcastNotificationHints(db, ['u1'], {
      op: 'event',
      event_type: 'message.completed',
      event_id: 99,
      conversation_id: 'dm1',
      data: {
        conversation_id: 'dm1',
        message_id: reply.id,
        sender_type: 'agent',
        sender_user_id: 'a1',
        content: 'thread reply in 1v1',
        thread_root_message_id: root.id,
      },
    }).get('u1');
    expect(hint?.thread_root_message_id).toBe(root.id);
    expect(hint?.target_route).toBe(`/chat/dm1?thread=${encodeURIComponent(root.id)}`);
  });

  it('broadcasts lightweight conversation.updated to conversation-readers on title-only rename without membership_changed', async () => {
    const { db, app, broadcasts } = setup();
    db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,visibility,created_at) VALUES('grp','Old Name','group','u1','u1','private',?)").run(new Date().toISOString());
    for (const uid of ['u1', 'u2']) {
      db.prepare('INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,?)').run('grp', uid);
    }
    broadcasts.length = 0;

    const res = await app.inject({
      method: 'PATCH',
      url: '/im/v1/conversations/grp',
      headers: { 'x-user': 'u1' },
      payload: { title: 'New Name' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().title).toBe('New Name');

    expect(broadcasts.some(b => b.frame.event_type === 'conversation.membership_changed')).toBe(false);
    expect(broadcasts).toContainEqual({
      audience: 'conversation-readers',
      frame: {
        op: 'event',
        event_type: 'conversation.updated',
        conversation_id: 'grp',
        data: { conversation_id: 'grp', title: 'New Name' },
      },
    });
  });
});
