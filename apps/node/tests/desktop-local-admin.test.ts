import { writeCliFixture } from '../../../tests/cli-fixture.js';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it, vi } from 'vitest';
import { once } from 'node:events';
import * as platform from '../src/windows-platform.js';
import {
  LocalAdminHttpError,
  controlLocalNodeLifecycle,
  inspectLocalNode,
  probeDesktopWorkers,
  resolveLocalWorkspaceTarget,
  updateLocalNodeConfig,
} from '../src/local-admin.js';
import { LocalNodeBridge } from '../src/local-bridge.js';
import { gatewayLabel, gatewayPlist, processBirth } from '../src/lifecycle.js';

// The Windows candidate supplies a loopback SMB path in addition to its local drive.
const workspaceParents = [tmpdir(), ...(process.env.CREWDEN_TEST_UNC_PARENT ? [process.env.CREWDEN_TEST_UNC_PARENT] : [])];
it.each(workspaceParents)('resolves workspace file URLs against real files under %s', async parent => {
  const root = await mkdtemp(join(parent, 'crewden-file-url-'));
  try {
    const workspace = join(root, 'work');
    const configPath = join(root, 'config.yaml');
    await mkdir(workspace);
    await writeFile(configPath, JSON.stringify({
      node: { node_id: 'local', user_id: 'owner' },
      agents: [{ agent_id: 'agent', workspace_root: workspace, skills_selection_mode: 'explicit_denylist' }],
    }));
    const file = join(workspace, 'total #1 %20.pdf');
    await writeFile(file, 'report');
    const open = (targetPath: string) => resolveLocalWorkspaceTarget({
      origin: 'https://im.example', ownerId: 'owner', agentId: 'agent', mode: 'open', targetPath, configPath,
    });
    const url = pathToFileURL(file);
    await expect(open(url.href)).resolves.toMatchObject({ resolved_path: await realpath(file) });
    await expect(open(pathToFileURL(configPath).href)).rejects.toMatchObject({ status: 403, errorCode: 'outside_workspace' });

    // A different authority must never select the same pathname on the current host.
    url.hostname = 'other-server.invalid';
    await expect(open(url.href)).rejects.toMatchObject({ status: process.platform === 'win32' ? 403 : 400 });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('withholds invalid local configuration and its credentials during inspection', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'desktop-inspect-privacy-'));
  try {
    const configPath = join(dir, 'config.yaml');
    const marker = 'SYNTHETIC_INSPECT_SECRET';
    await writeFile(configPath, `im_service:\n  token: ${marker}\n  broken: [\n`);
    const error = await inspectLocalNode({origin: 'https://im.example', ownerId: 'other-user', configPath}).catch(e => e);
    expect(error).toMatchObject({status: 500, errorCode: 'local_inspect_failed'});
    expect(String(error)).not.toContain(marker);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

it('inspects a fresh Desktop connection without loading Gateway configuration or runtime modules', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'desktop-unbound-imports-'));
  try {
    const guard = join(dir, 'observe.mjs');
    await writeFile(guard, `import {registerHooks} from 'node:module';
registerHooks({load(url, context, next) {
  if (url.includes('/apps/node/lib/configuration.js') || url.includes('/packages/dsh-integration/lib/')) {
    console.error('unneeded: ' + url);
  }
  return next(url, context);
}});`);
    const {stdout, stderr} = await promisify(execFile)(process.execPath, [
      '--import', pathToFileURL(guard).href, 'apps/node/lib/cli.js', 'local-admin', 'inspect',
      '--origin', 'http://192.168.1.20', '--owner-id', 'owner',
    ], {env: {...process.env, NANO_INSTALL_ROOT: dir}});
    expect(JSON.parse(stdout)).toMatchObject({ok: true, status: 200, data: {ownership: 'unbound'}});
    expect(stderr).not.toContain('unneeded:');
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

// Windows crosses the native process boundary repeatedly for birth, task and ownership checks.
it('enforces owner_id isolation, probes workers with candidate PATH, validates empty-node approval models, toggles autostart in isolation, and blocks workspace escapes & executables', { timeout: process.platform === 'win32' ? 30_000 : 15_000 }, async () => {
  // The gateway names its LaunchAgent using the canonical config path (macOS /var is a symlink).
  const root = await realpath(await mkdtemp(join(tmpdir(), 'nano-desktop-admin-')));
  const installRoot = join(root, 'nano-home');
  const autostartDir = join(root, 'autostart');
  const customBin = join(root, 'custom-bin');
  const workspace = join(root, 'workspaces', 'e1');
  const outside = join(root, 'outside-secret.txt');
  const prevInstall = process.env.NANO_INSTALL_ROOT;
  const prevAutostart = process.env.NANO_TEST_AUTOSTART_DIR;
  process.env.NANO_INSTALL_ROOT = installRoot;
  process.env.NANO_TEST_AUTOSTART_DIR = autostartDir;

  try {
    await mkdir(customBin, { recursive: true });
    await mkdir(join(workspace, 'reports'), { recursive: true });
    await mkdir(join(workspace, 'scripts'), { recursive: true });
    const claude = writeCliFixture(join(customBin, 'claude'), 'console.log("ok")');
    await writeFile(join(workspace, 'reports', 'perf.md'), '# Report\n');
    await writeFile(join(workspace, 'scripts', 'run.sh'), '#!/bin/sh\necho hi\n');
    await writeFile(outside, 'secret');
    await symlink(outside, join(workspace, 'reports', 'escape-link.txt'));

    const configPath = join(installRoot, 'connections', 'test', 'config.yaml');
    await mkdir(join(installRoot, 'connections', 'test'), { recursive: true });
    await writeFile(
      join(installRoot, 'connections', 'test', 'gateway.log'),
      '[10:00:00] INFO gateway ready\n[10:01:00] WARN proxy retry\n',
    );
    await writeFile(
      configPath,
      JSON.stringify({
        node: { node_id: 'node-air', node_name: 'Air-Studio', user_id: 'owner-alice', workspace_base: join(root, 'workspaces') },
        im_service: { url: 'https://im.example.com', token: 'secret-runtime-token' },
        agents: [{ agent_id: 'e1', workspace_root: workspace, work_mode: 'global', default_model: 'gpt-6', skills_selection_mode: 'explicit_denylist' }],
        gateway: {
          autostart: true,
          worker_runtime: 'dsh',
          environment: {
            NANO_OWNER_CONFIG_ROOT: installRoot,
            SEARXNG_URL: 'http://127.0.0.1:8888',
            PATH: customBin,
          },
        },
        llm: {
          default_model: 'gpt-6',
          providers: [{ name: 'openai', base_url: 'https://api.example.com', models: [{ name: 'gpt-6' }] }],
        },
      }),
    );

    // 1. Foreign owner receives ONLY ownership + node_name (no env, no logs, no workspaces) and gets 403 on mutations.
    const foreignInspect = await inspectLocalNode({ origin: 'https://im.example.com', ownerId: 'owner-bob', configPath });
    expect(foreignInspect).toEqual({ ownership: 'foreign_owner', node_name: 'Air-Studio' });
    await expect(
      controlLocalNodeLifecycle({ origin: 'https://im.example.com', ownerId: 'owner-bob', action: 'stop', configPath }),
    ).rejects.toMatchObject({ status: 403, errorCode: 'foreign_owner' });
    await expect(
      resolveLocalWorkspaceTarget({
        origin: 'https://im.example.com',
        ownerId: 'owner-bob',
        agentId: 'e1',
        targetPath: 'reports/perf.md',
        mode: 'open',
        configPath,
      }),
    ).rejects.toMatchObject({ status: 403, errorCode: 'foreign_owner' });

    // 2. Owner sees takeover_available (since .desktop-active.json not written yet), filtered logs, and customBin `claude`.
    const ownerInspect = await inspectLocalNode({
      origin: 'https://im.example.com',
      ownerId: 'owner-alice',
      configPath,
      logQuery: 'warn',
    });
    expect(ownerInspect.ownership).toBe('takeover_available');
    expect(ownerInspect.logs).toEqual(['[10:01:00] WARN proxy retry']);
    expect(ownerInspect.workers?.find(w => w.runtime === 'claude')?.available).toBe(true);
    expect(ownerInspect.environment).toEqual([
      { key: 'SEARXNG_URL', value: 'http://127.0.0.1:8888' },
      { key: 'PATH', value: customBin },
    ]);

    const supervision = await inspectLocalNode({ origin: 'https://im.example.com', ownerId: 'owner-alice', configPath, supervisionOnly: true });
    expect(supervision).toEqual({ ownership: 'takeover_available', node_name: 'Air-Studio', version: 'source', autostart: true, scheduled_at_login: false });

    const probed = await probeDesktopWorkers(customBin);
    expect(probed.find(w => w.runtime === 'claude')?.resolved_path).toBe(claude);

    // 3. Rejects socks:// proxy and unregistered tool_approval_model even when agents=[].
    const emptyConfigPath = join(installRoot, 'connections', 'empty', 'config.yaml');
    await mkdir(join(installRoot, 'connections', 'empty'), { recursive: true });
    await writeFile(
      emptyConfigPath,
      JSON.stringify({
        node: { node_id: 'node-empty', user_id: 'owner-alice' },
        im_service: { url: 'https://im2.example.com', token: 'tok' },
        agents: [],
        llm: { default_model: '', providers: [] },
      }),
    );
    await expect(
      updateLocalNodeConfig({
        origin: 'https://im2.example.com',
        ownerId: 'owner-alice',
        configPath: emptyConfigPath,
        update: {
          worker_runtime: 'dsh',
          proxy: { enabled: false, url: '', no_proxy: '' },
          tool_approval_model: 'missing-model',
          environment: [],
        },
      }),
    ).rejects.toThrow(LocalAdminHttpError);

    await expect(
      updateLocalNodeConfig({
        origin: 'https://im.example.com',
        ownerId: 'owner-alice',
        configPath,
        update: {
          worker_runtime: 'codex',
          proxy: { enabled: true, url: 'socks5://127.0.0.1:1080', no_proxy: '' },
          tool_approval_model: null,
          environment: [],
        },
      }),
    ).rejects.toMatchObject({ status: 422, errorCode: 'invalid_proxy_scheme' });

    // 4. Accepts `antigravity` worker_runtime, blocks restart when active_tasks > 0 unless confirm_restart: true,
    //    and allows `stop` even when config has an unregistered tool_approval_model!
    const agy = writeCliFixture(join(customBin, 'agy'), 'console.log("ok")');
    const probedWithAgy = await probeDesktopWorkers(customBin);
    expect(probedWithAgy.find(w => w.runtime === 'antigravity')).toMatchObject({available: true, resolved_path: agy});

    const activeBridge = new LocalNodeBridge({
      configPath,
      nodeId: 'node-air',
      ownerId: () => 'owner-alice',
      nodeEpoch: () => 1,
      ready: () => true,
      connected: () => true,
      bindings: () => [],
      activeTasks: () => 2,
      runtime: { request: async () => ({}) },
    });
    const stateFile = join(installRoot, 'connections', 'test', '.gateway-state.json');
    const birth = await processBirth(process.pid);
    await writeFile(
      stateFile,
      JSON.stringify({ pid: process.pid, config_path: configPath, process_start: birth, ready: true }),
    );
    await activeBridge.start();
    try {
      await expect(
        updateLocalNodeConfig({
          origin: 'https://im.example.com',
          ownerId: 'owner-alice',
          configPath,
          update: {
            worker_runtime: 'antigravity',
            proxy: { enabled: true, url: 'http://127.0.0.1:7890', no_proxy: 'localhost,127.0.0.1' },
            tool_approval_model: 'gpt-6',
            environment: [{ key: 'PATH', value: customBin }],
          },
        }),
      ).rejects.toMatchObject({ status: 409, errorCode: 'active_tasks_running' });
    } finally {
      await activeBridge.close();
      await rm(stateFile, { force: true });
    }

    await updateLocalNodeConfig({
      origin: 'https://im.example.com',
      ownerId: 'owner-alice',
      configPath,
      update: {
        worker_runtime: 'antigravity',
        proxy: { enabled: true, url: 'http://127.0.0.1:7890', no_proxy: 'localhost,127.0.0.1' },
        tool_approval_model: 'gpt-6',
        environment: [{ key: 'PATH', value: customBin }],
      },
    });
    const afterUpdate = await inspectLocalNode({ origin: 'https://im.example.com', ownerId: 'owner-alice', configPath });
    expect(afterUpdate.worker_runtime).toBe('antigravity');
    expect(afterUpdate.proxy).toEqual({ enabled: true, url: 'http://127.0.0.1:7890', no_proxy: 'localhost,127.0.0.1' });
    expect(afterUpdate.tool_approval_model).toBe('gpt-6');

    await writeFile(
      emptyConfigPath,
      JSON.stringify({
        node: { node_id: 'node-empty', user_id: 'owner-alice' },
        im_service: { url: 'https://im2.example.com', token: 'tok' },
        agents: [],
        llm: { default_model: '', tool_approval_model: 'deleted-model', providers: [] },
      }),
    );
    const stoppedInvalid = await controlLocalNodeLifecycle({
      origin: 'https://im2.example.com',
      ownerId: 'owner-alice',
      action: 'stop',
      configPath: emptyConfigPath,
    });
    expect(stoppedInvalid.ok).toBe(true);

    // 5. Autostart toggle writes only inside NANO_TEST_AUTOSTART_DIR without touching ~/Library/LaunchAgents.
    const registration = process.platform === 'win32'
      ? join(autostartDir, gatewayLabel(configPath) + '.win-autostart')
      : gatewayPlist(configPath);
    expect(registration.startsWith(autostartDir)).toBe(true);
    await controlLocalNodeLifecycle({ origin: 'https://im.example.com', ownerId: 'owner-alice', action: 'autostart-on', configPath });
    expect(await readFile(registration, 'utf8')).toContain(process.platform === 'win32' ? 'enabled' : configPath);
    await controlLocalNodeLifecycle({ origin: 'https://im.example.com', ownerId: 'owner-alice', action: 'autostart-off', configPath });
    await expect(readFile(registration, 'utf8')).rejects.toThrow();

    // A failed native registration must restore the last saved preference.
    const brokenRegistration = registration;
    await mkdir(brokenRegistration, { recursive: true });
    await expect(controlLocalNodeLifecycle({
      origin: 'https://im.example.com', ownerId: 'owner-alice', action: 'autostart-on', configPath,
    })).rejects.toThrow();
    expect((await inspectLocalNode({
      origin: 'https://im.example.com', ownerId: 'owner-alice', configPath, supervisionOnly: true,
    })).autostart).toBe(false);

    // 6. Workspace open allows regular files, blocks symlink escape, and blocks direct open on .sh while allowing reveal.
    const openedDoc = await resolveLocalWorkspaceTarget({
      origin: 'https://im.example.com',
      ownerId: 'owner-alice',
      agentId: 'e1',
      targetPath: 'reports/perf.md',
      mode: 'open',
      configPath,
    });
    expect(openedDoc.is_directory).toBe(false);

    await expect(
      resolveLocalWorkspaceTarget({
        origin: 'https://im.example.com',
        ownerId: 'owner-alice',
        agentId: 'e1',
        targetPath: pathToFileURL(join(workspace, 'reports', 'escape-link.txt')).href,
        mode: 'open',
        configPath,
      }),
    ).rejects.toMatchObject({ status: 403, errorCode: 'outside_workspace' });

    await expect(
      resolveLocalWorkspaceTarget({
        origin: 'https://im.example.com',
        ownerId: 'owner-alice',
        agentId: 'e1',
        targetPath: 'scripts/run.sh',
        mode: 'open',
        configPath,
      }),
    ).rejects.toMatchObject({ status: 403, errorCode: 'executable_open_blocked' });

    const revealedScript = await resolveLocalWorkspaceTarget({
      origin: 'https://im.example.com',
      ownerId: 'owner-alice',
      agentId: 'e1',
      targetPath: 'scripts/run.sh',
      mode: 'reveal',
      configPath,
    });
    expect(revealedScript.resolved_path).toContain('run.sh');

    const readScript = await resolveLocalWorkspaceTarget({
      origin: 'https://im.example.com',
      ownerId: 'owner-alice',
      agentId: 'e1',
      targetPath: 'scripts/run.sh',
      mode: 'read',
      configPath,
    });
    expect(readScript.resolved_path).toContain('run.sh');
    expect(readScript.is_directory).toBe(false);
    expect(readScript.workspace_root).toBeTruthy();

    await expect(
      resolveLocalWorkspaceTarget({
        origin: 'https://im.example.com',
        ownerId: 'owner-alice',
        agentId: 'e1',
        targetPath: pathToFileURL(join(workspace, 'reports', 'escape-link.txt')).href,
        mode: 'read',
        configPath,
      }),
    ).rejects.toMatchObject({ status: 403, errorCode: 'outside_workspace' });
  } finally {
    if (prevInstall === undefined) delete process.env.NANO_INSTALL_ROOT;
    else process.env.NANO_INSTALL_ROOT = prevInstall;
    if (prevAutostart === undefined) delete process.env.NANO_TEST_AUTOSTART_DIR;
    else process.env.NANO_TEST_AUTOSTART_DIR = prevAutostart;
    await rm(root, { recursive: true, force: true });
  }
});

it('reads managed version from .desktop-active.json when local node is stopped', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nano-desktop-stopped-ver-'));
  try {
    const connDir = join(root, 'connections', 'stopped');
    const configPath = join(connDir, 'config.yaml');
    await mkdir(connDir, { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({
        node: { node_id: 'node-stopped', node_name: 'MacBook-Pro', user_id: 'owner-alice' },
        im_service: { url: 'https://im.example.com', token: 'tok' },
        agents: [],
        llm: { default_model: '', providers: [] },
      }),
    );
    await writeFile(
      join(connDir, '.desktop-active.json'),
      JSON.stringify({ managed_by: 'crewden-desktop', version: '1.4.0', sha256: 'a'.repeat(64) }),
    );
    const inspected = await inspectLocalNode({ origin: 'https://im.example.com', ownerId: 'owner-alice', configPath });
    expect(inspected.ownership).toBe('managed_stopped');
    expect(inspected.version).toBe('1.4.0');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('projects the committed Desktop LAN origin into the fixed node directory even while stopped', async () => {
  const dir = await mkdtemp(join(tmpdir(),'desktop-lan-'));
  try {
    const path = join(dir,'config.yaml');
    const id = crypto.randomUUID();
    const value = {
      node:{node_id:'original',user_id:'owner',workspace_base:join(dir,'workspaces')},
      gateway:{autostart:false}, agents:[],
      im_service:{url:'http://192.168.1.5',token:'synthetic-token',lan_im_id:id},
    };
    await writeFile(path, JSON.stringify(value));
    const {stdout} = await promisify(execFile)(process.execPath, [
      'apps/node/lib/cli.js','local-admin','inspect','supervision','--origin','http://192.168.1.6',
      '--owner-id','owner','--config',path,
    ], {env:{...process.env,NANO_INSTALL_ROOT:dir,CREWDEN_DESKTOP_MANAGED:'1',CREWDEN_LAN_IM_ID:id}});
    expect(JSON.parse(stdout).ok).toBe(true);
    const {load} = await import('js-yaml');
    const committed = {...value, im_service:{...value.im_service,url:'http://192.168.1.6'}};
    expect(load(await readFile(path,'utf8'))).toEqual(committed);
    // A read queued before the move must never project the previous origin.
    await promisify(execFile)(process.execPath, [
      'apps/node/lib/cli.js','local-admin','inspect','--origin',value.im_service.url,
      '--owner-id','other','--config',path,
    ], {env:{...process.env,NANO_INSTALL_ROOT:dir,CREWDEN_DESKTOP_MANAGED:'1',CREWDEN_LAN_IM_ID:id}});
    expect(load(await readFile(path,'utf8'))).toEqual(committed);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

it('backfills lan_im_id onto a legacy standalone LAN node config on supervision and rejects conflicting ids', async () => {
  const dir = await mkdtemp(join(tmpdir(),'desktop-lan-legacy-'));
  try {
    const path = join(dir,'config.yaml');
    const id = crypto.randomUUID();
    const otherId = crypto.randomUUID();
    const legacy = {
      node:{node_id:'legacy-node',user_id:'owner',workspace_base:join(dir,'workspaces')},
      gateway:{autostart:false}, agents:[],
      im_service:{url:'http://192.168.1.5:8011',token:'synthetic-token'},
    };
    await writeFile(path, JSON.stringify(legacy));
    const {stdout} = await promisify(execFile)(process.execPath, [
      'apps/node/lib/cli.js','local-admin','inspect','supervision','--origin','http://192.168.1.25:8011',
      '--owner-id','owner','--config',path,
    ], {env:{...process.env,NANO_INSTALL_ROOT:dir,CREWDEN_DESKTOP_MANAGED:'1',CREWDEN_LAN_IM_ID:id}});
    expect(JSON.parse(stdout).ok).toBe(true);
    const {load} = await import('js-yaml');
    const projected = {...legacy, im_service:{...legacy.im_service,url:'http://192.168.1.25:8011',lan_im_id:id}};
    expect(load(await readFile(path,'utf8'))).toEqual(projected);

    // Once locked to `id`, a conflicting `CREWDEN_LAN_IM_ID` must fail closed.
    const conflict = await promisify(execFile)(process.execPath, [
      'apps/node/lib/cli.js','local-admin','inspect','supervision','--origin','http://192.168.1.99:8011',
      '--owner-id','owner','--config',path,
    ], {env:{...process.env,NANO_INSTALL_ROOT:dir,CREWDEN_DESKTOP_MANAGED:'1',CREWDEN_LAN_IM_ID:otherId}}).catch((err) => err);
    expect(conflict.code).toBe(2);
    expect(load(await readFile(path,'utf8'))).toEqual(projected);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

it('manages authenticated proxy credentials without plaintext echo, hot-applies unrelated edits, validates conflicts, and redacts logs before filtering', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'nano-auth-proxy-admin-')));
  const configDir = join(root, 'connections', 'corp');
  const configPath = join(configDir, 'config.yaml');
  const logPath = join(configDir, 'gateway.log');
  await mkdir(configDir, { recursive: true });
  await writeFile(
    configPath,
    JSON.stringify({
      node: { node_id: 'corp-node', node_name: 'Corp-Mac', user_id: 'owner-alice' },
      im_service: { url: 'https://im.example.com', token: 'runtime-tok' },
      agents: [],
      gateway: {
        autostart: false,
        worker_runtime: 'dsh',
        worker_runtimes: ['dsh'],
        environment: { NANO_OWNER_CONFIG_ROOT: root },
      },
      llm: {
        default_model: 'gpt-6',
        providers: [{ name: 'openai', base_url: 'https://api.example.com', models: [{ name: 'gpt-6' }] }],
      },
    }),
  );
  await writeFile(
    logPath,
    [
      '[10:00:00] INFO starting proxy http://w00123:SuperSecret@99@proxyhk.huawei.com:8080',
      '[10:00:01] WARN token proxy http://:TokOnlySecret@proxyhk.huawei.com:8080 failed',
      '[10:00:02] DEBUG Proxy-Authorization: Basic dzAwMTIzOlN1cGVyU2VjcmV0QDk5',
      '[10:00:03] INFO request GET http://proxyhk.huawei.com:8080/health?email=ops@corp.com ok',
    ].join('\n') + '\n',
  );

  try {
    // 1. Log redaction happens BEFORE query filtering (prevents password oracle via log_query).
    const allLogs = await inspectLocalNode({ origin: 'https://im.example.com', ownerId: 'owner-alice', configPath });
    expect(allLogs.logs).toEqual([
      '[10:00:00] INFO starting proxy http://w00123:[redacted]@proxyhk.huawei.com:8080',
      '[10:00:01] WARN token proxy http://:[redacted]@proxyhk.huawei.com:8080 failed',
      '[10:00:02] DEBUG Proxy-Authorization: [redacted-auth]',
      '[10:00:03] INFO request GET http://proxyhk.huawei.com:8080/health?email=ops@corp.com ok',
    ]);
    expect(JSON.stringify(allLogs.logs)).not.toContain('SuperSecret');
    expect(JSON.stringify(allLogs.logs)).not.toContain('TokOnlySecret');
    expect(JSON.stringify(allLogs.logs)).not.toContain('dzAwMTIz');

    const oracleQuery = await inspectLocalNode({
      origin: 'https://im.example.com',
      ownerId: 'owner-alice',
      configPath,
      logQuery: 'SuperSecret',
    });
    expect(oracleQuery.logs).toEqual([]);
    const basicOracle = await inspectLocalNode({
      origin: 'https://im.example.com',
      ownerId: 'owner-alice',
      configPath,
      logQuery: 'dzAwMTIz',
    });
    expect(basicOracle.logs).toEqual([]);

    // 2. Save authenticated proxy with special characters; inspect returns clean URL + username + has_password without plaintext password.
    await updateLocalNodeConfig({
      origin: 'https://im.example.com',
      ownerId: 'owner-alice',
      configPath,
      update: {
        worker_runtimes: ['dsh'],
        proxy: {
          enabled: true,
          url: 'http://proxyhk.huawei.com:8080',
          no_proxy: 'localhost,127.0.0.1',
          username: 'w00123',
          password: 'P@ss:123#%20\\ ',
        },
        tool_approval_model: null,
        environment: [],
      },
    });
    const inspected = await inspectLocalNode({ origin: 'https://im.example.com', ownerId: 'owner-alice', configPath });
    expect(inspected.proxy).toEqual({
      enabled: true,
      url: 'http://proxyhk.huawei.com:8080',
      no_proxy: 'localhost,127.0.0.1',
      username: 'w00123',
      has_password: true,
    });
    expect(JSON.stringify(inspected)).not.toContain('P@ss:123');
    const persistedYaml = await readFile(configPath, 'utf8');
    expect(persistedYaml).toContain('http://w00123:P%40ss%3A123%23%2520%5C%20@proxyhk.huawei.com:8080');

    // 3. Unrelated edit while running (updating tool_approval_model with blank password) stays on hot-apply path without restart and preserves password.
    let bridgeUpdated: { worker_runtimes?: string[]; tool_approval_model?: string | null } | undefined;
    const bridge = new LocalNodeBridge({
      configPath,
      nodeId: 'corp-node',
      ownerId: () => 'owner-alice',
      nodeEpoch: () => 1,
      ready: () => true,
      connected: () => true,
      bindings: () => [],
      activeTasks: () => 1,
      runtime: { request: async () => ({}) },
      updateRuntimeSettings: async input => {
        bridgeUpdated = input;
        return { worker_runtimes: [], tool_approval_model: input.tool_approval_model ?? null };
      },
    });
    const stateFile = join(configDir, '.gateway-state.json');
    await writeFile(
      stateFile,
      JSON.stringify({ pid: process.pid, config_path: configPath, process_start: await processBirth(process.pid), ready: true }),
    );
    await bridge.start();
    try {
      const hotResult = await updateLocalNodeConfig({
        origin: 'https://im.example.com',
        ownerId: 'owner-alice',
        configPath,
        update: {
          worker_runtimes: ['dsh'],
          proxy: {
            enabled: true,
            url: 'http://proxyhk.huawei.com:8080',
            no_proxy: 'localhost,127.0.0.1',
            username: 'w00123',
          },
          tool_approval_model: 'gpt-6',
          environment: [],
        },
      });
      expect(hotResult).toEqual({ ok: true, restarted: false, running: true });
      expect(bridgeUpdated?.tool_approval_model).toBe('gpt-6');
    } finally {
      await bridge.close();
      await rm(stateFile, { force: true });
    }

    // 4. Replace password, then explicitly clear password, then verify clearing username clears password.
    await updateLocalNodeConfig({
      origin: 'https://im.example.com',
      ownerId: 'owner-alice',
      configPath,
      update: {
        worker_runtimes: ['dsh'],
        proxy: {
          enabled: true,
          url: 'http://proxyhk.huawei.com:8080',
          no_proxy: 'localhost',
          username: 'w00123',
          password: 'NewPassword#2',
        },
        tool_approval_model: null,
        environment: [],
      },
    });
    expect(await readFile(configPath, 'utf8')).toContain('http://w00123:NewPassword%232@proxyhk.huawei.com:8080');

    await updateLocalNodeConfig({
      origin: 'https://im.example.com',
      ownerId: 'owner-alice',
      configPath,
      update: {
        worker_runtimes: ['dsh'],
        proxy: {
          enabled: true,
          url: 'http://proxyhk.huawei.com:8080',
          no_proxy: 'localhost',
          username: 'w00123',
          clear_password: true,
        },
        tool_approval_model: null,
        environment: [],
      },
    });
    const afterClear = await inspectLocalNode({ origin: 'https://im.example.com', ownerId: 'owner-alice', configPath });
    expect(afterClear.proxy).toEqual({
      enabled: true,
      url: 'http://proxyhk.huawei.com:8080',
      no_proxy: 'localhost',
      username: 'w00123',
    });

    // 5. Reject conflicting credentials and empty userinfo with 422 invalid_proxy_credentials (never leaking password).
    const conflictErr = await updateLocalNodeConfig({
      origin: 'https://im.example.com',
      ownerId: 'owner-alice',
      configPath,
      update: {
        worker_runtimes: ['dsh'],
        proxy: {
          enabled: true,
          url: 'http://bob:ConflictSecret@proxyhk.huawei.com:8080',
          no_proxy: 'localhost',
          username: 'alice',
        },
        tool_approval_model: null,
        environment: [],
      },
    }).catch(e => e);
    expect(conflictErr).toMatchObject({ status: 422, errorCode: 'invalid_proxy_credentials' });
    expect(String(conflictErr.message)).not.toContain('ConflictSecret');

    await expect(
      updateLocalNodeConfig({
        origin: 'https://im.example.com',
        ownerId: 'owner-alice',
        configPath,
        update: {
          worker_runtimes: ['dsh'],
          proxy: { enabled: true, url: 'http://@proxyhk.huawei.com:8080', no_proxy: 'localhost' },
          tool_approval_model: null,
          environment: [],
        },
      }),
    ).rejects.toMatchObject({ status: 422, errorCode: 'invalid_proxy_credentials' });

    await expect(
      updateLocalNodeConfig({
        origin: 'https://im.example.com',
        ownerId: 'owner-alice',
        configPath,
        update: {
          worker_runtimes: ['dsh'],
          proxy: { enabled: true, url: 'http://:@proxyhk.huawei.com:8080', no_proxy: 'localhost' },
          tool_approval_model: null,
          environment: [],
        },
      }),
    ).rejects.toMatchObject({ status: 422, errorCode: 'invalid_proxy_credentials' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('clears removed proxy/user keys from process.env on disable and restores process.env without leaking credentials on rollback', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'nano-proxy-env-rollback-')));
  const configDir = join(root, 'connections', 'rollback');
  const configPath = join(configDir, 'config.yaml');
  const envLogPath = join(root, 'spawned-envs.jsonl');
  const probeScript = join(root, 'env-probe.cjs');
  const probeOptions = `--require "${probeScript.replaceAll('\\', '/')}"`;
  await mkdir(configDir, { recursive: true });
  await writeFile(
    probeScript,
    `const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(envLogPath)}, JSON.stringify({
  NODE_USE_ENV_PROXY: process.env.NODE_USE_ENV_PROXY ?? null,
  HTTP_PROXY: process.env.HTTP_PROXY ?? null,
  HTTPS_PROXY: process.env.HTTPS_PROXY ?? null,
  ALL_PROXY: process.env.ALL_PROXY ?? null,
  NO_PROXY: process.env.NO_PROXY ?? null,
  REMOVED_USER_VAR: process.env.REMOVED_USER_VAR ?? null,
}) + '\\n');
console.error('Error: simulated crash with ' + (process.env.HTTPS_PROXY || 'no-proxy'));
process.exit(1);
`,
  );

  const savedEnv = { ...process.env };
  let dummyChild: ReturnType<typeof spawn> | undefined;
  // The sentinel has no Task Scheduler control pipe. Exercise the real restart
  // and environment rollback, replacing only the two native task commands.
  const nativeHost = platform.windowsHost;
  const host = process.platform === 'win32' ? vi.spyOn(platform, 'windowsHost').mockImplementation(async (name, input) => {
    if (name === 'stop') {
      expect(input.config).toBe(configPath);
      if (input.pid !== '0') {
        expect(input.pid).toBe(String(dummyChild!.pid));
        expect(input.birth).toBe(await processBirth(dummyChild!.pid!));
        const exited = once(dummyChild!, 'exit');
        dummyChild!.kill();
        await exited;
      }
      return '';
    }
    if (name === 'start') {
      expect(input.config).toBe(configPath);
      // NODE_OPTIONS preloads the same crashing probe as on POSIX.
      await promisify(execFile)(process.execPath, ['-e', 'process.exit(2)'], { windowsHide: true });
      throw new Error('Expected the environment probe to crash');
    }
    return nativeHost(name, input);
  }) : undefined;
  const startDummyRunningState = async () => {
    // Strip NODE_OPTIONS so the dummy sentinel process never executes probeScript or exits early on Linux/macOS.
    const cleanEnv = { ...process.env };
    delete cleanEnv.NODE_OPTIONS;
    dummyChild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
      env: cleanEnv,
    });
    await new Promise<void>(r => dummyChild!.once('spawn', () => r()));
    const birth = await processBirth(dummyChild.pid!);
    await writeFile(
      join(configDir, '.gateway-state.json'),
      JSON.stringify({ pid: dummyChild.pid, config_path: configPath, process_start: birth, ready: true }),
    );
  };

  try {
    // Scenario A: Unproxied node tries to enable a failing authenticated proxy -> rolls back config & process.env.
    for (const k of ['NODE_USE_ENV_PROXY', 'HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy', 'NODE_OPTIONS', 'REMOVED_USER_VAR']) {
      delete process.env[k];
    }
    await writeFile(
      configPath,
      JSON.stringify({
        node: { node_id: 'rb-node', node_name: 'RB-Node', user_id: 'owner-alice' },
        im_service: { url: 'http://127.0.0.1:9', token: 'tok' },
        agents: [],
        gateway: {
          autostart: false,
          startup_timeout_seconds: 5,
          worker_runtime: 'dsh',
          worker_runtimes: ['dsh'],
          environment: {
            NANO_OWNER_CONFIG_ROOT: root,
            NODE_OPTIONS: probeOptions,
          },
        },
        llm: { default_model: '', providers: [] },
      }),
    );
    await startDummyRunningState();

    const rollbackErr = await updateLocalNodeConfig({
      origin: 'http://127.0.0.1:9',
      ownerId: 'owner-alice',
      configPath,
      update: {
        worker_runtimes: ['dsh'],
        proxy: {
          enabled: true,
          url: 'http://proxyhk.huawei.com:8080',
          no_proxy: 'localhost',
          username: 'w00123',
          password: 'RollbackSecret@99',
        },
        tool_approval_model: null,
        environment: [{ key: 'NODE_OPTIONS', value: probeOptions }],
        confirm_restart: true,
      },
    }).catch(e => e);

    expect(rollbackErr).toMatchObject({ status: 422, errorCode: 'restart_rolled_back' });
    expect(String(rollbackErr.message)).not.toContain('RollbackSecret');
    expect(process.env.NODE_USE_ENV_PROXY).toBeUndefined();
    expect(process.env.HTTP_PROXY).toBeUndefined();
    expect(process.env.HTTPS_PROXY).toBeUndefined();
    expect(process.env.ALL_PROXY).toBeUndefined();

    const rollbackSpawns = (await readFile(envLogPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    // Spawn 1 attempted the new authenticated proxy; Spawn 2 (rollback recovery) must inherit NO proxy env vars!
    expect(rollbackSpawns.length).toBeGreaterThanOrEqual(2);
    expect(rollbackSpawns[0].HTTPS_PROXY).toContain('proxyhk.huawei.com:8080');
    expect(rollbackSpawns[1]).toMatchObject({
      NODE_USE_ENV_PROXY: null,
      HTTP_PROXY: null,
      HTTPS_PROXY: null,
      ALL_PROXY: null,
      NO_PROXY: null,
    });

    // Scenario B: Disabling proxy + deleting a user env var removes those keys from process.env BEFORE spawning child.
    await rm(envLogPath, { force: true });
    process.env.NODE_USE_ENV_PROXY = '1';
    process.env.HTTP_PROXY = 'http://w00123:StaleSecret@proxyhk.huawei.com:8080';
    process.env.HTTPS_PROXY = 'http://w00123:StaleSecret@proxyhk.huawei.com:8080';
    process.env.ALL_PROXY = 'http://w00123:StaleSecret@proxyhk.huawei.com:8080';
    process.env.NO_PROXY = 'localhost';
    process.env.REMOVED_USER_VAR = 'should-be-cleared';
    await writeFile(
      configPath,
      JSON.stringify({
        node: { node_id: 'rb-node', node_name: 'RB-Node', user_id: 'owner-alice' },
        im_service: { url: 'http://127.0.0.1:9', token: 'tok' },
        agents: [],
        gateway: {
          autostart: false,
          startup_timeout_seconds: 5,
          worker_runtime: 'dsh',
          worker_runtimes: ['dsh'],
          environment: {
            NANO_OWNER_CONFIG_ROOT: root,
            NODE_OPTIONS: probeOptions,
            REMOVED_USER_VAR: 'should-be-cleared',
            NODE_USE_ENV_PROXY: '1',
            HTTP_PROXY: 'http://w00123:StaleSecret@proxyhk.huawei.com:8080',
            http_proxy: 'http://w00123:StaleSecret@proxyhk.huawei.com:8080',
            HTTPS_PROXY: 'http://w00123:StaleSecret@proxyhk.huawei.com:8080',
            https_proxy: 'http://w00123:StaleSecret@proxyhk.huawei.com:8080',
            ALL_PROXY: 'http://w00123:StaleSecret@proxyhk.huawei.com:8080',
            all_proxy: 'http://w00123:StaleSecret@proxyhk.huawei.com:8080',
            NO_PROXY: 'localhost',
            no_proxy: 'localhost',
          },
        },
        llm: { default_model: '', providers: [] },
      }),
    );
    await startDummyRunningState();

    await expect(updateLocalNodeConfig({
      origin: 'http://127.0.0.1:9',
      ownerId: 'owner-alice',
      configPath,
      update: {
        worker_runtimes: ['dsh'],
        proxy: { enabled: false, url: '', no_proxy: '' },
        tool_approval_model: null,
        environment: [{ key: 'NODE_OPTIONS', value: probeOptions }],
        confirm_restart: true,
      },
    })).rejects.toMatchObject({ status: 422, errorCode: 'restart_rolled_back' });

    const disableSpawns = (await readFile(envLogPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    expect(disableSpawns.length).toBeGreaterThanOrEqual(1);
    expect(disableSpawns[0]).toEqual({
      NODE_USE_ENV_PROXY: null,
      HTTP_PROXY: null,
      HTTPS_PROXY: null,
      ALL_PROXY: null,
      NO_PROXY: null,
      REMOVED_USER_VAR: null,
    });
  } finally {
    host?.mockRestore();
    dummyChild?.kill('SIGKILL');
    for (const key of Object.keys(process.env)) {
      if (!(key in savedEnv)) delete process.env[key];
    }
    for (const [key, val] of Object.entries(savedEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
    await rm(root, { recursive: true, force: true });
  }
}, 30000);

it('Desktop broker overrides legacy config.yaml proxy keys, exposes desktop_proxy_generation, and preserves broker env on non-proxy edits', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nano-desktop-broker-'));
  const savedEnv = { ...process.env };
  const brokerUrl = 'http://crewden:deadbeef01234567@127.0.0.1:54321';
  try {
    process.env.CREWDEN_DESKTOP_MANAGED = '1';
    process.env.CREWDEN_DESKTOP_PROXY_BROKER_URL = brokerUrl;
    process.env.CREWDEN_DESKTOP_PROXY_GENERATION = 'boot-gen-42';

    const { applyGatewayEnvironment } = await import('../src/lifecycle.js');
    applyGatewayEnvironment({
      node: { node_id: 'n1', node_name: 'N1', user_id: 'owner-1' },
      im_service: { url: 'https://im.example.com', token: 'tok' },
      agents: [],
      gateway: {
        environment: {
          NODE_USE_ENV_PROXY: '1',
          HTTP_PROXY: 'http://legacy:secret@proxy.old:8080',
          HTTPS_PROXY: 'http://legacy:secret@proxy.old:8080',
          ALL_PROXY: 'http://legacy:secret@proxy.old:8080',
          NO_PROXY: 'old.internal',
          CUSTOM_FLAG: 'keep-me',
        },
      },
      llm: { default_model: '', providers: [] },
    });

    expect(process.env.HTTP_PROXY).toBe(brokerUrl);
    expect(process.env.HTTPS_PROXY).toBe(brokerUrl);
    expect(process.env.ALL_PROXY).toBe(brokerUrl);
    expect(process.env.NO_PROXY).toBe('localhost,127.0.0.1,::1,[::1]');
    expect(process.env.NODE_USE_ENV_PROXY).toBe('1');
    expect(process.env.CUSTOM_FLAG).toBe('keep-me');

    // Verify inspect surfaces desktop_proxy_generation from live .gateway-state.json.
    const configPath = join(root, 'config.yaml');
    await writeFile(
      configPath,
      JSON.stringify({
        node: { node_id: 'n1', node_name: 'N1', user_id: 'owner-1' },
        im_service: { url: 'https://im.example.com', token: 'tok' },
        agents: [],
        gateway: {
          autostart: false,
          worker_runtime: 'dsh',
          worker_runtimes: ['dsh'],
          environment: {
            NODE_USE_ENV_PROXY: '1',
            HTTPS_PROXY: 'http://legacy:secret@proxy.old:8080',
            CUSTOM_FLAG: 'keep-me',
          },
        },
        llm: { default_model: '', providers: [] },
      }),
    );
    await writeFile(join(root, '.desktop-active.json'), JSON.stringify({ managed_by: 'crewden-desktop', version: '2.11.0' }));
    const birth = await processBirth(process.pid);
    await writeFile(
      join(root, '.gateway-state.json'),
      JSON.stringify({
        pid: process.pid,
        config_path: configPath,
        process_start: birth,
        ready: true,
        connected: true,
        desktop_managed: true,
        desktop_proxy_generation: 'boot-gen-42',
      }),
    );

    const inspected = await inspectLocalNode({
      origin: 'https://im.example.com',
      ownerId: 'owner-1',
      configPath,
      supervisionOnly: true,
    });
    expect(inspected.ownership).toBe('managed_online');
    expect(inspected.desktop_proxy_generation).toBe('boot-gen-42');
    expect(inspected).not.toHaveProperty('diagnostics');
    const bridge = new LocalNodeBridge({
      configPath, nodeId:'n1', ownerId:()=> 'owner-1', nodeEpoch:()=>1, ready:()=>true, connected:()=>true,
      bindings:()=>[], runtime:{request:async()=>({})},
      diagnostics:()=>({pid:process.pid,work:'paused',quarantined:2,inspections:[]}),
    });
    await bridge.start();
    try {
      const read = {origin:'https://im.example.com',ownerId:'owner-1',configPath};
      expect((await inspectLocalNode(read)).diagnostics).toEqual({pid:process.pid,work:'paused',quarantined:2,inspections:[]});
      expect(await inspectLocalNode({...read,supervisionOnly:true})).not.toHaveProperty('diagnostics');
      expect(await inspectLocalNode({...read,ownerId:'other'})).not.toHaveProperty('diagnostics');
    } finally {
      await bridge.close();
    }
  } finally {
    for (const key of Object.keys(process.env)) {
      if (!(key in savedEnv)) delete process.env[key];
    }
    for (const [key, val] of Object.entries(savedEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
    await rm(root, { recursive: true, force: true });
  }
});

it('exposes live foreign config conflict from inspect and lifecycle while hiding dead stale mismatch', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'nano-inspect-mismatch-')));
  const configPath = join(root, 'config.yaml');
  const otherConfigPath = join(root, 'other', 'config.yaml');
  const statePath = join(root, '.gateway-state.json');
  let foreignProc: ReturnType<typeof spawn> | undefined;
  try {
    await writeFile(
      configPath,
      JSON.stringify({
        node: { node_id: 'node-mismatch', node_name: 'MacBook', user_id: 'owner-1' },
        im_service: { url: 'https://im.example.com', token: 'tok' },
        agents: [],
        llm: { default_model: '', providers: [] },
      }),
    );
    await writeFile(
      join(root, '.desktop-active.json'),
      JSON.stringify({ managed_by: 'crewden-desktop', version: '1.4.0' }),
    );

    // Dead PID with mismatched config_path must not report a conflict or leak foreign release metadata.
    const deadChild = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
    await new Promise<void>(res => deadChild.once('exit', () => res()));
    await writeFile(
      statePath,
      JSON.stringify({
        pid: deadChild.pid,
        config_path: otherConfigPath,
        process_start: 'Sat Jan  1 00:00:00 2022',
        ready: true,
        release: { version: '9.9.9' },
      }),
    );
    const deadInspected = await inspectLocalNode({
      origin: 'https://im.example.com',
      ownerId: 'owner-1',
      configPath,
      supervisionOnly: true,
    });
    expect(deadInspected.ownership).toBe('managed_stopped');
    expect(deadInspected.state_conflict).toBeUndefined();
    expect(deadInspected.version).toBe('1.4.0');

    // Live foreign PID must surface structured `state_conflict` in both full and supervision inspect,
    // and `controlLocalNodeLifecycle` must reject with HTTP 409 `gateway_config_mismatch` without signaling it.
    foreignProc = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
    await new Promise<void>(res => foreignProc!.once('spawn', () => res()));
    const foreignBirth = await processBirth(foreignProc.pid!);
    await writeFile(
      statePath,
      JSON.stringify({
        pid: foreignProc.pid,
        config_path: otherConfigPath,
        process_start: foreignBirth,
        ready: true,
      }),
    );

    const superviseInspected = await inspectLocalNode({
      origin: 'https://im.example.com',
      ownerId: 'owner-1',
      configPath,
      supervisionOnly: true,
    });
    expect(superviseInspected.ownership).toBe('managed_stopped');
    expect(superviseInspected.state_conflict).toMatchObject({
      code: 'gateway_config_mismatch',
      config_path: otherConfigPath,
    });

    const fullInspected = await inspectLocalNode({
      origin: 'https://im.example.com',
      ownerId: 'owner-1',
      configPath,
    });
    expect(fullInspected.running).toBe(false);
    expect(fullInspected.state_conflict).toMatchObject({
      code: 'gateway_config_mismatch',
      config_path: otherConfigPath,
    });

    await expect(
      controlLocalNodeLifecycle({
        origin: 'https://im.example.com',
        ownerId: 'owner-1',
        action: 'start',
        configPath,
      }),
    ).rejects.toMatchObject({
      status: 409,
      errorCode: 'gateway_config_mismatch',
      details: { config_path: otherConfigPath },
    });
    expect(() => process.kill(foreignProc!.pid!, 0)).not.toThrow();
  } finally {
    foreignProc?.kill();
    await rm(root, { recursive: true, force: true });
  }
});

it('supports partial config PATCH preserving omitted fields, explicit null clearing, and legacy single worker_runtime', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'nano-desktop-partial-patch-')));
  const configPath = join(root, 'config.yaml');
  try {
    await writeFile(
      configPath,
      JSON.stringify({
        node: { node_id: 'node-partial', node_name: 'Partial Mac', user_id: 'owner-1', workspace_base: join(root, 'ws') },
        im_service: { url: 'https://im.example.com', token: 'tok' },
        agents: [],
        gateway: {
          worker_runtime: 'dsh',
          worker_runtimes: ['dsh'],
          environment: {
            NANO_OWNER_CONFIG_ROOT: root,
            KEEP_ME: 'original',
          },
        },
        llm: {
          default_model: 'gpt-6',
          tool_approval_model: 'gpt-6',
          providers: [{ name: 'openai', base_url: 'https://api.example.com', models: [{ name: 'gpt-6' }, { name: 'gpt-6-mini' }] }],
        },
      }),
    );
    const readInspect = () => inspectLocalNode({ origin: 'https://im.example.com', ownerId: 'owner-1', configPath });

    // 1. Patch only worker_runtimes -> preserves tool_approval_model and environment.
    await updateLocalNodeConfig({
      origin: 'https://im.example.com',
      ownerId: 'owner-1',
      configPath,
      update: { worker_runtimes: ['dsh', 'codex'] },
    });
    const afterRuntimes = await readInspect();
    expect(afterRuntimes.worker_runtimes).toEqual(['dsh', 'codex']);
    expect(afterRuntimes.tool_approval_model).toBe('gpt-6');
    expect(afterRuntimes.environment).toEqual([{ key: 'KEEP_ME', value: 'original' }]);

    // 2. Patch only tool_approval_model: 'gpt-6-mini' -> preserves worker_runtimes and environment.
    await updateLocalNodeConfig({
      origin: 'https://im.example.com',
      ownerId: 'owner-1',
      configPath,
      update: { tool_approval_model: 'gpt-6-mini' },
    });
    const afterApproval = await readInspect();
    expect(afterApproval.worker_runtimes).toEqual(['dsh', 'codex']);
    expect(afterApproval.tool_approval_model).toBe('gpt-6-mini');
    expect(afterApproval.environment).toEqual([{ key: 'KEEP_ME', value: 'original' }]);

    // 3. Explicit tool_approval_model: null clears guardrail without touching worker_runtimes or environment.
    await updateLocalNodeConfig({
      origin: 'https://im.example.com',
      ownerId: 'owner-1',
      configPath,
      update: { tool_approval_model: null },
    });
    const afterClear = await readInspect();
    expect(afterClear.worker_runtimes).toEqual(['dsh', 'codex']);
    expect(afterClear.tool_approval_model).toBeNull();
    expect(afterClear.environment).toEqual([{ key: 'KEEP_ME', value: 'original' }]);

    // 4. Legacy single worker_runtime updates worker_runtimes cleanly while preserving environment.
    await updateLocalNodeConfig({
      origin: 'https://im.example.com',
      ownerId: 'owner-1',
      configPath,
      update: { worker_runtime: 'antigravity' },
    });
    const afterLegacy = await readInspect();
    expect(afterLegacy.worker_runtimes).toEqual(['antigravity']);
    expect(afterLegacy.environment).toEqual([{ key: 'KEEP_ME', value: 'original' }]);

    // 5. No-op partial environment PATCH on a running node with active tasks short-circuits without 409 or restart.
    const activeBridge = new LocalNodeBridge({
      configPath,
      nodeId: 'node-partial',
      ownerId: () => 'owner-1',
      nodeEpoch: () => 1,
      ready: () => true,
      connected: () => true,
      bindings: () => [],
      activeTasks: () => 2,
      runtime: { request: async () => ({}) },
    });
    const stateFile = join(root, '.gateway-state.json');
    const birth = await processBirth(process.pid);
    await writeFile(
      stateFile,
      JSON.stringify({ pid: process.pid, config_path: configPath, process_start: birth, ready: true }),
    );
    await activeBridge.start();
    try {
      const noOp = await updateLocalNodeConfig({
        origin: 'https://im.example.com',
        ownerId: 'owner-1',
        configPath,
        update: { environment: [{ key: 'KEEP_ME', value: 'original' }] },
      });
      expect(noOp).toEqual({ ok: true, restarted: false, running: true });
    } finally {
      await activeBridge.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
