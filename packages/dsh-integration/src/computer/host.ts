import { randomUUID } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { SessionId } from '@deepseek-ai/dsh-session';
import { ToolCallId, type ContentBlock, type MessageSource, type MessageSourceMap, type UserMessage } from '@deepseek-ai/dsh-llm';
import type { ToolExecution, ToolRunContext } from '@deepseek-ai/dsh-tools';
import type { PromptContentPart } from '@deepseek-ai/dsh-attachment';
import { representedPrincipal } from '@nano/product-contracts/pa-representation';
import type { AgentConfiguration, SessionBinding } from '../index.js';
import { isHumanSource, isPrincipalSource, isRepresentedSource, isRestartContinuation, scopedChatEvents } from '../input-source.js';
import { computerScope, permitsWindow, scopeAllows } from './scope.js';
import { BrowserBackend } from './browser.js';
import { DesktopBackend } from './desktop.js';
import type { ComputerBackend, ComputerContent, PreparedAction } from './backend.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    nanoComputer: ComputerHost;
  }
}

type Surface = 'browser' | 'desktop';
type Call = { surface: Surface; action: string; input?: Record<string, unknown>; request_ref?: string };
type OwnerRequest = { id: string; text: string; ref: string; read?: string; ownerContext?: string };
type Seat = {
  root: Agent;
  controller: AbortController;
  request?: OwnerRequest;
  browser?: ComputerBackend;
  desktop?: ComputerBackend;
  busy?: string;
};
type Pending = {
  seat: Seat;
  action: PreparedAction;
  signal: AbortSignal;
  request?: OwnerRequest;
  releaseLock?: () => void;
  cleanupAbort?: () => void;
};
type WorkerCall = { seat: Seat; result?: ComputerContent[] };
type WorkerAuthRecord = {
  rootId: string;
  agentId: string;
  epoch: number;
  request: OwnerRequest;
};
type WorkerTurnAuth = {
  activeTurn: boolean;
  untrustedOrUnattended: boolean;
  hasDirectHuman: boolean;
  turnHasLiveInboxReads: boolean;
  request?: OwnerRequest;
};
type SurfaceLockWaiter = {
  signal: AbortSignal;
  resolve: (release: () => void) => void;
  reject: (error: unknown) => void;
  onAbort: () => void;
};
type SurfaceLockQueue = {
  locked: boolean;
  queue: SurfaceLockWaiter[];
};

const parameters = {
  type: 'object',
  properties: {
    surface: { enum: ['browser', 'desktop'] },
    action: { type: 'string' },
    input: { type: 'object', additionalProperties: true },
    request_ref: {
      type: 'string',
      description: 'Inbox message ID or direct IM message ID. Omit for the sole direct owner request or when running as a delegated worker.',
    },
  },
  required: ['surface', 'action'],
  additionalProperties: false,
} as const;

const unattendedChannels = new Set(['heartbeat', 'proactive_review', 'proactive_nightly', 'event-source-diagnostic']);

/** Recognize direct requests to use the current clipboard, without interpreting quotations or subordinate clauses. */
export function requestsClipboard(text: string): boolean {
  const zh =
    /^(?:请|帮我|请帮我)?(?:把我刚复制的(?:内容|文字|文本)(?:整理(?:一下)?|总结(?:一下)?|翻译(?:一下)?)|(?:读取|读一下|整理|总结|翻译)(?:一下)?(?:我刚复制的(?:内容|文字|文本)|(?:我的|系统)?剪贴板(?:里|中|上)?的?(?:内容|文字|文本)?))$/u;
  const en =
    /^(?:please )?(?:read|summarize|organize|translate) (?:my (?:current )?clipboard(?: contents)?|what i (?:just )?copied)$/i;
  const instruction = text
    .trim()
    .replace(/[。.!！]+$/u, '')
    .trim();
  return zh.test(instruction) || en.test(instruction);
}

