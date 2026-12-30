import { expect, it, vi } from 'vitest';
import { connectFixtureGateway, fixture } from './control-fixture.js';
import { Gateway } from '../src/gateway.js';
import { Messaging } from '../src/messaging.js';

function setup() {
  const f = fixture();
  const { ctx, db } = f;
  ctx.messaging = new Messaging(ctx);
  const c = connectFixtureGateway(f);
  const g = (ctx.gateway = new Gateway(ctx));
  g.nodes.set('n', c);
  const msg = ctx.messaging.insertMessage('chat', 'a1', 'agent', '', [], null, 'running');
  const publish = vi.spyOn(ctx.messaging, 'publishCommitted');
  const send = (text: string, id = msg.id) =>
    g.handle(c, 'node.streaming_delta', {
      node_id: 'n',
      kind: 'message_delta',
      message_id: id,
      delta_text: text,
      lifecycle_revision: 1,
      idempotency_key: text,
    });
  return { db, g, c, msg, send, publish, text: () => ctx.messaging.records.find(msg.id)?.content };
}

it('shares a durable commit, isolates an invalid writer and publishes ordered UTF-16 offsets only once', async () => {
  const { db, send, publish, text } = setup();
  const exec = vi.spyOn(db, 'exec');
  const results = await Promise.allSettled([send('🙌'), send('bad', 'missing'), send('🙌'), send('after')]);
  expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
  expect(exec.mock.calls.filter(([sql]) => sql === 'COMMIT')).toHaveLength(1);
  expect(text()).toBe('🙌after');
  expect(publish.mock.calls.map(([frame]) => frame.data.offset)).toEqual([0, 2]);
});

it('rejects the whole uncommitted batch and allows exact retries', async () => {
  const { db, send, publish, text } = setup();
  const exec = db.exec.bind(db);
  const mock = vi.spyOn(db, 'exec').mockImplementation((sql) => {
    if (sql === 'COMMIT') throw Error('disk unavailable');
    exec(sql);
  });
  const results = await Promise.allSettled([send('one'), send('two')]);
  expect(results.every((r) => r.status === 'rejected')).toBe(true);
  expect(publish).not.toHaveBeenCalled();
  expect(text()).toBe('');
  mock.mockRestore();
  await Promise.all([send('one'), send('two')]);
  expect(text()).toBe('onetwo');
});

it('checks binding at flush and never appends after a terminal fact', async () => {
  const { g, c, msg, send, text } = setup();
  const stale = send('stale');
  g.nodes.delete('n');
  await expect(stale).rejects.toMatchObject({ statusCode: 403 });
  g.nodes.set('n', c);
  await Promise.all([
    send('first'),
    g.handle(c, 'node.streaming_delta', {
      node_id: 'n',
      kind: 'message_completed',
      message_id: msg.id,
      lifecycle_revision: 1,
    }),
  ]);
  await send('late');
  expect(text()).toBe('first');
});

it('shares a commit with direct HTTP text while restoring each principal at write time', async () => {
  const { db, send, g, text } = setup();
  db.exec(`INSERT INTO conversations(id,title,type,created_at) VALUES('dm','dm','direct',datetime('now'));
    INSERT INTO conversation_participants(conversation_id,user_id) VALUES('dm','u1'),('dm','u2')`);
  const req = {
    headers: { 'x-user': 'u1' },
    params: { conversation_id: 'dm' },
    query: {},
    body: { sender_user_id: 'u1', content: 'plain' },
  } as any;
  const exec = vi.spyOn(db, 'exec');
  const events = vi.spyOn(g, 'broadcast');
  const delta = send('concurrent');
  const plain = g.ctx.messaging.sendMessage(req);
  await Promise.all([delta, plain]);
  expect(text()).toBe('concurrent');
  expect(exec.mock.calls.filter(([sql]) => sql === 'COMMIT')).toHaveLength(1);
  expect(events.mock.calls.map(([, evt]) => evt.event_type)).toEqual(['message.delta', 'message.created']);
  const next = send('still alive');
  const blocked = g.ctx.messaging.sendMessage(req);
  g.ctx.identity.authenticateRequest = () => {
    throw Error('revoked');
  };
  await expect(blocked).rejects.toThrow('revoked');
  await next;
  expect(db.prepare("SELECT count(*) n FROM messages WHERE conversation_id='dm'").get()?.n).toBe(1);
});
it('rolls back HTTP, receipt, hidden-chat and stream state together and publishes only the retry', async () => {
  const { db, g, send, text } = setup();
  const { messaging } = g.ctx;
  db.exec(`INSERT INTO conversations(id,title,type,created_at) VALUES('dm','dm','direct',datetime('now'));
    INSERT INTO conversation_participants(conversation_id,user_id) VALUES('dm','u1'),('dm','u2');
    INSERT INTO conversation_user_hidden VALUES('dm','u2',datetime('now'));
    UPDATE users SET timezone='Asia/Shanghai' WHERE id='u1'`);
  const req = {
    headers: { 'x-user': 'u1', 'idempotency-key': 'once' },
    params: { conversation_id: 'dm' },
    query: {},
    body: { sender_user_id: 'u1', content: 'plain', timezone: 'Asia/Shanghai' },
  } as any;
  const events = vi.spyOn(g, 'broadcast');
  const staged = vi.spyOn(messaging.records, 'takeDeferredUnhidden');
  const original = db.exec.bind(db);
  const exec = vi.spyOn(db, 'exec').mockImplementation((sql) => {
    if (sql === 'COMMIT') throw Error('disk unavailable');
    original(sql);
  });
  function batch() {
    return Promise.allSettled([
      send('a'),
      messaging.sendMessage(req),
      messaging.commits.enqueue(8, () =>
        messaging.receipts.stage(() =>
          db.prepare("UPDATE message_receipts SET status=1 WHERE recipient_id='u2' RETURNING message_id").all(),
        ),
      ),
    ]);
  }
  expect((await batch()).map((r) => r.status)).toEqual(['rejected', 'rejected', 'rejected']);
  expect(events).not.toHaveBeenCalled();
  expect(staged.mock.results[0].value?.userIds).toEqual(['u2']);
  expect(text()).toBe('');
  expect(db.prepare('SELECT 1 FROM conversation_user_hidden').get()).toBeDefined();
  exec.mockRestore();
  expect((await batch()).every((r) => r.status === 'fulfilled')).toBe(true);
  expect(text()).toBe('a');
  expect(events.mock.calls.map(([, f]) => f.event_type).filter((t) => t.startsWith('message.'))).toEqual([
    'message.delta',
    'message.created',
    'message.receipts_changed',
  ]);
  expect(db.prepare("SELECT status FROM message_receipts WHERE recipient_id='u2'").get()?.status).toBe(1);
  db.exec("INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES('zone','u1','Timezone','online')");
  const notify = vi.spyOn(g, 'send');
  await Promise.all([
    send('b'),
    messaging.sendMessage({ ...req, headers: { 'x-user': 'u1' }, body: { ...req.body, timezone: 'UTC' } }),
  ]);
  expect(notify).toHaveBeenCalledWith('zone', { type: 'user.timezone', payload: { timezone: 'UTC' } });
});

