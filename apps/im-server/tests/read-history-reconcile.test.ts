import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { registerMessagingRoutes } from '../src/messaging.js';
import { personalFixture } from './personal-fixture.js';

it('reconciles stable text in the authorized conversation without exposing media, other IDs or marking replies read', async () => {
  const { ctx, db } = personalFixture();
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
    const before = unread();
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
    db.prepare("UPDATE messages SET delivery_status='failed' WHERE id=?").run(root.id);
    expect((await reconcile([reply.id])).json().items[0].message).toBeNull();

    ctx.messaging.records.discard(reply.id);
    expect((await reconcile([reply.id])).json().items[0].message).toBeNull();

    db.prepare("UPDATE conversations SET type='group',visibility='public' WHERE id='peer'").run();
    db.prepare("DELETE FROM conversation_participants WHERE conversation_id='peer' AND user_id='u1'").run();
    expect((await reconcile([])).json()).toMatchObject({access: 'visitor', dissolved_at: null, items: []});
    db.prepare("UPDATE conversations SET dissolved_at='today' WHERE id='peer'").run();
    expect((await reconcile([])).json().dissolved_at).toBe('today');
    expect((await reconcile(Array(51).fill('id'))).statusCode).toBe(400);
    db.prepare("UPDATE conversations SET visibility='private' WHERE id='peer'").run();
    expect((await reconcile([])).statusCode).toBe(404);
  } finally { await app.close(); }
});