/** A root turn and each authorized worker own distinct backend connections, serialized per surface within this runtime partition. */
export class ComputerHost {
  private roots = new Map<string, Seat>();
  private workers = new Map<string, Seat>();
  private workerAuth = new Map<string, WorkerAuthRecord>();
  private calls = new Map<string, WorkerCall>();
  private prepared = new Map<ToolExecution['token'], Pending>();
  private grantEpoch = new Map<string, number>();
  private revokedAt = new Map<string, number>();
  private direct = new Map<string, Set<string>>();
  private surfaceLocks: Record<Surface, SurfaceLockQueue> = {
    browser: { locked: false, queue: [] },
    desktop: { locked: false, queue: [] },
  };
  constructor(
    private ctx: Context,
    private bindings: Map<string, SessionBinding>,
    private config: (a: Agent) => AgentConfiguration | undefined,
    private remoteLock?: {
      acquire(surface: Surface, signal: AbortSignal): Promise<() => void>;
    },
  ) {
    ctx.provide('nanoComputer', this);
    ctx.on('session/event', (session, event) => {
      if (event.type === 'user/message' && isPrincipalSource(event.data.source) && event.data.source.computerOwnerRequest) {
        const live = this.direct.get(session.id) ?? new Set<string>();
        live.add(event.data.id);
        this.direct.set(session.id, live);
      }
      if (event.type === 'turn/end') {
        this.endRoot(session.id);
      }
    });
    ctx.on('agent/disposed', ({ agent }) => {
      this.revokedAt.delete(agent.id);
      this.endRoot(agent.id);
      // Only clear workerAuth when the owning root session itself is disposed;
      // a DSH child subagent disposing between turns retains its epoch-stamped workerAuth for follow-ups.
      if (this.bindings.has(agent.id) || [...this.workerAuth.values()].some((entry) => entry.rootId === agent.id)) {
        this.clearRootWorkers(agent.id);
      } else {
        this.releaseWorkerSeat(agent.id, { clearAuth: false });
      }
    });
    ctx.on('tools/result', (exec) => {
      this.release(exec);
    });
    ctx.effect(() => async () => {
      await Promise.all([...this.roots.values(), ...this.workers.values()].map((seat) => this.close(seat)));
      this.roots.clear();
      this.workers.clear();
      this.workerAuth.clear();
    });
  }

  register(scope: Context) {
    scope.tools.register({
      name: 'computer_use',
      description:
        'Browse interactive or signed-in webpages in Chrome (background daily profile or clean isolated browser) and operate native desktop app windows when web_fetch/CLI are insufficient or user state lives in an app. Call describe or status first.',
      parameters,
      output: {
        schema: {
          type: 'object',
          properties: { content: { type: 'array', items: { type: 'object', additionalProperties: true } } },
          required: ['content'],
        },
        render: (_args, value) => (value as unknown as { content: ContentBlock[] }).content,
      },
      execute: async (_args, exec) => ({ content: await this.execute(exec) }),
    });
  }

  private enabled(root: Agent) {
    return !!this.bindings.get(root.id) && this.config(root)?.toolAllowlist?.includes('computer_use');
  }

  private isOwnerRepresentedMessage(
    root: Agent,
    source: MessageSource | undefined,
    binding = this.bindings.get(root.id),
  ): source is MessageSourceMap['nano-represented'] {
    if (!binding?.ownerId || this.config(root)?.personal || !isRepresentedSource(source) || Boolean(source.pa_agent_id)) {
      return false;
    }
    if (source.representedAccountId && source.representedAccountId === binding.ownerId) {
      return true;
    }
    const repId = source.represents?.id ?? representedPrincipal(source.sender)?.id;
    const ownerRef = (binding as { ownerRef?: string }).ownerRef;
    return Boolean(repId && (repId === binding.ownerId || (ownerRef && repId === ownerRef)));
  }

  private isAuthorizedDirectOwnerSource(
    root: Agent,
    source: MessageSource | undefined,
    binding = this.bindings.get(root.id),
  ): source is MessageSourceMap['nano-user' | 'nano-human' | 'nano-represented'] {
    if (!binding?.ownerId || !source) return false;
    if (isHumanSource(source)) {
      return source.actorId === binding.ownerId && !source.pa_agent_id;
    }
    return this.isOwnerRepresentedMessage(root, source, binding);
  }