it('commits Agent sends with pending text and never delivers relays before commit', async () => {
  const { db, send, g } = setup();
  const req = {
    headers: { 'x-user': 'u1', 'idempotency-key': 'once' },
    params: { conversation_id: 'chat' }, query: {},
    body: { sender_user_id: 'u1', content: 'question' },
  } as any;
  const delivered = vi.spyOn(g.ctx.messaging, 'deliverRelays').mockImplementation(() => {
    expect(db.isTransaction).toBe(false);
    return true;
  });
  const original = db.exec.bind(db);
  const exec = vi.spyOn(db, 'exec').mockImplementation((sql) => {
    if (sql === 'COMMIT') throw Error('disk unavailable');
    original(sql);
  });
  const batch = () => Promise.allSettled([send('text'), g.ctx.messaging.sendMessage(req)]);
  expect((await batch()).map(r => r.status)).toEqual(['rejected', 'rejected']);
  expect(delivered).not.toHaveBeenCalled();
  expect(db.prepare('SELECT * FROM relay_tasks').get()).toBeUndefined();
  exec.mockImplementation(original).mockClear();
  expect((await batch()).map(r => r.status)).toEqual(['fulfilled', 'fulfilled']);
  expect(exec.mock.calls.filter(([sql]) => sql === 'COMMIT')).toHaveLength(1);
  await g.ctx.messaging.sendMessage(req);
  expect(delivered).toHaveBeenCalledOnce();
  expect(db.prepare('SELECT * FROM relay_tasks').all()).toHaveLength(1);
});

it('keeps an ordinary relay retryable when recording its completion event fails', async () => {
  const { db, g, c, send } = setup();
  vi.spyOn(g.ctx.messaging, 'deliverRelays').mockReturnValue(true);
  const message = await g.ctx.messaging.sendMessage({
    headers: { 'x-user': 'u1' }, params: { conversation_id: 'chat' }, query: {},
    body: { sender_user_id: 'u1', content: 'question' },
  } as any);
  const relay = () => db.prepare('SELECT * FROM relay_tasks WHERE message_id=?').get(message.id)!;
  const task = relay().relay_task_id;
  const complete = () => g.handle(c, 'node.delivery_receipt', {
    node_id: 'n', relay_task_id: task, delivery_status: 'completed',
  });
  db.exec("CREATE TRIGGER abort_receipt BEFORE INSERT ON conversation_events WHEN NEW.event_type='relay.delivery_receipt' BEGIN SELECT RAISE(ABORT,'full'); END");
  const broadcast = vi.spyOn(g, 'broadcast');
  await expect(complete()).rejects.toThrow('full');
  expect(relay().receipt_status).toBeNull();
  expect(g.ctx.messaging.message(message.id).delivery_status).toBe('pending');
  expect(broadcast).not.toHaveBeenCalled();
  db.exec('DROP TRIGGER abort_receipt');
  const exec = vi.spyOn(db, 'exec');
  const delta = send('next');
  const receipt = complete();
  expect(relay().receipt_status).toBeNull();
  await Promise.all([delta, receipt]);
  expect(exec.mock.calls.filter(([sql]) => sql === 'COMMIT')).toHaveLength(1);
  broadcast.mockClear();
  await complete();
  expect(relay().receipt_status).toBe('completed');
  expect(broadcast).not.toHaveBeenCalled();
});
