import { fixtureImport } from './helpers/fixture-import.js';
import {nativeRuntimeHome} from './helpers/native-runtime-home.js';
import {registerNoopTaskHosts} from './helpers/noop-task-hosts.js';
import {ChildProcess, execFileSync, spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtemp, mkdir, stat, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {ConfigurationInspector, prepareProfile, RuntimeClient} from '../lib/client.js';

const cleanups: (()=>Promise<unknown>)[] = [];
afterEach(async()=>{for(const cleanup of cleanups.splice(0).reverse())await cleanup();});
async function fixture(timeoutMs=7000) {
  const home = await mkdtemp(join(tmpdir(),'nano-inspection-test-'));
  cleanups.push(()=>rm(home,{recursive:true,force:true}));
  const root=join(home,'inspections');
  const inspector=new ConfigurationInspector({root,timeoutMs,retryMs:10});
  cleanups.push(()=>inspector.close());
  const input={method:'catalog' as const,cwd:home,config:{agentId:'a',revision:'1',provider:'deepseek-official',model:'deepseek-flash'}};
  return {home,root,inspector,input};
}
async function waitForFile(path:string) {await expect.poll(async()=>readFile(path,'utf8').catch(()=>''),{timeout:5000}).not.toBe('');}

// Reparented exited workers may remain zombies until init reaps them on Linux.
// Only a non-zombie process can still execute or retain the resources we own.
function processAlive(pid: number): boolean {
  if (process.platform==='win32') {
    try { process.kill(pid, 0); return true; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code==='ESRCH') return false;
      throw error;
    }
  }
  try {
    const state = execFileSync('ps', ['-p', String(pid), '-o', 'stat='], {encoding:'utf8'}).trim();
    return state.length > 0 && !state.startsWith('Z');
  } catch (error) {
    if ((error as {status?:number}).status === 1) return false;
    throw error;
  }
}

it('coalesces 30 native checks, lets one waiter cancel, and reclaims every temporary home',async()=>{
  const {root,inspector,input}=await fixture();
  const abort=new AbortController();
  const first=inspector.inspect(input,abort.signal);
  const rejected=expect(first).rejects.toMatchObject({code:'catalog_cancelled'});
  const others=Array.from({length:30},()=>inspector.inspect(input));
  abort.abort();await rejected;
  const results=await Promise.all(others);
  expect(results[0]).toMatchObject({tools:expect.any(Array)});
  expect(results.every(value=>value===results[0])).toBe(true);
  expect(inspector.metrics()).toMatchObject({preview_active:0,catalog_refresh_total:{current:1}});
  await expect.poll(()=>readdir(root)).toEqual([]);
},15000);

describe('live execution runtime', () => {
  let context: Awaited<ReturnType<typeof fixture>>;
  let runtime: RuntimeClient;

  // Cold boot is a precondition. The plugin deadline and both subsequent reads share the test budget.
  beforeEach(async () => {
    context = await fixture(5000);
    const execution = join(context.home, 'execution');
    await prepareProfile(execution);
    runtime = new RuntimeClient({home: execution, cwd: context.home});
    cleanups.push(async () => {runtime.process.kill('SIGKILL'); await runtime.exited;});
    await runtime.rpc.request('initialize', {protocol: 1, agents: [context.input.config], bindings: []});
  }, 15_000);

  it('kills an event-loop-blocked plugin at the deadline, then reads again without restarting the execution runtime',async()=>{
    const {home, root, inspector, input} = context;
    const pid=runtime.process.pid;
    const plugin=join(home,'hang.mjs'),marker=join(home,'entered');
    await writeFile(plugin,`import {writeFileSync} from 'node:fs'; export const name='blocking-fixture'; export function apply(){writeFileSync(${JSON.stringify(marker)},'entered');while(true){}}`);
    const started=Date.now();
    const hung=inspector.inspect({...input,profilePatch:[{insert:[{id:'blocking-fixture',name:plugin}]}]});
    const rejected=expect(hung).rejects.toMatchObject({code:'catalog_timeout'});
    await waitForFile(marker);await rejected;
    expect(Date.now()-started).toBeLessThan(6500);
    expect(await readdir(root)).toEqual([]);
    expect(inspector.metrics().preview_active).toBe(0);
    await expect(inspector.inspect(input)).resolves.toMatchObject({tools:expect.any(Array)});
    await expect(runtime.rpc.request('configuration.catalog',{agentId:'a',cwd:home})).resolves.toMatchObject({tools:expect.any(Array)});
    expect(runtime.process.pid).toBe(pid);expect(runtime.process.exitCode).toBeNull();
  }, 15_000);
});

