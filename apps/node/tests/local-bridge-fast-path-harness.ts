import net from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { vi } from 'vitest';
import type { WorkerRuntimeCatalogItem } from '@nano/product-contracts';
import { NodeConfiguration, type NodeConfigurationFile } from '../src/configuration.js';
import { atomicPrivate, processBirth } from '../src/lifecycle.js';
import { desktopActiveFilePath } from '../src/local-admin.js';
import { createLocalNodeService } from '../src/local-node-service.js';

export function sampleCatalog(enabled: string[] = ['dsh']): WorkerRuntimeCatalogItem[] {
  return [
    {
      runtime: 'dsh',
      enabled: enabled.includes('dsh'),
      available: true,
      resolved_path: process.execPath,
      detail: 'ready',
      model_probe_status: 'ready',
      default_model: 'deepseek:deepseek-chat',
      models: [{ id: 'deepseek:deepseek-chat', display_name: 'DeepSeek Chat', is_default: true }],
      checked_at: '2026-12-28T00:00:00.000Z',
    },
    {
      runtime: 'codex',
      enabled: enabled.includes('codex'),
      available: false,
      resolved_path: null,
      detail: 'not installed',
      model_probe_status: 'unavailable',
      default_model: null,
      models: [],
      checked_at: null,
    },
  ];
}

function baseConfig(ownerRoot: string, extraEnv?: Record<string, string>): NodeConfigurationFile {
  return {
    node: { node_id: 'node-fast-1', node_name: 'Fast Node', user_id: 'owner-1' },
    im_service: { url: 'http://127.0.0.1:8011', token: 'tok-1' },
    llm: {
      default_model: 'deepseek:deepseek-chat',
      tool_approval_model: 'deepseek:deepseek-chat',
      providers: [
        {
          name: 'deepseek',
          type: 'openai',
          base_url: 'https://api.deepseek.com/v1',
          api_key_env: 'DEEPSEEK_API_KEY',
          models: [
            { name: 'deepseek:deepseek-chat', id: 'deepseek-chat', display_name: 'DeepSeek Chat' },
            { name: 'deepseek:deepseek-reasoner', id: 'deepseek-reasoner', display_name: 'DeepSeek Reasoner' },
          ],
        },
      ],
    },
    gateway: {
      autostart: true,
      workspace_base: ownerRoot,
      worker_runtimes: ['dsh'],
      environment: {
        NANO_OWNER_CONFIG_ROOT: ownerRoot,
        FOO: 'bar',
        ...(extraEnv ?? {}),
      },
    },
    agents: [
      {
        agent_id: 'agent-1',
        title: 'Main Agent',
        workspace_root: ownerRoot,
        skills_selection_mode: 'explicit_denylist',
      },
    ],
  };
}

export async function sendBridgeRpc(
  endpoint: string,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return await new Promise((resolve, reject) => {
    const socket = net.createConnection(endpoint);
    const rl = createInterface({ input: socket, crlfDelay: Infinity });
    const timer = setTimeout(() => {
      rl.close();
      socket.destroy();
      reject(new Error('bridge rpc timed out'));
    }, 5_000);
    socket.once('error', (error) => {
      clearTimeout(timer);
      rl.close();
      reject(error);
    });
    rl.once('line', (line) => {
      clearTimeout(timer);
      rl.close();
      socket.end();
      try {
        resolve(JSON.parse(line) as Record<string, unknown>);
      } catch (error) {
        reject(error);
      }
    });
    socket.once('connect', () => {
      socket.write(JSON.stringify(payload) + '\n');
    });
  });
}

