import {expect,it,vi} from 'vitest';
import {personalFixture} from './personal-fixture.js';
import {TaskGraphService} from '../src/task-graphs.js';

function setup(){
  const f=personalFixture();
  f.db.exec(`UPDATE agent_profiles SET tool_allowlist_json='["crewden","task_graph"]' WHERE agent_id='a'`);
  const runtime=vi.fn(async()=>({state:'running' as const}));
  const tasks=f.ctx.gateway.tasks=new TaskGraphService(f.db,f.ctx.messaging,undefined,{runtime,inspect:vi.fn(),changed:vi.fn()});
  const user={kind:'user' as const,id:'u1'},agent={kind:'agent' as const,id:'a',node_id:'n'};
  const graph=tasks.execute(user,'create',{conversation_id:'peer',title:'Private checklist',mode:'dag',request_key:'one'});
  const query=(operation:string,args:object)=>f.service.handle(f.principal,'pa.operation',{...f.args,action:'query',operation,args});
  const exclude=()=>f.service.updatePolicy('o1',{expected_revision:1,excluded_conversation_ids:['peer']});
  return {...f,tasks,user,agent,graph,query,exclude,runtime};
}

it('shows the same task list, detail, activity, focus and selection as the owner and honors exclusions',async()=>{
  const {tasks,user,agent,graph,query,exclude,service,principal,args}=setup();
  const binding=service.authority(principal,args);
  const {graph_id}=graph;
  const inputs={list:{},get:{graph_id,view:'all'},focus:{},nodes:{refs:graph_id+':n1'},activity:{conversation_id:'peer'}};
  for(const [action,params] of Object.entries(inputs)){
    const expected=tasks.execute(user,action,params);
    const read=()=>['list','get'].includes(action)?
      tasks.readPersonal(agent,user.id,action,params,id=>service.sourceAllowed(binding,id)):query('task.'+action,params);
    // The PA has its own conversation perspective and cannot independently delete an owner's task.
    const actual=await read();
    const normalize=(value:unknown)=>JSON.parse(JSON.stringify(value,(k,v)=>k==='can_delete'?undefined:v==='u1 ↔ u2'?'u2':v));
    expect(normalize(actual),action).toEqual(normalize(expected));
    if(action==='list'){
      expect(expected.items[0].can_delete).toBe(true);
      expect(actual.items[0].can_delete).toBe(false);
    }
  }
  exclude();
  for(const action of ['focus','nodes'] as const)expect(JSON.stringify(await query('task.'+action,inputs[action]))).not.toContain(graph_id);
  await expect(query('task.activity',inputs.activity)).rejects.toBeDefined();
});

it('checks the real task assignee and source again on return from the node',async()=>{
  const {tasks,query,user,runtime,service,graph:excluded}=setup();
  const graph=tasks.execute(user,'create',{conversation_id:'chat',title:'Proof',mode:'dag',request_key:'proof',assignee:{type:'agent',id:'a'}});
  const args={graph_id:graph.graph_id,node_id:'n1'};
  const result=await tasks.runtimeState(user,args);
  expect(result).toEqual({state:'running'});
  expect(await query('task.runtime',args)).toEqual(result);
  await expect(query('task.runtime',{...args,agent_id:'a'})).rejects.toBeDefined();
  runtime.mockImplementationOnce(async()=>{tasks.execute(user,'apply',{graph_id:graph.graph_id,base_revision:1,
    request_key:'change',change_note:'changed',operations:[{op:'update_task',node_id:'n1',patch:{title:'Changed'}}]});return {state:'running'};});
  await expect(query('task.runtime',args)).rejects.toBeDefined();
  service.updatePolicy('o1',{expected_revision:1,excluded_conversation_ids:['peer']});
  await expect(query('task.runtime',{graph_id:excluded.graph_id,node_id:'n1'})).rejects.toBeDefined();
});

it('filters cross-chat wait references without changing the original task or leaking through another view',async()=>{
  const {tasks,ctx,user,agent,query,exclude,service,principal,args}=setup();
  const privateRef=ctx.messaging.insertMessage('peer','u1','user','Private source').id;
  const visible=ctx.messaging.insertMessage('chat','u1','user','Public source').id;
  const {graph_id}=tasks.execute(user,'create',{conversation_id:'chat',title:'Waiting',mode:'dag',request_key:'wait',
    status:'waiting',assignee:{type:'agent',id:'a'},wait:{asked_user_id:'u1',reason:'Feedback',source_message_ids:[privateRef,visible]}});
  const binding=service.authority(principal,args);
  exclude();
  const allowed=(id:string)=>service.sourceAllowed(binding,id);
  for(const view of [tasks.readPersonal(agent,user.id,'get',{graph_id},allowed),tasks.readPersonal(agent,user.id,'list',{},allowed),
    await query('task.activity',{conversation_id:'chat'}),await query('task.focus',{scope:'all'}),await query('task.nodes',{refs:graph_id+':n1'})]){
    expect(JSON.stringify(view)).toContain(visible);
    expect(JSON.stringify(view)).not.toContain(privateRef);
  }
  expect(tasks.execute(user,'get',{graph_id,view:'all'}).nodes[0].wait.source_message_ids).toEqual([privateRef,visible]);
});
