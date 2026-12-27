import {DatabaseSync} from 'node:sqlite';
import {expect,it} from 'vitest';
import {start,bind,connect} from './helpers.js';

it('saves offline messages and recovers through a bounded node window with monotonic receipts',async()=>{
 const f=await start(),g=await bind(f);
 const created=await f.http('POST','/im/v1/conversations',{title:'Recovery',type:'direct',participants:[{type:'agent',id:'assistant'}]},f.tokens.alice);expect(created.status,created.body).toBe(201);const id=created.body.id;
 const send=(i:number)=>f.http('POST',`/im/v1/conversations/${id}/messages`,{sender_user_id:'alice',content:`message ${i}`},f.tokens.alice,{'Idempotency-Key':`message-${i}`});
 for(let i=0;i<40;i++)expect((await send(i)).status).toBe(201);
 await expect.poll(()=>g.frames.queue.filter(p=>p.type==='relay.message').length).toBe(32);
 const input=await g.frames.next(p=>p.type==='relay.message');
 expect((await g.frames.send('node.delivery_receipt',{node_id:g.node,relay_task_id:input.payload.relay_task_id,delivery_status:'completed',request_id:'complete'})).payload.request_id).toBe('complete');
 await expect.poll(()=>g.frames.queue.filter(p=>p.type==='relay.message').length).toBe(32);
 await g.frames.send('node.delivery_receipt',{node_id:g.node,relay_task_id:input.payload.relay_task_id,delivery_status:'sent',request_id:'late'});
 const history=await f.http('GET',`/im/v1/conversations/${id}/messages?limit=100`,undefined,f.tokens.alice);
 expect(history.body.items.find((m:any)=>m.message?.id===input.payload.message.id)?.message.delivery_status).toBe('completed');
 g.socket.terminate();await new Promise(r=>g.socket.once('close',r));
 expect((await send(40)).status).toBe(201);
 const again=await connect(f,g.node,g.runtime);await expect.poll(()=>again.frames.queue.filter(p=>p.type==='relay.message').length).toBe(32);
 expect(again.frames.queue.filter(p=>p.type==='relay.message').every(p=>p.payload.message.id!==input.payload.message.id)).toBe(true);
},15000);

it('establishes current scope without a Work flush and history cannot replace it',async()=>{
 const f=await start(),g=await bind(f);
 const scope=await g.frames.send('agent.session.ensure',{node_id:g.node,agent_id:'global',session_id:'current-main',request_id:'scope'});
 expect(scope).toMatchObject({type:'ack',payload:{request_id:'scope',session_id:'current-main'}});
 const queried=await g.frames.send('conversation.query',{node_id:g.node,agent_id:'global',session_id:'current-main',action:'list',request_id:'query'});expect(queried.payload.ok).toBe(true);
 const uploaded=await f.http('POST','/im/v1/gateway/work-sync/journals/history/events',{from_seq:1,events:[{seq:1,event_id:'old',root_agent_id:'global',session_id:'old-main',type:'session_registered',payload:{scope:'global_main'}}]},g.runtime);expect(uploaded.status).toBe(200);
 const retired=await g.frames.send('conversation.query',{node_id:g.node,agent_id:'global',session_id:'old-main',action:'list',request_id:'old-query'});expect(retired.type==='error'||retired.payload.ok===false).toBe(true);
 expect((await g.frames.send('conversation.query',{node_id:g.node,agent_id:'global',session_id:'current-main',action:'list',request_id:'still-current'})).payload.ok).toBe(true);
});

