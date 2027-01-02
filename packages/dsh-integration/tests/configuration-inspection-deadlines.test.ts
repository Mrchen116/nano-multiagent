import {mkdir, mkdtemp, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, expect, it} from 'vitest';
import {inspectionTimeouts} from '@nano/product-contracts';
import {definitionsForRole} from '@nano/product-contracts/capabilities';
import {ConfigurationInspector, prepareProfile, RuntimeClient} from '../lib/client.js';
import {defaultStartupIdleMs} from '../lib/configuration-inspector.js';

const cleanups: (()=>Promise<unknown>)[] = [];
afterEach(async()=>{for(const cleanup of cleanups.splice(0).reverse()) await cleanup();});
async function fixture(options: {startupMs?:number; idleMs?:number; preload?:string; productionLimits?:boolean; cancelOnInitialize?:AbortController} = {}) {
  const home = await mkdtemp(join(tmpdir(),'nano-inspection-deadlines-'));
  cleanups.push(()=>rm(home,{recursive:true,force:true}));
  const preload = join(home,'slow-boot.cjs'), root = join(home,'inspections');
  await writeFile(preload,options.preload ?? 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1600)');
  const failures: string[]=[];
  const elapsed: Record<string,number>={};
  const events: {event:string;modules?:number;timeout_reason?:string}[]=[];
  const inspector = new ConfigurationInspector({root,
    ...(!options.productionLimits && {timeoutMs:1200,startupTimeoutMs:options.startupMs ?? 12_000,startupIdleMs:options.idleMs}),
    env:{NODE_OPTIONS:'--require='+JSON.stringify(preload)},onLog:line=>{
      if (line.includes('test.initialize.received')) options.cancelOnInitialize?.abort();
      if(line.startsWith('{"component":"node.configuration-inspector"')) {
        const event=JSON.parse(line);
        events.push(event);
        if(event.event==='inspection.operation_failed') failures.push(event.stage);
        if(typeof event.elapsed_ms==='number') elapsed[event.event]=event.elapsed_ms;
      }
    }});
  cleanups.push(()=>inspector.close());
  const features = Object.fromEntries(definitionsForRole(false,undefined,'single_thread').map(feature=>[feature.key,false]));
  const config = {agentId:'candidate',revision:'1',provider:'deepseek-official',model:'deepseek-flash',features,workspace:home};
  const input = {method:'catalog' as const,cwd:home,config,providers:{}};
  return {home,root,inspector,input,failures,elapsed,events};
}

it.each(['settings','configuration.prepare'] as const)('reserves the full native inspection deadline after cold managed startup through %s',async route=>{
  const preload=`const lock=new Int32Array(new SharedArrayBuffer(4)); Atomics.wait(lock,0,0,1600);
    const fs=require('node:fs'),path=require('node:path'),read=fs.readFileSync;let delayed=false;
    fs.readFileSync=function(file,...args){
      if(!delayed && String(file).endsWith(path.join('.nanoassistant','plugins','package.json'))){delayed=true;Atomics.wait(lock,0,0,1600)}
      return read.call(this,file,...args);
    }; require('node:module').syncBuiltinESMExports();`;
  const {home,root,inspector,input,elapsed,events}=await fixture({preload});
  if(route==='settings') {
    await expect(inspector.inspect(input)).resolves.toMatchObject({tools:expect.any(Array)});
  } else {
    const executionHome=join(home,'execution');
    await prepareProfile(executionHome,[{id:'llm-pi-ai',config:{providers:{}}}],{agentDeletion:true});
    const runtime=new RuntimeClient({home:executionHome,cwd:home,inspector});
    cleanups.push(async()=>{runtime.process.kill('SIGKILL');await runtime.exited;});
    expect(await runtime.rpc.request('runtime.health',{})).toEqual({healthy:true});
    await runtime.rpc.request('initialize',{protocol:1,agents:[],bindings:[],providers:{}});
    // Use a relative absent manifest so configuration.prepare exercises the isolated inspector fallback without triggering an owner plugin.
    await expect(runtime.rpc.request('configuration.prepare',{operationId:'test',fingerprint:'fixture',config:{...input.config,workspace:home,extensions:{workspace:'./absent-manifest.json'}}}))
      .resolves.toMatchObject({ready:true});
  }
  expect(events.some(e=>e.event==='inspection.owner_plugin')).toBe(false);
  expect(elapsed['inspection.done']!-elapsed['inspection.ready']!).toBeGreaterThan(1600);
  await expect.poll(()=>readdir(root)).toEqual([]);
},25_000);

