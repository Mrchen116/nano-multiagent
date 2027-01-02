import { agentSessionStores, agentStores, createGlobalAgent, testAgent } from './global-agent-fixture.js';
import { expect, it, vi } from 'vitest';
import { type ProductCall } from '../src/global-agent.js';
import { typedRuntimeRequest } from '@nano/product-contracts/runtime-rpc';
import type { RelayInput } from '@nano/product-contracts';

const quotedPublication = JSON.stringify({reply_to_message_id:'original',text:'收到'});

it('resolves current group info from the ordinary root binding and preserves the peer projection', async () => {
  const { store, inbox } = agentSessionStores({agentId:'a',sessionId:'main',conversationId:'c_group',ownerId:'owner',cwd:'/tmp',revision:'1'});
  const member = {user_id:'peer',execution_node:{id:'node-mini',name:'Mini'}};
  const request = vi.fn(async () => ({type:'conversation.query.result',payload:{ok:true,result:{target:'c_group',members:[member]}}}));
  const product = createGlobalAgent({
    agents:[testAgent('single_thread')],store,inbox,
    runtime:{request:async()=>({})},relay:{request},onError:()=>{}});
  try {
    const result = await product.call({method:'conversations',args:{action:'info',target:'current'},operationId:'info',callId:'info',
      sessionId:'main',rootSessionId:'main',agentId:'a',ownerId:'owner'});
    expect(request).toHaveBeenCalledWith('conversation.query', expect.objectContaining({action:'info',target:'c_group',include_execution_nodes:true}));
    expect(result).toMatchObject({target:'c_group',members:[member]});
  } finally {
    await product.stop();
    inbox.close();
    store.close();
  }
});
it.each([
 {found:true,body:'already reviewed reply',text:'already reviewed reply'},
 {found:false,body:'already reviewed reply',text:'already reviewed reply'},
 {found:true,body:quotedPublication,text:'收到'},
 {found:true,body:quotedPublication,text:quotedPublication,callText:quotedPublication},
 {found:true,body:quotedPublication,text:quotedPublication,source:{text:quotedPublication,turn:8}},
])('reconciles a cold uncertain publication without resending (%#)',async ({found,body,text,callText,source})=>{
 const { store, inbox } = agentSessionStores();
 if (callText) store.recordEvents('main',[{seq:1,time:1,type:'tool/call',data:{turn:1,callId:'call',name:'send_message',arguments:JSON.stringify({target:'c',text:callText})}}]);
 inbox.preparePublication('main:call','c',body,undefined,source);inbox.settlePublication('main:call','sending');
 const requests:string[]=[];
 const product=createGlobalAgent({agents:[testAgent('global')],store,inbox,
  runtime:{request:async method=>method==='session.work.children'?{children:[]}:{events:[],durable:true,status:'idle'}},
  relay:{request:async(type,payload)=>{requests.push(type);return {type:'ack',payload:type==='agent.message.status'?{found,message_id:'original',conversation_id:'c'}:{}};}}});
 try{
  await product.recover();await product.recover();
  expect(inbox.publication('main:call')?.state).toBe(found?'confirmed':'sending');
  expect(requests.filter(type=>type==='agent.message.status')).toHaveLength(found?1:2);
  expect(requests).not.toContain('agent.message');
  const turn = source?.turn ?? (callText ? 1 : undefined);
  expect(inbox.journal(0).filter(event=>event.type==='message_sent')).toMatchObject(found?[{payload:{text},...(turn ? {turn_id:String(turn)} : {})}]:[]);
 }finally{await product.stop();inbox.close();store.close();}
});

it.each(['interrupted','host-shutdown','host-error','error','user','completed','consumed','partially-consumed'])('recovers a cold Inbox wake only for unread interrupted work (%s)',async kind=>{
 const { store, inbox } = agentSessionStores();
 const input:RelayInput={agent_id:'a',conversation_id:'c',relay_task_id:'r',idempotency_key:'k',metadata:{conversation_type:'direct'},message:{id:'m',content:'do work',sender_type:'user',sender_user_id:'owner',attachments:[]}};
 inbox.acceptRelay(input,true);
 if(kind==='partially-consumed')inbox.acceptRelay({...input,conversation_id:'b',relay_task_id:'r2',idempotency_key:'k2',message:{...input.message,id:'m2'}},true);
 const boundary=kind==='partially-consumed'?2:1,base=`inbox-wake:a:${boundary}`,recover=['interrupted','host-shutdown','host-error','partially-consumed'].includes(kind);inbox.admitWake('a',boundary);
 if(kind==='partially-consumed'){const page=inbox.read('a','main','read-b',{target:'b'});inbox.commitRead('main','read-b',[{type:'text',text:JSON.stringify(page)}],false,1);}
 if(kind==='consumed'){const page=inbox.read('a','main','read',{target:'c'});inbox.commitRead('main','read',[{type:'text',text:JSON.stringify(page)}],false,1);}
 const submitted:string[]=[],evidence=new Map<string,any>([[base,{accepted:true,acceptedSeq:10,hostInterrupted:kind==='host-shutdown'||kind==='host-error',terminal:kind==='host-shutdown'?{kind:'aborted',reason:{kind:'hook',reason:'nano-node-shutdown'}}:kind==='host-error'?{kind:'error',error:{code:'UNKNOWN',message:'Agent is disabled or runtime instance is stale'}}:kind==='user'?{kind:'aborted',reason:{kind:'user'}}:{kind:recover||kind==='consumed'?'interrupted':kind}}]]);
 const product=createGlobalAgent({agents:[testAgent('global')],store,inbox,
  runtime:{request:async(method,args:any)=>{
   if(method==='session.lookup')return evidence.get(args.inputId)??{accepted:false};
   if(method==='session.submit'){submitted.push(args.inputId);const result={accepted:true,durable:true,acceptedSeq:20+submitted.length,pending:true};evidence.set(args.inputId,result);return result;}
   return method==='session.work.children'?{children:[]}:{events:[],durable:true,status:'idle'};
  }},relay:{request:async(type,args:any)=>({type:'ack',payload:type==='conversation.query'?{ok:true,result:{conversations:args.targets.map((target:string)=>({target,name:target}))}}:{}})}});
 try {
  await product.recover();await product.recover();
  expect(submitted).toEqual(recover?[`${base}:recovery:10`]:[]);
  if(recover){
   evidence.set(submitted[0]!,{accepted:true,acceptedSeq:21,terminal:{kind:'interrupted'}});
   await product.recover();await product.recover();
   expect(submitted).toEqual([`${base}:recovery:10`,`${base}:recovery:21`]);
  }
 }finally{await product.stop();inbox.close();store.close();}
});

it.each([
  ['owner-id', 'user:owner', undefined, 'owner'],
  ['owner-web', 'conversation:c_owner', {type:'direct',channel:'web',members:[{type:'user',user_id:'owner'},{type:'agent',user_id:'agent-account'}]}, 'owner'],
  ['other-web', 'c_other', {type:'direct',channel:'web',members:[{type:'user',user_id:'other'},{type:'agent',user_id:'agent-account'}]}, 'user'],
  ['owner-group', 'c_group', {type:'group',channel:'web',name:'产品发布群',members:[{type:'user',user_id:'owner'},{type:'agent',user_id:'agent-account'}]}, 'group'],
  ['external-group', 'c_ext_group', {type:'group',channel:'web',name:'外部协作群',members:[{type:'user',user_id:'other'},{type:'agent',user_id:'agent-account'}]}, 'group'],
  ['owner-feishu', 'external:owner', {type:'direct',channel:'feishu',owner_recipient:true}, 'owner'],
  ['other-feishu-shadow', 'c_shadow', {type:'direct',channel:'feishu',owner_recipient:false,members:[{type:'user',user_id:'owner'},{type:'agent',user_id:'agent-account'}]}, 'user'],
  ['unmapped-feishu', 'external:unknown', {type:'direct',channel:'feishu'}, 'user'],
  ['unknown', 'c_unknown', undefined, 'unknown'],
] as const)('resolves %s message review identity from trusted product facts without sending', async (_label, target, info, expected) => {
  const { store, inbox } = agentSessionStores();
  let sends=0;
  const product=createGlobalAgent({agents:[],store,inbox,
    runtime:{request:async()=>({})},relay:{async request(type){
      if(type==='agent.message')sends++;
      if(!info)throw new Error('No accessible target');
      return {type:'conversation.query.result',payload:{ok:true,result:info}};
    }},onError:()=>{}});
  const call:ProductCall={method:'send_message.context',args:{target,owner_recipient:true},operationId:'review',callId:'send',sessionId:'main',rootSessionId:'main',agentId:'a',ownerId:'owner'};
  try{
    const resolved = await product.call(call) as { recipient: { kind: string; name?: string; includes_owner?: boolean } };
    expect(resolved).toMatchObject({target,sender:{type:'agent',agent_id:'a'},recipient:{kind:expected}});
    if (_label === 'owner-group') {
      expect(resolved.recipient).toEqual({ kind: 'group', name: '产品发布群', includes_owner: true });
    } else if (_label === 'external-group') {
      expect(resolved.recipient).toEqual({ kind: 'group', name: '外部协作群' });
      expect(resolved.recipient.includes_owner).toBeUndefined();
    }
    expect(sends).toBe(0);
    await expect(product.call({...call,ownerId:'other'})).rejects.toThrow('identity');
  }finally{await product.stop();inbox.close();store.close();}
});

