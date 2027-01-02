import {expect,it,vi} from 'vitest';
import {connectFixtureGateway} from './control-fixture.js';
import {personalFixture} from './personal-fixture.js';
import {PaOperations} from '../src/pa-operations.js';
import {Gateway} from '../src/gateway.js';
import {one} from '../src/context.js';
import {planWorkOperation,queryWorkInterrupt,queryWorkTurns} from '../src/pa-work-operations.js';

function setup() {
  const f=personalFixture(), {ctx,db}=f;
  ctx.gateway=new Gateway(ctx);
  connectFixtureGateway(f).workInterruptTurn=true;
  db.exec(`UPDATE agent_profiles SET tool_allowlist_json='["crewden"]' WHERE agent_id='a';
    INSERT INTO agent_profiles(agent_id,owner_id,node_id,display_name,work_mode,created_at,updated_at)
      VALUES('dev','o1','n','Development','global',datetime('now'),datetime('now')),
        ('b','o1','n','Design','global',datetime('now'),datetime('now'));`);
  const targets=['b','dev'].map(agent_id=>({agent_id,session_id:'s'+agent_id,turn_id:'1'}));
  const events=targets.flatMap(({agent_id,session_id},i)=>[
    {seq:i*2+1,type:'session_registered',payload:{scope:'global_main'},event_id:agent_id+'1',root_agent_id:agent_id,session_id},
    {seq:i*2+2,type:'turn_start',payload:{origin:'inbox'},event_id:agent_id+'2',root_agent_id:agent_id,session_id,turn_id:'1'},
  ]);
  ctx.gateway.work.append('n',{journal_id:'journal',from_seq:1,events});
  const owner=ctx.identity.user('u1')!;
  const allowed=()=>true;
  const plan=(args:object[],op='op')=>planWorkOperation(ctx,owner,'work.interrupt_turn',{targets:args},allowed,op);
  return {...f,targets,owner,allowed,plan};
}

it('binds owned turns to the node and checks a lost response without interrupting a second time',async()=>{
  const {ctx,db,owner,plan,targets,allowed}=setup();
  ctx.gateway.nodes.get('n')!.workInterruptTurn=false;
  expect(await plan([targets[0]!]).executeAsync!(()=>owner)).toMatchObject({targets:[{status:'unavailable'}]});
  ctx.gateway.nodes.get('n')!.workInterruptTurn=true;
  expect(queryWorkTurns(ctx,owner,{},allowed).targets).toMatchObject(targets);
  expect(queryWorkTurns(ctx,ctx.identity.user('u2')!,{},allowed).targets).toEqual([]);
  expect(()=>plan([{}])).toThrow();
  expect(()=>plan([targets[0]!,targets[0]!])).toThrow();
  expect(()=>planWorkOperation(ctx,ctx.identity.user('u2')!,'work.interrupt_turn',{targets},allowed,'forged')).toThrow();
  const calls:unknown[]=[];
  vi.spyOn(ctx.gateway,'request').mockImplementation(async(_node,method,input)=>{
    calls.push([method,input]);
    if(calls.length===1)throw Error('offline');
    return {status:'interrupted'};
  });
  const oneTurn=plan([targets[0]!]);
  expect(oneTurn.requiresConfirmation).toBe(false);
  expect(await oneTurn.executeAsync!(()=>owner)).toMatchObject({status:'unknown'});
  expect(await queryWorkInterrupt(ctx,owner,'op',allowed)).toMatchObject({summary:'Design · 第 1 轮已中断',targets:[{status:'interrupted'}]});
  await queryWorkInterrupt(ctx,owner,'op',allowed);
  expect(calls).toMatchObject([
    ['agent.work.interrupt_turn',{...targets[0],node_epoch:1,lifecycle_revision:1,check_only:false}],
    ['agent.work.interrupt_turn',{...targets[0],check_only:true}],
  ]);
  expect(one(db,'SELECT count(*) n FROM task_execution_stops')?.n).toBe(0);
});