it('projects Global Agent receipt stages separately from the relay lifecycle', async () => {
  const f = await start(), g = await bind(f);
  const conversation = await f.http('POST', '/im/v1/conversations', {
    title: 'Global Agent receipt', type: 'direct', participants: [{ type: 'agent', id: 'global' }],
  }, f.tokens.alice);
  expect(conversation.status, conversation.body).toBe(201);
  const messages = `/im/v1/conversations/${conversation.body.id}/messages`;
  const sent = await f.http('POST', messages, { sender_user_id: 'alice', content: 'Check the itinerary' }, f.tokens.alice);
  expect(sent.status, sent.body).toBe(201);
  expect(sent.body.receipts).toMatchObject([{ status: 'sent' }]);

  const input = await g.frames.next(frame => frame.type === 'relay.message');
  const receipt = async (status: string) => {
    const reply = await g.frames.send('node.delivery_receipt', {
      node_id: g.node, relay_task_id: input.payload.relay_task_id, delivery_status: status, request_id: status,
    });
    expect(reply.type, reply.payload).toBe('ack');
  };
  const history = async () => {
    const response = await f.http('GET', messages, undefined, f.tokens.alice);
    return response.body.items.find((item: any) => item.message?.id === sent.body.id)?.message;
  };
  await receipt('accepted');
  expect((await history()).receipts).toMatchObject([{ status: 'sent' }]);
  await receipt('completed');
  expect((await history()).receipts).toMatchObject([{ status: 'sent' }]);
  await receipt('sent');
  expect((await history()).receipts).toMatchObject([{ recipient_id: input.payload.participants.find((actor: any) => actor.id === 'global').user_id, status: 'received' }]);
  await receipt('read');
  const db = new DatabaseSync(f.dbPath, { readOnly: true });
  try {
    const events = db.prepare(`SELECT message_id FROM conversation_events
      WHERE conversation_id=? AND event_type='message.receipts_changed'`).all(conversation.body.id);
    expect(events).toEqual([{ message_id: null }, { message_id: null }]);
  } finally {
    db.close();
  }
  await receipt('failed');
  expect((await history()).receipts).toMatchObject([{ recipient_id: input.payload.participants.find((actor: any) => actor.id === 'global').user_id, status: 'read' }]);
});

it.each(['direct', 'group'] as const)('confirms %s delivery from each real recipient and exposes details only to the sender', async type => {
  const f = await start();
  const g = type === 'group' ? await bind(f) : undefined;
  const conversation = await f.http('POST', '/im/v1/conversations', {
    title: 'Member receipts', type, participants: [{type:'user',id:'bob'}, ...(g ? [
      {type:'agent',id:'global'}, {type:'agent',id:'assistant'},
    ] : [])],
  }, f.tokens.alice);
  expect(conversation.status, JSON.stringify(conversation.body)).toBe(201);
  const base = `/im/v1/conversations/${conversation.body.id}`;
  const sent = await f.http('POST', `${base}/messages`, {content:'Regular group update', sender_user_id:'alice'}, f.tokens.alice);
  expect(sent.status).toBe(201);
  expect(sent.body.receipts).toHaveLength(g ? 3 : 1);
  expect(sent.body.agent_handling).toBeUndefined();
  expect(sent.body.receipts.every((receipt: any) => receipt.status === 'sent')).toBe(true);

  const readMessage = async (viewer: string) => (await f.http('GET', `${base}/messages/${sent.body.id}`, undefined, f.tokens[viewer])).body.message;
  const confirm = (viewer: string) => f.http('POST', '/im/v1/message-receipts', {message_ids:[sent.body.id]}, f.tokens[viewer]);
  await confirm('outsider');
  expect((await readMessage('alice')).receipts).toContainEqual(expect.objectContaining({recipient_id:'bob',status:'sent'}));
  expect((await readMessage('bob')).receipts).toBeUndefined();
  expect((await confirm('bob')).status).toBe(200);
  expect((await readMessage('alice')).receipts).toContainEqual(expect.objectContaining({recipient_id:'bob',status:'received'}));

  if (g) {
    for (const agent of ['global','assistant']) {
      const relay = await g.frames.next(frame => frame.type === 'relay.message' && frame.payload.agent_id === agent);
      expect(relay.payload.metadata).toMatchObject({agent_receipt:true,mentioned_agent_ids:[]});
      for (const status of ['sent','read']) {
        const reply = await g.frames.send('node.delivery_receipt', {
          node_id:g.node, relay_task_id:relay.payload.relay_task_id, delivery_status:status, request_id:agent+status,
        });
        expect(reply.type).toBe('ack');
      }
    }
    expect((await readMessage('alice')).receipts.map((receipt: any) => receipt.status).sort()).toEqual(['read','read','received']);
  }
  if (g) {
    const global = conversation.body.participants.find((actor: any) => actor.id === 'global');
    expect((await f.http('DELETE', `${base}/participants/${global.user_id}`, undefined, f.tokens.alice)).status).toBeLessThan(300);
    expect((await readMessage('alice')).receipts).toContainEqual(expect.objectContaining({
      recipient_id: global.user_id, recipient: expect.objectContaining({id:'global', type:'agent', user_id:global.user_id}),
    }));
  }
  expect((await f.http('POST', `${base}/read`, {last_read_message_id:sent.body.id}, f.tokens.bob)).status).toBe(200);
  await confirm('bob');
  expect((await readMessage('alice')).receipts.every((receipt: any) => receipt.status === 'read')).toBe(true);
});

