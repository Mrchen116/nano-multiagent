import { createHash, createDecipheriv } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { expect, it } from 'vitest';
import { uploadWeChatOutboundImage } from '../src/wechat/outbound.js';

it('negotiates iLink media metadata and sends the encrypted image to the CDN without the bot token', async () => {
  const bytes = Buffer.from([0, 255, 1, 254]);
  const requests: { method?: string; url: string; type?: string; authorization?: string; bytes: Buffer }[] = [];
  let rejectReceipt = false;
  const peer = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ method: req.method, url: req.url!, type: req.headers['content-type'], authorization: req.headers.authorization, bytes: Buffer.concat(chunks) });
    if (req.url === '/ilink/bot/getuploadurl') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ret: 0, errcode: 0, upload_param: 'signed & /' }));
    } else if (req.url?.startsWith('/c2c/upload?')) {
      if (!rejectReceipt) res.setHeader('x-encrypted-param', 'fixture-receipt');
      res.end();
    } else { res.writeHead(404); res.end(); }
  });
  peer.listen(0, '127.0.0.1'); await once(peer, 'listening');
  try {
    const address = peer.address();
    if (!address || typeof address === 'string') throw new Error('Missing loopback port');
    const baseUrl = 'http://127.0.0.1:' + address.port;
    const params = { data: bytes, baseUrl, toUserId: 'local-user', token: 'local-token', env: { NANO_WECHAT_E2E_BASE_URL: baseUrl } };
    const media = await uploadWeChatOutboundImage(params);
    expect(requests).toHaveLength(2);
    const [negotiation, upload] = requests;
    expect(negotiation).toMatchObject({ method: 'POST', url: '/ilink/bot/getuploadurl', authorization: 'Bearer local-token', type: 'application/json' });
    const metadata = JSON.parse(negotiation.bytes.toString());
    expect(metadata).toMatchObject({ media_type: 1, to_user_id: 'local-user', filekey: media.filekey, rawsize: bytes.length,
      rawfilemd5: createHash('md5').update(bytes).digest('hex'), filesize: 16, no_need_thumb: true, aeskey: expect.stringMatching(/^[a-f0-9]{32}$/) });
    expect(upload).toMatchObject({ method: 'POST', type: 'application/octet-stream', authorization: undefined });
    expect(Object.fromEntries(new URL(upload.url, baseUrl).searchParams)).toEqual({ encrypted_query_param: 'signed & /', filekey: media.filekey });
    const decipher = createDecipheriv('aes-128-ecb', Buffer.from(metadata.aeskey, 'hex'), null);
    expect(Buffer.concat([decipher.update(upload.bytes), decipher.final()])).toEqual(bytes);
    expect(media.encryptQueryParam).toBe('fixture-receipt');
    rejectReceipt = true;
    await expect(uploadWeChatOutboundImage(params)).rejects.toThrow('missing x-encrypted-param');
  } finally {
    peer.closeAllConnections(); await new Promise<void>(resolve => peer.close(() => resolve()));
  }
});
