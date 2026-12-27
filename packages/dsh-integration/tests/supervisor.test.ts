import {createServer} from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { inspectionTimeouts } from '@nano/product-contracts';
import { prepareProfile, RuntimeSupervisor } from '../src/client.js';
import {terminateRuntimeTree} from '../src/runtime-health.js';

it('keeps the node port stable across a runtime crash and recovers persisted input without replay', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-supervisor-'));
  const binding = { sessionId: 'recover', agentId: 'test', revision: '1', ownerId: 'owner', cwd: join(home, 'workspace') };
  let recovered!: () => void;
  const restarted = new Promise<void>(resolve => { recovered = resolve; });
  let generations = 0;
  const supervisor = new RuntimeSupervisor({ home, cwd: home,
    initialize: async rpc => {
      await rpc.request('initialize', { protocol: 1, agents: [{ agentId: 'test', revision: '1', provider: 'deepseek-official', model: 'deepseek-flash' }], bindings: [binding] });
      await rpc.request('session.ensure', binding);
    },
    onReady: async () => { if (++generations === 2) recovered(); },
    onError: () => {},
  });
  try {
    await prepareProfile(home);
    await supervisor.start();
    const pid = supervisor.process!.pid;
    await supervisor.request('session.submit', { sessionId: 'recover', inputId: 'one', mode: 'inject',
      content: [{ type: 'text', text: 'retained' }], source: { kind: 'system', actorId: 'owner', channel: 'test', messageId: 'one' } });
    supervisor.process!.kill('SIGKILL');
    await restarted;
    expect(supervisor.process!.pid).not.toBe(pid);
    expect(await supervisor.request('session.lookup', { sessionId: 'recover', inputId: 'one' })).toMatchObject({ accepted: true, pending: true });
  } finally {
    await supervisor.shutdown();
    await rm(home, { recursive: true, force: true });
  }
}, 30_000);

it('reports a cleanup deadline without killing or replacing the shared host', async () => {
  const { writeFile } = await import('node:fs/promises');
  const home=await mkdtemp(join(tmpdir(),'nano-disable-deadline-'));
  const supervisor=new RuntimeSupervisor({home,cwd:home,stopTimeoutMs:200,
    initialize:async rpc=>{await rpc.request('initialize',{protocol:1,agents:[],bindings:[]});},
    onReady:async()=>{},onError:()=>{},
  });
  try {
    await writeFile(join(home,'block.mjs'), `export function apply(ctx){setTimeout(()=>{while(true){}},1500);}`);
    await prepareProfile(home,[{insert:[{id:'block',name:join(home,'block.mjs')}]}]);
    await supervisor.start();
    const pid=supervisor.process!.pid,id=supervisor.processInstanceId;
    await new Promise(resolve=>setTimeout(resolve,1600));
    const started=Date.now();const result=await supervisor.disableAgent('a',2);
    expect(result.confirmed).toBe(false);
    expect(Date.now()-started).toBeLessThan(800);
    expect(supervisor.available).toBe(true);
    expect(supervisor.process!.pid).toBe(pid);expect(supervisor.process!.signalCode).toBeNull();
    expect(await supervisor.disableAgent('a',2)).toEqual(result);
    expect(supervisor.processInstanceId).toBe(id);
  } finally {const closing=supervisor.shutdown().catch(()=>{});supervisor.process?.kill('SIGKILL');await closing;await rm(home,{recursive:true,force:true});}
},10000);

