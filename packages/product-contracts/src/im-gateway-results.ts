import {
  cliAuthStatusSchema,
  cliUnreadyReasonSchema,
  customAcpWorkerMetadataSchema,
  workerModelProbeStatuses,
  workerRuntimeSchema,
  workerRuntimeSources,
} from './worker-runtimes.js';
import { AGENT_LIFECYCLE_OBSERVED_STATES } from './agent-lifecycle.js';
import { z } from 'zod';
import {agentFailureCategorySchema, recipientStatusSchema, unavailableRecipientSchema} from './agent-health.js';
import { chatHttp, decodeRelayInput, observationMessage } from './im-chat-http.js';
import { paPrincipal, threadPrincipals } from './pa-principal.js';
import { personalHttp, personalPolicy } from './im-personal-http.js';
import { controlHttp } from './im-control-http.js';
import {deviceHttp} from './im-device-http.js';
import { taskHttp } from './im-task-http.js';

const text=z.string(), id=text.min(1), integer=z.int(), flag=z.boolean(), strings=z.array(text);
const record=z.record(text,z.unknown());
const page={has_more:flag,next_cursor:text.nullable()};
const sourceFacts=z.object({is_owner:flag,trusted_system_notice:z.literal(true).optional(),delivery:z.enum(['participant','observer']),conversation_type:text,channel:text,
  owner_direct:flag,owner_internal:flag,addressed_to_agent:flag,addressed_to_owner:flag,explicit_mentioned_agent_ids:strings});
const reviewFor = z.object({assistant:paPrincipal,owner:paPrincipal}).optional();
const actor=z.object({id:text,name:text,type:text,is_owner:flag,represents:paPrincipal.optional()});
const systemEvidence=z.object({id,type:z.literal('system'),created_at:text,system_notice:record.nullish(),needs_decision:z.literal(false).optional()});
const compactEvidence=z.union([z.object({id,sender:actor,content:text,created_at:text,addressed_to_agent:flag}),systemEvidence]);
const evidence=z.union([
  z.object({id,conversation_id:id,sender:actor,content:text,created_at:text,attachments:z.array(z.object({url:text}))}).extend(sourceFacts.shape),
  systemEvidence.extend({...sourceFacts.shape,conversation_id:id,is_owner:z.literal(false),trusted_system_notice:z.literal(true)}),
]);
const unavailable=z.union([z.object({message_id:id,reason:z.enum(['history_unavailable','reply_target_unavailable'])}),
  z.object({limit:integer,reason:z.enum(['history_window','timeline_window'])})]);
const conversationMeta=z.object({id,name:text,conversation_type:text,channel:text});
const incident=z.object({incident_ref:id,owner_notice_message_id:text.nullable()});
const notice=incident.extend({owner_target:id,source_message_id:id,actor_id:id,input_state:z.literal('rejected')});
const incidentNotice=z.union([
  notice.extend({owner_only:z.literal(true),automatic_block:z.object({threshold:integer,currently_blocked:flag})}),
  notice.extend({peer_target:id,reason:text,original_content:text,peer_notice_message_id:text.nullable()}),
  incident.extend({blocked_reason:text,peer_notice_message_id:text.nullable()}),
]);
const paResult=z.object({state:text,conversation_id:id});
const proposal=z.object({proposal_ref:id,payload_digest:id,evidence_digest:id,policy_revision:integer,state:text,
  evidence:z.object({owner_guard:text,policy:personalPolicy,owner_user_id:id,recipient:z.object({conversation_id:id,name:text,channel:text,members:z.array(record)}),
    payload:z.object({attachment_snapshots:z.array(record)}),recipient_ids:strings,sources:z.array(z.object({conversation_id:id,allowed:flag}))})});
const confirmed=paResult.extend({
  state:z.literal('confirmed'),message_id:text.nullish(),result:record.optional(),
  recipient_status:recipientStatusSchema.optional(),
  recipient_health_category:agentFailureCategorySchema.nullish(),
  unavailable_recipients:z.array(unavailableRecipientSchema).optional(),
});
const observation=z.object({...threadPrincipals,event_id:integer,kind:id,policy_revision:integer,payload:record,created_at:text,
  conversation_id:text.nullish(),message_id:text.nullish(),lifecycle_revision:integer,channel:text,message:z.lazy(()=>observationMessage).nullable()});
