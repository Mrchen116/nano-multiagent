import { createServer } from 'node:http';
import { expect, it } from 'vitest';
import { requestIm } from '../src/im-http.js';
import { reportUpdate } from '../src/node-updater.js';

it.each(['record', 'tuples', 'Headers'] as const)('preserves %s request headers on the wire and uses the current gateway token', async shape => {
  const server = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ headers: req.headers, body, url: req.url }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const record = { 'Content-Type': 'application/json', 'Idempotency-Key': 'shadow:message', 'x-agent-lifecycle-revision': '3', authorization: 'Bearer stale' };
  const headers = shape === 'record' ? record : shape === 'tuples' ? Object.entries(record) : new Headers(record);
  try {
    const base = `ws://127.0.0.1:${(server.address() as { port: number }).port}/ws`;
    const options = { method: 'POST', headers, body: JSON.stringify({ content: 'hello' }) };
    for (const token of ['registered', 'refreshed']) {
      expect(await requestIm(base, token, '/im/v1/conversations/chat/messages?agent_id=a', options)).toMatchObject({
        url: '/im/v1/conversations/chat/messages?agent_id=a', body: options.body,
        headers: { 'content-type': 'application/json', 'idempotency-key': 'shadow:message', 'x-agent-lifecycle-revision': '3', authorization: `Bearer ${token}` },
      });
    }
    expect(new Headers(headers).get('authorization')).toBe('Bearer stale');
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it('rejects HTML 502 and non-JSON 200 responses cleanly without SyntaxError in requestIm and reportUpdate', async () => {
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=UTF-8');
    if (req.url?.includes('chat502')) {
      res.statusCode = 502;
      res.end('<!doctype html><html>502 Bad Gateway</html>');
      return;
    }
    res.statusCode = 200;
    res.end('<!doctype html><html>Proxy splash</html>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    await expect(
      requestIm(base, 'tok', '/im/v1/conversations/chat502/messages?agent_id=a', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: 'hi' }),
      }),
    ).rejects.toThrow('IM request failed (502)');
    await expect(
      requestIm(base, 'tok', '/im/v1/conversations/chat200/messages?agent_id=a', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: 'hi' }),
      }),
    ).rejects.toThrow('IM request returned non-JSON response (200)');
    await expect(
      reportUpdate(
        { node: { node_id: 'n', user_id: 'u', workspace_base: '/tmp' }, im_service: { url: base, token: 'tok' } },
        'op-1',
        { action: 'terminal', state: 'interrupted', resumed: true },
      ),
    ).rejects.toThrow('Update report returned non-JSON response (200)');
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it('propagates AbortError instead of misreporting invalid JSON when aborted while reading body', async () => {
  const controller = new AbortController();
  const server = createServer((_req, res) => {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.write('{"partial":');
    setTimeout(() => controller.abort(new DOMException('aborted mid-body', 'AbortError')), 20);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    await expect(
      requestIm(base, 'tok', '/im/v1/conversations/c/messages', { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
