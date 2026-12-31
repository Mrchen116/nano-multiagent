import {createServer} from 'node:http';
import { beginAnthropicReply } from '../../../scripts/fixtures/anthropic-test-wire.mjs';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {expect, it} from 'vitest';
import {prepareProfile, RuntimeClient} from '../lib/client.js';
import {registerNoopTaskHosts} from './helpers/noop-task-hosts.js';

// The provider moves cache hints as the conversation grows and may collapse a
// single text block to a string. Neither changes the tokens of the prefix.
const messages = (body: any) => body.messages.map((m: any) => ({...m,
  content: typeof m.content === 'string' ? [{type:'text',text:m.content}]
    : m.content.map(({cache_control: _hint,...block}: any) => block),
}));
const system = (body: any) => body.system.map(({cache_control: _hint,...block}: any) => block);
const tools = (body: any) => body.tools.map(({cache_control: _hint,...tool}: any) => tool);

function expectWirePrefix(before: unknown[], after: unknown[], field: string) {
  expect(after.length, field).toBeGreaterThanOrEqual(before.length);
  before.forEach((entry, index) => {
    // Keep ordering within the serialized entries, including tool arguments.
    expect(JSON.stringify(after[index]), `${field}[${index}]`).toBe(JSON.stringify(entry));
  });
}

