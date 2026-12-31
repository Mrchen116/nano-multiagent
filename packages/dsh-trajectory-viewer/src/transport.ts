import {viewerRequest, viewerResult} from '@nano/product-contracts/window-bridge';
import { TrajectoryValueDecoder } from '@nano/product-contracts/trajectory-wire';

const calls = new Set(['session/list', 'session/events', 'session/projections', 'session/attachment', 'trajectory/runs']);
const streams = new Set(['session/control', 'session/follow', 'toolResults/watch']);

type ViewerRequest = typeof viewerRequest._output;
type RequestFields<K extends ViewerRequest['type']> = K extends 'call' | 'open'
  ? Omit<Extract<ViewerRequest,{type:K}>, 'type' | 'requestId' | 'params'> & {params:unknown}
  : Omit<Extract<ViewerRequest,{type:K}>, 'type' | 'requestId'>;

interface Pending {
  resolve(value: any): void;
  reject(error: Error): void;
}

/** Carry the official decoded RPC vocabulary over one parent-owned read capability. */
export function createReadonlyTransport(port: MessagePort, options: {
  onGenerationChanged(): void;
  initialCatalog?: { capturedAt: number; result: unknown };
  onInterrupted?(message: string): void;
}) {
  let serial = 0;
  let disposed = false;
  let initialCatalog = options.initialCatalog;
  const pending = new Map<string, Pending>();
  const responses = new TrajectoryValueDecoder();
  const active = new Set<string>();
  const localHolds = new Set<() => void>();
  function request<K extends ViewerRequest['type']>(type: K, fields: RequestFields<NoInfer<K>>, signal?: AbortSignal): Promise<any> {
    if (disposed) return Promise.reject(new Error('Viewer disposed'));
    if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('Read aborted'));
    const requestId = String(++serial);
    const outgoing = viewerRequest.parse({type, requestId, ...fields});
    return new Promise((resolve, reject) => {
      const abort = () => { pending.delete(requestId); reject(signal?.reason ?? new Error('Read aborted')); };
      const clean = () => signal?.removeEventListener('abort', abort);
      pending.set(requestId, {
        resolve: value => { clean(); resolve(value); },
        reject: error => { clean(); reject(error); },
      });
      signal?.addEventListener('abort', abort, { once: true });
      port.postMessage(outgoing);
    });
  }
  const receive = (event: MessageEvent) => {
    let message;
    try { const assembled = responses.push(event.data); message = assembled === undefined ? undefined : viewerResult.parse(assembled); }
    catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      const waiter = pending.get(event.data?.requestId);
      waiter?.reject(failure); pending.delete(event.data?.requestId);
      responses.clear(); options.onInterrupted?.(failure.message);
      return;
    }
    if (!message) return;
    const waiter = pending.get(message?.requestId);
    if (!waiter) return;
    pending.delete(message.requestId);
    if (message.type === 'result') waiter.resolve(message.value);
    else {
      waiter.reject(new Error(`${message.code}: ${message.message}`));
      if (message.code === 'generation_changed') { initialCatalog = undefined; options.onGenerationChanged(); }
      else options.onInterrupted?.(message.message);
    }
  };
  port.addEventListener('message', receive);
  port.start();
  function assertAllowed(endpoint: string, method: string, allowed: Set<string>) {
    if (endpoint !== '/api' || !allowed.has(method)) throw new Error(`Read-only viewer denied ${method}`);
  }
  function abortStream(streamId: string) {
    if (!active.delete(streamId)) return;
    // A stream release is observation cleanup; it never calls session/cancel.
    void request('abort', { streamId }).catch(() => {});
  }
  const rpc = {
    async call(endpoint: string, method: string, params: unknown, signal?: AbortSignal) {
      assertAllowed(endpoint, method, calls);
      const args = (params as { args?: Record<string, Record<string, unknown>> } | undefined)?.args;
      const query = args?._request ?? args?.request;
      if (method === 'session/list' && initialCatalog && (!query || Object.keys(query).length === 0)) {
        if (disposed) throw new Error('Viewer disposed');
        signal?.throwIfAborted();
        const catalog = initialCatalog;
        initialCatalog = undefined;
        if (Date.now() - catalog.capturedAt <= 5000) return catalog.result;
      }
      // DSH renamed the history read. The parent and fixed-scope observer keep their read-only wire name.
      return request('call', { method: method === 'session/events' ? 'session/page' : method, params }, signal);
    },
    async *open(endpoint: string, method: string, params: unknown, signal: AbortSignal): AsyncGenerator<any> {
      if (endpoint === '/api' && method === '$events') {
        // The shell has already authenticated the sole read capability. Host-wide
        // events are deliberately not forwarded into this isolated composition.
        yield { type: 'ready', clientId: crypto.randomUUID(), host: { home: '' } };
        await new Promise<void>(resolve => {
          const finish = () => { localHolds.delete(finish); signal.removeEventListener('abort', finish); resolve(); };
          localHolds.add(finish);
          if (signal.aborted || disposed) finish();
          else signal.addEventListener('abort', finish, { once: true });
        });
        return;
      }
      assertAllowed(endpoint, method, streams);
      // Complete open even if its caller leaves meanwhile, so the acquired
      // handle can still be released rather than leaked at the parent.
      const { streamId, initialBatch } = await request('open', { method, params, initialBatch: true });
      active.add(streamId);
      const abort = () => abortStream(streamId);
      signal.addEventListener('abort', abort, { once: true });
      const frames = new TrajectoryValueDecoder();
      try {
        let batch = initialBatch;
        while (!signal.aborted && !disposed) {
          batch ??= await request('next', { streamId }, signal);
          for (const frame of batch.frames) {
            if (signal.aborted || disposed) return;
            const complete = frames.push(frame);
            if (complete !== undefined) yield complete;
          }
          if (batch.done) { frames.finish(); return; }
          batch = undefined;
        }
      } finally {
        frames.clear();
        signal.removeEventListener('abort', abort);
        abortStream(streamId);
      }
    },
  };
  return {
    rpc,
    dispose() {
      if (disposed) return;
      for (const streamId of active) abortStream(streamId);
      disposed = true;
      initialCatalog = undefined;
      for (const finish of localHolds) finish();
      for (const waiter of pending.values()) waiter.reject(new Error('Viewer disposed'));
      pending.clear();
      responses.clear();
      port.removeEventListener('message', receive);
      port.close();
    },
  };
}
