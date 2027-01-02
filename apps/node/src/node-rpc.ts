import {decodeNodeInput,nodeCommands,type NodeCommand,type NodeParams,type NodeHandlers} from '@nano/product-contracts/node-rpc';

type Send = (type:string,payload:Record<string,unknown>)=>Promise<unknown>;

export interface DispatchNodeCommandOptions {
  /** Estimated local-minus-server wall clock skew in ms, used only when legacy IM omits `timeout_ms`. */
  clockSkewMs?: number;
  /** Optional slow/failed RPC diagnostic sink (defaults to stderr JSON lines when omitted in Node). */
  onDiagnostic?: (event: Record<string, unknown>) => void;
  /** Emit a slow RPC diagnostic when total duration reaches this threshold in ms. */
  slowThresholdMs?: number;
}

const DEFAULT_SLOW_RPC_MS = 3_000;

/** Await the reply's relay ACK inside the existing admission scope. Inspections may cancel without replying. */
export async function dispatchNodeCommand<K extends NodeCommand>(
  command:K,
  payload:Record<string,unknown>,
  handlers:NodeHandlers,
  nodeId:string,
  send:Send,
  options:DispatchNodeCommandOptions = {},
):Promise<void> {
  const requestId = payload.request_id;
  if (typeof requestId !== 'string' || !requestId) throw new Error(`Invalid ${command} field request_id`);
  const spec = nodeCommands[command];
  const startedAt = Date.now();
  let replyMs = 0;
  let replied = false;
  const reply = async (result:object) => {
    const replyStart = Date.now();
    await send(spec.responseType,{...result,request_id:requestId,node_id:nodeId});
    replyMs += Date.now() - replyStart;
    replied = true;
  };
  let input:NodeParams<K>;
  let deadlineAt: number | undefined;
  try {
    if (payload.deadline_at !== undefined && (typeof payload.deadline_at !== 'number' || !Number.isFinite(payload.deadline_at)))
      throw new Error(`Invalid ${command} field deadline_at`);
    if (payload.timeout_ms !== undefined && (typeof payload.timeout_ms !== 'number' || !Number.isFinite(payload.timeout_ms) || payload.timeout_ms < 0))
      throw new Error(`Invalid ${command} field timeout_ms`);
    deadlineAt = typeof payload.timeout_ms === 'number'
      ? Date.now() + payload.timeout_ms
      : typeof payload.deadline_at === 'number'
        ? payload.deadline_at + (options.clockSkewMs ?? 0)
        : undefined;
    input = decodeNodeInput(command,payload);
  } catch (error) {
    if (!spec.invalid) throw error;
    await reply(spec.invalid);
    return;
  }
  const action =
    input && typeof input === 'object' && 'action' in input && typeof (input as { action?: unknown }).action === 'string'
      ? (input as { action: string }).action
      : undefined;
  const slowThresholdMs = options.slowThresholdMs ?? DEFAULT_SLOW_RPC_MS;
  const handlerStart = Date.now();
  try {
    const result = await handlers[command](input,{requestId,deadlineAt},reply);
    const handlerMs = Date.now() - handlerStart;
    if (result !== undefined) await reply(result);
    const totalMs = Date.now() - startedAt;
    if (totalMs >= slowThresholdMs) {
      options.onDiagnostic?.({
        component: 'node.rpc',
        event: 'rpc_slow',
        node_id: nodeId,
        command,
        ...(action ? { action } : {}),
        request_id: requestId,
        handler_ms: handlerMs,
        reply_ms: replyMs,
        total_ms: totalMs,
        replied,
      });
    }
  } catch (error) {
    options.onDiagnostic?.({
      component: 'node.rpc',
      event: 'rpc_failed',
      node_id: nodeId,
      command,
      ...(action ? { action } : {}),
      request_id: requestId,
      total_ms: Date.now() - startedAt,
      replied,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}