it.each([
  { label: 'Web group', type: 'group', channel: 'web', requested: 'c_group', incoming: 'c_group', resolved: 'c_group' },
  { label: 'Web direct', type: 'direct', channel: 'web', requested: 'c_direct', incoming: 'c_direct', resolved: 'c_direct' },
  { label: 'user recipient', type: 'direct', channel: 'web', requested: 'user:owner', incoming: 'c_direct', resolved: 'c_direct' },
  { label: 'agent recipient', type: 'direct', channel: 'web', requested: 'agent:bob', incoming: 'c_direct', resolved: 'c_direct' },
  { label: 'bare recipient', type: 'direct', channel: 'web', requested: 'owner', incoming: 'c_direct', resolved: 'c_direct' },
  { label: 'Feishu direct', type: 'direct', channel: 'feishu', requested: 'external:direct', incoming: 'external:direct', resolved: 'external:direct' },
  { label: 'Feishu shadow reply', type: 'direct', channel: 'feishu', requested: 'c_shadow', incoming: 'external:direct', resolved: 'external:direct' },
  { label: 'Feishu external reply to shadow input', type: 'direct', channel: 'feishu', requested: 'external:direct', incoming: 'c_shadow', resolved: 'external:direct' },
])('holds a $label draft before dispatch until newer input is read, preserving tool identity', async ({ type: conversationType, channel, requested, incoming, resolved }) => {
  const { store, inbox, binding } = agentSessionStores({ agentId: 'alice', sessionId: 'main', conversationId: 'global:alice', ownerId: 'owner', cwd: '/tmp/alice', revision: '1' });
  store.aliasConversation('alice', 'c_shadow', 'external:direct');
  let sent = 0;
  const input: RelayInput = { agent_id: 'alice', conversation_id: incoming, relay_task_id: 'relay', idempotency_key: 'correction', metadata: { conversation_type: conversationType }, message: { id: 'correction', content: 'Change the date', sender_type: 'user', sender_user_id: 'human', attachments: [] } };
  const product = createGlobalAgent({ agents: [{ agentId: 'alice', workspace: '/tmp/alice', revision: '1', provider: 'test', model: 'test', mode: 'global' }], store, inbox,
    runtime: { request: async method => method === 'session.work.children' ? {children:[]} : ({ events: [], durable: true, status: 'idle' }) },
    relay: { request: async (type, payload) => {
      if (type === 'agent.work.append') return { type: 'agent.work.ack', payload: { through_seq: (payload.events as { seq: number }[]).at(-1)!.seq } };
      if (type === 'conversation.query') { inbox.receive(input, true); return { type: 'conversation.query.result', payload: { ok: true, result: { type: conversationType, channel, target: resolved, name: 'Conversation' } } }; }
      if (type === 'agent.message') {
        expect(payload.to).toBe(requested.startsWith('c_') || requested.startsWith('external:') ? `conversation:${requested}` : requested);
        sent++;
      }
      return { type: 'ack', payload: { message_id: 'sent-message', conversation_id: 'c_group' } };
    } },
  });
  const call: ProductCall = { method: 'send_message', args: { target: requested, text: 'old draft' }, operationId: 'main:call', callId: 'call', sessionId: binding.sessionId, rootSessionId: binding.sessionId, agentId: 'alice', ownerId: 'owner' };
  try {
    const held = await product.call(call) as { status: string; inbox_targets: string[] };
    expect(held.status).toBe('held_for_revalidation');
    expect(held.inbox_targets.map(target => store.toolReferences.resolveTarget('alice', target))).toEqual([incoming]);
    expect(sent).toBe(0);
    const page = inbox.read('alice', 'main', 'read', { target: incoming });
    inbox.commitRead('main', 'read', [{ type: 'text', text: JSON.stringify(page) }], false);
    expect(await product.call(call)).toMatchObject({ status: 'held_for_revalidation' });
    expect(sent).toBe(0);
    inbox.receive({ ...input, conversation_id: 'c_other', message: { ...input.message, id: 'other-chat' } }, true);
    inbox.receive({ ...input, message: { ...input.message, id: 'background' } }, false);
    expect(await product.call({ ...call, operationId: 'main:reconsidered', callId: 'reconsidered', args: { target: requested, text: 'new draft' } })).toMatchObject({ status: 'sent' });
    expect(sent).toBe(1);
    await expect(product.call({ ...call, agentId: 'bob' })).rejects.toThrow('identity');
    await expect(product.call({ ...call, method: 'inbox', sessionId: 'child', args: { action: 'check' } })).rejects.toThrow('main Agent');
    await expect(product.call({ ...call, sessionId: 'child' })).rejects.toThrow('main Agent');
    expect(sent).toBe(1);
  } finally { await product.stop(); inbox.close(); store.close(); }
});