const createStatus=z.discriminatedUnion('status',[
  z.object({status:z.enum(['not_started','pending','deleted']),request_key:id}),
  z.object({status:z.literal('rejected'),request_key:id,error:z.object({code:text,message:text})}),
  z.object({status:z.literal('created'),request_key:id,agent:controlHttp.create.response,urls:z.object({settings:text,chat:text.optional()})}),
]);
const awaitingDecision=z.object({state:z.literal('pending_approval'),operation_ref:id,status:text});
export const productSignalImpactedTaskSchema = z.object({
  ref: id,
  graph_id: id,
  node_id: id,
  title: text,
  status: z.enum(['doing', 'waiting']),
  assignee_agent_id: id,
  expires_at: text.nullish(),
  next_check_at: text.nullish(),
  has_schedule: flag.optional(),
});
export const productSignalViewSchema = z.discriminatedUnion('signal_type', [
  z.object({
    object_key: id,
    signal_type: z.literal('node.offline'),
    signal_version: integer,
    wake_policy: z.enum(['piggyback', 'urgent']),
    episode_id: id,
    offline_since: text,
    eligible_at: text,
    computer_node_id: id,
    computer_name: text,
    coalesced_changes: integer,
    latest_event_at: text,
    impacted_tasks: z.array(productSignalImpactedTaskSchema),
  }),
  z.object({
    object_key: id,
    signal_type: z.literal('team.join_requests'),
    signal_version: integer,
    wake_policy: z.literal('piggyback'),
    pending_count: integer,
    coalesced_changes: integer,
    latest_event_at: text,
  }),
]);
export type ProductSignalImpactedTask = z.infer<typeof productSignalImpactedTaskSchema>;
export type ProductSignalView = z.infer<typeof productSignalViewSchema>;
export const productSignalsReadResultSchema = z.object({
  signals: z.array(productSignalViewSchema),
  resolved_object_keys: z.array(id),
  revoked_object_keys: z.array(id),
  next_eligible_at: text.nullable(),
});
export type ProductSignalsReadResult = z.infer<typeof productSignalsReadResultSchema>;
const paResults = {
  'pa.operation':record,
  'pa.state':personalHttp.state.response,
  'pa.sources':personalHttp.sources.response,
  'pa.runtime.status':z.object({recorded:z.literal(true)}),
  'pa.observations.read':z.object({items:z.array(observation),policy_revision:integer,approved_deliveries:z.array(z.object({decision_ref:id,proposal_ref:id,verdict_ref:id.nullable()})).optional()}),
  'pa.observations.ack':z.object({acknowledged:z.array(integer),stage:z.enum(['received','processed'])}),
  'pa.product_signals.read':productSignalsReadResultSchema,
  'pa.product_signals.ack':z.object({acknowledged:z.array(z.object({object_key:id,signal_version:integer}))}),
  'pa.authorization':z.object({policy:personalPolicy,owner_messages:z.array(evidence),guard_messages:z.array(evidence),
    conversations:z.array(conversationMeta.extend({messages:z.array(evidence)})),proposals:z.array(z.object({id,conversation_id:id,content:text,created_at:text,source:text,superseded_by:text.nullable()}))}),
  'pa.source.admit':z.discriminatedUnion('allowed',[
    z.object({allowed:z.literal(false),scope_skipped:flag.optional()}),
    sourceFacts.extend({...threadPrincipals,allowed:z.literal(true),policy_revision:integer,owner_recently_active:flag.optional()}),
  ]),
  'pa.action.status':z.discriminatedUnion('found',[z.object({found:z.literal(false)}),z.object({found:z.literal(true),message_id:id,conversation_id:id})]),
  'pa.action.prepare':z.union([awaitingDecision,z.object({owner_private:z.literal(true),conversation_id:id}),proposal,confirmed]),
  'pa.action.review-result':z.object({state:z.enum(['confirmed','allowed','deny','needs_owner','unavailable']),verdict_ref:text.nullable()}),
  'pa.action.commit':z.union([awaitingDecision,confirmed,paResult.extend({state:z.literal('unknown')}),paResult.extend({state:z.literal('sending'),payload:record}),
    z.object({state:z.literal('not_sent'),changed_reason:text,proposal_ref:id})]),
  'pa.action.complete':z.object({state:z.enum(['confirmed','unknown','not_sent']),provider_message_id:text.nullable()}),
  'pa.incident.report':z.object({id,binding_id:id,actor_id:id,conversation_id:id,source_message_id:id,category:text,reason:text,status:text}),
  'pa.incidents.pending':z.object({items:z.array(incidentNotice)}),
  'pa.incident.read':incidentNotice,
  'pa.incident.receipt':incidentNotice,
};

