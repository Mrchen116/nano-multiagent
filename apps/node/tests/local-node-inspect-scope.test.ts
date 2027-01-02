import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  localBridgeRequests,
  type DesktopBrowserStatus,
  type DesktopLocalInspectResponse,
  type DesktopWorkerProbeItem,
} from '@nano/product-contracts/desktop-local-wire';
import { inspectDailyBrowserStatus } from '../src/browser-pairing.js';
import { atomicPrivate } from '../src/lifecycle.js';
import { desktopActiveFilePath, inspectConfiguredLocalNode } from '../src/local-admin.js';
import { runLocalAdminCli } from '../src/local-admin-cli.js';
import { cleanupTempDirs, createServiceHarness, sendBridgeRpc } from './local-bridge-fast-path-harness.js';

const tempDirs: string[] = [];
let prevAutostartDir: string | undefined;

afterEach(async () => {
  if (prevAutostartDir === undefined) delete process.env.NANO_TEST_AUTOSTART_DIR;
  else process.env.NANO_TEST_AUTOSTART_DIR = prevAutostartDir;
  prevAutostartDir = undefined;
  await cleanupTempDirs(tempDirs);
  vi.restoreAllMocks();
});

function sampleBrowser(running = false): DesktopBrowserStatus {
  return {
    supported: true,
    state: 'not_paired',
    chrome_installed: true,
    chrome_running: running,
    chrome_version_ok: running,
    selected_profile: 'Default',
    extension_installed: false,
    profiles: [{ profile: 'Default', extension_installed: false }],
  };
}

function sampleWorkers(): DesktopWorkerProbeItem[] {
  return [
    {
      runtime: 'codex',
      available: false,
      resolved_path: null,
      detail: 'not installed',
    },
  ];
}

async function createStoppedConfig(opts?: { bound?: boolean }): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'nano-inspect-scope-'));
  tempDirs.push(dir);
  if (prevAutostartDir === undefined) prevAutostartDir = process.env.NANO_TEST_AUTOSTART_DIR;
  process.env.NANO_TEST_AUTOSTART_DIR = dir;
  const configPath = join(dir, 'config.yaml');
  const bound = opts?.bound !== false;
  await writeFile(
    configPath,
    JSON.stringify(
      {
        node: {
          node_id: 'node-scope-1',
          node_name: 'Scope Node',
          ...(bound ? { user_id: 'owner-1' } : {}),
        },
        im_service: {
          url: 'http://127.0.0.1:8011',
          ...(bound ? { token: 'tok-scope' } : {}),
        },
        llm: {
          default_model: 'deepseek:deepseek-chat',
          providers: [],
        },
        gateway: {
          autostart: false,
          workspace_base: dir,
          worker_runtimes: ['dsh'],
          environment: { NANO_OWNER_CONFIG_ROOT: dir },
        },
        agents: [],
      },
      null,
      2,
    ),
    'utf8',
  );
  if (bound) {
    await atomicPrivate(desktopActiveFilePath(configPath), { version: '1.2.3' });
  }
  await writeFile(join(dir, 'gateway.log'), 'boot line 1\nboot line 2\n', 'utf8');
  return configPath;
}

