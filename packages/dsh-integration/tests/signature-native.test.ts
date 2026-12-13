import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import type {RuntimeClient} from '../lib/client.js';
import {nativeRuntimeHome} from './helpers/native-runtime-home.js';

it('requests a signature without a session or product tools and refuses tool blocks even on stop', async () => {
  const {home,startClient,removeHome,installTestPlugin} = await nativeRuntimeHome('nano-signature-native-');
  let client:RuntimeClient|undefined;
  try {
    const trace = join(home,'input.json');
    await installTestPlugin('signature-fixture','fixture.mjs',`import {writeFile} from 'node:fs/promises';
export const name='signature-fixture';
export const inject=['llm'];
export function apply(ctx){
  let calls=0;
  ctx.on('llm/stream',async function*(input){
    await writeFile(${JSON.stringify(trace)},JSON.stringify(input));
    yield {type:'block-end',index:0,block:{type:'text',text:'Atlas'}};
    if(calls++) yield {type:'block-end',index:1,block:{type:'tool-call',name:'read',id:'tool',arguments:'{}'}};
    yield {type:'finish',reason:{kind:'stop'}};
  });
}`);
    client = startClient();
    const config = {agentId:'a',revision:'1',workspace:home,mode:'global',provider:'deepseek-official',model:'deepseek-flash',
      toolAllowlist:['send_message'],approval:{dangerouslySkipPermissions:true}};
    await client.rpc.request('initialize',{protocol:1,agents:[config],bindings:[]});
    const input = {agentId:'a',revision:'1',system:'Signature',data:JSON.stringify({name:'Atlas',role:'Planning'})};
    await expect(client.rpc.request('configuration.signature',input)).resolves.toEqual({text:'Atlas'});
    const sent = JSON.parse(await readFile(trace,'utf8'));
    expect(sent.messages).toEqual([{role:'user',content:[{type:'text',text:input.data}]}]);
    expect(sent.system).toBe(input.system);
    expect(sent.tools ?? []).toEqual([]);
    await expect(client.rpc.request('configuration.signature',input)).rejects.toThrow('Signature unavailable');
    await expect(client.rpc.request('configuration.signature',{...input,revision:'old'})).rejects.toThrow('Signature unavailable');
  } finally { await removeHome(client,'SIGKILL'); }
},20000);
