import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { fixture } from './control-fixture.js';
import { Messaging } from '../src/messaging.js';
import { Gateway } from '../src/gateway.js';
import { assertMessageAttempt, messageAttemptPayload, registerMessageAttemptRoutes } from '../src/message-attempts.js';

describe('human message attempt lookup', () => {
  it('returns only the sender’s committed message while current membership remains', async () => {
    const {ctx, db} = fixture();
    ctx.gateway.broadcast = () => {};
    ctx.messaging = new Messaging(ctx);
    const message = ctx.messaging.insertMessage('chat', 'u1', 'user', 'saved', [], 'attempt');
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('chat','u2')").run();
    const app = Fastify();
    registerMessageAttemptRoutes(app, ctx);
    try {
      const url = '/im/v1/conversations/chat/message-attempts/attempt';
      expect((await app.inject({url})).json()).toMatchObject({id: message.id, content: 'saved'});
      expect((await app.inject({url, headers:{'x-user':'u2'}})).statusCode).toBe(404);
      expect((await app.inject({url:url.replace('/attempt','/missing')})).statusCode).toBe(404);
      db.prepare("DELETE FROM conversation_participants WHERE conversation_id='chat' AND user_id='u1'").run();
      expect((await app.inject({url})).statusCode).toBe(404);
    } finally { await app.close(); }
  });

  it('rejects a connected runtime principal', async () => {
    const {ctx} = fixture();
    ctx.messaging = new Messaging(ctx);
    ctx.gateway.authenticate = () => ({node_id:'n', owner_id:'o1', node_epoch:1});
    const app = Fastify();
    registerMessageAttemptRoutes(app, ctx);
    try {
      expect((await app.inject({url:'/im/v1/conversations/chat/message-attempts/attempt',headers:{authorization:'Bearer runtime'}})).statusCode).toBe(403);
    } finally { await app.close(); }
  });
});

describe('message creation key reuse', () => {
  const payload = messageAttemptPayload({content:'hello',attachments:[{url:'/im/uploads/one',file_name:'one'}]});
  const saved = {sender_user_id:'u1',sender_type:'user',caller_payload_json:payload};

  it('accepts the same sender and canonical payload regardless of object property order', () => {
    const retry = messageAttemptPayload({attachments:[{file_name:'one',url:'/im/uploads/one'}],content:'hello'});
    expect(() => assertMessageAttempt(saved, 'u1', 'user', retry)).not.toThrow();
  });

  it('treats client background as outside the snapshot identity', () => {
    // The centre freezes the background with the message, so a snapshot field that can no
    // longer change the message must not turn a retry into a conflict.
    const oldRow = JSON.stringify({attachments:[{file_name:'one',url:'/im/uploads/one'}],content:'hello',
      interaction_contexts:[{source_message_id:'card',state:{a:1}}]});
    expect(() => assertMessageAttempt({sender_user_id:'u1',sender_type:'user',caller_payload_json:oldRow}, 'u1', 'user', payload)).not.toThrow();
  });

  it('keeps quoted reply identity while ignoring legacy client background', () => {
    const quoted = {content:'hello',attachments:[],reply_to_message_id:'original'};
    const stored = {...saved,caller_payload_json:JSON.stringify({...quoted,
      interaction_contexts:[{source_message_id:'old-card',state:{a:1}}]})};
    expect(() => assertMessageAttempt(stored,'u1','user',messageAttemptPayload(quoted))).not.toThrow();
    for (const reply_to_message_id of [undefined,'another']) {
      expect(() => assertMessageAttempt(stored,'u1','user',messageAttemptPayload({...quoted,reply_to_message_id})))
        .toThrowError(expect.objectContaining({statusCode:409}));
    }
    expect(() => assertMessageAttempt({...saved,caller_payload_json:messageAttemptPayload({content:'hello'})},
      'u1','user',messageAttemptPayload(quoted))).toThrowError(expect.objectContaining({statusCode:409}));
  });

  it.each([
    ['another sender', 'u2', payload],
    ['new content', 'u1', messageAttemptPayload({content:'changed'})],
    ['new attachments', 'u1', messageAttemptPayload({content:'hello',attachments:[]})],
  ])('rejects %s instead of returning an unrelated existing message', (_label, sender, changed) => {
    expect(() => assertMessageAttempt(saved, sender, 'user', changed)).toThrowError(expect.objectContaining({statusCode:409}));
  });
});

