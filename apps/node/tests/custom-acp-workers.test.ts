import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dump } from 'js-yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  acpWorkerConfigFingerprint,
  acpWorkerSecretsPath,
  NodeConfiguration,
  readAcpWorkerSecrets,
  type NodeConfigurationFile,
} from '../src/configuration.js';
import {
  probeDesktopWorkers,
  probeLocalNodeAcpWorker,
  upsertLocalNodeAcpWorker,
} from '../src/local-admin.js';
import { runLocalAdminCli } from '../src/local-admin-cli.js';
import {
  probeAcpV1Models,
  probeAcpWorkerDraft,
  readWorkerModelsCache,
  WorkerModelCatalogManager,
} from '../src/worker-models.js';
import { installWorkerCatalog, prepareWorkerCatalog } from '../src/worker-catalog-service.js';
import { processBirth } from '../src/lifecycle.js';
import { localNodeBridgeEndpoint } from '../src/platform-io.js';
import net from 'node:net';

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

  it('extracts and persists rich available_modes/default_mode across ready, no_models, invalid-mode handshake_failed, and observe()', async () => {
    const ownerRoot = await mkdtemp(join(tmpdir(), 'nano-node-acp-modes-'));
    tempDirs.push(ownerRoot);
    const config = await makeNodeConfig(ownerRoot);
    const modesJson = JSON.stringify([
      { id: 'default', name: 'Default', description: 'Standard approval before edits and commands.' },
      { id: 'auto', name: 'Auto', description: 'Classifier approves routine safe actions.' },
      { id: 'plan', name: 'plan' },
    ]);

    // 1. Ready branch returns rich modes + default_mode
    const ready = await probeAcpV1Models(
      process.execPath,
      [FIXTURE, `--modes-json=${modesJson}`, '--default-mode=default'],
      process.env,
      5_000,
    );
    expect(ready.outcome).toBe('ready');
    expect(ready.default_mode).toBe('default');
    expect(ready.available_modes).toEqual([
      { id: 'default', name: 'Default', description: 'Standard approval before edits and commands.', risk_tier: 'conservative' },
      { id: 'auto', name: 'Auto', description: 'Classifier approves routine safe actions.', risk_tier: 'balanced' },
      { id: 'plan', risk_tier: 'conservative' },
    ]);

    // 2. no_models branch also returns available_modes & default_mode
    const noModels = await probeAcpV1Models(
      process.execPath,
      [FIXTURE, '--no-models', `--modes-json=${modesJson}`, '--default-mode=auto'],
      process.env,
      5_000,
    );
    expect(noModels.outcome).toBe('no_models');
    expect(noModels.default_mode).toBe('auto');
    expect(noModels.available_modes?.map(m => m.id)).toEqual(['default', 'auto', 'plan']);

    // 3. Invalid configured mode returns handshake_failed WITH available_modes & default_mode
    await config.upsertAcpWorker('acp:moded', {
      display_name: 'Moded ACP',
      command: process.execPath,
      args: [FIXTURE, `--modes-json=${modesJson}`, '--default-mode=default'],
      mode: '--allow-dangerously-skip-permissions',
      enable: true,
    });
    const manager = new WorkerModelCatalogManager(
      () => config.ownerRoot,
      () => config.value,
      () => probeDesktopWorkers(undefined, config.configuredAcpWorkers()),
      () => process.env,
      { timeoutMs: 5_000, resolveAcpLaunches: () => config.resolveAcpWorkerLaunchConfigs() },
    );
    const failedCatalog = await manager.refresh(undefined, ['acp:moded']);
    const failedItem = failedCatalog.find(item => item.runtime === 'acp:moded');
    expect(failedItem?.available).toBe(false);
    expect(failedItem?.detail).toContain('--allow-dangerously-skip-permissions');
    expect(failedItem?.acp?.default_mode).toBe('default');
    expect(failedItem?.acp?.available_modes?.map(m => m.id)).toEqual(['default', 'auto', 'plan']);

    // Fix mode -> ready -> observe() MUST preserve available_modes & default_mode when config_fingerprint matches!
    await config.upsertAcpWorker('acp:moded', {
      display_name: 'Moded ACP',
      command: process.execPath,
      args: [FIXTURE, `--modes-json=${modesJson}`, '--default-mode=default'],
      mode: 'auto',
      enable: true,
    });
    const readyCatalog = await manager.refresh(undefined, ['acp:moded']);
    expect(readyCatalog.find(item => item.runtime === 'acp:moded')?.acp?.available_modes?.length).toBe(3);

    const currentLaunches = await config.resolveAcpWorkerLaunchConfigs();
    const modedLaunch = currentLaunches.find(item => item.id === 'acp:moded')!;
    await manager.observe(
      'acp:moded',
      [{ id: 'fake-acp-pro-v2', is_default: true }],
      'fake-acp-pro-v2',
      undefined,
      acpWorkerConfigFingerprint(modedLaunch),
    );
    const afterObserve = await manager.snapshot();
    const observedItem = afterObserve.find(item => item.runtime === 'acp:moded');
    expect(observedItem?.models[0]?.id).toBe('fake-acp-pro-v2');
    expect(observedItem?.acp?.default_mode).toBe('default');
    expect(observedItem?.acp?.available_modes?.map(m => m.id)).toEqual(['default', 'auto', 'plan']);
  });

  it('probes read-only without disk writes, merges stored secrets in memory, handles unknown runtime_id, and enforces skip_probe invariants', async () => {
    const ownerRoot = await mkdtemp(join(tmpdir(), 'nano-node-acp-draft-'));
    tempDirs.push(ownerRoot);
    const config = await makeNodeConfig(ownerRoot);
    const secretVal = 'STORED_ACP_SECRET_991122';
    await config.upsertAcpWorker('acp:existing', {
      display_name: 'Existing ACP',
      command: process.execPath,
      args: [FIXTURE],
      env_updates: [{ key: 'EXISTING_KEY', value: secretVal }],
      enable: true,
    });
    const configBefore = await readFile(config.path, 'utf8');
    const secretsBefore = await readFile(acpWorkerSecretsPath(ownerRoot), 'utf8');

    // Dry-run probe with runtime_id merges stored secrets in memory and redacts errors without touching disk!
    const leakProbe = await probeAcpWorkerDraft({
      input: {
        runtime_id: 'acp:existing',
        command: process.execPath,
        args: [FIXTURE, '--fail-with-env=EXISTING_KEY'],
      },
      existingLaunches: await config.resolveAcpWorkerLaunchConfigs(),
      baseEnv: process.env,
      timeoutMs: 5_000,
    });
    expect(leakProbe.outcome).toBe('handshake_failed');
    expect(leakProbe.available).toBe(false);
    expect(leakProbe.detail).not.toContain(secretVal);
    expect(leakProbe.detail).toContain('[redacted]');

    for (const echo of [
      {models:[{id:'model-'+secretVal}]}, {default_model:secretVal},
      {available_modes:[{id:secretVal}]}, {default_mode:secretVal},
    ]) {
      const result = await probeAcpWorkerDraft({
        input:{runtime_id:'acp:existing',command:process.execPath,args:[FIXTURE]},
        existingLaunches:await config.resolveAcpWorkerLaunchConfigs(),
        baseEnv:process.env,
        probeCustomAcp:async()=>({outcome:'ready',models:[],default_model:null,...echo}),
      });
      expect(result.available).toBe(false);
      expect(JSON.stringify(result)).not.toContain(secretVal);
    }

    // Unknown/deleted runtime_id probes gracefully without throwing 404
    const unknownProbe = await probeAcpWorkerDraft({
      input: {
        runtime_id: 'acp:deleted-engine',
        command: process.execPath,
        args: [FIXTURE, '--modes=default,auto'],
      },
      existingLaunches: await config.resolveAcpWorkerLaunchConfigs(),
      baseEnv: process.env,
      timeoutMs: 5_000,
    });
    expect(unknownProbe.outcome).toBe('ready');
    expect(unknownProbe.available).toBe(true);
    expect(unknownProbe.available_modes.map(m => m.id)).toEqual(['default', 'auto']);

    // Verify zero disk writes to config.yaml, acp-worker-secrets.json, or worker-models-cache.json
    expect(await readFile(config.path, 'utf8')).toBe(configBefore);
    expect(await readFile(acpWorkerSecretsPath(ownerRoot), 'utf8')).toBe(secretsBefore);
    const cacheAfterProbe = await readWorkerModelsCache(ownerRoot);
    expect(cacheAfterProbe.runtimes['acp:existing']).toBeUndefined();
    expect(cacheAfterProbe.runtimes['acp:deleted-engine']).toBeUndefined();

    // skip_probe: true with enable: true MUST be rejected
    await expect(
      config.upsertAcpWorker('acp:draft-bad', {
        display_name: 'Bad Draft',
        command: process.execPath,
        args: [FIXTURE, '--auth-error'],
        skip_probe: true,
        enable: true,
      }),
    ).rejects.toMatchObject({ error_code: 'invalid_acp_worker' });

    // skip_probe: true omitting enable forces enable: false and writes scrubbed non-ready draft cache entry
    const draftSaved = await config.upsertAcpWorker('acp:draft-auth', {
      display_name: 'Draft Auth ACP',
      command: process.execPath,
      args: [FIXTURE, '--auth-error'],
      env_updates: [{ key: 'DRAFT_SECRET', value: secretVal }],
      skip_probe: true,
      draft_probe_outcome: 'auth_required',
      draft_probe_detail: `Need login token=${secretVal}`,
    });
    expect(draftSaved.workerRuntimes).not.toContain('acp:draft-auth');
    const manager = new WorkerModelCatalogManager(
      () => config.ownerRoot,
      () => config.value,
      () => probeDesktopWorkers(undefined, config.configuredAcpWorkers()),
      () => process.env,
      { resolveAcpLaunches: () => config.resolveAcpWorkerLaunchConfigs() },
    );
    const draftCatalog = await manager.recordDraftProbe(draftSaved.runtimeId, draftSaved.launchConfig, {
      outcome: 'auth_required',
      detail: `Need login token=${secretVal}`,
    });
    const draftItem = draftCatalog.find(item => item.runtime === 'acp:draft-auth');
    expect(draftItem).toMatchObject({
      enabled: false,
      available: false,
      ready_for_main: false,
      auth_status: 'unauthenticated',
      unready_reason: 'not_logged_in',
    });
    expect(draftItem?.detail).not.toContain(secretVal);
    expect(draftItem?.detail).toContain('[redacted]');
  });

  it('refuses silent disk fallback when live daemon bridge is unreachable or times out', async () => {
    const ownerRoot = await mkdtemp(join(tmpdir(), 'nano-node-acp-bridge-guard-'));
    tempDirs.push(ownerRoot);
    const config = await makeNodeConfig(ownerRoot);
    const birth = await processBirth(process.pid);
    await writeFile(
      join(ownerRoot, '.gateway-state.json'),
      JSON.stringify({
        pid: process.pid,
        process_start: birth,
        config_path: config.path,
        ready: true,
        connected: true,
      }),
      'utf8',
    );
    const beforeYaml = await readFile(config.path, 'utf8');

    // 1. Live daemon with unreachable bridge -> 503 local_node_bridge_unavailable, config.yaml untouched!
    await expect(
      upsertLocalNodeAcpWorker({
        origin: 'http://127.0.0.1:8011',
        ownerId: 'owner-1',
        runtimeId: 'acp:live-fail',
        input: { display_name: 'Live Fail', command: process.execPath, args: [FIXTURE] },
        configPath: config.path,
        bridgeTimeoutMs: 500,
      }),
    ).rejects.toMatchObject({ status: 503, errorCode: 'local_node_bridge_unavailable' });
    expect(await readFile(config.path, 'utf8')).toBe(beforeYaml);

    await expect(
      probeLocalNodeAcpWorker({
        origin: 'http://127.0.0.1:8011',
        ownerId: 'owner-1',
        input: { command: process.execPath, args: [FIXTURE] },
        configPath: config.path,
        bridgeTimeoutMs: 500,
      }),
    ).rejects.toMatchObject({ status: 503, errorCode: 'local_node_bridge_unavailable' });

    // 2. Live daemon with hanging bridge socket -> 504 acp_worker_bridge_timeout, config.yaml untouched!
    const endpoint = localNodeBridgeEndpoint(config.path);
    const serverSockets = new Set<net.Socket>();
    const hangingServer = net.createServer(sock => {
      serverSockets.add(sock);
      sock.once('close', () => serverSockets.delete(sock));
      // Intentionally do not reply so client bridge timeout triggers.
    });
    await new Promise<void>((resolveListen, rejectListen) => {
      hangingServer.once('error', rejectListen);
      hangingServer.listen(endpoint, () => resolveListen());
    });
    try {
      await expect(
        upsertLocalNodeAcpWorker({
          origin: 'http://127.0.0.1:8011',
          ownerId: 'owner-1',
          runtimeId: 'acp:live-timeout',
          input: { display_name: 'Live Timeout', command: process.execPath, args: [FIXTURE] },
          configPath: config.path,
          bridgeTimeoutMs: 120,
        }),
      ).rejects.toMatchObject({ status: 504, errorCode: 'acp_worker_bridge_timeout' });
      expect(await readFile(config.path, 'utf8')).toBe(beforeYaml);
    } finally {
      for (const s of serverSockets) s.destroy();
      await new Promise<void>(r => hangingServer.close(() => r()));
      await rm(endpoint, { force: true }).catch(() => {});
    }
  });

  it('tracks catalogRevision in fanOutWorkerCatalog and replays missed updates when a partition becomes ready', async () => {
    const ownerRoot = await mkdtemp(join(tmpdir(), 'nano-node-acp-fanout-'));
    tempDirs.push(ownerRoot);
    const config = await makeNodeConfig(ownerRoot);
    const controller = new AbortController();
    const catalogState = await prepareWorkerCatalog(config, controller.signal);

    let partitionAvailable = false;
    const receivedUpdates: Array<{ acpWorkers: Array<{ id: string; command: string }> }> = [];
    const fakePartition = {
      key: 'ordinary',
      agents: [],
      runtime: {
        get available() {
          return partitionAvailable;
        },
        request: vi.fn(async (method: string, params: unknown) => {
          if (method === 'runtime.workers.catalog.updated') {
            receivedUpdates.push(params as { acpWorkers: Array<{ id: string; command: string }> });
          }
          return {};
        }),
      },
    };
    const workers = installWorkerCatalog({
      health: {} as never,
      catalog: catalogState,
      configuration: config,
      agents: [],
      runtime: { partitions: new Map([['ordinary', fakePartition]]), isDormant: () => false } as never,
      relay: { ready: false, request: vi.fn() } as never,
      inspector: { invalidate: vi.fn() } as never,
      release: { kind: 'source', version: 'source' } as never,
      nodeRedaction: { registerValues: vi.fn() } as never,
      cli: () => undefined,
      updating: () => false,
      trackAdmission: (fn) => fn(),
      reportError: () => {},
    });

    // Save custom ACP while ordinary partition is unavailable -> fanOut increments revision, skips unavailable
    await config.upsertAcpWorker('acp:late', {
      display_name: 'Late Sync ACP',
      command: process.execPath,
      args: [FIXTURE],
      enable: true,
    });
    await workers.fanOutWorkerCatalog(await catalogState.manager.snapshot());
    expect(receivedUpdates).toHaveLength(0);
    expect(workers.currentCatalogRevision()).toBe(1);

    // Partition finishes initialize at revision 0 and becomes available -> syncPartitionWorkerCatalog replays update!
    partitionAvailable = true;
    await workers.syncPartitionWorkerCatalog('ordinary', 0);
    expect(receivedUpdates).toHaveLength(1);
    expect(receivedUpdates[0]?.acpWorkers.find(w => w.id === 'acp:late')).toBeDefined();

    // Already synced at current revision -> no duplicate replay
    await workers.syncPartitionWorkerCatalog('ordinary');
    expect(receivedUpdates).toHaveLength(1);
    controller.abort();
  });

  it('probes before writing on non-draft upsert (offline + online), preserves existing config/secrets on 422, reuses verified probe once, and skips probe on display-name-only edit', async () => {
    const ownerRoot = await mkdtemp(join(tmpdir(), 'nano-node-acp-probe-before-write-'));
    tempDirs.push(ownerRoot);
    const config = await makeNodeConfig(ownerRoot);
    const beforeEmptyYaml = await readFile(config.path, 'utf8');

    // 1. Offline create with failing probe -> 422 acp_worker_probe_failed, config.yaml & secrets untouched!
    let probeCalls = 0;
    const probeCustomAcp = vi.fn(async (launch) => {
      probeCalls += 1;
      if (launch.args.includes('--broken')) {
        return {
          outcome: 'handshake_failed' as const,
          default_model: null,
          models: [],
          detail: 'ACP handshake failed with secret-new-token',
        };
      }
      return {
        outcome: 'ready' as const,
        default_model: 'custom-m1',
        models: [{ id: 'custom-m1', is_default: true }],
        available_modes: [{ id: 'auto', name: 'Auto' }],
        default_mode: 'auto',
        detail: '已检测到 · ready',
      };
    });

    await expect(
      upsertLocalNodeAcpWorker({
        origin: 'http://127.0.0.1:8011',
        ownerId: 'owner-1',
        runtimeId: 'acp:bad-create',
        input: {
          display_name: 'Bad Create',
          command: process.execPath,
          args: [FIXTURE, '--broken'],
          env_updates: [{ key: 'API_KEY', value: 'secret-new-token' }],
        },
        configPath: config.path,
        proberDeps: { probeCustomAcp },
      }),
    ).rejects.toMatchObject({
      status: 422,
      errorCode: 'acp_worker_probe_failed',
    });
    expect(await readFile(config.path, 'utf8')).toBe(beforeEmptyYaml);
    expect(existsSync(join(ownerRoot, 'acp-worker-secrets.json'))).toBe(false);
    expect(probeCalls).toBe(1);

    // 2. Offline create with passing probe -> writes atomically, refreshes lastProbes (available=true), and probes ONLY ONCE!
    probeCalls = 0;
    const created = await upsertLocalNodeAcpWorker({
      origin: 'http://127.0.0.1:8011',
      ownerId: 'owner-1',
      runtimeId: 'acp:good',
      input: {
        display_name: 'Good ACP',
        command: process.execPath,
        args: [FIXTURE],
        mode: 'auto',
        env_updates: [{ key: 'API_KEY', value: 'secret-good-1' }],
      },
      configPath: config.path,
      proberDeps: { probeCustomAcp },
    });
    expect(probeCalls).toBe(1);
    expect(created.catalog_item).toMatchObject({
      runtime: 'acp:good',
      display_name: 'Good ACP',
      enabled: true,
      available: true,
      ready_for_main: true,
      default_model: 'custom-m1',
    });
    const goodYaml = await readFile(config.path, 'utf8');
    const goodSecrets = await readFile(join(ownerRoot, 'acp-worker-secrets.json'), 'utf8');
    expect(goodSecrets).toContain('secret-good-1');

    await expect(upsertLocalNodeAcpWorker({
      origin:'http://127.0.0.1:8011',ownerId:'owner-1',runtimeId:'acp:good',
      input:{display_name:'Good ACP', command:process.execPath,args:[FIXTURE,'--echo'],mode:'auto'},
      configPath:config.path,
      proberDeps:{probeCustomAcp:async launch=>({
        outcome:'ready',default_model:null,models:[{id:launch.env.API_KEY!}],
      })},
    })).rejects.toMatchObject({status:422,errorCode:'acp_worker_probe_failed'});
    expect(await readFile(config.path, 'utf8')).toBe(goodYaml);
    expect(await readFile(join(ownerRoot,'worker-models-cache.json'), 'utf8')).not.toContain('secret-good-1');

    // 3. Offline edit with broken args + new secret -> 422, original config.yaml & secrets 100% preserved, secret scrubbed!
    probeCalls = 0;
    await expect(
      upsertLocalNodeAcpWorker({
        origin: 'http://127.0.0.1:8011',
        ownerId: 'owner-1',
        runtimeId: 'acp:good',
        input: {
          display_name: 'Broken Edit',
          command: process.execPath,
          args: [FIXTURE, '--broken'],
          mode: 'auto',
          env_updates: [{ key: 'API_KEY', value: 'secret-new-token' }],
        },
        configPath: config.path,
        proberDeps: { probeCustomAcp },
      }),
    ).rejects.toMatchObject({
      status: 422,
      errorCode: 'acp_worker_probe_failed',
    });
    expect(probeCalls).toBe(1);
    expect(await readFile(config.path, 'utf8')).toBe(goodYaml);
    expect(await readFile(join(ownerRoot, 'acp-worker-secrets.json'), 'utf8')).toBe(goodSecrets);

    // 4. Display-name-only edit skips live probe completely (even when probe would fail!)
    probeCalls = 0;
    const renamed = await upsertLocalNodeAcpWorker({
      origin: 'http://127.0.0.1:8011',
      ownerId: 'owner-1',
      runtimeId: 'acp:good',
      input: {
        display_name: 'Good ACP Renamed',
        command: process.execPath,
        args: [FIXTURE],
        mode: 'auto',
      },
      configPath: config.path,
      proberDeps: {
        probeCustomAcp: vi.fn(async () => {
          probeCalls += 1;
          throw new Error('must not be called for display-name-only edit');
        }),
      },
    });
    expect(probeCalls).toBe(0);
    expect(renamed.catalog_item.display_name).toBe('Good ACP Renamed');

    // 5. Online applyNodeAcpWorkerUpsert: bad command -> 422 acp_worker_probe_failed without mutating config,
    // and valid command persists cleanly with lastProbes refreshed!
    const reloaded = await NodeConfiguration.read(config.path);
    const controller = new AbortController();
    const catalogState = await prepareWorkerCatalog(reloaded, controller.signal);
    const workers = installWorkerCatalog({
      health: {} as never,
      catalog: catalogState,
      configuration: reloaded,
      agents: [],
      runtime: { partitions: new Map(), isDormant: () => false } as never,
      relay: { ready: false, request: vi.fn() } as never,
      inspector: { invalidate: vi.fn() } as never,
      release: { kind: 'source', version: 'source' } as never,
      nodeRedaction: { registerValues: vi.fn() } as never,
      cli: () => undefined,
      updating: () => false,
      trackAdmission: (fn) => fn(),
      reportError: () => {},
    });

    const beforeOnlineYaml = await readFile(config.path, 'utf8');
    await expect(
      workers.applyNodeAcpWorkerUpsert('acp:good', {
        display_name: 'Broken Online',
        command: '/nonexistent/acp-binary-that-does-not-exist',
        args: [],
      }),
    ).rejects.toMatchObject({ error_code: 'acp_worker_probe_failed' });
    expect(await readFile(config.path, 'utf8')).toBe(beforeOnlineYaml);

    const onlineCreated = await workers.applyNodeAcpWorkerUpsert('acp:online-fresh', {
      display_name: 'Online Fresh',
      command: process.execPath,
      args: [FIXTURE],
      enable: true,
    });
    expect(onlineCreated.catalog_item).toMatchObject({
      runtime: 'acp:online-fresh',
      display_name: 'Online Fresh',
      available: true,
      ready_for_main: true,
    });
    controller.abort();
  });

  it('never uses shell: true in apps/node/src/worker-models.ts', async () => {
    const src = await readFile(resolve(fileURLToPath(new URL('../src/worker-models.ts', import.meta.url))), 'utf8');
    expect(src).not.toMatch(/\bshell\s*:\s*(?:true|isWindowsBatch)/);
  });
});

it('keeps CLI main selection separate from node grants when enabling Super', async () => {
  const root = await mkdtemp(join(tmpdir(), 'worker-grants-'));
  tempDirs.push(root);
  const config = await makeNodeConfig(root);
  const agent = { agent_id: 'expert', work_mode: 'global' as const, main_runtime: 'codex' as const,
    execution_mode: 'super' as const, worker_policy: null, workspace_root: root,
    skills: [], skills_selection_mode: 'explicit_denylist' as const };
  expect(config.runtime(agent)).toMatchObject({ workerRuntimes: [], mainRuntime: 'codex' });
  const catalog = [{ runtime: 'codex', ready_for_main: true }];
  await expect(config.resolve(agent as any, true, catalog as any)).rejects.toThrow(/compatible background engine/);
  await config.persistRuntimeSettings({worker_runtimes: ['dsh','claude']});
  expect(config.runtime(agent)).toMatchObject({ workerRuntimes: ['claude'], workerRuntime: 'claude' });
  await config.persistRuntimeSettings({worker_runtimes: ['claude','codex']});
  expect(config.runtime(agent).workerRuntime).toBe('codex');
});
