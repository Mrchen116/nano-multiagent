import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ensureMessageFtsIndex } from '../src/lexical-search.js';
import { readHistoryItems } from '../src/read-history.js';
import { createServer } from '../src/server.js';
import { registerActiveUser } from './helpers/team-fixture.js';

async function createBatchFixture() {
  const directory = mkdtempSync(join(tmpdir(), 'im-batch-ann-'));
  const app = await createServer({
    dbPath: join(directory, 'im.db'),
    publicUrl: 'http://localhost',
    jwtSecret: 'isolated-batch-ann-secret',
  });
  const alice = await registerActiveUser(app.im.identity, 'alice', 'password-123', 'Alice');
  const bob = await registerActiveUser(app.im.identity, 'bob', 'password-123', 'Bob');
  const now = new Date().toISOString();
  app.im.db
    .prepare(
      "INSERT INTO conversations(id,title,type,space_id,created_at) VALUES('grp-batch','Batch Review','group',?,?)",
    )
    .run('company:default', now);
  app.im.db
    .prepare('INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,?)')
    .run('grp-batch', alice.user.id);
  app.im.db
    .prepare('INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,?)')
    .run('grp-batch', bob.user.id);
  return {
    app,
    alice,
    bob,
    aliceHeaders: { authorization: `Bearer ${alice.access_token}` },
    bobHeaders: { authorization: `Bearer ${bob.access_token}` },
    cleanup: async () => {
      await app.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

it('indexes batch annotations for FTS/literal search & historical rebuild, and projects readable reply/preview/history summaries', async () => {
  const fx = await createBatchFixture();
  try {
    const uploadRes = await fx.app.inject({
      method: 'POST',
      url: `/im/v1/uploads?conversation_id=grp-batch&file_name=${encodeURIComponent('retry-policy.ts')}`,
      headers: { ...fx.aliceHeaders, 'content-type': 'text/typescript' },
      payload: Buffer.from(
        'export function backoff(attempt: number) {\n  const baseMs = 250;\n  const capped = Math.min(attempt, 6);\n  return baseMs * 2 ** capped;\n}\n',
        'utf8',
      ),
    });
    expect(uploadRes.statusCode, uploadRes.body).toBe(201);
    const codeAtt = uploadRes.json() as { url: string; file_name: string; content_type: string };
    const hostRes = await fx.app.inject({
      method: 'POST',
      url: '/im/v1/conversations/grp-batch/messages',
      headers: fx.aliceHeaders,
      payload: {
        sender: { type: 'user', id: fx.alice.user.id },
        content: 'Please review retry-policy.ts',
        attachments: [codeAtt],
      },
    });
    expect(hostRes.statusCode).toBe(201);
    const hostId = hostRes.json().id as string;

    const batchRes = await fx.app.inject({
      method: 'POST',
      url: '/im/v1/conversations/grp-batch/messages',
      headers: fx.bobHeaders,
      payload: {
        sender: { type: 'user', id: fx.bob.user.id },
        content: '',
        thread_root_message_id: hostId,
        attachment_annotations: [
          {
            attachment_message_id: hostId,
            attachment_url: codeAtt.url,
            anchor: { kind: 'lines', start: 3, end: 3, quote: 'const capped = Math.min(attempt, 6);' },
            comment: 'Extract MAX_RETRY_EXPONENT constant，请拆分常量',
          },
          {
            attachment_message_id: hostId,
            attachment_url: codeAtt.url,
            anchor: { kind: 'lines', start: 2, end: 2, quote: 'const baseMs = 250;' },
            comment: 'Make baseMs injectable for unit tests (also Extract config)',
          },
        ],
      },
    });
    expect(batchRes.statusCode, batchRes.body).toBe(201);
    const batchMsg = batchRes.json();
    expect(batchMsg.thread_root_message_id).toBe(hostId);
    expect(batchMsg.attachment_annotations).toHaveLength(2);

    const post = async (data: object) =>
      fx.app.inject({
        method: 'POST',
        url: '/im/v1/conversations/grp-batch/messages',
        headers: fx.aliceHeaders,
        payload: { sender: { type: 'user', id: fx.alice.user.id }, ...data },
      });

    const reply = await post({
      thread_root_message_id: hostId,
      content: 'Acknowledged',
      reply_to_message_id: batchMsg.id,
    });
    expect(reply.statusCode, reply.body).toBe(201);

    const preview = await fx.app.inject({
      method: 'POST',
      url: '/im/v1/messages/previews',
      headers: fx.aliceHeaders,
      payload: { references: [{ conversation_id: 'grp-batch', message_id: batchMsg.id }] },
    });
    expect(preview.statusCode, preview.body).toBe(200);

    const search = async (term: string) => {
      const response = await fx.app.inject({
        method: 'GET',
        url: '/im/v1/messages/search?q=' + encodeURIComponent(term) + '&kind=all',
        headers: fx.aliceHeaders,
      });
      expect(response.statusCode, response.body).toBe(200);
      return response.json().messages as Array<{ message_id: string; snippet: string }>;
    };

    const ann = {
      attachment_message_id: hostId,
      attachment_url: codeAtt.url,
      anchor: { kind: 'lines', start: 1, end: 1 },
    };
    const single = await post({
      thread_root_message_id: hostId,
      content: 'injectable',
      attachment_annotation: ann,
    });
    expect(single.statusCode, single.body).toBe(201);

    // #14: FTS search hits batch annotation comments, deduplicates multiple matches within one batch to 1 row, and returns readable snippet.
    const extractHits = await search('Extract');
    expect(extractHits).toHaveLength(1);
    expect(extractHits[0]?.message_id).toBe(batchMsg.id);
    expect(extractHits[0]?.snippet).toContain('Extract');
    expect(extractHits[0]?.snippet).toContain('retry-policy.ts');

    const injectableHits = await search('injectable');
    expect(injectableHits.map((m) => m.message_id).sort()).toEqual([batchMsg.id, single.json().id].sort());

    // #14 literal fallback (single Han character triggers fallbackLiteral).
    const literalHits = await search('拆');
    expect(literalHits.map((m) => m.message_id)).toEqual([batchMsg.id]);
    expect(literalHits[0]?.snippet).toContain('拆分常量');

    // Simulate upgrading from FTS v1 where batch annotation tokens were empty, verifying automatic v2 rebuild.
    fx.app.im.db.prepare("UPDATE messages_fts SET content_tokens = '' WHERE message_id = ?").run(batchMsg.id);
    fx.app.im.db.prepare("UPDATE messages_fts_meta SET value = 'v1' WHERE key = 'tokenizer_version'").run();
    ensureMessageFtsIndex(fx.app.im.db);
    expect(await search('Extract')).toHaveLength(1);

    // #15: Reply reference, forward link preview, and readHistoryItems all carry readable batch annotation summaries.
    expect(reply.json().reply_to.content).toContain('retry-policy.ts');
    expect(reply.json().reply_to.content).toContain('Extract MAX_RETRY_EXPONENT constant');
    expect(preview.json().items[0].content_excerpt).toContain('retry-policy.ts');
    expect(preview.json().items[0].content_excerpt).toContain('Extract MAX_RETRY_EXPONENT constant');

    const history = readHistoryItems(fx.app.im.db, 'grp-batch', [batchMsg.id, reply.json().id], true);
    expect(history[0]?.message?.text).toContain('retry-policy.ts');
    expect(history[0]?.message?.text).toContain('Extract MAX_RETRY_EXPONENT constant');
    expect(history[1]?.message?.text).toBe('Acknowledged');

    // Server UTF-16 <= 1200 contract for reply_quoted_text remains enforced cleanly.
    const sendQuote = (text: string) =>
      post({ content: 'reply', reply_to_message_id: hostId, reply_quoted_text: text });
    expect((await sendQuote('字'.repeat(1198) + '😀')).statusCode).toBe(201);
    expect((await sendQuote('字'.repeat(1199) + '😀')).statusCode).toBe(422);
  } finally {
    await fx.cleanup();
  }
});
