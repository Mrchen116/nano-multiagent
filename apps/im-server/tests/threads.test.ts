import Fastify from 'fastify';
import { chatInboxMediaType } from '@nano/product-contracts/im-chat-http';
import { expect, it } from 'vitest';
import { personalFixture } from './personal-fixture.js';
import { Gateway } from '../src/gateway.js';
import { fixture } from './control-fixture.js';
import { Messaging, registerMessagingRoutes } from '../src/messaging.js';
import { searchMessages } from '../src/message-search.js';
import { listUnread } from '../src/threads.js';
import { Work } from '../src/work.js';

it('keeps a topic off the main timeline and only unread-counts its followers', async () => {
  const {ctx, db} = fixture();
  ctx.gateway.broadcast = () => {};
  ctx.messaging = new Messaging(ctx);
  const app = Fastify();
  registerMessagingRoutes(app, ctx);
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('chat','u2')").run();
  const root = ctx.messaging.insertMessage('chat', 'u1', 'user', '下周三要补哪三页');
  const send = (user: string, content: string, key: string) => app.inject({
    method: 'POST', url: '/im/v1/conversations/chat/messages', headers: {'idempotency-key': key, 'x-user': user},
    payload: {sender: {type: 'user', id: user}, content, thread_root_message_id: root.id},
  });
  try {
    const sent = await send('u2', '先看第二页', 'topic-1');
    expect(sent.statusCode, sent.body).toBe(201);
    expect(sent.json().thread_root_message_id).toBe(root.id);
    const timeline = await app.inject('/im/v1/conversations/chat/messages');
    expect(timeline.json().items.map((item: {message?: {id: string}}) => item.message?.id)).not.toContain(sent.json().id);
    const followers = db.prepare('SELECT user_id, following FROM thread_follows WHERE root_message_id=? ORDER BY user_id').all(root.id) as {user_id: string}[];
    expect(followers.map(row => row.user_id).sort()).toEqual(['u1', 'u2']);
    const unread = db.prepare('SELECT user_id, unread_count FROM conversation_participants WHERE conversation_id=?').all('chat') as {user_id: string; unread_count: number}[];
    expect(unread.find(row => row.user_id === 'u1')?.unread_count).toBeGreaterThan(0);
    expect(db.prepare('SELECT 1 FROM relay_tasks WHERE message_id=?').get(sent.json().id)).toBeUndefined();
    expect((await app.inject({method:'POST',url:'/im/v1/conversations/chat/messages',headers:{'idempotency-key':'missing','x-user':'u2'},payload:{sender:{type:'user',id:'u2'},content:'no',thread_root_message_id:'missing'}})).statusCode).toBe(404);
    const quoted = await send('u2', '引用根消息', 'topic-quote');
    expect(quoted.statusCode, quoted.body).toBe(201);
    const outside = ctx.messaging.insertMessage('chat', 'u1', 'user', '另一条主时间线');
    const rejected = await app.inject({
      method: 'POST', url: '/im/v1/conversations/chat/messages', headers: {'idempotency-key': 'outside', 'x-user': 'u2'},
      payload: {sender: {type: 'user', id: 'u2'}, content: '不该离开话题', thread_root_message_id: root.id, reply_to_message_id: outside.id},
    });
    expect(rejected.statusCode, rejected.body).toBe(422);
    const inside = await app.inject({
      method: 'POST', url: '/im/v1/conversations/chat/messages', headers: {'idempotency-key': 'inside', 'x-user': 'u2'},
      payload: {sender: {type: 'user', id: 'u2'}, content: '留在话题里', thread_root_message_id: root.id, reply_to_message_id: root.id},
    });
    expect(inside.statusCode, inside.body).toBe(201);
    expect(inside.json().reply_to.message_id).toBe(root.id);
    expect(inside.json().thread_root_message_id).toBe(root.id);
    const final = await send('u1', '先验证这个方向', 'topic-final');
    expect(final.statusCode).toBe(201);
    const refreshed = await app.inject('/im/v1/conversations/chat/messages');
    const rootView = refreshed.json().items.map((item: {message?: {id: string; thread?: {reply_count: number; participants?: {id: string}[]}}}) => item.message).find((message: {id: string} | undefined) => message?.id === root.id);
    expect(rootView.thread.reply_count).toBe(4);
    expect(rootView.thread.recent_replies).toEqual([
      expect.objectContaining({id: inside.json().id, sender_user_id: 'u2', preview: '留在话题里'}),
      expect.objectContaining({id: final.json().id, sender_user_id: 'u1', preview: '先验证这个方向'}),
    ]);
    expect(rootView.thread.participants).toContainEqual(expect.objectContaining({id:'u2', actor:expect.objectContaining({type:'user', user_id:'u2'})}));
  } finally { await app.close(); }
});

