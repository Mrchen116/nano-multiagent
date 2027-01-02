import { randomUUID } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import { SessionId } from '@deepseek-ai/dsh-session';
import type { SessionController } from '@deepseek-ai/dsh-api-session-controller';
import type { SessionAddress, SessionFollowRequest, SessionProjectionValues } from '@deepseek-ai/dsh-api-session-controller/types';
import type SessionToolResults from '@deepseek-ai/dsh-client-ui-trajectory';
import { TRAJECTORY_VERSION, TRAJECTORY_MAX_BYTES, type TrajectoryScope } from '@nano/product-contracts';
import type { AgentConfiguration, SessionBinding } from './index.js';
import type { RpcPeer } from './rpc.js';
import { TrajectoryStream } from './trajectory-stream.js';
import { withoutInlineImages } from './trajectory-attachments.js';

interface Observer {
  scope: TrajectoryScope;
  address: SessionAddress;
  controller: AbortController;
  streams: Map<string, TrajectoryStream>;
  cursor: number;
}
interface LiveToolResultSeqs {
  firstByCallId: Map<string, number>;
  originBySeq: Map<number, number>;
}
const MAX_LIVE_TOOL_RESULT_SEQS = 1_000;
type Request = { observerId: string; method: string; params?: { args?: { request?: Record<string, any> } }; streamId?: string; initialBatch?: boolean; attachmentAuthorized?: boolean };

/** Owns the native read boundary; callers cannot acquire an Agent through this service. */
export class NativeTrajectory {
  private readonly observers = new Map<string, Observer>();
  private readonly closing = new Map<string, Set<Promise<void>>>();
  private readonly liveToolSeqs = new WeakMap<object, LiveToolResultSeqs>();

  constructor(private readonly ctx: Context, private readonly options: {
    controller: Promise<SessionController>;
    bindings: Map<string, SessionBinding>;
    configurations: Map<string, AgentConfiguration>;
    historicalBindings?: Map<string, SessionBinding>;
  }) {}

  /** Register the private carrier operations with the existing runtime peer. */
  register(peer: Pick<RpcPeer, 'handle'>, admit: (agentId: string, action: () => unknown) => unknown = (_agentId, action) => action()): void {
    peer.handle('trajectory.prepare', value => {
      const scope = value as TrajectoryScope;
      return admit(scope.rootAgentId, () => this.prepare(scope));
    });
    const read = (value: unknown, action: (request: Request) => unknown) => {
      const request = value as Request;
      return admit(this.observer(request.observerId).scope.rootAgentId, () => action(request));
    };
    peer.handle('trajectory.call', value => read(value, request => this.call(request)));
    peer.handle('trajectory.open', value => read(value, request => this.open(request)));
    peer.handle('trajectory.next', value => read(value, request => this.stream(request).next()));
    peer.handle('trajectory.abort', value => {
      const request = value as Request, observer = this.observer(request.observerId);
      const stream = observer.streams.get(request.streamId!);
      if (stream) this.closeStream(observer.scope.rootAgentId, stream);
      observer.streams.delete(request.streamId!);
      return {};
    });
    peer.handle('trajectory.close', value => { this.close((value as Request).observerId); return {}; });
    // Post-step surface rewrites (such as dsh-agent-context short-ID tagging) emit a
    // replacement tool/result event with a new seq while SessionToolResults keeps the
    // live structured value keyed by the initial tool/result seq for that callId.
    const onSessionEvent = this.ctx.on('session/event', (session, event) => {
      if (this.ctx.sessions.get(session.id) !== session) return;
      const rawCallId = event.type === 'tool/result'
        ? (event.data.message.toolCallId ?? event.data.message.source?.callId)
        : event.type === 'tool/ptc-dispatch'
          ? (event.data as { subCallId?: unknown }).subCallId
          : undefined;
      if (rawCallId === undefined) return;
      const callId = String(rawCallId);
      let index = this.liveToolSeqs.get(session);
      if (!index) {
        index = { firstByCallId: new Map(), originBySeq: new Map() };
        this.liveToolSeqs.set(session, index);
      }
      const origin = index.firstByCallId.get(callId);
      if (origin === undefined) {
        index.firstByCallId.set(callId, event.seq);
        if (index.firstByCallId.size > MAX_LIVE_TOOL_RESULT_SEQS) {
          const oldest = index.firstByCallId.keys().next().value;
          if (oldest !== undefined) index.firstByCallId.delete(oldest);
        }
      } else if (origin !== event.seq) {
        index.originBySeq.set(event.seq, origin);
        if (index.originBySeq.size > MAX_LIVE_TOOL_RESULT_SEQS) {
          const oldest = index.originBySeq.keys().next().value;
          if (oldest !== undefined) index.originBySeq.delete(oldest);
        }
      }
    }, { global: true });
    const onSessionDisposed = this.ctx.on('session/disposed', session => {
      this.liveToolSeqs.delete(session);
    }, { global: true });
    this.ctx.effect(() => () => {
      onSessionEvent();
      onSessionDisposed();
      this.dispose();
    });
  }

