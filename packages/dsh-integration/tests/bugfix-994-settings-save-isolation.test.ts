import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { definitionsForRole } from '@nano/product-contracts/capabilities';
import {
  CAPABILITY_SENSITIVE_FIELDS,
  CapabilityState,
  LIGHTWEIGHT_CONFIGURATION_FIELDS,
  requiresCapabilityPreparation,
} from '../src/capability-state.js';
import { KnowledgeRuntime } from '../src/knowledge/runtime.js';
import { ConfigurationInspector, InspectionError, prepareProfile, RuntimeClient } from '../lib/client.js';
import type { AgentConfiguration } from '../src/index.js';

const temps: string[] = [];
afterEach(async () => {
  while (temps.length) await rm(temps.pop()!, { recursive: true, force: true });
});

function baseConfig(overrides: Partial<AgentConfiguration> = {}): AgentConfiguration {
  return {
    agentId: 'agent-1',
    agentHome: '/tmp/agent-1',
    displayName: 'Agent One',
    revision: '1',
    provider: 'openai',
    model: 'gpt-6.2',
    reasoningEffort: 'medium',
    maxTokens: 4096,
    modelFallbacks: [],
    features: Object.fromEntries(definitionsForRole(false, undefined, 'single_thread').map(feature => [feature.key, false])),
    toolAllowlist: ['read', 'bash'],
    skillSelection: { mode: 'explicit_denylist', names: [] },
    skillRoots: [],
    workspace: '/tmp/ws-1',
    mode: 'single_thread',
    executionMode: 'super',
    collaborationScope: 'team',
    extensions: {},
    knowledge: { enabled: true, memoryMode: 'document' },
    approval: { enabled: true, rules: 'dsh' },
    ...overrides,
  };
}

describe('bugfix-994 capability preparation classification & lightweight reservation', () => {
  it('classifies every AgentConfiguration key exhaustively and fails closed on unknown keys', () => {
    const sample = baseConfig({
      workerRuntime: 'dsh',
      workerRuntimes: ['dsh'],
      workerPolicy: { allowedRuntimes: ['dsh'] },
      workflow: { outputTokenTarget: 1000 },
      executionNode: { id: 'node-1', name: 'MacBook' },
      personal: { bindingId: 'b1', ownerId: 'u1', conversationId: 'c1', epoch: 1 },
      modelRouteFrozen: false,
      pinnedWorkerModel: false,
      freshDefaultWorkspace: true,
    });
    for (const key of Object.keys(sample)) {
      const classified = CAPABILITY_SENSITIVE_FIELDS.has(key) || LIGHTWEIGHT_CONFIGURATION_FIELDS.has(key);
      expect(classified, `Unclassified AgentConfiguration key: ${key}`).toBe(true);
      expect(CAPABILITY_SENSITIVE_FIELDS.has(key) && LIGHTWEIGHT_CONFIGURATION_FIELDS.has(key), `Key in both sets: ${key}`).toBe(false);
    }

    // Unknown future key must fail-closed to full capability preparation.
    const prev = baseConfig();
    const nextWithUnknown = { ...baseConfig(), unknownFutureCapabilityFlag: true } as unknown as AgentConfiguration;
    expect(requiresCapabilityPreparation(prev, nextWithUnknown)).toBe(true);
  });

  it('skips capability preparation for lightweight model/profile/scope edits and requires it for capability/environment edits', () => {
    const prev = baseConfig();
    expect(requiresCapabilityPreparation(undefined, prev)).toBe(true);
    expect(requiresCapabilityPreparation(prev, baseConfig({
      revision: '2',
      displayName: 'Renamed',
      provider: 'anthropic',
      model: 'gpt-6.3',
      reasoningEffort: 'high',
      maxTokens: 8192,
      modelFallbacks: [{ provider: 'openai', model: 'gpt-6.2' }],
      collaborationScope: 'owner_only',
    }))).toBe(false);

    // Every capability/environment change must trigger full preparation.
    expect(requiresCapabilityPreparation(prev, baseConfig({ features: { task_graph: true, cron_scheduling: true } }))).toBe(true);
    expect(requiresCapabilityPreparation(prev, baseConfig({ toolAllowlist: ['read'] }))).toBe(true);
    expect(requiresCapabilityPreparation(prev, baseConfig({ skillSelection: { mode: 'explicit_denylist', names: ['foo'] } }))).toBe(true);
    expect(requiresCapabilityPreparation(prev, baseConfig({ workspace: '/tmp/ws-2' }))).toBe(true);
    expect(requiresCapabilityPreparation(prev, baseConfig({ agentHome: '/tmp/agent-2' }))).toBe(true);
    expect(requiresCapabilityPreparation(prev, baseConfig({ extensions: { workspace: '/tmp/ext.json' } }))).toBe(true);
    expect(requiresCapabilityPreparation(prev, baseConfig({ executionMode: 'native' }))).toBe(true);
    expect(requiresCapabilityPreparation(prev, baseConfig({ knowledge: { enabled: false, memoryMode: 'document' } }))).toBe(true);
    expect(requiresCapabilityPreparation(prev, baseConfig({ knowledge: { enabled: true, memoryMode: 'legacy' } }))).toBe(true);
    expect(requiresCapabilityPreparation(prev, baseConfig({ knowledge: { enabled: true, memoryMode: 'document', globalSkillRoot: '/tmp/g' } }))).toBe(true);
  });

  it('reserves lightweight edits so configuration.apply matches() passes and concurrent writes still conflict', () => {
    const state = new CapabilityState((_cfg, names) => names);
    const next = baseConfig({ revision: '2', model: 'gpt-6.3' });
    expect(state.prepareLightweight({ operationId: 'op-1', fingerprint: 'fp-1', config: next })).toEqual({ ready: true });
    expect(state.matches('agent-1', 'op-1', 'fp-1', next)).toBe(true);

    // A conflicting concurrent operation must still be blocked with capability_busy.
    const conflict = state.prepareLightweight({
      operationId: 'op-2',
      fingerprint: 'fp-2',
      config: baseConfig({ revision: '3', model: 'gpt-6.4' }),
    });
    expect(conflict).toMatchObject({
      ready: false,
      error_code: 'capability_in_use',
      blocks: [{ code: 'capability_busy', target: { kind: 'feature', name: 'configuration' } }],
    });

    state.release('agent-1', 'op-1');
    expect(state.prepareLightweight({ operationId: 'op-2', fingerprint: 'fp-2', config: next })).toEqual({ ready: true });
  });
});

