import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { fixture } from './control-fixture.js';
import { Messaging, registerMessagingRoutes } from '../src/messaging.js';
import { extractMessageReferences, sanitizeMessagePreviewLinks } from '../src/message-previews.js';

const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

function setup(publicUrl = 'https://im.nanoim.win') {
  const f = fixture();
  f.ctx.publicUrl = publicUrl;
  f.ctx.gateway.broadcast = () => {};
  const app = Fastify();
  apps.push(app);
  f.ctx.messaging = new Messaging(f.ctx);
  registerMessagingRoutes(app, f.ctx);
  f.db.exec("UPDATE users SET password_hash='registered',personal_space_enabled=1 WHERE username NOT LIKE 'agent:%'");
  f.db.prepare("UPDATE users SET display_name='Alice', avatar_version='v-alice' WHERE id='u1'").run();
  f.db.prepare("UPDATE users SET display_name='Bob', avatar_version='v-bob' WHERE id='u2'").run();
  f.db.prepare(
    "INSERT OR IGNORE INTO users(id,username,display_name,owner_id,password_hash,personal_space_enabled,membership_status,created_at) VALUES('u3','charlie','Charlie','o3','registered',1,'active','2026-01-01')",
  ).run();
  f.ctx.identity.authenticateRequest = ((req: { headers?: Record<string, unknown> }) => {
    const uid = typeof req.headers?.['x-user'] === 'string' ? req.headers['x-user'] : '';
    const user = uid ? f.ctx.identity.user(uid) : undefined;
    if (!user) {
      throw Object.assign(new Error('Unauthorized'), { statusCode: 401, detail: 'Unauthorized' });
    }
    return user;
  }) as typeof f.ctx.identity.authenticateRequest;
  const postPreviews = (user: string, references: Array<{ conversation_id: string; message_id: string }>) =>
    app.inject({
      method: 'POST',
      url: '/im/v1/messages/previews',
      headers: { 'x-user': user, 'content-type': 'application/json' },
      payload: { references },
    });
  return { ...f, app, postPreviews };
}

describe('shared message-reference-vectors', () => {
  const vectorsPath = resolve(process.cwd(), 'src/IM/shared/message-reference-vectors.json');
  const vectors = JSON.parse(readFileSync(vectorsPath, 'utf8')) as {
    origin: string;
    maxCardsPerMessage: number;
    cases: Array<{
      name: string;
      text: string;
      references: Array<{
        conversation_id: string;
        message_id: string;
        thread_root_message_id: string | null;
        canonical_url: string;
        standalone: boolean;
      }>;
      foldedLines: number[];
      previewSanitized: string;
    }>;
  };

  for (const testCase of vectors.cases) {
    it(`vector: ${testCase.name}`, () => {
      const extracted = extractMessageReferences(testCase.text, [vectors.origin], vectors.maxCardsPerMessage);
      expect(extracted.references).toEqual(testCase.references);
      expect(extracted.foldedLines).toEqual(testCase.foldedLines);
      expect(sanitizeMessagePreviewLinks(testCase.text, [vectors.origin])).toBe(testCase.previewSanitized);
    });
  }
});

