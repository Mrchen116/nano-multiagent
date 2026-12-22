import {inspectionTimeouts} from '@nano/product-contracts';
import {randomUUID} from 'node:crypto';
import {nodeCommands, inspectionReplies, type NodeCommand, type NodeInput, type NodeOutput, type NodeRequest} from '@nano/product-contracts/node-rpc';
import {decodeNodeResult, isRecord} from './node-rpc-values.js';

export interface LateReplyEvent {
  nodeId: string;
  command: NodeCommand;
  responseType: string;
  requestId: string;
  reason: 'timeout';
  ageMs: number;
  timeoutMs: number;
}

interface Transport<Connection> {
  current(nodeId: string): Connection | undefined;
  send(nodeId: string, frame: {type: NodeCommand; payload: object} | {type: 'node.request.cancel'; payload: {target_request_id: string}}): boolean;
  updating(nodeId: string): boolean;
  windows(nodeId: string): boolean;
  onLateReply?(event: LateReplyEvent): void;
}
interface Pending<Connection> {
  connection: Connection | undefined;
  responseType: string;
  complete(payload: unknown): void;
  stop(error: Error): void;
}
interface TimedOutConfigReply<Connection> {
  connection: Connection | undefined;
  nodeId: string;
  command: NodeCommand;
  responseType: string;
  timedOutAt: number;
  timeoutMs: number;
}

/** Allow CLI authentication and cold ACP probes to settle before the control request expires. */
export const CLI_PROBE_REQUEST_TIMEOUT_MS = 60_000;
/** Bound non-Windows model setup actions that may wake DSH or probe external LLM endpoints. */
export const MODEL_SETUP_ACTION_TIMEOUT_MS = 30_000;
/** Bound online node runtime settings and custom ACP worker deletion mutations. */
export const NODE_CONTROL_MUTATION_TIMEOUT_MS = 15_000;

const SLOW_SETUP_ACTIONS = new Set([
  'discover',
  'login',
  'save',
  'verify_save',
  'confirm_save',
]);

const WINDOWS_SLOW_COMMANDS = new Set<NodeCommand>([
  'agent.create',
  'agent.config.apply',
  'agent.config.operation.status',
  'agent.config.get',
  'agent.runtime.restart',
  'agent.runtime.reconnect',
  'node.setup.request',
  'node.agent.role.request',
]);

/** Retain timed-out configuration request IDs long enough to absorb slow Windows cold-start replies. */
export const TIMED_OUT_CONFIG_REPLY_TTL_MS = 10 * 60_000;
/** Bound tracked timed-out configuration request IDs to prevent unbounded memory growth. */
export const MAX_TIMED_OUT_CONFIG_REPLIES = 1024;

const CONFIGURATION_COMMANDS = new Set<NodeCommand>([
  'agent.create',
  'agent.config.apply',
  'agent.config.operation.status',
  'agent.config.get',
]);

const DURABLE_CONFIGURATION_REPLIES = new Set<string>([
  nodeCommands['agent.create'].responseType,
  nodeCommands['agent.config.apply'].responseType,
  nodeCommands['agent.config.operation.status'].responseType,
]);

// Consume late replies for all non-inspection, non-configuration RPCs so timed-out
// or cancelled queries/actions (such as `node.agent.role`) are not rejected as 400.
const CONSUMED_LATE_REPLIES = new Set<string>(
  (Object.entries(nodeCommands) as [NodeCommand, (typeof nodeCommands)[NodeCommand]][])
    .filter(([command, spec]) => !spec.inspection && !CONFIGURATION_COMMANDS.has(command))
    .map(([, spec]) => spec.responseType),
);

/** Own request correlation and timers, independently of IM persistence and business services. */
export class NodeRpc<Connection> {
  private readonly pending = new Map<string, Pending<Connection>>();
  private readonly timedOutConfigReplies = new Map<string, TimedOutConfigReply<Connection>>();
  constructor(private readonly transport: Transport<Connection>) {}

