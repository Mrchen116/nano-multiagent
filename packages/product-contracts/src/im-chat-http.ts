import {paOperationCard} from './pa-operation.js';
import {agentWait} from './work-progress.js';
import { readHistoryText } from './read-history.js';
import {contactKind, contact, humanContact, agentContact} from './im-contacts.js';
export type {ContactDelta} from './im-contacts.js';
import {encodeImQuery} from './im-http-query.js';
import {eventProposal} from './event-sources.js';
import {chatCredentialRequestSchema, credentialHandoffEnvelopeSchema} from './credential-requests.js';
import { z } from 'zod';
import { paPrincipal, threadPrincipals } from './pa-principal.js';
import {replyProcessItem} from './chat-codec.js';
import {agentFailureCategorySchema, agentRetryStateSchema} from './agent-health.js';
import type { RelayInput } from './index.js';
import { imJsonOperation } from './im-json-operation.js';
import { MESSAGE_RECEIPT_STATUSES, type UnreadThreadSummary, type ChatProcessSummary, type ChatThinking } from './chat.js';
import { messageStickerSchema } from './default-emojis.js';
import { runtimeModeRiskTierSchema } from './worker-runtimes.js';
import type { InteractionDraft, InteractionReplyInput, MessageInteractive } from './interactive-types.js';
import type { imHttpRoutes } from './im-http-routes.js';

const string = z.string(), number = z.number(), bool = z.boolean(), text = string.nullish();
const record = z.record(z.string(), z.unknown());
const actor = z.object({
  type: z.enum(['user','agent','system']), id: string, user_id: text, display_name: text, avatar_id: string.optional(),
  is_stale: bool.nullish(), is_deleted: bool.optional(), role: z.literal('personal').optional(),
  avatar_variant: number.nullish(), avatar_version: text,
});
const attachment = z.object({url:string, content_type:text, file_name:text});
const taskActor = z.object({type:z.enum(['user','agent']),id:string,name:string.optional()});
export const chatSystemNoticeSchema = z.object({
  kind:string, actor:z.object({type:z.enum(['user','agent']),id:string}).optional(),
  agent_id:string.optional(),agent_display_name:string.optional(),reason:string.optional(),
  source_id:string.optional(),runtime_state:string.optional(),error_code:text,settings_url:string.optional(),
  source_agent_id:string.optional(),source_agent_display_name:string.optional(),updated_targets:z.array(string).optional(),
  graph_id:string.optional(),node_id:string.optional(),scope_id:string.optional(),
  title:string.optional(),actor_display_name:string.optional(),revision:number.optional(),event_time:string.optional(),
  previous_status:text,status:text,previous_assignee:taskActor.nullish(),assignee:taskActor.nullish(),
  previous_proposed_for:taskActor.nullish(),proposed_for:taskActor.nullish(),
  mentioned_user_ids:z.array(string).optional(),attention_actor_ids:z.array(string).optional(),change_kinds:z.array(string).optional(),
  task_refs:z.array(z.object({graph_id:string,node_id:string})).optional(),
  human_control:record.optional(),authorized_by:string.optional(),
  source_message_id:string.optional(),relay_task_id:string.optional(),
  failure_category:agentFailureCategorySchema.optional(),
  failed_model:text,turn_id:text,failed_at:string.optional(),
  retry_state:agentRetryStateSchema.optional(),retry_interrupted:bool.optional(),retry_count:number.int().nonnegative().optional(),
  detail:text,can_retry:bool.optional(),notify_agent_id:text,
  runtime:text,runtime_display_name:text,
  previous_runtime_mode:text,previous_runtime_mode_label:text,
  runtime_mode:text,runtime_mode_label:text,
  runtime_mode_risk:runtimeModeRiskTierSchema.nullish(),
  mode_apply_timing:z.enum(['immediate','next_turn']).nullish(),
  owner_user_id:text,
});
export type ChatSystemNotice = z.infer<typeof chatSystemNoticeSchema>;
const notice = chatSystemNoticeSchema;
const visibility = z.enum(['public','private']);
const conversation = z.object({
  id:string,title:string,type:string,direct_kind:string.nullable(),participants:z.array(actor),participant_ids:z.array(string),
  owner_id:string,creator_id:string,created_at:string,is_pinned:bool,is_muted:bool,unread_count:number,
  main_unread_count:z.int().nonnegative().optional(),unread_thread_count:z.int().nonnegative().optional(),
  last_message_preview:string.nullable(),last_message_at:string.nullable(),last_message_sender_name:text,
  last_message_card:z.object({title:string.nullable()}).nullish(),last_message_sticker:messageStickerSchema.nullish(),last_message_system_notice:notice.nullish(),
  visibility:visibility.optional(),is_member:bool.optional(),is_observer:bool.optional(),is_hidden:bool.optional(),can_write:bool.optional(),
  can_join:bool.optional(),can_change_visibility:bool.optional(),write_blocked_reason:text,dissolved_at:text,
  execution_cleanup_revision:number.optional(),run_state:z.enum(['idle','running']).optional(),
  source_agent_id:text,source_node_id:text,external_source:text,external_chat_id:text,
});

