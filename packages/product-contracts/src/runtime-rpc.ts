import {workStopTarget,turnInterruption} from './work-progress.js';
import { z } from 'zod';
import type { RuntimeWorkPage } from './index.js';
import type { TaskWaitInspection } from './task-execution.js';
import { bool, count, cursor, dataObject, evidence, id, ids, input, rpc, text } from './runtime-rpc-schema.js';
import { scheduleActions, type ScheduleAction, type ScheduleInput, type ScheduleOutput } from './runtime-rpc-schedule.js';
import { modelRun, runtimeEvent, runtimeWork } from './runtime-rpc-work.js';
import { registeredDshModelSchema, resolvedAcpWorkerLaunchConfigSchema, workerRuntimeCatalogItemSchema, workerRuntimeSchema } from './worker-runtimes.js';

export type {ScheduleAction, ScheduleInput, ScheduleOutput} from './runtime-rpc-schedule.js';

const session = {sessionId: id};
const agent = {agentId: id};
const accepted = z.object({acknowledged: z.literal(true)});
const durable = z.object({durable: z.literal(true)});
const ok = z.object({ok: z.literal(true)});
const content = z.array(z.discriminatedUnion('type', [
  z.object({type: z.literal('text'), text}),
  z.object({type: z.literal('image'), mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']), data: text, name: text.optional()}),
]));
const attachments = z.array(z.discriminatedUnion('kind', [
  z.object({kind: z.literal('chat'), conversationId: id, messageId: id, url: text}),
  z.object({kind: z.literal('workspace'), path: text}),
]).nullable());
export const credentialResumeSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('authorized'),
    consumerId: id,
    credentialSlot: id,
    deliveryMode: z.enum(['mcp', 'cli', 'ssh']).optional(),
    originalMessageId: id.optional(),
    targetConversationId: id,
    isOwnerPrivate: bool,
    mountedTools: ids.optional(),
    cliDelivery: z.enum(['env', 'file']).optional(),
    envNames: ids.optional(),
  }),
  z.object({
    status: z.enum(['cancelled', 'expired', 'revoked', 'ended']),
    consumerId: id,
    credentialSlot: id.optional(),
  }),
]);
export type CredentialResumeContext = z.infer<typeof credentialResumeSchema>;
const representedPrincipalSchema = z.object({ id, name: text });
const source = z.object({
  kind: z.enum(['human','represented','system']), actorId: id, channel: id, messageId: id,
  lifecycle_revision: count.optional(), nanoTeamChat: bool.optional(), trackReceipt: bool.optional(), directHumanText: text.optional(), computerOwnerRequest: text.optional(),
  taskSignals: z.array(z.object({messageId:id,human:bool})).optional(),
  humanTaskControl: dataObject.optional(), contextEnvelope: text.optional(), conversationId: id.optional(),
  sender: dataObject.optional(), represents: representedPrincipalSchema.optional(), representedAccountId: id.optional(),
  pa_agent_id: id.optional(), roleAccountId: id.optional(),
  senderSessionId: id.optional(), background_returns: z.array(dataObject).optional(),
  credentialResume: credentialResumeSchema.optional(),
  faultContext: z.object({ incidentBySource: z.record(id, id) }).optional(),
});
const snapshot = z.object({revision: id, allowed: ids, excluded: ids});
const receipt = z.object({operationId: id, path: text, beforeHash: text.nullable(), afterHash: text.nullable(),
  saved: bool, versionRecorded: bool, commit: text.optional(), error: text.optional()});
