/** Bidirectional JSON-RPC for the private node/runtime stdio connection. */
import {decodeRuntimeNotification, knownWireMethod, validateWireValue, type RpcCarrier, type PrivateWireInput, type NotificationListener, type NotificationParams, type RuntimeNotification} from '@nano/product-contracts/runtime-rpc';
import { createInterface, type Interface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

type RpcStreams = [input: Readable, output: Writable, onFailure?: (error: Error, source: RpcFailureSource) => void];
interface HandlerOptions {pull?: string; beforeInput?: () => void}
type Handler = (params: unknown) => unknown | Promise<unknown>;
interface Pending { resolve(value: unknown): void; reject(error: Error): void; timer?: ReturnType<typeof setTimeout> }
/** Optional per-request controls for `RpcPeer.request`. */
export interface RpcRequestOptions {
  /** Reject the request if no response arrives within this duration in milliseconds. */
  timeoutMs?: number;
}
interface Frame { value: unknown; resolve(): void; reject(error: Error): void; key?: string }
export type RpcFailureSource = 'input_closed' | 'input_error' | 'output_closed' | 'output_error' | 'protocol';
const queueLimit = 256;

/** Whitelisted scalar diagnostic metadata safe to cross the private stdio seam. */
export interface RpcDiagnosticData {
  diagnostic_code: string;
  http_status?: number;
  failed_model?: string;
}

function sanitizeRpcData(value: unknown): RpcDiagnosticData | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.diagnostic_code !== 'string' || !/^[a-z0-9_]{1,64}$/.test(raw.diagnostic_code)) return undefined;
  const out: RpcDiagnosticData = { diagnostic_code: raw.diagnostic_code };
  if (typeof raw.http_status === 'number' && Number.isInteger(raw.http_status) && raw.http_status >= 100 && raw.http_status <= 599) {
    out.http_status = raw.http_status;
  }
  if (typeof raw.failed_model === 'string' && raw.failed_model.trim().length > 0 && raw.failed_model.length <= 200) {
    out.failed_model = raw.failed_model;
  }
  return out;
}

/** A protocol failure retains its stable code without prescribing a retry. */
export class RpcError extends Error {
  readonly data?: RpcDiagnosticData;
  constructor(readonly code: number, message: string, data?: RpcDiagnosticData) {
    super(message);
    this.name = 'RpcError';
    this.data = sanitizeRpcData(data);
  }
}

/** Keep response dispatch independent from handlers awaiting reverse calls. */
export class RpcPeer {
  private readonly lines: Interface;
  private readonly handlers = new Map<string, HandlerOptions & { handler: Handler }>();
  private readonly pending = new Map<number, Pending>();
  private readonly listeners = new Set<NotificationListener>();
  private nextId = 1;
  private closed = false;
  private readonly frames: Frame[] = [];
  private blocked?: Frame;
  private readonly pulls = new Map<string, Promise<void>>();
  private pulling = 0;

  /** Open one declared wire protocol; the unbound constructor is also used by transport unit tests. */
  static open(carrier: RpcCarrier, ...streams: RpcStreams): RpcPeer {
    const [input, output, onFailure] = streams;
    return new RpcPeer(input, output, onFailure, carrier);
  }

  constructor(input: Readable, private readonly output: Writable, private readonly onFailure?: (error: Error, source: RpcFailureSource) => void, private readonly carrier?: RpcCarrier) {
    this.lines = createInterface({ input, crlfDelay: Infinity });
    this.lines.on('line', line => { void this.receive(line); });
    this.lines.on('close', () => this.fail(new Error('RPC input ended'), 'input_closed'));
    // readline forwards readable errors through its own error event first.
    this.lines.on('error', error => this.fail(error, 'input_error'));
    input.on('error', error => this.fail(error, 'input_error'));
    output.on('error', error => this.fail(error, 'output_error'));
    output.on('close', () => this.fail(new Error('RPC output closed'), 'output_closed'));
    output.on('drain', this.drain);
  }

  /** Register a method. Paged producers in one lane serialize through writeout. */
  handle(method: string, handler: Handler, options?: HandlerOptions): () => void {
    if (this.carrier && !knownWireMethod(this.carrier, method)) throw new RpcError(-32601, 'Unknown '+this.carrier+' method: '+method);
    if (this.handlers.has(method)) throw new Error(`RPC handler already registered: ${method}`);
    this.handlers.set(method, {handler, ...options});
    return () => { this.handlers.delete(method); };
  }

