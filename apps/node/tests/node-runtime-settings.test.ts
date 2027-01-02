import net from 'node:net';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { load } from 'js-yaml';
import { NodeConfiguration, type NodeConfigurationFile } from '../src/configuration.js';
import { projectCapabilities } from '../src/capabilities.js';
import { requestBridgeUpdateRuntimeSettings, updateLocalNodeConfig } from '../src/local-admin.js';
import { LocalNodeBridge, localNodeBridgeEndpoint } from '../src/local-bridge.js';
import { atomicPrivate, processBirth } from '../src/lifecycle.js';
import { installWorkerCatalog } from '../src/worker-catalog-service.js';
import { WorkerModelCatalogManager } from '../src/worker-models.js';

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

  it('returns 504 runtime_settings_bridge_timeout without restarting or overwriting config when bridge hangs, and returns unreachable promptly when absent or closed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-node-hot-timeout-'));
    tempDirs.push(dir);
    const configPath = join(dir, 'config.yaml');
    await writeFile(configPath, JSON.stringify(sampleConfig(dir), null, 2), 'utf8');
    const beforeRaw = await readFile(configPath, 'utf8');

    const birth = await processBirth(process.pid);
    await atomicPrivate(join(dir, '.gateway-state.json'), {
      pid: process.pid,
      process_start: birth ?? 'test-birth',
      config_path: configPath,
      ready: true,
    });

    // 1. Absent bridge -> immediate unreachable (does not wait for timeoutMs)
    const absentStart = Date.now();
    const absent = await requestBridgeUpdateRuntimeSettings(
      configPath,
      'owner-1',
      { tool_approval_model: 'deepseek:chat' },
      5_000,
    );
    expect(absent).toEqual({ kind: 'unreachable' });
    expect(Date.now() - absentStart).toBeLessThan(2_000);

    // 2. Hanging bridge socket -> 504 runtime_settings_bridge_timeout, config.yaml untouched, no restart
    const endpoint = localNodeBridgeEndpoint(configPath);
    const serverSockets = new Set<net.Socket>();
    const hangingServer = net.createServer(sock => {
      serverSockets.add(sock);
      sock.once('close', () => serverSockets.delete(sock));
    });
    await new Promise<void>((resolveListen, rejectListen) => {
      hangingServer.once('error', rejectListen);
      hangingServer.listen(endpoint, () => resolveListen());
    });
    try {
      await expect(
        updateLocalNodeConfig({
          origin: 'http://127.0.0.1:8011',
          ownerId: 'owner-1',
          configPath,
          bridgeTimeoutMs: 120,
          update: {
            worker_runtimes: ['dsh', 'codex'],
            tool_approval_model: 'deepseek:chat',
            proxy: { enabled: false, url: '', no_proxy: '' },
            environment: [],
          },
        }),
      ).rejects.toMatchObject({ status: 504, errorCode: 'runtime_settings_bridge_timeout' });
      expect(await readFile(configPath, 'utf8')).toBe(beforeRaw);
    } finally {
      for (const s of serverSockets) s.destroy();
      await new Promise<void>(r => hangingServer.close(() => r()));
      await rm(endpoint, { force: true }).catch(() => {});
    }

    // 3. Prematurely closing bridge socket after receiving request -> immediate receipt_lost (does not wait for timeoutMs)
    const closingServer = net.createServer(sock => {
      sock.once('data', () => {
        sock.destroy();
      });
    });
    await new Promise<void>((resolveListen, rejectListen) => {
      closingServer.once('error', rejectListen);
      closingServer.listen(endpoint, () => resolveListen());
    });
    try {
      const closeStart = Date.now();
      const closed = await requestBridgeUpdateRuntimeSettings(
        configPath,
        'owner-1',
        { tool_approval_model: 'deepseek:chat' },
        5_000,
      );
      expect(closed.kind).toBe('receipt_lost');
      expect(Date.now() - closeStart).toBeLessThan(2_000);
    } finally {
      await new Promise<void>(r => closingServer.close(() => r()));
      await rm(endpoint, { force: true }).catch(() => {});
    }
  });
});

