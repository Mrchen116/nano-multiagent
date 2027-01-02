import {inspectionTimeouts} from '@nano/product-contracts';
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
  failure?: {error: unknown; retryAt: number; count: number};
  pending?: Promise<CatalogRead>;
  abort?: AbortController;
  requestId?: string;
}
/** Initial negative-cache retry cooldown after a transient catalog failure.
 *
 * Kept strictly below the Web/iOS first automatic timeout retry delay (3_000ms) so the
 * 3s and 8s automatic retries penetrate (`2s -> 4s -> 8s -> 10s`) while rapid storms stay bounded.
 */
export const CATALOG_FAILURE_COOLDOWN_MS = 2_000;
/** Bounded exponential backoff cap for consecutive catalog failures on the same slot. */
export const CATALOG_FAILURE_MAX_COOLDOWN_MS = 10_000;

const slotKey = (scope: CatalogScope) => JSON.stringify([scope.owner_id,scope.node_id,scope.agent_id ?? null,1]);
const sameScope = (left: CatalogScope, right: CatalogScope) =>
  left.owner_id === right.owner_id &&
  left.node_id === right.node_id &&
  left.agent_id === right.agent_id &&
  left.node_epoch === right.node_epoch &&
  left.workspace_root === right.workspace_root &&
  left.profile_version === right.profile_version &&
  Boolean(left.connection.managedWindows) === Boolean(right.connection.managedWindows);
const freshResult = (slot?: Slot) =>
  slot?.capturedAt !== undefined && Date.now() - slot.capturedAt < 300000 ? slot.result : undefined;
const unavailable = () => Object.assign(new Error('Catalog read superseded'), {statusCode:503, code:'catalog_superseded'});

type ModelsConnection = { owner_id?: string; node_epoch?: number; managedWindows?: boolean };
interface ModelsSlot {
  connection: ModelsConnection;
  result?: WireLiveModels;
  capturedAt?: number;
  pending?: Promise<WireLiveModels>;
}
const sameModelsBinding = (left: ModelsConnection, right: ModelsConnection) => {
  if (left === right) return true;
  return (
    typeof left.node_epoch === 'number' &&
    left.node_epoch === right.node_epoch &&
    left.owner_id !== undefined &&
    left.owner_id === right.owner_id &&
    Boolean(left.managedWindows) === Boolean(right.managedWindows)
  );
};
const freshModels = (slot?: ModelsSlot) =>
  slot?.capturedAt !== undefined && Date.now() - slot.capturedAt < 300000 ? slot.result : undefined;

interface ObservedModelRevision {
  owner_id?: string;
  node_epoch?: number;
  revision: string;
  boot_id?: string;
  capabilities_revision?: number;
  version?: string;
}

export interface NodeRegistrationCacheKey {
  modelRevision?: string;
  bootId?: string;
  capabilitiesRevision?: number;
  version?: string;
}

function errorDiagnostics(error: unknown): { statusCode: number | null; errorCode: string | null } {
  if (!error || typeof error !== 'object') return { statusCode: null, errorCode: null };
  const record = error as { statusCode?: unknown; code?: unknown; detail?: unknown };
  const statusCode = typeof record.statusCode === 'number' ? record.statusCode : null;
  let errorCode: string | null = null;
  if (typeof record.code === 'string' && record.code) {
    errorCode = record.code;
  } else if (record.detail && typeof record.detail === 'object') {
    const detailCode = (record.detail as { code?: unknown }).code;
    if (typeof detailCode === 'string' && detailCode) errorCode = detailCode;
  }
  return { statusCode, errorCode };
}

/** Own bounded, memory-only candidates and refreshes independently of configuration writes. */
export class CatalogReads {
  private readonly slots = new Map<string, Slot>();
  private readonly modelSlots = new Map<string, ModelsSlot>();
  private readonly modelRevisions = new Map<string, ObservedModelRevision>();
  private active = 0;

