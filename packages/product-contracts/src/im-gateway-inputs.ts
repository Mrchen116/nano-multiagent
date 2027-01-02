import {crewdenInput} from './pa-operation.js';
import {nodeProgress, workStopTarget} from './work-progress.js';
import {z} from 'zod';
import {workerRuntimeSchema} from './worker-runtimes.js';
import {AGENT_LIFECYCLE_OBSERVED_STATES} from './agent-lifecycle.js';
import {agentFailureCategorySchema, agentHealthStateSchema} from './agent-health.js';
import {eventRequests} from './event-sources.js';
import {taskHttp} from './im-task-http.js';
import {
  chatCredentialFieldDescriptorSchema,
  credentialDeliveryModeSchema,
  credentialMountSpecSchema,
  credentialTargetBindingSchema,
} from './credential-requests.js';

const text=z.string(), id=text.min(1), number=z.int(), record=z.record(text,z.unknown());
const agent=z.object({agent_id:id});
const conversation={conversation_id:id};
const source={source_message_id:id};
const requestKey={request_key:id};
const proposal={proposal_ref:id};
const channel=z.object({channel_id:id,channel_revision:number});
const deletion=agent.extend({operation_id:id});
const personal=agent.extend({binding_id:id.optional(),epoch:number.optional()});

export const personalGatewayInputs = {
  'pa.operation': personal.extend(crewdenInput.shape),
  'pa.state':personal,
  'pa.authorization':personal,
  'pa.incidents.pending':personal,
  'pa.runtime.status':personal.extend({available:z.boolean()}),
  'pa.observations.read':personal.extend({limit:number.optional()}),
  'pa.observations.ack':personal.extend({event_ids:z.array(number),stage:z.enum(['received','processed'])}),
  'pa.sources':z.discriminatedUnion('action',[
    personal.extend({action:z.literal('list')}),
    personal.extend({action:z.enum(['exclude','include']),...source,...conversation,expected_revision:number}),
  ]),
  'pa.agent.creation':z.discriminatedUnion('action',[
    personal.extend({action:z.literal('options'),target_node_id:id.optional()}),
    personal.extend({action:z.literal('status'),...requestKey}),
    personal.extend({action:z.literal('create'),...source,...requestKey,configuration:z.object({agent_id:id,display_name:id})}),
  ]),
  'pa.agent.management':z.discriminatedUnion('action',[
    personal.extend({action:z.literal('list')}),
    personal.extend({action:z.literal('get'),target_agent_id:id}),
    personal.extend({action:z.literal('update'),target_agent_id:id,...source,expected_profile_version:number.positive(),changes:record}),
    personal.extend({action:z.literal('get_role'),target_agent_id:id}),
    personal.extend({action:z.literal('update_role'),target_agent_id:id,...source,expected_role_version:text.nullable(),content:text}),
    personal.extend({action:z.literal('set_enabled'),target_agent_id:id,...source,enabled:z.boolean().optional(),expected_lifecycle_revision:number.positive().optional(),lifecycle_request_id:id.optional(),retry_stop:z.boolean().optional()}),
    personal.extend({action:z.literal('reconnect'),target_agent_id:id,...source,force_unverified:z.boolean().optional()}),
  ]),
  'pa.node.management':z.discriminatedUnion('action',[
    personal.extend({action:z.literal('list')}),
    personal.extend({action:z.literal('get'),target_node_id:id}),
    personal.extend({action:z.literal('rename'),target_node_id:id,...source,alias:text}),
    personal.extend({action:z.literal('refresh_workers'),target_node_id:id,...source}),
    personal.extend({action:z.literal('update_runtime_settings'),target_node_id:id,...source,worker_runtimes:z.array(id).optional(),tool_approval_model:text.nullable().optional()}),
    personal.extend({action:z.literal('upsert_acp_worker'),target_node_id:id,...source,runtime_id:id,acp_worker:record}),
    personal.extend({action:z.literal('delete_acp_worker'),target_node_id:id,...source,runtime_id:id}),
  ]),
  'pa.input.context':z.union([personal.extend({...source}),personal.extend({...conversation,source_message_ids:z.array(id)})]),
  'pa.source.admit':personal.extend({...conversation,...source}),
  'pa.incident.report':personal.extend({...source,reason:text,category:text.optional()}),
  'pa.incident.read':personal.extend({incident_ref:id,...conversation}),
  'pa.incident.receipt':personal.extend({incident_ref:id,message_id:id}),
  'pa.action.status':personal.extend({...requestKey,...conversation}),
  'pa.action.prepare':z.union([
    personal.extend({...proposal,decision_ref:id}),
    personal.extend({...requestKey,task:z.object({action:z.enum(['create','apply','delete']),arguments:record})}),
    personal.extend({...requestKey,...conversation,content:text,owner_card_source:id.optional()}),
  ]),
  'pa.action.review-result':personal.extend({...proposal,decision_ref:id.optional(),payload_digest:id,evidence_digest:id,
    verdict:z.object({decision:z.enum(['allow','deny','needs_owner','unavailable']),reason:text.optional()})}),
  'pa.action.commit':personal.extend({...proposal,verdict_ref:id,decision_ref:id.optional(),resolved_managed_schedules:z.record(id,id).optional(),force_wait_inspect_node_ids:z.array(id).optional()}),
  'pa.action.complete':z.discriminatedUnion('state',[personal.extend({...proposal,state:z.literal('confirmed'),provider_message_id:id}),
    personal.extend({...proposal,state:z.literal('unknown')}),
    personal.extend({...proposal,state:z.literal('not_sent')})]),
};

