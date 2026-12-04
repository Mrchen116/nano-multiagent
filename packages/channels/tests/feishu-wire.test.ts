import { createServer } from 'node:http';
import { once } from 'node:events';
import { expect, it } from 'vitest';
import { FeishuConnection } from '../src/feishu.js';

it('exchanges tenant auth, messages, cards, reactions and image bytes through the installed Feishu SDK', async () => {
  const requests: { method?: string; url?: string; authorization?: string; body: string }[] = [];
  const peer = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ method: req.method, url: req.url, authorization: req.headers.authorization, body: Buffer.concat(chunks).toString() });
    const path = new URL(req.url!, 'http://fixture.invalid').pathname;
    res.setHeader('Content-Type', 'application/json');
    if (path === '/open-apis/auth/v3/tenant_access_token/internal') {
      res.end(JSON.stringify({ code: 0, tenant_access_token: 'local-token', expire: 7200 }));
    } else if (path === '/open-apis/im/v1/messages') {
      res.end(JSON.stringify({ code: 0, data: { message_id: 'm1' } }));
    } else if (path === '/open-apis/im/v1/messages/m1/reactions') {
      res.end(JSON.stringify({ code: 0, data: { reaction_id: 'r1' } }));
    } else if (path === '/open-apis/im/v1/messages/m1/resources/image1') {
      res.setHeader('Content-Type', 'image/png'); res.end(Buffer.from([0, 255, 9]));
    } else if (req.method === 'GET' && path === '/open-apis/im/v1/messages/m1') {
      res.end(JSON.stringify({ code: 0, data: { items: [{ chat_id: 'c1', message_id: 'm1', sender: { id: 'person' } }] } }));
    } else if (path === '/open-apis/im/v1/messages/m1' || path === '/open-apis/im/v1/messages/m1/reactions/r1') {
      res.end(JSON.stringify({ code: 0 }));
    } else {
      res.statusCode = 404; res.end('{}');
    }
  });
  peer.listen(0, '127.0.0.1'); await once(peer, 'listening');
  try {
    const address = peer.address();
    if (!address || typeof address === 'string') throw new Error('Missing local port');
    const domain = 'http://127.0.0.1:' + address.port;
    const connection = new FeishuConnection({ appId: 'local-wire-app', appSecret: 'fixture-only', domain }, {
      async receive() {}, onError() {},
    });
    const id = await connection.send('c1', 'hello', 'operation-1');
    expect(id).toBe('m1');
    await connection.updateCard(id, { header: { title: 'local' } });
    expect(await connection.reaction(id, undefined, 'OK')).toBe('r1');
    await connection.reaction(id, 'r1');
    expect(await connection.quotedSender('c1', id)).toBe('person');
    expect(await connection.image(id, 'image1')).toEqual({ data: Buffer.from([0, 255, 9]), mediaType: 'image/png' });
    expect(requests.map(r => r.method + ' ' + r.url)).toEqual([
      'POST /open-apis/auth/v3/tenant_access_token/internal', 'POST /open-apis/im/v1/messages?receive_id_type=chat_id',
      'PATCH /open-apis/im/v1/messages/m1', 'POST /open-apis/im/v1/messages/m1/reactions',
      'DELETE /open-apis/im/v1/messages/m1/reactions/r1', 'GET /open-apis/im/v1/messages/m1', 'GET /open-apis/im/v1/messages/m1/resources/image1?type=image',
    ]);
    expect(JSON.parse(requests[0].body)).toMatchObject({ app_id: 'local-wire-app', app_secret: 'fixture-only' });
    expect(requests.slice(1).every(r => r.authorization === 'Bearer local-token')).toBe(true);
    expect(JSON.parse(requests[1].body)).toMatchObject({ receive_id: 'c1', msg_type: 'post', uuid: expect.stringMatching(/^[a-f0-9]{32}$/) });
    expect(JSON.parse(JSON.parse(requests[1].body).content)).toMatchObject({ zh_cn: { content: [[{ tag: 'md', text: 'hello' }]] } });
    expect(JSON.parse(requests[2].body)).toEqual({ content: JSON.stringify({ header: { title: 'local' } }) });
    expect(JSON.parse(requests[3].body)).toEqual({ reaction_type: { emoji_type: 'OK' } });
  } finally {
    peer.closeAllConnections(); await new Promise<void>(resolve => peer.close(() => resolve()));
  }
});