  private acquireSurfaceLock(surface: Surface, signal: AbortSignal): Promise<() => void> {
    if (this.remoteLock) {
      return this.remoteLock.acquire(surface, signal);
    }
    if (signal.aborted) {
      return Promise.reject(signal.reason ?? new Error('Computer operation aborted'));
    }
    const lock = this.surfaceLocks[surface];
    const makeRelease = () => {
      let released = false;
      return () => {
        if (released) return;
        released = true;
        while (lock.queue.length > 0) {
          const next = lock.queue.shift()!;
          next.signal.removeEventListener('abort', next.onAbort);
          if (next.signal.aborted) {
            next.reject(next.signal.reason ?? new Error('Computer operation aborted'));
            continue;
          }
          next.resolve(makeRelease());
          return;
        }
        lock.locked = false;
      };
    };
    if (!lock.locked) {
      lock.locked = true;
      return Promise.resolve(makeRelease());
    }
    return new Promise<() => void>((resolve, reject) => {
      const waiter: SurfaceLockWaiter = {
        signal,
        resolve,
        reject,
        onAbort: () => {
          const idx = lock.queue.indexOf(waiter);
          if (idx >= 0) lock.queue.splice(idx, 1);
          reject(signal.reason ?? new Error('Computer operation aborted'));
        },
      };
      signal.addEventListener('abort', waiter.onAbort, { once: true });
      lock.queue.push(waiter);
    });
  }

  /** Whether a first-level worker currently holds a live delegated computer seat. */
  hasWorkerSeat(workerId: string): boolean {
    return this.workers.has(workerId);
  }

  /** Return the live delegated seat metadata for a first-level worker, if bound. */
  workerSeat(workerId: string): { root: Agent; request?: OwnerRequest } | undefined {
    const seat = this.workers.get(workerId);
    return seat ? { root: seat.root, request: seat.request } : undefined;
  }

  /** Release a worker's active computer seat, optionally clearing its cross-turn authorization record. */
  releaseWorkerSeat(workerId: string, options?: { clearAuth?: boolean }): void {
    const clearAuth = options?.clearAuth === true;
    const saved = this.workerAuth.get(workerId);
    if (clearAuth) this.workerAuth.delete(workerId);
    const seat = this.workers.get(workerId);
    if (!seat) return;
    this.workers.delete(workerId);
    const agentId = this.bindings.get(seat.root.id)?.agentId ?? saved?.agentId;
    if (agentId && typeof this.ctx.get === 'function') this.ctx.get('nanoConfiguration')?.refreshTools(agentId);
    void this.close(seat);
  }

  /** Clear all active worker seats and cross-turn authorization records owned by one root session. */
  clearRootWorkers(rootId: string): void {
    const affectedAgents = new Set<string>();
    for (const [id, auth] of [...this.workerAuth]) {
      if (auth.rootId === rootId) {
        this.workerAuth.delete(id);
        affectedAgents.add(auth.agentId);
      }
    }
    for (const [id, seat] of [...this.workers]) {
      if (seat.root.id !== rootId) continue;
      this.workers.delete(id);
      const agentId = this.bindings.get(seat.root.id)?.agentId;
      if (agentId) affectedAgents.add(agentId);
      void this.close(seat);
    }
    if (typeof this.ctx.get === 'function') {
      for (const agentId of affectedAgents) this.ctx.get('nanoConfiguration')?.refreshTools(agentId);
    }
  }

  /** Release computer authority immediately when the owner deselects the tool. */
  revokeAgent(agentId: string) {
    this.grantEpoch.set(agentId, (this.grantEpoch.get(agentId) ?? 0) + 1);
    for (const [id, auth] of [...this.workerAuth]) {
      if (auth.agentId === agentId) this.workerAuth.delete(id);
    }
    let releasedWorkerSeat = false;
    for (const [id, seat] of [...this.workers]) {
      if (this.bindings.get(seat.root.id)?.agentId !== agentId) continue;
      this.workers.delete(id);
      releasedWorkerSeat = true;
      void this.close(seat);
    }
    for (const [id, binding] of this.bindings)
      if (binding.agentId === agentId) {
        const seq = this.ctx.get('agents')?.get(SessionId(id))?.session.snapshotEvents().at(-1)?.seq;
        if (seq !== undefined) this.revokedAt.set(id, seq);
        this.endRoot(id);
      }
    if (releasedWorkerSeat && typeof this.ctx.get === 'function') this.ctx.get('nanoConfiguration')?.refreshTools(agentId);
  }

