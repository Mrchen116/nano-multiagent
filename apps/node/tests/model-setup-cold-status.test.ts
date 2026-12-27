import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dump as dumpYaml } from 'js-yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DesktopWorkerProbeItem } from '@nano/product-contracts';
import { NodeConfiguration } from '../src/configuration.js';
import { ModelSetup } from '../src/model-setup.js';
import { WorkerModelCatalogManager, type CliAuthProbeOutcome } from '../src/worker-models.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

async function createNodeConfig(dir: string) {
  const configPath = join(dir, 'gateway.yaml');
  writeFileSync(
    configPath,
    dumpYaml({
      node: { node_id: 'node-cold', user_id: 'user-1', workspace_base: join(dir, 'workspaces') },
      im_service: { url: 'http://127.0.0.1:8080', token: 'tok' },
      agents: [],
      llm: {
        default_model: 'deepseek/deepseek-chat',
        providers: [
          {
            name: 'deepseek',
            display_name: 'DeepSeek',
            native: true,
            models: [{ name: 'deepseek/deepseek-chat', id: 'deepseek-chat' }],
          },
        ],
      },
    }),
    'utf8',
  );
  return NodeConfiguration.read(configPath);
}

function codexProbes(available = true): DesktopWorkerProbeItem[] {
  return [
    { runtime: 'dsh', available: true, resolved_path: process.execPath, detail: 'dsh' },
    {
      runtime: 'codex',
      available,
      resolved_path: available ? '/usr/local/bin/codex' : null,
      detail: available ? 'ok' : 'missing',
    },
    { runtime: 'claude', available: false, resolved_path: null, detail: 'missing' },
    { runtime: 'antigravity', available: false, resolved_path: null, detail: 'missing' },
  ];
}

