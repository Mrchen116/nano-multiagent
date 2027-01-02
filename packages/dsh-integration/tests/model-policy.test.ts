import { trackTestPhases } from './helpers/test-phases.js';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

// Both cold DSH starts share this outer budget. Keep each turn and plugin deadline unchanged.
it.each([[true, false], [false, false], [true, true], [false, true]])('keeps session effort and separates Skill catalogs from archived bodies (context windows=%s, skill callable=%s)', async (contextWindows, skillCallable) => {
  const home = await mkdtemp(join(tmpdir(), 'nano-model-policy-')); let client: RuntimeClient | undefined; let logs='';
  await writeFile(join(home, 'fixture.mjs'), `import {appendFile}from'node:fs/promises';export const name='model-fixture';export const inject=['llm'];export function apply(ctx){let summaryFailed=false;ctx.on('llm/stream',async function*(o){await appendFile(process.env.DSH_HOME+'/requests.jsonl',JSON.stringify({purpose:o.purpose,sessionId:o.sessionId,effort:o.reasoningEffort,messages:o.messages,system:o.system})+'\\n');if(o.purpose==='compaction'&&!summaryFailed){summaryFailed=true;yield{type:'block-end',index:0,block:{type:'text',text:'FAILED_PARTIAL_SUMMARY'}};yield{type:'finish',reason:{kind:'error',failure:{code:'SERVER',message:'temporary summary failure'}}};return;}yield{type:'block-end',index:0,block:{type:'text',text:o.purpose==='compaction'?'Preserve AUTH_FOCUS and continue the original task.':'A useful response. '.repeat(100)}};yield{type:'finish',reason:{kind:'stop'},usage:{inputTokens:100,outputTokens:20}};});}`);
  await mkdir(join(home,'skills/retained'),{recursive:true});
  await writeFile(join(home,'skills/retained/SKILL.md'),'---\nname: retained\ndescription: Guidance that must survive compaction\n---\nKEEP_SELECTED_SKILL_BODY');
  const config={agentId:'a',revision:'1',workspace:home,provider:'fixture',model:'test',features:{intelligent_ui:false,task_graph:false,memory_curation:false,skill_creation:false},toolAllowlist:skillCallable ? ['workflow','skill'] : ['workflow'],skillRoots:[{path:join(home,'skills'),source:'workspace'}],reasoningEffort:'low'};
  const binding={sessionId:'model-session',agentId:'a',revision:'1',ownerId:'owner',cwd:home};
  try {
    await prepareProfile(home,[{id:'llm-pi-ai',config:{providers:{fixture:{api:'openai-completions',baseURL:'http://127.0.0.1:9',apiKeyEnv:'NANO_TEST_KEY',retryPolicy:{mode:'normal',maxRetries:1,backoff:{initialDelayMs:1,maxDelayMs:1,jitterRatio:0}},models:[{id:'test',contextWindow:100000,reasoningEfforts:{low:'low',high:'high',xhigh:'xhigh'}}]}}}},{id:'nano-compaction',config:{retainTokens:0,headroomTokens:100,maxTokens:256}},{insert:[{id:'model-fixture',name:join(home,'fixture.mjs')}]}]);
    const start=async()=>{client=new RuntimeClient({home,cwd:home,env:{NANO_TEST_KEY:'fixture'},onLog:text=>{logs+=text;}});registerNoopTaskHosts(client);await client.rpc.request('initialize',{protocol:1,agents:[config],bindings:[binding]});await client.rpc.request('session.ensure',binding);};
    const phase = trackTestPhases('initial runtime');
    await start();
    phase('initial session');
    if (!contextWindows) {
      await client!.rpc.request('plugins.manage',{agentId:'a',action:'set_bundle',target:'dsh-agent-context',enabled:false});
      // The RPC accepts a background change. Verify its outcome before exercising legacy compaction.
      const view = () => client!.rpc.request('plugins.manage', {agentId:'a',action:'list_bundles'}) as Promise<{
        pending?: unknown; error?: string; entries: {name: string; enabled: boolean}[];
      }>;
      await expect.poll(async () => (await view()).pending, process.platform === 'win32' ? {timeout: 5000} : {}).toBeUndefined();
      const settled = await view();
      expect(settled.error).toBeUndefined();
      expect(settled.entries.find(entry => entry.name === 'dsh-agent-context')?.enabled).toBe(false);
    }
    const submit=async(id:string)=>{await client!.rpc.request('session.submit',{sessionId:binding.sessionId,inputId:id,mode:'followup',content:[{type:'text',text:(id==='one'?'/skill:retained\n':'')+'Retain my authentication strategy. '.repeat(100)}],source:{kind:'human',actorId:'owner',channel:'test',messageId:id}});await expect.poll(async()=>(await client!.rpc.request('session.lookup',{sessionId:binding.sessionId,inputId:id})as{terminal?:unknown}).terminal).toBeTruthy();};
    await submit('one');await submit('two');
    expect(await client!.rpc.request('session.command',{sessionId:binding.sessionId,id:'low',action:'effort',argument:'low'})).toMatchObject({success:true});
    const command={sessionId:binding.sessionId,id:'compact-once',action:'compact',argument:'AUTH_FOCUS'};
    const result=await client!.rpc.request('session.command',command);expect(result,JSON.stringify(result)).toMatchObject({success:true});
    expect(await client!.rpc.request('session.command',command)).toEqual(result);
    const events=async()=>(await client!.rpc.request('session.observe',{sessionId:binding.sessionId})as{events:{type:string;data:Record<string,unknown>}[]}).events;
    expect((await events()).filter(e=>e.type==='compaction/summary')).toHaveLength(1);
    await submit('after-compact');
    expect(JSON.parse((await readFile(join(home,'requests.jsonl'),'utf8')).trim().split('\n').at(-1)!).effort).toBe('low');
    expect(await client!.rpc.request('session.command',{sessionId:binding.sessionId,id:'effort',action:'effort',argument:'high'})).toMatchObject({success:true});
    expect(await client!.rpc.request('session.command',{sessionId:binding.sessionId,id:'ultracode',action:'effort',argument:'ultracode'})).toMatchObject({success:true});
    phase('restart and resume');
    await submit('three');await client!.shutdown();client=undefined;await start();
    expect(await client!.rpc.request('session.command',command)).toEqual(result);
    config.revision='2';await client!.rpc.request('configuration.apply',config);await submit('four');
    const requests=(await readFile(join(home,'requests.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    expect(requests.filter(r=>r.purpose==='compaction')).toHaveLength(contextWindows ? 0 : 2);
    expect(JSON.stringify(await events())).not.toContain('FAILED_PARTIAL_SUMMARY');
    if (!contextWindows) {
      const summaries = requests.filter(r=>r.purpose==='compaction');
      expect(summaries.map(r=>r.sessionId)).toEqual([binding.sessionId,binding.sessionId]);
      expect(summaries.map(r=>r.effort)).toEqual(['low','low']);
    }
    if (contextWindows) expect(JSON.stringify(requests.at(-1).messages)).toContain('Context reset reason: manual');
    else expect(JSON.stringify(requests.find(r=>r.purpose==='compaction').messages)).toContain('For this summarization only');
    expect(requests.at(-1).effort).toBe('xhigh');
    expect(JSON.stringify(requests.at(-1))).toContain('Ultracode is on: use Workflow');
    expect(await client!.rpc.request('session.command',{sessionId:binding.sessionId,id:'normal-effort',action:'effort',argument:'high'})).toMatchObject({success:true});
    await submit('five');
    const last=JSON.parse((await readFile(join(home,'requests.jsonl'),'utf8')).trim().split('\n').at(-1)!);
    expect(last.effort).toBe('high');
    const updates = last.messages.filter((m:any) => m.source?.kind === 'system-prompt' &&
      m.source.sections.some((s:any) => s.name === 'nano-workflow-activation'));
    expect(JSON.stringify(updates.at(-1))).toContain('The earlier instructions from nano-workflow-activation no longer apply.');
    expect(JSON.stringify(updates.at(-1))).not.toContain('Ultracode is on: use Workflow');
    if (contextWindows) {
      for (const request of requests.slice(2)) {
        expect(JSON.stringify(request)).not.toContain('nano-used-skills');
        expect(JSON.stringify(request)).not.toContain('KEEP_SELECTED_SKILL_BODY');
      }
      if (skillCallable) expect(JSON.stringify(last.messages)).toContain('<available_skills>');
    } else {
      expect(JSON.stringify(requests.at(-1))).toContain('Previously used Skills, restored after compaction');
      expect(JSON.stringify(requests.at(-1))).toContain('KEEP_SELECTED_SKILL_BODY');
    }
    expect((await events()).filter(e=>e.type==='user/message').some(e=>JSON.stringify(e.data).includes('For this summarization only'))).toBe(false);
    await client!.shutdown();client=undefined;
  }catch(error){throw new Error(`${String(error)}\n${logs}`,{cause:error});}
  finally{if(client){client.process.kill('SIGKILL');await client.exited;}await rm(home,{recursive:true,force:true});}
}, process.platform === 'win32' ? 45_000 : 20_000);

it('leaves automatic compaction to the preset engine and routes manual compaction to it', async () => {
  const { Context } = await import('@deepseek-ai/cordis');
  const { default: NanoCompaction } = await import('../lib/compaction.js');
  const ctx = new Context();
  const agent = {} as Parameters<InstanceType<typeof NanoCompaction>['compactIfNeeded']>[0];
  const signal = new AbortController().signal;
  const calls: unknown[][] = [];
  const engine = { compactNow: async (...args: unknown[]) => {calls.push(args); return null;} };
  ctx.provide('agentPresets', {serviceFor: (selected: unknown, service: string) => selected === agent && service === 'compaction' ? engine : undefined} as never);
  const { default: SessionProjections } = await import('@deepseek-ai/dsh-session-projection');
  const { default: SessionData } = await import('@deepseek-ai/dsh-session-data-persisted');
  new SessionData(ctx);
  new SessionProjections(ctx);
  const fallback = new NanoCompaction(ctx, {auto:false});
  // The preset owns its hooks; the host must not measure or summarize the same turn a second time.
  expect(await fallback.compactIfNeeded(agent, 'pressure', signal)).toBeNull();
  expect(await fallback.compactIfNeeded(agent, 'context-overflow', signal)).toBeNull();
  expect(calls).toEqual([]);
  await fallback.compactFocused(agent, 'focus', signal, 'owned-command' as never);
  expect(calls).toEqual([[agent, signal, 'owned-command']]);
  await ctx.fiber.dispose();
});
