import { mkdir, mkdtemp, readFile, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dump } from 'js-yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  acpWorkerSecretsPath,
  NodeConfiguration,
  readAcpWorkerSecrets,
  type NodeConfigurationFile,
} from '../src/configuration.js';
import { probeDesktopWorkers } from '../src/local-admin.js';
import { runLocalAdminCli } from '../src/local-admin-cli.js';
import {
  probeAcpV1Models,
  readWorkerModelsCache,
  WorkerModelCatalogManager,
} from '../src/worker-models.js';

const FIXTURE = resolve(
  fileURLToPath(new URL('../../../packages/dsh-integration/tests/fixtures/fake-acp-v1-worker.mjs', import.meta.url)),
);

const tempDirs: string[] = [];
afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {});
  }
});

async function makeNodeConfig(ownerRoot: string, extra?: Partial<NodeConfigurationFile>): Promise<NodeConfiguration> {
  const configPath = join(ownerRoot, 'config.yaml');
  const file: NodeConfigurationFile = {
    node: { node_id: 'node-acp-test', node_name: 'ACP Test Node', user_id: 'owner-1' },
    im_service: { url: 'http://127.0.0.1:8011', token: 'node-token' },
    agents: [],
    gateway: {
      worker_runtimes: ['dsh'],
      worker_runtime: 'dsh',
      environment: { NANO_OWNER_CONFIG_ROOT: ownerRoot },
    },
    llm: {
      default_model: 'primary',
      providers: [
        {
          name: 'mock',
          base_url: 'http://127.0.0.1:9999/v1',
          api_key: 'mock-key',
          models: [{ name: 'primary', id: 'primary' }],
        },
      ],
    },
    ...extra,
  };
  await writeFile(configPath, dump(file, { noRefs: true }), 'utf8');
  return NodeConfiguration.read(configPath);
}

