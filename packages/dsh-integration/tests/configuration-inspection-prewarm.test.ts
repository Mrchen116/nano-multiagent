import {mkdtemp,mkdir,readFile,readdir,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,expect,it} from 'vitest';
import {definitionsForRole} from '@nano/product-contracts/capabilities';
import {ConfigurationInspector,prepareProfile,RuntimeClient} from '../lib/client.js';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {for (const cleanup of cleanups.splice(0).reverse()) await cleanup();});
const mac = it.runIf(process.platform === 'darwin');

async function fixture(options: {maxWorkers?:number;spareIdleMs?:number} = {}) {
  const dir = await mkdtemp(join(tmpdir(),'nano-inspection-spare-'));
  cleanups.push(() => rm(dir,{recursive:true,force:true}));
  const root = join(dir,'inspections');
  const events: {event:string;worker_pid:number;prewarmed?:boolean}[] = [];
  const env = {NANO_TEST_PROVIDER_KEY:'deferred-test-value'};
  const inspector = new ConfigurationInspector({root,env,...options,onLog:line => {
    if (line.startsWith('{"component":"node.configuration-inspector"')) events.push(JSON.parse(line));
  }});
  cleanups.push(() => inspector.close());
  const providers = {fixture:{api:'openai-completions',baseURL:'http://127.0.0.1:9',apiKeyEnv:'NANO_TEST_PROVIDER_KEY',models:[{id:'test',contextWindow:128000}]}};
  const candidate = async (id:string) => {
    const workspace = join(dir,id);
    await mkdir(workspace);
    const features = Object.fromEntries(definitionsForRole(false,undefined,'single_thread').map(feature => [feature.key,false]));
    return {method:'catalog' as const,cwd:workspace,config:{agentId:id,workspace,features,revision:'1',provider:'fixture',model:'test'},providers};
  };
  const ready = async (count = 1) => {
    await expect.poll(() => events.filter(event => event.event === 'spare.ready').length,{timeout:8000}).toBe(count);
    return events.filter(event => event.event === 'spare.ready').at(-1)!.worker_pid;
  };
  return {dir,root,inspector,events,candidate,ready};
}

mac('consumes a separate single-use stock workspace worker for direct and reverse inspections',async () => {
  const {dir,root,inspector,events,candidate,ready} = await fixture();
  inspector.prewarm();
  inspector.prewarm();
  for (const [index,id] of ['a','b'].entries()) {
    const input = await candidate(id);
    const pid = await ready(index + 1);
    expect(inspector.metrics().preview_active).toBe(0);
    const [home] = await readdir(root);
    const patch = await readFile(join(root,home!,'profiles','nano','cordis.patch.yml'),'utf8');
    expect(patch).not.toContain('fixture');
    const config = input.config;
    if (index === 0) {
      await expect(inspector.inspect({...input,config,freshDefaultWorkspace:true})).resolves.toMatchObject({tools:expect.any(Array)});
    } else {
      // Submit crosses the execution partition's reverse RPC with the persisted provider patch.
      const home = join(dir,'execution');
      await prepareProfile(home,[{id:'llm-pi-ai',config:{providers:input.providers}}],{agentDeletion:true});
      const runtime = new RuntimeClient({home,cwd:dir,inspector});
      cleanups.push(async () => {runtime.process.kill('SIGKILL');await runtime.exited;});
      await runtime.rpc.request('initialize',{protocol:1,agents:[],bindings:[],providers:input.providers});
      await expect(runtime.rpc.request('configuration.prepare',{operationId:'creation',fingerprint:'b-1',config,freshDefaultWorkspace:true}))
        .resolves.toMatchObject({ready:true});
    }
    expect(() => process.kill(pid,0)).toThrow();
  }
  const starts = events.filter(event => event.event === 'inspection.start');
  expect(starts.map(event => event.prewarmed)).toEqual([true,true]);
  expect(new Set(starts.map(event => event.worker_pid)).size).toBe(2);
  await inspector.close();
  expect(await readdir(root)).toEqual([]);
},25_000);