  /** Check the trusted global binding and the persisted native parent chain. */
  async prepare(scope: TrajectoryScope) {
    const binding = this.options.bindings.get(scope.rootSessionId);
    const config = binding && this.options.configurations.get(`nano:${binding.agentId}:${binding.revision}`);
    const historical = !binding ? this.options.historicalBindings?.get(scope.rootSessionId) : undefined;
    const activeAllowed = !!binding && binding.agentId === scope.rootAgentId && binding.ownerId === scope.ownerId && config?.mode === 'global';
    const historicalAllowed = !!historical && historical.agentId === scope.rootAgentId && historical.ownerId === scope.ownerId;
    if (!activeAllowed && !historicalAllowed) throw new Error('trajectory_scope_not_allowed');
    const controller = new AbortController();
    using selected = await this.ctx.sessionQuery.observeSession(SessionId(scope.sessionId), { signal: controller.signal });
    let current = selected.header;
    const visited = new Set<string>();
    while (current.id !== scope.rootSessionId) {
      if (!current.parentSession || visited.has(current.id) ||
          (current.id !== selected.header.id && await this.ctx.nanoWorkers.isWorker(current.id))) throw new Error('trajectory_scope_not_allowed');
      visited.add(current.id);
      using parent = await this.ctx.sessionQuery.observeSession(current.parentSession, { signal: controller.signal, projectionMode: 'none' });
      current = parent.header;
    }
    const address: SessionAddress = selected.header.origin === 'subagent' && selected.header.parentSession
      ? { kind: 'subagent', parentSessionId: selected.header.parentSession, childSessionId: selected.header.id, mode: 'unknown' }
      : { kind: 'session', sessionId: selected.header.id };
    this.close(scope.observerId);
    this.observers.set(scope.observerId, { scope, address, controller, streams: new Map(), cursor: -1 });
    const initialCatalog = { capturedAt: Date.now(), result: { ok: true, value: withoutInlineImages(this.catalog(selected)) } };
    // Ready precedes the iframe RPC decoder; oversized catalogs use normal RPC fragmentation.
    return { version: TRAJECTORY_VERSION, ...(Buffer.byteLength(JSON.stringify(initialCatalog)) <= TRAJECTORY_MAX_BYTES - 2048 ? { initialCatalog } : {}) };
  }

  /** Read one official DTO under a fixed session identity. */
  async call(request: Request): Promise<unknown> {
    const observer = this.observer(request.observerId), signal = observer.controller.signal;
    const controller = await this.options.controller;
    const args = this.arguments(observer, request);
    let value: unknown;
    if (request.method === 'trajectory/runs') {
      const runs = await this.ctx.nanoTrajectoryRuns.read(observer.scope.sessionId);
      value = observer.scope.sessionId !== observer.scope.rootSessionId && await this.ctx.nanoWorkers.isWorker(observer.scope.sessionId)
        ? runs.filter(run => run.sessionId === observer.scope.sessionId) : runs;
    } else if (request.method === 'session/list') {
      using cut = await this.ctx.sessionQuery.observeSession(SessionId(observer.scope.sessionId), { signal });
      value = this.catalog(cut);
    } else if (request.method === 'session/projections') {
      value = await controller.projections({ sessionId: SessionId(observer.scope.sessionId) }, signal);
    } else if (request.method === 'session/page') {
      if (!Number.isInteger(args.throughSeq) || args.throughSeq > observer.cursor) throw new Error('trajectory_invalid_history_cut');
      value = await controller.events({ ...this.window(args, 5), address: observer.address, throughSeq: args.throughSeq, beforeSeq: args.beforeSeq }, signal);
    } else if (request.method === 'trajectory/attachment-source') {
      const sources = [];
      let sessionId = observer.scope.sessionId;
      const attachmentId = String(args.attachment?.attachmentId ?? args.attachmentId ?? '');
      // Native child histories may inherit an attachment from their authorized parent.
      while (true) {
        sources.push(...await this.ctx.nanoTrajectoryAttachments.read(sessionId, attachmentId));
        if (sessionId === observer.scope.rootSessionId) break;
        using parent = await this.ctx.sessionQuery.observeSession(SessionId(sessionId), { signal, projectionMode: 'none' });
        if (!parent.header.parentSession) break;
        sessionId = parent.header.parentSession;
      }
      value = { sources };
    } else if (request.method === 'session/attachment') {
      if (!request.attachmentAuthorized) throw new Error('无法验证附件访问权限');
      value = await controller.attachment({ sessionId: SessionId(observer.scope.sessionId), attachment: args.attachment });
    } else throw new Error('trajectory_read_only_method_required');
    signal.throwIfAborted();
    return { ok: true, value: request.method === 'session/attachment' ? value : withoutInlineImages(value) };
  }

