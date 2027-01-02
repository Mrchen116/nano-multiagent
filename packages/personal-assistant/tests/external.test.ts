import { createExternalChannels, channelConnection } from './external-channel-fixture.js';
import { expect, it, vi } from 'vitest';
import { ExternalStore } from '../src/external-store.js';
import { assertSafeLocalOutboundPath, ExternalChannels } from '../src/external.js';
import { NodeStore } from '../src/store.js';
import type { RelayInput } from '@nano/product-contracts';
import { InboxStore } from '../src/inbox.js';

it('routes external search and anchored reads to the authorized shadow while labeling cached history', async () => {
  const store = new NodeStore(':memory:', 'owner'), accepted: RelayInput[] = [], forwarded: Record<string, unknown>[] = [];
  let online = false;
  const external = createExternalChannels(':memory:', { nodeId: 'node', store,
    relay: { get ready() { return online; }, async request(_type, payload) { forwarded.push(payload); return { type: 'result', payload: { ok: true, result: { messages: [] } } }; } },
    im: async path => ({ id: path.endsWith('find-or-create') ? 'shadow' : 'mirror' }),
    receive: async input => { accepted.push(input); }
  });
  const connection = channelConnection({ config: { appId: 'app' }, send: async () => 'sent', });
  external.add('a',connection);
  try {
    await external.receive('a', { messageId: 'input', chatId: 'group', senderId: 'ou-one', senderName: 'Alice', isGroup: true, mentioned: true, time: '1000', parts: [{ type: 'text', text: '发布' }] });
    const target = accepted[0]!.conversation_id;
    expect((await external.request('conversation.query', { agent_id: 'a', action: 'read', target })).payload.result).toMatchObject({
      history_scope: 'external_cache', messages: [{ partial: { status: 'unknown' }, sender: { source_id: 'ou-one' } }],
    });
    expect((await external.request('conversation.query', { agent_id: 'a', action: 'search', target, query: '发布' })).payload.ok).toBe(false);
    online = true; await external.recover();
    await external.request('conversation.query', { agent_id: 'a', action: 'search', target, sender_source_id: 'ou-one', query: '发布' });
    expect(forwarded.at(-1)).toMatchObject({ target: 'shadow', sender_source_id: 'ou-one', query: '发布' });
    await external.request('conversation.query', { agent_id: 'a', action: 'read', target, around_message_id: 'mirror' });
    expect(forwarded.at(-1)).toMatchObject({ target: 'shadow', around_message_id: 'mirror' });
    expect((await external.request('conversation.query', { agent_id: 'a', action: 'read', target })).payload.result).toMatchObject({ messages: [{ source: { message_id: 'mirror' } }] });
    expect(external.canRecoverConversation('a',target)).toBe(true);
    external.add('a',{...connection,config:{appId:'replacement'}});
    expect(external.available('a')).toBe(true);
    expect(external.canRecoverConversation('a',target)).toBe(false);
  } finally { await external.stop(); store.close(); }
});

it('marks only the configured owner direct chat as an owner recipient, including shadow aliases', async () => {
  const store=new NodeStore(':memory:','owner'),accepted:RelayInput[]=[];
  const external=createExternalChannels(':memory:',{nodeId:'node',store,
    relay:{ready:true,request:async()=>({type:'ack',payload:{}})},
    im:async(_path,options)=>({id:`shadow-${JSON.parse(String(options?.body)).external_chat_id}`}),
    receive:async input=>{accepted.push(input);}});
  let sends=0;
  const connection=channelConnection({config:{appId:'app',ownerOpenId:'owner-openid'},send:async()=>{sends++;return 'sent';}});
  external.add('a',connection);
  try{
    for(const [id,senderId,isGroup] of [['owner','owner-openid',false],['other','other-openid',false],['group','owner-openid',true]] as const){
      await external.receive('a',{messageId:id,chatId:id,senderId,isGroup,mentioned:false,time:'1000',parts:[{type:'text',text:'hi'}]});
      const target=accepted.at(-1)!.conversation_id;
      const info=await external.request('conversation.query',{agent_id:'a',action:'info',target});
      expect(info.payload.result).toMatchObject({owner_recipient:id==='owner'});
    }
    await external.recover();
    const alias=await external.request('conversation.query',{agent_id:'a',action:'info',target:'shadow-feishu:app:dm:owner-openid'});
    expect(alias.payload.result).toMatchObject({owner_recipient:true});
    external.add('a',{...connection,config:{appId:'app',ownerOpenId:'different-owner'}});
    const stale=await external.request('conversation.query',{agent_id:'a',action:'info',target:accepted[0]!.conversation_id});
    expect(stale.payload.result).toMatchObject({owner_recipient:false});
    expect(sends).toBe(0);
  }finally{await external.stop();store.close();}
});

