import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { registerMessagingRoutes } from '../src/messaging.js';
import { transaction } from '../src/context.js';
import { personalFixture } from './personal-fixture.js';

it('reconciles stable text in the authorized conversation without exposing media, other IDs or marking replies read', async () => {
  const { ctx, db } = personalFixture();
  db.prepare("UPDATE users SET password_hash='test-fixture' WHERE id IN ('u1','u2')").run();
  const app = Fastify();
  registerMessagingRoutes(app, ctx);
  const reconcile = (ids: string[], cid = 'peer') => app.inject({
    method: 'POST', url: `/im/v1/conversations/${cid}/read-history/reconcile`,
    headers: { 'x-user': 'u1' }, payload: { message_ids: ids },
  });
  try {
    const root = ctx.messaging.insertMessage('peer', 'u2', 'user', 'Root: **review** <mention type="user" target_id="u1" />');
    const content = 'First **bold** line\n\n[Report](https://im.test/secret) ![preview][image]\n\n`some code`\n\n[image]: data:image/png;base64,PRIVATEPIXELS';
    const reply = ctx.messaging.insertMessage('peer', 'a1', 'agent', content, [], null, 'completed', { thread_root_id: root.id });
    const elsewhere = ctx.messaging.insertMessage('chat', 'u1', 'user', 'private');
    const running = ctx.messaging.insertMessage('peer', 'a1', 'agent', 'draft', [], null, 'running');
    const imageOnly = ctx.messaging.insertMessage('peer', 'a1', 'agent', '![](https://secret/image.png)');
    const unread = () => db.prepare("SELECT unread_count FROM conversation_participants WHERE conversation_id='peer' AND user_id='u1'").get();
    const literal = ctx.messaging.insertMessage('peer','u2','user','用 <section> 标签');
    const agentLiteral = ctx.messaging.insertMessage('peer','a1','agent','用 <section> 标签',[],null,'completed');
    const before = unread();
    expect((await reconcile([agentLiteral.id])).json().items[0].message.text).toBe('用 <section> 标签');
    expect((await reconcile([literal.id])).json().items[0].message.text).toBe('用 <section> 标签');
    const requested = [reply.id, root.id, 'missing', elsewhere.id, running.id, imageOnly.id];
    const res = await reconcile(requested);
    expect(res.statusCode).toBe(200);
    const page = res.json();
    expect(page).toMatchObject({access: 'member', dissolved_at: null, execution_cleanup_revision: 0});
    expect(page.items.map((item: {id: string}) => item.id)).toEqual(requested);
    expect(page.items[0].message).toEqual({
      id: reply.id, root_id: root.id, author: reply.sender.display_name, text: 'First bold line\n\nReport\n\nsome code',
      created_at: reply.created_at, position: expect.any(Number),
    });
    expect(page.items[1].message.text).toBe('Root: review @u1');
    expect(page.items[0].message.position).toBeGreaterThan(page.items[1].message.position);
    expect(page.items.slice(2).every((item: {message: unknown}) => item.message === null)).toBe(true);
    expect(unread()).toEqual(before);
    const mixed = ctx.messaging.insertMessage('peer','u1','user',
      '1. keep this ![chart](https://cdn.test/private) and [Report](file:///tmp/private) with `visible code`', [], null, 'pending');
    expect((await reconcile([mixed.id])).json().items[0].message.text).toBe('1. keep this  and Report with visible code');
    // Remove a previously verified stable reply using the same post-commit event as Gateway discard.
    const sibling = ctx.messaging.insertMessage('peer','a1','agent','other reply', [], null, 'completed', {thread_root_id:root.id});
    const tombstone = transaction(db, () => {
      ctx.messaging.records.discard(reply.id);
      return ctx.messaging.records.chatEvent('peer',null,{type:'message.discarded',
        data:{message_id:reply.id,thread_root_message_id:root.id,reason:'no_reply'}},'completed',false);
    });
    ctx.messaging.publishCommitted(tombstone);
    expect((await reconcile([reply.id,sibling.id])).json().items).toMatchObject([
      {id:reply.id,message:null},{id:sibling.id,message:{text:'other reply'}},
    ]);
    expect(ctx.gateway.broadcast).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({event_type:'message.discarded'}));
    db.prepare("UPDATE messages SET delivery_status='failed' WHERE id=?").run(root.id);
    expect((await reconcile([sibling.id])).json().items[0].message).toBeNull();

    db.prepare("UPDATE conversations SET type='group',visibility='public' WHERE id='peer'").run();
    db.prepare("DELETE FROM conversation_participants WHERE conversation_id='peer' AND user_id='u1'").run();
    expect((await reconcile([])).json()).toMatchObject({access: 'visitor', dissolved_at: null, items: []});
    db.prepare("UPDATE conversations SET dissolved_at='today' WHERE id='peer'").run();
    expect((await reconcile([])).json().dissolved_at).toBe('today');
    expect((await reconcile(Array(51).fill('id'))).statusCode).toBe(400);
    db.prepare("UPDATE conversations SET visibility='private' WHERE id='peer'").run();
    expect((await reconcile([])).statusCode).toBe(404);

    // The owner observes their PA's direct conversation with a different human.
    db.prepare("UPDATE conversation_participants SET user_id='u2' WHERE conversation_id='chat' AND user_id='u1'").run();
    db.prepare("INSERT INTO conversation_execution_cleanup(conversation_id,revision) VALUES('chat',3)").run();
    expect((await reconcile([], 'chat')).json()).toMatchObject({access:'observer', execution_cleanup_revision:3});
    vi.spyOn(ctx.messaging, 'principal').mockReturnValueOnce({kind:'gateway'});
    expect((await reconcile([], 'chat')).statusCode).toBe(403);
    vi.spyOn(ctx.messaging, 'principal').mockReturnValueOnce(ctx.identity.user('a1')!);
    expect((await reconcile([], 'chat')).statusCode).toBe(403);
  } finally { await app.close(); }
});