  /** Open one official native stream; reads use bounded, explicitly pulled batches. */
  async open(request: Request) {
    const observer = this.observer(request.observerId), args = this.arguments(observer, request);
    if (!['session/follow', 'session/control', 'toolResults/watch'].includes(request.method)) throw new Error('trajectory_read_only_method_required');
    if (request.method === 'toolResults/watch' && (!Number.isSafeInteger(args.seq) || args.seq < 0)) throw new Error('trajectory_invalid_seq');
    const window = request.method === 'session/follow' ? this.window(args, 5) : undefined;
    const streamId = randomUUID();
    const stream = new TrajectoryStream(signal => request.method === 'session/follow'
      ? this.follow(observer, { ...window!, address: observer.address, assistantStream: true }, signal)
      : request.method === 'toolResults/watch'
        ? this.watchToolResult(observer, args.seq, signal)
        : this.control(observer, signal));
    observer.streams.set(streamId, stream);
    if (request.initialBatch === true) {
      try { return { streamId, initialBatch: await stream.next() }; }
      catch (error) { this.closeStream(observer.scope.rootAgentId, stream); observer.streams.delete(streamId); throw error; }
    }
    return { streamId };
  }

  close(id: string): void {
    const observer = this.observers.get(id);
    if (!observer) return;
    this.observers.delete(id);
    observer.controller.abort();
    for (const stream of observer.streams.values()) this.closeStream(observer.scope.rootAgentId, stream);
    observer.streams.clear();
  }

  private closeStream(agentId: string, stream: TrajectoryStream): void {
    stream.close();
    const closing = this.closing.get(agentId) ?? new Set<Promise<void>>();
    this.closing.set(agentId, closing);
    closing.add(stream.settled);
    const forget = () => { closing.delete(stream.settled); if (!closing.size) this.closing.delete(agentId); };
    void stream.settled.then(forget, forget);
  }

  dispose(): void { for (const id of this.observers.keys()) this.close(id); }

  /** Close just this Agent's observers and wait for the native read leases. */
  async closeAgent(agentId: string): Promise<void> {
    for (const observer of this.observers.values()) if (observer.scope.rootAgentId === agentId) this.close(observer.scope.observerId);
    await Promise.all(this.closing.get(agentId) ?? []);
  }

  private catalog(cut: Awaited<ReturnType<Context['sessionQuery']['observeSession']>>) {
    const agent = this.ctx.agents.get(cut.header.id);
    return { items: [{ sessionId: cut.header.id, agentAvailable: Boolean(agent), running: agent?.status === 'running', blank: cut.cursor < 0,
      updatedAt: cut.header.createdAt, cwd: cut.header.cwd, origin: cut.header.origin, parentSessionId: cut.header.parentSession,
      projections: { kind: 'sequenced', asOfSeq: cut.cursor, values: cut.projections?.values ?? {} } }] };
  }

  private observer(id: string): Observer {
    const observer = this.observers.get(id);
    if (!observer) throw new Error('trajectory_observer_closed');
    return observer;
  }

  private stream(request: Request) {
    const stream = this.observer(request.observerId).streams.get(request.streamId!);
    if (!stream) throw new Error('trajectory_stream_closed');
    return stream;
  }

  private arguments(observer: Observer, request: Request) {
    const args = request.params?.args?.request ?? {};
    const target = args.sessionId ?? args.address?.sessionId ?? args.address?.childSessionId;
    if (target !== undefined && target !== observer.scope.sessionId) throw new Error('trajectory_scope_not_allowed');
    return args;
  }