it.each(['workspace manifest','global manifest','Cordis profile'])('enforces the short deadline before a blocking owner plugin in %s',async source=>{
  const {home,root,inspector,input,failures,elapsed,events}=await fixture();
  const manifest=join(home,'plugins.json');
  const plugin=join(home,'blocked.mjs');
  await writeFile(plugin,"export const name='blocked-workspace'; export function apply(){while(true){}}");
  if(source==='Cordis profile'){
    const dir=join(home,'.nanoassistant','plugins');
    await mkdir(dir,{recursive:true}); await writeFile(join(dir,'cordis.patch.yml'),JSON.stringify([{insert:[{id:'blocked',name:plugin}]}]));
  }else await writeFile(manifest,JSON.stringify([{module:'./blocked.mjs'}]));
  const extensions=source==='workspace manifest'?{workspace:manifest}:source==='global manifest'?{global:manifest}:undefined;
  await expect(inspector.inspect({...input,config:{...input.config,extensions}}))
    .rejects.toMatchObject({code:'catalog_timeout'});
  expect(failures).toEqual(['catalog']);
  expect(events.find(e=>e.event==='inspection.operation_failed')?.timeout_reason).toBe('owner_plugin_limit');
  expect(elapsed['inspection.operation_failed']!-elapsed['inspection.ready']!).toBeLessThan(3000);
  expect(await readdir(root)).toEqual([]);
},20_000);

it('includes custom root plugins in the original hard deadline',async()=>{
  const {home,inspector,input,failures,events}=await fixture();
  const plugin=join(home,'extra.mjs');
  await writeFile(plugin,"export const name='extra'; export function apply(){}");
  const profilePatch=[{insert:[{id:'root-plugin',name:plugin}]}];
  await expect(inspector.inspect({...input,profilePatch})).rejects.toMatchObject({code:'catalog_timeout'});
  expect(failures).toEqual(['initialize']);
  expect(events.find(e=>e.event==='inspection.operation_failed')?.timeout_reason).toBe('worker_limit');
},10_000);

it('honors an earlier caller deadline during managed bootstrap',async()=>{
  const {inspector,input,failures,events}=await fixture();
  await expect(inspector.inspect({...input,deadlineAt:Date.now()+500})).rejects.toMatchObject({code:'catalog_timeout'});
  expect(failures).toEqual(['startup']);
  expect(events.find(e=>e.event==='inspection.operation_failed')?.timeout_reason).toBe('request_deadline');
},10_000);

it('fails a stalled managed bootstrap without waiting for its hard limit',async()=>{
  const {inspector,input,events}=await fixture({idleMs:400});
  await expect(inspector.inspect(input)).rejects.toMatchObject({code:'catalog_timeout'});
  expect(events.find(e=>e.event==='inspection.operation_failed')).toMatchObject({timeout_reason:'startup_stalled',modules:0});
},10_000);

it.each(['ready','hard cap','node catalog'])('counts real file loads through a slow bootstrap and respects %s',async outcome=>{
  // Slow real module reads while leaving the DSH launcher, load results and transport intact.
  const preload=`const start=performance.now(),lock=new Int32Array(new SharedArrayBuffer(4));
    require('node:module').registerHooks({load(url,ctx,next){
      if(url.startsWith('file:') && performance.now()-start<8000) Atomics.wait(lock,0,0,30);
      return next(url,ctx);
    }});`;
  const nodeCatalog=outcome==='node catalog';
  const {inspector,input,events,elapsed}=await fixture({preload,idleMs:6500,startupMs:outcome==='ready'?16_000:7500,productionLimits:nodeCatalog});
  if(outcome!=='hard cap') {
    await expect(inspector.inspect({...input,nodeCatalog})).resolves.toMatchObject({tools:expect.any(Array)});
    expect(events.find(e=>e.event==='inspection.loaded')?.modules).toBeGreaterThan(100);
    expect(elapsed['inspection.loaded']).toBeGreaterThan(6500);
  } else {
    await expect(inspector.inspect(input)).rejects.toMatchObject({code:'catalog_timeout'});
    const failure=events.find(e=>e.event==='inspection.operation_failed');
    expect(failure?.timeout_reason).toBe('startup_limit');
    expect(failure?.modules).toBeGreaterThan(0);
  }
},25_000);