const fact = z.object({
  id, agentId: id, rootSessionId: id, sessionId: id, turn: count, kind: z.enum(['memory','skills']),
  action: text, path: text, name: text.optional(), scope: text.optional(), skill_root: text.optional(), reviewId: id.optional(),
});
const review = z.object({
  id, agentId: id, rootSessionId: id, childSessionId: id.optional(), at: z.number(), status: id,
  kind: z.enum(['memory', 'skills', 'combined', 'dreaming']), title: text.optional(), endedAt: z.number().optional(),
  summary: text.optional(), stage: z.enum(['extract', 'consolidate']).optional(),
  workMetrics: z.object({tool_count: count, model_request_state: z.enum(['none','requested']),
    model: text.optional(), usage: z.object({total_tokens: count}).optional()}).optional(),
});
const workflow = z.object({
  id, parentSessionId: id, inputIds: ids, meta: z.object({name: text, description: text}),
  startedAt: z.number(), endedAt: z.number(), usage: dataObject, logs: z.array(z.object({text})),
  result: z.object({value: z.unknown(), stopReason: z.enum(['completed','cancelled','error']), error: text.optional()}),
});
const wait: z.ZodType<TaskWaitInspection> = z.object({
  valid: bool, checked_at: text, reason_code: z.enum(['missing','inactive','expired','owner_or_session_mismatch','unavailable']).optional(),
  owner_agent_id: id.optional(), session_id: id.optional(), next_check_at: text.optional(), pending_occurrence_id: id.optional(),
});
const approval = z.object({
  time: z.number(), callId: id, tool: text, source: text, decision: text, reason: text, consecutive: count, total: count,
});

