import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { isTrustedBrowserOrigin } from '../src/server.js';
import { createServerFixture } from './server-fixture.js';

const originalPublicMode = process.env.IM_PUBLIC_MODE;
const originalTrustedProxy = process.env.IM_TRUSTED_PROXY;

afterEach(() => {
  if (originalPublicMode === undefined) delete process.env.IM_PUBLIC_MODE;
  else process.env.IM_PUBLIC_MODE = originalPublicMode;
  if (originalTrustedProxy === undefined) delete process.env.IM_TRUSTED_PROXY;
  else process.env.IM_TRUSTED_PROXY = originalTrustedProxy;
});

function rawWsUpgrade(options: {
  port: number;
  path: string;
  headers: Record<string, string>;
}): Promise<{ statusCode: number; body?: Record<string, unknown>; firstFrame?: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: options.port,
      path: options.path,
      agent: false,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': Buffer.from('0123456789abcdef').toString('base64'),
        ...options.headers,
      },
    });
    let settled = false;
    req.on('response', (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      res.on('end', () => {
        if (!settled) {
          settled = true;
          let body: Record<string, unknown> | undefined;
          try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
          } catch {
            body = undefined;
          }
          resolve({ statusCode: res.statusCode ?? 0, body });
        }
      });
    });
    req.on('upgrade', (res, socket, head) => {
      settled = true;
      socket.on('error', () => undefined);
      const chunks: Buffer[] = head.length ? [head] : [];
      const parseFirstTextFrame = (buf: Buffer): Record<string, unknown> | undefined => {
        if (buf.length < 2) return undefined;
        const opcode = buf[0]! & 0x0f;
        if (opcode !== 1) return undefined;
        const len = buf[1]! & 0x7f;
        if (len >= 126 || buf.length < 2 + len) return undefined;
        const payload = buf.subarray(2, 2 + len).toString('utf8');
        return JSON.parse(payload) as Record<string, unknown>;
      };
      const immediate = parseFirstTextFrame(Buffer.concat(chunks));
      if (immediate) {
        socket.destroy();
        resolve({ statusCode: res.statusCode ?? 0, firstFrame: immediate });
        return;
      }
      const timer = setTimeout(() => {
        socket.destroy();
        resolve({ statusCode: res.statusCode ?? 0 });
      }, 2_000);
      socket.on('data', (chunk) => {
        chunks.push(chunk);
        const frame = parseFirstTextFrame(Buffer.concat(chunks));
        if (frame) {
          clearTimeout(timer);
          socket.destroy();
          resolve({ statusCode: res.statusCode ?? 0, firstFrame: frame });
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function expectWsRejectedWith403(url: string, headers: Record<string, string>) {
  return new Promise<number>((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.once('open', () => {
      ws.terminate();
      reject(new Error('expected HTTP 403 before WebSocket upgrade, but socket opened'));
    });
    ws.once('unexpected-response', (_req, res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    ws.once('error', (err) => {
      if (!String(err.message).includes('Unexpected server response')) reject(err);
    });
  });
}

describe('IM Gateway /im/ws/user same-origin IP Origin validation and pre-upgrade HTTP 403', () => {
  it('admits same-origin IPv4 Host/Origin (e.g. 10.0.2.2) when publicUrl defaults to localhost', async () => {
    const fixture = await createServerFixture('http://localhost:18021');
    const alice = await fixture.register('alice', 'Alice');
    const addr = await fixture.app.listen({ host: '127.0.0.1', port: 0 });
    const port = Number(new URL(addr).port);

    const mintTicket = async () => {
      const res = await fixture.request(alice.access_token, 'POST', '/im/v1/auth/ws-ticket', {});
      expect(res.statusCode).toBe(200);
      return (res.json() as { ticket: string }).ticket;
    };

    try {
      const ticket = await mintTicket();
      const emulatorHost = `10.0.2.2:${port}`;
      const result = await rawWsUpgrade({
        port,
        path: `/im/ws/user?ticket=${encodeURIComponent(ticket)}`,
        headers: {
          Host: emulatorHost,
          Origin: `http://${emulatorHost}`,
        },
      });
      expect(result.statusCode).toBe(101);
      expect(result.firstFrame).toEqual({ op: 'event', event_type: 'stream.ready', data: {} });

      const lanTicket = await mintTicket();
      const lanHost = `192.168.1.50:${port}`;
      const lanResult = await rawWsUpgrade({
        port,
        path: `/im/ws/user?ticket=${encodeURIComponent(lanTicket)}`,
        headers: {
          Host: lanHost,
          Origin: `http://${lanHost}`,
        },
      });
      expect(lanResult.statusCode).toBe(101);
      expect(lanResult.firstFrame).toEqual({ op: 'event', event_type: 'stream.ready', data: {} });
    } finally {
      await fixture.app.close();
    }
  });

  it('rejects cross-site, cross-port, cross-scheme, missing, null, and DNS-rebinding Origins with HTTP 403 before 101', async () => {
    const fixture = await createServerFixture('http://localhost:18021');
    const addr = await fixture.app.listen({ host: '127.0.0.1', port: 0 });
    const port = Number(new URL(addr).port);
    const wsUrl = `ws://127.0.0.1:${port}/im/ws/user?ticket=ignored`;

    try {
      expect(await expectWsRejectedWith403(wsUrl, { origin: 'https://evil.example' })).toBe(403);
      expect(await expectWsRejectedWith403(wsUrl, { origin: `http://127.0.0.1:${port + 1}` })).toBe(403);
      expect(await expectWsRejectedWith403(wsUrl, { origin: `https://127.0.0.1:${port}` })).toBe(403);
      expect(await expectWsRejectedWith403(wsUrl, { origin: 'null' })).toBe(403);
      expect(await expectWsRejectedWith403(wsUrl, {})).toBe(403);

      const rebind = await rawWsUpgrade({
        port,
        path: '/im/ws/user?ticket=ignored',
        headers: {
          Host: `evil.attacker.com:${port}`,
          Origin: `http://evil.attacker.com:${port}`,
        },
      });
      expect(rebind.statusCode).toBe(403);
      expect(rebind.body).toEqual({ detail: 'browser origin not allowed' });

      const crossSiteSameIp = await rawWsUpgrade({
        port,
        path: '/im/ws/user?ticket=ignored',
        headers: {
          Host: `10.0.2.2:${port}`,
          Origin: `http://192.168.1.99:${port}`,
        },
      });
      expect(crossSiteSameIp.statusCode).toBe(403);

      // Spoofed x-forwarded-proto without IM_TRUSTED_PROXY must not allow cross-scheme HTTPS origin.
      const spoofedProto = await rawWsUpgrade({
        port,
        path: '/im/ws/user?ticket=ignored',
        headers: {
          Host: `10.0.2.2:${port}`,
          Origin: `https://10.0.2.2:${port}`,
          'X-Forwarded-Proto': 'https',
        },
      });
      expect(spoofedProto.statusCode).toBe(403);
    } finally {
      await fixture.app.close();
    }
  });

  it('enforces strict origin boundaries for IPv6, IM_PUBLIC_MODE, HTTPS publicUrl, trusted proxy, and soloMode', () => {
    const httpCtx = {
      publicUrl: 'http://localhost:18021',
      soloMode: false,
      soloAllowLan: false,
      db: {} as never,
    } as never;

    expect(
      isTrustedBrowserOrigin(httpCtx, 'http://[fe80::1]:18021', {
        headers: { host: '[fe80::1]:18021' },
      }),
    ).toBe(true);
    expect(
      isTrustedBrowserOrigin(httpCtx, 'http://10.0.2.2:18021', {
        headers: { host: '10.0.2.2:18021@evil.example' },
      }),
    ).toBe(false);
    expect(
      isTrustedBrowserOrigin(httpCtx, 'http://evil.attacker.com:18021', {
        headers: { host: 'evil.attacker.com:18021' },
      }),
    ).toBe(false);

    // Trusted proxy forwarding HTTPS enables exact matching HTTPS IP same-origin in non-public mode.
    process.env.IM_TRUSTED_PROXY = '127.0.0.1';
    expect(
      isTrustedBrowserOrigin(httpCtx, 'https://10.0.2.2:18021', {
        headers: { host: '10.0.2.2:18021', 'x-forwarded-proto': 'https' },
        raw: { socket: { remoteAddress: '127.0.0.1', encrypted: false } },
      }),
    ).toBe(true);
    expect(
      isTrustedBrowserOrigin(httpCtx, 'https://10.0.2.2:18021', {
        headers: { host: '10.0.2.2:18021', 'x-forwarded-proto': 'https' },
        raw: { socket: { remoteAddress: '198.51.100.7', encrypted: false } },
      }),
    ).toBe(false);

    // IM_PUBLIC_MODE=1 must never accept unconfigured same-Host IP origins.
    process.env.IM_PUBLIC_MODE = '1';
    expect(
      isTrustedBrowserOrigin(httpCtx, 'http://10.0.2.2:18021', {
        headers: { host: '10.0.2.2:18021' },
      }),
    ).toBe(false);
    delete process.env.IM_PUBLIC_MODE;

    // Explicit HTTPS publicUrl must never fall back to HTTP IP same-Host origins.
    const httpsCtx = {
      publicUrl: 'https://im.example.com',
      soloMode: false,
      soloAllowLan: false,
      db: {} as never,
    } as never;
    expect(
      isTrustedBrowserOrigin(httpsCtx, 'http://10.0.2.2:18021', {
        headers: { host: '10.0.2.2:18021' },
      }),
    ).toBe(false);

    // Solo mode without IM_SOLO_ALLOW_LAN must stay closed to LAN same-Host origins.
    const emptyPolicyDb = {
      prepare: () => ({ get: () => undefined }),
    };
    const soloClosedCtx = {
      publicUrl: 'http://127.0.0.1:18021',
      soloMode: true,
      soloAllowLan: false,
      activeListenerPort: () => '18021',
      db: emptyPolicyDb as never,
    } as never;
    expect(
      isTrustedBrowserOrigin(soloClosedCtx, 'http://10.0.2.2:18021', {
        headers: { host: '10.0.2.2:18021' },
      }),
    ).toBe(false);

    // Solo mode with IM_SOLO_ALLOW_LAN accepts RFC1918 IP on the active listener port only.
    const soloLanCtx = {
      publicUrl: 'http://127.0.0.1:18021',
      soloMode: true,
      soloAllowLan: true,
      activeListenerPort: () => '18021',
      db: emptyPolicyDb as never,
    } as never;
    expect(
      isTrustedBrowserOrigin(soloLanCtx, 'http://10.0.2.2:18021', {
        headers: { host: '10.0.2.2:18021' },
      }),
    ).toBe(true);
    expect(
      isTrustedBrowserOrigin(soloLanCtx, 'http://10.0.2.2:18022', {
        headers: { host: '10.0.2.2:18022' },
      }),
    ).toBe(false);
  });
});