describe('installWorkerCatalog applyNodeRuntimeSettings non-blocking hot-apply', () => {
  it('completes approval model hot-update without blocking on cold probes, hanging partitions, or dormant reclaim, and skips unnecessary worker catalog fan-out', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-node-nonblock-'));
    tempDirs.push(dir);
    const configPath = join(dir, 'config.yaml');
    const cfgData = sampleConfig(dir);
    cfgData.gateway!.environment = { NANO_OWNER_CONFIG_ROOT: dir };
    await writeFile(configPath, JSON.stringify(cfgData, null, 2), 'utf8');

    const config = await NodeConfiguration.read(configPath);
    const abort = new AbortController();
    // Simulate hanging executable discovery and auth probes on Windows intranet.
    const manager = new WorkerModelCatalogManager(
      () => config.ownerRoot,
      () => config.value,
      () => new Promise(() => {}),
      () => ({}),
      { signal: abort.signal, probeAuth: () => new Promise(() => {}) },
    );

    const agentCfg = {
      agentId: 'agent-1',
      workerRuntimes: ['dsh', 'codex'],
      workerRuntime: 'dsh',
      approval: {
        reviewer: { provider: 'deepseek', model: 'deepseek-reasoner' },
      },
      guardrailEnabled: true,
    } as never;

    const catalogCalls: unknown[] = [];
    const approvalCalls: unknown[] = [];
    const errors: unknown[] = [];
    const hangPartition = {
      key: 'ordinary',
      agents: [agentCfg],
      runtime: {
        available: true,
        request: vi.fn((method: string, params: unknown) => {
          if (method === 'runtime.workers.catalog.updated') {
            catalogCalls.push(params);
            return new Promise(() => {});
          }
          if (method === 'runtime.approval.reviewer.updated') {
            approvalCalls.push(params);
            return new Promise(() => {});
          }
          return Promise.resolve({ ok: true });
        }),
      },
    };
    const reclaimHang = vi.fn(() => new Promise<boolean>(() => {}));
    const invalidateSpy = vi.fn();
    const relayRequest = vi.fn(async () => ({ ok: true }));

    const workers = installWorkerCatalog({
      health: {} as never,
      catalog: { manager, launches: [], syncAcpLaunches: vi.fn() } as never,
      configuration: config,
      agents: [agentCfg],
      runtime: {
        partitions: new Map([['ordinary', hangPartition]]),
        isDormant: () => false,
        startOrdinary: vi.fn(async () => {}),
      } as never,
      relay: { ready: true, request: relayRequest } as never,
      inspector: { invalidate: invalidateSpy } as never,
      release: { kind: 'source', version: 'source' } as never,
      nodeRedaction: { registerValues: vi.fn() } as never,
      cli: () => undefined,
      reclaimDormantOrdinary: reclaimHang,
      updating: () => false,
      trackAdmission: fn => fn(),
      reportError: err => errors.push(err),
      partitionRpcTimeoutMs: 120,
      propagationWaitMs: 80,
    });

    const startMs = Date.now();
    const res = await workers.applyNodeRuntimeSettings({
      tool_approval_model: 'deepseek:chat',
    });
    const elapsedMs = Date.now() - startMs;

    expect(elapsedMs).toBeLessThan(1_000);
    expect(res.tool_approval_model).toBe('deepseek:chat');
    expect((agentCfg as { approval: { reviewer: unknown } }).approval.reviewer).toEqual({
      provider: 'deepseek',
      model: 'deepseek-chat',
    });
    expect(catalogCalls).toHaveLength(0);
    expect(approvalCalls).toEqual([{ reviewer: { provider: 'deepseek', model: 'deepseek-chat' } }]);
    // Must notify IM without invalidating warm ConfigurationInspector tool/skill cache.
    expect(invalidateSpy).not.toHaveBeenCalled();
    expect(relayRequest).toHaveBeenCalledWith('node.capabilities.changed', {
      node_id: 'node-1',
      capabilities_revision: 1,
    });

    const disk = load(await readFile(configPath, 'utf8')) as NodeConfigurationFile;
    expect(disk.llm.tool_approval_model).toBe('deepseek:chat');

    // Wait past partitionRpcTimeoutMs to verify the timed-out partition RPC reports an error instead of leaking forever.
    await new Promise(resolve => setTimeout(resolve, 180));
    expect(errors.some(err => String(err).includes('runtime.approval.reviewer.updated timed out'))).toBe(true);

    // Cold-boot worker_runtimes change must NOT poison live partitions with synthetic available=false probes;
    // it returns immediately while scheduling background refresh instead.
    const rtStartMs = Date.now();
    const rtRes = await workers.applyNodeRuntimeSettings({
      worker_runtimes: ['dsh', 'codex', 'claude'],
    });
    expect(Date.now() - rtStartMs).toBeLessThan(1_000);
    expect(catalogCalls).toHaveLength(0);
    expect(rtRes.worker_runtimes.find(item => item.runtime === 'claude')?.enabled).toBe(true);

    abort.abort();
  });

  it('fans out worker_runtimes when probes are warm, bounds hanging catalog/guardrail RPCs, and runs reclaimDormantOrdinary asynchronously', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-node-warm-reclaim-'));
    tempDirs.push(dir);
    const configPath = join(dir, 'config.yaml');
    const cfgData = sampleConfig(dir);
    cfgData.gateway!.environment = { NANO_OWNER_CONFIG_ROOT: dir };
    await writeFile(configPath, JSON.stringify(cfgData, null, 2), 'utf8');

    const config = await NodeConfiguration.read(configPath);
    const manager = new WorkerModelCatalogManager(
      () => config.ownerRoot,
      () => config.value,
      async () => [
        { runtime: 'dsh', source: 'builtin', available: true, resolved_path: process.execPath, detail: 'Ready' },
        { runtime: 'codex', source: 'builtin', available: true, resolved_path: '/bin/codex', detail: 'Ready' },
      ],
      () => ({}),
      {
        probeAuth: async () => ({
          auth_status: 'authenticated',
          detail: 'Signed in',
          checked_at: new Date().toISOString(),
        }),
      },
    );
    // Warm probes and auth cache first.
    await manager.snapshot();

    const catalogCalls: unknown[] = [];
    const guardrailCalls: unknown[] = [];
    const errors: unknown[] = [];
    const ordinaryHang = {
      key: 'ordinary',
      agents: [],
      runtime: {
        available: true,
        request: vi.fn((method: string, params: unknown) => {
          if (method === 'runtime.workers.catalog.updated') {
            catalogCalls.push(params);
            return new Promise(() => {});
          }
          return Promise.resolve({ ok: true });
        }),
      },
    };
    const cliHang = {
      key: 'cli-main',
      agents: [],
      runtime: {
        available: true,
        request: vi.fn((method: string, params: unknown) => {
          if (method === 'runtime.guardrail.updated') {
            guardrailCalls.push(params);
            return new Promise(() => {});
          }
          return Promise.resolve({ ok: true });
        }),
      },
    };
    const reclaimHang = vi.fn(() => new Promise<boolean>(() => {}));

    const workers = installWorkerCatalog({
      health: {} as never,
      catalog: { manager, launches: [], syncAcpLaunches: vi.fn() } as never,
      configuration: config,
      agents: [],
      runtime: {
        partitions: new Map([
          ['ordinary', ordinaryHang],
          ['cli-main', cliHang],
        ]),
        isDormant: () => false,
        startOrdinary: vi.fn(async () => {}),
      } as never,
      relay: { ready: false, request: vi.fn() } as never,
      inspector: { invalidate: vi.fn() } as never,
      release: { kind: 'source', version: 'source' } as never,
      nodeRedaction: { registerValues: vi.fn() } as never,
      cli: () => undefined,
      reclaimDormantOrdinary: reclaimHang,
      updating: () => false,
      trackAdmission: fn => fn(),
      reportError: err => errors.push(err),
      partitionRpcTimeoutMs: 100,
      propagationWaitMs: 60,
      partitionRetryDelayMs: 60,
    });

    // Warm probes -> worker_runtimes change fans out and returns within propagationWaitMs even when partition hangs.
    const rtStart = Date.now();
    await workers.applyNodeRuntimeSettings({ worker_runtimes: ['dsh', 'codex', 'claude'] });
    expect(Date.now() - rtStart).toBeLessThan(800);
    expect(catalogCalls).toHaveLength(1);

    // Simulate zero-LLM-API guardrail disabled state so reclaimDormantOrdinary is actually invoked alongside a hanging cli-main guardrail RPC.
    vi.spyOn(config, 'guardrailStatus').mockReturnValue({ enabled: false, source: 'none', model: null });
    const grStart = Date.now();
    await workers.applyNodeRuntimeSettings({ tool_approval_model: 'deepseek:chat' });
    expect(Date.now() - grStart).toBeLessThan(800);
    expect(guardrailCalls).toEqual([{ enabled: false }]);

    // Wait past cli-main guardrail timeout so async reclaimDormantOrdinary runs and timeout error is reported.
    await new Promise(resolve => setTimeout(resolve, 160));
    expect(reclaimHang).toHaveBeenCalledTimes(1);
    expect(errors.some(err => String(err).includes('runtime.guardrail.updated timed out'))).toBe(true);
  });

  it('retries failed approval reviewer push once and fences stale retries when a newer approval revision supersedes it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-node-retry-fence-'));
    tempDirs.push(dir);
    const configPath = join(dir, 'config.yaml');
    const cfgData = sampleConfig(dir);
    cfgData.gateway!.environment = { NANO_OWNER_CONFIG_ROOT: dir };
    await writeFile(configPath, JSON.stringify(cfgData, null, 2), 'utf8');

    const config = await NodeConfiguration.read(configPath);
    const manager = new WorkerModelCatalogManager(
      () => config.ownerRoot,
      () => config.value,
      async () => [{ runtime: 'dsh', source: 'builtin', available: true, resolved_path: process.execPath, detail: 'Ready' }],
      () => ({}),
    );

    const sentReviewers: Array<{ provider: string; model: string } | null> = [];
    let failFirst = true;
    const partition = {
      key: 'ordinary',
      agents: [],
      runtime: {
        available: true,
        request: vi.fn(async (method: string, params: unknown) => {
          if (method === 'runtime.approval.reviewer.updated') {
            const reviewer = (params as { reviewer: { provider: string; model: string } | null }).reviewer;
            sentReviewers.push(reviewer);
            if (failFirst) {
              failFirst = false;
              throw new Error('transient rpc failure');
            }
          }
          return { ok: true };
        }),
      },
    };

    const workers = installWorkerCatalog({
      health: {} as never,
      catalog: { manager, launches: [], syncAcpLaunches: vi.fn() } as never,
      configuration: config,
      agents: [],
      runtime: {
        partitions: new Map([['ordinary', partition]]),
        isDormant: () => false,
        startOrdinary: vi.fn(async () => {}),
      } as never,
      relay: { ready: false, request: vi.fn() } as never,
      inspector: { invalidate: vi.fn() } as never,
      release: { kind: 'source', version: 'source' } as never,
      nodeRedaction: { registerValues: vi.fn() } as never,
      cli: () => undefined,
      updating: () => false,
      trackAdmission: fn => fn(),
      reportError: () => {},
      partitionRetryDelayMs: 40,
    });

    // A real config write can outlast the retry. Drive only timer callbacks
    // so this test controls which reviewer revision is committed at expiry.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const chat = { provider: 'deepseek', model: 'deepseek-chat' };
      await workers.applyNodeRuntimeSettings({ tool_approval_model: 'deepseek:chat' });
      await vi.advanceTimersByTimeAsync(39);
      expect(sentReviewers).toEqual([chat]);
      await vi.advanceTimersByTimeAsync(1);
      expect(sentReviewers).toEqual([chat, chat]);
      await vi.advanceTimersByTimeAsync(60);
      expect(sentReviewers).toEqual([chat, chat]);

      sentReviewers.length = 0;
      failFirst = true;
      await workers.applyNodeRuntimeSettings({ tool_approval_model: null });
      await vi.advanceTimersByTimeAsync(39);
      expect(sentReviewers).toEqual([null]);
      await workers.applyNodeRuntimeSettings({ tool_approval_model: 'deepseek:reasoner' });
      await vi.advanceTimersByTimeAsync(100);
      expect(sentReviewers).toEqual([
        null,
        { provider: 'deepseek', model: 'deepseek-reasoner' },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('filters stale authCache entries on resolved_path mismatch and broadcasts cold warmup when available runtimes appear with unknown auth', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-node-cold-warmup-'));
    tempDirs.push(dir);
    const configPath = join(dir, 'config.yaml');
    const cfgData = sampleConfig(dir);
    cfgData.gateway!.environment = { NANO_OWNER_CONFIG_ROOT: dir };
    await writeFile(configPath, JSON.stringify(cfgData, null, 2), 'utf8');
    const config = await NodeConfiguration.read(configPath);

    let onAuthChangedCount = 0;
    let probePath = '/v1/codex';
    const manager = new WorkerModelCatalogManager(
      () => config.ownerRoot,
      () => config.value,
      async () => [
        { runtime: 'dsh', source: 'builtin', available: true, resolved_path: process.execPath, detail: 'Ready' },
        { runtime: 'codex', source: 'builtin', available: true, resolved_path: probePath, detail: `Found ${probePath}` },
      ],
      () => ({}),
      {
        probeAuth: async () => ({
          auth_status: 'unknown',
          detail: 'unknown',
          checked_at: new Date().toISOString(),
        }),
        onAuthChanged: () => {
          onAuthChangedCount++;
        },
      },
    );

    // Cold immediateSnapshot triggers background warmup; even with auth_status='unknown', cold->available notifies callback.
    const cold = await manager.immediateSnapshot();
    expect(cold.find(item => item.runtime === 'codex')?.available).toBe(false);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(onAuthChangedCount).toBe(1);
    expect(manager.hasCachedProbes()).toBe(true);

    // Prime authCache for /v1/codex, then swap lastProbes to /v2/codex -> immediateSnapshot must NOT leak /v1 auth.
    const manager2 = new WorkerModelCatalogManager(
      () => config.ownerRoot,
      () => config.value,
      async () => [
        { runtime: 'dsh', source: 'builtin', available: true, resolved_path: process.execPath, detail: 'Ready' },
        { runtime: 'codex', source: 'builtin', available: true, resolved_path: probePath, detail: `Found ${probePath}` },
      ],
      () => ({}),
      {
        probeAuth: async () => ({
          auth_status: 'authenticated',
          detail: 'Signed in',
          checked_at: new Date().toISOString(),
        }),
      },
    );
    await manager2.snapshot();
    probePath = '/v2/codex';
    // Update probes without updating authCache for /v2/codex
    (manager2 as unknown as { lastProbes: unknown[] }).lastProbes = [
      { runtime: 'dsh', source: 'builtin', available: true, resolved_path: process.execPath, detail: 'Ready' },
      { runtime: 'codex', source: 'builtin', available: true, resolved_path: '/v2/codex', detail: 'Found /v2/codex' },
    ];
    const mismatched = await manager2.immediateSnapshot();
    expect(mismatched.find(item => item.runtime === 'codex')?.auth_status).toBe('unknown');
  });

  it('decodes multi-byte UTF-8 bridge replies split across chunks without corruption', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-node-utf8-bridge-'));
    tempDirs.push(dir);
    const configPath = join(dir, 'config.yaml');
    const endpoint = localNodeBridgeEndpoint(configPath);
    const replyJson = JSON.stringify({
      id: 'update-runtime-settings',
      ok: true,
      result: {
        worker_runtimes: [
          {
            runtime: 'dsh',
            enabled: true,
            available: true,
            resolved_path: null,
            detail: '内置受管引擎已就绪',
            model_probe_status: 'ready',
            default_model: 'deepseek:chat',
            models: [],
            checked_at: null,
          },
        ],
        tool_approval_model: 'deepseek:chat',
      },
    }) + '\n';
    const replyBytes = Buffer.from(replyJson, 'utf8');
    // Split right inside a 3-byte Chinese character.
    const chineseOffset = replyBytes.indexOf(Buffer.from('内置', 'utf8'));
    const splitAt = chineseOffset + 1;

    const server = net.createServer(sock => {
      sock.once('data', () => {
        sock.write(replyBytes.subarray(0, splitAt));
        setTimeout(() => sock.write(replyBytes.subarray(splitAt)), 10);
      });
    });
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(endpoint, () => resolveListen());
    });
    try {
      const outcome = await requestBridgeUpdateRuntimeSettings(
        configPath,
        'owner-1',
        { tool_approval_model: 'deepseek:chat' },
        5_000,
      );
      expect(outcome.kind).toBe('ok');
      if (outcome.kind === 'ok') {
        expect(outcome.worker_runtimes[0]?.detail).toBe('内置受管引擎已就绪');
      }
    } finally {
      await new Promise<void>(r => server.close(() => r()));
      await rm(endpoint, { force: true }).catch(() => {});
    }
  });

  it('completes healthy partition approval reviewer propagation synchronously before returning', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-node-fast-prop-'));
    tempDirs.push(dir);
    const configPath = join(dir, 'config.yaml');
    const cfgData = sampleConfig(dir);
    cfgData.gateway!.environment = { NANO_OWNER_CONFIG_ROOT: dir };
    await writeFile(configPath, JSON.stringify(cfgData, null, 2), 'utf8');

    const config = await NodeConfiguration.read(configPath);
    const manager = new WorkerModelCatalogManager(
      () => config.ownerRoot,
      () => config.value,
      async () => [{ runtime: 'dsh', source: 'builtin', available: true, resolved_path: process.execPath, detail: 'Ready' }],
      () => ({}),
    );

    let appliedInPartition = false;
    const fastPartition = {
      key: 'ordinary',
      agents: [],
      runtime: {
        available: true,
        request: vi.fn(async (method: string) => {
          if (method === 'runtime.approval.reviewer.updated') {
            await new Promise(resolve => setTimeout(resolve, 15));
            appliedInPartition = true;
          }
          return { ok: true };
        }),
      },
    };

    const workers = installWorkerCatalog({
      health: {} as never,
      catalog: { manager, launches: [], syncAcpLaunches: vi.fn() } as never,
      configuration: config,
      agents: [],
      runtime: {
        partitions: new Map([['ordinary', fastPartition]]),
        isDormant: () => false,
        startOrdinary: vi.fn(async () => {}),
      } as never,
      relay: { ready: false, request: vi.fn() } as never,
      inspector: { invalidate: vi.fn() } as never,
      release: { kind: 'source', version: 'source' } as never,
      nodeRedaction: { registerValues: vi.fn() } as never,
      cli: () => undefined,
      updating: () => false,
      trackAdmission: fn => fn(),
      reportError: () => {},
    });

    await workers.applyNodeRuntimeSettings({ tool_approval_model: 'deepseek:chat' });
    expect(appliedInPartition).toBe(true);
  });
});