it('keeps external execution and confirmed sends available offline and does not resend on replay', async () => {
  const store = new NodeStore(':memory:', 'owner'); let sends = 0;
  const accepted: RelayInput[] = []; let online = false; const mirrored: Record<string, unknown>[] = []; const requests: unknown[] = [];
  const external = createExternalChannels(':memory:', { nodeId: 'node', store,
    relay: { get ready() { return online; }, async request(_type, payload) { mirrored.push(payload); return { type: 'ack', payload: { message_id: 'im-bubble' } }; } },
    im: async (path, options) => { if (!online) throw new Error('offline'); requests.push(JSON.parse(String(options?.body))); return { id: path.endsWith('find-or-create') ? 'shadow-chat' : 'shadow-input' }; }, receive: async input => { accepted.push(input); }
  });
  external.add('a', channelConnection({ config: { appId: 'app', botOpenId: 'bot', ownerOpenId: 'human' }, async send() { sends++; return 'platform-result'; } }));
  const message = { messageId: 'source', chatId: 'chat', senderId: 'human', isGroup: false, mentioned: false, time: '1000', parts: [{ type: 'text' as const, text: 'hello' }] };
  try {
    await external.receive('a', message); await external.receive('a', message);
    expect(accepted).toHaveLength(1);
    const input = accepted[0]!;
    expect(input.message.sender_user_id).toBe('human');
    const task = { agent_id: 'a', request_id: 'task-call', action: 'create', source_message_id: input.message.id, args: { conversation_id: 'shadow-chat' } };
    expect(await external.request('task_graph.command', task)).toMatchObject({ payload: { ok: false, error: { code: 'source_unavailable' } } });
    expect(mirrored).toEqual([]);
    const start = await external.request('node.streaming_delta', { node_id: 'node', kind: 'turn_start', agent_id: 'a', conversation_id: input.conversation_id, idempotency_key: 'turn', external_reply: input.metadata.external_reply });
    const tool = {id: 'native-tool', input: ['dynamic', {nested: null}], output: false, detail: {vendor: ['full', 'result']}};
    const toolFrame = {kind: 'tool_call_completed', message_id: start.payload.message_id, tool_call: tool};
    await external.request('node.streaming_delta', toolFrame); await external.request('node.streaming_delta', toolFrame);
    await expect(external.request('node.streaming_delta', {...toolFrame, tool_call: {...tool, id: 42}})).rejects.toThrow('id required');
    const complete = { kind: 'message_completed', message_id: start.payload.message_id, final_content: 'answer', delivery_status: 'completed' };
    await external.request('node.streaming_delta', complete); await external.request('node.streaming_delta', complete);
    expect(sends).toBe(1);
    const imStart = await external.request('node.streaming_delta', { kind: 'turn_start', agent_id: 'a', conversation_id: input.conversation_id, idempotency_key: 'im-triggered' });
    await external.request('node.streaming_delta', { ...complete, message_id: imStart.payload.message_id });
    expect(sends).toBe(1);
    const notice = { conversation_id: input.conversation_id, idempotency_key: 'knowledge-review', text: 'skills updated', system_notice: { source_agent_id: 'a', kind: 'self_evolution_review', updated_targets: ['skills'] } };
    await external.request('node.system_message', notice); await external.request('node.system_message', notice);
    expect(sends).toBe(2);
    store.bind({ agentId: 'a', sessionId: 'session', conversationId: input.conversation_id, ownerId: 'owner', cwd: '/tmp', revision: '1' });
    online = true; await external.recover(); await external.recover();
    expect(sends).toBe(2);
    expect(mirrored.filter(frame => frame.system_notice)).toHaveLength(1);
    expect(store.bindingFor('a', 'shadow-chat')?.sessionId).toBe('session');
    await external.request('task_graph.command', task);
    expect(mirrored).toContainEqual({ ...task, source_message_id: 'shadow-input',lifecycle_revision:1 });
    expect(await external.request('task_graph.command', { ...task, agent_id: 'other' })).toMatchObject({ payload: { ok: false, error: { code: 'source_unavailable' } } });
    expect(mirrored.filter(frame => frame.kind === 'turn_start')).toHaveLength(2);
    expect(mirrored.filter(frame => frame.kind === 'message_completed')).toHaveLength(2);
    expect(mirrored.filter(frame => frame.kind === 'tool_call_completed')).toEqual([expect.objectContaining({tool_call: tool, message_id: 'im-bubble'})]);
    await external.request('node.system_message', { ...notice, conversation_id: 'shadow-chat', idempotency_key: 'internal-review' });
    expect(sends).toBe(2);
    expect(requests).toContainEqual(expect.objectContaining({ sender_source_id: 'human', suppress_relay: true }));
  } finally { await external.stop(); store.close(); }
});

