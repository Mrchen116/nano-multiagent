import {z} from 'zod';
import {bool, count, id, text} from './runtime-rpc-schema.js';
import {externalCliWorkerRuntimeSchema, workerModelOptionSchema} from './worker-runtimes.js';

const session = {sessionId:id};
const origin = {...session, rootSessionId:id.optional(), workChild:bool.optional()};
const agent = {agentId:id};
const chunk = z.object({type:id, text:text.optional()});
const stream = z.discriminatedUnion('type', [
  z.object({type:z.literal('start'), attemptId:id, turn:count}),
  z.object({type:z.literal('chunk'), attemptId:id, index:count, chunk}),
  z.object({type:z.literal('end'), attemptId:id}),
]);

// Product subscribers read a wake-up hint; durable session/workflow bodies are fetched separately.
export const runtimeNotifications = {
  'configuration.cancel': z.object({}),
  'configuration.startup.progress': z.object({modules:count}),
  'configuration.catalog.changed': z.object({agentId:id.optional()}),
  'session.work.changed': z.object({...origin, childId:id.optional()}),
  'model.changed': z.object(origin),
  'session.event': z.object({...origin, event:z.object({
    seq:count,type:id,time:z.number(),data:z.object({id:id.optional(),source:z.object({kind:id,channel:text.optional()}).optional()}),
  })}),
  'session.liveness': z.object(session),
  'session.status': z.object({...session,status:z.enum(['running','idle'])}),
  'session.stream': z.object({...session,frame:stream}),
  'workflow.completed': z.object({id, parentSessionId:id}),
  'knowledge.changed': z.object({}),
  'model.setup.catalogChanged': z.object({provider:id}),
  'model.setup.notice': z.object({id,state:z.enum(['waiting','testing']),model:id.optional(),message:text.optional(),url:text.optional(),code:text.optional()}),
  'product.cancel': z.object({operationId:id}),
  'runtime.health.started': z.object({probe_id:id}),
  'runtime.workers.models.observed': z.object({runtime:externalCliWorkerRuntimeSchema,models:z.array(workerModelOptionSchema),
    defaultModel:text.nullable(),resolvedPath:text.nullish(),configFingerprint:text.optional()}),
  'heartbeat.subscription': z.object({...agent, enabled:bool}),
  'approval.request': z.object({...session,requestId:id,toolName:id,callId:id.optional(),reason:text.optional(),
    actionKind:text.optional(),actionTitle:text.optional(),locations:z.array(text).optional(),reasonCode:text.optional(),requestReason:text.optional(),
    toolInput:z.unknown().optional(),
    worker:z.object({workerId:id,label:text,runtime:id,runtimeDisplayName:text.optional(),isMainAgent:bool.optional()}).optional(),expiresAt:z.number().optional(), lifecycle_revision:count.optional()}),
  'approval.resolved': z.object({...session,requestId:id,outcome:z.enum(['allowed-once','rejected','cancelled','unavailable','timed_out'])}),
  'worker.thread.terminated': z.object({
    ...agent, ...session, workerId: id, threadTarget: id, bindingCreatedAt: z.number().optional(),
    state: z.enum(['failed', 'interrupted']), reason: text,
  }),
  'worker.thread.consumed': z.object({
    ...agent, ...session, workerId: id, threadTarget: id, bindingCreatedAt: z.number().optional(),
    messageIds: z.array(id).min(1),
  }),
};

export type RuntimeNotification = keyof typeof runtimeNotifications;
export type NotificationParams<N extends RuntimeNotification> = z.output<(typeof runtimeNotifications)[N]>;
export type RuntimeNotice = {[N in RuntimeNotification]: [method:N, params:NotificationParams<N>]}[RuntimeNotification];
export type RuntimeNotificationFrame = {[N in RuntimeNotification]: {jsonrpc:'2.0'; method:N; params:NotificationParams<N>}}[RuntimeNotification];
export type NotificationListener = (...notice:RuntimeNotice) => void;

/** Decode an untrusted notification before it reaches product listeners, retaining native extension fields. */
export function decodeRuntimeNotification(method:string, params:unknown): RuntimeNotice {
  if (!Object.hasOwn(runtimeNotifications, method)) throw new Error('Unknown runtime notification: '+method);
  const schema=runtimeNotifications[method as RuntimeNotification];
  const result=schema.safeParse(params);
  if (!result.success) throw new Error('Invalid runtime notification '+method+' at '+(result.error.issues[0]?.path.join('.') || '<root>'));
  return [method,params] as RuntimeNotice;
}