const personSummary=z.object({id,name:text,kind:text});
const roomSummary=z.object({target:id,name:text,kind:text,channel:text,participants:z.array(personSummary)});
const thread=z.object({target:id,parent_target:id,parent_name:text,root_message_id:id,root_sender:text,root_represents:paPrincipal.optional(),root_excerpt:text,reply_count:integer,latest_at:text,followed_at:text});
const queryContentPart=z.union([
  z.object({type:z.literal('sticker'),pack_id:id,sticker_id:id,label:text,meaning:text}),
  z.object({type:text}),
]);
const queryPart=z.object({reply_to:z.object({sender:z.object({represents:paPrincipal.optional()})}).optional(),
  message_id:id,sender:z.object({name:text,kind:text,represents:paPrincipal.optional()}),sender_type:text.optional(),system_notice:record.nullish(),source_time:text,
  source:z.object({channel:text,conversation_id:id,target:id,name:text,url:text}),part_key:text,total_parts:integer,
  content:z.array(queryContentPart),complete_message:flag});
const readMessages=z.object({...page,channel:text,messages:z.array(queryPart),
  thread_root:queryPart.omit({part_key:true,total_parts:true,complete_message:true}).optional(),history_scope:z.literal('im_history')});
const queryResults={
  resolve_target:z.object({target:text.nullable()}),
  info:z.object({target:id,name:text,type:text,channel:text,members:z.array(z.object({user_id:id,name:text,type:text,mention:text}))}),
  describe:z.object({conversations:z.array(roomSummary)}),
  list:z.object({...page,conversations:z.array(roomSummary)}),
  create:z.object({target:id,name:text,conversation:z.lazy(()=>chatHttp.createConversation.response)}),
  join:z.object({target:id,name:text,conversation:z.lazy(()=>chatHttp.joinConversation.response)}),
  thread_follow:z.object({target:id,following:flag}),thread_unfollow:z.object({target:id,following:flag,reason:text.optional()}),
  thread_list:z.object({...page,threads:z.array(thread)}),read:readMessages,search:readMessages,
};
const taskContextInput=z.custom(value=>{
  try {decodeRelayInput(value);return true;}catch{return false;}
});
const taskContextRef=z.object({seq:integer,message_id:id,conversation_id:id});
const taskContext=z.object({through:integer,next:integer,revoked_message_ids:strings,items:z.array(z.union([
  taskContextRef.extend({allowed:z.literal(false),projection_kind:text}),
  taskContextRef.extend({allowed:z.literal(true),projection_kind:z.literal('full'),input:taskContextInput.optional()}),
  taskContextRef.extend({allowed:z.literal(true),projection_kind:z.literal('revoked'),input:taskContextInput}),
]))});
const taskCard=taskHttp.nodes.response.shape.items.element;
const summary=taskCard.pick({graph_id:true,root_node_id:true,revision:true,title:true,mode:true,status:true,updated_at:true,updated_by:true,relative_url:true});
const graphResults={
  list:taskHttp.list.response,get:taskHttp.get.response,activity:taskHttp.activity.response,nodes:taskHttp.nodes.response,focus:taskHttp.focus.response,
  create:summary.extend({client_refs:z.record(text,text).optional()}),apply:summary.extend({client_refs:z.record(text,text),changed_ids:strings}),
  delete:taskHttp.delete.response.extend({revision:integer,deleted_ids:strings,deleted:flag}),
};

