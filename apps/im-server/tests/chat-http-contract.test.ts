import { registerActiveUser } from './helpers/team-fixture.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { chatRequest, type ChatRequest } from '@nano/product-contracts/im-chat-http';
import { createServer } from '../src/server.js';

it('sends chat operations through the current IM listener and checks their actual message, access and failure responses', async () => {
  const dir = await mkdtemp(join(tmpdir(),'nano-chat-wire-'));
  const app = await createServer({dbPath:join(dir,'im.db'),publicUrl:'http://127.0.0.1',jwtSecret:'test-only'});
  try {
    const base = await app.listen({host:'127.0.0.1',port:0});
    const alice = await registerActiveUser(app.im.identity, 'alice','alice-password','Alice');
    const bob = await registerActiveUser(app.im.identity, 'bob','bob-password','Bob');

    function send<T>(request:ChatRequest<T>, token = alice.access_token) {
      const headers = new Headers(request.init.headers);
      headers.set('Authorization','Bearer '+token);
      return fetch(base + request.path,{...request.init,headers});
    }
    async function read<T>(request:ChatRequest<T>, token?:string) {
      const res = await send(request,token);
      expect(res.ok,request.path+' returned '+res.status).toBe(true);
      return request.decode(await res.json());
    }
    const actor = {type:'user' as const,id:alice.user.id};
    const directory = await read(chatRequest('listContacts',{query:{q:'bob',kind:'human'}}));
    expect(directory.items.map(contact=>contact.user_id)).toEqual([bob.user.id]);
    const person = await read(chatRequest('getContact',{params:{user_id:bob.user.id}}));
    expect(person).toMatchObject({kind:'human',username:'bob',avatar_version:null});
    expect((await send(chatRequest('getContact',{params:{user_id:'missing'}}))).status).toBe(404);
    app.im.identity.run("INSERT INTO users(id,username,display_name,owner_id,created_at) VALUES('unbound-user','agent:unbound','Unbound',?,'now')",alice.user.id);
    app.im.identity.run("INSERT INTO agent_profiles(agent_id,owner_id,display_name,created_at,updated_at) VALUES('unbound',?,'Unbound','now','now')",alice.user.id);
    const unbound = await read(chatRequest('getContact',{params:{user_id:'unbound-user'}}));
    expect(unbound).toMatchObject({kind:'agent',agent_id:'unbound',node_name:null,status:'offline'});
    const profile = await read(chatRequest('getPerson',{params:{user_id:alice.user.id}}), bob.access_token);
    expect(profile).toMatchObject({person:{username:'alice'},agents:[{agent_id:'unbound'}]});
    const room = await read(chatRequest('createConversation',{body:{title:'Wire room',type:'group',participants:[actor],visibility:'private'}}));
    const params = {conversation_id:room.id};
    expect((await send(chatRequest('getConversation',{params}),bob.access_token)).status).toBe(404);
    expect((await read(chatRequest('updateConversation',{params,body:{title:'Updated'}}))).title).toBe('Updated');
    const msg = await read(chatRequest('createMessage',{params,body:{sender:actor,content:'wire message',attachments:[],timezone:'UTC'}},{headers:{'Idempotency-Key':'one-send'}}));
    expect(msg).toMatchObject({content:'wire message',sender_user_id:alice.user.id});
    const attempt = await read(chatRequest('lookupMessageAttempt',{params:{...params,key:'one-send'}}));
    expect(attempt.id).toBe(msg.id);
    const detail = await read(chatRequest('getMessageDetail',{params:{...params,message_id:msg.id}}));
    expect(detail.message.id).toBe(msg.id);
    const known = chatRequest('reconcileReadHistory',{params,body:{message_ids:[msg.id]}});
    expect(await read(known)).toMatchObject({access:'member',items:[{id:msg.id,message:{id:msg.id,text:'wire message'}}]});
    const withAuthor = chatRequest('reconcileReadHistory',{params,body:{message_ids:[msg.id]}},
      {headers:{'x-crewden-history-author':'1'}});
    expect((await read(withAuthor)).items[0].message).toMatchObject({sender_user_id:alice.user.id,sender_type:'user'});
    const denied = await send(withAuthor, bob.access_token);
    expect(denied.status).toBe(404);
    expect(await denied.json()).toMatchObject({detail:{code:'read_history_conversation_unavailable'}});
    const oldRoute = await send({...known,path:known.path + '/missing'});
    expect(oldRoute.status).toBe(404);
    expect(await oldRoute.json()).toEqual({detail:'not found'});
    expect((await send(known, 'expired-credential')).status).toBe(401);
    expect((await read(chatRequest('listMessages',{params,query:{limit:1}}))).items).toMatchObject([{type:'message',message:{id:msg.id}}]);
    expect((await read(chatRequest('markConversationRead',{params,body:{last_read_message_id:msg.id}}))).unread_count).toBe(0);
    const hits = await read(chatRequest('searchMessages',{query:{q:'wire message',kind:'group'}}));
    expect(hits.messages.map(m=>m.message_id)).toContain(msg.id);
    expect((await send(chatRequest('forkConversation',{params,body:{fork_message_id:msg.id}}))).status).toBe(400);
    const result = await send(chatRequest('deleteConversation',{params}));
    expect(result.status).toBe(204);
    expect(await result.text()).toBe('');
    // A broken public projection still traverses the real route and its success validator.
    vi.spyOn(app.im.messaging,'conversations').mockReturnValue([{id:'broken',title:'Missing required fields'}]);
    expect((await send(chatRequest('listConversations',{query:{}}))).status).toBe(500);
  } finally {
    vi.restoreAllMocks();
    await app.close();
    await rm(dir,{recursive:true,force:true});
  }
},45_000);
