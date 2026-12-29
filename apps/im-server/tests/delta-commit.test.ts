import { expect, it, vi } from 'vitest';
import { connectFixtureGateway, fixture } from './control-fixture.js';
import { Gateway } from '../src/gateway.js';
import { Messaging } from '../src/messaging.js';

function setup() {
  const f = fixture();
  const { ctx, db } = f;
  ctx.messaging = new Messaging(ctx);
  const c = connectFixtureGateway(f);
  const g = ctx.gateway = new Gateway(ctx);
  g.nodes.set('n', c);
  const msg = ctx.messaging.insertMessage('chat','a1','agent','',[],null,'running');
  const publish = vi.spyOn(ctx.messaging, 'publishCommitted');
  const send = (text: string, id = msg.id) => g.handle(c, 'node.streaming_delta', {
    node_id: 'n', kind: 'message_delta', message_id: id, delta_text: text,
    lifecycle_revision: 1, idempotency_key: text,
  });
  return { db, g, c, msg, send, publish, text: () => ctx.messaging.records.find(msg.id)?.content };
}

it('shares a durable commit, isolates an invalid writer and publishes ordered UTF-16 offsets only once', async () => {
  const { db, send, publish, text } = setup();
  const exec = vi.spyOn(db, 'exec');
  const results = await Promise.allSettled([send('🙌'), send('bad','missing'), send('🙌'), send('after')]);
  expect(results.map(r => r.status)).toEqual(['fulfilled','rejected','fulfilled','fulfilled']);
  expect(exec.mock.calls.filter(([sql]) => sql === 'COMMIT')).toHaveLength(1);
  expect(text()).toBe('🙌after');
  expect(publish.mock.calls.map(([frame]) => frame.data.offset)).toEqual([0,2]);
});

it('rejects the whole uncommitted batch and allows exact retries', async () => {
  const { db, send, publish, text } = setup();
  const exec = db.exec.bind(db);
  const mock = vi.spyOn(db, 'exec').mockImplementation(sql => {
    if (sql === 'COMMIT') throw Error('disk unavailable');
    exec(sql);
  });
  const results = await Promise.allSettled([send('one'), send('two')]);
  expect(results.every(r => r.status === 'rejected')).toBe(true);
  expect(publish).not.toHaveBeenCalled();
  expect(text()).toBe('');
  mock.mockRestore();
  await Promise.all([send('one'),send('two')]);
  expect(text()).toBe('onetwo');
});

it('checks binding at flush and never appends after a terminal fact', async () => {
  const { g, c, msg, send, text } = setup();
  const stale = send('stale');
  g.nodes.delete('n');
  await expect(stale).rejects.toMatchObject({statusCode:403});
  g.nodes.set('n',c);
  await Promise.all([send('first'), g.handle(c,'node.streaming_delta',{
    node_id:'n',kind:'message_completed',message_id:msg.id,lifecycle_revision:1,
  })]);
  await send('late');
  expect(text()).toBe('first');
});
