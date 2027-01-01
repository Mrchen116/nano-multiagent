import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { NodeConfiguration } from '../src/configuration.js';
import { projectModelCatalog } from '../src/capabilities.js';
import { ModelSetup } from '../src/model-setup.js';
import type { ModelProvider } from '../src/model-types.js';
import { providerProfiles, resolveModelReasoning } from '../src/providers.js';
import { mergeImportedSoloModels } from '../src/solo-bridge.js';
import { registeredDshModelDescriptors } from '../src/worker-models.js';

const official = 'deepseek-official';
const pro = 'deepseek-v4-pro';
const flash = 'gemini-flash-latest';
function service(name: string, id: string, levels?: string[]): ModelProvider {
  return {name, native:true, models:[{id, name:name+'/'+id, ...(levels && {reasoning:{levels}})}]};
}

it('projects current native choices on cold start, re-verification and restart without freezing probe results', async () => {
  const home=await mkdtemp(join(tmpdir(),'native-reasoning-'));
  const path=join(home,'config.yaml');
  const google=service('google',flash,['minimal','low','medium','high']);
  const router=service('openrouter','~google/'+flash,['low','medium','high','xhigh']);
  const current=['low','medium','high'];
  const choices=[current,['minimal','low','medium','high','xhigh']];
  const runtime = {onNotification:()=>()=>{},request:vi.fn(async (method:string)=>method==='model.setup.credential'?{record:null}:{})};
  const probe = vi.fn(async()=>({resolved_models:[{id:flash,reasoning:{levels:current}}]}));
  let setup: ModelSetup | undefined;
  try {
    await writeFile(path,JSON.stringify({node:{node_id:'n',user_id:'u',workspace_base:home},agents:[],
      im_service:{url:'https://im.test',token:'fixture'},llm:{default_model:google.models[0]!.name,providers:[google,router]}}));
    const check = (config:NodeConfiguration) => {
      expect(projectModelCatalog(config.value).models.map(m=>m.reasoning?.levels)).toEqual(choices);
      expect(registeredDshModelDescriptors(config.value).map(m=>m.reasoningEfforts)).toEqual(choices);
      expect(config.runtime({agent_id:'a',workspace_root:home}).reasoningEffort).toBe('medium');
      expect(()=>config.runtime({agent_id:'a',workspace_root:home,reasoning_effort:'minimal'})).toThrow(/Unsupported/);
    };
    const config=await NodeConfiguration.read(path);
    check(config);
    setup=new ModelSetup(config,runtime,probe);
    const saved=await setup.handle({action:'status'});
    expect(saved.services.map(s=>s.models[0]?.reasoning?.levels)).toEqual(choices);
    expect(saved.services[0]?.models[0]?.legacy_reasoning).toBe(true);
    await setup.handle({action:'save',revision:config.modelRevision,provider:'google',api_key:'fixture-key',models:[{id:flash}]});
    await expect.poll(async()=>(await setup!.handle({action:'status'})).operation?.state).toBe('succeeded');
    expect(probe).toHaveBeenCalledOnce();
    expect(config.value.llm.providers[0]!.models[0]!.reasoning).toBeUndefined();
    check(await NodeConfiguration.read(path));
    probe.mockResolvedValueOnce({resolved_models:[{id:flash,reasoning:{levels:['low','high']}}]});
    await setup.handle({action:'save',revision:config.modelRevision,provider:'google',api_key:'rotated-key',models:[{id:flash}]});
    await expect.poll(async()=>(await setup!.handle({action:'status'})).operation?.state).toBe('succeeded');
    const updated=(await NodeConfiguration.read(path)).value.llm.providers[0]!;
    const model=updated.models[0]!;
    expect(resolveModelReasoning(model,updated)).toMatchObject({levels:['low','high']});
    model.observed_reasoning!.version='previous-version';
    expect(resolveModelReasoning(model,updated)).toMatchObject({levels:current});
  } finally { await setup?.stop(); await rm(home,{recursive:true,force:true}); }
});

