import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { inspectAgentPluginsDirectory } from '../src/resident-catalog.js';
import { definitionsForRole } from '@nano/product-contracts/capabilities';
import { ConfigurationInspector, prepareProfile, RuntimeClient } from '../lib/client.js';
import type { AgentConfiguration } from '../src/index.js';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

export type CatalogPayload = {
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

export function normalizeCatalog(catalog: CatalogPayload) {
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

describe('refactor-1019 resident capability catalog parity', () => {
  it('reads only the committed profile while DSH is replacing package.json', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-profile-commit-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const manifest = join(dir, 'package.json');
    const pending = manifest + '.4192526b66cb.tmp';
    await writeFile(manifest, JSON.stringify({ nano: { agentContextDefaultInitialized: true } }));
    await writeFile(pending, '{"dependencies":');
    expect(await inspectAgentPluginsDirectory(dir)).toEqual({ kind: 'standard', contextBundleEnabled: false });
    await writeFile(manifest, JSON.stringify({ dependencies: { 'custom-plugin': '1' } }));
    expect(await inspectAgentPluginsDirectory(dir)).toEqual({ kind: 'custom' });
    await writeFile(manifest, '{}');
    await mkdir(manifest + '.12345678abcd.tmp');
    expect(await inspectAgentPluginsDirectory(dir)).toEqual({ kind: 'custom' });
    await rm(manifest + '.12345678abcd.tmp', { recursive: true });
    await writeFile(join(dir, 'owner-plugin.tmp'), '');
    expect(await inspectAgentPluginsDirectory(dir)).toEqual({ kind: 'custom' });
  });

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

    await mkdir(join(wsClean, '.agents', 'skills', 'demo-skill'), { recursive: true });
    await writeFile(
      join(wsClean, '.agents', 'skills', 'demo-skill', 'SKILL.md'),
      '---\nname: demo-skill\ndescription: Parity test skill\n---\nHello parity.\n',
    );
    await writeFile(join(wsEnv, '.env'), 'SECRET_TOKEN=local-only\n');
    await writeFile(join(wsEnv, 'README.md'), '# Project with .env\n');

    await writeFile(
      join(homeOptOutDeps, 'plugins', 'package.json'),
      JSON.stringify({ name: 'optout-deps', dependencies: { 'dsh-agent-context': 'workspace:*' }, dsh: { profile: { bundles: [] } } }),
    );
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
          expect(resident.tools.map(tool => tool.name)).toContain('exit_plan_mode');
          if (index > 1) {
            expect(residentElapsed, `Resident catalog unexpectedly slow for ${tc.label}`).toBeLessThan(1000);
          }
          if (tc.validationOnly) expect(resident.workflows).toEqual([]);
          if (!tc.config.workspace) expect(resident.tools.filter(t => t.source_group === 'workspace')).toEqual([]);
          if (tc.label.includes('opt-out')) expect(resident.tools.some(t => t.name === 'notes')).toBe(false);
        }),
      );
    }

    expect(reverseInspectCalls).toBe(0);

    const warmStart = performance.now();
    await runtime.rpc.request('configuration.catalog', {
      cwd: wsEnv,
      config: { ...baseAgent, agentId: 'parity-env', workspace: wsEnv },
      residentOnly: true,
    });
    expect(performance.now() - warmStart).toBeLessThan(300);

    const sessionEntries = await readdir(join(execHome, 'sessions')).catch(() => []);
    expect(sessionEntries.filter(name => name.startsWith('preview-'))).toEqual([]);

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
});
