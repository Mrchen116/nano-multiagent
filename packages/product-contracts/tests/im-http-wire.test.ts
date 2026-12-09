import { createServer } from 'node:http';
import { expect, it } from 'vitest';
import { fetchImHttp } from '../src/im-http-wire.js';

it('checks the outgoing request against its operation before forwarding it to the HTTP listener', async () => {
  const received: Array<[string | undefined, string | undefined, string]> = [];
  const server = createServer(async (request, reply) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    received.push([request.url, request.headers['content-type'], Buffer.concat(chunks).toString()]);
    reply.writeHead(204).end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('missing HTTP port');
    const origin = 'http://127.0.0.1:' + address.port;
    const join = origin + '/im/v1/company/join';
    await expect(fetchImHttp(join, { method: 'POST' })).rejects.toThrow(/JSON/);
    await expect(fetchImHttp(join, { method: 'POST', body: '{}' })).rejects.toThrow(/application\/json/);
    await expect(fetchImHttp(join, { method: 'GET' })).rejects.toThrow(/route/);
    await expect(fetchImHttp(join, { method: 'POST', body: '{', headers: { 'content-type': 'application/json' } })).rejects.toThrow(/valid JSON/);
    await expect(fetchImHttp(join, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })).resolves.toHaveProperty('status', 204);
    const reconnect = '/im/v1/agents/agent%2Fa/channels/ch%2F1/actions/reconnect';
    await expect(fetchImHttp(origin + reconnect, { method: 'POST' })).rejects.toThrow(/JSON/);
    await fetchImHttp(origin + reconnect, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const refresh = '/im/v1/nodes/macbook-air/workers/refresh';
    await expect(fetchImHttp(origin + refresh, { method: 'POST' })).rejects.toThrow(/JSON/);
    await fetchImHttp(origin + refresh, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const upload = '/im/v1/uploads?conversation_id=room&file_name=data.json';
    await fetchImHttp(origin + upload, { method: 'POST', headers: { 'content-type': 'application/json' }, body: new Uint8Array([123, 125]) });
    expect(received).toEqual([
      ['/im/v1/company/join', 'application/json', '{}'],
      [reconnect, 'application/json', '{}'],
      [refresh, 'application/json', '{}'],
      [upload, 'application/json', '{}'],
    ]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
});