const methods = {
  'session.ensure': rpc(input({hasHandoff:bool.optional(),...session, ...agent, ownerId: id, ownerRef: id.optional(), cwd: id, revision: id}), z.object({...session, revision: id})),
  'session.lookup': rpc(input({...session, inputId: id}), evidence),
  'session.submit': rpc(input({...session, inputId: id, mode: z.enum(['followup','steer','inject']), content, source,
    attachmentSources: attachments.optional(), onlyIfIdle: bool.optional()}), z.union([
    evidence.extend({durable: z.literal(true)}),
    z.object({accepted: z.literal(false), busy: z.literal(true), busy_reason: z.enum(['running', 'queued', 'schedule_imminent', 'llm_unavailable']).optional()}),
    z.object({accepted: z.literal(false), withdrawn: z.literal(true), durable: z.literal(true)}),
  ])),
  'session.interruptTurn': rpc(input({...session,...agent,ownerId:id,turnId:id,nodeEpoch:z.int().positive(),
    operationId:id}).extend({lifecycle_revision:z.int().positive()}),turnInterruption),
  'session.cancelRetry': rpc(input({...session, ...agent, operationId:id, target:workStopTarget, stoppedAt:id}), z.object({claimed:bool})),
  'session.settleRetryStop': rpc(input({...session, operationId:id}), ok),
  'session.cancel': rpc(input({...session, expectedTurnId: id.optional(), stoppedAt: text.optional(), settleTaskContext: bool.optional()}), z.object({stopped: z.literal(true), wasRunning: bool})),
  'session.command': rpc(input({...session, id, action: z.enum(['compact','effort','config','workflows']), argument: text.optional()}), z.object({text, success: bool.optional()})),
  'session.observe': rpc(input({...session, afterSeq: cursor.optional()}), z.object({
    status: z.enum(['idle','running']), events: z.array(runtimeEvent), durable: z.literal(true), throughSeq: cursor,
    modelRuns: z.array(modelRun), modelVersion: text, approvals: z.array(approval),
  })),
  'session.recovery.probe': rpc(input({...session, afterSeq: cursor, localWork: bool}), z.object({live: bool, unseen: bool})),
  'session.export': rpc(input(session), z.object({path: id})),
  'session.fork': rpc(input({...session, messageId: id, operationId: id}), z.object({...session, revision: id, idMap: z.record(id, id)})),
  ...runtimeWork,
  'schedule.evidence': rpc(input(session), z.array(evidence.extend({
    messageId: id, scheduleId: id, scheduledAt: text.optional(), trigger: z.enum(['timed','manual']),
  }))),
  'schedule.wait.inspect': rpc(input({...session, ...agent, scheduleId: id}), wait),
  'task.context.passive': rpc(input({...session, ...agent, messages: z.array(z.object({
    inputId: id, conversationId: id, conversationRef: id.optional(), humanControl: dataObject.optional(), content,
  })), revoked: ids}), durable),
  'task.execution.block': rpc(input({...session, blocked: bool, workOperationId:id.optional()}), ok),
  'task.execution.changed': rpc(input(agent), ok),
  'runtime.timezone': rpc(input({timezone: id}), ok),
  'runtime.workers.catalog.updated': rpc(input({
    workerCatalog: z.array(workerRuntimeCatalogItemSchema),
    registeredDshModels: z.array(registeredDshModelSchema).optional(),
    workerRuntimes: z.array(workerRuntimeSchema).nonempty().optional(),
    acpWorkers: z.array(resolvedAcpWorkerLaunchConfigSchema).optional(),
  }), ok),
  'runtime.approval.reviewer.updated': rpc(input({
    reviewer: z.object({ provider: id, model: id }).nullable(),
  }), ok),
  'runtime.guardrail.updated': rpc(input({
    enabled: bool,
  }), ok),
  'runtime.clock.advance': rpc(
    input({nowMs: z.number().int().nonnegative(), settle: bool.optional(), clockOnly: bool.optional()}),
    z.object({nowMs: z.number().int().nonnegative()}),
  ),
  'knowledge.facts': rpc(input({}), z.object({facts: z.array(fact), reviews: z.array(review)})),
  'knowledge.acknowledge': rpc(input({id}), accepted),
  'knowledge.sources.pending': rpc(input(agent), z.object({pending: z.literal(true)})),
  'knowledge.sources.sync': rpc(input({...agent, snapshot}), z.union([z.object({mode: z.literal('legacy')}),
    z.object({generation: count, sourcesPending: bool, sources: snapshot.optional(), receipts: z.array(receipt), backupRoot: text})])),
  'workflow.pending': rpc(input({}), z.array(workflow)),
  'workflow.acknowledge': rpc(input({runId: id}), accepted),
  'approval.answer': rpc(input({requestId: id, decision: z.enum(['allowed-once', 'rejected']), reason: text.optional()}), z.object({answered: z.literal(true)})),
  'worker.thread.deliver': rpc(input({
    ...agent, ...session, workerId: id, threadTarget: id, messageId: id, bindingCreatedAt: z.number().optional(),
    mode: z.enum(['user_message', 'fallback_notice']), text,
    images: z.array(z.object({
      mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
      data: text,
      name: text.optional(),
    })).optional(),
  }), z.object({
    delivered: bool,
    state: z.enum(['starting', 'running', 'completed', 'failed', 'interrupted', 'missing']),
  })),
  'worker.thread.stop': rpc(input({
    ...agent, ...session, workerId: id,
    reason: z.enum(['stop_word', 'stop_command', 'undelegate', 'agent_disabled', 'scope_revoked']),
  }), z.object({
    stopped: bool,
    state: z.enum(['starting', 'running', 'completed', 'failed', 'interrupted', 'missing']),
  })),
  'worker.thread.release': rpc(input({
    ...agent, ...session, workerId: id, reason: text,
  }), z.object({ released: z.literal(true) })),
  'configuration.selection': rpc(input({...agent, cwd: id}), z.object({tools: ids, skills: z.array(z.object({name: id}))})),
  'pa.review': rpc(z.discriminatedUnion('kind', [
    input({...agent, kind: z.literal('input'), evidence: dataObject, sessionId: id.optional(), callId: id.optional()}),
    input({...agent, kind: z.literal('action'), evidence: dataObject, ...session, callId: id.optional()}),
  ]), z.object({
    decision: z.enum(['allow','deny','needs_owner','unavailable']),
    reason: text,
    error_code: z.enum(['context_overflow']).optional(),
    incident: z.object({reason: text}).optional(),
    decisions: z.array(z.object({
      id,
      decision: z.enum(['allow','deny','needs_owner','unavailable']),
      reason: text,
      incident: z.object({reason: text}).optional(),
    })).optional(),
  })),
};

