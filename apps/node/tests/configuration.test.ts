import { mkdir, mkdtemp, readFile, writeFile, rm, stat, symlink, realpath } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { agentConfigurationFingerprint, canonicalAgentConfiguration, workerRuntimes } from '@nano/product-contracts';
import { definitionsForRole, validateCapabilities } from '@nano/product-contracts/capabilities';
import {builtinSkillsRoot, personalSkillsRoot} from '@nano/personal-assistant';
import { handleNodeAgentRoleRequest } from '../src/agent-role.js';
import { NodeConfiguration, type NodeConfigurationFile } from '../src/configuration.js';
import { load } from 'js-yaml';

it('preserves default versus empty selections and ordered local/global Skill roots', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-node-config-'));
  try {
    const path = join(home, 'node.json');
    await writeFile(path, JSON.stringify({ node: {}, agents: [], llm: { default_model: 'test', providers: [{ name: 'test', models: [{ name: 'test' }] }] } }));
    const config = await NodeConfiguration.read(path);
    const agent = { agent_id: 'a', workspace_root: home };
    expect(config.runtime(agent).toolAllowlist).toBeUndefined();
    expect(config.runtime({...agent,title:'P · 产品与体验'})).toMatchObject({agentId:'a',displayName:'P · 产品与体验'});
    expect(config.runtime({...agent,display_name:'PA · 个人助手'})).toMatchObject({agentId:'a',displayName:'PA · 个人助手'});
    expect(config.runtime(agent)).toMatchObject({displayName:'a'});
    const personal=config.runtime({...agent,work_mode:'global',personal_agent:{bindingId:'binding',ownerId:'owner',conversationId:'c_owner',epoch:1}});
    const ordinary=config.runtime({...agent,work_mode:'global'});
    const builtinRoot = config.builtinSkillsRoot();
    expect(personal.extensions).toEqual(ordinary.extensions);
    expect(personal.skillRoots).toEqual([...ordinary.skillRoots!, {path:join(builtinRoot,'personal'),source:'builtin',audience:'root_only'}]);
    expect(config.runtime(agent).skillRoots).not.toContainEqual({path:join(builtinRoot,'personal'),source:'builtin',audience:'root_only'});
    expect(personal.knowledge).toEqual(ordinary.knowledge);
    expect(personal.toolAllowlist).toEqual(ordinary.toolAllowlist);
    expect(config.runtime({ ...agent, tool_allowlist: [], skills: [], skills_selection_mode: 'explicit_denylist' })).toMatchObject({ toolAllowlist: [], skillSelection: { mode: 'explicit_denylist', names: [] } });
    expect(() => config.runtime({ ...agent, skills: ['one'] })).toThrow(/skills_selection_mode/);
    expect(() => config.runtime({ ...agent, skills: [], skills_selection_mode: 'explicit_allowlist' })).toThrow(/skills_selection_mode/);
    expect(config.runtime({ ...agent, skills: ['one'], skills_selection_mode: 'explicit_denylist' }).skillSelection).toEqual({ mode: 'explicit_denylist', names: ['one'] });
    expect(config.runtime(agent).skillRoots).toEqual([
      { path: join(home, '.agents', 'skills'), source: 'project', audience: 'shared' },
      { path: config.agentSkillsDir('a'), source: 'agent', audience: 'shared' },
      ...['.claude', '.codex'].map(dir => ({ path: join(home, dir, 'skills'), source: 'compat', audience: 'shared' })),
      { path: join(homedir(), '.agents', 'skills'), source: 'global', audience: 'shared' },
      ...['.claude', '.codex'].map(dir => ({ path: join(homedir(), dir, 'skills'), source: 'compat', audience: 'shared' })),
      { path: join(builtinRoot, 'root'), source: 'builtin', audience: 'root_only' },
      { path: join(builtinRoot, 'shared'), source: 'builtin', audience: 'shared' },
      { path: join(builtinRoot, 'computer'), source: 'builtin', audience: 'computer_use' },
      { path: join(builtinRoot, 'single-thread'), source: 'builtin', audience: 'shared' },
    ]);
    expect(ordinary.skillRoots).not.toContainEqual({ path: join(builtinRoot, 'single-thread'), source: 'builtin', audience: 'shared' });
    expect(ordinary.sharedToolsRoot).toBe(config.sharedToolsRoot());
  } finally { await rm(home, { recursive: true, force: true }); }
});