  private window(args: Record<string, any>, cap = 500) {
    const maxMessages = args.maxMessages ?? 500;
    if (!Number.isInteger(maxMessages) || maxMessages < 1 || maxMessages > 500) throw new Error('trajectory_invalid_window');
    const minMessages = args.turnWindow?.minMessages;
    const turnWindow = args.turnWindow && Number.isSafeInteger(minMessages) && minMessages > 0 && minMessages <= maxMessages
      ? {...args.turnWindow, minMessages: Math.min(minMessages, cap)} : args.turnWindow;
    return { maxMessages: Math.min(maxMessages, cap), ...(turnWindow ? { turnWindow } : {}) };
  }

  private async *watchToolResult(observer: Observer, seq: number, signal: AbortSignal) {
    const store = (this.ctx as Context & { sessionToolResults?: SessionToolResults }).sessionToolResults;
    if (!store) {
      yield { available: false };
      if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      return;
    }
    const sessionId = SessionId(observer.scope.sessionId);
    const liveSession = this.ctx.sessions.get(sessionId);
    const targetSeq = (liveSession && this.liveToolSeqs.get(liveSession)?.originBySeq.get(seq)) ?? seq;
    for await (const frame of store.watch({ sessionId, seq: targetSeq }, signal)) {
      yield withoutInlineImages(frame);
    }
  }

  private async *control(observer: Observer, signal: AbortSignal) {
    const controller = await this.options.controller;
    for await (const frame of controller.control(signal)) {
      if (frame.type === 'baseline') yield withoutInlineImages({ ...frame, value: { projections: { [observer.scope.sessionId]: frame.value.projections[SessionId(observer.scope.sessionId)] ?? { asOfSeq: -1, values: {} } } } });
      else if (frame.sessionId === observer.scope.sessionId) yield withoutInlineImages(frame);
    }
  }

  private async *follow(observer: Observer, request: SessionFollowRequest, signal: AbortSignal): AsyncIterable<unknown> {
    const controller = await this.options.controller, id = SessionId(observer.scope.sessionId);
    let changed = false, wake: (() => void) | undefined;
    const generation = new AbortController();
    const changedGeneration = () => { changed = true; generation.abort(); wake?.(); };
    // Subscribe before taking the cut so normal product activation cannot fall into a gap.
    const created = this.ctx.on('session/created', session => { if (session.id === id) changedGeneration(); }, { global: true });
    const disposed = this.ctx.on('session/disposed', session => { if (session.id === id) changedGeneration(); }, { global: true });
    const onAbort = () => wake?.();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const live = this.ctx.sessions.get(id);
      if (live) {
        const iterator = controller.follow(request, AbortSignal.any([signal, generation.signal]))[Symbol.asyncIterator]();
        try {
          const first = await iterator.next();
          if (this.ctx.sessions.get(id) !== live || changed) throw new Error('generation_changed');
          if (first.done) return;
          if (first.value.type === 'snapshot') observer.cursor = first.value.cursor;
          yield withoutInlineImages(first.value);
          while (!signal.aborted) {
            if (changed) throw new Error('generation_changed');
            const next = await iterator.next();
            if (changed) throw new Error('generation_changed');
            if (next.done) return;
            if (next.value.type === 'event') observer.cursor = next.value.event.seq;
            yield withoutInlineImages(next.value);
          }
        } finally { await iterator.return?.(); }
      } else {
        using cut = await this.ctx.sessionQuery.observeSession(id, { signal });
        if (changed || this.ctx.sessions.get(id)) throw new Error('generation_changed');
        const page = await controller.events({ ...this.window(request), address: observer.address, throughSeq: cut.cursor }, signal);
        if (changed || this.ctx.sessions.get(id)) throw new Error('generation_changed');
        observer.cursor = cut.cursor;
        yield withoutInlineImages({ type: 'snapshot', header: cut.header, ...page, cursor: cut.cursor,
          projections: { asOfSeq: cut.cursor, values: (cut.projections?.values ?? {}) as SessionProjectionValues }, assistantStream: { revision: 0 } });
        if (!changed && !signal.aborted) await new Promise<void>(resolve => { wake = resolve; });
        if (changed && !signal.aborted) throw new Error('generation_changed');
      }
    } finally { created(); disposed(); signal.removeEventListener('abort', onAbort); }
  }
}
