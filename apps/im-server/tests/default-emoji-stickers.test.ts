import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { DEFAULT_STICKER_PACK_ID } from '@nano/product-contracts';
import { fixture, connectFixtureGateway } from './control-fixture.js';
import { Messaging, registerMessagingRoutes } from '../src/messaging.js';
import { Work } from '../src/work.js';
import { PersonalAgents } from '../src/personal-agent.js';
import { registerMessageAttemptRoutes } from '../src/message-attempts.js';
import { readHistoryItems } from '../src/read-history.js';
import { threadRelayMetadata } from '../src/threads.js';
import { resolveMessagePreviews } from '../src/message-previews.js';

function setup() {
  const { ctx, db } = fixture();
  connectFixtureGateway({ ctx, db });
  (ctx.gateway as any).broadcast = () => {};
  (ctx.gateway as any).broadcastConversation = () => {};
  (ctx.gateway as any).notifyUsers = () => {};
  ctx.messaging = new Messaging(ctx);
  ctx.work = new Work(ctx);
  ctx.personal = new PersonalAgents(ctx);
  const app = Fastify();
  app.setErrorHandler((error: any, _req, reply) =>
    reply.code(error.statusCode ?? 500).send({ detail: error.detail ?? error.message }),
  );
  registerMessagingRoutes(app, ctx);
  registerMessageAttemptRoutes(app, ctx);
  return { app, ctx, db };
}

