import {desktopActions,desktopReceipt,desktopWorkspace} from './pa-desktop-operation.js';
import {secretEnvelopeSchema,submissionSchema} from './node-secrets.js';
import {gmailGrant,localPluginConfigSchema} from './event-sources.js';
export { channelSecretAad, wechatSetupAad } from './channel-secrets.js';
import {workStopTarget,turnInterruption} from './work-progress.js';
import {capabilityBlock} from './capabilities.js';
import {guardrailStatusSchema, type GuardrailStatus} from './guardrail.js';
export {guardrailStatusSchema, type GuardrailStatus};
/** Product commands initiated by IM. Transport correlation and authorization belong to their owners. */
import {z} from 'zod';
import {parseAgentConfigurationFields, type AgentConfigurationFields} from './configuration-rpc.js';
import {
  customAcpWorkerProbeInputSchema,
  customAcpWorkerProbeResultSchema,
  customAcpWorkerRuntimeSchema,
  customAcpWorkerUpsertInputSchema,
  workerRuntimeCatalogItemSchema,
  workerRuntimeSchema,
} from './worker-runtimes.js';
import {
  chatCredentialFieldDescriptorSchema,
  credentialDeliveryModeSchema,
  credentialHandoffEnvelopeSchema,
  credentialMountSpecSchema,
  credentialTargetBindingSchema,
} from './credential-requests.js';

// A valid result must carry one of the alternatives checked by its wire decoder.
type WithField<T, K extends keyof T> = T & {[P in K]-?: Required<Pick<T, P>>}[K];
const text = z.string();
const id = text.regex(/\S/);
const strings = z.array(text);
const record = z.record(text, z.unknown());
const list = z.array(z.unknown());
const agent = z.object({agent_id:id});
const target = agent.extend({workspace_root:text.nullish()});
const workspaceTarget = z.union([target, z.object({workspace_root:id, agent_id:z.undefined().optional()})]);
const role = z.object({content:text,version:text.nullable()});
const errorText = {error:text.optional()};
const failure = {error_code:text.optional(),message:text.optional()};
const inspectionFailure = {error_code:'catalog_failed',message:'Capability inspection could not be completed. Retry shortly.'};
const configuration = z.custom<AgentConfigurationFields>(value => {
  try { parseAgentConfigurationFields(value); return true; } catch { return false; }
});
export const runtimeVerification = z.object({ticket:id,allow_unverified:z.boolean().optional()});
const verifyInput = z.discriminatedUnion('action',[
  z.object({action:z.literal('verify'),verification_id:id,main_runtime:workerRuntimeSchema,default_model:text.nullish(),reasoning_effort:text.nullish(),setup_operation_id:id.optional()}),
  z.object({action:z.literal('cancel'),verification_id:id}),
]);
const verifyResult = z.object({status:z.enum(['verified','failed','timeout','unsupported','cancelled']),code:text.optional(),ticket:id.optional()});
const intent = z.object({operation_id:id,candidate_fingerprint:id,expected_previous_fingerprint:text.nullable(),
  runtime_verification:runtimeVerification.optional(),authorization_deadline:z.number().optional(),authorization_timeout_ms:z.number().nonnegative().optional(),agent:configuration.and(agent),initial_role:text.optional()});
const receipt = z.object({operation_id:text.optional(),candidate_fingerprint:text.optional(),status:text.optional(),
  reason:z.enum(['applying','waiting_idle']).optional(),
  agent:configuration.nullish(),blocks:z.array(capabilityBlock).optional(),...failure});
const writtenReceipt = receipt.extend({operation_id:id,status:z.enum(['pending','applied','rejected'])});
export const desktopPermissionState = z.enum([
  'ready',
  'needs_permissions',
  'starting',
  'start_failed',
  'not_installed',
  'unsupported',
]);
export type DesktopPermissionState = z.infer<typeof desktopPermissionState>;
export const desktopPermissions = z.object({
  platform:z.enum(['darwin','win32','linux','other']),
  available:z.boolean(),
  state:desktopPermissionState.optional(),
  accessibility:z.boolean().optional(),
  screen_recording:z.boolean().optional(),
  app_name:text.optional(),
  install_source:z.enum(['system','bundled','missing']).optional(),
  message:text.optional(),
});
export type DesktopPermissions = z.infer<typeof desktopPermissions>;
const capabilities = z.object({models:list.optional(),skills:list.optional(),tools:list.optional(),commands:list.optional(),
  features:list.optional(),fixed_tools:strings.optional(),platform_default_model:text.nullish(),
  default_workspace_template:text.nullish(),inherited_approval_rules:z.unknown().optional(),
  worker_runtimes:list.optional(),main_runtimes:list.optional(),tool_approval_model:text.nullish(),
  guardrail:guardrailStatusSchema.nullish(),
  desktop_permissions:desktopPermissions.nullish()});
export type NodeCapabilities = z.infer<typeof capabilities>;
const catalogRead = capabilities.extend({capabilities:capabilities.optional(),...failure}).refine(value =>
  value.capabilities !== undefined || value.error_code !== undefined || Object.keys(capabilities.shape).some(key=>Object.hasOwn(value,key)));