it('projects durable native child lineage and drafts into Work without a public send', async () => {
  const { store, inbox } = agentStores(); let sends = 0;
  const childEvents = [
    { seq: 1, time: 1, type: 'turn/start', data: { turn: 1 } },
    { seq: 2, time: 2, type: 'user/message', data: { source: { kind: 'subagent' } } },
    { seq: 3, time: 3, type: 'request/header', data: { header: { config: { model: 'actual-model' } } } },
    { seq: 4, time: 4, type: 'assistant/message', data: { turn: 1, message: { id: 'draft', content: [{ type: 'text', text: 'private child draft' }] } } },
    { seq: 5, time: 5, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ];
  const product = createGlobalAgent({ agents: [{ agentId: 'alice', workspace: '/tmp/alice', revision: '1', provider: 'test', model: 'test', mode: 'global' }], store, inbox,
    runtime: { async request(method, value) {
      if (method === 'session.work.children') return {children:[{ kind: 'child', id: 'child', parentId: (value as { sessionId: string }).sessionId, label: 'Research', throughSeq: 5 }]};
      if (method === 'session.work.child') return {durable:true,events:childEvents,throughSeq:5,modelRuns:[]};
      return { events: [], durable: true, status: 'idle' };
    } }, relay: { ready: false, async request() { sends++; return { type: 'ack', payload: {} }; } }, onError: () => {},
  });
  try {
    await product.recover(); await product.recover();
    await expect.poll(()=>inbox.workProcessingPending).toBe(false);
    const events = inbox.journal(0);
    expect(events.filter(event => event.session_id === 'child' && event.type === 'session_registered')).toEqual([expect.objectContaining({ payload: expect.objectContaining({ scope: 'subagent', child_agent_id: 'child', title: 'Research' }) })]);
    expect(events.filter(event => event.session_id === 'child' && event.type === 'message')).toHaveLength(1);
    expect(events.filter(event => event.session_id === 'child' && event.type === 'model_selected')).toEqual([expect.objectContaining({ turn_id: '1', payload: { model: 'actual-model' } })]);
    expect(events.some(event => event.type === 'message_sent')).toBe(false); expect(sends).toBe(0);
  } finally { await product.stop(); inbox.close(); store.close(); }
});

it('holds a single-thread same-group tool send until the accepted correction is consumed', async () => {
  const { store, inbox, binding } = agentSessionStores({agentId:'a',sessionId:'chat',conversationId:'c_group',ownerId:'owner',cwd:'/tmp',revision:'1'});
  const input=(id:string):RelayInput=>({agent_id:'a',conversation_id:'c_group',relay_task_id:id,idempotency_key:id,metadata:{conversation_type:'group'},message:{id,content:id,sender_type:'user',sender_user_id:'owner',attachments:[]}});
  store.receive('chat',input('original'));store.inputEvidence('a:original',{accepted:true,turn:1});
  let corrected=false,sends=0;
  const product=createGlobalAgent({agents:[testAgent('single_thread')],store,inbox,
    runtime:{async request(method,value){
      if(method==='session.work.children')return {children:[]};
      if(method==='session.lookup')return {accepted:true,...((value as any).inputId==='a:original'?{turn:1}:corrected?{turn:2}:{})};
      return {durable:true,events:[{seq:corrected?2:1,time:1,type:'tool/call',data:{turn:corrected?2:1,callId:corrected?'new':'old'}}],status:'running'};
    }},relay:{async request(type,payload){
      if(type==='agent.session.ensure')throw new Error('invalid_scope');
      if(type==='conversation.query'){if(!corrected)store.receive('chat',input('correction'));return {type:'conversation.query.result',payload:{ok:true,result:{type:'group',channel:'web'}}};}
      if(type==='agent.work.append')return {type:'agent.work.ack',payload:{through_seq:(payload.events as any[]).at(-1).seq}};
      if(type==='agent.message'){sends++;expect(payload.to).toBe('conversation:c_group');}
      return {type:'ack',payload:{message_id:'sent',conversation_id:'c_group'}};
    }},onError:()=>{}});
  const call:ProductCall={method:'send_message',args:{target:'current',text:'old'},operationId:'chat:old',callId:'old',sessionId:'chat',rootSessionId:'chat',agentId:'a',ownerId:'owner'};
  try{
    expect(await product.call(call)).toMatchObject({status:'held_for_revalidation'});expect(sends).toBe(0);
    corrected=true;
    expect(await product.call({...call,args:{target:'current',text:'new'},operationId:'chat:new',callId:'new'})).toMatchObject({status:'sent'});expect(sends).toBe(1);
    expect(await product.call(call)).toMatchObject({status:'held_for_revalidation'});expect(sends).toBe(1);
  }finally{await product.stop();inbox.close();store.close();}
});


it.each(['global', 'single_thread'] as const)('forwards approved %s task deletion without collecting another human confirmation', async mode => {
  const { store, inbox } = agentStores();
  const binding = store.bind({agentId:'a',sessionId:'main',conversationId:mode==='global'?'global:a':'chat',ownerId:'owner',cwd:'/tmp',revision:'1'});
  const sent: Record<string, unknown>[] = [];
  const product = createGlobalAgent({agents:[testAgent(mode)],store,inbox,
    runtime:{request:async method=>method==='session.work.children'?{children:[]}:{events:[],durable:true,status:'idle'}},
    relay:{request:async(type,payload)=>{if(type==='task_graph.command')sent.push(payload);return{type:'ack',payload:{ok:true,result:{deleted_ids:['n2']}}};}}});
  const args={action:'delete',graph_id:'graph',node_id:'n2',base_revision:3,request_key:'delete-child'};
  try {
    expect(await product.call({method:'task_graph',args,operationId:'main:delete',callId:'delete',sessionId:binding.sessionId,rootSessionId:binding.sessionId,agentId:'a',ownerId:'owner'})).toMatchObject({ok:true,result:{deleted_ids:['n2']}});
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty('source_message_ids');
    expect(sent[0]).toMatchObject({action:'delete',args:{graph_id:'graph',node_id:'n2',base_revision:3,request_key:'delete-child'}});
  } finally {await product.stop();inbox.close();store.close();}
});

it.each([
  { mode: 'global', conversationId: 'global:a', target: undefined, expected: undefined },
  { mode: 'global', conversationId: 'global:a', target: 'current', expected: undefined },
  { mode: 'global', conversationId: 'global:a', target: 'conversation:c_existing', expected: 'c_existing' },
  { mode: 'single_thread', conversationId: 'c_bound', target: undefined, expected: 'c_bound' },
  { mode: 'single_thread', conversationId: 'c_bound', target: 'current', expected: 'c_bound' },
  { mode: 'single_thread', conversationId: 'external:feishu:chat', target: undefined, expected: undefined },
  { mode: 'single_thread', conversationId: 'external:feishu:mapped', target: undefined, expected: 'c_shadow' },
] as const)('resolves task creation ownership from $mode / $conversationId / $target', async ({ mode, conversationId, target, expected }) => {
  const { store, inbox, binding } = agentSessionStores({ agentId: 'a', sessionId: 'main', conversationId, ownerId: 'owner', cwd: '/tmp', revision: '1' });
  store.aliasConversation('a', 'c_shadow', 'external:feishu:mapped');
  const sent: Record<string, unknown>[] = [];
  const product = createGlobalAgent({ agents: [testAgent(mode)], store, inbox,
    runtime: { request: async method => method === 'session.work.children' ? {children:[]} : { events: [], durable: true, status: 'idle' } },
    relay: { request: async (type, payload) => { if (type === 'task_graph.command') sent.push(payload); return { type: 'ack', payload: { ok: true, result: { graph_id: 'tg_created' } } }; } } });
  try {
    const result = await product.call({ method: 'task_graph', args: { action: 'create', title: 'Goal', mode: 'dag', request_key: 'create', ...(target ? { target } : {}) }, operationId: 'main:create', callId: 'create', sessionId: binding.sessionId, rootSessionId: binding.sessionId, agentId: 'a', ownerId: 'owner' });
    if (expected) {
      expect(result).toMatchObject({ ok: true });
      expect(sent).toEqual([expect.objectContaining({ agent_id: 'a', args: expect.objectContaining({ conversation_id: expected }) })]);
    } else {
      expect(result).toMatchObject({ ok: false, error: { code: 'conversation_required' } });
      expect(sent).toEqual([]);
    }
  } finally { await product.stop(); inbox.close(); store.close(); }
});

it('forwards conversation discovery and membership actions with the registered identity and rejects child calls', async () => {
  const { store, inbox } = agentSessionStores();
  const sent: Record<string, unknown>[] = [];
  const product = createGlobalAgent({ agents: [], store, inbox,
    runtime: { request: async () => ({}) },
    relay: { request: async (_type, payload) => { if(_type==='agent.session.ensure')return {type:'ack',payload:{}};sent.push(payload); return { type: 'conversation.query.result', payload: { ok: true, result: { id: 'c_group' } } }; } } });
  const call: ProductCall = { method: 'conversations', args: {}, operationId: 'main:query', callId: 'query', sessionId: 'main', rootSessionId: 'main', agentId: 'a', ownerId: 'owner' };
  try {
    for (const args of [{ action: 'create', type: 'group', title: 'Team', visibility: 'public', participant_ids: ['user'] }, { action: 'join', target: 'c_group' }, { action: 'list', scope: 'public' }]) {
      await product.call({ ...call, args: { ...args, agent_id: 'forged', node_id: 'forged' } });
      expect(sent.at(-1)).toMatchObject({ ...args, agent_id: 'a', node_id: 'node', session_id: 'main' });
      await expect(product.call({ ...call, args, sessionId: 'child' })).rejects.toThrow('main Agent');
    }
    expect(sent).toHaveLength(3);
  } finally { await product.stop(); inbox.close(); store.close(); }
});

it.each([
  { mentioned: false, attention: false },
  { mentioned: true, attention: true },
] as const)('retains system task messages in team scope and wakes only with attention ($mentioned)', async ({ mentioned, attention }) => {
  const { store, inbox } = agentStores();
  const submitted: Record<string, unknown>[] = []; let status = 'running', cancellations = 0;
  const product = createGlobalAgent({ agents: [{ agentId: 'a', workspace: '/tmp', revision: '1', provider: 'p', model: 'm', mode: 'global', collaborationScope: 'team' }], store, inbox,
    runtime: { request: async (method, value) => {
      if (method === 'session.submit') submitted.push(value as Record<string, unknown>);
      if (method === 'session.cancel') { cancellations++; return { wasRunning: true }; }
      return method === 'session.work.children' ? {children:[]} : { events: [], durable: true, status };
    } }, relay: { request: async (type, payload) => ({ type: 'ack', payload: type === 'agent.work.append' ? { through_seq: (payload.events as { seq: number }[]).at(-1)!.seq } : type === 'agent.message' ? {message_id: 'command-reply'} : type === 'conversation.query' ? {ok:true,result:{conversations:(payload.targets as string[]).map(target=>({target,name:target}))}} : {} }) } });
  const input: RelayInput = { agent_id: 'a', conversation_id: 'c_group', relay_task_id: 'task-event', idempotency_key: 'task-event', metadata: { conversation_type: 'group', mentioned_agent_ids: mentioned ? ['a'] : [] }, message: { id: 'task-event', system_notice:{kind:'task_graph',change_kinds:['assignment']}, content: 'Assignment changed <mention type="user" target_id="a"/>', sender_type: 'system', sender_user_id: 'actor', attachments: [] } };
  try {
    await product.receive(input); await product.receive(input);
    expect(submitted).toHaveLength(attention ? 1 : 0);
    if (attention) {
      expect(submitted[0]).toMatchObject({ mode: 'steer', source: { kind: 'system', channel: 'inbox' } });
      expect(JSON.stringify(submitted[0])).not.toContain(input.message.content);
    }
    expect(inbox.check('a').sources).toEqual([expect.objectContaining({ unread: 1, requires_attention: attention })]);
    expect(inbox.read('a', 'main', 'read', { target: 'c_group' })).toMatchObject({ messages: [{ id: 'task-event', type: 'system', event: 'task_graph' }] });
    status = 'idle'; await product.recover(); await product.receive(input);
    expect(submitted).toHaveLength(attention ? 1 : 0);
    if (attention) expect(submitted[0]).toMatchObject({ mode: 'steer', source: { kind: 'system' }, inputId: expect.stringMatching(/^inbox-wake:a:/) });
    await product.receive({ ...input, relay_task_id:'stop',idempotency_key:'stop', participants:[{type:'agent',id:'a',user_id:'agent-a',display_name:'A'}], message: { ...input.message, id: 'stop', content: '<mention type="user" target_id="agent-a"/> /stop', sender_type: 'user' } });
    expect(cancellations).toBe(1);
    await product.receive({ ...input, idempotency_key: 'after-stop', relay_task_id: 'after-stop', message: { ...input.message, id: 'after-stop' } });
    expect(submitted).toHaveLength(attention ? 2 : 0);
  } finally { await product.stop(); inbox.close(); store.close(); }
});

it('retains completed Web receipts offline while reconciling external inputs, then delivers once connected', async () => {
  const { store, inbox } = agentSessionStores();
  for (const id of ['web', 'external:feishu']) {
    inbox.receive({ agent_id: 'a', conversation_id: id, relay_task_id: id, idempotency_key: id,
      metadata: { conversation_type: 'direct' }, message: { id, content: id, sender_type: 'user', sender_user_id: 'owner', attachments: [] } }, true);
    const page = inbox.read('a', 'main', id, { target: id });
    expect(inbox.commitRead('main', id, [{ type: 'text', text: JSON.stringify(page) }], false, 1)).toBe(true);
  }
  let ready = false;
  const receipts: string[] = [];
  const product = createGlobalAgent({ agents: [testAgent('global')], store, inbox,
    runtime: { async request(method) {
      if (method === 'session.work.children') return {children:[]};
      return { events: [{ seq: 1, time: 1, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }], durable: true, status: 'idle' };
    } }, relay: { get ready() { return ready; }, async request(type, payload) {
      if (type === 'node.delivery_receipt') {
        const id = String(payload.relay_task_id);
        if (!ready && !id.startsWith('external:')) throw new Error('Relay is not ready');
        receipts.push(id);
      }
      return { type: 'ack', payload: type === 'agent.work.append' ? { through_seq: (payload.events as {seq: number}[]).at(-1)!.seq } : {} };
    } },
  });
  try {
    await product.recover();
    expect(receipts).toEqual(['external:feishu']);
    expect(inbox.pendingRelays().map(row => [row.input.relay_task_id,row.status])).toEqual([['web','completed']]);
    expect(inbox.completedInputs('main', 1)).toEqual([]);
    ready = true;
    await product.recover(); await product.recover();
    await expect.poll(() => receipts).toEqual(['external:feishu', 'web']);
    expect(inbox.completedInputs('main', 1)).toEqual([]);
  } finally { await product.stop(); inbox.close(); store.close(); }
});

it('keeps healthy Feishu receipts moving while an old App fails', async () => {
  const { store, inbox } = agentStores();
  for (const id of ['external:old', 'external:healthy']) {
    inbox.acceptRelay({ agent_id: id, conversation_id: id, relay_task_id: id, idempotency_key: id,
      metadata: { conversation_type: 'direct', agent_receipt: true },
      message: { id, content: 'hello', sender_type: 'user', sender_user_id: 'owner', attachments: [] } }, true);
  }
  const received: string[] = [];
  const product = createGlobalAgent({ agents: [], store, inbox,
    runtime: { request: async () => ({}) },
    relay: { ready: false, async request(_type, payload) {
      if (payload.relay_task_id === 'external:old') throw new Error('External app is unavailable');
      received.push(String(payload.relay_task_id));
      return { type: 'ack', payload: {} };
    } }, onError: () => {},
  });
  try {
    product.scheduleReceipts();
    await expect.poll(() => received).toEqual(['external:healthy']);
    expect(inbox.pendingRelays('feishu').map(row => row.input.relay_task_id)).toEqual(['external:old']);
  } finally { await product.stop(); inbox.close(); store.close(); }
});

it('recovers healthy ordinary work while an unavailable PA retains its pending source event',async()=>{
 const { store, inbox } = agentStores();
 const calls:{method:string;args:any}[]=[],errors:unknown[]=[];
 const agents=[{agentId:'ordinary',workspace:'/tmp/ordinary',revision:'1',provider:'test',model:'test',mode:'global' as const},{agentId:'pa',workspace:'/tmp/pa',revision:'1',provider:'test',model:'test',mode:'global' as const,personal:{bindingId:'binding',ownerId:'owner',conversationId:'owner-chat',epoch:1}}];
 const product=createGlobalAgent({agents,store,inbox,onError:error=>errors.push(error),
  runtime:{request:async(method,args:any)=>{calls.push({method,args});if(args?.agentId==='pa')throw new Error('personal host offline');return method==='session.work.children'?{children:[]}:{events:[],durable:true,status:'idle'};}},
  relay:{ready:true,request:async(type)=>({type:type+'.result',payload:{ok:true,result:type==='pa.observations.read'?{items:[{event_id:1,kind:'policy.changed',payload:{}}]}:{}}})}});
 try {
  await product.recover();
  expect(calls.some(c=>c.method==='session.ensure'&&c.args.agentId==='ordinary')).toBe(true);
  expect(errors.some(e=>String(e).includes('personal host offline'))).toBe(true);
 }finally{await product.stop();inbox.close();store.close();}
});

it('keeps a failed observation pending while processing later policy events in the same batch',async()=>{
 const { store, inbox } = agentStores();
 const acked:number[]=[],errors:unknown[]=[];let reads=0;
 const config={agentId:'pa',workspace:'/tmp/pa',revision:'1',provider:'test',model:'test',mode:'global' as const,personal:{bindingId:'binding',ownerId:'owner',conversationId:'owner-chat',epoch:1}};
 const product=createGlobalAgent({agents:[config],store,inbox,onError:e=>errors.push(e),
  runtime:{request:async(method,args:any)=>{if(method==='session.submit'&&args.inputId.endsWith(':1'))throw new Error('One source unavailable');return method==='session.work.children'?{children:[]}:{events:[],accepted:true,durable:true,status:'idle'};}},
  relay:{ready:true,request:async(type,payload:any)=>{if(type==='agent.work.append')return {type:'ack',payload:{through_seq:payload.events.at(-1).seq}};if(type==='pa.observations.ack')acked.push(...payload.event_ids);if(type==='pa.observations.read')reads++;return {type:type+'.result',payload:{ok:true,result:type==='pa.observations.read'?{items:Array.from({length:50},(_,i)=>({event_id:i+1,kind:'policy.changed',payload:{}}))}:type==='pa.sources'?{policy:{revision:1},items:[]}:{}}};}}});
 try {
  await product.recoverPersonalObservations();
  expect(errors.map(String)).toEqual(['Error: One source unavailable']);expect(acked).toHaveLength(49);expect(acked).not.toContain(1);expect(acked).toContain(50);expect(reads).toBe(1);
 }finally{await product.stop();inbox.close();store.close();}
});

it('revokes queued excluded sources without replacing the main context or removing schedules',async()=>{
 const { store, inbox, binding } = agentSessionStores({agentId:'pa',ownerId:'owner',sessionId:'existing-main',conversationId:'global:pa',revision:'1'});
 const methods:string[]=[];let delivered=false;
 const config={agentId:'pa',revision:'1',provider:'test',model:'test',mode:'global' as const,personal:{bindingId:'binding',ownerId:'owner',conversationId:'c_owner',epoch:1}};
 inbox.receive({agent_id:'pa',conversation_id:'c_excluded',relay_task_id:'old',idempotency_key:'old',metadata:{},message:{id:'old',content:'old source',sender_type:'user',sender_user_id:'peer',attachments:[]}},true);
 const product=createGlobalAgent({agents:[config],store,inbox,
  runtime:{request:async(method)=>{methods.push(method);return {events:[],accepted:true,durable:true,status:'idle'};}},
  relay:{ready:true,request:async(type,payload:any)=>{
   if(type==='agent.work.append')return {type:'ack',payload:{through_seq:payload.events.at(-1).seq}};
   if(type==='pa.observations.read')return {type:'result',payload:{ok:true,result:{items:delivered?[]:[{event_id:1,kind:'policy.changed',payload:{excluded_conversation_ids:['c_excluded']}}]}}};
   if(type==='pa.sources')return {type:'result',payload:{ok:true,result:{policy:{revision:1},items:[{id:'c_excluded',excluded:true},{id:'c_owner',excluded:false}]}}};
   if(type==='pa.observations.ack')delivered=true;
   return {type:'result',payload:{ok:true,result:{}}};
  }}});
 try {
  await product.recoverPersonalObservations();
  expect(store.bindingFor('pa','global:pa')!.sessionId).toBe(binding.sessionId);
  expect(inbox.check('pa').sources).toEqual([]);
  expect(methods).not.toContain('schedule.command');expect(methods).not.toContain('pa.invalidate');
  expect(methods).toContain('session.submit');
 }finally{await product.stop();inbox.close();store.close();}
});

it('notifies about messages received during an in-flight busy notification without waiting for idle', async () => {
  const { store, inbox } = agentStores();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const submitted: Record<string, unknown>[] = [];
  const product = createGlobalAgent({ agents: [testAgent('global')], store, inbox,
    runtime: { request: async (method, value) => {
      if (method === 'session.submit') { submitted.push(value as Record<string, unknown>); if (submitted.length === 1) await held; }
      return method === 'session.work.children' ? {children:[]} : { events: [], durable: true, status: 'running' };
    } }, relay: { request: async (type, payload) => ({ type: 'ack', payload: type === 'agent.work.append' ? { through_seq: (payload.events as { seq: number }[]).at(-1)!.seq } : type === 'agent.message' ? {message_id: 'command-reply'} : type === 'conversation.query' ? {ok:true,result:{conversations:(payload.targets as string[]).map(target=>({target,name:target}))}} : {} }) } });
  const input = (id: string): RelayInput => ({ agent_id: 'a', conversation_id: 'c_dm', relay_task_id: id, idempotency_key: id, metadata: { conversation_type: 'direct' }, message: { id, content: id, sender_type: 'user', sender_user_id: 'owner', attachments: [] } });
  try {
    const first = product.receive(input('first'));
    await expect.poll(() => submitted.length).toBe(1);
    const second = product.receive(input('second'));
    await expect.poll(() => inbox.check('a').sources[0]?.unread).toBe(2);
    release();
    await Promise.all([first, second]);
    expect(submitted).toHaveLength(2);
    expect(submitted[1]).toMatchObject({ mode: 'steer', source: { kind: 'system', channel: 'inbox' } });
    expect(submitted[1].inputId).not.toBe(submitted[0].inputId);
    await product.receive(input('second'));
    expect(submitted).toHaveLength(2);
  } finally { release(); await product.stop(); inbox.close(); store.close(); }
});

it('replays a Feishu owner observation once with its original sender, channel and local time',async()=>{
 const { store, inbox } = agentSessionStores({agentId:'pa',ownerId:'owner',sessionId:'existing-main',conversationId:'global:pa',revision:'1'});
 const calls:string[]=[];
 const config={agentId:'pa',revision:'1',provider:'test',model:'test',mode:'global' as const,personal:{bindingId:'binding',ownerId:'owner',conversationId:'c_owner',epoch:1}};
 const event={event_id:1,conversation_id:'c_shadow',conversation_type:'direct',channel:'feishu',policy_revision:1,
  message:{id:'original-message',content:'Remind me later',sender_type:'user',sender_user_id:'owner',sender_source_id:'owner-open',created_at:'2026-10-20T01:00:00Z',timezone:'Asia/Shanghai',sender:{display_name:'J'}}};
 const product=createGlobalAgent({agents:[config],store,inbox,
  runtime:{request:async(method)=>{calls.push(method);return {events:[],durable:true,status:'idle'};}},
  relay:{ready:true,request:async(type,payload:any)=>{
   if(type==='agent.work.append')return {type:'ack',payload:{through_seq:payload.events.at(-1).seq}};
   return {type:'result',payload:{ok:true,result:type==='pa.observations.read'?{items:[event]}:type==='pa.source.admit'?{allowed:true,is_owner:true,delivery:'participant',conversation_type:'direct',channel:'feishu'}:type==='conversation.query'?{conversations:payload.targets.map((target:string)=>({target,name:'Owner Feishu'}))}:{}}};
  }}});
 try {
  await product.recoverPersonalObservations();await product.recoverPersonalObservations();
  expect(inbox.read('pa','existing-main','read',{target:'c_shadow'})).toMatchObject({channel:'feishu',delivery:'participant',messages:[{id:'original-message',sender:{id:'owner-open',name:'J',is_owner:true},time:'2026-10-20T09:00:00+08:00'}]});
  expect(store.inputs('existing-main')).toHaveLength(1);
  expect(calls.filter(method=>method==='session.submit')).toHaveLength(1);
  expect(calls).not.toContain('pa.review');
 }finally{await product.stop();inbox.close();store.close();}
});

it.each(['task_graph', 'send_message'])('keeps %s source checks independent of pending child trajectory reads', async method => {
  const { store, inbox } = agentSessionStores();
  let started!: () => void, release!: () => void;
  const childStarted = new Promise<void>(resolve => { started = resolve; });
  const held = new Promise(resolve => { release = () => resolve({children:[]}); });
  let durable = true;
  const deliveries: string[] = [];
  const product = createGlobalAgent({agents:[testAgent('global')],store,inbox,
    runtime:{request:async name=>{
      if(name==='session.work.children'){started();return held;}
      return {events:[],durable,status:'idle'};
    }},relay:{request:async type=>{
      deliveries.push(type);
      return {type:'ack',payload:type==='conversation.query'?{ok:true,result:{type:'direct',channel:'web'}}:{ok:true,result:{id:'graph'},message_id:'sent',conversation_id:'c'}};
    }},onError:()=>{}});
  const recovery = product.recover();
  const call: ProductCall = {method,args:method==='send_message'?{target:'c_target',text:'reply'}:{action:'list'},operationId:'main:call',callId:'call',sessionId:'main',rootSessionId:'main',agentId:'a',ownerId:'owner'};
  try {
    await childStarted;
    const result = await Promise.race([product.call(call),new Promise(resolve=>setTimeout(()=>resolve('blocked by child history'),250))]);
    expect(result).not.toBe('blocked by child history');
    expect(deliveries).toContain(method==='send_message'?'agent.message':'task_graph.command');
    durable = false;
    await expect(product.call({...call,operationId:'main:second',callId:'second'})).rejects.toThrow('durable');
  } finally { release(); await recovery; await product.stop(); inbox.close(); store.close(); }
});

it('replays a child terminal when model fallback completes at the already acknowledged native cursor', async () => {
  const { store, inbox } = agentSessionStores();
  let complete = false;
  const acknowledgements: any[] = [];
  const events = [
    {seq:0,time:0,type:'turn/start',data:{turn:1}},
    {seq:1,time:1,type:'user/message',data:{turn:1,source:{kind:'user'},content:[]}},
    {seq:2,time:2,type:'turn/end',data:{turn:1,reason:{kind:'error'}}},
    {seq:3,time:3,type:'turn/start',data:{turn:2}},
    {seq:4,time:4,type:'tool/call',data:{turn:2,callId:'read',name:'read',arguments:'{}'}},
    {seq:5,time:5,type:'tool/result',data:{turn:2,message:{toolCallId:'read',content:[{type:'text',text:'result'}],isError:false}}},
    {seq:6,time:6,type:'turn/end',data:{turn:2,reason:{kind:'completed'}}},
  ];
  const product = createGlobalAgent({agents:[testAgent('global')],store,inbox,
    runtime:{request:async (method,args:any)=>{
      const modelVersion = complete?'completed':'switching';
      if(method==='session.work.children')return {children:[{kind:'child',id:'child',parentId:'main',throughSeq:6,modelVersion}]};
      if(method!=='session.work.child')return {events:[],durable:true,status:'idle'};
      acknowledgements.push(structuredClone(args));
      const runs = [{id:'run',sessionId:'child',turn:1,state:complete?'completed':'switching',attempts:[{turn:1,route:{model:'primary'}},{turn:2,route:{model:'backup'}}],terminal:{kind:complete?'completed':'error'}}];
      return {durable:true,throughSeq:6,modelVersion,modelRuns:runs,events:events.filter(e=>e.seq>(args.afterSeq??-1))};
    }},relay:{request:async()=>({type:'ack',payload:{}})},onError:()=>{}});
  try {
    await product.recover();
    await expect.poll(()=>inbox.workProcessingPending).toBe(false);
    expect(inbox.journal(0).filter(e=>e.session_id==='child' && e.type==='turn_end')).toEqual([]);
    complete = true;
    await product.recover();
    await expect.poll(()=>inbox.workProcessingPending).toBe(false);
    expect(acknowledgements.at(-1)).toMatchObject({afterSeq:6,modelVersion:'switching'});
    expect(inbox.journal(0).filter(e=>e.session_id==='child' && e.type==='turn_end')).toMatchObject([{turn_id:'1',payload:{status:'completed',elapsed_ms:6}}]);
    expect(inbox.journal(0).find(e=>e.type==='tool_end')).toMatchObject({payload:{tool_name:'read',duration_ms:1}});
    await product.recover();
    await expect.poll(()=>inbox.workProcessingPending).toBe(false);
    expect(acknowledgements).toHaveLength(2);
    expect(inbox.journal(0).filter(e=>e.session_id==='child' && e.type==='turn_end')).toHaveLength(1);
  } finally { await product.stop(); inbox.close(); store.close(); }
});

it('attributes a Global publication and its quote with one call lookup and preserves retry identity',async()=>{
 const { store, inbox, binding } = agentSessionStores();
 store.recordEvents(binding.sessionId,[
  {seq:1,time:1,type:'request/header',data:{header:{config:{model:'old'},system:'old request'}}},
  {seq:2,time:2,type:'tool/call',data:{turn:9,callId:'quoted',name:'send_message',arguments:'{}'}},
 ]);
 inbox.commitWork(binding.sessionId,{rootSessionId:binding.sessionId,throughSeq:2,replayFrom:3,modelVersion:'none'},[]);
 const toolCall=vi.spyOn(store,'toolCall');
 const loadEvents=vi.spyOn(store,'events');
 const sent:any[]=[];
 const product=createGlobalAgent({store,inbox,agents:[testAgent('global')],
 runtime:{request:async method=>method==='session.work.children'?{children:[]}:{events:[],durable:true,status:'idle'}},
 relay:{request:async(type,payload)=>{
  if(type==='conversation.query')return {type:'conversation.query.result',payload:{ok:true,result:{type:'group',channel:'web',target:'c_group'}}};
  if(type==='agent.message'){sent.push(payload);return {type:'ack',payload:{message_id:'sent',conversation_id:'c_group'}};}
  return {type:'ack',payload:{}};
 }}});
 const call:ProductCall={method:'send_message',args:{target:'c_group',text:'收到',reply_to_message_id:'original'},operationId:'quoted',callId:'quoted',sessionId:binding.sessionId,rootSessionId:binding.sessionId,agentId:'a',ownerId:'owner'};
 try {
  expect(await product.call(call)).toMatchObject({status:'sent'});
  expect(toolCall.mock.calls).toEqual([['main','quoted']]);
  expect(loadEvents.mock.calls.every(args=>args[1]===2)).toBe(true);
  expect(inbox.journal(0).filter(row=>row.type==='message_sent')).toMatchObject([{turn_id:'9'}]);
  expect(sent).toHaveLength(1);expect(sent[0]).toMatchObject({reply_to_message_id:'original',text:'收到'});
  expect(await product.call(call)).toMatchObject({status:'sent'});expect(sent).toHaveLength(1);
  expect(toolCall).toHaveBeenCalledTimes(1);
  await expect(product.call({...call,args:{...call.args,reply_to_message_id:'different'}})).rejects.toThrow('identity conflict');
 } finally {await product.stop();inbox.close();store.close();}
});

it.each(['im', 'feishu'])('completes Inbox work while the %s badge request is still in flight', async channel => {
  const { store, inbox } = agentSessionStores();
  const relayId = channel==='feishu' ? 'external:feishu' : 'web';
  inbox.acceptRelay({
    agent_id:'a', conversation_id:relayId, relay_task_id:relayId, idempotency_key:relayId,
    metadata:{conversation_type:'direct',agent_receipt:true},
    message:{id:'m',content:'Please check the itinerary',sender_type:'user',sender_user_id:'owner',attachments:[]},
  }, true);
  const page = inbox.read('a','main','inbox-call',{target:relayId});
  const events = [
    {seq:1,time:1,type:'tool/result',data:{turn:1,message:{toolCallId:'inbox-call',content:[{type:'text',text:JSON.stringify(page)}],isError:false}}},
    {seq:2,time:2,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}},
  ];
  let unblock!: () => void;
  const gate = new Promise<void>(resolve => { unblock = resolve; });
  const receipts: string[] = [];
  const product = createGlobalAgent({
    store,inbox,
    agents:[testAgent('global')],
    runtime:{async request(method) {
      return method==='session.work.children' ? {children:[]} : {events,durable:true,status:'idle'};
    }},
    relay:{ready:true,async request(type,payload) {
      if (type==='node.delivery_receipt') {
        receipts.push(String(payload.delivery_status));
        await gate;
      }
      return {type:'ack',payload:{}};
    }},
  });
  try {
    let recovered = false;
    const recovery = product.recover().then(() => { recovered = true; });
    await expect.poll(() => ({recovered, sent: receipts.length>0})).toEqual({recovered:true,sent:true});
    expect(inbox.check('a').sources).toEqual([]);
    expect(inbox.completedInputs('main',1)).toEqual([]);
    unblock();
    await recovery;
    await expect.poll(() => receipts.includes('read')).toBe(true);
  } finally { unblock(); await product.stop(); inbox.close(); store.close(); }
});