  /** The setup response and the change notification can observe the same commit in either order.
   *
   * Tracks revisions by node binding `(node_id, owner_id, node_epoch)` so transient WebSocket
   * reconnects with an unchanged revision keep warm read-only catalogs intact.
   *
   * Returns:
   *   True when the revision changed (or was unobserved for this binding) and invalidated node slots.
   */
  observeModelRevision(
    connection: { node_id: string; owner_id?: string; node_epoch?: number },
    revision: string,
  ): boolean {
    const prev = this.modelRevisions.get(connection.node_id);
    const sameBinding =
      prev !== undefined &&
      prev.owner_id === connection.owner_id &&
      prev.node_epoch === connection.node_epoch;
    if (sameBinding && prev.revision === revision) {
      return false;
    }
    this.modelRevisions.set(connection.node_id, {
      owner_id: connection.owner_id,
      node_epoch: connection.node_epoch,
      revision,
      ...(sameBinding
        ? {
            ...(prev.boot_id !== undefined ? { boot_id: prev.boot_id } : {}),
            ...(prev.capabilities_revision !== undefined ? { capabilities_revision: prev.capabilities_revision } : {}),
            ...(prev.version !== undefined ? { version: prev.version } : {}),
          }
        : {}),
    });
    this.invalidateNode(connection.node_id);
    return true;
  }

  /** Advance the observed monotonic capabilities revision after an online invalidation event. */
  observeCapabilitiesRevision(
    connection: { node_id: string; owner_id?: string; node_epoch?: number },
    capabilitiesRevision: number,
  ): void {
    const prev = this.modelRevisions.get(connection.node_id);
    if (
      prev &&
      prev.owner_id === connection.owner_id &&
      prev.node_epoch === connection.node_epoch
    ) {
      prev.capabilities_revision = Math.max(prev.capabilities_revision ?? 0, capabilitiesRevision);
    }
  }

  /** Reconcile cache validity across `node.register` using process boot identity and capability revisions.
   *
   * Only a live reconnect of the same node process (`boot_id`) with unchanged `model_revision`,
   * `capabilities_revision`, `version`, and binding `(owner_id, node_epoch)` keeps warm caches.
   * Legacy nodes omitting `boot_id` or `capabilities_revision` conservatively invalidate.
   */
  observeRegistrationRevision(
    connection: { node_id: string; owner_id?: string; node_epoch?: number },
    state: NodeRegistrationCacheKey,
  ): boolean {
    if (
      !state.modelRevision ||
      !state.bootId ||
      typeof state.capabilitiesRevision !== 'number'
    ) {
      this.resetModelRevision(connection.node_id);
      return true;
    }
    const version = state.version ?? '';
    const prev = this.modelRevisions.get(connection.node_id);
    if (
      prev &&
      prev.owner_id === connection.owner_id &&
      prev.node_epoch === connection.node_epoch &&
      prev.revision === state.modelRevision &&
      prev.boot_id === state.bootId &&
      prev.capabilities_revision === state.capabilitiesRevision &&
      prev.version === version
    ) {
      return false;
    }
    this.modelRevisions.set(connection.node_id, {
      owner_id: connection.owner_id,
      node_epoch: connection.node_epoch,
      revision: state.modelRevision,
      boot_id: state.bootId,
      capabilities_revision: state.capabilitiesRevision,
      version,
    });
    this.invalidateNode(connection.node_id);
    return true;
  }

  /** Forget any previously observed revision for a node and invalidate its cached slots. */
  resetModelRevision(nodeId: string): void {
    this.modelRevisions.delete(nodeId);
    this.invalidateNode(nodeId);
  }

  /** Invalidate only the cached pure-memory node model catalog. */
  invalidateModels(nodeId: string): void {
    this.modelSlots.delete(nodeId);
  }

  /** Invalidate node-level creation/runtime catalog slots and model slots without aborting agent scopes. */
  invalidateNodeCatalog(nodeId: string): void {
    this.modelSlots.delete(nodeId);
    for (const [key, slot] of this.slots) {
      if (slot.scope.node_id === nodeId && slot.scope.agent_id === undefined) {
        this.slots.delete(key);
        slot.abort?.abort(unavailable());
      }
    }
  }