  /** Observe one-way events without waiting for any in-flight request. */
  onNotification(listener: NotificationListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Send once; callers must query durable operation identity after uncertain loss. */
  request<M extends string>(method: M, params: PrivateWireInput<NoInfer<M>>, options?: RpcRequestOptions): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('RPC connection closed'));
    const id = this.nextId++;
    const timeoutMs = options?.timeoutMs;
    return new Promise((resolve, reject) => {
      if (this.carrier && !knownWireMethod(this.carrier, method)) throw new RpcError(-32601, 'Unknown '+this.carrier+' method: '+method);
      const entry: Pending = {
        resolve: value => {
          if (entry.timer) clearTimeout(entry.timer);
          try {
            if (this.carrier) validateWireValue(this.carrier, method, 'result', params, value);
            resolve(value);
          } catch (error) { reject(new RpcError(-32603, (error as Error).message)); }
        },
        reject: error => {
          if (entry.timer) clearTimeout(entry.timer);
          reject(error);
        },
      };
      if (timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          if (!this.pending.delete(id)) return;
          reject(new RpcError(-32001, `RPC request timed out after ${timeoutMs}ms: ${method}`));
        }, timeoutMs);
        entry.timer.unref?.();
      }
      this.pending.set(id, entry);
      void this.send({ jsonrpc: '2.0', id, method, params }).catch(error => {
        if (!this.pending.delete(id)) return;
        entry.reject(error as Error);
      });
    });
  }

  /** Publish a notification; replaceable hints may be combined while blocked. */
  notify<N extends RuntimeNotification>(method: N, params: NotificationParams<NoInfer<N>>, key?: string): void {
    if (!this.closed) void this.send({ jsonrpc: '2.0', method, params }, key).catch(error => this.fail(error));
  }

  /** Reject unresolved calls and release this reader without owning the streams. */
  close(error = new Error('RPC connection closed; operation outcome may be unknown')): void {
    if (this.closed) return;
    this.closed = true;
    this.lines.close();
    this.output.off('drain', this.drain);
    this.blocked?.reject(error);
    this.blocked = undefined;
    for (const frame of this.frames.splice(0)) frame.reject(error);
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    this.listeners.clear();
  }

  private fail(error: Error, source: RpcFailureSource = 'protocol'): void {
    if (this.closed) return;
    this.close(error);
    this.onFailure?.(error, source);
  }

  private send(value: unknown, key?: string): Promise<void> {
    if (this.closed) return Promise.reject(new Error('RPC connection closed'));
    const queued = key === undefined ? undefined : this.frames.find(frame => frame.key === key);
    if (queued) { queued.value = value; return Promise.resolve(); }
    if (this.frames.length >= queueLimit) {
      const error = new Error('RPC output queue is full; operation outcome may be unknown');
      this.fail(error);
      return Promise.reject(error);
    }
    return new Promise((resolve, reject) => {
      this.frames.push({value, key, resolve, reject});
      this.pump();
    });
  }

  private readonly drain = () => {
    this.blocked?.resolve();
    this.blocked = undefined;
    this.pump();
  };

  private pump(): void {
    while (!this.closed && !this.blocked) {
      const frame = this.frames.shift();
      if (!frame) return;
      let data: string;
      try {
        // Node readline also treats literal Unicode line and paragraph separators as frame boundaries.
        data = JSON.stringify(frame.value).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029') + '\n';
      }
      catch (error) { frame.reject(error as Error); continue; }
      frame.value = undefined;
      try {
        if (this.output.write(data)) frame.resolve();
        else this.blocked = frame;
      } catch (error) {
        frame.reject(error as Error);
        this.fail(error as Error);
      }
    }
  }

  private async receive(line: string): Promise<void> {
    if (this.closed) return;
    let message: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(line);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid');
      message = parsed as Record<string, unknown>;
    } catch {
      await this.send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON-RPC frame' } }).catch(() => {});
      return;
    }
    if (typeof message.method === 'string') {
      if (message.id === undefined) {
        let notice;
        try { notice = decodeRuntimeNotification(message.method, message.params); }
        catch (error) { this.fail(error as Error); return; }
        for (const listener of this.listeners) listener(...notice);
        return;
      }
      const entry = this.handlers.get(message.method);
      const respond = async () => {
        if (this.closed) return;
        let response: unknown;
        try {
          if (!entry) throw new RpcError(-32601, `Unknown method: ${message.method}`);
          entry.beforeInput?.();
          if (this.carrier) {
            try { validateWireValue(this.carrier, message.method as string, 'input', message.params, message.params); }
            catch (error) { throw new RpcError(-32602, (error as Error).message); }
          }
          const result = await entry.handler(message.params);
          response = {jsonrpc:'2.0', id:message.id, result:result ?? null};
        } catch (error) {
          const data = error instanceof RpcError ? sanitizeRpcData(error.data) : undefined;
          response = {jsonrpc:'2.0', id:message.id, error:{
            code:error instanceof RpcError ? error.code : -32000,
            message:error instanceof Error ? error.message : 'Runtime operation failed',
            ...(data ? { data } : {}),
          }};
        }
        await this.send(response).catch(error => this.fail(error));
      };
      if (!entry?.pull) await respond();
      else if (this.pulling >= queueLimit) this.fail(new Error('RPC pull queue is full'));
      else {
        const lane=entry.pull;
        this.pulling++;
        const task=(this.pulls.get(lane) ?? Promise.resolve()).then(respond).finally(() => {
          this.pulling--;
          if (this.pulls.get(lane)===task) this.pulls.delete(lane);
        });
        this.pulls.set(lane,task);
        await task;
      }
    } else if (typeof message.id === 'number') {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error && typeof message.error === 'object') {
        const failure = message.error as { code: number; message: string; data?: unknown };
        pending.reject(new RpcError(failure.code, failure.message, sanitizeRpcData(failure.data)));
      } else pending.resolve(message.result);
    }
  }
}
