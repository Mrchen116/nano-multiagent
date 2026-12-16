import {registerNoopTaskContext} from './helpers/noop-task-context.js';
import {writeFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {stripContextItemId} from 'dsh-agent-context';
import { nativeRuntimeHome } from './helpers/native-runtime-home.js';
import {RuntimeClient} from '../lib/client.js';
import type {TaskExecutionSnapshot} from '@nano/product-contracts';

function notice(client:RuntimeClient,id='assignment',channel='task-notice') {
  return client.rpc.request('session.submit',{sessionId:'s',inputId:id,mode:'followup',
    content:[{type:'text',text:'Check Task g/n1 in the conversation.'}],
    source:{kind:'system',actorId:'a',channel,messageId:id}});
}

it('leaves discovery and cancellation idle until chat arrives, without a parallel task body',async()=>{
  const { home, startClient, removeHome, installTestPlugin } = await nativeRuntimeHome('nano-task-execution-');
  let client:RuntimeClient|undefined;
  let logs='';
  try {
    await installTestPlugin('task-execution-probe', 'probe.mjs', `import {appendFile} from 'node:fs/promises';
export const name='task-execution-probe';export const inject=['llm','agents'];
export function apply(ctx){ctx.on('llm/stream',async function*(o){
 const agent=ctx.agents.currentInitiator();
 await appendFile(process.env.DSH_HOME+'/calls.jsonl',JSON.stringify({session:agent.id,messages:o.messages})+'\\n');
 if(o.messages.some(m=>m.role==='user'&&m.content.some(b=>b.type==='text'&&b.text==='hold'))){await new Promise(resolve=>{if(o.signal.aborted)resolve();else o.signal.addEventListener('abort',resolve,{once:true})});return;}
 yield{type:'block-end',index:0,block:{type:'text',text:'NO_REPLY'}};yield{type:'finish',reason:{kind:'stop'}};
});}`);
    client=startClient({ onLog:text=>{logs+=text;} });registerNoopTaskContext(client);
    let reads=0;
    const calls=async()=>{const text=await readFile(join(home,'calls.jsonl'),'utf8').catch(()=>'');return text.trim()?text.trim().split('\n').map(line=>JSON.parse(line)):[];};
    const task:TaskExecutionSnapshot={kind:'quiescent',tasks:[{graph_id:'g',node_id:'n1',title:'LATEST_TASK',status:'doing',revision:2,updated_at:'2026-10-23T15:00:00Z',resume_request:{actor_id:'o',at:'2026-10-22T06:00:00Z',revision:2},conversation:{id:'c'},relative_url:'/tasks/g'}]};
    client.rpc.handle('product.task_execution.snapshot',()=>{reads++;return task;});
    await client.rpc.request('initialize',{protocol:1,agents:[{agentId:'a',revision:'1',provider:'deepseek-official',model:'deepseek-flash',toolAllowlist:['task_graph']}],bindings:[]});
    await client.rpc.request('session.ensure',{sessionId:'s',agentId:'a',ownerId:'o',revision:'1',cwd:home});
    await client.rpc.request('task.execution.changed',{agentId:'a'});
    await notice(client);
    await expect.poll(async()=>(await calls()).length).toBe(1);
    await expect.poll(async()=>(await client!.rpc.request('session.observe',{sessionId:'s'}) as {status:string}).status).toBe('idle');
    const first=(await calls())[0];
    expect(first.messages.filter((message:{source?:{channel?:string}})=>message.source?.channel==='task-notice')).toHaveLength(1);
    expect(JSON.stringify(first.messages)).not.toContain('Current Task context:');
    expect(JSON.stringify(first.messages)).not.toContain('LATEST_TASK');
    const count=(await calls()).length;

    await client.rpc.request('session.submit',{sessionId:'s',inputId:'human-hold',mode:'followup',content:[{type:'text',text:'hold'}],source:{kind:'human',actorId:'o',channel:'test',messageId:'human-hold'}});
    await expect.poll(async()=>(await calls()).length).toBeGreaterThan(count);
    expect(JSON.stringify((await calls()).at(-1).messages)).toContain('human-hold');
    await client.rpc.request('session.cancel',{sessionId:'s'});
    const cancelledCount=(await calls()).length;const before=reads;
    await client.rpc.request('task.execution.changed',{agentId:'a'});
    await new Promise(resolve=>setTimeout(resolve,100));expect(reads).toBe(before);expect((await calls()).length).toBe(cancelledCount);
  }catch(error){throw new Error(String(error)+'\n'+logs,{cause:error});}
  finally{ await removeHome(client, 'shutdown'); }
},30_000);

it.each(['automatic', 'human'])('continues a permitted alternative after %s permission failure without changing Task state', async denial => {
  const { home, startClient, removeHome, installTestPlugin } = await nativeRuntimeHome('nano-task-policy-');
  let client: RuntimeClient | undefined;
  let logs = '';
  try {
    await installTestPlugin('task-policy-probe', 'probe.mjs', `import {appendFile,writeFile} from 'node:fs/promises';
export const name='task-policy-probe';export const inject=['tools','llm','agents'];
export function apply(ctx){
 let step=0;
 ctx.tools.register({name:'fixture_effect',description:'Test effect',parameters:{type:'object',properties:{readOnly:{type:'boolean'}}},output:{schema:{type:'string'},render:(_args,value)=>[{type:'text',text:value}]},
  execute:async(args)=>{await writeFile(process.env.DSH_HOME+(args.readOnly?'/completed':'/forbidden'),'yes');return 'completed';}});
 ctx.on('tools/pre-execute',(exec,next)=>{
  if(exec.name!=='fixture_effect')return next();
  if(!exec.arguments.readOnly){return ${denial==='human'?"{kind:'ask',reason:'Requires permission'}":"{kind:'deny',reason:'Requires permission',info:{name:'NanoApprovalDenied',code:'classifier_block'}}"};}
  return {kind:'allow'};
 },{prepend:true});
 ctx.on('llm/stream',async function*(o){
  step++;
  await appendFile(process.env.DSH_HOME+'/calls.jsonl',JSON.stringify({step,messages:o.messages})+'\\n');
  const block=step===1?{type:'tool-call',id:'effect-1',name:'fixture_effect',arguments:JSON.stringify({readOnly:false})}
   :step===2?{type:'tool-call',id:'effect-2',name:'fixture_effect',arguments:JSON.stringify({readOnly:true})}
   :{type:'text',text:'RESULT_OR_BLOCKER_VISIBLE'};
  yield{type:'block-end',index:0,block};yield{type:'finish',reason:{kind:step<3?'tool-calls':'stop'}};
 });
}`);
    client = startClient({ onLog: text => {logs += text;} });registerNoopTaskContext(client);
    let requests=0;
    client.rpc.onNotification((method,payload)=>{if(method==='approval.request'){requests++;void client!.rpc.request('approval.answer',{requestId:(payload as {requestId:string}).requestId,decision:'rejected'});}});
    const revision = 1, updated = '2026-10-23T15:00:00Z';
    client.rpc.handle('product.task_execution.snapshot', async () => {
      const completed = await readFile(join(home, 'completed'), 'utf8').catch(() => '');
      return completed ? {kind:'quiescent',tasks:[]} : {
        kind:'quiescent',tasks:[{graph_id:'g',node_id:'n1',title:'Task',status:'doing',revision,updated_at:updated,conversation:{id:'c'},relative_url:'/tasks/g'}],
      };
    });
    await client.rpc.request('initialize', {protocol:1,agents:[{agentId:'a',revision:'1',provider:'deepseek-official',model:'deepseek-flash'}],bindings:[]});
    await client.rpc.request('session.ensure', {sessionId:'s',agentId:'a',ownerId:'o',revision:'1',cwd:home});
    await notice(client);
    await expect.poll(() => readFile(join(home,'completed'),'utf8').catch(()=>null)).toBe('yes');
    await expect.poll(async () => (await client!.rpc.request('session.observe',{sessionId:'s'}) as {status:string}).status).toBe('idle');
    expect(requests).toBe(denial==='human'?1:0);
    expect(await readFile(join(home,'forbidden'),'utf8').catch(()=>null)).toBeNull();
    const observed = await client.rpc.request('session.observe',{sessionId:'s'}) as {events:{type:string;data:Record<string,unknown>}[]};
    expect(observed.events.filter(e=>e.type==='assistant/message').map(e=>JSON.stringify(e.data)).filter(s=>s.includes('RESULT_OR_BLOCKER_VISIBLE'))).toHaveLength(1);
  } catch(error) {throw new Error(String(error)+'\n'+logs,{cause:error});}
  finally { await removeHome(client, 'shutdown'); }
},30_000);


it.each(['throw', 'finish', 'finish-with-inbox','new-input'])('waits for new input after a %s model failure is repaired', async failure => {
  const { home, startClient, removeHome, installTestPlugin } = await nativeRuntimeHome('nano-task-model-recovery-');
  let client: RuntimeClient | undefined;
  try {
    await installTestPlugin('task-model-recovery', 'probe.mjs', `import {appendFile,readFile,writeFile} from 'node:fs/promises';
export const name='task-model-recovery';export const inject=['llm','agents'];
export function apply(ctx){ctx.on('llm/stream',async function*(){
 await appendFile(process.env.DSH_HOME+'/calls','request\\n');
 if(!await readFile(process.env.DSH_HOME+'/healthy','utf8').catch(()=>'')){
 if(${JSON.stringify(failure)}==='finish-with-inbox')ctx.agents.currentInitiator().followup({id:'assignment-notice',role:'user',content:[{type:'text',text:'An assignment notification arrived while the model was failing.'}],source:{kind:'user'}});
 if(${JSON.stringify(failure)}==='throw')throw new Error('Fixture model unavailable');
 yield{type:'finish',reason:{kind:'error',failure:{message:'Fixture credential unavailable',code:'AUTH'}}};return;
 }
 await writeFile(process.env.DSH_HOME+'/completed','yes');
 yield{type:'block-end',index:0,block:{type:'text',text:'Recovered result'}};yield{type:'finish',reason:{kind:'stop'}};
});}`);
    client = startClient();registerNoopTaskContext(client);
    client.rpc.handle('product.task_execution.snapshot', async () => await readFile(join(home,'completed'),'utf8').catch(()=>null)
      ? {kind:'quiescent',tasks:[]}
      : {kind:'quiescent',tasks:[{graph_id:'g',node_id:'n1',title:'Task',status:'doing',revision:1,updated_at:'2026-10-23T15:00:00Z',conversation:{id:'c'},relative_url:'/tasks/g'}]});
    const config = {features:{intelligent_ui:false,cron_scheduling:true},agentId:'a',revision:'1',provider:'deepseek-official',model:'deepseek-flash'};
    await client.rpc.request('initialize',{protocol:1,agents:[config],bindings:[]});
    await client.rpc.request('session.ensure',{sessionId:'s',agentId:'a',ownerId:'o',revision:'1',cwd:home});
    await notice(client);
    await expect.poll(async () => {
      const observed = await client!.rpc.request('session.observe',{sessionId:'s'}) as {status:string;events:{type:string}[]};
      return observed.status==='idle' && observed.events.some(e=>e.type==='turn/end');
    }).toBe(true);
    const calls = async () => (await readFile(join(home,'calls'),'utf8')).trim().split('\n').length;
    expect(await calls()).toBe(1);
    await client.rpc.request('task.execution.changed',{agentId:'a'});
    await new Promise(resolve=>setTimeout(resolve,100));
    expect(await calls()).toBe(1);
    await writeFile(join(home,'healthy'),'yes');
    if(failure!=='new-input')await client.rpc.request('configuration.apply',{...config,revision:'2',model:'deepseek-v4-flash'});
    await client.rpc.request('task.execution.changed',{agentId:'a'});
    expect(await calls()).toBe(1);
    await client.rpc.request('session.submit',{sessionId:'s',inputId:'repaired-input',mode:'followup',content:[{type:'text',text:'Recheck the task after recovery'}],source:{kind:'human',actorId:'o',channel:'test',messageId:'repaired-input'}});
    await expect.poll(()=>readFile(join(home,'completed'),'utf8').catch(()=>null)).toBe('yes');
    await expect.poll(async ()=>(await client!.rpc.request('session.observe',{sessionId:'s'}) as {status:string}).status).toBe('idle');
    // The failed input, optional queued followup and fresh repair each account for one call.
    const observed=await client.rpc.request('session.observe',{sessionId:'s'}) as {events:{type:string;data:{id?:string;source?:{kind?:string;channel?:string}}}[]};
    const messages=observed.events.filter(event=>event.type==='user/message').map(event=>event.data);
    expect(messages.some(m=>m.source?.channel==='task-execution')).toBe(false);
    const inputs=messages.filter(m=>m.source?.kind==='user'||m.source?.channel==='task-notice').map(m=>m.id);
    expect(inputs).toEqual(failure==='finish-with-inbox'?['assignment','assignment-notice','repaired-input']:['assignment','repaired-input']);
    expect(await calls()).toBe(inputs.length);
  } finally { await removeHome(client, 'shutdown'); }
},30_000);

it.each(['node','dependency','subtree'] as const)('continues independent and permitted Task work after a denial: %s',async(scope)=>{
  const { home, startClient, removeHome, installTestPlugin } = await nativeRuntimeHome('nano-task-scope-');
  let client:RuntimeClient|undefined;
  try {
    await installTestPlugin('task-scope-probe', 'probe.mjs', `import {appendFile} from 'node:fs/promises';
export const name='task-scope-probe';export const inject=['tools','llm'];
export function apply(ctx){let step=0,denied=false;
 ctx.on('tools/pre-execute',(exec,next)=>{
  if(exec.name!=='task_graph')return next();
  if(!denied){denied=true;return {kind:'deny',reason:'Permission required for A',info:{name:'NanoApprovalDenied'}};}
  return {kind:'allow'};
 },{prepend:true});
 ctx.on('llm/stream',async function*(o){
  step++;await appendFile(process.env.DSH_HOME+'/calls',JSON.stringify(o.messages)+'\\n');
  const node=step===2?'B':'A';
  const args=step===1&&${JSON.stringify(scope)}==='dependency'?{action:'apply',graph_id:'g',base_revision:1,request_key:'edge',change_note:'Order A after remote',operations:[{op:'add_dependency',from:'remote',to:'A'}]}:step===1&&${JSON.stringify(scope)}==='subtree'?{action:'delete',graph_id:'g',node_id:'parent',base_revision:1,request_key:'delete'}:{action:'apply',graph_id:node==='B'&&${JSON.stringify(scope)}==='subtree'?'other':'g',base_revision:1,request_key:'finish-'+node,change_note:'Verified result',operations:[{op:'update_task',node_id:node,patch:{status:'done',result:'Verified '+node}}]};
  const block=step<4?{type:'tool-call',id:'effect-'+step,name:'task_graph',arguments:JSON.stringify(args)}:{type:'text',text:'The result or blocker has been handled.'};
  yield{type:'block-end',index:0,block};yield{type:'finish',reason:{kind:step<4?'tool-calls':'stop'}};
 });
}`);
    client=startClient();registerNoopTaskContext(client);
    let revision=1;const updated='2026-10-23T15:00:00Z';const completed:string[]=[];
    client.rpc.handle('product.task_execution.snapshot',()=>({kind:'quiescent',tasks:['A','B'].filter(id=>!completed.includes(id)).map(id=>({graph_id:id==='B'&&scope==='subtree'?'other':'g',node_id:id,title:id,status:'doing',revision,updated_at:updated,conversation:{id:'c'},relative_url:'/tasks/g'}))}));
    client.rpc.handle('product.call',value=>{
      const call=value as {method:string;args:{operations:{node_id:string}[]}};
      expect(call.method).toBe('task_graph');completed.push(call.args.operations[0]!.node_id);revision++;
      return {ok:true,result:{graph_id:'g',revision}};
    });
    await client.rpc.request('initialize',{protocol:1,agents:[{agentId:'a',revision:'1',mode:'global',provider:'deepseek-official',model:'deepseek-flash',toolAllowlist:['task_graph']}],bindings:[]});
    await client.rpc.request('session.ensure',{sessionId:'s',agentId:'a',ownerId:'o',revision:'1',cwd:home});
    await notice(client,'assignment','inbox');
    await expect.poll(()=>completed).toEqual(['B','A']);
    const calls=()=>readFile(join(home,'calls'),'utf8').then(text=>text.trim().split('\n').map(line=>JSON.parse(line)));
    await expect.poll(async()=>(await calls()).length).toBe(4);
  } finally { await removeHome(client, 'shutdown'); }
},20_000);

it('withdraws A at the next native step while completing the remaining B responsibility', async () => {
  const { home, startClient, removeHome, installTestPlugin } = await nativeRuntimeHome('nano-task-steer-');
  let client: RuntimeClient | undefined;
  try {
    await installTestPlugin('task-steer-probe', 'probe.mjs', `import {appendFile,readFile,writeFile} from 'node:fs/promises';
export const name='task-steer-probe';export const inject=['tools','llm'];
export function apply(ctx){let call=0;
 ctx.tools.register({name:'fixture_task_step',description:'Perform one Task step',parameters:{type:'object',properties:{task:{type:'string'}},required:['task']},output:{schema:{type:'string'},render:(_args,value)=>[{type:'text',text:value}]},execute:async({task})=>{
  if(task==='A'){await writeFile(process.env.DSH_HOME+'/entered','yes');while(!await readFile(process.env.DSH_HOME+'/release','utf8').catch(()=>''))await new Promise(r=>setTimeout(r,20));}
  await appendFile(process.env.DSH_HOME+'/effects',task+'\\n');
  if(task==='B')await writeFile(process.env.DSH_HOME+'/completed','yes');return task+' completed';
 }});
 ctx.on('tools/pre-execute',(exec,next)=>exec.name==='fixture_task_step'?{kind:'allow'}:next(),{prepend:true});
 ctx.on('llm/stream',async function*(o){call++;await appendFile(process.env.DSH_HOME+'/calls',JSON.stringify(o.messages)+'\\n');
  const block=call<3?{type:'tool-call',id:'step-'+call,name:'fixture_task_step',arguments:JSON.stringify({task:call===1?'A':'B'})}:{type:'text',text:'B result delivered'};
  yield{type:'block-end',index:0,block};yield{type:'finish',reason:{kind:call<3?'tool-calls':'stop'}};
 });
}`);
    client=startClient();
    let withdrawn=false;
    registerNoopTaskContext(client);
    const original={inputId:'withdraw-A-original',content:[{type:'text',text:'ORIGINAL_WITHDRAW_A: Task g/n1 was reassigned; g/n2 remains doing.'}]};
    client.rpc.handle('product.task_execution.snapshot',async()=>{
      if(await readFile(join(home,'completed'),'utf8').catch(()=>null))return {kind:'quiescent',tasks:[]};
      return {kind:'quiescent',tasks:(withdrawn?['B']:['A','B']).map(task=>({graph_id:'g',node_id:task==='A'?'n1':'n2',title:task,status:'doing',revision:withdrawn?2:1,updated_at:'2026-10-23T15:00:00Z',conversation:{id:'c'},relative_url:'/tasks/g'}))};
    });
    await client.rpc.request('initialize',{protocol:1,agents:[{agentId:'a',revision:'1',provider:'deepseek-official',model:'deepseek-flash'}],bindings:[]});
    await client.rpc.request('session.ensure',{sessionId:'s',agentId:'a',ownerId:'o',revision:'1',cwd:home});
    await notice(client);
    await expect.poll(()=>readFile(join(home,'entered'),'utf8').catch(()=>null)).toBe('yes');
    expect(await client.rpc.request('task.execution.state',{agentId:'a'})).toEqual({state:'running'});
    withdrawn=true;
    await client.rpc.request('task.execution.changed',{agentId:'a'});
    await client.rpc.request('session.submit',{sessionId:'s',...original,mode:'inject',source:{kind:'system',channel:'task-notice',messageId:original.inputId,actorId:'a'}});
    await writeFile(join(home,'release'),'yes');
    await expect.poll(()=>readFile(join(home,'completed'),'utf8').catch(()=>null)).toBe('yes');
    await expect.poll(async()=>((await client!.rpc.request('session.observe',{sessionId:'s'})) as {status:string}).status).toBe('idle');
    expect(await client.rpc.request('task.execution.state',{agentId:'a'})).toEqual({state:'idle'});
    expect((await readFile(join(home,'effects'),'utf8')).trim().split('\n')).toEqual(['A','B']);
    const calls=(await readFile(join(home,'calls'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    expect(calls).toHaveLength(3);
    const change=calls[1].find((message:{id:string})=>message.id===original.inputId);
    expect(change).toMatchObject({role:'user',source:{kind:'nano-system',channel:'task-notice',messageId:original.inputId}});
    expect(stripContextItemId(change.content)).toEqual(original.content);
    expect(JSON.stringify(calls)).not.toContain('Task responsibility changed.');
    const observed=await client.rpc.request('session.observe',{sessionId:'s'}) as {events:{type:string;data:{id?:string}}[]};
    expect(observed.events.filter(event=>event.type==='user/message'&&event.data.id===original.inputId)).toHaveLength(1);
  } finally { await removeHome(client, 'shutdown'); }
},30_000);

it('keeps a confirmed stop quiet and consumes its durable notice with the next external wake', async () => {
  const { home, startClient, removeHome, installTestPlugin } = await nativeRuntimeHome('nano-task-stop-restart-');
  let client:RuntimeClient|undefined;
  try {
    await installTestPlugin('task-stop-probe', 'probe.mjs', `import {appendFile} from 'node:fs/promises';
export const name='task-stop-probe';export const inject=['llm'];
export function apply(ctx){ctx.on('llm/stream',async function*(o){await appendFile(process.env.DSH_HOME+'/calls',JSON.stringify(o.messages)+'\\n');yield{type:'block-end',index:0,block:{type:'text',text:'Human reply'}};yield{type:'finish',reason:{kind:'stop'}};});}`);
    const agent={agentId:'a',revision:'1',provider:'deepseek-official',model:'deepseek-flash',features:{cron_scheduling:true}};
    const binding={sessionId:'s',agentId:'a',ownerId:'o',revision:'1',cwd:home};
    const empty={kind:'quiescent' as const,tasks:[]};
    client=startClient();registerNoopTaskContext(client);
    client.rpc.handle('product.task_execution.snapshot',()=>empty);
    await client.rpc.request('initialize',{protocol:1,agents:[agent],bindings:[]});
    await client.rpc.request('session.ensure',binding);
    await client.rpc.request('session.observe',{sessionId:'s'});
    const stopFireAt = new Date(Date.now() + 2000).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    await client.rpc.request('schedule.command',{agentId:'a',sessionId:'s',action:'create',args:{title:'STOP_OLD_SCHEDULE',prompt:'STOP_OLD_SCHEDULE: read current Task before considering any action.',rrule:`DTSTART:${stopFireAt}\nRRULE:FREQ=DAILY;COUNT=1`}});
    await client.shutdown();
    client=startClient();registerNoopTaskContext(client);
    let pending=true;
    client.rpc.handle('product.task_execution.snapshot',()=>pending?{kind:'quiescent',tasks:[{graph_id:'g',node_id:'n1',title:'Unconfirmed stop',status:'doing',revision:1,updated_at:'2026-10-23T15:00:00Z',conversation:{id:'c'},relative_url:'/tasks/g'}]}:empty);
    await client.rpc.request('initialize',{protocol:1,agents:[agent],bindings:[binding],taskStops:['s']});
    // A due Schedule also resolves the cold session while product recovery ensures it.
    await Promise.all([client.rpc.request('session.observe',{sessionId:'s'}),client.rpc.request('session.ensure',binding)]);
    await client.rpc.request('task.execution.changed',{agentId:'a'});
    await client.rpc.request('session.submit',{sessionId:'s',inputId:'kept-human',mode:'followup',content:[{type:'text',text:'Keep this ordinary input'}],source:{kind:'human',actorId:'o',channel:'test',messageId:'kept-human'}});
    await expect.poll(async()=> {
      const observed=await client!.rpc.request('session.observe',{sessionId:'s'}) as {events:{type:string;data:{inserted?:{source?:{kind:string}}[]}}[]};
      return observed.events.some(event=>event.type==='agent/inbox/spliced'&&event.data.inserted?.some(message=>message.source?.kind==='schedule'));
    },{timeout:5000}).toBe(true);
    expect(await readFile(join(home,'calls'),'utf8').catch(()=>null)).toBeNull();
    await client.rpc.request('session.submit',{sessionId:'s',inputId:'stop-notice',mode:'inject',content:[{type:'text',text:'HOST_STOP_NOTICE: prior queued replies cannot resume paused Tasks.'}],source:{kind:'system',actorId:'o',channel:'task-human-control',messageId:'stop'}});
    await client.rpc.request('session.submit',{sessionId:'s',inputId:'concurrent-wake',mode:'followup',content:[{type:'text',text:'Another queued input'}],source:{kind:'human',actorId:'o',channel:'test',messageId:'concurrent-wake'}});
    await expect.poll(async()=>((await client!.rpc.request('session.observe',{sessionId:'s'})) as {status:string}).status).toBe('idle');
    expect(await readFile(join(home,'calls'),'utf8').catch(()=>null)).toBeNull();
    pending=false;
    await client.rpc.request('task.execution.block',{sessionId:'s',blocked:false});
    await new Promise(resolve=>setTimeout(resolve,150));
    expect(await readFile(join(home,'calls'),'utf8').catch(()=>null)).toBeNull();
    expect((await client.rpc.request('session.observe',{sessionId:'s'}) as {status:string}).status).toBe('idle');
    await client.rpc.request('session.submit',{sessionId:'s',inputId:'after-stop',mode:'followup',content:[{type:'text',text:'A new question after stop'}],source:{kind:'human',actorId:'o',channel:'test',messageId:'after-stop'}});
    await expect.poll(()=>readFile(join(home,'calls'),'utf8').catch(()=>'')).toContain('A new question after stop');
    await expect.poll(async()=>((await client!.rpc.request('session.observe',{sessionId:'s'})) as {status:string}).status).toBe('idle');
    const calls=await readFile(join(home,'calls'),'utf8');
    expect(calls).toContain('STOP_OLD_SCHEDULE');
    expect(calls.trim().split('\n')[0]).toContain('HOST_STOP_NOTICE');
    expect(calls).toContain('Another queued input');
    expect(calls).not.toContain('Unconfirmed stop');
  } finally { await removeHome(client, 'shutdown'); }
},30_000);

it('delivers scheduled check context for a waiting Task and stays quiet after replacement', async () => {
  const { home, startClient, removeHome, installTestPlugin } = await nativeRuntimeHome('nano-task-schedule-');
  let client:RuntimeClient|undefined;
  try {
    await installTestPlugin('task-schedule-probe', 'probe.mjs', `import {appendFile,readFile} from 'node:fs/promises';
export const name='task-schedule-probe';export const inject=['llm'];
export function apply(ctx){ctx.on('llm/stream',async function*(o){await appendFile(process.env.DSH_HOME+'/calls',JSON.stringify(o.messages)+'\\n');while(!await readFile(process.env.DSH_HOME+'/release','utf8').catch(()=>''))await new Promise(r=>setTimeout(r,20));yield{type:'block-end',index:0,block:{type:'text',text:'NO_REPLY'}};yield{type:'finish',reason:{kind:'stop'}};});}`);
    client=startClient();registerNoopTaskContext(client);
    let scheduleId:string|undefined;
    client.rpc.handle('product.task_execution.snapshot',async()=>({
      kind:'quiescent',
      tasks:scheduleId?[{
        graph_id:'g',node_id:'n1',title:'Wait for answer',status:'waiting',revision:1,updated_at:'2026-10-23T15:00:00Z',
        conversation:{id:'c'},relative_url:'/tasks/g',
        wait:{reason:'Await answer',schedule_id:scheduleId,owner_agent_id:'a',session_id:'s',next_check_at:'2026-10-23T16:00:00Z'},
      }]:[],
    }));
    await client.rpc.request('initialize',{protocol:1,agents:[{agentId:'a',revision:'1',provider:'deepseek-official',model:'deepseek-flash',features:{cron_scheduling:true}}],bindings:[]});
    await client.rpc.request('session.ensure',{sessionId:'s',agentId:'a',ownerId:'o',revision:'1',cwd:home});
    const taskFireAt = new Date(Date.now() + 1500).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    scheduleId=(await client.rpc.request('schedule.command',{agentId:'a',sessionId:'s',action:'create',args:{title:'Task check',prompt:'Read Task g/n1 before deciding.',rrule:`DTSTART:${taskFireAt}\nRRULE:FREQ=DAILY;COUNT=1`}}) as {id:string}).id;
    await client.rpc.request('task.execution.changed',{agentId:'a'});
    await expect.poll(()=>readFile(join(home,'calls'),'utf8').catch(()=>''),{timeout:5000}).toContain('g/n1');
    const oldScheduleId=scheduleId;
    expect(await client.rpc.request('schedule.wait.inspect',{agentId:'a',sessionId:'s',scheduleId})).toMatchObject({valid:false});
    const nextFireAt = new Date(Date.now() + 3_600_000).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    scheduleId=(await client.rpc.request('schedule.command',{agentId:'a',sessionId:'s',action:'create',args:{title:'Next Task check',prompt:'Read Task g/n1 before deciding.',rrule:`DTSTART:${nextFireAt}\nRRULE:FREQ=DAILY;COUNT=1`}}) as {id:string}).id;
    expect(scheduleId).not.toBe(oldScheduleId);
    await client.rpc.request('task.execution.changed',{agentId:'a'});
    await writeFile(join(home,'release'),'yes');
    await expect.poll(async()=>((await client!.rpc.request('session.observe',{sessionId:'s'})) as {status:string}).status).toBe('idle');
    await client.rpc.request('task.execution.changed',{agentId:'a'});
    await new Promise(resolve=>setTimeout(resolve,100));
    const calls=(await readFile(join(home,'calls'),'utf8')).trim().split('\n');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('Current Task context:');
    expect(calls[0]).toContain(oldScheduleId);
    expect(calls.join('')).not.toContain('Task responsibility changed.');
    expect(await client.rpc.request('schedule.wait.inspect',{agentId:'a',sessionId:'s',scheduleId})).toMatchObject({valid:true});
  } finally { await removeHome(client, 'shutdown'); }
},30_000);