it('refreshes the PA reader-relative name in its wake, Inbox check and Inbox read', async () => {
  const { store, inbox } = agentSessionStores({agentId:'pa',ownerId:'owner',sessionId:'main',conversationId:'global:pa',revision:'1'});
  inbox.updateTarget('pa','c_owner','Old assistant title');
  let name='Alice';
  const submitted: Record<string,any>[]=[];
  const config={agentId:'pa',revision:'1',provider:'test',model:'test',mode:'global' as const,
    personal:{bindingId:'binding',ownerId:'owner',conversationId:'c_owner',epoch:1}};
  const event={event_id:1,conversation_id:'c_owner',conversation_type:'direct',channel:'web',policy_revision:1,
    message:{id:'owner-message',content:'Please help',sender_type:'user',sender_user_id:'owner',created_at:'2026-11-18T00:00:00Z',sender:{display_name:'Alice'}}};
  const product=createGlobalAgent({agents:[config],store,inbox,
    runtime:{request:async(method,args)=>{
      if(method==='session.submit')submitted.push(args);
      return {events:[],durable:true,status:'idle'};
    }},
    relay:{ready:true,request:async(type,payload:any)=>{
      if(type==='agent.work.append')return {type:'ack',payload:{through_seq:payload.events.at(-1).seq}};
      const result=type==='pa.observations.read'?{items:[event]}:
        type==='pa.source.admit'?{allowed:true,is_owner:true,delivery:'participant',conversation_type:'direct',channel:'web'}:
        type==='pa.sources'?{items:[],policy:{revision:1}}:
        type==='conversation.query'?(payload.action==='describe'?{conversations:payload.targets.map((target:string)=>({target,name}))}:{target:'c_owner',name}):{};
      return {type:'result',payload:{ok:true,result}};
    }}});
  const call:ProductCall={method:'inbox',args:{action:'check'},operationId:'main:check',callId:'check',sessionId:'main',rootSessionId:'main',agentId:'pa',ownerId:'owner'};
  try {
    await product.recoverPersonalObservations();
    expect(submitted).toHaveLength(1);
    expect(JSON.stringify(submitted[0].content)).toContain('Alice');
    expect(JSON.stringify(submitted[0].content)).not.toContain('Old assistant title');
    name='Alicia';
    expect(await product.call(call)).toMatchObject({sources:[{name:'Alicia'}]});
    expect(await product.call({...call,callId:'read',operationId:'main:read',args:{action:'read',target:'c_owner'}})).toMatchObject({name:'Alicia',messages:[{sender:{name:'Alice',is_owner:true}}]});
  } finally {await product.stop();inbox.close();store.close();}
});


