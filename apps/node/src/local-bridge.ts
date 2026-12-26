import net from 'node:net';
import { type HostDiagnostics, localBridgeReply, localBridgeRequest, localBridgeRequests } from '@nano/product-contracts/desktop-local-wire';
import { chmod, rm } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import {
  encodeTrajectoryValue,
  type CustomAcpWorkerProbeInput,
  type CustomAcpWorkerProbeResult,
  type CustomAcpWorkerRuntime,
  type CustomAcpWorkerUpsertInput,
  type SessionBinding,
  type TrajectoryScope,
  type WorkerRuntime,
  type WorkerRuntimeCatalogItem,
} from '@nano/product-contracts';
import type { WorkItem, WorkTurnPage, WorkView } from '@nano/product-contracts/im-work-http';
import { localNodeBridgeEndpoint } from './platform-io.js';
import type { PartitionRuntime } from './runtime-partitions.js';

const toJsonValue = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

export { localNodeBridgeEndpoint };

export interface LocalBridgeWorkProvider {
  check(agentId: string, ownerId: string): { available: boolean; node_id: string; main_session_id?: string | null };
  snapshot(agentId: string, ownerId: string): WorkView | null;
  turns(
    agentId: string,
    ownerId: string,
    params: { sessionId: string; beforeTurn?: string; beforeSeq?: number; limit?: number },
  ): WorkTurnPage | null;
  item(
    agentId: string,
    ownerId: string,
    params: { sessionId: string; turnId: string; itemId: string },
  ): WorkItem | null;
  subscribe(observerId: string, agentId: string, send: (event: unknown) => void): () => void;
}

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
  workerSnapshot?: () => Promise<WorkerRuntimeCatalogItem[]>;
  refreshWorkers?: () => Promise<WorkerRuntimeCatalogItem[]>;
  updateHolding?: () => boolean;
  updateRuntimeSettings?: (patch: {
    worker_runtimes?: WorkerRuntime[];
    tool_approval_model?: string | null;
  }) => Promise<{ worker_runtimes: WorkerRuntimeCatalogItem[]; tool_approval_model: string | null; guardrail?: import('@nano/product-contracts').GuardrailStatus | null }>;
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
  ) => Promise<{ worker_runtimes: WorkerRuntimeCatalogItem[]; catalog_item: WorkerRuntimeCatalogItem }>;
  deleteAcpWorker?: (
    runtimeId: CustomAcpWorkerRuntime,
  ) => Promise<{ worker_runtimes: WorkerRuntimeCatalogItem[] }>;
  work?: LocalBridgeWorkProvider;
}

/** Same-user local IPC server for Crewden Desktop trajectory streaming and live status reads. */
export class LocalNodeBridge {
  private server?: net.Server;
  private readonly endpoint: string;
  private readonly connections = new Set<net.Socket>();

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
    const server = net.createServer(socket => this.handleConnection(socket));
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

