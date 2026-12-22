import { afterEach, describe, expect, it } from 'vitest';
import net from 'node:net';
import WebSocket from 'ws';
import { createServerFixture } from './server-fixture.js';

const originalTrustedProxy = process.env.IM_TRUSTED_PROXY;

afterEach(() => {
  if (originalTrustedProxy === undefined) delete process.env.IM_TRUSTED_PROXY;
  else process.env.IM_TRUSTED_PROXY = originalTrustedProxy;
});

function connectRawUserWs(url: string, headers: Record<string, string>) {
  return new Promise<{
    ws: WebSocket;
    closed: Promise<{ code: number; reason: string }>;
    firstFrame: Promise<Record<string, unknown>>;
  }>((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const closed = new Promise<{ code: number; reason: string }>(res => {
      ws.once('close', (code, reason) => res({ code, reason: reason.toString('utf8') }));
    });
    const firstFrame = new Promise<Record<string, unknown>>((res, rej) => {
      ws.once('message', raw => {
        try {
          res(JSON.parse(raw.toString()) as Record<string, unknown>);
        } catch (err) {
          rej(err);
        }
      });
      ws.once('close', code => rej(new Error(`closed before frame (${code})`)));
    });
    // Prevent unhandled rejection when caller intentionally expects an early close without frames.
    firstFrame.catch(() => undefined);
    ws.once('open', () => resolve({ ws, closed, firstFrame }));
    ws.once('unexpected-response', (_req, res) => {
      res.resume();
      reject(Object.assign(new Error(`unexpected HTTP ${res.statusCode}`), {
        statusCode: res.statusCode,
        retryAfter: res.headers['retry-after'],
      }));
    });
    ws.once('error', reject);
  });
}

function connectExpectHttpRejection(url: string, headers: Record<string, string>) {
  return new Promise<{ statusCode: number; retryAfter: string | undefined; body: Record<string, unknown> }>((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.once('open', () => {
      ws.terminate();
      reject(new Error('expected pre-upgrade HTTP rejection, but WebSocket opened'));
    });
    ws.once('unexpected-response', (_req, res) => {
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(Buffer.from(chunk)));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let body: Record<string, unknown> = {};
        try {
          body = JSON.parse(text) as Record<string, unknown>;
        } catch {
          body = { raw: text };
        }
        resolve({
          statusCode: res.statusCode ?? 0,
          retryAfter: typeof res.headers['retry-after'] === 'string' ? res.headers['retry-after'] : undefined,
          body,
        });
      });
    });
    ws.once('error', err => {
      // `ws` may emit an error after unexpected-response; ignore if already handled.
      if (!String(err.message).includes('Unexpected server response')) reject(err);
    });
  });
}