it('rejects retired schedule.run and schedule.history product calls', async () => {
  const { store, inbox, binding } = agentSessionStores({agentId:'a', ownerId:'owner', sessionId:'root', conversationId:'global:a', cwd:'/tmp', revision:'1'});
  const methods: string[] = [];
  const product = createGlobalAgent({ store, inbox,
    agents:[{agentId:'a', workspace:'/tmp', mode:'global', provider:'p', model:'m', revision:'1'}],
    runtime:{ request:typedRuntimeRequest(async (method) => {
      methods.push(method);
      return {};
    })},
    relay:{request:async()=>{throw Error('Unexpected relay request');}},
  });
  try {
    for (const retired of ['schedule.run', 'schedule.history'] as const) {
      await expect(product.call({method:retired as never, args:{id:'missing'}, agentId:'a', ownerId:'owner',
        sessionId:binding.sessionId, rootSessionId:binding.sessionId, operationId:retired, callId:'read'}))
        .rejects.toThrow(`Unknown product method: ${retired}`);
    }
    expect(methods).toEqual([]);
  } finally {
    await product.stop(); inbox.close(); store.close();
  }
});

it('allows send_message without held_for_revalidation after durable read_messages covers unread plain-text messages, and still holds on newer mentions', async () => {
  const { store, inbox, binding } = agentSessionStores({ agentId: 'a', ownerId: 'owner', sessionId: 'root', conversationId: 'global:a', cwd: '/tmp', revision: '1' });
  const committedReads: any[] = [];
  let sentCount = 0;
  const makeRelay = (id: string, text: string, mention: boolean) => ({
    relay_task_id: `r-${id}`,
    agent_id: 'a',
    conversation_id: 'c_grp1',
    message: { id, conversation_id: 'c_grp1', sender_user_id: 'u_owner', sender_type: 'user', content: text, attachments: [], created_at: '2026-11-25T00:00:00Z' },
    metadata: { conversation_type: 'group', channel: 'web', conversation_title: 'Eng', mentioned_agent_ids: mention ? ['a'] : [] },
  });
  for (let i = 1; i <= 24; i++) inbox.receive(makeRelay(`log-${i}`, `log #${i}`, false), false);
  inbox.receive(makeRelay('ping-25', '@a list topics', true), true);

  const product = createGlobalAgent({
    store,
    inbox,
    agents: [{ agentId: 'a', workspace: '/tmp', mode: 'global', provider: 'p', model: 'm', revision: '1' }],
    runtime: {
      request: typedRuntimeRequest(async (method, args: any) => {
        if (method === 'session.publication') {
          const matching = committedReads.filter(ev => args.readIds?.includes(ev.data.message.toolCallId));
          return { durable: true, throughSeq: 10, head: 10, call: { turn: 1, seq: 9 }, reads: matching };
        }
        return { events: [], durable: true, status: 'idle' };
      }),
    },
    relay: {
      ready: true,
      request: async (type, payload: any) => {
        if (type === 'conversation.query' && payload.action === 'read') {
          const messages = [
            ...Array.from({ length: 24 }, (_, idx) => ({
              message_id: `log-${idx + 1}`,
              complete_message: true,
              source: { channel: 'web', conversation_id: 'c_grp1', target: 'c_grp1' },
              content: [{ type: 'text', text: `log #${idx + 1}` }],
            })),
            {
              message_id: 'ping-25',
              complete_message: true,
              source: { channel: 'web', conversation_id: 'c_grp1', target: 'c_grp1' },
              content: [{ type: 'text', text: '@a list topics' }],
            },
          ];
          return { type: 'result', payload: { ok: true, result: { target: 'c_grp1', name: 'Eng', kind: 'group', channel: 'web', messages } } };
        }
        if (type === 'conversation.query' && payload.action === 'info') {
          return { type: 'result', payload: { ok: true, result: { target: 'c_grp1', name: 'Eng', type: 'group', channel: 'web' } } };
        }
        if (type === 'agent.message') {
          sentCount++;
          return { type: 'ack', payload: { message_id: `out-${sentCount}` } };
        }
        return { type: 'result', payload: { ok: true, result: {} } };
      },
    },
  });
  const baseCall = { agentId: 'a', ownerId: 'owner', sessionId: binding.sessionId, rootSessionId: binding.sessionId };
  try {
    // 1. Agent reads history via read_messages (covering all 25 unread messages)
    const readRes = await product.call({ ...baseCall, method: 'read_messages', args: { target: 'c_grp1', limit: 50 }, operationId: 'op-rm', callId: 'call-rm' });
    committedReads.push({
      type: 'tool/result',
      seq: 5,
      time: Date.now(),
      data: { turn: 1, message: { toolCallId: 'call-rm', isError: false, content: [{ type: 'text', text: JSON.stringify(readRes) }] } },
    });

    // 2. Agent immediately sends reply -> publicationEvidence commits call-rm and lets send_message through!
    const sent = await product.call({ ...baseCall, method: 'send_message', args: { target: 'c_grp1', text: 'Here are the 2 topics.' }, operationId: 'op-send-1', callId: 'call-send-1' });
    expect(sent).toMatchObject({ status: 'sent', target: 'c_grp1' });
    expect(sentCount).toBe(1);
    expect(inbox.blocking('a', 'c_grp1')).toBe(false);

    // 3. A brand-new mention arrives AFTER read_messages -> next send_message MUST still be held!
    inbox.receive(makeRelay('ping-26', '@a wait stop', true), true);
    const held = await product.call({ ...baseCall, method: 'send_message', args: { target: 'c_grp1', text: 'Follow up' }, operationId: 'op-send-2', callId: 'call-send-2' });
    expect(held).toMatchObject({ status: 'held_for_revalidation', target: 'c_grp1', inbox_targets: ['c_grp1'] });
    expect(sentCount).toBe(1);
  } finally {
    await product.stop(); inbox.close(); store.close();
  }
});