const catalog = z.union([z.object({capabilities}),z.object({error_code:id,message:text})]);
const previewInput = z.object({features:z.record(text,z.boolean()),tool_ids:strings,skill_ids:strings,
  skills_selection_mode:z.literal('explicit_denylist'),scenario:text,work_mode:z.enum(['single_thread','global']).optional(),
  execution_mode:z.enum(['native','super']).optional(),
  main_runtime:workerRuntimeSchema.optional(),
  workspace_root:text.nullish(),workspace_mode:text.optional(),agent_id_hint:text.nullish(),heartbeat_enabled:z.boolean().optional(),cron_enabled:z.boolean().optional()});
const preview = z.object({preview:z.object({prompt:text,section_count:z.number()}).optional(),
  error:z.object({code:text,detail:text.optional()}).optional(),...failure}).refine((p): p is WithField<typeof p, 'preview' | 'error' | 'error_code'> => !!(p.preview || p.error || p.error_code));
const plugin = z.discriminatedUnion('action',[
  target.extend({action:z.literal('list_bundles')}),
  target.extend({action:z.literal('set_bundle'),target:id,enabled:z.boolean()}),
  target.extend({action:z.literal('remove_bundle'),target:id}),
]);
const pluginText = z.union([text,z.record(text,text)]);
const plugins = z.object({
  workspace:text.optional(),entries:z.array(z.object({name:text,display_name:pluginText.optional(),description:pluginText.optional(),
    version:text.optional(),enabled:z.boolean().optional(),state:text.optional(),rows:z.array(z.object({id:text,name:pluginText})).optional(),
    removable:z.boolean().optional(),diagnostics:strings.optional()})),diagnostics:strings.optional(),error:text.optional(),
  pending:z.object({action:text,target:text,enabled:z.boolean().optional(),phase:z.enum(['waiting','applying'])}).optional(),
});
const job = z.object({id,sessionId:text.optional(),name:text.optional(),instruction:text.optional(),
  schedule:record.optional(),status:z.enum(['active','paused','ended']).optional(),enabled:z.boolean().optional(),delete_after_run:z.boolean().optional()});
const usage = z.object({agent_id:text.optional(),node_id:text.optional(),statistics_since:text.nullish(),period_start:text.optional(),period_end:text.optional(),
  skills:z.array(z.object({name:text.optional(),skill_id:text.optional(),statistics_since:text.nullish(),source:text.optional(),state:text.optional(),
    use_count:z.int().optional(),uses_since_last_B:z.int().optional(),created_at:text.nullish(),last_used_at:text.nullish(),
    archived_at:text.nullish(),archive_error:text.nullish(),trend_buckets:z.array(z.number()).optional(),
    session_refs:z.array(z.object({session_id:text,tool_call_id:text,timestamp:text.optional(),location:text.optional()})).optional()})).optional(),
  heatmap_data:z.array(z.number()).optional(),health:z.object({created_auto_total:z.int().optional(),active_auto_total:z.int().optional(),used_auto_total:z.int().optional()}).optional()});
const legacyUsageReply = z.object({usage:usage.optional(),...errorText})
  .refine((p): p is WithField<typeof p,'usage' | 'error'> => !!p.usage || !!p.error);
const currentSkillUsage = usage.extend({
  statistics_since:text.nullable(), period_start:text, period_end:text,
  skills:z.array(usage.shape.skills.unwrap().element.extend({statistics_since:text.nullable()})),
});
/** Recognize fresh statistics without stripping provider fields from a retained sample. */
export function isCurrentSkillUsage(value:unknown):value is z.output<typeof currentSkillUsage> {
  return currentSkillUsage.safeParse(value).success;
}
const capabilityUsage = z.object({checked_at:text,active_schedules:z.int(),busy:z.array(z.object({kind:text,name:text}))});
const publicError = z.object({code:text,message:text,http_status:z.int().min(100).max(599).optional(),failed_model:text.optional(),
  dependencies:z.array(z.object({agent_id:id,display_name:text})).optional()});
const modelProtocol = z.enum(['openai-completions','anthropic-messages','openai-responses','google-generative-ai']);
const reasoningEffortLevel = z.enum(['off','minimal','low','medium','high','xhigh','max']);
const reasoningEfforts = z.partialRecord(reasoningEffortLevel, z.union([z.string().min(1), z.null()]));
/** Node-reported capabilities are independent of editable custom API mappings. */
export const readonlyModelReasoning = z.discriminatedUnion('kind',[
  z.object({kind:z.literal('fixed')}),
  z.object({kind:z.literal('selectable'),default:text,levels:z.array(text)}),
]);
const discoveredModel = z.object({id,name:text.optional(),context_window:z.int().positive().optional(),
  max_tokens:z.int().positive().optional(),input:z.array(z.enum(['text','image'])).optional()});
