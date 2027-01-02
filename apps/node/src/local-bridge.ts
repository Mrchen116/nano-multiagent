import net from 'node:net';
import type { Duplex } from 'node:stream';
import {
  type DesktopLocalInspectResponse,
  type DesktopWorkerProbeItem,
  type HostDiagnostics,
  localBridgeReply,
  localBridgeRequest,
  localBridgeRequests,
} from '@nano/product-contracts/desktop-local-wire';
import { chmod, rm } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import {
  type CustomAcpWorkerProbeInput,
  type CustomAcpWorkerProbeResult,
  type CustomAcpWorkerRuntime,
  type CustomAcpWorkerUpsertInput,
  type SessionBinding,
  type WorkerRuntime,
  type WorkerRuntimeCatalogItem,
} from '@nano/product-contracts';
import {
  handleTrajectoryAttachmentSources,
  handleTrajectoryClose,
  handleTrajectoryPrepare,
  handleTrajectoryRequest,
  handleWorkCheck,
  handleWorkClose,
  handleWorkPrepare,
  handleWorkRequest,
  type LocalBridgeStreamContext,
  type LocalBridgeWorkObserverEntry,
  type LocalBridgeWorkProvider,
} from './local-bridge-streams.js';
import {
  createBridgeFrameWriter,
  DEFAULT_BRIDGE_MAX_PENDING_BYTES,
  DEFAULT_BRIDGE_MAX_PENDING_FRAMES,
  type BridgeFrameWriter,
  type LocalBridgeBackpressureOptions,
} from './local-bridge-writer.js';
import { localNodeBridgeEndpoint } from './platform-io.js';
import type { PartitionRuntime } from './runtime-partitions.js';

export {
  createBridgeFrameWriter,
  DEFAULT_BRIDGE_MAX_PENDING_BYTES,
  DEFAULT_BRIDGE_MAX_PENDING_FRAMES,
  localNodeBridgeEndpoint,
};
export type {
  BridgeFrameWriter,
  LocalBridgeBackpressureOptions,
  LocalBridgeWorkProvider,
};

export interface LocalNodeBridgeOptions {
  configPath: string;
  nodeId: string;
  ownerId: () => string;
  nodeEpoch: () => number | undefined;
  ready: () => boolean;
  connected: () => boolean;
  bindings: () => readonly SessionBinding[];
  runtime: Pick<PartitionRuntime, 'request'>;
  activeTasks?: () => number;
  holdLanMove?: () => Promise<(() => void) | undefined>;
  diagnostics?: () => HostDiagnostics;
  inspect?: (input: {
    logQuery?: string;
    includeLogs?: boolean;
    includeBrowser?: boolean;
    probeChrome?: boolean;
    includeWorkers?: boolean;
  }) => Promise<DesktopLocalInspectResponse>;
  workerSnapshot?: () => Promise<WorkerRuntimeCatalogItem[]>;
  refreshWorkers?: () => Promise<
    WorkerRuntimeCatalogItem[] | { worker_runtimes: WorkerRuntimeCatalogItem[]; workers?: DesktopWorkerProbeItem[] }
  >;
  updateHolding?: () => boolean;
  updateRuntimeSettings?: (patch: {
    worker_runtimes?: WorkerRuntime[];
    tool_approval_model?: string | null;
    runtime_default_modes?: Record<string, string | null>;
    environment?: { key: string; value: string }[];
  }) => Promise<{ worker_runtimes: WorkerRuntimeCatalogItem[]; tool_approval_model: string | null; guardrail?: import('@nano/product-contracts').GuardrailStatus | null; runtime_default_modes?: Record<string, string | null> }>;
  importModels?: (input: {
    providers: unknown[];
    credentials: unknown;
  }) => Promise<{
    imported_providers: string[];
    imported_models: string[];
    provider_name_map: Record<string, string>;
    model_name_map: Record<string, string>;
    default_model: string;
  }>;
  syncAgentKnowledge?: (input: {
    target_agent_id: string;
    custom_knowledge: unknown;
  }) => Promise<{ synced: boolean }>;
  probeAcpWorker?: (
    input: CustomAcpWorkerProbeInput,
  ) => Promise<CustomAcpWorkerProbeResult>;
  upsertAcpWorker?: (
    runtimeId: CustomAcpWorkerRuntime,
    input: CustomAcpWorkerUpsertInput,
  ) => Promise<{
    worker_runtimes: WorkerRuntimeCatalogItem[];
    catalog_item: WorkerRuntimeCatalogItem;
    workers?: DesktopWorkerProbeItem[];
  }>;
  deleteAcpWorker?: (
    runtimeId: CustomAcpWorkerRuntime,
  ) => Promise<{ worker_runtimes: WorkerRuntimeCatalogItem[]; workers?: DesktopWorkerProbeItem[] }>;
  work?: LocalBridgeWorkProvider;
  backpressure?: LocalBridgeBackpressureOptions;
}