  private endRoot(id: string) {
    this.direct.delete(id);
    const seat = this.roots.get(id);
    this.roots.delete(id);
    if (seat) void this.close(seat);
  }

  private async close(seat: Seat) {
    seat.controller.abort();
    await Promise.allSettled([seat.browser?.close(), seat.desktop?.close()]);
  }

  /** Resolve one explicitly targeted or sole direct owner request for root-direct computer_use calls. */
  private async original(root: Agent, ref: string | undefined, signal: AbortSignal): Promise<OwnerRequest> {
    if (ref === 'current') ref = undefined;
    const binding = this.bindings.get(root.id);
    const owner = binding?.ownerId;
    const events = scopedChatEvents(root.session.snapshotEvents());
    const start = events.findLast((e) => e.type === 'turn/start' || e.type === 'turn/end');
    if (!owner || start?.type !== 'turn/start') throw new Error('No active owner request');
    const minRevoked = this.revokedAt.get(root.id);
    const afterReads =
      minRevoked !== undefined
        ? events
            .filter((ev) => ev.seq > minRevoked && ev.type === 'tool/result' && !ev.data.message.isError)
            .map((ev) => (ev as Extract<typeof ev, { type: 'tool/result' }>).data.message.toolCallId)
        : undefined;
    const matches = new Map<string, OwnerRequest>();
    const seenReads = new Set<string>();
    for (const e of events) {
      if (e.seq <= Math.max(start.seq, minRevoked ?? -1)) continue;
      if (e.type === 'user/message' && this.direct.get(root.id)?.has(e.data.id) && this.isAuthorizedDirectOwnerSource(root, e.data.source, binding)) {
        const src = e.data.source;
        if (
          src.computerOwnerRequest &&
          src.directHumanText &&
          (!ref || ref === e.data.id || ref === src.messageId || ref === src.computerOwnerRequest)
        )
          matches.set(src.messageId, { id: src.messageId, ref: src.messageId, text: src.directHumanText });
      }
      if (
        e.type !== 'tool/result' ||
        e.data.message.isError ||
        !this.ctx.get('nanoApproval')!.sources.isLiveInbox(root.id, e.data.message.toolCallId)
      )
        continue;
      const block = e.data.message.content.find((part) => part.type === 'text');
      if (!block || !ref) continue;
      let page: { messages?: Array<{ id: string; partial?: boolean }> };
      try {
        page = JSON.parse(block.text);
      } catch {
        continue;
      }
      if (!page.messages?.some((m) => m.id === ref && !m.partial)) continue;
      const read = e.data.message.toolCallId;
      if (seenReads.has(read)) continue;
      seenReads.add(read);
      const source = (await this.ctx
        .get('nanoProduct')!
        .call(
          'computer.request',
          { ref, read, ...(afterReads ? { afterReads } : {}) },
          { agent: root, signal, callId: ToolCallId(randomUUID()) },
        )) as {
        id: string;
        text: string;
        ownerContext?: string;
      } | null;
      if (source) matches.set(source.id, { ...source, ref, read });
    }
    if (matches.size !== 1)
      throw new Error(
        'Identify one complete owner instruction addressed to this Agent. For Inbox tasks pass its message ID as request_ref.',
      );
    return matches.values().next().value!;
  }

