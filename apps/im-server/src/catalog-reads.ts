import {inspectionTimeouts, type WorkerRuntimeCatalogItem} from '@nano/product-contracts';
import type {WireLiveModels} from '@nano/product-contracts/im-control-http';
import {randomUUID} from 'node:crypto';
import type {ImContext} from './context.js';
import type {NodeCapabilities} from '@nano/product-contracts/node-rpc';

/** Scope confirmed candidates to the exact authenticated binding and saved configuration. */
export interface CatalogScope {
  owner_id: string;
  node_id: string;
  agent_id?: string;
  node_epoch: number;
  workspace_root?: string | null;
  profile_version?: number;
  connection: {managedWindows?: boolean};
}
export interface CatalogRead {
  capabilities: NodeCapabilities;
  captured_at: string;
  current(): boolean;
}
interface Slot {
  scope: CatalogScope;
  result?: CatalogRead;
  capturedAt?: number;
  failure?: {error: unknown; retryAt: number};
  pending?: Promise<CatalogRead>;
  abort?: AbortController;
  requestId?: string;
}
const slotKey = (scope: CatalogScope) => JSON.stringify([scope.owner_id,scope.node_id,scope.agent_id ?? null,1]);
const sameScope = (left: CatalogScope, right: CatalogScope) =>
  left.connection === right.connection && left.node_epoch === right.node_epoch &&
  left.workspace_root === right.workspace_root && left.profile_version === right.profile_version;
const freshResult = (slot?: Slot) =>
  slot?.capturedAt !== undefined && Date.now() - slot.capturedAt < 300000 ? slot.result : undefined;
const unavailable = () => Object.assign(new Error('Catalog read superseded'), {statusCode:503});

interface ModelsSlot {
  connection: object;
  result?: WireLiveModels;
  capturedAt?: number;
  pending?: Promise<WireLiveModels>;
}
const freshModels = (slot?: ModelsSlot) =>
  slot?.capturedAt !== undefined && Date.now() - slot.capturedAt < 300000 ? slot.result : undefined;

/** Own bounded, memory-only candidates and refreshes independently of configuration writes. */
export class CatalogReads {
  private readonly slots = new Map<string, Slot>();
  private readonly modelSlots = new Map<string, ModelsSlot>();
  private readonly lastWorkerRuntimes = new Map<string, { connection: object; items: WorkerRuntimeCatalogItem[] }>();
  private readonly modelRevisions = new WeakMap<object, string>();
  private active = 0;

  /** The setup response and the change notification can observe the same commit in either order. */
  observeModelRevision(connection: {node_id: string}, revision: string): void {
    if (this.modelRevisions.get(connection) === revision) return;
    this.modelRevisions.set(connection, revision);
    this.invalidateNode(connection.node_id);
  }

  /** Invalidate delivered results and cancel waiters before a changed catalog can be read. */
  invalidateNode(nodeId: string): void {
    this.modelSlots.delete(nodeId);
    this.lastWorkerRuntimes.delete(nodeId);
    for (const [key, slot] of this.slots) if (slot.scope.node_id === nodeId) {
      this.slots.delete(key);
      slot.abort?.abort(unavailable());
    }
  }

  /** Invalidate a single Agent and any sibling Agents sharing the same workspace root on that node. */
  invalidateAgentScope(nodeId: string, agentId: string, workspaceRoot?: string | null): void {
    for (const [key, slot] of this.slots) {
      if (slot.scope.node_id !== nodeId) continue;
      const matchesAgent = slot.scope.agent_id === agentId;
      const matchesWorkspace = Boolean(workspaceRoot && slot.scope.workspace_root === workspaceRoot);
      if (matchesAgent || matchesWorkspace) {
        this.slots.delete(key);
        slot.abort?.abort(unavailable());
      }
    }
  }

  /** Read a cached pure-memory node model catalog for this connection without starting an RPC. */
  peekModels(nodeId: string, connection: object): WireLiveModels | undefined {
    const slot = this.modelSlots.get(nodeId);
    return slot && slot.connection === connection ? freshModels(slot) : undefined;
  }