it('preserves agent and mirrored sender identities in the topic avatar cluster', () => {
  const {ctx, db} = fixture();
  ctx.gateway.broadcast = () => {};
  const messaging = new Messaging(ctx);
  const root = messaging.insertMessage('chat', 'u1', 'user', 'root');
  db.prepare("UPDATE agent_profiles SET avatar_variant=7 WHERE agent_id='a'").run();
  messaging.insertMessage('chat', 'a1', 'agent', 'reply', [], null, 'completed', {thread_root_id:root.id});
  for (const source of ['one','two']) {
    messaging.insertMessage('chat', 'u1', 'user', 'reply', [], null, 'completed', {
      thread_root_id:root.id, sender_source_id:source, sender_display_name:'Same name',
    });
  }
  const participants = messaging.message(root.id).thread!.participants!;
  expect(participants).toHaveLength(3);
  expect(participants[2].actor).toMatchObject({id:'a', type:'agent', user_id:'a1', avatar_variant:7});
  expect(participants[0].id).toMatch(/^external:/);
  expect(participants[1].id).not.toBe(participants[0].id);
  expect(participants[0].actor?.avatar_id).toBe(participants[0].id);
});

it('does not relay a group topic to an Agent who is not following it', async () => {
  const {ctx, db} = fixture();
  ctx.gateway.broadcast = () => {};
  ctx.messaging = new Messaging(ctx);
  const app = Fastify();
  registerMessagingRoutes(app, ctx);
  db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('b1','agent:b','Bee','o1',datetime('now'),'active')").run();
  db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,tool_allowlist_json,workspace_root,work_mode,collaboration_scope,created_at,updated_at) VALUES('b','o1','n','Bee','[]','/bee','single_thread','team',datetime('now'),datetime('now'))").run();
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('chat','b1')").run();
  const root = ctx.messaging.insertMessage('chat', 'u1', 'user', '另一件事');
  const send = (content: string, key: string) => app.inject({
    method: 'POST', url: '/im/v1/conversations/chat/messages', headers: {'idempotency-key': key, 'x-user': 'u1'},
    payload: {sender: {type: 'user', id: 'u1'}, content, thread_root_message_id: root.id},
  });
  try {
    const reply = await send('旁人讨论', 'aside');
    expect(reply.statusCode, reply.body).toBe(201);
    expect(db.prepare('SELECT payload_json FROM relay_tasks WHERE message_id=?').all(reply.json().id)).toEqual([]);
    db.prepare("INSERT INTO thread_follows(conversation_id,root_message_id,user_id,following) VALUES('chat',?,'b1',1)").run(root.id);
    const heard = await send('第二页不用了', 'heard');
    expect(heard.statusCode, heard.body).toBe(201);
    const payload = JSON.parse((db.prepare("SELECT payload_json FROM relay_tasks WHERE message_id=? AND json_extract(payload_json,'$.agent_id')='b'").get(heard.json().id) as {payload_json: string}).payload_json);
    expect(payload.metadata.thread_root_excerpt).toContain('另一件事');
    expect(payload.metadata.thread_earlier.map((item: {excerpt: string}) => item.excerpt)).toContain('旁人讨论');
    expect(payload.metadata.addressed_to_agent).toBe(true);
    const timeline = searchMessages(db, {targets: ['chat'], terms: [], action: 'read'});
    expect(timeline.map(row => row.id)).not.toContain(heard.json().id);
    const found = searchMessages(db, {targets: ['chat'], terms: ['第二页'], action: 'search'});
    expect(found.map(row => row.id)).toContain(heard.json().id);
    const topic = searchMessages(db, {targets: ['chat'], terms: [], action: 'read', threadRoot: root.id});
    expect(topic.map(row => row.id).sort()).toEqual([reply.json().id, heard.json().id].sort());
  } finally { await app.close(); }
});

