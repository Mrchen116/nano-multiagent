import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { fixture } from './control-fixture.js';
import { Messaging, registerMessagingRoutes } from '../src/messaging.js';
import { Work } from '../src/work.js';

describe('Attachment annotation Agent addressing, Thread follow reactivation, and read_messages', () => {
  it('auto-addresses host author Agent, reactivates follow after unfollow, and respects owner_only scope', async () => {
    const { ctx, db } = fixture();
    ctx.gateway.broadcast = () => {};
    ctx.messaging = new Messaging(ctx);
    const app = Fastify();
    registerMessagingRoutes(app, ctx);

    // Add a second human (u2), a team-scoped agent (b), and an owner_only agent (c owned by u1).
    db.prepare("INSERT OR IGNORE INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('u2','user2','User 2','o2',datetime('now'),'active')").run();
    db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('b1','agent:b','Bee','o1',datetime('now'),'active')").run();
    db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,tool_allowlist_json,workspace_root,work_mode,collaboration_scope,created_at,updated_at) VALUES('b','o1','n','Bee','[]','/bee','single_thread','team',datetime('now'),datetime('now'))").run();
    db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('c1','agent:c','PrivateC','u1',datetime('now'),'active')").run();
    db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,tool_allowlist_json,workspace_root,work_mode,collaboration_scope,created_at,updated_at) VALUES('c','u1','n','PrivateC','[]','/c','single_thread','owner_only',datetime('now'),datetime('now'))").run();

    db.prepare("INSERT OR IGNORE INTO conversation_participants(conversation_id,user_id) VALUES('chat','u2')").run();
    db.prepare("INSERT OR IGNORE INTO conversation_participants(conversation_id,user_id) VALUES('chat','b1')").run();
    db.prepare("INSERT OR IGNORE INTO conversation_participants(conversation_id,user_id) VALUES('chat','c1')").run();

    try {
      const attUrl = '/im/v1/conversations/chat/resources/res-agent-code';
      // 1. Agent `b` posts a root message with an attachment
      const rootByB = ctx.messaging.insertMessage(
        'chat',
        'b1',
        'agent',
        'Here is my implementation patch.',
        [{ url: attUrl, file_name: 'patch.ts', content_type: 'text/typescript' }],
      );
      // Agent `b` explicitly unfollowed its own root thread earlier
      db.prepare("INSERT OR REPLACE INTO thread_follows(conversation_id,root_message_id,user_id,following,followed_at) VALUES('chat',?,'b1',0,datetime('now'))").run(rootByB.id);

      // User u2 annotates agent b's attachment (no explicit @mention!)
      const annRes = await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/chat/messages',
        headers: { 'idempotency-key': 'ann-wake-b', 'x-user': 'u2' },
        payload: {
          sender: { type: 'user', id: 'u2' },
          content: 'Please guard null input on line 4',
          thread_root_message_id: rootByB.id,
          attachment_annotation: {
            attachment_message_id: rootByB.id,
            attachment_url: attUrl,
            anchor: { kind: 'lines', start: 4, end: 4, quote: 'return x.length;' },
          },
        },
      });
      expect(annRes.statusCode, annRes.body).toBe(201);
      const annMsg = annRes.json();

      // Agent `b` MUST be reactivated as following=1 AND receive a relay task with addressed_to_agent=true
      const followB = db.prepare('SELECT following FROM thread_follows WHERE conversation_id=? AND root_message_id=? AND user_id=?').get('chat', rootByB.id, 'b1') as { following: number };
      expect(followB.following).toBe(1);
      const relayB = db.prepare("SELECT payload_json FROM relay_tasks WHERE message_id=? AND payload_json LIKE '%\"agent_id\":\"b\"%'").get(annMsg.id) as { payload_json: string } | undefined;
      expect(relayB).toBeTruthy();
      const payloadB = JSON.parse(relayB!.payload_json);
      expect(payloadB.metadata.addressed_to_agent).toBe(true);
      expect(payloadB.message.attachment_annotation?.file_name).toBe('patch.ts');

      // 2. Owner-only agent `c` posts an attachment in a multi-human group; non-owner u2 annotates it -> c must NOT be woken
      const attUrlC = '/im/v1/conversations/chat/resources/res-c-file';
      const rootByC = ctx.messaging.insertMessage(
        'chat',
        'c1',
        'agent',
        'Private agent draft',
        [{ url: attUrlC, file_name: 'draft.md', content_type: 'text/markdown' }],
      );
      const annC = await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/chat/messages',
        headers: { 'idempotency-key': 'ann-owner-only-c', 'x-user': 'u2' },
        payload: {
          sender: { type: 'user', id: 'u2' },
          content: 'Non-owner annotation',
          thread_root_message_id: rootByC.id,
          attachment_annotation: {
            attachment_message_id: rootByC.id,
            attachment_url: attUrlC,
            anchor: { kind: 'md-section', heading_id: 'intro', heading_title: 'Intro' },
          },
        },
      });
      expect(annC.statusCode, annC.body).toBe(201);
      const relayC = db.prepare("SELECT payload_json FROM relay_tasks WHERE message_id=? AND payload_json LIKE '%\"agent_id\":\"c\"%'").get(annC.json().id);
      expect(relayC).toBeUndefined();

      // 3. Work read_messages projects both reply_to.is_excerpt and attachment_annotation
      const quotedReply = await app.inject({
        method: 'POST',
        url: '/im/v1/conversations/chat/messages',
        headers: { 'idempotency-key': 'thread-excerpt-quote', 'x-user': 'u2' },
        payload: {
          sender: { type: 'user', id: 'u2' },
          content: 'Confirmed null check needed',
          thread_root_message_id: rootByB.id,
          reply_to_message_id: annMsg.id,
          reply_quoted_text: 'guard null input',
        },
      });
      expect(quotedReply.statusCode, quotedReply.body).toBe(201);

      const work = new Work(ctx);
      const page = work.query({ node_id: 'n' }, { agent_id: 'b', action: 'read', target: `chat:${rootByB.id}`, limit: 20 });
      const readAnn = (page.messages as any[]).find((m: any) => m.message_id === annMsg.id);
      expect(readAnn?.attachment_annotation?.file_name).toBe('patch.ts');
      expect(readAnn?.attachment_annotation?.anchor).toMatchObject({ kind: 'lines', start: 4, end: 4 });

      const batch = {
        method: 'POST' as const,
        url: '/im/v1/conversations/chat/messages',
        headers: { 'idempotency-key': 'review-batch', 'x-user': 'u2' },
        payload: {
          sender: { type: 'user', id: 'u2' },
          content: '',
          thread_root_message_id: rootByB.id,
          attachment_annotations: ['first', 'second'].map((comment, index) => ({
            comment, attachment_message_id: rootByB.id, attachment_url: attUrl,
            anchor: { kind: 'lines', start: index + 1, end: index + 1 },
          })),
        },
      };
      const submitted = await app.inject(batch);
      expect(submitted.statusCode).toBe(201);
      const review = submitted.json();
      expect((await app.inject(batch)).json().id).toBe(review.id);
      expect(db.prepare('SELECT COUNT(*) AS n FROM relay_tasks WHERE message_id=?').get(review.id)).toMatchObject({ n: 1 });
      for (const filter of [{}, { message_id: review.id }]) {
        const result = work.query({ node_id: 'n' }, { agent_id: 'b', action: 'read', target: `chat:${rootByB.id}`, ...filter });
        const matches = result.messages.filter((m: any) => m.message_id === review.id);
        expect(matches).toMatchObject([{ attachment_annotations: review.attachment_annotations, content: [], complete_message: true }]);
      }

      const readQuoted = (page.messages as any[]).find((m: any) => m.message_id === quotedReply.json().id);
      expect(readQuoted?.reply_to?.text).toBe('guard null input');
      expect(readQuoted?.reply_to?.is_excerpt).toBe(true);
    } finally {
      await app.close();
    }
  });
});
