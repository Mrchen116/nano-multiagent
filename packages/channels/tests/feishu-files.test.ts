import { once } from 'node:events';
import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import {
  FEISHU_RESOURCE_MISSING_CHECK,
  FeishuConnection,
  FeishuFileValidationError,
  FeishuPermissionError,
  RelayDeliveryError,
  parseFeishuMessage,
  resolveFeishuFileType,
  type FeishuStatusReport,
} from '../src/index.js';

describe('Feishu inbound/outbound file handling and im:resource diagnostics', () => {
  it('parses inbound file messages with cross-platform filename sanitization and maps outbound file types', () => {
    const parsed = parseFeishuMessage({
      sender: { sender_type: 'user', sender_id: { open_id: 'ou_alice' } },
      message: {
        message_id: 'om_file_1',
        chat_id: 'oc_dm_1',
        chat_type: 'p2p',
        message_type: 'file',
        create_time: '1700000000000',
        content: JSON.stringify({ file_key: 'file_v3_abc', file_name: '..\\CON.xlsx' }),
      },
    }, 'ou_bot');
    expect(parsed).toMatchObject({
      messageId: 'om_file_1',
      chatId: 'oc_dm_1',
      senderId: 'ou_alice',
      isGroup: false,
      parts: [{ type: 'file', key: 'file_v3_abc', fileName: '_CON.xlsx' }],
    });

    expect(resolveFeishuFileType('report.pdf', 'application/pdf')).toBe('pdf');
    expect(resolveFeishuFileType('spec.docx')).toBe('doc');
    expect(resolveFeishuFileType('metrics.xlsx')).toBe('xls');
    expect(resolveFeishuFileType('slides.pptx')).toBe('ppt');
    expect(resolveFeishuFileType('clip.mp4')).toBe('mp4');
    expect(resolveFeishuFileType('voice.opus')).toBe('opus');
    expect(resolveFeishuFileType('data.csv', 'text/csv')).toBe('stream');
    expect(resolveFeishuFileType('archive.zip', 'application/zip')).toBe('stream');
  });

  it('downloads inbound files, surfaces 99991672 im:resource diagnostics across reconnects, and uploads+sends outbound files in two phases', async () => {
    const receivedFiles: Array<{ url: string; body: string }> = [];
    const sentMessages: Array<Record<string, unknown>> = [];
    let resourcePermDenied = false;
    let fileMode: 'ok' | 'empty' | 'oversized' = 'ok';
    const filePayload = Buffer.from('region,total\nAPAC,42\n', 'utf8');

    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const url = req.url ?? '';

      if (url === '/open-apis/auth/v3/tenant_access_token/internal') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ code: 0, tenant_access_token: 'tok_feishu_test', expire: 7200 }));
        return;
      }
      if (url.startsWith('/open-apis/im/v1/messages/om_in_1/resources/file_key_1')) {
        if (resourcePermDenied) {
          res.writeHead(403, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ code: 99991672, msg: 'Access denied. One of the following scopes is required: [im:resource]' }));
          return;
        }
        if (fileMode === 'empty') {
          res.writeHead(200, { 'content-type': 'text/csv', 'content-length': '0' });
          res.end();
          return;
        }
        if (fileMode === 'oversized') {
          res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(30 * 1024 * 1024) });
          res.end(Buffer.alloc(32));
          return;
        }
        res.writeHead(200, { 'content-type': 'text/csv', 'content-length': String(filePayload.length) });
        res.end(filePayload);
        return;
      }
      if (url === '/open-apis/im/v1/files') {
        if (resourcePermDenied) {
          res.writeHead(403, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ code: 99991672, msg: 'No permission: im:resource' }));
          return;
        }
        receivedFiles.push({ url, body: rawBody });
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ code: 0, data: { file_key: `fk_${receivedFiles.length}` } }));
        return;
      }
      if (url.startsWith('/open-apis/im/v1/messages?receive_id_type=chat_id')) {
        const parsed = JSON.parse(rawBody) as Record<string, unknown>;
        sentMessages.push(parsed);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ code: 0, data: { message_id: `om_sent_${sentMessages.length}` } }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected loopback port');
    const domain = `http://127.0.0.1:${addr.port}`;
    const statuses: FeishuStatusReport[] = [];

    const conn = new FeishuConnection(
      { appId: 'cli_test', appSecret: 'sec_secret_never_leak', domain },
      {
        receive: async () => {},
        status: report => statuses.push(report),
        onError: () => {},
      },
    );

    try {
      // 1. Inbound file download succeeds
      const downloaded = await conn.file('om_in_1', 'file_key_1');
      expect(downloaded.data).toEqual(filePayload);
      expect(downloaded.mediaType).toBe('text/csv');

      // 2. Empty & oversized inbound files produce deterministic validation errors
      fileMode = 'empty';
      await expect(conn.file('om_in_1', 'file_key_1')).rejects.toThrow(FeishuFileValidationError);
      fileMode = 'oversized';
      await expect(conn.file('om_in_1', 'file_key_1')).rejects.toThrow(FeishuFileValidationError);
      fileMode = 'ok';

      // 3. Missing im:resource on Phase 1 outbound upload fails deterministically as not-sent with zero messages dispatched
      resourcePermDenied = true;
      await expect(
        conn.send('oc_chat_1', '请查收报表', 'op_perm_fail', undefined, undefined, [
          { data: filePayload, mediaType: 'text/csv', fileName: 'weekly.csv' },
        ]),
      ).rejects.toThrow(FeishuPermissionError);
      expect(sentMessages).toHaveLength(0);
      expect(statuses.at(-1)).toEqual({
        state: 'ready',
        code: 'missing_resource_scope',
        message: 'Feishu connected (missing im:resource)',
        diagnosticsState: 'limited',
        checks: [FEISHU_RESOURCE_MISSING_CHECK],
      });
      // Confirm Web/iOS nested `required` contract
      const lastReport = statuses.at(-1);
      expect(typeof lastReport === 'object' && lastReport.checks?.[0]?.required).toEqual({
        accepted_scope_sets: [['im:resource']],
        recommended_scopes: ['im:resource'],
      });

      // 4. Reconnect preserves the missing resource check without wiping it
      (conn as unknown as { emitStatus(state: string): void }).emitStatus('ready');
      expect(statuses.at(-1)).toMatchObject({ diagnosticsState: 'limited', checks: [FEISHU_RESOURCE_MISSING_CHECK] });

      // 5. Streaming 403 99991672 on inbound download also throws FeishuPermissionError without leaking appSecret
      try {
        await conn.file('om_in_1', 'file_key_1');
        expect.unreachable('Expected FeishuPermissionError');
      } catch (error) {
        expect(error).toBeInstanceOf(FeishuPermissionError);
        expect(error).toBeInstanceOf(RelayDeliveryError);
        expect((error as RelayDeliveryError).delivery).toBe('not-sent');
        expect(String(error)).not.toContain('sec_secret_never_leak');
      }

      // 6. Once permission is granted, Phase 1 upload + Phase 2 send succeed and diagnostics auto-recover to ok
      resourcePermDenied = false;
      const lastId = await conn.send('oc_chat_1', '本周统计已整理好', 'op_ok_1', undefined, undefined, [
        { data: filePayload, mediaType: 'text/csv', fileName: 'weekly.csv' },
      ]);
      expect(lastId).toBe('om_sent_2');
      expect(receivedFiles).toHaveLength(1);
      expect(sentMessages).toHaveLength(2);
      expect(sentMessages[0]).toMatchObject({ receive_id: 'oc_chat_1', msg_type: 'post' });
      expect(sentMessages[1]).toMatchObject({
        receive_id: 'oc_chat_1',
        msg_type: 'file',
        content: JSON.stringify({ file_key: 'fk_1' }),
      });
      expect(statuses.at(-1)).toEqual({
        state: 'ready',
        diagnosticsState: 'ok',
        checks: [],
      });
    } finally {
      conn.stop();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('validates empty/oversized inbound images symmetrically and enforces abortable Phase 1 upload timeouts', async () => {
    let imageMode: 'empty' | 'oversized' = 'empty';
    const abortedUploads: string[] = [];
    const sentMessages: string[] = [];
    const hungResponses: Array<import('node:http').ServerResponse> = [];

    const server = createServer((req, res) => {
      const url = req.url ?? '';
      if (url === '/open-apis/auth/v3/tenant_access_token/internal') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ code: 0, tenant_access_token: 'tok_feishu_timeout', expire: 7200 }));
        return;
      }
      if (url.startsWith('/open-apis/im/v1/messages/om_img_1/resources/img_key_1')) {
        if (imageMode === 'empty') {
          res.writeHead(200, { 'content-type': 'image/png', 'content-length': '0' });
          res.end();
          return;
        }
        res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(25 * 1024 * 1024) });
        res.end(Buffer.alloc(16));
        return;
      }
      if (url === '/open-apis/im/v1/files' || url === '/open-apis/im/v1/images') {
        req.on('close', () => {
          if (!res.writableEnded) abortedUploads.push(url);
        });
        hungResponses.push(res);
        return;
      }
      if (url.startsWith('/open-apis/im/v1/messages?receive_id_type=chat_id')) {
        sentMessages.push(url);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ code: 0, data: { message_id: 'om_should_never_send' } }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected loopback port');
    const domain = `http://127.0.0.1:${addr.port}`;

    const conn = new FeishuConnection(
      { appId: 'cli_test', appSecret: 'sec_test', domain },
      { receive: async () => {}, onError: () => {}, imageTimeoutMs: 120, fileTimeoutMs: 120 },
    );

    try {
      // 1. Empty & oversized inbound images raise typed FeishuFileValidationError codes symmetrically with files
      imageMode = 'empty';
      await expect(conn.image('om_img_1', 'img_key_1')).rejects.toMatchObject({
        name: 'FeishuFileValidationError',
        code: 'feishu_image_empty',
      });
      imageMode = 'oversized';
      await expect(conn.image('om_img_1', 'img_key_1')).rejects.toMatchObject({
        name: 'FeishuFileValidationError',
        code: 'feishu_image_too_large',
      });

      // 2. Phase 1 file upload timeout rejects deterministically as `not-sent` (`feishu_upload_timeout`) with zero Phase 2 sends
      const t0 = Date.now();
      await expect(
        conn.send('oc_chat_1', '报告见附件', 'op_file_timeout', undefined, undefined, [
          { data: Buffer.from('a,b\n1,2\n'), mediaType: 'text/csv', fileName: 'report.csv' },
        ]),
      ).rejects.toMatchObject({
        name: 'RelayDeliveryError',
        delivery: 'not-sent',
        code: 'feishu_upload_timeout',
      });
      expect(Date.now() - t0).toBeLessThan(1500);

      // 3. Phase 1 explicit image upload timeout rejects deterministically as `not-sent`
      await expect(
        conn.send('oc_chat_1', '附图', 'op_img_timeout', undefined, [
          { data: Buffer.from([137, 80, 78, 71]), mediaType: 'image/png' },
        ]),
      ).rejects.toMatchObject({
        name: 'RelayDeliveryError',
        delivery: 'not-sent',
        code: 'feishu_upload_timeout',
      });

      // 4. Phase 1 inline Markdown data:image upload timeout also rejects deterministically as `not-sent`
      await expect(
        conn.send('oc_chat_1', '内嵌图 ![chart](data:image/png;base64,aW1hZ2U=)', 'op_inline_timeout'),
      ).rejects.toMatchObject({
        name: 'RelayDeliveryError',
        delivery: 'not-sent',
        code: 'feishu_upload_timeout',
      });

      expect(sentMessages).toHaveLength(0);
      await new Promise(resolve => setTimeout(resolve, 40));
      expect(abortedUploads).toEqual(expect.arrayContaining(['/open-apis/im/v1/files', '/open-apis/im/v1/images']));
    } finally {
      for (const res of hungResponses) {
        try { res.destroy(); } catch {}
      }
      conn.stop();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('classifies underlying ECONNABORTED/ETIMEDOUT transport timeouts on Phase 1 uploads and downloads without weakening Phase 2 unknown-outcome semantics', async () => {
    const conn = new FeishuConnection(
      { appId: 'cli_test', appSecret: 'sec_test', domain: 'http://127.0.0.1:1' },
      { receive: async () => {}, onError: () => {}, imageTimeoutMs: 5_000, fileTimeoutMs: 5_000 },
    );
    const client = (conn as unknown as {
      client: {
        im: {
          v1: {
            file: { create: () => Promise<unknown> };
            image: { create: () => Promise<unknown> };
            messageResource: { get: () => Promise<unknown> };
            message: { create: () => Promise<unknown> };
          };
        };
      };
    }).client;

    try {
      const econnaborted = Object.assign(new Error('timeout of 5000ms exceeded'), { code: 'ECONNABORTED' });
      const etimedout = Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' });

      // 1. Phase 1 file upload transport timeout -> deterministic not-sent feishu_upload_timeout
      client.im.v1.file.create = async () => { throw econnaborted; };
      await expect(
        conn.send('oc_chat_1', '附件', 'op_tr_file', undefined, undefined, [
          { data: Buffer.from('a,b\n1,2\n'), mediaType: 'text/csv', fileName: 'report.csv' },
        ]),
      ).rejects.toMatchObject({
        name: 'RelayDeliveryError',
        delivery: 'not-sent',
        code: 'feishu_upload_timeout',
      });

      // 2. Phase 1 image upload transport timeout -> deterministic not-sent feishu_upload_timeout
      client.im.v1.image.create = async () => { throw etimedout; };
      await expect(
        conn.send('oc_chat_1', '附图', 'op_tr_img', undefined, [
          { data: Buffer.from([137, 80, 78, 71]), mediaType: 'image/png' },
        ]),
      ).rejects.toMatchObject({
        name: 'RelayDeliveryError',
        delivery: 'not-sent',
        code: 'feishu_upload_timeout',
      });

      // 3. Inbound file & image download transport timeouts preserve explicit timeout messages
      client.im.v1.messageResource.get = async () => { throw econnaborted; };
      await expect(conn.file('om_1', 'fk_1')).rejects.toThrow(/Feishu file download timed out after 5000ms/);
      client.im.v1.messageResource.get = async () => { throw etimedout; };
      await expect(conn.image('om_1', 'img_1')).rejects.toThrow(/Feishu image download timed out after 5000ms/);

      // 4. Phase 2 message.create ETIMEDOUT keeps unknown-outcome semantics (NOT RelayDeliveryError('not-sent'))
      client.im.v1.file.create = async () => ({ file_key: 'fk_ok' });
      client.im.v1.message.create = async () => { throw etimedout; };
      try {
        await conn.send('oc_chat_1', '正文', 'op_p2_timeout');
        expect.unreachable('Expected Phase 2 timeout error');
      } catch (error) {
        expect(error).not.toBeInstanceOf(RelayDeliveryError);
        expect(String(error)).toContain('remote outcome may be unknown');
      }
    } finally {
      conn.stop();
    }
  });
});