it('persists the local Workflow guideline without losing other Agent fields', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-guideline-'));
  try {
    const path = join(home, 'node.json');
    await writeFile(path, JSON.stringify({node: {}, gateway: { environment: { NANO_OWNER_CONFIG_ROOT: join(home, 'owner') } }, agents: [{agent_id: 'a', workspace_root: home, skills: [], skills_selection_mode: 'explicit_denylist', custom_local: 'keep'}], llm: {default_model: 'test', providers: [{name: 'test', models: [{name: 'test'}]}]}}));
    const config = await NodeConfiguration.read(path);
    expect((await config.setWorkflowGuideline('a', 'large')).workflow?.sizeGuideline).toBe('large');
    const restored = await NodeConfiguration.read(path);
    expect(restored.value.agents[0]?.custom_local).toBe('keep');
    expect(restored.runtime(restored.value.agents[0]!).workflow?.sizeGuideline).toBe('large');
  } finally { await rm(home, {recursive: true, force: true}); }
});

it.each([false, true])('uses the advertised workspace base for creation and config reload (custom base: %s)', async customBase => {
  const home = await mkdtemp(join(tmpdir(), 'nano-workspace-'));
  try {
    const path = join(home, 'node.json');
    const ownerRoot = join(home, 'owner');
    const base = customBase ? join(home, 'custom') : join(ownerRoot, 'workspaces');
    await writeFile(path, JSON.stringify({
      node: customBase ? { workspace_base: base } : {},
      gateway: { environment: { NANO_OWNER_CONFIG_ROOT: ownerRoot } },
      agents: [{ agent_id: 'existing', skills: [], skills_selection_mode: 'explicit_denylist' }],
      llm: { default_model: 'test', providers: [{ name: 'test', models: [{ name: 'test' }] }] },
    }));
    const config = await NodeConfiguration.read(path);
    expect(config.current('existing')?.workspace_root).toBe(join(base, 'existing'));
    const template = config.defaultWorkspace('{agent_id}');
    expect(template).toBe(join(base, '{agent_id}'));
    const created = await config.resolve(canonicalAgentConfiguration({ agent_id: 'new', features: {intelligent_ui:false,task_graph:false,dreaming:false} }), true);
    expect(created.workspace_root).toBe(template.replace('{agent_id}', 'new'));
    expect(config.isFreshDefaultWorkspace('new')).toBe(true);
    // Runtime preparation mounts the workspace before the candidate is persisted.
    expect((await stat(created.workspace_root!)).isDirectory()).toBe(true);
    expect(config.current('new')).toBeUndefined();
    expect((await NodeConfiguration.read(path)).current('new')).toBeUndefined();
    await config.persist(created);
    expect((await NodeConfiguration.read(path)).current('new')?.workspace_root).toBe(created.workspace_root);
    const explicit = await config.resolve(canonicalAgentConfiguration({ agent_id: 'explicit', features: {intelligent_ui:false,task_graph:false,dreaming:false}, workspace_root: join(home, 'explicit') }), true);
    expect(explicit.workspace_root).toBe(join(home, 'explicit'));
    expect(config.isFreshDefaultWorkspace('explicit')).toBe(false);
    config.releaseWorkspace('new');
    expect(config.isFreshDefaultWorkspace('new')).toBe(false);
    expect((await stat(explicit.workspace_root!)).isDirectory()).toBe(true);
    expect(config.current('explicit')).toBeUndefined();

    // Existing custom directory requires confirmExistingWorkspace: true when enforced by create intent.
    await expect(
      config.resolve(
        canonicalAgentConfiguration({ agent_id: 'reuse-unconfirmed', features: {intelligent_ui:false,task_graph:false,dreaming:false}, workspace_root: join(home, 'explicit') }),
        true,
        undefined,
        { confirmExistingWorkspace: false },
      ),
    ).rejects.toMatchObject({ error_code: 'workspace_confirmation_required' });
    const confirmed = await config.resolve(
      canonicalAgentConfiguration({ agent_id: 'reuse-confirmed', features: {intelligent_ui:false,task_graph:false,dreaming:false}, workspace_root: join(home, 'explicit') }),
      true,
      undefined,
      { confirmExistingWorkspace: true },
    );
    expect(confirmed.workspace_root).toBe(join(home, 'explicit'));

    // Existing regular file at custom path is rejected with workspace_target_not_directory.
    const regularFile = join(home, 'not-a-dir.txt');
    await writeFile(regularFile, 'hello');
    await expect(
      config.resolve(
        canonicalAgentConfiguration({ agent_id: 'file-target', features: {intelligent_ui:false,task_graph:false,dreaming:false}, workspace_root: regularFile }),
        true,
        undefined,
        { confirmExistingWorkspace: true },
      ),
    ).rejects.toMatchObject({ error_code: 'workspace_target_not_directory' });
  } finally { await rm(home, { recursive: true, force: true }); }
});