const reconciledHistory = z.object({
  access: z.enum(['member','visitor','observer']), dissolved_at: string.nullable(), execution_cleanup_revision: z.int(),
  is_hidden: bool.optional(),
  items: z.array(z.object({id: string, message: readHistoryText.nullable()})),
});

const draftField = z.object({name:string,label:string,value:z.unknown(),display_value:string.optional()});
const event = z.object({type:z.literal('continue_conversation'),message:string,context:z.unknown().optional(),form_name:string.optional(),label:string.optional()});
const interactionReply = z.object({source_message_id:string,action_id:string.optional(),event:event.optional(),state:record}) satisfies z.ZodType<InteractionReplyInput>;
const interactive = z.object({
  format:z.literal('openui'),catalog_version:z.literal('nano-iui-1'),source:string,source_mode:z.literal('patch').optional(),
  supersedes_message_id:string.optional(),superseded_by:string.optional(),read_only:bool.optional(),
}) satisfies z.ZodType<MessageInteractive>;
const draft = z.object({
  can_interact:bool.optional(),read_only:bool.optional(),superseded_by:text,draft_revision:number,updated_at:text,state:record,
  submission_message_id:string.nullable(), fields:z.array(draftField.extend({options:z.array(z.object({label:string,value:string})).optional()})).optional(),
}) satisfies z.ZodType<InteractionDraft>;

