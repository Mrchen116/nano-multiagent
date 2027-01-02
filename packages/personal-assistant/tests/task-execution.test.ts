import {expect,it} from 'vitest';
import type {AgentConfiguration,RelayInput,TaskResponsibility} from '@nano/product-contracts';
import {TaskExecution} from '../src/task-execution.js';
import {NodeStore} from '../src/store.js';

it('never opens a session for active tasks, keeps unscheduled waiting quiet, and recovers an unconfirmed stop',async()=>{
  const store=new NodeStore(':memory:','owner');
  const agent:AgentConfiguration={agentId:'a',mode:'single_thread',workspace:'/tmp',revision:'1',provider:'p',model:'m',features:{task_graph:false,cron_scheduling:true}};
  const task:TaskResponsibility={
    graph_id:'g',node_id:'n1',title:'Wait for decision',status:'waiting',revision:2,updated_at:'2026-10-23T14:00:00Z',
    conversation:{id:'chat'},relative_url:'/tasks/g',
    wait:{reason:'Confirm timeline?',asked_user_id:'owner'},
  };
  let online=true,paused=false,noticeOnline=false;const notices:Record<string,unknown>[]=[];const runtimeBlocks:boolean[]=[];
  const options={nodeId:'node',ownerId:'owner',store,agents:[agent],drain:async()=>{},context:async()=>({messages:[{inputId:'original-task-pause',conversationId:'chat',content:[{type:'text' as const,text:'Original Task update with application-attested human pause'}]}],revoked:[]}),runtime:{onNotification:()=>()=>{},request:async(method:string,value:unknown)=>{
    const args=value as Record<string,unknown>;
    if(method==='task.execution.block')runtimeBlocks.push(Boolean(args.blocked));
    if(method==='task.context.passive'){notices.push(args);if(!noticeOnline)throw new Error('notice unavailable');return {accepted:true,durable:true};}
    if(method==='session.cancel')return {wasRunning:true};
    return {};
  }},relay:{request:async(type:string)=>{
    if(type==='task.execution.pause'){if(!online)throw new Error('offline');paused=true;return {type:'result',payload:{ok:true,result:{paused:1}}};}
    return {type:'result',payload:{ok:true,result:{items:paused?[]:[task]}}};
  }}};
  let service=new TaskExecution(options);
  try{
    await service.changed('a');
    expect(store.bindings()).toHaveLength(0);
    agent.features!.task_graph=true;
    await service.changed('a');
    expect(store.bindings()).toHaveLength(0);
    const binding=store.bind({agentId:'a',sessionId:'s',ownerId:'owner',conversationId:'chat',cwd:'/tmp',revision:'1'});
    const identity={sessionId:binding.sessionId,agentId:'a',ownerId:'owner'};

    // Waiting without a schedule stays quiescent without a repair_task_ids loop.
    expect(await service.snapshot(identity)).toMatchObject({kind:'quiescent',tasks:[{status:'waiting',wait:{reason:'Confirm timeline?',asked_user_id:'owner'}}]});

    // Older persisted wake metadata must never affect the snapshot or cause a replay.
    Object.assign(task, {
      status:'doing',revision:3,updated_at:'2026-10-23T15:00:00Z',wait:undefined,
      doing_wake:{revision:3,at:'2026-10-23T15:00:00Z',actor:{type:'user',id:'owner'},assignee_id:'a'},
    });
    const snapshot=await service.snapshot(identity);
    expect(snapshot).toMatchObject({kind:'quiescent',tasks:[{status:'doing'}]});
    expect(snapshot.tasks[0]).not.toHaveProperty('doing_wake');
    expect(snapshot.tasks[0]).not.toHaveProperty('unwoken_doing');

    const input:RelayInput={agent_id:'a',conversation_id:'chat',relay_task_id:'stop',idempotency_key:'stop',metadata:{},message:{id:'stop',content:'/stop',sender_type:'user',sender_user_id:'owner',attachments:[]}};
    online=false;
    await expect(service.stop(binding,input)).rejects.toThrow('offline');
    expect(await service.snapshot(identity)).toMatchObject({kind:'unavailable',reason:'stop_pending'});
    expect(store.controls().find(i=>i.action==='task-stop')?.text).toBeUndefined();
    service=new TaskExecution(options);online=true;
    await expect(service.recoverStops()).rejects.toThrow('notice unavailable');
    expect(paused).toBe(true);expect(runtimeBlocks.at(-1)).toBe(true);
    expect(store.controls().find(i=>i.action==='task-stop')?.text).toBeUndefined();
    noticeOnline=true;await service.recoverStops();
    expect(notices).toHaveLength(2);expect(notices[0]).toEqual(notices[1]);
    expect(notices[0]).toMatchObject({messages:[{inputId:'original-task-pause',conversationId:'chat'}]});
    expect(JSON.stringify(notices[0])).not.toContain('task-stop-notice');
    expect(runtimeBlocks.at(-1)).toBe(false);expect(paused).toBe(true);
    expect(await service.snapshot(identity)).toMatchObject({kind:'quiescent',tasks:[]});
    expect(await service.stop(binding,input)).toMatchObject({paused:1});
  }finally{store.close();}
});