it('gives Feishu Inbox the original occurrence and the owner timezone captured at ingress', async () => {
  const store = new NodeStore(':memory:', 'owner');
  store.setOwnerTimezone('Asia/Shanghai');
  const inbox = new InboxStore(':memory:');
  let accepted: RelayInput | undefined;
  const external = createExternalChannels(':memory:', { nodeId: 'node', store,
    relay: { ready: false, async request() { throw new Error('offline'); } }, im: async () => { throw new Error('offline'); },
    receive: async input => { accepted = input; inbox.receive(input, true); }
  });
  external.add('a', channelConnection({ config: { appId: 'app', ownerOpenId: 'human' }, async send() { return 'sent'; }, }));
  const message = { messageId: 'morning', chatId: 'chat', senderId: 'human', senderName: '你', isGroup: false, mentioned: false,
    time: String(Date.parse('2026-10-14T01:00:00Z')), parts: [{ type: 'text' as const, text: '早，今天有什么安排？' }] };
  try {
    await external.receive('a', message);
    store.setOwnerTimezone('Asia/Tokyo');
    await external.receive('a', message);
    expect(inbox.read('a', 'main', 'read', { target: accepted!.conversation_id })).toMatchObject({
      messages: [{ time: '2026-10-14T09:00:00+08:00', content: [{ text: message.parts[0]!.text }] }],
    });
    expect((await external.request('conversation.query', { agent_id: 'a', action: 'read', target: accepted!.conversation_id })).payload.result).toMatchObject({
      messages: [{ created_at: '2026-10-14T09:00:00+08:00' }],
    });
  } finally { await external.stop(); inbox.close(); store.close(); }
});

it('keeps group approval values private and accepts only the bound owner on the actual card', async () => {
  const store = new NodeStore(':memory:', 'owner'); const inputs: RelayInput[] = []; let decisions = 0,updates=0; let card: unknown;
  const external = createExternalChannels(':memory:', { nodeId: 'node', store,
    relay: { ready: false, async request() { throw new Error('offline'); } }, im: async () => { throw new Error('offline'); },
    receive: async input => { inputs.push(input); }, permission: async () => { decisions++; }
  });
  external.add('a', channelConnection({ config: { appId: 'app', botOpenId: 'bot', ownerOpenId: 'owner-openid' }, async send(_chat, _text, _key, payload) { card = payload; return 'card'; }, async updateCard() {updates++;} }));
  try {
    await external.receive('a', { messageId: 'group-input', chatId: 'group', senderId: 'member', isGroup: true, mentioned: true, time: '1000', parts: [{ type: 'text', text: 'request' }] });
    const input = inputs[0]!;
    const start = await external.request('node.streaming_delta', { kind: 'turn_start', agent_id: 'a', conversation_id: input.conversation_id, idempotency_key: 'turn', external_reply: input.metadata.external_reply });
    await external.request('node.streaming_delta', { kind: 'permission_request', run_id: 'session', message_id: start.payload.message_id, permission_request: { request_id: 'request', tool_name: 'bash', reason: 'private-owner-data', tool_input: { command: 'private-owner-data' } } });
    expect(JSON.stringify(card)).not.toContain('private-owner-data');
    const action = { context: { open_message_id: 'card' }, action: { value: { request_id: 'request', decision: 'allow_once' } } };
    await external.card('a', { ...action, operator: { open_id: 'member' } }); expect(decisions).toBe(0);
    await external.card('a', { ...action, operator: { open_id: 'owner-openid' } }); expect(decisions).toBe(1);
    await external.card('a', { ...action, operator: { open_id: 'owner-openid' } }); expect(decisions).toBe(1);
    await expect(external.request('node.streaming_delta',{kind:'permission_resolved',message_id:start.payload.message_id,permission_request:{request_id:'request'},decision:'allow_once'})).resolves.toMatchObject({type:'ack'});
    expect(updates).toBe(1);
  } finally { await external.stop(); store.close(); }
});

it('never reports completed before the platform response and preserves unknown outcomes across restart', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const directory = await mkdtemp(join(tmpdir(), 'nano-external-')); const path = join(directory, 'external.sqlite3');
  const store = new NodeStore(':memory:', 'owner'); const accepted: RelayInput[] = []; const frames: Record<string, unknown>[] = [];
  let sends = 0; let rejectSend: (error: Error) => void = () => {};
  const options = { nodeId: 'node', ownerId: 'owner', store,
    relay: { ready: true, async request(_type: string, payload: Record<string, unknown>) { frames.push(payload); return { type: 'ack', payload: { message_id: 'mirror' } }; } },
    im: async (path: string) => ({ id: path.endsWith('find-or-create') ? 'shadow' : 'input' }), receive: async (input: RelayInput) => { accepted.push(input); }, permission: async () => {}, onError: () => {},
  };
  const connection = channelConnection({ config: { appId: 'app', botOpenId: 'bot' }, send() { sends++; return new Promise<string>((_resolve, reject) => { rejectSend = reject; }); } });
  let external = new ExternalChannels(path, options); external.add('a', connection);
  try {
    await external.receive('a', { messageId: 'source', chatId: 'chat', senderId: 'human', isGroup: false, mentioned: false, time: '1000', parts: [{ type: 'text', text: 'hello' }] });
    const input = accepted[0]!;
    const start = await external.request('node.streaming_delta', { kind: 'turn_start', agent_id: 'a', conversation_id: input.conversation_id, idempotency_key: 'turn', external_reply: input.metadata.external_reply });
    const tool = {id: 'native-tool', input: ['dynamic', {nested: null}], output: false, detail: {vendor: ['full', 'result']}};
    const toolFrame = {kind: 'tool_call_completed', message_id: start.payload.message_id, tool_call: tool};
    await external.request('node.streaming_delta', toolFrame); await external.request('node.streaming_delta', toolFrame);
    await expect(external.request('node.streaming_delta', {...toolFrame, tool_call: {...tool, id: 42}})).rejects.toThrow('id required');
    const complete = { kind: 'message_completed', message_id: start.payload.message_id, final_content: 'answer', delivery_status: 'completed' };
    const pending = external.request('node.streaming_delta', complete); const rejected = expect(pending).rejects.toMatchObject({ delivery: 'unknown' });
    await external.recover(); expect(frames.some(frame => frame.kind === 'message_completed')).toBe(false);
    rejectSend(new Error('platform connection lost after send')); await rejected;
    await external.recover();
    expect(frames.filter(frame => frame.kind === 'message_completed')).toEqual([expect.objectContaining({ delivery_status: 'failed', external_delivery_status: 'unknown' })]);
    await external.stop(); external = new ExternalChannels(path, options); external.add('a', connection);
    await expect(external.request('node.streaming_delta', complete)).rejects.toMatchObject({ delivery: 'unknown' });
    expect(sends).toBe(1);
  } finally { await external.stop(); store.close(); await rm(directory, { recursive: true, force: true }); }
});

