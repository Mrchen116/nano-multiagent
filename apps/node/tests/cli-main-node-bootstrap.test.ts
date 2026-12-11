import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dump as dumpYaml } from 'js-yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import { NodeConfiguration } from '../src/configuration.js';
import { ModelSetup } from '../src/model-setup.js';
import { RuntimePartitions, type PartitionRuntime } from '../src/runtime-partitions.js';
import { WorkerModelCatalogManager, writeWorkerModelsCache } from '../src/worker-models.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

async function createNodeConfig(dir: string, overrides: Record<string, unknown> = {}) {
  const configPath = join(dir, 'gateway.yaml');
  const raw = {
    node: { node_id: 'node-zero-api', user_id: 'user-1', workspace_base: join(dir, 'workspaces') },
    im_service: { url: 'http://127.0.0.1:8080', token: 'tok' },
    agents: [],
    llm: { default_model: '', providers: [] },
    ...overrides,
  };
  writeFileSync(configPath, dumpYaml(raw), 'utf8');
  return NodeConfiguration.read(configPath);
}

describe('Zero-API Node bootstrap, dormant DSH, and auth cache eviction', () => {
  it('serves ModelSetup status & refresh_cli from zero-DSH catalog with zero DSH RPC calls', async () => {
    const dir = makeTempDir('nano-zero-api-setup-');
    const cfg = await createNodeConfig(dir);
    const runtimeRequest = vi.fn(async () => {
      throw new Error('DSH should not be invoked for status/refresh_cli');
    });
    const fakeMainRuntimes = [
      {
        runtime: 'codex' as const,
        enabled: true,
        available: true,
        resolved_path: '/usr/local/bin/codex',
        detail: 'ready',
        model_probe_status: 'ready' as const,
        default_model: 'gpt-5',
        models: [{ id: 'gpt-5' }],
        checked_at: '2026-12-11T00:00:00Z',
        auth_status: 'authenticated' as const,
        ready_for_main: true,
        unready_reason: null,
        auth_checked_at: '2026-12-11T00:00:00Z',
      },
    ];
    const setup = new ModelSetup(
      cfg,
      { request: runtimeRequest, onNotification: () => () => {} },
      undefined,
      {
        snapshot: async () => fakeMainRuntimes,
        refresh: async () => fakeMainRuntimes,
      },
    );

    const status = await setup.handle({ action: 'status' });
    expect(runtimeRequest).not.toHaveBeenCalled();
    expect(status.catalog.length).toBeGreaterThanOrEqual(20);
    expect(status.main_runtimes).toEqual(fakeMainRuntimes);

    const refreshed = await setup.handle({ action: 'refresh_cli' });
    expect(runtimeRequest).not.toHaveBeenCalled();
    expect(refreshed.main_runtimes).toEqual(fakeMainRuntimes);
  });

  it('evicts stale cached CLI models immediately when zero-token auth probe reports unauthenticated', async () => {
    const ownerRoot = makeTempDir('nano-owner-cache-');
    await writeWorkerModelsCache(ownerRoot, {
      version: 1,
      runtimes: {
        codex: {
          resolved_path: '/usr/local/bin/codex',
          default_model: 'gpt-5',
          models: [{ id: 'gpt-5' }],
          checked_at: '2026-12-10T00:00:00Z',
        },
      },
    });
    const cfg = await createNodeConfig(ownerRoot);
    const manager = new WorkerModelCatalogManager(
      () => ownerRoot,
      () => cfg.value,
      async () => [
        { runtime: 'dsh', available: true, resolved_path: process.execPath, detail: 'dsh' },
        { runtime: 'codex', available: true, resolved_path: '/usr/local/bin/codex', detail: 'ok' },
        { runtime: 'claude', available: false, resolved_path: null, detail: 'missing' },
        { runtime: 'antigravity', available: false, resolved_path: null, detail: 'missing' },
      ],
      () => process.env,
      {
        probeAuth: async runtime => ({
          auth_status: runtime === 'codex' ? 'unauthenticated' : 'unknown',
          detail: 'logged out',
          checked_at: '2026-12-11T00:00:00Z',
        }),
      },
    );

    const catalog = await manager.snapshot();
    const codex = catalog.find(item => item.runtime === 'codex')!;
    expect(codex.auth_status).toBe('unauthenticated');
    expect(codex.ready_for_main).toBe(false);
    expect(codex.unready_reason).toBe('not_logged_in');
    expect(codex.model_probe_status).toBe('unavailable');
    expect(codex.models).toEqual([]);
  });

  it('keeps ordinary DSH dormant on zero-API node while cli-main is available and allows removing last LLM API when only CLI agents exist', async () => {
    const dir = makeTempDir('nano-dormant-part-');
    const startedKeys: string[] = [];
    const cliAgent: AgentConfiguration = {
      agentId: 'pa-cli',
      agentHome: join(dir, 'agents', 'pa-cli'),
      mainRuntime: 'codex',
      provider: 'codex',
      model: '',
      workspace: join(dir, 'workspaces', 'pa-cli'),
      mode: 'global',
      revision: 'r1',
    };

    const partitions = new RuntimePartitions({
      agents: [cliAgent],
      bindings: () => [],
      onError: () => {},
      lazyOrdinaryDsh: () => true,
      create: partition => {
        let isAvail = false;
        const rt: PartitionRuntime = {
          get available() { return isAvail; },
          request: async () => ({}),
          onNotification: () => () => {},
          handle: () => {},
          start: async () => {
            startedKeys.push(partition.key);
            isAvail = true;
          },
          resumeAfterDependency: async () => {},
          shutdown: async () => { isAvail = false; },
        };
        return rt;
      },
    });

    await partitions.start();
    expect(startedKeys).toEqual(['cli-main']);
    expect(partitions.isDormant('ordinary')).toBe(true);
    expect(partitions.available).toBe(true);

    // Removing the last LLM API provider succeeds when all agents use external CLI main_runtime!
    const cfgWithApi = await createNodeConfig(dir, {
      llm: {
        default_model: 'openai/gpt-4o',
        providers: [{ name: 'openai', native: true, models: [{ name: 'openai/gpt-4o', id: 'gpt-4o' }] }],
      },
      agents: [
        {
          agent_id: 'pa-cli',
          main_runtime: 'codex',
          work_mode: 'global',
          workspace_root: join(dir, 'workspaces', 'pa-cli'),
          skills: [],
          skills_selection_mode: 'explicit_denylist',
          features: { plugin_management: false },
        },
      ],
    });
    expect(() =>
      cfgWithApi.assertModelUpdate({ default_model: '', providers: [] }, cfgWithApi.modelRevision),
    ).not.toThrow();
  });
});
