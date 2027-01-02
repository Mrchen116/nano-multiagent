import {agentWorkerPolicySchema, runtimeModeRiskTierSchema, workerRuntimeCatalogItemSchema, workerRuntimeSchema} from './worker-runtimes.js';
import {z} from 'zod';
import {COLLABORATION_SCOPES} from './collaboration.js';
import {agentHealthSummarySchema} from './agent-health.js';
import {nodeUpdateView} from './im-node-update-http.js';
import {
  desktopPermissions,
  guardrailStatusSchema,
  nodeCommands,
  runtimeVerification,
  type DesktopPermissions,
  type DesktopPermissionState,
  type GuardrailStatus,
} from './node-rpc.js';
export {guardrailStatusSchema, type DesktopPermissions, type DesktopPermissionState, type GuardrailStatus};

const text = z.string();
const strings = z.array(text);
const flag = z.boolean();
const approval = z.enum(['cc','codex']);
const inherited = z.enum(['codex','cc','dsh']);
const workMode = z.enum(['single_thread','global']);
const selection = nodeCommands['node.prompt.preview.request'].input.shape.skills_selection_mode;
const scope = z.enum(COLLABORATION_SCOPES);
const features = z.record(text,flag);
const heartbeat = z.object({every:text.optional(),active_hours:z.object({start:text.optional(),end:text.optional(),timezone:text.optional()}).optional()});
const summary = z.looseObject({
  agent_id:text,user_id:text.nullish(),owner_id:text,display_name:text,description:text,profile_version:z.int(),default_model:text.nullable(),
  execution_mode:z.enum(['native','super']).optional(),
  main_runtime:workerRuntimeSchema.optional(),
  runtime_mode:text.nullish(),
  effective_runtime_mode:text.nullish(),
  effective_runtime_mode_label:text.nullish(),
  effective_runtime_mode_risk:runtimeModeRiskTierSchema.nullish(),
  mode_apply_timing:z.enum(['immediate','next_turn']).optional(),
  workspace_root:text.nullable(),workspace_is_default:flag.nullable(),node_id:text.nullish(),node_name:text.nullish(),
  node_status:text.nullish(),avatar_variant:z.int().nullish(),updated_at:text.nullish(),
  health:agentHealthSummarySchema.nullish(),
  lifecycle_disabled:flag.optional(),lifecycle_stopping:flag.optional(),runtime_unavailable:flag.optional(),
});
export const profile = summary.extend({
  signature:text.optional(), signature_source:z.enum(['manual','auto','legacy']).optional(),
  signature_status:z.enum(['empty','pending','ready','failed']).optional(),
  worker_policy:agentWorkerPolicySchema.nullish(),
  skills:strings.nullable(), tool_allowlist:strings, collaboration_scope:scope, reasoning_effort:text.nullable(),
  model_fallbacks:strings.optional(), skills_selection_mode:selection.nullish(), approval_mode:approval.nullish(),
  heartbeat:heartbeat.optional(), heartbeat_json:text.nullish(), work_mode:workMode.optional(),features:features.optional(),
});
export const summaries = z.union([z.array(summary),z.object({items:z.array(summary)})]);
export const nodeInfo = z.looseObject({
  node_id:text,owner_id:text,node_name:text,status:text,last_heartbeat_at:text,agent_count:z.int(),version:text,
  relay_enabled:flag,reporting_enabled:flag,alias:text.nullable(),last_error:text.nullable(),update:nodeUpdateView.optional(),
});
const write = z.object({
  runtime_verification:runtimeVerification.optional(),
  signature_mode:z.enum(['manual','auto']).optional(),
  execution_mode:z.enum(['native','super']).optional(),
  main_runtime:workerRuntimeSchema.optional(),
  runtime_mode:text.nullish(),
  worker_policy:agentWorkerPolicySchema.nullish(),
  display_name:text,description:text.optional(),workspace_root:text.nullish(),skills:strings.optional(),
  skills_selection_mode:selection.nullish(),tool_allowlist:strings.optional(),collaboration_scope:scope.optional(),
  default_model:text.nullish(),model_fallbacks:strings.optional(),reasoning_effort:text.nullish(),approval_mode:approval.nullish(),
  features:features.nullish(),work_mode:workMode.nullish(),heartbeat_json:text.nullish(),
  confirm_existing_workspace:flag.optional(),confirm_scope_widen:flag.optional(),confirm_runtime_switch:flag.optional(),
});
export const createProfile = write.extend({agent_id:text,owner_id:text.optional(),avatar_variant:z.int().nullish(),initial_role:text.optional()});
export const updateProfile = write.extend({profile_version:z.int(),heartbeat:heartbeat.nullish()});
const pluginText = z.union([text,z.record(text,text)]);
const option = z.object({name:text,description:text,default_on:flag.optional(),enabled:flag.nullish(),location:text.nullish(),
  source_group:z.enum(['workspace','global','compatibility']).nullish(),plugin_bundle:text.nullish(),plugin_title:pluginText.nullish()});