const channelOutcome=z.enum(['accepted','already_current','terminal_channel_removed','terminal_stale_revision','fatal_owner_mismatch','retryable_store_busy']);
const provider=z.enum(['feishu','wechat']);
const channel=z.object({channel_id:id,node_id:id,agent_id:id,provider,enabled:flag,config:z.record(text,text),provider_runtime:z.record(text,text),
  credential_key_id:id,credential_envelope:deviceHttp.commit.bodySchema.shape.envelopes.valueType,
  credential_revision:integer,provider_identity_fingerprint:text,provider_identity_revision:integer,channel_revision:integer});
export const gatewayChannelManifest=z.object({node_id:id,owner_id:id,manifest_revision:integer,request_id:id,channels:z.array(channel),
  removals:z.array(z.object({removal_token:id,channel_id:id,agent_id:id.optional(),provider:provider.optional(),deletion_manifest_revision:integer}))});
const directResults={
  ...paResults,
  'channel.status':z.object({outcome:channelOutcome}),
  'channel.runtime_metadata':z.object({outcome:channelOutcome.exclude(['fatal_owner_mismatch'])}),
  'channels.bootstrap':z.object({outcome:z.enum(['initialized','already_initialized']),manifest:gatewayChannelManifest}),
  'channel.reconcile.result':z.object({manifest_revision:integer,head_outcome:z.enum(['already_applied','accepted','stale','already_applied_by_head']),
    removal_token_outcomes:z.array(z.object({removal_token:id,outcome:z.enum(['fatal_unknown','already_applied_by_head','already_applied','accepted'])}))}),
  'task.context.sync':taskContext,'task.execution.snapshot':z.object({items:z.array(taskCard.required({node_id:true,conversation:true}).extend({status:z.enum(['doing','waiting'])}))}),
  'task.execution.pause':z.object({paused:integer}),
  'task.execution.expire_waiting':z.object({expired_count:integer,expired_nodes:z.array(z.object({graph_id:id,node_id:id})),next_expiry_at:text.nullable()}),
  'task.execution.frozen_schedules':z.object({schedule_ids:strings}),
  'credential.request.create':z.object({
    request_id:id,
    message_id:id,
    conversation_id:id,
    conversation_url:text.optional(),
    status:z.enum(['pending','verified']),
    card_seq:integer,
    lifecycle_revision:integer,
  }),
  'credential.request.clear_fence':z.union([
    z.object({
      clear_seq:integer,
      cleared_through_card_seq:integer,
      idempotent:flag.optional(),
    }),
    z.object({
      error_code:z.literal('clear_superseded_by_newer_card'),
      message:text.optional(),
    }),
  ]),
  'credential.request.resume_check':z.object({
    authorized:flag,
    reason:text.optional(),
  }),
  'credential.wakeups.read':z.object({
    items:z.array(z.object({
      wakeup_id:id,
      agent_id:id,
      conversation_id:id,
      request_id:id,
      dedupe_key:id,
      lifecycle_revision:integer,
      payload:record,
      created_at:text,
    })),
  }),
  'credential.wakeups.ack':z.object({acknowledged:z.array(id)}),
};
const creationOptions=z.object({node_id:id,recommended_node_id:id,nodes:z.array(z.object({node_id:id,node_name:text.nullable(),alias:text.nullable(),status:text})),
  capabilities:controlHttp.nodeCatalog.response,configuration_fields:record,defaults:z.object({execution_mode:z.enum(['native','super']).optional(),main_runtime:workerRuntimeSchema.nullable(),default_model:text.nullable(),work_mode:text,collaboration_scope:text,skills_selection_mode:z.literal('explicit_denylist'),
    features:z.record(text,flag),skills:strings,tool_allowlist:strings})});
