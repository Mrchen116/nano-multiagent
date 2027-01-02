import {crewdenInput} from './pa-operation.js';
import {z} from 'zod';
import {paPrincipal} from './pa-principal.js';
import {isRasterImageMime} from './chat.js';
import {bool,count,dataObject,id,ids,rpc,text} from './runtime-rpc-schema.js';
import {
  chatCredentialFieldDescriptorSchema,
  credentialDeliveryModeSchema,
  credentialMountSpecSchema,
  credentialTargetBindingSchema,
} from './credential-requests.js';

const page = {cursor:text.optional(),limit:count.optional()};
const history = {target:text.optional(),before:text.optional(),after:text.optional(),
  participant_id:text.optional(),sender_source_id:text.optional(),...page};
const message = z.object({target:id,text:text.optional(),reply_to_message_id:id.optional(),incident_ref:id.optional(),
  local_images:ids.optional(),local_files:ids.optional(),attachments:z.array(z.object({url:text})).max(5).optional(),receipt_of:id.optional(),
  interactive:dataObject.optional(),task_cards:z.array(dataObject).optional()});
const content = z.array(z.object({type:id,text:text.optional()}));
const scheduleDelete = z.object({id, expectedUpdatedAt: text.nullable().optional()});
const none = z.object({});

const inboxPart = z.object({type:id, text:text.optional(), content_type:text.optional(), url:text.optional(), file_name:text.optional()})
  .refine(part => !isRasterImageMime(part.content_type) || Boolean(part.url), {path:['url'],message:'An image part requires its attachment URL'});
const inboxReplies = {
  read: z.object({messages:z.array(z.object({id,content:z.array(inboxPart)}))}),
  check: z.object({
    sources: z.array(z.object({target:id,unread:count,mentions:count})),
    delegated_threads: z.array(z.object({
      target: id,
      worker_id: id,
      label: text,
      progress: text.nullable().optional(),
      updated_at: z.number().optional(),
    })).optional(),
  }),
};