export async function createServiceHarness(
  tempDirs: string[],
  opts?: {
    extraEnv?: Record<string, string>;
    withDesktopActive?: boolean;
    gatewayPid?: number;
    gatewayConfigPath?: string;
    inspectDeps?: Parameters<typeof createLocalNodeService>[0]['inspectDeps'];
  },
) {
  const dir = await mkdtemp(join(tmpdir(), 'nano-bridge-fast-'));
  tempDirs.push(dir);
  const configPath = join(dir, 'config.yaml');
  await writeFile(configPath, JSON.stringify(baseConfig(dir, opts?.extraEnv), null, 2), 'utf8');
  if (opts?.withDesktopActive !== false) {
    await atomicPrivate(desktopActiveFilePath(configPath), { active: true });
  }
  const birth = await processBirth(process.pid);
  await atomicPrivate(join(dir, '.gateway-state.json'), {
    pid: opts?.gatewayPid ?? process.pid,
    process_start: birth ?? 'test-birth',
    config_path: opts?.gatewayConfigPath ?? configPath,
    ready: true,
    runtime_pid: process.pid + 1000,
    desktop_proxy_generation: 'gen-42',
    release: { version: '1.2.3' },
  });
  await writeFile(join(dir, 'gateway.log'), 'line-1 hello\nline-2 world\n', 'utf8');

  const configuration = await NodeConfiguration.read(configPath);
  let liveCatalog = sampleCatalog(['dsh']);
  const applyNodeRuntimeSettings = vi.fn(
    async (patch: { worker_runtimes?: string[]; tool_approval_model?: string | null }) => {
      await configuration.persistRuntimeSettings({
        ...(patch.tool_approval_model !== undefined ? { tool_approval_model: patch.tool_approval_model } : {}),
        ...(patch.worker_runtimes !== undefined
          ? { worker_runtimes: patch.worker_runtimes as ('dsh' | 'codex')[] }
          : {}),
      });
      if (patch.worker_runtimes !== undefined) {
        liveCatalog = sampleCatalog(patch.worker_runtimes);
      }
      return {
        worker_runtimes: liveCatalog,
        tool_approval_model: configuration.value.llm.tool_approval_model ?? null,
        guardrail: configuration.guardrailStatus(),
      };
    },
  );
  const refreshWorkerCatalogAndBroadcast = vi.fn(async () => liveCatalog);
  const probeNodeAcpWorker = vi.fn(async () => ({
    outcome: 'ready' as const,
    available: true,
    detail: 'ok',
    resolved_path: process.execPath,
    models: [],
    default_model: null,
    available_modes: [],
    default_mode: null,
    checked_at: '2026-12-28T00:00:00.000Z',
  }));
  const applyNodeAcpWorkerUpsert = vi.fn(async () => ({
    worker_runtimes: liveCatalog,
    catalog_item: liveCatalog[0],
  }));
  const applyNodeAcpWorkerDelete = vi.fn(async () => ({
    worker_runtimes: liveCatalog,
  }));

  const service = createLocalNodeService({
    configPath,
    configuration,
    agents: [],
    home: dir,
    modelSetup: { busy: false } as never,
    hosts: {
      runtime: { request: async () => ({}) },
      runningSessionsByPartition: new Map(),
    } as never,
    workers: {
      applyNodeRuntimeSettings,
      probeNodeAcpWorker,
      applyNodeAcpWorkerUpsert,
      applyNodeAcpWorkerDelete,
      refreshWorkerCatalogAndBroadcast,
    } as never,
    workerModelCatalog: {
      cachedSnapshot: async () => liveCatalog,
      snapshot: async () => liveCatalog,
    } as never,
    store: {
      bindings: () => [],
      lifecycle: { snapshot: () => undefined },
    } as never,
    inbox: {
      quarantinedCount: 0,
      journalSeq: 1,
      isDeletedAgent: () => false,
      readAgentHealth: () => ({ state: 'healthy' }),
      workStore: { query: () => ({ ok: false }), allRegisteredSessions: () => [] },
    } as never,
    deletionLedger: { read: () => undefined } as never,
    connection: {
      relay: { ready: true, registration: { node_epoch: 7 } },
      localWorkHub: { latestProgress: () => undefined },
      lan: {},
      health: { relay: undefined, inspections: [] },
      workSync: { diagnostic: undefined },
    } as never,
    updating: () => false,
    stopping: () => false,
    trackAdmission: async (fn) => fn(),
    prepareChange: async () => true,
    resumeChange: async () => {},
    reportError: () => {},
    activeProductTasks: () => 2,
    ...(opts?.inspectDeps ? { inspectDeps: opts.inspectDeps } : {}),
  });

  await service.start();
  return {
    dir,
    configPath,
    configuration,
    service,
    endpoint: service.address,
    spies: {
      applyNodeRuntimeSettings,
      refreshWorkerCatalogAndBroadcast,
      probeNodeAcpWorker,
      applyNodeAcpWorkerUpsert,
      applyNodeAcpWorkerDelete,
    },
  };
}

export async function cleanupTempDirs(tempDirs: string[]): Promise<void> {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
}
