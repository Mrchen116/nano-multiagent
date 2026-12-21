import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import type { RelayInput } from '@nano/product-contracts';
import { NodeStore } from '../src/store.js';
import { createExternalChannels, wechatConnection } from './external-channel-fixture.js';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

it('keeps external attachments staged while offline, releases SQLite BLOBs upon IM mirroring, and preserves cross-agent isolation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ext-staging-'));
  const dbPath = join(dir, 'external.sqlite3');
  const store = new NodeStore(':memory:', 'owner');
  const received: RelayInput[] = [];
  let online = false;
  let uploadSeq = 0;

  const external = createExternalChannels(dbPath, {
    nodeId: 'node-1',
    store,
    personalAgent: id => id === 'pa',
    relay: {
      get ready() { return online; },
      request: async type => ({ type: 'ack', payload: { message_type: type } }),
    },
    im: async (path, init) => {
      if (path.endsWith('/find-or-create')) return { id: 'shadow-chat-1' };
      if (path.startsWith('/im/v1/uploads')) {
        const parsedUrl = new URL(path, 'http://im.local');
        const fileName = parsedUrl.searchParams.get('file_name') ?? 'file.bin';
        const headers = new Headers(init?.headers);
        return {
          url: `/im/v1/conversations/shadow-chat-1/attachments/res_${++uploadSeq}`,
          file_name: fileName,
          content_type: headers.get('content-type') ?? 'application/octet-stream',
        };
      }
      return { id: `mirror-${++uploadSeq}` };
    },
    receive: async input => { received.push(input); },
    onError: err => { throw err; },
  });

  for (const agentId of ['agent-a', 'pa']) {
    external.add(agentId, wechatConnection({
      config: { appId: `bot_${agentId}`, botOpenId: `bot_${agentId}`, ownerOpenId: 'wx_owner' },
      send: async () => 'wx_sent_1',
    }), 'wechat');
  }

  const pdfBytes = Buffer.from('%PDF-1.4 external staged report\n');
  const fileUrl = 'external:agent-a:wechat:bot_agent-a:m1:file_0';
  const imgUrl = 'external:agent-a:wechat:bot_agent-a:m1:img_0';

  try {
    // 1. Arrive while IM is offline: local staging retains full binary bytes for offline autonomy.
    await external.receive('agent-a', {
      messageId: 'm1',
      chatId: 'wx_owner',
      senderId: 'wx_owner',
      isGroup: false,
      mentioned: true,
      time: '1760000000000',
      parts: [
        { type: 'text', text: '请审阅附件' },
        { type: 'file', key: 'file_0', data: pdfBytes, mediaType: 'application/pdf', fileName: 'Quarterly Report.pdf' },
        { type: 'image', key: 'img_0', data: TINY_PNG, mediaType: 'image/png', fileName: 'chart.png' },
      ],
    }, 'wechat');
    expect(received).toHaveLength(1);

    expect(external.resolveAttachment(fileUrl, 'agent-a')).toEqual({
      source: 'staged',
      data: pdfBytes,
      mediaType: 'application/pdf',
      fileName: 'Quarterly Report.pdf',
    });
    expect(() => external.resolveAttachment(fileUrl, 'agent-b')).toThrow('outside the authenticated external input');

    // 2. Reconnect IM and flush: inbound message mirrors and local SQLite BLOBs immediately drop to 0 bytes.
    online = true;
    await external.recover('agent-a');

    const inspectDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const rows = inspectDb.prepare(
        'SELECT url, octet_length(data) AS byteLen, blob_released AS released FROM images WHERE agent_id=? ORDER BY url',
      ).all('agent-a') as { url: string; byteLen: number; released: number }[];
      expect(rows).toEqual([
        { url: fileUrl, byteLen: 0, released: 1 },
        { url: imgUrl, byteLen: 0, released: 1 },
      ]);
    } finally {
      inspectDb.close();
    }

    expect(external.resolveAttachment(fileUrl, 'agent-a')).toEqual({
      source: 'mirrored',
      canonicalUrl: '/im/v1/conversations/shadow-chat-1/attachments/res_1',
      mediaType: 'application/pdf',
      fileName: 'Quarterly Report.pdf',
    });
    expect(external.resolveAttachment(imgUrl, 'agent-a')).toEqual({
      source: 'mirrored',
      canonicalUrl: '/im/v1/conversations/shadow-chat-1/attachments/res_2',
      mediaType: 'image/png',
      fileName: 'chart.png',
    });
    // Cross-agent isolation and R1-R1 raw-byte guard remain enforced after BLOB release.
    expect(() => external.resolveAttachment(fileUrl, 'agent-b')).toThrow('outside the authenticated external input');
    expect(() => external.image(imgUrl, 'agent-a')).toThrow('already released after IM mirroring');

    // 3. Personal Agent order (`mirrorInput` runs before `accept(id)` inside `admitInput`) also releases immediately.
    const paUrl = 'external:pa:wechat:bot_pa:m_pa:file_pa';
    await external.receive('pa', {
      messageId: 'm_pa',
      chatId: 'wx_owner',
      senderId: 'wx_owner',
      isGroup: false,
      mentioned: true,
      time: '1760000001000',
      parts: [{ type: 'file', key: 'file_pa', data: pdfBytes, mediaType: 'application/pdf', fileName: 'pa-note.pdf' }],
    }, 'wechat');

    const paDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const paRow = paDb.prepare('SELECT octet_length(data) AS byteLen, blob_released AS released FROM images WHERE url=?').get(paUrl) as { byteLen: number; released: number };
      expect(paRow).toEqual({ byteLen: 0, released: 1 });
    } finally {
      paDb.close();
    }
    expect(external.resolveAttachment(paUrl, 'pa')).toMatchObject({
      source: 'mirrored',
      canonicalUrl: '/im/v1/conversations/shadow-chat-1/attachments/res_4',
      fileName: 'pa-note.pdf',
    });
  } finally {
    await external.stop();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('sweeps legacy pre-upgrade external.sqlite3 settled BLOBs on flush and deletes settled external:out:* rows', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ext-legacy-sweep-'));
  const dbPath = join(dir, 'external.sqlite3');
  const localImgPath = join(dir, 'outbound.png');
  await writeFile(localImgPath, TINY_PNG);

  // Seed a pre-upgrade `external.sqlite3` schema without `blob_released` or `inbound_id`.
  const seed = new DatabaseSync(dbPath);
  const settledUrl = 'external:a:bot_a:legacy_settled:img0';
  const unmirroredUrl = 'external:a:bot_a:legacy_pending:img0';
  seed.exec(`
    CREATE TABLE chats(id TEXT PRIMARY KEY,agent_id TEXT NOT NULL,body TEXT NOT NULL);
    CREATE TABLE inbound(id TEXT PRIMARY KEY,chat_id TEXT NOT NULL,body TEXT NOT NULL,accepted INTEGER NOT NULL DEFAULT 0,mirror TEXT,reaction TEXT);
    CREATE TABLE images(url TEXT PRIMARY KEY,agent_id TEXT NOT NULL,data BLOB NOT NULL,media_type TEXT NOT NULL,uploaded TEXT,file_name TEXT);
  `);
  seed.prepare('INSERT INTO chats VALUES(?,?,?)').run(
    'external:a:wechat:bot_a:dm:wx_owner',
    'a',
    JSON.stringify({ id: 'external:a:wechat:bot_a:dm:wx_owner', agentId: 'a', provider: 'wechat', appId: 'bot_a', chatId: 'wx_owner', isGroup: false, sourceId: 'wechat:bot_a:dm:wx_owner', shadowId: 'shadow-a' }),
  );
  seed.prepare('INSERT INTO inbound VALUES(?,?,?,?,?,NULL)').run(
    'external:a:wechat:bot_a:legacy_settled',
    'external:a:wechat:bot_a:dm:wx_owner',
    JSON.stringify({
      message: { messageId: 'legacy_settled', chatId: 'wx_owner', senderId: 'wx_owner', isGroup: false, mentioned: true, time: '1000', parts: [] },
      input: {
        agent_id: 'a',
        message: { id: 'legacy_settled', content: '', sender_type: 'user', sender_user_id: 'wx_owner', created_at: '2026-01-01T00:00:00.000Z', attachments: [{ url: settledUrl, content_type: 'image/png', file_name: 'old.png' }] },
        metadata: {},
      },
    }),
    1,
    'im-msg-legacy',
  );
  seed.prepare('INSERT INTO inbound VALUES(?,?,?,?,NULL,NULL)').run(
    'external:a:wechat:bot_a:legacy_pending',
    'external:a:wechat:bot_a:dm:wx_owner',
    JSON.stringify({
      message: { messageId: 'legacy_pending', chatId: 'wx_owner', senderId: 'wx_owner', isGroup: false, mentioned: true, time: '2000', parts: [] },
      input: {
        agent_id: 'a',
        message: { id: 'legacy_pending', content: '', sender_type: 'user', sender_user_id: 'wx_owner', created_at: '2026-01-01T00:00:01.000Z', attachments: [{ url: unmirroredUrl, content_type: 'image/png', file_name: 'pending.png' }] },
        metadata: {},
      },
    }),
    1,
  );
  seed.prepare('INSERT INTO images VALUES(?,?,?,?,?,?)').run(
    settledUrl,
    'a',
    TINY_PNG,
    'image/png',
    JSON.stringify({ url: '/im/v1/conversations/shadow-a/attachments/old_1', file_name: 'old.png', content_type: 'image/png' }),
    'old.png',
  );
  seed.prepare('INSERT INTO images VALUES(?,?,?,?,NULL,?)').run(unmirroredUrl, 'a', TINY_PNG, 'image/png', 'pending.png');
  seed.close();

  const store = new NodeStore(':memory:', 'owner');
  let online = false;
  const external = createExternalChannels(dbPath, {
    nodeId: 'node-1',
    store,
    relay: {
      get ready() { return online; },
      request: async (type, payload) => {
        if (type === 'node.streaming_delta' && payload.kind === 'turn_start') {
          return { type: 'ack', payload: { message_id: 'im-out-1' } };
        }
        return { type: 'ack', payload: {} };
      },
    },
    im: async path => {
      if (path.endsWith('/images') || path.includes('/images?')) {
        return { url: '/im/v1/conversations/shadow-a/images/out_img_1', file_name: 'outbound.png', content_type: 'image/png' };
      }
      if (path.startsWith('/im/v1/uploads')) {
        return { url: '/im/v1/conversations/shadow-a/attachments/pending_1', file_name: 'pending.png', content_type: 'image/png' };
      }
      return { id: 'im-msg-pending' };
    },
    onError: err => { throw err; },
  });
  external.add('a', wechatConnection({
    config: { appId: 'bot_a', botOpenId: 'bot_a', ownerOpenId: 'wx_owner' },
    send: async () => 'wx_out_ok',
  }), 'wechat');

  try {
    // Stage and send an outbound image while IM is offline: `external:out:*` stays until IM shadow frame settles.
    const stagedOut = await external.stageOutboundImage({
      agentId: 'a',
      conversationId: 'external:a:wechat:bot_a:dm:wx_owner',
      operationId: 'a|tool_call:op1',
      index: 0,
      path: localImgPath,
      lifecycleRevision: 1,
      signal: new AbortController().signal,
    });
    await external.request('agent.message', {
      from_session_id: 'a|tool_call:op1',
      to: 'external:a:wechat:bot_a:dm:wx_owner',
      text: 'outbound chart',
      attachments: [stagedOut],
      lifecycle_revision: 1,
    });

    const beforeOnlineDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const outCount = (beforeOnlineDb.prepare("SELECT count(*) AS n FROM images WHERE url LIKE 'external:out:%'").get() as { n: number }).n;
      expect(outCount).toBe(1);
    } finally {
      beforeOnlineDb.close();
    }

    // Bring IM online and recover: legacy settled row + newly mirrored pending row both release to 0 bytes, and `external:out:*` is deleted.
    online = true;
    await external.recover('a');

    const afterDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const allRows = afterDb.prepare(
        'SELECT url, octet_length(data) AS byteLen, blob_released AS released FROM images ORDER BY url',
      ).all() as { url: string; byteLen: number; released: number }[];
      expect(allRows).toEqual([
        { url: unmirroredUrl, byteLen: 0, released: 1 },
        { url: settledUrl, byteLen: 0, released: 1 },
      ]);
    } finally {
      afterDb.close();
    }
  } finally {
    await external.stop();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
