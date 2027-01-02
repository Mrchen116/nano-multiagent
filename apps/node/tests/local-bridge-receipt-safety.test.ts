import net from 'node:net';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { load } from 'js-yaml';
import { NodeConfiguration, type NodeConfigurationFile } from '../src/configuration.js';
import {
  deleteLocalNodeAcpWorker,
  requestBridgeDeleteAcpWorker,
  requestBridgeImportModels,
  requestBridgeSyncAgentKnowledge,
  requestBridgeUpdateRuntimeSettings,
  requestBridgeUpsertAcpWorker,
  updateLocalNodeConfig,
  upsertLocalNodeAcpWorker,
} from '../src/local-admin.js';
import { applyTeamWorkerRuntimesViaBridge } from '../src/local-admin-bridge.js';
import { localNodeBridgeEndpoint } from '../src/local-bridge.js';
import { atomicPrivate, processBirth } from '../src/lifecycle.js';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

function sampleConfig(root: string): NodeConfigurationFile {
  return {
    node: { node_id: 'node-rcpt-1', node_name: 'Receipt Node', user_id: 'owner-1' },
    im_service: { url: 'http://127.0.0.1:8011', token: 'tok-1' },
    llm: {
      default_model: 'deepseek:chat',
      tool_approval_model: 'deepseek:reasoner',
      providers: [{
        name: 'deepseek',
        type: 'openai',
        base_url: 'https://api.deepseek.com/v1',
        api_key_env: 'DEEPSEEK_API_KEY',
        models: [
          { name: 'deepseek:chat', id: 'deepseek-chat', display_name: 'DeepSeek Chat' },
          { name: 'deepseek:reasoner', id: 'deepseek-reasoner', display_name: 'DeepSeek Reasoner' },
        ],
      }],
    },
    gateway: {
      workspace_base: root,
      worker_runtimes: ['dsh', 'codex'],
      environment: {},
      acp_workers: [{ id: 'acp:demo', display_name: 'Demo ACP', command: 'demo-acp', args: [] }],
    },
    agents: [],
  };
}

async function markLiveGateway(dir: string, configPath: string): Promise<void> {
  const birth = await processBirth(process.pid);
  await atomicPrivate(join(dir, '.gateway-state.json'), {
    pid: process.pid,
    process_start: birth ?? 'test-birth',
    config_path: configPath,
    ready: true,
  });
}

async function startCustomBridge(
  endpoint: string,
  onRequest: (req: Record<string, unknown>, socket: net.Socket) => void | Promise<void>,
): Promise<() => Promise<void>> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer(sock => {
    sockets.add(sock);
    sock.once('close', () => sockets.delete(sock));
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', chunk => {
      buf += chunk;
      const nl = buf.indexOf('\n');
      if (nl !== -1) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        try {
          const req = JSON.parse(line) as Record<string, unknown>;
          void Promise.resolve(onRequest(req, sock));
        } catch {
          sock.destroy();
        }
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(endpoint, () => resolve());
  });
  return async () => {
    for (const s of sockets) s.destroy();
    await new Promise<void>(r => server.close(() => r()));
    await rm(endpoint, { force: true }).catch(() => {});
  };
}

