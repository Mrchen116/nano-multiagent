import { submitOwnerText } from './helpers/native-session.js';
import { workDescendants } from './helpers/work-history.js';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { beginAnthropicReply } from '../../../scripts/fixtures/anthropic-test-wire.mjs';
import { buildProviderPatches, prepareProfile, type RuntimeClient } from '../lib/client.js';
import { nativeRuntimeHome } from './helpers/native-runtime-home.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

it.each([
  { configured: 'medium', expected: 'low', fallback: false },
  { configured: 'high', expected: 'max', fallback: true },
])('maps Dreaming effort $configured on its configured route independently of the chat', async ({ configured, expected, fallback }) => {
  const { home, startClient, removeHome } = await nativeRuntimeHome('nano-dreaming-effort-');
  const provider = 'deepseek-official', model = 'deepseek-v4-pro', backup = 'deepseek-flash';
  const models = [model, backup].map(id => ({ id, maxTokens: 512 }));
  const providers = { [provider]: { models, effortOverrides: { [model]: { medium: 'low', high: 'max' } } } };
  const wire: Array<{ model: string; tools: { name: string }[]; max_tokens: number; output_config?: { effort: string } }> = [];
  const server = createServer(async (req, res) => {
    if (req.url === '/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: models.map(({ id }) => ({ id, name: id, context_window: 1048576, max_output_tokens: 256000,
        client_requirements: { 'deepseek-harness': { min_version: '0.3.0' } }, api_capabilities: { anthropic_messages: {} } })) }));
      return;
    }
    let raw = '';
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    wire.push(body);
    if (fallback && wire.length === 1) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'Primary unavailable' } }));
      return;
    }
    const reply = beginAnthropicReply(res, 'reply-' + wire.length, { model: body.model });
    if (body.messages.at(-1).content.some((block: { text?: string }) => block.text === 'REQUEST_MAINTENANCE')) {
      reply.blocks([{ type: 'tool_use', id: 'manual-run', name: 'memory_maintenance', input: { action: 'run', request_ref: 'maintain' } }]);
      reply.finish('tool_use', 8);
    } else {
      reply.text('No changes needed.', true);
      reply.finish('end_turn', 4);
    }
  });
  let client: RuntimeClient | undefined;
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
    await prepareProfile(home, buildProviderPatches(providers));
    client = startClient({ env: { DEEPSEEK_BASE_URL: url, DEEPSEEK_API_KEY: 'synthetic' } });
    registerNoopTaskHosts(client);
    client.rpc.handle('model.check', () => ({ published: false }));
    const sessionId = 'root', binding = { sessionId, agentId: 'a', revision: '1', ownerId: 'owner', cwd: home };
    await client.rpc.request('initialize', { protocol: 1, providers, bindings: [binding], agents: [{
      agentId: 'a', revision: '1', workspace: home, mode: 'global', provider, model, reasoningEffort: configured,
      modelFallbacks: [{ provider, model: backup, reasoningEffort: 'low' }],
      features: { dreaming: false }, toolAllowlist: ['memory_maintenance'], approval: { dangerouslySkipPermissions: true },
    }] });
    await client.rpc.request('session.ensure', binding);
    if (!fallback) {
      expect(await client.rpc.request('session.command', { sessionId, id: 'temp', action: 'effort', argument: 'high' })).toMatchObject({ success: true });
    }
    for (const [inputId, text] of [['experience', 'A verified outcome.'], ['maintain', 'REQUEST_MAINTENANCE']]) {
      await submitOwnerText(client, sessionId, inputId, text);
      await expect.poll(async () => (await client!.rpc.request('session.lookup', { sessionId, inputId }) as any).terminal,
        { timeout: 15000 }).toMatchObject({ kind: 'completed' });
    }
    expect(wire.at(-1)).toMatchObject({ model: fallback ? backup : model, max_tokens: 512, output_config: { effort: fallback ? 'low' : 'max' } });
    expect(await client.rpc.request('knowledge.facts', {})).toMatchObject({ reviews: [{ kind: 'dreaming', status: 'completed' }] });
    const maintenance = wire.find(body => body.tools.some(tool => tool.name === 'source_history'));
    expect(maintenance).toMatchObject({ model, max_tokens: 8192, output_config: { effort: expected } });
  } finally {
    await removeHome(client, 'shutdown');
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}, 30000);