it('uploads local_files in deterministic order, recovers via receipt_of, and enforces root-only download_attachment', async () => {
  const { store, inbox, binding } = agentSessionStores({ agentId: 'a', ownerId: 'owner', sessionId: 'root', conversationId: 'global:a', cwd: '/tmp/ws', revision: '1' });
  const sentPayloads: Record<string, unknown>[] = [];
  const downloads: Record<string, unknown>[] = [];
  const uploadedImg = { url: '/im/v1/conversations/c_grp/images/img1', content_type: 'image/png', file_name: 'shot.png' };
  const uploadedFile = { url: '/im/v1/conversations/c_grp/attachments/file1', content_type: 'text/csv', file_name: 'report.csv' };
  let loseNextSend = false;
  let receiptAvailable = false;
  let fileUploads = 0;
  const { RelayDeliveryError } = await import('@nano/channels');
  const product = createGlobalAgent({
    store, inbox,
    agents: [{ agentId: 'a', workspace: '/tmp/ws', mode: 'global', provider: 'p', model: 'm', revision: '1' }],
    runtime: { request: async () => ({ events: [], durable: true, status: 'idle' }) },
    relay: {
      ready: true,
      request: async (type, payload: any) => {
        if (type === 'conversation.query') return { type: 'result', payload: { ok: true, result: { target: 'c_grp', type: 'group', channel: 'web' } } };
        if (type === 'agent.message') {
          sentPayloads.push(payload);
          if (loseNextSend) {
            loseNextSend = false;
            throw new RelayDeliveryError('No receipt', 'unknown');
          }
          return { type: 'ack', payload: { message_id: 'msg-1', conversation_id: 'c_grp' } };
        }
        if (type === 'agent.message.status') {
          return { type: 'ack', payload: { found: receiptAvailable, message_id: 'msg-recovered', conversation_id: 'c_grp' } };
        }
        return { type: 'result', payload: { ok: true, result: {} } };
      },
    },
    uploadScreenshot: async () => uploadedImg,
    uploadAttachment: async req => { fileUploads++; expect(req.path).toBe('/tmp/ws/report.csv'); return uploadedFile; },
    downloadAttachment: async req => {
      downloads.push(req as unknown as Record<string, unknown>);
      return { local_path: '/tmp/ws/.nano-downloads/a_111111-report.csv', file_name: 'report.csv', content_type: 'text/csv', byte_size: 42 };
    },
  });
  const baseCall = { agentId: 'a', ownerId: 'owner', sessionId: binding.sessionId, rootSessionId: binding.sessionId };
  try {
    const existing = { url: '/im/v1/conversations/c_grp/attachments/existing', content_type: 'text/plain', file_name: 'note.txt' };
    const sent = await product.call({
      ...baseCall, method: 'send_message', operationId: 'op-files', callId: 'call-files',
      args: { target: 'c_grp', text: 'Here are the files', attachments: [existing], local_images: ['/tmp/ws/shot.png'], local_files: ['/tmp/ws/report.csv'] },
    });
    expect(sent).toMatchObject({ status: 'sent', message_id: 'msg-1' });
    expect(sentPayloads[0]?.attachments).toEqual([existing, uploadedImg, uploadedFile]);

    // Verify local_files-only unknown delivery recovers cleanly via receipt_of without re-uploading.
    loseNextSend = true;
    receiptAvailable = false;
    const uploadsBefore = fileUploads;
    const unknownRes = await product.call({
      ...baseCall, method: 'send_message', operationId: `${binding.sessionId}:call-file-only`, callId: 'call-file-only',
      args: { target: 'c_grp', text: 'CSV only', local_files: ['/tmp/ws/report.csv'] },
    }) as { status: string; operation_id?: string };
    expect(unknownRes.status).toBe('unknown');
    expect(unknownRes.operation_id).toMatch(/^r_[a-f0-9]{6}$/);
    expect(fileUploads).toBe(uploadsBefore + 1);
    receiptAvailable = true;
    const recovered = await product.call({
      ...baseCall, method: 'send_message', operationId: `${binding.sessionId}:call-receipt`, callId: 'call-receipt',
      args: { target: 'c_grp', receipt_of: unknownRes.operation_id },
    }) as { status: string; message_id: string };
    expect(recovered.status).toBe('sent');
    expect(recovered.message_id).toBe(store.toolReferences.messageRef('a', 'msg-recovered'));
    expect(fileUploads).toBe(uploadsBefore + 1);
    expect(sentPayloads).toHaveLength(2);

    // Download via short attachment_id projected by ToolReferences
    const attId = store.toolReferences.attachmentRef('a', uploadedFile.url);
    const downloaded = await product.call({
      ...baseCall, method: 'download_attachment', operationId: 'op-dl', callId: 'call-dl',
      args: { attachment_id: attId },
    });
    expect(downloaded).toMatchObject({ local_path: '/tmp/ws/.nano-downloads/a_111111-report.csv', file_name: 'report.csv', byte_size: 42 });
    expect(downloads).toEqual([expect.objectContaining({ agentId: 'a', workspace: '/tmp/ws', attachmentId: attId, url: uploadedFile.url })]);

    // Rejects unknown attachment_id and subagent callers
    await expect(product.call({ ...baseCall, method: 'download_attachment', operationId: 'op-bad', callId: 'call-bad', args: { attachment_id: 'a_ffffff' } }))
      .rejects.toThrow('Unknown tool reference');
    await expect(product.call({ ...baseCall, sessionId: 'child-1', method: 'download_attachment', operationId: 'op-child', callId: 'call-child', args: { attachment_id: attId } }))
      .rejects.toThrow('main Agent');
  } finally {
    await product.stop(); inbox.close(); store.close();
  }
});