  /** Read cached worker/main runtime catalog entries from model cache, fresh capability slots, or last-known connection snapshot. */
  peekWorkerRuntimes(nodeId: string, connection: object): WorkerRuntimeCatalogItem[] | undefined {
    const models = this.peekModels(nodeId, connection);
    const fromModels = (models?.main_runtimes ?? models?.worker_runtimes) as WorkerRuntimeCatalogItem[] | undefined;
    if (fromModels && fromModels.length > 0) return fromModels;
    for (const slot of this.slots.values()) {
      if (slot.scope.node_id !== nodeId || slot.scope.connection !== connection) continue;
      const fresh = freshResult(slot);
      const list = (fresh?.capabilities.main_runtimes ?? fresh?.capabilities.worker_runtimes) as WorkerRuntimeCatalogItem[] | undefined;
      if (list && list.length > 0) return list;
    }
    const retained = this.lastWorkerRuntimes.get(nodeId);
    if (retained && retained.connection === connection && retained.items.length > 0) return retained.items;
    return fromModels;
  }

  /** Record a fresh node model catalog snapshot observed from either `node.models.catalog` or a full catalog read. */
  recordModels(nodeId: string, connection: object, models: WireLiveModels): void {
    this.modelSlots.set(nodeId, { connection, result: models, capturedAt: Date.now() });
    const list = (models.main_runtimes ?? models.worker_runtimes) as WorkerRuntimeCatalogItem[] | undefined;
    if (list && list.length > 0) this.lastWorkerRuntimes.set(nodeId, { connection, items: list });
  }

  /** Reuse or load the lightweight pure-memory node model catalog with a short 3-second deadline. */
  readModels(nodeId: string, connection: object, load: () => Promise<WireLiveModels>): Promise<WireLiveModels> {
    let slot = this.modelSlots.get(nodeId);
    if (slot && slot.connection !== connection) {
      this.modelSlots.delete(nodeId);
      slot = undefined;
    }
    const cached = freshModels(slot);
    if (cached) return Promise.resolve(cached);
    if (slot?.pending) return slot.pending;
    const entry: ModelsSlot = slot ?? { connection };
    this.modelSlots.set(nodeId, entry);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('Model catalog timeout'), { statusCode: 504 })), 3_000);
    });
    const pending = Promise.race([load(), timeout]).then(models => {
      if (this.modelSlots.get(nodeId) === entry) {
        entry.result = models;
        entry.capturedAt = Date.now();
        const list = (models.main_runtimes ?? models.worker_runtimes) as WorkerRuntimeCatalogItem[] | undefined;
        if (list && list.length > 0) this.lastWorkerRuntimes.set(nodeId, { connection, items: list });
      }
      return models;
    }).finally(() => {
      if (timer) clearTimeout(timer);
      entry.pending = undefined;
    });
    entry.pending = pending;
    return pending;
  }

  /** Read an already confirmed catalog without starting or waiting for a Gateway inspection. */
  peek(scope: CatalogScope): CatalogRead | undefined {
    const slot = this.slots.get(slotKey(scope));
    return slot && sameScope(slot.scope, scope) ? freshResult(slot) : undefined;
  }

  /** Reuse a confirmed value for five minutes or join one deadline-bounded refresh.
   *
   * Args:
   *   scope: Authenticated identity and current committed configuration.
   *   load: Fresh inspection which receives the refresh owner's cancellation signal.
   * Returns:
   *   Candidates, their original capture time and a fence for final response/snapshot writes.
   */
  read(scope: CatalogScope, load: (signal: AbortSignal, requestId: string) => Promise<NodeCapabilities>): Promise<CatalogRead> {
    const key = slotKey(scope);
    let slot = this.slots.get(key);
    if (slot && !sameScope(slot.scope, scope)) {
      this.slots.delete(key);
      slot.abort?.abort(unavailable());
      slot = undefined;
    }
    if (!slot) {
      if (this.slots.size >= 256) {
        const victim = [...this.slots].find(([, value]) => !value.pending);
        if (!victim) return Promise.reject(Object.assign(new Error('Catalog refresh capacity reached'), {statusCode:503}));
        this.slots.delete(victim[0]);
      }
      slot = {scope};
    }
    this.slots.delete(key);
    this.slots.set(key,slot);
    const entry = slot, current = () => this.slots.get(key) === entry;
    const cached = freshResult(entry);
    if (cached) return Promise.resolve(cached);
    if (entry.pending) return entry.pending;
    if (entry.failure && Date.now() < entry.failure.retryAt) return Promise.reject(entry.failure.error);
    const controller = new AbortController(), started = Date.now();
    entry.abort = controller;
    entry.requestId = randomUUID();
    this.active++;
    this.metric('start', 0, entry);
    let abort!: () => void;
    const canceled = new Promise<never>((_resolve,reject) => {
      abort = () => reject(controller.signal.reason ?? unavailable());
      controller.signal.addEventListener('abort',abort,{once:true});
    });
    const timeoutMs = inspectionTimeouts(scope.connection.managedWindows === true, !scope.agent_id).rpcMs;
    const timer = setTimeout(() => controller.abort(Object.assign(new Error('Catalog response timeout'), {statusCode:504})),timeoutMs);
    // A loader may fail synchronously or ignore abort; neither may retain this slot's waiter.
    let loaded: Promise<NodeCapabilities>;
    try { loaded = load(controller.signal,entry.requestId); } catch (error) { loaded = Promise.reject(error); }
    entry.pending = Promise.race([loaded,canceled]).then(capabilities => {
      if (!current()) throw unavailable();
      entry.capturedAt = Date.now();
      entry.failure = undefined;
      entry.result = {capabilities,captured_at:new Date(entry.capturedAt).toISOString(),current};
      const capRuntimes = (capabilities.main_runtimes ?? capabilities.worker_runtimes) as WorkerRuntimeCatalogItem[] | undefined;
      if (capRuntimes && capRuntimes.length > 0) {
        this.lastWorkerRuntimes.set(scope.node_id, { connection: scope.connection, items: capRuntimes });
      }
      this.metric('success',Date.now()-started,entry);
      return entry.result;
    }).catch(error => {
      if (current()) entry.failure = {error,retryAt:Date.now()+1000};
      this.metric((error as {statusCode?:number})?.statusCode === 504 ? 'timeout' : controller.signal.aborted ? 'cancelled' : 'failed',Date.now()-started,entry);
      throw error;
    }).finally(() => {
      clearTimeout(timer);
      controller.signal.removeEventListener('abort',abort);
      entry.pending = undefined;
      entry.abort = undefined;
      this.active--;
      this.metric('settled',Date.now()-started,entry);
    });
    return entry.pending;
  }

  private metric(result: string, duration: number, slot: Slot): void {
    console.info(JSON.stringify({event:'catalog_refresh',request_id:slot.requestId,result,duration_ms:duration,active_catalog_refreshes:this.active,
      stale_age_ms:slot.capturedAt === undefined ? null : Date.now()-slot.capturedAt}));
  }
}
const contexts = new WeakMap<ImContext,CatalogReads>();
/** Share refresh ownership across routes and authenticated Gateway invalidation events. */
export function catalogReads(ctx: ImContext): CatalogReads {
  let reads = contexts.get(ctx);
  if (!reads) { reads = new CatalogReads(); contexts.set(ctx,reads); }
  return reads;
}

