import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { registerMessagingRoutes } from '../src/messaging.js';
import { personalFixture } from './personal-fixture.js';

it('reads bounded main-message context in both directions with current access and no read watermark', async () => {
  const { ctx, db } = personalFixture();
  const app = Fastify();
  registerMessagingRoutes(app, ctx);
  try {
    const ids = Array.from({ length: 120 }, (_, i) => ctx.messaging.insertMessage('peer', 'u2', 'user', String(i)).id);
    const thread = ctx.messaging.insertMessage('peer', 'u2', 'user', 'reply', [], null, 'completed', {thread_root_id:ids[60]});
    const get = (id: string, direction = 'around') => app.inject({
      url: `/im/v1/conversations/peer/messages/${id}/context?direction=${direction}`, headers: {'x-user':'u1'},
    });
    const unread = () => db.prepare("SELECT unread_count FROM conversation_participants WHERE conversation_id='peer' AND user_id='u1'").get();
    const initial = unread();
    const middle = await get(ids[60]);
    expect(middle.statusCode).toBe(200);
    const page = middle.json();
    const messages = (body: typeof page) => body.items.filter((item: any) => item.type === 'message').map((item: any) => item.message.id);
    expect(messages(page)).toEqual(ids.slice(35,86));
    const older = (await get(page.previous_cursor, 'before')).json();
    const newer = (await get(page.next_cursor, 'after')).json();
    expect(messages(older)).toEqual(ids.slice(0,35));
    expect(older.previous_cursor).toBeNull();
    expect(messages(newer)).toEqual(ids.slice(86));
    expect(newer.next_cursor).toBeNull();
    expect(unread()).toEqual(initial);
    expect((await get(thread.id)).statusCode).toBe(404);
    const elsewhere = ctx.messaging.insertMessage('chat','u1','user','elsewhere');
    expect((await get(elsewhere.id)).statusCode).toBe(404);
    db.prepare("DELETE FROM conversation_participants WHERE conversation_id='peer' AND user_id='u1'").run();
    expect((await get(ids[60])).statusCode).toBe(404);
  } finally { await app.close(); }
});