it('mirrors personal inputs once for observation without blocking them on failed output projections',async()=>{
 const store=new NodeStore(':memory:','owner'),calls:{type:string;payload:any}[]=[],mirrors:string[]=[],errors:unknown[]=[];
 let received=0,sent=0,removed=0;
 let external:ExternalChannels;
 external=createExternalChannels(':memory:',{nodeId:'node',store,personalAgent:()=>true,
  relay:{ready:true,request:async(type,payload)=>{calls.push({type,payload});if(type==='node.streaming_delta')throw new Error('old output projection failed');return {type:type+'.result',payload:{ok:true,result:{allowed:true}}};}},
  im:async(path,options)=>{if(path.endsWith('find-or-create'))return {id:'shadow-chat'};const content=JSON.parse(String(options?.body)).content;mirrors.push(content);return {id:`shadow-${content}`};},
  personalDelivery:delivery=>delivery.dispatch(delivery.text),
  receive:async()=>{received++;},onError:error=>{errors.push(error);}});
 external.add('pa',channelConnection({config:{appId:'app'},send:async()=>{sent++;return 'om_actual';},reaction:async(_id,reaction)=>{if(reaction)removed++;return 'thinking';}}));
 try {
  const message={messageId:'m',chatId:'dm',senderId:'peer',isGroup:false,mentioned:false,time:'1000',parts:[{type:'text' as const,text:'first'}]};
  await external.receive('pa',message);
  expect(await external.request('agent.message',{to:'conversation:shadow-chat',from_session_id:'pa|tool_call:reply',text:'Reply'})).toMatchObject({payload:{message_id:'om_actual'}});
  await external.receive('pa',{...message,messageId:'next',parts:[{type:'text',text:'next'}]});
  await external.receive('pa',message);await external.recover();
  expect(mirrors).toEqual(['first','next']);expect(received).toBe(0);expect(sent).toBe(1);
  expect(errors.some(error=>String(error).includes('old output projection failed'))).toBe(true);
  await external.request('pa.source.admit',{agent_id:'pa',source_message_id:'external:pa:app:m',conversation_id:'external:pa:feishu:app:dm:peer'});
  expect(calls).toContainEqual({type:'pa.source.admit',payload:{agent_id:'pa',source_message_id:'shadow-first',conversation_id:'shadow-chat',lifecycle_revision:1}});
  await external.request('node.delivery_receipt',{agent_id:'pa',external_source_message_id:'shadow-first',delivery_status:'completed'});
  expect(removed).toBe(1);
 }finally{await external.stop();store.close();}
});

it('decodes only the requested external messages while keeping pending work and recent history in arrival order', () => {
  const state = new ExternalStore(':memory:');
  try {
    for (let i = 0; i < 65; i++) {
      const id = String(i), agentId = i < 60 ? 'a' : 'b';
      const message = { messageId: id, chatId: agentId, senderId: 'peer', isGroup: false, mentioned: false, parts: [], time: '1000' };
      const input: RelayInput = { agent_id: agentId, conversation_id: agentId, relay_task_id: id, idempotency_key: id, metadata: {},
        message: { id, sender_user_id: 'peer', sender_type: 'user', content: id, attachments: [] } };
      state.saveInbound(id, agentId, message, input);
      if (i !== 61) state.accept(id);
      if (i !== 59 && i !== 64) state.mirrorInput(id, i === 0 || i === 60 ? 'shared' : 'mirror-' + id);
    }
    const parse = vi.spyOn(JSON, 'parse');
    try {
      const row = state.inbound('40'), byMirror = state.inboundByMirror('shared', 'b');
      const admissions = state.pendingAdmissions(), mirrors = state.pendingMirrors(), history = state.recentInbound('a');
      expect(parse.mock.calls.filter(([body]) => body.startsWith('{"message":'))).toHaveLength(54);
      expect(row?.id).toBe('40');
      expect(byMirror?.id).toBe('60');
      expect(admissions).toEqual([{ id: '61', agentId: 'b' }]);
      expect(mirrors.map(row => row.id)).toEqual(['59', '64']);
      expect(history.map(row => row.id)).toEqual(Array.from({ length: 50 }, (_, i) => String(i + 10)));
    } finally { parse.mockRestore(); }
  } finally { state.close(); }
});