/** Hydrate cold/invalidated online node runtime catalogs once per node via pure-memory `node.models.catalog`. */
export async function hydrateOnlineNodeWorkerRuntimes(
  ctx: ImContext,
  nodeIds: Iterable<string | null | undefined>,
): Promise<void> {
  const reads = catalogReads(ctx);
  const coldNodeIds = new Set<string>();
  for (const rawId of nodeIds) {
    if (!rawId) continue;
    const nodeId = String(rawId);
    const conn = ctx.gateway.nodes.get(nodeId);
    if (conn && !reads.peekWorkerRuntimes(nodeId, conn)) coldNodeIds.add(nodeId);
  }
  if (coldNodeIds.size === 0) return;
  await Promise.allSettled([...coldNodeIds].map(async (nodeId) => {
    const conn = ctx.gateway.nodes.get(nodeId);
    if (!conn) return;
    await reads.readModels(nodeId, conn, async () => {
      const response = await ctx.gateway.request(nodeId, 'node.models.catalog', {});
      if (!response || !Array.isArray(response.models)) throw new Error('Node model catalog is unavailable');
      return {
        platform_default_model: typeof response.platform_default_model === 'string' ? response.platform_default_model : null,
        ...(response.tool_approval_model !== undefined ? { tool_approval_model: response.tool_approval_model } : {}),
        ...(response.guardrail !== undefined ? { guardrail: response.guardrail } : {}),
        models: response.models,
        ...(Array.isArray(response.worker_runtimes) ? { worker_runtimes: response.worker_runtimes } : {}),
      } as WireLiveModels;
    });
  }));
}