it('fences an in-flight generation and releases capacity after last-waiter cancellation',async()=>{
  const {home,root,inspector,input}=await fixture();
  const plugin=join(home,'hang.mjs'),marker=join(home,'entered');
  await writeFile(plugin,`import {writeFileSync} from 'node:fs';export const name='blocking-fixture';export function apply(){writeFileSync(${JSON.stringify(marker)},'entered');while(true){}}`);
  const old=inspector.inspect({...input,profilePatch:[{insert:[{id:'blocking-fixture',name:plugin}]}]});
  const rejected=expect(old).rejects.toMatchObject({code:'catalog_cancelled'});
  await waitForFile(marker);inspector.invalidate();
  const next=inspector.inspect(input);
  await rejected;await expect(next).resolves.toMatchObject({tools:expect.any(Array)});
  await expect.poll(()=>readdir(root)).toEqual([]);
  const controller=new AbortController();
  const cancelled=expect(inspector.inspect(input,controller.signal)).rejects.toMatchObject({code:'catalog_cancelled'});
  controller.abort();await cancelled;
  await expect.poll(()=>inspector.metrics().preview_active).toBe(0);
  expect(await readdir(root)).toEqual([]);
},15000);

it('waits for a cancelled same-key worker to release its slot and shares one fresh worker',async()=>{
  const {root,input}=await fixture();
  const started: string[]=[];
  const failures: string[]=[];
  const inspector=new ConfigurationInspector({root,maxWorkers:1,onLog:line=>{
    if(!line.startsWith('{"component":"node.configuration-inspector"')) return;
    const event=JSON.parse(line);
    if(event.event==='inspection.start') started.push(event.refresh_id);
    if(event.event==='inspection.operation_failed') failures.push(event.code);
  }});
  cleanups.push(()=>inspector.close());
  const cancelled=new AbortController();
  const first=expect(inspector.inspect(input,cancelled.signal)).rejects.toMatchObject({code:'catalog_cancelled'});
  await expect.poll(()=>started.length).toBe(1);
  cancelled.abort();
  const queued=new AbortController();
  const dropped=expect(inspector.inspect(input,queued.signal)).rejects.toMatchObject({code:'catalog_cancelled'});
  const replacements=Promise.all([inspector.inspect(input),inspector.inspect(input)]);
  queued.abort();
  await Promise.all([first,dropped]);
  const results=await replacements;
  expect(results[0]).toMatchObject({tools:expect.any(Array)});
  expect(results[1]).toBe(results[0]);
  expect(new Set(started).size).toBe(2);
  expect(failures).toEqual(['catalog_cancelled']);
  await expect.poll(()=>readdir(root)).toEqual([]);
},15000);