it('recycles a live process with stalled asynchronous FS and retains old and new input identities', async () => {
  const {writeFile} = await import('node:fs/promises');
  const home=await mkdtemp(join(tmpdir(),'nano-fs-stall-'));
  const binding={sessionId:'fs-recover',agentId:'test',revision:'1',ownerId:'owner',cwd:home};
  let generations=0;const errors:string[]=[];const requests:string[]=[];
  const attempts:number[]=[];
  const server=createServer(async(req,res)=>{
    let body='';for await(const chunk of req)body+=chunk;requests.push(body);
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',choices:[{index:0,delta:{role:'assistant',content:'recovered both inputs'},finish_reason:null}]})+'\n\ndata: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',choices:[{index:0,delta:{},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=(server.address() as {port:number}).port;
  const input=(id:string,mode:string)=>({sessionId:binding.sessionId,inputId:id,mode,content:[{type:'text',text:id}],source:{kind:'system',actorId:'owner',channel:'inbox',messageId:id}});
  const supervisor=new RuntimeSupervisor({home,cwd:home,env:{NANO_FS_TEST_KEY:'fixture'},health:{tickMs:25,intervalMs:50,timeoutMs:500,dispatchTimeoutMs:3000},
    terminateTree:async(pid,timeout)=>{
      attempts.push(pid);expect(timeout).toBe(inspectionTimeouts(true).cleanupMs);
      if(attempts.length===1)throw Object.assign(new Error('controlled tree termination timeout'),{killed:true,signal:'SIGTERM'});
      await terminateRuntimeTree(pid,timeout);
    },
    initialize:async rpc=>{await rpc.request('initialize',{protocol:1,agents:[{agentId:'test',revision:'1',provider:'fixture',model:'fixture',toolAllowlist:[],features:{dreaming:false}}],bindings:[binding]});
      await rpc.request('session.ensure',binding);
      if(generations===0){
        await rpc.request('session.submit',input('original-task','inject'));
        // Arm before health monitoring starts. A stat already admitted would legitimately time out.
        await writeFile(join(home,'busy'),'1');
        await expect.poll(()=>readFile(join(home,'busy.started'),'utf8'),{timeout:3000}).toBe('ok');
      }
    },
    onReady:async()=>{generations++;},onError:error=>errors.push(String(error))});
  supervisor.handle('product.task_context.prepare',()=>({messages:[],revoked:[]}));
  supervisor.handle('product.task_context.commit',()=>({confirmed:[]}));
  supervisor.handle('product.task_execution.snapshot',()=>({kind:'quiescent',tasks:[]}));
  try {
    // First a busy JS thread cannot accept a probe. Then an admitted stat stalls
    // while stdio stays responsive. The replacement can read normally.
    await writeFile(join(home,'fs-fixture.mjs'), `import fs from 'node:fs';import fsp from 'node:fs/promises';import {syncBuiltinESMExports} from 'node:module';
      const marker=${JSON.stringify(join(home,'stall'))}; const recovered=fs.existsSync(marker); if(recovered)fs.unlinkSync(marker);
      const busy=${JSON.stringify(join(home,'busy'))};let blocked=false;
      setInterval(()=>{if(!recovered&&!blocked&&fs.existsSync(busy)){blocked=true;fs.writeFileSync(busy+'.started','ok');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,850);fs.writeFileSync(busy+'.done','ok')}},10).unref();
      const stat=fsp.stat; fsp.stat=function(...args){if(!recovered&&fs.existsSync(marker))return new Promise(()=>{});return stat(...args)};syncBuiltinESMExports();export function apply(){}`);
    await prepareProfile(home,[{id:'llm-pi-ai',config:{providers:{fixture:{api:'openai-completions',baseURL:`http://127.0.0.1:${port}/v1`,apiKeyEnv:'NANO_FS_TEST_KEY',models:[{id:'fixture',contextWindow:100000}]}}}},{insert:[{id:'fs-fixture',name:join(home,'fs-fixture.mjs')}]}]);
    await supervisor.start();const pid=supervisor.process!.pid;
    await expect.poll(()=>readFile(join(home,'busy.done'),'utf8').catch(()=>''),{timeout:3000}).toBe('ok');
    expect(attempts).toEqual([]);expect(supervisor.available).toBe(true);
    await writeFile(join(home,'stall'),'1');
    await expect.poll(()=>attempts.length,{timeout:3000}).toBe(1);
    expect(supervisor.process?.exitCode).toBeNull();expect(supervisor.available).toBe(false);
    await expect(supervisor.start()).rejects.toThrow('recycling');
    await expect.poll(()=>generations,{timeout:15000}).toBe(2);
    expect(attempts).toEqual([pid,pid]);
    expect(supervisor.process!.pid).not.toBe(pid);
    expect(errors.some(error=>error.includes('filesystem health'))).toBe(true);
    expect(await supervisor.request('session.lookup',{sessionId:binding.sessionId,inputId:'original-task'})).toMatchObject({accepted:true,pending:true});
    await supervisor.request('session.submit',input('new-inbox','followup'));
    await expect.poll(async()=>{const result:any=await supervisor.request('session.lookup',{sessionId:binding.sessionId,inputId:'new-inbox'});if(result.terminal?.kind==='error')throw new Error(JSON.stringify(result.terminal));return result;},{timeout:10000}).toMatchObject({accepted:true,terminal:{kind:'completed'}});
    expect(requests.some(body=>body.includes('original-task')&&body.includes('new-inbox'))).toBe(true);
  } finally {await supervisor.shutdown();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(home,{recursive:true,force:true});}
},30000);

it.each([0,1,2])('joins pending Windows termination on shutdown across %s failed commands',async failures=>{
  const home=await mkdtemp(join(tmpdir(),'nano-recycle-stop-')),stall=join(home,'stall');
  const killing=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const attempts:number[]=[];let starts=0,unavailable=0;
  const supervisor=new RuntimeSupervisor({home,cwd:home,health:{tickMs:20,intervalMs:30,timeoutMs:150,dispatchTimeoutMs:2500},
    terminateTree:async(pid,timeout)=>{
      attempts.push(pid);killing.resolve();await release.promise;
      if(attempts.length<=failures) throw new Error(`controlled taskkill timeout ${attempts.length}`);
      await terminateRuntimeTree(pid,timeout);
    },
    initialize:async rpc=>{await rpc.request('initialize',{protocol:1,agents:[],bindings:[]});},
    onReady:async()=>{starts++;},onUnavailable:async()=>{unavailable++;},onError:()=>{}});
  try {
    const plugin=join(home,'stall.mjs');
    await writeFile(plugin,`import fs from 'node:fs';import fsp from 'node:fs/promises';import {syncBuiltinESMExports} from 'node:module';
      const stat=fsp.stat;fsp.stat=async(...args)=>{while(fs.existsSync(${JSON.stringify(stall)}))await new Promise(resolve=>setTimeout(resolve,10));return stat(...args);};syncBuiltinESMExports();export function apply(){}`);
    await prepareProfile(home,[{insert:[{id:'stall',name:plugin}]}]); await supervisor.start();
    await writeFile(stall,'');await killing.promise;
    const stopped=supervisor.shutdown();expect(supervisor.shutdown()).toBe(stopped);release.resolve();
    if(failures===2) {
      await expect(stopped).rejects.toThrow('controlled taskkill timeout 2');
      await rm(stall,{force:true});
      await expect.poll(()=>supervisor.process!.exitCode!==null || supervisor.process!.signalCode!==null,{timeout:5000}).toBe(true);
    } else await stopped;
    const pid=supervisor.process!.pid!;
    expect(attempts).toEqual(failures ? [pid,pid] : [pid]);
    expect({starts,unavailable}).toEqual({starts:1,unavailable:1});
    expect(supervisor.process!.exitCode!==null || supervisor.process!.signalCode!==null).toBe(true);
  } finally {
    release.resolve();await rm(stall,{force:true});
    const child=supervisor.process;
    if(child && child.exitCode===null && child.signalCode===null) {
      const exited=new Promise<void>(resolve=>child.once('exit',()=>resolve()));
      const stopped=supervisor.shutdown().catch(()=>{});
      child.kill('SIGKILL');await Promise.all([stopped,exited]);
    }
    await rm(home,{recursive:true,force:true});
  }
},15_000);

it('cleans up a runtime when onReady fails', async () => {
  const home=await mkdtemp(join(tmpdir(),'nano-ready-failed-'));let unavailable=0;
  const supervisor=new RuntimeSupervisor({home,cwd:home,
    initialize:async rpc=>{await rpc.request('initialize',{protocol:1,agents:[],bindings:[]});},
    onReady:async()=>{throw new Error('recovery failed');},onUnavailable:async()=>{unavailable++;},onError:()=>{}});
  try {await prepareProfile(home);await expect(supervisor.start()).rejects.toThrow('recovery failed');expect(supervisor.available).toBe(false);expect(unavailable).toBe(1);expect(supervisor.process!.exitCode!==null||supervisor.process!.signalCode!==null).toBe(true);}
  finally {await supervisor.shutdown();await rm(home,{recursive:true,force:true});}
},15000);


it('records the child exit status when initialization loses its stdio connection', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-dsh-startup-exit-'));
  const preload = join(home, 'exit-before-boot.cjs');
  await writeFile(preload, 'process.exit(73);');
  let log = '';
  const supervisor = new RuntimeSupervisor({
    home, cwd: home, env: {NODE_OPTIONS: '--require=' + JSON.stringify(preload)},
    initialize: async rpc => { await rpc.request('initialize', {protocol: 1, agents: [], bindings: []}); },
    onReady: async () => {}, onError: () => {}, onLog: text => { log += text; },
  });
  try {
    await expect(supervisor.start()).rejects.toThrow(/RPC/);
    expect(supervisor.process!.exitCode).toBe(73);
    const event = log.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line))
      .find(row => row.event === 'dsh.process_exit');
    expect(event).toMatchObject({pid: supervisor.process!.pid, code: 73, signal: null});
  } finally { await supervisor.shutdown(); await rm(home, {recursive: true, force: true}); }
});