  /** Automatically inspect the current root turn for worker computer_use authorization without a manual ref parameter. */
  private async resolveWorkerTurnAuth(root: Agent, signal: AbortSignal): Promise<WorkerTurnAuth> {
    const binding = this.bindings.get(root.id);
    const owner = binding?.ownerId;
    const events = scopedChatEvents(root.session.snapshotEvents());
    const start = events.findLast((e) => e.type === 'turn/start' || e.type === 'turn/end');
    if (!owner || start?.type !== 'turn/start') {
      return { activeTurn: false, untrustedOrUnattended: false, hasDirectHuman: false, turnHasLiveInboxReads: false };
    }
    const minRevoked = this.revokedAt.get(root.id);
    const minSeq = Math.max(start.seq, minRevoked ?? -1);
    const afterReads =
      minRevoked !== undefined
        ? events
            .filter((ev) => ev.seq > minRevoked && ev.type === 'tool/result' && !ev.data.message.isError)
            .map((ev) => (ev as Extract<typeof ev, { type: 'tool/result' }>).data.message.toolCallId)
        : undefined;

    let untrustedOrUnattended = false;
    let hasDirectHuman = false;
    let latestDirectMatch: { seq: number; request: OwnerRequest } | undefined;

    for (const e of events) {
      if (e.seq <= start.seq || e.type !== 'user/message') continue;
      const source = (e.data as UserMessage).source;
      if (
        isRestartContinuation(source) || source?.kind === 'schedule' ||
        (source?.kind === 'nano-system' &&
          (String(source.channel) === 'external_event' || unattendedChannels.has(String(source.channel))))
      ) {
        untrustedOrUnattended = true;
        break;
      }
      if (isPrincipalSource(source)) {
        hasDirectHuman = true;
        if (!this.isAuthorizedDirectOwnerSource(root, source, binding)) {
          untrustedOrUnattended = true;
          break;
        }
        if (
          e.seq > minSeq &&
          this.direct.get(root.id)?.has(e.data.id) &&
          source.computerOwnerRequest &&
          source.directHumanText
        ) {
          latestDirectMatch = {
            seq: e.seq,
            request: { id: source.messageId, ref: source.messageId, text: source.directHumanText },
          };
        }
      }
    }

    if (untrustedOrUnattended) {
      return { activeTurn: true, untrustedOrUnattended: true, hasDirectHuman, turnHasLiveInboxReads: false };
    }

    let turnHasLiveInboxReads = false;
    let lastInboxReadHadOwnerMatch = false;
    let latestInboxMatch: { seq: number; request: OwnerRequest } | undefined;
    const seenPairs = new Set<string>();
    const approval = typeof this.ctx.get === 'function' ? this.ctx.get('nanoApproval') : undefined;
    const product = typeof this.ctx.get === 'function' ? this.ctx.get('nanoProduct') : undefined;
    const isPersonalRoot = Boolean(this.config(root)?.personal);

    for (const e of events) {
      if (e.seq <= minSeq) continue;
      if (
        e.type !== 'tool/result' ||
        e.data.message.isError ||
        !approval?.sources.isLiveInbox(root.id, e.data.message.toolCallId)
      )
        continue;
      const block = e.data.message.content.find((part) => part.type === 'text');
      if (!block) continue;
      let page: { messages?: Array<{ id?: unknown; partial?: boolean; sender?: Record<string, unknown> }> };
      try {
        page = JSON.parse(block.text);
      } catch {
        continue;
      }
      if (!Array.isArray(page.messages)) continue;
      turnHasLiveInboxReads = true;
      lastInboxReadHadOwnerMatch = false;
      const read = e.data.message.toolCallId;
      if (!product) continue;
      for (const m of page.messages) {
        if (typeof m.id !== 'string' || !m.id || m.partial) continue;
        if (m.sender?.type === 'system') continue;
        if (m.sender?.type === 'agent' && (isPersonalRoot || !representedPrincipal(m.sender))) continue;
        const pairKey = `${read}\0${m.id}`;
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);
        const source = (await product.call(
          'computer.request',
          { ref: m.id, read, ...(afterReads ? { afterReads } : {}) },
          { agent: root, signal, callId: ToolCallId(randomUUID()) },
        )) as { id: string; text: string; ownerContext?: string } | null;
        if (source) {
          lastInboxReadHadOwnerMatch = true;
          latestInboxMatch = { seq: e.seq, request: { ...source, ref: m.id, read } };
        }
      }
    }

    // Fail closed if the latest inbox(read) in this turn contained zero verified owner messages
    // so an earlier chat's inbox read cannot authorize a worker dispatched for a non-owner chat.
    if (turnHasLiveInboxReads && !lastInboxReadHadOwnerMatch) {
      return { activeTurn: true, untrustedOrUnattended: false, hasDirectHuman, turnHasLiveInboxReads: true };
    }

