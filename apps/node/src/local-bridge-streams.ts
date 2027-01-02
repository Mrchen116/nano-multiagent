import {
  localBridgeReply,
  type LocalBridgeRequest,
} from '@nano/product-contracts/desktop-local-wire';
import type { SessionBinding, TrajectoryScope } from '@nano/product-contracts';
import type { WorkItem, WorkTurnPage, WorkView } from '@nano/product-contracts/im-work-http';
import type { PartitionRuntime } from './runtime-partitions.js';

const toJsonValue = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

/** Transient live events that can be safely skipped under connection soft backpressure because durable snapshots/journal carry authoritative state. */
function isTransientWorkEvent(event: unknown): boolean {
  if (!event || typeof event !== 'object') return false;
  const kind = (event as { kind?: unknown }).kind;
  return kind === 'stream' || kind === 'progress';
}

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

export interface LocalBridgeWorkObserverEntry {
  agentId: string;
  ownerId: string;
  unsubscribe: () => void;
}

export interface LocalBridgeStreamContext {
  nodeId: string;
  ownerId: () => string;
  nodeEpoch: () => number | undefined;
  bindings: () => readonly SessionBinding[];
  runtime: Pick<PartitionRuntime, 'request'>;
  work?: LocalBridgeWorkProvider;
  activeObservers: Set<string>;
  activeWorkObservers: Map<string, LocalBridgeWorkObserverEntry>;
  sendFrame: (frame: unknown) => Promise<void>;
  sendChunked: (frame: unknown) => Promise<void>;
  isBackpressured: () => boolean;
  rpcId?: string;
}

type RequestOf<M extends LocalBridgeRequest['method']> = Extract<LocalBridgeRequest, { method: M }>;

export async function handleTrajectoryPrepare(
  msg: RequestOf<'local.trajectory.prepare'>,
  ctx: LocalBridgeStreamContext,
): Promise<void> {
  const { observerId, agentId, sessionId, ownerId, nodeEpoch } = msg;
  if (ownerId !== ctx.ownerId()) {
    await ctx.sendFrame(localBridgeReply('failure', { id: ctx.rpcId, ok: false, code: 'foreign_owner', message: 'Local node belongs to another owner' }));
    return;
  }
  const currentEpoch = ctx.nodeEpoch();
  if (nodeEpoch !== undefined && currentEpoch !== undefined && nodeEpoch !== currentEpoch) {
    await ctx.sendFrame(localBridgeReply('failure', { id: ctx.rpcId, ok: false, code: 'epoch_mismatch', message: 'Node binding epoch changed' }));
    return;
  }
  const agentBindings = ctx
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
    await ctx.sendFrame(localBridgeReply('failure', { id: ctx.rpcId, ok: false, code: 'not_found', message: '该执行不可访问' }));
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
      nodeId: ctx.nodeId,
      nodeEpoch: currentEpoch ?? nodeEpoch ?? 0,
    };
    try {
      prepared = await ctx.runtime.request('trajectory.prepare', scope);
      lastError = undefined;
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (!lastError) {
    ctx.activeObservers.add(observerId);
    await ctx.sendChunked(localBridgeReply('ready', { type: 'ready', observerId, ...(prepared as object) }));
  } else {
    await ctx.sendFrame(localBridgeReply('failed', {
      type: 'failed',
      observerId,
      message: lastError instanceof Error ? lastError.message : String(lastError),
    }));
  }
}