const model = z.object({id:id,original_name:id.optional(),display_name:text.optional(),context_window:z.int().positive().optional(),
  max_tokens:z.int().positive().optional(),input:z.array(z.enum(['text','image'])).optional(),
  reply_limit:z.int().positive().nullish(),
  reasoning_efforts:z.union([reasoningEfforts, z.null()]).optional()});
const modelUsage = z.object({agent_id:text,display_name:text,role:id});
const setupFields = z.object({usage_revision:id.optional(),replacements:z.array(z.object({from:id,to:id})).optional(),operation_id:id.optional(),allow_unverified:z.boolean().optional(),revision:text.optional(),
  provider:text.optional(),source:text.optional(),display_name:text.optional(),protocol:modelProtocol.optional(),
  base_url:text.optional(),model:text.optional(),api_key:text.optional(),models:z.array(model).optional()});
const setupInput = z.discriminatedUnion('action',[
  setupFields.extend({action:z.enum(['status','cancel','refresh_cli'])}),
  setupFields.extend({action:z.literal('verify_save'),operation_id:id,revision:text,models:z.array(model)}),
  setupFields.extend({action:z.literal('confirm_save'),operation_id:id}),
  setupFields.extend({action:z.literal('save'),revision:text,models:z.array(model)}),
  setupFields.extend({action:z.literal('remove'),revision:text,provider:text}),
  setupFields.extend({action:z.literal('login'),revision:text,provider:text,model:text}),
  setupFields.extend({action:z.literal('discover'),protocol:modelProtocol,base_url:id}),
]);
const sealedModel = setupFields.omit({api_key:true}).extend({
  action:z.enum(['discover','save','verify_save','login','status']),
  models:z.array(model.strict()).optional(),
}).strict();
const sealedBrowser = z.object({action:z.literal('pair'),profile:text.optional()}).strict();
const sealedProbe = customAcpWorkerProbeInputSchema.omit({env_updates:true}).strict();
const sealedUpsert = customAcpWorkerUpsertInputSchema.omit({env_updates:true}).extend({runtime_id:customAcpWorkerRuntimeSchema}).strict();
function sealedInput<I extends z.ZodType>(input:I) {return z.object({input,submission:submissionSchema});}
const setup = z.object({usage_revision:id.optional(),protected_login:z.boolean().optional(),reply_envelope:secretEnvelopeSchema.optional(),revision:text.optional(),catalog_error:text.optional(),default_model:text.optional(),workspace_base:text.optional(),
  supports_reply_limit:z.literal(true).optional(),
  services:z.array(z.object({provider:text,display_name:text.optional(),native:z.boolean().optional(),source:text.optional(),
    protocol:text.optional(),base_url:text.optional(),credential_stored:z.boolean().optional(),
    models:z.array(model.omit({original_name:true}).extend({name:text.optional(),usage:z.array(modelUsage).optional(),
      reasoning:readonlyModelReasoning.optional(),legacy_capabilities:z.boolean().optional(),legacy_reasoning:z.boolean().optional()}))})).optional(),
  models:z.array(z.object({provider:text,model:text,display_name:text.optional()})).optional(),
  catalog:z.array(z.object({provider:text,display_name:text.optional(),models:z.array(z.object({id:text,name:text.optional(),
    contextWindow:z.number().optional(),maxTokens:z.number().optional(),inputModalities:strings.optional(),reasoning:readonlyModelReasoning.optional()}))})).optional(),
  discovered_models:z.array(discoveredModel).optional(),
  main_runtimes:z.array(workerRuntimeCatalogItemSchema).optional(),
  guardrail:guardrailStatusSchema.nullish(),
  operation:z.object({id:text,changed_agents:strings.optional(),phase:z.enum(['verified','unverified','applying']).optional(),unverified:z.boolean().optional(),state:z.enum(['waiting','testing','succeeded','failed','cancelled']),code:text.optional(),url:text.optional(),
    message:text.optional(),error:publicError.optional()}).optional(),error:publicError.optional(),...failure
}).refine((value): value is WithField<typeof value, 'revision' | 'error_code' | 'error'> => value.revision !== undefined || !!value.error_code || !!value.error);
const browserStatus = z.object({
  supported:z.boolean(),
  state:z.enum(['unsupported','not_paired','paired','verified','reconnect']),
  chrome_installed:z.boolean(),
  chrome_running:z.boolean(),
  chrome_version_ok:z.boolean(),
  paired_profile:text.optional(),
  selected_profile:text,
  extension_installed:z.boolean(),
  profiles:z.array(z.object({profile:text,extension_installed:z.boolean()})),
  last_checked_at:text.optional(),
});
const browserInput = z.discriminatedUnion('action',[
  z.object({action:z.literal('status'),profile:text.optional()}),
  z.object({action:z.literal('open-guide'),profile:text.optional(),target:z.enum(['auto','store','token']).optional()}),
  z.object({action:z.literal('pair'),profile:text.optional(),token:text}),
  z.object({action:z.literal('disconnect')}),
]);
const browserReply = z.object({
  browser:browserStatus.optional(),
  opened:z.enum(['store','token']).optional(),
  error:publicError.optional(),
  ...failure,
}).refine((value): value is WithField<typeof value, 'browser' | 'error' | 'error_code'> => !!(value.browser || value.error || value.error_code));
const wechatSetupInput = z.discriminatedUnion('action',[
  agent.extend({action:z.literal('start'),editing_channel_id:id.optional()}),
  agent.extend({action:z.literal('status'),setup_id:id}),
  agent.extend({action:z.literal('verify_code'),setup_id:id,code:text.regex(/^\d{1,12}$/)}),
  agent.extend({action:z.literal('cancel'),setup_id:id}),
]);
const wechatSetupResult = z.object({
  setup_id:text.optional(),
  state:z.enum(['waiting_scan','scanned','need_verify_code','confirmed','expired','failed','cancelled']),
  qr_svg:text.optional(),
  expires_at:text.optional(),
  binding:z.object({bot_token:id,bot_id:id,owner_user_id:id,base_url:id}).optional(),
  ...failure,
});
const wechatSealedSession = agent.extend({
  owner_id:id, node_id:id, key_id:id, channel_id:id, credential_revision:z.int().positive(),
  reply_public_key:z.base64().length(44),
});
const wechatSealedInput = z.discriminatedUnion('action',[
  wechatSealedSession.extend({action:z.literal('start'),editing_channel_id:id.optional()}),
  wechatSealedSession.extend({action:z.literal('status'),setup_id:id}),
  wechatSealedSession.extend({action:z.literal('verify_code'),setup_id:id,envelope:secretEnvelopeSchema}),
  wechatSealedSession.extend({action:z.literal('cancel'),setup_id:id}),
]);
const wechatSealedResult = wechatSetupResult.omit({qr_svg:true,message:true,binding:true}).extend({
  request_id:text.optional(), node_id:id.optional(), reply:secretEnvelopeSchema.optional(),
  binding:z.object({bot_id:id,owner_user_id:id,base_url:id,envelope:secretEnvelopeSchema}).strict().optional(),
}).strict();
const fork = z.discriminatedUnion('ok',[
  z.object({ok:z.literal(true),new_session_id:text.optional(),id_map:z.record(text,text),error:z.never().optional()}),
  z.object({ok:z.literal(false),error:text,id_map:z.never().optional()}),
]);
const permission = z.object({ok:z.boolean(),error:text.optional()});
const state = z.object({state:z.enum(['running','idle','offline','unknown'])});
const proof = z.object({valid:z.boolean().optional(),checked_at:text.optional(),owner_agent_id:text.optional(),session_id:text.optional(),
  next_check_at:text.optional(),pending_occurrence_id:text.optional(),reason_code:z.enum(['missing','inactive','expired','owner_or_session_mismatch','unavailable']).optional(),...errorText
}).refine((p): p is typeof p & ({error:string} | {valid:boolean;checked_at:string}) => p.error !== undefined || p.valid !== undefined && p.checked_at !== undefined);
function command<const Name extends string,I extends z.ZodType,O extends z.ZodType>(
  responseType:Name,input:I,result:O,invalid?:z.output<NoInfer<O>>,
) { return {responseType,input,result,read:result,invalid,inspection:false as const}; }
function inspection<const Name extends string,I extends z.ZodType,O extends typeof catalog | typeof preview>(responseType:Name,input:I,result:O) {
  return {responseType,input,result,read:result,inspection:true as const,invalid:inspectionFailure};
}

