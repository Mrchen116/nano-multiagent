import { registerActiveUser } from './helpers/team-fixture.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createServer } from '../src/server.js';

async function createChatFixture() {
  const directory = mkdtempSync(join(tmpdir(), 'im-quote-ann-'));
  const app = await createServer({
    dbPath: join(directory, 'im.db'),
    publicUrl: 'http://localhost',
    jwtSecret: 'isolated-quote-ann-secret',
  });
  const alice = await registerActiveUser(app.im.identity, 'alice', 'password-123', 'Alice');
  const bob = await registerActiveUser(app.im.identity, 'bob', 'password-123', 'Bob');
  const now = new Date().toISOString();
  app.im.db.prepare("INSERT INTO conversations(id,title,type,space_id,created_at) VALUES('grp-1','Product Review','group',?,?)").run('company:default', now);
  app.im.db.prepare('INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,?)').run('grp-1', alice.user.id);
  app.im.db.prepare('INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,?)').run('grp-1', bob.user.id);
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

describe('Partial text quotes & attachment anchored annotations', () => {
  it('persists reply_quoted_text, enforces idempotency conflicts, and preserves excerpt across fork', async () => {
    const fx = await createChatFixture();
    try {
      const rootRes = await fx.app.inject({
        method: 'POST',
        url: '/im/v1/conversations/grp-1/messages',
        headers: fx.aliceHeaders,
        payload: {
          sender: { type: 'user', id: fx.alice.user.id },
          content: 'First paragraph about launch timeline.\n\nSecond paragraph about latency budget.',
        },
      });
      expect(rootRes.statusCode).toBe(201);
      const rootId = rootRes.json().id as string;

      // Reject reply_quoted_text without reply_to_message_id
      const orphanQuote = await fx.app.inject({
        method: 'POST',
        url: '/im/v1/conversations/grp-1/messages',
        headers: fx.bobHeaders,
        payload: {
          sender: { type: 'user', id: fx.bob.user.id },
          content: 'Question',
          reply_quoted_text: 'latency budget',
        },
      });
      expect(orphanQuote.statusCode).toBe(422);

      // Valid partial quote reply with Idempotency-Key
      const replyRes = await fx.app.inject({
        method: 'POST',
        url: '/im/v1/conversations/grp-1/messages',
        headers: { ...fx.bobHeaders, 'idempotency-key': 'quote-idem-1' },
        payload: {
          sender: { type: 'user', id: fx.bob.user.id },
          content: 'What is our p95 target?',
          reply_to_message_id: rootId,
          reply_quoted_text: 'Second paragraph about latency budget.',
        },
      });
      expect(replyRes.statusCode).toBe(201);
      const reply = replyRes.json();
      expect(reply.reply_to.message_id).toBe(rootId);
      expect(reply.reply_to.quoted_text).toBe('Second paragraph about latency budget.');

      // Reusing same Idempotency-Key with different quoted excerpt conflicts with 409
      const conflictRes = await fx.app.inject({
        method: 'POST',
        url: '/im/v1/conversations/grp-1/messages',
        headers: { ...fx.bobHeaders, 'idempotency-key': 'quote-idem-1' },
        payload: {
          sender: { type: 'user', id: fx.bob.user.id },
          content: 'What is our p95 target?',
          reply_to_message_id: rootId,
          reply_quoted_text: 'First paragraph about launch timeline.',
        },
      });
      expect(conflictRes.statusCode).toBe(409);

      // History summary projection preserves quoted_text
      const histRes = await fx.app.inject({
        method: 'GET',
        url: '/im/v1/conversations/grp-1/messages?view=summary',
        headers: fx.aliceHeaders,
      });
      expect(histRes.statusCode).toBe(200);
      const projected = histRes.json().items.find((i: any) => i.message?.id === reply.id)?.message;
      expect(projected?.reply_to?.quoted_text).toBe('Second paragraph about latency budget.');

      // Reject interaction_reply combined with orphan reply_quoted_text or attachment_annotation
      const badInteractionQuote = await fx.app.inject({
        method: 'POST',
        url: '/im/v1/conversations/grp-1/messages',
        headers: fx.bobHeaders,
        payload: {
          sender: { type: 'user', id: fx.bob.user.id },
          content: 'Card action',
          reply_quoted_text: 'Should be rejected',
          interaction_reply: { source_message_id: rootId, action_id: 'submit', fields: [] },
        },
      });
      expect(badInteractionQuote.statusCode).toBe(422);

      const badInteractionAnn = await fx.app.inject({
        method: 'POST',
        url: '/im/v1/conversations/grp-1/messages',
        headers: fx.bobHeaders,
        payload: {
          sender: { type: 'user', id: fx.bob.user.id },
          content: 'Card action',
          interaction_reply: { source_message_id: rootId, action_id: 'submit', fields: [] },
          attachment_annotation: {
            attachment_message_id: rootId,
            attachment_url: '/im/v1/conversations/grp-1/attachments/a1',
          },
        },
      });
      expect(badInteractionAnn.statusCode).toBe(422);

      // Copy-on-fork history SQL preserves reply_to_json.quoted_text verbatim
      const forkedId = 'grp-1-forked';
      fx.app.im.db.prepare("INSERT INTO conversations(id,title,type,space_id,created_at) VALUES(?,'Forked','group',?,?)").run(forkedId, 'company:default', new Date().toISOString());
      fx.app.im.db.prepare('INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,?)').run(forkedId, fx.alice.user.id);
      const origRow = fx.app.im.db.prepare('SELECT reply_to_json FROM messages WHERE id=?').get(reply.id) as { reply_to_json: string };
      expect(JSON.parse(origRow.reply_to_json).quoted_text).toBe('Second paragraph about latency budget.');
      fx.app.im.db.prepare(
        "INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,reply_to_json,delivery_status,created_at) VALUES('fork-copy',?,?, 'user', ?, ?, 'sent', ?)",
      ).run(forkedId, fx.bob.user.id, 'Copied reply', origRow.reply_to_json, new Date().toISOString());
      const forkedHist = await fx.app.inject({
        method: 'GET',
        url: `/im/v1/conversations/${forkedId}/messages?view=summary`,
        headers: fx.aliceHeaders,
      });
      expect(forkedHist.statusCode).toBe(200);
      expect(forkedHist.json().items[0]?.message?.reply_to?.quoted_text).toBe('Second paragraph about latency budget.');

      // External shadow conversations reject attachment annotations with 422
      fx.app.im.db.prepare(
        "INSERT INTO conversations(id,title,type,space_id,external_source,created_at) VALUES('ext-1','Feishu Mirror','group',?,'feishu',?)",
      ).run('company:default', new Date().toISOString());
      fx.app.im.db.prepare('INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,?)').run('ext-1', fx.alice.user.id);
      const extHost = fx.app.im.messaging.insertMessage('ext-1', fx.alice.user.id, 'user', 'Shadow msg');
      const extReject = await fx.app.inject({
        method: 'POST',
        url: '/im/v1/conversations/ext-1/messages',
        headers: fx.aliceHeaders,
        payload: {
          sender: { type: 'user', id: fx.alice.user.id },
          content: 'Annotate shadow',
          thread_root_message_id: extHost.id,
          attachment_annotation: {
            attachment_message_id: extHost.id,
            attachment_url: '/im/v1/conversations/ext-1/attachments/any',
          },
        },
      });
      expect(extReject.statusCode).toBe(422);
    } finally {
      await fx.cleanup();
    }
  });

  it('validates all 7 closed attachment anchor kinds, reuses host message thread, and filters annotations per attachment', async () => {
    const fx = await createChatFixture();
    try {
      const uploadFile = async (name: string, mime: string, content: string) => {
        const res = await fx.app.inject({
          method: 'POST',
          url: `/im/v1/uploads?conversation_id=grp-1&file_name=${encodeURIComponent(name)}`,
          headers: { ...fx.aliceHeaders, 'content-type': mime },
          payload: Buffer.from(content, 'utf8'),
        });
        expect(res.statusCode, res.body).toBe(201);
        return res.json() as { url: string; file_name: string; content_type: string };
      };

      const codeAtt = await uploadFile('layout.ts', 'text/typescript', 'export const a = 1;\nexport const b = 2;\n');
      const mdAtt = await uploadFile('plan.md', 'text/markdown', '# Overview\nDetails here\n');
      const csvAtt = await uploadFile('metrics.csv', 'text/csv', 'Region,Val\nAPAC,10\nEMEA,20\n');
      const htmlAtt = await uploadFile('demo.html', 'text/html', '<html><body><h1>Hi</h1></body></html>');

      // Send main message carrying multiple attachments
      const hostRes = await fx.app.inject({
        method: 'POST',
        url: '/im/v1/conversations/grp-1/messages',
        headers: fx.aliceHeaders,
        payload: {
          sender: { type: 'user', id: fx.alice.user.id },
          content: 'Please review these files',
          attachments: [codeAtt, mdAtt, csvAtt, htmlAtt],
        },
      });
      expect(hostRes.statusCode).toBe(201);
      const hostId = hostRes.json().id as string;

      // 1. Code lines annotation implicitly creates Thread on hostId
      const codeAnn = await fx.app.inject({
        method: 'POST',
        url: '/im/v1/conversations/grp-1/messages',
        headers: fx.bobHeaders,
        payload: {
          sender: { type: 'user', id: fx.bob.user.id },
          content: 'Rename variable b',
          thread_root_message_id: hostId,
          attachment_annotation: {
            attachment_message_id: hostId,
            attachment_url: codeAtt.url,
            anchor: { kind: 'lines', start: 1, end: 2, quote: 'export const b = 2;' },
          },
        },
      });
      expect(codeAnn.statusCode, codeAnn.body).toBe(201);
      expect(codeAnn.json().attachment_annotation).toMatchObject({
        attachment_message_id: hostId,
        attachment_url: codeAtt.url,
        file_name: 'layout.ts',
        anchor: { kind: 'lines', start: 1, end: 2, quote: 'export const b = 2;' },
      });

      // 2. Markdown section, CSV rows, HTML region (with quote), image region, PDF page & media timestamp anchors all validate cleanly
      for (const [att, anchor] of [
        [mdAtt, { kind: 'md-section', heading_id: 'overview', heading_title: 'Overview', quote: 'Details here' }],
        [csvAtt, { kind: 'csv-rows', start: 1, end: 2, quote: 'APAC,10' }],
        [htmlAtt, { kind: 'html-region', x: 12, y: 24, w: 120, h: 80, viewport_width: 480, viewport_height: 600, quote: 'Activation D0 >= 35%' }],
        [htmlAtt, { kind: 'image-region', x: 0.25, y: 0.4, w: 0.3, h: 0.2, quote: 'Hero banner' }],
        [htmlAtt, { kind: 'image-region', x: 0.5, y: 0.5, w: 0, h: 0 }],
        [codeAtt, { kind: 'pdf-page', page: 2, quote: 'Appendix formula' }],
        [codeAtt, { kind: 'media-timestamp', time_sec: 83.4567 }],
      ] as const) {
        const res = await fx.app.inject({
          method: 'POST',
          url: '/im/v1/conversations/grp-1/messages',
          headers: fx.bobHeaders,
          payload: {
            sender: { type: 'user', id: fx.bob.user.id },
            content: `Note for ${anchor.kind}`,
            thread_root_message_id: hostId,
            attachment_annotation: { attachment_message_id: hostId, attachment_url: att.url, anchor },
          },
        });
        expect(res.statusCode, res.body).toBe(201);
        if (anchor.kind === 'media-timestamp') {
          expect(res.json().attachment_annotation.anchor.time_sec).toBe(83.457);
        }
        if (anchor.kind === 'html-region') {
          expect(res.json().attachment_annotation.anchor.quote).toBe('Activation D0 >= 35%');
        }
        if (anchor.kind === 'pdf-page') {
          expect(res.json().attachment_annotation.anchor).toEqual({ kind: 'pdf-page', page: 2, quote: 'Appendix formula' });
        }
      }

      // 3. Ordinary thread reply (not an annotation) must NOT appear in per-attachment annotations list
      const plainReply = await fx.app.inject({
        method: 'POST',
        url: '/im/v1/conversations/grp-1/messages',
        headers: fx.aliceHeaders,
        payload: {
          sender: { type: 'user', id: fx.alice.user.id },
          content: 'General thread chatter',
          thread_root_message_id: hostId,
        },
      });
      expect(plainReply.statusCode).toBe(201);

      // 4. Reject invalid anchors (reversed/huge range, out-of-bounds image/PDF) and spoofed attachment URL
      for (const badAnchor of [
        { kind: 'lines', start: 5, end: 2 },
        { kind: 'lines', start: 1, end: 5_000_000 },
        { kind: 'image-region', x: 1.5, y: 0.2, w: 0.1, h: 0.1 },
        { kind: 'pdf-page', page: 0 },
      ] as const) {
        const res = await fx.app.inject({
          method: 'POST',
          url: '/im/v1/conversations/grp-1/messages',
          headers: fx.bobHeaders,
          payload: {
            sender: { type: 'user', id: fx.bob.user.id },
            content: 'Invalid anchor',
            thread_root_message_id: hostId,
            attachment_annotation: { attachment_message_id: hostId, attachment_url: codeAtt.url, anchor: badAnchor },
          },
        });
        expect(res.statusCode).toBe(422);
      }

      const wrongAtt = await fx.app.inject({
        method: 'POST',
        url: '/im/v1/conversations/grp-1/messages',
        headers: fx.bobHeaders,
        payload: {
          sender: { type: 'user', id: fx.bob.user.id },
          content: 'Spoofed attachment',
          thread_root_message_id: hostId,
          attachment_annotation: {
            attachment_message_id: hostId,
            attachment_url: '/im/v1/conversations/grp-1/attachments/nonexistent',
          },
        },
      });
      expect(wrongAtt.statusCode).toBe(422);

      // 5. Filtered GET endpoint returns ONLY annotations for codeAtt (3 items), never mdAtt or general chatter
      const listRes = await fx.app.inject({
        method: 'GET',
        url: `/im/v1/conversations/grp-1/messages/${hostId}/attachment-annotations?attachment_url=${encodeURIComponent(codeAtt.url)}`,
        headers: fx.aliceHeaders,
      });
      expect(listRes.statusCode, listRes.body).toBe(200);
      expect(listRes.json().thread_root_message_id).toBe(hostId);
      expect(listRes.json().items).toHaveLength(3);
      expect(listRes.json().items.map((m: any) => m.content)).toEqual([
        'Rename variable b',
        'Note for pdf-page',
        'Note for media-timestamp',
      ]);

      // 6. Attachment inside a thread reply reuses the same host thread (never creates a nested thread)
      const threadReplyWithFile = await fx.app.inject({
        method: 'POST',
        url: '/im/v1/conversations/grp-1/messages',
        headers: fx.aliceHeaders,
        payload: {
          sender: { type: 'user', id: fx.alice.user.id },
          content: 'Updated patch inside thread',
          thread_root_message_id: hostId,
          attachments: [codeAtt],
        },
      });
      expect(threadReplyWithFile.statusCode).toBe(201);
      const replyMsgId = threadReplyWithFile.json().id as string;

      const replyFileAnn = await fx.app.inject({
        method: 'POST',
        url: '/im/v1/conversations/grp-1/messages',
        headers: fx.bobHeaders,
        payload: {
          sender: { type: 'user', id: fx.bob.user.id },
          content: 'Looks good on line 1',
          thread_root_message_id: hostId,
          attachment_annotation: {
            attachment_message_id: replyMsgId,
            attachment_url: codeAtt.url,
            anchor: { kind: 'lines', start: 1, end: 1 },
          },
        },
      });
      expect(replyFileAnn.statusCode, replyFileAnn.body).toBe(201);
      expect(replyFileAnn.json().thread_root_message_id).toBe(hostId);

      // Thread endpoint returns attachment_annotation on replies cleanly
      const threadRes = await fx.app.inject({
        method: 'GET',
        url: `/im/v1/conversations/grp-1/threads/${hostId}`,
        headers: fx.aliceHeaders,
      });
      expect(threadRes.statusCode).toBe(200);
      const annotatedReplies = threadRes.json().items.filter((i: any) => i.message.attachment_annotation);
      expect(annotatedReplies).toHaveLength(9);
    } finally {
      await fx.cleanup();
    }
  });
});
