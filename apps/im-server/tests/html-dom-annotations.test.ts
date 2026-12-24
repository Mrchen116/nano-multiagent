import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractAnnotationSearchText } from '../src/annotation-text.js';
import { createServer } from '../src/server.js';
import { registerActiveUser } from './helpers/team-fixture.js';

async function createAnnotationFixture() {
  const directory = mkdtempSync(join(tmpdir(), 'im-html-dom-ann-'));
  const app = await createServer({
    dbPath: join(directory, 'im.db'),
    publicUrl: 'http://localhost',
    jwtSecret: 'isolated-html-dom-secret',
  });
  const alice = await registerActiveUser(app.im.identity, 'alice', 'password-123', 'Alice');
  const bob = await registerActiveUser(app.im.identity, 'bob', 'password-123', 'Bob');
  const now = new Date().toISOString();
  app.im.db
    .prepare("INSERT INTO conversations(id,title,type,space_id,created_at) VALUES('grp-1','HTML Review','group',?,?)")
    .run('company:default', now);
  app.im.db.prepare('INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,?)').run('grp-1', alice.user.id);
  app.im.db.prepare('INSERT INTO conversation_participants(conversation_id,user_id) VALUES(?,?)').run('grp-1', bob.user.id);
  const uploadFile = async (name: string, mime: string, content: string) => {
    const res = await app.inject({
      method: 'POST',
      url: `/im/v1/uploads?conversation_id=grp-1&file_name=${encodeURIComponent(name)}`,
      headers: { authorization: `Bearer ${alice.access_token}`, 'content-type': mime },
      payload: Buffer.from(content, 'utf8'),
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as { url: string; file_name: string; content_type: string };
  };
  const htmlAtt = await uploadFile('prototype.html', 'text/html', '<html><body><div class="bubble">Hi</div></body></html>');
  const mdAtt = await uploadFile('design.md', 'text/markdown', '# Notes\nFirst latency budget and second latency budget.\n');
  const pdfAtt = await uploadFile('spec.pdf', 'application/pdf', '%PDF-1.4\n%%EOF\n');

  const hostRes = await app.inject({
    method: 'POST',
    url: '/im/v1/conversations/grp-1/messages',
    headers: { authorization: `Bearer ${alice.access_token}` },
    payload: {
      sender: { type: 'user', id: alice.user.id },
      content: 'Uploading HTML prototype and spec',
      attachments: [htmlAtt, mdAtt, pdfAtt],
    },
  });
  expect(hostRes.statusCode).toBe(201);
  return {
    app,
    alice,
    bob,
    htmlUrl: htmlAtt.url,
    mdUrl: mdAtt.url,
    pdfUrl: pdfAtt.url,
    hostMessageId: hostRes.json().id as string,
    aliceHeaders: { authorization: `Bearer ${alice.access_token}` },
    bobHeaders: { authorization: `Bearer ${bob.access_token}` },
    cleanup: async () => {
      await app.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

describe('html-dom anchors, W3C context fields, and legacy compatibility', () => {
  it('accepts valid html-dom element/text anchors, md-section/pdf-page context fields, and preserves boundary spaces', async () => {
    const fx = await createAnnotationFixture();
    try {
      const domRes = await fx.app.inject({
        method: 'POST',
        url: '/im/v1/conversations/grp-1/messages',
        headers: fx.bobHeaders,
        payload: {
          sender: { type: 'user', id: fx.bob.user.id },
          content: '没必要高亮。',
          thread_root_message_id: fx.hostMessageId,
          attachment_annotation: {
            attachment_message_id: fx.hostMessageId,
            attachment_url: fx.htmlUrl,
            anchor: {
              kind: 'html-dom',
              target_kind: 'element',
              css_selector: '#pane-main > .scroller > .bubble:nth-of-type(2)',
              quote: '本周上线清单（含 iOS 回归）已整理完毕',
              prefix: ' 禅 09:40 ',
              suffix: ' 请核对 ',
              text_start: 120,
              text_end: 141,
              label: 'div.bubble 本周上线清单',
              headings: ['主会话 · 短/长未读对比', '本周上线清单'],
              region: '原话题首条消息',
            },
          },
        },
      });
      expect(domRes.statusCode).toBe(201);
      const domAnchor = domRes.json().attachment_annotation.anchor;
      expect(domAnchor.kind).toBe('html-dom');
      expect(domAnchor.target_kind).toBe('element');
      expect(domAnchor.prefix).toBe(' 禅 09:40 ');
      expect(domAnchor.suffix).toBe(' 请核对 ');
      expect(domAnchor.text_start).toBe(120);
      expect(domAnchor.text_end).toBe(141);
      expect(domAnchor.headings).toEqual(['主会话 · 短/长未读对比', '本周上线清单']);
      expect(domAnchor.region).toBe('原话题首条消息');

      const batchRes = await fx.app.inject({
        method: 'POST',
        url: '/im/v1/conversations/grp-1/messages',
        headers: fx.bobHeaders,
        payload: {
          sender: { type: 'user', id: fx.bob.user.id },
          content: '',
          thread_root_message_id: fx.hostMessageId,
          attachment_annotations: [
            {
              attachment_message_id: fx.hostMessageId,
              attachment_url: fx.mdUrl,
              comment: 'Use second occurrence',
              anchor: {
                kind: 'md-section',
                heading_id: 'notes',
                heading_title: 'Notes',
                quote: 'latency budget\nline two',
                prefix: 'second ',
                suffix: ' target',
                text_start: 88,
                text_end: 111,
              },
            },
            {
              attachment_message_id: fx.hostMessageId,
              attachment_url: fx.pdfUrl,
              comment: 'Check PDF wording',
              anchor: {
                kind: 'pdf-page',
                page: 2,
                quote: 'opaque origin',
                prefix: 'in an ',
                suffix: ' sandbox',
                text_start: 40,
                text_end: 53,
              },
            },
            {
              attachment_message_id: fx.hostMessageId,
              attachment_url: fx.htmlUrl,
              comment: 'Legacy region remains readable',
              anchor: {
                kind: 'html-region',
                x: 206,
                y: 248,
                w: 425,
                h: 226,
                viewport_width: 831,
                viewport_height: 631,
                quote: 'legacy quote',
              },
            },
          ],
        },
      });
      expect(batchRes.statusCode).toBe(201);
      const items = batchRes.json().attachment_annotations;
      expect(items[0].anchor.quote).toBe('latency budget\nline two');
      expect(items[0].anchor.prefix).toBe('second ');
      expect(items[1].anchor.suffix).toBe(' sandbox');
      expect(items[2].anchor.kind).toBe('html-region');
    } finally {
      await fx.cleanup();
    }
  });

  it('rejects malformed html-dom anchors and unpaired or reversed text offsets', async () => {
    const fx = await createAnnotationFixture();
    try {
      const invalidCases = [
        // Missing both css_selector and quote
        { kind: 'html-dom', target_kind: 'element', label: 'orphan' },
        // css_selector over 600 chars
        { kind: 'html-dom', target_kind: 'element', css_selector: 'a'.repeat(601) },
        // Unpaired text_start without text_end
        { kind: 'html-dom', target_kind: 'text', quote: 'abc', text_start: 10 },
        // Reversed text_end < text_start
        { kind: 'md-section', heading_id: 's1', heading_title: 'S1', quote: 'abc', text_start: 20, text_end: 10 },
        // Unpaired text_end on pdf-page
        { kind: 'pdf-page', page: 1, quote: 'abc', text_end: 12 },
        // Too many html-dom headings (>3)
        { kind: 'html-dom', target_kind: 'element', css_selector: '#x', headings: ['a', 'b', 'c', 'd'] },
        // Overlong html-dom region (>80)
        { kind: 'html-dom', target_kind: 'element', css_selector: '#x', region: 'r'.repeat(81) },
      ];
      for (const anchor of invalidCases) {
        const res = await fx.app.inject({
          method: 'POST',
          url: '/im/v1/conversations/grp-1/messages',
          headers: fx.bobHeaders,
          payload: {
            sender: { type: 'user', id: fx.bob.user.id },
            content: 'bad anchor',
            thread_root_message_id: fx.hostMessageId,
            attachment_annotation: {
              attachment_message_id: fx.hostMessageId,
              attachment_url: '/im/v1/conversations/grp-1/attachments/att_html',
              anchor,
            },
          },
        });
        expect(res.statusCode).toBe(422);
      }
    } finally {
      await fx.cleanup();
    }
  });

  it('extracts html-dom label fallback for full-text search when quote is absent', () => {
    const text = extractAnnotationSearchText({
      attachment_message_id: 'm1',
      attachment_url: '/im/v1/conversations/c1/attachments/a1',
      file_name: 'chart.html',
      anchor: {
        kind: 'html-dom',
        target_kind: 'element',
        css_selector: 'svg#revenue-chart',
        label: 'svg#revenue-chart',
      },
    });
    expect(text).toContain('re: chart.html');
    expect(text).toContain('svg#revenue-chart');
  });
});