const thinking = z.object({seq:number,text:string}) satisfies z.ZodType<ChatThinking>;
const summary = z.object({
  tool_count:number,thinking_count:number,background_return_count:number,has_running_tool:bool,
  approval_allow_count:number,approval_deny_count:number,
  reply_process_counts:z.object({draft:number.optional(),revalidation:number.optional(),segment_handoff:number.optional()}),
}) satisfies z.ZodType<ChatProcessSummary>;
const tool = z.object({
  id:string,name:string,status:z.enum(['running','completed','failed']),input:z.unknown().optional(),duration_ms:number.optional(),
  output:string.optional(),reason:string.optional(),emoji:string.optional(),approval:string.optional(),seq:number.optional(),
  detail:z.object({truncated:bool.optional(),error:z.union([string,z.object({message:string.optional()})]).nullish()}).optional(),
});
const permissionWorker = z.object({
  workerId:string,
  label:string,
  runtime:string,
  runtime_display_name:text,
  runtimeDisplayName:text,
  isMainAgent:bool.optional(),
});
const fullPermission = z.object({
  request_id:string,call_id:string.optional(),tool_name:string.optional(),tool_input:record.optional(),question:string.optional(),
  action_kind:string.optional(),action_title:string.optional(),locations:z.array(string).optional(),
  reason_code:string.optional(),request_reason:text,decision_reason:text,expires_at:number.optional(),
  worker:permissionWorker.optional(),
  options:z.array(z.object({id:string,label:string.optional(),description:string.optional()})).optional(),
  status:z.enum(['pending','submitted','resolved','invalidated']),decided_by:string.optional(),agent_id:string.optional(),decision:string.optional(),
  reason:text,
});
// Single-thread summary history may omit resolved question/options/tool_input, while standalone
// worker/CLI permission cards preserve full structured fields so settled audit cards render cleanly.
const resolvedPermission = fullPermission.partial().extend({
  request_id:string,status:z.literal('resolved'),decision:text,decided_by:text,
});
const permission = z.union([fullPermission,resolvedPermission]);
export type HttpPermission = z.output<typeof permission>;
const background = z.object({
  task_id:string,task_type:z.enum(['subagent','workflow']),status:z.enum(['completed','failed','stopped','killed']),description:string,
  agent_id:text,workflow_run_id:text,result:text,error:text,usage:record.nullish(),tool_use_count:number.nullish(),
  duration_ms:number.nullish(),output_file:text,diagnostics:text,resume_hint:text,seq:number.nullish(),
});
const attachmentAnnotationAnchor = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('lines'), start: z.int().min(1), end: z.int().min(1), quote: string.max(400).optional() }),
    z.object({
      kind: z.literal('md-section'),
      heading_id: string.min(1).max(200),
      heading_title: string.min(1).max(200),
      quote: string.max(400).optional(),
      prefix: string.max(64).optional(),
      suffix: string.max(64).optional(),
      text_start: z.int().min(0).max(50_000_000).optional(),
      text_end: z.int().min(0).max(50_000_000).optional(),
    }),
    z.object({ kind: z.literal('csv-rows'), start: z.int().min(1), end: z.int().min(1), quote: string.max(400).optional() }),
    z.object({
      kind: z.literal('html-region'),
      x: number.min(0).max(100000),
      y: number.min(0).max(100000),
      w: number.positive().max(100000),
      h: number.positive().max(100000),
      viewport_width: number.positive().max(100000),
      viewport_height: number.positive().max(100000),
      quote: string.max(400).optional(),
    }),
    z.object({
      kind: z.literal('html-dom'),
      target_kind: z.enum(['element', 'text']),
      css_selector: string.max(600).optional(),
      quote: string.max(400).optional(),
      prefix: string.max(64).optional(),
      suffix: string.max(64).optional(),
      text_start: z.int().min(0).max(50_000_000).optional(),
      text_end: z.int().min(0).max(50_000_000).optional(),
      label: string.max(120).optional(),
      headings: z.array(string.max(80)).max(3).optional(),
      region: string.max(80).optional(),
    }),
    z.object({
      kind: z.literal('image-region'),
      x: number.min(0).max(1),
      y: number.min(0).max(1),
      w: number.min(0).max(1),
      h: number.min(0).max(1),
      quote: string.max(400).optional(),
    }),
    z.object({
      kind: z.literal('pdf-page'),
      page: z.int().min(1).max(100000),
      quote: string.max(400).optional(),
      prefix: string.max(64).optional(),
      suffix: string.max(64).optional(),
      text_start: z.int().min(0).max(50_000_000).optional(),
      text_end: z.int().min(0).max(50_000_000).optional(),
    }),
    z.object({ kind: z.literal('media-timestamp'), time_sec: number.min(0).max(864000) }),
  ])
  .superRefine((anchor, ctx) => {
    if (anchor.kind === 'html-dom') {
      const hasSelector = Boolean(anchor.css_selector?.trim());
      const hasQuote = Boolean(anchor.quote?.trim());
      if (!hasSelector && !hasQuote) {
        ctx.addIssue({
          code: 'custom',
          message: 'html-dom anchor requires css_selector or quote',
          path: ['css_selector'],
        });
      }
    }
    if (anchor.kind === 'html-dom' || anchor.kind === 'md-section' || anchor.kind === 'pdf-page') {
      const hasStart = anchor.text_start !== undefined;
      const hasEnd = anchor.text_end !== undefined;
      if (hasStart !== hasEnd) {
        ctx.addIssue({
          code: 'custom',
          message: 'text_start and text_end must be provided together',
          path: [hasStart ? 'text_end' : 'text_start'],
        });
      } else if (hasStart && hasEnd && anchor.text_end! < anchor.text_start!) {
        ctx.addIssue({
          code: 'custom',
          message: 'text_end must be greater than or equal to text_start',
          path: ['text_end'],
        });
      }
    }
  });