it.each(['responsive', 'blocked', 'during cleanup'] as const)('reclaims the inspection group after owner SIGKILL (%s)',async mode=>{
  const {home,root,input}=await fixture();
  const plugin=join(home,'hang.mjs'),marker=join(home,'entered'),ownerFile=join(home,'owner.mjs');
  const release=join(home,'release'), signalled=join(home,'signalled');
  const child=`process.on('SIGTERM',()=>{});require('node:fs').writeFileSync(${JSON.stringify(marker)},String(process.pid));setInterval(()=>{},1000)`;
  const pluginWait={
    responsive:'await new Promise(resolve => setTimeout(resolve, 60_000));',
    blocked:'while (true) {}',
    'during cleanup':`while (!existsSync(${JSON.stringify(release)})) await new Promise(resolve => setTimeout(resolve, 20));`,
  }[mode];
  await writeFile(plugin,`
    import {spawn} from 'node:child_process';
    import {existsSync} from 'node:fs';
    export const name='owner-exit-fixture';
    export async function apply() {
      spawn(process.execPath, ['-e', ${JSON.stringify(child)}], {stdio: 'ignore'});
      ${pluginWait}
    }
  `);
  // Stop between the real tree termination and lease removal, even when Windows
  // uses taskkill instead of signalling a POSIX process group.
  const pauseDuringCleanup=mode==='during cleanup' ? `
    import {writeFileSync} from 'node:fs';
    import fs from 'node:fs/promises';
    import {dirname} from 'node:path';
    import {syncBuiltinESMExports} from 'node:module';
    const pause = () => {
      writeFileSync(${JSON.stringify(signalled)}, 'terminated');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10_000);
    };
    if (process.platform==='win32') {
      const rm = fs.rm;
      fs.rm = (path, options) => {
        if (dirname(path) === ${JSON.stringify(root)}) pause();
        return rm(path, options);
      };
      syncBuiltinESMExports();
    } else {
      const kill = process.kill.bind(process);
      process.kill = (pid, signal) => {
        const sent = kill(pid, signal);
        if (pid < 0) pause();
        return sent;
      };
    }
  ` : '';
  await writeFile(ownerFile,`
    import {ConfigurationInspector} from ${fixtureImport(resolve('packages/dsh-integration/lib/client.js'))};
    ${pauseDuringCleanup}
    const inspector = new ConfigurationInspector({root:${JSON.stringify(root)},timeoutMs:60000});
    await inspector.inspect(${JSON.stringify({...input,profilePatch:[{insert:[{id:'owner-exit-fixture',name:plugin}]}]})});
  `);
  const owner=spawn(process.execPath,[ownerFile],{stdio:['ignore','ignore','inherit']});
  const exited=new Promise(resolve=>owner.once('exit',resolve));
  cleanups.push(async()=>{owner.kill('SIGKILL');await exited;});
  await waitForFile(marker);
  const directories=await readdir(root);
  const leasePath=join(root,directories[0]!,'inspection.json');
  const lease=JSON.parse(await readFile(leasePath,'utf8'));
  const pluginPid=Number(await readFile(marker,'utf8'));
  let reaped=false;
  cleanups.push(async()=>{
    if (reaped) return;
    if (process.platform!=='win32') {
      try { process.kill(-lease.pid,'SIGKILL'); } catch (error) {
        if ((error as NodeJS.ErrnoException).code!=='ESRCH') throw error;
      }
    } else {
      for (const pid of [lease.pid,pluginPid]) if (processAlive(pid)) process.kill(pid,'SIGKILL');
    }
  });
  expect(processAlive(lease.pid)).toBe(true);
  expect(processAlive(pluginPid)).toBe(true);
  if (mode==='during cleanup') {
    await writeFile(release, '');
    await waitForFile(signalled);
    await expect.poll(()=>processAlive(lease.pid),{timeout:3000}).toBe(false);
  }
  owner.kill('SIGKILL');await exited;
  const treeExited=()=>expect.poll(()=>[processAlive(lease.pid), processAlive(pluginPid)],{timeout:3000}).toEqual([false,false]);
  // Only POSIX preloads the owner watchdog. Windows recovers live trees from the lease.
  if (process.platform!=='win32' || mode==='during cleanup') await treeExited();
  expect(JSON.parse(await readFile(leasePath,'utf8'))).toEqual(lease);
  const restarted=new ConfigurationInspector({root});cleanups.push(()=>restarted.close());
  await restarted.initialize();
  await treeExited();
  reaped=true;
  expect(processAlive(lease.pid)).toBe(false);
  expect(await readdir(root)).toEqual([]);
  expect(restarted.metrics().preview_orphan_total).toBe(1);
  await expect(restarted.inspect(input)).resolves.toMatchObject({tools:expect.any(Array)});
},15000);

it('retains an orphan with mismatched process identity and refuses new work',async()=>{
  const {root,inspector,input}=await fixture();const id=randomUUID(),home=join(root,`inspection-${id}-fixture`);
  await mkdir(home,{recursive:true});await writeFile(join(home,'inspection.json'),JSON.stringify({id,pid:process.pid}));
  await expect(inspector.initialize()).rejects.toMatchObject({code:'catalog_cleanup_failed'});
  await expect(inspector.inspect(input)).rejects.toMatchObject({code:'catalog_cleanup_failed'});
  expect(await readdir(root)).toEqual([`inspection-${id}-fixture`]);
});