function authResult(status: 'authenticated' | 'unauthenticated', nowMs: number): CliAuthProbeOutcome {
  return {
    auth_status: status,
    detail: status === 'authenticated' ? 'ok' : 'logged out',
    checked_at: new Date(nowMs).toISOString(),
  };
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('ModelSetup cold status and WorkerModelCatalogManager.cachedSnapshot', () => {
  it('returns undefined immediately during cold executable and auth probes, deduplicates warmup, then serves cached SWR snapshots', async () => {
    const dir = makeTempDir('nano-cold-cache-');
    const cfg = await createNodeConfig(dir);
    let nowMs = 1_000_000;
    const probeGate = deferred<DesktopWorkerProbeItem[]>();
    const authGate = deferred<CliAuthProbeOutcome>();
    const probeExecutables = vi.fn(() => probeGate.promise);
    const probeAuth = vi.fn(() => authGate.promise);
    const onAuthChanged = vi.fn();

    const manager = new WorkerModelCatalogManager(
      () => dir,
      () => cfg.value,
      probeExecutables,
      () => ({}),
      { now: () => new Date(nowMs), probeAuth, onAuthChanged },
    );

    const t0 = performance.now();
    const [first, second] = await Promise.all([manager.cachedSnapshot(), manager.cachedSnapshot()]);
    expect(performance.now() - t0).toBeLessThan(100);
    expect(first).toBeUndefined();
    expect(second).toBeUndefined();
    await expect.poll(() => probeExecutables.mock.calls.length, { timeout: 2000 }).toBe(1);

    // Executable probe finishes, but auth probe is still parked -> still undefined (no fake auth_probe_failed).
    probeGate.resolve(codexProbes(true));
    await expect.poll(() => probeAuth.mock.calls.length, { timeout: 2000 }).toBe(1);
    expect(await manager.cachedSnapshot()).toBeUndefined();
    expect(probeExecutables).toHaveBeenCalledTimes(1);
    expect(probeAuth).toHaveBeenCalledTimes(1);
    expect(onAuthChanged).not.toHaveBeenCalled();

    // Auth probe finishes -> onAuthChanged fires once and subsequent cachedSnapshot returns full catalog.
    authGate.resolve(authResult('authenticated', nowMs));
    await expect.poll(() => onAuthChanged.mock.calls.length, { timeout: 2000 }).toBe(1);
    const warm = await manager.cachedSnapshot();
    expect(warm?.find(item => item.runtime === 'codex')).toMatchObject({
      auth_status: 'authenticated',
      ready_for_main: true,
    });

    // Past TTL -> still returns cached state immediately and triggers SWR background auth refresh.
    const swrGate = deferred<CliAuthProbeOutcome>();
    probeAuth.mockImplementationOnce(() => swrGate.promise);
    nowMs += 61_000;
    const tStale = performance.now();
    const stale = await manager.cachedSnapshot();
    expect(performance.now() - tStale).toBeLessThan(100);
    expect(stale?.find(item => item.runtime === 'codex')?.auth_status).toBe('authenticated');
    await expect.poll(() => probeAuth.mock.calls.length, { timeout: 2000 }).toBe(2);
    swrGate.resolve(authResult('authenticated', nowMs));
  });

  it('serves ModelSetup status immediately while cold CLI probes hang and keeps refresh_cli awaiting fresh results', async () => {
    const dir = makeTempDir('nano-cold-status-');
    const cfg = await createNodeConfig(dir);
    const runtimeRequest = vi.fn(async () => {
      throw new Error('DSH should not be called');
    });
    const probeGate = deferred<DesktopWorkerProbeItem[]>();
    const authGate = deferred<CliAuthProbeOutcome>();
    const manager = new WorkerModelCatalogManager(
      () => dir,
      () => cfg.value,
      () => probeGate.promise,
      () => ({}),
      { probeAuth: () => authGate.promise },
    );

    const setup = new ModelSetup(
      cfg,
      { request: runtimeRequest, onNotification: () => () => {} },
      undefined,
      {
        snapshot: () => manager.snapshot(),
        cachedSnapshot: () => manager.cachedSnapshot(),
        refresh: () => manager.refresh(),
      },
    );

    const t0 = performance.now();
    const status = await setup.handle({ action: 'status' });
    expect(performance.now() - t0).toBeLessThan(100);
    expect(runtimeRequest).not.toHaveBeenCalled();
    expect(status.services).toHaveLength(1);
    expect(status.services[0]?.provider).toBe('deepseek');
    expect(status.main_runtimes).toBeUndefined();

    probeGate.resolve(codexProbes(true));
    authGate.resolve(authResult('authenticated', Date.now()));
    await expect.poll(async () => {
      const next = await setup.handle({ action: 'status' });
      return next.main_runtimes?.find(item => item.runtime === 'codex')?.ready_for_main;
    }, { timeout: 2000 }).toBe(true);

    const refreshGate = deferred<DesktopWorkerProbeItem[]>();
    const refreshManager = new WorkerModelCatalogManager(
      () => dir,
      () => cfg.value,
      () => refreshGate.promise,
      () => ({}),
      { probeAuth: async () => authResult('authenticated', Date.now()) },
    );
    const refreshSetup = new ModelSetup(
      cfg,
      { request: runtimeRequest, onNotification: () => () => {} },
      undefined,
      {
        snapshot: () => refreshManager.snapshot(),
        cachedSnapshot: () => refreshManager.cachedSnapshot(),
        refresh: () => refreshManager.refresh(),
      },
    );
    let refreshDone = false;
    const refreshing = refreshSetup.handle({ action: 'refresh_cli' }).then(result => {
      refreshDone = true;
      return result;
    });
    await expect.poll(() => refreshDone, { timeout: 50 }).toBe(false);
    refreshGate.resolve(codexProbes(true));
    const refreshed = await refreshing;
    expect(refreshDone).toBe(true);
    expect(refreshed.main_runtimes?.find(item => item.runtime === 'codex')?.ready_for_main).toBe(true);
    expect(runtimeRequest).not.toHaveBeenCalled();
  });

  it('skips spurious onAuthChanged when no external CLI is installed, retries rejected probes, and does not let stale cold probes clobber refresh', async () => {
    const dir = makeTempDir('nano-cold-empty-');
    const cfg = await createNodeConfig(dir);
    const onAuthChanged = vi.fn();
    let probeAttempt = 0;
    const manager = new WorkerModelCatalogManager(
      () => dir,
      () => cfg.value,
      async () => {
        probeAttempt += 1;
        if (probeAttempt === 1) throw new Error('transient probe failure');
        return codexProbes(false);
      },
      () => ({}),
      { onAuthChanged },
    );

    expect(await manager.cachedSnapshot()).toBeUndefined();
    await expect.poll(() => probeAttempt, { timeout: 2000 }).toBe(1);
    expect(await manager.cachedSnapshot()).toBeUndefined();
    await expect.poll(async () => {
      const items = await manager.cachedSnapshot();
      return items?.find(item => item.runtime === 'codex')?.unready_reason;
    }, { timeout: 2000 }).toBe('not_installed');
    expect(probeAttempt).toBe(2);
    expect(onAuthChanged).not.toHaveBeenCalled();

    const staleDir = makeTempDir('nano-cold-race-');
    const staleCfg = await createNodeConfig(staleDir);
    const oldProbe = deferred<DesktopWorkerProbeItem[]>();
    const raceManager = new WorkerModelCatalogManager(
      () => staleDir,
      () => staleCfg.value,
      () => oldProbe.promise,
      () => ({}),
      { probeAuth: async () => authResult('authenticated', Date.now()) },
    );
    expect(await raceManager.cachedSnapshot()).toBeUndefined();
    await raceManager.refresh(codexProbes(false));
    oldProbe.resolve(codexProbes(true));
    await oldProbe.promise;
    const after = await raceManager.snapshot();
    expect(after.find(item => item.runtime === 'codex')?.available).toBe(false);
  });
});
