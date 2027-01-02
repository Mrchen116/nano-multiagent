import {contactDelta} from './im-contacts.js';
import {eventDelivery,eventSourceManifest,EVENT_SOURCE_PROPOSAL_STATUSES} from './event-sources.js';
import { z } from 'zod';
import {gatewayInputs} from './im-gateway-inputs.js';
import {gatewayBusinessResult,gatewayChannelManifest,type GatewayBusinessResultName} from './im-gateway-results.js';
import {decodeChatStream,decodeAgentPublication} from './chat-codec.js';
import {agentFailureCategorySchema, agentHealthStateSchema, recipientStatusSchema, unavailableRecipientSchema} from './agent-health.js';
import type {ChatPublicationReceipt} from './chat.js';
import {decodeWorkBatch} from './work-event-codec.js';
import {workSyncCursor} from './work-sync.js';
import {settingsHttp} from './im-settings-http.js';
import {nodeCommands} from './node-rpc.js';
import type {TrajectoryScope} from './trajectory.js';
import type {AgentDeletionIntent} from './agent-deletion.js';
import { USER_STREAM_CLOSE_CODES, USER_NOTIFICATION_KINDS, type UserStreamNotificationHint } from './client-parity.js';
import { UserStreamRecoveryError,validateCanonicalUserStreamEvent } from './im-user-events.js';

const text = z.string();
export interface ImGatewayFrame {type:string;payload:Record<string,unknown>}

const id=text.min(1);
const agent=z.object({agent_id:id});
const operationId=z.object({operation_id:id});
const session=z.object({session_id:id});
const messageId=z.object({message_id:id});
const publication=z.object({
  conversation_id:id,message_id:id,target_kind:id,target_id:id,source_agent_id:id,
  recipient_status:recipientStatusSchema.optional(),
  recipient_health_category:agentFailureCategorySchema.nullish(),
  unavailable_recipients:z.array(unavailableRecipientSchema).optional(),
}) satisfies z.ZodType<ChatPublicationReceipt>;
const status=z.discriminatedUnion('found',[z.object({found:z.literal(false)}),publication.extend({found:z.literal(true)})]);

export const nodeNotices = {
  'channels.bootstrap.request':z.object({request_id:id,node_id:id,owner_id:id}),
  'channel.reconnect':z.object({channel_id:id,channel_revision:z.int()}),
  'trajectory.prepare':z.object({ticket:id,scope:z.object({observerId:id,rootAgentId:id,rootSessionId:id,sessionId:id,
    ownerId:id,nodeId:id,nodeEpoch:z.int()}) satisfies z.ZodType<TrajectoryScope>}),
  'trajectory.close':z.object({observer_id:id}),
  'event_source.reconcile':eventSourceManifest,
  'event.delivery':eventDelivery,
  'channel.reconcile':z.lazy(()=>gatewayChannelManifest),
  'agent.lifecycle.apply':settingsHttp.lifecycle.response,
  'agent.deletion.apply':agent.extend({operation_id:id,revision:z.int(),workspace:nodeCommands['agent.deletion.preview'].result.shape.workspace}) satisfies z.ZodType<AgentDeletionIntent>,
  'node.request.cancel':z.object({target_request_id:id}),
  'pa.observations.available':agent.extend({binding_id:id,epoch:z.int(),lifecycle_revision:z.int().optional()}),
  'credential.handoff.resolved':agent.extend({lifecycle_revision:z.int().optional()}),
  'agent.conversation.externalized':agent.extend({conversation_id:id}),
  'agent.scope.revoked':agent.extend({conversation_ids:z.array(id),operation_id:id.optional()}),
  'user.timezone':z.object({timezone:id}),
  'node.update.request':operationId,
  'task.execution.changed':agent,
  'node.streaming_delta':z.object({kind:z.literal('permission_response'),message_id:id,request_id:id,decision:id,reason:text.optional(),lifecycle_revision:z.int().nullish()}),
};
export type ToNodeRequest =
  | {[K in keyof typeof nodeNotices]: {type:K; payload:z.input<typeof nodeNotices[K]>}}[keyof typeof nodeNotices]
  | {type:keyof typeof nodeCommands | 'relay.message'; payload:object};