describe('scoped local-node inspect switches (perf-1223)', () => {
  it('inspectConfiguredLocalNode skips logs, browser, and workers when disabled and keeps defaults full', async () => {
    const configPath = await createStoppedConfig({ bound: true });
    const probeDesktopWorkers = vi.fn(async () => sampleWorkers());
    const inspectBrowser = vi.fn(async () => sampleBrowser(false));
    const readLogTail = vi.fn(async () => ['boot line 1']);

    const light = await inspectConfiguredLocalNode(
      {
        origin: 'http://127.0.0.1:8011',
        ownerId: 'owner-1',
        configPath,
        includeLogs: false,
        includeBrowser: false,
        includeWorkers: false,
        inspectDeps: {
          probeDesktopWorkers,
          inspectDailyBrowserStatus: inspectBrowser,
          readLogTail,
        },
      },
      configPath,
    );

    expect(light.ownership).toBe('managed_stopped');
    expect(light.node_id).toBe('node-scope-1');
    expect(light.logs).toEqual([]);
    expect(light.workers).toBeUndefined();
    expect(light.browser).toBeUndefined();
    expect(probeDesktopWorkers).not.toHaveBeenCalled();
    expect(inspectBrowser).not.toHaveBeenCalled();
    expect(readLogTail).not.toHaveBeenCalled();

    const noProbe = await inspectConfiguredLocalNode(
      {
        origin: 'http://127.0.0.1:8011',
        ownerId: 'owner-1',
        configPath,
        includeLogs: false,
        includeBrowser: true,
        probeChrome: false,
        includeWorkers: false,
        inspectDeps: {
          probeDesktopWorkers,
          inspectDailyBrowserStatus: inspectBrowser,
          readLogTail,
        },
      },
      configPath,
    );
    expect(noProbe.browser?.selected_profile).toBe('Default');
    expect(inspectBrowser).toHaveBeenCalledTimes(1);
    expect(inspectBrowser.mock.calls[0]?.[2]).toMatchObject({ skipChromeProcessProbe: true });
    expect(probeDesktopWorkers).not.toHaveBeenCalled();
    expect(readLogTail).not.toHaveBeenCalled();

    // Default (no scope flags) preserves backward-compatible full diagnostics.
    const full = await inspectConfiguredLocalNode(
      {
        origin: 'http://127.0.0.1:8011',
        ownerId: 'owner-1',
        configPath,
        inspectDeps: {
          probeDesktopWorkers,
          inspectDailyBrowserStatus: inspectBrowser,
          readLogTail,
        },
      },
      configPath,
    );
    expect(full.workers?.some((w) => w.runtime === 'dsh')).toBe(true);
    expect(full.browser?.supported).toBe(true);
    expect(full.logs).toEqual(['boot line 1']);
    expect(probeDesktopWorkers).toHaveBeenCalledTimes(1);
    expect(inspectBrowser).toHaveBeenCalledTimes(2);
    expect(inspectBrowser.mock.calls[1]?.[2]?.skipChromeProcessProbe).toBeUndefined();
    expect(readLogTail).toHaveBeenCalledTimes(1);
  });

  it('inspectConfiguredLocalNode skips worker PATH scan on unbound node when includeWorkers is false', async () => {
    const configPath = await createStoppedConfig({ bound: false });
    const probeDesktopWorkers = vi.fn(async () => sampleWorkers());
    const result = await inspectConfiguredLocalNode(
      {
        origin: 'http://127.0.0.1:8011',
        configPath,
        includeWorkers: false,
        inspectDeps: { probeDesktopWorkers },
      },
      configPath,
    );
    expect(result.ownership).toBe('unbound');
    expect(result.workers).toBeUndefined();
    expect(probeDesktopWorkers).not.toHaveBeenCalled();
  });

  it('inspectDailyBrowserStatus honors skipChromeProcessProbe while preserving profile metadata', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-chrome-skip-probe-'));
    tempDirs.push(dir);
    const status = await inspectDailyBrowserStatus(join(dir, 'pairing.json'), undefined, {
      platform: 'win32',
      chromeExecutable: 'C:\\Fake\\chrome.exe',
      userDataDir: dir,
      skipChromeProcessProbe: true,
    });
    expect(status.supported).toBe(true);
    expect(status.chrome_installed).toBe(true);
    expect(status.chrome_running).toBe(false);
    expect(status.chrome_version_ok).toBe(false);
    expect(status.selected_profile).toBe('Default');
  });

  it('inspectLiveLocalNode respects scope switches, caches worker probes, and skips startup Chrome probe', async () => {
    const probeDesktopWorkers = vi.fn(async () => sampleWorkers());
    const inspectBrowser = vi.fn(async () => sampleBrowser(true));
    const readLogTail = vi.fn(async () => ['daemon log line']);
    const h = await createServiceHarness(tempDirs, {
      inspectDeps: {
        probeDesktopWorkers,
        inspectDailyBrowserStatus: inspectBrowser,
        readLogTail,
      },
    });
    try {
      // Starting the daemon must not proactively spawn Chrome process probes.
      expect(inspectBrowser).not.toHaveBeenCalled();

      // 1. Lightweight status-only poll: 0 logs, 0 browser, 0 worker PATH scans.
      const lightReply = await sendBridgeRpc(h.endpoint, {
        id: 'light-1',
        method: localBridgeRequests.inspect.shape.method.value,
        ownerId: 'owner-1',
        includeLogs: false,
        includeBrowser: false,
        includeWorkers: false,
      });
      expect(lightReply.ok).toBe(true);
      const light = lightReply.result as DesktopLocalInspectResponse;
      expect(light.ownership).toBe('managed_online');
      expect(light.logs).toEqual([]);
      expect(light.workers).toBeUndefined();
      expect(light.browser).toBeUndefined();
      expect(probeDesktopWorkers).not.toHaveBeenCalled();
      expect(inspectBrowser).not.toHaveBeenCalled();
      expect(readLogTail).not.toHaveBeenCalled();

      // 2. Browser metadata with probeChrome=false reads pairing state once without triggering background Chrome probe.
      const noProbeReply = await sendBridgeRpc(h.endpoint, {
        id: 'browser-no-probe',
        method: localBridgeRequests.inspect.shape.method.value,
        ownerId: 'owner-1',
        includeLogs: false,
        includeBrowser: true,
        probeChrome: false,
        includeWorkers: false,
      });
      expect(noProbeReply.ok).toBe(true);
      expect((noProbeReply.result as DesktopLocalInspectResponse).browser?.supported).toBe(true);
      expect(inspectBrowser).toHaveBeenCalledTimes(1);

      // 3. Back-to-back detail inspects reuse TTL worker probe cache instead of rescanning PATH.
      const detail1 = await sendBridgeRpc(h.endpoint, {
        id: 'detail-1',
        method: localBridgeRequests.inspect.shape.method.value,
        ownerId: 'owner-1',
        includeLogs: false,
        includeBrowser: false,
        includeWorkers: true,
      });
      const detail2 = await sendBridgeRpc(h.endpoint, {
        id: 'detail-2',
        method: localBridgeRequests.inspect.shape.method.value,
        ownerId: 'owner-1',
        includeLogs: false,
        includeBrowser: false,
        includeWorkers: true,
      });
      expect(detail1.ok).toBe(true);
      expect(detail2.ok).toBe(true);
      expect(probeDesktopWorkers).toHaveBeenCalledTimes(1);

      // Explicit local.workers.refresh invalidates and forces a fresh probe.
      const refreshed = await sendBridgeRpc(h.endpoint, {
        id: 'refresh-1',
        method: localBridgeRequests.refreshWorkers.shape.method.value,
        ownerId: 'owner-1',
      });
      expect(refreshed.ok).toBe(true);
      expect(probeDesktopWorkers).toHaveBeenCalledTimes(2);

      // 4. Default inspect (omitted flags) keeps full backward compatibility.
      const fullReply = await sendBridgeRpc(h.endpoint, {
        id: 'full-1',
        method: localBridgeRequests.inspect.shape.method.value,
        ownerId: 'owner-1',
      });
      expect(fullReply.ok).toBe(true);
      const full = fullReply.result as DesktopLocalInspectResponse;
      expect(full.logs).toEqual(['daemon log line']);
      expect(full.workers?.some((w) => w.runtime === 'dsh')).toBe(true);
      expect(full.browser?.supported).toBe(true);
      expect(readLogTail).toHaveBeenCalledTimes(1);
    } finally {
      await h.service.close();
    }
  });

  it('runLocalAdminCli passes scoped options cleanly for local-admin inspect', async () => {
    const configPath = await createStoppedConfig({ bound: true });
    let stdout = '';
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    }) as typeof process.stdout.write);

    const code = await runLocalAdminCli(['inspect'], {
      origin: 'http://127.0.0.1:8011',
      ownerId: 'owner-1',
      configPath,
      includeLogs: false,
      includeBrowser: false,
      probeChrome: false,
      includeWorkers: false,
    });
    spy.mockRestore();

    expect(code).toBe(0);
    const parsed = JSON.parse(stdout.trim()) as { ok: boolean; data: DesktopLocalInspectResponse };
    expect(parsed.ok).toBe(true);
    expect(parsed.data.ownership).toBe('managed_stopped');
    expect(parsed.data.logs).toEqual([]);
    expect(parsed.data.workers).toBeUndefined();
    expect(parsed.data.browser).toBeUndefined();
  });
});
