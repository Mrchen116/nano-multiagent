import { submitOwnerText } from './helpers/native-session.js';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {expect,it} from 'vitest';
import {registerNoopTaskHosts} from './helpers/noop-task-hosts.js';
import {selectDreamingShell} from '../src/knowledge/dreaming-agent.js';

it('selects pwsh on win32 and bash on POSIX platforms for Dreaming maintenance', () => {
  expect(selectDreamingShell('win32').toolName).toBe('pwsh');
  expect(selectDreamingShell('darwin').toolName).toBe('bash');
  expect(selectDreamingShell('linux').toolName).toBe('bash');
});

it.each(['timeout','cancel'])('stops native Dreaming Bash before finishing after %s',async mode=>{
  const {prepareProfile,RuntimeClient}=await import('../lib/client.js');
  const home=await mkdtemp(join(tmpdir(),'dreaming-bash-'));let client:InstanceType<typeof RuntimeClient>|undefined;
  const rootShell = process.platform === 'win32' ? 'pwsh' : 'bash';
  // Dreaming follows DSH platform shell selection: pwsh on Windows, bash on POSIX.
  const command = process.platform === 'win32'
    ? "node -e \"require('fs').writeFileSync('.git/started','started');setTimeout(()=>require('fs').writeFileSync('late.md','late'),3000)\""
    : "printf started > .git/started; sleep 3; printf late > late.md";
  await writeFile(join(home,'fixture.mjs'),`
import {appendFileSync,existsSync} from 'node:fs';
export const inject=['llm','agents'];
export function apply(ctx){
 ctx.on('tools/execute',async(exec,next)=>{
  if(exec.name!==${JSON.stringify(rootShell)}||${JSON.stringify(mode)}!=='cancel')return next();
  const timer=setInterval(()=>{
    if(existsSync(process.env.DSH_HOME+'/.nanoassistant/memory/.git/started')){
      clearInterval(timer);
      exec.agent.cancel({kind:'hook',reason:'cancel command'});
    }
  },20);
  try{return await next();}finally{clearInterval(timer);}
 });
 ctx.on('llm/stream',async function*(r){
  appendFileSync(process.env.DSH_HOME+'/requests.jsonl',JSON.stringify(r)+'\\n');
  let call;
  if(r.sessionId.startsWith('dreaming-')){
   if(!r.messages.some(m=>m.toolCallId==='slow'))call=[${JSON.stringify(rootShell)},{description:'Check foreground command lifecycle under timeout',command:${JSON.stringify(command)},timeoutMs:${mode==='timeout'?1500:6000}},'slow'];
  }else{
   const input=r.messages.findLast(m=>m.source?.actorId==='owner');
   if(input?.source.messageId==='maintain'&&!r.messages.some(m=>m.toolCallId==='maintain'))call=['memory_maintenance',{action:'run',request_ref:'maintain'},'maintain'];
  }
  yield {type:'block-end',index:0,block:call?{type:'tool-call',id:call[2],name:call[0],arguments:JSON.stringify(call[1])}:{type:'text',text:'Done.'}};
  yield {type:'finish',reason:{kind:call?'tool-calls':'stop'}};
 });
}`);
  try{
    await prepareProfile(home,[{insert:[{id:'bash-lifecycle',name:join(home,'fixture.mjs')}]}]);
    client=new RuntimeClient({home,cwd:home});registerNoopTaskHosts(client);
    const binding={sessionId:'root',agentId:'a',ownerId:'owner',cwd:home,revision:'1'};
    await client.rpc.request('initialize',{protocol:1,agents:[{agentId:'a',workspace:home,revision:'1',provider:'deepseek-official',model:'deepseek-flash',features:{dreaming:false},toolAllowlist:['memory_maintenance',rootShell],approval:{dangerouslySkipPermissions:true}}],bindings:[binding]});
    await client.rpc.request('session.ensure',binding);
    for(const inputId of ['experience','maintain']){
      await submitOwnerText(client, 'root', inputId, inputId);
      await expect.poll(async()=>(await client!.rpc.request('session.lookup',{sessionId:'root',inputId}) as any).terminal,{timeout:10000}).toBeTruthy();
    }
    const allRequests=(await readFile(join(home,'requests.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    const requests=allRequests.filter(r=>r.sessionId.startsWith('dreaming-'));
    expect(allRequests.find(r=>r.sessionId==='root').tools.find((tool:any)=>tool.name===rootShell).parameters.properties).toHaveProperty('run_in_background');
    expect(requests[0].tools.find((tool:any)=>tool.name===rootShell).parameters.properties).not.toHaveProperty('run_in_background');
    expect(requests[0].tools.find((tool:any)=>tool.name===rootShell).parameters.properties.timeoutMs.description).toContain('kills the command');
    if (process.platform === 'win32') {
      expect(requests[0].tools.find((tool:any)=>tool.name==='bash')).toBeUndefined();
    } else {
      expect(requests[0].tools.find((tool:any)=>tool.name==='pwsh')).toBeUndefined();
    }
    const reviews=(await client.rpc.request('knowledge.facts',{}) as any).reviews;
    expect(reviews).toHaveLength(1);
    expect(reviews[0].status, reviews[0].summary).toBe(mode==='timeout'?'completed':'failed');
    expect(await readFile(join(home,'.nanoassistant/memory/.git/started'),'utf8')).toBe('started');
    if(mode==='timeout'){
      const result=requests.at(-1).messages.find((message:any)=>message.toolCallId==='slow'&&message.role==='tool');
      expect(JSON.stringify(result.content)).toContain('[timed out after 1500ms]');
    }else{
      expect(reviews[0].summary).toContain('整理进度未推进');
    }
    await delay(3200);
    await expect(readFile(join(home,'.nanoassistant/memory/late.md'),'utf8')).rejects.toMatchObject({code:'ENOENT'});
  }finally{if(client)await client.shutdown();await rm(home,{recursive:true,force:true});}
},20000);