it('clears only the opened group topic and keeps a direct topic on the watermark', async () => {
  const {ctx, db} = fixture();
  ctx.gateway.broadcast = () => {};
  ctx.messaging = new Messaging(ctx);
  const app = Fastify();
  registerMessagingRoutes(app, ctx);
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('chat','u2')").run();
  const root = ctx.messaging.insertMessage('chat', 'u1', 'user', '根');
  const send = (content: string, key: string, extra: Record<string, string> = {}) => app.inject({
    method: 'POST', url: '/im/v1/conversations/chat/messages', headers: {'idempotency-key': key, 'x-user': 'u2'},
    payload: {sender: {type: 'user', id: 'u2'}, content, thread_root_message_id: root.id, ...extra},
  });
  try {
    const reply = await send('话题里', 'group-reply');
    expect(reply.statusCode, reply.body).toBe(201);
    const before = db.prepare("SELECT unread_count FROM thread_follows WHERE user_id='u1' AND root_message_id=?").get(root.id) as {unread_count: number};
    expect(before.unread_count).toBeGreaterThan(0);
    expect((await app.inject({url: `/im/v1/conversations/chat/threads/${root.id}`, headers: {'x-user': 'u1'}})).statusCode).toBe(200);
    const count = () => (db.prepare("SELECT unread_count FROM conversation_participants WHERE user_id='u1' AND conversation_id='chat'").get() as {unread_count:number}).unread_count;
    expect(count()).toBe(1); // Fetching a search result is not a read acknowledgement.
    const later = await send('同时到达', 'later');
    const mark = (id:string) => app.inject({method:'POST',url:'/im/v1/conversations/chat/read',payload:{last_read_message_id:id}});
    await mark(reply.json().id);
    expect(count()).toBe(1);
    await mark(later.json().id);
    expect(count()).toBe(0);
    await app.inject({method:'POST',url:`/im/v1/conversations/chat/threads/${root.id}/follow`,payload:{following:false}});
    await send('取消关注期间', 'muted');
    expect(count()).toBe(0);
    const mention = await send('<mention type="user" target_id="u1"/>', 'mentioned');
    expect(count()).toBe(1);
    await mark(mention.json().id);
    expect(count()).toBe(0);
    db.prepare("UPDATE conversations SET type='direct' WHERE id='chat'").run();
    db.prepare("DELETE FROM thread_follows WHERE conversation_id='chat'").run();
    const direct = ctx.messaging.insertMessage('chat', 'u2', 'user', '私聊话题', [], null, 'completed', {thread_root_id: root.id});
    const watermark = (db.prepare('SELECT rowid FROM messages WHERE id=?').get(root.id) as {rowid: number}).rowid;
    expect(listUnread(db, 'chat', 'u1', watermark)).toBeGreaterThan(0);
    expect(direct.thread_root_message_id).toBe(root.id);
    expect(ctx.messaging.conversation('chat','u1').last_message_preview).toBe('根');
  } finally { await app.close(); }
});


