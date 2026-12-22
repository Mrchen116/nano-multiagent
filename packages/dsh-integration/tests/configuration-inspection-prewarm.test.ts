import {mkdtemp,mkdir,readFile,readdir,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,expect,it} from 'vitest';
import {definitionsForRole} from '@nano/product-contracts/capabilities';
import {ConfigurationInspector,prepareProfile,RuntimeClient} from '../lib/client.js';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {for (const cleanup of cleanups.splice(0).reverse()) await cleanup();});

async function fixture(options: {maxWorkers?:number} = {}) {
  const dir = await mkdtemp(join(tmpdir(),'nano-inspection-ondemand-'));
  cleanups.push(() => rm(dir,{recursive:true,force:true}));
  const root = join(dir,'inspections');
  const events: {event:string;worker_pid?:number}[] = [];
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
  return {dir,root,inspector,events,candidate};
}

it('executes standard and .env workspace configuration.prepare in resident runtime with zero inspector spawns',async () => {
  const {dir,root,inspector,events,candidate} = await fixture();
  const home = join(dir,'execution');
  const input = await candidate('env-resident');
  await writeFile(join(input.cwd,'.env'),'NANO_TEST_WORKSPACE_KEY=workspace-only\n');
  await prepareProfile(home,[{id:'llm-pi-ai',config:{providers:input.providers}}],{agentDeletion:true});
  const runtime = new RuntimeClient({home,cwd:dir,inspector,env:{NANO_TEST_PROVIDER_KEY:'deferred-test-value'}});
  cleanups.push(async () => {runtime.process.kill('SIGKILL');await runtime.exited;});
  await runtime.rpc.request('initialize',{protocol:1,agents:[],bindings:[],providers:input.providers});
  await expect(runtime.rpc.request('configuration.prepare',{
    operationId:'creation',
    fingerprint:'env-resident-1',
    config:input.config,
    freshDefaultWorkspace:true,
  })).resolves.toMatchObject({ready:true});
  expect(events).toEqual([]);
  await inspector.close();
  expect(await readdir(root).catch(()=>[])).toEqual([]);
},25_000);

it('preserves native workspace and layered credentials when a user plugin is present',async () => {
  const {dir,root,inspector,events,candidate} = await fixture();
  const manifest = join(dir,'plugins.json'), marker = join(dir,'plugin-observation');
  await writeFile(manifest,JSON.stringify([{module:'./probe.mjs'}]));
  await writeFile(join(dir,'probe.mjs'),`import {realpathSync, writeFileSync} from 'node:fs';
    export const name='native-credential-probe';
    export async function apply(ctx) {
      const inherited=await ctx.credentials.resolve('NANO_TEST_PROVIDER_KEY');
      const project=await ctx.credentials.resolve('NANO_TEST_WORKSPACE_KEY');
      writeFileSync(${JSON.stringify(marker)},JSON.stringify([realpathSync.native(ctx.profileContext.cwd),inherited?.value,project?.value]));
    }`);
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
  expect(events.filter(event => event.event === 'inspection.start')).toHaveLength(3);
  expect(events.some(event => event.event.startsWith('spare.'))).toBe(false);
  await inspector.close();
  expect(await readdir(root)).toEqual([]);
},25_000);

it('runs concurrent isolated custom-plugin catalog and prompt preview inspections cleanly without spare workers',async () => {
  const {dir,root,inspector,events,candidate} = await fixture({maxWorkers:2});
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
  expect(events.filter(event => event.event === 'inspection.start')).toHaveLength(2);
  expect(events.some(event => event.event.startsWith('spare.'))).toBe(false);
  await inspector.close();
  expect(await readdir(root)).toEqual([]);
},25_000);