it('allows suspend() followed by a fresh start() on the same RuntimeSupervisor while keeping shutdown() terminal', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-dsh-suspend-'));
  let launches = 0;
  const supervisor = new RuntimeSupervisor({
    home, cwd: home,
    initialize: async rpc => { launches++; await rpc.request('initialize', {protocol: 1, agents: [], bindings: []}); },
    onReady: async () => {}, onError: () => {},
  });
  try {
    await prepareProfile(home);
    await supervisor.start();
    const firstPid = supervisor.process!.pid;
    expect(supervisor.available).toBe(true);
    expect(launches).toBe(1);

    await supervisor.suspend();
    expect(supervisor.available).toBe(false);

    await supervisor.start();
    expect(supervisor.available).toBe(true);
    expect(launches).toBe(2);
    expect(supervisor.process!.pid).not.toBe(firstPid);

    await supervisor.shutdown();
    await expect(supervisor.start()).rejects.toThrow('Agent is disabled');
  } finally {
    await supervisor.shutdown().catch(() => {});
    await rm(home, {recursive: true, force: true});
  }
}, 25_000);

it('drains in-flight start() during suspend() and retains ownership if suspend() fails', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-dsh-suspend-race-'));
  let releaseReady!: () => void;
  let onReadyEntered!: () => void;
  const readyEntered = new Promise<void>(resolve => { onReadyEntered = resolve; });
  let readyCalls = 0;
  let failUnavailableOnce = false;
  const supervisor = new RuntimeSupervisor({
    home, cwd: home,
    initialize: async rpc => { await rpc.request('initialize', {protocol: 1, agents: [], bindings: []}); },
    onReady: async () => {
      readyCalls++;
      if (readyCalls === 1) {
        onReadyEntered();
        await new Promise<void>(resolve => { releaseReady = resolve; });
      }
    },
    onUnavailable: async () => {
      if (failUnavailableOnce) {
        failUnavailableOnce = false;
        throw new Error('simulated unavailable failure');
      }
    },
    onError: () => {},
  });
  try {
    await prepareProfile(home);
    const firstStart = supervisor.start();
    await readyEntered;

    // Trigger suspend() while first start() is paused inside onReady(), plus a concurrent start().
    const suspending = supervisor.suspend();
    const secondStart = supervisor.start();
    releaseReady();
    await firstStart.catch(() => {});
    await suspending;
    await secondStart;
    expect(supervisor.available).toBe(true);
    expect(readyCalls).toBe(2);

    // If suspend() throws during stopOwned(), supervisor must NOT clear client/stopping.
    failUnavailableOnce = true;
    await expect(supervisor.suspend()).rejects.toThrow('simulated unavailable failure');
    expect(supervisor.process).toBeDefined();
    await expect(supervisor.start()).rejects.toThrow('Agent is disabled');
    await supervisor.shutdown();
    expect(supervisor.process?.exitCode !== null || supervisor.process?.signalCode !== null).toBe(true);
  } finally {
    await supervisor.shutdown().catch(() => {});
    await rm(home, {recursive: true, force: true});
  }
}, 25_000);