  private handleConnection(socket: net.Socket): void {
    this.connections.add(socket);
    const activeObservers = new Set<string>();
    const activeWorkObservers = new Map<string, { agentId: string; ownerId: string; unsubscribe: () => void }>();
    let writeChain = Promise.resolve();
    const sendFrame = (frame: unknown): Promise<void> => {
      writeChain = writeChain.then(
        () =>
          new Promise<void>((resolve, reject) => {
            if (socket.destroyed || !socket.writable) {
              resolve();
              return;
            }
            socket.write(JSON.stringify(frame) + '\n', error => (error ? reject(error) : resolve()));
          }),
      ).catch(() => {});
      return writeChain;
    };

    const sendChunked = async (frame: unknown): Promise<void> => {
      for (const part of encodeTrajectoryValue(frame)) {
        if (socket.destroyed || !socket.writable) return;
        await sendFrame(part);
      }
    };

    const rl = createInterface({ input: socket, crlfDelay: Infinity });
    // readline forwards socket errors to its own emitter, including a peer closing during a write.
    rl.on('error', () => socket.destroy());
    rl.on('line', line => {
      if (!line.trim()) return;
      void this.dispatchLine(line, socket, activeObservers, activeWorkObservers, sendFrame, sendChunked).catch(error => {
        void sendFrame(localBridgeReply('transportError', {
          type: 'bridge_error',
          message: error instanceof Error ? error.message : String(error),
        }));
      });
    });

    const cleanup = () => {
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
    socket.once('close', cleanup);
    socket.on('error', () => {});
  }

  private async dispatchLine(
    line: string,
    socket: net.Socket,
    activeObservers: Set<string>,
    activeWorkObservers: Map<string, { agentId: string; ownerId: string; unsubscribe: () => void }>,
    sendFrame: (frame: unknown) => Promise<void>,
    sendChunked: (frame: unknown) => Promise<void>,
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
        const workerRuntimes = await this.options.refreshWorkers();
        await sendFrame(localBridgeReply('refreshWorkers', {id:rpcId, ok:true, result:{worker_runtimes:workerRuntimes}}));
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
          ...(msg.worker_runtimes !== undefined ? {worker_runtimes:msg.worker_runtimes} : {}),
          ...(msg.tool_approval_model !== undefined ? {tool_approval_model:msg.tool_approval_model} : {}),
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

    if (msg.method === localBridgeRequests.prepare.shape.method.value) {
      const {observerId, agentId, sessionId, ownerId, nodeEpoch} = msg;
      if (ownerId !== this.options.ownerId()) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'foreign_owner', message: 'Local node belongs to another owner' }));
        return;
      }
      const currentEpoch = this.options.nodeEpoch();
      if (nodeEpoch !== undefined && currentEpoch !== undefined && nodeEpoch !== currentEpoch) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'epoch_mismatch', message: 'Node binding epoch changed' }));
        return;
      }
      const agentBindings = this.options
        .bindings()
        .filter(item => item.agentId === agentId && item.ownerId === ownerId);
      const exactBinding = agentBindings.find(
        item => item.sessionId === sessionId
          && (item.conversationId === `global:${agentId}` || item.conversationId === `history:${sessionId}`),
      );
      const activeBinding = agentBindings.find(item => item.conversationId === `global:${agentId}`);
      const historyBindings = agentBindings.filter(item => item.conversationId === `history:${item.sessionId}`);
      const candidates = exactBinding
        ? [exactBinding]
        : [
            ...(activeBinding ? [activeBinding] : []),
            ...historyBindings.reverse(),
          ];
      if (candidates.length === 0) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'not_found', message: '该执行不可访问' }));
        return;
      }
      let prepared: unknown;
      let lastError: unknown;
      for (const candidate of candidates) {
        const scope: TrajectoryScope = {
          observerId,
          rootAgentId: agentId,
          rootSessionId: candidate.sessionId,
          sessionId,
          ownerId,
          nodeId: this.options.nodeId,
          nodeEpoch: currentEpoch ?? nodeEpoch ?? 0,
        };
        try {
          prepared = await this.options.runtime.request('trajectory.prepare', scope);
          lastError = undefined;
          break;
        } catch (error) {
          lastError = error;
        }
      }
      if (!lastError) {
        activeObservers.add(observerId);
        await sendChunked(localBridgeReply('ready', { type: 'ready', observerId, ...(prepared as object) }));
      } else {
        await sendFrame(localBridgeReply('failed', {
          type: 'failed',
          observerId,
          message: lastError instanceof Error ? lastError.message : String(lastError),
        }));
      }
      return;
    }

    if (msg.method === localBridgeRequests.attachmentSources.shape.method.value) {
      const {observerId} = msg;
      if (!observerId || !activeObservers.has(observerId)) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'invalid_observer', message: 'Observer not active' }));
        return;
      }
      try {
        const raw = await this.options.runtime.request(
          'trajectory.call' as Parameters<PartitionRuntime['request']>[0],
          {
            observerId,
            method: 'trajectory/attachment-source',
            params: msg.params,
          } as never,
        );
        const sources = (raw as { value?: { sources?: unknown[] } } | null)?.value?.sources ?? [];
        await sendFrame(localBridgeReply('sources', {
          id: rpcId,
          ok: true,
          sources: Array.isArray(sources) ? sources : [],
        }));
      } catch (error) {
        await sendFrame(localBridgeReply('failure', {
          id: rpcId,
          ok: false,
          code: 'attachment_source_failed',
          message: error instanceof Error ? error.message : String(error),
        }));
      }
      return;
    }

    if (msg.method === localBridgeRequests.request.shape.method.value) {
      const {observerId} = msg;
      const {request} = msg;
      if (!activeObservers.has(observerId)) {
        await sendFrame(localBridgeReply('failure', {id:rpcId, ok:false, code:'invalid_observer', message:'Observer not active'}));
        return;
      }
      const reqType = request.type;
      const reqMethod = 'method' in request ? request.method : undefined;
      if (
        ['call', 'open'].includes(reqType) &&
        ![
          'trajectory/runs',
          'session/list',
          'session/page',
          'session/projections',
          'session/attachment',
          'session/control',
          'session/follow',
          'toolResults/watch',
        ].includes(reqMethod ?? '')
      ) {
        await sendChunked(localBridgeReply('error', {
          type: 'error',
          observerId,
          requestId: request.requestId,
          code: 'read_only',
          message: '只允许读取原生轨迹',
        }));
        return;
      }
      if (reqType === 'call' && reqMethod === 'session/attachment' && msg.hostAttachmentAuthorized !== true) {
        await sendChunked(localBridgeReply('error', {
          type: 'error',
          observerId,
          requestId: request.requestId,
          code: 'attachment_forbidden',
          message: '无法验证附件访问权限',
        }));
        return;
      }
      try {
        const value = await this.options.runtime.request(
          `trajectory.${reqType}` as Parameters<PartitionRuntime['request']>[0],
          {
            observerId,
            method: reqMethod,
            params: 'params' in request ? request.params : undefined,
            streamId: 'streamId' in request ? request.streamId : undefined,
            ...(reqType === 'open' && request.initialBatch === true ? { initialBatch: true } : {}),
            ...(reqMethod === 'session/attachment' && msg.hostAttachmentAuthorized === true
              ? { attachmentAuthorized: true }
              : {}),
          } as never,
        );
        await sendChunked(localBridgeReply('result', {
          type: 'result',
          observerId,
          requestId: request.requestId,
          value,
        }));
      } catch (error) {
        await sendChunked(localBridgeReply('error', {
          type: 'error',
          observerId,
          requestId: request.requestId,
          code: String(error).includes('generation_changed') ? 'generation_changed' : 'trajectory_read_failed',
          message: error instanceof Error ? error.message : String(error),
        }));
      }
      return;
    }

    if (msg.method === localBridgeRequests.close.shape.method.value) {
      const {observerId} = msg;
      if (observerId && activeObservers.delete(observerId)) {
        await this.options.runtime.request('trajectory.close', { observerId }).catch(() => {});
      }
      await sendFrame(localBridgeReply('closed', { id: rpcId, ok: true }));
      return;
    }

    if (msg.method === localBridgeRequests.workCheck.shape.method.value) {
      if (msg.ownerId !== this.options.ownerId()) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'foreign_owner', message: 'Local node belongs to another owner' }));
        return;
      }
      const result = this.options.work
        ? this.options.work.check(msg.agentId, msg.ownerId)
        : { available: false, node_id: this.options.nodeId, main_session_id: null };
      await sendFrame(localBridgeReply('workCheck', { id: rpcId, type: 'work_check', ok: true, result }));
      return;
    }

    if (msg.method === localBridgeRequests.workPrepare.shape.method.value) {
      const { observerId, agentId, ownerId } = msg;
      if (ownerId !== this.options.ownerId()) {
        await sendFrame(localBridgeReply('failure', { id: rpcId, ok: false, code: 'foreign_owner', message: 'Local node belongs to another owner' }));
        return;
      }
      if (!this.options.work) {
        await sendFrame(localBridgeReply('workError', { type: 'work_error', observerId, code: 'unsupported', message: 'Local work stream is unavailable on this node' }));
        return;
      }
      const check = this.options.work.check(agentId, ownerId);
      const snapshot = check.available ? this.options.work.snapshot(agentId, ownerId) : null;
      if (!check.available || !snapshot) {
        await sendFrame(localBridgeReply('workError', { type: 'work_error', observerId, code: 'not_found', message: '该助手工作记录在当前本机节点不可访问' }));
        return;
      }
      const previous = activeWorkObservers.get(observerId);
      if (previous) {
        previous.unsubscribe();
        activeWorkObservers.delete(observerId);
      }
      const unsubscribe = this.options.work.subscribe(observerId, agentId, event => {
        void sendChunked(localBridgeReply('workEvent', { type: 'work_event', observerId, event: toJsonValue(event) }));
      });
      activeWorkObservers.set(observerId, { agentId, ownerId, unsubscribe });
      await sendChunked(localBridgeReply('workReady', { type: 'work_ready', observerId, snapshot: toJsonValue(snapshot) }));
      return;
    }

    if (msg.method === localBridgeRequests.workRequest.shape.method.value) {
      const { observerId, requestId, action, sessionId, turnId, itemId, beforeTurn, beforeSeq, limit } = msg;
      const entry = activeWorkObservers.get(observerId);
      if (!entry || !this.options.work) {
        await sendFrame(localBridgeReply('workError', { type: 'work_error', observerId, requestId, code: 'invalid_observer', message: 'Work observer not active' }));
        return;
      }
      try {
        if (action === 'turns') {
          if (!sessionId) {
            await sendFrame(localBridgeReply('workError', { type: 'work_error', observerId, requestId, code: 'invalid_params', message: 'sessionId is required' }));
            return;
          }
          const value = this.options.work.turns(entry.agentId, entry.ownerId, { sessionId, beforeTurn, beforeSeq, limit });
          if (!value) {
            await sendFrame(localBridgeReply('workError', { type: 'work_error', observerId, requestId, code: 'not_found', message: '未找到对应执行记录' }));
            return;
          }
          await sendChunked(localBridgeReply('workResult', { type: 'work_result', observerId, requestId, value: toJsonValue(value) }));
          return;
        }
        if (action === 'item') {
          if (!sessionId || !turnId || !itemId) {
            await sendFrame(localBridgeReply('workError', { type: 'work_error', observerId, requestId, code: 'invalid_params', message: 'sessionId, turnId, and itemId are required' }));
            return;
          }
          const value = this.options.work.item(entry.agentId, entry.ownerId, { sessionId, turnId, itemId });
          if (!value) {
            await sendFrame(localBridgeReply('workError', { type: 'work_error', observerId, requestId, code: 'not_found', message: '未找到对应条目详情' }));
            return;
          }
          await sendChunked(localBridgeReply('workResult', { type: 'work_result', observerId, requestId, value: toJsonValue(value) }));
          return;
        }
      } catch (error) {
        await sendFrame(localBridgeReply('workError', {
          type: 'work_error',
          observerId,
          requestId,
          code: 'work_read_failed',
          message: error instanceof Error ? error.message : String(error),
        }));
      }
      return;
    }

    if (msg.method === localBridgeRequests.workClose.shape.method.value) {
      const { observerId } = msg;
      const entry = activeWorkObservers.get(observerId);
      if (entry) {
        entry.unsubscribe();
        activeWorkObservers.delete(observerId);
      }
      await sendFrame(localBridgeReply('closed', { id: rpcId, ok: true }));
      return;
    }

    msg satisfies never;
  }
}
