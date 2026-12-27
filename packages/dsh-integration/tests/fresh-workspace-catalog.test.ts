import {mkdtemp, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect, it} from 'vitest';
import {ConfigurationInspector} from '../lib/client.js';

const skillRoot = fileURLToPath(new URL('../../personal-assistant/assets/skills', import.meta.url));

it.each(['ordinary', 'personal'])('builds the same native %s catalog in a fresh default workspace', async role => {
  const home = await mkdtemp(join(tmpdir(), 'nano-fresh-catalog-'));
  let logs = '';
  const inspector = new ConfigurationInspector({root: join(home, 'inspections'), timeoutMs: 15_000, onLog: line => { logs += line; }});
  try {
    const workspace = await mkdtemp(join(home, 'workspace-'));
    const input = {method: 'catalog' as const, cwd: workspace, config: {
      agentId: 'candidate', mode:'global' as const, revision: '1', provider: 'deepseek-official', model: 'deepseek-flash', workspace,
      ...(role === 'personal' ? {personal: {bindingId: 'b', ownerId: 'o', conversationId: 'c', epoch: 1}} : {}),
      toolAllowlist: ['plugin_manager', 'workflow'], skillRoots: [{path: skillRoot, source: 'builtin'}],
    }};
    const fresh = await inspector.inspect({...input, freshDefaultWorkspace: true}) as {
      tools: {name: string; source_group?: string}[]; skills: {name: string}[]; workflows: {name: string}[];
    };
    expect(await readdir(workspace)).toEqual([]);
    expect(fresh).toEqual(await inspector.inspect(input));
    const profile = join(workspace, '.nanoassistant', 'plugins', 'package.json');
    expect(JSON.parse(await readFile(profile, 'utf8')).dsh.profile.bundles).toContain('dsh-agent-context');
    expect(fresh.tools.filter(tool => tool.source_group === 'workspace')).toHaveLength(4);
    expect(fresh.tools).toContainEqual(expect.objectContaining({
      name: 'notes', source_group: 'workspace', enabled: true, plugin_bundle: 'dsh-agent-context', plugin_title: 'dsh-agent-context',
    }));
    expect(fresh.tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['plugin_manager', 'task_graph', 'schedule_create']));
    expect(fresh.skills.map(skill => skill.name)).toContain('nano-plugin-development');
    expect(fresh.workflows.map(workflow => workflow.name)).toContain('deep-research');
  } catch (error) { throw new Error(`${String(error)}\n${logs}`, {cause: error}); }
  finally { await inspector.close(); await rm(home, {recursive: true, force: true}); }
}, 30_000);

it('honors a workspace opt-out and native patch written after the creation witness', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-existing-catalog-'));
  const inspector = new ConfigurationInspector({root: join(home, 'inspections'), timeoutMs: 15_000});
  try {
    const workspace = await mkdtemp(join(home, 'workspace-'));
    const dir = join(workspace, '.nanoassistant', 'plugins');
    await mkdir(dir, {recursive: true});
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: 'owner-profile', private: true, dsh: {profile: {bundles: []}}, nano: {agentContextDefaultInitialized: true},
    }));
    const plugin = join(workspace, 'custom.mjs');
    await writeFile(plugin, `export const name = 'owner-tool';
export const inject = ['tools'];
export function apply(ctx) {
  ctx.tools.register({name: 'owner_echo', description: 'Owner echo', parameters: {type: 'object'},
    output: {schema: {}, render: () => []}, execute: () => ({})});
}`);
    await writeFile(join(dir, 'cordis.patch.yml'), JSON.stringify([{insert: [{id: 'owner-tool', name: plugin}]}]));
    const catalog = await inspector.inspect({method: 'catalog', freshDefaultWorkspace: true, cwd: workspace, config: {
      agentId: 'candidate', workspace, revision: '1', provider: 'deepseek-official', model: 'deepseek-flash',
      toolAllowlist: [],
    }}) as {tools: {name: string}[]};
    expect(catalog.tools).toContainEqual(expect.objectContaining({name: 'owner_echo', source_group: 'workspace', enabled: false}));
    expect(catalog.tools.map(tool => tool.name)).not.toContain('new_context');
  } finally { await inspector.close(); await rm(home, {recursive: true, force: true}); }
}, 20_000);

it('keeps the ordered catalog and declarations without initializing an isolated node plugin profile', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-node-catalog-'));
  const inspector = new ConfigurationInspector({root: join(home, 'inspections'), timeoutMs: 15_000,
    env: {TMPDIR: home, TMP: home, TEMP: home}});
  try {
    const workspace = await mkdtemp(join(home, 'workspace-'));
    const manifest = join(workspace, 'extensions.json');
    await writeFile(manifest, JSON.stringify([{module: './probe.mjs'}]));
    // Observe the disposable home at unmount, before preview cleanup removes it.
    await writeFile(join(workspace, 'probe.mjs'), `import {existsSync, readdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
export const name = 'catalog-probe';
export const inject = ['tools'];
export function apply(ctx) {
  ctx.tools.register({name: 'declared_echo', description: 'Echo', parameters: {type: 'object'},
    output: {schema: {}, render: () => []}, execute: () => ({})});
  ctx.effect(() => () => {
    const homes = readdirSync(tmpdir()).filter(name => name.startsWith('nano-preview-home-'));
    writeFileSync(new URL('./profiles.json', import.meta.url),
      JSON.stringify(homes.map(name => existsSync(join(tmpdir(), name, 'plugins', 'package.json')))));
  });
}`);
    const input = {method: 'catalog' as const, nodeCatalog: true, cwd: workspace, config: {
      agentId: 'preview', workspace, revision: '1', provider: 'deepseek-official', model: 'deepseek-flash',
      mode: 'global' as const, extensions: {workspace: manifest}, toolAllowlist: ['notes'],
      skillRoots: [{path: skillRoot, source: 'builtin'}],
    }};
    const actual = await inspector.inspect(input) as {tools: {name: string}[]};
    expect(actual.tools).toContainEqual(expect.objectContaining({name: 'declared_echo'}));
    expect(JSON.parse(await readFile(join(workspace, 'profiles.json'), 'utf8'))).toEqual([false]);
    const agentHome = join(home, 'real');
    const full = await inspector.inspect({...input, config: {...input.config, agentHome}});
    const names = actual.tools.map(tool => tool.name);
    expect(names.slice(names.indexOf('schedule_create'), names.indexOf('computer_use') + 1)).toEqual([
      'schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit', 'computer_use',
    ]);
    expect(JSON.stringify(actual)).toBe(JSON.stringify(full));
    expect(await readdir(join(agentHome, 'plugins'))).toContain('package.json');
  } finally { await inspector.close(); await rm(home, {recursive: true, force: true}); }
}, 30_000);