/** Same-user local IPC server for Crewden Desktop trajectory streaming and live status reads. */
export class LocalNodeBridge {
  private server?: net.Server;
  private readonly endpoint: string;
  private readonly connections = new Set<Duplex>();

  constructor(private readonly options: LocalNodeBridgeOptions) {
    this.endpoint = localNodeBridgeEndpoint(options.configPath);
  }

  get address(): string {
    return this.endpoint;
  }

  async start(): Promise<void> {
    if (process.platform !== 'win32') {
      await rm(this.endpoint, { force: true });
    }
    const server = net.createServer(socket => this.attachSocket(socket));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.endpoint, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    if (process.platform !== 'win32') {
      await chmod(this.endpoint, 0o600).catch(() => {});
    }
    server.unref();
    this.server = server;
  }

  async close(): Promise<void> {
    for (const socket of this.connections) {
      socket.destroy();
    }
    this.connections.clear();
    if (this.server) {
      const server = this.server;
      this.server = undefined;
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
    if (process.platform !== 'win32') {
      await rm(this.endpoint, { force: true }).catch(() => {});
    }
  }

  /** Attach a local IPC stream (accepted `net.Socket` or test `Duplex`) to this bridge with bounded write backpressure. */
  attachSocket(socket: Duplex): void {
    this.connections.add(socket);
    const activeObservers = new Set<string>();
    const activeWorkObservers = new Map<string, LocalBridgeWorkObserverEntry>();
    let cleanedUp = false;

    const rl = createInterface({ input: socket, crlfDelay: Infinity });
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      writer.clear();
      this.connections.delete(socket);
      rl.close();
      for (const observerId of activeObservers) {
        void this.options.runtime.request('trajectory.close', { observerId }).catch(() => {});
      }
      activeObservers.clear();
      for (const entry of activeWorkObservers.values()) {
        try { entry.unsubscribe(); } catch { /* ignore */ }
      }
      activeWorkObservers.clear();
    };

    const writer = createBridgeFrameWriter(socket, {
      ...this.options.backpressure,
      onOverflow: cleanup,
    });
    const sendFrame = (frame: unknown) => writer.sendFrame(frame);
    const sendChunked = (frame: unknown) => writer.sendChunked(frame);
    const isBackpressured = () => writer.isBackpressured();

    // readline forwards socket errors to its own emitter, including a peer closing during a write.
    rl.on('error', () => socket.destroy());
    rl.on('line', line => {
      if (!line.trim()) return;
      void this.dispatchLine(line, socket, activeObservers, activeWorkObservers, sendFrame, sendChunked, isBackpressured).catch(error => {
        void sendFrame(localBridgeReply('transportError', {
          type: 'bridge_error',
          message: error instanceof Error ? error.message : String(error),
        }));
      });
    });

    socket.once('close', cleanup);
    socket.on('error', () => {});
  }