export async function handleTrajectoryAttachmentSources(
  msg: RequestOf<'local.trajectory.attachment_sources'>,
  ctx: LocalBridgeStreamContext,
): Promise<void> {
  const { observerId } = msg;
  if (!observerId || !ctx.activeObservers.has(observerId)) {
    await ctx.sendFrame(localBridgeReply('failure', { id: ctx.rpcId, ok: false, code: 'invalid_observer', message: 'Observer not active' }));
    return;
  }
  try {
    const raw = await ctx.runtime.request(
      'trajectory.call' as Parameters<PartitionRuntime['request']>[0],
      {
        observerId,
        method: 'trajectory/attachment-source',
        params: msg.params,
      } as never,
    );
    const sources = (raw as { value?: { sources?: unknown[] } } | null)?.value?.sources ?? [];
    await ctx.sendFrame(localBridgeReply('sources', {
      id: ctx.rpcId,
      ok: true,
      sources: Array.isArray(sources) ? sources : [],
    }));
  } catch (error) {
    await ctx.sendFrame(localBridgeReply('failure', {
      id: ctx.rpcId,
      ok: false,
      code: 'attachment_source_failed',
      message: error instanceof Error ? error.message : String(error),
    }));
  }
}

export async function handleTrajectoryRequest(
  msg: RequestOf<'local.trajectory.request'>,
  ctx: LocalBridgeStreamContext,
): Promise<void> {
  const { observerId, request } = msg;
  if (!ctx.activeObservers.has(observerId)) {
    await ctx.sendFrame(localBridgeReply('failure', { id: ctx.rpcId, ok: false, code: 'invalid_observer', message: 'Observer not active' }));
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
    await ctx.sendChunked(localBridgeReply('error', {
      type: 'error',
      observerId,
      requestId: request.requestId,
      code: 'read_only',
      message: '只允许读取原生轨迹',
    }));
    return;
  }
  if (reqType === 'call' && reqMethod === 'session/attachment' && msg.hostAttachmentAuthorized !== true) {
    await ctx.sendChunked(localBridgeReply('error', {
      type: 'error',
      observerId,
      requestId: request.requestId,
      code: 'attachment_forbidden',
      message: '无法验证附件访问权限',
    }));
    return;
  }
  try {
    const value = await ctx.runtime.request(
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
    await ctx.sendChunked(localBridgeReply('result', {
      type: 'result',
      observerId,
      requestId: request.requestId,
      value,
    }));
  } catch (error) {
    await ctx.sendChunked(localBridgeReply('error', {
      type: 'error',
      observerId,
      requestId: request.requestId,
      code: String(error).includes('generation_changed') ? 'generation_changed' : 'trajectory_read_failed',
      message: error instanceof Error ? error.message : String(error),
    }));
  }
}

export async function handleTrajectoryClose(
  msg: RequestOf<'local.trajectory.close'>,
  ctx: LocalBridgeStreamContext,
): Promise<void> {
  const { observerId } = msg;
  if (observerId && ctx.activeObservers.delete(observerId)) {
    await ctx.runtime.request('trajectory.close', { observerId }).catch(() => {});
  }
  await ctx.sendFrame(localBridgeReply('closed', { id: ctx.rpcId, ok: true }));
}

export async function handleWorkCheck(
  msg: RequestOf<'local.work.check'>,
  ctx: LocalBridgeStreamContext,
): Promise<void> {
  if (msg.ownerId !== ctx.ownerId()) {
    await ctx.sendFrame(localBridgeReply('failure', { id: ctx.rpcId, ok: false, code: 'foreign_owner', message: 'Local node belongs to another owner' }));
    return;
  }
  const result = ctx.work
    ? ctx.work.check(msg.agentId, msg.ownerId)
    : { available: false, node_id: ctx.nodeId, main_session_id: null };
  await ctx.sendFrame(localBridgeReply('workCheck', { id: ctx.rpcId, type: 'work_check', ok: true, result }));
}

export async function handleWorkPrepare(
  msg: RequestOf<'local.work.prepare'>,
  ctx: LocalBridgeStreamContext,
): Promise<void> {
  const { observerId, agentId, ownerId } = msg;
  if (ownerId !== ctx.ownerId()) {
    await ctx.sendFrame(localBridgeReply('failure', { id: ctx.rpcId, ok: false, code: 'foreign_owner', message: 'Local node belongs to another owner' }));
    return;
  }
  if (!ctx.work) {
    await ctx.sendFrame(localBridgeReply('workError', { type: 'work_error', observerId, code: 'unsupported', message: 'Local work stream is unavailable on this node' }));
    return;
  }
  const check = ctx.work.check(agentId, ownerId);
  const snapshot = check.available ? ctx.work.snapshot(agentId, ownerId) : null;
  if (!check.available || !snapshot) {
    await ctx.sendFrame(localBridgeReply('workError', { type: 'work_error', observerId, code: 'not_found', message: '该助手工作记录在当前本机节点不可访问' }));
    return;
  }
  const previous = ctx.activeWorkObservers.get(observerId);
  if (previous) {
    previous.unsubscribe();
    ctx.activeWorkObservers.delete(observerId);
  }
  const unsubscribe = ctx.work.subscribe(observerId, agentId, event => {
    if (ctx.isBackpressured() && isTransientWorkEvent(event)) return;
    void ctx.sendChunked(localBridgeReply('workEvent', { type: 'work_event', observerId, event: toJsonValue(event) }));
  });
  ctx.activeWorkObservers.set(observerId, { agentId, ownerId, unsubscribe });
  await ctx.sendChunked(localBridgeReply('workReady', { type: 'work_ready', observerId, snapshot: toJsonValue(snapshot) }));
}

export async function handleWorkRequest(
  msg: RequestOf<'local.work.request'>,
  ctx: LocalBridgeStreamContext,
): Promise<void> {
  const { observerId, requestId, action, sessionId, turnId, itemId, beforeTurn, beforeSeq, limit } = msg;
  const entry = ctx.activeWorkObservers.get(observerId);
  if (!entry || !ctx.work) {
    await ctx.sendFrame(localBridgeReply('workError', { type: 'work_error', observerId, requestId, code: 'invalid_observer', message: 'Work observer not active' }));
    return;
  }
  try {
    if (action === 'turns') {
      if (!sessionId) {
        await ctx.sendFrame(localBridgeReply('workError', { type: 'work_error', observerId, requestId, code: 'invalid_params', message: 'sessionId is required' }));
        return;
      }
      const value = ctx.work.turns(entry.agentId, entry.ownerId, { sessionId, beforeTurn, beforeSeq, limit });
      if (!value) {
        await ctx.sendFrame(localBridgeReply('workError', { type: 'work_error', observerId, requestId, code: 'not_found', message: '未找到对应执行记录' }));
        return;
      }
      await ctx.sendChunked(localBridgeReply('workResult', { type: 'work_result', observerId, requestId, value: toJsonValue(value) }));
      return;
    }
    if (action === 'item') {
      if (!sessionId || !turnId || !itemId) {
        await ctx.sendFrame(localBridgeReply('workError', { type: 'work_error', observerId, requestId, code: 'invalid_params', message: 'sessionId, turnId, and itemId are required' }));
        return;
      }
      const value = ctx.work.item(entry.agentId, entry.ownerId, { sessionId, turnId, itemId });
      if (!value) {
        await ctx.sendFrame(localBridgeReply('workError', { type: 'work_error', observerId, requestId, code: 'not_found', message: '未找到对应条目详情' }));
        return;
      }
      await ctx.sendChunked(localBridgeReply('workResult', { type: 'work_result', observerId, requestId, value: toJsonValue(value) }));
      return;
    }
  } catch (error) {
    await ctx.sendFrame(localBridgeReply('workError', {
      type: 'work_error',
      observerId,
      requestId,
      code: 'work_read_failed',
      message: error instanceof Error ? error.message : String(error),
    }));
  }
}

export async function handleWorkClose(
  msg: RequestOf<'local.work.close'>,
  ctx: LocalBridgeStreamContext,
): Promise<void> {
  const { observerId } = msg;
  const entry = ctx.activeWorkObservers.get(observerId);
  if (entry) {
    entry.unsubscribe();
    ctx.activeWorkObservers.delete(observerId);
  }
  await ctx.sendFrame(localBridgeReply('closed', { id: ctx.rpcId, ok: true }));
}