it('describes selected external targets in chat order with aliases, deduplication and Agent scope', async () => {
  const store=new NodeStore(':memory:','owner');
  const external=createExternalChannels(':memory:',{nodeId:'n',store,
    relay:{ready:false,request:async()=>({type:'result',payload:{ok:true,result:{forwarded:true}}})},
    im:async()=>({}),onError:error=>{throw error;}});
  const state=(external as unknown as {state:ExternalStore}).state;
  for (const [id,agentId] of [['first','a'],['second','a'],['other','b']]) state.saveChat({id,agentId,appId:'app',chatId:id,sourceId:id,isGroup:true,shadowId:'shadow-'+id});
  const query=(payload:Record<string,unknown>)=>external.request('conversation.query',{agent_id:'a',...payload});
  try {
    expect((await query({action:'describe',targets:['shadow-second','first','second']})).payload.result).toMatchObject({conversations:[{id:'first'},{id:'second'}]});
    expect((await query({action:'describe',targets:[]})).payload.result).toEqual({conversations:[]});
    expect((await query({action:'describe',targets:['other']})).payload.result).toEqual({forwarded:true});
    expect((await query({action:'info',target:'conversation:first'})).payload.result).toMatchObject({id:'first'});
    expect((await query({action:'info',target:'shadow-first'})).payload.result).toMatchObject({id:'first'});
    expect((await query({action:'info',target:'conversation:shadow-first'})).payload.result).toEqual({forwarded:true});
  } finally {await external.stop();store.close();}
});

it('sets a Global Feishu receipt after model delivery and replaces it only on read', async () => {
  const store = new NodeStore(':memory:', 'owner');
  const inbox = new InboxStore(':memory:');
  const reactions = vi.fn(async (_messageId: string, prior?: string, emoji?: string) => prior ? undefined : `reaction-${emoji}`);
  const external = createExternalChannels(':memory:', {
    nodeId: 'node', store, globalAgent: () => true,
    relay: { ready: false, request: async () => { throw new Error('Center unavailable'); } },
    im: async () => { throw new Error('Center unavailable'); },
    receive: async input => { inbox.acceptRelay(input, true); },
  });
  external.add('a', channelConnection({
    config: { appId: 'app' }, reaction: reactions, send: async () => 'reply',
  }));
  try {
    await external.receive('a', {
      messageId: 'message', chatId: 'chat', senderId: 'human', isGroup: false, mentioned: false,
      time: '1000', parts: [{type: 'text', text: 'hello'}],
    });
    expect(reactions).not.toHaveBeenCalled();
    const received = inbox.pendingRelays('feishu')[0]!;
    expect(received.status).toBe('accepted');
    const deliver = (status: string) => external.request('node.delivery_receipt', {
      relay_task_id: received.input.relay_task_id, delivery_status: status,
    });
    await deliver(received.status);
    inbox.confirmRelay(received.input.relay_task_id, received.status);
    expect(reactions).not.toHaveBeenCalled();
    inbox.notification('a','main','inbox-wake:a:1',snapshot=>JSON.stringify(snapshot));
    inbox.deliverNotifications('a','main',['inbox-wake:a:1']);
    await deliver('sent');
    inbox.confirmRelay(received.input.relay_task_id,'sent');
    expect(reactions.mock.calls).toEqual([['message', undefined, 'CRY']]);

    const page = inbox.read('a', 'main', 'read', {target: received.input.conversation_id});
    expect(inbox.commitRead('main', 'read', [{type: 'text', text: JSON.stringify(page)}], false, 1)).toBe(true);
    inbox.projectReadReceipts([{sessionId:'main',callId:'read'}]);
    const read = inbox.pendingRelays('feishu')[0]!;
    expect(read.status).toBe('read');
    await deliver(read.status);
    await deliver('completed');
    await deliver('read');
    expect(reactions.mock.calls).toEqual([
      ['message', undefined, 'CRY'], ['message', 'reaction-CRY'], ['message', undefined, 'Get'],
    ]);
  } finally { await external.stop(); inbox.close(); store.close(); }
});

