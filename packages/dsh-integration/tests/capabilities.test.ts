import { submitOwnerText } from './helpers/native-session.js';
import { cp, mkdir, writeFile, readFile, rm, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { nativeRuntimeHome } from './helpers/native-runtime-home.js';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { denylistExceptBuiltinSkills } from '../src/evaluation/product-host.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

const platformSkills = process.platform === 'win32' ? ['diagnose-windows-sandbox-acl'] : [];
const platformEntries = platformSkills.map(name => expect.objectContaining({
  name, source: 'bundled', provider: 'dsh-windows-acl',
}));
const contextTools = ['get_context_remaining', 'history', 'new_context', 'notes'];

it('keeps empty business tools and Skills empty while retaining context management, and restores a subset', async () => {
  const { home, startClient, removeHome, installTestPlugin } = await nativeRuntimeHome('nano-capabilities-');
  let client: RuntimeClient | undefined;
  let logs = '';
  const root = join(home, 'skills'); await mkdir(join(root, 'local-skill'), { recursive: true });
  await writeFile(join(root, 'local-skill', 'SKILL.md'), '---\nname: local-skill\ndescription: Selected test guidance\n---\nLOCAL_SKILL_BODY');
  const config = { agentId: 'a', knowledge: {memoryMode: 'legacy'}, revision: '1', provider: 'deepseek-official', model: 'deepseek-flash', toolAllowlist: [] as string[],
    skillSelection: { mode: 'explicit_denylist', names: ['local-skill'] }, skillRoots: [{ path: root, source: 'workspace' }], features: { intelligent_ui: false, task_graph: false, memory_curation: false, skill_creation: false, cron_scheduling: false, heartbeat: false } };
  try {
    await installTestPlugin('hang', 'hang.mjs', `export const name = 'hang'; export const inject = ['llm']; export function apply(ctx) { ctx.on('llm/stream', async function* (options) { if (options.signal.aborted) return; await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true })); }); }`);
    client = startClient({ onLog: text => { logs += text; } });
    registerNoopTaskHosts(client);
    await client.rpc.request('initialize', { protocol: 1, agents: [config, { ...config, agentId: 'g', mode: 'global' }, { ...config, agentId: 'b', toolAllowlist: undefined, skillSelection: { mode: 'explicit_denylist', names: [] } }], bindings: [] });
    for (const agentId of ['a', 'b', 'g']) await client.rpc.request('session.ensure', { sessionId: `session-${agentId}`, agentId, revision: '1', ownerId: 'owner', cwd: home });
    const read = (id: string) => client!.rpc.request('session.capabilities', { sessionId: `session-${id}` }) as Promise<{ tools: string[]; skills: { name: string }[]; prompt: unknown }>;
    expect((await read('a')).tools.sort()).toEqual(contextTools);
    expect((await read('g')).tools.sort()).toEqual([...contextTools, 'conversations', 'download_attachment', 'dynamic_mcp', 'events', 'external_credential', 'inbox', 'propose_event_source', 'read_messages', 'read_worker', 'search_messages', 'send_message', 'threads', 'delegate_worker'].sort());
    expect((await read('g')).tools).not.toContain('list_agents');
    expect((await read('g')).tools).not.toContain('interrupt_agent');
    expect((await read('a')).skills).toEqual(platformEntries);
    const catalog = await client.rpc.request('configuration.catalog', { agentId: 'a', cwd: home }) as { tools: { name: string }[]; skills: { name: string }[] };
    expect(catalog.tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['read', 'schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit']));
    expect(catalog.tools.map(tool => tool.name)).not.toContain('schedule_update');
    expect(catalog.tools.map(tool => tool.name)).not.toContain('schedule_delete');
    expect(catalog.tools.map(tool => tool.name)).not.toContain('schedule_run');
    expect(catalog.tools.map(tool => tool.name)).not.toContain('schedule_history');
    const disabledCatalog = await client.rpc.request('configuration.catalog', { config: { ...config, agentId: 'new-agent', features: { task_graph: false, memory_curation: false, skill_creation: false, cron_scheduling: false } }, cwd: home }) as typeof catalog;
    expect(disabledCatalog.tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['task_graph', 'memory', 'skill_manage', 'schedule_create', 'schedule_view', 'schedule_edit']));
    expect(catalog.skills.map(skill => skill.name)).toContain('local-skill');
    const preview = await client.rpc.request('configuration.preview', { config: { ...config, displayName: 'PREVIEW_ONLY_581' }, cwd: home }) as { prompt: string; tools: string[]; skills: unknown[] };
    expect(preview.prompt).toContain('PREVIEW_ONLY_581');
    expect(preview.tools.sort()).toEqual(contextTools);
    expect(preview.skills).toEqual(platformEntries);
    expect(JSON.stringify((await read('a')).prompt)).not.toContain('PREVIEW_ONLY_581');
    expect((await read('b')).tools).toContain('task_graph');
    expect((await read('b')).skills.map(skill => skill.name)).toContain('local-skill');
    await client.rpc.request('configuration.apply', { ...config, revision: '2', toolAllowlist: ['read', 'skill'], skillSelection: { mode: 'explicit_denylist', names: [] } });
    expect((await read('a')).tools.sort()).toEqual([...contextTools, 'read', 'skill'].sort());
    expect((await read('a')).skills.map(skill => skill.name)).toEqual([...platformSkills, 'local-skill']);
    const selectedPreview = await client.rpc.request('configuration.preview', {config:{...config,revision:'2',toolAllowlist:['read','skill'],skillSelection:{mode:'explicit_denylist',names:[]}},cwd:home}) as {tools:string[];skills:{name:string}[]};
    const selected = await read('a');
    expect(selectedPreview.tools.sort()).toEqual((selected.prompt as {tools:{name:string}[]}).tools.map(tool=>tool.name).sort());
    expect(selectedPreview.skills.map(skill=>skill.name)).toEqual(selected.skills.map(skill=>skill.name));

    expect((await read('b')).tools).toContain('task_graph');
    await submitOwnerText(client, 'session-a', 'busy', 'wait');
    await expect.poll(async () => (await client!.rpc.request('session.observe', { sessionId: 'session-a' }) as { status: string }).status).toBe('running');
    let renamed = false;
    const rename = client.rpc.request('configuration.apply', { ...config, revision: '2-renamed', toolAllowlist: ['read', 'skill'], skillSelection: { mode: 'explicit_denylist', names: [] } }).then(() => { renamed = true; });
    void rename.catch(() => {}); // The failure cleanup closes the runtime before a blocked apply can finish.
    await expect.poll(() => renamed, {timeout: 8000}).toBe(true);
    await rename;
    expect((await client.rpc.request('session.observe', {sessionId:'session-a'}) as {status:string}).status).toBe('running');
    expect((await read('a')).tools.sort()).toEqual([...contextTools, 'read', 'skill'].sort());
    let applied = false;
    const pending = client.rpc.request('configuration.apply', { ...config, revision: '3', toolAllowlist: ['write'], displayName: 'AFTER_IDLE_581' }).then(() => { applied = true; });
    await expect.poll(async () => (await read('a')).tools.sort(), {timeout:8000}).toEqual(contextTools);
    expect((await read('a')).skills).toEqual(platformEntries);
    expect(JSON.stringify((await read('a')).prompt)).not.toContain('AFTER_IDLE_581');
    expect(applied).toBe(false);
    await client.rpc.request('session.cancel', { sessionId: 'session-a' }); await pending;
    expect((await read('a')).tools.sort()).toEqual([...contextTools, 'write'].sort());
    expect(JSON.stringify((await read('a')).prompt)).toContain('AFTER_IDLE_581');
    await client.shutdown(); client = undefined;
  } catch (error) { throw new Error(`${String(error)}\n${logs}`, { cause: error }); }
  finally { await removeHome(client, 'SIGKILL'); }
}, 40_000);