const reasoning = z.discriminatedUnion('kind',[z.object({kind:z.literal('fixed')}),z.object({kind:z.literal('selectable'),default:text,levels:strings})]);
const model = z.object({name:text,provider:text,display_name:text.optional(),provider_display_name:text.optional(),reasoning:reasoning.nullish()});
const feature = z.object({key:text,roles:z.array(z.enum(['root','personal'])).optional(),modes:z.array(workMode).optional(),
  dsh_only:flag.optional(),
  label_i18n:text,help_i18n:text,default_on:flag,available:flag,requires:z.object({features:strings,tools:strings,skills:strings})});
const pendingOperation = z.object({
  operation_id:text,
  status:text,
  changed_keys:strings.optional(),
  reason:z.enum(['applying','waiting_idle']).optional(),
  started_at:text.optional(),
});
export type PendingConfigOperation = z.output<typeof pendingOperation>;
export const catalog = z.looseObject({
  worker_runtimes:z.array(workerRuntimeCatalogItemSchema).optional(),
  main_runtimes:z.array(workerRuntimeCatalogItemSchema).optional(),
  tool_approval_model:text.nullish(),
  guardrail:guardrailStatusSchema.nullish(),
  desktop_permissions:desktopPermissions.nullish(),
  node_id:text, agent_id:text.optional(), workspace_root:text.nullish(),models:z.array(model),skills:z.array(option),tools:z.array(option),
  commands:z.array(z.looseObject({name:text,description:text.optional()})).optional(), features:z.array(feature),
  fixed_tools:strings,inherited_approval_rules:inherited.nullable(),platform_default_model:text.nullable(),default_workspace_template:text.nullish(),
});
export const approvalView = z.object({inherited_approval_rules:inherited.nullable()});
const savedModel = model.pick({name:true,display_name:true,provider_display_name:true}).extend({provider:text.optional(),source:z.enum(['explicit','inherited'])});
const display = z.looseObject({
  execution_mode:z.enum(['native','super']).optional(),
  main_runtime:workerRuntimeSchema.optional(),
  runtime_mode:text.nullish(),
  effective_runtime_mode:text.nullish(),
  effective_runtime_mode_label:text.nullish(),
  effective_runtime_mode_risk:runtimeModeRiskTierSchema.nullish(),
  worker_policy:agentWorkerPolicySchema.nullish(), revoked_runtimes:z.array(workerRuntimeSchema).optional(),
  profile_version:z.int(),derived_current:flag,models:z.array(savedModel),
  reasoning:z.object({value:text,source:z.enum(['explicit','inherited'])}).nullable(),
  features:z.array(z.object({key:text,label_i18n:text.optional(),help_i18n:text.optional(),enabled:flag.nullable(),source:text})),
  tools:z.array(z.object({name:text, description:text})),skills:z.array(z.object({name:text,description:text.optional(),
    enabled:flag.nullable(),source_group:z.enum(['workspace','global','compatibility']).nullish(),source:text})),
  skills_selection_mode:selection,approval_mode:approval.nullable(),inherited_approval_rules:inherited.nullable(),
  guardrail:guardrailStatusSchema.nullish(),
});
export function settingsRead<T extends z.ZodType>(data:T) {
  return z.object({source:z.enum(['current','last_known','unavailable']),captured_at:text.nullable(),data:data.nullable(),
    error:z.object({code:text,message:text}).nullable()});
}
export const liveModels = z.object({
  platform_default_model:text.nullable(),
  tool_approval_model:text.nullish(),
  guardrail:guardrailStatusSchema.nullish(),
  models:z.array(model),
  worker_runtimes:z.array(workerRuntimeCatalogItemSchema).optional(),
  main_runtimes:z.array(workerRuntimeCatalogItemSchema).optional(),
});
export const settings = z.object({
  config:profile, node:z.object({node_id:text.nullable(),state:text}), display:settingsRead(display),
  live_capabilities:catalog.nullable(), live_models:liveModels.nullish(),
  pending_operation:pendingOperation.nullable(),ready:flag,
});
export type WireLiveModels = z.output<typeof liveModels>;
export type WireAgentConfig = z.output<typeof profile>;
export type ConfigurationDisplay = z.output<typeof display>;