it('freezes a batch before authorization, stops only unchanged targets and refuses excluded sources',async()=>{
  const {ctx,db,owner,targets,plan}=setup();
  const calls:unknown[]=[];
  vi.spyOn(ctx.gateway,'request').mockImplementation(async(_node,_method,input)=>{
    calls.push(input);
    db.exec(`UPDATE agent_work_turns SET payload=json_set(payload,'$.status','completed') WHERE session_id='sdev'`);
    return {status:'interrupted'};
  });
  const batch=plan(targets);
  expect(batch.requiresConfirmation).toBe(true);
  expect(calls).toHaveLength(0);
  expect(await batch.executeAsync!(()=>owner)).toMatchObject({targets:[{status:'interrupted'},{status:'ended'}]});
  expect(calls).toHaveLength(1);
  expect(plan(targets).snapshot).not.toEqual(batch.snapshot);
  db.exec(`UPDATE agent_work_turns SET payload=json_set(payload,'$.source_refs',json('[{"conversation_id":"chat"}]')) WHERE session_id='sb'`);
  expect(queryWorkTurns(ctx,owner,{},id=>id!=='chat').targets).toEqual([]);
  expect(()=>planWorkOperation(ctx,owner,'work.interrupt_turn',{targets:[targets[0]]},id=>id!=='chat','excluded')).toThrow();
});

it('rejects a concurrent split under another key and keeps both groups unchanged after one batch decision',async()=>{
  const {ctx,db,principal,args,service,owner,targets}=setup();
  const actor={kind:'user' as const,id:owner.id};
  const groupIds=['发布','灰度'].map(title=>ctx.messaging.createConversation(owner,{
    title,type:'group',visibility:'private',participants:[{type:'agent',id:'b'}],
  }).id);
  for (const [i,conversation_id] of groupIds.entries()) {
    const graph=ctx.gateway.tasks.execute(actor,'create',{conversation_id,mode:'dag',title:'release',request_key:conversation_id,
      assignee:{type:'agent',id:'b'},status:'doing'});
    if (i) ctx.gateway.tasks.execute(actor,'apply',{graph_id:graph.graph_id,base_revision:1,request_key:'wait',change_note:'Waiting',
      operations:[{op:'update_task',node_id:'n1',patch:{status:'waiting',wait:{reason:'Needs feedback',asked_user_id:owner.id}}}]});
  }
  const groups=()=>db.prepare('SELECT graph_id,revision,document_json FROM task_graphs ORDER BY graph_id').all();
  const before=groups();
  const call=vi.spyOn(ctx.gateway,'request').mockResolvedValue({status:'interrupted'});
  const source=ctx.messaging.insertMessage('chat',owner.id,'user','只中断两位助手当前的工作，别动其他任务');
  const request=(request_key:string,selection:typeof targets)=>service.handle(principal,'pa.operation',{
    ...args,action:'request',operation:'work.interrupt_turn',source_message_id:source.id,request_key,args:{targets:selection},
  });
  const [batch,split]=await Promise.allSettled([request('batch',targets),request('split',targets.slice(0,1))]);
  expect(split.status).toBe('rejected');
  expect(call).not.toHaveBeenCalled();
  if(batch.status==='rejected') throw batch.reason;
  expect(batch.value.status).toBe('pending');
  const ops=new PaOperations(service);
  const updated=await ops.decide(owner,batch.value.operation_ref,{revision:1,decision:'confirm'});
  expect(updated.status).toBe('completed');
  expect(updated.summary).toBe('Design · 第 1 轮已中断，Development · 第 1 轮已中断');
  expect(call.mock.calls.map(([,cmd])=>cmd)).toEqual(['agent.work.interrupt_turn','agent.work.interrupt_turn']);
  expect(groups()).toEqual(before);
  expect(one(db,'SELECT count(*) n FROM task_execution_stops')?.n).toBe(0);
  expect((await request('replay',targets)).status).toBe('completed');
  expect(call).toHaveBeenCalledTimes(2);
});

it('shows the owned Work history through the same source boundary without exposing raw prompts',async()=>{
  const f=setup();
  const query=()=>f.service.handle(f.principal,'pa.operation',{...f.args,action:'query',operation:'work.history',args:{agent_id:'dev'}});
  expect(await query()).toMatchObject({turns:[{session_id:'sdev',turn_id:'1'}]});
  f.db.prepare("UPDATE agent_work_turns SET payload=json_set(payload,'$.source_refs',json('[{\"conversation_id\":\"peer\"}]')) WHERE session_id='sdev'").run();
  f.db.prepare("UPDATE pa_policies SET excluded_json='[\"peer\"]'").run();
  expect(await query()).toMatchObject({turns:[]});
});

