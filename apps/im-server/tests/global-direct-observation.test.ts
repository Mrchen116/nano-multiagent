import { expect, it } from 'vitest';
import { conversationReaderIds, readableConversationIds } from '../src/conversation-access.js';
import { createTeamFixture } from './server-fixture.js';

it('lets only the Global owner observe existing human directs, without joining or writing', async () => {
  const { app, db, alice, bob, registerMember, request, attachOnlineNode } = await createTeamFixture();
  const owner = await registerMember('manager', 'Manager');
  attachOnlineNode('node', owner.user.owner_id);
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,skills_json,features_json,is_stale,created_at,updated_at)
    VALUES('zen',?,'node','Zen','global','[]','{}',0,?,?)`).run(owner.user.owner_id, now, now);
  const direct = async (token: string) => (await request(token, 'POST', '/im/v1/conversations', {
    title: 'Zen', type: 'direct', participants: [{ type: 'agent', id: 'zen' }],
  })).json();
  const { id } = await direct(bob.access_token);
  const path = '/im/v1/conversations/' + id;
  const upload = '/im/v1/uploads?conversation_id=' + id + '&file_name=notes.txt';
  const file = (await request(bob.access_token, 'POST', upload, Buffer.from('audit'), { 'content-type': 'text/plain' })).json();
  const sent = await request(bob.access_token, 'POST', path + '/messages', {
    sender: { type: 'user', id: bob.user.id }, content: 'auditneedle', attachments: [file],
  });
  expect(sent.statusCode, sent.body).toBe(201);

  const token = owner.access_token;
  const listed = async () => (await request(token, 'GET', '/im/v1/conversations')).json().items.find((c: any) => c.id === id);
  expect(await listed()).toMatchObject({ is_observer: true, is_member: false, can_write: false, unread_count: 0 });
  expect(conversationReaderIds(db, id)).toContain(owner.user.id);
  expect((await request(token, 'GET', path + '/messages')).json().items).toMatchObject([{ message: { id: sent.json().id } }]);
  const search = '/im/v1/messages/search?q=auditneedle&kind=agent-network';
  expect((await request(token, 'GET', search)).json().messages).toMatchObject([{ message_id: sent.json().id }]);
  const filePath = new URL(file.url, 'http://localhost').pathname;
  expect((await request(token, 'GET', filePath)).body).toBe('audit');
  expect((await request(token, 'POST', path + '/messages', { sender: { type: 'user', id: owner.user.id }, content: 'no' })).statusCode).toBe(404);
  expect((await request(token, 'POST', upload, Buffer.from('no'), { 'content-type': 'text/plain' })).statusCode).toBe(404);
  expect((await request(token, 'DELETE', path)).statusCode).toBe(404);
  expect(await direct(token)).toMatchObject({ is_member: true, is_observer: false, can_write: true });
  expect((await request(bob.access_token, 'GET', path)).json()).toMatchObject({ can_write: true });
  for (const route of [path, path + '/messages', filePath]) {
    expect((await request(alice.access_token, 'GET', route)).statusCode).toBe(404);
  }

  const assertHidden = async () => {
    expect(await listed()).toBeUndefined();
    expect(readableConversationIds(db, app.im.identity.user(owner.user.id)!)).not.toContain(id);
    expect(conversationReaderIds(db, id)).not.toContain(owner.user.id);
    expect((await request(token, 'GET', path)).statusCode).toBe(404);
  };
  db.prepare("UPDATE conversations SET external_source='feishu' WHERE id=?").run(id);
  await assertHidden();
  db.prepare("UPDATE conversations SET external_source=NULL WHERE id=?").run(id);
  db.exec("UPDATE agent_profiles SET work_mode='single_thread' WHERE agent_id='zen'");
  await assertHidden();
  db.exec("UPDATE agent_profiles SET work_mode='global',is_stale=1 WHERE agent_id='zen'");
  await assertHidden();
  expect((await request(token, 'GET', filePath)).statusCode).toBe(404);
});