const attachmentAnnotationInput = z.object({
  attachment_message_id: string.min(1),
  attachment_url: string.min(1),
  anchor: attachmentAnnotationAnchor.optional(),
});
const attachmentAnnotationRef = attachmentAnnotationInput.extend({
  file_name: string.min(1),
  content_type: string.optional(),
});
const attachmentAnnotationBatchItemInput = attachmentAnnotationInput.extend({
  comment: string.trim().min(1).max(4000),
});
const attachmentAnnotationBatchItemRef = attachmentAnnotationRef.extend({
  comment: string.min(1).max(4000),
});
const message = z.object({
  id:string,conversation_id:string,sender:actor,sender_user_id:string,sender_type:string,content:string,attachments:z.array(attachment),
  sticker:messageStickerSchema.nullish(),
  delivery_status:z.enum(['pending','sent','running','completed','failed']),created_at:string,
  pa_operation:paOperationCard.optional(),event_source_proposals:z.array(eventProposal).optional(),credential_requests:z.array(chatCredentialRequestSchema).optional(),permission_requests:z.array(permission),reply_to:z.object({message_id:string,sender:actor,content:string,quoted_text:string.optional(),attachments:z.array(attachment),sticker:messageStickerSchema.nullish()}).optional(),
  attachment_annotation:attachmentAnnotationRef.optional(),
  attachment_annotations:z.array(attachmentAnnotationBatchItemRef).min(1).max(50).optional(),
  thread_root_message_id:string.optional(),thread:z.object({
    reply_count:number,unread_count:z.int().nonnegative().optional(),title:string.optional(),title_source:z.enum(['manual','auto','fallback']).optional(),recent_replies:z.array(z.object({id:string,sender_user_id:string,display_name:string,preview:string})).optional(),
    latest_preview:string.optional(),latest_at:string.optional(),participants:z.array(z.object({id:string,display_name:string})).optional(),
  }).optional(),
  interactive:interactive.optional(),interaction_reply:interactionReply.extend({
    source_message_id:string.nullable(),source_summary:string,agent_id:string,action_label:string.optional(),fields:z.array(draftField),
  }).nullish(),
  tool_calls:z.array(tool).optional(),thinking:z.array(thinking).optional(),process_summary:summary.optional(),
  background_returns:z.array(background).optional(),reply_process:z.array(replyProcessItem).optional(),elapsed_ms:number.nullish(),
  kernel_message_id:text,work_record_deleted:z.literal(true).optional(),update_wait:z.enum(['updating','recovery_required']).nullish(),
  agent_wait:agentWait.optional(),
  agent_handling:z.enum(['waiting','accepted','thinking']).optional(),
  task_cards:z.array(z.object({graph_id:string,node_id:string})).optional(),receipts_requested:z.literal(true).optional(),
  receipts:z.array(z.object({recipient:actor.optional(),recipient_id:string,display_name:string,status:z.enum(MESSAGE_RECEIPT_STATUSES)})).optional(),
  client_idempotency_key:string.optional(),
  token_usage:z.object({output:number.optional(),context_used:number.optional(),context_window:number.optional(),total:number.optional(),
    cache_read_tokens:number.optional(),cache_total_input_tokens:number.optional()}).nullish(),
  system_notice:notice.nullish(),pa_agent_id:string.optional(),delegation:z.object({agent_id:string,authorized_by:string,display_name:string,label:string}).nullish(),
});
const relayActor = actor.extend({represents: paPrincipal.optional()});
const relayQuote = message.shape.reply_to.unwrap().extend({sender: relayActor}).optional();
export const observationMessage = message.extend({sender: relayActor, reply_to: relayQuote});
const relayMessage = message.pick({
  id:true,content:true,sticker:true,sender_user_id:true,sender_type:true,attachments:true,reply_to:true,attachment_annotation:true,attachment_annotations:true,interactive:true,interaction_reply:true,
  task_cards:true,system_notice:true,pa_agent_id:true,
}).extend({created_at:string.optional(),timezone:text,reply_to:relayQuote,sender:z.object({display_name:string.optional(),represents:paPrincipal.optional()}).optional()});
const relayMetadata = z.looseObject({
  ...threadPrincipals,
  node_epoch:z.int().optional(),conversation_type:string.optional(),context_only:bool.optional(),agent_receipt:bool.optional(),
  addressed_to_agent:bool.optional(),project_allowed:bool.optional(),mentioned_agent_ids:z.array(string).optional(),participant_agent_ids:z.array(string).optional(),
  interaction_contexts:z.array(z.object({source_message_id:string,state:record,source_summary:string,agent_id:string,fields:z.array(draftField),interacted_at:number.optional()})).optional(),
});
const relay = z.object({
  relay_task_id:string.min(1),agent_id:string.min(1),conversation_id:string.min(1),idempotency_key:string.min(1),
  lifecycle_revision:z.int().optional(),message:relayMessage,metadata:relayMetadata,
  participants:z.array(z.object({type:string,id:string,user_id:string,display_name:string})).optional(),
});

/** Check durable IM delivery while retaining the original metadata, attachment facts and message projection. */
export function decodeRelayInput(value:unknown): RelayInput {
  const result=relay.safeParse(value);
  if (!result.success) throw new TypeError('Invalid relay.message '+result.error.issues[0]?.path.join('.'));
  return value as RelayInput;
}

