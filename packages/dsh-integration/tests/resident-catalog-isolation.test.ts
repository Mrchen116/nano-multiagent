import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { definitionsForRole } from '@nano/product-contracts/capabilities';
import { ConfigurationInspector, prepareProfile, RuntimeClient } from '../lib/client.js';
import type { AgentConfiguration } from '../src/index.js';

type CatalogPayload = {
  tools: Array<{
    name: string;
    description?: string;
    parameters?: unknown;
    source_group?: string;
    enabled?: boolean;
    plugin_bundle?: string;
    plugin_title?: unknown;
  }>;
  skills: Array<{ name: string; description?: string; source?: string; origin?: string }>;
  workflows: Array<{ name: string; description?: string }>;
};

function normalizeCatalog(catalog: CatalogPayload) {
  return {
    tools: [...catalog.tools]
      .map(tool => ({
        name: tool.name,
        description: tool.description ?? '',
        parameters: tool.parameters,
        source_group: tool.source_group,
        enabled: tool.enabled,
        plugin_bundle: tool.plugin_bundle,
        plugin_title: tool.plugin_title,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    skills: [...catalog.skills]
      .map(skill => ({
        name: skill.name,
        description: skill.description ?? '',
        source: skill.source,
        origin: skill.origin,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    workflows: [...catalog.workflows]
      .map(wf => ({ name: wf.name, description: wf.description ?? '' }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe('refactor-1019 resident capability catalog isolation', () => {
  it('isolates globalPluginTools, live declarative extensions, preview home, and concurrent multi-key sampling without polluting live agents', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-resident-isolation-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const execHome = join(dir, 'execution');
    const inspectRoot = join(dir, 'inspections');
    const wsA = join(dir, 'ws-a');
    const wsB = join(dir, 'ws-b');
    const wsFresh = join(dir, 'ws-fresh');
    const wsPreviewLegacy = join(dir, 'ws-preview-legacy');
    const altStandardHome = join(dir, 'alt-home');
    await Promise.all([
      mkdir(wsA, { recursive: true }),
      mkdir(wsB, { recursive: true }),
      mkdir(wsFresh, { recursive: true }),
      mkdir(join(wsPreviewLegacy, '.nanoassistant', 'plugins'), { recursive: true }),
      mkdir(join(wsPreviewLegacy, '.nanoassistant', 'workflows'), { recursive: true }),
      mkdir(altStandardHome, { recursive: true }),
    ]);

    // Legacy workspace files that preview (agentId === 'preview' && !agentHome) must ignore.
    await writeFile(
      join(wsPreviewLegacy, '.nanoassistant', 'plugins', 'package.json'),
      JSON.stringify({ name: 'legacy-optout', nano: { agentContextDefaultInitialized: true }, dsh: { profile: { bundles: [] } } }),
    );
    await writeFile(
      join(wsPreviewLegacy, '.nanoassistant', 'workflows', 'local-only.js'),
      '// nano-workflow: {"description":"Local workflow hidden from preview"}\nexport default async () => {};\n',
    );

    const globalPluginFile = join(dir, 'global-ext.mjs');
    const globalManifest = join(dir, 'global-extensions.json');
    await writeFile(
      globalPluginFile,
      `export const name = 'global-ext-fixture';
       export const inject = ['tools'];
       export function apply(ctx) {
         ctx.tools.register({
           name: 'global_ext_tool',
           description: 'Global declarative tool',
           parameters: { type: 'object', properties: { q: { type: 'string' } } },
           output: { schema: { type: 'object' }, render: () => [{ type: 'text', text: 'ok' }] },
           execute: async () => ({ ok: true }),
         });
       }`,
    );
    await writeFile(globalManifest, JSON.stringify([{ module: './global-ext.mjs' }]));

    const agentPluginFile = join(dir, 'agent-ext.mjs');
    const agentManifest = join(dir, 'agent-extensions.json');
    await writeFile(
      agentPluginFile,
      `export const name = 'agent-ext-fixture';
       export const inject = ['tools'];
       export function apply(ctx) {
         ctx.tools.register({
           name: 'agent_decl_tool',
           description: 'Agent declarative tool',
           parameters: { type: 'object', properties: { id: { type: 'string' } } },
           output: { schema: { type: 'object' }, render: () => [{ type: 'text', text: 'ok' }] },
           execute: async () => ({ ok: true }),
         });
       }`,
    );
    await writeFile(agentManifest, JSON.stringify([{ module: './agent-ext.mjs' }]));

    const providers = {
      fixture: {
        api: 'openai-completions',
        baseURL: 'http://127.0.0.1:9',
        apiKeyEnv: 'NANO_TEST_PROVIDER_KEY',
        models: [{ id: 'test', contextWindow: 128000 }],
      },
    };
    const env = { NANO_TEST_PROVIDER_KEY: 'test-key' };
    await prepareProfile(execHome, [{ id: 'llm-pi-ai', config: { providers } }], { agentDeletion: true });

    const realInspector = new ConfigurationInspector({ root: inspectRoot, env, maxWorkers: 2 });
    cleanups.push(() => realInspector.close());

    const runtime = new RuntimeClient({ home: execHome, cwd: dir, env });
    cleanups.push(async () => {
      runtime.process.kill('SIGKILL');
      await runtime.exited;
    });

    const singleFeatures = Object.fromEntries(definitionsForRole(false, undefined, 'single_thread').map(f => [f.key, false]));
    const globalFeatures = Object.fromEntries(definitionsForRole(false, undefined, 'global').map(f => [f.key, true]));

    const agentA: AgentConfiguration = {
      agentId: 'agent-a',
      workspace: wsA,
      revision: '1',
      provider: 'fixture',
      model: 'test',
      mode: 'single_thread',
      features: singleFeatures,
      toolAllowlist: ['read'],
      extensions: { global: globalManifest, agent: agentManifest },
    };
    const agentB: AgentConfiguration = {
      agentId: 'agent-b',
      workspace: wsB,
      revision: '1',
      provider: 'fixture',
      model: 'test',
      mode: 'single_thread',
      features: singleFeatures,
    };

    await runtime.rpc.request('initialize', { protocol: 1, agents: [agentA, agentB], bindings: [], providers });
    await runtime.rpc.request('session.ensure', { sessionId: 'sess-a', agentId: 'agent-a', revision: '1', ownerId: 'owner', cwd: wsA });
    const liveToolsBefore = ((await runtime.rpc.request('session.capabilities', { sessionId: 'sess-a' })) as { tools: string[] }).tools;
    expect(liveToolsBefore).toContain('read');
    const shell = process.platform === 'win32' ? 'pwsh' : 'bash';
    const shells = (tools: string[]) => tools.filter(name => name === 'bash' || name === 'pwsh');
    expect(shells(liveToolsBefore)).toEqual([]);

    const [resA, resB, resFresh, resGlobal, resPersonal] = await Promise.all([
      runtime.rpc.request('configuration.catalog', { cwd: wsA, config: agentA, residentOnly: true }) as Promise<CatalogPayload>,
      runtime.rpc.request('configuration.catalog', { cwd: wsB, config: agentB, residentOnly: true }) as Promise<CatalogPayload>,
      runtime.rpc.request('configuration.catalog', {
        cwd: wsFresh,
        config: { ...agentB, agentId: 'agent-fresh', workspace: wsFresh, extensions: { global: join(dir, 'absent-global.json') } },
        freshDefaultWorkspace: true,
        residentOnly: true,
      }) as Promise<CatalogPayload>,
      runtime.rpc.request('configuration.catalog', {
        cwd: wsB,
        config: { ...agentB, agentId: 'agent-global-concurrent', mode: 'global', executionMode: 'super', features: globalFeatures },
        residentOnly: true,
      }) as Promise<CatalogPayload>,
      runtime.rpc.request('configuration.catalog', {
        cwd: wsB,
        config: {
          ...agentB,
          agentId: 'agent-personal-concurrent',
          mode: 'global',
          executionMode: 'super',
          features: globalFeatures,
          personal: { bindingId: 'b1', ownerId: 'o1', conversationId: 'c1', epoch: 1 },
        },
        residentOnly: true,
      }) as Promise<CatalogPayload>,
    ]);

    for (const catalog of [resA, resFresh, resGlobal, resPersonal]) {
      expect(catalog.tools.filter(t => t.name === 'read_handoff')).toHaveLength(1);
    }
    expect(resGlobal.tools.length).toBeGreaterThan(0);
    expect(resPersonal.tools.length).toBeGreaterThan(0);

    expect(resA.tools.some(t => t.name === 'global_ext_tool')).toBe(true);
    expect(resA.tools.some(t => t.name === 'agent_decl_tool')).toBe(true);
    expect(resB.tools.some(t => t.name === 'global_ext_tool')).toBe(false);
    expect(resB.tools.some(t => t.name === 'agent_decl_tool')).toBe(false);
    expect(resFresh.tools.some(t => t.name === 'global_ext_tool')).toBe(false);

    const isolatedA = await realInspector.inspect({ method: 'catalog', cwd: wsA, config: agentA, providers }) as CatalogPayload;
    expect(normalizeCatalog(resA)).toEqual(normalizeCatalog(isolatedA));

    const resARemovedExt = await runtime.rpc.request('configuration.catalog', {
      cwd: wsA,
      config: { ...agentA, extensions: { global: globalManifest } },
      residentOnly: true,
    }) as CatalogPayload;
    expect(resARemovedExt.tools.some(t => t.name === 'global_ext_tool')).toBe(true);
    expect(resARemovedExt.tools.some(t => t.name === 'agent_decl_tool')).toBe(false);

    const resAAltHome = await runtime.rpc.request('configuration.catalog', {
      cwd: wsA,
      config: { ...agentA, agentHome: altStandardHome },
      residentOnly: true,
    }) as CatalogPayload;
    expect(resAAltHome.tools.some(t => t.name === 'agent_decl_tool')).toBe(true);

    const previewConfig: AgentConfiguration = {
      agentId: 'preview',
      workspace: wsPreviewLegacy,
      revision: '1',
      provider: 'fixture',
      model: 'test',
      mode: 'single_thread',
      features: singleFeatures,
    };
    const [resPreview, isoPreview] = await Promise.all([
      runtime.rpc.request('configuration.catalog', { cwd: wsPreviewLegacy, config: previewConfig, residentOnly: true }) as Promise<CatalogPayload>,
      realInspector.inspect({ method: 'catalog', cwd: wsPreviewLegacy, config: previewConfig, providers }) as Promise<CatalogPayload>,
    ]);
    expect(normalizeCatalog(resPreview)).toEqual(normalizeCatalog(isoPreview));
    expect(resPreview.tools.some(t => t.name === 'notes')).toBe(true);
    expect(resPreview.workflows.some(w => w.name === 'local-only')).toBe(false);

    const liveToolsAfter = ((await runtime.rpc.request('session.capabilities', { sessionId: 'sess-a' })) as { tools: string[] }).tools;
    expect(liveToolsAfter).toEqual(liveToolsBefore);
    const updatedA: AgentConfiguration = { ...agentA, revision: '2', toolAllowlist: ['read', shell] };
    await expect(runtime.rpc.request('configuration.apply', updatedA)).resolves.toMatchObject({ effective: true, revision: '2' });
    const liveToolsUpdated = ((await runtime.rpc.request('session.capabilities', { sessionId: 'sess-a' })) as { tools: string[] }).tools;
    expect(shells(liveToolsUpdated)).toEqual([shell]);

    const sessionEntries = await readdir(join(execHome, 'sessions')).catch(() => []);
    expect(sessionEntries.filter(name => name.startsWith('preview-'))).toEqual([]);
  }, 120_000);
});