it('uses the final chat trigger even if a shared shadow placeholder opened on the other channel', async () => {
  const store=new NodeStore(':memory:','owner');
  const sent:string[]=[];
  const accepted:RelayInput[]=[];
  const external=createExternalChannels(':memory:',{nodeId:'n',store,
    relay:{ready:false,request:async()=>({type:'ack',payload:{}})},im:async()=>({}),
    receive:async item=>{accepted.push(item);}});
  external.add('a',channelConnection({config:{appId:'app',ownerOpenId:'owner'},send:async(_chat,text)=>{sent.push(text);return 'sent';}}));
  try {
    await external.receive('a',{chatId:'chat',messageId:'source',isGroup:false,senderId:'owner',mentioned:false,time:'1',parts:[{type:'text',text:'question'}]});
    const source=accepted[0]!;
    for(const [id,first,last] of [['web-first',undefined,source.metadata.external_reply],['feishu-first',source.metadata.external_reply,null]]){
      const start=await external.request('node.streaming_delta',{kind:'turn_start',agent_id:'a',idempotency_key:id,conversation_id:source.conversation_id,external_reply:first});
      await external.request('node.streaming_delta',{kind:'message_completed',message_id:start.payload.message_id,final_content:id,external_reply:last});
    }
    expect(sent).toEqual(['web-first']);
  } finally {await external.stop();store.close();}
});

it('isolates failing mirrorInput rows in flush(), settles deterministic 4xx rejections without faking mirror IDs, and preserves transient retries', async () => {
  const store = new NodeStore(':memory:', 'owner');
  const errors: unknown[] = [];
  const mirroredMessages: string[] = [];
  let failTransient = true;
  let deadCalls = 0;

  const external = createExternalChannels(':memory:', {
    nodeId: 'node',
    store,
    relay: {
      ready: true,
      async request(_type, payload) {
        if (payload.kind === 'turn_start') return { type: 'ack', payload: { message_id: 'im_out_1' } };
        return { type: 'ack', payload: {} };
      },
    },
    im: async (path, options) => {
      if (path.endsWith('find-or-create')) {
        const body = JSON.parse(String(options?.body));
        return { id: `shadow_${body.external_chat_id}` };
      }
      const body = JSON.parse(String(options?.body));
      if (body.content === 'bad-415') {
        deadCalls++;
        throw new Error('IM request failed (415): Unsupported media payload');
      }
      if (body.content === 'transient-503' && failTransient) {
        throw new Error('IM request failed (503): Upstream unavailable');
      }
      mirroredMessages.push(body.content);
      return { id: `mirror_${body.content}` };
    },
    receive: async () => {},
    onError: err => { errors.push(err); },
  });

  external.add('a', channelConnection({ config: { appId: 'app', botOpenId: 'bot', ownerOpenId: 'owner' }, send: async () => 'sent' }));
  try {
    await external.receive('a', { messageId: 'm_bad', chatId: 'c1', senderId: 'u1', isGroup: false, mentioned: false, time: '1000', parts: [{ type: 'text', text: 'bad-415' }] });
    await external.receive('a', { messageId: 'm_trans', chatId: 'c2', senderId: 'u2', isGroup: false, mentioned: false, time: '1001', parts: [{ type: 'text', text: 'transient-503' }] });
    await external.receive('a', { messageId: 'm_good', chatId: 'c3', senderId: 'u3', isGroup: false, mentioned: false, time: '1002', parts: [{ type: 'text', text: 'good-ok' }] });
    // Transient 503 still surfaces via recover()/flush() rejection without head-of-line blocking m_good!
    await expect(external.recover()).rejects.toThrow('503');

    // Neither 415 nor 503 blocked m_good!
    expect(mirroredMessages).toEqual(['good-ok']);
    expect(deadCalls).toBe(1);
    expect(errors.length).toBeGreaterThanOrEqual(2);

    // Deterministic 415 must NOT fabricate a fake mirror ID in task_graph.command, and must NOT retry on subsequent recover().
    const badTask = await external.request('task_graph.command', {
      agent_id: 'a',
      request_id: 'req_1',
      action: 'create',
      source_message_id: 'external:a:app:m_bad',
      args: {},
    });
    expect(badTask.payload).toMatchObject({ ok: false, error: { code: 'source_unavailable' } });

    failTransient = false;
    await external.recover();
    expect(deadCalls).toBe(1);
    expect(mirroredMessages).toEqual(['good-ok', 'transient-503']);
  } finally {
    await external.stop();
    store.close();
  }
});

