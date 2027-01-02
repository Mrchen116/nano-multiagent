import {z} from 'zod';
import {customAcpWorkerProbeInputSchema, customAcpWorkerProbeResultSchema, customAcpWorkerUpsertInputSchema, workerRuntimeCatalogItemSchema} from './worker-runtimes.js';
import {imJsonOperation} from './im-json-operation.js';
import {nodeCommands} from './node-rpc.js';
import {scheduleActions} from './runtime-rpc-schedule.js';
import {approvalView, catalog, createProfile, guardrailStatusSchema, nodeInfo, profile, settings, settingsRead, summaries, updateProfile} from './im-control-catalog.js';

export {channelHttp, channelForm, wechatInput, type CreateAgentChannelInput, type UpdateAgentChannelInput, type WeChatChannelSetupInput, type WeChatChannelSetupResponse} from './im-channel-http.js';
export {guardrailStatusSchema, type GuardrailStatus, type WireAgentConfig, type ConfigurationDisplay, type WireLiveModels, type DesktopPermissions, type DesktopPermissionState, type PendingConfigOperation} from './im-control-catalog.js';
const text = z.string();
const strings = z.array(text);
const rpc = nodeCommands;
const role = rpc['node.agent.role.request'].input.shape.update.unwrap();
const pluginResult = rpc['node.plugins.request'].result.shape.plugins.unwrap();
const cron = scheduleActions.jobs.result.element.extend({sessionId:text.optional()}).array();
const usageFromNode = rpc['node.skills.usage.request'].result.options[0].shape.usage;
const skill = usageFromNode.shape.skills.element.extend({recent_call_keys:strings});
const usage = usageFromNode.extend({agent_id:text,node_id:text.nullable(),node_online:z.boolean(),skills:skill.array(),
  heatmap_data:z.array(z.number()),health:usageFromNode.shape.health.unwrap()});