describe('IM Gateway /im/ws/user rate-limit source, pre-upgrade admission, ready ack, and zombie eviction', () => {
  it('keys WS rate limits by rateLimitSource(req) behind IM_TRUSTED_PROXY and rejects over-limit before HTTP 101 with 429', async () => {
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
      // Reaches ticket validation (1008) rather than rate limit (429).
      expect((await closed).code).toBe(1008);
    }
    for (let i = 0; i < 20; i++) {
      const { closed } = await connectRawUserWs(`${wsBase}/im/ws/user?ticket=invalid-b-${i}`, {
        origin,
        'cf-connecting-ip': '203.0.113.20',
      });
      expect((await closed).code).toBe(1008);
    }

    // A single client IP exceeding 30/min is rejected BEFORE HTTP 101 upgrade with HTTP 429 + Retry-After.
    for (let i = 0; i < 10; i++) {
      const { closed } = await connectRawUserWs(`${wsBase}/im/ws/user?ticket=invalid-c-${i}`, {
        origin,
        'cf-connecting-ip': '203.0.113.10',
      });
      expect((await closed).code).toBe(1008);
    }
    const throttled = await connectExpectHttpRejection(`${wsBase}/im/ws/user?ticket=invalid-over`, {
      origin,
      'cf-connecting-ip': '203.0.113.10',
    });
    expect(throttled.statusCode).toBe(429);
    expect(Number(throttled.retryAfter)).toBeGreaterThan(0);
    expect(throttled.body.detail).toBe('temporarily rate limited');

    // /im/v1/auth/ws-ticket also peeks ws:source and returns 429 when throttled for the same source IP.
    const throttledTicket = await fixture.app.inject({
      method: 'POST',
      url: '/im/v1/auth/ws-ticket',
      headers: {
        authorization: `Bearer ${alice.access_token}`,
        'cf-connecting-ip': '203.0.113.10',
      },
      payload: {},
    });
    expect(throttledTicket.statusCode).toBe(429);
  });

  it('admits a 6th+ active connection with stream.ready and evicts the least-recently-active connection with Close(4009, "replaced")', async () => {
    const fixture = await createServerFixture('http://127.0.0.1');
    const alice = await fixture.register('alice', 'Alice');
    const bob = await fixture.register('bob', 'Bob');
    const addr = await fixture.app.listen({ host: '127.0.0.1', port: 0 });
    const origin = 'http://127.0.0.1';
    const wsBase = addr.replace(/^http/, 'ws');

    const mintTicket = async (token: string) => {
      const res = await fixture.request(token, 'POST', '/im/v1/auth/ws-ticket', {});
      expect(res.statusCode).toBe(200);
      return (res.json() as { ticket: string }).ticket;
    };

    const aliceConns: Array<Awaited<ReturnType<typeof connectRawUserWs>>> = [];
    const bobConns: Array<Awaited<ReturnType<typeof connectRawUserWs>>> = [];
    try {
      // Bob opens 1 connection that must never be evicted by Alice.
      const bobConn = await connectRawUserWs(
        `${wsBase}/im/ws/user?ticket=${encodeURIComponent(await mintTicket(bob.access_token))}`,
        { origin },
      );
      bobConns.push(bobConn);
      expect(await bobConn.firstFrame).toEqual({ op: 'event', event_type: 'stream.ready', data: {} });

      // Alice opens 5 connections.
      for (let i = 0; i < 5; i++) {
        const ticket = await mintTicket(alice.access_token);
        const conn = await connectRawUserWs(`${wsBase}/im/ws/user?ticket=${encodeURIComponent(ticket)}`, { origin });
        aliceConns.push(conn);
        expect(await conn.firstFrame).toEqual({ op: 'event', event_type: 'stream.ready', data: {} });
      }
      expect(fixture.app.im.gateway.activeUserBrowserCount(alice.user.id)).toBe(5);
      expect(fixture.app.im.gateway.activeUserBrowserCount(bob.user.id)).toBe(1);

      // Simulate distinct lastSeen activity timestamps so index 1 is strictly the LRU victim,
      // index 2 is second-oldest, and index 0 was recently active (pinged).
      const aliceEntries = [...fixture.app.im.gateway.browsers].filter(b => b.userId === alice.user.id);
      expect(aliceEntries).toHaveLength(5);
      const base = Date.now();
      aliceEntries[0]!.lastSeen = base - 1_000; // active recently
      aliceEntries[1]!.lastSeen = base - 50_000; // LRU victim #1
      aliceEntries[2]!.lastSeen = base - 40_000; // LRU victim #2
      aliceEntries[3]!.lastSeen = base - 30_000; // LRU victim #3
      aliceEntries[4]!.lastSeen = base - 20_000;

      // 6th connection for Alice is admitted cleanly (no 503!) and evicts index 1 with Close(4009, "replaced").
      const ticket6 = await mintTicket(alice.access_token);
      const conn6 = await connectRawUserWs(`${wsBase}/im/ws/user?ticket=${encodeURIComponent(ticket6)}`, { origin });
      aliceConns.push(conn6);
      expect(await conn6.firstFrame).toEqual({ op: 'event', event_type: 'stream.ready', data: {} });
      expect(await aliceConns[1]!.closed).toEqual({ code: 4009, reason: 'replaced' });
      expect(fixture.app.im.gateway.activeUserBrowserCount(alice.user.id)).toBe(5);
      expect(aliceConns[0]!.ws.readyState).toBe(WebSocket.OPEN);
      expect(bobConn.ws.readyState).toBe(WebSocket.OPEN);

      // Concurrent burst of 2 more connections (7th & 8th): both admitted cleanly, evicting #2 and #3 with 4009.
      const [ticket7, ticket8] = await Promise.all([
        mintTicket(alice.access_token),
        mintTicket(alice.access_token),
      ]);
      const [conn7, conn8] = await Promise.all([
        connectRawUserWs(`${wsBase}/im/ws/user?ticket=${encodeURIComponent(ticket7)}`, { origin }),
        connectRawUserWs(`${wsBase}/im/ws/user?ticket=${encodeURIComponent(ticket8)}`, { origin }),
      ]);
      aliceConns.push(conn7, conn8);
      expect(await conn7.firstFrame).toEqual({ op: 'event', event_type: 'stream.ready', data: {} });
      expect(await conn8.firstFrame).toEqual({ op: 'event', event_type: 'stream.ready', data: {} });
      expect(await aliceConns[2]!.closed).toEqual({ code: 4009, reason: 'replaced' });
      expect(await aliceConns[3]!.closed).toEqual({ code: 4009, reason: 'replaced' });
      expect(fixture.app.im.gateway.activeUserBrowserCount(alice.user.id)).toBe(5);
      expect(fixture.app.im.gateway.activeUserBrowserCount(bob.user.id)).toBe(1);
    } finally {
      for (const c of [...aliceConns, ...bobConns]) c.ws.terminate();
    }
  });

  it('does not leak user capacity when WS upgrades abort with HTTP 400 after preHandler', async () => {
    const fixture = await createServerFixture('http://127.0.0.1');
    const alice = await fixture.register('alice', 'Alice');
    const addr = await fixture.app.listen({ host: '127.0.0.1', port: 0 });
    const parsed = new URL(addr);
    const origin = 'http://127.0.0.1';
    const wsBase = addr.replace(/^http/, 'ws');

    const mintTicket = async () => {
      const res = await fixture.request(alice.access_token, 'POST', '/im/v1/auth/ws-ticket', {});
      expect(res.statusCode).toBe(200);
      return (res.json() as { ticket: string }).ticket;
    };

    for (let i = 0; i < 5; i++) {
      const ticket = await mintTicket();
      const statusLine = await new Promise<string>((resolve, reject) => {
        const sock = net.connect(Number(parsed.port), '127.0.0.1');
        let response = '';
        sock.once('connect', () => {
          sock.write(
            `GET /im/ws/user?ticket=${encodeURIComponent(ticket)} HTTP/1.1\r\n` +
            `Host: ${parsed.host}\r\n` +
            `Origin: ${origin}\r\n` +
            `Upgrade: websocket\r\n` +
            `Connection: Upgrade\r\n` +
            `Sec-WebSocket-Version: 13\r\n` +
            `Sec-WebSocket-Key: not-valid-base64\r\n\r\n`,
          );
        });
        sock.on('data', chunk => { response += chunk.toString('utf8'); });
        sock.once('close', () => resolve(response.split('\r\n')[0] ?? ''));
        sock.once('error', reject);
      });
      expect(statusLine).toContain('400');
    }

    expect(fixture.app.im.gateway.activeUserBrowserCount(alice.user.id)).toBe(0);

    const sockets: WebSocket[] = [];
    try {
      for (let i = 0; i < 5; i++) {
        const ticket = await mintTicket();
        const { ws, firstFrame } = await connectRawUserWs(`${wsBase}/im/ws/user?ticket=${encodeURIComponent(ticket)}`, { origin });
        sockets.push(ws);
        expect(await firstFrame).toEqual({ op: 'event', event_type: 'stream.ready', data: {} });
      }
      expect(fixture.app.im.gateway.activeUserBrowserCount(alice.user.id)).toBe(5);
    } finally {
      for (const ws of sockets) ws.terminate();
    }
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

    const { ws, closed, firstFrame } = await connectRawUserWs(`${wsBase}/im/ws/user?ticket=${encodeURIComponent(ticket)}`, {
      origin,
    });
    expect(await firstFrame).toEqual({ op: 'event', event_type: 'stream.ready', data: {} });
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
    expect((await closed).code).toBe(1006);
  }, 15_000);
});