it('preserves native workspace and layered credentials when a user plugin is present',async () => {
  const {dir,root,inspector,events,candidate,ready} = await fixture();
  const manifest = join(dir,'plugins.json'), marker = join(dir,'plugin-observation');
  await writeFile(manifest,JSON.stringify([{module:'./probe.mjs'}]));
  await writeFile(join(dir,'probe.mjs'),`import {writeFileSync} from 'node:fs';
    export const name='native-credential-probe';
    export async function apply(ctx) {
      const inherited=await ctx.credentials.resolve('NANO_TEST_PROVIDER_KEY');
      const project=await ctx.credentials.resolve('NANO_TEST_WORKSPACE_KEY');
      writeFileSync(${JSON.stringify(marker)},JSON.stringify([ctx.profileContext.cwd,inherited?.value,project?.value]));
    }`);
  if (process.platform === 'darwin') { inspector.prewarm(); await ready(); }
  const input=await candidate('custom-env');
  // Even with an empty new workspace an owner can declare a sibling relative manifest.
  await inspector.inspect({...input,config:{...input.config,extensions:{global:'../plugins.json'}},freshDefaultWorkspace:true});
  expect(JSON.parse(await readFile(marker,'utf8'))).toEqual([await realpath(input.cwd),'deferred-test-value',null]);
  await writeFile(join(input.cwd,'.env'),'NANO_TEST_WORKSPACE_KEY=workspace-only\n');
  for (const witness of [undefined,true] as const) {
    await rm(marker,{force:true});
    await inspector.inspect({...input,config:{...input.config,extensions:{global:manifest}},freshDefaultWorkspace:witness});
    expect(JSON.parse(await readFile(marker,'utf8'))).toEqual([await realpath(input.cwd),'deferred-test-value','workspace-only']);
  }
  expect(events.filter(event => event.event === 'inspection.start').map(event => event.prewarmed)).toEqual([false,false,false]);
  await inspector.close(); expect(await readdir(root)).toEqual([]);
},25_000);

mac('admits both concurrent cold requests by reclaiming the spare before occupying its slot',async () => {
  const {dir,root,inspector,events,candidate,ready} = await fixture({maxWorkers:2});
  inspector.prewarm();
  const pid = await ready();
  const custom = await candidate('custom'), preview = await candidate('preview');
  const marker = join(dir,'root-plugin-loaded');
  const plugin = join(dir,'custom.mjs');
  await writeFile(plugin,`import {writeFileSync} from 'node:fs';export const name='custom';export function apply(){writeFileSync(${JSON.stringify(marker)},'yes')}`);
  const calls = [
    inspector.inspect({...custom,freshDefaultWorkspace:true,profilePatch:[{insert:[{id:'custom',name:plugin}]}]}),
    inspector.inspect({...preview,method:'preview',freshDefaultWorkspace:true}),
  ];
  expect(inspector.metrics().preview_active).toBe(2);
  const [catalog,prompt] = await Promise.all(calls);
  expect(catalog).toMatchObject({tools:expect.any(Array)});
  expect(prompt).toMatchObject({prompt:expect.any(String)});
  expect(await readFile(marker,'utf8')).toBe('yes');
  expect(events.filter(event => event.event === 'inspection.start').map(event => event.prewarmed)).toEqual([false,false]);
  expect(() => process.kill(pid,0)).toThrow();
  expect(await readdir(root)).toEqual([]);
},25_000);

mac('reclaims invalidated, expired, and timed-out spares, including shutdown during startup',async () => {
  const {root,inspector,candidate,ready} = await fixture({maxWorkers:1});
  inspector.prewarm();
  await ready();
  inspector.invalidate();
  await expect.poll(() => readdir(root)).toEqual([]);
  inspector.prewarm();
  await ready(2);
  await expect(inspector.inspect({...await candidate('expired'),freshDefaultWorkspace:true,deadlineAt:Date.now()-1}))
    .rejects.toMatchObject({code:'catalog_timeout'});
  expect(await readdir(root)).toEqual([]);
  inspector.prewarm();
  await inspector.close();
  expect(await readdir(root)).toEqual([]);

  const short = await fixture({spareIdleMs:150});
  short.inspector.prewarm();
  await expect.poll(() => readdir(short.root).catch(()=>[]),{interval:10}).toHaveLength(1);
  await expect.poll(() => readdir(short.root),{timeout:3000}).toEqual([]);
  expect(short.inspector.metrics().preview_active).toBe(0);
},20_000);