/** The wire names are intentionally explicit, including older irregular spellings. */
const acpProbeResult = z.object({
      probe:customAcpWorkerProbeResultSchema.optional(),
      ...failure,
    }).refine(
      (p): p is WithField<typeof p, 'probe' | 'error_code'> => p.probe !== undefined || !!p.error_code,
    );
const acpUpsertResult = z.object({
      worker_runtimes:z.array(workerRuntimeCatalogItemSchema).optional(),
      catalog_item:workerRuntimeCatalogItemSchema.optional(),
      ...failure,
    }).refine(
      (p): p is WithField<typeof p, 'worker_runtimes' | 'error_code'> => p.worker_runtimes !== undefined || !!p.error_code,
    );
export const nodeCommands = {
  'node.secret.challenge':command('node.secret.challenge.result',z.object({}),z.object({challenge:id,connection_id:id})),
  'node.setup.sealed':command('node.setup.sealed.result',sealedInput(sealedModel),setup,{error_code:'credential_invalid'}),
  'node.browser.sealed':command('node.browser.sealed.result',sealedInput(sealedBrowser),browserReply,{error_code:'credential_invalid'}),
  'node.acp_workers.probe.sealed':command('node.acp_workers.probe.sealed.result',sealedInput(sealedProbe),acpProbeResult,{error_code:'credential_invalid'}),
  'node.acp_workers.upsert.sealed':command('node.acp_workers.upsert.sealed.result',sealedInput(sealedUpsert),acpUpsertResult,{error_code:'credential_invalid'}),
  'node.runtime.verify':command('node.runtime.verify.result',verifyInput,verifyResult,{status:'failed',code:'connection_failed'}),
  'agent.runtime.restart':command('agent.runtime.restart.result',agent.extend({lifecycle_revision:z.int()}),
    z.object({ok:z.boolean(),resumed:z.boolean().optional(),message:text.optional()}),{ok:false}),
  'agent.runtime.reconnect':command('agent.runtime.reconnect.result',agent.extend({runtime_verification:runtimeVerification,lifecycle_revision:z.int()}),z.object({ok:z.boolean(),message:text.optional()}),{ok:false}),
  'agent.create':{...command('agent.created',intent,writtenReceipt),read:receipt},
  'agent.config.apply':{...command('agent.config.apply.result',intent,writtenReceipt),read:receipt},
  'agent.config.operation.status':{...command('agent.config.operation.status.result',z.object({operation_id:id}),writtenReceipt),read:receipt},
  'agent.config.get':command('agent.config',agent,configuration.and(z.object({agent:configuration.nullish()}))),
  'agent.capabilities.resolve':{...inspection('agent.capabilities',target.extend({main_runtime:workerRuntimeSchema.optional()}),catalog),read:catalogRead},
  'node.capabilities.resolve':{...inspection('node.capabilities',z.object({workspace_root:text.optional(),agent_id_hint:text.optional(),main_runtime:workerRuntimeSchema.optional()}),catalog),read:catalogRead},
  'node.models.catalog':command(
    'node.models.catalog.result',
    z.object({}),
    z.object({
      platform_default_model:text.nullable().optional(),
      tool_approval_model:text.nullish(),
      guardrail:guardrailStatusSchema.nullish(),
      models:z.array(z.looseObject({
        name:text,
        provider:text,
        display_name:text.optional(),
        provider_display_name:text.optional(),
        reasoning:readonlyModelReasoning.nullish(),
      })).optional(),
      worker_runtimes:z.array(workerRuntimeCatalogItemSchema).optional(),
      ...failure,
    }).refine(
      (p): p is WithField<typeof p, 'models' | 'error_code'> => p.models !== undefined || !!p.error_code,
    ),
    {error_code:'model_catalog_unavailable',message:'Node model catalog is unavailable.'},
  ),
  'node.workers.refresh':command(
    'node.workers.refresh.result',
    z.object({}),
    z.object({worker_runtimes:z.array(workerRuntimeCatalogItemSchema).optional(),...failure}).refine(
      (p): p is WithField<typeof p, 'worker_runtimes' | 'error_code'> => p.worker_runtimes !== undefined || !!p.error_code,
    ),
    {error_code:'worker_refresh_unavailable',message:'Worker model refresh could not be completed.'},
  ),
  'node.runtime_settings.update':command(
    'node.runtime_settings.update.result',
    z.object({
      worker_runtimes:z.array(workerRuntimeSchema).nonempty().optional(),
      tool_approval_model:text.nullable().optional(),
    }).refine(value => value.worker_runtimes !== undefined || value.tool_approval_model !== undefined),
    z.object({
      worker_runtimes:z.array(workerRuntimeCatalogItemSchema).optional(),
      tool_approval_model:text.nullish(),
      guardrail:guardrailStatusSchema.nullish(),
      ...failure,
    }).refine(
      (p): p is WithField<typeof p, 'worker_runtimes' | 'error_code'> => p.worker_runtimes !== undefined || !!p.error_code,
    ),
    {error_code:'invalid_node_runtime_settings',message:'Invalid node runtime settings update.'},
  ),
  'node.acp_workers.probe':command(
    'node.acp_workers.probe.result',
    customAcpWorkerProbeInputSchema,
    acpProbeResult,
    {error_code:'invalid_acp_worker',message:'Invalid custom ACP worker probe configuration.'},
  ),
  'node.acp_workers.upsert':command(
    'node.acp_workers.upsert.result',
    customAcpWorkerUpsertInputSchema.extend({runtime_id:customAcpWorkerRuntimeSchema}),
    acpUpsertResult,
    {error_code:'invalid_acp_worker',message:'Invalid custom ACP worker configuration.'},
  ),
  'node.acp_workers.delete':command(
    'node.acp_workers.delete.result',
    z.object({runtime_id:customAcpWorkerRuntimeSchema}),
    z.object({
      worker_runtimes:z.array(workerRuntimeCatalogItemSchema).optional(),
      ...failure,
    }).refine(
      (p): p is WithField<typeof p, 'worker_runtimes' | 'error_code'> => p.worker_runtimes !== undefined || !!p.error_code,
    ),
    {error_code:'invalid_acp_worker',message:'Custom ACP worker could not be removed.'},
  ),
  'node.approval.resolve':command(
    'node.approval.resolve.result',
    z.object({workspace_root:id}),
    z.object({inherited_approval_rules:z.unknown().optional(),...failure}),
  ),
  'agent.prompt.preview.request':inspection('agent.prompt.preview',previewInput.extend({agent_id:id}),preview),
  'node.prompt.preview.request':inspection('node.prompt.preview',previewInput,preview),
  'node.plugins.request':command('node.plugins',plugin,z.object({plugins:plugins.optional(),...errorText}).refine((p): p is WithField<typeof p, 'plugins' | 'error'> =>!!p.plugins || !!p.error),{error:'Invalid plugin command'}),
  'node.skills.usage.request':{...command('node.skills.usage',target,z.union([
    z.object({usage:currentSkillUsage}),z.object({error:id}),
  ])),read:legacyUsageReply},
  'agent.capability-usage.request':command('agent.capability-usage',agent,z.object({usage:capabilityUsage.optional(),error:publicError.optional()}).refine((p): p is WithField<typeof p, 'usage' | 'error'> =>!!p.usage || !!p.error),
    {error:{code:'capability_usage_unavailable',message:'Unable to confirm capability usage'}}),
  'node.heartbeat.md.request':command('node.heartbeat.md',workspaceTarget,z.object({content:text})),
  'node.agent.signature.request':command('node.agent.signature',agent.extend({display_name:id,role_hash:text.regex(/^[0-9a-f]{64}$/)}),
    z.union([z.object({signature:id.max(160)}),z.object({error:z.enum(['unavailable','stale','unsafe'])})]),{error:'unavailable'}),
  'node.thread.title.request':command('node.thread.title',agent.extend({
    conversation_title:text.max(120).optional(),
    conversation_type:z.enum(['direct','group']).optional(),
    root_sender:text.max(120),
    root_role:z.enum(['user','agent']).optional(),
    root_text:text.max(1600),
    reply_sender:text.max(120),
    reply_role:z.enum(['user','agent']).optional(),
    reply_text:text.max(1600),
    earlier_replies:z.array(z.object({sender:text.max(120),role:z.enum(['user','agent']).optional(),text:text.max(600)})).max(4).optional(),
    previous_title:text.max(120).optional(),
  }),z.union([z.object({title:id.max(120),needs_refinement:z.boolean().optional()}),z.object({error:z.enum(['unavailable','stale','unsafe'])})]),{error:'unavailable'}),
  'node.agent.role.request':command('node.agent.role',agent.extend({
    update:role.optional(),
    recovery:z.discriminatedUnion('action',[
      z.object({action:z.literal('check')}),
      z.object({action:z.literal('save'),binding_id:id,request_key:id}),
      z.object({action:z.literal('restore'),binding_id:id,version:id}),
    ]).optional(),
  }),z.union([
    z.object({role,recoverable:z.boolean().optional(),error:z.never().optional()}),z.object({error:z.enum(['role_conflict','role_unavailable','role_too_long']),role:z.never().optional()}),
  ]),{error:'role_unavailable'}),
  'node.cron.jobs.request':command('node.cron.jobs',workspaceTarget,z.object({jobs:z.array(job).optional(),...errorText}).refine((p): p is WithField<typeof p, 'jobs' | 'error'> =>!!p.jobs || !!p.error)),
  'node.cron.delete.request':command('node.cron.delete',target.extend({job_id:id,actor_user_id:id,operation_id:id}),z.object({deleted:z.boolean()})),
  'node.setup.request':command('node.setup',setupInput,setup,{error_code:'setup_invalid',message:'Model setup is unavailable'}),
  'node.browser.request':command('node.browser',browserInput,browserReply,{error_code:'browser_invalid',message:'Browser pairing is unavailable'}),
  'node.desktop.verify':command('node.desktop.verify.result',z.object({
    owner_id:id,node_epoch:z.int().positive(),operation:z.enum(desktopActions),challenge:id,proof:id,
    workspace:desktopWorkspace.optional(),receipt:desktopReceipt.optional(),claimed_at:z.int().nonnegative().optional(),
  }),z.object({verified:z.boolean()}),{verified:false}),
  'node.desktop_control.ensure':command(
    'node.desktop_control.ensure.result',
    z.object({repair:z.boolean().optional()}),
    z.object({desktop_permissions:desktopPermissions,recovered:z.boolean()}),
    {desktop_permissions:{platform:'other',available:false,state:'start_failed',message:'Desktop control recovery is unavailable'},recovered:false},
  ),
  'node.wechat.setup.sealed.request':command('node.wechat.setup.sealed.result',wechatSealedInput,wechatSealedResult,{state:'failed',error_code:'setup_invalid'}),
  'node.wechat.setup.request':command('node.wechat.setup.result',wechatSetupInput,wechatSetupResult,{state:'failed',error_code:'setup_invalid',message:'WeChat setup is unavailable'}),
  'node.distill.prompt.request':command('node.distill.prompt',z.object({sources:z.array(z.object({conversation_id:id,source_agent_id:id,
    external_source:text.optional(),external_chat_id:text.optional()})).nonempty(),execution_agent_id:id,target_scope:z.enum(['agent','global'])}),
    z.object({prompt:text.optional(),...failure}).refine((p): p is WithField<typeof p, 'prompt' | 'error_code'> =>p.prompt !== undefined || !!p.error_code),{error_code:'invalid_request',message:'Invalid distill request'}),
  'session.fork.request':command('session.fork.result',z.object({source_conversation_id:id,new_conversation_id:id,agent_id:id,
    fork_point:z.object({message_id:id}),source_external_source:text.optional(),source_external_chat_id:text.optional()}),fork,{ok:false,error:'Invalid fork request'}),
  'agent.work.stop':command('agent.work.stop.result',agent.extend({
    owner_id:id,lifecycle_revision:z.int().positive(),operation_id:id,target:workStopTarget,check_only:z.boolean(),
  }),z.object({status:z.enum(['stopped','stale','pending']),paused:z.int().nonnegative().optional()}),{status:'pending'}),
  'agent.work.interrupt_turn':command('agent.work.interrupt_turn.result',agent.extend({
    owner_id:id,lifecycle_revision:z.int().positive(),operation_id:id,node_epoch:z.int().positive(),session_id:id,turn_id:id,check_only:z.boolean(),
  }),turnInterruption,{status:'pending'}),
  'agent.work.cancel':command('agent.work.cancel.result',agent.extend({
    owner_id:id,lifecycle_revision:z.int().positive(),operation_id:id,node_epoch:z.int().nonnegative().optional(),session_id:id.optional(),turn_id:id.optional(),check_only:z.boolean().optional(),
  }),z.object({status:z.enum(['stopped','idle','stale','pending']),paused:z.int().nonnegative().optional()}),{status:'pending'}),
  'node.work.query':command(
    'node.work.query.result',
    z.discriminatedUnion('action',[
      agent.extend({
        owner_id:id,action:z.literal('view'),session_id:id.optional(),message_id:id.optional(),
        before_turn:id.optional(),before_seq:z.int().nonnegative().optional(),
        timeline:z.enum(['main','combined']).optional(),limit:z.int().min(1).max(100).optional(),
        view_mode:z.enum(['full','summary']).optional(),catalog:z.enum(['inline','separate']).optional(),
        im_seq_offset:z.int().nonnegative().optional(),
      }),
      agent.extend({
        owner_id:id,action:z.literal('turns'),session_id:id,before_turn:id.optional(),
        limit:z.int().min(1).max(100).optional(),view_mode:z.enum(['full','summary']).optional(),
        catalog:z.enum(['inline','separate']).optional(),im_seq_offset:z.int().nonnegative().optional(),
      }),
      agent.extend({owner_id:id,action:z.literal('turn'),session_id:id,turn_id:id,im_seq_offset:z.int().nonnegative().optional()}),
      agent.extend({
        owner_id:id,action:z.literal('items'),session_id:id,turn_id:id,
        after_seq:z.int().nonnegative().optional(),after_revision:z.int().nonnegative().optional(),
        limit:z.int().min(1).max(200).optional(),view_mode:z.enum(['full','preview']).optional(),
        im_seq_offset:z.int().nonnegative().optional(),
      }),
      agent.extend({owner_id:id,action:z.literal('item'),session_id:id,turn_id:id,item_id:id,im_seq_offset:z.int().nonnegative().optional()}),
      agent.extend({
        owner_id:id,action:z.literal('focus'),session_id:id.optional(),turn_id:id.optional(),
        message_id:id.optional(),timeline:z.enum(['main','combined']).optional(),
        catalog:z.enum(['inline','separate']).optional(),im_seq_offset:z.int().nonnegative().optional(),
      }),
      agent.extend({owner_id:id,action:z.literal('controls'),session_id:id,after_seq:z.int().nonnegative().optional(),limit:z.int().min(1).max(200).optional(),im_seq_offset:z.int().nonnegative().optional()}),
    ]),
    z.discriminatedUnion('ok',[
      z.object({ok:z.literal(true),data:record}),
      z.object({ok:z.literal(false),error:z.enum(['deleted','not_found','unauthorized','unavailable'])}),
    ]),
    {ok:false,error:'unavailable'},
  ),
  'agent.work.permission':command('agent.work.permission.result',z.object({root_agent_id:id,lifecycle_revision:z.int().optional(),
    session_id:id,decision:id,reason:text}),permission,{ok:false,error:'request_ended'}),
  'agent.deletion.preview':command('agent.deletion.preview.result',agent,z.object({workspace:z.object({path:text,witness:text}).optional()})),
  'task.execution.state':{...command('task.execution.state.result',agent,state),read:z.object({state:text.optional()})},
  'task.wait.validate':command('task.wait.validate.result',z.object({agent_id:id,conversation_id:id,graph_id:id,node_id:id,schedule_id:id}),proof,{error:'Invalid task wait request'}),
  'node.event_source.gmail.begin':command('node.event_source.gmail.begin.result',
    z.object({grant:gmailGrant,app:secretEnvelopeSchema}), z.object({challenge:text.regex(/^[A-Za-z0-9_-]{43}$/).optional()}), {}),
  'node.event_source.gmail.finish':command('node.event_source.gmail.finish.result',
    z.object({grant:gmailGrant,authorization:secretEnvelopeSchema}),
    z.object({credential:z.object({account_email:text.min(1).max(256),envelope:secretEnvelopeSchema}).optional()}), {}),
  'node.event_source.reseal':command('node.event_source.reseal.result',
    agent.extend({source_id:id,key_id:id,source_revision:z.int(),secret_revision:z.int(),config:localPluginConfigSchema}),
    z.object({envelope:secretEnvelopeSchema.optional()}), {}),
  'node.event_source.retry':command('node.event_source.retry.result',agent.extend({source_id:id}),z.object({ok:z.boolean(),error:text.optional()}),{ok:false,error:'Invalid event source retry request'}),
  'node.credential.handoff':command(
    'node.credential.handoff.result',
    z.discriminatedUnion('action',[
      agent.extend({
        action:z.literal('submit'),
        owner_id:id,
        node_id:id,
        consumer_id:id,
        credential_slot:id,
        request_id:id,
        submit_attempt_id:id,
        card_seq:z.int().nonnegative(),
        attempt_seq:z.int().nonnegative(),
        delivery_mode:credentialDeliveryModeSchema,
        target_display:id,
        target_binding:credentialTargetBindingSchema,
        mount_spec:credentialMountSpecSchema.optional(),
        fields:z.array(chatCredentialFieldDescriptorSchema).min(1).max(8),
        credential_key_id:id,
        envelope:credentialHandoffEnvelopeSchema,
      }),
      agent.extend({
        action:z.literal('status'),
        owner_id:id,
        node_id:id,
        consumer_id:id,
        credential_slot:id,
        request_id:id,
        submit_attempt_id:id,
        card_seq:z.int().nonnegative(),
        attempt_seq:z.int().nonnegative(),
      }),
      agent.extend({
        action:z.literal('clear'),
        consumer_id:id,
        credential_slot:id,
        clear_seq:z.int().nonnegative(),
        cleared_through_card_seq:z.int().nonnegative(),
      }),
    ]),
    z.object({
      status:z.enum(['verified','failed','superseded','in_progress','unknown','cleared','superseded_by_newer_credential']),
      error_code:text.optional(),
      message:text.optional(),
      mounted_tools:z.array(id).optional(),
    }),
    {status:'failed',error_code:'invalid_credential_handoff_request',message:'Invalid credential handoff request'},
  ),
} as const;