export function checkNodeNotice(type:string,payload:Record<string,unknown>) {
  if (Object.hasOwn(nodeNotices,type)) nodeNotices[type as keyof typeof nodeNotices].parse(payload);
}

export const receiptStatus = z.enum(['sent','accepted','completed','failed','read']);
export const nodeChatReceipt = z.union([
  z.looseObject({external_source_message_id:id,agent_id:id,delivery_status:receiptStatus}),
  z.looseObject({relay_task_id:text.min(1),occurred_at:z.string().optional(),delivery_status:receiptStatus.or(z.literal('skipped'))}),
]);

const specialInputs = {
  'agent.message':decodeAgentPublication,
  'node.streaming_delta':decodeChatStream,
  'agent.work.append':decodeWorkBatch,
  'node.delivery_receipt':(payload:unknown)=>nodeChatReceipt.parse(payload),
  'node.register':(payload:unknown)=>nodeRegistration.parse(payload),
};
type RequestName = keyof typeof specialInputs | keyof typeof gatewayInputs;
type ReceiptName = keyof typeof gatewayResults | GatewayBusinessResultName | 'node.streaming_delta';
type CompleteOperations = Exclude<RequestName,ReceiptName> | Exclude<ReceiptName,RequestName> extends never ? ReadonlySet<string> : never;
export const gatewayOperationNames: CompleteOperations = new Set([...Object.keys(gatewayInputs),...Object.keys(specialInputs)]);
const rpcReceipts: ReadonlySet<string> = new Set(Object.values(nodeCommands).map(command=>command.responseType));

/** Check the decoded frame without stripping extension fields used by domain handlers. */
export function checkNodeChatOperation(type:string,payload:Record<string,unknown>) {
  id.parse(payload.node_id);
  if (Object.hasOwn(specialInputs,type)) specialInputs[type as keyof typeof specialInputs](payload);
  else if (Object.hasOwn(gatewayInputs,type)) gatewayInputs[type as keyof typeof gatewayInputs].parse(payload);
  else if (rpcReceipts.has(type)) id.parse(payload.request_id); // The pending nodeCommands entry owns its result codec.
  else throw new TypeError('unsupported_message_type: '+type);
}

const correlations: Record<string, [string, string]> = {
  'agent.work.append': ['agent.work.ack', 'journal_id'],
  'conversation.query': ['conversation.query.result', 'request_id'],
  'task_graph.command': ['task_graph.result', 'request_id'],
  'task.context.sync': ['task.context.sync.result', 'request_id'],
  'task.execution.snapshot': ['task.execution.snapshot.result','request_id'],
  'task.execution.pause': ['task.execution.pause.result','request_id'],
  'task.execution.expire_waiting': ['task.execution.expire_waiting.result','request_id'],
  'channel.status': ['channel.status.result', 'request_id'],
  'channel.runtime_metadata': ['channel.runtime_metadata.result', 'request_id'],
  'channel.reconcile.result': ['channels.reconcile.result.ack', 'request_id'],
  'channels.bootstrap': ['channels.bootstrap.result', 'request_id'],
  'event_source.reconcile.result': ['event_source.reconcile.result.ack', 'request_id'],
  'event_source.status': ['event_source.status.result', 'request_id'],
  'event.delivery.ack': ['event.delivery.ack.result', 'request_id'],
  'event.recent_report': ['event.recent_report.result', 'request_id'],
  'event_source.proposal.create': ['event_source.proposal.create.result', 'request_id'],
  'event_source.service_card.upsert': ['event_source.service_card.upsert.result', 'request_id'],
  'credential.request.create': ['credential.request.create.result', 'request_id'],
  'credential.request.clear_fence': ['credential.request.clear_fence.result', 'request_id'],
  'credential.request.resume_check': ['credential.request.resume_check.result', 'request_id'],
  'credential.wakeups.read': ['credential.wakeups.read.result', 'request_id'],
  'credential.wakeups.ack': ['credential.wakeups.ack.result', 'request_id'],
};

