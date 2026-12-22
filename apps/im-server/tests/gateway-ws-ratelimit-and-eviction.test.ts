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
  return new Promise<{ ws: WebSocket; closed: Promise<number>; firstFrame: Promise<Record<string, unknown>> }>((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const closed = new Promise<number>(res => {
      ws.once('close', code => res(code));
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
      expect(await closed).toBe(1008);
    }
    for (let i = 0; i < 20; i++) {
      const { closed } = await connectRawUserWs(`${wsBase}/im/ws/user?ticket=invalid-b-${i}`, {
        origin,
        'cf-connecting-ip': '203.0.113.20',
      });
      expect(await closed).toBe(1008);
    }

    // A single client IP exceeding 30/min is rejected BEFORE HTTP 101 upgrade with HTTP 429 + Retry-After.
    for (let i = 0; i < 10; i++) {
      const { closed } = await connectRawUserWs(`${wsBase}/im/ws/user?ticket=invalid-c-${i}`, {
        origin,
        'cf-connecting-ip': '203.0.113.10',
      });
      expect(await closed).toBe(1008);
    }
    const throttled = await connectExpectHttpRejection(`${wsBase}/im/ws/user?ticket=invalid-over`, {
      origin,
      'cf-connecting-ip': '203.0.113.10',
    });
    expect(throttled.statusCode).toBe(429);
    expect(Number(throttled.retryAfter)).toBeGreaterThan(0);
    expect(throttled.body.detail).toBe('temporarily rate limited');
    expect(alice.user.id).toBeTruthy();
  });

  it('emits stream.ready on admission, rejects over-cap connections before HTTP 101 with 503 + Retry-After, and enforces concurrent cap', async () => {
    const fixture = await createServerFixture('http://127.0.0.1');
    const alice = await fixture.register('alice', 'Alice');
    const addr = await fixture.app.listen({ host: '127.0.0.1', port: 0 });
    const origin = 'http://127.0.0.1';
    const wsBase = addr.replace(/^http/, 'ws');

    const mintTicket = async () => {
      const res = await fixture.request(alice.access_token, 'POST', '/im/v1/auth/ws-ticket', {});
      expect(res.statusCode).toBe(200);
      return (res.json() as { ticket: string }).ticket;
    };

    const sockets: WebSocket[] = [];
    try {
      // First 4 sockets are admitted and each receives an immediate `stream.ready` frame.
      for (let i = 0; i < 4; i++) {
        const ticket = await mintTicket();
        const { ws, firstFrame } = await connectRawUserWs(`${wsBase}/im/ws/user?ticket=${encodeURIComponent(ticket)}`, { origin });
        sockets.push(ws);
        expect(await firstFrame).toEqual({ op: 'event', event_type: 'stream.ready', data: {} });
      }
      expect(fixture.app.im.gateway.browsers.size).toBe(4);

      // Two concurrent upgrades racing for the 5th slot + one pre-minted ticket for the 6th slot check.
      const [t5, t6, tOver] = await Promise.all([mintTicket(), mintTicket(), mintTicket()]);
      const outcomes = await Promise.allSettled([
        connectRawUserWs(`${wsBase}/im/ws/user?ticket=${encodeURIComponent(t5)}`, { origin }),
        connectRawUserWs(`${wsBase}/im/ws/user?ticket=${encodeURIComponent(t6)}`, { origin }),
      ]);
      const fulfilled = outcomes.filter((o): o is PromiseFulfilledResult<Awaited<ReturnType<typeof connectRawUserWs>>> => o.status === 'fulfilled');
      const rejected = outcomes.filter((o): o is PromiseRejectedResult => o.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      sockets.push(fulfilled[0]!.value.ws);
      expect(await fulfilled[0]!.value.firstFrame).toEqual({ op: 'event', event_type: 'stream.ready', data: {} });
      expect((rejected[0]!.reason as { statusCode?: number }).statusCode).toBe(503);
      expect((rejected[0]!.reason as { retryAfter?: string }).retryAfter).toBe('30');
      expect(fixture.app.im.gateway.browsers.size).toBe(5);

      // Minting another ticket while at capacity returns HTTP 503 + Retry-After: 30 so browsers enter cooldown directly.
      const ticketOverCap = await fixture.request(alice.access_token, 'POST', '/im/v1/auth/ws-ticket', {});
      expect(ticketOverCap.statusCode).toBe(503);
      expect(ticketOverCap.headers['retry-after']).toBe('30');
      expect(ticketOverCap.json()).toMatchObject({ detail: 'too many active realtime connections', retry_after: 30 });

      // Even with a pre-minted ticket, GET /im/ws/user rejects before HTTP 101 with 503 + Retry-After: 30.
      const busy = await connectExpectHttpRejection(`${wsBase}/im/ws/user?ticket=${encodeURIComponent(tOver)}`, { origin });
      expect(busy.statusCode).toBe(503);
      expect(busy.retryAfter).toBe('30');
      expect(busy.body).toMatchObject({ detail: 'too many active realtime connections', retry_after: 30 });

      // Closing one active socket immediately frees the slot for a replacement connection.
      sockets.pop()!.close();
      await expect.poll(() => fixture.app.im.gateway.browsers.size).toBe(4);
      const tReplacement = await mintTicket();
      const replacement = await connectRawUserWs(`${wsBase}/im/ws/user?ticket=${encodeURIComponent(tReplacement)}`, { origin });
      sockets.push(replacement.ws);
      expect(await replacement.firstFrame).toEqual({ op: 'event', event_type: 'stream.ready', data: {} });
      expect(fixture.app.im.gateway.browsers.size).toBe(5);
    } finally {
      for (const ws of sockets) ws.terminate();
    }
  });

  it('releases pendingUserAdmissions when WS upgrades abort with HTTP 400 after preHandler', async () => {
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

    // Send 5 upgrades with valid tickets but invalid Sec-WebSocket-Key so wss.handleUpgrade rejects with HTTP 400.
    // (5 aborted + 5 live = 10 tickets within the single-session 10/60s ws-ticket quota; any leak blocks the 5th live socket.)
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

    await expect.poll(() => fixture.app.im.gateway.pendingUserAdmissions.size).toBe(0);

    // User's full 5-connection quota must remain intact.
    const sockets: WebSocket[] = [];
    try {
      for (let i = 0; i < 5; i++) {
        const ticket = await mintTicket();
        const { ws, firstFrame } = await connectRawUserWs(`${wsBase}/im/ws/user?ticket=${encodeURIComponent(ticket)}`, { origin });
        sockets.push(ws);
        expect(await firstFrame).toEqual({ op: 'event', event_type: 'stream.ready', data: {} });
      }
      expect(fixture.app.im.gateway.browsers.size).toBe(5);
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
    expect(await closed).toBe(1006);
  }, 15_000);
});
