import { utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  localBridgeRequests,
  type DesktopLocalInspectResponse,
} from '@nano/product-contracts/desktop-local-wire';
import { NodeConfiguration } from '../src/configuration.js';
import { cleanupTempDirs, createServiceHarness, sendBridgeRpc } from './local-bridge-fast-path-harness.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await cleanupTempDirs(tempDirs);
});

describe('LocalNodeBridge direct fast-path local.inspect', () => {
  it('serves local.inspect directly from live daemon state and filters logs', async () => {
    const h = await createServiceHarness(tempDirs);
    try {
      const reply = await sendBridgeRpc(h.endpoint, {
        id: 'inspect-1',
        method: localBridgeRequests.inspect.shape.method.value,
        ownerId: 'owner-1',
        logQuery: 'world',
      });
      expect(reply.ok).toBe(true);
      const result = reply.result as DesktopLocalInspectResponse;
      expect(result.ownership).toBe('managed_online');
      expect(result.node_id).toBe('node-fast-1');
      expect(result.owner_id).toBe('owner-1');
      expect(result.desktop_managed).toBe(true);
      expect(result.running).toBe(true);
      expect(result.ready).toBe(true);
      expect(result.connected).toBe(true);
      expect(result.active_tasks).toBe(2);
      expect(result.pid).toBe(process.pid);
      expect(result.runtime_pid).toBe(process.pid + 1000);
      expect(result.desktop_proxy_generation).toBe('gen-42');
      expect(result.version).toBe('1.2.3');
      expect(result.tool_approval_model).toBe('deepseek:deepseek-chat');
      expect(result.environment).toEqual([{ key: 'FOO', value: 'bar' }]);
      expect(result.registered_models).toHaveLength(2);
      expect(result.workers?.some((w) => w.runtime === 'dsh')).toBe(true);
      expect(result.logs.some((line) => line.includes('world'))).toBe(true);
      expect(result.logs.some((line) => line.includes('hello'))).toBe(false);

      const foreign = await sendBridgeRpc(h.endpoint, {
        id: 'inspect-foreign',
        method: localBridgeRequests.inspect.shape.method.value,
        ownerId: 'other-owner',
      });
      expect(foreign.ok).toBe(false);
      expect(foreign.code).toBe('foreign_owner');
    } finally {
      await h.service.close();
    }
  });

  it('rejects local.inspect with not_desktop_managed or state_mismatch so host falls back to CLI', async () => {
    const unmanaged = await createServiceHarness(tempDirs, { withDesktopActive: false });
    try {
      const res = await sendBridgeRpc(unmanaged.endpoint, {
        id: 'unmanaged',
        method: localBridgeRequests.inspect.shape.method.value,
        ownerId: 'owner-1',
      });
      expect(res.ok).toBe(false);
      expect(res.code).toBe('not_desktop_managed');
    } finally {
      await unmanaged.service.close();
    }

    const mismatched = await createServiceHarness(tempDirs, { gatewayPid: process.pid + 99999 });
    try {
      const res = await sendBridgeRpc(mismatched.endpoint, {
        id: 'mismatch',
        method: localBridgeRequests.inspect.shape.method.value,
        ownerId: 'owner-1',
      });
      expect(res.ok).toBe(false);
      expect(res.code).toBe('state_mismatch');
    } finally {
      await mismatched.service.close();
    }

    const wrongPath = await createServiceHarness(tempDirs, {
      gatewayConfigPath: join(tmpdir(), 'other-config.yaml'),
    });
    try {
      const res = await sendBridgeRpc(wrongPath.endpoint, {
        id: 'mismatch-path',
        method: localBridgeRequests.inspect.shape.method.value,
        ownerId: 'owner-1',
      });
      expect(res.ok).toBe(false);
      expect(res.code).toBe('state_mismatch');
    } finally {
      await wrongPath.service.close();
    }

    const emptyPath = await createServiceHarness(tempDirs, { gatewayConfigPath: '' });
    try {
      const res = await sendBridgeRpc(emptyPath.endpoint, {
        id: 'mismatch-empty-path',
        method: localBridgeRequests.inspect.shape.method.value,
        ownerId: 'owner-1',
      });
      expect(res.ok).toBe(false);
      expect(res.code).toBe('state_mismatch');
    } finally {
      await emptyPath.service.close();
    }
  });

  it('syncs out-of-band autostart edits on config.yaml without clobbering on later hot runtime saves', async () => {
    const h = await createServiceHarness(tempDirs);
    try {
      const first = await sendBridgeRpc(h.endpoint, {
        id: 'inspect-a',
        method: localBridgeRequests.inspect.shape.method.value,
        ownerId: 'owner-1',
      });
      expect((first.result as DesktopLocalInspectResponse).autostart).toBe(true);

      // Simulate external `local-admin autostart-off` CLI updating config.yaml on disk.
      const disk = await NodeConfiguration.read(h.configPath);
      disk.value.gateway = { ...disk.value.gateway, autostart: false };
      await writeFile(h.configPath, JSON.stringify(disk.value, null, 2), 'utf8');
      const future = new Date(Date.now() + 5_000);
      await utimes(h.configPath, future, future);

      const second = await sendBridgeRpc(h.endpoint, {
        id: 'inspect-b',
        method: localBridgeRequests.inspect.shape.method.value,
        ownerId: 'owner-1',
      });
      expect((second.result as DesktopLocalInspectResponse).autostart).toBe(false);

      // Hot-apply tool_approval_model and verify autostart: false was NOT clobbered.
      const updated = await sendBridgeRpc(h.endpoint, {
        id: 'update-1',
        method: localBridgeRequests.updateRuntimeSettings.shape.method.value,
        ownerId: 'owner-1',
        tool_approval_model: 'deepseek:deepseek-reasoner',
        environment: [{ key: 'FOO', value: 'bar' }],
      });
      expect(updated.ok).toBe(true);
      const reread = await NodeConfiguration.read(h.configPath);
      expect(reread.value.gateway?.autostart).toBe(false);
      expect(reread.value.llm.tool_approval_model).toBe('deepseek:deepseek-reasoner');
    } finally {
      await h.service.close();
    }
  });
});