type OrdinaryMethod = keyof typeof methods;
export type RuntimeMethod = OrdinaryMethod | 'schedule.command';
export type RuntimeInput<K extends RuntimeMethod> = K extends OrdinaryMethod ? z.output<(typeof methods)[K]['input']> : ScheduleInput<ScheduleAction>;
export type RuntimeRequestInput<K extends RuntimeMethod, A extends ScheduleAction = ScheduleAction> = RuntimeInput<K> & (K extends 'schedule.command' ? {action: A} : unknown);
export type RuntimeOutput<K extends RuntimeMethod, A extends ScheduleAction = ScheduleAction> = K extends OrdinaryMethod ? z.output<(typeof methods)[K]['result']> : ScheduleOutput<A>;
export const runtimeMethods: readonly RuntimeMethod[] = [...Object.keys(methods) as OrdinaryMethod[], 'schedule.command'];
/** Check whether a transport method belongs to the public product port. */
export function isRuntimeMethod(value: string): value is RuntimeMethod {
  return value === 'schedule.command' || Object.hasOwn(methods, value);
}

export interface RuntimeRequest {
  <K extends RuntimeMethod, A extends ScheduleAction = ScheduleAction>(method: K, input: RuntimeRequestInput<NoInfer<K>, A>): Promise<RuntimeOutput<K, A>>;
}
type Handler<I, O> = (input: I) => O | Promise<O>;
export type ScheduleHandlerMap = {[A in ScheduleAction]: Handler<ScheduleInput<A>, ScheduleOutput<A>>};
export type RuntimeHandlerMap = {[K in OrdinaryMethod]: Handler<RuntimeInput<K>, RuntimeOutput<K>>} & {'schedule.command': ScheduleHandlerMap};

export class RuntimeRpcValidationError extends Error {}
function schemaFor(method: RuntimeMethod, input: unknown) {
  if (method !== 'schedule.command') return methods[method];
  const action = input && typeof input === 'object' && 'action' in input ? input.action : undefined;
  if (typeof action !== 'string' || !Object.hasOwn(scheduleActions, action)) throw new RuntimeRpcValidationError('Invalid schedule.command input at action');
  return scheduleActions[action as ScheduleAction];
}

function checked<T>(schema: z.ZodType, method: RuntimeMethod, side: 'input' | 'result', value: unknown): T {
  const check = schema.safeParse(value);
  if (!check.success) {
    const path = check.error.issues[0]?.path.join('.') || '<root>';
    throw new RuntimeRpcValidationError(`Invalid ${method} ${side} at ${path}`);
  }
  // The schema validates product fields. Returning the wire object retains native extensions and nested identities.
  return value as T;
}

/**
 * Validate untrusted stdio input before dispatching any product operation.
 *
 * Args:
 *   method: Registered product method selected by the transport.
 *   raw: Incoming parameters, including lifecycle metadata where present.
 * Returns:
 *   The original parameters with their validated product type.
 */
export function decodeRuntimeInput<K extends RuntimeMethod>(method: K, raw: unknown): RuntimeInput<K> {
  return checked(schemaFor(method, raw).input, method, 'input', raw);
}

/**
 * Validate a result before it affects routing, persistence or the consuming product.
 *
 * Args:
 *   method: Method of the originating request.
 *   input: Original parameters selecting the schedule action or Work cursor.
 *   raw: Untrusted transport result.
 * Returns:
 *   The original result, including extension fields and native event bodies.
 */
export function decodeRuntimeResult<K extends RuntimeMethod, A extends ScheduleAction = ScheduleAction>(
  method: K, input: RuntimeRequestInput<NoInfer<K>, A>, raw: unknown,
): RuntimeOutput<K, A> {
  const result = checked<RuntimeOutput<K, A>>(schemaFor(method, input).result, method, 'result', raw);
  if (method === 'session.work.root' || method === 'session.work.child') {
    const page = result as RuntimeWorkPage;
    const {afterSeq = -1, stoppedRevision} = input as RuntimeInput<'session.work.root'>;
    // A root may advance only its worker or Inbox confirmations while the native cursor stays fixed.
    const acknowledgements = method === 'session.work.root' &&
      (page.workerChanges?.length || (stoppedRevision === undefined && page.inboxDelivered?.length));
    // Only native inheritance can advance past offsets absent from this page.
    const firstOffset = page.events[0] ? page.events[0].seq - 1 : page.throughSeq;
    if (firstOffset < afterSeq ||
        (page.inheritedThroughSeq !== undefined ? page.inheritedThroughSeq !== firstOffset || firstOffset <= afterSeq :
          firstOffset !== afterSeq) ||
        (page.more && !page.events.length && !acknowledgements))
      throw new RuntimeRpcValidationError(`Invalid ${method} result at throughSeq`);
  }
  return result;
}