describe('POST /im/v1/messages/previews', () => {
  it('resolves authorized group, thread reply, attachment metadata, and DM viewer-projected titles', async () => {
    const { ctx, db, postPreviews } = setup();
    db.prepare("UPDATE conversations SET title='Product Room', type='group', visibility='public' WHERE id='chat'").run();
    db.prepare("INSERT OR IGNORE INTO conversation_participants(conversation_id,user_id) VALUES('chat','u2')").run();
    db.prepare(
      "INSERT INTO message_images(image_id,conversation_id,source_key,sha256,content_type,file_name,byte_size,storage_name) VALUES('img1','chat','k1','sha1','image/png','wireframe.png',4321,'img1.png')",
    ).run();

    const root = ctx.messaging.insertMessage('chat', 'u1', 'user', 'Check <mention type="user" target_id="u2"/> spec', [
      { url: '/im/v1/conversations/chat/images/img1', content_type: 'image/png', file_name: 'wireframe.png' },
    ]);
    const reply = ctx.messaging.insertMessage('chat', 'u2', 'user', 'Approved in thread', [], null, 'completed', {
      thread_root_id: root.id,
    });

    db.prepare("INSERT INTO conversations(id,title,type,visibility,owner_id,creator_id,created_at) VALUES('dm1','DM','direct','private','o1','u1','2026-01-01')").run();
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('dm1','u1'),('dm1','u2')").run();
    const dmMsg = ctx.messaging.insertMessage('dm1', 'u1', 'user', 'Private DM note');

    const resU2 = await postPreviews('u2', [
      { conversation_id: 'chat', message_id: root.id },
      { conversation_id: 'chat', message_id: reply.id },
      { conversation_id: 'dm1', message_id: dmMsg.id },
      { conversation_id: 'chat', message_id: root.id }, // duplicate deduped
    ]);
    expect(resU2.statusCode).toBe(200);
    expect(resU2.headers['cache-control']).toBe('no-store');
    const body = resU2.json();
    expect(body.items).toHaveLength(3);

    expect(body.items[0]).toMatchObject({
      conversation_id: 'chat',
      message_id: root.id,
      status: 'available',
      conversation_title: 'Product Room',
      conversation_type: 'group',
      thread_root_message_id: null,
      sender: { type: 'user', id: 'u1', display_name: 'Alice', avatar_version: 'v-alice' },
      content_excerpt: 'Check @Bob spec',
      is_interactive: false,
    });
    expect(body.items[0].attachments).toEqual([
      {
        url: '/im/v1/conversations/chat/images/img1',
        content_type: 'image/png',
        file_name: 'wireframe.png',
        size: 4321,
        is_image: true,
      },
    ]);

    expect(body.items[1]).toMatchObject({
      conversation_id: 'chat',
      message_id: reply.id,
      status: 'available',
      thread_root_message_id: root.id,
      sender: { type: 'user', id: 'u2', display_name: 'Bob', avatar_version: 'v-bob' },
      content_excerpt: 'Approved in thread',
    });

    // DM title projected for u2 shows u1's name ("Alice")
    expect(body.items[2]).toMatchObject({
      conversation_id: 'dm1',
      message_id: dmMsg.id,
      status: 'available',
      conversation_title: 'Alice',
      conversation_type: 'direct',
    });

    // DM title projected for u1 shows u2's name ("Bob")
    const resU1 = await postPreviews('u1', [{ conversation_id: 'dm1', message_id: dmMsg.id }]);
    expect(resU1.json().items[0]).toMatchObject({
      status: 'available',
      conversation_title: 'Bob',
    });
  });

  it('returns uniform restricted status with zero leakage for unauthorized, revoked, and nonexistent conversations', async () => {
    const { ctx, db, postPreviews } = setup();
    db.prepare("INSERT INTO conversations(id,title,type,visibility,owner_id,creator_id,created_at) VALUES('priv','Secret Group','group','private','o1','u1','2026-01-01')").run();
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('priv','u1'),('priv','u2')").run();
    const secret = ctx.messaging.insertMessage('priv', 'u1', 'user', 'Top secret roadmap');

    // u3 is not a member of priv, and 'no-such-chat' does not exist: identical restricted response
    const resU3 = await postPreviews('u3', [
      { conversation_id: 'priv', message_id: secret.id },
      { conversation_id: 'no-such-chat', message_id: 'm_nonexistent' },
    ]);
    expect(resU3.statusCode).toBe(200);
    expect(resU3.json().items).toEqual([
      { conversation_id: 'priv', message_id: secret.id, status: 'restricted' },
      { conversation_id: 'no-such-chat', message_id: 'm_nonexistent', status: 'restricted' },
    ]);

    // u2 can read before removal, then immediately restricted after removal
    const before = await postPreviews('u2', [{ conversation_id: 'priv', message_id: secret.id }]);
    expect(before.json().items[0].status).toBe('available');

    db.prepare("DELETE FROM conversation_participants WHERE conversation_id='priv' AND user_id='u2'").run();
    const after = await postPreviews('u2', [{ conversation_id: 'priv', message_id: secret.id }]);
    expect(after.json().items).toEqual([
      { conversation_id: 'priv', message_id: secret.id, status: 'restricted' },
    ]);
  });

  it('returns unavailable for system messages, system notices, credential requests, and missing messages inside authorized chats', async () => {
    const { ctx, db, postPreviews } = setup();
    const sysLegacy = ctx.messaging.insertMessage('chat', 'u1', 'system', 'Legacy system row');
    const sysNotice = ctx.messaging.insertMessage('chat', 'u1', 'user', 'Notice', [], null, 'completed', {
      system_notice: { kind: 'task_graph' },
    });
    const credMsg = ctx.messaging.insertMessage('chat', 'a1', 'agent', 'Provide API key');
    db.prepare(
      `INSERT INTO credential_requests(
         request_id,owner_id,owner_user_id,agent_id,node_id,lifecycle_revision,card_seq,
         consumer_id,credential_slot,title,description,fields_json,target_conversation_id,
         message_id,conversation_id,status,expires_at,created_at
       ) VALUES('cr1','o1','u1','a','n',1,1,'c1','api_key','Key','Desc','[]','chat',?,'chat','pending','2027-01-01','2026-01-01')`,
    ).run(credMsg.id);

    const res = await postPreviews('u1', [
      { conversation_id: 'chat', message_id: sysLegacy.id },
      { conversation_id: 'chat', message_id: sysNotice.id },
      { conversation_id: 'chat', message_id: credMsg.id },
      { conversation_id: 'chat', message_id: 'missing-msg-id' },
    ]);
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toEqual([
      { conversation_id: 'chat', message_id: sysLegacy.id, status: 'unavailable' },
      { conversation_id: 'chat', message_id: sysNotice.id, status: 'unavailable' },
      { conversation_id: 'chat', message_id: credMsg.id, status: 'unavailable' },
      { conversation_id: 'chat', message_id: 'missing-msg-id', status: 'unavailable' },
    ]);
  });

  it('summarizes interactive messages statically and isolates external shadow sender avatars', async () => {
    const { ctx, db, postPreviews } = setup();
    const interactiveMsg = ctx.messaging.insertMessage('chat', 'a1', 'agent', '');
    db.prepare(
      "INSERT INTO message_interactive(message_id,format,catalog_version,source,registry_json,search_text,preview_title,read_only) VALUES(?,'openui','nano-iui-1','{}','{}','Budget details','Weekly Budget Approval',0)",
    ).run(interactiveMsg.id);

    db.prepare(
      "UPDATE conversations SET external_source='wechat', external_chat_id='wx1', owner_id='o1' WHERE id='chat'",
    ).run();
    const extMsg = ctx.messaging.insertMessage('chat', 'u1', 'user', 'Hello from WeChat', [], null, 'completed', {
      sender_display_name: 'External Guest',
      sender_source_id: 'wx-peer-42',
    });

    const res = await postPreviews('u1', [
      { conversation_id: 'chat', message_id: interactiveMsg.id },
      { conversation_id: 'chat', message_id: extMsg.id },
    ]);
    expect(res.statusCode).toBe(200);
    const [iItem, eItem] = res.json().items;
    expect(iItem).toMatchObject({
      status: 'available',
      is_interactive: true,
      content_excerpt: 'Weekly Budget Approval',
    });
    expect(eItem).toMatchObject({
      status: 'available',
      sender: {
        type: 'user',
        display_name: 'External Guest',
      },
    });
    expect(eItem.sender.avatar_id).toMatch(/^external:/);
    // Must not attach u1's human avatar_version onto an external shadow sender
    expect(eItem.sender.avatar_version ?? null).toBeNull();
  });

  it('rejects empty, oversized (>20), and non-human/unauthenticated requests', async () => {
    const { app, postPreviews } = setup();
    expect((await postPreviews('u1', [])).statusCode).toBe(400);
    const tooMany = Array.from({ length: 21 }, (_, i) => ({ conversation_id: 'chat', message_id: `m_${i}` }));
    expect((await postPreviews('u1', tooMany)).statusCode).toBe(400);

    const unauth = await app.inject({
      method: 'POST',
      url: '/im/v1/messages/previews',
      headers: { 'content-type': 'application/json' },
      payload: { references: [{ conversation_id: 'chat', message_id: 'm1' }] },
    });
    expect(unauth.statusCode).toBe(401);

    const asAgent = await postPreviews('a1', [{ conversation_id: 'chat', message_id: 'm1' }]);
    expect(asAgent.statusCode).toBe(403);
  });

  it('sanitizes bare message links in last_message_preview before 120-char truncation on insert and discard', async () => {
    const { app, ctx } = setup('https://im.nanoim.win');
    const longNote = '请大家重点看一下昨天评审会里确认的上线排期与接口冻结时间点，别漏了';
    const longThreadUrl =
      'https://im.nanoim.win/chat/c_ab12cd?thread=0123456789abcdef0123456789abcdef&message_id=fedcba9876543210fedcba9876543210';
    const first = ctx.messaging.insertMessage('chat', 'u1', 'user', `${longNote}\n${longThreadUrl}`);
    const second = ctx.messaging.insertMessage('chat', 'u1', 'user', 'Temporary follow-up');

    // After inserting second, discard it and confirm rollback restores sanitized preview without chopped URL
    ctx.messaging.records.discard(second.id);
    const convRes = await app.inject({ method: 'GET', url: '/im/v1/conversations/chat', headers: { 'x-user': 'u1' } });
    expect(convRes.statusCode).toBe(200);
    const preview: string = convRes.json().last_message_preview;
    expect(preview).toBe(`${longNote} [message-link]`);
    expect(preview).not.toContain('https://im.nanoim.win/chat/');
    expect(ctx.messaging.message(first.id).content).toBe(`${longNote}\n${longThreadUrl}`);
  });
});