const pluginCommands = rpc['node.plugins.request'].input.options;
export const pluginWrite = z.discriminatedUnion('action',[pluginCommands[1].omit({agent_id:true,workspace_root:true}).strict(), pluginCommands[2].omit({agent_id:true,workspace_root:true}).strict()]);
const busy = rpc['agent.capability-usage.request'].result.shape.usage.unwrap().extend({
  active_tasks:z.int(), busy:z.array(z.object({kind:z.enum(['feature','tool','skill']),name:text})),
});
const previewCommand = rpc['node.prompt.preview.request'];
const previewWrite = previewCommand.input.partial();
const preview = previewCommand.result.shape.preview.unwrap();
const agent = '/im/v1/agents/:agent_id';
const node = '/im/v1/nodes/:node_id';
const sectionPath = `${agent}/settings/sections/:section`;
const approvalOperation = imJsonOperation(`${node}/approval`,'GET',approvalView);
const configOperation = imJsonOperation(`${agent}/config`,'GET',profile);
const settingsOperation = imJsonOperation(`${agent}/settings`,'GET',settings);
function settingsSection<S extends z.ZodType>(section: string, data: S) {
  const operation = imJsonOperation(sectionPath, 'GET', settingsRead(data));
  return {...operation, request(agentId:string) { return operation.request({params:{agent_id:agentId,section}}); }};
}
export const settingsSections = {
  plugins:settingsSection('plugins',pluginResult),
  cron:settingsSection('cron',cron),
  usage:settingsSection('usage',usage),
};
const creationNodes = imJsonOperation('/im/v1/nodes','GET',nodeInfo.extend({creation_capabilities:catalog.optional()}).array());
const empty = z.object({});
const refreshedWorkers = z.object({node_id:text,worker_runtimes:z.array(workerRuntimeCatalogItemSchema)});
export const controlHttp = {
  verifyRuntime:imJsonOperation(`${node}/runtime-verification`,'POST',rpc['node.runtime.verify'].result,rpc['node.runtime.verify'].input),
  restart:imJsonOperation(`${agent}/restart`,'POST',rpc['agent.runtime.restart'].result,z.strictObject({})),
  creationNodes:{...creationNodes, request() {
    return creationNodes.request({query:{include:'creation_capabilities'}});
  }},
  refreshWorkers:imJsonOperation(`${node}/workers/refresh`,'POST',refreshedWorkers,empty),
  ensureDesktopControl:imJsonOperation(
    `${node}/desktop-control/ensure`,
    'POST',
    z.object({
      node_id:text,
      desktop_permissions:rpc['node.desktop_control.ensure'].result.shape.desktop_permissions,
      recovered:z.boolean(),
    }),
    rpc['node.desktop_control.ensure'].input,
  ),
  updateRuntimeSettings:imJsonOperation(`${node}/runtime-settings`,'PATCH',refreshedWorkers.extend({tool_approval_model:text.nullable(),guardrail:guardrailStatusSchema.nullish(),runtime_default_modes:z.record(text,text.nullable()).optional()}),
    rpc['node.runtime_settings.update'].input),
  sealedProbeAcpWorker:imJsonOperation(`${node}/acp-workers/probe/sealed`,'POST',
    z.object({node_id:text,probe:customAcpWorkerProbeResultSchema}),rpc['node.acp_workers.probe.sealed'].input.strict()),
  sealedUpsertAcpWorker:imJsonOperation(`${node}/acp-workers/:runtime_id/sealed`,'PUT',
    refreshedWorkers.extend({catalog_item:workerRuntimeCatalogItemSchema}),rpc['node.acp_workers.upsert.sealed'].input.strict()),
  probeAcpWorker:imJsonOperation(`${node}/acp-workers/probe`,'POST',
    z.object({node_id:text,probe:customAcpWorkerProbeResultSchema}),
    customAcpWorkerProbeInputSchema),
  upsertAcpWorker:imJsonOperation(`${node}/acp-workers/:runtime_id`,'PUT',
    refreshedWorkers.extend({catalog_item:workerRuntimeCatalogItemSchema}),
    customAcpWorkerUpsertInputSchema),
  deleteAcpWorker:imJsonOperation(`${node}/acp-workers/:runtime_id`,'DELETE',refreshedWorkers),
  agents:imJsonOperation('/im/v1/agents','GET',summaries),
  nodes:imJsonOperation('/im/v1/nodes','GET',nodeInfo.array()),
  config:{...configOperation, request(agentId:string, source:"live" | "mirror") {
    return configOperation.request({params:{agent_id:agentId},query:{source}});
  }},
  configure:imJsonOperation(`${agent}/config`,'PATCH',profile,updateProfile),
  create:imJsonOperation(`${node}/agents`,'POST',profile,createProfile),
  settings:{...settingsOperation, request(agentId:string, view?:boolean | 'saved' | 'models', refresh?:boolean) {
    const resolved = view === true ? 'saved' : view === false || view === undefined ? undefined : view;
    const query: Record<string, string> = {};
    if (resolved) query.view = resolved;
    if (refresh) query.refresh = '1';
    return settingsOperation.request({params:{agent_id:agentId},query:Object.keys(query).length ? query : undefined});
  }},
  nodeApproval:{...approvalOperation, request(nodeId:string, workspaceRoot:string) {
    return approvalOperation.request({params:{node_id:nodeId},query:{workspace_root:workspaceRoot}});
  }},
  nodeCatalog:imJsonOperation(`${node}/capabilities`,'GET',catalog),
  agentCatalog:imJsonOperation(`${agent}/capabilities`,'GET',catalog),
  nodePreview:imJsonOperation(`${node}/prompt-preview`,'POST',preview,previewWrite),
  agentPreview:imJsonOperation(`${agent}/prompt-preview`,'POST',preview,previewWrite),
  role:imJsonOperation(`${agent}/role`,'GET',role),
  saveRole:imJsonOperation(`${agent}/role`,'PUT',role,role),
  heartbeat:imJsonOperation(`${agent}/heartbeat-md`,'GET',rpc['node.heartbeat.md.request'].result.extend({node_online:z.boolean()})),
  cron:imJsonOperation(`${agent}/cron/jobs`,'GET',cron),
  deleteJob:imJsonOperation(`${agent}/cron/jobs/:job_id`,'DELETE',z.undefined()),
  skillUsage:imJsonOperation(`${agent}/skills/usage`,'GET',usage),
  capabilityUsage:imJsonOperation(`${agent}/capability-usage`,'GET',busy),
  plugins:imJsonOperation(`${agent}/plugins`,'GET',pluginResult),
  managePlugins:imJsonOperation(`${agent}/plugins`,'POST',pluginResult,pluginWrite),
};
export type AgentPlugins = z.output<typeof pluginResult>;
export type CronJobSummary = z.output<typeof cron>[number];
export type SkillsUsageResponse = z.output<typeof usage>;

/** One delegated creation, without owner identity, internal identifiers or client-provided approvals. */
export const paCreateAgent = createProfile.omit({
  owner_id:true, agent_id:true, approval_mode:true, runtime_verification:true, work_mode:true, heartbeat_json:true,
  confirm_existing_workspace:true, confirm_scope_widen:true, confirm_runtime_switch:true,
}).extend({
  node_id:z.string().min(1).optional(), display_name:z.string().trim().min(1).max(80), initial_role:z.string().max(2000).optional(),
  extra_tools:z.array(z.string().min(1)).optional(), extra_features:z.array(z.enum(['computer_use','plugin_management'])).optional(),
}).strict();
