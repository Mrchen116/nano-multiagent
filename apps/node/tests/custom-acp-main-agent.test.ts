import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dump } from 'js-yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { NodeConfiguration, type NodeConfigurationFile } from '../src/configuration.js';
import { buildWorkerRuntimeCatalog, WorkerModelCatalogManager } from '../src/worker-models.js';
import { probeDesktopWorkers } from '../src/local-admin.js';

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
    node: { node_id: 'node-acp-main-test', node_name: 'ACP Main Node', user_id: 'owner-1' },
    im_service: { url: 'http://127.0.0.1:8011', token: 'node-token' },
    agents: [],
    gateway: {
      worker_runtimes: ['dsh'],
      worker_runtime: 'dsh',
      environment: { NANO_OWNER_CONFIG_ROOT: ownerRoot },
    },
    llm: {
      default_model: '',
      providers: [],
    },
    ...extra,
  };
  await writeFile(configPath, dump(file, { noRefs: true }), 'utf8');
  return NodeConfiguration.read(configPath);
}

describe('Node custom ACP v1 main-agent readiness, validation, and delete protection', () => {
  it('projects ready_for_main and unready_reason for custom ACP probe outcomes', async () => {
    const ownerRoot = await mkdtemp(join(tmpdir(), 'nano-node-acp-main-ready-'));
    tempDirs.push(ownerRoot);
    const config = await makeNodeConfig(ownerRoot);

    await config.upsertAcpWorker('acp:ready-one', {
      display_name: 'Ready ACP',
      command: process.execPath,
      args: [FIXTURE],
    });
    await config.upsertAcpWorker('acp:no-models', {
      display_name: 'No Models ACP',
      command: process.execPath,
      args: [FIXTURE, '--no-models'],
    });
    await config.upsertAcpWorker('acp:auth-err', {
      display_name: 'Auth Err ACP',
      command: process.execPath,
      args: [FIXTURE, '--auth-error'],
    });
    await config.upsertAcpWorker('acp:bad-cmd', {
      display_name: 'Missing Cmd ACP',
      command: '/nonexistent/acp-binary-99999',
      args: [],
    });

    const mgr = new WorkerModelCatalogManager(
      () => config.ownerRoot,
      () => config.value,
      () => probeDesktopWorkers(undefined, config.configuredAcpWorkers()),
      () => ({ ...process.env }),
      { resolveAcpLaunches: () => config.resolveAcpWorkerLaunchConfigs() },
    );

    const catalog = await mgr.refresh(undefined, ['acp:ready-one', 'acp:no-models', 'acp:auth-err', 'acp:bad-cmd']);
    const readyOne = catalog.find(item => item.runtime === 'acp:ready-one')!;
    const noModels = catalog.find(item => item.runtime === 'acp:no-models')!;
    const authErr = catalog.find(item => item.runtime === 'acp:auth-err')!;
    const badCmd = catalog.find(item => item.runtime === 'acp:bad-cmd')!;

    expect(readyOne.ready_for_main).toBe(true);
    expect(readyOne.auth_status).toBe('authenticated');
    expect(readyOne.unready_reason).toBeNull();
    expect(readyOne.models.map(m => m.id)).toContain('fake-acp-pro');

    expect(noModels.ready_for_main).toBe(true);
    expect(noModels.auth_status).toBe('authenticated');
    expect(noModels.unready_reason).toBeNull();
    expect(noModels.model_probe_status).toBe('unavailable');

    expect(authErr.ready_for_main).toBe(false);
    expect(authErr.auth_status).toBe('unauthenticated');
    expect(authErr.unready_reason).toBe('not_logged_in');

    expect(badCmd.ready_for_main).toBe(false);
    expect(badCmd.unready_reason).toBe('not_installed');

    // Handshake failure outcome maps cleanly to acp_handshake_failed.
    const withHandshakeFail = buildWorkerRuntimeCatalog(
      config.value,
      [{ runtime: 'acp:ready-one', enabled: true, available: true, resolved_path: process.execPath, detail: 'found' }],
      {
        version: 1,
        runtimes: {
          'acp:ready-one': {
            resolved_path: process.execPath,
            default_model: null,
            models: [],
            checked_at: new Date().toISOString(),
            probe_outcome: 'handshake_failed',
            probe_detail: 'broken handshake',
          },
        },
      },
      new Set(),
      new Set(['acp:ready-one']),
    );
    const failedEntry = withHandshakeFail.find(item => item.runtime === 'acp:ready-one')!;
    expect(failedEntry.ready_for_main).toBe(false);
    expect(failedEntry.unready_reason).toBe('acp_handshake_failed');
  });

  it('blocks deleting a custom ACP engine while referenced as main_runtime and allows deletion after switching away', async () => {
    const ownerRoot = await mkdtemp(join(tmpdir(), 'nano-node-acp-main-del-'));
    tempDirs.push(ownerRoot);
    const ws = join(ownerRoot, 'workspaces', 'acp-pa');
    const config = await makeNodeConfig(ownerRoot, {
      agents: [
        {
          agent_id: 'acp-pa',
          display_name: 'ACP Assistant',
          workspace_root: ws,
          work_mode: 'global',
          main_runtime: 'acp:demo-main',
          skills: [],
          skills_selection_mode: 'explicit_denylist',
        },
      ],
    });
    await config.upsertAcpWorker('acp:demo-main', {
      display_name: 'Demo Main ACP',
      command: process.execPath,
      args: [FIXTURE],
    });

    // Runtime projection attaches mainRuntimeDisplayName.
    const projected = config.runtime(config.value.agents[0]!);
    expect(projected.mainRuntime).toBe('acp:demo-main');
    expect(projected.mainRuntimeDisplayName).toBe('Demo Main ACP');

    await expect(config.deleteAcpWorker('acp:demo-main')).rejects.toMatchObject({
      error_code: 'acp_worker_in_use_by_main_agent',
    });

    // A configured engine with no readiness snapshot is also unavailable.
    for (const main_runtime of ['acp:not-configured', 'acp:demo-main', 'codex'] as const) {
      await expect(
        config.resolve(
          {
            agent_id: 'other',
            display_name: 'Other',
            main_runtime,
            work_mode: 'global',
            collaboration_scope: 'team',
            default_model: null,
            model_fallbacks: [],
            reasoning_effort: null,
            approval_mode: null,
            worker_policy: null,
            skills: [],
            skills_selection_mode: 'explicit_denylist',
            tool_allowlist: [],
            workspace_root: join(ownerRoot, 'workspaces', 'other'),
            heartbeat_json: null,
            features: {},
          },
          true,
        ),
      ).rejects.toMatchObject({ error_code: 'cli_runtime_unready' });
    }
    // Once the agent switches away from acp:demo-main, deletion succeeds cleanly.
    config.value.agents[0]!.main_runtime = 'codex';
    const deleted = await config.deleteAcpWorker('acp:demo-main');
    expect(deleted.runtimeId).toBe('acp:demo-main');
  });
});
