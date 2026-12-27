import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { acpWorkerConfigFingerprint, NodeConfiguration } from '../src/configuration.js';
import { installedPackageManager } from '../src/release.js';
import { probeAcpV1Models, probeAcpWorkerDraft, readWorkerModelsCache, WorkerModelCatalogManager } from '../src/worker-models.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {});
  }
});

describe('Unit 3: ACP catalog generation fencing, batch probe failure classification, and PATH casing', () => {
  it('fences stale in-flight ACP probes and stale observe() calls when config changes A -> B', async () => {
    const ownerRoot = await makeTempDir('nano-acp-fence-');
    const configPath = join(ownerRoot, 'config.yaml');
    await writeFile(
      configPath,
      [
        'node:',
        '  node_id: node-fence',
        '  user_id: user-1',
        '  node_name: Fence Node',
        'im_service:',
        '  url: http://127.0.0.1:8080',
        'llm:',
        '  default_model: none',
        '  providers: []',
        'agents: []',
      ].join('\n'),
      'utf8',
    );
    const config = await NodeConfiguration.read(configPath);
    await config.upsertAcpWorker('acp:demo', {
      display_name: 'Demo ACP',
      command: process.execPath,
      args: ['--version-a'],
      enable: true,
    });
    const launchA = (await config.resolveAcpWorkerLaunchConfigs()).find(item => item.id === 'acp:demo')!;
    const fpA = acpWorkerConfigFingerprint(launchA);

    let releaseA!: () => void;
    const gateA = new Promise<void>(resolve => { releaseA = resolve; });
    const probedArgs: string[][] = [];

    const manager = new WorkerModelCatalogManager(
      () => ownerRoot,
      () => config.value,
      async () => [{
        runtime: 'acp:demo',
        display_name: 'Demo ACP',
        available: true,
        resolved_path: process.execPath,
        source: 'configured',
      }],
      () => ({ ...process.env }),
      {
        resolveAcpLaunches: () => config.resolveAcpWorkerLaunchConfigs(),
        probeCustomAcp: async (launch) => {
          probedArgs.push([...launch.args]);
          if (launch.args.includes('--version-a')) {
            await gateA;
            return {
              outcome: 'ready',
              default_model: 'only-A',
              models: [{ id: 'only-A', is_default: true }],
            };
          }
          return {
            outcome: 'ready',
            default_model: 'only-B',
            models: [{ id: 'only-B', is_default: true }],
          };
        },
      },
    );

    // Start probe for A (hangs on gateA).
    const refreshA = manager.refresh(undefined, ['acp:demo']);
    await new Promise(resolve => setTimeout(resolve, 25));

    // Mutate config A -> B while A is still in-flight, then refresh B.
    await config.upsertAcpWorker('acp:demo', {
      display_name: 'Demo ACP',
      command: process.execPath,
      args: ['--version-b'],
      enable: true,
    });
    const launchB = (await config.resolveAcpWorkerLaunchConfigs()).find(item => item.id === 'acp:demo')!;
    const fpB = acpWorkerConfigFingerprint(launchB);
    expect(fpB).not.toBe(fpA);

    const catalogB = await manager.refresh(undefined, ['acp:demo']);
    expect(probedArgs).toEqual([['--version-a'], ['--version-b']]);
    expect(catalogB.find(item => item.runtime === 'acp:demo')?.models.map(m => m.id)).toEqual(['only-B']);

    // Release stale probe A; it must NOT overwrite B's cached models!
    releaseA();
    await refreshA;
    const afterStaleProbe = await manager.snapshot();
    expect(afterStaleProbe.find(item => item.runtime === 'acp:demo')?.models.map(m => m.id)).toEqual(['only-B']);

    // Late observe() from stale worker A (wrong or missing fingerprint) must be rejected.
    expect(await manager.observe('acp:demo', [{ id: 'only-A', is_default: true }], 'only-A', undefined, fpA)).toBe(false);
    expect(await manager.observe('acp:demo', [{ id: 'only-A', is_default: true }], 'only-A')).toBe(false);
    expect((await manager.snapshot()).find(item => item.runtime === 'acp:demo')?.models.map(m => m.id)).toEqual(['only-B']);

    // Matching observe() for B is accepted.
    expect(await manager.observe('acp:demo', [{ id: 'only-B-v2', is_default: true }], 'only-B-v2', undefined, fpB)).toBe(true);
    expect((await manager.snapshot()).find(item => item.runtime === 'acp:demo')?.models.map(m => m.id)).toEqual(['only-B-v2']);
  });

  it('does not let a slow refresh blocked in ensureAuthProbed clobber a newer config B probe or survive removeRuntime()', async () => {
    const ownerRoot = await makeTempDir('nano-acp-slow-auth-');
    const configPath = join(ownerRoot, 'config.yaml');
    await writeFile(
      configPath,
      [
        'node:',
        '  node_id: node-slow-auth',
        '  user_id: user-1',
        '  node_name: Slow Auth Node',
        'im_service:',
        '  url: http://127.0.0.1:8080',
        'llm:',
        '  default_model: none',
        '  providers: []',
        'agents: []',
      ].join('\n'),
      'utf8',
    );
    const config = await NodeConfiguration.read(configPath);
    await config.upsertAcpWorker('acp:demo', {
      display_name: 'Demo ACP',
      command: process.execPath,
      args: ['--slow-a'],
      enable: true,
    });

    let releaseSlowAuth!: () => void;
    const slowAuthGate = new Promise<void>(resolve => { releaseSlowAuth = resolve; });
    let authCalls = 0;
    let releaseProbeB!: () => void;
    const probeBGate = new Promise<void>(resolve => { releaseProbeB = resolve; });
    let probeBStarted!: () => void;
    const probeBStartedPromise = new Promise<void>(resolve => { probeBStarted = resolve; });
    const probedArgs: string[][] = [];

    const manager = new WorkerModelCatalogManager(
      () => ownerRoot,
      () => config.value,
      async () => [
        { runtime: 'codex', available: true, resolved_path: process.execPath, detail: 'ok' },
        { runtime: 'acp:demo', display_name: 'Demo ACP', available: true, resolved_path: process.execPath, source: 'configured' },
      ],
      () => ({ ...process.env }),
      {
        resolveAcpLaunches: () => config.resolveAcpWorkerLaunchConfigs(),
        probeAuth: async (runtime) => {
          authCalls += 1;
          if (runtime === 'codex' && authCalls === 1) {
            await slowAuthGate;
          }
          return { auth_status: 'authenticated', detail: 'ok', checked_at: new Date().toISOString() };
        },
        probeCli: async () => ({ default_model: 'codex-1', models: [{ id: 'codex-1', is_default: true }] }),
        probeCustomAcp: async (launch) => {
          probedArgs.push([...launch.args]);
          if (launch.args.includes('--fast-b')) {
            probeBStarted();
            await probeBGate;
            return { outcome: 'ready', default_model: 'model-B', models: [{ id: 'model-B', is_default: true }] };
          }
          return { outcome: 'ready', default_model: 'model-A', models: [{ id: 'model-A', is_default: true }] };
        },
      },
    );

    // 1. Start slow refreshA while config is at A; it blocks in probeAuth('codex').
    const refreshA = manager.refresh(undefined, undefined, { forceAuth: true });
    await new Promise(resolve => setTimeout(resolve, 25));

    // 2. Update config A -> B and start fast refreshB (reuses/avoids slow auth), which enters probeCustomAcp(B).
    await config.upsertAcpWorker('acp:demo', {
      display_name: 'Demo ACP',
      command: process.execPath,
      args: ['--fast-b'],
      enable: true,
    });
    const refreshB = manager.refresh(
      [{ runtime: 'acp:demo', display_name: 'Demo ACP', available: true, resolved_path: process.execPath, source: 'configured' }],
      ['acp:demo'],
      { forceAuth: false },
    );
    await probeBStartedPromise;

    // 3. Release slowAuthGate so refreshA exits ensureAuthProbed while probeB is still running.
    //    refreshA must reload config B (not spawn A) and share B's in-flight probe without clobbering B.
    releaseSlowAuth();
    await new Promise(resolve => setTimeout(resolve, 25));
    releaseProbeB();
    await Promise.all([refreshA, refreshB]);

    expect(probedArgs).toEqual([['--fast-b']]);
    const item = (await manager.snapshot()).find(entry => entry.runtime === 'acp:demo');
    expect(item?.models.map(m => m.id)).toEqual(['model-B']);
    expect(item?.model_probe_status).toBe('ready');

    // 4. Verify removeRuntime() invalidates an in-flight probe so it cannot resurrect deleted cache state.
    let releaseC!: () => void;
    const gateC = new Promise<void>(resolve => { releaseC = resolve; });
    await config.upsertAcpWorker('acp:ephemeral', {
      display_name: 'Ephemeral',
      command: process.execPath,
      args: ['--ephemeral'],
      enable: true,
    });
    const manager2 = new WorkerModelCatalogManager(
      () => ownerRoot,
      () => config.value,
      async () => [{ runtime: 'acp:ephemeral', display_name: 'Ephemeral', available: true, resolved_path: process.execPath, source: 'configured' }],
      () => ({ ...process.env }),
      {
        resolveAcpLaunches: () => config.resolveAcpWorkerLaunchConfigs(),
        probeCustomAcp: async () => {
          await gateC;
          return { outcome: 'ready', default_model: 'ghost', models: [{ id: 'ghost', is_default: true }] };
        },
      },
    );
    const pendingC = manager2.refresh(undefined, ['acp:ephemeral']);
    await new Promise(resolve => setTimeout(resolve, 25));
    await manager2.removeRuntime('acp:ephemeral');
    releaseC();
    await pendingC;
    const cache = await readWorkerModelsCache(ownerRoot);
    expect(cache.runtimes['acp:ephemeral']).toBeUndefined();
  });

  it('classifies synchronous probe spawn throws as handshake_failed instead of leaving ACP ready_for_main=true', async () => {
    const ownerRoot = await makeTempDir('nano-acp-throw-');
    const configPath = join(ownerRoot, 'config.yaml');
    await writeFile(
      configPath,
      [
        'node:',
        '  node_id: node-throw',
        '  user_id: user-1',
        '  node_name: Throw Node',
        'im_service:',
        '  url: http://127.0.0.1:8080',
        'llm:',
        '  default_model: none',
        '  providers: []',
        'agents: []',
      ].join('\n'),
      'utf8',
    );
    const config = await NodeConfiguration.read(configPath);
    await config.upsertAcpWorker('acp:bad', {
      display_name: 'Bad ACP',
      command: 'demo.cmd',
      args: ['--json={"a":1}'],
      enable: true,
    });

    const manager = new WorkerModelCatalogManager(
      () => ownerRoot,
      () => config.value,
      async () => [{
        runtime: 'acp:bad',
        display_name: 'Bad ACP',
        available: true,
        resolved_path: 'C:\\Tools\\demo.cmd',
        source: 'configured',
      }],
      () => ({ ...process.env }),
      {
        resolveAcpLaunches: () => config.resolveAcpWorkerLaunchConfigs(),
        probeCustomAcp: async () => {
          throw new Error('Invalid Windows batch worker argument');
        },
      },
    );

    const catalog = await manager.refresh(undefined, ['acp:bad']);
    const item = catalog.find(entry => entry.runtime === 'acp:bad');
    expect(item?.model_probe_status).toBe('unavailable');
    expect(item?.ready_for_main).toBe(false);
    expect(item?.detail).toContain('Invalid Windows batch worker argument');
    const cache = await readWorkerModelsCache(ownerRoot);
    expect(cache.runtimes['acp:bad']?.probe_outcome).toBe('handshake_failed');

    // probeAcpWorkerDraft must also convert synchronous/rejected spawn throws into handshake_failed.
    const draft = await probeAcpWorkerDraft({
      input: { command: process.execPath, args: ['--json={"a":1}'] },
      baseEnv: process.env,
      probeCustomAcp: async () => {
        throw new Error('Invalid Windows batch worker argument');
      },
    });
    expect(draft.outcome).toBe('handshake_failed');
    expect(draft.available).toBe(false);
    expect(draft.detail).toContain('Invalid Windows batch worker argument');

    // Direct probeAcpV1Models should never reject on missing executables either.
    const direct = await probeAcpV1Models('/nonexistent/binary/path', [], process.env, 1_000);
    expect(['not_found', 'handshake_failed', 'timeout']).toContain(direct.outcome);
  });

  it('uses case-matched PATH key in installedPackageManager()', () => {
    const pm = installedPackageManager({
      kind: 'managed',
      version: '1.0.0',
      sha256: 'a'.repeat(64),
      platform: 'desktop-win32-x64',
      updater_protocol: 1,
      data_epoch: 1,
    });
    expect(pm).toBeDefined();
    const pathKeys = Object.keys(pm!.env).filter(k => k.toUpperCase() === 'PATH');
    expect(pathKeys).toHaveLength(1);
  });
});