/**
 * Adapt a transport at the first product consumer.
 *
 * Args:
 *   raw: Transport callback scoped to the correct host and generation.
 * Returns:
 *   A typed request function that verifies each successful reply once.
 */
export function typedRuntimeRequest(raw: (method: RuntimeMethod, input: RuntimeInput<RuntimeMethod>) => Promise<unknown>): RuntimeRequest {
  return async (method, input) => decodeRuntimeResult(method, input, await raw(method, input));
}

/**
 * Invoke the handler corresponding to an already validated method and action.
 *
 * Args:
 *   handlers: The host's complete, checked registration table.
 *   method: Product method to dispatch.
 *   input: Parameters returned by decodeRuntimeInput.
 * Returns:
 *   The handler's synchronous or asynchronous result.
 */
export function invokeRuntimeHandler<K extends RuntimeMethod>(handlers: RuntimeHandlerMap, method: K, input: RuntimeInput<NoInfer<K>>): RuntimeOutput<K> | Promise<RuntimeOutput<K>> {
  // TypeScript does not retain the correlation of a dynamic index with the argument.
  const handler = method === 'schedule.command'
    ? handlers['schedule.command'][(input as ScheduleInput<ScheduleAction>).action]
    : handlers[method as OrdinaryMethod];
  return (handler as unknown as Handler<RuntimeInput<K>, RuntimeOutput<K>>)(input);
}

/**
 * Dispatch an untrusted request through the product contract.
 *
 * Args:
 *   handlers: The host's complete, checked registration table.
 *   method: Product method selected by the transport.
 *   raw: Untrusted parameters.
 * Returns:
 *   The selected handler's result, after successful input validation.
 */
export function dispatchRuntime<K extends RuntimeMethod>(handlers: RuntimeHandlerMap, method: K, raw: unknown) {
  return invokeRuntimeHandler(handlers, method, decodeRuntimeInput(method, raw));
}

export * from './runtime-notification.js';
export * from './runtime-control-rpc.js';
export * from './runtime-product-call.js';
import {checkProductCall} from './runtime-product-call.js';

import {evaluationControl, runtimeControlMethods, type RuntimeControlMethod} from './runtime-control-rpc.js';

export type RpcCarrier = 'stdio' | 'evaluation';

/** Resolve the complete method table before admitting bytes to a product peer. */
export function knownWireMethod(carrier: RpcCarrier, method: string): boolean {
  return carrier === 'stdio' ? isRuntimeMethod(method) || Object.hasOwn(runtimeControlMethods, method) : Object.hasOwn(evaluationControl, method);
}

/** A request is checked at the receiver and its reply is checked by the originating peer. */
export function validateWireValue(carrier: RpcCarrier, method: string, side: 'input'|'result', params: unknown, value: unknown): void {
  if (carrier === 'stdio' && isRuntimeMethod(method)) {
    if (side === 'input') decodeRuntimeInput(method, value);
    else decodeRuntimeResult(method, params as RuntimeInput<typeof method>, value);
    return;
  }
  const table = carrier === 'stdio' ? runtimeControlMethods : evaluationControl;
  if (!Object.hasOwn(table, method)) throw new RuntimeRpcValidationError(`Unknown ${carrier} method: ${method}`);
  const schema = carrier === 'stdio' ? runtimeControlMethods[method as RuntimeControlMethod] : evaluationControl[method as keyof typeof evaluationControl];
  if (carrier === 'stdio' && method === 'product.call') checkProductCall(side, params, value);
  const result = schema[side].safeParse(value);
  if (!result.success) throw new RuntimeRpcValidationError(`Invalid ${method} ${side} at ${result.error.issues[0]?.path.join('.') || '<root>'}`);
}
