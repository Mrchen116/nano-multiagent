import { afterEach, describe, expect, it, vi } from 'vitest';
import net from 'node:net';
import WebSocket from 'ws';
import { createServerFixture } from './server-fixture.js';
import { digest } from '../src/identity.js';
import type { DatabaseSync } from 'node:sqlite';
import { resolveAuthConfig } from '../src/auth-config.js';

const originalTrustedProxy = process.env.IM_TRUSTED_PROXY;

function seedBudget(db: DatabaseSync, key: string, used: number) {
  db.prepare('INSERT INTO auth_rate_limits(bucket,count,expires_at) VALUES(?,?,?)')
    .run(digest(key), used, Math.floor(Date.now() / 1000) + 60);
}

afterEach(() => {
  vi.unstubAllEnvs();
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
  it('admits a listed egress through a trusted proxy up to its WS budget without waiving ticket checks', async () => {
    vi.stubEnv('IM_TRUSTED_PROXY', '127.0.0.1');
    vi.stubEnv('IM_SHARED_EGRESS_IPS', '2001:db8::1, 203.0.113.8');
    const origin = 'http://127.0.0.1';
    const { app, register, request, db } = await createServerFixture(origin);
    const alice = await register('alice');
    const base = (await app.listen({ host: '127.0.0.1', port: 0 })).replace(/^http/, 'ws');
    const headers = { 'cf-connecting-ip': '203.0.113.8' };
    const mint = () => request(alice.access_token, 'POST', '/im/v1/auth/ws-ticket', {}, headers);
    seedBudget(db, 'ws:verified:source:203.0.113.8', 2999);
    seedBudget(db, 'ws:source:203.0.113.8', 2999);
    const ticket = await mint();
    expect(ticket.statusCode).toBe(200);
    const url = base + '/im/ws/user?ticket=' + encodeURIComponent(ticket.json().ticket);
    const active = await connectRawUserWs(url, { ...headers, origin });
    try {
      expect(await active.firstFrame).toMatchObject({ event_type: 'stream.ready' });
      const reused = await connectRawUserWs(url, { ...headers, origin });
      expect((await reused.closed).code).toBe(1008);
      expect((await mint()).statusCode).toBe(429);
      const throttled = await connectExpectHttpRejection(url, { ...headers, origin });
      expect(throttled.statusCode).toBe(429);
      expect(Number(throttled.retryAfter)).toBeGreaterThan(0);
    } finally {
      active.ws.terminate();
    }
  });

  it('does not accept spoofed forwarding headers to escape the authenticated source ceiling', async () => {
    vi.stubEnv('IM_TRUSTED_PROXY', '127.0.0.1');
    vi.stubEnv('IM_SHARED_EGRESS_IPS', '127.0.0.1,203.0.113.8');
    const { app, register } = await createServerFixture();
    const alice = await register('alice');
    for (const ip of ['127.0.0.1', '203.0.113.80']) {
      seedBudget(app.im.db, 'ws:verified:source:' + ip, 3000);
      const result = await app.inject({
        method: 'POST', url: '/im/v1/auth/ws-ticket', remoteAddress: ip, payload: {},
        headers: { authorization: 'Bearer ' + alice.access_token, ...(ip === '127.0.0.1' ? {} : { 'cf-connecting-ip': '203.0.113.8' }) },
      });
      expect(result.statusCode).toBe(429);
    }
  });

  it('applies shared login and refresh budgets without removing per-credential controls', async () => {
    vi.stubEnv('IM_SHARED_EGRESS_IPS', '127.0.0.1');
    vi.stubEnv('IM_TRUSTED_PROXY', undefined);
    const { app, register, db } = await createServerFixture();
    await register('alice');
    seedBudget(db, 'login:source:127.0.0.1', 30);
    seedBudget(db, 'refresh:source:127.0.0.1', 60);
    seedBudget(db, 'refresh:credential:spent', 20);
    const login = await app.inject({
      method: 'POST', url: '/im/v1/auth/login', payload: { username: 'alice', password: 'password-123' },
    });
    expect(login.statusCode).toBe(200);
    const refresh = (token: string) => app.inject({
      method: 'POST', url: '/im/v1/auth/refresh', payload: { refresh_token: token },
    });
    expect((await refresh(login.json().refresh_token)).statusCode).toBe(200);
    expect((await refresh('spent')).statusCode).toBe(429);
  });

  it('rejects a wildcard or subnet instead of widening a shared egress list', () => {
    for (const raw of ['*', '127.0.0.1,203.0.113.0/24']) {
      expect(() => resolveAuthConfig({ IM_SHARED_EGRESS_IPS: raw })).toThrow('IM_SHARED_EGRESS_IPS');
    }
  });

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

    // A valid user can recover even while invalid upgrades from this address are blocked.
    const validTicket = await fixture.app.inject({
      method: 'POST',
      url: '/im/v1/auth/ws-ticket',
      headers: {
        authorization: `Bearer ${alice.access_token}`,
        'cf-connecting-ip': '203.0.113.10',
      },
      payload: {},
    });
    expect(validTicket.statusCode).toBe(200);
    const recovered = await connectRawUserWs(wsBase + '/im/ws/user?ticket=' + validTicket.json().ticket, {
      origin, 'cf-connecting-ip': '203.0.113.10',
    });
    try {
      expect(await recovered.firstFrame).toMatchObject({ event_type: 'stream.ready' });
    } finally {
      recovered.ws.terminate();
    }
  });

  it('isolates refresh failures and exhausted sessions from other users without renewing denied sessions', async () => {
    vi.stubEnv('IM_SHARED_EGRESS_IPS', undefined);
    const { app, db, register } = await createServerFixture();
    const a = await register('alice');
    const b = await register('bob');
    const refresh = (token: string) => app.inject({
      method: 'POST', url: '/im/v1/auth/refresh', payload: { refresh_token: token },
    });
    seedBudget(db, 'refresh:source:127.0.0.1', 60);
    expect((await refresh('invalid')).statusCode).toBe(429);
    expect((await refresh(a.refresh_token)).statusCode).toBe(200);
    const sid = app.im.identity.accessSession(a.access_token).sid;
    const key = digest('refresh:verified:session:' + sid);
    db.prepare('UPDATE auth_rate_limits SET count=20 WHERE bucket=?').run(key);
    db.prepare('UPDATE auth_sessions SET last_seen_at=1 WHERE session_id=?').run(sid);
    const denied = await refresh(a.refresh_token);
    expect(denied.statusCode).toBe(429);
    expect(Number(denied.headers['retry-after'])).toBeGreaterThan(0);
    expect(app.im.identity.validSession(sid)?.last_seen_at).toBe(1);
    expect((await refresh(b.refresh_token)).statusCode).toBe(200);
    db.prepare('UPDATE auth_rate_limits SET expires_at=0 WHERE bucket=?').run(key);
    expect((await refresh(a.refresh_token)).statusCode).toBe(200);
    app.im.identity.logout(a.refresh_token);
    expect((await refresh(a.refresh_token)).statusCode).toBe(429);
  });

  it('keeps valid browser credentials separate from bad cookies and rolls back on source exhaustion', async () => {
    const { app, db, register } = await createServerFixture();
    const a = await register('alice');
    const cookie = app.im.identity.refreshBrowser(a.refresh_token).refresh_token;
    const refresh = (value: string) => app.inject({
      method: 'POST', url: '/im/v1/auth/refresh', payload: {},
      headers: { 'x-im-session': 'browser', origin: 'http://localhost', cookie: 'im_refresh=' + value },
    });
    seedBudget(db, 'refresh:source:127.0.0.1', 60);
    expect((await refresh(cookie + 'bad')).statusCode).toBe(429);
    const source = 'refresh:verified:source:127.0.0.1';
    seedBudget(db, source, 3000);
    expect((await refresh(cookie)).statusCode).toBe(429);
    const user = digest('refresh:verified:user:' + a.user.id);
    const used = () => db.prepare('SELECT count FROM auth_rate_limits WHERE bucket=?').get(user)?.count;
    expect(used()).toBeUndefined();
    app.im.identity.clearLimit(source);
    expect((await refresh(cookie)).statusCode).toBe(200);
    expect(used()).toBe(1);
    app.im.identity.logoutBrowser(cookie);
    expect((await refresh(cookie)).statusCode).toBe(429);
    expect(used()).toBe(1);
  });

  it('checks the account budget again at upgrade and leaves a denied ticket usable after cooldown', async () => {
    const origin = 'http://127.0.0.1';
    const { app, db, register, request } = await createServerFixture(origin);
    const a = await register('alice');
    const b = await register('bob');
    const ws = (await app.listen({ host: '127.0.0.1', port: 0 })).replace(/^http/, 'ws');
    const mint = (token: string) => request(token, 'POST', '/im/v1/auth/ws-ticket', {});
    const url = ws + '/im/ws/user?ticket=' + (await mint(a.access_token)).json().ticket;
    const key = 'ws:verified:user:' + a.user.id;
    seedBudget(db, key, 60);
    const denied = await connectExpectHttpRejection(url, { origin });
    expect(denied.statusCode).toBe(429);
    expect(Number(denied.retryAfter)).toBeGreaterThan(0);
    expect((await mint(a.access_token)).statusCode).toBe(429);
    expect((await mint(b.access_token)).statusCode).toBe(200);
    app.im.identity.clearLimit(key);
    const ok = await connectRawUserWs(url, { origin });
    try {
      expect(await ok.firstFrame).toMatchObject({ event_type: 'stream.ready' });
      expect((await (await connectRawUserWs(url, { origin })).closed).code).toBe(1008);
    } finally {
      ok.ws.terminate();
    }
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

  it('closes only revoked and expired idle sessions among the same user’s sockets', async () => {
    const origin = 'http://127.0.0.1';
    const { app, db, register, request } = await createServerFixture(origin);
    const alice = await register('alice');
    const base = (await app.listen({ host: '127.0.0.1', port: 0 })).replace(/^http/, 'ws');
    const sockets: WebSocket[] = [];
    const open = async (token: string) => {
      const ticket = await request(token, 'POST', '/im/v1/auth/ws-ticket', {});
      const stream = await connectRawUserWs(base + '/im/ws/user?ticket=' + encodeURIComponent(ticket.json().ticket), { origin });
      sockets.push(stream.ws);
      expect(await stream.firstFrame).toMatchObject({ event_type: 'stream.ready' });
      return { ...stream, sid: app.im.identity.accessSession(token).sid };
    };
    try {
      const live = await open(alice.access_token);
      const revoked = await open((await app.im.identity.login('alice', 'password-123')).access_token);
      const expired = await open((await app.im.identity.login('alice', 'password-123')).access_token);
      db.prepare('UPDATE auth_sessions SET revoked=1 WHERE session_id=?').run(revoked.sid);
      db.prepare('UPDATE auth_sessions SET expires_at=0 WHERE session_id=?').run(expired.sid);
      expect((await revoked.closed).code).toBe(1008);
      expect((await expired.closed).code).toBe(1008);
      expect(live.ws.readyState).toBe(WebSocket.OPEN);
    } finally {
      for (const socket of sockets) socket.terminate();
    }
  }, 20_000);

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
