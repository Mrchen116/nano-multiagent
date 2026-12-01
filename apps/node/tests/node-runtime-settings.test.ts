import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { load } from 'js-yaml';
import { NodeConfiguration, type NodeConfigurationFile } from '../src/configuration.js';
import { projectCapabilities } from '../src/capabilities.js';
import { updateLocalNodeConfig } from '../src/local-admin.js';
import { LocalNodeBridge } from '../src/local-bridge.js';
import { atomicPrivate, processBirth } from '../src/lifecycle.js';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

function sampleConfig(root: string): NodeConfigurationFile {
  return {
    node: { node_id: 'node-1', node_name: 'Test Mac', user_id: 'owner-1' },
    im_service: { url: 'http://127.0.0.1:8011', token: 'tok-1' },
    llm: {
      default_model: 'deepseek:chat',
      tool_approval_model: 'deepseek:reasoner',
      providers: [
        {
          name: 'deepseek',
          type: 'openai',
          base_url: 'https://api.deepseek.com/v1',
          api_key_env: 'DEEPSEEK_API_KEY',
          models: [
            { name: 'deepseek:chat', id: 'deepseek-chat', display_name: 'DeepSeek Chat' },
            { name: 'deepseek:reasoner', id: 'deepseek-reasoner', display_name: 'DeepSeek Reasoner' },
          ],
        },
      ],
    },
    gateway: {
      workspace_base: root,
      worker_runtimes: ['dsh', 'codex'],
      environment: {},
    },
    agents: [],
  };
}

describe('NodeConfiguration.persistRuntimeSettings & capabilities', () => {
  it('persists worker_runtimes and tool_approval_model, exposes tool_approval_model in capabilities, and rejects invalid patches', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-node-rt-'));
    tempDirs.push(dir);
    const configPath = join(dir, 'config.yaml');
    await writeFile(configPath, JSON.stringify(sampleConfig(dir), null, 2), 'utf8');

    const cfg = await NodeConfiguration.read(configPath);
    const caps0 = projectCapabilities({ tools: [], skills: [] }, cfg.value);
    expect(caps0.tool_approval_model).toBe('deepseek:reasoner');

    await expect(cfg.persistRuntimeSettings({ worker_runtimes: [] })).rejects.toThrow();
    await expect(cfg.persistRuntimeSettings({ tool_approval_model: 'missing:model' })).rejects.toThrow(/not registered/);

    const res1 = await cfg.persistRuntimeSettings({
      worker_runtimes: ['codex', 'dsh', 'claude'],
      tool_approval_model: null,
    });
    expect(res1.workerRuntimes).toEqual(['dsh', 'codex', 'claude']);
    expect(res1.workerRuntimesChanged).toBe(true);
    expect(res1.newlyEnabledRuntimes).toEqual(['claude']);
    expect(res1.approvalModel).toBeNull();
    expect(res1.approvalModelChanged).toBe(true);
    expect(res1.approvalReviewer).toBeNull();

    const disk = load(await readFile(configPath, 'utf8')) as NodeConfigurationFile;
    expect(disk.gateway?.worker_runtimes).toEqual(['dsh', 'codex', 'claude']);
    expect(disk.gateway?.worker_runtime).toBe('dsh');
    expect(disk.llm.tool_approval_model).toBeUndefined();

    const caps1 = projectCapabilities({ tools: [], skills: [] }, cfg.value);
    expect(caps1.tool_approval_model).toBeNull();

    const res2 = await cfg.persistRuntimeSettings({ tool_approval_model: 'deepseek:chat' });
    expect(res2.approvalReviewer).toEqual({ provider: 'deepseek', model: 'deepseek-chat' });
  });

  it('preserves authoritative tool_approval_model across concurrent persistModels and unblocks model removal once cleared (R1-C2)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-node-rt-race-'));
    tempDirs.push(dir);
    const configPath = join(dir, 'config.yaml');
    await writeFile(configPath, JSON.stringify(sampleConfig(dir), null, 2), 'utf8');

    const cfg = await NodeConfiguration.read(configPath);
    const rev = cfg.modelRevision;
    // Candidate drafted BEFORE approval model changed still carries stale tool_approval_model='deepseek:reasoner'
    const staleDraft = structuredClone(cfg.value.llm);
    staleDraft.providers[0]!.models.push({ name: 'deepseek:v3', id: 'deepseek-v3', display_name: 'V3' });

    const p1 = cfg.persistRuntimeSettings({ tool_approval_model: null });
    const p2 = cfg.persistModels(staleDraft, rev);
    await Promise.all([p1, p2]);
    // Clearing tool_approval_model must NOT be clobbered by staleDraft
    expect(cfg.value.llm.tool_approval_model).toBeUndefined();

    // Now removing deepseek:reasoner succeeds because tool_approval_model is cleared
    const removeReasoner = structuredClone(cfg.value.llm);
    removeReasoner.providers[0]!.models = removeReasoner.providers[0]!.models.filter(m => m.name !== 'deepseek:reasoner');
    await expect(cfg.persistModels(removeReasoner, cfg.modelRevision)).resolves.toBeUndefined();
    expect(cfg.value.llm.providers[0]!.models.map(m => m.name)).not.toContain('deepseek:reasoner');
  });
});