const graph=z.object({graph_id:id});
const taskCommand=z.discriminatedUnion('action',[
  agent.extend({action:z.enum(['list','focus','nodes']),args:record.optional()}),
  agent.extend({action:z.literal('activity'),args:z.object(conversation)}),
  agent.extend({action:z.literal('get'),args:graph}),
  agent.extend({action:z.literal('create'),args:taskHttp.create.bodySchema.extend(conversation),force_wait_inspect_node_ids:z.array(id).optional()}),
  agent.extend({action:z.literal('apply'),args:taskHttp.apply.bodySchema.extend(graph.shape),force_wait_inspect_node_ids:z.array(id).optional()}),
  agent.extend({action:z.literal('delete'),args:taskHttp.delete.bodySchema.extend(graph.shape)}),
]);

/** Request selectors and business data on the Node-initiated gateway operations. */
export const gatewayInputs = {
  ...personalGatewayInputs,
  ...eventRequests,
  'node.heartbeat':z.object({signature_roles:z.record(id,text.regex(/^(?:[0-9a-f]{64})?$/)).optional(),status:text.optional(),last_error:text.nullish(),agent_count:number.nonnegative().optional()}),
  'node.work.progress':agent.extend({progress:z.union([nodeProgress,z.strictObject({revision:z.int().nonnegative()})])}),
  'node.capabilities.changed':z.object({model_revision:text.optional(),agent_id:id.optional()}),
  'agent.session.ensure':agent.extend({session_id:id,main_runtime:workerRuntimeSchema.optional(),supersedes_session_ids:z.array(id).optional()}),
  'agent.message.status':agent.extend({operation_id:id}),
  'node.system_message':z.object({...conversation,text:id,agent_id:id.optional(),system_notice:z.discriminatedUnion('kind',[
    z.object({kind:z.literal('self_evolution_review'),source_agent_id:id.optional(),updated_targets:z.array(z.enum(['skills','memory']))}),
    z.object({kind:z.literal('inbound_media_rejected'),source_agent_id:id}),
  ]).nullish()}),
  'agent.lifecycle.report':agent.extend({revision:number,observed:z.enum(AGENT_LIFECYCLE_OBSERVED_STATES),process_instance_id:id.nullable(),
    confirmed_at:text.nullish(),error_code:text.nullish(),error_detail:text.nullish()}),
  'agent.health.report':agent.extend({
    state:agentHealthStateSchema,
    failure_category:agentFailureCategorySchema.nullish(),
    failed_model:text.nullish(),
    turn_id:text.nullish(),
    detail:text.nullish(),
    occurred_at:text.nullish(),
  }),
  'agent.deletion.work':deletion.extend({manifest:z.object({journal_id:id,entries:z.array(z.object({seq:number.positive(),event_id:id}))})}),
  'agent.deletion.report':deletion.extend({state:z.enum(['deleting','failed','deleted']),purged:z.boolean().optional(),failure_stage:z.enum(['stop','plan','cleanup']).optional(),error_detail:text.optional()}),
  'agent.deletion.orphan_incomplete':deletion.extend({revision:number,workspace:z.object({path:text,witness:text}).optional(),error_detail:text.optional()}),
  'agent.config.boundary':agent.extend({...conversation,before_message_id:id,runtime_fingerprint:id,fingerprint_schema:z.union([number,id])}),
  'task.context.sync':agent.extend({after:number.optional(),through:number.nullish(),limit:number.optional(),pending:z.array(id).optional()}),
  'task.execution.snapshot':agent.extend({conversation_id:id.nullish()}),
  'task.execution.pause':z.union([
    agent.extend({...requestKey,control_message_id:id,conversation_id:id.nullish(),work_stop:z.never().optional()}),
    agent.extend({work_stop:z.object({
      operation_id:id,
      target:z.union([
        workStopTarget,
        z.object({kind:z.literal('active_turn'),node_epoch:number.nonnegative(),session_id:id.nullable(),turn_id:id.nullable()}),
      ]),
      claimed:z.literal(true),
    }),
      lifecycle_revision:number.positive(),control_message_id:z.never().optional(),conversation_id:z.never().optional()}),
  ]),
  'task.execution.expire_waiting':agent.extend({now_iso:text.optional()}),
  'task.execution.frozen_schedules':agent,
  'task_graph.command':taskCommand,
  'conversation.query':z.discriminatedUnion('action',[
    agent.extend({action:z.enum(['info','read']),target:id.optional(),message_id:id.optional()}).refine(p=>p.target||p.message_id),
    agent.extend({action:z.literal('resolve_target'),target:id,create:z.boolean().optional()}),
    agent.extend({action:z.enum(['join','thread_follow','thread_unfollow']),target:id}),
    agent.extend({action:z.literal('create'),title:id}),
    agent.extend({action:z.enum(['list','search','describe','thread_list'])}),
  ]),
  'channel.status':channel.extend({runtime_incarnation:id,status_sequence:number,instance_started:z.boolean(),
    connection_state:id,diagnostics_state:id,status_code:text,status_message:text,checks:z.array(record)}),
  'channel.runtime_metadata':channel.extend({credential_revision:number,provider_identity_fingerprint:text,provider_identity_revision:number,
    provider_runtime_patch:z.record(text,text)}),
  'channels.bootstrap':z.object({items:z.array(z.object({channel_id:id,agent_id:id,provider:z.enum(['feishu','wechat']),
    credential_key_id:id,credential_envelope:record}))}),
  'channel.reconcile.result':z.object({manifest_revision:number,outcome:z.enum(['applied','retryable_failed','stale']),
    removal_outcomes:z.array(z.object({channel_id:id,removal_token:id})).optional()}),
  'credential.request.create':personal.extend({
    lifecycle_revision:number,
    conversation_id:id.optional(),
    consumer_id:id,
    credential_slot:id,
    delivery_mode:credentialDeliveryModeSchema,
    target_display:id,
    target_binding:credentialTargetBindingSchema,
    mount_spec:credentialMountSpecSchema.optional(),
    title:id,
    description:id,
    official_url:text.optional(),
    fields:z.array(chatCredentialFieldDescriptorSchema).min(1).max(8),
    source_message_id:id.optional(),
    reason:text.optional(),
  }),
  'credential.request.clear_fence':personal.extend({
    lifecycle_revision:number,
    consumer_id:id,
    credential_slot:id,
    clear_operation_id:id,
    snapshot_card_seq:number.nonnegative(),
    is_retry:z.boolean(),
  }),
  'credential.request.resume_check':personal.extend({
    lifecycle_revision:number,
    consumer_id:id,
    original_message_id:id.optional(),
    target_conversation_id:id,
  }),
  'credential.wakeups.read':agent.extend({limit:number.optional()}),
  'credential.wakeups.ack':agent.extend({wakeup_ids:z.array(id)}),
};