it('checks only the current Task session, including mirrored external conversations', async () => {
  const store = new NodeStore(':memory:', 'owner');
  const binding = {agentId:'a',sessionId:'old',ownerId:'owner',conversationId:'external:chat',cwd:'/tmp',revision:'1'};
  store.bind(binding); store.aliasConversation('a','shadow','external:chat');
  store.reset(binding,{...binding,sessionId:'current'},'reset');
  const calls: unknown[] = [];
  const service = new TaskExecution({nodeId:'node',ownerId:'owner',store,
    agents:[{agentId:'a',mode:'single_thread',workspace:'/tmp',revision:'1',provider:'p',model:'m'}],
    runtime:{onNotification:()=>()=>{},request:async (_method,args)=>{calls.push(args);return {valid:true};}},
    relay:{request:async()=>({type:'result',payload:{ok:true,result:{items:[]}}})},
    drain:async()=>{},context:async()=>({messages:[],revoked:[]}),
  });
  try {
    expect(await service.inspect({agent_id:'a',conversation_id:'shadow',schedule_id:'schedule'})).toMatchObject({valid:true});
    expect(calls).toEqual([expect.objectContaining({sessionId:'current',scheduleId:'schedule'})]);
    expect(await service.inspect({agent_id:'a',conversation_id:'external:chat',schedule_id:'schedule'})).toMatchObject({valid:false});
    expect(await service.snapshot({agentId:'a',ownerId:'owner',sessionId:'old'})).toMatchObject({reason:'session_superseded'});
    expect(calls).toHaveLength(1);
  } finally {store.close();}
});

it('checks a persisted wait in its retained session or its conversation after engine rotation', async () => {
  const store = new NodeStore(':memory:', 'owner');
  const binding = {agentId:'a',sessionId:'original',ownerId:'owner',conversationId:'chat',cwd:'/tmp',revision:'1'};
  store.bind(binding);
  const service = new TaskExecution({nodeId:'node',ownerId:'owner',store,
    agents:[{agentId:'a',mode:'single_thread',workspace:'/tmp',revision:'1',provider:'p',model:'m'}],
    runtime:{onNotification:()=>()=>{},request:async (_method,args)=>({
      valid:false,checked_at:new Date().toISOString(),owner_agent_id:'a',session_id:args.sessionId,reason_code:'missing',
    })},
    relay:{request:async()=>({type:'result',payload:{ok:true,result:{items:[]}}})},
    drain:async()=>{},context:async()=>({messages:[],revoked:[]}),
  });
  const input = {agent_id:'a',conversation_id:'chat',schedule_id:'scheduled',bound_session_id:'original'};
  try {
    const active = {...binding,sessionId:'active'};
    store.reset(binding,active,'reset');
    expect(await service.inspect(input)).toMatchObject({session_id:'original'});
    store.bind({...binding,conversationId:'other',sessionId:'foreign'});
    expect(await service.inspect({...input,bound_session_id:'foreign'})).toMatchObject({reason_code:'owner_or_session_mismatch'});
    const rotated = store.rotateAgentSessions('a','2');
    const session = store.bindingFor('a','chat')!;
    expect(rotated[0]?.retiredResetSessionIds).toEqual(['original']);
    expect(store.bindingForSession('original')?.conversationId).toBe('history:original');
    expect(await service.inspect({...input,bound_session_id:'active'})).toMatchObject({
      session_id:session.sessionId,rebound_from_session_id:'active',reason_code:'missing',
    });
    expect(await service.inspect(input)).toMatchObject({
      session_id:session.sessionId,rebound_from_session_id:'original',reason_code:'missing',
    });
  } finally {store.close();}
});

