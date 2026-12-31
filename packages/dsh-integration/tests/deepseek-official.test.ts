import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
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
  const provider = 'deepseek-official', model = 'deepseek-v4-pro', sessionId = 'old-chat';
  const models = [{id:model}];
  const profiles = {[provider]:{legacyDeepSeek:true,models}};
  const binding = {agentId:'a',revision:'1',ownerId:'owner',cwd:home,sessionId};
  let client: RuntimeClient | undefined;
  const start = async (name: string, providers: Record<string,unknown>) => {
    await prepareProfile(home, buildProviderPatches(providers));
    client = startClient({env:{DEEPSEEK_BASE_URL:url,DEEPSEEK_API_KEY:'inherited-not-managed'}});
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
    const rpc = await start(provider,profiles);
    const file = join(home,'.credentials.yaml');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const credential = () => rpc.request('model.setup.credential',{provider});
    const key = {kind:'api-key',key:'legacy-only'};
    expect(await credential()).toEqual({record:key,legacyRecord:key});
    await submit(sessionId,'AFTER_UPGRADE');
    expect(JSON.stringify(wire[0]?.body.messages)).toContain('EARLIER_ANSWER');
    expect(wire[0]).toMatchObject({key:'legacy-only',body:{thinking:{type:'enabled'},output_config:{effort:'high'}}});
    const fork = await rpc.request('session.fork',{sessionId,messageId,operationId:'branch-old-turn'}) as {sessionId:string};
    await submit(fork.sessionId,'FORK_OF_OLD');
    expect(wire.at(-1)?.key).toBe('legacy-only');
    for (const effort of ['low','off','max','high']) {
      expect(await rpc.request('session.command',{sessionId,id:effort,action:'effort',argument:effort})).toMatchObject({success:true});
      await submit(sessionId,'USE_'+effort);
      expect(wire.at(-1)?.body.thinking.type).toBe(effort === 'off' ? 'disabled' : 'enabled');
      expect(wire.at(-1)?.body.output_config?.effort).toBe(effort === 'off' ? undefined : effort);
    }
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
