import { createServer } from 'node:http';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { beginAnthropicReply } from '../../../scripts/fixtures/anthropic-test-wire.mjs';
import { buildProviderPatches, prepareProfile, type RuntimeClient } from '../lib/client.js';
import { nativeRuntimeHome } from './helpers/native-runtime-home.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';
import { submitOwnerText } from './helpers/native-session.js';

it('continues an old official chat and its saved fork, and restores or removes its two owned credentials', async () => {
  const { home, startClient, removeHome } = await nativeRuntimeHome('nano-deepseek-');
  const wire: {key?: string; body: any}[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    if (req.url === '/models') {
      res.writeHead(200, {'content-type': 'application/json'});
      res.end(JSON.stringify({data:[{id:model, name:'Pro', context_window:1048576, max_output_tokens:256000,
        client_requirements:{'deepseek-harness':{min_version:'0.3.0'}}, api_capabilities:{anthropic_messages:{}}}]}));
      return;
    }
    const body = JSON.parse(raw);
    if (req.url?.endsWith('/chat/completions')) {
      res.writeHead(200, {'content-type': 'text/event-stream'});
      for (const delta of [{content: 'EARLIER_ANSWER'}, {}]) {
        res.write('data: ' + JSON.stringify({id: 'old', object: 'chat.completion.chunk', model: body.model, created: 1,
          choices: [{index: 0, delta, finish_reason: delta.content ? null : 'stop'}]}) + '\n\n');
      }
      res.end('data: [DONE]\n\n');
      return;
    }
    wire.push({key: req.headers['x-api-key'] as string, body});
    const response = beginAnthropicReply(res, 'ready-'+wire.length, {model: body.model});
    response.text('READY', true);
    response.finish('end_turn', 4);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + (server.address() as {port:number}).port;
  // Preserve the official-origin hooks. Capture the final serialized payload on loopback.
  const preload = join(home,'capture.cjs');
  await writeFile(preload, `
    const send = globalThis.fetch;
    globalThis.fetch = (input,init) => {
      const endpoint = new URL(input?.url ?? input);
      if (endpoint.origin === '${url}') return send(input,init);
      if (endpoint.origin !== 'https://api.deepseek.com') throw new Error('Unexpected test destination');
      const target = '${url}' + endpoint.pathname + endpoint.search;
      return send(input?.url ? new Request(target,input) : target,init);
    };
  `);
  const provider = 'deepseek-official', model = 'deepseek-v4-pro', sessionId = 'old-chat';
  const models = [{id:model}];
  const profiles = {[provider]:{legacyDeepSeek:true,models:[{id:model,maxTokens:512}]}};
  const binding = {agentId:'a',revision:'1',ownerId:'owner',cwd:home,sessionId};
  let client: RuntimeClient | undefined;
  const start = async (name: string, providers: Record<string,unknown>) => {
    await prepareProfile(home, buildProviderPatches(providers));
    client = startClient({env:{NODE_OPTIONS:'--require='+JSON.stringify(preload),DEEPSEEK_BASE_URL:'https://api.deepseek.com',DEEPSEEK_API_KEY:'inherited-not-managed'}});
    registerNoopTaskHosts(client);
    await client.rpc.request('initialize', {protocol:1,providers,agents:[{
      agentId:'a',revision:'1',workspace:home,provider:name,model,toolAllowlist:[],
    }],bindings:[binding]});
    await client.rpc.request('session.ensure', binding);
    return client.rpc;
  };
  const submit = async (session: string, id: string) => {
    await submitOwnerText(client!, session, id, id);
    await expect.poll(async () => (await client!.rpc.request('session.lookup',{sessionId:session,inputId:id}) as any).terminal)
      .toBeTruthy();
  };
  try {
    const old = {deepseek:{api:'openai-completions',baseURL:url,models}};
    const earlier = await start('deepseek',old);
    await earlier.request('model.setup.stage',{id:'before',provider:'deepseek',providers:old,api_key:'legacy-only'});
    await earlier.request('model.setup.finish',{commit:true});
    await submit(sessionId,'PREVIOUS_TURN');
    const events = (await earlier.request('session.observe',{sessionId}) as any).events;
    const messageId = events.findLast((e:any)=>e.type==='assistant/message').data.message.id;
    await client!.shutdown();
    let rpc = await start(provider,profiles);
    const file = join(home,'.credentials.yaml');
    if (process.platform !== 'win32') {
      expect((await stat(file)).mode & 0o777).toBe(0o600);
    }
    const credential = () => rpc.request('model.setup.credential',{provider});
    const key = {kind:'api-key',key:'legacy-only'};
    expect(await credential()).toEqual({record:key,legacyRecord:key});
    await submit(sessionId,'AFTER_UPGRADE');
    expect(JSON.stringify(wire[0]?.body.messages)).toContain('EARLIER_ANSWER');
    expect(wire[0]).toMatchObject({key:'legacy-only',body:{max_tokens:512,thinking:{type:'enabled'},output_config:{effort:'high'}}});
    const fork = await rpc.request('session.fork',{sessionId,messageId,operationId:'branch-old-turn'}) as {sessionId:string};
    await submit(fork.sessionId,'FORK_OF_OLD');
    expect(wire.at(-1)?.key).toBe('legacy-only');
    expect(wire.at(-1)?.body.max_tokens).toBe(512);
    const reviseLimit = async (maxTokens?:number) => {
      await rpc.request('model.setup.stage',{id:'budget-'+maxTokens,provider,
        providers:{[provider]:{...profiles[provider],models:[{id:model,maxTokens}]}}});
      await rpc.request('model.setup.finish',{commit:true});
      for (const target of [sessionId, fork.sessionId]) {
        const id='REPLY_'+(maxTokens ?? 'DEFAULT')+'_'+target;
        await submit(target,id);
        expect(JSON.stringify(wire.at(-1)?.body.messages)).toContain(id);
        expect(wire.at(-1)?.body.max_tokens).toBe(maxTokens ?? 256000);
      }
    };
    await reviseLimit(1024);
    await reviseLimit();
    await reviseLimit(512);
    for (const effort of ['low','off','max','high']) {
      expect(await rpc.request('session.command',{sessionId,id:effort,action:'effort',argument:effort})).toMatchObject({success:true});
      await submit(sessionId,'USE_'+effort);
      expect(wire.at(-1)?.body.thinking.type).toBe(effort === 'off' ? 'disabled' : 'enabled');
      expect(wire.at(-1)?.body.output_config?.effort).toBe(effort === 'off' ? undefined : effort);
    }
    for (const request of wire) {
      expect(Object.keys(request.body)).not.toContain('dsh_session_log');
      expect(Object.keys(request.body)).not.toContain('dsh_plugin_packages');
    }
    const setOverrides = async (overrides: Record<string,string>) => {
      await rpc.request('model.setup.stage',{id:'manual',provider,
        providers:{[provider]:{...profiles[provider],effortOverrides:{[model]:overrides}}}});
      await rpc.request('model.setup.finish',{commit:true});
    };
    await setOverrides({medium:'low',high:'max'});
    expect(await rpc.request('session.command',{sessionId,id:'excluded',action:'effort',argument:'low'})).toMatchObject({success:false});
    expect(await rpc.request('session.command',{sessionId,id:'mapped',action:'effort',argument:'medium'})).toMatchObject({success:true});
    await submit(sessionId,'MAPPED_MEDIUM');
    expect(wire.at(-1)?.body.output_config?.effort).toBe('low');
    await setOverrides({});
    expect(await rpc.request('session.command',{sessionId,id:'fixed',action:'effort',argument:'high'})).toMatchObject({success:false});
    await client!.shutdown();
    rpc = await start(provider,{[provider]:{...profiles[provider],effortOverrides:{[model]:{}}}});
    await submit(sessionId,'CONTINUE_FIXED');
    expect(JSON.stringify(wire.at(-1)?.body.messages)).toContain('CONTINUE_FIXED');
    expect(wire.at(-1)?.body.output_config?.effort).toBe('high');
    expect(wire.at(-1)?.body.max_tokens).toBe(512);
    expect(await rpc.request('session.command',{sessionId,id:'still-fixed',action:'effort',argument:'low'})).toMatchObject({success:false});
    await rpc.request('model.setup.stage',{id:'rotate',provider,providers:profiles,api_key:'new-key'});
    expect(await credential()).toMatchObject({record:{key:'new-key'},legacyRecord:{key:'new-key'}});
    await rpc.request('model.setup.finish',{commit:false});
    expect(await credential()).toEqual({record:key,legacyRecord:key});
    await rpc.request('model.setup.stage',{id:'delete',provider,providers:{}});
    await rpc.request('model.setup.finish',{commit:true});
    expect(await credential()).toEqual({record:null});
    expect(await readFile(file,'utf8')).not.toMatch(/legacy-only|inherited-not-managed|new-key/);
    await client!.shutdown();
    // A separately configured proxy keeps its own key across native PA sync,
    // key replacement, cancellation and deletion, including the next boot.
    const mixed = {...old, [provider]:{models}};
    const restored = await start(provider,mixed);
    expect(await restored.request('model.setup.credential',{provider})).toEqual({record:null});
    const proxy = {kind:'api-key',key:'separate-proxy'};
    await restored.request('model.setup.sync',{providers:mixed,records:{deepseek:proxy,[provider]:key}});
    expect(await restored.request('model.setup.snapshot',{})).toEqual({providers:mixed,records:{deepseek:proxy,[provider]:key}});
    await restored.request('model.setup.stage',{id:'cancel-change',provider,providers:mixed,api_key:'other-key'});
    await restored.request('model.setup.finish',{commit:false});
    expect(await restored.request('model.setup.credential',{provider})).toEqual({record:key});
    await restored.request('model.setup.stage',{id:'remove-official',provider,providers:old});
    await restored.request('model.setup.finish',{commit:true});
    await client!.shutdown();
    const cold = await start('deepseek',old);
    expect(await cold.request('model.setup.credential',{provider})).toEqual({record:null});
    expect(await cold.request('model.setup.credential',{provider:'deepseek'})).toEqual({record:proxy});
    await client!.shutdown();
    client = undefined;
  } finally {
    await removeHome(client, 'SIGKILL');
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}, 45_000);

it('keeps a successful legacy fallback and its valid session effort across the provider rename', async () => {
  const { home, startClient, installTestPlugin, removeHome } = await nativeRuntimeHome('nano-old-fallback-');
  const sessionId = 'old-fallback', provider = 'deepseek-official', model = 'deepseek-flash';
  const sticky = { provider: 'deepseek', model: 'deepseek-v4-pro' };
  const sessions = join(home, 'storages', 'nano_model', 'sessions');
  let client: RuntimeClient | undefined;
  try {
    await mkdir(sessions, {recursive: true});
    await writeFile(join(sessions, Buffer.from(sessionId).toString('base64url') + '.json'), JSON.stringify({
      version: 1, record: { revision: '1', chain: JSON.stringify(['deepseek', model, [sticky]]), sticky, effort: 'low' },
    }));
    await installTestPlugin('fallback-route', 'route.mjs', `import {writeFile} from 'node:fs/promises';
      export const name='fallback-route'; export const inject=['llm'];
      export function apply(ctx){ctx.on('llm/stream',async function*({provider,model,reasoningEffort}){
        await writeFile(process.env.DSH_HOME+'/route.json',JSON.stringify({provider,model,reasoningEffort}));
        yield {type:'block-end',index:0,block:{type:'text',text:'OK'}};
        yield {type:'finish',reason:{kind:'stop'}};
      });}`);
    client = startClient({env:{DEEPSEEK_BASE_URL:'http://127.0.0.1:9',DEEPSEEK_API_KEY:''}});
    registerNoopTaskHosts(client);
    const binding = { agentId: 'a', revision: '1', sessionId, cwd: home, ownerId: 'owner' };
    await client.rpc.request('initialize', {protocol: 1, bindings: [binding],
      providers: { [provider]: { legacyDeepSeek: true, models: [{id:model}, {id:sticky.model}] } },
      agents: [{agentId:'a', revision:'1', workspace:home, provider, model, modelFallbacks:[{...sticky, provider}]}],
    });
    await client.rpc.request('session.ensure', binding);
    await submitOwnerText(client, sessionId, 'resume', 'continue');
    await expect.poll(() => readFile(join(home, 'route.json'), 'utf8').catch(() => '')).not.toBe('');
    expect(JSON.parse(await readFile(join(home, 'route.json'), 'utf8'))).toEqual({provider, model:sticky.model, reasoningEffort:'low'});
  } finally {
    await removeHome(client, 'shutdown');
  }
});

it('reconciles only managed official keys when a sleeping PA rejoins after service removal', async () => {
  const {home, startClient, removeHome} = await nativeRuntimeHome('nano-pa-model-sync-');
  const provider = 'deepseek-official';
  const profiles = {[provider]:{legacyDeepSeek:true, models:[{id:'deepseek-flash'}]}};
  const primary = {kind:'api-key',key:'synthetic-managed-primary'};
  const legacy = {kind:'api-key',key:'synthetic-owned-legacy'};
  const snapshot = {providers:profiles,records:{[provider]:primary},legacyDeepSeekRecord:legacy};
  const empty = {providers:{},records:{}};
  let client: RuntimeClient | undefined;
  const boot = async () => {
    await prepareProfile(home);
    client = startClient({env:{DEEPSEEK_BASE_URL:'http://127.0.0.1:9',DEEPSEEK_API_KEY:'ambient-fixture'}});
    return client.rpc;
  };
  try {
    const before = await boot();
    await before.request('model.setup.sync',snapshot);
    expect(await before.request('model.setup.snapshot',{})).toEqual(snapshot);
    await client!.shutdown();
    const cold = await boot();
    await cold.request('model.setup.sync',empty);
    expect(await cold.request('model.setup.credential',{provider})).toEqual({record:null});
    expect(await cold.request('model.setup.credential',{provider:'deepseek'})).toEqual({record:null});
    expect(await readFile(join(home,'.credentials.yaml'),'utf8')).not.toMatch(/synthetic-|ambient-fixture/);
    await cold.request('model.setup.restore',{provider,providers:{},record:primary});
    await client!.shutdown();
    const unrelated = await boot();
    await unrelated.request('model.setup.sync',empty);
    expect(await unrelated.request('model.setup.credential',{provider})).toEqual({record:primary});
  } finally {
    await removeHome(client, 'shutdown');
  }
}, 30000);