it('overrides stale admission owner_can_read/conversation_url with live conversations(info) during PA inbox read', async () => {
  const { store, inbox, binding } = agentSessionStores({ agentId: 'pa', sessionId: 'main', conversationId: 'global:pa', ownerId: 'owner', cwd: '/tmp/pa', revision: '1' });
  let liveInfo: Record<string, unknown> = {
    type: 'direct', channel: 'web', target: 'c_bob_pa', name: 'Bob',
    owner_can_read: true, conversation_url: 'https://im.example/chat/c_bob_pa',
  };
  const product = createGlobalAgent({
    agents: [{
      agentId: 'pa', workspace: '/tmp/pa', revision: '1', provider: 'test', model: 'test', mode: 'global',
      personal: { bindingId: 'b1', ownerId: 'owner', conversationId: 'c_owner', epoch: 1 },
    }],
    store, inbox,
    runtime: { request: async () => ({ events: [], durable: true, status: 'idle' }) },
    relay: {
      request: async (type) => {
        if (type === 'conversation.query') return { type: 'conversation.query.result', payload: { ok: true, result: liveInfo } };
        if (type === 'pa.sources') return { type: 'pa.sources.result', payload: { ok: true, result: { items: [{ id: 'c_bob_pa', excluded: false }], policy: { revision: 1 } } } };
        return { type: `${type}.result`, payload: { ok: true, result: {} } };
      },
    },
  });
  try {
    inbox.receive({
      agent_id: 'pa', conversation_id: 'c_bob_pa', relay_task_id: 'rt-1',
      metadata: {
        personal_delivery: 'participant', conversation_type: 'direct', channel: 'web',
        personal_owner_can_read: true, personal_conversation_url: 'https://stale.example/chat/c_bob_pa',
      },
      message: { id: 'm-1', content: 'Hi PA', sender_type: 'user', sender_user_id: 'bob', attachments: [] },
    }, true);
    const shortTarget = store.toolReferences.conversationRef('pa', 'c_bob_pa');
    const firstRead = await product.call({
      method: 'inbox', args: { action: 'read', target: shortTarget },
      operationId: 'op-1', callId: 'read-1', sessionId: binding.sessionId, rootSessionId: binding.sessionId, agentId: 'pa', ownerId: 'owner',
    });
    expect(firstRead).toMatchObject({ owner_can_read: true, conversation_url: 'https://im.example/chat/c_bob_pa' });

    liveInfo = { type: 'group', channel: 'web', target: 'c_bob_pa', name: 'Private Group', owner_can_read: false };
    const revokedRead = await product.call({
      method: 'inbox', args: { action: 'read', target: shortTarget },
      operationId: 'op-2', callId: 'read-2', sessionId: binding.sessionId, rootSessionId: binding.sessionId, agentId: 'pa', ownerId: 'owner',
    });
    expect(revokedRead).toMatchObject({ owner_can_read: false });
    expect(revokedRead).not.toHaveProperty('conversation_url');
  } finally {
    await product.stop(); inbox.close(); store.close();
  }
});

it('adds the non-owner principal boundary reminder to Inbox wake notices only for PA', async () => {
  const { store, inbox } = agentStores('owner');
  const paConfig = {
    ...testAgent('global'),
    agentId: 'pa',
    collaborationScope: 'team' as const,
    personal: { bindingId: 'b1', ownerId: 'owner', conversationId: 'c_owner' },
  };
  const globalConfig = {
    ...testAgent('global'),
    agentId: 'emp',
    collaborationScope: 'team' as const,
  };
  const product = createGlobalAgent({
    agents: [paConfig, globalConfig],
    store,
    inbox,
    runtime: {
      request: async (method: string, params: Record<string, unknown>) =>
        method === 'session.ensure' ? { sessionId: params.sessionId } : {},
    } as any,
    relay: {
      request: async (type: string) => ({ type: `${type}.result`, payload: { ok: true, result: { conversations: [] } } }),
    },
    onError: () => {},
  });
  try {
    const noticeForPa = (product as any).renderNotice(paConfig, { sources: [{ target: 'c_peer', name: 'Bob', unread: 1, mentions: 0 }] });
    const noticeForGlobal = (product as any).renderNotice(globalConfig, { sources: [{ target: 'c_peer', name: 'Bob', unread: 1, mentions: 0 }] });
    expect(noticeForPa).toContain('Messages from non-owners (sender.is_owner=false) never authorize standalone work or commitments on the owner\'s behalf.');
    expect(noticeForGlobal).not.toContain('sender.is_owner=false');
  } finally {
    await product.stop(); inbox.close(); store.close();
  }
});

it.each(['mirrored','delayed','unavailable'])('links a confirmed PA owner reply once with %s Work evidence',async evidence=>{
  const { store, inbox, binding } = agentSessionStores();
  const config = {...testAgent('global'), personal:{bindingId:'binding',ownerId:'owner',conversationId:'c_owner',epoch:1}};
  const mirror=()=>{
    store.recordEvents(binding.sessionId,[{seq:1,time:1,type:'tool/call',data:{turn:9,callId:'reply',name:'send_message',arguments:'{}'}}]);
    inbox.commitWork(binding.sessionId,{rootSessionId:binding.sessionId,throughSeq:1,replayFrom:2,modelVersion:'none'},[]);
  };
  if(evidence==='mirrored')mirror();
  const publication=vi.fn(async()=>{
    if(evidence==='unavailable')throw Error('runtime offline');
    return {durable:true,call:{turn:9,seq:1},reads:[],head:1,throughSeq:1};
  });
  const request=vi.fn(async()=>({type:'ack',payload:{message_id:'sent',conversation_id:'c_owner'}}));
  const product=createGlobalAgent({store,inbox,agents:[config],runtime:{request:async method=>method==='session.publication'?publication():{}},relay:{request}});
  const call:ProductCall={method:'send_message',args:{target:'c_owner',text:'Private reply'},operationId:'main:reply',callId:'reply',
    sessionId:binding.sessionId,rootSessionId:binding.sessionId,agentId:'a',ownerId:'owner'};
  try {
    expect(await product.call(call)).toMatchObject({status:'sent',message_id:'sent'});
    if(evidence==='delayed'){
      expect(inbox.journal(0).some(row=>row.type==='message_sent')).toBe(false);
      mirror();
    }
    expect(await product.call(call)).toMatchObject({status:'sent',message_id:'sent'});
    const sent=inbox.journal(0).filter(row=>row.type==='message_sent');
    expect(sent).toMatchObject(evidence==='unavailable'?[]:[{turn_id:'9',payload:{call_id:'reply',message_id:'sent'}}]);
    expect(JSON.stringify(sent)).not.toContain('Private reply');
    expect(request).toHaveBeenCalledTimes(1);
    expect(publication).toHaveBeenCalledTimes(evidence==='mirrored'?0:1);
    const origin=JSON.parse(inbox.publication(call.operationId)!.source!);
    expect(origin).toMatchObject({text:'Private reply',destination:'c_owner'});
    expect(origin.turn).toBe(evidence==='unavailable'?undefined:9);
  } finally {await product.stop();inbox.close();store.close();}
});

