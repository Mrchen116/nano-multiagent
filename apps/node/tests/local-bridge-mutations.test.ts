import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { localBridgeRequests } from '@nano/product-contracts/desktop-local-wire';
import { LocalNodeBridge } from '../src/local-bridge.js';
import {
  cleanupTempDirs,
  createServiceHarness,
  sampleCatalog,
  sendBridgeRpc,
} from './local-bridge-fast-path-harness.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await cleanupTempDirs(tempDirs);
});

describe('LocalNodeBridge direct fast-path mutations & worker RPCs', () => {
  it('guards environment edits in local.runtime_settings.update: hot-applies unchanged env (preserving legacy proxy keys), rejects invalid_env_var, returns restart_required on change', async () => {
    const h = await createServiceHarness(tempDirs, {
      extraEnv: {
        NODE_USE_ENV_PROXY: '1',
        HTTP_PROXY: 'http://proxy.corp:8080',
        HTTPS_PROXY: 'http://proxy.corp:8080',
        NO_PROXY: 'localhost,127.0.0.1',
      },
    });
    try {
      const ok = await sendBridgeRpc(h.endpoint, {
        id: 'env-ok',
        method: localBridgeRequests.updateRuntimeSettings.shape.method.value,
        ownerId: 'owner-1',
        tool_approval_model: 'deepseek:deepseek-reasoner',
        environment: [{ key: 'FOO', value: 'bar' }],
      });
      expect(ok.ok).toBe(true);
      expect(h.spies.applyNodeRuntimeSettings).toHaveBeenCalledTimes(1);

      const invalid = await sendBridgeRpc(h.endpoint, {
        id: 'env-invalid',
        method: localBridgeRequests.updateRuntimeSettings.shape.method.value,
        ownerId: 'owner-1',
        environment: [{ key: '123BAD=KEY', value: 'x' }],
      });
      expect(invalid.ok).toBe(false);
      expect(invalid.code).toBe('invalid_env_var');
      expect(h.spies.applyNodeRuntimeSettings).toHaveBeenCalledTimes(1);

      const changed = await sendBridgeRpc(h.endpoint, {
        id: 'env-changed',
        method: localBridgeRequests.updateRuntimeSettings.shape.method.value,
        ownerId: 'owner-1',
        environment: [{ key: 'FOO', value: 'baz' }],
      });
      expect(changed.ok).toBe(false);
      expect(changed.code).toBe('restart_required');
      expect(h.spies.applyNodeRuntimeSettings).toHaveBeenCalledTimes(1);
    } finally {
      await h.service.close();
    }
  });

  it('returns annotated workers from refreshWorkers/upsertAcpWorker/deleteAcpWorker and keeps bare-array compatibility on LocalNodeBridge', async () => {
    const h = await createServiceHarness(tempDirs);
    try {
      const refreshed = await sendBridgeRpc(h.endpoint, {
        id: 'ref-1',
        method: localBridgeRequests.refreshWorkers.shape.method.value,
        ownerId: 'owner-1',
      });
      expect(refreshed.ok).toBe(true);
      const refResult = refreshed.result as { worker_runtimes: unknown[]; workers?: unknown[] };
      expect(refResult.worker_runtimes).toHaveLength(2);
      expect(refResult.workers).toHaveLength(2);

      const upserted = await sendBridgeRpc(h.endpoint, {
        id: 'up-1',
        method: localBridgeRequests.upsertAcpWorker.shape.method.value,
        ownerId: 'owner-1',
        runtime_id: 'acp:demo',
        display_name: 'Demo',
        command: 'demo-cli',
        args: [],
        mode: 'acp',
        env_updates: [],
        enable: true,
      });
      expect(upserted.ok).toBe(true);
      expect((upserted.result as { workers?: unknown[] }).workers).toHaveLength(2);

      const deleted = await sendBridgeRpc(h.endpoint, {
        id: 'del-1',
        method: localBridgeRequests.deleteAcpWorker.shape.method.value,
        ownerId: 'owner-1',
        runtime_id: 'acp:demo',
      });
      expect(deleted.ok).toBe(true);
      expect((deleted.result as { workers?: unknown[] }).workers).toHaveLength(2);
    } finally {
      await h.service.close();
    }

    const dir = await mkdtemp(join(tmpdir(), 'nano-bridge-compat-'));
    tempDirs.push(dir);
    const bridge = new LocalNodeBridge({
      configPath: join(dir, 'config.yaml'),
      nodeId: 'n-compat',
      ownerId: () => 'owner-1',
      nodeEpoch: () => 1,
      ready: () => true,
      connected: () => true,
      bindings: () => [],
      refreshWorkers: async () => sampleCatalog(['dsh']),
      runtime: { request: async () => ({}) },
    });
    await bridge.start();
    try {
      const reply = await sendBridgeRpc(bridge.address, {
        id: 'compat-1',
        method: localBridgeRequests.refreshWorkers.shape.method.value,
        ownerId: 'owner-1',
      });
      expect(reply.ok).toBe(true);
      expect((reply.result as { worker_runtimes: unknown[] }).worker_runtimes).toHaveLength(2);
    } finally {
      await bridge.close();
    }
  });
});