it('rejects expired retry targets before fencing, then resumes an attested pause without cancelling twice',async()=>{
  const store=new NodeStore(':memory:','owner');
  const binding=store.bind({agentId:'a',sessionId:'s',ownerId:'owner',conversationId:'global:a',cwd:'/tmp',revision:'1'});
  const target={session_id:'s',turn_id:'1',native_turn:2,segment_id:'2:1:20',node_epoch:3};
  const request={agent_id:'a',owner_id:'owner',operation_id:'stop-1',target,lifecycle_revision:1,check_only:false};
  const calls:string[]=[];
  let match=false,online=false;
  const options={
    nodeId:'node',ownerId:'owner',store,authorityEpoch:()=>3,
    agents:[{agentId:'a',mode:'global' as const,workspace:'/tmp',revision:'1',provider:'p',model:'m'}],
    runtime:{onNotification:()=>()=>{},request:async(method:string,args:Record<string,unknown>)=>{
      calls.push(method);
      if(method==='session.cancelRetry')return {claimed:match};
      if(method==='task.execution.block')expect(args.blocked).toBe(false);
      return {ok:true};
    }},
    relay:{request:async(type:string,payload:Record<string,unknown>)=>{
      calls.push(type);
      expect(payload).toMatchObject({work_stop:{operation_id:'stop-2',target,claimed:true}});
      expect(payload).not.toHaveProperty('control_message_id');
      if(!online)throw new Error('offline');
      return {type:'result',payload:{ok:true,result:{paused:2}}};
    }},
    drain:async()=>{calls.push('drain');},
    context:async()=>({messages:[],revoked:[]}),
  };
  try {
    let service=new TaskExecution(options);
    expect(await service.stopWork({...request,target:{...target,session_id:'another'}})).toEqual({status:'stale'});
    expect(calls).toEqual([]);
    expect(await service.stopWork(request)).toEqual({status:'stale'});
    expect(calls).toEqual(['session.cancelRetry']);
    expect(store.recoveryStopped(binding.sessionId)).toBe(false);
    match=true;
    const current={...request,operation_id:'stop-2'};
    await expect(service.stopWork(current)).rejects.toThrow('offline');
    expect(store.recoveryStopped(binding.sessionId)).toBe(true);
    expect(calls).toEqual(['session.cancelRetry','session.cancelRetry','session.settleRetryStop','drain','task.execution.pause']);
    online=true;
    service=new TaskExecution(options);
    await service.recoverStops();
    expect(store.recoveryStopped(binding.sessionId)).toBe(false);
    expect(await service.stopWork({...current,check_only:true})).toEqual({status:'stopped',paused:2});
    expect(await service.stopWork(current)).toEqual({status:'stopped',paused:2});
    expect(calls.slice(5)).toEqual(['drain','task.execution.pause','task.context.passive','task.execution.block']);
  } finally {store.close();}
});

it('cancelActiveWork scopes its fence by workOperationId, preserves fence until pause succeeds, and recovers without re-cancelling', async () => {
  const store=new NodeStore(':memory:','owner');
  const binding=store.bind({agentId:'a',sessionId:'s1',ownerId:'owner',conversationId:'global:a',cwd:'/tmp',revision:'1'});
  const calls:string[]=[];
  const blocks:Array<{blocked:boolean;workOperationId?:string}>=[];
  let online=false, wasRunning=false, failCancel=false;
  const options={
    nodeId:'n',ownerId:'owner',authorityEpoch:()=>7,store,
    agents:[{agentId:'a',mode:'global' as const,workspace:'/tmp',revision:'1',provider:'p',model:'m'}],
    runtime:{onNotification:()=>()=>{},request:async(method:string,args:Record<string,unknown>)=>{
      calls.push(method);
      if(method==='task.execution.block')blocks.push({blocked:Boolean(args.blocked),workOperationId:args.workOperationId as string|undefined});
      if(method==='session.cancel'){if(failCancel)throw new Error('cancel_failed');return {wasRunning};}
      return {ok:true};
    }},
    relay:{request:async(type:string,payload:Record<string,unknown>)=>{
      calls.push(type);
      expect(payload).toMatchObject({work_stop:{operation_id:'cancel-2',target:{kind:'active_turn',node_epoch:7,session_id:'s1',turn_id:'t1'},claimed:true}});
      if(!online)throw new Error('offline');
      return {type:'result',payload:{ok:true,result:{paused:1}}};
    }},
    drain:async()=>{calls.push('drain');},
    context:async()=>({messages:[],revoked:[]}),
  };
  try {
    let service=new TaskExecution(options);
    // Idle turn releases scoped fence immediately and stores no recovery claim.
    expect(await service.cancelActiveWork({agent_id:'a',owner_id:'owner',lifecycle_revision:1,operation_id:'cancel-idle',node_epoch:7,session_id:'s1',turn_id:'t0'})).toEqual({status:'idle',paused:0});
    expect(blocks).toEqual([{blocked:true,workOperationId:'cancel-idle'},{blocked:false,workOperationId:'cancel-idle'}]);
    expect(store.recoveryStopped(binding.sessionId)).toBe(false);
    // session.cancel throw before saveWorkStop releases scoped fence cleanly.
    blocks.length=0; failCancel=true;
    await expect(service.cancelActiveWork({agent_id:'a',owner_id:'owner',lifecycle_revision:1,operation_id:'cancel-err',node_epoch:7,session_id:'s1'})).rejects.toThrow('cancel_failed');
    expect(blocks).toEqual([{blocked:true,workOperationId:'cancel-err'},{blocked:false,workOperationId:'cancel-err'}]);
    failCancel=false;
    // check_only never dispatches session.cancel for an unknown claim.
    expect(await service.cancelActiveWork({agent_id:'a',owner_id:'owner',lifecycle_revision:1,operation_id:'cancel-unknown',node_epoch:7,session_id:'s1',check_only:true})).toEqual({status:'pending'});
    // Active turn: pause fails offline -> durable claim kept & fence stays raised until recoverStops finishes.
    wasRunning=true;
    calls.length=0; blocks.length=0;
    const req={agent_id:'a',owner_id:'owner',lifecycle_revision:1,operation_id:'cancel-2',node_epoch:7,session_id:'s1',turn_id:'t1'};
    await expect(service.cancelActiveWork(req)).rejects.toThrow('offline');
    expect(store.recoveryStopped(binding.sessionId)).toBe(true);
    expect(blocks).toEqual([{blocked:true,workOperationId:'cancel-2'}]);
    online=true;
    service=new TaskExecution(options);
    await service.recoverStops();
    expect(store.recoveryStopped(binding.sessionId)).toBe(false);
    expect(await service.cancelActiveWork({...req,check_only:true})).toEqual({status:'stopped',paused:1});
    // session.cancel was invoked only once across failure + recovery + check_only replay.
    expect(calls.filter(c=>c==='session.cancel')).toHaveLength(1);
    expect(blocks.at(-1)).toEqual({blocked:false,workOperationId:'cancel-2'});
  } finally {store.close();}
});

