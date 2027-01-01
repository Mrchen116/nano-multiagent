import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildProviderPatches, prepareProfile, type RuntimeClient } from '../lib/client.js';
import { nativeRuntimeHome } from './helpers/native-runtime-home.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';
import { submitOwnerText } from './helpers/native-session.js';

it('repairs a retired session effort and its historical fork once, keeping an allowed choice across revisions', async () => {
  const {home,startClient,removeHome}=await nativeRuntimeHome('nano-effort-restore-');
  const file=join(home,'transport.mjs');
  await writeFile(file,`
    import {appendFile} from 'node:fs/promises';
    export const name='effort-recovery-probe'; export const inject=['llm'];
    export function apply(ctx) {
      ctx.on('llm/stream',async function*(request) {
        await appendFile(process.env.DSH_HOME+'/requests',request.reasoningEffort+'\\n');
        yield {type:'block-end',index:0,block:{type:'text',text:'Ready'}};
        yield {type:'finish',reason:{kind:'stop'}};
      });
    }`);
  const sessionId='root';
  let client:RuntimeClient|undefined,branch:string|undefined;
  const start=async(legacy:boolean,revision='1',narrow=false)=>{
    const providers={fixture:{api:'openai-completions',baseURL:'http://127.0.0.1:9/v1',apiKeyEnv:'TEST_KEY',
      ...(narrow&&{effortOverrides:{flash:{medium:'medium',high:'high'}}}),
      models:[{id:'flash',contextWindow:100000,reasoningEfforts:{...(legacy&&{minimal:'minimal'}),low:'low',medium:'medium',high:'high'}}]}};
    const patches=buildProviderPatches(providers);
    expect(patches[0]!.config.providers.fixture).not.toHaveProperty('effortOverrides');
    await prepareProfile(home,[...patches,{insert:[{id:'effort-recovery-probe',name:file}]}]);
    client=startClient({env:{TEST_KEY:'fixture'}});
    registerNoopTaskHosts(client);
    // The native preset is immutable even when the current Agent revision changes.
    const bindings=[sessionId,...(branch?[branch]:[])].map(id=>({sessionId:id,agentId:'a',revision:'1',ownerId:'owner',cwd:home}));
    await client.rpc.request('initialize',{protocol:1,agents:[{agentId:'a',revision,provider:'fixture',model:'flash',workspace:home,
      reasoningEffort:'medium',toolAllowlist:[]}],bindings,providers});
    for(const binding of bindings)await client.rpc.request('session.ensure',binding);
  };
  const send=async(session:string,id:string)=>{
    await submitOwnerText(client!,session,id,id);
    await expect.poll(async()=>await client!.rpc.request('session.lookup',{sessionId:session,inputId:id}))
      .toMatchObject({terminal:{kind:'completed'}});
  };
  const choose=(id:string,argument:string)=>client!.rpc.request('session.command',{sessionId,id,action:'effort',argument});
  const observe=(id:string)=>client!.rpc.request('session.observe',{sessionId:id}) as Promise<{
    events:{type:string;data:any}[]; modelRuns:{effortReset?:{from:string;to?:string}}[]}>;
  try {
    await start(true);
    expect(await choose('old','minimal')).toMatchObject({success:true});
    await send(sessionId,'original');
    const messageId=(await observe(sessionId)).events.findLast(e=>e.type==='assistant/message')!.data.message.id;
    await client!.shutdown();
    await start(false);
    expect(await choose('unavailable','minimal')).toMatchObject({success:false,text:expect.stringContaining('当前为 medium')});
    await send(sessionId,'resume');
    branch=(await client!.rpc.request('session.fork',{sessionId,messageId,operationId:'old-message'}) as {sessionId:string}).sessionId;
    await send(branch,'fork');
    await client!.shutdown();
    await start(false);
    await send(branch,'fork-resume');
    await send(sessionId,'reopen');
    for(const id of [sessionId,branch]){
      const notices=(await observe(id)).modelRuns.flatMap(run=>run.effortReset?[run.effortReset]:[]);
      expect(notices).toEqual([{from:'minimal',to:'medium'}]);
    }
    expect(await choose('supported','low')).toMatchObject({success:true});
    await client!.shutdown();
    await start(false,'2');
    await send(sessionId,'new-revision');
    const reconfigure=async(commit:boolean)=>{
      const models=[{id:'flash',contextWindow:100000,reasoningEfforts:{medium:'medium',high:'high'}}];
      await client!.rpc.request('model.setup.stage',{id:'restrict-'+commit,provider:'fixture',providers:{
        fixture:{api:'openai-completions',baseURL:'http://127.0.0.1:9/v1',apiKeyEnv:'TEST_KEY',models},
      }});
      await client!.rpc.request('model.setup.finish',{commit});
    };
    await reconfigure(false);
    await send(sessionId,'after-rollback');
    await reconfigure(true);
    await send(sessionId,'after-commit');
    expect((await observe(sessionId)).modelRuns.flatMap(run=>run.effortReset?[run.effortReset]:[]))
      .toEqual([{from:'minimal',to:'medium'},{from:'low',to:'medium'}]);
    await client!.shutdown();
    await start(false,'2',true);
    expect(await choose('restricted','low')).toMatchObject({success:false,text:expect.stringContaining('当前为 medium')});
    await send(sessionId,'restricted-revision');
    expect((await readFile(join(home,'requests'),'utf8')).trim().split('\n')).toEqual(['minimal','medium','medium','medium','medium','low','low','medium','medium']);
  } finally {await removeHome(client,'shutdown');}
},30_000);
