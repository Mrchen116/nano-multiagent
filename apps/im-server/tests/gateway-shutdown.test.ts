import { once } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { Gateway } from '../src/gateway.js';
import { connectNodeStream } from '../src/gateway-node-stream.js';
import { digest } from '../src/identity.js';
import { Messaging } from '../src/messaging.js';
import { connectFixtureGateway, fixture } from './control-fixture.js';
import { createTeamFixture } from './server-fixture.js';

const delta = {
  node_id: 'n', kind: 'message_delta', message_id: 'm', delta_text: 'hello', lifecycle_revision: 1, idempotency_key: 'd1',
};
const frame = Buffer.from(JSON.stringify({ type: 'node.streaming_delta', payload: delta }));

it('drains accepted deltas and HTTP writes before disconnect, rejecting stale and late work without another timer', async () => {
  const f = fixture();
  const { ctx, db } = f;
  ctx.messaging = new Messaging(ctx);
  const c = connectFixtureGateway(f);
  c.socket.close = vi.fn();
  const g = (ctx.gateway = new Gateway(ctx));
  g.nodes.set('n', c);
  const msg = ctx.messaging.insertMessage('chat', 'a1', 'agent', '', [], null, 'running');
  const send = (connection = c) => g.handle(connection, 'node.streaming_delta', { ...delta, message_id: msg.id });
  db.exec(`INSERT INTO conversations(id,title,type,created_at) VALUES('dm','dm','direct',datetime('now'));
    INSERT INTO conversation_participants(conversation_id,user_id) VALUES('dm','u1'),('dm','u2')`);
  const stale = send({ ...c });
  expect(ctx.messaging.commits.pending).toBe(false);
  await expect(stale).rejects.toThrow('node_not_registered');
  const accepted = send();
  const http = ctx.messaging.sendMessage({
    headers: { 'x-user': 'u1' }, params: { conversation_id: 'dm' }, query: {},
    body: { sender_user_id: 'u1', content: 'plain' },
  } as any);
  expect(ctx.messaging.commits.pending).toBe(true);
  g.shutdown();
  expect(ctx.messaging.commits.pending).toBe(false);
  expect(ctx.messaging.records.find(msg.id)?.content).toBe('hello');
  await expect(accepted).resolves.toMatchObject({ type: 'ack' });
  await expect(http).resolves.toMatchObject({ content: 'plain' });
  const exec = vi.spyOn(db, 'exec');
  await expect(send()).rejects.toThrow('server_shutdown');
  await expect(g.handle(c, 'node.register', { node_id: 'n', agents: [] })).rejects.toThrow('server_shutdown');
  expect(g.nodes.size).toBe(0);
  expect(exec).not.toHaveBeenCalled();
});

async function boundDevice() {
  const { app, db, alice, attachOnlineNode } = await createTeamFixture();
  const { connection } = attachOnlineNode('n', alice.user.id);
  db.prepare('UPDATE node_binding_state SET runtime_token_hash=? WHERE node_id=?').run(digest('test'), 'n');
  return { app, connection, gateway: app.im.gateway };
}

it('ignores buffered frames and a registration continuation straddling Fastify preClose', async () => {
  const { app, gateway, connection } = await boundDevice();
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  const ws = new WebSocket(url.replace(/^http/, 'ws') + '/im/ws/gateway', { headers: { authorization: 'Bearer test' } });
  try {
    await once(ws, 'open');
    ws.send(JSON.stringify({ type: 'node.register', payload: { node_id: 'n', agents: [], request_id: 'register' } }));
    await expect.poll(() => gateway.nodes.get('n')).not.toBe(connection);
    const current = gateway.nodes.get('n')!;
    const enqueue = vi.spyOn(app.im.messaging.commits, 'enqueue');
    // Inject at the WS listener to hold both sides of the boundary independent of TCP timing.
    const shutdown = gateway.shutdown.bind(gateway);
    vi.spyOn(gateway, 'shutdown').mockImplementationOnce(() => {
      current.socket.emit('message', frame);
      shutdown();
      current.socket.emit('message', frame);
    });
    await app.close();
    await setImmediate();
    expect(enqueue).not.toHaveBeenCalled();
    expect(app.im.messaging.commits.pending).toBe(false);
  } finally {
    ws.terminate();
  }
});

it('does not recheck authority when a 403 resumes after the database closed', async () => {
  const { app, connection, gateway } = await boundDevice();
  const pending = Promise.withResolvers<never>();
  const handle = vi.spyOn(gateway, 'handle').mockReturnValueOnce(pending.promise);
  const stream = connectNodeStream(app.im, connection.socket, 'Bearer test')!;
  stream.message(frame);
  await setImmediate();
  expect(handle).toHaveBeenCalledOnce();
  await app.close();
  const valid = vi.spyOn(gateway, 'valid');
  pending.reject(Object.assign(new Error('node_not_registered'), { statusCode: 403 }));
  await setImmediate();
  expect(valid).not.toHaveBeenCalled();
});

it('skips registration recovery and rejects new sockets when shutdown wins the ACK race', async () => {
  const { app, connection, gateway } = await boundDevice();
  const stream = connectNodeStream(app.im, connection.socket, 'Bearer test')!;
  const initialize = (gateway.channelInitialize = vi.fn());
  stream.message(Buffer.from(JSON.stringify({
    type: 'node.register', payload: { node_id: 'n', agents: [], request_id: 'register' },
  })));
  expect(gateway.nodes.get('n')).not.toBe(connection);
  gateway.shutdown();
  await setImmediate();
  expect(initialize).not.toHaveBeenCalled();
  await app.close();
  const close = vi.fn();
  expect(connectNodeStream(app.im, { close } as unknown as WebSocket, 'Bearer test')).toBeUndefined();
  expect(close).toHaveBeenCalledWith(1001, 'server_shutdown');
});