it('resumes inspections once a retained lease has no live owner',async()=>{
  const {root,inspector,input}=await fixture();
  const unrelated=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
  const exited=new Promise(resolve=>unrelated.once('exit',resolve));
  cleanups.push(async()=>{unrelated.kill();await exited;});
  const id=randomUUID(),home=join(root,`inspection-${id}-fixture`);
  await mkdir(home,{recursive:true});
  await writeFile(join(home,'inspection.json'),JSON.stringify({id,pid:unrelated.pid}));
  await expect(inspector.inspect(input)).rejects.toMatchObject({code:'catalog_cleanup_failed'});
  expect(unrelated.exitCode).toBeNull();
  expect(unrelated.signalCode).toBeNull();
  expect(await readdir(root)).toEqual([`inspection-${id}-fixture`]);
  unrelated.kill();await exited;
  await new Promise(resolve=>setTimeout(resolve,20)); // Let the per-candidate failure cache expire.
  await expect(inspector.inspect(input)).resolves.toMatchObject({tools:expect.any(Array)});
  expect(inspector.metrics().preview_orphan_total).toBe(1);
  await expect.poll(()=>readdir(root)).toEqual([]);
},15000);

it('reclaims a plugin child after the inspection completes',async()=>{
  const {home,root,inspector,input}=await fixture();
  const marker=join(home,'child-pid'),plugin=join(home,'child.mjs');
  const childSource=`import {writeFileSync} from 'node:fs';process.on('SIGTERM',()=>{});writeFileSync(${JSON.stringify(marker)},String(process.pid));setInterval(()=>{},1000);`;
  await writeFile(plugin,`import {execFileSync, spawn} from 'node:child_process';import {access} from 'node:fs/promises';export const name='child-fixture';export async function apply(){spawn(process.execPath,['--input-type=module','-e',${JSON.stringify(childSource)}],{stdio:'ignore'});while(!await access(${JSON.stringify(marker)}).then(()=>true,()=>false))await new Promise(r=>setTimeout(r,10));}`);
  const result=await inspector.inspect({...input,profilePatch:[{insert:[{id:'child-fixture',name:plugin}]}]});
  expect(result).toMatchObject({tools:expect.any(Array)});
  const pid=Number(await readFile(marker,'utf8'));
  cleanups.push(async()=>{try{process.kill(pid,'SIGKILL');}catch{}});
  await expect.poll(()=>processAlive(pid),{timeout:5000}).toBe(false);
  await expect.poll(()=>readdir(root)).toEqual([]);
  expect(inspector.metrics().preview_active).toBe(0);
},15000);

it('recovers a legacy Windows lease after PID reuse without stopping the new process',async()=>{
  const {root,inspector,input}=await fixture();
  const id=randomUUID(),dir=join(root,`inspection-${id}-fixture`);
  await mkdir(dir,{recursive:true});
  const unrelated=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
  const exited=new Promise(resolve=>unrelated.once('exit',resolve));
  cleanups.push(async()=>{unrelated.kill();await exited;});
  const lease=join(dir,'inspection.json');
  await writeFile(lease,JSON.stringify({id,pid:unrelated.pid}));
  const {mtimeMs}=await stat(lease);
  const restarted=new ConfigurationInspector({root});
  cleanups.push(()=>restarted.close());
  // Only simulate Windows process discovery. Keep real leases, liveness probes and catalog workers.
  const platform=Object.getOwnPropertyDescriptor(process,'platform')!;
  // Substitute only this PID's CIM query, without a Unix shell masquerading as powershell.exe.
  let output: string;
  const snapshot=(startMs?:number,children:(number|null)[]=[])=>{
    output=JSON.stringify({command:'conhost.exe',startMs,children});
  };
  const prototype=ChildProcess.prototype as ChildProcess & {spawn(options:{file:string;args:string[]}):number};
  const spawnProcess=prototype.spawn;
  const probe=vi.spyOn(prototype,'spawn').mockImplementation(function(this:ChildProcess,options) {
    if (options.file==='powershell.exe' && options.args.at(-1)?.includes(`ProcessId=${unrelated.pid} OR ParentProcessId=${unrelated.pid}`)) {
      options={...options,file:process.execPath,args:[process.execPath,'-e',`console.log(${JSON.stringify(output)})`]};
    }
    return spawnProcess.call(this,options);
  });
  try {
    Object.defineProperty(process,'platform',{value:'win32'});
    snapshot();
    await expect(inspector.initialize()).rejects.toMatchObject({code:'catalog_cleanup_failed'});
    snapshot(Math.floor(mtimeMs));
    await expect(inspector.inspect(input)).rejects.toMatchObject({code:'catalog_cleanup_failed'});
    expect(await readdir(dir)).toEqual(['inspection.json']);
    const replacement=Math.ceil(mtimeMs)+1000;
    for (const child of [null,replacement-1,replacement]) {
      snapshot(replacement,[child]);
      const retry=new ConfigurationInspector({root});
      cleanups.push(()=>retry.close());
      await expect(retry.initialize()).rejects.toMatchObject({code:'catalog_cleanup_failed'});
      expect(await readdir(dir)).toEqual(['inspection.json']);
    }
    snapshot(replacement,[replacement+1]);
    await restarted.initialize();
  } finally {
    Object.defineProperty(process,'platform',platform);
    probe.mockRestore();
  }
  expect(restarted.metrics().preview_orphan_total).toBe(1);
  await expect(restarted.inspect(input)).resolves.toMatchObject({tools:expect.any(Array)});
  await expect.poll(()=>readdir(root)).toEqual([]);
  expect(processAlive(unrelated.pid!)).toBe(true);
},15000);