it('resolves identical upstream IDs through stable service-specific references', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-model-ids-'));
  try {
    const path = join(home, 'node.json');
    await writeFile(path, JSON.stringify({node: {}, agents: [], llm: {default_model: 'service-a/shared', tool_approval_model: 'service-b/shared', providers: [
      {name: 'service-a', models: [{name: 'service-a/shared', id: 'shared'}]},
      {name: 'service-b', models: [{name: 'service-b/shared', id: 'shared'}]},
    ]}}));
    const config = await NodeConfiguration.read(path);
    expect(config.runtime({agent_id: 'a', workspace_root: home, model_fallbacks: ['service-b/shared']})).toMatchObject({
      provider: 'service-a', model: 'shared', modelFallbacks: [{provider: 'service-b', model: 'shared'}], approval: {reviewer: {provider: 'service-b', model: 'shared'}},
    });
  } finally { await rm(home, {recursive: true, force: true}); }
});

it('serializes Agent saves against model removal and rejects stale model edits', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-model-race-'));
  try {
    const path = join(home, 'node.json');
    const llm = {default_model: 'base', providers: [{name: 'p', models: [{name: 'base'}, {name: 'extra'}]}]};
    await writeFile(path, JSON.stringify({node: {}, gateway: { environment: { NANO_OWNER_CONFIG_ROOT: join(home, 'owner') } }, agents: [], llm}));
    const config = await NodeConfiguration.read(path);
    const changed = vi.fn();
    config.onModelsChanged = changed;
    const next = {...llm, providers: [{name: 'p', models: [{name: 'base'}]}]};
    const agent = canonicalAgentConfiguration({agent_id: 'new', workspace_root: home, default_model: 'extra'});
    const saved = config.persist(agent);
    await expect(config.persistModels(next, config.modelRevision)).rejects.toThrow(/new/);
    await saved;
    expect(config.runtime(config.value.agents[0]!)).toMatchObject({model: 'extra'});
    await config.persist({...agent, default_model: 'base'});
    const revision = config.modelRevision;
    await config.persistModels(next, revision);
    await expect(config.persistModels(llm, revision)).rejects.toThrow(/changed/);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledWith(config.modelRevision);
    // An Agent validated before removal must still be checked when its queued write runs.
    await expect(config.persist(agent)).rejects.toThrow(/extra/);
    expect((await NodeConfiguration.read(path)).current('new')?.default_model).toBe('base');
  } finally { await rm(home, {recursive: true, force: true}); }
});

 it('preserves explicit disabled Skill names in the runtime configuration', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-skill-denylist-'));
  try {
    const path = join(home, 'config.json');
    await writeFile(path, JSON.stringify({ node: {}, agents: [], llm: { default_model: 'test', providers: [{ name: 'test', models: [{ name: 'test' }] }] } }));
    const config = await NodeConfiguration.read(path);
    const runtime = config.runtime({agent_id: 'a', workspace_root: home, skills_selection_mode: 'explicit_denylist', skills: ['blocked']});
    expect(runtime.skillSelection).toEqual({mode: 'explicit_denylist', names: ['blocked']});
  } finally { await rm(home, {recursive: true, force: true}); }
});