it('keeps unaddressed streamed group replies out of PA observations and Agent relays', () => {
  const {ctx,db,service,args,principal} = personalFixture();
  db.prepare("UPDATE conversations SET type='group' WHERE id='peer'").run();
  db.prepare("UPDATE agent_profiles SET collaboration_scope='team' WHERE agent_id='a'").run();
  db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at) VALUES('author','agent:writer','Writer','o1',datetime('now'))").run();
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('peer','author')").run();
  const root=ctx.messaging.insertMessage('peer','u2','user','Planning');
  const stream=(text:string)=>{
    const m=ctx.messaging.insertMessage('peer','author','agent','',[],null,'running',{thread_root_id:root.id});
    ctx.messaging.records.complete(m,{kind:'message_completed',message_id:m.id,lifecycle_revision:1,final_content:text});
    ctx.messaging.event('peer',m.id,'message.completed',ctx.messaging.message(m.id));
    return m.id;
  };
  const ignored=stream('ordinary text including a1');
  expect(db.prepare('SELECT 1 FROM pa_source_events WHERE message_id=?').get(ignored)).toBeUndefined();
  const addressed=stream('<mention type="user" target_id="a1"/> please help');
  const observed=service.observations(principal,args).items.find((item:{message_id:string})=>item.message_id===addressed);
  expect(observed).toMatchObject({delivery:'observer',addressed_to_agent:true,thread_root_message_id:root.id});
  expect(service.admitSource(principal,{...args,conversation_id:'peer',source_message_id:addressed})).toMatchObject({delivery:'observer',addressed_to_agent:true,thread_root_excerpt:'Planning'});

  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('peer','a1')").run();
  const gateway=new Gateway(ctx);
  const next=stream('one more question');
  gateway.groupReply(next,{deferDelivery:true});
  const relay=db.prepare('SELECT payload_json FROM relay_tasks WHERE message_id=?').get(next);
  expect(JSON.parse(String(relay?.payload_json))).toMatchObject({metadata:{addressed_to_agent:true,thread_root_message_id:root.id}});
});