it('preserves intentional restrictions and does not infer an effort map from a default alone', () => {
  const direct=service(official,pro);
  direct.models[0]!.reasoning={default:'low'};
  expect(providerProfiles({providers:[direct],default_model:''}).providers[official]).not.toHaveProperty('effortOverrides');
  expect(resolveModelReasoning(direct.models[0]!,direct)).toMatchObject({default:'low',levels:['off','low','high','max']});
  const manual=service('google',flash,['minimal','low','high']);
  expect(resolveModelReasoning(manual.models[0]!,manual)).toEqual({kind:'selectable',default:'high',levels:['low','high']});
  const profile=()=>providerProfiles({providers:[manual],default_model:''}).providers.google;
  expect(profile()).toMatchObject({effortOverrides:{[flash]:{low:'low',high:'high'}}});
  manual.models[0]!.reasoning='fixed';
  expect(profile()).toMatchObject({effortOverrides:{[flash]:{}}});
  manual.models[0]!.reasoning={levels:['minimal','low','high']};
  manual.native=false;
  expect(resolveModelReasoning(manual.models[0]!,manual)).toMatchObject({levels:['minimal','low','high']});
  const router=service('openrouter','~google/'+flash,['low','medium','high','xhigh']);
  router.models[0]!.reasoning={levels:['low','medium','high','xhigh'],default:'high'};
  expect(resolveModelReasoning(router.models[0]!,router)).toMatchObject({default:'high',levels:['low','medium','high','xhigh']});
});

it.each(['same model','new model','proxy collision'])('normalizes Solo probes before merging into Team (%s)', scenario => {
  const source=service('deepseek',pro,['off','high','max']);
  const team=scenario==='proxy collision'?{...service('deepseek','proxy'),base_url:'https://proxy.example/v1'}
    :service(official,scenario==='same model'?pro:'deepseek-flash');
  const {nextLlm}=mergeImportedSoloModels({teamLlm:{default_model:'',providers:[team]},soloProviders:[source],soloCredentials:{}});
  const target=nextLlm.providers.find(p=>p.name===official)!;
  const imported=target.models.find(m=>m.id===pro)!;
  expect(imported.reasoning).toBeUndefined();
  expect(resolveModelReasoning(imported,target)).toMatchObject({levels:['off','low','high','max']});
  expect(providerProfiles(nextLlm).providers[official]).not.toHaveProperty('effortOverrides');
  expect(source.models[0]!.reasoning).toEqual({levels:['off','high','max']});
});

it('keeps deliberate Solo restrictions after an official route rename', () => {
  const source=service('deepseek',pro);
  source.models[0]!.reasoning={levels:['off','high','max'],default:'max'};
  const {nextLlm}=mergeImportedSoloModels({teamLlm:{default_model:'',providers:[service(official,pro)]},
    soloProviders:[source],soloCredentials:{}});
  expect(nextLlm.providers[0]!.models[0]!.reasoning).toEqual(source.models[0]!.reasoning);
  expect(providerProfiles(nextLlm).providers[official]).toMatchObject({effortOverrides:{[pro]:{off:'off',high:'high',max:'max'}}});
});

it('blocks a service edit that invalidates an explicitly configured Agent effort', async () => {
  const home = await mkdtemp(join(tmpdir(),'explicit-effort-'));
  const path = join(home,'config.yaml');
  const provider = service('fixture',flash);
  Object.assign(provider, {native:false, protocol:'google-generative-ai', base_url:'http://localhost:4321'});
  const model = provider.models[0]!;
  model.reasoning_efforts = {low:'low', medium:'medium', high:'high'};
  try {
    await writeFile(path,JSON.stringify({node:{node_id:'n',user_id:'u',workspace_base:home},
      im_service:{url:'https://im.test',token:'fixture'},llm:{default_model:model.name,providers:[provider]},
      agents:[{agent_id:'a',workspace_root:home,default_model:model.name,reasoning_effort:'medium',
        skills:[],skills_selection_mode:'explicit_denylist'}]}));
    const config=await NodeConfiguration.read(path);
    const next=structuredClone(config.value.llm);
    next.providers[0]!.models[0]!.reasoning_efforts={low:'low',high:'high'};
    expect(()=>config.assertModelUpdate(next,config.modelRevision)).toThrow(/reasoning effort/i);
    const runtime={onNotification:()=>()=>{},request:vi.fn()};
    const probe=vi.fn();
    const setup=new ModelSetup(config,runtime,probe);
    try {
      const result=await setup.handle({action:'save',provider:'fixture',revision:config.modelRevision,
        source:'custom',protocol:'google-generative-ai',base_url:provider.base_url,
        models:[{id:flash,reasoning_efforts:{low:'low',high:'high'}}]});
      expect(result.error).toMatchObject({code:'reasoning_effort_in_use',dependencies:[{agent_id:'a'}]});
      expect(probe).not.toHaveBeenCalled();
      expect(runtime.request).not.toHaveBeenCalled();
    } finally {await setup.stop();}
    delete config.value.agents[0]!.reasoning_effort;
    expect(()=>config.assertModelUpdate(next,config.modelRevision)).not.toThrow();
  } finally { await rm(home,{recursive:true,force:true}); }
});