it.each([undefined, 'cc', 'nano', 'dsh'] as const)('persists per-Agent approval overrides with node rules %s', async nodeRules => {
  const home = await mkdtemp(join(tmpdir(), 'nano-approval-mode-'));
  try {
    const path = join(home, 'node.json');
    await writeFile(join(home, 'config.yaml'), `auto_mode:\n  enabled: false\n${nodeRules ? `  rules: ${nodeRules}\n` : ''}`);
    const inheritedRules = nodeRules === 'nano' ? 'cc' : (nodeRules ?? 'codex');
    await writeFile(path, JSON.stringify({node: {}, gateway: {environment: {NANO_OWNER_CONFIG_ROOT: home}}, agents: [{agent_id: 'a', workspace_root: home, skills: [], skills_selection_mode: 'explicit_denylist'}], llm: {default_model: 'test', providers: [{name: 'test', models: [{name: 'test'}]}]}}));
    const config = await NodeConfiguration.read(path);
    const original = config.current('a')!;
    expect(original.approval_mode).toBeNull();
    const inherited = config.runtime(original);
    expect(inherited.approval).toMatchObject({rules: inheritedRules, enabled: false});
    for (const [mode, rules] of [['cc', 'cc'], ['codex', 'codex'], [null, inheritedRules]] as const) {
      await config.persist(canonicalAgentConfiguration({...original, approval_mode: mode}));
      const restored = await NodeConfiguration.read(path);
      expect(restored.current('a')?.approval_mode).toBe(mode);
      expect(restored.runtime(restored.current('a')!).approval).toMatchObject({rules, enabled: false});
      expect(restored.inheritedApproval(home).rules).toBe(inheritedRules);
    }
    expect(inherited.approval?.rules).toBe(inheritedRules);
    expect(agentConfigurationFingerprint({...original, approval_mode: 'cc'})).not.toBe(agentConfigurationFingerprint({...original, approval_mode: 'codex'}));
    expect(() => canonicalAgentConfiguration({...original, approval_mode: 'invalid'})).toThrow(/approval_mode/);
  } finally { await rm(home, {recursive: true, force: true}); }
});

it('keeps E2E preset tools enabled through configuration sync and provides both Agent modes', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-e2e-preset-'));
  try {
    const preset = load(await readFile(new URL('../../../config/e2e/gateway.yaml', import.meta.url), 'utf8')) as NodeConfigurationFile;
    preset.gateway = { environment: { NANO_OWNER_CONFIG_ROOT: join(home, 'owner') } };
    for (const agent of preset.agents) agent.workspace_root = join(home, agent.agent_id);
    const path = join(home, 'node.json');
    await writeFile(path, JSON.stringify(preset));
    const config = await NodeConfiguration.read(path);
    for (const agent of config.value.agents) {
      const before = config.runtime(agent);
      // Registration and Skill migration round-trip the canonical configuration.
      const current = config.current(agent.agent_id)!;
      await config.persist({...current, skills: [], skills_selection_mode: 'explicit_denylist'});
      const restored = await NodeConfiguration.read(path);
      const after = restored.runtime(restored.value.agents.find(item => item.agent_id === agent.agent_id)!);
      expect(after.toolAllowlist).toEqual(expect.arrayContaining(['skill', 'read', 'send_message']));
      expect(after.toolAllowlist).toEqual(before.toolAllowlist);
      expect(after.mode).toBe(before.mode);
    }
    const modes = new Set(config.value.agents.map(agent => config.runtime(agent).mode));
    expect(modes).toEqual(new Set(['single_thread', 'global']));
  } finally { await rm(home, {recursive: true, force: true}); }
});