it('preserves Feishu inline data:image/ text-image order on platform while staging/pruning shadow blobs, localizes approval cards, and recognizes Feishu @Bot commands', async () => {
  const { parseFeishuMessage } = await import('@nano/channels');
  const { controlText } = await import('../src/attention.js');
  const samplePngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

  const store = new NodeStore(':memory:', 'owner');
  const admitted: RelayInput[] = [];
  const feishuSends: { text: string; card?: Record<string, unknown>; images?: { data: Buffer; mediaType: string }[] }[] = [];
  const cardUpdates: Record<string, unknown>[] = [];
  const shadowCompleted: Record<string, unknown>[] = [];
  let imImageUploads = 0;

  const external = createExternalChannels(':memory:', {
    nodeId: 'node',
    store,
    relay: {
      ready: true,
      async request(_type, payload) {
        if (payload.kind === 'turn_start') return { type: 'ack', payload: { message_id: 'im_bubble_1' } };
        if (payload.kind === 'message_completed') shadowCompleted.push(payload);
        return { type: 'ack', payload: {} };
      },
    },
    im: async path => {
      if (path.endsWith('find-or-create')) return { id: 'shadow_feishu_grp' };
      if (path.includes('/images?')) {
        imImageUploads++;
        return { url: `/im/v1/conversations/shadow_feishu_grp/images/img_${imImageUploads}`, content_type: 'image/png', file_name: 'inline-1.png' };
      }
      if (path.startsWith('/im/v1/uploads')) {
        return { url: '/im/v1/conversations/shadow_feishu_grp/attachments/in_1', content_type: 'image/png', file_name: 'in.png' };
      }
      return { id: 'shadow_msg' };
    },
    receive: async input => { admitted.push(input); },
    permission: async () => {},
  });

  external.add('a', channelConnection({
    config: { appId: 'app', botOpenId: 'ou_bot', ownerOpenId: 'ou_owner' },
    image: async () => ({ data: Buffer.from(samplePngBase64, 'base64'), mediaType: 'image/png' }),
    send: async (_chatId, text, _op, card, images) => {
      feishuSends.push({ text, card, images });
      return `om_${feishuSends.length}`;
    },
    updateCard: async (_msgId, card) => { cardUpdates.push(card); },
  }));

  const state = (external as unknown as { state: ExternalStore }).state;
  const imageSpy = vi.spyOn(state, 'image');

  try {
    // 1. Feishu group @Bot /stop via parseFeishuMessage preserves original text and resolves controlText() === '/stop'
    const parsedStop = parseFeishuMessage({
      sender: { sender_type: 'user', sender_id: { open_id: 'ou_owner' } },
      message: {
        message_id: 'm_grp_img',
        chat_id: 'oc_grp',
        chat_type: 'group',
        message_type: 'post',
        create_time: '1000',
        mentions: [{ key: '@_user_1', name: 'Nano Bot', id: { open_id: 'ou_bot' } }],
        content: JSON.stringify({
          zh_cn: { content: [[{ tag: 'text', text: '@_user_1 /compact 保留进展' }, { tag: 'img', image_key: 'img_in_1' }]] },
        }),
      },
    }, 'ou_bot')!;
    await external.receive('a', parsedStop);
    await external.recover();

    expect(admitted).toHaveLength(1);
    expect(admitted[0]!.message.content).toBe('@Nano Bot /compact 保留进展');
    expect(controlText(admitted[0]!)).toBe('/compact 保留进展');
    // Inbound image was loaded once to upload to IM shadow, not re-read during admitInput metadata check.
    expect(imageSpy).toHaveBeenCalledTimes(1);
    // Settled inbound external:<agent>:* staging BLOB is released after IM mirroring (unified with refactor-1057) while preserving lightweight metadata mapping.
    expect(state.imageMeta('external:a:app:m_grp_img:img_in_1', 'a')).toMatchObject({ mediaType: 'image/png', blobReleased: true });

    // 2. Feishu inline data:image/ reply preserves inline markdown for Feishu post (no split standalone images) and prunes external:out:% once mirrored!
    const turn = await external.request('node.streaming_delta', {
      kind: 'turn_start',
      agent_id: 'a',
      conversation_id: admitted[0]!.conversation_id,
      idempotency_key: 'turn_inline_feishu',
      external_reply: admitted[0]!.metadata.external_reply,
    });
    const outId = String(turn.payload.message_id);

    await external.request('node.streaming_delta', {
      kind: 'permission_request',
      message_id: outId,
      run_id: 'run_1',
      permission_request: { request_id: 'req_loc_1', tool_name: 'bash', reason: 'test' },
    });
    const cardResp = await external.card('a', {
      operator: { open_id: 'ou_owner' },
      context: { open_message_id: 'om_1' },
      action: { value: { request_id: 'req_loc_1', decision: 'allow_once' } },
    }) as { card: { data: Record<string, unknown> } };
    expect(JSON.stringify(cardResp.card.data)).toContain('审批已结束：已允许');
    expect(JSON.stringify(cardResp.card.data)).not.toContain('allow_once');

    await external.request('node.streaming_delta', {
      kind: 'permission_resolved',
      message_id: outId,
      request_id: 'req_loc_1',
      decision: 'deny',
    });
    expect(JSON.stringify(cardUpdates.at(-1))).toContain('审批已结束：已拒绝');
    expect(JSON.stringify(cardUpdates.at(-1))).not.toContain('deny');

    const inlineMarkdown = `第一段分析\n\n![趋势图](data:image/png;base64,${samplePngBase64})\n\n第二段结论`;
    await external.request('node.streaming_delta', {
      kind: 'message_completed',
      message_id: outId,
      final_content: inlineMarkdown,
      delivery_status: 'completed',
    });
    await external.recover();

    const finalFeishuSend = feishuSends.at(-1)!;
    expect(finalFeishuSend.text).toBe(inlineMarkdown);
    expect(finalFeishuSend.images).toBeUndefined();

    // Shadow IM received cleaned text + uploaded attachment, and outbound external:out:% staging BLOB was deleted!
    expect(imImageUploads).toBe(1);
    expect(shadowCompleted.at(-1)).toMatchObject({
      final_content: '第一段分析\n\n第二段结论',
      attachments: [{ url: '/im/v1/conversations/shadow_feishu_grp/images/img_1', content_type: 'image/png', file_name: 'inline-1.png' }],
    });
    expect(state.imageMeta('external:out:turn_inline_feishu:inline:0', 'a')).toBeUndefined();
  } finally {
    imageSpy.mockRestore();
    await external.stop();
    store.close();
  }
});