export type NodeCommand = keyof typeof nodeCommands;
type Spec<K extends NodeCommand> = (typeof nodeCommands)[K];
export type NodeParams<K extends NodeCommand> = z.output<Spec<K>['input']>;
export type NodeInput<K extends NodeCommand> = NodeParams<K> & {request_id?:string; deadline_at?:number; timeout_ms?:number};
export type NodeOutput<K extends NodeCommand> = z.output<Spec<K>['read']>;
export type NodeReply<K extends NodeCommand> = z.output<Spec<K>['result']>;
export type NodeRequest = <K extends NodeCommand>(nodeId:string,command:K,payload:NodeInput<NoInfer<K>>,signal?:AbortSignal)=>Promise<NodeOutput<K>>;
export type ConfigurationCommand = 'agent.create' | 'agent.config.apply' | 'agent.config.operation.status';
export type ConfigurationRequest = <K extends ConfigurationCommand>(nodeId:string,command:K,payload:NodeInput<NoInfer<K>>)=>Promise<NodeOutput<K>>;
export interface NodeRequestContext {requestId:string; deadlineAt?:number}
type HandlerResult<K extends NodeCommand> = Spec<K>['inspection'] extends true ? void : NodeReply<K>;
export type NodeHandlers = {[K in NodeCommand]: (
  input:NodeParams<K>, context:NodeRequestContext, reply:(result:NodeReply<K>)=>Promise<void>
) => HandlerResult<K> | Promise<HandlerResult<K>>};

