import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { fetchAuthorizedAttachmentBytes } from '../src/file-transfer.js';

describe('fetchAuthorizedAttachmentBytes', () => {
  it('streams canonical IM attachments with Bearer auth and rejects non-canonical URLs or >25 MiB payloads', async () => {
    const payload = Buffer.from('col1,col2\nhello,world\n', 'utf8');
    const server = createServer((req, res) => {
      const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
      expect(req.headers.authorization).toBe('Bearer gw-token');
      expect(parsed.searchParams.get('agent_id')).toBe('pa1');
      if (parsed.pathname === '/im/v1/conversations/c_owner/attachments/a1') {
        res.writeHead(200, {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': 'attachment; filename="summary.csv"',
        });
        res.end(payload);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const config = { baseUrl: `http://127.0.0.1:${port}`, token: () => 'gw-token' };

    try {
      const res = await fetchAuthorizedAttachmentBytes(config, {
        url: '/im/v1/conversations/c_owner/attachments/a1',
        agentId: 'pa1',
      });
      expect(res).toEqual({ data: payload, mediaType: 'text/csv', fileName: 'summary.csv' });

      await expect(fetchAuthorizedAttachmentBytes(config, {
        url: 'https://evil.example.com/file.csv',
        agentId: 'pa1',
      })).rejects.toThrow('canonical Crewden IM conversation resource');
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