describe('LocalNodeBridge & updateLocalNodeConfig zero-restart hot-apply', () => {
  it('hot-applies runtime settings via LocalNodeBridge without restarting even when active_tasks > 0, and never falls back to restart on business errors', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-node-hot-'));
    tempDirs.push(dir);
    const configPath = join(dir, 'config.yaml');
    await writeFile(configPath, JSON.stringify(sampleConfig(dir), null, 2), 'utf8');

    const birth = await processBirth(process.pid);
    await atomicPrivate(join(dir, '.gateway-state.json'), {
      pid: process.pid,
      process_start: birth ?? 'test-birth',
      config_path: configPath,
      ready: true,
    });

    let holding = false;
    let rejectFromBridge = false;
    const bridgeUpdate = vi.fn(async (patch: { worker_runtimes?: string[]; tool_approval_model?: string | null }) => {
      if (rejectFromBridge) {
        throw Object.assign(new Error('llm.tool_approval_model is not registered: deepseek:chat'), {
          error_code: 'unregistered_approval_model',
        });
      }
      return {
        worker_runtimes: [
          {
            runtime: 'dsh' as const,
            enabled: true,
            available: true,
            resolved_path: null,
            detail: 'Ready',
            model_probe_status: 'ready' as const,
            default_model: 'deepseek:chat',
            models: [],
            checked_at: new Date().toISOString(),
          },
        ],
        tool_approval_model: patch.tool_approval_model ?? null,
      };
    });

    const bridge = new LocalNodeBridge({
      configPath,
      nodeId: 'node-1',
      ownerId: () => 'owner-1',
      nodeEpoch: () => 1,
      ready: () => true,
      connected: () => true,
      bindings: () => [],
      activeTasks: () => 2,
      updateHolding: () => holding,
      updateRuntimeSettings: bridgeUpdate,
      runtime: { request: async () => ({}) },
    });
    await bridge.start();
    try {
      // Unchanged proxy/env + changed worker_runtimes & tool_approval_model => hot-apply without restart or confirm_restart
      const res = await updateLocalNodeConfig({
        origin: 'http://127.0.0.1:8011',
        ownerId: 'owner-1',
        configPath,
        update: {
          worker_runtimes: ['dsh', 'codex', 'claude'],
          tool_approval_model: null,
          proxy: { enabled: false, url: '', no_proxy: '' },
          environment: [],
        },
      });
      expect(res.ok).toBe(true);
      expect(res.restarted).toBe(false);
      expect(res.running).toBe(true);
      expect(bridgeUpdate).toHaveBeenCalledTimes(1);
      expect(bridgeUpdate).toHaveBeenCalledWith({
        worker_runtimes: ['dsh', 'codex', 'claude'],
        tool_approval_model: null,
      });

      // Business 422 from bridge (e.g. model deleted in live daemon after disk read) is propagated directly without restarting
      rejectFromBridge = true;
      await expect(
        updateLocalNodeConfig({
          origin: 'http://127.0.0.1:8011',
          ownerId: 'owner-1',
          configPath,
          update: {
            worker_runtimes: ['dsh'],
            tool_approval_model: 'deepseek:chat',
            proxy: { enabled: false, url: '', no_proxy: '' },
            environment: [],
          },
        }),
      ).rejects.toMatchObject({ status: 422, errorCode: 'unregistered_approval_model' });
      expect(bridgeUpdate).toHaveBeenCalledTimes(2);
      rejectFromBridge = false;

      // Update-holding 409 from bridge is propagated directly without restarting
      holding = true;
      await expect(
        updateLocalNodeConfig({
          origin: 'http://127.0.0.1:8011',
          ownerId: 'owner-1',
          configPath,
          update: {
            worker_runtimes: ['dsh'],
            proxy: { enabled: false, url: '', no_proxy: '' },
            environment: [],
          },
        }),
      ).rejects.toMatchObject({ status: 409, errorCode: 'node_updating' });
    } finally {
      await bridge.close();
    }
  });
});