export function gatewayReplyCorrelation(operation:string): readonly [type:string,key:string] | undefined {
  return operation.startsWith('pa.') ? [operation+'.result','request_id'] : Object.hasOwn(correlations,operation) ? correlations[operation] : undefined;
}
const resultEnvelope=z.discriminatedUnion('ok',[
  z.object({ok:z.literal(true),result:z.record(text,z.unknown())}),
  z.object({ok:z.literal(false),error:z.union([text,z.object({code:text,message:text.optional()})])}),
]);
const failureReceipt=z.object({code:id,message_type:id.optional(),request_id:id.optional(),journal_id:id.optional()});
const receiptAck=z.union([z.object({external_source_message_id:id}),z.object({relay_task_id:id})]);
const streamStartAck=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('turn_start'),run_id:text.optional(),message_id:id,conversation_id:id}),
  z.object({kind:z.literal('worker_permission_request'),run_id:id,message_id:id,conversation_id:id}),
]);
const terminalAck=z.object({kind:z.literal('run_terminal_reconcile'),run_id:text.optional()});
const gatewayResults = {
  'event_source.reconcile.result':z.object({ok:z.literal(true)}),
  'event_source.status':z.object({outcome:z.enum(['accepted','ignored'])}),
  'event.recent_report':z.object({outcome:z.enum(['accepted','ignored'])}),
  'event.delivery.ack':z.object({outcome:id}),
  'event_source.proposal.create':z.object({proposal_id:id,message_id:id,conversation_id:id,status:z.enum(EVENT_SOURCE_PROPOSAL_STATUSES)}),
  'event_source.service_card.upsert':z.object({ok:z.literal(true),card_id:id,message_id:id,conversation_id:id,created:z.boolean()}),
  'node.register':z.lazy(()=>nodeRegistrationAck.received),
  'node.heartbeat':z.object({node_id:id}),
  'node.work.progress':z.object({}),
  // These operations return a plain acknowledgement after their side effects commit.
  'agent.deletion.work':z.object({}), 'agent.deletion.report':z.object({}), 'agent.deletion.orphan_incomplete':z.object({}),
  'agent.lifecycle.report':z.object({}), 'node.capabilities.changed':z.object({}),
  'agent.health.report':agent.extend({state:agentHealthStateSchema}),
  'agent.message':publication,
  'agent.message.status':status,
  'agent.session.ensure':session,
  'node.system_message':messageId,
  'node.delivery_receipt':receiptAck,
  'agent.config.boundary':z.object({boundary_id:id}),
  'agent.work.append':workSyncCursor.extend({journal_id:id}),
};

/** A local result could not be interpreted after the operation reached the peer. */
export class GatewayReplyError extends Error {}

/** The operation has already reached IM when its receipt fails validation. */
export function checkGatewayReply(operation:string,reply:ImGatewayFrame,args:Record<string,unknown>) {
  try { validateGatewayReply(operation,reply,args); }
  catch (error) {
    const path=error instanceof z.ZodError ? error.issues[0]?.path.map(String).join('.') : undefined;
    throw new GatewayReplyError('Invalid IM receipt for '+operation+(path?' at '+path:''));
  }
}

