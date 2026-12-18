import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { definitionsForRole } from '@nano/product-contracts/capabilities';
import { ConfigurationInspector, prepareProfile, RuntimeClient } from '../lib/client.js';
import type { AgentConfiguration } from '../src/index.js';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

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
  model_reasoning?: Record<string, { default: string; levels: string[] }>;
};

function normalizeCatalog(catalog: CatalogPayload) {
  return {
    tools: [...catalog.tools]
      .map(tool => ({
        name: tool.name,
        description: tool.description ?? '',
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

describe('refactor-1019 resident capability catalog parity & isolation', () => {
  it('matches isolated inspector output across roles, modes, opt-outs, .env workspaces, and leaves zero preview sessions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-resident-parity-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const execHome = join(dir, 'execution');
    const inspectRoot = join(dir, 'inspections');
    const wsClean = join(dir, 'ws-clean');
    const wsEnv = join(dir, 'ws-env');
    const wsFresh = join(dir, 'ws-fresh');
    const homeOptOutDeps = join(dir, 'home-optout-deps');
    const homeOptOutFlag = join(dir, 'home-optout-flag');
    await Promise.all([
      mkdir(wsClean, { recursive: true }),
      mkdir(wsEnv, { recursive: true }),
      mkdir(wsFresh, { recursive: true }),
      mkdir(join(homeOptOutDeps, 'plugins'), { recursive: true }),
      mkdir(join(homeOptOutFlag, 'plugins'), { recursive: true }),
    ]);

    // Populate wsClean with a project skill and a workflow file to verify real disk discovery parity.
    await mkdir(join(wsClean, '.agents', 'skills', 'demo-skill'), { recursive: true });
    await writeFile(
      join(wsClean, '.agents', 'skills', 'demo-skill', 'SKILL.md'),
      '---\nname: demo-skill\ndescription: Parity test skill\n---\nHello parity.\n',
    );
    await writeFile(join(wsEnv, '.env'), 'SECRET_TOKEN=local-only\n');
    await writeFile(join(wsEnv, 'README.md'), '# Project with .env\n');

    // Explicit dsh-agent-context opt-out via dependencies (without bundles).
    await writeFile(
      join(homeOptOutDeps, 'plugins', 'package.json'),
      JSON.stringify({ name: 'optout-deps', dependencies: { 'dsh-agent-context': 'workspace:*' }, dsh: { profile: { bundles: [] } } }),
    );
    // Explicit dsh-agent-context opt-out via nano.agentContextDefaultInitialized flag.
    await writeFile(
      join(homeOptOutFlag, 'plugins', 'package.json'),
      JSON.stringify({ name: 'optout-flag', nano: { agentContextDefaultInitialized: true }, dsh: { profile: { bundles: [] } } }),
    );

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

    let reverseInspectCalls = 0;
    const rejectingInspector = {
      inspect: async () => {
        reverseInspectCalls += 1;
        throw new Error('resident-only parity test must not call reverse inspector');
      },
      invalidate: () => {},
    } as unknown as ConfigurationInspector;

    const realInspector = new ConfigurationInspector({ root: inspectRoot, env, maxWorkers: 2 });
    cleanups.push(() => realInspector.close());

    const runtime = new RuntimeClient({ home: execHome, cwd: dir, env, inspector: rejectingInspector });
    cleanups.push(async () => {
      runtime.process.kill('SIGKILL');
      await runtime.exited;
    });

    const singleFeatures = Object.fromEntries(definitionsForRole(false, undefined, 'single_thread').map(f => [f.key, false]));
    const globalFeatures = Object.fromEntries(definitionsForRole(false, undefined, 'global').map(f => [f.key, true]));

    const baseAgent: AgentConfiguration = {
      agentId: 'parity-single',
      workspace: wsClean,
      revision: '1',
      provider: 'fixture',
      model: 'test',
      mode: 'single_thread',
      features: singleFeatures,
    };

    await runtime.rpc.request('initialize', { protocol: 1, agents: [baseAgent], bindings: [], providers });

    const cases: Array<{ label: string; cwd: string; config: AgentConfiguration; freshDefaultWorkspace?: boolean; validationOnly?: boolean }> = [
      { label: 'single_thread default allowlist', cwd: wsClean, config: baseAgent },
      { label: 'single_thread explicit allowlist', cwd: wsClean, config: { ...baseAgent, agentId: 'parity-allow', toolAllowlist: ['read', 'workflow'] } },
      { label: 'single_thread with .env workspace', cwd: wsEnv, config: { ...baseAgent, agentId: 'parity-env', workspace: wsEnv } },
      { label: 'global super mode', cwd: wsClean, config: { ...baseAgent, agentId: 'parity-global-super', mode: 'global', executionMode: 'super', features: globalFeatures } },
      { label: 'global native mode', cwd: wsClean, config: { ...baseAgent, agentId: 'parity-global-native', mode: 'global', executionMode: 'native', features: globalFeatures } },
      {
        label: 'personal mode',
        cwd: wsClean,
        config: {
          ...baseAgent,
          agentId: 'parity-personal',
          mode: 'global',
          executionMode: 'super',
          features: globalFeatures,
          personal: { bindingId: 'b1', ownerId: 'owner-1', conversationId: 'conv-1', epoch: 1 },
        },
      },
      { label: 'no workspace (!config.workspace)', cwd: dir, config: { ...baseAgent, agentId: 'parity-no-ws', workspace: undefined } },
      { label: 'dsh-agent-context opt-out via dependencies', cwd: wsClean, config: { ...baseAgent, agentId: 'parity-optout-deps', agentHome: homeOptOutDeps } },
      { label: 'dsh-agent-context opt-out via nano flag', cwd: wsClean, config: { ...baseAgent, agentId: 'parity-optout-flag', agentHome: homeOptOutFlag } },
      { label: 'fresh empty workspace', cwd: wsFresh, config: { ...baseAgent, agentId: 'parity-fresh', workspace: wsFresh }, freshDefaultWorkspace: true },
      { label: 'validationOnly skips workflows', cwd: wsClean, config: baseAgent, validationOnly: true },
    ];

    for (let i = 0; i < cases.length; i += 2) {
      const batch = cases.slice(i, i + 2);
      await Promise.all(
        batch.map(async (tc, offset) => {
          const index = i + offset;
          const started = performance.now();
          const resident = await runtime.rpc.request('configuration.catalog', {
            cwd: tc.cwd,
            config: tc.config,
            freshDefaultWorkspace: tc.freshDefaultWorkspace,
            validationOnly: tc.validationOnly,
            residentOnly: true,
          }) as CatalogPayload;
          const residentElapsed = performance.now() - started;

          const isolated = await realInspector.inspect({
            method: 'catalog',
            cwd: tc.cwd,
            config: tc.config,
            providers,
            freshDefaultWorkspace: tc.freshDefaultWorkspace,
            validationOnly: tc.validationOnly,
          }) as CatalogPayload;

          expect(normalizeCatalog(resident), `Parity mismatch for case: ${tc.label}`).toEqual(normalizeCatalog(isolated));
          if (index > 1) {
            expect(residentElapsed, `Resident catalog unexpectedly slow for ${tc.label}`).toBeLessThan(1000);
          }
          if (tc.validationOnly) {
            expect(resident.workflows).toEqual([]);
          }
          if (!tc.config.workspace) {
            expect(resident.tools.filter(t => t.source_group === 'workspace')).toEqual([]);
          }
          if (tc.label.includes('opt-out')) {
            expect(resident.tools.some(t => t.name === 'notes')).toBe(false);
          }
        }),
      );
    }

    // Zero reverse-RPC inspector spawns occurred for all 11 resident cases.
    expect(reverseInspectCalls).toBe(0);

    // Warm resident catalog call should be fast (< 300ms).
    const warmStart = performance.now();
    await runtime.rpc.request('configuration.catalog', {
      cwd: wsEnv,
      config: { ...baseAgent, agentId: 'parity-env', workspace: wsEnv },
      residentOnly: true,
    });
    expect(performance.now() - warmStart).toBeLessThan(300);

    // Zero preview-* session directories created in the resident DSH home.
    const sessionsDir = join(execHome, 'sessions');
    const sessionEntries = await readdir(sessionsDir).catch(() => []);
    expect(sessionEntries.filter(name => name.startsWith('preview-'))).toEqual([]);

    // Ineligible config with residentOnly: true rejects immediately with diagnostic_code: resident_catalog_ineligible and 0 reverse-RPC calls.
    await expect(
      runtime.rpc.request('configuration.catalog', {
        cwd: wsClean,
        config: { ...baseAgent, extensions: { workspace: './relative-manifest.json' } },
        residentOnly: true,
      }),
    ).rejects.toMatchObject({
      data: { diagnostic_code: 'resident_catalog_ineligible' },
    });
    expect(reverseInspectCalls).toBe(0);
  }, 150_000);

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
      join(wsPreviewLegacy, '.nanoassistant', 'workflows', 'local-only.md'),
      '---\ndescription: Local workflow hidden from preview\n---\n# Local\n',
    );

    // Real global declarative extension and agent-scoped declarative extension.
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
           parameters: { type: 'object', properties: {} },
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
           parameters: { type: 'object', properties: {} },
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
    // Mount agent-a live so globalManifest, agentManifest, and workspace mount are active in resident host.
    await runtime.rpc.request('session.ensure', { sessionId: 'sess-a', agentId: 'agent-a', revision: '1', ownerId: 'owner', cwd: wsA });
    const liveToolsBefore = ((await runtime.rpc.request('session.capabilities', { sessionId: 'sess-a' })) as { tools: string[] }).tools;
    expect(liveToolsBefore).toContain('read');
    expect(liveToolsBefore).not.toContain('bash');

    // 1) Concurrent multi-key resident template sampling must not corrupt ToolSelection or pollute live sessions.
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

    expect(resGlobal.tools.length).toBeGreaterThan(0);
    expect(resPersonal.tools.length).toBeGreaterThan(0);

    // 2) globalPluginTools isolation: Agent A has global_ext_tool & agent_decl_tool; Agent B and freshDefaultWorkspace do NOT.
    expect(resA.tools.some(t => t.name === 'global_ext_tool')).toBe(true);
    expect(resA.tools.some(t => t.name === 'agent_decl_tool')).toBe(true);
    expect(resB.tools.some(t => t.name === 'global_ext_tool')).toBe(false);
    expect(resB.tools.some(t => t.name === 'agent_decl_tool')).toBe(false);
    expect(resFresh.tools.some(t => t.name === 'global_ext_tool')).toBe(false);

    // Parity against isolated inspector for mounted global + agent declarative extensions.
    const isolatedA = await realInspector.inspect({ method: 'catalog', cwd: wsA, config: agentA, providers }) as CatalogPayload;
    expect(normalizeCatalog(resA)).toEqual(normalizeCatalog(isolatedA));

    // 3) Removing extensions.agent on an active agent with live workspace mount must NOT leak agent_decl_tool!
    const resARemovedExt = await runtime.rpc.request('configuration.catalog', {
      cwd: wsA,
      config: { ...agentA, extensions: { global: globalManifest } },
      residentOnly: true,
    }) as CatalogPayload;
    expect(resARemovedExt.tools.some(t => t.name === 'global_ext_tool')).toBe(true);
    expect(resARemovedExt.tools.some(t => t.name === 'agent_decl_tool')).toBe(false);

    // Changing agentHome to a different standard home while keeping extensions.agent must NOT inherit old mount metadata.
    const resAAltHome = await runtime.rpc.request('configuration.catalog', {
      cwd: wsA,
      config: { ...agentA, agentHome: altStandardHome },
      residentOnly: true,
    }) as CatalogPayload;
    expect(resAAltHome.tools.some(t => t.name === 'agent_decl_tool')).toBe(true);

    // 4) isIsolatedPreviewHome (`agentId === 'preview' && !agentHome`) ignores legacy .nanoassistant/plugins & workflows.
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

    // 5) Live session tools remained untouched and ToolSelection still reacts cleanly after concurrent sampling.
    const liveToolsAfter = ((await runtime.rpc.request('session.capabilities', { sessionId: 'sess-a' })) as { tools: string[] }).tools;
    expect(liveToolsAfter).toEqual(liveToolsBefore);
    const updatedA: AgentConfiguration = { ...agentA, revision: '2', toolAllowlist: ['read', 'bash'] };
    await expect(runtime.rpc.request('configuration.apply', updatedA)).resolves.toMatchObject({ effective: true, revision: '2' });
    const liveToolsUpdated = ((await runtime.rpc.request('session.capabilities', { sessionId: 'sess-a' })) as { tools: string[] }).tools;
    expect(liveToolsUpdated).toContain('bash');

    // Zero preview-* sessions created in resident DSH home.
    const sessionEntries = await readdir(join(execHome, 'sessions')).catch(() => []);
    expect(sessionEntries.filter(name => name.startsWith('preview-'))).toEqual([]);
  }, 120_000);
});
