import {registerNoopTaskContext} from './helpers/noop-task-context.js';
import {expect,it} from 'vitest';
import { nativeRuntimeHome } from './helpers/native-runtime-home.js';
import {RuntimeClient} from '../lib/client.js';

it('does not wake idle sessions on assignment or reconnect, and keeps native Schedule independent',async()=>{
  const { home, startClient, removeHome, installTestPlugin } = await nativeRuntimeHome('nano-task-limit-');
  let client:RuntimeClient|undefined;
  try {
    await installTestPlugin('task-limit-probe', 'probe.mjs', `
export const name='task-limit-probe';export const inject=['llm','agents','tools'];
export function apply(ctx){
 const runs=new Map();
 ctx.on('agent/pre-step',({agent,turn},next)=>{
  if(runs.get(agent.id)?.turn!==turn)runs.set(agent.id,{turn,steps:0});
  return next();
 });
 ctx.tools.register({name:'fixture_step',description:'One work step',parameters:{type:'object',properties:{}},output:{schema:{type:'string'},render:()=>[{type:'text',text:'ok'}]},execute:async()=>'ok'});
 ctx.on('tools/pre-execute',(exec,next)=>exec.name==='fixture_step'?{kind:'allow'}:next(),{prepend:true});
 ctx.on('llm/stream',async function*(){
  const agent=ctx.agents.currentInitiator(),run=runs.get(agent.id);const more=++run.steps<2;
  yield{type:'block-end',index:0,block:more?{type:'tool-call',id:'step-'+run.turn+'-'+run.steps,name:'fixture_step',arguments:'{}'}:{type:'text',text:'NO_REPLY'}};
  yield{type:'finish',reason:{kind:more?'tool-calls':'stop'}};
 });
}`);
    client=startClient();registerNoopTaskContext(client);
    const totals=new Map<string,{automatic:number;schedule:number;turns:number;steps:number}>();
    const count=(id:string)=>{let value=totals.get(id);if(!value){value={automatic:0,schedule:0,turns:0,steps:0};totals.set(id,value);}return value;};
    client.rpc.onNotification((method,payload)=>{
      if(method!=='session.event')return;
      const {sessionId,event}=payload as {sessionId:string;event:{type:string;data:{source?:{kind?:string;channel?:string}}}};
      const value=count(sessionId);
      if(event.type==='user/message'&&event.data.source?.channel==='task-execution')value.automatic++;
      if(event.type==='user/message'&&event.data.source?.kind==='schedule')value.schedule++;
      if(event.type==='turn/end')value.turns++;
      if(event.type==='step/start')value.steps++;
    });
    const reads:string[]=[];
    client.rpc.handle('product.task_execution.snapshot',identity=>{
      reads.push((identity as {sessionId:string}).sessionId);
      return {kind:'quiescent',tasks:[{
        graph_id:'g',node_id:'n',title:'Ongoing goal',status:'doing',revision:1,
        updated_at:'2026-10-25T08:00:00Z',conversation:{id:'c'},relative_url:'/tasks/g',
      }]};
    });
    await client.rpc.request('initialize',{protocol:1,agents:['a','b'].map(agentId=>({agentId,knowledge:{memoryMode:'legacy'},revision:'1',provider:'deepseek-official',model:'deepseek-flash',features:{cron_scheduling:true}})),bindings:[]});
    const ensure=(sessionId:string,agentId:string)=>client!.rpc.request('session.ensure',{sessionId,agentId,ownerId:'o',revision:'1',cwd:home});
    const idle=async(sessionId:string)=>(await client!.rpc.request('session.observe',{sessionId}) as {status:string}).status==='idle';

    await ensure('s','a');
    await ensure('same-agent','a');
    await ensure('other-agent','b');
    await client.rpc.request('task.execution.changed',{agentId:'a'});
    await client.rpc.request('task.execution.changed',{agentId:'a'});
    await client.rpc.request('task.execution.changed',{agentId:'b'});
    await client.rpc.request('session.submit',{sessionId:'s',inputId:'notice',mode:'followup',content:[{type:'text',text:'Task changed'}],source:{kind:'system',actorId:'a',channel:'task-notice',messageId:'notice'}});
    await expect.poll(async()=>count('s').turns===1&&await idle('s')).toBe(true);
    expect(reads).toEqual(['s']);
    expect(count('s')).toMatchObject({automatic:0,steps:2});
    expect(count('same-agent').turns).toBe(0);
    expect(count('other-agent').turns).toBe(0);

    // A due native Schedule wakes the Agent independently without fabricating extra automatic turns.
    const fireAt = new Date(Date.now() + 1500).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    await client.rpc.request('schedule.command',{agentId:'a',sessionId:'s',action:'create',args:{title:'Independent check',prompt:'Read the current Task.',rrule:`DTSTART:${fireAt}\nRRULE:FREQ=DAILY;COUNT=1`}});
    await expect.poll(async()=>count('s').schedule===1&&await idle('s'),{timeout:5000}).toBe(true);
    expect(count('s')).toMatchObject({automatic:0,turns:2,steps:4});
  } finally { await removeHome(client, 'shutdown'); }
},30_000);
