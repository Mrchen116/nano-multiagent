import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NodeConfigurationFile } from '../src/configuration.js';
import {
  annotateRestartRequiredWorkers,
  inspectConfiguredLocalNode,
  refreshLocalNodeWorkers,
  updateLocalNodeConfig,
} from '../src/local-admin.js';
import { LocalNodeBridge } from '../src/local-bridge.js';
import { atomicPrivate, processBirth } from '../src/lifecycle.js';
import { TestHomeWriteGuardError } from '../src/worker-models.js';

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
      environment: {
        NANO_OWNER_CONFIG_ROOT: ownerRoot,
      },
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
    const bridgeSnapshot = vi.fn(async () => stoppedRes.worker_runtimes);
    const bridge = new LocalNodeBridge({
      configPath,
      nodeId: 'node-1',
      ownerId: () => 'owner-1',
      nodeEpoch: () => 1,
      ready: () => true,
      connected: () => true,
      bindings: () => [],
      workerSnapshot: bridgeSnapshot,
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

      const inspected = await inspectConfiguredLocalNode(
        { origin: 'http://127.0.0.1:8011', ownerId: 'owner-1' },
        configPath,
      );
      expect(bridgeSnapshot).toHaveBeenCalledTimes(1);
      expect(inspected.workers?.length).toBe(4);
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

  it('refuses to persist worker-models-cache.json into real ~/.nanoassistant during Vitest even through WorkerModelCatalogManager.persist()', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-guard-unisolated-'));
    tempDirs.push(dir);
    const binDir = join(dir, 'bin');
    await mkdir(binDir, { recursive: true });
    const fakeCodex = join(binDir, process.platform === 'win32' ? 'codex.cmd' : 'codex');
    await writeFile(fakeCodex, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\nexit 0\n', 'utf8');
    if (process.platform !== 'win32') await chmod(fakeCodex, 0o755);

    const configPath = join(dir, 'config.yaml');
    const unisolated = baseNodeConfig(dir);
    // Keep PATH pointing to the stub CLI so persist() is always triggered on clean CI runners without host CLIs,
    // while intentionally omitting NANO_OWNER_CONFIG_ROOT so ownerRoot resolves to real ~/.nanoassistant.
    unisolated.gateway = { ...unisolated.gateway, environment: { PATH: binDir } };
    await writeFile(configPath, JSON.stringify(unisolated, null, 2), 'utf8');

    const prevOwnerRoot = process.env.NANO_OWNER_CONFIG_ROOT;
    delete process.env.NANO_OWNER_CONFIG_ROOT;
    try {
      await expect(
        refreshLocalNodeWorkers({
          origin: 'http://127.0.0.1:8011',
          ownerId: 'owner-1',
          configPath,
          proberDeps: {
            probeCli: async () => ({ default_model: 'gpt-5.4', models: [{ id: 'gpt-5.4', is_default: true }] }),
          },
        }),
      ).rejects.toBeInstanceOf(TestHomeWriteGuardError);
    } finally {
      if (prevOwnerRoot !== undefined) process.env.NANO_OWNER_CONFIG_ROOT = prevOwnerRoot;
    }
  });

  it('annotates restart_required when running Gateway cannot see a locally installed CLI', () => {
    const annotated = annotateRestartRequiredWorkers(
      [
        {
          runtime: 'dsh',
          enabled: true,
          available: true,
          resolved_path: process.execPath,
          detail: 'ready',
          model_probe_status: 'ready',
          default_model: 'deepseek:deepseek-chat',
          models: [],
          checked_at: null,
        },
        {
          runtime: 'antigravity',
          enabled: true,
          available: false,
          resolved_path: null,
          detail: '未在当前 PATH 中找到 agy',
          model_probe_status: 'unavailable',
          default_model: null,
          models: [],
          checked_at: null,
        },
      ],
      [
        {
          runtime: 'antigravity',
          available: true,
          resolved_path: '/Users/example/.local/bin/agy',
          detail: '已检测到 · /Users/example/.local/bin/agy',
        },
      ],
    );
    const agy = annotated.find(item => item.runtime === 'antigravity');
    expect(agy?.available).toBe(false);
    expect(agy?.restart_required).toBe(true);
    expect(agy?.resolved_path).toBe('/Users/example/.local/bin/agy');
    expect(agy?.detail).toContain('重启节点后生效');
  });
});