// Persisted before the serializer move at a34af8473 and before the background rule; a retry
// started across that deploy must still match, or every in-flight send would 409.
it('recognizes a historical attempt that also froze private background', () => {
  const payload = messageAttemptPayload({"content":"\u4e2d\u6587\ud83d\ude00\u007f\u0080","attachments":[{"file_name":"\u9644\u4ef6.txt","url":"/im/uploads/a"}]});
  const previous = "{\"attachments\":[{\"file_name\":\"\\u9644\\u4ef6.txt\",\"url\":\"/im/uploads/a\"}],\"content\":\"\\u4e2d\\u6587\ud83d\ude00\u007f\u0080\",\"interaction_contexts\":[{\"source_message_id\":\"card\",\"state\":{\"a\":{\"a\":1,\"b\":2},\"z\":\"\\u9009\\u9879\ud83d\ude00\"}}]}";
  expect(() => assertMessageAttempt({sender_user_id:'u1',sender_type:'user',caller_payload_json:previous}, 'u1', 'user', payload)).not.toThrow();
  expect(() => assertMessageAttempt({sender_user_id:'u1',sender_type:'user',caller_payload_json:previous}, 'u1', 'user',
    messageAttemptPayload({"content":"changed","attachments":[]}))).toThrowError(expect.objectContaining({statusCode:409}));
});