it.each([{mode:'global',personal:false},{mode:'global',personal:true},{mode:'single_thread',personal:false}])('preserves wire prefixes across root requests and empty, seeded and restored forks ($mode, PA=$personal)', async ({mode,personal}) => {
  const home=await mkdtemp(join(tmpdir(),'nano-fork-prefix-'));
  const requests: Array<{session:string;body:any}>=[], issued=new Set<string>();
  let client: RuntimeClient|undefined, logs='';
  const server=createServer(async(req,res)=>{
    const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));
    const body=JSON.parse(Buffer.concat(chunks).toString('utf8')), session=String(req.headers['x-agent-session-id']);
    requests.push({session,body});
    const command=messages(body).findLast((m:any)=>m.role==='user'&&m.content.some((b:any)=>b.text?.startsWith('PREFIX_COMMAND_')))?.content.find((b:any)=>b.text?.startsWith('PREFIX_COMMAND_')).text;
    // Fork in a later step of the same turn: the child inherits the completed
    // read, but must not see the uncompleted fork batch that created it.
    if (session==='root' && command==='PREFIX_COMMAND_seeded' && !issued.has('read')) {
      issued.add('read');
      const read=beginAnthropicReply(res, 'read-prefix');
      read.blocks([{type:'tool_use', id:'read-prefix', name:'read', input:{file_path:join(home,'turn.txt')}}]);
      read.finish('tool_use',4);
      return;
    }
    const fork=session==='root'&&command&&!issued.has(command);
    if(fork)issued.add(command);
    const reply = beginAnthropicReply(res, 'fixture-'+requests.length);
    if (fork) reply.blocks([{type:'tool_use',id:'fork-'+requests.length,name:'subagent_fork',
      input:{prompt:'FORK_PREFIX_TASK: independently verify this conversation and return internally.',description:'Verify prefix'}}]);
    else reply.text('PREFIX_ANSWER_'+requests.length);
    reply.finish(fork?'tool_use':'end_turn',4);
  });
  const binding={sessionId:'root',agentId:'a',ownerId:'owner',cwd:home,revision:'1'};
  const config={agentId:'a',displayName:'Prefix Agent',revision:'1',workspace:home,mode,provider:'wire',model:'fixture',
    executionNode:{id:'node-air',name:'Air'},
    toolAllowlist:['subagent_fork','read','plugin_manager','memory_maintenance','send_message','inbox','conversations','task_graph','personal_sources','schedule_create','schedule_list','schedule_view','schedule_edit'],
    features:{task_graph:true,intelligent_ui:true,dreaming:true,cron_scheduling:true},approval:{dangerouslySkipPermissions:true},
    ...(personal?{personal:{bindingId:'binding',ownerId:'owner',conversationId:'dm',epoch:1}}:{}),
  };
  const start=async()=>{
    client=new RuntimeClient({home,cwd:home,env:{NANO_TEST_KEY:'fixture-only'},onLog:value=>{logs+=value;}});
    registerNoopTaskHosts(client);
    client.rpc.handle('product.call',()=>{throw Error('A fork must not perform public product actions');});
    await client.rpc.request('initialize',{protocol:1,agents:[config],bindings:[]});
    await client.rpc.request('session.ensure',binding);
  };
  const submit=async(id:string)=>{
    const offset=requests.length;
    await client!.rpc.request('session.submit',{sessionId:'root',inputId:id,mode:'followup',content:[{type:'text',text:'PREFIX_COMMAND_'+id}],source:{kind:'human',actorId:'owner',channel:'test',messageId:id}});
    await expect.poll(async()=>(await client!.rpc.request('session.lookup',{sessionId:'root',inputId:id}) as any).terminal,{timeout:15000}).toBeTruthy();
    await expect.poll(async()=>{
      const round=requests.slice(offset);
      const observed=await client!.rpc.request('session.observe',{sessionId:'root'}) as any;
      return observed.status==='idle'&&round.some(r=>r.session!=='root')&&round.filter(r=>r.session==='root').length>=3;
    },{timeout:15000}).toBe(true);
    const round=requests.slice(offset),root=round.filter(r=>r.session==='root'),child=round.find(r=>r.session!=='root');
    expect(root.length, `root requests after fork tool call for ${id}`).toBeGreaterThanOrEqual(2);
    const parent=root[0]!;
    expect(child,JSON.stringify({round,session:await client!.rpc.request('session.observe',{sessionId:'root'})})+logs).toBeDefined();
    expect(tools(child!.body)).toEqual(tools(parent.body));
    expect(tools(child!.body).map((t:any)=>t.name)).toEqual(expect.arrayContaining(['cordis_inspect_list','cordis_inspect_query','memory_maintenance']));
    expect(system(child!.body)).toEqual(system(parent.body));
    expect(JSON.stringify(child!.body.messages)).not.toContain('working directory changed');
    expect(JSON.stringify(child!.body)).toContain('FORK_PREFIX_TASK');
    const assignment = messages(child!.body).findLast((m:any) => JSON.stringify(m.content).includes('FORK_PREFIX_TASK'));
    expect(JSON.stringify(assignment)).toContain('only the root handles Inbox');
    expect(JSON.stringify(assignment)).toContain('do not grant you the root permissions');
    return {parent:parent.body,child:child!.body};
  };
  try{
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    await writeFile(join(home,'fixture.mjs'),"export function apply(){}");
    await prepareProfile(home,[{id:'llm-pi-ai',config:{providers:{wire:{api:'anthropic-messages',baseURL:`http://127.0.0.1:${(server.address() as any).port}`,apiKeyEnv:'NANO_TEST_KEY',models:[{id:'fixture',contextWindow:200000}]}}}},{insert:[{id:'prefix-fixture',name:join(home,'fixture.mjs')}]}]);
    await start();
    const first=await submit('empty');
    expect(system(first.parent).some((block: {text?:string}) =>
      block.text?.includes('Execution node: id="node-air", name="Air"')
      && block.text?.includes('send_message(local_images)')
      && block.text?.includes('send_message(local_files)')
      && block.text?.includes('download_attachment'))).toBe(true);
    expect(JSON.stringify(first.child.messages)).not.toContain('PREFIX_COMMAND_empty');
    const completedParent=requests.filter(r=>r.session==='root').at(-1)!.body;
    await writeFile(join(home,'turn.txt'),'COMPLETED_STEP_BEFORE_FORK');
    const seeded=await submit('seeded');
    expect(JSON.stringify(seeded.child.messages)).toContain('PREFIX_COMMAND_seeded');
    expect(JSON.stringify(seeded.child.messages)).toContain('COMPLETED_STEP_BEFORE_FORK');
    const toolNames=(payload:any) => messages(payload).flatMap((m:any)=>m.content)
      .filter((b:any)=>b.type==='tool_use').map((b:any)=>b.name);
    expect(toolNames(seeded.child)).toEqual([...toolNames(completedParent), 'read']);
    expect(messages(seeded.child).slice(0,messages(completedParent).length)).toEqual(messages(completedParent));
    const beforeRestart=requests.filter(r=>r.session==='root').at(-1)!.body;
    await client!.shutdown();client=undefined;await start();
    const restored=await submit('restored');
    expect(messages(restored.child).slice(0,messages(beforeRestart).length)).toEqual(messages(beforeRestart));

    // The root also reuses its own prior request across tool returns, new user
    // turns and a process restart with the same configuration. Child requests
    // have their own history and are checked at the fork boundary above.
    const rootRequests = requests.filter(request => request.session === 'root');
    for (let index = 1; index < rootRequests.length; index++) {
      const before = rootRequests[index - 1]!.body, after = rootRequests[index]!.body;
      const pair = `root requests ${index} → ${index + 1}`;
      expect(after.model, pair).toBe(before.model);
      expect(after.tools.length, `${pair}.tools`).toBe(before.tools.length);
      expect(after.system.length, `${pair}.system`).toBe(before.system.length);
      expectWirePrefix(tools(before), tools(after), `${pair}.tools`);
      expectWirePrefix(system(before), system(after), `${pair}.system`);
      expectWirePrefix(messages(before), messages(after), `${pair}.messages`);
    }
  }catch(error){throw new Error(String(error)+'\n'+logs,{cause:error});}
  finally{if(client)await client.shutdown();await new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();});await rm(home,{recursive:true,force:true});}
},60000);
