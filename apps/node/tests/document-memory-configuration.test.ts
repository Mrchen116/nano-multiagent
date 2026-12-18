import {mkdtemp, writeFile, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect, it} from 'vitest';
import {load} from 'js-yaml';
import {agentConfigurationFingerprint, canonicalAgentConfiguration} from '@nano/product-contracts';
import {builtinSkillsRoot} from '@nano/personal-assistant';
import {NodeConfiguration, type NodeConfigurationFile} from '../src/configuration.js';
import {projectCapabilities} from '../src/capabilities.js';

it('normalizes retired switches and fixed Skill while preserving explicit_denylist and rejecting legacy modes', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-memory-config-'));
  try {
    const path = join(home, 'node.json');
    const knowledge = {memoryMode: 'legacy', legacyMemory: {enabled:false, interval:17}, dreaming:{quietMs:123, intervalMs:456}};
    for (const legacyMode of ['explicit_allowlist', 'default_discovery', undefined]) {
      await writeFile(path, JSON.stringify({node:{}, agents:[{agent_id:'a',workspace_root:home,skills:['other'],...(legacyMode ? {skills_selection_mode:legacyMode} : {})}],llm:{default_model:'test',providers:[{name:'test',models:[{name:'test'}]}]}}));
      await expect(NodeConfiguration.read(path)).rejects.toThrow(/Unmigrated skills_selection_mode/);
    }
    await writeFile(path, JSON.stringify({node:{}, agents:[{agent_id:'a',workspace_root:home,knowledge,features:{memory_curation:false,skill_creation:false,dreaming:false},skills_selection_mode:'explicit_denylist',skills:['skill-creator','other'],tool_allowlist:['read']}],llm:{default_model:'test',providers:[{name:'test',models:[{name:'test'}]}]}}));
    const config = await NodeConfiguration.read(path);
    const current = config.current('a')!;
    expect(current.features).toEqual({dreaming:false});
    expect(current.skills).toEqual(['other']);
    expect(current.skills_selection_mode).toBe('explicit_denylist');
    const runtime = config.runtime(current);
    expect(runtime.knowledge).toMatchObject(knowledge);
    expect(runtime.skillRoots).toContainEqual({path:join(config.builtinSkillsRoot(),'root'),source:'builtin',audience:'root_only'});
    expect(runtime.skillRoots).toContainEqual({path:join(config.builtinSkillsRoot(),'shared'),source:'builtin',audience:'shared'});
    expect(projectCapabilities({tools:[],skills:[{name:'skill-creator',description:'fixed'}]},config.value,runtime).features.map(feature=>feature.key)).not.toContain('dreaming');
    expect(projectCapabilities({tools:[],skills:[{name:'skill-creator',description:'fixed'}]},config.value,runtime).skills).toEqual([]);
    await config.persist(canonicalAgentConfiguration({...current,display_name:'edited',knowledge:{memoryMode:'document',legacyMemory:{enabled:true}}}));
    const restored = await NodeConfiguration.read(path);
    expect(restored.runtime(restored.current('a')!).knowledge).toMatchObject(knowledge);
    expect((load(await readFile(path,'utf8')) as NodeConfigurationFile).agents[0].knowledge).toMatchObject(knowledge);
    expect(restored.current('a')?.tool_allowlist).toEqual(['read']);
  } finally {await rm(home,{recursive:true,force:true});}
});

it('defaults document and Dreaming independently of retired false settings', async () => {
  const home=await mkdtemp(join(tmpdir(),'nano-memory-default-'));
  try {
    const path=join(home,'node.json');
    await writeFile(path,JSON.stringify({node:{},agents:[{agent_id:'a',workspace_root:home,skills:[],skills_selection_mode:'explicit_denylist',knowledge:{memoryInterval:23},features:{memory_curation:false,skill_creation:false}}],llm:{default_model:'test',providers:[{name:'test',models:[{name:'test'}]}]}}));
    const config=await NodeConfiguration.read(path);
    const current=config.current('a')!;
    expect(current.features).toEqual({});
    expect(agentConfigurationFingerprint(current)).toBe(agentConfigurationFingerprint({agent_id:'a',workspace_root:home,skills:[],skills_selection_mode:'explicit_denylist',features:{}}));
    expect(config.runtime(current)).toMatchObject({features:{dreaming:true},knowledge:{memoryMode:'document',legacyMemory:{enabled:false,interval:23}}});
    await config.persist(current);
    const saved=(load(await readFile(path,'utf8')) as NodeConfigurationFile).agents[0];
    expect(saved.features).toEqual({});
    expect(saved.knowledge).toMatchObject({memoryMode:'document',legacyMemory:{enabled:false,interval:23}});
    expect(saved.knowledge).not.toHaveProperty('memoryInterval');
    const reloaded=await NodeConfiguration.read(path);
    expect(reloaded.runtime(reloaded.current('a')!)).toMatchObject({features:{dreaming:true}});
  }finally{await rm(home,{recursive:true,force:true});}
});


it('keeps automatic Dreaming available without expanding explicit foreground tools', async () => {
  const home=await mkdtemp(join(tmpdir(),'nano-memory-restricted-'));
  try {
    const path=join(home,'node.json');
    await writeFile(path,JSON.stringify({node:{},agents:[{agent_id:'a',workspace_root:home,skills:[],skills_selection_mode:'explicit_denylist',tool_allowlist:['read'],features:{intelligent_ui:false,task_graph:false,memory_curation:false,skill_creation:false}}],llm:{default_model:'test',providers:[{name:'test',models:[{name:'test'}]}]}}));
    const config=await NodeConfiguration.read(path);
    const candidate=await config.resolve({...config.current('a')!,display_name:'new'},false);
    await config.persist(candidate);
    const runtime=config.runtime(config.current('a')!);
    expect(runtime.toolAllowlist).toEqual(['read']);
    const feature=projectCapabilities({tools:['read','write','edit','memory_maintenance'].map(name=>({name,description:name})),skills:[]},config.value,runtime).features.find(feature=>feature.key==='dreaming');
    expect(feature).toMatchObject({default_on:true,available:true,requires:{tools:[]}});
  }finally{await rm(home,{recursive:true,force:true});}
});