describe('bugfix-994 & refactor-1019 resident catalog eligibility, validationOnly, and isolation', () => {
  it('serves clean, non-empty, and .env workspaces in resident runtime while isolating unmounted custom/malformed profiles', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nano-994-root-'));
    const cleanWs = await mkdtemp(join(tmpdir(), 'nano-994-clean-ws-'));
    const cleanHome = await mkdtemp(join(tmpdir(), 'nano-994-clean-home-'));
    const envWs = await mkdtemp(join(tmpdir(), 'nano-994-env-ws-'));
    const customPluginHome = await mkdtemp(join(tmpdir(), 'nano-994-plugin-home-'));
    const malformedHome = await mkdtemp(join(tmpdir(), 'nano-994-bad-profile-'));
    const execHome = await mkdtemp(join(tmpdir(), 'nano-994-exec-'));
    temps.push(root, cleanWs, cleanHome, envWs, customPluginHome, malformedHome, execHome);

    // Non-empty normal workspace + shipped-only agentHome/plugins (dsh-agent-context + empty cordis.patch.yml).
    await writeFile(join(cleanWs, 'README.md'), '# Existing agent workspace\n');
    await mkdir(join(cleanHome, 'plugins'), { recursive: true });
    await writeFile(join(cleanHome, 'plugins', 'package.json'), JSON.stringify({
      name: 'nano-workspace-profile',
      dependencies: { 'dsh-agent-context': 'workspace:*' },
      dsh: { profile: { bundles: ['dsh-agent-context'] } },
    }));
    await writeFile(join(cleanHome, 'plugins', 'cordis.patch.yml'), '[]\n');

    // Workspace with .env is now resident-eligible (zero subprocesses).
    await writeFile(join(envWs, '.env'), 'FOO=bar\n');
    const nestedCwd = join(envWs, 'nested');
    await mkdir(nestedCwd, { recursive: true });

    // Agent home with unmounted custom plugin patch must fall back to isolated inspector.
    await mkdir(join(customPluginHome, 'plugins'), { recursive: true });
    await writeFile(join(customPluginHome, 'plugins', 'package.json'), JSON.stringify({
      name: 'nano-workspace-profile',
      dependencies: { 'my-custom-plugin': '1.0.0' },
      dsh: { profile: { bundles: ['dsh-agent-context', 'my-custom-plugin'] } },
    }));
    await writeFile(join(customPluginHome, 'plugins', 'cordis.patch.yml'), '- id: my-custom-plugin\n');

    // Malformed non-array dsh.profile.bundles must fail closed to isolated inspector.
    await mkdir(join(malformedHome, 'plugins'), { recursive: true });
    await writeFile(join(malformedHome, 'plugins', 'package.json'), JSON.stringify({
      name: 'bad-profile',
      dsh: { profile: { bundles: 'dsh-agent-context' } },
    }));

    const events: Array<Record<string, unknown>> = [];
    const providers = { fixture: { api: 'openai-completions', baseURL: 'http://127.0.0.1:9', apiKeyEnv: 'NANO_TEST_PROVIDER_KEY', models: [{ id: 'test', contextWindow: 128000 }] } };
    const inspector = new ConfigurationInspector({
      root,
      env: { NANO_TEST_PROVIDER_KEY: 'deferred-test-value' },
      onLog: line => {
        if (line.startsWith('{"component":"node.configuration-inspector"')) events.push(JSON.parse(line));
      },
    });
    await prepareProfile(execHome, [{ id: 'llm-pi-ai', config: { providers } }], { agentDeletion: true });
    const runtime = new RuntimeClient({ home: execHome, cwd: cleanWs, inspector, env: { NANO_TEST_PROVIDER_KEY: 'deferred-test-value' } });
    try {
      await runtime.rpc.request('initialize', { protocol: 1, agents: [], bindings: [], providers });

      // 1) Clean non-empty existing agent workspace runs in resident runtime (zero inspector spawns).
      const cleanResult = await runtime.rpc.request('configuration.catalog', {
        cwd: cleanWs,
        config: baseConfig({ agentId: 'clean-agent', provider: 'fixture', model: 'test', workspace: cleanWs, agentHome: cleanHome, extensions: { global: join(root, 'missing-plugins.json') } }),
      }) as { tools: unknown[]; skills: unknown[]; workflows: unknown[] };
      expect(Array.isArray(cleanResult.tools)).toBe(true);

      // 2) validationOnly returns workflows: [] in resident runtime too.
      const valResult = await runtime.rpc.request('configuration.catalog', {
        validationOnly: true,
        cwd: cleanWs,
        config: baseConfig({ agentId: 'clean-agent', provider: 'fixture', model: 'test', workspace: cleanWs, agentHome: cleanHome, extensions: { global: join(root, 'missing-plugins.json') } }),
      }) as { workflows: unknown[] };
      expect(valResult.workflows).toEqual([]);

      // 3) Workspace with .env and subdirectory of .env workspace both run in resident runtime.
      await runtime.rpc.request('configuration.catalog', {
        cwd: envWs,
        config: baseConfig({ agentId: 'env-agent', provider: 'fixture', model: 'test', workspace: envWs, agentHome: cleanHome }),
      });
      await runtime.rpc.request('configuration.catalog', {
        cwd: nestedCwd,
        config: baseConfig({ agentId: 'nested-env-agent', provider: 'fixture', model: 'test', workspace: envWs, agentHome: cleanHome }),
      });
      expect(events.filter(e => e.event === 'inspection.start')).toHaveLength(0);

      // 4) Unmounted custom plugin and malformed profile fail closed to isolated inspector.
      await runtime.rpc.request('configuration.catalog', {
        cwd: cleanWs,
        config: baseConfig({ agentId: 'plugin-agent', provider: 'fixture', model: 'test', workspace: cleanWs, agentHome: customPluginHome }),
      }).catch(() => {});
      await runtime.rpc.request('configuration.catalog', {
        cwd: cleanWs,
        config: baseConfig({ agentId: 'bad-profile-agent', provider: 'fixture', model: 'test', workspace: cleanWs, agentHome: malformedHome }),
      }).catch(() => {});

      const starts = events.filter(e => e.event === 'inspection.start');
      expect(starts.map(e => e.agent_id)).toEqual(['plugin-agent', 'bad-profile-agent']);
    } finally {
      runtime.process.kill('SIGKILL');
      await runtime.exited;
      await inspector.close();
    }
  }, 45_000);

  it('keeps InspectionError code intact for catalog_timeout and catalog_busy', () => {
    const timeout = new InspectionError('catalog_timeout', 'Capability inspection deadline exceeded');
    const busy = new InspectionError('catalog_busy', 'Capability inspections are busy');
    expect(timeout.code).toBe('catalog_timeout');
    expect(busy.code).toBe('catalog_busy');
  });

  it('bypasses ConfigurationInspector for lightweight model edits and preserves catalog_timeout/catalog_busy over stdio RPC', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-994-rpc-'));
    const ws = join(dir, 'ws');
    const home = join(dir, 'execution');
    await mkdir(ws, { recursive: true });
    temps.push(dir);

    const providers = {
      fixture: {
        api: 'openai-completions',
        baseURL: 'http://127.0.0.1:9',
        apiKeyEnv: 'NANO_TEST_PROVIDER_KEY',
        models: [
          { id: 'test-a', contextWindow: 128000 },
          { id: 'test-b', contextWindow: 128000 },
        ],
      },
    };
    await prepareProfile(home, [{ id: 'llm-pi-ai', config: { providers } }], { agentDeletion: true });

    let inspectCalls = 0;
    let nextError: InspectionError | null = null;
    const stubInspector = {
      inspect: async () => {
        inspectCalls += 1;
        if (nextError) throw nextError;
        return { tools: [], skills: [], workflows: [] };
      },
      invalidate: () => {},
    } as unknown as ConfigurationInspector;

    const initialConfig = {
      agentId: 'rpc-agent',
      workspace: ws,
      features: Object.fromEntries(definitionsForRole(false, undefined, 'single_thread').map(f => [f.key, false])),
      revision: '1',
      provider: 'fixture',
      model: 'test-a',
      displayName: 'Original',
      mode: 'single_thread' as const,
    };

    const runtime = new RuntimeClient({ home, cwd: dir, inspector: stubInspector, env: { NANO_TEST_PROVIDER_KEY: 'key' } });
    try {
      await runtime.rpc.request('initialize', { protocol: 1, agents: [initialConfig], bindings: [], providers });

      // 1) Lightweight model + displayName change must NOT call inspector.inspect at all, and apply succeeds.
      const nextLight = { ...initialConfig, revision: '2', model: 'test-b', displayName: 'Renamed' };
      const lightPrep = await runtime.rpc.request('configuration.prepare', {
        operationId: 'op-light',
        fingerprint: 'fp-light',
        config: nextLight,
      });
      expect(lightPrep).toMatchObject({ ready: true });
      expect(inspectCalls).toBe(0);

      const applied = await runtime.rpc.request('configuration.apply', {
        ...nextLight,
        operationId: 'op-light',
        fingerprint: 'fp-light',
      });
      expect(applied).toMatchObject({ effective: true, revision: '2' });

      // 2) Standard capability-sensitive edit runs in resident runtime with zero inspector calls,
      //    enforcing dependency rules (task_graph without cron_scheduling fails; with cron_scheduling succeeds).
      const invalidResidentCap = { ...nextLight, revision: '3', features: { ...nextLight.features, task_graph: true } };
      const invalidPrep = await runtime.rpc.request('configuration.prepare', {
        operationId: 'op-invalid-cap',
        fingerprint: 'fp-invalid-cap',
        config: invalidResidentCap,
      });
      expect(invalidPrep).toMatchObject({ ready: false });
      expect(inspectCalls).toBe(0);

      const nextResidentCap = { ...nextLight, revision: '3', features: { ...nextLight.features, cron_scheduling: true, task_graph: true } };
      const residentCapPrep = await runtime.rpc.request('configuration.prepare', {
        operationId: 'op-resident-cap',
        fingerprint: 'fp-resident-cap',
        config: nextResidentCap,
      });
      expect(residentCapPrep).toMatchObject({ ready: true });
      expect(inspectCalls).toBe(0);
      await runtime.rpc.request('configuration.release', { agentId: nextResidentCap.agentId, operationId: 'op-resident-cap' });

      // 3) Unmounted custom extension falls back to inspector; catalog_timeout propagates across stdio RpcError without collapsing.
      const customManifest = join(dir, 'custom-ext.json');
      await writeFile(customManifest, JSON.stringify([{ module: './custom.mjs' }]));
      const nextCap = { ...nextResidentCap, revision: '4', extensions: { workspace: customManifest } };
      nextError = new InspectionError('catalog_timeout', 'Capability inspection deadline exceeded');
      const timeoutPrep = await runtime.rpc.request('configuration.prepare', {
        operationId: 'op-timeout',
        fingerprint: 'fp-timeout',
        config: nextCap,
      });
      expect(inspectCalls).toBe(1);
      expect(timeoutPrep).toMatchObject({ ready: false, error_code: 'catalog_timeout' });

      // 4) catalog_busy also propagates intact across stdio RpcError.
      nextError = new InspectionError('catalog_busy', 'Capability inspections are busy');
      const busyPrep = await runtime.rpc.request('configuration.prepare', {
        operationId: 'op-busy',
        fingerprint: 'fp-busy',
        config: nextCap,
      });
      expect(inspectCalls).toBe(2);
      expect(busyPrep).toMatchObject({ ready: false, error_code: 'catalog_busy' });
    } finally {
      runtime.process.kill('SIGKILL');
      await runtime.exited;
    }
  }, 30_000);

  it('invokes onSkillsChanged for project and global skill writes while keeping memory writes silent', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-994-knowledge-'));
    const ws = join(dir, 'ws');
    const globalSkillRoot = join(dir, 'global-skills');
    await mkdir(ws, { recursive: true });
    await mkdir(globalSkillRoot, { recursive: true });
    temps.push(dir);

    const onSkillsChanged = vi.fn();
    const notify = vi.fn();
    const config = baseConfig({
      agentId: 'knowledge-agent',
      workspace: ws,
      agentHome: join(dir, 'home'),
      knowledge: { enabled: true, memoryMode: 'legacy', globalSkillRoot },
    });
    const fakeAgent = { id: 'sess-1', session: { header: { id: 'sess-1', cwd: ws } } } as never;
    const runtimeStub = Object.create(KnowledgeRuntime.prototype) as KnowledgeRuntime & Record<string, unknown>;
    Object.assign(runtimeStub, {
      children: new WeakMap(),
      options: { onSkillsChanged, notify },
      isWorkWorker: () => false,
      config: () => config,
      checkReview: () => {},
      changed: vi.fn().mockResolvedValue(undefined),
      files: () => ({
        memory: async () => ({ action: 'append', path: join(ws, 'MEMORY.md') }),
        skill: async (change: { scope?: string; name: string }) => ({
          action: 'create',
          name: change.name,
          scope: change.scope === 'global' ? 'global' : 'project',
          path: join(change.scope === 'global' ? globalSkillRoot : ws, change.name, 'SKILL.md'),
        }),
      }),
    });

    const exec = { agent: fakeAgent, callId: 'call-1', signal: new AbortController().signal } as never;
    await runtimeStub.memory(exec, { action: 'append', target: 'memory', content: 'remembered fact' } as never);
    expect(onSkillsChanged).not.toHaveBeenCalled();

    await runtimeStub.skill(exec, { action: 'create', name: 'local-skill', scope: 'project', content: '---\nname: local-skill\n---\n' } as never);
    expect(onSkillsChanged).toHaveBeenLastCalledWith({ agentId: 'knowledge-agent', scope: 'project' });

    await runtimeStub.skill(exec, { action: 'create', name: 'shared-skill', scope: 'global', content: '---\nname: shared-skill\n---\n' } as never);
    expect(onSkillsChanged).toHaveBeenLastCalledWith({ scope: 'global' });
    expect(onSkillsChanged).toHaveBeenCalledTimes(2);
  });
});