it('checks an in-flight Agent workspace reservation before removing an exclusive workspace', async () => {
  const home=await mkdtemp(join(tmpdir(),'nano-workspace-delete-'));
  try {
    const path=join(home,'node.json');
    await writeFile(path,JSON.stringify({
      node:{workspace_base:join(home,'workspaces')},agents:[],
      gateway:{environment:{NANO_OWNER_CONFIG_ROOT:home}},
      llm:{default_model:'test',providers:[{name:'test',models:[{name:'test'}]}]},
    }));
    const config=await NodeConfiguration.read(path);
    const features={intelligent_ui:false,task_graph:false,dreaming:false};
    const target=await config.resolve(canonicalAgentConfiguration({agent_id:'a',features}),true);
    await config.persist(target);
    config.releaseWorkspace('a');
    const witness=await config.deletionWorkspace('a',[]);
    expect(witness?.path).toBeDefined();
    const peer=await config.resolve(canonicalAgentConfiguration({agent_id:'b',features,workspace_root:join(target.workspace_root!,'peer')}),true);
    await writeFile(join(peer.workspace_root!,'sentinel'),'peer work');
    await expect(config.removeAgent('a','op',witness,()=>[])).rejects.toThrow('Workspace is no longer exclusive');
    expect(await readFile(join(peer.workspace_root!,'sentinel'),'utf8')).toBe('peer work');
    await config.persist(peer);
    config.releaseWorkspace('b');
    await config.removeAgent('a','op',undefined,()=>[]);
    expect(config.current('a')).toBeUndefined();
    expect(await readFile(join(peer.workspace_root!,'sentinel'),'utf8')).toBe('peer work');
    const exclusive=await config.resolve(canonicalAgentConfiguration({agent_id:'c',features}),true);
    await config.persist(exclusive);
    config.releaseWorkspace('c');
    const selected=await config.deletionWorkspace('c',[]);
    expect(selected).toBeDefined();
    await config.removeAgent('c','op-c',selected,()=>[]);
    await expect(stat(exclusive.workspace_root!)).rejects.toMatchObject({code:'ENOENT'});
    const shared=await config.resolve(canonicalAgentConfiguration({agent_id:'d',features,workspace_root:join(home,'skills','shared-skill')}),true);
    await config.persist(shared);
    config.releaseWorkspace('d');
    expect(await config.deletionWorkspace('d',[])).toBeUndefined();
    expect((await NodeConfiguration.read(path)).current('b')).toBeDefined();
  } finally { await rm(home,{recursive:true,force:true}); }
});


it('allows independent ROLE homes for multiple Agents sharing the same workspace and rejects only legacy/absent Agents', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-role-ownership-'));
  try {
    const ownerRoot = join(home, 'owner');
    const workspace = await realpath(home);
    const alias = join(home, 'alias');
    await symlink(workspace, alias, 'dir');
    const path = join(home, 'node.json');
    await writeFile(path, JSON.stringify({
      node: {user_id: 'owner'},
      gateway: {environment: {NANO_OWNER_CONFIG_ROOT: ownerRoot}},
      agents: [
        {agent_id: 'ordinary', workspace_root: workspace, skills: [], skills_selection_mode: 'explicit_denylist'},
        {agent_id: 'pa', workspace_root: alias, work_mode: 'global', skills: [], skills_selection_mode: 'explicit_denylist', personal_agent: {
          bindingId: 'binding', ownerId: 'owner', conversationId: 'conversation', epoch: 1,
        }},
        {agent_id: 'legacy', workspace_root: join(home, 'legacy'), skills: [], skills_selection_mode: 'explicit_denylist', knowledge: {memoryMode: 'legacy'}},
      ],
      llm: {default_model: 'test', providers: [{name: 'test', models: [{name: 'test'}]}]},
    }));
    const config = await NodeConfiguration.read(path);
    const canonOwner = join(workspace, 'owner');
    expect(await config.roleHome('ordinary')).toBe(join(canonOwner, 'agents', 'ordinary'));
    expect(await config.roleHome('pa')).toBe(join(canonOwner, 'agents', 'pa'));
    expect(await config.roleWorkspace('ordinary')).toBe(join(canonOwner, 'agents', 'ordinary'));
    expect(await config.roleHome('legacy')).toBeNull();
    expect(await config.roleHome('absent')).toBeNull();

    const pending = await config.resolve(canonicalAgentConfiguration({
      agent_id: 'pending', workspace_root: alias,
      features: {intelligent_ui: false, task_graph: false, dreaming: false},
    }), true);
    expect(await config.roleHome('ordinary')).toBe(join(canonOwner, 'agents', 'ordinary'));
    expect(await config.creationRoleHome(pending)).toBe(join(canonOwner, 'agents', 'pending'));
    expect(await config.creationRoleHome(config.current('legacy')!)).toBeNull();
    config.releaseWorkspace('pending');
  } finally { await rm(home, {recursive: true, force: true}); }
});