it('shadows owner tools in one workspace, constrains actual dispatch, and rebuilds after restart', async () => {
  const { home, startClient, removeHome } = await nativeRuntimeHome('nano-extension-');
  let client: RuntimeClient | undefined;
  let logs = '';
  const global = join(home, 'global.json'); const workspace = join(home, 'workspace.json');
  const ptcHref = JSON.stringify(new URL('../node_modules/@deepseek-ai/dsh-tool-executor-ptc/lib/index.js', import.meta.url).href);
  await writeFile(join(home, 'plugin.mjs'), `import * as PtcExecutor from ${ptcHref};
export const name = 'fixture-tools'; export const inject = ['tools', 'systemPrompt', 'ptcRuntime'];
export function apply(ctx, config) {
  if (config.mode) ctx.plugin(PtcExecutor);
  ctx.tools.register({ name: 'fixture_echo', description: config.value, parameters: { type: 'object', properties: {} },
    output: { schema: {}, render: (_args, value) => value },
    async execute() { return [{ type: 'text', text: config.value }]; } });
}`);
  await writeFile(global, JSON.stringify([{ module: './plugin.mjs', config: { value: 'global' } }]));
  await writeFile(workspace, JSON.stringify([{ module: './plugin.mjs', config: { value: 'workspace', mode: 'both' } }]));
  await writeFile(join(home, 'probe.mjs'), `import { writeFile } from 'node:fs/promises';
export const name = 'fixture-probe'; export const inject = ['tools', 'llm'];
export function apply(ctx) {
  ctx.on('agent/created', ({agent}) => { setTimeout(async () => {
    const signal = new AbortController().signal;
    const modelSelection = agent.model.current() ?? { provider: agent.options.provider ?? 'deepseek-official', model: agent.options.model ?? 'deepseek-flash' };
    const toolSet = await ctx.tools.resolve({ scope: agent, agent, modelSelection, signal });
    const usesPtc = ctx.tools.selectExecutor(agent).describe([]).schemas.some(tool => tool.name === 'run_code');
    const result = usesPtc
      ? (await ctx.tools.executable('fixture_echo', agent, toolSet)?.execute({}, { agent, callId: 'fixture-call', signal }) ?? 'UNKNOWN_TOOL')
      : (await ctx.tools.execute({ calls: [{ type: 'tool-call', id: 'fixture-call', name: 'fixture_echo', arguments: '{}' }], agent, toolSet, signal })).results[0].result;
    toolSet.dispose();
    await writeFile(process.env.DSH_HOME + '/' + agent.id + '.json', JSON.stringify(result));
  }, 0); });
  const seen = new Set();
  ctx.on('llm/stream', async function* (options) {
    const last = options.messages.findLast(message => message.role === 'user' && message.source?.kind === 'user' && 'actorId' in message.source);
    if (seen.has(last.id)) { yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } }; yield { type: 'finish', reason: { kind: 'stop' } }; return; }
    seen.add(last.id);
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: last.id + '-call', name: 'run_code', arguments: JSON.stringify({ description: 'Check selected SDK', code: 'return { echo: await tools.fixture_echo({}), missing: typeof tools.read };' }) } };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  });
  ctx.on('tools/result', (exec, result) => { if (exec.name === 'run_code') void writeFile(process.env.DSH_HOME + '/' + exec.agent.id + '.ptc.json', JSON.stringify(result)); });
}`);
  const agents = [
    { agentId: 'a', knowledge: {memoryMode: 'legacy'}, revision: '1', provider: 'deepseek-official', model: 'deepseek-flash', toolAllowlist: ['fixture_echo'], extensions: { global, workspace } },
    { agentId: 'b', knowledge: {memoryMode: 'legacy'}, revision: '1', provider: 'deepseek-official', model: 'deepseek-flash', toolAllowlist: ['fixture_echo'], extensions: { global } },
    { agentId: 'c', knowledge: {memoryMode: 'legacy'}, revision: '1', provider: 'deepseek-official', model: 'deepseek-flash', toolAllowlist: [], extensions: { global, workspace } },
  ];
  const bindings = agents.map(agent => ({ sessionId: 'extension-' + agent.agentId, agentId: agent.agentId, revision: '1', ownerId: 'owner', cwd: home }));
  const { readFile } = await import('node:fs/promises');
  try {
    await prepareProfile(home, [{ insert: [{ id: 'fixture-probe', name: join(home, 'probe.mjs') }] }]);
    for (let run = 0; run < 2; run++) {
      client = startClient({ onLog: text => { logs += text; } });
      registerNoopTaskHosts(client);
      await client.rpc.request('initialize', { protocol: 1, agents, bindings: run ? bindings : [] });
      for (const binding of bindings) await client.rpc.request('session.ensure', binding);
      for (const [id, expected] of [['a', 'workspace'], ['b', 'global'], ['c', 'UNKNOWN_TOOL']]) {
        await expect.poll(async () => readFile(join(home, `extension-${id}.json`), 'utf8').catch(() => '')).toContain(expected);
      }
      for (const id of ['a', 'c']) {
        await client.rpc.request('session.submit', { sessionId: 'extension-' + id, inputId: `ptc-${run}-${id}`, mode: 'followup', content: [{ type: 'text', text: 'PTC fixture' }], source: { kind: 'human', actorId: 'owner', channel: 'test', messageId: `ptc-${run}-${id}` } });
        await expect.poll(async () => readFile(join(home, `extension-${id}.ptc.json`), 'utf8').catch(() => '')).not.toBe('');
        await expect.poll(async () => (await client!.rpc.request('session.lookup', { sessionId: 'extension-' + id, inputId: `ptc-${run}-${id}` }) as { terminal?: unknown }).terminal).toBeTruthy();
      }
      const a = JSON.parse(await readFile(join(home, 'extension-a.ptc.json'), 'utf8'));
      expect(a.isError).not.toBe(true);
      expect(JSON.stringify(a)).toContain('workspace');
      expect(JSON.stringify(a)).toContain('undefined');
      const c = JSON.parse(await readFile(join(home, 'extension-c.ptc.json'), 'utf8'));
      expect(c.isError).toBe(true);
      expect(JSON.stringify(c)).toContain('tools.fixture_echo is not a function');
      for (const id of ['a', 'c']) await rm(join(home, `extension-${id}.ptc.json`));
      await client.shutdown(); client = undefined;
      for (const binding of bindings) await rm(join(home, binding.sessionId + '.json'));
    }
  } catch (error) { throw new Error(`${String(error)}\n${logs}`, { cause: error }); }
  finally { await removeHome(client, 'SIGKILL'); }
}, 25_000);

 it('discovers copied skills in the same session while disabled names survive reload', async () => {
  const { home, startClient, removeHome } = await nativeRuntimeHome('nano-skill-import-');
  let client: RuntimeClient | undefined;
  let logs = '';
  const root = join(home, 'skills'); await mkdir(root);
  const writeSkill = async (name: string) => { await mkdir(join(root, name), {recursive:true}); await writeFile(join(root, name, 'SKILL.md'), `---\nname: ${name}\ndescription: Import fixture\n---\nBODY_${name}`); };
  await writeSkill('blocked');
  await writeFile(join(home, 'load.mjs'), `export const name='load'; export const inject=['llm']; export function apply(ctx) { const seen=new Set(); ctx.on('llm/stream', async function* (options) { const last=options.messages.findLast(m=>m.role==='user' && m.content.some(b=>b.type==='text' && ['imported','blocked'].includes(b.text))); if(seen.has(last.id)){yield {type:'block-end',index:0,block:{type:'text',text:'done'}};yield {type:'finish',reason:{kind:'stop'}};return;}seen.add(last.id);const name=last.content.find(b=>b.type==='text').text;yield {type:'block-end',index:0,block:{type:'tool-call',id:last.id+'-load',name:'skill',arguments:JSON.stringify({name})}};yield {type:'finish',reason:{kind:'tool-calls'}}; }); }`);
  const config = {agentId:'a',revision:'1',provider:'deepseek-official',model:'deepseek-flash',toolAllowlist:['skill'],skillSelection:{mode:'explicit_denylist',names:['blocked']},skillRoots:[{path:root,source:'workspace'}]};
  const binding={sessionId:'imports',agentId:'a',revision:'1',ownerId:'owner',cwd:home};
  try {
    await prepareProfile(home,[{insert:[{id:'load',name:join(home,'load.mjs')}]}]);
    for(let restart=0;restart<2;restart++) {
      client=startClient({ onLog:text=>{logs+=text;} });
      registerNoopTaskHosts(client);
      await client.rpc.request('initialize',{protocol:1,agents:[config],bindings:restart?[binding]:[]});
      await client.rpc.request('session.ensure',binding);
      const skills=async()=>((await client!.rpc.request('session.capabilities',{sessionId:'imports'})) as {skills:{name:string}[]}).skills.map(s=>s.name);
      expect(await skills()).not.toContain('blocked');
      await writeSkill('imported');
      await expect.poll(skills,{timeout:10000}).toContain('imported');
      for(const name of ['imported','blocked']) {
        const inputId=`${restart}-${name}`;
        await submitOwnerText(client, 'imports', inputId, name);
        await expect.poll(async()=>((await client!.rpc.request('session.lookup',{sessionId:'imports',inputId})) as {terminal?:unknown}).terminal).toBeTruthy();
        const observed=await client.rpc.request('session.observe',{sessionId:'imports'}) as {events:{type:string;data:{message?:{toolCallId:string;isError?:boolean;content:unknown}}}[]};
        const result=observed.events.findLast(e=>e.type==='tool/result')?.data.message;
        expect(result?.isError, JSON.stringify(result)).toBe(name==='blocked');
        if(name==='imported')expect(JSON.stringify(result?.content)).toContain('BODY_imported');
      }
      await client.shutdown();client=undefined;
    }
  } catch(error){throw new Error(`${String(error)}\n${logs}`,{cause:error});}
  finally { await removeHome(client, 'SIGKILL'); }
},30000);

