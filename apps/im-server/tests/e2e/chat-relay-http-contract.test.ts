import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';
import { expect,it } from 'vitest';
import { chatRelayHttp, chatRequest, checkGatewayReply, imToNodeFrame, userControl, userEventFrame, userPing, userResume, type ChatRequest } from '@nano/product-contracts/im-chat-http';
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
    const cursor=await read(chatRelayHttp.syncCursor.request({query:{view:'cursor'}}));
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
    const follow = chatRelayHttp.follow.request({params,body:{following:false}});
    expect(await read(follow)).toEqual({following:false});
    const bareHeaders = {Authorization:'Bearer ' + center.tokens.alice};
    expect((await fetch(center.base + follow.path,{method:'POST',headers:bareHeaders})).status).toBe(415);
    expect((await fetch(center.base + follow.path,{method:'POST',headers:{...bareHeaders,'content-type':'application/json'},body:'{}'})).status).toBe(400);
    expect((await read(chatRelayHttp.thread.request({params}))).following).toBe(false);
    expect(await read(chatRelayHttp.follow.request({params,body:{following:true}}))).toEqual({following:true});
    await read(chatRequest('createMessage',{params:{conversation_id:room.id},body:{sender:{type:'user',id:'bob'},content:'Thread reply',thread_root_message_id:root.id,attachments:[],timezone:'UTC'}}),center.tokens.bob);
    const unread=chatRelayHttp.unreadThreads.request({params:{conversation_id:room.id}});
    expect((await read(unread)).unread_threads).toEqual([{root_message_id:root.id,unread_count:1,root_created_at:root.created_at,latest_reply_at:expect.any(String),thread_title:'Wire message'}]);
    const page=await read(chatRequest('listMessages',{params:{conversation_id:room.id},query:{}}));
    expect(page.unread_threads?.[0].root_message_id).toBe(root.id);
    expect(page.items[0]).toMatchObject({message:{id:root.id,thread:{unread_count:1}}});
    expect(await read(chatRelayHttp.follow.request({params,body:{following:false}}))).toEqual({following:false});
    const cleared=await browser.next(f=>f.event_type==='conversation.read'&&f.data.thread_root_message_id===root.id);
    expect(userEventFrame(cleared)?.payload).toMatchObject({thread_unread_count:0,unread_thread_count:0,main_unread_count:0});
    expect(await read(unread)).toEqual({unread_threads:[]});
    expect(await read(chatRelayHttp.receipts.request({body:{message_ids:[root.id]}}),center.tokens.bob)).toEqual({ok:true});

    g.socket.send(JSON.stringify({type:'node.heartbeat',payload:[]}));
    const rejected=imToNodeFrame(await g.frames.next(f=>f.type==='error'));
    expect(rejected.payload.code).toBe('invalid_message');
    g.socket.send(JSON.stringify({type:'pa.action.commit',payload:{node_id:g.node,agent_id:'global',proposal_ref:'p'}}));
    expect((await g.frames.next(f=>f.type==='error')).payload.code).toBe('invalid_message');
    g.socket.terminate();
    expect((await relay.start()).node_epoch).toEqual(expect.any(Number));
    const ack=await relay.request('agent.work.append',{node_id:g.node,journal_id:'ws-contract',from_seq:1,events:[
      {seq:1,event_id:'ws-event',session_id:'ws-session',root_agent_id:'global',type:'session_registered',payload:{scope:'global_main'}},
    ]});
    const privateRoom=await read(chatRequest('createConversation',{body:{type:'direct',title:'Assistant',participants:[{type:'agent',id:'assistant'}]}}));
    const stream=async(kind:string,payload:Record<string,unknown>)=>(await relay.request('node.streaming_delta',{node_id:g.node,kind,...payload})).payload;
    const startTurn=(run_id:string,extra:Record<string,unknown>={})=>stream('turn_start',{agent_id:'assistant',conversation_id:privateRoom.id,run_id,idempotency_key:run_id,...extra});
    const first=await startTurn('process-wire');
    const message_id=String(first.message_id);
    const boundary=await relay.request('agent.config.boundary',{agent_id:'assistant',conversation_id:privateRoom.id,
      before_message_id:message_id,runtime_fingerprint:'wire-test',fingerprint_schema:'v1'});
    expect(boundary.payload.boundary_id).toEqual(expect.any(String));
    await stream('thinking_segment',{message_id,process_seq:7,text:'Observed thought'});
    const thought=userEventFrame(await browser.next(f=>f.event_type==='thinking.segment'));
    expect(thought?.payload.segment).toEqual({seq:7,text:'Observed thought'});
    const draft={item_id:'draft-wire',kind:'draft',run_id:'process-wire',draft_id:'draft-wire',text:'Unpublished draft',source:'assistant'};
    await stream('reply_process',{message_id,item:draft});
    expect(userEventFrame(await browser.next(f=>f.event_type==='reply_process.upserted'&&f.data.item.kind==='draft'))?.payload.item).toEqual(draft);
    const second=await startTurn('process-next',{reply_process_transition:{run_id:'process-next',predecessor_message_id:message_id,include_handoff:true,source_messages:[]}});
    for(const kind of ['segment_handoff','revalidation']) {
      const notice=await browser.next(f=>f.event_type==='reply_process.upserted'&&f.data.item.kind===kind);
      expect(userEventFrame(notice)?.payload.item).toMatchObject({kind,run_id:'process-next'});
    }
    const detail=async(id:string)=>(await read(chatRequest('getMessageDetail',{params:{conversation_id:privateRoom.id,message_id:id}}))).message;
    const previous=await detail(message_id), next=await detail(String(second.message_id));
    expect(previous.thinking).toEqual([{seq:7,text:'Observed thought'}]);
    expect(previous.reply_process?.map(item=>item.kind)).toEqual(['draft','segment_handoff']);
    expect(next.reply_process).toEqual([expect.objectContaining({kind:'revalidation',predecessor_message_id:message_id,source_messages:[]})]);
    const history=await read(chatRequest('listMessages',{params:{conversation_id:privateRoom.id},query:{}}));
    expect(history.items.filter(row=>row.type==='message').map(row=>row.message.id)).toEqual([message_id,second.message_id]);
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
    expect((await read(chatRelayHttp.syncCursor.request({query:{view:'cursor'}}))).max_event_id).toBeGreaterThan(before);
  } finally {
    await relay.stop();socket.terminate();
  }
},45000);