it('selects the machine worker runtime for new Global and PA delegations', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nano-worker-config-'));
  try {
    const path = join(dir, 'gateway.yaml');
    const base = {node:{},agents:[],llm:{default_model:'test',providers:[{name:'test',models:[{name:'test'}]}]}};
    const agent = {agent_id:'a',workspace_root:dir,work_mode:'global' as const};
    for (const runtime of [undefined, ...workerRuntimes]) {
      await writeFile(path, JSON.stringify({...base,gateway:{worker_runtime:runtime}}));
      const node = await NodeConfiguration.read(path);
      expect(node.runtime(agent).workerRuntime).toBe(runtime ?? 'dsh');
    }
    await writeFile(path,JSON.stringify({...base,gateway:{worker_runtime:'unknown'}}));
    await expect(NodeConfiguration.read(path)).rejects.toThrow(/worker_runtime/);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

it('cleans up agentHome on removeAgent and recovers surviving agentHome/stash on crash-retry', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nano-remove-home-'));
  try {
    const ownerRoot = join(dir, 'owner');
    const sharedRepo = join(dir, 'shared-repo');
    await mkdir(sharedRepo, { recursive: true });
    const homeA = join(ownerRoot, 'agents', 'agent-a');
    const homeB = join(ownerRoot, 'agents', 'agent-b');
    await mkdir(join(homeA, 'skills', 'lark-doc'), { recursive: true });
    await mkdir(join(homeB, 'skills', 'custom-b'), { recursive: true });
    await writeFile(join(homeA, 'ROLE.md'), 'Role A');
    await writeFile(join(homeA, 'skills', 'lark-doc', 'SKILL.md'), 'Lark A');
    await writeFile(join(homeB, 'ROLE.md'), 'Role B');
    await writeFile(join(homeB, 'skills', 'custom-b', 'SKILL.md'), 'Skill B');

    const cfgPath = join(dir, 'node.json');
    await writeFile(cfgPath, JSON.stringify({
      node: { user_id: 'owner' },
      gateway: { environment: { NANO_OWNER_CONFIG_ROOT: ownerRoot } },
      agents: [
        { agent_id: 'agent-a', workspace_root: sharedRepo, skills: [], skills_selection_mode: 'explicit_denylist' },
        { agent_id: 'agent-b', workspace_root: sharedRepo, skills: [], skills_selection_mode: 'explicit_denylist' },
      ],
      llm: { default_model: 'test', providers: [{ name: 'test', models: [{ name: 'test' }] }] },
    }));

    const config = await NodeConfiguration.read(cfgPath);
    await config.removeAgent('agent-a', 'op-1', undefined, () => []);
    await expect(readFile(join(homeA, 'ROLE.md'), 'utf8')).rejects.toThrow();
    await expect(readFile(join(homeA, 'skills', 'lark-doc', 'SKILL.md'), 'utf8')).rejects.toThrow();
    expect(await readFile(join(homeB, 'ROLE.md'), 'utf8')).toBe('Role B');
    expect(await readFile(join(homeB, 'skills', 'custom-b', 'SKILL.md'), 'utf8')).toBe('Skill B');
    // Shared ecosystem tools directory must be protected from exclusive workspace deletion.
    expect(config.sharedToolsRoot()).toBe(join(ownerRoot, 'tools'));

    // Simulate crash-retry where config.yaml already dropped agent-a but agentHome + stash survived
    const crashStash = join(ownerRoot, 'agents', '.nano-delete-home-op-crash');
    await mkdir(homeA, { recursive: true });
    await writeFile(join(homeA, 'ROLE.md'), 'Orphan A');
    await config.removeAgent('agent-a', 'op-crash', undefined, () => []);
    await expect(readFile(join(homeA, 'ROLE.md'), 'utf8')).rejects.toThrow();
    await expect(readFile(join(crashStash, 'ROLE.md'), 'utf8')).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('migrates pre-feat-908 legacy schedule tools on NodeConfiguration.read so startup capability validation succeeds', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nano-legacy-cron-tools-'));
  try {
    const ownerRoot = join(dir, 'owner');
    const cfgPath = join(dir, 'config.yaml');
    await writeFile(
      cfgPath,
      JSON.stringify({
        node: { node_id: 'node-1', user_id: 'owner' },
        gateway: { environment: { NANO_OWNER_CONFIG_ROOT: ownerRoot } },
        agents: [
          {
            agent_id: 'legacy-cron',
            work_mode: 'global',
            skills: [],
            skills_selection_mode: 'explicit_denylist',
            features: {
              intelligent_ui: false,
              plugin_management: false,
              task_graph: true,
              proactive_planning: true,
              cron_scheduling: true,
              heartbeat: false,
            },
            tool_allowlist: [
              'read',
              'task_graph',
              'schedule_create',
              'schedule_list',
              'schedule_update',
              'schedule_delete',
              'schedule_run',
              'schedule_history',
            ],
          },
        ],
        llm: { default_model: 'test', providers: [{ name: 'test', models: [{ name: 'test' }] }] },
      }),
    );

    const config = await NodeConfiguration.read(cfgPath);
    const agent = config.value.agents[0]!;
    expect(agent.tool_allowlist).toEqual([
      'read',
      'task_graph',
      'schedule_create',
      'schedule_list',
      'schedule_view',
      'schedule_edit',
    ]);
    const roleFeatures = definitionsForRole(false, undefined, 'global', 'dsh').filter(
      feature => feature.key !== 'dreaming',
    );
    expect(
      validateCapabilities({ ...agent, work_mode: 'global', main_runtime: 'dsh' }, { features: roleFeatures }),
    ).toEqual([]);
    expect(config.runtime(agent).toolAllowlist).toEqual(agent.tool_allowlist);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('initializes CLI roles under an aliased owner root without following a redirected Agent Home',async()=>{
  const {createNodeDocumentFileSystem, initializeRoleDocument} = await import('@nano/cli-runtime');
  const dir=await realpath(await mkdtemp(join(tmpdir(),'nano-aliased-root-')));
  try {
    const root=join(dir,'owner'), alias=join(dir,'via-desktop');
    await mkdir(root);
    await symlink(root,alias,'junction');
    const path=join(dir,'node.json');
    await writeFile(path,JSON.stringify({node:{},agents:[
      {agent_id:'editor',workspace_root:dir,skills:[],skills_selection_mode:'explicit_denylist'},
    ],gateway:{environment:{NANO_OWNER_CONFIG_ROOT:alias}}}));
    const config=await NodeConfiguration.read(path);
    const home=config.runtime({agent_id:'editor',main_runtime:'codex',workspace_root:dir}).agentHome!;
    await mkdir(home,{recursive:true});
    const fs=createNodeDocumentFileSystem();
    expect(await initializeRoleDocument(fs,home,'Check punctuation.')).toMatchObject({content:'Check punctuation.'});
    expect(await readFile(join(root,'agents','editor','ROLE.md'),'utf8')).toBe('Check punctuation.');
    const other=join(dir,'external');
    await mkdir(other);
    await symlink(other,join(root,'agents','redirected'),'junction');
    const redirected=config.runtime({agent_id:'redirected',main_runtime:'codex',workspace_root:dir}).agentHome!;
    expect(await initializeRoleDocument(fs,redirected,'Forbidden')).toEqual({error:'role_unavailable'});
    await expect(stat(join(other,'ROLE.md'))).rejects.toMatchObject({code:'ENOENT'});
    const read = () => handleNodeAgentRoleRequest({agent_id:'editor'},id=>config.roleHome(id));
    expect(await read()).toMatchObject({role:{content:'Check punctuation.'}});
    await writeFile(join(other,'ROLE.md'),'Private document');
    await rm(home,{recursive:true});
    await symlink(other,home,'junction');
    expect(await read()).toEqual({error:'role_unavailable'});
  } finally { await rm(dir,{recursive:true,force:true}); }
});