describe('IM default sticker messages', () => {
  it('allows human sticker sends, enforces human-only 403 / validation 422 / idempotency 409, and projects across history, search, threads, work, read-history, and previews', async () => {
    const { app, ctx, db } = setup();
    try {
      // Reuse fixture users u1, u2 (same owner o1) and agent a (a1)
      db.prepare("UPDATE users SET owner_id='o1' WHERE id='u2'").run();
      db.prepare("UPDATE agent_profiles SET collaboration_scope='team' WHERE agent_id='a'").run();

      const createConv = await app.inject({
        method: 'POST',
        url: '/im/v1/conversations',
        payload: {
          title: 'Emoji Team',
          type: 'group',
          participants: [
            { type: 'user', id: 'u1' },
            { type: 'user', id: 'u2' },
            { type: 'agent', id: 'a' },
          ],
        },
      });
      expect(createConv.statusCode, createConv.body).toBe(201);
      const convId = createConv.json().id as string;

      // 1. Human sends valid Crewden Buddies sticker
      const sendRes = await app.inject({
        method: 'POST',
        url: `/im/v1/conversations/${convId}/messages`,
        headers: { 'idempotency-key': 'sticker-idem-1' },
        payload: {
          sender: { type: 'user', id: 'u1' },
          content: '',
          sticker: { pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: 'slacking' },
        },
      });
      expect(sendRes.statusCode, sendRes.body).toBe(201);
      const stickerMsg = sendRes.json();
      expect(stickerMsg.sticker).toEqual({ pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: 'slacking' });
      expect(stickerMsg.content).toBe('');

      // 2. Same idempotency key with same sticker returns original message; different sticker returns 409
      const replaySame = await app.inject({
        method: 'POST',
        url: `/im/v1/conversations/${convId}/messages`,
        headers: { 'idempotency-key': 'sticker-idem-1' },
        payload: {
          sender: { type: 'user', id: 'u1' },
          content: '',
          sticker: { pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: 'slacking' },
        },
      });
      expect(replaySame.statusCode).toBe(201);
      expect(replaySame.json().id).toBe(stickerMsg.id);

      const replayConflict = await app.inject({
        method: 'POST',
        url: `/im/v1/conversations/${convId}/messages`,
        headers: { 'idempotency-key': 'sticker-idem-1' },
        payload: {
          sender: { type: 'user', id: 'u1' },
          content: '',
          sticker: { pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: 'got_it' },
        },
      });
      expect(replayConflict.statusCode).toBe(409);

      // 3. Invalid sticker ID -> 422; mixed text+sticker -> 422
      const badSticker = await app.inject({
        method: 'POST',
        url: `/im/v1/conversations/${convId}/messages`,
        payload: {
          sender: { type: 'user', id: 'u1' },
          content: '',
          sticker: { pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: 'nonexistent' },
        },
      });
      expect(badSticker.statusCode).toBe(422);

      const mixedSticker = await app.inject({
        method: 'POST',
        url: `/im/v1/conversations/${convId}/messages`,
        payload: {
          sender: { type: 'user', id: 'u1' },
          content: 'hello',
          sticker: { pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: 'got_it' },
        },
      });
      expect(mixedSticker.statusCode).toBe(422);

      // 4. Gateway / Agent principal attempting to send sticker -> 403
      await expect(
        ctx.messaging.sendMessage(
          {
            params: { conversation_id: convId },
            query: { agent_id: 'a' },
            headers: {},
            body: {
              sender: { type: 'agent', id: 'a' },
              content: '',
              sticker: { pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: 'got_it' },
            },
          } as any,
          { kind: 'gateway', node_id: 'n', owner_id: 'o1', node_epoch: 1 },
        ),
      ).rejects.toMatchObject({ statusCode: 403 });

      // 5. History view=summary retains sticker
      const summaryHistory = await app.inject({
        method: 'GET',
        url: `/im/v1/conversations/${convId}/messages?view=summary`,
      });
      expect(summaryHistory.statusCode).toBe(200);
      const historyMsg = summaryHistory.json().items.find((i: any) => i.type === 'message' && i.message.id === stickerMsg.id)?.message;
      expect(historyMsg.sticker).toEqual({ pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: 'slacking' });

      // 6. Conversation list carries last_message_sticker and readable fallback preview
      const convList = await app.inject({ method: 'GET', url: '/im/v1/conversations' });
      const listed = convList.json().items.find((c: any) => c.id === convId);
      expect(listed.last_message_sticker).toEqual({ pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: 'slacking' });
      expect(listed.last_message_preview).toBe('[贴纸: 摸鱼中]');

      // 7. Discarding a provisional Agent NO_REPLY bubble preserves the preceding sticker preview
      const provisional = ctx.messaging.insertMessage(convId, 'a1', 'agent', '', [], null, 'running');
      ctx.messaging.records.discard(provisional.id);
      const afterDiscard = (await app.inject({ method: 'GET', url: '/im/v1/conversations' })).json().items.find((c: any) => c.id === convId);
      expect(afterDiscard.last_message_preview).toBe('[贴纸: 摸鱼中]');
      expect(afterDiscard.last_message_sticker).toEqual({ pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: 'slacking' });

      // 8. FTS search and single-Han fallbackLiteral both match stickers with readable snippets
      const searchFts = await app.inject({ method: 'GET', url: `/im/v1/messages/search?q=${encodeURIComponent('摸鱼')}&kind=all` });
      expect(searchFts.statusCode).toBe(200);
      expect(searchFts.json().messages[0]).toMatchObject({
        message_id: stickerMsg.id,
        snippet: '[贴纸: 摸鱼中]',
      });

      const searchSingleHan = await app.inject({ method: 'GET', url: `/im/v1/messages/search?q=${encodeURIComponent('摸')}&kind=all` });
      expect(searchSingleHan.statusCode).toBe(200);
      expect(searchSingleHan.json().messages.some((m: any) => m.message_id === stickerMsg.id && m.snippet === '[贴纸: 摸鱼中]')).toBe(true);

      // 9. Reply quote and thread reply on sticker root preserve sticker & thread relay metadata
      const threadReply = await app.inject({
        method: 'POST',
        url: `/im/v1/conversations/${convId}/messages`,
        payload: {
          sender: { type: 'user', id: 'u1' },
          content: '',
          sticker: { pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: 'got_it' },
          reply_to_message_id: stickerMsg.id,
          thread_root_message_id: stickerMsg.id,
        },
      });
      expect(threadReply.statusCode, threadReply.body).toBe(201);
      expect(threadReply.json().reply_to.sticker).toEqual({ pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: 'slacking' });

      const rootAfterThread = ctx.messaging.message(stickerMsg.id);
      expect(rootAfterThread.thread?.latest_preview).toBe('[贴纸: 收到！]');
      expect(rootAfterThread.thread?.recent_replies?.[0]?.preview).toBe('[贴纸: 收到！]');

      const relayMeta = threadRelayMetadata(db, threadReply.json().id, 'a');
      expect(String(relayMeta.thread_root_excerpt)).toContain('摸鱼中');

      // 10. Desktop read-history projects readable sticker text without skipping
      const reconciled = readHistoryItems(db, convId, [stickerMsg.id], true);
      expect(reconciled[0]?.message?.text).toBe('[贴纸: 摸鱼中]');

      // 11. Message reference previews include sticker & readable excerpt
      const previews = resolveMessagePreviews(ctx, ctx.identity.user('u1')!, [{ conversation_id: convId, message_id: stickerMsg.id }], c => c);
      expect(previews.items[0]).toMatchObject({
        status: 'available',
        content_excerpt: '[贴纸: 摸鱼中]',
        sticker: { pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: 'slacking' },
      });

      // 12. Agent work.ts conversation.query returns pure sticker message as a single structured sticker part
      const queryResult = ctx.work.query({ node_id: 'n' }, {
        agent_id: 'a',
        action: 'read',
        target: convId,
      }) as any;
      const queriedSticker = queryResult.messages.find((m: any) => m.message_id === stickerMsg.id);
      expect(queriedSticker).toBeDefined();
      expect(queriedSticker.complete_message).toBe(true);
      expect(queriedSticker.total_parts).toBe(1);
      expect(queriedSticker.content).toEqual([
        expect.objectContaining({
          type: 'sticker',
          pack_id: DEFAULT_STICKER_PACK_ID,
          sticker_id: 'slacking',
          label: '摸鱼中 / Taking five',
        }),
      ]);
    } finally {
      await app.close();
    }
  });
});