const managementUrls=z.object({settings:text,chat:text.optional()});
// These keys belong to the owner UI. The gateway forwards unknown keys, so they must be rejected here.
const absentFailureDiagnostics={
  failed_model:z.never().optional(),
  detail:z.never().optional(),
  last_failure_turn_id:z.never().optional(),
  consecutive_failures:z.never().optional(),
  last_failure_at:z.never().optional(),
};
function managedPresence<Shape extends z.ZodRawShape>(shape: Shape) {
  return z.object({
    ...shape,
    presence:z.enum(['online','offline','degraded']),
    failure_category:agentFailureCategorySchema.optional(),
    ...absentFailureDiagnostics,
  }).superRefine((value, ctx) => {
    const record=value as {presence?: string; failure_category?: string};
    if (record.presence==='degraded' && record.failure_category===undefined) {
      ctx.addIssue({code:'custom', path:['failure_category'], message:'degraded presence requires a failure category'});
    }
    if (record.presence!=='degraded' && record.failure_category!==undefined) {
      ctx.addIssue({code:'custom', path:['failure_category'], message:'failure category is only returned while degraded'});
    }
  });
}
const managementLifecycle=z.object({
  desired:z.enum(['enabled','disabled']),
  observed:z.enum(AGENT_LIFECYCLE_OBSERVED_STATES),
  revision:integer,
  applied_revision:integer,
  error_code:text.nullable(),
});
const managementAgentSummary=managedPresence({
  agent_id:id,
  display_name:text,
  description:text,
  node_id:text.nullable(),
  node_name:text.nullable(),
  node_online:flag,
  lifecycle_desired:z.enum(['enabled','disabled']),
  lifecycle_observed:z.enum(AGENT_LIFECYCLE_OBSERVED_STATES),
  workspace_root:text.nullable(),
  workspace_is_default:flag.nullable(),
  work_mode:text,
  execution_mode:z.enum(['native','super']).optional(),
  collaboration_scope:text,
  default_model:text.nullable(),
  profile_version:integer,
  updated_at:text,
  urls:managementUrls,
});
const managementAgentProfile=z.object({
  agent_id:id,
  display_name:text,
  description:text,
  node_id:text.nullable(),
  workspace_root:text.nullable(),
  workspace_is_default:flag.nullable(),
  work_mode:text,
  execution_mode:z.enum(['native','super']).optional(),
  collaboration_scope:text,
  default_model:text.nullable(),
  model_fallbacks:strings,
  reasoning_effort:text.nullable(),
  approval_mode:z.enum(['cc','codex']).nullable(),
  worker_policy:record.nullable(),
  skills:strings.nullable(),
  skills_selection_mode:z.literal('explicit_denylist'),
  tool_allowlist:strings,
  features:z.record(text,flag),
  heartbeat_json:text.nullable(),
  profile_version:integer,
  updated_at:text,
});
const managementCompactCapabilities=z.object({
  models:z.array(z.object({
    name:id,
    display_name:text.optional(),
    provider:text,
    provider_display_name:text.optional(),
    reasoning:record.nullable(),
  })),
  platform_default_model:text.nullable(),
  inherited_approval_rules:text.nullable(),
  features:z.array(z.object({
    key:id,
    default_on:flag,
    available:flag,
    requires:z.object({features:strings,tools:strings,skills:strings}),
  })),
  tools:z.array(z.object({
    name:id,
    source_group:text.nullable().optional(),
  })),
  skills:z.array(z.object({
    name:id,
    source_group:text.nullable().optional(),
  })),
  worker_runtimes:z.array(record).optional(),
});
const managementRoleState=z.discriminatedUnion('status',[
  z.object({status:z.literal('loaded'),content:text,version:text.nullable()}),
  z.object({status:z.literal('unavailable'),reason:z.enum(['node_offline','node_updating','legacy_memory_mode','role_unavailable'])}),
]);
const managementResults={
  list:z.object({agents:z.array(managementAgentSummary)}),
  get:z.object({
    agent:managementAgentProfile,
    node:managedPresence({node_id:text.nullable(),node_name:text.nullable(),online:flag,updating:flag}),
    lifecycle:managementLifecycle,
    config_source:z.enum(['current','last_known','saved_only']),
    pending_operation:z.object({operation_id:id,status:text,changed_keys:z.array(text).optional(),reason:z.enum(['applying','waiting_idle']).optional(),started_at:text.optional()}).nullable(),
    capabilities:managementCompactCapabilities.optional(),
    last_known_summary:record.optional(),
    catalog_error:z.object({code:text,message:text}).nullable().optional(),
    role:managementRoleState,
    urls:managementUrls,
  }),
  update:z.object({status:z.literal('updated'),agent:managementAgentProfile,urls:managementUrls}),
  get_role:z.object({agent_id:id,content:text,version:text.nullable(),urls:z.object({settings:text})}),
  update_role:z.object({status:z.literal('updated'),agent_id:id,content:text,version:text.nullable(),recoverable:flag.optional(),urls:z.object({settings:text})}),
  set_enabled:z.object({
    status:z.enum(['applied','pending_confirmation','unchanged']),
    agent_id:id,
    request_id:id,
    lifecycle:managementLifecycle,
    urls:managementUrls,
  }),
  reconnect:z.discriminatedUnion('status',[
    z.object({status:z.literal('reconnected'),agent_id:id,main_runtime:workerRuntimeSchema,verification:z.enum(['verified','forced_unverified']),urls:managementUrls}),
    z.object({status:z.literal('verification_failed'),agent_id:id,main_runtime:workerRuntimeSchema,verification_code:text,message:text,can_force:z.literal(false),urls:managementUrls}),
    z.object({status:z.literal('verification_uncertain'),agent_id:id,main_runtime:workerRuntimeSchema,verification_code:z.enum(['timeout','unsupported']),message:text,can_force:z.literal(true),urls:managementUrls}),
    z.object({status:z.literal('busy'),agent_id:id,main_runtime:workerRuntimeSchema,code:z.literal('agent_busy'),message:text,urls:managementUrls}),
    z.object({status:z.literal('failed'),agent_id:id,main_runtime:workerRuntimeSchema,code:text,message:text,urls:managementUrls}),
  ]),
};
const nodeManagementAgentSummary=managedPresence({
  agent_id:id,
  display_name:text,
  is_personal:flag,
  work_mode:text,
  main_runtime:text,
  lifecycle_desired:z.enum(['enabled','disabled']),
  lifecycle_observed:z.enum(AGENT_LIFECYCLE_OBSERVED_STATES),
});
const nodeManagementUpdateView=z.object({
  available:flag,
  reason:text,
  installation:text,
  current_version:text.nullable(),
  target_version:text.nullable(),
  operation_state:text.nullable(),
}).nullable();
const nodeManagementNodeSummary=z.object({
  node_id:id,
  node_name:text,
  alias:text.nullable(),
  display_name:text,
  status:text,
  connected:flag,
  updating:flag,
  version:text,
  last_heartbeat_at:text.nullable(),
  last_error:text.nullable(),
  agent_count:integer,
  agents:z.array(nodeManagementAgentSummary),
  update:nodeManagementUpdateView,
  urls:z.object({settings:text}),
});
const nodeManagementWorkerRuntime=z.object({
  runtime:workerRuntimeSchema,
  display_name:text.optional(),
  source:z.enum(workerRuntimeSources),
  acp:customAcpWorkerMetadataSchema.optional(),
  enabled:flag,
  available:flag,
  resolved_path:text.nullable(),
  detail:text,
  model_probe_status:z.enum(workerModelProbeStatuses),
  default_model:text.nullable(),
  models:z.array(z.object({
    id:text,
    display_name:text.optional(),
    is_default:flag.optional(),
    reasoning_efforts:strings.optional(),
    default_reasoning_effort:text.nullish(),
  })),
  checked_at:text.nullable(),
  auth_status:cliAuthStatusSchema.optional(),
  ready_for_main:flag.optional(),
  unready_reason:cliUnreadyReasonSchema.nullish(),
  auth_checked_at:text.nullish(),
});
const nodeManagementRuntimeSettings=z.object({
  enabled_worker_runtimes:z.array(workerRuntimeSchema),
  tool_approval_model:text.nullable(),
  registered_models:z.array(z.object({
    name:id,
    display_name:text.optional(),
    provider:text,
    provider_display_name:text.optional(),
  })),
  worker_runtimes:z.array(nodeManagementWorkerRuntime),
});
const nodeManagementResults={
  list:z.object({nodes:z.array(nodeManagementNodeSummary),urls:z.object({settings:text})}),
  get:z.object({
    node:nodeManagementNodeSummary,
    runtime_settings:nodeManagementRuntimeSettings.optional(),
    runtime_error:z.object({code:text,message:text}).nullable().optional(),
  }),
  rename:z.object({status:z.literal('updated'),node:nodeManagementNodeSummary}),
  refresh_workers:z.object({status:z.literal('refreshed'),node_id:id,worker_runtimes:z.array(nodeManagementWorkerRuntime),urls:z.object({settings:text})}),
  update_runtime_settings:z.object({status:z.literal('updated'),node_id:id,enabled_worker_runtimes:z.array(workerRuntimeSchema),tool_approval_model:text.nullable(),urls:z.object({settings:text})}),
  upsert_acp_worker:z.object({status:z.literal('saved'),node_id:id,enabled_worker_runtimes:z.array(workerRuntimeSchema),catalog_item:nodeManagementWorkerRuntime,urls:z.object({settings:text})}),
  delete_acp_worker:z.object({status:z.literal('deleted'),node_id:id,runtime_id:id,enabled_worker_runtimes:z.array(workerRuntimeSchema),urls:z.object({settings:text})}),
};
const singleContext=z.object({review_for:reviewFor,current:evidence,previous:z.array(evidence),reply_target:evidence.optional(),omissions:z.array(unavailable)});
const batchContext=z.discriminatedUnion('source_allowed',[z.object({source_allowed:z.literal(false)}),
  z.object({source_allowed:z.literal(true),review_for:reviewFor,unavailable_message_ids:strings,conversation:z.object({id,type:text,channel:text,delivery:text}),previous:z.array(compactEvidence),
    timeline:z.array(compactEvidence),reply_targets:z.array(compactEvidence).optional(),omissions:z.array(unavailable)})]);