function initializeDelayPreload(delayMs: number): string {
  return `const lock = new Int32Array(new SharedArrayBuffer(4));
    const origEmit = process.stdin.emit.bind(process.stdin);
    let buf = '', delayed = false;
    process.stdin.emit = function(event, ...args) {
      if (!delayed && event === 'data') {
        buf += String(args[0]);
        if (buf.includes('"method":"initialize"')) {
          delayed = true;
          require('node:fs').writeSync(2, 'test.initialize.received');
          Atomics.wait(lock, 0, 0, ${delayMs});
        }
      }
      return origEmit(event, ...args);
    };`;
}

it('uses 60s startup silence budget on Windows while keeping POSIX at workerMs', () => {
  expect(defaultStartupIdleMs(true, 30_000)).toBe(60_000);
  expect(defaultStartupIdleMs(false, 12_000)).toBe(12_000);
});

// The real loader reports progress every 5s. Use the shorter managed POSIX budgets on both
// hosts so a cold worker can report before idle expiry and initialize must outlast that window.
const {startupMs, workerMs: idleMs} = inspectionTimeouts(false);

async function delayedInitialize(delayMs: number, cancelOnInitialize?: AbortController) {
  const f = await fixture({preload: initializeDelayPreload(delayMs), idleMs, startupMs, cancelOnInitialize});
  async function expectReleased() {
    await expect.poll(() => f.events.some(e => e.event === 'inspection.released'), {timeout: 3000}).toBe(true);
    expect(f.events.some(e => e.event === 'cleanup.done')).toBe(true);
    expect(await readdir(f.root)).toEqual([]);
    console.info('inspection timings (ms)', f.elapsed);
  }
  return {...f, expectReleased};
}

it('lets slow initialize exceed startupIdleMs within startupMs without false startup_stalled', async () => {
  const {inspector, input, events, elapsed, expectReleased} = await delayedInitialize(idleMs + 1000);
  await expect(inspector.inspect(input)).resolves.toMatchObject({tools: expect.any(Array)});
  expect(elapsed['inspection.ready']! - elapsed['inspection.loaded']!).toBeGreaterThan(idleMs);
  expect(elapsed['inspection.ready']).toBeLessThan(startupMs);
  expect(events.some(e => e.event === 'inspection.operation_failed')).toBe(false);
  await expectReleased();
}, 25_000);

it('bounds initialize by startup_limit instead of startup_stalled when initialize hangs', async () => {
  const {inspector, input, events, elapsed, expectReleased} = await delayedInitialize(startupMs + 1000);
  await expect(inspector.inspect(input)).rejects.toMatchObject({code: 'catalog_timeout'});
  const failure = events.find(e => e.event === 'inspection.operation_failed');
  expect(failure).toMatchObject({stage: 'initialize', timeout_reason: 'startup_limit'});
  const failedAt = elapsed['inspection.operation_failed']!;
  expect(failedAt - elapsed['inspection.loaded']!).toBeGreaterThan(idleMs);
  // The hard cap starts before launch, not at the health reply. Allow timer dispatch jitter.
  expect(failedAt).toBeGreaterThanOrEqual(startupMs - 50);
  expect(failedAt).toBeLessThan(startupMs + 1000);
  await expectReleased();
}, 25_000);

it('cancels after the real worker receives initialize and reclaims its home', async () => {
  const controller = new AbortController();
  const {inspector, input, events, expectReleased} = await delayedInitialize(startupMs + 1000, controller);
  await expect(inspector.inspect(input, controller.signal)).rejects.toMatchObject({code: 'catalog_cancelled'});
  await expectReleased();
  expect(events.find(e => e.event === 'inspection.operation_failed')).toMatchObject({
    stage: 'initialize', code: 'catalog_cancelled',
  });
  expect(events.some(e => e.event === 'inspection.ready')).toBe(false);
}, 25_000);
