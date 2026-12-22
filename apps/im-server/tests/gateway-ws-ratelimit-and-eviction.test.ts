import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createServerFixture } from './server-fixture.js';

const originalTrustedProxy = process.env.IM_TRUSTED_PROXY;

afterEach(() => {
  if (originalTrustedProxy === undefined) delete process.env.IM_TRUSTED_PROXY;
  else process.env.IM_TRUSTED_PROXY = originalTrustedProxy;
});

function connectRawUserWs(url: string, headers: Record<string, string>) {
  return new Promise<{ ws: WebSocket; closed: Promise<number> }>((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const closed = new Promise<number>(res => {
      ws.once('close', code => res(code));
    });
    ws.once('open', () => resolve({ ws, closed }));
    ws.once('error', reject);
  });
}

describe('IM Gateway /im/ws/user rate-limit source and zombie browser eviction', () => {
  it('keys WS rate limits by rateLimitSource(req) behind IM_TRUSTED_PROXY instead of sharing req.ip', async () => {
    const fixture = await createServerFixture('http://127.0.0.1');
    const alice = await fixture.register('alice', 'Alice');
    const addr = await fixture.app.listen({ host: '127.0.0.1', port: 0 });
    const origin = 'http://127.0.0.1';
    const wsBase = addr.replace(/^http/, 'ws');
    process.env.IM_TRUSTED_PROXY = '127.0.0.1';

    // Two distinct end-user IPs behind the trusted proxy should each get their own 30/min bucket.
    for (let i = 0; i < 20; i++) {
      const { closed } = await connectRawUserWs(`${wsBase}/im/ws/user?ticket=invalid-${i}`, {
        origin,
        'cf-connecting-ip': '203.0.113.10',
      });
      // Reaches ticket validation (1008) rather than rate limit (1013).
      expect(await closed).toBe(1008);
    }
    for (let i = 0; i < 20; i++) {
      const { closed } = await connectRawUserWs(`${wsBase}/im/ws/user?ticket=invalid-b-${i}`, {
        origin,
        'cf-connecting-ip': '203.0.113.20',
      });
      expect(await closed).toBe(1008);
    }

    // A single client IP exceeding 30/min still hits 1013.
    for (let i = 0; i < 10; i++) {
      const { closed } = await connectRawUserWs(`${wsBase}/im/ws/user?ticket=invalid-c-${i}`, {
        origin,
        'cf-connecting-ip': '203.0.113.10',
      });
      expect(await closed).toBe(1008);
    }
    const { closed: throttled } = await connectRawUserWs(`${wsBase}/im/ws/user?ticket=invalid-over`, {
      origin,
      'cf-connecting-ip': '203.0.113.10',
    });
    expect(await throttled).toBe(1013);
    expect(alice.user.id).toBeTruthy();
  });

  it('evicts idle zombie browser entries after 90s while keeping active ping/pong sockets alive', async () => {
    const fixture = await createServerFixture('http://127.0.0.1');
    const alice = await fixture.register('alice', 'Alice');
    const addr = await fixture.app.listen({ host: '127.0.0.1', port: 0 });
    const origin = 'http://127.0.0.1';
    const wsBase = addr.replace(/^http/, 'ws');

    const ticketRes = await fixture.request(alice.access_token, 'POST', '/im/v1/auth/ws-ticket', {});
    expect(ticketRes.statusCode).toBe(200);
    const { ticket } = ticketRes.json() as { ticket: string };

    const { ws, closed } = await connectRawUserWs(`${wsBase}/im/ws/user?ticket=${encodeURIComponent(ticket)}`, {
      origin,
    });
    await expect.poll(() => fixture.app.im.gateway.browsers.size).toBe(1);
    const entry = [...fixture.app.im.gateway.browsers][0]!;

    // Sending a control ping refreshes lastSeen.
    const initialLastSeen = entry.lastSeen;
    entry.lastSeen = initialLastSeen - 10_000;
    ws.send(JSON.stringify({ op: 'ping' }));
    await expect.poll(() => entry.lastSeen).toBeGreaterThan(initialLastSeen - 5_000);

    // Aging lastSeen past 90s causes the 5s guard loop to delete and terminate the zombie entry.
    entry.lastSeen = Date.now() - 95_000;
    await expect.poll(() => fixture.app.im.gateway.browsers.size, { timeout: 8_000 }).toBe(0);
    expect(await closed).toBe(1006);
  }, 15_000);
});
