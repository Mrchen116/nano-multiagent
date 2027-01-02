import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { ChatStreaming } from '../src/chat-streaming.js';
import { registerConversationActions } from '../src/conversation-actions.js';
import { registerMessagingRoutes } from '../src/messaging.js';
import { projectBroadcastNotificationHints } from '../src/notification-projector.js';
import { personalFixture } from './personal-fixture.js';

const TS = '2026-04-01T00:00:00.000Z';

function enableHumanAccounts(db: ReturnType<typeof personalFixture>['db']) {
  db.prepare("UPDATE users SET password_hash='hash' WHERE username NOT LIKE 'agent:%' AND username NOT LIKE 'shadow:%' AND username!='system'").run();
}

function addAgent(
  db: ReturnType<typeof personalFixture>['db'],
  agentId: string,
  userId: string,
  ownerId: string,
  displayName = agentId,
) {
  db.prepare(
    `INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,created_at,updated_at)
     VALUES(?,?,'n',?,?,?)`,
  ).run(agentId, ownerId, displayName, TS, TS);
  db.prepare(
    `INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status)
     VALUES(?,?,?,?,?,'active')`,
  ).run(userId, `agent:${agentId}`, displayName, ownerId, TS);
}

describe('conversation unhide precision, hide-while-running unread, and notification suppression', () => {
  it('suppresses notification_hint unread/eligibility while hidden, does not unhide on running/discard, and restores unread on complete', async () => {
    const { ctx, db } = personalFixture();
    enableHumanAccounts(db);
    const app = Fastify();
    registerMessagingRoutes(app, ctx);
    addAgent(db, 'bot1', 'u-bot1', 'o1', 'Bot 1');

    db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,created_at) VALUES('bot-dm','Bot DM','direct','o1','u1',?)").run(TS);
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id,is_muted) VALUES('bot-dm','u1',1),('bot-dm','u-bot1',0)").run();

    const prevMsg = ctx.messaging.insertMessage('bot-dm', 'u1', 'user', 'prior message', [], null, 'completed');
    const broadcasts: Array<{ audience: any; frame: any }> = [];
    ctx.gateway.broadcast = vi.fn((audience: any, frame: any) => {
      broadcasts.push({ audience, frame });
    }) as any;

    const streaming = new ChatStreaming(db, ctx.messaging.records, {
      workerPermissions: ctx.messaging.workerPermissions,
      requireAgent: (_c, id) => ({ agent_id: id, work_mode: 'single_thread' }),
      requirePersonalConversation: () => {},
      agentUserId: (id) => ctx.messaging.agentUser(id).id,
      resolveTarget: (id, target) => ctx.messaging.resolveTarget(id, target),
      access: () => {},
      groupReply: () => [],
      publishCommitted: (frame) => ctx.messaging.publishCommitted(frame),
      publishUnhidden: (cid, userIds) => ctx.messaging.publishUnhidden(cid, userIds),
    });
    const conn = { node_id: 'n', owner_id: 'o1', node_epoch: 1 };

    // Hide conversation first.
    expect((await app.inject({ method: 'POST', url: '/im/v1/conversations/bot-dm/hide', headers: { 'x-user': 'u1' }, payload: {} })).statusCode).toBe(204);
    broadcasts.length = 0;

    // 1. turn_start (running) MUST NOT unhide and notification_hint MUST suppress eligible + conversation_unread.
    const started = streaming.receive(conn, {
      kind: 'turn_start',
      run_id: 'run-discard',
      agent_id: 'bot1',
      conversation_id: 'bot-dm',
    });
    expect(db.prepare("SELECT 1 FROM conversation_user_hidden WHERE conversation_id='bot-dm' AND user_id='u1'").get()).toBeTruthy();
    expect(broadcasts.some((b) => b.frame.event_type === 'conversation.unhidden')).toBe(false);

    const runningHint = projectBroadcastNotificationHints(db, ['u1'], {
      event_id: 1,
      event_type: 'message.created',
      conversation_id: 'bot-dm',
      message_id: started.message_id,
      data: { conversation_id: 'bot-dm', message_id: started.message_id, sender_user_id: 'u-bot1', sender_type: 'agent', delivery_status: 'running', content: '' },
    }).get('u1');
    expect(runningHint?.eligible).toBe(false);
    expect(runningHint?.conversation_unread).toBeUndefined();

    const receiptHint = projectBroadcastNotificationHints(db, ['u1'], {
      event_id: 2,
      event_type: 'message.receipts_changed',
      conversation_id: 'bot-dm',
      data: { conversation_id: 'bot-dm' },
    }).get('u1');
    expect(receiptHint?.eligible).toBe(false);
    expect(receiptHint?.conversation_unread).toBeUndefined();

    // 2. message_discarded (NO_REPLY) MUST NOT unhide.
    streaming.receive(conn, {
      kind: 'message_discarded',
      run_id: 'run-discard',
      message_id: started.message_id!,
      reason: 'no_reply',
    });
    expect(db.prepare("SELECT 1 FROM conversation_user_hidden WHERE conversation_id='bot-dm' AND user_id='u1'").get()).toBeTruthy();
    expect(broadcasts.some((b) => b.frame.event_type === 'conversation.unhidden')).toBe(false);

    // 3. Hide while a new reply is running -> complete() unhides, restores main unread >= 1, preserves is_muted=true, and broadcasts conversation.unhidden.
    // Unhide temporarily, start a running reply, then hide while running!
    db.prepare("DELETE FROM conversation_user_hidden WHERE conversation_id='bot-dm' AND user_id='u1'").run();
    const run2 = streaming.receive(conn, {
      kind: 'turn_start',
      run_id: 'run-complete',
      agent_id: 'bot1',
      conversation_id: 'bot-dm',
    });
    expect((await app.inject({ method: 'POST', url: '/im/v1/conversations/bot-dm/hide', headers: { 'x-user': 'u1' }, payload: {} })).statusCode).toBe(204);
    // Watermark must stop at prevMsg (not the running reply).
    expect(db.prepare("SELECT last_read_message_id, unread_count FROM conversation_participants WHERE conversation_id='bot-dm' AND user_id='u1'").get()).toEqual({
      last_read_message_id: prevMsg.id,
      unread_count: 0,
    });
    broadcasts.length = 0;

    streaming.receive(conn, {
      kind: 'message_completed',
      run_id: 'run-complete',
      message_id: run2.message_id!,
      final_content: 'Done!',
      delivery_status: 'completed',
    });
    expect(db.prepare("SELECT 1 FROM conversation_user_hidden WHERE conversation_id='bot-dm' AND user_id='u1'").get()).toBeUndefined();
    const after = db.prepare("SELECT unread_count, is_muted FROM conversation_participants WHERE conversation_id='bot-dm' AND user_id='u1'").get() as any;
    expect(after.unread_count).toBe(1);
    expect(after.is_muted).toBe(1);
    expect(broadcasts.some((b) => b.frame.event_type === 'conversation.unhidden' && b.audience.includes('u1'))).toBe(true);

    await app.close();
  });

  it('unhides group thread replies only for followed recipients and restores hide-while-running thread unread', async () => {
    const { ctx, db } = personalFixture();
    db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status,password_hash) VALUES('u3','u3','User 3','o3',?,'active','hash')").run(TS);
    enableHumanAccounts(db);
    const app = Fastify();
    registerMessagingRoutes(app, ctx);
    addAgent(db, 'bot2', 'u-bot2', 'o1', 'Bot 2');
    ctx.identity.authenticateRequest = (req: any) =>
      ctx.identity.user(String(req.headers['x-user'] ?? 'u1'))!;

    db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,created_at) VALUES('g1','Group 1','group','o1','u1',?)").run(TS);
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('g1','u1'),('g1','u2'),('g1','u3'),('g1','u-bot2')").run();

    const root = ctx.messaging.insertMessage('g1', 'u1', 'user', 'root topic', [], null, 'completed');
    // u1 follows root (as root author after first reply), u2 follows, u3 does NOT follow.
    db.prepare("INSERT INTO thread_follows(conversation_id,root_message_id,user_id,following,unread_count) VALUES('g1',?,'u1',1,0),('g1',?,'u2',1,0),('g1',?,'u3',0,0)").run(root.id, root.id, root.id);

    // Hide g1 for u1 and u3.
    expect((await app.inject({ method: 'POST', url: '/im/v1/conversations/g1/hide', headers: { 'x-user': 'u1' }, payload: {} })).statusCode).toBe(204);
    expect((await app.inject({ method: 'POST', url: '/im/v1/conversations/g1/hide', headers: { 'x-user': 'u3' }, payload: {} })).statusCode).toBe(204);

    // u2 sends a thread reply -> u1 (following=1) unhides; u3 (following=0) stays hidden!
    const replyRes = await app.inject({
      method: 'POST',
      url: '/im/v1/conversations/g1/messages',
      headers: { 'x-user': 'u2' },
      payload: { sender: { type: 'user', id: 'u2' }, content: 'thread update', thread_root_message_id: root.id },
    });
    expect(replyRes.statusCode).toBe(201);
    expect(db.prepare("SELECT 1 FROM conversation_user_hidden WHERE conversation_id='g1' AND user_id='u1'").get()).toBeUndefined();
    expect(db.prepare("SELECT 1 FROM conversation_user_hidden WHERE conversation_id='g1' AND user_id='u3'").get()).toBeTruthy();

    // Hide-while-running in a group thread: start running reply by bot2, hide g1 for u1, then complete!
    const streaming = new ChatStreaming(db, ctx.messaging.records, {
      workerPermissions: ctx.messaging.workerPermissions,
      requireAgent: (_c, id) => ({ agent_id: id, work_mode: 'single_thread' }),
      requirePersonalConversation: () => {},
      agentUserId: (id) => ctx.messaging.agentUser(id).id,
      resolveTarget: (id, target) => ctx.messaging.resolveTarget(id, target),
      access: () => {},
      groupReply: () => [],
      publishCommitted: (frame) => ctx.messaging.publishCommitted(frame),
      publishUnhidden: (cid, userIds) => ctx.messaging.publishUnhidden(cid, userIds),
    });
    const runThread = streaming.receive({ node_id: 'n', owner_id: 'o1', node_epoch: 1 }, {
      kind: 'turn_start',
      run_id: 'run-thread',
      agent_id: 'bot2',
      conversation_id: 'g1',
      thread_root_message_id: root.id,
    });
    expect((await app.inject({ method: 'POST', url: '/im/v1/conversations/g1/hide', headers: { 'x-user': 'u1' }, payload: {} })).statusCode).toBe(204);
    expect(db.prepare("SELECT unread_count FROM thread_follows WHERE conversation_id='g1' AND root_message_id=? AND user_id='u1'").get(root.id)).toEqual({ unread_count: 0 });

    streaming.receive({ node_id: 'n', owner_id: 'o1', node_epoch: 1 }, {
      kind: 'message_completed',
      run_id: 'run-thread',
      message_id: runThread.message_id!,
      final_content: 'thread done',
      delivery_status: 'completed',
    });
    expect(db.prepare("SELECT 1 FROM conversation_user_hidden WHERE conversation_id='g1' AND user_id='u1'").get()).toBeUndefined();
    expect(db.prepare("SELECT unread_count FROM thread_follows WHERE conversation_id='g1' AND root_message_id=? AND user_id='u1'").get(root.id)).toEqual({ unread_count: 1 });
    expect(db.prepare("SELECT unread_count FROM conversation_participants WHERE conversation_id='g1' AND user_id='u1'").get()).toEqual({ unread_count: 1 });

    await app.close();
  });

  it('unhides only the caller on createConversation direct_key reuse and unhides on externalTerminal', async () => {
    const { ctx, db } = personalFixture();
    enableHumanAccounts(db);
    const app = Fastify();
    registerMessagingRoutes(app, ctx);
    registerConversationActions(app, ctx);

    // Reuse direct_key on peer (`company:default|u1|u2`).
    db.prepare("UPDATE conversations SET direct_key='company:default|u1|u2' WHERE id='peer'").run();
    expect((await app.inject({ method: 'POST', url: '/im/v1/conversations/peer/hide', headers: { 'x-user': 'u1' }, payload: {} })).statusCode).toBe(204);
    expect((await app.inject({ method: 'POST', url: '/im/v1/conversations/peer/hide', headers: { 'x-user': 'u2' }, payload: {} })).statusCode).toBe(204);

    const reopenRes = await app.inject({
      method: 'POST',
      url: '/im/v1/conversations',
      headers: { 'x-user': 'u1' },
      payload: { type: 'direct', title: 'Peer', participants: [{ type: 'user', id: 'u2' }] },
    });
    expect(reopenRes.statusCode).toBe(201);
    expect(reopenRes.json().is_hidden).toBe(false);
    // u1 is unhidden, u2 remains hidden.
    expect(db.prepare("SELECT 1 FROM conversation_user_hidden WHERE conversation_id='peer' AND user_id='u1'").get()).toBeUndefined();
    expect(db.prepare("SELECT 1 FROM conversation_user_hidden WHERE conversation_id='peer' AND user_id='u2'").get()).toBeTruthy();

    // External shadow conversation terminal reconciliation unhides owner.
    addAgent(db, 'ext-a', 'u-ext-a', 'o1', 'Ext Bot');
    db.prepare(
      `INSERT INTO conversations(id,title,type,owner_id,creator_id,config_agent_id,external_source,external_chat_id,created_at)
       VALUES('ext-1','Feishu DM','direct','o1','u1','ext-a','feishu','feishu:app:dm:1',?)`,
    ).run(TS);
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('ext-1','u1'),('ext-1','u-ext-a')").run();
    expect((await app.inject({ method: 'POST', url: '/im/v1/conversations/ext-1/hide', headers: { 'x-user': 'u1' }, payload: {} })).statusCode).toBe(204);

    (ctx.gateway as any).authenticate = (token: string) => (token === 'gw-tok' ? { node_id: 'n', owner_id: 'o1' } : undefined);
    const termRes = await app.inject({
      method: 'PUT',
      url: '/im/v1/conversations/ext-1/external-agent-messages/shadow-1',
      headers: { authorization: 'Bearer gw-tok' },
      payload: { agent_id: 'ext-a', delivery_status: 'completed', elapsed_ms: 120, content: 'reconciled reply' },
    });
    expect(termRes.statusCode).toBe(200);
    expect(db.prepare("SELECT 1 FROM conversation_user_hidden WHERE conversation_id='ext-1' AND user_id='u1'").get()).toBeUndefined();

    await app.close();
  });
});