it('supports unified thread targets, thread_root, unfollow notice, reactivation, and >10 reply truncation in Work queries', async () => {
  const {ctx, db} = fixture();
  ctx.gateway.broadcast = () => {};
  ctx.messaging = new Messaging(ctx);
  const app = Fastify();
  registerMessagingRoutes(app, ctx);
  db.prepare("INSERT INTO users(id,username,display_name,owner_id,created_at,membership_status) VALUES('b1','agent:b','Bee','o1',datetime('now'),'active')").run();
  db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,tool_allowlist_json,workspace_root,work_mode,collaboration_scope,created_at,updated_at) VALUES('b','o1','n','Bee','[]','/bee','global','team',datetime('now'),datetime('now'))").run();
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('chat','b1')").run();
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('chat','u2')").run();
  const root = ctx.messaging.insertMessage('chat', 'u1', 'user', '上线排查主贴');
  const send = (user: string, content: string, key: string) => app.inject({
    method: 'POST', url: '/im/v1/conversations/chat/messages', headers: {'idempotency-key': key, 'x-user': user},
    payload: {sender: {type: 'user', id: user}, content, thread_root_message_id: root.id},
  });
  const work = new Work(ctx);
  work.register('b', 's1', 'n', { scope: 'global_main', title: 'Main' } as any);
  const queryWork = (p: Record<string, unknown>) => work.query({ node_id: 'n' }, { agent_id: 'b', session_id: 's1', ...p }) as any;
  try {
    const target = `chat:${root.id}`;
    // Follow explicitly via work.query
    const followed = queryWork({ action: 'thread_follow', target });
    expect(followed).toMatchObject({ target, following: true });

    // Send 12 replies so earlier history exceeds 10 and triggers thread_history_truncated
    const replies: string[] = [];
    for (let i = 1; i <= 12; i++) {
      const res = await send('u2', `第${i}条排查细节`, `r-${i}`);
      expect(res.statusCode, res.body).toBe(201);
      replies.push(res.json().id);
    }

    const lastRelay = JSON.parse((db.prepare("SELECT payload_json FROM relay_tasks WHERE message_id=? AND json_extract(payload_json,'$.agent_id')='b'").get(replies.at(-1)!) as { payload_json: string }).payload_json);
    expect(lastRelay.metadata.thread_earlier).toHaveLength(10);
    expect(lastRelay.metadata.thread_history_truncated).toBe(true);

    // Main timeline read includes thread summary on root and omits thread replies
    const mainRead = queryWork({ action: 'read', target: 'chat' });
    const rootItem = mainRead.messages.find((m: any) => m.message_id === root.id);
    expect(rootItem.thread).toEqual(expect.objectContaining({ target, reply_count: 12 }));
    expect(mainRead.messages.map((m: any) => m.message_id)).not.toContain(replies[0]);

    // Thread read includes thread_root on page 1 and reports unified target in source
    const threadRead = queryWork({ action: 'read', target });
    expect(threadRead.target).toBe(target);
    expect(threadRead.thread_root?.message_id).toBe(root.id);
    expect(threadRead.messages[0].source.target).toBe(target);
    expect(threadRead.messages[0].source).not.toHaveProperty('reply_target');

    // Read single message by message_id without target
    const singleRead = queryWork({ action: 'read', message_id: replies[0] });
    expect(singleRead.messages).toHaveLength(1);
    expect(singleRead.messages[0].message_id).toBe(replies[0]);
    expect(singleRead.messages[0].source.target).toBe(target);

    // Search hits inside thread report unified thread target
    const searched = queryWork({ action: 'search', query: '第12条排查细节' });
    expect(searched.messages[0].message_id).toBe(replies[11]);
    expect(searched.messages[0].source.target).toBe(target);
    expect(searched.messages[0].source).not.toHaveProperty('reply_target');

    // List followed threads
    const listed = queryWork({ action: 'thread_list' });
    expect(listed.threads).toEqual([expect.objectContaining({ target, parent_target: 'chat', reply_count: 12 })]);

    // Unfollow group thread posts human-visible system notice without bumping unread or creating relays or inflating reply_count
    const unreadBefore = (db.prepare("SELECT unread_count FROM conversation_participants WHERE conversation_id='chat' AND user_id='u1'").get() as { unread_count: number }).unread_count;
    const relaysBefore = (db.prepare('SELECT COUNT(*) AS count FROM relay_tasks').get() as { count: number }).count;
    const unfollowed = queryWork({ action: 'thread_unfollow', target, reason: 'done' });
    expect(unfollowed).toEqual({ target, following: false, reason: 'done' });
    const unreadAfter = (db.prepare("SELECT unread_count FROM conversation_participants WHERE conversation_id='chat' AND user_id='u1'").get() as { unread_count: number }).unread_count;
    const relaysAfter = (db.prepare('SELECT COUNT(*) AS count FROM relay_tasks').get() as { count: number }).count;
    expect(unreadAfter).toBe(unreadBefore);
    expect(relaysAfter).toBe(relaysBefore);
    const notices = db.prepare("SELECT id, content FROM messages WHERE thread_root_id=? AND sender_type='system'").all(root.id) as { id: string; content: string }[];
    expect(notices).toHaveLength(1);
    expect(notices[0].content).toContain('@Bee');
    expect(ctx.messaging.message(notices[0].id).system_notice).toMatchObject({ kind: 'thread_unfollowed', agent_id: 'b', reason: 'done' });
    const rootAfterNotice = ctx.messaging.message(root.id);
    expect(rootAfterNotice.thread?.reply_count).toBe(12);

    // While unfollowed, ordinary replies do not relay to Bee
    const silent = await send('u2', 'Bee 不需要看这条', 'silent-after-unfollow');
    expect(db.prepare("SELECT 1 FROM relay_tasks WHERE message_id=? AND json_extract(payload_json,'$.agent_id')='b'").get(silent.json().id)).toBeUndefined();

    // Mention reactivates follow and marks thread_follow_reactivated
    const wake = await send('u2', '<mention type="user" target_id="b1"/> 再来看一下', 'wake-after-unfollow');
    expect(wake.statusCode, wake.body).toBe(201);
    const wakeRelay = JSON.parse((db.prepare("SELECT payload_json FROM relay_tasks WHERE message_id=? AND json_extract(payload_json,'$.agent_id')='b'").get(wake.json().id) as { payload_json: string }).payload_json);
    expect(wakeRelay.metadata.thread_follow_reactivated).toBe(true);

    // Non-member public group unfollow is rejected with 403 (prevents injecting public notices into read-only chats)
    db.prepare("UPDATE conversations SET visibility='public' WHERE id='chat'").run();
    db.prepare("DELETE FROM conversation_participants WHERE conversation_id='chat' AND user_id='b1'").run();
    expect(() => queryWork({ action: 'thread_unfollow', target, reason: 'leaked' })).toThrow(/not_a_writable_member/);
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('chat','b1')").run();

    // Direct chat thread unfollow is rejected with 422
    db.prepare("UPDATE conversations SET type='direct' WHERE id='chat'").run();
    expect(() => queryWork({ action: 'thread_unfollow', target })).toThrow(/direct_chat_thread_unfollow_not_supported/);
  } finally { await app.close(); }
});