function validateGatewayReply(operation:string, reply:ImGatewayFrame, args:Record<string,unknown>) {
  if (!gatewayOperationNames.has(operation) && !rpcReceipts.has(operation)) throw new TypeError('Unknown gateway operation');
  if (reply.type==='error') {
    failureReceipt.parse(reply.payload);
    if (reply.payload.message_type !== undefined && reply.payload.message_type !== operation) throw new TypeError('Wrong rejected operation');
    return;
  }
  const typed=gatewayReplyCorrelation(operation);
  if (reply.type!==(typed?.[0]??'ack')) throw new TypeError('Invalid '+operation+' reply type');
  if (!typed && reply.payload.message_type!==operation) throw new TypeError('Wrong acknowledged operation');
  if (operation==='node.streaming_delta') {
    if (args.kind==='turn_start' || args.kind==='worker_permission_request') streamStartAck.parse(reply.payload);
    else if (args.kind==='run_terminal_reconcile') terminalAck.parse(reply.payload);
    else messageId.parse(reply.payload);
    return;
  }
  if (Object.hasOwn(gatewayResults,operation)) {
    gatewayResults[operation as keyof typeof gatewayResults].parse(reply.payload);
  } else {
    const schema=gatewayBusinessResult(operation,args);
    if (!typed || operation.startsWith('channel.') || operation==='channels.bootstrap') {
      if (schema) schema.parse(reply.payload);
      else if (!rpcReceipts.has(operation)) throw new TypeError('Missing result contract for '+operation);
    }
    else {
      const value=resultEnvelope.parse(reply.payload);
      if (value.ok) {
        if (!schema) throw new TypeError('Missing result contract for '+operation);
        schema.parse(value.result);
      }
    }
  }
}

/** The handshake carries additional negotiated capabilities in both directions. */
export const nodeRegistration = z.looseObject({
  node_id:id,agents:z.array(text),node_name:text.optional(),version:text.optional(),model_revision:text.optional(),
  agent_workspaces:z.record(text,text).optional(),agent_work_modes:z.record(text,text).optional(),
  agent_skills:z.record(text,z.array(text)).optional(),agent_tool_allowlist:z.record(text,z.array(text)).optional(),
  credential_key_id:text.optional(),credential_public_key:text.optional(),
  capabilities:z.looseObject({node_secret_v1:z.boolean().optional(),model_setup:z.boolean().optional(),channel_bootstrap:z.boolean().optional(),
    agent_lifecycle_v1:z.boolean().optional(),agent_deletion_v1:z.boolean().optional(),
    pa_deletion_v1:z.boolean().optional(),work_interrupt_turn_v1:z.boolean().optional(),work_edge_relay:z.boolean().optional(),
    event_source_poll_v1:z.boolean().optional()}).optional(),
});
const registerAck = z.looseObject({
  node_secret_policy:z.enum(['compatible','sealed-only']).optional(),
  message_type:z.literal('node.register'),node_id:text.min(1),gateway_access_token:text.min(1),node_epoch:z.int().nonnegative(),
  relay_request_ids:z.literal(1),work_sync_http:z.literal(1),agent_lifecycle_v1:z.literal(1),work_edge_relay:z.literal(1),
  agent_lifecycles:z.array(nodeNotices['agent.lifecycle.apply']),agent_deletions:z.array(nodeNotices['agent.deletion.apply']).optional(),
  known_deletion_agent_ids:z.array(id).optional(),
  owner_timezone:text.nullish(),server_time_ms:z.number().optional(),
});
const receivedRegistration=registerAck.partial().extend({
  relay_request_ids:z.number().optional(),work_sync_http:z.number().optional(),agent_lifecycle_v1:z.number().optional(),
  work_edge_relay:z.number().optional(),
});
export const nodeRegistrationAck = {
  // A legacy IM can omit negotiated fields. The client still reports its dedicated upgrade-required state.
  received:receivedRegistration, runtime:receivedRegistration.required({agent_lifecycles:true}), provided:registerAck,
};

/** The gateway listener historically accepts an omitted payload as an empty object. */
export function nodeToImFrame(value:unknown):ImGatewayFrame {
  if (!value || typeof value !== 'object' || !('type' in value)) throw new TypeError('invalid_message');
  const payload = ('payload' in value ? value.payload : undefined) ?? {};
  return imToNodeFrame({type:value.type,payload});
}

/** Validate the outer frame without copying its open command-specific payload. */
export function imToNodeFrame(value:unknown):ImGatewayFrame {
  if (!value || typeof value !== 'object' || !('type' in value) || typeof value.type !== 'string'
      || !('payload' in value) || !value.payload || typeof value.payload !== 'object' || Array.isArray(value.payload)) throw new TypeError('invalid_message');
  return {type:value.type,payload:value.payload as Record<string,unknown>};
}