it.each([['turn_end','socket'],['message_sent','socket'],['message_sent','http']])('ties direct handling to the exact running Inbox turn until %s via %s', async (finish, transport) => {
  const receiver='http://127.0.0.1:1/im/v1/usage/ingest';
  const f = await start(undefined,{IM_USAGE_RECEIVER_URL:receiver,IM_USAGE_TOKEN:'test-write',IM_USAGE_ALLOW_PRIVATE_HTTP:'1'}), g = await bind(f);
  expect((await f.http('PATCH','/im/v1/usage/consent',{enabled:true,receiver,policy_version:'1'},f.tokens.alice)).status).toBe(200);
  const chat = (await f.http('POST', '/im/v1/conversations', {
    title: 'Private', type: 'direct', participants: [{ type: 'agent', id: 'global' }],
  }, f.tokens.alice)).body.id;
  const path = `/im/v1/conversations/${chat}/messages`;
  const sent = (await f.http('POST', path, { sender_user_id: 'alice', content: 'Plan' }, f.tokens.alice)).body;
  expect(sent.agent_handling).toBe('waiting');
  const input = await g.frames.next(frame => frame.type === 'relay.message');
  const history = async () => (await f.http('GET', path, undefined, f.tokens.alice)).body.items.at(-1).message;
  const receipt = async (delivery_status: string) => {
    const ack = await g.frames.send('node.delivery_receipt', {
      node_id: g.node, relay_task_id: input.payload.relay_task_id, delivery_status, request_id: delivery_status,
    });
    expect(ack.type).toBe('ack');
  };
  for (const [stage, tick] of [['accepted','sent'],['sent','received'],['read','read']] as const) {
    await receipt(stage);
    expect(await history()).toMatchObject({agent_handling:'accepted', receipts:[{status:tick}]});
  }
  let seq = 0;
  const append = async (type: string, payload: object) => {
    seq++;
    const batch = {from_seq:seq,events:[{seq,type,payload,event_id:type==='retry_summary'?'main:retry:7':'work-'+seq,root_agent_id:'global',session_id:'main',
      observed_at:new Date().toISOString(),...(seq > 1 ? {turn_id:'1'} : {})}]};
    if(transport==='http'){
      for(let i=0;i<2;i++){
        const ack = await f.http('POST','/im/v1/gateway/work-sync/journals/handling/events',batch,g.runtime,
          {'x-work-produced-seq':String(seq),'x-work-processing-pending':'false'});
        expect(ack.body).toMatchObject({through_seq:seq});
      }
      return;
    }
    const ack = await g.frames.send('agent.work.append', {node_id:g.node, journal_id:'handling', ...batch});
    expect(ack.payload, JSON.stringify(ack)).toMatchObject({through_seq:seq});
  };
  if(transport==='http'){
    const scope=await g.frames.send('agent.session.ensure',{node_id:g.node,agent_id:'global',session_id:'main',request_id:'scope'});
    expect(scope.type).toBe('ack');
    // These commit to Work, but neither retired sessions nor undated HTTP
    // recovery in the active session are live executions.
    const events=[
      {type:'session_registered',session_id:'restored',payload:{scope:'global_main'}},
      ...['restored','main'].flatMap(session_id=>['turn_started','turn_end'].map(type=>({
        type,session_id,turn_id:'old',payload:{},...(session_id==='restored'?{observed_at:new Date().toISOString()}:{}),
      }))),
    ].map((event,i)=>({...event,seq:i+1,event_id:'old-'+i,root_agent_id:'global'}));
    const history=await f.http('POST','/im/v1/gateway/work-sync/journals/archive/events',{from_seq:1,events},g.runtime);
    expect(history.body).toMatchObject({through_seq:events.length});
  }
  await append('session_registered', {scope:'global_main'});
  await append('turn_start', {origin:'inbox'});
  const read = (conversation_id: string, complete_message: boolean) => append('inbox_read_committed', {
    call_id:'read-'+seq, source_refs:[{conversation_id, message_id:sent.id, complete_message}],
  });
  await read('other', true);
  await read(chat, false);
  expect((await history()).agent_handling).toBe('accepted');
  const retry={segment_id:'7',retry_count:100000,reason:'connection',started_ms:Date.now()-120000,last_retry_ms:Date.now()};
  const report=(revision:number)=>g.frames.send('node.work.progress',{node_id:g.node,agent_id:'global',request_id:'progress-'+revision,
    progress:{session_id:'main',turn_id:'1',native_turn:1,revision,phase:'retrying',since_ms:retry.started_ms,retry}});
  if (transport==='http') {
    expect(await report(1)).toMatchObject({type:'ack'});
    expect((await history()).agent_wait).toBeUndefined();
  }
  await read(chat, true);
  expect((await history()).agent_handling).toBe('thinking');
  if (transport==='http') {
    const get=async()=> (await f.http('GET','/im/v1/agents/global/work',undefined,f.tokens.alice)).body;
    expect((await history()).agent_wait).toMatchObject({kind:'retrying',session_id:'main',turn_id:'1',reason:'connection'});
    expect((await get()).progress).toMatchObject({retry,stop_target:{segment_id:'7',native_turn:1}});
    await append('retry_summary',{...retry,ended_ms:Date.now(),outcome:'recovered'});
    expect(await report(2)).toMatchObject({type:'ack'});
    expect((await history()).agent_wait).toBeUndefined();
    const view=await get();
    expect(view.progress).toBeUndefined();
    expect(view.turns[0].items.filter((i:any)=>i.kind==='retry_summary')).toMatchObject([{payload:{retry_count:100000}}]);
  }
  if (finish === 'message_sent') {
    const reply = await g.frames.send('agent.message', {node_id:g.node, to:'conversation:'+chat,
      from_session_id:'global|tool_call:reply', text:'Itinerary'});
    const message = async () => (await f.http('GET', path+'/'+sent.id, undefined, f.tokens.alice)).body.message;
    expect((await message()).agent_handling).toBeUndefined();
    await append('message_sent', {call_id:'reply', conversation_id:chat, message_id:reply.payload.message_id});
    expect((await message()).agent_handling).toBeUndefined();
  }
  await append('turn_end', {completed:true});
  const stats=new DatabaseSync(f.dbPath+'.usage.sqlite',{readOnly:true,timeout:5000});
  try {
    const metrics=()=>stats.prepare('SELECT payload FROM outgoing').all().map(row=>JSON.parse(String(row.payload)).metrics);
    await expect.poll(()=>metrics().some(m=>m.runs_completed===1)).toBe(true);
    // The worker commits the reply milestone after the execution counter.
    await expect.poll(()=>metrics().some(m=>m.first_success===1)).toBe(finish==='message_sent');
    expect(metrics().reduce((n,m)=>n+(m.runs_started??0),0)).toBe(1);
    expect(metrics().reduce((n,m)=>n+(m.first_response_samples??0),0)).toBe(finish==='message_sent'?1:0);
  } finally { stats.close(); }
  expect((await history()).agent_handling).toBeUndefined();
  await receipt('completed');
  expect((await history()).agent_handling).toBeUndefined();
});