describe('sender-only client_idempotency_key echo', () => {
  it('echoes client_idempotency_key only to the human sender across HTTP projections and excludes internal/external keys', async () => {
    const {ctx, db} = fixture();
    ctx.gateway.broadcast = () => {};
    ctx.messaging = new Messaging(ctx);
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('chat','u2')").run();

    const ordinary = ctx.messaging.insertMessage('chat', 'u1', 'user', 'hello', [], 'key-ordinary-1');
    const threadReply = ctx.messaging.insertMessage('chat', 'u1', 'user', 'reply', [], 'key-thread-1', 'completed', { thread_root_id: ordinary.id });
    const interaction = ctx.messaging.insertMessage('chat', 'u1', 'user', 'card', [], 'interaction:u1:key-card-1');
    const shadow = ctx.messaging.insertMessage('chat', 'u1', 'user', 'from-feishu', [], 'shadow:feishu:1', 'completed', { sender_source_id: 'ext-1' });
    const extRawKey = ctx.messaging.insertMessage('chat', 'u1', 'user', 'mirror-raw', [], 'raw-ext-key', 'completed', { sender_source_id: 'ext-2' });

    // Full projection + summary projection via senderView
    expect(ctx.messaging.records.senderView(ctx.messaging.message(ordinary.id), 'u1').client_idempotency_key).toBe('key-ordinary-1');
    expect(ctx.messaging.records.senderView(ctx.messaging.message(ordinary.id), 'u2').client_idempotency_key).toBeUndefined();
    expect(ctx.messaging.records.senderView(ctx.messaging.records.historySummary('chat', ordinary.id), 'u1').client_idempotency_key).toBe('key-ordinary-1');
    expect(ctx.messaging.records.senderView(ctx.messaging.records.historySummary('chat', ordinary.id), 'u2').client_idempotency_key).toBeUndefined();
    expect(ctx.messaging.records.senderView(ctx.messaging.message(threadReply.id), 'u1').client_idempotency_key).toBe('key-thread-1');
    expect(ctx.messaging.records.senderView(ctx.messaging.message(threadReply.id), 'u2').client_idempotency_key).toBeUndefined();

    // Non-ordinary keys are never echoed even to the sender
    expect(ctx.messaging.records.senderView(ctx.messaging.message(interaction.id), 'u1').client_idempotency_key).toBeUndefined();
    expect(ctx.messaging.records.senderView(ctx.messaging.message(shadow.id), 'u1').client_idempotency_key).toBeUndefined();
    expect(ctx.messaging.records.senderView(ctx.messaging.message(extRawKey.id), 'u1').client_idempotency_key).toBeUndefined();

    // lookupMessageAttempt also includes client_idempotency_key for the sender
    const app = Fastify();
    registerMessageAttemptRoutes(app, ctx);
    try {
      const res = (await app.inject({ url: '/im/v1/conversations/chat/message-attempts/key-ordinary-1' })).json();
      expect(res.client_idempotency_key).toBe('key-ordinary-1');
      const threadRes = (await app.inject({ url: '/im/v1/conversations/chat/message-attempts/key-thread-1' })).json();
      expect(threadRes.client_idempotency_key).toBe('key-thread-1');
      expect(threadRes.thread_root_message_id).toBe(ordinary.id);
    } finally { await app.close(); }
  });

  it('includes client_idempotency_key on WS message.created for the sender and strips it for other members on broadcast and replay', () => {
    const {ctx, db} = fixture();
    ctx.gateway = new Gateway(ctx);
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('chat','u2')").run();
    const expires = Math.floor(Date.now() / 1000) + 3600;
    db.prepare("INSERT INTO auth_sessions(session_id,user_id,epoch,refresh_hash,browser_session,expires_at,revoked) VALUES('s1','u1',0,'h1',1,?,0)").run(expires);
    db.prepare("INSERT INTO auth_sessions(session_id,user_id,epoch,refresh_hash,browser_session,expires_at,revoked) VALUES('s2','u2',0,'h2',1,?,0)").run(expires);
    const sentU1: Record<string, unknown>[] = [];
    const sentU2: Record<string, unknown>[] = [];
    const makeSocket = (bucket: Record<string, unknown>[]) => ({
      readyState: 1,
      send: (raw: string) => { bucket.push(JSON.parse(raw)); },
      close: () => {},
    });
    const b1 = { socket: makeSocket(sentU1), userId: 'u1', sessionId: 's1', cursor: 0, ready: true };
    const b2 = { socket: makeSocket(sentU2), userId: 'u2', sessionId: 's2', cursor: 0, ready: true };
    ctx.gateway.browsers.add(b1 as never);
    ctx.gateway.browsers.add(b2 as never);

    ctx.messaging = new Messaging(ctx);
    ctx.messaging.insertMessage('chat', 'u1', 'user', 'hello ws', [], 'key-ws-1');

    const u1Created = sentU1.find(f => f.event_type === 'message.created') as { data: Record<string, unknown> } | undefined;
    const u2Created = sentU2.find(f => f.event_type === 'message.created') as { data: Record<string, unknown> } | undefined;
    expect(u1Created?.data.client_idempotency_key).toBe('key-ws-1');
    expect(u2Created?.data.client_idempotency_key).toBeUndefined();

    // Replay path also keeps sender key and strips for other recipients
    const replayU1: Record<string, unknown>[] = [];
    const replayU2: Record<string, unknown>[] = [];
    ctx.gateway.replay({ socket: makeSocket(replayU1), userId: 'u1', sessionId: 's1', cursor: 0, ready: false } as never, 0);
    ctx.gateway.replay({ socket: makeSocket(replayU2), userId: 'u2', sessionId: 's2', cursor: 0, ready: false } as never, 0);
    const r1 = replayU1.find(f => f.event_type === 'message.created') as { data: Record<string, unknown> } | undefined;
    const r2 = replayU2.find(f => f.event_type === 'message.created') as { data: Record<string, unknown> } | undefined;
    expect(r1?.data.client_idempotency_key).toBe('key-ws-1');
    expect(r2?.data.client_idempotency_key).toBeUndefined();
  });
});
