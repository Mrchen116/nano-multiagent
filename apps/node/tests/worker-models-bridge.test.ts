import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NodeConfigurationFile } from '../src/configuration.js';
import { refreshLocalNodeWorkers, updateLocalNodeConfig } from '../src/local-admin.js';
import { LocalNodeBridge } from '../src/local-bridge.js';
import { atomicPrivate, processBirth } from '../src/lifecycle.js';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

function baseNodeConfig(ownerRoot: string): NodeConfigurationFile {
  return {
    node: { node_id: 'node-1', node_name: 'Test Node', user_id: 'owner-1' },
    im_service: { url: 'http://127.0.0.1:8011', token: 'tok-1' },
    llm: {
      default_model: 'deepseek:deepseek-chat',
      providers: [
        {
          name: 'deepseek',
          type: 'openai',
          base_url: 'https://api.deepseek.com/v1',
          api_key_env: 'DEEPSEEK_API_KEY',
          models: [
            { name: 'deepseek:deepseek-chat', id: 'deepseek-chat', display_name: 'DeepSeek Chat' },
            { name: 'deepseek:deepseek-reasoner', id: 'deepseek-reasoner', display_name: 'DeepSeek Reasoner' },
          ],
        },
      ],
    },
    gateway: {
      workspace_base: ownerRoot,
      worker_runtimes: ['dsh', 'codex'],
    },
    agents: [],
  };
}

describe('local-admin worker refresh & LocalNodeBridge delegation', () => {
  it('delegates refreshLocalNodeWorkers to live local-bridge when running, falls back when stopped, and rejects empty worker_runtimes save', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-local-admin-'));
    tempDirs.push(dir);
    const configPath = join(dir, 'config.yaml');
    await writeFile(configPath, JSON.stringify(baseNodeConfig(dir), null, 2), 'utf8');

    const stoppedRes = await refreshLocalNodeWorkers({
      origin: 'http://127.0.0.1:8011',
      ownerId: 'owner-1',
      configPath,
      proberDeps: {
        probeCli: async () => ({ default_model: 'gpt-5.4', models: [{ id: 'gpt-5.4', is_default: true }] }),
      },
    });
    expect(stoppedRes.delegated_to_daemon).toBe(false);
    expect(stoppedRes.worker_runtimes.length).toBe(4);

    // Record current process as live gateway and open LocalNodeBridge
    const birth = await processBirth(process.pid);
    await atomicPrivate(join(dir, '.gateway-state.json'), {
      pid: process.pid,
      process_start: birth ?? 'test-birth',
      config_path: configPath,
      ready: true,
    });
    const bridgeRefresh = vi.fn(async () => stoppedRes.worker_runtimes);
    const bridge = new LocalNodeBridge({
      configPath,
      nodeId: 'node-1',
      ownerId: () => 'owner-1',
      nodeEpoch: () => 1,
      ready: () => true,
      connected: () => true,
      bindings: () => [],
      refreshWorkers: bridgeRefresh,
      runtime: { request: async () => ({}) },
    });
    await bridge.start();
    try {
      const liveRes = await refreshLocalNodeWorkers({
        origin: 'http://127.0.0.1:8011',
        ownerId: 'owner-1',
        configPath,
      });
      expect(liveRes.delegated_to_daemon).toBe(true);
      expect(bridgeRefresh).toHaveBeenCalledTimes(1);
    } finally {
      await bridge.close();
    }

    await expect(
      updateLocalNodeConfig({
        origin: 'http://127.0.0.1:8011',
        ownerId: 'owner-1',
        configPath,
        update: {
          worker_runtimes: [],
          proxy: { enabled: false, url: '', no_proxy: '' },
          tool_approval_model: null,
          environment: [],
        },
      }),
    ).rejects.toThrow(/non-empty/i);
  });
});
