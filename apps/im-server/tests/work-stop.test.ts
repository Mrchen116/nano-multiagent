import Fastify from 'fastify';
import {expect,it,vi} from 'vitest';
import {workHttp} from '@nano/product-contracts/im-work-http';
import {connectFixtureGateway,fixture} from './control-fixture.js';
import {Gateway} from '../src/gateway.js';
import {Messaging} from '../src/messaging.js';
import {registerWorkRoutes} from '../src/work.js';

it('binds a Work stop to one owner, retry and node, pauses all writable responsibilities once and recovers a lost reply',async()=>{
  const {ctx,db}=fixture();
  ctx.messaging=new Messaging(ctx);
  const gateway=ctx.gateway=new Gateway(ctx);
  const connection=connectFixtureGateway({ctx,db});
  db.prepare("UPDATE agent_profiles SET work_mode='global' WHERE agent_id='a'").run();
  db.prepare("INSERT INTO conversations(id,title,created_at) VALUES('other','Other chat',datetime('now'))").run();
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) SELECT 'other',user_id FROM conversation_participants WHERE conversation_id='chat'").run();
  const human={kind:'user' as const,id:'u1'};
  for(const conversation_id of ['chat','other']) {
    const graph=gateway.tasks.execute(human,'create',{title:conversation_id,mode:'dag',conversation_id,request_key:conversation_id,assignee:{type:'agent',id:'a'},status:'doing'});
    if(conversation_id==='other')gateway.tasks.execute(human,'apply',{graph_id:graph.graph_id,base_revision:1,request_key:'wait',change_note:'Waiting',
      operations:[{op:'update_task',node_id:'n1',patch:{status:'waiting',wait:{reason:'Needs feedback',asked_user_id:'u1'}}}]});
  }
  const app=Fastify();registerWorkRoutes(app,ctx);
  const target={session_id:'s',turn_id:'1',native_turn:1,segment_id:'6',node_epoch:1};
  const send=(operation_id:string,input=target,user='u1')=>app.inject({method:'POST',url:'/im/v1/agents/a/work/stop',
    headers:{'x-user':user},payload:workHttp.stop.bodySchema.parse({operation_id,target:input})});
  const pause=(operation_id:string,input=target,claimed=true)=>gateway.handle(connection,'task.execution.pause',{
    node_id:'n',agent_id:'a',lifecycle_revision:1,request_id:'pause',work_stop:{operation_id,target:input,claimed},
  });
  const work=gateway.work;
  const event=(seq:number,type:string,payload:object)=>({seq,type,payload,event_id:'e'+seq,root_agent_id:'a',session_id:'s',...(seq>1?{turn_id:'1'}:{})});
  work.append('n',{journal_id:'j',from_seq:1,events:[
    event(1,'session_registered',{scope:'global_main'}),event(2,'turn_start',{origin:'inbox'}),
  ]});
  work.reportProgress(connection,{journal:'j',produced:2,pending:false},2);
  const report=(revision:number,phase:string)=>gateway.handle(connection,'node.work.progress',{node_id:'n',agent_id:'a',request_id:'progress'+revision,
    progress:{revision,phase,session_id:'s',turn_id:'1',native_turn:1,since_ms:Date.now(),
      ...(phase==='retrying'?{retry:{segment_id:'6',retry_count:0,last_retry_ms:null,started_ms:null,reason:'connection'}}:{})}});
  await report(1,'retrying');
  expect(work.stopTarget('a')).toEqual(target);
  const commands:unknown[]=[];
  const rpc=vi.spyOn(gateway,'request').mockImplementation(async(_node,type,input)=>{
    if(type!=='agent.work.stop')throw new Error('unexpected command');
    commands.push(input);
    if(commands.length===1)throw new Error('lost reply');
    return {status:'stopped',paused:2};
  });
  try {
    expect((await send('denied',target,'u2')).statusCode).toBe(404);
    expect((await send('recovered',{...target,segment_id:'old'})).json()).toEqual({status:'stale'});
    expect((await send('epoch',{...target,node_epoch:2})).json()).toEqual({status:'stale'});
    expect((await pause('unconfirmed')).payload.ok).toBe(false);
    expect((await send('recovered')).statusCode).toBe(409);
    expect((await pause('recovered',{...target,segment_id:'old'})).payload.ok).toBe(false);
    expect(commands).toHaveLength(0);
    expect((await send('confirmed')).json()).toEqual({status:'pending'});
    await report(2,'generating');
    expect(work.stopTarget('a')).toBeUndefined();
    expect((await pause('confirmed',{...target,turn_id:'2'})).payload.ok).toBe(false);
    expect((await pause('confirmed',target,false)).payload.ok).toBe(false);
    expect(db.prepare('SELECT COUNT(*) AS n FROM task_execution_stops').get()!.n).toBe(0);
    expect((await pause('confirmed')).payload).toMatchObject({ok:true,result:{paused:2}});
    expect((await pause('confirmed')).payload).toMatchObject({ok:true,result:{paused:2}});
    expect((await send('confirmed')).json()).toEqual({status:'stopped',paused:2});
    expect((await send('confirmed')).json()).toEqual({status:'stopped',paused:2});
    expect((await send('confirmed',{...target,turn_id:'2'})).statusCode).toBe(409);
    expect(commands).toMatchObject([{check_only:false,target},{check_only:true,target}]);
    const controls=ctx.messaging.syncTaskContext('a',0,undefined,32).items
      .map((item:any)=>item.input?.message.system_notice.human_control).filter((item:any)=>item?.source==='agent_work');
    expect(controls).toHaveLength(2);
    for(const control of controls){
      expect(control).toMatchObject({action:'pause',actor:{type:'user',id:'u1'},scope:{agent_id:'a',conversation_id:null}});
      expect(control).not.toHaveProperty('original_user_message_id');
      expect(JSON.stringify(control)).not.toContain('confirmed');
    }
    expect((await send('recoveredsame')).json()).toEqual({status:'stale'});
    work.append('n',{journal_id:'j',from_seq:3,events:[event(3,'turn_end',{completed:true})]});
    expect((await send('ended')).json()).toEqual({status:'ended'});
  }finally{work.disconnect(connection);rpc.mockRestore();await app.close();}
});