const hint = z.looseObject({
  eligible:z.boolean(),dedupe_key:text,is_muted:z.boolean(),mentions_viewer:z.boolean(),target_route:text,
  replayed:z.literal(true).optional(),kind:z.enum(USER_NOTIFICATION_KINDS).optional(),
  conversation_id:text.optional(),conversation_type:z.enum(['direct','group']).optional(),conversation_title:text.optional(),
  conversation_unread:z.number().optional(),thread_root_message_id:text.optional(),thread_title:text.optional(),agent_id:text.optional(),sender_name:text.optional(),
  preview_text:text.optional(),has_interactive_card:z.boolean().optional(),attachment_name:text.optional(),tool_name:text.optional(),
}) satisfies z.ZodType<UserStreamNotificationHint>;

export function userResume(after_event_id:number, contacts_revision?: string) {
  return {op:'resume' as const,after_event_id,...(contacts_revision ? {contacts_revision} : {})};
}
export const userPing = {op:'ping'} as const;
export const userPong = {op:'pong'} as const;
/** Emitted by IM immediately after `/im/ws/user` admission succeeds so clients clear recovering state only once truly admitted. */
export const userStreamReady = {op:'event',event_type:'stream.ready',data:{}} as const;
/** WebSocket close code sent when a user's oldest/LRU realtime connection is evicted by a newer active window/device. */
export const USER_STREAM_CLOSE_REPLACED = USER_STREAM_CLOSE_CODES.replaced;
/** WebSocket close reason paired with `USER_STREAM_CLOSE_REPLACED`. */
export const USER_STREAM_CLOSE_REPLACED_REASON = 'replaced' as const;
export const userResync = {
  schema:z.object({op:z.literal('resync_required'),reason:text.optional()}),
  frame(reason:'gap_too_large'|'replay_window_expired'|'invalid_event'|'cursor_ahead_of_event_store') { return {op:'resync_required' as const,reason}; },
};

/** Apply the existing zero-cursor fallback and leave unrelated control ops unhandled. */
export function userControl(value:unknown) {
  if (!value || typeof value !== 'object') throw new TypeError('invalid user stream control');
  if (!('op' in value)) return;
  if (value.op === userPing.op) return userPing;
  if (value.op === 'resume') {
    const cursor = 'after_event_id' in value ? value.after_event_id : undefined;
    return userResume(typeof cursor === 'number' && Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : 0,
      'contacts_revision' in value && typeof value.contacts_revision === 'string' ? value.contacts_revision : undefined);
  }
}

/** Read the IM event projection used by browser fan-out, preserving unknown product events. */
export function userEventFrame(frame:Record<string,unknown>) {
  if (frame.op !== 'event' || typeof frame.event_type !== 'string' || !frame.event_type ||
      !frame.data || typeof frame.data !== 'object' || Array.isArray(frame.data)) return null;
  const payload = frame.data as Record<string,unknown>;
  validateCanonicalUserStreamEvent(frame.event_type,payload);
  const rawId = typeof frame.event_id === 'number' ? frame.event_id : payload.event_id;
  const eventId = typeof rawId === 'number' && Number.isFinite(rawId) && rawId > 0 ? rawId : undefined;
  const parsed = frame.notification_hint == null ? undefined : hint.safeParse(frame.notification_hint);
  if (parsed && !parsed.success) throw new UserStreamRecoveryError('Invalid notification hint for '+frame.event_type);
  const notificationHint = parsed?.data;
  // Keep the legacy strict empty data object readable by already-running clients.
  const delta = frame.event_type === 'contacts.changed' && frame.contact_delta !== undefined
    ? contactDelta.safeParse(frame.contact_delta) : undefined;
  if (delta && !delta.success) throw new UserStreamRecoveryError('Invalid contact delta');
  return {eventType:frame.event_type,payload,...(delta ? {contactDelta:delta.data} : {}),...(eventId===undefined?{}:{eventId}),...(notificationHint?{notificationHint}:{})};
}
