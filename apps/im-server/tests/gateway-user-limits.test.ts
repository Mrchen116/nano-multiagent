import { once } from 'node:events';
import { expect, it } from 'vitest';
import WebSocket from 'ws';
import { createServerFixture } from './server-fixture.js';

it('admits a 64 KiB control frame and releases the connection after a larger one', async () => {
  const origin = 'http://127.0.0.1';
  const { app, register, request } = await createServerFixture(origin);
  const account = await register('alice');
  const ticket = await request(account.access_token, 'POST', '/im/v1/auth/ws-ticket', {});
  expect(ticket.statusCode).toBe(200);
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const ws = new WebSocket(base.replace(/^http/, 'ws') + '/im/ws/user?ticket=' + ticket.json().ticket, { origin });
  try {
    const next = async () => JSON.parse((await once(ws, 'message'))[0].toString());
    expect(await next()).toMatchObject({ event_type: 'stream.ready' });
    const ping = JSON.stringify({ op: 'ping' }).padEnd(65536);
    ws.send(ping);
    expect(await next()).toEqual({ op: 'pong' });
    ws.send(ping + ' ');
    expect((await once(ws, 'close'))[0]).toBe(1009);
    await expect.poll(() => app.im.gateway.browsers.size).toBe(0);
  } finally {
    ws.terminate();
  }
});
