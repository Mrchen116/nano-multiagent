import {expect,it,vi} from 'vitest';
import {connectFixtureGateway,fixture} from './control-fixture.js';
import {Gateway} from '../src/gateway.js';
import {Messaging} from '../src/messaging.js';

it('gates live progress by registration, main watermarks, message, owner and latest revision',async()=>{
  const {ctx,db}=fixture();
  ctx.messaging=new Messaging(ctx);
  const gateway=ctx.gateway=new Gateway(ctx);
  const c=connectFixtureGateway({ctx,db});
  const work=gateway.work;
  db.prepare("UPDATE agent_profiles SET work_mode='global' WHERE agent_id='a'").run();
  db.prepare("INSERT INTO agent_work_sessions VALUES('s','a','n','global_main',NULL,'{}')").run();
  db.prepare("INSERT INTO agent_work_turns VALUES('s','25',1,?)").run(JSON.stringify({status:'running'}));
  db.prepare("UPDATE conversations SET type='direct' WHERE id='chat'").run();
  db.prepare("INSERT INTO messages(id,conversation_id,sender_user_id,content,delivery_status,created_at) VALUES('mine','chat','u2','test','sent',datetime('now'))").run();
  db.prepare("INSERT INTO direct_message_turns VALUES('mine','s','25',0)").run();
  const notices=vi.spyOn(gateway,'broadcast');
  const sync=(pending:boolean)=>work.reportProgress(c,{journal:'j',produced:0,pending},0);
  vi.useFakeTimers();
  const report=(revision:number,count?:number)=>gateway.handle(c,'node.work.progress',{
    node_id:'n',agent_id:'a',request_id:'p'+revision,progress:{revision,session_id:'s',turn_id:'25',native_turn:26,
      phase:count===undefined?'waiting':'retrying',since_ms:Date.now(),
      ...(count===undefined?{}:{retry:{segment_id:'9',last_retry_ms:null,retry_count:count,started_ms:null,reason:'timeout'}})}});
  const read=()=>work.activity('a','n','',12,true).progress;
  const dm=(user='u1',turn='25')=>work.agentWait('a','s',turn,user);
  try {
    await report(1);
    expect(read()).toBeUndefined();
    sync(false);
    expect(read()?.phase).toBe('waiting');
    vi.advanceTimersByTime(55_000);
    await report(2);
    vi.advanceTimersByTime(59_999);
    expect(dm()).toBeUndefined();
    expect(notices).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(notices).toHaveBeenCalledWith(['u2'],{op:'event',event_type:'message.receipts_changed',conversation_id:'chat',data:{conversation_id:'chat'}});
    expect(dm()).toMatchObject({kind:'quiet',session_id:'s',turn_id:'25'});
    expect(dm('u1','24')).toBeUndefined();
    await report(3);
    expect(dm()).toBeUndefined();
    expect(notices).toHaveBeenCalledTimes(2);
    await report(4,0);
    await report(5,100000);
    await report(4,0);
    expect(notices).toHaveBeenCalledTimes(3);
    expect(dm('u2')).toMatchObject({session_id:'s',turn_id:'25'});
    db.prepare("UPDATE agent_profiles SET collaboration_scope='project' WHERE agent_id='a'").run();
    expect(dm('u2')).toEqual({kind:'retrying',since_ms:expect.any(Number),server_ms:expect.any(Number),reason:'timeout'});
    expect(read()?.retry?.retry_count).toBe(100000);
    expect(read()?.stop_target).toEqual({session_id:'s',turn_id:'25',native_turn:26,segment_id:'9',node_epoch:1});
    expect(work.activity('a','n','',12).progress?.stop_target).toBeUndefined();
    sync(true);
    expect(work.stopTarget('a')).toBeUndefined();
    sync(false);
    expect(read()?.retry?.retry_count).toBe(100000);
    gateway.nodes.delete('n');
    work.disconnect(c);
    expect(dm()).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  } finally {vi.useRealTimers();}
});