export const inspectionReplies: ReadonlySet<string> = new Set(Object.values(nodeCommands).filter(c=>c.inspection).map(c=>c.responseType));
export const rpcReplyTypes: ReadonlySet<string> = new Set(Object.values(nodeCommands).map(c=>c.responseType));
export function isNodeCommand(type:string): type is NodeCommand { return Object.hasOwn(nodeCommands,type); }

function checked<S extends z.ZodType>(command:NodeCommand,schema:S,value:unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    const fields = result.error.issues[0]?.path ?? [];
    // Dictionary keys in feature selections and provider data can contain user text.
    const path = fields.slice(0,fields.indexOf('features') >= 0 ? fields.indexOf('features')+1 : fields.length).join('.') || '(payload)';
    throw new Error(`Invalid ${command} field ${path}`);
  }
  return result.data;
}
/** Validate the incoming business parameters before invoking the command's handler. */
export function decodeNodeInput<K extends NodeCommand>(command:K,value:unknown): NodeParams<K> {
  return checked(command,nodeCommands[command].input,value) as NodeParams<K>;
}
/** Preserve legacy receipt identity and extensions for the durable configuration owner. */
export function decodeNodeResult<K extends NodeCommand>(command:K,value:unknown): NodeOutput<K> {
  checked(command,nodeCommands[command].read,value);
  return value as NodeOutput<K>;
}