it('checks the operation-specific PA, task and query results against the registered node and durable IM state',async()=>{
  const center=await start(), gateway=await bind(center);
  const room=await center.http('POST','/im/v1/conversations',{title:'PA',type:'direct',participants:[{type:'agent',id:'global'}]},center.tokens.alice);
  const peer=await center.http('POST','/im/v1/conversations',{title:'Peer',type:'direct',participants:[{type:'user',id:'bob'}]},center.tokens.alice);
  expect(room.status).toBe(201);
  const db=new DatabaseSync(center.dbPath);
  const epoch=(db.prepare('SELECT node_epoch FROM node_binding_state WHERE node_id=?').get(gateway.node) as {node_epoch:number}).node_epoch;
  try {
    db.prepare("INSERT INTO personal_agent_bindings VALUES('relay-pa','alice','alice','global',?,?,?,'Assistant','fixture','active',NULL,?)")
      .run(gateway.node,epoch,room.body.id,new Date().toISOString());
    db.prepare("INSERT INTO pa_policies(binding_id) VALUES('relay-pa')").run();
    db.prepare("UPDATE agent_profiles SET tool_allowlist_json=json_insert(tool_allowlist_json,'$[#]','agent_creation','$[#]','crewden','$[#]','task_graph') WHERE agent_id='global'").run();
  } finally {db.close();}
  const incoming=await center.http('POST','/im/v1/conversations/'+room.body.id+'/messages',{sender_user_id:'alice',content:'Please review the shared note.'},center.tokens.alice);
  expect(incoming.status).toBe(201);
  gateway.socket.terminate();
  const relay=new WebRelayConnection({url:center.base,credentials:()=>({accessToken:gateway.runtime,registration:{node_id:gateway.node,agents:['global','assistant']}}),onFrame:()=>{},heartbeatIntervalMs:60000});
  const args={node_id:gateway.node,agent_id:'global',binding_id:'relay-pa',epoch,session_id:'relay-pa-main'};
  const call=async(type:string,input:Record<string,unknown>={})=>{
    const response=await relay.request(type,{...args,...input});
    expect(response.payload, type+' '+String(input.action??'')+' '+JSON.stringify(response.payload.error??'')).toMatchObject({ok:true});
    return response.payload.result as Record<string,any>;
  };
  try {
    await relay.start();
    expect((await relay.request('agent.session.ensure',args)).payload.session_id).toBe(args.session_id);
    expect((await call('pa.state')).binding.agent_id).toBe('global');
    expect(await call('pa.agent.creation',{action:'status',request_key:'unknown-create'})).toMatchObject({status:'not_started'});
    expect((await call('pa.sources',{action:'list'})).policy.revision).toBe(1);
    expect(await call('pa.runtime.status',{available:true})).toEqual({recorded:true});
    expect(await call('pa.source.admit',{conversation_id:room.body.id,source_message_id:incoming.body.id})).toMatchObject({allowed:true,is_owner:true});
    expect((await call('pa.input.context',{source_message_id:incoming.body.id})).current.content).toBe('Please review the shared note.');
    expect(await call('pa.input.context',{conversation_id:room.body.id,source_message_ids:[incoming.body.id]})).toMatchObject({source_allowed:true,timeline:[expect.objectContaining({id:incoming.body.id})]});
    expect((await call('pa.authorization')).owner_messages).toEqual(expect.arrayContaining([expect.objectContaining({id:incoming.body.id})]));
    expect(await call('pa.incidents.pending')).toEqual({items:[]});
    const excluded=await call('pa.sources',{action:'exclude',conversation_id:peer.body.id,source_message_id:incoming.body.id,expected_revision:1});
    expect(excluded.policy.excluded_conversation_ids).toContain(peer.body.id);
    await call('pa.sources',{action:'include',conversation_id:peer.body.id,source_message_id:incoming.body.id,expected_revision:excluded.policy.revision});
    const observations=await call('pa.observations.read',{limit:10});
    expect(observations.items.length).toBeGreaterThan(0);
    const event_ids=observations.items.map(item=>item.event_id);
    expect(await call('pa.observations.ack',{stage:'received',event_ids})).toMatchObject({stage:'received',acknowledged:event_ids});
    expect(await call('task.execution.snapshot')).toEqual({items:[]});
    expect(await call('task.context.sync',{after:0})).toMatchObject({items:[],next:0});
    expect((await call('conversation.query',{action:'info',target:room.body.id})).target).toBe(room.body.id);
    expect((await call('conversation.query',{action:'read',target:room.body.id})).messages[0].message_id).toBe(incoming.body.id);
    const task=(action:string,args:Record<string,unknown>)=>call('task_graph.command',{action,args});
    expect(await task('list',{})).toMatchObject({items:[],total:0});
    const graph=await task('create',{conversation_id:room.body.id,title:'Wire task',request_key:'create'});
    expect(await task('get',{graph_id:graph.graph_id,view:'all'})).toMatchObject({graph_id:graph.graph_id,revision:1});
    expect((await task('nodes',{refs:graph.graph_id+':'+graph.root_node_id})).items).toHaveLength(1);
    expect(await task('focus',{})).toMatchObject({active:expect.any(Array)});
    expect(await task('activity',{conversation_id:room.body.id})).toMatchObject({items:expect.any(Array)});
    const update=await task('apply',{graph_id:graph.graph_id,base_revision:graph.revision,request_key:'update',change_note:'Rename the test task',operations:[{op:'update_task',node_id:graph.root_node_id,patch:{title:'Edited task'}}]});
    expect(update.changed_ids).toContain(graph.root_node_id);
    expect(await task('delete',{graph_id:graph.graph_id,base_revision:update.revision,request_key:'delete'})).toMatchObject({deleted:true});
    const human=await center.http('POST','/im/v1/task-graphs',{title:'Owner task',mode:'dag',conversation_id:room.body.id,request_key:'human-task'},center.tokens.alice);
    expect(human.status).toBe(200);
    const deletion={graph_id:human.body.graph_id,base_revision:human.body.revision,request_key:'delete-human'};
    expect((await relay.request('task_graph.command',{...args,action:'delete',args:deletion})).payload.ok).toBe(false);
    const source=await center.http('POST','/im/v1/conversations/'+room.body.id+'/messages',{sender_user_id:'alice',content:'Delete Owner task.'},center.tokens.alice);
    const deleteCard=await call('pa.action.prepare',{request_key:'wire-delete',task:{action:'delete',arguments:deletion,source_message_id:source.body.id}});
    expect(deleteCard.state).toBe('pending_approval');
    expect(await task('get',{graph_id:human.body.graph_id,view:'all'})).toMatchObject({revision:human.body.revision});
    const approval=await center.http('POST','/im/v1/pa/operations/'+deleteCard.operation_ref+'/decision',{decision:'confirm',revision:1},center.tokens.alice);
    expect(approval.body).toMatchObject({status:'completed'});
    const deleted=await call('pa.operation',{action:'status',operation_ref:deleteCard.operation_ref});
    expect(deleted.result).toMatchObject({deleted:true});
    expect((await task('list',{})).total).toBe(0);
    const prepared=await call('pa.action.prepare',{request_key:'wire-prepare',conversation_id:peer.body.id,content:'Reviewed note',representation:'owner'});
    expect(prepared.proposal_ref).toEqual(expect.any(String));
    expect(()=>checkGatewayReply('pa.action.prepare',{type:'pa.action.prepare.result',payload:{ok:true,result:{...prepared,evidence_digest:42}}},{})).toThrow('Invalid IM receipt');
    const review=await call('pa.action.review-result',{proposal_ref:prepared.proposal_ref,payload_digest:prepared.payload_digest,evidence_digest:prepared.evidence_digest,verdict:{decision:'allow'}});
    expect(review).toMatchObject({state:'allowed',verdict_ref:expect.any(String)});
    const committed=await call('pa.action.commit',{proposal_ref:prepared.proposal_ref,verdict_ref:review.verdict_ref});
    expect(committed).toMatchObject({state:'confirmed',conversation_id:peer.body.id,message_id:expect.any(String)});
    expect(await call('pa.action.status',{request_key:'wire-prepare',conversation_id:peer.body.id})).toMatchObject({found:true,message_id:committed.message_id});

    const fromPeer=await center.http('POST','/im/v1/conversations/'+peer.body.id+'/messages',{sender_user_id:'bob',content:'A peer request'},center.tokens.bob);
    const incident=await call('pa.incident.report',{source_message_id:fromPeer.body.id,category:'suspected_probing',reason:'Test of the incident workflow'});
    const denied=await relay.request('pa.incident.read',{...args,incident_ref:'missing',conversation_id:room.body.id});
    expect(denied.payload).toMatchObject({ok:false,error:{code:'invalid_security_notice'}});
    const pending=await call('pa.incidents.pending');
    expect(pending.items).toEqual(expect.arrayContaining([expect.objectContaining({incident_ref:incident.id})]));
    expect(await call('pa.incident.read',{incident_ref:incident.id,conversation_id:room.body.id})).toMatchObject({source_message_id:fromPeer.body.id});
    const privateNotice=await relay.request('agent.message',{node_id:gateway.node,from_session_id:'global|tool_call:incident-test',to:'conversation:'+room.body.id,text:'Confirmed private notice'});
    expect(await call('pa.incident.receipt',{incident_ref:incident.id,message_id:privateNotice.payload.message_id})).toMatchObject({owner_notice_message_id:privateNotice.payload.message_id});
  } finally {await relay.stop();}
},60000);