  /** Invalidate delivered results and cancel waiters before a changed catalog can be read. */
  invalidateNode(nodeId: string): void {
    this.modelSlots.delete(nodeId);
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

  /** Read a cached pure-memory node model catalog for this binding without starting an RPC. */
  peekModels(nodeId: string, connection: ModelsConnection): WireLiveModels | undefined {
    const slot = this.modelSlots.get(nodeId);
    return slot && sameModelsBinding(slot.connection, connection) ? freshModels(slot) : undefined;
  }

  /** Record a fresh node model catalog snapshot observed from either `node.models.catalog` or a full catalog read. */
  recordModels(nodeId: string, connection: ModelsConnection, models: WireLiveModels): void {
    this.modelSlots.set(nodeId, { connection, result: models, capturedAt: Date.now() });
  }

  /** Reuse or load the lightweight pure-memory node model catalog with a short 3-second deadline. */
  readModels(nodeId: string, connection: ModelsConnection, load: () => Promise<WireLiveModels>): Promise<WireLiveModels> {
    let slot = this.modelSlots.get(nodeId);
    if (slot && !sameModelsBinding(slot.connection, connection)) {
      this.modelSlots.delete(nodeId);
      slot = undefined;
    }
    if (slot && slot.connection !== connection) {
      if (slot.pending) {
        this.modelSlots.delete(nodeId);
        slot = undefined;
      } else {
        slot.connection = connection;
      }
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
    if (slot && slot.scope.connection !== scope.connection) {
      // Confirmed read-only catalogs survive transient WS reconnects under the same binding and
      // configuration, but never share an in-flight RPC or failure cooldown from a replaced socket.
      if (slot.pending) {
        this.slots.delete(key);
        slot.abort?.abort(unavailable());
        slot = undefined;
      } else {
        slot.scope = scope;
        slot.failure = undefined;
      }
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
    const timer = setTimeout(
      () => controller.abort(Object.assign(new Error('Catalog response timeout'), {statusCode:504, code:'catalog_timeout'})),
      timeoutMs,
    );
    // A loader may fail synchronously or ignore abort; neither may retain this slot's waiter.
    let loaded: Promise<NodeCapabilities>;
    try { loaded = load(controller.signal,entry.requestId); } catch (error) { loaded = Promise.reject(error); }
    let failureError: unknown;
    entry.pending = Promise.race([loaded,canceled]).then(capabilities => {
      if (!current()) throw unavailable();
      entry.capturedAt = Date.now();
      entry.failure = undefined;
      entry.result = {capabilities,captured_at:new Date(entry.capturedAt).toISOString(),current};
      this.metric('success',Date.now()-started,entry);
      return entry.result;
    }).catch(error => {
      failureError = error;
      if (current()) {
        const count = (entry.failure?.count ?? 0) + 1;
        const cooldownMs = Math.min(CATALOG_FAILURE_COOLDOWN_MS * (2 ** (count - 1)), CATALOG_FAILURE_MAX_COOLDOWN_MS);
        entry.failure = {error, retryAt: Date.now() + cooldownMs, count};
      }
      this.metric(
        (error as {statusCode?:number})?.statusCode === 504 ? 'timeout' : controller.signal.aborted ? 'cancelled' : 'failed',
        Date.now()-started,
        entry,
        error,
      );
      throw error;
    }).finally(() => {
      clearTimeout(timer);
      controller.signal.removeEventListener('abort',abort);
      entry.pending = undefined;
      entry.abort = undefined;
      this.active--;
      this.metric('settled',Date.now()-started,entry,failureError);
    });
    return entry.pending;
  }

  private metric(result: string, duration: number, slot: Slot, error?: unknown): void {
    const { statusCode, errorCode } = errorDiagnostics(error);
    console.info(JSON.stringify({
      event: 'catalog_refresh',
      request_id: slot.requestId,
      node_id: slot.scope.node_id,
      agent_id: slot.scope.agent_id ?? null,
      result,
      status_code: statusCode,
      error_code: errorCode,
      duration_ms: duration,
      active_catalog_refreshes: this.active,
      stale_age_ms: slot.capturedAt === undefined ? null : Date.now() - slot.capturedAt,
    }));
  }
}
const contexts = new WeakMap<ImContext,CatalogReads>();
/** Share refresh ownership across routes and authenticated Gateway invalidation events. */
export function catalogReads(ctx: ImContext): CatalogReads {
  let reads = contexts.get(ctx);
  if (!reads) { reads = new CatalogReads(); contexts.set(ctx,reads); }
  return reads;
}
