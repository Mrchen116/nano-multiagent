import { once } from 'node:events';
import { expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { digest } from '../src/identity.js';
import { connectNodeStream } from '../src/gateway-node-stream.js';
import { createTeamFixture } from './server-fixture.js';

async function boundDevice() {
  const { app, db, alice, attachOnlineNode } = await createTeamFixture();
  const { connection, sentFrames } = attachOnlineNode('n', alice.user.id);
  db.prepare('UPDATE node_binding_state SET runtime_token_hash=? WHERE node_id=?').run(digest('test'), 'n');
  return { app, connection, sentFrames, gateway: app.im.gateway };
}

it('writes registration before recovery and the adjacent heartbeat, ignoring a late close from the old device', async () => {
  const { app, connection, gateway } = await boundDevice();
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  const ws = new WebSocket(url.replace(/^http/, 'ws') + '/im/ws/gateway', {
    headers: { authorization: 'Bearer test' },
  });
  const order: string[] = [];
  const write = gateway.write.bind(gateway);
  vi.spyOn(gateway, 'write').mockImplementation((socket, frame) => {
    if (frame.type === 'ack') order.push(frame.payload.message_type);
    return write(socket, frame);
  });
  const replies: string[] = [];
  ws.on('message', (raw) => {
    const frame = JSON.parse(raw.toString());
    if (frame.type === 'ack') replies.push(frame.payload.request_id);
  });
  try {
    await once(ws, 'open');
    gateway.channelInitialize = () => {
      order.push('channels');
    };
    gateway.eventSourceInitialize = () => {
      order.push('events');
    };
    ws.send(JSON.stringify({ type: 'node.register', payload: { node_id: 'n', agents: [], request_id: 'register' } }));
    ws.send(JSON.stringify({ type: 'node.heartbeat', payload: { node_id: 'n', request_id: 'heartbeat' } }));
    await expect.poll(() => replies).toEqual(['register', 'heartbeat']);
    expect(order).toEqual(['node.register', 'channels', 'events', 'node.heartbeat']);
    const current = gateway.nodes.get('n')!;
    expect(current).not.toBe(connection);
    gateway.disconnect(connection);
    expect(gateway.authenticate(current.token)).toMatchObject({ node_id: 'n' });
  } finally {
    ws.terminate();
  }
});

it('absorbs only matching delayed configuration results on the registered connection', async () => {
  const { connection, gateway, sentFrames } = await boundDevice();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const pending = gateway.request('n', 'agent.config.get', { agent_id: 'agent' }).catch((e) => e);
    const payload = { node_id: 'n', request_id: sentFrames[0].payload.request_id };
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await pending).toMatchObject({ statusCode: 504 });
    await expect(gateway.handle({ ...connection }, 'agent.config', payload)).rejects.toThrow('node_not_registered');
    await expect(gateway.handle(connection, 'node.agent.role', payload)).rejects.toThrow('uncorrelated_rpc_reply');
    await expect(
      gateway.handle(connection, 'agent.config', { node_id: 'n', request_id: 'post-restart-uncorrelated' }),
    ).rejects.toMatchObject({ statusCode: 400, detail: 'uncorrelated_rpc_reply' });
    await expect(
      gateway.handle(connection, 'agent.config.apply.result', { node_id: 'n', request_id: 'stale-apply-id' }),
    ).rejects.toMatchObject({ statusCode: 400, detail: 'uncorrelated_rpc_reply' });
    const stderrChunks: string[] = [];
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrChunks.push(String(chunk));
      return true;
    });
    try {
      await expect(
        gateway.handle(connection, 'agent.config', { node_id: 'n', request_id: 'bad\r\nforged-log-line' }),
      ).rejects.toMatchObject({ statusCode: 400, detail: 'uncorrelated_rpc_reply' });
    } finally {
      stderrSpy.mockRestore();
    }
    expect(stderrChunks.join('')).toContain('request_id=bad forged-log-line\n');
    expect(stderrChunks.join('')).not.toContain('bad\r\nforged-log-line');
    await expect(gateway.handle(connection, 'unknown.frame', payload)).rejects.toThrow('unsupported_message_type');
    for (let i = 0; i < 2; ++i) {
      expect(await gateway.handle(connection, 'agent.config', payload)).toMatchObject({
        type: 'ack',
        payload: { request_id: payload.request_id, message_type: 'agent.config' },
      });
    }
  } finally {
    vi.useRealTimers();
  }
});

it('bounds pending frames and queued bytes per socket and releases capacity after settling', async () => {
  const { app, gateway, connection } = await boundDevice();
  const frame = JSON.stringify({ type: 'node.heartbeat', payload: { node_id: 'n' } });
  const small = Buffer.from(frame);
  const large = Buffer.from(frame.padEnd(2 * 1024 * 1024));
  function open() {
    const close = vi.fn();
    const socket = { close, readyState: 1, send: vi.fn() } as unknown as WebSocket;
    return { close, receive: connectNodeStream(app.im, socket, 'Bearer test')!.message };
  }
  // Hold the business reply so accounting is deterministic, independent of TCP segmentation.
  const pending = Promise.withResolvers<{ type: string; payload: object }>();
  vi.spyOn(gateway, 'handle').mockReturnValue(pending.promise);
  const byCount = open(),
    byBytes = open(),
    oversized = open();
  for (let i = 0; i < 16; ++i) byCount.receive(small);
  byBytes.receive(large);
  byBytes.receive(large);
  expect(byCount.close).not.toHaveBeenCalled();
  expect(byBytes.close).not.toHaveBeenCalled();
  byCount.receive(small);
  byBytes.receive(small);
  oversized.receive([large, small]);
  expect(byCount.close).toHaveBeenCalledWith(1013);
  expect(byBytes.close).toHaveBeenCalledWith(1009);
  expect(oversized.close).toHaveBeenCalledWith(1009);

  const reused = open();
  reused.receive(large);
  reused.receive(large);
  pending.resolve({ type: 'ack', payload: { message_type: 'node.heartbeat' } });
  await new Promise((resolve) => setImmediate(resolve));
  reused.receive(large);
  expect(reused.close).not.toHaveBeenCalled();

  Object.defineProperty(connection.socket, 'bufferedAmount', { value: 4 * 1024 * 1024, configurable: true });
  expect(gateway.write(connection.socket, { op: 'pong' })).toBe(true);
  Object.defineProperty(connection.socket, 'bufferedAmount', { value: 4 * 1024 * 1024 + 1 });
  expect(gateway.write(connection.socket, { op: 'pong' })).toBe(false);
  expect(connection.socket.close).toHaveBeenCalledWith(1013, 'outbound backlog');
});