  private pruneExpiredConfigReplies(nowMs: number): void {
    for (const [id, entry] of this.timedOutConfigReplies) {
      if (nowMs - entry.timedOutAt >= TIMED_OUT_CONFIG_REPLY_TTL_MS) {
        this.timedOutConfigReplies.delete(id);
      }
    }
  }

  private recordTimedOutConfigReply(requestId: string, entry: TimedOutConfigReply<Connection>): void {
    this.pruneExpiredConfigReplies(entry.timedOutAt);
    this.timedOutConfigReplies.delete(requestId);
    this.timedOutConfigReplies.set(requestId, entry);
    while (this.timedOutConfigReplies.size > MAX_TIMED_OUT_CONFIG_REPLIES) {
      const oldest = this.timedOutConfigReplies.keys().next().value;
      if (oldest === undefined) break;
      this.timedOutConfigReplies.delete(oldest);
    }
  }

  private lookupTimedOutConfigReply(requestId: string, nowMs: number): TimedOutConfigReply<Connection> | undefined {
    const entry = this.timedOutConfigReplies.get(requestId);
    if (!entry) return undefined;
    if (nowMs - entry.timedOutAt >= TIMED_OUT_CONFIG_REPLY_TTL_MS) {
      this.timedOutConfigReplies.delete(requestId);
      return undefined;
    }
    return entry;
  }

  /** Bound temporary inspections; durable timeouts still leave recovery to the caller. */
  readonly request: NodeRequest = <K extends NodeCommand>(nodeId: string, command: K, payload: NodeInput<NoInfer<K>>, signal?: AbortSignal): Promise<NodeOutput<K>> => {
    if (this.transport.updating(nodeId)) return Promise.reject(Object.assign(new Error('Computer is updating; try again when it reconnects'), {statusCode:409}));
    const inspection = nodeCommands[command].inspection, requestId = payload.request_id ?? randomUUID();
    const isWindows = this.transport.windows(nodeId);
    const slowWindowsCommand = isWindows && WINDOWS_SLOW_COMMANDS.has(command);
    // These calls await cold CLI auth/model probes before replying on every OS.
    const waitsForCliProbe = command === 'node.workers.refresh' || command === 'node.acp_workers.upsert'
      || (command === 'node.setup.request' && 'action' in payload && payload.action === 'refresh_cli');
    const waitsForSetupAction = command === 'node.setup.request'
      && 'action' in payload
      && typeof payload.action === 'string'
      && SLOW_SETUP_ACTIONS.has(payload.action);
    const slowReply = slowWindowsCommand || command === 'node.agent.signature.request';
    const workQuery = command === 'node.work.query';
    const verification = command === 'node.runtime.verify';
    const applying = command === 'agent.runtime.restart' || command === 'agent.runtime.reconnect' || command === 'agent.config.apply' || command === 'agent.create';
    const controlMutation = command === 'node.runtime_settings.update' || command === 'node.acp_workers.delete';
    const abortable = inspection || !CONFIGURATION_COMMANDS.has(command);
    const carriesDeadline = workQuery || verification || applying || inspection || slowReply || waitsForCliProbe || waitsForSetupAction || controlMutation;
    const timeoutMs = workQuery ? 5_000 : verification ? 40_000 : applying && !isWindows ? 45_000 : inspection ? inspectionTimeouts(isWindows, command === 'node.capabilities.resolve').rpcMs : (waitsForCliProbe ? CLI_PROBE_REQUEST_TIMEOUT_MS : slowReply ? 60_000 : waitsForSetupAction ? MODEL_SETUP_ACTION_TIMEOUT_MS : controlMutation ? NODE_CONTROL_MUTATION_TIMEOUT_MS : 10_000);
    const abortError = () => inspection
      ? Object.assign(new Error('Catalog request cancelled'), {statusCode:503})
      : (signal?.reason instanceof Error ? signal.reason : Object.assign(new Error('Node request cancelled'), {statusCode:503, code:'request_cancelled'}));
    if (abortable && signal?.aborted) return Promise.reject(abortError());
    return new Promise((resolve, reject) => {
      const connection = this.transport.current(nodeId);
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort',abort); this.pending.delete(requestId); };
      const stop = (error: Error) => {
        cleanup();
        if (inspection && connection !== undefined && this.transport.current(nodeId) === connection)
          this.transport.send(nodeId,{type:'node.request.cancel',payload:{target_request_id:requestId}});
        reject(error);
      };
      const abort = () => stop(abortError());
      const timer = setTimeout(() => {
        if (CONFIGURATION_COMMANDS.has(command) && connection !== undefined && this.transport.current(nodeId) === connection) {
          this.recordTimedOutConfigReply(requestId, {
            connection,
            nodeId,
            command,
            responseType: nodeCommands[command].responseType,
            timedOutAt: Date.now(),
            timeoutMs,
          });
        }
        stop(Object.assign(new Error('node response timeout'), {statusCode:504}));
      }, timeoutMs);
      this.timedOutConfigReplies.delete(requestId);
      this.pending.set(requestId, {
        connection,
        responseType: nodeCommands[command].responseType,
        complete: value => {
          cleanup();
          try {
            const result = decodeNodeResult(command,value);
            if (inspection && 'error_code' in result && typeof result.error_code === 'string')
              throw Object.assign(new Error('Catalog inspection unavailable'), {statusCode:result.error_code === 'catalog_timeout' ? 504 : 503, code:result.error_code});
            resolve(result);
          } catch (error) { reject(error); }
        },
        stop,
      });
      if (abortable) signal?.addEventListener('abort',abort,{once:true});
      if (!this.transport.send(nodeId, {type:command, payload:{...payload,request_id:requestId,...(carriesDeadline ? {deadline_at:Date.now()+timeoutMs} : {})}})) {
        cleanup();
        reject(Object.assign(new Error('node offline'), {statusCode:503, code:'node_offline'}));
      }
    });
  };