const timeline = z.discriminatedUnion('type', [
  z.object({type:z.literal('message'),message}),
  z.object({type:z.literal('agent_config_changed'),id:string,conversation_id:string,agent_id:string,before_message_id:string,applied_at:string}),
]);
const kind = z.enum(['all','direct-user','direct-agent','group','agent-network']);
const searchPage = z.object({
  messages:z.array(z.object({message_id:string,conversation_id:string,conversation_name:string,sender_name:string,created_at:string,snippet:string,thread_root_message_id:string.optional()})),
  next_cursor:string.optional(),
});
const messagePreviewSender = z.object({
  type: z.enum(['user', 'agent']),
  id: string,
  user_id: text,
  display_name: string,
  avatar_id: string.optional(),
  role: z.literal('personal').optional(),
  avatar_variant: number.nullish(),
  avatar_version: text,
});
const messagePreviewAttachment = z.object({
  url: string,
  content_type: string.nullable(),
  file_name: text,
  size: number.nullish(),
  is_image: bool,
});
const messagePreviewItem = z.discriminatedUnion('status', [
  z.object({
    conversation_id: string,
    message_id: string,
    status: z.literal('available'),
    conversation_title: string,
    conversation_type: z.enum(['direct', 'group']),
    thread_root_message_id: string.nullable(),
    sender: messagePreviewSender,
    content_excerpt: string,
    sticker: messageStickerSchema.nullish(),
    created_at: string,
    attachments: z.array(messagePreviewAttachment),
    is_interactive: bool,
  }),
  z.object({
    conversation_id: string,
    message_id: string,
    status: z.enum(['restricted', 'unavailable']),
  }),
]);
const messagePreviewsResponse = z.object({ items: z.array(messagePreviewItem) });
const messagePreviewRefInput = z.object({
  conversation_id: string.min(1),
  message_id: string.min(1),
});
const unreadThread=z.object({
  root_message_id:string,unread_count:z.int().positive(),root_created_at:string,latest_reply_at:string,thread_title:string.optional(),
}) satisfies z.ZodType<UnreadThreadSummary>;
const unreadThreads=z.object({unread_threads:z.array(unreadThread)});
const historyPage = unreadThreads.partial().extend({
  items:z.array(timeline),next_before_message_id:string.nullable(),direct_read_through_message_id:string.optional(),execution_cleanup_revision:number.optional(),
  viewer_last_read_message_id:string.nullable().optional(),first_unread_message_id:string.nullable().optional(),
});
const named = z.object({name:string,description:string});
const commands = z.object({agent_id:string,display_name:string,status:string,skills:z.array(named.extend({skill_key:string})),commands:z.array(named)});

type Path = keyof typeof imHttpRoutes;
function endpoint<P extends Path, M extends (typeof imHttpRoutes)[NoInfer<P>]['methods'][number], R extends z.ZodType, B extends z.ZodType, Q extends z.ZodType>(
  url:P, method:M, response:R, body:B, query:Q,
) { return {route:{url,method},response,body,query}; }

const none = z.undefined(), empty = z.strictObject({});
// People is an identity directory. Presence belongs to the contact and status APIs.
const peopleAgent = agentContact.pick({
  kind: true, user_id: true, agent_id: true, display_name: true, avatar_variant: true, role: true,
});
const peoplePage = z.object({
  items: z.array(z.object({person:humanContact.omit({signature:true}), agents:z.array(peopleAgent)})),
  next_cursor: string.nullable(),
});
const conversations = '/im/v1/conversations';
const details = '/im/v1/conversations/:conversation_id';
const messages = '/im/v1/conversations/:conversation_id/messages';
const state = '/im/v1/conversations/:conversation_id/messages/:message_id/interaction-state';