it('rejects withdrawal during a native tool execution without blocking unrelated capabilities', async () => {
  const { home, startClient, removeHome, installTestPlugin } = await nativeRuntimeHome('nano-capability-busy-');
  let client: RuntimeClient | undefined;
  const config = {agentId: 'busy', revision: '1', workspace: home, provider: 'deepseek-official', model: 'deepseek-flash',
    features: {intelligent_ui: false, task_graph: false, memory_curation: false, skill_creation: false, cron_scheduling: false, heartbeat: false}, toolAllowlist: ['fixture_hold', 'read']};
  try {
    await installTestPlugin('capability-busy', 'fixture.mjs', `import {writeFile,access} from 'node:fs/promises';
export const name='capability-busy'; export const inject=['tools','llm']; export function apply(ctx) {
 ctx.tools.register({name:'fixture_hold',description:'Held operation',parameters:{type:'object',properties:{}},output:{schema:{type:'string'},render:(_args,value)=>[{type:'text',text:value}]},execute:async(_args,exec)=>{
  await writeFile(process.env.DSH_HOME+'/entered','yes');
  while(!exec.signal.aborted){if(await access(process.env.DSH_HOME+'/release').then(()=>true,()=>false))break;await new Promise(resolve=>setTimeout(resolve,20));}
  return 'done';
 }});
 let called=false;ctx.on('llm/stream',async function*(){if(!called){called=true;yield{type:'block-end',index:0,block:{type:'tool-call',id:'hold',name:'fixture_hold',arguments:'{}'}};yield{type:'finish',reason:{kind:'tool-calls'}};}else{yield{type:'block-end',index:0,block:{type:'text',text:'done'}};yield{type:'finish',reason:{kind:'stop'}};}});
}`);
    client = startClient();
    registerNoopTaskHosts(client);
    await client.rpc.request('initialize', {protocol: 1, agents: [config], bindings: []});
    await client.rpc.request('session.ensure', {agentId: 'busy', revision: '1', sessionId: 'busy-session', ownerId: 'owner', cwd: home});
    await submitOwnerText(client, 'busy-session', 'work', 'Execute the selected tool');
    await expect.poll(async () => (await client!.rpc.request('configuration.usage', {agentId:'busy'}) as {busy: unknown[]}).busy).toContainEqual({kind:'tool', name:'fixture_hold'});
    expect(await client.rpc.request('configuration.prepare', {operationId:'withdraw',fingerprint:'2',config:{...config,revision:'2',toolAllowlist:['read']}})).toMatchObject({ready:false,blocks:[{code:'capability_busy',target:{kind:'tool',name:'fixture_hold'}}]});
    expect(await client.rpc.request('configuration.prepare', {operationId:'other',fingerprint:'3',config:{...config,revision:'3',toolAllowlist:['fixture_hold']}})).toMatchObject({ready:true});
    await client.rpc.request('configuration.release', {agentId:'busy',operationId:'other'});
    await writeFile(join(home,'release'),'yes');
    await expect.poll(async () => (await client!.rpc.request('configuration.usage', {agentId:'busy'}) as {busy: unknown[]}).busy).toEqual([]);
    await client.shutdown(); client = undefined;
  } finally { await removeHome(client, 'SIGKILL'); }
}, 30_000);