const selectedResults = {
  'pa.agent.creation':(args:Record<string,unknown>) => args.action==='options' ? creationOptions : createStatus,
  'pa.agent.management':(args:Record<string,unknown>) => typeof args.action==='string' && Object.hasOwn(managementResults,args.action)
    ? managementResults[args.action as keyof typeof managementResults] : undefined,
  'pa.node.management':(args:Record<string,unknown>) => typeof args.action==='string' && Object.hasOwn(nodeManagementResults,args.action)
    ? nodeManagementResults[args.action as keyof typeof nodeManagementResults] : undefined,
  'pa.input.context':(args:Record<string,unknown>) => Array.isArray(args.source_message_ids) ? batchContext : singleContext,
  'task_graph.command':(args:Record<string,unknown>) => typeof args.action==='string' && Object.hasOwn(graphResults,args.action)
    ? graphResults[args.action as keyof typeof graphResults] : undefined,
  'conversation.query':(args:Record<string,unknown>) => typeof args.action==='string' && Object.hasOwn(queryResults,args.action)
    ? queryResults[args.action as keyof typeof queryResults] : undefined,
};

export type GatewayBusinessResultName = keyof typeof directResults | keyof typeof selectedResults;

/** Select the actual reply projection, including methods that multiplex actions on one socket operation. */
export function gatewayBusinessResult(operation:string,args:Record<string,unknown>):z.ZodType | undefined {
  if (Object.hasOwn(directResults,operation)) return directResults[operation as keyof typeof directResults];
  if (Object.hasOwn(selectedResults,operation)) return selectedResults[operation as keyof typeof selectedResults](args);
}

export type ManagedGatewayChannel=z.output<typeof channel>;
export type GatewayChannelManifest=z.output<typeof gatewayChannelManifest>;
