import { expectPrivateFile } from './private-file.js';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { expect, it } from 'vitest';
import { assertSafeLocalMediaPath, downloadAttachment, fetchAuthorizedImageBase64, uploadAttachment } from '../src/file-transfer.js';
import { ExternalChannels, NodeStore } from '@nano/personal-assistant';

it('uploads generic attachments idempotently and recovers after response and source file loss', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'file-upload-'));
  const filePath = join(directory, 'report.csv');
  const signal = new AbortController().signal;
  const attachment = { url: '/im/v1/conversations/chat/attachments/one', file_name: 'report.csv', content_type: 'text/csv' };
  let saved = false;
  let uploads = 0;
  try {
    await writeFile(filePath, 'col1,col2\n1,2\n');
    const request: Parameters<typeof uploadAttachment>[0] = async (url, options) => {
      expect(new URL(url, 'http://im').pathname).toBe('/im/v1/conversations/chat/attachments');
      if (options?.method === 'POST') {
        expect(new URL(url, 'http://im').searchParams.get('file')).toBe('1');
        expect(new Headers(options.headers).get('idempotency-key')).toBe('main:send:file:0');
        expect(options.timeoutMs).toBe(60_000);
        expect(Buffer.from(options.body as Uint8Array).toString()).toBe('col1,col2\n1,2\n');
        uploads++;
        saved = true;
        await rm(filePath);
        throw new Error('Response lost');
      }
      expect(options?.method).toBe('GET');
      expect(new URL(url, 'http://im').searchParams.get('upload_key')).toBe('main:send:file:0');
      return { attachment: saved ? attachment : null };
    };
    const input = { agentId: 'agent', conversationId: 'chat', operationId: 'main:send', index: 0, path: filePath, lifecycleRevision: 1, signal };
    await expect(uploadAttachment(request, input)).resolves.toEqual(attachment);
    await expect(uploadAttachment(request, input)).resolves.toEqual(attachment);
    expect(uploads).toBe(1);

    // Rejects relative paths, empty files, and > 25 MiB files.
    const emptyLookup: Parameters<typeof uploadAttachment>[0] = async () => ({ attachment: null });
    await expect(uploadAttachment(emptyLookup, { ...input, path: 'relative.csv' })).rejects.toThrow('absolute local file path');
    const emptyPath = join(directory, 'empty.txt');
    await writeFile(emptyPath, '');
    await expect(uploadAttachment(emptyLookup, { ...input, operationId: 'op-empty', path: emptyPath })).rejects.toThrow('empty');
    const hugePath = join(directory, 'huge.bin');
    await writeFile(hugePath, Buffer.alloc(25 * 1024 * 1024 + 1));
    await expect(uploadAttachment(emptyLookup, { ...input, operationId: 'op-huge', path: hugePath })).rejects.toThrow('25 MiB');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('streams authorized attachments to managed workspace dir, sanitizes traversal names, enforces 25 MiB cap, and rejects external/revoked URLs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'file-download-'));
  const workspace = join(root, 'ws');
  const nodeHome = join(root, 'node-home');
  const payload = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x11, 0x22, 0x33, 0x44]);
  let mode: 'ok' | 'inline-png' | 'no-disposition-png' | 'forbidden' | 'oversized' = 'ok';
  const server = createServer((req, res) => {
    expect(req.headers.authorization).toBe('Bearer test-token');
    expect(new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('agent_id')).toBe('agent-a');
    if (mode === 'inline-png') {
      res.writeHead(200, {
        'content-type': 'image/png',
        'content-disposition': `inline; filename="shot.png"; filename*=UTF-8''shot.png`,
      });
      res.end(payload);
      return;
    }
    if (mode === 'no-disposition-png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(payload);
      return;
    }
    if (mode === 'forbidden') {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ detail: 'not a member' }));
      return;
    }
    if (mode === 'oversized') {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="big.bin"' });
      const chunk = Buffer.alloc(1024 * 1024);
      for (let i = 0; i < 26; i++) res.write(chunk);
      res.end();
      return;
    }
    res.writeHead(200, {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="fallback.zip"; filename*=UTF-8''${encodeURIComponent('../../evil/path/report 2026.zip')}`,
    });
    res.end(payload);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;
  const config = { baseUrl, token: () => 'test-token', nodeHome };
  const signal = new AbortController().signal;
  try {
    const result = await downloadAttachment(config, {
      agentId: 'agent-a',
      workspace,
      attachmentId: 'a_123456',
      url: '/im/v1/conversations/c1/attachments/id-1',
      signal,
    });
    expect(result.local_path.startsWith(join(workspace, '.nano-downloads'))).toBe(true);
    expect(basename(result.local_path)).toBe('a_123456-report 2026.zip');
    expect(result.file_name).toBe('report 2026.zip');
    expect(result.content_type).toBe('application/zip');
    expect(result.byte_size).toBe(payload.length);
    expect(result.sha256).toBe(createHash('sha256').update(payload).digest('hex'));
    expect(await readFile(result.local_path)).toEqual(payload);
    await expectPrivateFile(result.local_path);

    // Repeat download overwrites idempotently without leaving temp files.
    const repeat = await downloadAttachment(config, {
      agentId: 'agent-a',
      workspace,
      attachmentId: 'a_123456',
      url: '/im/v1/conversations/c1/attachments/id-1',
      signal,
    });
    expect(repeat.local_path).toBe(result.local_path);
    expect(await readdir(join(workspace, '.nano-downloads'))).toEqual(['a_123456-report 2026.zip']);

    // Falls back to <nodeHome>/downloads/<agentId> when workspace is empty.
    const fallback = await downloadAttachment(config, {
      agentId: 'agent-a',
      workspace: '',
      attachmentId: 'a_abcdef',
      url: '/im/v1/conversations/c1/attachments/id-2',
      signal,
    });
    expect(fallback.local_path.startsWith(join(nodeHome, 'downloads', 'agent-a'))).toBe(true);
    expect((await stat(fallback.local_path)).size).toBe(payload.length);

    // Inline raster PNG preserves original file_name and .png extension; missing disposition falls back with MIME extension.
    mode = 'inline-png';
    const inlinePng = await downloadAttachment(config, {
      agentId: 'agent-a',
      workspace,
      attachmentId: 'a_png001',
      url: '/im/v1/conversations/c1/images/deadbeef12345678',
      signal,
    });
    expect(basename(inlinePng.local_path)).toBe('a_png001-shot.png');
    expect(inlinePng.file_name).toBe('shot.png');
    expect(await readFile(inlinePng.local_path)).toEqual(payload);

    mode = 'no-disposition-png';
    const fallbackExtPng = await downloadAttachment(config, {
      agentId: 'agent-a',
      workspace,
      attachmentId: 'a_png002',
      url: '/im/v1/conversations/c1/images/deadbeef12345678',
      signal,
    });
    expect(basename(fallbackExtPng.local_path)).toBe('a_png002-deadbeef12345678.png');
    expect(fallbackExtPng.file_name).toBe('deadbeef12345678.png');

    // Rejects non-native external URLs without hitting HTTP.
    await expect(downloadAttachment(config, {
      agentId: 'agent-a',
      workspace,
      attachmentId: 'a_ext001',
      url: 'https://evil.example/file.zip',
      signal,
    })).rejects.toThrow('Only native Crewden IM attachments');

    // Surfaces revoked access errors cleanly.
    mode = 'forbidden';
    await expect(downloadAttachment(config, {
      agentId: 'agent-a',
      workspace,
      attachmentId: 'a_revoked',
      url: '/im/v1/conversations/c1/attachments/revoked',
      signal,
    })).rejects.toThrow('403');

    // Enforces 25 MiB streaming cap and cleans up temp file.
    mode = 'oversized';
    await expect(downloadAttachment(config, {
      agentId: 'agent-a',
      workspace,
      attachmentId: 'a_toobig',
      url: '/im/v1/conversations/c1/attachments/big',
      signal,
    })).rejects.toThrow('25 MiB');
    expect((await readdir(join(workspace, '.nano-downloads'))).sort()).toEqual([
      'a_123456-report 2026.zip',
      'a_png001-shot.png',
      'a_png002-deadbeef12345678.png',
    ]);

    // Downloads node-local `external:` attachments offline while enforcing agent ownership and 25 MiB cap.
    const offlineConfig = {
      baseUrl: 'http://127.0.0.1:1',
      token: () => 'unused-offline',
      nodeHome,
      resolveExternalAttachment: (url: string, agentId: string) => {
        if (agentId !== 'agent-a') throw new Error('Image is outside the authenticated external input');
        if (url === 'external:agent-a:wechat:bot1:msg1:file_0') {
          return { data: Buffer.from('%PDF-1.4 offline wechat doc\n'), mediaType: 'application/pdf', fileName: '../Spec Review.pdf' };
        }
        if (url === 'external:agent-a:wechat:bot1:msg2:huge') {
          return { data: Buffer.alloc(25 * 1024 * 1024 + 1), mediaType: 'application/octet-stream', fileName: 'huge.bin' };
        }
        throw new Error('Image is outside the authenticated external input');
      },
    };
    const extSaved = await downloadAttachment(offlineConfig, {
      agentId: 'agent-a',
      workspace,
      attachmentId: 'a_wxpdf1',
      url: 'external:agent-a:wechat:bot1:msg1:file_0',
      signal,
    });
    expect(basename(extSaved.local_path)).toBe('a_wxpdf1-Spec Review.pdf');
    expect(extSaved.content_type).toBe('application/pdf');
    expect(extSaved.sha256).toBe(createHash('sha256').update('%PDF-1.4 offline wechat doc\n').digest('hex'));
    expect((await readFile(extSaved.local_path, 'utf8'))).toBe('%PDF-1.4 offline wechat doc\n');
    await expectPrivateFile(extSaved.local_path);

    await expect(downloadAttachment(offlineConfig, {
      agentId: 'agent-b',
      workspace,
      attachmentId: 'a_wxpdf1',
      url: 'external:agent-a:wechat:bot1:msg1:file_0',
      signal,
    })).rejects.toThrow('outside the authenticated external input');

    await expect(downloadAttachment(offlineConfig, {
      agentId: 'agent-a',
      workspace,
      attachmentId: 'a_wxhuge',
      url: 'external:agent-a:wechat:bot1:msg2:huge',
      signal,
    })).rejects.toThrow('25 MiB');
  } finally {
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    await rm(root, { recursive: true, force: true });
  }
});

it('routes external channel attachments from pre-mirror local staging to unified native IM streaming after BLOB release', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ext-unified-transfer-'));
  const workspace = join(root, 'ws');
  const nodeHome = join(root, 'node-home');
  const extDbPath = join(root, 'external.sqlite3');
  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  const docBytes = Buffer.from('Unified post-mirror external attachment payload\n');
  let imHttpHits = 0;
  let revokeShadowAccess = false;

  const imMedia = new Map<string, { bytes: Buffer; contentType: string; fileName: string }>();
  const server = createServer((req, res) => {
    imHttpHits++;
    expect(req.headers.authorization).toBe('Bearer gateway-secret');
    const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
    expect(parsed.searchParams.get('agent_id')).toBe('agent-a');
    if (revokeShadowAccess) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ detail: 'shadow conversation access revoked' }));
      return;
    }
    const item = imMedia.get(parsed.pathname);
    if (!item) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ detail: 'attachment not found' }));
      return;
    }
    res.writeHead(200, {
      'content-type': item.contentType,
      'content-disposition': `attachment; filename="fallback.bin"; filename*=UTF-8''${encodeURIComponent(item.fileName)}`,
    });
    res.end(item.bytes);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;

  const store = new NodeStore(':memory:', 'owner');
  let online = false;
  let seq = 0;
  const external = new ExternalChannels(extDbPath, {
    nodeId: 'node-1',
    ownerId: 'owner',
    store,
    relay: {
      get ready() { return online; },
      request: async type => ({ type: 'ack', payload: { message_type: type } }),
    },
    im: async (path, init) => {
      if (path.endsWith('/find-or-create')) return { id: 'shadow-conv-1' };
      if (path.startsWith('/im/v1/uploads')) {
        const u = new URL(path, baseUrl);
        const fileName = u.searchParams.get('file_name') ?? 'attachment.bin';
        const contentType = new Headers(init?.headers).get('content-type') ?? 'application/octet-stream';
        const canonicalPath = `/im/v1/conversations/shadow-conv-1/attachments/up_${++seq}`;
        imMedia.set(canonicalPath, { bytes: Buffer.from(init?.body as Uint8Array), contentType, fileName });
        return { url: canonicalPath, file_name: fileName, content_type: contentType };
      }
      return { id: `im-mirror-${++seq}` };
    },
    receive: async () => {},
    permission: async () => {},
    onError: err => { throw err; },
  });
  external.add('agent-a', {
    supportsReactions: false,
    supportsCards: false,
    config: { appId: 'wx_bot_a', botOpenId: 'wx_bot_a', ownerOpenId: 'wx_owner' },
    send: async () => 'wx_1',
    reaction: async () => undefined,
    image: async () => ({ data: tinyPng, mediaType: 'image/png' }),
    updateCard: async () => {},
  }, 'wechat');

  const signal = new AbortController().signal;
  const transferConfig = {
    baseUrl,
    token: () => 'gateway-secret',
    nodeHome,
    resolveExternalAttachment: (url: string, agentId: string) => external.resolveAttachment(url, agentId),
  };
  const docUrl = 'external:agent-a:wechat:wx_bot_a:msg9:doc_0';
  const imgUrl = 'external:agent-a:wechat:wx_bot_a:msg9:img_0';

  try {
    // 1. Pre-mirror (IM offline): reads directly from local staging with 0 HTTP requests.
    await external.receive('agent-a', {
      messageId: 'msg9',
      chatId: 'wx_owner',
      senderId: 'wx_owner',
      isGroup: false,
      mentioned: true,
      time: '1760000000000',
      parts: [
        { type: 'file', key: 'doc_0', data: docBytes, mediaType: 'text/plain', fileName: '../Design Notes.txt' },
        { type: 'image', key: 'img_0', data: tinyPng, mediaType: 'image/png', fileName: 'diagram.png' },
      ],
    }, 'wechat');

    const offlineDoc = await downloadAttachment(transferConfig, {
      agentId: 'agent-a',
      workspace,
      attachmentId: 'a_off001',
      url: docUrl,
      signal,
    });
    expect(basename(offlineDoc.local_path)).toBe('a_off001-Design Notes.txt');
    expect(await readFile(offlineDoc.local_path)).toEqual(docBytes);
    expect(await fetchAuthorizedImageBase64(transferConfig, { url: imgUrl, agentId: 'agent-a', signal })).toBe(tinyPng.toString('base64'));
    expect(imHttpHits).toBe(0);

    // 2. Mirror to IM -> local staging BLOBs are released -> reads seamlessly delegate to IM HTTP streaming.
    online = true;
    await external.recover('agent-a');

    const mirroredDoc = await downloadAttachment(transferConfig, {
      agentId: 'agent-a',
      workspace,
      attachmentId: 'a_onl002',
      url: docUrl,
      signal,
    });
    expect(basename(mirroredDoc.local_path)).toBe('a_onl002-Design Notes.txt');
    expect(mirroredDoc.sha256).toBe(createHash('sha256').update(docBytes).digest('hex'));
    expect(await readFile(mirroredDoc.local_path)).toEqual(docBytes);
    expect(await fetchAuthorizedImageBase64(transferConfig, { url: imgUrl, agentId: 'agent-a', signal })).toBe(tinyPng.toString('base64'));
    expect(imHttpHits).toBe(2);

    // 3. Cross-agent isolation blocks `agent-b` before any HTTP request is issued; IM 403 revocation propagates cleanly.
    const hitsBeforeCrossAgent = imHttpHits;
    await expect(downloadAttachment(transferConfig, {
      agentId: 'agent-b',
      workspace,
      attachmentId: 'a_cross1',
      url: docUrl,
      signal,
    })).rejects.toThrow('outside the authenticated external input');
    await expect(fetchAuthorizedImageBase64(transferConfig, {
      url: imgUrl,
      agentId: 'agent-b',
      signal,
    })).rejects.toThrow('outside the authenticated external input');
    expect(imHttpHits).toBe(hitsBeforeCrossAgent);

    revokeShadowAccess = true;
    await expect(downloadAttachment(transferConfig, {
      agentId: 'agent-a',
      workspace,
      attachmentId: 'a_rev003',
      url: docUrl,
      signal,
    })).rejects.toThrow('403');
  } finally {
    await external.stop();
    store.close();
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    await rm(root, { recursive: true, force: true });
  }
});

it('rejects Windows device, pipe, mailslot, and reserved DOS paths before open() while allowing normal paths', () => {
  const blocked = [
    '\\\\.\\pipe\\crewden-test',
    '//./pipe/crewden-test',
    '\\/./pipe/crewden-test',
    '\\\\?\\pipe\\crewden-test',
    '\\\\?\\GLOBALROOT\\Device\\NamedPipe\\crewden',
    '\\\\?\\Mailslot\\crewden',
    '\\\\localhost\\pipe\\crewden',
    '\\\\localhost\\\\pipe\\crewden',
    '\\\\127.0.0.1///mailslot/crewden',
    '\\\\?\\UNC\\localhost\\pipe\\crewden',
    '\\\\?\\C:\\..\\pipe\\crewden',
    '\\\\?\\C:\\foo\\..\\..\\pipe\\crewden',
    '//?/C:/../pipe/crewden',
    '\\\\?\\C:\\..\\GLOBALROOT\\Device\\NamedPipe\\crewden',
    '\\\\?\\UNC\\localhost\\share\\..\\pipe\\crewden',
    '\\\\?\\UNC\\localhost\\.\\pipe\\crewden',
    '//?/UNC/localhost/share/../pipe/crewden',
    '\\\\?\\UNC\\127.0.0.1\\share\\..\\pipe\\crewden',
    '\\\\localhost\\share\\..\\pipe\\crewden',
    'C:\\temp\\foo\\..\\CON',
    'C:\\temp\\CON',
    'C:\\temp\\nul.txt',
    'C:\\temp\\COM1',
  ];
  for (const bad of blocked) {
    expect(() => assertSafeLocalMediaPath(bad, 'win32'), bad).toThrow(/Windows .* not allowed/);
  }
  const allowed = [
    'C:\\Users\\Alice\\Documents\\报告 2026.pdf',
    'D:\\OneDrive - Corp\\images\\photo.png',
    '\\\\fileserver\\share\\attachments\\spec.csv',
    '\\\\?\\C:\\very\\long\\path\\file.txt',
    '\\\\?\\UNC\\fileserver\\share\\file.txt',
  ];
  for (const good of allowed) {
    expect(() => assertSafeLocalMediaPath(good, 'win32'), good).not.toThrow();
  }
  // Non-Windows platforms rely on O_NONBLOCK and do not reject Windows-like names.
  expect(() => assertSafeLocalMediaPath('/tmp/CON', 'darwin')).not.toThrow();
  expect(() => assertSafeLocalMediaPath('/tmp/nul.txt', 'linux')).not.toThrow();
});