it('only identifies visible IM authors on explicit opt-in, never an external sender’s shadow account', async () => {
  const { ctx, db } = personalFixture();
  db.prepare("UPDATE users SET password_hash='test-fixture', display_name='Same' WHERE id IN ('u1','u2')").run();
  const app = Fastify();
  registerMessagingRoutes(app, ctx);
  try {
    const mine = ctx.messaging.insertMessage('peer', 'u1', 'user', 'Mine');
    const other = ctx.messaging.insertMessage('peer', 'u2', 'user', 'Other');
    const reply = ctx.messaging.insertMessage('peer', 'a1', 'agent', 'Reply', [], null, 'completed', {thread_root_id:mine.id});
    const mirror = ctx.messaging.insertMessage('peer', 'u1', 'user', 'External', [], null, 'completed',
      {sender_source_id:'private-source',sender_display_name:'Same'});
    const elsewhere = ctx.messaging.insertMessage('chat', 'u1', 'user', 'Elsewhere');
    const reconcile = async (version: string) => (await app.inject({
      method:'POST', url:'/im/v1/conversations/peer/read-history/reconcile',
      headers:{'x-user':'u1','x-crewden-history-author':version},
      payload:{message_ids:[mine.id,other.id,reply.id,mirror.id,elsewhere.id]},
    })).json().items;
    const legacy = await reconcile('0');
    expect(legacy[0].message).not.toHaveProperty('sender_user_id');
    const items = await reconcile('1');
    expect(items).toEqual([
      {id:mine.id,message:{...legacy[0].message,author:'Same',sender_user_id:'u1',sender_type:'user'}},
      {id:other.id,message:{...legacy[1].message,author:'Same',sender_user_id:'u2',sender_type:'user'}},
      {id:reply.id,message:{...legacy[2].message,sender_user_id:'a1',sender_type:'agent'}},
      {id:mirror.id,message:{id:mirror.id,author:'Same',text:'External',root_id:null,created_at:mirror.created_at,position:expect.any(Number)}},
      {id:elsewhere.id,message:null},
    ]);
  } finally { await app.close(); }
});