it('pages within one authorized thread and leaves old unpaged clients compatible', async () => {
  const {ctx} = fixture();
  ctx.gateway.broadcast = () => {};
  ctx.messaging = new Messaging(ctx);
  const app = Fastify();
  registerMessagingRoutes(app,ctx);
  try {
    const root = ctx.messaging.insertMessage('chat','u1','user','root');
    const ids = ['one','two','three'].map(text =>
      ctx.messaging.insertMessage('chat','u1','user',text,[],null,'completed',{thread_root_id:root.id}).id);
    const path = `/im/v1/conversations/chat/threads/${root.id}`;
    const page = (await app.inject(path+'?limit=2')).json();
    expect(page.root.id).toBe(root.id);
    expect(page.items.map((row:any)=>row.message.id)).toEqual(ids.slice(1));
    expect(page.next_before).toMatch(new RegExp("^"+root.id+":"));
    const previous = (await app.inject(path+'?limit=2&before='+page.next_before)).json();
    expect(previous.items.map((row:any)=>row.message.id)).toEqual(ids.slice(0,1));
    expect(previous.next_before).toBeNull();
    expect((await app.inject(path)).json().items).toHaveLength(3);
    expect((await app.inject(path+'?limit=2&before=foreign:1')).statusCode).toBe(400);
  } finally {await app.close();}
});

it('includes only authorized recent main history in the requested inbox representation', async () => {
  const {ctx} = fixture();
  const app = Fastify();
  ctx.messaging = new Messaging(ctx);
  registerMessagingRoutes(app, ctx);
  ctx.gateway.broadcast = () => {};
  for (const n of [1,2,3,4]) ctx.messaging.insertMessage('chat','u1','user','hello '+n);
  const url = '/im/v1/conversations';
  const headers = {accept:chatInboxMediaType};
  const normal = await app.inject({url});
  expect(normal.json().recent_pages).toBeUndefined();
  const recent = await app.inject({url,headers});
  expect(recent.statusCode).toBe(200);
  const [entry] = recent.json().recent_pages;
  expect(entry.conversation_id).toBe('chat');
  const regular = await app.inject({url:url+'/chat/messages?limit=3&view=summary'});
  expect(entry.page).toEqual(regular.json());
  expect(entry.page.items).toHaveLength(3);
  expect(entry.page.next_before_message_id).toBeTruthy();
  const other = await app.inject({url,headers:{...headers,'x-user':'u2'}});
  expect(other.json().recent_pages).toEqual([]);
  await app.close();
});
