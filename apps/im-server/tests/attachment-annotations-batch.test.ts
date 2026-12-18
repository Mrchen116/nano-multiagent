import { registerActiveUser } from './helpers/team-fixture.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createServer } from '../src/server.js';
import { threadRelayMetadata } from '../src/threads.js';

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
  app.im.db.prepare("INSERT INTO conversations(id,title,type,space_id,created_at) VALUES('grp-batch','Batch Review','group',?,?)").run('company:default', now);
  app.im.db.prepare('INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,?)').run('grp-batch', alice.user.id);
  app.im.db.prepare('INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,?)').run('grp-batch', bob.user.id);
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

describe('Batched multi-annotation messages', () => {
  it('persists one atomic message carrying multiple attachment_annotations and exposes it via thread & filtered list', async () => {
    const fx = await createBatchFixture();
    try {
      const uploadRes = await fx.app.inject({
        method: 'POST',
        url: `/im/v1/uploads?conversation_id=grp-batch&file_name=${encodeURIComponent('retry-policy.ts')}`,
        headers: { ...fx.aliceHeaders, 'content-type': 'text/typescript' },
        payload: Buffer.from('export function backoff(attempt: number) {\n  const baseMs = 250;\n  const capped = Math.min(attempt, 6);\n  return baseMs * 2 ** capped;\n}\n', 'utf8'),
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

      // Reject mutually exclusive single + batch fields
      const bothRes = await fx.app.inject({
        method: 'POST',
        url: '/im/v1/conversations/grp-batch/messages',
        headers: fx.bobHeaders,
        payload: {
          sender: { type: 'user', id: fx.bob.user.id },
          content: 'Conflict',
          thread_root_message_id: hostId,
          attachment_annotation: {
            attachment_message_id: hostId,
            attachment_url: codeAtt.url,
            anchor: { kind: 'lines', start: 1, end: 1 },
          },
          attachment_annotations: [
            {
              attachment_message_id: hostId,
              attachment_url: codeAtt.url,
              anchor: { kind: 'lines', start: 2, end: 2 },
              comment: 'Second note',
            },
          ],
        },
      });
      expect(bothRes.statusCode).toBe(422);

      // Reject empty attachment_annotations array
      const emptyBatchRes = await fx.app.inject({
        method: 'POST',
        url: '/im/v1/conversations/grp-batch/messages',
        headers: fx.bobHeaders,
        payload: {
          sender: { type: 'user', id: fx.bob.user.id },
          content: '',
          thread_root_message_id: hostId,
          attachment_annotations: [],
        },
      });
      expect(emptyBatchRes.statusCode).toBe(422);

      // Valid batched review submission with empty top-level content → 1 atomic message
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
              comment: 'Extract MAX_RETRY_EXPONENT constant',
            },
            {
              attachment_message_id: hostId,
              attachment_url: codeAtt.url,
              anchor: { kind: 'lines', start: 2, end: 2, quote: 'const baseMs = 250;' },
              comment: 'Make baseMs injectable for unit tests',
            },
          ],
        },
      });
      expect(batchRes.statusCode, batchRes.body).toBe(201);
      const batchMsg = batchRes.json();
      expect(batchMsg.thread_root_message_id).toBe(hostId);
      expect(batchMsg.attachment_annotation).toBeUndefined();
      expect(batchMsg.attachment_annotations).toHaveLength(2);
      expect(batchMsg.attachment_annotations[0].file_name).toBe('retry-policy.ts');
      expect(batchMsg.attachment_annotations[0].comment).toBe('Extract MAX_RETRY_EXPONENT constant');
      expect(batchMsg.attachment_annotations[1].comment).toBe('Make baseMs injectable for unit tests');

      // Filtered GET endpoint returns the batched message for codeAtt
      const listRes = await fx.app.inject({
        method: 'GET',
        url: `/im/v1/conversations/grp-batch/messages/${hostId}/attachment-annotations?attachment_url=${encodeURIComponent(codeAtt.url)}`,
        headers: fx.aliceHeaders,
      });
      expect(listRes.statusCode).toBe(200);
      expect(listRes.json().items).toHaveLength(1);
      expect(listRes.json().items[0].attachment_annotations).toHaveLength(2);

      // Thread summary preview falls back to first batch comment when content is empty
      const mainRes = await fx.app.inject({
        method: 'GET',
        url: '/im/v1/conversations/grp-batch/messages',
        headers: fx.aliceHeaders,
      });
      expect(mainRes.statusCode).toBe(200);
      const hostItem = mainRes.json().items.find((i: any) => i.type === 'message' && i.message.id === hostId);
      expect(hostItem.message.thread.reply_count).toBe(1);
      expect(hostItem.message.thread.recent_replies[0].preview).toContain('Extract MAX_RETRY_EXPONENT');

      // Subsequent thread reply sees non-empty summary excerpt of earlier batched review in threadRelayMetadata
      const followUpRes = await fx.app.inject({
        method: 'POST',
        url: '/im/v1/conversations/grp-batch/messages',
        headers: fx.aliceHeaders,
        payload: {
          sender: { type: 'user', id: fx.alice.user.id },
          content: 'Got it, will refactor both',
          thread_root_message_id: hostId,
        },
      });
      expect(followUpRes.statusCode).toBe(201);
      const relayMeta = threadRelayMetadata(fx.app.im.db, followUpRes.json().id) as {
        thread_earlier?: Array<{ id: string; excerpt: string }>;
      };
      expect(relayMeta.thread_earlier?.[0]?.excerpt).toContain('retry-policy.ts');
      expect(relayMeta.thread_earlier?.[0]?.excerpt).toContain('Extract MAX_RETRY_EXPONENT');
    } finally {
      await fx.cleanup();
    }
  });
});
