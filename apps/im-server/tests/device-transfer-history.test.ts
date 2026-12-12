import { createHash, createHmac, generateKeyPairSync } from 'node:crypto';
import { expect, it } from 'vitest';
import { createServerFixture } from './server-fixture.js';
import { performX25519BindingChallengeOpen } from './helpers/solo-multidevice-harness.js';
import { serializeIdentityJson } from '../src/identity.js';
import { conversationAccess } from '../src/conversation-access.js';

it.each(['both-agents','one-agent','human-agent','private-group'] as const)('retains the original owner’s history while transferred Agents lose access (%s)', async kind => {
  const {app,db,register,request}=await createServerFixture();
  const owner=await register('owner'),receiver=await register('receiver');
  const identity=app.im.identity;
  for(const id of ['transfer','stay']) db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES(?,?,?,'offline')").run(id,owner.user.id,id);
  for(const [id,node] of [['x','transfer'],['y',kind==='both-agents'?'transfer':'stay']]) {
    db.prepare("INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,created_at,updated_at) VALUES(?,?,?,?, 'then','then')").run(id,owner.user.id,node,id);
    app.im.messaging.agentUser(id);
  }
  const x=identity.get("SELECT id FROM users WHERE username='agent:x'")!.id;
  const y=identity.get("SELECT id FROM users WHERE username='agent:y'")!.id;
  const members=kind==='human-agent'?[owner.user.id,x]:kind==='private-group'?[owner.user.id,x,y]:[x,y];
  const type=kind==='private-group'?'group':'direct';
  const key=type==='direct'?'company:default|'+[...members].sort().join('|'):null;
  db.prepare("INSERT INTO conversations(id,title,type,creator_id,owner_id,space_id,visibility,direct_key,created_at) VALUES('history','Original history',?,?,?,'company:default','private',?,'then')").run(type,owner.user.id,owner.user.id,key);
  for(const id of members) db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('history',?)").run(id);
  app.im.messaging.insertMessage('history',x,'agent','confidentialneedle',[],null);
  const kp=generateKeyPairSync('x25519');
  const publicKey=kp.publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64');
  const keyId='sha256:'+createHash('sha256').update(Buffer.from(publicKey,'base64')).digest('hex');
  identity.enrollDevice('transfer',publicKey,keyId);
  const op=identity.deviceStart({node_id:'transfer',node_name:'Transferred node',public_key:publicKey,key_id:keyId});
  const challenge=performX25519BindingChallengeOpen(kp.privateKey,op.challenge);
  identity.deviceProve(op.operation_id,op.operation_token,challenge);
  identity.deviceBrowser('accept',op.browser_token,receiver.user.id);
  const prepared=identity.devicePrepare(op.operation_id,op.operation_token);
  const proof=createHmac('sha256',createHash('sha256').update(challenge).digest()).update(serializeIdentityJson(prepared.confirmation)).digest('hex');
  identity.deviceCommit(op.operation_id,op.operation_token,proof,{});

  const ownHistory=await request(owner.access_token,'GET','/im/v1/conversations/history');
  expect(ownHistory.statusCode).toBe(200);
  expect(ownHistory.json()).toMatchObject({can_write:kind==='private-group',write_blocked_reason:kind==='private-group'?null:'agent_transferred'});
  expect((await request(owner.access_token,'GET','/im/v1/conversations?scope=joined')).json().items.map((chat:any)=>chat.id)).toContain('history');
  const hits=(await request(owner.access_token,'GET','/im/v1/messages/search?q=confidentialneedle')).json();
  expect(hits.messages.map((message:any)=>message.conversation_id)).toContain('history');
  expect((await request(receiver.access_token,'GET','/im/v1/conversations/history')).statusCode).toBe(404);
  expect(conversationAccess(db,'history',x)).toBeUndefined();
  if(kind==='one-agent') expect(conversationAccess(db,'history',y)).toMatchObject({can_write:false,write_blocked_reason:'agent_transferred'});
  if(kind==='both-agents') {
    expect(db.prepare("SELECT count(*) n FROM conversation_participants WHERE conversation_id='history'").get()).toEqual({n:0});
    expect(db.prepare("SELECT direct_key FROM conversations WHERE id='history'").get()).toEqual({direct_key:null});
    const newId=app.im.messaging.resolveTarget('x','agent:y',true);
    expect(newId).not.toBe('history');
    expect((await request(receiver.access_token,'GET',`/im/v1/conversations/${newId}`)).statusCode).toBe(200);
    expect((await request(owner.access_token,'GET',`/im/v1/conversations/${newId}`)).statusCode).toBe(404);
  }
});