it('clears direct agent_handling on any subsequent DM reply regardless of reply_to and on terminal CLI turns without inbox_read_committed', async () => {
  const f = await start(), g = await bind(f);
  const chat = (await f.http('POST', '/im/v1/conversations', {
    title: 'Direct CLI', type: 'direct', participants: [{ type: 'agent', id: 'global' }],
  }, f.tokens.alice)).body.id;
  const path = `/im/v1/conversations/${chat}/messages`;
  const readMsg = async (id: string) => (await f.http('GET', `${path}/${id}`, undefined, f.tokens.alice)).body.message;
  const acceptRelay = async (messageId: string, reqId: string) => {
    const frame = await g.frames.next(item => item.type === 'relay.message' && item.payload.message?.id === messageId);
    const ack = await g.frames.send('node.delivery_receipt', {
      node_id: g.node, relay_task_id: frame.payload.relay_task_id, delivery_status: 'accepted', request_id: reqId,
    });
    expect(ack.type).toBe('ack');
    return frame.payload.relay_task_id as string;
  };

  // 1. External CLI / unquoted DM reply without inbox_read_committed clears accepted immediately.
  const m1 = (await f.http('POST', path, { sender_user_id: 'alice', content: 'First' }, f.tokens.alice)).body;
  await acceptRelay(m1.id, 'acc-1');
  expect((await readMsg(m1.id)).agent_handling).toBe('accepted');
  const r1 = await g.frames.send('agent.message', {
    node_id: g.node, to: `conversation:${chat}`, from_session_id: 'global|tool_call:r1', text: 'Reply without reply_to',
  });
  expect(r1.type).toBe('ack');
  expect((await readMsg(m1.id)).agent_handling).toBeUndefined();

  // 2. A newer user message sent after r1 still waits, and a reply quoting an older message still clears it.
  const m2 = (await f.http('POST', path, { sender_user_id: 'alice', content: 'Second' }, f.tokens.alice)).body;
  expect((await readMsg(m2.id)).agent_handling).toBe('waiting');
  await acceptRelay(m2.id, 'acc-2');
  expect((await readMsg(m2.id)).agent_handling).toBe('accepted');
  const r2 = await g.frames.send('agent.message', {
    node_id: g.node, to: `conversation:${chat}`, from_session_id: 'global|tool_call:r2',
    text: 'Answering while quoting m1', reply_to_message_id: m1.id,
  });
  expect(r2.type).toBe('ack');
  expect((await readMsg(m2.id)).agent_handling).toBeUndefined();

  // 3. A thread reply does NOT prematurely clear a newer main-timeline DM message.
  const m3 = (await f.http('POST', path, { sender_user_id: 'alice', content: 'Third' }, f.tokens.alice)).body;
  const relay3 = await acceptRelay(m3.id, 'acc-3');
  const threadReply = await g.frames.send('agent.message', {
    node_id: g.node, to: `conversation:${chat}`, from_session_id: 'global|tool_call:r3-thread',
    text: 'Side thread note', in_thread_of: m1.id,
  });
  expect(threadReply.type).toBe('ack');
  expect((await readMsg(m3.id)).agent_handling).toBe('accepted');
  // Failing m3 via delivery receipt clears waiting cleanly.
  const failAck = await g.frames.send('node.delivery_receipt', {
    node_id: g.node, relay_task_id: relay3, delivery_status: 'failed', error_code: 'timeout', detail: 'Timed out', request_id: 'fail-3',
  });
  expect(failAck.type).toBe('ack');
  expect((await readMsg(m3.id)).agent_handling).toBeUndefined();

  // 4. External CLI turn_started (human trigger, no inbox_read_committed) + terminal failed turn_end clears waiting.
  const m4 = (await f.http('POST', path, { sender_user_id: 'alice', content: 'Fourth' }, f.tokens.alice)).body;
  await acceptRelay(m4.id, 'acc-4');
  expect((await readMsg(m4.id)).agent_handling).toBe('accepted');
  let seq = 0;
  const append = async (type: string, payload: object, turnId?: string) => {
    seq++;
    const ack = await g.frames.send('agent.work.append', {
      node_id: g.node, journal_id: 'cli-direct', from_seq: seq,
      events: [{ seq, type, payload, event_id: `cli-${seq}`, root_agent_id: 'global', session_id: 'cli-main', observed_at: new Date().toISOString(), ...(turnId ? { turn_id: turnId } : {}) }],
    });
    expect(ack.payload).toMatchObject({ through_seq: seq });
  };
  await append('session_registered', { scope: 'global_main', runtime: 'codex' });
  await append('turn_started', { origin: 'system', trigger: { kind: 'human', source: { kind: 'human', messageId: m4.id, channel: chat } } }, 'cli-turn-1');
  expect((await readMsg(m4.id)).agent_handling).toBe('thinking');
  await append('turn_end', { status: 'failed', error: 'provider timeout' }, 'cli-turn-1');
  expect((await readMsg(m4.id)).agent_handling).toBeUndefined();
});