it('keeps the packaged skill creator loadable across selections without exposing a user replacement or enabling tools', async () => {
  const { home, startClient, removeHome, installTestPlugin } = await nativeRuntimeHome('nano-fixed-skill-');
  let client: RuntimeClient | undefined;
  let logs = '';
  const root = join(home, 'skills');
  const packaged = fileURLToPath(new URL('../../personal-assistant/assets/skills/skill-creator/', import.meta.url));
  const builtin = join(home, 'builtin');
  const packagedBody = (await readFile(join(packaged, 'SKILL.md'), 'utf8')).replaceAll('\r\n', '\n').replace(/^---\n[\s\S]*?\n---\n/, '').trim();
  try {
    // Exercise the distributed asset in an isolated package root, including on a failing run.
    await cp(packaged, join(builtin, 'skill-creator'), {recursive: true});
    for (const [directory, name, body] of [[root, 'skill-creator', 'USER_REPLACEMENT'], [root, 'optional', 'OPTIONAL']]) {
      await mkdir(join(directory, name), {recursive: true});
      await writeFile(join(directory, name, 'SKILL.md'), `---\nname: ${name}\ndescription: Skill selection fixture\n---\n${body}`);
    }
    await installTestPlugin('fixed-skill-probe', 'load.mjs', `export const name='fixed-skill-probe'; export const inject=['llm'];
export function apply(ctx) { const seen=new Set(); ctx.on('llm/stream', async function* (options) {
 const last=options.messages.findLast(m=>m.role==='user' && m.source?.kind==='user');
 if(seen.has(last.id)){yield {type:'block-end',index:0,block:{type:'text',text:'done'}};yield {type:'finish',reason:{kind:'stop'}};return;}
 seen.add(last.id);yield {type:'block-end',index:0,block:{type:'tool-call',id:last.id+'-load',name:'skill',arguments:JSON.stringify({name:'skill-creator'})}};yield {type:'finish',reason:{kind:'tool-calls'}};
}); }`);
    client = startClient({ onLog: text => { logs += text; } });
    registerNoopTaskHosts(client);
    const agents = [['skill-creator', 'optional'], []].map((names, i) => ({
      agentId: `fixed-${i}`, workspace: join(home, `owner-${i}`), revision: '1', provider: 'deepseek-official', model: 'deepseek-flash',
      toolAllowlist: ['skill'], features: {skill_creation: false},
      skillSelection: {mode: 'explicit_denylist' as const, names},
      skillRoots: [{path: root, source: 'workspace'}, {path: builtin, source: 'builtin'}],
    }));
    for (const config of agents) await mkdir(config.workspace, {recursive: true});
    await client.rpc.request('initialize', {protocol: 1, agents, bindings: []});
    for (const config of agents) {
      await mkdir(config.workspace, {recursive: true});
      const sessionId = config.agentId;
      await client.rpc.request('session.ensure', {sessionId, agentId: config.agentId, revision: '1', ownerId: 'owner', cwd: config.workspace});
      const capabilities = await client.rpc.request('session.capabilities', {sessionId}) as {skills: {name: string}[]; tools: string[]};
      const selected = capabilities.skills.map(skill => skill.name);
      expect(selected).toContain('skill-creator');
      expect(selected.includes('optional')).toBe(config.skillSelection.names.length === 0);
      if (config.skillSelection.names.length > 0) expect(selected).toEqual([...platformSkills, 'skill-creator']);
      expect(capabilities.tools).not.toContain('skill_manage');
      const catalog = await client.rpc.request('configuration.catalog', {agentId: config.agentId, cwd: home}) as {skills: {name: string}[]};
      expect(catalog.skills.map(skill => skill.name)).toContain('optional');
      expect(catalog.skills.map(skill => skill.name)).not.toContain('skill-creator');
      await submitOwnerText(client, sessionId, sessionId, 'Load the creator');
      await expect.poll(async () => (await client!.rpc.request('session.lookup', {sessionId, inputId: sessionId}) as {terminal?: unknown}).terminal).toBeTruthy();
      const observed = await client.rpc.request('session.observe', {sessionId}) as {events: {type: string; data: {message?: {isError?: boolean; content: unknown}}}[]};
      const result = observed.events.findLast(event => event.type === 'tool/result')?.data.message;
      expect(result?.isError, JSON.stringify(result)).toBe(false);
      const content = (result?.content as {type: string; text?: string}[]).filter(block => block.type === 'text').map(block => block.text).join('\n');
      expect(content.replaceAll('\r\n', '\n')).toContain(packagedBody);
      expect(content).toContain(join(builtin, 'skill-creator'));
      expect(JSON.stringify(result?.content)).not.toContain('USER_REPLACEMENT');
    }
    await client.shutdown(); client = undefined;
    await expect(readFile(join(builtin, '.usage.json'), 'utf8')).rejects.toMatchObject({code: 'ENOENT'});
  } catch (error) { throw new Error(`${String(error)}\n${logs}`, {cause: error}); }
  finally { await removeHome(client, 'SIGKILL'); }
}, 30_000);

