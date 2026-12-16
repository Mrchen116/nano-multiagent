import {writeFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import { nativeRuntimeHome } from './helpers/native-runtime-home.js';
import {RuntimeClient} from '../lib/client.js';
import {registerNoopTaskContext} from './helpers/noop-task-context.js';

it('refreshes current responsibility without injecting dispatch at a running step',async()=>{
 const { home, startClient, removeHome, installTestPlugin } = await nativeRuntimeHome('nano-task-wake-running-');
 let client:RuntimeClient|undefined;
 try {
  await installTestPlugin('running-wake-probe', 'probe.mjs', `import {appendFile,writeFile,readFile} from 'node:fs/promises';
export const name='running-wake-probe';export const inject=['llm','tools'];
export function apply(ctx){let call=0;
 ctx.tools.register({name:'hold_step',description:'Hold one step',parameters:{type:'object',properties:{}},output:{schema:{type:'string'},render:()=>[{type:'text',text:'done'}]},execute:async()=>{
  await writeFile(process.env.DSH_HOME+'/held','ready');
  while(!await readFile(process.env.DSH_HOME+'/release','utf8').catch(()=>''))await new Promise(resolve=>setTimeout(resolve,10));
  return 'done';
 }});
 ctx.on('tools/pre-execute',(exec,next)=>exec.name==='hold_step'?{kind:'allow'}:next(),{prepend:true});
 ctx.on('llm/stream',async function*(o){
  await appendFile(process.env.DSH_HOME+'/calls',JSON.stringify(o.messages)+'\\n');
  if(++call===1){yield{type:'block-end',index:0,block:{type:'tool-call',id:'hold-call',name:'hold_step',arguments:{}}};yield{type:'finish',reason:{kind:'tool-use'}};}
  else{yield{type:'block-end',index:0,block:{type:'text',text:'Finished current work'}};yield{type:'finish',reason:{kind:'stop'}};}
 });
}`);
  client=startClient();registerNoopTaskContext(client);let armed=false,reads=0;
  client.rpc.handle('product.task_execution.snapshot',()=>{reads++;return armed?{kind:'quiescent',tasks:[{graph_id:'g',node_id:'n1',title:'Newly approved stage',status:'doing',revision:2,updated_at:'2026-10-31T00:00:00Z',root_node_id:'root',root_title:'North Star Goal',root_goal_summary:'Ship clean demo',conversation:{id:'c'},relative_url:'/tasks/g'}]}:{kind:'quiescent',tasks:[]};});
  await client.rpc.request('initialize',{protocol:1,agents:[{agentId:'a',revision:'1',provider:'deepseek-official',model:'deepseek-flash',features:{task_graph:true},toolAllowlist:['hold_step','task_graph']}],bindings:[]});
  await client.rpc.request('session.ensure',{sessionId:'s',agentId:'a',ownerId:'o',revision:'1',cwd:home});
  await client.rpc.request('session.submit',{sessionId:'s',inputId:'work',mode:'followup',content:[{type:'text',text:'Continue this work'}],source:{kind:'human',actorId:'o',channel:'test',messageId:'work'}});
  await expect.poll(()=>readFile(join(home,'held'),'utf8').catch(()=>'')).toBe('ready');
  const before=reads;
  armed=true;
  await client.rpc.request('task.execution.changed',{agentId:'a'});
  await writeFile(join(home,'release'),'continue');
  const calls=async()=>(await readFile(join(home,'calls'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  await expect.poll(async()=>(await calls()).length).toBeGreaterThanOrEqual(2);
  expect(reads).toBeGreaterThan(before);
  const next=(await calls())[1];
  expect(next.some((entry:any)=>entry.source?.channel==='task-reminder')).toBe(false);
  expect(JSON.stringify(next)).not.toContain('Newly approved stage');
  expect(JSON.stringify(next)).not.toContain('Current Task context:');
 } finally { await removeHome(client, 'shutdown'); }
},20_000);

it('does not inject active tasks into an independent input after execution block',async()=>{
 const { home, startClient, removeHome, installTestPlugin } = await nativeRuntimeHome('nano-task-reminder-batch-');
 let client:RuntimeClient|undefined;
 try {
  await installTestPlugin('task-batch-probe', 'probe.mjs', `import {writeFile} from 'node:fs/promises';
export const name='task-batch-probe';export const inject=['llm'];
export function apply(ctx){ctx.on('llm/stream',async function*(o){await writeFile(process.env.DSH_HOME+'/call',JSON.stringify(o.messages));yield{type:'block-end',index:0,block:{type:'text',text:'NO_REPLY'}};yield{type:'finish',reason:{kind:'stop'}};});}`);
  client=startClient();registerNoopTaskContext(client);let active=false;
  client.rpc.handle('product.task_execution.snapshot',async()=>!active||await readFile(join(home,'call'),'utf8').catch(()=>'')?{kind:'quiescent',tasks:[]}:{kind:'quiescent',tasks:['one','two'].map((node_id,idx)=>({graph_id:'g',node_id,title:node_id,status:'doing' as const,revision:idx+2,updated_at:'2026-10-30T01:00:00Z',conversation:{id:'c'},relative_url:'/tasks/g'}))});
  await client.rpc.request('initialize',{protocol:1,agents:[{agentId:'a',revision:'1',provider:'deepseek-official',model:'deepseek-flash',features:{task_graph:true}}],bindings:[]});
  await client.rpc.request('session.ensure',{sessionId:'s',agentId:'a',ownerId:'o',revision:'1',cwd:home});
  await client.rpc.request('task.execution.block',{sessionId:'s',blocked:true});active=true;
  await client.rpc.request('task.execution.changed',{agentId:'a'});
  await new Promise(resolve=>setTimeout(resolve,80));
  expect(await readFile(join(home,'call'),'utf8').catch(()=>null)).toBeNull();
  await client.rpc.request('task.execution.block',{sessionId:'s',blocked:false});
  await client.rpc.request('session.submit',{sessionId:'s',inputId:'independent',mode:'followup',content:[{type:'text',text:'Check my current work.'}],source:{kind:'human',actorId:'o',channel:'test',messageId:'independent'}});
  await expect.poll(()=>readFile(join(home,'call'),'utf8').catch(()=>null)).not.toBeNull();
  await expect.poll(async()=>(await client!.rpc.request('session.observe',{sessionId:'s'}) as {status:string}).status).toBe('idle');
  const messages=JSON.parse(await readFile(join(home,'call'),'utf8')) as {id:string;content:{type:string;text?:string}[];source?:{channel?:string}}[];
  const text=messages.flatMap(message=>message.content).filter(part=>part.type==='text').map(part=>part.text??'').join('\n');
  expect(text).toContain('Check my current work.');
  expect(text).not.toContain('Current Task context:');
  expect(messages.some(m=>m.source?.channel==='task-reminder')).toBe(false);
 } finally { await removeHome(client, 'shutdown'); }
},20_000);