describe('LocalNodeBridge receipt-lost safety (R3-01)', () => {
  it('distinguishes pre-connect unreachable from post-write EOF/parse/ID/schema receipt_lost', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-rcpt-cls-'));
    tempDirs.push(dir);
    const configPath = join(dir, 'config.yaml');
    await writeFile(configPath, JSON.stringify(sampleConfig(dir), null, 2), 'utf8');

    // Absent bridge -> unreachable (pre-connect)
    expect(
      await requestBridgeUpdateRuntimeSettings(configPath, 'owner-1', { tool_approval_model: 'deepseek:chat' }, 2_000),
    ).toEqual({ kind: 'unreachable' });
    expect(await requestBridgeDeleteAcpWorker(configPath, 'owner-1', 'acp:demo', 2_000)).toEqual({
      kind: 'unreachable',
    });

    let mode: 'eof' | 'bad-json' | 'wrong-id' | 'bad-schema' = 'eof';
    const closeBridge = await startCustomBridge(localNodeBridgeEndpoint(configPath), (_req, sock) => {
      if (mode === 'eof') {
        sock.destroy();
      } else if (mode === 'bad-json') {
        sock.end('{broken-json\n');
      } else if (mode === 'wrong-id') {
        sock.end(JSON.stringify({ id: 'other-id', ok: true, result: {} }) + '\n');
      } else {
        sock.end(JSON.stringify({ id: 'update-runtime-settings', ok: true, result: {} }) + '\n');
      }
    });
    try {
      for (const nextMode of ['eof', 'bad-json', 'wrong-id', 'bad-schema'] as const) {
        mode = nextMode;
        const res = await requestBridgeUpdateRuntimeSettings(
          configPath,
          'owner-1',
          { tool_approval_model: 'deepseek:chat' },
          2_000,
        );
        expect(res.kind, `expected receipt_lost for ${nextMode}`).toBe('receipt_lost');
      }
      mode = 'eof';
      const delRes = await requestBridgeDeleteAcpWorker(configPath, 'owner-1', 'acp:demo', 2_000);
      expect(delRes.kind).toBe('receipt_lost');
      const upsertRes = await requestBridgeUpsertAcpWorker(
        configPath,
        'owner-1',
        'acp:demo',
        { display_name: 'Demo', command: 'demo-acp', args: [] },
        2_000,
      );
      expect(upsertRes.kind).toBe('receipt_lost');

      // Mutating solo-bridge RPCs must also fail closed on post-write drop (never collapse to null disk-fallback)
      expect(await requestBridgeImportModels(configPath, 'owner-1', [], {}, 2_000)).toMatchObject({
        ok: false,
        status: 503,
        code: 'import_models_bridge_receipt_lost',
      });
      expect(await requestBridgeSyncAgentKnowledge(configPath, 'owner-1', 'agent-1', {}, 2_000)).toMatchObject({
        ok: false,
        status: 503,
        code: 'sync_agent_knowledge_bridge_receipt_lost',
      });
    } finally {
      await closeBridge();
    }

    // Genuine pre-connect unreachable still returns null for solo-bridge offline disk fallback
    expect(await requestBridgeImportModels(configPath, 'owner-1', [], {}, 2_000)).toBeNull();
    expect(await requestBridgeSyncAgentKnowledge(configPath, 'owner-1', 'agent-1', {}, 2_000)).toBeNull();
  });

  it('converges via readback without 409 or restart when write applies to disk before bridge drops reply (active_tasks=2 and idle)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-rcpt-conv-'));
    tempDirs.push(dir);
    const configPath = join(dir, 'config.yaml');
    await writeFile(configPath, JSON.stringify(sampleConfig(dir), null, 2), 'utf8');
    await markLiveGateway(dir, configPath);

    let activeTasks = 2;
    let applyToDisk = true;
    const closeBridge = await startCustomBridge(localNodeBridgeEndpoint(configPath), async (req, sock) => {
      if (req.method === 'local.ping') {
        sock.end(JSON.stringify({
          id: req.id, ok: true,
          result: {
            node_id: 'node-rcpt-1', owner_id: 'owner-1', node_epoch: 1,
            ready: true, connected: true, pid: process.pid, active_tasks: activeTasks,
          },
        }) + '\n');
        return;
      }
      if (req.method === 'local.runtime_settings.update') {
        if (applyToDisk) {
          const cfg = await NodeConfiguration.read(configPath);
          await cfg.persistRuntimeSettings({
            worker_runtimes: req.worker_runtimes as ('dsh' | 'codex' | 'claude')[] | undefined,
            tool_approval_model: req.tool_approval_model as string | null | undefined,
          });
        }
        // Simulate R3-01: daemon drops socket before sending reply frame.
        sock.destroy();
        return;
      }
      if (req.method === 'local.inspect') {
        const cfg = await NodeConfiguration.read(configPath);
        sock.end(JSON.stringify({
          id: req.id, ok: true,
          result: {
            ownership: 'managed_online', node_name: 'Receipt Node',
            running: true, ready: true, connected: true, active_tasks: activeTasks,
            worker_runtimes: cfg.enabledWorkerRuntimes(),
            tool_approval_model: cfg.value.llm.tool_approval_model ?? null,
          },
        }) + '\n');
      }
    });

    try {
      // 1. active_tasks = 2: converges cleanly without false 409 active_tasks_running
      const busyRes = await updateLocalNodeConfig({
        origin: 'http://127.0.0.1:8011',
        ownerId: 'owner-1',
        configPath,
        update: {
          worker_runtimes: ['dsh', 'codex', 'claude'],
          tool_approval_model: 'deepseek:chat',
          proxy: { enabled: false, url: '', no_proxy: '' },
          environment: [],
        },
      });
      expect(busyRes).toEqual({ ok: true, restarted: false, running: true });
      const diskAfterBusy = load(await readFile(configPath, 'utf8')) as NodeConfigurationFile;
      expect(diskAfterBusy.gateway?.worker_runtimes).toEqual(['dsh', 'codex', 'claude']);
      expect(diskAfterBusy.llm.tool_approval_model).toBe('deepseek:chat');

      // 2. idle (active_tasks = 0): converges cleanly with restarted: false (0 restarts)
      activeTasks = 0;
      const idleRes = await updateLocalNodeConfig({
        origin: 'http://127.0.0.1:8011',
        ownerId: 'owner-1',
        configPath,
        update: {
          worker_runtimes: ['dsh', 'codex'],
          tool_approval_model: null,
          proxy: { enabled: false, url: '', no_proxy: '' },
          environment: [],
        },
      });
      expect(idleRes).toEqual({ ok: true, restarted: false, running: true });
      const diskAfterIdle = load(await readFile(configPath, 'utf8')) as NodeConfigurationFile;
      expect(diskAfterIdle.gateway?.worker_runtimes).toEqual(['dsh', 'codex']);
      expect(diskAfterIdle.llm.tool_approval_model).toBeUndefined();

      // 3. Drop WITHOUT applying write -> fails closed with 503 (never 409, never restarts, never mutates disk)
      activeTasks = 2;
      applyToDisk = false;
      const beforeFailRaw = await readFile(configPath, 'utf8');
      await expect(
        updateLocalNodeConfig({
          origin: 'http://127.0.0.1:8011',
          ownerId: 'owner-1',
          configPath,
          update: {
            worker_runtimes: ['dsh'],
            tool_approval_model: 'deepseek:reasoner',
            proxy: { enabled: false, url: '', no_proxy: '' },
            environment: [],
          },
        }),
      ).rejects.toMatchObject({ status: 503, errorCode: 'runtime_settings_bridge_receipt_lost' });
      expect(await readFile(configPath, 'utf8')).toBe(beforeFailRaw);
    } finally {
      await closeBridge();
    }

    // 4. Genuine pre-connect unreachable when daemon is stopped still falls back to offline disk write
    await rm(join(dir, '.gateway-state.json'), { force: true });
    const offlineRes = await updateLocalNodeConfig({
      origin: 'http://127.0.0.1:8011',
      ownerId: 'owner-1',
      configPath,
      update: {
        worker_runtimes: ['dsh'],
        tool_approval_model: 'deepseek:chat',
        proxy: { enabled: false, url: '', no_proxy: '' },
        environment: [],
      },
    });
    expect(offlineRes).toEqual({ ok: true, restarted: false, running: false });
  });

  it('protects solo-bridge runtime sync and ACP worker upsert/delete from receipt_lost fallback', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-rcpt-acp-'));
    tempDirs.push(dir);
    const configPath = join(dir, 'config.yaml');
    await writeFile(configPath, JSON.stringify(sampleConfig(dir), null, 2), 'utf8');
    await markLiveGateway(dir, configPath);

    let applyRuntime = false;
    let applyDelete = false;
    const closeBridge = await startCustomBridge(localNodeBridgeEndpoint(configPath), async (req, sock) => {
      if (req.method === 'local.runtime_settings.update') {
        if (applyRuntime) {
          const cfg = await NodeConfiguration.read(configPath);
          await cfg.persistRuntimeSettings({
            worker_runtimes: req.worker_runtimes as ('dsh' | 'codex' | 'claude')[],
          });
        }
        sock.destroy();
        return;
      }
      if (req.method === 'local.acp_workers.upsert') {
        sock.destroy();
        return;
      }
      if (req.method === 'local.acp_workers.delete') {
        if (applyDelete) {
          const cfg = await NodeConfiguration.read(configPath);
          await cfg.deleteAcpWorker(req.runtime_id as `acp:${string}`);
        }
        sock.destroy();
        return;
      }
      if (req.method === 'local.workers.snapshot') {
        const cfg = await NodeConfiguration.read(configPath);
        const items = cfg.enabledWorkerRuntimes().map(runtime => ({
          runtime, enabled: true, available: true, resolved_path: null,
          detail: 'ready', model_probe_status: 'ready', default_model: null, models: [], checked_at: null,
        }));
        sock.end(JSON.stringify({ id: req.id, ok: true, result: { worker_runtimes: items } }) + '\n');
        return;
      }
      if (req.method === 'local.inspect') {
        const cfg = await NodeConfiguration.read(configPath);
        sock.end(JSON.stringify({
          id: req.id, ok: true,
          result: {
            ownership: 'managed_online', node_name: 'Receipt Node',
            worker_runtimes: cfg.enabledWorkerRuntimes(),
            tool_approval_model: cfg.value.llm.tool_approval_model ?? null,
          },
        }) + '\n');
      }
    });

    try {
      const teamConfig = await NodeConfiguration.read(configPath);
      await expect(applyTeamWorkerRuntimesViaBridge(teamConfig, 'owner-1', ['dsh', 'codex', 'claude']))
        .rejects.toMatchObject({ status: 503, errorCode: 'runtime_settings_bridge_receipt_lost' });
      expect((await NodeConfiguration.read(configPath)).enabledWorkerRuntimes()).toEqual(['dsh', 'codex']);

      applyRuntime = true;
      await expect(applyTeamWorkerRuntimesViaBridge(teamConfig, 'owner-1', ['dsh', 'codex', 'claude'])).resolves.toBeUndefined();
      expect((await NodeConfiguration.read(configPath)).enabledWorkerRuntimes()).toEqual(['dsh', 'codex', 'claude']);

      await expect(upsertLocalNodeAcpWorker({
        origin: 'http://127.0.0.1:8011', ownerId: 'owner-1', runtimeId: 'acp:new', configPath,
        input: { display_name: 'New ACP', command: 'demo-acp', args: [] },
      })).rejects.toMatchObject({ status: 503, errorCode: 'acp_worker_bridge_receipt_lost' });
      expect((await NodeConfiguration.read(configPath)).configuredAcpWorkers().map(w => w.id)).toEqual(['acp:demo']);

      await expect(deleteLocalNodeAcpWorker({
        origin: 'http://127.0.0.1:8011', ownerId: 'owner-1', runtimeId: 'acp:demo', configPath,
      })).rejects.toMatchObject({ status: 503, errorCode: 'acp_worker_bridge_receipt_lost' });
      expect((await NodeConfiguration.read(configPath)).configuredAcpWorkers().map(w => w.id)).toEqual(['acp:demo']);

      applyDelete = true;
      const delConverged = await deleteLocalNodeAcpWorker({
        origin: 'http://127.0.0.1:8011', ownerId: 'owner-1', runtimeId: 'acp:demo', configPath,
      });
      expect(delConverged.delegated_to_daemon).toBe(true);
      expect((await NodeConfiguration.read(configPath)).configuredAcpWorkers()).toEqual([]);
    } finally {
      await closeBridge();
    }

    const teamConfigOffline = await NodeConfiguration.read(configPath);
    await applyTeamWorkerRuntimesViaBridge(teamConfigOffline, 'owner-1', ['dsh', 'codex', 'claude', 'antigravity']);
    expect((await NodeConfiguration.read(configPath)).enabledWorkerRuntimes()).toEqual(['dsh', 'codex', 'claude', 'antigravity']);
  });
});