describe('configured chat runtime', () => {
  let context: Awaited<ReturnType<typeof fixture>>;
  let client: RuntimeClient;
  let home: string;

  beforeEach(async () => {
    context=await fixture();
    const {root,inspector,input}=context;
    const id=randomUUID(),dir=join(root,`inspection-${id}-fixture`);
    await mkdir(dir,{recursive:true});
    await writeFile(join(dir,'inspection.json'),JSON.stringify({id,pid:process.pid}));
    const runtime=await nativeRuntimeHome('nano-inspection-chat-');
    home=runtime.home;
    cleanups.push(()=>runtime.removeHome(client,'SIGKILL'));
    await runtime.installTestPlugin('chat-fixture','chat.mjs',`
      export const name='chat-fixture';
      export const inject=['llm'];
      export function apply(ctx) {
        ctx.on('llm/stream',async function*(){
          yield {type:'block-end',index:0,block:{type:'text',text:'chat-ok'}};
          yield {type:'finish',reason:{kind:'stop'}};
        });
      }`);
    client=runtime.startClient({inspector});
    registerNoopTaskHosts(client);
    await client.rpc.request('initialize',{protocol:1,agents:[{...input.config,mode:'single_thread'}],bindings:[]});
  }, 15_000);

  it('executes a configured chat turn while the shared inspector refuses catalog recovery',async()=>{
    const {inspector,input}=context;
    await expect(inspector.inspect(input)).rejects.toMatchObject({code:'catalog_cleanup_failed'});
    const sessionId='chat',inputId='question';
    await client.rpc.request('session.ensure',{sessionId,agentId:'a',revision:'1',ownerId:'owner',cwd:home});
    await client.rpc.request('session.submit',{sessionId,inputId,mode:'followup',content:[{type:'text',text:'hello'}],
      source:{kind:'human',actorId:'owner',channel:'test',messageId:inputId}});
    await expect.poll(()=>client.rpc.request('session.lookup',{sessionId,inputId}),{timeout:5000})
      .toMatchObject({accepted:true,terminal:{kind:'completed'}});
    await expect(inspector.inspect(input)).rejects.toMatchObject({code:'catalog_cleanup_failed'});
  },15000);
});

it('waits cleanly for background success release on maxWorkers=1 without catalog_busy or leaks',async()=>{
  const {root,input}=await fixture();
  const inspector=new ConfigurationInspector({root,maxWorkers:1});
  cleanups.push(()=>inspector.close());
  const first=await inspector.inspect(input);
  expect(first).toMatchObject({tools:expect.any(Array)});
  // Immediately issue a same-key follow-up while the first success release may still be draining.
  const second=await inspector.inspect(input);
  expect(second).toMatchObject({tools:expect.any(Array)});
  await inspector.close();
  expect(await readdir(root)).toEqual([]);
  expect(inspector.metrics().preview_active).toBe(0);
},20000);

it('cleans up temporary directory and avoids poisoning future inspections when worker spawn fails without a pid', async () => {
  const {root, inspector, input} = await fixture();
  const missingCwd = join(root, 'definitely-does-not-exist-cwd');
  await expect(inspector.inspect({...input, cwd: missingCwd})).rejects.toThrow();
  expect(await readdir(root)).toEqual([]);
  // Subsequent valid inspection must succeed without catalog_cleanup_failed.
  await expect(inspector.inspect(input)).resolves.toMatchObject({tools: expect.any(Array)});
  await inspector.close();
  expect(await readdir(root)).toEqual([]);
}, 20000);