it('retains the approval and multi-agent operation timeout through the external channel adapter',async()=>{
  const store=new NodeStore(':memory:','owner');
  const request=vi.fn(async()=>({type:'pa.operation.result',payload:{ok:true,result:{}}}));
  const channels=createExternalChannels(':memory:',{nodeId:'n',store,relay:{ready:true,request},im:async()=>({})});
  try{
    await channels.request('pa.operation',{agent_id:'a',action:'request'},{timeoutMs:90000});
    expect(request).toHaveBeenCalledWith('pa.operation',expect.objectContaining({agent_id:'a'}),{timeoutMs:90000});
  }finally{await channels.stop();store.close();}
});

it('resumes the original provider destination once with the exact approved text',async()=>{
  const store=new NodeStore(':memory:','owner'),received:RelayInput[]=[],sent:string[]=[],mirrored:unknown[]=[];
  const external=createExternalChannels(':memory:',{nodeId:'node',store,
    relay:{ready:true,async request(type,payload){mirrored.push(payload);return {type,payload:{ok:true}};}},
    im:async(path,options)=>{mirrored.push(options?.body);return {id:path.endsWith('find-or-create')?'shadow':'mirror'};},
    receive:async input=>{received.push(input);}});
  external.add('a',channelConnection({config:{appId:'app'},send:async(_,text)=>{sent.push(text);return 'receipt';}}));
  const input={messageId:'first',chatId:'chat',senderId:'recipient',isGroup:false,mentioned:true,time:'1000',parts:[{type:'text' as const,text:'hello'}]};
  try{
    await external.receive('a',input);
    await external.recover();
    const {transport}=external.approvalDestination('a','shadow')!;
    const approved={transport,content:'Hello https://example.org/register?invite=ABCD-2345',attachment_snapshots:[]};
    await expect(external.resumeApproved('a','shadow','old',1,{...approved,transport:{...transport,destination:{...transport.destination,chat_id:'changed'}}})).rejects.toThrow();
    expect(sent).toHaveLength(0);
    expect(await external.resumeApproved('a','shadow','op',1,approved)).toEqual('receipt');
    await expect(external.resumeApproved('a','shadow','op',1,approved)).rejects.toThrow();
    expect(sent).toEqual([approved.content]);
    await external.receive('a',{...input,messageId:'echo',parts:[{type:'text',text:sent[0]+'&team=demo，收到 ABCD-2345'}]});
    await external.recover();
    expect(JSON.stringify(mirrored)).toContain(approved.content);
    expect(JSON.stringify(received)).toContain(approved.content);
  }finally{await external.stop();store.close();}
});

it('rejects Windows named pipes and reserved DOS device paths before staging outbound files', () => {
  for (const blocked of [
    '\\\\.\\pipe\\nano-test',
    '//./COM1',
    '\\/./pipe/nano-test',
    '/\\.\\pipe\\nano-test',
    '/\\?\\pipe\\nano-test',
    '\\\\?\\pipe\\nano-test',
    '\\\\?\\GLOBALROOT\\Device\\ConDrv',
    '\\\\?\\Mailslot\\nano-test',
    '\\\\localhost\\pipe\\nano-test',
    '\\\\localhost\\\\pipe\\nano-test',
    '\\\\127.0.0.1\\pipe\\nano-test',
    '\\\\127.0.0.1///pipe/nano-test',
    '//localhost/pipe/nano-test',
    '\\\\?\\UNC\\localhost\\pipe\\nano-test',
    '\\\\localhost\\mailslot\\nano-test',
    'C:\\Users\\alice\\CON',
    'C:\\Users\\alice\\con.txt',
    'C:\\Users\\alice\\NUL:stream',
    'C:\\Users\\alice\\aux .png',
  ]) {
    expect(() => assertSafeLocalOutboundPath(blocked, 'win32')).toThrow(/regular local file path/i);
  }
  for (const allowed of [
    'C:\\Users\\alice\\report.pdf',
    '\\\\?\\C:\\Users\\alice\\report.pdf',
    '\\\\server\\share\\report.pdf',
    '\\\\?\\UNC\\server\\share\\report.pdf',
    'C:\\Users\\alice\\console.log',
  ]) {
    expect(assertSafeLocalOutboundPath(allowed, 'win32')).toBe(allowed);
  }
  expect(assertSafeLocalOutboundPath('/tmp/con.txt', 'linux')).toBe('/tmp/con.txt');
});