// Relay-owned tool results retain their product fields for the model. Native code that reads a
// result consumes the fields declared for that call (e.g. clipboard claims and image admission).
export const productCalls = {
  read_handoff:rpc(z.strictObject({target:id.optional(),ref:id.optional(),cursor:id.optional()})
    .refine(args=>Object.keys(args).length<=1),dataObject),
  inbox:rpc(z.discriminatedUnion('action',[z.object({action:z.literal('check')}),
    z.object({action:z.literal('read'),target:id,...page})]),dataObject),
  conversations:rpc(z.object({action:z.enum(['list','info','create','join']),scope:text.optional(),target:text.optional(),
    query:text.optional(),title:text.optional(),visibility:text.optional(),participant_ids:ids.optional(),...page}),dataObject),
  read_messages:rpc(z.object({...history,message_id:id.optional(),around_message_id:id.optional()}),dataObject),
  search_messages:rpc(z.object({...history,query:text.optional(),alternates:ids.optional(),keywords:ids.optional(),sort:text.optional()}),dataObject),
  threads:rpc(z.object({action:z.enum(['list','follow','unfollow']),target:text.optional(),reason:text.optional(),...page}),dataObject),
  download_attachment:rpc(z.object({attachment_id:id,attachment_url:id.optional()}),
    z.object({attachment_id:id,local_path:id,file_name:text,content_type:text,byte_size:count,sha256:id})),
  events:rpc(z.object({
    action:z.enum(['list','read','ack','sources','stage']),
    event_id:id.optional(),
    event_ids:ids.optional(),
    source_id:id.optional(),
    status:text.optional(),
    script_content:text.optional(),
    entry_filename:text.optional(),
    runtime:z.enum(['node','python3']).optional(),
    poll_interval_seconds:count.optional(),
    sample_cursor:text.nullish(),
    sample_env:z.record(text,text).optional(),
    ...page,
  }),dataObject),
  propose_event_source:rpc(z.object({
    action:z.enum(['create','update','disable','delete']),
    request_key:id,
    source_message_id:id.nullish(),
    target_source_id:id.optional(),
    draft:dataObject,
    diagnosis_summary:text.nullish(),
    change_summary:text.nullish(),
    diff_preview:text.nullish(),
    artifact_digest:id.nullish(),
    trusted_fault_repair:z.object({incident_id:id}).optional(),
  }),dataObject),
  send_message:rpc(message,dataObject),
  send_user_message:rpc(message,dataObject),
  'send_message.context':rpc(z.object({target:text.optional()}),z.object({target:text,sender:z.object({type:z.literal('agent'),agent_id:id}),
    recipient:z.object({kind:z.enum(['owner','user','agent','group','unknown'])}),channel:text.optional()})),
  'computer.request':rpc(z.object({ref:id,read:id,afterReads:ids.optional()}),z.object({id,text,ownerContext:text.optional()}).nullable()),
  'computer.claim':rpc(z.object({id}),bool),
  'inbox.image':rpc(z.object({url:id,message_id:id}),z.object({data:text,source:z.object({conversationId:id,messageId:id,url:id})})),
  'inbox.prepare':rpc(z.object({content,redacted:bool.optional()}),z.object({prepared:z.literal(true)})),
  'memory.resolve_request':rpc(z.object({ref:id}),id),
  'memory.sources.refresh':rpc(z.object({includePendingTaskContext:bool.optional(),taskReads:z.array(z.object({sessionId:id,callId:id})).optional()}),z.object({synchronized:bool,taskSignals:z.array(z.object({messageId:id,ref:id,human:bool})).optional(),pendingTaskContext:z.array(dataObject).optional()})),
  'memory.conversations':rpc(z.object({action:z.enum(['info','read','search']),target:id,message_id:text.optional(),cutoff:z.number(),afterTime:z.number()})
    .refine(v=>v.afterTime<=v.cutoff),dataObject),
  'schedule.delete':rpc(scheduleDelete,dataObject),
  task_graph:rpc(z.object({action:id,target:text.optional()}),dataObject),
  personal_sources:rpc(z.object({action:z.enum(['list','include','exclude']),conversation_id:id.optional(),source_message_id:id.optional(),expected_revision:count.optional()}),dataObject),
  crewden:rpc(crewdenInput.extend({wait_for_decision:z.boolean().optional()}),dataObject),
  agent_creation:rpc(z.object({action:z.enum(['options','create','status']),node_id:id.optional(),request_key:id.optional(),source_message_id:id.optional(),configuration:dataObject.optional()}),dataObject),
  agent_management:rpc(z.object({
    action:z.enum(['list','get','update','get_role','update_role','set_enabled','reconnect']),
    agent_id:id.optional(),
    source_message_id:id.optional(),
    expected_profile_version:z.int().positive().optional(),
    changes:dataObject.optional(),
    expected_role_version:text.nullable().optional(),
    content:text.optional(),
    enabled:bool.optional(),
    expected_lifecycle_revision:z.int().positive().optional(),
    request_id:id.optional(),
    retry_stop:bool.optional(),
    force_unverified:bool.optional(),
  }),dataObject),
  node_management:rpc(z.object({
    action:z.enum(['list','get','rename','refresh_workers','update_runtime_settings','upsert_acp_worker','delete_acp_worker']),
    node_id:id.optional(),
    source_message_id:id.optional(),
    alias:text.optional(),
    worker_runtimes:ids.optional(),
    tool_approval_model:text.nullable().optional(),
    runtime_id:id.optional(),
    acp_worker:dataObject.optional(),
  }),dataObject),
  'credential.handoff.create':rpc(z.object({
    conversation_id:id.optional(),
    consumer_id:id,
    credential_slot:id,
    delivery_mode:credentialDeliveryModeSchema,
    target_display:id,
    target_binding:credentialTargetBindingSchema,
    mount_spec:credentialMountSpecSchema.optional(),
    title:text,
    description:text,
    official_url:text.optional(),
    fields:z.array(chatCredentialFieldDescriptorSchema).min(1).max(8),
    source_message_id:id.optional(),
    reason:text.optional(),
  }),dataObject),
  'credential.handoff.clear_fence':rpc(z.object({
    consumer_id:id,
    credential_slot:id,
    clear_operation_id:id,
    snapshot_card_seq:count,
    is_retry:bool.optional(),
  }),dataObject),
  'credential.resume.check':rpc(z.object({
    consumer_id:id,
    original_message_id:id.optional(),
    target_conversation_id:id,
    expected_lifecycle_revision:count.optional(),
  }),dataObject),
  'pa.authorization':rpc(none,dataObject),
  'thread_delegation.bind': rpc(z.object({
    worker_id: id,
    label: text,
    runtime: id,
    thread_target: id,
    rebind: z.literal(true).optional(),
  }), dataObject),
  'thread_delegation.undelegate': rpc(z.object({
    worker_id: id,
    reason: text.optional(),
  }), dataObject),
  'worker.thread.read': rpc(z.object({
    worker_id: id,
    before: text.optional(),
    after: text.optional(),
    around_message_id: id.optional(),
    message_id: id.optional(),
    cursor: text.optional(),
    limit: count.optional(),
    download_attachment_id: id.optional(),
    attachment_url: id.optional(),
  }), dataObject),
  'worker.thread.reply': rpc(z.object({
    worker_id: id,
    text: text.optional(),
    reply_to_message_id: id.optional(),
    local_images: ids.optional(),
    local_files: ids.optional(),
    attachments: z.array(z.object({url: text})).max(5).optional(),
    interactive: dataObject.optional(),
  }), dataObject),
  'worker.thread.reply.evidence': rpc(z.object({
    worker_id: id,
  }), z.object({
    thread_target: id,
    conversation_id: id,
    conversation_name: text.optional(),
    conversation_type: text.optional(),
    recent_messages: z.array(z.object({
      id: text,
      sender_type: z.enum(['user', 'agent', 'system']),
      sender_name: text,
      sender_id: text.optional(),
      represents: paPrincipal.optional(),
      is_owner: bool.optional(),
      time: text.optional(),
      text: text,
    })),
  })),
  'worker.thread.report': rpc(z.object({
    worker_id: id,
    kind: z.enum(['progress', 'needs_parent', 'out_of_scope', 'needs_decision']),
    message: text,
  }), dataObject),
  'worker.thread.handback': rpc(z.object({
    worker_id: id,
    status: z.enum(['done', 'waiting']).optional(),
    summary: text,
    worth_remembering: text,
  }), dataObject),
};

export type ProductCallMethod = keyof typeof productCalls;

/** Decode the nested tool operation at the same boundary as its identity envelope. */
export function checkProductCall(side:'input'|'result', envelope:unknown, value:unknown) {
  const check = z.object({method:z.enum(Object.keys(productCalls) as ProductCallMethod[]),args:dataObject}).parse(envelope);
  let schema: z.ZodType = productCalls[check.method][side];
  if (side === 'result' && check.method === 'inbox') {
    const {action} = productCalls.inbox.input.parse(check.args);
    schema = inboxReplies[action];
  }
  const result = schema.safeParse(side === 'input' ? check.args : value);
  if (!result.success) throw new Error('Invalid product.call '+check.method+' '+side+' at '+(result.error.issues[0]?.path.join('.') || '<root>'));
}