// This journey launches two real DSH processes. Bound the maintenance and cold replay independently.
const maintenanceBudgetMs = 25_000;
const replayBudgetMs = 15_000;

it.each([{personal:false,automatic:false},{personal:true,automatic:false},{personal:false,automatic:true}])('runs isolated Dreaming with real reads, application and a host receipt (personal=$personal, automatic=$automatic)', async ({personal,automatic}) => {
  const started = performance.now();
  const { prepareProfile, RuntimeClient } = await import('../lib/client.js');
  const home = await mkdtemp(join(tmpdir(), 'nano-dreaming-runtime-')); let client: InstanceType<typeof RuntimeClient> | undefined; let logs='';
  await writeFile(join(home,'fixture.mjs'), `import {appendFileSync} from 'node:fs'; export const name='dream-fixture'; export const inject=['llm']; export function apply(ctx){ctx.on('session/disposed',session=>{if(String(session.id).startsWith('dreaming-'))appendFileSync(process.env.DSH_HOME+'/disposed.jsonl',JSON.stringify(session.id)+'\\n');},{global:true});const steps=new Map();ctx.on('llm/stream',async function*(o){appendFileSync(process.env.DSH_HOME+'/requests.jsonl',JSON.stringify(o)+'\\n');const n=steps.get(o.sessionId)||0;steps.set(o.sessionId,n+1);let call;if(String(o.sessionId).startsWith('dreaming-')){const all=o.messages.map(m=>(m.content||[]).filter(b=>b.type==='text').map(b=>b.text).join('')).join('\\n');const stage=all.match(/<memory_repository>\\n([^\\n]+)\\n<\\/memory_repository>/)[1];const calls=[['read',{file_path:stage+'/MEMORY.md'}],['read',{file_path:stage+'/knowledge/dream.md'}],['write',{file_path:stage+'/knowledge/dream.md',content:'Verified lesson: compare actual tool outcomes with assistant claims.'}],['write',{file_path:stage+'/MEMORY.md',content:${JSON.stringify(personal ? '# Personal memory\n\n## 主动性与介入偏好\n\n暂无已确认的主动性偏好。\n\n## 核心索引\n\n[Verified lesson](knowledge/dream.md)\n' : '# Expert memory\n\n## 主动性与介入偏好\n\n暂无已确认的主动性偏好。\n\n## 核心索引\n\n[Verified lesson](knowledge/dream.md)\n')}}]];call=calls[n];}else{const last=o.messages.findLast(m=>m.role==='user'&&m.source?.actorId==='owner');if(last?.content.some(b=>b.text==='maintain')&&!o.messages.some(m=>m.role==='tool'&&m.toolCallId==='manual-run'))call=['memory_maintenance',{action:'run',request_ref:'maintain'}];}if(call){yield {type:'block-end',index:0,block:{type:'tool-call',id:String(o.sessionId).startsWith('dreaming-')?'dream-'+n:'manual-run',name:call[0],arguments:JSON.stringify(call[1])}};yield {type:'finish',reason:{kind:'tool-calls'}};}else{yield {type:'block-end',index:0,block:{type:'text',text:'Experience recorded.'}};yield {type:'finish',reason:{kind:'stop'}};}});}`);
  try {
    await prepareProfile(home,[{id:'llm-pi-ai',config:{providers:{fixture:{api:'openai-completions',baseURL:'http://127.0.0.1:9',apiKeyEnv:'NANO_TEST_KEY',models:[{id:'test'}]}}}},{insert:[{id:'dream-fixture',name:join(home,'fixture.mjs')}]}]);
    client=new RuntimeClient({home,cwd:home,env:{NANO_TEST_KEY:'fixture'},onLog:text=>{logs+=text;}});
    registerNoopTaskHosts(client);
    let refreshes=0;
    client.rpc.handle('product.call',async(value:any)=>{
      expect(value.method).toBe('memory.sources.refresh');expect(value.agentId).toBe('a');refreshes++;
      await client!.rpc.request('knowledge.sources.sync',{agentId:'a',snapshot:{revision:'1',allowed:['own'],excluded:[]}});
      return {synchronized:true};
    });
    const binding={sessionId:'dream-root',agentId:'a',ownerId:'owner',cwd:home,revision:'1'};
    const configuration={protocol:1,agents:[{agentId:'a',workspace:home,revision:'1',mode:'global',provider:'fixture',model:'test',...(personal?{mode:'global',personal:{bindingId:'b',ownerId:'owner',conversationId:'own',epoch:1}}:{}),features:{dreaming:false,intelligent_ui:false,task_graph:false,cron_scheduling:false,heartbeat:false},toolAllowlist:automatic?['read']:['read','write','edit','memory_maintenance'],knowledge:{dreaming:{maxInputTokens:24000,intervalMs:1,quietMs:0}}}],bindings:[binding]};
    await client.rpc.request('initialize',configuration);
    await client.rpc.request('session.ensure',binding);
    const submit=async(id:string)=>{await client!.rpc.request('session.submit',{sessionId:binding.sessionId,inputId:id,mode:'followup',content:[{type:'text',text:id==='experience'?'Long source outcome. '.repeat(300)+'END-OF-VERIFIED-SOURCE':id}],source:{kind:'human',actorId:'owner',channel:'test',messageId:id}});await expect.poll(async()=>(await client!.rpc.request('session.lookup',{sessionId:binding.sessionId,inputId:id}) as {terminal?:unknown}).terminal,{timeout:15000}).toBeTruthy();};
    await submit('experience');
    if(automatic){
      const root=configuration.agents[0]!;
      root.features.dreaming=true;root.revision='2';
      expect(await client.rpc.request('configuration.apply',root)).toMatchObject({effective:true});
      await expect.poll(async()=>(await client!.rpc.request('knowledge.facts',{}) as {reviews:any[]}).reviews.some(item=>item.status==='completed'),{timeout:15000}).toBe(true);
    }else await submit('maintain');
    const facts=await client.rpc.request('knowledge.facts',{}) as {reviews:any[]};
    if(personal)expect(refreshes).toBeGreaterThanOrEqual(2);
    else expect(refreshes).toBe(0);
    expect(facts.reviews).toEqual([expect.objectContaining({kind:'dreaming',status:'completed'})]);
    expect(facts.reviews[0].summary).toContain('实际变更 2 页');
    expect(await readFile(join(home,'.nanoassistant/memory/knowledge/dream.md'),'utf8')).toContain('actual tool outcomes');
    const requests=(await readFile(join(home,'requests.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    if(automatic){
      const foreground=requests.find(request=>request.sessionId===binding.sessionId);
      expect(foreground.tools.map((tool:any)=>tool.name).filter((name:string)=>['write','edit','memory_maintenance','git_commit'].includes(name))).toEqual([]);
    }
    const maintenance=requests.filter(request=>request.sessionId.startsWith('dreaming-'));
    const writeResult=maintenance.at(-1).messages.find((message:any)=>message.role==='tool'&&message.toolCallId==='dream-3');
    expect(writeResult).toBeDefined();
    expect(writeResult.isError).not.toBe(true);
    expect(JSON.stringify(maintenance)).toContain('END-OF-VERIFIED-SOURCE');
    const input = maintenance[0].messages.find((message:any)=>message.source?.channel==='dreaming');
    expect(input.content.map((block:any)=>block.text).join('')).toContain('END-OF-VERIFIED-SOURCE');
    expect(input.content.map((block:any)=>block.text).join('')).toContain('## Main Agent trajectory');
    expect(JSON.stringify(maintenance[0].messages.filter((message:any)=>message.role==='system'))).not.toContain(home);
    expect(maintenance[0].tools.map((tool:any)=>tool.name)).not.toContain('git_commit');
    expect(JSON.stringify(maintenance[0].messages).includes('input.md')).toBe(false);
    await expect(readFile(join(home,'.nanoassistant/maintenance/dreaming',facts.reviews[0].id,'input.md'))).rejects.toMatchObject({code:'ENOENT'});
    const names=maintenance[0].tools.map((tool:any)=>tool.name);
    const expectedShell = process.platform === 'win32' ? 'pwsh' : 'bash';
    expect(names).toEqual(expect.arrayContaining(['read','write','edit','source_history',expectedShell,'notes','history','new_context','get_context_remaining']));
    expect(names).not.toContain('finish');
    const initialText=JSON.stringify(maintenance[0].messages);
    const parentCapabilities = await client.rpc.request('session.capabilities', {sessionId:binding.sessionId}) as {prompt:{sections:Array<{name:string;text:string}>}};
    const roleBackground = maintenance[0].messages.find((message:any)=>message.source?.channel==='dreaming').content.map((block:any)=>block.text??'').join('');
    expect(roleBackground).toContain('<main_agent_background>\n\n<system_role>\n');
    expect(roleBackground).toContain(personal ? '</system_role>\n\n<role_content>\n' : '</system_role>\n\n<bound_administrator>owner</bound_administrator>\n\n<role_content>\n');
    expect(roleBackground).toContain('</role_content>\n\n</main_agent_background>');
    for (const name of ['nano-global-mode', ...(personal ? ['nano-personal-agent'] : [])]) {
      const section = parentCapabilities.prompt.sections.find(section=>section.name===name);
      expect(section).toBeDefined();
      expect(roleBackground).toContain(section!.text);
    }
    expect(roleBackground).toContain('They do not inherit your conversations or memory');
    expect(roleBackground.includes("You are the owner's personal assistant")).toBe(personal);
    expect(roleBackground.includes("pursue goals across work and everyday life")).toBe(personal);
    expect(initialText).not.toContain("<custom_instructions>");
    expect(roleBackground).toContain('No confirmed role text is available in this batch.');
    expect(roleBackground).toContain('<memory_content>');
    expect(roleBackground).not.toContain('nano-role-agreement skill');
    const personalReflection='Consider what recent interactions reveal about relevant changes in the user’s goals';
    const expertReflection='Consider what recent work reveals about relevant domain and project changes';
    expect(initialText).toContain(personal ? personalReflection : expertReflection);
    expect(initialText).not.toContain(personal ? expertReflection : personalReflection);
    expect(initialText).toContain('For proactive preferences distinguish what to raise');
    expect(initialText).not.toContain('source generation:');
    expect(initialText).not.toContain('Source exclusions (data)');
    expect(initialText).not.toContain('baseline');
    expect(names).not.toEqual(expect.arrayContaining(['inbox','send_message','shell','subagents']));
    expect(JSON.stringify(maintenance[0].messages)).not.toContain('nano-skill-creation');
    expect(JSON.stringify(maintenance[0].messages)).not.toContain('user authorization');
    expect(JSON.stringify(maintenance[0].messages)).not.toContain('subagent/descriptor');
    const readTrajectory = async () => {
      const sessionId = facts.reviews[0].childSessionId;
      await client!.rpc.request('trajectory.prepare', { observerId: 'dream-view', rootAgentId: 'a', rootSessionId: binding.sessionId, sessionId, ownerId: 'owner', nodeId: 'node', nodeEpoch: 1 });
      const { streamId } = await client!.rpc.request('trajectory.open', { observerId: 'dream-view', method: 'session/follow', params: { args: { request: { maxMessages: 500 } } } }) as { streamId: string };
      const frame = await client!.rpc.request('trajectory.next', { observerId: 'dream-view', streamId }) as any;
      await client!.rpc.request('trajectory.close', { observerId: 'dream-view' });
      return frame;
    };
    // A completed review is saved before receipts flush and the temporary Session
    // is released. Read the durable view only after that public lifecycle edge.
    await expect.poll(async () => {
      const disposed = await readFile(join(home, 'disposed.jsonl'), 'utf8').catch(error => {
        if (error.code === 'ENOENT') return '';
        throw error;
      });
      return disposed.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    }, { timeout: 15000 }).toContain(facts.reviews[0].childSessionId);
    const warm = await readTrajectory();
    expect(JSON.stringify(warm)).toContain('Experience recorded.');
    expect(JSON.stringify(warm)).toContain('nano-dreaming');
    expect(JSON.stringify(warm)).toContain('Host memory/Git receipt');
    // Durable viewer identity does not publish a model-manageable child.
    expect(await workDescendants(client.rpc, { sessionId: binding.sessionId })).toEqual([]);
    // Yet Work can read the owning root's Dreaming maintenance events and targets directly.
    const dreamChildId = facts.reviews[0].childSessionId;
    const warmTargets = await client.rpc.request('session.work.targets', { sessionId: binding.sessionId, childId: dreamChildId }) as { children: Array<{ id: string; parentId: string; mode: string; label?: string }> };
    expect(warmTargets.children).toMatchObject([{ id: dreamChildId, parentId: binding.sessionId, mode: 'one-shot', label: 'Dreaming · 整合长期记忆' }]);
    const warmPage = await client.rpc.request('session.work.child', { sessionId: binding.sessionId, childId: dreamChildId, afterSeq: -1 }) as { durable: boolean; events: Array<{ type: string }> };
    expect(warmPage.durable).toBe(true);
    expect(warmPage.events.some(event => event.type === 'tool/call')).toBe(true);
    expect(warmPage.events.some(event => event.type === 'tool/result')).toBe(true);
    await expect(client.rpc.request('session.work.child', { sessionId: 'foreign-root', childId: dreamChildId, afterSeq: -1 })).rejects.toThrow();
    await client.shutdown();
    const restarting = performance.now();
    expect(restarting - started, 'maintenance and first shutdown').toBeLessThan(maintenanceBudgetMs);
    client=new RuntimeClient({home,cwd:home,env:{NANO_TEST_KEY:'fixture'},onLog:text=>{logs+=text;}});
    registerNoopTaskHosts(client);
    await client.rpc.request('initialize',configuration);
    const cold = await readTrajectory();
    // Live stream revisions restart at zero, and persisted headers materialize
    // the default depth. Compare the complete durable view across restart.
    const durableView = (batch:any) => ({...batch,frames:batch.frames.map((frame:any)=>({...frame,
      header:{...frame.header,delegationDepth:frame.header.delegationDepth??0},
      assistantStream:{...frame.assistantStream,revision:0},
    }))});
    expect(durableView(cold)).toEqual(durableView(warm));
    expect(await workDescendants(client.rpc, { sessionId: binding.sessionId })).toEqual([]);
    const coldPage = await client.rpc.request('session.work.child', { sessionId: binding.sessionId, childId: dreamChildId, afterSeq: -1 }) as { durable: boolean; events: Array<{ type: string }>; throughSeq: number; modelVersion: string };
    expect(coldPage.durable).toBe(true);
    expect(coldPage.events.some(event => event.type === 'tool/call')).toBe(true);
    expect(coldPage.events.some(event => event.type === 'tool/result')).toBe(true);
    const repeatPage = await client.rpc.request('session.work.child', { sessionId: binding.sessionId, childId: dreamChildId, afterSeq: coldPage.throughSeq, modelVersion: coldPage.modelVersion }) as { durable: boolean; events: unknown[]; throughSeq: number; more: boolean };
    expect(repeatPage).toMatchObject({ durable: true, events: [], throughSeq: coldPage.throughSeq, more: false });
    await client.shutdown();client=undefined;
    expect(performance.now() - restarting, 'cold replay and shutdown').toBeLessThan(replayBudgetMs);
  }catch(error){
    throw new Error(`${String(error)}\n${logs}`,{cause:error});
  }
  finally{if(client){client.process.kill('SIGKILL');await client.exited;}await rm(home,{recursive:true,force:true});}
},maintenanceBudgetMs + replayBudgetMs);

it.each([{contextWindow:256000,fixed:0,maxBatches:3},{contextWindow:1000000,fixed:0,maxBatches:1},{contextWindow:256000,fixed:120000,maxBatches:10}])('bounds the full first request with $contextWindow capacity and $fixed fixed overhead', async ({contextWindow,fixed,maxBatches}) => {
  const { prepareProfile, RuntimeClient } = await import('../lib/client.js');
  const home = await mkdtemp(join(tmpdir(), 'dreaming-capacity-'));
  let client: InstanceType<typeof RuntimeClient> | undefined;
  await writeFile(join(home, 'fixture.mjs'), `
import {appendFileSync} from 'node:fs';
export const inject=['llm','tools'];
export function apply(ctx){
ctx.on('agent/created',({agent})=>{
 if(!String(agent.id).startsWith('dreaming-')||!${fixed})return;
 const base=ctx.tools.get('read',agent);
 if(base)agent.ctx.tools.register({...base,description:base.description+'固'.repeat(${fixed})});
});
ctx.on('llm/stream',async function*(request){
  appendFileSync(process.env.DSH_HOME+'/requests.jsonl',JSON.stringify(request)+'\\n');
  const last=request.messages.findLast(m=>m.role==='user'&&m.source?.actorId==='owner');
  if(request.sessionId==='root'&&last?.source.messageId==='maintain'&&!request.messages.some(m=>m.role==='tool'&&m.toolCallId==='run')){
    yield {type:'block-end',index:0,block:{type:'tool-call',id:'run',name:'memory_maintenance',arguments:JSON.stringify({action:'run',request_ref:'maintain'})}};
    yield {type:'finish',reason:{kind:'tool-calls'}};
  }else{
    yield {type:'block-end',index:0,block:{type:'text',text:'No durable update needed for this synthetic source.'}};
    yield {type:'finish',reason:{kind:'stop'}};
  }
});}
`);
  try {
    await prepareProfile(home, [
      {id:'llm-pi-ai',config:{providers:{fixture:{api:'openai-completions',baseURL:'http://127.0.0.1:9',apiKeyEnv:'NANO_TEST_KEY',models:[{id:'test',contextWindow}]}}}},
      {insert:[{id:'capacity-fixture',name:join(home,'fixture.mjs')}]},
    ]);
    client=new RuntimeClient({home,cwd:home,env:{NANO_TEST_KEY:'fixture'}});
    registerNoopTaskHosts(client);
    const binding={sessionId:'root',agentId:'a',ownerId:'owner',cwd:home,revision:'1'};
    await client.rpc.request('initialize',{protocol:1,agents:[{agentId:'a',workspace:home,revision:'1',provider:'fixture',model:'test',features:{dreaming:false},toolAllowlist:['read','write','edit','memory_maintenance']}],bindings:[binding]});
    await client.rpc.request('session.ensure',binding);
    const submit=async(id:string,text:string)=>{
      await submitOwnerText(client!, 'root', id, text);
      await expect.poll(async()=>(await client!.rpc.request('session.lookup',{sessionId:'root',inputId:id}) as any).terminal,{timeout:30000}).toBeTruthy();
    };
    await submit('source','SOURCE-START\n'+'积压证据。'.repeat(60000)+'\nSOURCE-END');
    await submit('maintain','maintain');
    const facts=await client.rpc.request('knowledge.facts',{}) as any;
    expect(facts.reviews.length).toBeGreaterThan(0);
    expect(facts.reviews.every((r:any)=>r.status==='completed'),JSON.stringify(facts.reviews)).toBe(true);
    const requests=(await readFile(join(home,'requests.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    const stages=requests.filter(r=>r.sessionId.startsWith('dreaming-'));
    expect(stages.length).toBeLessThanOrEqual(maxBatches);
    const input=(r:any)=>r.messages.filter((m:any)=>m.source?.channel==='dreaming').map((m:any)=>m.content.map((b:any)=>b.text??'').join('')).join('');
    const materials=stages.map(input);
    expect(Math.max(...materials.map(text=>Buffer.byteLength(text,'utf8')/3))).toBeGreaterThan(fixed?30000:90000);
    expect(materials.join('\n')).toContain('SOURCE-END');
    expect(stages.map(input).join('\n').match(/SOURCE-END/g)).toHaveLength(1);
    if(fixed){
      expect(stages[0].tools.find((tool:any)=>tool.name==='read').description).toContain('固'.repeat(fixed));
      expect(Math.max(...materials.map(text=>Buffer.byteLength(text,'utf8')/3))).toBeLessThan(60000);
    }
    for(const request of stages){
      const batch=request.messages.find((message:any)=>message.source?.channel==='dreaming');
      expect(batch.content.every((block:any)=>Buffer.byteLength(block.text,'utf8')<=8900)).toBe(true);
      const full=JSON.stringify({system:request.system,messages:request.messages,tools:request.tools});
      expect(Math.ceil(Buffer.byteLength(full,'utf8')/3)).toBeLessThanOrEqual(Math.floor(contextWindow*0.7));
    }
  }finally{
    if(client)await client.shutdown();
    await rm(home,{recursive:true,force:true});
  }
},60000);