/** Chat operations used by the Web client and mounted by IM. Other principals retain their domain-specific authorization paths. */
export const chatHttp = {
  listPeople:endpoint('/im/v1/people','GET',peoplePage,none,z.object({q:string.optional(),cursor:string.optional()})),
  getPerson:endpoint('/im/v1/people/:user_id','GET',z.object({person:humanContact,agents:z.array(agentContact)}),none,none),
  listContacts:endpoint('/im/v1/contacts','GET',z.object({items:z.array(contact),next_cursor:string.nullable()}),none,z.object({q:string,kind:contactKind.optional(),cursor:string.optional()})),
  getContact:endpoint('/im/v1/contacts/:user_id','GET',contact,none,none),
  listConversations:endpoint(conversations,'GET',z.object({items:z.array(conversation)}),none,z.object({scope:z.enum(['joined','public']).optional()})),
  getConversation:endpoint(details,'GET',conversation,none,none),
  createConversation:endpoint(conversations,'POST',conversation,z.object({
    title:string.optional(),type:z.enum(['direct','group']),participants:z.array(actor),visibility:visibility.optional(),confirm_project_context_share:bool.optional(),
  }),none),
  updateConversation:endpoint(details,'PATCH',conversation,z.object({visibility:visibility.optional(),title:string.optional(),is_pinned:bool.optional(),is_muted:bool.optional()}),none),
  deleteConversation:endpoint(details,'DELETE',none,none,none),
  hideConversation:{...endpoint('/im/v1/conversations/:conversation_id/hide','POST',none,empty,none), emptySuccess:true},
  joinConversation:endpoint('/im/v1/conversations/:conversation_id/join','POST',conversation,empty,none),
  addParticipants:endpoint('/im/v1/conversations/:conversation_id/participants','POST',conversation,z.object({participants:z.array(actor),confirm_project_context_share:bool.optional()}),none),
  removeParticipant:endpoint('/im/v1/conversations/:conversation_id/participants/:user_id','DELETE',none,none,none),
  markConversationRead:endpoint('/im/v1/conversations/:conversation_id/read','POST',conversation,z.object({
    last_read_message_id:string,
    receipt_message_ids:z.array(string.min(1)).max(100).optional(),
  }),none),
  forkConversation:endpoint('/im/v1/conversations/:conversation_id/fork','POST',conversation,z.object({fork_message_id:string}),none),
  createDistillPrompt:endpoint('/im/v1/conversations/distill-prompt','POST',z.object({conversation,prompt:string}),z.object({
    sources:z.array(z.object({conversation_id:string,source_agent_id:string})),execution_agent_id:string,target_scope:z.enum(['agent','global']),
  }),none),
  getConversationCommands:endpoint('/im/v1/conversations/:conversation_id/commands','GET',z.object({items:z.array(commands)}),none,none),
  searchMessages:endpoint('/im/v1/messages/search','GET',searchPage,none,z.object({q:string,kind,cursor:string.optional()})),
  resolveMessagePreviews:endpoint('/im/v1/messages/previews','POST',messagePreviewsResponse,z.object({references:z.array(messagePreviewRefInput).min(1).max(20)}),none),
  messageContext:endpoint('/im/v1/conversations/:conversation_id/messages/:message_id/context','GET',
    z.object({items:z.array(timeline),previous_cursor:string.nullable(),next_cursor:string.nullable(),execution_cleanup_revision:number}),
    none,z.object({direction:z.enum(['around','before','after'])})),
  listMessages:endpoint(messages,'GET',historyPage,none,z.object({limit:number.optional(),before_message_id:string.optional(),view:z.literal('summary').optional()})),
  getMessageDetail:endpoint('/im/v1/conversations/:conversation_id/messages/:message_id','GET',z.object({message,execution_cleanup_revision:number}),none,none),
  reconcileReadHistory:endpoint('/im/v1/conversations/:conversation_id/read-history/reconcile','POST',reconciledHistory,
    z.strictObject({message_ids:z.array(string.min(1).max(100)).max(50)}),none),
  listAttachmentAnnotations:endpoint('/im/v1/conversations/:conversation_id/messages/:message_id/attachment-annotations','GET',
    z.object({thread_root_message_id:string,items:z.array(message)}),
    none,z.object({attachment_url:string.min(1)})),
  createMessage:endpoint(messages,'POST',message,z.object({
    sender:z.object({type:z.literal('user'),id:string}).optional(),content:string.optional(),
    sticker:messageStickerSchema.optional(),
    attachments:z.array(attachment).nullish(),timezone:string.nullish(),reply_to_message_id:string.optional(),
    reply_quoted_text:string.max(1200).optional(),
    attachment_annotation:attachmentAnnotationInput.optional(),
    attachment_annotations:z.array(attachmentAnnotationBatchItemInput).min(1).max(50).optional(),
    thread_root_message_id:string.optional(),interaction_reply:interactionReply.optional(),
  }),none),
  lookupMessageAttempt:endpoint('/im/v1/conversations/:conversation_id/message-attempts/:key','GET',message,none,none),
  retryProcessing:endpoint('/im/v1/conversations/:conversation_id/messages/:message_id/retry-processing','POST',message,empty,none),
  readInteractionDraft:endpoint(state,'GET',draft,none,none),
  saveInteractionDraft:endpoint(state,'PUT',draft,z.object({expected_draft_revision:number.int().nonnegative(),state:record}),none),
  discardInteractionBackground:{...endpoint('/im/v1/conversations/:conversation_id/interaction-background/discard','POST',
    z.object({discarded_through:string.nullable()}),z.object({through:string}),none), emptySuccess:true},
  submitCredentialRequest:endpoint('/im/v1/credential-requests/:request_id/submit','POST',
    z.object({credential_request:chatCredentialRequestSchema}),
    z.object({credential_key_id:string.min(1),envelope:credentialHandoffEnvelopeSchema}),none),
  cancelCredentialRequest:endpoint('/im/v1/credential-requests/:request_id/cancel','POST',
    z.object({credential_request:chatCredentialRequestSchema}),empty,none),
};