it('reclaims temporary catalog Sessions without adding them to the execution home', async () => {
  const { home, startClient, removeHome } = await nativeRuntimeHome('nano-catalog-lifecycle-');
  let client: RuntimeClient | undefined;
  try {
    await prepareProfile(home);
    client = startClient();
    await client.rpc.request('initialize', {protocol:1, agents:[{agentId:'a',revision:'1',provider:'deepseek-official',model:'deepseek-flash'}], bindings:[]});
    for (let i=0; i<3; i++) await client.rpc.request('configuration.catalog', {agentId:'a',cwd:home});
    const sessions = await readdir(join(home,'sessions'), {recursive:true}).catch(error => {if(error.code==='ENOENT')return [];throw error;});
    expect(sessions.filter(name=>/(^|[/\\])preview-/.test(name))).toEqual([]);
  } finally {
    await removeHome(client, 'SIGKILL');
  }
}, 30_000);

it('computes builtin skill denylist complements only from valid SKILL.md directories', async () => {
  const { home, removeHome } = await nativeRuntimeHome('nano-eval-denylist-');
  try {
    const root = join(home, 'builtin');
    for (const name of ['alpha', 'beta', 'gamma']) {
      await mkdir(join(root, name), { recursive: true });
      await writeFile(join(root, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\n---\n`);
    }
    await mkdir(join(root, 'not-a-skill'), { recursive: true });
    await writeFile(join(root, 'README.md'), 'ignore file');
    expect(denylistExceptBuiltinSkills(root, ['beta'])).toEqual(['alpha', 'gamma']);
    expect(denylistExceptBuiltinSkills(root, [])).toEqual(['alpha', 'beta', 'gamma']);
    expect(denylistExceptBuiltinSkills(join(home, 'missing'), ['beta'])).toEqual([]);
  } finally {
    await removeHome(undefined, 'SIGKILL');
  }
});