  /**
   * Match an incoming node reply to its pending waiter, or idempotently absorb known late replies.
   *
   * Timed-out configuration replies are accepted only when `request_id`, `connection`, and
   * `responseType` match a previously timed-out request, emitting `onLateReply` without touching
   * durable operation state. Unmatched, wrong-connection, or wrong-type configuration frames
   * remain rejected.
   */
  accept(connection: Connection, type: string, payload: unknown): boolean {
    if (!isRecord(payload) || typeof payload.request_id !== 'string') return false;
    const requestId = payload.request_id;
    const waiter = this.pending.get(requestId);
    if (!waiter) {
      const nowMs = Date.now();
      const timedOut = this.lookupTimedOutConfigReply(requestId, nowMs);
      if (timedOut && timedOut.connection === connection && timedOut.responseType === type) {
        this.transport.onLateReply?.({
          nodeId: timedOut.nodeId,
          command: timedOut.command,
          responseType: type,
          requestId,
          reason: 'timeout',
          ageMs: Math.max(0, nowMs - timedOut.timedOutAt),
          timeoutMs: timedOut.timeoutMs,
        });
        return true;
      }
      return inspectionReplies.has(type) || CONSUMED_LATE_REPLIES.has(type);
    }
    if (waiter.connection !== connection || waiter.responseType !== type) return false;
    waiter.complete(payload);
    return true;
  }

  /** Release non-durable requests immediately on disconnect without changing durable mutation recovery. */
  disconnect(connection: Connection): void {
    // Drop references to closed connections so sockets are never retained by the late-reply cache.
    for (const [id, entry] of this.timedOutConfigReplies) {
      if (entry.connection === connection) this.timedOutConfigReplies.delete(id);
    }
    for (const waiter of [...this.pending.values()]) {
      if (waiter.connection === connection && !DURABLE_CONFIGURATION_REPLIES.has(waiter.responseType)) {
        waiter.stop(Object.assign(new Error('node offline'), {statusCode:503, code:'node_offline'}));
      }
    }
  }

  /** Reject callers and cancel temporary inspections before sockets are released. */
  close(): void {
    this.timedOutConfigReplies.clear();
    for (const waiter of this.pending.values()) waiter.stop(new Error('server stopped'));
  }
}
