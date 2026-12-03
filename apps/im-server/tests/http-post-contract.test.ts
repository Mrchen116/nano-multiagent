import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from '../src/server.js';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

function rawHttpRequest(options: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: options.port,
        method: options.method,
        path: options.path,
        headers: options.headers,
      },
      res => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
      },
    );
    req.on('error', reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

describe('strict IM JSON POST wire contract over real HTTP sockets', () => {
  it('rejects empty bare and chunked POSTs with 415 and accepts application/json {} on former optional-json routes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-im-post-contract-'));
    tempDirs.push(dir);
    const app = await createServer({
      dbPath: join(dir, 'im.sqlite3'),
      uploadDir: join(dir, 'uploads'),
      publicUrl: 'http://127.0.0.1:8011',
      jwtSecret: 'test-secret-for-post-contract-verification-123456',
      mailer: null,
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address();
    if (!addr || typeof addr === 'string') throw new Error('expected TCP port');
    const port = addr.port;
    try {
      const reg = await app.inject({
        method: 'POST',
        url: '/im/v1/auth/register',
        payload: { username: 'alice', password: 'password-123', display_name: 'Alice' },
      });
      expect(reg.statusCode).toBe(201);
      const token = reg.json().access_token as string;
      const auth = { authorization: `Bearer ${token}` };

      for (const path of [
        '/im/v1/nodes/n1/workers/refresh',
        '/im/v1/auth/ws-ticket',
        '/im/v1/conversations/c1/join',
        '/im/v1/agents/a1/channels/ch1/actions/reconnect',
      ]) {
        // Reverse proxy (e.g. Cloudflare / cloudflared) chunked empty POST without Content-Type -> 415
        const chunked = await rawHttpRequest({
          port,
          method: 'POST',
          path,
          headers: { ...auth, 'Transfer-Encoding': 'chunked' },
        });
        expect(chunked.status, `chunked empty POST ${path}`).toBe(415);

        // Direct empty POST with Content-Length: 0 and no Content-Type -> 415 (no server-side backdoor)
        const bare = await rawHttpRequest({
          port,
          method: 'POST',
          path,
          headers: { ...auth, 'Content-Length': '0' },
        });
        expect(bare.status, `bare empty POST ${path}`).toBe(415);
      }

      // Standard JSON POST with Content-Type: application/json and '{}' succeeds cleanly
      const wsTicket = await rawHttpRequest({
        port,
        method: 'POST',
        path: '/im/v1/auth/ws-ticket',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(wsTicket.status).toBe(200);
      expect(JSON.parse(wsTicket.body)).toMatchObject({ ticket: expect.any(String), expires_in: expect.any(Number) });

      // Valid JSON POST on workers/refresh passes media-type parsing & auth and reaches the route handler (404 unknown node, never 415)
      const refresh = await rawHttpRequest({
        port,
        method: 'POST',
        path: '/im/v1/nodes/nonexistent/workers/refresh',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(refresh.status).toBe(404);
    } finally {
      await app.close();
    }
  });
});