export type ChatOperation = keyof typeof chatHttp;
type Op<K extends ChatOperation> = (typeof chatHttp)[K];
export type ChatResult<K extends ChatOperation> = z.output<Op<K>['response']>;
export type ChatBody<K extends ChatOperation> = z.input<Op<K>['body']>;
export type ChatQuery<K extends ChatOperation> = z.input<Op<K>['query']>;
type Parameter<S extends string> = S extends `${string}:${infer N}/${infer Rest}` ? N | Parameter<Rest> : S extends `${string}:${infer N}` ? N : never;
type Params<K extends ChatOperation> = Parameter<Op<K>['route']['url']>;
type Input<K extends ChatOperation> = ([Params<K>] extends [never] ? {params?:never} : {params:Record<Params<K>,string>})
  & (ChatBody<K> extends undefined ? {body?:never} : {body:ChatBody<K>})
  & (ChatQuery<K> extends undefined ? {query?:never} : {query:ChatQuery<K>});

export interface ChatRequest<T> {
  path:string;
  init:RequestInit;
  decode(value:unknown):T;
}

/** Build a selected Chat operation, encoding raw path segments once and retaining its success decoder. */
export function chatRequest<K extends ChatOperation>(name:K, input:Input<NoInfer<K>>, options?: Pick<RequestInit,'signal'|'headers'>): ChatRequest<ChatResult<K>>;
export function chatRequest(name:ChatOperation, input:{params?:Record<string,string>; query?:object; body?:object}, options?:Pick<RequestInit,'signal'|'headers'>): ChatRequest<unknown> {
  const op = chatHttp[name];
  op.body.parse(input.body);
  op.query.parse(input.query);
  const path = op.route.url.replace(/:(\w+)/g, (_, key:string) => {
    const value = input.params?.[key];
    if (typeof value !== 'string' || !value) throw new TypeError(`${name} requires ${key}`);
    return encodeURIComponent(value);
  });
  const query = encodeImQuery(op.route.method,op.route.url,input.query);
  const init: RequestInit = {method:op.route.method,...options};
  if (input.body !== undefined) {
    const headers = new Headers(options?.headers);
    headers.set('Content-Type','application/json');
    init.headers = headers;
    init.body = JSON.stringify(input.body);
  }
  return {path:query.size ? path+'?'+query : path,init,decode(value) {
    // The Web reader also forwards extensions from stored messages; retain values and property order.
    const decoded = op.response.safeParse(value);
    if (!decoded.success) throw new TypeError(`${op.route.method} ${op.route.url} returned invalid ${decoded.error.issues[0]?.path.join('.') || 'response'}`);
    return value;
  }};
}

const threadPath = '/im/v1/conversations/:conversation_id/threads/:root_id';
const syncCursor = z.looseObject({
  contacts_revision:string.optional(),
  max_event_id:z.int().nonnegative(),
  execution_cleanup_revisions:z.record(string,z.int().nonnegative()).optional(),
  pending_receipt_message_ids:z.array(string.min(1)).max(500).optional(),
});
const userEventSocket = '/im/ws/user', nodeEventSocket = '/im/ws/gateway';
const mirroredMessage = z.looseObject({
  content:string,sender_source_id:string,sender_type:z.literal('user'),sender_user_id:string,sender_display_name:string.optional(),
  attachments:z.array(attachment),provider_facts:z.record(string,z.unknown()).optional(),created_at:text,timezone:text,suppress_relay:bool.optional(),
});
const resultMessage = z.custom<z.output<typeof message>>(value => message.safeParse(value).success);
const resultConversation = z.custom<z.output<typeof conversation>>(value => conversation.safeParse(value).success);
const ack = z.object({ok:z.literal(true)});
const receiptBody = z.object({
  message_ids:z.array(string).max(100),
  read_message_ids:z.array(string.min(1)).max(100).optional(),
});
// PA persists only the returned identity while IM publishes the full conversation or message projection.
const mirrorReceipt = z.object({id:string.min(1)});