describe('Node custom ACP worker configuration, secrets, and probing', () => {
  it.skipIf(process.platform === 'win32')('probes an engine-only PATH without exposing it in discovery or cache', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nano-acp-path-'));
    tempDirs.push(root);
    const config = await makeNodeConfig(root);
    const directory = join(root, 'private  bin');
    await mkdir(directory);
    await symlink(process.execPath, join(directory, 'test-only-acp'));
    const save = (path: string, ...args: string[]) => config.upsertAcpWorker('acp:local', {
      display_name: 'Local', command: 'test-only-acp', args: [FIXTURE, ...args], enable: true,
      env_updates: [{key:'PATH', value:path}],
    });
    await save(directory);
    const discover = async () => (await probeDesktopWorkers(undefined, await config.resolveAcpWorkerLaunchConfigs()))
      .filter(item => item.runtime === 'acp:local');
    const manager = new WorkerModelCatalogManager(() => root, () => config.value, discover, () => process.env,
      {resolveAcpLaunches: () => config.resolveAcpWorkerLaunchConfigs()});
    const catalog = await manager.refresh();
    expect(catalog.find(item => item.runtime === 'acp:local')?.ready_for_main).toBe(true);
    expect(JSON.stringify([await discover(), catalog, await readWorkerModelsCache(root)])).not.toContain(directory);
    const missing = join(root, 'missing');
    await save(missing);
    expect((await manager.refresh()).find(item => item.runtime === 'acp:local')?.ready_for_main).toBe(false);

    await save(missing + ':' + directory, '--fail-with-env=PATH');
    const handshake = await manager.refresh();
    expect(handshake.find(item => item.runtime === 'acp:local')?.detail).toContain('[redacted]');
    expect(/private +bin/.test(JSON.stringify([handshake, await readWorkerModelsCache(root)]))).toBe(false);

    // A valid executable with a missing interpreter fails after PATH lookup.
    await unlink(join(directory, 'test-only-acp'));
    await writeFile(join(directory, 'test-only-acp'), '#!/does/not/exist\n', {mode:0o755});
    await save(missing + ':' + directory);
    const failed = await manager.refresh();
    expect(failed.find(item => item.runtime === 'acp:local')?.ready_for_main).toBe(false);
    expect(JSON.stringify([failed, await readWorkerModelsCache(root)]).includes(directory)).toBe(false);
  });

  it('allows a cold ACP session beyond eight seconds and reports the timed-out phase on retry', async () => {
    const ownerRoot = await mkdtemp(join(tmpdir(), 'nano-acp-slow-'));
    tempDirs.push(ownerRoot);
    const config = await makeNodeConfig(ownerRoot);
    await config.upsertAcpWorker('acp:slow', {
      display_name: 'Slow ACP', command: process.execPath,
      args: [FIXTURE, '--session-delay-ms=8500'], enable: true,
    });
    const manager = new WorkerModelCatalogManager(
      () => config.ownerRoot, () => config.value,
      () => probeDesktopWorkers(undefined, config.configuredAcpWorkers()),
      () => process.env,
      { resolveAcpLaunches: () => config.resolveAcpWorkerLaunchConfigs() },
    );
    const catalog = await manager.refresh(undefined, ['acp:slow']);
    expect(catalog.find(item => item.runtime === 'acp:slow')).toMatchObject({ready_for_main: true});
    const timedOut = await probeAcpV1Models(process.execPath, [FIXTURE, '--session-delay-ms=8500'], process.env, 1000);
    expect(timedOut.outcome).toBe('timeout');
    expect(timedOut.detail).toContain('session/new');
    expect(timedOut.detail).not.toContain('请确认命令支持');
  }, 20_000);

  it('persists secrets to 0600 acp-worker-secrets.json, keeps config.yaml secret-free, handles tri-state env_updates, and guards last enabled runtime deletion', async () => {
    const ownerRoot = await mkdtemp(join(tmpdir(), 'nano-node-acp-cfg-'));
    tempDirs.push(ownerRoot);
    const config = await makeNodeConfig(ownerRoot);

    const created = await config.upsertAcpWorker('acp:demo', {
      display_name: 'Demo ACP',
      command: process.execPath,
      args: [FIXTURE, '--banner'],
      mode: 'code',
      env_updates: [
        { key: 'DEMO_TOKEN', value: 'super-secret-value-12345' },
        { key: 'DEMO_REGION', value: 'us-east' },
      ],
      enable: true,
    });

    expect(created.runtimeId).toBe('acp:demo');
    expect(created.workerRuntimes).toEqual(['dsh', 'acp:demo']);
    expect(created.launchConfig.env).toEqual({
      DEMO_TOKEN: 'super-secret-value-12345',
      DEMO_REGION: 'us-east',
    });

    // Verify 0600 permissions on acp-worker-secrets.json
    const secretFile = acpWorkerSecretsPath(ownerRoot);
    const info = await stat(secretFile);
    if (process.platform !== 'win32') {
      expect(info.mode & 0o777).toBe(0o600);
    }

    // Verify config.yaml contains env_keys only, NEVER secret plaintext
    const yamlRaw = await readFile(config.path, 'utf8');
    expect(yamlRaw).toContain('DEMO_TOKEN');
    expect(yamlRaw).not.toContain('super-secret-value-12345');

    // Tri-state update: leave DEMO_TOKEN untouched, overwrite DEMO_REGION, delete nothing yet, then delete DEMO_REGION
    await config.upsertAcpWorker('acp:demo', {
      display_name: 'Demo ACP v2',
      command: process.execPath,
      args: [FIXTURE],
      env_updates: [{ key: 'DEMO_REGION', value: null }],
    });
    const secretsAfter = await readAcpWorkerSecrets(ownerRoot);
    expect(secretsAfter.workers['acp:demo']).toEqual({ DEMO_TOKEN: 'super-secret-value-12345' });

    // Disable dsh so acp:demo is the only enabled runtime -> deletion must be refused
    await config.persistRuntimeSettings({ worker_runtimes: ['acp:demo'] });
    await expect(config.deleteAcpWorker('acp:demo')).rejects.toMatchObject({
      error_code: 'cannot_delete_last_enabled_runtime',
    });

    // Re-enable dsh, then delete acp:demo -> removes config + secrets cleanly
    await config.persistRuntimeSettings({ worker_runtimes: ['dsh', 'acp:demo'] });
    const deleted = await config.deleteAcpWorker('acp:demo');
    expect(deleted.workerRuntimes).toEqual(['dsh']);
    expect(config.configuredAcpWorkers()).toEqual([]);
    const secretsFinal = await readAcpWorkerSecrets(ownerRoot);
    expect(secretsFinal.workers['acp:demo']).toBeUndefined();
  });

  it('probes custom ACP workers for ready, no_models, auth_required, and redacted handshake_failed states and invalidates cache on config_fingerprint change', async () => {
    const ownerRoot = await mkdtemp(join(tmpdir(), 'nano-node-acp-probe-'));
    tempDirs.push(ownerRoot);
    const config = await makeNodeConfig(ownerRoot);

    // 1. Ready with models
    const readyProbe = await probeAcpV1Models(process.execPath, [FIXTURE, '--banner'], process.env, 5_000);
    expect(readyProbe.outcome).toBe('ready');
    expect(readyProbe.default_model).toBe('fake-acp-pro');
    expect(readyProbe.models.map(m => m.id)).toEqual(['fake-acp-pro', 'fake-acp-fast']);

    // 2. Handshake succeeded with 0 models -> no_models (catalog marks available: true, model_probe_status: 'unavailable')
    await config.upsertAcpWorker('acp:nomodel', {
      display_name: 'No Model ACP',
      command: process.execPath,
      args: [FIXTURE, '--no-models'],
      enable: true,
    });

    // 3. Auth failure -> auth_required
    await config.upsertAcpWorker('acp:authfail', {
      display_name: 'Auth Fail ACP',
      command: process.execPath,
      args: [FIXTURE, '--auth-error'],
      enable: true,
    });

    // 4. Handshake failure leaking secret -> redacted in detail and disk cache!
    const secretVal = 'TOP_SECRET_PROBE_LEAK_XYZ123';
    await config.upsertAcpWorker('acp:leakfail', {
      display_name: 'Leak Fail ACP',
      command: process.execPath,
      args: [FIXTURE, '--fail-with-env=LEAK_KEY'],
      env_updates: [{ key: 'LEAK_KEY', value: secretVal }],
      enable: true,
    });

    const manager = new WorkerModelCatalogManager(
      () => config.ownerRoot,
      () => config.value,
      () => probeDesktopWorkers(undefined, config.configuredAcpWorkers()),
      () => process.env,
      {
        timeoutMs: 5_000,
        resolveAcpLaunches: () => config.resolveAcpWorkerLaunchConfigs(),
      },
    );

    const catalog = await manager.refresh();
    const noModelItem = catalog.find(item => item.runtime === 'acp:nomodel');
    expect(noModelItem).toMatchObject({
      runtime: 'acp:nomodel',
      display_name: 'No Model ACP',
      source: 'custom_acp',
      available: true,
      model_probe_status: 'unavailable',
      models: [],
    });

    const authItem = catalog.find(item => item.runtime === 'acp:authfail');
    expect(authItem).toMatchObject({
      runtime: 'acp:authfail',
      available: false,
      model_probe_status: 'unavailable',
    });
    expect(authItem?.detail).toContain('登录认证');

    const leakItem = catalog.find(item => item.runtime === 'acp:leakfail');
    expect(leakItem?.available).toBe(false);
    expect(leakItem?.detail).not.toContain(secretVal);
    expect(leakItem?.detail).toContain('[redacted]');

    const rawCache = await readFile(join(ownerRoot, 'worker-models-cache.json'), 'utf8');
    expect(rawCache).not.toContain(secretVal);

    // Changing args changes config_fingerprint -> previous cached failure is invalidated on snapshot()!
    await config.upsertAcpWorker('acp:authfail', {
      display_name: 'Auth Fail ACP',
      command: process.execPath,
      args: [FIXTURE, '--banner'],
    });
    const afterEditSnapshot = await manager.snapshot();
    const invalidated = afterEditSnapshot.find(item => item.runtime === 'acp:authfail');
    expect(invalidated?.model_probe_status).toBe('unprobed');

    // Targeted refresh of acp:authfail turns it ready
    const afterTargetedRefresh = await manager.refresh(undefined, ['acp:authfail']);
    const nowReady = afterTargetedRefresh.find(item => item.runtime === 'acp:authfail');
    expect(nowReady).toMatchObject({
      available: true,
      model_probe_status: 'ready',
      default_model: 'fake-acp-pro',
    });
    const cacheFile = await readWorkerModelsCache(ownerRoot);
    expect(cacheFile.runtimes['acp:authfail']?.probe_outcome).toBe('ready');
  });

  it('preserves configured custom ACP workers when Desktop probe-workers runs during PATH edits', async () => {
    const ownerRoot = await mkdtemp(join(tmpdir(), 'nano-node-acp-probe-cli-'));
    tempDirs.push(ownerRoot);
    const config = await makeNodeConfig(ownerRoot);
    await config.upsertAcpWorker('acp:demo-probe', {
      display_name: 'Demo Probe ACP',
      command: process.execPath,
      args: [FIXTURE],
      enable: true,
    });
    const chunks: string[] = [];
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    });
    const prevIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    try {
      const code = await runLocalAdminCli(['probe-workers'], {
        origin: 'http://127.0.0.1:8011',
        ownerId: 'owner-1',
        configPath: config.path,
      });
      expect(code).toBe(0);
      const parsed = JSON.parse(chunks.join('')) as {
        ok: boolean;
        data: { workers: Array<{ runtime: string; display_name?: string; source?: string; available: boolean }> };
      };
      expect(parsed.ok).toBe(true);
      expect(parsed.data.workers.find(w => w.runtime === 'acp:demo-probe')).toMatchObject({
        runtime: 'acp:demo-probe',
        display_name: 'Demo Probe ACP',
        source: 'custom_acp',
        available: true,
      });
    } finally {
      Object.defineProperty(process.stdin, 'isTTY', { value: prevIsTTY, configurable: true });
      writeSpy.mockRestore();
    }
  });

  it('never uses shell: true in apps/node/src/worker-models.ts', async () => {
    const src = await readFile(resolve(fileURLToPath(new URL('../src/worker-models.ts', import.meta.url))), 'utf8');
    expect(src).not.toMatch(/\bshell\s*:\s*(?:true|isWindowsBatch)/);
  });
});