    const chosen =
      latestInboxMatch && latestDirectMatch
        ? latestInboxMatch.seq >= latestDirectMatch.seq
          ? latestInboxMatch.request
          : latestDirectMatch.request
        : latestInboxMatch?.request ?? latestDirectMatch?.request;

    return {
      activeTurn: true,
      untrustedOrUnattended: false,
      hasDirectHuman,
      turnHasLiveInboxReads,
      ...(chosen ? { request: chosen } : {}),
    };
  }

  private async verifyWorkerAuthNotWithdrawn(root: Agent, request: OwnerRequest, signal: AbortSignal): Promise<boolean> {
    if (request.read) {
      const product = typeof this.ctx.get === 'function' ? this.ctx.get('nanoProduct') : undefined;
      if (!product) return false;
      const current = (await product.call(
        'computer.request',
        { ref: request.ref, read: request.read },
        { agent: root, signal, callId: ToolCallId(randomUUID()) },
      )) as { id?: string; text?: string } | null;
      return current?.id === request.id && current?.text === request.text;
    }
    return scopedChatEvents(root.session.snapshotEvents()).some(
      (event) =>
        event.type === 'user/message' &&
        this.isAuthorizedDirectOwnerSource(root, event.data.source) &&
        event.data.source.messageId === request.id &&
        Boolean(event.data.source.computerOwnerRequest) &&
        event.data.source.directHumanText === request.text,
    );
  }

  private async resolveAuthorizedRequest(
    root: Agent,
    id: string,
    signal: AbortSignal,
    preserveExisting: boolean,
  ): Promise<{ agentId: string; epoch: number; request: OwnerRequest } | undefined> {
    if (!this.enabled(root)) return undefined;
    const agentId = this.bindings.get(root.id)!.agentId;
    const epoch = this.grantEpoch.get(agentId) ?? 0;
    const auth = await this.resolveWorkerTurnAuth(root, signal);
    signal.throwIfAborted();
    if (!this.enabled(root) || epoch !== (this.grantEpoch.get(agentId) ?? 0)) return undefined;
    if (auth.untrustedOrUnattended) return undefined;
    if (auth.request) return { agentId, epoch, request: auth.request };
    if (auth.hasDirectHuman || auth.turnHasLiveInboxReads) return undefined;
    if (!preserveExisting) return undefined;
    const saved = this.workerAuth.get(id);
    if (!saved || saved.rootId !== root.id || saved.epoch !== epoch) return undefined;
    const valid = await this.verifyWorkerAuthNotWithdrawn(root, saved.request, signal);
    signal.throwIfAborted();
    if (!valid || !this.enabled(root) || epoch !== (this.grantEpoch.get(agentId) ?? 0)) return undefined;
    return { agentId, epoch, request: saved.request };
  }

  private sessionOwnerContext(root: Agent, request: OwnerRequest): string {
    if (request.ownerContext) return request.ownerContext;
    const binding = this.bindings.get(root.id);
    if (!binding?.ownerId) return request.text;
    const minSeq = this.revokedAt.get(root.id) ?? -1;
    const history: string[] = [];
    for (const e of scopedChatEvents(root.session.snapshotEvents())) {
      if (e.seq <= minSeq) continue;
      if (
        e.type === 'user/message' &&
        this.isAuthorizedDirectOwnerSource(root, e.data.source, binding) &&
        e.data.source.directHumanText
      ) {
        history.push(e.data.source.directHumanText);
      }
    }
    if (!history.includes(request.text)) history.push(request.text);
    return history.join('\n');
  }

  /** Automatically bind or refresh a worker's computer seat from the current root turn, failing closed when unauthorized. */
  async bindWorker(
    root: Agent,
    id: string,
    signal: AbortSignal,
    options?: { preserveExisting?: boolean },
  ): Promise<(() => void) | undefined> {
    const preserveExisting = options?.preserveExisting === true;
    const resolved = await this.resolveAuthorizedRequest(root, id, signal, preserveExisting);
    if (!resolved) {
      this.releaseWorkerSeat(id, { clearAuth: true });
      return undefined;
    }
    const { agentId, epoch, request } = resolved;
    this.workerAuth.set(id, { rootId: root.id, agentId, epoch, request });
    const existing = this.workers.get(id);
    if (existing && existing.root === root) {
      // Refresh in place so multi-turn follow-ups keep open browser tabs / bound windows intact.
      existing.request = request;
      return () => {
        if (this.workers.get(id) === existing) {
          this.workers.delete(id);
          if (typeof this.ctx.get === 'function') this.ctx.get('nanoConfiguration')?.refreshTools(agentId);
          void this.close(existing);
        }
      };
    }
    if (existing) {
      this.workers.delete(id);
      void this.close(existing);
    }
    const seat: Seat = { root, request, controller: new AbortController() };
    this.workers.set(id, seat);
    if (typeof this.ctx.get === 'function') this.ctx.get('nanoConfiguration')?.refreshTools(agentId);
    return () => {
      if (this.workers.get(id) === seat) {
        this.workers.delete(id);
        if (typeof this.ctx.get === 'function') this.ctx.get('nanoConfiguration')?.refreshTools(agentId);
        void this.close(seat);
      }
    };
  }

  /** Synchronize workerAuth without allocating a live Seat (for running CLI workers without nano-computer MCP). */
  async syncWorkerAuthOnly(root: Agent, id: string, signal: AbortSignal): Promise<boolean> {
    const resolved = await this.resolveAuthorizedRequest(root, id, signal, true);
    if (!resolved) {
      this.workerAuth.delete(id);
      return false;
    }
    this.workerAuth.set(id, { rootId: root.id, agentId: resolved.agentId, epoch: resolved.epoch, request: resolved.request });
    return true;
  }

  async callWorker(root: Agent, id: string, args: unknown, signal: AbortSignal): Promise<ComputerContent[]> {
    const seat = this.workers.get(id);
    if (!seat || seat.root !== root || !this.enabled(root)) throw new Error('Computer assignment has ended');
    const boundSignal = AbortSignal.any([signal, seat.controller.signal]);
    const modelSelection = root.model.current() ?? { provider: root.options.provider!, model: root.options.model! };
    const toolSet = await root.ctx.tools.resolve({ agent: root, modelSelection, signal: boundSignal });
    const callId = ToolCallId(randomUUID());
    const origin: WorkerCall = { seat };
    this.calls.set(callId, origin);
    try {
      const batch = await root.ctx.tools.execute({
        agent: root,
        toolSet,
        signal: boundSignal,
        calls: [{ id: callId, type: 'tool-call', name: 'computer_use', arguments: JSON.stringify(args) }],
      });
      const result = batch.results[0]?.result;
      if (!result || result.isError || !origin.result)
        throw new Error(
          result?.content
            .filter((x) => x.type === 'text')
            .map((x) => x.text)
            .join('\n') || 'Computer operation denied',
        );
      return origin.result;
    } finally {
      this.calls.delete(callId);
      toolSet.dispose();
    }
  }

  /** Bind the exact prepared operation to DSH's opaque execution identity until dispatch. */
  async prepare(exec: ToolExecution) {
    const caller = exec.agent;
    if (!caller) throw new Error('Computer use is disabled for this caller');
    const args = exec.arguments as Call;
    const workerCall = this.calls.get(exec.callId);
    const directWorkerSeat = !workerCall ? this.workers.get(caller.id) : undefined;
    const boundWorkerSeat = workerCall?.seat ?? directWorkerSeat;
    const ownerRoot = boundWorkerSeat?.root ?? caller;
    if (!this.enabled(ownerRoot)) throw new Error('Computer use is disabled for this caller');
    let seat = boundWorkerSeat ?? this.roots.get(ownerRoot.id);
    if (!seat) {
      seat = { root: ownerRoot, controller: new AbortController() };
      this.roots.set(ownerRoot.id, seat);
    }
    if (seat.busy) throw new Error('This computer task already has a pending operation');
    seat.busy = exec.callId;
    const signal = AbortSignal.any([exec.signal, seat.controller.signal]);
    let releaseLock: (() => void) | undefined;
    try {
      const observation = ['status', 'describe'].includes(args.action);
      if (args.action !== 'describe') {
        releaseLock = await this.acquireSurfaceLock(args.surface, signal);
      }
      let request = boundWorkerSeat?.request;
      if (!observation && !request) request = await this.original(ownerRoot, args.request_ref, signal);
      if (!boundWorkerSeat && request && seat.request && seat.request.id !== request.id)
        throw new Error('This seat belongs to another owner request in the current turn');
      if (request && !observation) {
        const scope = computerScope(request.text, requestsClipboard(request.text));
        if (!scopeAllows(request.text, scope, args.surface, args.action, args.input ?? {}))
          throw new Error(
            args.action === 'read_clipboard'
              ? 'Reading the system clipboard requires a direct owner request.'
              : scope.isolatedOnly
                ? 'The owner requested an isolated browser profile; set mode="isolated".'
                : 'This computer operation is not permitted for a clipboard-only request.',
          );
        seat.request = request;
      }
      const backend =
        args.surface === 'browser'
          ? (seat.browser ??= new BrowserBackend(ownerRoot.session.header.cwd!))
          : (seat.desktop ??= new DesktopBackend(ownerRoot.session.header.cwd));
      const action = await backend.prepare(args.action, args.input ?? {}, signal);
      const ownerContext = request ? this.sessionOwnerContext(ownerRoot, request) : '';
      if (action.window && (!request || !permitsWindow(ownerContext, action.window)))
        throw new Error('Name the intended window title in the owner request.');
      if (action.access === 'system_clipboard' && (!request || !requestsClipboard(request.text)))
        throw new Error(
          'Reading the system clipboard requires a direct owner request such as “把我刚复制的内容整理一下”.',
        );
      signal.throwIfAborted();
      const onAbort = () => this.release(exec);
      signal.addEventListener('abort', onAbort, { once: true });
      const cleanupAbort = () => signal.removeEventListener('abort', onAbort);
      this.prepared.set(exec.token, { seat, action, signal, request, releaseLock, cleanupAbort });
      return {
        access: action.access,
        target: action.evidence,
        ownerRequest: request?.text,
        ...(ownerContext && ownerContext !== request?.text ? { ownerContext } : {}),
        source: request?.id,
      };
    } catch (error) {
      releaseLock?.();
      delete seat.busy;
      throw error;
    }
  }

  /** Idempotently release a prepared computer operation, its seat busy guard, and its surface lock. */
  release(exec: Pick<ToolExecution, 'token'>) {
    const pending = this.prepared.get(exec.token);
    if (pending) {
      this.prepared.delete(exec.token);
      delete pending.seat.busy;
      pending.cleanupAbort?.();
      pending.releaseLock?.();
    }
  }

  private async execute(exec: ToolRunContext) {
    const op = this.prepared.get(exec.token);
    if (!op || !exec.agent || !this.enabled(op.seat.root)) throw new Error('No approved computer operation remains');
    const { action, request, signal, seat } = op;
    const productExec = { ...exec, agent: seat.root };
    signal.throwIfAborted();
    if (request?.read) {
      const current = (await this.ctx
        .get('nanoProduct')!
        .call('computer.request', { ref: request.ref, read: request.read }, productExec)) as {
        id?: string;
        text?: string;
      } | null;
      if (current?.id !== request.id || current?.text !== request.text) throw new Error('Owner instruction withdrawn');
    } else if (
      request &&
      !scopedChatEvents(seat.root.session.snapshotEvents()).some(
        (event) =>
          event.type === 'user/message' &&
          this.isAuthorizedDirectOwnerSource(seat.root, event.data.source) &&
          event.data.source.messageId === request.id &&
          Boolean(event.data.source.computerOwnerRequest) &&
          event.data.source.directHumanText === request.text,
      )
    )
      throw new Error('Owner instruction withdrawn');
    if (
      action.access === 'system_clipboard' &&
      !(await this.ctx.get('nanoProduct')!.call('computer.claim', { id: request!.id }, productExec))
    )
      throw new Error('This instruction already consumed its clipboard read');
    signal.throwIfAborted();
    const blocks = await action.run(signal);
    const worker = this.calls.get(exec.callId);
    if (worker) worker.result = blocks;
    const content: PromptContentPart[] = blocks.map((block) =>
      block.type === 'text' ? block : { type: 'image', mediaType: block.mimeType as 'image/png', data: block.data },
    );
    return this.ctx.get('attachments')!.admitPromptContent(content);
  }
}