/** Operations carried by the realtime and external chat adapters. Cursor-only and full sync have different success projections. */
export const chatRelayHttp = {
  wsTicket:imJsonOperation('/im/v1/auth/ws-ticket','POST',z.object({ticket:string.min(1),expires_in:number.positive()}),empty),
  userSocket:imJsonOperation(userEventSocket,'GET',z.undefined()),
  gatewaySocket:imJsonOperation(nodeEventSocket,'GET',z.undefined()),
  sync:imJsonOperation('/im/v1/sync','GET',syncCursor.extend({items:z.array(resultConversation)})),
  syncCursor:imJsonOperation('/im/v1/sync','GET',syncCursor),
  receipts:{body:receiptBody,...imJsonOperation('/im/v1/message-receipts','POST',ack,receiptBody)},
  unreadThreads:imJsonOperation('/im/v1/conversations/:conversation_id/unread-threads','GET',unreadThreads),
  thread:imJsonOperation(threadPath,'GET',z.object({
    root:resultMessage,following:bool,next_before:string.nullable().optional(),
    title:string.optional(),title_source:z.enum(['manual','auto','fallback']).optional(),
    viewer_last_read_message_id:string.nullable().optional(),first_unread_message_id:string.nullable().optional(),unread_count:z.int().nonnegative().optional(),
    items:z.array(z.object({type:z.literal('message'),message:resultMessage})),
  })),
  follow:imJsonOperation(`${threadPath}/follow`,'POST',z.object({following:bool}),z.object({following:bool})),
  updateThreadTitle:imJsonOperation(`${threadPath}/title`,'PATCH',
    z.object({root_message_id:string,title:string,title_source:z.enum(['manual','auto'])}),
    z.object({title:string})),
  permission:imJsonOperation('/im/v1/conversations/:conversation_id/permissions/:request_id','POST',
    z.looseObject({status:z.enum(['submitted','resolved']),request_id:string,decision:string,decided_by:text}),
    z.object({message_id:string,decision:string,reason:string.optional()})),
  externalChat:{receipt:mirrorReceipt,...imJsonOperation('/im/v1/conversations/external/find-or-create','POST',resultConversation,
    z.object({agent_id:string,external_source:string,external_chat_id:string,title:string,is_group:bool.optional(),participant_ids:z.array(string).optional()}))},
  externalIncoming:{receipt:mirrorReceipt,...imJsonOperation('/im/v1/conversations/:conversation_id/external-incoming','POST',resultMessage,mirroredMessage)},
  gatewayMessage:{receipt:mirrorReceipt,...imJsonOperation(messages,'POST',resultMessage,mirroredMessage)},
  externalTerminal:imJsonOperation('/im/v1/conversations/:conversation_id/external-agent-messages/:shadow_message_id','PUT',resultMessage,
    z.looseObject({agent_id:string,lifecycle_revision:z.int().optional(),delivery_status:z.enum(['completed','failed']),elapsed_ms:z.int().nonnegative(),
      content:string.optional(),thinking:z.array(z.unknown()).optional(),tool_calls:z.array(z.unknown()).optional(),token_usage:record.nullish(),kernel_message_id:text})),
};

export {isCanonicalChatStreamEventType,UserStreamRecoveryError,validateCanonicalUserStreamEvent} from './im-user-events.js';
export {deriveRootFallbackTitle,sanitizeGeneratedThreadTitle,validateManualThreadTitle,THREAD_TITLE_SOURCES,type ThreadTitleSource} from './thread-title.js';
export {USER_STREAM_CLOSE_CODES, type UserStreamCloseCode} from './client-parity.js';
export {GatewayReplyError,gatewayReplyCorrelation,checkNodeNotice,nodeNotices,checkGatewayReply,checkNodeChatOperation,gatewayOperationNames,nodeChatReceipt,receiptStatus,nodeRegistration,nodeRegistrationAck,nodeToImFrame,imToNodeFrame,userResume,userPing,userPong,userStreamReady,USER_STREAM_CLOSE_REPLACED,USER_STREAM_CLOSE_REPLACED_REASON,userResync,userControl,userEventFrame,type ImGatewayFrame} from './im-chat-frames.js';

export {gatewayBusinessResult,gatewayChannelManifest,type GatewayChannelManifest,type ManagedGatewayChannel} from './im-gateway-results.js';

export type {ToNodeRequest} from './im-chat-frames.js';

/** Build a substring filter for contacts already projected for the viewer.
 *
 * Args:
 *   q: Directory search text, including optional @ before a username.
 */
export function contactMatcher(q: string) {
  // SQLite lower() is ASCII-only. Match Unicode names identically in IM and Web.
  const search = q.trim().toLowerCase();
  const usernameSearch = search.replace(/^@/, '');
  return (row: Partial<z.output<typeof contact>>) => !search ||
    [row.display_name, row.user_id, row.agent_id, row.node_name, row.owner_display_name, row.kind === 'agent' && row.signature]
      .some(value => typeof value === 'string' && value.toLowerCase().includes(search)) ||
    Boolean(usernameSearch && row.username?.toLowerCase().includes(usernameSearch));
}
