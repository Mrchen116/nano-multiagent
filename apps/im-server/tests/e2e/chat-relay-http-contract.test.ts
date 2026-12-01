import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';
import { expect,it } from 'vitest';
import { chatRelayHttp, chatRequest, imToNodeFrame, userControl, userEventFrame, userPing, userResume, type ChatRequest } from '@nano/product-contracts/im-chat-http';
import { WebRelayConnection } from '@nano/channels';
import { start,bind,Frames } from './helpers.js';

it('round-trips the user socket, replay cursor, threads and correlated gateway commands through real connections',async () => {
  const center=await start(), g=await bind(center);
  const user=center.tokens.alice;
  async function read<T>(request:ChatRequest<T>,token=user) {
    const headers=new Headers(request.init.headers);
    headers.set('Authorization','Bearer '+token);
    const r=await fetch(center.base+request.path,{...request.init,headers});
    expect(r.ok,request.path+' returned '+r.status).toBe(true);
    return request.decode(await r.json());
  }
  const {ticket}=await read(chatRelayHttp.wsTicket.request({body:{}}));
  const url=new URL(chatRelayHttp.userSocket.route.url,center.base);url.protocol='ws:';url.searchParams.set('ticket',ticket);
  const socket=new WebSocket(url,{origin:'http://127.0.0.1:8011'});
  const browser=new Frames(socket);
  const relay=new WebRelayConnection({url:center.base, credentials:()=>({accessToken:g.runtime,registration:{node_id:g.node,agents:['assistant','global']}}),
    heartbeatIntervalMs:60000,ackTimeoutMs:5000,onFrame:()=>{}});
  try {
    await once(socket,'open');
    const cursor=await read(chatRelayHttp.syncCursor.request({query:new URLSearchParams({view:'cursor'})}));
    socket.send(JSON.stringify(userResume(cursor.max_event_id)));
    socket.send(JSON.stringify(userPing));
    expect(await browser.next(f=>f.op==='pong')).toEqual({op:'pong'});

    const status=await browser.next(f=>f.event_type==='node.status_changed' && f.data.node_id===g.node);
    expect(userEventFrame(status)).toMatchObject({payload:{node_id:g.node,status:'online'}});
    expect(()=>userEventFrame({...status,data:{...status.data,status:42}})).toThrow('node.status_changed');
    const room=await read(chatRequest('createConversation',{body:{title:'Wire room',type:'group',participants:[{type:'user',id:'alice'},{type:'user',id:'bob'}]}}));
    const root=await read(chatRequest('createMessage',{params:{conversation_id:room.id},body:{content:'Wire message',sender:{type:'user',id:'alice'},attachments:[],timezone:'UTC'}}));
    const event=await browser.next(f=>f.event_type==='message.created' && f.message_id===root.id);
    expect(userEventFrame(event)).toMatchObject({eventType:'message.created',payload:{message_id:root.id,conversation_id:room.id,content:'Wire message'}});
    const params={conversation_id:room.id,root_id:root.id};
    expect((await read(chatRelayHttp.thread.request({params}))).root.id).toBe(root.id);
    expect(await read(chatRelayHttp.follow.request({params,body:{following:true}}))).toEqual({following:true});
    expect(await read(chatRelayHttp.receipts.request({body:{message_ids:[root.id]}}),center.tokens.bob)).toEqual({ok:true});

    g.socket.send(JSON.stringify({type:'node.heartbeat',payload:[]}));
    const rejected=imToNodeFrame(await g.frames.next(f=>f.type==='error'));
    expect(rejected.payload.code).toBe('invalid_message');
    g.socket.terminate();
    expect((await relay.start()).node_epoch).toEqual(expect.any(Number));
    const ack=await relay.request('agent.work.append',{node_id:g.node,journal_id:'ws-contract',from_seq:1,events:[
      {seq:1,event_id:'ws-event',session_id:'ws-session',root_agent_id:'global',type:'session_registered',payload:{scope:'global_main'}},
    ]});
    expect(ack).toMatchObject({type:'agent.work.ack',payload:{through_seq:1,request_id:expect.any(String)}});
    await expect(relay.request('node.delivery_receipt',{delivery_status:'read'})).rejects.toMatchObject({delivery:'not-sent'});
    expect(()=>userEventFrame({...event,data:{...event.data,message_id:undefined}})).toThrow();
    expect(userControl({op:'resume',after_event_id:-1})).toEqual({op:'resume',after_event_id:0});

    // A malformed historical row must still let a real viewer recover from the HTTP snapshot.
    const db=new DatabaseSync(center.dbPath);
    let before:number;
    try {
      before=(db.prepare('SELECT MAX(event_id) AS id FROM conversation_events').get() as {id:number}).id;
      db.prepare("INSERT INTO conversation_events(conversation_id,event_type,delivery_status,payload_json,created_at) VALUES(?,'message.delta','pending','{}',?)")
        .run(room.id,new Date().toISOString());
    } finally {db.close();}
    socket.send(JSON.stringify(userResume(before)));
    expect(await browser.next(f=>f.op==='resync_required')).toMatchObject({reason:'invalid_event'});
    expect((await read(chatRelayHttp.syncCursor.request({query:new URLSearchParams({view:'cursor'})}))).max_event_id).toBeGreaterThan(before);
  } finally {
    await relay.stop();socket.terminate();
  }
},45000);
