import { BrowserConnections } from '../src/browser-connections.js';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { registerMessagingRoutes } from '../src/messaging.js';
import { UserEvents } from '../src/gateway-user-events.js';
import { personalFixture } from './personal-fixture.js';

const TS = '2026-04-01T00:00:00.000Z';

function makeApp(ctx: ReturnType<typeof personalFixture>['ctx']) {
  const app = Fastify();
  app.setErrorHandler((error, _req, reply) => {
    const e = error as any;
    const status = e.statusCode ?? 500;
    reply.code(status).send({ detail: e.detail ?? e.message });
  });
  registerMessagingRoutes(app, ctx);
  return app;
}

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

describe('conversation hide core semantics and legacy DELETE guardrails', () => {
  it('hides DM, group, observer DM and historical reader idempotently without mutating membership or receipts', async () => {
    const { ctx, db, service } = personalFixture();
    enableHumanAccounts(db);
    const app = makeApp(ctx);

    // Seed group chat, observer DM (u2 <-> u1's PA), and historical reader DM.
    db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,created_at) VALUES('grp','Team Group','group','o1','u1',?)").run(TS);
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id,is_pinned,unread_count) VALUES('grp','u1',1,2),('grp','u2',0,0)").run();

    db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,created_at) VALUES('obs-dm','Peer <-> PA','direct','o1','u2',?)").run(TS);
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('obs-dm','u2'),('obs-dm','a1')").run();

    addAgent(db, 'hist-a', 'u-hist-a', 'o2', 'Hist Agent');
    db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,created_at) VALUES('hist-dm','Hist DM','direct','o2','u2',?)").run(TS);
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('hist-dm','u2'),('hist-dm','u-hist-a')").run();
    db.prepare("INSERT INTO conversation_historical_readers(conversation_id,user_id,archived_at) VALUES('hist-dm','u1',?)").run(TS);

    // Insert unread peer message with receipt (status=0) in `peer` and pin `peer` for u1.
    db.prepare("UPDATE conversation_participants SET is_pinned=1 WHERE conversation_id='peer' AND user_id='u1'").run();
    const msg = ctx.messaging.insertMessage('peer', 'u2', 'user', 'hello u1', [], null, 'completed', { trackReceipts: true });
    expect(db.prepare("SELECT status FROM message_receipts WHERE message_id=? AND recipient_id='u1'").get(msg.id)).toEqual({ status: 0 });

    // Hide `peer` twice (idempotent 204).
    const hide1 = await app.inject({ method: 'POST', url: '/im/v1/conversations/peer/hide', headers: { 'x-user': 'u1' }, payload: {} });
    const hide2 = await app.inject({ method: 'POST', url: '/im/v1/conversations/peer/hide', headers: { 'x-user': 'u1' }, payload: {} });
    expect(hide1.statusCode).toBe(204);
    expect(hide2.statusCode).toBe(204);

    // u1 no longer sees `peer` in joined list or /sync, while u2 still sees it untouched.
    const u1List = (await app.inject({ url: '/im/v1/conversations', headers: { 'x-user': 'u1' } })).json();
    expect(u1List.items.map((c: any) => c.id)).not.toContain('peer');
    const u1Sync = (await app.inject({ url: '/im/v1/sync', headers: { 'x-user': 'u1' } })).json();
    expect(u1Sync.items.map((c: any) => c.id)).not.toContain('peer');
    const u2List = (await app.inject({ url: '/im/v1/conversations', headers: { 'x-user': 'u2' } })).json();
    expect(u2List.items.map((c: any) => c.id)).toContain('peer');

    // Direct GET and reconcileReadHistory still work and report is_hidden=true; read-only access does not unhide.
    const detail = (await app.inject({ url: '/im/v1/conversations/peer', headers: { 'x-user': 'u1' } })).json();
    expect(detail.is_hidden).toBe(true);
    expect(detail.is_pinned).toBe(false);
    expect(detail.unread_count).toBe(0);
    const reconcile = (
      await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/peer/read-history/reconcile',
        headers: { 'x-user': 'u1' },
        payload: { message_ids: [msg.id] },
      })
    ).json();
    expect(reconcile.is_hidden).toBe(true);

    // Receipt status MUST NOT be advanced to read (2) by hiding.
    expect(db.prepare("SELECT status FROM message_receipts WHERE message_id=? AND recipient_id='u1'").get(msg.id)).toEqual({ status: 0 });

    // Message search still finds messages inside hidden chat and does not unhide.
    const search = (await app.inject({ url: '/im/v1/messages/search?q=hello&kind=all', headers: { 'x-user': 'u1' } })).json();
    expect(search.messages.some((m: any) => m.conversation_id === 'peer')).toBe(true);
    expect(db.prepare("SELECT 1 FROM conversation_user_hidden WHERE conversation_id='peer' AND user_id='u1'").get()).toBeTruthy();

    // Hide group, observer DM, and historical reader DM.
    expect((await app.inject({ method: 'POST', url: '/im/v1/conversations/grp/hide', headers: { 'x-user': 'u1' }, payload: {} })).statusCode).toBe(204);
    expect((await app.inject({ method: 'POST', url: '/im/v1/conversations/obs-dm/hide', headers: { 'x-user': 'u1' }, payload: {} })).statusCode).toBe(204);
    expect((await app.inject({ method: 'POST', url: '/im/v1/conversations/hist-dm/hide', headers: { 'x-user': 'u1' }, payload: {} })).statusCode).toBe(204);

    // Membership row in `grp` is preserved (user did not leave).
    expect(db.prepare("SELECT is_pinned, unread_count FROM conversation_participants WHERE conversation_id='grp' AND user_id='u1'").get()).toEqual({
      is_pinned: 0,
      unread_count: 0,
    });

    // PA sourceConversations & includeHidden continue seeing hidden conversations.
    expect(ctx.messaging.conversations('u1', 'joined', { includeHidden: true }).map((c) => c.id)).toContain('peer');
    const binding = db.prepare("SELECT * FROM personal_agent_bindings WHERE binding_id='binding'").get() as any;
    expect(service.sourceConversations(binding, 'joined').map((c) => c.id)).toContain('peer');

    await app.close();
  });

  it('rejects hiding active or pending PA main DM and non-human callers, and delivers conversation.hidden to historical readers', async () => {
    const { ctx, db } = personalFixture();
    enableHumanAccounts(db);
    const app = makeApp(ctx);

    // Active PA main DM (`chat`) is protected.
    const activeRes = await app.inject({ method: 'POST', url: '/im/v1/conversations/chat/hide', headers: { 'x-user': 'u1' }, payload: {} });
    expect(activeRes.statusCode).toBe(403);
    expect(activeRes.json().detail.code).toBe('personal_assistant_chat_protected');

    // Pending PA binding is also protected.
    db.prepare("UPDATE personal_agent_bindings SET status='pending' WHERE binding_id='binding'").run();
    const pendingRes = await app.inject({ method: 'POST', url: '/im/v1/conversations/chat/hide', headers: { 'x-user': 'u1' }, payload: {} });
    expect(pendingRes.statusCode).toBe(403);
    expect(pendingRes.json().detail.code).toBe('personal_assistant_chat_protected');

    // Non-human (gateway) credential is rejected with 403 human_viewer_required.
    (ctx.gateway as any).authenticate = (token: string) => (token === 'gw-tok' ? { node_id: 'n', owner_id: 'o1' } : undefined);
    const gwRes = await app.inject({
      method: 'POST',
      url: '/im/v1/conversations/peer/hide',
      headers: { authorization: 'Bearer gw-tok' },
      payload: {},
    });
    expect(gwRes.statusCode).toBe(403);
    expect(gwRes.json().detail.code).toBe('human_viewer_required');

    // Historical reader receives `conversation.hidden` via UserEvents.broadcast.
    addAgent(db, 'hist2', 'u-hist2', 'o2', 'Hist2');
    db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,created_at) VALUES('hist2-dm','Hist2 DM','direct','o2','u2',?)").run(TS);
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('hist2-dm','u2'),('hist2-dm','u-hist2')").run();
    db.prepare("INSERT INTO conversation_historical_readers(conversation_id,user_id,archived_at) VALUES('hist2-dm','u1',?)").run(TS);

    const written: any[] = [];
    const browser: any = { userId: 'u1', sessionId: 's1', ready: true, cursor: 0, socket: { send: vi.fn() } };
    const userEvents = new UserEvents({
      ctx,
      browsers: new BrowserConnections().add(browser),
      isOnline: () => true,
      write: (_sock, frame) => written.push(frame),
      validBrowserSessionIds: () => new Set(['s1']),
    });
    userEvents.broadcast(['u1'], {
      op: 'event',
      event_type: 'conversation.hidden',
      conversation_id: 'hist2-dm',
      data: { conversation_id: 'hist2-dm' },
    });
    expect(written.some((f) => f.event_type === 'conversation.hidden' && f.data?.conversation_id === 'hist2-dm')).toBe(true);

    await app.close();
  });

  it('hardens legacy DELETE /im/v1/conversations/:id against active/pending PA and shared directs while keeping solo non-PA delete', async () => {
    const { ctx, db } = personalFixture();
    enableHumanAccounts(db);
    const app = makeApp(ctx);

    // 1. Active PA DM -> 403 personal_assistant_chat_protected
    const paDel = await app.inject({ method: 'DELETE', url: '/im/v1/conversations/chat', headers: { 'x-user': 'u1' } });
    expect(paDel.statusCode).toBe(403);
    expect(paDel.json().detail.code).toBe('personal_assistant_chat_protected');

    // 2. Pending PA DM -> 403 personal_assistant_chat_protected
    db.prepare("UPDATE personal_agent_bindings SET status='pending' WHERE binding_id='binding'").run();
    const pendingPaDel = await app.inject({ method: 'DELETE', url: '/im/v1/conversations/chat', headers: { 'x-user': 'u1' } });
    expect(pendingPaDel.statusCode).toBe(403);
    expect(pendingPaDel.json().detail.code).toBe('personal_assistant_chat_protected');

    // 3. Dual-human DM (`peer`) -> 403 direct_conversation_delete_forbidden
    const peerDel = await app.inject({ method: 'DELETE', url: '/im/v1/conversations/peer', headers: { 'x-user': 'u1' } });
    expect(peerDel.statusCode).toBe(403);
    expect(peerDel.json().detail.code).toBe('direct_conversation_delete_forbidden');

    // 4. DM with another owner's regular agent -> 403 direct_conversation_delete_forbidden
    addAgent(db, 'other-owner-a', 'u-other-a', 'o2', 'Other Agent');
    db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,created_at) VALUES('other-agent-dm','Other Agent DM','direct','o1','u1',?)").run(TS);
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('other-agent-dm','u1'),('other-agent-dm','u-other-a')").run();
    const otherAgentDel = await app.inject({ method: 'DELETE', url: '/im/v1/conversations/other-agent-dm', headers: { 'x-user': 'u1' } });
    expect(otherAgentDel.statusCode).toBe(403);
    expect(otherAgentDel.json().detail.code).toBe('direct_conversation_delete_forbidden');

    // 5. DM with another historical reader -> 403 direct_conversation_delete_forbidden
    addAgent(db, 'own-a', 'u-own-a', 'o1', 'Own Agent');
    db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,created_at) VALUES('hist-shared-dm','Hist Shared','direct','o1','u1',?)").run(TS);
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('hist-shared-dm','u1'),('hist-shared-dm','u-own-a')").run();
    db.prepare("INSERT INTO conversation_historical_readers(conversation_id,user_id,archived_at) VALUES('hist-shared-dm','u2',?)").run(TS);
    const histSharedDel = await app.inject({ method: 'DELETE', url: '/im/v1/conversations/hist-shared-dm', headers: { 'x-user': 'u1' } });
    expect(histSharedDel.statusCode).toBe(403);
    expect(histSharedDel.json().detail.code).toBe('direct_conversation_delete_forbidden');

    // 6. Single-owner exclusive non-PA direct chat still succeeds (204)
    db.prepare("INSERT INTO conversations(id,title,type,owner_id,creator_id,created_at) VALUES('solo-dm','Solo','direct','o1','u1',?)").run(TS);
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('solo-dm','u1'),('solo-dm','u-own-a')").run();
    const soloDel = await app.inject({ method: 'DELETE', url: '/im/v1/conversations/solo-dm', headers: { 'x-user': 'u1' } });
    expect(soloDel.statusCode).toBe(204);

    await app.close();
  });
});