  private async dispatchLine(
    line: string,
    socket: Duplex,
    activeObservers: Set<string>,
    activeWorkObservers: Map<string, LocalBridgeWorkObserverEntry>,
    sendFrame: (frame: unknown) => Promise<void>,
    sendChunked: (frame: unknown) => Promise<void>,
    isBackpressured: () => boolean,
  ): Promise<void> {
    const raw = JSON.parse(line);
    const rpcId = typeof raw?.id === 'string' ? raw.id : undefined;
    const parsed = localBridgeRequest.safeParse(raw);
    if (!parsed.success) {
      const known = Object.values(localBridgeRequests).some(s => s.shape.method.value === raw?.method);
      await sendFrame(localBridgeReply('failure', {id:rpcId, ok:false, code:known ? 'invalid_params' : 'unknown_method',
        message:known ? 'Invalid local bridge parameters' : 'Unknown local bridge method'}));
      return;
    }
    const msg = parsed.data;
    if (msg.method === localBridgeRequests.holdLanMove.shape.method.value) {
      if (msg.ownerId !== this.options.ownerId()) {
        await sendFrame(localBridgeReply('failure', {id:rpcId, ok:false, code:'foreign_owner', message:'Local node belongs to another owner'}));
        return;
      }
      if (this.options.updateHolding?.()) {
        await sendFrame(localBridgeReply('failure', {id:rpcId, ok:false, code:'node_updating', message:'Node update is currently in progress'}));
        return;
      }
      const activeTasks = this.options.activeTasks?.() ?? 0;
      if (activeTasks > 0) {
        await sendFrame(localBridgeReply('failure', {id:rpcId, ok:false, code:'node_busy', message:`Node has ${activeTasks} active task(s)`}));
        return;
      }
      const release = await this.options.holdLanMove?.();
      if (!release) {
        const code = this.options.updateHolding?.() ? 'node_updating' : 'node_busy';
        await sendFrame(localBridgeReply('failure', {id:rpcId, ok:false, code, message:code === 'node_updating' ? 'Node update is currently in progress' : 'Node is not idle'}));
        return;
      }
      // The host keeps this connection open through stop. Disconnect releases a cancelled move.
      if (socket.destroyed) { release(); return; }
      socket.once('close', release);
      await sendFrame(localBridgeReply('closed',{id:rpcId,ok:true}));
      return;
    }
    if (msg.method === localBridgeRequests.ping.shape.method.value) {
      await sendFrame(localBridgeReply('ping', {
        id: rpcId,
        ok: true,
        result: {
          node_id: this.options.nodeId,
          owner_id: this.options.ownerId(),
          node_epoch: this.options.nodeEpoch() ?? null,
          ready: this.options.ready(),
          connected: this.options.connected(),
          pid: process.pid,
          active_tasks: this.options.activeTasks?.() ?? 0,
        },
      }));
      return;
    }

    if (msg.method === localBridgeRequests.inspect.shape.method.value) {
      if (!msg.ownerId || msg.ownerId !== this.options.ownerId()) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'foreign_owner', message: 'Local node belongs to another owner' }));
        return;
      }
      if (!this.options.inspect) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'unsupported', message: 'Local inspect is unavailable on this node' }));
        return;
      }
      try {
        const result = await this.options.inspect({
          ...(msg.logQuery !== undefined ? { logQuery: msg.logQuery } : {}),
          ...(msg.includeLogs !== undefined ? { includeLogs: msg.includeLogs } : {}),
          ...(msg.includeBrowser !== undefined ? { includeBrowser: msg.includeBrowser } : {}),
          ...(msg.probeChrome !== undefined ? { probeChrome: msg.probeChrome } : {}),
          ...(msg.includeWorkers !== undefined ? { includeWorkers: msg.includeWorkers } : {}),
        });
        await sendFrame(localBridgeReply('inspect', { id: rpcId, ok: true, result }));
      } catch (error) {
        const code =
          error && typeof error === 'object' && 'error_code' in error && typeof (error as { error_code?: unknown }).error_code === 'string'
            ? (error as { error_code: string }).error_code
            : 'local_inspect_failed';
        await sendFrame(localBridgeReply('failure', {
          id: rpcId,
          ok: false,
          code,
          message: error instanceof Error ? error.message : String(error),
        }));
      }
      return;
    }

    if (msg.method === localBridgeRequests.diagnostics.shape.method.value) {
      if (msg.ownerId !== this.options.ownerId() || msg.nodeId !== this.options.nodeId ||
          msg.pid !== process.pid || !this.options.diagnostics) {
        await sendFrame(localBridgeReply('failure', {id:rpcId, ok:false, code:'unavailable', message:'Diagnostics unavailable'}));
        return;
      }
      await sendFrame(localBridgeReply('diagnostics', {id:rpcId, ok:true, result:this.options.diagnostics()}));
      return;
    }

    if (msg.method === localBridgeRequests.workerSnapshot.shape.method.value) {
      if (!msg.ownerId || msg.ownerId !== this.options.ownerId()) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'foreign_owner', message: 'Local node belongs to another owner' }));
        return;
      }
      if (!this.options.workerSnapshot) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'unsupported', message: 'Worker snapshot is unavailable on this node' }));
        return;
      }
      try {
        const workerRuntimes = await this.options.workerSnapshot();
        await sendFrame(localBridgeReply('workerSnapshot', { id: rpcId, ok: true, result: { worker_runtimes: workerRuntimes } }));
      } catch (error) {
        await sendFrame(localBridgeReply('failure', {
          id: rpcId,
          ok: false,
          code: 'worker_snapshot_failed',
          message: error instanceof Error ? error.message : String(error),
        }));
      }
      return;
    }

    if (msg.method === localBridgeRequests.refreshWorkers.shape.method.value) {
      if (!msg.ownerId || msg.ownerId !== this.options.ownerId()) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'foreign_owner', message: 'Local node belongs to another owner' }));
        return;
      }
      if (!this.options.refreshWorkers) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'unsupported', message: 'Worker refresh is unavailable on this node' }));
        return;
      }
      try {
        const refreshed = await this.options.refreshWorkers();
        const result = Array.isArray(refreshed) ? { worker_runtimes: refreshed } : refreshed;
        await sendFrame(localBridgeReply('refreshWorkers', { id: rpcId, ok: true, result }));
      } catch (error) {
        await sendFrame(localBridgeReply('failure', {
          id: rpcId,
          ok: false,
          code: 'worker_refresh_failed',
          message: error instanceof Error ? error.message : String(error),
        }));
      }
      return;
    }

    if (msg.method === localBridgeRequests.updateRuntimeSettings.shape.method.value) {
      if (!msg.ownerId || msg.ownerId !== this.options.ownerId()) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'foreign_owner', message: 'Local node belongs to another owner' }));
        return;
      }
      if (this.options.updateHolding?.()) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'node_updating', message: 'Node update is currently in progress' }));
        return;
      }
      if (!this.options.updateRuntimeSettings) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'unsupported', message: 'Hot runtime settings update is unavailable on this node' }));
        return;
      }
      try {
        const patch = {
          ...(msg.worker_runtimes !== undefined ? { worker_runtimes: msg.worker_runtimes } : {}),
          ...(msg.tool_approval_model !== undefined ? { tool_approval_model: msg.tool_approval_model } : {}),
          ...(msg.runtime_default_modes !== undefined ? { runtime_default_modes: msg.runtime_default_modes } : {}),
          ...(msg.environment !== undefined ? { environment: msg.environment } : {}),
        };
        const result = await this.options.updateRuntimeSettings(patch);
        await sendFrame(localBridgeReply('updateRuntimeSettings', {id:rpcId, ok:true, result}));
      } catch (error) {
        const code =
          error && typeof error === 'object' && 'error_code' in error && typeof (error as { error_code?: unknown }).error_code === 'string'
            ? (error as { error_code: string }).error_code
            : 'runtime_settings_update_failed';
        await sendFrame(localBridgeReply('failure', {
          id: rpcId,
          ok: false,
          code,
          message: error instanceof Error ? error.message : String(error),
        }));
      }
      return;
    }

    if (msg.method === localBridgeRequests.importModels.shape.method.value) {
      if (!msg.ownerId || msg.ownerId !== this.options.ownerId()) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'foreign_owner', message: 'Local node belongs to another owner' }));
        return;
      }
      if (this.options.updateHolding?.()) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'node_busy', message: 'Node update is currently in progress' }));
        return;
      }
      if (!this.options.importModels) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'unsupported', message: 'Hot model import is unavailable on this node' }));
        return;
      }
      try {
        const result = await this.options.importModels({
          providers: msg.providers,
          credentials: msg.credentials,
        });
        await sendFrame(localBridgeReply('importModels', { id: rpcId, ok: true, result }));
      } catch (error) {
        const rawCode =
          error && typeof error === 'object' && 'error_code' in error && typeof (error as { error_code?: unknown }).error_code === 'string'
            ? (error as { error_code: string }).error_code
            : error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
              ? (error as { code: string }).code
              : 'model_import_failed';
        const code = rawCode === 'busy' ? 'node_busy' : rawCode;
        await sendFrame(localBridgeReply('failure', {
          id: rpcId,
          ok: false,
          code,
          message: error instanceof Error ? error.message : String(error),
        }));
      }
      return;
    }

    if (msg.method === localBridgeRequests.syncAgentKnowledge.shape.method.value) {
      if (!msg.ownerId || msg.ownerId !== this.options.ownerId()) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'foreign_owner', message: 'Local node belongs to another owner' }));
        return;
      }
      if (this.options.updateHolding?.()) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'node_busy', message: 'Node update is currently in progress' }));
        return;
      }
      if (!this.options.syncAgentKnowledge) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'unsupported', message: 'Online knowledge sync is unavailable on this node' }));
        return;
      }
      try {
        const result = await this.options.syncAgentKnowledge({
          target_agent_id: msg.target_agent_id,
          custom_knowledge: msg.custom_knowledge,
        });
        await sendFrame(localBridgeReply('syncAgentKnowledge', { id: rpcId, ok: true, result }));
      } catch (error) {
        await sendFrame(localBridgeReply('failure', {
          id: rpcId,
          ok: false,
          code: 'sync_knowledge_failed',
          message: error instanceof Error ? error.message : String(error),
        }));
      }
      return;
    }

    if (msg.method === localBridgeRequests.probeAcpWorker.shape.method.value) {
      if (!msg.ownerId || msg.ownerId !== this.options.ownerId()) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'foreign_owner', message: 'Local node belongs to another owner' }));
        return;
      }
      if (!this.options.probeAcpWorker) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'unsupported', message: 'Custom ACP worker probe is unavailable on this node' }));
        return;
      }
      try {
        const probe = await this.options.probeAcpWorker({
          runtime_id: msg.runtime_id,
          command: msg.command,
          args: msg.args,
          mode: msg.mode,
          env_updates: msg.env_updates,
        });
        await sendFrame(localBridgeReply('probeAcpWorker', { id: rpcId, ok: true, result: { probe } }));
      } catch (error) {
        const code =
          error && typeof error === 'object' && 'error_code' in error && typeof (error as { error_code?: unknown }).error_code === 'string'
            ? (error as { error_code: string }).error_code
            : 'acp_worker_probe_failed';
        await sendFrame(localBridgeReply('failure', {
          id: rpcId,
          ok: false,
          code,
          message: error instanceof Error ? error.message : String(error),
        }));
      }
      return;
    }

    if (msg.method === localBridgeRequests.upsertAcpWorker.shape.method.value) {
      if (!msg.ownerId || msg.ownerId !== this.options.ownerId()) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'foreign_owner', message: 'Local node belongs to another owner' }));
        return;
      }
      if (this.options.updateHolding?.()) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'node_updating', message: 'Node update is currently in progress' }));
        return;
      }
      if (!this.options.upsertAcpWorker) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'unsupported', message: 'Custom ACP worker management is unavailable on this node' }));
        return;
      }
      try {
        const result = await this.options.upsertAcpWorker(msg.runtime_id, {
          display_name: msg.display_name,
          command: msg.command,
          args: msg.args,
          mode: msg.mode,
          env_updates: msg.env_updates,
          enable: msg.enable,
          skip_probe: msg.skip_probe,
          draft_probe_outcome: msg.draft_probe_outcome,
          draft_probe_detail: msg.draft_probe_detail,
        });
        await sendFrame(localBridgeReply('upsertAcpWorker', { id: rpcId, ok: true, result }));
      } catch (error) {
        const code =
          error && typeof error === 'object' && 'error_code' in error && typeof (error as { error_code?: unknown }).error_code === 'string'
            ? (error as { error_code: string }).error_code
            : 'acp_worker_upsert_failed';
        await sendFrame(localBridgeReply('failure', {
          id: rpcId,
          ok: false,
          code,
          message: error instanceof Error ? error.message : String(error),
        }));
      }
      return;
    }

    if (msg.method === localBridgeRequests.deleteAcpWorker.shape.method.value) {
      if (!msg.ownerId || msg.ownerId !== this.options.ownerId()) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'foreign_owner', message: 'Local node belongs to another owner' }));
        return;
      }
      if (this.options.updateHolding?.()) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'node_updating', message: 'Node update is currently in progress' }));
        return;
      }
      if (!this.options.deleteAcpWorker) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'unsupported', message: 'Custom ACP worker management is unavailable on this node' }));
        return;
      }
      try {
        const result = await this.options.deleteAcpWorker(msg.runtime_id);
        await sendFrame(localBridgeReply('deleteAcpWorker', { id: rpcId, ok: true, result }));
      } catch (error) {
        const code =
          error && typeof error === 'object' && 'error_code' in error && typeof (error as { error_code?: unknown }).error_code === 'string'
            ? (error as { error_code: string }).error_code
            : 'acp_worker_delete_failed';
        await sendFrame(localBridgeReply('failure', {
          id: rpcId,
          ok: false,
          code,
          message: error instanceof Error ? error.message : String(error),
        }));
      }
      return;
    }

    const streamCtx: LocalBridgeStreamContext = {
      nodeId: this.options.nodeId,
      ownerId: this.options.ownerId,
      nodeEpoch: this.options.nodeEpoch,
      bindings: this.options.bindings,
      runtime: this.options.runtime,
      work: this.options.work,
      activeObservers,
      activeWorkObservers,
      sendFrame,
      sendChunked,
      isBackpressured,
      rpcId,
    };

    if (msg.method === localBridgeRequests.prepare.shape.method.value) {
      await handleTrajectoryPrepare(msg, streamCtx);
      return;
    }

    if (msg.method === localBridgeRequests.attachmentSources.shape.method.value) {
      await handleTrajectoryAttachmentSources(msg, streamCtx);
      return;
    }

    if (msg.method === localBridgeRequests.request.shape.method.value) {
      await handleTrajectoryRequest(msg, streamCtx);
      return;
    }

    if (msg.method === localBridgeRequests.close.shape.method.value) {
      await handleTrajectoryClose(msg, streamCtx);
      return;
    }

    if (msg.method === localBridgeRequests.workCheck.shape.method.value) {
      await handleWorkCheck(msg, streamCtx);
      return;
    }

    if (msg.method === localBridgeRequests.workPrepare.shape.method.value) {
      await handleWorkPrepare(msg, streamCtx);
      return;
    }

    if (msg.method === localBridgeRequests.workRequest.shape.method.value) {
      await handleWorkRequest(msg, streamCtx);
      return;
    }

    if (msg.method === localBridgeRequests.workClose.shape.method.value) {
      await handleWorkClose(msg, streamCtx);
      return;
    }

    msg satisfies never;
  }
}