it.each(['disconnected','pending'])('claims exactly one owner turn on %s without recovering a broad stop', async (uncertain) => {
  const store=new NodeStore(':memory:','owner');
  store.bind({agentId:'a',sessionId:'s',ownerId:'owner',conversationId:'global:a',cwd:'/tmp',revision:'1'});
  const req={agent_id:'a',owner_id:'owner',session_id:'s',turn_id:'1',node_epoch:3,operation_id:'one',lifecycle_revision:1,check_only:false};
  const calls:string[]=[];
  const options={
    nodeId:'n',ownerId:'owner',authorityEpoch:()=>3,store,
    agents:[{agentId:'a',mode:'global' as const,workspace:'/tmp',revision:'1',provider:'p',model:'m'}],
    runtime:{onNotification:()=>()=>{},request:async(method:string,args:Record<string,unknown>)=>{
      calls.push(method);
      expect(args).toMatchObject({agentId:'a',sessionId:'s',turnId:'1',ownerId:'owner',nodeEpoch:3,lifecycle_revision:1});
      if(args.operationId==='one'){
        if(uncertain==='disconnected') throw new Error('disconnected');
        return {status:'pending'};
      }
      return {status:'interrupted'};
    }},
    relay:{request:async(method:string)=>{throw Error(method);}},
    drain:async()=>{throw Error('unexpected drain');},
    context:async()=>({messages:[],revoked:[]}),
  };
  try {
    let service=new TaskExecution(options);
    for(const invalid of [{owner_id:'other'},{node_epoch:4},{lifecycle_revision:2},{session_id:'old'}])
      expect(await service.interruptTurn({...req,...invalid})).toEqual({status:'stale'});
    expect(await service.interruptTurn({...req,check_only:true})).toEqual({status:'pending'});
    expect(calls).toEqual([]);
    expect(await service.interruptTurn(req)).toEqual({status:'pending'});
    expect(store.command('interrupt-turn:result:one')).toBeUndefined();
    service=new TaskExecution(options);
    await service.recoverStops();
    expect(await service.interruptTurn({...req,check_only:true})).toEqual({status:'pending'});
    expect(await service.interruptTurn(req)).toEqual({status:'pending'});
    expect(store.recoveryStopped('s')).toBe(false);
    expect(await service.interruptTurn({...req,operation_id:'two'})).toEqual({status:'interrupted'});
    expect(await service.interruptTurn({...req,operation_id:'two',check_only:true})).toEqual({status:'interrupted'});
    expect(await service.interruptTurn({...req,operation_id:'two',turn_id:'2'})).toEqual({status:'stale'});
    expect(calls).toEqual(['session.interruptTurn','session.interruptTurn']);
  } finally {store.close();}
});