it('does not grant access to another private source merely through ownership of a working agent',async()=>{
  const f=setup();
  f.db.prepare("UPDATE agent_work_turns SET payload=json_set(payload,'$.source_refs',json(?)) WHERE session_id='sdev'")
    .run(JSON.stringify([{conversation_id:'peer'}]));
  f.db.prepare("DELETE FROM conversation_participants WHERE conversation_id='peer' AND user_id='u1'").run();
  const request=(operation:string,args:object)=>f.service.handle(f.principal,'pa.operation',{...f.args,action:'query',operation,args});
  expect(await request('work.history',{agent_id:'dev'})).toMatchObject({turns:[]});
  expect(await request('work.active_turns',{agent_id:'dev'})).toMatchObject({targets:[]});
  const user=f.ctx.messaging.insertMessage('chat','u1','user','Stop Dev',[],'denied','completed');
  await expect(f.service.handle(f.principal,'pa.operation',{...f.args,action:'request',operation:'work.interrupt_turn',
    request_key:'stop',source_message_id:user.id,args:{targets:[f.targets[1]]}})).rejects.toBeDefined();
});

it('binds a broad stop to a normal main turn and only checks its receipt on response loss',async()=>{
  const {ctx,service,principal,args,owner,targets,db}=setup();
  const source=ctx.messaging.insertMessage('chat',owner.id,'user','停止工作并暂缓其他群的任务');
  const request=(agent_id:string,turn_id='1')=>service.handle(principal,'pa.operation',{...args,action:'request',
    operation:'work.stop',source_message_id:source.id,request_key:'stop-'+agent_id,args:{agent_id,session_id:'s'+agent_id,turn_id}});
  const call=vi.spyOn(ctx.gateway,'request').mockRejectedValueOnce(new Error('disconnected')).mockResolvedValue({status:'stopped',paused:2});
  const confirm=(id:string)=>new PaOperations(service).decide(owner,id,{revision:1,decision:'confirm'});
  await expect(request('dev','old')).rejects.toThrow('work_turn_not_found');
  db.exec("UPDATE agent_work_turns SET payload=json_set(payload,'$.status','completed') WHERE session_id='sdev'");
  await expect(request('dev')).rejects.toThrow('work_target_changed');
  db.exec("UPDATE agent_work_turns SET payload=json_set(payload,'$.status','running') WHERE session_id='sdev'");
  const old=await request('dev');
  expect(old.summary).toContain('第 1 轮');
  expect(old.status).toBe('pending');
  db.exec("UPDATE agent_work_turns SET payload=json_set(payload,'$.status','completed') WHERE session_id='sdev'");
  expect((await confirm(old.operation_ref)).status).toBe('stale');
  const {operation_ref}=await request('b');
  expect(call).not.toHaveBeenCalled();
  expect((await confirm(operation_ref)).status).toBe('unknown');
  const receipt=()=>service.handle(principal,'pa.operation',{...args,action:'status',operation_ref});
  expect(await receipt()).toMatchObject({status:'completed',impact:expect.stringContaining('2')});
  expect((await receipt()).status).toBe('completed');
  expect(call.mock.calls).toMatchObject([false,true].map(check_only=>['n','agent.work.cancel',
    {...targets[0],check_only,operation_id:operation_ref}]));
});

it('reports the original turn ended when an interrupt has no final receipt, without claiming it caused the end',async()=>{
  const {ctx,owner,plan,targets,allowed}=setup();
  const calls:unknown[]=[];
  vi.spyOn(ctx.gateway,'request').mockImplementation(async(_node,_method,input)=>{
    calls.push(input);
    return {status:'pending'};
  });
  expect(await plan([targets[0]!]).executeAsync!(()=>owner)).toMatchObject({status:'unknown'});
  ctx.gateway.work.append('n',{journal_id:'journal',from_seq:5,events:[
    {seq:5,type:'turn_end',payload:{status:'completed'},event_id:'b3',root_agent_id:'b',session_id:'sb',turn_id:'1'},
    {seq:6,type:'turn_start',payload:{origin:'inbox'},event_id:'b4',root_agent_id:'b',session_id:'sb',turn_id:'2'},
  ]});
  expect(await queryWorkInterrupt(ctx,owner,'op',allowed)).toMatchObject({targets:[{turn_id:'1',status:'ended'}]});
  expect(calls).toMatchObject([{turn_id:'1',check_only:false},{turn_id:'1',check_only:true}]);
});