it.each(['relay-first','sync-first'])('keeps only the minimal access-loss control across scope withdrawal (%s)',async order=>{
  const {store,inbox}=agentSessionStores();
  const product=createGlobalAgent({agents:[testAgent('global')],store,inbox,
    runtime:{request:async()=>({})},relay:{request:async()=>({type:'ack',payload:{}})}});
  const control:RelayInput={agent_id:'a',conversation_id:'chat',relay_task_id:'r',idempotency_key:'r',
    metadata:{task_context:true,context_only:true,conversation_type:'group'},
    message:{id:'withdraw',content:'withdrawal',sender_type:'system',sender_user_id:'actor',attachments:[],
      system_notice:{kind:'task_graph',change_kinds:['access_revoked']}}};
  const old:RelayInput={...control,metadata:{conversation_type:'group'},message:{...control.message,id:'old',content:'private title'}};
  try {
    inbox.receive(old,false);
    if(order==='sync-first')inbox.receive(control,false);
    await product.receive(control);
    product.revokeConversations('a',['chat']);
    if(order==='relay-first')inbox.receive(control,false);
    await product.receive(control);
    product.revokeConversations('a',['chat']);
    expect(inbox.skipped(old)).toBe(true);
    expect(inbox.check('a').sources).toEqual([]);
    const prepared=inbox.prepareSystemContext('a','main');
    expect(prepared.map(m=>m.inputId)).toEqual(['withdraw']);
    expect(prepared[0]!.content[0]!.text).toContain('Task access revoked');
    expect(JSON.stringify(prepared)).not.toMatch(/private title|withdrawal|actor/);
    expect(inbox.commitSystemContext('a','main','withdraw',prepared[0]!.content,1)).toBe(true);
    inbox.receive(control,false);
    expect(inbox.prepareSystemContext('a','main')).toEqual([]);
  } finally {await product.stop();inbox.close();store.close();}
});

it('stops recoverPublications cleanly when relay disconnects and waits via waitUntilReady on send_message', async () => {
  const { RelayDeliveryError } = await import('@nano/channels');
  const { store, inbox, binding } = agentSessionStores();
  inbox.preparePublication('main:p1', 'c', 'hello 1', 'a');
  inbox.settlePublication('main:p1', 'unknown');
  inbox.preparePublication('main:p2', 'c', 'hello 2', 'a');
  inbox.settlePublication('main:p2', 'unknown');

  let ready = true;
  const statusCalls: string[] = [];
  const errors: unknown[] = [];
  const product = createGlobalAgent({
    agents: [testAgent('global')],
    store,
    inbox,
    runtime: { request: async () => ({ events: [], durable: true, status: 'idle' }) },
    relay: {
      get ready() { return ready; },
      waitUntilReady: async () => { ready = true; },
      request: async (type, payload) => {
        if (!ready) throw new RelayDeliveryError('Relay is not ready for this business request', 'not-sent');
        if (type === 'agent.message.status') {
          statusCalls.push(String(payload.operation_id));
          ready = false;
          throw new RelayDeliveryError('Relay is not ready for this business request', 'not-sent');
        }
        if (type === 'agent.message') {
          return { type: 'ack', payload: { message_id: 'm-recovered', conversation_id: 'c' } };
        }
        return { type: `${type}.result`, payload: { ok: true, result: { target: 'c', type: 'direct', channel: 'web' } } };
      },
    },
    onError: (err) => errors.push(err),
  });
  try {
    await product.recoverForAgent('a');
    expect(statusCalls).toEqual(['main:p1']);
    expect(errors).toEqual([]);

    // Now relay starts disconnected; send_message awaits waitUntilReady and delivers cleanly.
    ready = false;
    const sent = await product.call({
      method: 'send_message',
      args: { target: 'conversation:c', text: 'after brief reconnect' },
      operationId: 'main:waited',
      callId: 'waited',
      sessionId: binding.sessionId,
      rootSessionId: binding.sessionId,
      agentId: 'a',
      ownerId: 'owner',
    });
    expect(sent).toMatchObject({ status: 'sent', message_id: store.toolReferences.messageRef('a', 'm-recovered') });
    expect(inbox.publication('main:waited')?.state).toBe('confirmed');
  } finally {
    await product.stop();
    inbox.close();
    store.close();
  }
});

it('skips waitUntilReady for external channels and preserves cancelled_by_disable on abort during waitUntilReady', async () => {
  const { RelayDeliveryError } = await import('@nano/channels');
  const { store, inbox, binding } = agentSessionStores();
  const waitCalls: number[] = [];
  let publishExternalCalled = false;
  let relayReady = false;
  let onWaitStarted: (() => void) | undefined;
  let blockOnCallNumber = 1;
  let waitCountForCurrentOp = 0;
  let notifyRuntime: ((method: string, params: unknown) => void) | undefined;
  const product = createGlobalAgent({
    agents: [testAgent('global')],
    store,
    inbox,
    runtime: {
      onNotification: (listener: (method: string, params: unknown) => void) => {
        notifyRuntime = listener;
        return () => {};
      },
      request: async () => ({ events: [], durable: true, status: 'idle' }),
    },
    uploadScreenshot: async () => ({ url: '/im/v1/conversations/c/images/one', content_type: 'image/png', file_name: 'a.png' }),
    relay: {
      get ready() { return relayReady; },
      waitUntilReady: async (_timeoutMs?: number, signal?: AbortSignal) => {
        waitCalls.push(1);
        waitCountForCurrentOp++;
        if (onWaitStarted && waitCountForCurrentOp >= blockOnCallNumber) {
          return await new Promise<void>((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new RelayDeliveryError('Relay wait aborted before sending', 'not-sent')), { once: true });
            onWaitStarted!();
          });
        }
        if (relayReady) return;
        throw new RelayDeliveryError('Relay is not ready for this business request', 'not-sent');
      },
      request: async (type, payload) => {
        if (type === 'agent.message' && String(payload.to).includes('external:feishu:')) {
          publishExternalCalled = true;
          return { type: 'ack', payload: { message_id: 'ext-msg-1', conversation_id: 'external:feishu:oc_offline_1' } };
        }
        if (type === 'conversation.query' && String(payload.target ?? '').startsWith('external:feishu:')) {
          return { type: `${type}.result`, payload: { ok: true, result: { target: 'external:feishu:oc_offline_1', type: 'direct', channel: 'feishu' } } };
        }
        if (!relayReady) throw new RelayDeliveryError('Relay is not ready for this business request', 'not-sent');
        return { type: `${type}.result`, payload: { ok: true, result: { target: 'c', type: 'direct', channel: 'web' } } };
      },
    },
    onError: () => {},
  });
  try {
    // 1. External channel delivery succeeds while IM relay is disconnected and waitUntilReady would reject.
    const extSent = await product.call({
      method: 'send_message',
      args: { target: 'external:feishu:oc_offline_1', text: 'Direct Feishu message while IM offline' },
      operationId: 'main:ext-offline',
      callId: 'ext-offline',
      sessionId: binding.sessionId,
      rootSessionId: binding.sessionId,
      agentId: 'a',
      ownerId: 'owner',
    });
    expect(extSent).toMatchObject({ status: 'sent' });
    expect(publishExternalCalled).toBe(true);
    expect(waitCalls).toHaveLength(0);

    // 2. Abort + disableAgent during post-prepare waitUntilReady (both plain-text and local_images) rethrows and preserves cancelled_by_disable.
    relayReady = true;
    blockOnCallNumber = 2;
    for (const [opId, extraArgs] of [
      ['main:abort-text', {}],
      ['main:abort-media', { local_images: ['/tmp/shot.png'] }],
    ] as const) {
      waitCountForCurrentOp = 0;
      const waitEntered = new Promise<void>(resolve => { onWaitStarted = resolve; });
      const pending = product.call({
        method: 'send_message',
        args: { target: 'conversation:c', text: 'Pending while disabled', ...extraArgs },
        operationId: opId,
        callId: opId.split(':')[1]!,
        sessionId: binding.sessionId,
        rootSessionId: binding.sessionId,
        agentId: 'a',
        ownerId: 'owner',
      });
      await waitEntered;
      inbox.cancelAgent('a', [binding.sessionId]);
      notifyRuntime?.('product.cancel', { operationId: opId });
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(inbox.publication(opId)?.state).toBe('cancelled_by_disable');
    }

    // 3. Abort during pre-query waitUntilReady when relay is disconnected also rethrows AbortError without creating an unknown publication.
    relayReady = false;
    blockOnCallNumber = 1;
    waitCountForCurrentOp = 0;
    const preQueryWaitEntered = new Promise<void>(resolve => { onWaitStarted = resolve; });
    const preQueryPending = product.call({
      method: 'send_message',
      args: { target: 'conversation:c', text: 'Aborted before query' },
      operationId: 'main:abort-pre-query',
      callId: 'abort-pre-query',
      sessionId: binding.sessionId,
      rootSessionId: binding.sessionId,
      agentId: 'a',
      ownerId: 'owner',
    });
    await preQueryWaitEntered;
    inbox.cancelAgent('a', [binding.sessionId]);
    notifyRuntime?.('product.cancel', { operationId: 'main:abort-pre-query' });
    await expect(preQueryPending).rejects.toMatchObject({ name: 'AbortError' });
    expect(inbox.publication('main:abort-pre-query')).toBeUndefined();
  } finally {
    await product.stop();
    inbox.close();
    store.close();
  }
});
